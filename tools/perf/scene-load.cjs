#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// What a busy TV does to keeping the video of a Matroska film, offline. Films
// are shaped as the HEVC film that ended with 'load' on the C3
// (tests/scene-load-fixture.cjs): 1920 x 800 Main and Main 10, 23.976 pictures
// a second, open groups, the sound 5.333 ms late, and the same as H.264, which
// knows no such delay. All with 11 AC-3 tracks besides, a heavy case: what the
// other tracks of that film are is not known.
// 1. Simulated: a TV whose clock only this moves, with steps of the clock,
//    costs of each read, bursts and uneven pieces. One step also with the
//    AC-3 tracks at 128 kbit/s, where it falls in the middle of following. Whether it ended, where and
//    why, and how many of the six paused moments gave what is on screen.
// 2. Measured: the real relay on this Mac, read by a player that takes the
//    first 10 s of a film of 20 s at 100 Mbit/s and the rest as fast as it
//    plays, without and with the capture, in processes of their own. The
//    capture's clock may run slow: by so many times inside its own calls only,
//    as on a TV that slow. Origin requests and bytes, peak memory, the longest
//    pause of the event loop, the capture's work, the first call (cold) and
//    the answers. The same with MP4.
// 3. With --real: numbered x265 clips with 11 AC-3 tracks from ffmpeg, kept
//    under five of the conditions of 1 (the clock still, 11 ms once in the
//    header or the first piece, 0.32 ms a read all at once, and a busy TV as a
//    player starts), the pictures decoded by the real program of the Mac,
//    built into a folder of its own, and their numbers read. Of the six
//    moments, four are of a number and two right at a change of picture.
//    Needs a Mac with the command line tools and ffmpeg with libx265.
// --ref <revision>: also with service/ of that revision, from git. --no-relay
// leaves out 2, which takes some 8 minutes.
// Prints numbers and fixed words only. Mac figures say nothing about the TV.
// Usage: node tools/perf/scene-load.cjs [--ref <revision>] [--no-relay] [--real]
'use strict';
const {execFileSync, fork} = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {hevc, slice, unit, MAIN, MAIN10} = require('../../tests/hevc-fixture.cjs');
const {mkv} = require('../../tests/mkv-video-fixture.cjs');
const {movie, sliceHead, unit:avcUnit, FPS} = require('../../tests/relay-frame-fixture.cjs');
const {random} = require('../../tests/relay-frame-fixture.cjs');
const {DELAY, MIB, C3, PROBES, SHOWN, film, shown, tv, steady, startup, burst, uneven, step, delivering, busy, stall} = require('../../tests/scene-load-fixture.cjs');

const ROOT = path.join(__dirname, '..', '..'), args = process.argv.slice(2);
const ref = args.includes('--ref') ? args[args.indexOf('--ref') + 1] : null, real = args.includes('--real'), relay = !args.includes('--no-relay');

// service/ of another revision, in a folder of its own.
function serviceOf(revision, folder) {
  const into = fs.mkdtempSync(path.join(folder, 'ref-'));
  execFileSync('tar', ['-x', '-C', into], {input:execFileSync('git', ['-C', ROOT, 'archive', revision, 'service'], {maxBuffer:1 << 28})});
  return path.join(into, 'service');
}
const versions = folder => [['now', path.join(ROOT, 'service')], ...(ref ? [[ref, serviceOf(ref, folder)]] : [])];

// ---- 1. simulated

const SCENARIOS = [
  ['clock stands still', name => [{pieces:steady(film(name))}]],
  ['11 ms once: 2nd read, header', name => [{pieces:steady(film(name)), cost:step(2, 11)}]],
  ['11 ms once: 2nd read, first piece', name => [{pieces:steady(film(name)), cost:stall(1, 11)}]],
  // With sound of 128 kbit/s that read is in the middle of following.
  ['the same, sound of 128 kbit/s', name => { const small = thin(name); return [{film:small, pieces:steady(small), cost:stall(1, 11)}]; }],
  ['0.32 ms a read in pieces, all at once', name => [{pieces:burst(film(name)), cost:delivering(0.32)}]],
  ['4 MiB piece: 15 ms a read, over 8 ms half way', name => [{pieces:startup(film(name)), cost:log => log.pieces === 2 && log.delivering ? 15 : 0}]],
  ['4 MiB piece: 30 ms before its last read', (name, create) => {
    const last = tv(film(name), {create}).play(startup(film(name)).slice(0, 2)).inPiece; // of that version
    return [{pieces:startup(film(name)), cost:log => log.pieces === 2 && log.inPiece === last ? 30 : 0}];
  }],
  ['startup, busy TV (3 seeds)', name => [1, 2, 3].map(seed => { const r = random(seed * 7 + name.length); return {pieces:startup(film(name)), cost:busy(r)}; })],
  ['uneven pieces, busy TV (3 seeds)', name => [1, 2, 3].map(seed => { const r = random(seed * 7 + name.length); return {pieces:uneven(film(name), r), cost:busy(r)}; })],
  ['3 ms a read, never letting up', name => [{pieces:steady(film(name), 16384), cost:delivering(3)}]]
];

// A film of SCENARIOS with AC-3 of 128 kbit/s in place of 384.
const thins = new Map();
function thin(name) {
  if (!thins.has(name)) thins.set(name, name === 'avc' ? mkv({...C3, open:0, sound:512}) : hevc({record:name === 'main' ? MAIN : MAIN10, delay:DELAY, ...C3, sound:512}));
  return thins.get(name);
}

function simulated(folder) {
  console.log('1. Simulated TV: end (stage limit), right of 6 moments, waits for the budget, later calls, header tries, longest wait of a picture, the rolling second at the end');
  for (const [version, dir] of versions(folder)) {
    const create = require(path.join(dir, 'frame-capture.js')).createFrameCapture;
    for (const [what, runs] of SCENARIOS) {
      const line = ['main', 'main10', 'avc'].map(name => runs(name, create).map(({film:own, pieces, cost}) => {
        const run = tv(own || film(name), {cost, create}).play(pieces).wait(), work = run.capture.summary ? run.capture.summary() || run.work : null;
        const right = run.end ? 0 : run.probes().filter((answer, i) => answer === SHOWN[name][i]).length;
        const where = work && work.stage ? ` (${work.stage} ${work.limit || '-'})` : work && work.limit ? ` (${work.limit})` : '';
        return `${run.end || 'live'}${where} ${right}/6` + (work ? ` w${work.waited === undefined ? work.rests : work.waited} d${work.deferred} s${work.setups} ${work.maxLagMs}ms` + (work.windowMs === undefined ? '' : ` ${work.windowMs}ms/s`) : '');
      }).join('; '));
      console.log(`  ${version.padEnd(8)} ${what.padEnd(40)} Main ${line[0]} | Main 10 ${line[1]} | AVC ${line[2]}`);
    }
  }
}

// ---- 2. measured on this Mac

// Films with the bit rates of real ones: some 4.5 Mbit/s of video, and 4.2 of sound.
function made(kind) {
  if (kind === 'mp4') {
    const noise = Buffer.alloc(200000, 0x5a);
    return movie({gops:10, gop:48, sizes:[16, 1], sample:item => avcUnit(Buffer.concat([sliceHead(item.key ? 5 : 1), noise.subarray(0, item.key ? 90000 : 18000 + item.number % 7 * 2000)]))});
  }
  const options = {...C3, gops:5, sound:1536};
  if (kind === 'avc') return mkv({...options, open:0, sizes:[90000, 40000]});
  return hevc({record:kind === 'main' ? MAIN : MAIN10, delay:DELAY, ...options, sample(item, r) { item.slice = slice(item.type, item.order, item.key ? 90000 : 8000 + Math.floor(r() * 32000), r); return unit(item.slice); }});
}
const right = (kind, film, take) => kind === 'mp4' ? null : PROBES.map(take).filter((answer, i) => shown(film, answer) === SHOWN[kind === 'avc' ? 'avc' : 'main'][i]).length;

async function child({kind, mode, service, factor}) {
  const {openRelay} = require(path.join(ROOT, 'service', 'vod-relay.js'));
  const create = mode === 'on' ? require(path.join(service, 'frame-capture.js')).createFrameCapture : null, movieFile = made(kind), size = movieFile.file.length;
  const ranges = [], server = http.createServer((req, res) => {
    if (req.url === '/movie') { res.writeHead(302, {Location:'/signed'}).end(); return; }
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range), end = b ? +b : size - 1;
    ranges.push([+a, end]);
    res.writeHead(206, {'Content-Range':`bytes ${a}-${end}/${size}`, 'Content-Length':end - a + 1, ETag:'"film"'});
    res.end(movieFile.file.subarray(+a, end + 1));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  // The capture's own time, so many times as long. Only its clock knows.
  const clock = () => performance.now();
  let extra = 0, inside = 0, entered = 0, firstMs = null, ended = null;
  const slowed = call => (...given) => {
    if (!inside++) entered = clock();
    try { return call(...given); } finally {
      if (!--inside) { const took = clock() - entered; extra += took * (factor - 1); if (firstMs === null) firstMs = took * factor; }
    }
  };
  const now = () => inside ? entered + extra + (clock() - entered) * factor : clock() + extra;
  const defer = (call, ms) => { const handle = ms > 0 ? {timer:setTimeout(slowed(call), ms)} : {immediate:setImmediate(slowed(call))}; (handle.timer || handle.immediate).unref(); return handle; };
  const undefer = handle => { if (handle.timer) clearTimeout(handle.timer); else clearImmediate(handle.immediate); };
  const results = [];
  for (const round of ['cold', 'warm']) {
    ranges.length = 0;
    firstMs = null;
    ended = null;
    const relay = await openRelay(`http://127.0.0.1:${server.address().port}/movie`, 'video/mp4', null, 'Velvo', {fastStart:true});
    let capture = null, last = performance.now(), pause = 0, peak = 0;
    if (create) capture = relay.watch(source => {
      const made = slowed(create)({...source, hevc:kind === 'main' || kind === 'main10', now, defer, undefer, onEnd(reason) { ended = reason; }});
      for (const name of ['observe', 'prepare', 'take']) if (made[name]) made[name] = slowed(made[name].bind(made));
      return made;
    });
    const timer = setInterval(() => { const at = performance.now(); pause = Math.max(pause, at - last - 5); last = at; peak = Math.max(peak, process.memoryUsage().rss); }, 5);
    // 10 s of the film at 100 Mbit/s, the rest as fast as it plays.
    const began = performance.now(), rate = size / movieFile.seconds / 1000, fast = 12500, first = Math.min(size, size / movieFile.seconds * 10);
    const allowed = ms => Math.min(first, fast * ms) + Math.max(0, ms - first / fast) * rate;
    let got = 0;
    await new Promise((resolve, reject) => http.get(relay.url, {headers:{Range:'bytes=0-'}}, res => {
      res.on('data', part => {
        got += part.length;
        const wait = got > allowed(performance.now() - began) ? Math.min(200, (got - allowed(performance.now() - began)) / rate) : 0;
        if (wait > 1) { res.pause(); setTimeout(() => res.resume(), wait); }
      });
      res.on('end', resolve);
    }).on('error', reject));
    await new Promise(resolve => setTimeout(resolve, 30));
    const took = performance.now() - began, stats = capture && capture.stats(), work = capture && capture.summary ? capture.summary() : null;
    const answers = capture && !ended ? right(kind, movieFile, seconds => capture.take(seconds)) : null;
    // As it was before the relay is closed, which stops it.
    const end = ended;
    clearInterval(timer);
    relay.close();
    results.push({round, ranges:ranges.length, originMiB:+(ranges.reduce((sum, [a, b]) => sum + b - a + 1, 0) / MIB).toFixed(1), playerAll:got === size, seconds:+(took / 1000).toFixed(1), peakRssMiB:Math.round(peak / MIB), longestPauseMs:+pause.toFixed(1),
      ...(mode === 'on' && !stats ? {end:end || 'none', limit:'ended before anything was kept'} : {}),
      ...(stats ? {end:end || 'live', stage:work ? work.stage : undefined, limit:work ? work.limit : undefined, right:answers, calls:stats.calls, cpuMs:+stats.cpuMs.toFixed(1), maxMs:+stats.maxMs.toFixed(2), firstMs:+(firstMs || 0).toFixed(2),
        slow:stats.slow, limited:stats.limited, waited:stats.waited === undefined ? stats.rests : stats.waited, deferred:stats.deferred, setups:stats.setups, maxPending:stats.maxPending,
        maxLagMs:stats.maxLagMs === undefined ? undefined : Math.ceil(stats.maxLagMs), windowMs:stats.windowMs === undefined ? undefined : +stats.windowMs.toFixed(1), keptMiB:+(stats.maxMemory / MIB).toFixed(1)} : {})});
  }
  server.close();
  process.send(results, () => process.exit(0));
}

async function measured(folder) {
  console.log('2. Real relay on this Mac, a process for each run, cold then warm in it');
  for (const kind of ['main10', 'main', 'avc', 'mp4']) {
    const runs = [{mode:'off', factor:1, service:path.join(ROOT, 'service'), version:'-'}];
    for (const [version, service] of versions(folder)) for (const factor of [1, 15]) runs.push({mode:'on', factor, service, version});
    for (const run of runs) {
      const result = await new Promise((resolve, reject) => {
        const one = fork(__filename, ['--child', JSON.stringify({kind, mode:run.mode, service:run.service, factor:run.factor})], {stdio:['ignore', 'inherit', 'inherit', 'ipc']});
        one.once('message', resolve);
        one.once('exit', code => { if (code) reject(new Error('the run failed')); });
      });
      for (const one of result) console.log(`  ${kind.padEnd(6)} ${run.mode.padEnd(3)} ${run.version.padEnd(8)} slow x${String(run.factor).padEnd(2)} ${JSON.stringify(one)}`);
    }
  }
}

// ---- 3. real clips, decoded by the real program

const RATE = 24000 / 1001, SIZE = [1920, 800];
function clip(folder, name, pixels) {
  const file = path.join(folder, name + '.mkv'), box = SIZE[0] / 16;
  const drawn = [[0, 1], [1, 0]].flatMap(([row, value]) => Array.from({length:12}, (_, bit) => `drawbox=x=${bit * box}:y=${row * box}:w=${box}:h=${box}:color=white:t=fill:enable='eq(mod(floor(n/${2 ** bit}),2),${value})'`));
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=black:s=${SIZE.join('x')}:r=24000/1001:d=24`, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=5.1', '-shortest',
    '-map', '0:v', ...Array(11).fill(['-map', '1:a']).flat(),
    '-vf', [`drawbox=y=${box * 2}:w=iw:h=ih:color=gray:t=fill`, 'noise=alls=14:allf=t', ...drawn].join(','), '-c:v', 'libx265', '-preset', 'veryfast', '-b:v', '3000k', '-pix_fmt', pixels, '-x265-params', 'log-level=error:keyint=96:min-keyint=24',
    '-c:a', 'ac3', '-b:a', '384k', file], {stdio:['ignore', 'ignore', 'inherit']});
  return file;
}

async function decoded(folder) {
  const {readNumber} = require('../browser-fixture/clips.cjs');
  const {createVideo, build, programIn} = require('../../companion/scene-facts/video.js');
  const home = path.join(folder, 'home');
  fs.mkdirSync(home, {mode:0o700});
  const program = {file:programIn(home), sha:await build(home)}, video = createVideo(program);
  console.log('3. Real x265 clips with 11 AC-3 tracks, decoded by the real program: numbers read at ' + PROBES.join(', ') + ' s (two of them right at a change of picture)');
  for (const [name, pixels] of [['Main 10', 'yuv420p10le'], ['Main', 'yuv420p']]) {
    const file = clip(folder, name.replace(' ', ''), pixels), bytes = fs.readFileSync(file), at = (bytes.indexOf(Buffer.from('1f43b675', 'hex')));
    const real = {file:bytes, header:at, seconds:24, samples:[{slice:true}]};
    for (const [version, dir] of versions(folder)) {
      const create = require(path.join(dir, 'frame-capture.js')).createFrameCapture;
      for (const [what, cost, pieces] of [['clock stands still', () => 0, steady(real)], ['11 ms once: 2nd read, header', step(2, 11), steady(real)], ['11 ms once: 2nd read, first piece', stall(1, 11), steady(real)],
        ['0.32 ms a read in pieces, all at once', delivering(0.32), burst(real)], ['startup, busy TV', busy(random(5)), startup(real)]]) {
        const run = tv(real, {cost, create, hevc:true}).play(pieces).wait(), out = [];
        for (const seconds of PROBES) {
          const answer = run.capture.take(seconds);
          if (answer.reason) { out.push(answer.reason); continue; }
          const still = await video.decode({bytes:answer.body});
          out.push(readNumber(still.jpeg, still.width, still.height));
        }
        // What is on screen at each moment, by the times of the file: from 1.5 ms and the delay of the sound on either side of a change on, either could be.
        const expected = PROBES.map(seconds => { const n = Math.floor(seconds * RATE + 1e-9), from = Math.round(n * 1001 / 24) / 1000, to = Math.round((n + 1) * 1001 / 24) / 1000, margin = 0.0015 + DELAY / 1e9; return seconds - from <= margin || to - seconds <= margin ? 'boundary' : n; });
        const wrong = out.filter((one, i) => typeof one === 'number' && one !== expected[i]).length, work = run.capture.summary ? run.capture.summary() || run.work : null;
        const where = work && work.stage ? ` (${work.stage} ${work.limit || '-'})` : '';
        console.log(`  ${name.padEnd(8)} ${version.padEnd(8)} ${what.padEnd(40)} ${run.end || 'live'}${where}: ${out.join(' ')} (wrong ${wrong})`);
      }
    }
  }
}

if (args[0] === '--child') child(JSON.parse(args[1]));
else (async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'velvo-scene-load-'));
  try {
    simulated(folder);
    if (relay) await measured(folder);
    if (real) await decoded(folder);
  } finally { fs.rmSync(folder, {recursive:true, force:true}); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
