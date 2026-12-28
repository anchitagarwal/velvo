#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline end-to-end check of HEVC for scene facts, with real video. Numbered
// Main and Main 10 clips in Matroska play in headless Chrome from a loopback
// origin through the real service and relay. The viewer opens Scene facts with
// the remote. The service hands the video of that moment over verified TLS to
// the real companion on this computer, whose real program decodes it, and the
// number in the picture that then reaches the analysis is compared with the clock.
// The number on the screen is read too, and how far apart they are is told: a
// paused Chrome now and then shows a neighbour of the picture its clock names.
// The analysis is a stand-in. Then the same without permission,
// the ways it ends, and both languages. Chrome is not the TV, and its clock and
// decoder are its own: this says nothing about the C3. Prints counts, bytes and
// milliseconds. Needs a Mac with the command line tools, Chrome, and ffmpeg
// with libx265. Usage: node tools/browser-fixture/run-scene-video.cjs [folder for screenshots]
'use strict';
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {launch, sleep} = require('./cdp.cjs');
const {readNumber, listen, relayPorts, poolOf} = require('./clips.cjs');
const {loadService} = require('../../tests/luna-fixture.cjs');
const {NAME, ADDRESS, CA, LEAF, loopback} = require('../../tests/scene-facts-tls.cjs');
const bridge = require('../../service/scene-facts');
const root = '../../companion/scene-facts/';
const config = require(root + 'config.js'), {createService} = require(root + 'service.js'), {createServer, createPairing} = require(root + 'server.js'), {createVideo, build, programIn} = require(root + 'video.js');

const OK = 13, UP = 38, BACK = 461, RATE = 24000 / 1001, SIZE = [1920, 800], SECONDS = 40, INSTANCE = '0a1b2c3d';
const shots = process.argv[2] && path.resolve(process.argv[2]);

// Open groups and B pictures, as x265 makes them by itself. ffmpeg notes how
// late its AC-3 is: 5333333 ns, as in the films this is for. Opus: 6500000 ns.
function clip(folder, name, pixels, sound) {
  const file = path.join(folder, name + '.mkv'), box = SIZE[0] / 16;
  const drawn = [[0, 1], [1, 0]].flatMap(([row, value]) => Array.from({length:12}, (_, bit) => `drawbox=x=${bit * box}:y=${row * box}:w=${box}:h=${box}:color=white:t=fill:enable='eq(mod(floor(n/${2 ** bit}),2),${value})'`));
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=black:s=${SIZE.join('x')}:r=24000/1001:d=${SECONDS}`, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-shortest',
    '-vf', [`drawbox=y=${box * 2}:w=iw:h=ih:color=gray:t=fill`, 'noise=alls=14:allf=t', ...drawn].join(','), '-c:v', 'libx265', '-preset', 'veryfast', '-b:v', '1500k', '-pix_fmt', pixels, '-x265-params', 'log-level=error:keyint=96:min-keyint=24',
    ...(sound ? ['-c:a', sound, '-b:a', '128k'] : ['-an']), file], {stdio:['ignore', 'ignore', 'inherit']});
  return file;
}

async function origin(file) {
  const log = {ranges:[], sent:0}, size = fs.statSync(file).size, server = http.createServer((req, res) => {
    if (req.url === '/movie') { res.writeHead(302, {Location:'/media'}).end(); return; }
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range), end = b ? +b : size - 1;
    log.ranges.push([+a, end]);
    res.writeHead(206, {'Content-Range':`bytes ${a}-${end}/${size}`, 'Content-Length':end - a + 1}); // no ETag
    const stream = fs.createReadStream(file, {start:+a, end});
    stream.on('data', part => { log.sent += part.length; });
    stream.pipe(res);
    res.on('close', () => stream.destroy());
  });
  return {server, log, url:'http://127.0.0.1:' + await listen(server) + '/movie'};
}

async function companion(folder, program) {
  const store = config.open(fs.mkdtempSync(path.join(folder, 'mac-'))), seen = {stills:[], looks:[], logs:[]}, real = createVideo(program);
  store.init({host:'127.0.0.1', port:8765, name:NAME, cert:'/x', key:'/x'});
  const service = createService({instance:INSTANCE, video:{version:real.version, async decode(options) {
    const one = {bytes:options.bytes.length, from:performance.now()};
    seen.stills.push(one);
    const still = await real.decode(options);
    one.ms = Math.round(performance.now() - one.from);
    return still;
  }}, vision:{analyzer:{id:'vision', name:'Apple Vision'}, async look({frame}) { seen.looks.push(Buffer.isBuffer(frame) ? Buffer.from(frame) : Buffer.from(String(frame).split(',').pop(), 'base64')); return ['bridge']; }}});
  const server = createServer({host:'127.0.0.1', port:0, name:NAME, tls:LEAF, store, service, pairing:createPairing(), log:text => seen.logs.push(text)}), {port} = await server.listen();
  return {server, store, seen, pair:{address:`${ADDRESS}:${port}`, name:NAME, ca:CA.base64, instance:INSTANCE, token:store.addClient(), binding:service.binding, disclosure:service.disclosure, grant:'g1'}};
}

async function viewing(folder, program, file, {video = true, seek = false, ask = false, lang = 'en', times = []} = {}) {
  const source = await origin(file), mac = await companion(folder, program), service = loadService(), calls = new Map(), methods = {}, wishes = [], misses = {};
  let output = null;
  const bus = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.url === '/events') { output = res; res.flushHeaders(); return; }
    let body = '';
    req.on('data', part => { body += part; }).on('end', () => {
      const {token, method, payload} = JSON.parse(body);
      res.end();
      if (req.url === '/cancel') { if (calls.has(token)) calls.get(token).cancel(); calls.delete(token); return; }
      methods[method] = (methods[method] || 0) + 1;
      if (method === 'open') wishes.push([payload.frames, payload.hevc]);
      calls.set(token, service.call(method, payload, reply => { if (method === 'sceneStill' && reply.reason) misses[reply.reason] = (misses[reply.reason] || 0) + 1; output.write(JSON.stringify({token, reply}) + '\n'); }));
    });
  });
  const port = await listen(bus), own = await relayPorts(1), page = await launch({loopback:[port, ...own], opaque:true, gpu:true});
  // What Chrome shows, without the app in front of it.
  async function shown() {
    const png = path.join(folder, 'shown.png');
    await page.evaluate(`(function () { var style = document.createElement('style'); style.id = 'bare'; style.textContent = '*{visibility:hidden!important;transition:none!important}#video{visibility:visible!important}'; document.head.appendChild(style); }())`);
    await sleep(120);
    await page.screenshot(png);
    await page.evaluate("document.getElementById('bare').remove()");
    return readNumber(execFileSync('ffmpeg', ['-v', 'error', '-i', png, '-vf', `crop=${SIZE[0]}:${SIZE[1]}:0:${(1080 - SIZE[1]) / 2}`, '-q:v', '2', '-f', 'mjpeg', '-'], {maxBuffer:1 << 24}), ...SIZE);
  }
  const shot = async name => { if (shots) await page.screenshot(path.join(shots, name + '.png')); }, state = () => page.evaluate('__state()'), node = name => `document.querySelector('[data-key="${name}"]')`;
  const press = async name => { await page.evaluate(`App.focus.set(${node(name)})`); await page.key(OK); await sleep(120); };
  try {
    await page.open(path.join(__dirname, 'scene-frames.html'));
    await page.waitFor('window.__ready');
    await page.evaluate(`__connect('http://127.0.0.1:${port}')`);
    poolOf.push(own[0]);
    await page.evaluate(`__start(${JSON.stringify(source.url)}, ${JSON.stringify(mac.pair)}, true, 0, ${JSON.stringify({ext:'mkv', video, ask, lang})})`);
    const answers = [];
    async function question(time) {
      await page.waitFor(`__reached(${time})`, 45000);
      const had = methods.sceneFacts || 0, before = [source.log.ranges.length, mac.seen.stills.length, mac.seen.looks.length], from = performance.now();
      await page.key(UP);
      await press('p-facts');
      return {had, before, from};
    }
    async function askAt(time) {
      const {before, from} = await question(time);
      await page.waitFor("['none', 'cards'].indexOf(__state().panel) >= 0", 15000);
      const now = await state(), [ranges, stills, looks] = before, answer = {time:+now.time.toFixed(4), ms:Math.round(performance.now() - from), shown:await shown(), number:null};
      assert.equal(now.paused, true);
      if (mac.seen.looks.length > looks) {
        const {bytes, ms} = mac.seen.stills.at(-1);
        assert.deepEqual([mac.seen.looks.length, mac.seen.stills.length], [looks + 1, stills + 1]);
        Object.assign(answer, {number:readNumber(mac.seen.looks.at(-1), 320, 133), sent:bytes, decoding:ms, jpeg:mac.seen.looks.at(-1).length});
        assert.ok(Math.abs(answer.shown - answer.number) <= 1, 'the picture on the screen or its neighbour');
        assert.equal(answer.number, Math.floor(now.time * RATE + 1e-3), `the picture of the clock at ${now.time} s`);
      }
      assert.equal(source.log.ranges.length, ranges, 'no question causes an origin request');
      await sleep(750);
      await page.key(BACK);
      await page.waitFor(`!__state().panel && !__state().paused && __state().time > ${now.time}`);
      answers.push(answer);
      return answer;
    }
    if (ask) {
      // Nothing is chosen. Then all of it, with the remote.
      await question(1.5);
      await page.waitFor("__state().panel === 'consent'");
      await sleep(750);
      const checked = () => page.evaluate(`['frame', 'keep', 'video'].map(function (name) { var row = document.querySelector('[data-key="facts-' + name + '"]'); return row.classList.contains('hidden') ? null : row.getAttribute('aria-checked'); })`);
      assert.deepEqual(await checked(), ['false', null, null]);
      await press('facts-frame'); await press('facts-keep');
      assert.deepEqual(await checked(), ['true', 'true', 'false']);
      await press('facts-video');
      assert.deepEqual(await checked(), ['true', 'true', 'true']);
      assert.ok(await page.evaluate(`(function () { var row = ${node('facts-video')}.getBoundingClientRect(), list = document.querySelector('.facts-panel').getBoundingClientRect(); return row.top >= list.top && row.bottom <= list.bottom && row.left >= list.left && row.right <= list.right && ${node('facts-video')}.scrollWidth <= ${node('facts-video')}.clientWidth + 1; }())`), 'all of the row in the panel');
      await shot('video-panel-' + lang);
      await press('facts-allow');
      await page.waitFor("['none', 'cards'].indexOf(__state().panel) >= 0", 15000);
      await sleep(750);
      await page.key(BACK);
      await page.waitFor('!__state().panel');
      await page.evaluate("App.router.back(); if (App.router.top().name === 'player') App.router.back(); App.router.go('settings')");
      await page.evaluate(`App.focus.set(${node('tab-facts')}); ${node('tab-facts')}.onok()`);
      await page.evaluate(`App.focus.set(${node('facts-video')})`);
      await sleep(300);
      assert.equal(await page.evaluate(`${node('facts-video')}.getAttribute('aria-checked')`), 'true');
      await shot('video-settings-' + lang);
      const text = await page.evaluate("document.body.innerText");
      assert.equal(/Mac'ime gönder/.test(text), lang === 'tr');
      return {external:page.externalCount()};
    }
    for (const time of times) await askAt(time);
    const straight = source.log.ranges.length;
    if (video && times.length) {
      // Too soon is Back: the Mac stops, and no question follows.
      const looks = mac.seen.looks.length, stills = mac.seen.stills.length;
      await question(times.at(-1) + 1.31);
      await page.key(BACK);
      await page.waitFor('!__state().panel', 5000).catch(async () => { await sleep(750); await page.key(BACK); });
      await sleep(400);
      assert.ok(mac.seen.looks.length <= looks + 1 && mac.seen.stills.length <= stills + 1);
      if ((await state()).paused) await page.evaluate('__v.play()');
    }
    if (seek) {
      await page.evaluate('__v.currentTime = 31');
      const stills = mac.seen.stills.length, after = await askAt(33);
      assert.deepEqual([after.number, mac.seen.stills.length], [null, stills], 'none after a seek');
    }
    const end = await state();
    assert.deepEqual([end.error, page.externalCount()], [null, 0]);
    return {answers, straight, methods, wishes, misses, end, seen:mac.seen, bytes:source.log.sent, player:page.loopbackTraffic(own[0]).requests, loaded:service.loaded.some(name => /frame/.test(name))};
  } finally {
    await page.close();
    calls.forEach(call => call.cancel());
    if (output) output.end();
    for (const server of [bus, source.server]) { server.close(); server.closeAllConnections(); }
    await mac.server.close();
  }
}

(async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'velvo-scene-video-'));
  try {
    if (shots) fs.mkdirSync(shots, {recursive:true});
    Object.assign(bridge, bridge.create(loopback()));
    const home = path.join(folder, 'home');
    fs.mkdirSync(home, {mode:0o700});
    const program = {file:programIn(home), sha:await build(home)};
    // Few enough for the Mac, which takes 20 questions in a while, and early enough:
    // here Chrome itself breaks off after some 14 s and asks again, which without
    // an ETag ends what is kept.
    const times = Array.from({length:10}, (_, i) => 2.3 + i * 1.03);
    for (const [name, pixels, sound] of [['Main 10, sound 5.33 ms late', 'yuv420p10le', 'ac3'], ['Main, sound 6.5 ms late', 'yuv420p', 'libopus'], ['Main 10, no delay', 'yuv420p10le', null]]) {
      const file = clip(folder, 'clip-' + pixels + '-' + sound, pixels, sound), on = await viewing(folder, program, file, {times, seek:true});
      const good = on.answers.filter(one => one.number !== null), {stalls, dropped} = on.end;
      console.log(name + ': ' + JSON.stringify({right:good.length, none:on.answers.length - good.length, why:on.misses, screenMinusPicture:good.map(one => one.shown - one.number).join(' '), sentKiB:[Math.min(...good.map(one => one.sent)), Math.max(...good.map(one => one.sent))].map(n => Math.round(n / 1024)), decodingMs:Math.max(...good.map(one => one.decoding)), pressMs:Math.max(...good.map(one => one.ms)), jpegBytes:Math.max(...good.map(one => one.jpeg)), originRequests:on.straight, playerRequests:on.player, stalls, dropped}));
      assert.ok(good.length >= 3, 'some pictures');
      assert.deepEqual(on.wishes, [[true, true]]);
      if (sound === 'ac3') {
        const off = await viewing(folder, program, file, {video:false, times, seek:true});
        console.log('  not permitted: ' + JSON.stringify({asked:off.answers.length, originRequests:off.straight, playerRequests:off.player, stalls:off.end.stalls, dropped:off.end.dropped}));
        assert.deepEqual([off.methods.sceneStill, off.seen.stills.length, off.seen.looks.length, off.wishes], [undefined, 0, 0, [[true, undefined]]]);
        assert.equal(on.straight, off.straight, 'the same origin requests with and without');
        for (const lang of ['en', 'tr']) assert.equal((await viewing(folder, program, file, {ask:true, lang})).external, 0);
      }
    }
    console.log('Scene video fixture passed.');
  } finally { fs.rmSync(folder, {recursive:true, force:true}); }
})().catch(error => { console.error(error); process.exitCode = 1; });
