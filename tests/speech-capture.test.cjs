// AAC frames recovered from ordinary relay traffic, with synthetic files and
// a loopback origin only.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const {readAudioTrack} = require('../service/aac-track');
const {createCapture} = require('../service/speech-capture');
const {openRelay} = require('../service/vod-relay');
const {FRAME, LC, random, frames, box, words, mp4, mp4Header, mkv} = require('./speech-fixture.cjs');

const headerOf = (kind, file) => kind === 'mp4' ? mp4Header(file) : file.subarray(0, 65536);
const inspect = (kind, file) => readAudioTrack(kind, headerOf(kind, file), file.length);
const settle = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));
const LOOK = 250; // ms: a late look for Cues happens 200 ms after the read that asked

// A capture over a file whose frames are known, and what it delivered.
async function capture(kind, file, options = {}) {
  const log = {batches:[], drops:[], end:null, config:null};
  const tap = createCapture({container:kind, header:headerOf(kind, file), total:file.length, window:2, period:4, now:() => 0,
    onStart(config) { log.config = config; },
    onBatch(batch) { log.batches.push(batch); if (!options.hold) batch.release(); },
    onDrop(window, reason) { log.drops.push(reason); }, onEnd(reason) { log.end = reason; }, ...options});
  await settle();
  return Object.assign(log, {tap, units:() => log.batches.flatMap(batch => batch.units)});
}
// Every delivered frame is byte exact and at its own time.
function exact(units, source, shift = 0) {
  for (const unit of units) {
    const index = Math.round((unit.time + shift) / FRAME);
    assert.ok(Math.abs(unit.time + shift - index * FRAME) < 0.001, 'time of frame ' + index);
    assert.ok(unit.data.equals(source[index]), 'bytes of frame ' + index);
  }
}

test('accepts a sole AAC-LC 48 kHz stereo track in MP4 and MKV and keeps its exact decoder configuration', async () => {
  const units = frames(400);
  for (const [kind, file] of [['mp4', mp4(units)], ['mp4', mp4(units, {edit:null, wide:true, lastDelta:300, videoEdit:[2002, 1]})], ['mkv', mkv(units)],
    ['mkv', mkv(units, {delay:21333333, config:Buffer.from([0x11, 0x90, 0x56, 0xe5, 0])})]]) {
    const {track, reason} = await inspect(kind, file);
    assert.equal(reason, undefined);
    assert.deepEqual([track.container, track.codec, track.sampleRate, track.channels], [kind, 'mp4a.40.2', 48000, 2]);
    assert.ok(track.description.subarray(0, 2).equals(LC));
    assert.ok(track.uncertainty >= 0 && track.uncertainty < 0.05);
  }
});

test('refuses every track, configuration and timeline it cannot place exactly', async () => {
  const units = frames(400);
  const he = Buffer.from([0x11, 0x90, 0x56, 0xe5, 0x80]);
  for (const [reason, options] of [['audio-tracks', {audioTracks:2}], ['audio-tracks', {audioTracks:0}], ['fragmented', {fragmented:true}],
    ['codec', {entry:'ac-3'}], ['codec', {entry:'ec-3'}], ['codec', {entry:'enca'}], ['config', {object:0x6b}], ['config', {channels:6}], ['config', {rate:44100}],
    ['config', {config:Buffer.from([0x12, 0x10])}], ['config', {config:Buffer.from([0x2b, 0x11, 0x88])}], ['config', {config:he}],
    ['config', {config:Buffer.from([0x11, 0x94])}], ['timing', {delta:1000}], ['timing', {ctts:true}], ['timing', {scale:44100}],
    ['edits', {edit:[0, 2, 500]}], ['edits', {edit:[48000, 1]}], ['edits', {edit:[-1, 1]}], ['edits', {videoEdit:[0, 2, 500]}],
    ['edits', {videoEdit:[24000, 1]}], ['layout', {reorder:true}],
    // An edit that does not play the rest of its track.
    ['edits', {edit:[1024, 1, undefined, 0.001]}], ['edits', {edit:[1024, 1, undefined, 0]}], ['edits', {edit:[1024, 1, undefined, 5]}], ['edits', {edit:[1024, 1, undefined, 1000]}],
    ['edits', {videoEdit:[2002, 1, undefined, 0.001]}], ['edits', {videoEdit:[0, 1, undefined, 1000]}],
    // Anything but one plain reference to this very file.
    ...[box('url ', words(0)), box('url ', words(3)), box('url ', words(1), Buffer.from('a\0\0\0')), box('urn ', words(1)), box('alis', words(1)), box('url ', words(0x01000001))]
      .map(reference => ['layout', {reference}]), ['layout', {references:2}], ['layout', {references:0}]]) {
    assert.equal((await inspect('mp4', mp4(units, options))).reason, reason, JSON.stringify(options));
  }
  for (const [reason, options] of [['layout', {audioTracks:2}], ['audio-tracks', {audioTracks:0}], ['layout', {numbers:[1, 0]}], ['layout', {numbers:[0, 2]}],
    ['layout', {numbers:[2, 2]}], ['codec', {codec:'A_AC3'}], ['codec', {codec:'A_EAC3'}],
    ['codec', {codec:'A_AAC/MPEG4/LC'}], ['encoding', {encoding:true}], ['config', {config:he}], ['config', {config:Buffer.alloc(0)}], ['config', {channels:6}],
    ['config', {rate:44100}], ['edits', {delay:500000000}], ['timing', {trackScale:true}], ['start', {offset:1.5}], ['unknown-size', {unknown:true}],
    ['timing', {scale:5000000}]]) {
    assert.equal((await inspect('mkv', mkv(units, options))).reason, reason, JSON.stringify(options));
  }
  const file = mp4(units), untimed = Buffer.from(file);
  untimed.write('free', untimed.indexOf('mvhd'));
  assert.equal((await inspect('mp4', untimed)).reason, 'timing', 'no movie clock to read an edit with');
  assert.equal((await readAudioTrack('mp4', null, file.length)).reason, 'no-index');
  assert.equal((await readAudioTrack('mp4', headerOf('mp4', file).subarray(0, 900), file.length)).reason, 'layout');
  assert.equal((await readAudioTrack('ts', headerOf('mp4', file), file.length)).reason, 'layout');
  assert.equal((await readAudioTrack('mkv', mkv(units).subarray(0, 60), 1e8)).reason, 'no-index');
});

test('no single corrupted index byte makes the reader throw or loop', async () => {
  const units = frames(60), r = random(9);
  for (const [kind, file] of [['mp4', mp4(units, {video:100})], ['mkv', mkv(units, {video:100})]]) {
    const header = headerOf(kind, file);
    for (let n = 0; n < 1500; n++) {
      const bad = Buffer.from(header);
      bad[Math.floor(r() * Math.min(bad.length, 1200))] = Math.floor(r() * 256);
      const result = await readAudioTrack(kind, bad, file.length);
      assert.ok(result.track || typeof result.reason === 'string');
    }
  }
});

test('rebuilds byte-exact frames at their own times from any fragmentation of the traffic', async () => {
  const units = frames(1200);
  for (const [kind, file] of [['mp4', mp4(units)], ['mkv', mkv(units)], ['mkv', mkv(units, {groups:true})]]) {
    for (const seed of [1, 2, 3, 4]) {
      const log = await capture(kind, file), r = random(seed);
      const most = [7, 300, 5000, 70000][seed - 1];
      for (let at = 0; at < file.length;) { const next = Math.min(file.length, at + 1 + Math.floor(r() * most)); log.tap.observe(at, file.subarray(at, next)); at = next; }
      exact(log.units(), units, kind === 'mp4' ? FRAME : 0);
      assert.deepEqual(log.drops, [], kind + ' ' + most);
      assert.equal(log.batches.filter(batch => batch.last).length, 6, 'six whole two-second windows');
      assert.equal(log.units().length, 6 * 94 + 60, 'and whole batches of the one the file cuts off');
      assert.equal(log.tap.stats().held, 0);
    }
  }
});

// ---- where media data may be believed to start

const TRAFFIC = 1460;
function stream(log, file, from, to = file.length, step = TRAFFIC) { for (let at = from; at < to; at += step) log.tap.observe(at, file.subarray(at, Math.min(to, at + step))); }
// Pieces a relay may hold: the first bytes after an MP4 index, or a tail.
const following = file => { const start = mp4Header(file).length; return [{start, bytes:file.subarray(start, start + 64)}]; };
const tailOf = (file, size = 60000) => [{start:0, bytes:file.subarray(0, 65536)}, {start:file.length - size, bytes:file.subarray(file.length - size)}];

test('watching from the middle of a response works from places the file declares, and never from a lookalike', async () => {
  const units = frames(1400);
  const marker = Buffer.from('1f43b675', 'hex');
  marker.copy(units[300], 20);
  Buffer.concat([marker, Buffer.from([0x84, 0xe7, 0x82, 0, 1])]).copy(units[310], 40);
  for (const [name, kind, file, held] of [['mp4', 'mp4', mp4(units), following], ['mkv with cues in memory', 'mkv', mkv(units), tailOf], ['mkv with cues in front', 'mkv', mkv(units, {cues:'front'}), null]]) {
    const log = await capture(kind, file, {period:2, ...(held ? {held:() => held(file)} : {})});
    stream(log, file, Math.floor(file.length * 0.21));
    exact(log.units(), units, kind === 'mp4' ? FRAME : 0);
    assert.ok(log.units().length > (kind === 'mp4' ? 1000 : 850), name + ' ' + log.units().length);
    assert.ok(log.units()[0].time > 5);
    assert.equal(log.end, null);
  }
});

test('whole valid clusters inside video data give no frame, wherever watching starts', async () => {
  const inner = mkv(frames(700, 5), {video:200, cues:false}), marker = Buffer.from('1f43b675', 'hex');
  const planted = inner.subarray(inner.indexOf(marker)), units = frames(1400);
  const file = mkv(units, {picture:i => i % 8 === 3 ? planted : Buffer.alloc(3000, 0x1f)});
  const inside = file.indexOf(planted, Math.floor(file.length * 0.3));
  for (const from of [inside, inside - 700, inside + 1, inside + 50000]) {
    const blind = await capture('mkv', file, {period:2});
    stream(blind, file, from);
    assert.equal(blind.tap.stats().units, 0, 'nothing declares where a cluster starts');
    assert.equal(blind.tap.stats().unsynced, file.length - from);
    const log = await capture('mkv', file, {period:2, held:() => tailOf(file)});
    stream(log, file, from);
    assert.ok(log.units().length > 500);
    exact(log.units(), units);
  }
  // From the start every byte is followed, and the plants are passed over.
  const whole = await capture('mkv', file, {period:2});
  stream(whole, file, 0);
  assert.ok(whole.units().length > 1300);
  exact(whole.units(), units);
});

test('a capture that cannot find its way in ends after 8 MiB instead of waiting', async () => {
  const units = frames(700), size = 8 * 1024 * 1024;
  for (const [kind, file] of [['mp4', mp4(units, {video:600000})], ['mkv', mkv(units, {video:200000})]]) {
    const log = await capture(kind, file), from = Math.floor(file.length * 0.3);
    assert.ok(file.length - from > size + 3e5);
    stream(log, file, from, from + size, 65536);
    assert.equal(log.end, null);
    stream(log, file, from + size, from + size + 2e5, 65536);
    if (kind === 'mkv') { assert.equal(log.end, null, 'not while playback waits'); await settle(LOOK); }
    assert.equal(log.end, 'no-anchor');
    assert.equal(log.batches.length, 0);
  }
  // Reading the index again is not going astray, and cues that playback
  // fetches later still count.
  const file = mkv(units, {video:200000});
  let ready = false;
  const log = await capture('mkv', file, {held:() => ready ? tailOf(file) : []}), from = Math.floor(file.length * 0.3);
  stream(log, file, from, from + 3e6, 65536);
  ready = true;
  stream(log, file, from + 3e6, from + 3065536, 65536);
  await settle(LOOK);
  stream(log, file, from + 3065536, file.length, 65536);
  assert.ok(log.units().length > 100);
  exact(log.units(), units);
  assert.equal(log.end, null);
});

test('cues that contradict the clusters end the capture, and damaged cues are not used', async () => {
  const units = frames(1400);
  for (const options of [{cueShift:9}, {cueShift:70000}, {cueTime:40000}]) {
    const file = mkv(units, options), log = await capture('mkv', file, {held:() => tailOf(file)});
    stream(log, file, Math.floor(file.length * 0.21));
    assert.equal(log.end, 'layout', JSON.stringify(options));
    assert.equal(log.units().length, 0);
  }
  const early = mkv(units, {cueShift:-300}), unused = await capture('mkv', early, {held:() => tailOf(early)});
  stream(unused, early, Math.floor(early.length * 0.21));
  assert.equal(unused.units().length, 0, 'a cluster before the first one');
  // Also when the chain is followed from the first cluster.
  const off = mkv(units, {cueShift:5000}), followed = await capture('mkv', off, {held:() => tailOf(off)});
  stream(followed, off, 0);
  assert.equal(followed.end, 'layout');
  const file = mkv(units), cues = file.lastIndexOf(Buffer.from('1c53bb6b', 'hex')), r = random(3);
  for (let n = 0; n < 300; n++) {
    const bad = Buffer.from(file);
    bad[cues + Math.floor(r() * (file.length - cues))] = Math.floor(r() * 256);
    const log = await capture('mkv', bad, {held:() => tailOf(bad)});
    stream(log, bad, Math.floor(file.length * 0.5), file.length, 65536);
    exact(log.units(), units);
  }
  const cut = await capture('mkv', file, {held:() => [{start:file.length - 60000, bytes:file.subarray(file.length - 60000, file.length - 20)}]});
  stream(cut, file, Math.floor(file.length * 0.5));
  assert.equal(cut.units().length, 0, 'half an index');
});

test('MP4 frames are used only once the header of the media data around them went by', async () => {
  const units = frames(700);
  for (const options of [{}, {long:true}, {mdat:64}, {between:Buffer.concat([box('free', Buffer.alloc(5000)), box('wide'), box('uuid', Buffer.alloc(40))])}]) for (const step of [5, 1460, 1e7]) {
    const file = mp4(units, options), log = await capture('mp4', file);
    stream(log, file, 0, file.length, step);
    exact(log.units(), units, FRAME);
    assert.ok(log.units().length > 300, JSON.stringify(options) + step);
  }
  for (const [reason, options] of [['layout', {mdat:-400}], ['layout', {mdat:1e6}], ['layout', {mdatType:'free'}], ['layout', {mdatType:'moof'}], ['layout', {between:box('moof')}], ['layout', {between:box('mdat')}],
    ['layout', {between:Buffer.concat(Array(70).fill(box('free')))}], ['layout', {between:words(4, 0x66726565)}]]) {
    const file = mp4(units, options), log = await capture('mp4', file);
    stream(log, file, 0);
    assert.equal(log.end, reason, Object.keys(options)[0]);
    assert.equal(log.units().length, 0);
  }
  const file = mp4(units), unseen = await capture('mp4', file);
  stream(unseen, file, mp4Header(file).length + 20);
  assert.equal(unseen.tap.stats().units, 0, 'the header was not seen');
  // Seen later, from another response, it proves the rest.
  stream(unseen, file, 0, 60000);
  stream(unseen, file, Math.floor(file.length / 2));
  assert.ok(unseen.units().length > 100);
  exact(unseen.units(), units, FRAME);
});

test('a uuid box before the media data has to hold its 16-byte user type, cold and as it streams by', async () => {
  const {startupIndex} = require('../service/mp4-startup'), units = frames(94);
  const uuid = (size, wide) => {
    const header = wide ? Buffer.concat([words(1), Buffer.from('uuid'), words(0, size)]) : Buffer.concat([words(size), Buffer.from('uuid')]);
    return Buffer.concat([header, Buffer.alloc(size - header.length, 0x5a)]);
  };
  for (const [wide, size, valid] of [[false, 8, false], [false, 23, false], [false, 24, true], [false, 40, true], [true, 16, false], [true, 31, false], [true, 32, true], [true, 40, true]]) {
    const name = (wide ? 'extended ' : 'normal ') + size, file = mp4(units, {between:uuid(size, wide), video:3000}), end = mp4Header(file).length;
    const {mediaData} = startupIndex(new URL('http://127.0.0.1/uuid'), {total:file.length, etag:'"a"', response:{headers:{}}}, Buffer.from(file.subarray(0, 65536)));
    assert.deepEqual(mediaData, valid ? {start:end + size + 8, end:file.length - 64} : null, name);
    // As the relay would start it, and without anything known beforehand.
    for (const known of [mediaData, null]) for (const step of [1, 1460, 1e7]) {
      const log = await capture('mp4', file, {mediaData:known});
      stream(log, file, 0, file.length, step);
      log.tap.skip();
      assert.equal(log.end, valid ? null : 'layout', name);
      assert.equal(log.tap.stats().units, valid ? 94 : 0, name);
      exact(log.units(), units, FRAME);
    }
  }
});

test('a hole, a repeat or interleaved responses never join frames that are not consecutive', async () => {
  const units = frames(1400);
  for (const [kind, file] of [['mp4', mp4(units)], ['mkv', mkv(units)]]) {
    const log = await capture(kind, file, {window:3, period:3, ahead:10, held:() => tailOf(file)}), step = 9000;
    const hole = Math.floor(file.length * 0.3 / step) * step;
    for (let at = 0; at < file.length; at += step) {
      if (at === hole) continue;
      log.tap.observe(at, file.subarray(at, at + step));
      if (at === step * 20) log.tap.observe(step * 5, file.subarray(step * 5, step * 6));       // read again
      if (at === step * 30) log.tap.observe(file.length - 5000, file.subarray(file.length - 5000)); // index at the end
    }
    exact(log.units(), units, kind === 'mp4' ? FRAME : 0);
    for (const batch of log.batches) batch.units.forEach((unit, i) => { if (i) assert.ok(Math.abs(unit.time - batch.units[i - 1].time - FRAME) < 0.0015); });
    assert.ok(log.batches.filter(batch => batch.last).length >= 5, kind + ' goes on after the hole');
  }
});

test('laced frames, discarded samples and unknown cluster sizes end the evidence instead of guessing', async () => {
  const units = frames(700);
  const laced = await capture('mkv', mkv(units, {lacing:true})), file = mkv(units, {lacing:true});
  laced.tap.observe(0, file);
  assert.equal(laced.batches.length, 0);
  assert.equal(laced.tap.stats().laced, 700);
  const padded = mkv(units, {groups:true, padding:60}), log = await capture('mkv', padded);
  log.tap.observe(0, padded);
  assert.deepEqual(log.drops, ['gap']);
  exact(log.units(), units);
  // What follows a frame decides whether all of it plays, also for the last
  // frame of a window, and before it is handed over.
  for (const paddingFirst of [false, true]) for (const step of [1, 1460, 1e7]) {
    const file = mkv(units, {groups:true, padding:93, paddingFirst}), last = await capture('mkv', file);
    stream(last, file, 0, step === 1 ? 700000 : file.length, step);
    assert.equal(last.drops[0], 'gap');
    assert.ok(!last.batches.some(batch => batch.window === 1 && batch.last));
    assert.ok(!last.units().some(unit => unit.data.equals(units[93])));
    exact(last.units(), units);
    if (step > 1) assert.ok(last.batches.some(batch => batch.last), 'later windows are whole');
  }
  const open = Buffer.concat([mkv(units)]);
  const second = open.indexOf(Buffer.from('1f43b675', 'hex'), open.indexOf(Buffer.from('1f43b675', 'hex')) + 4);
  Buffer.from('1fffffff', 'hex').copy(open, second + 4);
  const stopped = await capture('mkv', open);
  stopped.tap.observe(0, open);
  assert.equal(stopped.end, 'unknown-size');
});

test('memory and work are bounded: unread batches, a slow device and stop() all drop the evidence', async () => {
  const units = frames(9000).map(unit => Buffer.concat([unit, Buffer.alloc(1400)])), file = mp4(units, {video:10});
  const log = await capture('mp4', file, {hold:true, window:150, period:151});
  log.tap.observe(0, file);
  assert.ok(log.drops.length && log.drops.every(reason => reason === 'backpressure'));
  assert.ok(log.tap.stats().maxHeld <= 1024 * 1024);
  log.batches.forEach(batch => { batch.release(); batch.release(); });
  assert.equal(log.tap.stats().held, 0);

  let now = 0, ticks = 0;
  const slow = await capture('mp4', file, {now:() => { ticks++; return now += 30; }});
  for (let at = 0; at < file.length; at += 200000) slow.tap.observe(at, file.subarray(at, at + 200000));
  assert.ok(slow.drops.includes('load') || !slow.batches.length);
  now += 1e5; slow.tap.observe(0, file); now += 1e5; slow.tap.observe(0, file);
  assert.equal(slow.end, 'load', 'repeated overload ends it');
  ticks = 0; slow.tap.observe(0, file);
  assert.equal(ticks, 0, 'and nothing runs afterwards');

  const quiet = await capture('mp4', file);
  quiet.tap.stop(); quiet.tap.stop();
  quiet.tap.observe(0, file);
  assert.equal(quiet.end, 'stopped');
  assert.equal(quiet.batches.length, 0);
});

test('one call never does more than its share, also over a prepared range of 4 MiB', async () => {
  const span = 4 * 1024 * 1024, units = frames(20000).map((unit, i) => Buffer.from([i & 255, i >> 8 & 255, 5]));
  for (const [kind, file] of [['mp4', mp4(units, {video:4000, perChunk:200})], ['mkv', mkv(units, {video:20})]]) {
    const log = await capture(kind, file, {window:400, period:401, held:() => tailOf(file)});
    log.tap.observe(0, file.subarray(0, span));
    const first = log.tap.stats();
    assert.equal(first.maxSteps, 8192, 'stopped by count, before any clock');
    assert.equal(first.limited, 1);
    assert.deepEqual(log.drops, ['load'], 'the window it was filling is given up');
    assert.ok(!log.batches.some(batch => batch.last));
    exact(log.units(), units, kind === 'mp4' ? FRAME : 0);
    assert.ok(log.units().length <= 8192);
    assert.equal(first.held, 0);
  }
  // The clock stops it too, within 64 steps, and usual spans fit.
  for (const [kind, file] of [['mp4', mp4(frames(1500), {video:20000})], ['mkv', mkv(frames(1500), {video:8000})]]) {
    let now = 0, calls = 0;
    const slow = await capture(kind, file, {now:() => (calls++, now += 9)});
    slow.tap.observe(0, file);
    assert.ok(slow.tap.stats().maxSteps <= 128, String(slow.tap.stats().maxSteps));
    assert.ok(calls < 12);
    assert.ok(!slow.batches.some(batch => batch.last));
    const usual = await capture(kind, file);
    usual.tap.observe(0, file.subarray(0, span));
    assert.equal(usual.tap.stats().limited, 0);
    assert.ok(usual.batches.filter(batch => batch.last).length >= 3);
  }
  // Matroska goes on at the next declared cluster, MP4 at the next bytes.
  for (const [kind, file] of [['mp4', mp4(frames(3000))], ['mkv', mkv(frames(3000))]]) {
    let now = 0, slow = true;
    const log = await capture(kind, file, {now:() => slow ? now += 9 : now, held:() => tailOf(file)}), half = Math.floor(file.length / 2);
    await settle(LOOK); // a slow clock also cuts the reading of the Cues short
    log.tap.observe(0, file.subarray(0, half));
    slow = false; now += 20000;
    stream(log, file, half);
    assert.equal(log.end, null);
    assert.ok(log.batches.some(batch => batch.last));
  }
});

test('a call that ran over between two looks at the clock counts as limited and gives up its window', async () => {
  const units = frames(3000);
  for (const [kind, file] of [['mp4', mp4(units)], ['mkv', mkv(units)]]) for (const [took, over] of [[8, 0], [9, 1], [24, 1]]) {
    let now = 0, cost = 0;
    const log = await capture(kind, file, {now:() => { const at = now; now += cost; return at; }}), slow = 70 * TRAFFIC;
    stream(log, file, 0, slow);
    assert.deepEqual(log.drops, []);
    const steps = log.tap.stats().maxSteps;
    assert.ok(steps < 64, 'too few to look at the clock on the way');
    cost = took; stream(log, file, slow, slow + 3); cost = 0; // three bytes, no batch
    let stats = log.tap.stats();
    assert.deepEqual([stats.maxMs, stats.limited, log.drops], [took, over, over ? ['load'] : []], kind + ' ' + took);
    const before = log.batches.length;
    stream(log, file, slow + 3);
    stats = log.tap.stats();
    assert.equal(stats.limited, over);
    assert.equal(log.end, null, 'its place in the file is not lost, also without Cues in memory');
    assert.ok(log.batches.slice(before).some(batch => batch.last));
    exact(log.units(), units, kind === 'mp4' ? FRAME : 0);
  }
  // Whatever costs the time: here the receiver of a batch.
  let now = 0;
  const file = mp4(units), log = await capture('mp4', file, {now:() => now, onBatch(batch) { batch.release(); now += 26; }});
  for (let at = 0; at < file.length; at += TRAFFIC, now += 20) log.tap.observe(at, file.subarray(at, at + TRAFFIC));
  const stats = log.tap.stats();
  assert.equal(stats.limited, 3);
  assert.deepEqual(log.drops, ['load', 'load', 'load']);
  assert.equal(log.end, 'load');
});

// ---- Cues that turn up under way

const CUES = Buffer.from('1c53bb6b', 'hex');
// The file with other Cues, as large as asked, and the pieces a relay holds.
function recued(file, points) {
  const at = file.lastIndexOf(CUES), size = Buffer.alloc(8);
  size.writeUInt32BE(points.length, 4); size[0] = 1;
  const out = Buffer.concat([file.subarray(0, at), CUES, size, points]);
  out.writeUInt32BE(out.length - file.indexOf(Buffer.from('18538067', 'hex')) - 12, file.indexOf(Buffer.from('18538067', 'hex')) + 8);
  return {file:out, held:() => [{start:0, bytes:out.subarray(0, 65536)}, {start:at, bytes:out.subarray(at)}]};
}
const master = (id, body) => { const size = Buffer.alloc(8); size.writeUInt32BE(body.length, 4); size[0] = 1; return Buffer.concat([Buffer.from(id, 'hex'), size, body]); };

test('Cues found under way are read apart from playback: once however many reads ask, in slices, and not after the end', async () => {
  const units = frames(3000), file = mkv(units, {perCluster:1, video:3000}), half = Math.floor(file.length / 2), held = tailOf(file, file.length - file.lastIndexOf(CUES));
  let ready = false, calls = 0, inside = false, ticks = 0;
  const options = {period:2, now:() => { ticks++; return 0; }, held() { assert.equal(inside, false, 'looked at while playback waits'); calls++; return ready ? held : []; }};
  const log = await capture('mkv', file, options);
  const pass = (from, to) => { inside = true; stream(log, file, from, to); inside = false; };
  assert.equal(calls, 1, 'before it began');
  pass(half, half + 300000);
  assert.equal(calls, 1);
  await settle(LOOK);
  assert.equal(calls, 2, 'one look for 200 reads');
  ready = true;
  pass(half + 300000, half + 600000);
  ticks = 0;
  await settle(LOOK);
  // 3,000 cues of seven elements each take several slices of 2,048.
  assert.ok(ticks >= 2 + 31 && ticks < 40, 'one slice so far: ' + ticks);
  pass(half + 600000, half + 900000);
  assert.equal(log.tap.stats().units, 0, 'half an index names nothing');
  await settle(2600);
  assert.equal(calls, 3, 'found once');
  pass(half + 900000, file.length);
  assert.ok(log.units().length > 700, String(log.units().length));
  exact(log.units(), units);
  assert.equal(log.end, null);

  // Stopped with a look pending, and between two slices.
  for (const wait of [0, LOOK]) {
    const seen = calls, other = await capture('mkv', file, {...options, held() { calls++; return wait && calls > seen + 1 ? held : []; }});
    stream(other, file, half, half + 3000);
    if (wait) await settle(wait);
    other.tap.stop();
    const at = calls;
    ticks = 0;
    await settle(LOOK);
    assert.deepEqual([calls, ticks], [at, 0], 'nothing runs afterwards');
  }
  // On a slow TV, 1 ms for 64 elements, reading them stays within the budget.
  let now = 0;
  const from = Date.now(), slow = await capture('mkv', file, {held:() => held, now:() => { now = Math.max(now + 1, Date.now() - from); return now; }});
  await settle(3000);
  const stats = slow.tap.stats();
  assert.deepEqual([slow.end, stats.limited], [null, 0]);
  // Resting would have stopped it soon after 25 ms.
  assert.ok(stats.maxMs <= 5 && stats.cpuMs > 40, JSON.stringify(stats));
  slow.tap.stop();
  // What goes wrong there ends the capture and reaches nobody.
  let broken = false;
  const failing = await capture('mkv', file, {held() { if (broken) throw new Error('held'); return []; }});
  broken = true;
  stream(failing, file, half, half + 3000);
  assert.equal(failing.end, null);
  await settle(LOOK);
  assert.equal(failing.end, 'error');
});

test('damaged Cues are given up after little work and never read in one go', async () => {
  const units = frames(700), plain = mkv(units, {video:200000}), nothing = Buffer.from([0xec, 0x80]);
  const many = Buffer.alloc(600000, nothing), position = Buffer.from([0xf1, 0x81, 1]);
  const cases = {'one cue with 300,000 fields':[master('bb', many), 300], 'one place with 300,000 fields':[master('bb', Buffer.concat([Buffer.from([0xb3, 0x81, 1]), master('b7', many)])), 300],
    '700,000 elements':[Buffer.alloc(1400000, nothing), 400001], 'a place named twice':[master('bb', Buffer.concat([Buffer.from([0xb3, 0x81, 1]), master('b7', Buffer.concat([position, position]))])), 6],
    'an element past its end':[Buffer.from([0xbb, 0x84, 0xb3, 0x85, 1, 1]), 3], 'no time':[master('bb', master('b7', position)), 5]};
  for (const [name, [points, most]] of Object.entries(cases)) {
    const {file, held} = recued(plain, points), {track} = await readAudioTrack('mkv', file.subarray(0, 65536), file.length);
    const start = track.clusterIn(0, file.length).offset, step = track.readCues(held());
    let steps = 1;
    while (!step()) steps++;
    assert.ok(steps <= most, name + ' ' + steps);
    assert.equal(track.wantsCues(), false);
    assert.equal(track.clusterIn(start + 1, file.length), null, 'none of it is used');
    assert.equal(track.readCues(held()), null, 'and not tried again');
  }
  // Out of file order: a little is put right, a lot is refused.
  for (const [back, sound] of [[60, true], [70, false]]) {
    const cue = place => Buffer.concat([Buffer.from([0xbb, 0x8b, 0xb3, 0x81, 1, 0xb7, 0x86, 0xf1, 0x84]), words(500000 + place)]);
    const cues = Array.from({length:100}, (_, i) => cue(i * 10)).concat(cue((99 - back) * 10 + 5));
    const {file, held} = recued(plain, Buffer.concat(cues)), {track} = await readAudioTrack('mkv', file.subarray(0, 65536), file.length), step = track.readCues(held());
    while (!step());
    const first = track.clusterIn(0, file.length).offset;
    assert.equal(!!track.clusterIn(first + 1, file.length), sound, String(back));
  }
  // A capture that meets one meanwhile goes on without it.
  const {file, held} = recued(plain, cases['700,000 elements'][0]);
  let ready = false;
  const log = await capture('mkv', file, {held:() => ready ? held() : []});
  ready = true;
  stream(log, file, 5e6, 6e6);
  await settle(LOOK);
  stream(log, file, 6e6, 7e6);
  assert.equal(log.end, null);
  assert.equal(log.tap.stats().units, 0);
  log.tap.stop();
});

test('receivers that throw end the capture once, release what they were handed and reach nobody', async () => {
  const units = frames(700), thrown = () => { throw new Error('receiver'); };
  for (const [kind, file] of [['mp4', mp4(units)], ['mkv', mkv(units)]]) {
    for (const options of [{onBatch:thrown}, {onBatch:thrown, onEnd:thrown}, {onBatch:thrown, onEnd:thrown, onDrop:thrown, detach:thrown}, {onStart:thrown, onEnd:thrown}]) {
      let ends = 0;
      const log = await capture(kind, file, {...options, detach() { ends++; if (options.detach) options.detach(); }});
      stream(log, file, 0);
      stream(log, file, 0);
      assert.equal(ends, 1);
      const stats = log.tap.stats();
      assert.equal(stats.active, false);
      assert.equal(stats.held, 0);
      log.tap.stop(); log.tap.skip();
      assert.equal(ends, 1);
    }
    const drops = await capture(kind, file, {onDrop:thrown});
    stream(drops, file, 0, 150000);
    drops.tap.skip();
    assert.equal(drops.end, 'error');
    // A receiver may also stop it from inside, at any call.
    let tap = null, batches = 0;
    const inner = await capture(kind, file, {onBatch(batch) { batches++; batch.release(); tap.stop(); }});
    tap = inner.tap;
    stream(inner, file, 0);
    assert.equal(batches, 1);
    assert.equal(inner.end, 'stopped');
  }
});

// ---- through the real relay

async function served(t, file, type, probe = {}, open = openRelay) {
  const origin = http.createServer((req, res) => {
    if (req.url === '/movie') { origin.logical++; res.writeHead(302, {Location:'/signed'}).end(); return; }
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range), end = b ? +b : file.length - 1;
    origin.ranges.push([+a, end]);
    res.writeHead(206, {'Content-Range':`bytes ${a}-${end}/${file.length}`, 'Content-Length':end - a + 1});
    // Uneven pieces, as a network delivers them.
    let at = +a;
    (function send() {
      while (at <= end) { const next = Math.min(end + 1, at + 1 + (at * 7919) % 48000); const more = res.write(file.subarray(at, next)); at = next; if (!more) { res.once('drain', send); return; } }
      res.end();
    }());
  });
  origin.logical = 0; origin.ranges = [];
  await new Promise(resolve => origin.listen(0, '127.0.0.1', resolve));
  t.after(() => origin.close());
  const relay = await open('http://127.0.0.1:' + origin.address().port + '/movie', type, null, 'Velvo', {fastStart:true, ...probe});
  t.after(relay.close);
  return {origin, relay};
}
async function read(relay, range, headers = {}) {
  const response = await fetch(relay.url, {headers:{Range:'bytes=' + range, ...headers}});
  return Buffer.from(await response.arrayBuffer());
}

for (const [kind, type] of [['mp4', 'video/mp4'], ['mkv', 'video/x-matroska']]) {
  test(kind + ' frames come from ordinary relay traffic without an extra request or a changed byte', async t => {
    const units = frames(1500), file = kind === 'mp4' ? mp4(units) : mkv(units);
    const plain = await served(t, file, type), watched = await served(t, file, type);
    const log = {units:[], end:null, config:null};
    const half = Math.floor(file.length / 2);
    const reads = async relay => [await read(relay, '0-65535'), await read(relay, `65536-${half}`), await read(relay, `${half + 1}-`)];
    // Reading the index first lets both relays hold the same bytes.
    const first = await reads(plain.relay);
    const index = kind === 'mp4' ? headerOf('mp4', file).length : 0;
    const before = index ? await read(watched.relay, `0-${index - 1}`) : null;
    if (index) await read(plain.relay, `0-${index - 1}`);
    const tap = watched.relay.watch(source => createCapture({...source, window:2, period:4, onStart(config) { log.config = config; },
      onBatch(batch) { log.units.push(...batch.units); batch.release(); }, onEnd(reason) { log.end = reason; }}));
    assert.equal(watched.relay.watch(() => assert.fail('one at a time')), null);
    await settle();
    assert.ok(log.config.description.equals(LC));
    const second = await reads(watched.relay);
    assert.deepEqual(second.map(part => part.length), first.map(part => part.length));
    assert.ok(Buffer.concat(second).equals(file) && Buffer.concat(first).equals(file));
    exact(log.units, units, kind === 'mp4' ? FRAME : 0);
    assert.ok(log.units.length >= 600, String(log.units.length));
    const total = origin => origin.ranges.reduce((sum, [a, b]) => sum + b - a + 1, 0);
    assert.ok(watched.origin.ranges.length <= plain.origin.ranges.length + (before ? 1 : 0));
    assert.ok(total(watched.origin) <= total(plain.origin) + index);

    // Reads by the app itself carry an Origin and are not playback.
    const chunks = tap.stats().chunks;
    await read(watched.relay, '0-', {Origin:'null'});
    assert.equal(tap.stats().chunks, chunks);
    watched.relay.close();
    assert.equal(log.end, 'stopped');
    assert.equal(watched.relay.watch(() => assert.fail('closed')), null);
    for (const [name, value] of Object.entries(tap.stats())) assert.ok(['number', 'boolean'].includes(typeof value) || name === 'dropped', name);
  });
}

// The same reads on a relay without a watcher and on one with install(relay).
async function compared(t, file, type, probe, install) {
  const out = [];
  for (const watched of [false, true]) {
    const {origin, relay} = await served(t, file, type, probe);
    const index = type === 'video/mp4' ? mp4Header(file).length : 0, half = Math.floor(file.length / 2);
    const parts = [await read(relay, `0-${Math.max(index, 65536) - 1}`)];
    if (watched) await install(relay);
    parts.push(await read(relay, `${Math.max(index, 65536)}-${half}`), await read(relay, `${half + 1}-`), await read(relay, '0-'));
    out.push({ranges:origin.ranges, logical:origin.logical, data:Buffer.concat(parts.slice(0, 3)), again:parts[3], relay});
  }
  const [plain, watched] = out;
  assert.deepEqual(watched.ranges, plain.ranges, 'the same origin requests');
  assert.equal(watched.logical, plain.logical);
  for (const run of out) assert.ok(run.data.equals(file) && run.again.equals(file), 'every byte once and in order');
  return watched.relay;
}

for (const [kind, type] of [['mp4', 'video/mp4'], ['mkv', 'video/x-matroska']]) {
  test(kind + ': a watcher that fails in any way changes neither delivery nor origin traffic, and is gone', async t => {
    const units = frames(1500), file = kind === 'mp4' ? mp4(units) : mkv(units), thrown = () => { throw new Error('watcher'); };
    let calls = 0, stops = 0;
    const at = n => ({observe() { if (++calls === n) thrown(); }, stop() { stops++; thrown(); }});
    for (const n of [1, 2, 3, 40]) {
      calls = stops = 0;
      const relay = await compared(t, file, type, {}, relay => relay.watch(() => at(n)));
      assert.equal(calls, n, 'it is never called again');
      assert.equal(stops, 1);
      assert.ok(relay.watch(() => at(0)), 'another can follow');
      relay.close();
      assert.equal(stops, 2);
      await assert.rejects(read(relay, '0-10'), 'a throwing stop does not keep the relay open');
    }
    // The real capture with receivers that all throw.
    let tap = null;
    await compared(t, file, type, {}, async relay => {
      tap = relay.watch(source => createCapture({...source, window:2, period:4, onBatch:thrown, onDrop:thrown, onEnd:thrown}));
      await settle();
      assert.equal(tap.stats().active, true);
    });
    assert.equal(tap.stats().active, false);
    assert.equal(tap.stats().held, 0);
    for (const create of [thrown, () => null, () => ({}), () => ({observe:thrown})]) await compared(t, file, type, {}, relay => { relay.watch(create); });
  });
}

test('every way a capture ends lets the next one in, and an old one cannot remove a newer one', async t => {
  const units = frames(1500), file = mkv(units), {relay} = await served(t, file, 'video/x-matroska');
  const capture_ = options => relay.watch(source => createCapture({...source, window:2, period:4, onBatch(batch) { batch.release(); }, ...options}));
  const ends = [], onEnd = reason => ends.push(reason);
  const first = capture_({onEnd});
  assert.equal(capture_({}), null, 'one at a time');
  first.stop();                                       // canceled before it started
  const second = capture_({onEnd});
  assert.ok(second);
  first.stop();
  await settle();
  assert.equal(second.stats().active, true, 'the old one is not the new one');
  second.stop();                                      // canceled while running
  const refused = capture_({onEnd, header:null});     // refused
  await settle();
  assert.equal(refused.stats().active, false);
  const failing = capture_({onEnd, onStart() { throw new Error('receiver'); }});
  await settle();
  assert.equal(failing.stats().active, false);
  let next = null;                                    // replaced from its own end
  const chained = capture_({onEnd() { next = capture_({onEnd}); }});
  await settle();
  chained.stop();
  assert.ok(next);
  assert.equal(relay.watch(source => { source.detach(); return {observe() {}, stop() { ends.push('unused'); }}; }), null, 'busy');
  next.stop();
  assert.equal(relay.watch(source => { source.detach(); return {observe() {}, stop() { ends.push('unused'); }}; }), null, 'over before it began');
  const last = capture_({onEnd});
  await settle();
  const body = await read(relay, '0-');
  assert.ok(body.equals(file));
  assert.ok(last.stats().units > 600);
  relay.close();
  assert.deepEqual(ends, ['stopped', 'stopped', 'no-index', 'error', 'stopped', 'unused', 'stopped']);
});

test('a watcher that fails while it is looked at leaves its place free, also when it cannot be stopped', async t => {
  const units = frames(1500), file = mp4(units), thrown = () => { throw new Error('watcher'); };
  await compared(t, file, 'video/mp4', {}, relay => {
    for (const stop of [() => {}, thrown]) {
      let stops = 0;
      const own = extra => Object.defineProperties({stop() { stops++; stop(); }}, extra);
      assert.equal(relay.watch(() => own({observe:{get:thrown}})), null);
      assert.equal(relay.watch(() => own({observe:{value:1}})), null);
      assert.equal(relay.watch(source => own({observe:{get() { source.detach(); return () => {}; }}})), null, 'over while it was looked at');
      assert.equal(stops, 3, 'each was told to stop once');
      assert.equal(relay.watch(() => Object.defineProperties({}, {observe:{get:thrown}, stop:{get:thrown}})), null);
    }
    const next = relay.watch(source => createCapture(source));
    assert.ok(next, 'another can follow');
    next.stop();
  });
});

test('a prepared range of 4 MiB is delivered whole and watched within its limits', async t => {
  const units = frames(3000), file = mp4(units, {video:100000}), {relay} = await served(t, file, 'video/mp4', {warmSeconds:0});
  const index = mp4Header(file).length, span = 4 * 1024 * 1024, got = [];
  await read(relay, `0-${index - 1}`);
  await new Promise(resolve => setTimeout(resolve, 300)); // the range fills
  const tap = relay.watch(source => createCapture({...source, window:2, period:4, onBatch(batch) { got.push(...batch.units); batch.release(); }}));
  await settle();
  const body = await read(relay, `${index}-${index + span - 1}`), stats = tap.stats();
  assert.ok(body.equals(file.subarray(index, index + span)));
  assert.ok(stats.chunks <= 3 && stats.bytes === span, 'in one piece, or nearly');
  assert.ok(stats.maxSteps > 500 && stats.maxSteps <= 8192);
  assert.ok(got.length > 300 && stats.limited === 0);
  exact(got, units, FRAME);
});

test('late watching: MKV needs cues the relay already fetched, MP4 the bytes that followed its index', async t => {
  const units = frames(3000);
  for (const [name, type, file, probe, works] of [['mkv opened at a saved place', 'video/x-matroska', mkv(units), {warmSeconds:35}, true], ['mkv from the start', 'video/x-matroska', mkv(units), {}, false],
    ['mkv with cues in front', 'video/x-matroska', mkv(units, {cues:'front'}), {}, true], ['mp4', 'video/mp4', mp4(units), {}, true], ['mp4 at a saved place', 'video/mp4', mp4(units), {warmSeconds:35}, true]]) {
    const {origin, relay} = await served(t, file, type, probe), got = [];
    if (type === 'video/mp4') await read(relay, `0-${mp4Header(file).length - 1}`);
    await new Promise(resolve => setTimeout(resolve, 200));
    const middle = Math.floor(file.length * 0.6);
    await read(relay, `65536-${middle - 1}`);
    const reads = origin.ranges.length, tap = relay.watch(source => createCapture({...source, window:2, period:4, onBatch(batch) { got.push(...batch.units); batch.release(); }}));
    await settle();
    assert.equal(origin.ranges.length, reads, 'nothing is requested for it');
    await read(relay, `${middle}-`);
    assert.equal(got.length > 200, works, name + ' ' + got.length);
    if (!works) assert.equal(tap.stats().units, 0);
    exact(got, units, type === 'video/mp4' ? FRAME : 0);
  }
});

// Every value reachable from a startup index or cache entry. Bytes may be
// those of the index alone, in memory of their own.
function keeps(value, file, end, marker, name) {
  const seen = new Set();
  (function walk(item, key) {
    if (!item || typeof item !== 'object' || seen.has(item)) return;
    seen.add(item);
    if (ArrayBuffer.isView(item)) {
      assert.equal(key, 'bytes', name);
      assert.equal(item.length, end, name);
      assert.equal(item.buffer.byteLength, end, name + ': shares no memory');
      assert.equal(item.indexOf(marker), -1, name);
      return;
    }
    for (const [inner, child] of Object.entries(item)) { assert.ok(typeof child !== 'string' || !child.includes(marker.toString('latin1'))); walk(child, inner); }
  }(value, ''));
}

test('of what follows an MP4 index two checked numbers are kept and none of its bytes, cold and from the cache', () => {
  // The module itself, with a look at its cache.
  const own = {exports:{}}, source = fs.readFileSync('service/mp4-startup.js', 'utf8') + '\nmodule.exports.cache = () => cached;';
  new Function('require', 'module', source)(name => require(name), own);
  const {startupIndex, cache} = own.exports;
  const index = file => startupIndex(new URL('http://127.0.0.1/same'), {total:file.length, etag:'"a"', response:{headers:{}}}, Buffer.from(file.subarray(0, 65536)));
  const units = frames(9000), few = units.slice(0, 300), marker = Buffer.from('not to be kept 12345'), filled = (type, size) => { const body = Buffer.alloc(size, 0x5a); marker.copy(body); return box(type, body); };
  const odd = (type, size) => Buffer.concat([words(size), Buffer.from(type)]);
  const good = {plain:[{}, 16], extended:[{long:true}, 24], 'free with content':[{between:filled('free', 20)}, 36], 'uuid with content':[{between:filled('uuid', 24)}, 40], 'skip and wide':[{between:Buffer.concat([filled('skip', 20), box('wide')])}, 44],
    'extended free':[{between:Buffer.concat([words(1), Buffer.from('free'), words(0, 36), marker])}, 44], 'just within':[{between:filled('free', 48)}, 64], 'extended, just within':[{between:filled('free', 40), long:true}, 64]};
  // 56 bytes of free and an extended header are 72 bytes.
  const bad = {'over the cap':{between:filled('free', 48), long:true}, 'over by one':{between:filled('free', 49)}, far:{between:filled('free', 5000)}, 'unknown type':{between:filled('abcd', 20)}, fragment:{between:filled('moof', 20)},
    'free without end':{between:Buffer.concat([odd('free', 0), marker])}, 'free past the file':{between:Buffer.concat([odd('free', 0x7fffffff), marker])}, 'free too small':{between:Buffer.concat([odd('free', 7), marker])}, 'media past the file':{mdat:1e6}};
  for (const [name, [options, length]] of [...Object.entries(good), ...Object.entries(bad).map(([name, options]) => [name, [options, 0]])]) {
    const small = mp4(few, options), start = mp4Header(small).length, body = start + length;
    const place = (file, end) => length ? {start:end + length, end:file.length - 64} : null;
    const cold = index(small);
    assert.deepEqual(cold.mediaData, place(small, start), name);
    if (length) assert.equal(small.toString('latin1', options.long ? body - 12 : body - 4, options.long ? body - 8 : body), 'mdat');
    keeps(cold, small, start, marker, name);
    // Completed later, by playback, and found again by the next relay.
    const file = mp4(units.concat(units), {...options, video:100}), end = mp4Header(file).length, first = index(file);
    assert.ok(end > 65536);
    assert.equal(first.mediaData, null);
    first.append(65536, Buffer.from(file.subarray(65536, end + 6000)));
    assert.deepEqual(first.mediaData, place(file, end), name);
    keeps(first, file, end, marker, name);
    assert.equal(cache().next, end);
    keeps(cache(), file, end, marker, name + ', cached');
    const second = index(file);
    assert.equal(second.hit, true);
    assert.deepEqual(second.mediaData, first.mediaData);
    keeps(second, file, end, marker, name + ', reused');
    // Cut off anywhere before the end of the header: nothing at all.
    for (let cut = 0; cut <= Math.max(length, 72); cut++) {
      index(small); // another title takes the place of the cached one
      const part = index(file);
      part.append(65536, file.subarray(65536, end + cut));
      assert.deepEqual(part.mediaData, length && cut >= length ? place(file, end) : null, name + ' ' + cut);
      if (cut % 9 === 0) keeps(cache(), file, end, marker, name + ' ' + cut);
      cache().expires = 0;
    }
  }
  // Media data that runs to the end of the file, as its size says.
  const open = Buffer.from(mp4(few)), at = mp4Header(open).length;
  open.writeUInt32BE(0, at + 8);
  assert.deepEqual(index(open).mediaData, {start:at + 16, end:open.length});
});

test('an MP4 joined late on a second relay with a remembered index still gives exact frames', async t => {
  const units = frames(18000), marker = Buffer.from('not to be kept 12345');
  for (const options of [{}, {between:box('free', marker)}, {long:true}, {mdat:-400}]) {
    const file = mp4(units, {...options, video:3000}), end = mp4Header(file).length, middle = Math.floor(file.length * 0.6);
    // Modules of its own: a remembered index gives way only to a larger one.
    for (const name of ['vod-relay', 'mp4-startup']) delete require.cache[require.resolve('../service/' + name)];
    const {openRelay:open} = require('../service/vod-relay'), origin = await served(t, file, 'video/mp4', {}, open);
    await read(origin.relay, `0-${middle}`);
    origin.relay.close();
    // The same address, so that the index is found again.
    const address = 'http://127.0.0.1:' + origin.origin.address().port + '/movie', relay = await open(address, 'video/mp4', null, 'Velvo', {fastStart:true}), got = [];
    t.after(relay.close);
    assert.equal(relay.cacheHit, true);
    let place = null, over = null;
    relay.watch(source => { place = source.mediaData; assert.ok(source.held().every(piece => piece.bytes.indexOf(marker) < 0));
      return createCapture({...source, window:2, period:4, onBatch(batch) { got.push(...batch.units); batch.release(); }, onEnd(reason) { over = reason; }}); });
    await settle();
    assert.deepEqual(Object.keys(place), ['start', 'end']);
    await read(relay, `${middle}-`);
    if (options.mdat) { assert.equal(over, 'layout', 'frames outside the media data'); assert.equal(got.length, 0); continue; }
    assert.ok(end > 65536 && got.length > 500, String(got.length));
    exact(got, units, FRAME);
  }
});

test('the first check on the TV needs the service alone and yields numbers and flags only', async t => {
  // What docs/speech-sync.md asks for: count and release, decode nothing.
  const units = frames(3000);
  for (const [type, file, probe] of [['video/mp4', mp4(units), {}], ['video/x-matroska', mkv(units), {warmSeconds:35}], ['video/x-matroska', mkv(units), {}]]) {
    const {origin, relay} = await served(t, file, type, probe), middle = Math.floor(file.length * 0.4);
    await read(relay, `0-${middle - 1}`);
    await settle(200);
    const reads = origin.ranges.length, count = {accepted:0, frames:0, bytes:0, windows:0, jumps:0};
    let last = null, end = null, tap = null;
    tap = relay.watch(source => createCapture({...source, window:2, period:4, onStart() { count.accepted = 1; },
      onBatch(batch) {
        for (const unit of batch.units) { count.frames++; count.bytes += unit.data.length; if (last && last.window === batch.window && Math.abs(unit.time - last.time - FRAME) > 0.0015) count.jumps++; last = {window:batch.window, time:unit.time}; }
        batch.release();
        if (batch.last && ++count.windows === 2) setImmediate(() => tap.stop());
      }, onEnd(reason) { end = reason; }}));
    await settle();
    const body = await read(relay, `${middle}-`);
    await settle(LOOK);
    const {dropped, active, ...stats} = tap.stats(), works = type === 'video/mp4' || !!probe.warmSeconds;
    assert.ok(body.equals(file.subarray(middle)));
    assert.equal(origin.ranges.length, reads + (origin.ranges.length > reads ? 1 : 0));
    assert.equal(count.accepted, 1);
    assert.equal(count.windows >= 2, works);
    assert.equal(count.jumps, 0);
    if (works) { assert.equal(end, 'stopped'); assert.ok(count.frames <= stats.units && stats.units - count.frames < 15 && count.bytes <= stats.unitBytes); assert.equal(active, false); }
    else assert.equal(count.frames, 0);
    assert.ok([...Object.values(count), ...Object.values(stats), ...Object.values(dropped)].every(Number.isFinite));
  }
});

test('an MP4 without its whole index is refused, and the service offers no way to start listening', async t => {
  const units = frames(9000), file = mp4(units, {video:100}); // an index beyond the first 64 KiB is not
  const {relay} = await served(t, file, 'video/mp4');         // in memory until playback has read it
  let end = null;
  const held = relay.indexInitialBytes < relay.indexTotalBytes;
  relay.watch(source => { assert.equal(source.header === null, held); return createCapture({...source, onEnd(reason) { end = reason; }}); });
  await settle();
  if (held) assert.equal(end, 'no-index');
  const service = fs.readFileSync('service/index.js', 'utf8');
  assert.doesNotMatch(service, /watch|capture|speech/i);
  // What the service can keep is video, for docs/relay-frame.md.
  assert.doesNotMatch(fs.readFileSync('service/frame-session.js', 'utf8') + fs.readFileSync('service/frame-capture.js', 'utf8'), /speech-capture|readAudioTrack/);
  const parts = ['app/js/vod-relay.js', 'app/js/player.js', 'app/index.html'].map(name => fs.readFileSync(name, 'utf8')).join('');
  assert.doesNotMatch(parts, /speech/i);
});
