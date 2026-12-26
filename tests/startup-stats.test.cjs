const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup(monotonic = true, frameCallbacks = false) {
  let now = 100, sequence = 0;
  const listeners = new Map(), timers = new Map(), frames = new Map(), canceled = [];
  const App = {};
  const window = monotonic ? { performance: { now: () => now } } : {};
  vm.runInNewContext(fs.readFileSync('app/js/startup-stats.js', 'utf8'), {
    App, window, Date: { now: () => now },
    setTimeout(fn, delay) { timers.set(++sequence, {fn, deadline: now + delay}); return sequence; },
    clearTimeout(id) { timers.delete(id); }
  });
  const video = {
    currentTime: 0, paused: false, seeking: false, readyState: 4,
    src: 'https://example.org/secret-user/secret-password/123',
    addEventListener(name, listener) { listeners.set(name, listener); },
    removeEventListener(name, listener) {
      if (listeners.get(name) === listener) listeners.delete(name);
    }
  };
  if (frameCallbacks) {
    video.requestVideoFrameCallback = cb => {frames.set(++sequence,cb); return sequence;};
    video.cancelVideoFrameCallback = id => {canceled.push(id); frames.delete(id);};
  }
  return {
    video, listeners, frames, canceled, track: activation => App.trackStartup(video,activation),
    get records() { return JSON.parse(JSON.stringify(window.__velvoStartup)); },
    get raw() { return window.__velvoStartup; },
    fire(name, elapsed, position = video.currentTime) {
      now = 100 + elapsed;
      video.currentTime = position;
      const listener = listeners.get(name);
      if (listener) listener();
    },
    frame(elapsed, position, presentedFrames) {
      now = 100 + elapsed;
      video.currentTime = position;
      const next = frames.entries().next();
      if (next.done) return;
      const [id,cb] = next.value;
      frames.delete(id);
      cb(now,{mediaTime:position,presentedFrames});
    },
    advance(elapsed) {
      now = 100 + elapsed;
      Array.from(timers).forEach(([id,timer]) => {
        if (timers.has(id) && timer.deadline <= now) {timers.delete(id); timer.fn();}
      });
    }
  };
}

function legacy(record) {
  const {loadstart,loadedmetadata,playing,seeked,advancing} = record;
  return {loadstart,loadedmetadata,playing,seeked,advancing};
}

test('preserves original milestone values and separately tracks sustained clock playback', () => {
  const s = setup();
  const detach = s.track(50);
  assert.deepEqual(legacy(s.records[0]), {
    loadstart: null, loadedmetadata: null, playing: null, seeked: null, advancing: null
  });
  assert.equal(s.records[0].activationToAttach,50);
  s.fire('loadstart', 400);
  s.fire('loadedmetadata', 610);
  s.fire('timeupdate', 650, 0.3);
  assert.equal(s.records[0].advancing, null);
  s.fire('loadedmetadata', 670);
  s.fire('timeupdate', 690, 0);
  s.fire('playing', 710);
  s.fire('timeupdate', 830, 0.1);
  assert.equal(s.records[0].advancing, null);
  s.fire('timeupdate', 950, 0.25);
  assert.deepEqual(legacy(s.records[0]), {
    loadstart: 400, loadedmetadata: 610, playing: 710, seeked: null, advancing: 950
  });
  assert.equal(s.records[0].activationToAdvancing,1000);
  assert.equal(s.records[0].activationToMovingFrames,null);
  for (let i = 1; i <= 8; i++) s.fire('timeupdate',950+i*250,0.25+i*0.25);
  assert.equal(s.records[0].activationToSmoothClock,3000);
  // A short follow-up keeps watching the clock after the smooth milestone.
  assert.ok(s.listeners.has('timeupdate'));
  s.advance(17949);
  assert.ok(s.listeners.has('timeupdate'));
  s.advance(17950);
  assert.equal(s.listeners.size,0);
  assert.equal(s.records[0].activationToFirstClockStall,null);
  s.fire('seeked', 18150, 300);
  s.fire('playing', 18300, 300);
  assert.equal(s.records[0].seeked, null);
  assert.equal(s.records[0].playing, 710);
  detach();
});

test('excludes the initial resume seek from advancing presented frames', () => {
  const s = setup(true,true);
  const stop = s.track(50);
  stop.setResumeTarget(450);
  s.fire('loadstart', 10);
  s.fire('loadedmetadata', 300);
  s.fire('playing', 430);
  s.frame(432,0,1);
  s.frame(435,0.04,2);
  assert.equal(s.records[0].activationToFirstFrame,null);
  s.fire('seeking', 440);
  s.video.seeking = true;
  s.frame(500,450,3);
  s.fire('timeupdate', 505, 450);
  s.video.seeking = false;
  s.fire('timeupdate', 510, 450);
  assert.equal(s.records[0].advancing, null);
  s.fire('seeked', 550, 450);
  s.frame(560,450,4);
  s.frame(600,450.04,5);
  assert.equal(s.records[0].activationToFirstFrame,610);
  assert.equal(s.records[0].activationToMovingFrames,650);
  s.fire('timeupdate', 620, 450.1);
  assert.equal(s.records[0].advancing, null);
  s.fire('timeupdate', 800, 450.2);
  assert.equal(s.records[0].seeked, 550);
  assert.equal(s.records[0].advancing, 800);
  stop();
  assert.equal(s.frames.size,0);
});

test('requires advancement after playback resumes from buffering or pause', () => {
  const s = setup();
  s.track();
  s.fire('loadedmetadata',300);
  s.fire('playing', 400);
  s.fire('timeupdate', 500, 0.15);
  s.fire('waiting', 540);
  s.fire('timeupdate', 600, 0.3);
  s.fire('playing', 1300, 0.3);
  s.fire('timeupdate', 1400, 0.4);
  assert.equal(s.records[0].advancing, null);
  s.fire('pause', 1420);
  s.video.paused = true;
  s.fire('timeupdate', 1500, 0.5);
  s.video.paused = false;
  s.fire('playing', 1800, 0.5);
  s.fire('timeupdate', 1900, 0.6);
  assert.equal(s.records[0].advancing, null);
  s.fire('timeupdate', 2100, 0.75);
  assert.equal(s.records[0].playing, 400);
  assert.equal(s.records[0].advancing, 2100);
});

test('counts an immediate presentation stall and waits for a continuous two seconds', () => {
  const s = setup(true,true);
  s.track();
  s.fire('loadstart',10);
  s.fire('loadedmetadata',50);
  s.fire('playing',100);
  s.frame(110,0,1);
  s.frame(150,0.04,2);
  s.fire('timeupdate',350,0.24);
  s.frame(360,0.25,3);
  s.fire('waiting',400);
  s.fire('playing',1200,0.25);
  s.frame(1210,0.25,4);
  s.frame(1250,0.29,5);
  assert.equal(s.records[0].startupFrameStalls,1);
  assert.equal(s.records[0].startupFrameStallMs,850);
  assert.equal(s.records[0].activationToSmoothFrames,null);
  for (let i = 1; i <= 8; i++) {
    s.fire('timeupdate',1250+i*250,0.29+i*0.25);
    s.frame(1250+i*250,0.29+i*0.25,5+i);
  }
  assert.equal(s.records[0].activationToSmoothFrames,3250);
  assert.equal(s.records[0].activationToSmoothClock,null);
  s.fire('timeupdate',3500,2.54);
  assert.equal(s.records[0].activationToSmoothClock,3500);
  assert.equal(s.records[0].activationToMovingFrames,150);
  assert.equal(s.frames.size,0);
  s.advance(18500);
  assert.equal(s.listeners.size,0);
});

test('native frame callbacks that never fire or only deliver one frame keep the independent clock evidence', () => {
  for (const singleFrame of [false,true]) {
    const s = setup(true,true);
    s.track();
    s.fire('loadedmetadata',50);
    s.fire('playing',100);
    if (singleFrame) s.frame(130,0,1);
    for (let i = 0; i <= 9; i++) s.fire('timeupdate',150+i*250,i*0.25);
    assert.equal(s.records[0].activationToSmoothClock,2150);
    assert.equal(s.records[0].activationToFirstFrame,singleFrame ? 130 : null);
    assert.equal(s.records[0].activationToMovingFrames,null);
    assert.equal(s.records[0].activationToSmoothFrames,null);
    s.advance(4000);
    assert.ok(s.listeners.has('timeupdate'));
    s.advance(17200);
    assert.equal(s.frames.size,1);
    assert.ok(!s.listeners.has('timeupdate'));
    s.advance(45000);
    assert.equal(s.records[0].timedOut,0);
    s.advance(90000);
    assert.equal(s.listeners.size,0);
    assert.equal(s.frames.size,0);
    assert.equal(s.canceled.length,1);
    assert.equal(s.records[0].timedOut,1);
  }
});

test('a delayed first presented frame beyond the resume target remains valid after a healthy clock', () => {
  const s = setup(true,true);
  const stop = s.track();
  stop.setResumeTarget(120);
  s.fire('loadedmetadata',50);
  s.fire('seeking',65);
  s.fire('seeked',80,120);
  s.fire('playing',100,120);
  for (let i = 0; i <= 8; i++) s.fire('timeupdate',150+i*250,120+i*0.25);
  assert.equal(s.records[0].activationToSmoothClock,2150);
  assert.equal(s.records[0].activationToFirstFrame,null);
  s.advance(4800);
  assert.equal(s.frames.size,1);
  s.frame(5000,124.6,1);
  s.frame(5040,124.64,2);
  assert.equal(s.records[0].activationToFirstFrame,5000);
  assert.equal(s.records[0].activationToMovingFrames,5040);
  for (let i = 1; i <= 8; i++) s.frame(5040+i*250,124.64+i*0.25,2+i);
  assert.equal(s.records[0].activationToSmoothFrames,7040);
  s.advance(17200);
  assert.equal(s.listeners.size,0);
  assert.equal(s.frames.size,0);
  assert.equal(s.records[0].timedOut,0);
});

test('a bounded 90-second deadline cancels a silent frame callback and removes listeners', () => {
  const s = setup(true,true);
  s.track();
  assert.equal(s.frames.size,1);
  s.advance(89999);
  assert.equal(s.records[0].timedOut,0);
  assert.equal(s.frames.size,1);
  s.advance(90000);
  assert.equal(s.records[0].timedOut,1);
  assert.equal(s.frames.size,0);
  assert.equal(s.listeners.size,0);
});

test('keeps only eight records, including incomplete attempts, and detaches on navigation', () => {
  const s = setup(false);
  let elapsed = 0;
  for (let i = 0; i < 9; i++) {
    const detach = s.track();
    elapsed += 10 * (i + 1);
    s.fire('loadstart', elapsed);
    detach();
    detach();
  }
  assert.equal(s.listeners.size, 0);
  assert.equal(s.records.length, 8);
  assert.deepEqual(s.records.map(record => record.loadstart), [20, 30, 40, 50, 60, 70, 80, 90]);
  s.fire('loadedmetadata', 500);
  assert.ok(s.records.every(record => record.loadedmetadata === null));
  const detach = s.track();
  s.fire('loadstart', 625);
  assert.equal(s.records[7].loadstart, 125);
  assert.equal(s.records[7].advancing, null);
  assert.equal(s.records.length, 8);
  detach();
});

test('Play and Resume capture activation before opening the player or loading series metadata', () => {
  let stamp = 20, details;
  const routed = [], A = {
    startupNow: () => stamp, fmtDuration: () => '', toast() {},
    api(params, cb) {details = cb;}
  };
  const R = {go(name,params) {routed.push({name,params});}};
  const source = fs.readFileSync('app/js/screens.js','utf8').split('  A.playMovie = ')[1].split('  // ---------------------------------------------------------------- sol menü')[0];
  vm.runInNewContext('A.playMovie = ' + source,{A,R});
  A.playMovie({id:1,title:'Fixture',ext:'mp4'},true);
  assert.equal(routed[0].params.activation,20);
  stamp = 35;
  A.playSeries({id:2,title:'Fixture'},3);
  stamp = 1700;
  details(null,{episodes:{1:[{id:3,episode_num:1,container_extension:'mp4'}]}});
  assert.equal(routed[1].params.activation,35);
  assert.equal(routed[1].params.item.id,3);
});

test('a resume records metadata, seek, post-seek refill, first clock movement and the first clock stall from activation', () => {
  const s = setup();
  const stop = s.track(40);
  stop.setResumeTarget(300);
  const fresh = s.records[0];
  for (const key of ['activationToMetadata','activationToSeekStart','activationToSeekEnd','activationToPostSeekReady',
    'activationToPostSeekPlaying','activationToMovingClock','activationToFirstClockStall','activationToFirstClockStallEnd',
    'relayIndexFillStart','relayIndexFilled','relayResumeDemand','relayResumeAccepted','relayPreparedHit',
    'relayPreparedEnd','relayPreparedStall']) assert.equal(fresh[key], null, key);
  s.fire('loadstart', 10);
  s.fire('loadedmetadata', 4000);
  s.fire('playing', 4010);
  s.fire('canplay', 4020);
  s.fire('seeking', 4100);
  s.video.readyState = 1;
  s.fire('seeked', 6000, 300);
  s.video.readyState = 4;
  s.fire('seeking', 6050);
  s.fire('seeked', 6060, 300);
  s.fire('canplay', 8000);
  s.fire('playing', 8100, 300);
  s.fire('timeupdate', 8200, 300);
  s.fire('timeupdate', 8450, 300.25);
  s.fire('timeupdate', 8700, 300.5);
  s.fire('waiting', 8800);
  s.fire('playing', 11000, 300.5);
  s.fire('timeupdate', 11100, 300.6);
  s.fire('timeupdate', 11350, 300.85);
  const r = s.records[0];
  assert.equal(r.activationToMetadata, 4060);
  assert.equal(r.activationToSeekStart, 4160);
  assert.equal(r.activationToSeekEnd, 6060);
  assert.equal(r.activationToPostSeekReady, 8060);
  assert.equal(r.activationToPostSeekPlaying, 8160);
  assert.equal(r.activationToMovingClock, 8510);
  assert.equal(r.activationToFirstClockStall, 8860);
  assert.equal(r.activationToFirstClockStallEnd, 11410);
  assert.equal(r.startupClockStalls, 1);
  assert.equal(r.loadedmetadata, 4000);
  assert.equal(r.seeked, 6000);
  stop();
});

test('a seek that completes with buffered data counts as ready at the seek end', () => {
  const s = setup();
  s.track(100);
  s.fire('loadedmetadata', 900);
  s.fire('seeking', 1000);
  s.fire('seeked', 1200, 60);
  s.fire('canplay', 1300);
  assert.equal(s.records[0].activationToSeekEnd, 1200);
  assert.equal(s.records[0].activationToPostSeekReady, 1200);
  assert.equal(s.records[0].activationToPostSeekPlaying, null);
});

test('relay marks are allowlisted, kept once, may precede Play for a claimed warm-up and stop after 90 seconds', () => {
  const s = setup();
  s.fire('loadstart', 1000);
  s.track(900);
  const live = s.raw.at(-1);
  live.mark('indexFillStart', 120);
  live.mark('indexFilled', 950);
  live.mark('indexFilled', 990);
  live.mark('private', 1000);
  live.mark('hasOwnProperty', 1000);
  live.mark('resumeDemand', NaN);
  live.mark('resumeDemand', '1000');
  live.mark('resumeDemand', 100 + 900 + 90001);
  live.mark('preparedHit', 1000 + 2500);
  assert.deepEqual(Object.keys(live).filter(key => key === 'mark'), []);
  const r = s.records[0];
  assert.equal(r.relayIndexFillStart, -780);
  assert.equal(r.relayIndexFilled, 50);
  assert.equal(r.relayResumeDemand, null);
  assert.equal(r.relayPreparedHit, 2600);
  assert.equal(r.mark, undefined);
  s.advance(91000);
  assert.equal(s.records[0].timedOut, 1);
  live.mark('preparedEnd', 1000 + 89000);
  assert.equal(s.records[0].relayPreparedEnd, null);
});

test('relay attempts, delivery summaries and the attached source are bounded, allowlisted and stop after 90 seconds', () => {
  const s = setup();
  s.fire('loadstart', 1000);
  s.track(1000);
  const live = s.raw.at(-1);
  // A first subscription that timed out after 6 s, then a retry.
  live.attempt('attempt', 1100);
  live.attempt('timeout', 7100);
  live.attempt('attempt', 7100);
  live.attempt('private', 7200);
  live.attempt('attempt', NaN);
  live.mark('attempt', 7300);
  live.mark('request', 7100);
  live.mark('ready', 8700);
  live.mark('indexServeStart', 9000);
  live.mark('refillDemand', 30000);
  live.delivery('index', {reads:8, browserReads:1, fullHit:0, durationMs:420, bytes:1048600, cacheBytes:65536,
    upstreamBytes:983064, requests:7, waitMs:30, maxWaitMs:9, drainMs:0, gapMs:280, maxGapMs:41,
    title:'Fixture', url:'http://example.invalid/', waitingSince:5});
  live.delivery('index', {reads:1});
  // firstByte is no longer a field: an omitted firstByteMs means no byte.
  live.delivery('refill', {crossed:1, bytes:-1, gapMs:1.5, firstByte:1, windowMs:'20000', complete:2 ** 53, startMs:3,
    failed:0, windowElapsed:1, responseWaitMs:12});
  live.delivery('__proto__', {reads:1});
  live.delivery('constructor', {reads:1});
  const r = s.records[0];
  assert.equal(r.relayAttempts, 2);
  assert.equal(r.relayTimeouts, 1);
  assert.equal(r.relayFirstRequest, 100);
  assert.equal(r.relayRetryRequest, 6100);
  assert.equal(r.relayFirstFailure, 6100);
  // Request and ready stay with the successful subscription.
  assert.equal(r.relayRequest, 6100);
  assert.equal(r.relayReady, 7700);
  assert.equal(r.relayIndexServeStart, 8000);
  assert.equal(r.relayRefillDemand, 29000);
  assert.deepEqual(r.relayIndexDelivery, {reads:8, browserReads:1, fullHit:0, durationMs:420, bytes:1048600, cacheBytes:65536,
    upstreamBytes:983064, requests:7, waitMs:30, maxWaitMs:9, drainMs:0, gapMs:280, maxGapMs:41});
  assert.deepEqual(r.relayRefill, {crossed:1, startMs:3, responseWaitMs:12, failed:0, windowElapsed:1});
  assert.equal(r.relayClaimed, 0);
  assert.equal(r.activationToSourceAttach, null);
  ['attempt', 'delivery', 'mark'].forEach(name => assert.equal(Object.keys(live).includes(name), false));
  s.advance(91000);
  live.attempt('attempt', 1000 + 89000);
  live.attempt('claim', 1000 + 1000);
  assert.equal(s.records[0].relayAttempts, 2);
  assert.equal(s.records[0].relayClaimed, 0);
});

test('the attached source is recorded once, relay or direct, and not after detach', () => {
  const s = setup();
  const stop = s.track(100);
  s.fire('loadstart', 400);
  stop.sourceAttached(false);
  s.fire('loadstart', 700);
  stop.sourceAttached(true);
  assert.equal(s.records[0].activationToSourceAttach, 400);
  assert.equal(s.records[0].sourceRelay, 0);
  const next = s.track(800);
  next();
  next.sourceAttached(true);
  assert.equal(s.records[1].activationToSourceAttach, null);
  assert.equal(s.records[1].sourceRelay, null);
});

function moving(s, from, to, position) {
  for (let t = from; t <= to; t += 250, position += 0.25) s.fire('timeupdate', t, position);
  return position - 0.25;
}

test('a follow-up after the smooth clock captures a C3-like stall about 2.3 s after first motion', () => {
  const s = setup();
  s.track(100);
  s.fire('loadedmetadata', 1000);
  s.fire('playing', 4900, 0);
  let position = moving(s, 4950, 7200, 0);
  const r0 = s.records[0];
  assert.equal(r0.activationToMovingClock, 5200);
  assert.equal(r0.activationToSmoothClock, 6950);
  assert.ok(s.listeners.has('timeupdate'));
  s.fire('waiting', 7500);
  s.fire('timeupdate', 7750, position);
  s.fire('playing', 12600, position);
  position = moving(s, 12700, 13200, position);
  // A second stall in the follow-up never pairs with the first.
  s.fire('waiting', 13500);
  s.fire('playing', 14000, position);
  moving(s, 14100, 14600, position);
  const r = s.records[0];
  assert.equal(r.activationToFirstClockStall, 7500);
  assert.equal(r.activationToFirstClockStallEnd, 12950);
  assert.equal(r.activationToSmoothClock, 6950);
  assert.equal(r.activationToAdvancing, 5200);
  assert.equal(r.startupClockStalls, 0);
  assert.equal(r.startupClockStallMs, 0);
  assert.equal(r.timedOut, 0);
  s.advance(21949);
  assert.ok(s.listeners.has('timeupdate'));
  s.advance(21950);
  assert.equal(s.listeners.size, 0);
  assert.equal(s.records[0].timedOut, 0);
});

test('a delayed callback whose media advance kept pace is not the first clock stall, but a real shortfall is', () => {
  const s = setup();
  s.track(100);
  s.fire('loadedmetadata', 1000);
  s.fire('playing', 4900, 0);
  let position = moving(s, 4950, 5450, 0);
  // Before smooth: a 1 s late callback with 1 s of media keeps the legacy
  // gap count and smooth-run reset, but is not the first clock stall.
  s.fire('timeupdate', 6450, position + 1);
  position = moving(s, 6700, 8700, position + 1.25);
  let r = s.records[0];
  assert.equal(r.activationToSmoothClock, 8450);
  assert.equal(r.startupClockStalls, 1);
  assert.equal(r.startupClockStallMs, 1000);
  assert.equal(r.activationToFirstClockStall, null);
  // After smooth: the same delay, and 2 s of media in 1 s at double rate.
  s.fire('timeupdate', 9700, position += 1);
  s.video.playbackRate = 2;
  s.fire('timeupdate', 10700, position += 2);
  s.video.playbackRate = 1;
  assert.equal(s.records[0].activationToFirstClockStall, null);
  // A genuine stall: 2 s of wall time but only 0.5 s of media.
  s.fire('timeupdate', 12700, position += 0.5);
  moving(s, 12950, 13450, position + 0.25);
  r = s.records[0];
  assert.equal(r.activationToFirstClockStall, 10700);
  assert.equal(r.activationToFirstClockStallEnd, 12700);
  assert.equal(r.activationToSmoothClock, 8450);
  assert.equal(r.startupClockStalls, 1);
  assert.equal(r.startupClockStallMs, 1000);
});

test('the first clock stall end stays null after a pause, a detach or the follow-up limit', () => {
  // Paused while stalled: a later stall's recovery is not paired with it.
  const paused = setup();
  paused.track(100);
  paused.fire('loadedmetadata', 100);
  paused.fire('playing', 200, 0);
  let position = moving(paused, 250, 750, 0);
  paused.fire('waiting', 800);
  paused.fire('pause', 1500);
  paused.fire('playing', 3000, position);
  position = moving(paused, 3100, 3600, position);
  paused.fire('waiting', 3700);
  paused.fire('playing', 4500, position);
  moving(paused, 4600, 5100, position);
  let r = paused.records[0];
  assert.equal(r.activationToFirstClockStall, 800);
  assert.equal(r.activationToFirstClockStallEnd, null);
  assert.equal(r.startupClockStalls, 2);
  assert.equal(r.startupClockStallMs, 700 + 1150);

  // Detached while stalled.
  const left = setup();
  const stop = left.track(100);
  left.fire('loadedmetadata', 100);
  left.fire('playing', 200, 0);
  moving(left, 250, 750, 0);
  left.fire('waiting', 800);
  left.advance(2000);
  stop();
  r = left.records[0];
  assert.equal(r.activationToFirstClockStall, 800);
  assert.equal(r.activationToFirstClockStallEnd, null);
  assert.equal(r.startupClockStallMs, 1200);
  assert.equal(left.listeners.size, 0);

  // Still stalled when the follow-up ends.
  const late = setup();
  late.track(100);
  late.fire('loadedmetadata', 100);
  late.fire('playing', 200, 0);
  position = moving(late, 250, 2500, 0);
  assert.equal(late.records[0].activationToSmoothClock, 2250);
  late.fire('waiting', 10000);
  late.advance(17250);
  assert.equal(late.listeners.size, 0);
  late.fire('playing', 17400, position);
  r = late.records[0];
  assert.equal(r.activationToFirstClockStall, 10000);
  assert.equal(r.activationToFirstClockStallEnd, null);
  assert.equal(r.startupClockStalls, 0);
  assert.equal(r.timedOut, 0);
});

test('the 90 s limit runs from activation and a late timer cannot admit later observations', () => {
  const s = setup();
  // Activated 5 s before the tracker attached.
  s.track(-4900);
  assert.equal(s.records[0].activationToAttach, 5000);
  s.fire('loadedmetadata', 85000);
  assert.equal(s.records[0].activationToMetadata, 90000);
  // The timer is due at 85000 but has not fired yet.
  s.fire('playing', 85001, 10);
  assert.equal(s.records[0].timedOut, 1);
  assert.equal(s.records[0].playing, null);
  assert.equal(s.listeners.size, 0);
  s.raw.at(-1).mark('ready', 100 + 85001);
  assert.equal(s.records[0].relayReady, null);
});

test('a reload closes the first stall unobserved, starts none and never pairs it with movement from the next load', () => {
  const s = setup();
  s.track(100);
  s.fire('loadedmetadata', 100);
  s.fire('playing', 200, 0);
  let position = moving(s, 250, 750, 0);
  s.fire('waiting', 800);
  s.fire('loadstart', 1500);
  s.fire('loadedmetadata', 1600);
  s.fire('playing', 1700, position);
  moving(s, 1800, 2300, position);
  let r = s.records[0];
  assert.equal(r.activationToFirstClockStall, 800);
  assert.equal(r.activationToFirstClockStallEnd, null);
  assert.equal(r.startupClockStalls, 1);
  assert.equal(r.startupClockStallMs, 700);

  // A reload while the clock moves is not itself a stall.
  const m = setup();
  m.track(100);
  m.fire('loadedmetadata', 100);
  m.fire('playing', 200, 0);
  position = moving(m, 250, 750, 0);
  m.fire('loadstart', 800);
  m.fire('loadedmetadata', 900);
  m.fire('playing', 1000, position);
  moving(m, 1100, 1600, position);
  r = m.records[0];
  assert.equal(r.activationToFirstClockStall, null);
  assert.equal(r.startupClockStalls, 0);
  assert.equal(r.startupClockStallMs, 0);
});

test('callbacks after the follow-up window cannot mark a stall before its delayed timer fires', () => {
  const s = setup();
  s.track(100);
  s.fire('loadedmetadata', 100);
  s.fire('playing', 200, 0);
  const position = moving(s, 250, 2500, 0);
  assert.equal(s.records[0].activationToSmoothClock, 2250);
  // The follow-up ends at 17250; its timer has not fired yet.
  s.fire('waiting', 18000);
  assert.equal(s.listeners.size, 0);
  s.fire('playing', 19000, position);
  s.fire('timeupdate', 19250, position + 0.25);
  const r = s.records[0];
  assert.equal(r.activationToFirstClockStall, null);
  assert.equal(r.startupClockStalls, 0);
  assert.equal(r.timedOut, 0);
});

test('stall time on a late timeout or detach stops at the 90 s limit for frames and clock', () => {
  for (const late of ['timer', 'detach']) {
    const s = setup(true, true);
    const stop = s.track(100);
    s.fire('loadedmetadata', 100);
    s.fire('playing', 200, 0);
    for (let t = 250, p = 0; t <= 750; t += 250, p += 0.25) { s.fire('timeupdate', t, p); s.frame(t, p, t); }
    s.fire('waiting', 1000);
    // Without the clamp a timer delayed to 96200 counted 95200 ms of stall.
    if (late === 'timer') s.advance(96200);
    else { s.fire('none', 96200); stop(); }
    const r = s.records[0];
    assert.equal(r.startupClockStallMs, 89000, late);
    assert.equal(r.startupFrameStallMs, 89000, late);
    assert.equal(r.startupClockStalls, 1, late);
    assert.equal(r.startupFrameStalls, 1, late);
    assert.equal(s.listeners.size, 0, late);
  }
});
