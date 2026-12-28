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
// Usage: node tools/browser-fixture/run-relay-frame.cjs [regular|mkv|answer]
// regular: only the MP4 files whose index is not at their front.
// mkv: only the part about Matroska.
// answer: only origins without a strong ETag, where one answer is the proof.
'use strict';
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {launch, sleep} = require('./cdp.cjs');

const ROOT = path.join(__dirname, '../..');
// Seen from outside: what the captures of the service say about themselves.
const captureModule = require('../../service/frame-capture'), createReal = captureModule.createFrameCapture;
const captures = [];
captureModule.createFrameCapture = options => {
  const capture = createReal(options), {observe} = capture;
  // Which bytes each of them was given once it could keep video.
  capture.taken = [];
  capture.observe = (from, bytes) => {
    const to = from + bytes.length, last = capture.taken[capture.taken.length - 1];
    if (capture.stats().ready) { if (last && last[1] === from) last[1] = to; else capture.taken.push([from, to]); }
    observe(from, bytes);
  };
  captures.push(capture);
  return capture;
};
// What a late index costs while bytes pass. The captures do not count that.
const lateModule = require('../../service/mp4-late-index'), createLate = lateModule.createLateIndex, lates = [];
lateModule.createLateIndex = (...args) => {
  const late = createLate(...args), {add} = late, cost = {pieces:0, ms:0, maxMs:0};
  late.add = (from, bytes) => { const began = performance.now(); add(from, bytes); const took = performance.now() - began; cost.pieces++; cost.ms += took; cost.maxMs = Math.max(cost.maxMs, took); };
  lates.push(cost);
  return late;
};
const {loadService} = require('../../tests/luna-fixture.cjs');
const {clip, readNumber, listen, relayPorts, poolOf} = require('./clips.cjs');

const part = process.argv[2] || 'all';
assert.ok(['all', 'regular', 'mkv', 'answer'].includes(part), 'regular, mkv, answer or nothing');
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
// name, or for one ending in _signed to a new address every time. One ending in
// _weak has no strong ETag, and one with _none has none at all. One ending in
// _drop breaks off its first answer, a quarter into the file. One ending in _swap changes a byte of its index
// for every answer after log.swap was set, under the same address and tag.
// sent counts what was read from the clip's file, which is more than the relay
// has received. What the relay's own socket took is counted by the capture, and
// what Chrome's network stack reports by the page (loopbackTraffic). None of
// them says what was decoded or shown.

async function serve(files) {
  const reads = {}, server = http.createServer((req, res) => {
    const [, kind, name] = /^\/(movie|signed)\/(\w+)/.exec(req.url), log = reads[name] = reads[name] || {ranges:[], answers:[], sent:0, canceled:0, broken:false, swap:null};
    if (kind === 'movie') { res.writeHead(302, {Location:'/signed/' + name + '?token=' + (/_signed$/.test(name) ? Math.random().toString(36).slice(2) : 'one')}).end(); return; }
    const file = files[name.replace(/_.*/, '')], size = fs.statSync(file).size;
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range), end = b ? +b : size - 1;
    log.ranges.push([+a, end]);
    res.writeHead(206, {'Content-Range':`bytes ${a}-${end}/${size}`, 'Content-Length':end - a + 1, ...(/_none/.test(name) ? {} : {ETag:(/_weak/.test(name) ? 'W/' : '') + '"' + name + '"'})});
    // Breaks off once, at the same place: an eighth into the file.
    const dropped = /_drop$/.test(name) && !log.broken && +a === 0, cut = dropped || /_cut$/.test(name) && !log.broken && +a > 0 && +a < size >> 3;
    if (cut) log.broken = true;
    // Of each answer: how much was read for it, and whether that was all.
    const answer = {from:+a, end, read:0, whole:false};
    log.answers.push(answer);
    const stream = fs.createReadStream(file, {start:+a, end:cut ? size >> (dropped ? 2 : 3) : end});
    stream.on('data', part => {
      const at = log.swap === null ? -1 : log.swap - answer.from - answer.read;
      if (at >= 0 && at < part.length) part[at] ^= 1;
      log.sent += part.length; answer.read += part.length;
      answer.whole = answer.read === end - answer.from + 1;
    });
    if (cut) stream.on('end', () => setTimeout(() => res.destroy(), 100));
    stream.pipe(res, {end:!cut});
    res.on('close', () => { if (!res.writableFinished) log.canceled++; stream.destroy(); });
  });
  return {server, port:await listen(server), of:name => reads[name] || {ranges:[], answers:[], sent:0, canceled:0}};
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
  return {service, page, own, relay:() => tokens.relay,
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
  assert.ok(answer.width === 320 && answer.height === (file.endsWith('long.mp4') ? 133 : 180) && jpeg.length <= 71680 && 'data:image/jpeg;base64,'.length + answer.jpeg.length <= 98304, name + ': small');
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
// Where the video of the picture shown at a time lies in the file, from its
// IDR picture on, as ffprobe says. The service has no part in that.
const listed = new Map();
function groupAt(file, time, fps) {
  if (!listed.has(file)) {
    const rows = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts,size,pos,flags', '-of', 'json', file], {maxBuffer:1 << 26});
    listed.set(file, JSON.parse(rows).packets.map(row => ({pts:+row.pts, from:+row.pos, to:+row.pos + +row.size, key:row.flags.includes('K')})));
  }
  const packets = listed.get(file), shown = packets.slice().sort((a, b) => a.pts - b.pts)[Math.floor(time * fps + 1e-6)], last = packets.indexOf(shown);
  let first = last;
  while (!packets[first].key) first--;
  return packets.slice(first, last + 1);
}
// One pause in a file with its index at the end. There has to be a picture
// exactly if this session was given every byte of its group, unless the pause
// is too close to a change of picture. wanted: 'fresh' if all of it has to
// have come, 'held' if none of it may have, as the player had it already.
function answered(name, file, answer, fps, wanted = null) {
  const [capture] = captures.filter(item => item.stats().active), group = groupAt(file, answer.time, fps), taken = capture ? capture.taken : [];
  let bytes = 0, got = 0;
  for (const {from, to} of group) {
    let at = from;
    for (let more = true; more && at < to;) { more = false; for (const [first, last] of taken) if (first <= at && last > at) { at = Math.min(to, last); more = true; } }
    bytes += to - from; got += at - from;
  }
  const hit = !!check(name, file, answer, constant(fps)), pictures = answer.time * fps, close = Math.abs(pictures - Math.round(pictures)) / fps < 0.0006;
  const row = {at:round(answer.time, 3), hit, groupBytes:bytes, given:got, ...(close ? {close} : {})};
  const say = `${name}: ${JSON.stringify(row)}`;
  assert.equal(hit, got === bytes && !(close && !hit), say);
  if (wanted === 'fresh') assert.equal(got, bytes, say);
  if (wanted === 'held') assert.deepEqual([got, hit], [0, false], say);
  return row;
}
// The same without a look at places in the file: all the service hands out for a
// time, against the packets ffprobe reads from the clip. Number, sizes, times
// and the MD5 of each, from an IDR picture to the one on screen, in the order
// they are decoded.
const hashed = new Map();
function exact(name, file, answer, time, fps, slack) {
  if (!hashed.has(file)) hashed.set(file, JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_packets', '-show_data_hash', 'md5', '-show_entries', 'packet=pts_time,size,flags,data_hash', '-of', 'json', file], {maxBuffer:1 << 26})).packets
    .map(row => ({time:+row.pts_time, size:+row.size, key:row.flags.includes('K'), hash:row.data_hash.replace(/^MD5:/i, '').toLowerCase()})));
  const packets = hashed.get(file), shown = packets.slice().sort((a, b) => a.time - b.time)[Math.floor(time * fps + 1e-6)], last = packets.indexOf(shown);
  let first = last, at = 0;
  while (!packets[first].key) first--;
  assert.equal(answer.units.length, last - first + 1, name + ': packets');
  answer.units.forEach((item, i) => {
    const packet = packets[first + i], hash = createHash('md5').update(answer.data.subarray(at, at += item.size)).digest('hex');
    assert.deepEqual([item.size, hash, item.key], [packet.size, packet.hash, i === 0], `${name}: packet ${i}`);
    assert.ok(Math.abs(item.stamp / 1e6 - packet.time) <= slack, `${name}: the time of packet ${i}`);
  });
  assert.ok(Math.abs(answer.target / 1e6 - shown.time) <= slack);
  return answer.units.length;
}
const totals = log => ({requests:log.ranges.length, bytes:log.sent});
const print = (what, value) => console.log(what + ' ' + JSON.stringify(value));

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
      late:clip(folder, 'late', {output:['-movflags', '0']}),
      short:clip(folder, 'short', {seconds:10, output:['-movflags', '0']}),
      long:clip(folder, 'long', {rate:'24000/1001', size:'1920x800', gop:250, bitrate:'3M', seconds:26, noise:6, output:['-movflags', '0']}),
      pieces:clip(folder, 'pieces', {seconds:10, output:['-movflags', 'frag_keyframe+empty_moov+default_base_moof']})
    };
    const remux = (name, from, ...options) => { files[name] = path.join(folder, name + '.mkv'); execFileSync('ffmpeg', ['-v', 'error', '-i', files[from], '-map', '0', '-c', 'copy', ...options, files[name]]); };
    // Without sound or with plain samples ffmpeg starts the video at zero. Next
    // to AAC it starts it 21 ms later, or the sound 21 ms before zero.
    remux('steadymkv', 'steady', '-an');
    remux('filmmkv', 'film', '-c:a', 'pcm_s16le');
    remux('shortmkv', 'short', '-an');
    remux('unevenmkv', 'vfr', '-an');
    remux('heavymkv', 'heavy', '-an');
    remux('aacmkv', 'short');
    remux('beforemkv', 'short', '-avoid_negative_ts', 'disabled');
    // An index longer than what the relay reads first, as that of any long film.
    files.padded = path.join(folder, 'padded.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-i', files.steady, '-map', '0', '-c', 'copy', '-movflags', '+faststart', '-metadata', 'comment=' + 'x'.repeat(96000), files.padded]);
    print('clips', Object.fromEntries(Object.entries(files).map(([name, file]) => [name, fs.statSync(file).size])));
    origin = await serve(files);
    const url = name => `http://127.0.0.1:${origin.port}/movie/${name}`;
    const kept = t => { let n = Math.floor(t * 24 + 1e-6); while (n % 7 >= 2 && n % 7 <= 4) n--; return {number:n, start:n / 24}; };

    // ---- 1. The same viewing with and without: eight pauses, to the end.
    const pauses = [0.4, 3.1, 7.77, 12.2, 17.05, 22.6, 28.9, 35.3];
    // tag: none or weak. Then all of it has to be one answer of the origin.
    async function viewing(mode, film = 'steady', tag = null) {
      const mkv = film === 'steadymkv', app = await start(), name = film + (tag ? '_' + tag : '') + '_' + mode, on = mode === 'on', port = app.own[0], lead = [], read = [], sweep = {}, upstream = [];
      try {
        const {capture} = await app.open(url(name), {keep:on, arm:on, container:mkv ? 'mkv' : 'mp4'}), cost = lates[lates.length - 1], rows = [];
        let packets = 0;
        const apart = [];                 // pictures between ours and the last one Chrome says it presented
        for (const at of pauses) {
          const pause = await app.page.evaluate(`__pauseAt(${at})`);
          if (on) {
            if (mkv) await arrived(capture(), pause.time);
            const before = origin.of(name).ranges.length, state = await app.page.evaluate('__state()');
            const answer = await app.page.evaluate('__capture()'), compare = at === 12.2 || at === 35.3;
            // What the player read before the end of the file told where the
            // video is cannot be had, and it does not read it again.
            let hit;
            // The same for the first group, of 2 s, after an index that ends in
            // the middle of what the player gets at once.
            if (film === 'late' || film === 'padded') {
              const early = at < (film === 'late' ? 4 : 2);
              rows.push(answered(film + (early ? ', the first seconds' : '') + (tag ? ', no strong tag' : ''), files[film], answer, 24, early ? null : 'fresh'));
              hit = rows[rows.length - 1].hit && results.hits[results.hits.length - 1];
            } else hit = due(film, files[film], answer, 24, compare, mkv, capture());
            if (tag && hit) packets += exact(film, files[film], capture().take(answer.time), answer.time, 24, mkv ? 0.00051 : 0.000002);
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
        if (tag) assert.equal(log.ranges.length, 1, 'one answer');
        const out = {origin:{...totals(log), canceled:log.canceled}, player:{requests:player.requests, bytes:player.bytes, canceled:app.page.loopbackCanceled(port)}, stalls:state.stalls, dropped:state.dropped, frames:state.frames};
        if (on) {
          const stats = capture().stats();
          Object.assign(out, {bufferedAheadSeconds:lead, originReadSocketTookChromeReportedMiB:read, presentedByChromeMinusOurs:apart, everyMillisecond:sweep, newRequestsDuringCapture:upstream,
            socketTook:stats.bytes, videoKept:stats.keptBytes, evicted:stats.evicted, calls:stats.calls, cpuMs:round(stats.cpuMs), maxMs:round(stats.maxMs, 2), limited:stats.limited,
            maxMemory:stats.maxMemory, largestMessage:Math.max(...app.service.log.map(entry => entry.bytes))},
          film === 'late' ? {lateIndex:{pieces:cost.pieces, ms:round(cost.ms, 2), maxMs:round(cost.maxMs, 2)}, pauses:rows} : film === 'padded' ? {pauses:rows} : {});
          if (tag) {
            const {proof} = app.service.log.length && (await app.page.evaluate('window.__velvoFrames')).at(-1);
            Object.assign(out, {packetsCompared:packets, proof});
            assert.deepEqual([proof.basis, proof.answer, stats.active], ['answer', 'one', true]);
          } else {
            // Late pause: all has been delivered, no traffic is left to wait for.
            await app.page.evaluate('__seek(39.2)');
            const quiet = totals(origin.of(name));
            await app.page.evaluate('__stop()');
            await app.page.waitFor('__arm()');
            check('late arm, no traffic', files[film], await app.page.evaluate('__capture()'), constant(24));
            assert.equal(results.answers.pop().hit, false, 'nothing was kept for an arm that came too late');
            assert.deepEqual(totals(origin.of(name)), quiet, 'and nothing was fetched for it');
            assert.equal(captures.length && captures.filter(item => item.stats().active).length, 1);
          }
        } else assert.ok(!app.service.loaded.includes('./frame-session') && !app.service.log.some(entry => /^frame/.test(entry.method)), 'without the wish nothing is loaded');
        await app.page.evaluate('__close()');
        return {out, ranges:log.ranges, answers:log.answers.map(one => ({...one}))};
      } finally { await app.close(); }
    }
    async function compared(film, tag = null) {
      const both = await Promise.allSettled([viewing('on', film, tag), viewing('off', film, tag)]);
      for (const one of both) if (one.status === 'rejected') throw one.reason;
      const [on, off] = both.map(one => one.value);
      const called = film + (tag ? {none:', no tag', weak:', weak tag'}[tag] : '');
      print(called + ' with', on.out);
      print(called + ' without', off.out);
      print(called + ' ranges', on.ranges);
      for (const what of ['origin', 'player']) for (const count of ['requests', 'canceled']) assert.equal(on.out[what][count], off.out[what][count], what + ' ' + count);
      // Answer by answer. The relay drops the first one once it has the start
      // of the file. How far the origin had read by then differs by a piece of
      // 64 KiB from run to run, also between two runs without the wish. That
      // is allowed for this one only. An MKV is read in one go, from the first
      // answer to its end, so there every answer has to be the same.
      print(film + ' answers, with and without', [on, off].map(one => one.answers.map(({from, read, whole}) => [from, read, whole])));
      const more = on.answers[0].read - off.answers[0].read, given = {late:2, steadymkv:0, padded:0}[film] ?? 1;
      assert.ok(given ? more % 65536 === 0 && Math.abs(more) <= 131072 : more === 0, 'the opening: ' + more);
      for (const one of [on, off]) one.answers.forEach((answer, i) => assert.equal(answer.whole, i >= given, 'cut short or whole: ' + i));
      if (film === 'late') {
        // Chrome drops its first response when it finds the index elsewhere,
        // and later goes on after what came until then, in steps of 32 KiB.
        // How much that is differs from run to run. On average it is a little
        // less after an arming message, even one that is refused at once: here
        // it is a request of Chrome's own (docs/relay-frame.md).
        const last = on.ranges.length - 1, apart = on.ranges[last][0] - off.ranges[last][0];
        assert.deepEqual(on.ranges.slice(0, last), off.ranges.slice(0, last));
        assert.deepEqual(on.answers.slice(2, last), off.answers.slice(2, last), 'the index, to the byte');
        // In over 600 openings it went on after 32 to 256 KiB, so two of them
        // were never more than 224 KiB apart. The bytes the player gets twice
        // follow from that, and may not differ by more either.
        const most = 8 * 32768, player = on.out.player.bytes - off.out.player.bytes;
        assert.ok(on.ranges[last][1] === off.ranges[last][1] && apart % 32768 === 0 && Math.abs(apart) <= most, 'the same ranges but for that: ' + apart);
        assert.ok(Math.abs(player) <= most, 'player bytes: ' + player);
        const twice = one => one.out.player.bytes - fs.statSync(files.late).size;
        print('late, with less without', {lastRangeStart:apart, playerBytes:player, secondAnswerReadAtOrigin:on.answers[1].read - off.answers[1].read, playerBytesBeyondTheFile:[twice(on), twice(off)], allowed:most});
      } else {
        assert.deepEqual(on.ranges, off.ranges, 'the origin was asked for the same ranges');
        assert.equal(on.out.player.bytes, off.out.player.bytes, 'player bytes');
        assert.deepEqual(on.answers.slice(given), off.answers.slice(given), 'every later answer, to the byte');
      }
      assert.ok(on.out.stalls <= off.out.stalls && on.out.dropped <= off.out.dropped, 'no added stall or dropped frame');
      assert.ok(on.out.newRequestsDuringCapture.every(count => count === 0));
    }
    if (part === 'all') await compared('steady');
    if (['all', 'regular'].includes(part)) { await compared('late'); await regular(); }
    if (['all', 'mkv'].includes(part)) { await compared('steadymkv'); await matroska(); }
    if (part === 'all') await front();
    // Last: its long index stays in the service's memory, where the short one of
    // a warm start above would not take its place.
    if (['all', 'answer'].includes(part)) {
      for (const tag of ['none', 'weak']) for (const film of ['steadymkv', 'padded']) await compared(film, tag);
      await unnamed();
    }
    summary();

    // The same opening, eight times each way: which ranges it takes.
    async function openings() {
      const app = await start(16), seen = {with:[], without:[]};
      try {
        for (let i = 0; i < 16; i++) {
          const keep = i % 2 === 0, name = 'late_open' + i;
          await app.open(url(name), {keep, arm:keep});
          await app.page.evaluate('__pauseAt(0.3)');
          await sleep(300);
          const {ranges} = origin.of(name);
          assert.equal(ranges.length, 4);
          assert.ok(ranges[3][0] % 32768 === 0 && ranges[3][0] >= 32768 && ranges[3][0] <= 10 * 32768, 'where it goes on: ' + ranges[3][0]);
          seen[keep ? 'with' : 'without'].push(ranges[3][0] / 32768);
          await app.page.evaluate('__close()');
        }
      } finally { await app.close(); }
      print('late, eight openings each, where the last range starts in 32 KiB', seen);
    }

    // ---- 2. Files whose index is not at their front.
    async function regular() {
      await openings();
      const app = await start(8), {page} = app, reasons = () => app.service.log.map(entry => entry.reason).filter(Boolean);
      try {
        // Started at a saved place, as the player does it: a new session
        // before the seek. Then skips ahead and back.
        let opened = await app.open(url('long'), {resumeAt:16, follow:true});
        const fps = 24000 / 1001, long = [], seeks = [];
        for (const at of [16.5, 22]) {
          await page.evaluate(`__pauseAt(${at})`);
          long.push(answered('index at the end, 10 s groups, started at 16 s', files.long, await page.evaluate('__capture()'), fps, 'fresh'));
          await page.evaluate('__play()');
        }
        print('index at the end, 10 s groups, started at 16 s', long);
        await page.evaluate('__close()');
        opened = await app.open(url('late_seek'), {resumeAt:14, follow:true});
        // Three of them lead to video that was never read. One leads to a group
        // the player holds to its end, which is waited for. The last may be
        // either, depending on how far it read on before.
        for (const [to, at, wanted] of [[null, 14.6, 'fresh'], [31.3, 31.9, 'fresh'], [33.2, 33.8, 'held'], [6.1, 6.7, 'fresh'], [38, 38.4, null]]) {
          if (wanted === 'held') await page.waitFor('__state().ahead > 2.6', 20000);
          if (to !== null) await page.evaluate(`__arm(true), __seek(${to})`);
          await page.evaluate('__play()'); await page.evaluate(`__pauseAt(${at})`);
          seeks.push(answered(to === null ? 'index at the end, started at 14 s' : 'index at the end, after a seek', files.late, await page.evaluate('__capture()'), 24, wanted));
          assert.equal(captures.filter(item => item.stats().active).length, 1);
        }
        const stats = opened.capture().stats();
        print('index at the end, seeks', seeks);
        assert.equal(stats.active, false, 'the session of the opening is over');
        await page.evaluate('__close()');
        await sleep(200);
        assert.equal(captures.filter(item => item.stats().active || item.stats().memory).length, 0, 'closing lets go of everything');

        // The origin breaks off and playback goes on.
        await app.open(url('late_cut'), {follow:true});
        await page.evaluate('__pauseAt(1.1)');
        await sleep(1000);
        assert.ok(origin.of('late_cut').broken);
        await page.evaluate('__play()'); await page.evaluate('__pauseAt(24.02)');
        assert.ok(check('index at the end, after a break', files.late, await page.evaluate('__capture()'), constant(24)));
        assert.equal(reasons().filter(reason => reason === 'reset').length, 1);
        await page.evaluate('__close()');

        // The origin sends another version of the index under the same address
        // and tag, to a read like the app's. Pictures end at once and for good.
        await app.open(url('late_swap'), {follow:true});
        await page.evaluate('__pauseAt(5.1)');
        assert.ok(answered('two versions of the index, before', files.late, await page.evaluate('__capture()'), 24, 'fresh').hit);
        const swapped = origin.of('late_swap'), index = swapped.answers.find(one => one.whole).from, size = fs.statSync(files.late).size;
        swapped.swap = size - 200;
        await fetch(app.relay(), {headers:{Range:`bytes=${size - 4096}-${size - 1}`, Origin:'null'}}).then(answer => answer.arrayBuffer());
        assert.ok(index < size - 4096, 'within the index');
        await page.evaluate('__play()'); await page.evaluate('__pauseAt(9.3)');
        assert.equal(check('two versions of the index, after', files.late, await page.evaluate('__capture()'), constant(24)), null);
        await page.evaluate('__arm()'); await sleep(200);
        assert.equal(check('two versions of the index, armed again', files.late, await page.evaluate('__capture()'), constant(24)), null);
        assert.deepEqual(reasons().slice(-2), ['conflict', 'conflict']);
        await page.evaluate('__play()'); await page.evaluate('__pauseAt(12)');
        assert.deepEqual([(await page.evaluate('__state()')).error, captures.filter(item => item.stats().active || item.stats().memory).length], [null, 0], 'it plays');
        await page.evaluate('__close()');

        // Never a picture, and it plays all the same.
        for (const [name, options, wanted] of [['late_weak', {}, 'no-validator'], ['pieces', {}, 'fragmented'], ['late_signed', {}, null]]) {
          const before = app.service.log.length;
          await app.open(url(name), options);
          await page.evaluate('__pauseAt(5.1)');
          const answer = await page.evaluate('__capture()');
          if (wanted) check(name, files[name.replace(/_.*/, '')], answer, constant(24));
          else answered(name, files.late, answer, 24, 'fresh');
          const why = app.service.log.slice(before).map(entry => entry.reason).filter(Boolean);
          print(name, {hit:answer.hit, reasons:why});
          if (wanted) { assert.equal(answer.hit, false); assert.ok(why.includes(wanted)); }
          const state = await page.evaluate('__state()');
          assert.deepEqual([state.error, state.extra], [null, 0]);
          await page.evaluate('__close()');
        }
      } finally { await app.close(); }
    }

    // ---- 3. Matroska: sound beside it, uneven durations, long groups, high
    // bit rates, seeks, and the timelines that are refused.
    async function matroska() {
    const app = await start(8);
    try {
      const {page} = app, open = (name, options = {}) => app.open(url(name), {container:'mkv', ...options}), mine = {}, short = constant(24);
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
        assert.equal(app.service.log.filter(entry => entry.reason).at(-1).reason, reason, name);
        assert.equal((await page.evaluate('__state()')).error, null, 'it plays');
        await page.evaluate('__close()');
      }
      assert.equal((await page.evaluate('__state()')).extra, 0);
      print('mkv, largest message', Math.max(...app.service.log.map(entry => entry.bytes)));
    } finally { await app.close(); }
    }

    // ---- 4. Origins without a strong tag, where it is not one answer, or
    // stops being one. No picture then, never a wrong one, and it plays.
    async function unnamed() {
    const app = await start(12), {page} = app, rows = [];
    try {
      const last = () => page.evaluate('window.__velvoFrames[window.__velvoFrames.length - 1]'), whole = () => page.evaluate('__capture()');
      const plays = async name => { assert.equal((await page.evaluate('__state()')).error, null, name + ' plays'); };
      const row = async (what, name, clip, answer, wanted, mkv = false) => {
        const hit = check(what, files[clip], answer, constant(24), false, mkv ? MKV_TIME : undefined), {state, reason, proof} = await last();
        rows.push({what, hit:!!hit, state, reason, answer:proof.answer, answers:origin.of(name).ranges.length});
        assert.equal(!!hit, wanted === null, what + JSON.stringify(rows[rows.length - 1]));
        if (wanted) assert.ok(wanted.includes(state === 'refused' ? proof.answer : reason), what + ' ' + JSON.stringify(rows[rows.length - 1]));
        await plays(what);
      };
      // Never one answer.
      for (const [what, name, clip, options, wanted] of [['a short index', 'steady_none', 'steady', {}, ['short-index']], ['an index at the end', 'late_none', 'late', {}, ['no-index']],
        ['resumed at 16 s, MP4', 'padded_none_resumed', 'padded', {resumeAt:16}, ['aborted', 'second-answer']], ['resumed at 16 s, MKV', 'steadymkv_none_resumed', 'steadymkv', {resumeAt:16}, ['aborted', 'second-answer']],
        ['the origin breaks off, MP4', 'padded_none_drop', 'padded', {}, ['interrupted']], ['the origin breaks off, MKV', 'steadymkv_none_drop', 'steadymkv', {}, ['interrupted']]]) {
        const mkv = /mkv/.test(name), at = options.resumeAt || (/_drop/.test(name) ? 16 : 5);
        await app.open(url(name), {container:mkv ? 'mkv' : 'mp4', ...options});
        await page.evaluate(`__pauseAt(${at + 0.52})`);
        await sleep(300);
        await row(what, name, clip, await whole(), wanted, mkv);
        await page.evaluate('__play()'); await page.evaluate(`__pauseAt(${at + 2})`);
        await page.evaluate('__close()');
      }
      // One answer, until the player gets a byte of another. The app may read
      // what it likes.
      for (const [clip, mkv] of [['padded', false], ['steadymkv', true]]) {
        const name = clip + '_weak_second', kind = mkv ? 'MKV' : 'MP4', size = fs.statSync(files[clip]).size;
        const film = await app.open(url(name), {container:mkv ? 'mkv' : 'mp4'});
        await page.evaluate('__pauseAt(5.02)');
        if (mkv) await arrived(film.capture(), 5.02);
        await fetch(app.relay(), {headers:{Range:`bytes=${size >> 1}-${(size >> 1) + 9999}`, Origin:'null'}}).then(answer => answer.arrayBuffer());
        await row('the app read elsewhere, ' + kind, name, clip, await whole(), null, mkv);
        await fetch(app.relay(), {headers:{Range:`bytes=${size >> 1}-${(size >> 1) + 9}`}}).then(answer => answer.arrayBuffer());
        await sleep(100);
        await row('the player got a second answer, ' + kind, name, clip, await whole(), ['second-answer'], mkv);
        await page.evaluate('__stop(), __arm()'); await sleep(200);
        await row('the same, armed again, ' + kind, name, clip, await whole(), ['second-answer'], mkv);
        await page.evaluate('__play()'); await page.evaluate('__pauseAt(7)');
        assert.equal(captures.filter(item => item.stats().active || item.stats().memory).length, 0, 'nothing is kept');
        await page.evaluate('__close()');
      }
      assert.equal((await page.evaluate('__state()')).extra, 0);
      for (const one of rows) print('no strong tag', one);
    } finally { await app.close(); }
    }

    // ---- 5. One page for the rest.
    async function front() {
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

      assert.equal((await page.evaluate('__state()')).extra, 0, 'no question had two answers');
      print('largest message', Math.max(...app.service.log.map(entry => entry.bytes)));
    } finally { await app.close(); }
    }

    function summary() {
    const groups = {};
    for (const {name, hit, ms} of results.answers) { const g = groups[name] = groups[name] || {asked:0, hits:0, hitMs:[], missMs:[]}; g.asked++; if (hit) g.hits++; (hit ? g.hitMs : g.missMs).push(ms); }
    for (const [name, g] of Object.entries(groups)) print(name, {asked:g.asked, hits:g.hits, hitMs:{median:round(median(g.hitMs)), most:g.hitMs.length ? round(Math.max(...g.hitMs)) : null}, missMs:round(median(g.missMs))});
    const why = {};
    for (const {reason} of services.flatMap(one => one.log)) if (reason) why[reason] = (why[reason] || 0) + 1;
    print('reasons the service gave', why);
    print('pictures', {verified:results.hits.length, jpegBytes:median(results.hits.map(hit => hit.bytes)), differenceOf255:results.hits.filter(hit => hit.difference !== undefined).map(hit => round(hit.difference, 2))});
    print('harness process', {rssMiB:Math.round(process.memoryUsage().rss / 1048576)});
    console.log('ok: every picture was the one the clip shows at the paused time, with the same requests as without');
    }
  } finally { clean(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
