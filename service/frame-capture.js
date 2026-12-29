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
// MP4: no byte is kept before the index is read and the place of the media
// data is known: until then nobody can tell video from sound. What goes by
// meanwhile is missing, and the next whole group is the first that can be used.
// The index is the one the relay holds for playback. Of an MP4 that was opened
// without it, it is the one mp4-late-index.js puts together (late), which may
// have been read for an earlier capture of the same relay already.
//
// Matroska (avc-mkv.js): it has no list of samples, so its blocks are followed
// from the first cluster on, without a gap in the file. A byte that never came
// by, or too much work, is the end of what can be known. How long a picture is
// shown is certain only once the next IDR picture has arrived whole. Pictures
// are looked at once they are in the ring, maybe later, and no answer is given
// while one waits for that. What arrives after an answer may still tell that it
// was wrong: lapsed() asks the same question again, without its bytes.
//
// HEVC in Matroska (hevc-track.js), only if the caller asks for it: what is
// given out then is one body for the viewer's Mac, not samples for the app.

const {readVideoTrack, pictureKind} = require('./avc-track');
const {readMkvVideo, followVideo} = require('./avc-mkv');
const {hevcPicture, countOrder, packHevc} = require('./hevc-track');
const {mediaPlace, need} = require('./aac-track').mp4;

const BLOCK = 1024 * 1024;
const MAX_KEPT = 24 * BLOCK;          // compressed video in the ring
const MAX_RECORDS = 16384;            // samples in the ring
const MAX_SAMPLE = 4 * BLOCK;
const MAX_GROUP = 8 * BLOCK;          // one answer
const MAX_UNITS = 360;
const MAX_SPAN = 10, MAX_SPAN_US = 10000000; // hard presentation span for HEVC, in s and us
const MAX_NALS = 4096;                // units walked for one answer
const SAMPLE_NALS = 128;              // and for one Matroska picture as it arrives
// One call may cover a prepared range of 4 MiB. It stops at either limit; the
// rest of its bytes count as missing. The clock is read only now and then.
const MAX_STEPS = 8192, MAX_CALL_MS = 8, CLOCK_EVERY = 64;
const BUDGET_MS = 40, BUDGET_EVERY = 1000, REST_MS = 2000, MAX_RESTS = 3;
// Matroska. All of its work shares BUDGET_MS in any second: what a call took is
// counted in the part of SLOT_MS its end falls in, and a part is let go only
// once its end is a whole second ago. Following the elements cannot wait
// without holding on to bytes of sound or subtitles: at either limit of a
// call, or of that second, it ends there. The clock is also read after each
// COPY bytes of a picture. Looking at a picture that arrived can wait: it lies
// in the ring, and only its number waits, at most MAX_PENDING of them, for
// MAX_LAG_MS. That stops at the limits of its call or once LOOK_MS of the
// second are spent, and goes on once no more than RESUME_MS are. The header
// is read again, up to MAX_SETUPS times, when one try runs out of time or of
// that second before any byte of the film came.
const SLOT_MS = 50, SLOTS = BUDGET_EVERY / SLOT_MS + 1, LOOK_MS = 20, RESUME_MS = 10, COPY = 256 * 1024;
const MAX_SETUPS = 3, MAX_PENDING = 4096, MAX_LAG_MS = 6000;
// The rolling second belongs to the relay (options.budget, from
// createBudget(), one for each relay in frame-session.js): every Matroska
// capture of it, early or armed, after a break, a seek or a new permission,
// counts in the same one, so that none starts with a second of its own.
// As playback starts, the player takes many seconds of the film at once, and
// the code that follows it is cold. For STARTUP_MS from the first bytes of the
// film that a capture of the relay follows, EXTRA_MS more may be spent in any
// second, and LOOK_MS and RESUME_MS are that much higher as well. Of the
// work before that end, as much as the second has room for counts as the
// extra, first. Once the end has come, or the clock went back, it is over for
// the relay for good: what counted as extra no longer counts, what comes after
// it does in full, within a call too, and the limits are as without it. A
// capture without a budget has a second of its own and no extra.
const STARTUP_MS = 10000, EXTRA_MS = 40;
const MAX_READ_MS = 10000;            // from the whole index to a usable track
const MAX_ADRIFT = 8 * BLOCK;         // bytes passed over without finding the media data, or the next Matroska block
const MAX_WHOLE = 1024;               // pictures of a whole Matroska group
// Matroska rounds or cuts times to its tick, a millisecond for most files, and
// the player's clock is rounded as well. This close to a change of picture, the
// very start included, either one could be on screen. See GUARD in avc-track.js.
const GUARD = 0.0005, TINY = 1e-9;
const UNSURE = -1;                    // in place of a picture's number: an element no one knows came by here

// options: container, header (of a Matroska file, as the relay holds it), single (every byte of this relay, the index included,
// comes from the same address with the same strong ETag), sole() (asked if that is not so: whether the index and every byte that
// native playback ever got came with one answer of the origin. reset() is called before that ends), through() (for that: how far
// native playback has the file without a gap from its first byte on), index() ({state: 'none', 'partial' or
// 'whole', bytes (all of its length in any state), mediaData}), total, held()
// (pieces of the file in memory), detach() (called once, first, however this
// ends), onEnd(reason, summary()), late() (the late index, if index() says 'none'), hevc (whether a Matroska file may hold that).
// Tests only: now(), capacity, defer(call, ms) and undefer(handle) in place of the timers.
function createFrameCapture(options) {
  const clock = options.now || (() => { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; });
  const capacity = options.capacity || MAX_KEPT; // tests only
  const matroska = options.container === 'mkv';
  const defer = options.defer || ((call, ms) => {
    const handle = ms > 0 ? {timer:setTimeout(call, ms)} : {immediate:setImmediate(call)}, own = handle.timer || handle.immediate;
    if (own.unref) own.unref();
    return handle;
  });
  const undefer = options.undefer || (handle => { if (handle.timer) clearTimeout(handle.timer); else clearImmediate(handle.immediate); });
  // Numbers only: no address, position or content.
  const stats = {calls:0, bytes:0, kept:0, keptBytes:0, evicted:0, oversized:0, unsynced:0, resets:0,
    limited:0, rests:0, cpuMs:0, maxMs:0, maxMemory:0, hits:0, misses:0,
    // Matroska: calls over 8 ms, calls that used up their steps, times that
    // work waited for the budget, calls that came later for that, tries to
    // read the header and the longest one, the most pictures waiting and the
    // longest wait, and of the last call what it took, its steps and the
    // rolling second with it.
    slow:0, stepped:0, waited:0, deferred:0, setups:0, setupMs:0, maxPending:0, maxLagMs:0, lastMs:0, lastSteps:0, windowMs:0,
    // and how much of all its work was counted as the extra of the start.
    extraMs:0};
  let alone = false;                  // one answer is all the proof there is
  let ended = false, reading = false, readBy = 0, track = null, late = null, adrift = 0;
  let follow = null, place = null, ready = false; // the way to the media data, where it is, and whether both fit
  let blocks = [], head = 0;          // the ring, and how much was ever reserved in it
  let records = new Map();            // sample -> {at, next, size}, oldest first. Of Matroska also {ticks, key, simple, units}, of HEVC what hevcPicture() says too
  let film = null;                    // the Matroska file: {track, blocks, groups, open, latest, count, record}
  let steps = 0, began = 0, limited = false;
  let spent = 0, spentSince = 0, restUntil = 0;
  // Matroska: what stopped a call ('steps', 'time' or 'budget'), where the
  // work is ('setup', 'follow' or 'look'), whether a call is doing that, and
  // where (null: between calls) and why it ended.
  let stop = null, stage = 'setup', working = false, endStage = null, endLimit = null, born = null, seen = 0;
  let closing = null;                 // the end that came in a call, told after it
  let pending = [], since = [], turn = 0; // numbers of pictures not looked at yet (or UNSURE), when each arrived, and whose turn it is
  let whenSet = null, setting = false; // told once the header is read, and whether this call read it
  let copied = 0;                     // bytes of pictures since the clock was read
  let resume = null;                  // what this call leaves to go on: 'now', or 'budget' once it returns
  let waiting = null, waitingAt = 0, waitingNow = false; // the one call that is to come, when, and whether at once
  let given = null;                   // what the last answer was made of: {seconds, group, records}
  // Matroska: the rolling second of the relay, or one of its own without the
  // extra. callExtra: EXTRA_MS if the extra was on as this call began.
  const budget = !matroska ? null : isBudget(options.budget) ? options.budget : Object.assign(createBudget(), {over:true});
  let callExtra = 0;
  let arriving = null, arrivingAt = 0; // the bytes being observed, during that call only

  function end(reason) {
    if (ended) return;
    ended = true;
    ready = false;
    if (matroska) { endStage = working ? stage : null; endLimit = reason === 'load' ? stop || 'time' : null; }
    track = follow = place = late = film = null;
    blocks = []; records = new Map();
    pending = []; since = []; turn = 0; whenSet = null; given = null;
    unwait();
    // In a call, what it took is counted first.
    if (working) closing = reason; else finish(reason);
  }
  function finish(reason) {
    try { if (options.detach) options.detach(); } catch (_) { /* it is over either way */ }
    try { if (options.onEnd) options.onEnd(reason, summary()); } catch (_) { /* no one is left to tell */ }
  }

  const memory = () => blocks.reduce((sum, block) => sum + (block ? block.length : 0), 0) + (track ? track.memory : 0) + (late ? late.memory() : 0);
  function measure() { stats.maxMemory = Math.max(stats.maxMemory, memory()); }

  // ---- the ring. Positions only grow; the last `capacity` of them exist.

  function store(at, bytes, from, to) {
    while (from < to) {
      const place = at % capacity, number = Math.floor(place / BLOCK), start = place - number * BLOCK;
      let block = blocks[number];
      if (!block) { block = blocks[number] = Buffer.alloc(Math.min(BLOCK, capacity - number * BLOCK)); measure(); }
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

  // A record's bytes for a look at once: in place, or a copy where they are
  // spread over two blocks.
  function view(record) {
    const place = record.at % capacity, number = Math.floor(place / BLOCK), start = place - number * BLOCK;
    if (start + record.size <= blocks[number].length) return blocks[number].subarray(start, start + record.size);
    const bytes = Buffer.allocUnsafeSlow(record.size);
    load(record, bytes, 0);
    return bytes;
  }

  // ---- bytes on their way to playback

  function exhausted() {
    if (++steps >= MAX_STEPS) { limited = true; stop = stop || 'steps'; }
    else if (steps % CLOCK_EVERY === 0) spentAt(clock());
    return limited;
  }
  // Whether the time of this call is up, or for Matroska that of the rolling
  // second, at now.
  function spentAt(now) {
    if (now - began > MAX_CALL_MS) { limited = true; stop = stop || 'time'; }
    else if (matroska && reached(BUDGET_MS, now)) { limited = true; stop = stop || 'budget'; }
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

  // ---- Matroska

  // Too much work of a kind that cannot wait, or waited too long: 'steps',
  // 'time', 'budget', 'lag', 'pending' or 'behind'.
  function overload(limit) { stop = limit; need(false, 'load'); }

  // One try to read the header the relay holds, a call of its own. One that
  // ran out of time is tried again by itself while the player has not come
  // yet (the 15 s of an arm allow for that), at once, or once the rolling
  // second has room again. When its first bytes come, it is the last try, at
  // once: they cannot wait. Too many steps are too many on any try.
  function setUp(forced) {
    stage = 'setup';
    if (reached(BUDGET_MS, began)) {
      if (forced) overload('budget');
      stats.waited++;
      resume = 'budget';
      return;
    }
    stats.setups++;
    const {track:found, reason} = readMkvVideo(options.header, options.total, exhausted, options.hevc === true);
    setting = true;
    if (found) { openFilm(found); return; }
    if (reason !== 'load' || stop === 'steps' || forced || stats.setups >= MAX_SETUPS) { if (reason === 'load') overload(stop || 'time'); need(false, reason); }
    if (stop === 'budget') stats.waited++;
    resume = stop === 'budget' ? 'budget' : 'now';
  }

  // A group runs from one IDR picture up to the next. It is open until that
  // one has arrived whole. {first, count, base, until}: its first picture and
  // their number, in decoding order, and its times in ticks, until being null
  // while it is open and for good if something in it was not plain. Of HEVC,
  // lost says the same: see endHevc().
  function openFilm(found) {
    film = {track:found, groups:[], open:null, latest:-1, floor:-1, count:0, record:null, entry:null, before:null, blocks:followVideo(found, {
      exhausted, picture:beginPicture, part:(bytes, from, to) => {
        const {record} = film;
        while (from < to) {
          const until = Math.min(to, from + COPY - copied);
          store(record.at + record.next, bytes, from, until);
          record.next += until - from;
          copied += until - from;
          from = until;
          if (copied === COPY) { copied = 0; if (spentAt(clock())) overload(stop); }
        }
      }, whole:arrived,
      // The time of a picture, before the rest of the header of its block came.
      timed:(ticks, simple) => { if (turn === pending.length) heading({ticks, simple}); },
      // Where an element no one knows was, among the pictures.
      unsure:() => wait(UNSURE)
    })};
    ready = true;
  }

  // Every picture is stored, since every one is looked at. It stays only as
  // part of an open group. Its size and time are all that is known as it
  // begins. The time is looked at once all before it were.
  function beginPicture(ticks, key, size, simple) {
    if (turn === pending.length) heading({ticks, simple});
    if (size > Math.min(MAX_SAMPLE, capacity)) stats.oversized++;
    need(!stats.oversized, 'oversized');
    film.record = Object.assign(reserve(film.count++, size), {ticks, key, simple});
  }

  function heading({ticks, simple}) {
    const {latest, floor, track:{length}} = film;
    need(latest >= 0 || ticks === 0, 'start');
    // A file that begins with another kind of block has mostly those.
    need(latest >= 0 || simple, 'blocks');
    // All that follows an IDR picture is shown after it, whatever became of its
    // group since: a later one that is not could lie within a group that is
    // closed. And nothing begins after the end the file declares.
    need(ticks > floor && ticks <= length, 'timing');
  }

  // All of a picture is in the ring. It is looked at when that is its turn.
  function arrived() {
    const {record} = film;
    film.record = null;
    stats.kept++;
    stats.keptBytes += record.size;
    wait(film.count - 1);
  }

  function wait(item) {
    if (pending.length - turn >= MAX_PENDING) overload('pending');
    pending.push(item);
    since.push(began);
    stats.maxPending = Math.max(stats.maxPending, pending.length - turn);
  }

  // Looks at the pictures that arrived, in that order, until this call has no
  // steps or time left, or LOOK_MS of the rolling second are spent. Each one
  // is a step, and its units are more. The clock is read before the first
  // picture and then every 8 pictures or 64 steps: a picture takes far less
  // than a millisecond. The one that waits longest is the first, and how long
  // it did is checked at each call and each read.
  function look() {
    stage = 'look';
    let now = 0, read = -Infinity, count = 0;
    lagged(began);
    // Spent already as this call began: no need to read the clock to know.
    if (reached(LOOK_MS, began)) { stats.waited++; resume = 'budget'; return; }
    while (turn < pending.length) {
      if (steps + 1 + SAMPLE_NALS > MAX_STEPS) { limited = true; stop = stop || 'steps'; resume = 'now'; return; }
      if (count++ % 8 === 0 || steps - read >= CLOCK_EVERY) {
        now = clock();
        read = steps;
        lagged(now);
        const over = now - began > MAX_CALL_MS, full = reached(LOOK_MS, now);
        if (over) { limited = true; stop = stop || 'time'; }
        if (full) stats.waited++;
        if (over || full) { resume = full ? 'budget' : 'now'; return; }
      }
      steps++;
      const item = pending[turn];
      if (++turn > 1024 && turn * 2 > pending.length) { pending = pending.slice(turn); since = since.slice(turn); turn = 0; }
      if (item === UNSURE) { film.open = lost(film.open); film.before = lost(film.before); continue; }
      const record = records.get(item);
      if (!record) overload('behind');   // pushed out of the ring before its turn
      settle(item, record);
    }
    pending = []; since = []; turn = 0;
    const next = coming();
    if (next && next.ticks !== null) heading(next);
  }

  // The picture on its way, as far as its block was read: {ticks, simple},
  // ticks null while not even that is known. Or null.
  const coming = () => film.record || film.blocks.coming();
  // Whether one on its way may change what is shown up to until, in ticks, or
  // have the time of one of list. Of HEVC, also one whose time is not known
  // yet, and one in a block group while group is open or before (it may be
  // lost by that, whatever its time: endHevc()). One of AVC cannot be in a
  // group that is closed: its time is looked at as soon as it is known
  // (heading), and is after it, or that ends it.
  function unsettled(group, list, until) {
    const next = coming(), hevc = film.track.config.hevc === true;
    if (!next) return false;
    if (hevc && (next.ticks === null || !next.simple && (group === film.open || group === film.before))) return true;
    return next.ticks !== null && (next.ticks <= until || list.some(record => record.ticks === next.ticks));
  }

  function lagged(now) {
    const lag = now - since[turn];
    stats.maxLagMs = Math.max(stats.maxLagMs, lag);
    if (lag > MAX_LAG_MS) overload('lag');
  }

  function settle(number, record) {
    const {latest, track:{config}} = film, {ticks, key, simple} = record;
    heading(record);
    // What was pushed out takes its group with it.
    const oldest = records.keys().next().value;
    while (film.groups.length && film.groups[0].first < oldest) if (film.groups.shift() === film.open) film.open = null;
    // There are always steps left for all units a picture may have.
    const nals = {units:SAMPLE_NALS}, kind = (config.hevc ? hevcPicture : pictureKind)(config, view(record), nals);
    record.units = SAMPLE_NALS - nals.units;
    steps += record.units;
    film.latest = Math.max(latest, ticks);
    // One that is not a whole picture could hold anything, such as other
    // parameter sets. It is not searched for them.
    need(kind, 'malformed');
    if (config.hevc) { endHevc(number, Object.assign(record, kind), latest); return; }
    if (kind === 'idr') {
      need(ticks > latest, 'timing'); // and all before an IDR picture is shown before it
      film.floor = ticks;
    }
    if (kind === 'idr' && key) {
      if (film.open) film.open.until = ticks;
      film.groups.push(film.open = {first:number, count:1, base:ticks, until:null});
      return;
    }
    // One marked as a place to start, yet no IDR picture, is one among others.
    // An IDR picture without the mark is neither.
    if (kind !== 'slice' || !simple) film.open = null;
    if (film.open) film.open.count++; else records.delete(number);
  }

  // A group of HEVC runs from one entry to the next as well, but what comes right
  // after an entry may be shown before it (leading). That may need the group
  // before, so it is in none. Its time only says how long the pictures of the
  // group before are shown: until is the first time of all that follow it, and
  // whole says that no more of these can come.
  //   {first, base, until, whole, items, lost}: items are its pictures, by number
  // A group is lost once a picture of it, or one shown before the next entry,
  // could have been passed over. It gives no answer then, and the next entry
  // in a simple block begins a group that may. That is so for the open group
  // with a picture in a block group that is no entry and not leading, with the
  // one after MAX_WHOLE of them, and with an element no one knows. And for the
  // group before, while leading pictures of the entry after it may still come,
  // with a leading picture in a block group, and with an element no one knows.
  // An entry in a block group begins no group: the one before it ends there as
  // usual, and what follows up to the next entry in a simple block is in none.
  // A group that was whole before stays as it was.
  function endHevc(number, record, latest) {
    const {ticks, key, simple, entry, alone, leading} = record, {before} = film;
    need(film.entry !== null || entry, 'start');
    if (entry) {
      need(ticks > latest, 'timing'); // all before it in the file is shown before it
      if (before) before.whole = true;
      if (film.open) { film.open.until = ticks; film.open.whole = alone; }
      film.before = alone ? null : film.open;
      // Until the first picture that is not leading, one may still be shown
      // before this entry, but never before what preceded it (nor at all after IDR_N_LP).
      film.floor = film.entry === null || alone ? ticks : latest;
      film.entry = ticks;
      film.open = key && simple ? {first:number, base:ticks, until:null, whole:false, items:[number]} : null;
      if (film.open) film.groups.push(film.open); else records.delete(number);
      return;
    }
    if (leading) {
      need(ticks < film.entry && film.floor < film.entry, 'timing');
      if (before) before.until = Math.min(before.until, ticks);
      if (!simple) film.before = lost(film.before);
      records.delete(number);
      return;
    }
    need(ticks > film.entry, 'timing');
    film.floor = film.entry;
    if (before) before.whole = true;
    film.before = null;
    if (!simple || film.open && film.open.items.length >= MAX_WHOLE) film.open = lost(film.open);
    if (film.open) film.open.items.push(number); else records.delete(number);
  }
  function lost(group) {
    if (group && film.track.config.hevc) group.lost = true;
    return null;
  }

  function followFilm(from, bytes) {
    const {blocks:walk} = film, to = from + bytes.length;
    stage = 'follow';
    if (walk.over() || to <= walk.next()) return; // read again
    if (from > walk.next()) {
      // Elsewhere in the file, such as its cues. What lies between may still
      // come. If it does not, nothing after it can be used.
      stats.unsynced += bytes.length;
      adrift += bytes.length;
      if (adrift > MAX_ADRIFT) end('no-anchor');
      return;
    }
    adrift = 0;
    // What it leaves unread would be missing for ever: with no budget, or at
    // a limit of this call, it ends.
    if (reached(BUDGET_MS, began)) overload('budget');
    if (!walk.feed(bytes, walk.next() - from)) overload(stop || 'steps');
  }

  // The same for HEVC. Without a next group the end of a picture is certain if
  // the one that follows it in the count of its slices has arrived: nothing can
  // come in between. The sound of the file may say that it is late, and a player
  // may start its clock with the sound, without that delay, or move the pictures
  // by it. So the picture has to be the same one all that time before and after.
  // {group, records, pictures, begins}: what it is made of, or {reason}.
  function pickHevc(seconds) {
    const {track} = film, second = 1e9 / track.tick, margin = GUARD + 1 / second + track.delay + TINY;
    let group = null;
    for (const one of film.groups) if (one.base / second <= seconds) group = one;
    if (!group || group.lost || !film.blocks.settled()) return {reason:'missing'};
    const list = group.items.map(number => records.get(number));
    if (list.some(record => !record || record.next !== record.size)) return {reason:'missing'};
    if (!countOrder(track.config, list)) return {reason:'timing'};
    let chosen = 0, after = null;
    list.forEach((record, i) => {
      if (record.ticks / second <= seconds) { if (record.ticks >= list[chosen].ticks) chosen = i; }
      else if (!after || record.ticks < after.ticks) after = record;
    });
    if (!group.whole && !(after && after.count === list[chosen].count + 1)) return {reason:'missing'};
    if (group.until !== null && seconds >= group.until / second) return {reason:'leading'};
    const until = Math.min(after ? after.ticks : Infinity, group.until === null ? Infinity : group.until, track.length), begins = list[chosen].ticks / second, next = until / second;
    if (unsettled(group, list, until)) return {reason:'behind'};
    if (seconds >= next) return {reason:'range'};
    if (seconds - begins <= margin || next - seconds <= margin) return {reason:'boundary'};
    if (seconds - group.base / second > MAX_SPAN) return {reason:'limit'};
    // Only what the picture may need: in one layer, none that no other needs.
    const before = list.slice(0, chosen + 1), flat = before.every(record => !record.layer), wanted = before.filter((record, i) => i === chosen || !flat || !record.spare);
    const total = wanted.reduce((sum, record) => sum + record.slices, 0), nals = before.reduce((sum, record) => sum + record.units, 0);
    if (wanted.length > MAX_UNITS || total > MAX_GROUP || nals > MAX_NALS || wanted.some(record => (record.ticks - group.base) / second > MAX_SPAN)) return {reason:'limit'};
    const pictures = wanted.map(record => ({record, size:record.slices, stamp:Math.round((record.ticks - group.base) / second * 1e6)}));
    if (pictures.some(one => one.stamp > MAX_SPAN_US)) return {reason:'limit'};
    if (new Set(pictures.map(one => one.stamp)).size !== pictures.length) return {reason:'timing'};
    return {group, records:wanted, pictures, begins};
  }
  function packOf({pictures, begins}) {
    const {config} = film.track;
    return {body:packHevc(config, pictures, one => view(one.record)), pictures:pictures.length, width:config.width, height:config.height, stamp:pictures[pictures.length - 1].stamp, seconds:begins};
  }

  // The same for AVC: {group, records, total, stamps, target, begins}.
  function pickInFilm(seconds) {
    const second = 1e9 / film.track.tick, margin = GUARD + 1 / second + TINY;
    let group = null;
    for (const one of film.groups) if (one.base / second <= seconds) group = one;
    if (!group || group.until === null || !film.blocks.settled()) return {reason:'missing'};
    if (group.count > MAX_WHOLE) return {reason:'limit'};
    const list = [], times = new Set();
    let chosen = 0, next = group.until, total = 0, nals = 0;
    for (let i = 0; i < group.count; i++) {
      const record = records.get(group.first + i);
      if (!record || record.next !== record.size) return {reason:'missing'};
      if (times.has(record.ticks)) return {reason:'timing'};
      times.add(record.ticks);
      list.push(record);
      if (record.ticks / second > seconds) next = Math.min(next, record.ticks);
      else if (record.ticks >= list[chosen].ticks) chosen = i;
    }
    // Nothing is shown beyond the end the file declares.
    next = Math.min(next, film.track.length);
    if (unsettled(group, list, next)) return {reason:'behind'};
    if (seconds >= next / second) return {reason:'range'};
    const begins = list[chosen].ticks / second;
    if (seconds - begins <= margin || next / second - seconds <= margin) return {reason:'boundary'};
    const wanted = list.slice(0, chosen + 1);
    for (const record of wanted) { total += record.size; nals += record.units; }
    if (wanted.length > MAX_UNITS || total > MAX_GROUP || nals > MAX_NALS) return {reason:'limit'};
    const stamp = record => Math.round(record.ticks / second * 1e6), stamps = wanted.map(stamp);
    if (new Set(stamps).size !== stamps.length) return {reason:'timing'}; // finer than a microsecond
    return {group, records:wanted, total, stamps, target:stamp(list[chosen]), begins};
  }
  function loadOf({records:wanted, total, stamps, target, begins}) {
    const data = Buffer.allocUnsafeSlow(total), units = [];
    let at = 0;
    wanted.forEach((record, i) => {
      load(record, data, at);
      units.push({size:record.size, stamp:stamps[i], key:!i});
      at += record.size;
    });
    return answerWith(film.track.config, units, data, target, begins);
  }

  // ---- limits

  // MP4: what goes by while it rests is missing, and samples are found again
  // by the index.
  function account(started) {
    const now = seen = clock(), took = now - started;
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
    seen = began = clock();
    if (born === null) born = began;
    if (began < restUntil) return;
    steps = 0;
    try { call(); } catch (error) { end(error.reason || 'error'); }
    account(began);
  }

  // Matroska: what was spent in the rolling second of the relay, without the
  // call that is running. A part goes once its end is a second ago, never
  // before. A clock that went back keeps what it had.
  const index = part => (part % SLOTS + SLOTS) % SLOTS;
  function roll(now) {
    const b = budget, at = Math.floor(now / SLOT_MS);
    if (!(at > b.slot)) return;
    if (at - b.slot >= SLOTS) { b.rolling.fill(0); b.extras.fill(0); } else for (let i = b.slot + 1; i <= at; i++) b.rolling[index(i)] = b.extras[index(i)] = 0;
    b.slot = at;
    b.total = b.extra = 0;
    for (let i = 0; i < SLOTS; i++) { b.total += b.rolling[i]; b.extra += b.extras[i]; }
  }
  // EXTRA_MS while the extra of the start is on at now, else 0. Once off, at
  // its end or at a clock that went back (see call()), it is off for the
  // relay for good.
  function extraAt(now) {
    const b = budget;
    if (b.over || b.until === null) return 0;
    if (now >= b.until) { b.over = true; return 0; }
    return EXTRA_MS;
  }
  // The second at now. While the extra is on all of it counts, after it what
  // counted as extra does not.
  function rolled(now) {
    roll(now);
    return extraAt(now) ? budget.total : Math.max(0, budget.total - budget.extra);
  }
  // Of this call up to now, what counts as the extra: what came before its
  // end, as far as the second has room for it.
  function extraOf(now) {
    return callExtra ? Math.min(Math.max(0, Math.min(now, budget.until) - began), Math.max(0, EXTRA_MS - budget.extra)) : 0;
  }
  // Whether the second and this call up to now come to limit, and with the
  // extra on at now to limit + EXTRA_MS. After its end, the part of this call
  // that counts as extra counts no more, and the rest does.
  function reached(limit, now) {
    const window = rolled(now), on = extraAt(now);
    return window + Math.max(0, now - began) - (on ? 0 : extraOf(now)) >= limit + on;
  }
  // In how many ms no more than RESUME_MS of the second will be left, if
  // nothing is added.
  function untilRoom(now) {
    const on = extraAt(now), room = RESUME_MS + on, {rolling, extras} = budget;
    let sum = rolled(now);
    for (let part = budget.slot - SLOTS + 1; sum > room && part <= budget.slot; part++) {
      sum -= on ? rolling[index(part)] : rolling[index(part)] - extras[index(part)];
      if (sum <= room) return (part + SLOTS) * SLOT_MS - now;
    }
    return 0;
  }
  // What a call took, counted in the part of its end: of what came before the
  // end of the extra, as that first, as far as the second has room for it.
  function charge(now, took) {
    roll(now);
    const b = budget, part = index(b.slot), more = Math.min(took, extraOf(now));
    b.rolling[part] += took;
    b.total += took;
    b.extras[part] += more;
    b.extra += more;
    stats.extraMs += more;
  }

  // One call of Matroska work: the header, following what arrived, or looking
  // at pictures. Each has its own steps and 8 ms, and all of them share the
  // rolling second. What it took is counted at its end, and only then is the
  // end of the capture told, or that the header was read. A call that did all
  // of its work and only then is found to be over 8 ms, or over the budget, is
  // slow, not the end. Until the rolling second has room again, pictures wait
  // to be looked at, and what cannot wait ends it.
  function call(work) {
    seen = began = clock();
    if (born === null) born = began;
    // A clock behind the end of an earlier call of the relay went back. Within
    // a call the time it began is behind what it read since, and that is no
    // reason.
    if (began < budget.latest) budget.over = true;
    if (budget.until === null && !budget.over && arriving !== null) budget.until = began + STARTUP_MS;
    callExtra = extraAt(began);
    steps = 0;
    limited = false;
    stop = null;
    resume = null;
    copied = 0;
    stage = null;
    working = true;
    try {
      work();
      if (!ended && film && turn < pending.length) look();
    } catch (error) { end(error.reason || 'error'); }
    working = false;
    const now = seen = clock(), took = now - began;
    budget.latest = Math.max(budget.latest, began, now);
    if (setting) stats.setupMs = Math.max(stats.setupMs, took);
    setting = false;
    if (took > MAX_CALL_MS) stats.slow++;
    if (limited || took > MAX_CALL_MS) stats.limited++;
    if (stop === 'steps') stats.stepped++;
    stats.cpuMs += took;
    stats.maxMs = Math.max(stats.maxMs, took);
    stats.lastMs = took;
    stats.lastSteps = steps;
    charge(now, took);
    stats.windowMs = rolled(now);
    if (closing !== null) { const reason = closing; closing = null; finish(reason); return; }
    if (ended) return;
    if (ready && whenSet) { const told = whenSet; whenSet = null; told(); }
    later(now);
  }

  function unwait() {
    if (!waiting) return;
    const handle = waiting;
    waiting = null;
    try { undefer(handle); } catch (_) { /* gone either way */ }
  }

  // The one call to come: of the header, or for the pictures that wait. It is
  // decided once what this call took is counted. At once if this one only ran
  // out of steps or time, and the rolling second, with it, still has room for
  // that work, else once no more than RESUME_MS of it are spent. One that is to
  // come is kept if it comes then, or later, and replaced if it would come
  // too soon. Nothing else is done in it, and it is canceled at the end, or
  // once nothing is left for it.
  function later(now) {
    if (ended || (film ? turn === pending.length : resume === null)) { unwait(); return; }
    if (resume === null) return;
    const soon = resume === 'now' && rolled(now) < (film ? LOOK_MS : BUDGET_MS) + extraAt(now);
    if (resume === 'now' && !soon) stats.waited++;
    const ms = soon ? 0 : Math.max(1, Math.ceil(untilRoom(now))), at = now + ms;
    if (waiting && (soon ? waitingNow : !waitingNow && waitingAt >= at)) return;
    unwait();
    waitingNow = soon;
    waitingAt = at;
    waiting = defer(() => {
      waiting = null;
      if (ended) return;
      stats.deferred++;
      call(film ? nothing : again);
    }, ms);
  }
  function nothing() {}
  function again() { setUp(false); }

  // Bytes [from, from + bytes.length) went to native playback. Never throws.
  function observe(from, bytes) {
    if (ended || !bytes.length) return;
    stats.calls++;
    stats.bytes += bytes.length;
    if (matroska) {
      arriving = bytes;
      arrivingAt = from;
      try { call(follows); } finally { arriving = null; }
      return;
    }
    work(() => {
      if (!ready) locate(from, bytes);
      if (ready) { keep(from, bytes); return; }
      pass(from, bytes);
      begin();
    });
  }

  // A header that ran out of time gets its last try now: these bytes cannot
  // wait for it. Nothing keeps them once this call is over.
  function follows() {
    if (!film) { unwait(); setUp(true); }
    if (film) followFilm(arrivingAt, arriving);
  }

  // Bytes are on their way to native playback and will be observed once they
  // got there. The index may be whole by now. Never throws.
  function prepare() {
    if (!ended && !ready && !reading && !matroska) work(begin);
  }

  // Reads the index as soon as the relay has all of it.
  function begin() {
    if (reading || ended) return;
    const index = options.index();
    if (index.state === 'none') { beginLate(); return; }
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

  // Of a file that was opened without its index. The answer comes at once if
  // it is known already. Its media lies where it is said to (provedBy).
  function beginLate() {
    late = options.late ? options.late() : null;
    if (!late) { end('no-index'); return; }
    reading = true;
    late.wait(found => {
      if (ended) return;
      if (!found.track) { end(found.reason); return; }
      track = found.track;
      place = found.place;
      ready = true;
      measure();
    });
  }

  // ---- one picture

  // Everything needed to decode the picture shown at a time on the player's
  // clock: {config, units:[{size, stamp, key}], data, target, seconds}, in
  // decoding order and in memory of its own. Otherwise {reason}: ended,
  // pending (nothing could be kept yet), undelivered, range, boundary, timing,
  // missing, limit or malformed. For HEVC it is {body, pictures, width, height,
  // stamp, seconds} instead, see packHevc(), or also leading: the picture
  // comes right after a place to start and is shown before it.
  //
  // undelivered: the relay read all that a picture rests on besides its own
  // video from one answer, but the player does not have all of it. That is all
  // up to the media data of an MP4, the header of that box included, and up to
  // the first cluster of a Matroska file.
  const undelivered = () => alone && !(options.through() >= (film ? film.track.first : place.start));
  //
  // Of a Matroska file, pictures that wait are looked at first, as far as the
  // limits of one call allow. behind: some still wait, and any of them could
  // tell that what came before is not what it seemed.
  function take(seconds) {
    catchUp();
    given = null;
    const answer = ended ? {reason:'ended'} : !ready ? {reason:'pending'} : undelivered() ? {reason:'undelivered'} : film && turn < pending.length ? {reason:'behind'} :
      film ? fromFilm(seconds) : find(seconds);
    if (answer.reason) stats.misses++; else stats.hits++;
    return answer;
  }
  function catchUp() { if (matroska && film && !ended && turn < pending.length) call(nothing); }
  const pick = seconds => (film.track.config.hevc ? pickHevc : pickInFilm)(seconds);
  function fromFilm(seconds) {
    const picked = pick(seconds);
    if (picked.reason) return picked;
    const answer = (film.track.config.hevc ? packOf : loadOf)(picked);
    given = {seconds, group:picked.group, records:picked.records};
    return answer;
  }

  // Why the last answer counts no more, or null: the end, pictures that wait
  // (behind), or of Matroska what arrived after it, such as a picture of the
  // same time, which makes the same question have another answer or none: the
  // reason of that, or timing. It has to be made of the very same pictures,
  // from the same group. Its bytes are not looked at again, nor put together.
  function lapsed() {
    catchUp();
    if (ended) return 'ended';
    if (!film) return null;
    if (turn < pending.length) return 'behind';
    if (!given) return null;
    const {seconds, group, records:before} = given, again = pick(seconds);
    if (again.reason) return again.reason;
    return again.group === group && again.records.length === before.length && again.records.every((record, i) => record === before[i]) ? null : 'timing';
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
    return answerWith(track.config, units, data, track.stamp(shown.sample), shown.seconds);
  }

  function answerWith({codec, description, width, height}, units, data, target, seconds) {
    return {codec, description, width, height, units, data, target, seconds};
  }

  // What became of the work, for a look at it on a TV: fixed words and whole
  // numbers, milliseconds rounded up, as of the end of the last call, the one
  // that ended it included. Never an address, a time of the film or any of
  // its bytes. Only of Matroska, and only once it began to work (null
  // otherwise). stage and limit say where a Matroska capture ended (null if
  // not in its own work, such as by a reset or a stop) and, for 'load', which
  // limit it was: steps, time (of a call, or of the header after every try),
  // budget (of the rolling second), lag, pending or behind (pictures that
  // waited too long, too many, or were pushed out of the ring first).
  function summary() {
    if (!matroska || born === null) return null;
    const ms = value => Math.min(1e7, Math.max(0, Math.ceil(value))), count = value => Math.min(1e9, value);
    const out = {stage:endStage, limit:endLimit, ageMs:ms(seen - born)};
    for (const name of ['calls', 'limited', 'slow', 'stepped', 'waited', 'deferred', 'setups', 'maxPending', 'kept']) out[name] = count(stats[name]);
    for (const name of ['cpuMs', 'maxMs', 'setupMs', 'maxLagMs', 'lastMs']) out[name] = ms(stats[name]);
    out.lastSteps = count(stats.lastSteps);
    out.windowMs = ms(stats.windowMs);
    out.extraMs = ms(stats.extraMs);
    return out;
  }

  if (options.container !== 'mp4' && options.container !== 'mkv') end('container');
  else if (options.single !== true && !(alone = !!options.sole && options.sole() === true)) end('no-validator'); // two copies could not be told apart
  else if (matroska) call(again); // its limits hold for this as well
  else begin();

  return {
    observe,
    prepare,
    take,
    // The origin broke off under native playback, or answered from another
    // address ('resource'), or playback is about to get bytes of a second
    // answer where one was all the proof there is. It is over: what follows is never joined to what
    // came before, and nothing of that is given out.
    reset(reason = 'reset') {
      if (ended) return;
      stats.resets++;
      end(reason);
    },
    stop() { end('stopped'); },
    // Whether what was given out last still counts, once all that waits was
    // looked at as far as the limits allow, and why not. That may end it.
    lapsed,
    current:() => !lapsed(),
    // Whether pictures have to be decoded elsewhere. Known once the header
    // was read: set(told) calls told then, at once if it was, never if it ends
    // first.
    remote:() => !!film && film.track.config.hevc === true,
    set(told) { if (ended) return; if (ready || !matroska) told(); else whenSet = told; },
    stats:() => Object.assign({}, stats, {memory:memory(), samples:records.size, ready, active:!ended, pending:pending.length - turn}),
    summary
  };
}

// The numbers of the rolling second of one relay, for all of its Matroska
// captures: what each part holds and how much of it is the extra of the start,
// their sums, and when that ends (null until the first bytes of the film are
// followed), whether it is over, and the latest clock it saw. No byte of the
// film, no address, nothing else.
function createBudget() {
  return {rolling:new Float64Array(SLOTS), extras:new Float64Array(SLOTS), slot:-Infinity, total:0, extra:0, until:null, over:false, latest:-Infinity};
}
const isBudget = b => !!b && typeof b === 'object' && b.rolling instanceof Float64Array && b.rolling.length === SLOTS && b.extras instanceof Float64Array && b.extras.length === SLOTS;

module.exports = {createFrameCapture, createBudget};
