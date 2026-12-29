// SPDX-License-Identifier: GPL-3.0-or-later
// Deterministic offline loopback tests for per-relay upstream keep-alive
// transport (HTTP and HTTPS with ephemeral in-memory synthetic certificates),
// single-socket serialization across origins, stale socket retry, ownership
// guarding, idle/active timeouts, cancellation, preemption and player fallback.
'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const dns = require('node:dns');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const vm = require('node:vm');
const {openRelay} = require('../service/vod-relay');
const {createTransport} = require('../service/upstream-transport');

// ---- Ephemeral in-memory synthetic TLS certificates (no committed secrets)
function der(tag, ...parts) {
  const body = Buffer.concat(parts.map(part => Buffer.isBuffer(part) ? part : Buffer.from(part)));
  const size = body.length;
  const length = size < 128 ? [size] : size < 256 ? [0x81, size] : [0x82, size >> 8, size & 255];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}
const sequence = (...parts) => der(0x30, ...parts);
const oid = hex => der(0x06, Buffer.from(hex, 'hex'));
const ECDSA = sequence(oid('2a8648ce3d040302'));
const named = value => sequence(der(0x31, sequence(oid('550403'), der(0x0c, value))));
const time = at => der(0x18, new Date(at).toISOString().replace(/[-:T]|\.\d+/g, ''));
const extension = (id, critical, value) => sequence(oid(id), ...(critical ? [Buffer.from([1, 1, 255])] : []), der(0x04, value));
const pem = bytes => '-----BEGIN CERTIFICATE-----\n' + bytes.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END CERTIFICATE-----\n';

const DAY = 86400000;
function issue({subject, issuer = null, dns = [], ips = [], ca = false, from = Date.now() - DAY, to = Date.now() + 30 * DAY}) {
  const {publicKey, privateKey} = crypto.generateKeyPairSync('ec', {namedCurve: 'P-256'});
  const extensions = [
    extension('551d13', true, ca ? sequence(Buffer.from([1, 1, 255])) : sequence()),
    extension('551d0f', true, ca ? Buffer.from([3, 2, 1, 6]) : Buffer.from([3, 2, 7, 0x80]))
  ];
  const sans = [
    ...dns.map(name => der(0x82, name)),
    ...ips.map(octets => der(0x87, Buffer.from(octets)))
  ];
  if (sans.length) extensions.push(extension('551d11', false, sequence(...sans)));
  const body = sequence(
    der(0xa0, Buffer.from([2, 1, 2])),
    der(0x02, Buffer.concat([Buffer.from([1]), crypto.randomBytes(8)])),
    ECDSA,
    named(issuer ? issuer.subject : subject),
    sequence(time(from), time(to)),
    named(subject),
    publicKey.export({type: 'spki', format: 'der'}),
    der(0xa3, sequence(...extensions))
  );
  const bytes = sequence(body, ECDSA, der(0x03, Buffer.from([0]), crypto.sign('sha256', body, issuer ? issuer.privateKey : privateKey)));
  return {
    subject,
    privateKey,
    cert: pem(bytes),
    key: privateKey.export({type: 'pkcs8', format: 'pem'})
  };
}

const CA = issue({subject: 'Loopback Test CA', ca: true});
const LEAF = issue({subject: '127.0.0.1', issuer: CA, dns: ['localhost'], ips: [[127, 0, 0, 1]]});

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label = 'condition') {
  for (let i = 0; i < 600 && !check(); i++) await pause(5);
  assert.ok(check(), 'waited for ' + label);
}

// The client sockets tracked below, by their local port once connected: the
// origin's peak counts a connection only while its client end is open.
const clientEnds = new Map();

// Measures actual live client-side TCP/TLS sockets opened to any port in ports.
function trackClientSockets(t, ports) {
  const stats = {created: 0, open: 0, peak: 0, closedBeforeNext: true, events: [], sockets: []};
  const seen = new WeakSet();
  function watch(socket, kind, port) {
    if (!socket || seen.has(socket)) return socket;
    seen.add(socket);
    stats.sockets.push(socket);
    if (stats.open > 0) stats.closedBeforeNext = false;
    stats.created++;
    stats.open++;
    if (stats.open > stats.peak) stats.peak = stats.open;
    stats.events.push({type: 'open', kind, port, open: stats.open});
    socket.once('connect', () => { if (socket.localPort) clientEnds.set(socket.localPort, socket); });
    socket.once('close', () => {
      socket.__closed = true;
      stats.open--;
      stats.events.push({type: 'close', kind, port, open: stats.open});
    });
    return socket;
  }
  const origNet = net.createConnection;
  const origTls = tls.connect;
  t.mock.method(net, 'createConnection', function (...args) {
    const socket = origNet.apply(this, args);
    const opt = args[0];
    const port = typeof opt === 'object' && opt ? Number(opt.port) : Number(opt);
    if (ports.has(port)) watch(socket, 'tcp', port);
    return socket;
  });
  t.mock.method(tls, 'connect', function (...args) {
    const socket = origTls.apply(this, args);
    const opt = args[0];
    const port = typeof opt === 'object' && opt ? Number(opt.port) : Number(opt);
    if (ports.has(port)) watch(socket, 'tls', port);
    return socket;
  });
  return stats;
}

function syntheticMp4(indexSize = 180000, mediaSize = 600000) {
  const content = Buffer.alloc(indexSize + 24 + mediaSize);
  for (let i = 0; i < content.length; i++) content[i] = (i * 13 + 7) % 251;
  content.writeUInt32BE(24, 0);
  content.write('ftyp', 4);
  content.writeUInt32BE(indexSize, 24);
  content.write('moov', 28);
  content.writeUInt32BE(mediaSize, indexSize + 24);
  content.write('mdat', indexSize + 28);
  return content;
}

async function readRange(url, start, end, extraHeaders = {}) {
  const res = await fetch(url, {headers: {Range: `bytes=${start}-${end}`, ...extraHeaders}});
  assert.equal(res.status, 206);
  return Buffer.from(await res.arrayBuffer());
}

async function makeOrigin(t, data, {secure = false, onRequest = null, redirectTarget = () => '/signed', etag = '"keepalive"'} = {}) {
  const stats = {connections: 0, open: 0, peak: 0, tlsHandshakes: 0, requests: [], reads: []};
  const handler = (req, res) => {
    stats.requests.push({url: req.url, range: req.headers.range, connection: req.socket.__id});
    if (onRequest && onRequest(req, res, stats) === true) return;
    if (req.url === '/movie') {
      const target = typeof redirectTarget === 'function' ? redirectTarget(req, stats) : redirectTarget;
      res.writeHead(302, {Location: target, 'Content-Length': '0'}).end();
      return;
    }
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const start = Number(m[1]), end = Math.min(m[2] ? Number(m[2]) : data.length - 1, data.length - 1);
    stats.reads.push([start, end, req.socket.__id]);
    const headers = {'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': String(end - start + 1)};
    if (etag) headers.ETag = etag;
    res.writeHead(206, headers);
    res.end(data.subarray(start, end + 1));
  };
  const server = secure
    ? https.createServer({cert: LEAF.cert, key: LEAF.key}, handler)
    : http.createServer(handler);
  // peak: connections at once, from the origin's side. One whose client end a
  // tracked client already closed does not count: the origin may take the
  // next connection before it sees that close, though the client closed it
  // first (closedBeforeNext). Without a tracked client every one counts.
  const sockets = new Set();
  server.on('connection', socket => {
    socket.__id = ++stats.connections;
    socket.__port = socket.remotePort;
    stats.open++;
    let live = 1;
    sockets.forEach(other => {
      const end = other.__end || (other.__end = clientEnds.get(other.__port));
      if (!other.destroyed && !(end && end.__closed)) live++;
    });
    sockets.add(socket);
    if (live > stats.peak) stats.peak = live;
    socket.once('close', () => { stats.open--; sockets.delete(socket); });
  });
  if (secure) {
    server.on('secureConnection', socket => {
      stats.tlsHandshakes++;
      if (!socket.__id) socket.__id = stats.connections;
    });
  }
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  return {server, port, url: `${secure ? 'https' : 'http'}://127.0.0.1:${port}/movie`, stats};
}

test('HTTP sequential exact ranges reuse one keep-alive socket, keep peak sockets <= 1, and preserve logical counts', async t => {
  const data = syntheticMp4(160000, 300000), indexEnd = 160024;
  const origin = await makeOrigin(t, data);
  const client = trackClientSockets(t, new Set([origin.port]));
  let indexSummary = null;
  const relay = await openRelay(origin.url, 'video/mp4', null, 'Velvo', {
    fastStart: true,
    onDelivery(phase, values) { if (phase === 'index') indexSummary = values; }
  });
  t.after(() => relay.close());

  // First read hits 0-79999 (partially consumes media.initial then closes it),
  // then 6 exact sequential ranges cover the rest of the index + media on ONE reused socket.
  assert.ok((await readRange(relay.url, 0, 79999)).equals(data.subarray(0, 80000)));
  const connBefore = origin.stats.connections;
  const readsBefore = origin.stats.reads.length;
  const ranges = [
    [80000, indexEnd - 1],
    [indexEnd, indexEnd + 29999],
    [indexEnd + 30000, indexEnd + 59999],
    [indexEnd + 60000, indexEnd + 89999],
    [indexEnd + 90000, indexEnd + 119999],
    [indexEnd + 120000, indexEnd + 149999]
  ];
  for (const [start, end] of ranges) {
    assert.ok((await readRange(relay.url, start, end)).equals(data.subarray(start, end + 1)));
  }
  await until(() => indexSummary, 'index delivery summary');
  // Every upstream range read after initial shared a single keep-alive TCP connection.
  assert.equal(origin.stats.connections - connBefore, 1, 'sequential exact ranges must reuse one socket');
  const seqReads = origin.stats.reads.slice(readsBefore);
  assert.ok(seqReads.length >= 5, 'at least 5 upstream sequential reads');
  assert.equal(new Set(seqReads.map(r => r[2])).size, 1, 'all sequential upstream ranges on same socket');
  assert.equal(client.peak, 1, 'client peak sockets <= 1');
  assert.equal(client.closedBeforeNext, true, 'old client socket always closed before replacement');
  // Logical index request count matches the upstream index range reads after initial.
  const indexUpstream = seqReads.filter(([start]) => start < indexEnd).length;
  assert.equal(indexSummary.requests, indexUpstream);
  relay.close();
  await until(() => client.open === 0, 'sockets closed after relay.close');
});

test('HTTPS sequential exact ranges reuse one TLS socket/handshake, reject downgrades and untrusted certs', async t => {
  const data = syntheticMp4(160000, 300000), indexEnd = 160024;
  const origin = await makeOrigin(t, data, {secure: true});
  const client = trackClientSockets(t, new Set([origin.port]));

  // Strict TLS verification: without matching CA, untrusted synthetic cert is rejected.
  await assert.rejects(openRelay(origin.url, 'video/mp4', null, 'Velvo', {fastStart: true}));
  // Both ends of the refused connection are closed before the next one opens,
  // so that the origin's peak below counts the trusted session alone.
  await until(() => client.open === 0 && origin.stats.open === 0, 'failed TLS probe cleaned up on both ends');
  assert.equal(origin.stats.peak, 1, 'the refused probe used one connection');

  // With ephemeral test CA, opening + 6 exact sequential ranges reuse TLS cleanly.
  const relay = await openRelay(origin.url, 'video/mp4', null, 'Velvo', {fastStart: true, ca: CA.cert});
  t.after(() => relay.close());
  assert.ok((await readRange(relay.url, 0, 79999)).equals(data.subarray(0, 80000)));
  const handshakesBefore = origin.stats.tlsHandshakes;
  for (let i = 0; i < 6; i++) {
    const start = indexEnd + i * 30000, end = start + 29999;
    assert.ok((await readRange(relay.url, start, end)).equals(data.subarray(start, end + 1)));
  }
  assert.equal(origin.stats.tlsHandshakes - handshakesBefore, 1, 'all 6 HTTPS sequential ranges share 1 TLS handshake');
  assert.equal(client.peak, 1, 'HTTPS client peak sockets <= 1');
  assert.equal(origin.stats.peak, 1, 'HTTPS server peak sockets <= 1');
  relay.close();
  await until(() => client.open === 0, 'HTTPS sockets closed on relay.close');

  // HTTPS -> HTTP downgrade redirect is still rejected.
  const httpOrigin = await makeOrigin(t, data, {secure: false});
  const downgrade = await makeOrigin(t, data, {
    secure: true,
    redirectTarget: () => `http://127.0.0.1:${httpOrigin.port}/signed`
  });
  await assert.rejects(
    openRelay(downgrade.url, 'video/mp4', null, 'Velvo', {fastStart: true, ca: CA.cert}),
    /Insecure media redirect/
  );
});

test('overlapping requests serialize across origins and scheme/host/port switches close old socket before replacement', async t => {
  const data = syntheticMp4(160000, 400000), indexEnd = 160024;
  const cdnHttp = await makeOrigin(t, data, {
    secure: false,
    onRequest(req, res) {
      if (req.url === '/signed') {
        const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
        const start = +m[1], end = m[2] ? +m[2] : data.length - 1;
        setTimeout(() => {
          res.writeHead(206, {'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': String(end - start + 1), ETag: '"keepalive"'});
          res.end(data.subarray(start, end + 1));
        }, 25);
        return true;
      }
      return false;
    }
  });
  const cdnHttps = await makeOrigin(t, data, {secure: true});
  let targetPhase = 0;
  const redirector = await makeOrigin(t, data, {
    secure: false,
    redirectTarget: () => targetPhase === 0
      ? `http://127.0.0.1:${cdnHttp.port}/signed`
      : `https://127.0.0.1:${cdnHttps.port}/signed`
  });

  const ports = new Set([redirector.port, cdnHttp.port, cdnHttps.port]);
  const client = trackClientSockets(t, ports);
  const relay = await openRelay(redirector.url, 'video/mp4', null, 'Velvo', {fastStart: true, ca: CA.cert});
  t.after(() => relay.close());

  // 3 overlapping downstream range requests to cdnHttp serialize cleanly.
  const overlapping = await Promise.all([
    readRange(relay.url, indexEnd, indexEnd + 29999),
    readRange(relay.url, indexEnd + 30000, indexEnd + 59999),
    readRange(relay.url, indexEnd + 60000, indexEnd + 89999)
  ]);
  assert.ok(overlapping[0].equals(data.subarray(indexEnd, indexEnd + 30000)));
  assert.ok(overlapping[1].equals(data.subarray(indexEnd + 30000, indexEnd + 60000)));
  assert.ok(overlapping[2].equals(data.subarray(indexEnd + 60000, indexEnd + 90000)));
  assert.equal(client.peak, 1, 'overlapping requests never exceed 1 client socket');
  assert.equal(client.closedBeforeNext, true, 'old client socket closed before replacement');
  assert.equal(new Set(cdnHttp.stats.requests.slice(-3).map(r => r.connection)).size, 1, 'all 3 overlapping requests reused one cdnHttp socket');

  // Force redirect refresh switching from HTTP cdnHttp -> HTTP redirector -> HTTPS cdnHttps.
  targetPhase = 1;
  const realNow = Date.now;
  Date.now = () => realNow() + 20000;
  try {
    const switched = await readRange(relay.url, indexEnd + 90000, indexEnd + 119999);
    assert.ok(switched.equals(data.subarray(indexEnd + 90000, indexEnd + 120000)));
  } finally {
    Date.now = realNow;
  }
  assert.equal(client.peak, 1, 'host/port/scheme switch never exceeds 1 client socket');
  assert.equal(client.closedBeforeNext, true, 'old client socket closed before every replacement');
  assert.equal(cdnHttps.stats.reads.length, 1);
  relay.close();
  await until(() => client.open === 0, 'all sockets closed');
});

test('stale reused keep-alive reset before headers retries once fresh with zero extra logical attempts, resumed or reset', async t => {
  for (const secure of [false, true]) {
    const data = syntheticMp4(160000, 300000), indexEnd = 160024;
    let firstSocketId = null, resetInjected = 0;
    const origin = await makeOrigin(t, data, {
      secure,
      onRequest(req, res, stats) {
        if (req.url === '/signed' && req.headers.range === `bytes=${indexEnd + 20000}-${indexEnd + 39999}` && req.socket.__id === firstSocketId && !resetInjected) {
          resetInjected++;
          req.socket.destroy();
          return true;
        }
        return false;
      }
    });
    const client = trackClientSockets(t, new Set([origin.port]));
    let resumed = 0, watcherResets = 0, indexSummary = null;
    const relay = await openRelay(origin.url, 'video/mp4', () => { resumed++; }, 'Velvo', {
      fastStart: true,
      ca: CA.cert,
      onDelivery(phase, values) { if (phase === 'index') indexSummary = values; }
    });
    t.after(() => relay.close());
    relay.watch(() => ({observe() {}, reset() { watcherResets++; }, stop() {}}));

    // Read full index cleanly to settle initial + get delivery summary.
    assert.ok((await readRange(relay.url, 0, indexEnd - 1)).equals(data.subarray(0, indexEnd)));
    await until(() => indexSummary, 'index summary');
    // Range 1 establishes the warm reused keep-alive socket.
    assert.ok((await readRange(relay.url, indexEnd, indexEnd + 19999)).equals(data.subarray(indexEnd, indexEnd + 20000)));
    firstSocketId = origin.stats.reads.at(-1)[2];

    // Range 2 hits that reused socket, which resets before headers -> transparent single fresh retry!
    assert.ok((await readRange(relay.url, indexEnd + 20000, indexEnd + 39999)).equals(data.subarray(indexEnd + 20000, indexEnd + 40000)));
    assert.equal(resetInjected, 1, 'stale reset was injected on the reused socket');
    assert.equal(resumed, 0, 'stale retry must not emit resumed');
    assert.equal(watcherResets, 0, 'stale retry must not reset watcher');
    assert.equal(client.peak, 1, 'stale retry keeps peak sockets <= 1');
    assert.equal(client.closedBeforeNext, true, 'stale socket closed before replacement');
    relay.close();
    await until(() => client.open === 0, 'sockets closed');
  }
});

test('stale retry never runs on timeout, cancellation, post-headers break, or a second consecutive reset', async t => {
  const data = syntheticMp4(160000, 300000), indexEnd = 160024;
  // 1) Timeout on reused socket: never silently retried as stale.
  let hangs = 0;
  const hangOrigin = await makeOrigin(t, data, {
    onRequest(req, res) {
      if (req.url === '/signed' && req.headers.range === `bytes=${indexEnd + 10000}-${indexEnd + 19999}`) {
        hangs++;
        return true; // hang before headers
      }
      return false;
    }
  });
  const t1 = createTransport({activeTimeoutMs: 80, idleTimeoutMs: 5000});
  t.after(() => t1.close());
  const st = {closed: false, userAgent: 'Velvo'};
  const r1 = await t1.request(new URL(`http://127.0.0.1:${hangOrigin.port}/signed`), `bytes=${indexEnd}-${indexEnd + 9999}`, st);
  for await (const _ of r1) { /* drain exact range cleanly */ }
  await assert.rejects(
    t1.request(new URL(`http://127.0.0.1:${hangOrigin.port}/signed`), `bytes=${indexEnd + 10000}-${indexEnd + 19999}`, st),
    /Upstream timeout/
  );
  assert.equal(hangs, 1, 'timeout on reused socket must not trigger stale retry');

  // 2) Cancellation on reused socket: never retried.
  let cancelHits = 0;
  const cancelOrigin = await makeOrigin(t, data, {
    onRequest(req, res) {
      if (req.url === '/signed' && req.headers.range === `bytes=${indexEnd + 10000}-${indexEnd + 19999}`) {
        cancelHits++;
        return true;
      }
      return false;
    }
  });
  const t2 = createTransport({activeTimeoutMs: 5000, idleTimeoutMs: 5000});
  t.after(() => t2.close());
  const st2 = {closed: false, userAgent: 'Velvo'};
  const r2 = await t2.request(new URL(`http://127.0.0.1:${cancelOrigin.port}/signed`), `bytes=${indexEnd}-${indexEnd + 9999}`, st2);
  for await (const _ of r2) { /* drain */ }
  const pending = t2.request(new URL(`http://127.0.0.1:${cancelOrigin.port}/signed`), `bytes=${indexEnd + 10000}-${indexEnd + 19999}`, st2);
  await until(() => cancelHits === 1, 'request reached origin');
  st2.closed = true;
  st2.request.destroy(new Error('Client canceled'));
  await assert.rejects(pending, /Client canceled/);
  await pause(30);
  assert.equal(cancelHits, 1, 'canceled request must not retry');

  // 3) Two consecutive resets: retries once fresh, never loops.
  let resets = 0;
  const resetOrigin = await makeOrigin(t, data, {
    onRequest(req, res) {
      if (req.url === '/signed' && req.headers.range === `bytes=${indexEnd + 10000}-${indexEnd + 19999}`) {
        resets++;
        req.socket.destroy();
        return true;
      }
      return false;
    }
  });
  const t3 = createTransport({activeTimeoutMs: 5000, idleTimeoutMs: 5000});
  t.after(() => t3.close());
  const st3 = {closed: false, userAgent: 'Velvo'};
  const r3 = await t3.request(new URL(`http://127.0.0.1:${resetOrigin.port}/signed`), `bytes=${indexEnd}-${indexEnd + 9999}`, st3);
  for await (const _ of r3) { /* drain */ }
  await assert.rejects(
    t3.request(new URL(`http://127.0.0.1:${resetOrigin.port}/signed`), `bytes=${indexEnd + 10000}-${indexEnd + 19999}`, st3)
  );
  assert.equal(resets, 2, 'at most one fresh retry after a stale reused socket reset');

  // 4) Post-headers break on reused socket triggers normal resume, not silent stale retry.
  let brokeOnce = false, resumedCount = 0;
  const breakOrigin = await makeOrigin(t, data, {
    onRequest(req, res) {
      if (req.url === '/signed' && req.headers.range === `bytes=${indexEnd + 20000}-${indexEnd + 39999}` && !brokeOnce) {
        brokeOnce = true;
        res.writeHead(206, {'Content-Range': `bytes ${indexEnd + 20000}-${indexEnd + 39999}/${data.length}`, 'Content-Length': '20000', ETag: '"keepalive"'});
        res.write(data.subarray(indexEnd + 20000, indexEnd + 25000));
        setTimeout(() => res.destroy(), 15);
        return true;
      }
      return false;
    }
  });
  const relay = await openRelay(breakOrigin.url, 'video/mp4', () => { resumedCount++; }, 'Velvo', {fastStart: true});
  t.after(() => relay.close());
  await readRange(relay.url, indexEnd, indexEnd + 19999);
  assert.ok((await readRange(relay.url, indexEnd + 20000, indexEnd + 39999)).equals(data.subarray(indexEnd + 20000, indexEnd + 40000)));
  assert.equal(resumedCount, 1, 'post-headers break uses normal resume path');
});

test('ownership guard: old released request handles (and probe ref) can never destroy a reused socket', async t => {
  const data = syntheticMp4(160000, 300000), indexEnd = 160024;
  let releaseSecond = null;
  const origin = await makeOrigin(t, data, {
    onRequest(req, res) {
      if (req.url === '/signed' && req.headers.range === `bytes=${indexEnd + 10000}-${indexEnd + 19999}`) {
        res.writeHead(206, {'Content-Range': `bytes ${indexEnd + 10000}-${indexEnd + 19999}/${data.length}`, 'Content-Length': '10000', ETag: '"keepalive"'});
        res.flushHeaders();
        releaseSecond = () => res.end(data.subarray(indexEnd + 10000, indexEnd + 20000));
        return true;
      }
      return false;
    }
  });
  const transport = createTransport({activeTimeoutMs: 5000, idleTimeoutMs: 5000});
  t.after(() => transport.close());
  const state1 = {closed: false, userAgent: 'Velvo'};
  const res1 = await transport.request(new URL(`http://127.0.0.1:${origin.port}/signed`), `bytes=${indexEnd}-${indexEnd + 9999}`, state1);
  const oldHandle = state1.request;
  assert.ok(oldHandle);
  for await (const _ of res1) { /* finish cleanly */ }
  assert.equal(state1.request, null, 'state1.request cleared after clean release');

  // Request 2 reuses the exact same socket while held open at origin.
  const state2 = {closed: false, userAgent: 'Velvo'};
  const res2 = await transport.request(new URL(`http://127.0.0.1:${origin.port}/signed`), `bytes=${indexEnd + 10000}-${indexEnd + 19999}`, state2);
  const reusedConn = origin.stats.requests.at(-1).connection;
  assert.equal(origin.stats.connections, 1, 'state2 reused state1 socket');
  // Delayed destroy on old handle (e.g. delayed res.close / probe cancel / timer) must be a no-op!
  oldHandle.destroy(new Error('Stale cleanup'));
  await pause(20);
  assert.ok(releaseSecond);
  releaseSecond();
  const chunks = [];
  for await (const c of res2) chunks.push(c);
  assert.ok(Buffer.concat(chunks).equals(data.subarray(indexEnd + 10000, indexEnd + 20000)));
  assert.equal(origin.stats.requests.at(-1).connection, reusedConn);
  assert.equal(origin.stats.connections, 1, 'oldHandle.destroy did not kill reused socket');

  // Probe cancellation during openRelay (as service/index.js close(session) does)
  // aborts setup cleanly and leaves 0 open sockets; after open, probe.request is cleared.
  let holdProbe = null;
  const probeOrigin = await makeOrigin(t, data, {
    onRequest(req, res) {
      if (req.url === '/signed') { holdProbe = res; return true; }
      return false;
    }
  });
  const probeClient = trackClientSockets(t, new Set([probeOrigin.port]));
  const probe = {fastStart: true};
  const opening = openRelay(probeOrigin.url, 'video/mp4', null, 'Velvo', probe);
  await until(() => holdProbe && probe.request, 'probe reached origin');
  probe.closed = true;
  probe.request.destroy(new Error('Relay closed'));
  await assert.rejects(opening, /Relay closed/);
  await until(() => probeClient.open === 0, 'canceled probe left 0 open sockets');

  const okProbe = {fastStart: true};
  const okRelay = await openRelay(origin.url, 'video/mp4', null, 'Velvo', okProbe);
  t.after(() => okRelay.close());
  assert.equal(okProbe.request, null, 'probe.request cleared after openRelay');
  okRelay.close();
});

test('idle timeout closes idle socket without disturbing longer active transfers; relay.close settles queued states', async t => {
  const data = syntheticMp4(160000, 300000), indexEnd = 160024;
  let holdActive = null;
  const origin = await makeOrigin(t, data, {
    onRequest(req, res) {
      if (req.url === '/signed' && req.headers.range === `bytes=${indexEnd + 10000}-${indexEnd + 19999}`) {
        res.writeHead(206, {'Content-Range': `bytes ${indexEnd + 10000}-${indexEnd + 19999}/${data.length}`, 'Content-Length': '10000', ETag: '"keepalive"'});
        res.write(data.subarray(indexEnd + 10000, indexEnd + 15000));
        setTimeout(() => res.end(data.subarray(indexEnd + 15000, indexEnd + 20000)), 220);
        return true;
      }
      if (req.url === '/signed' && req.headers.range === `bytes=${indexEnd + 30000}-${indexEnd + 39999}`) {
        holdActive = () => {
          res.writeHead(206, {'Content-Range': `bytes ${indexEnd + 30000}-${indexEnd + 39999}/${data.length}`, 'Content-Length': '10000', ETag: '"keepalive"'});
          res.end(data.subarray(indexEnd + 30000, indexEnd + 40000));
        };
        return true;
      }
      return false;
    }
  });
  const client = trackClientSockets(t, new Set([origin.port]));
  const relay = await openRelay(origin.url, 'video/mp4', null, 'Velvo', {
    fastStart: true,
    idleTimeoutMs: 100,
    activeTimeoutMs: 5000
  });
  t.after(() => relay.close());

  // Range 1 completes -> socket idles -> expires after 100ms idleTimeoutMs.
  assert.ok((await readRange(relay.url, indexEnd, indexEnd + 9999)).equals(data.subarray(indexEnd, indexEnd + 10000)));
  await until(() => client.open === 0, 'idle socket closed by idleTimeoutMs');

  // Active transfer taking 220ms (> idleTimeoutMs 100ms, < activeTimeoutMs 5000ms) succeeds!
  assert.ok((await readRange(relay.url, indexEnd + 10000, indexEnd + 19999)).equals(data.subarray(indexEnd + 10000, indexEnd + 20000)));

  // Active request + queued browser request: canceling queued browser does not disturb active;
  // then relay.close settles another queued request cleanly with 0 open sockets.
  const activeReq = fetch(relay.url, {headers: {Range: `bytes=${indexEnd + 30000}-${indexEnd + 39999}`}});
  await until(() => holdActive, 'active request reached origin');
  const ac = new AbortController();
  const queuedBrowser = fetch(relay.url, {headers: {Range: `bytes=${indexEnd + 40000}-${indexEnd + 49999}`, Origin: 'null'}, signal: ac.signal})
    .then(r => r.arrayBuffer()).catch(err => err);
  await pause(30);
  assert.equal(client.peak, 1, 'queued browser did not open second socket');
  ac.abort();
  await queuedBrowser;
  holdActive();
  const activeRes = await activeReq;
  assert.equal(activeRes.status, 206);
  assert.ok(Buffer.from(await activeRes.arrayBuffer()).equals(data.subarray(indexEnd + 30000, indexEnd + 40000)));

  // Queued state settled cleanly on relay.close().
  holdActive = null;
  const active2 = fetch(relay.url, {headers: {Range: `bytes=${indexEnd + 30000}-${indexEnd + 39999}`}}).then(r => r.arrayBuffer()).catch(() => 'closed');
  await until(() => holdActive, 'second active request');
  const queued2 = fetch(relay.url, {headers: {Range: `bytes=${indexEnd + 50000}-${indexEnd + 59999}`}}).then(r => r.arrayBuffer()).catch(() => 'closed');
  await pause(20);
  relay.close();
  assert.equal(await active2, 'closed');
  assert.equal(await queued2, 'closed');
  await until(() => client.open === 0, 'all sockets closed after relay.close');
});

test('corruption retry deadline cancels a queued retry cleanly', async t => {
  const words = (...vals) => { const b = Buffer.alloc(vals.length * 4); vals.forEach((v, i) => b.writeUInt32BE(v, i * 4)); return b; };
  const box = (type, ...parts) => { const b = Buffer.concat(parts); return Buffer.concat([words(b.length + 8), Buffer.from(type), b]); };
  const sampleSize = 20000, count = 70;
  const ftyp = box('ftyp', Buffer.from('isom'), words(0));
  const hdlr = box('hdlr', words(0, 0), Buffer.from('vide'), words(0));
  const mdhd = box('mdhd', words(0, 0, 0, 1000, count * 1000, 0));
  const desc = box('stsd', words(0, 1), box('avc1', Buffer.alloc(78), box('avcC', Buffer.from([1, 0, 0, 0, 255]))));
  const buildIdx = off => Buffer.concat([ftyp, box('moov', box('free', Buffer.alloc(70000)), box('trak', box('mdia', mdhd, hdlr, box('minf',
    box('stbl', desc, box('stts', words(0, 1, count, 1000)), box('stss', words(0, 3, 1, 31, 61)),
      box('stsc', words(0, 1, 1, 1, 1)), box('stco', words(0, count, ...Array.from({length: count}, (_, i) => off + i * sampleSize))),
      box('stsz', words(0, sampleSize, count)))))))]);
  const header = buildIdx(0), start = header.length + 8;
  const payload = Buffer.alloc(sampleSize * count, 0x42);
  for (let i = 0; i < count; i++) { payload.writeUInt32BE(sampleSize - 4, i * sampleSize); payload[i * sampleSize + 4] = 0x65; }
  const data = Buffer.concat([buildIdx(start), box('mdat', payload)]);
  const seek = start + 30 * sampleSize;

  let releaseBlocker = null, seekHits = 0;
  const origin = await makeOrigin(t, data, {
    onRequest(req, res) {
      if (req.url === '/signed') {
        const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
        const s = +a, e = b ? +b : data.length - 1;
        if (s === seek) {
          seekHits++;
          res.writeHead(206, {'Content-Range': `bytes ${s}-${e}/${data.length}`, 'Content-Length': String(e - s + 1), ETag: '"keepalive"'});
          res.end(Buffer.alloc(e - s + 1)); // corrupt zeros -> triggers retry
          return true;
        }
        if (s === start) {
          res.writeHead(206, {'Content-Range': `bytes ${s}-${e}/${data.length}`, 'Content-Length': String(e - s + 1), ETag: '"keepalive"'});
          res.flushHeaders();
          releaseBlocker = () => res.end(data.subarray(s, e + 1));
          return true;
        }
      }
      return false;
    }
  });
  const realSetTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...rest) => realSetTimeout(fn, ms === 6000 ? 150 : ms, ...rest));
  const relay = await openRelay(origin.url, 'video/mp4', null, 'Velvo', {fastStart: true, warmSeconds: 45});
  t.after(() => relay.close());
  // Fill the index so prime() prepares the corrupt resume window into media.ahead.
  assert.ok((await readRange(relay.url, 0, header.length - 1)).equals(data.subarray(0, header.length)));
  await until(() => seekHits === 1, 'prepared corrupt resume window fetched');
  await pause(30);
  // Hold the single upstream slot with blocker, then send the native resume read:
  // it rejects the corrupt prepared window immediately and queues its fresh retry behind blocker.
  const blocker = fetch(relay.url, {headers: {Range: `bytes=${start}-${start + 9999}`, Origin: 'null'}})
    .then(r => r.arrayBuffer());
  await until(() => releaseBlocker, 'blocker acquired the single slot');
  const seekReq = fetch(relay.url, {headers: {Range: `bytes=${seek}-${seek + 39999}`}})
    .then(r => r.arrayBuffer()).then(() => 'ok', () => 'failed');
  // The 6s (mocked 150ms) corruption retry deadline cancels the queued retry cleanly.
  assert.equal(await seekReq, 'failed', 'queued corruption retry aborted by deadline');
  releaseBlocker();
  assert.ok(Buffer.from(await blocker).equals(data.subarray(start, start + 10000)));
  assert.equal(seekHits, 1, 'canceled queued retry never sent a second origin request');
  relay.close();
});

// A 4 MiB synthetic Matroska file whose Cues lie near its end, past 2 MiB,
// so a warm resume (warmSeconds > 30) prepares them as the relay's tail.
function cuesAtTheEndMkv() {
  function ebmlSize(n) {
    let w = 1; while (n >= 2 ** (7 * w) - 1) w++;
    const b = Buffer.alloc(w);
    for (let i = w - 1; i >= 0; i--) { b[i] = n % 256; n = Math.floor(n / 256); }
    b[0] |= 1 << (8 - w);
    return b;
  }
  const grp = (id, ...p) => { const d = Buffer.concat(p); return Buffer.concat([Buffer.from(id, 'hex'), ebmlSize(d.length), d]); };
  const val = (id, n, w = 4) => { const b = Buffer.alloc(w); for (let i = w - 1; i >= 0; i--) { b[i] = n % 256; n = Math.floor(n / 256); } return grp(id, b); };
  const total = 4 * 1024 * 1024, ebml = grp('1a45dfa3', grp('4282', Buffer.from('matroska')));
  const segStart = ebml.length + 12, cuesPos = total - segStart - 200000;
  const seekHead = grp('114d9b74', grp('4dbb', grp('53ab', Buffer.from('1c53bb6b', 'hex')), val('53ac', cuesPos, 8)));
  const head = Buffer.concat([
    ebml,
    Buffer.from('18538067', 'hex'),
    Buffer.from('01ffffffffffffff', 'hex'),
    seekHead,
    grp('1549a966', val('2ad7b1', 1000000)),
    grp('1654ae6b', grp('ae', val('83', 1, 1), val('d7', 1, 1))),
    Buffer.from('1f43b675', 'hex'),
    Buffer.from('01ffffffffffffff', 'hex')
  ]);
  const mkvData = Buffer.alloc(total);
  for (let i = 0; i < total; i++) mkvData[i] = (i * 5) % 251;
  head.copy(mkvData, 0);
  return mkvData;
}

// A native read (no Origin header) that can hold back: to(n) resolves once
// n bytes came and then stops reading, all() reads to the end.
function nativeReader(url, start) {
  const parts = [];
  let length = 0, wanted = Infinity, response = null, ended = false, failed = false;
  const request = http.get(url, {headers: {Range: `bytes=${start}-`}, agent: false}, res => {
    response = res;
    res.on('data', part => { parts.push(part); length += part.length; if (length >= wanted) res.pause(); });
    res.on('end', () => { ended = true; });
    res.on('error', () => { ended = failed = true; });
  });
  request.on('error', () => { ended = failed = true; });
  return {
    async to(count) { wanted = count; if (response) response.resume(); await until(() => length >= count || ended, count + ' native bytes'); },
    async all() { await this.to(Infinity); assert.ok(!failed, 'the native read was not cut off'); return Buffer.concat(parts); },
    go() { wanted = Infinity; if (response) response.resume(); },    // reads on, without waiting
    ended: () => ended,
    length: () => length,
    close() { request.destroy(); }
  };
}

// Answers a range as makeOrigin does, but sends no further ahead of what the
// reader got (got(), from the range's first byte on) than a slow network
// would hold on the way. Without it the buffers of loopback connections may
// take megabytes of the answer whatever the reader does (Linux), and the
// answer is over, and the connection free, though the reader holds back.
const AHEAD = 1024 * 1024;
function pacedAnswer(req, res, stats, data, got) {
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
  const start = Number(m[1]), end = Math.min(m[2] ? Number(m[2]) : data.length - 1, data.length - 1);
  stats.reads.push([start, end, req.socket.__id]);
  res.writeHead(206, {'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': String(end - start + 1), ETag: '"keepalive"'});
  const room = () => new Promise(resolve => {
    const go = () => { res.off('drain', go); res.off('close', go); resolve(); };
    res.on('drain', go); res.on('close', go);
  });
  (async () => {
    for (let at = start; at <= end && !res.destroyed;) {
      if (at - start - got() >= AHEAD) { await pause(2); continue; }
      const next = Math.min(end + 1, at + 32768), more = res.write(data.subarray(at, next));
      at = next;
      if (!more && !res.destroyed) await room();
    }
    if (!res.destroyed) res.end();
  })();
}

// What the relay took from its connections to an origin, wherever the origin's
// own count may stand: it counts what lies in the buffers of a connection.
const taken = client => client.sockets.reduce((sum, socket) => sum + socket.bytesRead, 0);

test('mismatched playback preempts stalled prepared ahead and MKV tail; partial open-ended reads never drain', async t => {
  // 1) Stalled prepared ahead preempted by mismatched playback.
  const data = syntheticMp4(120000, 600000), indexEnd = 120024;
  let stalledAhead = 0;
  const aheadOrigin = await makeOrigin(t, data, {
    onRequest(req, res) {
      if (req.url === '/signed' && req.headers.range === `bytes=${indexEnd}-${data.length - 1}`) {
        stalledAhead++;
        return true; // stall prepared ahead forever
      }
      return false;
    }
  });
  const client1 = trackClientSockets(t, new Set([aheadOrigin.port]));
  const relay1 = await openRelay(aheadOrigin.url, 'video/mp4', null, 'Velvo', {fastStart: true, warmSeconds: 0});
  t.after(() => relay1.close());
  assert.ok((await readRange(relay1.url, 0, indexEnd - 1)).equals(data.subarray(0, indexEnd)));
  await until(() => stalledAhead === 1, 'prepared ahead started and stalled');
  // Mismatched playback at offset past ahead's start (or well into file): here test a read before ahead? No,
  // read outside ahead's range or read from indexEnd+0? Ahead covers [indexEnd, data.length-1]; use larger file so offset > ahead end!
  relay1.close();
  await until(() => client1.open === 0, 'relay1 closed');

  const big = syntheticMp4(120000, 5 * 1024 * 1024), bigEnd = 120024;
  let bigStalled = 0;
  const aheadOrigin2 = await makeOrigin(t, big, {
    onRequest(req, res) {
      if (req.url === '/signed' && req.headers.range === `bytes=${bigEnd}-${bigEnd + 4 * 1024 * 1024 - 1}`) {
        bigStalled++;
        return true; // stall prepared ahead forever
      }
      return false;
    }
  });
  const client2 = trackClientSockets(t, new Set([aheadOrigin2.port]));
  const relay2 = await openRelay(aheadOrigin2.url, 'video/mp4', null, 'Velvo', {fastStart: true, warmSeconds: 0});
  t.after(() => relay2.close());
  assert.ok((await readRange(relay2.url, 0, bigEnd - 1)).equals(big.subarray(0, bigEnd)));
  await until(() => bigStalled === 1, 'big prepared ahead stalled');
  const mismatchStart = bigEnd + 4 * 1024 * 1024 + 1000;
  const t0 = Date.now();
  assert.ok((await readRange(relay2.url, mismatchStart, mismatchStart + 9999)).equals(big.subarray(mismatchStart, mismatchStart + 10000)));
  assert.ok(Date.now() - t0 < 1500, 'playback was not blocked behind stalled mismatched ahead');
  assert.equal(client2.peak, 1, 'preemption kept peak sockets <= 1');
  relay2.close();
  await until(() => client2.open === 0, 'relay2 closed');

  // 2) Stalled MKV tail preempted by mismatched playback.
  const mkvData = cuesAtTheEndMkv();
  let tailStalled = 0;
  const mkvOrigin = await makeOrigin(t, mkvData, {
    onRequest(req, res) {
      if (req.url === '/signed' && req.headers.range && !req.headers.range.startsWith('bytes=0-') && Number(req.headers.range.slice(6).split('-')[0]) > 2 * 1024 * 1024) {
        tailStalled++;
        return true; // stall MKV tail forever
      }
      return false;
    }
  });
  const client3 = trackClientSockets(t, new Set([mkvOrigin.port]));
  const relay3 = await openRelay(mkvOrigin.url, 'video/x-matroska', null, 'Velvo', {fastStart: true, warmSeconds: 100});
  t.after(() => relay3.close());
  await until(() => tailStalled === 1, 'MKV tail started and stalled');
  const tMkv = Date.now();
  assert.ok((await readRange(relay3.url, 100000, 119999)).equals(mkvData.subarray(100000, 120000)));
  assert.ok(Date.now() - tMkv < 1500, 'playback was not blocked behind stalled MKV tail');
  assert.equal(client3.peak, 1);
  relay3.close();
  await until(() => client3.open === 0, 'relay3 closed');

  // 3) Partial read of an open-ended 16 MiB upstream response destroys promptly without draining.
  const huge = syntheticMp4(120000, 16 * 1024 * 1024);
  let bytesSent = 0, waiting = false, finished = null;
  const openEndedOrigin = await makeOrigin(t, huge, {
    onRequest(req, res) {
      if (req.url === '/signed') {
        const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
        const start = +m[1], end = m[2] ? +m[2] : huge.length - 1;
        res.writeHead(206, {'Content-Range': `bytes ${start}-${end}/${huge.length}`, 'Content-Length': String(end - start + 1)});
        res.once('close', () => { finished = res.writableFinished; });
        let at = start;
        function push() {
          waiting = false;
          while (at <= end && !res.destroyed) {
            const next = Math.min(end + 1, at + 32768);
            bytesSent += next - at;
            const ok = res.write(huge.subarray(at, next));
            at = next;
            if (!ok) { waiting = true; res.once('drain', push); return; }
          }
          if (!res.destroyed) res.end();
        }
        push();
        return true;
      }
      return false;
    }
  });
  const client4 = trackClientSockets(t, new Set([openEndedOrigin.port]));
  const relay4 = await openRelay(openEndedOrigin.url, 'video/mp4', null, 'Velvo', {fastStart: true});
  t.after(() => relay4.close());
  assert.ok((await readRange(relay4.url, 0, 79999)).equals(huge.subarray(0, 80000)));
  // The origin waits for room: where the relay still read, it would not wait
  // long. What the relay took then is the 80000 bytes it gave, and what Node
  // holds of a paused response, a few reads of the socket of 64 KiB each.
  await until(() => waiting, 'the origin waits for room');
  await pause(40);
  const took = taken(client4);
  assert.ok(took < 1024 * 1024, 'partial open-ended read did not drain 16 MiB body (took ' + took + ', origin wrote ' + bytesSent + ')');
  await pause(40);
  assert.equal(taken(client4), took, 'the relay takes nothing more');
  relay4.close();
  await until(() => client4.open === 0 && finished !== null, 'relay4 closed');
  assert.equal(finished, false, 'the answer was given up, not drained');
});

// Client sockets as the transport's agents create them, in order. open and
// close carry the socket's number, and with destroys the first destroy() call
// on it too; peak is the most open at once and ids maps a socket to its number.
function agentSockets(t, {destroys = false} = {}) {
  const log = {events: [], open: 0, peak: 0, created: 0, ids: new Map()};
  const real = http.Agent.prototype.createConnection;
  t.mock.method(http.Agent.prototype, 'createConnection', function (...args) {
    const socket = real.apply(this, args);
    const id = ++log.created;
    log.ids.set(socket, id);
    log.open++;
    if (log.open > log.peak) log.peak = log.open;
    log.events.push('open' + id);
    if (destroys) {
      const destroy = socket.destroy;
      socket.destroy = function (...rest) {
        if (!this.destroyed) log.events.push('destroy' + id);
        return destroy.apply(this, rest);
      };
    }
    socket.once('close', () => { log.open--; log.events.push('close' + id); });
    return socket;
  });
  return log;
}

// Every socket closed before the next one opened.
function assertSerial(log, label) {
  for (let i = 1; i <= log.created; i++) {
    const closed = log.events.indexOf('close' + i), next = log.events.indexOf('open' + (i + 1));
    assert.ok(closed >= 0 && (next < 0 || closed < next), label + ': socket ' + i + ' closed before the next opened (' + log.events.join(',') + ')');
  }
  assert.equal(log.peak, 1, label + ': never more than one client socket');
}

// Runs fn at a chosen moment after the caller's synchronous code: at once,
// after n promise hops, on the next tick or on the next turn of the loop.
function at(when, fn) {
  if (when === 'sync') { fn(); return Promise.resolve(); }
  if (when === 'tick') return new Promise(resolve => process.nextTick(() => { fn(); resolve(); }));
  if (when === 'immediate') return new Promise(resolve => setImmediate(() => { fn(); resolve(); }));
  let hops = Promise.resolve();
  for (let i = 0; i < when; i++) hops = hops.then(() => {});
  return hops.then(fn);
}
const MOMENTS = ['sync', 0, 1, 2, 3, 4, 5, 6, 8, 12, 'tick', 'immediate'];

// A plain loopback origin for transport-level tests. routes[path](req, res)
// returning true handles the request; otherwise the exact range is served.
async function rangeOrigin(t, data, routes = {}) {
  const hits = {};
  const server = http.createServer((req, res) => {
    hits[req.url] = (hits[req.url] || 0) + 1;
    if (routes[req.url] && routes[req.url](req, res) === true) return;
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const start = Number(m[1]), end = Math.min(m[2] ? Number(m[2]) : data.length - 1, data.length - 1);
    res.writeHead(206, {'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': String(end - start + 1)});
    res.end(data.subarray(start, end + 1));
  });
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return {port: server.address().port, hits, sockets};
}

async function body(res) {
  const parts = [];
  for await (const part of res) parts.push(part);
  return Buffer.concat(parts);
}

test('an origin that switches protocols (101) before headers fails that request once, and the queue goes on', {timeout: 10000}, async t => {
  const data = syntheticMp4(1000, 4000);
  const origin = await rangeOrigin(t, data, {
    '/upgrade'(req) {
      req.socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: synthetic\r\n\r\n');
      return true;
    }
  });
  const sockets = agentSockets(t);
  const transport = createTransport({activeTimeoutMs: 5000, idleTimeoutMs: 5000});
  t.after(() => transport.close());
  const base = `http://127.0.0.1:${origin.port}`;
  // A reused keep-alive socket first, so a retry as stale would show.
  assert.ok((await body(await transport.request(new URL(base + '/x'), 'bytes=0-9', {userAgent: 'Velvo'}))).equals(data.subarray(0, 10)));
  const upgrading = {userAgent: 'Velvo'}, queued = {userAgent: 'Velvo'};
  const active = transport.request(new URL(base + '/upgrade'), 'bytes=10-19', upgrading);
  const waiting = transport.request(new URL(base + '/x'), 'bytes=20-29', queued);
  await assert.rejects(active, /Upstream closed before response/);
  assert.equal(upgrading.request, null, 'the failed request handle is cleared');
  assert.ok((await body(await waiting)).equals(data.subarray(20, 30)), 'the queued request goes out after the 101');
  assert.ok((await body(await transport.request(new URL(base + '/x'), 'bytes=30-39', {userAgent: 'Velvo'}))).equals(data.subarray(30, 40)));
  assert.equal(origin.hits['/upgrade'], 1, 'a 101 is never retried');
  assert.equal(sockets.peak, 1, 'never more than one client socket');
  transport.close();
  await until(() => sockets.open === 0, 'sockets closed after close()');
});

test('a stalled DNS lookup is bounded by the setup timeout, never retried, and the queue goes on', {timeout: 10000}, async t => {
  const data = syntheticMp4(1000, 4000);
  const origin = await rangeOrigin(t, data);
  let lookups = 0;
  // Offline only: the first lookup of localhost never answers, later ones
  // answer loopback, and nothing else is ever resolved.
  t.mock.method(dns, 'lookup', function (hostname, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    if (hostname !== 'localhost') { process.nextTick(callback, new Error('offline test')); return; }
    if (++lookups === 1) return;
    if (options && options.all) process.nextTick(callback, null, [{address: '127.0.0.1', family: 4}]);
    else process.nextTick(callback, null, '127.0.0.1', 4);
  });
  const sockets = agentSockets(t);
  const transport = createTransport({activeTimeoutMs: 150, idleTimeoutMs: 5000});
  t.after(() => transport.close());
  const stalled = {userAgent: 'Velvo'};
  const started = Date.now();
  const active = transport.request(new URL(`http://localhost:${origin.port}/x`), 'bytes=0-9', stalled);
  const waiting = transport.request(new URL(`http://127.0.0.1:${origin.port}/x`), 'bytes=10-19', {userAgent: 'Velvo'});
  await assert.rejects(active, /Upstream timeout/);
  assert.ok(Date.now() - started < 3000, 'bounded by the setup timeout, not the system connect timeout');
  assert.equal(stalled.request, null);
  assert.ok((await body(await waiting)).equals(data.subarray(10, 20)), 'the queued request goes out after the timeout');
  assert.equal(lookups, 1, 'a timed-out setup is never retried');
  // The same origin works again on this transport.
  assert.ok((await body(await transport.request(new URL(`http://localhost:${origin.port}/x`), 'bytes=20-29', {userAgent: 'Velvo'}))).equals(data.subarray(20, 30)));
  assert.equal(lookups, 2);
  assert.equal(origin.hits['/x'], 2, 'the stalled request never reached the origin');
  assert.equal(sockets.peak, 1, 'never more than one client socket');
  transport.close();
  await until(() => sockets.open === 0, 'sockets closed after close()');
});

test('an idle socket destroyed on the client closes before its same-origin replacement, which is never taken as reused', {timeout: 10000}, async t => {
  const data = syntheticMp4(1000, 4000);
  const origin = await rangeOrigin(t, data, {
    '/reset'(req) { req.socket.destroy(); return true; }
  });
  const sockets = agentSockets(t);
  const transport = createTransport({activeTimeoutMs: 5000, idleTimeoutMs: 5000});
  t.after(() => transport.close());
  const base = `http://127.0.0.1:${origin.port}`;
  const first = await transport.request(new URL(base + '/x'), 'bytes=0-9', {userAgent: 'Velvo'});
  const idle = first.socket;
  assert.ok((await body(first)).equals(data.subarray(0, 10)));
  // Destroyed right after the drained request, before it emitted 'close'.
  idle.destroy();
  // The fresh socket resets before headers: a stale retry would send it twice.
  await assert.rejects(transport.request(new URL(base + '/reset'), 'bytes=10-19', {userAgent: 'Velvo'}), /socket hang up|ECONNRESET/);
  assert.equal(origin.hits['/reset'], 1, 'a fresh socket is never retried as stale');
  assert.deepEqual(sockets.events.slice(0, 3), ['open1', 'close1', 'open2'], 'the old socket closed before its replacement opened');
  assert.ok((await body(await transport.request(new URL(base + '/x'), 'bytes=20-29', {userAgent: 'Velvo'}))).equals(data.subarray(20, 30)));
  assert.equal(sockets.peak, 1, 'never more than one client socket');
  transport.close();
  await until(() => sockets.open === 0, 'sockets closed after close()');
  for (let i = 1; i <= sockets.created; i++) {
    const opened = sockets.events.indexOf('open' + i), closed = sockets.events.indexOf('close' + i), next = sockets.events.indexOf('open' + (i + 1));
    assert.ok(opened < closed && (next < 0 || closed < next), 'socket ' + i + ' closed before the next opened');
  }
});

test('an idle socket destroyed one promise hop after the next request starts still closes before its replacement opens', {timeout: 10000}, async t => {
  // The exact interleaving a review found: the last check for a stray socket
  // must not be separated from creating the request by a single await.
  const data = syntheticMp4(1000, 4000);
  const origin = await rangeOrigin(t, data);
  const sockets = agentSockets(t, {destroys: true});
  const transport = createTransport({activeTimeoutMs: 5000, idleTimeoutMs: 5000});
  t.after(() => transport.close());
  const url = new URL(`http://127.0.0.1:${origin.port}/x`);
  const first = await transport.request(url, 'bytes=0-9', {userAgent: 'Velvo'});
  const firstSocket = first.socket;            // Node clears it once pooled
  assert.ok((await body(first)).equals(data.subarray(0, 10)));
  await new Promise(setImmediate);             // its socket is free now
  const pending = transport.request(url, 'bytes=10-19', {userAgent: 'Velvo'});
  await Promise.resolve().then(() => firstSocket.destroy());
  assert.ok((await body(await pending)).equals(data.subarray(10, 20)));
  assert.deepEqual(sockets.events.slice(0, 4), ['open1', 'destroy1', 'close1', 'open2']);
  transport.close();
  await until(() => sockets.open === 0, 'sockets closed after close()');
  assertSerial(sockets, 'one hop');
});

test('an idle socket destroyed at any moment around the next request never overlaps its replacement', {timeout: 30000}, async t => {
  const data = syntheticMp4(1000, 4000);
  const origin = await rangeOrigin(t, data);
  const url = new URL(`http://127.0.0.1:${origin.port}/x`);
  for (const peer of [false, true]) for (const when of MOMENTS) {
    const label = (peer ? 'origin' : 'client') + ' destroy at ' + when;
    const sockets = agentSockets(t, {destroys: true});
    const transport = createTransport({activeTimeoutMs: 5000, idleTimeoutMs: 5000});
    const first = await transport.request(url, 'bytes=0-9', {userAgent: 'Velvo'});
    const firstSocket = first.socket;
    assert.ok((await body(first)).equals(data.subarray(0, 10)), label);
    await new Promise(setImmediate);
    const before = origin.hits['/x'];
    // The origin's side of the same connection, found by the client's port.
    const peerSocket = [...origin.sockets].find(one => one.remotePort === firstSocket.localPort);
    const pending = transport.request(url, 'bytes=10-19', {userAgent: 'Velvo'});
    await at(when, () => (peer ? peerSocket : firstSocket).destroy());
    assert.ok((await body(await pending)).equals(data.subarray(10, 20)), label + ': exact bytes');
    // Sent once on a fresh socket, or once more after a reused one reset.
    assert.ok(origin.hits['/x'] - before <= 2, label + ': at most one transparent retry');
    transport.close();
    await until(() => sockets.open === 0, label + ': sockets closed');
    assertSerial(sockets, label);
    t.mock.restoreAll();
  }
});

// Node 24 gives up an idle socket that has bytes waiting (the origin's close,
// say) as it hands it to a request: in addRequest, where it opens the next one
// at once, or just before the request learns of it, which then fails without
// having been sent. Both are done here on purpose, whatever the runtime.
test('an idle socket Node gives up as it hands it to the next request closes before its replacement opens', {timeout: 10000}, async t => {
  const data = syntheticMp4(1000, 4000);
  const origin = await rangeOrigin(t, data);
  const sockets = agentSockets(t, {destroys: true});
  const realAdd = http.Agent.prototype.addRequest;
  let dropped = 0;
  t.mock.method(http.Agent.prototype, 'addRequest', function () {
    for (const name of Object.keys(this.freeSockets)) {
      for (const socket of this.freeSockets[name].splice(0)) { dropped++; socket.destroy(); }
      delete this.freeSockets[name];
    }
    return realAdd.apply(this, arguments);
  });
  const transport = createTransport({activeTimeoutMs: 5000, idleTimeoutMs: 5000});
  t.after(() => transport.close());
  const url = new URL(`http://127.0.0.1:${origin.port}/x`);
  assert.ok((await body(await transport.request(url, 'bytes=0-9', {userAgent: 'Velvo'}))).equals(data.subarray(0, 10)));
  await new Promise(setImmediate);             // its socket is free now
  assert.ok((await body(await transport.request(url, 'bytes=10-19', {userAgent: 'Velvo'}))).equals(data.subarray(10, 20)));
  assert.equal(dropped, 1);
  assert.equal(origin.hits['/x'], 2, 'each request reached the origin once');
  assert.deepEqual(sockets.events.slice(0, 4), ['open1', 'destroy1', 'close1', 'open2']);
  transport.close();
  await until(() => sockets.open === 0, 'sockets closed after close()');
  assertSerial(sockets, 'given up in addRequest');
});

test('a request Node fails on a reused idle socket before it names the socket is sent once more, on a fresh socket', {timeout: 10000}, async t => {
  const data = syntheticMp4(1000, 4000);
  const origin = await rangeOrigin(t, data);
  const sockets = agentSockets(t, {destroys: true});
  const realOnSocket = http.ClientRequest.prototype.onSocket;
  let failed = 0;
  t.mock.method(http.ClientRequest.prototype, 'onSocket', function (socket, err) {
    if (err || !this.reusedSocket || failed) return realOnSocket.apply(this, arguments);
    failed++;
    socket.on('error', () => {});
    const reset = new Error('socket hang up');
    reset.code = 'ECONNRESET';
    return realOnSocket.call(this, socket, reset);
  });
  const transport = createTransport({activeTimeoutMs: 5000, idleTimeoutMs: 5000});
  t.after(() => transport.close());
  const url = new URL(`http://127.0.0.1:${origin.port}/x`);
  assert.ok((await body(await transport.request(url, 'bytes=0-9', {userAgent: 'Velvo'}))).equals(data.subarray(0, 10)));
  await new Promise(setImmediate);
  assert.ok((await body(await transport.request(url, 'bytes=10-19', {userAgent: 'Velvo'}))).equals(data.subarray(10, 20)));
  assert.equal(failed, 1);
  assert.equal(origin.hits['/x'], 2, 'the failed attempt was never sent; the retry was, once');
  transport.close();
  await until(() => sockets.open === 0, 'sockets closed after close()');
  assert.equal(sockets.created, 2);
  assertSerial(sockets, 'failed before the request learned of it');
});

test('a lease canceled while it waits for a socket to close never touches the agent or socket of the next one', {timeout: 30000}, async t => {
  const data = syntheticMp4(1000, 4000);
  const origin = await rangeOrigin(t, data);
  const url = new URL(`http://127.0.0.1:${origin.port}/x`);
  for (const when of MOMENTS) {
    const label = 'cancel at ' + when;
    const sockets = agentSockets(t, {destroys: true});
    const transport = createTransport({activeTimeoutMs: 5000, idleTimeoutMs: 5000});
    const first = await transport.request(url, 'bytes=0-9', {userAgent: 'Velvo'});
    const firstSocket = first.socket;
    assert.ok((await body(first)).equals(data.subarray(0, 10)), label);
    await new Promise(setImmediate);
    const canceled = {userAgent: 'Velvo'}, next = {userAgent: 'Velvo'};
    const doomed = transport.request(url, 'bytes=10-19', canceled).then(() => 'sent', err => err.message);
    firstSocket.destroy();                     // so the first lease waits for its close
    const following = transport.request(url, 'bytes=20-29', next);
    await at(when, () => { if (canceled.request) canceled.request.destroy(new Error('Canceled by test')); });
    const response = await following;
    const id = sockets.ids.get(response.socket);
    assert.ok((await body(response)).equals(data.subarray(20, 30)), label + ': the next lease gets exact bytes');
    sockets.events.push('done');
    const outcome = await doomed;
    assert.ok(outcome === 'Canceled by test' || outcome === 'sent', label + ': ' + outcome);
    const destroyedEarly = sockets.events.indexOf('destroy' + id), done = sockets.events.indexOf('done');
    assert.ok(destroyedEarly < 0 || destroyedEarly > done, label + ': the next lease\'s socket was not destroyed under it');
    transport.close();
    await until(() => sockets.open === 0, label + ': sockets closed');
    sockets.events.splice(sockets.events.indexOf('done'), 1);
    assertSerial(sockets, label);
    t.mock.restoreAll();
  }
});

// Origin answers as Node 12 (v12.22.12) has them. Destroying one destroys its
// socket and nothing more, and none is destroyed by itself after its end, so
// one that came whole but was not read to its end is told nothing. One still
// coming is destroyed as on Node 26, as Node 12 aborts it once its socket
// closes, and so is one read to its end, which only Node 26's async iterator
// destroys, leaving its socket.
function node12Answers(t) {
  const realEmit = http.ClientRequest.prototype.emit, realDestroy = http.IncomingMessage.prototype.destroy;
  t.mock.method(http.ClientRequest.prototype, 'emit', function (name, res) {
    if (name === 'response' && res && res._readableState) res._readableState.autoDestroy = false;
    return realEmit.apply(this, arguments);
  });
  t.mock.method(http.IncomingMessage.prototype, 'destroy', function (error) {
    if (!this.complete || this.readableEnded) return realDestroy.apply(this, arguments);
    if (this.socket) this.socket.destroy(error);
    return this;
  });
}

test('with Node 12 destroy, an answer given up unread frees the one origin socket: refusals, redirects with or without a length, a range; answers read late keep it', {timeout: 30000}, async t => {
  node12Answers(t);
  const data = syntheticMp4(1000, 12000);
  const page = Buffer.alloc(997, 32);
  const origin = await rangeOrigin(t, data, {
    '/refused'(req, res) { res.writeHead(403, {'Content-Length': '0'}).end(); return true; },
    '/refused-page'(req, res) { res.writeHead(403, {'Content-Length': String(page.length)}).end(page); return true; },
    // No length: an empty chunked body.
    '/moved'(req, res) { res.writeHead(302, {Location: '/x'}).end(); return true; },
    '/moved-page'(req, res) { res.writeHead(302, {Location: '/x', 'Content-Length': String(page.length)}).end(page); return true; },
    '/closing'(req, res) {
      res.writeHead(206, {'Content-Range': `bytes 0-12999/${data.length}`, 'Content-Length': '13000', Connection: 'close'});
      res.end(data.subarray(0, 13000));
      return true;
    }
  });
  const sockets = agentSockets(t);
  const transport = createTransport({activeTimeoutMs: 5000, idleTimeoutMs: 5000});
  t.after(() => transport.close());
  const ask = (path, from, to) => transport.request(new URL(`http://127.0.0.1:${origin.port}${path}`), `bytes=${from}-${to}`, {userAgent: 'Velvo'});
  let at = 0;
  for (const path of ['/refused', '/refused-page', '/moved', '/moved-page', '/x']) {
    const given = await ask(path, 0, 12999);
    const next = ask('/next', at, at + 99), then = ask('/then', at + 100, at + 199), before = origin.hits['/then'] || 0;
    await until(() => given.complete, path + ': came whole');
    // Given up unread, twice.
    given.destroy();
    given.destroy();
    const answer = await within(next, 2000, path + ': the next request');
    const id = sockets.ids.get(answer.socket);
    // Read late, the next answer keeps the slot: nothing else goes out.
    await pause(50);
    assert.equal(origin.hits['/then'] || 0, before, path + ': one request at a time');
    // Given up again after its socket was replaced: the new one is untouched.
    given.destroy();
    assert.ok((await body(answer)).equals(data.subarray(at, at + 100)), path + ': exact');
    const reused = await within(then, 2000, path + ': the one after');
    assert.equal(sockets.ids.get(reused.socket), id, path + ': its socket is kept for the one after');
    assert.ok((await body(reused)).equals(data.subarray(at + 100, at + 200)), path + ': exact after');
    at += 200;
  }
  // Read late after the origin closed its connection: every byte is still
  // there, and nothing else goes out before.
  const closing = await ask('/closing', 0, 12999);
  const id = sockets.ids.get(closing.socket);
  const after = ask('/after', 0, 99);
  await until(() => sockets.events.includes('close' + id), 'the origin closed the connection');
  await pause(50);
  assert.equal(origin.hits['/after'] || 0, 0, 'nothing goes out before it is read');
  assert.ok((await body(closing)).equals(data.subarray(0, 13000)), 'every byte read late');
  assert.ok((await body(await within(after, 2000, 'after the closed answer'))).equals(data.subarray(0, 100)));
  for (const path of ['/refused', '/refused-page', '/moved', '/moved-page', '/x', '/closing', '/after']) assert.equal(origin.hits[path], 1, path);
  transport.close();
  await until(() => sockets.open === 0, 'sockets closed');
  // Each answer given up cost its socket, and only that one.
  assert.equal(sockets.created, 7);
  assertSerial(sockets, 'Node 12 destroy');
});

test('a stale reused socket reset during an index read retries once and counts one logical request per range', async t => {
  for (const secure of [false, true]) {
    const data = syntheticMp4(400000, 300000), indexEnd = 400024;
    const late = `bytes=300000-${indexEnd - 1}`;
    let injected = 0;
    // A weak tag: no index read is widened (see the index bridge), and the
    // opening answer, parked after the first read, is given up after 30 ms,
    // so that each later read asks for exactly its range.
    const origin = await makeOrigin(t, data, {
      secure,
      etag: 'W/"keepalive"',
      onRequest(req, res, stats) {
        const used = stats.requests.filter(r => r.connection === req.socket.__id).length - 1;
        if (req.url === '/signed' && req.headers.range === late && used > 0 && !injected) {
          injected++;
          req.socket.destroy();
          return true;
        }
        return false;
      }
    });
    const client = trackClientSockets(t, new Set([origin.port]));
    let resumed = 0, watcherResets = 0, indexSummary = null;
    const relay = await openRelay(origin.url, 'video/mp4', () => { resumed++; }, 'Velvo', {
      fastStart: true,
      ca: CA.cert,
      indexBridgeIdleMs: 30,
      onDelivery(phase, values) { if (phase === 'index') indexSummary = values; }
    });
    t.after(() => relay.close());
    relay.watch(() => ({observe() {}, reset() { watcherResets++; }, stop() {}}));
    // The opening answer serves the first read. The second ends exactly where
    // its upstream range does, so its socket is kept for the third.
    assert.ok((await readRange(relay.url, 0, 79999)).equals(data.subarray(0, 80000)));
    await pause(120);
    assert.ok((await readRange(relay.url, 80000, 299999)).equals(data.subarray(80000, 300000)));
    const kept = origin.stats.reads.at(-1)[2];
    assert.ok((await readRange(relay.url, 300000, indexEnd - 1)).equals(data.subarray(300000, indexEnd)));
    await until(() => indexSummary, 'index delivery summary');
    const indexRequests = origin.stats.requests.filter(r => r.url === '/signed' && Number(/^bytes=(\d+)/.exec(r.range)[1]) > 0);
    assert.equal(injected, 1, 'the reset hit the kept socket');
    assert.equal(indexRequests.length, 3, 'two ranges, one sent twice after the reset');
    assert.equal(indexRequests[1].connection, kept, 'the reset request was on the kept socket');
    assert.notEqual(indexRequests[2].connection, kept, 'the retry went out on a fresh socket');
    assert.equal(indexSummary.requests, 2, 'the transparent retry adds no logical index request');
    assert.equal(indexSummary.fullHit, 0);
    assert.equal(resumed, 0, 'no resumed event');
    assert.equal(watcherResets, 0, 'no watcher reset');
    assert.equal(client.peak, 1);
    assert.equal(client.closedBeforeNext, true);
    relay.close();
    await until(() => client.open === 0, 'sockets closed');
  }
});

// Node 12 (webOS) destroys the socket of a response that is destroyed, also
// after it ended whole and its socket went back to the transport, which may
// have given it to the next request already: such a response keeps its socket
// and is not destroyed by itself at its end. Here that is so for the relay's
// answers and every destroy the relay makes itself. Answers of the index bridge that end whole,
// as well as exact ones, leave their socket to the next read: one asked for
// exactly (weak tag), one widened whose last chunk filled the index, and one
// widened, parked and handed on to the next read, which reads it to its end.
test('with Node 12 destroy, answers that ended whole leave their socket to the next read: exact, widened, parked and handed on', {timeout: 30000}, async t => {
  const realDestroy = http.IncomingMessage.prototype.destroy, realEmit = http.ClientRequest.prototype.emit;
  const sockets = new WeakMap();
  let relayDestroys = 0;
  t.mock.method(http.ClientRequest.prototype, 'emit', function (name, res) {
    if (name === 'response' && res && res._readableState) {
      res._readableState.autoDestroy = false;
      sockets.set(res, res.socket);
    }
    return realEmit.apply(this, arguments);
  });
  t.mock.method(http.IncomingMessage.prototype, 'destroy', function (error) {
    const socket = this.socket || sockets.get(this);
    if (socket && !socket.destroyed && /vod-relay\.js/.test(new Error().stack)) {
      relayDestroys++;
      socket.destroy(error);
    }
    return realDestroy.call(this, error);
  });
  for (const [etag, pieces] of [['W/"weak"', false], ['"strong"', false], ['"strong"', true]]) {
    const label = etag + (pieces ? ' in pieces' : '');
    // An index larger than what the opening answer brings into memory with
    // its chunks: about 128 KiB on Node 26, about 192 KiB on Node 12, which
    // joins what it buffered. A smaller one would be in memory whole there.
    const data = syntheticMp4(800000, 300000), indexEnd = 800024;
    const origin = await makeOrigin(t, data, {etag, onRequest(req, res, stats) {
      const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
      if (!pieces || req.url !== '/signed' || !m || +m[1] === 0 || +m[2] !== indexEnd - 1) return false;
      // The rest of the index comes 4 KiB at a time, so that a read ends in it.
      const from = +m[1], to = +m[2];
      stats.reads.push([from, to, req.socket.__id]);
      res.writeHead(206, {'Content-Range': `bytes ${from}-${to}/${data.length}`, 'Content-Length': String(to - from + 1), ETag: etag});
      let at = from;
      const step = () => {
        if (res.destroyed) return;
        const next = Math.min(to + 1, at + 4096);
        res.write(data.subarray(at, next));
        at = next;
        if (at > to) res.end(); else setTimeout(step, 2);
      };
      step();
      return true;
    }});
    const client = trackClientSockets(t, new Set([origin.port]));
    const relay = await openRelay(origin.url, 'video/mp4', null, 'Velvo', {fastStart: true, indexBridgeIdleMs: 30});
    t.after(() => relay.close());
    // The opening answer is parked after the first read and given up 30 ms on.
    assert.ok((await readRange(relay.url, 0, 79999)).equals(data.subarray(0, 80000)));
    await pause(120);
    const connBefore = origin.stats.connections, readsBefore = origin.stats.reads.length;
    // Index reads, one after the other, the first going on past what is in
    // memory, then exact reads of the media.
    const ranges = [[80000, 549999], [550000, 719999], [720000, indexEnd - 1]];
    for (let i = 0; i < 4; i++) ranges.push([indexEnd + i * 30000, indexEnd + i * 30000 + 29999]);
    for (const [start, end] of ranges) {
      assert.ok((await readRange(relay.url, start, end)).equals(data.subarray(start, end + 1)), label + ' ' + start);
    }
    // What the opening answer brought along is in memory already.
    const reads = origin.stats.reads.slice(readsBefore), index = reads.filter(([start]) => start < indexEnd);
    assert.deepEqual(reads.slice(index.length).map(([start, end]) => [start, end]), ranges.slice(3), label);
    if (etag === '"strong"') assert.deepEqual(index.map(([, end]) => end), [indexEnd - 1], label + ': widened once');
    else assert.ok(index.length > 1 && index.every(([, end]) => ranges.some(range => range[1] === end)), 'exact');
    assert.equal(origin.stats.connections - connBefore, 1, label + ': one socket for all of them');
    assert.equal(new Set(reads.map(r => r[2])).size, 1, label);
    assert.equal(client.peak, 1);
    relay.close();
    await until(() => client.open === 0, 'sockets closed');
  }
  assert.ok(relayDestroys > 0, 'the relay did give answers up');
});

test('a browser read outside stalled speculative work makes it yield, with exact bytes, one socket and no native hit; live native playback never yields', {timeout: 30000}, async t => {
  // 1) A stalled 4 MiB prepared ahead window, then the app's read beyond it.
  const big = syntheticMp4(120000, 5 * 1024 * 1024), bigEnd = 120024, window = 4 * 1024 * 1024;
  let stalled = 0, stalledClosed = 0;
  const aheadOrigin = await makeOrigin(t, big, {
    onRequest(req, res) {
      if (req.url === '/signed' && req.headers.range === `bytes=${bigEnd}-${bigEnd + window - 1}`) {
        stalled++;
        res.once('close', () => { stalledClosed++; });
        return true;
      }
      return false;
    }
  });
  const client1 = trackClientSockets(t, new Set([aheadOrigin.port]));
  let hits = 0;
  const milestones = [];
  const relay1 = await openRelay(aheadOrigin.url, 'video/mp4', null, 'Velvo', {
    fastStart: true, warmSeconds: 0, onHit() { hits++; }, onStartup(name) { milestones.push(name); }
  });
  t.after(() => relay1.close());
  assert.ok((await readRange(relay1.url, 0, bigEnd - 1)).equals(big.subarray(0, bigEnd)));
  await until(() => stalled === 1, 'prepared ahead started and stalled');
  const outside = bigEnd + window + 1000;
  const t1 = Date.now();
  assert.ok((await readRange(relay1.url, outside, outside + 9999, {Origin: 'null'})).equals(big.subarray(outside, outside + 10000)));
  assert.ok(Date.now() - t1 < 1500, 'the app\'s read did not wait behind the stalled prepared range');
  await until(() => stalledClosed === 1, 'the speculative request was given up');
  // What was prepared is gone: the player's own read there goes to the origin
  // and is no hit either.
  assert.ok((await readRange(relay1.url, bigEnd, bigEnd + 9999)).equals(big.subarray(bigEnd, bigEnd + 10000)));
  assert.equal(stalled, 1, 'the prepared range was not asked for again');
  assert.equal(hits, 0, 'no native prepared hit');
  assert.deepEqual(milestones.filter(name => /^prepared/.test(name)), [], 'no prepared end or stall');
  assert.equal(client1.peak, 1);
  assert.equal(client1.closedBeforeNext, true);
  relay1.close();
  await until(() => client1.open === 0, 'relay1 closed');

  // 2) A stalled MKV tail (its Cues for a warm resume), then the app's read.
  const mkvData = cuesAtTheEndMkv();
  let tailStalled = 0, tailClosed = 0;
  const mkvOrigin = await makeOrigin(t, mkvData, {
    onRequest(req, res) {
      if (req.url === '/signed' && req.headers.range && Number(req.headers.range.slice(6).split('-')[0]) > 2 * 1024 * 1024) {
        tailStalled++;
        res.once('close', () => { tailClosed++; });
        return true;
      }
      return false;
    }
  });
  const client2 = trackClientSockets(t, new Set([mkvOrigin.port]));
  let mkvHits = 0;
  const relay2 = await openRelay(mkvOrigin.url, 'video/x-matroska', null, 'Velvo', {
    fastStart: true, warmSeconds: 100, onHit() { mkvHits++; }
  });
  t.after(() => relay2.close());
  await until(() => tailStalled === 1, 'MKV tail started and stalled');
  const t2 = Date.now();
  assert.ok((await readRange(relay2.url, 100000, 119999, {Origin: 'null'})).equals(mkvData.subarray(100000, 120000)));
  assert.ok(Date.now() - t2 < 1500, 'the app\'s read did not wait behind the stalled tail');
  await until(() => tailClosed === 1, 'the tail request was given up');
  assert.equal(tailStalled, 1);
  assert.equal(mkvHits, 0, 'no native prepared hit');
  assert.equal(client2.peak, 1);
  assert.equal(client2.closedBeforeNext, true);
  relay2.close();
  await until(() => client2.open === 0, 'relay2 closed');

  // 3) Live native playback, held back by the player, never yields to the app.
  // Its answer comes no further ahead of the player than a slow network holds.
  const data = syntheticMp4(120000, 3 * 1024 * 1024), indexEnd = 120024;
  let live = null;
  const liveOrigin = await makeOrigin(t, data, {onRequest(req, res, stats) {
    if (req.url !== '/signed' || !(req.headers.range || '').startsWith(`bytes=${indexEnd}-`)) return false;
    pacedAnswer(req, res, stats, data, () => live ? live.length() : 0);
    return true;
  }});
  const client3 = trackClientSockets(t, new Set([liveOrigin.port]));
  let resumed = 0;
  const relay3 = await openRelay(liveOrigin.url, 'video/mp4', () => { resumed++; }, 'Velvo', {fastStart: true});
  t.after(() => relay3.close());
  assert.ok((await readRange(relay3.url, 0, indexEnd - 1)).equals(data.subarray(0, indexEnd)));
  live = nativeReader(relay3.url, indexEnd);
  await live.to(200000);
  const requestsBefore = liveOrigin.stats.reads.length;
  const appStart = indexEnd + 2 * 1024 * 1024;
  assert.ok(data.length > indexEnd + 200000 + AHEAD + 65536, 'the native answer cannot be over while the player holds back');
  let appDone = false;
  const appRead = readRange(relay3.url, appStart, appStart + 9999, {Origin: 'null'}).then(bytes => { appDone = true; return bytes; });
  await pause(150);
  assert.equal(liveOrigin.stats.reads.length, requestsBefore, 'the app\'s read waits for the one connection');
  assert.equal(appDone, false);
  assert.equal(live.ended(), false, 'native playback was not cut off');
  assert.ok((await live.all()).equals(data.subarray(indexEnd)), 'native playback got every byte of its one answer');
  assert.ok((await appRead).equals(data.subarray(appStart, appStart + 10000)));
  assert.equal(resumed, 0, 'native playback never reconnected');
  assert.equal(liveOrigin.stats.reads.length - requestsBefore, 1, 'one request for the app, after playback');
  assert.equal(client3.peak, 1);
  assert.equal(client3.closedBeforeNext, true);
  relay3.close();
  await until(() => client3.open === 0, 'relay3 closed');
});

// A relay whose 4 MiB prepared range (warm start) sends its first 32 KiB and
// then holds until resumeAhead(). With an app range, that read is held at the
// origin until releaseApp(). order lists every range the origin was asked for.
async function adoptedAhead(t, {appStart = null, holdApp = true, first = 32768} = {}) {
  const big = syntheticMp4(120000, 5 * 1024 * 1024), bigEnd = 120024, window = 4 * 1024 * 1024;
  const aheadRange = `bytes=${bigEnd}-${bigEnd + window - 1}`;
  const appRange = appStart === null ? null : `bytes=${appStart}-${appStart + 9999}`;
  const s = {big, bigEnd, window, aheadRange, appRange, order: [], resumeAhead: null, releaseApp: null, aheadClosed: false, aheadWhole: false, hits: 0};
  const send = (res, start, end) => {
    res.writeHead(206, {'Content-Range': `bytes ${start}-${end}/${big.length}`, 'Content-Length': String(end - start + 1), ETag: '"keepalive"'});
    return res;
  };
  const origin = await makeOrigin(t, big, {
    onRequest(req, res) {
      if (req.url !== '/signed') return false;
      s.order.push(req.headers.range);
      if (req.headers.range === aheadRange) {
        let at = bigEnd + first;
        send(res, bigEnd, bigEnd + window - 1).write(big.subarray(bigEnd, at));
        res.once('close', () => { s.aheadClosed = true; s.aheadWhole = res.writableFinished; });
        s.moreAhead = count => { const from = at; at += count; res.write(big.subarray(from, at)); };
        s.resumeAhead = () => res.end(big.subarray(at, bigEnd + window));
        return true;
      }
      if (holdApp && req.headers.range === appRange) {
        s.releaseApp = () => send(res, appStart, appStart + 9999).end(big.subarray(appStart, appStart + 10000));
        return true;
      }
      return false;
    }
  });
  s.origin = origin;
  s.client = trackClientSockets(t, new Set([origin.port]));
  s.relay = await openRelay(origin.url, 'video/mp4', null, 'Velvo', {fastStart: true, warmSeconds: 0, onHit() { s.hits++; }});
  t.after(() => s.relay.close());
  assert.ok((await readRange(s.relay.url, 0, bigEnd - 1)).equals(big.subarray(0, bigEnd)));
  await until(() => s.resumeAhead, 'the prepared range sent its first bytes and stalled');
  return s;
}
// The app's read, as the app makes it, and whether it has finished.
function appRead(s, start) {
  const out = {done: false};
  out.bytes = readRange(s.relay.url, start, start + 9999, {Origin: 'null'}).then(bytes => { out.done = true; return bytes; });
  return out;
}
const asked = (s, prefix) => s.order.findIndex(range => range.startsWith(prefix));

test('native playback reading a stalled prepared range keeps it, and its continuation goes before the app\'s read', {timeout: 30000}, async t => {
  // The reported case: playback has 32 KiB of the stalled 4 MiB prepared
  // response, and the app reads outside it. The app's origin response is held,
  // so playback would be stuck if the app went first.
  const s = await adoptedAhead(t, {appStart: 120024 + 4 * 1024 * 1024 + 200000});
  const live = nativeReader(s.relay.url, s.bigEnd);
  await live.to(32768);
  const app = appRead(s, s.bigEnd + s.window + 200000);
  await pause(150);
  assert.equal(asked(s, s.appRange), -1, 'the app\'s read waits outside the queue while playback reads the prepared range');
  assert.equal(s.aheadClosed, false, 'the prepared response was not taken away');
  s.resumeAhead();                             // within playback's own 1.2 s deadline
  assert.ok((await live.all()).equals(s.big.subarray(s.bigEnd)), 'playback got every byte, its continuation included');
  assert.equal(app.done, false);
  const continuation = asked(s, `bytes=${s.bigEnd + s.window}-`);
  assert.ok(continuation > 0, 'playback crossed the prepared end with a request of its own');
  assert.equal(asked(s, `bytes=${s.bigEnd + 32768}-`), -1, 'no fallback inside the prepared range');
  await until(() => s.releaseApp, 'the app\'s request reached the origin');
  assert.ok(asked(s, s.appRange) > continuation, 'the app\'s request went after playback\'s continuation');
  s.releaseApp();
  assert.ok((await app.bytes).equals(s.big.subarray(s.bigEnd + s.window + 200000, s.bigEnd + s.window + 210000)));
  assert.equal(s.hits, 1, 'one native prepared hit, none for the app');
  assert.equal(s.client.peak, 1);
  assert.equal(s.client.closedBeforeNext, true);
  s.relay.close();
  await until(() => s.client.open === 0, 'sockets closed');
});

// Reads pipelined on one connection to the relay, as a player may send them:
// [start, end, app] each, the last one open-ended when end is null. done
// resolves with what came back once the relay closed the connection, or null
// when it was closed here (close()). check() takes every response apart, in
// order, and compares its bytes.
function pipelinedReads(s, reads) {
  const {port, pathname} = new URL(s.relay.url);
  const socket = net.connect(+port, '127.0.0.1'), parts = [];
  let closedHere = false;
  socket.on('data', chunk => parts.push(chunk));
  socket.on('error', () => {});
  const done = new Promise(resolve => socket.on('close', () => resolve(closedHere ? null : Buffer.concat(parts))));
  socket.write(reads.map(([start, end, app], i) => `GET ${pathname} HTTP/1.1\r\nHost: 127.0.0.1\r\n` +
    `Range: bytes=${start}-${end === null ? '' : end}\r\n${app ? 'Origin: null\r\n' : ''}` +
    (i === reads.length - 1 ? 'Connection: close\r\n' : '') + '\r\n').join(''));
  return {
    done,
    close() { closedHere = true; socket.destroy(); },
    async check(label) {
      const all = await done;
      let at = 0;
      for (const [start, end] of reads) {
        const last = end === null ? s.big.length - 1 : end, sep = all.indexOf('\r\n\r\n', at);
        assert.ok(sep > at && all.toString('latin1', at, sep).startsWith('HTTP/1.1 206'), label + ': a response for ' + start);
        assert.ok(all.subarray(sep + 4, sep + 4 + last - start + 1).equals(s.big.subarray(start, last + 1)), label + ': the bytes of ' + start);
        at = sep + 4 + last - start + 1;
      }
      assert.equal(all.length, at, label + ': nothing more');
    }
  };
}

// The app's read before playback on the same connection to the relay: the
// relay writes their responses in that order, so playback that adopted the
// prepared bytes there cannot go on before the app's read is over, and that
// read does not wait for it. Nor does it wait for such playback on another
// connection, behind an app read of its own: each would wait for the other.
// Playback that can go on, on a connection of its own, still goes first.
// The app never gives up preparation that playback adopted: it waits for it
// in the queue for the one origin connection.
test('an app read pipelined before playback that adopted prepared bytes goes first, and the prepared range is kept', {timeout: 30000}, async t => {
  for (const kind of ['single', 'two apps', 'two connections', 'one of two closed', 'playback elsewhere', 'playback elsewhere ends']) {
    const s = await adoptedAhead(t, {holdApp: false}), end = s.bigEnd + s.window, base = s.order.length;
    // Playback on a connection of its own, reading the prepared range.
    const elsewhere = kind.startsWith('playback elsewhere') ? nativeReader(s.relay.url, s.bigEnd + 500) : null;
    if (elsewhere) await elsewhere.to(16384);
    const lines = [0, 1].slice(0, kind === 'two connections' || kind === 'one of two closed' ? 2 : 1).map(n => {
      const app = end + 150000 + n * 40000, reads = [[0, 2, false], [app, app + 19999, true]];
      if (kind === 'two apps') reads.push([app + 20000, app + 29999, true]);
      reads.push([s.bigEnd + n * 1000, null, false]);
      return {reads, pipe: pipelinedReads(s, reads)};
    });
    const appRanges = lines.map(line => line.reads.filter(r => r[2]).map(([a, b]) => `bytes=${a}-${b}`));
    await pause(150);
    // Playback is reading the prepared range, which is not taken from it: the
    // app's read waits behind it in the queue for the origin.
    assert.deepEqual(s.order.slice(base - 1), [s.aheadRange], kind + ': nothing asked before the preparation is over');
    assert.equal(s.aheadClosed, false, kind + ': the prepared response was kept');
    if (kind === 'one of two closed') lines[0].pipe.close();
    if (kind === 'playback elsewhere ends') elsewhere.close();
    s.resumeAhead();
    if (kind === 'playback elsewhere') assert.ok((await elsewhere.all()).equals(s.big.subarray(s.bigEnd + 500)), kind);
    for (const [n, line] of lines.entries()) {
      if (kind === 'one of two closed' && n === 0) assert.equal(await line.pipe.done, null);
      else await line.pipe.check(kind + ' ' + n);
    }
    assert.ok(s.aheadWhole, kind + ': the prepared response ended whole');
    const continuation = `bytes=${end}-`;
    assert.equal(s.order.filter(range => {
      const start = +/^bytes=(\d+)/.exec(range)[1];
      return start >= s.bigEnd && start < end;
    }).length, 1, kind + ': nothing asked again inside the prepared range');
    // The origin was asked for the app's reads after the preparation, and for
    // a continuation after the app's read before it on its connection.
    const labels = s.order.slice(base).map(range => range.startsWith(continuation) ? 'next' :
      appRanges.findIndex(list => list.includes(range)) >= 0 ? 'app' + appRanges.findIndex(list => list.includes(range)) : range);
    const expected = {
      'single': ['app0', 'next'],
      'two apps': ['app0', 'app0', 'next'],
      'two connections': ['app0', 'app1', 'next', 'next'],
      'one of two closed': ['app1', 'next'],
      'playback elsewhere': ['next', 'app0', 'next'],
      'playback elsewhere ends': ['app0', 'next']
    }[kind];
    if (kind === 'two connections') assert.deepEqual(labels.slice().sort(), expected.slice().sort(), kind + ' ' + labels);
    else assert.deepEqual(labels, expected, kind);
    if (kind === 'two connections') assert.ok(labels.indexOf('next') > 1, kind + ': both apps before any continuation');
    assert.equal(s.client.peak, 1, kind + ': one origin connection');
    assert.equal(s.client.closedBeforeNext, true, kind);
    s.relay.close();
    await until(() => s.client.open === 0, kind + ': sockets closed');
  }
});

// promise, or a failure once ms have passed.
async function within(promise, ms, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label + ': not within ' + ms + ' ms')), ms); })]);
  } finally { clearTimeout(timer); }
}
test('an app read pipelined before playback that adopted prepared bytes goes on after playback\'s stall deadline, also with more than a write\'s worth buffered, and keeps slow preparation', {timeout: 30000}, async t => {
  for (const kind of ['stalled 32 KiB', 'stalled 128 KiB', 'stalled 1 MiB', 'slow 128 KiB']) {
    const first = {'32 KiB': 32768, '128 KiB': 131072, '1 MiB': 1048576}[kind.replace(/^\S+ /, '')];
    const s = await adoptedAhead(t, {holdApp: false, first}), end = s.bigEnd + s.window, base = s.order.length;
    const app = end + 150000, appRange = `bytes=${app}-${app + 19999}`;
    // Playback reads all the first bytes on its connection behind the app's
    // read. Past a write's worth it waits for its player, which waits for the
    // app's read, which waits for the preparation: it cannot see a stall.
    const t0 = Date.now(), pipe = pipelinedReads(s, [[0, 2, false], [app, app + 19999, true], [s.bigEnd, null, false]]);
    if (kind.startsWith('slow')) {
      // Each pause is shorter than playback's 1.2 s deadline after new bytes.
      for (let i = 0; i < 3; i++) { await pause(700); s.moreAhead(65536); }
      await pause(700);
      s.resumeAhead();
    }
    await within(pipe.check(kind), kind.startsWith('slow') ? 6000 : 3000, kind);
    const labels = s.order.slice(base).map(range => {
      const start = +/^bytes=(\d+)/.exec(range)[1];
      return range === appRange ? 'app' : start === end ? 'next' : start > s.bigEnd && start < end ? 'fallback' : range;
    });
    if (kind.startsWith('slow')) {
      assert.ok(s.aheadWhole, kind + ': the prepared response ended whole');
      assert.deepEqual(labels, ['app', 'next'], kind);
    } else {
      assert.equal(s.aheadWhole, false, kind + ': the stalled preparation was given up');
      assert.deepEqual(labels, ['app', 'fallback'], kind + ': playback went on after the app, at its next byte');
    }
    assert.equal(s.client.peak, 1, kind + ': one origin connection');
    assert.equal(s.client.closedBeforeNext, true, kind);
    s.relay.close();
    await until(() => s.client.open === 0, kind + ': sockets closed');
  }
});
test('an app read goes on at once when playback that adopted prepared bytes closes, however late it leaves them, and when the pipeline holding them is abandoned', {timeout: 30000}, async t => {
  // Playback closes while it waits for more prepared bytes, and only wakes
  // up later: from its close it no longer counts as reading them.
  for (const late of [60, 600]) {
    const s = await adoptedAhead(t, {holdApp: false});
    const live = nativeReader(s.relay.url, s.bigEnd);
    await live.to(32768);
    const timer = global.setTimeout;
    let caught = 0;
    t.mock.method(global, 'setTimeout', (fn, ms, ...args) => {
      if (ms !== 25 || caught) return timer(fn, ms, ...args);
      caught++;                                // playback's next wait for prepared bytes
      return timer(fn, late, ...args);
    });
    await until(() => caught, 'playback waits for more prepared bytes');
    const start = s.bigEnd + s.window + 200000, app = appRead(s, start);
    await pause(12);
    assert.equal(app.done, false, late + ': waits while playback reads the prepared range');
    live.close();
    assert.ok((await within(app.bytes, 400, late + ': the app\'s read')).equals(s.big.subarray(start, start + 10000)));
    await until(() => s.aheadClosed, late + ': the preparation left by playback was given up');
    t.mock.restoreAll();
    assert.equal(s.client.peak, 1);
    s.relay.close();
    await until(() => s.client.open === 0, late + ': sockets closed');
  }
  // A pipeline whose playback adopted the prepared range, with an app read
  // before it and, in one case, after it, while an app read of another
  // connection waits for the origin too. The pipeline goes. With more than a
  // write's worth prepared, playback out of turn must not have Node stop
  // reading the connection, which would hide that the player left.
  for (const [order, first] of [['pipeline first', 32768], ['app third', 32768], ['app third', 131072]]) {
    const label = order + ' ' + first / 1024 + ' KiB';
    const s = await adoptedAhead(t, {holdApp: false, first}), end = s.bigEnd + s.window;
    const reads = [[0, 2, false], [end + 25000, end + 34999, true], [s.bigEnd, null, false]];
    if (order === 'app third') reads.push([end + 112000, end + 121999, true]);
    const pipe = pipelinedReads(s, reads);
    await pause(75);
    const start = end + 300000, app = appRead(s, start);
    await pause(100);
    assert.ok(!s.aheadClosed && !app.done, label + ': both wait for the preparation');
    pipe.close();
    assert.ok((await within(app.bytes, 1000, label + ': the remaining app read')).equals(s.big.subarray(start, start + 10000)));
    assert.equal(await pipe.done, null);
    await until(() => s.aheadClosed, label + ': the abandoned preparation was given up');
    // Past playback's stall deadline, nothing of the pipeline asks.
    await pause(1500);
    const left = reads.filter(read => read[2]).map(([a, b]) => `bytes=${a}-${b}`);
    assert.deepEqual(s.order.filter(range => left.includes(range)), [], label + ': no app read of the pipeline reached the origin');
    assert.equal(s.client.peak, 1);
    s.relay.close();
    await until(() => s.client.open === 0, label + ': sockets closed');
  }
});
test('on Node 12 a pipelined response that never had its turn does not close by itself: its read still ends with its connection, and a kept-alive connection keeps nothing of finished responses', {timeout: 30000}, async t => {
  // Node 12 closes no queued response when its connection closes, nor does
  // its destroy() (later Node does both).
  const destroy = http.ServerResponse.prototype.destroy;
  t.mock.method(http.ServerResponse.prototype, 'destroy', function (error) {
    if (this.socket) return destroy.call(this, error);
    this.once('socket', socket => socket.destroy(error));
    return this;
  });
  // The relay's responses: once over, nothing waits on one any more.
  const responses = [], writeHead = http.ServerResponse.prototype.writeHead;
  t.mock.method(http.ServerResponse.prototype, 'writeHead', function (...args) {
    responses.push(this);
    return writeHead.apply(this, args);
  });
  const waiting = () => responses.filter(res => res.listenerCount('close') > 1 || res.listenerCount('drain') > 0).length;
  // An abandoned pipeline, with an app read of another connection waiting.
  for (const [order, first] of [['pipeline first', 32768], ['app third', 131072]]) {
    const label = order + ' ' + first / 1024 + ' KiB';
    const s = await adoptedAhead(t, {holdApp: false, first}), end = s.bigEnd + s.window;
    const reads = [[0, 2, false], [end + 25000, end + 34999, true], [s.bigEnd, null, false]];
    if (order === 'app third') reads.push([end + 112000, end + 121999, true]);
    const pipe = pipelinedReads(s, reads);
    await pause(75);
    const start = end + 300000, app = appRead(s, start);
    await pause(100);
    assert.ok(!s.aheadClosed && !app.done, label + ': both wait for the preparation');
    pipe.close();
    assert.ok((await within(app.bytes, 1000, label + ': the remaining app read')).equals(s.big.subarray(start, start + 10000)));
    await pause(1300);
    const left = reads.filter(read => read[2]).map(([a, b]) => `bytes=${a}-${b}`);
    assert.deepEqual(s.order.filter(range => left.includes(range)), [], label + ': no app read of the pipeline reached the origin');
    assert.equal(waiting(), 0, label + ': nothing waits on a response that is over');
    assert.equal(s.client.peak, 1);
    assert.equal(s.client.closedBeforeNext, true, label);
    s.relay.close();
    await until(() => s.client.open === 0, label + ': sockets closed');
  }
  // Two pipelines whose playback adopted the preparation: one goes, the
  // other is answered whole, in order.
  {
    const s = await adoptedAhead(t, {holdApp: false}), end = s.bigEnd + s.window;
    const lines = [0, 1].map(n => {
      const app = end + 150000 + n * 40000;
      return pipelinedReads(s, [[0, 2, false], [app, app + 19999, true], [s.bigEnd + n * 1000, null, false]]);
    });
    await pause(65);
    lines[0].close();
    await pause(60);
    s.resumeAhead();
    assert.equal(await lines[0].done, null);
    await within(lines[1].check('the other pipeline'), 3000, 'the other pipeline');
    await pause(20);
    assert.equal(waiting(), 0, 'two pipelines: nothing waits on a response that is over');
    assert.equal(s.client.peak, 1);
    s.relay.close();
    await until(() => s.client.open === 0, 'two pipelines: sockets closed');
  }
  // Reads one after another on a connection kept alive leave no listener on
  // it, so none of them is kept once it finished.
  {
    const s = await adoptedAhead(t, {holdApp: false}), port = +new URL(s.relay.url).port, seen = [];
    const emit = net.Server.prototype.emit;
    t.mock.method(net.Server.prototype, 'emit', function (name, ...args) {
      if (name === 'connection' && args[0].localPort === port) seen.push(args[0]);
      return emit.call(this, name, ...args);
    });
    // One request at a time on one connection, each after the whole answer
    // before it came.
    const {pathname} = new URL(s.relay.url), socket = net.connect(port, '127.0.0.1');
    t.after(() => socket.destroy());
    let got = Buffer.alloc(0), wanted = null;
    socket.on('data', part => { got = Buffer.concat([got, part]); if (wanted) wanted(); });
    const get = async (from, to) => {
      socket.write(`GET ${pathname} HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=${from}-${to}\r\n\r\n`);
      const size = to - from + 1;
      let sep;
      while ((sep = got.indexOf('\r\n\r\n')) < 0 || got.length < sep + 4 + size) await new Promise(resolve => { wanted = resolve; });
      wanted = null;
      assert.ok(got.toString('latin1', 0, sep).startsWith('HTTP/1.1 206'));
      const body = got.subarray(sep + 4, sep + 4 + size);
      got = got.subarray(sep + 4 + size);
      return body;
    };
    const counts = [];
    for (let i = 0; i < 15; i++) {
      assert.ok((await get(i * 1000, i * 1000 + 999)).equals(s.big.subarray(i * 1000, i * 1000 + 1000)));
      await pause(5);                          // the close that follows a finish
      counts.push(['close', 'error', 'end'].map(name => seen[0].listenerCount(name)).join());
    }
    assert.equal(seen.length, 1, 'one connection kept alive');
    assert.deepEqual(counts, counts.map(() => counts[0]), 'no listener left behind by a finished read');
    s.relay.close();
  }
});
test('playback of its own connection that adopts prepared bytes after a pipelined app read began to wait goes first, continuation and all', {timeout: 30000}, async t => {
  for (const first of [32768, 131072]) {
    const label = first / 1024 + ' KiB';
    const s = await adoptedAhead(t, {holdApp: false, first}), end = s.bigEnd + s.window, base = s.order.length;
    const app = end + 150000, appRange = `bytes=${app}-${app + 19999}`;
    const pipe = pipelinedReads(s, [[0, 2, false], [app, app + 19999, true], [s.bigEnd, null, false]]);
    await pause(200);
    assert.deepEqual(s.order.slice(base), [], label + ': the app\'s read waits for the preparation');
    // Then playback on a connection of its own reads the prepared range too.
    const live = nativeReader(s.relay.url, s.bigEnd + 500);
    await live.to(16384);
    s.resumeAhead();
    assert.ok((await live.all()).equals(s.big.subarray(s.bigEnd + 500)), label + ': playback, exact');
    await pipe.check(label);
    assert.ok(s.aheadWhole, label + ': the prepared response ended whole');
    const labels = s.order.slice(base).map(range => range === appRange ? 'app' : range.startsWith(`bytes=${end}-`) ? 'next' : range);
    // That playback's continuation, then the app's read, then the
    // continuation of the playback behind it on its connection.
    assert.deepEqual(labels, ['next', 'app', 'next'], label);
    assert.equal(s.client.peak, 1, label + ': one origin connection');
    assert.equal(s.client.closedBeforeNext, true, label);
    s.relay.close();
    await until(() => s.client.open === 0, label + ': sockets closed');
  }
});
test('an app read waiting for adopted preparation goes on once playback gives it up (abort, stall, own stall) and ends if given up itself', {timeout: 30000}, async t => {
  // Abort: the player closes its response. The preparation is unclaimed
  // again, yields to the app at once and nothing is left behind.
  {
    const s = await adoptedAhead(t, {holdApp: false});
    const live = nativeReader(s.relay.url, s.bigEnd);
    await live.to(32768);
    const start = s.bigEnd + s.window + 200000, app = appRead(s, start);
    await pause(150);
    assert.equal(app.done, false, 'waits while playback reads the prepared range');
    live.close();
    const t0 = Date.now();
    assert.ok((await app.bytes).equals(s.big.subarray(start, start + 10000)));
    assert.ok(Date.now() - t0 < 1500, 'went on soon after playback let go');
    await until(() => s.aheadClosed, 'the unclaimed preparation was given up');
    // Nothing of the old claim is left: playback reads there from the origin.
    assert.ok((await readRange(s.relay.url, s.bigEnd + 40000, s.bigEnd + 49999)).equals(s.big.subarray(s.bigEnd + 40000, s.bigEnd + 50000)));
    assert.equal(s.hits, 1, 'the bytes playback took before the abort');
    assert.equal(s.client.peak, 1);
    s.relay.close();
    await until(() => s.client.open === 0, 'abort: sockets closed');
  }
  // Stall: the prepared response never goes on. Playback falls back to the
  // origin at its exact next byte, and that request goes before the app's.
  {
    const realNow = Date.now;
    let skew = 0;
    t.mock.method(Date, 'now', () => realNow() + skew);
    const start = 120024 + 4 * 1024 * 1024 + 200000;
    const s = await adoptedAhead(t, {appStart: start});
    const live = nativeReader(s.relay.url, s.bigEnd);
    await live.to(32768);
    const app = appRead(s, start);
    await pause(100);
    skew = 1500;                               // past playback's 1.2 s stall deadline
    await until(() => asked(s, `bytes=${s.bigEnd + 32768}-`) > 0, 'playback fell back to the origin');
    assert.ok((await live.all()).equals(s.big.subarray(s.bigEnd)), 'exact continuation after the stall');
    assert.equal(app.done, false);
    await until(() => s.releaseApp, 'the app\'s request reached the origin');
    assert.ok(asked(s, s.appRange) > asked(s, `bytes=${s.bigEnd + 32768}-`), 'the app went after playback\'s fallback');
    s.releaseApp();
    assert.ok((await app.bytes).equals(s.big.subarray(start, start + 10000)));
    assert.equal(s.client.peak, 1);
    s.relay.close();
    await until(() => s.client.open === 0, 'stall: sockets closed');
    t.mock.restoreAll();
  }
  // The app's own read inside the prepared range stalls first. Its deadline
  // must not take the preparation from playback, which adopted it later.
  {
    const realNow = Date.now;
    let skew = 0;
    t.mock.method(Date, 'now', () => realNow() + skew);
    const s = await adoptedAhead(t, {holdApp: false});
    const inside = s.bigEnd + 100000, app = appRead(s, inside);
    await pause(100);
    skew = 1600;
    const live = nativeReader(s.relay.url, s.bigEnd);   // its deadline is 1.2 s after its last bytes
    await live.to(32768);
    skew = 2500;                               // past the app's 2.4 s, not playback's
    await pause(150);
    assert.equal(s.aheadClosed, false, 'the app\'s stall did not give up adopted preparation');
    assert.equal(asked(s, `bytes=${s.bigEnd + 32768}-`), -1);
    s.resumeAhead();
    assert.ok((await live.all()).equals(s.big.subarray(s.bigEnd)));
    assert.ok((await app.bytes).equals(s.big.subarray(inside, inside + 10000)));
    const continuation = asked(s, `bytes=${s.bigEnd + s.window}-`), own = asked(s, `bytes=${inside}-`);
    assert.ok(continuation > 0 && (own < 0 || own > continuation), 'the app never went before playback\'s continuation');
    assert.equal(s.client.peak, 1);
    s.relay.close();
    await until(() => s.client.open === 0, 'own stall: sockets closed');
    t.mock.restoreAll();
  }
  // The app gives up its read while it waits: the wait ends with it, and it
  // never reaches the origin, then or after playback lets go.
  {
    const start = 120024 + 4 * 1024 * 1024 + 200000;
    const s = await adoptedAhead(t, {appStart: start});
    const live = nativeReader(s.relay.url, s.bigEnd);
    await live.to(32768);
    const app = http.get(s.relay.url, {headers: {Range: `bytes=${start}-${start + 9999}`, Origin: 'null'}, agent: false});
    app.on('error', () => {});
    await pause(150);
    app.destroy();
    await pause(100);
    s.resumeAhead();
    assert.ok((await live.all()).equals(s.big.subarray(s.bigEnd)));
    await pause(200);
    assert.equal(asked(s, s.appRange), -1, 'the given-up read never reached the origin');
    assert.equal(s.releaseApp, null);
    assert.equal(s.client.peak, 1);
    s.relay.close();
    await until(() => s.client.open === 0, 'app gave up: sockets closed');
  }
});

test('native playback reading a stalled MKV tail keeps it past the 250 ms grace, and goes before the app', {timeout: 30000}, async t => {
  const mkvData = cuesAtTheEndMkv();
  let tailRange = null, resumeTail = null, tailClosed = false, releaseApp = null;
  const order = [], appStart = 100000, appRange = `bytes=${appStart}-${appStart + 19999}`;
  const origin = await makeOrigin(t, mkvData, {
    onRequest(req, res) {
      if (req.url !== '/signed') return false;
      order.push(req.headers.range);
      const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
      const start = +a, end = b ? +b : mkvData.length - 1;
      const head = () => res.writeHead(206, {'Content-Range': `bytes ${start}-${end}/${mkvData.length}`, 'Content-Length': String(end - start + 1), ETag: '"keepalive"'});
      if (!tailRange && start > 2 * 1024 * 1024) {
        tailRange = [start, end];
        head();
        res.write(mkvData.subarray(start, start + 32768));
        res.once('close', () => { tailClosed = true; });
        resumeTail = () => res.end(mkvData.subarray(start + 32768, end + 1));
        return true;
      }
      if (req.headers.range === appRange) {
        releaseApp = () => { head(); res.end(mkvData.subarray(start, end + 1)); };
        return true;
      }
      return false;
    }
  });
  const client = trackClientSockets(t, new Set([origin.port]));
  let hits = 0;
  const relay = await openRelay(origin.url, 'video/x-matroska', null, 'Velvo', {fastStart: true, warmSeconds: 100, onHit() { hits++; }});
  t.after(() => relay.close());
  await until(() => resumeTail, 'the tail sent 32 KiB and stalled');
  const [tailStart, tailEnd] = tailRange;
  assert.equal(tailEnd, mkvData.length - 1);
  const live = nativeReader(relay.url, tailStart);
  await live.to(32768);
  let appDone = false;
  const app = readRange(relay.url, appStart, appStart + 19999, {Origin: 'null'}).then(bytes => { appDone = true; return bytes; });
  await pause(400);                            // longer than the tail's 250 ms grace
  assert.equal(tailClosed, false, 'the adopted tail was not given up');
  assert.equal(order.indexOf(appRange), -1, 'the app waits outside the queue');
  resumeTail();
  assert.ok((await live.all()).equals(mkvData.subarray(tailStart)), 'playback got the whole tail');
  await until(() => releaseApp, 'the app\'s request reached the origin');
  assert.equal(appDone, false);
  releaseApp();
  assert.ok((await app).equals(mkvData.subarray(appStart, appStart + 20000)));
  assert.equal(order.filter(range => range.startsWith(`bytes=${tailStart + 32768}-`)).length, 0, 'no fallback inside the tail');
  assert.equal(hits, 0, 'tail reads are no prepared hit');
  assert.equal(client.peak, 1);
  assert.equal(client.closedBeforeNext, true);
  relay.close();
  await until(() => client.open === 0, 'sockets closed');
});

// Like adoptedAhead, and playback's first request after the prepared range,
// to the still fresh signed link, is held until refuse() answers it 403, as an
// expired link. Asking the origin again goes /movie, through /hop with chain,
// to /signed, which then answers at most cap bytes at a time when cap is set.
// With failRefresh the first /movie after the refusal answers 404. log lists
// every origin request after opening as 'path range'.
// bare: redirects without a length (an empty chunked body), which the relay
// gives up unread.
async function refreshAfterAhead(t, {appStart, chain = false, cap = 0, failRefresh = false, bare = false}) {
  const big = syntheticMp4(120000, 5 * 1024 * 1024), bigEnd = 120024, window = 4 * 1024 * 1024, after = bigEnd + window;
  const aheadRange = `bytes=${bigEnd}-${bigEnd + window - 1}`;
  const appRange = `bytes=${appStart}-${appStart + 9999}`;
  const s = {big, bigEnd, window, after, appRange, log: [], opened: false, resumeAhead: null, refuse: null, refused: false, failed: false, releaseApp: null, hits: 0};
  const send = (res, start, end) => {
    res.writeHead(206, {'Content-Range': `bytes ${start}-${end}/${big.length}`, 'Content-Length': String(end - start + 1), ETag: '"keepalive"'});
    return res;
  };
  const origin = await makeOrigin(t, big, {
    redirectTarget: () => chain ? '/hop' : '/signed',
    onRequest(req, res) {
      const range = req.headers.range || '';
      if (s.opened) s.log.push(`${req.url} ${range}`);
      if (req.url === '/hop') { res.writeHead(302, {Location: '/signed', ...(bare ? {} : {'Content-Length': '0'})}).end(); return true; }
      if (req.url === '/movie' && failRefresh && s.refused && !s.failed) {
        s.failed = true;
        res.writeHead(404, {'Content-Length': '0'}).end();
        return true;
      }
      if (req.url === '/movie' && bare) { res.writeHead(302, {Location: chain ? '/hop' : '/signed'}).end(); return true; }
      if (req.url !== '/signed') return false;
      if (range === aheadRange) {
        send(res, bigEnd, bigEnd + window - 1).write(big.subarray(bigEnd, bigEnd + 32768));
        s.resumeAhead = () => res.end(big.subarray(bigEnd + 32768, bigEnd + window));
        return true;
      }
      if (range === appRange) {
        s.releaseApp = () => send(res, appStart, appStart + 9999).end(big.subarray(appStart, appStart + 10000));
        return true;
      }
      const start = Number(/^bytes=(\d+)-/.exec(range)[1]);
      if (start >= after && !s.refuse) {
        s.refuse = () => { s.refused = true; res.writeHead(403, {'Content-Length': '0'}).end(); };
        return true;
      }
      if (start >= after && cap) {
        const end = Math.min(start + cap, big.length) - 1;
        send(res, start, end).end(big.subarray(start, end + 1));
        return true;
      }
      return false;
    }
  });
  s.client = trackClientSockets(t, new Set([origin.port]));
  s.relay = await openRelay(origin.url, 'video/mp4', null, 'Velvo', {fastStart: true, warmSeconds: 0, onHit() { s.hits++; }});
  t.after(() => s.relay.close());
  assert.ok((await readRange(s.relay.url, 0, bigEnd - 1)).equals(big.subarray(0, bigEnd)));
  await until(() => s.resumeAhead, 'the prepared range sent 32 KiB and stalled');
  s.opened = true;
  return s;
}
// Where in log the app's request is, and every request of playback's past the
// prepared range.
function afterAhead(s) {
  const app = s.log.indexOf(`/signed ${s.appRange}`), native = [];
  s.log.forEach((line, i) => {
    const m = /^\/signed bytes=(\d+)-/.exec(line);
    if (m && +m[1] >= s.after && i !== app) native.push(i);
  });
  return {app, native};
}

test('playback that adopted prepared bytes keeps the right of way through a refused signed link, redirect hops and capped answers', {timeout: 30000}, async t => {
  // The reported case: playback has crossed the prepared range, its request
  // for what follows is held at the origin, the app's read waits, and then
  // the signed link is refused. Playback must refresh it and get its bytes
  // before the app's request, whose answer is held, takes the one connection.
  const start = 120024 + 4 * 1024 * 1024 + 200000;
  const s = await refreshAfterAhead(t, {appStart: start, chain: true, cap: 256 * 1024});
  const live = nativeReader(s.relay.url, s.bigEnd);
  await live.to(32768);
  const app = appRead(s, start);
  s.resumeAhead();
  live.go();
  await until(() => s.refuse, 'playback crossed and asked the signed link for what follows');
  await pause(150);
  assert.equal(afterAhead(s).app, -1, 'the app\'s read waits outside the queue');
  // What the relay holds in memory is not held up: index and prepared bytes.
  assert.ok((await readRange(s.relay.url, 0, 999, {Origin: 'null'})).equals(s.big.subarray(0, 1000)));
  assert.ok((await readRange(s.relay.url, s.bigEnd + 100000, s.bigEnd + 109999, {Origin: 'null'})).equals(s.big.subarray(s.bigEnd + 100000, s.bigEnd + 110000)));
  s.refuse();
  assert.ok((await live.all()).equals(s.big.subarray(s.bigEnd)), 'playback got every byte while the app\'s answer was held');
  assert.equal(app.done, false);
  await until(() => s.releaseApp, 'the app\'s request reached the origin');
  const {app: appAt, native} = afterAhead(s);
  assert.equal(native.length, 1 + 4, 'the refused request, then one per 256 KiB answer');
  assert.ok(native.every(i => i < appAt), 'every request of playback\'s went before the app\'s');
  assert.ok(s.log.slice(0, native[1]).some(line => line.startsWith('/hop ')), 'playback refreshed the link through the redirect hops');
  s.releaseApp();
  assert.ok((await app.bytes).equals(s.big.subarray(start, start + 10000)));
  assert.equal(s.hits, 1, 'one native prepared hit, none for the app');
  assert.equal(s.client.peak, 1);
  assert.equal(s.client.closedBeforeNext, true);
  s.relay.close();
  await until(() => s.client.open === 0, 'sockets closed');
});

test('playback\'s right of way ends with its response: abort, failed refresh, bounded end; the app\'s wait ends with the relay', {timeout: 30000}, async t => {
  const start = 120024 + 4 * 1024 * 1024 + 200000;
  // Playback gives up while its request for what follows is held.
  {
    const s = await refreshAfterAhead(t, {appStart: start});
    const live = nativeReader(s.relay.url, s.bigEnd);
    await live.to(32768);
    const app = appRead(s, start);
    s.resumeAhead();
    live.go();
    await until(() => s.refuse, 'abort: playback asked for what follows');
    await pause(150);
    assert.equal(afterAhead(s).app, -1);
    live.close();
    await until(() => s.releaseApp, 'abort: the app went on');
    s.releaseApp();
    assert.ok((await app.bytes).equals(s.big.subarray(start, start + 10000)));
    assert.equal(s.client.peak, 1);
    assert.equal(s.client.closedBeforeNext, true);
    s.relay.close();
    await until(() => s.client.open === 0, 'abort: sockets closed');
  }
  // The refresh fails for good, so playback's response is cut off.
  {
    const s = await refreshAfterAhead(t, {appStart: start, failRefresh: true});
    const live = nativeReader(s.relay.url, s.bigEnd);
    await live.to(32768);
    const app = appRead(s, start);
    s.resumeAhead();
    live.go();
    await until(() => s.refuse, 'failed refresh: playback asked for what follows');
    await pause(150);
    s.refuse();
    await until(() => s.releaseApp, 'failed refresh: the app went on');
    assert.equal(s.failed, true);
    assert.equal(live.ended(), true, 'playback\'s response was cut off');
    s.releaseApp();
    assert.ok((await app.bytes).equals(s.big.subarray(start, start + 10000)));
    assert.equal(s.client.peak, 1);
    s.relay.close();
    await until(() => s.client.open === 0, 'failed refresh: sockets closed');
  }
  // A bounded native read in the prepared range ends: the right of way with it.
  {
    const s = await refreshAfterAhead(t, {appStart: start});
    const bounded = readRange(s.relay.url, s.bigEnd, s.bigEnd + 65535);
    await pause(100);
    const app = appRead(s, start);
    await pause(150);
    assert.equal(afterAhead(s).app, -1, 'bounded: waits while playback reads');
    s.resumeAhead();
    assert.ok((await bounded).equals(s.big.subarray(s.bigEnd, s.bigEnd + 65536)));
    await until(() => s.releaseApp, 'bounded: the app went on');
    assert.equal(afterAhead(s).native.length, 0, 'playback asked for nothing more');
    s.releaseApp();
    assert.ok((await app.bytes).equals(s.big.subarray(start, start + 10000)));
    s.relay.close();
    await until(() => s.client.open === 0, 'bounded: sockets closed');
  }
  // The relay closes while the app waits behind playback: the wait ends too.
  {
    const s = await refreshAfterAhead(t, {appStart: start});
    const live = nativeReader(s.relay.url, s.bigEnd);
    await live.to(32768);
    const app = appRead(s, start);
    app.bytes.catch(() => {});
    s.resumeAhead();
    live.go();
    await until(() => s.refuse, 'close: playback asked for what follows');
    await pause(150);
    s.relay.close();
    await assert.rejects(app.bytes);
    await until(() => live.ended(), 'close: playback\'s response ended');
    await pause(100);
    assert.equal(afterAhead(s).app, -1, 'the app\'s read never reached the origin');
    await until(() => s.client.open === 0, 'close: sockets closed');
  }
});

test('with Node 12 destroy, playback refreshes a refused signed link through redirects with or without a length before the app, and a failed refresh still ends its right of way', {timeout: 30000}, async t => {
  node12Answers(t);
  const start = 120024 + 4 * 1024 * 1024 + 200000;
  for (const bare of [false, true]) {
    const label = bare ? 'without a length' : 'empty';
    const s = await refreshAfterAhead(t, {appStart: start, chain: true, cap: 256 * 1024, bare});
    const live = nativeReader(s.relay.url, s.bigEnd);
    await live.to(32768);
    const app = appRead(s, start);
    s.resumeAhead();
    live.go();
    await until(() => s.refuse, label + ': playback asked the signed link for what follows');
    await pause(150);
    assert.equal(afterAhead(s).app, -1, label + ': the app\'s read waits');
    s.refuse();
    assert.ok((await live.all()).equals(s.big.subarray(s.bigEnd)), label + ': playback got every byte');
    await until(() => s.releaseApp, label + ': the app\'s request reached the origin');
    const {app: appAt, native} = afterAhead(s);
    assert.equal(native.length, 1 + 4, label + ': the refused request, then one per 256 KiB answer');
    assert.ok(native.every(i => i < appAt), label + ': playback went first');
    assert.ok(s.log.slice(0, native[1]).some(line => line.startsWith('/hop ')), label + ': through the redirect hops');
    s.releaseApp();
    assert.ok((await app.bytes).equals(s.big.subarray(start, start + 10000)), label + ': the app\'s bytes');
    assert.equal(s.client.peak, 1, label);
    assert.equal(s.client.closedBeforeNext, true, label);
    s.relay.close();
    await until(() => s.client.open === 0, label + ': sockets closed');
  }
  {
    const s = await refreshAfterAhead(t, {appStart: start, failRefresh: true, bare: true});
    const live = nativeReader(s.relay.url, s.bigEnd);
    await live.to(32768);
    const app = appRead(s, start);
    s.resumeAhead();
    live.go();
    await until(() => s.refuse, 'failed refresh: playback asked for what follows');
    await pause(150);
    s.refuse();
    await until(() => s.releaseApp, 'failed refresh: the app went on');
    assert.equal(s.failed, true);
    assert.equal(live.ended(), true, 'playback\'s response was cut off');
    s.releaseApp();
    assert.ok((await app.bytes).equals(s.big.subarray(start, start + 10000)));
    assert.equal(s.client.peak, 1);
    s.relay.close();
    await until(() => s.client.open === 0, 'failed refresh: sockets closed');
  }
});

// The TV's player as the relay sees it: HTTP/1.1 keep-alive on one raw
// connection that stays open after each answer. Node's own clients close it at
// once, which would hide a response the relay never ends. get() sends one
// request, answered in order, and resolves with the body of a 206 once its
// Content-Length bytes came; received() is how much of the current body came.
function keepAliveClient(t, url) {
  const {hostname, port, pathname} = new URL(url);
  const socket = net.connect(+port, hostname), pending = [];
  let head = Buffer.alloc(0), body = null, need = 0, got = 0;
  socket.on('error', () => {});
  socket.on('close', () => { for (const one of pending.splice(0)) one.reject(new Error('the connection closed')); });
  t.after(() => socket.destroy());
  socket.on('data', data => {
    while (pending.length) {
      if (body === null) {
        if (!data.length) return;
        head = Buffer.concat([head, data]);
        const at = head.indexOf('\r\n\r\n');
        if (at < 0) return;
        const text = head.subarray(0, at).toString('latin1');
        if (!/^HTTP\/1\.1 206 /.test(text)) { pending.shift().reject(new Error(text.split('\r\n')[0])); socket.destroy(); return; }
        need = Number(/\r\ncontent-length: *(\d+)/i.exec(text)[1]);
        data = head.subarray(at + 4);
        head = Buffer.alloc(0);
        body = [];
        got = 0;
      }
      const piece = data.subarray(0, need - got);
      body.push(piece);
      got += piece.length;
      data = data.subarray(piece.length);
      if (got < need) return;
      pending.shift().resolve(Buffer.concat(body));
      body = null;
    }
  });
  return {
    get(start, end = '') {
      socket.write(`GET ${pathname} HTTP/1.1\r\nHost: ${hostname}:${port}\r\nRange: bytes=${start}-${end}\r\nConnection: keep-alive\r\n\r\n`);
      return new Promise((resolve, reject) => pending.push({resolve, reject}));
    },
    received: () => body === null ? 0 : got
  };
}
// A promise that has to settle within 3 s, as until() waits.
async function soon(promise, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('waited for ' + label)), 3000); })]);
  } finally { clearTimeout(timer); }
}
// One chunked 206 (no Content-Length) of [start, end]. With complete false its
// last chunk never comes, though every byte of the range did.
function chunked(res, data, start, end, complete) {
  res.writeHead(206, {'Content-Range': `bytes ${start}-${end}/${data.length}`, ETag: '"keepalive"'});
  if (complete) res.end(data.subarray(start, end + 1));
  else res.write(data.subarray(start, end + 1));
}
// A relay over an origin where answer(s, req, res, start, end) may answer a
// /signed range itself (true) or leave it to makeOrigin (Content-Length).
// log: every request after opening as 'path range #connection'; closed: the
// origin connections that closed; resumes: onResume calls, which a false
// reset would make. The relay's active timeout is 20 s, so waiting for a last
// chunk that never comes shows as a test that times out.
async function chunkedRelay(t, answer, {data = syntheticMp4(120000, 5 * 1024 * 1024), type = 'video/mp4', warmSeconds = 0} = {}) {
  const s = {data, log: [], opened: false, closed: new Set(), resumes: 0, hits: 0};
  const origin = await makeOrigin(t, data, {
    onRequest(req, res) {
      const range = req.headers.range || '', id = req.socket.__id;
      if (!req.socket.__watched) { req.socket.__watched = true; req.socket.once('close', () => s.closed.add(id)); }
      if (s.opened) s.log.push(`${req.url} ${range} #${id}`);
      if (req.url !== '/signed') return false;
      const m = /^bytes=(\d+)-(\d*)$/.exec(range);
      return answer(s, req, res, +m[1], m[2] ? Math.min(+m[2], data.length - 1) : data.length - 1) === true;
    }
  });
  s.client = trackClientSockets(t, new Set([origin.port]));
  s.relay = await openRelay(origin.url, type, () => { s.resumes++; }, 'Velvo', {fastStart: true, warmSeconds, activeTimeoutMs: 20000, onHit() { s.hits++; }});
  t.after(() => s.relay.close());
  return s;
}
// The origin connection of the logged request for range start-, or -1.
const connectionOf = (s, start) => {
  const line = s.log.find(entry => entry.startsWith(`/signed bytes=${start}-`));
  return line ? Number(line.split('#')[1]) : -1;
};

test('a chunked answer withholding its last chunk after every byte of an adopted continuation: playback ends, the app goes on, on a fresh socket', {timeout: 30000}, async t => {
  // Playback adopts the stalled prepared range, the app's read waits, and the
  // continuation is answered with all its bytes but never its last chunk.
  const bigEnd = 120024, after = bigEnd + 4 * 1024 * 1024, end = after + 99999, appStart = after + 200000;
  const s = await chunkedRelay(t, (s, req, res, start, last) => {
    if (start === bigEnd) {
      res.writeHead(206, {'Content-Range': `bytes ${start}-${last}/${s.data.length}`, 'Content-Length': String(last - start + 1), ETag: '"keepalive"'});
      res.write(s.data.subarray(start, start + 32768));
      s.resumeAhead = () => res.end(s.data.subarray(start + 32768, last + 1));
      return true;
    }
    if (start === after) { chunked(res, s.data, start, last, false); return true; }
    return false;
  });
  assert.ok((await readRange(s.relay.url, 0, bigEnd - 1)).equals(s.data.subarray(0, bigEnd)));
  await until(() => s.resumeAhead, 'the prepared range sent 32 KiB and stalled');
  s.opened = true;
  const player = keepAliveClient(t, s.relay.url);
  const played = player.get(bigEnd, end);
  await until(() => player.received() >= 32768, 'playback read the prepared range');
  const app = appRead(s, appStart);
  await pause(150);
  assert.equal(connectionOf(s, appStart), -1, 'the app waits for playback');
  s.resumeAhead();
  assert.ok((await soon(played, 'playback\'s bytes')).equals(s.data.subarray(bigEnd, end + 1)));
  // The relay ended that response: the next one on the same connection comes.
  assert.ok((await soon(player.get(0, 99), 'the next answer on the same connection')).equals(s.data.subarray(0, 100)));
  await until(() => app.done, 'the app\'s read went on without waiting for the last chunk');
  assert.ok((await app.bytes).equals(s.data.subarray(appStart, appStart + 10000)));
  const withheld = connectionOf(s, after);
  assert.ok(withheld > 0 && s.closed.has(withheld), 'the socket of the unfinished answer was not kept');
  assert.notEqual(connectionOf(s, appStart), withheld, 'the app\'s request went on a fresh socket');
  assert.equal(s.resumes, 0, 'no false reset');
  assert.equal(s.hits, 1);
  assert.equal(s.client.peak, 1);
  assert.equal(s.client.closedBeforeNext, true);
});

test('capped chunked answers of playback\'s continuation: without last chunks each goes at once on a fresh socket, complete ones reuse one', {timeout: 30000}, async t => {
  const bigEnd = 120024, after = bigEnd + 4 * 1024 * 1024, cap = 256 * 1024;
  for (const complete of [false, true]) {
    const s = await chunkedRelay(t, (s, req, res, start) => {
      if (start < after) return false;
      chunked(res, s.data, start, Math.min(start + cap, s.data.length) - 1, complete);
      return true;
    });
    assert.ok((await readRange(s.relay.url, 0, bigEnd - 1)).equals(s.data.subarray(0, bigEnd)));
    s.opened = true;
    const player = keepAliveClient(t, s.relay.url);
    assert.ok((await soon(player.get(bigEnd), 'every byte to the end')).equals(s.data.subarray(bigEnd)), `complete=${complete}`);
    assert.ok((await soon(player.get(0, 99), 'the next answer on the same connection')).equals(s.data.subarray(0, 100)));
    const parts = [0, 1, 2, 3].map(i => connectionOf(s, after + i * cap));
    assert.ok(parts.every(id => id > 0), 'four capped answers');
    if (complete) assert.equal(new Set(parts).size, 1, 'complete answers reuse one socket');
    else {
      assert.equal(new Set(parts).size, 4, 'each unfinished answer on a socket of its own');
      await until(() => parts.every(id => s.closed.has(id)), 'none of their sockets was kept');
    }
    assert.equal(s.resumes, 0, `complete=${complete}: no false reset`);
    assert.equal(s.client.peak, 1);
    assert.equal(s.client.closedBeforeNext, true);
    s.relay.close();
    await until(() => s.client.open === 0, 'sockets closed');
  }
});

test('prepared ranges answered chunked without their last chunk let the origin connection go once every byte came: ahead, capped ahead, MKV tail', {timeout: 30000}, async t => {
  const bigEnd = 120024, after = bigEnd + 4 * 1024 * 1024;
  // The whole 4 MiB prepared range, then playback reads across its end.
  {
    const s = await chunkedRelay(t, (s, req, res, start, last) => {
      if (start !== bigEnd) return false;
      s.prepared = req.socket.__id;
      chunked(res, s.data, start, last, false);
      return true;
    });
    assert.ok((await readRange(s.relay.url, 0, bigEnd - 1)).equals(s.data.subarray(0, bigEnd)));
    s.opened = true;
    await until(() => s.prepared && s.closed.has(s.prepared), 'ahead: its connection was let go');
    const player = keepAliveClient(t, s.relay.url);
    assert.ok((await soon(player.get(bigEnd, after + 9999), 'ahead: playback across the end')).equals(s.data.subarray(bigEnd, after + 10000)));
    assert.equal(s.hits, 1);
    assert.ok(connectionOf(s, after) > s.prepared, 'ahead: what follows on a fresh socket');
    s.relay.close();
  }
  // The origin answers only the first 1 MiB of it.
  {
    const capped = bigEnd + 1024 * 1024;
    const s = await chunkedRelay(t, (s, req, res, start) => {
      if (start !== bigEnd) return false;
      s.prepared = req.socket.__id;
      chunked(res, s.data, start, capped - 1, false);
      return true;
    });
    assert.ok((await readRange(s.relay.url, 0, bigEnd - 1)).equals(s.data.subarray(0, bigEnd)));
    s.opened = true;
    await until(() => s.prepared && s.closed.has(s.prepared), 'capped ahead: its connection was let go');
    const player = keepAliveClient(t, s.relay.url);
    assert.ok((await soon(player.get(bigEnd, capped + 65535), 'capped ahead: playback past it')).equals(s.data.subarray(bigEnd, capped + 65536)));
    assert.ok(connectionOf(s, capped) > s.prepared, 'capped ahead: the rest from the origin');
    s.relay.close();
  }
  // An MKV's tail with its cues.
  {
    const mkvData = cuesAtTheEndMkv();
    const s = await chunkedRelay(t, (s, req, res, start, last) => {
      if (start <= 2 * 1024 * 1024) return false;
      s.prepared = req.socket.__id;
      s.tailStart = start;
      chunked(res, s.data, start, last, false);
      return true;
    }, {data: mkvData, type: 'video/x-matroska', warmSeconds: 100});
    s.opened = true;
    await until(() => s.prepared && s.closed.has(s.prepared), 'tail: its connection was let go');
    const player = keepAliveClient(t, s.relay.url);
    assert.ok((await soon(player.get(s.tailStart), 'tail: playback reads it')).equals(mkvData.subarray(s.tailStart)));
    assert.ok((await readRange(s.relay.url, 100000, 109999, {Origin: 'null'})).equals(mkvData.subarray(100000, 110000)));
    s.relay.close();
  }
});

test('two openRelay instances never share agents or sockets (no cross-relay leakage)', async t => {
  const data = syntheticMp4(160000, 300000), indexEnd = 160024;
  const origin = await makeOrigin(t, data);
  const relayA = await openRelay(origin.url, 'video/mp4', null, 'Velvo', {fastStart: true});
  const relayB = await openRelay(origin.url, 'video/mp4', null, 'Velvo', {fastStart: true});
  t.after(() => { relayA.close(); relayB.close(); });
  assert.ok((await readRange(relayA.url, indexEnd, indexEnd + 9999)).equals(data.subarray(indexEnd, indexEnd + 10000)));
  const connA = origin.stats.reads.at(-1)[2];
  assert.ok((await readRange(relayB.url, indexEnd, indexEnd + 9999)).equals(data.subarray(indexEnd, indexEnd + 10000)));
  const connB = origin.stats.reads.at(-1)[2];
  assert.notEqual(connA, connB, 'separate relays must not share sockets');
  relayA.close();
  assert.ok((await readRange(relayB.url, indexEnd + 10000, indexEnd + 19999)).equals(data.subarray(indexEnd + 10000, indexEnd + 20000)));
  assert.equal(origin.stats.reads.at(-1)[2], connB, 'closing relayA did not affect relayB socket');
});

test('player readLocal fallback guard prevents parallel direct provider requests while matching relay is active', () => {
  function setupPlayer({cached = null, relayResult = {status: 'hata', audio: [], subs: [], msg: 'timeout'}}) {
    const directUrls = [];
    const noted = [];
    class XHR {
      open(_method, url) { this.url = url; }
      overrideMimeType() {}
      setRequestHeader() {}
      abort() {}
      send() {
        directUrls.push(this.url);
        this.status = 200;
        this.responseText = String.fromCharCode(0, 0, 0, 16, 102, 116, 121, 112, 0, 0, 0, 0, 0, 0, 0, 0);
        this.onload();
      }
    }
    const App = {
      screens: {},
      log() {},
      noteScan(res) { noted.push(res); },
      probeMP4(_url, cb) { cb({status: 'tamam', audio: [{lang: 'eng'}], subs: []}); }
    };
    const code = fs.readFileSync('app/js/player.js', 'utf8')
      .replace('}(App));', 'App.__test={P:P};\n}(App));');
    vm.runInNewContext(code, {App, window: {}, Uint8Array, XMLHttpRequest: XHR, setTimeout, clearTimeout});
    if (cached) App.rememberProbe('http://provider.invalid/movie.mp4', cached);
    App.readRelayTracks = (_source, _kind, cb) => { cb(relayResult); return () => {}; };
    return {App, P: App.__test.P, directUrls, noted};
  }

  const relaySource = 'http://127.0.0.1:45678/' + 'a'.repeat(48);

  // 1) Active matching relay, no cache: returns failed result, 0 direct provider XHRs.
  const activeNoCache = setupPlayer({});
  activeNoCache.P.usingRelay = true;
  activeNoCache.P.relayUrl = relaySource;
  let out1 = null;
  activeNoCache.App.probe('http://provider.invalid/movie.mp4', 'mp4', r => { out1 = r; }, (_c, scan) => {
    scan(relaySource, false, 'mp4', false);
    return true;
  });
  assert.equal(out1.status, 'hata');
  assert.deepEqual(activeNoCache.directUrls, [], 'must not fall back to direct discover() while matching relay is active');

  // 2) Active matching relay, cached probe exists: returns cached probe, 0 direct provider XHRs.
  const cachedProbe = {status: 'tamam', container: 'mp4', frontIndex: false, audio: [{lang: 'eng'}], subs: []};
  const activeCached = setupPlayer({cached: cachedProbe});
  activeCached.P.usingRelay = true;
  activeCached.P.relayUrl = relaySource;
  let out2 = null;
  activeCached.App.probe('http://provider.invalid/movie.mp4', 'mp4', r => { out2 = r; }, (_c, scan) => {
    scan(relaySource, false, 'mp4', false);
    return true;
  });
  assert.equal(out2.status, 'tamam');
  assert.deepEqual(out2.audio, [{lang: 'eng'}]);
  assert.deepEqual(activeCached.directUrls, [], 'must return cached probe without direct XHR');

  // 3) Relay inactive: preserves direct discover() fallback.
  const inactive = setupPlayer({});
  inactive.P.usingRelay = false;
  inactive.P.relayUrl = null;
  let out3 = null;
  inactive.App.probe('http://provider.invalid/movie.mp4', 'mp4', r => { out3 = r; }, (_c, scan) => {
    scan(relaySource, false, 'mp4', false);
    return true;
  });
  assert.equal(out3.status, 'tamam');
  assert.deepEqual(inactive.directUrls, ['http://provider.invalid/movie.mp4'], 'direct path preserved when relay inactive');

  // 4) Active relay for a DIFFERENT source URL: preserves direct discover() fallback.
  const mismatch = setupPlayer({});
  mismatch.P.usingRelay = true;
  mismatch.P.relayUrl = 'http://127.0.0.1:45678/' + 'b'.repeat(48);
  let out4 = null;
  mismatch.App.probe('http://provider.invalid/movie.mp4', 'mp4', r => { out4 = r; }, (_c, scan) => {
    scan(relaySource, false, 'mp4', false);
    return true;
  });
  assert.equal(out4.status, 'tamam');
  assert.deepEqual(mismatch.directUrls, ['http://provider.invalid/movie.mp4'], 'direct path preserved when relay URL differs');
});

test('player inspect scan: a .mov sniffed as MP4 with an incomplete front index starts no direct scan while its relay is active', () => {
  const movUrl = 'http://provider.invalid/movie.mov';
  const relaySource = 'http://127.0.0.1:45678/' + 'c'.repeat(48);
  function setup({usingRelay, relayUrl, cacheMeanwhile = null}) {
    const sniffs = [], scans = [], pending = [];
    // Answers after send() returns, as a browser does.
    class XHR {
      open(_method, url) { this.url = url; }
      overrideMimeType() {}
      setRequestHeader() {}
      abort() {}
      send() { sniffs.push(this.url); pending.push(this); }
    }
    const App = {
      screens: {},
      log() {},
      // An index at the front that the 64 KiB sniff did not hold whole.
      frontMoov() { return {offset: 16, size: 1e6}; },
      probeMP4(url, cb) {
        scans.push(url);
        cb(url === relaySource
          ? {status: 'hata', audio: [], subs: [], msg: 'timeout'}
          : {status: 'tamam', container: 'mp4', audio: [{lang: 'eng'}], subs: []});
        return () => {};
      }
    };
    const code = fs.readFileSync('app/js/player.js', 'utf8')
      .replace('}(App));', 'App.__test={P:P};\n}(App));');
    vm.runInNewContext(code, {App, window: {}, Uint8Array, XMLHttpRequest: XHR, setTimeout, clearTimeout});
    const P = App.__test.P;
    let out = null;
    App.probe(movUrl, 'mov', res => { out = res; }, (container, scan) => {
      assert.equal(container, 'mp4');
      // As the player does once the relay opened: it is the source now.
      P.usingRelay = usingRelay;
      P.relayUrl = relayUrl;
      if (cacheMeanwhile) App.rememberProbe(movUrl, cacheMeanwhile);
      scan(relaySource, false);
      return true;
    });
    while (pending.length) {
      const xhr = pending.shift();
      xhr.status = 200;
      xhr.responseText = String.fromCharCode(0, 0, 0, 16, 102, 116, 121, 112, 0, 0, 0, 0, 0, 0, 0, 0);
      xhr.onload();
    }
    return {out, sniffs, scans};
  }

  // Only the sniff that found the container went to the provider directly.
  const active = setup({usingRelay: true, relayUrl: relaySource});
  assert.equal(active.out.status, 'hata');
  assert.deepEqual(active.sniffs, [movUrl]);
  assert.deepEqual(active.scans, [relaySource], 'no direct scan while the matching relay is active');

  const known = {status: 'tamam', container: 'mp4', frontIndex: true, audio: [{lang: 'hin'}], subs: []};
  const cached = setup({usingRelay: true, relayUrl: relaySource, cacheMeanwhile: known});
  assert.equal(cached.out, known, 'a probe cached meanwhile is used');
  assert.deepEqual(cached.scans, [relaySource]);

  // Without the relay, or with another one, the direct scan stays.
  const inactive = setup({usingRelay: false, relayUrl: null});
  assert.equal(inactive.out.status, 'tamam');
  assert.deepEqual(inactive.scans, [relaySource, movUrl]);
  const other = setup({usingRelay: true, relayUrl: 'http://127.0.0.1:45678/' + 'd'.repeat(48)});
  assert.equal(other.out.status, 'tamam');
  assert.deepEqual(other.scans, [relaySource, movUrl]);
});
