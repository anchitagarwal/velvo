// Subtitle timing and layered Back in the player: real core.js key, pointer
// and router code, the real player, panel and overlays, driven by document
// events. Requests are fake, the clock is manual and nothing reaches a network.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Node, loadApp} = require('./fake-dom.cjs');
const {script, render} = require('./subtitle-sync-fixture.cjs');

const LEFT = 37, UP = 38, RIGHT = 39, DOWN = 40, OK = 13, BACK = 461, ESC = 27, STOP = 413;
const FF = 417, RW = 412, PLAY = 415, PAUSE = 19, PLAYPAUSE = 10252, YELLOW = 405, BLUE = 406;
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
function setup({item = {}, subs = [], saved = EVERY_SECOND, queue, probe = {}, relay = null, duration = 6000, patch} = {}) {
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
  const s = loadApp({scripts:SCRIPTS, clock, patch, globals:{XMLHttpRequest:XHR, Uint8Array}});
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
  Object.defineProperty(video, 'currentTime', {get:() => position, set(value) { seeks.push(value); if (o.onseek) o.onseek(value); else if (!o.ignoring) position = value; }});
  Object.assign(video, {duration, readyState:4, paused:false, mediaId:'m1', audioTracks:[]});
  const key = () => s.key();
  const at = value => { position = value; video.dispatch('timeupdate'); };
  const event = (code, extra) => { const e = {keyCode:code, defaultPrevented:false, preventDefault() { this.defaultPrevented = true; }, ...extra}; return e; };
  const o = {...s, video, layer, requests, luna, progress, seeks, clock, key, at,
    ignoring:false, // whether the decoder ignores every seek
    onseek:null,    // or a decoder of its own, which moves the clock with read()
    read(value) { position = value; },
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

// ---- remote routing outside the timing panel

const FLAGS = [{}, {repeat:true}];
// Playing at `from` with progress already counting, and no controls shown.
const remote = (options = {}, from = 20000) => {
  const s = setup({duration:40000, ...options});
  s.at(from - 0.5); s.wait(500); s.at(from); s.wait(100);
  if (s.shown) s.tap(BACK);
  return s;
};
// Only the repeats of a press carry the flag, and only on some remotes.
const grip = (s, code, ms, extra) => { s.down(code); for (let t = 100; t <= ms; t += 100) { s.wait(100); s.down(code, extra); } s.up(code); s.wait(40); };
const label = s => s.body.querySelector('.destination').textContent.split('   ')[1];
const pendingSeek = s => !s.body.querySelector('.scrub-panel').classList.contains('hidden');
const calls = (s, name) => s.video.calls.filter(call => call === name).length;
const focus = (s, name) => { if (!s.shown) s.tap(UP); s.F.set(s.node(name)); };
const EPISODES = [1, 2, 3, 4].map(num => ({id:10 + num, season:1, num, title:'Part ' + num, ext:'mp4'}));
const episode = {kind:'series', id:11, seriesId:7, season:1, epNum:1, epTitle:'Part 1'};

test('a held OK or Play/Pause acts once, and every distinct press counts, playing and paused', () => {
  for (const extra of FLAGS) for (const paused of [false, true]) for (const ms of [100, 700, 3000]) {
    const at = [!!extra.repeat, paused, ms].join(' ');
    const start = () => { const s = remote(); if (paused) s.video.pause(); return s; };
    const held = (s, code) => grip(s, code, ms, extra);
    // The press that brings the controls up does no more.
    let s = remote(); held(s, OK);
    assert.deepEqual([s.shown, s.key(), s.video.paused], [true, 'p-play', false], at);
    for (const name of ['p-play', 'p-seek']) {
      s = start(); focus(s, name); held(s, OK);
      assert.equal(s.video.paused, !paused, name + ' ' + at);
    }
    s = start(); held(s, PLAYPAUSE); assert.equal(s.video.paused, !paused, 'Play/Pause ' + at);
    s = start(); s.timing(); held(s, PLAYPAUSE); assert.equal(s.video.paused, !paused, 'over timing ' + at); assert.ok(s.panel);
    // Play and Pause keep their meaning however long they are held.
    s = start(); held(s, PLAY); assert.equal(s.video.paused, false); held(s, PAUSE); assert.equal(s.video.paused, true);
  }
  for (const [code, name] of [[OK, 'p-play'], [OK, 'p-seek'], [PLAYPAUSE, 'p-play']]) for (const gap of [15, 60, 200]) {
    const s = remote();
    focus(s, name);
    for (let i = 1; i <= 6; i++) { s.down(code); s.wait(15); s.up(code); s.wait(gap); assert.equal(s.video.paused, i % 2 === 1, name + ' ' + gap + ' ' + i); }
  }
  // Without a release, only a gap makes a press new.
  const s = remote();
  focus(s, 'p-play');
  s.down(OK); s.wait(749); s.down(OK); assert.equal(s.video.paused, true);
  s.wait(750); s.down(OK); assert.equal(s.video.paused, false);
});

test('a held OK neither chooses from the list it opened, nor skips episodes, nor restarts again', () => {
  for (const extra of FLAGS) {
    const list = remote({probe:{audio:[{lang:'eng', codec:'AAC'}, {lang:'hin', codec:'AAC'}]}});
    for (const name of ['p-sub', 'p-audio']) {
      focus(list, name); list.down(OK);
      for (let i = 0; i < 20; i++) { list.wait(100); list.down(OK, extra); assert.equal(list.list, true, name + ' ' + i); }
      list.up(OK);
      list.tap(BACK); assert.equal(list.key(), name);
    }
    const s = remote({item:episode, queue:EPISODES});
    focus(s, 'p-next'); grip(s, OK, 2000, extra);
    assert.match(s.body.querySelector('.psub').textContent, /Part 2/);
    const r = remote();
    focus(r, 'p-restart'); grip(r, OK, 2000, extra);
    assert.deepEqual(r.seeks, [0]);
    // The OK that opened the player is not a press in it.
    const o = remote();
    o.R.go('before');
    o.down(OK); o.R.back(); o.ready(); o.at(20000);
    const before = calls(o, 'pause');
    for (let i = 0; i < 20; i++) { o.wait(100); o.down(OK, extra); }
    o.up(OK);
    assert.equal(calls(o, 'pause'), before);
  }
});

test('one press of a colour key changes one track', () => {
  for (const extra of FLAGS) {
    const s = remote({saved:null, subs:[{lang:'tur'}, {lang:'hin'}, {lang:'fra'}]});
    const audio = s.video.audioTracks = [{language:'eng', enabled:true}, {language:'hin'}, {language:'tur'}, {language:'fra'}];
    const active = () => audio.findIndex(track => track.enabled), chosen = () => s.luna.filter(call => call.name === 'selectTrack').length;
    grip(s, YELLOW, 1500, extra); assert.equal(active(), 1);
    s.tap(YELLOW); s.tap(YELLOW); assert.equal(active(), 3);
    grip(s, BLUE, 1500, extra); assert.equal(chosen(), 1);
    s.tap(BLUE); assert.equal(chosen(), 2);
  }
});

test('a held OK on the ten-second buttons previews one step and confirms nothing until the next press', () => {
  for (const extra of FLAGS) for (const paused of [false, true]) for (const [name, to] of [['p-fwd', 20010], ['p-rew', 19990]]) {
    const at = [name, !!extra.repeat, paused].join(' '), s = remote();
    if (paused) s.video.pause();
    focus(s, name);
    const plays = calls(s, 'play');
    grip(s, OK, 3000, extra); s.wait(1000);
    assert.equal(pendingSeek(s), true, at);
    assert.deepEqual(s.seeks, [to], at);
    assert.equal(calls(s, 'play'), plays, at);
    // A held confirmation starts playback and does not pause it again.
    grip(s, OK, 3000, extra);
    assert.deepEqual([pendingSeek(s), s.video.paused, s.video.currentTime], [false, false, to], at);
  }
});

test('holding FF, RW or the arrows steps from 10 s to 5 m in both directions, at any repeat rate', () => {
  for (const [code, sign] of [[FF, 1], [RIGHT, 1], [RW, -1], [LEFT, -1]]) for (const extra of FLAGS) for (const paused of [false, true]) {
    // [delay before repeats, repeat interval, when the first 5 m step is due]
    for (const [delay, every, first] of [[500, 100, 8000], [100, 100, 8200], [400, 50, 8200], [500, 33, 8156], [600, 120, 8160]]) {
      const at = [code, !!extra.repeat, paused, delay, every].join(' '), s = remote({duration:100000}, 50000);
      if (paused) { s.video.pause(); s.tap(BACK); }
      const saved = s.progress.length, seen = [];
      const place = () => 50000 + sign * seen.reduce((sum, [, size]) => sum + size, 0);
      s.down(code); seen.push([0, 10]);
      assert.equal(label(s), (sign > 0 ? '+' : '−') + '10s', at);
      let shown = s.body.querySelector('.destination').textContent;
      for (let t = delay; t <= 9500; t += every) {
        s.wait(t - (t === delay ? 0 : t - every)); s.down(code, extra);
        const now = s.body.querySelector('.destination').textContent;
        if (now === shown) continue;
        shown = now;
        const [size, text] = t >= 8000 ? [300, '5m'] : t >= 5000 ? [120, '2m'] : t >= 2500 ? [60, '1m'] : t >= 1000 ? [30, '30s'] : [10, '10s'];
        seen.push([t, size]);
        assert.equal(now, s.A.fmtTime(place()) + '   ' + (sign > 0 ? '+' : '−') + text, at + ' ' + t);
      }
      assert.equal(seen.find(([, size]) => size === 300)[0], first, at);
      assert.equal(s.video.paused, true, at);
      assert.equal(s.progress.length, saved, at + ': a preview saves nothing');
      s.up(code); s.wait(500);
      s.tap(OK);
      assert.equal(s.video.currentTime, place(), at);
      assert.equal(s.video.paused, false, at);
      s.at(place() + 1); s.tap(STOP);
      assert.deepEqual(s.progress.at(-1), ['m1', place() + 1], at);
    }
  }
});

test('release, reversal and a gap start over at 10 s through the remote', () => {
  const held = code => { const s = remote({duration:200000}, 100000); s.hold(code, 9000); assert.match(label(s), /5m$/); return s; };
  for (const [code, back, plus, minus] of [[FF, RW, '+10s', '−10s'], [RW, FF, '−10s', '+10s']]) {
    let s = held(code); s.up(code); s.wait(50); s.down(code); assert.equal(label(s), plus);
    s = held(code); s.up(code); s.wait(20); s.down(back); assert.equal(label(s), minus);
    s = held(code); s.down(back); s.up(code); s.wait(100); s.down(back); assert.equal(label(s), minus, 'the late release of the other key');
    s = held(code); s.wait(749); s.down(code); assert.match(label(s), /5m$/);
    s = held(code); s.wait(750); s.down(code); assert.equal(label(s), plus);
  }
});

test('a hold stops at either end, and OK, Back and STOP there keep the right place', () => {
  for (const [code, from, end] of [[FF, 19000, 19997], [RW, 1000, 0]]) for (const paused of [false, true]) for (const [name, act, at, play] of [
    ['OK', s => s.tap(OK), end, true], ['Back', s => s.tap(BACK), from, !paused], ['Escape', s => s.tap(ESC), from, !paused],
    ['held Back', s => { s.hold(BACK, 2000); s.up(BACK); }, from, !paused]]) {
    const note = [code, paused, name].join(' '), s = remote({duration:20000}, from);
    if (paused) s.video.pause();
    s.hold(code, 15000); s.up(code); s.wait(500);
    assert.equal(s.video.currentTime, end, note);
    act(s);
    assert.deepEqual([s.video.currentTime, !s.video.paused, pendingSeek(s), s.shown, s.route()], [at, play, false, true, 'player'], note);
    s.tap(BACK); assert.deepEqual([s.shown, s.route()], [false, 'player'], note);
  }
  for (const code of [FF, RW]) {
    const s = remote(); s.hold(code, 9000); s.tap(STOP);
    assert.equal(s.route(), 'before');
    assert.deepEqual(s.progress.at(-1), ['m1', 20000], 'leaving during a preview saves where it began');
  }
});

test('ignored preview seeks change neither the shown destination nor what is saved', () => {
  for (const [code, sign] of [[FF, 1], [RW, -1]]) {
    const s = remote();
    s.ignoring = true;
    s.hold(code, 3500); s.up(code); s.wait(1000);
    assert.equal(s.body.querySelector('.frame-time').textContent, s.A.fmtTime(20000), 'the picture has not moved');
    assert.match(label(s), /1m$/);
    s.tap(OK);
    assert.equal(s.video.paused, false);
    assert.equal(Math.sign(s.seeks.at(-1) - 20000), sign);
    s.at(20001); s.tap(STOP);
    assert.deepEqual(s.progress.at(-1), ['m1', 20001], 'the clock, not the wish');
  }
});

test('pointer focus: a list gives it back, a preview keeps it, and OK acts on what is hovered', () => {
  const s = remote();
  s.tap(UP);
  s.handlers.mouseover({target:s.node('p-audio')});
  s.press('p-sub');
  s.handlers.mouseover({target:s.node('sub-online')}); assert.equal(s.key(), 'sub-online');
  s.handlers.mouseover({target:s.node('p-play')}); assert.equal(s.key(), 'sub-online', 'covered by the list');
  s.tap(BACK); assert.equal(s.key(), 'p-sub');
  // Hovering during a preview moves the focus only: the next OK still confirms.
  s.press('p-fwd'); s.handlers.mouseover({target:s.node('p-restart')});
  s.tap(RIGHT); assert.equal(label(s), '+10s');
  s.tap(OK);
  assert.deepEqual([pendingSeek(s), s.video.currentTime, s.key()], [false, 20020, 'p-restart']);
  s.press('p-fwd'); s.press('p-sub');
  assert.deepEqual([pendingSeek(s), s.list, s.video.currentTime], [false, true, 20020], 'opening a list drops the preview');
  s.tap(BACK); assert.deepEqual([s.list, s.shown, s.key()], [false, true, 'p-sub']);
  s.handlers.mouseover({target:s.node('p-play')}); s.tap(OK); assert.equal(s.video.paused, true);
});

// Two different things a viewer can do reach the page as the same events.
// OK types a digit and Back closes the keyboard, which reports it at once and
// passes Back on late: one Back, one layer. Or OK presses Done, the keyboard
// closes, and a new Back follows: two presses, two layers. This records what
// Velvo does with that stream. Only the C3 can tell which one it sends.
test('an OK release just before the keyboard closes makes the next Back a press of its own: ambiguous by design', () => {
  const run = (release, delay) => {
    const s = setup();
    s.timing(); s.press('timing-field'); s.keyboard(true); s.type('12');
    s.up(OK); s.wait(release); s.keyboard(false); s.wait(delay); s.tap(BACK);
    return !!s.panel;
  };
  for (const release of [20, 200, 399]) for (const delay of [20, 200, 399, 1000]) {
    assert.equal(run(release, delay), false, [release, delay].join(' ') + ': read as Done, then Back');
  }
  // Outside that window the late Back is part of the press that closed it.
  for (const release of [400, 1000]) {
    for (const delay of [20, 200, 399]) assert.equal(run(release, delay), true, [release, delay].join(' '));
    assert.equal(run(release, 400), false);
  }
});

// ---- the saved place after a cancelled preview

// A preview from 101 s landed at `preview`; then Back cancels it.
const PROGRESS = {movie:{}, episode:{item:episode, queue:EPISODES}};
function previewed({code = FF, paused = false, duration = 6000, hold = 0, ...options} = {}) {
  const s = setup({duration, ...options});
  s.at(100); s.wait(500); s.at(100.5); s.wait(500); s.at(101);
  if (paused) s.video.pause();
  if (s.shown) s.tap(BACK);
  if (hold) { s.hold(code, hold); s.up(code); } else s.tap(code);
  s.wait(500);
  return s;
}
// Playback from `from`, a time update every 250 ms.
const run = (s, from, seconds) => { for (let t = 0; t <= seconds; t += 0.25) { s.at(from + t); s.wait(250); } };
const saved = s => s.progress.at(-1)[1];

test('leaving after the TV ignored the return from a cancelled preview saves the original place', () => {
  const leave = {
    STOP:s => s.tap(STOP), 'Back twice':s => { s.tap(BACK); s.tap(BACK); }, route:s => s.R.back(),
    'after 5 s of playback':s => { run(s, s.video.currentTime, 5); s.tap(STOP); },
    'paused':s => { s.tap(PAUSE); s.wait(30000); s.tap(STOP); },
    'after a periodic save':s => { s.wait(12000); s.tap(STOP); }
  };
  for (const [kind, options] of Object.entries(PROGRESS)) for (const code of [FF, RW, RIGHT, LEFT]) for (const paused of [false, true]) for (const cancel of [BACK, ESC]) for (const [name, act] of Object.entries(leave)) {
    const at = [kind, code, paused, cancel, name].join(' '), s = previewed({...options, code, paused});
    assert.equal(s.video.currentTime, code === FF || code === RIGHT ? 111 : 91, at);
    s.ignoring = true;
    s.tap(cancel); act(s);
    assert.equal(s.route(), 'before', at);
    assert.ok(s.progress.length && s.progress.filter(([, t]) => t !== 100 && t !== 100.5).every(([, t]) => t === 101), at + ' ' + JSON.stringify(s.progress));
  }
});

test('a cancelled preview near the end neither finishes a film nor moves on to the next episode', () => {
  for (const [kind, options] of Object.entries(PROGRESS)) for (const play of [0, 2]) {
    const s = previewed({...options, duration:2000, hold:15000});
    assert.equal(s.video.currentTime, 1997);
    s.ignoring = true;
    s.tap(BACK); if (play) run(s, 1997, play);
    s.tap(STOP);
    if (kind === 'movie') assert.equal(s.A.progress.get('m1').t, 101);
    else {
      assert.equal(s.A.progress.get('e11').t, 101);
      const series = s.A.progress.get('s7');
      assert.deepEqual([series.epId, series.t, series.hidden], [11, 101, false]);
    }
  }
  // An original place near the end still counts as finished.
  const s = setup({duration:2000}); s.at(1989.5); s.wait(500); s.at(1990); s.wait(500); s.tap(RW); s.wait(500); s.ignoring = true; s.tap(BACK); s.tap(STOP);
  assert.equal(s.A.progress.get('m1').t, 0);
});

test('a return that works, at once or late, lets progress go on from there', () => {
  for (const code of [FF, RW]) for (const late of [0, 3000]) {
    const s = previewed({code}), from = s.video.currentTime;
    if (late) s.ignoring = true;
    s.tap(BACK);
    if (late) {
      // Until the seek lands the old clock runs on, whether or not the TV says it is seeking.
      s.video.seeking = code === FF; run(s, from, late / 1000); s.video.seeking = false;
    }
    run(s, 101, 1); s.wait(10000);
    assert.equal(saved(s), 102, code + ' ' + late);
    run(s, 102, 5); s.at(400); s.tap(STOP);
    assert.equal(saved(s), 400, 'settled');
  }
  // Paused before the preview: it stays the original place until playback.
  const s = previewed({paused:true}); s.tap(BACK); s.wait(12000); assert.equal(saved(s), 101);
  s.tap(PLAY); run(s, 101, 2); s.tap(STOP); assert.equal(saved(s), 103);
});

test('after an ignored return, watching on, a confirmed seek, a restart and new media save normally again', () => {
  const failed = options => { const s = previewed(options); s.ignoring = true; s.tap(BACK); return s; };
  let s = failed(); run(s, 111, 29); s.wait(1); s.tap(STOP); assert.equal(saved(s), 101);
  s = failed(); run(s, 111, 31); s.tap(STOP); assert.equal(saved(s), 142, 'half a minute in one place is watching it');
  // A jump of the clock is not watching.
  s = failed({code:RW}); run(s, 91, 5); run(s, 700, 1); s.tap(STOP); assert.equal(saved(s), 101);
  // Confirmed with OK: the viewer's new place once playback moves there.
  s = failed(); s.ignoring = false; s.tap(FF); s.wait(500); s.tap(OK); run(s, 121, 0.25); s.tap(STOP); assert.equal(saved(s), 121.25);
  // Another preview, cancelled or left, still returns to the first place.
  s = failed(); s.ignoring = false; s.tap(FF); s.wait(500); s.tap(STOP); assert.equal(saved(s), 101);
  s = failed(); s.ignoring = false; s.tap(FF); s.wait(500); s.ignoring = true; s.tap(BACK); run(s, 121, 2); s.tap(STOP); assert.equal(saved(s), 101);
  s = failed(); s.ignoring = false; s.tap(FF); s.wait(500); s.tap(BACK); run(s, 111, 2); s.tap(STOP); assert.equal(saved(s), 101);
  // Opening a list cancels a preview like Back.
  s = previewed(); s.ignoring = true; s.press('p-sub'); s.tap(STOP); assert.equal(saved(s), 101);
  // Play from beginning.
  s = failed(); s.ignoring = false; s.press('p-restart'); s.at(0); run(s, 0, 3); s.tap(STOP); assert.equal(saved(s), 3);
  // Other media, whose place has nothing to do with it.
  s = failed({item:episode, queue:EPISODES}); s.ignoring = false; s.press('p-next');
  assert.equal(s.A.progress.get('e11').t, 101);
  s.video.duration = 6000; s.at(0); s.ready(); run(s, 0, 3); s.tap(STOP);
  assert.equal(s.A.progress.get('e12').t, 3);
  assert.deepEqual([s.A.progress.get('s7').epId, s.A.progress.get('s7').t], [12, 3]);
});

test('a reconnect after an ignored return goes back to the original place', () => {
  const s = previewed();
  s.ignoring = true; s.tap(BACK); run(s, 111, 2);
  s.ignoring = false;
  s.video.error = {code:2}; s.video.dispatch('error'); s.video.error = null;
  s.wait(5000); s.video.paused = false;
  s.at(0); s.ready();
  assert.equal(s.video.currentTime, 101);
  run(s, 101, 2); s.tap(STOP);
  assert.equal(saved(s), 103);
});

test('a cancelled preview during a pending resume keeps the saved place', () => {
  for (const code of [FF, RW]) {
    const s = setup({item:{resume:true}});
    s.A.progress.put('m1', {type:'movie', t:3000, dur:6000}); s.tap(STOP);
    s.R.go('player', {item:{kind:'movie', id:1, title:'Fixture', year:'2020', ext:'mp4', resume:true}});
    const v = s.body.querySelector('#video'), from = code === FF ? 3010 : 2990;
    let position = 0, ignoring = false;
    Object.defineProperty(v, 'currentTime', {get:() => position, set(to) { if (!ignoring) position = to; }});
    Object.assign(v, {duration:6000, readyState:4, paused:false, mediaId:'m2', audioTracks:[]});
    v.dispatch('loadedmetadata'); v.dispatch('playing'); s.wait(200);
    assert.equal(position, 3000);
    s.tap(code); s.wait(500); assert.equal(position, from);
    ignoring = true; s.tap(BACK);
    for (let t = 0; t < 12; t += 0.25) { position = from + t; v.dispatch('timeupdate'); s.wait(250); }
    s.tap(STOP);
    assert.equal(s.A.progress.get('m1').t, 3000, String(code));
  }
});

// Whether the C3 goes on repeating a seek key after another key is unknown.
// If it does, those repeats start a preview of their own, as they always have.
test('repeats of a seek key that go on after OK or Back start a new preview; after a release nothing does', () => {
  for (const code of [OK, BACK]) for (const release of [false, true]) {
    const s = remote();
    s.hold(FF, 3000); if (release) s.up(FF);
    s.tap(code); assert.equal(pendingSeek(s), false);
    if (release) { s.wait(5000); assert.equal(pendingSeek(s), false); }
    else { s.down(FF); assert.deepEqual([pendingSeek(s), label(s)], [true, '+10s']); }
  }
});

// A decoder that takes 700 ms per seek, reads back the target at once and
// ignores another seek meanwhile. readback is what it reports after that one:
// still its own target, the ignored one, or the place before the seek all along.
function slowDecoder(s, readback) {
  s.onseek = to => {
    if (s.video.seeking) { if (readback === 'ignored target') s.read(to); return; }
    s.video.seeking = true;
    if (readback !== 'old place') s.read(to);
    s.landing = to;
    s.context.setTimeout(() => { s.read(to); s.video.seeking = false; s.video.dispatch('seeked'); s.video.dispatch('timeupdate'); }, 700);
  };
}
const READBACKS = ['own target', 'ignored target', 'old place'];
// FF or RW for 3 s from 1001 s, then Back 20 ms after the last preview seek
// left, 180 ms after the release.
function cancelledInFlight(readback, {code = FF, options = {}, cancel = BACK} = {}) {
  const s = setup(options);
  s.at(1000); s.wait(500); s.at(1000.5); s.wait(500); s.at(1001);
  if (s.shown) s.tap(BACK);
  slowDecoder(s, readback);
  s.hold(code, 3000); s.up(code);
  const before = s.seeks.length;
  s.wait(179); assert.equal(s.seeks.length, before);
  s.wait(1); assert.equal(s.seeks.length, before + 1, 'the preview seek leaves 180 ms after the release');
  s.wait(20); assert.equal(s.video.seeking, true);
  s.tap(cancel);
  assert.equal(pendingSeek(s), false);
  assert.equal(s.video.paused, false);
  assert.ok(Math.abs(s.landing - 1001) >= 100);
  return s;
}

test('Back during a preview seek that is still running keeps the original place until playback elsewhere is deliberate', () => {
  const land = s => { s.wait(700); assert.deepEqual([s.video.seeking, s.video.currentTime], [false, s.landing]); };
  const exits = {STOP:s => s.tap(STOP), Back:s => { while (s.route() === 'player') s.tap(BACK); }, route:s => s.R.back()};
  const moments = {
    'at once':s => {}, 'with time updates before it lands':s => { for (let i = 0; i < 4; i++) { s.wait(100); s.video.dispatch('timeupdate'); } },
    'just landed':land, 'a second later':s => { land(s); run(s, s.landing, 1); }, 'half a minute later, almost':s => { land(s); run(s, s.landing, 29); },
    'landed, paused for a minute':s => { land(s); s.tap(PAUSE); s.wait(60000); }
  };
  for (const readback of READBACKS) for (const code of [FF, RW]) for (const [kind, options] of Object.entries(PROGRESS)) for (const [when, act] of Object.entries(moments)) for (const [exit, leave] of Object.entries(exits)) {
    const s = cancelledInFlight(readback, {code, options}), at = [readback, code, kind, when, exit].join(', ');
    act(s); leave(s);
    assert.equal(s.route(), 'before', at);
    assert.equal(s.A.progress.get(kind === 'movie' ? 'm1' : 'e11').t, 1001, at);
    if (kind === 'episode') assert.deepEqual([s.A.progress.get('s7').epId, s.A.progress.get('s7').t], [11, 1001], at);
  }
  for (const readback of READBACKS) for (const code of [FF, RW]) {
    let s = cancelledInFlight(readback, {code}); land(s); run(s, s.landing, 31); s.tap(STOP);
    assert.equal(saved(s), s.landing + 31, 'watched on from there');
    s = cancelledInFlight(readback, {code}); land(s); s.onseek = null; s.tap(FF); s.wait(500); s.tap(OK); run(s, s.landing + 10, 1); s.tap(STOP);
    assert.equal(saved(s), s.landing + 11, 'confirmed from there');
    // The viewer goes back by hand.
    s = cancelledInFlight(readback, {code}); land(s); s.onseek = null; run(s, 1001, 2); s.tap(STOP);
    assert.equal(saved(s), 1003);
  }
});

test('a reading of the original place before a pause or stall is no proof once the clock is elsewhere', () => {
  // The gap brings no time update.
  for (const hold of [0, 1000, 2000]) for (const gap of [1000, 2500, 20000, 120000]) for (const how of ['paused', 'waiting', 'silent']) {
    const s = previewed({hold}), to = s.video.currentTime, at = [to, gap, how].join(' ');
    assert.ok(to >= 111, at);
    s.tap(BACK);
    s.read(101); s.video.dispatch('timeupdate');   // read back once, not yet moving
    if (how === 'paused') s.tap(PAUSE);
    if (how === 'waiting') s.video.dispatch('waiting');
    s.wait(gap);
    if (how === 'paused') s.tap(PLAY);
    run(s, to, 5); s.tap(STOP);
    assert.equal(saved(s), 101, at);
  }
  // Half a minute between two readings elsewhere is not half a minute watched.
  const gaps = {
    pause:[s => s.tap(PAUSE), s => s.tap(PLAY)], buffering:[s => s.video.dispatch('waiting'), s => s.video.dispatch('playing')],
    seek:[s => { s.video.seeking = true; s.video.dispatch('seeking'); }, s => { s.video.seeking = false; s.video.dispatch('seeked'); }], silence:[() => {}, () => {}]
  };
  for (const [name, [stop, go]] of Object.entries(gaps)) for (const gap of [1000, 45000]) for (const times of [1, 3]) {
    const s = previewed(); s.ignoring = true; s.tap(BACK);
    s.at(111); s.wait(200); s.at(111.2);
    for (let i = 1; i <= times; i++) { stop(s); s.wait(gap); go(s); s.at(111.2 + 31 * i); }
    s.tap(STOP);
    assert.equal(saved(s), 101, [name, gap, times].join(' '));
  }
  // Nor do a pause and a gap keep a return that worked from counting.
  const s = previewed(); s.tap(BACK); s.at(101); s.tap(PAUSE); s.wait(60000); s.tap(PLAY); run(s, 101, 1); s.tap(STOP);
  assert.equal(saved(s), 102);
});

test('a TV that refuses the return with an error still saves the original place', () => {
  for (const code of [FF, RW]) {
    const s = previewed({code});
    s.onseek = () => { throw new Error('refused'); };
    s.tap(BACK);                         // the error stays inside
    assert.deepEqual([pendingSeek(s), s.shown, s.route(), s.video.paused], [false, true, 'player', true]);
    assert.equal(s.body.querySelector('.ptimes').children[0].textContent, s.A.fmtTime(s.video.currentTime), 'the bar shows where the picture is');
    s.tap(PLAY); run(s, s.video.currentTime, 2); s.tap(STOP);
    assert.equal(saved(s), 101);
  }
});

test('a short sign of the return counts at once but not for good', () => {
  const back = options => { const s = previewed(options); s.ignoring = true; s.tap(BACK); return s; };
  for (const [code, late] of [[FF, 111.5], [RW, 91.5]]) for (const seen of [0.25, 2, 4]) for (const how of ['read', 'unread', 'paused']) {
    const s = back({code}), at = [code, seen, how].join(' ');
    run(s, 101, seen);
    if (how === 'paused') { s.tap(PAUSE); s.wait(60000); s.tap(PLAY); }
    s.read(late); if (how !== 'unread') { run(s, late, 0.5); }
    s.tap(STOP);
    assert.equal(saved(s), 101, at);
  }
  // Without such a jump the clock is saved from the first quarter second on, also while paused.
  for (const seen of [0.25, 1, 4, 20]) for (const paused of [false, true]) {
    const s = back(); run(s, 101, seen); if (paused) { s.tap(PAUSE); s.wait(60000); } s.tap(STOP);
    assert.equal(saved(s), 101 + seen, seen + ' ' + paused);
  }
  // Also when it runs into the end within those first seconds.
  const e = setup({item:episode, queue:EPISODES, duration:2000}); e.at(1996.5); e.wait(500); e.at(1997); e.tap(RW); e.wait(500); e.tap(BACK);
  run(e, 1997, 3); e.video.ended = true; e.video.dispatch('ended');
  assert.deepEqual([e.A.progress.get('e11').t, e.A.progress.get('s7').epId], [2000, 12]);
  // A preview cancelled after that began where playback had got to.
  const s = back(); run(s, 101, 3); s.ignoring = false; s.tap(FF); s.wait(500); s.ignoring = true; s.tap(BACK); run(s, 114, 2); s.tap(STOP);
  assert.equal(saved(s), 104);
});

test('playback that goes on from a missed rewind never counts as the return, whatever interrupts it', () => {
  for (const until of [92, 96.5, 98]) for (const stop of [s => s.tap(PAUSE), s => s.video.dispatch('waiting'), s => { s.video.dispatch('seeking'); s.video.dispatch('seeked'); }, () => {}]) for (const read of [true, false]) {
    const s = previewed({code:RW}); s.ignoring = true; s.tap(BACK);
    if (read) run(s, 91, until - 91); else { s.wait((until - 91) * 1000); s.read(until); }
    stop(s); s.wait(500); s.tap(PLAY);
    run(s, until + 0.25, 0.5); s.tap(STOP);
    assert.equal(saved(s), 101, [until, read].join(' '));
  }
});

test('half a minute elsewhere takes half a minute, however fast the clock claims to run', () => {
  for (const [step, every] of [[1.25, 250], [0.5, 250], [3, 1000], [1.9, 1000], [31, 250]]) {
    const s = previewed(); s.ignoring = true; s.tap(BACK);
    for (let i = 0; i * every < 29000; i++) { s.at(111 + i * step); s.wait(every); }
    s.tap(STOP);
    assert.equal(saved(s), 101, step + ' per ' + every);
  }
  // Readings a second apart, or a clock slightly fast, still get there.
  for (const [step, every] of [[1, 1000], [0.252, 250]]) {
    const s = previewed(); s.ignoring = true; s.tap(BACK);
    let t = 111; for (let i = 0; i * every <= 32000; i++) { s.at(t); s.wait(every); t += step; }
    s.tap(STOP); assert.equal(saved(s), s.video.currentTime);
  }
});

test('after an ignored return, a place chosen with OK is saved once the TV is there', () => {
  // FF at 1001, Back while its seek runs, FF and OK before it lands.
  const chosen = (readback, options) => {
    const s = setup(options); s.at(1000); s.wait(500); s.at(1000.5); s.wait(500); s.at(1001);
    if (s.shown) s.tap(BACK);
    slowDecoder(s, readback);
    s.down(FF); s.wait(40); s.up(FF); s.wait(200); assert.equal(s.video.seeking, true);
    s.tap(BACK); s.tap(FF); s.tap(OK);
    assert.equal(pendingSeek(s), false); assert.equal(s.video.seeking, true);
    return s;
  };
  for (const readback of READBACKS) for (const [kind, options] of Object.entries(PROGRESS)) for (const seconds of [null, 0, 2, 29]) {
    const s = chosen(readback, options);
    if (seconds !== null) { s.wait(700); assert.equal(s.video.currentTime, 1011); run(s, 1011, seconds); }
    s.tap(STOP);
    // Unless the TV read back the first preview, FF chose 1011 again, where that preview then landed.
    const there = readback !== 'own target' && seconds > 0;
    assert.equal(s.A.progress.get(kind === 'movie' ? 'm1' : 'e11').t, there ? 1011 + seconds : 1001, [readback, kind, seconds].join(' '));
  }
  let s = chosen('own target'); s.wait(700); run(s, 1011, 31); s.tap(STOP); assert.equal(saved(s), 1042);
  const failed = () => { const f = previewed(); f.ignoring = true; f.tap(BACK); return f; };
  // Showing the place is not enough, even without a seek under way: it has to play there.
  s = failed(); s.ignoring = false; s.tap(FF); s.wait(500); s.tap(OK); s.tap(STOP); assert.equal(saved(s), 101);
  s = failed(); slowDecoder(s, 'own target'); s.tap(FF); s.tap(OK); s.tap(STOP); assert.equal(saved(s), 101);
  s = failed(); slowDecoder(s, 'own target'); s.tap(FF); s.tap(OK); s.wait(700); run(s, 121, 0.25); s.tap(STOP); assert.equal(saved(s), 121.25);
  // Refused with an error, which stays inside.
  s = failed(); s.onseek = () => { throw new Error('refused'); }; s.tap(FF); s.tap(OK);
  assert.deepEqual([pendingSeek(s), s.route()], [false, 'player']);
  s.tap(PLAY); run(s, 111, 2); s.tap(STOP); assert.equal(saved(s), 101);
  // A reconnect goes to the chosen place.
  s = failed(); s.tap(FF); s.tap(OK); s.ignoring = false;
  s.video.error = {code:2}; s.video.dispatch('error'); s.video.error = null; s.wait(5000); s.at(0); s.ready();
  assert.equal(s.video.currentTime, 121);
  // With nothing cancelled before, OK is saved at once as ever.
  s = previewed(); s.tap(OK); s.tap(STOP); assert.equal(saved(s), 111);
});

// The ended handler belongs to restart, which asks the guard before it saves
// or moves on. Until that is here, this puts the question where it will be.
function asksGuard(name, source) {
  if (name !== 'player') return source;
  const checks = "if (!active() || P.resumeAttempt || P.restartAttempt || P.advanceCheck) return;\n";
  if (!/P\.scrubReturn\.acceptEnd\(v\)/.test(source)) {
    assert.equal(source.split(checks).length, 2);
    source = source.replace(checks, () => checks + 'if (P.scrubReturn && !(P.scrubReturn.acceptEnd && P.scrubReturn.acceptEnd(v))) return;\n');
  }
  return source.replace('A.screens.player = {', () => 'window.__guard = function () { return P.scrubReturn; };\nA.screens.player = {');
}
const guard = s => s.context.window.__guard();
const nearEnd = props => previewed({...props, duration:2000, hold:15000, patch:asksGuard});
// A: Back returned to 1997. B: 1997 chosen with OK after an ignored return to 101.
const returned = props => { const s = nearEnd(props); s.tap(OK); s.at(1997); s.tap(RW); s.wait(500); s.tap(BACK); s.video.dispatch('seeked'); s.tap(PLAY); return s; };
const confirmed = (props, seeking = true) => {
  const s = nearEnd(props);
  s.ignoring = true; s.tap(BACK); s.ignoring = false; s.at(1987);
  s.tap(FF); s.wait(500); s.video.seeking = seeking; s.tap(OK); s.video.seeking = false;
  s.video.dispatch('seeked'); s.tap(PLAY);
  return s;
};
const ignored = props => { const s = nearEnd(props); s.ignoring = true; s.tap(BACK); s.video.dispatch('seeked'); s.tap(PLAY); return s; };
const ENDS = {
  'paused time update, pause, ended':s => { s.video.paused = true; s.video.dispatch('timeupdate'); s.video.dispatch('pause'); s.video.dispatch('ended'); },
  'pause, ended':s => { s.video.paused = true; s.video.dispatch('pause'); s.video.dispatch('ended'); },
  'ended alone':s => s.video.dispatch('ended'),
  'playing time update, ended':s => { s.video.dispatch('timeupdate'); s.video.ended = true; s.video.dispatch('ended'); }
};
const finish = (s, end) => { if (end !== ENDS['playing time update, ended']) s.video.ended = true; end(s); s.wait(3000); };
const part = s => s.body.querySelector('.psub').textContent;

test('an end reached by playback from the intended place completes the film or episode', () => {
  for (const [kind, props] of Object.entries(PROGRESS)) for (const [name, start] of [['A', returned], ['B', confirmed], ['B, already there', p => confirmed(p, false)]]) for (const [how, end] of Object.entries(ENDS)) {
    // The last reading may be the end, or up to a second before it, and the end a little off the duration.
    for (const [seconds, at] of [[3, 2000], [2.75, 2000], [2, 2000], [2.75, 1999.8], [3, 2000.1]]) {
      const s = start(props), note = [kind, name, how, seconds, at].join(', ');
      run(s, 1997, seconds); if (seconds === 2) s.wait(750); s.read(at);
      finish(s, end);
      if (kind === 'movie') { assert.equal(s.route(), 'before', note); assert.equal(s.A.progress.get('m1').t, 0, note); }
      else {
        assert.match(part(s), /Part 2/, note);
        assert.deepEqual([s.A.progress.get('e11').t, s.A.progress.get('s7').epId], [2000, 12], note);
      }
    }
  }
});

test('an end that playback did not reach completes nothing, saves the original place and stays put', () => {
  const pause = s => { s.tap(PAUSE); s.wait(20000); s.tap(PLAY); };
  const seek = s => { s.video.seeking = true; s.video.dispatch('seeking'); s.wait(5000); s.video.seeking = false; s.video.dispatch('seeked'); };
  const cases = {
    'B, the seek was ignored':[confirmed, s => run(s, 1987, 1)],
    'B, no reading at all':[confirmed, () => {}],
    'B, a reading that does not move':[confirmed, s => { for (let i = 0; i < 40; i++) { s.at(1997); s.wait(250); } }],
    'B, moves, then stands still':[confirmed, s => { run(s, 1997, 0.5); for (let i = 0; i < 40; i++) { s.at(1997.5); s.wait(250); } }],
    'B, moves, then silence':[confirmed, s => { run(s, 1997, 0.5); s.wait(20000); }],
    'B, read back only while seeking':[confirmed, s => { s.video.seeking = true; run(s, 1997, 3); s.video.seeking = false; }],
    'A, the return was ignored':[ignored, s => run(s, 101, 1)],
    'the return was ignored and the preview played out':[ignored, s => run(s, 1997, 3)],
    'late jumps of a second':[confirmed, s => { s.at(1997); s.wait(250); s.at(1998); s.wait(250); s.at(1999); s.wait(250); }]
  };
  for (const seconds of [0.25, 0.5, 1.5]) for (const [name, act] of [['leap', () => {}], ['pause', pause], ['seek', seek], ['buffering', s => { s.video.dispatch('waiting'); s.wait(5000); }]]) {
    cases['B, ' + seconds + ' s, then ' + name] = [confirmed, s => { run(s, 1997, seconds); act(s); }];
  }
  for (const [kind, props] of Object.entries(PROGRESS)) for (const [name, [start, act]] of Object.entries(cases)) for (const [how, end] of Object.entries(ENDS)) {
    const s = start(props), note = [kind, name, how].join(', '), key = kind === 'movie' ? 'm1' : 'e11';
    const from = s.progress.length;
    act(s); s.read(2000); finish(s, end);
    assert.equal(s.route(), 'player', note);
    assert.ok(guard(s), note);
    if (kind === 'episode') assert.doesNotMatch(part(s), /Part 2/, note);
    s.wait(12000); s.tap(STOP);
    assert.equal(s.A.progress.get(key).t, 101, note);
    if (kind === 'episode') assert.equal(s.A.progress.get('s7').epId, 11, note);
    assert.ok(s.progress.slice(from).every(([, t]) => t === 101), note + ': nothing else was saved on the way');
  }
});

test('nothing near the end is credited while the place chosen there is unsettled', () => {
  for (const [kind, props] of Object.entries(PROGRESS)) for (const seeking of [true, false]) for (const seconds of [0, 0.25, 0.5, 2.5]) for (const leave of ['STOP', 'periodic', 'late']) {
    const s = confirmed(props, seeking), note = [kind, seeking, seconds, leave].join(', '), from = s.progress.length;
    run(s, 1997, seconds);
    if (leave === 'late') { s.at(2000); s.wait(250); s.at(2000); }
    if (leave !== 'STOP') { s.wait(10000); assert.ok(s.progress.length > from, note); }
    s.tap(STOP);
    assert.ok(s.progress.slice(from).every(([, t]) => t === 101), note + JSON.stringify(s.progress.slice(from)));
  }
  // Five seconds from the chosen place settle it, here as elsewhere.
  const s = confirmed(PROGRESS.movie); s.video.duration = 2010; run(s, 1997, 6); assert.equal(guard(s), null); s.tap(STOP);
  assert.equal(s.A.progress.get('m1').t, 0);
});

test('only the current guard answers, only at an end of its own source, and asking changes nothing else', () => {
  let s = confirmed(PROGRESS.episode); run(s, 1997, 3);
  const first = guard(s), length = s.progress.length, seeks = s.seeks.length, played = s.video.calls.length;
  assert.equal(first.acceptEnd(s.video), false, 'not ended');
  s.video.ended = true;
  assert.equal(first.acceptEnd({duration:2000, currentTime:2000, ended:true}), false, 'another element');
  for (const [name, value] of [['error', {code:3}], ['seeking', true]]) { s.video[name] = value; assert.equal(first.acceptEnd(s.video), false, name); s.video[name] = null; }
  s.read(1997.5); assert.equal(first.acceptEnd(s.video), false, 'not at the end'); s.read(NaN); assert.equal(first.acceptEnd(s.video), false); s.read(2000);
  assert.equal(guard(s), first);
  assert.equal(first.acceptEnd(s.video), true); assert.equal(guard(s), null);
  assert.equal(first.acceptEnd(s.video), false, 'once');
  assert.deepEqual([s.progress.length, s.seeks.length, s.video.calls.length, s.route()], [length, seeks, played, 'player']);
  // Left over from the previous episode, it neither accepts nor clears the next one's.
  s = confirmed(PROGRESS.episode); run(s, 1997, 3);
  const old = guard(s); s.press('p-next'); assert.equal(guard(s), null);
  s.video.duration = 2000; s.at(0); s.ready(); run(s, 500, 1); s.tap(FF); s.wait(500); s.ignoring = true; s.tap(BACK);
  const next = guard(s); assert.ok(next && next !== old);
  s.video.ended = true; s.read(2000);
  assert.equal(old.acceptEnd(s.video), false); assert.equal(guard(s), next);
  // What was seen before a reconnect says nothing about the stream after it.
  for (const seconds of [0, 2]) {
    s = confirmed(PROGRESS.movie, true); run(s, 1997, 1);
    s.video.error = {code:2}; s.video.dispatch('error'); s.video.error = null; s.wait(5000); s.at(0); s.ready();
    assert.equal(s.video.currentTime, 1998, 'goes on from where it was');
    if (seconds) run(s, 1998, seconds);
    s.read(2000); finish(s, ENDS['pause, ended']);
    assert.equal(s.route(), seconds ? 'before' : 'player');
    if (!seconds) s.tap(STOP);
    assert.equal(s.A.progress.get('m1').t, seconds ? 0 : 101);
  }
});

test('a new seek ends what playback had shown: a jump into the end is no arrival there', () => {
  const jumps = {
    'seek, end':s => { s.video.seeking = true; s.video.dispatch('seeking'); s.read(2000); s.video.seeking = false; s.video.dispatch('seeked'); },
    'a while later':s => { s.video.seeking = true; s.video.dispatch('seeking'); s.wait(3000); s.read(2000); s.video.dispatch('timeupdate'); s.wait(700); s.video.seeking = false; s.video.dispatch('seeked'); },
    'seeked only':s => { s.read(2000); s.video.dispatch('seeked'); },
    'seeking flag only':s => { s.video.seeking = true; s.video.dispatch('timeupdate'); s.video.seeking = false; s.read(2000); },
    'the old clock read back at the end of the seek':s => { s.video.seeking = true; s.video.dispatch('seeking'); s.video.seeking = false; s.video.dispatch('seeked'); s.read(2000); }
  };
  for (const [kind, props] of Object.entries(PROGRESS)) for (const seconds of [0.25, 1, 2, 2.5]) for (const [name, jump] of Object.entries(jumps)) for (const [how, end] of Object.entries(ENDS)) {
    const s = confirmed(props), note = [kind, seconds, name, how].join(', ');
    run(s, 1997, seconds); jump(s); finish(s, end);
    assert.equal(s.route(), 'player', note); assert.ok(guard(s), note);
    s.wait(12000); s.tap(STOP);
    assert.equal(s.A.progress.get(kind === 'movie' ? 'm1' : 'e11').t, 101, note);
  }
  // A seek to the same place costs nothing but a new look at it.
  const s = confirmed(PROGRESS.movie); s.at(1997); s.wait(250); s.video.dispatch('seeking'); s.video.dispatch('seeked'); run(s, 1997.25, 2.75); finish(s, ENDS['pause, ended']);
  assert.equal(s.route(), 'before');
});

test('a late first time update after the seek landed does not hide playback to the end', () => {
  for (const [kind, props] of Object.entries(PROGRESS)) for (const start of [returned, confirmed]) for (const late of [0.25, 1, 1.25, 1.5, 1.9]) for (const seeked of ['before', 'again', 'after a pause']) for (const [how, end] of Object.entries(ENDS)) {
    const s = start(props), note = [kind, start.name, late, seeked, how].join(', ');
    assert.equal(s.video.currentTime, 1997);
    if (seeked === 'again') s.video.dispatch('seeked');
    if (seeked === 'after a pause') { s.tap(PAUSE); s.wait(60000); s.tap(PLAY); }
    s.wait(late * 1000); run(s, 1997 + late, 3 - late - 0.25); s.read(2000);
    finish(s, end);
    if (kind === 'movie') assert.equal(s.route(), 'before', note); else assert.match(part(s), /Part 2/, note);
  }
  // Its landing alone is not playback, however long ago, and a clock found elsewhere undoes it.
  for (const act of [s => {}, s => s.wait(3000), s => { s.wait(250); s.at(1987.25); s.wait(250); }, s => { s.at(1997); s.tap(PAUSE); s.wait(3000); }]) for (const end of Object.values(ENDS)) {
    const s = confirmed(PROGRESS.movie); act(s); s.read(2000); finish(s, end);
    assert.equal(s.route(), 'player'); s.tap(STOP); assert.equal(s.A.progress.get('m1').t, 101);
  }
});

test('a missed rewind that plays on to the original place unseen is still no return', () => {
  for (const [kind, props] of Object.entries(PROGRESS)) for (const first of [true, false]) for (const gap of [2500, 7000, 8000, 9000, 9900, 10400]) for (const jitter of [-0.3, 0, 0.3]) for (const saving of [true, false]) {
    const s = previewed({...props, code:RW}), note = [kind, first, gap, jitter, saving].join(', ');
    s.ignoring = true; s.tap(BACK);
    if (first) s.at(91);
    s.wait(gap); const at = 91 + gap / 1000 + jitter;
    run(s, at, 0.5); if (saving) s.wait(10000);
    s.tap(STOP);
    assert.equal(s.A.progress.get(kind === 'movie' ? 'm1' : 'e11').t, 101, note);
  }
  // Paused on the way, it takes no longer to tell.
  let s = previewed({code:RW}); s.ignoring = true; s.tap(BACK); s.wait(4000); s.tap(PAUSE); s.wait(60000); s.tap(PLAY); s.wait(5000); run(s, 100, 0.5); s.tap(STOP);
  assert.equal(saved(s), 101);
  // Watched on for half a minute it counts, and a rewind that did return counts at once, also late or after a pause.
  s = previewed({code:RW}); s.ignoring = true; s.tap(BACK); run(s, 91, 31); s.tap(STOP); assert.equal(saved(s), 122);
  for (const wait of [0, 1500]) for (const paused of [false, true]) {
    s = previewed({code:RW, paused}); s.tap(BACK);
    if (paused) { s.wait(60000); s.tap(PLAY); }
    s.wait(wait); run(s, 101 + wait / 1000, 0.25); s.tap(STOP);
    assert.equal(saved(s), 101.25 + wait / 1000);
  }
});

test('the end is reached only at the pace of playback, up to its last second', () => {
  const still = (s, at, ms) => { for (let t = 0; t < ms; t += 250) { s.wait(250); s.at(at); } };
  const leaps = {
    'at once':s => s.read(2000), 'read while playing':s => s.at(2000), 'read, then a second there':s => { s.at(2000); s.wait(1000); },
    'read, then read again':s => { s.at(2000); still(s, 2000, 1000); },
    'after a pause':s => { s.tap(PAUSE); s.wait(5000); s.read(2000); }, 'after standing still':s => { still(s, 1999, 1500); s.read(2000); },
    'after standing still, read':s => { still(s, 1999, 1500); s.at(2000); }
  };
  const until = (s, end) => { for (let t = 1997; ; t += 0.25) { s.at(t); if (t >= end) return; s.wait(250); } };
  for (const [kind, props] of Object.entries(PROGRESS)) for (const start of [returned, confirmed]) for (const [how, end] of Object.entries(ENDS)) {
    for (const [name, leap] of Object.entries(leaps)) {
      const s = start(props), note = [kind, start.name, how, name].join(', ');
      until(s, 1999); leap(s); finish(s, end);
      assert.equal(s.route(), 'player', note); assert.ok(guard(s), note);
      if (kind === 'episode') assert.doesNotMatch(part(s), /Part 2/, note);
    }
    // The same last second, played: unread, with a little jitter, after a pause or a stall.
    for (const go of [s => s.wait(1000), s => s.wait(800), s => { s.tap(PAUSE); s.wait(5000); s.tap(PLAY); s.wait(1000); }, s => { still(s, 1999, 1500); s.wait(1000); },
      s => { for (const [ms, t] of [[230, 1999.3], [270, 1999.45], [240, 1999.8], [260, 2000]]) { s.wait(ms); s.at(t); } }]) {
      const s = start(props); until(s, 1999); go(s); s.read(2000); finish(s, end);
      if (kind === 'movie') assert.equal(s.route(), 'before', String(go)); else assert.match(part(s), /Part 2/, String(go));
    }
  }
});

test('a chosen place that only shows for a moment, or is lost again, is not saved', () => {
  for (const [kind, props] of Object.entries(PROGRESS)) for (const paused of [false, true]) for (const seen of [0, 0.25, 0.5]) for (const periodic of [false, true]) for (const back of [111, 1997]) {
    const s = previewed(props), key = kind === 'movie' ? 'm1' : 'e11', from = s.progress.length;
    s.ignoring = true; s.tap(BACK); if (paused) s.tap(PAUSE); s.ignoring = false;
    s.tap(FF); s.wait(500); s.tap(OK);
    assert.equal(s.video.currentTime, 121);
    if (seen) run(s, 121, seen);
    s.read(back); if (periodic) { run(s, back, 1); s.wait(10000); } s.tap(STOP);
    assert.equal(s.A.progress.get(key).t, 101, [kind, paused, seen, periodic, back].join(' '));
    assert.ok(s.progress.slice(from).every(([, t]) => t === 101));
  }
  // Chosen from the original place after a late return, lost to the preview's near end.
  for (const [kind, props] of Object.entries(PROGRESS)) for (const lost of [true, false]) {
    const s = ignored(props);
    s.ignoring = false; s.at(101); s.tap(FF); s.wait(500); s.tap(OK); run(s, 111, 0.5); if (lost) s.read(1997); s.tap(STOP);
    assert.equal(s.A.progress.get(kind === 'movie' ? 'm1' : 'e11').t, lost ? 101 : 111.5);
    if (kind === 'episode') assert.equal(s.A.progress.get('s7').epId, 11);
  }
  // Played on, it settles like any other.
  const s = previewed(); s.ignoring = true; s.tap(BACK); s.ignoring = false; s.tap(FF); s.wait(500); s.tap(OK); run(s, 121, 6); s.at(700); s.tap(STOP);
  assert.equal(saved(s), 700);
});

test('Back from a preview that moved nothing, or hardly, does not hold up the end', () => {
  const at = (from, props) => { const s = setup({...props, duration:2000, patch:asksGuard}); s.at(from - 0.5); s.wait(500); s.at(from); if (s.shown) s.tap(BACK); return s; };
  for (const [kind, props] of Object.entries(PROGRESS)) for (const from of [1997, 1996.95, 1996.5, 1996.2, 1995]) for (const paused of [false, true]) for (const twice of [false, true]) for (const [how, end] of Object.entries(ENDS)) {
    const s = at(from, props), note = [kind, from, paused, twice, how].join(', ');
    if (paused) s.video.pause();
    const seeks = s.seeks.length;
    for (let i = 0; i <= twice; i++) { s.tap(FF); s.wait(500); s.tap(BACK); }
    if (from >= 1996.95) assert.equal(s.seeks.length, seeks, note);
    assert.equal(s.video.paused, paused, note); assert.equal(s.video.currentTime, from, note);
    if (paused) s.tap(PLAY);
    for (let t = from; t < 2000; t += 0.25) { s.at(t); s.wait(250); }
    s.read(2000); finish(s, end);
    if (kind === 'movie') assert.equal(s.route(), 'before', note); else assert.match(part(s), /Part 2/, note);
  }
  // Left before the preview was asked for: nothing moved. A late one is still caught.
  let s = previewed(); s.tap(OK); run(s, 111, 1); const seeks = s.seeks.length;
  s.tap(FF); s.tap(BACK); assert.equal(s.seeks.length, seeks); run(s, 112, 1); s.tap(STOP); assert.equal(saved(s), 113);
  s = at(1990, PROGRESS.movie); s.tap(RW); s.tap(BACK); run(s, 1990, 1); s.read(1980); s.tap(STOP); assert.equal(s.progress.at(-1)[1], 0);
  // It opens no way past an earlier return still missing, nor past a seek under way.
  for (const [kind, props] of Object.entries(PROGRESS)) for (const flying of [false, true]) {
    s = ignored(props); if (flying) s.video.seeking = true;
    s.tap(FF); s.wait(500); s.tap(BACK); s.video.seeking = false;
    assert.equal(s.video.currentTime, 1997);
    run(s, 1997, 2.75); s.read(2000); finish(s, ENDS['pause, ended']);
    assert.equal(s.route(), 'player'); s.tap(STOP);
    assert.equal(s.A.progress.get(kind === 'movie' ? 'm1' : 'e11').t, 101);
  }
});

test('a landing that has to buffer first still counts once playback moves on from it', () => {
  // Before seeked is reported: the picture is there, but not enough data to play.
  const buffered = {
    A:props => { const s = nearEnd(props); s.tap(OK); s.at(1997); s.tap(RW); s.wait(500); s.tap(BACK); s.video.readyState = 2; return s; },
    B:props => { const s = nearEnd(props); s.ignoring = true; s.tap(BACK); s.ignoring = false; s.at(1987); s.tap(FF); s.wait(500); s.video.seeking = true; s.tap(OK); s.video.seeking = false; s.video.readyState = 2; return s; }
  };
  const plays = (s, ms = 500) => { s.video.dispatch('seeked'); s.wait(ms); s.video.dispatch('timeupdate'); s.video.readyState = 4; s.video.dispatch('playing'); };
  for (const [kind, props] of Object.entries(PROGRESS)) for (const [name, start] of Object.entries(buffered)) for (const [how, end] of Object.entries(ENDS)) {
    for (const [buffering, first] of [[500, 1.25], [20000, 1.25], [500, 0.25], [500, 1.9]]) {
      const s = start(props), note = [kind, name, how, buffering, first].join(', ');
      plays(s, buffering); s.wait(first * 1000); s.at(1997 + first);
      if (first === 0.25) { s.wait(1250); s.at(1998.5); s.wait(1500); } else s.wait(3000 - first * 1000);
      s.read(2000); finish(s, end);
      if (kind === 'movie') assert.equal(s.route(), 'before', note); else assert.match(part(s), /Part 2/, note);
    }
    // The buffering itself is no playback, and the landing alone proves nothing.
    for (const [what, act] of Object.entries({
      'never played':s => { s.video.dispatch('seeked'); s.wait(20000); }, 'played, no reading':s => { plays(s); s.wait(200); },
      'one reading, then a leap':s => { plays(s); s.wait(1250); s.at(1998.25); }, 'found elsewhere':s => { plays(s); s.wait(250); s.at(1987.25); s.wait(1750); }
    })) {
      const s = start(props); act(s); s.read(2000); finish(s, end);
      assert.equal(s.route(), 'player', [kind, name, how, what].join(', '));
      if (kind === 'episode') assert.doesNotMatch(part(s), /Part 2/);
      s.tap(STOP); if (name === 'B') assert.equal(s.A.progress.get(kind === 'movie' ? 'm1' : 'e11').t, 101);
    }
  }
});

test('Back before any preview was asked for changes no guard: none is set and an earlier one stays', () => {
  const at = (from, props) => { const s = setup({...props, duration:2000, patch:asksGuard}); s.at(from - 0.5); s.wait(500); s.at(from); if (s.shown) s.tap(BACK); return s; };
  for (const [kind, props] of Object.entries(PROGRESS)) for (const code of [FF, RW]) for (const times of [1, 3]) for (const [how, end] of Object.entries(ENDS)) {
    const s = at(1999.8, props), note = [kind, code, times, how].join(', '), seeks = s.seeks.length;
    for (let i = 0; i < times; i++) { s.down(code); s.wait(20); s.up(code); s.down(BACK); s.up(BACK); }
    assert.equal(s.seeks.length, seeks, note); assert.equal(guard(s), null, note);
    s.wait(200); s.read(2000); finish(s, end);
    if (kind === 'movie') assert.equal(s.route(), 'before', note); else assert.match(part(s), /Part 2/, note);
  }
  // A preview the TV ignored, refused or has not finished did ask, whatever the clock reads.
  const asked = {
    ignored:s => { s.onseek = () => {}; }, refused:s => { s.onseek = () => { throw new Error('refused'); }; },
    'in flight':s => { s.onseek = () => { s.video.seeking = true; }; }
  };
  for (const [name, act] of Object.entries(asked)) {
    const s = at(1000, PROGRESS.movie); act(s);
    s.down(FF); s.up(FF); try { s.wait(500); } catch (e) { assert.match(e.message, /refused/); }
    s.tap(BACK);
    assert.equal(s.video.currentTime, 1000); assert.ok(guard(s), name);
    s.video.seeking = false; run(s, 1010, 1); s.tap(STOP);
    assert.equal(s.A.progress.get('m1').t, 1000, name + ': a late landing');
  }
  // An unrelated seek under way, or a clock that ran on, is no such press either.
  for (const act of [s => { s.video.seeking = true; }, s => s.read(1000.3)]) {
    const s = at(1000, PROGRESS.movie); s.down(FF); act(s); s.down(BACK); assert.ok(guard(s));
  }
  // The earlier guard keeps its place and what it has seen.
  let s = ignored(PROGRESS.movie), before = guard(s);
  s.tap(FF); s.down(BACK); s.up(BACK); assert.equal(guard(s), before); run(s, 1997, 1); s.tap(STOP);
  assert.equal(s.A.progress.get('m1').t, 101);
  s = confirmed(PROGRESS.movie); run(s, 1997, 1.75); before = guard(s);
  s.down(FF); s.up(FF); s.down(BACK); s.up(BACK); assert.equal(guard(s), before); s.wait(250); run(s, 1999, 0.75); s.read(2000); finish(s, ENDS['pause, ended']);
  assert.equal(s.route(), 'before');
});

test('OK or Back that needs no seek starts from the picture already there, but only playback proves it', () => {
  const starts = {
    // Chosen where the preview has landed, after an ignored return to 101.
    OK:props => { const s = ignored(props); s.ignoring = false; s.at(1987); s.tap(FF); s.wait(500); return [s, OK]; },
    // Back where the TV ignored the preview: the clock never left 1997.
    Back:props => { const s = nearEnd(props); s.tap(OK); s.at(1997); s.ignoring = true; s.tap(RW); s.wait(500); return [s, BACK]; }
  };
  const go = (s, code, ready, ms = 500) => {
    s.video.readyState = ready; if (ready < 3) s.video.dispatch('seeked');
    const seeks = s.seeks.length;
    s.down(code); s.up(code);
    assert.equal(s.seeks.length, seeks, 'no seek of its own'); assert.equal(s.video.currentTime, 1997); assert.ok(guard(s));
    if (ready < 3) { s.wait(ms); s.video.readyState = 4; s.video.dispatch('playing'); }
  };
  for (const [kind, props] of Object.entries(PROGRESS)) for (const [name, start] of Object.entries(starts)) for (const ready of [2, 4]) for (const [how, end] of Object.entries(ENDS)) {
    const note = [kind, name, ready, how].join(', '), key = kind === 'movie' ? 'm1' : 'e11';
    for (const first of [0.25, 1.25, 1.9]) {
      const [s, code] = start(props); go(s, code, ready, 20000);
      s.wait(first * 1000); s.at(1997 + first);
      if (first < 1) { s.wait(1250); s.at(1998.5); s.wait(1500); } else s.wait(3000 - first * 1000);
      s.read(2000); finish(s, end);
      if (kind === 'movie') assert.equal(s.route(), 'before', note + first); else assert.match(part(s), /Part 2/, note + first);
    }
    const refused = {
      'nothing played':s => {}, 'no reading':s => s.wait(3000), 'a leap':s => { s.wait(1250); s.at(1998.25); }, 'a leap read':s => { s.wait(1250); s.at(1998.25); s.at(2000); },
      'a seek to the end':s => { s.wait(1250); s.at(1998.25); s.video.seeking = true; s.video.dispatch('seeking'); s.wait(1750); s.read(2000); s.video.seeking = false; s.video.dispatch('seeked'); },
      'lost again':s => { s.wait(250); s.at(1987.25); s.wait(2750); }, 'lost after moving':s => { run(s, 1997, 0.5); s.at(1987.75); s.wait(2000); }
    };
    for (const [what, act] of Object.entries(refused)) {
      const [s, code] = start(props), from = s.progress.length; go(s, code, ready); act(s); s.read(2000); finish(s, end);
      assert.equal(s.route(), 'player', note + what); if (kind === 'episode') assert.doesNotMatch(part(s), /Part 2/);
      s.wait(10000); s.tap(STOP);
      if (name === 'OK') { assert.equal(s.A.progress.get(key).t, 101, note + what); assert.ok(s.progress.slice(from).every(([, t]) => t === 101), note + what); }
    }
  }
  // Until it moves, the earlier place is what is saved. In flight, ignored or refused, nothing has landed to start from.
  let [s] = starts.OK(PROGRESS.movie); go(s, OK, 4); assert.deepEqual([guard(s).origin, guard(s).start, guard(s).returned], [101, 1997, false]); s.tap(STOP);
  assert.equal(s.A.progress.get('m1').t, 101);
  for (const act of [s => { s.video.seeking = true; }, s => { s.read(1987); s.ignoring = true; }, s => { s.read(1987); s.onseek = () => { throw new Error('refused'); }; }]) {
    [s] = starts.OK(PROGRESS.movie); act(s); s.down(OK); s.up(OK);
    assert.deepEqual([guard(s).origin, guard(s).start], [101, null]);
  }
});

test('Back to the last second lets the title end once the rest has played, and only then', () => {
  const near = (from, props) => { const s = setup({...props, duration:2000, patch:asksGuard}); s.at(from - 0.5); s.wait(500); s.at(from); if (s.shown) s.tap(BACK); return s; };
  const press = (s, code) => { s.down(code); s.up(code); };
  const seeking = s => { s.video.seeking = true; s.video.dispatch('seeking'); };
  const seeked = s => { s.video.seeking = false; s.video.dispatch('seeked'); };
  // Back from a preview that was asked for, FF to 1997 or RW by ten seconds: the TV ignored it, or went there and came back.
  const asked = (s, code, from) => { const seeks = s.seeks.length; press(s, code); s.wait(500); assert.deepEqual(s.seeks.slice(seeks), [code === FF ? 1997 : from - 10]); };
  const backs = {}, ignoredPreview = (s, code) => { s.ignoring = true; asked(s, code, s.video.currentTime); press(s, BACK); s.ignoring = false; };
  const successful = (s, code) => {
      s.ignoring = false;
      asked(s, code, s.video.currentTime); assert.equal(s.video.currentTime, s.seeks.at(-1)); seeking(s); s.wait(100); seeked(s);
      const from = s.seeks.length; s.onseek = to => { s.read(to); seeking(s); }; press(s, BACK); assert.equal(s.seeks.length, from + 1); s.onseek = null; s.wait(300); seeked(s);
  };
  for (const [key, code] of [['FF', FF], ['RW', RW]]) {
    backs[key + ', ignored preview'] = s => ignoredPreview(s, code);
    backs[key + ', successful return'] = s => successful(s, code);
  }
  const ended = (s, kind, note) => { if (kind === 'movie') { assert.equal(s.route(), 'before', note); assert.equal(s.A.progress.get('m1').t, 0, note); } else assert.match(part(s), /Part 2/, note); };
  const refused = (s, kind, note) => { assert.equal(s.route(), 'player', note); assert.ok(guard(s), note); if (kind === 'episode') assert.doesNotMatch(part(s), /Part 2/, note); };
  const pause = (s, ms) => { s.tap(PAUSE); s.wait(ms); s.down(PLAY); s.up(PLAY); };
  for (const [kind, props] of Object.entries(PROGRESS)) for (const [name, back] of Object.entries(backs)) for (const [how, end] of Object.entries(ENDS)) {
    for (const from of [1999.95, 1999.9, 1999.8, 1999.75, 1999.72, 1999.65, 1999.5, 1999.25, 1999]) {
      const rest = 2000 - from, part = (s, share) => { s.wait(rest * share * 1000); return from + rest * share; };
      const played = {
        'read half way':s => { s.at(part(s, 0.5)); part(s, 0.5); }, 'read early':s => { s.at(part(s, 0.2)); part(s, 0.8); },
        'read often':s => { for (let i = 1; i < 10; i++) { part(s, 0.1); s.at(from + rest * i / 10); } part(s, 0.1); },
        // Four updates a second may leave none before the end.
        'not read before the end':s => part(s, 1), 'slow to start':s => { s.wait(400); part(s, 1); },
        'paused on the way':s => { s.at(part(s, 0.5)); pause(s, 5000); part(s, 0.5); },
        'buffering first':s => { s.video.dispatch('waiting'); s.wait(5000); s.video.dispatch('playing'); s.at(part(s, 0.5)); part(s, 0.5); }
      };
      for (const [what, act] of Object.entries(played)) {
        const s = near(from, props); back(s); act(s); s.read(2000); finish(s, end);
        ended(s, kind, [kind, name, how, from, what].join(', '));
      }
      const leaps = {
        'at once':s => {}, 'a tenth of it played':s => part(s, 0.1), 'part played, then a leap':s => part(s, 0.4), 'part read, then a leap':s => s.at(part(s, 0.4)),
        'read at the end at once, then time':s => { s.at(2000); s.wait(1000); }, 'read most of the way at once, then time':s => { s.at(from + rest * 0.6); s.wait(1000); },
        'standing still':s => { for (let i = 0; i < 8; i++) { s.wait(250); s.at(from); } },
        'paused':s => { s.video.paused = true; s.video.dispatch('pause'); s.wait(5000); }, 'part read, then paused':s => { s.at(part(s, 0.4)); s.video.paused = true; s.video.dispatch('pause'); s.wait(5000); },
        'buffering':s => { s.video.dispatch('waiting'); s.wait(5000); },
        'a seek to the end':s => { s.at(part(s, 0.5)); seeking(s); s.wait(500); s.read(2000); seeked(s); s.wait(500); },
        'a seek that read back late':s => { s.at(part(s, 0.5)); seeking(s); s.wait(500); seeked(s); },
        'only the seeked of one':s => { s.at(part(s, 0.5)); s.read(2000); s.video.dispatch('seeked'); s.wait(500); },
        'still seeking':s => { part(s, 1); s.video.seeking = true; }
      };
      for (const [what, act] of Object.entries(leaps)) {
        const s = near(from, props); back(s); act(s); s.read(2000); finish(s, end);
        refused(s, kind, [kind, name, how, from, what].join(', '));
      }
    }
    // As Chrome played a generated film at 20 frames a second: [from, clock and ms at playing, update and ms, ms at the end].
    for (const [from, first, update, total] of [[1999.8, 0.02, null, 187], [1999.8, 0.01, null, 196], [1999.75, 0.02, null, 236], [1999.5, 0.02, [1999.7605, 244], 486],
      [1999.65, 0.02, [1999.9105, 244], 336], [1999.72, 0.02, null, 266], [1999.95, 0.015, null, 35]]) {
      const s = near(from, props); s.video.pause(); back(s); s.video.dispatch('seeked'); s.wait(700);
      s.read(from + first); s.down(PLAY); s.up(PLAY);
      if (update) { s.wait(update[1]); s.at(update[0]); }
      s.wait(total - (update ? update[1] : 0)); s.read(2000); finish(s, end); ended(s, kind, [kind, name, how, from, total, 'measured'].join(', '));
    }
    // Already at the end, playing or paused, nothing is left to play: no motion, no time or neither is no arrival.
    for (const paused of [true, false]) for (const act of [s => {}, s => s.wait(500), s => { s.video.dispatch('seeked'); }, s => { s.down(PLAY); s.up(PLAY); s.wait(500); }]) {
      const s = near(2000, props); if (paused) s.video.pause(); back(s); s.video.dispatch('seeked'); act(s); finish(s, end);
      refused(s, kind, [kind, name, how, paused, 'at the end', String(act)].join(', '));
    }
    // An end that does not move the clock is none.
    let s = near(1999.8, props); back(s); s.wait(500); finish(s, end); refused(s, kind, [kind, name, how, 'no motion'].join(', '));
    // From further away the usual quarter second must be seen.
    if (end !== ENDS['playing time update, ended']) { s = near(1998.5, props); back(s); s.wait(200); s.at(1998.7); s.wait(1300); s.read(2000); finish(s, end); refused(s, kind, [kind, name, how, 'further away'].join(', ')); }
    s = near(1998.5, props); back(s); s.wait(250); s.at(1998.75); s.wait(1250); s.read(2000); finish(s, end); ended(s, kind, [kind, name, how, 'further away'].join(', '));
  }
  // Near the end without having played there from the intended place: the earlier place stays.
  const elsewhere = {
    'the preview of an ignored return played out':props => { const s = ignored(props); run(s, 1997, 2.5); s.at(1999.75); return s; },
    'a leap from the place chosen with OK':props => { const s = confirmed(props); run(s, 1997, 0.5); s.at(1999.75); return s; },
    'a place chosen with OK, only shown':props => { const s = confirmed(props); s.at(1999.75); return s; }
  };
  for (const [kind, props] of Object.entries(PROGRESS)) for (const [how, end] of Object.entries(ENDS)) {
    for (const [where, start] of Object.entries(elsewhere)) for (const [name, back] of Object.entries(backs)) {
      const s = start(props), note = [kind, how, where, name].join(', '), from = s.progress.length;
      back(s); s.wait(125); s.at(1999.875); s.wait(125); s.read(2000); finish(s, end);
      refused(s, kind, note); s.wait(12000); s.tap(STOP);
      assert.equal(s.A.progress.get(kind === 'movie' ? 'm1' : 'e11').t, 101, note);
      assert.ok(s.progress.slice(from).every(([, t]) => t === 101), note);
    }
    // The return itself failed: the clock goes on from the preview, or leaps from it.
    for (const [code, to] of [[FF, 1997], [RW, 1989.8]]) for (const act of [s => run(s, to, 1999.75 - to), s => { run(s, to, 2.5); if (code === FF) s.at(1999.8); s.wait(200); }, s => s.wait((2000 - to) * 1000), s => s.wait(200)]) {
      const s = near(1999.8, props); asked(s, code, 1999.8); s.ignoring = true; press(s, BACK); s.video.dispatch('seeked');
      act(s); s.read(2000); finish(s, end); refused(s, kind, [kind, how, String(act)].join(', '));
    }
    // A return that comes late has worked all the same.
    const late = near(1999.8, props); asked(late, RW, 1999.8); late.ignoring = true; press(late, BACK); run(late, 1989.8, 2.5); late.at(1999.8); late.wait(200); late.read(2000); finish(late, end);
    ended(late, kind, [kind, how, 'late'].join(', '));
    // Played there from the place chosen with OK, it is as good as any other, if no preview has moved the clock since.
    for (const [name, back] of Object.entries(backs).filter(([name]) => /ignored/.test(name))) {
      const s = confirmed(props); run(s, 1997, 2.5); s.at(1999.75); back(s); assert.equal(guard(s).origin, 101);
      s.wait(125); s.at(1999.875); s.wait(125); s.read(2000); finish(s, end); ended(s, kind, [kind, how, name].join(', '));
    }
  }
});

test('a return to the last second also counts when its seeked reads the old clock or comes late, but no other seek does', () => {
  const press = (s, code) => { s.down(code); s.up(code); };
  const seeking = s => { s.video.seeking = true; s.video.dispatch('seeking'); };
  const FROM = 1999.8;
  // Paused, a real preview, then Back: its seek is over, but seeked is not reported yet.
  const back = (props, code, from = FROM) => {
    const s = setup({...props, duration:2000, patch:asksGuard}); s.at(from - 0.5); s.wait(500); s.at(from); if (s.shown) s.tap(BACK);
    s.video.pause(); s.onseek = to => { s.read(to); seeking(s); };
    press(s, code); s.wait(500); s.preview = s.video.currentTime; assert.notEqual(s.preview, from); s.video.seeking = false; s.video.dispatch('seeked'); s.wait(100);
    press(s, BACK); assert.equal(s.seeks.at(-1), from); s.wait(300); s.video.seeking = false;
    return s;
  };
  const play = s => { press(s, PLAY); assert.equal(s.video.paused, false); };
  const stale = s => { s.read(s.preview); s.video.dispatch('seeked'); s.read(FROM); play(s); };
  const late = (s, ms, at) => { play(s); s.wait(ms); s.read(at); s.video.dispatch('seeked'); };
  const played = {
    'A':s => { stale(s); s.wait(200); }, 'A, read on the way':s => { stale(s); s.wait(100); s.at(1999.9); s.wait(100); }, 'A, playing a little late':s => { stale(s); s.wait(187); },
    'B':s => { late(s, 60, 1999.86); s.wait(140); }, 'B, read on the way':s => { late(s, 60, 1999.86); s.wait(70); s.at(1999.93); s.wait(70); },
    'B, read before':s => { play(s); s.wait(50); s.at(1999.85); s.wait(50); s.read(1999.9); s.video.dispatch('seeked'); s.wait(100); }, 'B, slightly fast':s => { late(s, 60, 1999.88); s.wait(125); },
    'B, paused after it':s => { late(s, 60, 1999.86); s.tap(PAUSE); s.wait(5000); play(s); s.wait(140); }
  };
  const again = s => { seeking(s); s.wait(50); s.video.seeking = false; };
  const refused = {
    'A, the return failed':s => { s.read(s.preview); s.video.dispatch('seeked'); play(s); s.wait(200); }, 'A, at once':s => stale(s), 'A, half':s => { stale(s); s.wait(100); },
    'A, no playing':s => { s.read(s.preview); s.video.dispatch('seeked'); s.read(FROM); s.wait(5000); },
    'A, then seeked at the end':s => { stale(s); s.wait(200); s.read(2000); s.video.dispatch('seeked'); }, 'A, then a seek':s => { stale(s); s.wait(100); again(s); s.wait(100); },
    'A, then another seeked':s => { stale(s); s.wait(100); s.read(1999.9); s.video.dispatch('seeked'); s.wait(100); },
    'B, seeked only at the end':s => { play(s); s.wait(200); s.read(2000); s.video.dispatch('seeked'); }, 'B, seeked at the end at once':s => { late(s, 0, 2000); s.wait(200); },
    'B, leaps with seeked':s => { late(s, 60, 1999.95); s.wait(140); }, 'B, leaps after it':s => late(s, 60, 1999.86),
    'B, seeked elsewhere':s => { late(s, 60, s.preview); s.wait(140); }, 'B, a second seeked':s => { late(s, 60, 1999.86); s.wait(60); s.read(1999.92); s.video.dispatch('seeked'); s.wait(80); },
    'B, a new seek first':s => { play(s); s.wait(60); s.read(1999.86); again(s); s.video.dispatch('seeked'); s.wait(140); },
    'B, a new seek, read, then its seeked':s => { play(s); s.wait(50); again(s); s.at(1999.86); s.wait(50); s.read(1999.91); s.video.dispatch('seeked'); s.wait(90); },
    'B, a new seek after it':s => { late(s, 60, 1999.86); again(s); s.wait(140); }, 'B, still seeking':s => { play(s); s.wait(60); s.video.seeking = true; s.video.dispatch('seeked'); s.wait(140); s.video.seeking = false; }
  };
  for (const [kind, props] of Object.entries(PROGRESS)) for (const code of [FF, RW]) for (const [how, end] of Object.entries(ENDS)) {
    for (const [what, act] of Object.entries(played)) {
      const s = back(props, code), note = [kind, code, how, what].join(', '); act(s); s.read(2000); finish(s, end);
      if (kind === 'movie') assert.equal(s.route(), 'before', note); else assert.match(part(s), /Part 2/, note);
    }
    for (const [what, act] of Object.entries(refused)) {
      const s = back(props, code), note = [kind, code, how, what].join(', '); act(s); s.read(2000); finish(s, end);
      assert.equal(s.route(), 'player', note); assert.ok(guard(s), note); if (kind === 'episode') assert.doesNotMatch(part(s), /Part 2/, note);
    }
  }
  // Further from the end a late seeked starts a new look, as before.
  const s = back(PROGRESS.movie, RW, 1000); play(s); run(s, 1000, 0.5); assert.equal(guard(s).returned, true);
  s.video.dispatch('seeked'); assert.deepEqual([guard(s).returned, guard(s).start], [false, 1000.5]);
});
