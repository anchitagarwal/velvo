/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Reads the sole video track of an MP4 from index bytes the relay already
// holds, for frame-capture.js: a file's beginning up to the end of its index,
// or the index alone from anywhere in the file. It accepts one narrow,
// checkable case (clear, progressive, 8-bit 4:2:0 H.264 with square pixels,
// unrotated, on a timeline that starts at zero) and names the first reason to
// refuse anything else. It never requests or guesses.
//
// The index has to agree with itself: the bytes of the video may belong to no
// other track, and every length it declares has to fit its samples.
//
// All sizes and counts in an index may be hostile. Every table is checked once
// here, in slices, and the lookups below rely on that.

const {mp4} = require('./aac-track');
const {need, boxes, only, inside, timescale, table, played, trimmed, breathe} = mp4;

const MAX_SAMPLES = 500000;           // 12 bytes of memory each
const MAX_ENTRIES = 1000000, MAX_RUNS = 500000, MAX_CHUNK_SAMPLES = 4096;
const MAX_CONFIG = 4096, MAX_SETS = 8;
const MAX_NALS = 128;                 // units in one sample
const MAX_EDITS = 1024;               // rows in the edit list of another track
// The fewest bits a macroblock can take. In an intra slice, halved: about
// eight decisions at 0.026 bits with arithmetic coding, six bits without. In
// any other slice with arithmetic coding: one that says it is skipped, at
// least log2(510 / 501) bits, and one that says the slice goes on, at least
// log2(510 / 508). Without it whole runs are skipped at once (see fewestBits).
const LEAST_INTRA = 0.1, LEAST_INTRA_PLAIN = 3, LEAST_SKIPPED = 0.031;
const MAX_WIDTH = 4096, MAX_HEIGHT = 2304;
const MAX_REORDER = 0.25;             // seconds an edit may hide at the start
const MAX_SPREAD = 2;                 // seconds between the largest and smallest composition offset
const MAX_SEARCH = 2048;              // samples looked at to place one time
const LEAST_MOVIE_SCALE = 100;        // units a second. Lengths in coarser ones prove nothing
const SLICE = 8192;
// The tables of a track's samples, and the bytes of a row where that is fixed.
const ROWS = {stts:8, ctts:8, stss:4, stsc:12, stco:4, co64:8};
const TABLES = ['stbl', 'stsd', 'stsz', 'stz2'].concat(Object.keys(ROWS));
// Clocks are reported in rounded units. Closer than this to where one frame
// gives way to the next, on either side, either could be the one shown. Only
// the very number a frame starts at belongs to it, as after a seek to a whole
// second. A frame is never given for a time before its start.
const GUARD = 0.0005;
const IDENTITY = [65536, 0, 0, 0, 65536, 0, 0, 0, 1073741824];

// ---- H.264 configuration

// Reads the fields of a NAL unit from its second byte on, skipping emulation
// prevention bytes. It looks at no more bytes than are asked for. rest() ends
// the reading and says whether slice data can follow here.
function bits(nal) {
  let at = 1, zeros = 0, byte = 0, left = 0;
  function bit() {
    if (!left) {
      if (zeros >= 2 && nal[at] === 3) { zeros = 0; at++; }
      need(at < nal.length && !(zeros >= 2 && nal[at] < 3), 'config');
      byte = nal[at++];
      zeros = byte ? 0 : zeros + 1;
      left = 8;
    }
    return byte >> --left & 1;
  }
  function u(count) {
    let value = 0;
    for (; count; count--) value = value * 2 + bit();
    return value;
  }
  function ue(most = Infinity) {
    let zeros = 0;
    while (!bit()) need(++zeros <= 31, 'config');
    const value = 2 ** zeros - 1 + u(zeros);
    need(value <= most, 'config');
    return value;
  }
  function se(least, most) {
    const code = ue(), value = code & 1 ? (code + 1) / 2 : -code / 2;
    need(value >= least && value <= most, 'config');
    return value;
  }
  // Bytes of slice data after the header, or a refusal. Arithmetic coding
  // starts at a whole byte, with ones up to it, and takes two bytes at least.
  // Otherwise one bit has to come before the bit that ends the unit.
  function rest(arithmetic) {
    const tail = byte & (1 << left) - 1, bytes = nal.length - at;
    need(nal[nal.length - 1] !== 0, 'config');
    need(arithmetic ? tail === (1 << left) - 1 && bytes >= 2 : bytes > 0 || tail > 0 && tail !== 1 << left - 1, 'config');
    return bytes + 1;
  }
  return {u, ue, se, rest};
}

// What later parts have to agree with, and the visible size of the pictures.
function readSps(nal) {
  const {u, ue} = bits(nal), profile = u(8), constraints = u(8);
  need(profile === 100 || profile === 77 || profile === 66 && constraints & 0x40, 'codec');
  u(8);
  const id = ue(31);
  if (profile === 100) {
    need(ue() === 1 && ue() === 0 && ue() === 0, 'codec'); // 4:2:0, 8 bits
    u(1);
    if (u(1)) for (let list = 0; list < 8; list++) {
      if (!u(1)) continue;
      for (let i = 0, last = 8, next = 8; i < (list < 6 ? 16 : 64) && next; i++) {
        const code = ue();
        next = (last + (code & 1 ? (code + 1) / 2 : -code / 2) + 256) % 256;
        if (next) last = next;
      }
    }
  }
  const numberBits = ue(12) + 4, order = ue(2);
  let orderBits = 0, orderFixed = false;
  if (order === 0) orderBits = ue(12) + 4;
  if (order === 1) {
    orderFixed = u(1) === 1; ue(); ue();
    for (let cycle = ue(255); cycle; cycle--) ue();
  }
  ue(16);
  need(u(1) === 0, 'config');           // numbers may not be left out
  let width = (ue() + 1) * 16, height = (ue() + 1) * 16;
  need(width <= MAX_WIDTH && height <= MAX_HEIGHT + 16, 'dimensions');
  const blocks = width * height / 256;
  need(u(1) === 1, 'interlaced');
  u(1);
  if (u(1)) {
    width -= 2 * (ue() + ue());
    height -= 2 * (ue() + ue());
  }
  need(width >= 16 && height >= 16 && height <= MAX_HEIGHT, 'dimensions');
  if (u(1) && u(1)) {                 // the shape of a pixel, if stated
    const shape = u(8);
    need(shape <= 1 || shape === 255 && u(16) === u(16), 'anamorphic');
  }
  return {id, profile, numberBits, order, orderBits, orderFixed, blocks, width, height};
}

function readPps(nal, sequence) {
  const {u, ue, se} = bits(nal), id = ue(255);
  need(ue(31) === sequence.id, 'config');
  const arithmetic = u(1) === 1, orders = u(1) === 1;
  need(ue() === 0, 'codec');            // one slice group
  const references = [ue(31) + 1, ue(31) + 1], weighted = u(1) === 1, weightedB = u(2), quality = 26 + se(-26, 25);
  need(weightedB <= 2, 'config');
  se(-26, 25); se(-12, 12);
  const deblocking = u(1) === 1;
  u(1);
  need(u(1) === 0, 'codec');            // no redundant pictures
  return {id, arithmetic, orders, references, weighted, weightedB, quality, deblocking};
}

function readConfig(bytes, box) {
  need(box.end - box.start >= 7 && box.end - box.start <= MAX_CONFIG, 'config');
  // Memory of its own, so that neither the index nor a shared block is kept.
  const config = Buffer.allocUnsafeSlow(box.end - box.start), sets = [];
  bytes.copy(config, 0, box.start, box.end);
  need(config[0] === 1, 'config');
  const lengthSize = (config[4] & 3) + 1;
  need(lengthSize !== 3, 'config');
  let at = 5;
  function read(count, type) {
    need(count >= 1 && count <= MAX_SETS, 'config');
    for (; count; count--) {
      need(at + 2 <= config.length, 'config');
      const size = config.readUInt16BE(at);
      at += 2;
      need(size >= 2 && at + size <= config.length && (config[at] & 0x9f) === type && config[at] & 0x60, 'config');
      sets.push(config.subarray(at, at += size));
    }
  }
  const sequences = config[at++] & 31;
  need(sequences === 1, 'config');
  read(1, 7);
  need(at < config.length, 'config');
  read(config[at++], 8);
  need(sets[0].length >= 4 && sets[0].subarray(1, 4).equals(config.subarray(1, 4)), 'config');
  const sequence = readSps(sets[0]), pictures = new Map();
  for (const set of sets.slice(1)) {
    const picture = readPps(set, sequence);
    need(!pictures.has(picture.id), 'config'); // which one counts would be a guess
    pictures.set(picture.id, picture);
  }
  return {width:sequence.width, height:sequence.height, sequence, pictures, description:config, sets, lengthSize, codec:'avc1.' + config.toString('hex', 1, 4)};
}

// The header of a slice, read to its end with the parameter sets it names:
// {first, data, type, uniform, intra, arithmetic, shared}. shared holds every
// field that has to be the same in all slices of one picture. Where one of them
// changes, another picture begins. uniform says that all its slices are of this
// type. Throws unless every field is there and allowed. The slice data itself
// is not looked at.
function readSlice(config, nal, idr) {
  const {u, ue, se, rest} = bits(nal), {sequence} = config, reference = (nal[0] & 0x60) !== 0;
  need(reference || !idr, 'config');    // an IDR picture is always referred to
  const first = ue(sequence.blocks - 1), kind = ue(9), type = kind % 5, picture = config.pictures.get(ue(255));
  need(picture && (type === 2 || !idr && (type === 0 || type === 1 && sequence.profile !== 66)), 'config');
  const number = u(sequence.numberBits), again = idr ? ue(65535) : 0;
  need(!idr || number === 0, 'config');
  // Where the picture belongs in the order shown: its number or, in the second
  // way to count, how far it is from the expected one. Then the same for the
  // second half of the picture, if the parameter set says it is there.
  const order = [], counted = sequence.order === 0, stated = sequence.order === 1 && !sequence.orderFixed;
  if (counted) order.push(u(sequence.orderBits));
  if (stated) order.push(se(-Infinity, Infinity));
  if ((counted || stated) && picture.orders) order.push(se(-Infinity, Infinity));
  if (type === 1) u(1);
  const lists = type === 2 ? 0 : type === 0 ? 1 : 2, counts = picture.references.slice(0, lists);
  if (lists && u(1)) for (let i = 0; i < lists; i++) counts[i] = ue(15) + 1;
  need(counts.every(count => count <= 16), 'config');
  for (let i = 0; i < lists; i++) if (u(1)) {
    for (let n = 0; ; n++) {
      need(n <= counts[i], 'config');
      if (ue(3) === 3) break;
      ue();
    }
  }
  if (type === 0 && picture.weighted || type === 1 && picture.weightedB === 1) {
    ue(7); ue(7);
    for (const count of counts) for (let i = 0; i < count; i++) {
      if (u(1)) { se(-128, 127); se(-128, 127); }
      if (u(1)) for (let n = 0; n < 2; n++) { se(-128, 127); se(-512, 511); }
    }
  }
  const marking = [];                   // which pictures are kept for later ones
  if (idr) marking.push(u(2));
  else if (reference && u(1)) for (let n = 0; ; n++) {
    need(n <= 66, 'config');
    const change = ue(6);
    marking.push(change);
    if (!change) break;
    if (change !== 5) marking.push(ue());
    if (change === 3) marking.push(ue());
  }
  if (picture.arithmetic && lists) ue(2);
  const quality = picture.quality + se(-Infinity, Infinity);
  need(quality >= 0 && quality <= 51, 'config');
  if (picture.deblocking && ue(2) !== 1) { se(-6, 6); se(-6, 6); }
  return {first, data:rest(picture.arithmetic), type, uniform:kind > 4, intra:type === 2, arithmetic:picture.arithmetic,
    shared:[picture.id, reference, number, again, order, marking].join(' ')};
}

// The fewest bits so many blocks can take in a slice of this kind. A plainly
// coded slice is shortest when it skips them all in one run, whose number then
// takes 2 log2(blocks + 1) - 1 bits or more. Any split into more runs with
// coded blocks between them takes longer.
function fewestBits(slice, blocks) {
  if (slice.intra) return blocks * (slice.arithmetic ? LEAST_INTRA : LEAST_INTRA_PLAIN);
  return slice.arithmetic ? blocks * LEAST_SKIPPED : 2 * Math.log2(blocks + 1) - 1;
}

// Whether a sample is a whole picture of the kind accepted: 'idr' or 'slice',
// or null. It walks the lengths of the units in it, reads the header of each
// slice and changes nothing. work.units, shared by several calls, is how many
// units may still be walked.
//
// All of it has to be one picture. After its first slice only more slices of
// the same picture and filler may come: a delimiter, parameter set or message
// there begins the next one, even if it repeats what came before.
//
// Slice data is not decoded. Damage in it is left to the decoder, which may
// hide it. All that is noticed here is a slice of any kind with less data than
// the blocks up to the next slice can possibly take. A picture that only
// repeats the one before it is that short and passes, so this says nothing
// about data that is wrong or cut off later.
function pictureKind(config, bytes, work = {units:MAX_NALS}) {
  let kind = null, before = null, uniform = false, delimited = false;
  const types = new Set();
  const filled = next => before.data * 8 >= fewestBits(before, next - before.first);
  for (let at = 0, count = 0; at < bytes.length;) {
    if (at + config.lengthSize >= bytes.length || ++count > MAX_NALS || --work.units < 0) return null;
    const size = bytes.readUIntBE(at, config.lengthSize);
    at += config.lengthSize;
    if (!size || size > bytes.length - at || bytes[at] & 0x80) return null;
    const type = bytes[at] & 31;
    if (type === 1 || type === 5) {
      const own = type === 5 ? 'idr' : 'slice';
      if (kind && kind !== own) return null;
      kind = own;
      let slice;
      try { slice = readSlice(config, bytes.subarray(at, at + size), type === 5); } catch (_) { return null; }
      // The first slice begins the picture, and each other one goes on in it.
      if (before ? slice.first <= before.first || !filled(slice.first) || slice.shared !== before.shared : slice.first) return null;
      types.add(slice.type);
      uniform = uniform || slice.uniform;
      if (uniform && types.size > 1) return null;
      before = slice;
    } else if (type === 12) {
      // Filler says nothing.
    } else if (before) {
      return null;
    } else if (type === 9) {
      // Only one. ffmpeg may put x264's note about itself before the first.
      if (delimited) return null;
      delimited = true;
    } else if (type === 7 || type === 8) {
      // Parameter sets repeated in the media must be the ones declared.
      if (!config.sets.some(set => set.length === size && set.equals(bytes.subarray(at, at + size)))) return null;
    } else if (type !== 6) return null;
    at += size;
  }
  return before && filled(config.sequence.blocks) ? kind : null;
}

// ---- MP4

function upright(bytes, box, at) {
  need(box.end - box.start >= at + 36, 'layout');
  need(IDENTITY.every((value, i) => bytes.readUInt32BE(box.start + at + i * 4) === value), 'rotation');
}

function videoEntry(bytes, tables) {
  const descriptions = only(tables, 'stsd', 'codec');
  need(descriptions.end - descriptions.start >= 8 && bytes.readUInt32BE(descriptions.start + 4) === 1, 'codec');
  const entries = boxes(bytes, descriptions.start + 8, descriptions.end, 'codec'), entry = entries[0];
  need(entries.length === 1, 'codec');
  need(entry.type !== 'encv', 'encrypted');
  need(entry.type === 'avc1' && entry.end - entry.start >= 78 && bytes.readUInt16BE(entry.start + 6) === 1, 'codec');
  // Some muxers end an entry with four zero bytes. So may its last box, which
  // is why they are left out only when they are in the way.
  let parts;
  try { parts = boxes(bytes, entry.start + 78, entry.end, 'config'); } catch (error) {
    if (entry.end - entry.start < 82 || bytes.readUInt32BE(entry.end - 4)) throw error;
    parts = boxes(bytes, entry.start + 78, entry.end - 4, 'config');
  }
  need(!parts.some(box => box.type === 'sinf'), 'encrypted');
  need(!parts.some(box => box.type === 'clap'), 'rotation');
  for (const box of parts) if (box.type === 'pasp') {
    need(box.end - box.start >= 8 && bytes.readUInt32BE(box.start) === bytes.readUInt32BE(box.start + 4), 'anamorphic');
  }
  return readConfig(bytes, only(parts, 'avcC', 'config'));
}

// The rows of a track's edit list, {length in units of the movie, empty}, or
// null without one.
function editRows(bytes, track) {
  const edits = inside(bytes, track, 'edits').filter(box => box.type === 'edts');
  if (!edits.length) return null;
  need(edits.length === 1, 'edits');
  const list = only(inside(bytes, edits[0], 'edits'), 'elst', 'edits');
  need(list.end - list.start >= 8 && bytes[list.start] <= 1, 'edits');
  const wide = bytes[list.start] === 1, count = bytes.readUInt32BE(list.start + 4), stride = wide ? 20 : 12, rows = [];
  need(count > 0 && count <= MAX_EDITS && list.end - list.start >= 8 + count * stride, 'edits');
  for (let at = list.start + 8; rows.length < count; at += stride) {
    rows.push({length:wide ? long(bytes, at) : bytes.readUInt32BE(at), empty:(wide ? bytes.readInt32BE(at + 8) : bytes.readInt32BE(at + 4)) < 0});
  }
  return rows;
}

function long(bytes, at) { return bytes.readUInt32BE(at) * 4294967296 + bytes.readUInt32BE(at + 4); }

// The length a header box declares, at one place in version 0 and another in
// version 1. Zero and all ones say that it is not known.
function declared(bytes, box, at, wideAt) {
  const wide = bytes[box.start] === 1;
  need(bytes[box.start] <= 1 && box.end - box.start >= (wide ? wideAt + 8 : at + 4), 'timing');
  const length = wide ? long(bytes, box.start + wideAt) : bytes.readUInt32BE(box.start + at);
  need(length > 0 && Number.isSafeInteger(length) && (wide || length !== 0xffffffff), 'timing');
  return length;
}

// Tables belong in one place. Some readers take them from others as well.
function without(list) { need(!list.some(box => TABLES.includes(box.type)), 'layout'); return list; }

// The tables of a track whose media is all in this file: it has one data
// reference, flagged as such, and that is what each description names.
//
// Everything is said once. A table that is there twice, or in two forms (sizes
// in stz2 next to stsz, places in stco next to co64), may contradict itself,
// and players differ in which one they believe. Sizes in stz2 are not read at
// all. A table has exactly the rows it counts, nothing after them.
function ownTables(bytes, media) {
  const info = inside(bytes, only(media, 'minf', 'layout'), 'layout');
  without(info.filter(box => box.type !== 'stbl'));
  const reference = only(inside(bytes, only(info, 'dinf', 'layout'), 'layout'), 'dref', 'layout');
  need(reference.end - reference.start === 20 && bytes.readUInt32BE(reference.start) === 0 && bytes.readUInt32BE(reference.start + 4) === 1 &&
    bytes.readUInt32BE(reference.start + 8) === 12 && bytes.toString('latin1', reference.start + 12, reference.start + 16) === 'url ' &&
    bytes.readUInt32BE(reference.start + 16) === 1, 'layout');
  const tables = inside(bytes, only(info, 'stbl', 'layout'), 'layout'), known = tables.filter(box => TABLES.includes(box.type));
  const has = type => known.some(box => box.type === type);
  need(new Set(known.map(box => box.type)).size === known.length && !has('stbl') && !has('stz2') && !(has('stco') && has('co64')), 'layout');
  for (const box of known) if (ROWS[box.type]) {
    need(box.end - box.start >= 8 && box.end - box.start === 8 + bytes.readUInt32BE(box.start + 4) * ROWS[box.type], 'layout');
  }
  return tables;
}

function sampleSizes(bytes, tables, limit) {
  const sizes = only(tables, 'stsz', 'layout');
  need(sizes.end - sizes.start >= 12 && bytes[sizes.start] === 0, 'layout');
  const fixed = bytes.readUInt32BE(sizes.start + 4), samples = bytes.readUInt32BE(sizes.start + 8);
  need(samples <= limit && sizes.end - sizes.start === 12 + (fixed ? 0 : samples * 4), 'layout');
  return {fixed, samples, sizeOf:sample => fixed || bytes.readUInt32BE(sizes.start + 12 + sample * 4)};
}

// The chunk tables: where each chunk lies, and runs of chunks with the same
// number of samples.
function chunkTables(bytes, tables) {
  const map = table(bytes, only(tables, 'stsc', 'layout'), 12, 'layout');
  const wide = tables.some(box => box.type === 'co64');
  const stride = wide ? 8 : 4, places = table(bytes, only(tables, wide ? 'co64' : 'stco', 'layout'), stride, 'layout');
  need(map.count <= MAX_RUNS && bytes.readUInt32BE(map.start) === 1, 'layout');
  const firstOf = run => run < map.count ? bytes.readUInt32BE(map.start + run * 12) - 1 : places.count;
  const perChunk = run => bytes.readUInt32BE(map.start + run * 12 + 4), entryOf = run => bytes.readUInt32BE(map.start + run * 12 + 8);
  return {runs:map.count, chunks:places.count, firstOf, perChunk, entryOf,
    placeOf:chunk => wide ? long(bytes, places.start + chunk * 8) : bytes.readUInt32BE(places.start + chunk * 4)};
}

// The number of leading items for which before() holds, less one.
function lastWhere(count, before) {
  let low = 0, high = count;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (before(middle)) low = middle + 1; else high = middle;
  }
  return low - 1;
}

// Reads where the media of a track other than the video lies, calls
// claim(from, to) for each of its chunks and resolves to the time its samples
// reach on the player's clock, in seconds. Throws unless its tables say all of
// that plainly: which bytes are whose has to be proven, not assumed. Sizes and
// places are all that is read of it.
async function otherTrack(bytes, {track, media}, bounds, movieScale, claim, stopped) {
  const tables = ownTables(bytes, media), descriptions = only(tables, 'stsd', 'layout');
  need(descriptions.end - descriptions.start >= 8, 'layout');
  const entries = boxes(bytes, descriptions.start + 8, descriptions.end, 'layout');
  need(entries.length > 0 && entries.length === bytes.readUInt32BE(descriptions.start + 4) &&
    entries.every(entry => entry.end - entry.start >= 8 && bytes.readUInt16BE(entry.start + 6) === 1), 'layout');
  const {fixed, samples, sizeOf} = sampleSizes(bytes, tables, 0xffffffff);
  if (!samples) {                       // a track without media, if every table says so
    for (const box of tables) if (['stsc', 'stco', 'co64', 'stts'].includes(box.type)) need(box.end - box.start === 8 && bytes.readUInt32BE(box.start + 4) === 0, 'layout');
    need(tables.some(box => box.type === 'stsc') && tables.some(box => box.type === 'stco' || box.type === 'co64'), 'layout');
    return 0;
  }
  const clock = only(media, 'mdhd', 'timing'), scale = timescale(bytes, clock), length = declared(bytes, clock, 16, 24) / scale;
  const {samples:timed, seconds} = await played(bytes, tables, scale, stopped);
  need(timed === samples, 'timing');
  const {runs, chunks, firstOf, perChunk, entryOf, placeOf} = chunkTables(bytes, tables);
  let sample = 0, work = 0;
  for (let run = 0; run < runs; run++) {
    const next = firstOf(run + 1), inChunk = perChunk(run);
    need(next > firstOf(run) && next <= chunks && inChunk > 0 && entryOf(run) >= 1 && entryOf(run) <= entries.length, 'layout');
    for (let chunk = firstOf(run); chunk < next; chunk++) {
      const from = placeOf(chunk);
      let to = from;
      need(from >= bounds.start && inChunk <= samples - sample, 'layout');
      if (fixed) { to += fixed * inChunk; sample += inChunk; }
      else for (const last = sample + inChunk; sample < last;) {
        to += sizeOf(sample++);
        if (++work >= SLICE) { work = 0; await breathe(stopped); }
      }
      need(to <= bounds.end, 'layout');
      if (to > from) claim(from, to);
      work += 16;                       // the search in claim()
      if (work >= SLICE) { work = 0; await breathe(stopped); }
    }
  }
  need(sample === samples, 'layout');
  const waits = (editRows(bytes, track) || []).reduce((sum, row) => sum + (row.empty ? row.length : 0), 0);
  return waits / movieScale + Math.min(seconds, length);
}

async function readTrack(bytes, total, stopped, place) {
  const roots = boxes(bytes, 0, bytes.length, 'layout');
  need(place ? roots.length === 1 : roots.length >= 2 && roots[0].type === 'ftyp' && !roots.some(box => box.type === 'moof' || box.type === 'mdat'), 'layout');
  // Where media may lie in the file. This has nothing to do with the length of
  // the index, unless that is known to come first.
  const bounds = place || {start:bytes.length, end:total};
  const movie = without(inside(bytes, only(without(roots), 'moov', 'layout'), 'layout'));
  need(!movie.some(box => box.type === 'mvex'), 'fragmented');
  need(!movie.some(box => box.type === 'pssh'), 'encrypted');
  const header = only(movie, 'mvhd', 'timing'), movieScale = timescale(bytes, header);
  upright(bytes, header, bytes[header.start] ? 48 : 36);

  const found = [], others = [];
  for (const track of movie.filter(box => box.type === 'trak')) {
    const media = without(inside(bytes, only(without(inside(bytes, track, 'layout')), 'mdia', 'layout'), 'layout'));
    const handler = only(media, 'hdlr', 'layout');
    need(handler.end - handler.start >= 12, 'layout');
    (bytes.toString('latin1', handler.start + 8, handler.start + 12) === 'vide' ? found : others).push({track, media});
  }
  need(found.length === 1, 'video-tracks');
  const {track, media} = found[0], shape = only(inside(bytes, track, 'layout'), 'tkhd', 'layout');
  need(shape.end - shape.start >= 4 && bytes[shape.start + 3] & 1, 'video-tracks');
  upright(bytes, shape, bytes[shape.start] ? 52 : 40);

  const clock = only(media, 'mdhd', 'timing'), scale = timescale(bytes, clock), tables = ownTables(bytes, media);
  need(!tables.some(box => ['senc', 'saiz', 'saio'].includes(box.type) ||
    (box.type === 'sgpd' || box.type === 'sbgp') && bytes.toString('latin1', box.start + 4, box.start + 8) === 'seig'), 'encrypted');
  const config = videoEntry(bytes, tables);

  const {samples, sizeOf} = sampleSizes(bytes, tables, MAX_SAMPLES);
  need(samples > 0, 'layout');

  // Decoding times, and how far presentation is from them.
  const times = new Float64Array(samples + 1), shifts = new Int32Array(samples);
  const timing = table(bytes, only(tables, 'stts', 'timing'), 8, 'timing');
  let sample = 0, ticks = 0;
  for (let i = 0; i < timing.count; i++) {
    const repeat = bytes.readUInt32BE(timing.start + i * 8), delta = bytes.readUInt32BE(timing.start + i * 8 + 4);
    need(repeat > 0 && repeat <= samples - sample && (delta > 0 || i === timing.count - 1 && repeat === 1), 'timing');
    for (let n = 0; n < repeat; n++) {
      times[sample++] = ticks;
      ticks += delta;
      if (sample % SLICE === 0) await breathe(stopped);
    }
  }
  need(sample === samples && Number.isSafeInteger(ticks), 'timing');
  times[samples] = ticks;
  const composition = tables.filter(box => box.type === 'ctts');
  need(composition.length <= 1, 'timing');
  let least = 0, most = 0;
  if (composition.length) {
    const box = composition[0], row = box.start + 8;
    need(box.end - box.start >= 8 && bytes[box.start] <= 1, 'timing');
    const count = bytes.readUInt32BE(box.start + 4), signed = bytes[box.start] === 1;
    need(count > 0 && count <= MAX_ENTRIES && box.end - row >= count * 8, 'timing');
    least = Infinity; most = -Infinity;
    sample = 0;
    for (let i = 0; i < count; i++) {
      const repeat = bytes.readUInt32BE(row + i * 8), shift = bytes.readInt32BE(row + i * 8 + 4);
      need(repeat > 0 && repeat <= samples - sample && (signed || shift >= 0), 'timing');
      least = Math.min(least, shift);
      most = Math.max(most, shift);
      for (let n = 0; n < repeat; n++) {
        shifts[sample++] = shift;
        if (sample % SLICE === 0) await breathe(stopped);
      }
    }
    need(sample === samples && most - least <= MAX_SPREAD * scale, 'timing');
  }
  const shownAt = index => times[index] + shifts[index];

  // The first picture has to appear at zero on the player's clock.
  const trim = Math.round(trimmed(bytes, track, scale, MAX_REORDER, movieScale, ticks / scale) * scale);
  let first = Infinity, last = -Infinity, end = -Infinity;
  for (let i = 0; i < samples; i++) {
    const start = shownAt(i);
    first = Math.min(first, start);
    last = Math.max(last, start);
    end = Math.max(end, start + times[i + 1] - times[i]);
    if (i % SLICE === SLICE - 1) await breathe(stopped);
  }
  need(first >= trim && (first - trim) * 1000 <= scale, 'edits');

  // The lengths the file declares. The media lasts beyond the start of its
  // last picture, and not beyond what its samples add up to, in the order
  // decoded or as shown: muxers state either. The track lasts as long as its
  // edit, or without one as long as its media, and the movie at least as long
  // as the track. These two are in units of the movie, rounded up or down.
  // They contradict each other in a file that is damaged or was cut, and then
  // nothing says where the video ends. Where they differ by a rounding or less
  // than a picture, the earliest end counts. How long the movie may be at most
  // depends on the other tracks (below).
  need(movieScale >= LEAST_MOVIE_SCALE, 'timing');
  const mediaLength = declared(bytes, clock, 16, 24), trackLength = declared(bytes, shape, 20, 28), movieLength = declared(bytes, header, 16, 24);
  const rows = editRows(bytes, track), stated = rows ? rows[0].length : mediaLength / scale * movieScale;
  need(mediaLength > last - first && mediaLength <= Math.max(ticks, end - first), 'timing');
  need(Math.abs(trackLength - stated) <= 1 && movieLength >= trackLength - 1, 'timing');
  const until = Math.min(stated, trackLength, movieLength) / movieScale, mediaEnd = Math.min(trim + ticks, first + mediaLength);

  // Without this table every sample can be decoded on its own.
  const sync = tables.filter(box => box.type === 'stss').length ? table(bytes, only(tables, 'stss', 'layout'), 4, 'layout') : null;
  const syncAt = i => bytes.readUInt32BE(sync.start + i * 4) - 1;
  if (sync) for (let i = 0, last = -1; i < sync.count; i++) {
    const next = syncAt(i);
    need(next > last && next < samples, 'layout');
    last = next;
    if (i % SLICE === SLICE - 1) await breathe(stopped);
  }

  const {runs, chunks, firstOf, perChunk, entryOf, placeOf} = chunkTables(bytes, tables);
  // Every chunk once: in file order, inside the file, not overlapping, and
  // together holding every sample.
  const runSample = new Uint32Array(runs);
  let chunkEnds = new Float64Array(chunks), to = bounds.start, work = 0;
  sample = 0;
  for (let run = 0; run < runs; run++) {
    const next = firstOf(run + 1), inChunk = perChunk(run);
    need(next > firstOf(run) && next <= chunks && inChunk > 0 && inChunk <= MAX_CHUNK_SAMPLES && entryOf(run) === 1, 'layout');
    runSample[run] = sample;
    for (let chunk = firstOf(run); chunk < next; chunk++) {
      const start = placeOf(chunk);
      need(start >= to && inChunk <= samples - sample, 'layout');
      to = start;
      for (let i = 0; i < inChunk; i++) to += sizeOf(sample++);
      need(to <= bounds.end, 'layout');
      chunkEnds[chunk] = to;
      work += inChunk + 4;
      if (work >= SLICE) { work = 0; await breathe(stopped); }
    }
  }
  need(sample === samples, 'layout');

  // No byte of the video may also be another track's, sound above all. A
  // table that is off by a few bytes would otherwise pass sound for video.
  // Every track has to say where its media lies, and all of it has to be in
  // the one place for media data (provedBy). A shift of all tables at once
  // shows only there.
  let mediaFrom = placeOf(0), mediaTo = to, reach = Math.max(until, ticks / scale);
  for (let i = 0; i < others.length; i++) {
    if (i % 8 === 7) await breathe(stopped);
    const seconds = await otherTrack(bytes, others[i], bounds, movieScale, (from, end) => {
      const chunk = lastWhere(chunks, i => placeOf(i) < end);
      need(chunk < 0 || chunkEnds[chunk] <= from, 'overlap');
      mediaFrom = Math.min(mediaFrom, from);
      mediaTo = Math.max(mediaTo, end);
    }, stopped);
    reach = Math.max(reach, seconds);
  }
  chunkEnds = null;
  // Nothing in the file lasts as long as a movie longer than this.
  need(movieLength - reach * movieScale <= 1 + 1e-6, 'timing');

  // Calls call(sample, offset, size) for every sample touching [from, to),
  // until spent(), asked once for each sample passed, says to stop.
  function visit(from, to, call, spent) {
    for (let chunk = Math.max(0, lastWhere(chunks, i => placeOf(i) <= from)); chunk < chunks; chunk++) {
      let offset = placeOf(chunk);
      if (offset >= to) return;
      const run = lastWhere(runs, i => firstOf(i) <= chunk), inChunk = perChunk(run);
      const base = runSample[run] + (chunk - firstOf(run)) * inChunk;
      for (let i = 0; i < inChunk && offset < to; i++) {
        if (spent()) return;
        const size = sizeOf(base + i);
        if (size && offset + size > from) call(base + i, offset, size);
        offset += size;
      }
    }
  }

  // Media time on the player's clock, in seconds: the nearest number there is.
  const onClock = time => (time - trim) / scale;

  // The sample shown at a time on the player's clock: {sample, seconds}, or
  // {reason}: range (before the first or after the last picture), boundary
  // (two pictures are equally likely) or timing.
  function shown(seconds) {
    let start = -Infinity, chosen = -1, same = 0, next = Infinity, looked = 0;
    // Samples from here on are all shown later than this.
    const from = lastWhere(samples, i => onClock(times[i] + least) <= seconds);
    for (let i = from; i >= 0 && times[i] + most >= start; i--) {
      if (++looked > MAX_SEARCH) return {reason:'timing'};
      const time = shownAt(i);
      if (onClock(time) > seconds || time < start) continue;
      same = time === start ? same + 1 : 1;
      start = time;
      chosen = i;
    }
    if (chosen < 0 || start < trim) return {reason:'range'};
    if (same > 1) return {reason:'timing'};
    for (let i = lastWhere(samples, i => onClock(times[i] + most) <= seconds) + 1; i < samples && times[i] + least < next; i++) {
      if (++looked > MAX_SEARCH) return {reason:'timing'};
      const time = shownAt(i);
      if (onClock(time) > seconds && time < next) next = time;
    }
    // The last picture on screen need not be the last one decoded. It lasts
    // for its own duration, and not beyond the length of the media. Where they
    // differ, the earliest end counts.
    if (next === Infinity) next = Math.min(start + times[chosen + 1] - times[chosen], mediaEnd);
    const begins = onClock(start), ends = Math.min(onClock(next), until);
    if (seconds >= ends) return {reason:'range'};
    if (ends - seconds < GUARD || seconds !== begins && seconds - begins < GUARD) return {reason:'boundary'};
    return {sample:chosen, seconds:begins};
  }

  return {config, samples, visit, shown, sizeOf,
    // Whether a sample is listed as one that can be decoded on its own.
    isSync(index) {
      if (!sync) return true;
      const i = lastWhere(sync.count, n => syncAt(n) <= index);
      return i >= 0 && syncAt(i) === index;
    },
    // Microseconds on the player's clock.
    stamp:index => Math.round(onClock(shownAt(index)) * 1e6),
    // Throws unless the media data, {start, end}, holds every sample of every
    // track.
    provedBy(where) { need(mediaFrom >= where.start && mediaTo <= where.end, 'layout'); return true; },
    memory:times.byteLength + shifts.byteLength + runSample.byteLength};
}

// Resolves to {track} or {reason}: no-index, layout, overlap (video and another
// track claim the same bytes), fragmented, encrypted, video-tracks, codec,
// config, dimensions, interlaced, anamorphic, rotation, timing, edits or
// stopped.
//
// place: {start, end} of the content of the file's one media data box, when
// header is the moov box alone, wherever it lies. Without it, header has to be
// the file's beginning, and the media comes after it.
async function readVideoTrack(header, total, stopped = () => false, place = null) {
  try {
    need(Buffer.isBuffer(header) && header.length > 16 && Number.isSafeInteger(total) && total > header.length, 'no-index');
    return {track:await readTrack(header, total, stopped, place)};
  } catch (error) {
    return {reason:error.reason || 'layout'};
  }
}

module.exports = {readVideoTrack, pictureKind, readConfig}; // readConfig for avc-mkv.js
