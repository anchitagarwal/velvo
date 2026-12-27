/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Collects complete AAC frames of the sole audio track from bytes that native
// playback already received through the relay. It only watches: it requests
// nothing, delays nothing and keeps nothing once a batch is handed over.
//
// Internal measurement hook. service/index.js never installs it, and there
// is no route, message or option that turns it on. See docs/speech-sync.md.
//
// Frames are gathered in windows, each a stretch of consecutive frames. A
// missing, damaged or late frame ends its window. Whatever cannot be placed
// exactly is counted and ignored, and bytes are never searched for something
// that looks like the start of a frame or cluster.

const {readAudioTrack, head, vint, ID, FRAME_SECONDS, MAX_UNIT} = require('./aac-track');

const WINDOW = 40, PERIOD = 75;       // seconds of media: length, start to start
const BATCH = 15;                     // frames, 320 ms
const MAX_HELD = 1024 * 1024;         // bytes handed over and not yet released
const MAX_PARTIAL = 4;                // frames being assembled from fragments
const MAX_LANES = 3;                  // Matroska responses followed at once
const MAX_ADRIFT = 8 * 1024 * 1024;   // bytes passed over with no way back in
// One call may cover a prepared range of 4 MiB. It stops at either limit: a
// step is one frame or element looked at. The clock is read only now and then,
// so a call can end past the time limit. It then counts as limited as well.
const MAX_STEPS = 8192, MAX_CALL_MS = 8, CLOCK_EVERY = 64;
// Cues are read between calls, a slice at a time: elements, ms, and ms from
// slice to slice. Five slices a second leave most of the budget below.
const CUES_STEPS = 2048, CUES_MS = 2, CUES_EVERY = 200;
const BUDGET_MS = 25, BUDGET_EVERY = 1000, REST_MS = 5000, MAX_RESTS = 3;
const EPSILON = 0.0015;               // Matroska ticks round to a millisecond
const AHEAD = 300;                    // seconds: further on is a probe, not playback
const REACH = 32768;                  // ticks between a cluster and its blocks
const LEVEL1 = [ID.CLUSTER, ID.CUES, ID.SEEK_HEAD, ID.INFO, ID.TRACKS, ID.TAGS, ID.CHAPTERS, ID.ATTACHMENTS, ID.VOID, ID.CRC];

// options: container, header (index bytes), total, held() (pieces of the file
// already in memory), mediaData (where that of an MP4 lies, if known: {start,
// end}), detach() (called once, first, however this ends),
// onStart(config), onBatch(batch), onDrop(window, reason), onEnd(reason). A
// batch is {window, units:[{time, data}], last, release()}; its receiver must
// call release(). Receivers are synchronous. One that throws ends the capture.
function createCapture(options) {
  const length = options.window || WINDOW, period = options.period || PERIOD, ahead = options.ahead || AHEAD;
  const clock = options.now || (() => { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; });
  // Numbers only: no address, position or content.
  const stats = {chunks:0, bytes:0, units:0, unitBytes:0, windows:0, dropped:{}, unsynced:0, laced:0, oversized:0,
    limited:0, maxSteps:0, cpuMs:0, maxMs:0, maxHeld:0};
  let track = null, ended = false, held = 0;
  let gathering = null;               // the window being filled
  let windows = 0, notBefore = -Infinity, expected = null;
  let spent = 0, spentSince = 0, restUntil = 0, rests = 0;
  let began = 0, steps = 0, limited = false; // the call being served
  let adrift = 0, strayed = 0, proven = false;
  let found = null;                   // the track, before it is used
  let cues = null, unplan = null;     // the Cues being read, and what cancels the next slice
  const partial = new Map();          // MP4 frames missing their end
  let lanes = [];                     // Matroska parse positions

  // False when the receiver threw. Nothing it throws goes any further.
  function call(name, ...args) {
    try { if (options[name]) options[name](...args); return true; } catch (error) { return false; }
  }
  const pieces = () => options.held ? options.held() : [{start:0, bytes:options.header}];

  function end(reason) {
    if (ended) return;
    ended = true;
    if (unplan) unplan();
    gathering = track = found = cues = unplan = null;
    partial.clear();
    lanes = [];
    call('detach');
    call('onEnd', reason);
  }

  function drop(reason) {
    if (!gathering) return;
    const window = gathering.window;
    gathering = null;
    expected = null;
    stats.dropped[reason] = (stats.dropped[reason] || 0) + 1;
    if (!call('onDrop', window, reason)) end('error');
  }

  // Whether this call has done all the work it may. Counted, so that the
  // limit holds before a slow TV notices the time.
  function exhausted() {
    if (++steps >= MAX_STEPS || steps % CLOCK_EVERY === 0 && clock() - began > MAX_CALL_MS) limited = true;
    return limited || ended;
  }

  // Bytes up to a position that cannot be placed.
  function astray(count, to) {
    stats.unsynced += count;
    adrift += count;
    strayed = to;
  }
  // Without a way back in nothing will come.
  function lost() {
    if (adrift > MAX_ADRIFT && !(track.clusterAfter && track.clusterAfter(strayed))) end('no-anchor');
  }

  // What the call or slice begun at started has cost. One that ran past the
  // limit without noticing gives up its window like one that was stopped.
  // Bytes it has read to their end keep their place.
  function account(started) {
    const now = clock(), took = now - started;
    if (took > MAX_CALL_MS) limited = true;
    if (limited) {
      stats.limited++;
      partial.clear();
      drop('load');
      limited = false;
    }
    stats.cpuMs += took;
    stats.maxMs = Math.max(stats.maxMs, took);
    if (now - spentSince >= BUDGET_EVERY) { spentSince = now; spent = 0; }
    spent += took;
    if (spent <= BUDGET_MS || ended) return;
    // Too much work for one second of playback: step aside for a while.
    restUntil = now + REST_MS;
    partial.clear();
    lanes = [];
    drop('load');
    if (++rests === MAX_RESTS) end('load');
  }

  function flush(last) {
    const batch = gathering, units = batch.units, size = batch.size;
    batch.units = [];
    batch.size = 0;
    held += size;
    stats.maxHeld = Math.max(stats.maxHeld, held);
    let released = false;
    const release = () => { if (!released) { released = true; held -= size; } };
    if (!call('onBatch', {window:batch.window, units, last, release})) { release(); end('error'); }
    if (clock() - began > MAX_CALL_MS) limited = true;
  }

  // Whether a frame at this time could still be used. A player reading the
  // end of the file for its index must not end the window being filled.
  function wanted(time) {
    const next = gathering ? expected - FRAME_SECONDS / 2 : notBefore;
    return time >= next && (next === -Infinity || time <= next + ahead);
  }

  // A complete frame, in the order its bytes went by.
  function unit(time, data) {
    if (!wanted(time)) return;
    if (gathering && Math.abs(time - expected) > EPSILON) drop('gap');
    if (ended) return;
    if (!gathering) {
      if (time < notBefore) return;
      gathering = {window:++windows, start:time, units:[], size:0};
    }
    if (held + gathering.size + data.length > MAX_HELD) { notBefore = time + period; drop('backpressure'); return; }
    stats.units++;
    stats.unitBytes += data.length;
    gathering.units.push({time, data});
    gathering.size += data.length;
    expected = time + FRAME_SECONDS;
    const last = expected - gathering.start >= length;
    if (gathering.units.length === BATCH || last) flush(last);
    if (last && gathering) {
      stats.windows++;
      notBefore = gathering.start + period;
      gathering = null;
      expected = null;
    }
  }

  // ---- MP4: the index gives each frame's exact place

  function readMp4(from, bytes) {
    const to = from + bytes.length;
    proven = proven || pieces().some(piece => track.prove(piece.start, piece.bytes)) || track.prove(from, bytes);
    if (!proven) { if (to > options.header.length) { astray(bytes.length, to); lost(); } return; }
    track.visit(from, to, (sample, offset, size) => {
      const time = track.timeOf(sample);
      if (!wanted(time)) return;
      if (!size || size > MAX_UNIT) { stats.oversized++; drop('gap'); return; }
      const start = Math.max(from, offset), stop = Math.min(to, offset + size);
      let piece = partial.get(sample);
      if (!piece && start !== offset) return; // its beginning went by unseen
      if (!piece) {
        if (stop === offset + size) { unit(time, Buffer.from(bytes.subarray(start - from, stop - from))); return; }
        if (partial.size === MAX_PARTIAL) partial.delete(partial.keys().next().value);
        partial.set(sample, piece = {data:Buffer.alloc(size), next:offset});
      }
      if (start > piece.next || stop <= piece.next) return;
      piece.next += bytes.copy(piece.data, piece.next - offset, piece.next - from, stop - from);
      if (piece.next === offset + size) { partial.delete(sample); unit(time, piece.data); }
    }, exhausted);
  }

  // ---- Matroska: followed from a declared cluster start, element by element

  function readMkv(from, bytes) {
    const to = from + bytes.length;
    let lane = lanes.find(item => item.next >= from && item.next < to);
    if (!lane) {
      if (lanes.some(item => item.next >= to && from >= item.start)) return; // read again
      const start = track.clusterIn(from, to);
      if (!start) {
        astray(bytes.length, to);
        // The Cues may have been fetched for playback in the meantime. That is
        // looked at later: playback waits for this call.
        if (track.wantsCues()) planCues(CUES_EVERY); else lost();
        return;
      }
      stats.unsynced += start.offset - from;
      lane = {start:start.offset, next:start.offset, cue:start.time, cluster:null, group:null, time:null, skip:0, frame:null, carry:Buffer.alloc(0)};
      lanes.push(lane);
      if (lanes.length > MAX_LANES) lanes.shift();
    }
    adrift = 0;
    if (!parse(lane, bytes.subarray(lane.next - from)) || limited) lanes = lanes.filter(item => item !== lane);
  }

  // However many calls ask, one slice is pending at most.
  function planCues(delay) {
    if (unplan || ended) return;
    const timer = delay ? setTimeout(readCues, delay) : setImmediate(readCues);
    unplan = () => { if (delay) clearTimeout(timer); else clearImmediate(timer); };
  }

  // Looks for the Cues in memory and reads some of them, apart from any call.
  function readCues() {
    unplan = null;
    const started = clock();
    if (started < restUntil) { planCues(Math.ceil(restUntil - started)); return; }
    try {
      if (!cues) cues = found.readCues(pieces());
      if (cues) {
        let done = cues();
        for (let n = 1; !done && n < CUES_STEPS && (n % CLOCK_EVERY || clock() - started <= CUES_MS); n++) done = cues();
        if (done) cues = null;
      }
      if (cues) planCues(CUES_EVERY); else if (track) lost(); else begin();
    } catch (error) { end('error'); }
    account(started);
  }

  // Consumes all of bytes, which continue at lane.next. False once the
  // structure is not that of a chain of clusters, or the work is too much.
  function parse(lane, bytes) {
    let at = 0;
    for (;;) {
      finish(lane);
      if (ended || limited) return false;
      if (at === bytes.length) return true;
      if (lane.skip) {
        const some = Math.min(lane.skip, bytes.length - at);
        at += some; lane.next += some; lane.skip -= some;
        continue;
      }
      if (lane.frame) {
        const frame = lane.frame, some = bytes.copy(frame.data, frame.got, at, at + frame.data.length - frame.got);
        at += some; lane.next += some; frame.got += some;
        if (frame.got < frame.data.length) return true;
        lane.frame = null;
        if (lane.group) lane.group.frame = frame; else unit(frame.time, frame.data);
        continue;
      }
      if (exhausted()) return false;
      // Headers can be split between chunks. The longest needed is an
      // element header, a track number, a time and flags: under 32 bytes.
      const some = Math.min(32 - lane.carry.length, bytes.length - at), part = bytes.subarray(at, at + some);
      const pending = lane.carry.length ? Buffer.concat([lane.carry, part]) : part;
      const used = element(lane, pending, lane.next - lane.carry.length);
      if (used === false) return false;
      if (used === null) {
        if (pending.length >= 32) return false;
        lane.carry = Buffer.from(pending);
        lane.next += some;
        return true;
      }
      // The header may have needed fewer bytes than were looked at.
      const rest = used - lane.carry.length;
      lane.carry = Buffer.alloc(0);
      at += rest; lane.next += rest;
    }
  }

  // Closes a group or cluster that ends exactly here. Only the end of a group
  // shows that none of its frame is to be discarded, so it waits until then.
  function finish(lane) {
    const here = lane.next - lane.carry.length, group = lane.group;
    if (group && here === group.end) {
      lane.group = null;
      if (group.frame && group.discards) drop('gap'); else if (group.frame) unit(group.frame.time, group.frame.data);
    }
    if (here === lane.cluster) lane.cluster = lane.time = null;
  }

  // The file contradicts itself about where clusters are.
  function contradicted() { end('layout'); return false; }

  // Reads one header at the start of bytes. Returns its length, null when
  // more bytes are needed, or false.
  function element(lane, bytes, position) {
    const h = head(bytes, 0, bytes.length);
    if (!h) return h;
    const body = position + h.length, group = lane.group;
    if (lane.cluster === null) {
      if (position === lane.start && h.id !== ID.CLUSTER) return contradicted();
      if (!LEVEL1.includes(h.id)) return false;
      if (h.unknown) { end('unknown-size'); return false; }
      if (body + h.size > track.segmentEnd) return false;
      if (h.id !== ID.CLUSTER) { lane.skip = h.size; return h.length; }
      if (track.clusterIn(position + 1, body + h.size)) return contradicted();
      lane.cluster = body + h.size;
      return h.length;
    }
    if (h.unknown || body + h.size > (group ? group.end : lane.cluster)) return false;
    if (!group && h.id === ID.GROUP) { lane.group = {end:body + h.size, filled:false, frame:null, discards:false}; return h.length; }
    if (!group && h.id === ID.TIMESTAMP) {
      if (h.size > 8 || lane.time !== null) return false;
      if (bytes.length < h.length + h.size) return null;
      let value = 0;
      for (let i = 0; i < h.size; i++) value = value * 256 + bytes[h.length + i];
      if (!Number.isSafeInteger(value)) return false;
      if (lane.cue !== null && Math.abs(value - lane.cue) > REACH) return contradicted();
      lane.cue = null;
      lane.time = value;
      return h.length + h.size;
    }
    if (h.id === (group ? ID.BLOCK : ID.SIMPLE)) {
      if (group && group.filled) return false;
      const number = vint(bytes, h.length, bytes.length, false);
      if (!number) return number;
      const fields = h.length + number.width, size = h.size - number.width - 3;
      if (size < 0 || lane.time === null) return false;
      if (bytes.length < fields + 3) return null;
      if (group) group.filled = true;
      lane.skip = size;
      if (number.value !== track.number) return fields + 3;
      const time = (lane.time + bytes.readInt16BE(fields)) * track.tick - track.delay;
      if (bytes[fields + 2] & 6) { stats.laced++; drop('gap'); } // several frames, one time
      else if (!size || size > MAX_UNIT) { stats.oversized++; drop('gap'); }
      else if (wanted(time)) { lane.skip = 0; lane.frame = {time, data:Buffer.alloc(size), got:0}; }
      return fields + 3;
    }
    if (group && h.id === ID.PADDING) group.discards = true; // before or after its block
    lane.skip = h.size;
    return h.length;
  }

  // ---- the relay's side

  // Bytes [from, from + bytes.length) went to native playback. Never throws.
  function observe(from, bytes) {
    if (ended || !track || !bytes.length) return;
    began = clock();
    if (began < restUntil) return;
    stats.chunks++;
    stats.bytes += bytes.length;
    steps = 0;
    limited = false;
    try {
      if (track.container === 'mp4') readMp4(from, bytes); else readMkv(from, bytes);
    } catch (error) { end(error.reason || 'error'); }
    stats.maxSteps = Math.max(stats.maxSteps, steps);
    account(began);
  }

  function begin() {
    track = found;
    if (!call('onStart', {container:track.container, codec:track.codec, sampleRate:track.sampleRate, channels:track.channels,
      description:Buffer.from(track.description), uncertainty:track.uncertainty})) end('error');
  }

  readAudioTrack(options.container, options.header, options.total, () => ended).then(result => {
    if (ended) return;
    if (!result.track) { end(result.reason); return; }
    found = result.track;
    if (found.wantsCues) { planCues(0); return; } // begins once those in memory are read
    if (options.mediaData) proven = found.provedBy(options.mediaData);
    begin();
  }).catch(error => end(error.reason || 'error'));

  return {
    observe,
    // Gives up the window being filled, for a busy player or decoder.
    skip(reason) { drop(reason || 'load'); partial.clear(); },
    stop() { end('stopped'); },
    stats: () => Object.assign({}, stats, {dropped:Object.assign({}, stats.dropped), held, active:!!track && !ended})
  };
}

module.exports = {createCapture};
