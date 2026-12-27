const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function start() {
  const App = {}, listeners = {}, requests = [];
  const video = {currentTime: 2, readyState: 4, paused: true,
    addEventListener(name, fn) { listeners[name] = fn; },
    removeEventListener(name) { delete listeners[name]; }};
  const layer = {textContent: ''};
  let errors = 0, tick, now = 0;
  const readState = {};
  class XHR {
    constructor() { requests.push(this); }
    open() {}
    setRequestHeader(_, range) { this.range = range; }
    getResponseHeader() { return this.contentRange; }
    abort() { this.aborted = true; }
    send() {}
    reply(start, text) {
      const size = text.length + 2;
      this.status = 206;
      this.contentRange = `bytes ${start}-${start + size - 1}/1000`;
      this.response = Uint8Array.from([0, text.length, ...Buffer.from(text)]).buffer;
      this.onload();
    }
  }
  vm.runInNewContext(fs.readFileSync('app/js/subtitle-overlay.js', 'utf8'), {
    App, XMLHttpRequest: XHR, Date: {now: () => now}, setInterval(fn) { tick = fn; }, clearInterval() {}
  });
  const samples = [
    {start: 1, end: 3, offset: 40, size: 5}, {start: 10, end: 12, offset: 80, size: 5}
  ];
  const mount = () => App.subtitleOverlay(video, layer, 'example', samples, 1000, () => errors++, null, readState);
  const stop = mount();
  return {video, layer, requests, listeners, stop, mount, advance(ms) { now += ms; }, tick: () => tick(), get errors() { return errors; }};
}

test('renders literal text only during its cue and clears on seek', () => {
  const o = start();
  o.tick();
  assert.equal(o.requests[0].range, 'bytes=40-44');
  o.requests[0].reply(40, '<b>');
  assert.equal(o.layer.textContent, '<b>');
  o.video.currentTime = 8;
  o.listeners.seeking();
  assert.equal(o.layer.textContent, '');
  o.listeners.seeked();
  assert.equal(o.requests.length, 1);
  o.video.currentTime = 11;
  o.tick();
  o.requests[1].reply(80, 'new');
  assert.equal(o.layer.textContent, 'new');
  o.video.currentTime = 12;
  o.tick();
  assert.equal(o.layer.textContent, '');
});

test('ignores an old response after seeking and falls back on invalid ranges', () => {
  const o = start();
  o.tick();
  o.video.currentTime = 11;
  o.listeners.seeking();
  assert.equal(o.requests[0].aborted, true);
  o.listeners.seeked();
  o.requests[0].reply(40, 'old');
  assert.equal(o.layer.textContent, '');
  o.requests[1].reply(81, 'bad');
  assert.equal(o.errors, 1);
  assert.equal(o.layer.textContent, '');
  assert.equal(o.requests[1].aborted, true);
});

test('subtitle requests yield while native playback is waiting for data', () => {
  const o = start();
  o.video.readyState = 2;
  o.tick();
  assert.equal(o.requests.length, 0);
  o.video.readyState = 4;
  o.tick();
  o.listeners.waiting();
  assert.equal(o.requests[0].aborted, true);
  o.video.readyState = 2;
  o.tick();
  assert.equal(o.requests.length, 1);
  o.video.readyState = 4;
  o.tick();
  assert.equal(o.requests.length, 2);
});

test('reuses decoded text after reconnect without fetching the cue again', () => {
  const o = start();
  o.tick();
  o.requests[0].reply(40, 'sub');
  o.stop();
  o.mount();
  o.tick();
  assert.equal(o.layer.textContent, 'sub');
  assert.equal(o.requests.length, 1);
});

test('a provider 509 backs off across reconnect without abandoning the overlay', () => {
  const o = start();
  o.tick();
  const request = o.requests[0];
  request.readyState = 2;
  request.status = 509;
  request.onreadystatechange();
  assert.equal(request.aborted, true);
  assert.equal(o.errors, 0);
  o.stop();
  o.mount();
  o.tick();
  assert.equal(o.requests.length, 1);
  o.advance(2000);
  o.tick();
  assert.equal(o.requests.length, 2);
  o.requests[1].reply(40, 'sub');
  assert.equal(o.layer.textContent, 'sub');
});

test('a preview only repaints loaded text; setting the offset moves the reads', () => {
  const o = start(), missing = [];
  o.stop.preview(8.5, value => missing.push(value));
  assert.equal(o.layer.textContent, '');
  assert.equal(missing.at(-1), true, 'the cue at 10.5 s is outside the reads for 2 s');
  o.advance(60000); o.tick();
  assert.deepEqual(o.requests.map(r => r.range), ['bytes=40-44'], 'reads stay at the set offset');
  o.requests[0].reply(40, 'one');
  assert.equal(o.layer.textContent, '', 'a reply paints the preview');
  o.stop.preview(0.5, value => missing.push(value));
  assert.equal(o.layer.textContent, 'one'); assert.equal(missing.at(-1), false);
  o.stop.preview(8.5, value => missing.push(value));
  o.stop.setOffset(0);
  assert.equal(o.layer.textContent, 'one');
  o.advance(60000); o.tick();
  assert.equal(o.requests.length, 1);
  o.stop.preview(8.5); o.stop.setOffset(8.5); o.tick();
  assert.equal(o.requests[1].range, 'bytes=80-84', 'also when the preview already showed it');
  o.requests[1].reply(80, 'two');
  assert.equal(o.layer.textContent, 'two');
  o.stop(); o.stop.preview(0); o.stop.setOffset(0);
  assert.equal(o.layer.textContent, '');
});

test('a converted cue starts and ends exactly at its time * rate - offset', () => {
  const App = {};
  vm.runInNewContext(fs.readFileSync('app/js/subtitle-overlay.js', 'utf8'), {App});
  for (const rate of [24000 / 25025, 24 / 25, 25025 / 24000, 25 / 24, 1000 / 1001, 1001 / 1000]) for (const offset of [0, 0.2, -3.1, 120]) {
    for (const time of [0, 32.913, 4999.999, 10213]) {
      assert.equal(App.shiftedCueTime(time * rate - offset, offset, rate), time);
      assert.ok(App.shiftedCueTime(time * rate - offset - 0.001, offset, rate) < time);
    }
  }
  assert.equal(App.shiftedCueTime(5.25, 0), 5.25);
  assert.equal(App.shiftedCueTime(5.25, 0, 1), 5.25);
  assert.equal(App.shiftedCueTime(1, -5, 1), -4);
});
