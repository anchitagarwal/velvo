'use strict';
// HEVC for the paused picture: what the TV reads of a file and keeps, what it
// hands on and when, the way over verified TLS to the Mac, and the permission.
// Media is synthetic (hevc-fixture.cjs) and the program that decodes is played
// by a small stand-in, except in the test of the real one. Real video through
// all of it is in tools/browser-fixture/run-scene-video.cjs.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { hevc, slice, unit, unpack, MAIN, MAIN10, PPS, NOTE, IDR, CRA, SPARE, USED, num, el, hex } = require('./hevc-fixture.cjs');
const { mkv } = require('./mkv-video-fixture.cjs');
const { random } = require('./relay-frame-fixture.cjs');
const { loadService } = require('./luna-fixture.cjs');
const { NAME, ADDRESS, CA, LEAF, authority, loopback } = require('./scene-facts-tls.cjs');
const { facts, work } = require('./scene-facts-fixture.cjs');
const { readMkvVideo } = require('../service/avc-mkv');
const { hevcPicture } = require('../service/hevc-track');
const { createFrameCapture } = require('../service/frame-capture');
const bridge = require('../service/scene-facts');
const root = '../companion/scene-facts/';
const { createVideo, readVideo, build, programIn, SAMPLE, BYTES } = require(root + 'video.js');
const { VisionError } = require(root + 'vision.js');
const { createService } = require(root + 'service.js');
const { createServer, createPairing } = require(root + 'server.js');
const { assemble } = require(root + 'cli.js');
const config = require(root + 'config.js');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (check, what = 'it') => { for (let i = 0; i < 800 && !check(); i++) await wait(5); assert.ok(check(), what); };
const DELAY = 5333333, GUARD = 0.0005;

// ---- the file

const readerOf = (options, wanted = true) => { const film = hevc({ gops: 2, gop: 6, ...options }); return readMkvVideo(film.file.subarray(0, 65536), film.file.length, undefined, wanted); };
const reasonOf = (options, wanted) => readerOf(options, wanted).reason;

test('Main and Main 10 are read, only if that is wanted, and AVC is as before', () => {
  for (const [record, depth] of [[MAIN, 8], [MAIN10, 10]]) {
    const { track } = readerOf({ record });
    assert.deepEqual([track.config.hevc, track.config.width, track.config.height, track.config.depth, track.config.sets.length, track.delay], [true, 1920, 800, depth, 3, 0]);
  }
  assert.equal(reasonOf({}, false), 'codec');
  const film = mkv({ gops: 2, gop: 6 }), avc = wanted => readMkvVideo(film.file.subarray(0, 65536), film.file.length, undefined, wanted);
  assert.deepEqual([avc(true).track.config.codec, avc(false).track.config.codec], ['avc1.64001f', 'avc1.64001f'].map(() => avc(false).track.config.codec));
  const late = mkv({ gops: 2, gop: 6, soundEntry: [num('56aa', DELAY)] });
  assert.equal(readMkvVideo(late.file.subarray(0, 65536), late.file.length, undefined, true).reason, 'edits', 'a delay counts for HEVC only');
});

test('a setup that is not whole, not plain or not one of the two is refused', () => {
  const change = (at, value) => { const copy = Buffer.from(MAIN10); copy[at] = value; return copy; }, sps = MAIN10.indexOf(hex('4201'));
  const bad = { 'no sets at all': Buffer.concat([MAIN10.subarray(0, 22), Buffer.from([0])]), 'one array less than it says': change(22, 4), 'cut off': MAIN10.subarray(0, -3), 'more behind it': Buffer.concat([MAIN10, Buffer.alloc(3)]),
    'version': change(0, 0), 'three bytes of length': change(21, 0x0e), 'another profile outside than inside': change(1, 1), 'profile 4 on both sides': (() => { const copy = change(1, 4); copy[sps + 3] = 4; return copy; })(),
    'a PPS where the VPS belongs': change(23, 34), 'nothing': Buffer.alloc(0) };
  for (const [name, record] of Object.entries(bad)) assert.match(reasonOf({ record }) || 'none', /^(?:config|codec)$/, name);
  // Whatever is cut or changed in it: an answer, never an error of its own.
  const r = random(9);
  for (let i = 0; i < 400; i++) assert.match(readerOf({ record: change(Math.floor(r() * MAIN10.length), Math.floor(r() * 256)) }).reason || 'fine', /^[a-z-]+$/);
  assert.equal(reasonOf({ width: 1920, height: 816 }), 'dimensions');
  assert.equal(reasonOf({ scan: [num('9a', 1)] }), 'interlaced');
  assert.equal(reasonOf({ entry: [el('41e4', num('41e7', 1))] }), 'codec', 'a second layer in additions');
});

test('only a small delay of the sound is allowed for, and nothing else that moves a clock', () => {
  assert.equal(readerOf({ delay: DELAY }).track.delay, 0.005333333);
  assert.equal(readerOf({ delay: 20000000 }).track.delay, 0.02);
  for (const [name, options] of Object.entries({ 'a longer delay': { delay: 20000001 }, 'of the video': { entry: [num('56aa', DELAY)] }, 'an offset': { soundEntry: [num('537f', 1)] }, 'both': { delay: DELAY, soundEntry: [num('537f', 1)] },
    'a linked segment': { info: [el('3eb923', Buffer.alloc(16, 1))] }, 'ordered chapters': { extras: [el('1043a770', el('45b9', num('45dd', 1)))] } })) assert.equal(reasonOf(options), 'edits', name);
  const words = el('ae', num('d7', 4), num('83', 17), num('56aa', DELAY));
  assert.equal(reasonOf({ tracks: [words] }), 'edits', 'of subtitles');
  const other = el('ae', num('d7', 4), num('83', 2), num('56aa', 9000000));
  assert.equal(readerOf({ delay: DELAY, tracks: [other] }).track.delay, 0.009, 'the longest of all sound tracks');
});

// ---- the picture

const kept = (film, options = {}) => {
  const log = { end: null }, capture = log.capture = createFrameCapture({ container: 'mkv', single: true, hevc: true, header: film.file.subarray(0, 65536), total: film.file.length, now: () => 0, held: () => [], index: () => ({ state: 'none', bytes: null }),
    onEnd(reason) { log.end = reason; }, ...options });
  log.feed = (from = 0, to = film.file.length, step = 20000) => { for (let at = from; at < to; at += step) capture.observe(at, film.file.subarray(at, Math.min(to, at + step))); return log; };
  log.at = number => capture.take(middle(film, number));
  return log;
};
const middle = (film, number) => { const item = film.samples.find(one => one.number === number); return (item.pts + item.end) / 2 / film.scale; };
// The number of the picture of an answer, after looking at all of what goes out.
function whole(film, answer) {
  assert.equal(answer.reason, undefined);
  const out = unpack(answer.body), last = film.samples.find(item => item.pts / film.scale === answer.seconds), first = film.samples.filter(item => item.key && item.index <= last.index && item.pts <= last.pts).at(-1);
  assert.deepEqual([out.magic, out.width, out.height, out.sets.length, out.rest], ['VHV1', 1920, 800, 3, 0]);
  const wanted = film.samples.slice(first.index, last.index + 1).filter(item => !item.lead && (item.type !== SPARE || item === last));
  assert.equal(out.units.length, wanted.length);
  wanted.forEach((item, i) => {
    assert.ok(out.units[i].bytes.equals(unit(item.slice)), 'the slice and nothing else');
    assert.equal(out.units[i].stamp, Math.round((item.pts - first.pts) / film.scale * 1e6));
  });
  assert.deepEqual(readVideo(answer.body), { width: 1920, height: 800, stamp: answer.stamp }, 'the Mac reads the same');
  assert.equal(answer.body.indexOf(NOTE.subarray(2)), -1);
  return last.number;
}

test('each time gives the picture on screen or none, whichever way the player counts the delay of the sound', () => {
  const r = random(5), uneven = i => i * 40 + i % 3 * 11;
  const films = [hevc(), hevc({ record: MAIN }), hevc({ delay: DELAY }), hevc({ delay: 20000000, ticks: i => i * 60 }), hevc({ open: 2, delay: DELAY }), hevc({ open: 4, gop: 30 }), hevc({ ticks: uneven, delay: 6500000 }), hevc({ gop: 60, gops: 3, perCluster: 7, delay: DELAY })];
  for (const film of films) {
    const run = kept(film).feed(), delay = readMkvVideo(film.file.subarray(0, 65536), film.file.length, undefined, true).track.delay, margin = GUARD + 0.001 + delay, why = {};
    let hits = 0;
    for (let i = 0; i < 1500; i++) {
      const t = r() * film.seconds, answer = run.capture.take(t), edge = Math.min(...film.samples.map(item => Math.abs(item.pts / film.scale - t)));
      if (answer.reason) {
        why[answer.reason] = (why[answer.reason] || 0) + 1;
        if (answer.reason === 'boundary') assert.ok(edge <= margin + 1e-8);
        if (answer.reason === 'leading') assert.ok(film.samples.find(item => item.number === film.at(t)).lead);
        continue;
      }
      const number = whole(film, answer);
      for (const shift of [-delay, 0, delay]) assert.equal(film.at(t + shift), number, 'the same under each reading of the clock');
      assert.ok(edge > margin);
      hits++;
    }
    assert.ok(hits > 300 && why.boundary > 0, JSON.stringify([hits, why]));
    assert.deepEqual(Object.keys(why).filter(name => !['boundary', 'missing', 'range', 'leading'].includes(name)), []);
    assert.equal(run.end, null);
  }
});

test('both sides of a change of picture are refused as far as the delay reaches', () => {
  const film = hevc({ delay: DELAY, ticks: i => i * 42 }), run = kept(film).feed(), margin = GUARD + 0.001 + DELAY / 1e9;
  for (const number of [1, 7, 25, 40]) {
    const start = number * 0.042;
    for (const offset of [-margin, -0.005, -0.001, 0, 0.001, 0.005, margin]) assert.equal(run.capture.take(start + offset).reason, 'boundary', `${number} ${offset}`);
    assert.equal(whole(film, run.capture.take(start - margin - 0.0001)), number - 1);
    assert.equal(whole(film, run.capture.take(start + margin + 0.0001)), number);
  }
});

test('the end of a picture has to be certain: by the next in the count, or by the whole group', () => {
  // In decoding order 0, 3, 1, 2, 6, 4, 5. With 3 there but not 1, 0 could end anywhere.
  const film = hevc({ gop: 24 }), run = kept(film), after = number => { const item = film.samples.find(one => one.number === number); return item.offset + item.bytes.length; };
  let fed = 0;
  const feed = to => { run.feed(fed, to); fed = to; };
  feed(after(3));
  assert.equal(run.at(0).reason, 'missing');
  feed(after(1));
  assert.equal(whole(film, run.at(0)), 0);
  assert.equal(run.at(1).reason, 'missing');
  feed(after(2));
  assert.deepEqual([whole(film, run.at(1)), whole(film, run.at(2))], [1, 2]);
  assert.equal(run.at(3).reason, 'missing');
  // With gaps in the count only the next place to start tells, and with one
  // that others may be shown before, the first picture that is not.
  const gaps = hevc({ gop: 24, open: 0, notes: false, sample: item => unit(slice(item.key ? CRA : item.type, item.number * 2, 300, random(item.number))) }), all = kept(gaps), end = name => { const item = gaps.samples.find(one => one.number === name); return item.offset + item.bytes.length; };
  all.feed(0, end(24));
  assert.equal(all.at(5).reason, 'missing');
  all.feed(end(24), end(27));
  assert.equal(all.at(5).reason, undefined);
});

test('pictures right after a place to start that are shown before it are never given, nor sent', () => {
  const film = hevc({ open: 3, gop: 24, gops: 4 }), run = kept(film).feed();
  for (const { number, lead } of film.samples.filter(item => item.number < 72)) {
    const answer = run.at(number);
    if (lead) assert.equal(answer.reason, 'leading', String(number)); else assert.equal(whole(film, answer), number);
  }
  // An IDR_N_LP may not be followed by a leading picture, and a leading picture
  // after a CRA may not fall at or before a picture that preceded the CRA.
  const afterIdr = kept(hevc({ open: 2, gop: 24, gops: 3, sample: item => item.number === 24 ? unit(slice(IDR, 0, 4000, random(1))) : null })).feed();
  assert.equal(afterIdr.end, 'timing');
  const overlap = kept(hevc({ open: 2, gop: 24, gops: 3, ticks: i => Math.round((i === 22 ? 20 : i) * 1e9 / 24 / 1e6) })).feed();
  assert.equal(overlap.end, 'timing');
});

test('times that contradict the order of the slices, and samples that are not one whole picture, give nothing', () => {
  const swapped = hevc({ gop: 24, sample: item => item.number === 30 || item.number === 31 ? unit(slice(item.type, 61 - item.number - 24, 300, random(1))) : null }), run = kept(swapped).feed();
  assert.equal(run.at(40).reason, 'timing');
  assert.equal(run.at(10).reason, undefined, 'the group before is not concerned');
  const r = random(3), { track } = readerOf({}), one = (...nals) => hevcPicture(track.config, Buffer.concat(nals.map(unit)));
  const idr = slice(IDR, 0, 200, r), used = slice(USED, 5, 200, r), more = slice(USED, 5, 200, r, { first: false });
  assert.deepEqual(one(hex('460150'), PPS, NOTE, idr), { entry: true, alone: true, leading: false, spare: false, layer: 0, order: 0, slices: 204 });
  assert.deepEqual(one(used, more, hex('500180')).slices, 408);
  const other = Buffer.from(PPS), zero = Buffer.from(used); other[3] ^= 1; zero[zero.length - 1] = 0;
  const bad = { 'nothing': [], 'only a note': [NOTE], 'two pictures': [used, used], 'the second slice alone': [more], 'slices of two kinds': [used, slice(SPARE, 5, 200, r, { first: false })], 'of two pictures': [used, slice(USED, 6, 200, r, { first: false })], 'the same place twice': [used, more, more],
    'other parameters': [other, used], 'parameters after a slice': [used, PPS], 'an end of the sequence': [used, hex('4801')], 'a second layer': [Buffer.concat([hex('0209'), used.subarray(2)])], 'a type no one knows': [Buffer.concat([hex('7c01'), used.subarray(2)])],
    'a reserved place to start': [slice(22, 5, 200, r)], 'no end': [zero], 'a unit without content': [used, hex('5001')], 'an entry that needs others': [slice(CRA, 5, 200, r, { bits: '1' + '0' + '1' + '010' + '00000101' })], 'a set that is not there': [slice(USED, 5, 200, r, { bits: '1' + '010' + '010' + '00000101' })] };
  for (const [name, nals] of Object.entries(bad)) assert.equal(one(...nals), null, name);
  const cut = Buffer.concat([unit(used)]);
  for (const bytes of [cut.subarray(0, -1), cut.subarray(0, 3), Buffer.concat([cut, Buffer.alloc(2)])]) assert.equal(hevcPicture(track.config, bytes), null);
  // Any of them ends it, in the call it comes in.
  const broken = kept(hevc({ gop: 24, sample: item => item.number === 30 ? Buffer.concat([unit(item.slice), unit(PPS)]) : null })).feed();
  assert.deepEqual([broken.end, broken.capture.take(0.5).reason], ['malformed', 'ended']);
});

test('without the wish nothing of HEVC is kept, and limits and gaps hold as for AVC', () => {
  const film = hevc({ gop: 24 });
  assert.equal(kept(film, { hevc: false }).end, 'codec');
  assert.equal(kept(film, { hevc: undefined }).end, 'codec');
  assert.equal(kept(film).capture.remote(), true);
  assert.equal(kept(mkv()).capture.remote(), false);
  const item = film.samples.find(one => one.number === 30), gap = kept(film).feed(0, item.offset + 10).feed(item.offset + 11);
  assert.equal(gap.at(40).reason, 'missing');
  // 24 MiB and no more, the oldest out first.
  const big = hevc({ gops: 9, gop: 24, sample(one) { one.slice = slice(one.type, one.order, 200000, random(1)); } }), run = kept(big).feed(0, undefined, 1 << 20);
  assert.ok(run.capture.stats().memory <= 24 * 1048576);
  assert.equal(run.at(5).reason, 'missing');
  assert.equal(whole(big, run.at(190)) === 190, true);
  // One answer: 8 MiB, 360 pictures, and a hard 10-second presentation span.
  const heavy = hevc({ gops: 2, gop: 100, sample: one => unit(slice(one.type === IDR ? IDR : USED, one.order, 100000, random(1))) }), one = kept(heavy).feed(0, undefined, 1 << 20);
  assert.equal(one.at(95).reason, 'limit');
  assert.equal(one.at(60).reason, undefined);
  // At 60 fps, 390 pictures span 6.5 s (hits the 360-picture cap) while 300 span 5 s (passes).
  const long = kept(hevc({ gops: 2, gop: 400, ticks: i => Math.round(i * 1000 / 60), sample: item => unit(slice(item.type === IDR ? IDR : USED, item.order, 60, random(1))) })).feed();
  assert.deepEqual([long.at(390).reason, long.at(300).reason], ['limit', undefined]);
});

// Replaces parameter set `which` (0=VPS, 1=SPS, 2=PPS) in an hvcC record or VHV1 job.
function replaceHvccSet(record, which, transform) {
  let at = 23, seen = 0;
  for (let arrays = record[22]; arrays; arrays--) {
    let count = record.readUInt16BE(at + 1);
    at += 3;
    for (; count; count--) {
      const size = record.readUInt16BE(at), start = at + 2, end = start + size;
      if (seen === which) {
        const next = transform(record.subarray(start, end));
        const len = Buffer.alloc(2);
        len.writeUInt16BE(next.length, 0);
        return Buffer.concat([record.subarray(0, at), len, next, record.subarray(end)]);
      }
      seen++;
      at = end;
    }
  }
  throw new Error('set not found');
}

function replaceVhv1Set(body, which, transform) {
  const sets = body.readUInt16BE(8), units = body.readUInt16BE(10);
  let at = 12 + sets * 2 + units * 8;
  for (let i = 0; i < sets; i++) {
    const size = body.readUInt16BE(12 + i * 2), end = at + size;
    if (i === which) {
      const next = transform(body.subarray(at, end));
      const head = Buffer.from(body.subarray(0, 12 + sets * 2 + units * 8));
      head.writeUInt16BE(next.length, 12 + i * 2);
      return Buffer.concat([head, body.subarray(12 + sets * 2 + units * 8, at), next, body.subarray(end)]);
    }
    at = end;
  }
  throw new Error('set not found');
}

// Flips the bit `beforeStop` bits before rbsp_stop_one_bit (1 = extension flag).
function flipBeforeStop(nal, beforeStop) {
  const copy = Buffer.from(nal), last = copy[copy.length - 1];
  let tz = 0;
  while (tz < 8 && !(last & (1 << tz))) tz++;
  const stopFromEnd = tz; // bit position of stop bit in last byte (0..7)
  const targetFromEnd = stopFromEnd + beforeStop;
  const byteIdx = copy.length - 1 - Math.floor(targetFromEnd / 8), bitIdx = targetFromEnd % 8;
  copy[byteIdx] ^= 1 << bitIdx;
  return copy;
}

test('TV and Mac share identical strict HEVC parameter-set validation through rbsp_trailing_bits', () => {
  const tvParams = fs.readFileSync(path.join(__dirname, '../service/hevc-params.js'));
  const macParams = fs.readFileSync(path.join(__dirname, '../companion/scene-facts/hevc-params.js'));
  assert.ok(tvParams.equals(macParams), 'service/hevc-params.js and companion/scene-facts/hevc-params.js must be identical');

  const marker = Buffer.from('SYNTHETIC_24_BYTE_MARKER');
  assert.equal(marker.length, 24);
  for (const [label, record, vhv1] of [['MAIN', MAIN, kept(hevc({ gops: 2, gop: 12, record: MAIN })).feed().at(5).body], ['MAIN10', MAIN10, BODY]]) {
    for (const [which, name] of [[0, 'VPS'], [1, 'SPS'], [2, 'PPS']]) {
      const cases = {
        '24-byte appended marker': nal => Buffer.concat([nal, marker]),
        'single trailing zero byte': nal => Buffer.concat([nal, Buffer.from([0])]),
        'truncated by 1 byte': nal => nal.subarray(0, -1),
        'non-zero alignment bit or missing stop bit': nal => { const c = Buffer.from(nal); c[c.length - 1] ^= 1; return c; },
        'missing rbsp_stop_one_bit': nal => { const c = Buffer.from(nal); c[c.length - 1] = 0; return c; },
        'extension flag set': nal => flipBeforeStop(nal, 1),
        'extension flag set with extra byte': nal => Buffer.concat([flipBeforeStop(nal, 1), Buffer.from([0x80])]),
        'bad emulation escape 00 00 03 04': nal => Buffer.concat([nal.subarray(0, -1), hex('00000304'), nal.subarray(-1)]),
        'forbidden 00 00 01 sequence': nal => Buffer.concat([nal.subarray(0, -1), hex('000001'), nal.subarray(-1)]),
        'dangling 00 00 03 at EOF': nal => Buffer.concat([nal, hex('000003')]),
      };
      // In these x265 records the constraint flags follow a single escape.
      if (which < 2) cases['reserved profile constraint bit'] = nal => {
        const copy = Buffer.from(nal), flags = which === 0 ? 12 : 9;
        assert.equal(copy[flags] & 0x0f, 0);
        copy[flags] |= 1;
        return copy;
      };
      if (which === 2) cases['slice_segment_header_extension_present_flag set'] = nal => flipBeforeStop(nal, 2);
      for (const [why, fn] of Object.entries(cases)) {
        const badRecord = replaceHvccSet(record, which, fn);
        assert.match(reasonOf({ record: badRecord }) || 'accepted', /^(?:config|codec|dimensions|interlaced|anamorphic)$/, `TV ${label} ${name}: ${why}`);
        const badVhv1 = replaceVhv1Set(vhv1, which, fn);
        assert.equal(readVideo(badVhv1), null, `Mac ${label} ${name}: ${why}`);
      }
    }
  }
  // Exact real Main 10 SAMPLE regressions on all three sets.
  for (const [which, name] of [[0, 'VPS'], [1, 'SPS'], [2, 'PPS']]) {
    assert.equal(readVideo(replaceVhv1Set(SAMPLE, which, nal => Buffer.concat([nal, marker]))), null, `SAMPLE ${name} +24B marker`);
    assert.equal(readVideo(replaceVhv1Set(SAMPLE, which, nal => Buffer.concat([nal, Buffer.from([0])]))), null, `SAMPLE ${name} +0x00`);
    assert.equal(readVideo(replaceVhv1Set(SAMPLE, which, nal => flipBeforeStop(nal, 1))), null, `SAMPLE ${name} extension flag`);
    assert.equal(readVideo(replaceVhv1Set(SAMPLE, which, nal => nal.subarray(0, -1))), null, `SAMPLE ${name} truncated`);
  }
  // Real x265 Main and Main10 with VUI/HRD and HDR10 also pass strict parsing.
  const badDim = Buffer.from(SAMPLE); badDim.writeUInt16BE(66, 4);
  assert.equal(readVideo(badDim), null, 'Mac checks VHV1 width against SPS');
});

test('hard 10-second presentation span rejects sparse clocks, reordered references and held frames while allowing valid spans', () => {
  // 9 sparse pictures over 69 seconds (8.625 s spacing): picture 0 at 0 s, P(3) at 25.875 s, B(1) at 8.625 s, ..., pic 8 at 69 s.
  const sparse = hevc({ gops: 2, gop: 12, perCluster: 1, ticks: i => i * 8625 }), runSparse = kept(sparse).feed();
  assert.equal(whole(sparse, runSparse.capture.take(4)), 0, 'valid control: picture 0 paused at 4 s (span <= 10 s)');
  // Picture 1 is at 8.625 s and paused at 9.2 s (<= 10 s), but its reordered reference P(3) is at 25.875 s (> 10 s).
  assert.equal(runSparse.capture.take(9.2).reason, 'limit', 'reordered reference > 10 s is refused');
  // Picture 8 at 69 s (9 pictures spanning 69 s).
  assert.equal(runSparse.at(8).reason, 'limit', '9 sparse pictures over 69 s is refused');

  // Held frame: picture 0 at 0 s held until picture 1 at 15 s (no B-reordering: gop=2).
  const held = hevc({ gops: 2, gop: 2, perCluster: 1, ticks: i => i * 15000 }), runHeld = kept(held).feed();
  assert.equal(whole(held, runHeld.capture.take(9.5)), 0, 'held frame paused at 9.5 s passes');
  assert.equal(runHeld.capture.take(10.01).reason, 'limit', 'held frame paused past 10 s is refused even though frame PTS is 0 s');

  // Valid control right inside 10 s vs just past 10 s (1 fps, gop=15).
  const oneFps = hevc({ gops: 2, gop: 15, perCluster: 10, ticks: i => i * 1000 }), runOne = kept(oneFps).feed();
  // At 1 fps with I P B B: picture 6 has refs I(0), P(3), P(6) -> max PTS = 6 s <= 10 s.
  assert.equal(whole(oneFps, runOne.capture.take(6.5)), 6, 'valid control at 6.5 s');
  // Picture 9 has refs I(0), P(3), P(6), P(9) -> paused at 9.5 s: max sent PTS = 9 s, target pause = 9.5 s <= 10 s!
  assert.equal(whole(oneFps, runOne.capture.take(9.5)), 9, 'valid control at 9.5 s');
  // Picture 10 paused at 10.5 s -> target pause > 10 s.
  assert.equal(runOne.capture.take(10.5).reason, 'limit', 'past 10 s refused');
  // Picture 7 paused at 7.5 s -> needs reordered reference P(9) at 9 s (<= 10 s) -> passes!
  assert.equal(whole(oneFps, runOne.capture.take(7.5)), 7, 'reordered reference within 10 s passes');
  // Picture 8 paused at 8.5 s -> refs I(0), P(3), P(6), P(9) <= 9 s -> passes!
  assert.equal(whole(oneFps, runOne.capture.take(8.5)), 8, 'reordered reference at 9 s passes');
  const reorderedOver = hevc({ gops: 2, gop: 15, perCluster: 10, ticks: i => i * 950 }), runReord = kept(reorderedOver).feed();
  // Picture 10 is at 9.5 s, paused at 9.9 s (<= 10 s), but P(12) is at 11.4 s (> 10 s) -> refused!
  assert.equal(runReord.capture.take(9.9).reason, 'limit', 'reordered reference at 11.4 s refused even when target pause is 9.9 s');
});

test('a busy TV ends it rather than playback, once the rolling second has no room for what cannot wait', () => {
  let now = 0;
  const film = hevc(), run = kept(film, { now: () => now += 3, defer: () => ({}), undefer() {} });
  run.feed(0, undefined, 1000);
  const work = run.capture.summary();
  assert.deepEqual([run.end, work.stage, work.limit], ['load', 'follow', 'budget']);
  assert.ok(work.windowMs >= 40 && work.cpuMs <= 50 && now < 1000, JSON.stringify(work));
});

// ---- the Mac

const INSTANCE = '0a1b2c3d';
// The head of a JPEG, which is all that is read here. text goes along in it.
const picture = (width, height, note = 0) => Buffer.concat([hex('ffd8ffc00011080000000003012200021101031101').map((byte, i) => i === 7 ? height >> 8 : i === 8 ? height & 255 : i === 9 ? width >> 8 : i === 10 ? width & 255 : byte),
  hex('ffda000c03010002110311003f00'), Buffer.alloc(120, 1 + note), hex('ffd9')]);
const EYES = { analyzer: { id: 'vision', name: 'Apple Vision' }, look: async () => ['bridge'] };

function folder(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-video-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
// A program that notes what it was given and then does what body says.
function program(home, body, file = path.join(home, 'program')) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!${process.execPath}\nconst fs = require('fs'), input = fs.readFileSync(0);
fs.appendFileSync(${JSON.stringify(home + '/log')}, JSON.stringify({pid: process.pid, args: process.argv.slice(2), env: Object.keys(process.env).filter(name => name !== '__CF_USER_TEXT_ENCODING'), cwd: process.cwd(), size: input.length}) + '\\n');
const units = input.readUInt16BE(10), at = 12 + input.readUInt16BE(8) * 2 + units * 8 - 4;
const say = (jpeg, width = 320, height = 133, stamp = input.readUInt32BE(at)) => { const head = Buffer.alloc(8); head.writeUInt16BE(width, 0); head.writeUInt16BE(height, 2); head.writeUInt32BE(stamp, 4); fs.writeSync(1, Buffer.concat([head, Buffer.from(jpeg, 'base64')])); };
${body}\n`, { mode: 0o700 });
  return { file, sha: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'), runs: () => fs.existsSync(home + '/log') ? fs.readFileSync(home + '/log', 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [] };
}
const SAYS = `say('${picture(320, 133).toString('base64')}');`, HANG = 'setInterval(() => {}, 1000);';
const code = async promise => { try { await promise; return 'ok'; } catch (error) { return error.code || error.message; } };
const gone = pid => { try { process.kill(pid, 0); return false; } catch (_) { return true; } };
const FILM = hevc({ gops: 5, gop: 24, delay: DELAY }), BODY = kept(FILM).feed().at(40).body;

test('the Mac takes the slices of whole pictures of one layer and nothing else, to the last byte', () => {
  assert.ok(readVideo(BODY) && readVideo(SAMPLE));
  const change = (at, value) => { const copy = Buffer.from(BODY); copy[at] = value; return copy; }, sets = 3, units = BODY.readUInt16BE(10), first = 12 + sets * 2 + units * 8;
  const slices = first + [0, 1, 2].reduce((sum, i) => sum + BODY.readUInt16BE(12 + i * 2), 0), second = slices + BODY.readUInt32BE(18);
  const bad = { 'cut off': BODY.subarray(0, -1), 'one byte more': Buffer.concat([BODY, Buffer.alloc(1)]), 'empty': Buffer.alloc(0), 'another version': change(3, 50), 'too wide': change(4, 0x20), 'no pictures': (() => { const copy = change(10, 0); copy[11] = 0; return copy; })(), 'more pictures than there are': change(11, units + 1), '361': (() => { const copy = change(10, 1); copy[11] = 105; return copy; })(),
    'two sets': change(9, 2), 'a set of another kind': change(first, 0x4e), 'a note in place of the first picture': change(slices + 4, 0x4e), 'a first picture that needs others': change(slices + 4, 2), 'a second place to start': change(second + 4, 0x2a), 'one shown before the start': change(second + 4, 0x10),
    'a second layer': change(second + 5, 9), 'a length beyond the picture': change(second + 1, 9), 'a picture that does not begin': change(second + 6, BODY[second + 6] & 127), 'a first time that is not zero': change(25, 1), 'the same time twice': (() => { const copy = Buffer.from(BODY); copy.copy(copy, 30, 38, 42); return copy; })(),
    'timestamp above 10 seconds': (() => { const copy = Buffer.from(BODY); copy.writeUInt32BE(10000001, 12 + sets * 2 + (units - 1) * 8 + 4); return copy; })(),
    'timestamp 69 seconds': (() => { const copy = Buffer.from(BODY); copy.writeUInt32BE(69000000, 12 + sets * 2 + (units - 1) * 8 + 4); return copy; })() };
  for (const [name, bytes] of Object.entries(bad)) assert.equal(readVideo(bytes), null, name);
  const exactTen = Buffer.from(SAMPLE); exactTen.writeUInt32BE(10000000, 12 + 3 * 2 + 1 * 8 + 4);
  assert.deepEqual(readVideo(exactTen), { width: 64, height: 64, stamp: 10000000 }, 'exactly 10.000000 s is allowed');
  const overTen = Buffer.from(SAMPLE); overTen.writeUInt32BE(10000001, 12 + 3 * 2 + 1 * 8 + 4);
  assert.equal(readVideo(overTen), null, '10.000001 s is rejected');
  assert.equal(readVideo(Buffer.concat([BODY, Buffer.alloc(BYTES)])), null);
});

test('the program gets one fixed word and the video on stdin, one at a time, and only its exact answer counts', async t => {
  const made = program(folder(t), SAYS), video = createVideo(made), still = await video.decode({ bytes: BODY });
  assert.deepEqual([still.width, still.height, still.stamp, still.jpeg.length], [320, 133, readVideo(BODY).stamp, picture(320, 133).length]);
  const [run] = made.runs();
  assert.deepEqual([run.args, run.env, run.cwd, run.size], [['still'], [], '/', BODY.length]);
  const jpeg = picture(320, 133).toString('base64');
  for (const body of ['', 'say("");', SAYS + 'process.exit(1);', `say('${jpeg}', 320, 134);`, `say('${jpeg}', 320, 133, 5);`, `say('${picture(320, 180).toString('base64')}');`, SAYS + SAYS + 'fs.writeSync(1, "x".repeat(90000));', 'process.kill(process.pid, "SIGSEGV");']) {
    assert.equal(await code(createVideo(program(folder(t), body)).decode({ bytes: BODY })), 'failed', body.slice(0, 40));
  }
  const slow = program(folder(t), HANG), busy = createVideo({ ...slow, timeout: 400 }), first = code(busy.decode({ bytes: BODY }));
  assert.equal(await code(busy.decode({ bytes: BODY })), 'busy');
  assert.equal(await first, 'late');
  await until(() => gone(slow.runs()[0].pid));
  assert.equal(await code(busy.decode({ bytes: BODY.subarray(0, -1) })), 'failed');
  // Hanging up and a lost permission both end it at once.
  const cancel = new AbortController(), ended = code(busy.decode({ bytes: BODY, signal: cancel.signal }));
  await until(() => slow.runs().length === 2); cancel.abort();
  assert.equal(await ended, 'canceled');
  await until(() => gone(slow.runs()[1].pid));
  await wait(20);
  let allowed = true;
  const revoked = code(createVideo(slow).decode({ bytes: BODY, check() { if (!allowed) throw new Error('revoked'); } }));
  await until(() => slow.runs().length === 3); allowed = false;
  assert.equal(await revoked, 'revoked');
  fs.appendFileSync(made.file, '\n');
  assert.equal(await code(video.decode({ bytes: BODY })), 'failed', 'a program that was changed');
});

test('video is a part of what a viewer permits, of this Mac alone, and off leaves everything as it was', () => {
  const video = createVideo({ file: '/none', sha: '' }), wikidata = { lookup() {}, live: false };
  const of = options => createService({ instance: INSTANCE, revision: 3, ...options }), before = of({ vision: EYES }), after = of({ vision: EYES, video });
  assert.deepEqual([before.binding, before.disclosure.video, before.frame], [INSTANCE + '.3:vision', undefined, null]);
  assert.deepEqual([after.binding, after.disclosure, typeof after.frame], [INSTANCE + '.3:vision:video1', { id: INSTANCE + '.3:vision:video1', search: null, analysis: 'Apple Vision', local: true, video: 1 }, 'function']);
  assert.deepEqual(of({ vision: EYES, wikidata, video }).disclosure, { id: INSTANCE + '.3:wikidata:vision:video1', search: null, analysis: 'Apple Vision', web: 'Wikidata', video: 1 });
  for (const options of [{ video }, { video, wikidata }, { video, search: { id: 'brave', name: 'Brave Search', run() {} } }]) assert.throws(() => of(options), /only decoded for a picture/);
});

test('the switch is off, keeps the pairing, and an older version leaves it alone', t => {
  const home = folder(t), store = config.open(home), sha = 'a'.repeat(64);
  store.init({ host: '127.0.0.1', port: 8765, name: NAME, cert: '/x', key: '/x' });
  assert.deepEqual(store.settings().video, { enabled: false, program: null });
  const token = store.addClient(), eyes = program(home, SAYS, path.join(home, 'vision', 'velvo-vision')), eye = { enabled: true, program: eyes.sha };
  store.change(all => { all.local = eye; });
  const { binding } = assemble(store).service, { instance, revision } = store.settings();
  store.change(all => { all.video = { enabled: true, program: sha }; });
  assert.throws(() => assemble(store), /video build, or: node cli\.js video off/);
  const made = program(home, SAYS, programIn(home));
  store.change(all => { all.video.program = made.sha; });
  const { service } = assemble(store);
  assert.deepEqual([service.binding, service.current()], [`${instance}.${revision + 2}:vision:video1`, true]);
  store.change(all => { all.video.enabled = false; });
  assert.equal(service.current(), false, 'a running service notices at once');
  assert.deepEqual([assemble(store).service.binding, binding, !!store.clientOf(token)], [`${instance}.${revision + 3}:vision`, `${instance}.${revision}:vision`, true]);
  // What it wrote is outside of what earlier versions check, under "local".
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(home, 'config.json'))).local).sort(), ['enabled', 'program']);
  for (const video of [{ enabled: 'yes' }, { enabled: true, program: 'x' }, { enabled: true, path: '/x' }, [], 'on']) {
    const file = path.join(home, 'config.json'), text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(text), video }));
    assert.throws(() => store.settings(), /unusable setting/);
    fs.writeFileSync(file, text);
  }
});

// ---- from the TV to the Mac

async function mac(t, { body = SAYS, video = null } = {}) {
  const home = folder(t), store = config.open(home), logs = [], codes = createPairing(), made = program(home, body);
  store.init({ host: '127.0.0.1', port: 8765, name: NAME, cert: '/x', key: '/x' });
  const state = { current: true }, service = createService({ instance: INSTANCE, vision: EYES, video: video === null ? createVideo(made) : video || null, current: () => state.current });
  const server = createServer({ host: '127.0.0.1', port: 0, name: NAME, tls: LEAF, store, service, pairing: codes, log: text => logs.push(text) }), { port } = await server.listen();
  t.after(() => server.close());
  const token = store.addClient(), to = { host: ADDRESS, port, name: NAME, ca: CA.base64, token, binding: service.binding, video: 1 };
  return { store, service, made, logs, state, token, to };
}
// The real service with one open film, read by a player to its end.
async function tv(t, film = FILM, { wish = true, frames = true, seen = [] } = {}) {
  t.mock.method(process, 'hrtime', () => [0, 0]); // a busy computer would end it
  const ranges = [], origin = http.createServer((request, response) => {
    if (request.url === '/movie') { response.writeHead(302, { Location: '/media' }).end(); return; }
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range), end = b ? +b : film.file.length - 1;
    ranges.push([+a, end]);
    response.writeHead(206, { 'Content-Range': `bytes ${a}-${end}/${film.file.length}`, 'Content-Length': end - a + 1 }).end(film.file.subarray(+a, end + 1)); // no ETag: one answer
  });
  await new Promise(resolve => origin.listen(0, '127.0.0.1', resolve));
  t.after(() => { origin.close(); origin.closeAllConnections(); });
  Object.assign(bridge, bridge.create(loopback(seen)));
  const service = loadService(), open = service.call('open', { url: `http://127.0.0.1:${origin.address().port}/movie`, container: 'mkv', fastStart: true, subscribe: true, ...(frames ? { frames: true } : {}), ...(wish ? { hevc: true } : {}) });
  await open.done;
  t.after(() => open.cancel());
  const { url } = open.replies[0], arm = service.call('frames', { relay: url, subscribe: true, ...(wish ? { hevc: true } : {}) });
  const got = Buffer.from(await (await fetch(url, { headers: { Range: 'bytes=0-' } })).arrayBuffer());
  assert.ok(got.equals(film.file), 'the player gets every byte');
  await wait(20);
  let ids = 0;
  return { service, open, arm, url, ranges, seen, id: () => ids,
    ask(to, number, over = {}) { const call = service.call('sceneStill', { ...to, arm: arm.replies[0].arm, id: ++ids, seconds: middle(film, number), subscribe: true, ...over }); call.answer = async () => { await until(() => call.replies.length, 'an answer'); return call.replies[0]; }; return call; },
    confirm: (id = ids) => service.call('frame', { arm: arm.replies[0].arm, id, confirm: true }).replies[0] };
}

test('one paused moment goes to the Mac over verified TLS and comes back as a small picture, without a further read', async t => {
  const { to, made, logs } = await mac(t), s = await tv(t), before = s.ranges.length;
  assert.deepEqual([s.arm.replies[0].event, s.arm.replies[0].remote, s.arm.replies[0].proof.basis], ['armed', true, 'answer']);
  for (const number of [30, 71]) {
    const reply = await s.ask(to, number).answer();
    assert.deepEqual([reply.returnValue, reply.still.width, reply.still.height, reply.still.seconds], [true, 320, 133, FILM.samples.find(item => item.number === number).pts / 1000]);
    assert.ok(Buffer.from(reply.still.jpeg, 'base64').equals(picture(320, 133)));
    assert.equal(s.confirm().status, 'confirmed');
    assert.equal(s.confirm().status, 'miss', 'once');
  }
  assert.deepEqual([s.ranges.length, made.runs().length], [before, 2]);
  assert.ok(made.runs().every(run => run.size < 200000));
  const [options] = s.seen;
  assert.deepEqual([options.path, options.host, options.rejectUnauthorized, options.headers['Content-Type'], options.headers.Expect, options.headers['X-Scene-Video']], ['/v1/still', ADDRESS, true, 'application/octet-stream', '100-continue', '1']);
  assert.ok(logs.length === 2 && logs.every(line => /^still, \d+ KiB, \d+ ms$/.test(line)), logs.join());
  // The app never gets the video itself.
  assert.equal(s.service.call('frame', { arm: s.arm.replies[0].arm, id: 99, seconds: 1 }).replies[0].reason, 'codec');
});

test('nothing leaves the TV unless the Mac is the right one, has the switch on and knows the player', async t => {
  const { to, store, state, made } = await mac(t), s = await tv(t), ask = over => s.ask({ ...to, ...over }, 30).answer().then(reply => [reply.returnValue, reply.reason]);
  const denied = [{ video: undefined }, { video: 2 }, { video: true }, { host: '8.8.8.8' }, { host: '127.0.0.1' }, { port: 80 }, { name: 'x' }, { ca: 'x' }, { token: 'x' }, { binding: '' }, { arm: 'x' }, { id: 0 }];
  for (const over of denied) assert.deepEqual(await s.ask(to, 30, over).answer().then(reply => [reply.returnValue, reply.reason]), [false, 'failed'], JSON.stringify(over));
  assert.equal(s.seen.length, 0, 'not even a connection');
  const foreign = s.service.call('sceneStill', { ...to, arm: s.arm.replies[0].arm, id: 50, seconds: 1, subscribe: true }, () => {}, 'com.other.app');
  assert.equal(foreign.replies[0].reason, 'failed');
  assert.deepEqual(await ask({ ca: authority().base64 }), [false, 'certificate']);
  assert.deepEqual(await ask({ name: 'other.home.arpa' }), [false, 'certificate']);
  assert.deepEqual(await ask({ binding: INSTANCE + ':vision' }), [false, 'changed']);
  assert.deepEqual(await ask({ token: 'T'.repeat(43) }), [false, 'unauthorized']);
  assert.equal((await s.ask({ ...to, token: 'T'.repeat(43) }, 30).answer()).offered, undefined, 'nothing was offered to the Mac');
  state.current = false;
  assert.deepEqual(await ask({}), [false, 'changed']);
  state.current = true;
  store.revoke('all');
  assert.deepEqual(await ask({}), [false, 'unauthorized']);
  assert.equal(made.runs().length, 0);
  const off = await mac(t, { video: false });
  assert.deepEqual(await s.ask(off.to, 30).answer().then(reply => reply.reason), 'failed', 'without the switch there is no such path');
});

test('without the wish or with AVC there is nothing to send, and an old arm, question or place gives nothing', async t => {
  const { to, made } = await mac(t), s = await tv(t);
  const reason = async (...given) => (await s.ask(...given).answer()).reason;
  assert.equal(await reason(to, 30, { arm: 'a'.repeat(32) }), 'stale');
  assert.equal(await reason(to, 30, { seconds: -1 }), 'range');
  assert.equal(await reason(to, 30, { seconds: FILM.samples.find(item => item.number === 30).pts / 1000 }), 'boundary');
  assert.equal(await reason(to, 119), 'missing');
  assert.equal(s.seen.length, 0);
  assert.equal((await s.ask(to, 30).answer()).returnValue, true);
  s.arm.cancel();
  assert.equal(s.confirm().reason, 'stale');
  assert.equal(await reason(to, 30), 'stale');
  assert.equal(made.runs().length, 1);
  const plain = await tv(t, FILM, { wish: false });
  assert.deepEqual([plain.arm.replies[0].returnValue, plain.arm.replies[0].reason], [false, 'edits'], 'without the wish even the small delay is refused');
  const avc = await tv(t, mkv({ gops: 5, gop: 24 }));
  assert.deepEqual([avc.arm.replies[0].event, avc.arm.replies[0].remote], ['armed', undefined]);
  assert.equal((await avc.ask(to, 30).answer()).reason, 'codec', 'what the TV can decode never leaves it');
  assert.equal(avc.service.call('frame', { arm: avc.arm.replies[0].arm, id: 90, seconds: 1.27 }).replies[0].status, 'hit');
});

test('whatever ends the arm, the question or the press ends the program and the connection at once', async t => {
  const { to, made, store, logs } = await mac(t, { body: HANG }), s = await tv(t);
  let runs = 0;
  const started = async call => { await until(() => made.runs().length > runs, 'the program'); runs = made.runs().length; return made.runs().at(-1).pid; };
  const pressed = s.ask(to, 30), one = await started(pressed);
  pressed.cancel();                       // Back
  await until(() => gone(one));
  assert.equal(pressed.replies.length, 0);
  await until(() => logs.filter(line => line === 'canceled').length === 1);
  const first = s.ask(to, 30), two = await started(first), second = s.ask(to, 40);
  assert.deepEqual([(await first.answer()).reason, (await first.answer()).offered], ['busy', true], 'a newer question, after the video began to leave');
  await until(() => gone(two));
  // A second program may be refused for a moment. Then it is a miss.
  if (second.replies.length) assert.equal(second.replies[0].reason, 'busy'); else second.cancel();
  await wait(60);
  runs = made.runs().length;
  const third = s.ask(to, 30), three = await started(third);
  store.revoke('all');
  assert.equal((await third.answer()).reason, 'unauthorized');
  await until(() => gone(three));
  to.token = store.addClient();
  runs = made.runs().length;
  const fourth = s.ask(to, 30), four = await started(fourth);
  s.open.cancel();                        // the film is closed, or a seek began anew
  assert.equal((await fourth.answer()).reason, 'stale');
  await until(() => gone(four));
});

test('an answer that is not of this very moment, shape or Mac is refused', async t => {
  let still = null;
  const { to } = await mac(t, { video: { version: 1, decode: async ({ bytes }) => ({ width: 320, height: 133, stamp: readVideo(bytes).stamp, jpeg: picture(320, 133), ...still }) } }), s = await tv(t);
  assert.equal((await s.ask(to, 30).answer()).returnValue, true);
  for (const over of [{ stamp: 1 }, { width: 319 }, { height: 180 }, { jpeg: Buffer.alloc(200) }, { jpeg: picture(320, 133).subarray(0, -1) }, { jpeg: Buffer.concat([hex('ffd8ff'), Buffer.alloc(71680), hex('ffd9')]) }, { jpeg: Buffer.concat([hex('ffd8ff'), Buffer.alloc(200000), hex('ffd9')]) }]) {
    still = over;
    assert.equal((await s.ask(to, 30).answer()).reason, 'failed', JSON.stringify(Object.keys(over)));
  }
  const failing = await mac(t, { video: { version: 1, decode: async () => { throw new VisionError('late'); } } }), failed = await s.ask(failing.to, 30).answer();
  assert.deepEqual([failed.reason, failed.offered], ['failed', true], 'offered, which says nothing of what the Mac made of it');
});

test('modified parameter sets and over-10s sparse clocks cause zero outgoing upload to the Mac', async t => {
  const { to, made } = await mac(t), marker = Buffer.from('SYNTHETIC_24_BYTE_MARKER');
  for (const [which, name] of [[0, 'VPS'], [1, 'SPS'], [2, 'PPS']]) {
    const tampered = hevc({ gops: 2, gop: 12, record: replaceHvccSet(MAIN10, which, nal => Buffer.concat([nal, marker])) });
    const s = await tv(t, tampered);
    assert.deepEqual([s.arm.replies[0].returnValue, s.arm.replies[0].reason], [false, 'config'], name + ' refused at arm');
    assert.equal(s.seen.length, 0, name + ': zero outgoing HTTPS connections');
  }
  const sparse = hevc({ gops: 2, gop: 12, perCluster: 1, ticks: i => i * 8625 });
  const s = await tv(t, sparse);
  assert.equal((await s.ask(to, 8).answer()).reason, 'limit');
  assert.equal((await s.ask(to, 1, { seconds: 9.2 }).answer()).reason, 'limit');
  assert.equal(s.seen.length, 0, 'sparse >10s: zero outgoing upload');
  assert.equal(made.runs().length, 0, 'Mac decoder never invoked');
  // Valid control at 4 s succeeds on the same sparse film.
  assert.equal((await s.ask(to, 0, { seconds: 4 }).answer()).returnValue, true);
  assert.equal(made.runs().length, 1);
});

// ---- the real program

const skip = process.platform !== 'darwin' || spawnSync('/usr/bin/xcode-select', ['-p']).status !== 0 ? 'needs a Mac with the command line tools' : false;
test('the real program decodes, is shut in, and gives nothing for what is damaged', { skip }, async t => {
  const home = folder(t), sha = await build(home), file = programIn(home);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'), sha);
  const run = (input, ...args) => spawnSync(file, args.length ? args : ['still'], { input, env: {}, cwd: '/' });
  const good = run(SAMPLE);
  assert.deepEqual([good.status, good.stdout.readUInt16BE(0), good.stdout.readUInt16BE(2), good.stdout.readUInt32BE(4)], [0, 64, 64, readVideo(SAMPLE).stamp]);
  assert.equal(good.stdout.indexOf('JFIF'), -1);
  assert.deepEqual([run(SAMPLE, 'other').status, run(SAMPLE, 'still', '/etc/hosts').status, run('', 'check').stdout.toString()], [2, 2, 'ok\n']);
  // Mac createVideo() rejects appended PPS marker before ever invoking the Swift binary.
  const marker = Buffer.from('SYNTHETIC_24_BYTE_MARKER');
  const markedSample = replaceVhv1Set(SAMPLE, 2, nal => Buffer.concat([nal, marker]));
  assert.equal(await code(createVideo({ file, sha }).decode({ bytes: markedSample })), 'failed');
  // Swift binary itself rejects timestamps > 10,000,000 us.
  const overTen = Buffer.from(SAMPLE); overTen.writeUInt32BE(10000001, 12 + 3 * 2 + 1 * 8 + 4);
  const sps = SAMPLE.indexOf(hex('4201')), bad = [SAMPLE.subarray(0, -1), Buffer.concat([SAMPLE, Buffer.alloc(1)]), Buffer.alloc(0), BODY, overTen];
  for (const [at, value] of [[0, 0], [5, 80], [9, 2], [11, 3], [sps + 20, 0xff], [SAMPLE.indexOf(hex('4401')) + 2, 0], [SAMPLE.indexOf(hex('2801')) - 1, 0x12], [SAMPLE.indexOf(hex('0201d0')), 0x28]]) { const copy = Buffer.from(SAMPLE); copy[at] = value; bad.push(copy); }
  bad.forEach((input, i) => { const { status, stdout, stderr } = run(input); assert.deepEqual([status === 0, stdout.length, stderr.length], [false, 0, 0], String(i)); });
});

test('a pending Mac decode cannot serve a part meant for the TV decoder', async t => {
  const { to } = await mac(t), s = await tv(t);
  const pending = s.ask(to, 30);
  const part = s.service.call('frame', { arm: s.arm.replies[0].arm, id: s.id(), part: 0 });
  assert.equal(part.replies[0].status, 'miss');
  assert.equal((await pending.answer()).reason, 'stale');
  assert.equal(s.confirm().status, 'miss');
  assert.equal((await s.ask(to, 71).answer()).returnValue, true);
  assert.equal(s.confirm().status, 'confirmed');
});
