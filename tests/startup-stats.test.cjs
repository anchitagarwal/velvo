const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup(monotonic = true) {
  let now = 100;
  const listeners = new Map();
  const App = {};
  const window = monotonic ? { performance: { now: () => now } } : {};
  vm.runInNewContext(fs.readFileSync('app/js/startup-stats.js', 'utf8'), {
    App, window, Date: { now: () => now }
  });
  const video = {
    currentTime: 0, paused: false, seeking: false, readyState: 4,
    src: 'https://example.org/secret-user/secret-password/123',
    addEventListener(name, listener) { listeners.set(name, listener); },
    removeEventListener(name, listener) {
      if (listeners.get(name) === listener) listeners.delete(name);
    }
  };
  return {
    video, listeners, track: () => App.trackStartup(video),
    get records() { return JSON.parse(JSON.stringify(window.__velvoStartup)); },
    fire(name, elapsed, position = video.currentTime) {
      now = 100 + elapsed;
      video.currentTime = position;
      const listener = listeners.get(name);
      if (listener) listener();
    }
  };
}

test('stores startup milestones in elapsed milliseconds and stops after advancing', () => {
  const s = setup();
  const detach = s.track();
  assert.deepEqual(s.records, [{
    loadstart: null, loadedmetadata: null, playing: null, seeked: null, advancing: null
  }]);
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
  assert.deepEqual(s.records, [{
    loadstart: 400, loadedmetadata: 610, playing: 710, seeked: null, advancing: 950
  }]);
  assert.equal(s.listeners.size, 0);
  s.fire('seeked', 1500, 300);
  s.fire('playing', 1700, 300);
  assert.equal(s.records[0].seeked, null);
  assert.equal(s.records[0].playing, 710);
  detach();
});

test('excludes the initial resume seek from advancing playback', () => {
  const s = setup();
  s.track();
  s.fire('loadstart', 10);
  s.fire('loadedmetadata', 300);
  s.fire('playing', 430);
  s.fire('seeking', 440);
  s.video.seeking = true;
  s.fire('timeupdate', 500, 450);
  s.video.seeking = false;
  s.fire('timeupdate', 510, 450);
  assert.equal(s.records[0].advancing, null);
  s.fire('seeked', 550, 450);
  s.fire('timeupdate', 600, 450.1);
  assert.equal(s.records[0].advancing, null);
  s.fire('timeupdate', 800, 450.2);
  assert.equal(s.records[0].seeked, 550);
  assert.equal(s.records[0].advancing, 800);
});

test('requires advancement after playback resumes from buffering or pause', () => {
  const s = setup();
  s.track();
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
