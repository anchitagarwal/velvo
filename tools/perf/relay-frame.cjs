#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// What keeping video for a paused picture costs the service, offline.
// 1. Measured: a process of its own reads a synthetic film through the real
//    relay as fast as it goes, without and with the capture, and reports its
//    peak memory, longest event loop pause and speed. The same as MP4, as MP4
//    with its index at the end, read as a player does (the index first), and as
//    MKV. The same for one answer of an origin that sends no ETag.
// 2. Measured: one answer of the largest size, of an MP4 and of an MKV.
// 3. Simulated: how often the paused picture is still there when the player
//    has read so many seconds ahead. No player is involved.
// 4. Measured: how long the index of a film of 145 minutes takes, and comparing
//    it when it is read again. captureCpuMs counts neither.
// Prints numbers only. Mac figures say nothing about the TV.
// Usage: node tools/perf/relay-frame.cjs
'use strict';
const {fork} = require('node:child_process');
const http = require('node:http');
const {createFrameCapture} = require('../../service/frame-capture');
const {createLateIndex} = require('../../service/mp4-late-index');
const {boxWalk} = require('../../service/mp4-startup');
const {openRelay} = require('../../service/vod-relay');
const {movie, sliceHead, unit, FPS} = require('../../tests/relay-frame-fixture.cjs');
const {mkv} = require('../../tests/mkv-video-fixture.cjs');

const MIB = 1048576, noise = Buffer.alloc(8 * MIB, 0x5a);
// A film of so many megabits a second: a quarter of each group is its first picture.
function film(megabits, seconds, gop, {make = movie, tail = false, pad = 0} = {}) {
  const group = megabits * 125000 * gop / FPS;
  const size = item => Math.floor(item.key ? group / 4 : group * 3 / 4 / (gop - 1));
  return make({...(tail ? {tail} : {}), ...(pad ? {pad} : {}), gops:Math.ceil(seconds * FPS / gop), gop, sizes:[16, 1], sample(item) {
    return unit(Buffer.concat([sliceHead(item.key ? 5 : 1), noise.subarray(0, size(item))]));
  }});
}
const settle = () => new Promise(resolve => setTimeout(resolve, 30));

async function child(mode, address, bytes, ranges) {
  const relay = await openRelay(address, 'video/mp4', null, 'Velvo', {fastStart:true});
  let capture = null, last = performance.now(), pause = 0, peak = 0, buffers = 0;
  if (mode === 'on') capture = relay.watch(source => createFrameCapture(source));
  const timer = setInterval(() => { const now = performance.now(), use = process.memoryUsage(); pause = Math.max(pause, now - last - 5); last = now; peak = Math.max(peak, use.rss); buffers = Math.max(buffers, use.arrayBuffers); }, 5);
  const began = performance.now();
  for (const range of ranges.split(',')) await new Promise((resolve, reject) => http.get(relay.url, {headers:{Range:'bytes=' + range}}, res => { res.on('data', () => {}); res.on('end', resolve); }).on('error', reject));
  const took = performance.now() - began, stats = capture && capture.stats();
  clearInterval(timer);
  relay.close();
  process.send({mode, MiBps:Math.round(bytes / MIB / took * 1000), peakRssMiB:Math.round(peak / MIB), peakBuffersMiB:Math.round(buffers / MIB), longestPauseMs:+pause.toFixed(1),
    ...(stats ? {keptMiB:+(stats.memory / MIB).toFixed(1), captureCpuMs:+stats.cpuMs.toFixed(1), captureMaxMs:+stats.maxMs.toFixed(2), calls:stats.calls, limited:stats.limited, rests:stats.rests, active:stats.active} : {})}, () => process.exit(0));
}

async function main() {
  const kinds = [['MP4', {}], ['MP4, index at the end', {tail:true}], ['MKV', {make:mkv}], ['MP4, no tag', {pad:96000, plain:true}], ['MKV, no tag', {make:mkv, plain:true}]];
  for (const [megabits, seconds, kind, how] of [[4, 120], [40, 60]].flatMap(size => kinds.map(one => [...size, ...one]))) {
    const made = film(megabits, seconds, 48, how), ranges = how.tail ? `0-${made.media.start + 65535},${made.moov.start}-,${made.media.start}-${made.media.end - 1}` : '0-', server = http.createServer((req, res) => {
      if (req.url === '/movie') { res.writeHead(302, {Location:'/signed'}).end(); return; }
      const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range), end = b ? +b : made.file.length - 1;
      res.writeHead(206, {'Content-Range':`bytes ${a}-${end}/${made.file.length}`, 'Content-Length':end - a + 1, ...(how.plain ? {} : {ETag:'"film"'})});
      res.end(made.file.subarray(+a, end + 1));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = `http://127.0.0.1:${server.address().port}/movie`;
    for (const mode of ['off', 'on', 'off', 'on']) {
      const one = fork(__filename, ['--child', mode, address, String(made.file.length), ranges]);
      console.log(`measured ${kind} ${megabits} Mbit/s, ${Math.round(made.file.length / MIB)} MiB at full speed ` + JSON.stringify(await new Promise((resolve, reject) => { one.once('message', resolve); one.once('exit', code => { if (code) reject(new Error('the measuring process failed')); }); })));
    }
    server.close(); server.closeAllConnections();
  }

  const fed = async made => {
    const capture = createFrameCapture({container:'mp4', single:true, total:made.file.length, held:() => [], detach() {}, index:() => ({state:'whole', bytes:made.file.subarray(0, made.header), mediaData:null})});
    capture.observe(made.header, made.file.subarray(made.header, made.header + 16));
    await settle();
    return capture;
  };
  const large = film(6.2, 10, 240), one = await fed(large), times = [];
  for (let at = large.header + 16; at < large.file.length; at += 65536) one.observe(at, large.file.subarray(at, at + 65536));
  for (let i = 0; i < 20; i++) { const began = performance.now(), answer = one.take(9.98); times.push(performance.now() - began); if (answer.reason) throw new Error(answer.reason); if (!i) console.log('measured largest answer ' + JSON.stringify({pictures:answer.units.length, MiB:+(answer.data.length / MIB).toFixed(2)})); }
  console.log('measured ms to gather it ' + JSON.stringify({median:+times.sort((a, b) => a - b)[10].toFixed(2), most:+times[19].toFixed(2)}));

  // Of a Matroska file the whole group is looked at, also what is decoded later.
  const whole = film(6.2, 21, 240, {make:mkv}), other = createFrameCapture({container:'mkv', single:true, total:whole.file.length, header:whole.file.subarray(0, 65536)}), spans = [];
  for (let at = 0; at < whole.file.length; at += 65536) other.observe(at, whole.file.subarray(at, at + 65536));
  for (let i = 0; i < 20; i++) { const began = performance.now(), answer = other.take(9.98); spans.push(performance.now() - began); if (answer.reason) throw new Error(answer.reason); if (!i) console.log('measured largest answer, MKV ' + JSON.stringify({pictures:answer.units.length, MiB:+(answer.data.length / MIB).toFixed(2)})); }
  console.log('measured ms to gather it, MKV ' + JSON.stringify({median:+spans.sort((a, b) => a - b)[10].toFixed(2), most:+spans[19].toFixed(2)}));

  for (const [megabits, gop] of [[4, 48], [4, 240], [8, 48], [16, 48], [40, 48]]) {
    const seconds = Math.min(90, 1600 / megabits), made = film(megabits, seconds, gop), row = {};
    for (const lead of [3, 10, 20, 30, 45]) {
      const capture = await fed(made);
      let asked = 0, hits = 0, next = 0;
      for (let at = made.header + 16; at < made.file.length; at += 65536) {
        capture.observe(at, made.file.subarray(at, at + 65536));
        const reached = (at + 65536 - made.header) / (made.file.length - made.header) * made.seconds;
        for (; next < reached - lead - 0.2; next += 0.0613) { asked++; if (!capture.take(next).reason) hits++; }
      }
      row[lead + ' s ahead'] = asked ? Math.round(hits / asked * 1000) / 10 + '%' : null;
      capture.stop();
    }
    console.log(`simulated ${megabits} Mbit/s, groups of ${gop / FPS} s ` + JSON.stringify(row));
  }

  // Small pictures: only their number and that of the sound matter here. This
  // comes last: with so many objects around, clearing up memory takes this
  // process some 8 ms, and that ends the capture of an MKV.
  const long = film(0.03, 8700, 48, {tail:true}), {moov, media, file} = long;
  for (let i = 0; i < 3; i++) {
    const late = createLateIndex(boxWalk(file.length)), began = performance.now();
    let said = null, last = began, pause = 0, adding = 0;
    late.wait(found => { said = found; });
    late.add(0, file.subarray(0, media.start));
    for (let at = moov.start; at < moov.end; at += 65536) { const from = performance.now(); late.add(at, file.subarray(at, Math.min(at + 65536, moov.end))); adding = Math.max(adding, performance.now() - from); }
    last = performance.now();
    while (!said) { await new Promise(resolve => setImmediate(resolve)); const now = performance.now(); pause = Math.max(pause, now - last); last = now; }
    const ms = performance.now() - began;
    let again = 0, longest = 0;
    for (let at = moov.start; at < moov.end; at += 65536) { const from = performance.now(); late.add(at, file.subarray(at, Math.min(at + 65536, moov.end))); const took = performance.now() - from; again += took; longest = Math.max(longest, took); }
    console.log('measured an index at the end, 145 minutes ' + JSON.stringify({pictures:said.track.samples, indexMiB:+(late.memory() / MIB).toFixed(1), tablesMiB:+(said.track.memory / MIB).toFixed(1), ms:+ms.toFixed(1), longestSliceMs:+pause.toFixed(1), longestPieceMs:+adding.toFixed(2), readAgainMs:+again.toFixed(2), longestPieceAgainMs:+longest.toFixed(2)}));
  }
}

if (process.argv[2] === '--child') child(process.argv[3], process.argv[4], +process.argv[5], process.argv[6]).catch(error => { console.error(error); process.exit(1); });
else main().catch(error => { console.error(error); process.exitCode = 1; });
