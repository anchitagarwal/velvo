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
    'App.__test={load:load,bindVideo:bindVideo,saveProgress:saveProgress,restart:restartFromBeginning,playQueue:playQueue,rememberTracks:rememberTracks,selectSub:selectSub,P:P,suspend:restartSuspend,active:restartActive};}(App));');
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
    set time(value) { position = value; }, get time() { return position; }, get now() { return wall; },
    setTimer(fn, delay) { timers.set(++clock, {fn, delay}); return clock; },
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

// A movie or a queued episode whose place is saved at 8 s, playing there.
function playingAt(kind, at = 8, resume = 300) {
  const progress = kind === 'movie' ? {m1:{t:resume, dur:600}} :
    {e11:{t:resume, dur:600}, s5:{type:'series', id:5, epId:11, t:resume, dur:600}};
  const s = setup({progress});
  s.v.ended = false;
  if (kind === 'series') {
    s.P.queue = [{id:11, season:1, num:1, title:'One', ext:'mp4'}, {id:12, season:1, num:2, title:'Two', ext:'mp4'}];
    s.P.qi = 0;
  }
  if (kind === 'movie') startMovie(s); else startEpisode(s, {resume:true});
  s.advance(resume + 1);                 // resume verified
  s.time = at;
  s.save(false);
  return s;
}
// Native timeupdates that keep reporting the same position.
function frozen(s, at, readings = 40) {
  for (let i = 0; i < readings; i++) { s.wait(0.25); s.time = at; s.fire('timeupdate'); }
}
const place = (s, kind) => kind === 'movie' ? s.saved.m1.t : s.saved.e11.t;

test('a clock seen standing still earns no time for the old clock to be taken for the restart', () => {
  const holds = {
    // Zero read back, then reported unchanged for ten seconds.
    zero(s) { s.restart(); frozen(s, 0); },
    // The old clock is back but stands still, then runs on.
    old(s) { s.restart(); frozen(s, 0, 1); frozen(s, 8); },
    // No timeupdate at all: the events around buffering show the position.
    waiting(s) { s.restart(); s.wait(10); s.fire('waiting'); s.fire('playing'); },
    playing(s) { s.restart(); s.wait(10); s.fire('playing'); },
    pause(s) { s.restart(); s.wait(10); s.v.paused = true; s.fire('pause'); s.v.paused = false; s.fire('play'); s.fire('playing'); },
    unready(s) { s.restart(); s.wait(10); s.v.readyState = 2; s.fire('timeupdate'); s.v.readyState = 4; s.fire('playing'); },
    // seeked long after the press, without seeking.
    seeked(s) { s.v.ignoreSeeks = true; s.restart(); s.wait(10); s.time = 0; s.fire('seeked'); },
    twice(s) { s.restart(); frozen(s, 0, 20); s.time = 8; s.restart(); frozen(s, 0, 20); },
    // The reload reports zero for a while, then goes on where it was.
    reload(s) {
      s.restart();
      s.v.error = {code:2}; s.fire('error'); s.runTimers(); s.v.error = null;
      s.time = 0; s.fire('loadedmetadata'); s.fire('playing'); frozen(s, 0);
    }
  };
  for (const kind of ['movie', 'series']) {
    for (const name of Object.keys(holds)) {
      const s = playingAt(kind), label = kind + ' ' + name;
      const kept = s.writes.length;
      holds[name](s);
      for (let i = 0; i < 6; i++) s.advance(8 + i);
      s.save(false);
      assert.ok(s.P.restartAttempt, label);
      s.fire('ended'); s.App.screens.player.leave();
      assert.equal(s.writes.length, kept, label);
      assert.equal(place(s, kind), 8, label);
    }
  }
});

test('a genuine restart still verifies after standing still at the beginning or at the old position', () => {
  const starts = {
    steady(s) { frozen(s, 0); for (const t of [0.25, 0.5]) { s.wait(0.25); s.time = t; s.fire('timeupdate'); } },
    sparse(s) { frozen(s, 0); for (const t of [2.1, 4.1]) { s.wait(t === 2.1 ? 2.1 : 2); s.time = t; s.fire('timeupdate'); } },
    // Buffers again at 3 s, short of verification each time it starts.
    midway(s) { s.wait(3); s.time = 3; s.fire('timeupdate'); frozen(s, 3); s.wait(0.25); s.time = 3.25; s.fire('timeupdate'); },
    // A clock reported in whole seconds, or read a little late.
    steps(s) { for (const t of [0, 0, 0, 0, 1, 1, 1, 1, 2]) { s.wait(0.25); s.time = t; s.fire('timeupdate'); } },
    // The seek lands long after the press; until then the old position is frozen or runs on.
    late(s) { frozen(s, 8); s.time = 0; s.fire('seeked'); for (const t of [0.25, 0.5]) { s.wait(0.25); s.time = t; s.fire('timeupdate'); } },
    lateUnannounced(s) {
      for (let t = 8.25; t < 20; t += 0.25) { s.wait(0.25); s.time = t; s.fire('timeupdate'); }
      for (const t of [0.2, 0.45]) { s.wait(0.25); s.time = t; s.fire('timeupdate'); }
    },
    // The old clock shows up once after a reading of zero, then the seek holds.
    flicker(s) {
      s.time = 0; s.fire('timeupdate'); s.wait(0.25); s.time = 8.25; s.fire('timeupdate');
      for (const t of [0, 0.25]) { s.wait(0.25); s.time = t; s.fire('timeupdate'); }
    }
  };
  for (const name of Object.keys(starts)) {
    const s = playingAt('movie');
    s.v.ignoreSeeks = /^late/.test(name);
    s.restart();
    const kept = s.writes.length;
    s.save(false);
    assert.equal(s.writes.length, kept, name);
    starts[name](s);
    assert.equal(s.P.restartAttempt, null, name);
    s.save(false);
    assert.deepEqual(s.writes.at(-1), ['m1', s.time], name);
  }
});

test('an ended event left over from before the restart neither leaves nor starts the next episode', () => {
  for (const kind of ['movie', 'series']) {
    const s = playingAt(kind, 500);
    s.restart();
    s.fire('ended');                     // before the restart is verified
    s.advance(0.1);
    assert.equal(s.P.restartAttempt, null);
    const kept = s.writes.length;
    s.fire('ended');                     // after it, while the element plays on
    assert.equal(count(s.calls, 'back'), 0, kind);
    assert.equal(s.P.nextTimer, null, kind);
    s.runTimers();
    assert.equal(s.relays.length, 1, kind + ': nothing else loaded');
    assert.equal(s.writes.length, kept, kind);
    // The real end still counts.
    s.v.ended = true; s.time = 600; s.fire('ended');
    if (kind === 'movie') { assert.equal(count(s.calls, 'back'), 1); continue; }
    assert.equal(s.saved.s5.epId, 12);
    s.runTimers();
    assert.equal(s.P.item.id, 12);
  }
});

test('an ended event during the countdown restart is ignored, and exit stops everything', () => {
  const s = playingAt('series', 599);
  s.v.ended = true; s.time = 600; s.fire('ended');
  assert.ok(s.P.nextTimer);
  s.restart();
  s.v.ended = false;
  s.advance(0.1);
  s.fire('ended');
  s.runTimers();
  assert.equal(s.P.item.id, 11);
  const left = playingAt('series');
  left.restart(); frozen(left, 0);
  left.App.screens.player.leave();
  const kept = left.writes.length;
  left.v.ended = true;
  for (const name of ['seeked', 'playing', 'timeupdate', 'waiting', 'pause', 'ended']) left.fire(name);
  left.runTimers();
  assert.equal(left.writes.length, kept);
  assert.equal(left.relays.length, 1);
  // Opened again, it resumes at the kept place.
  assert.equal(left.saved.e11.t, 8);
});

// One interrupted connection, reconnected and playing again.
function reconnect(s) {
  s.v.error = {code:2}; s.fire('error'); s.runTimers(); s.v.error = null;
  s.fire('loadedmetadata'); s.fire('playing');
  assert.equal(s.P.recovery, null);
}

test('the old clock coming back during a restart does not renew the automatic reconnects', () => {
  for (const unready of [false, true]) {
    const s = playingAt('movie', 301.5);
    reconnect(s); reconnect(s);
    assert.equal(s.P.retryCount, 2);
    s.restart();
    frozen(s, 0, 2);
    if (unready) s.v.readyState = 2;
    s.wait(0.25); s.time = 301.75; s.fire('timeupdate');
    assert.ok(s.P.restartAttempt);
    assert.equal(s.P.retryCount, 2, 'no healthy playback in between');
    const loads = count(s.calls, 'load');
    s.v.error = {code:2}; s.fire('error'); s.runTimers();
    assert.equal(count(s.calls, 'load'), loads, 'no third automatic reconnect');
    assert.equal(s.App.controls, 'p-play');
  }
  // Thirty seconds of playback still renew them, wherever it goes on.
  for (const from of [0, 8, 301.5]) {
    const s = playingAt('movie', from || 301.5);
    reconnect(s); reconnect(s);
    s.restart();
    frozen(s, 0, 2);
    for (let i = 1; i <= 240; i++) { s.wait(0.25); s.time = from + i * 0.25; s.fire('timeupdate'); }
    assert.equal(s.P.retryCount, 0, 'from ' + from);
    assert.equal(!!s.P.restartAttempt, from > 0);
  }
});

test('a play refused while reconnecting for a restart shows the controls, and pressing again plays', () => {
  for (const refusal of ['throw', 'reject']) {
    const s = playingAt('movie');
    const play = s.v.play;
    s.v.error = {code:2}; s.fire('error');
    s.restart();
    const kept = s.writes.length;
    let reject;
    s.v.play = function () {
      this.paused = true;
      if (refusal === 'throw') throw Error('play refused');
      return {catch(fn) { reject = fn; }};
    };
    s.v.error = null;
    s.runTimers();
    if (reject) reject();
    assert.equal(s.App.controls, 'p-play', refusal);
    assert.equal(s.P.recovery.active, false, refusal);
    assert.equal(s.P.spin.classList.contains('reconnecting'), false, refusal);
    assert.equal(s.timers.size, 0, refusal + ': no further retry');
    // Again before the metadata arrives: it plays, or says that it cannot.
    s.App.controls = null;
    s.restart();
    if (reject) reject();
    assert.equal(s.App.controls, 'p-restart', refusal);
    assert.equal(s.P.pauseIcon.classList.contains('hidden'), false, refusal);
    s.v.play = play;
    const plays = count(s.calls, 'play'), loads = count(s.calls, 'load');
    s.restart();
    assert.equal(count(s.calls, 'play'), plays + 1, refusal);
    assert.equal(count(s.calls, 'load'), loads, refusal + ': the same connection');
    s.time = 0; s.fire('loadedmetadata'); s.fire('playing');
    assert.equal(s.writes.length, kept, refusal);
    s.advance(0.1); s.save(false);
    assert.deepEqual(s.writes.at(-1), ['m1', 0.6], refusal);
  }
});

test('a troubled restart keeps the exact copy, the tracks and the subtitle timing', () => {
  const s = setup({progress:{m1:{t:300, dur:600}}, storage:alternateStore()});
  s.v.ended = false;
  startMovie(s);
  s.advance(301);
  const chosen = {subSel:1, subOffset:-1.5, subRate:1.04, offsetTrack:1, externalText:'fixture', externalLanguage:'en', timingChosen:true, manualSubtitle:true};
  Object.assign(s.P, chosen);
  const source = s.P.sourceItem, subtitleSource = s.P.subtitleSource;
  const check = label => {
    for (const key of Object.keys(chosen)) assert.equal(s.P[key], chosen[key], label + ' ' + key);
    assert.equal(s.P.sourceItem, source, label); assert.equal(s.P.subtitleSource, subtitleSource, label);
    assert.equal(source.id, 2, label);
    assert.equal(s.relays.length, 1, label);
    assert.equal(s.store.velvo_resume_sources_p1.entries.m1.id, 2, label);
  };
  s.restart(); frozen(s, 0); s.advance(301); check('old clock');
  s.restart(); s.fire('waiting'); s.fire('playing'); s.fire('ended'); check('pressed again');
  s.advance(0.1); s.fire('ended'); check('verified');
  assert.equal(s.P.restartAttempt, null);
});

// Readings a fixed time apart, as native timeupdates report them.
function readings(s, positions, gap = 0.25) {
  for (const at of positions) { s.wait(gap); s.time = at; s.fire('timeupdate'); }
}
const running = (from, count = 12, gap = 0.25) => Array.from({length:count}, (_, i) => from + i * gap);

test('the old clock returning to a start near zero after standing still never verifies the restart', () => {
  const stale = {
    zero(s, from) { s.restart(); frozen(s, 0); readings(s, running(from)); },
    briefly(s, from) { s.restart(); frozen(s, 0, 2); readings(s, running(from)); },
    origin(s, from) { s.restart(); frozen(s, from); readings(s, running(from + 0.25)); },
    both(s, from) { s.restart(); frozen(s, 0, 20); frozen(s, from, 20); readings(s, running(from + 0.25)); },
    zeroTwice(s, from) { s.restart(); frozen(s, 0, 20); s.restart(); frozen(s, 0, 20); readings(s, running(from)); },
    originTwice(s, from) { s.restart(); frozen(s, from, 20); s.restart(); frozen(s, from, 20); readings(s, running(from + 0.25)); },
    ignoredTwice(s, from) { s.restart(); frozen(s, from, 20); s.v.ignoreSeeks = true; s.restart(); readings(s, running(from + 0.25)); },
    // Standing still again on the way.
    again(s, from) { s.restart(); frozen(s, 0, 8); readings(s, running(from, 3)); frozen(s, from + 0.5); readings(s, running(from + 0.75)); },
    sparse(s, from) { s.restart(); frozen(s, 0, 8); readings(s, running(from + 2, 4, 2), 2); },
    // Nothing reported at all until the old clock runs on.
    silent(s, from) { s.restart(); s.wait(10); readings(s, running(from)); },
    waiting(s, from) { s.restart(); s.wait(10); s.fire('waiting'); s.fire('playing'); readings(s, running(from)); },
    reload(s, from) {
      s.restart(); s.v.error = {code:2}; s.fire('error'); s.runTimers(); s.v.error = null;
      s.time = 0; s.fire('loadedmetadata'); s.fire('playing'); frozen(s, 0); readings(s, running(from));
    }
  };
  for (const from of [0.1, 0.17, 0.4, 0.63, 1, 2, 3.3, 8]) {
    for (const name of Object.keys(stale)) {
      const s = playingAt('movie', from), kept = s.writes.length, label = from + ' ' + name;
      stale[name](s, from);
      assert.ok(s.P.restartAttempt, label);
      s.save(false); s.fire('ended'); s.App.screens.player.leave();
      assert.equal(s.writes.length, kept, label);
      assert.equal(s.saved.m1.t, from, label);
    }
  }
});

test('a genuine restart verifies after standing still once the clock is seen moving short of its start', () => {
  const verified = (s, label) => {
    assert.equal(s.P.restartAttempt, null, label);
    s.save(false);
    assert.deepEqual(s.writes.at(-1), ['m1', s.time], label);
  };
  for (const from of [0.4, 1, 2, 8, 300]) {
    for (const hold of [1, 3, 40]) {
      const s = playingAt('movie', from);
      s.restart(); frozen(s, 0, hold); readings(s, [0.25, 0.5]);
      verified(s, from + ' after ' + hold);
    }
    // The seek lands late: the old position stands still or runs on first.
    const late = playingAt('movie', from);
    late.v.ignoreSeeks = true;
    late.restart(); frozen(late, from); late.time = 0; late.fire('seeked'); readings(late, [0.25, 0.5]);
    verified(late, from + ' late');
    // The old clock came back; pressing again recovers.
    const retry = playingAt('movie', from);
    retry.restart(); frozen(retry, 0); readings(retry, running(from));
    assert.ok(retry.P.restartAttempt, 'before the retry ' + from);
    retry.restart(); frozen(retry, 0, 2); readings(retry, [0.25, 0.5]);
    verified(retry, from + ' retry');
  }
  // Without standing still, elapsed time tells the two apart from any start.
  for (const from of [0.1, 0.17, 0.4, 1]) {
    for (const twice of [false, true]) {
      const s = playingAt('movie', from);
      s.restart(); if (twice) s.restart();
      readings(s, [0.25, 0.5]);
      verified(s, from + ' twice ' + twice);
    }
    const sparse = playingAt('movie', from);
    sparse.restart(); readings(sparse, [2, 4], 2);
    verified(sparse, from + ' sparse');
  }
  // From 0.1, 0.25 after standing still fits the old clock as well: the
  // place is kept until a press whose clock does not stand still.
  const tiny = playingAt('movie', 0.1), kept = tiny.writes.length;
  tiny.restart(); frozen(tiny, 0); readings(tiny, running(0.25));
  tiny.save(false);
  assert.ok(tiny.P.restartAttempt);
  assert.equal(tiny.writes.length, kept);
  tiny.restart(); readings(tiny, [0.25, 0.5]);
  verified(tiny, 'tiny retry');
});

test('a clock reported in steps verifies the restart, a jump beyond the steps does not', () => {
  for (const from of [8, 300]) {
    for (const every of [2, 4, 6, 8]) {
      const s = playingAt('movie', from), step = every * 0.25;
      s.restart();
      readings(s, Array.from({length:60}, (_, i) => Math.floor((i + 1) / every) * step));
      assert.equal(s.P.restartAttempt, null, from + ' step ' + step);
      s.save(false);
      assert.deepEqual(s.writes.at(-1), ['m1', s.time]);
    }
    const jump = playingAt('movie', from), kept = jump.writes.length;
    jump.restart(); frozen(jump, 0); readings(jump, running(5));
    jump.save(false);
    assert.ok(jump.P.restartAttempt, 'jump from ' + from);
    assert.equal(jump.writes.length, kept);
  }
});

test('only seconds really played renew the automatic reconnects while a restart is pending', () => {
  const spent = at => { const s = playingAt('movie', at); reconnect(s); reconnect(s); s.time = at; s.restart(); assert.equal(s.P.retryCount, 2); return s; };
  const jumps = {
    twice(s) { readings(s, [0, 100, 100.25, 135]); },
    back(s) { readings(s, [0, 100, 0, 100, 135, 100, 170]); },
    frozen(s) { readings(s, [0]); frozen(s, 100, 200); readings(s, [135]); },
    paused(s) {
      readings(s, [0, 100, 100.25]);
      s.v.paused = true; s.fire('pause'); s.wait(60); s.v.paused = false; s.fire('playing');
      readings(s, [135, 135.25]);
    },
    waiting(s) { readings(s, [0, 100, 100.25]); s.fire('waiting'); s.wait(60); s.fire('playing'); readings(s, [135, 135.25]); }
  };
  for (const name of Object.keys(jumps)) {
    const s = spent(100);
    jumps[name](s);
    assert.ok(s.P.restartAttempt, name);
    assert.equal(s.P.retryCount, 2, name);
  }
  // Thirty seconds of playback do, at the old place or at the beginning, sparse or not.
  for (const gap of [0.25, 2]) {
    for (const from of [0, 100]) {
      const s = spent(100);
      readings(s, [from]);
      readings(s, running(from + gap, 28 / gap, gap), gap);
      assert.equal(s.P.retryCount, 2, from + ' too early');
      readings(s, running(from + 28 + gap, 4 / gap, gap), gap);
      assert.equal(s.P.retryCount, 0, from + ' every ' + gap);
      assert.equal(!!s.P.restartAttempt, from > 0);
    }
  }
});

test('an ended event on a live channel acts as before, whatever the element says', () => {
  for (const ended of [false, true, undefined]) {
    const s = setup();
    s.App.__test.load({kind:'live', id:9, title:'Channel'});
    s.v.ended = ended;
    s.fire('ended');
    assert.equal(count(s.calls, 'back'), 1, String(ended));
  }
});

test('metadata reported at the old position is no arrival, with or without a reload', () => {
  for (const from of [0.4, 1, 1.8, 8]) {
    for (const reload of [false, true]) {
      for (const pressed of [false, true]) {
        const s = playingAt('movie', from), kept = s.writes.length, label = [from, reload, pressed].join(' ');
        s.restart(); frozen(s, 0);
        if (reload) { s.v.error = {code:2}; s.fire('error'); if (pressed) s.restart(); s.runTimers(); s.v.error = null; }
        s.time = from; s.fire('loadedmetadata'); s.fire('playing');
        readings(s, running(from + 0.25));
        // Nor once it stood still at the beginning in between.
        if (reload) { frozen(s, 0); readings(s, running(from)); }
        s.save(false);
        assert.ok(s.P.restartAttempt, label);
        assert.equal(s.writes.length, kept, label);
      }
      // Media that really starts anew verifies, also from a first timestamp past zero.
      for (const first of [0, 0.167]) {
        const s = playingAt('movie', from);
        s.restart(); frozen(s, 0);
        if (reload) { s.v.error = {code:2}; s.fire('error'); s.runTimers(); s.v.error = null; }
        s.time = first; s.fire('loadedmetadata'); s.fire('playing');
        readings(s, running(first + 0.25, 3));
        assert.equal(s.P.restartAttempt, null, [from, reload, first].join(' '));
      }
    }
  }
});

test('a tiny tick or a reading the element cannot play from is no movement after standing still', () => {
  const holds = {
    tick(s) { frozen(s, 0); readings(s, [0.01]); },
    small(s) { frozen(s, 0); readings(s, [0.05]); },
    still(s) { frozen(s, 0.01); },
    wobble(s) { readings(s, Array.from({length:41}, (_, i) => i % 2 * 0.01)); },
    wideWobble(s) { readings(s, Array.from({length:41}, (_, i) => i % 2 * 0.05)); },
    unready(s) { frozen(s, 0); s.v.readyState = 2; readings(s, [0.25]); s.v.readyState = 4; },
    unreadyLong(s) { s.v.readyState = 2; frozen(s, 0.01); s.v.readyState = 4; s.fire('playing'); },
    paused(s) { s.v.paused = true; frozen(s, 0.01); s.v.paused = false; s.fire('playing'); },
    // Moved once, then stood still there.
    midway(s) { frozen(s, 0); readings(s, [0.15]); frozen(s, 0.15); }
  };
  for (const from of [0.1, 0.4, 1, 2, 8]) {
    for (const name of Object.keys(holds)) {
      for (const first of [0, 0.25]) {
        // Unready or paused throughout, the clock was never seen to stand
        // still: from 0.1, a tenth of a second later is a plain start.
        if (from === 0.1 && first === 0 && /Long|paused/.test(name) || from < 0.15 && name === 'midway') continue;
        const s = playingAt('movie', from), kept = s.writes.length, label = [from, name, first].join(' ');
        s.restart(); holds[name](s); readings(s, running(from + first));
        s.save(false);
        assert.ok(s.P.restartAttempt, label);
        assert.equal(s.writes.length, kept, label);
      }
    }
  }
  // Movement short of the start is evidence, whatever preceded it.
  for (const from of [0.4, 1, 2, 8]) {
    for (const name of Object.keys(holds).filter(name => name !== 'midway')) {
      const s = playingAt('movie', from);
      s.restart(); holds[name](s); readings(s, [0.2, 0.45, 0.7]);
      assert.equal(s.P.restartAttempt, null, from + ' genuine ' + name);
    }
  }
});

test('a restart whose old position stood still first verifies once the seek takes effect', () => {
  for (const from of [0.4, 0.6, 1, 8]) {
    for (const unready of [false, true]) {
      for (const twice of [false, true]) {
        const s = playingAt('movie', from);
        s.restart(); if (twice) s.restart();
        frozen(s, from);
        if (unready) s.v.readyState = 2;
        s.time = 0; s.fire('seeked');
        s.v.readyState = 4; s.fire('playing');
        readings(s, [0.25, 0.5, 0.75]);
        assert.equal(s.P.restartAttempt, null, [from, unready, twice].join(' '));
      }
    }
  }
});

test('a clock that moves slowly but steadily is not standing still', () => {
  for (const from of [0.1, 0.4, 1, 8]) {
    const s = playingAt('movie', from);
    s.restart(); readings(s, Array.from({length:24}, (_, i) => (i + 1) * 0.08));
    assert.equal(s.P.restartAttempt, null, String(from));
  }
});

test('a first timestamp past zero verifies the restart, saves, and its real end counts', () => {
  for (const twice of [false, true]) {
    for (const readback of [false, true]) {
      for (const from of [0.35, 0.5, 0.55, 0.6, 0.7, 1, 8]) {
        const s = playingAt('movie', from), label = [from, twice, readback].join(' ');
        s.v.seeking = !readback;         // whether the seek first reads back zero as done
        s.restart(); if (twice) s.restart();
        s.v.seeking = true;
        s.fire('seeking'); s.fire('waiting');
        s.v.seeking = false; s.time = 0.167; s.fire('timeupdate'); s.fire('seeked'); s.fire('playing');
        readings(s, running(0.417, 3));
        s.save(false);
        assert.equal(s.P.restartAttempt, null, label);
        assert.deepEqual(s.writes.at(-1), ['m1', s.time], label);
        s.v.ended = true; s.time = 600; s.fire('ended');
        assert.equal(count(s.calls, 'back'), 1, label);
        // The same landing, then the old clock.
        const stale = playingAt('movie', from), kept = stale.writes.length;
        stale.v.seeking = !readback; stale.restart(); if (twice) stale.restart();
        stale.v.seeking = false; stale.time = 0.167; stale.fire('timeupdate'); stale.fire('seeked'); stale.fire('playing');
        readings(stale, running(from + 0.25)); stale.save(false);
        assert.equal(stale.writes.length, kept, label + ' stale');
      }
    }
  }
  // The landing may read zero, and the first timestamp only show later.
  for (const from of [0.35, 0.5, 0.6, 1]) {
    const late = playingAt('movie', from);
    late.restart(); readings(late, running(0.417));
    assert.equal(late.P.restartAttempt, null, from + ' late');
  }
  // From 0.22, 0.167 is as likely the old place: it is kept.
  const near = playingAt('movie', 0.22), kept = near.writes.length;
  near.v.seeking = true; near.restart(); near.v.seeking = false;
  readings(near, running(0.167)); near.save(false);
  assert.equal(near.writes.length, kept);
});

test('a reading the element cannot play from interrupts the seconds that renew the reconnects', () => {
  const gaps = {
    unready(s) { s.v.readyState = 2; readings(s, [100]); s.wait(31); s.v.readyState = 4; },
    unknown(s) { readings(s, [NaN]); s.wait(31); },
    seeking(s) { s.v.seeking = true; readings(s, [100]); s.wait(31); s.v.seeking = false; }
  };
  for (const name of Object.keys(gaps)) {
    const s = playingAt('movie', 100);
    reconnect(s); reconnect(s); s.time = 100;
    s.restart(); readings(s, [100]); gaps[name](s); readings(s, [135]);
    assert.ok(s.P.restartAttempt, name);
    assert.equal(s.P.retryCount, 2, name);
    // Thirty consecutive playable seconds still do.
    readings(s, running(135.25, 121));
    assert.equal(s.P.retryCount, 0, name + ' played');
  }
});

// Both automatic reconnects used, then restarted from this position.
function spentAt(at) {
  const s = playingAt('movie', at);
  reconnect(s); reconnect(s); s.time = at;
  s.restart();
  assert.equal(s.P.retryCount, 2);
  return s;
}

test('whichever reading completes the thirty healthy seconds renews the reconnects at once', () => {
  for (const kind of ['movie', 'series']) for (const event of ['timeupdate', 'playing', 'ended']) for (const complete of [false, true]) {
    const s = playingAt(kind, 100), label = [kind, event, complete].join(' ');
    reconnect(s); reconnect(s); s.time = 100;
    s.restart(); readings(s, running(100, 120));       // 29.75 seconds
    assert.equal(s.P.retryCount, 2, label);
    s.wait(0.25); s.time = complete ? 130 : 129.75; s.v.ended = false; s.fire(event);
    assert.equal(s.P.retryCount, complete ? 0 : 2, label);
    assert.ok(s.P.restartAttempt, label);
    // An error right after it gets its reconnect, or none.
    const loads = count(s.calls, 'load');
    s.v.error = {code:2}; s.fire('error'); s.runTimers();
    assert.equal(count(s.calls, 'load') > loads, complete, label);
  }
});

test('a jump, a stall or an interruption starts the thirty healthy seconds anew', () => {
  // The clock alternating between the beginning and the old place never plays on.
  const jumps = spentAt(100);
  readings(jumps, Array.from({length:245}, (_, i) => i % 2 ? 100 : 0));
  assert.equal(jumps.P.retryCount, 2);
  const loads = count(jumps.calls, 'load');
  jumps.v.error = {code:2}; jumps.fire('error'); jumps.runTimers();
  assert.equal(count(jumps.calls, 'load'), loads, 'no third automatic reconnect');
  assert.equal(jumps.App.controls, 'p-play');

  // Each break comes after twenty healthy seconds, playback then goes on from `to`.
  const breaks = {
    back:{to:100}, ahead:{to:150},
    // Seen only by an event between two readings that would fit each other.
    playingElsewhere:{to:120, act(s) { s.time = 0; s.fire('playing'); }},
    seeked:{to:120, act(s) { s.fire('seeked'); }},
    stalled:{to:120, act(s) { frozen(s, 120, 12); }},
    waiting:{to:120, act(s) { s.fire('waiting'); s.fire('playing'); }},
    play:{to:120, act(s) { s.fire('play'); s.fire('playing'); }},
    ended:{to:120, act(s) { s.v.ended = true; s.fire('ended'); s.v.ended = false; s.fire('playing'); }},
    endedElsewhere:{to:120, act(s) { s.v.ended = false; s.time = 0; s.fire('ended'); }},
    paused:{to:120, act(s) { s.v.paused = true; s.fire('pause'); s.v.paused = false; s.fire('playing'); }},
    unready:{to:120, act(s) { s.v.readyState = 2; readings(s, [120]); s.v.readyState = 4; }}
  };
  for (const name of Object.keys(breaks)) {
    const s = spentAt(100), {to, act} = breaks[name];
    readings(s, running(100, 81));
    if (act) act(s);
    readings(s, running(to + 0.25, 116));
    assert.equal(s.P.retryCount, 2, name + ': twenty-nine seconds since');
    readings(s, running(to + 29.25, 8));
    assert.equal(s.P.retryCount, 0, name + ': thirty in a row');
    assert.ok(s.P.restartAttempt, name);
  }
});

test('tiny ticks between stalls do not make them healthy seconds', () => {
  for (const gap of [0, 0.001, 0.01, 0.05, 0.1]) for (const tick of [0.001, 0.01, 0.05]) for (const event of ['timeupdate', 'playing']) {
    const s = spentAt(100), label = [gap, tick, event].join(' ');
    readings(s, running(100, 120));
    let at = s.time;
    for (let i = 0; i < 3; i++) {
      readings(s, [at], 1.25);
      at += tick; s.wait(gap); s.time = at; s.fire(event);
    }
    readings(s, running(at + 0.25, 4));
    assert.equal(s.P.retryCount, 2, label);
    const loads = count(s.calls, 'load');
    s.v.error = {code:2}; s.fire('error'); s.runTimers();
    assert.equal(count(s.calls, 'load'), loads, label + ': no third automatic reconnect');
  }
  // Short stalls that playback makes up for in between are none.
  const s = spentAt(100);
  let at = 100;
  readings(s, [at]);
  for (let i = 0; i < 16; i++) { readings(s, [at], 1.25); readings(s, running(at + 0.25, 8)); at += 2; }
  assert.equal(s.P.retryCount, 0);
});

test('sparse, stepped and slow playback still renews the reconnects after thirty played seconds', () => {
  // [seconds between readings, clock step, speed]
  for (const [gap, step, speed] of [[0.25, 0, 1], [2, 0, 1], [5, 0, 1], [0.25, 1, 1], [0.25, 2, 1], [1.3, 2, 1], [0.25, 0, 1 / 3]]) {
    const s = spentAt(100), label = [gap, step, speed].join();
    const at = i => { const t = i * gap * speed; return 100 + (step ? Math.floor(t / step + 1e-9) * step : t); };
    let i = 0;
    while (i * gap * speed < 29 - gap) { readings(s, [at(i)], gap); if (i % 7 === 3) s.fire('playing'); i++; }
    assert.equal(s.P.retryCount, 2, label + ' too early');
    while (i * gap * speed < 36) { readings(s, [at(i)], gap); i++; }
    assert.equal(s.P.retryCount, 0, label);
  }
});

test('an impossible position seen by an event between two readings needs two new ones', () => {
  for (const name of ['playing', 'waiting', 'seeked']) {
    for (const unready of [false, true]) {
      for (const from of [8, 100]) {
        for (const other of [from, 0]) {
          const s = playingAt('movie', from), label = [name, unready, from, other].join();
          s.restart();
          readings(s, [0.25]);
          s.time = other;
          if (unready) s.v.readyState = 2;
          s.fire(name);
          s.v.readyState = 4;
          if (name === 'waiting' && other === 0) s.fire('playing');
          const kept = s.writes.length;
          readings(s, [0.5]);
          assert.ok(s.P.restartAttempt, label);
          s.save(false);
          assert.equal(s.writes.length, kept, label);
          assert.equal(s.saved.m1.t, from, label);
          readings(s, [0.75]);           // the beginning really plays on
          assert.equal(s.P.restartAttempt, null, label);
          s.save(false);
          assert.deepEqual(s.writes.at(-1), ['m1', 0.75], label);
        }
      }
    }
  }
  // An event at a position that fits costs nothing. An interruption costs at
  // most one more reading: what the clock moved across it was not seen as playback.
  for (const name of ['playing', 'waiting', 'seeked']) {
    for (const [at, ready] of [[0.25, 4], [0.25, 2], [0.35, 4], [0.35, 2]]) {
      const s = playingAt('movie', 100);
      s.restart(); readings(s, [0.25]);
      s.wait(0.1); s.time = at; s.v.readyState = ready; s.fire(name); s.v.readyState = 4;
      if (name === 'waiting') s.fire('playing');
      s.wait(0.15); s.time = 0.5; s.fire('timeupdate');
      if ((ready === 2 || name === 'waiting') && s.P.restartAttempt) readings(s, [0.75]);
      assert.equal(s.P.restartAttempt, null, [name, at, ready].join());
    }
  }
});

// The element reports an event while it cannot play, or without a position.
const unusable = {
  unready(s) { s.v.readyState = 2; }, unknown(s) { s.time = NaN; }, paused(s) { s.v.paused = true; },
  seeking(s) { s.v.seeking = true; }, error(s) { s.v.error = {code:2}; }
};
function usable(s) { Object.assign(s.v, {readyState:4, paused:false, seeking:false, error:null}); }

test('time after an event the element cannot play from never makes room for the old clock', () => {
  for (const name of ['playing', 'seeked']) for (const flag of Object.keys(unusable)) for (const times of [1, 3]) {
    const s = playingAt('movie', 8), label = [name, flag, times].join(), kept = s.writes.length;
    s.restart();
    assert.equal(s.time, 0);
    unusable[flag](s);
    // Repeated reports, two or eight seconds apart, earn nothing either.
    for (let i = 0; i < times; i++) { s.fire(name); s.wait(times > 1 ? 2 : 8); }
    if (times > 1) s.wait(2);
    usable(s);
    readings(s, [8.25, 8.5, 8.75]);
    assert.ok(s.P.restartAttempt, label);
    s.save(false);
    assert.equal(s.writes.length, kept, label);
    assert.equal(s.saved.m1.t, 8, label);
  }
  // Nor does a press or a playing event whose position is unknown start it.
  for (const press of [true, false]) {
    const s = playingAt('movie', 8);
    if (press) s.v.ignoreSeeks = true;
    if (press) s.time = NaN;
    s.restart();
    if (!press) { s.fire('waiting'); s.time = NaN; s.fire('playing'); }
    assert.equal(s.P.restartAttempt.runFrom, null, 'pressed ' + press);
  }
});

const unplayable = {
  unready(v) { v.readyState = 2; }, paused(v) { v.paused = true; }, seeking(v) { v.seeking = true; }, error(v) { v.error = {code:2}; }, unknown() {}
};
// An event the element cannot play from, at a position, then playable again,
// announced by playing or not. A play rejected late is one as well.
function unplayableEvent(s, event, flag, at, seconds, announced) {
  s.time = flag === 'unknown' ? NaN : at;
  unplayable[flag](s.v);
  if (event === 'reject') s.reject(); else s.fire(event);
  s.wait(seconds);
  Object.assign(s.v, {readyState:4, paused:false, seeking:false, error:null});
  if (announced) { s.time = at; s.fire('playing'); }
}

test('time before an event the element cannot play from never makes room for the old clock', () => {
  for (const from of [2, 8, 30]) for (const event of ['playing', 'seeked', 'waiting', 'pause', 'timeupdate', 'seeking', 'reject'])
    for (const flag of Object.keys(unplayable)) for (const at of [0, from]) for (const seconds of [0, 8]) for (const first of [0, 0.25]) for (const announced of [false, true]) {
      const label = [from, event, flag, at, seconds, first, announced].join(' ');
      const s = setup({progress:{m1:{t:300, dur:600}}});
      startMovie(s); s.advance(301);
      s.v.playResult = {catch(fn) { s.reject = fn; }};
      s.time = from; s.restart();
      assert.equal(s.time, 0);
      s.wait(from);
      unplayableEvent(s, event, flag, at, seconds, announced);
      for (let t = from + first; t < from + 4; t += 0.25) {
        s.wait(0.25); s.time = t; s.fire('timeupdate');
      }
      s.save(false); s.App.screens.player.leave();
      assert.equal(s.writes.length, 0, label);
      assert.equal(s.saved.m1.t, 300, label);
    }
});

test('a short time before such an event never makes room for the old clock near the beginning', () => {
  // Reads back zero, is interrupted before any reading showed it moving, and
  // returns at the old position, announced or not, at once or a little later.
  const events = {seeking:'seeking', unready:'waiting', unknown:'timeupdate', paused:'pause', reject:'reject'};
  for (const kind of ['movie', 'series']) for (const from of [0.1, 0.25, 0.5, 0.6]) for (const before of [0.1, 0.35, 0.48])
    for (const flag of Object.keys(events)) for (const back of ['seeked', 'playing', null]) for (const delay of [0, 0.25, 0.5]) {
      const s = playingAt(kind, from), label = [kind, from, before, flag, back, delay].join(' ');
      const kept = JSON.stringify(s.saved), writes = s.writes.length;
      s.v.playResult = {catch(fn) { s.reject = fn; }};
      s.restart();
      assert.equal(s.time, 0);
      s.wait(before);
      unplayableEvent(s, events[flag], flag === 'reject' ? 'unknown' : flag, 0, 8, false);
      s.time = from;
      if (back) s.fire(back);
      readings(s, [from + delay], delay);
      readings(s, running(from + delay + 0.25, 4));
      assert.ok(s.P.restartAttempt, label);
      s.save(false); s.App.screens.player.leave();
      assert.equal(s.writes.length, writes, label);
      assert.equal(JSON.stringify(s.saved), kept, label);
    }
  // Short of the old position it is the restart, and then also past it.
  for (const name of ['playing', 'seeked']) {
    const s = playingAt('movie', 0.5);
    s.restart(); s.wait(0.4);
    unplayableEvent(s, 'waiting', 'unready', 0.4, 8, false);
    s.fire(name);
    readings(s, [0.65, 0.9]);
    assert.equal(s.P.restartAttempt, null, name);
    s.save(false);
    assert.deepEqual(s.writes.at(-1), ['m1', 0.9], name);
  }
  // So is a sparse clock that nothing interrupted.
  const s = playingAt('movie', 0.6);
  s.restart(); readings(s, [0.75, 1.5], 0.75);
  assert.equal(s.P.restartAttempt, null);
  s.save(false);
  assert.deepEqual(s.writes.at(-1), ['m1', 1.5]);
});

test('a landing after an interruption starts anew: the old place counts only after as much playback', () => {
  // Read back zero, interrupted, and back at a position short of the old
  // one. Then the old position follows, after no time, too little or as much
  // as playing there takes.
  const events = {seeking:'seeking', unknown:'seeked', reject:'reject'};
  const report = (s, names, at) => { s.time = at; for (const name of names) s.fire(name); };
  const verdict = (kind, from, before, flag, play) => {
    const s = playingAt(kind, from), kept = JSON.stringify(s.saved), writes = s.writes.length;
    s.v.playResult = {catch(fn) { s.reject = fn; }};
    s.restart();
    assert.equal(s.time, 0);
    before(s);
    unplayableEvent(s, events[flag], flag === 'reject' ? 'unknown' : flag, 0, 8, false);
    play(s);
    s.wait(0.25); report(s, ['timeupdate'], from + 0.25);
    const verified = !s.P.restartAttempt;
    s.save(false);
    if (verified) assert.equal(place(s, kind), from + 0.25);
    else {
      s.App.screens.player.leave();
      assert.equal(s.writes.length, writes);
      assert.equal(JSON.stringify(s.saved), kept);
    }
    return verified;
  };
  const befores = {
    unread(s) { s.wait(0.48); },
    read(s) { s.wait(0.48); s.fire('timeupdate'); },
    slow(s) { readings(s, [0.02, 0.04], 0.1); s.wait(0.2); }
  };
  const announced = [['seeked'], ['playing'], ['timeupdate'], ['seeked', 'playing', 'timeupdate', 'timeupdate']];
  for (const kind of ['movie', 'series']) for (const flag of Object.keys(events)) for (const names of announced) {
    for (const [from, at] of [[0.6, 0.15], [0.6, 0.29], [0.6, 0.4], [0.6, 0.5], [0.6, 0.57], [1, 0.38], [0.4, 0.12], [0.3, 0.1], [0.5, 0.4]]) {
      for (const how of Object.keys(befores)) {
        const label = [kind, flag, names, from, at, how].join(' ');
        assert.equal(verdict(kind, from, befores[how], flag, s => { report(s, names, at); report(s, ['timeupdate'], from); }), false, label + ' at once');
        if (from - at < 0.05) continue;
        assert.equal(verdict(kind, from, befores[how], flag, s => {
          report(s, names, at); s.wait((from - at) / 3); report(s, ['timeupdate'], from);
        }), false, label + ' too early');
        // Nor do more positions on the way add up to playback.
        assert.equal(verdict(kind, from, befores[how], flag, s => {
          report(s, names, at); report(s, ['timeupdate'], (at + from) / 2); report(s, ['timeupdate'], from);
        }), false, label + ' stepwise');
      }
      // As much playback as it takes makes it the restart.
      assert.equal(verdict(kind, from, befores.unread, flag, s => {
        report(s, names, at); s.wait(from - at); report(s, ['timeupdate'], from);
      }), true, [kind, flag, names, from, at, 'played'].join(' '));
    }
    // A position reported once before the interruption is no more evidence.
    for (const at of [0.15, 0.4, 0.5]) {
      assert.equal(verdict(kind, 0.6, s => { s.wait(0.48); report(s, ['timeupdate'], at); }, flag, s => report(s, names, 0.6)), false,
        [kind, flag, names, at, 'before'].join(' '));
    }
    // Nor is a sample from before it, with one landing after it.
    if (flag === 'reject') {
      const s = playingAt(kind, 0.6), writes = s.writes.length;
      s.restart(); readings(s, [0], 0.1); s.wait(0.38);
      s.v.readyState = 2; s.fire('waiting'); s.wait(8); s.v.readyState = 4;
      report(s, names, 0.29); report(s, ['timeupdate'], 0.29); s.save(false);
      assert.equal(s.writes.length, writes, [kind, names, 'sample before'].join(' '));
      report(s, ['timeupdate'], 0.6); readings(s, running(0.85, 4)); s.save(false);
      assert.equal(s.writes.length, writes, [kind, names, 'sample before, old clock'].join(' '));
    }
    // Nor is a seek that first shows after the interruption.
    const s = playingAt(kind, 0.5), writes = s.writes.length;
    s.v.seeking = true; s.restart(); s.fire('seeking'); s.wait(8); s.v.seeking = false;
    report(s, names, 0.24); s.wait(0.02); report(s, ['timeupdate'], 0.5);
    s.wait(0.25); report(s, ['timeupdate'], 0.75); s.save(false);
    assert.equal(s.writes.length, writes, [kind, flag, names, 'late landing'].join(' '));
  }
  // A clock reported in steps goes on being one after an interruption.
  for (const from of [8, 300]) for (const flag of Object.keys(events)) {
    const s = playingAt('movie', from);
    s.v.playResult = {catch(fn) { s.reject = fn; }};
    s.restart(); s.wait(1.9);
    unplayableEvent(s, events[flag], flag === 'reject' ? 'unknown' : flag, 0, 3, false);
    report(s, ['playing'], 0); s.wait(0.1);
    report(s, ['timeupdate'], 2); s.wait(2); report(s, ['timeupdate'], 4);
    assert.equal(s.P.restartAttempt, null, [from, flag, 'steps'].join(' '));
  }
});

test('real playback verifies the restart through such events, at any usual reporting pace', () => {
  function verifies(from, pace, label, play) {
    const s = setup({progress:{m1:{t:300, dur:600}}});
    startMovie(s); s.advance(301);
    s.time = from; s.restart();
    let at = 0;
    const run = seconds => { s.wait(seconds); at += seconds; };
    play(s, run, () => at);
    for (let i = 0; i < 4; i++) { run(pace); s.time = at; s.fire('timeupdate'); }
    s.save(false);
    assert.deepEqual(s.writes, [['m1', at]], label);
  }
  for (const from of [0.5, 1, 2, 8, 300]) for (const pace of [0.25, 0.5]) for (const event of ['waiting', 'pause', 'timeupdate', 'seeking', 'seeked'])
    for (const flag of Object.keys(unplayable)) for (const ticks of [0, 1]) for (const part of [0.2, 0.8]) {
      verifies(from, pace, [from, pace, event, flag, ticks, part].join(' '), (s, run, at) => {
        for (let i = 0; i < ticks; i++) { run(pace); s.time = at(); s.fire('timeupdate'); }
        run(pace * part);
        unplayableEvent(s, event, flag, at(), 3, true);
        run(pace * (1 - part)); s.time = at(); s.fire('timeupdate');
      });
    }
  // Reported seldom: short of the old position it can only be the restart.
  for (const flag of Object.keys(unplayable)) {
    for (const from of [14, 300]) verifies(from, 0.5, 'seldom ' + from + ' ' + flag, (s, run, at) => { run(8); unplayableEvent(s, 'timeupdate', flag, at(), 3, true); });
    verifies(8, 0.5, 'reached after ' + flag, (s, run, at) => {
      run(7); s.time = at(); s.fire('timeupdate');
      run(0.7); unplayableEvent(s, 'timeupdate', flag, at(), 3, true);
    });
    // Reached unread before the interruption, it may be the old clock again:
    // the place is kept.
    const s = playingAt('movie', 8), writes = s.writes.length;
    s.restart(); readings(s, [7], 7); s.wait(1);
    unplayableEvent(s, 'timeupdate', flag, 8, 3, true);
    readings(s, running(8.5, 4, 0.5), 0.5); s.save(false);
    assert.equal(s.writes.length, writes, 'reached unread ' + flag);
  }
  verifies(8, 0.5, 'no event', (s, run) => run(8));
});

test('readings that arrive together verify the restart by the uninterrupted time before them', () => {
  // Restarted from `from`, played for `wait` seconds, then all readings at once.
  const burst = (kind, from, wait, positions, twice, between) => {
    const s = playingAt(kind, from);
    s.restart(); if (twice) s.restart();
    s.wait(wait);
    if (between) between(s);
    readings(s, positions, 0);
    return s;
  };
  const keeps = (s, kind, from, label) => {
    const kept = JSON.stringify(playingAt(kind, from).saved), writes = s.writes.length;
    assert.ok(s.P.restartAttempt, label);
    s.save(false);
    assert.equal(s.writes.length, writes, label);
    assert.equal(JSON.stringify(s.saved), kept, label);
  };
  for (const kind of ['movie', 'series']) for (const from of [1, 8, 101]) for (const twice of [false, true]) {
    for (const wait of [0.5, 1]) for (const positions of [[0, 0.2, from === 1 ? 0.45 : 0.5], [0, 0.1, 0.2, 0.3, 0.4]]) {
      const s = burst(kind, from, wait, positions, twice), label = [kind, from, wait, positions, twice].join(' ');
      assert.equal(s.P.restartAttempt, null, label);
      s.save(false);
      assert.equal(place(s, kind), positions.at(-1), label);
    }
    // No time to play them has passed since the press, or too little.
    for (const [wait, positions] of [[0, [0, 0.2, 0.5, 1]], [0, [0, 0.2, 0.25, 0.3]], [0.1, [0, 0.2, 0.3, 0.35]]]) {
      keeps(burst(kind, from, wait, positions, twice), kind, from, [kind, from, wait, positions, twice].join(' '));
    }
    // The time before an interruption still counts for nothing here.
    const breaks = {
      waiting(s) { s.fire('waiting'); s.fire('playing'); }, play(s) { s.fire('play'); s.fire('playing'); },
      paused(s) { s.v.paused = true; s.fire('pause'); s.wait(5); s.v.paused = false; s.fire('playing'); },
      seeking(s) { s.v.seeking = true; s.fire('seeking'); s.wait(5); s.v.seeking = false; s.fire('seeked'); },
      unready(s) { s.v.readyState = 2; readings(s, [0]); s.wait(5); s.v.readyState = 4; }
    };
    for (const name of Object.keys(breaks)) {
      const s = burst(kind, from, 0.5, [0, 0.2, 0.4], twice, breaks[name]), label = [kind, from, name, twice].join(' ');
      keeps(s, kind, from, label);
      // Neither does what was left when it came between the readings.
      const late = burst(kind, from, 0.5, [0, 0.2], twice);
      breaks[name](late); readings(late, [0.2, 0.4], 0);
      keeps(late, kind, from, label + ' in between');
      readings(s, [0.65, 0.9]);
      assert.equal(s.P.restartAttempt, null, label + ' played on');
    }
  }
  // Nor does the time before the first position count half way to the old one
  // or further.
  for (const kind of ['movie', 'series']) for (const wait of [0.5, 0.6, 1]) for (const twice of [false, true])
    for (const positions of [[0, 0.2, 0.6], [0, 0.2, 0.4, 0.6], [0, 0.1, 0.5, 0.6], [0, 0.2, 0.6, 0.85], [0, 0.2, 0.24, 0.35], [0, 0.2, 0.24, 0.6]]) {
      keeps(burst(kind, 0.6, wait, positions, twice), kind, 0.6, [kind, wait, positions, twice].join(' '));
    }
});

test('the first position past the beginning counts only as far as there was time to play it', () => {
  const starts = [0, 1, 8, 101];
  const press = (kind, from, twice) => {
    const s = playingAt(kind, from);
    s.kept = JSON.stringify(s.saved); s.before = s.writes.length;
    s.restart(); if (twice) s.restart();
    return s;
  };
  const kept = (s, label) => {
    assert.ok(s.P.restartAttempt, label);
    s.save(false);
    assert.equal(s.writes.length, s.before, label);
    assert.equal(JSON.stringify(s.saved), s.kept, label);
  };
  const verified = (s, kind, at, label) => {
    assert.equal(s.P.restartAttempt, null, label);
    s.save(false);
    assert.equal(place(s, kind), at, label);
    if (kind === 'series') assert.deepEqual([s.saved.s5.epId, s.saved.s5.t], [11, at], label);
  };
  const breaks = {
    waiting(s) { s.fire('waiting'); s.wait(4); s.fire('playing'); },
    play(s) { s.fire('play'); s.wait(4); s.fire('playing'); },
    paused(s) { s.v.paused = true; s.fire('pause'); s.wait(4); s.v.paused = false; s.fire('playing'); },
    seeking(s) { s.v.seeking = true; s.fire('seeking'); s.wait(4); s.v.seeking = false; s.fire('seeked'); },
    unready(s) { s.v.readyState = 2; s.fire('playing'); s.wait(4); s.v.readyState = 4; s.fire('playing'); }
  };
  for (const kind of ['movie', 'series']) for (const from of starts) for (const twice of [false, true]) {
    const name = [kind, from, twice].join(' ');
    // Zero, then a quarter of a second, in less time than that since the press.
    for (const [wait, gap] of [[0, 0], [0, 0.001], [0, 0.01], [0, 0.1], [0, 0.2], [0, 0.24], [0.01, 0.01], [0.1, 0], [0.1, 0.1], [0.2, 0.01], [0.24, 0]]) {
      const label = [name, wait, gap].join(' ');
      const s = press(kind, from, twice);
      readings(s, [0], wait); readings(s, [0.25], gap);
      kept(s, label);
      // The old clock coming back is not saved either, nor on leaving.
      readings(s, [301.25], 0);
      kept(s, label + ' old clock');
      s.App.screens.player.leave();
      assert.equal(JSON.stringify(s.saved), s.kept, label + ' left');
      // Playback that really goes on from there is the restart.
      const real = press(kind, from, twice);
      readings(real, [0], wait); readings(real, [0.25], gap); readings(real, [0.5, 0.75]);
      verified(real, kind, 0.75, label + ' played on');
    }
    // Neither do more positions on the way, or tiny gaps between them, help.
    for (const [positions, gap] of [[[0, 0.001, 0.25], 0], [[0, 0.1, 0.25], 0.01], [[0, 0.05, 0.1, 0.15, 0.2, 0.25], 0.04], [[0, 0, 0, 0.25], 0.05]]) {
      const s = press(kind, from, twice), label = [name, positions, gap].join(' ');
      readings(s, [0], 0); readings(s, positions.slice(1), gap);
      kept(s, label);
      readings(s, [0.5, 0.75]);
      verified(s, kind, 0.75, label + ' played on');
    }
    // A quarter of a second played verifies it, before, after or around zero.
    for (const [wait, gap] of [[0, 0.25], [0.25, 0], [0.5, 0], [0.1, 0.15], [0.24, 0.01]]) {
      const s = press(kind, from, twice);
      readings(s, [0], wait); readings(s, [0.25], gap);
      verified(s, kind, 0.25, [name, wait, gap].join(' '));
    }
    // The time before an interruption pays for nothing, and after it a quarter
    // of a second is as long.
    for (const key of Object.keys(breaks)) {
      const label = name + ' ' + key;
      const s = press(kind, from, twice);
      s.wait(0.2); breaks[key](s); readings(s, [0], 0); readings(s, [0.25], 0.1);
      kept(s, label);
      const between = press(kind, from, twice);
      readings(between, [0], 0.2); breaks[key](between); readings(between, [0.25], 0.1);
      kept(between, label + ' in between');
      const short = press(kind, from, twice);
      breaks[key](short); readings(short, [0], 0.1); readings(short, [0.25], 0.1);
      kept(short, label + ' too short after');
      for (const held of [s, between, short]) {
        readings(held, [0.5, 0.75]);
        verified(held, kind, 0.75, label + ' played on');
      }
      const enough = press(kind, from, twice);
      breaks[key](enough); readings(enough, [0], 0.1); readings(enough, [0.25], 0.15);
      verified(enough, kind, 0.25, label + ' long enough after');
    }
  }
  // Close to the old position the time before the first one pays for nothing.
  for (const kind of ['movie', 'series']) for (const twice of [false, true]) for (const wait of [0, 0.5]) {
    const s = press(kind, 0.6, twice);
    readings(s, [0], wait); readings(s, [0.35, 0.6], 0);
    kept(s, [kind, twice, wait, 'close'].join(' '));
  }
});

test('suspending a clock touches nothing but its active time', () => {
  // The seek history keeps its own guard on the same clock.
  const s = setup(), {suspend, active} = s.App.__test;
  const back = {active:2, runFrom:s.now, low:1.5, behind:0.5, playedAt:7, unread:null};
  s.wait(3);
  assert.equal(active(back), 5);
  for (let i = 0; i < 2; i++) {
    suspend(back);
    assert.deepEqual(back, {active:5, runFrom:null, low:1.5, behind:0.5, playedAt:7, unread:null});
    s.wait(4);
    assert.equal(active(back), 5);
  }
  // Suspended before it ever ran, it stays as it was.
  const idle = {active:0, runFrom:null, low:null};
  suspend(idle);
  assert.deepEqual(idle, {active:0, runFrom:null, low:null});
});

// Reads back zero, stands there (or ticks) until an event as long after the
// press as the old position, then goes on from `next`, announced by playing.
const boundaries = {
  play(s) { s.fire('play'); },
  'stale ended'(s) { s.v.ended = false; s.fire('ended'); },
  'true ended'(s) { s.v.ended = true; s.fire('ended'); s.v.ended = false; },
  playing(s) { s.fire('playing'); }, timeupdate(s) { s.fire('timeupdate'); }, seeked(s) { s.fire('seeked'); }
};
function acrossBoundary(kind, from, name, at, next, twice) {
  const s = playingAt(kind, from), held = offerEnd(s, true);
  s.restart(); if (twice) s.restart();
  readings(s, [0], 0.1);
  s.wait(from - 0.1); s.time = at; boundaries[name](s);
  s.time = next; s.fire('playing'); s.fire('timeupdate');
  readings(s, running(next + 0.25, 4));
  assert.equal(held.asked.length, 0);
  assert.equal(count(s.calls, 'back'), 0);
  assert.equal(countdowns(s).length, 0);
  return s;
}

test('the time before play, ended or a tiny tick never makes room for the old clock', () => {
  for (const kind of ['movie', 'series']) for (const name of Object.keys(boundaries)) for (const from of [0.6, 1, 8])
    for (const at of [0, 0.1]) for (const twice of [false, true]) {
      const label = [kind, name, from, at, twice].join(' ');
      const kept = JSON.stringify(playingAt(kind, from).saved);
      const s = acrossBoundary(kind, from, name, at, from, twice), writes = s.writes.length;
      assert.ok(s.P.restartAttempt, label);
      s.save(false); s.App.screens.player.leave();
      assert.equal(s.writes.length, writes, label);
      assert.equal(JSON.stringify(s.saved), kept, label);
      // Going on from there instead is the restart.
      const real = acrossBoundary(kind, from, name, at, at, twice);
      assert.equal(real.P.restartAttempt, null, label);
      real.save(false);
      assert.equal(place(real, kind), at + 1, label);
    }
});

test('one position short of the old one never spends the time before it on reaching the old one', () => {
  // Reads zero, then reports once short of the old position. From there the
  // old position takes as much playback as any other.
  const across = (kind, from, name, gap, at, via, twice) => {
    const s = playingAt(kind, from);
    s.restart(); if (twice) s.restart();
    readings(s, [0], 0.1);
    s.wait(gap); s.time = at; s.v.ended = false; s.fire(name);
    for (const [wait, position] of via) { s.wait(wait); s.time = position; s.fire('playing'); s.fire('timeupdate'); }
    return s;
  };
  for (const kind of ['movie', 'series']) for (const name of ['timeupdate', 'playing', 'seeked', 'ended'])
    for (const gap of [0.2, 0.3, 0.4, 0.45, 0.5]) for (const at of [0.01, 0.1, 0.15, 0.2]) for (const twice of [false, true]) {
      const stale = {
        'at once':[[0, 0.6]], 'a little later':[[0.025, 0.6]], 'too early':[[0.1, 0.6]], 'seen in between':[[0, 0.4], [0.1, 0.6]],
        'just short first':[[0, 0.5], [0.1, 0.6]], 'beyond':[[0.1, 0.7]], 'reported again':[[0, at], [0.1, 0.6]]
      };
      for (const how of Object.keys(stale)) {
        const s = across(kind, 0.6, name, gap, at, stale[how], twice), label = [kind, name, gap, at, how, twice].join(' ');
        const kept = JSON.stringify(playingAt(kind, 0.6).saved), writes = s.writes.length;
        readings(s, running(s.time + 0.25, 4));
        assert.ok(s.P.restartAttempt, label);
        s.save(false); s.App.screens.player.leave();
        assert.equal(s.writes.length, writes, label);
        assert.equal(JSON.stringify(s.saved), kept, label);
      }
      // After as much time as playing there takes it is the restart. (A tiny
      // tick is no movement, see above.)
      if (at < 0.1) continue;
      const real = across(kind, 0.6, name, gap, at, [[0.6 - at, 0.6], [0.25, 0.85]], twice);
      assert.equal(real.P.restartAttempt, null, [kind, name, gap, at, twice].join(' '));
      real.save(false);
      assert.equal(place(real, kind), 0.85);
    }
  // So it does from a seek that first shows short of the old position.
  for (const wait of [0, 0.1, 0.4]) {
    const s = playingAt('movie', 0.6), writes = s.writes.length;
    s.v.ignoreSeeks = true; s.restart();
    s.time = 0.2; s.fire('seeked'); readings(s, [0.6], wait); readings(s, [0.85]); s.save(false);
    assert.equal(s.writes.length > writes, wait === 0.4, 'landed ' + wait);
  }
});

test('an ended left over from before the restart does not hold up its playback', () => {
  // Nothing announces playback again after it, and the clock reports rarely.
  for (const at of [0, 0.1]) for (const gap of [0.25, 1, 2]) {
    const s = playingAt('movie', 300), label = at + ' ' + gap;
    s.restart(); s.wait(at); s.time = at;
    s.v.ended = false; s.fire('ended');
    readings(s, [at + gap, at + gap * 2], gap);
    assert.equal(s.P.restartAttempt, null, label);
    s.save(false);
    assert.deepEqual(s.writes.at(-1), ['m1', at + gap * 2], label);
  }
});

test('a genuine restart verifies after events the element could not play from', () => {
  for (const name of ['playing', 'seeked']) for (const flag of Object.keys(unusable)) for (const times of [1, 3]) {
    // Playback announced again, by a sparse clock, or only seen by the clock.
    for (const [announced, after] of [['playing', [2.1, 4.1]], ['seeked', [2.1, 4.1]], [null, [0.25, 0.5]]]) {
      const s = playingAt('movie', 8), label = [name, flag, times, announced].join();
      s.restart();
      unusable[flag](s);
      for (let i = 0; i < times; i++) { s.fire(name); s.wait(3); }
      usable(s); s.time = 0;
      if (announced) s.fire(announced);
      readings(s, after, announced ? 2 : 0.25);
      assert.equal(s.P.restartAttempt, null, label);
      s.save(false);
      assert.deepEqual(s.writes.at(-1), ['m1', after[1]], label);
    }
  }
});

test('an event the element cannot play from starts the thirty healthy seconds anew', () => {
  for (const name of ['playing', 'seeked']) for (const flag of Object.keys(unusable)) for (const times of [1, 3]) {
    const label = [name, flag, times].join(), broken = () => {
      const s = spentAt(100);
      readings(s, running(100, 81));     // twenty healthy seconds
      s.time = 0; unusable[flag](s);
      for (let i = 0; i < times; i++) s.fire(name);
      usable(s);
      return s;
    };
    const s = broken();
    readings(s, running(120.25, 44));    // eleven more
    assert.equal(s.P.retryCount, 2, label);
    const loads = count(s.calls, 'load');
    s.v.error = {code:2}; s.fire('error'); s.runTimers();
    assert.equal(count(s.calls, 'load'), loads, label + ': no third automatic reconnect');
    // Thirty in a row still renew them.
    const played = broken();
    readings(played, running(120.25, 121));
    assert.equal(played.P.retryCount, 0, label + ' played');
  }
});

// The real scrubber on the fake element, driven by the player's own keys.
function withScrubber(s) {
  const element = () => ({style:{}, textContent:'', classList:{add() {}, remove() {}}});
  const panel = element(), parts = {'.frame-time':element(), '.destination':element()};
  panel.querySelector = name => parts[name];
  Object.assign(s.v, {classList:panel.classList, style:{}});
  s.App.fmtTime = String;
  vm.runInNewContext(fs.readFileSync('app/js/scrub.js', 'utf8'), {App:s.App, Date:{now:() => s.now}, isFinite, Math,
    setTimeout:s.setTimer, clearTimeout(id) { s.timers.delete(id); }});
  s.P.scrub = s.App.createScrubber(s.v, panel, () => {});
  s.App.KEY = {ENTER:13, BACK:461, ESC:27, STOP:413, PLAY:415, PAUSE:19, PLAYPAUSE:10252, RW:412, FF:417, LEFT:37, RIGHT:39};
  s.key = name => s.App.screens.player.onKey(s.App.KEY[name], {});
  // Holds a seek key until the destination is reached, then lets it settle.
  s.preview = (key, done) => {
    do { s.key(key); s.wait(0.3); } while (!done(s.P.scrub.destination()));
    for (const [id, entry] of Array.from(s.timers)) if (entry.delay < 1000) { s.timers.delete(id); entry.fn(); }
  };
  return s;
}
// A movie or the first of two queued episodes, 2000 s long, playing at 101 s.
function playingLong(kind, paused) {
  const s = withScrubber(playingAt(kind));
  s.v.duration = 2000;
  s.time = 101; s.save(false);
  if (paused) { s.v.paused = true; s.fire('pause'); }
  return s;
}
const countdowns = s => Array.from(s.timers.values()).filter(entry => entry.delay === 2500);
function reachEnd(s) { s.v.ended = true; s.v.paused = true; s.time = 2000; s.fire('timeupdate'); s.fire('ended'); }
// Nothing completed: no save, exit, countdown, announcement or next episode.
function stays(s, before, label) {
  assert.equal(count(s.calls, 'back'), 0, label + ': still in the player');
  assert.equal(countdowns(s).length, 0, label + ': no countdown');
  assert.equal(s.P.nextTimer, null, label);
  assert.equal(s.relays.length, 1, label + ': nothing else loaded');
  assert.equal(s.writes.length, before.writes, label + ': nothing saved');
  assert.equal(s.toasts.length, before.toasts, label + ': nothing announced');
}
const snapshot = s => ({writes:s.writes.length, toasts:s.toasts.length});
// The real end still leaves the movie or starts the next episode.
function completes(s, kind, label) {
  reachEnd(s);
  if (kind === 'movie') { assert.equal(count(s.calls, 'back'), 1, label); return; }
  assert.equal(s.saved.s5.epId, 12, label);
  assert.equal(countdowns(s).length, 1, label);
  countdowns(s)[0].fn();
  assert.equal(s.P.item.id, 12, label);
}

test('an end reached during a seek preview completes nothing; a confirmed place near the end still ends', () => {
  for (const kind of ['movie', 'series']) for (const paused of [false, true]) for (const finish of ['OK', 'Back']) {
    const s = playingLong(kind, paused), label = [kind, paused, finish].join(' ');
    s.preview('FF', to => to === 1997);
    assert.equal(s.time, 1997, label);
    const before = snapshot(s);
    s.fire('seeked'); s.fire('timeupdate');
    stays(s, before, label + ' timeupdate');
    reachEnd(s); reachEnd(s);
    stays(s, before, label + ' ended');
    s.v.ended = false;
    s.key(finish === 'OK' ? 'ENTER' : 'BACK');
    assert.equal(s.time, finish === 'OK' ? 1997 : 101, label);
    s.fire('ended');                     // reported late, after the choice
    stays(s, before, label + ' late');
    s.v.paused = false;
    if (finish === 'OK') s.advance(1997.5);
    // The seek history may watch the return for some seconds, in case the
    // preview lands late: play on from there, past that, before the end.
    else for (const at of running(101.25, 24)) { readings(s, [at]); stays(s, before, label + ' playing ' + at); }
    completes(s, kind, label);
  }
});

test('an end reached while the return from a preview is unresolved completes nothing until it is resolved', () => {
  for (const kind of ['movie', 'series']) for (const paused of [false, true]) {
    const s = playingLong(kind, paused), label = kind + ' ' + paused;
    s.preview('FF', to => to === 1997);
    s.v.ignoreSeeks = true;
    s.key('BACK');
    assert.equal(s.P.scrub.pending(), false);
    // Owned by the seek history, which may keep its own notes on it.
    const held = s.P.scrubReturn = {target:101}, before = snapshot(s);
    s.v.paused = false;
    for (const at of [1997.5, 1998.5, 1999.75, 2000]) { s.wait(1); s.time = at; s.fire('timeupdate'); }
    stays(s, before, label + ' timeupdate');
    s.v.seeking = true; reachEnd(s);
    s.v.seeking = false; s.fire('seeked'); reachEnd(s);
    s.wait(3); s.runTimers();
    stays(s, before, label + ' ended');
    assert.equal(s.P.scrubReturn, held, label + ': left to its owner');
    // The return lands and is resolved.
    s.v.ignoreSeeks = false; s.v.ended = false; s.time = 101; s.P.scrubReturn = null;
    s.fire('seeked'); s.fire('ended');
    stays(s, before, label + ' resolved');
    s.v.paused = false; s.advance(102);
    completes(s, kind, label);
  }
});

test('leaving during a preview or an unresolved return works at once or later, and nothing follows', () => {
  for (const kind of ['movie', 'series']) for (const state of ['preview', 'return']) for (const later of [false, true]) {
    const s = playingLong(kind), label = [kind, state, later].join(' ');
    s.preview('FF', to => to === 1997);
    if (state === 'return') { s.v.ignoreSeeks = true; s.key('BACK'); s.P.scrubReturn = {target:101}; }
    reachEnd(s);
    if (later) { s.wait(10); s.runTimers(); s.fire('ended'); }
    assert.equal(count(s.calls, 'back'), 0, label);
    s.key('STOP');
    assert.equal(count(s.calls, 'back'), 1, label);
    if (state === 'preview') assert.equal(place(s, kind), 101, label);
    const written = s.writes.length;
    s.P.scrubReturn = null;
    s.fire('ended'); s.runTimers();
    assert.equal(count(s.calls, 'back'), 1, label);
    assert.equal(s.relays.length, 1, label);
    assert.equal(s.writes.length, written, label);
  }
});

test('a preview started during the countdown cancels it for good, also for a callback already on its way', () => {
  for (const finish of ['none', 'Back', 'unresolved', 'resolved', 'OK']) {
    const s = playingLong('series');
    reachEnd(s);
    const late = countdowns(s)[0].fn;
    s.preview('RW', to => to < 1900);
    assert.equal(s.P.nextTimer, null, finish);
    assert.equal(countdowns(s).length, 0, finish);
    s.v.ended = false;
    if (finish === 'OK') s.key('ENTER');
    else if (finish !== 'none') {
      s.key('BACK');
      if (finish !== 'Back') s.P.scrubReturn = {target:2000};
      if (finish === 'resolved') { s.fire('seeked'); s.P.scrubReturn = null; }
    }
    late(); s.runTimers();
    assert.equal(s.relays.length, 1, finish + ': the next episode never loaded');
    assert.equal(s.P.item.id, 11, finish);
    // The end reached again counts again, and only that countdown.
    if (finish !== 'OK') continue;
    s.advance(1950);
    reachEnd(s);
    late();
    assert.equal(s.P.item.id, 11);
    countdowns(s)[0].fn();
    assert.equal(s.P.item.id, 12);
  }
  // A key that cannot start a preview leaves the countdown alone.
  const s = playingLong('series');
  reachEnd(s);
  s.v.duration = NaN;
  s.key('FF');
  assert.equal(s.P.scrub.pending(), false);
  assert.equal(countdowns(s).length, 1);
});

test('the countdown itself starts nothing during a preview or an unresolved return, nor afterwards', () => {
  for (const state of ['preview', 'return']) {
    const s = playingLong('series');
    reachEnd(s);
    const timer = countdowns(s)[0].fn;
    // Reached without the seek keys that would have cancelled it.
    if (state === 'preview') s.P.scrub.step(-1, 1); else s.P.scrubReturn = {target:101};
    timer();
    assert.equal(s.relays.length, 1, state);
    s.P.scrub.reset(); s.P.scrubReturn = null;
    timer();
    assert.equal(s.relays.length, 1, state + ' resolved');
    assert.equal(s.P.item.id, 11, state);
  }
});

test('an unresolved return never holds up a live channel', () => {
  const s = setup();
  s.App.__test.load({kind:'live', id:9, title:'Channel'});
  s.P.scrubReturn = {target:101};
  s.fire('ended');
  assert.equal(count(s.calls, 'back'), 1);
});

// The seek history's guard, simulated from the agreed contract only: it may
// offer acceptEnd(v), which clears the guard and returns true, or returns false.
function offerEnd(s, accepts) {
  const guard = {target:1997, asked:[], acceptEnd(v) {
    assert.equal(this, guard); assert.equal(v, s.v); assert.equal(arguments.length, 1);
    guard.asked.push({writes:s.writes.length, toasts:s.toasts.length, back:count(s.calls, 'back'), timer:s.P.nextTimer});
    if (guard.accepts) s.P.scrubReturn = null;
    return guard.accepts;
  }, accepts};
  return s.P.scrubReturn = guard;
}
// Lands at 1997 of 2000 s, by OK or by going back there, and plays to the end
// while the guard is still held.
function landsNearEnd(kind, finish, guard) {
  const s = playingLong(kind);
  if (finish === 'Back') s.time = 1997;
  s.preview(finish === 'OK' ? 'FF' : 'RW', finish === 'OK' ? to => to === 1997 : to => to < 1900);
  s.key(finish === 'OK' ? 'ENTER' : 'BACK');
  assert.equal(s.time, 1997);
  const held = guard(s);
  s.v.paused = false; s.fire('seeked');
  for (const at of [1997.5, 1998.5, 1999.75]) { s.wait(1); s.time = at; s.fire('timeupdate'); }
  return {s, held};
}

test('a real end the held return accepts completes at once, asked once and before anything else happens', () => {
  for (const kind of ['movie', 'series']) for (const finish of ['OK', 'Back']) {
    const label = kind + ' ' + finish, {s, held} = landsNearEnd(kind, finish, s => offerEnd(s, true));
    assert.equal(held.asked.length, 0, label + ': never asked by timeupdate');
    const before = snapshot(s);
    completes(s, kind, label);
    assert.deepEqual(held.asked, [{...before, back:0, timer:null}], label);
    assert.equal(s.P.scrubReturn, null, label);
  }
});

test('a held return that declines the end, or cannot tell, completes nothing and is left to its owner', () => {
  for (const kind of ['movie', 'series']) for (const finish of ['OK', 'Back']) {
    const label = kind + ' ' + finish, {s, held} = landsNearEnd(kind, finish, s => offerEnd(s, false));
    const before = snapshot(s);
    reachEnd(s); s.wait(3); s.runTimers();
    stays(s, before, label + ' declined');
    assert.equal(held.asked.length, 1, label);
    assert.equal(s.P.scrubReturn, held, label);
    // Each end reported is judged anew.
    held.accepts = true;
    completes(s, kind, label);
    assert.equal(held.asked.length, 2, label);

    const missing = landsNearEnd(kind, finish, s => s.P.scrubReturn = {target:1997});
    const kept = snapshot(missing.s);
    reachEnd(missing.s); missing.s.runTimers();
    stays(missing.s, kept, label + ' missing');
    assert.equal(missing.s.P.scrubReturn, missing.held, label);
  }
});

test('the held return is not asked about an end that cannot count anyway', () => {
  const cases = {
    preview(s) { s.preview('RW', to => to < 1900); },
    stale(s) { s.staleEnd = true; },
    restart(s) { s.restart(); },
    resume(s) { s.P.resumeAttempt = {target:300}; },
    start(s) { s.P.advanceCheck = {}; },
    reconnecting(s) { s.v.error = {code:2}; s.fire('error'); s.v.error = null; assert.ok(s.P.recovery); },
    suspended(s) { s.P.suspended = true; },
    loading(s) { s.P.startingMedia = true; },
    profile(s) { s.App.profileId = 'p2'; }
  };
  for (const kind of ['movie', 'series']) for (const name of Object.keys(cases)) {
    const s = playingLong(kind), label = kind + ' ' + name;
    s.time = 1997;
    cases[name](s);
    const held = offerEnd(s, true), before = snapshot(s);
    s.v.ended = !s.staleEnd; s.time = 2000;
    s.fire('ended');
    stays(s, before, label);
    assert.equal(held.asked.length, 0, label);
    assert.equal(s.P.scrubReturn, held, label);
  }
  const left = playingLong('series');
  left.key('STOP');
  const after = offerEnd(left, true), written = left.writes.length;
  reachEnd(left); left.runTimers();
  assert.equal(after.asked.length, 0);
  assert.equal(left.writes.length, written);
  assert.equal(left.relays.length, 1);
  // Live leaves as before, without asking.
  const live = setup();
  live.App.__test.load({kind:'live', id:9, title:'Channel'});
  const held = offerEnd(live, true);
  live.fire('ended');
  assert.equal(count(live.calls, 'back'), 1);
  assert.equal(held.asked.length, 0);
});

test('an accepted end lets no other countdown through, and a countdown never asks', () => {
  // A return that begins during the countdown stops it, whatever it would accept.
  const s = landsNearEnd('series', 'OK', s => offerEnd(s, true)).s;
  reachEnd(s);
  const timer = countdowns(s)[0].fn, later = offerEnd(s, true);
  timer();
  assert.equal(later.asked.length, 0);
  assert.equal(s.P.scrubReturn, later);
  s.P.scrubReturn = null; timer();
  assert.equal(s.relays.length, 1);
  assert.equal(s.P.item.id, 11);

  // A countdown cancelled by a preview stays cancelled after a later accepted end.
  const again = playingLong('series');
  reachEnd(again);
  const cancelled = countdowns(again)[0].fn;
  again.preview('RW', to => to < 1900);
  again.v.ended = false;
  again.key('BACK');
  offerEnd(again, true);
  reachEnd(again);
  cancelled();
  assert.equal(again.P.item.id, 11);
  assert.equal(countdowns(again).length, 1);
  countdowns(again)[0].fn();
  assert.equal(again.P.item.id, 12);
});
