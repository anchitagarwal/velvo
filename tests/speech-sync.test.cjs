// Speech sync in virtual time: synthetic files go through the real capture,
// analyser, estimator and fallback. Only the decoder, the video element and
// the player's state are fake. Nothing reaches a network or a disk.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createCapture} = require('../service/speech-capture');
const F = require('./speech-fixture.cjs');
const {RIGHT, NONE, DURATION} = require('../tools/perf/speech-sync.cjs');

const LONG = 1200; // seconds of synthetic film, with dialogue throughout
const tick = () => new Promise(resolve => setImmediate(resolve));
const plain = value => JSON.parse(JSON.stringify(value));

// ---- the estimator

for (const [name, build] of RIGHT) test('one right shift: ' + name + ' is found within 0.2 s or not at all', () => {
  const A = F.app();
  let offers = 0;
  for (let seed = 1; seed <= 25; seed++) {
    const {cues, windows, shift} = build(seed), result = A.speechSync.estimate(cues, windows, DURATION);
    if (result.reason) { assert.equal(result.shift, undefined); continue; }
    offers++;
    assert.ok(Math.abs(result.shift - shift) <= 0.2, `${seed}: ${result.shift} for ${shift}`);
  }
  if (/clear|before/.test(name)) assert.ok(offers >= 18, 'offers ' + offers);
});
for (const [name, build] of NONE) test('no right shift: ' + name + ' is refused', () => {
  const A = F.app();
  for (let seed = 1; seed <= 25; seed++) {
    const {cues, windows} = build(seed), result = A.speechSync.estimate(cues, windows, DURATION);
    assert.ok(result.reason, `${name} ${seed}: ${result.shift}`);
  }
});

test('the estimator uses raw caption times, ignores broken cues and refuses thin evidence', () => {
  const A = F.app(), [, build] = RIGHT[0], {cues, windows, shift} = build(1), before = JSON.stringify(cues);
  const right = A.speechSync.estimate(cues, windows, DURATION).shift;
  assert.ok(Math.abs(right - shift) <= 0.1);
  const odd = [{start:NaN, end:4}, {start:50, end:40}, ...cues.slice().reverse(), {start:-5, end:2}];
  assert.equal(A.speechSync.estimate(odd, windows, DURATION).shift, right);
  assert.equal(JSON.stringify(cues), before, 'the captions are left alone');
  assert.equal(A.speechSync.estimate(cues.slice(0, 80), windows, 0).reason, 'sparse');
  assert.equal(A.speechSync.estimate([], windows, DURATION).reason, 'sparse');
  assert.equal(A.speechSync.estimate(cues, windows.slice(0, 5), DURATION).reason, 'little-speech');
  assert.equal(A.speechSync.estimate(cues, [], DURATION).reason, 'little-speech');
  // The same sound again is not more evidence.
  for (let seed = 1; seed <= 15; seed++) {
    const made = build(seed), twice = [0, 1, 2, 3].flatMap(() => made.windows.slice(0, 2));
    assert.equal(A.speechSync.estimate(made.cues, twice, DURATION).reason, 'little-speech');
    const slid = made.windows.slice(0, 3).flatMap(window => [0, 100, 200].map(skip => ({...window, start:window.start + skip * window.step, active:window.active.subarray(skip)})));
    assert.equal(A.speechSync.estimate(made.cues, slid, DURATION).reason, 'little-speech');
  }
  // Damaged files cost no more than others.
  const began = Date.now();
  assert.equal(A.speechSync.estimate(Array.from({length:19000}, () => ({start:0, end:356400})), windows, DURATION).reason, 'sparse');
  assert.ok(A.speechSync.estimate(Array.from({length:19000}, (_, i) => ({start:i / 2, end:i / 2 + 60})), windows, DURATION).reason);
  assert.equal(A.speechSync.estimate(Array.from({length:21000}, (_, i) => ({start:i, end:i + 1})), windows, 0).reason, 'weak');
  assert.ok(Date.now() - began < 1500);
  const close = F.heard(F.script(1), 501, {from:3000, windows:8, period:41}).filter((_, i) => i < 8);
  assert.notEqual(A.speechSync.estimate(cues, close, DURATION).reason, undefined, 'a few minutes cannot rule out a drift');
});

// ---- the analyser

const speechy = t => {
  const phase = 2 * Math.PI * (140 * t - 40 * Math.cos(2 * Math.PI * 0.9 * t) / (2 * Math.PI * 0.9));
  return 0.4 * (0.04 + Math.abs(Math.sin(2 * Math.PI * 2.2 * t))) * (Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.3 * Math.sin(3 * phase)) / 1.8;
};
function listen(A, seconds, at) {
  const reduce = A.speechActivity.analyser(), sound = new Float32Array(1024);
  for (let n = 0; n < seconds / F.FRAME; n++) { for (let i = 0; i < 1024; i++) sound[i] = at((n * 1024 + i) / 48000); reduce.push(sound, sound); }
  const result = reduce.finish();
  return {state:result.state, share:result.active.reduce((a, b) => a + b, 0) / result.active.length, active:result.active};
}

test('loud sound is not speech: silence, tones, chords, hiss and rumble are never marked', () => {
  const A = F.app(['speech-activity']), r = F.random(4);
  assert.equal(listen(A, 10, () => 0).state, 'silent');
  assert.equal(listen(A, 10, t => 0.5 * Math.sin(2 * Math.PI * 220 * t)).share, 0);
  assert.equal(listen(A, 20, t => (Math.floor(t / 2) % 2) * 0.5 * Math.sin(2 * Math.PI * 220 * t)).share, 0, 'held notes');
  assert.equal(listen(A, 20, t => [1, 1.25, 1.5].reduce((sum, m) => sum + 0.2 * Math.sin(2 * Math.PI * 130 * (1 + Math.floor(t / 3) % 3 / 6) * m * t), 0)).share, 0);
  assert.ok(listen(A, 20, t => (Math.floor(t) % 3 ? 0 : 0.5) * (r() * 2 - 1)).share < 0.02, 'bursts of noise');
  assert.equal(listen(A, 20, t => (Math.floor(t) % 2) * 0.8 * Math.sin(2 * Math.PI * 45 * t)).share, 0, 'rumble');
  const speech = listen(A, 20, t => Math.floor(t / 2) % 2 ? speechy(t) : 0);
  assert.equal(speech.state, 'ok');
  assert.ok(speech.share > 0.35 && speech.share < 0.6, String(speech.share));
  assert.ok(Math.abs(speech.active.indexOf(1) * F.FRAME - 2) < 0.2, 'starts where speech does');
});

// ---- a world to listen in

// Frames whose first byte tells the fake decoder what they sound like.
const file = {};
function film(kind, seed) {
  const key = kind + seed;
  if (file[key]) return file[key];
  const lines = F.script(seed, {count:330, first:4, last:LONG - 4}), units = [];
  let line = 0;
  // The MP4 hides one frame at its start, so a frame plays one frame early.
  const shift = kind === 'mp4' ? F.FRAME : 0;
  for (let i = 0; i < LONG / F.FRAME; i++) {
    const t = i * F.FRAME - shift;
    while (line < lines.length && lines[line].end <= t) line++;
    units.push(Buffer.from([line < lines.length && lines[line].start <= t ? 1 : 0, i & 255, i >> 8 & 255, 7]));
  }
  return file[key] = {lines, bytes:kind === 'mp4' ? F.mp4(units, {video:2000}) : F.mkv(units, {video:500})};
}

function world({kind = 'mp4', seed = 3, shift = 6.4, plan, sound = 'speech', decoder = {}, start = 2, on = true, cues} = {}) {
  const timers = new Map();
  let now = 1e12, id = 0;
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const add = (fn, delay, every) => { timers.set(++id, {fn, at:now + (delay || 0), every}); return id; };
  const open = new Set();
  class AudioDecoder {
    constructor(on) { this.on = on; this.state = 'unconfigured'; this.decodeQueueSize = 0; this.work = Promise.resolve(); open.add(this); s.decoders++; }
    configure(config) { if (decoder.configure) throw new Error('refused'); s.config = config; this.state = 'configured'; }
    decode(chunk) {
      this.decodeQueueSize++;
      this.work = this.work.then(() => {
        this.decodeQueueSize--;
        if (this.state === 'closed') return;
        if (decoder.fails) { this.close(); this.on.error(new Error('decoding')); return; }
        const talking = chunk.data[0] === 1, from = chunk.timestamp / 1e6;
        this.on.output({sampleRate:decoder.rate || 48000, numberOfChannels:2, numberOfFrames:1024, timestamp:chunk.timestamp + (decoder.late || 0), close() { s.closed++; },
          copyTo(out) { for (let i = 0; i < 1024; i++) out[i] = sound === 'silence' ? 0 : sound === 'music' ? 0.4 * Math.sin(2 * Math.PI * 220 * (from + i / 48000)) : talking ? speechy(from + i / 48000) : 0; }});
        s.outputs++;
      });
    }
    flush() { return this.work; }
    close() { this.state = 'closed'; open.delete(this); }
  }
  const s = {decoders:0, outputs:0, closed:0, open, taps:[], requests:0};
  const A = F.app(undefined, {window:{AudioDecoder, EncodedAudioChunk:class { constructor(init) { Object.assign(this, init); } }}, Date:Clock,
    setTimeout:(fn, delay) => add(fn, delay), clearTimeout:key => timers.delete(key), setInterval:(fn, delay) => add(fn, delay, delay), clearInterval:key => timers.delete(key)});
  const media = film(kind, seed), listeners = {};
  // A native list of audio tracks, which reports its changes.
  const tuned = new Set();
  const list = (...tracks) => Object.assign(tracks, {
    addEventListener(name, fn) { tuned.add([tracks, name, fn]); },
    removeEventListener(name, fn) { for (const item of tuned) if (item[0] === tracks && item[1] === name && item[2] === fn) tuned.delete(item); },
    fire(type, track) { [...tuned].forEach(item => { if (item[0] === tracks && item[1] === type) item[2]({type, track}); }); }});
  const video = {currentTime:start, duration:LONG, paused:false, seeking:false, ended:false, error:null, readyState:4, playbackRate:1, mediaId:'m1', src:'local', calls:[],
    audioTracks:list({id:'a', enabled:true, language:'en'}),
    addEventListener(name, fn) { (listeners[name] || (listeners[name] = new Set())).add(fn); }, removeEventListener(name, fn) { if (listeners[name]) listeners[name].delete(fn); },
    fire(name) { [...(listeners[name] || [])].forEach(fn => fn()); }, get listeners() { return Object.values(listeners).reduce((sum, set) => sum + set.size, 0); }};
  for (const name of ['play', 'pause', 'load']) video[name] = () => video.calls.push(name);
  const header = kind === 'mp4' ? F.mp4Header(media.bytes) : media.bytes.subarray(0, 65536);
  // The local stand-in for a relay: its traffic runs some way ahead of the
  // clock, and only bytes that playback would read anyway reach the capture.
  let sent = 0;
  const source = (on, options) => {
    const tap = createCapture({container:kind, header, total:media.bytes.length, now:() => 0, ...options, ...on});
    s.taps.push(tap);
    return {stop:tap.stop, skip:tap.skip};
  };
  const all = cues || F.captions(media.lines, seed + 40, {shift, hold:0.3, jitter:0.05, merge:0.05});
  const probe = {status:'tamam', container:kind, audio:[{lang:'en', codec:'mp4a'}], subs:[]};
  const P = {v:video, item:{id:1}, sourceItem:{id:1}, probe, externalCues:all, subSel:-2, subRequest:1, loadRequest:1, usingRelay:true, closeRelay() {}, url:'private',
    timing:{}, stopOverlay() {}, owner:{}, subOffset:25, applied:true, scrub:{pending:() => false}};
  if (on) { Object.assign(A.speechSync.proof, {selection:true, clock:true, speech:true}); A.speechSync.source = source; }
  A.speechSync.plan = plan || null;
  Object.assign(s, {A, P, video, list, tuned, probe, source, cues:all, timers, lines:media.lines, owned:() => s.owner !== false,
    async run(seconds, until) {
      for (let n = 0; n < seconds * 4 && !(until && until()); n++) {
        const end = now + 250;
        for (;;) {
          const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
          if (!due) break;
          now = Math.max(now, due[1].at);
          if (due[1].every) due[1].at += due[1].every; else timers.delete(due[0]);
          due[1].fn();
          await null;
        }
        now = end;
        await tick(); // traffic never arrives in the turn that installed a capture
        if (!video.paused && !video.seeking) video.currentTime = Math.min(LONG, video.currentTime + 0.25);
        // Reads run 20 s ahead of the clock in uneven pieces.
        const goal = Math.min(media.bytes.length, Math.floor(media.bytes.length * (video.currentTime + 20) / LONG));
        while (sent < goal) { const next = Math.min(goal, sent + 900 + sent % 4001); s.taps.forEach(tap => tap.observe(sent, media.bytes.subarray(sent, next))); sent = next; }
        await tick();
      }
    },
    idle() {
      assert.equal(open.size, 0, 'no decoder is left open');
      assert.equal(s.closed, s.outputs, 'every decoded frame was released');
      assert.equal(timers.size, 0, 'no timer is left');
      assert.equal(video.listeners, 0, 'no listener is left');
      assert.equal(tuned.size, 0, 'also not on the audio tracks');
      s.taps.forEach(tap => { const stats = tap.stats(); assert.equal(stats.active, false); assert.equal(stats.held, 0); });
      assert.deepEqual(video.calls, [], 'playback was not touched');
    }});
  return s;
}
const context = s => ({video:s.video, container:s.probe.container, source:s.source});

for (const [kind, shift] of [['mp4', 6.4], ['mkv', -47.3]]) {
  test(`${kind}: ordinary traffic and natural playback give ${shift} s as tenths, once, and leave nothing behind`, async () => {
    const s = world({kind, shift}), answers = [];
    s.A.speechSync.find(s.cues, context(s), result => answers.push(plain(result)));
    assert.equal(answers.length, 0, 'never before returning');
    await s.run(LONG, () => answers.length);
    assert.deepEqual(answers, [{state:'match', tenths:Math.round(shift * 10), source:'speech'}]);
    assert.ok(s.video.currentTime > 520, 'heard well separated windows');
    assert.deepEqual([s.config.codec, s.config.sampleRate, s.config.numberOfChannels, [...s.config.description]], ['mp4a.40.2', 48000, 2, [0x11, 0x90]]);
    s.idle();
    await s.run(5);
    assert.equal(answers.length, 1);
  });
}

test('silence and held music never lead to an offer', async () => {
  for (const sound of ['silence', 'music']) {
    const s = world({sound}), answers = [];
    s.A.speechSync.find(s.cues, {...context(s), plan:{tries:8}}, result => answers.push(plain(result)));
    await s.run(LONG, () => answers.length);
    assert.deepEqual(answers, [{state:'no-match', source:'speech', reason:'little-speech'}]);
    s.idle();
  }
});

test('a pause adds no evidence and no failure, a seek, a jump or another speed ends the request', async () => {
  const s = world(), answers = [];
  s.A.speechSync.find(s.cues, context(s), result => answers.push(plain(result)));
  await s.run(60);
  s.video.paused = true;
  const outputs = s.outputs;
  await s.run(300);
  assert.equal(answers.length, 0);
  assert.ok(s.outputs - outputs < 2100, 'only what had already arrived is decoded');
  s.video.paused = false;
  await s.run(LONG, () => answers.length);
  assert.equal(answers[0].tenths, 64);
  s.idle();
  for (const change of [v => { v.seeking = true; v.fire('seeking'); }, v => { v.currentTime += 30; }, v => { v.currentTime -= 5; }, v => { v.playbackRate = 2; v.fire('ratechange'); },
    v => v.fire('emptied'), v => v.fire('error'), v => v.fire('ended')]) {
    const w = world(), got = [];
    w.A.speechSync.find(w.cues, context(w), result => got.push(plain(result)));
    await w.run(30);
    change(w.video);
    await w.run(1);
    assert.deepEqual(got, [{state:'no-match', source:'speech', reason:'interrupted'}]);
    w.idle();
  }
});

test('buffering gives up the window being gathered, and playback is never made to wait', async () => {
  const s = world(), answers = [];
  s.A.speechSync.find(s.cues, context(s), result => answers.push(plain(result)));
  await s.run(55);
  s.video.fire('waiting');
  assert.equal(s.taps[0].stats().dropped.load, 1);
  await s.run(LONG, () => answers.length);
  assert.equal(answers[0].tenths, 64);
  s.idle();
});

test('says at once what listening cannot solve, without opening a decoder or the source', async () => {
  for (const [reason, change] of [['paused', s => { s.video.paused = true; }], ['paused', s => { s.video.readyState = 2; }], ['interrupted', s => { s.video.seeking = true; }],
    ['sparse', s => { s.cues.length = 60; }], ['partial', s => { const end = s.cues.findIndex(cue => cue.start > LONG * 0.62); s.cues.length = end; }],
    ['unsupported', s => { s.source = null; }], ['unsupported', s => { s.source = () => { throw new Error('gone'); }; }],
    ['unsupported', s => { s.source = on => { on.onEnd('audio-tracks'); return {stop() {}, skip() {}}; }; }],
    // A source that could not open: a relay that already has a listener, or
    // none, answers null. The viewer is told at once, not after 25 minutes.
    ['unsupported', s => { s.source = () => null; }], ['unsupported', s => { s.source = () => undefined; }], ['unsupported', s => { s.source = () => ({}); }],
    ['unsupported', s => { s.source = () => ({stop() { throw new Error('gone'); }}); }], ['unsupported', s => { s.source = on => { on.onEnd('no-index'); return null; }; }],
    ['unsupported', s => { s.source = on => { on.onEnd('no-index'); return {stop() { throw new Error('gone'); }, skip() {}}; }; }]]) {
    const s = world(), answers = [];
    change(s);
    s.A.speechSync.find(s.cues, context(s), result => answers.push(plain(result)));
    await s.run(1);
    assert.deepEqual(answers, [{state:'no-match', source:'speech', reason}], reason);
    assert.equal(s.taps.length + s.decoders, 0);
    s.idle();
  }
});

test('a source that stays silent, loses its way or fails later gives one answer and is closed', async () => {
  // Opened, but never says what it found.
  const silent = world(), quiet = [];
  let stops = 0;
  silent.A.speechSync.find(silent.cues, {...context(silent), source:() => ({stop() { stops++; }, skip() {}})}, result => quiet.push(plain(result)));
  await silent.run(9);
  assert.equal(quiet.length, 0);
  await silent.run(3);
  assert.deepEqual(quiet, [{state:'no-match', source:'speech', reason:'unsupported'}]);
  assert.equal(stops, 1);
  silent.idle();
  // Throws when asked to give up a window, when stopped, or ends by itself.
  for (const [reason, open, act] of [['unsupported', tap => ({stop:tap.stop, skip() { throw new Error('gone'); }}), s => s.video.fire('waiting')],
    ['interrupted', tap => ({stop() { tap.stop(); throw new Error('gone'); }, skip:tap.skip}), s => s.video.fire('seeking')],
    ['unsupported', (tap, on) => { silent.end = on.onEnd; return {stop:tap.stop, skip:tap.skip}; }, () => { silent.end('no-anchor'); silent.end('stopped'); }]]) {
    const s = world(), answers = [];
    s.A.speechSync.find(s.cues, {...context(s), source(on, options) { return open(s.source(on, options) && s.taps[0], on); }}, result => answers.push(plain(result)));
    await s.run(20);
    act(s);
    await s.run(2);
    assert.deepEqual(answers, [{state:'no-match', source:'speech', reason}]);
    s.idle();
  }
});

test('a decoder that refuses, fails or shifts time is unsupported, not a guess', async () => {
  for (const decoder of [{configure:true}, {fails:true}, {rate:24000}, {late:21333}]) {
    const s = world({decoder}), answers = [];
    s.A.speechSync.find(s.cues, context(s), result => answers.push(plain(result)));
    await s.run(120, () => answers.length);
    assert.deepEqual(answers, [{state:'no-match', source:'speech', reason:'unsupported'}], JSON.stringify(decoder));
    s.idle();
  }
  const s = world(), {supported} = s.A.speechActivity, ok = {codec:'mp4a.40.2', sampleRate:48000, channels:2, description:Buffer.from([0x11, 0x90])};
  assert.equal(supported(ok), true);
  for (const bad of [{codec:'ac-3'}, {codec:'ec-3'}, {codec:'mp4a.40.5'}, {sampleRate:44100}, {channels:6}, {description:null}]) assert.equal(supported({...ok, ...bad}), false);
  const other = world({kind:'mkv'}), answers = [];
  other.A.speechSync.find(other.cues, {...context(other), container:'mp4'}, result => answers.push(plain(result)));
  await other.run(10, () => answers.length);
  assert.equal(answers[0].reason, 'unsupported', 'the capture and the player disagree about the file');
});

test('cancel stops everything at any moment and no answer follows', async () => {
  for (const seconds of [0, 0.25, 3, 11, 45, 300]) {
    const s = world(), cancel = s.A.speechSync.find(s.cues, context(s), () => assert.fail('answered'));
    await s.run(seconds);
    cancel(); cancel();
    s.idle();
    s.video.fire('seeking');
    await s.run(10);
    s.idle();
  }
});

// ---- the contract with the built-in comparison

// Stands in for the player's own comparison. It answers later, like it does.
const embeddedOf = (s, result, log = {}) => (cues, cb) => {
  log.calls = (log.calls || 0) + 1;
  log.cues = cues;
  const timer = s.A.speechSync === undefined ? null : setTimeout(() => cb(result), 0);
  return () => { log.canceled = (log.canceled || 0) + 1; clearTimeout(timer); };
};
const settle = () => new Promise(resolve => setTimeout(resolve, 3));

test('switched off, every built-in answer passes through as the same object', async () => {
  for (const state of ['no-tracks', 'no-times', 'missing', 'match', 'pending', 'unread', 'weak']) {
    const s = world({on:false}), result = {state}, answers = [];
    assert.equal(s.A.speechSync.enabled(), false);
    assert.equal(s.A.speechSync.source, null);
    s.A.speechSync.fallback(embeddedOf(s, result), s.P, s.owned)(s.cues, value => answers.push(value));
    await settle();
    assert.equal(answers.length, 1);
    assert.equal(answers[0], result);
    assert.deepEqual(result, {state});
    assert.equal(s.taps.length, 0);
    s.idle();
  }
  // Nothing of the player is even looked at, and its own cancel comes back.
  const off = world({on:false}), own = () => {}, blind = new Proxy({}, {get() { assert.fail('looked at the player'); }});
  assert.equal(off.A.speechSync.fallback(() => own, blind, () => assert.fail('asked for the owner'))(off.cues, () => {}), own);
  // Each missing proof keeps it off, also with a source.
  for (const name of ['selection', 'clock', 'speech']) {
    const s = world();
    assert.equal(s.A.speechSync.enabled(), true);
    for (const value of [false, undefined, 'yes', 1]) { s.A.speechSync.proof[name] = value; assert.equal(s.A.speechSync.enabled(), false); }
  }
});

test('find offers nothing unproven, and a proof withdrawn on the way closes both without an offer', async () => {
  for (const name of ['selection', 'clock', 'speech']) {
    const s = world(), answers = [];
    s.A.speechSync.proof[name] = false;
    s.A.speechSync.find(s.cues, context(s), result => answers.push(plain(result)));
    await s.run(1);
    assert.deepEqual(answers, [{state:'no-match', source:'speech', reason:'unsupported'}]);
    assert.equal(s.taps.length, 0);
    s.idle();
    for (const seconds of [20, 400]) {
      const w = world(), got = [];
      w.A.speechSync.find(w.cues, context(w), result => got.push(plain(result)));
      await w.run(seconds);
      w.A.speechSync.proof[name] = false;
      await w.run(1);
      assert.deepEqual(got, [{state:'no-match', source:'speech', reason:'unsupported'}]);
      w.idle();
      const f = world(), built = {state:'no-times'}, kept = [];
      f.A.speechSync.fallback(embeddedOf(f, built), f.P, f.owned)(f.cues, value => kept.push(value));
      await settle();
      await f.run(seconds);
      f.A.speechSync.proof[name] = false;
      await f.run(1);
      assert.equal(kept.length, 1);
      assert.equal(kept[0], built, 'the built-in answer stands');
      f.idle();
    }
  }
});

test('switched on, only no-tracks, no-times and missing lead to listening', async () => {
  for (const state of ['match', 'pending', 'unread', 'changes', 'partial', 'conflict', 'range', 'weak', 'sparse', 'none', 'toString', undefined]) {
    const s = world(), result = {state, tenths:state === 'match' ? 12 : undefined}, answers = [];
    s.A.speechSync.fallback(embeddedOf(s, result), s.P, s.owned)(s.cues, value => answers.push(value));
    await settle();
    await s.run(1);
    assert.equal(answers.length, 1, String(state));
    assert.equal(answers[0], result);
    assert.equal(s.taps.length, 0);
    s.idle();
  }
  for (const state of ['no-tracks', 'no-times', 'missing']) {
    const s = world(), cancel = s.A.speechSync.fallback(embeddedOf(s, {state}), s.P, s.owned)(s.cues, () => assert.fail('too early'));
    await settle();
    await s.run(1);
    assert.equal(s.taps.length, 1, state);
    cancel();
    s.idle();
  }
});

for (const [kept, shift] of [[25, 6.4], [-300, -47.3], [64, 6.4], [0, 0]]) {
  test(`one absolute answer for the unshifted captions with ${kept / 10} s already applied`, async () => {
    const s = world({shift}), answers = [], log = {};
    s.P.subOffset = kept;
    const before = {...s.P}, cues = JSON.stringify(s.cues);
    s.A.speechSync.fallback(embeddedOf(s, {state:'no-tracks'}, log), s.P, s.owned)(s.cues, value => answers.push(plain(value)));
    await settle();
    await s.run(LONG, () => answers.length);
    await s.run(3);
    const tenths = Math.round(shift * 10);
    assert.deepEqual(answers, [{state:'match', tenths, source:'speech'}]);
    assert.ok(Number.isInteger(answers[0].tenths) && Object.is(answers[0].tenths, answers[0].tenths + 0) && Math.abs(answers[0].tenths) <= 1200);
    // Applied the way the overlay does, each caption now starts with speech.
    const lined = s.lines.filter(line => s.cues.some(cue => Math.abs(cue.start - tenths / 10 - line.start) < 0.25)).length;
    assert.ok(lined > s.lines.length * 0.8);
    assert.equal(log.cues, s.cues);
    assert.equal(log.calls, 1);
    assert.deepEqual({...s.P}, before, 'the player state, preview and kept offset are untouched');
    assert.equal(JSON.stringify(s.cues), cues);
    assert.match(s.A.speechSync.note(answers[0]), /speak/);
    s.idle();
  });
}

test('an audio track that is not certainly the one playing is refused, never taken to be the first', async () => {
  const one = {id:'a', enabled:true};
  for (const change of [s => { s.video.audioTracks = null; }, s => { s.video.audioTracks = []; }, s => { s.video.audioTracks = [{id:'a', enabled:false}]; },
    s => { s.video.audioTracks = [{id:'a'}]; }, s => { s.video.audioTracks = [one, {id:'b', enabled:false}]; }, s => { s.video.audioTracks = [one, {id:'b', enabled:true}]; },
    s => { s.probe.audio = []; }, s => { s.probe.audio = [{}, {}]; }, s => { s.probe.status = 'hata'; }]) {
    const s = world(), answers = [];
    change(s);
    s.A.speechSync.fallback(embeddedOf(s, {state:'no-tracks'}), s.P, s.owned)(s.cues, value => answers.push(plain(value)));
    await settle();
    await s.run(1);
    assert.deepEqual(answers, [{state:'no-match', source:'speech', reason:'audio-selection'}]);
    assert.equal(s.taps.length, 0);
    s.idle();
  }
});

// A request whose built-in answer is given by hand. setup() runs first.
async function asked(setup) {
  const s = world(), answers = [], r = {s, answers};
  if (setup) setup(s);
  r.ask = () => s.A.speechSync.fallback((cues, cb) => { r.late = cb; return () => {}; }, s.P, s.owned)(s.cues, value => answers.push(plain(value)));
  r.ask();
  await s.run(1);
  return r;
}
const sole = () => ({id:'a', enabled:true, language:'en'});
const UNCLEAR = [{state:'no-match', source:'speech', reason:'audio-selection'}];

test('without one certain track when the request is made nothing is listened to, however the tracks look later', async () => {
  const missing = {'no list':() => null, 'an empty list':s => s.list(), 'a disabled track':s => s.list({id:'a', enabled:false}), 'two tracks':s => s.list(sole(), {id:'b', enabled:false})};
  const later = {'still unclear':() => {}, 'another list':s => { s.video.audioTracks = s.list(sole()); },
    'the same list':s => { const list = s.video.audioTracks || (s.video.audioTracks = s.list()), track = sole(); list.splice(0, list.length, track); list.fire('addtrack', track); }};
  for (const [name, before] of Object.entries(missing)) for (const [what, change] of Object.entries(later)) for (const seconds of [0, 5]) {
    for (const state of ['no-tracks', 'no-times', 'missing']) {
      const {s, answers, late} = await asked(w => { w.video.audioTracks = before(w); });
      change(s);
      await s.run(seconds);
      assert.equal(s.tuned.size, 0, 'nothing is watched');
      late({state});
      assert.deepEqual(answers, UNCLEAR, name + ', ' + what);
      await s.run(5);
      assert.equal(answers.length, 1);
      assert.equal(s.taps.length, 0);
      s.idle();
    }
    // The built-in answer does not depend on it.
    for (const result of [{state:'match', tenths:31}, {state:'pending'}, {state:'weak'}]) {
      const built = await asked(w => { w.video.audioTracks = before(w); });
      change(built.s);
      await built.s.run(seconds);
      built.late(result);
      assert.deepEqual(built.answers, [result]);
      built.s.idle();
    }
  }
});

test('a late track switched off and on before the built-in answer is never listened to, and asking again works', async () => {
  const r = await asked(w => { w.video.audioTracks = w.list(); }), {s, answers} = r, tracks = s.video.audioTracks, track = sole();
  tracks.push(track);
  tracks.fire('addtrack', track);
  await s.run(1); // several looks at the state
  track.enabled = false;
  track.enabled = true;
  tracks.fire('change');
  r.late({state:'missing'});
  assert.deepEqual(answers, UNCLEAR);
  await s.run(20);
  assert.equal(s.taps.length, 0);
  assert.equal(answers.length, 1);
  s.idle();
  // The track is there from the start of the next request.
  r.ask();
  assert.deepEqual(heardBy(s), EVENTS.slice().sort());
  r.late({state:'missing'});
  await s.run(LONG, () => answers.length > 1);
  assert.equal(s.taps.length, 1);
  assert.deepEqual(answers.slice(1), [{state:'match', tenths:64, source:'speech'}]);
  s.idle();
});

test('the track of the request counts from its start up to the answer', async () => {
  const changes = {disabled:v => { v.audioTracks[0].enabled = false; }, removed:v => { v.audioTracks = []; }, 'list gone':v => { v.audioTracks = null; }, replaced:v => { v.audioTracks = [{id:'b', enabled:true}]; },
    'replaced under the same name':v => { v.audioTracks = [sole()]; }, renamed:v => { v.audioTracks[0].id = 'c'; }, joined:v => { v.audioTracks.push({id:'b', enabled:true}); }};
  const interrupted = [{state:'no-match', source:'speech', reason:'interrupted'}];
  for (const [name, change] of Object.entries(changes)) {
    // Before the built-in answer, then while listening.
    const early = await asked();
    change(early.s.video);
    early.late({state:'no-tracks'});
    assert.deepEqual(early.answers, interrupted, name);
    assert.equal(early.s.taps.length, 0);
    early.s.idle();
    const {s, answers, late} = await asked();
    late({state:'no-tracks'});
    await s.run(20);
    assert.equal(s.taps.length, 1);
    change(s.video);
    await s.run(1);
    assert.deepEqual(answers, interrupted, name);
    s.idle();
  }
  // Unchanged, it leads to the answer. Changed when only the check at
  // delivery is left to notice, it does not.
  for (const change of [null, ...Object.values(changes)]) {
    const {s, answers, late} = await asked();
    late({state:'no-tracks'});
    await s.run(20);
    const polls = [...s.timers].filter(([, timer]) => timer.every === 200);
    assert.equal(polls.length, 1);
    if (change) { polls.forEach(([id]) => s.timers.delete(id)); change(s.video); }
    await s.run(LONG, () => answers.length);
    assert.ok(s.video.currentTime > 520, 'listened to the end');
    assert.deepEqual(answers, change ? interrupted : [{state:'match', tenths:64, source:'speech'}]);
    s.idle();
  }
});

// Everything a list of tracks can do and undo between two looks at it.
const EVENTS = ['change', 'addtrack', 'removetrack'];
const undone = {
  'switched off and on':list => { list[0].enabled = false; list[0].enabled = true; list.fire('change'); },
  'another track for a moment':list => { const other = {id:'b', enabled:false}; list.push(other); list.pop(); list.fire('addtrack', other); list.fire('removetrack', other); },
  'removed and added again':list => { const [track] = list.splice(0, 1); list.push(track); list.fire('removetrack', track); list.fire('addtrack', track); },
  'an arrival that is not named':list => list.fire('addtrack')
};
const heardBy = s => [...s.tuned].map(([, name]) => name).sort();

test('audio switched away and back between two looks ends the request at once', async () => {
  const interrupted = [{state:'no-match', source:'speech', reason:'interrupted'}];
  for (const [name, change] of Object.entries(undone)) {
    // While listening. No time passes: only the event can tell.
    const s = world(), answers = [], tracks = s.video.audioTracks, before = JSON.stringify(tracks);
    s.A.speechSync.fallback(embeddedOf(s, {state:'no-tracks'}), s.P, s.owned)(s.cues, value => answers.push(plain(value)));
    assert.deepEqual(heardBy(s), EVENTS.slice().sort());
    await settle();
    await s.run(20);
    assert.equal(answers.length + s.taps.length, 1);
    change(tracks);
    assert.equal(JSON.stringify(tracks), before, 'the state is what it was');
    assert.deepEqual(answers, interrupted, name);
    s.idle();
    EVENTS.forEach(event => tracks.fire(event));
    await s.run(1);
    assert.equal(answers.length, 1);
    // Before the built-in answer, which is canceled and then ignored.
    const w = world(), got = [];
    let late, canceled = 0;
    w.A.speechSync.fallback((cues, cb) => { late = cb; return () => { canceled++; }; }, w.P, w.owned)(w.cues, value => got.push(plain(value)));
    change(w.video.audioTracks);
    late({state:'no-tracks'});
    assert.deepEqual([got, canceled, w.taps.length], [interrupted, 1, 0], name);
    w.idle();
    // Nobody is told once the panel is gone.
    const g = world();
    g.A.speechSync.fallback(embeddedOf(g, {state:'no-tracks'}), g.P, g.owned)(g.cues, () => assert.fail('answered'));
    await settle();
    await g.run(5);
    g.P.timing = null;
    change(g.video.audioTracks);
    g.idle();
  }
});

test('a track whose own arrival is told after the request began is no change, anything else is', async () => {
  for (const change of [null, ...Object.values(undone)]) {
    const {s, answers, late} = await asked(), tracks = s.video.audioTracks;
    assert.deepEqual(heardBy(s), EVENTS.slice().sort());
    tracks.fire('addtrack', tracks[0]);
    late({state:'missing'});
    await s.run(20);
    assert.equal(answers.length, 0);
    if (change) change(tracks); else await s.run(LONG, () => answers.length);
    assert.deepEqual(answers, [change ? {state:'no-match', source:'speech', reason:'interrupted'} : {state:'match', tenths:64, source:'speech'}]);
    s.idle();
  }
});

test('a list of tracks that cannot report changes leaves the choice unproven', async () => {
  const thrown = () => { throw new Error('events'); };
  for (const break_ of [list => { delete list.addEventListener; delete list.removeEventListener; }, list => { delete list.removeEventListener; }, list => { list.addEventListener = thrown; },
    list => { const add = list.addEventListener; list.addEventListener = (name, fn) => { if (name === 'removetrack') thrown(); add(name, fn); }; }]) {
    for (const [result, expected] of [[{state:'no-tracks'}, {state:'no-match', source:'speech', reason:'audio-selection'}], [{state:'match', tenths:31}, {state:'match', tenths:31}]]) {
      const s = world(), answers = [];
      break_(s.video.audioTracks);
      s.A.speechSync.fallback(embeddedOf(s, result), s.P, s.owned)(s.cues, value => answers.push(plain(value)));
      await settle();
      await s.run(1);
      assert.deepEqual(answers, [expected]);
      assert.equal(s.taps.length, 0);
      s.idle();
    }
  }
  // Event methods that come later do not make up for it.
  const add = {}, r = await asked(w => { const list = w.video.audioTracks; Object.assign(add, {addEventListener:list.addEventListener}); delete list.addEventListener; });
  Object.assign(r.s.video.audioTracks, add);
  r.late({state:'no-tracks'});
  assert.deepEqual(r.answers, UNCLEAR);
  assert.equal(r.s.taps.length, 0);
  r.s.idle();
  // One that will not let go of a listener still loses the others, is not
  // listened to any more and keeps nobody from an answer.
  const s = world(), answers = [], tracks = s.video.audioTracks, remove = tracks.removeEventListener;
  tracks.removeEventListener = (name, fn) => { if (name === 'change') thrown(); remove(name, fn); };
  const cancel = s.A.speechSync.fallback(embeddedOf(s, {state:'no-tracks'}), s.P, s.owned)(s.cues, value => answers.push(value));
  await settle();
  await s.run(5);
  cancel();
  assert.deepEqual(heardBy(s), ['change']);
  tracks.fire('change');
  assert.equal(answers.length, 0);
  s.tuned.clear();
  s.idle();
});

test('direct playback and playback still being opened or restored are not listened to', async () => {
  for (const [reason, change] of [['unsupported', P => { P.usingRelay = false; }], ['interrupted', P => { P.resumeAttempt = {}; }], ['interrupted', P => { P.restartAttempt = {}; }],
    ['interrupted', P => { P.advanceCheck = {}; }], ['interrupted', P => { P.recovery = {}; }], ['interrupted', P => { P.scrub.pending = () => true; }]]) {
    const s = world(), answers = [];
    change(s.P);
    s.A.speechSync.fallback(embeddedOf(s, {state:'missing'}), s.P, s.owned)(s.cues, value => answers.push(plain(value)));
    await settle();
    await s.run(1);
    assert.deepEqual(answers, [{state:'no-match', source:'speech', reason}]);
    s.idle();
  }
});

test('nobody is answered once the panel, captions, video, episode, account or profile is gone', async () => {
  const gone = {panel:s => { s.P.timing = null; }, 'another panel':s => { s.P.timing = {}; }, overlay:s => { s.P.stopOverlay = () => {}; }, captions:s => { s.P.externalCues = s.cues.slice(); },
    off:s => { s.P.subSel = -1; }, 'subtitle request':s => { s.P.subRequest++; }, load:s => { s.P.loadRequest++; }, item:s => { s.P.item = {id:2}; }, copy:s => { s.P.sourceItem = {id:9}; },
    episode:s => { s.P.qi = 4; }, video:s => { s.P.v = {...s.video}; }, leaving:s => { s.P.leaving = true; }, suspended:s => { s.P.suspended = true; }, owner:s => { s.owner = false; },
    account:s => { s.A.creds = {}; }, profile:s => { s.A.profileId = 'p2'; }};
  for (const [name, change] of Object.entries(gone)) for (const early of [true, false]) {
    const s = world();
    s.A.speechSync.fallback(embeddedOf(s, {state:'no-tracks'}), s.P, s.owned)(s.cues, () => assert.fail(name));
    if (early) change(s);
    await settle();
    if (!early) { await s.run(20); assert.equal(s.taps.length, 1); change(s); }
    await s.run(2);
    s.idle();
  }
});

test('switched on, a built-in answer that comes late is checked like any other', async () => {
  const gone = {panel:s => { s.P.timing = null; }, 'another panel':s => { s.P.timing = {}; }, captions:s => { s.P.externalCues = s.cues.slice(); }, item:s => { s.P.item = {id:2}; },
    load:s => { s.P.loadRequest++; }, episode:s => { s.P.qi = 4; }, owner:s => { s.owner = false; }, unreadable:s => { s.owned = () => { throw new Error('torn down'); }; },
    account:s => { s.A.creds = {}; }, profile:s => { s.A.profileId = 'p2'; }};
  const moved = {media:s => { s.video.mediaId = 'm2'; }, relay:s => { s.P.closeRelay = () => {}; }, recovery:s => { s.P.recovery = {}; }, url:s => { s.P.url = 'other'; }};
  for (const state of ['match', 'unread', 'pending', 'weak', 'no-tracks']) for (const [name, change] of Object.entries({...gone, ...moved})) {
    // At once: before the timer that watches for changes could notice.
    const s = world(), answers = [];
    let late, canceled = 0;
    s.A.speechSync.fallback((cues, cb) => { late = cb; return () => { canceled++; }; }, s.P, () => s.owned())(s.cues, value => answers.push(plain(value)));
    change(s);
    late({state, tenths:31});
    assert.deepEqual(answers, name in moved ? [{state:'no-match', source:'speech', reason:'interrupted'}] : [], state + ' ' + name);
    late({state:'match', tenths:31});
    await s.run(1);
    assert.ok(answers.length <= 1);
    assert.equal(s.taps.length, 0);
    s.idle();
    // Later: the comparison is canceled and its answer ignored.
    const w = world(), got = [];
    canceled = 0;
    w.A.speechSync.fallback((cues, cb) => { late = cb; return () => { canceled++; throw new Error('cancel'); }; }, w.P, () => w.owned())(w.cues, value => got.push(plain(value)));
    change(w);
    await w.run(1);
    assert.equal(canceled, 1, name);
    late({state, tenths:31});
    assert.equal(got.length, name in moved ? 1 : 0);
    assert.equal(w.taps.length, 0);
    w.idle();
  }
  // Unchanged, it is the same object, and only the first answer counts.
  const s = world(), result = {state:'match', tenths:31}, answers = [];
  let late;
  s.A.speechSync.fallback((cues, cb) => { late = cb; }, s.P, s.owned)(s.cues, value => answers.push(value));
  await s.run(5);
  late(result); late({state:'no-tracks'});
  await s.run(1);
  assert.equal(answers.length, 1);
  assert.equal(answers[0], result);
  s.idle();
});

test('a built-in comparison that never answers, throws or is switched off meanwhile leaves nothing behind', async () => {
  for (const silent of [() => () => {}, () => undefined]) {
    const s = world(), stop = s.A.speechSync.fallback(silent, s.P, s.owned)(s.cues, () => assert.fail('answered'));
    await s.run(60);
    stop();
    s.idle();
    const w = world();
    w.A.speechSync.fallback(silent, w.P, w.owned)(w.cues, () => assert.fail('answered'));
    w.P.timing = null;
    await w.run(1);
    w.idle();
  }
  const broken = world();
  assert.throws(() => broken.A.speechSync.fallback(() => { throw new Error('built in'); }, broken.P, broken.owned)(broken.cues, () => assert.fail('answered')), /built in/);
  broken.idle();
  // Switched off before the built-in answer: it is waited for and stands,
  // and still reaches nobody once the panel is gone.
  for (const here of [true, false]) {
    const s = world(), result = {state:'no-tracks'}, answers = [];
    let late;
    s.A.speechSync.fallback((cues, cb) => { late = cb; return () => {}; }, s.P, s.owned)(s.cues, value => answers.push(value));
    s.A.speechSync.proof.speech = false;
    await s.run(1);
    assert.equal(answers.length, 0);
    if (!here) s.P.timing = null;
    late(result);
    assert.deepEqual(answers, here ? [result] : []);
    s.idle();
  }
  // Switched off throughout, a late answer is the caller's own business.
  const off = world({on:false}), answers = [];
  let late;
  off.A.speechSync.fallback((cues, cb) => { late = cb; }, off.P, off.owned)(off.cues, value => answers.push(value));
  off.P.timing = null;
  late(plain);
  assert.equal(answers[0], plain);
  off.idle();
});

test('a change in what is being heard ends the request with one actionable answer', async () => {
  const moved = {media:s => { s.video.mediaId = 'm2'; }, source:s => { s.video.src = 'other'; }, relay:s => { s.P.closeRelay = () => {}; }, 'relay gone':s => { s.P.usingRelay = false; },
    probe:s => { s.P.probe = {...s.probe}; }, recovery:s => { s.P.recovery = {}; }, 'audio off':s => { s.video.audioTracks[0].enabled = false; },
    'audio replaced':s => { s.video.audioTracks = [{id:'b', enabled:true}]; }, 'audio added':s => { s.video.audioTracks.push({id:'b', enabled:false}); },
    'relay closed':s => { s.taps[0].stop(); }};
  for (const [name, change] of Object.entries(moved)) {
    const s = world(), answers = [];
    s.A.speechSync.fallback(embeddedOf(s, {state:'no-times'}), s.P, s.owned)(s.cues, value => answers.push(plain(value)));
    await settle();
    await s.run(20);
    change(s);
    await s.run(2);
    assert.deepEqual(answers, [{state:'no-match', source:'speech', reason:'interrupted'}], name);
    assert.match(s.A.speechSync.note(answers[0]), /try again/);
    s.idle();
  }
});

test('one cancel covers both comparisons, before and after the built-in answer', async () => {
  const s = world(), log = {};
  const cancel = s.A.speechSync.fallback(embeddedOf(s, {state:'no-tracks'}, log), s.P, s.owned)(s.cues, () => assert.fail('answered'));
  cancel(); cancel();
  await settle();
  assert.equal(log.canceled, 1);
  assert.equal(s.taps.length, 0);
  s.idle();
  // A comparison that answers late although canceled, or at once.
  let late;
  const other = world(), stop = other.A.speechSync.fallback((cues, cb) => { late = cb; return () => {}; }, other.P, other.owned)(other.cues, () => assert.fail('answered'));
  stop(); late({state:'no-tracks'}); late({state:'match', tenths:3});
  await other.run(1);
  assert.equal(other.taps.length, 0);
  const now = world(), end = now.A.speechSync.fallback((cues, cb) => { cb({state:'no-tracks'}); return () => assert.fail('it had finished'); }, now.P, now.owned)(now.cues, () => assert.fail('answered'));
  await now.run(5);
  assert.equal(now.taps.length, 1);
  end();
  now.idle();
});

test('every reason has its own advice in both languages that does not mention built-in subtitles', () => {
  const s = world({on:false}), seen = new Set();
  for (const reason of ['paused', 'interrupted', 'audio-selection', 'unsupported', 'busy', 'little-speech', 'sparse', 'partial', 'changes', 'range', 'weak']) {
    for (const lang of ['en', 'tr']) { s.A.lang = lang; const text = s.A.speechSync.note({state:'no-match', source:'speech', reason}); assert.doesNotMatch(text, /built-in|embedded|gömülü/i); seen.add(text); }
  }
  assert.equal(seen.size, 22);
});
