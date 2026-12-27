#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Deterministic offline model of the seek preview: a fake clock, remote keys
// and a decoder that takes a set time per seek. It runs the real scrub.js and
// forwards `seeked` to ready() as player.js does. Nothing here is a TV
// measurement: "done" is the decoder's `seeked`, never a visible frame.
// Usage: node tests/scrub-fixture.cjs [--ref <git revision, default HEAD>]
// compares that revision with the working copy. --candidate <name> compares it
// with the working copy plus one rejected faster timing from CANDIDATES;
// --delay <ms> replaces the 80 ms in it.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const FF = 39, RW = 37;

function source(ref) {
  return ref ? execFileSync('git', ['show', ref + ':app/js/scrub.js'], {cwd:root, encoding:'utf8'}) :
    fs.readFileSync(path.join(root, 'app/js/scrub.js'), 'utf8');
}

// Faster timings that were tried and rejected, as patches to the real code.
const CANDIDATES = {
  // Every release settles after 80 ms.
  release80:[['timer = setTimeout(settle, 180);', 'timer = setTimeout(settle, 80);']],
  // Only a release after a real held advance, to a buffered target, while the
  // decoder is idle. Taps keep 180 ms.
  held80:[['timer = setTimeout(settle, 180);', `var early = advanced > start && !v.seeking, b = v.buffered, inside = false;
        for (var i = 0; i < b.length; i++) if (b.start(i) <= target && target < b.end(i)) inside = true;
        timer = setTimeout(settle, early && inside ? 80 : 180);`]],
  // A settle that found the decoder busy runs on `seeked`, not at the next check.
  seeked:[['var timer, origin, left;', 'var timer, origin, left, waiting;'],
    ['if (v.seeking) { timer', 'waiting = v.seeking;\n      if (v.seeking) { timer'],
    ['clearTimeout(timer);\n      advanced = now;', 'clearTimeout(timer); waiting = false;\n      advanced = now;'],
    ['key = null;\n        clearTimeout(timer);', 'key = null;\n        clearTimeout(timer); waiting = false;'],
    ['frame.textContent = A.fmtTime(v.currentTime); }', 'frame.textContent = A.fmtTime(v.currentTime); if (waiting) { clearTimeout(timer); settle(); } }']]
};
// delay replaces the 80 ms, to test how narrow the early settle can be.
function candidate(name, delay = 80) {
  if (!CANDIDATES[name]) throw new Error('Unknown candidate. Use ' + Object.keys(CANDIDATES).join(', '));
  return CANDIDATES[name].reduce((code, [from, to]) => {
    if (code.split(from).length !== 2) throw new Error('scrub.js changed: update the ' + name + ' patch');
    return code.replace(from, () => to.replace(/\b80\b/, delay));
  }, source());
}

function element() {
  const classes = new Set();
  return {style:{}, textContent:'', classList:{add:c => classes.add(c), remove:c => classes.delete(c), contains:c => classes.has(c)}};
}

// Where a seek stops, from its target, the position before it and its index.
const LANDINGS = {
  early:to => Math.max(0, to - 4),
  late:to => to + 4,
  'first early':(to, from, index) => index ? to : to - 4,
  'first ignored':(to, from, index) => index ? to : from,
  ignored:(to, from) => from
};

// latency(target): ms from seek to `seeked`. land: as in LANDINGS.
// events: false drops every `seeked`, as a decoder that never reports it.
// buffered: [start, end] ranges, by default everything.
function createSim({code = source(), at = 3600, duration = 7200, paused = false, latency = () => 100, land = x => x,
  events = true, buffered = [[0, duration]]} = {}) {
  let now = 0, order = 0, position = at, job = null, peakTimers = 0;
  const timers = new Map(), seeks = [], updates = [], log = [];
  const App = {fmtTime:String};
  const context = vm.createContext({App, Date:{now:() => now},
    setTimeout(fn, delay) {
      timers.set(++order, {at:now + delay, order, fn});
      peakTimers = Math.max(peakTimers, timers.size);
      return order;
    },
    clearTimeout(id) { timers.delete(id); }});
  vm.runInContext(code, context);
  const video = Object.assign(element(), {duration, paused, seeking:false,
    buffered:{length:buffered.length, start:i => buffered[i][0], end:i => buffered[i][1]},
    pause() { this.paused = true; log.push('pause'); }, play() { this.paused = false; log.push('play'); }});
  Object.defineProperty(video, 'currentTime', {get:() => position, set(to) {
    const seek = {at:now, to, from:position, index:seeks.length, concurrent:!!job, done:null};
    seeks.push(seek);
    position = to;
    video.seeking = true;
    job = {at:now + latency(to), order:++order, seek};
  }});
  const panel = element(), frame = element(), label = element();
  panel.querySelector = selector => selector === '.frame-time' ? frame : label;
  const scrub = App.createScrubber(video, panel, t => updates.push(t));
  const sim = {video, panel, frame, label, scrub, seeks, updates, log, context, App,
    onseeked:() => scrub.ready(),
    // OK or Back. wanted is where it should leave the picture.
    act(action) { sim.wanted = action === 'cancel' ? scrub.origin() : scrub.destination(); scrub[action](); return now; },
    get now() { return now; },
    get timers() { return timers.size; },
    get peakTimers() { return peakTimers; },
    // Runs timers and decoder completions in time order up to `to`.
    until(to) {
      for (;;) {
        let id = null, next = job && job.at <= to ? job : null;
        timers.forEach((timer, key) => {
          if (timer.at <= to && (!next || timer.at < next.at || timer.at === next.at && timer.order < next.order)) { next = timer; id = key; }
        });
        if (!next) break;
        now = Math.max(now, next.at);
        if (id !== null) { timers.delete(id); next.fn(); continue; }
        job = null;
        position = land(next.seek.to, next.seek.from, next.seek.index);
        next.seek.done = now;
        video.seeking = false;
        if (events) sim.onseeked();
      }
      now = Math.max(now, to);
      return sim;
    },
    wait(ms) { return sim.until(now + ms); },
    down(code = FF) { scrub.step(code === FF ? 1 : -1, code); return sim; },
    up(code = FF) { scrub.release(code); return sim; },
    tap(code = FF, ms = 80) { return sim.down(code).wait(ms).up(code); },
    // Key repeat until `ms` after the press; the key is still down after.
    hold(ms, code = FF, {delay = 500, repeat = 100} = {}) {
      const start = now;
      sim.down(code);
      for (let t = delay; t <= ms; t += repeat) sim.until(start + t).down(code);
      return sim.until(start + ms);
    }};
  return sim;
}

// Seek scheduling for one interaction, in ms. play(sim) returns the time of
// the last release, or of the last key or OK or Back when none came. reached and offBy
// compare where the decoder really stopped with the destination, so a seek
// that merely finished is not counted as a success.
function measure(options, play) {
  // Far from both ends, so a larger step never saves a seek by hitting one.
  const sim = createSim({at:20000, duration:40000, ...options}), released = play(sim);
  sim.wait(20000);
  const first = sim.seeks[0], last = sim.seeks[sim.seeks.length - 1], idle = !sim.video.seeking && sim.timers === 0;
  const offBy = Math.abs(sim.video.currentTime - (sim.scrub.pending() ? sim.scrub.destination() : sim.wanted));
  return {seeks:sim.seeks.length, concurrent:sim.seeks.filter(s => s.concurrent).length, peakTimers:sim.peakTimers,
    inputToFirstSeek:first ? first.at : null, inputToFirstDone:first ? first.done : null,
    releaseToFinalSeek:last ? last.at - released : null, releaseToFinalDone:last ? last.done - released : null,
    idle, offBy, reached:idle && offBy <= 0.1};
}

const release = (sim, code) => { sim.up(code); return sim.now; };
const taps = (sim, count, every, code = FF) => {
  for (let i = 1; i < count; i++) sim.tap(code).wait(every - 80);
  return release(sim.down(code).wait(80), code);
};
const slow = {latency:() => 700}, early = {land:LANDINGS.early}, atEnd = {at:39990};
const SCENARIOS = {
  'single tap':[{}, s => taps(s, 1)],
  'five taps 540 ms apart, 1900 ms decoder':[{latency:() => 1900}, s => taps(s, 5, 540)],
  'hold 9 s':[{}, s => release(s.hold(9000))],
  'hold 3.8 s, 700 ms decoder':[slow, s => release(s.hold(3800))],
  'hold 3.5 s, lands 4 s early':[early, s => release(s.hold(3500))],
  'press 1 s, lands 4 s early':[early, s => release(s.down().wait(1000))],
  'hold 9 s at the end, lands 4 s early':[{...early, ...atEnd}, s => release(s.hold(9000))],
  'hold 9 s at the start, lands 4 s late':[{land:LANDINGS.late, at:10}, s => release(s.hold(9000, RW), RW)],
  'press 0.68 s, first lands early, 700 ms':[{...slow, land:LANDINGS['first early']}, s => release(s.down().wait(680))],
  'press 0.5 s, first seek ignored':[{land:LANDINGS['first ignored']}, s => release(s.down().wait(500))],
  'hold 9 s at the end, all seeks ignored':[{land:LANDINGS.ignored, ...atEnd}, s => release(s.hold(9000))]
};

// Interactions of many lengths and spacings against several decoder speeds.
function sweeps() {
  const all = {'exact: holds':[], 'exact: tap series':[], 'exact: hold, then a tap':[], 'early: holds':[], 'early: presses':[],
    'early: holds at the end':[], 'late: holds at the start':[], 'ignored: holds at the end':[],
    'first early: presses':[], 'first ignored: presses':[]};
  for (const delay of [40, 150, 400, 700, 1100, 1900]) {
    for (let hold = 600; hold <= 9900; hold += 310) {
      all['exact: holds'].push({delay, hold});
      for (let pause = 60; pause <= 1740; pause += 120) all['exact: hold, then a tap'].push({delay, hold, pause, taps:1});
      all['early: holds'].push({delay, hold, land:'early'});
      all['early: holds at the end'].push({delay, hold, land:'early', at:39990});
      all['late: holds at the start'].push({delay, hold, land:'late', at:10, key:RW});
      all['ignored: holds at the end'].push({delay, hold, land:'ignored', at:39990});
    }
    for (let every = 100; every <= 900; every += 40) all['exact: tap series'].push({delay, taps:5, every});
    for (let press = 100; press <= 1500; press += 50) {
      all['early: presses'].push({delay, press, land:'early'});
      all['first early: presses'].push({delay, press, land:'first early'});
      all['first ignored: presses'].push({delay, press, land:'first ignored'});
    }
  }
  return all;
}
// The same holds, with the next input `pause` ms after release: before the
// 180 ms settle, or soon after a slow decoder ends a seek the settle waits for.
function followUps(pauses = Array.from({length:22}, (_, i) => 5 + 20 * i)) {
  const all = {}, next = {'then a tap':{taps:1}, 'then a tap back':{taps:1, tapKey:RW}, 'then Back':{act:'cancel'}, 'then OK':{act:'finish'},
    'no input':{}, 'no input, unbuffered':{buffered:[]}, 'no keyup':{noKeyup:true}};
  for (const [name, input] of Object.entries(next)) {
    all[name] = [];
    for (const delay of [40, 150, 400, 700, 1100, 1900]) {
      for (let hold = 600; hold <= 9900; hold += 310) {
        if (!input.taps && !input.act) { all[name].push({delay, hold, ...input}); continue; }
        for (const pause of pauses) all[name].push({delay, hold, pause, ...input});
      }
    }
  }
  return all;
}
// The last moment before the settle, which the pauses above skip.
const lateInputs = () => Object.fromEntries(Object.entries(followUps([179])).filter(([name]) => name.startsWith('then ')));
function runCase(code, {delay, press, hold, key = FF, pause, taps:count, tapKey = FF, act, noKeyup, every, land, buffered, at = 20000}) {
  return measure({code, at, latency:() => delay, ...(land && {land:LANDINGS[land]}), ...(buffered && {buffered})}, s => {
    if (press) return release(s.down().wait(press));
    if (!hold) return taps(s, count, every);
    if (noKeyup) return s.hold(hold, key).now;
    const released = release(s.hold(hold, key), key);
    if (act) return s.wait(pause).act(act);
    return count ? taps(s.wait(pause), count, every, tapKey) : released;
  });
}

function compare(sets, before, after) {
  const totals = {};
  Object.entries(sets).forEach(([name, cases]) => {
    const total = totals[name] = {cases:cases.length, 'first changed':0, 'on target sooner':0, 'on target later':0,
      'any end sooner':0, 'any end later':0, 'fewer seeks':0, 'more seeks':0,
      seeks:0, replaced:0, 'position changed':0, misses:0};
    const sum = {seeks:[0, 0], replaced:[0, 0], misses:[0, 0]};
    cases.forEach(c => {
      const a = runCase(before, c), b = runCase(after, c), ended = a.releaseToFinalDone !== null && b.releaseToFinalDone !== null;
      const later = ended ? b.releaseToFinalDone - a.releaseToFinalDone : 0, way = later > 0 ? 'later' : 'sooner';
      if (a.inputToFirstDone !== b.inputToFirstDone) total['first changed']++;
      if (later) total['any end ' + way]++;
      if (later && a.reached && b.reached) total['on target ' + way]++;
      if (a.seeks !== b.seeks) total[b.seeks > a.seeks ? 'more seeks' : 'fewer seeks']++;
      if (a.offBy !== b.offBy) total['position changed']++;
      [a, b].forEach((m, i) => { sum.seeks[i] += m.seeks; sum.replaced[i] += m.concurrent; sum.misses[i] += !m.reached; });
    });
    Object.keys(sum).forEach(key => { total[key] = sum[key].join(' → '); });
  });
  console.table(totals);
}

function main() {
  const arg = name => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : null; };
  const ref = arg('--ref') || 'HEAD', name = arg('--candidate'), rows = {};
  const before = source(ref), after = name ? candidate(name, Number(arg('--delay') || 80)) : source(), label = name ? 'candidate ' + name : 'working copy';
  Object.entries(SCENARIOS).forEach(([name, [options, play]]) => {
    const a = measure({code:before, ...options}, play), b = measure({code:after, ...options}, play);
    const pair = key => a[key] + ' → ' + b[key];
    rows[name] = {'first seek':pair('inputToFirstSeek'), 'first done':pair('inputToFirstDone'), 'last seek':pair('releaseToFinalSeek'),
      'last done':pair('releaseToFinalDone'), seeks:pair('seeks'), 'off by s':pair('offBy')};
  });
  console.log('Simulated ms, ' + ref + ' → ' + label + '. First from the first press, last from the last release.');
  console.table(rows);
  console.log('Sweeps. "Any end" compares when the last seek completed, wherever it landed. "On target" counts only cases where\n' +
    'both versions stopped at the destination, so a miss is never a faster preview. Replaced seeks were cut off by the next one. A miss is a decoder that stopped away from the destination.');
  compare(sweeps(), before, after);
  console.log('Holds with exact seeks, by what follows the release within 425 ms.');
  compare(followUps(), before, after);
  console.log('The same holds, with the input exactly 179 ms after release.');
  compare(lateInputs(), before, after);
}

module.exports = {createSim, measure, source, candidate, CANDIDATES, sweeps, followUps, lateInputs, runCase, LANDINGS, FF, RW};
if (require.main === module) main();
