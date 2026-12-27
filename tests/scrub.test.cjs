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
const {createSim, source, sweeps, followUps, lateInputs, runCase, LANDINGS, FF, RW} = require('./scrub-fixture.cjs');
const {analyze, spread, openPage} = require('./scrub-frames.cjs');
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

// An earlier settle after a release fails here: the next input can come in the
// time it saves. node tests/scrub-fixture.cjs --candidate <name>.
test('a tap, OK or Back just before the settle after a hold costs no extra seek, buffered or not',()=>{
  for (const buffered of [[[0, 7200]], []]) {
    for (const gap of [5, 60, 85, 120, 175, 179]) {
      for (const code of [FF, RW]) {
        const held = () => createSim({buffered}).hold(3000, code).up(code).wait(gap);
        let s = held(); const target = s.scrub.destination();
        assert.deepEqual(times(s), [350, 2000], 'the held target still waits');
        s.tap(FF).wait(5000);
        assert.deepEqual(s.seeks.slice(2).map(seek => [seek.at, seek.to]), [[3260 + gap, target + 10]]);
        s = held(); s.act('finish'); s.wait(5000);
        assert.deepEqual(s.seeks.slice(2).map(seek => [seek.at, seek.to]), [[3000 + gap, target]]);
        s = held(); s.act('cancel'); s.wait(5000);
        assert.deepEqual(s.seeks.slice(2).map(seek => [seek.at, seek.to, seek.concurrent]), [[3000 + gap, 3600, false]]);
      }
    }
  }
});

test('a tap or Back between a slow seek ending and the next check costs no extra seek',()=>{
  // Released at 3800 during a seek that ends at 4200; checked at 3980 and 4230.
  const held = () => createSim({latency:() => 700}).hold(3800).up().until(4215);
  let s = held(); const target = s.scrub.destination();
  assert.equal(s.video.seeking, false);
  s.tap().wait(5000);
  assert.deepEqual(s.seeks.slice(3).map(seek => [seek.at, seek.to]), [[4475, target + 10]]);
  s = held(); s.act('cancel'); s.wait(5000);
  assert.deepEqual(s.seeks.slice(3).map(seek => [seek.at, seek.to, seek.concurrent]), [[4215, 3600, false]]);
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
  // OK and Back may replace a running preview; nothing else does.
  for (const [name, cases] of [...Object.entries(followUps()), ...Object.entries(lateInputs())]) {
    for (const c of cases) {
      const m = runCase(code, c);
      assert.deepEqual([m.idle, m.reached, m.peakTimers, m.concurrent <= (c.act ? 1 : 0)], [true, true, 1, true], name + JSON.stringify(c));
    }
  }
});

test('the Chrome frame harness reports unknown when the destination was never requested',()=>{
  const frame = (at, mediaTime, number = mediaTime * 24) => ({at, mediaTime, number});
  const preview = {at:350, to:610, covered:true, replaces:false, seeked:390}, final = {at:3180, to:700, covered:false, replaces:false, seeked:3220};
  const trial = {pressed:0, last:3000, origin:600, wanted:700, cancelled:false, seeks:[preview, final], frames:[frame(400, 610), frame(3230, 700)]};
  const unknown = {seek:null, seeked:null, frame:null}, first = {seek:350, seeked:390, frame:400};
  let r = analyze(trial);
  assert.deepEqual([r.onTarget, r.covered, r.first, r.final], [true, 1, first, {seek:180, seeked:220, frame:230}]);
  // Only the preview was requested, even if the destination's frame turned up.
  for (const frames of [[frame(400, 610)], trial.frames]) {
    r = analyze({...trial, seeks:[preview], frames});
    assert.deepEqual([r.onTarget, r.first, r.final], [false, first, unknown]);
  }
  r = analyze({...trial, seeks:[preview, {...final, to:690}], frames:[frame(400, 610), frame(3230, 690)]});
  assert.deepEqual([r.onTarget, r.final], [false, unknown], 'a wrong last target');
  r = analyze({...trial, wanted:610, cancelled:true, seeks:[preview], frames:[frame(400, 610)]});
  assert.deepEqual([r.onTarget, r.final], [false, unknown], 'Back must return to the origin');
  r = analyze({...trial, seeks:[], frames:[]});
  assert.deepEqual([r.seeks, r.onTarget, r.first, r.final], [0, false, unknown, unknown]);
  // Requested, but its frame is missing, too early or carries another number.
  for (const frames of [[frame(400, 610)], [frame(3100, 700)], [frame(3230, 700, 1)]]) {
    r = analyze({...trial, frames});
    assert.deepEqual([r.onTarget, r.final], [true, {seek:180, seeked:220, frame:null}]);
  }
  // An early preview of the destination that OK kept is a real final frame.
  r = analyze({...trial, last:3300});
  assert.deepEqual(r.final, {seek:-120, seeked:-80, frame:-70});
  assert.equal(spread([40, 10, 20, 30]), '25 [10–40]');
  assert.equal(spread([30, null, 10]), '20 [10–30], 1 unknown');
  assert.equal(spread([30, 10, 11]), '11 [10–30]');
  assert.equal(spread([null, null]), 'unknown');
});

test('the Chrome frame harness waits for its own document and retries only a replaced context',async()=>{
  // Each probe runs in the next scripted document, or fails with that error.
  const open = async (...steps) => {
    let probes = 0;
    await openPage({async send(method, {expression}) {
      if (method === 'Target.createTarget') return {targetId:'t'};
      if (method === 'Target.attachToTarget') return {sessionId:'s'};
      if (method !== 'Runtime.evaluate') return {};
      const step = steps[probes++];
      if (typeof step === 'string') throw new Error(step);
      const [URL, video] = step;
      return {result:{value:vm.runInNewContext(expression, {document:{URL, querySelector:() => video}})}};
    }}, 'file:///page.html');
    return probes;
  };
  const ready = ['file:///page.html', {readyState:4}];
  assert.equal(await open(['about:blank', {readyState:4}], 'Execution context was destroyed.', ['file:///page.html', null],
    ['file:///page.html', {readyState:1}], ready), 5);
  await assert.rejects(open(['file:///page.html', {readyState:0, error:{}}], ready), /refused the clip/);
  await assert.rejects(open('Chrome exited', ready), /Chrome exited/);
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

test('previewAttempted tells from the first request on, per scrub, whatever becomes of it',()=>{
  let s = createSim();
  assert.equal(s.scrub.previewAttempted(), false);
  s.down().wait(100).up().wait(179); assert.equal(s.scrub.previewAttempted(), false, 'nothing asked yet');
  s.wait(1); assert.deepEqual([s.scrub.previewAttempted(), s.seeks.length], [true, 1]);
  s.wait(1000).down(); assert.equal(s.scrub.previewAttempted(), true, 'another step');
  s.up().down(RW).wait(900).down(RW); assert.equal(s.scrub.previewAttempted(), true, 'release, reversal and a gap');
  for (const end of ['cancel', 'finish', 'reset']) {
    s.scrub[end](); s.wait(3000);
    s.down().up(); assert.equal(s.scrub.previewAttempted(), false, 'a fresh scrub after ' + end);
    s.wait(1000); assert.equal(s.scrub.previewAttempted(), true);
  }
  // Ignored seeks count; a target the clock already shows needs none.
  s = createSim({land:LANDINGS.ignored}); s.tap().wait(1000); assert.deepEqual([s.video.currentTime, s.scrub.previewAttempted()], [3600, true]);
  s = createSim({at:7197}); s.tap().wait(1000); assert.deepEqual([s.seeks.length, s.scrub.previewAttempted()], [0, false]);
  // So does one the element refuses.
  s = createSim({latency() { throw new Error('refused'); }});
  s.down(); assert.throws(() => s.wait(1000), /refused/); assert.equal(s.scrub.previewAttempted(), true);
});

test('in the player, a preview during the resume seek waits for it and never replaces the saved place',()=>{
  for (const [play, at, to] of [[s => s.hold(800).up(), 2230, 3030], [s => s.tap(), 2010, 3010]]) {
    let delay = 2000;
    const s = withPlayer({at:0, latency:() => delay}, {t:3000, dur:7200});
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
    const before = s.seeks.length;
    delay = 100;
    s.hold(3000).up().wait(120);        // Back before the hold settles
    s.finishScrub(true); s.wait(5000);
    assert.equal(s.seeks.length, before + 3);   // two hold samples and Back
    assert.equal(s.video.currentTime, 3000);
    assert.deepEqual(s.writes, []);
    delay = 2000;
    play(s); s.wait(5000);
    assert.equal(s.video.currentTime, to);
    s.save(false);
    assert.deepEqual(s.writes, []);
    s.save(true);                       // exit during a preview saves the origin
    assert.deepEqual(s.writes, [['m1', 3000]]);
  }
});
