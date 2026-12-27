// The picker in the real player: what it may download, what it applies and
// says, and when it must stop. The service, the clock and all captions are
// synthetic. See subtitle-picker-fixture.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const f = require('./subtitle-picker-fixture.cjs');
const {FILM, PAL, RELAY, ACCOUNT, references, move, fast, render, script, player} = f;

const plain = value => JSON.parse(JSON.stringify(value));
// The matcher's answers for the shapes used here, without its work.
const mark = cues => cues.length + ':' + cues.at(-1).start.toFixed(1);
const known = new Map();
const shape = (cues, answer) => { known.set(mark(cues), answer); return cues; };
const match = (tenths = 0, rate) => ({state:'match', tenths, ...(rate && {rate})});
const good = shape(f.good, match()), late = shape(move(f.good, 11.3), match(113)), quick = shape(fast(f.good), match(0, PAL));
const fair = shape(f.fair, match()), scenes = shape(f.scenes, {state:'changes'}), drifting = shape(f.drifting, {state:'changes'}), partial = shape(f.partial, {state:'partial'});
const verdict = cues => ({...(known.get(mark(cues)) || {state:'weak'})});
const open = (options = {}) => player({verdict, ...options});
const file = (id, cues, extra) => ({id, cues, downloads:1000 - id, ...extra});
const LATER = [file(1, scenes), file(2, late), file(3, good), file(4, fair), file(5, partial), file(6, drifting)];
const film = (options = {}) => { const s = open({files:LATER, ...options}); s.forward(100); s.wait(8000); return s; };
const lost = (s, from) => assert.deepEqual([s.media.length, s.seeks.length, s.calls.length], from || [0, 0, 0], 'no media read, seek, play or pause');
// Signs in as the login screen does: the change first, then one write of the account.
const signIn = (from, to, then) => (A, item) => {
  const account = {...to};
  A.resumeAccountChanged(from, account);
  A.store.set('iptv_creds', account);
  if (then) then(A, item);
};
const automatic = s => s.A.store.get(s.A.pk('velvo_auto_subtitles'), null);
const ledger = s => Object.values((s.A.store.get(s.A.pk('velvo_subtitle_checks'), null) || {accounts:{}}).accounts).flatMap(a => Object.values(a.entries)).map(e => plain(e.ids));

test('the best of three downloads is shown, not the first one, whatever the order', () => {
  for (const order of [[1, 2, 3], [3, 2, 1], [2, 3, 1]]) {
    const s = open({files:[scenes, late, good].map((cues, i) => ({id:i + 1, cues, downloads:100 - order.indexOf(i + 1)}))});
    s.wait(60000);
    assert.deepEqual(s.service.log, [], 'nothing before playback moves');
    s.at(100); s.wait(1000); s.at(100.2); s.wait(1000);
    assert.deepEqual(s.service.log, []);
    s.at(100.5); s.at(101); s.wait(8000);
    assert.deepEqual(s.downloads, order);
    assert.deepEqual([s.searches, s.service.most, s.saved, s.shown], [1, 1, 3, 'file 3']);
    lost(s);
    assert.equal(Object.keys(automatic(s).entries).length, 1, 'only the winner is stored');
    assert.equal(s.toasts.length, 0);
    s.menu();
    assert.equal(s.note, 'Timing matches the built-in subtitles.');
  }
});

test('with the real matcher: a copy for another speed wins and is only suggested, never applied', () => {
  const s = player({files:[file(1, f.scenes), file(2, fast(f.good)), file(3, f.unrelated)]});
  s.forward(100); s.wait(20000);
  assert.deepEqual([s.downloads, s.saved], [[1, 2, 3], 2]);
  assert.equal(s.toasts.at(-1), 'A timing suggestion is ready. Try it in the Subtitles menu.');
  assert.equal(s.A.externalSubtitle.automatic(s.item).text, f.srt(fast(f.good), 'file 2'), 'stored as downloaded');
  s.menu();
  assert.equal(s.note, 'Matches the built-in subtitles, but needs a timing change.');
  assert.match(s.text('sub-check-timing'), /Try suggested timing.*Speed 23\.976 → 25 fps · no shift/);
});

// The measured film: 1,404 captions made for another speed, a file with only
// the first 1,019 of them that ends at 6,336 s, and four built-in tracks.
const CUT = 1019, CUT_END = 6336;
const FILM_LINES = [...script(31, {count:CUT, last:CUT_END * PAL - 0.2}), ...script(32, {count:1404 - CUT, first:CUT_END * PAL + 5})];
const FILM_SUBS = [11, 12, 13, 14].map((seed, i) => ({lang:['tur', 'hin', 'ara', 'fra'][i], type:'altyazı', codec:'tx3g',
  samples:render(FILM_LINES, seed, {jitter:0.08 + i * 0.03}).map((c, n) => ({...c, offset:1000 + n * 20, size:20}))}));
const EXACT = render(FILM_LINES, 21, {jitter:0.05, merge:0, split:0, drop:0});
const PLACES = {early:4, middle:700, late:1300};

test('with the real matcher and player: a later file at another speed is best, and Try, Back, Keep and Undo move it as a whole', () => {
  for (const [tenths, about] of [[2, '0.2 s earlier'], [0, 'no shift']]) {
    const best = fast(EXACT, tenths / 10), cut = best.slice(0, CUT), raw = f.srt(best, 'file 3'), storage = new Map();
    assert.deepEqual([best.length, cut.length], [1404, CUT]);
    assert.ok(Math.abs(cut.at(-1).end - CUT_END) < 0.3);
    // Before the best one: the partial file, then one with a moved scene or one that fits less well.
    const second = tenths ? fast(FILM_LINES.map((c, i) => i < 500 ? c : {start:c.start + 4, end:c.end + 4}), 0.2) :
      fast(render(FILM_LINES, 22, {jitter:0.17, merge:0.2, split:0.1, drop:0.16}));
    const launch = () => {
      const s = player({storage, subs:FILM_SUBS, files:[file(1, cut), file(2, second), file(3, best)]});
      s.forward(100); s.wait(20000);
      return s;
    };
    // Whether captions from the whole film are on screen exactly when due.
    const due = (s, rate, shift, label) => {
      for (const [place, i] of Object.entries(PLACES)) {
        const has = time => { s.at(time); s.wait(100); return s.caption.split('\n').includes('file 3 ' + i); };
        const start = best[i].start * rate - shift, end = best[i].end * rate - shift;
        assert.ok(end < FILM);
        assert.deepEqual([has(start - 0.02), has(start + 0.02), has(end - 0.02), has(end + 0.02)], [false, true, true, false], `${label}, ${place}, ${about}`);
      }
    };
    const original = (s, label) => due(s, 1, 0, label), corrected = (s, label) => due(s, PAL, tenths / 10, label);
    const speed = s => s.body.querySelector('.st-rate').textContent;
    const attempt = s => {
      s.menu();
      assert.equal(s.note, 'Matches the built-in subtitles, but needs a timing change.');
      assert.ok(s.text('sub-check-timing').includes('Speed 23.976 → 25 fps · ' + about), s.text('sub-check-timing'));
      s.ok('sub-check-timing'); s.wait(900);
      assert.deepEqual([speed(s), s.out], ['Speed 23.976 → 25 fps', about]);
      corrected(s, 'preview');
    };

    let s = launch();
    assert.deepEqual([s.downloads, s.searches, s.saved], [[1, 2, 3], 1, 3]);
    assert.equal(s.toasts.at(-1), 'A timing suggestion is ready. Try it in the Subtitles menu.');
    original(s, 'before Try');
    const stored = JSON.stringify(automatic(s)), log = s.service.log.length;
    s.menu(); original(s, 'offered');
    attempt(s);
    s.press('BACK'); s.wait(400);
    assert.ok(!s.panel);
    original(s, 'Back');
    attempt(s);
    s.ok('timing-keep'); s.wait(100);
    assert.ok(!s.panel);
    corrected(s, 'kept');
    s.menu();
    assert.deepEqual([s.node('sub-check-timing'), s.note], [undefined, 'Timing matches the built-in subtitles.'], 'not suggested once kept');
    s.ok('sub-timing');
    assert.equal(s.text('timing-auto'), 'Undo sync');
    s.ok('timing-auto'); s.wait(100);
    assert.deepEqual([speed(s), s.out], ['', 'In sync']);
    s.press('BACK'); s.wait(400);
    original(s, 'Undo');
    attempt(s);
    s.ok('timing-keep'); s.wait(100);
    assert.equal(JSON.stringify(automatic(s)), stored, 'the saved file is untouched');
    assert.equal(s.A.externalSubtitle.automatic(s.item).text, raw);
    assert.equal(s.service.log.length, log, 'no further request');
    lost(s);

    // A kept timing lasts for one launch. The file is reused as downloaded.
    s = launch();
    assert.deepEqual([s.service.log, s.saved], [[], 3]);
    original(s, 'relaunch');
    attempt(s);
    s.ok('timing-keep'); s.wait(100);
    corrected(s, 'kept after relaunch');
    s.menu(); assert.equal(s.node('sub-check-timing'), undefined);
    assert.equal(s.A.externalSubtitle.automatic(s.item).text, raw);
    assert.deepEqual(s.service.log, []);
    lost(s);
  }
});

test('with the real matcher: a file that ends at 6336 s is never taken, at either speed', () => {
  const cut = fast(EXACT, 0.2).slice(0, CUT), native = EXACT.filter(c => c.end <= CUT_END);
  assert.equal(cut.length, CUT);
  for (const cues of [cut, native]) {
    const s = player({subs:FILM_SUBS, files:[file(1, cues)]});
    s.forward(100); s.wait(20000);
    assert.deepEqual([s.downloads, s.saved, s.shown, s.A.t(s.toasts.at(-1))], [[1], undefined, null, 'None of the subtitles checked fit this video.']);
    s.menu();
    assert.equal(s.node('sub-check-timing'), undefined);
    lost(s);
  }
});

test('the suggested correction goes through the timing panel: preview, Keep and Undo', () => {
  const s = film({files:[file(2, late)]});
  const finds = s.checks.length;
  s.menu();
  assert.match(s.text('sub-check-timing'), /11\.3 s earlier/);
  s.ok('sub-check-timing'); s.wait(500);
  assert.ok(s.panel);
  assert.equal(s.out, '11.3 s earlier');
  assert.equal(s.checks.length, finds, 'the answer is not worked out again');
  // Dropped with Back, it is still offered.
  s.press('BACK'); s.wait(400);
  s.menu(); s.ok('sub-check-timing'); s.wait(900);
  s.ok('timing-keep'); s.wait(100);
  assert.ok(!s.panel);
  s.menu();
  assert.equal(s.node('sub-check-timing'), undefined, 'not offered once kept');
  assert.equal(s.note, 'Timing matches the built-in subtitles.');
  assert.match(s.text('sub-timing'), /11\.3 s earlier/);
  assert.equal(s.A.externalSubtitle.automatic(s.item).text, f.srt(late, 'file 2'));
  s.ok('sub-timing'); s.ok('timing-auto'); s.wait(100); s.press('BACK'); s.wait(400);
  s.menu();
  assert.ok(s.node('sub-check-timing'), 'offered again after Undo');
  assert.equal(s.downloads.length, 1);
  lost(s);
});

test('a speed without an offset reaches the timing panel, and only for the captions it was found for', () => {
  const s = film({files:[file(1, quick)]}), T = s.A.subtitleTiming, open = T.open, opened = [];
  T.open = (el, value, on) => { opened.push(on); return open(el, value, on); };
  s.menu();
  assert.match(s.text('sub-check-timing'), /Speed 23\.976 → 25 fps · no shift/);
  s.ok('sub-check-timing');
  const answers = [];
  opened[0].sync(result => answers.push(plain(result)));
  s.wait(3000);
  assert.deepEqual([answers.length, opened.length], [1, 1]);
  // An answer still on its way when the captions change is dropped.
  s.press('BACK'); s.wait(400); s.menu();
  const row = s.node('sub-check-timing');
  s.ok('ps-1'); s.wait(100);
  row.onok(); s.wait(100);
  assert.equal(opened.length, 1, 'a row of a list that is gone does nothing');
});

test('no more downloads for the same copy on replay, relaunch or reconnect, with or without a winner', () => {
  const storage = new Map();
  let s = film({storage, files:[file(1, scenes), file(2, drifting), file(3, partial), file(4, good)]});
  assert.deepEqual([s.downloads, s.saved, s.A.t(s.toasts.at(-1))], [[1, 2, 3], undefined, 'None of the subtitles checked fit this video.']);
  s.R.back(); s.wait(200);
  s.again(); s.forward(200); s.wait(30000);
  assert.match((s.menu(), s.note), /used up/);
  assert.deepEqual([s.downloads.length, s.searches], [3, 1]);
  s = film({storage, files:[file(1, scenes), file(2, drifting), file(3, partial), file(4, good)]});
  assert.deepEqual([s.service.log, ledger(s)], [[], [[1, 2, 3]]], 'another launch');
  s.menu();
  assert.equal(s.note, 'The automatic downloads for this video are used up.');
  assert.match(s.text('sub-check'), /Check more subtitles.*Up to 7 downloads/);

  const won = new Map();
  film({storage:won});
  s = film({storage:won});
  assert.deepEqual([s.service.log, s.shown], [[], 'file 3'], 'checked again on the TV only');
  assert.ok(s.checks.length >= 1);
  s.menu();
  assert.equal(s.note, 'Timing matches the built-in subtitles.');
});

test('a download cut short still counts, and the rest go on in the next playback', () => {
  const storage = new Map();
  let s = open({storage, files:LATER, latency:1000});
  s.forward(100); s.wait(1500);                      // the first download is on its way
  assert.deepEqual(s.downloads, [1]);
  s.R.back(); s.wait(30000);
  assert.deepEqual([s.service.log.at(-1), s.downloads, ledger(s)], ['abort', [1], [[1]]]);
  s = film({storage});
  assert.deepEqual([s.downloads, ledger(s), s.saved], [[2, 3], [[1, 2, 3]], 3]);
});

test('Check more: seven further files at most, then none, and the better one takes over', () => {
  const bad = Array.from({length:12}, (_, i) => file(i + 1, [scenes, drifting, partial][i % 3]));
  bad[7] = file(8, good); bad[1] = file(2, fair);
  const s = film({files:bad});
  assert.deepEqual([s.downloads, s.saved], [[1, 2, 3], 2]);
  s.menu(); s.ok('sub-check');
  assert.equal(s.note, 'Checking subtitle timing…');
  assert.match(s.text('sub-check'), /Stop checking/);
  s.wait(3000); assert.equal(s.downloads.length, 3, 'waits for playback');
  s.forward(200); s.wait(700);
  assert.match(s.note, /^Checking subtitle timing… \(\d\/7\)$/);
  s.wait(20000);
  assert.deepEqual(s.downloads, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual([s.saved, s.note, s.key()], [8, 'Timing matches the built-in subtitles.', s.key()]);
  assert.ok(s.key(), 'the focus stays in the list');
  assert.equal(s.node('sub-check'), undefined, 'ten are the limit');
  assert.deepEqual(ledger(s), [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]]);
  assert.equal(s.shown, 'file 8');
  lost(s);
});

test('Check more can be stopped, keeps what is on screen, and says so when that is still best', () => {
  const s = film();
  s.menu(); s.ok('sub-check'); s.forward(200); s.wait(200);
  s.ok('sub-check'); s.wait(20000);
  const spent = s.downloads.length;
  assert.ok(spent <= 4);
  assert.equal(s.note, 'Timing matches the built-in subtitles.');
  s.ok('sub-check'); s.forward(300); s.wait(20000);
  assert.deepEqual([s.downloads.length, s.saved, s.note], [6, 3, 'The current subtitles are still the best match.']);
  assert.equal(new Set(s.downloads).size, 6);
});

test('a subtitle, Off or timing chosen by hand is never replaced: the better one is offered', () => {
  // Off.
  let s = film({files:[file(1, scenes), file(2, drifting), file(3, partial), file(4, good)]});
  s.menu(); s.ok('ps-1'); s.menu(); s.ok('sub-check'); s.press('BACK'); s.forward(200); s.wait(9000);
  assert.deepEqual([s.shown, s.saved], [null, undefined]);
  assert.equal(s.toasts.at(-1), 'Found subtitles that fit better. Choose them in the Subtitles menu.');
  s.menu();
  assert.equal(s.note, 'Found subtitles that fit better.');
  s.ok('sub-check-use'); s.wait(100);
  assert.deepEqual([s.shown, s.saved], ['file 4', 4]);
  s.menu(); assert.equal(s.node('sub-check-use'), undefined);

  // Saved by hand: it stays the one Velvo opens, and both can be chosen.
  const storage = new Map();
  const mine = (A, item) => A.externalSubtitle.save(item, {language:'en', release:'mine', id:90}, f.srt(late, 'mine'));
  s = film({storage, before:mine});
  assert.deepEqual([s.service.log, s.checks.length, s.shown], [[], 0, 'mine'], 'not even questioned');
  s.menu(); s.ok('sub-check'); s.forward(200); s.wait(20000);
  assert.deepEqual([s.shown, s.downloads.length], ['mine', 6]);
  s.menu(); s.ok('sub-check-use'); s.wait(100);
  assert.equal(s.shown, 'file 3');
  assert.match(s.A.externalSubtitle.get(s.item, true).text, /mine 0/);
  s.menu();
  assert.match(s.text('sub-saved-found'), /Found by Velvo/);
  s.ok('sub-saved'); s.wait(100); assert.equal(s.shown, 'mine');
  s = film({storage}); assert.equal(s.shown, 'mine');
  s.menu(); s.ok('sub-saved-found'); s.wait(100); assert.equal(s.shown, 'file 3');

  // An automatic one with a timing kept by hand.
  s = film({files:[file(1, late), file(2, scenes), file(3, drifting), file(4, good)]});
  s.menu(); s.ok('sub-check-timing'); s.wait(900); s.ok('timing-keep'); s.wait(100);
  s.menu(); s.ok('sub-check'); s.press('BACK'); s.forward(200); s.wait(9000);
  assert.equal(s.shown, 'file 1');
  s.menu(); assert.ok(s.node('sub-check-use')); assert.match(s.text('sub-timing'), /11\.3 s/);
});

test('choosing by hand while it works ends it, whatever answer is still on its way', () => {
  for (let ms = 0; ms <= 900; ms += 60) {
    const s = open({files:LATER});
    s.forward(100); s.wait(ms);
    s.menu(); s.ok('ps-1');
    const spent = s.downloads.length;
    s.forward(200); s.wait(60000);
    assert.deepEqual([s.shown, s.downloads.length], [null, spent], String(ms));
  }
});

test('leaving, another account, profile, key or setting, an error or a restart ends it at once', () => {
  const ends = {
    back:s => s.R.back(),
    account:s => { s.A.creds = {...ACCOUNT, user:'fixture-other'}; },
    profile:s => { s.A.profileId = 'other'; },
    key:s => s.A.externalSubtitle.saveKey('fixture-other'),
    off:s => { s.A.prefs.autoEnglishSubtitles = false; },
    language:s => { s.A.prefs.sub = 'tr'; },
    source:s => { s.video.mediaId = 'm2'; },
    error:s => { s.video.error = {code:4}; }
  };
  for (const [name, end] of Object.entries(ends)) for (const ms of [20, 80, 130, 220, 400]) {
    const s = open({files:LATER});
    s.forward(100); s.wait(ms);
    const spent = s.downloads.length, stored = s.storage.size;
    end(s);
    s.wait(60000);
    assert.equal(s.downloads.length, spent, name + ' ' + ms);
    assert.notEqual(s.A.externalSubtitle.automatic(s.item)?.id, 3, name + ' ' + ms);
    assert.ok(stored <= s.storage.size + 1);
    assert.equal(s.service.open, 0, name);
  }
});

test('a seek or a stall holds it: nothing is asked for or applied until playback moves again', () => {
  for (let ms = 60; ms <= 900; ms += 70) for (const stall of [false, true]) {
    const s = open({files:LATER});
    s.forward(100); s.wait(ms);
    if (stall) s.video.dispatch('waiting'); else { s.video.seeking = true; s.video.dispatch('seeking'); }
    s.wait(1);
    const spent = s.downloads.length, shown = s.layer.textContent;
    s.wait(20000);
    assert.equal(s.downloads.length, spent, 'held ' + ms);
    s.video.seeking = false; s.video.dispatch('seeked'); s.at(3000); s.wait(1000);
    assert.equal(s.downloads.length, spent, 'one position is not motion');
    s.at(3000.2); s.at(3000.5); s.at(3001); s.wait(20000);
    if (!spent && !stall) continue;                    // still searching: it ends, as nothing was spent
    assert.deepEqual([s.downloads, s.saved], [[1, 2, 3], 3], ms + (stall ? ' stall' : ' seek') + shown);
  }
});

test('a pause holds it, callbacks included, and nothing is lost or fetched twice however long it lasts', () => {
  for (let ms = 20; ms <= 900; ms += 55) for (const event of [true, false]) {
    const s = open({files:LATER}), label = ms + (event ? '' : ' before the event');
    s.forward(100); s.wait(ms);
    const spent = s.downloads.length, saved = s.saved, searched = s.searches, shown = s.layer.textContent;
    s.video.paused = true;
    if (event) s.video.dispatch('pause');
    s.wait(600000);
    assert.deepEqual([s.downloads.length, s.saved, s.searches, s.layer.textContent], [spent, saved, searched, shown], 'held ' + label);
    s.video.paused = false; s.video.dispatch('play'); s.video.dispatch('playing'); s.wait(5000);
    s.at(101.5); s.wait(5000);
    assert.deepEqual([s.downloads.length, s.saved], [spent, saved], 'one position is not motion ' + label);
    s.forward(102); s.wait(20000);
    assert.deepEqual([s.downloads, s.saved, s.shown], [[1, 2, 3], 3, 'file 3'], label);
    lost(s);
  }
});

// Requests are answered one by one from here on.
function step(options) {
  const s = open({files:LATER, ...options});
  s.service.auto = false;
  s.answer = () => { assert.ok(s.service.waiting.length, 'a request is waiting'); s.service.waiting.shift()(); s.wait(1000); };
  return s;
}

test('play events after a pause that was never announced need new movement as well', () => {
  for (const events of [['play', 'playing'], ['play'], ['playing']]) for (const at of [1, 2]) {
    const s = step();
    s.forward(100); s.wait(100); s.answer();           // the search
    if (at === 2) s.answer();                          // the grant of file 1
    s.video.paused = true; s.wait(5000);
    s.video.paused = false; events.forEach(name => s.video.dispatch(name));
    const log = s.service.log.length, label = events + ' ' + at;
    s.answer();
    assert.deepEqual([s.service.log.length, s.saved, s.layer.textContent], [log, undefined, ''], label);
    s.at(101.3); s.wait(5000);
    assert.deepEqual([s.service.log.length, s.saved], [log, undefined], 'one position ' + label);
    s.service.auto = true; s.forward(102); s.wait(8000);
    assert.deepEqual([s.service.log.filter(x => x !== 'search'), s.saved], [['download 1', 'file 1', 'download 2', 'file 2', 'download 3', 'file 3'], 3], label);
  }
});

test('movement from before an unannounced pause does not start a selection', () => {
  const s = open({files:LATER});
  s.at(100); s.at(100.2);
  s.video.paused = true; s.wait(5000); s.video.paused = false;
  s.video.dispatch('play'); s.video.dispatch('playing');
  s.at(100.5); s.wait(5000);
  assert.deepEqual(s.service.log, []);
  s.at(100.8); s.wait(8000);
  assert.equal(s.saved, 3);
});

test('a granted file is fetched only while playback runs, once, and never after a cancel', () => {
  for (const more of [false, true]) {
    const files = more ? [file(1, scenes), file(2, drifting), file(3, partial), file(4, good)] : [file(4, good)];
    const start = () => {
      const s = more ? film({files}) : step({files});
      if (more) {
        s.service.auto = false; s.answer = () => { s.service.waiting.shift()(); s.wait(1000); };
        s.menu(); s.ok('sub-check'); s.press('BACK');
      }
      s.forward(200); s.wait(1000); s.answer();
      assert.equal(s.service.log.at(-1), 'download 4');
      s.video.paused = true; s.video.dispatch('pause');
      s.answer(); s.wait(600000);
      assert.equal(s.service.log.at(-1), 'download 4', 'paused');
      return s;
    };
    let s = start();
    const kept = JSON.stringify([...s.storage]);
    assert.doesNotMatch(kept, /dl\.opensubtitles/, 'the grant is not stored');
    s.video.paused = false; s.video.dispatch('play'); s.video.dispatch('playing'); s.wait(5000);
    assert.equal(s.service.log.at(-1), 'download 4');
    s.service.auto = true; s.forward(300); s.wait(8000);
    assert.deepEqual([s.service.log.filter(x => / 4$/.test(x)), s.saved], [['download 4', 'file 4'], 4]);
    for (const end of [x => { x.menu(); x.ok('ps-1'); if (more) { x.menu(); x.ok('sub-check'); } }, x => x.R.back(), x => { x.A.creds = {...ACCOUNT, user:'fixture-other'}; }]) {
      s = start(); end(s);
      s.video.paused = false; s.forward(300); s.wait(20000);
      assert.deepEqual([s.service.log.filter(x => / 4$/.test(x)), s.saved], [['download 4'], undefined]);
    }
  }
  // A file chosen by hand does not wait for playback.
  const s = film({files:[file(3, good)], prefs:{autoEnglishSubtitles:false}});
  s.video.paused = true; s.video.dispatch('pause');
  s.menu(); s.ok('sub-online'); s.wait(1000);
  assert.deepEqual([s.service.log, s.A.externalSubtitle.get(s.item).id], [['search', 'download 3', 'file 3'], 3]);
});

test('an answer of the TV that comes late respects a timing panel opened or kept meanwhile', () => {
  const start = () => {
    const s = film({files:[file(1, late), file(2, scenes), file(3, drifting), file(4, good)]});
    assert.equal(s.saved, 1);
    s.menu(); s.ok('sub-check'); s.press('BACK');
    s.hold = true; s.forward(200); s.wait(9000);
    assert.deepEqual([s.held.length, s.downloads.length], [1, 4], 'chosen, but the TV has not answered');
    s.menu(); s.ok('sub-timing'); s.wait(100);
    return s;
  };
  const release = s => { s.hold = false; s.held.splice(0).forEach(cb => cb(null)); s.wait(1000); };
  // Open: the preview, its captions and the saved file stay.
  let s = start();
  s.ok('timing-auto'); s.wait(1000);
  release(s);
  assert.deepEqual([!!s.panel, s.out, s.saved], [true, '11.3 s earlier', 1]);
  assert.equal(s.toasts.at(-1), 'Found subtitles that fit better. Choose them in the Subtitles menu.');
  s.ok('timing-keep'); s.wait(100);
  assert.equal(s.shown, 'file 1');
  s.menu();
  assert.match(s.text('sub-timing'), /11\.3 s earlier/);
  s.ok('sub-timing'); s.ok('timing-auto'); s.wait(100);
  assert.equal(s.out, 'In sync', 'Undo still works');
  s.press('BACK'); s.wait(400);
  s.menu(); s.ok('sub-check-use'); s.wait(200);
  assert.deepEqual([s.shown, s.saved], ['file 4', 4]);
  // Kept before the answer.
  s = start();
  s.ok('timing-auto'); s.wait(1000); s.ok('timing-keep'); s.wait(100);
  release(s);
  assert.deepEqual([s.shown, s.saved], ['file 1', 1]);
  s.menu(); assert.ok(s.node('sub-check-use')); assert.match(s.text('sub-timing'), /11\.3 s earlier/);
  // Dropped with Back before the answer: nothing stands in the way.
  s = start();
  s.ok('timing-auto'); s.wait(1000); s.press('BACK'); s.wait(400);
  release(s);
  assert.deepEqual([s.shown, s.saved, s.panel], ['file 4', 4, null]);
  // Off, or leaving, before the answer.
  s = start();
  s.press('BACK'); s.wait(400); s.hold = false; s.menu(); s.ok('ps-1'); release(s);
  assert.deepEqual([s.shown, s.saved], [null, 1]);
  s = start(); s.A.creds = {...ACCOUNT, user:'fixture-other'}; release(s); s.A.creds = ACCOUNT;
  assert.equal(s.saved, 1);
});

test('a timing kept by hand protects the subtitle, also at zero, until another one is chosen', () => {
  const files = [file(1, late), file(2, scenes), file(3, drifting), file(4, good)];
  const more = s => { s.menu(); s.ok('sub-check'); s.wait(400); s.press('BACK'); };
  const release = s => { s.hold = false; s.held.splice(0).forEach(cb => cb(null)); s.wait(1000); };
  const zero = s => {
    s.menu(); s.ok('sub-timing'); s.ok('timing-reset'); s.ok('timing-keep'); s.wait(100);
    assert.equal(s.panel, null);
  };
  const stays = (s, label) => {
    assert.deepEqual([s.shown, s.saved], ['file 1', 1], label);
    assert.equal(s.toasts.at(-1), 'Found subtitles that fit better. Choose them in the Subtitles menu.', label);
    s.menu();
    assert.ok(s.node('sub-check-use'), label);
  };
  // The answer of the TV comes after Keep: a timing and then none, or none at once.
  for (const first of [true, false]) {
    const s = film({files});
    more(s); s.hold = true; s.forward(200); s.wait(9000);
    assert.deepEqual([s.held.length, s.downloads.length], [1, 4]);
    if (first) { s.menu(); s.ok('sub-timing'); s.ok('timing-auto'); s.wait(1000); s.ok('timing-keep'); s.wait(100); }
    zero(s); release(s);
    stays(s, String(first));
    s.ok('sub-check-use'); s.wait(200);
    assert.deepEqual([s.shown, s.saved], ['file 4', 4]);
  }
  // Kept long before, and through a restart in place or a reconnect.
  const between = {
    nothing() {},
    restart(s) { s.menu(); s.press('BACK'); s.ok('p-restart'); s.wait(500); s.forward(0); s.wait(500); },
    reconnect(s) {
      s.video.error = {code:2}; s.video.dispatch('error'); s.wait(1);
      s.video.error = null; s.video.mediaId = 'm2'; s.ready();
    }
  };
  for (const [name, act] of Object.entries(between)) {
    const s = film({files});
    zero(s);
    s.menu(); assert.match(s.text('sub-check-timing'), /11\.3 s earlier/, 'the suggestion is another matter');
    act(s); s.forward(300); s.wait(1000);
    more(s); s.forward(400); s.wait(9000);
    assert.equal(s.downloads.length, 4, name);
    stays(s, name);
  }
  // Undo offers the suggestion again. The file stays the viewer's choice.
  let s = film({files});
  s.menu(); s.ok('sub-check-timing'); s.wait(900); s.ok('timing-keep'); s.wait(100);
  s.menu(); s.ok('sub-timing'); s.ok('timing-auto'); s.wait(100); s.press('BACK'); s.wait(400);
  s.menu(); assert.match(s.text('sub-check-timing'), /11\.3 s earlier/);
  more(s); s.forward(200); s.wait(9000);
  stays(s, 'Undo');
  // Only a look, or a new playback, protects nothing.
  s = film({files});
  s.menu(); s.ok('sub-timing'); s.press('BACK'); s.wait(400);
  more(s); s.forward(200); s.wait(9000);
  assert.deepEqual([s.shown, s.saved], ['file 4', 4]);
  s = film({files});
  zero(s); s.R.back(); s.wait(200); s.again(); s.forward(200); s.wait(3000);
  more(s); s.forward(300); s.wait(9000);
  assert.deepEqual([s.shown, s.saved], ['file 4', 4]);
});

test('a saved file without a number is found by its release, or the viewer is asked first', () => {
  const legacy = release => (A, item) => A.externalSubtitle.save(item, {language:'en', release}, f.srt(good, 'mine'));
  const files = [file(2, fair, {release:'Fixture 2020 Other'}), file(3, good, {release:'Fixture 2020 Mine'}), file(4, scenes)];
  let s = film({files, before:legacy('Fixture 2020 Mine')});
  s.menu(); s.ok('sub-check'); s.forward(200); s.wait(20000);
  assert.deepEqual([s.downloads, s.shown], [[2, 4], 'mine']);
  for (const release of ['', undefined, 'Fixture 2020 mine', 'Fixture']) for (const off of [false, true]) {
    s = film({files, before:legacy(release)});
    if (off) { s.menu(); s.ok('ps-1'); }
    s.menu(); s.ok('sub-check'); s.forward(200); s.wait(20000);
    assert.deepEqual(s.downloads, [], 'nothing is spent before the warning');
    assert.equal(s.note, 'The number of your saved subtitles is unknown, so this may download the same file again.');
    assert.match(s.text('sub-check'), /Check anyway.*Up to 10 downloads/);
    s.ok('sub-check'); s.forward(300); s.wait(20000);
    assert.deepEqual([s.downloads, s.shown], [[2, 3, 4], off ? null : 'mine']);
  }
  // The warning goes once the file has been replaced by a known one.
  s = film({files, before:legacy('')});
  s.menu(); s.ok('sub-check'); s.forward(200); s.wait(20000);
  assert.match(s.note, /is unknown/);
  s.ok('sub-online'); s.wait(1000); s.ok('sub-online-result-0'); s.wait(1000); s.menu();
  assert.equal(s.downloads.length, 1);
  assert.doesNotMatch(s.note || '', /is unknown/);
  assert.match(s.text('sub-check'), /Check more subtitles/);
  // An automatic file of an earlier version has neither.
  const storage = new Map();
  s = film({storage, files:[file(3, good)]});
  const name = 'velvo_auto_subtitles_' + s.A.profileId;
  storage.set(name, storage.get(name).replace(/"id":3,/, '')); storage.delete('velvo_subtitle_checks_' + s.A.profileId);
  assert.doesNotMatch(storage.get(name), /"id":/);
  s = film({storage, files});
  assert.deepEqual([s.service.log, s.shown], [[], 'file 3'], 'no automatic download');
  s.menu(); s.ok('sub-check'); s.press('BACK'); s.forward(200); s.wait(20000);
  assert.deepEqual([s.downloads, s.toasts.at(-1)], [[], 'The number of your saved subtitles is unknown, so this may download the same file again.']);
  // A search by hand is as before.
  s.menu(); s.ok('sub-online'); s.wait(1000);
  s.ok('sub-online-result-0'); s.wait(1000);
  assert.equal(s.downloads.length, 1);
});

test('a legacy file counts by its release although one with the same text has a number', () => {
  const text = f.srt(good, 'file 4');
  const start = (row, files) => {
    const storage = new Map();
    film({storage, files:[file(4, good)]});            // found by Velvo, with its number
    storage.delete('velvo_subtitle_checks_p1');
    const s = film({storage, files, before(A, item) { if (row) A.externalSubtitle.save(item, {language:'en', ...row}, text); }});
    assert.equal(s.A.externalSubtitle.automatic(s.item).id, 4);
    s.menu(); s.ok('sub-check'); s.forward(200); s.wait(20000);
    return s;
  };
  const files = [file(3, good, {release:'Fixture 2020 Mine'}), file(4, good), file(5, scenes)];
  let s = start({release:'Fixture 2020 Mine'}, files);
  assert.deepEqual([s.downloads, s.shown], [[5], 'file 4'], 'neither the legacy file nor the known one again');
  for (const release of ['', undefined, 'Fixture 2020 Gone']) {
    s = start({release}, files);
    assert.deepEqual([s.downloads, s.note], [[], 'The number of your saved subtitles is unknown, so this may download the same file again.'], String(release));
  }
  // Every number counts, and a known file on screen is not taken for a legacy one.
  s = start({release:'Fixture 2020 Mine', id:3}, files);
  assert.deepEqual(s.downloads, [5]);
  s = start(null, files);
  assert.deepEqual([s.downloads, s.shown], [[3, 5], 'file 4']);
});

test('changing the key and back ends a selection of the first one', () => {
  const s = step();
  s.forward(100); s.wait(100); s.answer();
  s.A.externalSubtitle.saveKey('fixture-other'); s.A.externalSubtitle.saveKey('fixture-key');
  s.service.auto = true; s.service.waiting.splice(0).forEach(fn => fn()); s.wait(20000);
  assert.deepEqual([s.service.log, s.saved], [['search', 'download 1', 'abort'].slice(0, s.service.log.length), undefined]);
  assert.ok(!s.service.log.includes('file 1'));
});

test('while paused the list, a manual choice, the timing panel and Stop work as before', () => {
  const s = film({files:[file(1, late), ...LATER.slice(3)]});
  s.video.paused = true; s.video.dispatch('pause');
  const log = s.service.log.length;
  s.menu(); s.ok('sub-check'); s.wait(5000);
  assert.deepEqual([s.service.log.length, s.A.t(s.toasts.at(-1))], [log, 'Subtitles can be checked while the video plays.']);
  s.menu(); s.ok('sub-timing'); s.ok('timing-auto'); s.wait(3000);
  assert.equal(s.out, '11.3 s earlier', 'Sync works on a paused video');
  s.ok('timing-keep'); s.wait(100);
  s.menu(); assert.match(s.text('sub-timing'), /11\.3 s earlier/);
  s.video.paused = false; s.ok('sub-check'); s.forward(200); s.wait(100);
  s.video.paused = true; s.video.dispatch('pause');
  const spent = s.downloads.length;
  s.menu(); assert.match(s.text('sub-check'), /Stop checking/);
  s.ok('sub-check'); s.video.paused = false; s.forward(300); s.wait(20000);
  assert.equal(s.downloads.length, spent);
  // Off by hand during a pause ends it for good.
  const o = open({files:LATER});
  o.forward(100); o.wait(180);
  o.video.paused = true; o.video.dispatch('pause'); o.wait(1000);
  o.menu(); o.ok('ps-1'); o.video.paused = false; o.forward(200); o.wait(20000);
  assert.deepEqual([o.downloads.length <= 1, o.shown], [true, null]);
});

test('switching to another account and back spends nothing again and stores no login', () => {
  const xtream = (user, pass = 'fixture-secret', base = 'http://one.fixture:8080') => ({type:'xtream', base, user, pass});
  const m3u = url => ({type:'m3u', url});
  const get = (user, pass = 'fixture-secret') => m3u('http://lists.fixture/get.php?username=' + user + '&password=' + pass + '&type=m3u_plus');
  for (const [first, second] of [
    [xtream('fixture-anna'), xtream('fixture-bert')],
    [xtream('fixture-anna'), xtream('fixture-anna', 'fixture-secret', 'http://two.fixture')],
    [get('fixture-anna'), get('fixture-bert')],
    [xtream('fixture-anna'), get('fixture-anna')]
  ]) {
    const storage = new Map();
    let last = null;
    const run = creds => {
      const s = film({storage, creds, files:[file(1, scenes), file(2, drifting), file(3, partial)],
        before:signIn(last, creds)});
      last = creds;
      return s.downloads;
    };
    const label = JSON.stringify([first, second]);
    assert.deepEqual([run(first), run(second), run(first), run(second)], [[1, 2, 3], [1, 2, 3], [], []], label);
    const text = [...storage].filter(([name]) => name !== 'iptv_creds').map(pair => pair.join('=')).join('\n');
    assert.doesNotMatch(text, /fixture-(?:anna|bert|secret|token)|(?:one|two|lists)\.fixture|get\.php/, 'no login or address');
    // A new password is the same account, not a new allowance.
    if (first.pass) assert.deepEqual(run({...first, pass:'fixture-changed'}), [], label);
    // Another profile and a deleted one start with nothing.
    const {A} = open({storage, creds:last});
    assert.ok(storage.has('velvo_subtitle_checks_' + A.profileId));
    A.profiles.remove(A.profileId);
    assert.ok(!storage.has('velvo_subtitle_checks_' + A.profileId));
  }
});

test('a list without a username is an account of its own until the next sign-in', () => {
  const list = n => ({type:'m3u', url:'http://lists.fixture/fixture-token-' + n + '/list.m3u?token=fixture-secret-' + n});
  const storage = new Map(), files = [file(1, scenes), file(2, drifting), file(3, partial)];
  let last = null;
  const run = creds => {
    const from = last;
    last = creds;
    return film({storage, creds, files, before:signIn(from, creds)}).downloads.length;
  };
  assert.deepEqual([run(list(1)), run(list(1)), run(list(2)), run(list(2))], [3, 0, 3, 0], 'the same host, apart, each remembered');
  assert.deepEqual([run(ACCOUNT), run(list(1)), run(ACCOUNT)], [3, 3, 0], 'a new sign-in to the list starts over, a username does not');
  for (let i = 0; i < 6; i++) run(list(i));
  assert.equal(run(ACCOUNT), 0, 'lists that cannot return take no place');
  const text = [...storage].filter(([name]) => name !== 'iptv_creds').map(pair => pair.join('=')).join('\n');
  assert.doesNotMatch(text, /fixture-(?:token|secret)|lists\.fixture/);
  const record = JSON.parse(storage.get('velvo_subtitle_checks_' + open({storage}).A.profileId));
  assert.ok(Object.values(record.accounts).filter(account => account.anonymous).length <= 1);
});

test('Another account gets neither the saved winner nor the download record', () => {
  const storage = new Map(), other = {...ACCOUNT, user:'fixture-second'};
  assert.equal(film({storage}).saved, 3);
  let s = open({storage, creds:other, files:[], before:signIn(ACCOUNT, other)});
  assert.deepEqual([s.saved, plain(s.A.externalSubtitle.checked(s.item))], [undefined, []]);
  // Back again: the winner's scope has ended, as for all such data, but its downloads still count.
  s = film({storage, before:signIn(other, ACCOUNT)});
  assert.deepEqual([s.saved, s.downloads, plain(s.A.externalSubtitle.checked(s.item))], [undefined, [], [1, 2, 3]]);
});

// Subtitles saved by hand, by the number of their list or account.
const LIST = n => ({type:'m3u', url:'http://lists.fixture/fixture-token-' + n + '/list.m3u?token=fixture-secret-' + n});
const byHand = (A, item, text, row) => A.externalSubtitle.save(item, {language:'en', release:'mine', id:3, ...row}, f.srt(good, text));
const OLD_NAME = 'velvo_external_subtitles_p1', OLD_KEY = JSON.stringify(['movie', '1', 'mp4', 'Fixture', 0, 0]);
const legacy = (text, extra) => JSON.stringify({[OLD_KEY]:{text:f.srt(good, text), language:'en', release:'mine', added:1, ...extra}});
const noLogin = storage => assert.doesNotMatch([...storage].filter(([name]) => name !== 'iptv_creds').map(pair => pair.join('=')).join('\n'),
  /fixture-(?:token|secret|anna|password|changed|user)|lists\.fixture/, 'no login or address');

test('a subtitle saved by hand belongs to its account, also between lists of one host', () => {
  for (const [first, second] of [[LIST(1), LIST(2)], [ACCOUNT, {...ACCOUNT, user:'fixture-second'}], [ACCOUNT, LIST(1)]]) {
    const storage = new Map(), files = [file(2, fair), file(3, good)];
    let s = film({storage, creds:first, files, before:(A, item) => byHand(A, item, 'one')});
    assert.deepEqual([s.shown, s.downloads], ['one', []]);
    s = film({storage, creds:first, files});
    assert.equal(s.shown, 'one', 'kept across launches');
    // The other account has nothing at hand, so nothing is left out either.
    s = film({storage, creds:second, files, before:signIn(first, second)});
    assert.deepEqual([s.downloads, s.shown], [[2, 3], 'file 3']);
    s.menu(); assert.equal(s.node('sub-saved-found'), undefined);
    assert.ok(storage.get(OLD_NAME).includes('one 0'), 'and nothing is deleted');
    // Its own file for the same place in the list replaces nothing.
    byHand(s.A, s.item, 'two');
    assert.match(s.A.externalSubtitle.get(s.item).text, /two 0/);
    for (const text of ['one 0', 'two 0']) assert.ok(storage.get(OLD_NAME).includes(text));
    noLogin(storage);
  }
});

test('subtitles saved by an earlier version stay with the account in use, and only with it', () => {
  const list = LIST(1), other = LIST(2), scope = 'velvo_resume_account_scope';
  for (const known of [true, false]) {
    const saved = legacy('mine'), storage = new Map([[OLD_NAME, saved], ['velvo_external_subtitles_p2', saved], ['iptv_creds', JSON.stringify(list)]]);
    if (known) storage.set(scope, '"fixture-scope-0001"');
    for (let i = 0; i < 2; i++) {
      const s = film({storage, creds:list, files:[file(4, good)]});
      assert.deepEqual([s.shown, s.downloads, storage.get(OLD_NAME)], ['mine', [], saved], 'usable, not rewritten');
    }
    let s = film({storage, creds:list, files:[], before(A) { A.profileId = 'p2'; }});
    assert.equal(s.shown, 'mine', 'in every profile');
    s = film({storage, creds:other, files:[file(4, good)], before:signIn(list, other)});
    assert.deepEqual([s.downloads, s.shown, storage.get(OLD_NAME)], [[4], 'file 4', saved]);
    s.A.profileId = 'p2';
    assert.equal(s.A.externalSubtitle.get(s.item), undefined);
    noLogin(storage);
  }
  // The account changes before anything was played, or nobody is signed in.
  for (const from of [list, null]) {
    const storage = new Map([[OLD_NAME, legacy('mine')], ['iptv_creds', JSON.stringify(from)]]);
    const s = film({storage, creds:other, files:[], before:signIn(from, other)});
    assert.deepEqual([s.A.externalSubtitle.get(s.item), storage.has(OLD_NAME)], [undefined, true]);
  }
  // Saving again replaces the old one for good.
  const storage = new Map([[OLD_NAME, legacy('mine')], ['iptv_creds', JSON.stringify(list)]]);
  const s = film({storage, creds:list, files:[], before:(A, item) => byHand(A, item, 'new')});
  assert.equal(s.shown, 'new');
  assert.ok(!storage.get(OLD_NAME).includes('mine 0'));
});

test('only a new password keeps the subtitles saved by hand, any other or unclear difference does not', () => {
  const m3u = rest => ({type:'m3u', url:'http://lists.fixture/' + rest}), x = rest => ({...ACCOUNT, base:'http://one.fixture', ...rest});
  const user = 'username=fixture-anna', old = 'password=fixture-secret-1', next = 'password=fixture-secret-2';
  for (const [from, to, kept] of [
    [x(), x({pass:'fixture-changed'}), true], [x({base:'http://one.fixture/a'}), x({base:'http://one.fixture/a', pass:'fixture-changed'}), true],
    [m3u('get.php?' + user + '&' + old), m3u('get.php?' + user + '&' + next), true], [m3u('a/b?' + old + '&' + user + '&x=1'), m3u('a/b?' + next + '&' + user + '&x=1'), true],
    // Another server, port, scheme, path or user, also with a new password.
    ...[{base:'http://two.fixture'}, {base:'http://one.fixture:81'}, {base:'https://one.fixture'}, {base:'http://one.fixture/b'}, {user:'x'}]
      .flatMap(rest => [[x(), x(rest), false], [x(), x({...rest, pass:'fixture-changed'}), false]]),
    [x(), x({pass:''}), false], [x(), m3u('get.php?' + user + '&' + next), false],
    ...[['get.php?' + user + '&' + old, 'other.php?' + user + '&' + old], ['get.php?' + user + '&' + old, 'other.php?' + user + '&' + next],
      ['get.php?' + user + '&' + old, 'get.php?' + user + '&' + old + '&output=ts'], ['get.php?' + user + '&' + old + '&output=ts', 'get.php?' + user + '&' + next + '&output=hls'],
      ['get.php?' + user + '&' + old, 'get.php?' + next + '&' + user], ['get.php?' + user + '&' + old, 'get.php?' + user + '&password='],
      // Which one is the password is not clear, or whose it is.
      ['get.php?' + user + '&' + old + '&' + old, 'get.php?' + user + '&' + old + '&' + next], ['get.php?' + user + '&' + old + '&PASSWORD=a', 'get.php?' + user + '&' + next + '&PASSWORD=a'],
      ['get.php?' + user + '&' + old + '&%70assword=a', 'get.php?' + user + '&' + next + '&%70assword=a'], ['get.php?' + user + '&' + old + ';a=1', 'get.php?' + user + '&' + next + ';a=1'],
      ['get.php?' + old, 'get.php?' + next], ['get.php?username=&' + old, 'get.php?username=&' + next], ['get.php?' + user + '&' + user + '&' + old, 'get.php?' + user + '&' + user + '&' + next],
      ['get.php#?' + user + '&' + old, 'get.php#?' + user + '&' + next], ['get.php?' + user + '&' + old + '#a', 'get.php?' + user + '&' + next + '#a'],
      ['get.php?' + user + '&token=1', 'get.php?' + user + '&token=2']].map(([a, b]) => [m3u(a), m3u(b), false]),
    [{type:'m3u', url:'http://a:b@lists.fixture/l?' + user + '&' + old}, {type:'m3u', url:'http://a:b@lists.fixture/l?' + user + '&' + next}, false],
    [LIST(1), LIST(2), false]
  ]) {
    for (const old of [true, false]) {
      const storage = new Map([['iptv_creds', JSON.stringify(from)]]);
      if (old) storage.set(OLD_NAME, legacy('mine'));
      let s = film({storage, creds:from, files:[], before:(A, item) => { if (!old) byHand(A, item, 'mine'); }});
      assert.equal(s.shown, 'mine');
      s = film({storage, creds:to, files:[], before:signIn(from, to)});
      assert.equal(s.shown, kept ? 'mine' : null, JSON.stringify([from, to, old]));
      noLogin(storage);
      // Twice in a row, and still there in the launch after it.
      const last = to.type === 'm3u' ? {...to, url:to.url.replace('secret-2', 'secret-3')} : {...to, pass:'fixture-last'};
      if (!kept) continue;
      assert.equal(film({storage, creds:last, files:[], before:signIn(to, last)}).shown, 'mine');
      assert.equal(film({storage, creds:last, files:[]}).shown, 'mine');
      // The next account gets none of it.
      assert.equal(film({storage, creds:LIST(7), files:[], before:signIn(last, LIST(7))}).shown, null);
    }
  }
});

test('storage that refuses the owner hides no subtitle and shows none to the next account', () => {
  const list = LIST(1), other = LIST(2);
  const start = () => {
    const storage = new Map([[OLD_NAME, legacy('mine')], ['iptv_creds', JSON.stringify(list)]]), set = storage.set;
    storage.full = true;
    storage.set = function (name, value) { if (this.full && /owner|scope/.test(name)) throw new Error('full'); return set.call(this, name, value); };
    return storage;
  };
  const storage = start(), s = film({storage, creds:list, files:[]});
  assert.equal(s.shown, 'mine');
  assert.equal(byHand(s.A, s.item, 'new'), false, 'and nothing is said to be saved that is not');
  s.A.creds = other;
  s.A.resumeAccountChanged(list, other);
  s.A.store.set('iptv_creds', other);
  assert.equal(s.A.externalSubtitle.get(s.item), undefined);
  storage.full = false;
  assert.equal(s.A.externalSubtitle.get(s.item), undefined, 'once it works again as well');
});

// Storage that throws for the names in refuse.
function stubborn(entries) {
  const storage = new Map(entries), set = storage.set;
  storage.refuse = null;
  storage.set = function (name, value) { if (this.refuse && this.refuse.test(name)) throw new Error('full'); return set.call(this, name, value); };
  return storage;
}

test('whatever storage refuses while the account changes, no later launch shows the files of another one', () => {
  const pairs = [[LIST(1), LIST(2)], [ACCOUNT, {...ACCOUNT, user:'fixture-second'}], [ACCOUNT, LIST(1)]];
  const creds = /^iptv_creds$/, only = /^(?!iptv_creds$)/, all = /./;
  const saved = storage => JSON.parse(storage.get('iptv_creds'));
  const scope = s => s.A.accountStoreScope(false, true);
  for (const [first, second] of pairs) for (const old of [true, false]) for (const known of old ? [true, false] : [true]) {
    for (const refuse of [/scope/, /owner/, /scope|owner/, creds, only, all]) for (const lifted of [true, false]) {
      const label = JSON.stringify([first.type, second.type, old, known, String(refuse), lifted]);
      const storage = stubborn([['iptv_creds', JSON.stringify(first)], ['sahne_profiles', '[{"id":"p1","name":"Fixture","color":0}]'], ['sahne_active', '"p1"']]);
      if (old) storage.set(OLD_NAME, legacy('one'));
      let before;
      // known: the first account has used its files with this version.
      if (known) {
        const s = film({storage, creds:first, files:[file(3, good)], before:(A, item) => { if (!old) byHand(A, item, 'one'); }});
        assert.equal(s.shown, 'one', label);
        before = scope(s);
      }
      storage.refuse = refuse;
      let s = player({verdict, storage, creds:second, files:[], before:signIn(first, second)});
      assert.equal(s.A.externalSubtitle.get(s.item), undefined, 'at once ' + label);
      const kept = refuse === creds || refuse === all;
      if (lifted) storage.refuse = null;
      // The next launch goes by the account storage has.
      const now = saved(storage);
      assert.equal(now.type === first.type && now.user === first.user && now.url === first.url, kept, label);
      s = player({verdict, storage, creds:now, files:[]});
      assert.equal(s.A.externalSubtitle.get(s.item)?.text.includes('one 0'), kept || undefined, 'launch ' + label);
      if (kept) {
        if (known) assert.equal(scope(s), before, 'a sign-in that was not saved costs the first account nothing ' + label);
        continue;
      }
      if (before) assert.notEqual(scope(s), before, label);
      // And back: the first account gets nothing of the second.
      storage.refuse = null;
      byHand(s.A, s.item, 'two');
      storage.refuse = refuse;
      s = player({verdict, storage, creds:first, files:[], before:signIn(second, first)});
      assert.equal(s.A.externalSubtitle.get(s.item), undefined, 'back ' + label);
      if (lifted) storage.refuse = null;
      s = player({verdict, storage, creds:saved(storage), files:[]});
      assert.equal(s.A.externalSubtitle.get(s.item), undefined, 'back, launch ' + label);
      for (const text of ['one 0', 'two 0']) assert.ok(storage.get(OLD_NAME).includes(text), 'nothing is deleted ' + label);
      noLogin(storage);
    }
  }
});

test('the login screen, an edit and signing out keep the files with their account', () => {
  const storage = stubborn([[OLD_NAME, legacy('mine')], ['iptv_creds', JSON.stringify(ACCOUNT)]]);
  const s = player({verdict, storage, files:[]}), text = () => (s.A.externalSubtitle.get(s.item) || {text:''}).text;
  s.A.api = (params, cb) => cb(null, {user_info:{auth:1}});
  const login = (fields, edit) => {
    s.R.root('before'); s.R.go('login', edit && {edit:true});
    for (const [id, value] of Object.entries(fields)) s.body.querySelector('#' + id).value = value;
    s.A.screens.home = s.A.screens.before;
    s.ok('l-go');
  };
  const stored = () => JSON.parse(storage.get('iptv_creds'));
  assert.match(text(), /mine 0/);
  const full = {'l-url':'fixture-provider', 'l-user':'fixture-user', 'l-pass':'fixture-password'};
  login(full, true);                                   // saved again without a change
  assert.match(text(), /mine 0/);
  const scope = s.A.accountStoreScope(false);
  login(full, true);
  assert.deepEqual([s.A.accountStoreScope(false), text().includes('mine 0')], [scope, true]);
  login({...full, 'l-pass':'fixture-changed'}, true);
  assert.match(text(), /mine 0/, 'a new password');
  assert.deepEqual([stored().pass, s.A.creds.pass], ['fixture-changed', 'fixture-changed']);
  s.A.api = (params, cb) => cb('fixture');             // a sign-in that fails changes nothing
  login({...full, 'l-user':'fixture-second'}, true);
  assert.match(text(), /mine 0/);
  s.A.api = (params, cb) => cb(null, {user_info:{auth:1}});
  storage.refuse = /scope|owner/;
  login({...full, 'l-user':'fixture-second'}, true);
  assert.deepEqual([stored().user, text()], ['fixture-second', '']);
  // Signed out: the same login is a new sign-in.
  storage.refuse = null;
  byHand(s.A, s.item, 'two');
  assert.match(text(), /two 0/);
  s.R.root('settings'); s.ok('tab-account'); s.ok('set-logout');
  const yes = s.body.descendants().find(n => n.onok && /Yes|Evet/.test(n.textContent));
  yes.onok();
  assert.deepEqual([storage.get('iptv_creds'), s.A.creds, text()], ['null', null, '']);
  login({...full, 'l-user':'fixture-second', 'l-pass':'fixture-password'});
  assert.deepEqual([stored().user, text()], ['fixture-second', '']);
  assert.match(storage.get(OLD_NAME), /mine 0/);
  assert.match(storage.get(OLD_NAME), /two 0/);
  noLogin(storage);
});

test('downloads count for one endpoint, and an unusual address counts until the next sign-in', () => {
  const m3u = rest => ({type:'m3u', url:'http://lists.fixture/' + rest}), x = base => ({...ACCOUNT, base});
  const list = 'get.php?username=fixture-anna&password=fixture-secret-1', files = [file(1, scenes), file(2, drifting), file(3, partial)];
  for (const [first, second, back] of [
    [x('http://one.fixture'), x('http://one.fixture:81'), 0], [x('http://one.fixture'), x('https://one.fixture'), 0],
    [m3u(list), m3u(list + '&type=m3u_plus&output=ts'), 0], [m3u(list), x('http://lists.fixture'), 0],
    // A path or another field may hold a token, so nothing is made from it.
    [x('http://one.fixture/fixture-token'), x('http://one.fixture/fixture-token-2'), 3], [x('http://one.fixture'), x('http://one.fixture/fixture-token'), 0],
    [m3u(list), m3u('fixture-token/' + list), 0], [m3u(list + '&key=fixture-token'), m3u(list + '&key=fixture-token-2'), 3]
  ]) {
    const storage = new Map(), run = (from, to) => film({storage, creds:to, files, before:signIn(from, to)}).downloads.length;
    assert.deepEqual([run(null, first), run(first, first), run(first, second), run(second, first)], [3, 0, 3, back], JSON.stringify([first, second]));
    // Only a new password goes on with the count, whatever the address.
    const next = first.type === 'm3u' ? {...first, url:first.url.replace('secret-1', 'secret-9')} : {...first, pass:'fixture-changed'};
    assert.equal(run(first, next), 0, JSON.stringify(first));
    noLogin(storage);
  }
});

test('a request to slow down holds for the session although storage refuses it', () => {
  const storage = stubborn(), slow = {status:429, headers:{'Retry-After':'600'}};
  storage.refuse = /quota/;
  const files = LATER.map((x, i) => i ? x : {...x, reply:slow});
  const s = film({storage, files});
  assert.deepEqual([s.downloads, storage.has('velvo_subtitle_quota')], [[1], false]);
  const replay = () => { s.R.back(); s.wait(100); s.again(); s.forward(100); s.wait(8000); };
  replay();
  s.menu(); s.ok('sub-check'); s.forward(200); s.wait(5000);
  assert.deepEqual([s.downloads, s.note], [[1], 'OpenSubtitles download limit reached. Try again later.']);
  s.clock.now += 600000;
  s.service.files = LATER;
  replay();
  assert.deepEqual(s.downloads, [1, 1, 2, 3]);
});

test('deleting a profile deletes the subtitles saved by hand in it, and in no other', () => {
  const storage = new Map([['velvo_external_subtitles_p2', legacy('other')]]);
  const s = film({storage, files:[], before:(A, item) => byHand(A, item, 'mine')});
  assert.ok(storage.has(OLD_NAME));
  s.A.profiles.remove('p1');
  assert.deepEqual([storage.has(OLD_NAME), storage.has('velvo_external_subtitles_p2')], [false, true]);
});

test('files already had, saved by hand or on screen, are not downloaded again and cost no place', () => {
  const keep = (A, item) => A.externalSubtitle.save(item, {language:'en', release:'mine', id:3}, f.srt(good, 'mine'));
  let s = film({files:[file(2, fair), file(3, good)], before:keep});
  s.menu(); s.ok('sub-check'); s.forward(200); s.wait(20000);
  assert.deepEqual([s.downloads, s.shown], [[2], 'mine']);
  // Off, the saved one is still known.
  s = film({files:[file(2, fair), file(3, good)], before:keep});
  s.menu(); s.ok('ps-1'); s.menu(); s.ok('sub-check'); s.forward(200); s.wait(20000);
  assert.deepEqual(s.downloads, [2]);
  // Ten others are still possible, and the known one is dropped before the limit.
  s = film({files:Array.from({length:14}, (_, i) => file(i + 1, i === 2 ? good : [scenes, drifting][i % 2])), before:keep});
  s.menu(); s.ok('sub-check'); s.forward(200); s.wait(30000);
  assert.deepEqual(s.downloads, [1, 2, 4, 5, 6, 7, 8, 9, 10, 11]);
  // Opened by hand but not savable: known while it is on screen.
  s = film({files:[file(2, fair), file(3, good, {downloads:2000})], prefs:{autoEnglishSubtitles:false}});
  s.service.full = name => /velvo_external_subtitles/.test(name);
  s.menu(); s.ok('sub-online'); s.wait(500);
  assert.equal(s.A.externalSubtitle.get(s.item), undefined);
  assert.deepEqual([s.downloads, s.shown], [[3], 'file 3']);
  s.menu(); s.ok('sub-check'); s.forward(200); s.wait(20000);
  assert.deepEqual(s.downloads, [3, 2]);
  // An automatic winner whose record was lost is known by itself.
  const storage = new Map();
  s = film({storage, files:[file(3, good)]});
  storage.delete('velvo_subtitle_checks_' + s.A.profileId);
  s = film({storage, files:[file(2, fair), file(3, good)]});
  s.menu(); s.ok('sub-check'); s.forward(200); s.wait(20000);
  assert.deepEqual(s.downloads, [2]);
});

test('known parts of a film are not taken automatically, with or without timing evidence', () => {
  const parts = [file(1, good, {attributes:{foreign_parts_only:true}}), file(2, good, {attributes:{nb_cd:2}})];
  for (const subs of [undefined, []]) {
    let s = film({files:parts, subs});
    assert.deepEqual([s.downloads, s.saved, s.shown], [[], undefined, null]);
    s = film({files:[...parts, file(3, good)], subs});
    assert.deepEqual([s.downloads, s.saved], [[3], 3]);
  }
  // By hand they can still be chosen.
  const s = film({files:parts, subs:[]});
  s.menu(); s.ok('sub-online'); s.wait(500);
  assert.deepEqual([s.downloads, s.shown], [[1], 'file 1']);
});

test('the allowance: exhaustion and slow-down stop everything until the time given', () => {
  const storage = new Map(), reset = new Date(1.8e12 + 5 * 3600000).toISOString();
  const none = {status:406, body:{remaining:0, reset_time_utc:reset, message:'fixture'}};
  let s = film({storage, files:LATER.map((x, i) => i ? x : {...x, reply:none})});
  assert.deepEqual([s.downloads, ledger(s)], [[1], []], 'a refusal is not counted');
  s.menu(); assert.match(s.note, /download limit reached/);
  s.ok('sub-check'); s.forward(200); s.wait(5000);
  assert.deepEqual([s.downloads, s.searches], [[1], 1], 'asking again sends nothing');
  s = film({storage}); assert.deepEqual(s.service.log, []);
  s.clock.now += 5 * 3600000; s.R.back(); s.wait(100); s.again(); s.forward(100); s.wait(8000);
  assert.deepEqual(s.downloads, [1, 2, 3], 'after the reset');

  s = film({quota:{remaining:2, reset_time_utc:reset}});
  assert.deepEqual([s.downloads, s.saved], [[1, 2], 2], 'the last one is used');
  assert.equal(s.A.externalSubtitle.heldUntil(), Date.parse(reset));
  s = film({files:LATER.map((x, i) => i ? x : {...x, reply:{status:429, headers:{'Retry-After':'120'}}})});
  assert.deepEqual([s.downloads, s.A.externalSubtitle.heldUntil() - s.clock.now < 120000], [[1], true]);
  s.A.externalSubtitle.saveKey('fixture-second');
  assert.equal(s.A.externalSubtitle.heldUntil(), 0, 'another key has its own allowance');
});

test('no usable built-in timing: one file, no claim, and no explicit comparison', () => {
  const label = {lang:'tur', type:'altyazı', codec:'x'};
  for (const [options, note] of [
    [{subs:[]}, /no built-in subtitle timing/], [{subs:[label]}, /no built-in subtitle timing/],
    [{subs:[{...label, samples:references(1)[0].slice(0, 50)}]}, /no built-in subtitle timing/],
    [{subs:[{...label, samples:references(1)[0]}, {...label, samples:move(references(2)[1], 9)}], verdict:() => match(90)}, /disagree/]
  ]) {
    const storage = new Map();
    let s = film({storage, ...options});
    assert.deepEqual([s.downloads, s.shown, s.toasts], [[1], 'file 1', []]);
    s.menu(); assert.match(s.note, note);
    assert.equal(s.node('sub-check-timing'), undefined);
    s = film({storage, ...options});
    assert.deepEqual([s.service.log, s.shown], [[], 'file 1']);
  }
});

test('MKV: cached times of the active relay are used, and pending ones are waited for before spending', () => {
  const track = number => ({lang:'tur', type:'altyazı', codec:'S_TEXT/UTF8', number, nativeOnly:number === 3});
  const flat = cues => cues.flatMap(c => [Math.round(c.start * 1000), Math.round(c.end * 1000)]);
  const lists = references(), ok = {status:'ok', tracks:[3, 4, 5, 6].map((n, i) => ({track:n, times:flat(lists[i])}))};
  const mkv = {subs:[3, 4, 5, 6].map(track), probe:{container:'mkv', mkv:{segmentStart:50, cuesOffset:80000, secondsPerTick:0.001}}, relay:RELAY};
  let asked = 0;
  let s = open({files:LATER, ...mkv, times:() => ++asked < 3 ? {status:'pending'} : ok});
  s.forward(100); s.wait(5000);
  assert.deepEqual(s.service.log, ['times', 'times']);
  s.menu(); assert.equal(s.note, 'Waiting for built-in subtitle timing…');
  s.wait(10000);
  assert.deepEqual([s.downloads, s.saved, asked], [[1, 2, 3], 3, 3]);
  s.ok('sub-check'); s.forward(200); s.wait(9000);
  assert.equal(asked, 3, 'read once');
  lost(s);
  s = open({files:LATER, ...mkv, times:{status:'pending'}});
  s.forward(100); s.wait(40000);
  assert.deepEqual([s.downloads, s.shown], [[1], 'file 1']);
  s.menu(); assert.match(s.note, /has not loaded yet/);
});

test('a saved automatic file that does not fit is kept but no longer called a match', () => {
  const storage = new Map();
  film({storage, subs:[]});                            // taken without evidence
  const s = film({storage});                           // the same copy, now with timing
  assert.deepEqual([s.service.log, s.shown], [[], 'file 1']);
  s.menu();
  assert.equal(s.note, 'These subtitles do not match the timing of the built-in ones.');
  s.ok('sub-check'); s.forward(200); s.wait(20000);
  assert.deepEqual([s.shown, s.downloads.includes(1)], ['file 3', false], 'and the viewer can look for a better one');
});

test('a saved file whose check runs out of time is not said to lack built-in timing', () => {
  const storage = new Map();
  film({storage});
  const s = open({files:LATER, storage, answerMs:1e9});
  s.forward(100); s.wait(20000);
  s.menu();
  assert.equal(s.note, 'The check ran out of time. You can try again.');
  assert.deepEqual([s.service.log, s.shown], [[], 'file 3']);
});

test('a saved M3U list has its own record, and playback itself never waits for the picker', () => {
  const list = {type:'m3u', url:'fixture-list'}, storage = new Map([['iptv_creds', JSON.stringify(list)]]);
  const options = {storage, creds:list, item:{url:'fixture-file'}};
  assert.deepEqual(film(options).downloads, [1, 2, 3]);
  assert.deepEqual(film(options).downloads, []);
  const s = open({files:LATER});
  s.service.auto = false;                              // the search never answers
  s.forward(100); s.wait(89000);
  assert.deepEqual(s.service.log, ['search']);
  s.wait(20000);
  assert.deepEqual([s.service.log, s.service.open], [['search', 'abort'], 0]);
  lost(s);
});

test('embedded English, a remembered choice, Off, another language and the opt-out come first', () => {
  const english = references().map((samples, i) => ({lang:i ? 'tur' : 'eng', type:'altyazı', codec:'tx3g', samples:samples.map((c, n) => ({...c, offset:1000 + n * 20, size:20}))}));
  for (const options of [{subs:english}, {prefs:{sub:'tr'}}, {prefs:{sub:'off'}}, {prefs:{autoEnglishSubtitles:false}}, {key:''}, {item:{title:'Fixture', year:''}}, {item:{kind:'live'}}]) {
    const s = film(options);
    assert.deepEqual(s.service.log, [], JSON.stringify(options).slice(0, 80));
  }
});

test('downloads are counted for one profile, account, copy, cut and episode', () => {
  const storage = new Map(), run = options => film({storage, files:[file(1, scenes), file(2, drifting), file(3, partial)], ...options}).downloads.length;
  assert.equal(run(), 3);
  assert.equal(run(), 0);
  assert.equal(run({item:{id:2}}), 3, 'another copy');
  const extended = [scenes, drifting, partial].map((cues, i) => file(i + 1, cues, {release:'Fixture.2020.Extended.1080p'}));
  assert.equal(run({item:{title:'Fixture (2020) Extended'}, files:extended}), 3, 'another cut');
  assert.equal(run({before:A => { A.profileId = 'second'; }}), 3, 'another profile');
  assert.equal(run({item:{imdbId:'tt1234567', listing:{title:'Fixture', year:'2020', imdbId:'tt1234567'}}}), 0, 'the same copy once its IMDb ID is known');
  const episode = epNum => ({kind:'series', id:10 + epNum, season:1, epNum, title:'Fixture Show'});
  assert.equal(run({item:episode(1)}), 3);
  assert.equal(run({item:episode(2)}), 3);
  assert.equal(run({item:episode(1)}), 0);
  assert.equal(run({creds:{...ACCOUNT, user:'fixture-second'}, before:signIn(ACCOUNT, {...ACCOUNT, user:'fixture-second'})}), 3, 'another account');
});

test('without working storage nothing is spent that could not be remembered', () => {
  for (const full of [/velvo_subtitle_checks/, /velvo_resume_account_scope/, /./]) {
    const s = open({files:LATER});
    s.service.full = name => full.test(name);
    s.forward(100); s.wait(8000);
    assert.deepEqual(s.downloads, [], String(full));
    s.menu(); assert.match(s.note, /TV storage is unavailable/);
  }
});

test('every new text is translated, and Turkish is shown as written', () => {
  const s = film({files:[file(1, scenes), file(2, drifting), file(3, partial), ...LATER.slice(2).map(x => ({...x, id:x.id + 10}))]});
  const source = require('node:fs').readFileSync('app/js/player.js', 'utf8');
  const part = source.slice(source.indexOf('var PICK_WHY'), source.indexOf('// Draws the open list again')).replace(/^\s*\/\/.*$/gm, '').replace(/ \/\/ .*$/gm, '');
  const texts = [...part.matchAll(/'((?:[^'\\]|\\.)*)'|"([^"]*)"/g)].map(m => (m[1] ?? m[2]).replace(/\\'/g, "'")).filter(t => /^[A-ZİŞÇÖÜ].* /.test(t) && !/ (?:\(|çok )$/.test(t));
  assert.ok(texts.length >= 20, String(texts.length));
  for (const text of [...texts, 'Altyazı zamanlaması denetleniyor… (2/7)', 'En çok 7 indirme', 'Daha iyi eşleşen bir altyazı bulundu. Altyazı menüsünden seçebilirsin.', 'Zamanlama önerisi hazır. Altyazı menüsünden deneyebilirsin.', "Velvo'nun bulduğu altyazı"]) {
    const english = s.A.t(text);
    assert.notEqual(english, text, text);
    assert.doesNotMatch(english, /[ığşçöü]|altyaz/i, text);
  }
  const tr = film({prefs:{uiLang:'tr'}, before(A) { A.lang = 'tr'; }});
  tr.menu();
  assert.equal(tr.note, 'Zamanlaması gömülü altyazılarla eşleşiyor.');
  assert.match(tr.text('sub-check'), /Daha fazla denetle.*En çok 7 indirme/);
});
