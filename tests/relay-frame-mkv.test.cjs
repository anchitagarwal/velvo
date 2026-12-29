// SPDX-License-Identifier: GPL-3.0-or-later
// The paused picture from a Matroska file: what is read of its header, which
// blocks are followed, and when the picture on screen is certain. Media is
// synthetic (mkv-video-fixture.cjs). The way through the relay, the service
// and the app's client is in relay-frame.test.cjs and scene-frames.test.cjs,
// real decoding in tools/browser-fixture/run-relay-frame.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {mkv, el, num, double, text, body, hex, size, KEY, SOUND, WORDS} = require('./mkv-video-fixture.cjs');
const {picture, unit, random, RECORDS} = require('./relay-frame-fixture.cjs');
const {ENCODED} = require('./media-header-fixture.cjs');
const {readMkvVideo} = require('../service/avc-mkv');
const {createFrameCapture} = require('../service/frame-capture');

const MIB = 1048576, PREFIX = 65536;
const header = film => film.file.subarray(0, PREFIX); // all of a tiny file, as in the relay
const reasonOf = options => { const film = mkv({gops:2, gop:6, ...options}); return readMkvVideo(header(film), film.file.length).reason; };

// The clock stands still, so that a busy computer does not end a capture.
function kept(film, options = {}) {
  const log = {end:null, detached:0, jobs:[]};
  // What the capture leaves for later runs only when a test says so, and
  // never for ever.
  log.run = () => { for (let i = 0; log.jobs.length; i++) { assert.ok(i < 1000, 'what is left to do comes to an end'); log.jobs.shift().call(); } return log; };
  log.capture = createFrameCapture({container:'mkv', single:true, header:header(film), total:film.file.length, now:() => 0, held:() => [], index:() => ({state:'none', bytes:null, mediaData:null}),
    defer:call => { const job = {call}; log.jobs.push(job); return job; }, undefer:job => log.jobs.splice(log.jobs.indexOf(job), 1),
    detach() { log.detached++; }, onEnd(reason) { log.end = reason; }, ...options});
  // Everything from one place to another, as playback got it.
  log.feed = (from = 0, to = film.file.length, step = 20000) => {
    for (let at = from; at < to; at += step) {
      const piece = Buffer.from(film.file.subarray(at, Math.min(to, at + step)));
      log.capture.observe(at, piece);
      piece.fill(0);                       // a network buffer is used again
    }
    return log;
  };
  log.at = number => log.capture.take(middle(film, number));
  return log;
}
const middle = (film, number) => { const item = film.samples.find(one => one.number === number); return (item.pts + item.end) / 2 / film.scale; };
// The samples of an answer, against the file's. Gives the picture's number.
function whole(film, answer) {
  assert.equal(answer.reason, undefined);
  const stamp = item => Math.round(item.pts / film.scale * 1e6), first = film.samples.findIndex(item => stamp(item) === answer.units[0].stamp);
  assert.ok(film.samples[first].key);
  let at = 0;
  answer.units.forEach((item, i) => {
    assert.ok(answer.data.subarray(at, at += item.size).equals(film.samples[first + i].bytes));
    assert.deepEqual([item.stamp, item.key], [stamp(film.samples[first + i]), i === 0]);
  });
  assert.equal(at, answer.data.length);
  const last = film.samples[first + answer.units.length - 1];
  assert.equal(answer.target, stamp(last));
  assert.equal(answer.seconds, last.pts / film.scale);
  return last.number;
}
const result = (film, answer) => answer.reason || whole(film, answer);

// ---- the picture on screen

test('each time gives the picture on screen, or none within a tick of a change', () => {
  const r = random(5);
  const films = [mkv(), mkv({ticks:i => Math.round(i * 1001 / 24)}), mkv({ticks:i => Math.floor(i * 1001 / 24)}), mkv({ticks:i => i * 40 + i % 3 * 11}), mkv({gop:1, gops:60}), mkv({gop:2, gops:40}),
    mkv({scale:100000, ticks:i => Math.round(i * 10010 / 24), perCluster:20}), mkv({perCluster:1, subtitles:false}), mkv({perCluster:60, base:(c, own) => c ? Math.min(...own.map(item => item.pts)) : 0}),
    mkv({ticks:i => i < 30 ? i * 42 : i * 42 + 9000, perCluster:10}), mkv({unknownSegment:true}), mkv({sound:0, subtitles:false})];
  for (const film of films) {
    const run = kept(film).feed(), margin = 0.0005 + 1 / film.scale, until = film.samples.filter(item => item.key).at(-1).pts / film.scale;
    let hits = 0, edges = 0;
    for (let i = 0; i < 1200; i++) {
      const t = r() * film.seconds, answer = run.capture.take(t), edge = Math.min(...film.samples.map(item => Math.abs(item.pts / film.scale - t)));
      if (t >= until) { assert.equal(answer.reason, 'missing', 'nothing after it says how long it is shown'); continue; }
      if (answer.reason) { assert.equal(answer.reason, 'boundary'); assert.ok(edge <= margin + 1e-8); edges++; continue; }
      assert.ok(edge > margin);
      assert.equal(whole(film, answer), film.at(t));
      hits++;
    }
    assert.ok(hits > 500 && edges > 0, `${hits} ${edges}`);
    assert.equal(run.end, null);
  }
});

test('the margin holds on both sides of a change, its exact ends and the exact start included', () => {
  const film = mkv(), run = kept(film).feed();
  for (const number of [1, 2, 3, 24, 25, 26, 60]) {
    const start = film.samples.find(item => item.number === number).pts / 1000;
    for (const offset of [-0.0015, -0.001, -0.0005, 0, 0.0002, 0.001, 0.0015]) assert.equal(run.capture.take(start + offset).reason, 'boundary', `${number} ${offset}`);
    assert.equal(whole(film, run.capture.take(start - 0.0016)), number - 1);
    assert.equal(whole(film, run.capture.take(start + 0.0016)), number);
  }
  for (const [t, reason] of [[0, 'boundary'], [film.seconds, 'missing'], [film.seconds + 100, 'missing']]) assert.equal(run.capture.take(t).reason, reason);
});

test('a group counts once the next IDR picture has arrived to its last byte', () => {
  const film = mkv(), next = film.samples.find(item => item.number === 50), run = kept(film), end = next.offset + next.bytes.length;
  run.feed(0, end - 1, 7000);
  for (const number of [25, 30, 49]) assert.equal(run.at(number).reason, 'missing');
  assert.equal(whole(film, run.at(24)), 24);
  run.feed(end - 1, end);
  for (const number of [25, 30, 49]) assert.equal(whole(film, run.at(number)), number);
  assert.equal(run.at(50).reason, 'missing');
});

// ---- what went by

test('any order and size of pieces, read again or not, gives exact groups', () => {
  const film = mkv({gops:4, gop:13, sizes:[3000, 700], sound:90}), r = random(3), all = film.samples.map(item => item.number).filter(number => number < 39);
  const every = run => { for (const number of all) assert.equal(whole(film, run.at(number)), number); assert.equal(run.end, null); };
  for (const step of [1, 2, 3, 7, 31, 32, 33, 4096]) { const run = kept(film); run.feed(0, film.file.length, step); every(run); }
  for (let round = 0; round < 40; round++) {
    const run = kept(film);
    for (let at = 0; at < film.file.length;) {
      const bytes = 1 + Math.floor(r() * r() * 9000);
      run.feed(at, Math.min(film.file.length, at + bytes));
      at += bytes;
      if (r() < 0.3) { const back = Math.max(0, at - Math.floor(r() * 20000)); run.feed(back, Math.min(at, back + 5000)); } // read again
      if (r() < 0.2) run.feed(film.end, film.file.length);  // its cues, in between
    }
    every(run);
    assert.equal(run.capture.stats().keptBytes, film.samples.reduce((sum, item) => sum + item.bytes.length, 0));
  }
});

test('one byte that was not seen, wherever it is, ends it there until that very byte comes', () => {
  const film = mkv({gops:6, gop:12}), one = film.samples.find(item => item.number === 30), next = film.clusters[1];
  const places = {picture:one.offset + 50, 'time of a block':one.offset - 2, 'sound':one.offset - 100, 'start of a cluster':next, 'size of a cluster':next + 5, 'time of a cluster':next + 10, 'last of a cluster':next - 1};
  for (const [name, at] of Object.entries(places)) {
    const run = kept(film).feed(0, at).feed(at + 1), last = film.samples.filter(item => item.key && item.offset + item.bytes.length <= at).at(-1).number;
    for (const {number} of film.samples) {
      const got = result(film, run.at(number));
      assert.equal(got, number < last ? number : 'missing', name + ' ' + number);
    }
    run.feed(at, at + 1).feed(at + 1);
    for (const number of [30, 45, 59]) assert.equal(whole(film, run.at(number)), number, name);
  }
});

test('playback that starts elsewhere finds no way in, whatever the bytes look like', () => {
  const inner = mkv({gops:3, gop:6}), film = mkv({gops:4, gop:12, inside:c => c === 1 ? [el('ec', inner.file.subarray(inner.header))] : []});
  // Armed after its first bytes, after a seek to a cluster, or in the middle.
  for (const from of [film.header + 1, film.clusters[1], film.samples[20].offset]) {
    const run = kept(film).feed(0, film.header).feed(from);
    for (const item of film.samples) assert.equal(run.at(item.number).reason, 'missing');
    assert.deepEqual([run.capture.stats().kept, run.capture.stats().memory, run.end], [0, 0, null]);
  }
  // Clusters inside a padding element are nothing but padding.
  const run = kept(film).feed();
  for (const number of [0, 20, 35]) assert.equal(whole(film, run.at(number)), number);
  assert.equal(run.capture.stats().kept, film.samples.length);
  // 8 MiB of other places are enough to know.
  const lost = kept(film);
  for (let i = 0; i < 9; i++) lost.capture.observe(film.header + 1 + i, Buffer.alloc(MIB));
  assert.deepEqual([lost.end, lost.detached, lost.capture.stats().memory], ['no-anchor', 1, 0]);
});

test('only pictures are ever copied: no sound, subtitle, unknown content or part of the header the relay holds', () => {
  const film = mkv({gops:4, gop:25, inside:c => c === 2 ? [el('4bad', Buffer.alloc(3000, 0x66))] : []}), {alloc} = Buffer, blocks = [];
  Buffer.alloc = (...args) => { const bytes = alloc(...args); if (bytes.length === MIB) blocks.push(bytes); return bytes; };
  try {
    const run = kept(film);
    assert.deepEqual([run.capture.stats().memory, run.capture.stats().ready], [0, true], 'the header alone fills nothing');
    run.feed();
    assert.ok(blocks.length > 0 && run.capture.stats().kept > 60);
    for (const byte of [SOUND, WORDS, 0x66]) assert.ok(blocks.every(block => !block.includes(Buffer.alloc(12, byte))), byte.toString(16));
    assert.equal(blocks.reduce((sum, block) => sum + block.reduce((n, byte) => n + (byte ? 1 : 0), 0), 0) <= run.capture.stats().keptBytes, true);
  } finally { Buffer.alloc = alloc; }
});

// ---- what the header says

test('a header that is not plainly this one case is refused with a reason', () => {
  assert.equal(reasonOf(), undefined);
  const chapters = ordered => el('1043a770', el('45b9', num('45dd', ordered)));
  const cases = [
    ['layout', {doctype:'webm'}], ['layout', {doctype:'matroska\0'}], ['layout', {ebml:[num('42f7', 1)]}], ['layout', {segmentLonger:1}], ['layout', {tail:0, extras:[Buffer.from([0x81, 0x80])]}],
    ['layout', {extras:[el('1549a966')]}], ['layout', {extras:[el('1654ae6b')]}], ['layout', {seeks:[['1549a966', 3]]}], ['layout', {seeks:[['1654ae6b', 0]]}], ['layout', {seeks:[['1f43b675', 60]]}], ...[90000, 0, 5].map(place => ['layout', {seeks:[['114d9b74', place]]}]), ['layout', {seeks:[['4bad', 9]]}], ['layout', {seeks:[['18538067', 0]]}],
    ['unknown-size', {unknownCluster:0}], ['no-index', {extras:[el('ec', Buffer.alloc(70000))]}],
    ['edits', {info:[el('3eb923', Buffer.alloc(16, 1))]}], ['edits', {info:[el('6924')]}], ['edits', {extras:[chapters(1)]}], ['edits', {seeks:[['1043a770', 5000]]}],
    ['timing', {scale:2000000}], ['timing', {scale:0, ticks:i => i * 42}], ['timing', {info:[num('2ad7b1', 1000000)]}],
    ['video-tracks', {videoTracks:0, type:1}], ['layout', {videoTracks:2}], ['video-tracks', {type:3}], ['video-tracks', {tracks:[el('ae', num('d7', 9), num('83', 1), text('86', 'V_MJPEG'))]}], ['video-tracks', {entry:[num('b9', 0)]}],
    ['layout', {tracks:[el('ae', num('d7', 1), num('83', 2))]}], ['layout', {tracks:[el('ae', num('d7', 0), num('83', 2))]}],
    ['codec', {codec:'V_MPEGH/ISO/HEVC'}], ['codec', {codec:'V_MPEG4/ISO/AVC\0'}], ['codec', {codec:'V_MPEG4/ISO/AV'}], ['codec', {codec:'V_MPEG4/ISO/AVC '}], ['codec', {codec:'V_MPEG4/ISO/\xc1VC'}], ['codec', {codec:'v_mpeg4/iso/avc'}],
    ['encoding', {entry:[el('6d80')]}], ['codec', {entry:[num('55ee', 1)]}], ['codec', {entry:[el('e2')]}], ['codec', {entry:[el('41e4')]}], ['codec', {entry:[num('4bad', 1)]}],
    ['edits', {entry:[num('56aa', 1)]}], ['edits', {entry:[num('537f', 0)]}], ['edits', {entry:[num('56bb', 80000000)]}], ['timing', {entry:[double('23314f', 1.001)]}],
    ['edits', {soundEntry:[num('56aa', 21333333)]}], ['edits', {soundEntry:[num('537f', 1)]}], ['timing', {soundEntry:[double('23314f', 0.5)]}],
    ['config', {record:null}], ['config', {entry:[el('63a2', RECORDS.avcC)]}], ['config', {record:RECORDS.avcC.subarray(0, 20)}], ['config', {shape:[num('b0', 1280)]}],
    ['interlaced', {shape:[num('9d', 1)]}], ...[1, 3, 255].map(value => ['interlaced', {scan:[num('9a', value)]}]), ['config', {shape:[num('9a', 2)]}], ['interlaced', {record:ENCODED['x264 1080i'][3], width:1920, height:1080}], ['codec', {record:ENCODED['x264 4:2:2'][3], width:1920, height:1080}],
    ['dimensions', {width:1278}], ['dimensions', {height:1080}], ['dimensions', {shape:[num('54aa', 2)]}],
    ['anamorphic', {shape:[num('54b0', 1920)]}], ['anamorphic', {shape:[num('54b0', 1920), num('54ba', 720)]}], ['anamorphic', {shape:[num('54b2', 3), num('54b0', 4), num('54ba', 3)]}],
    ['anamorphic', {shape:[num('54b2', 4), num('54b0', 1280), num('54ba', 720)]}], ['anamorphic', {shape:[num('54b2', 3)]}], ['anamorphic', {shape:[num('54b2', 5)]}],
    ['codec', {shape:[num('53b8', 1)]}], ['codec', {shape:[num('53c0', 1)]}], ['rotation', {shape:[el('7670')]}], ['rotation', {shape:[num('4bad', 1)]}]
  ];
  for (const [reason, options] of cases) assert.equal(reasonOf(options), reason, JSON.stringify(options));
  for (const options of [{unknownSegment:true}, {cues:false}, {tail:500}, {extras:[chapters(0)]}, {extras:[el('ec', Buffer.alloc(3000))]}, {seeks:[]}, {seeks:[['1549a966', null], ['1c53bb6b', 90000], ['1254c367', 9]]}, {seeks:[['1f43b675', 100000]]},
    {info:[el('73a4', Buffer.alloc(16, 1))]}, {entry:[num('56aa', 0), num('88', 1), text('536e', 'Main'), double('23314f', 1)]},
    {scan:[]}, {scan:[num('9a', 0)]}, {scan:[num('9a', 2)]},
    {shape:[num('54b0', 1280), num('54ba', 720)]}, {shape:[num('54b2', 3), num('54b0', 16), num('54ba', 9)]}, {shape:[num('54b2', 4)]}, {shape:[el('55b0', num('55b9', 1))]},
    {record:ENCODED['x264 1080p'][3], width:1920, height:1080}, {record:ENCODED['x264 scope'][3], width:1920, height:800}, {tracks:[el('ae', num('d7', 4), num('83', 2), text('86', 'A_AC3'), el('6d80'))]}]) assert.equal(reasonOf(options), undefined, JSON.stringify(options));
});

test('a cut, damaged or hostile header is refused at once and never throws', () => {
  const film = mkv({gops:2, gop:6}), full = header(film), r = random(9);
  for (let length = 0; length <= film.header + 4; length++) assert.ok(readMkvVideo(full.subarray(0, length), film.file.length).reason, String(length));
  for (let i = 0; i < 4000; i++) {
    const bytes = Buffer.from(full.subarray(0, film.header + 40));
    for (let n = 1 + Math.floor(r() * 3); n; n--) bytes[Math.floor(r() * bytes.length)] = Math.floor(r() * 256);
    const {track, reason} = readMkvVideo(bytes, film.file.length);
    assert.ok(reason || track.config.width >= 16 && track.first < bytes.length);
  }
  for (const [bytes, total] of [[null, 100], [Buffer.alloc(100), 200], [full, full.length - 1], [full, NaN]]) assert.ok(readMkvVideo(bytes, total).reason);
  // As many elements as fit into what the relay holds.
  const crowded = Buffer.concat([film.file.subarray(0, film.header), Buffer.alloc(PREFIX - film.header, hex('ec80'))]), began = performance.now();
  for (let i = 0; i < 20; i++) assert.ok(readMkvVideo(crowded, 1e9).reason);
  assert.ok(performance.now() - began < 1000);
});

test('a tiny film is all header, and still counts only what was delivered', () => {
  const film = mkv({gops:3, gop:6, sizes:[2000, 300], sound:40}), run = kept(film);
  assert.ok(film.file.length < PREFIX && header(film).length === film.file.length);
  assert.deepEqual([run.end, run.capture.stats().kept, run.capture.stats().memory, run.at(3)], [null, 0, 0, {reason:'missing'}]);
  run.feed(0, film.samples[4].offset);
  assert.deepEqual([run.capture.stats().kept, run.at(3).reason], [4, 'missing']);
  run.feed(film.samples[4].offset);
  for (const number of [0, 3, 11]) assert.equal(whole(film, run.at(number)), number);
  assert.equal(run.at(14).reason, 'missing');
});

test('the relay\'s conditions come first, and a header it does not hold means none', () => {
  const film = mkv({gops:2, gop:6});
  for (const [options, reason] of [[{single:false}, 'no-validator'], [{single:'yes'}, 'no-validator'], [{header:null}, 'no-index'], [{container:'avi'}, 'container']]) {
    const run = kept(film, options);
    assert.deepEqual([run.end, run.detached, run.capture.stats().memory, run.capture.take(0.1)], [reason, 1, 0, {reason:'ended'}]);
  }
});

// ---- the timeline

test('a timeline that does not begin at zero, or has anything before it, ends it', () => {
  const plain = i => Math.round(i * 1000 / 24);
  const cases = [
    {ticks:i => plain(i) + 21},                                           // ffmpeg's copy of a film with AAC: video waits for the sound
    {ticks:i => plain(i) + 1}, {base:(c, own) => c ? own[0].pts : 5, lead:[], soundTime:t => t + 5, ticks:i => plain(i) + 5},
    {soundTime:(t, item) => item.index ? t : -21},                        // the same without shifting: sound begins before zero
    {soundTime:(t, item) => item.index === 3 ? -1 : t}, {lead:[el('a0', el('a1', body(2, -21, 0, Buffer.alloc(40, SOUND))))]},
    {lead:[el('a3', body(3, -1, KEY, Buffer.alloc(4)))]}, {ticks:i => plain(i) - 42}
  ];
  for (const options of cases) {
    const film = mkv({gops:3, gop:12, ...options}), run = kept(film).feed();
    assert.deepEqual([run.end, run.detached, run.capture.stats().memory], ['start', 1, 0], JSON.stringify(Object.keys(options)));
  }
  const late = mkv({gops:3, gop:12, soundTime:t => t + 500});
  assert.equal(whole(late, kept(late).feed().at(5)), 5, 'sound that begins later changes nothing');
  // As long as a sound has not begun, it might still do so before zero.
  const second = el('ae', num('d7', 4), num('83', 2), text('86', 'A_AC3')), begins = time => mkv({gops:4, gop:12, tracks:[second], block:(item, plain, base) => item.number === 30 && time !== null ? [plain, el('a3', body(4, time - base, KEY, Buffer.alloc(9, SOUND)))] : null});
  for (const time of [1200, 0, -1]) {
    const film = begins(time), run = kept(film), at = film.samples.find(item => item.number === 30).offset;
    run.feed(0, at);
    assert.deepEqual([run.capture.stats().kept > 24, run.at(5).reason], [true, 'missing']);
    run.feed(at);
    assert.equal(run.at(5).reason, time < 0 ? 'ended' : undefined, String(time));
  }
  assert.equal(kept(begins(null)).feed().at(5).reason, 'missing');
  // However long the film is: no cluster's time says that it will not come.
  const long = mkv({gops:20, gop:48, tracks:[second]});
  assert.ok(long.seconds > 33);
  assert.equal(kept(long).feed().at(5).reason, 'missing');
  // An empty cluster far ahead, and a later one that goes back.
  for (const time of [-1, 0]) {
    const back = mkv({gops:4, gop:12, perCluster:24, tracks:[second], between:c => c === 0 ? [el('1f43b675', num('e7', 40000)), el('1f43b675', num('e7', 0), el('a3', body(4, time, KEY, Buffer.alloc(9, SOUND))))] : []}), run = kept(back);
    const start = back.file.indexOf(el('1f43b675', num('e7', 40000))), last = back.samples[24].offset;
    run.feed(0, start + 9);
    assert.deepEqual([run.end, run.at(5).reason], [null, 'missing']);
    run.feed(start + 9, last);
    if (time < 0) assert.deepEqual([run.end, run.at(5)], ['start', {reason:'ended'}]);
    else { run.feed(last); assert.equal(whole(back, run.at(5)), 5); }
  }
});

test('a sound track has begun once a whole plain block of it, with content, has come by', () => {
  const second = el('ae', num('d7', 4), num('83', 2), text('86', 'A_PCM/INT/LIT')), heard = (bytes, time = 0) => body(4, time, KEY, Buffer.alloc(bytes, SOUND));
  // The block comes late, before picture 30 or a later one. from, to: its place.
  const made = (places, ...parts) => {
    const film = mkv({gops:5, gop:12, tracks:[second], block:(item, plain) => places.includes(item.number) ? [...parts, plain] : null}), from = film.file.indexOf(Buffer.concat(parts));
    return {film, from, to:from + Buffer.concat(parts).length, run:kept(film)};
  };
  const state = ({film, run}) => { assert.equal(run.end, null); return result(film, run.at(5)); };
  for (const step of [20000, 1]) {
    // Nothing in it: it never counts, and one with content after it does.
    const empty = made([30], el('a3', heard(0)));
    empty.run.feed(0, undefined, step);
    assert.equal(state(empty), 'missing');
    const later = made([30], el('a3', heard(0)), el('a3', heard(9)));
    later.run.feed(0, later.to - 1, step);
    assert.equal(state(later), 'missing');
    later.run.feed(later.to - 1, later.to);
    assert.equal(state(later), 5);
    // All but the last byte, which then comes alone or with the rest.
    for (const [cut, rest] of [[1, 0], [1, 5000], [400, 0], [399, 0]]) {
      const plain = made([30], el('a3', heard(400)));
      plain.run.feed(0, plain.to - cut, step);   // 400: just its header
      assert.equal(state(plain), 'missing', String(cut));
      plain.run.feed(plain.to - cut, plain.to + rest, step);
      assert.equal(state(plain), 5, `${cut} ${rest}`);
    }
    // In one call that ends with it.
    const once = made([30], el('a3', heard(400)));
    once.run.feed(0, once.to, once.to);
    assert.equal(state(once), 5);
    // In a group that says anything else, even what is known and right, it is
    // no proof: that is not checked. A block alone in its group is.
    const sound = el('a1', body(4, 0, 0, Buffer.alloc(40, SOUND))), twenty = num('9b', 20), nine = el('9b', Buffer.alloc(9, 1));
    for (const parts of [[sound, twenty], [twenty, sound], [sound, twenty, twenty], [twenty, twenty, sound], [twenty, sound, twenty], [sound, nine], [nine, sound], [sound, el('9b')], [el('9b'), sound],
      [sound, num('fa', 1)], [sound, num('fb', 1)], [sound, el('ec', Buffer.alloc(3))], [el('ec'), sound], [sound, el('bf', Buffer.alloc(4))]]) for (const good of [el('a0', sound), el('a3', heard(40))]) {
      const more = made([30], el('a0', ...parts), good), name = Buffer.concat(parts).toString('hex').replace(/21{2,}/g, '..');
      more.run.feed(0, more.to - good.length, step);
      assert.equal(state(more), 'missing', name);
      more.run.feed(more.to - good.length, more.to - 1, step);
      assert.equal(state(more), 'missing', name);
      more.run.feed(more.to - 1, more.to);
      assert.equal(state(more), 5, name);
    }
    const alone = made([30], el('a0', el('a1', body(4, 0, 0, Buffer.alloc(400, SOUND)))));
    alone.run.feed(0, alone.to - 1, step);
    assert.equal(state(alone), 'missing');
    alone.run.feed(alone.to - 1, alone.to);
    assert.equal(state(alone), 5);
    // One without content, or that says something not known here, is no proof.
    for (const parts of [[el('a1', body(4, 0, 0, Buffer.alloc(0)))], [el('a1', body(4, 0, 0, Buffer.alloc(40, SOUND))), num('75a2', 1000)], [el('4bad', Buffer.alloc(3)), el('a1', body(4, 0, 0, Buffer.alloc(40, SOUND)))]]) {
      const unclear = made([30], el('a0', ...parts));
      unclear.run.feed(0, undefined, step);
      assert.equal(state(unclear), 'missing');
    }
  }
  // Laced, not shown or with a reserved bit: no proof, whatever is in it. The
  // first one of these holds nothing but the sizes of two empty frames.
  const lace = Buffer.from([1, 0]), full = Buffer.alloc(40, SOUND), block = (flags, data) => body(4, 0, flags, data);
  const alone = (flags, data) => el('a3', block(flags, data)), inGroup = (flags, data) => el('a0', el('a1', block(flags, data)));
  const unproven = [...[2, 4, 6].flatMap(flags => [lace, full].flatMap(data => [alone(flags, data), alone(flags | KEY, data), inGroup(flags, data)])),
    ...[8, 16, 32, 64].flatMap(flags => [alone(flags | KEY, full), inGroup(flags, full)]), inGroup(1, full), inGroup(KEY, full)];
  for (const one of unproven) {
    const never = made([30], one);
    never.run.feed();
    assert.equal(state(never), 'missing', one.toString('hex', 0, 12));
    const then = made([30], one, alone(KEY, full));
    then.run.feed(0, then.to - 1);
    assert.equal(state(then), 'missing');
    then.run.feed(then.to - 1, then.to);
    assert.equal(state(then), 5, 'a plain one after it counts');
  }
  for (const one of [alone(0, full), alone(1, full), alone(KEY | 1, full), inGroup(0, full)]) {
    const plain = made([30], one);
    plain.run.feed(0, plain.to);
    assert.equal(state(plain), 5);
  }
  // Every block of a film's only sound laced, as some muxers write it.
  const laced = mkv({gops:4, gop:12, sound:0, tracks:[second], block:(item, plain, time) => [el('a3', body(4, item.pts - time, KEY | 6, full)), plain]}), all = kept(laced).feed();
  assert.equal(all.end, null);
  for (const {number} of laced.samples) assert.equal(all.at(number).reason, 'missing');
  // Cut off for good within it.
  const gone = made([30], el('a3', heard(400)));
  gone.run.feed(0, gone.to - 1).feed(gone.to);
  assert.equal(state(gone), 'missing');
});

test('a declared duration is one finite positive number, and nothing is shown beyond it', () => {
  const single = n => { const bytes = Buffer.alloc(4); bytes.writeFloatBE(n); return el('4489', bytes); };
  for (const duration of [[double('4489', 0)], [double('4489', -1000)], [double('4489', NaN)], [double('4489', Infinity)], [single(0)], [single(-Infinity)], [el('4489')], [el('4489', Buffer.alloc(2, 0x40))], [el('4489', Buffer.alloc(10, 0x40))],
    [double('4489', 500), double('4489', 500)]]) assert.equal(reasonOf({duration}), 'timing');
  for (const duration of [[], [single(500)], [double('4489', 500.25)]]) assert.equal(reasonOf({duration}), undefined);
  // A film of 13 s that says it has 30 ms.
  const film = mkv({gops:13, gop:24, duration:[double('4489', 30)]}), run = kept(film).feed();
  assert.deepEqual([run.end, run.capture.take(0.612)], ['timing', {reason:'ended'}]);
  // One that ends anywhere before its last picture does so as well, once that comes.
  const early = mkv({gops:4, gop:12, duration:[double('4489', 1000)]}), some = kept(early), at = early.samples.find(item => item.pts > 1000).offset;
  some.feed(0, at - 500);
  assert.equal(whole(early, some.at(5)), 5);
  some.feed(at - 500);
  assert.equal(some.end, 'timing');
  // The last picture before the end is shown until then and no longer.
  const exact = mkv({gops:3, gop:12, duration:[double('4489', 1000)], ticks:i => i < 24 ? i * 42 : 1000}), last = kept(exact);
  last.feed(0, exact.samples[25].offset - 100);
  assert.equal(whole(exact, last.capture.take(0.98)), 23);
  for (const [t, reason] of [[0.9985, 'boundary'], [0.9995, 'boundary'], [1, 'missing'], [1.2, 'missing']]) assert.equal(last.capture.take(t).reason, reason, String(t));
  // Without one the next picture alone tells.
  const open = mkv({duration:[]});
  assert.equal(whole(open, kept(open).feed().at(30)), 30);
});

test('times that contradict the order of IDR pictures end it, and equal ones give nothing', () => {
  // The last picture shown of a group moves to or past the next one, or one
  // moves to or before the first of its own group.
  const moved = (number, by) => ({ticks:i => i * 42, block:(item, plain, time) => item.number === number ? [el('a3', body(1, item.pts + by - time, item.key ? KEY : 0, item.bytes))] : null});
  for (const [number, by] of [[23, 42], [23, 900], [13, -42], [13, -500], [24, -42], [24, -100]]) {
    const run = kept(mkv({gops:4, gop:12, ...moved(number, by)})).feed();
    assert.equal(run.end, 'timing', `${number} ${by}`);
  }
  const film = mkv({gops:4, gop:12, ...moved(16, 42)}), run = kept(film).feed();
  for (const number of [12, 15, 18, 23]) assert.equal(run.at(number).reason, 'timing');
  for (const number of [5, 30]) assert.equal(whole(film, run.at(number)), number, 'other groups are untouched');
});

// ---- blocks

const at = (number, make) => ({block:(item, plain, time) => item.number === number ? make(item, plain, time) : null});
const filler = count => Buffer.alloc(count * 5, hex('000000010c')); // units that say nothing
const simple = (flags, data) => (item, plain, time) => [el('a3', body(1, item.pts - time, flags | (item.key ? KEY : 0), data ? data(item.bytes) : item.bytes))];
const grouped = (before, after, flags = 0) => (item, plain, time) => [el('a0', ...before, el('a1', body(1, item.pts - time, flags, item.bytes)), ...after)];

test('nothing after an IDR picture is shown before it, whatever became of its group', () => {
  // Picture 28 of the group at 1000 ms moves into the closed one before it.
  const film = (changes, by = 510) => mkv({gops:6, gop:24, block:(item, plain, time) => {
    if (item.number === 28) return [el('a3', body(1, by - time, 0, item.bytes))];
    return changes[item.number] ? changes[item.number](item, plain, time) : null;
  }});
  const silent = (item, plain, time) => [el('a3', body(1, item.pts - time, 0, item.bytes))];
  const ways = {
    nothing:{}, 'an unknown element':{26:(item, plain) => [el('4bad', Buffer.alloc(3)), plain]}, 'a picture in a block group':{26:grouped([], [num('9b', 42)])},
    'an IDR picture without its mark':{24:silent}
  };
  for (const [name, changes] of Object.entries(ways)) for (const by of [510, 999, 1000]) {
    const run = kept(film(changes, by)).feed();
    assert.deepEqual([run.end, run.capture.take(0.52)], ['timing', {reason:'ended'}], `${name} ${by}`);
  }
  // Even once the ring has pushed the start of its group out.
  const large = mkv({gops:3, gop:24, sizes:[9000, 2500], block:(item, plain, time) => item.number === 45 ? [el('a3', body(1, 990 - time, 0, item.bytes))] : null}), small = kept(large, {capacity:20000});
  const at = large.samples.find(item => item.number === 45).offset;
  small.feed(0, at - 500);
  assert.deepEqual([small.end, small.at(26).reason], [null, 'missing']);
  small.feed(at - 500);
  assert.equal(small.end, 'timing');
  // Later than the IDR picture is fine, also without a group.
  const fine = film(ways['an unknown element'], 1001);
  assert.equal(kept(fine).feed().end, null);
});

test('chapters that only a second seek head tells of are not missed', () => {
  const chapters = el('1043a770', el('45b9', num('45dd', 1))), late = el('114d9b74', el('4dbb', el('53ab', hex('1043a770')), num('53ac', 300000, 8)));
  const options = {gops:4, gop:24, between:c => c === 2 ? [late, chapters] : []}, clip = mkv(options), place = clip.file.indexOf(late);
  assert.ok(place > PREFIX);
  // Named by the first one: refused before a byte of video, also if the tail was read first.
  const named = mkv({...options, seeks:[['1549a966', null], ['1654ae6b', null], ['114d9b74', place - 60]]}), run = kept(named).feed(place - 100).feed(0);
  assert.deepEqual([run.end, run.capture.stats().kept, run.at(5)], ['layout', 0, {reason:'ended'}]);
  // Not named: it ends once playback comes to it, not by what is read elsewhere.
  const silent = kept(clip).feed(place - 100).feed(0, place - 100);
  assert.equal(silent.end, null);
  silent.feed(place - 100);
  assert.deepEqual([silent.end, silent.at(5)], ['layout', {reason:'ended'}]);
});

test('video that cannot be looked at, or says that it is changed, ends it: the header may no longer tell how to decode', () => {
  const set = unit(Buffer.from([0x68, 1, 2, 3])), long = unit(Buffer.concat([Buffer.from([0x67]), RECORDS.avcC.subarray(9, 20)]));
  const changes = {
    blocks:{
      'Xiph lacing':simple(2), 'EBML lacing':simple(6), 'fixed lacing':simple(4), 'not shown':simple(8), reserved:simple(16), empty:simple(0, () => Buffer.alloc(0)),
      'laced in a group':grouped([], [], 4), 'not shown in a group':grouped([], [], 8), 'marked in a group':grouped([], [], KEY), 'the last bit in a group':grouped([], [], 1),
      'a new state':grouped([], [el('a4', RECORDS.avcC)]), 'a new state, told first':grouped([el('a4', RECORDS.avcC)], []), 'an empty state':grouped([], [el('a4')]),
      additions:grouped([], [el('75a1', el('a6', el('a5', Buffer.alloc(4))))]), 'part of it left out':grouped([], [num('75a2', 1000000)]), slices:grouped([], [el('8e')]), 'something unknown':grouped([el('4bad')], [num('9b', 42)])
    },
    malformed:{
      zeros:simple(0, bytes => Buffer.alloc(bytes.length)), 'cut short':simple(0, bytes => bytes.subarray(0, bytes.length - 1)), 'start codes':simple(0, bytes => Buffer.concat([Buffer.from([0, 0, 1]), bytes])),
      'another picture set':simple(0, bytes => Buffer.concat([set, bytes])), 'another sequence set':simple(0, bytes => Buffer.concat([long, bytes])), 'another set after it':simple(0, bytes => Buffer.concat([bytes, set])), 'a set alone':simple(0, () => set), 'two pictures':simple(0, bytes => Buffer.concat([bytes, bytes])),
      'more units than are looked at':simple(0, bytes => Buffer.concat([filler(128), bytes]))
    }
  };
  for (const [reason, some] of Object.entries(changes)) for (const [name, make] of Object.entries(some)) for (const number of [0, 24, 25, 30]) for (const step of [20000, 1]) {
    const film = mkv({gops:4, gop:12, sizes:[900, 300], sound:20, ...at(number, make)}), run = kept(film).feed(0, film.file.length, step);
    assert.equal(run.end, reason, `${name} ${number}`);
    for (const {number:n} of film.samples) assert.deepEqual(run.at(n), {reason:'ended'}, name);
  }
});

test('a plain picture in a block group, or next to something unknown, costs its group and only that', () => {
  const changes = {
    'a block group':grouped([], [num('9b', 42)]), 'with references and a priority':grouped([num('fa', 1), num('fb', 1)], [el('ec', Buffer.alloc(3)), el('fb', hex('d6'))]),
    'an unknown element before it':(item, plain) => [el('4bad', Buffer.alloc(9)), plain]
  };
  for (const [name, make] of Object.entries(changes)) for (const number of [24, 25, 30]) {
    const film = mkv({gops:5, gop:12, ...at(number, make)}), run = kept(film).feed();
    assert.equal(run.end, null, name);
    // Without its first picture a group has no start, and the one before no end.
    for (const {number:n, group} of film.samples) {
      const got = run.at(n);
      const own = group === 2 && !(number === 24 && /unknown/.test(name)); // that one lies before the group
      if (group === 4 || own || group === 1 && number === 24) assert.equal(got.reason, 'missing', `${name} ${number} ${n}`);
      else assert.equal(whole(film, got), n, name);
    }
  }
  // ffmpeg writes films of uneven durations like this, from the first one on.
  assert.equal(kept(mkv({gops:3, gop:12, ...at(0, changes['a block group'])})).feed().end, 'blocks');
  const film = mkv({gops:3, gop:12, ...at(5, simple(1))});
  assert.equal(whole(film, kept(film).feed().at(5)), 5, 'one that others do not need is a plain picture');
});

test('a start needs both a real IDR picture and the mark of one', () => {
  // Marked, yet not a picture that forgets all before it: one among others.
  const open = mkv({gops:4, gop:12, sample:(item, r) => item.number === 12 ? picture(item.number, 1, 3000, r) : null}), first = kept(open).feed();
  for (const number of [3, 12, 20]) {
    const answer = first.at(number);
    assert.equal(whole(open, answer), number);
    assert.equal(answer.units[0].stamp, 0);
  }
  // An IDR picture without the mark: its group and the one before are unclear.
  const silent = mkv({gops:4, gop:12, block:(item, plain, time) => item.number === 12 ? [el('a3', body(1, item.pts - time, 0, item.bytes))] : null}), second = kept(silent).feed();
  for (const number of [3, 12, 20]) assert.equal(second.at(number).reason, 'missing');
  assert.equal(whole(silent, second.at(30)), 30);
  // Nothing before the first of them, not even a picture that stands alone.
  const late = mkv({gops:4, gop:12, sample:(item, r) => item.number === 0 ? picture(0, 1, 3000, r) : null}), third = kept(late).feed();
  assert.equal(third.at(3).reason, 'missing');
  assert.equal(whole(late, third.at(15)), 15);
  assert.equal(third.capture.stats().samples, 36, 'and of those before it none stays');
});

test('a structure that contradicts itself ends it, before anything after that is used', () => {
  const block = (track, time, bytes = Buffer.alloc(9)) => el('a3', body(track, time, KEY, bytes));
  const cases = {
    'a track no one declared':{inside:c => c === 1 ? [block(9, 0)] : []}, 'a second time':{inside:c => c === 1 ? [num('e7', 900)] : []}, 'encrypted':{inside:c => c === 1 ? [el('af', Buffer.alloc(9))] : []},
    'a block outside a group':{inside:c => c === 1 ? [el('a1', body(2, 0, 0, Buffer.alloc(9)))] : []}, 'a group without a block':{inside:c => c === 1 ? [el('a0', num('9b', 3))] : []},
    'a group of two blocks':{inside:c => c === 1 ? [el('a0', ...[1, 2].map(() => el('a1', body(2, 0, 0, Buffer.alloc(9)))))] : []}, 'a cluster in a cluster':{inside:c => c === 1 ? [el('1f43b675', num('e7', 1))] : []},
    'a block shorter than its header':{inside:c => c === 1 ? [el('a3', Buffer.from([0x81, 0]))] : []}, 'a block longer than its cluster':{inside:c => c === 1 ? [Buffer.concat([hex('a3'), size(1e9, 5)])] : []},
    'an unknown length':{inside:c => c === 1 ? [hex('a3ff')] : []}, 'no such number':{inside:c => c === 1 ? [hex('00')] : []}, 'silent tracks':{inside:c => c === 1 ? [el('5854')] : []},
    'a cluster without a time':{between:c => c === 0 ? [el('1f43b675', block(2, 0))] : []}, 'an empty cluster':{between:c => c === 0 ? [el('1f43b675')] : []}, 'a cluster of unknown length':{unknownCluster:1},
    'other tracks':{between:c => c === 0 ? [el('1654ae6b')] : []}, 'another file':{between:c => c === 0 ? [el('1a45dfa3')] : []}, 'another seek head':{between:c => c === 0 ? [el('114d9b74')] : []}, 'chapters':{between:c => c === 0 ? [el('1043a770')] : []}, 'something unknown between clusters':{between:c => c === 0 ? [el('4bad')] : []}
  };
  for (const [name, options] of Object.entries(cases)) for (const step of [20000, 1]) {
    const film = mkv({gops:4, gop:12, perCluster:16, ...options}), run = kept(film).feed(0, film.file.length, step);
    assert.ok(['layout', 'unknown-size'].includes(run.end), name + ' ' + run.end);
    assert.deepEqual([run.detached, run.capture.stats().memory, run.at(3)], [1, 0, {reason:'ended'}], name);
  }
  const fine = mkv({gops:4, gop:12, perCluster:16, between:() => [el('ec', Buffer.alloc(40)), el('1c53bb6b', Buffer.alloc(9)), el('1254c367', Buffer.alloc(9))], inside:() => [num('a7', 4), num('ab', 3), el('ec')]});
  assert.equal(whole(fine, kept(fine).feed().at(30)), 30);
});

test('one damaged byte in the structure never gives a wrong picture', () => {
  const film = mkv({gops:5, gop:12, sizes:[2000, 400], sound:60, subtitles:false, perCluster:16}), r = random(21), ends = {};
  // The number of a track, the flags, sizes and kinds of blocks and clusters.
  // Not their times: another time is another film.
  const places = film.samples.slice(3).flatMap(item => [1, 4, 5, 6, 7].map(back => item.offset - back)).concat(film.samples.slice(3).flatMap(item => [71, 72, 73].map(back => item.offset - back)), film.clusters.flatMap(at => [0, 1, 2, 3, 4, 5, 6, 7].map(n => at + n)));
  for (let i = 0; i < 1500; i++) {
    const at = places[Math.floor(r() * places.length)], file = Buffer.from(film.file), old = file[at];
    file[at] = r() < 0.5 ? old ^ 1 << Math.floor(r() * 8) : Math.floor(r() * 256);
    // Video named sound, or padding, is not there for the player either.
    if ([0x82, 0xec, 0xa7, 0xab].includes(file[at])) continue;
    const run = kept({...film, file}).feed(0, file.length, 5000);
    ends[run.end] = (ends[run.end] || 0) + 1;
    for (const number of [2, 11, 14, 26, 40]) {
      const answer = run.at(number);
      if (!answer.reason) assert.equal(whole(film, answer), number, `${at} ${old} ${file[at]}`);
    }
  }
  assert.ok(ends.layout > 100 && ends.null > 100, JSON.stringify(ends));
});

// ---- limits

test('too long and too large groups are refused, and one picture that is too large ends it', () => {
  const long = mkv({gops:3, gop:400, sizes:[500, 50], sound:0, subtitles:false}), first = kept(long).feed();
  assert.equal(whole(long, first.at(300)), 300);
  assert.equal(first.at(390).reason, 'limit');
  const endless = mkv({gops:2, gop:1100, sizes:[500, 50], sound:0, subtitles:false});
  assert.equal(kept(endless).feed().at(3).reason, 'limit', 'all of a group is looked at, so that has an end too');
  const heavy = (from, bytes) => ({gops:3, gop:7, sizes:[3500000, 10], sample:(item, r) => item.index >= from && item.index < from + 2 ? picture(item.number, 1, bytes, r) : null});
  const large = mkv(heavy(1, 3000000)), second = kept(large).feed(0, undefined, 500000);
  assert.equal(whole(large, second.at(0)), 0);
  assert.equal(second.at(6).reason, 'limit');
  const huge = mkv(heavy(8, 4200000)), third = kept(huge).feed(0, undefined, 500000);
  assert.deepEqual([third.end, third.detached, third.capture.stats().memory], ['oversized', 1, 0], 'what it says about later ones is not known');
});

test('the units of a picture, a call and an answer are counted', () => {
  // 4 MB of the smallest units there are.
  const flood = mkv({gops:3, gop:7, sizes:[3500000, 10], sample:item => item.number === 8 ? filler(800000) : null}), run = kept(flood), {readUIntBE} = Buffer.prototype;
  let reads = 0;
  Buffer.prototype.readUIntBE = function (...args) { reads++; return readUIntBE.apply(this, args); };
  try { run.feed(0, undefined, 65536); } finally { Buffer.prototype.readUIntBE = readUIntBE; }
  assert.equal(run.end, 'malformed');
  assert.ok(reads > 100 && reads < 400, `${reads} of 800000 units`);
  // In one call: elements, pictures and their units together, never more than
  // 8,192. The pictures that would go beyond are looked at in a call of their
  // own, later.
  const busy = units => mkv({gops:2, gop:80, sizes:[500, 50], sound:0, subtitles:false, sample:item => Buffer.concat([filler(units), item.bytes])});
  assert.equal(kept(busy(20)).feed(0, undefined, MIB).end, null);
  const split = kept(busy(100)).feed(0, undefined, MIB), parts = split.capture.stats();
  assert.deepEqual([split.end, parts.limited, parts.stepped, parts.pending, split.jobs.length], [null, 1, 1, 82, 1]);
  split.run();
  assert.deepEqual([split.end, split.capture.stats().pending, split.capture.stats().deferred, split.jobs.length], [null, 0, 2, 0]);
  assert.equal(kept(busy(100)).feed(0, undefined, 9000).end, null);
  // Also if the last picture of a call is what goes too far: it waits.
  const full = busy(100), upTo = index => full.samples[index].offset + full.samples[index].bytes.length;
  const over = kept(full).feed(0, upTo(79), upTo(79));
  assert.deepEqual([over.end, over.capture.stats().limited, over.capture.stats().pending, over.jobs.length], [null, 1, 1, 1]);
  over.feed(upTo(79), upTo(80));            // the next call looks at it first
  assert.equal(whole(full, over.at(5)), 5);
  assert.deepEqual([over.capture.stats().pending, over.capture.stats().deferred, over.jobs.length], [0, 0, 0], 'an answer looks at what waits first, and nothing is left for later');
  const under = kept(full).feed(0, upTo(78), upTo(78));
  assert.deepEqual([under.end, under.capture.stats().limited, under.jobs.length], [null, 0, 0]);
  // The same for time: a picture is looked at whole, and the call is counted.
  let time = 0;
  const tardy = kept(full, {now:() => time}), part = () => tardy.capture.observe(upTo(0), Buffer.from(full.file.subarray(upTo(0), upTo(1))));
  tardy.feed(0, upTo(0));
  const {readUIntBE:readSize} = Buffer.prototype;
  Buffer.prototype.readUIntBE = function (...args) { time += 0.1; return readSize.apply(this, args); };
  try { part(); } finally { Buffer.prototype.readUIntBE = readSize; }
  assert.deepEqual([tardy.end, tardy.capture.stats().slow, tardy.capture.stats().limited, tardy.capture.stats().pending], [null, 1, 1, 0]);
  // For one answer: 241 pictures of 17 units are 4,097, 240 are 4,080.
  const many = mkv({gops:2, gop:250, sample:item => Buffer.concat([filler(16), item.bytes])}), all = kept(many).feed();
  const answers = many.samples.slice(0, 250).map((item, i) => [i + 1, all.at(item.number)]);
  for (const [count, answer] of answers) {
    if (count * 17 > 4096) assert.equal(answer.reason, 'limit', String(count)); else assert.equal(answer.units.length, count);
  }
  assert.equal(all.capture.take(249.45 / 24).reason, 'limit');
  // 4,096 to the unit, and one more.
  const exact = extra => mkv({gops:2, gop:250, sample:item => Buffer.concat([filler(item.index === 0 ? 32 + extra : 16), item.bytes])});
  for (const [extra, reason] of [[0, undefined], [1, 'limit']]) {
    const film = exact(extra), answer = kept(film).feed().at(film.samples[239].number);
    assert.equal(answer.reason, reason);
  }
});

test('the ring keeps the newest pictures within its size, and whole groups or none', () => {
  const film = mkv({gops:12, gop:24}), run = kept(film, {capacity:200000}), hits = [];
  run.feed(0, undefined, 9000);
  const stats = run.capture.stats();
  assert.ok(stats.evicted > 0 && stats.maxMemory <= 200000);
  for (const {number, group} of film.samples) if (!run.at(number).reason) { assert.equal(whole(film, run.at(number)), number); hits.push(group); }
  assert.ok(hits.length > 24 && !hits.includes(0) && !hits.includes(11));
  for (const group of new Set(hits)) assert.equal(hits.filter(one => one === group).length, 24);
  run.capture.stop();
  assert.deepEqual([run.end, run.detached, run.capture.stats().memory, run.capture.take(1)], ['stopped', 1, 0, {reason:'ended'}]);
  // A group longer than the ring never fits.
  const long = mkv({gops:2, gop:80}), small = kept(long, {capacity:60000}).feed();
  for (const number of [0, 40, 79]) assert.equal(small.at(number).reason, 'missing');
});

test('what cannot wait is done at once, and with no budget left, or at a limit of its call, it ends', () => {
  const film = mkv({gops:4, gop:24});
  let time = 0, cost = 0;
  const slow = kept(film, {now:() => time += cost});
  slow.feed(0, 60000);
  cost = 50;                                 // every look at the clock takes 50 ms
  // All of this piece was followed before the clock was read again: slow,
  // not the end. The pictures of it wait, since the call has no time left.
  slow.feed(60000, 80000);
  const work = slow.capture.summary();
  assert.deepEqual([slow.end, work.slow, work.lastMs, work.windowMs, slow.capture.stats().pending > 0, slow.jobs.length], [null, 1, 100, 100, true, 1]);
  // The next piece finds the rolling second spent: it cannot wait, so it ends.
  slow.feed(80000, undefined, 1000);
  assert.deepEqual([slow.end, slow.detached, slow.jobs.length, slow.capture.stats().memory, slow.capture.summary().stage, slow.capture.summary().limit, slow.capture.summary().lastSteps],
    ['load', 1, 0, 0, 'follow', 'budget', 0]);
  // So does one that runs out of time half way, or of the rolling second.
  // Before that, a call that only read the clock spent 36 ms of it, or none.
  for (const [before, ms, limit] of [[0, 9, 'time'], [36, 5, 'budget']]) {
    let now = 0, step = 0;
    const late = kept(film, {now:() => now += step});
    late.feed(0, 60000);
    step = before;
    late.feed(0, 100);                       // read again
    step = ms;
    late.feed(60000, undefined, MIB);
    const {stage, limit:which, lastSteps, windowMs} = late.capture.summary();
    assert.deepEqual([late.end, stage, which, lastSteps], ['load', 'follow', limit, 64], limit);
    assert.equal(windowMs, before + 2 * ms, 'what it took until it ended counts');
  }
  // More elements in one call than are looked at: what it would leave out
  // could never be made up for.
  const crowded = mkv({gops:2, gop:12, inside:c => c ? [] : [Buffer.alloc(40000, hex('ec80'))]}), run = kept(crowded).feed(0, undefined, 60000);
  assert.deepEqual([run.end, run.capture.stats().limited], ['load', 1]);
  assert.equal(kept(crowded).feed(0, undefined, 9000).end, null, 'the same in smaller pieces is fine');
});

test('reading the header is work like any other, at every arm', () => {
  // Elements that say nothing, wherever they may be.
  const nothing = count => Buffer.alloc(count * 2, hex('ec80')), more = count => Array.from({length:count}, (_, i) => el('ae', num('d7', i + 4), num('83', 33)));
  const before = (film, count) => { const at = film.file.indexOf(hex('18538067')); return {...film, file:Buffer.concat([film.file.subarray(0, at), nothing(count), film.file.subarray(at)])}; };
  const options = {gops:4, gop:12}, plain = mkv(options);
  // Reads of the clock, each some milliseconds after the one before it.
  const armed = (film, tick = 0) => { const clock = {reads:0}, log = kept(film, {now:() => clock.reads++ * tick}); return Object.defineProperty(log, 'reads', {get:() => clock.reads}); };
  const loads = {
    'tracks and nothing':mkv({...options, tracks:more(4095), extras:[nothing(13500)]}), 'before the segment':before(plain, 9000), 'before the first cluster':mkv({...options, extras:[nothing(9000)]}),
    'in the info':mkv({...options, info:[nothing(9000)]}), 'in the tracks':mkv({...options, tracks:[nothing(9000)]}), 'in the entry of a track':mkv({...options, entry:[nothing(9000)]}),
    'in the picture':mkv({...options, shape:[nothing(9000)]}), 'in the seek head':mkv({...options, extras:[el('114d9b74', nothing(9000))]}), 'in the chapters':mkv({...options, extras:[el('1043a770', el('45b9', nothing(9000)))]})
  };
  for (const [name, film] of Object.entries(loads)) for (let arm = 0; arm < 2; arm++) {
    const run = armed(film);
    assert.deepEqual([run.end, run.detached, run.capture.take(0.2)], ['load', 1, {reason:'ended'}], name);
    assert.ok(run.reads >= 128 && run.reads <= 130, `${name}: ${run.reads} looks at the clock in 8192 steps`);
    run.feed();
    const stats = run.capture.stats();
    assert.deepEqual([stats.limited, stats.memory, stats.maxMemory, stats.kept, stats.calls, stats.active], [1, 0, 0, 0, 0, false], name);
  }
  // Time runs out first: 3 ms for 64 elements. That is tried again, twice.
  const slow = armed(loads['tracks and nothing'], 3);
  assert.deepEqual([slow.end, slow.reads, slow.capture.stats().limited, slow.capture.stats().maxMs, slow.jobs.length], [null, 5, 1, 12, 1]);
  slow.run();
  assert.deepEqual([slow.end, slow.detached, slow.reads, slow.capture.stats().limited, slow.capture.stats().setups, slow.capture.summary().limit], ['load', 1, 15, 3, 3, 'time']);
  // Fewer than 64 elements, and only the end tells how long they took: all
  // of the header was read, which is what counts.
  const short = {...options, sound:0, subtitles:false, seeks:[]};
  for (const [ms, limited] of [[8, 0], [9, 1]]) {
    const run = armed(mkv(short), ms), stats = run.capture.stats();
    assert.deepEqual([run.reads, run.end, run.detached, stats.limited, stats.slow, stats.maxMs, stats.cpuMs, stats.memory, stats.ready], [2, null, 0, limited, limited, ms, ms, 0, true]);
  }
  // A refusal keeps its reason, and what it took counts.
  const refused = armed(mkv({...short, codec:'V_MPEGH/ISO/HEVC'}), 9);
  assert.deepEqual([refused.end, refused.detached, refused.capture.stats().limited, refused.capture.stats().cpuMs], ['codec', 1, 1, 9]);
  // Ordinary ones, and such with far more than usual, are fine, at each arm.
  for (const film of [plain, before(plain, 1000), mkv({...options, tracks:more(1000), extras:[nothing(3000)]})]) for (let arm = 0; arm < 2; arm++) {
    const run = armed(film);
    assert.deepEqual([run.end, run.capture.stats().limited, run.capture.stats().memory], [null, 0, 0]);
    run.feed();
    assert.equal(run.at(5).reason, undefined);
  }
  assert.equal(reasonOf({tracks:[...more(500), el('ae', num('d7', 200), num('83', 33))]}), 'layout', 'a number used twice, among many');
});

test('one call over 8 ms is counted, and many that share a second leave the pictures waiting, for a whole second', () => {
  const film = mkv({gops:4, gop:12}), next = film.samples.find(item => item.number === 24), from = next.offset - 7, to = next.offset + next.bytes.length, {readUIntBE} = Buffer.prototype;
  // The clock stands still but for the look at the first unit of a call.
  const run = () => {
    const log = {time:0};
    Object.assign(log, kept(film, {now:() => log.time}));
    log.taking = (ms, a, b) => {
      Buffer.prototype.readUIntBE = function (...args) { log.time += ms; ms = 0; return readUIntBE.apply(this, args); };
      try { log.capture.observe(a, Buffer.from(film.file.subarray(a, b))); } finally { Buffer.prototype.readUIntBE = readUIntBE; }
      return log.capture;
    };
    return log;
  };
  // The IDR picture that closes the group arrives in a call of its own.
  for (const [ms, limited] of [[8, 0], [9, 1]]) {
    const log = run(), {capture} = log;
    log.taking(0, 0, from);
    assert.equal(capture.take(middle(film, 18)).reason, 'missing');
    log.taking(ms, from, to);
    const stats = capture.stats(), answer = capture.take(middle(film, 18));
    assert.deepEqual([stats.limited, stats.slow, stats.active, stats.maxMs], [limited, limited, true, ms]);
    assert.equal(whole(film, answer), 18);
    log.taking(9, to, to + 5000);
    assert.deepEqual([capture.stats().slow, capture.stats().active], [limited + 1, true], 'each one');
  }
  // Calls that are each short enough still share the 40 ms of a second. The
  // look at pictures stops once 20 ms are spent, and waits until no more than
  // 10 ms are. The calls ended in the first 50 ms, which count until 1,050 ms.
  const many = run();
  for (let i = 0; i < 6; i++) {
    const item = film.samples[i];
    many.taking(8, i ? film.samples[i - 1].offset + film.samples[i - 1].bytes.length : 0, item.offset + item.bytes.length);
  }
  const waiting = many.capture.stats();
  assert.deepEqual([waiting.active, waiting.limited, waiting.waited, waiting.cpuMs, waiting.windowMs, waiting.pending, many.jobs.length], [true, 0, 3, 24, 24, 3, 1]);
  assert.equal(many.capture.take(middle(film, 1)).reason, 'behind', 'no answer while any picture waits');
  assert.equal(many.capture.current(), false);
  many.time = 1049;
  many.jobs.shift().call();
  assert.deepEqual([many.capture.stats().pending, many.capture.stats().deferred, many.jobs.length], [3, 1, 1], 'not a moment early');
  many.time = 1050;
  many.run();
  assert.deepEqual([many.capture.stats().pending, many.capture.stats().active, many.capture.stats().deferred, many.capture.current()], [0, true, 2, true]);
});

test('an interrupted connection ends it, as for any file', () => {
  const film = mkv(), run = kept(film).feed(0, 100000);
  run.capture.reset();
  assert.deepEqual([run.end, run.capture.stats().memory, run.capture.take(0.5)], ['reset', 0, {reason:'ended'}]);
});

test('the module only reads: no request, file, log or search for a start', () => {
  const source = fs.readFileSync('service/avc-mkv.js', 'utf8');
  assert.doesNotMatch(source, /console|require\('(?:node:)?(?:https?|fs|net|child_process)'\)|indexOf\(.*0x1f|\.includes\(CLUSTER|'ascii'/);
});
