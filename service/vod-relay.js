/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const http = require('http');
const https = require('https');
const {randomBytes} = require('crypto');
const {once} = require('events');
const {startupIndex, boxWalk, openingWalk, passedUnseen} = require('./mp4-startup');
const {resumeOffset, resumeKeyframe} = require('./mp4-resume');
const {mkvInfo, mkvOffset, mkvSubtitleTimes} = require('./mkv-resume');

const LOOPBACK = '127.0.0.1';
const REDIRECTS = [301, 302, 303, 307, 308];
const RETRYABLE = [408, 429, 500, 502, 503, 504, 509];
const EXPIRED_REDIRECT = [401, 403, 404, 410];
const PREFIX = 65536;                 // bytes read afresh at every fast opening
const CORRUPT_RESUME = Symbol('zero-filled resume sample');
// An ETag that stands for one exact copy of a file: quoted, not empty and not
// weak. Every later response has to repeat it (see upstream). It says so only
// about the address that gave it: another address may use the same tag for
// other bytes (see sameResource).
const ONE_COPY = /^"[\x21\x23-\x7e\x80-\xff]+"$/;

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
      // answer: a name of its own for this one response, compared in memory only.
      return {response, total, last, location: url, redirected: redirects > 0, etag: tag, modified: stamp, answer: Symbol('answer')};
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
// attempt, when given, is called before each logical range request: the
// reused redirect and the fresh one after its rejection, not redirect hops.
async function startupRange(origin, start, end, state, media, etag, attempt) {
  if (media.freshUntil > Date.now()) {
    if (attempt) attempt();
    try {
      return await upstream(media.location, start, end, state, media.total, etag, media.modified);
    } catch (error) {
      if (state.closed) throw error;
      media.freshUntil = 0;
    }
  }
  if (attempt) attempt();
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

// ---- Watching what native playback receives (see speech-capture.js and
// frame-capture.js)
// A watcher sees bytes after playback got them. Whatever it does or throws,
// delivery and teardown go on as without it, so its first failure ends it.

// Ends one watcher and lets another be installed. A watcher that ended
// before never takes a newer one with it.
function unwatch(media, watcher) {
  if (media.watcher === watcher) media.watcher = null;
  if (watcher.over) return;
  watcher.over = true;
  watcher.staged.clear();
  try { if (watcher.capture) watcher.capture.stop(); } catch (_) { /* it is gone either way */ }
}

function show(media, from, bytes) {
  const watcher = media.watcher;
  try { watcher.capture.observe(from, bytes); } catch (_) { unwatch(media, watcher); }
}

// The origin broke off under native playback. A watcher with a reset is told
// at once, before the pause and the new connection that may follow.
function interrupted(media, reason) {
  const watcher = media.watcher;
  if (!watcher || !watcher.capture) return;
  try { if (watcher.capture.reset) watcher.capture.reset(reason); } catch (_) { unwatch(media, watcher); }
}

// Every accepted response comes by here before a byte of it is used. One from
// another address than the relay's first, down to the query, or with another
// tag, may be another file, whatever its tag and length. Playback takes it as
// ever. A watcher that joins pieces of video must not: it ends, and there is
// no other for this relay, since its index and prepared bytes are shared. One
// that lives on a single answer joins nothing, and only what playback gets of
// others counts there (feed).
function sameResource(media, part) {
  const moved = part.location.href !== media.location.href;
  if (!media.mixed && (moved || part.etag !== media.etag)) {
    media.mixed = moved ? 'address' : 'tag';
    if (!media.watcher || !media.watcher.sole) interrupted(media, 'resource');
    forgetLate(media);
  }
  return part;
}

// The index of an MP4 that was opened without it, put together from what is
// read through this relay anyway (mp4-late-index.js). Only a watcher that asks
// for it brings it about, and it outlives that watcher, for the next one: the
// player reads an index once. frame-session.js decides until when.
//
// What is known of the boxes (roots) stays with the relay, and so does the
// reason if the file was ever refused. If a read contradicts an earlier one,
// the watcher ends at once, and there is never another picture from here.
function lateIndex(media) {
  if (!media.late) media.late = require('./mp4-late-index').createLateIndex(rootsOf(media), () => interrupted(media, 'conflict'));
  return media.late;
}
function rootsOf(media) {
  if (!media.roots) media.roots = boxWalk(media.total);
  return media.roots;
}
// Bytes of an MP4 that was opened without its index went to the player or, if
// not native, to the app. While no index is put together, those of the player
// decide whether one ever may be (passedUnseen). The app's do not: the player
// never saw them.
function passedBy(media, from, bytes, native) {
  if (media.late) media.late.add(from, bytes);
  else if (native && media.regular) passedUnseen(rootsOf(media), from, bytes);
}
function forgetLate(media) {
  if (media.late) media.late.stop();
  media.late = null;
}

// Whether all bytes here, the index included, are one copy of one resource.
// An index remembered from an earlier opening is known to be this copy's only
// as far as the fresh prefix it was compared with goes. A longer one is good
// enough for playback, as before, and not proven.
function oneCopy(media) {
  const index = media.index, remembered = !!index && !!(index.hit || index.partialHit);
  return ONE_COPY.test(media.etag || '') && !media.mixed && !(remembered && index.bytes.length > PREFIX);
}

// ---- One answer
// Without a strong tag nothing says that two answers of the origin are of one
// copy, whatever address, length or date they have. One answer needs no such
// word: if the header or index and all media that native playback ever got
// through this relay came with the answer to the opening, they belong together.
//
// So every answer has a name of its own, and so has whatever is kept of one:
// the index, a prepared range, the tail. Before any byte is written to native
// playback its name is compared (feed), whether or not anyone watches. The
// first one of another answer, or anything that leaves it open what the player
// got, ends this for the relay: no later watcher gets it back. What the app
// reads is not playback and proves nothing. It only matters if it takes the
// answer away or adds to the index.
//
// This changes nothing about what is requested, held or written.
function endSole(media, reason) {
  const sole = media.sole;
  if (!sole || sole.lost) return;
  sole.lost = reason;
  const watcher = media.watcher;
  if (!watcher || !watcher.sole) return;
  interrupted(media, reason);
  unwatch(media, watcher);             // whatever it made of that
}

// That bytes were handed to a response does not mean that they left it. Here
// they count once the connection took them: when the write calls back, and at
// the end of a response when that has finished. Until then they are staged: the
// watcher of that moment holds them, and they go with it. They are the very
// bytes the response still holds itself, so nothing is copied, and no more of
// them wait than it takes before it asks to be drained.
//
// sole.through is how far native playback has the file without a gap, from its
// first byte on, whether or not anyone watches. A read that begins beyond it
// adds nothing. That is a number only. What a picture rests on in the header or
// index has to lie before it (frame-capture.js).
function stage(media, from, bytes) {
  const watcher = media.watcher, entry = {from, to:from + bytes.length, watcher:watcher && watcher.sole ? watcher : null};
  if (!entry.watcher) return entry;
  watcher.staged.set(entry, bytes);
  // Reading a whole index can begin now. It proves nothing yet.
  try { if (watcher.capture.prepare) watcher.capture.prepare(); } catch (_) { unwatch(media, watcher); }
  return entry;
}
function unstage(entry) {
  if (entry.watcher) entry.watcher.staged.delete(entry);
}
// The connection did not take them. Nobody knows what of it the player got, and
// that holds from now on, not only once the response closes.
function failed(media, entry) {
  unstage(entry);
  endSole(media, 'aborted');
}
function arrived(media, entry) {
  const {from, to, watcher} = entry, sole = media.sole, bytes = watcher && watcher.staged.get(entry);
  unstage(entry);
  if (sole.lost) return;
  if (from <= sole.through) sole.through = Math.max(sole.through, to);
  if (bytes && media.watcher === watcher) show(media, from, bytes);
}

// The answer to the opening may break off while nothing reads it: before the
// player came, or while the player holds the relay back. What reads it hears of
// that only when it goes on. The proof ends in the very event. That includes
// the relay's own timeout for an idle connection.
//
// Nothing else changes with it: whatever is asked for again is asked for when
// it was before. An answer that arrived whole broke nothing, and neither did
// one that the relay closes itself (letGo). The listeners stay as long as the
// response, since one for 'error' decides whether Node.js emits it.
function guardAnswer(media, request) {
  const {response} = media;
  function broke() {
    if (!media.done && !response.complete) endSole(media, 'interrupted');
  }
  media.request = request;
  for (const name of ['aborted', 'error', 'close']) response.on(name, broke);
  request.on('error', broke);
  if (response.aborted || response.destroyed) broke();
}
// The relay is about to close this request, for a reason of its own.
function letGo(media, request) {
  if (request && request === media.request) media.done = true;
}

// Bytes of an answer are about to go to whoever reads. reason: what it means
// if they are not of the first one.
function feed(media, state, answer, reason) {
  if (!state.native) return;
  state.fed = true;
  if (answer !== media.answer) endSole(media, reason);
}

// What the opening left. Its answer goes on only if more than the first bytes
// is needed for the header or index (media.initial), or was all there is.
function openSole(media, type) {
  const index = media.index;
  if (!index) return 'no-index';
  if (index.hit || index.partialHit) return 'remembered-index';
  if (media.initial || index.next === media.total) return null;
  return type === 'video/mp4' && index.next === index.bytes.length ? 'short-index' : 'short-opening';
}

function tagKind(tag) {
  return !tag ? 'absent' : /^W\//i.test(tag) ? 'weak' : ONE_COPY.test(tag) ? 'strong' : 'malformed';
}

// Only for a copy that has no strong name. With one, the rules above hold.
function oneAnswer(media) {
  return media.tagKind !== 'strong' && !!media.sole && !media.sole.lost;
}

// Why there can be pictures or not, in fixed words. Nothing of the file, the
// tag or the address is in it.
function proofOf(media) {
  const index = media.index;
  return {basis:oneCopy(media) ? 'tag' : oneAnswer(media) ? 'answer' : 'none', tag:media.tagKind,
    index:!index ? 'late' : index.hit || index.partialHit ? 'remembered' : 'fresh', resource:media.mixed || 'same', answer:media.sole.lost || 'one'};
}

// How much of the index is in memory by now: none ever, part or the whole.
function heldIndex(media, mp4) {
  const index = media.index;
  if (!mp4 || !index) return {state:'none', bytes:null, mediaData:null};
  return {state:index.next === index.bytes.length ? 'whole' : 'partial', bytes:index.bytes, mediaData:index.mediaData};
}

// Parts of the file already in memory that may say where its media data lies:
// the first bytes of a prepared range right after an MP4 index, and what
// holds the Cues of a Matroska file. These are views, for use at once. sole:
// nothing of another answer.
function heldPieces(media, mp4, sole) {
  const pieces = [], index = media.index, ahead = sole ? null : media.ahead, tail = sole ? null : media.tail;
  if (mp4) {
    const end = index ? index.bytes.length : 0;
    if (end && ahead && ahead.start === end) pieces.push({start:end, bytes:ahead.bytes.subarray(0, Math.min(64, ahead.next - end))});
  } else {
    if (index) pieces.push({start:0, bytes:index.bytes});
    if (tail && tail.done && !tail.closed) pieces.push({start:tail.start, bytes:tail.bytes.subarray(0, tail.next - tail.start)});
  }
  return pieces;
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

// ---- Delivery to native playback, for diagnostics only
// Two phases are measured on the service clock: the MP4 index as native
// playback reads it, and the first contiguous native demand after the
// prepared range ends (refill). Each reports one summary of counts, byte
// totals and durations; nothing names a URL, an offset or media content.
// Unknown durations are omitted from a summary, never reported as zero.
//
// Bytes count as delivered once the native response accepted them: after a
// write without backpressure, after its drain, or for the bytes passed to
// end() once the response finished. Accepted means handed to the loopback
// socket and the OS, not consumed by the decoder. Bytes of a response closed
// first, browser (XHR) reads and bytes a guarded resume still holds are not
// delivered. The index is served once the union of delivered native byte
// ranges covers all of it, in any order and with repeats; total bytes are
// counted separately. Coverage needing more than INDEX_SPANS separate
// ranges is abandoned without reporting the index as served.
//
// Durations are wall-clock time during which at least one native read of
// the phase was in that state, so overlapping reads never end each other's
// time. waitMs is time waiting for upstream data: new origin response
// headers (also reported alone as responseWaitMs), the next chunk, a retry
// pause or another read filling the index. drainMs is time the TV had not
// accepted written bytes. gapMs is time between native index reads with none
// open. requests counts each logical origin range attempt of the phase: a
// reused signed redirect and the fresh redirect after its rejection are two,
// redirect hops and the reused opening response are none. Phases that do not
// apply never read the clock.
const REFILL_WINDOW = 20000, INDEX_SPANS = 64, NONE = [];

function span() { return {open:0, since:0, ms:0, max:0}; }
function meter(fields) {
  return Object.assign({bytes:0, requests:0, wait:span(), response:span(), drain:span()}, fields);
}

// A read enters a state on every meter in list; returns what to leave with.
// With state, the interval is the response's own: its settlement leaves it,
// once, and a continuation leaving it later (a retry pause or a wait whose
// timer outlives the response) changes nothing. A response has at most one
// such interval per key at a time.
function enter(list, key, state) {
  if (!list.length) return null;
  const now = Date.now();
  list.forEach(m => { const s = m[key]; if (!s.open++) s.since = now; });
  if (state) (state.intervals || (state.intervals = {}))[key] = list;
  return list;
}
function leave(list, key, state) {
  if (!list) return null;
  if (state) {
    if (!state.intervals || state.intervals[key] !== list) return null;
    state.intervals[key] = null;
  }
  const now = Date.now();
  list.forEach(m => {
    const s = m[key];
    if (--s.open) return;
    s.ms += now - s.since;
    s.max = Math.max(s.max, now - s.since);
  });
  return null;
}
// Time in a state so far, including an interval still open at now.
function total(s, now) { return s.ms + (s.open ? now - s.since : 0); }
function longest(s, now) { return Math.max(s.max, s.open ? now - s.since : 0); }

// The meters a native read at next contributes to.
function meters(media, state, next) {
  const index = media.indexDelivery, refill = state.refill;
  const indexed = state.indexRead && index && !index.over && next < media.index.bytes.length;
  const refilling = refill && !refill.reported;
  if (!indexed) return refilling ? [refill] : NONE;
  return refilling ? [index, refill] : [index];
}

function summary(fields) {
  const out = {};
  Object.keys(fields).forEach(name => {
    if (fields[name] === null) return;
    const value = Math.round(fields[name]);
    out[name] = Number.isSafeInteger(value) && value >= 0 ? value : 0;
  });
  return out;
}

function reportDelivery(media, phase, values) {
  const key = 'delivery:' + phase;
  if (!media.onDelivery || media.reported[key]) return;
  media.reported[key] = true;
  try { media.onDelivery(phase, summary(values)); } catch (_) { /* subscriber closed */ }
}

// A native request starts. Browser reads are only counted.
function beginDelivery(media, state, range) {
  const index = media.indexDelivery;
  if (index && !index.over && range.start < media.index.bytes.length) {
    if (!state.native) index.browserReads++;
    else {
      const now = Date.now();
      if (!index.reads) {
        index.firstAt = now;
        index.fullHit = media.index.next === media.index.bytes.length ? 1 : 0;
      } else if (!index.open && index.lastEnd !== null) {
        index.gapMs += now - index.lastEnd;
        index.maxGapMs = Math.max(index.maxGapMs, now - index.lastEnd);
      }
      index.reads++;
      index.open++;
      state.indexRead = true;
    }
  }
  state.rangeEnd = range.end;
  // A new native request at the first byte after the prepared range.
  if (state.native && media.preparedEnd && !media.refill && range.start === media.preparedEnd.offset) startRefill(media, state, false);
}

// The native response finished (all bytes handed to the connection) or
// closed first. Called once per response. A prepared end staged by the
// final end() is published only for a finished response.
function settleDelivery(media, state, finished) {
  const last = state.last, end = state.preparedEnd;
  state.preparedEnd = null;
  if (last) {
    state.last = null;
    leave(last.draining, 'drain');
    if (finished) delivered(media, state, last.from, last.to, last.upstream);
  }
  if (finished && end) preparedEnded(media, end);
  // The refill reports what was still pending before this response leaves
  // the intervals it has open; the index gap starts once it has left them.
  if (state.refill) finishRefill(media, state, false);
  const open = state.intervals;
  if (open) {
    state.intervals = null;
    Object.keys(open).forEach(key => leave(open[key], key));
  }
  const index = media.indexDelivery;
  if (state.indexRead && index) {
    state.indexRead = false;
    index.open--;
    index.lastEnd = Date.now();
  }
}

// Adds [from, to) to sorted, disjoint covered ranges, merging neighbours.
// False when the result needs more than INDEX_SPANS ranges.
function cover(spans, from, to) {
  let i = 0;
  while (i < spans.length && spans[i][1] < from) i++;
  let j = i;
  for (; j < spans.length && spans[j][0] <= to; j++) {
    from = Math.min(from, spans[j][0]);
    to = Math.max(to, spans[j][1]);
  }
  spans.splice(i, j - i, [from, to]);
  return spans.length <= INDEX_SPANS;
}

// Bytes [from, to) were delivered to a native response.
function delivered(media, state, from, to, upstream) {
  const index = media.indexDelivery, end = index ? media.index.bytes.length : 0;
  if (state.indexRead && index && !index.over && from < end) {
    const part = Math.min(to, end) - from;
    if (!index.bytes) evidence(media, 'indexServeStart');
    index.bytes += part;
    if (upstream) index.upstreamBytes += part; else index.cacheBytes += part;
    if (!cover(index.spans, from, from + part)) {
      index.over = true;
      index.spans = null;
    } else if (index.spans[0][0] === 0 && index.spans[0][1] === end) {
      index.over = true;
      index.spans = null;
      const now = Date.now();
      evidence(media, 'indexServed');
      reportDelivery(media, 'index', {reads:index.reads, browserReads:index.browserReads, fullHit:index.fullHit,
        durationMs:now - index.firstAt, bytes:index.bytes, cacheBytes:index.cacheBytes, upstreamBytes:index.upstreamBytes,
        requests:index.requests, waitMs:total(index.wait, now), maxWaitMs:longest(index.wait, now),
        responseWaitMs:total(index.response, now), drainMs:total(index.drain, now), gapMs:index.gapMs, maxGapMs:index.maxGapMs});
    }
  }
  const refill = state.refill;
  if (refill && !refill.reported && to > from) {
    if (!refill.bytes) {
      refill.firstByteMs = Date.now() - refill.demandAt;
      evidence(media, 'refillFirstByte');
    }
    refill.bytes += to - from;
  }
  if (to > state.rangeEnd) state.complete = true;
}

function preparedEnded(media, offset) {
  evidence(media, 'preparedEnd');
  if (!media.preparedEnd) media.preparedEnd = {offset, at:Date.now()};
}

// The first contiguous native demand after the prepared range, either the
// same response continuing past its end (crossed) or a new request there.
// startMs, responseMs and firstByteMs run from this demand: the first new
// origin request, the first accepted origin response headers (after any
// failed attempts and retry pauses) and the first delivered byte.
function startRefill(media, state, crossed) {
  const now = Date.now();
  const refill = media.refill = state.refill = meter({crossed:crossed ? 1 : 0, demandAt:now, gapMs:now - media.preparedEnd.at,
    startMs:null, responseMs:null, firstByteMs:null, reported:false});
  refill.timer = setTimeout(() => finishRefill(media, state, true), media.refillWindow);
  if (refill.timer.unref) refill.timer.unref();
  evidence(media, 'refillDemand');
}

// Reported once: when the window elapses with the request still open, or
// when the response finished (complete), failed in the relay or was closed
// by the TV (canceled). Exactly one outcome is 1. waiting and draining
// tell what was still pending at that moment.
function finishRefill(media, state, elapsed) {
  const refill = state.refill;
  if (!refill || refill.reported) return;
  clearTimeout(refill.timer);
  refill.reported = true;
  const now = Date.now(), complete = !elapsed && !!state.complete, failed = !elapsed && !complete && !!state.failed;
  reportDelivery(media, 'refill', {crossed:refill.crossed, gapMs:refill.gapMs, startMs:refill.startMs, responseMs:refill.responseMs,
    firstByteMs:refill.firstByteMs, windowMs:now - refill.demandAt, bytes:refill.bytes, requests:refill.requests,
    waitMs:total(refill.wait, now), maxWaitMs:longest(refill.wait, now), responseWaitMs:total(refill.response, now),
    drainMs:total(refill.drain, now), waiting:refill.wait.open ? 1 : 0, draining:refill.drain.open ? 1 : 0,
    complete:complete ? 1 : 0, failed:failed ? 1 : 0, canceled:!elapsed && !complete && !failed ? 1 : 0, windowElapsed:elapsed ? 1 : 0});
}

function discardInitial(media) {
  if (!media.initial) return;
  clearTimeout(media.initial.timer);
  letGo(media, media.initial.request);
  media.initial.request.destroy();
  media.initial = null;
  endSole(media, 'released');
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
    const part = sameResource(media, await startupRange(origin, start, start + length - 1, ahead, media, media.etag));
    ahead.answer = part.answer;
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
    const part = sameResource(media, await startupRange(origin, start, end, tail, media, media.etag));
    tail.answer = part.answer;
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
  // Delivery diagnostics only; none of these change what is written or when.
  // held is the first byte a guarded resume writer has not released yet.
  let held = null;
  function drain(from) {
    const draining = enter(meters(media, state, from), 'drain', state);
    if (!draining) return waitForDrain(res);
    return waitForDrain(res).then(() => { leave(draining, 'drain', state); });
  }
  // The watcher there was when this transfer began or last wrote. One that
  // took its place since, as while a write drained, neither sees those bytes
  // nor ends with the connection they came from.
  let watcher = state.native ? media.watcher : null;
  // Where one answer is the proof. A resume that is still guarded never is.
  const staging = () => state.native && writer === res && oneAnswer(media);
  function write(bytes, from) {
    watcher = state.native ? media.watcher : null;
    if (!staging()) return writer.write(bytes);
    const entry = stage(media, from, bytes);
    try {
      return res.write(bytes, null, error => { if (error || state.closed) failed(media, entry); else arrived(media, entry); });
    } catch (error) { failed(media, entry); throw error; }
  }
  // Bytes at from went to native playback. Staged ones come by themselves.
  function observe(from, bytes) {
    if (watcher && !watcher.sole && media.watcher === watcher && !state.closed && (writer === res || writer.accepted)) show(media, from, bytes);
  }
  function brokeOff() {
    if (state.native && !state.closed) endSole(media, 'interrupted');
    if (watcher && media.watcher === watcher && !state.closed) interrupted(media);
    watcher = null;
  }
  // [from, to) was written and any backpressure has drained.
  function sent(from, to, upstream) {
    if (state.closed) return;
    if (writer !== res && !writer.accepted) { if (held === null) held = from; return; }
    if (held !== null) { from = held; held = null; }
    delivered(media, state, from, to, upstream);
  }
  // [from, to) was passed to end(), which also releases held bytes. It
  // counts once the response finishes (settleDelivery).
  function ended(from, to, upstream) {
    const list = meters(media, state, from);
    if (state.closed || list === NONE) return;
    state.last = {from:held === null ? from : held, to, upstream, draining:enter(list, 'drain')};
  }
  // Ends the response with [from, to). What it delivers is staged first, as
  // the response may finish during end(), and unstaged if end() throws (a
  // guarded resume rejecting its zero prefix). preparedEnd, when given, is
  // staged for settleDelivery too.
  function finish(bytes, from, to, upstream, preparedEnd) {
    if (from !== null) ended(from, to, upstream);
    if (preparedEnd && !state.closed) state.preparedEnd = preparedEnd;
    watcher = state.native ? media.watcher : null;
    if (bytes && staging()) state.final = stage(media, from, bytes); // it may finish at once
    try { writer.end(bytes); } catch (error) {
      if (state.final) failed(media, state.final);
      state.final = null;
      if (state.last) { leave(state.last.draining, 'drain'); state.last = null; }
      state.preparedEnd = null;
      throw error;
    }
    if (bytes) observe(from, bytes);
  }
  // The cache contains only initialized bytes through the end of moov.
  // It also covers short native header probes such as bytes=0-1.
  const index = media.index;
  while (index && next < index.bytes.length && !state.closed) {
    if (next >= index.next) {
      // A Play press during a browsing scan can reuse the same transfer.
      // If the owner fails or is canceled, continue at the first missing byte.
      if (!media.filling || media.filling === state) break;
      const waiting = enter(meters(media, state, next), 'wait', state);
      await new Promise(resolve => setTimeout(resolve, 25));
      leave(waiting, 'wait', state);
      continue;
    }
    const from = next, stop = Math.min(range.end + 1, index.next);
    const bytes = index.bytes.subarray(next, stop);
    feed(media, state, index.answer, 'index-filled');
    if (stop > range.end) { finish(bytes, from, stop, false); return; }
    next = stop;
    if (!write(bytes, from)) await drain(from);
    sent(from, stop, false);
    observe(from, bytes);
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
      const from = next, stop = Math.min(range.end + 1, ahead.next);
      const bytes = ahead.bytes.subarray(next - ahead.start, stop - ahead.start);
      feed(media, state, ahead.answer, 'prepared');
      if (prepared) preparedPending = true;
      if (stop > range.end) {
        // A response that ends exactly on the final prepared byte is the
        // end too, once it finishes: the next native range starts outside
        // the prepared range. A response closed first reports no end.
        finish(bytes, from, stop, false, prepared && preparedFinal(media, ahead, stop) ? stop : 0);
        settleHit();
        return;
      }
      next = stop;
      const flushed = write(bytes, from);
      settleHit();
      if (!flushed) await drain(from);
      sent(from, stop, false);
      observe(from, bytes);
      deadline = Date.now() + 1200;
    }
    // Open native demand leaving the prepared range before its end falls
    // back to the origin: a stall, even if the range never delivered a byte.
    if (prepared && !state.closed) {
      if (next < ahead.start + ahead.bytes.length) evidence(media, 'preparedStall');
      else if (preparedFinal(media, ahead, next)) {
        preparedEnded(media, next);
        // This response continues at the first byte after the range.
        if (!media.refill && next <= range.end) startRefill(media, state, true);
      }
    }
    if (!state.closed && !ahead.done && ahead !== tail) cancelAhead(media);
  }
  while (next <= range.end && !state.closed) {
    const before = next;
    // The first demand for missing index bytes, just before their transfer
    // is reused or requested and before any of them can be appended.
    if (index && next < index.bytes.length && index.next < index.bytes.length) evidence(media, 'indexDemand');
    // Waiting runs from here through the first chunk; responding only until
    // the headers of a new origin response are accepted.
    let waiting = null, responding = null;
    try {
      // Resume interrupted transfers through the authorized origin.
      let part;
      if (media.initial && next === media.initial.offset && !media.response.destroyed && !(retrying && !writer.accepted)) {
        clearTimeout(media.initial.timer);
        state.request = media.initial.request;
        media.initial = null;
        part = media;
        if (!state.native) endSole(media, 'released');
      } else {
        const list = meters(media, state, next), refill = state.refill;
        const attempt = list === NONE ? null : () => { list.forEach(m => { m.requests++; }); };
        waiting = enter(list, 'wait', state);
        responding = enter(list, 'response', state);
        if (refill && !refill.reported && refill.startMs === null) {
          refill.startMs = Date.now() - refill.demandAt;
          evidence(media, 'refillStart');
        }
        if (retrying && !writer.accepted) {
          // The first corrupt copy was never forwarded. Revalidate the same
          // requested range through a fresh origin redirect, not prepared bytes.
          if (attempt) attempt();
          part = await upstream(origin, next, range.end, state, media.total, etag, state.resumeModified || media.modified);
        } else {
          discardInitial(media);
          if (attempts) media.freshUntil = 0;
          part = await startupRange(origin, next, range.end, state, media, etag, attempt);
        }
        sameResource(media, part);
        responding = leave(responding, 'response', state);
        if (refill && !refill.reported && refill.responseMs === null) refill.responseMs = Date.now() - refill.demandAt;
      }
      etag = etag || part.etag;
      if (writer !== res && !writer.accepted && !retrying) {
        state.resumeEtag = state.resumeEtag || etag;
        state.resumeModified = state.resumeModified || media.modified || part.modified;
      }
      let reportResume = attempts > 0;
      if (!waiting) waiting = enter(meters(media, state, next), 'wait', state);
      for await (const chunk of part.response) {
        waiting = leave(waiting, 'wait', state);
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
            if (part.answer !== index.answer) {
              index.answer = null;           // of more than one, for good
              endSole(media, 'index-filled');
            }
            evidence(media, 'indexFillStart');
            if (index.next === index.bytes.length) evidence(media, 'indexFilled');
          }
          // A native cold load will request its own exact seek range as soon
          // as it decodes the index. Do not race it with another connection.
          if (index.next === index.bytes.length && range.end + 1 === index.next && media.resumeEarly) media.resumeEarly();
        }
        const from = next;
        next += bytes.length;
        if (reportResume && onResume) { onResume(); reportResume = false; }
        feed(media, state, part.answer, 'second-answer');
        const flushed = write(bytes, from);
        settleHit();
        // This keeps no media. Before anything is waited for, and before the
        // watcher sees these bytes.
        passedBy(media, from, bytes, state.native);
        if (!flushed) await drain(from);
        sent(from, next, true);
        observe(from, bytes);
        if (next > range.end) { letGo(media, state.request); break; }
        waiting = enter(meters(media, state, next), 'wait', state);
      }
      if (retrying && !writer.accepted && next <= range.end) throw new Error('Incomplete resume validation');
      if (next === part.last + 1) { attempts = 0; continue; }
    } catch (error) {
      if (state.closed) return;
      brokeOff();
      if (error === CORRUPT_RESUME || error.permanent || retrying && !writer.accepted) throw error;
    } finally {
      leave(responding, 'response', state);
      leave(waiting, 'wait', state);
      if (state.request) state.request.destroy();
    }
    if (next > range.end) break;
    brokeOff();                         // also when the origin just ended early
    const now = Date.now();
    if (next > before && now - lastReset > 20000) { attempts = 0; lastReset = now; }
    if (++attempts > 3) throw new Error('Upstream media transfer interrupted');
    if (attempts > 1) {
      // A retry pause is time spent waiting for origin data too.
      const pausing = enter(meters(media, state, next), 'wait', state);
      await new Promise(resolve => setTimeout(resolve, 500 * attempts));
      leave(pausing, 'wait', state);
    }
  }
  if (!state.closed) finish(undefined, held, next, true);
}

// The caption times of a Matroska file, from the header and index this relay
// already holds for playback. Nothing is requested from the origin, not even
// when they are missing: the app then says so.
async function subtitleTimes(media, stopped) {
  const header = media.index && media.index.bytes;
  const info = header && mkvInfo(header, media.total);
  if (!info) return {status: 'missing'};
  const held = info.cuesOffset < media.index.next ? {start:0, next:media.index.next, bytes:header, done:true} : media.tail;
  if (!held) return {status: 'missing'};
  const cues = held.bytes.subarray(Math.max(0, info.cuesOffset - held.start), held.next - held.start);
  // The element's own size tells whether all of it has arrived.
  const result = held.next - info.cuesOffset < 12 ? {status: 'invalid'} : await mkvSubtitleTimes(header, cues, info, media.total, stopped);
  if (result.status !== 'invalid') return result;
  return {status: held.done ? 'missing' : 'pending'};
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
    interrupted(media);                 // this copy is not what it says it is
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
  state.failed = true;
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
      const size = Math.min(PREFIX, media.total);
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
        // Where its parts lie, as far as this shows. No media.
        media.roots = openingWalk(media.total, prefix);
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
  // An MP4 without its index at hand. Only for these is any of it looked at.
  media.regular = type === 'video/mp4' && !media.index;
  media.tagKind = tagKind(media.response.headers.etag);
  if (media.index) media.index.answer = media.index.hit || media.index.partialHit ? null : media.answer;
  media.sole = {lost:openSole(media, type), through:0};
  if (media.initial) guardAnswer(media, media.initial.request);
  media.onHit = probe.onHit;
  media.resumeAt = type === 'video/mp4' && Number.isFinite(probe.warmSeconds) && probe.warmSeconds > 30 ? probe.warmSeconds : 0;
  media.onInvalidResume = probe.onInvalidResume;
  media.onStartup = probe.onStartup;
  media.onDelivery = probe.onDelivery;
  media.reported = {};
  // Tests shorten the refill window; the service never sets it.
  media.refillWindow = probe.refillWindowMs > 0 ? probe.refillWindowMs : REFILL_WINDOW;
  if (type === 'video/mp4' && media.index) {
    media.indexDelivery = meter({reads:0, browserReads:0, open:0, fullHit:0, firstAt:null, lastEnd:null,
      cacheBytes:0, upstreamBytes:0, gapMs:0, maxGapMs:0, spans:[], over:false});
  }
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
  // The current pass over the index, shared by requests that overlap. It
  // ends with the last of them, and a later request starts a new one.
  let times = null;
  function sendTimes(res) {
    const state = {closed:false};
    let job = times;
    function end() { if (times === job) times = null; }
    if (!job) {
      job = times = {readers:0};
      job.result = type === 'video/x-matroska' ? subtitleTimes(media, () => probe.closed || !job.readers) : Promise.resolve({status:'missing'});
    }
    job.readers++;
    clients.set(res, state);
    res.on('close', () => {
      state.closed = true;
      clients.delete(res);
      if (!--job.readers) end();
    });
    job.result.catch(() => ({status:'missing'})).then(result => {
      end();
      if (state.closed) return;
      const body = Buffer.from(JSON.stringify(result));
      res.writeHead(200, {'Access-Control-Allow-Origin':'null', 'Content-Type':'application/json',
        'Content-Length':body.length, 'Cache-Control':'no-store'});
      res.end(body);
    });
  }
  const server = http.createServer((req, res) => {
    // Never falls through to the media: no range and no origin request.
    if (req.url === route + '/subtitle-times' && req.method === 'GET') { sendTimes(res); return; }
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
    beginDelivery(media, state, range);
    // A response cut off by the TV can still emit finish, with its socket
    // errored (Node 18 and later): those final bytes were not delivered.
    // Older sockets have no errored: finish then counts only while the
    // socket stays writable or was ended normally (Connection: close). A
    // destroyed one, or one without writableEnded (before Node 12.9), does
    // not count, so a close there is undercounted, never overcounted.
    let settled = false;
    const socket = req.socket;
    // The last bytes of a response have no callback of their own. An error of
    // the connection is known before the response closes.
    function broken() { if (state.fed) endSole(media, 'aborted'); }
    socket.on('error', broken);
    function settle(finished) {
      if (settled) return;
      settled = true;
      socket.removeListener('error', broken);
      // Cut short, nobody knows what of it the player got.
      const final = state.final;
      state.final = null;
      if (final) { if (finished) arrived(media, final); else unstage(final); }
      if (!finished && state.fed) endSole(media, 'aborted');
      settleDelivery(media, state, finished);
    }
    res.on('finish', () => settle(socket.errored === undefined ?
      socket.writable === true || socket.writableEnded === true : !socket.errored));
    res.on('close', () => {
      state.closed = true;
      letGo(media, state.request);
      if (state.request) state.request.destroy();
      clients.delete(res);
      settle(false);
    });
    const index = media.index;
    if (index && !media.filling && range.start <= index.next && index.next < index.bytes.length &&
        range.end + 1 >= index.bytes.length) media.filling = state;
    sendRange(res, origin, range, media, state, onResume).then(() => {
      if (index && range.end + 1 === index.bytes.length) prime();
    }).catch(() => {
      state.failed = true;
      broken();                         // before the response closes
      res.destroy();
    }).finally(() => {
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
    // Only frame-session.js calls this in the service, for a viewer who opted
    // in; tests and tools do too. create receives what this relay holds and
    // returns {observe, stop}, and reset if it cares about interruptions. It
    // has to call detach once it ends by itself, so that another can follow.
    // One at a time: null when one is installed, or when this one was refused.
    // single: all bytes here are one named copy of one resource (oneCopy).
    // sole(): if not, whether all that playback ever got is of one answer
    // (oneAnswer). Whoever asks and hears yes lives on that: it is told by
    // reset, before a byte of another is written, and that is its end. It sees
    // bytes only once the connection took them, and through() is how far
    // playback has the file from its first byte on.
    watch(create) {
      if (probe.closed || media.watcher) return null;
      const index = media.index, mp4 = type === 'video/mp4', whole = index && (!mp4 || index.next === index.bytes.length);
      const single = oneCopy(media), watcher = media.watcher = {capture:null, over:false, sole:false, staged:new Map()};
      let capture = null, sound = false;
      try {
        capture = create({container:mp4 ? 'mp4' : 'mkv', header:whole ? index.bytes : null, total:media.total, single, sole:() => { watcher.sole = !single && oneAnswer(media); return watcher.sole; }, through:() => media.sole.through,
          mediaData:mp4 && whole ? index.mediaData : null, held:() => heldPieces(media, mp4, watcher.sole), index:() => heldIndex(media, mp4), detach:() => unwatch(media, watcher),
          late:() => media.regular ? lateIndex(media) : null});
        // Looking at what it returned may throw as well.
        sound = !!capture && typeof capture.observe === 'function' && !watcher.over;
      } catch (_) { /* refused below */ }
      if (sound) {
        watcher.capture = capture;
        return capture;
      }
      unwatch(media, watcher);
      try { if (capture) capture.stop(); } catch (_) { /* it was never installed */ }
      return null;
    },
    // Why there can be pictures or not (proofOf). For diagnosis only.
    proof:() => proofOf(media),
    // No one may use the index that was put together for a watcher any more.
    forgetIndex() { forgetLate(media); },
    close() {
      probe.closed = true;
      if (media.watcher) unwatch(media, media.watcher);
      forgetLate(media);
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
