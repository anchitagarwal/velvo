const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function setup(paused = false) {
  let now = 0, time = 100, timer;
  const seeks = [], frame = {}, label = {};
  const App = {fmtTime: String};
  vm.runInNewContext(fs.readFileSync('app/js/scrub.js','utf8'), {
    App, Date:{now:()=>now},
    setTimeout(fn, delay) { timer = {fn, delay}; },
    clearTimeout() { timer = null; }
  });
  function element() {
    const classes = new Set();
    return {style:{}, classList:{add:k=>classes.add(k), remove:k=>classes.delete(k), contains:k=>classes.has(k)}};
  }
  const video = Object.assign(element(), {paused, duration:7200,
    pause(){this.paused=true;}, play(){this.paused=false;}});
  Object.defineProperty(video, 'currentTime', {get:()=>time, set:x=>{seeks.push(x);time=x;}});
  const panel = element();
  panel.querySelector = k=>k==='.frame-time' ? frame : label;
  const scrub = App.createScrubber(video,panel,()=>{});
  return {video, panel, frame, label, scrub, seeks,
    step(ms,dir=1){now=ms;scrub.step(dir,dir===1?39:37);},
    settle(){if(timer)timer.fn();}};
}

test('quick taps coalesce and wait for confirmation',()=>{
  const s=setup();
  for(let i=0;i<10;i++){s.step(i*200);s.scrub.release(39);}
  assert.deepEqual(s.seeks,[]);
  assert.equal(s.video.paused,true);
  s.settle();
  assert.equal(s.scrub.pending(),true);
  s.scrub.finish();
  assert.equal(s.video.paused,false);
  assert.deepEqual(s.seeks,[200]);
});
test('hold advances in tiers, throttles frames, then resumes full screen at destination',()=>{
  const s=setup();
  for(let t=0;t<=5200;t+=100)s.step(t);
  assert.match(s.label.textContent,/\+2m/);
  assert.equal(s.video.paused,true);
  assert.equal(s.video.classList.contains('scrubbing'),true);
  assert.equal(s.seeks.length,4);
  const to=s.scrub.destination();
  s.scrub.release(39); s.settle();
  assert.equal(s.video.paused,true);
  s.scrub.finish();
  assert.equal(s.video.currentTime,to);
  assert.equal(s.video.paused,false);
  assert.equal(s.video.classList.contains('scrubbing'),false);
  assert.equal(s.panel.classList.contains('hidden'),true);
});
test('reversal resets speed, pending native seeks suppress extra samples, paused stays paused',()=>{
  const s=setup(true);
  s.step(0);s.step(500);s.video.seeking=true;
  for(let t=1000;t<=3000;t+=500)s.step(t);
  assert.deepEqual(s.seeks,[120]);
  const target=s.scrub.destination();
  s.step(3100,-1);
  assert.equal(s.scrub.destination(),target-10);
  s.settle();
  assert.equal(s.video.paused,true);
  s.scrub.cancel();
  assert.equal(s.video.currentTime,100);
  assert.equal(s.video.paused,true);
});
test('bounds and teardown protect the next episode from stale callbacks',()=>{
  const s=setup();
  s.video.duration=110;
  s.step(0);s.step(500);
  assert.equal(s.scrub.destination(),107);
  for(let t=600;t<=3000;t+=400)s.step(t,-1);
  assert.equal(s.scrub.destination(),0);
  const count=s.seeks.length;
  s.scrub.reset();s.settle();
  assert.equal(s.seeks.length,count);
  assert.equal(s.scrub.pending(),false);
});
test('Back restores the original position and playback after multiple previews',()=>{
 const s=setup();
 s.step(0);s.scrub.release(39);s.settle();
 s.step(900);s.scrub.release(39);s.settle();
 assert.equal(s.video.currentTime,120);
 assert.equal(s.video.paused,true);
 s.scrub.cancel();
 assert.equal(s.video.currentTime,100);
 assert.equal(s.video.paused,false);
 assert.equal(s.scrub.pending(),false);
});

// The rest runs on a fake clock and a decoder with real seek durations.
const {createSim, source, sweeps, runCase, LANDINGS, FF, RW} = require('./scrub-fixture.cjs');
const times = s => s.seeks.map(seek => seek.at);

test('holding reaches five-minute steps at eight seconds in both directions, with labels',()=>{
  for (const [code, sign] of [[FF, 1], [RW, -1]]) {
    const s = createSim({at:50000, duration:100000}), seen = [];
    let last = 50000;
    s.down(code);
    for (let t = 500; t <= 9500; t += 100) {
      s.until(t).down(code);
      const moved = (s.scrub.destination() - last) * sign;
      if (seen.length === 0 || moved) seen.push([t, moved, s.label.textContent.split('   ')[1]]);
      last = s.scrub.destination();
    }
    seen.shift();                       // includes the press itself
    const mark = sign > 0 ? '+' : '−';
    for (const [t, moved, label] of seen) {
      const [size, text] = t >= 8000 ? [300, '5m'] : t >= 5000 ? [120, '2m'] : t >= 2500 ? [60, '1m'] : t >= 1000 ? [30, '30s'] : [10, '10s'];
      assert.deepEqual([t, moved, label], [t, size, mark + text]);
    }
    assert.ok(seen.some(([t]) => t === 8000), 'a step lands exactly on the threshold');
  }
  const early = createSim({at:50000, duration:100000}).hold(7600);
  early.wait(399).down();
  assert.match(early.label.textContent, /\+2m$/);
});

test('release, reversal and a gap in repeats all return the five-minute hold to ten seconds',()=>{
  const start = () => { const s = createSim({at:50000, duration:100000}).hold(9000); assert.match(s.label.textContent, /\+5m$/); return s; };
  const moved = (s, code) => { const from = s.scrub.destination(); s.down(code); return s.scrub.destination() - from; };
  let s = start(); s.up().wait(50);
  assert.equal(moved(s, FF), 10);
  assert.match(s.label.textContent, /\+10s$/);
  s = start();
  assert.equal(moved(s, RW), -10);
  assert.match(s.label.textContent, /−10s$/);
  s = start(); s.wait(750);
  assert.equal(moved(s, FF), 10);
});

test('five-minute steps stop at both ends, and a bound the decoder misses is asked for twice at most',()=>{
  for (const [code, end, land] of [[FF, 19997, LANDINGS.early], [RW, 0, LANDINGS.late]]) {
    const s = createSim({at:10000, duration:20000, land}).hold(20000, code);
    const atBound = () => s.seeks.filter(seek => seek.to === end).length;
    assert.equal(s.scrub.destination(), end);
    assert.equal(atBound(), 2);
    s.hold(6000, code).up(code).wait(5000);   // repeats go on: still the same hold
    assert.equal(atBound(), 2);
    assert.equal(s.seeks[s.seeks.length - 1].to, end);
    s.hold(6000, code).up(code).wait(5000);   // a new hold may ask twice again
    assert.equal(atBound(), 4);
  }
});

test('a hold samples the picture every 1.5 seconds with one seek and one timer at a time',()=>{
  const s = createSim().hold(8300);
  // The press settles at 350 ms, before key repeat starts.
  assert.deepEqual(times(s), [350, 2000, 3500, 5000, 6500, 8000]);
  s.up().wait(5000);
  assert.equal(s.peakTimers, 1);
  assert.equal(s.seeks.some(seek => seek.concurrent), false);
});

test('exact seeks keep the original schedule, and seeked alone never settles',()=>{
  const cases = [
    ['busy decoder, checked every 250 ms', 700, s => s.hold(3800).up(), [350, 2000, 3500, 4230]],
    ['idle before a short hold settles', 400, s => s.hold(600).up(), [350, 780]],
    ['no keyup', 700, s => s.hold(3800), [350, 2000, 3500, 4400]],
    ['late keyup', 700, s => s.hold(3800).until(4190).up(), [350, 2000, 3500, 4370]],
    ['late keyup, then a tap', 700, s => s.hold(3800).until(4190).up().until(4250).tap(), [350, 2000, 3500, 4510]],
    ['tap after a hold', 100, s => s.hold(3000).up().wait(120).tap(), [350, 2000, 3380]],
    ['tap over a second after a hold', 1900, s => s.hold(9280).up().until(10550).tap(), [350, 2300, 4400, 6500, 8600, 10810]],
    ['sparse repeats', 1600, s => s.hold(5600, FF, {repeat:500}).up(), [350, 2000, 3850, 5500]],
    ['rapid taps', 100, s => { for (let i = 0; i < 6; i++) s.tap(FF, 60).wait(110); }, [1090]],
    ['spaced taps, slow decoder', 1900, s => { for (let i = 0; i < 5; i++) s.until(i * 540).tap(); }, [260, 2420]]
  ];
  for (const [name, delay, play, expected] of cases) {
    for (const events of [true, false]) {
      const s = createSim({latency:() => delay, events});
      play(s); s.wait(10000);
      assert.deepEqual(times(s), expected, name);
      assert.equal(s.video.currentTime, s.scrub.destination(), name);
      assert.deepEqual([s.timers, s.peakTimers, s.seeks.some(seek => seek.concurrent)], [0, 1, false], name);
    }
  }
});

test('a missed or ignored preview is retried once, at the next existing settle or hold sample',()=>{
  for (const land of [LANDINGS['first early'], LANDINGS['first ignored']]) {
    const press = createSim({land}).down().until(500).up().wait(5000);
    assert.deepEqual(times(press), [350, 680]);
    assert.equal(press.video.currentTime, 3610);
    // Released while the first seek runs until 1050: checks at 860 and 1110.
    const slow = createSim({land, latency:() => 700}).down().until(680).up().wait(5000);
    assert.deepEqual(times(slow), [350, 1110]);
    assert.equal(slow.video.currentTime, 3610);
    const bound = createSim({at:7190, land}).hold(6000).up().wait(5000);
    assert.deepEqual(times(bound), [350, 2000]);
    assert.equal(bound.video.currentTime, 7197);
  }
});

test('a target missed twice is left alone; new targets, OK and Back still seek',()=>{
  for (const land of [LANDINGS.early, LANDINGS.ignored]) {
    for (const action of ['finish', 'cancel']) {
      const s = createSim({at:7190, land}).hold(9000).up().wait(5000);
      for (let i = 0; i < 5; i++) s.scrub.ready();
      s.wait(5000);
      assert.deepEqual(s.seeks.map(seek => [seek.at, seek.to]), [[350, 7197], [2000, 7197]]);
      assert.equal(s.timers, 0);
      s.tap(RW).wait(5000);             // a new target is a new request
      assert.deepEqual(s.seeks.slice(2).map(seek => seek.to), [7187]);
      const moved = Math.abs(s.video.currentTime - 7190) > 0.1;
      s.scrub[action](); s.wait(5000);
      assert.deepEqual(s.seeks.slice(3).map(seek => seek.to), action === 'finish' ? [7187] : moved ? [7190] : []);
      assert.equal(s.video.paused, false);
    }
  }
});

test('the two-request limit is per hold: a later tap at the bound asks again',()=>{
  const s = createSim({at:7190, land:(to, from, index) => index < 2 ? 7193 : to}).hold(2200).up().wait(500);
  assert.deepEqual(times(s), [350, 2000]);
  assert.equal(s.video.currentTime, 7193);
  s.tap().wait(5000);
  assert.deepEqual(times(s), [350, 2000, 2960]);
  assert.equal(s.video.currentTime, 7197);
});

test('OK and Back during a preview seek replace it with the exact place',()=>{
  for (const [action, to] of [['finish', 3630], ['cancel', 3600]]) {
    for (const paused of [false, true]) {
      // The 3610 preview runs from 350 to 1050; the hold has reached 3630.
      const s = createSim({latency:() => 700, paused}).hold(950);
      assert.equal(s.video.seeking, true);
      s.scrub[action]();
      assert.equal(s.timers, 0);
      s.up().wait(5000);
      s.scrub.ready();
      assert.deepEqual(s.seeks.map(seek => [seek.at, seek.to]), [[350, 3610], [950, to]]);
      assert.equal(s.video.currentTime, to);
      assert.equal(s.video.paused, action === 'cancel' && paused);
    }
  }
});

test('OK, Back and reset while a target waits leave nothing for a late seeked or timer',()=>{
  for (const action of ['finish', 'cancel', 'reset']) {
    for (const paused of [false, true]) {
      // Released at 3600; seeked at 4600; the next check would be at 4780.
      const s = createSim({latency:() => 2000, paused}).hold(3600).up().until(4601);
      const target = s.scrub.destination();
      assert.deepEqual(times(s), [350, 2600]);
      assert.equal(s.scrub.origin(), 3600);
      s.scrub[action]();
      assert.equal(s.scrub.pending(), false);
      assert.equal(s.timers, 0);
      s.wait(5000);
      s.scrub.ready();
      const to = {finish:[target], cancel:[3600], reset:[]}[action];
      assert.deepEqual(s.seeks.slice(2).map(seek => [seek.to, seek.concurrent]), to.map(x => [x, false]));
      if (to.length) assert.equal(s.video.currentTime, to[0]);
      // OK plays; Back returns to how it was; reset leaves playback to the player.
      assert.equal(s.video.paused, action === 'finish' ? false : action === 'cancel' ? paused : true);
    }
  }
});

test('a target reused after Back, or in the next scrub, is asked for again',()=>{
  const s = createSim({land:LANDINGS.early}).tap().wait(1000);
  s.scrub.cancel(); s.wait(1000);
  s.video.currentTime = 3604; s.wait(1000);   // back on 3600 exactly
  s.tap().wait(1000);
  assert.deepEqual(s.seeks.map(seek => seek.to), [3610, 3600, 3604, 3610]);
});

test('every benchmark case ends idle with one seek and one timer at a time, exactly on target when seeks are exact',()=>{
  const code = source();
  for (const [name, cases] of Object.entries(sweeps())) {
    for (const c of cases) {
      const m = runCase(code, c);
      assert.deepEqual([m.idle, m.concurrent, m.peakTimers], [true, 0, 1], name + JSON.stringify(c));
      // A press shorter than 350 ms settles only once, so it has no retry.
      if (!c.land || /^first/.test(c.land) && c.press >= 350) assert.equal(m.reached, true, name + JSON.stringify(c));
    }
  }
});

// The real player forwards seeked. Its other parts are stubbed.
function withPlayer(options, saved) {
  const s = createSim(options), events = {}, writes = [], timers = [];
  const App = s.App;
  Object.assign(App, {screens:{}, prefs:{}, log() {}, toast() {}, creds:{}, profileId:'p1', esc:x => x,
    progress:{get:() => saved, put:(key, value) => writes.push([key, value.t])}, store:{get:(key, fallback) => fallback, set() {}},
    streamUrl:() => 'fixture', isM3U:() => false, focus:{cur:null, set() {}}, router:{top:() => ({name:'player'}), back() {}}});
  const code = fs.readFileSync('app/js/player.js', 'utf8').replace('}(App));',
    'updateBar=labels=armHide=applyPrefs=showControls=function(){};App.__test={load:load,bind:bindVideo,save:saveProgress,finish:finishScrub,P:P};}(App));');
  vm.runInNewContext(code, {App, window:{}, document:{removeEventListener() {}}, Date:{now:() => s.now},
    setTimeout(fn) { return timers.push(fn); }, clearTimeout() {}, setInterval() {}, clearInterval() {}});
  App.probe = (url, ext, cb) => { cb({status:'yok', audio:[], subs:[]}); return () => {}; };
  const {P, bind, load} = App.__test, node = () => ({classList:{add() {}, remove() {}, contains:() => false}});
  Object.assign(s.video, {readyState:4, load() {}, removeAttribute() {}, addEventListener(name, fn) { events[name] = fn; }});
  Object.assign(P, {v:s.video, scrub:s.scrub, title:{}, sub:{}, spin:node(), pauseIcon:node(), bottom:node()});
  s.onseeked = () => events.seeked();
  bind(s.video);
  load({kind:'movie', id:1, title:'Fixture', ext:'mp4', resume:true});
  return Object.assign(s, {P, events, writes, save:App.__test.save, finishScrub:App.__test.finish});
}

test('in the player, a preview during the resume seek waits for it and never replaces the saved place',()=>{
  for (const [play, at, to] of [[s => s.hold(800).up(), 2230, 3030], [s => s.tap(), 2010, 3010]]) {
    const s = withPlayer({at:0, latency:() => 2000}, {t:3000, dur:7200});
    s.events.loadedmetadata();          // resume seek to 3000, done at 2000
    play(s);
    assert.equal(s.scrub.origin(), 3000);
    s.wait(5000);
    assert.deepEqual(s.seeks.map(seek => [seek.at, seek.to, seek.concurrent]), [[0, 3000, false], [at, to, false]]);
    s.save(false); s.save(true);
    assert.deepEqual(s.writes, [], 'the pending resume protects the saved place');
    s.finishScrub(true); s.wait(5000);
    assert.equal(s.video.currentTime, 3000);
    assert.equal(s.P.resumeAttempt.target, 3000);
    assert.equal(s.video.paused, false);

    s.P.resumeAttempt = null;           // resume verified; later preview
    play(s); s.wait(5000);
    assert.equal(s.video.currentTime, to);
    s.save(false);
    assert.deepEqual(s.writes, []);
    s.save(true);                       // exit during a preview saves the origin
    assert.deepEqual(s.writes, [['m1', 3000]]);
  }
});
