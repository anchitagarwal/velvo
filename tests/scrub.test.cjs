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
