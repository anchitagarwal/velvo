#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline measurement of the speech sync estimator (app/js/speech-sync.js).
// Dialogue, captions and detector output are all synthetic, so this measures
// the decision rules, not how well speech is heard in real films.
// Each case prints its answers, the error of offered offsets against the
// known one, wrong offers (more than 0.5 s off, or any offer where none is
// right) with a 95% upper bound, and the time per comparison.
// Usage: node tools/perf/speech-sync.cjs [cases=200]
'use strict';
const F = require('../../tests/speech-fixture.cjs');
const A = F.app();
const N = Math.max(1, +process.argv[2] || 200), PLAN = {windows:8, tries:14, period:75};
const DURATION = 10263;
const SHIFTS = [0, -4.3, 7.7, -62.4, 118.2, -119, 31.5, 0.6, -0.4, 12];

// What find() would keep: the first eight windows with a middling share.
function gather(lines, seed, options = {}) {
  const share = window => window.active.reduce((sum, value) => sum + value, 0) / window.active.length;
  const from = 40 + (seed * 977) % (DURATION - 1400);
  return F.heard(lines, seed + 500, {from, windows:PLAN.tries, period:PLAN.period, ...options})
    .filter(window => share(window) >= 0.12 && share(window) <= 0.85).slice(0, PLAN.windows);
}
function make(seed, {cue = {}, ear = {}, shift = SHIFTS[seed % SHIFTS.length]} = {}) {
  const lines = F.script(seed);
  return {lines, cues:F.captions(lines, seed + 900, {shift, ...cue}), windows:gather(lines, seed, ear), shift};
}
// Active stretches unrelated to any caption.
function pattern(seed, next) {
  const r = F.random(seed * 31 + 7), lines = [];
  for (let t = 0; t < DURATION;) { const [on, off] = next(r, t); lines.push({start:t, end:t + on}); t += on + off; }
  return lines;
}
const unrelated = next => seed => ({cues:make(seed).cues, windows:gather(pattern(seed, next), seed, {missed:0, extra:0})});
// Captions at regular intervals, as in a sing-along or a machine-timed file.
const metronome = (period, long, shift = 0) => Array.from({length:Math.floor(DURATION / period)}, (_, i) => ({start:i * period + shift, end:i * period + shift + long}));
function cut(seed, jump) {
  const made = make(seed, {shift:0}), at = made.windows[Math.floor(made.windows.length / 2)];
  const where = at ? at.start - 20 : 5000;
  return {cues:made.cues.map(cue => cue.start > where ? {start:cue.start + jump, end:cue.end + jump} : cue), windows:made.windows};
}

const RIGHT = [
  ['clear dialogue, ten shifts', seed => make(seed)],
  ['noisy: 20% missed, 4 false/min', seed => make(seed, {cue:{jitter:0.2, drop:0.12, hold:1}, ear:{missed:0.2, extra:4, edge:0.12}})],
  ['very noisy: 35% missed, 8/min', seed => make(seed, {cue:{jitter:0.3, drop:0.2, hold:1.4}, ear:{missed:0.35, extra:8, edge:0.2}})],
  ['half of the speech missed', seed => make(seed, {ear:{missed:0.5, extra:2}})],
  ['captions 0.3 s before speech', seed => ({...make(seed, {cue:{lead:0.3}}), shift:SHIFTS[seed % SHIFTS.length] - 0.3})]
];
const NONE = [
  ['silence', seed => ({cues:make(seed).cues, windows:gather([], seed, {extra:0})})],
  ['captions of another film', seed => ({cues:F.captions(F.script(seed + 7000), seed), windows:make(seed).windows})],
  ['effects at random', unrelated(r => [0.2 + r() * 1.5, 0.5 + r() * 6])],
  ['music with a steady beat', unrelated(() => [0.25, 0.25])],
  ['phrases of a song', unrelated((r, t) => [2.6, 1.4 + (Math.floor(t / 4) % 4 === 3 ? 4 : 0)])],
  ['long scenes of music', unrelated(r => [5 + r() * 25, 5 + r() * 25])],
  ['regular captions, real speech', seed => ({cues:metronome(4, 2.5), windows:make(seed).windows})],
  ['regular captions and sound', seed => ({cues:metronome(4, 2.5), windows:gather(metronome(4, 2.5), seed, {missed:0, extra:0})})],
  ['uneven repeats every 48 s', seed => { const part = F.script(seed, {count:9, first:0, last:44});
    const all = Array.from({length:210}, (_, k) => part.map(line => ({start:line.start + k * 48, end:line.end + k * 48}))).flat();
    return {cues:F.captions(all, seed), windows:gather(all, seed)}; }],
  ['shift of 135 to 250 s', seed => ({...make(seed, {shift:[135, -140, 250, -250][seed % 4]}), shift:undefined})],
  ['25 against 23.976 frames', seed => ({...make(seed, {shift:0, cue:{scale:23.976 / 25}}), shift:undefined})],
  ['24 against 23.976 frames', seed => ({...make(seed, {shift:0, cue:{scale:24 / 23.976}}), shift:undefined})],
  ['a scene of 18 s added', seed => cut(seed, 18)],
  ['a scene of 1.5 s added', seed => cut(seed, 1.5)],
  ['captions end at 6336 s', seed => { const made = make(seed); return {cues:made.cues.filter(cue => cue.end < 6336), windows:made.windows}; }]
];

const at = (list, share) => list.length ? list[Math.floor(share * (list.length - 1))].toFixed(2) : '-';
function measure([name, build], right) {
  const answers = {}, errors = [];
  let wrong = 0, ms = 0;
  for (let seed = 1; seed <= N; seed++) {
    const {cues, windows, shift} = build(seed), began = process.hrtime();
    const result = A.speechSync.estimate(cues, windows, DURATION), took = process.hrtime(began);
    ms += took[0] * 1000 + took[1] / 1e6;
    const answer = result.reason || 'match';
    answers[answer] = (answers[answer] || 0) + 1;
    if (result.reason) continue;
    if (!right) { wrong++; continue; }
    const error = Math.abs(Math.round(result.shift * 10) / 10 - shift);
    errors.push(error);
    if (error > 0.5) wrong++;
  }
  errors.sort((a, b) => a - b);
  const share = wrong / N, z = 1.96, bound = (share + z * z / 2 / N + z * Math.sqrt(share * (1 - share) / N + z * z / 4 / N / N)) / (1 + z * z / N);
  console.log([name.padEnd(32), ('offers ' + (answers.match || 0) + '/' + N).padEnd(16), ('wrong ' + wrong + ' (<' + (bound * 100).toFixed(1) + '%)').padEnd(16),
    right ? ('error ' + at(errors, 0.5) + '/' + at(errors, 0.95) + '/' + at(errors, 1) + ' s').padEnd(24) : '', (ms / N).toFixed(0) + ' ms',
    JSON.stringify(answers)].join('  '));
  return {name, wrong, offers:answers.match || 0};
}

if (require.main === module) {
  console.log('One shift is right (error: median/95%/largest)');
  RIGHT.forEach(entry => measure(entry, true));
  console.log('\nNo shift is right');
  NONE.forEach(entry => measure(entry, false));
}
module.exports = {RIGHT, NONE, DURATION};
