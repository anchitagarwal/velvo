/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Strict parser for supported HEVC parameter sets (VPS, SPS, PPS) through
// rbsp_trailing_bits(). Self-contained with zero runtime dependencies so
// service/hevc-params.js and companion/scene-facts/hevc-params.js stay
// identical and each package remains standalone.
//
// Accepts one narrow, verifiable case: Main or Main 10, 4:2:0, 8 or 10 bits,
// progressive, square pixels, single layer, no VPS/SPS/PPS extensions, no
// slice-header extensions, valid emulation-prevention sequences, and zero
// bytes after rbsp_trailing_bits().

const MAX_PPS = 8, MAX_WIDTH = 4096, MAX_HEIGHT = 2304;
const VPS = 32, SPS = 33, PPS = 34;

function need(ok, reason) {
  if (ok) return;
  const error = new Error(reason);
  error.reason = reason;
  throw error;
}

// The type of a single-layer HEVC NAL unit with non-zero temporal id, or -1.
const typeOf = nal => Buffer.isBuffer(nal) && nal.length > 2 && !(nal[0] & 0x81) && !(nal[1] & 0xf8) && nal[1] & 7 ? nal[0] >> 1 : -1;

// Strict RBSP bit reader for an HEVC NAL unit (2-byte header). Rejects
// forbidden 00 00 00/01/02 sequences and invalid 00 00 03 escapes (at EOF or
// before a byte > 0x03). finish() enforces rbsp_trailing_bits() with zero
// remaining bytes.
function hevcBits(nal) {
  need(Buffer.isBuffer(nal) && nal.length >= 3, 'config');
  let at = 2, zeros = 0, byte = 0, left = 0;
  function bit() {
    if (!left) {
      need(at < nal.length, 'config');
      if (zeros >= 2) {
        need(nal[at] >= 3, 'config');
        if (nal[at] === 3) {
          at++;
          zeros = 0;
          need(at < nal.length && nal[at] <= 3, 'config');
        }
      }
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
  function ue(most = 0xffffffff) {
    let z = 0;
    while (!bit()) need(++z <= 31, 'config');
    const value = 2 ** z - 1 + u(z);
    need(value <= most, 'config');
    return value;
  }
  function se(least, most) {
    const code = ue(), value = code & 1 ? (code + 1) / 2 : -code / 2;
    need(value >= least && value <= most, 'config');
    return value;
  }
  function finish() {
    need(bit() === 1, 'config');
    while (left) need(bit() === 0, 'config');
    need(at === nal.length, 'config');
  }
  return {u, ue, se, finish};
}

// profile_tier_level(1, maxNumSubLayersMinus1) per ITU-T H.265 7.3.3.
function readProfile({u}, layers) {
  function description() {
    need(u(2) === 0, 'codec');
    u(1);
    const profile = u(5), compatibility = u(32);
    // Only Main and Main 10. Decline other constraint layouts and
    // single-picture streams. The final inbld flag is separate.
    need((profile === 1 || profile === 2) && !(compatibility & ~0x60000000), 'codec');
    u(1);
    need(u(1) === 0, 'interlaced');
    u(2);
    need(u(43) === 0, 'config');
    u(1);
    return profile;
  }
  const profile = description();
  u(8);
  const parts = [];
  for (let i = 0; i < layers; i++) parts.push([u(1), u(1)]);
  if (layers) need(u(2 * (8 - layers)) === 0, 'config');
  for (const [described, level] of parts) {
    if (described) description();
    if (level) u(8);
  }
  return profile;
}

function skipScaling({u, ue, se}) {
  for (let size = 0; size < 4; size++) for (let matrix = 0; matrix < 6; matrix += size === 3 ? 3 : 1) {
    if (!u(1)) { ue(5); continue; }
    if (size > 1) se(-7, 247);
    for (let i = Math.min(64, 1 << 4 + size * 2); i; i--) se(-128, 127);
  }
}

// st_ref_pic_set() in SPS per ITU-T H.265 7.3.7.
function skipReferences({u, ue}, count) {
  const sizes = [];
  for (let i = 0; i < count; i++) {
    if (i && u(1)) {
      u(1); ue(32767);
      let size = 0;
      for (let j = 0; j <= sizes[i - 1]; j++) if (u(1) || u(1)) size++;
      need(size <= 16, 'config');
      sizes.push(size);
      continue;
    }
    const size = ue(16) + ue(16);
    need(size <= 16, 'config');
    for (let j = 0; j < size; j++) { ue(32767); u(1); }
    sizes.push(size);
  }
}

// hrd_parameters() + sub_layer_hrd_parameters() per ITU-T H.265 E.2.2 & E.2.3.
function skipHrd({u, ue}, common, layers) {
  let nalHrd = 0, vclHrd = 0, subPic = 0;
  if (common) {
    nalHrd = u(1); vclHrd = u(1);
    if (nalHrd || vclHrd) {
      subPic = u(1);
      if (subPic) { u(8); u(5); u(1); u(5); }
      u(4); u(4);
      if (subPic) u(4);
      u(5); u(5); u(5);
    }
  }
  for (let i = 0; i <= layers; i++) {
    let fixed = u(1);
    if (!fixed) fixed = u(1);
    let lowDelay = 0;
    if (fixed) ue(2047); else lowDelay = u(1);
    const cpbCnt = lowDelay ? 0 : ue(31);
    for (const present of [nalHrd, vclHrd]) if (present) {
      for (let j = 0; j <= cpbCnt; j++) {
        ue(0xfffffffe); ue(0xfffffffe);
        if (subPic) { ue(0xfffffffe); ue(0xfffffffe); }
        u(1);
      }
    }
  }
}

// video_parameter_set_rbsp() per ITU-T H.265 7.3.2.1.
function readVps(nal) {
  need(typeOf(nal) === VPS && nal[1] === 1, 'config');
  const read = hevcBits(nal), {u, ue, finish} = read;
  const id = u(4);
  need(u(1) === 1 && u(1) === 1, 'config');
  need(u(6) === 0, 'codec');
  const layers = u(3);
  need(layers <= 6, 'config');
  u(1);
  need(u(16) === 0xffff, 'config');
  const profile = readProfile(read, layers);
  need(profile === 1 || profile === 2, 'codec');
  for (let i = u(1) ? 0 : layers; i <= layers; i++) { ue(15); ue(15); ue(0xffffffff); }
  need(u(6) === 0, 'codec');
  need(ue(0) === 0, 'config');
  if (u(1)) {
    need(u(32) > 0 && u(32) > 0, 'config');
    if (u(1)) ue(0xfffffffe);
    const hrds = ue(1);
    for (let i = 0; i < hrds; i++) {
      ue(0);
      skipHrd(read, i === 0 || u(1) === 1, layers);
    }
  }
  need(u(1) === 0, 'config'); // vps_extension_flag
  finish();
  return {id, layers, profile};
}

// seq_parameter_set_rbsp() + vui_parameters() per ITU-T H.265 7.3.2.2.1 & E.2.1.
function readSps(nal) {
  need(typeOf(nal) === SPS && nal[1] === 1, 'config');
  const read = hevcBits(nal), {u, ue, finish} = read;
  const parent = u(4), layers = u(3);
  need(layers <= 6, 'config');
  u(1);
  const profile = readProfile(read, layers), id = ue(15);
  need(ue(3) === 1 && (profile === 1 || profile === 2), 'codec'); // 4:2:0
  const codedWidth = ue(MAX_WIDTH + 64), codedHeight = ue(MAX_HEIGHT + 64);
  let width = codedWidth, height = codedHeight;
  if (u(1)) {
    width -= 2 * (ue(MAX_WIDTH) + ue(MAX_WIDTH));
    height -= 2 * (ue(MAX_HEIGHT) + ue(MAX_HEIGHT));
  }
  need(width >= 16 && height >= 16 && width <= MAX_WIDTH && height <= MAX_HEIGHT, 'dimensions');
  const depth = 8 + ue(8);
  need(depth === 8 + ue(8) && (depth === 8 || depth === 10 && profile === 2), 'codec');
  const orderBits = ue(12) + 4;
  for (let i = u(1) ? 0 : layers; i <= layers; i++) { ue(15); ue(15); ue(0xffffffff); }
  const least = ue(3) + 3, diffMaxMin = ue(3), log2Ctb = least + diffMaxMin, block = 1 << log2Ctb;
  need(block >= 16 && block <= 64, 'config');
  need(codedWidth % (1 << least) === 0 && codedHeight % (1 << least) === 0, 'dimensions');
  ue(3); ue(3); ue(4); ue(4);
  const scalingEnabled = u(1) === 1;
  if (scalingEnabled && u(1)) skipScaling(read);
  u(2);
  if (u(1)) { u(4); u(4); ue(2); ue(2); u(1); }
  skipReferences(read, ue(64));
  if (u(1)) for (let count = ue(32); count; count--) { u(orderBits); u(1); }
  u(2);
  if (u(1)) {
    if (u(1)) {                       // aspect_ratio_info_present_flag
      const shape = u(8);
      need(shape <= 1 || shape === 255 && u(16) === u(16), 'anamorphic');
    }
    if (u(1)) u(1);                   // overscan_info_present_flag
    if (u(1)) { u(4); if (u(1)) u(24); } // video_signal_type_present_flag
    if (u(1)) { ue(5); ue(5); }       // chroma_loc_info_present_flag
    u(1);                             // neutral_chroma_indication_flag
    need(u(1) === 0, 'interlaced');   // field_seq_flag
    u(1);                             // frame_field_info_present_flag
    if (u(1)) need(!(ue(MAX_WIDTH) + ue(MAX_WIDTH) + ue(MAX_HEIGHT) + ue(MAX_HEIGHT)), 'dimensions');
    if (u(1)) {                       // vui_timing_info_present_flag
      need(u(32) > 0 && u(32) > 0, 'config');
      if (u(1)) ue(0xfffffffe);
      if (u(1)) skipHrd(read, true, layers);
    }
    if (u(1)) { u(3); ue(4095); ue(16); ue(16); ue(16); ue(15); } // bitstream_restriction_flag
  }
  need(u(1) === 0, 'config');         // sps_extension_present_flag
  finish();
  const ctbCols = Math.ceil(codedWidth / block), ctbRows = Math.ceil(codedHeight / block), blocks = ctbCols * ctbRows;
  return {id, parent, layers, profile, depth, width, height, orderBits, diffMaxMin, log2Ctb, scalingEnabled, ctbCols, ctbRows, blocks, addressBits: Math.ceil(Math.log2(blocks))};
}

// pic_parameter_set_rbsp() per ITU-T H.265 7.3.2.3.1.
function readPps(nal, sequence) {
  need(typeOf(nal) === PPS && nal[1] === 1, 'config');
  const read = hevcBits(nal), {u, ue, se, finish} = read;
  const id = ue(63);
  need(ue(15) === sequence.id, 'config');
  const dependent = u(1) === 1, output = u(1) === 1, extra = u(3);
  u(2);
  ue(14); ue(14);
  se(-(26 + 6 * (sequence.depth - 8)), 25);
  u(2);
  if (u(1)) ue(sequence.diffMaxMin);
  se(-12, 12); se(-12, 12);
  u(4);
  const tiles = u(1) === 1;
  u(1);
  if (tiles) {
    const cols = ue(Math.min(19, sequence.ctbCols - 1)), rows = ue(Math.min(21, sequence.ctbRows - 1));
    need(cols > 0 || rows > 0, 'config');
    if (!u(1)) {
      let sumW = 0, sumH = 0;
      for (let i = 0; i < cols; i++) { sumW += ue(sequence.ctbCols - 1) + 1; need(sumW < sequence.ctbCols, 'config'); }
      for (let i = 0; i < rows; i++) { sumH += ue(sequence.ctbRows - 1) + 1; need(sumH < sequence.ctbRows, 'config'); }
    }
    u(1);
  }
  u(1);
  if (u(1)) {
    u(1);
    if (!u(1)) { se(-6, 6); se(-6, 6); }
  }
  if (u(1)) { need(sequence.scalingEnabled, 'config'); skipScaling(read); }
  u(1);
  ue(sequence.log2Ctb - 2);
  need(u(1) === 0, 'config'); // slice_segment_header_extension_present_flag
  need(u(1) === 0, 'config'); // pps_extension_present_flag
  finish();
  return {id, dependent, output, extra};
}

// Validates [vps, sps, ...pps] completely through rbsp_trailing_bits() and
// checks cross-set consistency.
function readParameterSets(sets) {
  need(Array.isArray(sets) && sets.length >= 3 && sets.length <= 2 + MAX_PPS, 'config');
  const vps = readVps(sets[0]), sequence = readSps(sets[1]), pictures = new Map();
  need(vps.id === sequence.parent && vps.profile === sequence.profile && sequence.layers <= vps.layers, 'config');
  for (let i = 2; i < sets.length; i++) {
    const picture = readPps(sets[i], sequence);
    need(!pictures.has(picture.id), 'config'); // which one counts would be a guess
    pictures.set(picture.id, picture);
  }
  return {vps, sequence, pictures, width: sequence.width, height: sequence.height, depth: sequence.depth};
}

module.exports = {typeOf, hevcBits, readVps, readSps, readPps, readParameterSets, MAX_PPS, MAX_WIDTH, MAX_HEIGHT, VPS, SPS, PPS};
