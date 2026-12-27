// Subtitle timing and layered Back in the player: real core.js key, pointer
// and router code, the real player, panel and overlays, driven by document
// events. Requests are fake, the clock is manual and nothing reaches a network.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Node, loadApp} = require('./fake-dom.cjs');
const {script, render} = require('./subtitle-sync-fixture.cjs');

const LEFT = 37, UP = 38, RIGHT = 39, DOWN = 40, OK = 13, BACK = 461, ESC = 27, STOP = 413;
const SCRIPTS = ['i18n', 'subtitle-overlay', 'external-subtitles', 'mkv-subtitles', 'scrub', 'subtitle-sync', 'subtitle-timing', 'subtitle-picker', 'vod-relay', 'player', 'discovery'];
const account = {type:'xtream', base:'fixture-provider', user:'fixture-user', pass:'fixture-password'};

for (const name of ['load', 'removeAttribute']) if (!Node.prototype[name]) Node.prototype[name] = function () {};
Node.prototype.play = function () { this.calls.push('play'); if (this.paused) { this.paused = false; this.dispatch('play'); this.dispatch('playing'); } };
Node.prototype.pause = function () { this.calls.push('pause'); if (!this.paused) { this.paused = true; this.dispatch('pause'); } };
Object.defineProperty(Node.prototype, 'calls', {get() { return this.log || (this.log = []); }});

const time = s => { const ms = Math.round(s * 1000), pad = (n, w = 2) => String(n).padStart(w, '0');
  return pad(Math.floor(ms / 3600000)) + ':' + pad(Math.floor(ms / 60000) % 60) + ':' + pad(Math.floor(ms / 1000) % 60) + ',' + pad(ms % 1000, 3); };
const srt = cues => cues.map(([start, end, text], i) => `${i + 1}\n${time(start)} --> ${time(end)}\n${text}`).join('\n\n');
// One caption per second for ten minutes: "c100" is on screen from 100 to 101.
const EVERY_SECOND = srt(Array.from({length:600}, (_, i) => [i, i + 1, 'c' + i]));

// probe adds to what the track reader found, null leaves it reading. relay is
// the loopback route playback uses, if any.
function setup({item = {}, subs = [], saved = EVERY_SECOND, queue, probe = {}, relay = null, duration = 6000} = {}) {
  const clock = {now:1e12}, requests = [], luna = [], progress = [];
  class XHR {
    open(method, url) { this.url = url; requests.push(this); }
    setRequestHeader(name, value) { if (name === 'Range') this.range = value; }
    getResponseHeader() { return this.contentRange; }
    overrideMimeType() {}
    send() {}
    abort() { this.aborted = true; }
    text(sample, text) {                 // a timed text sample of an MP4
      this.status = 206;
      this.contentRange = `bytes ${sample.offset}-${sample.offset + sample.size - 1}/90000`;
      const bytes = [0, text.length, ...Buffer.from(text)];
      while (bytes.length < sample.size) bytes.push(0);
      this.response = Uint8Array.from(bytes).buffer;
      this.onload();
    }
  }
  const s = loadApp({scripts:SCRIPTS, clock, globals:{XMLHttpRequest:XHR, Uint8Array}});
  const {A, R, F, body} = s;
  A.creds = {...account};
  A.store.set('iptv_creds', account);
  A.prefs.sub = 'en';
  A.luna = (uri, params, cb) => { const call = {name:uri.split('/').pop(), params, cb}; luna.push(call); if (cb) cb(null); };
  A.probe = (url, ext, cb) => { if (probe) cb({status:'tamam', audio:[], subs, totalBytes:90000, ...probe}); return () => {}; };
  A.openVodRelay = (url, container, onReady) => { onReady(relay); return () => {}; };
  const put = A.progress.put;
  A.progress.put = function (key, value) { progress.push([key, value.t]); return put.call(this, key, value); };
  const full = {kind:'movie', id:1, title:'Fixture', year:'2020', ext:'mp4', ...item};
  if (saved) A.externalSubtitle.save(full, {language:'en', release:'one'}, saved);
  A.screens.before = {render(el) { el.appendChild(A.fc(A.h('div'), 'before-1', () => {})); }};
  A.screens.earlier = {render(el) { el.appendChild(A.fc(A.h('div'), 'earlier-1', () => {})); }};
  R.go('earlier'); R.go('before');
  R.go('player', {item:full, queue});
  const video = body.querySelector('#video'), layer = body.querySelector('.vsub-overlay');
  const seeks = [];
  let position = 0;
  Object.defineProperty(video, 'currentTime', {get:() => position, set(value) { seeks.push(value); position = value; }});
  Object.assign(video, {duration, readyState:4, paused:false, mediaId:'m1', audioTracks:[]});
  const key = () => s.key();
  const at = value => { position = value; video.dispatch('timeupdate'); };
  const event = (code, extra) => { const e = {keyCode:code, defaultPrevented:false, preventDefault() { this.defaultPrevented = true; }, ...extra}; return e; };
  const o = {...s, video, layer, requests, luna, progress, seeks, clock, key, at,
    route:() => R.top().name,
    get panel() { return body.querySelector('.subtime'); },
    get input() { return body.querySelector('.st-input'); },
    get hint() { return body.querySelector('.st-hint').textContent; },
    get out() { return body.querySelector('.st-out').textContent; },
    get speed() { return body.querySelector('.st-rate').textContent; },
    get shown() { const n = body.querySelector('.posd.bottom'); return !!n && !n.classList.contains('off'); },
    get list() { const n = body.querySelector('.ppop'); return !!n && !n.classList.contains('hidden'); },
    get online() { return !!o.node('sub-online-back'); },
    get lifted() { return body.querySelector('.screen').classList.contains('timing'); },
    node:name => body.descendants().find(n => n.getAttribute('data-key') === name),
    text:name => { const n = o.node(name); return n && n.textContent; },
    down(code, extra) { const e = event(code, extra); s.handlers.keydown(e); return e; },
    up(code) { s.handlers.keyup(event(code)); },
    tap(code) { const e = o.down(code); s.wait(40); o.up(code); s.wait(40); return e; },
    // A held key as remotes send it: repeats without the repeat flag.
    hold(code, ms, every = 100, extra) { o.down(code, extra); for (let t = every; t <= ms; t += every) { s.wait(every); o.down(code, extra); } },
    keyboard(open) { s.handlers.keyboardStateChange({detail:{visibility:open}}); },
    type(text) { o.input.value = text; o.input.dispatch('input'); },
    move(x) { s.handlers.mousemove({clientX:x, which:1}); },
    // Real pointer order: hover, press (with native focus), release, click.
    press(name, clientX = 50) {
      const node = o.node(name), target = name === 'timing-field' ? o.input : node;
      s.handlers.mouseover({target});
      node.dispatch('mousedown', {target, clientX, button:0});
      if (s.handlers.mousedown) s.handlers.mousedown({target, button:0});
      if (target === o.input) o.input.focus(); else if (name !== 'timing-slider') s.document.activeElement.blur && s.document.activeElement.blur();
      s.handlers.mouseup && s.handlers.mouseup({});
      s.handlers.click({target});
    },
    select(name) { F.set(o.node(name)); o.tap(OK); },
    menu() { if (!o.shown) o.tap(UP); o.select('p-sub'); },
    timing() { o.menu(); o.select('sub-timing'); assert.ok(o.panel, 'the panel opened'); },
    ready() { video.dispatch('loadedmetadata'); video.dispatch('playing'); s.wait(200); }
  };
  o.ready();
  return o;
}

// The offset in seconds that the captions on screen show, from EVERY_SECOND.
const shift = s => s.layer.textContent === '' ? null : Number(s.layer.textContent.slice(1)) - Math.floor(s.video.currentTime);

test('the slider maps 0, 25, 50, 75 and 100% to -120, -5, 0, +5 and +120 s and back for every tenth', () => {
  const {A} = loadApp({scripts:['i18n', 'subtitle-timing']}), T = A.subtitleTiming;
  assert.deepEqual([0, 25, 50, 75, 100].map(T.fromPosition), [-1200, -50, 0, 50, 1200]);
  assert.deepEqual([-1200, -50, 0, 50, 1200].map(T.toPosition), [0, 25, 50, 75, 100]);
  assert.deepEqual([-20, 120].map(T.fromPosition), [-1200, 1200]);
  for (let n = -1200; n <= 1200; n++) assert.equal(T.fromPosition(T.toPosition(n)), n);
  assert.ok(Object.is(T.fromPosition(49.99), 0), 'never minus zero');
  for (const [text, tenths] of [['12.5', 125], ['12,5', 125], ['0', 0], ['120', 1200], ['120.0', 1200], [' 5 ', 50], ['.5', 5], ['007', 70]]) {
    assert.equal(T.parse(text), tenths, text);
  }
  for (const text of ['', ' ', '12.', '12,', '.', '-5', '+5', '5s', '1.25', '1,2,3', '120.1', '999', '1e2', 'abc', '1 2']) assert.equal(T.parse(text), null, text);
  assert.deepEqual([-125, 3, 0].map(T.describe), ['12.5 s later', '0.3 s earlier', 'In sync']);
  A.lang = 'tr';
  assert.deepEqual([-125, 3, 0].map(T.describe), ['12,5 sn geç', '0,3 sn erken', 'Eşzamanlı']);
});

test('the timing panel previews at once, keeps on OK and changes nothing about playback', () => {
  const s = setup();
  s.at(100); s.at(100.5); s.wait(100);
  assert.equal(s.layer.textContent, 'c100');
  s.menu();
  assert.match(s.text('sub-timing'), /Subtitle timing.*In sync/);
  const calls = s.video.calls.length;
  s.select('sub-timing');
  assert.equal(s.key(), 'timing-slider');
  assert.equal(s.lifted, true);
  assert.equal(s.list, false);
  assert.equal(s.layer.classList.contains('hidden'), false, 'captions stay');
  for (let i = 0; i < 5; i++) s.tap(RIGHT);
  assert.equal(s.out, '0.5 s earlier');
  assert.equal(s.layer.textContent, 'c101', 'repainted without a timer or time update');
  assert.equal(s.input.value, '0.5');
  assert.equal(s.node('timing-earlier').classList.contains('on'), true);
  for (let i = 0; i < 6; i++) s.tap(LEFT);
  assert.equal(s.out, '0.1 s later');
  assert.equal(s.node('timing-later').classList.contains('on'), true);
  assert.equal(s.node('timing-slider').getAttribute('aria-valuetext'), '0.1 s later');
  assert.equal(s.node('timing-slider').getAttribute('aria-valuenow'), '-0.1');
  for (let i = 0; i < 5; i++) s.tap(LEFT);
  assert.equal(s.layer.textContent, 'c99');
  s.wait(20000);
  assert.ok(s.panel, 'the panel does not hide by itself');
  s.tap(OK);
  assert.equal(s.panel, null);
  assert.equal(s.lifted, false);
  assert.equal(s.key(), 'p-sub');
  assert.equal(s.layer.textContent, 'c99', 'kept');
  s.menu();
  assert.match(s.text('sub-timing'), /0\.6 s later/);
  assert.equal(s.video.calls.length, calls);
  assert.deepEqual(s.seeks, []);
  assert.deepEqual(s.requests, []);
  s.wait(10000);
  assert.ok(s.progress.every(([, t]) => t === 100.5), 'progress records the playback time, not the caption time');
});

test('while paused, every input, Reset and Back repaints at once without playing', () => {
  const s = setup();
  s.at(100.5); s.video.pause();
  const calls = s.video.calls.length;
  s.timing();
  s.press('timing-slider', 75);
  assert.equal(s.out, '5.0 s earlier');
  assert.equal(s.layer.textContent, 'c105');
  s.press('timing-slider', 0);
  assert.equal(s.out, '120.0 s later');
  assert.equal(s.layer.textContent, '', 'no caption before the first one: the time is not clamped to zero');
  s.at(120.5);
  s.press('timing-slider', 100);
  assert.equal(s.layer.textContent, 'c240');
  s.press('timing-reset');
  assert.equal(s.out, 'In sync');
  assert.equal(s.layer.textContent, 'c120');
  assert.equal(s.key(), 'timing-slider');
  s.press('timing-slider', 25);
  assert.equal(s.layer.textContent, 'c115');
  s.tap(BACK);
  assert.equal(s.layer.textContent, 'c120');
  assert.equal(s.video.paused, true);
  assert.equal(s.video.calls.length, calls);
  assert.deepEqual(s.seeks, []);
});

test('a press at zero shows no caption early: negative lookup times are not clamped', () => {
  const s = setup({saved:srt([[0, 2, 'first'], [600, 601, 'last']])});
  s.at(1); s.wait(100);
  assert.equal(s.layer.textContent, 'first');
  s.timing();
  s.press('timing-slider', 25);
  assert.equal(s.layer.textContent, '');
  s.tap(BACK);
  assert.equal(s.layer.textContent, 'first');
});

test('cue boundaries are exact at any tenth', () => {
  const s = setup({saved:srt([[10, 11, 'exact']])});
  s.timing();
  for (let n = 1; n <= 9; n++) {
    s.tap(RIGHT);
    s.at(Number((10 - n / 10).toFixed(1))); s.tap(LEFT); s.tap(RIGHT);
    assert.equal(s.layer.textContent, 'exact', n + ' at the start');
    s.at(Number((11 - n / 10).toFixed(1))); s.tap(LEFT); s.tap(RIGHT);
    assert.equal(s.layer.textContent, '', n + ' at the end');
  }
});

test('taps move 0.1 s; a hold moves 1 s after 750 ms and 5 s after 2.2 s, at most every 125 ms', () => {
  const value = s => Number(s.node('timing-slider').getAttribute('aria-valuenow'));
  for (const flagged of [false, true]) {
    const s = setup();
    s.timing();
    for (let i = 0; i < 10; i++) { s.down(RIGHT); s.wait(20); s.up(RIGHT); }
    assert.equal(value(s), 1, 'quick taps are not throttled or joined');
    const steps = [];
    s.down(RIGHT);
    let last = value(s);
    assert.equal(last, 1.1);
    for (let t = 50; t <= 3000; t += 50) {
      s.wait(50); s.down(RIGHT, flagged ? {repeat:true} : {});
      const now = value(s);
      if (now !== last) steps.push([t, Math.round((now - last) * 10)]);
      last = now;
    }
    assert.ok(steps[0][0] >= 125 && steps.every(([t], i) => !i || t - steps[i - 1][0] >= 125));
    for (const [t, n] of steps) assert.equal(n, t < 750 ? 1 : t < 2200 ? 10 : 50, String(t));
    // Release, the other direction, a gap and losing focus each start over.
    const step = act => { const from = value(s); act(); return Math.round((value(s) - from) * 10); };
    s.up(RIGHT);
    assert.equal(step(() => s.down(RIGHT)), 1);
    s.hold(RIGHT, 2500);
    assert.equal(step(() => { s.wait(130); s.down(LEFT); }), -1);
    s.hold(LEFT, 2500);
    assert.equal(step(() => { s.wait(750); s.down(LEFT); }), -1);
    s.hold(LEFT, 2500);
    s.handlers.mouseover({target:s.node('timing-reset')});
    s.handlers.mouseover({target:s.node('timing-slider')});
    assert.equal(step(() => { s.wait(130); s.down(LEFT); }), -1);
  }
  const s = setup();
  s.timing();
  s.hold(RIGHT, 20000);
  assert.equal(value(s), 120);
  s.up(RIGHT);
  assert.deepEqual(s.seeks, [], 'never seeks');
});

test('remote navigation reaches every control and never leaves the panel', () => {
  const s = setup();
  s.timing();
  s.tap(UP); assert.equal(s.key(), 'timing-field');
  assert.notEqual(s.document.activeElement, s.input, 'moving to the field opens no keyboard');
  s.tap(LEFT); s.tap(UP); assert.equal(s.key(), 'timing-field');
  for (const name of ['timing-later', 'timing-earlier', 'timing-reset', 'timing-auto', 'timing-auto']) { s.tap(RIGHT); assert.equal(s.key(), name); }
  s.tap(DOWN); assert.equal(s.key(), 'timing-slider');
  s.tap(UP); assert.equal(s.key(), 'timing-auto', 'returns to the last control');
  s.tap(DOWN); s.tap(DOWN); assert.equal(s.key(), 'timing-keep');
  s.tap(RIGHT); assert.equal(s.key(), 'timing-cancel');
  s.tap(DOWN); s.tap(RIGHT); assert.equal(s.key(), 'timing-cancel');
  s.tap(UP); assert.equal(s.key(), 'timing-slider');
  // Direction buttons mirror the value; at zero they only choose a side.
  s.tap(UP); s.tap(LEFT); s.tap(LEFT); assert.equal(s.key(), 'timing-earlier');
  s.tap(OK); assert.equal(s.out, 'In sync');
  s.press('timing-slider', 25);
  s.press('timing-earlier'); assert.equal(s.out, '5.0 s earlier');
  s.press('timing-later'); assert.equal(s.out, '5.0 s later');
  // Other remote keys do nothing here: no seek, track change or exit.
  for (const code of [417, 412, 405, 406, 33, 34, 403, 8]) s.tap(code);
  assert.equal(s.out, '5.0 s later');
  assert.deepEqual(s.seeks, []);
  // Media keys still control playback.
  s.tap(19); assert.equal(s.video.paused, true);
  assert.ok(s.panel);
  s.tap(415); assert.equal(s.video.paused, false);
  s.press('timing-keep');
  assert.equal(s.panel, null);
  s.timing(); assert.equal(s.out, '5.0 s later');
  s.press('timing-slider', 75); s.press('timing-cancel');
  assert.equal(s.key(), 'sub-timing');
  assert.match(s.text('sub-timing'), /5\.0 s later/);
});

test('dragging follows the pointer until release, also outside the bar, and a click never keeps', () => {
  const s = setup();
  s.at(200.5);
  s.timing();
  const bar = s.node('timing-slider');
  bar.dispatch('mousedown', {clientX:50, button:0});
  s.move(60); assert.equal(s.out, '2.0 s earlier');
  s.handlers.mouseover({target:s.node('timing-reset')});
  assert.equal(s.key(), 'timing-slider', 'crossing a control while dragging does not focus it');
  s.move(500); assert.equal(s.out, '120.0 s earlier');
  s.move(-500); assert.equal(s.out, '120.0 s later');
  s.move(40);
  s.handlers.mouseup({});
  s.move(90);
  assert.equal(s.out, '2.0 s later');
  s.handlers.click({target:bar});
  assert.ok(s.panel);
  // A release the page never saw ends the drag at the next move.
  bar.dispatch('mousedown', {clientX:50, button:0});
  s.handlers.mousemove({clientX:90, which:0});
  assert.equal(s.out, 'In sync');
  s.move(90); assert.equal(s.out, 'In sync');
  // Clicks beside the panel neither pause nor lose the preview.
  s.press('timing-slider', 75);
  const calls = s.video.calls.length;
  s.video.dispatch('click'); s.handlers.click({target:s.video});
  s.press('p-play'); s.press('p-restart');
  assert.equal(s.video.calls.length, calls);
  assert.equal(s.out, '5.0 s earlier');
  assert.deepEqual(s.seeks, []);
  // Listeners go with the panel.
  s.tap(BACK);
  s.move(10); s.handlers.mouseup({});
  assert.equal(shift(s), 0);
});

test('typed seconds preview as they become valid and never corrupt it while unusable', () => {
  const s = setup();
  s.at(200.5);
  s.timing();
  s.tap(UP); s.tap(OK); s.keyboard(true);
  assert.equal(s.document.activeElement, s.input);
  s.type('1'); assert.equal(s.out, '1.0 s later');
  s.type('12'); assert.equal(shift(s), -12);
  for (const text of ['12.', '', '12.55', '121', 'x', '-3']) {
    s.type(text);
    assert.match(s.out, /Enter 0–120 s/, text);
    assert.equal(s.input.value, text, 'the text stays');
    assert.equal(s.input.getAttribute('aria-invalid'), 'true');
    assert.equal(shift(s), -12, 'the preview stays');
    assert.equal(s.node('timing-slider').getAttribute('aria-valuenow'), '-12');
  }
  s.type('12,5');
  assert.equal(s.out, '12.5 s later');
  assert.equal(s.input.getAttribute('aria-invalid'), 'false');
  assert.equal(s.input.value, '12,5');
  // Digits, Delete and the caret belong to the field.
  for (const code of [53, 8, LEFT, RIGHT, 229]) assert.equal(s.down(code).defaultPrevented, false, String(code));
  assert.equal(s.out, '12.5 s later');
  s.tap(OK); s.keyboard(false);
  assert.ok(s.panel, 'OK in the field accepts the text only');
  assert.equal(s.document.activeElement, s.body);
  assert.equal(s.input.value, '12.5');
  assert.equal(s.key(), 'timing-slider');
  s.press('timing-earlier');
  assert.equal(s.out, '12.5 s earlier');
  // A chosen side applies to the next typed value.
  s.press('timing-reset'); s.press('timing-later');
  s.press('timing-field'); s.keyboard(true);
  s.type('3'); assert.equal(s.out, '3.0 s later');
  // Moving the bar takes the field along.
  s.press('timing-slider', 75);
  assert.equal(s.input.value, '5.0');
  s.keyboard(false); s.tap(OK);
  s.menu(); assert.match(s.text('sub-timing'), /5\.0 s earlier/);
});

test('OK on unusable text stays in the field, and leaving it returns to the last preview', () => {
  const s = setup();
  s.timing();
  s.tap(UP); s.tap(OK); s.keyboard(true);
  s.type('7'); s.type('7..');
  s.tap(OK);
  assert.match(s.out, /Enter 0–120/);
  assert.equal(s.document.activeElement, s.input);
  // The TV closes its keyboard on OK anyway: the message stays visible.
  s.keyboard(false);
  assert.match(s.out, /Enter 0–120/);
  assert.equal(s.key(), 'timing-field');
  // Leaving the field does not make the text usable: it stays, with its
  // message, and OK on the slider goes back to it.
  s.tap(DOWN);
  assert.equal(s.key(), 'timing-slider');
  assert.match(s.out, /Enter 0–120/);
  assert.equal(s.input.value, '7..');
  s.tap(OK);
  assert.ok(s.panel); assert.equal(s.key(), 'timing-field');
  // OK opens the field again to correct it.
  s.tap(OK); s.type('8'); s.tap(OK);
  assert.equal(s.out, '8.0 s later'); assert.equal(s.key(), 'timing-slider');
  // Without a TV keyboard, Down leaves the field too, and the slider replaces the text.
  s.tap(UP); s.tap(OK); s.type('9.'); s.tap(DOWN);
  assert.equal(s.document.activeElement, s.body);
  assert.match(s.out, /Enter 0–120/);
  s.tap(RIGHT);
  assert.equal(s.out, '7.9 s later'); assert.equal(s.input.value, '7.9');
  s.type('55');
  assert.equal(s.out, '7.9 s later', 'text committed late does not undo the slider');
});

test('unusable text blocks Keep, by pointer and remote, until it is corrected or dismissed', () => {
  const invalid = (keyboard, text = '121') => {
    const s = setup();
    s.at(200.5); s.timing();
    s.press('timing-field'); if (keyboard) s.keyboard(true);
    s.type('12'); s.type(text);
    return s;
  };
  const refused = (s, label) => {
    assert.ok(s.panel, label);
    assert.match(s.out, /Enter 0–120 s/, label);
    assert.equal(s.input.getAttribute('aria-invalid'), 'true', label);
    assert.equal(s.key(), 'timing-field', label);
    assert.equal(shift(s), -12, label + ': the preview stays');
  };
  const away = s => { s.input.blur(); s.keyboard(false); s.wait(1000); };
  const attempts = {
    'click':s => s.press('timing-keep'),
    'click twice':s => { s.press('timing-keep'); s.press('timing-keep'); },
    'native blur, then click':s => { away(s); s.press('timing-keep'); },
    'hover away, then click':s => { away(s); s.handlers.mouseover({target:s.node('timing-reset')}); s.handlers.mouseover({target:s.node('timing-keep')}); s.press('timing-keep'); },
    'hover, then OK':s => { away(s); s.handlers.mouseover({target:s.node('timing-keep')}); s.tap(OK); },
    'remote':s => { s.tap(DOWN); s.tap(DOWN); assert.equal(s.key(), 'timing-keep'); s.tap(OK); },
    'direction, then click':s => { s.press('timing-earlier'); s.press('timing-keep'); },
    'keyboard closing late':s => { s.press('timing-keep'); s.keyboard(false); s.press('timing-keep'); },
    'keyboard closing first':s => { s.keyboard(false); s.press('timing-keep'); },
    'late OK of the closing press':s => { s.keyboard(false); s.tap(OK); }
  };
  for (const keyboard of [false, true]) for (const text of ['121', '12.', '12.55', '']) for (const [name, act] of Object.entries(attempts)) {
    if (!keyboard && /clos/.test(name)) continue;
    const label = [keyboard, text, name].join(' '), s = invalid(keyboard, text), before = s.progress.length;
    act(s);
    refused(s, label);
    assert.equal(s.input.value, text, label);
    assert.equal(s.progress.length, before);
    // Corrected, it can be kept. The side chosen meanwhile applies.
    const way = /direction/.test(name) ? 'earlier' : 'later';
    s.press('timing-field'); s.type('12,5'); s.press('timing-keep');
    assert.equal(s.panel, null, label);
    s.keyboard(false);
    s.menu(); assert.match(s.text('sub-timing'), new RegExp('12\\.5 s ' + way), label);
  }
  // Text the keyboard commits after closing can spoil or correct the entry.
  let s = invalid(true, '12'); s.keyboard(false); s.type('121'); s.press('timing-keep'); refused(s, 'late text');
  s.type('13'); assert.equal(s.out, '13.0 s later'); s.press('timing-keep'); assert.equal(s.panel, null);
  // The other ways out: Reset, the slider, Back for the text and Back or Cancel for the panel.
  s = invalid(false); s.press('timing-reset'); assert.equal(s.out, 'In sync'); s.press('timing-keep'); assert.equal(s.panel, null);
  s = invalid(false); s.press('timing-slider', 75); assert.equal(s.out, '5.0 s earlier'); s.press('timing-keep'); assert.equal(s.panel, null); assert.equal(shift(s), 5);
  s = invalid(false); s.press('timing-keep'); s.tap(BACK);
  assert.ok(s.panel); assert.equal(s.out, 'In sync'); assert.equal(s.input.value, '0.0'); assert.equal(shift(s), 0);
  s.tap(BACK); assert.equal(s.panel, null); assert.equal(s.list, true);
  s = invalid(false); s.press('timing-later'); s.press('timing-earlier'); refused2(s); s.tap(BACK); assert.equal(s.out, 'In sync'); s.tap(BACK); assert.equal(s.panel, null);
  s = invalid(false); s.press('timing-cancel'); assert.equal(s.panel, null); assert.equal(s.list, true); assert.equal(shift(s), 0);
  function refused2(s) { assert.match(s.out, /Enter 0–120 s/); assert.equal(shift(s), -12, 'a side alone moves nothing'); }
});

test('one Back leaves text entry, whatever order the TV reports it in, and the next cancels timing', () => {
  // Each order of the same physical press, starting with the keyboard open.
  const orders = {
    'key, then keyboard closed':s => { s.down(BACK); s.keyboard(false); s.wait(40); s.up(BACK); },
    'keyboard closed, then key':s => { s.keyboard(false); s.wait(30); s.down(BACK); s.wait(40); s.up(BACK); },
    'blur, key, keyboard closed':s => { s.input.blur(); s.down(BACK); s.keyboard(false); s.up(BACK); },
    'held':s => { s.down(BACK); s.keyboard(false); s.hold(BACK, 2000); s.up(BACK); },
    'Escape without a TV keyboard':s => s.tap(ESC)
  };
  for (const [name, back] of Object.entries(orders)) for (const text of ['40', '40.', 'x']) {
    const label = name + ' ' + text;
    const s = setup();
    s.at(200.5);
    s.timing();
    s.press('timing-slider', 75);        // the entry snapshot is not the panel's
    s.press('timing-field');
    if (!/without/.test(name)) s.keyboard(true);
    s.type('30'); s.type(text);
    const calls = s.video.calls.length;
    back(s);
    assert.ok(s.panel, label);
    assert.equal(s.out, '5.0 s earlier', label);
    assert.equal(s.input.value, '5.0', label);
    assert.equal(shift(s), 5, label);
    assert.equal(s.key(), 'timing-field', label);
    // Text the keyboard commits late is ignored.
    s.type('77');
    assert.equal(s.out, '5.0 s earlier', label);
    s.wait(1000);
    s.tap(BACK);
    assert.equal(s.panel, null, label);
    assert.equal(s.list, true, label);
    assert.equal(s.key(), 'sub-timing', label);
    assert.equal(shift(s), 0, label);
    assert.equal(s.video.calls.length, calls, label);
  }
});

test('distinct presses after the TV keyboard dismiss one layer each, however fast', () => {
  const layers = s => [!!s.panel, s.list, s.shown, s.route()].join();
  const orders = {
    'close, then key':s => { s.keyboard(false); s.tap(BACK); },
    'key, then close':s => { s.down(BACK); s.keyboard(false); s.wait(40); s.up(BACK); s.wait(40); },
    'key and release, then close':s => { s.tap(BACK); s.keyboard(false); s.wait(40); },
    'native blur, key, close':s => { s.input.blur(); s.down(BACK); s.keyboard(false); s.wait(40); s.up(BACK); s.wait(40); },
    'native blur, close, key':s => { s.input.blur(); s.keyboard(false); s.wait(40); s.tap(BACK); },
    'close, then a held key':s => { s.keyboard(false); s.hold(BACK, 2000); s.up(BACK); s.wait(40); },
    'close, then only flagged repeats':s => { s.keyboard(false); s.hold(BACK, 2000, 100, {repeat:true}); s.up(BACK); s.wait(40); },
    'key without a close event':s => s.tap(BACK)
  };
  for (const [name, back] of Object.entries(orders)) for (const text of ['12', '12.']) {
    const label = name + ' ' + text, s = setup();
    s.at(200.5);
    s.timing(); s.press('timing-field'); s.keyboard(true); s.type('9'); s.type(text);
    const calls = s.video.calls.length, seen = [];
    back(s); seen.push(layers(s));
    assert.equal(s.out, 'In sync', label); assert.equal(s.input.value, '0.0', label);
    for (let i = 0; i < 4; i++) { s.tap(BACK); seen.push(layers(s)); }
    assert.deepEqual(seen, ['true,false,true,player', 'false,true,true,player', 'false,false,true,player', 'false,false,false,player', 'false,false,false,before'], label);
    assert.deepEqual(s.video.calls.slice(calls), ['pause'], label);
  }
  // The keyboard took the key itself: only its release arrives, and the next press is new.
  const s = setup();
  s.timing(); s.press('timing-field'); s.keyboard(true); s.type('12');
  s.keyboard(false); s.up(BACK); s.wait(60);
  s.tap(BACK);
  assert.equal(s.panel, null); assert.equal(s.list, true);
});

test('a Back the TV keyboard keeps to itself, but for its release, dismisses the text entry only', () => {
  // The page never sees the keydown. The release comes before or after the
  // close event, at once or when a held key is let go.
  const orders = {
    'release, then close':(s, code) => { s.up(code); s.wait(20); s.keyboard(false); },
    'close, then release':(s, code) => { s.keyboard(false); s.wait(20); s.up(code); },
    'native blur, release, close':(s, code) => { s.input.blur(); s.up(code); s.wait(20); s.keyboard(false); },
    'close, then the release of a held key':(s, code) => { s.keyboard(false); s.wait(2000); s.up(code); },
    'release without a close event':(s, code) => s.up(code),
    'OK types a digit just before, release first':(s, code) => { s.up(OK); s.wait(200); s.up(code); s.keyboard(false); },
    'OK types a digit just before, close first':(s, code) => { s.up(OK); s.wait(200); s.keyboard(false); s.up(code); },
    'late text, then release':(s, code) => { const text = s.input.value; s.keyboard(false); s.type(text); s.up(code); }
  };
  for (const [name, back] of Object.entries(orders)) for (const code of [BACK, ESC]) for (const text of ['12', '12.', '121', '']) for (const byRemote of [false, true]) {
    const label = [name, code, text, byRemote].join(' '), s = setup();
    s.at(200);
    s.timing(); s.press('timing-slider', 75);
    if (byRemote) { s.tap(UP); s.down(OK); s.wait(40); s.keyboard(true); s.wait(40); s.up(OK); s.wait(1000); }
    else { s.press('timing-field'); s.keyboard(true); }
    assert.equal(s.document.activeElement, s.input, label);
    s.type('12'); s.type(text);
    const calls = s.video.calls.length, saved = s.progress.length;
    back(s, code);
    const restored = when => {
      assert.ok(s.panel, label + when);
      assert.equal(s.out, '5.0 s earlier', label + when);
      assert.equal(s.input.value, '5.0', label + when);
      assert.equal(s.input.getAttribute('aria-invalid'), 'false', label + when);
      assert.equal(s.node('timing-earlier').classList.contains('on'), true, label + when);
      assert.equal(shift(s), 5, label + when);
      assert.equal(s.key(), 'timing-field', label + when);
      assert.equal(s.document.activeElement, s.body, label + when);
    };
    restored('');
    s.type('77'); restored(', late text');
    s.up(code); restored(', a second release');
    s.wait(60);
    s.tap(code);
    assert.equal(s.panel, null, label);
    assert.equal(s.list, true, label);
    assert.equal(s.key(), 'sub-timing', label);
    assert.match(s.text('sub-timing'), /In sync/, label);
    assert.equal(shift(s), 0, label);
    assert.equal(s.route(), 'player', label);
    assert.equal(s.video.calls.length, calls, label);
    assert.equal(s.progress.length, saved, label);
    assert.deepEqual(s.seeks, [], label);
    assert.deepEqual(s.requests, [], label);
  }
});

test('an OK the TV keyboard keeps to itself, but for its release, keeps the text and the next press counts', () => {
  const orders = {
    'release, then close':s => { s.up(OK); s.wait(20); s.keyboard(false); },
    'close, then release':s => { s.keyboard(false); s.wait(20); s.up(OK); }
  };
  for (const [name, ok] of Object.entries(orders)) for (const text of ['12', '12.']) for (const next of [OK, BACK]) {
    const label = [name, text, next].join(' '), s = setup();
    s.at(200);
    s.timing(); s.press('timing-slider', 25);
    s.press('timing-field'); s.keyboard(true);
    s.type('12'); s.type(text);
    ok(s);
    assert.equal(shift(s), -12, label);
    assert.equal(s.input.value, text === '12' ? '12.0' : text, label);
    assert.equal(s.key(), text === '12' ? 'timing-slider' : 'timing-field', label);
    s.wait(60);
    s.tap(next);
    if (text === '12') {
      assert.equal(s.panel, null, label);
      assert.equal(shift(s), next === OK ? -12 : 0, label);
      assert.equal(s.list, next === BACK, label);
    } else {
      assert.ok(s.panel, label);
      if (next === OK) assert.equal(s.document.activeElement, s.input, label + ': opens the field again');
      else assert.equal(s.out, '5.0 s later', label);
    }
  }
  // A digit typed with OK, whose release passes while the keyboard stays open.
  const s = setup();
  s.timing(); s.press('timing-field'); s.keyboard(true);
  s.type('1'); s.up(OK); s.type('12'); s.up(OK);
  assert.equal(s.document.activeElement, s.input);
  assert.equal(s.out, '12.0 s later');
});

test('only the release of a Back the open or just closed TV keyboard kept dismisses text', () => {
  const edit = () => { const s = setup(); s.at(200); s.timing(); s.press('timing-field'); s.keyboard(true); s.type('12'); s.type('12.'); return s; };
  const kept = (s, label) => { assert.ok(s.panel, label); assert.equal(s.input.value, '12.', label); assert.equal(shift(s), -12, label); };
  const others = {
    'other keys':s => { for (const code of [LEFT, UP, 8, 53, 229, 415, STOP, 403]) s.up(code); },
    'the keyboard closed long ago':s => { s.keyboard(false); s.wait(60000); s.up(BACK); },
    'a key came between':s => { s.keyboard(false); s.wait(1000); s.tap(DOWN); s.up(BACK); },
    'closed by the pointer':s => { s.press('timing-later'); s.keyboard(false); s.up(BACK); }
  };
  for (const [name, act] of Object.entries(others)) { const s = edit(); act(s); kept(s, name); }
  // A press the page did see acts on its keydown alone, however long it lasts.
  for (const code of [BACK, ESC]) for (const ms of [40, 700, 2000]) for (const first of [false, true]) {
    const s = edit(), label = [code, ms, first].join(' ');
    if (first) s.keyboard(false);
    s.down(code); s.wait(ms);
    if (!first) s.keyboard(false);
    s.up(code);
    assert.ok(s.panel, label); assert.equal(s.out, 'In sync', label);
    s.wait(60); s.tap(code);
    assert.equal(s.panel, null, label); assert.equal(s.list, true, label);
  }
  // On other screens a lone release never navigates.
  for (const first of [false, true]) {
    const s = setup();
    s.R.go('before');
    s.keyboard(true);
    if (first) s.keyboard(false);
    s.up(BACK);
    if (!first) s.keyboard(false);
    assert.equal(s.route(), 'before');
    s.wait(60); s.tap(BACK);
    assert.notEqual(s.route(), 'before');
  }
});

test('closing the online search keyboard and leaving the search are separate presses', () => {
  const online = () => { const s = setup(); s.menu(); s.select('sub-online'); s.node('sub-online-input').focus(); s.keyboard(true); return s; };
  const orders = {
    'key, then close':s => { s.down(BACK); s.keyboard(false); s.up(BACK); },
    'key and release, then close':s => { s.down(BACK); s.up(BACK); s.wait(50); s.keyboard(false); },
    'close, then key':s => { s.keyboard(false); s.wait(20); s.down(BACK); s.up(BACK); },
    'close, then release':s => { s.keyboard(false); s.up(BACK); },
    'close, then the release of a held key':s => { s.keyboard(false); s.wait(2000); s.up(BACK); },
    'release, then close':s => { s.up(BACK); s.wait(20); s.keyboard(false); },
    'Escape release, then close':s => { s.up(ESC); s.wait(20); s.keyboard(false); },
    'release without a close event':s => s.up(BACK),
    'OK release, then close':s => { s.up(OK); s.wait(20); s.keyboard(false); },
    'held':s => { s.down(BACK); s.keyboard(false); s.hold(BACK, 2000); s.up(BACK); },
    'no close event':s => { s.down(BACK); s.up(BACK); }
  };
  for (const [name, back] of Object.entries(orders)) for (const gap of [60, 80, 100, 1000]) {
    const s = online(), label = name + ' ' + gap;
    back(s);
    assert.ok(s.node('sub-online-input'), label);
    assert.equal(s.document.activeElement, s.body, label);
    s.wait(gap); s.tap(BACK);
    assert.equal(s.node('sub-online-input'), undefined, label);
    assert.ok(s.node('sub-timing') && s.list, label);
    s.tap(BACK); assert.equal(s.list, false, label); assert.equal(s.shown, true, label);
    s.tap(BACK); assert.equal(s.shown, false, label); assert.equal(s.route(), 'player', label);
  }
  // A late, held OK of the closing press does not open the keyboard again; a new one does.
  const s = online();
  s.keyboard(false); s.hold(OK, 600); s.up(OK);
  assert.equal(s.document.activeElement, s.body);
  s.wait(40); s.tap(OK);
  assert.equal(s.document.activeElement, s.node('sub-online-input'));
  // A pointer choice right after the keyboard closed is no part of its press.
  const p = online();
  p.keyboard(false); p.press('sub-online-back');
  assert.ok(p.node('sub-timing'));
  p.wait(50); p.tap(BACK);
  assert.equal(p.list, false);
});

test('leaving a field by pointer, with no TV keyboard, does not swallow the next Back or OK', () => {
  const edit = () => { const s = setup(); s.at(200.5); s.timing(); s.press('timing-field'); s.type('12'); s.input.blur(); s.video.dispatch('click'); return s; };
  let s = edit(); s.tap(BACK);
  assert.equal(s.panel, null); assert.equal(s.list, true); assert.equal(shift(s), 0);
  s = edit(); s.tap(OK);
  assert.equal(s.panel, null); assert.equal(shift(s), -12);
  // The same when the pointer closed the TV keyboard, whichever event comes first.
  for (const late of [false, true]) for (const code of [BACK, OK]) {
    s = setup(); s.at(200.5); s.timing(); s.press('timing-field'); s.keyboard(true); s.type('12');
    s.press('timing-earlier'); s.F.set(s.node('timing-slider'));
    if (!late) s.keyboard(false);
    s.wait(30); s.tap(code);
    if (late) s.keyboard(false);
    assert.ok(!s.panel, late + ' ' + code);
    assert.equal(shift(s), code === OK ? 12 : 0);
    // A close event after the panel went is not a press on the layer below.
    s.tap(BACK); assert.equal(s.list, false); assert.equal(s.shown, code === BACK);
  }
});

test('navigation works after a field goes away without a keyboard-close event', () => {
  const timing = s => { s.timing(); s.press('timing-field'); s.keyboard(true); s.type('12'); };
  const online = s => { s.menu(); s.select('sub-online'); s.node('sub-online-input').focus(); s.keyboard(true); };
  const works = (s, label) => {
    if (s.route() !== 'player') { s.tap(BACK); assert.equal(s.route(), 'earlier', label); return; }
    while (s.route() === 'player') { const before = [!!s.panel, s.online, s.list, s.shown].join(); s.tap(BACK); if (s.route() === 'player') assert.notEqual([!!s.panel, s.online, s.list, s.shown].join(), before, label); }
  };
  const cases = {
    keep:[timing, s => s.press('timing-keep')], cancel:[timing, s => s.press('timing-cancel')],
    slider:[timing, s => { s.press('timing-slider', 75); s.tap(OK); assert.equal(s.panel, null); }],
    interrupted:[timing, s => { s.video.error = {code:2}; s.video.dispatch('error'); s.video.error = null; }],
    'timing stop':[timing, s => s.tap(STOP)], 'timing exit':[timing, s => s.R.back()],
    'online back row':[online, s => s.press('sub-online-back')], 'online beside':[online, s => s.video.dispatch('click')],
    'online stop':[online, s => s.tap(STOP)], 'online exit':[online, s => s.R.go('before')]
  };
  for (const [name, [open, end]] of Object.entries(cases)) for (const late of [false, true]) {
    const s = setup();
    s.at(100.5); open(s); end(s);
    if (late) s.keyboard(false);           // it may still arrive, and then means nothing
    assert.ok(s.document.activeElement === s.body, name);
    if (s.route() === 'before' && name === 'online exit') s.R.stack.pop(), s.R.stack.pop();
    works(s, name + ' ' + late);
  }
});

test('a keyboard that closes by itself keeps usable text, and a late OK of that press does not keep the panel', () => {
  const s = setup();
  s.timing();
  s.press('timing-field'); s.keyboard(true); s.type('4');
  s.keyboard(false); s.tap(OK);
  assert.ok(s.panel);
  assert.equal(s.out, '4.0 s later');
  assert.equal(s.key(), 'timing-slider');
  // Dictation can commit after the keyboard closed.
  s.type('6'); assert.equal(s.out, '6.0 s later');
  s.type('6..'); assert.match(s.out, /Enter 0–120/); assert.equal(s.key(), 'timing-field');
  s.wait(1000);
  s.tap(BACK); assert.ok(s.panel); assert.equal(s.out, '6.0 s later');
  // Unusable text left after the keyboard: Back drops it first, then timing.
  s.press('timing-field'); s.keyboard(true); s.type('9'); s.type('9,'); s.keyboard(false);
  s.wait(5000);
  s.tap(BACK); assert.ok(s.panel); assert.equal(s.out, '6.0 s later');
  s.tap(BACK); assert.equal(s.panel, null); assert.equal(s.list, true);
});

test('a held OK acts once: it neither keeps what it opened nor reopens what it kept', () => {
  const s = setup();
  s.menu();
  s.F.set(s.node('sub-timing'));
  s.hold(OK, 3000); s.up(OK);
  assert.ok(s.panel);
  s.tap(RIGHT);
  s.hold(OK, 3000); s.up(OK);
  assert.equal(s.panel, null);
  assert.equal(s.list, false);
  assert.equal(s.key(), 'p-sub');
  s.timing();
  assert.equal(s.out, '0.1 s earlier');
  s.tap(UP); s.press('timing-field'); s.keyboard(true); s.type('2');
  s.hold(OK, 3000); s.keyboard(false); s.up(OK);
  assert.ok(s.panel, 'accepting text does not keep the panel');
  s.F.set(s.node('timing-reset'));
  s.hold(OK, 3000); s.up(OK);
  assert.ok(s.panel, 'nor does Reset, which moves to the slider');
  assert.equal(s.out, 'In sync');
});

test('each Back dismisses one layer, playing or paused, and only a press with none open leaves', () => {
  for (const paused of [false, true]) for (const code of [BACK, ESC]) for (const pointer of [false, true]) {
    const label = [paused, code, pointer].join(' '), s = setup();
    if (paused) s.video.pause();
    if (!s.shown) s.tap(UP);
    const open = name => pointer ? s.press(name) : s.select(name);
    open('p-sub'); open('sub-timing');
    s.press('timing-slider', 75);
    s.press('timing-field'); s.type('8.');
    const calls = s.video.calls.length;
    const state = () => [!!s.panel, s.list, s.shown, s.route(), s.video.paused].join();
    const seen = [];
    for (let i = 0; i < 4; i++) { s.tap(code); s.wait(200); seen.push(state()); }
    assert.deepEqual(seen, [
      [true, false, true, 'player', paused].join(),
      [false, true, true, 'player', paused].join(),
      [false, false, true, 'player', paused].join(),
      [false, false, false, 'player', paused].join()], label);
    s.tap(code);
    assert.equal(s.route(), 'before', label);
    assert.deepEqual(s.video.calls.slice(calls), ['pause'], label + ': only leaving touches playback');
    assert.deepEqual(s.seeks, [], label);
  }
});

test('focus returns to the control a dismissed list came from', () => {
  const s = setup();
  s.timing(); s.tap(BACK); assert.equal(s.key(), 'sub-timing');
  s.tap(BACK); assert.equal(s.key(), 'p-sub');
  s.tap(BACK); assert.equal(s.key(), null); assert.equal(s.shown, false);
  s.tap(LEFT);                          // seeking preview, then Back cancels it alone
  assert.equal(s.key(), 'p-seek');
  s.tap(BACK);
  assert.equal(s.shown, true); assert.equal(s.route(), 'player');
  s.tap(BACK); assert.equal(s.shown, false);
  s.tap(BACK); assert.equal(s.route(), 'before');
});

test('a held Back dismisses one layer only, also across the exit, until released or a real gap', () => {
  for (const flagged of [false, true]) {
    const extra = flagged ? {repeat:true} : {}, s = setup();
    const held = () => { s.down(BACK); for (let i = 0; i < 40; i++) { s.wait(100); s.down(BACK, extra); } s.up(BACK); };
    s.timing();
    held(); assert.equal(s.panel, null); assert.equal(s.list, true);
    held(); assert.equal(s.list, false); assert.equal(s.shown, true);
    held(); assert.equal(s.shown, false); assert.equal(s.route(), 'player');
    held(); assert.equal(s.route(), 'before', 'the press that leaves goes no further');
    s.tap(BACK); assert.equal(s.route(), 'earlier', 'a new press does');
  }
  // Another key between the repeats changes nothing; a gap ends the press.
  const s = setup();
  s.menu();
  s.down(BACK); s.wait(100); s.down(UP); s.wait(100); s.down(BACK); s.wait(700); s.down(BACK);
  assert.equal(s.list, false); assert.equal(s.shown, true);
  s.wait(750); s.down(BACK);
  assert.equal(s.shown, false); assert.equal(s.route(), 'player');
  s.wait(750); s.down(BACK); assert.equal(s.route(), 'before');
  // Holding Back on other screens still walks back as before.
  s.up(BACK); s.R.go('before'); s.R.go('before');
  const depth = s.R.stack.length;
  s.hold(BACK, 200);
  assert.equal(s.R.stack.length, depth - 3);
});

test('hidden controls ignore the pointer, and Back is not undone by hover or auto-hide', () => {
  const s = setup();
  s.menu(); s.tap(BACK); s.tap(BACK);
  assert.equal(s.shown, false);
  const calls = s.video.calls.length;
  for (const name of ['p-play', 'p-sub', 'p-seek', 'p-rew', 'p-restart']) {
    s.handlers.mouseover({target:s.node(name)});
    assert.equal(s.F.cur, null, name);
    s.handlers.click({target:s.node(name)});
  }
  s.wait(20000);
  assert.equal(s.shown, false); assert.equal(s.list, false);
  assert.deepEqual(s.seeks, []);
  assert.equal(s.video.calls.length, calls);
  s.tap(BACK); assert.equal(s.route(), 'before');
  // Visible controls respond, hide by themselves while playing, not while paused or under a list.
  const p = setup();
  p.tap(UP);
  p.handlers.mouseover({target:p.node('p-audio')}); assert.equal(p.key(), 'p-audio');
  p.press('p-sub'); p.wait(20000); assert.equal(p.list, true);
  p.tap(BACK); p.wait(4000); assert.equal(p.shown, true);
  p.wait(2000); assert.equal(p.shown, false);
  p.video.pause(); assert.equal(p.shown, true);
  p.wait(20000); assert.equal(p.shown, true);
});

test('a click beside an open list closes only the list', () => {
  const s = setup();
  s.menu();
  const calls = s.video.calls.length;
  s.video.dispatch('click');
  assert.equal(s.list, false); assert.equal(s.shown, true);
  s.menu();
  s.handlers.mouseover({target:s.node('p-play')});
  assert.notEqual(s.key(), 'p-play');
  s.handlers.click({target:s.node('p-play')});
  assert.equal(s.list, false);
  assert.equal(s.video.calls.length, calls);
  s.video.dispatch('click');
  assert.equal(s.video.paused, true, 'with nothing open the video toggles as before');
});

test('Back in the online search goes to the list first, and closing its keyboard is a press of its own', () => {
  const s = setup();
  s.menu(); s.select('sub-online');
  const field = s.node('sub-online-input');
  field.focus(); s.keyboard(true);
  s.keyboard(false); s.wait(20); s.tap(BACK);
  assert.ok(s.node('sub-online-input'), 'the late key of the press that closed the keyboard');
  s.wait(1000); s.tap(BACK);
  assert.ok(s.node('sub-timing')); assert.equal(s.list, true);
  s.tap(BACK); assert.equal(s.list, false); assert.equal(s.shown, true);
});

test('STOP and programmatic exits leave at once from any layer and drop the preview', () => {
  for (const leave of [s => s.tap(STOP), s => s.R.back(), s => s.R.root('before'), s => s.R.go('before')]) {
    const s = setup();
    s.timing(); s.press('timing-slider', 75);
    s.press('timing-field'); s.keyboard(true);
    leave(s);
    assert.equal(s.route(), 'before');
    assert.equal(s.F.modal, null);
    assert.equal(s.document.activeElement, s.body, 'the keyboard is let go');
    assert.equal(s.layer.textContent, '');
    s.keyboard(false); s.move(20); s.wait(5000);
  }
  // STOP is no Back: it leaves from every layer, also over the TV keyboard.
  const field = s => { s.menu(); s.select('sub-online'); s.node('sub-online-input').focus(); };
  const layers = {
    video:s => {}, controls:s => s.tap(UP), subtitles:s => s.menu(), audio:s => { s.tap(UP); s.select('p-audio'); },
    online:field, 'online with a keyboard':s => { field(s); s.keyboard(true); },
    'online, keyboard just closed':s => { field(s); s.keyboard(true); s.keyboard(false); },
    timing:s => s.timing(), 'timing with a keyboard':s => { s.timing(); s.press('timing-field'); s.keyboard(true); s.type('9.'); }
  };
  for (const [name, open] of Object.entries(layers)) for (const paused of [false, true]) {
    const s = setup();
    if (paused) s.video.pause();
    open(s);
    s.hold(STOP, 1000); s.up(STOP);
    assert.equal(s.route(), 'before', name);
    assert.equal(s.document.activeElement, s.body, name);
    s.keyboard(false);
    s.tap(BACK); assert.equal(s.route(), 'earlier', name + ': the next press is a new one');
  }
});

test('subtitles off and TV-drawn subtitles explain themselves and open no slider', () => {
  const off = setup({saved:null, subs:[{lang:'tur'}, {lang:'eng'}]});
  off.A.prefs.sub = 'off';
  off.menu();
  assert.equal(off.node('ps-1').classList.contains('on'), true);
  assert.match(off.text('sub-timing'), /Unavailable.*Choose a subtitle track first/);
  off.select('sub-timing');
  assert.equal(off.panel, null);
  assert.equal(off.key(), 'ps0', 'prompts for a track');
  assert.match(off.body.querySelector('#toast').textContent, /Choose a subtitle/);
  off.select('ps1');                     // no readable samples: the TV draws it
  assert.ok(off.luna.some(call => call.name === 'selectTrack'));
  off.menu();
  assert.match(off.text('sub-timing'), /Unavailable.*The TV draws these subtitles/);
  off.select('sub-timing');
  assert.equal(off.panel, null); assert.equal(off.list, true); assert.equal(off.key(), 'sub-timing');
  const live = setup({item:{kind:'live', id:3}, saved:null});
  assert.equal(live.node('sub-timing'), undefined);
  // Live controls follow the same rule for Back.
  assert.equal(live.shown, true);
  live.tap(BACK); assert.equal(live.route(), 'player');
  live.tap(BACK); assert.equal(live.route(), 'before');
});

// ---- embedded text

const SAMPLES = Array.from({length:600}, (_, i) => ({start:i, end:i + 1, offset:1000 + i * 10, size:6}));
const embedded = options => setup({saved:null, subs:[{lang:'eng', samples:SAMPLES}, {lang:'eng', name:'SDH', samples:SAMPLES}], ...options});
const index = request => (Number(/bytes=(\d+)/.exec(request.range)[1]) - 1000) / 10;
const answer = request => request.text(SAMPLES[index(request)], 'c' + index(request));
const pending = s => s.requests.filter(request => !request.aborted && !request.status);
// Answers reads one at a time as the overlay asks for them.
const serve = (s, ms = 4000) => { for (let t = 0; t < ms; t += 200) { s.wait(200); for (const request of pending(s)) answer(request); } };

const cached = options => { const s = embedded(options); s.at(100); s.at(100.5); s.at(101); s.wait(200); serve(s); return s; };

test('embedded captions: an unconfirmed preview never reads, so leaving it cannot cause a fallback', () => {
  for (const paused of [false, true]) {
    const s = cached();
    if (paused) s.video.pause();
    s.timing(); s.wait(1000);
    const before = s.requests.length;
    s.press('timing-slider', 60); assert.equal(s.layer.textContent, 'c103', 'loaded text moves at once');
    assert.doesNotMatch(s.hint, /Not loaded/);
    s.press('timing-slider', 100);
    assert.equal(s.layer.textContent, '');
    assert.match(s.hint, /Not loaded yet/, 'says why no caption shows');
    s.wait(600); assert.equal(s.requests.length, before, 'not after a rest');
    s.wait(20000); assert.equal(s.requests.length, before, 'nor a long one');
    s.hold(LEFT, 3000); s.up(LEFT); s.wait(5000);
    s.press('timing-field'); s.type('90'); s.wait(5000);
    assert.equal(s.requests.length, before);
    s.press('timing-slider', 60); assert.match(s.hint, /Tap for 0\.1 s/); assert.equal(s.layer.textContent, 'c103');
    s.press('timing-slider', 90); assert.match(s.hint, /Not loaded yet/);
    s.tap(BACK);
    assert.equal(s.panel, null); assert.equal(s.layer.textContent, 'c101', 'the loaded caption is back');
    s.wait(10000);
    assert.equal(s.requests.length, before);
    assert.deepEqual(pending(s), []);
    assert.match(s.text('sub-timing'), /In sync/, 'still drawn by Velvo');
    assert.deepEqual(s.seeks, []);
  }
});

test('embedded captions: the reader stays on the kept timing during a preview and its replies paint the preview', () => {
  const s = embedded();
  s.at(100); s.at(100.5); s.at(101); s.wait(200);
  assert.equal(index(s.requests[0]), 101);
  s.timing();
  s.press('timing-slider', 60);                      // 2 s earlier while 101 is loading
  assert.equal(s.requests[0].aborted, undefined);
  for (const expected of [101, 102, 103]) {
    const [request, ...more] = pending(s);
    assert.deepEqual(more, [], 'single flight');
    assert.equal(index(request), expected);
    answer(request);
    assert.equal(s.layer.textContent, expected === 103 ? 'c103' : '', 'only the previewed caption paints');
    s.wait(200);
  }
  serve(s, 6000);
  assert.equal(Math.max(...s.requests.map(index)), 119, 'the usual 18 s window');
  s.press('timing-slider', 100);
  s.at(110); s.wait(200); serve(s, 6000);
  assert.equal(Math.max(...s.requests.map(index)), 128, 'which follows playback, not the preview');
  assert.equal(new Set(s.requests.map(index)).size, s.requests.length, 'nothing is read twice');
  assert.ok(s.requests.every(request => !request.aborted));
});

test('embedded captions: Keep reads the shifted window, also for the value already previewed', () => {
  for (const paused of [false, true]) {
    const s = cached();
    if (paused) s.video.pause();
    s.timing(); s.press('timing-slider', 100); s.wait(5000);
    const before = s.requests.length;
    s.tap(OK); s.wait(200);
    assert.equal(s.requests.length, before + 1); assert.equal(index(s.requests.at(-1)), 221);
    answer(s.requests.at(-1));
    assert.equal(s.layer.textContent, 'c221');
    if (paused) { s.wait(5000); assert.equal(s.requests.length, before + 1, 'paused, only the caption on screen'); }
    else { serve(s, 6000); assert.equal(Math.max(...s.requests.map(index)), 239); }
  }
  // A read under way is left alone and the shifted one waits for it.
  const s = cached();
  s.timing(); s.press('timing-slider', 100);
  s.at(103); s.wait(200);
  const [late] = pending(s);
  assert.equal(index(late), 120);
  s.tap(OK); s.wait(1000);
  assert.deepEqual(pending(s), [late]);
  answer(late); s.wait(200);
  assert.deepEqual(pending(s).map(index), [223]);
});

test('embedded captions: the provider backoff holds after Keep and through later previews', () => {
  const s = cached();
  s.video.pause();
  s.timing(); s.press('timing-slider', 100); s.tap(OK); s.wait(200);
  const before = s.requests.length, request = s.requests.at(-1);
  assert.equal(index(request), 221);
  request.status = 509; request.readyState = 2; request.onreadystatechange();
  s.timing();
  for (let i = 0; i < 10; i++) { s.tap(LEFT); s.tap(RIGHT); }
  s.tap(BACK); s.wait(200);
  assert.equal(s.requests.length, before, 'moving the slider does not get around it');
  s.wait(3000);
  assert.equal(s.requests.length, before + 1);
  answer(s.requests.at(-1));
  assert.equal(s.layer.textContent, 'c221');
});

function reconnect(s, id = 'm2') {
  s.video.error = {code:2}; s.video.dispatch('error');
  s.wait(1);
  s.video.error = null; s.video.mediaId = id;
  s.video.dispatch('loadedmetadata'); s.video.dispatch('playing'); s.wait(200);
}

test('a kept offset survives restart and reconnect; a preview is dropped by the interruption', () => {
  for (const make of [() => setup(), () => { const s = embedded(); s.at(100); s.at(100.5); s.at(101); s.wait(200); serve(s); return s; }]) {
    const s = make();
    s.at(101.5); s.wait(200);
    s.timing(); s.press('timing-slider', 60); s.tap(OK);
    assert.equal(shift(s), 2);
    s.timing(); s.press('timing-slider', 40);
    s.press('timing-field'); s.keyboard(true); s.type('3.');
    s.video.error = {code:2}; s.video.dispatch('error');
    assert.equal(s.panel, null, 'closed as soon as the stream drops');
    assert.equal(s.lifted, false);
    s.keyboard(false);
    s.menu();
    assert.match(s.text('sub-timing'), /Available once the video reconnects/);
    s.tap(BACK);
    s.wait(1);
    s.video.error = null; s.video.mediaId = 'm2';
    s.video.dispatch('loadedmetadata'); s.video.dispatch('playing'); s.wait(200);
    s.at(101.5);
    assert.equal(shift(s), 2);
    if (!s.shown) s.tap(UP);
    s.select('p-restart');
    s.at(3.5); s.wait(100);
    if (!s.requests.length) assert.equal(shift(s), 2);
    s.menu(); assert.match(s.text('sub-timing'), /2\.0 s earlier/);
  }
});

test('another track, Off, a new download and another title start at zero; the same file keeps its timing', () => {
  const keep = s => { s.timing(); s.press('timing-slider', 60); s.tap(OK); s.menu(); assert.match(s.text('sub-timing'), /2\.0 s earlier/); };
  const zero = (s, label) => { s.menu(); assert.match(s.text('sub-timing'), /In sync/, label); };
  const e = embedded();
  e.at(100); e.at(100.5); e.at(101); e.wait(200);
  keep(e); e.select('ps0'); e.menu();
  assert.match(e.text('sub-timing'), /2\.0 s earlier/, 'the same track again');
  e.select('ps1'); zero(e, 'another track');
  e.select('ps0'); zero(e, 'not remembered for the earlier track');
  e.tap(BACK); keep(e); e.select('ps-1'); e.menu(); e.select('ps0'); zero(e, 'Off');

  const s = setup();
  keep(s); s.select('sub-saved'); s.menu();
  assert.match(s.text('sub-timing'), /2\.0 s earlier/, 'the same file again');
  // A replacement in the same language and slot, with the same text.
  s.A.externalSubtitle.saveKey('fixture-key');
  s.A.externalSubtitle.search = (item, lang, url, size, cb) => { cb(null, [{id:7, language:'en', release:'two'}]); return () => {}; };
  s.A.externalSubtitle.download = (row, cb) => { cb(null, EVERY_SECOND, s.A.parseSubtitleFile(EVERY_SECOND)); return () => {}; };
  s.select('sub-online'); s.select('sub-online-result-0');
  assert.equal(s.list, false);
  zero(s, 'new download');
  s.tap(BACK); s.at(50.5); s.wait(100);
  assert.equal(shift(s), 0);
  reconnect(s); keep(s); reconnect(s, 'm3'); s.menu();
  s.select('sub-saved'); s.menu();
  assert.match(s.text('sub-timing'), /2\.0 s earlier/, 'the same file after a reconnect');

  const queue = [{id:11, season:1, num:1, title:'One', ext:'mp4'}, {id:12, season:1, num:2, title:'Two', ext:'mp4'}];
  const show = setup({item:{kind:'series', id:11, seriesId:5, season:1, epNum:1}, queue});
  show.A.externalSubtitle.save({kind:'series', id:12, ext:'mp4', title:'Fixture', season:1, epNum:2}, {language:'en'}, EVERY_SECOND);
  show.at(1); show.at(2); show.at(3);
  keep(show); show.tap(BACK);
  show.timing(); show.press('timing-slider', 100);
  show.at(5999); show.video.dispatch('ended');   // the countdown ends the preview with the episode
  show.wait(3000);
  assert.equal(show.panel, null);
  show.ready(); show.at(10.5); show.wait(100);
  assert.equal(shift(show), 0);
  zero(show, 'next episode');
});

test('a failed read falls back to the TV: the panel closes and the kept offset waits for the overlay', () => {
  const s = embedded();
  s.at(100); s.at(100.5); s.at(101); s.wait(200); serve(s);
  s.timing(); s.press('timing-slider', 60); s.tap(OK);
  s.timing(); s.press('timing-slider', 100);
  s.at(110); s.wait(200);                            // a regular read at the kept offset
  const [request] = pending(s);
  request.status = 500; request.onerror();
  assert.equal(s.panel, null);
  assert.equal(s.layer.textContent, '');
  s.menu();
  assert.match(s.text('sub-timing'), /The TV draws these subtitles/);
  s.tap(BACK);
  reconnect(s);
  s.menu();
  assert.match(s.text('sub-timing'), /2\.0 s earlier/);
});

test('a switched profile or account cannot keep a preview', () => {
  for (const change of [s => { s.A.profileId = 'p2'; }, s => { s.A.creds = {...account}; }]) {
    const s = setup();
    s.at(100.5); s.timing(); s.press('timing-slider', 60);
    change(s);
    s.press('timing-slider', 75); s.tap(OK);
    assert.equal(s.panel, null);
    assert.equal(shift(s), 0);
  }
});

test('automatic English still starts by itself and never replaces Off or another choice', () => {
  const s = embedded();
  assert.deepEqual(s.requests, []);
  s.at(1); s.at(1.5); s.at(2); s.wait(200);
  assert.equal(s.requests.length, 1);
  s.timing(); s.tap(RIGHT); s.tap(OK);
  s.menu(); s.select('ps-1');
  s.at(5); s.at(6); s.at(7); s.wait(2000);
  s.menu();
  assert.match(s.text('sub-timing'), /Choose a subtitle/);
});

// ---- automatic sync, with the synthetic tracks of subtitle-sync-fixture.cjs

const LINES = script(1);
// Numbered captions, late by the given seconds for the video.
const spoken = (late, lines = LINES) => srt(lines.map((c, i) => [c.start + late, c.end + late, 'line ' + i]));
const other = (seed, extra) => ({lang:['tur', 'hin', 'ara', 'fra'][seed % 4], type:'altyazı', codec:'tx3g',
  samples:render(LINES, seed).map((c, i) => ({...c, offset:1000 + i * 20, size:20})), ...extra});
const film = (options = {}) => setup({saved:spoken(5), subs:[1, 2, 3, 4].map(n => other(n)), probe:{container:'mp4'}, duration:10263, ...options});
const LINE = 700, during = LINES[LINE].start + 0.2; // a moment within one line
// Presses Sync automatically and lets the comparison finish.
const auto = s => { s.press('timing-auto'); s.wait(3000); };
const untouched = (s, calls, requests = 0) => {
  assert.equal(s.video.calls.length, calls);
  assert.deepEqual(s.seeks, []);
  assert.equal(s.requests.length, requests);
};

test('Sync automatically previews the shift against the same file, and OK keeps it', () => {
  for (const paused of [false, true]) {
    const s = film();
    s.at(during); s.wait(100);
    if (paused) s.video.pause();
    const calls = s.video.calls.length, saved = s.A.store.get(s.A.pk('velvo_external_subtitles'));
    s.menu(); s.select('sub-timing');
    assert.equal(s.text('timing-auto'), 'Sync automatically');
    s.tap(UP); for (let i = 0; i < 4; i++) s.tap(RIGHT);
    assert.equal(s.key(), 'timing-auto');
    s.tap(OK);
    assert.equal(s.hint, 'Comparing timing…');
    assert.equal(s.out, 'In sync', 'nothing moves while it compares');
    s.wait(3000);
    assert.equal(s.out, '5.0 s earlier');
    assert.equal(s.input.value, '5.0');
    assert.equal(s.layer.textContent, 'line ' + LINE);
    assert.match(s.hint, /^Preview ready/);
    assert.equal(s.key(), 'timing-slider');
    assert.ok(s.panel, 'nothing is kept without OK');
    s.tap(OK);
    assert.equal(s.panel, null);
    assert.equal(s.layer.textContent, 'line ' + LINE);
    s.menu(); assert.match(s.text('sub-timing'), /5\.0 s earlier/);
    untouched(s, calls);
    assert.equal(s.video.paused, paused);
    assert.deepEqual(s.A.store.get(s.A.pk('velvo_external_subtitles')), saved, 'the saved file is untouched');
  }
});

test('the answer is absolute: a kept or previewed value is never added to it, in either direction', () => {
  for (const [late, text] of [[5, '5.0 s earlier'], [-7.5, '7.5 s later'], [0, 'In sync']]) {
    const s = film({saved:spoken(late, LINES)});
    s.timing(); s.press('timing-slider', 60); s.tap(OK);        // 2 s earlier, kept
    s.timing(); s.press('timing-slider', 25);                   // 5 s later, previewed
    auto(s);
    assert.equal(s.out, text);
    s.tap(OK);
    s.timing(); assert.equal(s.out, text);
  }
  const s = film();
  s.timing(); s.press('timing-slider', 75); s.tap(OK);
  s.timing(); auto(s);
  assert.equal(s.hint, 'Already matches the built-in subtitles.');
  assert.equal(s.out, '5.0 s earlier');
});

test('Back drops the preview; Undo after Keep returns the earlier value for this track only', () => {
  const s = film();
  s.at(during);
  s.timing(); s.press('timing-slider', 60); s.tap(OK);
  s.timing(); auto(s); s.tap(BACK);
  assert.equal(s.panel, null);
  assert.equal(s.key(), 'sub-timing');
  assert.match(s.text('sub-timing'), /2\.0 s earlier/, 'back to the kept value');
  s.select('sub-timing');
  assert.equal(s.text('timing-auto'), 'Sync automatically', 'nothing kept, nothing to undo');
  auto(s); s.wait(800); assert.equal(s.out, '5.0 s earlier'); s.tap(OK);
  // A look without a change leaves Undo in place, also after a reconnect.
  s.timing(); s.tap(OK);
  s.video.error = {code:2}; s.video.dispatch('error'); s.wait(1);
  s.video.error = null; s.video.mediaId = 'm2'; s.ready(); s.at(during);
  s.timing();
  assert.equal(s.text('timing-auto'), 'Undo sync');
  s.press('timing-auto');
  assert.equal(s.out, '2.0 s earlier');
  assert.equal(s.hint, 'Automatic sync undone.');
  assert.equal(s.text('timing-auto'), 'Sync automatically');
  s.tap(BACK);
  assert.match(s.text('sub-timing'), /2\.0 s earlier/, 'undone at once');

  // A manual change replaces it, and another track or title never sees it.
  const kept = () => { const n = film(); n.timing(); auto(n); n.wait(800); n.tap(OK); n.menu(); assert.match(n.text('sub-timing'), /5\.0 s earlier/); return n; };
  const manual = kept(); manual.select('sub-timing'); manual.tap(RIGHT); manual.tap(OK); manual.timing();
  assert.equal(manual.text('timing-auto'), 'Sync automatically');
  const switched = kept(); switched.select('sub-saved'); switched.menu(); switched.select('sub-timing');
  assert.equal(switched.text('timing-auto'), 'Undo sync', 'the same file again keeps its timing');
  switched.tap(BACK); switched.select('ps0'); switched.menu(); switched.select('sub-saved'); switched.timing();
  assert.deepEqual([switched.out, switched.text('timing-auto')], ['In sync', 'Sync automatically'], 'after another track');
});

test('only a kept suggestion offers Undo: a value set by hand after it is a manual one', () => {
  // 2.0 s kept by hand, then a suggestion on screen.
  const suggested = (late = 5) => {
    const s = film({saved:spoken(late)});
    s.timing(); s.press('timing-slider', 60); s.tap(OK);
    s.timing(); auto(s); s.wait(800);
    return s;
  };
  // Keeps the value and opens the panel again.
  const reopened = (s, out, label) => {
    if (s.key() !== 'timing-slider') s.F.set(s.node('timing-slider'));
    s.tap(OK);
    assert.equal(s.panel, null, label);
    s.timing();
    assert.equal(s.out, out, label);
    return s.text('timing-auto');
  };

  const manual = {
    reset:[s => s.press('timing-reset'), 'In sync'],
    typed:[s => { s.press('timing-field'); s.type('3'); }, '3.0 s earlier'],
    nudged:[s => s.tap(LEFT), '4.9 s earlier'],
    side:[s => s.press('timing-later'), '5.0 s later'],
    dragged:[s => { s.node('timing-slider').dispatch('mousedown', {target:s.node('timing-slider'), clientX:50, button:0}); s.move(70); s.handlers.mouseup({}); }, '4.0 s earlier'],
    'away and back':[s => { s.tap(LEFT); s.tap(RIGHT); }, '5.0 s earlier'],
    'reset, then typed again':[s => { s.press('timing-reset'); s.press('timing-field'); s.type('5'); }, '5.0 s earlier']
  };
  for (const [name, [act, out]] of Object.entries(manual)) {
    const s = suggested();
    act(s);
    assert.equal(s.out, out, name);
    assert.equal(reopened(s, out, name), 'Sync automatically', name);
  }

  // Dismissing typed text brings the suggestion back, as does the same text.
  const same = {
    dismissed:s => { s.press('timing-field'); s.type('3'); s.tap(BACK); },
    'dismissed with the TV keyboard':s => { s.press('timing-field'); s.keyboard(true); s.type('3'); s.input.blur(); s.keyboard(false); s.up(BACK); s.wait(1000); },
    'unusable text dismissed':s => { s.press('timing-field'); s.type('3x'); s.tap(BACK); },
    'typed alike':s => { s.press('timing-field'); s.type('5.0'); },
    untouched:() => {}
  };
  for (const [name, act] of Object.entries(same)) {
    const s = suggested();
    act(s);
    assert.ok(s.panel, name);
    assert.equal(s.out, '5.0 s earlier', name);
    assert.equal(reopened(s, '5.0 s earlier', name), 'Undo sync', name);
    s.press('timing-auto');
    assert.equal(s.out, '2.0 s earlier', name);
  }
  // Dismissing text typed over a manual value does not make it a suggestion.
  const over = suggested();
  over.tap(LEFT); over.press('timing-field'); over.type('3'); over.tap(BACK);
  assert.equal(reopened(over, '4.9 s earlier'), 'Sync automatically');

  // Zero is a suggestion like any other, but not after Reset, although that
  // changes nothing on screen.
  const cleared = suggested(0);
  assert.equal(cleared.out, 'In sync');
  cleared.press('timing-reset');
  assert.equal(reopened(cleared, 'In sync'), 'Sync automatically');
  const zero = suggested(0);
  assert.equal(reopened(zero, 'In sync'), 'Undo sync');
  zero.press('timing-auto');
  assert.equal(zero.out, '2.0 s earlier');

  // Keeping the value already kept leaves Undo, however it was reached.
  const kept = suggested();
  assert.equal(reopened(kept, '5.0 s earlier'), 'Undo sync');
  kept.tap(LEFT); kept.tap(RIGHT);
  assert.equal(reopened(kept, '5.0 s earlier'), 'Undo sync');
  const still = suggested(0);
  assert.equal(reopened(still, 'In sync'), 'Undo sync');
  still.press('timing-reset');
  assert.equal(reopened(still, 'In sync'), 'Undo sync', 'Reset of a kept zero changes nothing');
  // Another value replaces it.
  kept.press('timing-reset');
  assert.equal(reopened(kept, 'In sync'), 'Sync automatically');
});

test('a second OK right after the answer keeps nothing', () => {
  const s = film();
  s.timing(); s.select('timing-auto');
  for (let i = 0; i < 40 && s.key() !== 'timing-slider'; i++) s.wait(10);
  s.tap(OK);
  assert.ok(s.panel, 'pressed before the preview could be seen');
  s.wait(700); s.tap(OK);
  assert.equal(s.panel, null);
});

test('any manual change ends a running comparison, whose answer is then ignored', () => {
  const acts = {
    step:s => { s.press('timing-slider', 60); }, reset:s => s.press('timing-reset'), side:s => s.press('timing-earlier'),
    typed:s => { s.press('timing-field'); s.type('3'); }, back:s => s.tap(BACK), stop:s => s.tap(STOP),
    drop:s => { s.video.error = {code:2}; s.video.dispatch('error'); }
  };
  for (const [name, act] of Object.entries(acts)) {
    const s = film();
    s.at(during);
    s.timing();
    s.press('timing-auto'); s.wait(6);
    assert.equal(s.hint, 'Comparing timing…');
    act(s);
    const out = s.panel && s.out;
    s.wait(3000);
    if (s.panel) { assert.equal(s.out, out, name); assert.doesNotMatch(s.hint, /Comparing|ready/, name); }
    assert.notEqual(out, '5.0 s earlier');
  }
  // Media keys and the pointer beside the panel leave it running.
  const s = film();
  s.timing(); s.press('timing-auto'); s.tap(19); s.press('timing-auto'); s.wait(3000);
  assert.equal(s.out, '5.0 s earlier');
  assert.equal(s.video.paused, true);
  // Another account or profile cannot receive it.
  const left = film();
  left.timing(); left.press('timing-auto'); left.A.profileId = 'p2'; left.wait(3000);
  assert.equal(left.out, 'In sync');
});

test('without a usable reference each reason is stated and the preview, typed text and manual controls stay', () => {
  const sparse = {...other(1), samples:other(1).samples.slice(0, 40)};
  const reasons = [
    [{subs:[]}, /no built-in subtitles/],                                             // none in the file
    [{subs:[other(1, {samples:undefined}), other(2, {samples:undefined})]}, /built-in subtitles, but their timing cannot be read/], // labels only
    [{subs:[other(1, {forced:true})]}, /timing cannot be read/],
    [{subs:[], probe:{status:'hata'}}, /could not be read/],
    [{subs:[], probe:{status:'yok'}}, /could not be read/],
    [{probe:null}, /Still reading/],
    [{subs:[sparse]}, /too few captions/],
    [{subs:[other(1, {samples:render(script(900), 1)})]}, /No clear match/],
    [{subs:[other(1), other(2, {samples:render(LINES, 2, {shift:9})})]}, /disagree/],
    [{subs:[other(1, {samples:other(1).samples.filter(c => c.start < 6336)})]}, /only part of the video/],
    [{subs:[other(1, {samples:other(1).samples.map(c => c.start > 5000 ? {start:c.start + 20, end:c.end + 20} : c)})]}, /changes during the video/],
    [{subs:[other(1, {samples:render(LINES, 1, {shift:180})})]}, /over 120 seconds/]
  ];
  for (const [options, reason] of reasons) {
    const s = film(options);
    if (options.probe === null) {                                                     // captions chosen while the tracks are read
      s.menu(); s.select('sub-saved');
    }
    const calls = s.video.calls.length;
    s.timing(); s.press('timing-slider', 60);
    auto(s);
    assert.match(s.hint, reason);
    assert.equal(s.out, '2.0 s earlier', String(reason));
    assert.equal(s.key(), 'timing-auto');
    s.press('timing-slider', 75);
    assert.match(s.hint, /Tap for 0\.1 s/, 'the hint returns');
    s.tap(OK);
    s.menu(); assert.match(s.text('sub-timing'), /5\.0 s earlier/);
    untouched(s, calls);
  }
  // Unusable text stays for correction when there is no answer, and an answer replaces it.
  for (const [options, field, out] of [[{subs:[]}, '3.', /Enter 0/], [{}, '5.0', /5\.0 s earlier/]]) {
    const s = film(options);
    s.timing(); s.press('timing-field'); s.type('3.'); auto(s);
    assert.equal(s.input.value, field);
    assert.match(s.out, out);
  }
});

test('only downloaded captions offer it, for movies and episodes, manual or automatic', () => {
  const e = embedded();
  e.at(100); e.at(100.5); e.at(101); e.wait(200);
  e.timing();
  assert.equal(e.node('timing-auto'), undefined);
  const item = {kind:'series', id:11, seriesId:5, season:1, epNum:1};
  const show = film({item});
  show.timing(); auto(show);
  assert.equal(show.out, '5.0 s earlier');
  // Found by itself after playback began, then replaced by hand.
  const s = film({saved:null, item:{imdbId:'tt1234567', listing:{title:'Fixture', year:'2020', imdbId:'tt1234567'}}});
  let row = 7, text = spoken(5);
  s.A.externalSubtitle.saveKey('fixture-key');
  s.A.externalSubtitle.search = (it, lang, url, size, cb) => { cb(null, [{id:row, language:'en', release:'r'}]); return () => {}; };
  s.A.externalSubtitle.download = (r, cb) => { cb(null, text, s.A.parseSubtitleFile(text)); return () => {}; };
  s.A.externalSubtitle.reserve = () => true;
  s.at(100); s.at(100.5); s.at(101); s.wait(3000);
  s.timing(); auto(s); assert.equal(s.out, '5.0 s earlier'); s.wait(800); s.tap(OK);
  text = spoken(-3); row = 8;
  s.menu(); s.select('sub-online'); if (s.node('sub-online-result-0')) s.select('sub-online-result-0');
  s.timing();
  assert.deepEqual([s.out, s.text('timing-auto')], ['In sync', 'Sync automatically']);
  auto(s); assert.equal(s.out, '3.0 s later');
});

test('MKV: automatic English that never opened a track asks the active relay, once and only on demand', () => {
  const RELAY = 'http://127.0.0.1:5/' + 'a'.repeat(48);
  const track = (number, extra) => ({lang:'tur', type:'altyazı', codec:'S_TEXT/UTF8', number, nativeOnly:number === 3, forced:number === 9, ...extra});
  const mkv = {segmentStart:50, cuesOffset:80000, secondsPerTick:0.001};
  const open = (options = {}) => film({subs:[3, 4, 5, 6, 9].map(n => track(n)), probe:{container:'mkv', mkv}, relay:RELAY, ...options});
  const times = seed => render(LINES, seed).flatMap(c => [Math.round(c.start * 1000), Math.round(c.end * 1000)]);
  const reply = (s, body) => { const xhr = s.requests.at(-1); xhr.status = 200; xhr.responseText = JSON.stringify(body); xhr.onload(); };
  const good = {status:'ok', tracks:[3, 4, 5, 6].map(n => ({track:n, times:times(n)}))};

  const s = open();
  s.at(during); s.wait(5000);
  s.timing(); s.wait(5000);
  assert.deepEqual(s.requests, [], 'nothing before it is asked for');
  s.press('timing-auto'); s.wait(10);
  assert.deepEqual(s.requests.map(r => [r.url, r.range]), [[RELAY + '/subtitle-times', undefined]]);
  assert.equal(s.hint, 'Comparing timing…');
  reply(s, good); s.wait(3000);
  assert.equal(s.out, '5.0 s earlier');
  s.tap(OK);
  assert.equal(s.requests.length, 1);

  // Tracks of another number or a forced one do not count as this file's.
  const strange = open();
  strange.timing(); strange.press('timing-auto'); strange.wait(10);
  reply(strange, {status:'ok', tracks:[{track:12, times:times(1)}, {track:9, times:times(2)}]}); strange.wait(3000);
  assert.match(strange.hint, /timing cannot be read/);
  // Each miss has its own explanation, and nothing else is requested.
  const image = {codec:'S_HDMV/PGS'};
  for (const [body, reason, extra] of [[{status:'missing'}, /not loaded/], [{status:'missing'}, /cannot be read/, image], [{status:'pending'}, /Still reading/],
    [{status:'no-times'}, /cannot be read/], [{status:'no-tracks'}, /cannot be read/]]) {
    const m = open(extra && {subs:[4, 5].map(n => track(n, extra))});
    m.timing(); m.press('timing-slider', 60); m.press('timing-auto'); m.wait(10);
    reply(m, body); m.wait(3000);
    assert.match(m.hint, reason, JSON.stringify(body));
    assert.equal(m.out, '2.0 s earlier');
    assert.equal(m.requests.length, 1);
  }
  // Canceled while the relay answers: aborted, and a late reply is ignored.
  for (const act of [x => x.tap(BACK), x => x.press('timing-slider', 60), x => { x.video.error = {code:2}; x.video.dispatch('error'); }]) {
    const c = open();
    c.timing(); c.press('timing-auto'); c.wait(10);
    const xhr = c.requests[0];
    act(c);
    assert.equal(xhr.aborted, true);
    xhr.status = 200; xhr.responseText = JSON.stringify(good); xhr.onload(); c.wait(3000);
    if (c.panel) assert.equal(c.out, '2.0 s earlier');
  }
  // Direct playback has no relay to ask, and an index read earlier is used as it is.
  const direct = open({relay:null});
  direct.timing(); auto(direct);
  assert.match(direct.hint, /not loaded/);
  const cached = open({subs:[4, 5].map(n => track(n, {mkvIndex:{total:90000, samples:render(LINES, n)}}))});
  cached.timing(); auto(cached);
  assert.equal(cached.out, '5.0 s earlier');
  assert.deepEqual([direct.requests, cached.requests], [[], []]);
  // After a reconnect playback is direct: the old route is never asked again.
  const gone = open();
  gone.video.error = {code:2}; gone.video.dispatch('error'); gone.wait(1);
  gone.video.error = null; gone.video.mediaId = 'm2'; gone.ready(); gone.at(during);
  gone.timing(); auto(gone);
  assert.match(gone.hint, /not loaded/);
  assert.deepEqual(gone.requests, []);
});

test('MKV: a subtitle downloaded from the search syncs with one relay request and no built-in track opened', () => {
  const RELAY = 'http://127.0.0.1:5/' + 'b'.repeat(48), LABELS = ['tur', 'hin', 'ara', 'fra'];
  for (const [late, text] of [[5, '5.0 s earlier'], [-7.5, '7.5 s later']]) {
    const s = film({saved:null, item:{ext:'mkv'}, relay:RELAY,
      subs:LABELS.map((lang, i) => ({lang, type:'altyazı', codec:'S_TEXT/UTF8', number:i + 3, nativeOnly:false, forced:false})),
      probe:{container:'mkv', mkv:{segmentStart:50, cuesOffset:80000, secondsPerTick:0.001}}});
    const asked = [], download = spoken(late);
    s.A.externalSubtitle.saveKey('fixture-key');
    s.A.externalSubtitle.search = (item, lang, url, size, cb) => { asked.push('search ' + lang); cb(null, [{id:7, language:'en', release:'r'}]); return () => {}; };
    s.A.externalSubtitle.download = (row, cb) => { asked.push('download ' + row.id); cb(null, download, s.A.parseSubtitleFile(download)); return () => {}; };
    assert.equal(s.video.duration, 10263);
    s.at(during); s.wait(100);
    const calls = s.video.calls.length;
    s.menu();
    const rows = LABELS.map((_, i) => s.node('ps' + i));
    assert.equal(new Set(rows.map(row => row.textContent)).size, 4, 'four languages');
    assert.ok(rows.every(row => !/English/.test(row.textContent) && !row.classList.contains('on')), 'none of them English or on');
    s.select('sub-online');
    assert.deepEqual(asked, ['search en', 'download 7']);
    s.at(during); s.wait(5000);
    s.menu();
    assert.ok(LABELS.every((_, i) => !s.node('ps' + i).classList.contains('on')));
    assert.ok(s.node('sub-saved').classList.contains('on'), 'the download is active');
    s.select('sub-timing');
    s.press('timing-slider', 60);                               // previewed, never added to the answer
    assert.deepEqual(s.requests, []);
    s.press('timing-auto'); s.wait(10);
    assert.deepEqual(s.requests.map(r => r.url), [RELAY + '/subtitle-times']);
    const xhr = s.requests[0];
    xhr.status = 200;
    xhr.responseText = JSON.stringify({status:'ok', tracks:[3, 4, 5, 6].map(n => ({track:n, times:render(LINES, n).flatMap(c => [Math.round(c.start * 1000), Math.round(c.end * 1000)])}))});
    xhr.onload(); s.wait(3000);
    assert.equal(s.out, text);
    assert.match(s.hint, /^Preview ready/);
    assert.equal(s.layer.textContent, 'line ' + LINE);
    s.tap(OK);
    assert.equal(s.panel, null);
    s.at(during + 0.1);
    assert.equal(s.layer.textContent, 'line ' + LINE);
    s.menu();
    assert.ok(s.text('sub-timing').includes(text));
    untouched(s, calls, 1);
  }
});

test('automatic sync speaks Turkish too', () => {
  const s = film();
  s.A.lang = 'tr';
  s.timing();
  assert.equal(s.text('timing-auto'), 'Otomatik eşitle');
  auto(s);
  assert.equal(s.out, '5,0 sn erken');
  assert.match(s.hint, /^Önizleme hazır/);
  s.wait(800); s.tap(OK); s.timing();
  assert.equal(s.text('timing-auto'), 'Eşitlemeyi geri al');
});

// ---- automatic sync with a speed conversion: a file for 23.976 frames per
// second on a video with 25, whose own tracks have every line at its time in
// the file * PAL - 0.2 s

const PAL = 24000 / 25025, PAL_TEXT = 'Speed 23.976 → 25 fps';
const due = (time, shift = 0.2) => time * PAL - shift;
const quick = (seed, shift = 0.2) => render(LINES.map(c => ({start:due(c.start, shift), end:due(c.end, shift)})), seed);
const pal = (options = {}, shift = 0.2) => film({saved:spoken(0), subs:[1, 2, 3, 4].map(n => other(n, {samples:quick(n, shift)})), ...options});
// Shows the conversion on screen, or keeps it.
const suggest = s => { s.timing(); auto(s); s.wait(800); assert.equal(s.speed, PAL_TEXT); return s; };
const keep = s => { suggest(s); s.tap(OK); assert.equal(s.panel, null); return s; };
// Whether a line is on screen exactly from its converted start to its end.
const PLACES = [2, 350, LINE, 1050, LINES.length - 2];
const inStep = (s, shift = 0.2, label = '') => {
  for (const i of PLACES) {
    const {start, end} = LINES[i], has = time => { s.at(time); s.wait(100); return s.layer.textContent.split('\n').includes('line ' + i); };
    assert.deepEqual([has(due(start, shift) - 0.02), has(due(start, shift) + 0.02), has(due(end, shift) - 0.02), has(due(end, shift) + 0.02)],
      [false, true, true, false], `${label} line ${i}`);
  }
};
const plain = (s, tenths, label = '') => { s.at(LINES[LINE].start - tenths / 10 + 0.05); s.wait(100); assert.equal(s.layer.textContent, 'line ' + LINE, label); };

test('a speed conversion is named together with the remaining shift, in both languages', () => {
  const {A} = loadApp({scripts:['i18n', 'subtitle-sync', 'subtitle-timing']}), T = A.subtitleTiming, rates = Array.from(A.subtitleSync.rates, r => r.rate);
  assert.deepEqual([T.describe(2, rates[0]), T.describe(-31, rates[2]), T.describe(0, rates[5]), T.describe(0, 1), T.speed(1)],
    ['Speed 23.976 → 25 fps · 0.2 s earlier', 'Speed 25 → 23.976 fps · 3.1 s later', 'Speed 24 → 23.976 fps · no shift', 'In sync', '']);
  A.lang = 'tr';
  assert.deepEqual([T.describe(2, rates[0]), T.describe(-31, rates[2]), T.describe(0, rates[1]), T.describe(0, 1)],
    ['Hız 23,976 → 25 fps · 0,2 sn erken', 'Hız 25 → 23,976 fps · 3,1 sn geç', 'Hız 24 → 25 fps · kaydırma yok', 'Eşzamanlı']);
});

test('Sync automatically previews speed and shift together, right from beginning to end, and OK keeps both', () => {
  for (const paused of [false, true]) {
    const s = pal();
    s.at(due(LINES[LINE].start) + 0.1); s.wait(100);
    if (paused) s.video.pause();
    const calls = s.video.calls.length, saved = JSON.stringify(s.A.store.get(s.A.pk('velvo_external_subtitles')));
    s.timing();
    assert.equal(s.speed, '');
    auto(s);
    assert.deepEqual([s.speed, s.out, s.input.value, s.key()], [PAL_TEXT, '0.2 s earlier', '0.2', 'timing-slider']);
    assert.match(s.hint, /^Preview ready with a speed correction/);
    assert.equal(s.node('timing-slider').getAttribute('aria-valuetext'), PAL_TEXT + ' · 0.2 s earlier');
    assert.equal(s.layer.textContent, 'line ' + LINE, 'on screen at once');
    inStep(s, 0.2, 'preview');
    s.wait(800); s.tap(OK);
    assert.equal(s.panel, null);
    assert.equal(s.body.querySelector('#toast').textContent, 'Subtitle timing: ' + PAL_TEXT + ' · 0.2 s earlier');
    inStep(s, 0.2, 'kept');
    s.menu();
    assert.match(s.text('sub-timing'), /0\.2 s earlier.*Speed 23\.976 → 25 fps/);
    s.select('sub-timing');
    assert.deepEqual([s.speed, s.out, s.text('timing-auto')], [PAL_TEXT, '0.2 s earlier', 'Undo sync']);
    untouched(s, calls);
    assert.equal(s.video.paused, paused);
    assert.equal(JSON.stringify(s.A.store.get(s.A.pk('velvo_external_subtitles'))), saved, 'the saved file is untouched');
  }
});

test('Back and Undo take back speed and shift together', () => {
  const s = pal();
  s.timing(); s.press('timing-slider', 60); s.tap(OK);            // 2 s earlier, by hand
  suggest(s); s.tap(BACK);
  assert.equal(s.key(), 'sub-timing');
  assert.match(s.text('sub-timing'), /2\.0 s earlier$/, 'no speed in the list');
  plain(s, 20, 'Back');
  s.tap(BACK);
  keep(s); inStep(s);
  // A look without a change and an interrupted preview leave it as kept.
  s.timing(); s.tap(OK);
  s.timing(); s.press('timing-reset'); s.tap(BACK); s.tap(BACK);
  inStep(s, 0.2, 'after Back');
  s.timing(); s.press('timing-auto');
  assert.deepEqual([s.speed, s.out, s.hint, s.text('timing-auto')], ['', '2.0 s earlier', 'Automatic sync undone.', 'Sync automatically']);
  plain(s, 20, 'Undo');
  s.tap(BACK); s.tap(BACK);
  plain(s, 20, 'undone at once');
  s.menu(); assert.match(s.text('sub-timing'), /2\.0 s earlier$/);
});

test('a speed without a remaining shift is kept, reset and undone like any other', () => {
  const zero = () => pal({}, 0);
  const s = keep(zero());
  inStep(s, 0, 'kept');
  s.timing();
  assert.deepEqual([s.speed, s.out, s.input.value, s.text('timing-auto')], [PAL_TEXT, 'no shift', '0.0', 'Undo sync']);
  s.press('timing-auto');
  assert.deepEqual([s.speed, s.out], ['', 'In sync']);
  plain(s, 0, 'Undo');
  // Reset removes the speed although the shift is zero already.
  const reset = suggest(zero());
  reset.press('timing-reset');
  assert.deepEqual([reset.speed, reset.out], ['', 'In sync']);
  plain(reset, 0, 'Reset');
  reset.tap(BACK); reset.tap(BACK);
  const kept = keep(zero());
  kept.timing(); kept.press('timing-reset'); kept.tap(OK); kept.timing();
  assert.deepEqual([kept.speed, kept.out, kept.text('timing-auto')], ['', 'In sync', 'Sync automatically']);
  plain(kept, 0, 'Reset, kept');
});

test('tuning by hand moves the shift and leaves the speed; another sync replaces both', () => {
  const acts = {
    nudged:[s => s.tap(RIGHT), 0.3], typed:[s => { s.press('timing-field'); s.type('1.5'); s.tap(OK); }, 1.5],
    side:[s => s.press('timing-later'), -0.2], dragged:[s => s.press('timing-slider', 25), -5]
  };
  for (const [name, [act, shift]] of Object.entries(acts)) {
    const s = suggest(pal());
    act(s);
    assert.equal(s.speed, PAL_TEXT, name);
    inStep(s, shift, name);
    s.F.set(s.node('timing-slider')); s.tap(OK);
    inStep(s, shift, name + ', kept');
    s.timing();
    assert.deepEqual([s.speed, s.text('timing-auto')], [PAL_TEXT, 'Sync automatically'], name + ' is a manual change');
    auto(s);
    assert.deepEqual([s.speed, s.out], [PAL_TEXT, '0.2 s earlier'], 'never added to what is applied');
    s.tap(BACK); s.tap(BACK);
    inStep(s, shift, name + ', after Back');
  }
  // Dismissed text brings the suggestion back whole.
  const typed = suggest(pal());
  typed.press('timing-field'); typed.type('3'); typed.tap(BACK);
  assert.deepEqual([typed.speed, typed.out], [PAL_TEXT, '0.2 s earlier']);
  typed.F.set(typed.node('timing-slider')); typed.tap(OK); typed.timing();
  assert.equal(typed.text('timing-auto'), 'Undo sync');
  // The same answer again, then one without a speed.
  const again = suggest(pal());
  again.tap(LEFT); again.tap(OK); again.timing(); again.tap(RIGHT); auto(again);
  assert.equal(again.hint, 'Already matches the built-in subtitles.');
  again.tap(OK);
  again.A.subtitleSync.find = (cues, tracks, duration, cb) => { cb({state:'match', tenths:2}); return () => {}; };
  again.timing(); if (again.text('timing-auto') === 'Undo sync') again.press('timing-auto');
  auto(again);
  assert.deepEqual([again.speed, again.out], ['', '0.2 s earlier'], 'a fixed shift removes the speed');
  assert.match(again.hint, /^Preview ready\. /);
});

test('a kept speed survives restart, reconnect and the same file; everything new starts without one', () => {
  const s = keep(pal());
  suggestReset(s);
  s.video.error = {code:2}; s.video.dispatch('error');
  assert.equal(s.panel, null, 'the preview goes with the stream');
  s.wait(1); s.video.error = null; s.video.mediaId = 'm2'; s.ready();
  inStep(s, 0.2, 'reconnect');
  if (!s.shown) s.tap(UP);
  s.select('p-restart'); s.wait(200);
  inStep(s, 0.2, 'restart');
  s.menu(); s.select('sub-saved');
  inStep(s, 0.2, 'the same file');
  s.timing(); assert.deepEqual([s.speed, s.text('timing-auto')], [PAL_TEXT, 'Undo sync']); s.tap(BACK); s.tap(BACK);
  const clean = (n, label) => { n.timing(); assert.deepEqual([n.speed, n.out, n.text('timing-auto')], ['', 'In sync', 'Sync automatically'], label); n.tap(BACK); n.tap(BACK); plain(n, 0, label); };
  s.menu(); s.select('ps0'); s.menu(); s.select('sub-saved'); clean(s, 'after another track');
  keep(s); s.menu(); s.select('ps-1'); s.menu(); s.select('sub-saved'); clean(s, 'after Off');
  // The same text, downloaded again.
  keep(s);
  s.A.externalSubtitle.saveKey('fixture-key');
  s.A.externalSubtitle.search = (it, lang, url, size, cb) => { cb(null, [{id:8, language:'en', release:'r'}]); return () => {}; };
  s.A.externalSubtitle.download = (row, cb) => { cb(null, spoken(0), s.A.parseSubtitleFile(spoken(0))); return () => {}; };
  s.menu(); s.select('sub-online'); if (s.node('sub-online-result-0')) s.select('sub-online-result-0');
  clean(s, 'a new download');

  const queue = [{id:11, season:1, num:1, title:'One', ext:'mp4'}, {id:12, season:1, num:2, title:'Two', ext:'mp4'}];
  const show = pal({item:{kind:'series', id:11, seriesId:5, season:1, epNum:1}, queue});
  show.A.externalSubtitle.save({kind:'series', id:12, ext:'mp4', title:'Fixture', season:1, epNum:2}, {language:'en'}, spoken(0));
  show.at(1); show.at(2); show.at(3);
  keep(show); suggestReset(show);
  show.at(10262); show.video.dispatch('ended'); show.wait(3000);
  show.ready(); clean(show, 'next episode');
});
// Leaves Reset on screen as an unconfirmed preview.
const suggestReset = s => { s.timing(); s.press('timing-reset'); assert.equal(s.speed, ''); };

test('nothing of a running or finished search for a speed reaches a changed player', () => {
  const acts = {
    step:s => s.press('timing-slider', 60), reset:s => s.press('timing-reset'), typed:s => { s.press('timing-field'); s.type('3'); }, back:s => { s.tap(BACK); s.tap(BACK); },
    drop:s => { s.video.error = {code:2}; s.video.dispatch('error'); }, profile:s => { s.A.profileId = 'p2'; }
  };
  for (const [name, act] of Object.entries(acts)) for (const wait of [6, 200]) {
    const s = pal();
    s.timing(); s.press('timing-auto'); s.wait(wait);
    assert.equal(s.hint, 'Comparing timing…');
    act(s); s.wait(3000);
    if (s.panel) assert.equal(s.speed, '', name);
    if (name === 'back') plain(s, 0, name);
  }
  // A preview another profile cannot keep.
  const s = suggest(pal());
  s.A.profileId = 'p2'; s.tap(OK);
  plain(s, 0, 'profile');
});

test('conversions work for automatic downloads, and for a search result on MKV through the relay', () => {
  const found = pal({saved:null, item:{imdbId:'tt1234567', listing:{title:'Fixture', year:'2020', imdbId:'tt1234567'}}});
  const serveText = s => {
    s.A.externalSubtitle.saveKey('fixture-key');
    s.A.externalSubtitle.search = (it, lang, url, size, cb) => { cb(null, [{id:7, language:'en', release:'r'}]); return () => {}; };
    s.A.externalSubtitle.download = (r, cb) => { cb(null, spoken(0), s.A.parseSubtitleFile(spoken(0))); return () => {}; };
    s.A.externalSubtitle.reserve = () => true;
  };
  serveText(found);
  found.at(100); found.at(100.5); found.at(101); found.wait(3000);
  keep(found); inStep(found, 0.2, 'automatic');

  const RELAY = 'http://127.0.0.1:5/' + 'c'.repeat(48);
  const s = pal({saved:null, item:{ext:'mkv'}, relay:RELAY,
    subs:['tur', 'hin', 'ara', 'fra'].map((lang, i) => ({lang, type:'altyazı', codec:'S_TEXT/UTF8', number:i + 3, nativeOnly:false, forced:false})),
    probe:{container:'mkv', mkv:{segmentStart:50, cuesOffset:80000, secondsPerTick:0.001}}});
  serveText(s);
  const calls = s.video.calls.length;
  s.menu(); s.select('sub-online');
  s.timing(); s.press('timing-auto'); s.wait(10);
  assert.deepEqual(s.requests.map(r => r.url), [RELAY + '/subtitle-times']);
  const xhr = s.requests[0];
  xhr.status = 200;
  xhr.responseText = JSON.stringify({status:'ok', tracks:[3, 4, 5, 6].map(n => ({track:n, times:quick(n).flatMap(c => [Math.round(c.start * 1000), Math.round(c.end * 1000)])}))});
  xhr.onload(); s.wait(3000);
  assert.deepEqual([s.speed, s.out], [PAL_TEXT, '0.2 s earlier']);
  s.tap(OK);
  inStep(s, 0.2, 'MKV');
  untouched(s, calls, 1);
  // Started from the beginning: no index, no guess.
  const cold = pal({relay:RELAY, subs:[3, 4].map(number => ({lang:'tur', type:'altyazı', codec:'S_TEXT/UTF8', number, nativeOnly:false, forced:false})),
    probe:{container:'mkv', mkv:{segmentStart:50, cuesOffset:80000, secondsPerTick:0.001}}});
  cold.timing(); cold.press('timing-auto'); cold.wait(10);
  cold.requests[0].status = 200; cold.requests[0].responseText = '{"status":"missing"}'; cold.requests[0].onload(); cold.wait(3000);
  assert.match(cold.hint, /not loaded/);
  assert.deepEqual([cold.speed, cold.out], ['', 'In sync']);
});

test('the speed correction speaks Turkish too', () => {
  const s = pal();
  s.A.lang = 'tr';
  s.timing(); auto(s);
  assert.deepEqual([s.speed, s.out], ['Hız 23,976 → 25 fps', '0,2 sn erken']);
  assert.match(s.hint, /^Hız düzeltmeli önizleme hazır/);
  s.wait(800); s.tap(OK); s.menu();
  assert.match(s.text('sub-timing'), /0,2 sn erken.*Hız 23,976 → 25 fps/);
});
