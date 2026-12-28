#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline end-to-end check of relay frames in headless Chrome. ffmpeg makes
// silent clips whose pictures carry their own number. A loopback origin with a
// redirect serves them through the real service (index.js, relay, capture) to
// a real video element at normal speed, and the real ES5 client asks for the
// paused picture through the real webOS library. Only the TV's message bus is
// replaced. Every JPEG is decoded again by ffmpeg and its number compared with
// the clip's timeline. Chrome is not the TV: this proves the path, not the C3.
//
// Chrome can reach only the relays and this harness. Clips and the browser
// profile live in temporary folders of their own and are deleted. Prints
// counts, bytes and milliseconds. Needs ffmpeg with libx264 and Chrome.
// Usage: node tools/browser-fixture/run-relay-frame.cjs [mkv]     (mkv: only the part about Matroska)
'use strict';
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {launch, sleep} = require('./cdp.cjs');

const ROOT = path.join(__dirname, '../..');
// Seen from outside: what the captures of the service say about themselves.
const captureModule = require('../../service/frame-capture'), createReal = captureModule.createFrameCapture;
const captures = [];
captureModule.createFrameCapture = options => { const capture = createReal(options); captures.push(capture); return capture; };
const {loadService} = require('../../tests/luna-fixture.cjs');
const {clip, readNumber, listen, relayPorts, poolOf} = require('./clips.cjs');

let opening = Promise.resolve();
const median = list => list.length ? list.slice().sort((a, b) => a - b)[list.length >> 1] : null;
const round = (n, digits = 1) => n === null ? null : +n.toFixed(digits);

// How far a JPEG is from the clip's own picture, on average, of 255.
function difference(file, number, jpeg, width, height) {
  const raw = (args, input) => execFileSync('ffmpeg', ['-v', 'error', ...args, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], {input, maxBuffer:1 << 24});
  const a = raw(['-i', file, '-vf', `select=eq(n\\,${number}),scale=${width}:${height}`]), b = raw(['-f', 'mjpeg', '-i', '-'], jpeg);
  return a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
}

// ---- one origin for all clips: /movie/name redirects to one address for each
// name, or for one ending in _signed to a new address every time
// sent counts what was read from the clip's file, which is more than the relay
// has received. What the relay's own socket took is counted by the capture, and
// what Chrome's network stack reports by the page (loopbackTraffic). None of
// them says what was decoded or shown.

async function serve(files) {
  const reads = {}, server = http.createServer((req, res) => {
    const [, kind, name] = /^\/(movie|signed)\/(\w+)/.exec(req.url), log = reads[name] = reads[name] || {ranges:[], sent:0, broken:false};
    if (kind === 'movie') { res.writeHead(302, {Location:'/signed/' + name + '?token=' + (/_signed$/.test(name) ? Math.random().toString(36).slice(2) : 'one')}).end(); return; }
    const file = files[name.replace(/_.*/, '')], size = fs.statSync(file).size;
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range), end = b ? +b : size - 1;
    log.ranges.push([+a, end]);
    res.writeHead(206, {'Content-Range':`bytes ${a}-${end}/${size}`, 'Content-Length':end - a + 1, ETag:'"' + name + '"'});
    // Breaks off once, at the same place: an eighth into the file.
    const cut = /_cut$/.test(name) && !log.broken && +a > 0 && +a < size >> 3;
    if (cut) log.broken = true;
    const stream = fs.createReadStream(file, {start:+a, end:cut ? size >> 3 : end});
    stream.on('data', part => { log.sent += part.length; });
    if (cut) stream.on('end', () => setTimeout(() => res.destroy(), 100));
    stream.pipe(res, {end:!cut});
    res.on('close', () => stream.destroy());
  });
  return {server, port:await listen(server), of:name => reads[name] || {ranges:[], sent:0}};
}

const pages = new Set(), services = [];
// One app: a page, its service and the bus between them.
async function start(relays = 1) {
  let output = null;
  const service = loadService(), calls = new Map(), tokens = {}, hooks = {};
  services.push(service);
  const bus = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.url === '/events') { output = res; res.flushHeaders(); return; }
    let body = '';
    req.on('data', part => { body += part; }).on('end', () => {
      const {token, method, payload} = JSON.parse(body);
      res.end();
      if (req.url === '/cancel') { if (calls.has(token)) calls.get(token).cancel(); calls.delete(token); return; }
      if (hooks.before) hooks.before(payload, {relay:tokens.relay, end:name => calls.get(tokens[name]).cancel()});
      tokens[method] = token;
      if (method === 'frames') tokens.relay = payload.relay;
      calls.set(token, service.call(method, payload, reply => output.write(JSON.stringify({token, reply}) + '\n')));
    });
  });
  const port = await listen(bus), own = await relayPorts(relays), page = await launch({width:1280, height:720, loopback:[port, ...own]});
  pages.add(page);
  await page.open(path.join(ROOT, 'tools/browser-fixture/relay-frame.html'));
  await page.waitFor('window.__ready');
  await page.evaluate(`__connect('http://127.0.0.1:${port}')`);
  return {service, page, own,
    // before(payload, {relay, end(name)}) is called before each message. end()
    // ends the page's last 'open' or 'frames' without a word to the page.
    hooks,
    // Opens a clip; the relay gets the next of this page's ports.
    async open(url, options = {}) {
      // One relay opens at a time, or two pages could swap ports.
      const turn = opening;
      let done;
      opening = new Promise(resolve => { done = resolve; });
      await turn;
      const before = captures.length;
      poolOf.push(own.shift());
      let state;
      try { state = await page.evaluate(`__open(${JSON.stringify(url)}, ${JSON.stringify({keep:true, arm:true, ...options})})`); } finally { done(); }
      const mine = captures.length > before ? captures[captures.length - 1] : null;
      assert.ok(state && !state.refused, 'the clip plays');
      return {state, capture:() => mine};
    },
    async close() {
      const outside = page.externalCount();
      pages.delete(page);
      await page.close();
      calls.forEach(call => call.cancel());
      if (output) output.end();
      bus.close(); bus.closeAllConnections();
      assert.equal(outside, 0, 'nothing but this fixture was contacted');
    }};
}

// timeline(t): the number the clip shows at t, and when that picture began.
const constant = fps => t => { const n = Math.floor(t * fps + 1e-6); return {number:n, start:n / fps}; };
const results = {hits:[], answers:[]};
// The times of a Matroska file are whole milliseconds.
const MKV_TIME = 0.00051, MKV_EDGE = 0.0021;
function check(name, file, answer, timeline, compare = false, slack = 0.0001) {
  assert.ok(!answer.hung && !answer.unarmed, name + ' was answered');
  results.answers.push({name, hit:answer.hit, ms:answer.ms});
  if (!answer.hit) return null;
  const jpeg = Buffer.from(answer.jpeg, 'base64'), number = readNumber(jpeg, answer.width, answer.height), wanted = timeline(answer.time);
  assert.equal(number, wanted.number, `${name}: the picture at ${answer.time.toFixed(4)} s`);
  assert.ok(Math.abs(answer.pts - wanted.start) < slack, name + ': its time');
  assert.ok(answer.width === 320 && answer.height === 180 && jpeg.length <= 71680 && 'data:image/jpeg;base64,'.length + answer.jpeg.length <= 98304, name + ': small');
  assert.equal(answer.disposed, true);
  const hit = {name, number, ms:answer.ms, bytes:jpeg.length};
  if (compare) { hit.difference = difference(file, number, jpeg, answer.width, answer.height); assert.ok(hit.difference < 6, `${name}: looks like the clip's picture (${hit.difference})`); }
  results.hits.push(hit);
  return hit;
}
// A Matroska group counts once the first picture of the next one has arrived.
// Paused before that, a busy computer may need a while. Nothing is asked of the
// page or the origin for it.
async function arrived(capture, time) {
  for (const until = Date.now() + 15000; capture.take(time).reason === 'missing' && Date.now() < until;) await sleep(50);
}
// Why there was none, in numbers and reasons only.
function explain(capture, time) {
  const {active, ready, bytes, kept, evicted, limited, rests, cpuMs, maxMs} = capture.stats();
  return JSON.stringify({reason:capture.take(time).reason || 'the service has it', active, ready, bytes, kept, evicted, limited, rests, cpuMs:round(cpuMs), maxMs:round(maxMs, 2), ended:services.flatMap(one => one.log).filter(entry => entry.reason).map(entry => entry.reason).slice(-3)});
}
// Nothing is the right answer only this close to a change of picture.
function due(name, file, answer, fps, compare, mkv = false, capture = null) {
  const hit = check(name, file, answer, constant(fps), compare, mkv ? MKV_TIME : undefined), pictures = answer.time * fps;
  if (!hit) assert.ok(Math.abs(pictures - Math.round(pictures)) / fps < (mkv ? MKV_EDGE : 0.0006), `${name}: a picture at ${answer.time} s${capture ? ' ' + explain(capture, answer.time) : ''}`);
  return hit;
}
const totals = log => ({requests:log.ranges.length, bytes:log.sent});
const print = (what, value) => console.log(what + ' ' + JSON.stringify(value));

const onlyMkv = process.argv[2] === 'mkv';
(async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'velvo-relay-frame-'));
  let origin;
  const interrupted = () => Promise.all([...pages].map(page => page.close())).finally(() => { clean(); process.exit(1); });
  process.once('SIGINT', interrupted).once('SIGTERM', interrupted);
  const clean = () => { if (origin) { origin.server.close(); origin.server.closeAllConnections(); } fs.rmSync(folder, {recursive:true, force:true}); };
  try {
    const files = {
      steady:clip(folder, 'steady'),
      film:clip(folder, 'film', {rate:'24000/1001', size:'1920x1080', gop:250, bitrate:'3M', seconds:26, noise:6}),
      // Pictures 2, 3 and 4 of every seven are left out, the others keep their times.
      vfr:clip(folder, 'vfr', {seconds:14, drop:"select='not(between(mod(n,7),2,4))'"}),
      heavy:clip(folder, 'heavy', {gop:24, bitrate:'48M', noise:60, seconds:24}),
      late:clip(folder, 'late', {seconds:10, output:['-movflags', '0']})
    };
    const remux = (name, from, ...options) => { files[name] = path.join(folder, name + '.mkv'); execFileSync('ffmpeg', ['-v', 'error', '-i', files[from], '-map', '0', '-c', 'copy', ...options, files[name]]); };
    // Without sound or with plain samples ffmpeg starts the video at zero. Next
    // to AAC it starts it 21 ms later, or the sound 21 ms before zero.
    remux('steadymkv', 'steady', '-an');
    remux('filmmkv', 'film', '-c:a', 'pcm_s16le');
    remux('shortmkv', 'late', '-an');
    remux('unevenmkv', 'vfr', '-an');
    remux('heavymkv', 'heavy', '-an');
    remux('aacmkv', 'late');
    remux('beforemkv', 'late', '-avoid_negative_ts', 'disabled');
    print('clips', Object.fromEntries(Object.entries(files).map(([name, file]) => [name, fs.statSync(file).size])));
    origin = await serve(files);
    const url = name => `http://127.0.0.1:${origin.port}/movie/${name}`;
    const kept = t => { let n = Math.floor(t * 24 + 1e-6); while (n % 7 >= 2 && n % 7 <= 4) n--; return {number:n, start:n / 24}; };

    // ---- 1. The same viewing with and without: eight pauses, to the end.
    const pauses = [0.4, 3.1, 7.77, 12.2, 17.05, 22.6, 28.9, 35.3];
    async function viewing(mode, clip = 'steady') {
      const mkv = clip === 'steadymkv', app = await start(), name = clip + '_' + mode, on = mode === 'on', port = app.own[0], lead = [], read = [], sweep = {}, upstream = [];
      try {
        const {capture} = await app.open(url(name), {keep:on, arm:on, container:mkv ? 'mkv' : 'mp4'});
        const apart = [];                 // pictures between ours and the last one Chrome says it presented
        for (const at of pauses) {
          const pause = await app.page.evaluate(`__pauseAt(${at})`);
          if (on) {
            if (mkv) await arrived(capture(), pause.time);
            const before = origin.of(name).ranges.length, state = await app.page.evaluate('__state()');
            const hit = due(clip, files[clip], await app.page.evaluate('__capture()'), 24, at === 12.2 || at === 35.3, mkv, capture());
            upstream.push(origin.of(name).ranges.length - before);
            if (hit && pause.shown !== null) apart.push(Math.round(pause.shown * 24) - hit.number);
            lead.push(round(state.ahead));
            read.push([origin.of(name).sent, capture().stats().bytes, app.page.loopbackTraffic(port).bytes].map(bytes => round(bytes / 1048576, 2)));
            // Every millisecond of the last two seconds, asked of the service only.
            for (let t = Math.max(0, pause.time - 2); t <= pause.time; t += 0.001) { const reason = capture().take(t).reason || 'hit'; sweep[reason] = (sweep[reason] || 0) + 1; }
          } else await sleep(600);
          await app.page.evaluate('__play()');
        }
        await app.page.waitFor('__state().ended', 60000);
        const state = await app.page.evaluate('__state()'), player = app.page.loopbackTraffic(port), log = origin.of(name);
        assert.equal(state.error, null);
        assert.equal(state.extra, 0);
        const out = {origin:totals(log), player:{requests:player.requests, bytes:player.bytes}, stalls:state.stalls, dropped:state.dropped, frames:state.frames};
        if (on) {
          const stats = capture().stats();
          Object.assign(out, {bufferedAheadSeconds:lead, originReadSocketTookChromeReportedMiB:read, presentedByChromeMinusOurs:apart, everyMillisecond:sweep, newRequestsDuringCapture:upstream,
            socketTook:stats.bytes, videoKept:stats.keptBytes, evicted:stats.evicted, calls:stats.calls, cpuMs:round(stats.cpuMs), maxMs:round(stats.maxMs, 2), limited:stats.limited,
            maxMemory:stats.maxMemory, largestMessage:Math.max(...app.service.log.map(entry => entry.bytes))});
          // Late pause: all has been delivered, no traffic is left to wait for.
          await app.page.evaluate('__seek(39.2)');
          const quiet = totals(origin.of(name));
          await app.page.evaluate('__stop()');
          await app.page.waitFor('__arm()');
          check('late arm, no traffic', files[clip], await app.page.evaluate('__capture()'), constant(24));
          assert.equal(results.answers.pop().hit, false, 'nothing was kept for an arm that came too late');
          assert.deepEqual(totals(origin.of(name)), quiet, 'and nothing was fetched for it');
          assert.equal(captures.length && captures.filter(item => item.stats().active).length, 1);
        } else assert.ok(!app.service.loaded.includes('./frame-session') && !app.service.log.some(entry => /^frame/.test(entry.method)), 'without the wish nothing is loaded');
        await app.page.evaluate('__close()');
        return {out, ranges:log.ranges};
      } finally { await app.close(); }
    }
    for (const clip of onlyMkv ? ['steadymkv'] : ['steady', 'steadymkv']) {
      const both = await Promise.allSettled([viewing('on', clip), viewing('off', clip)]);
      for (const one of both) if (one.status === 'rejected') throw one.reason;
      const [on, off] = both.map(one => one.value);
      print(clip + ' with', on.out);
      print(clip + ' without', off.out);
      assert.deepEqual(on.ranges, off.ranges, 'the origin was asked for the same ranges');
      for (const [what, side] of [['origin', 'requests'], ['origin', 'bytes'], ['player', 'requests'], ['player', 'bytes']]) assert.equal(on.out[what][side], off.out[what][side], `${what} ${side}`);
      assert.ok(on.out.stalls <= off.out.stalls && on.out.dropped <= off.out.dropped, 'no added stall or dropped frame');
      assert.ok(on.out.newRequestsDuringCapture.every(count => count === 0));
    }

    // ---- 2. Matroska: sound beside it, uneven durations, long groups, high
    // bit rates, seeks, and the timelines that are refused.
    const matroska = await start(8);
    try {
      const {page} = matroska, open = (name, options = {}) => matroska.open(url(name), {container:'mkv', ...options}), mine = {}, short = constant(24);
      const ask = async (name, clip, timeline) => { const hit = check(name, files[clip], await page.evaluate('__capture()'), timeline, false, MKV_TIME); mine[name] = (mine[name] || []).concat(!!hit); return hit; };
      const film = await open('filmmkv');
      // The groups end at 10.4 and 20.9 s, and Chrome has to read that far
      // ahead. So the pauses are in the later half of each.
      for (const at of [5.5, 9.9, 17.5, 19.9]) {
        const pause = await page.evaluate(`__pauseAt(${at})`);
        await arrived(film.capture(), pause.time);
        due('mkv, 1080p, 10 s groups, PCM sound', files.filmmkv, await page.evaluate('__capture()'), 24000 / 1001, at === 9.9, true, film.capture());
        await page.evaluate('__play()');
      }
      await page.evaluate('__close()');
      const whole = await open('shortmkv');
      await page.evaluate('__pauseAt(2)');
      for (const until = Date.now() + 15000; whole.capture().stats().bytes < fs.statSync(files.shortmkv).size && Date.now() < until;) await sleep(50);
      assert.ok(whole.capture().stats().bytes >= fs.statSync(files.shortmkv).size, 'all of it was delivered ' + explain(whole.capture(), 2));
      const quiet = totals(origin.of('shortmkv'));
      for (const at of [2.6, 3.35, 5.02, 7.4]) {
        await page.evaluate('__play()');
        await page.evaluate(`__pauseAt(${at})`);
        due('mkv, all delivered', files.shortmkv, await page.evaluate('__capture()'), 24, false, true, whole.capture());
      }
      assert.deepEqual(totals(origin.of('shortmkv')), quiet, 'without a byte from the origin');
      // No way in but from the beginning.
      await page.evaluate('__stop(), __arm(), __seek(1)');
      await page.evaluate('__play()'); await page.evaluate('__pauseAt(1.5)');
      assert.equal(await ask('mkv, after a seek, armed again', 'shortmkv', short), null);
      await page.evaluate('__close()');
      await open('steadymkv_seek', {resumeAt:20});
      await page.evaluate('__pauseAt(20.5)');
      assert.equal(await ask('mkv, started at 20 s', 'steadymkv', constant(24)), null);
      await page.evaluate('__close()');
      const heavy = await open('heavymkv');
      for (const at of [0.52, 3.2, 6.1, 9.4]) {
        await page.evaluate(`__pauseAt(${at})`);
        await ask('mkv, 48 Mbit/s', 'heavymkv', constant(24));
        await page.evaluate('__play()');
      }
      const stats = heavy.capture().stats();
      print('mkv, 48 Mbit/s', {hits:mine['mkv, 48 Mbit/s'], evicted:stats.evicted, maxMemory:stats.maxMemory, limited:stats.limited, cpuMs:round(stats.cpuMs), maxMs:round(stats.maxMs, 2), active:stats.active});
      assert.ok(stats.maxMemory <= 24 * 1048576);
      await page.evaluate('__close()');
      for (const [name, what, reason] of [['aacmkv', 'mkv, video starts at 21 ms', 'start'], ['beforemkv', 'mkv, sound starts before zero', 'start'], ['unevenmkv', 'mkv, uneven durations', 'blocks']]) {
        await open(name);
        await page.evaluate('__pauseAt(3.02)');
        assert.equal(await ask(what, name, kept), null);
        assert.equal(matroska.service.log.filter(entry => entry.reason).at(-1).reason, reason, name);
        assert.equal((await page.evaluate('__state()')).error, null, 'it plays');
        await page.evaluate('__close()');
      }
      assert.equal((await page.evaluate('__state()')).extra, 0);
      print('mkv, largest message', Math.max(...matroska.service.log.map(entry => entry.bytes)));
    } finally { await matroska.close(); }

    // ---- 3. One page for the rest.
    if (!onlyMkv) {
    const app = await start(16), page = app.page;
    try {
      // Pictures after everything was delivered: hits without any traffic.
      await app.open(url('vfr'));
      await page.evaluate('__pauseAt(2)');
      await sleep(1500);
      let quiet = totals(origin.of('vfr'));
      assert.ok(quiet.bytes >= fs.statSync(files.vfr).size, 'all of it was delivered');
      for (const at of [2.6, 3.35, 5.02, 8.9, 13.22]) {
        await page.evaluate('__play()');
        await page.evaluate(`__pauseAt(${at})`);
        assert.ok(check('variable durations, all delivered', files.vfr, await page.evaluate('__capture()'), kept));
      }
      assert.deepEqual(totals(origin.of('vfr')), quiet, 'without a byte from the origin');
      // Competing questions, and an old arm that stops after a fresh one.
      assert.deepEqual(await page.evaluate('__race()'), [['first', false], ['last', true]]);
      const active = () => captures.filter(item => item.stats().active).length;
      assert.equal(active(), 1);
      await page.evaluate('__rearm()');
      await sleep(300);
      assert.equal(active(), 1, 'the old stop left the fresh arm alone');
      assert.equal((await page.evaluate('__capture()')).hit, false, 'the fresh one starts with nothing');
      await page.evaluate('__close()');
      await sleep(200);
      assert.equal(active(), 0, 'closing the relay lets go of everything');
      assert.equal((await page.evaluate('__capture()')).unarmed, true);

      // Warm: the index is still in the service's memory. Then an arm without
      // the wish at opening, whose first bytes are gone.
      let opened = await app.open(url('vfr'));
      assert.equal(opened.state.hit, true, 'a warm start');
      await page.evaluate('__pauseAt(0.52)');
      assert.ok(check('warm start', files.vfr, await page.evaluate('__capture()'), kept));
      await page.evaluate('__close()');
      opened = await app.open(url('vfr'), {keep:false});
      await page.evaluate('__pauseAt(1.02)');
      const first = await page.evaluate('__capture()');
      check('arm when the address is known', files.vfr, first, kept);
      await page.evaluate('__play()'); await page.evaluate('__pauseAt(6.1)');
      const second = await page.evaluate('__capture()');
      check('the same, later', files.vfr, second, kept);
      print('armed only when the address is known', {firstGroup:first.hit, later:second.hit});
      await page.evaluate('__close()');

      // Long groups, 1080p, and a seek: stop, seek, arm again.
      opened = await app.open(url('film'));
      const fps = 24000 / 1001;
      for (const at of [1.2, 5.5, 9.9, 11.3]) {
        await page.evaluate(`__pauseAt(${at})`);
        due('1080p, 10 s groups', files.film, await page.evaluate('__capture()'), fps, at === 9.9);
        await page.evaluate('__play()');
      }
      await page.evaluate('__close()');
      opened = await app.open(url('film_seek'), {resumeAt:16});
      await page.evaluate('__pauseAt(16.5)');
      due('started at 16 s', files.film, await page.evaluate('__capture()'), fps);
      await page.evaluate('__stop()');
      await page.evaluate('__seek(3)');
      await page.evaluate('__arm()');
      await page.evaluate('__play()'); await page.evaluate('__pauseAt(3.4)');
      const back = await page.evaluate('__capture()');
      check('after seeking back, armed again', files.film, back, constant(fps));
      print('after a seek', {hit:back.hit});
      await page.evaluate('__close()');
      // Ahead of everything read so far, so that playback fetches it.
      await app.open(url('steady_seek'));
      await page.evaluate('__pauseAt(1.02)');
      await page.evaluate('__stop(), __arm(), __seek(31.3)');
      await page.evaluate('__play()'); await page.evaluate('__pauseAt(31.9)');
      assert.ok(check('after seeking ahead, armed again', files.steady, await page.evaluate('__capture()'), constant(24)));
      await page.evaluate('__close()');

      // More than fits: 48 Mbit/s against 24 MiB. Old video goes first.
      opened = await app.open(url('heavy'));
      const heavy = [];
      for (const at of [0.52, 3.2, 6.1, 9.4, 14.3, 19.52, 23.2]) {
        await page.evaluate(`__pauseAt(${at})`);
        const state = await page.evaluate('__state()');
        heavy.push({at, ahead:round(state.ahead), hit:!!check('48 Mbit/s', files.heavy, await page.evaluate('__capture()'), constant(24))});
        await page.evaluate('__play()');
      }
      let stats = opened.capture().stats();
      print('48 Mbit/s', {pauses:heavy, evicted:stats.evicted, maxMemory:stats.maxMemory, limited:stats.limited, cpuMs:round(stats.cpuMs), rests:stats.rests, active:stats.active});
      assert.ok(stats.evicted > 0 && stats.maxMemory <= 40 * 1048576);
      await page.evaluate('__close()');

      // The origin breaks off: the arm is over, and a fresh one starts with
      // what playback receives from then on.
      opened = await app.open(url('steady_cut'));
      await page.evaluate('__pauseAt(0.52)');
      await sleep(1500);
      const broken = await page.evaluate('__capture()');
      check('origin broke off', files.steady, broken, constant(24));
      stats = opened.capture().stats();
      assert.ok(origin.of('steady_cut').broken && stats.resets === 1 && !stats.active);
      assert.equal(app.service.log.filter(entry => entry.reason === 'reset').length, 1, 'the app was told');
      assert.equal(broken.hit, false, 'the group before the break is gone');
      const waited = app.service.log.length;
      assert.equal((await page.evaluate('__capture()')).hit, false);
      assert.equal(app.service.log.length, waited, 'the ended session asks no more');
      await page.evaluate('__stop(), __arm(), __play()'); await page.evaluate('__pauseAt(24.02)');
      assert.ok(check('after the break, armed again', files.steady, await page.evaluate('__capture()'), constant(24)));

      // Silence of every kind ends in one null.
      const silent = {};
      await page.evaluate('__stall(true)');
      let answer = await page.evaluate('__capture()');
      check('stalled decoder', files.steady, answer, constant(24));
      assert.equal(answer.hit, false); silent.decoder = round(answer.ms, 0);
      assert.equal(await page.evaluate('window.__stalledClosed'), true);
      await page.evaluate('__stall(false)');
      await page.evaluate(`window.__fault.frame = 'lost'`);
      answer = await page.evaluate('__capture()'); assert.equal(answer.hit, false); silent.reply = round(answer.ms, 0);
      await page.evaluate(`window.__fault.frame = 'late'`);
      answer = await page.evaluate('__capture()'); assert.equal(answer.hit, true); silent.late = round(answer.ms, 0);
      await page.evaluate('window.__fault = {frames: "lost"}');
      await page.evaluate('__stop(), __arm()');
      answer = await page.evaluate('__capture()'); assert.equal(answer.hit, false); silent.arm = round(answer.ms, 0);
      await page.evaluate('window.__fault = {}');
      print('milliseconds to an answer when silent or late', silent);
      await page.evaluate('__close()');

      // The JPEG is made and then the arm or the relay ends. The page hears of
      // it 400 ms later. It asks the service before it gives the picture away.
      const late = {};
      for (const [what, act] of [['arm ended', on => on.end('frames')], ['newer arm', on => app.service.call('frames', {relay:on.relay, subscribe:true})], ['relay closed', on => on.end('open')]]) {
        await app.open(url('vfr'));
        await page.evaluate('__pauseAt(2.6)');
        await page.evaluate("window.__fault = {open: 'late', frames: 'late'}");
        let confirms = 0;
        app.hooks.before = (payload, on) => { if (payload.confirm) { confirms++; act(on); } };
        answer = await page.evaluate('__capture()');
        app.hooks.before = null;
        check(what + ' when the JPEG was made', files.vfr, answer, kept);
        assert.deepEqual([answer.hit, confirms], [false, 1], what);
        assert.ok(answer.ms < 400, what + ': known from the service, before the notice');
        late[what] = round(answer.ms, 0);
        await page.evaluate('window.__fault = {}');
        await page.evaluate('__close()');
        await sleep(100);
        assert.equal(active(), 0);
      }
      print('milliseconds to null when it ended unnoticed', late);

      // An origin that signs every redirect: the first address is one
      // resource, a later one may be another. Playback takes it.
      await app.open(url('steady_signed'));
      await page.evaluate('__pauseAt(1.02)');
      assert.ok(check('signed anew each time, first address', files.steady, await page.evaluate('__capture()'), constant(24)));
      await sleep(12500);                  // the relay forgets the first address
      await page.evaluate('__seek(31.3)');
      await page.evaluate('__play()'); await page.evaluate('__pauseAt(31.9)');
      assert.equal(check('signed anew each time, next address', files.steady, await page.evaluate('__capture()'), constant(24)), null);
      await page.evaluate('__stop(), __arm()');
      assert.equal(check('the same, armed again', files.steady, await page.evaluate('__capture()'), constant(24)), null);
      assert.deepEqual(app.service.log.slice(-2).map(entry => entry.reason), ['resource', 'no-validator']);
      assert.equal((await page.evaluate('__state()')).error, null, 'it plays');
      await page.evaluate('__close()');

      // Not supported: refused at once, played all the same.
      for (const name of ['late']) {
        await app.open(url(name));
        await page.evaluate('__pauseAt(1.02)');
        assert.equal(check(name, files[name], await page.evaluate('__capture()'), kept), null, name + ' gives nothing');
        await page.evaluate('__close()');
      }
      assert.equal((await page.evaluate('__state()')).extra, 0, 'no question had two answers');
      print('largest message', Math.max(...app.service.log.map(entry => entry.bytes)));
    } finally { await app.close(); }
    }

    const groups = {};
    for (const {name, hit, ms} of results.answers) { const g = groups[name] = groups[name] || {asked:0, hits:0, hitMs:[], missMs:[]}; g.asked++; if (hit) g.hits++; (hit ? g.hitMs : g.missMs).push(ms); }
    for (const [name, g] of Object.entries(groups)) print(name, {asked:g.asked, hits:g.hits, hitMs:{median:round(median(g.hitMs)), most:g.hitMs.length ? round(Math.max(...g.hitMs)) : null}, missMs:round(median(g.missMs))});
    const why = {};
    for (const {reason} of services.flatMap(one => one.log)) if (reason) why[reason] = (why[reason] || 0) + 1;
    print('reasons the service gave', why);
    print('pictures', {verified:results.hits.length, jpegBytes:median(results.hits.map(hit => hit.bytes)), differenceOf255:results.hits.filter(hit => hit.difference !== undefined).map(hit => round(hit.difference, 2))});
    print('harness process', {rssMiB:Math.round(process.memoryUsage().rss / 1048576)});
    console.log('ok: every picture was the one the clip shows at the paused time, with the same requests and bytes as without');
  } finally { clean(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
