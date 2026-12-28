// SPDX-License-Identifier: GPL-3.0-or-later
// Synthetic front-indexed MP4 files with an H.264 track whose samples are
// structurally sound but hold only noise and a number. The configuration is
// one x264 wrote, and the slice headers are the ones it asks for. The sound
// between the pictures belongs to a second track with tables of its own, and
// all lengths agree, as in files ffmpeg writes. Every option damages or
// changes one thing.
const {box, full, u16, u32, ue, RECORDS} = require('./media-header-fixture.cjs');

const IDENTITY = [65536, 0, 0, 0, 65536, 0, 0, 0, 1073741824];
const FPS = 24, SCALE = 12288, STEP = SCALE / FPS, MOVIE = 1000;

function random(seed) {
  return () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
}
const unit = payload => Buffer.concat([u32(payload.length), payload]);
// A slice up to where its data begins, for RECORDS.avcC: 4 bits of number, 6
// of order, 3 references, weights, arithmetic coding, deblocking. Its parts by
// name can be replaced; first is where in the picture it starts.
function sliceHead(type, first = 0, head = type === 5 ? 0x65 : 0x41, parts = {}) {
  const list = type === 5 ? {first:ue(first), type:ue(7), set:ue(0), number:'0000', again:ue(0), order:'000000', marking:'00', quality:ue(0), deblocking:ue(0) + ue(0) + ue(0)} :
    {first:ue(first), type:ue(5), set:ue(0), number:'0001', order:'000010', references:'00', weights:ue(0) + ue(0) + '00'.repeat(3), marking:head & 0x60 ? '0' : '', start:ue(0), quality:ue(0), deblocking:ue(0) + ue(0) + ue(0)};
  const text = Object.values(Object.assign(list, parts)).join(''), out = [head];
  for (const byte of text.padEnd(Math.ceil(text.length / 8) * 8, '1').match(/.{8}/g).map(byte => parseInt(byte, 2))) {
    if (byte < 4 && out.length > 2 && !out[out.length - 1] && !out[out.length - 2]) out.push(3);
    out.push(byte);
  }
  return Buffer.from(out);
}
// One picture: a slice of so many bytes with noise and, at its end, the number.
function picture(number, type, size, r, extra = []) {
  const body = Buffer.alloc(size);
  for (let i = 0; i < size; i++) body[i] = 1 + Math.floor(r() * 255);
  sliceHead(type).copy(body);
  for (let i = 0; i < 4; i++) body[size - 1 - i] = 16 + (number >> i * 4 & 15);
  return Buffer.concat([...extra, unit(body)]);
}
const numberOf = sample => { for (let at = 0; ;) {
  const size = sample.readUInt32BE(at), type = sample[at + 4] & 31;
  at += 4 + size;
  if (type === 1 || type === 5) return [4, 3, 2, 1].reduce((sum, i) => sum * 16 + (sample[at - i] & 15), 0);
} };

// groups of `gop` pictures, each I P B B P B B in decoding order. shown[i] is
// when picture i appears, in ticks, before the edit's delay of one picture.
//
// ticks: how long the media says it is, else what its pictures add up to.
// lengths: {media, track, movie} as declared, in place of the right ones.
// version: 1 for 64-bit times in all three headers. audio(places, parts) gives
// the boxes of the sound's tables, from where its chunks are and the right
// boxes by name. audioTrack: null for none, or a whole box. audioTicks: the
// length of the sound. audioEdit: its edit list. moreTracks(places, sounds):
// further tracks. movieUnit: the timescale of the movie.
//
// tail: the index comes after the media, as in a file that was not prepared for
// streaming. behind and after: the boxes right before and after it then.
// brand: the first box. offset is added to every place the tables state.
function movie({gops = 6, gop = 25, sizes = [9000, 2500], durations = () => STEP, seed = 1, scale = SCALE, delay = STEP, perChunk = 12, sound = 400,
  record = RECORDS.avcC, sampleType = 'avc1', entryBoxes = [], tables = [], trackBoxes = [], movieBoxes = [], matrix = IDENTITY, movieMatrix = IDENTITY, flags = 3,
  edit, sync, stts, ctts, stsz, stsc, stco, videoTracks = 1, reference = full('dref', u32(1), box('url ', u32(1))), sample = null, pad = 0,
  ticks = null, lengths = {}, version = 0, audio = null, audioTrack, audioTicks = null, audioEdit = null, moreTracks = () => [], movieUnit = MOVIE, mdatSize = null, between = [box('free', Buffer.alloc(8))],
  tail = false, behind = [], after = [], brand = box('ftyp', Buffer.from('isom'), u32(512)), offset = 0} = {}) {
  const r = random(seed), count = gops * gop, shown = [];
  let time = 0;
  for (let i = 0; i < count; i++) { shown.push(time); time += durations(i); }
  const order = [];
  for (let g = 0; g < gops; g++) {
    order.push(g * gop);
    for (let i = 1; i < gop; i += 3) { const last = Math.min(i + 2, gop - 1); order.push(g * gop + last); for (let b = i; b < last; b++) order.push(g * gop + b); }
  }
  const samples = order.map((number, index) => ({number, index, key:number % gop === 0, pts:shown[number], end:number + 1 < count ? shown[number + 1] : time}));
  samples.forEach(item => {
    item.bytes = picture(item.number, item.key ? 5 : 1, item.key ? sizes[0] : 200 + Math.floor(r() * sizes[1]), r);
    if (sample) item.bytes = sample(item, r) || item.bytes;
  });
  const deltas = samples.map((item, i) => (i + 1 < count ? shown[i + 1] : time) - shown[i]);
  const runs = values => values.reduce((list, value) => { const last = list[list.length - 1]; if (last && last[1] === value) last[0]++; else list.push([1, value]); return list; }, []);
  const rows = (type, list, version = 0) => box(type, u32(version * 16777216), u32(list.length), Buffer.concat(list.map(row => Buffer.concat(row.map(u32)))));
  const chunks = [];
  for (let i = 0; i < count; i += perChunk) chunks.push(samples.slice(i, i + perChunk));
  const rest = count % perChunk, map = [[1, perChunk, 1]];
  if (rest && chunks.length > 1) map.push([chunks.length, rest, 1]); else if (rest) map[0][1] = rest;
  const seconds = time / scale, mediaTicks = ticks === null ? time : ticks, long = Math.round(mediaTicks / scale * movieUnit);
  const shownFor = edit && edit.length >= 28 ? edit[8] ? edit.readUInt32BE(20) : edit.readUInt32BE(16) : long;
  const soundTicks = audioTicks === null ? mediaTicks : audioTicks, wide = n => version ? Buffer.concat([u32(Math.floor(n / 4294967296)), u32(n % 4294967296)]) : u32(n);
  const versioned = (type, ...parts) => box(type, u32(version * 16777216), ...parts), dates = Buffer.alloc(version ? 16 : 8);
  const head = (type, unit, length, ...rest) => versioned(type, dates, u32(unit), wide(length), ...rest);
  const place = (id, length, turned, width, height, loud) => versioned('tkhd', dates, u32(id), u32(0), wide(length), Buffer.alloc(12), u16(loud), u16(0), ...turned.map(u32), u32(width * 65536), u32(height * 65536));
  const given = (name, right) => lengths[name] === undefined ? right : lengths[name];
  const minf = stbl => box('minf', box('dinf', reference), box('stbl', ...stbl));
  // Four samples of sound in each chunk, as long together as the sound is.
  function soundTrack(places) {
    if (audioTrack !== undefined) return audioTrack === null ? [] : [audioTrack];
    if (!sound) return [];
    const n = places.length * 4, each = Math.max(1, Math.floor(soundTicks / n)), parts = {
      stsd:full('stsd', u32(1), box('mp4a', Buffer.alloc(6), u16(1), Buffer.alloc(20))), stts:rows('stts', n > 1 ? [[n - 1, each], [1, soundTicks - each * (n - 1)]] : [[1, soundTicks]]),
      stsz:full('stsz', u32(0), u32(n), Buffer.concat(Array(n).fill(u32(sound / 4)))), stsc:rows('stsc', [[1, 4, 1]]), stco:rows('stco', places.map(at => [at]))};
    return [box('trak', place(2, Math.round(soundTicks / scale * movieUnit), IDENTITY, 0, 0, 256), ...(audioEdit ? [box('edts', audioEdit)] : []),
      box('mdia', head('mdhd', scale, soundTicks, u32(0)), full('hdlr', u32(0), Buffer.from('soun'), Buffer.alloc(12)), minf(audio ? audio(places, parts) : Object.values(parts))))];
  }
  function build(places, sounds) {
    const entry = box(sampleType, Buffer.alloc(6), u16(1), Buffer.alloc(16), u16(1280), u16(720), Buffer.alloc(50), ...(record ? [box('avcC', record)] : []), ...entryBoxes);
    const video = box('trak', place(1, given('track', shownFor), matrix, 1280, 720, 0), ...trackBoxes,
      ...(edit === null ? [] : [box('edts', edit || rows('elst', [[long, delay, 65536]]))]),
      box('mdia', head('mdhd', scale, given('media', mediaTicks), u32(0)), full('hdlr', u32(0), Buffer.from('vide'), Buffer.alloc(12)), minf([
        full('stsd', u32(1), entry), stts || rows('stts', runs(deltas)),
        ...(ctts === null ? [] : [ctts || rows('ctts', runs(samples.map((item, i) => item.pts - shown[i] + delay)))]),
        ...(sync === null ? [] : [rows('stss', (sync ? sync(samples) : samples.filter(item => item.key).map(item => item.index + 1)).map(n => [n]))]),
        stsc || rows('stsc', map), stco ? stco(places) : rows('stco', places.map(n => [n])),
        stsz || full('stsz', u32(0), u32(count), Buffer.concat(samples.map(item => u32(item.bytes.length)))), ...tables])));
    video[video.indexOf('tkhd') + 7] = flags;
    const movieLength = Math.max(shownFor, sound || audioTrack ? Math.round(soundTicks / scale * movieUnit) : 0);
    return Buffer.concat([...(tail ? [] : [brand]), box('moov', head('mvhd', movieUnit, given('movie', movieLength), u32(65536), Buffer.alloc(12), ...movieMatrix.map(u32), Buffer.alloc(28)),
      ...Array(videoTracks).fill(video), ...soundTrack(sounds), ...moreTracks(places, sounds), ...movieBoxes, ...(pad ? [box('udta', Buffer.alloc(pad))] : []))]);
  }
  const header = tail ? brand.length : build(chunks.map(() => 0), chunks.map(() => 0)).length, gap = Buffer.concat(between), places = [], sounds = [], media = [];
  let at = header + gap.length + 8;
  for (const chunk of chunks) {
    const noise = Buffer.alloc(sound, 0x21);          // sound between the pictures
    sounds.push(at);
    media.push(noise); at += sound;
    places.push(at);
    for (const item of chunk) { item.offset = at; media.push(item.bytes); at += item.bytes.length; }
  }
  const moved = list => list.map(at => at + offset), body = Buffer.concat(media), index = build(moved(places), moved(sounds));
  const data = Buffer.concat([gap, u32(mdatSize === null ? body.length + 8 : mdatSize), Buffer.from('mdat'), body]), start = tail ? header + data.length + Buffer.concat(behind).length : brand.length;
  const file = tail ? [brand, data, ...behind, index, ...after] : [index, data, box('free', Buffer.alloc(64))];
  return {file:Buffer.concat(file), header, moov:{start, end:start + index.length - (tail ? 0 : brand.length)}, media:{start:header + gap.length + 8, end:header + data.length}, places, sounds, samples, scale, delay, seconds,
    // The number on screen at a time, by definition.
    at:t => { const item = samples.find(one => t * scale >= one.pts - 1e-6 && t * scale < one.end - 1e-6); return item ? item.number : null; }};
}

module.exports = {movie, picture, sliceHead, numberOf, unit, random, box, full, u16, u32, RECORDS, FPS, SCALE, STEP};
