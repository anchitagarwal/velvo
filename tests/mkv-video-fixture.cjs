// SPDX-License-Identifier: GPL-3.0-or-later
// Synthetic Matroska files around the numbered pictures of
// relay-frame-fixture.cjs: one H.264 track in simple blocks, sound before each
// picture and now and then a subtitle, with a seek head before and cues after
// the clusters. Every option damages or changes one thing.
const {picture, random, RECORDS} = require('./relay-frame-fixture.cjs');

const hex = text => Buffer.from(text, 'hex');
function size(n, width = 1) {
  while (n >= 2 ** (7 * width) - 1) width++;
  const bytes = Buffer.alloc(width);
  for (let i = width - 1; i >= 0; i--) { bytes[i] = n % 256; n = Math.floor(n / 256); }
  bytes[0] |= 1 << (8 - width);
  return bytes;
}
const UNKNOWN = hex('01ffffffffffffff');
const el = (id, ...parts) => { const payload = Buffer.concat(parts); return Buffer.concat([hex(id), size(payload.length), payload]); };
function num(id, n, width = 1) {
  while (n >= 2 ** (8 * width)) width++;
  const bytes = Buffer.alloc(width);
  for (let i = width - 1; i >= 0; i--) { bytes[i] = n % 256; n = Math.floor(n / 256); }
  return el(id, bytes);
}
const double = (id, n) => { const bytes = Buffer.alloc(8); bytes.writeDoubleBE(n); return el(id, bytes); };
const text = (id, value) => el(id, Buffer.from(value, 'latin1'));
// What comes in a simple block or a block: track, time from the cluster's, flags.
function body(track, time, flags, data) {
  const head = Buffer.alloc(4);
  head[0] = 0x80 | track; head.writeInt16BE(time, 1); head[3] = flags;
  return Buffer.concat([head, data]);
}
const KEY = 0x80, SOUND = 0x21, WORDS = 0x77;

// Pictures as in movie(): groups of `gop`, I P B B P B B in decoding order.
//
// open: how many of the last pictures of a group come only after the first one
// of the next (lead), as HEVC may have it.
// ticks(i): when picture i, as shown, begins. perCluster: pictures in one.
// block(item, plain): elements in place of the simple block of a picture.
// inside(c), between(c): further elements at the start of cluster c and after it.
// doctype, info, codec, record, entry, shape, tracks, extras: what the header
// says; entry, shape and info are added to the plain ones, unless `bare`.
// duration, scan: elements in place of the right duration, or of the flag that
// says progressive.
// seeks: [id, offset from the segment or null for the right one].
// sounds: how many sound tracks, each with soundEntry (2, then 41, 42 and so on).
// soundFrame: ticks between the blocks of each sound track, in place of one
// before each picture. They come in the order of the file, as muxers put them:
// all of each track that begins before the next picture is decoded. soundCodec:
// what the header says they are.
function mkv({gops = 6, gop = 25, open = 0, sizes = [9000, 2500], seed = 1, scale = 1000000, ticks = i => Math.round(i * 1e9 / 24 / scale), perCluster = 40, sound = 400, subtitles = true,
  sounds = 1, soundFrame = 0, soundCodec = 'A_PCM/INT/LIT',
  soundTime = time => time, sample = null, block = null, inside = () => [], between = () => [], base = null, lead = null,
  doctype = 'matroska', ebml = [], info = [], duration = null, codec = 'V_MPEG4/ISO/AVC', record = RECORDS.avcC, entry = [], shape = [], scan = [num('9a', 2)], width = 1280, height = 720, soundEntry = [], tracks = [], videoTracks = 1, type = 1,
  extras = [], seeks = [['1549a966', null], ['1654ae6b', null]], unknownSegment = false, unknownCluster = -1, segmentLonger = 0, cues = true, tail = 0} = {}) {
  const r = random(seed), count = gops * gop, order = [];
  for (let g = 0; g < gops; g++) {
    order.push(g * gop);
    for (let i = 1; i < gop; i += 3) { const last = Math.min(i + 2, gop - 1); order.push(g * gop + last); for (let b = i; b < last; b++) order.push(g * gop + b); }
  }
  if (open) for (let g = 1; g < gops; g++) {
    const leads = number => number < g * gop && number >= g * gop - open, moved = order.filter(leads);
    for (const number of moved) order.splice(order.indexOf(number), 1);
    order.splice(order.indexOf(g * gop) + 1, 0, ...moved);
  }
  const samples = order.map((number, index) => ({number, index, key:number % gop === 0, lead:open > 0 && number < (gops - 1) * gop && number % gop >= gop - open, group:Math.floor(number / gop), pts:ticks(number), end:ticks(number + 1)}));
  for (const item of samples) {
    item.bytes = picture(item.number, item.key ? 5 : 1, item.key ? sizes[0] : 200 + Math.floor(r() * sizes[1]), r);
    if (sample) item.bytes = sample(item, r) || item.bytes;
  }
  // ---- clusters, with the place of each picture counted from the first one
  const clusters = [], starts = [], heard = Array.from({length:sound ? sounds : 0}, (_, k) => k ? 40 + k : 2);
  let at = 0, frames = 0;
  for (let c = 0; c * perCluster < count; c++) {
    const own = samples.slice(c * perCluster, (c + 1) * perCluster), time = base ? base(c, own) : c ? own[0].pts : 0, parts = [num('e7', time), ...inside(c)];
    if (lead && !c) parts.push(...lead);
    for (const item of own) {
      if (soundFrame) for (; frames * soundFrame < ticks(item.index + 1); frames++) for (const track of heard) parts.push(el('a3', body(track, frames * soundFrame - time, KEY, Buffer.alloc(sound, SOUND))));
      else for (const track of heard) parts.push(el('a3', body(track, soundTime(item.pts, item) - time, KEY, Buffer.alloc(sound, SOUND))));
      if (subtitles && item.index % 20 === 7) parts.push(el('a0', el('a1', body(3, item.pts - time, 0, Buffer.alloc(30, WORDS))), num('9b', 800)));
      const plain = el('a3', body(1, item.pts - time, item.key ? KEY : 0, item.bytes)), changed = block && block(item, plain, time);
      parts.push(...(changed || [plain]));
      item.inside = parts.reduce((sum, part) => sum + part.length, 0) - item.bytes.length; // right for a plain one
    }
    const payload = Buffer.concat(parts), head = Buffer.concat([hex('1f43b675'), c === unknownCluster ? UNKNOWN : size(payload.length, 4)]);
    starts.push([at, time]);
    for (const item of own) item.offset = at + head.length + item.inside;
    clusters.push(head, payload, ...between(c));
    at = clusters.reduce((sum, part) => sum + part.length, 0);
  }
  const media = Buffer.concat(clusters);
  // ---- the header
  const video = el('ae', num('d7', 1), num('73c5', 77), num('9c', 0), text('22b59c', 'und'), text('86', codec), num('83', type), num('23e383', 41708333),
    el('e0', num('b0', width), num('ba', height), ...scan, ...shape), num('55ee', 0), ...(record ? [el('63a2', record)] : []), ...entry);
  const listen = track => el('ae', num('d7', track), num('83', 2), text('86', soundCodec), el('e1', double('b5', 48000), num('9f', 1)), ...soundEntry);
  const words = el('ae', num('d7', 3), num('83', 17), text('86', 'S_TEXT/UTF8'));
  const front = {'1549a966':el('1549a966', num('2ad7b1', scale), text('4d80', 'velvo'), ...(duration || [double('4489', ticks(count))]), ...info), '1654ae6b':el('1654ae6b', ...Array(videoTracks).fill(video), ...heard.map(listen), ...(subtitles ? [words] : []), ...tracks)};
  const seek = places => el('114d9b74', ...places.map(([id, place]) => el('4dbb', el('53ab', hex(id)), num('53ac', place, 8))));
  const lengths = seek(seeks.map(([id]) => [id, 0])).length;
  const right = {'1549a966':lengths, '1654ae6b':lengths + front['1549a966'].length};
  const parts = [...Object.values(front), ...extras];
  right['1c53bb6b'] = lengths + parts.reduce((sum, part) => sum + part.length, 0) + media.length;
  const before = Buffer.concat([seek(seeks.map(([id, place]) => [id, place === null ? right[id] : place])), ...parts]);
  const index = cues ? el('1c53bb6b', ...starts.map(([place, time]) => el('bb', num('b3', time), el('b7', num('f7', 1), num('f1', before.length + place, 8))))) : Buffer.alloc(0);
  const payload = Buffer.concat([before, media, index]);
  const top = Buffer.concat([el('1a45dfa3', num('42f7', 1), num('42f2', 4), num('42f3', 8), text('4282', doctype), num('4287', 4), num('4285', 2), ...ebml), hex('18538067'), unknownSegment ? UNKNOWN : size(payload.length + segmentLonger, 8)]);
  const header = top.length + before.length;
  for (const item of samples) item.offset += header;
  const file = Buffer.concat([top, payload, Buffer.alloc(tail, 0x5a)]), second = 1e9 / scale;
  return {file, header, clusters:starts.map(([place]) => header + place), end:header + media.length, samples, scale:second, seconds:ticks(count) / second,
    at:t => { const item = samples.find(one => t * second >= one.pts - 1e-6 && t * second < one.end - 1e-6); return item ? item.number : null; }};
}

module.exports = {mkv, el, num, double, text, body, hex, size, KEY, SOUND, WORDS};
