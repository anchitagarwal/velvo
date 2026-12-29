'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// A busy TV for frame-capture.js, in tests/scene-load.test.cjs and
// tools/perf/scene-load.cjs: films shaped as the HEVC film that ended with
// 'load' on a TV (1920 x 800 x265 Main and Main 10, 23.976 pictures a second,
// open groups, the sound 5.333 ms late), with 11 AC-3 tracks besides as a
// heavy case (what the other tracks of that film are is not known), one shaped
// as the H.264 film that ended so on the C3 as it started, the
// moments a viewer paused at, when pieces of the file come, and what reading
// the clock costs. All of it synthetic, and so is the TV: an event loop with a
// clock of its own.
const assert = require('node:assert/strict');
const {hevc, unit, unpack, MAIN, MAIN10} = require('./hevc-fixture.cjs');
const {mkv} = require('./mkv-video-fixture.cjs');
const {createFrameCapture} = require('../service/frame-capture');

const DELAY = 5333333, PIECE = 65536, MIB = 1048576;
const FILM = i => Math.round(i * 1001 / 24);     // in ms, the tick of the file
const SOUNDS = {sounds:11, soundFrame:32, sound:1536, soundCodec:'A_AC3'};
const C3 = {open:2, gop:96, gops:7, perCluster:48, ticks:FILM, ...SOUNDS};
const films = new Map();
function film(name) {
  if (!films.has(name)) films.set(name, {
    main:() => hevc({record:MAIN, delay:DELAY, ...C3}),
    main10:() => hevc({record:MAIN10, delay:DELAY, ...C3}),
    // AVC knows no delay of the sound.
    avc:() => mkv({...C3, open:0})
  }[name]());
  return films.get(name);
}
// Shaped as the H.264 film that ended with 'load' on the C3 as it started
// (1920 x 1080, several tracks besides): 23.976 pictures a second in groups of
// 48, some 8 Mbit/s of them, three AC-3 tracks of 448 kbit/s and subtitles,
// all of it at a quarter of its size. In pieces of 8 KiB, a quarter of 32 KiB,
// a piece holds as many elements and pictures as one of the real film, and the
// clock is read as often for it.
const FELLOWSHIP = {gop:48, perCluster:48, ticks:FILM, sounds:3, soundFrame:32, sound:448, soundCodec:'A_AC3', sizes:[40000, 20000]};
const fellowships = new Map();
function fellowship(seconds = 40) {
  if (!fellowships.has(seconds)) fellowships.set(seconds, mkv({...FELLOWSHIP, gops:Math.ceil(seconds / 2)}));
  return fellowships.get(seconds);
}

// What a viewer paused at, and what the picture on screen was then.
const PROBES = [8.100, 14.141, 14.311, 8.115, 14.158, 14.328];
const SHOWN = {main:[194, 'boundary', 'boundary', 194, 339, 343], avc:[194, 339, 343, 194, 339, 343]};
SHOWN.main10 = SHOWN.main;

// The number of the picture an answer is of, after looking at what goes out.
function shown(film, answer) {
  if (answer.reason) return answer.reason;
  if (answer.body) {
    const out = unpack(answer.body), last = film.samples.find(item => item.pts / film.scale === answer.seconds);
    assert.deepEqual([out.magic, out.width, out.height, out.rest], ['VHV1', 1920, 800, 0]);
    assert.ok(out.units.at(-1).bytes.equals(unit(last.slice)), 'the slice of the picture itself');
    return last.number;
  }
  const first = film.samples.findIndex(item => Math.round(item.pts / film.scale * 1e6) === answer.units[0].stamp);
  let at = 0;
  answer.units.forEach((item, i) => assert.ok(answer.data.subarray(at, at += item.size).equals(film.samples[first + i].bytes)));
  return film.samples.find(item => item.pts / film.scale === answer.seconds).number;
}

// A TV: pieces of the file reach playback when planned, or later if the clock
// went on meanwhile. What the capture asks to do later runs when it is due,
// before any piece planned after that. cost(log) is what a read of the clock
// adds to it. Every piece is overwritten once it was seen.
// create: createFrameCapture, or that of another version.
// time: where its clock begins.
function tv(film, {cost = () => 0, hevc = film.samples[0].slice !== undefined, capacity, header = 65536, create = createFrameCapture, time = 0} = {}) {
  const log = {end:null, work:null, reads:0, time, jobs:[], ran:0, pieces:0, delivering:false, inPiece:0};
  let order = 0;
  const now = () => { log.reads++; if (log.delivering) log.inPiece++; log.time += cost(log); return log.time; };
  log.capture = create({container:'mkv', single:true, hevc, header:film.file.subarray(0, header), total:film.file.length, now, capacity,
    defer:(call, ms) => { assert.ok(ms >= 0 && Number.isInteger(ms)); const job = {call, due:log.time + ms, order:order++}; log.jobs.push(job); return job; },
    undefer:job => { const i = log.jobs.indexOf(job); assert.ok(i >= 0, 'canceled once'); log.jobs.splice(i, 1); },
    held:() => [], index:() => ({state:'none', bytes:null, mediaData:null}), detach() {}, onEnd(reason, work) { log.end = reason; log.work = work; }});
  // Runs what is due by then, in order.
  log.wait = (until = Infinity) => {
    for (;;) {
      const job = log.jobs.reduce((best, one) => !best || one.due < best.due || one.due === best.due && one.order < best.order ? one : best, null);
      if (!job || job.due > until) break;
      log.jobs.splice(log.jobs.indexOf(job), 1);
      log.time = Math.max(log.time, job.due);
      log.ran++;
      job.call();
    }
    if (until !== Infinity) log.time = Math.max(log.time, until);
    return log;
  };
  // One piece, without running what is due first: an event loop that is stuck.
  log.deliver = (at, from, to) => {
    log.time = Math.max(log.time, at);
    const piece = Buffer.from(film.file.subarray(from, to));
    log.delivering = true;
    log.pieces++;
    log.inPiece = 0;
    try { log.capture.observe(from, piece); } finally { log.delivering = false; }
    piece.fill(0);                         // a network buffer is used again
    return log;
  };
  log.play = pieces => { for (const [at, from, to] of pieces) log.wait(at).deliver(at, from, to); return log; };
  log.ask = seconds => shown(film, log.capture.take(seconds));
  log.probes = () => PROBES.map(log.ask);
  return log;
}

// ---- when the pieces come

// As fast as the film plays, in pieces of 64 KiB.
function steady(film, piece = PIECE, from = 0, start = 0) {
  const rate = film.file.length / film.seconds / 1000, out = [];
  for (let at = from; at < film.file.length; at += piece) out.push([start + (at - from) / rate, at, Math.min(film.file.length, at + piece)]);
  return out;
}
// As a player starts: the header, the 4 MiB the relay prepared in one piece,
// then 64 KiB every 2 ms until 10 s are there, then as fast as the film plays.
function startup(film) {
  const rate = film.file.length / film.seconds / 1000, buffered = Math.min(film.file.length, 65536 + 10000 * rate), out = [[0, 0, 65536], [5, 65536, 65536 + 4 * MIB]];
  let at = 65536 + 4 * MIB, time = 5;
  for (; at < buffered; at += PIECE) out.push([time += 2, at, Math.min(film.file.length, at + PIECE)]);
  return out.concat(steady(film, PIECE, at, time + 2));
}
// As a player starts that keeps `ahead` s of the film: the header, then
// pieces of 8 KiB at `rate` bytes a ms until it has that much, then as fast as
// the film plays. 1750 is some 6 times that rate, as on the C3, where 0.53 s
// held 3.3 s of the film.
function filling(film, {ahead = 20, rate = 1750, piece = 8192} = {}) {
  const out = [[0, 0, PIECE]], perMs = film.file.length / film.seconds / 1000, until = Math.min(film.file.length, PIECE + ahead * 1000 * perMs);
  let at = PIECE, time = 2;
  for (; at < until; at += piece) { out.push([time, at, Math.min(film.file.length, at + piece)]); time += piece / rate; }
  for (const start = time; at < film.file.length; at += piece) out.push([start + (at - until) / perMs, at, Math.min(film.file.length, at + piece)]);
  return out;
}
// All at once, the clock moved only by reads of it.
const burst = film => steady(film).map(([, from, to]) => [0, from, to]);
// Bytes that were followed before, read again by the player: a call with
// nothing to do but read the clock, twice if no picture waits.
const again = at => [at, 0, 100];
// Pieces of 512 B to 512 KiB, late or early, now and then a stall.
function uneven(film, r) {
  const rate = film.file.length / film.seconds / 1000, out = [];
  for (let at = 0, time = 0; at < film.file.length;) {
    const size = Math.round(512 * 1024 ** r()), to = Math.min(film.file.length, at + size);
    time = Math.max(time, at / rate * (0.2 + r()) + (r() < 0.02 ? 300 * r() : 0));
    out.push([time, at, to]);
    at = to;
  }
  return out;
}

// ---- what reading the clock costs

const step = (read, ms) => log => log.reads === read ? ms : 0;          // once
const delivering = ms => log => log.delivering ? ms : 0;                // each read in a piece
const busy = r => () => r() < 0.01 ? 4 + 30 * r() : 0.3 * r();         // a TV with other work
const stall = (piece, ms) => log => log.pieces === piece && log.inPiece === 2 ? ms : 0; // the second read in a piece
const both = (...costs) => log => costs.reduce((sum, cost) => sum + cost(log), 0);

module.exports = {DELAY, PIECE, MIB, FILM, SOUNDS, C3, PROBES, SHOWN, film, fellowship, shown, tv, steady, startup, filling, burst, uneven, again, step, delivering, busy, stall, both};
