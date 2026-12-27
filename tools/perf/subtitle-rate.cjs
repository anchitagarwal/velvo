#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline measurement of the speed conversion in automatic subtitle sync
// (app/js/subtitle-sync.js). All captions are synthetic and seeded, so the
// answers repeat exactly; only the times vary. It measures the decision
// rules, not how real subtitles or dialogue behave.
// Speed: slices, the longest of any in three runs, and the least CPU time.
// Right: offers for captions that need a standard conversion, and their
// largest error. None right: captions that no conversion fits. An offer
// there is wrong when over 1% of the captions end up more than 0.5 s from
// their true time, or when there is no true time. The bound is the 95% upper
// one for the share of wrong offers.
// Usage: node tools/perf/subtitle-rate.cjs [cases=60] [speed|answers]
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {script, render, random, RATES, NOISY, SOUNDS, EPISODE, HOUR, make, change, move, moveScene} = require('../../tests/subtitle-sync-fixture.cjs');
const N = Math.max(1, +process.argv[2] || 60), only = process.argv[3];
const FILM = 10263, F = 24000 / 1001, SCENE = [3, -10, 25, -4];
const source = fs.readFileSync(path.join(__dirname, '../../app/js/subtitle-sync.js'), 'utf8');
const cpu = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };

// Runs a comparison to its end, slice by slice, without the pauses.
function find(cues, tracks, duration) {
  const App = {}, timers = [];
  new Function('App', 'setTimeout', 'clearTimeout', source)(App, fn => timers.push(fn), () => {});
  const out = {slices:0, longest:0, cpu:0};
  App.subtitleSync.find(cues, tracks, duration, result => { out.result = result; });
  while (timers.length) {
    const from = cpu();
    timers.shift()();
    const took = cpu() - from;
    out.slices++; out.cpu += took; out.longest = Math.max(out.longest, took);
  }
  return out;
}

const at = (lines, rate, shift = 0) => lines.map(c => ({start:c.start * rate + shift, end:c.end * rate + shift}));
// The delay grows by step every period seconds of the video.
const steps = (seed, step, period, size) => { const made = make(seed, {rate:1, size}); return change(made, c => move(c, step * Math.floor((c.truth + seed * 37 % period) / period))); };
// A track whose captions move by a further step at every one of the times.
const jump = (track, times, by) => track.map(c => { const step = by * times.filter(time => c.start > time).length; return {start:c.start + step, end:c.end + step}; });
const turn = (tracks, seed) => seed % 2 ? tracks.slice().reverse() : tracks;
function scene(seed, options, places) {
  const made = make(seed, options), room = made.own.length - 29, from = seed * 131 % (places || room);
  return moveScene(made, from < room ? from : seed * 131 % room, 30, SCENE[seed % 4]);
}
const tail = (seed, options) => { const made = make(seed, options), count = 4 + seed % 17; return moveScene(made, made.own.length - count, count, SCENE[seed % 4]); };
const lost = own => own.map(c => ({start:c.start, end:c.end}));

const RIGHT = [
  ['film', seed => make(seed)],
  ['film, noisy', seed => make(seed, {kind:NOISY})],
  ['film, extra sounds', seed => make(seed, {kind:SOUNDS})],
  ['film, one reference', seed => make(seed, {refs:1})],
  ['film, unrelated track too', seed => { const made = make(seed, {refs:1}); return {...made, tracks:made.tracks.concat([script(seed + 5000), render(script(seed + 6000), 1, SOUNDS)])}; }],
  ['43 min episode', seed => make(seed, {size:HOUR})],
  ['43 min episode, noisy', seed => make(seed, {size:HOUR, kind:NOISY})],
  ['21 min episode', seed => make(seed, {size:EPISODE})],
  ['21 min episode, noisy', seed => make(seed, {size:EPISODE, kind:NOISY})]
];
const ODD = [0.95, 0.9585, 0.9595, 0.9605, 0.97, 0.9985, 0.9995, 1.0005, 1.0015, 1.002, 1.03, 1.0412, 1.0422, 1.0432, 1.05];
const NONE = [
  ['another film', seed => { const made = make(seed); return {...made, own:lost(at(script(seed + 7000), 1 / made.rate))}; }],
  ['another episode', seed => { const made = make(seed, {size:EPISODE}); return {...made, own:lost(at(script(seed + 7000, EPISODE), 1 / made.rate))}; }],
  ['other speeds', seed => make(seed, {rate:ODD[seed % ODD.length], shift:0.2})],
  ['other speeds, episode', seed => make(seed, {rate:ODD[seed % ODD.length], shift:0.2, size:EPISODE})],
  ['ends at 62%', seed => { const made = make(seed); return change(made, c => c.truth < made.duration * 0.62 && c); }],
  ['a missing scene', seed => { const made = make(seed), from = 300 + seed * 611 % 9000; return change(made, c => (c.truth < from || c.truth > from + 500) && c); }],
  ['one cut of 1 to 60 s', seed => { const made = make(seed), from = made.duration * (0.05 + seed * 7 % 19 / 20 * 0.9); return change(made, c => c.truth > from ? move(c, [1, -2, 5, 15, -20, 60][seed % 7 % 6]) : c); }],
  // Always 30 whole captions. A start that would leave fewer is taken again.
  ['30 captions moved', seed => scene(seed, {}, 1300)],
  ['noisy: 30 moved', seed => scene(seed, {size:seed % 2 ? HOUR : EPISODE, kind:NOISY}, 280)],
  ['noisy: 30 moved, one track', seed => scene(seed, {size:seed % 2 ? HOUR : EPISODE, kind:NOISY, refs:1}, 280)],
  ['noisy: 30 moved anywhere', seed => scene(seed, {size:seed % 2 ? HOUR : EPISODE, kind:NOISY})],
  ['extra sounds: 30 moved', seed => scene(seed, {size:seed % 2 ? HOUR : EPISODE, kind:SOUNDS})],
  ['last 4 to 20 moved', seed => tail(seed, {size:seed % 2 ? HOUR : EPISODE})],
  ['noisy: last 4 to 20 moved', seed => tail(seed, {size:seed % 2 ? HOUR : EPISODE, kind:NOISY})],
  ['noisy: one cut', seed => { const made = make(seed, {size:seed % 2 ? HOUR : EPISODE, kind:NOISY}), from = made.duration * (0.1 + seed * 7 % 17 / 17 * 0.8); return change(made, c => c.truth > from ? move(c, [1, -2, 8, -30][seed % 4]) : c); }],
  ['noisy: one track with a cut', seed => { const made = make(seed, {size:seed % 2 ? HOUR : EPISODE, kind:NOISY}); return {...made, own:lost(made.own), tracks:turn([made.tracks[0], jump(made.tracks[1], [made.duration * (0.1 + seed * 7 % 17 / 17 * 0.8)], [1, -2, 8, -30][seed % 4])], seed)}; }],
  ['delay in steps of 1 s', seed => steps(seed, seed % 2 ? 1 : -1, 1000)],
  ['delay in steps of 0.7 s', seed => steps(seed, seed % 2 ? 0.7 : -0.7, 700)],
  ['delay in steps, episode', seed => steps(seed, seed % 2 ? 0.65 : -0.65, 650, EPISODE)],
  ['4% in steps of 10 s', seed => steps(seed, seed % 2 ? 10 : -10, 240)],
  ['two rates, one per half', seed => { const made = make(seed, {shift:0}), next = RATES[seed % 6 ^ 1]; return change(made, c => c.truth < made.duration / 2 ? c : {...c, start:c.truth / next, end:c.truth / next + 2}); }],
  ['every line at two rates', seed => { const made = make(seed, {shift:0}), next = RATES[seed % 6 ^ 1]; return {...made, own:made.own.concat(made.own.map(c => ({truth:c.truth, start:c.truth / next, end:c.truth / next + 2}))).sort((a, b) => a.start - b.start)}; }],
  ['most lines at a second rate', seed => { const made = make(seed, {shift:0}), next = RATES[(seed + 1 + seed % 5) % 6], r = random(seed); return {...made, own:made.own.concat(made.own.filter(() => r() < 0.7).map(c => ({truth:c.truth, start:c.truth / next, end:c.truth / next + 2}))).sort((a, b) => a.start - b.start)}; }],
  ['tracks at two rates', seed => { const made = make(seed, {shift:0}); return {...made, own:lost(made.own), tracks:[made.tracks[0], at(made.tracks[1], RATES[seed % 6 ^ 1] / made.rate)]}; }],
  ['tracks 4 s apart', seed => { const made = make(seed); return {...made, own:lost(made.own), tracks:[made.tracks[0], at(made.tracks[1], 1, seed % 2 ? 4 : -4)]}; }],
  ['one track with a cut', seed => { const made = make(seed); return {...made, own:lost(made.own), tracks:turn([made.tracks[0], jump(made.tracks[1], [made.duration * (0.08 + seed * 7 % 19 / 19 * 0.84)], [1, 5.5, -3, 12, -45][seed % 5])], seed)}; }],
  ['one episode track with a cut', seed => { const made = make(seed, {size:EPISODE}); return {...made, own:lost(made.own), tracks:turn([made.tracks[0], jump(made.tracks[1], [made.duration * (0.12 + seed * 7 % 19 / 19 * 0.76)], [1, 5.5, -3, 12, -45][seed % 5])], seed)}; }],
  ['one track with six cuts', seed => { const made = make(seed); return {...made, own:lost(made.own), tracks:turn([made.tracks[0], jump(made.tracks[1], [1, 2, 3, 4, 5, 6].map(i => made.duration * i / 7), seed % 2 ? 9 : -9)], seed)}; }],
  ['regular captions', seed => { const made = make(seed), gap = 3 + seed % 7; return {...made, own:Array.from({length:Math.floor(FILM / gap)}, (_, i) => ({start:i * gap, end:i * gap + 2}))}; }]
];

function speed() {
  const lines = script(1), video = at(lines, F / 25, -0.2), dense = Array.from({length:20000}, (_, i) => ({start:i * 0.21, end:i * 0.21 + 0.2}));
  const tracks = (count, from = video) => Array.from({length:count}, (_, i) => render(from, i + 11));
  const long = script(2, {count:4000, first:20, last:20000}), other = at(long, F / 25);
  const CASES = [
    ['4 tracks, fixed shift', at(lines, 1, 5), tracks(4, lines), FILM],
    ['4 tracks, conversion', lines, tracks(4), FILM],
    ['4 tracks, no match', lines, [1, 2, 3, 4].map(seed => script(seed + 50)), FILM],
    ['32 tracks, conversion', lines, tracks(32), FILM],
    ['32 tracks, no match', lines, tracks(32).map((_, i) => script(i + 50)), FILM],
    ['32 long tracks, conversion', long, tracks(32, other), 20050],
    ['32 dense tracks', lines, Array(32).fill(Array.from({length:16000}, (_, i) => ({start:i * 0.64, end:i * 0.64 + 0.5}))), FILM],
    ['32 dense, dense captions', dense, Array(32).fill(dense), 4200]
  ];
  console.log('speed'.padEnd(30) + 'answer      slices  longest ms   CPU ms');
  for (const [label, own, list, duration] of CASES) {
    find(own, list, duration);                                    // compiles the code first
    const runs = Array.from({length:3}, () => find(own, list, duration)), of = (pick, key) => pick(...runs.map(run => run[key]));
    const {state, rate} = runs[0].result;
    console.log(label.padEnd(30) + (state + (rate ? ' ' + rate.toFixed(4) : '')).padEnd(14) + String(runs[0].slices).padStart(5) + of(Math.max, 'longest').toFixed(1).padStart(11) + of(Math.min, 'cpu').toFixed(0).padStart(9));
  }
}

function answers() {
  console.log('\nright'.padEnd(33) + 'offered   largest error');
  for (const [label, build] of RIGHT) {
    let offered = 0, worst = 0, wrong = 0;
    for (let seed = 0; seed < N; seed++) {
      const made = build(seed), {result} = find(made.own, made.tracks, made.duration);
      if (result.state !== 'match') continue;
      offered++;
      if (Math.abs((result.rate || 1) - made.rate) > 1e-9) wrong++;
      worst = Math.max(worst, Math.abs(result.tenths / 10 - made.shift));
    }
    console.log(label.padEnd(32) + (offered + '/' + N).padStart(7) + (worst.toFixed(2) + ' s').padStart(14) + (wrong ? '   at another rate: ' + wrong : ''));
  }
  console.log('\nnone right'.padEnd(33) + 'offered     wrong   bound');
  let all = 0, bad = 0;
  for (const [label, build] of NONE) {
    let offered = 0, wrong = 0;
    for (let seed = 0; seed < N; seed++) {
      const made = build(seed), {result} = find(made.own, made.tracks, made.duration);
      if (result.state !== 'match') continue;
      offered++;
      const off = made.own.filter(c => !(Math.abs(c.start * (result.rate || 1) - result.tenths / 10 - c.truth) <= 0.5)).length;
      if (off > made.own.length * 0.01) wrong++;
    }
    all += N; bad += wrong;
    console.log(label.padEnd(32) + (offered + '/' + N).padStart(7) + String(wrong).padStart(10) + '   ' + bound(wrong, N));
  }
  console.log('all'.padEnd(32) + ''.padStart(7) + (bad + '/' + all).padStart(10) + '   ' + bound(bad, all));
}

// The exact 95% upper bound for a share seen k times in n (Clopper-Pearson).
function bound(k, n) {
  let lo = k / n, hi = 1;
  for (let step = 0; step < 50 && k < n; step++) {
    const p = (lo + hi) / 2;
    let term = Math.pow(1 - p, n), sum = term;
    for (let i = 1; i <= k; i++) { term *= (n - i + 1) / i * p / (1 - p); sum += term; }
    if (sum > 0.05) lo = p; else hi = p;
  }
  return (hi * 100).toFixed(1) + '%';
}

if (only !== 'answers') speed();
if (only !== 'speed') answers();
