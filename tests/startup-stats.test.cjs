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
  assert.equal(s.listeners.size,0);
  s.fire('seeked', 3150, 300);
  s.fire('playing', 3300, 300);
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
    assert.equal(s.frames.size,1);
    assert.ok(!s.listeners.has('timeupdate'));
    s.advance(45000);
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
  assert.equal(s.listeners.size,0);
  assert.equal(s.frames.size,0);
  assert.equal(s.records[0].timedOut,0);
});

test('a bounded deadline cancels a silent frame callback and removes listeners', () => {
  const s = setup(true,true);
  s.track();
  assert.equal(s.frames.size,1);
  s.advance(45000);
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
