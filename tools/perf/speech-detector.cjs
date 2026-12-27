#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline measurement of the speech detector (app/js/speech-activity.js) and
// of whole answers built on it, over synthetic films (see speech-media.cjs).
// Prints, per mix: speech time heard, other time marked as speech, how far
// marked starts are from real ones, and the answers for known shifts.
// Usage: node tools/perf/speech-detector.cjs [films=6]
'use strict';
const F = require('../../tests/speech-fixture.cjs');
const media = require('./speech-media.cjs');
const A = F.app(), {STEP} = A.speechActivity;
const FILMS = Math.max(1, +process.argv[2] || 6), SECONDS = 1200;

function hear(lines, seed, from, mix) {
  const {left, right} = media.sound(lines, seed, from, 40, mix), reduce = A.speechActivity.analyser(), began = process.hrtime();
  for (let i = 0; i + 1024 <= left.length; i += 1024) reduce.push(left.subarray(i, i + 1024), right.subarray(i, i + 1024));
  const result = reduce.finish(), took = process.hrtime(began);
  return {start:from, step:STEP, active:result.active, state:result.state, us:(took[0] * 1e6 + took[1] / 1e3) / result.active.length};
}
const at = (list, share) => list.length ? (list[Math.floor(share * (list.length - 1))] * 1000).toFixed(0) : '-';

const kit = media.open();
try {
  for (const [name, mix] of [...Object.entries(media.MIXES), ...Object.entries(media.EMPTY)]) {
    let hit = 0, miss = 0, extra = 0, rest = 0, us = 0, frames = 0, wrong = 0, worst = 0;
    const edges = [], answers = {};
    for (let film = 1; film <= FILMS; film++) {
      const seed = film * 31, lines = media.plan(kit.clips, seed, SECONDS), shift = [3.2, -7.5, 0, 41, -88.8, 0.6][film % 6], windows = [];
      for (let k = 0; k < 14 && windows.length < 8; k++) {
        const window = hear(lines, seed, 20 + k * 75, mix), share = window.active.reduce((sum, value) => sum + value, 0) / window.active.length;
        us += window.us; frames++;
        const spoken = mix.speech === false ? [] : lines.filter(line => line.end > window.start && line.start < window.start + 40);
        window.active.forEach((value, i) => { const t = window.start + (i + 0.5) * STEP, talk = spoken.some(line => t >= line.start && t < line.end); if (talk) value ? hit++ : miss++; else value ? extra++ : rest++; });
        spoken.forEach((line, i) => {
          if (line.start < window.start + 0.5 || i && line.start - spoken[i - 1].end < 0.5) return;
          let best = null;
          for (let j = 1; j < window.active.length; j++) if (window.active[j] && !window.active[j - 1]) { const off = window.start + j * STEP - line.start; if (Math.abs(off) < 0.6 && (best === null || Math.abs(off) < Math.abs(best))) best = off; }
          if (best !== null) edges.push(best);
        });
        if (window.state === 'ok' && share >= 0.12 && share <= 0.85) windows.push(window);
      }
      const result = A.speechSync.estimate(F.captions(lines, seed, {shift}), windows, SECONDS), answer = result.reason || 'match';
      answers[answer] = (answers[answer] || 0) + 1;
      if (!result.reason) { const error = Math.abs(result.shift - shift); worst = Math.max(worst, error); if (error > 0.5 || mix.speech === false) wrong++; }
    }
    edges.sort((a, b) => a - b);
    console.log([name.padEnd(20), ('heard ' + (hit + miss ? Math.round(100 * hit / (hit + miss)) + '%' : '-')).padEnd(10), ('false ' + (100 * extra / (extra + rest)).toFixed(1) + '%').padEnd(12),
      (`starts ${at(edges, 0.05)}/${at(edges, 0.5)}/${at(edges, 0.95)} ms`).padEnd(24), (us / frames).toFixed(0) + ' us/frame', 'wrong ' + wrong, 'worst ' + worst.toFixed(2) + ' s', JSON.stringify(answers)].join('  '));
  }
} finally { kit.close(); }
