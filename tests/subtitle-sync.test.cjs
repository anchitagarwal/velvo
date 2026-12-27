// Automatic subtitle sync: the comparison itself, the real MP4 and MKV index
// readers in front of it and the relay's caption times. All timing is
// synthetic, and the only connections are to loopback fixtures.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const vm = require('node:vm');
const {script, render, ms, NOISY, SOUNDS, EPISODE, HOUR, make, moveScene} = require('./subtitle-sync-fixture.cjs');
const {openRelay} = require('../service/vod-relay');
const {mkvSubtitleTimes, mkvInfo} = require('../service/mkv-resume');

const FILM = 10263;

// A comparison with its timers in the test's hands.
function app(extra = [], globals = {}) {
  const App = {log() {}}, timers = new Map();
  let id = 0;
  const context = vm.createContext({App, window:{}, Uint8Array, ...globals,
    setTimeout(fn) { timers.set(++id, fn); return id; }, clearTimeout(n) { timers.delete(n); }});
  for (const name of ['subtitle-sync', ...extra]) vm.runInContext(fs.readFileSync('app/js/' + name + '.js', 'utf8'), context);
  const step = () => { const [n, fn] = timers.entries().next().value; timers.delete(n); fn(); };
  return {App, timers, step};
}
function sync(cues, tracks, duration = FILM) {
  const {App, timers, step} = app(), answers = [];
  App.subtitleSync.find(cues, tracks, duration, result => answers.push(result));
  assert.equal(answers.length, 0, 'never answers before it returns');
  while (timers.size) step();
  assert.equal(answers.length, 1, 'answers once');
  return JSON.parse(JSON.stringify(answers[0]));
}
const near = (result, seconds, label) => {
  assert.equal(result.state, 'match', label);
  assert.ok(Math.abs(result.tenths - seconds * 10) <= 1, `${label}: ${result.tenths}`);
};
const cut = (cues, at, by) => cues.map(c => c.start > at ? {start:c.start + by, end:c.end + by} : c);

test('Fellowship: 1,404 captions line up with four tracks in other languages, in either direction', () => {
  const lines = script(1);
  assert.deepEqual([lines.length, lines[0].start, lines.at(-1).end], [1404, 32.913, 10213]);
  const others = [11, 12, 13, 14].map((seed, i) => render(lines, seed, {jitter:0.08 + i * 0.03, merge:0.08 + i * 0.05}));
  for (const shift of [0, 5, -5, 0.4, 47.3, -118.6]) {
    const own = lines.map(c => ({start:ms(c.start + shift), end:ms(c.end + shift)})).filter(c => c.start > 0);
    near(sync(own, others), shift, 'shift ' + shift);
  }
});

test('Fellowship: a partial track with differences that vary by minutes is refused', () => {
  const lines = script(1), others = [11, 12, 13, 14].map(seed => render(lines, seed));
  const partial = lines.filter(c => c.end <= 6336);
  assert.equal(sync(partial, others).state, 'partial', 'even with a constant difference');
  const varying = partial.map(c => { const by = c.start < 2000 ? 40 : c.start < 4200 ? 130 : 215; return {start:c.start + by, end:c.end + by}; });
  assert.equal(sync(varying, others).state, 'changes');
  // The other way round: the reference stops early, alone or beside others.
  const short = render(lines, 15).filter(c => c.end <= 6336);
  assert.equal(sync(lines, [short]).state, 'partial');
  near(sync(lines, [short, ...others]), 0, 'a partial track that agrees');
});

// Without the captions on screen at any time between two moments.
const without = (cues, from, to) => cues.filter(c => c.end <= from || c.start >= to);
const later = (cues, by) => cues.map(c => ({start:ms(c.start + by), end:ms(c.end + by)}));

test('a download without its middle, end or beginning is refused, however well the rest fits', () => {
  const lines = script(1), others = [11, 12, 13, 14].map(seed => render(lines, seed));
  near(sync(later(lines, 5), others), 5, 'complete');
  const middle = without(lines, 2500, 6500);
  assert.equal(lines.length - middle.length, 535);
  for (const [label, own] of [['middle', middle], ['end', without(lines, 9000, FILM)], ['beginning', without(lines, 0, 1000)],
    ['one scene', without(lines, 5000, 5400)], ['last minutes', without(lines, 9900, FILM)]]) {
    assert.deepEqual(sync(later(own, 5), others), {state:'partial'}, label);
    assert.deepEqual(sync(render(own, 21, {shift:-5}), [others[0]]), {state:'partial'}, label + ', noisy, one reference');
    // A reference with the same lines missing does not vouch for them.
    assert.deepEqual(sync(later(own, 5), [render(own, 15), others[0]]), {state:'partial'}, label + ', one reference alike');
  }
  // So early that the first lines no longer fit before the video begins.
  const early = script(13), own = render(early, 10013, {shift:-119.5});
  assert.ok(render(early, 10013).filter(c => c.start < 119.5).length >= 15);
  assert.equal(sync(own, [render(early, 20013)]).state, 'partial');
});

test('a reference without its middle, end or beginning is refused alone but not beside a complete one', () => {
  const lines = script(1), own = later(lines, 5);
  for (const [from, to] of [[2500, 6500], [9000, FILM], [0, 1000], [5000, 5400], [9900, FILM]]) {
    const short = render(without(lines, from, to), 15);
    assert.deepEqual(sync(own, [short]), {state:'partial'}, from + ' to ' + to);
    near(sync(own, [short, render(lines, 11)]), 5, `${from} to ${to}, beside a complete one`);
  }
});

test('time without captions in both tracks is no gap, and noise or extra sounds are not one either', () => {
  for (let seed = 0; seed < 8; seed++) {
    const lines = script(seed + 300);
    const quiet = without(without(lines, 4000, 5500), 8000, 8600);
    near(sync(render(quiet, seed + 1, {shift:5}), [render(quiet, seed + 2)]), 5, 'quiet ' + seed);
    const noisy = {jitter:0.2, merge:0.2, split:0.1, drop:0.1};
    near(sync(render(lines, seed + 1, {...noisy, shift:5}), [render(lines, seed + 2, noisy)]), 5, 'noisy ' + seed);
    near(sync(render(lines, seed + 1, {shift:5}), [render(lines, seed + 2, {add:0.4})]), 5, 'extra sounds in the reference ' + seed);
    near(sync(render(lines, seed + 1, {add:0.4, shift:5}), [render(lines, seed + 2)]), 5, 'extra sounds in the download ' + seed);
  }
});

test('finds a shift for noisy translations, hearing-impaired tracks and short episodes', () => {
  for (let seed = 0; seed < 6; seed++) {
    const film = script(seed + 50), shift = [3.2, -14, 90][seed % 3];
    near(sync(render(film, seed + 100, {jitter:0.2, merge:0.2, split:0.1, drop:0.1, shift}), [render(film, seed + 200, {jitter:0.2, merge:0.2, split:0.1, drop:0.1})]), shift, 'noisy ' + seed);
    near(sync(render(film, seed + 100, {add:0.4, shift}), [render(film, seed + 200)]), shift, 'extra sounds ' + seed);
    const episode = script(seed + 80, {count:330, first:12, last:1290});
    near(sync(render(episode, seed + 100, {shift:shift / 4}), [render(episode, seed + 200)], 1320), shift / 4, 'episode ' + seed);
  }
});

test('refuses unrelated, evenly spaced and too few captions, and references with no captions', () => {
  for (let seed = 0; seed < 12; seed++) {
    assert.equal(sync(script(seed), [script(seed + 500)]).state, 'weak');
    assert.equal(sync(script(seed, {count:500, first:5, last:1290}), [script(seed + 500, {count:600, first:5, last:1290})], 1300).state, 'weak');
  }
  const even = Array.from({length:1400}, (_, i) => ({start:i * 7, end:i * 7 + 3}));
  assert.equal(sync(even.map(c => ({start:c.start + 3, end:c.end + 3})), [even], 9900).state, 'weak');
  const lines = script(3);
  assert.equal(sync(lines, []).state, 'none');
  assert.equal(sync(lines, [[], null]).state, 'none');
  assert.equal(sync(lines, [lines.filter((_, i) => i % 40 === 0)]).state, 'sparse', 'a few signs');
  assert.equal(sync(lines.slice(0, 60), [lines]).state, 'sparse');
  assert.equal(sync([], [lines]).state, 'sparse');
  assert.equal(sync(lines, [lines.map(c => ({start:c.start, end:c.start}))]).state, 'sparse', 'nothing on screen');
  // Songs only: a quarter of the film has captions in the reference.
  assert.notEqual(sync(lines, [lines.filter(c => c.start > 4000 && c.start < 6500)]).state, 'match');
});

test('refuses two answers close together, such as a reference with every line twice', () => {
  let t = 30;
  const lines = Array.from({length:1404}, (_, i) => { const c = {start:ms(t), end:ms(t + 1.5)}; t += 3 + (i * 7919 % 1000) / 1000 * 8.4; return c; });
  const at = by => lines.map(c => ({start:ms(c.start + by), end:ms(c.end + by)}));
  const both = (a, b) => at(a).concat(at(b)).sort((x, y) => x.start - y.start);
  near(sync(lines, [at(-3)], t + 20), 3, 'one of them alone');
  for (const gap of [0.3, 0.5, 0.7, 1, 1.4, 2, 5]) assert.equal(sync(lines, [both(-3, -3 - gap)], t + 20).state, 'weak', 'apart by ' + gap);
  // Half of the lines at each.
  assert.notEqual(sync(lines, [lines.map((c, i) => ({start:c.start - 3 - i % 2, end:c.end}))], t + 20).state, 'match');
});

test('refuses drift and a different cut anywhere, also near the ends', () => {
  for (let seed = 0; seed < 4; seed++) {
    const lines = script(seed + 20), own = render(lines, seed + 100), other = [render(lines, seed + 200)];
    for (const speed of [1.0001, 1.0005, 1.01, 1.05]) {
      assert.notEqual(sync(own.map(c => ({start:c.start * speed, end:c.end * speed})), other).state, 'match', 'speed ' + speed);
    }
    for (const place of [0.03, 0.1, 0.5, 0.9, 0.97]) for (const by of [1, 15, 60]) {
      assert.notEqual(sync(cut(own, place * 10213, by), other).state, 'match', `${by} s at ${place}`);
    }
    // One replaced scene.
    const scene = render(script(seed + 700), 1).filter(c => c.start > 4500 && c.start < 5500);
    assert.notEqual(sync(own.filter(c => c.start < 4500 || c.start > 5500).concat(scene).sort((a, b) => a.start - b.start), other).state, 'match');
  }
  assert.equal(sync(cut(script(5), 5000, 20), [script(5)]).state, 'changes');
});

// Some lines, from an index, moved by further seconds.
const moved = (lines, at, count, by) => lines.map((c, i) => i >= at && i < at + count ? {start:ms(c.start + by), end:ms(c.end + by)} : c).sort((a, b) => a.start - b.start);

test('refuses a scene that fits another shift, wherever it is and either way', () => {
  const lines = script(1);
  const own = moved(later(lines, 5), 600, 30, 10);
  assert.equal(own.length, 1404);
  assert.equal(sync(own, [lines]).state, 'changes');
  assert.equal(sync(own, [11, 12, 13, 14].map(seed => render(lines, seed))).state, 'changes');
  // The same scene moved in the reference, alone and beside one that is right.
  assert.equal(sync(later(lines, 5), [moved(lines, 600, 30, 10)]).state, 'changes');
  assert.equal(sync(later(lines, 5), [moved(lines, 600, 30, 10), lines]).state, 'conflict');

  let seed = 0;
  for (const count of [20, 30, 60]) for (const at of [0, 90, 500, 1000, 1300, 1404 - count]) for (const by of [1, -1, 3, -10, 25, -40]) {
    const film = script(400 + ++seed % 9), label = `${count} lines from ${at} by ${by}`;
    const late = by < 0 && at < 200 ? 60 : 5;                   // nothing before zero
    assert.notEqual(sync(later(moved(film, at, count, by), late), [film]).state, 'match', label);
    // Between translations a few lines more are needed to be certain.
    if (count >= 30) assert.notEqual(sync(render(moved(film, at, count, by), seed, {shift:late}), [render(film, seed + 500)]).state, 'match', label + ', translated');
  }
  // Two short scenes, and noisier translations of a longer one.
  assert.notEqual(sync(moved(moved(lines, 300, 15, 4), 1100, 15, -6), [lines]).state, 'match');
  const noisy = {jitter:0.2, merge:0.2, split:0.1, drop:0.1};
  for (let i = 0; i < 12; i++) {
    const film = script(i + 420), by = [2, -5, 12, -20][i % 4];
    assert.notEqual(sync(render(moved(film, 100 + i * 100, 60, by), i, {...noisy, shift:5}), [render(film, i + 50, noisy)]).state, 'match', 'noisy ' + i);
  }
  const episode = script(3, {count:330, first:12, last:1290});
  for (const at of [0, 150, 300]) assert.notEqual(sync(later(moved(episode, at, 30, 7), 5), [episode], 1320).state, 'match', 'episode ' + at);
});

test('the search for such scenes accepts noise, extra sounds and shared quiet', () => {
  const kinds = {plain:{}, noisy:{jitter:0.2, merge:0.2, split:0.1, drop:0.1}, sounds:{add:0.4}};
  for (const [name, kind] of Object.entries(kinds)) for (let seed = 0; seed < 20; seed++) {
    const lines = script(seed + 600), film = seed % 2 ? without(lines, 4000, 5500) : lines;
    near(sync(render(film, seed + 1, {...kind, shift:5}), [render(film, seed + 2, kind)]), 5, name + ' ' + seed);
  }
});

test('contradicting references are refused; weak and forced-only ones do not count', () => {
  const lines = script(6), good = render(lines, 1), late = render(lines, 2, {shift:4});
  assert.equal(sync(lines, [good, late]).state, 'conflict');
  assert.equal(sync(lines, [good, cut(render(lines, 3), 5000, 12)]).state, 'conflict');
  assert.equal(sync(lines, [good, render(lines, 4, {shift:-9}).filter(c => c.start < 7000)]).state, 'conflict', 'a partial track elsewhere');
  near(sync(lines, [good, script(900), lines.filter((_, i) => i % 40 === 0)]), 0, 'unrelated commentary and signs');
});

test('the answer never leaves the range of the panel', () => {
  const lines = script(7).filter(c => c.start > 200 && c.start < 10000);
  const at = by => lines.map(c => ({start:c.start - by, end:c.end - by}));
  for (const [by, tenths] of [[120, 1200], [-120, -1200], [120.04, 1200], [-120.04, -1200], [119.96, 1200]]) {
    assert.deepEqual(sync(lines, [at(by)]), {state:'match', tenths});
  }
  for (const by of [120.05, -120.05, 120.06, -120.06, 121, 180, -180, 290]) {
    const result = sync(lines, [at(by)]);
    assert.ok(result.state === 'range' || Math.abs(result.tenths) === 1200, by + ': ' + JSON.stringify(result));
    if (Math.abs(by) > 120.1) assert.equal(result.state, 'range', String(by));
  }
});

test('the duration of the video decides whether both tracks may be partial', () => {
  const lines = script(8).filter(c => c.end < 6336), other = render(lines, 1);
  assert.equal(sync(lines, [other], FILM).state, 'partial');
  near(sync(lines, [other], 6500), 0, 'the whole of a shorter film');
  for (const unknown of [0, NaN, Infinity]) near(sync(lines, [other], unknown), 0, 'unknown duration');
});

test('works in short slices, bounds dense input and stops when canceled', () => {
  const lines = script(9), others = Array.from({length:4}, (_, i) => render(lines, i));
  let now = 0;
  const {App, timers, step} = app([], {Date:{now:() => now++}});  // every look at the clock costs 1 ms
  let answers = 0, slices = 0;
  App.subtitleSync.find(lines, others, FILM, () => answers++);
  while (timers.size) { const before = now; step(); slices++; assert.ok(now - before <= 10, 'gives way after 8 ms'); }
  assert.equal(answers, 1);
  assert.ok(slices > 500);
  // With a clock that stands still, work alone ends a slice.
  const still = app([], {Date:{now:() => 0}});
  slices = 0;
  still.App.subtitleSync.find(lines, others, FILM, () => {});
  while (still.timers.size) { still.step(); slices++; }
  assert.ok(slices > 20 && slices < 400, String(slices));
  // Canceled before the first slice, midway, and after the answer.
  for (const run of [0, 1, 7]) {
    const s = app();
    const cancel = s.App.subtitleSync.find(lines, others, FILM, () => assert.fail('canceled'));
    for (let i = 0; i < run; i++) s.step();
    cancel(); cancel();
    assert.equal(s.timers.size, 0);
  }
  // Canceled in any slice, up to the last one: no answer and no timer.
  const film = render(lines, 20), total = (() => { const s = app([], {Date:{now:() => 0}}); let n = 0; s.App.subtitleSync.find(film, others.slice(0, 1), FILM, () => {}); while (s.timers.size) { s.step(); n++; } return n; })();
  assert.ok(total > 10, String(total));
  for (let run = 0; run < total; run++) {
    const s = app([], {Date:{now:() => 0}});
    const cancel = s.App.subtitleSync.find(film, others.slice(0, 1), FILM, () => assert.fail('canceled'));
    for (let i = 0; i < run; i++) s.step();
    assert.equal(s.timers.size, 1);
    cancel();
    assert.equal(s.timers.size, 0, 'slice ' + run);
  }
  // Many captions that do match, a third of them without a partner.
  const crowd = script(11, {count:9000, first:5, last:36000}), pairs = app([], {Date:{now:() => 0}});
  let found = null, busy = 0;
  pairs.App.subtitleSync.find(later(crowd, 5), [crowd.filter((_, i) => i % 3)], 36100, result => { found = result.state; });
  while (pairs.timers.size) { pairs.step(); busy++; }
  assert.equal(found, 'match');
  assert.ok(busy > 50 && busy < 1000, String(busy));
  // The largest lists the parsers can return, one caption every 0.2 s.
  const dense = Array.from({length:20000}, (_, i) => ({start:i * 0.21, end:i * 0.21 + 0.2}));
  const from = process.hrtime.bigint();
  assert.equal(sync(dense, Array(32).fill(dense), 4200).state, 'weak');
  assert.ok(Number(process.hrtime.bigint() - from) / 1e6 < 5000);
});

// ---- standard speed conversions, tried only when no fixed shift fits

const PAL = 24000 / 25025;     // 23.976 → 25
const SPEEDS = [['23.976', '25', PAL], ['24', '25', 24 / 25], ['25', '23.976', 25025 / 24000], ['25', '24', 25 / 24], ['23.976', '24', 1000 / 1001], ['24', '23.976', 1001 / 1000]];
// Captions for a video, as a file made for another speed has them: shown at
// their time * rate - shift, they are right.
const raw = (video, rate, shift = 0) => video.map(c => ({start:ms((c.start + shift) / rate), end:ms((c.end + shift) / rate)}));
const spedUp = (cues, rate, shift = 0) => cues.map(c => ({start:ms(c.start * rate - shift), end:ms(c.end * rate - shift)}));
const jump = (cues, at, by) => cues.map(c => c.start > at ? {start:c.start + by, end:c.end + by} : c);
const rated = (result, rate, seconds, label) => {
  near(result, seconds, label);
  assert.ok(Math.abs(result.rate - rate) < 1e-12, `${label}: ${result.rate}`);
};

test('Fellowship: 1,404 captions for 23.976 on a 25 video, shown 0.2 s earlier, fit all four tracks', () => {
  const lines = script(1), video = spedUp(lines, PAL, 0.2);
  assert.deepEqual([lines.length, lines[0].start, lines.at(-1).end], [1404, 32.913, 10213]);
  // As many captions in each track as in the measured file.
  const tracks = [1131, 1343, 1058, 1207].map((count, i) => {
    const all = render(video, 11 + i, {jitter:0.08, merge:0, split:0, drop:0, shift:i % 2 ? 0 : -0.1});
    return all.filter((_, n) => Math.floor((n + 1) * count / all.length) > Math.floor(n * count / all.length));
  });
  assert.deepEqual(tracks.map(t => t.length), [1131, 1343, 1058, 1207]);
  const copy = JSON.stringify(lines), result = sync(lines, tracks);
  rated(result, PAL, 0.25, 'four tracks');
  assert.equal(JSON.stringify(lines), copy, 'the captions are not changed');
  for (const track of tracks) rated(sync(lines, [track]), PAL, 0.25, 'one track');
  // Every line of the file is then due where the video has it.
  assert.ok(lines.every((c, i) => Math.abs(c.start * result.rate - result.tenths / 10 - video[i].start) < 0.2));
});

test('Fellowship: the other file, 1,019 captions up to 6,336 s, is refused at any rate', () => {
  const partial = script(41, {count:1019, first:32.913, last:6336});
  assert.deepEqual([partial.length, partial[0].start, partial.at(-1).end], [1019, 32.913, 6336]);
  const film = partial.concat(script(42, {count:560, first:6340, last:10213}));
  // The delay to the video changes by minutes from one section to the next.
  const sections = c => c.start < 2000 ? 0 : c.start < 4200 ? 90 : 175;
  const others = (rate, by) => [11, 12, 13, 14].map(seed => render(film.map(c => ({start:c.start * rate + by(c), end:c.end * rate + by(c)})), seed));
  for (const rate of [PAL, 24 / 25, 1]) {
    const matching = others(rate, () => -0.2), changing = others(rate, sections);
    const whole = sync(film, matching);
    near(whole, 0.2, 'the complete file at ' + rate);
    assert.equal(whole.rate, rate === 1 ? undefined : Array.from(app().App.subtitleSync.rates).find(r => Math.abs(r.rate - rate) < 1e-12).rate);
    for (const tracks of [matching, changing]) {
      assert.notEqual(sync(partial, tracks).state, 'match', 'four tracks at ' + rate);
      for (const track of tracks) assert.notEqual(sync(partial, [track]).state, 'match', 'one track at ' + rate);
    }
    // A matching prefix is refused beside tracks that end with it, too.
    assert.notEqual(sync(partial, matching.map(t => t.filter(c => c.start < 6336 * rate))).state, 'match', 'all end early');
  }
});

test('30 captions moved between noisy translations are noticed at another rate, and the same episode intact is not refused', () => {
  const size = seed => seed % 2 ? HOUR : EPISODE, by = seed => [3, -10, 25, -4][seed % 4];
  const answer = made => sync(made.own, made.tracks, made.duration);
  // Reported misses: a scene about 10 s early in an episode for 25 on a 24
  // video, and others. Starts of the scene as they were reported.
  for (const [seed, from] of [[73, 43], ...[117, 129, 228, 289].map(n => [n, n * 131 % 280]), ...[124, 161, 217].map(n => [n, null])]) {
    const made = make(seed, {size:size(seed), kind:NOISY});
    const at = from === null ? seed * 131 % (made.own.length - 29) : from;
    // 228 is too noisy to be offered even intact.
    if (seed !== 228) rated(answer(made), made.rate, made.shift, 'intact ' + seed);
    assert.notEqual(answer(moveScene(made, at, 30, by(seed))).state, 'match', 'moved ' + seed);
  }
  // Others like them, also with extra sounds. Many are too noisy to be offered
  // at all, so enough of the intact ones must be.
  for (const [kind, least] of [[NOISY, 18], [SOUNDS, 12], [{}, 38]]) {
    let offered = 0;
    for (let seed = 400; seed < 440; seed++) {
      const made = make(seed, {size:size(seed), kind}), intact = answer(made);
      if (intact.state === 'match') { offered++; rated(intact, made.rate, made.shift, 'intact ' + seed); }
      assert.notEqual(answer(moveScene(made, seed * 131 % (made.own.length - 29), 30, by(seed))).state, 'match', 'moved ' + seed);
    }
    assert.ok(offered >= least, `${offered} of 40 intact`);
  }
});

test('each of the six conversions is found with its remaining shift, for films and episodes', () => {
  const {App} = app();
  assert.deepEqual(Array.from(App.subtitleSync.rates, r => [r.from, r.to]), SPEEDS.map(([from, to]) => [from, to]));
  App.subtitleSync.rates.forEach((r, i) => assert.ok(Math.abs(r.rate - SPEEDS[i][2]) < 1e-12));
  for (const [i, [from, to, rate]] of SPEEDS.entries()) for (const shift of [0, 0.2, -3.4, 41, -119]) {
    const film = script(30 + i, {first:150}), label = `${from} → ${to} by ${shift}`;
    rated(sync(raw(render(film, i + 1), rate, shift), [render(film, i + 40), render(film, i + 60)]), rate, shift, label);
  }
  for (const [i, [from, to, rate]] of SPEEDS.entries()) {
    const episode = script(70 + i, {count:330, first:12, last:1290});
    rated(sync(raw(render(episode, i + 1), rate, 0.5), [render(episode, i + 40)], 1320), rate, 0.5, `episode ${from} → ${to}`);
  }
});

test('a fixed shift that fits is answered as before, whatever the rates would say', () => {
  const lines = script(6), result = sync(render(lines, 1, {shift:5}), [render(lines, 2), spedUp(render(lines, 3), PAL)]);
  assert.deepEqual(result, {state:'match', tenths:50}, 'no rate');
});

test('speeds beside the six are refused, however close', () => {
  const lines = script(21), other = [render(lines, 1)];
  for (const [, , rate] of SPEEDS) for (const off of [1.0001, 0.9999, 1.0005, 0.9995]) {
    assert.notEqual(sync(raw(render(lines, 2), rate * off), other).state, 'match', `${rate} * ${off}`);
  }
  // Too short to tell 23.976 and 24 apart.
  const short = script(22, {count:220, first:5, last:800});
  assert.notEqual(sync(raw(short, PAL), [render(short, 1)], 820).state, 'match');
});

test('two rates that both fit a good part are refused, also when the second would fail by itself', () => {
  const lines = script(23), other = [render(lines, 1), render(lines, 2)], own = rate => raw(render(lines, 3), rate);
  const both = (a, b) => a.concat(b).sort((x, y) => x.start - y.start);
  for (const [one, two] of [[PAL, 24 / 25], [24 / 25, PAL], [25 / 24, 25025 / 24000], [PAL, 25 / 24]]) {
    assert.notEqual(sync(both(own(one), own(two)), other).state, 'match', 'every line at both');
    // The second lacks the end and every third line, so it could not match.
    const less = own(two).filter((c, i) => i % 3 && c.start < 8000);
    assert.notEqual(sync(less, other).state, 'match');
    assert.notEqual(sync(both(own(one), less), other).state, 'match', 'most lines at a second rate');
    assert.notEqual(sync(own(one).filter(c => c.start < 5000).concat(own(two).filter(c => c.start >= 5000)), other).state, 'match', 'a rate per half');
  }
});

test('at another rate too, missing parts, other cuts and moved scenes are refused', () => {
  for (const [i, [, , rate]] of SPEEDS.entries()) {
    const lines = script(24 + i), other = [render(lines, 1)], own = render(lines, 2);
    rated(sync(raw(own, rate, 0.4), other), rate, 0.4, 'complete');
    const cases = {
      'no end':own.filter(c => c.start < 8000), 'no beginning':own.filter(c => c.start > 1500), 'no middle':own.filter(c => c.start < 4000 || c.start > 5000),
      'cut early':cut(own, 900, 3), 'cut midway':cut(own, 5000, -4), 'cut late':cut(own, 9200, 20), 'a moved scene':moved(own, 500, 40, 10)
    };
    for (const [label, cues] of Object.entries(cases)) assert.notEqual(sync(raw(cues, rate, 0.4), other).state, 'match', label + ' ' + rate);
    assert.notEqual(sync(raw(own, rate), [other[0].filter(c => c.start < 7000)]).state, 'match', 'a partial reference');
  }
});

test('a fixed speed with a delay that grows in steps is no conversion', () => {
  for (let seed = 0; seed < 6; seed++) {
    const lines = script(seed + 90), other = [render(lines, 1)], own = render(lines, 2);
    for (const [step, period] of [[1, 1000], [-1, 1000], [0.7, 700], [-0.7, 700], [10, 240], [40, 1000]]) {
      const steps = own.map(c => { const by = step * Math.floor((c.start + seed * 150) / period); return {start:c.start + by, end:c.end + by}; }).filter(c => c.start >= 0);
      assert.notEqual(sync(steps, other).state, 'match', `${step} s every ${period} s`);
    }
  }
});

test('one track that contradicts the rate or its shift ends the search, also one with a cut of its own', () => {
  for (const seed of [1, 2, 3]) {
    const own = script(seed), good = spedUp(own, PAL, 0.2), bad = good.map((c, i) => i >= 702 ? {start:c.start + 5.5, end:c.end + 5.5} : c);
    rated(sync(own, [good]), PAL, 0.2, 'alone');
    for (const tracks of [[good, bad], [bad, good]]) assert.notEqual(sync(own, tracks).state, 'match', 'seed ' + seed);
    assert.equal(sync(good, [good, bad]).state, 'conflict', 'as for a fixed shift');
  }
  for (const seed of [3, 4]) {
    const own = script(seed), good = render(spedUp(own, PAL, 0.2), seed + 11, {jitter:0.08, merge:0.08});
    for (const place of [0.1, 0.35, 0.5, 0.65, 0.9]) {
      const bad = jump(render(spedUp(own, PAL, 0.2), seed + 13, {jitter:0.11, merge:0.09}), 9800 * place, 5.5);
      for (const tracks of [[good, bad], [bad, good]]) assert.notEqual(sync(own, tracks).state, 'match', `seed ${seed} at ${place}`);
    }
  }
  const lines = script(27), own = raw(render(lines, 1), PAL), good = render(lines, 2);
  const bad = {
    'another shift':render(lines, 3, {shift:4}), 'another rate':spedUp(render(lines, 3), 24 / 25 / PAL), 'the speed of the captions':raw(render(lines, 3), PAL).filter(c => c.start < 7000),
    'six cuts':render(lines, 3).map(c => { const by = 9 * Math.floor(c.start / 1470); return {start:c.start + by, end:c.end + by}; })
  };
  for (const [label, track] of Object.entries(bad)) assert.notEqual(sync(own, [good, track]).state, 'match', label);
  // Unrelated tracks, signs and one that ends early but agrees do not.
  rated(sync(own, [good, script(901), script(902), good.filter((_, i) => i % 40 === 0), render(lines, 4).filter(c => c.start < 7000)]), PAL, 0, 'nothing against it');
});

test('the remaining shift at another rate stays within the panel', () => {
  const lines = script(28, {first:200, last:9900}), other = [render(lines, 1)];
  rated(sync(raw(lines, PAL, 119.5), other), PAL, 119.5, 'inside');
  for (const shift of [121, -121, 200]) assert.notEqual(sync(raw(lines, PAL, shift), other).state, 'match', String(shift));
});

test('unrelated captions get no rate', () => {
  for (let seed = 0; seed < 10; seed++) assert.equal(sync(script(seed), [script(seed + 500), script(seed + 600)]).state, 'weak');
});

test('the search over rates runs in short slices, can be canceled in any of them and gives up on too much', () => {
  const lines = script(29), own = raw(lines, PAL, 0.2), others = [1, 2].map(seed => render(lines, seed));
  const still = () => app([], {Date:{now:() => 0}});
  let now = 0;
  const {App, timers, step} = app([], {Date:{now:() => now++}});
  App.subtitleSync.find(own, others, FILM, () => {});
  while (timers.size) { const before = now; step(); assert.ok(now - before <= 10, 'gives way after 8 ms'); }
  const s = still();
  let total = 0, answer;
  s.App.subtitleSync.find(own, others, FILM, result => { answer = result; });
  while (s.timers.size) { s.step(); total++; }
  assert.equal(answer.state, 'match');
  assert.ok(total > 30 && total < 200, String(total));
  for (let run = 0; run < total; run++) {
    const c = still(), cancel = c.App.subtitleSync.find(own, others, FILM, () => assert.fail('canceled'));
    for (let i = 0; i < run; i++) c.step();
    cancel();
    assert.equal(c.timers.size, 0, 'slice ' + run);
  }
  // 32 tracks are all compared. More are cut off, so nothing vouches for the rest.
  const many = count => Array.from({length:count}, (_, i) => render(lines, i + 1));
  rated(sync(own, many(32)), PAL, 0.2, '32 tracks');
  assert.equal(sync(own, many(33)).state, 'weak');
  // Work beyond the limit: the reason stays that of the fixed shift.
  const long = script(31, {count:4000, first:20, last:20000}), big = still();
  let slices = 0, last;
  big.App.subtitleSync.find(raw(long, PAL), Array.from({length:32}, (_, i) => render(long, i + 1)), 20050, result => { last = result.state; });
  while (big.timers.size) { big.step(); slices++; }
  assert.equal(last, 'weak');
  assert.ok(slices < 2600, String(slices));
});

// ---- MP4: the real sample index

const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const box = (type, ...parts) => { const b = Buffer.concat(parts); return Buffer.concat([u32(b.length + 8), Buffer.from(type), b]); };
const full = (type, ...parts) => box(type, Buffer.alloc(4), ...parts);

// A tx3g track: a text sample per caption and an empty sample per gap.
// edit, in seconds, is an initial empty edit that delays the whole track.
function textTrack(cues, lang, edit = 0) {
  const timing = [], sizes = [];
  let at = 0;
  const add = (length, size) => { if (length > 0) { timing.push(u32(1), u32(length)); sizes.push(u32(size)); at += length; } };
  for (const cue of cues) {
    const start = Math.max(at, Math.round((cue.start - edit) * 1000)), end = Math.round((cue.end - edit) * 1000);
    if (end <= start) continue;
    add(start - at, 2);
    add(end - start, 12);
  }
  const mdhd = Buffer.alloc(24);
  mdhd.writeUInt32BE(1000, 12);
  mdhd.writeUInt16BE([...lang].reduce((v, c) => v << 5 | c.charCodeAt(0) - 96, 0), 20);
  const stbl = box('stbl', full('stsd', u32(1), box('tx3g', Buffer.alloc(8))), full('stts', u32(sizes.length), ...timing),
    full('stsc', u32(1), u32(1), u32(sizes.length), u32(1)), full('stsz', u32(0), u32(sizes.length), ...sizes), full('stco', u32(1), u32(2000000)));
  const edts = edit ? [box('edts', full('elst', u32(2), u32(edit * 1000), u32(0xffffffff), u32(65536), u32(at), u32(0), u32(65536)))] : [];
  return box('trak', ...edts, box('mdia', box('mdhd', mdhd), full('hdlr', u32(0), Buffer.from('sbtl'), Buffer.alloc(12)), box('minf', stbl)));
}

test('MP4: the parsed timed text samples of the same file are the reference, gaps and edits included', () => {
  const lines = script(10), {App} = app(['mp4'], {XMLHttpRequest:function () { assert.fail('no request'); }});
  const mvhd = Buffer.alloc(20);
  mvhd.writeUInt32BE(1000, 12);
  const head = Buffer.concat([box('ftyp', Buffer.from('isom'), u32(0)),
    box('moov', box('mvhd', mvhd), textTrack(render(lines, 1), 'tur'), textTrack(render(lines, 2), 'hin', 30))]);
  let probe;
  App.probeMP4('fixture', result => { probe = result; }, head, 5000000);
  assert.deepEqual(Array.from(probe.subs, t => t.lang), ['tur', 'hin']);
  const samples = Array.from(probe.subs, t => t.samples);
  assert.ok(samples.every(list => list.length > 1000 && list.every(s => s.size === 12)), 'empty samples are not captions');
  for (const shift of [6.5, -6.5]) near(sync(render(lines, 3, {shift}), samples), shift, 'MP4 ' + shift);
});

// ---- MKV: the index the relay holds

const size = (n, width = 8) => { const b = Buffer.alloc(width); b.writeUIntBE(n, width - 6, 6); b[0] |= 1 << 8 - width; return b; };
const group = (id, ...parts) => { const b = Buffer.concat(parts); return Buffer.concat([Buffer.from(id, 'hex'), size(b.length), b]); };
const value = (id, n) => { const b = Buffer.alloc(6); b.writeUIntBE(n, 0, 6); return group(id, b); };
const entry = (type, number, ...extra) => group('ae', value('83', type), value('d7', number), ...extra);
const TRACKS = [entry(1, 1), entry(2, 2), ...[3, 4, 5, 6].map(n => entry(17, n)), entry(17, 7, value('55aa', 1)), entry(17, 8, value('537f', 5))];

function cueIndex(tracks, {duration = true} = {}) {
  const points = [value2(0, 1, 0)];
  function value2(time, track, length) {
    return {time, bytes:group('bb', value('b3', time), group('b7', value('f7', track), value('f1', 100), ...(length ? [value('b2', length)] : [])))};
  }
  tracks.forEach(({number, cues}) => cues.forEach(c => {
    points.push(value2(Math.round(c.start * 1000), number, duration ? Math.max(1, Math.round((c.end - c.start) * 1000)) : 0));
  }));
  points.sort((a, b) => a.time - b.time);
  return group('1c53bb6b', ...points.map(p => p.bytes));
}

// A file whose Cues sit near the end, or directly after the header.
function matroska(cues, {tracks = TRACKS, front = false} = {}) {
  const ebml = group('1a45dfa3'), total = front ? 200000 : 900000 + cues.length;
  const info = group('1549a966', value('2ad7b1', 1000000));
  const seek = at => group('114d9b74', group('4dbb', group('53ab', Buffer.from('1c53bb6b', 'hex')), value('53ac', at)));
  const start = ebml.length + 12, position = 900000 - 5000 - start;
  const file = Buffer.alloc(total, 0x55);
  Buffer.concat([ebml, Buffer.from('18538067', 'hex'), size(total - start),
    front ? Buffer.alloc(0) : seek(position), info, group('1654ae6b', ...tracks), front ? cues : Buffer.alloc(0),
    Buffer.from('1f43b675', 'hex'), Buffer.from('01ffffffffffffff', 'hex')]).copy(file);
  if (!front) cues.copy(file, start + position);
  return file;
}

async function relay(t, file, {warmSeconds = 2000, hold, open = openRelay} = {}) {
  const reads = [], sockets = new Set();
  const origin = http.createServer((req, res) => {
    if (req.url === '/movie') { reads.push('redirect'); res.writeHead(302, {Location:'/signed'}).end(); return; }
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range), end = b ? +b : file.length - 1;
    reads.push(+a);
    res.writeHead(206, {'Content-Range':`bytes ${a}-${end}/${file.length}`, 'Content-Length':end - a + 1});
    if (hold && +a) { res.write(file.subarray(+a, +a + 70000)); hold.release = () => res.end(file.subarray(+a + 70000, end + 1)); }
    else res.end(file.subarray(+a, end + 1));
  });
  origin.on('connection', s => sockets.add(s));
  await new Promise(r => origin.listen(0, '127.0.0.1', r));
  const opened = await open('http://127.0.0.1:' + origin.address().port + '/movie', 'video/mp4', null, 'Velvo', {fastStart:true, warmSeconds});
  t.after(() => { opened.close(); sockets.forEach(s => s.destroy()); origin.close(); });
  return {opened, reads, settle:() => new Promise(r => setTimeout(r, 120))};
}

// The app's XHR against the real loopback relay.
function loopback(log) {
  return class {
    open(method, url) { this.method = method; this.url = url; log.push([method, new URL(url).pathname.replace(/^\/[a-f0-9]{48}/, '')]); }
    send() {
      this.request = http.get(this.url, {agent:false, headers:{Origin:'null'}}, res => {
        const parts = [];
        res.on('data', p => parts.push(p));
        res.on('end', () => { if (this.aborted) return; this.status = res.statusCode; this.responseText = Buffer.concat(parts).toString(); this.onload(); });
      });
      this.request.on('error', () => { if (!this.aborted) this.onerror(); });
    }
    abort() { this.aborted = true; if (this.request) this.request.destroy(); }
  };
}
const ask = url => {
  const log = [], {App} = app(['vod-relay'], {XMLHttpRequest:loopback(log)});
  return new Promise(resolve => App.readRelaySubtitleTimes(url, (status, lists) => resolve({status, lists:JSON.parse(JSON.stringify(lists)), log})));
};

test('MKV: the relay gives the caption times of the index it holds, with no further upstream read', async t => {
  const lines = script(1), others = [3, 4, 5, 6].map(number => ({number, cues:render(lines, number)}));
  const cues = cueIndex([...others, {number:7, cues:lines.slice(0, 200)}, {number:8, cues:lines}]);
  const {opened, reads, settle} = await relay(t, matroska(cues));
  assert.equal(opened.container, 'mkv');
  await settle();
  const before = reads.slice();
  assert.ok(before.length >= 3, 'the resume preparation read the index');
  const {status, lists, log} = await ask(opened.url);
  assert.deepEqual([status, Object.keys(lists)], ['ok', ['3', '4', '5', '6']], 'neither forced nor offset tracks');
  assert.deepEqual(lists[3], others[0].cues.map(c => ({start:c.start, end:ms(c.start + Math.max(0.001, ms(c.end - c.start)))})));
  for (const shift of [8, -8]) near(sync(render(lines, 9, {shift}), Object.values(lists)), shift, 'MKV ' + shift);
  await Promise.all([ask(opened.url), ask(opened.url)]);
  assert.deepEqual(reads, before, 'no upstream read');
  assert.deepEqual(log, [['GET', '/subtitle-times']]);

  // Numbers only, and no route beside this one.
  const response = await fetch(opened.url + '/subtitle-times', {headers:{Range:'bytes=0-10'}});
  assert.deepEqual([response.status, response.headers.get('content-type'), response.headers.get('cache-control'), response.headers.get('content-range')],
    [200, 'application/json', 'no-store', null]);
  const body = await response.json();
  assert.deepEqual([Object.keys(body), Object.keys(body.tracks[0])], [['status', 'tracks'], ['track', 'times']]);
  for (const [path, method] of [['/subtitle-times', 'HEAD'], ['/subtitle-times', 'POST'], ['/subtitle-times', 'OPTIONS'], ['/subtitle-times/', 'GET'], ['/subtitle-times?x', 'GET'], ['/other', 'GET']]) {
    assert.equal((await fetch(opened.url + path, {method})).status, 404, method + path);
  }
  assert.deepEqual(reads, before);
  opened.close();
  assert.equal((await ask(opened.url)).status, 'missing', 'nothing after the relay closed');
});

test('MKV: an index inside the header window works without a resume', async t => {
  const lines = script(2, {count:300, first:5, last:1290}), cues = cueIndex([{number:3, cues:lines}]);
  const {opened, reads, settle} = await relay(t, matroska(cues, {front:true}), {warmSeconds:0});
  await settle();
  const before = reads.slice(), {status, lists} = await ask(opened.url);
  assert.equal(status, 'ok');
  near(sync(render(lines, 1, {shift:2}), Object.values(lists), 1300), 2, 'front index');
  assert.deepEqual(reads, before);
});

test('MKV: a missing, partial, incomplete or unusable index says so and reads nothing', async t => {
  const lines = script(3), good = cueIndex([{number:3, cues:lines}]);
  const cases = [
    ['missing', matroska(good), {warmSeconds:0}],                                   // started from the beginning
    ['missing', matroska(good).subarray(0, 895000 + 90000), {}],                    // truncated
    ['no-tracks', matroska(good, {tracks:[entry(1, 1), entry(2, 2)]}), {}],
    ['no-times', matroska(good, {tracks:[entry(1, 1), entry(17, 3, value('55aa', 1))]}), {}],
    ['no-times', matroska(cueIndex([{number:3, cues:lines}], {duration:false})), {}],
    ['no-times', matroska(cueIndex([])), {}],                                       // video cues only
    ['missing', Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(200000, 1)]), {}]
  ];
  for (const [i, [expected, file, options]] of cases.entries()) {
    const {opened, reads, settle} = await relay(t, file, options);
    await settle();
    const before = reads.slice(), {status, lists} = await ask(opened.url);
    assert.deepEqual([status, lists], [expected, {}], 'case ' + i);
    await settle();
    assert.deepEqual(reads, before, 'case ' + i);
    opened.close();
  }
  const hold = {}, {opened, settle} = await relay(t, matroska(good), {hold});
  await settle();
  assert.equal((await ask(opened.url)).status, 'pending');
  hold.release();
  await settle();
  assert.equal((await ask(opened.url)).status, 'ok');
});

// The real relay and parser, with every pass over an index on record. look
// runs each time a pass is about to ask whether to stop; hold delays the
// end of a pass.
function watched() {
  const parser = require('../service/mkv-resume'), path = require.resolve('../service/vod-relay');
  const real = parser.mkvSubtitleTimes, original = require.cache[path], passes = [], on = {look() {}, hold() {}};
  parser.mkvSubtitleTimes = async (header, cues, info, total, stopped) => {
    const pass = {looks:0, status:null};
    passes.push(pass);
    const result = await real(header, cues, info, total, () => { pass.looks++; on.look(pass); return stopped(); });
    pass.status = result.status;
    await on.hold(pass);
    return result;
  };
  delete require.cache[path];
  try { return {open:require(path).openRelay, passes, on}; }
  finally { parser.mkvSubtitleTimes = real; require.cache[path] = original; }
}
// The app's own client. leave() is what Back and manual changes do.
function client(url) {
  const {App} = app(['vod-relay'], {XMLHttpRequest:loopback([])}), it = {answer:null};
  it.done = new Promise(resolve => { it.leave = App.readRelaySubtitleTimes(url, (status, lists) => { it.answer = status; resolve({status, tracks:Object.keys(lists)}); }); });
  return it;
}
const until = async (ready, label) => { for (let i = 0; !ready(); i++) { assert.ok(i < 2000, label); await new Promise(r => setTimeout(r, 1)); } };

test('MKV: the pass over the index ends with its last client, while the relay stays open', async t => {
  const lines = script(1, {count:4200}), file = matroska(cueIndex([3, 4, 5, 6].map(number => ({number, cues:lines}))));
  const all = {status:'ok', tracks:['3', '4', '5', '6']};
  const {open, passes, on} = watched(), {opened, reads, settle} = await relay(t, file, {open});
  await settle();
  const before = reads.slice();
  assert.deepEqual(await client(opened.url).done, all);
  const whole = passes[0].looks;
  assert.ok(whole > 60, String(whole));

  // The only client leaves midway.
  const alone = client(opened.url);
  on.look = pass => { if (pass.looks === 2) alone.leave(); };
  await until(() => passes[1] && passes[1].status, 'the pass ended');
  assert.equal(passes[1].status, 'stopped');
  assert.ok(passes[1].looks < whole, `${passes[1].looks} of ${whole}`);
  assert.equal(alone.answer, null);
  // The relay still serves the video and the next request.
  on.look = () => {};
  const video = await fetch(opened.url, {headers:{Range:'bytes=0-9'}});
  assert.equal(video.status, 206);
  assert.deepEqual(Buffer.from(await video.arrayBuffer()), file.subarray(0, 10));
  assert.deepEqual(await client(opened.url).done, all);
  assert.equal(passes.length, 3);
  assert.deepEqual(reads, before, 'no upstream read');

  // Closing the relay ends a pass too, with its client still waiting.
  const last = client(opened.url);
  on.look = pass => { if (pass.looks === 2) opened.close(); };
  assert.equal((await last.done).status, 'missing');
  await until(() => passes[3].status, 'the pass ended with the relay');
  assert.equal(passes[3].status, 'stopped');
});

test('MKV: a client that leaves takes nothing from others or from a quick retry', async t => {
  const lines = script(1, {count:4200}), file = matroska(cueIndex([3, 4, 5, 6].map(number => ({number, cues:lines}))));
  const all = {status:'ok', tracks:['3', '4', '5', '6']};
  const {open, passes, on} = watched(), {opened, reads, settle} = await relay(t, file, {open});
  await settle();
  const before = reads.slice();

  // Two share one pass, and either of them leaves midway. Each step takes
  // 2 ms, so the second has long joined by then and most of the work is left.
  for (const leaver of [0, 1]) {
    const from = passes.length, both = [client(opened.url)];
    let left = 0;
    on.look = pass => {
      for (const start = Date.now(); Date.now() - start < 2;);
      if (pass.looks === 2) both.push(client(opened.url));
      if (pass.looks === 30) { both[leaver].leave(); left = pass.looks; }
    };
    await until(() => left, 'one left');
    assert.deepEqual(await both[1 - leaver].done, all, 'leaver ' + leaver);
    assert.equal(both[leaver].answer, null);
    assert.equal(passes.length, from + 1, 'one pass');
    assert.ok(passes[from].looks > 60, 'which went on without the other');
  }

  // Leaving midway and asking again at once.
  let retry;
  const first = client(opened.url);
  on.look = pass => { if (!retry && pass.looks === 2) { first.leave(); retry = client(opened.url); } };
  await until(() => retry, 'the retry began');
  assert.deepEqual(await retry.done, all);
  assert.equal(first.answer, null);

  // A stopped pass that ends late does not detach the new one from others.
  const from = passes.length;
  let release;
  const held = new Promise(resolve => { release = resolve; }), old = client(opened.url);
  on.look = pass => { if (pass === passes[from] && pass.looks === 2) old.leave(); };
  on.hold = pass => pass === passes[from] ? held : pass === passes[from + 1] ? next : null;
  let finish;
  const next = new Promise(resolve => { finish = resolve; });
  await until(() => passes[from] && passes[from].status === 'stopped', 'the first pass stopped');
  const fresh = client(opened.url);
  await until(() => passes[from + 1] && passes[from + 1].status === 'ok', 'a new pass ran');
  release();
  await settle();
  const joining = client(opened.url);
  await settle();
  finish();
  assert.deepEqual([await fresh.done, await joining.done], [all, all]);
  assert.equal(passes.length, from + 2, 'the late end left the new pass in place');
  assert.deepEqual(reads, before, 'no upstream read');
});

test('MKV: extraction yields to playback, is bounded and stops with the relay', async () => {
  const lines = script(4), file = matroska(cueIndex([{number:3, cues:lines}])), info = mkvInfo(file.subarray(0, 65536), file.length);
  const run = (cues, tracks, stopped = () => false) => {
    const f = matroska(cues, {tracks}), at = f.subarray(0, 65536);
    return mkvSubtitleTimes(at, cues, mkvInfo(at, f.length), f.length, stopped);
  };
  let turns = 0, done = false;
  const spin = () => { if (!done) { turns++; setImmediate(spin); } };
  setImmediate(spin);
  assert.equal((await mkvSubtitleTimes(file.subarray(0, 65536), file.subarray(info.cuesOffset), info, file.length, () => false)).status, 'ok');
  done = true;
  assert.ok(turns >= 5, 'other work ran in between');
  let looks = 0;
  assert.equal((await run(cueIndex([{number:3, cues:lines}]), TRACKS, () => ++looks === 2)).status, 'stopped');
  assert.equal(looks, 2);
  // A track above the limit is left out whole; a good one beside it stays.
  const long = Array.from({length:16001}, (_, i) => ({start:i * 0.5, end:i * 0.5 + 0.4}));
  const mixed = await run(cueIndex([{number:3, cues:long.slice(0, 800)}, {number:4, cues:lines}]), TRACKS);
  assert.deepEqual(mixed.tracks.map(x => x.track), [3, 4]);
  const compact = (id, n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return Buffer.concat([Buffer.from(id, 'hex'), Buffer.from([0x84]), b]); };
  const short = (id, ...parts) => { const b = Buffer.concat(parts); return Buffer.concat([Buffer.from(id, 'hex'), Buffer.from([0x80 + b.length]), b]); };
  const many = group('1c53bb6b', ...long.map((c, i) => short('bb', compact('b3', i * 500), short('b7', compact('f7', 3), compact('b2', 400)))),
    short('bb', compact('b3', 9000), short('b7', compact('f7', 4), compact('b2', 400))));
  assert.deepEqual((await run(many, TRACKS)).tracks, [{track:4, times:[9000, 9400]}]);
  for (const bad of [Buffer.alloc(40), many.subarray(0, 5000), group('1c53bb6b', group('bb', value('b7', 1)))]) assert.equal((await run(bad, TRACKS)).status, 'invalid');
});

test('the app accepts only well-formed caption times, ignores late replies and never leaves the relay route', () => {
  const requests = [];
  class XHR { open(method, url) { this.url = url; requests.push(this); } send() {} abort() { this.aborted = true; } }
  const {App} = app(['vod-relay'], {XMLHttpRequest:XHR});
  const answer = (act, late) => {
    const got = [];
    const cancel = App.readRelaySubtitleTimes('http://127.0.0.1:1/route', (status, lists) => got.push([status, JSON.parse(JSON.stringify(lists))]));
    const xhr = requests.at(-1);
    assert.equal(xhr.url, 'http://127.0.0.1:1/route/subtitle-times');
    assert.ok(xhr.timeout > 0 && xhr.timeout <= 5000);
    if (late) cancel();
    act(xhr);
    return got;
  };
  const reply = (body, status = 200) => xhr => { xhr.status = status; xhr.responseText = typeof body === 'string' ? body : JSON.stringify(body); xhr.onload(); };
  assert.deepEqual(answer(reply({status:'ok', tracks:[{track:3, times:[1000, 2500]}]})), [['ok', {3:[{start:1, end:2.5}]}]]);
  for (const status of ['pending', 'no-tracks', 'no-times']) assert.deepEqual(answer(reply({status})), [[status, {}]]);
  const bad = [{status:'ok'}, {status:'other'}, null, 'text', {status:'ok', tracks:[{track:0, times:[1, 2]}]}, {status:'ok', tracks:[{track:3, times:[1]}]},
    {status:'ok', tracks:[{track:3, times:[2, 1]}]}, {status:'ok', tracks:[{track:3, times:[1, '2']}]}, {status:'ok', tracks:[{track:3, times:[-1, 2]}]}, {status:'ok', tracks:[null]}];
  for (const body of bad) assert.deepEqual(answer(reply(body)), [['missing', {}]], JSON.stringify(body));
  assert.deepEqual(answer(reply({status:'ok', tracks:[{track:3, times:[1, 2]}]}, 404)), [['missing', {}]]);
  assert.deepEqual(answer(xhr => { xhr.onprogress({loaded:2e6}); xhr.onerror(); reply({status:'pending'})(xhr); }), [['missing', {}]]);
  assert.deepEqual(answer(xhr => { xhr.ontimeout(); xhr.onerror(); }), [['missing', {}]]);
  assert.deepEqual(answer(reply({status:'pending'}), true), []);
  assert.equal(requests.at(-1).aborted, true);
});
