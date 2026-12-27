// Synthetic media and dialogue for the speech sync tests and measurements.
// Nothing here comes from a real film, recording or subtitle.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const FRAME = 1024 / 48000;
const LC = Buffer.from([0x11, 0x90]); // AAC-LC, 48 kHz, stereo

function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
const normal = r => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

// Frames with recognisable content: any misplaced byte shows.
function frames(count, seed = 1) {
  const r = random(seed);
  return Array.from({length:count}, () => Buffer.from(Array.from({length:180 + Math.floor(r() * 300)}, () => Math.floor(r() * 256))));
}

// ---- MP4

function words(...values) {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => bytes.writeInt32BE(value | 0, i * 4));
  return bytes;
}
function box(type, ...parts) {
  const payload = Buffer.concat(parts);
  return Buffer.concat([words(payload.length + 8), Buffer.from(type, 'latin1'), payload]);
}
const table = (type, rows) => box(type, words(0, rows.length, ...rows.flat()));
const clock = (type, scale, seconds) => box(type, words(0, 0, 0, scale, Math.ceil(seconds * scale), 0));
const handler = type => box('hdlr', words(0, 0), Buffer.from(type), words(0, 0, 0));

function esds(config, {object = 0x40} = {}) {
  const tag = (id, ...parts) => { const payload = Buffer.concat(parts); return Buffer.concat([Buffer.from([id, 0x80, 0x80, 0x80, payload.length]), payload]); };
  return box('esds', words(0), tag(3, Buffer.from([0, 1, 0]),
    tag(4, Buffer.from([object, 0x15, 0, 0, 0, 0, 1, 0xf4, 0, 0, 1, 0xf4, 0]), tag(5, config)), tag(6, Buffer.from([2]))));
}

// A front-indexed MP4 as muxers write it: file type, index with a movie
// header and a video and an audio track, a free box and the media data, in
// which chunks of audio frames lie between larger video chunks. An edit is
// [media time, entries, first media time, seconds]; its length follows from
// the track unless given.
const MOVIE = 1000;
function mp4(units, {config = LC, perChunk = 23, video = 60000, edit = [1024, 1], videoEdit = null, audioTracks = 1, scale = 48000, delta = 1024,
  entry = 'mp4a', channels = 2, rate = 48000, object, fragmented = false, ctts = false, wide = false, reorder = false, lastDelta = null,
  reference = box('url ', words(1)), references = 1, filler = Buffer.alloc(video, 0x21), between = box('free'), long = false, mdat = 0, mdatType = 'mdat'} = {}) {
  const chunks = [];
  for (let i = 0; i < units.length; i += perChunk) chunks.push(units.slice(i, i + perChunk));
  const seconds = ((units.length - 1) * delta + (lastDelta === null ? delta : lastDelta)) / scale, pictures = Math.max(1, Math.ceil(seconds * 24));
  const elst = ([media, count, first, length], track, rate) => box('edts', box('elst', words(0, count, ...(first === undefined ? [] : [first, -1, 65536]),
    Math.ceil((length === undefined ? track - Math.max(0, media) / rate : length) * MOVIE), media, 65536)));
  const places = offsets => wide ? table('co64', offsets.map(value => [0, value])) : table('stco', offsets.map(value => [value]));
  const local = () => box('dinf', box('dref', words(0, references), ...Array(references).fill(reference)));
  function build(at) {
    const offsets = at.map(([, sound]) => sound), runs = [[1, perChunk, 1]];
    const tail = units.length % perChunk;
    if (tail && chunks.length > 1) runs.push([chunks.length, tail, 1]); else if (tail) runs[0][1] = tail;
    const audio = box('trak', box('tkhd', words(0, 0, 0, 2, 0, 0)), ...(edit ? [elst(edit, seconds, scale)] : []), box('mdia', clock('mdhd', scale, seconds), handler('soun'), box('minf',
      local(),
      box('stbl',
        box('stsd', words(0, 1), box(entry, words(0, 1, 0, 0, channels * 65536 + 16, 0, rate * 65536), esds(config, {object}))),
        table('stts', lastDelta === null ? [[units.length, delta]] : [[units.length - 1, delta], [1, lastDelta]]),
        ...(ctts ? [table('ctts', [[units.length, 0]])] : []),
        table('stsc', runs), places(offsets), box('stsz', words(0, 0, units.length, ...units.map(unit => unit.length)))))));
    // One picture a chunk is enough: nothing reads these.
    const picture = box('trak', box('tkhd', words(0, 0, 0, 1, 0, 0)), ...(videoEdit ? [elst(videoEdit, pictures / 24, 24000)] : []),
      box('mdia', clock('mdhd', 24000, pictures / 24), handler('vide'), box('minf', local(),
        box('stbl', box('stsd', words(0, 1), box('avc1', Buffer.alloc(78))), table('stts', [[pictures, 1000]]), table('stsc', [[1, 1, 1]]),
          places(at.map(([picture]) => picture)), box('stsz', words(0, filler.length, chunks.length))))));
    return Buffer.concat([box('ftyp', Buffer.from('isom'), words(512)),
      box('moov', clock('mvhd', MOVIE, seconds), picture, ...Array(audioTracks).fill(audio), ...(fragmented ? [box('mvex')] : [])), between]);
  }
  const start = long ? 16 : 8, parts = [], at = [];
  let next = build(chunks.map(() => [0, 0])).length + start;
  for (const chunk of chunks) {
    const picture = next;
    parts.push(filler); next += filler.length;
    at.push([picture, next]);
    for (const unit of chunk) { parts.push(unit); next += unit.length; }
  }
  if (reorder) at.reverse();
  const body = Buffer.concat(parts), size = body.length + start + mdat; // mdat: how far its stated size is off
  return Buffer.concat([build(at), long ? Buffer.concat([words(1), Buffer.from(mdatType), words(0, size)]) : Buffer.concat([words(size), Buffer.from(mdatType)]), body, Buffer.alloc(64)]);
}
// Up to the end of the index, as the relay holds it.
function mp4Header(file) {
  const first = file.readUInt32BE(0);
  return file.subarray(0, first + file.readUInt32BE(first));
}

// ---- Matroska

function size(n, width = 1) {
  while (n >= 2 ** (7 * width) - 1) width++;
  const bytes = Buffer.alloc(width);
  for (let i = width - 1; i >= 0; i--) { bytes[i] = n % 256; n = Math.floor(n / 256); }
  bytes[0] |= 1 << (8 - width);
  return bytes;
}
function group(id, ...parts) {
  const payload = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(id, 'hex'), size(payload.length), payload]);
}
function value(id, n, width = 1) {
  while (n >= 2 ** (8 * width)) width++;
  const bytes = Buffer.alloc(width);
  for (let i = width - 1; i >= 0; i--) { bytes[i] = n % 256; n = Math.floor(n / 256); }
  return group(id, bytes);
}
function double(id, n) { const bytes = Buffer.alloc(8); bytes.writeDoubleBE(n); return group(id, bytes); }

// Clusters of about five seconds with a video block before every few frames,
// after a seek head and before the cues it points to. cues: 'end', 'front' or
// false; cueShift moves the places they name, picture(i) is a video block.
function mkv(units, {config = LC, codec = 'A_AAC', scale = 1000000, audioTracks = 1, encoding = false, delay = null, trackScale = false, offset = 0,
  lacing = false, groups = false, unknown = false, video = 30000, channels = 2, rate = 48000, padding = -1, paddingFirst = false, perCluster = 234, numbers = [1, 2],
  cues = 'end', cueShift = 0, cueTime = 0, picture:pictureOf = () => Buffer.alloc(video, 0x1f)} = {}) {
  const audio = group('ae', value('d7', numbers[1]), value('83', 2), group('86', Buffer.from(codec)), group('63a2', config),
    ...(encoding ? [group('6d80', group('6240', value('5031', 0)))] : []), ...(delay === null ? [] : [value('56aa', delay)]),
    ...(trackScale ? [double('23314f', 1.001)] : []), group('e1', double('b5', rate), value('9f', channels)));
  const picture = group('ae', value('d7', numbers[0]), value('83', 1), group('86', Buffer.from('V_MPEG4/ISO/AVC')));
  const front = [group('1549a966', value('2ad7b1', scale), double('4489', units.length * FRAME * 1e9 / scale)), group('1654ae6b', picture, ...Array(audioTracks).fill(audio))];
  const parts = [], starts = [];
  let blocks = 0;
  const block = (track, time, flags, data) => { const h = Buffer.alloc(4); h[0] = 0x80 | track; h.writeInt16BE(time, 1); h[3] = flags; return Buffer.concat([h, data]); };
  for (let i = 0; i < units.length; i += perCluster) {
    const ticks = index => Math.round((index * FRAME + offset) * 1e9 / scale), base = ticks(i), inside = [value('e7', base)];
    for (let j = i; j < Math.min(units.length, i + perCluster); j++) {
      if ((j - i) % 8 === 0) inside.push(group('a3', block(1, ticks(j) - base, 0x80, pictureOf(blocks++))));
      const data = block(2, ticks(j) - base, lacing ? 0x04 : groups ? 0 : 0x80, units[j]);
      const discard = j === padding ? [value('75a2', 1000)] : [];
      inside.push(groups ? group('a0', ...(paddingFirst ? discard : []), group('a1', data), ...(paddingFirst ? [] : discard)) : group('a3', data));
    }
    const payload = Buffer.concat(inside);
    starts.push([parts.reduce((sum, part) => sum + part.length, 0), base]);
    parts.push(Buffer.concat([Buffer.from('1f43b675', 'hex'), unknown ? Buffer.from('01ffffffffffffff', 'hex') : size(payload.length, 4), payload]));
  }
  const eight = n => { const bytes = Buffer.alloc(8); bytes.writeUInt32BE(Math.floor(n / 2 ** 32), 0); bytes.writeUInt32BE(n % 2 ** 32, 4); return bytes; };
  const index = first => group('1c53bb6b', ...starts.map(([at, time]) => group('bb', value('b3', time + cueTime), group('b7', value('f7', numbers[0]), group('f1', eight(Math.max(0, first + at + cueShift)))))));
  const seek = to => group('114d9b74', group('4dbb', group('53ab', Buffer.from('1c53bb6b', 'hex')), group('53ac', eight(to))));
  const before = Buffer.concat(front), media = Buffer.concat(parts), fixed = (cues ? seek(0).length : 0) + before.length, early = cues === 'front' ? index(0).length : 0;
  const payload = Buffer.concat([...(cues ? [seek(early ? fixed : fixed + media.length)] : []), before, ...(early ? [index(fixed + early)] : []), media, ...(cues === 'end' ? [index(fixed)] : [])]);
  return Buffer.concat([group('1a45dfa3', group('4282', Buffer.from('matroska'))), Buffer.from('18538067', 'hex'), size(payload.length, 8), payload]);
}

// ---- dialogue

// count utterances from first to last seconds: runs of dialogue, pauses and
// now and then a long stretch without any. These are when people speak.
function script(seed, {count = 1404, first = 32.9, last = 10213} = {}) {
  const r = random(seed), lines = [];
  let t = 0;
  for (let i = 0; i < count; i++) {
    const long = 0.7 + r() * 2.8, kind = r();
    lines.push([t, t + long]);
    t += long + (kind < 0.62 ? 0.12 + r() * 1.3 : kind < 0.94 ? 1.8 + r() * 8 : 15 + r() * 50);
  }
  // Pauses stretch to fill the film; sentences keep their length.
  const scale = (last - first - 4) / lines[count - 1][0];
  return lines.map(([a, b]) => [first + a * scale, first + a * scale + (b - a)])
    .map(([a, b], i, all) => ({start:a, end:i + 1 < count ? Math.max(a + 0.3, Math.min(b, all[i + 1][0] - 0.05)) : b}));
}

// Captions for spoken lines: early or late by a little, held on screen a
// while, some merged, split or missing. shift is added to the captions, so
// it is also the offset that would bring them back.
function captions(lines, seed, {jitter = 0.1, lead = 0, hold = 0.6, merge = 0.12, drop = 0.05, shift = 0, scale = 1} = {}) {
  const r = random(seed), out = [];
  for (let i = 0; i < lines.length; i++) {
    if (r() < drop) continue;
    const start = lines[i].start - lead + normal(r) * jitter;
    let end = lines[i].end;
    if (r() < merge && lines[i + 1] && lines[i + 1].start - end < 1.5) end = lines[++i].end;
    end += r() * hold * 2;
    if (lines[i + 1]) end = Math.max(start + 0.4, Math.min(end, lines[i + 1].start - 0.04));
    out.push({start, end});
  }
  return out.map(c => ({start:Math.round((c.start * scale + shift) * 1000) / 1000, end:Math.round((c.end * scale + shift) * 1000) / 1000}))
    .filter(c => c.start >= 0);
}

// What a detector reports for windows of playback: one byte per 0.02 s,
// 1 where it heard speech. missed and false are per line and per minute.
const STEP = 0.02;
function heard(lines, seed, {from = 600, windows = 8, length = 40, period = 75, missed = 0.08, extra = 1.5, edge = 0.05} = {}) {
  const r = random(seed), out = [];
  const kept = lines.filter(() => r() >= missed).map(line => ({start:line.start + normal(r) * edge, end:line.end + normal(r) * edge}));
  for (let w = 0; w < windows; w++) {
    const start = from + w * period, active = new Uint8Array(Math.round(length / STEP));
    const mark = (a, b) => { for (let i = Math.max(0, Math.ceil((a - start) / STEP)); i < active.length && start + i * STEP < b; i++) active[i] = 1; };
    kept.forEach(line => { if (line.end > start && line.start < start + length) mark(line.start, line.end); });
    for (let n = extra * length / 60; n > 0; n--) if (r() < n) { const a = start + r() * length; mark(a, a + 0.2 + r() * 2); }
    out.push({start, step:STEP, active});
  }
  return out;
}

// The app scripts under test, in an empty world with the given globals.
function app(names = ['speech-activity', 'speech-sync'], globals = {}) {
  const App = {creds:{}, profileId:'p1', lang:'en'};
  const context = vm.createContext({App, window:globals.window || {}, setTimeout, clearTimeout, setInterval, clearInterval,
    Uint8Array, Float32Array, Float64Array, Date, Math, Promise, ...globals});
  names.forEach(name => vm.runInContext(fs.readFileSync(path.join(__dirname, '../app/js', name + '.js'), 'utf8'), context));
  return App;
}

module.exports = {FRAME, LC, STEP, random, normal, frames, box, words, mp4, mp4Header, mkv, script, captions, heard, app};
