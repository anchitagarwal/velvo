#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline end-to-end check of speech sync in headless Chrome. A synthetic
// film (computer voices, generated music and effects) is encoded to AAC with
// ffmpeg and served by a loopback origin through the real relay to a real
// video element at normal speed. AAC frames come only from that traffic, are
// decoded by the browser's WebCodecs and compared with captions of a known
// shift. Chrome is not the TV: this proves the path, not the C3.
//
// Each film plays to its end twice, with and without speech sync. Both have to
// ask the origin for the same ranges and the relay as often, move the same
// number of bytes, and speech sync may add no stall and no dropped frame.
// Chrome can reach the relay and this harness only, which is checked first. The MKV capture is installed before any
// traffic, as it needs a cluster start the file declares; what it collects is
// used only from the moment the page asks. A third MKV run installs it late,
// where nothing declares one, and has to come up empty.
// Needs macOS, ffmpeg and Chrome. The film and its sound are deleted.
// Usage: node tools/browser-fixture/run-speech-sync.cjs [--full]
// The default film lasts 2 minutes and checks frames, times and activity.
// --full plays 13 minutes and has to find the shift.
'use strict';
const assert = require('node:assert/strict');
const {execFileSync, spawn} = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {launch, sleep} = require('./cdp.cjs');
const media = require('../perf/speech-media.cjs');
const {captions} = require('../../tests/speech-fixture.cjs');
const {createCapture} = require('../../service/speech-capture');
const {openRelay} = require('../../service/vod-relay');

const FULL = process.argv.includes('--full');
const SECONDS = FULL ? 780 : 120, SEED = 11;
const PLAN = FULL ? {} : {windows:2, length:10, period:12, tries:2};
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + server.address().port)));

async function encode(kit, lines) {
  const files = {mp4:path.join(kit.folder, 'film.mp4'), mkv:path.join(kit.folder, 'film.mkv')};
  const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', '-', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24', '-shortest',
    '-map', '1:v', '-map', '0:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-b:v', '900k', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', files.mp4], {stdio:['pipe', 'inherit', 'inherit']});
  const done = new Promise((resolve, reject) => ffmpeg.on('close', code => code ? reject(new Error('ffmpeg failed')) : resolve()));
  for (let from = 0; from < SECONDS; from += 20) {
    const {left, right} = media.sound(lines, SEED, from, 20, {bed:'song', bedGain:0.12, effect:0.3}), out = new Float32Array(left.length * 2);
    for (let i = 0; i < left.length; i++) { out[2 * i] = left[i] * 0.8; out[2 * i + 1] = right[i] * 0.8; }
    if (!ffmpeg.stdin.write(Buffer.from(out.buffer))) await new Promise(resolve => ffmpeg.stdin.once('drain', resolve));
  }
  ffmpeg.stdin.end();
  await done;
  execFileSync('ffmpeg', ['-v', 'error', '-i', files.mp4, '-map', '0', '-c', 'copy', files.mkv]);
  return files;
}

// mode: 'off' only plays, 'on' compares, 'late' installs the capture under way.
async function run(kind, mode, file, lines, shift) {
  const size = fs.statSync(file).size, reads = [], name = kind + ' ' + mode;
  let sent = 0; // bytes the origin handed to its sockets
  const origin = http.createServer((req, res) => {
    if (req.url === '/movie') { res.writeHead(302, {Location:'/signed'}).end(); return; }
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range), end = b ? +b : size - 1;
    reads.push([+a, end]);
    res.writeHead(206, {'Content-Range':`bytes ${a}-${end}/${size}`, 'Content-Length':end - a + 1});
    const stream = fs.createReadStream(file, {start:+a, end});
    stream.on('data', part => { sent += part.length; });
    stream.pipe(res);
    res.on('close', () => stream.destroy());
  });
  const relay = await openRelay(await listen(origin) + '/movie', kind === 'mp4' ? 'video/mp4' : 'video/x-matroska', null, 'Velvo', {fastStart:true});
  let tap = null, output = null, id = 0, ready = null, over = null, current = null, last = 0;
  const units = {count:0, unasked:0}, held = new Map(), send = event => { if (output) output.write(JSON.stringify(event) + '\n'); };
  // The app has no transport: this one only passes on windows that begin
  // after the page asked. Earlier ones are released unread.
  function arm() {
    tap = relay.watch(source => createCapture({...source, window:PLAN.length || 40, period:PLAN.period || 75,
      onStart(config) { ready = {start:{...config, description:config.description.toString('base64')}}; send(ready); },
      onBatch(batch) {
        if (batch.window !== last) { last = batch.window; current = output ? batch.window : null; }
        if (current === null) { units.unasked += batch.units.length; batch.release(); return; }
        held.set(++id, batch.release);
        units.count += batch.units.length;
        send({id, batch:{window:batch.window, last:batch.last, units:batch.units.map(unit => ({time:unit.time, data:unit.data.toString('base64')}))}});
      },
      onDrop(window, reason) { if (window === current) send({drop:window, reason}); }, onEnd(reason) { over = {end:reason}; send(over); }}));
    assert.ok(tap, 'the capture was installed');
  }
  const harness = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const url = new URL(req.url, 'http://harness');
    if (url.pathname === '/watch') {
      output = res;
      if (!tap) arm(); else { if (ready) send(ready); if (over) send(over); }
      return;
    }
    if (url.pathname === '/stop' && tap) tap.stop();
    if (url.pathname === '/skip' && tap) tap.skip();
    const release = /^\/release\/(\d+)$/.exec(url.pathname);
    if (release && held.has(+release[1])) { held.get(+release[1])(); held.delete(+release[1]); }
    res.end();
  });
  const control = await listen(harness), ports = {relay:+new URL(relay.url).port, harness:+new URL(control).port};
  const c = await launch({width:640, height:360, loopback:[ports.relay, ports.harness]});
  try {
    if (kind === 'mkv' && mode === 'on') arm();
    await c.open('tools/browser-fixture/speech-sync.html');
    await c.waitFor('window.__ready');
    await c.evaluate(`__play(${JSON.stringify(relay.url)})`);
    await c.waitFor('__state().time > 2', 20000);
    const began = Date.now(), from = (await c.evaluate('__state()')).time;
    if (mode !== 'off') {
      const cues = captions(lines, SEED, {shift});
      // A short run has too few captions and windows for any answer.
      const list = FULL ? cues : Array.from({length:120}, (_, i) => ({start:i, end:i + 0.8}));
      await c.evaluate(`__compare(${JSON.stringify(control)}, ${JSON.stringify(kind)}, ${JSON.stringify(list)}, ${JSON.stringify(PLAN)})`);
    }
    let state, answered = null;
    do {
      await sleep(500);
      state = await c.evaluate('__state()');
      if (state.result && answered === null) answered = Math.round((Date.now() - began) / 1000);
    } while (!state.ended && !state.error && Date.now() - began < (SECONDS + 30) * 1000);
    const wall = (Date.now() - began) / 1000;
    assert.equal(state.error, null);
    assert.equal(state.ended, true, name + ' played to its end');
    assert.ok(Math.abs(state.time - from - wall) < 3, name + ' kept normal speed');
    assert.equal(c.externalCount(), 0, 'only this fixture was contacted');
    const player = c.loopbackTraffic(ports.relay);
    const traffic = {originReads:reads.length, originBytes:sent, playerRequests:player.requests, playerBytes:player.bytes, stalls:state.stalls, dropped:state.dropped};
    for (const [what, value] of Object.entries(traffic)) assert.ok(Number.isSafeInteger(value) && (value > 0 || what === 'stalls' || what === 'dropped'), name + ' measured ' + what);
    const out = {kind, mode, fileBytes:size, ...traffic, frames:state.frames};
    if (mode === 'off') assert.equal(c.loopbackTraffic(ports.harness).requests, 0, 'nothing was listening');
    else {
      const stats = tap.stats(), heard = await c.evaluate('window.__heard');
      assert.ok(state.result, name + ' gave no answer');
      assert.equal(stats.active, false);
      assert.equal(stats.held, 0);
      Object.assign(out, {result:state.result, known:shift, answeredAfter:answered, end:over && over.end, audioFrames:units.count, audioFramesUnasked:units.unasked,
        capture:{chunks:stats.chunks, bytes:stats.bytes, cpuMs:+stats.cpuMs.toFixed(1), maxMs:+stats.maxMs.toFixed(2), maxSteps:stats.maxSteps, limited:stats.limited,
          maxHeld:stats.maxHeld, dropped:stats.dropped, unsynced:stats.unsynced}});
      if (mode === 'on') Object.assign(out, compareActivity(heard, lines, state.result, shift));
      else {
        assert.equal(stats.units, 0, 'nothing declared where to begin');
        assert.equal(heard.length, 0);
        assert.equal(state.result.state, 'no-match');
      }
    }
    console.log(JSON.stringify(out));
    return {reads, traffic};
  } finally {
    await c.close();
    relay.close();
    if (output) output.end();
    harness.close(); harness.closeAllConnections();
    origin.close(); origin.closeAllConnections();
  }
}

// Another server on this machine, in the place of one that is none of ours.
async function onlyOwnPorts() {
  const hits = {own:0, other:0}, serve = name => http.createServer((req, res) => { hits[name]++; res.setHeader('Access-Control-Allow-Origin', '*'); res.end('ok'); });
  const servers = [serve('own'), serve('other')], [own, other] = [await listen(servers[0]), await listen(servers[1])];
  const c = await launch({width:640, height:360, loopback:[+new URL(own).port]});
  try {
    await c.open('tools/browser-fixture/speech-sync.html');
    await c.waitFor('window.__ready');
    const ask = url => c.evaluate(`fetch(${JSON.stringify(url)}).then(() => true, () => false)`);
    assert.equal(await ask(own + '/'), true);
    assert.equal(c.externalCount(), 0);
    for (const url of [other + '/', other.replace('127.0.0.1', 'localhost') + '/', own.replace('127.0.0.1', 'localhost') + '/']) assert.equal(await ask(url), false);
    assert.equal(c.externalCount(), 3, 'and each is counted');
    assert.deepEqual(hits, {own:1, other:0});
    assert.deepEqual(c.loopbackTraffic(+new URL(own).port), {requests:1, bytes:2});
  } finally {
    await c.close();
    servers.forEach(server => { server.close(); server.closeAllConnections(); });
  }
}

function compareActivity(heard, lines, result, shift) {
  let same = 0, all = 0;
  const edges = [];
  for (const window of heard) {
    assert.equal(window.failed, undefined);
    const active = window.active.split('').map(Number);
    active.forEach((value, i) => { const t = window.start + (i + 0.5) * window.step; all++; if (!!value === lines.some(line => t >= line.start && t < line.end)) same++; });
    for (let i = 20; i < active.length; i++) if (active[i] && !active.slice(i - 20, i).some(Boolean)) {
      const t = window.start + i * window.step;
      edges.push(lines.map(line => t - line.start).reduce((a, b) => Math.abs(b) < Math.abs(a) ? b : a));
    }
  }
  edges.sort((a, b) => a - b);
  assert.ok(same / all > 0.8, 'activity follows the synthetic speech');
  if (FULL) {
    assert.equal(result.state, 'match');
    assert.ok(Math.abs(result.tenths - shift * 10) <= 2, 'the known shift');
  } else assert.deepEqual(result, {state:'no-match', source:'speech', reason:'little-speech'});
  return {windows:heard.map(window => window.state), agreement:+(same / all).toFixed(3), starts:edges.length, startErrorMs:edges.length ? Math.round(edges[edges.length >> 1] * 1000) : null,
    decodeMsPerWindow:heard.map(window => window.cost)};
}

(async () => {
  process.chdir(path.join(__dirname, '../..'));
  await onlyOwnPorts();
  const kit = media.open();
  try {
    const lines = media.plan(kit.clips, SEED, SECONDS), files = await encode(kit, lines);
    const shifts = {mp4:7.3, mkv:-12.6}, runs = [['mp4', 'off'], ['mp4', 'on'], ['mkv', 'off'], ['mkv', 'on'], ['mkv', 'late']];
    const results = await Promise.all(runs.map(([kind, mode]) => run(kind, mode, files[kind], lines, shifts[kind])));
    for (const [off, on] of [[0, 1], [2, 3], [2, 4]]) {
      const kind = runs[on].join(' ');
      assert.deepEqual(results[on].reads, results[off].reads, kind + ' asked the origin for the same ranges as plain playback');
      const a = results[on].traffic, b = results[off].traffic;
      for (const what of ['originReads', 'originBytes', 'playerRequests', 'playerBytes']) assert.equal(a[what], b[what], kind + ': ' + what);
      for (const what of ['stalls', 'dropped']) assert.ok(a[what] <= b[what], `${kind}: ${what} ${a[what]}, ${b[what]} without`);
    }
    console.log('ok: the same ranges, requests and bytes with and without speech sync, and no added stall or dropped frame');
  } finally { kit.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
