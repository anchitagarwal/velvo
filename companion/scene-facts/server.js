// SPDX-License-Identifier: GPL-3.0-or-later
// The private API: POST /v1/pair, /v1/status and /v1/facts, over TLS only, on
// one address of the home network. And /v1/still, for video, if that is on. Logs
// hold event names, counts and times only.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const {LIMITS, VERSION, SCENE, ContractError, parseRequest, only} = require('./contract');
const {privateAddress} = require('./config');
const {VERSION: VIDEO, BYTES} = require('./video');
const {VisionError} = require('./vision');

class Revoked extends Error {}
class Changed extends Error {}
// WATCH_EVERY: how often the settings and players are read anew while a warm
// worker may be there. CLOSE_FOR: how long shutdown waits for it to be gone.
const PAIR_FOR = 300000, PAIR_TRIES = 5, PER_MINUTE = 20, WATCH_EVERY = 250, CLOSE_FOR = 3000;

// A one-time code, shown on this Mac only. It ends after five minutes, five
// wrong tries or its first use.
function createPairing(now = Date.now) {
  let code = null, until = 0, tries = 0;
  return {
    start() { code = String(crypto.randomInt(0, 1e8)).padStart(8, '0'); until = now() + PAIR_FOR; tries = 0; return code; },
    use(given) {
      if (!code || now() >= until || typeof given !== 'string' || !/^\d{8}$/.test(given)) return false;
      const right = crypto.timingSafeEqual(Buffer.from(given), Buffer.from(code));
      if (right || ++tries >= PAIR_TRIES) code = null;
      return right;
    }
  };
}

// tls: {cert, key} as checkTls in certificate.js returns it. There is no way
// to run without it.
function createServer({host, port, name, tls, store, service, pairing, log = () => {}, now = Date.now}) {
  if (!privateAddress(host)) throw new Error('Only a private address can be used.');
  if (service && service.offline && !/^127\./.test(host)) throw new Error('This service is for checks on this Mac alone.');
  if (!name || !tls || !tls.cert || !tls.key) throw new Error('A certificate is needed.');
  const active = new Map(), recent = new Map();
  // Only a service with a worker that outlives a request can be invalidated:
  // Qwen3-VL. Nothing of this runs for the other modes.
  const killable = !!service && typeof service.invalidate === 'function';
  let poll = null, watcher = null, seenClients = null, watching = false;
  const invalidate = () => { if (killable) service.invalidate(); };
  const readClientIds = () => {
    if (!store || typeof store.clients !== 'function') return null;
    return new Set(store.clients().map(entry => entry.id));
  };
  // Compares the settings and the ids of paired players (never tokens or
  // anything of a request) with those before, so that a revocation, a player
  // removed by a ninth pairing, or a settings edit from another process kills
  // even an idle worker. A player that is not paired changes nothing here.
  function checkStore() {
    if (!watching) return;
    if (service.current) {
      let ok = false;
      try { ok = !!service.current(); } catch (_) { ok = false; }
      if (!ok) {
        invalidate();
        active.forEach(cancel => cancel.abort());
        return;
      }
    }
    let nowIds;
    try { nowIds = readClientIds(); } catch (_) {
      invalidate();
      active.forEach(cancel => cancel.abort());
      return;
    }
    if (!nowIds) return;
    if (seenClients) {
      let removed = false;
      for (const id of seenClients) {
        if (!nowIds.has(id)) {
          removed = true;
          const cancel = active.get(id);
          if (cancel) cancel.abort();
        }
      }
      if (removed) invalidate();
    }
    seenClients = nowIds;
  }
  function startWatch() {
    if (!killable || watching) return;
    watching = true;
    try { seenClients = readClientIds(); } catch (_) { seenClients = null; }
    if (store && typeof store.home === 'string') {
      try {
        watcher = fs.watch(store.home, {persistent: false}, (_, filename) => {
          if (!filename || filename === 'config.json' || filename === 'clients.json') checkStore();
        });
        watcher.on('error', () => {});
      } catch (_) { watcher = null; }
    }
    poll = setInterval(checkStore, WATCH_EVERY);
    if (typeof poll.unref === 'function') poll.unref();
  }
  function stopWatch() {
    watching = false;
    clearInterval(poll);
    poll = null;
    if (watcher) { try { watcher.close(); } catch (_) {} watcher = null; }
    seenClients = null;
  }

  // A player that sent "Expect: 100-continue" holds its body back until here,
  // so one without a valid token, or that was permitted something else, never
  // gets to send a title or a picture.
  // raw: for video, as it is and of a size that was stated.
  function read(request, response, raw = false) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      const tooLarge = () => { const error = new ContractError(); error.status = 413; reject(error); };
      const most = raw ? BYTES : LIMITS.body;
      if (+request.headers['content-length'] > most) { tooLarge(); return; }
      if (/^100-continue$/i.test(request.headers.expect || '')) response.writeContinue();
      request.on('data', chunk => { size += chunk.length; if (size > most) { request.pause(); tooLarge(); } else chunks.push(chunk); });
      request.on('error', reject);
      request.on('end', () => { if (raw) { resolve(Buffer.concat(chunks)); return; } try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (_) { reject(new ContractError()); } });
    });
  }

  function busy(client) {
    const minute = (recent.get(client) || []).filter(at => now() - at < 60000);
    if (minute.length < PER_MINUTE) minute.push(now()); else return true;
    recent.set(client, minute);
    return false;
  }

  async function handle(request, response) {
    const started = now(), bound = server.address();
    const headers = {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'};
    // Whether the socket took all of the answer. Once the player hangs up, the
    // response tells "finished" also for one that never left.
    let delivered = false;
    const send = (status, value) => {
      if (response.writableEnded || response.destroyed) return;
      const body = value === undefined ? '' : JSON.stringify(value);
      if (status !== 200) headers.Connection = 'close';
      response.writeHead(status, {...headers, 'Content-Length': Buffer.byteLength(body)});
      response.write(body, error => { if (!error) delivered = true; });
      response.end();
    };
    const refuse = (status, code) => { log('refused ' + code); send(status, {v: VERSION, error: code}); };
    if (!bound || request.headers.host !== name + ':' + bound.port) { refuse(421, 'host'); return; }
    if (!privateAddress(String(request.socket.remoteAddress).replace(/^::ffff:/, ''))) { refuse(403, 'address'); return; }
    // Players are apps. A page in a browser has no business here.
    if (request.headers.origin !== undefined) { refuse(403, 'origin'); return; }
    // Without the switch there is no such path.
    const still = request.url === '/v1/still' && !!service.frame;
    if (!still && !['/v1/pair', '/v1/status', '/v1/facts'].includes(request.url)) { refuse(404, 'path'); return; }
    if (request.method !== 'POST') { refuse(405, 'method'); return; }
    if (!(still ? /^application\/octet-stream$/ : /^application\/json(?:;|$)/i).test(request.headers['content-type'] || '')) { refuse(415, 'type'); return; }
    let check = null, owner = null;
    try {
      if (request.url === '/v1/pair') {
        if (busy('pair')) { refuse(429, 'busy'); return; }
        const body = only(await read(request, response), ['v', 'code']);
        if (body.v !== VERSION) throw new ContractError();
        // A change while the code was on screen ends pairing too. Check before
        // using it or making room for a new player by removing an older one.
        if (service.current && !service.current()) { invalidate(); throw new Changed(); }
        if (!pairing.use(body.code)) { refuse(403, 'code'); return; }
        log('paired');
        const pairedToken = store.addClient();
        // Compare through checkStore so a 9th pairing evicting the oldest client
        // or a delayed revocation kills any warm worker immediately.
        checkStore();
        send(200, {v: VERSION, instance: service.instance, token: pairedToken, binding: service.binding, disclosure: service.disclosure});
        return;
      }
      const token = /^Bearer ([\w-]{43})$/.exec(request.headers.authorization || ''), client = token && store.clientOf(token[1]);
      if (!client) {
        // Check for an actual revocation or settings change without letting an
        // unauthenticated bad/missing token kill another client's worker.
        checkStore();
        refuse(401, 'token');
        return;
      }
      if (seenClients) seenClients.add(client);
      // Every press of a paired player begins with a status, and some end there:
      // with an answer it remembers, a question for permission, or Back. So from
      // either request on a picture of an earlier press is over, of any player
      // and also if this press turns out to be of no use.
      // Video is a part of a press that a status began.
      const turn = service.arrive && !still ? service.arrive() : undefined;
      if (busy(client + request.url)) { refuse(429, 'busy'); return; }
      // Read anew each time, so a player that is revoked meanwhile causes no
      // further call and gets no answer.
      // The same if the settings are no longer those the service runs with,
      // where it can tell. Its permissions ended with them.
      check = () => {
        if (store.clientOf(token[1]) !== client) { invalidate(); throw new Revoked(); }
        if (service.current && !service.current()) { invalidate(); throw new Changed(); }
      };
      check();
      if (request.url === '/v1/status') {
        if (only(await read(request, response), ['v']).v !== VERSION) throw new ContractError();
        check();
        log('status');
        send(200, {v: VERSION, instance: service.instance, binding: service.binding, disclosure: service.disclosure, scene: SCENE});
        return;
      }
      // The providers may have changed since the player asked. Then its body is
      // not even received.
      if (request.headers['x-scene-binding'] !== service.binding) { refuse(412, 'binding'); return; }
      // And that the viewer permitted to send video, of this very kind.
      if (still && request.headers['x-scene-video'] !== String(VIDEO)) { refuse(412, 'video'); return; }
      // One request per player: a new one ends the one before. So does the
      // player hanging up, also while its answer is on the way: then the worker
      // ends if it still holds or last looked at the picture of this request,
      // never one of a newer request. A delivered answer leaves it warm.
      const cancel = new AbortController();
      response.on('close', () => {
        if (delivered) return;
        cancel.abort();
        if (owner && service.invalidateIfOwned) service.invalidateIfOwned(owner);
      });
      const wanted = still ? await read(request, response, true) : parseRequest(await read(request, response));
      if (cancel.signal.aborted) return;
      check();
      if (active.has(client)) active.get(client).abort();
      active.set(client, cancel);
      owner = Symbol();
      try {
        const answer = await (still ? service.frame(wanted, cancel.signal, check) : service.facts(wanted, cancel.signal, check, turn, owner));
        if (cancel.signal.aborted) {
          if (service.invalidateIfOwned) service.invalidateIfOwned(owner);
          throw new Error('canceled');
        }
        check();
        if (still) { log(`still, ${wanted.length >> 10} KiB, ${now() - started} ms`); send(200, answer); return; }
        log(`facts ${answer.research}, ${answer.cards.length} cards, ${now() - started} ms`);
        send(200, answer);
      } finally {
        if (still) wanted.fill(0);
        if (active.get(client) === cancel) active.delete(client);
      }
    } catch (error) {
      if (check && !(error instanceof Revoked) && !(error instanceof Changed) && !(error instanceof ContractError) && !response.destroyed && (error.message === 'canceled' || error.code === 'canceled')) {
        try { check(); } catch (err) { error = err; }
      }
      if (error instanceof Revoked) { invalidate(); refuse(401, 'token'); }
      else if (error instanceof Changed) { invalidate(); refuse(412, 'binding'); }
      else if (error instanceof ContractError) refuse(error.status || 400, 'request');
      else if (response.destroyed) { if (owner && service.invalidateIfOwned) service.invalidateIfOwned(owner); log('canceled'); }
      else if (still && error instanceof VisionError && error.code !== 'canceled') refuse(error.code === 'busy' ? 409 : 422, error.code);
      else {
        const canceled = error.message === 'canceled' || error.code === 'canceled';
        if (canceled && owner && service.invalidateIfOwned) service.invalidateIfOwned(owner);
        refuse(canceled ? 409 : 500, canceled ? 'replaced' : 'internal');
      }
    }
  }

  const answer = (request, response) => { handle(request, response).catch(() => response.destroy()); };
  const server = https.createServer({cert: tls.cert, key: tls.key, minVersion: 'TLSv1.2', handshakeTimeout: 5000, maxHeaderSize: 8192, headersTimeout: 5000,
    requestTimeout: 10000, keepAliveTimeout: 2000}, answer);
  server.on('checkContinue', answer);
  server.maxConnections = 16;
  return {
    listen: () => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => { startWatch(); resolve(server.address()); }); }),
    close: () => new Promise(resolve => {
      stopWatch();
      active.forEach(cancel => cancel.abort());
      // A worker that is not gone in time is still killed again when this
      // process exits.
      const closing = service && typeof service.close === 'function' ? Promise.race([service.close().catch(() => {}), new Promise(done => setTimeout(done, CLOSE_FOR).unref())]) : Promise.resolve();
      server.close(() => closing.then(resolve));
      server.closeAllConnections();
    })
  };
}

module.exports = {createServer, createPairing};
