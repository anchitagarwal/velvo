/* SPDX-License-Identifier: GPL-3.0-or-later */
// Scene facts: one request at a time from the app to the viewer's own Mac,
// over TLS. The page cannot verify a private address by itself, so it asks
// here. This is no proxy: the address must be private, only the four paths
// below exist, and nothing is sent before the certificate has been verified.
// One of them is for compressed video of one paused moment, with a permission
// of its own. It has a method of its own as well (still), and the video comes
// from frame-session.js, never from the app.
// Kept to what Node.js 12 has. Shares nothing with the VOD relay.
'use strict';

const https = require('https');

const APP = 'io.github.ftanborn.velvo';
const TIMEOUT = 20000, BODY_MAX = 160 * 1024, REPLY_MAX = 64 * 1024;
const QWEN_WAIT = 35000; // 30 s for the Mac job plus time for TLS and the transfer
const QWEN_BINDING = /^[a-f0-9]{8,32}(?:\.\d+)?:(wikidata:)?qwen3vl-2b-4bit\.[a-f0-9]{12}(?::video1)?$/;
// The version of the permission to send video. Another one is another question.
const VIDEO = 1, VIDEO_MAX = 8 * 1024 * 1024 + 64 * 1024, STILL_WAIT = 9000, CHUNK = 64 * 1024;
const STILL_REPLY = 100 * 1024, STILL_MAX = 71680, STILL_WIDTH = 320, STILL_HEIGHT = 180;
const PATHS = {pair: '/v1/pair', status: '/v1/status', facts: '/v1/facts', still: '/v1/still'};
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

// Where a request goes and what it says of the player, or null.
function reach(payload, action, headers) {
  const {host, port, name, ca, token, binding} = payload, root = authority(ca);
  if (typeof host !== 'string' || !privateHost(host) || !Number.isInteger(port) || port < 1024 || port > 65535 ||
      typeof name !== 'string' || !NAME.test(name) || root === null) return null;
  Object.assign(headers, {Host: name + ':' + port, Accept: 'application/json', Expect: '100-continue'});
  if (token) headers.Authorization = 'Bearer ' + token;
  if (binding) headers['X-Scene-Binding'] = binding;
  // The address is used as it is, so no name is looked up. The certificate
  // must be for the name, and is checked by Node.js in the usual way. With a
  // CA from the viewer only that one counts, for this connection only.
  const options = {host, port, path: PATHS[action], method: 'POST', headers, agent: false, servername: name, rejectUnauthorized: true, minVersion: 'TLSv1.2'};
  if (root) options.ca = root;
  return options;
}
const known = (token, binding) => typeof token === 'string' && /^[\w-]{43}$/.test(token) && typeof binding === 'string' && BINDING.test(binding);

// The options and the body of a request, or null for anything unexpected.
function read(payload) {
  if (!plain(payload) || !['pair', 'status', 'facts'].includes(payload.action)) return null;
  const {action, token, binding, body} = payload;
  if (!plain(body) || body.v !== 1 || Object.keys(body).some(key => !FIELDS[action].includes(key))) return null;
  if (action === 'pair' ? token !== undefined || !/^\d{8}$/.test(body.code) : typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) return null;
  // What the Mac said it is and uses. It takes facts for just that.
  if (action === 'facts' ? !known(token, binding) : binding !== undefined) return null;
  const data = Buffer.from(JSON.stringify(body));
  if (data.length > BODY_MAX) return null;
  const options = reach(payload, action, {'Content-Type': 'application/json', 'Content-Length': data.length});
  if (!options) return null;
  const qwen = action === 'facts' && QWEN_BINDING.exec(binding), consent = body.consent;
  const qwenPicture = !!(qwen && typeof body.frame === 'string' && body.frame && plain(consent) &&
    consent.disclosure === binding && consent.frame === true &&
    (qwen[1] ? consent.wikidata === true && consent.research === true : consent.local === true));
  return {action, data, options, qwenPicture};
}

// The same for a picture of a paused moment, without the video itself: that is
// looked for only if all else is right. video is the permission of the viewer.
function readStill(payload) {
  if (!plain(payload) || payload.video !== VIDEO || !known(payload.token, payload.binding) ||
      typeof payload.arm !== 'string' || !/^[a-f0-9]{32}$/.test(payload.arm) || !Number.isSafeInteger(payload.id) || payload.id < 1) return null;
  return reach(payload, 'still', {'Content-Type': 'application/octet-stream', 'X-Scene-Video': String(VIDEO)});
}

// The JPEG of a reply in base64, or null unless it is a small one of the very
// moment and shape that was asked for.
function stillOf(reply, {width, height, stamp}, binding) {
  const {still} = reply, scale = Math.min(1, STILL_WIDTH / width, STILL_HEIGHT / height);
  if (reply.binding !== binding || !plain(still) || still.stamp !== stamp || still.width !== Math.max(1, Math.round(width * scale)) || still.height !== Math.max(1, Math.round(height * scale)) ||
      typeof still.jpeg !== 'string' || !/^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(still.jpeg)) return null;
  const bytes = Buffer.from(still.jpeg, 'base64');
  return bytes.length <= STILL_MAX && bytes.toString('base64') === still.jpeg && bytes.readUInt16BE(bytes.length - 2) === 0xffd9 ? still : null;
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
  // offered: the video of a still began to leave for the Mac. That says
  // nothing of whether it arrived.
  const fail = (session, reason) => finish(session, Object.assign({returnValue: false, errorText: 'Scene facts unavailable', reason}, session.offered ? {offered: true} : {}));

  // Video goes out in pieces, as fast as the connection takes them.
  function pour(session, data) {
    let at = 0;
    (function next() {
      while (!session.done && at < data.length) if (!session.outgoing.write(data.subarray(at, at += CHUNK)) && at < data.length) { session.outgoing.once('drain', next); return; }
      if (!session.done) session.outgoing.end();
    }());
  }

  function receive(session, action, response, accept) {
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
      if (size > (action === 'still' ? STILL_REPLY : REPLY_MAX)) fail(session, 'failed'); else chunks.push(chunk);
    });
    response.on('end', () => {
      let reply = null;
      try { reply = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { /* below */ }
      if (plain(reply) && reply.v === 1) accept(reply); else fail(session, 'failed');
    });
  }

  function handle(message) {
    const wanted = message.sender === APP && message.isSubscription ? read(message.payload) : null;
    if (!wanted) {
      message.respond({returnValue: false, errorText: 'Scene facts request denied', reason: 'failed'});
      return;
    }
    const session = begin(message, wanted.qwenPicture ? QWEN_WAIT : TIMEOUT);
    connect(session, wanted.action, wanted.options, outgoing => outgoing.end(wanted.data), reply => finish(session, {returnValue: true, reply}));
  }

  function begin(message, limit) {
    if (current) fail(current, 'busy'); // replaced
    const session = current = {token: message.uniqueToken, message, outgoing: null, timer: null, done: false, offered: false};
    session.timer = setTimeout(() => fail(session, 'timeout'), timeout === undefined ? limit : timeout);
    return session;
  }

  // One picture that only the Mac can decode. take(gone) gives the video that
  // frame-session.js has for it. Whatever ends that also ends this.
  function still(message, take) {
    const options = message.sender === APP && message.isSubscription ? readStill(message.payload) : null;
    if (!options) {
      message.respond({returnValue: false, errorText: 'Scene facts request denied', reason: 'failed'});
      return;
    }
    const session = begin(message, STILL_WAIT), video = take(() => fail(session, 'stale'));
    if (session.done) return;
    if (video.reason) { fail(session, video.reason); return; }
    if (video.body.length > VIDEO_MAX) { fail(session, 'limit'); return; }
    options.headers['Content-Length'] = video.body.length;
    // What arrived during the handshake may tell that the picture is another
    // one, or none: then no byte of it leaves. Once some did, the picture that
    // comes back is not used either.
    connect(session, 'still', options, () => {
      const {body} = video, late = video.lapsed();
      video.body = null;
      if (late) { fail(session, late); return; }
      session.offered = true;
      pour(session, body);
    }, reply => {
      const picture = stillOf(reply, video, message.payload.binding), late = picture ? video.lapsed() : 'failed';
      if (late || !video.ready()) { fail(session, late || 'stale'); return; }
      finish(session, {returnValue: true, still: {width: picture.width, height: picture.height, seconds: video.seconds, jpeg: picture.jpeg}});
    });
  }

  function connect(session, action, options, write, accept) {
    try {
      const outgoing = session.outgoing = request(options);
      outgoing.on('error', error => fail(session, UNVERIFIED.test(error.code || '') ? 'certificate' : 'offline'));
      // The Mac has accepted the token and the binding. Only now does the body
      // leave.
      outgoing.on('continue', () => { if (!session.done) write(outgoing); });
      outgoing.on('response', response => receive(session, action, response, accept));
      outgoing.flushHeaders();
    } catch (_) { fail(session, 'certificate'); }
  }

  return {
    handle,
    still,
    // Only the subscription that asked ends its request.
    cancel(message) { if (current && message.uniqueToken === current.token) finish(current, null); }
  };
}

module.exports = Object.assign(create(), {create, read});
