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
// shown is certain only once the next IDR picture has arrived whole.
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
const MAX_READ_MS = 10000;            // from the whole index to a usable track
const MAX_ADRIFT = 8 * BLOCK;         // bytes passed over without finding the media data, or the next Matroska block
const MAX_WHOLE = 1024;               // pictures of a whole Matroska group
// Matroska rounds or cuts times to its tick, a millisecond for most files, and
// the player's clock is rounded as well. This close to a change of picture, the
// very start included, either one could be on screen. See GUARD in avc-track.js.
const GUARD = 0.0005, TINY = 1e-9;

// options: container, header (of a Matroska file, as the relay holds it), single (every byte of this relay, the index included,
// comes from the same address with the same strong ETag), sole() (asked if that is not so: whether the index and every byte that
// native playback ever got came with one answer of the origin. reset() is called before that ends), through() (for that: how far
// native playback has the file without a gap from its first byte on), index() ({state: 'none', 'partial' or
// 'whole', bytes (all of its length in any state), mediaData}), total, held()
// (pieces of the file in memory), detach() (called once, first, however this
// ends), onEnd(reason), late() (the late index, if index() says 'none'), hevc (whether a Matroska file may hold that).
function createFrameCapture(options) {
  const clock = options.now || (() => { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; });
  const capacity = options.capacity || MAX_KEPT; // tests only
  const matroska = options.container === 'mkv';
  // Numbers only: no address, position or content.
  const stats = {calls:0, bytes:0, kept:0, keptBytes:0, evicted:0, oversized:0, unsynced:0, resets:0,
    limited:0, rests:0, cpuMs:0, maxMs:0, maxMemory:0, hits:0, misses:0};
  let alone = false;                  // one answer is all the proof there is
  let ended = false, reading = false, readBy = 0, track = null, late = null, adrift = 0;
  let follow = null, place = null, ready = false; // the way to the media data, where it is, and whether both fit
  let blocks = [], head = 0;          // the ring, and how much was ever reserved in it
  let records = new Map();            // sample -> {at, next, size}, oldest first. Of Matroska also {ticks, key, simple, units}, of HEVC what hevcPicture() says too
  let film = null;                    // the Matroska file: {track, blocks, groups, open, latest, count, record}
  let steps = 0, began = 0, limited = false;
  let spent = 0, spentSince = 0, restUntil = 0;

  function end(reason) {
    if (ended) return;
    ended = true;
    ready = false;
    track = follow = place = late = film = null;
    blocks = []; records = new Map();
    try { if (options.detach) options.detach(); } catch (_) { /* it is over either way */ }
    try { if (options.onEnd) options.onEnd(reason); } catch (_) { /* no one is left to tell */ }
  }

  const memory = () => blocks.reduce((sum, block) => sum + (block ? block.length : 0), 0) + (track ? track.memory : 0) + (late ? late.memory() : 0);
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
    if (++steps >= MAX_STEPS || steps % CLOCK_EVERY === 0 && clock() - began > MAX_CALL_MS) limited = true;
    return limited;
  }

  // The units of a Matroska picture count as steps as well.
  function walked(units) { while (units-- > 0) exhausted(); }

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

  // A group runs from one IDR picture up to the next. It is open until that
  // one has arrived whole. {first, count, base, until}: its first picture and
  // their number, in decoding order, and its times in ticks, until being null
  // while it is open and for good if something in it was not plain.
  function openFilm(header) {
    const {track:found, reason} = readMkvVideo(header, options.total, exhausted, options.hevc === true);
    if (!found) { end(reason); return; }
    film = {track:found, groups:[], open:null, latest:-1, floor:-1, count:0, record:null, entry:null, before:null, blocks:followVideo(found, {
      exhausted, picture:beginPicture, part:(bytes, from, to) => {
        const {record} = film;
        store(record.at + record.next, bytes, from, to);
        record.next += to - from;
      }, whole:endPicture,
      unsure:() => { film.open = film.before = null; }
    })};
    ready = true;
  }

  // Every picture is stored, since every one is looked at. It stays only as
  // part of an open group.
  function beginPicture(ticks, key, size, simple) {
    const {latest, floor, track:{length}} = film;
    need(latest >= 0 || ticks === 0, 'start');
    // A file that begins with another kind of block has mostly those.
    need(latest >= 0 || simple, 'blocks');
    // All that follows an IDR picture is shown after it, whatever became of its
    // group since: a later one that is not could lie within a group that is
    // closed. And nothing begins after the end the file declares.
    need(ticks > floor && ticks <= length, 'timing');
    if (size > Math.min(MAX_SAMPLE, capacity)) stats.oversized++;
    need(!stats.oversized, 'oversized');
    film.record = Object.assign(reserve(film.count++, size), {ticks, key, simple});
    // What was pushed out takes its group with it.
    const oldest = records.keys().next().value;
    while (film.groups.length && film.groups[0].first < oldest) if (film.groups.shift() === film.open) film.open = null;
  }

  function endPicture() {
    const {record, latest, track:{config}} = film, {ticks, key, simple} = record, number = film.count - 1;
    // No more units than this call has steps left. If that was too few, or the
    // time is up, it ends here, even if no byte is left to look at.
    const most = Math.min(SAMPLE_NALS, MAX_STEPS - steps), nals = {units:most}, kind = (config.hevc ? hevcPicture : pictureKind)(config, view(record), nals);
    film.record = null;
    record.units = most - nals.units;
    walked(record.units);
    need(!limited, 'load');
    film.latest = Math.max(latest, ticks);
    stats.kept++;
    stats.keptBytes += record.size;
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
  //   {first, base, until, whole, items}: items are its pictures, by number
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
      records.delete(number);
      return;
    }
    need(ticks > film.entry, 'timing');
    film.floor = film.entry;
    if (before) before.whole = true;
    film.before = null;
    if (!simple || film.open && film.open.items.length >= MAX_WHOLE) film.open = null;
    if (film.open) film.open.items.push(number); else records.delete(number);
  }

  function followFilm(from, bytes) {
    const {blocks:walk} = film, to = from + bytes.length;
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
    // What it leaves unread would be missing for ever.
    if (!walk.feed(bytes.subarray(walk.next() - from))) end('load');
  }

  // The same for HEVC. Without a next group the end of a picture is certain if
  // the one that follows it in the count of its slices has arrived: nothing can
  // come in between. The sound of the file may say that it is late, and a player
  // may start its clock with the sound, without that delay, or move the pictures
  // by it. So the picture has to be the same one all that time before and after.
  function findHevc(seconds) {
    const {track} = film, second = 1e9 / track.tick, margin = GUARD + 1 / second + track.delay + TINY;
    let group = null;
    for (const one of film.groups) if (one.base / second <= seconds) group = one;
    if (!group || !film.blocks.settled()) return {reason:'missing'};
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
    const begins = list[chosen].ticks / second, next = Math.min(after ? after.ticks : Infinity, group.until === null ? Infinity : group.until, track.length) / second;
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
    const {width, height} = track.config;
    return {body:packHevc(track.config, pictures, one => view(one.record)), pictures:pictures.length, width, height, stamp:pictures[pictures.length - 1].stamp, seconds:begins};
  }

  function findInFilm(seconds) {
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
    if (seconds >= next / second) return {reason:'range'};
    const begins = list[chosen].ticks / second;
    if (seconds - begins <= margin || next / second - seconds <= margin) return {reason:'boundary'};
    const wanted = list.slice(0, chosen + 1);
    for (const record of wanted) { total += record.size; nals += record.units; }
    if (wanted.length > MAX_UNITS || total > MAX_GROUP || nals > MAX_NALS) return {reason:'limit'};
    const data = Buffer.allocUnsafeSlow(total), units = [], stamp = record => Math.round(record.ticks / second * 1e6);
    let at = 0;
    for (const record of wanted) {
      load(record, data, at);
      units.push({size:record.size, stamp:stamp(record), key:!units.length});
      at += record.size;
    }
    if (new Set(units.map(unit => unit.stamp)).size !== units.length) return {reason:'timing'}; // finer than a microsecond
    return answerWith(film.track.config, units, data, stamp(list[chosen]), begins);
  }

  // ---- limits

  function account(started) {
    // For Matroska the limit of a call, and of reading the header at each arm,
    // holds however few its steps were. There
    // is no way back in, so a busy device loses pictures rather than time.
    const now = clock(), took = now - started, slow = matroska && took > MAX_CALL_MS;
    if (limited || slow) stats.limited++;
    limited = false;
    stats.cpuMs += took;
    stats.maxMs = Math.max(stats.maxMs, took);
    if (now - spentSince >= BUDGET_EVERY) { spentSince = now; spent = 0; }
    spent += took;
    measure();
    if (slow) { end('load'); return; }
    if (spent <= BUDGET_MS || ended) return;
    if (matroska) { end('load'); return; } // no way back in after a rest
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
      if (film) { followFilm(from, bytes); return; }
      if (!ready) locate(from, bytes);
      if (ready) { keep(from, bytes); return; }
      pass(from, bytes);
      begin();
    });
  }

  // Bytes are on their way to native playback and will be observed once they
  // got there. The index may be whole by now. Never throws.
  function prepare() {
    if (!ended && !ready && !reading) work(begin);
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
  function take(seconds) {
    const answer = ended ? {reason:'ended'} : !ready ? {reason:'pending'} : undelivered() ? {reason:'undelivered'} : film ? film.track.config.hevc ? findHevc(seconds) : findInFilm(seconds) : find(seconds);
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
    return answerWith(track.config, units, data, track.stamp(shown.sample), shown.seconds);
  }

  function answerWith({codec, description, width, height}, units, data, target, seconds) {
    return {codec, description, width, height, units, data, target, seconds};
  }

  if (options.container !== 'mp4' && options.container !== 'mkv') end('container');
  else if (options.single !== true && !(alone = !!options.sole && options.sole() === true)) end('no-validator'); // two copies could not be told apart
  else if (matroska) work(() => openFilm(options.header)); // its limits hold for this as well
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
    // Whether pictures have to be decoded elsewhere. Known from the start.
    remote:() => !!film && film.track.config.hevc === true,
    stats:() => Object.assign({}, stats, {memory:memory(), samples:records.size, ready, active:!ended})
  };
}

module.exports = {createFrameCapture};
