// Play from beginning in the player: in-place restart on the current source,
// with the saved place protected until the clock moves near the beginning.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {Node, loadApp} = require('./fake-dom.cjs');

const account = {type:'xtream', base:'fixture-provider', user:'fixture-user', pass:'fixture-password'};

function setup({progress = {}, storage = {}} = {}) {
  const writes = [], calls = [], toasts = [], relays = [], events = {}, timers = new Map(), choices = {}, store = storage;
  const saved = Object.assign({}, progress);
  if (!Object.hasOwn(store, 'iptv_creds')) store.iptv_creds = {...account};
  let clock = 0, wall = 1e12;
  const App = {screens:{}, creds:{...account}, profileId:'p1', log() {}, toast(message) { toasts.push(message); }, esc: x => x,
    streamUrl(kind, id) { return kind + '-' + id; }, prefs:{},
    progress:{get(key) { return saved[key]; }, put(key, value) { writes.push([key, value && value.t]); saved[key] = value; }},
    store:{get(key, fallback) { return Object.hasOwn(store, key) ? JSON.parse(JSON.stringify(store[key])) : fallback; },
      set(key, value) { store[key] = JSON.parse(JSON.stringify(value)); }},
    isM3U() { return false; },
    h(tag, cls, html) { return {tag, cls, html, children:[], appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
      removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parentNode = null; }}; },
    fc(node, key, fn) { choices[key] = fn; return node; }, focus:{cur:null, set() {}, modal:null},
    router:{top() { return {name:'player'}; }, back() { calls.push(['back']); App.screens.player.leave(); }},
    openVodRelay(url, container, ready, fastStart, resumeAt, invalid) {
      relays.push({url, ready, resumeAt, invalid}); return () => calls.push(['cancelRelay']);
    }};
  const code = fs.readFileSync('app/js/player.js', 'utf8').replace('}(App));',
    'updateBar=labels=armHide=applyPrefs=function(){};showControls=function(key){App.controls=key;};' +
    'App.__test={load:load,bindVideo:bindVideo,saveProgress:saveProgress,restart:restartFromBeginning,playQueue:playQueue,rememberTracks:rememberTracks,selectSub:selectSub,P:P};}(App));');
  vm.runInNewContext(code, {App, window:{}, document:{removeEventListener() {}}, Uint8Array, Date:{now:() => wall},
    setTimeout(fn, delay) { timers.set(++clock, {fn, delay}); return clock; }, clearTimeout(id) { timers.delete(id); }, clearInterval() {}});
  App.probe = (url, ext, cb, prepare) => { prepare('mp4', () => {}); return () => calls.push(['cancelProbe']); };
  const element = () => { const classes = new Set(['hidden']); return {classList:{add(c) { classes.add(c); }, remove(c) { classes.delete(c); }, contains(c) { return classes.has(c); }}}; };
  const P = App.__test.P;
  let position = 0;
  const v = {readyState:0, duration:600, mediaId:'test', paused:false, src:null, seekable:true, playResult:undefined,
    get currentTime() { return position; },
    set currentTime(value) {
      calls.push(['seek', value]);
      if (this.seekThrows) throw Error('seek refused');
      if (!this.ignoreSeeks) position = value;
    },
    addEventListener(name, fn) { events[name] = fn; },
    load() { calls.push(['load']); position = 0; }, play() { this.paused = false; calls.push(['play']); return this.playResult; },
    pause() { this.paused = true; calls.push(['pause']); }, removeAttribute() { this.src = null; calls.push(['remove-src']); }};
  Object.assign(P, {v, title:{}, sub:{}, spin:element(), pauseIcon:element(), bottom:element(), el:App.h('div', 'player')});
  App.__test.bindVideo(v);
  return {App, P, v, calls, writes, toasts, relays, choices, store, saved, timers, restart:App.__test.restart, save:App.__test.saveProgress,
    set time(value) { position = value; }, get time() { return position; },
    fire(name) { events[name](); },
    wait(seconds) { wall += seconds * 1000; },
    ready() { relays.at(-1).ready('local', false, 'mp4', true); v.readyState = 4; },
    // Two forward samples at a position, half a second of playback apart,
    // as native timeupdates report them.
    advance(at) { wall += 500; position = at; events.timeupdate(); wall += 500; position = at + 0.5; events.timeupdate(); },
    runTimers() { for (const [id, entry] of Array.from(timers)) { timers.delete(id); entry.fn(); } }};
}

function startMovie(s, fields = {}) {
  s.App.__test.load(Object.assign({kind:'movie', id:1, title:'Fixture', year:'2020', ext:'mp4', resume:true}, fields));
  s.ready();
  s.fire('loadedmetadata');
}

const count = (calls, name) => calls.filter(([call]) => call === name).length;

test('play from beginning seeks the current source in place and saves again only after the clock moves near zero', () => {
  const s = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(s);
  assert.equal(s.time, 300);
  s.advance(301);                       // resume verified
  s.save(false);
  assert.deepEqual(s.writes.at(-1), ['m1', 301.5]);
  const loads = count(s.calls, 'load'), relays = s.relays.length;
  s.P.subSel = 1;
  assert.equal(s.restart(), true);
  // In place: no new source, relay or track selection, and nothing is saved for the restart.
  assert.equal(s.time, 0);
  assert.equal(count(s.calls, 'load'), loads);
  assert.equal(count(s.calls, 'remove-src'), 1);
  assert.equal(s.relays.length, relays);
  assert.equal(s.P.subSel, 1);
  assert.equal(s.calls.at(-1)[0], 'play');
  assert.deepEqual(s.writes.at(-1), ['m1', 301.5]);
  const written = s.writes.length;
  s.fire('seeking');
  s.save(false);
  s.fire('seeked');
  s.fire('playing');
  s.time = 0; s.fire('timeupdate');
  s.save(false);
  assert.equal(s.writes.length, written, 'a single sample is not playback');
  s.wait(0.4); s.time = 0.4; s.fire('timeupdate');
  s.save(false);
  assert.deepEqual(s.writes.at(-1), ['m1', 0.4]);
  assert.equal(s.P.restartAttempt, null);
});

test('exit, ended, a refused play and a seek the decoder ignores keep the saved place', () => {
  const exit = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(exit);
  exit.advance(301);
  exit.save(false);                     // a periodic checkpoint before the restart
  exit.restart();
  const kept = exit.writes.length;
  exit.App.screens.player.leave();
  assert.equal(exit.writes.length, kept);
  assert.equal(exit.saved.m1.t, 301.5);

  const ended = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(ended);
  ended.advance(301);
  ended.restart();
  const before = ended.writes.length;
  ended.fire('ended');
  assert.equal(ended.writes.length, before);
  assert.equal(count(ended.calls, 'back'), 0);

  const refused = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(refused);
  refused.advance(301);
  let reject;
  refused.v.playResult = {catch(fn) { reject = fn; }};
  refused.restart();
  refused.v.paused = true;
  reject();
  assert.equal(refused.App.controls, 'p-restart');
  assert.equal(refused.P.pauseIcon.classList.contains('hidden'), false);
  const refusedWrites = refused.writes.length;
  refused.save(false); refused.App.screens.player.leave();
  assert.equal(refused.writes.length, refusedWrites);

  // The native element keeps playing at the old position: it never counts.
  const stale = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(stale);
  stale.advance(301);
  stale.save(false);
  stale.v.ignoreSeeks = true;
  stale.restart();
  for (let t = 302; t < 306; t += 0.5) { stale.time = t; stale.fire('timeupdate'); }
  const staleWrites = stale.writes.length;
  stale.save(false); stale.App.screens.player.leave();
  assert.equal(stale.writes.length, staleWrites);
  assert.equal(stale.saved.m1.t, 301.5);

  // A seek the element refuses outright: playback goes on where it was and
  // saves again only once it is seen to move.
  const thrown = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(thrown);
  thrown.advance(301);
  thrown.v.seekThrows = true;
  assert.equal(thrown.restart(), false);
  assert.ok(thrown.toasts.some(message => /place is saved/i.test(message)));
  thrown.time = 310; thrown.save(false);
  assert.deepEqual(thrown.writes, []);
  thrown.advance(310);
  thrown.save(false);
  assert.deepEqual(thrown.writes.at(-1), ['m1', 310.5]);
});

test('a restart saves nothing and keeps movie and episode history through failures', () => {
  // Started from the beginning by choice, not yet advanced: the stored 300 stays.
  for (const kind of ['movie', 'series']) {
    const progress = kind === 'movie' ? {m1:{t:300, dur:600}} :
      {e11:{t:300, dur:600}, s5:{type:'series', id:5, epId:11, t:300, dur:600}};
    const s = setup({progress});
    s.App.__test.load(kind === 'movie' ? {kind:'movie', id:1, title:'Fixture', ext:'mp4', resume:false} :
      {kind:'series', id:11, seriesId:5, season:1, epNum:1, ext:'mp4', title:'Show', resume:false});
    s.ready(); s.fire('loadedmetadata');
    s.time = 0; s.fire('timeupdate');
    assert.equal(s.restart(), true);
    s.save(false); s.save(true);
    s.App.screens.player.leave();
    assert.deepEqual(s.writes, [], kind + ' history is untouched');
    if (kind === 'movie') assert.equal(s.saved.m1.t, 300);
    else { assert.equal(s.saved.e11.t, 300); assert.equal(s.saved.s5.t, 300); }
  }

  // A confirmed scrub whose seek is still in flight is not saved either.
  const seeking = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(seeking);
  seeking.advance(301);
  seeking.save(false);
  const before = seeking.writes.length;
  seeking.time = 450; seeking.v.seeking = true;
  seeking.restart();
  seeking.v.seeking = false;
  assert.equal(seeking.writes.length, before);
  seeking.App.screens.player.leave();
  assert.equal(seeking.saved.m1.t, 301.5);

  // A play() that throws leaves the restart pending and the place kept.
  const thrown = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(thrown);
  thrown.advance(301);
  thrown.save(false);
  thrown.v.play = function () { this.paused = true; throw Error('play refused'); };
  assert.equal(thrown.restart(), true);
  assert.equal(thrown.App.controls, 'p-restart');
  assert.equal(thrown.P.pauseIcon.classList.contains('hidden'), false);
  assert.ok(thrown.P.restartAttempt);
  const kept = thrown.writes.length;
  thrown.App.screens.player.leave();
  assert.equal(thrown.writes.length, kept);
  assert.equal(thrown.saved.m1.t, 301.5);
});

test('an ignored seek from early playback never counts as arriving at the beginning', () => {
  const s = setup({progress:{m1:{t:300, dur:600}}});
  s.App.__test.load({kind:'movie', id:1, title:'Fixture', ext:'mp4', resume:false});
  s.ready(); s.fire('loadedmetadata');
  s.advance(8);                          // first playback verified at 8 to 8.5
  s.save(false);
  assert.deepEqual(s.writes.at(-1), ['m1', 8.5]);
  s.v.ignoreSeeks = true;
  s.restart();
  for (let t = 8.75; t <= 12; t += 0.25) { s.time = t; s.fire('timeupdate'); }
  assert.ok(s.P.restartAttempt, 'still waiting for the beginning');
  const kept = s.writes.length;
  s.save(false); s.App.screens.player.leave();
  assert.equal(s.writes.length, kept);
  assert.equal(s.saved.m1.t, 8.5);
});

test('a restart takes over the first-playback check: only a verified restart credits the copy', () => {
  const start = s => {
    s.App.__test.load({kind:'movie', id:1, title:'Fixture', ext:'mp4', resume:false});
    s.ready(); s.fire('loadedmetadata');
    s.v.videoWidth = 1920; s.v.videoHeight = 1080;
    s.time = 0; s.fire('timeupdate');    // not advanced yet
    s.time = 500;                        // a confirmed scrub landed far away
  };
  const failed = setup();
  start(failed);
  failed.v.ignoreSeeks = true;
  failed.restart();
  assert.equal(failed.P.advanceCheck, null);
  failed.advance(500.25); failed.advance(501);
  assert.equal(failed.App.movieWorkedOrder({id:1}), 0, 'no Last worked from a failed restart');
  assert.equal(failed.App.movieWorkedVideo({id:1}), null, 'no size from a failed restart');

  const twice = setup();
  start(twice);
  twice.restart();
  twice.restart();                       // a second press keeps the hand-over
  twice.advance(0);
  assert.equal(twice.P.restartAttempt, null);
  assert.ok(twice.App.movieWorkedOrder({id:1}) > 0);
  assert.deepEqual(Array.from(Object.values(twice.App.movieWorkedVideo({id:1}))), [1920, 1080]);

  // A copy already verified gets nothing more from a restart.
  const verified = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(verified);
  verified.advance(301);
  const order = verified.App.movieWorkedOrder({id:1});
  verified.restart();
  verified.advance(0);
  assert.equal(verified.App.movieWorkedOrder({id:1}), order);
});

test('an ignored seek from an unverified start keeps stored history and credits nothing', () => {
  for (const kind of ['movie', 'series']) {
    const progress = kind === 'movie' ? {m1:{t:300, dur:600}} :
      {e11:{t:300, dur:600}, s5:{type:'series', id:5, epId:11, t:300, dur:600}};
    const s = setup({progress});
    s.App.__test.load(kind === 'movie' ? {kind:'movie', id:1, title:'Fixture', ext:'mp4', resume:false} :
      {kind:'series', id:11, seriesId:5, season:1, epNum:1, ext:'mp4', title:'Show', resume:false});
    s.ready(); s.fire('loadedmetadata');
    s.time = 1; s.fire('timeupdate');      // one sample: not yet verified
    s.v.ignoreSeeks = true;
    s.restart();
    // The old clock keeps running, sampled densely, sparsely or after seeked.
    s.time = 1.25; s.fire('timeupdate');
    s.time = 1.75; s.fire('timeupdate');
    s.fire('seeked');
    for (let i = 0; i < 8; i++) { s.wait(0.5); s.time += 0.5; s.fire('timeupdate'); }
    s.wait(2.1); s.time += 2.1; s.fire('timeupdate');
    assert.ok(s.P.restartAttempt, kind + ': still waiting for the beginning');
    s.save(false); s.fire('ended'); s.App.screens.player.leave();
    assert.deepEqual(s.writes, [], kind + ' history is untouched');
    assert.equal(s.App.movieWorkedOrder({id:1}), 0);
    assert.equal(s.App.seriesWorkedOrder({id:5}), 0);
  }
});

test('seeked near the beginning then sparse timeupdates verify the restart; seeked alone never does', () => {
  for (const from of [301.5, 1]) {
    const s = setup({progress:{m1:{t:300, dur:600}}});
    if (from > 300) { startMovie(s); s.advance(301); }
    else {
      s.App.__test.load({kind:'movie', id:1, title:'Fixture', ext:'mp4', resume:false});
      s.ready(); s.fire('loadedmetadata');
      s.time = 1; s.fire('timeupdate');
    }
    // The position reads unchanged right after the seek and zero after seeked.
    s.v.ignoreSeeks = true;
    s.restart();
    s.v.ignoreSeeks = false;
    const before = s.writes.length;
    s.fire('seeking');
    s.time = 0;
    s.fire('seeked');
    s.save(false);
    assert.equal(s.writes.length, before, 'seeked alone is not playback');
    s.wait(2.1); s.time = 2.1; s.fire('timeupdate');
    assert.ok(s.P.restartAttempt, 'one sample is not movement');
    s.wait(2); s.time = 4.1; s.fire('timeupdate');
    assert.equal(s.P.restartAttempt, null, 'from ' + from);
    s.save(false);
    assert.deepEqual(s.writes.at(-1), ['m1', 4.1]);
  }
  // Read back as zero right after the seek, with no seeked and a sparse first timeupdate.
  const readback = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(readback);
  readback.advance(301);
  readback.restart();
  readback.wait(2.1); readback.time = 2.1; readback.fire('timeupdate');
  readback.wait(2); readback.time = 4.1; readback.fire('timeupdate');
  assert.equal(readback.P.restartAttempt, null);
});

test('a reading of zero never lets the old clock or an impossible jump verify the restart', () => {
  const unverified = (s, at, dur = 600) => {
    s.App.__test.load({kind:'movie', id:1, title:'Fixture', ext:'mp4', resume:false});
    s.v.duration = dur;
    s.ready(); s.fire('loadedmetadata');
    s.time = at; s.fire('timeupdate');   // a single sample: unverified
  };
  // seeked reads zero but the element carries on with its old clock from 1 s.
  const stale = setup({progress:{m1:{t:300, dur:600}}});
  unverified(stale, 1);
  stale.v.ignoreSeeks = true;
  stale.restart();
  stale.time = 0; stale.fire('seeked');
  for (let i = 1; i <= 6; i++) { stale.wait(0.25); stale.time = 1 + i * 0.25; stale.fire('timeupdate'); }
  assert.ok(stale.P.restartAttempt);
  stale.App.screens.player.leave();
  assert.deepEqual(stale.writes, []);
  assert.equal(stale.App.movieWorkedOrder({id:1}), 0);

  // The same from 0.4 s, read back as zero right after the seek.
  const near = setup({progress:{m1:{t:300, dur:600}}});
  unverified(near, 0.4);
  near.restart();
  assert.equal(near.time, 0);
  near.time = 0.4; near.fire('timeupdate');
  for (let i = 1; i <= 6; i++) { near.wait(0.25); near.time = 0.4 + i * 0.25; near.fire('timeupdate'); }
  assert.ok(near.P.restartAttempt);
  near.App.screens.player.leave();
  assert.deepEqual(near.writes, []);
  assert.equal(near.App.movieWorkedOrder({id:1}), 0);

  // A jump far beyond the time since the seek is not playback.
  const jump = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(jump);
  jump.advance(301);
  jump.restart();
  jump.fire('seeked');
  jump.wait(0.2); jump.time = 5; jump.fire('timeupdate');
  jump.wait(0.2); jump.time = 5.5; jump.fire('timeupdate');
  assert.ok(jump.P.restartAttempt);
  // Plausible samples afterwards still verify.
  jump.time = 0.3; jump.fire('timeupdate');
  jump.wait(0.4); jump.time = 0.7; jump.fire('timeupdate');
  assert.equal(jump.P.restartAttempt, null);

  // Near the end of an unverified start: read back as zero, then the old clock at 580.
  const end = setup({progress:{m1:{t:500, dur:600}}});
  unverified(end, 580);
  end.restart();
  assert.equal(end.time, 0);
  end.wait(0.25); end.time = 580; end.fire('timeupdate');
  end.wait(0.5); end.time = 580.5; end.fire('timeupdate');
  assert.ok(end.P.restartAttempt);
  end.save(false); end.fire('ended'); end.App.screens.player.leave();
  assert.deepEqual(end.writes, []);
  assert.equal(end.saved.m1.t, 500);
  assert.equal(end.App.movieWorkedOrder({id:1}), 0);
  assert.equal(end.App.movieWorkedVideo({id:1}), null);
});

test('a refused seek holds the place until playback there is verified', () => {
  // Started from the beginning by choice, not yet advanced.
  const start = setup({progress:{m1:{t:300, dur:600}}});
  start.App.__test.load({kind:'movie', id:1, title:'Fixture', ext:'mp4', resume:false});
  start.ready(); start.fire('loadedmetadata');
  start.v.seekThrows = true;
  assert.equal(start.restart(), false);
  start.save(false); start.save(true); start.fire('ended');
  assert.deepEqual(start.writes, []);
  assert.equal(count(start.calls, 'back'), 0);
  start.App.screens.player.leave();
  assert.deepEqual(start.writes, []);
  assert.equal(start.saved.m1.t, 300);
  assert.equal(start.App.movieWorkedOrder({id:1}), 0);
  // Continued playback there is verified and saved as usual.
  const going = setup({progress:{m1:{t:300, dur:600}}});
  going.App.__test.load({kind:'movie', id:1, title:'Fixture', ext:'mp4', resume:false});
  going.ready(); going.fire('loadedmetadata');
  going.v.seekThrows = true;
  going.restart();
  going.advance(0.2);
  going.save(false);
  assert.deepEqual(going.writes, [['m1', 0.7]]);
  assert.ok(going.App.movieWorkedOrder({id:1}) > 0);

  // A confirmed scrub still seeking to 450 is held as well.
  const seeking = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(seeking);
  seeking.advance(301);
  seeking.save(false);
  seeking.time = 450; seeking.v.seeking = true;
  seeking.v.seekThrows = true;
  assert.equal(seeking.restart(), false);
  seeking.save(false);
  seeking.App.screens.player.leave();
  assert.equal(seeking.saved.m1.t, 301.5);
  const landed = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(landed);
  landed.advance(301);
  landed.time = 450; landed.v.seeking = true;
  landed.v.seekThrows = true;
  landed.restart();
  landed.v.seeking = false;
  landed.advance(450.25);
  landed.save(false);
  assert.deepEqual(landed.writes.at(-1), ['m1', 450.75]);
});

test('a restart near or past the completion threshold never completes the movie or advances the show', () => {
  const play = (s, kind) => {
    s.App.__test.load(kind === 'movie' ? {kind:'movie', id:1, title:'Fixture', ext:'mp4', resume:true} :
      {kind:'series', id:11, seriesId:5, season:1, epNum:1, ext:'mp4', title:'Show', resume:true});
    s.ready(); s.fire('loadedmetadata');
    s.advance(551);                      // resume verified
    for (let t = 552; t <= 580; t += 0.5) { s.time = t; s.fire('timeupdate'); }
  };
  const queue = s => {
    s.P.queue = [{id:11, season:1, num:1, title:'One', ext:'mp4'}, {id:12, season:1, num:2, title:'Two', ext:'mp4'}];
    s.P.qi = 0;
  };
  for (const kind of ['movie', 'series']) {
    for (const failure of ['throw', 'ignore', 'exit']) {
      const progress = kind === 'movie' ? {m1:{t:550, dur:600}} :
        {e11:{t:550, dur:600}, s5:{type:'series', id:5, epId:11, t:550, dur:600}};
      const s = setup({progress});
      if (kind === 'series') queue(s);
      play(s, kind);
      if (failure === 'throw') s.v.seekThrows = true;
      if (failure === 'ignore') s.v.ignoreSeeks = true;
      s.restart();
      if (failure === 'ignore') { s.time = 580.25; s.fire('timeupdate'); s.time = 580.5; s.fire('timeupdate'); }
      s.save(false); s.save(true);
      s.time = 600; s.fire('ended');
      s.App.screens.player.leave();
      const label = kind + ' ' + failure;
      assert.deepEqual(s.writes, [], label);
      if (kind === 'movie') assert.equal(s.saved.m1.t, 550, label);
      else { assert.equal(s.saved.e11.t, 550, label); assert.equal(s.saved.s5.epId, 11, label); }
      assert.equal(s.relays.length, 1, label + ': the next episode never loaded');
    }
  }
});

test('a refused seek keeps a pending resume or restart exactly, however often it fails', () => {
  const resume = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(resume);
  const attempt = resume.P.resumeAttempt;
  resume.v.seekThrows = true;
  resume.restart(); resume.restart();
  assert.equal(resume.P.resumeAttempt, attempt);
  assert.equal(resume.P.restartAttempt, null);
  resume.advance(300);
  assert.equal(resume.P.resumeAttempt, null, 'the resume verifies as usual');

  const again = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(again);
  again.advance(301);
  again.v.ignoreSeeks = true;
  again.restart();                      // restart pending at zero, not yet seen
  const pending = again.P.restartAttempt;
  again.v.seekThrows = true;
  again.time = 305;
  again.restart(); again.restart();
  assert.equal(again.P.restartAttempt, pending);
  assert.equal(pending.target, 0);
  assert.equal(pending.from, 301.5, 'never rebased to the later clock');
  again.advance(305);
  assert.equal(again.P.restartAttempt, pending, 'old playback is never the beginning');
  again.App.screens.player.leave();
  assert.deepEqual(again.writes, []);
  assert.equal(again.saved.m1.t, 300);
});

test('a restart to zero needs the clock to go back from any positive position; an exact zero start needs none', () => {
  const start = (s, at) => {
    s.App.__test.load({kind:'movie', id:1, title:'Fixture', ext:'mp4', resume:false});
    s.ready(); s.fire('loadedmetadata');
    s.time = at; s.fire('timeupdate');   // a single sample: unverified
  };
  // Ignored from 0.4: the old clock reaches 0.65 and 0.9 with matching elapsed time.
  const ignored = setup({progress:{m1:{t:300, dur:600}}});
  start(ignored, 0.4);
  ignored.v.ignoreSeeks = true;
  ignored.restart();
  ignored.fire('seeked');
  ignored.wait(0.25); ignored.time = 0.65; ignored.fire('timeupdate');
  ignored.wait(0.25); ignored.time = 0.9; ignored.fire('timeupdate');
  ignored.App.screens.player.leave();
  assert.deepEqual(ignored.writes, []);
  assert.equal(ignored.saved.m1.t, 300);
  assert.equal(ignored.App.movieWorkedOrder({id:1}), 0);
  // The same seek taking effect: the clock reads zero right after it.
  const done = setup({progress:{m1:{t:300, dur:600}}});
  start(done, 0.4);
  done.restart();
  done.advance(0);
  assert.equal(done.P.restartAttempt, null);
  assert.ok(done.App.movieWorkedOrder({id:1}) > 0);
  // From 0.05, the clock going back is still required.
  const tiny = setup({progress:{m1:{t:300, dur:600}}});
  start(tiny, 0.05);
  tiny.v.ignoreSeeks = true;
  tiny.restart();
  tiny.advance(0.3);
  assert.ok(tiny.P.restartAttempt);
  // Exactly at zero there is nothing to go back from.
  const zero = setup({progress:{m1:{t:300, dur:600}}});
  start(zero, 0);
  zero.v.ignoreSeeks = true;
  zero.restart();
  zero.advance(0.1);
  assert.equal(zero.P.restartAttempt, null);
  // Evidence from a timeupdate alone, without readback or seeked.
  const late = setup({progress:{m1:{t:300, dur:600}}});
  start(late, 3);
  late.v.ignoreSeeks = true;
  late.restart();
  late.v.ignoreSeeks = false;
  late.wait(0.2); late.time = 0.2; late.fire('timeupdate');
  late.wait(0.4); late.time = 0.6; late.fire('timeupdate');
  assert.equal(late.P.restartAttempt, null);
});

test('a pending resume is abandoned without saving, its relay report is ignored and the alternate stays remembered', () => {
  const storage = {velvo_resume_account_scope:'fixture-scope-0001',
    velvo_resume_sources_p1:{scope:'fixture-scope-0001', entries:{m1:{id:2, ext:'mp4', year:2020}}}};
  const s = setup({progress:{m1:{t:300, dur:600}}, storage});
  s.App.findResumeCopies = () => { throw Error('a restart must not offer other copies'); };
  startMovie(s);
  assert.equal(s.relays[0].url, 'movie-2');
  assert.equal(s.P.sourceItem.id, 2);
  s.restart();
  assert.equal(s.P.resumeAttempt, null);
  assert.equal(s.time, 0);
  assert.deepEqual(s.writes, []);
  s.relays[0].invalid(300);
  assert.equal(count(s.calls, 'back'), 0);
  // A reload's metadata no longer seeks to the abandoned target.
  s.fire('loadedmetadata');
  assert.equal(s.time, 0);
  s.save(false);
  assert.deepEqual(s.writes, []);
  s.advance(0.2);
  s.save(false);
  assert.deepEqual(s.writes, [['m1', 0.7]]);
  assert.deepEqual(s.store.velvo_resume_sources_p1.entries.m1, {id:2, ext:'mp4', year:2020});
});

test('a restart before metadata starts the stream at zero instead of the saved target', () => {
  const s = setup({progress:{m1:{t:300, dur:600}}});
  s.App.__test.load({kind:'movie', id:1, title:'Fixture', year:'2020', ext:'mp4', resume:true});
  s.v.duration = NaN;
  s.restart();
  assert.equal(s.calls.filter(([name]) => name === 'seek').length, 0);
  s.v.duration = 600;
  s.ready();
  s.fire('loadedmetadata');
  assert.equal(s.time, 0);
  s.save(false);
  assert.deepEqual(s.writes, []);
  // The fresh media's first position is the evidence; sparse samples then move.
  s.fire('playing');
  s.wait(2.1); s.time = 2.1; s.fire('timeupdate');
  s.wait(2); s.time = 4.1; s.fire('timeupdate');
  assert.equal(s.P.restartAttempt, null);
  s.save(false);
  assert.deepEqual(s.writes, [['m1', 4.1]]);
});

test('a reconnect during a restart reloads at the beginning and keeps the saved place until it advances', () => {
  const s = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(s);
  s.advance(301);
  s.restart();
  const kept = s.writes.length;
  s.wait(30);                            // the reload comes long after the restart
  s.v.error = {code:2};
  s.time = 0.1;
  s.fire('error');
  assert.equal(s.P.recovery.position, 0);
  s.runTimers();
  s.v.error = null;
  s.time = 0;
  s.fire('loadedmetadata');
  assert.equal(s.time, 0, 'the reload does not return to the saved place');
  s.fire('playing');
  s.save(false); s.save(true);
  assert.equal(s.writes.length, kept);
  s.advance(10);                         // too far for the time since the reload
  assert.ok(s.P.restartAttempt);
  s.advance(0.3);
  s.save(false);
  assert.deepEqual(s.writes.at(-1), ['m1', 0.8]);
});

test('a restart while a reconnect waits or has given up continues that reconnect at zero', () => {
  const s = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(s);
  s.advance(301);
  s.v.error = {code:2};
  s.fire('error');                       // first retry scheduled at the current position
  assert.ok(s.P.recovery.position > 300);
  s.restart();
  assert.equal(s.P.recovery.position, 0);
  assert.equal(s.calls.filter(([name]) => name === 'seek').length, 1, 'no seek on an element waiting to reload');
  s.runTimers();
  s.v.error = null;
  s.fire('loadedmetadata');
  assert.equal(s.time, 0);
  assert.equal(s.calls.filter(([name]) => name === 'seek').length, 1, 'the reload starts at zero');

  // After the retries give up, a restart reconnects once more at zero.
  const gaveUp = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(gaveUp);
  gaveUp.advance(301);
  for (let i = 0; i < 3; i++) { gaveUp.v.error = {code:2}; gaveUp.fire('error'); gaveUp.runTimers(); }
  assert.ok(gaveUp.toasts.length > 0);
  const loads = count(gaveUp.calls, 'load'), written = gaveUp.writes.length;
  gaveUp.restart();
  assert.equal(gaveUp.P.recovery.position, 0);
  gaveUp.runTimers();
  assert.equal(count(gaveUp.calls, 'load'), loads + 1);
  gaveUp.v.error = null;
  gaveUp.fire('loadedmetadata');
  assert.equal(gaveUp.time, 0);
  gaveUp.App.screens.player.leave();
  assert.equal(gaveUp.writes.length, written);
});

test('a destination confirmed during a restart becomes the place to verify', () => {
  const s = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(s);
  s.advance(301);
  s.restart();
  let pending = true;
  s.P.scrub = {pending:() => pending, destination:() => 120, origin:() => 0, reset() { pending = false; },
    finish() { pending = false; s.time = 120; }, cancel() { pending = false; }};
  s.App.KEY = {ENTER:13, BACK:461, ESC:27, STOP:413, PLAY:415, PAUSE:19, PLAYPAUSE:10252, RW:412, FF:417, LEFT:37, RIGHT:39};
  s.wait(30);                            // long after the restart
  s.App.screens.player.onKey(13, {});
  assert.equal(s.P.restartAttempt.target, 120);
  s.advance(121.4);                      // too far for the time since this seek
  assert.ok(s.P.restartAttempt);
  s.advance(1);                          // a stale sample near zero no longer counts
  s.save(false);
  assert.equal(s.P.restartAttempt && s.P.restartAttempt.target, 120);
  s.advance(121);
  s.save(false);
  assert.deepEqual(s.writes.at(-1), ['m1', 121.5]);
});

test('restarting an episode during the next-episode countdown cancels it, even after a quick restart', () => {
  for (const quick of [false, true]) {
    const s = setup({progress:{e11:{t:500, dur:600}}});
    s.P.queue = [{id:11, season:1, num:1, title:'One', ext:'mp4'}, {id:12, season:1, num:2, title:'Two', ext:'mp4'}];
    s.P.qi = 0;
    s.App.__test.load({kind:'series', id:11, seriesId:5, season:1, epNum:1, epTitle:'One', ext:'mp4', title:'Show', resume:true});
    s.ready();
    s.fire('loadedmetadata');
    s.advance(501);
    s.time = 600;
    s.fire('ended');
    assert.equal(s.saved.s5.epId, 12, 'the finished episode points the show at the next one');
    assert.equal(Array.from(s.timers.values()).filter(entry => entry.delay === 2500).length, 1);
    s.restart();
    assert.equal(s.time, 0);
    if (quick) s.advance(0.1);
    s.runTimers();
    assert.equal(s.relays.length, 1, 'the next episode never loaded');
    assert.equal(s.P.item.id, 11);
    assert.equal(s.P.qi, 0);
    if (!quick) s.advance(0.1);
    s.save(false);
    assert.equal(s.saved.s5.epId, 11, 'once restarted the show resumes this episode');
    assert.equal(s.saved.e11.t, 0.6);
  }
});

test('a restart pressed during the countdown cancels it even when the seek is refused', () => {
  const s = setup({progress:{e11:{t:500, dur:600}}});
  s.P.queue = [{id:11, season:1, num:1, title:'One', ext:'mp4'}, {id:12, season:1, num:2, title:'Two', ext:'mp4'}];
  s.P.qi = 0;
  s.App.__test.load({kind:'series', id:11, seriesId:5, season:1, epNum:1, epTitle:'One', ext:'mp4', title:'Show', resume:true});
  s.ready(); s.fire('loadedmetadata');
  s.advance(501);
  s.time = 600; s.fire('ended');
  assert.equal(Array.from(s.timers.values()).filter(entry => entry.delay === 2500).length, 1);
  s.v.seekThrows = true;
  assert.equal(s.restart(), false);
  s.runTimers();
  assert.equal(s.relays.length, 1, 'the next episode never loaded');
  assert.equal(s.P.item.id, 11);
});

test('the next-episode countdown still plays the next episode without a restart, and leaving cancels it', () => {
  const s = setup();
  s.P.queue = [{id:11, season:1, num:1, title:'One', ext:'mp4'}, {id:12, season:1, num:2, title:'Two', ext:'mp4'}];
  s.P.qi = 0;
  s.App.__test.load({kind:'series', id:11, seriesId:5, season:1, epNum:1, ext:'mp4', title:'Show', resume:true});
  s.ready(); s.fire('loadedmetadata');
  s.advance(1);
  s.time = 600; s.fire('ended');
  s.runTimers();
  assert.equal(s.P.item.id, 12);
  const left = setup();
  left.P.queue = s.P.queue;
  left.P.qi = 0;
  left.App.__test.load({kind:'series', id:11, seriesId:5, season:1, epNum:1, ext:'mp4', title:'Show', resume:true});
  left.ready(); left.fire('loadedmetadata'); left.advance(1);
  left.time = 600; left.fire('ended');
  left.App.screens.player.leave();
  assert.equal(left.timers.size, 0);
});

test('live channels have no restart, and a suspended player ignores it', () => {
  const s = setup();
  s.App.__test.load({kind:'live', id:3, title:'Channel'});
  assert.equal(s.restart(), false);
  const sheet = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(sheet);
  sheet.P.suspended = true;
  assert.equal(sheet.restart(), false);
  assert.equal(sheet.time, 300);
});

function renderPlayer(item) {
  for (const name of ['play', 'pause', 'load', 'removeAttribute']) {
    if (!Node.prototype[name]) Node.prototype[name] = function () { (this.log || (this.log = [])).push(name); };
  }
  const s = loadApp({scripts:['scrub', 'player']});
  s.A.probe = (url, ext, cb) => { cb({status:'yok', audio:[], subs:[]}); return () => {}; };
  s.A.progress = {get() { return {t:300, dur:600}; }, put() {}};
  s.R.go('player', {item});
  return s;
}

test('the restart control is reachable by remote and pointer for movies and episodes, never for live', () => {
  const movie = renderPlayer({kind:'movie', id:1, title:'Fixture', ext:'mp4', resume:true});
  const button = movie.F.byKey('p-restart');
  assert.ok(button, 'movie has a restart control');
  assert.equal(button.getAttribute('aria-label'), 'Play from beginning');
  const video = movie.body.querySelector('#video');
  Object.defineProperty(video, 'duration', {value:600, configurable:true});
  video.readyState = 4;
  video.currentTime = 250;
  movie.press('RIGHT');                 // first key shows the controls
  movie.F.set(button);
  movie.press('ENTER');
  assert.equal(video.currentTime, 0);
  video.currentTime = 40;
  movie.pointer.click(button);
  assert.equal(video.currentTime, 0);
  const episode = renderPlayer({kind:'series', id:11, seriesId:5, title:'Show', ext:'mp4', resume:true});
  assert.ok(episode.F.byKey('p-restart'));
  const live = renderPlayer({kind:'live', id:3, title:'Channel'});
  assert.equal(live.F.byKey('p-restart'), null);
});

function unverifiedStart(s, at) {
  s.App.__test.load({kind:'movie', id:1, title:'Fixture', ext:'mp4', resume:false});
  s.ready(); s.fire('loadedmetadata');
  s.time = at; s.fire('timeupdate');     // a single sample: unverified
}

// Stops playback for a while: a pause, buffering announced by waiting, or a
// stall seen only as an unusable reading.
function interrupt(s, kind, seconds) {
  if (kind === 'pause') { s.v.paused = true; s.fire('pause'); }
  else if (kind === 'waiting') { s.v.readyState = 2; s.fire('waiting'); }
  else { s.v.readyState = 2; s.fire('timeupdate'); }
  s.wait(seconds);
  if (kind === 'pause') { s.v.paused = false; s.fire('play'); }
  else s.v.readyState = 4;
  s.fire('playing');
}

test('time spent paused or buffering never makes room for the old clock after a reading of zero', () => {
  for (const from of [0.4, 1, 8.5]) {
    for (const kind of ['pause', 'waiting', 'stall']) {
      const s = setup({progress:{m1:{t:300, dur:600}}});
      unverifiedStart(s, from);
      s.restart();
      assert.equal(s.time, 0, 'read back as zero');
      s.time = from;                     // the old clock was never left
      interrupt(s, kind, 10);
      for (let i = 1; i <= 8; i++) { s.wait(0.25); s.time = from + i * 0.25; s.fire('timeupdate'); }
      const label = from + ' ' + kind;
      assert.ok(s.P.restartAttempt, label);
      s.save(false); s.App.screens.player.leave();
      assert.deepEqual(s.writes, [], label);
      assert.equal(s.saved.m1.t, 300, label);
      assert.equal(s.App.movieWorkedOrder({id:1}), 0, label);
    }
  }
  // Near the end, with a ten-minute pause.
  const end = setup({progress:{m1:{t:500, dur:600}}});
  unverifiedStart(end, 580);
  end.restart();
  end.time = 580;
  interrupt(end, 'pause', 600);
  for (let i = 1; i <= 8; i++) { end.wait(0.25); end.time = 580 + i * 0.25; end.fire('timeupdate'); }
  assert.ok(end.P.restartAttempt);
  end.fire('ended'); end.App.screens.player.leave();
  assert.deepEqual(end.writes, []);
  assert.equal(end.saved.m1.t, 500);
  assert.equal(end.App.movieWorkedOrder({id:1}), 0);
  // A seek that lands at the wrong place, 5 s from 8.5 s, and plays on there.
  const wrong = setup({progress:{m1:{t:300, dur:600}}});
  unverifiedStart(wrong, 8.5);
  wrong.v.ignoreSeeks = true;
  wrong.restart();
  wrong.wait(5); wrong.time = 5; wrong.fire('timeupdate');
  wrong.wait(0.5); wrong.time = 5.5; wrong.fire('timeupdate');
  assert.ok(wrong.P.restartAttempt);
  // From 0.1 with a transient zero and no pause: the old clock is only 0.1 ahead.
  const tiny = setup({progress:{m1:{t:300, dur:600}}});
  unverifiedStart(tiny, 0.1);
  tiny.restart();
  assert.equal(tiny.time, 0);
  for (let i = 1; i <= 8; i++) { tiny.wait(0.25); tiny.time = 0.1 + i * 0.25; tiny.fire('timeupdate'); }
  assert.ok(tiny.P.restartAttempt);
  tiny.App.screens.player.leave();
  assert.deepEqual(tiny.writes, []);
  assert.equal(tiny.App.movieWorkedOrder({id:1}), 0);
});

test('a genuine restart still verifies through pauses, buffering, a cancelled preview and a slow seek', () => {
  const confirmed = () => {
    const s = setup({progress:{m1:{t:300, dur:600}}});
    startMovie(s);
    s.advance(301);
    s.save(false);
    return s;
  };
  for (const kind of ['pause', 'waiting', 'stall']) {
    const s = confirmed();
    s.restart();
    s.wait(0.25); s.time = 0.25; s.fire('timeupdate');
    interrupt(s, kind, 10);
    s.wait(0.25); s.time = 0.5; s.fire('timeupdate');
    s.wait(0.25); s.time = 0.75; s.fire('timeupdate');
    assert.equal(s.P.restartAttempt, null, kind);
    s.save(false);
    assert.deepEqual(s.writes.at(-1), ['m1', 0.75], kind);
  }
  // From 0.1, read back as zero, then genuine playback.
  const tiny = setup({progress:{m1:{t:300, dur:600}}});
  unverifiedStart(tiny, 0.1);
  tiny.restart();
  tiny.wait(0.25); tiny.time = 0.25; tiny.fire('timeupdate');
  tiny.wait(0.25); tiny.time = 0.5; tiny.fire('timeupdate');
  assert.equal(tiny.P.restartAttempt, null);
  assert.ok(tiny.App.movieWorkedOrder({id:1}) > 0);
  // A preview started and cancelled: the paused preview time does not count.
  const preview = confirmed();
  preview.restart();
  preview.wait(0.25); preview.time = 0.25; preview.fire('timeupdate');
  let pending = true;
  preview.P.scrub = {pending:() => pending, destination:() => 200, origin:() => 0.25, reset() { pending = false; }, finish() {}, cancel() {}};
  preview.v.paused = true; preview.fire('pause');
  preview.time = 200; preview.fire('timeupdate');
  preview.wait(10);
  pending = false; preview.time = 0.25; preview.v.paused = false; preview.fire('playing');
  preview.wait(0.25); preview.time = 0.5; preview.fire('timeupdate');
  preview.wait(0.25); preview.time = 0.75; preview.fire('timeupdate');
  assert.equal(preview.P.restartAttempt, null);
  // A late seek report: unchanged right after it, seeked and the first reading at 2.1 s, then 4.1 s.
  const slow = confirmed();
  slow.v.ignoreSeeks = true;
  slow.restart();
  slow.v.ignoreSeeks = false;
  assert.equal(slow.time, 301.5);
  slow.wait(2.1); slow.time = 2.1; slow.fire('seeked'); slow.fire('timeupdate');
  assert.ok(slow.P.restartAttempt, 'one reading is not movement');
  slow.wait(2); slow.time = 4.1; slow.fire('timeupdate');
  assert.equal(slow.P.restartAttempt, null);
  slow.save(false);
  assert.deepEqual(slow.writes.at(-1), ['m1', 4.1]);
  // A seek that really takes 2.1 s: seeking, then seeked at zero, then sparse readings.
  const seeking = confirmed();
  seeking.v.ignoreSeeks = true;
  seeking.restart();
  seeking.v.ignoreSeeks = false;
  seeking.v.seeking = true; seeking.fire('seeking');
  seeking.wait(2.1); seeking.v.seeking = false; seeking.time = 0; seeking.fire('seeked');
  seeking.wait(2); seeking.time = 2; seeking.fire('timeupdate');
  seeking.wait(2); seeking.time = 4; seeking.fire('timeupdate');
  assert.equal(seeking.P.restartAttempt, null);
  // The same readings after a ten-second pause are too far for the active time.
  const paused = confirmed();
  paused.v.ignoreSeeks = true;
  paused.restart();
  paused.v.ignoreSeeks = false;
  interrupt(paused, 'pause', 10);
  paused.wait(0.5); paused.time = 2.1; paused.fire('seeked'); paused.fire('timeupdate');
  paused.wait(0.25); paused.time = 2.35; paused.fire('timeupdate');
  assert.ok(paused.P.restartAttempt);
});

test('active time does not run while paused, unready, seeking or after a refused play', () => {
  const stale = (s, from) => {
    for (let i = 1; i <= 8; i++) { s.wait(0.25); s.time = from + i * 0.25; s.fire('timeupdate'); }
  };
  const resume = s => { s.v.paused = false; s.v.readyState = 4; s.fire('play'); s.fire('playing'); };
  const cases = {
    // Paused before the press, play() throws: no new pause event.
    thrown(s) { s.v.paused = true; s.fire('pause'); s.v.play = function () { throw Error('play refused'); }; s.restart(); },
    // play() rejects later, leaving the element paused without a pause event.
    rejected(s) {
      let reject;
      s.v.playResult = {catch(fn) { reject = fn; }};
      s.restart();
      s.v.paused = true; reject();
    },
    // Paused before the press and not ready after it.
    unready(s) { s.v.paused = true; s.fire('pause'); s.v.readyState = 2; s.restart(); s.v.paused = true; },
    // A seek reported by seeking, with no waiting.
    seeking(s) { s.restart(); s.v.seeking = true; s.fire('seeking'); }
  };
  for (const name of Object.keys(cases)) {
    const s = setup({progress:{m1:{t:300, dur:600}}});
    unverifiedStart(s, 8.5);
    cases[name](s);
    s.wait(10);
    if (name === 'seeking') { s.v.seeking = false; s.time = 8.5; s.fire('seeked'); }
    else { s.time = 8.5; resume(s); }
    stale(s, 8.5);
    assert.ok(s.P.restartAttempt, name);
    s.save(false); s.App.screens.player.leave();
    assert.deepEqual(s.writes, [], name);
    assert.equal(s.saved.m1.t, 300, name);
    assert.equal(s.App.movieWorkedOrder({id:1}), 0, name);
  }
  // An ordinary native seek from a paused player still verifies, with or without playing.
  for (const playing of [false, true]) {
    const s = setup({progress:{m1:{t:300, dur:600}}});
    startMovie(s);
    s.advance(301);
    s.v.paused = true; s.fire('pause');
    s.v.ignoreSeeks = true;
    s.restart();                         // play() succeeds; the seek is reported later
    s.v.ignoreSeeks = false;
    s.v.seeking = true; s.fire('seeking');
    s.wait(0.3); s.v.seeking = false; s.time = 0; s.fire('seeked');
    if (playing) s.fire('playing');
    s.wait(0.25); s.time = 0.25; s.fire('timeupdate');
    s.wait(0.25); s.time = 0.5; s.fire('timeupdate');
    assert.equal(s.P.restartAttempt, null, 'playing ' + playing);
  }
});

test('pressing again before a restart is verified keeps its origin', () => {
  // From 0.1, each press briefly reads zero (or a little more), then the old clock runs on.
  for (const second of [0, 0.03]) {
    const s = setup({progress:{m1:{t:300, dur:600}}});
    unverifiedStart(s, 0.1);
    s.restart();
    s.time = second;
    s.restart();
    assert.equal(s.P.restartAttempt.from, second || 0.1, 'the positive start nearest zero');
    s.time = 0.1;
    s.wait(0.25); s.time = 0.35; s.fire('timeupdate');
    s.wait(0.25); s.time = 0.6; s.fire('timeupdate');
    assert.ok(s.P.restartAttempt, 'second reading ' + second);
    s.App.screens.player.leave();
    assert.deepEqual(s.writes, []);
    assert.equal(s.App.movieWorkedOrder({id:1}), 0);
  }
  // From exactly zero, the clock reaches 0.125 unverified, then a second press.
  for (const ignored of [true, false]) {
    const s = setup({progress:{m1:{t:300, dur:600}}});
    unverifiedStart(s, 0);
    s.restart();
    s.wait(0.125); s.time = 0.125; s.fire('timeupdate');
    assert.ok(s.P.restartAttempt);
    s.v.ignoreSeeks = ignored;
    s.restart();
    assert.equal(s.P.restartAttempt.from, 0.125);
    if (ignored) {
      s.wait(0.25); s.time = 0.375; s.fire('timeupdate');
      s.wait(0.25); s.time = 0.625; s.fire('timeupdate');
      assert.ok(s.P.restartAttempt);
      s.App.screens.player.leave();
      assert.deepEqual(s.writes, []);
      assert.equal(s.saved.m1.t, 300);
      assert.equal(s.App.movieWorkedOrder({id:1}), 0);
    } else {
      s.wait(0.25); s.time = 0.25; s.fire('timeupdate');
      s.wait(0.25); s.time = 0.5; s.fire('timeupdate');
      assert.equal(s.P.restartAttempt, null);
      assert.ok(s.App.movieWorkedOrder({id:1}) > 0);
    }
  }
  // A large positive start, then a smaller one, and the second seek ignored.
  const smaller = setup({progress:{m1:{t:300, dur:600}}});
  unverifiedStart(smaller, 8.5);
  smaller.v.ignoreSeeks = true;
  smaller.restart();
  smaller.time = 2;
  smaller.restart();
  assert.equal(smaller.P.restartAttempt.from, 2);
  smaller.restart();                     // a zero-free third press keeps it
  assert.equal(smaller.P.restartAttempt.from, 2);
  for (let i = 1; i <= 8; i++) { smaller.wait(0.25); smaller.time = 2 + i * 0.25; smaller.fire('timeupdate'); }
  assert.ok(smaller.P.restartAttempt);
  smaller.App.screens.player.leave();
  assert.deepEqual(smaller.writes, []);
  assert.equal(smaller.App.movieWorkedOrder({id:1}), 0);
  // A genuine seek after two presses still verifies.
  const twice = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(twice);
  twice.advance(301);
  twice.restart(); twice.restart();
  twice.wait(0.25); twice.time = 0.25; twice.fire('timeupdate');
  twice.wait(0.25); twice.time = 0.5; twice.fire('timeupdate');
  assert.equal(twice.P.restartAttempt, null);
  // A retry after an ignored seek works once the seek takes effect.
  const retry = setup({progress:{m1:{t:300, dur:600}}});
  unverifiedStart(retry, 8.5);
  retry.v.ignoreSeeks = true;
  retry.restart();
  for (let i = 1; i <= 4; i++) { retry.wait(0.25); retry.time = 8.5 + i * 0.25; retry.fire('timeupdate'); }
  assert.ok(retry.P.restartAttempt);
  retry.v.ignoreSeeks = false;
  retry.restart();
  retry.wait(0.25); retry.time = 0.25; retry.fire('timeupdate');
  retry.wait(0.25); retry.time = 0.5; retry.fire('timeupdate');
  assert.equal(retry.P.restartAttempt, null);
  assert.ok(retry.App.movieWorkedOrder({id:1}) > 0);
});

const alternateStore = () => ({velvo_resume_account_scope:'fixture-scope-0001',
  velvo_resume_sources_p1:{scope:'fixture-scope-0001', entries:{m1:{id:2, ext:'mp4', year:2020}}}});
const startEpisode = (s, fields = {}) => {
  s.App.__test.load(Object.assign({kind:'series', id:11, seriesId:5, season:1, epNum:1, ext:'mp4', title:'Show', resume:false}, fields));
  s.ready(); s.fire('loadedmetadata');
};

test('a start from the beginning that is left, buffers or fails before it advances keeps the saved place and alternate', () => {
  const interruptions = {
    exit() {},
    sample(s) { s.time = 0.1; s.fire('timeupdate'); },
    playing(s) { s.fire('playing'); s.fire('seeked'); },
    buffering(s) { s.time = 0.1; s.fire('timeupdate'); interrupt(s, 'waiting', 10); s.time = 0.2; s.fire('timeupdate'); },
    paused(s) { s.v.paused = true; s.fire('pause'); s.time = 5; s.fire('timeupdate'); },
    seek(s) { s.fire('seeking'); s.v.seeking = true; s.time = 580; s.fire('timeupdate'); },
    ended(s) { s.time = 600; s.fire('ended'); },
    error(s) { s.v.error = {code:2}; s.fire('error'); s.runTimers(); s.v.error = null; s.fire('loadedmetadata'); s.fire('playing'); s.fire('timeupdate'); }
  };
  for (const name of Object.keys(interruptions)) {
    for (const pickedCopy of [true, undefined]) {
      const s = setup({progress:{m1:{t:300, dur:600}}, storage:alternateStore()});
      startMovie(s, {resume:false, pickedCopy});
      assert.equal(s.relays[0].url, 'movie-1');
      interruptions[name](s);
      s.save(false); s.App.screens.player.leave();
      assert.deepEqual(s.writes, [], name);
      assert.equal(s.saved.m1.t, 300, name);
      assert.equal(s.App.movieWorkedOrder({id:1}), 0, name);
      assert.equal(s.store.velvo_resume_sources_p1.entries.m1.id, 2, name);
      assert.equal(s.App.resumeMovieSource({id:1, year:'2020'}).id, 2, name);
    }
    const show = setup({progress:{e11:{t:300, dur:600}, s5:{type:'series', id:5, epId:11, t:300, dur:600}}});
    startEpisode(show);
    interruptions[name](show);
    show.save(false); show.App.screens.player.leave();
    assert.deepEqual(show.writes, [], 'episode ' + name);
  }
});

test('a start that advances saves as usual; a plain one then gives up the alternate, a chosen copy keeps it', () => {
  for (const pickedCopy of [true, undefined]) {
    const s = setup({progress:{m1:{t:300, dur:600}}, storage:alternateStore()});
    startMovie(s, {resume:false, pickedCopy});
    interrupt(s, 'waiting', 10);
    s.advance(0);
    s.save(false);
    assert.deepEqual(s.writes, [['m1', 0.5]]);
    assert.equal(!!s.store.velvo_resume_sources_p1.entries.m1, !!pickedCopy);
    s.App.screens.player.leave();
    assert.deepEqual(s.writes.at(-1), ['m1', 0.5]);
  }
  // Play from beginning taking over an unverified plain start, twice.
  const s = setup({progress:{m1:{t:300, dur:600}}, storage:alternateStore()});
  startMovie(s, {resume:false});
  s.time = 0.1; s.fire('timeupdate');
  s.restart(); s.restart();
  assert.equal(s.store.velvo_resume_sources_p1.entries.m1.id, 2);
  s.advance(0);
  assert.equal(s.P.restartAttempt, null);
  assert.equal(s.store.velvo_resume_sources_p1.entries.m1, undefined);
  // A next episode opened from the queue and left at once keeps the show where it was.
  const queue = setup();
  queue.P.queue = [{id:11, season:1, num:1, title:'One', ext:'mp4'}, {id:12, season:1, num:2, title:'Two', ext:'mp4'}];
  queue.P.qi = 0;
  startEpisode(queue);
  queue.advance(100);
  queue.App.__test.playQueue(1);
  queue.ready(); queue.fire('loadedmetadata');
  const written = queue.writes.length;
  queue.App.screens.player.leave();
  assert.equal(queue.writes.length, written);
  assert.equal(queue.saved.s5.epId, 11);
  assert.equal(queue.saved.e11.t, 100.5);
});

test('a restart that replaces a pending resume records the decoded size of the playing source and nothing else', () => {
  const s = setup({progress:{m1:{t:300, dur:600}}, storage:alternateStore()});
  startMovie(s);
  assert.equal(s.P.sourceItem.id, 2);
  s.v.videoWidth = 1920; s.v.videoHeight = 1080;
  s.restart();
  assert.equal(s.App.movieWorkedVideo({id:2}), null, 'not before the restart is verified');
  s.advance(0);
  assert.equal(s.P.restartAttempt, null);
  assert.deepEqual({...s.App.movieWorkedVideo({id:2})}, {width:1920, height:1080});
  assert.equal(s.App.movieWorkedVideo({id:1}), null);
  assert.equal(s.App.movieWorkedOrder({id:2}), 0, 'not last worked');
  assert.deepEqual(s.store.velvo_resume_sources_p1.entries, {m1:{id:2, ext:'mp4', year:2020}}, 'the preference is unchanged');
  const show = setup({progress:{e11:{t:300, dur:600}}});
  startEpisode(show, {resume:true});
  show.v.videoWidth = 1280; show.v.videoHeight = 720;
  show.restart(); show.advance(0);
  assert.deepEqual(JSON.parse(JSON.stringify(show.App.seriesWorkedVideo({id:5}))), {11:{width:1280, height:720}});
  assert.equal(show.App.seriesWorkedOrder({id:5}), 0);
});

test('a size reported after the clock was verified is read from later advancing playback of the same source only', () => {
  const s = setup({progress:{m1:{t:300, dur:600}}});
  startMovie(s);
  s.advance(301);
  const order = s.App.movieWorkedOrder({id:1});
  assert.ok(order > 0);
  assert.equal(s.App.movieWorkedVideo({id:1}), null);
  s.v.videoWidth = 1920; s.v.videoHeight = 1080;
  s.v.seeking = true; s.fire('timeupdate');
  assert.equal(s.App.movieWorkedVideo({id:1}), null, 'not while seeking');
  s.v.seeking = false; s.fire('timeupdate');
  assert.deepEqual({...s.App.movieWorkedVideo({id:1})}, {width:1920, height:1080});
  assert.equal(s.App.movieWorkedOrder({id:1}), order);
  // Never carried over to the next title, or to a profile switched to meanwhile.
  const next = setup();
  startMovie(next, {resume:false});
  next.advance(0);
  next.App.__test.load({kind:'movie', id:3, title:'Other', ext:'mp4', resume:false});
  next.ready(); next.v.videoWidth = 1920; next.v.videoHeight = 1080; next.time = 0; next.fire('timeupdate');
  assert.equal(next.App.movieWorkedVideo({id:1}), null);
  assert.equal(next.App.movieWorkedVideo({id:3}), null);
  const other = setup();
  startMovie(other, {resume:false});
  other.advance(0);
  other.App.profileId = 'p2';
  other.v.videoWidth = 1920; other.v.videoHeight = 1080; other.fire('timeupdate');
  assert.equal(other.App.movieWorkedVideo({id:1}), null);
});

test('an episode that ends before its start is verified saves nothing and never starts the next one', () => {
  const s = setup({progress:{e11:{t:300, dur:600}}});
  s.P.queue = [{id:11, season:1, num:1, title:'One', ext:'mp4'}, {id:12, season:1, num:2, title:'Two', ext:'mp4'}];
  s.P.qi = 0;
  startEpisode(s);
  s.time = 0.1; s.fire('timeupdate');
  s.time = 600; s.fire('ended');
  assert.equal(s.P.nextTimer, null);
  s.runTimers();
  assert.equal(s.P.item.id, 11);
  assert.equal(s.relays.length, 1);
  assert.deepEqual(s.writes, []);
  assert.equal(count(s.calls, 'back'), 0);
  // Once it has advanced the countdown runs as usual.
  s.advance(0);
  s.time = 600; s.fire('ended');
  assert.ok(s.P.nextTimer);
  s.runTimers();
  assert.equal(s.P.item.id, 12);
  // The last episode or a movie does not leave the player either.
  const movie = setup();
  startMovie(movie, {resume:false});
  movie.fire('ended');
  assert.equal(count(movie.calls, 'back'), 0);
  movie.advance(0); movie.fire('ended');
  assert.equal(count(movie.calls, 'back'), 1);
});

test('playback never touches another profile or account that became active meanwhile', () => {
  const queue = [{id:11, season:1, num:1, title:'One', ext:'mp4'}, {id:12, season:1, num:2, title:'Two', ext:'mp4'}];
  const switches = {
    profile(s) { s.App.profileId = 'p2'; },
    account(s) { s.App.creds = {...account, user:'another-user'}; s.store.iptv_creds = {...s.App.creds}; }
  };
  const verify = s => s.advance(s.P.item.resume ? 301 : 0);
  // prepare runs for the owner, late after the switch.
  const cases = {
    'plain start':{late:verify},
    resume:{item:{resume:true}, late:verify},
    'chosen copy resume':{item:{resume:true, pickedCopy:true}, late:verify},
    restart:{prepare(s) { s.restart(); }, late:verify},
    verified:{prepare:verify, late:verify},
    ended:{prepare:verify, late(s) { s.time = 600; s.fire('ended'); }},
    'invalid resume':{item:{resume:true}, late(s) { s.relays[0].invalid(300); }},
    'invalid chosen copy':{item:{resume:true, pickedCopy:true}, late(s) { s.relays[0].invalid(300); }},
    'invalid episode':{series:true, item:{resume:true}, late(s) { s.relays[0].invalid(300); }},
    'other runtime':{item:{resume:true}, late(s) { s.v.duration = 6000; s.fire('loadedmetadata'); }},
    'unavailable copy':{item:{resume:true}, late(s) { s.P.usingRelay = false; s.v.error = {code:4}; s.fire('error'); }},
    recovery:{prepare:verify, late(s) { s.v.error = {code:2}; s.fire('error'); s.runTimers(); s.v.error = null; s.fire('loadedmetadata'); s.advance(1); }},
    'pending recovery':{prepare(s) { verify(s); s.v.error = {code:2}; s.fire('error'); }, late() {}, loads:0},
    'episode start':{series:true, late:verify},
    'episode ended':{series:true, prepare:verify, late(s) { s.time = 600; s.fire('ended'); }},
    'episode countdown':{series:true, prepare(s) { verify(s); s.time = 600; s.fire('ended'); }, late() {}},
    'next episode pressed':{series:true, prepare:verify, late(s) { s.App.__test.playQueue(1); }}
  };
  for (const change of Object.keys(switches)) for (const name of Object.keys(cases)) {
    const {series, item = {}, prepare, late, loads} = cases[name], label = change + ', ' + name;
    const s = setup({progress:{m1:{t:300, dur:600}, e11:{t:300, dur:600}}, storage:alternateStore()});
    let searched = 0;
    s.App.findResumeCopies = () => { searched++; };
    s.App.sizeIdentity = () => ({title:'', year:'', imdb:'', key:'k', imdbKey:''});
    s.v.videoWidth = 1920; s.v.videoHeight = 1080;
    if (series) { s.P.queue = queue; s.P.qi = 0; startEpisode(s, item); }
    else startMovie(s, Object.assign({resume:false}, item));
    if (prepare) prepare(s);
    switches[change](s);
    // What the new owner has when it takes over.
    s.store.velvo_resume_sources_p2 = {scope:'fixture-scope-0001', entries:{m1:{id:2, ext:'mp4', year:2020}}};
    s.store.velvo_decoded_sizes_p2 = {v:1, scope:'fixture-scope-0001', entries:{m1:[1280, 720, 'mp4', 'k', ''], m2:[1280, 720, 'mp4', 'k', '']}};
    const stored = JSON.stringify(s.store), written = s.writes.length, relays = s.relays.length, loaded = count(s.calls, 'load');
    late(s);
    s.runTimers();
    if (loads != null) assert.equal(count(s.calls, 'load') - loaded, loads, label);
    s.save(false);
    assert.equal(s.relays.length, relays, label + ': nothing else is opened');
    assert.equal(count(s.calls, 'back'), 0, label);
    s.App.screens.player.leave();
    assert.equal(s.writes.length, written, label + ': progress');
    assert.equal(JSON.stringify(s.store), stored, label + ': storage');
    assert.equal(searched, 0, label + ': copies');
    assert.equal(s.App.movieWorkedOrder({id:1}) + s.App.movieWorkedOrder({id:2}) + s.App.seriesWorkedOrder({id:5}), 0, label);
    assert.equal(s.App.movieWorkedVideo({id:1}) || s.App.movieWorkedVideo({id:2}) || s.App.seriesWorkedVideo({id:5}), null, label);
  }
});

test('track choices made for a series are not remembered for another profile', () => {
  const s = setup();
  s.App.pk = name => name + '_' + s.App.profileId;
  startEpisode(s);
  s.advance(0);
  s.App.__test.rememberTracks();
  assert.ok(s.store.sahne_trackmem_p1[5]);
  s.App.profileId = 'p2';
  s.App.__test.rememberTracks();
  assert.equal(s.store.sahne_trackmem_p2, undefined);
});

const ownerSwitches = {
  profile(s) { s.App.profileId = 'p2'; },
  account(s) { s.App.creds = {...account, user:'another-user'}; s.store.iptv_creds = {...s.App.creds}; }
};

test('late probe and relay replies attach, open and scan nothing once another profile or account is active', () => {
  // probed captures the callbacks the player gives A.probe; prepare is only
  // called for likely front-loaded files.
  const begin = (prepared, resume = true) => {
    const s = setup({progress:{m1:{t:300, dur:600}}, storage:alternateStore()}), probed = {scans:0};
    s.App.probe = (url, ext, done, prepare) => {
      Object.assign(probed, {done, prepare:() => prepare('mp4', () => { probed.scans++; })});
      if (prepared) probed.prepare();
      return () => s.calls.push(['cancelProbe']);
    };
    s.App.__test.load({kind:'movie', id:1, title:'Fixture', year:'2020', ext:'mp4', resume});
    return Object.assign(s, {probed});
  };
  const tracks = {status:'tamam', container:'mkv', audio:[], subs:[]};
  // [front-loaded file, before the switch, late reply, whether a relay was open]
  const cases = {
    'fast relay ready':[true, () => {}, s => s.relays[0].ready('local', false, 'mp4', true), true],
    'fast relay refused':[true, () => {}, s => s.relays[0].ready(null), true],
    'broken place reported before readiness':[true, () => {}, s => s.relays[0].invalid(300), true],
    'container found':[false, () => {}, s => assert.equal(s.probed.prepare(), false), false],
    'tracks found':[false, () => {}, s => s.probed.done(tracks), false],
    'no container':[false, () => {}, s => s.probed.done({status:'yok', audio:[], subs:[]}), false],
    'regular relay ready':[false, s => s.probed.done(tracks), s => s.relays[0].ready('local', false, 'mkv'), true]
  };
  for (const change of Object.keys(ownerSwitches)) for (const name of Object.keys(cases)) for (const resume of [true, false]) {
    const [prepared, before, late, relay] = cases[name], label = [change, name, resume].join(', ');
    const s = begin(prepared, resume);
    before(s);
    ownerSwitches[change](s);
    const stored = JSON.stringify(s.store), relays = s.relays.length, plays = count(s.calls, 'play'), loads = count(s.calls, 'load');
    late(s);
    assert.equal(s.v.src, null, label + ': no media');
    assert.equal(count(s.calls, 'play'), plays, label);
    assert.equal(count(s.calls, 'load'), loads, label);
    assert.equal(s.relays.length, relays, label + ': no relay');
    assert.equal(count(s.calls, 'cancelRelay'), relay ? 1 : 0, label + ': the abandoned relay is closed');
    assert.ok(count(s.calls, 'cancelProbe') >= 1, label);
    assert.equal(s.P.readTracks, null, label);
    assert.ok(!(s.P.resumeAttempt && s.P.resumeAttempt.invalid), label);
    // A second late reply and native events change nothing either.
    late(s); s.v.readyState = 4; s.fire('loadedmetadata'); s.advance(301); s.runTimers();
    assert.equal(s.probed.scans, 0, label + ': no delayed scan');
    s.App.screens.player.leave();
    assert.equal(count(s.calls, 'cancelRelay'), relay ? 1 : 0, label);
    assert.equal(s.v.src, null, label);
    assert.deepEqual(s.writes, [], label);
    assert.equal(JSON.stringify(s.store), stored, label);
  }
  // The same replies for the current owner.
  const fast = begin(true);
  fast.relays[0].ready('local', false, 'mp4', true);
  assert.equal(fast.v.src, 'local');
  fast.v.readyState = 4; fast.fire('loadedmetadata');
  assert.equal(fast.probed.scans, 1);
  fast.probed.done(tracks);
  assert.equal(fast.P.probe, tracks);
  const regular = begin(false);
  regular.probed.done(tracks);
  regular.relays[0].ready('local', false, 'mkv');
  assert.equal(regular.v.src, 'local');
  const found = begin(false);
  assert.equal(found.probed.prepare(), true);
  found.relays[0].ready(null);
  assert.equal(found.v.src, 'movie-2');
  for (const s of [fast, regular, found]) assert.equal(count(s.calls, 'cancelRelay'), 0);
});

test('late replies after the media was attached change nothing for another profile or account', () => {
  for (const change of Object.keys(ownerSwitches)) {
    const s = setup({progress:{m1:{t:300, dur:600}}, storage:alternateStore()}), scans = [];
    let done;
    s.App.probe = (url, ext, cb, prepare) => { done = cb; prepare('mp4', () => scans.push(url)); return () => {}; };
    s.App.__test.load({kind:'movie', id:1, title:'Fixture', year:'2020', ext:'mp4', resume:true});
    s.ready();
    ownerSwitches[change](s);
    const calls = JSON.stringify(s.calls);
    s.fire('loadedmetadata');
    done({status:'tamam', container:'mp4', audio:[], subs:[]});
    s.relays[0].invalid(300);
    assert.equal(s.P.probe, null, change);
    assert.equal(s.P.resumeAttempt.invalid, undefined, change);
    assert.deepEqual(scans, [], change);
    assert.equal(JSON.stringify(s.calls), calls, change + ': the attached stream is left alone');
  }
});

test('late subtitle and refused play replies are ignored for another profile or account', () => {
  for (const change of [null].concat(Object.keys(ownerSwitches))) {
    const s = setup(), luna = [];
    s.App.luna = (uri, params, cb) => luna.push({name:uri.split('/').pop(), cb});
    startMovie(s, {resume:false});
    s.advance(0);
    s.P.probe = {audio:[], subs:[{lang:'eng'}]};
    s.App.__test.selectSub(0);
    let reject;
    s.v.playResult = {catch(fn) { reject = fn; }};
    s.restart();
    s.App.controls = null; s.v.paused = true;
    if (change) ownerSwitches[change](s);
    luna[0].cb(null);
    reject();
    assert.deepEqual(luna.map(call => call.name), change ? ['setSubtitleEnable'] : ['setSubtitleEnable', 'selectTrack'], String(change));
    assert.equal(s.App.controls, change ? null : 'p-restart', String(change));
  }
});
