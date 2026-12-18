/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const http = require('http');
const https = require('https');
const {randomBytes} = require('crypto');
const {once} = require('events');
const {startupIndex} = require('./mp4-startup');
const {resumeOffset, resumeKeyframe} = require('./mp4-resume');
const {mkvInfo, mkvOffset} = require('./mkv-resume');

const LOOPBACK = '127.0.0.1';
const REDIRECTS = [301, 302, 303, 307, 308];
const RETRYABLE = [408, 429, 500, 502, 503, 504, 509];
const EXPIRED_REDIRECT = [401, 403, 404, 410];
const CORRUPT_RESUME = Symbol('zero-filled resume sample');

function mediaUrl(value, base) {
  const url = new URL(value, base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Unsupported media URL');
  }
  if (base && base.protocol === 'https:' && url.protocol !== 'https:') {
    throw new Error('Insecure media redirect');
  }
  return url;
}

function requestRange(url, range, state) {
  return new Promise((resolve, reject) => {
    if (state.closed) { reject(new Error('Transfer closed')); return; }
    const transport = url.protocol === 'https:' ? https : http;
    const request = state.request = transport.get(url, {
      agent: false,
      headers: {Range: range, 'Accept-Encoding': 'identity', 'User-Agent': state.userAgent}
    }, resolve);
    request.on('error', reject);
    request.setTimeout(30000, () => request.destroy(new Error('Upstream timeout')));
  });
}

async function upstream(origin, start, end, state, expectedTotal, etag, modified) {
  const range = 'bytes=' + start + '-' + (end === null ? '' : end);
  let url = origin;
  for (let redirects = 0; redirects <= 5; redirects++) {
    const response = await requestRange(url, range, state);
    const status = response.statusCode;
    if (REDIRECTS.includes(status) && response.headers.location) {
      const location = response.headers.location;
      response.destroy();
      url = mediaUrl(location, url);
      continue;
    }
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers['content-range'] || '');
    const total = match && +match[3], last = match && +match[2];
    const length = response.headers['content-length'];
    const encoding = response.headers['content-encoding'];
    const rawTag = response.headers.etag;
    const tag = rawTag && !rawTag.startsWith('W/') ? rawTag : null;
    const stamp = response.headers['last-modified'] || null;
    if (status === 206 && match && +match[1] === start && Number.isSafeInteger(total) &&
        last >= start && last < total && (end === null || last <= end) &&
        (!length || +length === last - start + 1) && (!encoding || encoding === 'identity') &&
        (!expectedTotal || total === expectedTotal) && (!etag || etag === tag) && (!modified || modified === stamp)) {
      return {response, total, last, location: url, redirected: redirects > 0, etag: tag, modified: stamp};
    }
    response.destroy();
    const error = new Error('Upstream declined the media range');
    error.permanent = !RETRYABLE.includes(status) && !(redirects && EXPIRED_REDIRECT.includes(status));
    error.diagnostic = status === 206 ? 'invalid range' : 'upstream HTTP ' + status;
    throw error;
  }
  throw new Error('Too many media redirects');
}

// The provider's redirect is scoped to this session. Reuse it only for
// startup, and immediately forget it after a rejection or interruption.
async function startupRange(origin, start, end, state, media, etag) {
  if (media.freshUntil > Date.now()) {
    try {
      return await upstream(media.location, start, end, state, media.total, etag, media.modified);
    } catch (error) {
      if (state.closed) throw error;
      media.freshUntil = 0;
    }
  }
  return upstream(origin, start, end, state, media.total, etag, media.modified);
}

function requestedRange(header, total) {
  if (header === undefined) return {start:0, end:total - 1};
  const range = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!range || (!range[1] && !range[2])) return null;
  const first = +range[1], last = +range[2];
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return null;
  const start = range[1] ? first : Math.max(total - last, 0);
  const end = range[1] && range[2] ? Math.min(last, total - 1) : total - 1;
  return start <= end ? {start, end} : null;
}

function waitForDrain(response) {
  return new Promise(resolve => {
    function finish() {
      response.removeListener('drain', finish);
      response.removeListener('close', finish);
      resolve();
    }
    response.once('drain', finish);
    response.once('close', finish);
  });
}

// Read exactly the sniff window, leaving the rest of the authorized response
// paused until the native player requests it. Never download a second probe
// in parallel with the initial stream.
function readPrefix(response, size) {
  return new Promise((resolve, reject) => {
    function stop() {
      response.removeListener('readable', read);
      response.removeListener('error', fail);
      response.removeListener('aborted', fail);
      response.removeListener('close', fail);
      response.removeListener('end', fail);
    }
    function fail() { stop(); reject(new Error('Incomplete media prefix')); }
    function read() {
      const bytes = response.read(size);
      if (!bytes) return;
      if (bytes.length !== size) { fail(); return; }
      stop();
      resolve(bytes);
    }
    response.on('readable', read);
    response.once('aborted', fail);
    response.once('error', fail);
    response.once('close', fail);
    response.once('end', fail);
    read();
  });
}

// Report each startup milestone at most once per relay. The subscriber
// stamps it on the TV clock; no offsets, URLs or byte contents leave here.
function evidence(media, name) {
  if (!media.onStartup || media.reported[name]) return;
  media.reported[name] = true;
  try { media.onStartup(name); } catch (_) { /* subscriber closed */ }
}

// Native demand has consumed the final byte of the whole prepared range.
// A prepared range that ends the file is not reported: no origin request
// follows it. A transfer that ends early is a stall, not this end.
function preparedFinal(media, ahead, next) {
  return next >= ahead.start + ahead.bytes.length && next < media.total;
}

function discardInitial(media) {
  if (!media.initial) return;
  clearTimeout(media.initial.timer);
  media.initial.request.destroy();
  media.initial = null;
}

function cancelAhead(media) {
  const ahead = media.ahead;
  if (!ahead) return;
  ahead.closed = true;
  if (ahead.request) ahead.request.destroy();
  media.ahead = null;
}

// Prepare at most one small range on the TV while the viewer is browsing.
// The native decoder decides the actual seek position. A missed hint never
// changes the requested range or delays a request waiting for the prediction.
async function prepareAhead(origin, media, userAgent, resume) {
  const index = media.index;
  const start = resume ? Math.max(index.next, resume) : index.next;
  const length = Math.min(media.total - start, 4 * 1024 * 1024);
  if (length <= 0) return;
  const ahead = media.ahead = {start, next:start, userAgent, bytes:Buffer.alloc(length)};
  try {
    const part = await startupRange(origin, start, start + length - 1, ahead, media, media.etag);
    ahead.etag = part.etag;
    ahead.modified = part.modified;
    for await (const chunk of part.response) {
      if (ahead.closed || ahead.next + chunk.length > part.last + 1) return;
      ahead.next += chunk.copy(ahead.bytes, ahead.next - start);
    }
  } finally {
    ahead.done = true;
    if (ahead.request) ahead.request.destroy();
  }
}

// Matroska often places Cues at the very end. Keep that small tail for
// native range requests as well as lookup of the previous video keyframe.
async function prepareMatroska(origin, media, userAgent, seconds) {
  const info = mkvInfo(media.index.bytes, media.total);
  if (!info || info.cuesOffset < media.index.next) return;
  const start = Math.max(media.index.next, info.cuesOffset - 65536);
  const end = Math.min(media.total - 1, info.cuesOffset + 2 * 1024 * 1024 - 1);
  const tail = media.tail = {start, next:start, userAgent, bytes:Buffer.alloc(end - start + 1)};
  try {
    const part = await startupRange(origin, start, end, tail, media, media.etag);
    for await (const chunk of part.response) {
      if (tail.closed || tail.next + chunk.length > part.last + 1) return;
      tail.next += chunk.copy(tail.bytes, tail.next - start);
    }
  } finally {
    tail.done = true;
    if (tail.request) tail.request.destroy();
  }
  if (tail.closed || tail.next <= info.cuesOffset) return;
  const cues = tail.bytes.subarray(info.cuesOffset - start, tail.next - start);
  const offset = mkvOffset(cues, info, seconds, media.total);
  if (offset !== null && offset >= media.index.next) {
    // webOS asks for the exact cluster offset. Leading bytes here would
    // make a cold resume wait for unrelated data before the first frame.
    await prepareAhead(origin, media, userAgent, offset);
  }
}

// Hold only an all-zero leading portion of the indexed sync sample. Normal
// media passes through as soon as any byte is nonzero. A sufficiently long,
// entirely zero-filled prefix cannot represent this known video sample.
function resumeWriter(res, sample, onAccept) {
  const required = Math.min(16 * 1024, sample.size);
  let pending = [], checked = 0;
  const writer = {
    accepted: false,
    write(bytes) {
      if (writer.accepted) return res.write(bytes);
      const length = Math.min(bytes.length, required - checked);
      for (let i = 0; i < length; i++) {
        if (bytes[i] !== 0) {
          writer.accepted = true;
          onAccept();
          const output = pending.length ? Buffer.concat([...pending, bytes]) : bytes;
          pending = [];
          return res.write(output);
        }
      }
      checked += length;
      if (checked === required) throw CORRUPT_RESUME;
      pending.push(bytes);
      return true;
    },
    end(bytes) {
      if (bytes && bytes.length) writer.write(bytes);
      if (pending.length) res.write(Buffer.concat(pending));
      pending = [];
      res.end();
    }
  };
  return writer;
}

async function sendMedia(res, origin, range, media, state, onResume, writer = res, retrying = false) {
  let next = range.start, attempts = 0, lastReset = 0;
  let etag = retrying ? state.resumeEtag || media.etag : media.etag;
  // Native prepared bytes count as a hit only once they are forwarded. A
  // guarded resume holds a zero prefix: it counts if accepted on this attempt
  // (even when origin bytes accept it), never when discarded or canceled.
  let preparedPending = false;
  function settleHit() {
    if (!preparedPending || writer !== res && !writer.accepted) return;
    preparedPending = false;
    if (media.onHit) { media.onHit(); media.onHit = null; }
  }
  // The cache contains only initialized bytes through the end of moov.
  // It also covers short native header probes such as bytes=0-1.
  const index = media.index;
  while (index && next < index.bytes.length && !state.closed) {
    if (next >= index.next) {
      // A Play press during a browsing scan can reuse the same transfer.
      // If the owner fails or is canceled, continue at the first missing byte.
      if (!media.filling || media.filling === state) break;
      await new Promise(resolve => setTimeout(resolve, 25));
      continue;
    }
    const stop = Math.min(range.end + 1, index.next);
    const bytes = index.bytes.subarray(next, stop);
    if (stop > range.end) { writer.end(bytes); return; }
    next = stop;
    if (!writer.write(bytes)) await waitForDrain(res);
  }
  if (state.closed) return;
  const tail = media.tail;
  const ahead = retrying ? null : tail && next >= tail.start && next < tail.start + tail.bytes.length ? tail : media.ahead;
  if (ahead && next >= ahead.start && next < ahead.start + ahead.bytes.length) {
    // Let a matching in-flight range feed the decoder directly. Give up if
    // it stalls, then use the normal origin retry path at the exact next byte.
    // Only native demand reports prepared use. Browser XHRs carry an Origin
    // header and may read these bytes without taking the native first hit.
    const prepared = ahead !== tail && state.native;
    let deadline = Date.now() + 2400;
    while (!state.closed && !ahead.closed && next < ahead.start + ahead.bytes.length) {
      if (next >= ahead.next) {
        if (ahead.done || Date.now() >= deadline) break;
        await new Promise(resolve => setTimeout(resolve, 25));
        continue;
      }
      if (writer !== res && !writer.accepted) {
        state.resumeEtag = state.resumeEtag || media.etag || ahead.etag;
        state.resumeModified = state.resumeModified || media.modified || ahead.modified;
      }
      const stop = Math.min(range.end + 1, ahead.next);
      const bytes = ahead.bytes.subarray(next - ahead.start, stop - ahead.start);
      if (prepared) preparedPending = true;
      if (stop > range.end) {
        writer.end(bytes);
        settleHit();
        // A response that ends exactly on the final prepared byte is the
        // end too: the next native range starts outside the prepared range.
        if (prepared && preparedFinal(media, ahead, stop)) evidence(media, 'preparedEnd');
        return;
      }
      next = stop;
      const flushed = writer.write(bytes);
      settleHit();
      if (!flushed) await waitForDrain(res);
      deadline = Date.now() + 1200;
    }
    // Open native demand leaving the prepared range before its end falls
    // back to the origin: a stall, even if the range never delivered a byte.
    if (prepared && !state.closed) {
      if (next < ahead.start + ahead.bytes.length) evidence(media, 'preparedStall');
      else if (preparedFinal(media, ahead, next)) evidence(media, 'preparedEnd');
    }
    if (!state.closed && !ahead.done && ahead !== tail) cancelAhead(media);
  }
  while (next <= range.end && !state.closed) {
    const before = next;
    // The first demand for missing index bytes, just before their transfer
    // is reused or requested and before any of them can be appended.
    if (index && next < index.bytes.length && index.next < index.bytes.length) evidence(media, 'indexDemand');
    try {
      // Resume interrupted transfers through the authorized origin.
      let part;
      if (retrying && !writer.accepted) {
        // The first corrupt copy was never forwarded. Revalidate the same
        // requested range through a fresh origin redirect, not prepared bytes.
        part = await upstream(origin, next, range.end, state, media.total, etag, state.resumeModified || media.modified);
      } else if (media.initial && next === media.initial.offset && !media.response.destroyed) {
        clearTimeout(media.initial.timer);
        state.request = media.initial.request;
        media.initial = null;
        part = media;
      } else {
        discardInitial(media);
        if (attempts) media.freshUntil = 0;
        part = await startupRange(origin, next, range.end, state, media, etag);
      }
      etag = etag || part.etag;
      if (writer !== res && !writer.accepted && !retrying) {
        state.resumeEtag = state.resumeEtag || etag;
        state.resumeModified = state.resumeModified || media.modified || part.modified;
      }
      let reportResume = attempts > 0;
      for await (const chunk of part.response) {
        if (state.closed) return;
        const remaining = part.last - next + 1;
        if (chunk.length > remaining) throw new Error('Upstream exceeded its byte range');
        // A native range can end before the open-ended initial response.
        const bytes = chunk.subarray(0, range.end - next + 1);
        if (index && index.next < index.bytes.length) {
          // Keep the whole validated chunk, not only this demand, so the next
          // native range does not download already received index bytes again.
          const before = index.next;
          index.append(next, chunk);
          if (index.next > before) {
            evidence(media, 'indexFillStart');
            if (index.next === index.bytes.length) evidence(media, 'indexFilled');
          }
          // A native cold load will request its own exact seek range as soon
          // as it decodes the index. Do not race it with another connection.
          if (index.next === index.bytes.length && range.end + 1 === index.next && media.resumeEarly) media.resumeEarly();
        }
        next += bytes.length;
        if (reportResume && onResume) { onResume(); reportResume = false; }
        const flushed = writer.write(bytes);
        settleHit();
        if (!flushed) await waitForDrain(res);
        if (next > range.end) break;
      }
      if (retrying && !writer.accepted && next <= range.end) throw new Error('Incomplete resume validation');
      if (next === part.last + 1) { attempts = 0; continue; }
    } catch (error) {
      if (state.closed) return;
      if (error === CORRUPT_RESUME || error.permanent || retrying && !writer.accepted) throw error;
    } finally {
      if (state.request) state.request.destroy();
    }
    if (next > range.end) break;
    const now = Date.now();
    if (next > before && now - lastReset > 20000) { attempts = 0; lastReset = now; }
    if (++attempts > 3) throw new Error('Upstream media transfer interrupted');
    if (attempts > 1) await new Promise(resolve => setTimeout(resolve, 500 * attempts));
  }
  if (!state.closed) writer.end();
}

async function sendRange(res, origin, range, media, state, onResume) {
  const index = media.index;
  // Only a native seek at the exact indexed video sync sample is eligible.
  // Browser metadata and subtitle XHRs carry an Origin header.
  if (!media.resumeAt || !state.native || !index || index.next !== index.bytes.length || range.start < index.bytes.length) {
    return sendMedia(res, origin, range, media, state, onResume);
  }
  if (media.resumeSample === undefined) media.resumeSample = resumeKeyframe(index.bytes, media.resumeAt, media.total);
  const sample = media.resumeSample;
  if (!sample || range.start !== sample.offset || range.end - range.start + 1 < Math.min(16 * 1024, sample.size)) {
    return sendMedia(res, origin, range, media, state, onResume);
  }
  evidence(media, 'resumeDemand');
  while (media.resumeCheck && !state.closed) await media.resumeCheck;
  if (state.closed) return;
  if (media.resumeInvalid) { closeInvalidDemand(res, state); return; }
  if (media.resumeValidated) return sendMedia(res, origin, range, media, state, onResume);

  let release;
  const check = media.resumeCheck = new Promise(resolve => { release = resolve; });
  function releaseCheck() {
    if (media.resumeCheck === check) media.resumeCheck = null;
    release();
  }
  function accept() { media.resumeValidated = true; evidence(media, 'resumeAccepted'); releaseCheck(); }
  try {
    await sendMedia(res, origin, range, media, state, onResume, resumeWriter(res, sample, accept));
  } catch (error) {
    if (error !== CORRUPT_RESUME || state.closed) throw error;
    cancelAhead(media);
    discardInitial(media);
    media.freshUntil = 0;
    const retry = resumeWriter(res, sample, accept);
    const deadline = setTimeout(() => {
      if (!retry.accepted && state.request) state.request.destroy(new Error('Resume validation timeout'));
    }, 6000);
    try {
      await sendMedia(res, origin, range, media, state, onResume, retry, true);
    } catch (retryError) {
      if (retryError !== CORRUPT_RESUME || state.closed) throw retryError;
      media.resumeInvalid = true;
      try { if (media.onInvalidResume) media.onInvalidResume(media.resumeAt); } catch (_) { /* subscriber closed */ }
      closeInvalidDemand(res, state);
    } finally { clearTimeout(deadline); }
  } finally { releaseCheck(); }
}

function closeInvalidDemand(res, state) {
  if (state.closed) return;
  state.closed = true;
  if (state.request) state.request.destroy();
  // Deliver the subscription notification before a premature HTTP close
  // can be interpreted as an ordinary native playback/network failure.
  const timer = setTimeout(() => res.destroy(), 1000);
  res.once('close', () => clearTimeout(timer));
}

async function openRelay(value, type, onResume, userAgent = 'Velvo', probe = {}) {
  const origin = mediaUrl(value);
  probe.userAgent = userAgent;
  const fast = probe.fastStart;
  const media = await upstream(origin, 0, fast ? null : 0, probe, null, null);
  try {
    if (probe.closed) throw new Error('Relay closed during setup');
    if (!media.redirected) {
      const error = new Error('The origin serves media directly');
      error.diagnostic = 'no redirect';
      throw error;
    }
    if (fast) {
      media.freshUntil = Date.now() + 12000;
      const size = Math.min(65536, media.total);
      if (media.last + 1 < size) throw new Error('Short initial range');
      const prefix = await readPrefix(media.response, size);
      if (probe.closed) throw new Error('Relay closed during setup');
      if (size >= 4 && prefix.readUInt32BE(0) === 0x1a45dfa3) {
        // The provider sometimes labels Matroska files as MP4. Share this
        // header only within the active relay, never in the MP4 index cache.
        type = 'video/x-matroska';
        media.index = {bytes:prefix, next:size, hit:false};
      } else {
        type = 'video/mp4';
        media.index = startupIndex(origin, media, prefix);
      }
      // A verified MP4 may have its index at the end of the file or outside
      // the startup cache's size limit. Reuse the validated redirect for a
      // regular relay instead of making a second request to the origin.
      if (!media.index) {
        const ftypSize = size >= 8 && prefix.readUInt32BE(0);
        const extended = ftypSize === 1 && size >= 16;
        const boxSize = extended ? prefix.readUInt32BE(8) * 4294967296 + prefix.readUInt32BE(12) : ftypSize;
        if (prefix.toString('latin1', 4, 8) !== 'ftyp' || !Number.isSafeInteger(boxSize) ||
            boxSize < (extended ? 24 : 16) || boxSize > media.total) {
          throw new Error('Not a front-indexed MP4 or Matroska file');
        }
      }
      if (probe.closed) throw new Error('Relay closed during setup');
      if (media.index && !media.index.hit && media.index.next === size && media.last >= size) {
        media.initial = {offset:size, request:probe.request,
          timer:setTimeout(() => discardInitial(media), 8000)};
        probe.request = null;
      }
    }
  } finally {
    if (!media.initial) media.response.destroy();
  }
  media.onHit = probe.onHit;
  media.resumeAt = type === 'video/mp4' && Number.isFinite(probe.warmSeconds) && probe.warmSeconds > 30 ? probe.warmSeconds : 0;
  media.onInvalidResume = probe.onInvalidResume;
  media.onStartup = probe.onStartup;
  media.reported = {};
  const route = '/' + randomBytes(24).toString('hex');
  const clients = new Map();
  let canPrepare = Number.isFinite(probe.warmSeconds) && probe.warmSeconds >= 0;
  function prime() {
    if (!canPrepare || probe.closed || !media.index || media.index.next !== media.index.bytes.length) return;
    canPrepare = false;
    if (type === 'video/x-matroska') {
      if (probe.warmSeconds > 30) {
        prepareMatroska(origin, media, userAgent, probe.warmSeconds).catch(() => cancelAhead(media));
      }
      return;
    }
    const resume = probe.warmSeconds > 30 && resumeOffset(media.index.bytes, probe.warmSeconds, media.total);
    if (probe.warmSeconds > 30 && !resume) return;
    prepareAhead(origin, media, userAgent, resume).catch(() => cancelAhead(media));
  }
  const server = http.createServer((req, res) => {
    if (req.url !== route || !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      res.writeHead(404).end();
      return;
    }
    // The app reads a single range via XHR on this unguessable loopback route.
    res.setHeader('Access-Control-Allow-Origin', 'null');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {'Access-Control-Allow-Headers':'Range', 'Access-Control-Allow-Methods':'GET'}).end();
      return;
    }
    const range = requestedRange(req.headers.range, media.total);
    if (!range) {
      res.writeHead(416, {'Content-Range': 'bytes */' + media.total}).end();
      return;
    }
    const headers = {
      'Accept-Ranges': 'bytes',
      'Content-Type': type,
      'Content-Length': range.end - range.start + 1,
      'Cache-Control': 'no-store'
    };
    if (req.headers.range) headers['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + media.total;
    res.writeHead(req.headers.range ? 206 : 200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    const state = {closed: false, userAgent, native:req.headers.origin === undefined};
    clients.set(res, state);
    res.on('close', () => {
      state.closed = true;
      if (state.request) state.request.destroy();
      clients.delete(res);
    });
    const index = media.index;
    if (index && !media.filling && range.start <= index.next && index.next < index.bytes.length &&
        range.end + 1 >= index.bytes.length) media.filling = state;
    sendRange(res, origin, range, media, state, onResume).then(() => {
      if (index && range.end + 1 === index.bytes.length) prime();
    }).catch(() => res.destroy()).finally(() => {
      if (media.filling === state) media.filling = null;
    });
  });
  // A short lifetime for unused keep-alive sockets makes closing a film cheap.
  server.keepAliveTimeout = 1000;
  server.listen(0, LOOPBACK);
  try { await once(server, 'listening'); } catch (error) { discardInitial(media); throw error; }
  if (probe.warmSeconds > 30) media.resumeEarly = prime;
  const mp4Index = type === 'video/mp4' && media.index;
  const indexInitialBytes = mp4Index ? mp4Index.next : 0;
  if (media.index && (media.index.hit || type === 'video/x-matroska')) prime();
  return {
    container: type === 'video/mp4' ? 'mp4' : 'mkv',
    frontIndexed: !!(media.index && type === 'video/mp4'),
    cacheHit: !!(media.index && media.index.hit),
    partialCacheHit: !!(mp4Index && mp4Index.partialHit),
    indexTotalBytes: mp4Index ? mp4Index.bytes.length : 0,
    indexInitialBytes,
    mediaTotalBytes: media.total,
    url: 'http://' + LOOPBACK + ':' + server.address().port + route,
    close() {
      probe.closed = true;
      discardInitial(media);
      cancelAhead(media);
      if (media.tail) {
        media.tail.closed = true;
        if (media.tail.request) media.tail.request.destroy();
      }
      clients.forEach((state, res) => {
        state.closed = true;
        if (state.request) state.request.destroy();
        res.destroy();
      });
      server.close();
    }
  };
}

module.exports = {openRelay};
