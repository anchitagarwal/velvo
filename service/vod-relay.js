/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const http = require('http');
const {randomBytes} = require('crypto');
const {once} = require('events');
const {createTransport} = require('./upstream-transport');
const {startupIndex, boxWalk, openingWalk, passedUnseen} = require('./mp4-startup');
const {resumeOffset, resumeKeyframe} = require('./mp4-resume');
const {mkvInfo, mkvOffset, mkvSubtitleTimes} = require('./mkv-resume');

const LOOPBACK = '127.0.0.1';
const REDIRECTS = [301, 302, 303, 307, 308];
const RETRYABLE = [408, 429, 500, 502, 503, 504, 509];
const EXPIRED_REDIRECT = [401, 403, 404, 410];
const PREFIX = 65536;                 // bytes read afresh at every fast opening
const INDEX_BRIDGE_IDLE = 2000;       // longest a parked index response waits for the next read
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

function requestRange(url, range, state, transport) {
  return transport.request(url, range, state);
}

function finishEmpty(response) {
  return new Promise(resolve => {
    let settled = false;
    function done() {
      if (settled) return;
      settled = true;
      response.removeListener('end', done);
      response.removeListener('close', done);
      response.removeListener('error', done);
      resolve();
    }
    response.once('end', done);
    response.once('close', done);
    response.once('error', done);
    response.resume();
  });
}

async function upstream(origin, start, end, state, expectedTotal, etag, modified, transport) {
  const range = 'bytes=' + start + '-' + (end === null ? '' : end);
  let url = origin;
  for (let redirects = 0; redirects <= 5; redirects++) {
    // A read whose turn at the origin was taken back opens nothing more.
    if (state.cut) throw new Error('Transfer handed over');
    const response = await requestRange(url, range, state, transport);
    const status = response.statusCode;
    if (REDIRECTS.includes(status) && response.headers.location) {
      const location = response.headers.location;
      let nextUrl;
      try { nextUrl = mediaUrl(location, url); } catch (err) { response.destroy(); throw err; }
      if (nextUrl.origin === url.origin && response.headers['content-length'] === '0') {
        await finishEmpty(response);
      } else {
        response.destroy();
      }
      url = nextUrl;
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
      return await upstream(media.location, start, end, state, media.total, etag, media.modified, media.transport);
    } catch (error) {
      if (state.closed || state.cut) throw error;
      media.freshUntil = 0;
    }
  }
  if (attempt) attempt();
  return upstream(origin, start, end, state, media.total, etag, media.modified, media.transport);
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

// Also over once the read is (whenGone): a pipelined response may never
// close by itself (whenOver).
function waitForDrain(response, state) {
  return new Promise(resolve => {
    let stop = null;
    function finish() {
      response.removeListener('drain', finish);
      response.removeListener('close', finish);
      if (stop) stop();
      resolve();
    }
    if (state.closed) { resolve(); return; }
    response.once('drain', finish);
    response.once('close', finish);
    stop = whenGone(state, finish);
  });
}

// Calls gone once: when the response closes or, before it finished, when its
// connection to the player closes. Node 12 never closes a pipelined response
// that did not have its turn on that connection yet. Nothing of it stays on a
// connection kept alive once it finished.
function whenOver(req, res, gone) {
  const socket = req.socket;
  let over = false;
  function once() {
    if (over) return;
    over = true;
    socket.removeListener('close', once);
    res.removeListener('finish', finished);
    gone();
  }
  // Its close follows by itself.
  function finished() { socket.removeListener('close', once); }
  res.on('close', once);
  res.once('finish', finished);
  socket.on('close', once);
}

// Calls wake once the read is over for its player (state.wake), unless the
// function returned is called first.
function whenGone(state, wake) {
  (state.wake || (state.wake = new Set())).add(wake);
  return () => { if (state.wake) state.wake.delete(wake); };
}

// ---- Watching what native playback receives (see speech-capture.js and
// frame-capture.js)
// A watcher sees bytes after playback got them. Whatever it does or throws,
// delivery and teardown go on as without it, so its first failure ends it.

// Ends one watcher and lets another be installed. A watcher that ended
// before never takes a newer one with it.
function unwatch(media, watcher) {
  if (media.watcher === watcher) media.watcher = null;
  if (media.pendingReset === watcher) media.pendingReset = null;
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
    if (media.done || response.complete) return;
    endSole(media, 'interrupted');
    if (media.frontIndex) stopWidening(media, media);  // a long answer broke (see the index bridge)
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
  const now = Date.now();
  if (!media.preparedEnd) media.preparedEnd = {offset, at:now};
  return now;
}

// The first contiguous native demand after the prepared range, either the
// same response continuing past its end (crossed) or a new request there.
// startMs, responseMs and firstByteMs run from this demand: the first new
// origin request, the first accepted origin response headers (after any
// failed attempts and retry pauses) and the first delivered byte.
function startRefill(media, state, crossed, now = Date.now()) {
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

// ---- The index bridge
// A native player may read an MP4 index in several short ranges, one after
// the other. Each would open an origin request of its own and wait for its
// headers. Instead, when a native read ends inside the index and the origin
// response it read from goes on, that response is parked: paused, so nothing
// more is pulled from it, and kept only for the next native read that begins
// exactly where this one ended, once this one has finished (takeBridge). Where
// the opening names its copy with a strong ETag, and no answer of another
// address or tag came since, a native read alone that has to ask the origin
// for index bytes asks for the rest of the index (widened), so that the next
// one can take that on as well. Without that tag nothing says that a second
// answer is of the opening's copy, so a read asks for exactly its own range,
// as before the bridge. Either way each byte comes once, through one
// connection, and is validated as ever.
//
// A read that goes on with an answer keeps the whole chunk in the index, also
// what lies past its own range, only where that answer is of the opening's
// named copy (namedCopy), and in the first read of the opening, as before the
// bridge. Of any other, the rest of a chunk that ends inside the index stays
// with its response (spare): the next read that takes the bridge gets it
// first, and it goes when the bridge does. So no byte that an answer without
// such a name sent ahead of demand can meet one of another answer in what a
// later read gets, after a break, the idle limit, a read elsewhere or a relay
// opened again.
//
// A parked bridge is given up at the end of the index, and on anything else:
// a read elsewhere, an app read, reads that overlap, an error, the idle limit,
// another index in mp4-startup.js, the prepared range and close. The read that
// goes on with a bridge, or asked for the rest of the index, is a bridge read
// (media.activeBridge) only until the index is whole: from there it is an
// ordinary read of the media. Another read that needs bytes the bridge read
// would bring, from the origin or by waiting for it to fill the index, ends
// that bridge read's connection (retireBridge). A read met from memory never
// does. The retired read then takes turns at the origin (see below).
//
// Widening is given up for good (media.noWiden) once a widened request is
// refused, or once a widened answer or the opening's breaks: before its body,
// part way, cut short, with bytes it should not have, parked or taken on. The
// read then asks for exactly what it still misses, as without a bridge, and a
// break also forgets the remembered redirect, so the next request, whichever
// read makes it, goes to the origin for a fresh one.
function noop() {}

// Whether part is of the opening's copy by its strong tag, and from the
// address that gave that tag (ONE_COPY says no more).
function namedCopy(media, part) {
  return ONE_COPY.test(media.etag || '') && part.etag === media.etag && part.location.href === media.location.href;
}

// The answer the opening or a widened request gave broke off (stopWidening).
function longAnswer(media, part) {
  return !!part && (part === media || !!part.widened);
}
function stopWidening(media, part) {
  if (!longAnswer(media, part)) return;
  media.noWiden = true;
  media.freshUntil = 0;
}

function bridgeBroken(response) {
  return !response || response.aborted || response.destroyed || response.readableEnded === true;
}

// Whether a response has given all of itself and ended: its socket then went
// back to the relay's transport, which may reuse it for the next request
// already. Node 12 destroys the socket of a response that is destroyed even
// after its end, so such a response is never touched again.
function spent(response) {
  return !!response && response.complete === true && (response.readableEnded === true ||
    !!(response._readableState && response._readableState.endEmitted));
}

// Destroys an origin request and its response. Returns a short local-only
// promise for its socket to close (50 ms at most), so that a request that
// follows does not connect before this one has let go, and never waits for
// the origin. null when there is nothing to wait for. The request is the
// transport's handle: destroying it frees the relay's one connection once the
// socket is closed. One that ended whole needs nothing: its socket stays for
// the next request.
function destroyStream(request, response, media, intentional) {
  if (intentional) letGo(media, request);
  if (spent(response)) { if (request) request.destroy(); return null; }
  const sock = (request && request.socket) || (response && response.socket) || null;
  const alive = !!sock && !sock.destroyed;
  if (response && !response.listenerCount('error')) response.on('error', noop);
  if (request) request.destroy();
  if (response && !response.destroyed) response.destroy();
  if (!alive) return null;
  return new Promise(resolve => {
    let done = false;
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.removeListener('close', finish);
      resolve();
    }
    const timer = setTimeout(finish, 50);
    if (timer.unref) timer.unref();
    sock.once('close', finish);
  });
}

function joined(a, b) { return a && b ? Promise.all([a, b]) : a || b; }

// The next request of this read waits for these sockets to close first.
function addCloseWait(state, wait) { state.waitClose = joined(state.waitClose, wait); }

function unlistenBridge(bridge) {
  const onBroken = bridge.onBroken;
  if (!onBroken) return;
  bridge.onBroken = null;
  for (const name of ['aborted', 'error', 'close', 'end']) bridge.part.response.removeListener(name, onBroken);
  bridge.request.removeListener('error', onBroken);
}

function releaseBridge(bridge, media, intentional) {
  clearTimeout(bridge.timer);
  unlistenBridge(bridge);
  return closing(media, destroyStream(bridge.request, bridge.part.response, media, intentional));
}

// The next origin request waits for a bridge's socket to close, also when the
// read that gave it up never asks itself, as one met from memory.
function closing(media, wait) {
  if (!wait) return null;
  const all = media.bridgeClosing = joined(media.bridgeClosing, wait);
  all.then(() => { if (media.bridgeClosing === all) media.bridgeClosing = null; });
  return wait;
}

// Gives up the parked bridge. Not intentional: the origin broke it off. A
// watcher that lives on one answer heard of that at once (guardAnswer). Any
// other one that was there when it was parked is told at the next native read
// (see the request handler), as if the break had come under that read.
function discardBridge(media, intentional = true) {
  const bridge = media.indexBridge;
  if (!bridge) return null;
  media.indexBridge = null;
  const watcher = bridge.watcher;
  if (!intentional) stopWidening(media, bridge.part);
  if (!intentional && watcher && media.watcher === watcher && !watcher.sole && !watcher.over) media.pendingReset = watcher;
  return releaseBridge(bridge, media, intentional);
}

// Gives up the bridge this read took on and has not used up.
function dropBridge(media, state, intentional) {
  const bridge = state.bridge;
  if (!bridge) return null;
  state.bridge = null;
  if (media.activeBridge === state) media.activeBridge = null;
  const kept = intentional === undefined ? !bridgeBroken(bridge.part.response) : intentional;
  if (!kept) stopWidening(media, bridge.part);
  return releaseBridge(bridge, media, kept);
}

// Whether this read may leave its origin response to the next one, or ask
// for more than its range for that: native, plain bytes, alone, the newest,
// never retired and no turns being taken (see below), with this relay's own
// index. Both uses below hold it to reads of the index.
function bridging(media, state, writer, res) {
  const index = media.index;
  return media.frontIndex && !media.closed && !state.closed && !state.yielding && !media.retired.size && state.native &&
    writer === res && state.readGen === media.readGen && media.activeMedia.size === 1 && media.activeMedia.has(state) &&
    (!media.filling || media.filling === state) && index.owned();
}

// The read that begins at next asks for the rest of the index: only of a
// copy that a strong tag names, while nothing of another address or tag came.
function canWiden(media, state, range, next, writer, res) {
  return !media.noWiden && !media.mixed && ONE_COPY.test(media.etag || '') && bridging(media, state, writer, res) &&
    next === media.index.next && range.end + 1 < media.index.bytes.length;
}

// The read ends at nativeStart - 1, inside the index. Its bridge would give
// the bytes from offset on, a spare first if there is one, and its response
// has more after upstream, the first byte not read from it yet. All of that is
// still missing in the index, or lies past its end once it is whole.
function canPark(media, state, part, request, range, nativeStart, offset, upstream, writer, res) {
  return !!request && bridging(media, state, writer, res) && nativeStart === range.end + 1 &&
    nativeStart < media.index.bytes.length && nativeStart <= offset && offset === media.index.next &&
    upstream <= part.last && !bridgeBroken(part.response);
}

// spare: the rest of a chunk, from offset on, kept only with this response.
function parkBridge(media, state, part, request, iterator, nativeStart, offset, spare) {
  discardBridge(media, true);
  if (media.activeBridge === state) media.activeBridge = null;
  // Held by the relay, not by the read that parked it, which may now finish.
  if (request.transfer) request.transfer(null);
  const bridge = {part, request, iterator, spare, nativeStart, offset, watcher:media.watcher, timer:null, onBroken:null};
  const onBroken = bridge.onBroken = () => { if (media.indexBridge === bridge) discardBridge(media, false); };
  for (const name of ['aborted', 'error', 'close', 'end']) part.response.on(name, onBroken);
  request.on('error', onBroken);
  bridge.timer = setTimeout(() => { if (media.indexBridge === bridge) discardBridge(media, true); }, media.indexBridgeIdle);
  if (bridge.timer.unref) bridge.timer.unref();
  media.indexBridge = state.parked = bridge;
  state.request = state.response = null;
  if (bridgeBroken(part.response)) discardBridge(media, false);
}

// The read that parked the bridge is over. Only one that finished hands it on:
// nobody knows what of the other one the player got.
function settleParked(media, state, finished) {
  const bridge = state.parked;
  state.parked = null;
  if (bridge && !finished && media.indexBridge === bridge) discardBridge(media, true);
}

// A native read that begins where the parked bridge's read ended takes it on,
// while no other read is open, so that the one which parked it has finished
// (settleParked), and the index still misses exactly what the bridge brings
// next. Any other read gives it up, also one that comes before that finish.
function takeBridge(media, state, range) {
  const bridge = media.indexBridge, index = media.index;
  if (!bridge) return null;
  const broken = bridgeBroken(bridge.part.response);
  if (broken || !state.native || media.activeMedia.size || !index.owned() ||
      index.next !== bridge.offset || range.start !== bridge.nativeStart) {
    addCloseWait(state, discardBridge(media, !broken));
    return null;
  }
  media.indexBridge = null;
  clearTimeout(bridge.timer);
  unlistenBridge(bridge);
  if (bridge.request.transfer) bridge.request.transfer(state);
  return bridge;
}

// competitor needs what the bridge read would bring. That read gives up its
// connection, a widened request included, also before its headers, and never
// bridges again (cut). Returns what competitor waits for before it asks the
// origin itself.
function retireBridge(media, competitor) {
  const reader = media.activeBridge;
  return reader && reader !== competitor ? cut(media, reader, true) : null;
}

// ---- Taking turns at the origin
// While a retired read is not over (media.retired), turns are taken. A
// yielding read (media.lane), retired or one whose connection the relay took
// (below), asks the origin only when nothing else uses it: no other read holds
// a connection or is still closing one, and no prepared range is on its way.
// Anything else that needs the origin, a prepared range included, first ends
// the connection of a yielding read and waits for its socket to close. So a
// yielding read never shares the origin, and the other reads behave among
// themselves as before. A read that waited looks at memory again first, so
// that it never asks for what others read meanwhile.
//
// A yielding read that needs bytes of the index (a retired one, or one whose
// connection was taken while it filled the index) is not stranded by a player
// that keeps another read open without reading it: a holder, or the read it
// waits for to fill the index, that its player has blocked for LANE_BLOCKED
// while the yielding read waits with all it had written gives up its
// connection and yields in turn (handOver). It asks again where it stopped
// once it has its turn. Demand for media alone never does this: a read past
// the index keeps its connection however long its player leaves it unread,
// and a yielding read that needs only media waits for it to be over, so that
// playback that goes on is not cut for another read of the media. Nothing waits
// by a time limit into a second connection. When the last retired read is
// over, every read is ordinary again.
//
// Pipelined reads on one connection to the player are answered in order: a
// later one cannot be written before the earlier one is over. On the relay's
// one origin connection (upstream-transport) a later one that asked first
// would hold it while the earlier one waits for it, so it asks the origin
// only once those before it have finished, and so, from then on, does every
// one after it on that connection (queuedBehind). No read waits for one
// behind it to fill the index (behind).
const LANE_BLOCKED = 1000, LANE_TICK = 100;

function wakeLane(media) {
  media.laneWake.slice().forEach(wake => wake());
}

// A wake-up for whatever a turn depends on, or a tick for what is polled: a
// holder blocked for long enough, and memory that others filled.
function laneTick(media) {
  return new Promise(resolve => {
    const timer = setTimeout(wake, LANE_TICK);
    function wake() {
      clearTimeout(timer);
      const at = media.laneWake.indexOf(wake);
      if (at >= 0) media.laneWake.splice(at, 1);
      resolve();
    }
    media.laneWake.push(wake);
  });
}

// The read may hold an origin connection from now on.
function hold(media, state) {
  state.holding = true;
  state.releasing = null;
  state.turns++;
  media.holders.add(state);
}

// It holds none once wait (its sockets closing) is over, unless it took hold
// again before. releasing: that moment.
function release(media, state, wait) {
  if (!state.holding) return;
  state.holding = false;
  const turn = ++state.turns;
  const done = () => {
    if (state.turns !== turn) return;
    state.releasing = null;
    media.holders.delete(state);
    wakeLane(media);
  };
  if (wait) state.releasing = wait.then(done); else done();
}

// Ends reader's connection on purpose: no break, no retry. It yields from now
// on and is no longer the one to fill the index, so that no read waits for it.
// retired: it was the bridge read.
function cut(media, reader, retired) {
  reader.cut = true;
  if (!reader.closed) {
    reader.yielding = true;
    media.lane.add(reader);
    if (retired) { reader.retired = true; media.retired.add(reader); }
  }
  if (media.activeBridge === reader) media.activeBridge = null;
  if (media.filling === reader) media.filling = null;
  const request = reader.request, response = reader.response;
  reader.request = reader.response = null;
  const wait = joined(dropBridge(media, reader, true), destroyStream(request, response, media, true));
  release(media, reader, wait);
  return wait;
}

// The read is over. With the last retired one, turns end.
function leaveLane(media, state) {
  media.lane.delete(state);
  if (!media.retired.delete(state) || media.retired.size) return;
  media.lane.forEach(other => { other.yielding = false; });
  media.lane.clear();
}

// Something other than a yielding read is about to ask the origin. Returns
// what to wait for: the sockets of yielding reads closing.
function yieldLane(media, except) {
  let wait = null;
  media.holders.forEach(other => {
    if (other !== except && other.yielding) wait = joined(wait, other.holding ? cut(media, other, false) : other.releasing);
  });
  return wait;
}

// Whether state waits for reads before it on its own connection to the player
// that have not finished, until they are over, so that they ask in order.
function queuedBehind(media, state) {
  let earlier = false;
  media.activeMedia.forEach(other => {
    if (other.socket === state.socket && other.readGen < state.readGen) earlier = true;
  });
  if (earlier) state.queued = true;
  return earlier;
}
function behind(other, state) {
  return other.socket === state.socket && other.readGen > state.readGen;
}

// How long other has been waiting for its player in one go, as far as reads
// that wait for a turn have seen. Only they read the clock for it.
function blockedFor(other, now) {
  if (!other.draining) return 0;
  if (other.seenDrain !== other.draining) {
    other.seenDrain = other.draining;
    other.seenAt = now;
  }
  return now - other.seenAt;
}

// The read whose player holds other up: other, or the first read before it on
// its connection while it waits for those in order (queuedBehind).
function stalling(media, other) {
  if (!other.queued || other.holding || other.draining) return other;
  let first = other;
  media.activeMedia.forEach(x => { if (x.socket === other.socket && x.readGen < first.readGen) first = x; });
  return first;
}

// state, a yielding read that waits for bytes of the index, takes the origin
// from others, a holder or the read filling the index, once their players
// have blocked all of them for LANE_BLOCKED, and never while a prepared range
// is on its way or from a read on its own connection, which cannot go on
// before it anyway. Returns whether it did.
function handOver(media, state, others) {
  if (!others.length || media.ahead && !media.ahead.done) return false;
  const now = Date.now(), times = others.map(other => blockedFor(stalling(media, other), now));  // each seen, every time
  if (others.some((other, i) => other.socket === state.socket || times[i] < LANE_BLOCKED)) return false;
  others.forEach(other => addCloseWait(state, cut(media, other, false)));
  return true;
}

// Before state asks the origin for a new response at next. null: it may now,
// and holds the origin from here on. Otherwise a promise to wait for, after
// which it looks at memory again.
function gate(media, state, next) {
  addCloseWait(state, retireBridge(media, state));
  if (queuedBehind(media, state)) return laneTick(media);
  if (media.retired.size) {
    if (state.yielding) {
      const busy = [];
      media.holders.forEach(other => { if (other !== state) busy.push(other); });
      const prepared = !!media.ahead && !media.ahead.done;
      if (busy.length || prepared) {
        // Only for bytes of the index, and only from those that hold one.
        const index = media.index;
        if (index && next < index.bytes.length && busy.every(other => other.holding)) handOver(media, state, busy);
        return laneTick(media);
      }
    } else addCloseWait(state, yieldLane(media, state));
  }
  addCloseWait(state, state.releasing);
  state.cut = false;
  hold(media, state);
  return null;
}

function discardInitial(media) {
  if (!media.initial) return null;
  clearTimeout(media.initial.timer);
  const req = media.initial.request;
  media.initial = null;
  const closeWait = destroyStream(req, media.response, media, true);
  endSole(media, 'released');
  return closeWait;
}

function cancelAhead(media) {
  const ahead = media.ahead;
  if (!ahead) return;
  ahead.closed = true;
  if (ahead.request) ahead.request.destroy();
  media.ahead = null;
}

function cancelTail(media) {
  const tail = media.tail;
  if (!tail) return;
  tail.closed = true;
  if (tail.request) tail.request.destroy();
  if (!tail.done) media.tail = null;
}

// A prepared range (ahead or tail) that native playback is reading from has
// been adopted: it is playback now, not speculation, and the app's reads give
// it up only for playback that cannot (preparing). natives holds those native
// reads. One that closed counts no more, though it leaves only later, after a
// timer or a drain.
function adopted(prepared) {
  if (prepared && prepared.natives) {
    for (const reader of prepared.natives) if (!reader.closed) return true;
  }
  return false;
}

// A native response that adopted prepared bytes keeps the right of way over
// the app's reads to the origin until it is done: its continuation, a fallback
// after a stall, retries, capped answers, a refreshed signed link and resume
// validation all go before them. media.priority holds such responses; each
// is there once, until its sendRange settles or it closes, whichever is first.
function claimPriority(media, state) {
  if (state.priority || state.closed) return;
  state.priority = true;
  media.priority.add(state);
}

function releasePriority(media, state) {
  if (!state.priority) return;
  state.priority = false;
  media.priority.delete(state);
}

// Whether a read of the app comes before holder on holder's own connection to
// the player. Pipelined responses are written in order, so holder cannot go on
// before that read is over. An app read that waited for it would wait for
// itself, or for another app read that waits in turn: each app read waits only
// for playback that no app read stands before, which waits for no app read.
function behindApp(media, holder) {
  for (const other of media.activeMedia) {
    if (!other.native && other.socket === holder.socket && other.readGen < holder.readGen) return true;
  }
  return false;
}

// Whether an app read that would ask the origin now must wait first: while a
// native response that adopted prepared bytes is not done (claimPriority) and
// can go on (behindApp), so that it never holds the one connection that
// playback needs next, while adopted preparation is on its way (preparing),
// and for an MKV's tail at most 250 ms of its wait. Other app reads never hold
// it up. Unadopted preparation yields at once. It waits outside the origin
// queue and holds no turn (see taking turns), so that a native read never
// waits for it, and checks again each time: playback that adopted prepared
// bytes after it began to wait goes first all the same.
function appWaits(media, state) {
  if (state.native) return false;
  const now = Date.now();
  if (state.appSince === null) state.appSince = now;
  let playing = false;
  for (const holder of media.priority) {
    if (!behindApp(media, holder)) { playing = true; break; }
  }
  const pending = playing || preparing(media, now) || !!media.tail && !media.tail.done && now - state.appSince < 250;
  if (!pending) return false;
  if (media.ahead && !media.ahead.done && !adopted(media.ahead)) cancelAhead(media);
  return true;
}

// Whether adopted preparation is on its way, for appWaits. Its native readers
// that stand behind an app read on their own connection to the player write
// nothing before that read is over (inTurn), so they cannot see it stall, and
// that read waits for it: such preparation, once it has stalled for as long
// as playback would let it (until: 2.4 s before its first bytes, 1.2 s after
// new ones), is given up here, where playback goes on from its next byte.
function preparing(media, now) {
  let waits = false;
  for (const prepared of [media.ahead, media.tail]) {
    if (!prepared || prepared.done || !adopted(prepared)) continue;
    let seen = now < prepared.until;
    if (!seen) for (const reader of prepared.natives) if (!reader.closed && !behindApp(media, reader)) seen = true;
    if (seen) waits = true;
    else if (prepared === media.tail) cancelTail(media);
    else cancelAhead(media);
  }
  return waits;
}

// Prepare at most one small range on the TV while the viewer is browsing.
// The native decoder decides the actual seek position. A missed hint never
// changes the requested range or delays a request waiting for the prediction.
async function prepareAhead(origin, media, userAgent, resume) {
  const index = media.index;
  const start = resume ? Math.max(index.next, resume) : index.next;
  const length = Math.min(media.total - start, 4 * 1024 * 1024);
  if (length <= 0) return;
  // The opening's answer holds the one connection while it is kept.
  const released = discardInitial(media);
  const ahead = media.ahead = {start, next:start, userAgent, bytes:Buffer.alloc(length), until:Date.now() + 2400};
  try {
    // While turns are taken, a yielding read gives way to it first.
    const yielded = joined(joined(released, yieldLane(media, null)), media.bridgeClosing);
    if (yielded) await yielded;
    const part = sameResource(media, await startupRange(origin, start, start + length - 1, ahead, media, media.etag));
    ahead.answer = part.answer;
    ahead.etag = part.etag;
    ahead.modified = part.modified;
    for await (const chunk of part.response) {
      if (ahead.closed || ahead.next + chunk.length > part.last + 1) return;
      ahead.next += chunk.copy(ahead.bytes, ahead.next - start);
      ahead.until = Date.now() + 1200;
      // All of this answer: a missing last chunk is not waited for (sendMedia).
      if (ahead.next > part.last && !part.response.complete) break;
    }
  } finally {
    ahead.done = true;
    if (ahead.request) ahead.request.destroy();
    wakeLane(media);
  }
}

// Matroska often places Cues at the very end. Keep that small tail for
// native range requests as well as lookup of the previous video keyframe.
async function prepareMatroska(origin, media, userAgent, seconds) {
  const info = mkvInfo(media.index.bytes, media.total);
  if (!info || info.cuesOffset < media.index.next) return;
  discardInitial(media);
  const start = Math.max(media.index.next, info.cuesOffset - 65536);
  const end = Math.min(media.total - 1, info.cuesOffset + 2 * 1024 * 1024 - 1);
  const tail = media.tail = {start, next:start, userAgent, bytes:Buffer.alloc(end - start + 1), until:Date.now() + 2400};
  try {
    const part = sameResource(media, await startupRange(origin, start, end, tail, media, media.etag));
    tail.answer = part.answer;
    for await (const chunk of part.response) {
      if (tail.closed || tail.next + chunk.length > part.last + 1) return;
      tail.next += chunk.copy(tail.bytes, tail.next - start);
      tail.until = Date.now() + 1200;
      // All of this answer: a missing last chunk is not waited for (sendMedia).
      if (tail.next > part.last && !part.response.complete) break;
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
  // state.draining, which wait for the player this is if any, is for taking
  // turns (blockedFor), and reads no clock either.
  let held = null;
  function drain(from) {
    const draining = enter(meters(media, state, from), 'drain', state);
    state.draining = ++state.drains;
    return waitForDrain(res, state).then(() => {
      state.draining = 0;
      if (draining) leave(draining, 'drain', state);
    });
  }
  // Pipelined responses go out in order. One whose turn on its connection to
  // the player has not come yet writes nothing, not even from memory: Node
  // would hold its bytes and, with enough of them, stop reading from that
  // connection, so that the player leaving it would go unseen. What to wait
  // for, or null once it is this response's turn or it closed.
  function inTurn() {
    if (res.socket || state.closed) return null;
    return new Promise(resolve => {
      let stop = null;
      function done() {
        res.removeListener('socket', done);
        res.removeListener('close', done);
        if (stop) stop();
        resolve();
      }
      res.once('socket', done);
      res.once('close', done);
      stop = whenGone(state, done);
    });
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
  // Memory first: the index, then a prepared range. true once the response is
  // over. A read that waited for its turn at the origin (gate) comes back
  // here, as others may have read what it needs meanwhile.
  async function fromMemory() {
    while (index && next < index.bytes.length && !state.closed) {
      if (next >= index.next) {
        // A Play press during a browsing scan can reuse the same transfer.
        // If the owner fails or is canceled, continue at the first missing byte.
        // A yielding read is never the owner (cut), and none waits for one
        // behind it on its own connection, so no two wait for each other.
        const filler = media.filling;
        if (!filler || filler === state || filler.closed || behind(filler, state)) break;
        if (filler === media.activeBridge) {
          // It would fill the index from a bridge: that ends, and this read asks.
          addCloseWait(state, retireBridge(media, state));
          continue;
        }
        // A yielding read does not wait for a filler that its player stopped
        // reading: that one yields, and this read asks in turn (handOver).
        if (state.yielding && handOver(media, state, [filler])) continue;
        addCloseWait(state, dropBridge(media, state));
        const waiting = enter(meters(media, state, next), 'wait', state);
        await new Promise(resolve => setTimeout(resolve, 25));
        leave(waiting, 'wait', state);
        continue;
      }
      const turn = inTurn();
      if (turn) { await turn; continue; }
      const from = next, stop = Math.min(range.end + 1, index.next);
      const bytes = index.bytes.subarray(next, stop);
      feed(media, state, index.answer, 'index-filled');
      if (stop > range.end) {
        // Met from memory: a bridge taken on goes to the next read unused.
        const taken = state.bridge;
        if (taken && canPark(media, state, taken.part, taken.request, range, stop, taken.offset,
            taken.offset + (taken.spare ? taken.spare.length : 0), writer, res)) {
          state.bridge = null;
          parkBridge(media, state, taken.part, taken.request, taken.iterator, stop, taken.offset, taken.spare);
        } else dropBridge(media, state);
        try { finish(bytes, from, stop, false); } catch (error) { settleParked(media, state, false); throw error; }
        return true;
      }
      next = stop;
      if (!write(bytes, from)) await drain(from);
      sent(from, stop, false);
      observe(from, bytes);
    }
    if (state.closed) return true;
    const tail = media.tail;
    const ahead = retrying ? null : tail && next >= tail.start && next < tail.start + tail.bytes.length ? tail : media.ahead;
    if (ahead && next >= ahead.start && next < ahead.start + ahead.bytes.length) {
      addCloseWait(state, dropBridge(media, state));
      // Let a matching in-flight range feed the decoder directly. Give up if
      // it stalls, then use the normal origin retry path at the exact next byte.
      // Only native demand reports prepared use. Browser XHRs carry an Origin
      // header and may read these bytes without taking the native first hit.
      const prepared = ahead !== tail && state.native;
      let deadline = Date.now() + 2400;
      // This read leaves natives once it has given up the range or crossed its
      // end, or closed; the priority only once its whole response is done.
      if (state.native) {
        (ahead.natives || (ahead.natives = new Set())).add(state);
        claimPriority(media, state);
      }
      try {
      while (!state.closed && next < ahead.start + ahead.bytes.length) {
        // Out of turn it keeps the range and writes nothing: an app read
        // before it on its connection judges a stall for it (preparing).
        // Bytes that came before the range was given up are still used.
        const turn = inTurn();
        if (turn) {
          await turn;
          deadline = Math.max(deadline, Date.now() + 1200);
          continue;
        }
        if (next >= ahead.next) {
          if (ahead.closed || ahead.done || Date.now() >= deadline) break;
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
          return true;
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
          const at = preparedEnded(media, next);
          // The same response demands the next byte at that very instant.
          if (!media.refill && next <= range.end) startRefill(media, state, true, at);
        }
      }
      // The app's own stall never gives up a range that playback adopted.
      if (!state.closed && !ahead.done && !ahead.closed && (state.native || !adopted(ahead))) {
        if (ahead === tail) cancelTail(media);
        else cancelAhead(media);
      }
      } finally {
        if (state.native) ahead.natives.delete(state);
      }
    }
    return state.closed;
  }
  if (await fromMemory()) return;
  while (next <= range.end && !state.closed) {
    const before = next;
    // The first demand for missing index bytes, just before their transfer
    // is reused or requested and before any of them can be appended.
    if (index && next < index.bytes.length && index.next < index.bytes.length) evidence(media, 'indexDemand');
    const taken = state.bridge;
    const bridge = taken && next === taken.offset && index.next === next && index.owned() &&
      !bridgeBroken(taken.part.response) ? taken : null;
    if (bridge) hold(media, state);
    else {
      addCloseWait(state, dropBridge(media, state));
      // Not yet (see taking turns), or its connection was taken, or an app
      // read gives way to playback (appWaits): then memory first, as ever.
      const turn = state.cut ? Promise.resolve() :
        appWaits(media, state) ? new Promise(resolve => setTimeout(resolve, 25)) : gate(media, state, next);
      if (turn) {
        state.cut = false;
        release(media, state, state.closing);
        const yielding = enter(meters(media, state, next), 'wait', state);
        await turn;
        leave(yielding, 'wait', state);
        if (state.closed || await fromMemory()) return;
        continue;
      }
    }
    // Waiting runs from here through the first chunk; responding only until
    // the headers of a new origin response are accepted. spare: the rest of a
    // chunk, given before the response goes on (see the index bridge). opening:
    // this read took the opening's answer on first.
    let waiting = null, responding = null, part = null, iter = null, spare = null, opening = false, parked = false, finishing = false, tailTimer = null;
    try {
      if (bridge) {
        // Going on with the response the read before left (takeBridge).
        state.bridge = null;
        state.request = bridge.request;
        part = bridge.part;
        iter = bridge.iterator;
        spare = bridge.spare;
      } else {
        // Resume interrupted transfers through the authorized origin.
        if (media.initial && next === media.initial.offset && !media.response.destroyed && !(retrying && !writer.accepted)) {
          clearTimeout(media.initial.timer);
          state.request = media.initial.request;
          if (state.request && state.request.transfer) state.request.transfer(state);
          media.initial = null;
          part = media;
          opening = true;
          if (!state.native) endSole(media, 'released');
        } else {
          addCloseWait(state, discardBridge(media, true));
          addCloseWait(state, media.bridgeClosing);
          if (!(retrying && !writer.accepted)) addCloseWait(state, discardInitial(media));
          if (state.waitClose) {
            const closing = state.waitClose;
            state.waitClose = null;
            await closing;
            if (state.closed) return;
            if (state.cut) continue;            // its turn was taken back meanwhile
          }
          if (!state.native) {
            // The last check and the request are one step: playback that
            // claimed the way meanwhile goes first, and this read gives its
            // turn back to wait for it (appWaits).
            if (appWaits(media, state)) { release(media, state, null); continue; }
            state.appSince = null;
            if (media.tail && !media.tail.done && !adopted(media.tail)) cancelTail(media);
          }
          // An app read never gets here while adopted preparation is on its
          // way: it waited above, outside the origin's queue, or gave it up
          // (preparing). A native read that does not fit takes the prepared
          // range at once, an MKV's tail after 250 ms.
          if (media.ahead && !media.ahead.done && (state.native || !adopted(media.ahead))) cancelAhead(media);
          if (media.tail && !media.tail.done) {
            tailTimer = setTimeout(() => {
              tailTimer = null;
              if (media.tail && !media.tail.done && (state.native || !adopted(media.tail))) cancelTail(media);
            }, 250);
            if (tailTimer.unref) tailTimer.unref();
          }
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
            part = await upstream(origin, next, range.end, state, media.total, etag, state.resumeModified || media.modified, media.transport);
          } else {
            if (attempts) media.freshUntil = 0;
            if (canWiden(media, state, range, next, writer, res)) {
              // Alone at the first missing byte of the index: ask for all of
              // the rest of it, so that the next short read can go on with it.
              media.activeBridge = state;
              const fresh = media.freshUntil > Date.now();
              if (attempt) attempt();
              try {
                part = await upstream(fresh ? media.location : origin, next, index.bytes.length - 1, state, media.total, etag, media.modified, media.transport);
                part.widened = true;
              } catch (error) {
                if (state.closed || state.cut) throw error;
                // Refused, for whatever reason. Never ask for more again,
                // forget a redirect that refused it, and ask the origin for
                // exactly this range, validated the same way, as this read
                // would have without a bridge.
                if (media.activeBridge === state) media.activeBridge = null;
                media.noWiden = true;
                media.freshUntil = 0;
                part = await startupRange(origin, next, range.end, state, media, etag, attempt);
              }
            } else {
              part = await startupRange(origin, next, range.end, state, media, etag, attempt);
            }
          }
          if (tailTimer) { clearTimeout(tailTimer); tailTimer = null; }
          if (state.cut) { part.response.destroy(); continue; }
          sameResource(media, part);
          responding = leave(responding, 'response', state);
          if (refill && !refill.reported && refill.responseMs === null) refill.responseMs = Date.now() - refill.demandAt;
        }
      }
      state.response = part.response;
      etag = etag || part.etag;
      if (writer !== res && !writer.accepted && !retrying) {
        state.resumeEtag = state.resumeEtag || etag;
        state.resumeModified = state.resumeModified || media.modified || part.modified;
      }
      let reportResume = attempts > 0;
      // Whether what lies past this read's range may go into the index.
      const keep = opening || namedCopy(media, part);
      if (!iter) iter = part.response[Symbol.asyncIterator]();
      if (!waiting) waiting = enter(meters(media, state, next), 'wait', state);
      for (;;) {
        const step = spare ? {done:false, value:spare} : await iter.next();
        spare = null;
        waiting = leave(waiting, 'wait', state);
        if (state.closed) return;
        if (step.done || state.cut) break;
        const chunk = step.value;
        const remaining = part.last - next + 1;
        if (chunk.length > remaining) throw new Error('Upstream exceeded its byte range');
        // A native range can end before the open-ended initial response.
        const bytes = chunk.subarray(0, range.end - next + 1);
        const upstreamOffset = next + chunk.length;
        if (index && index.next < index.bytes.length) {
          // Keep the whole validated chunk, not only this demand, so the next
          // native range does not download already received index bytes again:
          // in the first read of the opening and for a named copy. Of any other
          // answer the rest of a chunk that ends inside the index stays with
          // its response, and goes with it (see the index bridge).
          if (!keep && bytes.length < chunk.length && next + bytes.length < index.bytes.length) spare = chunk.subarray(bytes.length);
          const before = index.next;
          index.append(next, spare ? bytes : chunk);
          // What a kept chunk brings past the end of the index stays with its
          // response too, where this read ends inside the index: whether the
          // index is whole after the first chunks of an answer depends only on
          // how the runtime cut them (Node 12 joins all it holds).
          if (keep && next + bytes.length < index.bytes.length && next + chunk.length > index.bytes.length &&
              index.next === index.bytes.length) spare = chunk.subarray(index.bytes.length - next);
          if (index.next > before) {
            if (part.answer !== index.answer) {
              index.answer = null;           // of more than one, for good
              endSole(media, 'index-filled');
            }
            evidence(media, 'indexFillStart');
            if (index.next === index.bytes.length) evidence(media, 'indexFilled');
          }
          // The bridge ends with the index: from here this is a read of the
          // media like any other, which no other read ends.
          if (index.next === index.bytes.length && media.activeBridge === state) media.activeBridge = null;
          // A native cold load will request its own exact seek range as soon
          // as it decodes the index. Do not race it with another connection:
          // this one goes first.
          if (index.next === index.bytes.length && range.end + 1 === index.next && media.resumeEarly) {
            // An answer that has all of itself ends by itself and leaves its
            // socket for that range. Any other is let go first.
            if (!part.response.complete) {
              const request = state.request;
              state.request = state.response = null;
              destroyStream(request, part.response, media, true);
            }
            media.resumeEarly();
          }
        }
        const from = next;
        next += bytes.length;
        if (reportResume && onResume) { onResume(); reportResume = false; }
        feed(media, state, part.answer, 'second-answer');
        const offset = spare ? upstreamOffset - spare.length : upstreamOffset;
        if (next > range.end && canPark(media, state, part, state.request, range, next, offset, upstreamOffset, writer, res)) {
          parkBridge(media, state, part, state.request, iter, next, offset, spare);
          parked = true;
          passedBy(media, from, bytes, state.native);
          finishing = true;
          finish(bytes, from, next, true);
          settleHit();
          return;
        }
        const flushed = write(bytes, from);
        settleHit();
        // This keeps no media. Before anything is waited for, and before the
        // watcher sees these bytes.
        passedBy(media, from, bytes, state.native);
        if (!flushed) await drain(from);
        sent(from, next, true);
        observe(from, bytes);
        // Every byte of this answer is here. A chunked one whose last chunk has
        // not come is let go now, not waited for (it may never come and would
        // hold the one origin connection): its socket is not reused. One whose
        // framing is complete ends by itself, and its socket is.
        if (next > part.last && !part.response.complete) { letGo(media, state.request); break; }
        if (next > range.end) {
          if (range.end < part.last || !state.request) {
            letGo(media, state.request);
            // An answer that has all of itself already, as a widened one whose
            // last chunk filled the index, is read to its end here, which is
            // local, and leaves its socket for the next request.
            if (part.response.complete && state.request) {
              try { while (!state.closed && !(await iter.next()).done); } catch (_) {}
            }
            break;
          }
          continue;
        }
        if (state.cut) break;
        waiting = enter(meters(media, state, next), 'wait', state);
      }
      if (retrying && !writer.accepted && next <= range.end) throw new Error('Incomplete resume validation');
      if (next === part.last + 1) { attempts = 0; continue; }
    } catch (error) {
      if (finishing) { settleParked(media, state, false); throw error; }
      if (state.closed) return;
      if (state.cut) continue;               // given up on purpose: no retry
      stopWidening(media, part);
      brokeOff();
      if (error === CORRUPT_RESUME || error.permanent || retrying && !writer.accepted) throw error;
    } finally {
      if (tailTimer) clearTimeout(tailTimer);
      leave(responding, 'response', state);
      leave(waiting, 'wait', state);
      if (media.activeBridge === state) media.activeBridge = null;
      const request = state.request;
      state.request = state.response = null;
      state.closing = destroyStream(request, parked || !part ? null : part.response, media, false);
    }
    if (next > range.end) break;
    if (state.cut) continue;
    // Also when the origin just ended early. A long answer that broke is not
    // asked for again: the rest of this range is, exactly (see the bridge).
    stopWidening(media, part);
    brokeOff();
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
    discardBridge(media, true);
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
  const transport = createTransport({
    keepAlive: probe.keepAlive,
    activeTimeoutMs: probe.activeTimeoutMs,
    idleTimeoutMs: probe.idleTimeoutMs,
    ca: probe.ca
  });
  let media;
  try {
    media = await upstream(origin, 0, fast ? null : 0, probe, null, null, null, transport);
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
          const initialRequest = probe.request;
          if (initialRequest && initialRequest.transfer) initialRequest.transfer(null);
          media.initial = {offset:size, request:initialRequest,
            timer:setTimeout(() => discardInitial(media), 8000)};
          probe.request = null;
        }
      }
    } finally {
      if (!media.initial) media.response.destroy();
    }
  } catch (error) {
    transport.close();
    throw error;
  }
  media.transport = transport;
  // An MP4 without its index at hand. Only for these is any of it looked at.
  media.regular = type === 'video/mp4' && !media.index;
  media.frontIndex = type === 'video/mp4' && !!media.index;
  media.closed = false;
  media.readGen = 0;
  media.activeMedia = new Set();
  media.priority = new Set();
  media.indexBridge = null;
  media.bridgeClosing = null;
  media.activeBridge = null;
  media.noWiden = false;
  media.pendingReset = null;
  // Taking turns at the origin (see there).
  media.holders = new Set();
  media.lane = new Set();
  media.retired = new Set();
  media.laneWake = [];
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
  // Tests shorten the refill window and the bridge's idle limit; the service never sets them.
  media.refillWindow = probe.refillWindowMs > 0 ? probe.refillWindowMs : REFILL_WINDOW;
  media.indexBridgeIdle = probe.indexBridgeIdleMs > 0 ? probe.indexBridgeIdleMs : INDEX_BRIDGE_IDLE;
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
    discardBridge(media, true);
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
  function sendTimes(req, res) {
    const state = {closed:false};
    let job = times;
    function end() { if (times === job) times = null; }
    if (!job) {
      job = times = {readers:0};
      job.result = type === 'video/x-matroska' ? subtitleTimes(media, () => probe.closed || !job.readers) : Promise.resolve({status:'missing'});
    }
    job.readers++;
    clients.set(res, state);
    whenOver(req, res, () => {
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
    if (req.url === route + '/subtitle-times' && req.method === 'GET') { sendTimes(req, res); return; }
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
    // request and response: of the origin, while this read uses them. The
    // index bridge and taking turns (see there) add the rest. socket: the
    // connection to the player, which answers pipelined reads in order.
    const state = {closed: false, userAgent, native:req.headers.origin === undefined, readGen:++media.readGen,
      socket:req.socket, request:null, response:null, bridge:null, parked:null, retired:false, yielding:false, queued:false,
      cut:false, holding:false, releasing:null, turns:0, drains:0, draining:0, seenDrain:0, seenAt:0, waitClose:null, closing:null,
      priority:false, appSince:null, wake:null};
    // Over once this read holds no origin connection any more and will not
    // open one, after wait (its sockets closing).
    let over = false;
    const end = wait => {
      release(media, state, wait);
      const done = () => {
        if (over) return;
        over = true;
        leaveLane(media, state);
        wakeLane(media);
      };
      if (wait) wait.then(done); else done();
    };
    state.bridge = takeBridge(media, state, range);
    // A chunk may already have filled the index before this handoff.
    // The rest is media, so another read must not retire this response.
    if (state.bridge && media.index.next < media.index.bytes.length) media.activeBridge = state;
    if (state.native && media.pendingReset) {
      const affected = media.pendingReset;
      media.pendingReset = null;
      if (media.watcher === affected && !affected.sole && !affected.over) interrupted(media);
    }
    media.activeMedia.add(state);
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
      media.activeMedia.delete(state);
      wakeLane(media);                  // a read behind it on its connection may ask now
      settleParked(media, state, finished);
      // Cut short, nobody knows what of it the player got.
      const final = state.final;
      state.final = null;
      if (final) { if (finished) arrived(media, final); else unstage(final); }
      if (!finished && state.fed) endSole(media, 'aborted');
      settleDelivery(media, state, finished);
    }
    res.on('finish', () => settle(socket.errored === undefined ?
      socket.writable === true || socket.writableEnded === true : !socket.errored));
    whenOver(req, res, () => {
      state.closed = true;
      releasePriority(media, state);
      if (media.activeBridge === state) media.activeBridge = null;
      const request = state.request, response = state.response;
      state.request = state.response = null;
      const closing = joined(dropBridge(media, state, true), destroyStream(request, response, media, true));
      clients.delete(res);
      settle(false);
      end(closing);
      // What waits for the response, which may never close by itself.
      const wake = state.wake;
      state.wake = null;
      if (wake) wake.forEach(fn => fn());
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
      if (media.activeBridge === state) media.activeBridge = null;
      if (media.filling === state) media.filling = null;
      releasePriority(media, state);
      end(joined(dropBridge(media, state), state.closing));
    });
  });
  // A short lifetime for unused keep-alive sockets makes closing a film cheap.
  server.keepAliveTimeout = 1000;
  server.listen(0, LOOPBACK);
  try { await once(server, 'listening'); } catch (error) { discardInitial(media); transport.close(); throw error; }
  if (probe.closed) { discardInitial(media); transport.close(); server.close(); throw new Error('Relay closed during setup'); }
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
      media.closed = true;
      media.pendingReset = null;
      media.activeBridge = null;
      media.retired.clear();
      media.lane.clear();
      if (media.watcher) unwatch(media, media.watcher);
      forgetLate(media);
      discardInitial(media);
      discardBridge(media, true);
      cancelAhead(media);
      cancelTail(media);
      clients.forEach((state, res) => {
        state.closed = true;
        dropBridge(media, state, true);
        destroyStream(state.request, state.response, media, true);
        state.request = state.response = null;
        res.destroy();
      });
      media.activeMedia.clear();
      wakeLane(media);
      transport.close();
      server.close();
    }
  };
}

module.exports = {openRelay};
