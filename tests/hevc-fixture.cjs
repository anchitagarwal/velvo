// SPDX-License-Identifier: GPL-3.0-or-later
// Synthetic Matroska files with an HEVC track, on mkv-video-fixture.cjs. The
// setup is one x265 wrote for 1920 x 800, without the note it adds. The slices
// begin as that setup asks for and then hold only noise and a number, so
// nothing here can be decoded. Real video is in tools/browser-fixture/run-scene-video.cjs.
const {mkv, el, num, text} = require('./mkv-video-fixture.cjs');
const {ue, u32} = require('./media-header-fixture.cjs');

const hex = value => Buffer.from(value, 'hex');
const MAIN = hex('01016000000090000000000078f000fcfdf8f800000f03200001001840010c01ffff0160000003009000000300000300789598092100010029420101016000000300900000030000030078a003c08032165959a4932bc05a02000007d20000bb801022000100074401c172b46240');
const MAIN10 = hex('01022000000090000000000078f000fcfdfafa00000f03200001001840010c01ffff0220000003009000000300000300789598092100010029420101022000000300900000030000030078a003c080321365959a4932bc05a02000007d20000bb80122000100074401c172b46240');
const PPS = hex('4401c172b46240'), NOTE = Buffer.concat([hex('4e01'), Buffer.from('a note of the encoder')]);
const IDR = 20, CRA = 21, LEAD = 8, LEAD_USED = 9, SPARE = 0, USED = 1;

const unit = nal => Buffer.concat([u32(nal.length), nal]);
// A slice of a type, with the lower bits of its place in the order shown. bits:
// its first bits, in place of the right ones.
function slice(type, order, size, r, {layer = 0, bits = null, first = true} = {}) {
  const entry = type >= 16, kind = entry ? 2 : type % 2 ? 1 : 0;
  const start = bits || (first ? '1' : '0') + (entry ? '0' : '') + ue(0) + (first ? '' : '000000111') + ue(kind) + (type === 19 || type === 20 ? '' : (order & 255).toString(2).padStart(8, '0'));
  const head = [type << 1, layer + 1].concat(start.padEnd(Math.ceil(start.length / 8) * 8, '1').match(/.{8}/g).map(byte => parseInt(byte, 2))), body = Buffer.alloc(size);
  for (let i = 0; i < size; i++) body[i] = 4 + Math.floor(r() * 251);
  Buffer.from(head).copy(body);
  return body;
}

// open: pictures that come after the first one of the next group and are shown
// before it. delay: how late the sound says it is, in nanoseconds. notes: a
// delimiter, a note and the parameter set before each entry, as encoders do.
function hevc({open = 0, delay = 0, notes = true, record = MAIN10, soundEntry = [], sample = null, ...options} = {}) {
  const gop = options.gop || 25;
  const film = mkv({codec:'V_MPEGH/ISO/HEVC', record, width:1920, height:800, open, gop, soundEntry:[...(delay ? [num('56aa', delay)] : []), ...soundEntry], ...options, sample(item, r) {
    const type = item.key ? open && item.number ? CRA : IDR : item.lead ? LEAD + item.number % 2 : item.number % 3 ? SPARE : USED;
    item.type = type;
    item.order = open ? item.number : item.number % gop;
    item.slice = slice(type, item.order, item.key ? 4000 : 200 + Math.floor(r() * 1500), r);
    const own = sample && sample(item, r);
    return own || Buffer.concat([...(notes && item.key ? [unit(hex('460150')), unit(PPS), unit(NOTE)] : []), unit(item.slice)]);
  }});
  return film;
}

// What packHevc() made: {width, height, sets, units:[{stamp, slices}]}.
function unpack(body) {
  const sets = body.readUInt16BE(8), units = body.readUInt16BE(10);
  let at = 12 + sets * 2 + units * 8;
  const take = size => body.subarray(at, at += size), out = {magic:body.toString('latin1', 0, 4), width:body.readUInt16BE(4), height:body.readUInt16BE(6)};
  out.sets = Array.from({length:sets}, (_, i) => take(body.readUInt16BE(12 + i * 2)));
  out.units = Array.from({length:units}, (_, i) => ({stamp:body.readUInt32BE(16 + sets * 2 + i * 8), bytes:take(body.readUInt32BE(12 + sets * 2 + i * 8))}));
  out.rest = body.length - at;
  return out;
}

module.exports = {hevc, slice, unit, unpack, MAIN, MAIN10, PPS, NOTE, IDR, CRA, LEAD, LEAD_USED, SPARE, USED, el, num, text, hex};
