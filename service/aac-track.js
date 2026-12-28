/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Reads the sole audio track of a file from index bytes the relay already
// holds. It accepts one narrow, checkable case (AAC-LC, 48 kHz, stereo,
// 1,024 samples per frame, on a timeline that starts at zero) and names the
// first reason to refuse anything else. It never requests or guesses.
//
// The index alone does not say where media data lies. An MP4 track is used
// only once the place of its media data is known (prove, provedBy), and Matroska
// is entered only at a cluster start the file itself declares (clusterIn).

const {mkvInfo} = require('./mkv-resume');
const {FILLER, leastSize} = require('./mp4-startup');

const RATE = 48000, FRAME = 1024, MAX_UNIT = 2048;
const FRAME_SECONDS = FRAME / RATE;
const MAX_ENTRIES = 1000000, MAX_RUNS = 500000, MAX_CHUNK_SAMPLES = 1024, MAX_BOXES = 4096;
// Encoder delay that players may or may not trim. Up to this much, either
// answer is well inside a tenth of a second and is reported as uncertainty.
const MAX_TRIM = 0.05;
// A video edit that only hides frame reordering.
const MAX_REORDER = 0.25;
// How far an edit may end from the end of its track: a few frames of padding.
const MAX_TAIL = 0.25;
const MAX_ROOTS = 64;                 // boxes between the index and media data
// One Matroska index: clusters it may name, elements in it, elements in one
// cue, and how many places a cluster may be out of file order.
const MAX_CLUSTERS = 100000, MAX_CUE_ELEMENTS = 400000, MAX_CUE_FIELDS = 256, MAX_DISORDER = 64;
const SLICE = 20000;

class Refused extends Error {
  constructor(reason) { super(reason); this.reason = reason; }
}
function need(condition, reason) { if (!condition) throw new Refused(reason); }

// AudioSpecificConfig: AAC-LC, 48 kHz, stereo, 1,024-sample frames, without
// a core coder, extensions or signalled SBR.
function plainAac(config) {
  if (config.length < 2 || config[0] !== 0x11 || config[1] !== 0x90) return false;
  if (config.length === 2) return true;
  // The optional backward compatible extension must say that SBR is absent.
  return config.length >= 5 && config[2] === 0x56 && config[3] === 0xe5 && (config[4] & 0x80) === 0;
}

function accepted(track) {
  return Object.assign({codec:'mp4a.40.2', sampleRate:RATE, channels:2}, track);
}

// ---- MP4

function boxes(bytes, start, end, reason) {
  const list = [];
  while (start < end) {
    need(end - start >= 8 && list.length < MAX_BOXES, reason);
    let size = bytes.readUInt32BE(start), head = 8;
    if (size === 1) {
      need(end - start >= 16, reason);
      size = bytes.readUInt32BE(start + 8) * 4294967296 + bytes.readUInt32BE(start + 12);
      head = 16;
    }
    need(size >= head && size <= end - start, reason);
    list.push({type:bytes.toString('latin1', start + 4, start + 8), start:start + head, end:start + size});
    start += size;
  }
  return list;
}

function only(list, type, reason) {
  const found = list.filter(box => box.type === type);
  need(found.length === 1, reason);
  return found[0];
}

function inside(bytes, box, reason) { return boxes(bytes, box.start, box.end, reason); }

function timescale(bytes, box) {
  need(box.end > box.start, 'timing');
  const version = bytes[box.start];
  need(version <= 1 && box.end - box.start >= (version ? 24 : 16), 'timing');
  const scale = bytes.readUInt32BE(box.start + (version ? 20 : 12));
  need(scale > 0, 'timing');
  return scale;
}

function table(bytes, box, stride, reason) {
  need(box.end - box.start >= 8, reason);
  const count = bytes.readUInt32BE(box.start + 4);
  need(bytes[box.start] === 0 && count > 0 && count <= MAX_ENTRIES && box.end - box.start >= 8 + count * stride, reason);
  return {start:box.start + 8, count};
}

// The number and total length, in seconds, of the frames of a track.
async function played(bytes, tables, scale, stopped) {
  const timing = table(bytes, only(tables, 'stts', 'timing'), 8, 'timing');
  let samples = 0, ticks = 0;
  for (let i = 0; i < timing.count; i++) {
    const repeat = bytes.readUInt32BE(timing.start + i * 8);
    samples += repeat;
    ticks += repeat * bytes.readUInt32BE(timing.start + i * 8 + 4);
    if (i % SLICE === SLICE - 1) await breathe(stopped);
  }
  need(Number.isSafeInteger(ticks), 'timing');
  return {timing, samples, seconds:ticks / scale};
}

// Media time hidden at the start of a track by its single plain edit, which
// has to play all the rest of the track. Delays, cuts and speed changes are
// refused.
function trimmed(bytes, track, scale, limit, movieScale, seconds) {
  const edits = inside(bytes, track, 'edits').filter(box => box.type === 'edts');
  if (!edits.length) return 0;
  need(edits.length === 1, 'edits');
  const list = only(inside(bytes, edits[0], 'edits'), 'elst', 'edits');
  need(list.end - list.start >= 8, 'edits');
  const version = bytes[list.start], row = list.start + 8;
  need(version <= 1 && bytes.readUInt32BE(list.start + 4) === 1 && list.end - row >= (version ? 20 : 12), 'edits');
  const media = version ? bytes.readInt32BE(row + 8) * 4294967296 + bytes.readUInt32BE(row + 12) : bytes.readInt32BE(row + 4);
  const length = version ? bytes.readUInt32BE(row) * 4294967296 + bytes.readUInt32BE(row + 4) : bytes.readUInt32BE(row);
  need(bytes.readUInt32BE(row + (version ? 16 : 8)) === 65536 && media >= 0 && media / scale <= limit, 'edits');
  need(length > 0 && Math.abs(length / movieScale - (seconds - media / scale)) <= MAX_TAIL, 'edits');
  return media / scale;
}

// Descriptor sizes take up to four bytes, seven bits each.
function descriptor(bytes, at, end, tag) {
  need(at < end && bytes[at] === tag, 'config');
  let size = 0, i = at + 1;
  for (let n = 0; ; n++) {
    need(n < 4 && i < end, 'config');
    const byte = bytes[i++];
    size = size * 128 + (byte & 127);
    if (!(byte & 128)) break;
  }
  need(size <= end - i, 'config');
  return {start:i, end:i + size};
}

function esdsConfig(bytes, box) {
  const es = descriptor(bytes, box.start + 4, box.end, 3);
  need(es.end - es.start >= 3 && bytes[es.start + 2] >> 5 === 0, 'config');
  const decoder = descriptor(bytes, es.start + 3, es.end, 4);
  need(decoder.end - decoder.start >= 13 && bytes[decoder.start] === 0x40 && bytes[decoder.start + 1] >> 2 === 5, 'config');
  const config = descriptor(bytes, decoder.start + 13, decoder.end, 5);
  return Buffer.from(bytes.subarray(config.start, config.end));
}

// Lets everything else on the TV run between slices of a long table.
async function breathe(stopped) {
  await new Promise(resolve => setImmediate(resolve));
  need(!stopped(), 'stopped');
}

// Follows the boxes after the index, from bytes as they pass, to the media
// data. Returns follow(from, bytes): {start, end} of its content once that is
// certain, null while more bytes are needed. Of the bytes it keeps the header
// of one box at a time, nothing else. Throws when there can be no such place.
function mediaPlace(at, total) {
  let header = Buffer.alloc(0), boxes = 0, place = null;
  return (from, bytes) => {
    while (!place) {
      const wanted = header.length >= 8 && header.readUInt32BE(0) === 1 ? 16 : 8, next = at + header.length;
      if (header.length < wanted) {
        if (next < from || next >= from + bytes.length) return null;
        header = Buffer.concat([header, bytes.subarray(next - from, next - from + wanted - header.length)]);
        continue;
      }
      const type = header.toString('latin1', 4, 8), short = header.readUInt32BE(0);
      const size = short === 1 ? header.readUInt32BE(8) * 4294967296 + header.readUInt32BE(12) : short || total - at;
      need(size >= leastSize(type, wanted) && size <= total - at && ++boxes <= MAX_ROOTS, 'layout');
      if (type === 'mdat') place = {start:at + wanted, end:at + size};
      else need(FILLER.includes(type) && short, 'layout');
      at += size;
      header = Buffer.alloc(0);
    }
    return place;
  };
}
// The same for media data that has to hold [first, last). Returns
// prove(from, bytes): true once that is certain. Throws when it is not so.
function mediaData(at, total, first, last) {
  const follow = mediaPlace(at, total);
  return (from, bytes) => {
    const place = follow(from, bytes);
    need(!place || first >= place.start && last <= place.end, 'layout');
    return !!place;
  };
}

async function mp4Track(bytes, total, stopped) {
  const roots = boxes(bytes, 0, bytes.length, 'layout');
  need(roots.length >= 2 && roots[0].type === 'ftyp', 'layout');
  need(!roots.some(box => box.type === 'moof' || box.type === 'mdat'), 'layout');
  const movie = inside(bytes, only(roots, 'moov', 'layout'), 'layout');
  need(!movie.some(box => box.type === 'mvex'), 'fragmented');
  const movieScale = timescale(bytes, only(movie, 'mvhd', 'timing'));
  const tablesOf = media => inside(bytes, only(inside(bytes, only(media, 'minf', 'layout'), 'layout'), 'stbl', 'layout'), 'layout');
  let audio = null, count = 0;
  for (const track of movie.filter(box => box.type === 'trak')) {
    const media = inside(bytes, only(inside(bytes, track, 'layout'), 'mdia', 'layout'), 'layout');
    const handler = only(media, 'hdlr', 'layout');
    need(handler.end - handler.start >= 12, 'layout');
    const kind = bytes.toString('latin1', handler.start + 8, handler.start + 12);
    if (kind !== 'soun' && kind !== 'vide') continue;
    if (kind === 'soun') { count++; audio = {track, media}; }
    else if (inside(bytes, track, 'layout').some(box => box.type === 'edts')) {
      const scale = timescale(bytes, only(media, 'mdhd', 'timing'));
      trimmed(bytes, track, scale, MAX_REORDER, movieScale, (await played(bytes, tablesOf(media), scale, stopped)).seconds);
    }
  }
  need(count === 1, 'audio-tracks');

  const scale = timescale(bytes, only(audio.media, 'mdhd', 'timing'));
  const info = inside(bytes, only(audio.media, 'minf', 'layout'), 'layout');
  const reference = only(inside(bytes, only(info, 'dinf', 'layout'), 'layout'), 'dref', 'layout');
  // Exactly one data reference: a URL entry flagged as "in this file", which
  // therefore holds no address.
  need(reference.end - reference.start === 20 && bytes.readUInt32BE(reference.start) === 0 && bytes.readUInt32BE(reference.start + 4) === 1 &&
    bytes.readUInt32BE(reference.start + 8) === 12 && bytes.toString('latin1', reference.start + 12, reference.start + 16) === 'url ' &&
    bytes.readUInt32BE(reference.start + 16) === 1, 'layout');
  const tables = tablesOf(audio.media);
  need(!tables.some(box => box.type === 'ctts'), 'timing');
  need(!tables.some(box => ['senc', 'saiz', 'saio'].includes(box.type)), 'codec');

  const descriptions = only(tables, 'stsd', 'codec');
  need(descriptions.end - descriptions.start >= 8 && bytes.readUInt32BE(descriptions.start + 4) === 1, 'codec');
  const entry = boxes(bytes, descriptions.start + 8, descriptions.end, 'codec')[0];
  need(entry && entry.type === 'mp4a' && entry.end - entry.start >= 28, 'codec');
  need(bytes.readUInt16BE(entry.start + 6) === 1 && bytes.readUInt16BE(entry.start + 8) === 0 &&
    bytes.readUInt16BE(entry.start + 16) === 2 && bytes.readUInt32BE(entry.start + 24) === RATE * 65536, 'config');
  const description = esdsConfig(bytes, only(boxes(bytes, entry.start + 28, entry.end, 'config'), 'esds', 'config'));
  need(plainAac(description), 'config');

  const sizes = only(tables, 'stsz', 'layout');
  need(sizes.end - sizes.start >= 12 && bytes[sizes.start] === 0, 'layout');
  const fixed = bytes.readUInt32BE(sizes.start + 4), samples = bytes.readUInt32BE(sizes.start + 8);
  need(samples > 0 && samples <= MAX_ENTRIES && (fixed ? fixed <= MAX_UNIT : sizes.end - sizes.start >= 12 + samples * 4), 'layout');
  const sizeOf = sample => fixed || bytes.readUInt32BE(sizes.start + 12 + sample * 4);

  // Every frame lasts exactly 1,024 samples. Only the last may be shorter.
  const {timing, samples:timed, seconds} = await played(bytes, tables, scale, stopped);
  for (let i = 0; i < timing.count; i++) {
    const repeat = bytes.readUInt32BE(timing.start + i * 8), delta = bytes.readUInt32BE(timing.start + i * 8 + 4);
    const last = i === timing.count - 1 && repeat === 1 && i > 0;
    need(repeat > 0 && (delta * RATE === FRAME * scale || last && delta * RATE < FRAME * scale), 'timing');
    if (i % SLICE === SLICE - 1) await breathe(stopped);
  }
  need(timed === samples, 'timing');
  const trim = trimmed(bytes, audio.track, scale, MAX_TRIM, movieScale, seconds);

  const map = table(bytes, only(tables, 'stsc', 'layout'), 12, 'layout');
  const wide = tables.some(box => box.type === 'co64');
  need(!(wide && tables.some(box => box.type === 'stco')), 'layout');
  const stride = wide ? 8 : 4;
  const places = table(bytes, only(tables, wide ? 'co64' : 'stco', 'layout'), stride, 'layout');
  need(map.count <= MAX_RUNS && bytes.readUInt32BE(map.start) === 1, 'layout');
  const placeOf = chunk => {
    const at = places.start + chunk * stride;
    return wide ? bytes.readUInt32BE(at) * 4294967296 + bytes.readUInt32BE(at + 4) : bytes.readUInt32BE(at);
  };
  const firstOf = run => bytes.readUInt32BE(map.start + run * 12) - 1;
  const perChunk = run => bytes.readUInt32BE(map.start + run * 12 + 4);

  // Check every chunk once: in file order, inside the file, not overlapping,
  // and together holding every frame. Lookups later rely on all of it.
  const runSample = new Uint32Array(map.count);
  let sample = 0, end = bytes.length, work = 0;
  for (let run = 0; run < map.count; run++) {
    const next = run + 1 < map.count ? firstOf(run + 1) : places.count, frames = perChunk(run);
    need(next > firstOf(run) && next <= places.count && frames > 0 && frames <= MAX_CHUNK_SAMPLES &&
      bytes.readUInt32BE(map.start + run * 12 + 8) === 1, 'layout');
    runSample[run] = sample;
    for (let chunk = firstOf(run); chunk < next; chunk++) {
      const place = placeOf(chunk);
      need(place >= end && frames <= samples - sample, 'layout');
      end = place;
      for (let i = 0; i < frames; i++) end += sizeOf(sample++);
      need(end <= total, 'layout');
      work += frames + 4;
      if (work >= SLICE) {
        work = 0;
        await breathe(stopped);
      }
    }
  }
  need(sample === samples, 'layout');

  // The chunk holding a file position, or the one before it.
  function chunkAt(position) {
    let low = 0, high = places.count;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (placeOf(middle) <= position) low = middle + 1; else high = middle;
    }
    return low - 1;
  }
  function runAt(chunk) {
    let low = 0, high = map.count;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (firstOf(middle) <= chunk) low = middle + 1; else high = middle;
    }
    return low - 1;
  }
  // Calls call(sample, offset, size) for every frame touching [from, to),
  // until spent(), asked once for each frame passed, says to stop.
  function visit(from, to, call, spent) {
    for (let chunk = Math.max(0, chunkAt(from)); chunk < places.count; chunk++) {
      let offset = placeOf(chunk);
      if (offset >= to) return;
      const run = runAt(chunk), frames = perChunk(run);
      const first = runSample[run] + (chunk - firstOf(run)) * frames;
      for (let i = 0; i < frames && offset < to; i++) {
        if (spent()) return;
        const size = sizeOf(first + i);
        if (offset + size > from) call(first + i, offset, size);
        offset += size;
      }
    }
  }
  const first = placeOf(0);
  return accepted({container:'mp4', description, uncertainty:trim, samples, visit,
    prove:mediaData(bytes.length, total, first, end),
    // The same from a place that was read earlier: {start, end}.
    provedBy(place) { need(first >= place.start && end <= place.end, 'layout'); return true; },
    timeOf:index => index * FRAME_SECONDS - trim});
}

// ---- Matroska

const ID = {
  EBML:0x1a45dfa3, DOCTYPE:0x4282, SEGMENT:0x18538067, VOID:0xec, CRC:0xbf, INFO:0x1549a966, SCALE:0x2ad7b1,
  TRACKS:0x1654ae6b, ENTRY:0xae, TYPE:0x83, NUMBER:0xd7, CODEC:0x86, PRIVATE:0x63a2, ENCODINGS:0x6d80,
  TRACK_SCALE:0x23314f, TRACK_OFFSET:0x537f, DELAY:0x56aa, AUDIO:0xe1, FREQUENCY:0xb5, OUTPUT:0x78b5, CHANNELS:0x9f,
  CLUSTER:0x1f43b675, TIMESTAMP:0xe7, SIMPLE:0xa3, GROUP:0xa0, BLOCK:0xa1, PADDING:0x75a2,
  CUES:0x1c53bb6b, CUE_POINT:0xbb, CUE_TIME:0xb3, CUE_POSITIONS:0xb7, CUE_CLUSTER:0xf1, SEEK_HEAD:0x114d9b74, TAGS:0x1254c367, CHAPTERS:0x1043a770, ATTACHMENTS:0x1941a469
};

// Null when the header needs more bytes, false when it can never be valid.
function vint(bytes, at, end, isId) {
  if (at >= end) return null;
  const first = bytes[at];
  let marker = 128, width = 1;
  while (marker && !(first & marker)) { marker >>= 1; width++; }
  if (!marker || isId && width > 4) return false;
  if (at + width > end) return null;
  let value = isId ? first : first & (marker - 1), unknown = !isId && value === marker - 1;
  for (let i = 1; i < width; i++) {
    value = value * 256 + bytes[at + i];
    unknown = unknown && bytes[at + i] === 255;
  }
  return {value, width, unknown};
}

function head(bytes, at, end) {
  const id = vint(bytes, at, end, true);
  if (!id) return id;
  const size = vint(bytes, at + id.width, end, false);
  if (!size) return size;
  return {id:id.value, length:id.width + size.width, size:size.value, unknown:size.unknown};
}

function elements(bytes, start, end, reason) {
  const list = [];
  while (start < end) {
    const h = head(bytes, start, end);
    need(h && !h.unknown && h.size <= end - start - h.length && list.length < MAX_BOXES, reason);
    list.push({id:h.id, start:start + h.length, end:start + h.length + h.size});
    start += h.length + h.size;
  }
  return list;
}

function one(list, id, reason) {
  const found = list.filter(item => item.id === id);
  need(found.length <= 1, reason);
  return found[0];
}

function uint(bytes, item, reason) {
  need(item && item.end - item.start <= 8, reason);
  let value = 0;
  for (let i = item.start; i < item.end; i++) value = value * 256 + bytes[i];
  need(Number.isSafeInteger(value), reason);
  return value;
}

function float(bytes, item, reason) {
  const size = item.end - item.start;
  need(size === 4 || size === 8, reason);
  return size === 4 ? bytes.readFloatBE(item.start) : bytes.readDoubleBE(item.start);
}

function mkvTrack(bytes, total) {
  const ebml = head(bytes, 0, bytes.length);
  need(ebml && ebml.id === ID.EBML && !ebml.unknown && ebml.length + ebml.size < bytes.length, 'layout');
  let at = ebml.length + ebml.size, segment;
  for (;;) {
    segment = head(bytes, at, bytes.length);
    need(segment, 'layout');
    at += segment.length;
    if (segment.id !== ID.VOID) break;
    need(!segment.unknown, 'layout');
    at += segment.size;
  }
  need(segment.id === ID.SEGMENT, 'layout');
  const segmentStart = at, segmentEnd = segment.unknown ? total : at + segment.size;
  need(segmentEnd <= total, 'layout');

  let tick = null, entries = null, first = null;
  while (at < segmentEnd) {
    const h = head(bytes, at, bytes.length);
    need(h, 'no-index');
    const start = at + h.length;
    if (h.id === ID.CLUSTER) { first = {offset:at, start, end:h.unknown ? null : start + h.size}; break; }
    need(!h.unknown && start + h.size <= segmentEnd, 'layout');
    if (h.id === ID.INFO || h.id === ID.TRACKS) {
      need(start + h.size <= bytes.length, 'no-index');
      const list = elements(bytes, start, start + h.size, 'layout');
      if (h.id === ID.INFO) {
        need(tick === null, 'layout');
        const scale = one(list, ID.SCALE, 'timing');
        tick = (scale && scale.end > scale.start ? uint(bytes, scale, 'timing') : 1000000) / 1e9;
      } else {
        need(!entries, 'layout');
        entries = list.filter(item => item.id === ID.ENTRY).map(item => elements(bytes, item.start, item.end, 'layout'));
      }
    }
    at = start + h.size;
  }
  need(first && entries && tick !== null, 'no-index');
  need(first.end !== null, 'unknown-size');
  // Coarser ticks could not tell one frame from the next.
  need(tick > 0 && tick <= 0.001, 'timing');

  // Blocks name their track by number only, so every number must be its own.
  const numbers = entries.map(entry => uint(bytes, one(entry, ID.NUMBER, 'layout'), 'layout'));
  need(numbers.every((number, i) => number > 0 && numbers.indexOf(number) === i), 'layout');
  const audio = entries.filter(entry => uint(bytes, one(entry, ID.TYPE, 'layout'), 'layout') === 2);
  need(audio.length === 1, 'audio-tracks');
  const entry = audio[0], codec = one(entry, ID.CODEC, 'codec');
  need(codec && bytes.toString('latin1', codec.start, codec.end).replace(/\0+$/, '') === 'A_AAC', 'codec');
  need(!one(entry, ID.ENCODINGS, 'codec'), 'encoding');
  need(!one(entry, ID.TRACK_SCALE, 'timing') && !one(entry, ID.TRACK_OFFSET, 'timing'), 'timing');
  const delayField = one(entry, ID.DELAY, 'edits'), delay = delayField ? uint(bytes, delayField, 'edits') / 1e9 : 0;
  need(delay <= MAX_TRIM, 'edits');
  const configField = one(entry, ID.PRIVATE, 'config'), sound = one(entry, ID.AUDIO, 'config');
  need(configField && sound, 'config');
  const description = Buffer.from(bytes.subarray(configField.start, configField.end));
  need(plainAac(description), 'config');
  const format = elements(bytes, sound.start, sound.end, 'config');
  const rate = one(format, ID.FREQUENCY, 'config'), output = one(format, ID.OUTPUT, 'config'), channels = one(format, ID.CHANNELS, 'config');
  need(rate && float(bytes, rate, 'config') === RATE && (!output || float(bytes, output, 'config') === RATE) &&
    channels && uint(bytes, channels, 'config') === 2, 'config');

  // The timeline must start at zero, or the player's clock may not match it.
  let from = null;
  for (let p = first.start; p < Math.min(first.end, bytes.length);) {
    const h = head(bytes, p, bytes.length);
    need(h && !h.unknown, 'start');
    if (h.id === ID.TIMESTAMP) {
      need(p + h.length + h.size <= bytes.length, 'start');
      from = uint(bytes, {start:p + h.length, end:p + h.length + h.size}, 'start') * tick;
      break;
    }
    need(h.id === ID.VOID || h.id === ID.CRC, 'start');
    p += h.length + h.size;
  }
  need(from !== null && from <= MAX_TRIM, 'start');
  return accepted({container:'mkv', ...clusterStarts(bytes, total, first.offset, segmentStart, segmentEnd), description, uncertainty:Math.max(delay, from) + tick / 2, number:numbers[entries.indexOf(entry)],
    tick, delay, segmentEnd});
}

// The cluster starts that a whole Cues element at the start of bytes names,
// in file order and with the first cluster, each with a time inside that
// cluster (in ticks) if one is given. Yields after every element looked at or
// place added, so whoever runs it can stop anywhere: a damaged index may hold
// very many, all in one cue.
function* cueClusters(bytes, first, segmentStart, segmentEnd) {
  const cues = head(bytes, 0, bytes.length), end = cues.length + cues.size;
  need(cues.id === ID.CUES, 'cues');
  const found = [{offset:first, time:null}];
  let count = 0;
  function next(at, stop, fields) {
    const h = head(bytes, at, stop);
    need(h && !h.unknown && h.size <= stop - at - h.length && fields <= MAX_CUE_FIELDS && ++count <= MAX_CUE_ELEMENTS, 'cues');
    return {id:h.id, start:at + h.length, end:at + h.length + h.size};
  }
  function add(offset, time) {
    let at = found.length;
    while (at && found[at - 1].offset > offset) { at--; need(found.length - at <= MAX_DISORDER, 'cues'); }
    const same = at ? found[at - 1] : null;
    if (same && same.offset === offset) { if (same.time === null) same.time = time; return; }
    need(offset > first && offset < segmentEnd && found.length < MAX_CLUSTERS, 'cues');
    found.splice(at, 0, {offset, time});
  }
  for (let at = cues.length; at < end;) {
    const point = next(at, end, 0);
    yield;
    if (point.id === ID.CUE_POINT) {
      const places = [];
      let time = null;
      for (let p = point.start, fields = 1; p < point.end; fields++) {
        const field = next(p, point.end, fields);
        yield;
        if (field.id === ID.CUE_TIME) { need(time === null, 'cues'); time = uint(bytes, field, 'cues'); }
        if (field.id === ID.CUE_POSITIONS) {
          let place = null;
          for (let q = field.start, inner = 1; q < field.end; inner++) {
            const item = next(q, field.end, inner);
            yield;
            if (item.id === ID.CUE_CLUSTER) { need(place === null, 'cues'); place = segmentStart + uint(bytes, item, 'cues'); }
            q = item.end;
          }
          need(place !== null, 'cues');
          places.push(place);
        }
        p = field.end;
      }
      need(time !== null, 'cues');
      for (const place of places) { add(place, time); yield; }
    }
    at = point.end;
  }
  return found;
}

// Where a Matroska file declares that clusters start: its first one, which
// follows its header, and those named by its Cues once these are in memory.
function clusterStarts(header, total, first, segmentStart, segmentEnd) {
  const info = mkvInfo(header, total);
  let known = [{offset:first, time:null}], state = info ? 'wanted' : 'none';
  function search(position) {
    let low = 0, high = known.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (known[middle].offset < position) low = middle + 1; else high = middle;
    }
    return low;
  }
  return {
    // The first declared start in [from, to), or null.
    clusterIn(from, to) {
      const item = known[search(from)];
      return item && item.offset < to ? item : null;
    },
    // Whether playback going on from here could still reach one.
    clusterAfter: position => state === 'reading' || search(position) < known.length,
    // Whether there are Cues that were not found in memory yet.
    wantsCues: () => state === 'wanted',
    // Starts on the Cues when one of pieces of the file {start, bytes} holds
    // all of them. Returns step(), which looks at one element and is true once
    // it was the last, or null. What they name counts from then on, all of it
    // or, when they are not sound, nothing.
    readCues(pieces) {
      if (state !== 'wanted') return null;
      for (const piece of pieces) {
        const at = info.cuesOffset - piece.start;
        if (at < 0 || at >= piece.bytes.length) continue;
        const h = head(piece.bytes, at, piece.bytes.length);
        if (!h || h.unknown || at + h.length + h.size > piece.bytes.length) continue;
        const work = cueClusters(piece.bytes.subarray(at), first, segmentStart, segmentEnd);
        state = 'reading';
        return () => {
          try {
            const {done, value} = work.next();
            if (!done) return false;
            known = value;
          } catch (error) { /* an index that is not sound names nothing */ }
          state = 'none';
          return true;
        };
      }
      return null;
    }
  };
}

// Resolves to {track} or {reason}: no-index, layout, fragmented, audio-tracks,
// codec, encoding, config, timing, edits, start, unknown-size or stopped.
async function readAudioTrack(container, header, total, stopped = () => false) {
  try {
    need(Buffer.isBuffer(header) && header.length > 16 && Number.isSafeInteger(total) && total > header.length, 'no-index');
    if (container === 'mp4') return {track:await mp4Track(header, total, stopped)};
    need(container === 'mkv', 'layout');
    return {track:mkvTrack(header, total)};
  } catch (error) {
    return {reason:error.reason || 'layout'};
  }
}

module.exports = {readAudioTrack, head, vint, ID, FRAME_SECONDS, MAX_UNIT,
  mp4:{need, boxes, only, inside, timescale, table, played, trimmed, breathe, mediaPlace}, // shared with avc-track.js
  mkv:{need, uint, float}}; // shared with avc-mkv.js
