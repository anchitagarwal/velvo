/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// The index of an MP4 that was not at hand when the relay opened, mostly since
// it lies at the end of the file. It is put together from ranges that are read
// through the relay anyway: the player has to read it to play at all, and the
// app reads it for the names of the tracks. Nothing is requested here.
//
// The place of the index is never searched for. Only the sizes of the boxes
// from the first byte of the file on lead to it (walkOn), and they have to go
// on to the exact end of the file, so that there is one index, one media data
// box and no fragment. Until then it is not used. Of all that goes by, only
// the headers of those boxes and the index itself are kept. No media is.
//
// One address, length and tag do not prove that an origin always sends the
// same bytes, and only the version that the player read gives the pictures it
// shows. So nothing that may be of the index goes by without being held here
// and compared, or the file is refused for good:
// - Everything read again is compared for as long as this exists: while the
//   index comes in, while it is read, and after it was handed out ('conflict').
// - What lies beyond the next missing header can not be told from the index
//   and is not held, so reading it ends it ('unseen').
// - If this is dropped with parts of the index that no digest vouches for,
//   nothing could be compared with them later ('unseen'). With one, a later
//   index has to match it.
// - What the player reads while this does not exist: passedUnseen in
//   mp4-startup.js.
//
// The caller answers for every byte coming from one address with one tag
// (oneCopy and sameResource in vod-relay.js) and drops this when the viewer's
// permission ends (frame-session.js).

const {createHash} = require('crypto');
const {walkOn, agree, sameHeaders, beyond} = require('./mp4-startup');
const {readVideoTrack} = require('./avc-track');

const MAX_READ = 10;                  // seconds from the whole index to a usable track
const MAX_PARTS = 64;                 // separate parts of the index, while some are missing
const HASHED = 256 * 1024;            // bytes at a time

const seconds = () => { const t = process.hrtime(); return t[0] + t[1] / 1e9; }; // whatever is done to the clock

// roots: what the relay knows of the file's boxes, from boxWalk or openingWalk.
// It belongs to the relay and outlives this. Written to it here: the way
// through the boxes, the first reason to refuse the file, which is final, and
// a digest of the whole index (proof). No byte of the index stays there.
// onConflict(): something handed out may not be used any more.
function createLateIndex(roots, onConflict = () => {}) {
  let data = null, parts = [];        // the moov box, and which parts of it are there: [from, to), in order, apart
  let result = null, reading = false, proven = false, stopped = false, waiting = null;

  function tell(found) {
    const told = waiting;
    waiting = null;
    if (told) told(found);
  }
  function refuse(reason) {
    if (stopped || result && result.reason) return;
    const found = reason === 'conflict' && !roots.reason;
    roots.reason = roots.reason || reason;
    result = {reason:roots.reason};
    data = null;
    parts = [];
    if (found) onConflict();          // before anyone who waits can start anew
    tell(result);
  }

  // Compares bytes with all that is known of the same place.
  function same(from, bytes) {
    if (!sameHeaders(roots, from, bytes)) return false;
    if (data) for (const [first, last] of parts) if (!agree(from, bytes, roots.index.start + first, data.subarray(first, last))) return false;
    return true;
  }

  // Keeps the part of the index in these bytes, which agree with all there is.
  function collect(from, bytes) {
    const {start, end, header} = roots.index;
    const first = Math.max(from, start), last = Math.min(from + bytes.length, end);
    if (first >= last || whole()) return;
    if (!data) {
      // Memory of its own size, which is limited (walkOn). Its header may have
      // come in an earlier piece.
      data = Buffer.alloc(end - start);
      put(0, header);
    }
    put(first - start, bytes.subarray(first - from, last - from));
    if (parts.length > MAX_PARTS) refuse('pieces');
  }
  function put(at, bytes) {
    bytes.copy(data, at);
    let from = at, to = at + bytes.length;
    const apart = [];
    for (const part of parts) {
      if (part[1] < from || part[0] > to) { apart.push(part); continue; }
      from = Math.min(from, part[0]);
      to = Math.max(to, part[1]);
    }
    apart.push([from, to]);
    parts = apart.sort((a, b) => a[0] - b[0]);
  }
  const whole = () => !!data && parts.length === 1 && parts[0][0] === 0 && parts[0][1] === data.length;

  async function read() {
    reading = true;
    const by = seconds() + MAX_READ, place = roots.media, index = data, hash = createHash('sha256');
    const over = () => stopped || !!result || seconds() > by;
    for (let at = 0; at < index.length; at += HASHED) {
      hash.update(index.subarray(at, at + HASHED));
      await new Promise(resolve => setImmediate(resolve));
      if (stopped || result) return;
    }
    const proof = hash.digest('hex'), {begin} = roots;
    if (roots.proof && roots.proof !== proof || begin && createHash('sha256').update(index.subarray(0, begin.length)).digest('hex') !== begin.digest) { refuse('conflict'); return; }
    roots.proof = proof;
    proven = true;
    const {track, reason} = await readVideoTrack(index, roots.total, over, place);
    if (stopped || result) return;
    if (!track) { refuse(reason); return; }
    result = {track, place};
    tell(result);
  }
  function go() {
    if (roots.reason) refuse(roots.reason);
    else if (roots.done && whole() && !reading) read().catch(() => refuse('error'));
  }

  go();

  return {
    // Bytes [from, from + bytes.length) of the file went to whoever read them.
    // Never throws.
    add(from, bytes) {
      if (stopped || !bytes.length || result && result.reason) return;
      try {
        if (!same(from, bytes)) { refuse('conflict'); return; }
        if (reading) return;
        walkOn(roots, from, bytes);
        if (!roots.reason && beyond(roots, from, bytes)) { refuse('unseen'); return; }
        if (!roots.reason && roots.index) collect(from, bytes);
        go();
      } catch (_) { refuse('error'); }
    },
    // Calls tell({track, place}) or tell({reason}) once that is known, at once
    // if it is. place: where the content of the media data box lies, which
    // holds the media of every track. Only the last one to ask is told.
    wait(told) { if (result) told(result); else waiting = told; },
    memory:() => data ? data.length : 0,
    stop() {
      if (!stopped && parts.length && !proven) roots.reason = roots.reason || 'unseen';
      stopped = true;
      data = result = waiting = null;
      parts = [];
    }
  };
}

module.exports = {createLateIndex};
