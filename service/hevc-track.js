/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// HEVC in a Matroska file, for avc-mkv.js and frame-capture.js. The TV cannot
// decode a single picture of it for the app, so what is kept goes to the
// viewer's own Mac, if the viewer permits that (docs/relay-frame.md). As in
// avc-track.js one narrow case is accepted: Main or Main 10, 4:2:0, 8 or 10
// bits, progressive, square pixels, one layer. Parameter sets (VPS, SPS, PPS)
// are parsed strictly through rbsp_trailing_bits() (hevc-params.js). Slice
// headers are read as far as they say what a picture is, what it depends on and
// where it belongs in the order shown. Nothing is decoded or requested.

const {need} = require('./aac-track').mkv;
const {typeOf, hevcBits, readParameterSets, MAX_PPS, VPS, SPS, PPS} = require('./hevc-params');

const MAX_CONFIG = 8192, MAX_NALS = 128;
const DELIMITER = 35, FILLER = 38, NOTE = 39, LATE_NOTE = 40;
const IDR = 19, IDR_ALONE = 20, IRAP = 16, IRAP_END = 21;

// The setup of the track. sets: the verified parameter sets (VPS, SPS, PPS)
// and no other record types such as encoder SEI notes.
function readHevcConfig(bytes, box) {
  need(box.end - box.start >= 23 && box.end - box.start <= MAX_CONFIG, 'config');
  const config = Buffer.allocUnsafeSlow(box.end - box.start), found = {[VPS]:[], [SPS]:[], [PPS]:[]};
  bytes.copy(config, 0, box.start, box.end);
  const lengthSize = (config[21] & 3) + 1;
  need(config[0] === 1 && !(config[1] & 0xc0) && lengthSize !== 3, 'config');
  let at = 23;
  for (let arrays = config[22]; arrays; arrays--) {
    need(at + 3 <= config.length, 'config');
    const type = config[at] & 63;
    let count = config.readUInt16BE(at + 1);
    need(found[type] || type === NOTE || type === LATE_NOTE, 'config');
    for (at += 3; count; count--) {
      need(at + 2 <= config.length, 'config');
      const size = config.readUInt16BE(at), nal = config.subarray(at += 2, at += size);
      need(at <= config.length && typeOf(nal) === type && nal[1] === 1, 'config');
      if (found[type]) found[type].push(nal);
    }
  }
  need(at === config.length && found[VPS].length === 1 && found[SPS].length === 1 && found[PPS].length >= 1 && found[PPS].length <= MAX_PPS, 'config');
  const sets = [...found[VPS], ...found[SPS], ...found[PPS]];
  const {sequence, pictures} = readParameterSets(sets);
  need((config[1] & 31) === sequence.profile, 'config');
  return {hevc:true, width:sequence.width, height:sequence.height, depth:sequence.depth, sequence, pictures, lengthSize, sets};
}

// The start of a slice, as far as it says to which picture it belongs.
function readSlice({sequence, pictures}, nal, type) {
  const {u, ue} = hevcBits(nal), first = u(1) === 1, entry = type >= IRAP;
  if (entry) u(1);
  const set = ue(63), picture = pictures.get(set);
  need(picture, 'config');
  const dependent = !first && picture.dependent && u(1) === 1, address = first ? 0 : u(sequence.addressBits);
  need(first || address > 0 && address < sequence.blocks, 'config');
  if (dependent) return {address, dependent, set};
  u(picture.extra);
  const kind = ue(2);
  need(!entry || kind === 2, 'config');
  need(!picture.output || u(1) === 1, 'config'); // one that is never shown
  return {address, dependent, set, order:type === IDR || type === IDR_ALONE ? 0 : u(sequence.orderBits)};
}

// What a sample is, or null unless it is one whole picture of a kind accepted.
// It walks the units in it and changes nothing. work.units as in pictureKind.
//   entry     a place to start: all that is shown after it can be decoded from
//             there on (IDR, CRA or BLA)
//   leading   comes after such a place in the file and is shown before it. It
//             may need what came before that place
//   spare     no later picture of its layer needs it
//   order     the lower bits of its place in the order shown
//   slices    bytes of its slices alone, each with four bytes of length
// Slice payloads beyond the slice header are not parsed; damage or unexpected
// bytes inside slice data are left to the decoder.
function hevcPicture(config, bytes, work = {units:MAX_NALS}) {
  let kind = -1, layer = 0, slices = 0, before = null, order = 0, delimited = false, noted = false;
  for (let at = 0, count = 0; at < bytes.length;) {
    if (at + config.lengthSize >= bytes.length || ++count > MAX_NALS || --work.units < 0) return null;
    const length = bytes.readUIntBE(at, config.lengthSize);
    at += config.lengthSize;
    if (length < 3 || length > bytes.length - at) return null;
    const nal = bytes.subarray(at, at += length), type = typeOf(nal);
    if (type >= 0 && type <= 9 || type >= IRAP && type <= IRAP_END) {
      const own = (nal[1] & 7) - 1;
      let slice;
      if (noted || !nal[length - 1] || before && (type !== kind || own !== layer) || type >= IRAP && own) return null;
      try { slice = readSlice(config, nal, type); } catch (_) { return null; }
      if (before ? slice.address <= before.address || slice.set !== before.set || !slice.dependent && slice.order !== order : slice.address) return null;
      if (!before) { kind = type; layer = own; order = slice.order; }
      before = slice;
      slices += 4 + length;
    } else if (before) {
      if (type !== FILLER && type !== LATE_NOTE) return null;
      noted = noted || type === LATE_NOTE;
    } else if (type === DELIMITER) {
      if (delimited) return null;
      delimited = true;
    } else if (type === VPS || type === SPS || type === PPS) {
      // Parameter sets repeated in the media must be the ones declared.
      if (!config.sets.some(set => set.equals(nal))) return null;
    } else if (type !== NOTE) return null;
  }
  return before && {entry:kind >= IRAP, alone:kind === IDR_ALONE, leading:kind >= 6 && kind <= 9, spare:kind < IRAP && kind % 2 === 0, layer, order, slices};
}

// Copies the slices of a sample that hevcPicture() accepted to target, omitting
// non-VCL units (notes, delimiters, filler, repeated parameter sets).
function copySlices(config, bytes, target, to) {
  for (let at = 0; at < bytes.length;) {
    const length = bytes.readUIntBE(at, config.lengthSize), from = at + config.lengthSize;
    at = from + length;
    if (bytes[from] >> 1 > IRAP_END) continue;
    target.writeUInt32BE(length, to);
    bytes.copy(target, to + 4, from, at);
    to += 4 + length;
  }
  return to;
}

// Whether the pictures of a list, in decoding order from an entry on and with
// none that leads, are shown in the order their slices say. Gives each its
// place in it (count).
function countOrder({sequence}, list) {
  const span = 1 << sequence.orderBits;
  let last = list[0].order;
  for (const one of list) {
    const low = (last % span + span) % span, high = last - low;
    one.count = one.order + high + (one.order < low && low - one.order >= span / 2 ? span : one.order > low && one.order - low > span / 2 ? -span : 0);
    if (!one.layer && !one.spare) last = one.count;
  }
  const shown = list.slice().sort((a, b) => a.ticks - b.ticks);
  return shown.every((one, i) => !i || one.ticks > shown[i - 1].ticks && one.count > shown[i - 1].count);
}

// What the Mac gets, in memory of its own: "VHV1", width, height, the number of
// parameter sets and of pictures, two bytes each. Then the size of each set in
// two bytes, and of each picture its size and time in four each. Then the sets
// and the slices, and nothing after them. The last picture is the one wanted.
// The Mac reads the same in companion/scene-facts/video.js.
function packHevc(config, pictures, load) {
  const {sets, width, height} = config, tables = 12 + sets.length * 2 + pictures.length * 8;
  const total = pictures.reduce((sum, one) => sum + one.size, sets.reduce((sum, set) => sum + set.length, tables)), body = Buffer.allocUnsafeSlow(total);
  body.write('VHV1', 0, 'latin1');
  [width, height, sets.length, pictures.length].forEach((value, i) => body.writeUInt16BE(value, 4 + i * 2));
  let at = tables;
  sets.forEach((set, i) => { body.writeUInt16BE(set.length, 12 + i * 2); at += set.copy(body, at); });
  pictures.forEach((one, i) => {
    body.writeUInt32BE(one.size, 12 + sets.length * 2 + i * 8);
    body.writeUInt32BE(one.stamp, 16 + sets.length * 2 + i * 8);
    at = copySlices(config, load(one), body, at);
  });
  need(at === total, 'malformed');
  return body;
}

module.exports = {readHevcConfig, hevcPicture, countOrder, packHevc};
