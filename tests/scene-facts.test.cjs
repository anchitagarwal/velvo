'use strict';
// Scene facts on the TV: the real core, player and panel on a small DOM, with
// answers from the real service where one is needed. No request leaves here.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Node, loadApp } = require('./fake-dom.cjs');
const { fakeRequest, brave, claude, PAGES, JPEG } = require('./scene-facts-fixture.cjs');
const root = '../companion/scene-facts/';
const { createTransport } = require(root + 'transport.js');
const { SEARCH, ANALYSIS } = require(root + 'providers.js');
const { createService } = require(root + 'service.js');
const { parseRequest, CLUES, PRIVATE } = require(root + 'contract.js');
const { readNote } = require(root + 'notes.js');
const { NAME, CA } = require('./scene-facts-tls.cjs');

const UP = 38, RIGHT = 39, DOWN = 40, OK = 13, BACK = 461, ESC = 27, STOP = 413, FF = 417, PLAY = 415, PAUSE = 19, PLAYPAUSE = 10252;
const SCRIPTS = ['i18n', 'subtitle-overlay', 'external-subtitles', 'mkv-subtitles', 'scrub', 'subtitle-sync', 'subtitle-timing', 'subtitle-picker', 'vod-relay', 'scene-facts', 'player', 'discovery'];
const account = { type: 'xtream', base: 'fixture-provider', user: 'fixture-user', pass: 'fixture-password' };
const TOKEN = 'T'.repeat(43), ADDRESS = '192.168.1.20:8765', INSTANCE = '0a1b2c3d';
const BOTH = { id: INSTANCE + ':brave:anthropic', search: 'Brave Search', analysis: 'Anthropic' }, WEB = { id: INSTANCE + ':brave', search: 'Brave Search', analysis: null };
const bound = disclosure => disclosure ? disclosure.id : INSTANCE + ':off';
// What the Mac says when it is asked who it is.
const state = (disclosure = null, over) => ({ v: 1, instance: INSTANCE, binding: bound(disclosure), disclosure, ...over });
const paired = (disclosure = null, over) => ({ address: ADDRESS, name: NAME, ca: '', instance: INSTANCE, token: TOKEN, binding: bound(disclosure), disclosure, grant: 'g1', ...over });

for (const name of ['load', 'removeAttribute']) if (!Node.prototype[name]) Node.prototype[name] = function () {};
Node.prototype.play = function () { this.calls.push('play'); if (this.paused) { this.paused = false; this.dispatch('play'); this.dispatch('playing'); } };
Node.prototype.pause = function () { this.calls.push('pause'); if (!this.paused) { this.paused = true; this.dispatch('pause'); } };
Object.defineProperty(Node.prototype, 'calls', { get() { return this.log || (this.log = []); } });

// A canvas whose drawImage behaves as a TV might. draw(pixels) changes them.
const W = 320, H = 180;
function scene(pixels) { for (let i = 0; i < W * H; i++) { const x = i % W, y = i / W | 0; pixels.set([x % 256, y, (x + y) % 200, 255], i * 4); } }
// The library that leads to the app's own service. Every request can be
// answered, and tells whether it was canceled. The checks of the Mac before
// each use are kept apart, and answered by status() unless that is null.
function fakeBridge(requests, answer, checks = [], status = null) {
  return { service: { request(uri, options) {
    const one = { uri, method: options.method, subscribe: options.subscribe, parameters: options.parameters, body: options.parameters.body, canceled: 0,
      reply: json => options.onSuccess({ returnValue: true, reply: JSON.parse(JSON.stringify(json)) }), raw: json => options.onSuccess(json), fail: reason => options.onFailure({ returnValue: false, reason }) };
    const check = one.parameters.action === 'status', reply = check ? status && status() : answer && answer(one.body);
    (check ? checks : requests).push(one);
    if (typeof reply === 'string') one.fail(reply); else if (reply) one.reply(reply);
    return { cancel() { one.canceled++; } };
  } } };
}
function fakeCanvas(draw, log = {}) {
  const pixels = new Uint8ClampedArray(W * H * 4);
  let style = [0, 0, 0];
  Object.assign(log, { draws: 0, reads: 0, encodes: 0 });
  return {
    width: 0, height: 0,
    getContext: () => ({
      set fillStyle(value) { style = value.match(/\d+/g).map(Number); },
      fillRect(x, y, w, h) { for (let b = y; b < Math.min(H, y + h); b++) for (let a = x; a < Math.min(W, x + w); a++) pixels.set([...style, 255], (b * W + a) * 4); },
      drawImage() { log.draws++; draw(pixels); },
      getImageData() { log.reads++; if (log.tainted) throw new Error('SecurityError'); return { data: pixels }; }
    }),
    toDataURL() { log.encodes++; return log.encoded || JPEG; }
  };
}

// The whole app with the player open. mac: what is stored as pairing.
// answer(body): the reply. requests holds what went to the app's own service,
// but for the checks of the Mac, which are in checks.
function setup({ item = {}, mac = paired(), consent, bridge = true, answer, status = () => state(mac && mac.disclosure), queue, saved, lang = 'en', duration = 7200, draw = scene, subs = [], creds = account } = {}) {
  const clock = { now: 1e12 }, requests = [], checks = [], progress = [], canvas = {};
  class XHR { open() {} setRequestHeader() {} getResponseHeader() { return null; } overrideMimeType() {} send() {} abort() {} }
  const s = loadApp({ scripts: SCRIPTS, clock, globals: { XMLHttpRequest: XHR, Uint8Array } }), { A, R, F, body } = s;
  if (bridge) s.context.window.webOS = fakeBridge(requests, answer, checks, status);
  const create = s.document.createElement;
  s.document.createElement = tag => tag === 'canvas' ? fakeCanvas(draw, canvas) : create(tag);
  A.creds = { ...creds };
  A.store.set('iptv_creds', creds);
  s.context.window.btoa = btoa;
  s.context.window.performance = { now: () => clock.now };
  A.prefs.sub = 'en';
  A.prefs.uiLang = lang;
  A.applyLang();
  if (mac) A.store.set('velvo_scene_companion', mac);
  if (consent) A.prefs.sceneFacts = { grant: mac.grant, id: mac.disclosure.id, research: true, frame: false, dialogue: false, ...consent };
  A.luna = (uri, params, cb) => { if (cb) cb(null); };
  A.probe = (url, ext, cb) => { cb({ status: 'tamam', audio: [], subs, totalBytes: 90000 }); return () => {}; };
  A.openVodRelay = (url, container, onReady) => { onReady(null); return () => {}; };
  const overlay = A.subtitleOverlay;
  A.subtitleOverlay = function (...args) { A.subtitleOverlayState = args[7]; return overlay.apply(this, args); };
  const put = A.progress.put;
  A.progress.put = function (key, value) { progress.push([key, value.t]); return put.call(this, key, value); };
  const full = { kind: 'movie', id: 1, title: 'Glass Harbor', year: '2031', imdbId: 'tt9900001', ext: 'mp4', ...item };
  if (saved) A.externalSubtitle.save(full, { language: 'en', release: 'one' }, saved);
  A.screens.before = { render(el) { el.appendChild(A.fc(A.h('div'), 'before-1', () => {})); } };
  R.go('before');
  R.go('player', { item: full, queue });
  const video = body.querySelector('#video');
  let position = 0;
  const seeks = [];
  Object.defineProperty(video, 'currentTime', { get: () => position, set(value) { seeks.push(value); position = value; } });
  Object.assign(video, { duration, readyState: 4, paused: false, mediaId: 'm1', audioTracks: [] });
  const event = (code, extra) => ({ keyCode: code, preventDefault() {}, ...extra });
  const o = { ...s, video, requests, checks, progress, seeks, clock, canvas, full,
    at(value) { position = value; video.dispatch('timeupdate'); },
    get panel() { return body.querySelector('.facts-panel'); },
    get state() { return o.panel && o.panel.getAttribute('data-state'); },
    get cards() { return body.querySelectorAll('.fp-card').map(card => [card.querySelector('.fp-value').textContent, card.querySelector('.fp-match').textContent]); },
    // The way to what is not about this scene: ['title Movie facts · 2'].
    get rows() { return body.querySelectorAll('.fp-row').map(row => row.getAttribute('data-key').slice(6) + ' ' + row.querySelector('b').textContent); },
    get heading() { return [body.querySelector('.fp-title').textContent, o.panel.getAttribute('aria-label'), body.querySelector('.fp-status').textContent]; },
    get playing() { return !video.paused; },
    route: () => R.top().name,
    node: name => body.descendants().find(node => node.getAttribute('data-key') === name),
    down(code, extra) { s.handlers.keydown(event(code, extra)); },
    up(code) { s.handlers.keyup(event(code)); },
    tap(code) { o.down(code); s.wait(40); o.up(code); s.wait(40); },
    select(name) { F.set(o.node(name)); o.tap(OK); },
    // Opens the panel with OK and waits until its buttons count.
    facts() { if (body.querySelector('.posd.bottom').classList.contains('off')) o.tap(UP); o.select('p-facts'); s.wait(800); }
  };
  video.dispatch('loadedmetadata');
  video.dispatch('playing');
  s.wait(200);
  o.at(600); o.at(600.5); s.wait(100);
  video.calls.length = 0;
  return o;
}

const SOURCE = { title: 'Glass Harbor (film) - Wikipedia', url: 'https://en.wikipedia.org/wiki/Glass_Harbor_(film)' };
const card = over => ({ kind: 'location', template: 'filmed_at', values: { place: 'Aveiro, Portugal' }, match: 'title', clue: null, from: null, to: null, origin: 'web', source: SOURCE, ...over });
const reply = (over = {}) => ({ ...state('disclosure' in over ? over.disclosure : WEB), cards: [card()], clues: [], research: 'done', ...over });
const web = over => ({ mac: paired(WEB), consent: {}, answer: () => reply(), ...over });

// The real service with the real adapters, answering the TV at once.
async function endToEnd(pages, withAnalysis) {
  const net = fakeRequest(call => call.host === 'api.anthropic.com' ? claude(['lighthouse']) : brave(pages)), exchange = createTransport(net.request);
  const service = createService({ instance: INSTANCE, search: { id: 'brave', name: 'Brave Search', run: SEARCH.brave.create({ exchange, key: 'k' }) },
    analysis: withAnalysis ? { id: 'anthropic', name: 'Anthropic', run: ANALYSIS.anthropic.create({ exchange, key: 'k', model: 'm' }) } : null });
  return { net, serve: async one => one.reply(await service.facts(parseRequest(JSON.parse(JSON.stringify(one.body))), new AbortController().signal)) };
}

test('a press pauses, asks the Mac once, shows cited cards, and Back plays on', async () => {
  const { net, serve } = await endToEnd(PAGES), s = setup(web({ answer: undefined }));
  s.facts();
  assert.deepEqual([s.state, s.playing, s.video.calls.join()], ['loading', false, 'pause']);
  assert.deepEqual(JSON.parse(JSON.stringify(s.requests[0].body)), { v: 1, language: 'en', work: { kind: 'movie', title: 'Glass Harbor', altTitles: [], year: 2031, imdbId: 'tt9900001', cut: '', season: null, episode: null },
    scene: { time: 600, duration: 7200 }, consent: { disclosure: WEB.id, research: true, frame: false, dialogue: false } });
  const { body, ...parameters } = s.requests[0].parameters;
  assert.deepEqual([s.requests[0].uri, s.requests[0].method, s.requests[0].subscribe], ['luna://io.github.ftanborn.velvo.stream', 'sceneFacts', true]);
  assert.deepEqual({ ...parameters }, { action: 'facts', host: '192.168.1.20', port: 8765, name: NAME, ca: '', token: TOKEN, binding: WEB.id });
  // The Mac was asked who it is before that, and told nothing.
  assert.deepEqual(JSON.parse(JSON.stringify(s.checks[0].parameters)), { action: 'status', host: '192.168.1.20', port: 8765, name: NAME, ca: '', body: { v: 1 }, token: TOKEN });
  await serve(s.requests[0]);
  assert.equal(s.requests[0].canceled, 1, 'the subscription ends with its answer');
  assert.deepEqual([s.state, s.cards, s.rows, s.key()], ['none', [], ['title Movie facts · 2'], 'facts-title']);
  s.wait(800);
  s.select('facts-title');
  assert.deepEqual([s.state, s.cards], ['title', [['Aveiro, Portugal', 'The title in general'], ['Lena Ortqvist', 'The title in general']]]);
  assert.match(s.panel.textContent, /Source: Glass Harbor \(film\) - Wikipedia · en\.wikipedia\.org/);
  assert.match(s.panel.textContent, /Web search: Brave Search/);
  s.tap(BACK);
  assert.deepEqual([s.state, s.playing, s.key()], ['none', false, 'facts-title'], 'Back leads to the scene first');
  s.tap(BACK);
  assert.deepEqual([s.panel, s.playing, s.route(), s.key()], [null, true, 'player', 'p-facts']);
  assert.deepEqual(s.seeks, []);
  // The same scene again comes from memory once the Mac has been checked, a
  // later one asks again.
  const made = net.calls.length;
  s.facts();
  assert.deepEqual([s.state, s.rows, s.requests.length, s.checks.length], ['none', ['title Movie facts · 2'], 1, 2]);
  s.tap(BACK);
  s.at(640);
  s.facts();
  assert.deepEqual([s.state, s.requests.length], ['loading', 2]);
  await serve(s.requests[1]);
  assert.deepEqual([s.rows, net.calls.length], [['title Movie facts · 2'], made]);
});

test('nothing goes to the Mac for the cloud before the viewer allows it there', () => {
  const s = setup({ mac: paired(BOTH) });
  s.facts();
  assert.deepEqual([s.state, s.requests.length, s.key()], ['consent', 0, 'facts-dialogue']);
  assert.match(s.panel.textContent, /Brave Search[\s\S]*Anthropic/);
  s.select('facts-allow');
  assert.equal(s.requests.length, 1);
  assert.deepEqual({ ...s.requests[0].body.consent }, { disclosure: BOTH.id, research: true, frame: false, dialogue: false });
  assert.deepEqual([s.requests[0].body.frame, s.requests[0].body.dialogue, s.canvas.draws], [undefined, undefined, undefined]);
  const local = setup({ mac: paired(BOTH) });
  local.facts();
  local.select('facts-local');
  assert.equal(local.requests[0].body.consent.research, false);
  // Consent for one set of providers does not cover another.
  const other = { ...BOTH, id: INSTANCE + ':other', search: 'Other Search' }, moved = setup({ mac: paired(BOTH), consent: {}, status: () => state(other) });
  moved.facts();
  assert.deepEqual([moved.state, moved.requests.length], ['consent', 0]);
  assert.match(moved.panel.textContent, /Other Search/);
  local.requests[0].reply(reply({ cards: [], disclosure: other }));
  assert.deepEqual([local.state, local.requests.length], ['changed', 1], 'and nothing is sent again by itself');
  assert.equal(local.A.sceneFacts.consent(local.A.sceneFacts.companion()), null);
});

test('a second OK right after the panel opens allows nothing, and neither does a held one', () => {
  const s = setup({ mac: paired(WEB) });
  s.tap(UP);
  s.F.set(s.node('p-facts'));
  s.down(OK);
  for (let i = 0; i < 20; i++) { s.wait(100); s.down(OK); }
  s.F.set(s.node('facts-allow'));
  for (let i = 0; i < 5; i++) { s.wait(100); s.down(OK); }
  s.up(OK);
  assert.deepEqual([s.state, s.requests.length], ['consent', 0]);
  s.tap(BACK);
  s.F.set(s.node('p-facts'));
  s.tap(OK);
  s.F.set(s.node('facts-allow'));
  s.tap(OK);
  assert.deepEqual([s.state, s.requests.length, s.A.prefs.sceneFacts], ['consent', 0, undefined]);
});

test('each state of the Mac has its own message, and a retry where one helps', () => {
  const none = setup({ mac: null });
  none.facts();
  assert.deepEqual([none.state, none.requests.length, none.key()], ['unconfigured', 0, 'facts-close']);
  none.tap(OK);
  assert.deepEqual([none.panel, none.playing], [null, true]);
  for (const [name, fail] of [...['offline', 'timeout', 'unauthorized', 'busy', 'certificate', 'failed'].map(name => [name, x => x.fail(name)]), ['failed', x => x.fail('constructor')], ['failed', x => x.fail()],
    ['failed', x => x.raw({})], ['failed', x => x.raw({ reply: 'nonsense' })], ['failed', x => x.reply(reply({ v: 2 }))], ['failed', x => x.reply(reply({ instance: 'x' }))], ['failed', x => x.reply(reply({ research: 'x' }))]]) {
    const s = setup(web({ answer: undefined }));
    s.facts();
    fail(s.requests[0]);
    assert.equal(s.state, name);
    const again = !['unauthorized', 'certificate'].includes(name);
    assert.equal(!!s.node('facts-retry'), again);
    if (!again) continue;
    s.wait(800);
    s.select('facts-retry');
    s.requests[1].reply(reply());
    assert.deepEqual([s.state, s.rows], ['none', ['title Movie facts · 1']]);
  }
  const failed = setup(web({ answer: () => reply({ cards: [], research: 'auth' }) }));
  failed.facts();
  assert.match(failed.panel.textContent, /No scene facts for this moment\. The search service did not accept the key/);
  const empty = setup(web({ answer: () => reply({ cards: [] }) }));
  empty.facts();
  assert.deepEqual([empty.state, empty.rows, empty.key()], ['none', [], 'facts-close']);
});

test('an answer shows nothing but known templates with a source, never as markup', () => {
  const bad = [card({ template: 'constructor' }), card({ kind: 'x' }), card({ match: 'scene' }), card({ match: 'related', clue: 'bridge' }), card({ from: 1, to: 2 }), card({ template: 'scene_filmed_at', match: 'title', clue: 'bridge' }), card({ kind: 'prop' }), card({ origin: 'x' }),
    card({ template: 'note', values: { text: 'Free words from the web.' } }), card({ source: null }), card({ source: { title: 'x', url: 'http://en.wikipedia.org/' } }),
    card({ source: { title: 'x', url: 'javascript:alert(1)' } }), card({ values: { place: 'x'.repeat(81) } }), card({ values: { place: 'a\u202eb' } }), null];
  bad.forEach(one => {
    const s = setup(web({ answer: () => reply({ cards: [one] }) }));
    s.facts();
    assert.deepEqual([s.state, s.cards, s.rows], ['none', [], []], JSON.stringify(one));
  });
  const s = setup(web({ answer: () => reply({ cards: [card({ values: { place: '<img src=x onerror=alert(1)>' } })] }) }));
  s.facts();
  s.select('facts-title');
  assert.equal(s.cards[0][0], '<img src=x onerror=alert(1)>');
  assert.equal(s.panel.querySelector('img'), null);
  const late = card({ origin: 'notes', match: 'scene', template: 'note', kind: 'prop', values: { text: 'Later on.' }, from: 700, to: 720 });
  const notes = setup(web({ answer: () => reply({ cards: [late, { ...late, values: { text: 'Now.' }, from: 590 }, { ...late, values: { text: 'Over.' }, from: 590, to: 599 }] }) }));
  notes.facts();
  assert.deepEqual(notes.cards, [['Now.', 'This scene']]);
});

test('a web fact about some scene is shown as one about the title, never as this scene, in English and Turkish', () => {
  const cards = [card({ template: 'scene_filmed_at', match: 'related', clue: 'lighthouse' }), card({ template: 'made_by', kind: 'prop', match: 'related', clue: 'sword', values: { name: 'Tomas Verrin' } })];
  const answer = () => reply({ disclosure: BOTH, clues: [{ id: 'lighthouse', from: 'analysis' }, { id: 'sword', from: 'dialogue' }], cards }), saved = '1\n00:09:59,000 --> 00:10:02,000\nTake the sword.';
  const options = { mac: paired(BOTH), consent: { frame: true, dialogue: true }, answer, saved }, en = setup(options), tr = setup({ ...options, lang: 'tr' });
  [[en, 'The title in general', /does not say which scene it means\. Whether it has to do with the one you paused is not known/, /AI guess from the picture, not a fact: Lighthouse/, /Word in the subtitles: Sword/],
    [tr, 'Yapımın geneli', /hangi sahne olduğunu belirtmiyor/, /görüntü tahmini, bilgi değil: Deniz feneri/, /Altyazıda geçen sözcük: Kılıç/]].forEach(([s, match, ...texts]) => {
    s.facts();
    const first = s.panel.textContent, plain = () => assert.doesNotMatch(s.panel.textContent, /This scene|May be this|Bu sahne(?! bilgisi)/);
    assert.deepEqual([s.state, s.cards, s.rows.length], ['none', [], 1]);
    plain();
    s.select('facts-title');
    assert.deepEqual(s.cards.map(one => one[1]), [match, match]);
    texts.forEach(text => assert.match(first + s.panel.textContent, text));
    plain();
  });
  assert.equal(tr.requests[0].body.language, 'tr');
});

// --- Facts of the scene, and everything else --------------------------------
const noted = (text, over) => card({ origin: 'notes', template: 'note', kind: 'production', values: { text }, source: { title: 'My notes', url: 'https://example.org/notes' }, ...over });
const timed = (text, over) => noted(text, { match: 'scene', from: 590, to: 610, ...over });
const GENERAL = ['The first.', 'The second.', 'The third.', 'The fourth.'].map(text => noted(text));
const notesOnly = (cards, over) => ({ mac: paired(), answer: () => reply({ disclosure: null, research: 'off', cards }), ...over });

test('four notes about the title are no scene facts: none is counted or shown until the viewer asks for them', () => {
  for (const [lang, item, none, row, about, to] of [
    ['en', {}, 'No scene facts for this moment.', 'Movie facts', 'About the whole movie, not this moment.', 'Back to scene facts'],
    ['tr', {}, 'Bu an için sahne bilgisi yok.', 'Film bilgileri', 'Filmin geneli içindir, bu an için değil.', 'Sahne bilgisine dön'],
    ['en', { kind: 'series', season: 1, epNum: 2 }, 'No scene facts for this moment.', 'Series and episode facts', 'About the series or episode, not this moment.', 'Back to scene facts'],
    ['tr', { kind: 'series', season: 1, epNum: 2 }, 'Bu an için sahne bilgisi yok.', 'Dizi ve bölüm bilgileri', 'Dizinin ya da bölümün geneli içindir, bu an için değil.', 'Sahne bilgisine dön']]) {
    const s = setup(notesOnly(GENERAL, { lang, item })), scene = lang === 'en' ? 'Scene facts' : 'Sahne bilgisi';
    s.facts();
    const first = () => {
      assert.deepEqual([s.state, s.heading, s.cards, s.rows, s.key()], ['none', [scene, scene, none], [], [`title ${row} · 4`], 'facts-title']);
      assert.doesNotMatch(s.panel.textContent, /The (?:first|second|third|fourth)\./);
    };
    first();
    assert.deepEqual([s.node('facts-title').getAttribute('role'), s.node('facts-title').getAttribute('aria-label')], ['button', `${row}, 4. ${about}`]);
    s.select('facts-title');
    assert.deepEqual([s.state, s.heading, s.cards.map(one => one[0]), s.key()], ['title', [row, row, '4 · ' + about], ['The first.', 'The second.', 'The third.', 'The fourth.'], 'facts-card-0']);
    assert.match(s.panel.textContent, /My notes · example\.org/);
    assert.equal(s.node('facts-back').textContent, to);
    s.wait(800);
    s.select('facts-back');
    first();
    // The same from memory.
    s.tap(BACK);
    assert.equal(s.panel, null);
    s.facts();
    assert.equal(s.requests.length, 1);
    first();
  }
});

test('with nothing at all there is one plain line, and Close', () => {
  const s = setup(notesOnly([]));
  s.facts();
  assert.deepEqual([s.state, s.heading[2], s.cards, s.rows, s.key(), s.panel.querySelector('.vtrack').children.length], ['none', 'No scene facts for this moment.', [], [], 'facts-close', 0]);
});

test('only facts with a time that covers this moment count as facts of the scene, wherever they come in the answer', () => {
  const s = setup(notesOnly([GENERAL[0], timed('Now.'), GENERAL[1], timed('Over.', { to: 599 }), timed('Exactly now.', { from: 600, to: 600 + 1 })]));
  s.facts();
  assert.deepEqual([s.state, s.heading[2], s.cards, s.rows, s.key()], ['results', 'Scene facts for this moment: 2', [['Now.', 'This scene'], ['Exactly now.', 'This scene']], ['title Movie facts · 2'], 'facts-card-0']);
  assert.doesNotMatch(s.panel.textContent, /The first|Over/);
  s.select('facts-title');
  assert.deepEqual([s.state, s.cards.map(one => one[0]), /Now/.test(s.panel.textContent)], ['title', ['The first.', 'The second.'], false]);
  s.tap(BACK);
  assert.deepEqual([s.state, s.cards.length, s.key()], ['results', 2, 'facts-title']);
  // Without any other fact there is no way to one.
  const only = setup(notesOnly([timed('Now.')]));
  only.facts();
  assert.deepEqual([only.state, only.heading[2], only.rows], ['results', 'Scene facts for this moment: 1', []]);
});

// A note for 590 to 600 is about 600 itself, and no longer about 600.5.
const TAKES = { status: () => state(null, { scene: ['past'] }) }, sent = s => ({ ...s.requests[0].body.scene });
test('a note that ends at the paused second counts at that very moment only, and a Mac that lists it is told that the moment is past it', () => {
  const cards = [timed('Now.'), timed('Just over.', { to: 600 })], now = [['Now.', 'This scene']];
  // An older Mac gets what it always got, as it refuses anything else. The TV
  // leaves the note out itself.
  const old = setup(notesOnly(cards));
  old.facts();
  assert.deepEqual([old.state, old.cards, sent(old)], ['results', now, { time: 600, duration: 7200 }]);
  for (const status of [() => state(null, { scene: 'past' }), () => state(null, { scene: ['other'] })]) {
    const other = setup(notesOnly(cards, { status }));
    other.facts();
    assert.deepEqual([other.cards, sent(other)], [now, { time: 600, duration: 7200 }]);
  }
  const told = setup(notesOnly(cards, TAKES));
  told.facts();
  assert.deepEqual([told.cards, sent(told)], [now, { time: 600, duration: 7200, past: true }]);
  // The same from memory, with no new request.
  told.tap(BACK);
  told.facts();
  assert.deepEqual([told.cards, told.checks.length, told.requests.length], [now, 2, 1]);
  // At exactly 600 both count, and there is nothing to tell.
  const exact = setup(notesOnly(cards, TAKES));
  exact.at(600);
  exact.facts();
  assert.deepEqual([exact.cards, sent(exact)], [[...now, ['Just over.', 'This scene']], { time: 600, duration: 7200 }]);
  // A moment before a note begins never counts, whatever the Mac says.
  const early = setup(notesOnly([timed('Soon.', { from: 601, to: 640 })], TAKES));
  early.facts();
  assert.deepEqual([early.state, early.cards], ['none', []]);
});

test('close to the end of a length that is no whole second, the time sent stays within it and each card is checked at the moment', () => {
  const cards = [timed('Over the end.', { from: 7190, to: 7201 }), timed('To the end.', { from: 7190, to: 7200 }), timed('Before.', { from: 7190, to: 7199 })];
  for (const [over, body] of [[TAKES, { time: 7200, duration: 7200, past: true }], [{}, { time: 7200, duration: 7200 }]]) {
    const s = setup(notesOnly(cards, { duration: 7200.6, ...over }));
    s.at(7200.4);
    s.facts();
    assert.deepEqual([s.cards, sent(s)], [[['Over the end.', 'This scene']], body]);
    assert.doesNotThrow(() => parseRequest(s.requests[0].body));
  }
});

test('with the real service, a note that is over by a fraction of a second takes none of the six places once the Mac is told', async () => {
  const source = { title: 'My notes', url: 'https://example.org/notes' }, note = (text, over) => ({ template: 'note', kind: 'production', values: { text }, source, ...over });
  const notes = [readNote({ work: { kind: 'movie', title: 'Glass Harbor', year: 2031, imdbId: 'tt9900001', duration: 7200 },
    facts: [note('Just over.', { from: 590, to: 600 }), ...[1, 2, 3, 4, 5, 6].map(n => note(`General ${n}.`))] })];
  const service = createService({ instance: INSTANCE, notes: () => notes });
  for (const [over, sent, shown] of [[{}, 6, 5], [TAKES, 6, 6]]) {
    const s = setup({ mac: paired(), answer: undefined, ...over });
    s.facts();
    const answer = await service.facts(parseRequest(JSON.parse(JSON.stringify(s.requests[0].body))), new AbortController().signal);
    s.requests[0].reply(answer);
    assert.equal(answer.cards.length, sent);
    assert.equal(answer.cards.some(card => card.values.text === 'Just over.'), shown === 5, 'an older Mac still sends it');
    assert.deepEqual([s.state, s.cards, s.rows], ['none', [], [`title Movie facts · ${shown}`]]);
  }
});

test('a failed search is told beside the facts there are, and none of them becomes one of the scene', () => {
  for (const [lang, none, why] of [['en', 'No scene facts for this moment.', 'The search limit was reached.'], ['tr', 'Bu an için sahne bilgisi yok.', 'Arama sınırına ulaşıldı.']]) {
    const s = setup(web({ lang, answer: () => reply({ research: 'limit', cards: GENERAL }) }));
    s.facts();
    assert.deepEqual([s.heading[2], s.rows.length, !!s.node('facts-retry')], [none + ' ' + why, 1, true]);
  }
  const both = setup(web({ answer: () => reply({ research: 'limit', cards: [timed('Now.')] }) }));
  both.facts();
  assert.equal(both.heading[2], 'Scene facts for this moment: 1 The search limit was reached.');
});

test('every key and the pointer work in the view behind the first one, and a change of playback ends it', () => {
  const there = () => { const s = setup(notesOnly(GENERAL)); s.facts(); s.select('facts-title'); assert.equal(s.state, 'title'); s.wait(800); return s; };
  const esc = there();
  esc.tap(ESC);
  assert.deepEqual([esc.state, esc.playing], ['none', false]);
  const play = there();
  play.tap(PLAY);
  assert.deepEqual([play.panel, play.playing], [null, true], 'Play closes all of it');
  const stop = there();
  stop.tap(STOP);
  assert.equal(stop.route(), 'before');
  const close = there();
  close.select('facts-close');
  assert.deepEqual([close.panel, close.playing], [null, true]);
  const mouse = there();
  mouse.pointer.hover(mouse.node('facts-back'));
  mouse.pointer.click(mouse.node('facts-back'));
  assert.equal(mouse.state, 'none');
  mouse.wait(800);
  mouse.pointer.click(mouse.node('facts-title'));
  assert.equal(mouse.state, 'title');
  const held = there();
  for (let i = 0; i < 5; i++) { held.down(BACK); held.wait(100); }
  assert.equal(held.state, 'none', 'one press, one step');
  held.up(BACK);
  const moved = there();
  moved.at(640);
  assert.deepEqual([moved.state, moved.cards, moved.heading[0]], ['stale', [], 'Scene facts']);
  moved.tap(BACK);
  assert.equal(moved.panel, null);
  const quick = setup(notesOnly(GENERAL));
  quick.facts();
  quick.select('facts-title');
  quick.tap(OK);
  assert.equal(quick.state, 'title', 'a second OK at once does nothing');
});

test('every text of the panel has an English translation', () => {
  const { A } = loadApp({ scripts: ['i18n'] }), source = require('node:fs').readFileSync('app/js/scene-facts.js', 'utf8');
  A.lang = 'en';
  const texts = [...source.matchAll(/'((?:[^'\\\n]|\\.)*[çğıöşüÇĞİÖŞÜâ](?:[^'\\\n]|\\.)*)'/g)].map(match => match[1].replace(/\\'/g, "'"));
  assert.ok(texts.length > 35, String(texts.length));
  texts.forEach(text => assert.notEqual(A.t(text), text, text));
});

test('memory is dropped with the account, the profile and the permissions', () => {
  const again = change => {
    const s = setup(web());
    s.facts(); s.tap(BACK);
    s.facts();
    assert.equal(s.requests.length, 1);
    s.tap(BACK);
    change(s);
    s.facts();
    return s.requests.length;
  };
  assert.equal(again(() => {}), 1);
  assert.equal(again(s => s.A.sceneFacts.saveConsent(s.A.sceneFacts.companion(), { research: true, dialogue: true })), 2);
  assert.equal(again(s => { s.clock.now += 31 * 60000; }), 2);
  assert.equal(again(s => { s.at(590); }), 2, 'nothing found later is shown for an earlier scene');
  assert.equal(again(s => { s.A.lang = 'tr'; }), 2);
  const s = setup(web());
  s.facts(); s.tap(BACK);
  s.A.creds = { ...account };
  s.R.back();
  s.R.go('player', { item: s.full });
  const video = s.body.querySelector('#video');
  Object.assign(video, { duration: 7200, readyState: 4, paused: false, mediaId: 'm2', currentTime: 600.5, audioTracks: [] });
  video.dispatch('loadedmetadata'); video.dispatch('playing');
  s.wait(200);
  s.facts();
  assert.equal(s.requests.length, 2);
});

test('an answer that comes late, or for another account or stream, changes nothing', () => {
  const ways = {
    'closed': s => s.tap(BACK),
    'account': s => { s.A.creds = { ...account }; },
    'profile': s => { s.A.profileId = 'p2'; },
    'left': s => s.tap(STOP)
  };
  for (const [name, leave] of Object.entries(ways)) {
    const s = setup(web({ answer: undefined }));
    s.facts();
    leave(s);
    if (name === 'closed' || name === 'left') assert.equal(s.requests[0].canceled, 1, name);
    s.requests[0].reply(reply());
    assert.equal(s.state, name === 'account' || name === 'profile' ? 'stale' : null, name);
    assert.equal(s.cards.length, 0, name);
    if (name === 'account' || name === 'profile') {
      s.tap(BACK);
      assert.deepEqual([s.panel, s.playing], [null, false], 'the playback of another is not resumed');
    }
  }
});

test('playback goes on only if it did before, and media keys keep their meaning', () => {
  const paused = setup(web());
  paused.tap(PAUSE);
  paused.facts();
  paused.tap(BACK);
  assert.equal(paused.playing, false);
  const s = setup(web());
  s.facts(); s.tap(PAUSE); s.tap(FF); s.tap(BACK);
  assert.deepEqual([s.panel, s.playing, s.seeks], [null, false, []]);
  s.facts(); s.tap(PLAY);
  assert.deepEqual([s.panel, s.playing], [null, true]);
  s.facts(); s.tap(PLAYPAUSE);
  assert.deepEqual([s.panel, s.playing], [null, true]);
  s.facts(); s.tap(STOP);
  assert.deepEqual([s.route(), s.panel], ['before', null]);
});

test('Back leaves one layer at a time, also when held', () => {
  const s = setup(web());
  s.facts();
  s.down(BACK);
  for (let i = 0; i < 20; i++) { s.wait(100); s.down(BACK); }
  s.up(BACK);
  assert.deepEqual([s.panel, s.route()], [null, 'player']);
});

test('the pointer reaches the panel only, and a press on the video closes it', () => {
  const s = setup(web());
  s.tap(UP);
  s.pointer.click(s.node('p-facts'));
  assert.deepEqual([s.state, s.rows.length], ['none', 1]);
  s.pointer.hover(s.node('p-play'));
  assert.notEqual(s.key(), 'p-play');
  s.pointer.hover(s.node('facts-close'));
  assert.equal(s.key(), 'facts-close');
  s.pointer.click(s.node('p-restart'));
  assert.ok(s.panel);
  s.video.dispatch('click');
  assert.deepEqual([s.panel, s.playing], [null, true]);
});

test('an unsettled place opens nothing and is left alone', () => {
  const states = {
    seeking: s => { s.video.seeking = true; }, loading: s => { s.video.readyState = 1; }, error: s => { s.video.error = { code: 3 }; }, length: s => { s.video.duration = Infinity; },
    restart: s => { s.select('p-restart'); s.video.calls.length = 0; }
  };
  for (const [name, change] of Object.entries(states)) {
    const s = setup(web());
    s.tap(UP);
    change(s);
    const seeks = s.seeks.length;
    s.select('p-facts');
    assert.deepEqual([s.panel, s.requests.length, s.video.calls.join(), s.seeks.length], [null, 0, '', seeks], name);
  }
  const s = setup(web());
  s.tap(UP);
  s.F.set(s.node('p-seek'));
  s.down(RIGHT);
  s.pointer.click(s.node('p-facts'));
  assert.equal(s.panel, null, 'a seek preview is open');
});

test('a lost connection closes the panel and leaves reconnecting to the player', () => {
  const s = setup(web({ answer: undefined }));
  s.facts();
  s.video.error = { code: 2 };
  s.video.dispatch('error');
  assert.deepEqual([s.panel, s.requests[0].canceled], [null, 1]);
  s.requests[0].reply(reply());
  assert.equal(s.panel, null);
});

test('the end behind the panel is saved but neither leaves nor starts the next episode', () => {
  const episodes = [1, 2].map(num => ({ id: 10 + num, ext: 'mp4', title: 'E' + num, season: 1, num }));
  const options = web({ item: { kind: 'series', id: 11, seriesId: 5, title: 'Night Quay', imdbId: undefined, year: undefined, listing: { year: '2031' }, season: 1, epNum: 1 }, queue: episodes });
  const s = setup(options);
  s.at(7199.8);
  s.facts();
  assert.deepEqual([s.requests[0].body.work.kind, s.requests[0].body.work.season, s.requests[0].body.work.episode, s.requests[0].body.work.year], ['episode', 1, 1, 2031]);
  s.at(7200);
  s.video.ended = true;
  s.video.dispatch('ended');
  s.wait(5000);
  s.tap(BACK);
  s.wait(5000);
  assert.deepEqual([s.route(), s.panel, s.video.calls.join()], ['player', null, 'pause']);
  assert.ok(s.progress.some(([key, time]) => key === 'e11' && time === 7200));
  assert.match(s.body.querySelector('.psub').textContent, /E1|^$/);
  // A countdown already running stops when the panel opens.
  const counting = setup(options);
  counting.at(7200);
  counting.video.ended = counting.video.paused = true;
  counting.video.dispatch('ended');
  counting.facts();
  counting.wait(5000);
  assert.ok(counting.panel);
  counting.tap(BACK);
  counting.wait(5000);
  assert.equal(counting.video.calls.includes('play'), false);
});

test('live TV and an uncertain title ask for nothing', () => {
  const live = setup(web({ item: { kind: 'live', id: 9, title: 'News' } }));
  live.tap(UP);
  assert.equal(live.node('p-facts'), undefined);
  for (const item of [{ year: '', imdbId: undefined }, { yearConflict: true }, { subtitleDetailsConflict: true }, { subtitleDetailsImdb: 'tt9900002' }, { title: 'panel.example.com' }, { title: 'http://10.0.0.1/movie/u/p/1.mkv' }]) {
    const s = setup(web({ item }));
    s.facts();
    assert.deepEqual([s.state, s.requests.length], ['identity', 0], JSON.stringify(item));
  }
});

test('only the last captions already shown go along, with permission, at their corrected time', () => {
  const time = t => new Date(t * 1000).toISOString().slice(11, 19) + ',000';
  const saved = [[588, 590, 'Too old.'], [596, 598, '<i>We sail</i> to the'], [599, 602, 'old lighthouse.'], [603, 605, 'He is the killer.']].map(([a, b, text], i) => `${i + 1}\n${time(a)} --> ${time(b)}\n${text}`).join('\n\n');
  const s = setup(web({ saved, consent: { dialogue: true } }));
  s.facts();
  assert.deepEqual([...s.requests[0].body.dialogue], ['We sail to the', 'old lighthouse.']);
  const without = setup(web({ saved }));
  without.facts();
  assert.equal(without.requests[0].body.dialogue, undefined);
  // Captions moved four seconds later in the timing panel.
  const later = setup(web({ saved, consent: { dialogue: true } }));
  later.tap(UP);
  later.select('p-sub');
  later.select('sub-timing');
  later.select('timing-field');
  const input = later.body.querySelector('.st-input');
  input.value = '4';
  input.dispatch('input');
  later.select('timing-later');
  later.select('timing-keep');
  later.facts();
  assert.deepEqual([...later.requests[0].body.dialogue], ['Too old.', 'We sail to the']);
});

test('captions inside the file count only if their text was read already, and native ones never', () => {
  const samples = [[590, 594], [597, 599], [600, 602], [604, 606]].map(([start, end], i) => ({ start, end, offset: 100 + i * 20, size: 20 }));
  for (const [track, lines] of [[{ lang: 'eng', type: 'altyazı', samples }, ['Over the bridge.']], [{ lang: 'eng', type: 'altyazı' }, undefined]]) {
    const s = setup(web({ subs: [track], consent: { dialogue: true } })), made = s.context.XMLHttpRequest;
    let reads = 0;
    s.tap(UP);
    s.select('p-sub');
    s.select('ps0');
    s.wait(400); // its own first read has started
    s.context.XMLHttpRequest = class extends made { open(method, url) { super.open(method, url); reads++; } };
    if (track.samples) s.A.subtitleOverlayState.cache[1] = 'Over the bridge.';
    s.facts();
    assert.deepEqual([s.requests[0].body.dialogue && [...s.requests[0].body.dialogue], reads], [lines, 0]);
  }
});

// --- The picture ---------------------------------------------------------
const fill = (...color) => pixels => { for (let i = 0; i < pixels.length; i += 4) pixels.set(color, i); };
const FRAMES = {
  'an untouched canvas, opaque and not black': () => {},
  'a canvas replaced only in part': pixels => { const before = pixels.slice(pixels.length / 2); scene(pixels); pixels.set(before, pixels.length / 2); },
  'a black picture': fill(0, 0, 0, 255), 'a nearly black picture': fill(9, 9, 9, 255), 'a transparent picture': fill(0, 0, 0, 0),
  'a picture with clear parts': pixels => { scene(pixels); pixels[3] = 0; }, 'a flat picture': fill(120, 90, 60, 255),
  'a drawing that throws': () => { throw new Error('InvalidStateError'); }
};
const allowed = { mac: paired(BOTH), consent: { frame: true } };

test('a readable picture goes along once, with permission and an analysis', () => {
  const s = setup(allowed);
  s.facts();
  assert.equal(s.requests[0].body.frame, JPEG);
  assert.deepEqual([s.canvas.draws, s.canvas.reads, s.canvas.encodes], [1, 1, 1]);
  const without = setup(web({ consent: { frame: true } }));
  without.facts();
  assert.deepEqual([without.requests[0].body.frame, without.canvas.draws], [undefined, undefined], 'no analysis is set up');
});

test('a picture that is not the scene is never sent, and the search goes on without it', () => {
  for (const [name, draw] of Object.entries(FRAMES)) {
    const s = setup({ ...allowed, draw, answer: () => reply({ disclosure: BOTH }) });
    s.facts();
    assert.equal('frame' in s.requests[0].body, false, name);
    assert.deepEqual([s.canvas.draws, s.canvas.encodes], [1, 0], name);
    assert.deepEqual([s.state, s.rows.length], ['none', 1]);
    assert.match(s.panel.textContent, /picture couldn't be read/);
  }
});

test('a picture that cannot be read or belongs to another moment is never sent', () => {
  const { A, document } = loadApp({ scripts: ['i18n', 'scene-facts'] }), take = (log, valid, draw = scene) => {
    document.createElement = () => fakeCanvas(draw, log);
    return A.sceneFacts.frame({}, valid);
  };
  const tainted = {};
  Object.defineProperty(tainted, 'tainted', { get: () => true });
  assert.equal(take(tainted, () => true), null);
  const never = {};
  assert.equal(take(never, () => false), null);
  assert.equal(never.draws, undefined);
  let asked = 0;
  const moved = {};
  assert.equal(take(moved, () => ++asked === 1), null);
  assert.equal(moved.encodes, 0);
  const large = {}, other = {};
  Object.defineProperty(large, 'encoded', { value: JPEG + 'A'.repeat(100000) });
  Object.defineProperty(other, 'encoded', { value: 'data:image/png;base64,AAAA' });
  assert.equal(take(large, () => true), null);
  assert.equal(take(other, () => true), null);
  assert.equal(take({}, () => true), JPEG);
  // In the player: the clock moves while the video is drawn.
  let s;
  s = setup({ ...allowed, draw: pixels => { scene(pixels); s.at(603); } });
  s.facts();
  assert.deepEqual([s.state, s.requests.length], ['stale', 0]);
});

test('the one try with the canvas is for the moment of the press as well: any step of the clock before or while it is read costs the picture', () => {
  const before = setup({ ...allowed, status: null, answer: () => reply({ disclosure: BOTH }) });
  before.at(734.9);
  before.facts();
  before.at(735.1);
  before.checks[0].reply(state(BOTH));
  assert.deepEqual([before.canvas.draws, before.requests.length, 'frame' in before.requests[0].body, before.requests[0].body.scene.time, before.rows.length], [undefined, 1, false, 734, 1]);
  let s;
  s = setup({ ...allowed, draw: pixels => { scene(pixels); s.at(600.51); }, answer: () => reply({ disclosure: BOTH }) });
  s.facts();
  assert.deepEqual([s.canvas.draws, s.canvas.encodes, 'frame' in s.requests[0].body, s.rows.length], [1, 0, false, 1]);
  s = setup({ ...allowed, answer: () => reply({ disclosure: BOTH }) });
  Object.defineProperty(s.canvas, 'encoded', { get() { s.at(600.51); return JPEG; } });
  s.facts();
  assert.deepEqual([s.canvas.encodes, 'frame' in s.requests[0].body, s.rows.length], [1, false, 1]);
});

// --- Pairing and settings ------------------------------------------------
test('only addresses of a home network are accepted', () => {
  const { A } = loadApp({ scripts: ['i18n', 'scene-facts'] }), parse = A.sceneFacts.parseAddress;
  assert.equal(parse(' 192.168.1.20 '), ADDRESS);
  assert.equal(parse('10.0.0.5:9000'), '10.0.0.5:9000');
  assert.equal(parse('127.0.0.1'), null);
  assert.deepEqual([' Mac.Home.Arpa ', 'mac', '192.168.1.20', 'mac.home.arpa/x', ''].map(A.sceneFacts.parseName), ['mac.home.arpa', null, null, null, null]);
  assert.deepEqual([CA.cert, ' ' + CA.base64 + '\n', '', CA.cert + CA.cert, CA.key, 'x'].map(A.sceneFacts.parseCa), [CA.base64, CA.base64, '', null, null, null]);
  ['8.8.8.8', '172.32.0.1', '192.168.1.256', '192.168.1.20:80', '192.168.1.20:99999', 'mac.local', 'http://192.168.1.20', '192.168.1.20/x', '169.254.1.1', ''].forEach(value => assert.equal(parse(value), null, value));
});

function settings(answer) {
  const requests = [], clock = { now: 1e12 }, s = loadApp({ scripts: SCRIPTS, clock }), { A, R, F, body } = s;
  s.context.window.webOS = fakeBridge(requests, answer);
  A.creds = account;
  A.lang = 'en';
  R.go('settings');
  const node = name => body.descendants().find(one => one.getAttribute('data-key') === name), press = name => { F.set(node(name)); node(name).onok(); };
  press('tab-facts');
  const fill = over => Object.entries({ address: '192.168.1.20', name: NAME, ca: '', code: '1234 5678', ...over }).forEach(([key, value]) => { node('facts-' + key).value = value; });
  return { ...s, requests, node, press, fill, token: (over = {}) => ({ ...state('disclosure' in over ? over.disclosure : BOTH), token: TOKEN, ...over }) };
}

test('the settings pair with a certificate name and a code, show what goes where, and forget the Mac', () => {
  const s = settings(), { A, body, node, press, fill, requests } = s;
  assert.match((A.translateTree(body.querySelector('.panel')), body.textContent), /made only if the Mac shows a valid certificate/);
  assert.doesNotMatch(body.querySelector('.panel').textContent, /[çğıöşüÇĞİÖŞÜ]/);
  for (const [over, text] of [[{ address: 'example.com' }, /home network/], [{ name: 'mac' }, /name in the certificate, such as/], [{ ca: CA.key }, /not a single CA/], [{ code: '12' }, /wrong or has expired/]]) {
    fill(over);
    press('facts-pair');
    assert.match(body.textContent, text);
  }
  assert.equal(requests.length, 0);
  // A value set by developer tools announces nothing. It shows on the way to the button.
  fill({ ca: CA.cert });
  s.F.set(node('facts-pair'));
  assert.ok(body.textContent.includes(`Characters: ${CA.base64.length} · Last 8: ${CA.base64.slice(-8)}`));
  press('facts-pair');
  press('facts-pair');
  assert.equal(requests.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(requests[0].parameters)), { action: 'pair', host: '192.168.1.20', port: 8765, name: NAME, ca: CA.base64, body: { v: 1, code: '12345678' } });
  requests[0].fail('certificate');
  assert.match(body.textContent, /certificate couldn't be verified/);
  assert.equal(A.sceneFacts.companion(), null);
  press('facts-pair');
  requests[1].reply(s.token({ disclosure: { id: 'x' } }));
  assert.equal(A.sceneFacts.companion(), null);
  press('facts-pair');
  requests[2].reply(s.token());
  assert.match(body.textContent, /mac\.home\.arpa · 192\.168\.1\.20:8765/);
  assert.equal(A.sceneFacts.companion().ca, CA.base64);
  assert.equal(node('facts-frame'), undefined);
  press('facts-research');
  press('facts-frame');
  assert.deepEqual({ ...A.prefs.sceneFacts }, { grant: A.sceneFacts.companion().grant, id: BOTH.id, research: true, frame: true, dialogue: false, keep: false });
  assert.match(body.textContent, /Anthropic/);
  const panel = body.querySelector('.panel');
  A.translateTree(panel);
  assert.doesNotMatch(panel.textContent, /[çğıöşüÇĞİÖŞÜ]/, 'all of it is in English');
  press('facts-research');
  press('facts-research');
  assert.equal(A.sceneFacts.consent(A.sceneFacts.companion()).dialogue, false);
  press('facts-unpair');
  assert.equal(A.sceneFacts.companion(), null);
  assert.ok(node('facts-address'));
});

test('the controls of the settings take the page focus and say what they are and whether they are on, in both languages', () => {
  for (const [lang, research, dialogue, unpair] of [['en', /^Web research\. The name, year/, /^Subtitle lines\./, 'Remove pairing'], ['tr', /^Web araması\. Yapımın adı/, /^Altyazı satırları\./, 'Eşleştirmeyi kaldır']]) {
    const s = settings(), { node, press, fill, requests, document } = s, active = () => document.activeElement.getAttribute && document.activeElement.getAttribute('data-key');
    s.A.lang = lang;
    press('tab-facts');
    fill();
    s.F.set(node('facts-code'));
    assert.notEqual(active(), 'facts-code', 'the keyboard waits for OK');
    s.F.set(node('facts-pair'));
    assert.deepEqual([active(), node('facts-pair').getAttribute('role')], ['facts-pair', 'button']);
    press('facts-pair');
    requests[0].reply(s.token());
    const checked = name => [node(name).getAttribute('role'), node(name).getAttribute('aria-checked')];
    assert.deepEqual([active(), ...checked('facts-research')], ['facts-research', 'switch', 'false']);
    assert.match(node('facts-research').getAttribute('aria-label'), research);
    press('facts-research');
    assert.deepEqual([active(), ...checked('facts-research'), ...checked('facts-dialogue'), ...checked('facts-frame')], ['facts-research', 'switch', 'true', 'switch', 'false', 'switch', 'false']);
    assert.match(node('facts-dialogue').getAttribute('aria-label'), dialogue);
    press('facts-dialogue');
    assert.deepEqual([active(), ...checked('facts-dialogue'), s.A.prefs.sceneFacts.dialogue], ['facts-dialogue', 'switch', 'true', true]);
    press('facts-dialogue');
    assert.deepEqual([...checked('facts-dialogue'), s.A.prefs.sceneFacts.dialogue], ['switch', 'false', false]);
    s.F.set(node('facts-unpair'));
    assert.deepEqual([active(), node('facts-unpair').getAttribute('role'), s.A.t(node('facts-unpair').textContent)], ['facts-unpair', 'button', unpair]);
    s.F.set(node('tab-about'));
    assert.notEqual(active(), 'facts-unpair');
  }
});

test('a pairing that was left stores nothing, whatever the Mac answers later', () => {
  const ways = { 'another tab': s => s.press('tab-about'), 'Back': s => s.R.back(), 'another screen': s => s.R.root('profiles'), 'the same tab again': s => s.press('tab-facts') };
  for (const [name, leave] of Object.entries(ways)) {
    const s = settings();
    s.A.screens.profiles = s.A.screens.home = { render() {} };
    s.fill();
    s.press('facts-pair');
    leave(s);
    assert.equal(s.requests[0].canceled, 1, name);
    s.requests[0].reply(s.token());
    assert.equal(s.store.get('velvo_scene_companion'), undefined, name);
  }
  // Of two pairings only the last counts, and none after an unpairing.
  const s = settings(), S = s.A.sceneFacts, fields = { address: '192.168.1.20', name: NAME, ca: '', code: '12345678' };
  const heard = [];
  S.pair(fields, () => heard.push(1));
  S.pair({ ...fields, address: '192.168.1.21' }, () => heard.push(2));
  s.requests[1].reply(s.token());
  s.requests[0].reply(s.token());
  assert.deepEqual([heard, S.companion().address], [[2], '192.168.1.21:8765']);
  S.pair(fields, () => heard.push(3));
  S.unpair();
  s.requests[2].reply(s.token());
  assert.deepEqual([heard, S.companion()], [[2], null]);
});

test('a permission ends with its pairing and with the providers it named, also if they return', () => {
  const s = settings(), S = s.A.sceneFacts, fields = { address: '192.168.1.20', name: NAME, ca: '', code: '12345678' };
  const pair = disclosure => { S.pair(fields, () => {}); s.requests.at(-1).reply(s.token({ disclosure })); return S.companion(); };
  const first = pair(BOTH);
  assert.equal(S.saveConsent(first, { research: true, frame: true, dialogue: true }), true);
  assert.equal(S.consent(S.companion()).frame, true);
  const again = pair(BOTH); // the same Mac, paired anew
  assert.equal(S.consent(again), null);
  assert.equal(S.saveConsent(first, { research: true, frame: true }), false, 'an answer to an older question');
  assert.equal(S.consent(again), null);
});

test('providers that change away and back, or another installation, get nothing on an old permission', () => {
  let now = BOTH;
  const s = setup(web({ mac: paired(BOTH), consent: { frame: true, dialogue: true }, answer: undefined, status: () => state(now) }));
  s.facts();
  assert.ok(s.requests[0].body.frame);
  s.requests[0].fail('changed'); // refused before the body left
  assert.deepEqual([s.state, s.requests.length, !!s.node('facts-retry')], ['changed', 1, true]);
  now = WEB;
  s.wait(800);
  s.select('facts-retry');
  assert.deepEqual([s.state, s.requests.length], ['consent', 1]);
  s.tap(BACK);
  s.facts();
  assert.deepEqual([s.state, s.requests.length], ['consent', 1]);
  s.wait(800);
  s.select('facts-local');
  assert.equal(s.requests.length, 2);
  s.requests[1].reply(reply({ research: 'declined', cards: [] }));
  s.tap(BACK);
  now = BOTH;
  s.facts();
  assert.deepEqual([s.state, s.requests.length], ['consent', 2], 'the first providers again, asked about anew');
  // The Mac was set up anew behind the same name: the token is dropped with it.
  const other = setup(web({ answer: () => reply({ instance: 'ffffffff' }) }));
  other.facts();
  assert.deepEqual([other.state, other.cards, other.A.sceneFacts.companion()], ['unauthorized', [], null]);
  // Paired anew while a request was on its way: its answer is not used.
  const late = setup(web({ answer: undefined }));
  late.facts();
  late.A.store.set('velvo_scene_companion', paired(WEB, { grant: 'g2', token: 'U'.repeat(43) }));
  late.requests[0].reply(reply({ disclosure: BOTH }));
  assert.deepEqual([late.state, late.requests.length, late.A.sceneFacts.companion().grant], ['changed', 1, 'g2']);
});

test('no answer is taken from memory before the Mac has been checked', () => {
  const revised = { ...WEB, id: INSTANCE + '.2:brave' }, cases = {
    'other providers': [() => state(BOTH), 'consent'], 'the same providers after a change away and back': [() => state(revised), 'consent'], 'the web turned off': [() => state(null), 'changed'],
    'another name for the same id': [() => state({ ...WEB, search: 'Other Search' }), 'consent'], 'another binding': [() => state(WEB, { binding: INSTANCE + ':x' }), 'consent'],
    'another installation': [() => state(WEB, { instance: 'ffffffff' }), 'unauthorized'], 'a revoked token': [() => 'unauthorized', 'unauthorized'], 'a certificate that is not trusted': [() => 'certificate', 'certificate'],
    'no Mac': [() => 'offline', 'offline'], 'a busy one': [() => 'busy', 'busy'], 'an answer without a binding': [() => state(WEB, { binding: undefined }), 'failed'], 'a broken disclosure': [() => state(WEB, { disclosure: { id: 'x' } }), 'failed']
  };
  for (const [name, [status, expected]] of Object.entries(cases)) {
    let now = () => state(WEB);
    const s = setup(web({ status: () => now() }));
    s.facts();
    assert.deepEqual([s.state, s.rows.length], ['none', 1]);
    s.tap(BACK);
    now = status;
    s.facts();
    assert.deepEqual([s.state, s.cards, s.rows, s.requests.length, s.checks.length], [expected, [], [], 1, 2], name);
    if (['consent', 'changed', 'unauthorized'].includes(expected)) {
      // Also if everything is as before by the next press.
      s.tap(BACK);
      now = () => state(WEB);
      s.facts();
      // Without a new permission or pairing nothing goes on.
      if (expected === 'unauthorized') assert.deepEqual([s.state, s.checks.length], ['unconfigured', 2]);
      assert.deepEqual([s.rows, s.requests.length], [[], 1], name);
    }
  }
});

test('a refused token ends the pairing with its permission, in both stages, but never a newer pairing', () => {
  const begin = () => { const s = setup(web({ status: null, answer: undefined })); s.facts(); return s; };
  const left = s => [s.state, s.A.sceneFacts.companion(), s.A.prefs.sceneFacts];
  const first = begin();
  first.checks[0].fail('unauthorized');
  assert.deepEqual([...left(first), first.requests.length], ['unauthorized', null, undefined, 0]);
  const second = begin();
  second.checks[0].reply(state(WEB));
  second.requests[0].fail('unauthorized');
  assert.deepEqual(left(second), ['unauthorized', null, undefined]);
  second.tap(BACK);
  second.facts();
  assert.deepEqual([second.state, second.checks.length], ['unconfigured', 1]);
  for (const stage of ['checks', 'requests']) {
    // Unpaired, or paired anew, while the request was on its way.
    for (const next of [null, paired(WEB, { grant: 'g2', token: 'U'.repeat(43) })]) {
      const s = begin();
      if (stage === 'requests') s.checks[0].reply(state(WEB));
      s.A.sceneFacts.unpair();
      if (next) s.A.store.set('velvo_scene_companion', next);
      s[stage][0].fail('unauthorized');
      const now = s.A.sceneFacts.companion();
      assert.deepEqual([s.state, now && now.grant], ['changed', next && 'g2'], stage);
    }
    // Canceled: a late refusal changes nothing, and the next press finds out.
    const s = begin();
    if (stage === 'requests') s.checks[0].reply(state(WEB));
    s.tap(BACK);
    s[stage][0].fail('unauthorized');
    assert.deepEqual([s.panel, s.A.sceneFacts.companion().grant], [null, 'g1']);
  }
});

test('until the Mac has been checked no line is read, no picture drawn and nothing sent, and it can be canceled', () => {
  const begin = () => {
    const reads = [], s = setup(web({ mac: paired(BOTH), consent: { frame: true, dialogue: true }, answer: undefined, status: null })), open = s.A.sceneFacts.open;
    s.A.sceneFacts.open = (host, context, on) => open(host, { ...context, dialogue: () => { reads.push('lines'); return context.dialogue(); }, frame: done => { reads.push('picture'); return context.frame(done); } }, on);
    s.facts();
    assert.deepEqual([s.state, s.key(), s.checks.length, s.requests.length, reads, s.canvas.draws], ['loading', 'facts-close', 1, 0, [], undefined]);
    assert.doesNotMatch(JSON.stringify(s.checks[0].parameters), /Glass|600|7200|9900001/);
    return Object.assign(s, { reads });
  };
  const s = begin();
  s.checks[0].reply(state(BOTH));
  assert.deepEqual([s.reads, s.requests.length], [['lines', 'picture'], 1]);
  const canceled = begin();
  canceled.select('facts-close');
  assert.deepEqual([canceled.panel, canceled.playing, canceled.checks[0].canceled], [null, true, 1]);
  canceled.checks[0].reply(state(BOTH));
  assert.deepEqual([canceled.panel, canceled.requests.length, canceled.reads], [null, 0, []]);
  for (const [name, change] of Object.entries(CHANGES)) {
    const changed = begin();
    change(changed);
    changed.checks[0].reply(state(BOTH));
    assert.deepEqual([changed.state, changed.checks[0].canceled, changed.requests.length, changed.reads], ['stale', 1, 0, []], name);
  }
  const again = begin(); // paired anew meanwhile
  again.A.store.set('velvo_scene_companion', paired(BOTH, { grant: 'g2' }));
  again.checks[0].reply(state(BOTH));
  assert.deepEqual([again.state, again.requests.length, again.reads], ['changed', 0, []]);
});

test('one press takes 22 seconds at most, with both requests', () => {
  const silent = setup(web({ status: null }));
  silent.facts(); // 0.8 s pass in here
  silent.wait(6900);
  assert.equal(silent.state, 'loading');
  silent.wait(500);
  assert.deepEqual([silent.state, silent.checks[0].canceled, silent.requests.length], ['timeout', 1, 0]);
  const slow = setup(web({ status: null, answer: undefined })), began = slow.clock.now;
  slow.facts();
  slow.wait(5000);
  slow.checks[0].reply(state(WEB));
  assert.equal(slow.requests.length, 1);
  while (slow.state === 'loading' && slow.clock.now - began < 40000) slow.wait(100);
  assert.ok(slow.state === 'timeout' && slow.clock.now - began <= 22300, String(slow.clock.now - began));
  assert.equal(slow.requests[0].canceled, 1);
});

test('without the service of the app there is no button and no other way out', () => {
  const s = setup(web({ bridge: false }));
  s.tap(UP);
  assert.equal(s.node('p-facts'), undefined);
  const none = settings();
  delete none.context.window.webOS;
  none.press('tab-facts');
  none.A.translateTree(none.body.querySelector('.panel'));
  assert.match(none.body.textContent, /no service for a secure connection/);
  assert.equal(none.node('facts-pair'), undefined);
  const source = require('node:fs').readFileSync('app/js/scene-facts.js', 'utf8');
  assert.doesNotMatch(source, /XMLHttpRequest|fetch\(|http:\/\/|WebSocket/);
});

// --- Staying with the paused scene ---------------------------------------
const CHANGES = {
  'a seek of the TV': s => { s.video.currentTime = 700; s.video.dispatch('seeking'); s.video.dispatch('seeked'); s.at(700); },
  'a seek back to the same place': s => { s.video.dispatch('seeking'); s.video.dispatch('seeked'); },
  'another media object': s => { s.video.mediaId = 'm2'; s.video.dispatch('timeupdate'); },
  'a clock that runs on': s => { s.at(601.2); },
  'another profile': s => { s.A.profileId = 'p2'; s.A.prefs = { ...s.A.prefs, sceneFacts: undefined }; },
  'another account': s => { s.A.creds = { ...account, user: 'someone' }; }
};
test('once playback or the viewer has changed, nothing is asked, stored, sent, shown or resumed', () => {
  for (const [name, change] of Object.entries(CHANGES)) {
    // While an answer is on its way.
    const s = setup(web({ answer: undefined }));
    s.facts();
    change(s);
    s.requests[0].reply(reply());
    assert.deepEqual([s.state, s.cards, s.requests[0].canceled, s.key()], ['stale', [], 1, 'facts-close'], name);
    assert.equal(s.node('facts-retry'), undefined);
    const calls = s.video.calls.length;
    s.wait(800);
    s.tap(BACK);
    assert.deepEqual([s.panel, s.route(), s.video.calls.length], [null, 'player', calls], name + ': Back closes it and plays nothing');
    // On the question for permission.
    const asked = setup({ mac: paired(BOTH) });
    asked.facts();
    asked.wait(800);
    const allow = asked.node('facts-allow');
    change(asked);
    const before = asked.A.prefs.sceneFacts;
    allow.onok();
    assert.deepEqual([asked.state, asked.requests.length, asked.A.prefs.sceneFacts], ['stale', 0, before], name);
    assert.equal(before, undefined);
    // On a failure that can be tried again, and on the results.
    for (const [first, key] of [[x => x.fail('offline'), 'facts-retry'], [x => x.reply(reply()), 'facts-consent']]) {
      const again = setup(web({ answer: undefined }));
      again.facts();
      first(again.requests[0]);
      again.wait(800);
      const node = again.node(key);
      change(again);
      node.onok();
      assert.deepEqual([again.state, again.requests.length], ['stale', 1], name + ' ' + key);
    }
  }
});

test('small steps of a paused clock are the same scene, and a stale one never counts again', () => {
  const s = setup(web({ answer: undefined }));
  s.facts();
  s.at(600.8);
  assert.equal(s.state, 'loading');
  s.at(602);
  s.at(600.5);
  s.requests[0].reply(reply());
  assert.equal(s.state, 'stale');
  s.wait(800);
  s.tap(PLAY);
  assert.deepEqual([s.panel, s.playing], [null, false]);
  // Playback that the TV starts on a stale panel is left alone.
  const stale = setup(web());
  stale.facts();
  stale.at(602);
  const calls = stale.video.calls.length;
  stale.video.play();
  assert.deepEqual([stale.state, stale.playing, stale.video.calls.slice(calls)], ['stale', true, ['play']]);
});

test('while the panel is open the picture stays paused, also when the TV plays it, and its dismissal restores what was before', () => {
  for (const before of ['playing', 'paused']) {
    for (const leave of [BACK, PAUSE]) {
      const s = setup(web({ answer: undefined }));
      if (before === 'paused') { s.tap(PAUSE); s.wait(200); }
      s.facts();
      const calls = s.video.calls.length;
      s.video.play();
      s.wait(100);
      s.video.play(); // again, also after the answer
      s.requests[0].reply(reply());
      s.video.play();
      assert.deepEqual([s.playing, s.video.calls.slice(calls)], [false, ['play', 'pause', 'play', 'pause', 'play', 'pause']], before);
      assert.deepEqual([s.state, s.rows, s.requests.length], ['none', ['title Movie facts · 1'], 1], before);
      s.wait(800);
      s.tap(leave);
      if (leave === PAUSE) {
        // Pause leaves the panel open and lets nothing play on.
        assert.deepEqual([s.panel === null, s.playing], [false, false], before);
        s.tap(BACK);
        assert.deepEqual([s.panel, s.playing], [null, false], before + ' after Pause');
      } else {
        assert.deepEqual([s.panel, s.playing], [null, before === 'playing'], before);
      }
    }
  }
  // Nothing is paused once the panel is gone.
  const gone = setup(web());
  gone.facts();
  gone.tap(BACK);
  gone.tap(PAUSE);
  gone.video.play();
  assert.deepEqual([gone.panel, gone.playing], [null, true]);
});

test('playback the TV starts at the scene is paused whether its event comes before the answer or after it, and Back, also before either, restores what was before; a scene that moved or changed hands is never paused or played', () => {
  for (const before of ['playing', 'paused']) {
    for (const order of ['answer first', 'event first', 'Back first']) {
      const s = setup(web({ answer: undefined }));
      if (before === 'paused') { s.tap(PAUSE); s.wait(200); }
      s.facts();
      const calls = s.video.calls.length, name = before + ', ' + order;
      // The TV plays on with its clock still, and tells of it later.
      s.video.paused = false;
      if (order === 'Back first') {
        // Still the scene: Back gives back what was before, and what comes late changes nothing.
        s.tap(BACK);
        assert.deepEqual([s.panel, s.playing, s.video.calls.slice(calls)], [null, before === 'playing', before === 'playing' ? ['pause', 'play'] : ['pause']], name);
        s.requests[0].reply(reply());
        s.video.dispatch('play');
        s.wait(300);
        assert.deepEqual([s.panel, s.playing, s.video.calls.length - calls], [null, before === 'playing', before === 'playing' ? 2 : 1], name + ': late');
        continue;
      }
      if (order === 'event first') s.video.dispatch('play');
      s.requests[0].reply(reply());
      assert.deepEqual([s.state, s.playing, s.video.calls.slice(calls)], ['none', false, ['pause']], name);
      if (order === 'answer first') s.video.dispatch('play');
      s.wait(800);
      assert.deepEqual([s.state, s.rows, s.playing, s.video.calls.slice(calls)], ['none', ['title Movie facts · 1'], false, ['pause']], name + ': after the event');
      s.tap(BACK);
      assert.deepEqual([s.panel, s.playing], [null, before === 'playing'], name + ': Back');
    }
  }
  // A seek, another profile or anything else that ends the scene, before or after the TV plays.
  for (const [name, change] of Object.entries(CHANGES)) {
    for (const first of ['play', 'change']) {
      const s = setup(web({ answer: undefined }));
      s.facts();
      const calls = s.video.calls.length;
      if (first === 'change') change(s);
      s.video.paused = false;
      if (first === 'play') change(s);
      s.requests[0].reply(reply());
      s.video.dispatch('play');
      s.wait(800);
      assert.deepEqual([s.state, s.playing, s.video.calls.slice(calls)], ['stale', true, []], name + ', ' + first);
      s.tap(BACK);
      assert.deepEqual([s.panel, s.playing, s.video.calls.slice(calls)], [null, true, []], name + ', ' + first + ': Back');
    }
  }
});

test('a picture is dropped if the profile changes while it is taken', () => {
  let s;
  s = setup({ ...allowed, draw: pixels => { scene(pixels); s.A.profileId = 'p2'; } });
  s.facts();
  assert.deepEqual([s.state, s.requests.length], ['stale', 0]);
});

test('a canceled seek preview returns first, and the scene facts keep its place', () => {
  const s = setup(web());
  s.tap(UP);
  s.F.set(s.node('p-seek'));
  for (let i = 0; i < 3; i++) s.tap(RIGHT);
  s.video.seeking = true;
  s.video.dispatch('seeking');
  s.tap(BACK);
  s.select('p-facts');
  assert.equal(s.panel, null, 'still on the way back');
  s.video.seeking = false;
  s.video.dispatch('seeked');
  if (s.video.paused) s.video.play();
  s.at(600.6); s.at(600.9); s.at(601.2); s.wait(1000);
  s.video.calls.length = 0;
  const seeks = s.seeks.length;
  assert.ok(Math.abs(s.video.currentTime - 600) < 2);
  s.facts();
  assert.deepEqual([s.state, s.rows.length], ['none', 1]);
  assert.ok(Math.abs(s.requests[0].body.scene.time - 600) < 2);
  s.tap(BACK);
  assert.deepEqual([s.panel, s.video.calls.join(), s.seeks.length], [null, 'pause,play', seeks]);
  assert.ok(s.progress.every(([, time]) => time < 602), 'no previewed time was saved');
});

// --- What an answer may claim --------------------------------------------
test('a note is remembered for its very moment, and an empty answer hides no later note', () => {
  const lamp = card({ origin: 'notes', match: 'scene', template: 'note', kind: 'prop', values: { text: 'The lamp.' }, from: 590, to: 601 });
  const s = setup({ mac: paired(), answer: body => reply({ disclosure: null, research: 'off', cards: body.scene.time <= 601 ? [lamp] : [] }) });
  s.facts();
  assert.deepEqual(s.cards, [['The lamp.', 'This scene']]);
  s.tap(BACK);
  s.at(605);
  s.facts();
  assert.deepEqual([s.state, s.requests.length], ['none', 2]);
  const next = setup({ mac: paired(), answer: body => reply({ disclosure: null, research: 'off', cards: body.scene.time >= 602 ? [{ ...lamp, from: 602, to: 640 }] : [] }) });
  next.facts();
  assert.equal(next.state, 'none');
  next.tap(BACK);
  next.at(602);
  next.facts();
  assert.deepEqual(next.cards.length, 1);
});

test('an answer that does not fit what was permitted and sent is refused as a whole', () => {
  const clue = [{ id: 'bridge', from: 'dialogue' }], note = card({ origin: 'notes' });
  const wrong = {
    'web cards although declined': [{ research: false }, { research: 'declined' }], 'a search although declined': [{ research: false }, {}], 'declined although allowed': [{}, { research: 'declined', cards: [] }],
    'consent asked for although given': [{}, { research: 'consent', cards: [] }], 'web cards without a finished search': [{}, { research: 'limit' }], 'clues without a finished search': [{}, { research: 'timeout', cards: [], clues: clue }],
    'web cards for other providers': [{}, { disclosure: BOTH }], 'off with providers': [{}, { research: 'off', cards: [] }], 'done without providers': [{}, { disclosure: null }], 'web cards when off': [{}, { disclosure: null, research: 'off' }],
    'other names for the same providers': [{}, { disclosure: { ...WEB, search: 'Other Search' } }], 'too many cards': [{}, { cards: Array(7).fill(note) }], 'no origin': [{}, { cards: [card({ origin: undefined })], research: 'identity' }]
  };
  for (const [name, [consent, over]] of Object.entries(wrong)) {
    const s = setup(web({ consent, answer: () => reply(over) }));
    s.facts();
    assert.deepEqual([s.state, s.cards], [/providers$|when off/.test(name) && name !== 'off with providers' ? 'changed' : 'failed', []], name);
  }
  const fine = setup(web({ consent: { research: false }, answer: () => reply({ research: 'declined', cards: [note] }) }));
  fine.facts();
  assert.deepEqual(fine.rows, ['title Movie facts · 1']);
});

test('a clue counts only if its word was in the lines or a picture was sent', () => {
  const scenes = [card({ template: 'scene_filmed_at', match: 'related', clue: 'bridge' })], saved = '1\n00:09:59,000 --> 00:10:02,000\nUnder the BRIDGES, then.';
  const shown = options => { const s = setup(web(options)); s.facts(); return [s.state, s.rows.length, /Bridge/.test(s.panel.textContent)]; };
  const from = (origin, disclosure = WEB) => () => reply({ disclosure, clues: [{ id: 'bridge', from: origin }], cards: scenes });
  assert.deepEqual(shown({ saved, consent: { dialogue: true }, answer: from('dialogue') }), ['none', 1, true]);
  assert.deepEqual(shown({ saved, answer: from('dialogue') }), ['none', 0, false], 'no line was sent');
  assert.deepEqual(shown({ saved: saved.replace('BRIDGES', 'abridged'), consent: { dialogue: true }, answer: from('dialogue') }), ['none', 0, false]);
  assert.deepEqual(shown({ saved, consent: { dialogue: true }, answer: from('analysis') }), ['none', 0, false], 'no picture is analyzed');
  const seen = { mac: paired(BOTH), answer: from('analysis', BOTH) };
  assert.deepEqual(shown({ ...seen, consent: { frame: true } }), ['none', 1, true]);
  assert.deepEqual(shown({ ...seen, consent: { frame: true }, draw: () => {} }), ['none', 0, false], 'the picture was not readable');
});

test('the TV and the Mac share the words of the clues and the filter for private text', () => {
  const source = require('node:fs').readFileSync('app/js/scene-facts.js', 'utf8');
  assert.equal(/var PRIVATE = (.*);\n/.exec(source)[1], String(PRIVATE));
  const words = Function('return ' + /var WORDS = (\{[\s\S]*?\});/.exec(source)[1])();
  assert.deepEqual(Object.fromEntries(Object.entries(words).map(([id, list]) => [id, list.split(' ')])), CLUES);
});

// --- What may leave the TV -----------------------------------------------
test('an identity that was rejected is not made up for by another record', () => {
  const series = { kind: 'series', id: 11, seriesId: 5, title: 'Night Quay', imdbId: undefined, year: undefined, season: 1, epNum: 1 };
  const asked = item => { const s = setup(web({ item })); s.facts(); return s.requests.length ? s.requests[0].body.work.year : s.state; };
  assert.equal(asked({ ...series, listing: { year: '2031' } }), 2031, 'a year can stand in for a missing ID');
  assert.equal(asked({ ...series, listing: { year: '2031' }, subtitleHistory: null }), 'identity', 'a history of another account');
  assert.equal(asked({ ...series, listing: { year: '2031' }, subtitleHistory: { imdb: 'tt9900009', year: '1999' } }), 'identity');
  for (const flag of ['subtitleUnverified', 'detailsConflict', 'subtitleDetailsConflict', 'imdbConflict', 'yearConflict']) assert.equal(asked({ ...series, listing: { year: '2031' }, [flag]: true }), 'identity', flag);
  assert.equal(asked(series), 'identity');
  // Another copy plays than the one that was opened.
  const play = copy => {
    const s = setup(web()), open = s.A.sceneFacts.open;
    let state;
    s.A.sceneFacts.open = (host, context, on) => open(host, { ...context, copy: { ...s.full, id: 2, ...copy } }, on);
    s.facts();
    state = s.requests.length ? s.requests[0].body.work.title : s.state;
    return state;
  };
  assert.equal(play({}), 'Glass Harbor');
  assert.equal(play({ subtitleUnverified: true }), 'identity');
  assert.equal(play({ imdbId: 'tt9900002' }), 'identity');
  assert.equal(play({ year: '1974' }), 'identity');
  assert.equal(play({ imdbId: undefined, title: 'Other Harbor' }), 'identity');
});

test('addresses and logins leave neither as a title, an edition, an alternative nor a subtitle line', () => {
  for (const title of ['fixture-user in the City', 'Movie fixture-password', 'user: me', 'panel.example.com', 'tv://x']) {
    const s = setup(web({ item: { title } }));
    s.facts();
    assert.deepEqual([s.state, s.requests.length], ['identity', 0], title);
  }
  const details = setup(web({ item: { listing: { imdbId: 'tt9900001' }, subtitleDetailsImdb: 'tt9900001', subtitleDetailsTitles: ['Glass Harbor', 'panel.example.com', 'fixture-password', 'Harbor of Glass'] } }));
  details.facts();
  assert.deepEqual([...details.requests[0].body.work.altTitles], ['Harbor of Glass']);
  assert.doesNotMatch(JSON.stringify(details.requests.map(one => one.body)), /panel|fixture-/);
  const lines = ['Go to www.example.com now.', 'Password: hunter2', 'It says fixture-user here.', 'Mail me at a@b', 'We reach the bridge.'];
  lines.forEach((line, i) => {
    const s = setup(web({ saved: `1\n00:09:58,000 --> 00:10:02,000\n${line}`, consent: { dialogue: true } }));
    s.facts();
    assert.deepEqual([...s.requests[0].body.dialogue || []], i === 4 ? [line] : [], line);
  });
  const cut = setup(web()), X = cut.A.externalSubtitle, identity = X.identity;
  X.identity = item => ({ ...identity(item), cut: 'Token=abc' });
  cut.facts();
  assert.deepEqual([cut.state, cut.requests.length], ['identity', 0]);
});

// Made-up logins only. login: the credentials, then what must not leave and
// what may.
const LOGINS = [
  [{ type: 'xtream', base: 'http://line.example.test:8080', user: 'sunflower', pass: 'marigold' }, ['A Sunflower Field', 'MARIGOLD', 'My sun-flower', 'xxmarigoldxx', 'line.example.test'], ['Sun and Flower Shop', 'Gold']],
  [{ type: 'xtream', base: 'http://10.1.2.3', user: 'anna', pass: 'kim' }, ['Anna', 'Oh, ANNA!', "Kim's Way", 'Ánna', '%61nna', 'a%256ena'.replace('a%256ena', '%2561nna'), 'YW5uYQ', 'see kim+anna'], ['Hannah', 'Annabel', 'Kimono', 'Skim']],
  [{ type: 'xtream', base: 'http://10.1.2.3', user: 'x', pass: '7' }, ['X', 'The X Way', 'Room 7', 'x-7'], ['Xylophone', 'Taxi', 'Room 77', 'Six']],
  [{ type: 'xtream', base: 'http://10.1.2.3', user: 'p@ss w', pass: '!?!' }, ['p@ss w', 'P SS W here', 'p%40ss%20w', 'Really!?!'], ['Pass the Word', 'Really?!']],
  [{ type: 'xtream', base: 'http://10.1.2.3', user: 'şükrü', pass: 'IŞIK' }, ['Şükrü', 'sukru', 'ışık', 'isik geldi'], ['Işıklar']],
  [{ type: 'm3u', url: 'https://ada:lovelace@host.example.test/get.php?username=rose&password=tulip&type=m3u_plus&output=ts' }, ['Ada', 'Lovelace', 'The Rose', 'Tulip Fever', 'ro%73e'], ['Rosewood', 'Get the Type', 'M3U', 'Movie Live']],
  [{ type: 'm3u', url: 'http://host.example.test/live/oak/elm/playlist.m3u8' }, ['Oak Street', 'elm', 'Old-Oak', 'Live', 'Playlist'], ['Alive', 'Oaken Helmet']],
  [{ type: 'm3u', url: 'http://host.example.test/p?src=' + encodeURIComponent('http://inner.example.test/get.php?username=iris&password=lily') }, ['Iris', 'Lily'], ['Lilypad']],
  [{ type: 'm3u', url: 'http://host.example.test/list?username=live&password=movie' }, ['Live', 'A Movie'], ['Alive', 'Movies']],
  // Words of every such address in the places of the login.
  [{ type: 'm3u', url: 'http://host.example.test/live/movie/vod/playlist.m3u8' }, ['Movie Night', 'VOD', 'The Movie'], ['Movies', 'Index']],
  [{ type: 'm3u', url: 'http://host.example.test/movie/vod/region/playlist.m3u8' }, ['Movie Night', 'VOD', 'Region'], ['Series', 'Regional']],
  [{ type: 'm3u', url: 'http://host.example.test/channel/ts/hls' }, ['Channel', 'TS', 'HLS'], ['Channels', 'Playlist']],
  [{ type: 'm3u', url: 'http://host.example.test/live/m%6Fvie/%76od/1.ts?output=ts' }, ['Movie Night', 'Vod', 'Live'], ['Series']],
  [{ type: 'm3u', url: 'http://host.example.test/movie/vod/playlist.m3u8' }, ['Movie Night', 'VOD'], ['Live Series']],
  [{ type: 'm3u', url: 'http://host.example.test/playlist/tv/series/m3u_plus' }, ['TV Nation', 'Series', 'Playlist'], ['Live Movie']],
  [{ type: 'm3u', url: 'http://host.example.test/p?src=' + encodeURIComponent('http://inner.example.test/live/movie/vod/index.m3u8') }, ['Movie Night', 'VOD', 'Live'], ['Series']],
  [{ type: 'm3u', url: 'http://host.example.test/p?src=' + encodeURIComponent(encodeURIComponent('/live/movie/vod/index.m3u8')) }, ['Movie Night', 'VOD', 'Live'], ['Series']],
  [{ type: 'm3u', url: 'http://host.example.test/p/http%3A%2F%2Finner.example.test%2Fget.php%3Fusername%3Dlive%26password%3Dseries%26type%3Dm3u_plus' }, ['Live', 'Series'], ['Movie Playlist']]
];
const m3u = path => ({ type: 'm3u', url: 'http://host.example.test' + path });
// Two words of a login in every shape a path can give them.
for (const path of ['/vod/movie%2Em3u8', '/vod/movie.m3u8', '/vod/movie%252Em3u8', '/playlist;username=movie;password=vod/list.m3u8', '/playlist%3Busername%3Dmovie%3Bpassword%3Dvod/list.m3u8', '/x;movie;vod', '/a=movie,b=vod/x.ts',
  '/movie%2Fvod%2Fx.ts', '/movie%5Cvod', '/movie:vod@x/1.ts', '/movie|vod/x', '/movie-vod.ts', '/m%6Fvie%2e%76od', '/x?a=1&movie=vod', '/x?u=movie%26p%3Dvod', '/x#movie;vod', '/movie+vod/x.ts', '/x?type=m3u;user=movie%3Bpass=vod', '/x?url=movie.vod%2Ex'])
  LOGINS.push([m3u(path), ['Movie Night', 'VOD'], ['Glass Harbor', 'Movies', 'Get the Type']]);
test('a login in front of the host is guarded whole, with every sign it holds, plain or encoded', () => {
  const at = login => ({ type: 'm3u', url: `http://${login}@host.example.test/list.m3u8` }), pct = text => [...text].map(sign => '%' + sign.charCodeAt(0).toString(16)).join('');
  const line = text => `1\n00:09:58,000 --> 00:10:02,000\n${text}`;
  const lets = (creds, over) => { const s = setup(web({ creds, consent: { dialogue: true }, ...over })); s.facts(); return s.requests.length ? s.requests[0].body : null; };
  for (const pass of ['oak;elm', 'oak&elm', 'oak;elm&fir', 'oak:elm:fir', 'oak@elm', 'oak=elm', 'oak!;', ';&', '&', '!;', "o'k;&,$"]) {
    const forms = [pass, encodeURIComponent(pass), pct(pass), pct(pct(pass)), pass.replace(/[;&]/, pct)];
    // Under another login the same words go out, so it is this one that stops them.
    if (!/[@=]/.test(pass)) assert.deepEqual([lets(at('zoe:yew'), { item: { title: 'Say ' + pass + ' now' } }).work.title, lets(at('zoe:yew'), { saved: line('Say ' + pass + ' now') }).dialogue.length], ['Say ' + pass + ' now', 1], pass);
    for (const form of forms) {
      const creds = at('ada:' + form);
      for (const said of [pass, encodeURIComponent(pass), pct(pass)]) {
        assert.equal(lets(creds, { item: { title: 'Say ' + said + ' now' } }), null, `title: ${form} ${said}`);
        assert.equal(lets(creds, { saved: line('Say ' + said + ' now') }).dialogue, undefined, `line: ${form} ${said}`);
      }
      assert.equal(lets(creds, { item: { title: 'Ada' } }), null, form);
      for (const title of ['Glass Harbor', 'Oakwood', 'The Test Host']) assert.equal(lets(creds, { item: { title } }).work.title, title, form);
      assert.equal(lets(creds, { saved: line('We reach the bridge.') }).dialogue.length, 1, form);
    }
  }
  // The name can hold signs as well, and there may be no password.
  for (const login of ['oak;elm:x9', 'oak&elm', 'oak%3Belm:x9']) assert.equal(lets(at(login), { item: { title: 'Oak Elm' } }), null, login);
  assert.equal(lets({ type: 'm3u', url: 'http:\\\\ada:oak;elm@host.example.test\\list' }, { item: { title: 'Oak;Elm' } }), null);
  // Not a host and a port, so it is not clear where the login ends.
  assert.equal(lets({ type: 'm3u', url: 'http://ada:oak/elm@host.example.test/list' }), null);
});

test('an address that cannot be read for certain lets nothing out', () => {
  for (const path of ['/movie%2', '/movie%ZZ/vod', '/%FFmovie', '/movie%25252525252Em3u8', '/' + 'x/'.repeat(2100)]) {
    const s = setup(web({ creds: m3u(path), consent: { dialogue: true } }));
    s.facts();
    assert.deepEqual([s.state, s.requests.length], ['identity', 0], path.slice(0, 40));
    assert.doesNotMatch(JSON.stringify(s.checks[0] || null), /movie|vod/i);
  }
});

test('no part of the login leaves in a title, an alternative, an edition or a line, short, plain or encoded', () => {
  for (const [creds, secret, fine] of LOGINS) {
    const sent = options => {
      const s = setup(web({ creds, consent: { dialogue: true }, ...options }));
      return Object.assign(s, { ask() { s.facts(); if (!s.requests.length) assert.equal(s.state, 'identity'); return s.requests.length ? s.requests[0].body : null; } });
    };
    for (const word of secret) {
      assert.equal(sent({ item: { title: word } }).ask(), null, 'title: ' + word);
      assert.equal(sent({ item: { listing: { imdbId: 'tt9900001' }, subtitleDetailsImdb: 'tt9900001', subtitleDetailsTitles: ['Glass Harbor', word] } }).ask().work.altTitles.length, 0, 'alternative: ' + word);
      assert.equal(sent({ saved: `1\n00:09:58,000 --> 00:10:02,000\nWe say ${word} here.` }).ask().dialogue, undefined, 'line: ' + word);
      const cut = sent({}), X = cut.A.externalSubtitle, identity = X.identity;
      X.identity = item => ({ ...identity(item), cut: word });
      assert.equal(cut.ask(), null, 'edition: ' + word);
    }
    for (const word of fine) {
      assert.equal((sent({ item: { title: word } }).ask() || { work: {} }).work.title, word, JSON.stringify(creds));
      assert.equal(sent({ saved: `1\n00:09:58,000 --> 00:10:02,000\nWe say ${word} here.` }).ask().dialogue.length, 1, word);
    }
  }
  // One that runs over two lines.
  const s = setup(web({ creds: LOGINS[3][0], consent: { dialogue: true }, saved: '1\n00:09:58,000 --> 00:10:02,000\nHello p@ss\n\n2\n00:09:59,000 --> 00:10:02,000\nw then.' }));
  s.facts();
  assert.equal(s.requests[0].body.dialogue, undefined);
});

test('nothing kept in memory holds a subtitle line', () => {
  const s = setup(web({ saved: '1\n00:09:58,000 --> 00:10:02,000\nA very quiet sentence.', consent: { dialogue: true } }));
  const seen = [];
  s.facts();
  assert.equal(s.requests[0].body.dialogue.length, 1);
  s.tap(BACK);
  const list = require('node:vm').runInContext('Array.prototype', s.context), original = list.filter;
  list.filter = function (fn) { if (this[0] && this[0].key && this[0].answer) seen.push(JSON.stringify(this)); return original.call(this, fn); };
  s.facts();
  list.filter = original;
  assert.ok(seen.length);
  assert.equal(s.requests.length, 1);
  seen.forEach(entries => assert.doesNotMatch(entries, /quiet/));
});

test('the page focus follows the remote and the pointer, and returns to the button', () => {
  const s = setup(web({ consent: undefined, mac: paired(WEB), answer: undefined })), active = () => s.document.activeElement.getAttribute && s.document.activeElement.getAttribute('data-key');
  s.facts();
  assert.deepEqual([s.panel.getAttribute('role'), s.panel.getAttribute('aria-modal'), s.state, active()], ['dialog', 'true', 'consent', 'facts-dialogue']);
  s.tap(DOWN);
  assert.equal(active(), s.key());
  s.select('facts-allow');
  assert.deepEqual([s.state, active()], ['loading', 'facts-close']);
  s.requests[0].reply(reply());
  assert.deepEqual([s.state, active()], ['none', 'facts-title']);
  assert.equal(s.node('facts-title').getAttribute('aria-label'), 'Movie facts, 1. About the whole movie, not this moment.');
  s.wait(800);
  s.tap(OK);
  assert.deepEqual([s.state, active(), ...s.heading], ['title', 'facts-card-0', 'Movie facts', 'Movie facts', '1 · About the whole movie, not this moment.']);
  assert.match(s.node('facts-card-0').getAttribute('aria-label'), /Location, The title in general\. Filming location\. Aveiro, Portugal\. Source:/);
  s.pointer.hover(s.node('facts-close'));
  assert.equal(active(), 'facts-close');
  s.tap(BACK);
  assert.deepEqual([active(), ...s.heading.slice(0, 2)], ['facts-title', 'Scene facts', 'Scene facts']);
  s.tap(BACK);
  assert.deepEqual([s.key(), active()], ['p-facts', 'p-facts']);
  s.F.set(s.node('p-sub'));
  assert.equal(s.document.activeElement, s.body);
});
