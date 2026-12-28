#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// What keeping video for a paused picture costs the service, offline.
// 1. Measured: a process of its own reads a synthetic film through the real
//    relay as fast as it goes, without and with the capture, and reports its
//    peak memory, longest event loop pause and speed. The same as MP4 and MKV.
// 2. Measured: one answer of the largest size.
// 3. Simulated: how often the paused picture is still there when the player
//    has read so many seconds ahead. No player is involved.
// Prints numbers only. Mac figures say nothing about the TV.
// Usage: node tools/perf/relay-frame.cjs
'use strict';
const {fork} = require('node:child_process');
const http = require('node:http');
const {createFrameCapture} = require('../../service/frame-capture');
const {openRelay} = require('../../service/vod-relay');
const {movie, sliceHead, unit, FPS} = require('../../tests/relay-frame-fixture.cjs');
const {mkv} = require('../../tests/mkv-video-fixture.cjs');

const MIB = 1048576, noise = Buffer.alloc(8 * MIB, 0x5a);
// A film of so many megabits a second: a quarter of each group is its first picture.
function film(megabits, seconds, gop, make = movie) {
  const group = megabits * 125000 * gop / FPS;
  const size = item => Math.floor(item.key ? group / 4 : group * 3 / 4 / (gop - 1));
  return make({gops:Math.ceil(seconds * FPS / gop), gop, sizes:[16, 1], sample(item) {
    return unit(Buffer.concat([sliceHead(item.key ? 5 : 1), noise.subarray(0, size(item))]));
  }});
}
const settle = () => new Promise(resolve => setTimeout(resolve, 30));

async function child(mode, address, bytes) {
  const relay = await openRelay(address, 'video/mp4', null, 'Velvo', {fastStart:true});
  let capture = null, last = performance.now(), pause = 0, peak = 0, buffers = 0;
  if (mode === 'on') capture = relay.watch(source => createFrameCapture(source));
  const timer = setInterval(() => { const now = performance.now(), use = process.memoryUsage(); pause = Math.max(pause, now - last - 5); last = now; peak = Math.max(peak, use.rss); buffers = Math.max(buffers, use.arrayBuffers); }, 5);
  const began = performance.now();
  await new Promise((resolve, reject) => http.get(relay.url, {headers:{Range:'bytes=0-'}}, res => { res.on('data', () => {}); res.on('end', resolve); }).on('error', reject));
  const took = performance.now() - began, stats = capture && capture.stats();
  clearInterval(timer);
  relay.close();
  process.send({mode, MiBps:Math.round(bytes / MIB / took * 1000), peakRssMiB:Math.round(peak / MIB), peakBuffersMiB:Math.round(buffers / MIB), longestPauseMs:+pause.toFixed(1),
    ...(stats ? {keptMiB:+(stats.memory / MIB).toFixed(1), captureCpuMs:+stats.cpuMs.toFixed(1), captureMaxMs:+stats.maxMs.toFixed(2), calls:stats.calls, limited:stats.limited, rests:stats.rests, active:stats.active} : {})}, () => process.exit(0));
}

async function main() {
  for (const [megabits, seconds, kind] of [[4, 120, 'MP4'], [4, 120, 'MKV'], [40, 60, 'MP4'], [40, 60, 'MKV']]) {
    const made = film(megabits, seconds, 48, kind === 'MKV' ? mkv : movie), server = http.createServer((req, res) => {
      if (req.url === '/movie') { res.writeHead(302, {Location:'/signed'}).end(); return; }
      const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range), end = b ? +b : made.file.length - 1;
      res.writeHead(206, {'Content-Range':`bytes ${a}-${end}/${made.file.length}`, 'Content-Length':end - a + 1, ETag:'"film"'});
      res.end(made.file.subarray(+a, end + 1));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = `http://127.0.0.1:${server.address().port}/movie`;
    for (const mode of ['off', 'on', 'off', 'on']) {
      const one = fork(__filename, ['--child', mode, address, String(made.file.length)]);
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
  const long = film(6.2, 21, 240, mkv), other = createFrameCapture({container:'mkv', single:true, total:long.file.length, header:long.file.subarray(0, 65536)}), spans = [];
  for (let at = 0; at < long.file.length; at += 65536) other.observe(at, long.file.subarray(at, at + 65536));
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
}

if (process.argv[2] === '--child') child(process.argv[3], process.argv[4], +process.argv[5]).catch(error => { console.error(error); process.exit(1); });
else main().catch(error => { console.error(error); process.exitCode = 1; });
