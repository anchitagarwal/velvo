/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Keeps the compressed video that native playback most recently received
// through the relay, so that one paused picture can be decoded from it. It
// only watches: it requests nothing, delays nothing and decodes nothing. See
// docs/relay-frame.md.
//
// Whole samples of the one video track are kept, oldest out first, in a ring
// of fixed memory blocks. Sound and everything else is passed over. A picture
// is given out only with every sample from the IDR picture it depends on, all
// complete and structurally sound. Whatever is missing or uncertain is a miss.
//
// No byte is kept before the index is read and the place of the media data is
// known: until then nobody can tell video from sound. What goes by meanwhile
// is missing, and the next whole group is the first that can be used.

const {readVideoTrack, pictureKind} = require('./avc-track');
const {mediaPlace} = require('./aac-track').mp4;

const BLOCK = 1024 * 1024;
const MAX_KEPT = 24 * BLOCK;          // compressed video in the ring
const MAX_RECORDS = 16384;            // samples in the ring
const MAX_SAMPLE = 4 * BLOCK;
const MAX_GROUP = 8 * BLOCK;          // one answer
const MAX_UNITS = 360;
const MAX_NALS = 4096;                // units walked for one answer
// One call may cover a prepared range of 4 MiB. It stops at either limit; the
// rest of its bytes count as missing. The clock is read only now and then.
const MAX_STEPS = 8192, MAX_CALL_MS = 8, CLOCK_EVERY = 64;
const BUDGET_MS = 40, BUDGET_EVERY = 1000, REST_MS = 2000, MAX_RESTS = 3;
const MAX_READ_MS = 10000;            // from the whole index to a usable track
const MAX_ADRIFT = 8 * BLOCK;         // bytes passed over without finding the media data

// options: container, single (every byte of this relay, the index included,
// comes from the same address with the same strong ETag), index() ({state: 'none', 'partial' or
// 'whole', bytes (all of its length in any state), mediaData}), total, held()
// (pieces of the file in memory), detach() (called once, first, however this
// ends), onEnd(reason).
function createFrameCapture(options) {
  const clock = options.now || (() => { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; });
  const capacity = options.capacity || MAX_KEPT; // tests only
  // Numbers only: no address, position or content.
  const stats = {calls:0, bytes:0, kept:0, keptBytes:0, evicted:0, oversized:0, unsynced:0, resets:0,
    limited:0, rests:0, cpuMs:0, maxMs:0, maxMemory:0, hits:0, misses:0};
  let ended = false, reading = false, readBy = 0, track = null, adrift = 0;
  let follow = null, place = null, ready = false; // the way to the media data, where it is, and whether both fit
  let blocks = [], head = 0;          // the ring, and how much was ever reserved in it
  let records = new Map();            // sample -> {at, next, size}, oldest first
  let steps = 0, began = 0, limited = false;
  let spent = 0, spentSince = 0, restUntil = 0;

  function end(reason) {
    if (ended) return;
    ended = true;
    ready = false;
    track = follow = place = null;
    blocks = []; records = new Map();
    try { if (options.detach) options.detach(); } catch (_) { /* it is over either way */ }
    try { if (options.onEnd) options.onEnd(reason); } catch (_) { /* no one is left to tell */ }
  }

  const memory = () => blocks.reduce((sum, block) => sum + (block ? block.length : 0), 0) + (track ? track.memory : 0);
  function measure() { stats.maxMemory = Math.max(stats.maxMemory, memory()); }

  // ---- the ring. Positions only grow; the last `capacity` of them exist.

  function store(at, bytes, from, to) {
    while (from < to) {
      const place = at % capacity, number = Math.floor(place / BLOCK), start = place - number * BLOCK;
      const block = blocks[number] || (blocks[number] = Buffer.alloc(Math.min(BLOCK, capacity - number * BLOCK)));
      const count = Math.min(to - from, block.length - start);
      bytes.copy(block, start, from, from + count);
      at += count; from += count;
    }
  }
  function load(record, target, offset) {
    for (let at = record.at, left = record.size; left;) {
      const place = at % capacity, number = Math.floor(place / BLOCK), start = place - number * BLOCK;
      const count = Math.min(left, blocks[number].length - start);
      blocks[number].copy(target, offset, start, start + count);
      at += count; offset += count; left -= count;
    }
  }
  function reserve(sample, size) {
    const record = {at:head, next:0, size};
    head += size;
    for (const [oldest, item] of records) {
      if (item.at >= head - capacity && records.size < MAX_RECORDS) break;
      records.delete(oldest);
      stats.evicted++;
    }
    records.set(sample, record);
    return record;
  }

  // ---- bytes on their way to playback

  function exhausted() {
    if (++steps >= MAX_STEPS || steps % CLOCK_EVERY === 0 && clock() - began > MAX_CALL_MS) limited = true;
    return limited;
  }

  // Finds the media data behind the index, from the headers of the boxes in
  // between. Two numbers are kept of it. This goes on while the index is read,
  // or the bytes that tell would be gone by then.
  function locate(from, bytes) {
    if (!place) {
      const index = options.index();
      if (!index.bytes) return;
      if (!follow) follow = mediaPlace(index.bytes.length, options.total);
      place = index.mediaData;
      for (const piece of options.held()) if (!place) place = follow(piece.start, piece.bytes);
      if (!place && bytes) place = follow(from, bytes);
    }
    if (place && track && !ready) ready = track.provedBy(place);
  }

  function pass(from, bytes) {
    stats.unsynced += bytes.length;
    if (track && from + bytes.length > options.index().bytes.length) adrift += bytes.length;
    if (adrift > MAX_ADRIFT) end('no-anchor');
  }

  function keep(from, bytes) {
    const to = from + bytes.length;
    track.visit(from, to, (sample, offset, size) => {
      const start = Math.max(from, offset), stop = Math.min(to, offset + size);
      let record = records.get(sample);
      if (!record) {
        if (start !== offset) return; // its beginning went by unseen
        if (size > Math.min(MAX_SAMPLE, capacity)) { stats.oversized++; return; }
        record = reserve(sample, size);
      }
      const next = offset + record.next;
      if (start > next || stop <= next) return;
      store(record.at + record.next, bytes, next - from, stop - from);
      record.next = stop - offset;
      if (record.next === size) { stats.kept++; stats.keptBytes += size; }
    }, exhausted);
  }

  function account(started) {
    const now = clock(), took = now - started;
    if (limited) stats.limited++;
    limited = false;
    stats.cpuMs += took;
    stats.maxMs = Math.max(stats.maxMs, took);
    if (now - spentSince >= BUDGET_EVERY) { spentSince = now; spent = 0; }
    spent += took;
    measure();
    if (spent <= BUDGET_MS || ended) return;
    // Too much work for one second of playback: step aside for a while. The
    // samples that go by unseen are missing, never guessed.
    restUntil = now + REST_MS;
    spent = 0;
    if (++stats.rests === MAX_RESTS) end('load');
  }

  function work(call) {
    began = clock();
    if (began < restUntil) return;
    steps = 0;
    try { call(); } catch (error) { end(error.reason || 'error'); }
    account(began);
  }

  // Bytes [from, from + bytes.length) went to native playback. Never throws.
  function observe(from, bytes) {
    if (ended || !bytes.length) return;
    stats.calls++;
    stats.bytes += bytes.length;
    work(() => {
      if (!ready) locate(from, bytes);
      if (ready) { keep(from, bytes); return; }
      pass(from, bytes);
      begin();
    });
  }

  // Reads the index as soon as playback has all of it.
  function begin() {
    if (reading || ended) return;
    const index = options.index();
    if (index.state === 'none') { end('no-index'); return; }
    if (index.state !== 'whole') return;
    reading = true;
    readBy = clock() + MAX_READ_MS;
    readVideoTrack(index.bytes, options.total, () => ended || clock() > readBy).then(result => {
      if (ended) return;
      if (!result.track) { end(result.reason); return; }
      track = result.track;
      locate();
      measure();
    }).catch(error => end(error.reason || 'error'));
  }

  // ---- one picture

  // Everything needed to decode the picture shown at a time on the player's
  // clock: {config, units:[{size, stamp, key}], data, target, seconds}, in
  // decoding order and in memory of its own. Otherwise {reason}: ended,
  // pending (nothing could be kept yet), range, boundary, timing, missing,
  // limit or malformed.
  function take(seconds) {
    const answer = ended ? {reason:'ended'} : !ready ? {reason:'pending'} : find(seconds);
    if (answer.reason) stats.misses++; else stats.hits++;
    return answer;
  }

  function find(seconds) {
    const shown = track.shown(seconds);
    if (shown.reason) return shown;
    const list = [], nals = {units:MAX_NALS};
    let total = 0, first = shown.sample;
    for (;; first--) {
      if (first < 0) return {reason:'missing'};
      const record = records.get(first);
      if (!record || record.next !== record.size) return {reason:'missing'};
      list.push(record);
      total += record.size;
      if (list.length > MAX_UNITS || total > MAX_GROUP) return {reason:'limit'};
      if (!track.isSync(first)) continue;
      // Not every sample listed for seeking is an IDR picture. Any other may
      // depend on what came before it.
      const bytes = Buffer.allocUnsafeSlow(record.size);
      load(record, bytes, 0);
      const kind = pictureKind(track.config, bytes, nals);
      if (!kind) return {reason:'malformed'};
      if (kind === 'idr') break;
    }
    const data = Buffer.allocUnsafeSlow(total), units = [], stamps = new Set();
    list.reverse();
    let at = 0;
    for (let i = 0; i < list.length; i++) {
      const size = list[i].size, stamp = track.stamp(first + i);
      load(list[i], data, at);
      if (!pictureKind(track.config, data.subarray(at, at + size), nals)) return {reason:'malformed'};
      if (stamps.has(stamp)) return {reason:'timing'};
      stamps.add(stamp);
      units.push({size, stamp, key:i === 0});
      at += size;
    }
    const {codec, description, width, height} = track.config;
    return {codec, description, width, height, units, data, target:track.stamp(shown.sample), seconds:shown.seconds};
  }

  if (options.container !== 'mp4') end('container');
  else if (options.single !== true) end('no-validator'); // two copies could not be told apart
  else begin();

  return {
    observe,
    take,
    // The origin broke off under native playback, or answered from another
    // address ('resource'). It is over: what follows is never joined to what
    // came before, and nothing of that is given out.
    reset(reason = 'reset') {
      if (ended) return;
      stats.resets++;
      end(reason);
    },
    stop() { end('stopped'); },
    stats:() => Object.assign({}, stats, {memory:memory(), samples:records.size, ready, active:!ended})
  };
}

module.exports = {createFrameCapture};
