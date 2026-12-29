'use strict';
// Scene facts with a picture from the relay's kept video. The app's own core,
// player, panel and settings run on a small DOM. The first part puts a
// stand-in where relay-frame.js is, to stop at every boundary. The second
// runs relay-frame.js, vod-relay.js and the real service over loopback with
// synthetic media (relay-frame-fixture.cjs). Nothing leaves this machine.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { test } = require('node:test');
const { Node, loadApp } = require('./fake-dom.cjs');
const { JPEG } = require('./scene-facts-fixture.cjs');
const { movie, numberOf, FPS } = require('./relay-frame-fixture.cjs');
const { mkv } = require('./mkv-video-fixture.cjs');
const { hevc } = require('./hevc-fixture.cjs');
const { loadService } = require('./luna-fixture.cjs');
const { parseRequest } = require('../companion/scene-facts/contract.js');
const { NAME, ADDRESS, CA, LEAF, loopback } = require('./scene-facts-tls.cjs');

const UP = 38, OK = 13, BACK = 461, STOP = 413;
const SCRIPTS = ['i18n', 'subtitle-overlay', 'external-subtitles', 'mkv-subtitles', 'scrub', 'subtitle-sync', 'subtitle-timing', 'subtitle-picker', 'vod-relay', 'scene-facts', 'player', 'discovery'];
const INSTANCE = '0a1b2c3d', BOTH = { id: INSTANCE + ':brave:anthropic', search: 'Brave Search', analysis: 'Anthropic' }, WEB = { id: INSTANCE + ':brave', search: 'Brave Search', analysis: null };
const bound = disclosure => disclosure ? disclosure.id : INSTANCE + ':off';
const state = (disclosure = BOTH) => ({ v: 1, instance: INSTANCE, binding: bound(disclosure), disclosure });
const paired = (disclosure = BOTH) => ({ address: '192.168.1.20:8765', name: NAME, ca: '', instance: INSTANCE, token: 'T'.repeat(43), binding: bound(disclosure), disclosure, grant: 'g1' });
const answer = (disclosure = BOTH) => ({ ...state(disclosure), cards: [], clues: [], research: 'done' });
const RELAY = 'http://127.0.0.1:9/' + 'a'.repeat(48), FRAME_WAIT = 3000;
// Object.assign would read the getters once and keep their first value.
const extend = (o, more) => Object.defineProperties(o, Object.getOwnPropertyDescriptors(more));
const turkish = /[çğıöşüÇĞİÖŞÜ]/;

for (const name of ['load', 'removeAttribute']) if (!Node.prototype[name]) Node.prototype[name] = function () {};
Node.prototype.play = function () { if (this.paused) { this.paused = false; this.dispatch('play'); this.dispatch('playing'); } };
Node.prototype.pause = function () { if (!this.paused) { this.paused = true; this.dispatch('pause'); } };

// The player on a small DOM. sceneFacts requests are answered by status() and
// by facts(body), or wait for reply() where that gives nothing. bus gets all
// other calls. relay(A) replaces A.openVodRelay.
function app({ item = {}, saved = null, mac = paired(), consent = { frame: true, keep: true }, timers = {}, clock = null, status = () => state(mac && mac.disclosure), facts = () => answer(mac && mac.disclosure),
  window = {}, bus = () => ({ cancel() {} }), scripts = SCRIPTS, url = 'http://127.0.0.1:9/movie', before = () => {} } = {}) {
  const sent = [], checks = [], canvas = { draws: 0 }, seeks = [], order = [];
  class XHR { open() {} setRequestHeader() {} getResponseHeader() { return null; } overrideMimeType() {} send() {} abort() {} }
  const s = loadApp({ scripts, clock, globals: { XMLHttpRequest: XHR, Uint8Array, ...timers } }), { A, R, F, body } = s, W = s.context.window;
  Object.assign(W, { btoa, atob, performance: { now: () => clock ? clock.now : performance.now() }, ...window });
  W.webOS = { service: { request(uri, options) {
    if (options.method !== 'sceneFacts') return bus(options, W);
    const check = options.parameters.action === 'status', one = { body: options.parameters.body, text: JSON.stringify(options.parameters), canceled: 0,
      reply: json => options.onSuccess({ returnValue: true, reply: json }), fail: reason => options.onFailure({ returnValue: false, reason }) };
    (check ? checks : sent).push(one);
    order.push(check ? 'status' : 'facts');
    const now = check ? status() : facts(one.body);
    if (typeof now === 'string') one.fail(now); else if (now) one.reply(now);
    return { cancel() { one.canceled++; } };
  } } };
  const create = s.document.createElement;
  s.document.createElement = tag => tag === 'canvas' ? (window.canvas ? window.canvas() : { getContext() { canvas.draws++; throw new Error('SecurityError'); } }) : create(tag);
  A.creds = { type: 'xtream', base: 'fixture-provider', user: 'fixture-user', pass: 'fixture-password' };
  A.store.set('iptv_creds', A.creds);
  A.prefs.sub = 'en';
  A.prefs.uiLang = 'en';
  A.applyLang();
  if (mac) A.store.set('velvo_scene_companion', mac);
  if (consent) A.prefs.sceneFacts = { grant: 'g1', id: mac.disclosure.id, research: true, frame: false, dialogue: false, ...consent };
  A.luna = (uri, params, cb) => { if (cb) cb(null); };
  A.streamUrl = () => url;
  A.probe = (address, ext, cb, prepare) => { if (!prepare || !prepare(ext, () => {})) cb({ status: 'tamam', audio: [], subs: [], container: ext }); return () => {}; };
  const full = { kind: 'movie', id: 1, title: 'Glass Harbor', year: '2031', imdbId: 'tt9900001', ext: 'mp4', ...item };
  if (saved) { A.progress.put((full.kind === 'movie' ? 'm' : 'e') + full.id, { t: saved, dur: 7200 }); full.resume = true; }
  const o = { ...s, W, sent, checks, canvas, seeks, order, full,
    get video() { return body.querySelector('#video'); },
    get panel() { return body.querySelector('.facts-panel'); },
    get state() { return o.panel && o.panel.getAttribute('data-state'); },
    node: name => body.descendants().find(node => node.getAttribute('data-key') === name),
    tap(code) { s.handlers.keydown({ keyCode: code, preventDefault() {} }); s.handlers.keyup({ keyCode: code, preventDefault() {} }); },
    press(name) { F.set(o.node(name)); o.tap(OK); }
  };
  before(o);
  A.screens.before = { render(el) { el.appendChild(A.fc(A.h('div'), 'before-1', () => {})); } };
  R.go('before');
  return o;
}

// The player with stand-ins for the relay and for relay-frame.js. arms holds
// every session with the questions it was asked.
function play({ kind = 'mp4', front = true, able = true, hold = false, refuse = false, local = RELAY, queue, ...options } = {}) {
  const clock = { now: 1e12 }, opens = [], arms = [];
  let position = 0;
  const o = app({ clock, ...options, before(o) {
    const { A } = o;
    if (able !== null) A.relayFrame = { supported: () => able, arm(source, isCurrent, onEnd, before, quiet, remote) {
      if (!isCurrent()) return null;
      const one = { source, isCurrent, remote, quiet: quiet === true, end: onEnd, stopped: 0, src: o.video.src, asks: [], at: position,
        session: { stop() { one.stopped++; }, capture(seconds, still, done) {
          const ask = { seconds, still, done, canceled: 0, status: o.checks.length, sent: o.sent.length };
          one.asks.push(ask);
          o.order.push('picture');
          return () => { ask.canceled++; };
        } } };
      arms.push(one);
      return refuse ? null : one.session;
    } };
    A.openVodRelay = (url, container, ready, fast, resumeAt, invalid, keep) => {
      const one = { container, keep, closed: 0, ready: () => ready(local, false, kind, front) };
      opens.push(one);
      if (!hold) one.ready();
      return () => { one.closed++; };
    };
    if (options.before) options.before(o);
  } });
  o.R.go('player', { item: o.full, queue });
  const video = o.video;
  Object.defineProperty(video, 'currentTime', { configurable: true, get: () => position, set(value) { o.seeks.push(value); position = value; video.dispatch('seeking'); video.dispatch('seeked'); } });
  Object.assign(video, { duration: 7200, readyState: 4, paused: false, mediaId: 'm1', audioTracks: [{ enabled: true }, { enabled: false }] });
  extend(o, { clock, opens, arms,
    get arm() { return arms.at(-1); },
    get ask() { return arms.flatMap(one => one.asks).at(-1); },
    get live() { return arms.filter(one => !one.stopped).length; },
    at(value) { position = value; video.dispatch('timeupdate'); },
    quietly(value) { position = value; },
    start() { video.dispatch('loadedmetadata'); video.dispatch('playing'); o.wait(200); o.at(position + 600); o.at(position + 0.5); o.wait(100); return o; },
    facts() { if (o.body.querySelector('.posd.bottom').classList.contains('off')) o.tap(UP); o.press('p-facts'); return o; },
    // A picture as relay-frame.js gives it. Tells whether its bytes are gone.
    picture() { const jpeg = Uint8Array.from(Buffer.from(JPEG.split(',')[1], 'base64')), one = { jpeg, width: 320, height: 180, ptsSeconds: position, disposed: 0, dispose() { one.disposed++; jpeg.fill(0); one.jpeg = null; } }; one.wiped = () => one.disposed > 0 && jpeg.every(byte => !byte); return one; }
  });
  return hold ? o : o.start();
}

// ---- permission

test('keeping video is off until it is allowed on its own, and the picture then works as before', () => {
  for (const consent of [{ frame: true }, { frame: true, keep: false }, { frame: true, keep: 'yes' }]) {
    const s = play({ consent });
    assert.deepEqual([s.opens[0].keep, s.arms.length], [false, 0]);
    s.facts();
    assert.equal(s.canvas.draws, 1, 'the one try with the canvas');
    assert.equal(s.sent.length, 1);
  }
});

test('it takes the pairing, the search, the analysis, the picture and a TV that can decode', () => {
  const cases = { none: { consent: null }, research: { consent: { research: false, frame: true, keep: true } }, picture: { consent: { frame: false, keep: true } },
    unpaired: { mac: null, consent: null }, analysis: { mac: paired(WEB) }, other: { consent: { grant: 'g0', frame: true, keep: true } }, providers: { consent: { id: 'another', frame: true, keep: true } }, decoder: { able: false }, script: { able: null } };
  for (const [name, options] of Object.entries(cases)) {
    const s = play(options);
    assert.deepEqual([s.opens[0].keep, s.arms.length, s.A.sceneFacts.keeps()], [false, 0, null], name);
  }
  const s = play();
  assert.deepEqual([s.opens[0].keep, s.arms.length, typeof s.A.sceneFacts.keeps()], [true, 1, 'string']);
});

test('nothing is kept for what no picture can come from: live TV, another container, direct playback, an uncertain title', () => {
  const live = play({ item: { kind: 'live', ext: undefined } });
  assert.deepEqual([live.opens.length, live.arms.length], [0, 0]);
  const avi = play({ item: { ext: 'avi' }, kind: undefined, local: null });
  assert.deepEqual([avi.opens[0].keep, avi.arms.length], [false, 0]);
  const unnamed = play({ item: { year: '', imdbId: '' } });
  assert.deepEqual([unnamed.opens[0].keep, unnamed.arms.length], [false, 0]);
  for (const options of [{ kind: 'avi' }, { front: false, kind: 'avi' }, { local: null }, { kind: 'mkv', local: null }, { item: { ext: 'mkv' }, kind: 'mkv', consent: { frame: true } }]) assert.equal(play(options).live, 0, JSON.stringify(options));
  // Whether the relay has the index of an MP4 at hand is for the service to
  // work out. The permission is needed just the same.
  assert.deepEqual([play({ front: false }).live, play({ front: undefined }).live, play({ front: false, consent: { frame: true } }).live], [1, 1, 0]);
  // Where there is none, the picture is tried as without the permission.
  const s = play({ local: null });
  s.facts();
  assert.deepEqual([s.canvas.draws, s.sent.length], [1, 1]);
});

test('an MKV is kept like an MP4, whichever of the two the listing says it is', () => {
  // The relay says of an MKV that it has no index in front, and that is no reason.
  for (const [ext, kind, front] of [['mkv', 'mkv', false], ['mp4', 'mkv', false], ['mkv', 'mp4', true], ['mkv', 'mp4', false]]) {
    const s = play({ item: { ext }, kind, front });
    assert.deepEqual([s.opens[0].container, s.opens[0].keep, s.arms.length, s.live, s.arm.src], [ext, true, 1, 1, undefined]);
    s.facts();
    s.ask.done(s.picture());
    assert.equal(s.sent[0].body.frame, JPEG);
  }
  const s = play({ item: { ext: 'mkv' }, kind: 'mkv', front: false });
  s.video.currentTime = 90;
  assert.deepEqual([s.arms.length, s.arms[0].stopped > 0, s.live], [2, true, 1], 'a seek starts over');
  s.arm.end(null);
  assert.deepEqual([s.arms.length, s.live], [2, 0], 'the service cannot go on: over for this relay');
  s.facts();
  assert.equal(s.canvas.draws, 1, 'and the one try with the canvas as without it');
  // Withdrawn while the relay opens.
  const late = play({ item: { ext: 'mkv' }, kind: 'mkv', front: false, hold: true });
  late.A.sceneFacts.saveConsent(late.A.sceneFacts.companion(), { research: true, frame: true, keep: false });
  late.opens[0].ready();
  assert.deepEqual([late.opens[0].keep, late.arms.length, late.live, late.video.src], [true, 1, 0, RELAY]);
});

test('armed before the player can read, never waiting, and only for the address it plays', () => {
  const s = play({ hold: true });
  assert.equal(s.arms.length, 0);
  s.opens[0].ready();
  assert.deepEqual([s.arms.length, s.arm.source, s.arm.src, s.video.src], [1, RELAY, undefined, RELAY]);
  assert.equal(play({ refuse: true }).video.src, RELAY, 'a refusal changes nothing for playback');
  const broken = play({ before(o) { o.A.relayFrame.arm = () => { throw new Error('broken'); }; } });
  assert.equal(broken.video.src, RELAY);
});

test('permission withdrawn while the relay opens: what was kept from the opening on is let go', () => {
  const s = play({ hold: true });
  s.A.sceneFacts.saveConsent(s.A.sceneFacts.companion(), { research: true, frame: true, keep: false });
  s.opens[0].ready();
  assert.deepEqual([s.opens[0].keep, s.arms.length, s.live, s.video.src], [true, 1, 0, RELAY]);
  assert.equal(s.arms[0].quiet, true, 'and leaves no record');
  // Not permitted at the opening and allowed since: from here on.
  const later = play({ hold: true, consent: { frame: true } });
  later.A.sceneFacts.saveConsent(later.A.sceneFacts.companion(), { research: true, frame: true, keep: true });
  later.opens[0].ready();
  assert.deepEqual([later.opens[0].keep, later.live], [false, 1]);
  assert.equal(later.arms[0].quiet, false);
});

test('the permission is stored with the picture only, is never sent, and ends with whatever it depends on', () => {
  const s = play(), S = s.A.sceneFacts, mac = S.companion(), keep = () => S.consent(S.companion()) && S.consent(S.companion()).keep;
  s.facts();
  s.ask.done(s.picture());
  assert.deepEqual(Object.keys(s.sent[0].body.consent).sort(), ['dialogue', 'disclosure', 'frame', 'research']);
  assert.doesNotMatch(s.sent[0].text, /keep/);
  assert.ok(parseRequest(JSON.parse(JSON.stringify(s.sent[0].body))));
  for (const choice of [{ research: true, frame: false, keep: true }, { research: false, frame: true, keep: true }]) {
    S.saveConsent(mac, choice);
    assert.equal(s.A.prefs.sceneFacts.keep, false);
    S.saveConsent(mac, { research: true, frame: true });
    assert.equal(keep(), false, 'it has to be allowed again');
  }
  S.saveConsent(mac, { research: true, frame: true, keep: true });
  assert.equal(keep(), true);
  S.unpair();
  assert.equal(S.keeps(), null);
});

// ---- the end of a session

test('whatever ends what is played ends the session at once and for good', () => {
  const ends = {
    stop: s => s.tap(STOP), leave: s => s.R.back(),
    'a lost connection': s => { s.video.error = { code: 2 }; s.video.dispatch('error'); },
    'a damaged file': s => { s.video.error = { code: 4 }; s.video.dispatch('error'); },
    'another profile': s => { s.A.profileId = 'p2'; s.at(700); }, 'another account': s => { s.A.creds = { ...s.A.creds }; s.at(700); },
    'another account while paused': s => { s.video.pause(); s.A.creds = { ...s.A.creds }; s.wait(10000); },
    'the picture': s => s.A.sceneFacts.saveConsent(s.A.sceneFacts.companion(), { research: true, frame: false, keep: true }),
    'the permission': s => s.A.sceneFacts.saveConsent(s.A.sceneFacts.companion(), { research: true, frame: true, keep: false }),
    'the pairing': s => s.A.sceneFacts.unpair()
  };
  for (const [name, end] of Object.entries(ends)) {
    const s = play(), { creds, profileId } = s.A, first = s.arm, { video } = s;
    assert.equal(first.isCurrent(), true, name);
    end(s);
    assert.deepEqual([s.live, first.stopped > 0], [0, true], name);
    s.A.creds = creds; s.A.profileId = profileId; video.error = null;
    s.A.sceneFacts.saveConsent(s.A.sceneFacts.companion() || { disclosure: null }, { research: true, frame: true, keep: true });
    assert.equal(first.isCurrent(), false, name + ' and back');
  }
});

test('the guard itself notices a change that announced nothing', () => {
  for (const change of [s => { s.A.profileId = 'p2'; }, s => { s.A.creds = {}; }, s => { s.A.prefs.sceneFacts.keep = false; }, s => { s.A.prefs = {}; }, s => { s.video.mediaId = 'm2'; }, s => { s.video.error = { code: 3 }; },
    s => { s.video.audioTracks[0].enabled = false; s.video.audioTracks[1].enabled = true; }]) {
    const s = play();
    change(s);
    assert.equal(s.arm.isCurrent(), false, String(change));
  }
});

test('a seek starts over with nothing, the one to the saved place before it is made', () => {
  const s = play(), first = s.arm;
  s.video.currentTime = 900;
  assert.deepEqual([s.arms.length, first.stopped > 0, first.isCurrent(), s.live, s.arm.isCurrent()], [2, true, false, 1, true]);
  s.video.currentTime = 900;
  assert.deepEqual([s.arms.length, s.live], [3, 1], 'also one to the same place');
  const resumed = play({ saved: 1800 });
  assert.equal(resumed.seeks[0], 1800);
  assert.deepEqual([resumed.arms.length, resumed.arms[1].at, resumed.live], [2, 0, 1], 'once more, before the seek, and not again for it');
  resumed.video.currentTime = 1900;
  assert.equal(resumed.arms.length, 3);
});

test('another sound track or medium starts over', () => {
  const s = play();
  s.video.audioTracks[0].enabled = false; s.video.audioTracks[1].enabled = true;
  s.at(700);
  assert.deepEqual([s.arms.length, s.live], [2, 1]);
  s.video.mediaId = 'm2';
  assert.equal(s.arm.isCurrent(), false, 'also if a guard was asked first');
  s.at(701);
  assert.deepEqual([s.arms.length, s.live, s.arm.isCurrent()], [3, 1, true]);
});

test('the next episode and a reconnect have sessions of their own or none', () => {
  const s = play();
  s.video.error = { code: 2 };
  s.video.dispatch('error');
  s.video.error = null;
  s.wait(10);
  assert.notEqual(s.video.src, RELAY, 'direct playback');
  s.video.dispatch('loadedmetadata');
  s.video.currentTime = 650;
  s.at(651);
  assert.deepEqual([s.arms.length, s.live], [1, 0]);
  const queue = [1, 2].map(id => ({ id, num: id, season: 1, title: 'E' + id, ext: 'mp4' }));
  const series = play({ item: { kind: 'series', season: 1, epNum: 1, subtitleDetailsImdb: 'tt9900001' }, queue }), first = series.arm;
  series.press('p-next');
  assert.deepEqual([series.opens.length, first.stopped > 0, first.isCurrent(), series.live], [2, true, false, 1]);
});

test('a session is handed over only while the same permission goes on for the same playback', () => {
  const given = [], before = o => { const { arm } = o.A.relayFrame; o.A.relayFrame.arm = (source, current, end, last) => { given.push(last || null); return arm(source, current, end); }; };
  const s = play({ before }), first = s.arm;
  s.video.currentTime = 900;
  assert.deepEqual([given.length, given[0], given[1] === first.session, first.stopped], [2, null, true, 1]);
  const { arm } = s;
  arm.end('reset');
  assert.deepEqual([given.length, given[2] === arm.session, s.live], [3, true, 1], 'also after a break');
  // Another permission, even one that allows as much, starts from nothing.
  s.A.prefs.sceneFacts.grant = 'g2';
  const mac = s.A.sceneFacts.companion(); mac.grant = 'g2'; s.A.store.set('velvo_scene_companion', mac);
  s.video.currentTime = 950;
  assert.deepEqual([given.length, given[3], s.live], [4, null, 1]);
  // Withdrawn and given again: stopped in between, with nothing handed over.
  const other = play({ before }), S = other.A.sceneFacts, count = given.length;
  S.saveConsent(S.companion(), { research: true, frame: true, keep: false });
  assert.equal(other.live, 0);
  S.saveConsent(S.companion(), { research: true, frame: true, keep: true });
  assert.deepEqual([other.live, given.length, given[count]], [1, count + 1, null]);
});

test('after the origin broke off it goes on with a new session, after a refusal never', () => {
  const s = play(), first = s.arm;
  first.end('reset');
  assert.deepEqual([s.arms.length, s.live, first.isCurrent()], [2, 1, false]);
  first.end('reset');
  assert.equal(s.arms.length, 2, 'an old one says nothing any more');
  for (let i = 0; i < 100; i++) s.arm.end('reset');
  assert.ok(s.arms.length < 40, 'not without an end');
  for (const reason of ['no-validator', 'resource', 'load', 'busy', null]) {
    const one = play();
    one.arm.end(reason);
    one.video.currentTime = 900;
    one.at(901);
    assert.deepEqual([one.arms.length, one.live], [1, 0], String(reason));
    one.facts();
    assert.equal(one.sent.length, 1);
  }
});

// ---- the question

test('one picture, of the exact paused clock, after the Mac was checked, and its bytes are wiped at once', () => {
  const s = play({ facts: () => null });
  s.at(734.567);
  s.facts();
  const { ask } = s, picture = s.picture();
  assert.deepEqual([ask.seconds, ask.status, ask.sent, s.sent.length, s.state, s.video.paused], [734.567, 1, 0, 0, 'loading', true]);
  assert.equal(ask.still(), true);
  ask.done(picture);
  assert.ok(picture.wiped());
  assert.deepEqual([s.order.join(), s.sent.length, s.sent[0].body.frame, s.canvas.draws], ['status,picture,facts', 1, JPEG, 0]);
  s.sent[0].reply(answer());
  assert.equal(s.state, 'none');
  assert.doesNotMatch(s.panel.textContent, /couldn't be read/);
  s.press('facts-close'); s.wait(800); s.press('facts-close');
  assert.deepEqual([s.panel, s.video.paused, s.live, s.arms.length, s.seeks.length], [null, false, 1, 1, 0], 'playback goes on as it was');
});

test('no picture is asked for before the Mac fits, without the permission for it, or for a remembered answer', () => {
  for (const status of [() => null, () => 'offline', () => 'unauthorized', () => state(WEB), () => ({ ...state(), instance: 'ffffffff' })]) {
    const s = play({ status });
    s.facts();
    assert.deepEqual([s.ask, s.sent.length], [undefined, 0]);
  }
  const s = play();
  s.facts();
  s.ask.done(s.picture());
  s.wait(800); s.press('facts-close');
  s.quietly(600.5);
  s.video.pause();
  s.facts();
  assert.deepEqual([s.arm.asks.length, s.sent.length, s.state], [1, 1, 'none']);
});

test('without a picture the search goes on at once, with the context that is permitted', () => {
  const s = play();
  s.facts();
  s.ask.done(null);
  assert.deepEqual([s.sent.length, 'frame' in s.sent[0].body, s.sent[0].body.consent.frame, s.canvas.draws, s.state], [1, false, true, 0, 'none']);
  assert.match(s.panel.textContent, /picture couldn't be read/);
  // What cannot be a picture is none, and is wiped too.
  for (const change of [one => { one.jpeg[0] = 0; }, one => { one.jpeg = new Uint8Array(80000).fill(255); }, one => { one.jpeg = null; }]) {
    const other = play(), bad = other.picture();
    change(bad);
    other.facts();
    other.ask.done(bad);
    assert.deepEqual([other.sent.length, 'frame' in other.sent[0].body, bad.disposed], [1, false, 1]);
  }
  const broken = play();
  broken.arm.session.capture = () => { throw new Error('broken'); };
  broken.facts(); broken.wait(1);
  assert.deepEqual([broken.sent.length, 'frame' in broken.sent[0].body], [1, false]);
});

test('silence costs three seconds at most, and what comes later is wiped, not sent', () => {
  const s = play({ facts: () => null });
  s.facts();
  const { ask } = s;
  s.wait(FRAME_WAIT - 1);
  assert.equal(s.sent.length, 0);
  s.wait(1);
  assert.deepEqual([s.sent.length, 'frame' in s.sent[0].body, ask.canceled > 0], [1, false, true]);
  const late = s.picture();
  ask.done(late);
  assert.ok(late.wiped());
  assert.equal(s.sent.length, 1);
  s.sent[0].reply(answer());
  ask.done(s.picture());
  s.wait(30000);
  assert.deepEqual([s.sent.length, s.state], [1, 'none']);
});

test('closing the panel or leaving while the picture is made cancels it, and nothing is sent', () => {
  for (const [name, end] of Object.entries({ back: s => s.tap(BACK), button: s => { s.wait(800); s.press('facts-close'); }, stop: s => s.tap(STOP), leave: s => { s.R.back(); s.R.back(); } })) {
    const s = play();
    s.facts();
    const { ask } = s, late = s.picture();
    end(s);
    assert.ok(ask.canceled > 0, name);
    ask.done(late);
    s.wait(30000);
    assert.deepEqual([late.wiped(), s.sent.length, s.panel || null], [true, 0, null], name);
  }
});

// What the app asks of the video from now on: ['pause', 'play'].
function counted(video) {
  const calls = [];
  for (const name of ['play', 'pause']) video[name] = function () { calls.push(name); return Node.prototype[name].call(this); };
  return calls;
}

test('a change while the picture is made: it is wiped and nothing is sent', () => {
  const changes = {
    seek: s => { s.video.currentTime = 650; }, 'seek to the same place': s => { s.video.currentTime = s.video.currentTime; },
    clock: s => s.at(603), profile: s => { s.A.profileId = 'p2'; }, account: s => { s.A.creds = {}; }, medium: s => { s.video.mediaId = 'm2'; },
    'a lost connection': s => { s.video.error = { code: 2 }; s.video.dispatch('error'); }
  };
  for (const [name, change] of Object.entries(changes)) {
    const s = play();
    s.facts();
    const { ask } = s, picture = s.picture();
    change(s);
    ask.done(picture);
    s.wait(30000);
    assert.deepEqual([picture.wiped(), s.sent.length], [true, 0], name);
    assert.ok(!s.panel || s.state === 'stale', name);
  }
  // Playback that the TV starts is paused again at once (player.js). Where the
  // clock stands still, the picture is still of it and goes out, once.
  const s = play();
  s.facts();
  const { ask } = s, picture = s.picture();
  s.video.play();
  assert.deepEqual([s.video.paused, ask.still()], [true, true]);
  ask.done(picture);
  assert.deepEqual([picture.wiped(), s.sent.length, s.sent[0].body.frame, s.state], [true, 1, JPEG, 'none']);
  // Where it moved meanwhile, it is an early miss, as below.
  const moved = play();
  moved.facts();
  const late = moved.picture();
  moved.video.play();
  moved.quietly(moved.video.currentTime + 0.04);
  assert.equal(moved.ask.still(), false);
  moved.wait(1);
  moved.ask.done(late);
  assert.deepEqual([late.wiped(), moved.sent.length, 'frame' in moved.sent[0].body, moved.video.paused], [true, 1, false, true]);
  // Where the TV plays and tells of it only after the picture is done, the
  // same: paused as it is noticed, the picture goes out once, and its event
  // changes nothing.
  const quiet = play();
  quiet.facts();
  const asked = quiet.ask, shot = quiet.picture(), calls = counted(quiet.video);
  quiet.video.paused = false;
  asked.done(shot);
  assert.deepEqual([shot.wiped(), quiet.sent.map(one => one.body.frame), quiet.video.paused, quiet.state, calls], [true, [JPEG], true, 'none', ['pause']]);
  quiet.video.dispatch('play');
  quiet.wait(1000);
  assert.deepEqual([quiet.sent.length, quiet.video.paused, quiet.state, calls], [1, true, 'none', ['pause']]);
  // But for another profile nothing is sent, and its playback is left alone.
  const other = play();
  other.facts();
  const its = other.ask, mine = other.picture(), made = counted(other.video);
  other.video.paused = false;
  other.A.profileId = 'p2';
  its.done(mine);
  other.video.dispatch('play');
  other.wait(30000);
  assert.deepEqual([mine.wiped(), other.sent.length, other.video.paused, made], [true, 0, false, []]);
});

test('a permission that changed while the picture was made is asked for again, not used', () => {
  const S = s => s.A.sceneFacts, changes = {
    'no search': s => S(s).saveConsent(S(s).companion(), { research: false }), 'no picture': s => S(s).saveConsent(S(s).companion(), { research: true, frame: false }),
    'not kept': s => S(s).saveConsent(S(s).companion(), { research: true, frame: true, keep: false }), unpaired: s => S(s).unpair(),
    quietly: s => { s.A.prefs.sceneFacts.frame = false; }, 'paired anew': s => s.A.store.set('velvo_scene_companion', { ...paired(), grant: 'g2' })
  };
  for (const [name, change] of Object.entries(changes)) for (const given of [true, false]) {
    const s = play();
    s.facts();
    const { ask } = s, picture = s.picture();
    change(s);
    ask.done(given ? picture : null);
    s.wait(FRAME_WAIT);
    assert.equal(s.sent.length, 0, name);
    assert.match(s.panel.textContent, /changed/i, name);
    if (given) assert.ok(picture.wiped(), name);
  }
});

test('a clock that settles a little, a break or a newer session while the picture is made is an early miss', () => {
  for (const [name, change] of Object.entries({
    clock: s => { s.quietly(s.video.currentTime + 0.04); assert.equal(s.ask.still(), false); },
    reset: s => s.arm.end('reset'), refused: s => s.arm.end(null)
  })) {
    const s = play();
    s.facts();
    const { ask } = s, late = s.picture();
    change(s);
    s.wait(1);
    assert.deepEqual([s.sent.length, 'frame' in s.sent[0].body, ask.canceled > 0], [1, false, true], name);
    ask.done(late);
    assert.ok(late.wiped() && s.sent.length === 1, name);
  }
});

test('the picture counts toward the 22 seconds of a press', () => {
  const s = play({ status: () => null, facts: () => null });
  s.facts();
  s.wait(7900);
  s.checks[0].reply(state());
  s.wait(FRAME_WAIT);
  assert.equal(s.sent.length, 1);
  s.wait(22000 - 7900 - FRAME_WAIT);
  assert.match(s.panel.textContent, /took too long/);
});

// ---- one moment, one medium, one deadline

const context = s => [s.sent.length, 'frame' in s.sent[0].body, s.video.paused];

test('the moment of the press counts for the request, the memory and the picture: once the clock has moved there is none', () => {
  // While the Mac is asked, over a full second and by the least step.
  for (const moved of [735.1, 734.9 + 1e-6, 734.8]) {
    const s = play({ status: () => null });
    s.at(734.9);
    s.facts();
    s.quietly(moved);
    s.checks[0].reply(state());
    s.wait(1);
    assert.deepEqual([s.ask, s.canvas.draws, ...context(s), s.sent[0].body.scene.time], [undefined, 0, 1, false, true, 734], String(moved));
    assert.equal(s.state, 'none');
    // Remembered for the moment of the press, not for where the clock is now.
    s.wait(800); s.press('facts-close'); s.video.pause();
    s.facts();
    s.checks[1].reply(state());
    assert.equal(s.ask.seconds, moved);
    s.ask.done(s.picture());
    assert.deepEqual([s.sent.length, s.sent[1].body.frame], [2, JPEG], 'another moment is another question');
  }
  // While the picture is made, there and back too late for the guard to see.
  const s = play();
  s.at(734.9);
  s.facts();
  const picture = s.picture();
  s.quietly(735.1);
  s.ask.done(picture);
  s.wait(1);
  assert.deepEqual([picture.wiped(), ...context(s), s.sent[0].body.scene.time], [true, 1, false, true, 734]);
  // It is taken once the player has paused, so a last step then is part of it.
  const settled = play();
  settled.at(734.9);
  settled.video.addEventListener('pause', () => settled.quietly(735.02));
  settled.facts();
  assert.equal(settled.ask.seconds, 735.02);
  settled.ask.done(settled.picture());
  assert.deepEqual([settled.sent[0].body.scene.time, settled.sent[0].body.frame], [735, JPEG]);
});

const tracks = (...enabled) => enabled.map((on, i) => ({ id: 't' + i, enabled: !!on }));

test('a session that began again knows its sound track and medium at once, and any silent change of them costs the picture', () => {
  const changes = {
    'track id containing a separator': [[{ id: 'left -right', enabled: true }], [{ id: 'left', enabled: true }, { id: 'right', enabled: false }]],
    'the other track': [tracks(0, 1), tracks(1, 0)], 'the first track': [tracks(1, 0), tracks(0, 1)], 'the default, which looks like the first': [tracks(1, 0), tracks(0, 0)],
    'from the default': [tracks(0, 0), tracks(1, 0)], 'a second one': [tracks(1, 0), tracks(1, 1)], 'one of two': [tracks(1, 1), tracks(1, 0)], 'all lost': [tracks(1, 0), []], 'the list lost': [tracks(1, 0), undefined],
    'one lost': [tracks(1, 0), tracks(1)], 'first ones': [[], tracks(1)], 'another in its place': [tracks(1), [{ id: 'other', enabled: true }]]
  };
  for (const [name, [before, after]] of Object.entries(changes)) for (const when of ['before the question', 'while the picture is made', 'medium']) {
    const s = play();
    s.video.audioTracks = before;
    s.arm.end('reset');                       // no event of the medium after this
    const change = () => { if (when === 'medium') s.video.mediaId = 'm2'; else s.video.audioTracks = after; };
    if (when === 'before the question') change();
    s.facts();
    const { ask } = s, picture = s.picture();
    if (when === 'before the question') assert.equal(ask, undefined, name);
    else {
      assert.equal(ask.still(), true, name);
      change();
      assert.equal(ask.still(), false, name + ', ' + when);
      ask.done(picture);
      assert.ok(picture.wiped());
    }
    s.wait(1);
    if (when === 'medium') { assert.equal(s.sent.length, 0); continue; } // that is another scene
    assert.deepEqual(context(s), [1, false, true], name + ', ' + when);
  }
});

test('films without sound, and TVs that list no tracks or enable none, have their picture', () => {
  for (const list of [undefined, null, [], tracks(1), tracks(0, 0), tracks(1, 1), [{ enabled: true }, { enabled: false }]]) for (const again of [false, true]) {
    const s = play();
    s.video.audioTracks = list;
    s.at(700);
    if (again) s.arm.end('reset');
    s.at(701);
    const { length } = s.arms;
    s.at(702);
    assert.equal(s.arms.length, length, 'it does not start over each time');
    s.facts();
    s.ask.done(s.picture());
    assert.equal(s.sent[0].body.frame, JPEG, JSON.stringify(list));
  }
});

test('adjusting the wall clock cannot extend the frame deadline', () => {
  let wall = 1e12;
  const s = play({ timers: { Date: class extends Date { static now() { return wall; } } } });
  s.facts();
  const picture = s.picture();
  s.clock.now += 3501;
  wall += 501;
  s.ask.done(picture);
  assert.deepEqual([picture.wiped(), ...context(s)], [true, 1, false, true]);
});

test('without a monotonic clock only the scene context is sent', () => {
  const s = play({ window: { performance: undefined } });
  s.facts();
  assert.deepEqual([s.opens[0].keep, s.arms.length], [false, 0]);
  assert.equal(s.ask, undefined);
  assert.deepEqual(context(s), [1, false, true]);
});

test('three seconds are over when they are over, also if the timer is late', () => {
  for (const [passed, whole] of [[FRAME_WAIT - 1, true], [FRAME_WAIT, false], [FRAME_WAIT + 1, false], [60000, false], [-5000, false]]) {
    const s = play({ facts: () => null });
    s.facts();
    const picture = s.picture();
    s.clock.now += passed;
    s.ask.done(picture);
    assert.deepEqual([picture.wiped(), ...context(s)], [true, 1, whole, true], String(passed));
    s.clock.now += 1; s.wait(10);
    s.ask.done(s.picture());
    assert.equal(s.sent.length, 1, 'one request, whatever the late timer does');
  }
  // Turning it into text counts as well.
  const s = play({ window: { btoa: text => { s.clock.now += FRAME_WAIT; return btoa(text); } } }), picture = s.picture();
  s.facts();
  s.ask.done(picture);
  s.wait(1);
  assert.deepEqual([picture.wiped(), ...context(s)], [true, 1, false, true]);
});

test('an answer that comes at once leaves the player paused and the request in the hands of the panel', () => {
  for (const given of [false, true]) {
    const s = play({ facts: () => null });
    let canceled = 0;
    s.arm.session.capture = (seconds, still, done) => { done(given ? s.picture() : null); return () => { canceled++; }; };
    s.facts();
    assert.deepEqual([context(s), s.state, canceled > 0], [[1, given, true], 'loading', true]);
    s.wait(800); s.press('facts-close');
    assert.deepEqual([s.sent[0].canceled, s.panel, s.video.paused], [1, null, false]);
  }
});

// ---- what the viewer sees

test('the panel offers it only below a chosen picture, unchecked, and tells what is kept', () => {
  const s = play({ consent: null });
  s.facts(); s.wait(800);
  const row = () => s.node('facts-keep'), shown = () => !!row() && row().offsetParent !== null;
  assert.deepEqual([s.state, shown()], ['consent', false]);
  s.press('facts-frame');
  assert.deepEqual([shown(), row().getAttribute('aria-checked')], [true, 'false']);
  assert.match(row().textContent, /24 MiB/);
  assert.doesNotMatch(s.panel.textContent, turkish);
  s.press('facts-keep');
  s.press('facts-frame'); s.press('facts-frame');
  assert.equal(row().getAttribute('aria-checked'), 'false', 'dropping the picture drops it');
  s.press('facts-allow');
  assert.deepEqual([s.A.prefs.sceneFacts.frame, s.A.prefs.sceneFacts.keep, s.live], [true, false, 0]);
  s.wait(800);
  s.press('facts-consent'); s.wait(800);
  assert.equal(shown(), true);
  s.press('facts-keep'); s.press('facts-allow');
  assert.deepEqual([s.A.prefs.sceneFacts.keep, s.live], [true, 1], 'kept from here on');
  for (const options of [{ able: false }, { able: null }]) {
    const other = play({ consent: null, ...options });
    other.facts(); other.wait(800); other.press('facts-frame');
    assert.equal(other.node('facts-keep'), undefined);
  }
});

test('the settings offer it below the picture, in both languages, and turning either off ends it', () => {
  for (const lang of ['en', 'tr']) {
    const s = app({ clock: { now: 1e12 }, consent: { frame: false }, before(o) { o.A.relayFrame = { supported: () => true }; o.A.prefs.uiLang = lang; o.A.applyLang(); } }), { A } = s, press = name => { s.F.set(s.node(name)); s.node(name).onok(); };
    s.R.go('settings');
    press('tab-facts');
    assert.equal(s.node('facts-keep'), undefined);
    press('facts-frame');
    assert.deepEqual([s.key(), s.node('facts-keep').getAttribute('aria-checked'), s.node('facts-keep').getAttribute('role')], ['facts-frame', 'false', 'switch']);
    press('facts-keep');
    assert.deepEqual([A.prefs.sceneFacts.keep, s.node('facts-keep').getAttribute('aria-checked')], [true, 'true']);
    const panel = s.body.querySelector('.panel');
    A.translateTree(panel);
    assert.match(panel.textContent, /24 MiB/);
    assert.equal(turkish.test(panel.textContent), lang === 'tr');
    press('facts-frame');
    assert.deepEqual([A.prefs.sceneFacts.keep, s.node('facts-keep')], [false, undefined]);
    press('facts-frame');
    assert.equal(s.node('facts-keep').getAttribute('aria-checked'), 'false');
  }
});

// ---- the real client, relay and service

const until = async (condition, what) => { for (let i = 0; i < 600; i++) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 5)); } assert.fail('waited for ' + what); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// The decoder and the canvas as stand-ins: the JPEG carries the number of the
// one sample that was wanted.
function pictures(counts) {
  const window = { atob, HTMLCanvasElement: function () {}, EncodedVideoChunk: function (init) { Object.assign(this, init, { data: Uint8Array.from(init.data) }); },
    VideoDecoder: class {
      constructor(on) { Object.assign(this, { on, state: 'unconfigured', decodeQueueSize: 0, got: [] }); }
      configure() { this.state = 'configured'; }
      decode(chunk) { this.got.push(chunk); }
      flush() { return Promise.resolve().then(() => { this.got.sort((a, b) => a.timestamp - b.timestamp).forEach(chunk => { counts.open++; this.on.output({ timestamp: chunk.timestamp, displayWidth: 1280, displayHeight: 720, number: numberOf(Buffer.from(chunk.data)), close() { counts.open--; } }); }); }); }
      close() { this.state = 'closed'; }
    },
    FileReader: function () { this.readAsArrayBuffer = blob => setImmediate(() => { this.result = Uint8Array.from(blob.bytes).buffer; this.onload(); }); },
    canvas: () => { let drawn; return { getContext: () => ({ drawImage(frame) { if (frame.number === undefined) throw new Error('SecurityError'); drawn = frame.number; } }),
      toBlob(done) { const bytes = [255, 216, 255, 224, drawn >> 8, drawn & 255, 0, 0, 255, 217]; setImmediate(done, { type: 'image/jpeg', size: bytes.length, bytes }); } }; } };
  window.HTMLCanvasElement.prototype.toBlob = () => {};
  return window;
}
const numberIn = url => { const jpeg = Buffer.from(url.split(',')[1], 'base64'); return jpeg[4] * 256 + jpeg[5]; };

async function whole(t, film, { tag = '"film"', decoder = true, consent, item, warm = false, mac } = {}) {
  const ranges = [], server = http.createServer((req, res) => {
    if (req.url === '/movie') { res.writeHead(302, { Location: '/media' }).end(); return; }
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range), end = b ? +b : film.file.length - 1;
    ranges.push([+a, end]);
    res.writeHead(206, { 'Content-Range': `bytes ${a}-${end}/${film.file.length}`, 'Content-Length': end - a + 1, ...(tag ? { ETag: tag } : {}) }).end(film.file.subarray(+a, end + 1));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const service = loadService(), counts = { open: 0 }, calls = [], url = 'http://127.0.0.1:' + server.address().port + '/movie';
  const window = decoder ? pictures(counts) : {};
  const o = app({ item, url, timers: { setTimeout, clearTimeout, setInterval: (fn, ms) => { const id = setInterval(fn, ms); id.unref(); return id; }, clearInterval }, scripts: SCRIPTS.flatMap(name => name === 'scene-facts' ? ['relay-frame', name] : [name]),
    ...(consent ? { consent } : {}), ...(mac ? { mac } : {}), window, bus(options, W) {
      const payload = { ...options.parameters, ...(options.subscribe ? { subscribe: true } : {}) }, one = { method: options.method, payload, src: o && o.video && o.video.src, canceled: false, call: null };
      calls.push(one);
      setImmediate(() => { one.call = service.call(options.method, payload, reply => setImmediate(() => { if (!one.canceled) (reply.returnValue === false ? options.onFailure : options.onSuccess)(reply); })); if (one.canceled) one.call.cancel(); });
      return { cancel() { if (one.canceled) return; one.canceled = true; if (one.call) one.call.cancel(); } };
    } });
  o.document.createElement = (create => tag => tag === 'canvas' && !decoder ? { getContext() { throw new Error('SecurityError'); } } : create(tag))(o.document.createElement);
  t.after(() => { if (o.R.top().name === 'player') o.R.back(); server.close(); server.closeAllConnections(); });
  if (warm) {
    o.A.readRelayTracks = () => () => {};
    o.A.warmVod(url, 0, () => {});
    await until(() => calls[0] && calls[0].call && calls[0].call.replies.length, 'the relay prepared while browsing');
    await sleep(60);
    assert.ok(!service.loaded.some(name => /frame/.test(name)), 'nothing that keeps video is loaded');
  }
  o.R.go('player', { item: o.full });
  const { video } = o;
  let position = 0;
  Object.defineProperty(video, 'currentTime', { get: () => position, set(value) { position = value; video.dispatch('seeking'); video.dispatch('seeked'); } });
  Object.assign(video, { duration: film.seconds, readyState: 4, paused: false, mediaId: 'm1', audioTracks: [] });
  await until(() => video.src, 'the player to start');
  return extend(o, { ranges, service, counts, calls, url,
    of: method => calls.filter(one => one.method === method),
    read: async (from = 0, to = '') => { const got = Buffer.from(await (await fetch(video.src, { headers: { Range: `bytes=${from}-${to}` } })).arrayBuffer()); await sleep(40); return got; },
    begin() { video.dispatch('loadedmetadata'); video.dispatch('playing'); },
    async askAt(time) { position = time; video.dispatch('timeupdate'); video.play(); if (o.body.querySelector('.posd.bottom').classList.contains('off')) o.tap(UP); const had = o.sent.length; o.press('p-facts'); await until(() => o.sent.length > had, 'the request'); return o.sent.at(-1).body; },
    async close() { await sleep(720); o.press('facts-close'); assert.equal(o.panel, null); } });
}

test('the whole way: ordinary playback, two paused moments, the right pictures and not one request more', async t => {
  const film = movie({ gops: 4, gop: 24 }), s = await whole(t, film);
  assert.equal(s.of('open')[0].payload.frames, true);
  assert.equal(s.of('frames')[0].src, undefined, 'armed before the player had the address');
  assert.ok((await s.read()).equals(film.file));
  s.begin();
  const asked = s.ranges.length;
  for (const number of [30, 71]) {
    const body = await s.askAt((number + 0.4) / FPS);
    assert.equal(numberIn(body.frame), number);
    assert.equal(s.video.paused, true);
    await s.close();
  }
  // The same moment again comes from memory: no question to the service.
  const questions = s.of('frame').length;
  s.video.dispatch('timeupdate');
  s.press('p-facts');
  await until(() => s.state === 'none', 'the remembered answer');
  assert.deepEqual([s.of('frame').length, s.sent.length], [questions, 2]);
  await s.close();
  assert.deepEqual([s.ranges.length, s.counts.open, s.of('frames').length], [asked, 0, 1]);
  // After a seek nothing from before it is left, although nothing new is there.
  s.video.currentTime = 1;
  assert.equal(s.of('frames').length, 2);
  assert.equal('frame' in await s.askAt(40.4 / FPS), false);
  assert.equal(s.ranges.length, asked);
  s.R.back();
  if (s.R.top().name === 'player') s.R.back();
  await until(() => s.of('open')[0].canceled && s.of('frames').every(one => one.canceled), 'the end of everything');
});

test('the whole way with an MKV: the right pictures, and none after a seek', async t => {
  t.mock.method(process, 'hrtime', () => [0, 0]); // a busy computer would end it
  const film = mkv({ gops: 5, gop: 24 }), s = await whole(t, film, { item: { ext: 'mkv' } });
  assert.deepEqual([s.of('open')[0].payload.container, s.of('open')[0].payload.frames, s.of('frames')[0].src], ['mkv', true, undefined]);
  assert.ok((await s.read()).equals(film.file));
  s.begin();
  const asked = s.ranges.length;
  for (const number of [30, 71]) {
    assert.equal(numberIn((await s.askAt((number + 0.4) / FPS)).frame), number);
    await s.close();
  }
  s.video.currentTime = 1;
  assert.equal(s.of('frames').length, 2);
  await s.read(film.samples[40].offset);
  assert.equal('frame' in await s.askAt(60.4 / FPS), false);
  assert.deepEqual([s.counts.open, s.ranges.length - asked], [0, 1], 'only playback itself asked for more');
});

test('withdrawn while playing: the service has let go, and playback and its relay go on', async t => {
  const film = movie({ gops: 4, gop: 24 }), s = await whole(t, film), S = s.A.sceneFacts;
  await s.read();
  s.begin();
  await until(() => s.of('frames')[0].call && s.of('frames')[0].call.replies.length, 'the arm');
  const { arm } = s.of('frames')[0].call.replies[0];
  S.saveConsent(S.companion(), { research: true, frame: true, keep: false });
  assert.equal(s.of('frames')[0].canceled, true);
  assert.equal(s.service.call('frame', { arm, id: 99, seconds: 1 }).replies[0].reason, 'stale');
  assert.ok((await s.read()).equals(film.file));
  assert.equal('frame' in await s.askAt(30.4 / FPS), false);
  assert.equal(s.of('frame').length, 0);
});

test('an origin without a strong tag, a TV without the decoder and no permission: the same playback, no picture', async t => {
  const film = movie({ gops: 2, gop: 24 });
  for (const [options, wish, arms] of [[{ tag: null }, true, 1], [{ decoder: false }, undefined, 0], [{ consent: { frame: true } }, undefined, 0]]) {
    const s = await whole(t, film, options);
    assert.ok((await s.read()).equals(film.file));
    s.begin();
    assert.equal('frame' in await s.askAt(30.4 / FPS), false);
    assert.deepEqual([s.of('open')[0].payload.frames, s.of('frames').length, s.of('frame').length], [wish, arms, 0]);
    if (!arms) assert.ok(!s.service.loaded.some(name => /frame/.test(name)), 'the service has not loaded it');
    await s.close();
  }
});

test('browsing keeps nothing: a prepared relay learns of the wish only when it plays', async t => {
  const film = movie({ gops: 2, gop: 24 }), s = await whole(t, film, { warm: true });
  assert.deepEqual([s.of('open').length, s.of('open')[0].payload.frames, s.of('frames').length], [1, undefined, 1]);
  assert.equal(s.of('frames')[0].src, undefined);
  assert.doesNotMatch(fs.readFileSync('app/js/screens.js', 'utf8') + fs.readFileSync('app/js/discovery.js', 'utf8'), /relayFrame|keepFrames/);
});

test('an MP4 with its index at the end: the right pictures after the start and after a seek, and nothing once it is withdrawn', async t => {
  const film = movie({ gops: 8, gop: 24, tail: true }), s = await whole(t, film), S = s.A.sceneFacts;
  const app = (from, to) => fetch(s.video.src, { headers: { Range: `bytes=${from}-${to}`, Origin: 'null' } }).then(response => response.arrayBuffer());
  assert.equal(s.of('frames')[0].src, undefined, 'armed before the player had the address');
  await s.read(0, film.media.start + 500);
  await s.read(film.moov.start);
  s.begin();
  await app(0, 15); await app(film.moov.start, film.moov.end - 1);
  await s.read(film.media.start, film.samples[72].offset);
  const asked = s.ranges.length;
  assert.equal(numberIn((await s.askAt(30.4 / FPS)).frame), 30);
  await s.close();
  // The index is not read again after a seek, and does not have to be: the
  // first picture that comes is there already.
  s.video.currentTime = 120.4 / FPS;
  await until(() => s.of('frames').length === 2 && s.of('frames')[0].canceled, 'the new session');
  await s.read(film.samples[120].offset, film.samples[170].offset);
  assert.equal(numberIn((await s.askAt(121.4 / FPS)).frame), 121);
  await s.close();
  assert.equal(s.ranges.length, asked + 1);
  assert.ok(s.of('frames')[0].canceled && !s.of('frames')[1].canceled);
  // Given again, the permission starts from nothing, without the index too.
  S.saveConsent(S.companion(), { research: true, frame: true, keep: false });
  assert.equal(s.of('frames')[1].canceled, true);
  S.saveConsent(S.companion(), { research: true, frame: true, keep: true });
  await until(() => s.of('frames').length === 3 && s.of('frames')[2].call, 'the third');
  await s.read(film.samples[24].offset, film.samples[60].offset);
  assert.equal('frame' in await s.askAt(31.4 / FPS), false);
  assert.equal(s.ranges.length, asked + 2);
});

// ---- HEVC, which this TV cannot decode and the Mac may (scene-video.test.cjs)

const VISION = { id: INSTANCE + ':vision:video1', search: null, analysis: 'Apple Vision', local: true, video: 1 }, OWN = { local: true, research: false, frame: true }, ALL = { ...OWN, keep: true, video: 1 };

test('sending video is a permission of its own, off at first, below the one to keep it, and ends with it', () => {
  const s = play({ mac: paired(VISION), consent: null, kind: 'mkv', item: { ext: 'mkv' } }), S = s.A.sceneFacts, press = name => { s.wait(800); s.press(name); }, on = () => ['facts-frame', 'facts-keep', 'facts-video'].map(name => s.node(name).classList.contains('hidden') ? null : s.node(name).getAttribute('aria-checked'));
  s.facts();
  assert.equal(s.state, 'consent');
  assert.deepEqual(on(), ['false', null, null]);
  press('facts-frame');
  assert.deepEqual(on(), ['true', 'false', null]);
  press('facts-keep');
  assert.deepEqual(on(), ['true', 'true', 'false'], 'never chosen before');
  assert.match(s.panel.textContent, /8 MiB, 360 frames and 10 seconds/);
  press('facts-video');
  assert.deepEqual(on(), ['true', 'true', 'true']);
  press('facts-keep');
  press('facts-keep');
  assert.deepEqual(on(), ['true', 'true', 'false'], 'it has to be chosen again');
  press('facts-video');
  press('facts-allow');
  assert.equal(s.A.prefs.sceneFacts.video, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(S.videoTo())), { host: '192.168.1.20', port: 8765, name: NAME, ca: '', token: 'T'.repeat(43), binding: VISION.id, video: 1 });
  const mac = S.companion();
  for (const [name, change] of Object.entries({ 'the video': () => S.saveConsent(mac, { research: true, frame: true, keep: true }), 'the memory': () => S.saveConsent(mac, { research: true, frame: true, keep: false, video: true }), 'the picture': () => S.saveConsent(mac, { research: true, frame: false, keep: true, video: true }),
    'another version': () => { s.A.prefs.sceneFacts.video = 2; }, 'an unclear value': () => { s.A.prefs.sceneFacts.video = true; }, 'the pairing': () => S.unpair() })) {
    S.saveConsent(mac, { research: true, frame: true, keep: true, video: true });
    assert.ok(S.videoTo(), name);
    change();
    assert.equal(S.videoTo(), null, name);
  }
});

test('a Mac without the switch, or that says it in another way, is offered nothing and gets nothing', () => {
  for (const disclosure of [{ ...VISION, video: undefined }, { ...VISION, video: 2 }, { ...VISION, video: true }, BOTH]) {
    const s = play({ mac: paired(JSON.parse(JSON.stringify(disclosure))), consent: disclosure === BOTH ? { ...ALL, local: undefined, research: true } : ALL, kind: 'mkv', item: { ext: 'mkv' } });
    assert.equal(s.A.sceneFacts.videoTo(), null);
    assert.equal(s.opens[0].keep, true, 'without the wish for HEVC');
  }
  for (const [ext, consent, keep] of [['mkv', ALL, 'hevc'], ['mp4', ALL, true], ['mkv', { ...OWN, keep: true }, true], ['mkv', { ...OWN, video: 1 }, false]]) {
    const s = play({ mac: paired(VISION), consent, kind: ext, item: { ext } });
    assert.equal(s.opens[0].keep || false, keep, ext);
  }
});

test('the settings show it below the memory in both languages, and changing it starts the memory anew', () => {
  for (const lang of ['tr', 'en']) {
    const s = app({ mac: paired(VISION), consent: OWN, clock: { now: 1e12 }, before(o) { o.A.relayFrame = { supported: () => true }; o.A.prefs.uiLang = lang; o.A.applyLang(); } }), { A } = s, press = name => { s.F.set(s.node(name)); s.node(name).onok(); };
    s.R.go('settings');
    press('tab-facts');
    assert.equal(s.node('facts-video'), undefined);
    press('facts-keep');
    assert.deepEqual([s.key(), s.node('facts-video').getAttribute('aria-checked'), s.node('facts-video').getAttribute('role')], ['facts-keep', 'false', 'switch']);
    const panel = s.body.querySelector('.panel');
    A.translateTree(panel);
    assert.match(panel.textContent, /HEVC[^]*8 MiB[^]*360[^]*10/);
    assert.equal(turkish.test(panel.textContent), lang === 'tr');
    press('facts-video');
    assert.equal(A.prefs.sceneFacts.video, 1);
    press('facts-keep');
    assert.deepEqual([s.node('facts-video'), A.sceneFacts.videoTo(), A.prefs.sceneFacts.video], [undefined, null, undefined]);
  }
  const s = play({ mac: paired(VISION), consent: ALL, kind: 'mkv', item: { ext: 'mkv' } }), S = s.A.sceneFacts;
  assert.equal(s.live, 1);
  S.saveConsent(S.companion(), { research: true, frame: true, keep: true });
  assert.equal(s.arms[0].stopped, 1);
});

// A Mac behind verified TLS whose program is a stand-in.
async function mac(t, decode) {
  const store = require('../companion/scene-facts/config.js').open(fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'scene-frames-')));
  t.after(() => fs.rmSync(store.home, { recursive: true, force: true }));
  store.init({ host: '127.0.0.1', port: 8765, name: NAME, cert: '/x', key: '/x' });
  const { createService } = require('../companion/scene-facts/service.js'), { createServer, createPairing } = require('../companion/scene-facts/server.js');
  const service = createService({ instance: INSTANCE, vision: { analyzer: { id: 'vision', name: 'Apple Vision' }, look: async () => [] }, video: { version: 1, decode } });
  const server = createServer({ host: '127.0.0.1', port: 0, name: NAME, tls: LEAF, store, service, pairing: createPairing(), log() {} }), { port } = await server.listen(), bridge = require('../service/scene-facts');
  t.after(() => server.close());
  Object.assign(bridge, bridge.create(loopback()));
  return { ...paired(service.disclosure), address: `${ADDRESS}:${port}`, ca: CA.base64, token: store.addClient() };
}

test('the whole way with HEVC: the Mac makes the picture of the paused moment, and only with the permission', async t => {
  t.mock.method(process, 'hrtime', () => [0, 0]); // a busy computer would end it
  const film = hevc({ gops: 5, gop: 24, delay: 5333333 }), { readVideo } = require('../companion/scene-facts/video.js'), decoded = [];
  let hang = null;
  // 320 x 133 and, in its last bytes, how many pictures it was made from.
  const jpeg = Buffer.concat([Buffer.from('ffd8ffc00011080085014003012200021101031101ffda000c03010002110311003f00', 'hex'), Buffer.alloc(120, 1), Buffer.from('ffd9', 'hex')]);
  const pair = await mac(t, ({ bytes, signal }) => { decoded.push(bytes.length); return hang ? new Promise((_, reject) => signal.addEventListener('abort', () => { hang.push(1); reject(new Error('gone')); })) : Promise.resolve({ width: 320, height: 133, stamp: readVideo(bytes).stamp, jpeg }); });
  const s = await whole(t, film, { item: { ext: 'mkv' }, mac: pair, consent: ALL, tag: null });
  assert.deepEqual([s.of('open')[0].payload.hevc, s.of('frames')[0].payload.hevc], [true, true]);
  assert.ok((await s.read()).equals(film.file));
  s.begin();
  const asked = s.ranges.length;
  for (const number of [30, 71]) {
    const body = await s.askAt((number + 0.5) / FPS);
    assert.equal(body.frame, 'data:image/jpeg;base64,' + jpeg.toString('base64'));
    assert.deepEqual(Object.keys(body.consent).sort(), ['disclosure', 'dialogue', 'frame', 'local', 'research'].sort(), 'the question itself is as ever');
    await s.close();
  }
  assert.deepEqual([decoded.length, s.counts.open, s.ranges.length, s.of('frame').every(one => one.payload.confirm)], [2, 0, asked, true]);
  const record = () => JSON.parse(JSON.stringify(s.context.window.__velvoFrames.at(-1)));
  assert.deepEqual([record().state, record().pictures, record().offered, record().work.stage, record().work.setups], ['armed', 2, 2, null, 1]);
  // Too close to a change: none, and nothing is sent.
  assert.equal('frame' in await s.askAt(72 / FPS), false);
  await s.close();
  assert.equal(decoded.length, 2);
  assert.deepEqual([record().offered, record().misses], [2, { boundary: 1 }]);
  // Back while the Mac works: it stops, and no question follows.
  hang = [];
  const sent = s.sent.length;
  const pending = s.askAt(50.5 / FPS).catch(() => null); // which waits for one
  await until(() => decoded.length === 3, 'the Mac to begin');
  s.tap(BACK);
  await until(() => hang.length === 1, 'the Mac to stop');
  await pending;
  assert.equal(s.sent.length, sent);
  assert.equal(record().offered, 2, 'a question that ended first claims nothing');
  // Withdrawn: the service lets go, and playback goes on.
  hang = null;
  const S = s.A.sceneFacts, before = decoded.length;
  S.saveConsent(S.companion(), { research: true, frame: true, keep: true });
  assert.equal(s.of('frames')[0].canceled, true);
  assert.ok((await s.read()).equals(film.file));
  assert.equal('frame' in await s.askAt(30.5 / FPS), false);
  assert.equal(decoded.length, before);
});
