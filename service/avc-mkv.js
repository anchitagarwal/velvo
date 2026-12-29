/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Reads the sole video track of a Matroska file from the header the relay
// already holds, and follows its blocks from the first cluster on, for
// frame-capture.js. Like avc-track.js it accepts one narrow, checkable case
// (clear, progressive H.264 with square pixels, on a timeline that starts at
// zero) and names the first reason to refuse anything else. HEVC only if the
// caller asks for it (hevc-track.js). It requests nothing.
//
// There is no list of samples here. What a picture is, and when it is shown,
// is known only from the elements in between. So they are followed one by one,
// by the sizes they declare, from the one cluster the header leads to. Bytes
// are never searched for something that looks like a start, and a place that
// was not seen is never skipped.

const {head, ID, mkv} = require('./aac-track');
const {readConfig} = require('./avc-track');
const {readHevcConfig} = require('./hevc-track');
const {need, uint, float} = mkv;

const V = {
  READ_VERSION:0x42f7, MAX_ID:0x42f2, MAX_SIZE:0x42f3, DOCTYPE_READ:0x4285,
  SEEK:0x4dbb, SEEK_ID:0x53ab, SEEK_POSITION:0x53ac, EDITION:0x45b9, ORDERED:0x45dd,
  ENABLED:0xb9, ADDITIONS:0x55ee, PREROLL:0x56bb, VIDEO:0xe0,
  INTERLACED:0x9a, FIELD_ORDER:0x9d, STEREO:0x53b8, ALPHA:0x53c0, WIDTH:0xb0, HEIGHT:0xba, SHOWN_WIDTH:0x54b0, SHOWN_HEIGHT:0x54ba, SHOWN_UNIT:0x54b2,
  POSITION:0xa7, PREVIOUS:0xab, SILENT:0x5854, ENCRYPTED:0xaf, LENGTH:0x4489
};
// Info that joins this file to others or to another timeline.
const LINKS = [0x3cb923, 0x3c83ab, 0x3eb923, 0x3e83bb, 0x6924];
// All that the entry of the video track may say. Beside the fields read below:
// UID, default, forced and other flags, lacing, caches, duration of a picture,
// name, languages and the name of the codec. Anything else, such as another
// track to combine it with, may change what is on screen.
const ENTRY = [ID.NUMBER, ID.TYPE, ID.CODEC, ID.PRIVATE, ID.ENCODINGS, ID.TRACK_SCALE, ID.TRACK_OFFSET, ID.DELAY, ID.VOID, ID.CRC, V.ENABLED, V.ADDITIONS, V.PREROLL, V.VIDEO,
  0x73c5, 0x88, 0x55aa, 0x55ab, 0x55ac, 0x55ad, 0x55ae, 0x55af, 0x9c, 0x6de7, 0x6df8, 0x23e383, 0x536e, 0x22b59c, 0x22b59d, 0x258688, 0xaa];
const CROPS = [0x54aa, 0x54bb, 0x54cc, 0x54dd];
// The same for its picture: also the way to scale it, its colours and rate.
const PICTURE = [V.INTERLACED, V.FIELD_ORDER, V.STEREO, V.ALPHA, V.WIDTH, V.HEIGHT, V.SHOWN_WIDTH, V.SHOWN_HEIGHT, V.SHOWN_UNIT, ...CROPS, ID.VOID, ID.CRC, 0x54b3, 0x55b0, 0x2383e3];
const VIDEO = 1, SOUND = 2, OTHERS = [SOUND, 17, 33]; // subtitles and metadata, passed over like sound
// What a block group may say about a picture without changing it, or how the
// next ones have to be decoded: duration, references, priority.
const ABOUT = [0x9b, 0xfb, 0xfa, ID.VOID, ID.CRC];
const AVC = Buffer.from('V_MPEG4/ISO/AVC', 'latin1'), HEVC = Buffer.from('V_MPEGH/ISO/HEVC', 'latin1'), MATROSKA = Buffer.from('matroska', 'latin1');
const BEFORE = [ID.SEEK_HEAD, ID.INFO, ID.TRACKS, ID.TAGS, ID.CHAPTERS, ID.ATTACHMENTS, ID.CUES, ID.VOID, ID.CRC];
// A further seek head could lead to chapters or tracks no one looked at.
const AFTER = [ID.CLUSTER, ID.CUES, ID.TAGS, ID.ATTACHMENTS, ID.VOID, ID.CRC];
const SOUGHT = [ID.INFO, ID.TRACKS, ID.CHAPTERS, ID.CLUSTER, ID.CUES, ID.TAGS, ID.ATTACHMENTS]; // the same for what a seek head may name
const MAX_TICK = 1000000;              // ns. Coarser ones cannot tell pictures apart
// Seconds that the sound may be late by its own account, with HEVC. Players
// differ in what they make of that. frame-capture.js takes a picture only if it
// is the right one either way, which half a picture at 24 a second rules out.
const MAX_DELAY = 0.02;
const HEADER = 32;                     // more than the header of any element and block takes
// The same lists as sets, for each element that is followed.
const AFTER_SET = new Set(AFTER), ABOUT_SET = new Set(ABOUT), KNOWN = new Set([V.POSITION, V.PREVIOUS, ID.VOID, ID.CRC]);
const ELSEWHERE = new Set([ID.BLOCK, ID.SIMPLE, ID.GROUP, V.ENCRYPTED, V.SILENT, ID.CLUSTER, ID.CUES, ID.SEEK_HEAD, ID.INFO, ID.TRACKS, ID.TAGS, ID.CHAPTERS, ID.ATTACHMENTS, ID.EBML, ID.SEGMENT]);

// ---- the header
//
// step() is called for each element of it, at any depth, and throws once this
// has taken too long: the header holds up playback like any other work.

// The elements in a part of the header, also by their id: null for one that is
// there more than once.
function elements(bytes, start, end, reason, step) {
  const list = [];
  list.found = new Map();
  while (start < end) {
    step();
    const h = head(bytes, start, end);
    need(h && !h.unknown && h.size <= end - start - h.length, reason);
    const item = {id:h.id, start:start + h.length, end:start + h.length + h.size};
    list.push(item);
    list.found.set(h.id, list.found.has(h.id) ? null : item);
    start = item.end;
  }
  return list;
}

function one(list, id, reason) {
  const item = list.found.get(id);
  need(item !== null, reason);
  return item;
}

function same(bytes, item, wanted) { return !!item && bytes.subarray(item.start, item.end).equals(wanted); }

function number(bytes, list, id, missing, reason) {
  const item = one(list, id, reason);
  return item && item.end > item.start ? uint(bytes, item, reason) : missing;
}

function readVideo(bytes, entry, step, hevc) {
  need(!one(entry, ID.ENCODINGS, 'encoding'), 'encoding');
  need(hevc || same(bytes, one(entry, ID.CODEC, 'codec'), AVC), 'codec');
  need(number(bytes, entry, V.ENABLED, 1, 'layout') === 1, 'video-tracks');
  need(entry.every(item => ENTRY.includes(item.id)) && !number(bytes, entry, V.ADDITIONS, 0, 'codec'), 'codec');
  need(!number(bytes, entry, V.PREROLL, 0, 'edits'), 'edits');
  const setup = one(entry, ID.PRIVATE, 'config'), shape = one(entry, V.VIDEO, 'config');
  need(setup && shape, 'config');
  const config = (hevc ? readHevcConfig : readConfig)(bytes, setup), list = elements(bytes, shape.start, shape.end, 'config', step);
  const field = (id, missing) => number(bytes, list, id, missing, 'config');
  need(list.every(item => PICTURE.includes(item.id)), 'rotation'); // a projection turns it, and what is unknown might
  need([0, 2].includes(field(V.INTERLACED, 0)) && [0, 2].includes(field(V.FIELD_ORDER, 2)), 'interlaced');
  need(!field(V.STEREO, 0) && !field(V.ALPHA, 0), 'codec');
  const width = field(V.WIDTH, 0), height = field(V.HEIGHT, 0);
  need(width === config.width && height === config.height && CROPS.every(id => !field(id, 0)), 'dimensions');
  // Pixels, centimeters, inches or a ratio: all of them give the shape. An
  // unknown unit says nothing, which is fine as long as no numbers come with it.
  const unit = field(V.SHOWN_UNIT, 0), wide = field(V.SHOWN_WIDTH, 0), high = field(V.SHOWN_HEIGHT, 0);
  if (unit === 4) need(!wide && !high, 'anamorphic');
  else need(unit < 4 && (unit === 0 || wide > 0 && high > 0) && (wide || width) * height === (high || height) * width, 'anamorphic');
  return config;
}

function readTracks(bytes, item, step, wanted) {
  const list = elements(bytes, item.start, item.end, 'layout', step);
  need(list.every(one => [ID.ENTRY, ID.VOID, ID.CRC].includes(one.id)), 'layout');
  const entries = list.filter(one => one.id === ID.ENTRY).map(one => elements(bytes, one.start, one.end, 'layout', step));
  // Blocks name their track by number only, so every number must be its own.
  const numbers = entries.map(entry => number(bytes, entry, ID.NUMBER, 0, 'layout')), types = entries.map(entry => number(bytes, entry, ID.TYPE, 0, 'layout'));
  const own = new Set(numbers);
  need(own.size === numbers.length && !own.has(0), 'layout');
  need(types.filter(type => type === VIDEO).length === 1 && types.every(type => type === VIDEO || OTHERS.includes(type)), 'video-tracks');
  const video = types.indexOf(VIDEO), hevc = wanted && same(bytes, one(entries[video], ID.CODEC, 'codec'), HEVC);
  // A delay, offset or scale of any track may move the zero of the player's
  // clock, and players differ in whether it does. Only a small delay of sound
  // is allowed for, and only with HEVC: the longest one there is.
  let delay = 0;
  for (const [i, entry] of entries.entries()) {
    step();
    const own = number(bytes, entry, ID.DELAY, 0, 'edits') / 1e9;
    need(!one(entry, ID.TRACK_OFFSET, 'edits') && (!own || hevc && types[i] === SOUND && own <= MAX_DELAY), 'edits');
    delay = Math.max(delay, own);
    const scale = one(entry, ID.TRACK_SCALE, 'timing');
    need(!scale || float(bytes, scale, 'timing') === 1, 'timing');
  }
  return {config:readVideo(bytes, entries[video], step, hevc), delay, number:numbers[video], numbers:own, sounds:numbers.filter((_, i) => types[i] === SOUND)};
}

function readHeader(bytes, total, step, hevc) {
  step();
  const ebml = head(bytes, 0, bytes.length);
  need(ebml && ebml.id === ID.EBML && !ebml.unknown && ebml.length + ebml.size < bytes.length, 'layout');
  let at = ebml.length + ebml.size, segment;
  const kind = elements(bytes, ebml.length, at, 'layout', step);
  need(same(bytes, one(kind, ID.DOCTYPE, 'layout'), MATROSKA) && number(bytes, kind, V.READ_VERSION, 1, 'layout') === 1 && number(bytes, kind, V.DOCTYPE_READ, 1, 'layout') <= 4 &&
    number(bytes, kind, V.MAX_ID, 4, 'layout') <= 4 && number(bytes, kind, V.MAX_SIZE, 8, 'layout') <= 8, 'layout');
  for (;;) {
    step();
    segment = head(bytes, at, bytes.length);
    need(segment, 'layout');
    at += segment.length;
    if (segment.id !== ID.VOID) break;
    need(!segment.unknown, 'layout');
    at += segment.size;
  }
  need(segment.id === ID.SEGMENT, 'layout');
  const start = at, end = segment.unknown ? total : at + segment.size, places = new Map(), seeks = [];
  need(end <= total, 'layout');
  let tick = null, tracks = null, first = null, length = Infinity;
  while (first === null) {
    need(at < end, 'layout');
    step();
    const h = head(bytes, at, Math.min(bytes.length, end)), offset = at;
    need(h !== false, 'layout');
    need(h, 'no-index');
    const from = at + h.length, to = from + h.size;
    need(!h.unknown, 'unknown-size');
    need(to <= end, 'layout');
    if (h.id === ID.CLUSTER) { first = offset; break; }
    need(BEFORE.includes(h.id), 'layout');
    if ([ID.INFO, ID.TRACKS, ID.SEEK_HEAD, ID.CHAPTERS].includes(h.id)) {
      need(to <= bytes.length, 'no-index');
      need(h.id === ID.SEEK_HEAD || !places.has(h.id), 'layout');
      places.set(h.id, offset);
      if (h.id === ID.TRACKS) tracks = readTracks(bytes, {start:from, end:to}, step, hevc);
      else {
        const list = elements(bytes, from, to, 'layout', step);
        if (h.id === ID.INFO) {
          need(!list.some(item => LINKS.includes(item.id)), 'edits');
          tick = number(bytes, list, ID.SCALE, MAX_TICK, 'timing');
          const stated = one(list, V.LENGTH, 'timing');
          if (stated) length = float(bytes, stated, 'timing');
          need(!stated || length > 0 && Number.isFinite(length), 'timing');
        } else if (h.id === ID.SEEK_HEAD) seeks.push(...list.filter(item => item.id === V.SEEK));
        else for (const edition of list) if (edition.id === V.EDITION) need(!number(bytes, elements(bytes, edition.start, edition.end, 'layout', step), V.ORDERED, 0, 'edits'), 'edits');
      }
    }
    at = to;
  }
  need(tracks && tick !== null, 'no-index');
  need(tick > 0 && tick <= MAX_TICK, 'timing');
  // What the file declares about its own parts has to be what was found. That
  // also tells of chapters elsewhere, which may order the film differently. One
  // that names another seek head leaves open what that one tells of.
  for (const seek of seeks) {
    const list = elements(bytes, seek.start, seek.end, 'layout', step), id = one(list, V.SEEK_ID, 'layout'), place = start + uint(bytes, one(list, V.SEEK_POSITION, 'layout'), 'layout');
    need(id, 'layout');
    const target = uint(bytes, id, 'layout');
    need(SOUGHT.includes(target), 'layout');
    if (target === ID.INFO || target === ID.TRACKS) need(places.get(target) === place, 'layout');
    if (target === ID.CHAPTERS) need(places.get(target) === place, 'edits');
    if (target === ID.CLUSTER) need(place >= first, 'layout');
  }
  return {...tracks, tick, length, first, end}; // length: in ticks, as declared
}

// {track} or {reason}: no-index (the header the relay holds does not reach the
// first cluster), layout, unknown-size, encoding, video-tracks, codec, config,
// dimensions, interlaced, anamorphic, rotation, timing, edits or load.
// exhausted(), asked once for each element, may stop it. hevc: whether that is
// accepted as well. track.delay: how late the sound says it is, in seconds.
function readMkvVideo(header, total, exhausted = () => false, hevc = false) {
  try {
    need(Buffer.isBuffer(header) && header.length > 16 && Number.isSafeInteger(total) && total >= header.length, 'no-index'); // a tiny file is all header
    return {track:readHeader(header, total, () => need(!exhausted(), 'load'), hevc === true)};
  } catch (error) {
    return {reason:error.reason || 'layout'};
  }
}

// ---- the blocks

// Follows the file from its first cluster. feed(bytes, start) takes what lies
// at next(), from bytes[start] on, and says whether it came to the end of it.
// Nothing is copied or sliced for that but the bytes of a header cut in two.
// on.exhausted(), asked once for each element, may stop it. It throws where
// the structure is not plain.
// settled() says whether a plain block of every sound track has come by: not
// laced, with all of its bytes and at least one, and if it is in a group, with
// all of that and nothing else in it. Until then one could still begin before
// zero: the times of clusters need not rise, so none of them rules that out.
// Every block of the video is told to
// on.picture(ticks, key, size, simple), simple being false for one in a block
// group. Its bytes follow in on.part(bytes, from, to), and then on.whole().
// on.unsure() tells of an element that no one knows. All other content is
// passed over. Only the header of one element is held between two calls.
// coming() says what is known of a block of the video whose header is not all
// there yet: {ticks, simple}, ticks being null until its time is, and
// on.timed(ticks, simple) tells once it is. Null at all other times.
//
// Nothing of the video is left out: a block that cannot be looked at as one
// picture, or that says more than ABOUT, may change how all later ones have to
// be decoded. The header would not tell, so that is an error.
function followVideo(track, on) {
  let next = track.first, carry = null, over = false, opening = true;
  let skip = 0, left = 0;              // bytes to pass over, and of the picture being read
  const awaited = new Set(track.sounds);
  let heard = null;                    // the sound track whose block is passing by
  let cluster = null, time = null, group = null; // where they end, and the cluster's time
  let coming = null;
  // What vint() and head() of aac-track.js say, without an object for each
  // element: the header read last, and the number read last.
  let id = 0, length = 0, size = 0, unknown = false, value = 0;

  function close() {
    if (group && next === group.end) {
      need(group.filled, 'layout');
      need(!group.video || group.plain, 'blocks');
      if (group.alone) awaited.delete(group.heard); // whatever else it says is not checked, so that is no proof
      group = null;
    }
    if (!group && next === cluster) { need(time !== null, 'layout'); cluster = null; }
    if (cluster === null && next === track.end) over = true;
  }

  // The last byte of something that was passed over has come by.
  function passed() {
    if (group) group.heard = heard === null ? group.heard : heard; else awaited.delete(heard);
    heard = null;
  }

  // vint() for a size or a track: its width with value set, 0 if more is
  // needed, -1 if it can never be valid.
  function number(bytes, at, end) {
    if (at >= end) return 0;
    const first = bytes[at];
    let marker = 128, width = 1;
    while (marker && !(first & marker)) { marker >>= 1; width++; }
    if (!marker) return -1;
    if (at + width > end) return 0;
    let n = first & (marker - 1), all = n === marker - 1;
    for (let i = 1; i < width; i++) {
      n = n * 256 + bytes[at + i];
      all = all && bytes[at + i] === 255;
    }
    value = n;
    unknown = all;
    return width;
  }
  // head(): 1 with id, length, size and unknown set, 0 or -1 as above.
  function header(bytes, at, end) {
    if (at >= end) return 0;
    const first = bytes[at];
    let marker = 128, width = 1;
    while (marker && !(first & marker)) { marker >>= 1; width++; }
    if (!marker || width > 4) return -1;
    if (at + width > end) return 0;
    let n = first;
    for (let i = 1; i < width; i++) n = n * 256 + bytes[at + i];
    const more = number(bytes, at + width, end);
    if (more <= 0) return more;
    id = n;
    length = width + more;
    size = value;
    return 1;
  }

  // The length of the header of the element at bytes[o], of which held bytes
  // are there, or 0 if more are needed.
  function element(bytes, o, there, position) {
    const parent = group ? group.end : cluster === null ? track.end : cluster, room = parent - position, held = Math.min(there, room);
    const h = header(bytes, o, o + held);
    need(h >= 0 && (h || held < room), 'layout');
    if (!h) return 0;
    need(!unknown, 'unknown-size');
    need(size <= room - length, 'layout');
    if (cluster === null) {
      need(AFTER_SET.has(id), 'layout');
      if (id === ID.CLUSTER) { cluster = position + length + size; time = null; } else skip = size;
      return length;
    }
    if (id === (group ? ID.BLOCK : ID.SIMPLE)) return block(bytes, o, held);
    need(!ELSEWHERE.has(id) || !group && id === ID.GROUP, 'layout');
    if (group) { group.alone = false; if (!ABOUT_SET.has(id)) group.plain = false; skip = size; return length; }
    if (id === ID.TIMESTAMP) {
      need(time === null && size <= 8, 'layout');
      if (held < length + size) return 0;
      time = uint(bytes, {start:o + length, end:o + length + size}, 'timing');
      need(!opening || time === 0, 'start');
      opening = false;
      return length + size;
    }
    if (id === ID.GROUP) { need(time !== null, 'layout'); group = {end:position + length + size, filled:false, video:false, heard:null, plain:true, alone:true}; return length; }
    if (!KNOWN.has(id)) on.unsure();
    skip = size;
    return length;
  }

  function block(bytes, o, held) {
    need(time !== null && !(group && group.filled), 'layout');
    const all = length + size, width = number(bytes, o + length, o + Math.min(held, all)), owner = value;
    need(width >= 0 && (width || held < all), 'layout');
    if (!width) return 0;
    const at = length + width, rest = all - at - 3, own = owner === track.number;
    need(rest >= 0 && track.numbers.has(owner), 'layout');
    if (held < at + 2) { if (own) coming = {ticks:null, simple:!group}; return 0; }
    const ticks = time + bytes.readInt16BE(o + at);
    // Before zero, of whichever track: the player's clock may begin there.
    need(Number.isSafeInteger(ticks) && ticks >= 0, 'start');
    if (held < at + 3) {
      if (own) { coming = {ticks, simple:!group}; if (on.timed) on.timed(ticks, !group); }
      return 0;
    }
    coming = null;
    const flags = bytes[o + at + 2];
    if (group) group.filled = true;
    if (!own) {
      // Laced, not shown or with a reserved bit, it does not say that there is
      // sound in it. In a simple block the first bit marks a key and the last
      // one a block that may be dropped. In a block group both are reserved.
      heard = rest && !(flags & (group ? 0xff : 0x7e)) ? owner : null;
      skip = rest;
      return at + 3;
    }
    // Lacing, a picture that is not shown and reserved bits are refused. In a
    // block group, the first and the last bit are reserved as well.
    need(rest && !(flags & (group ? 0xff : 0x7e)), 'blocks');
    if (group) group.video = true;
    on.picture(ticks, !group && !!(flags & 0x80), rest, !group);
    left = rest;
    return at + 3;
  }

  return {
    next:() => next,
    over:() => over,
    settled:() => !awaited.size,
    coming:() => coming,
    // From bytes[start] on, which lies at next().
    feed(bytes, start = 0) {
      for (let at = start;;) {
        if (!skip && !left && carry === null) close();
        if (over || at === bytes.length) return true;
        if (skip || left) {
          const some = Math.min(skip || left, bytes.length - at);
          if (left) on.part(bytes, at, at + some);
          at += some; next += some;
          if (skip) { if (!(skip -= some)) passed(); } else if (!(left -= some)) on.whole();
          continue;
        }
        if (on.exhausted()) return false;
        // The header of an element, all of it in these bytes, or what came of
        // it before and what follows here, copied together.
        const held = carry === null ? 0 : carry.length, some = Math.min(HEADER - held, bytes.length - at);
        const joined = held ? Buffer.concat([carry, bytes.subarray(at, at + some)]) : null;
        const used = joined ? element(joined, 0, joined.length, next - held) : element(bytes, at, some, next);
        if (!used) {
          need(held + some < HEADER, 'layout');
          carry = joined || Buffer.from(bytes.subarray(at, at + some));
          next += some;
          return true;
        }
        const rest = used - held;
        carry = null;
        at += rest; next += rest;
      }
    }
  };
}

module.exports = {readMkvVideo, followVideo};
