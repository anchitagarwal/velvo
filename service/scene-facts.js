/* SPDX-License-Identifier: GPL-3.0-or-later */
// Scene facts: one request at a time from the app to the viewer's own Mac,
// over TLS. The page cannot verify a private address by itself, so it asks
// here. This is no proxy: the address must be private, only the three paths
// below exist, and nothing is sent before the certificate has been verified.
// Kept to what Node.js 12 has. Shares nothing with the VOD relay.
'use strict';

const https = require('https');

const APP = 'io.github.ftanborn.velvo';
const TIMEOUT = 20000, BODY_MAX = 160 * 1024, REPLY_MAX = 64 * 1024;
const QWEN_WAIT = 35000; // 30 s for the Mac job plus time for TLS and the transfer
const QWEN_BINDING = /^[a-f0-9]{8,32}(?:\.\d+)?:(wikidata:)?qwen3vl-2b-4bit\.[a-f0-9]{12}$/;
const PATHS = {pair: '/v1/pair', status: '/v1/status', facts: '/v1/facts'};
const FIELDS = {pair: ['v', 'code'], status: ['v'], facts: ['v', 'language', 'work', 'scene', 'consent', 'dialogue', 'frame']};
const NAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const BINDING = /^[\w.:-]{8,80}$/;

const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);

function privateHost(value) {
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (!parts || parts.slice(1).some(part => +part > 255 || String(+part) !== part)) return false;
  const a = +parts[1], b = +parts[2];
  return a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168;
}

// One DER certificate in base64 as PEM, or null. '' stands for the public
// authorities Node.js already knows.
function authority(value) {
  if (value === '') return undefined;
  if (typeof value !== 'string' || value.length > 8192 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const der = Buffer.from(value, 'base64');
  if (der.toString('base64') !== value || der.length < 200 || der[0] !== 0x30 || der[1] !== 0x82 || der.readUInt16BE(2) + 4 !== der.length) return null;
  return '-----BEGIN CERTIFICATE-----\n' + value.match(/.{1,64}/g).join('\n') + '\n-----END CERTIFICATE-----\n';
}

// The options and the body of a request, or null for anything unexpected.
function read(payload) {
  if (!plain(payload) || !['pair', 'status', 'facts'].includes(payload.action)) return null;
  const {action, host, port, name, ca, token, binding, body} = payload, root = authority(ca);
  if (typeof host !== 'string' || !privateHost(host) || !Number.isInteger(port) || port < 1024 || port > 65535 ||
      typeof name !== 'string' || !NAME.test(name) || root === null || !plain(body) || body.v !== 1 ||
      Object.keys(body).some(key => !FIELDS[action].includes(key))) return null;
  if (action === 'pair' ? token !== undefined || !/^\d{8}$/.test(body.code) : typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) return null;
  // What the Mac said it is and uses. It takes facts for just that.
  if (action === 'facts' ? typeof binding !== 'string' || !BINDING.test(binding) : binding !== undefined) return null;
  const data = Buffer.from(JSON.stringify(body));
  if (data.length > BODY_MAX) return null;
  const headers = {Host: name + ':' + port, Accept: 'application/json', 'Content-Type': 'application/json', 'Content-Length': data.length, Expect: '100-continue'};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (binding) headers['X-Scene-Binding'] = binding;
  // The address is used as it is, so no name is looked up. The certificate
  // must be for the name, and is checked by Node.js in the usual way. With a
  // CA from the viewer only that one counts, for this connection only.
  const options = {host, port, path: PATHS[action], method: 'POST', headers, agent: false, servername: name, rejectUnauthorized: true, minVersion: 'TLSv1.2'};
  if (root) options.ca = root;
  const qwen = action === 'facts' && QWEN_BINDING.exec(binding), consent = body.consent;
  const qwenPicture = !!(qwen && typeof body.frame === 'string' && body.frame && plain(consent) &&
    consent.disclosure === binding && consent.frame === true &&
    (qwen[1] ? consent.wikidata === true && consent.research === true : consent.local === true));
  return {action, data, options, qwenPicture};
}

const UNVERIFIED = /^(?:ERR_TLS|ERR_SSL|ERR_OSSL|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_|INVALID_|PATH_LENGTH|HOSTNAME_|EPROTO)/;

// request is https.request, or in tests one that leads the fixed private
// address to this machine. It never changes how a certificate is checked.
function create(request = https.request, timeout) {
  let current = null;

  function finish(session, answer) {
    if (session.done) return;
    session.done = true;
    clearTimeout(session.timer);
    if (current === session) current = null;
    if (session.outgoing) session.outgoing.destroy();
    if (answer) try { session.message.respond(answer); } catch (_) { /* subscriber closed */ }
  }
  const fail = (session, reason) => finish(session, {returnValue: false, errorText: 'Scene facts unavailable', reason});

  function receive(session, action, response) {
    const status = response.statusCode, chunks = [];
    let size = 0;
    response.on('error', () => fail(session, 'offline'));
    response.on('aborted', () => fail(session, 'offline'));
    // A redirect is an error like any other, also to the same address.
    if (status !== 200) {
      fail(session, status === 401 ? 'unauthorized' : status === 412 ? 'changed' : status === 409 || status === 429 ? 'busy' : status === 403 && action === 'pair' ? 'code' : 'failed');
      return;
    }
    if (!/^application\/json(?:;|$)/i.test(response.headers['content-type'] || '') || response.headers['content-encoding']) { fail(session, 'failed'); return; }
    response.on('data', chunk => {
      size += chunk.length;
      if (size > REPLY_MAX) fail(session, 'failed'); else chunks.push(chunk);
    });
    response.on('end', () => {
      let reply = null;
      try { reply = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { /* below */ }
      if (plain(reply) && reply.v === 1) finish(session, {returnValue: true, reply}); else fail(session, 'failed');
    });
  }

  function handle(message) {
    const wanted = message.sender === APP && message.isSubscription ? read(message.payload) : null;
    if (!wanted) {
      message.respond({returnValue: false, errorText: 'Scene facts request denied', reason: 'failed'});
      return;
    }
    if (current) fail(current, 'busy'); // replaced
    const session = current = {token: message.uniqueToken, message, outgoing: null, timer: null, done: false};
    const limit = wanted.qwenPicture ? QWEN_WAIT : TIMEOUT;
    session.timer = setTimeout(() => fail(session, 'timeout'), timeout === undefined ? limit : timeout);
    try {
      const outgoing = session.outgoing = request(wanted.options);
      outgoing.on('error', error => fail(session, UNVERIFIED.test(error.code || '') ? 'certificate' : 'offline'));
      // The Mac has accepted the token and the binding. Only now does the body
      // leave.
      outgoing.on('continue', () => { if (!session.done) outgoing.end(wanted.data); });
      outgoing.on('response', response => receive(session, wanted.action, response));
      outgoing.flushHeaders();
    } catch (_) { fail(session, 'certificate'); }
  }

  return {
    handle,
    // Only the subscription that asked ends its request.
    cancel(message) { if (current && message.uniqueToken === current.token) finish(current, null); }
  };
}

module.exports = Object.assign(create(), {create, read});
