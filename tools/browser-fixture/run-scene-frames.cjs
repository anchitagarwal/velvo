#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline end-to-end check of the picture that goes along with scene facts,
// in headless Chrome: the whole app plays a numbered clip from a loopback
// origin through the real service and relay, the viewer opens Scene facts
// with the remote, and the picture in the request is decoded by ffmpeg and
// its number compared with the paused clock. The Mac is invented: it answers
// at once and nothing goes on from there. Then the same viewing without the
// permission to keep video, and both again for a clip with its index at the
// end, resumed at a saved place, whose tracks the app reads as it always does.
// Chrome is not the TV: this says nothing about the
// C3. Prints counts, bytes and milliseconds. Needs ffmpeg and Chrome.
// Usage: node tools/browser-fixture/run-scene-frames.cjs
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {launch, sleep} = require('./cdp.cjs');
const {clip, readNumber, listen, relayPorts, poolOf} = require('./clips.cjs');
const {loadService} = require('../../tests/luna-fixture.cjs');
const {parseRequest} = require('../../companion/scene-facts/contract.js');

const OK = 13, UP = 38, BACK = 461, FPS = 24;
const INSTANCE = '0a1b2c3d', disclosure = {id:INSTANCE + ':brave:anthropic', search:'Brave Search', analysis:'Anthropic'};
const mac = {address:'192.168.1.20:8765', name:'mac.home.arpa', ca:'', instance:INSTANCE, token:'T'.repeat(43), binding:disclosure.id, disclosure, grant:'g1'};
const about = {v:1, instance:INSTANCE, binding:disclosure.id, disclosure};

async function serve(file) {
  const log = {ranges:[], sent:0}, size = fs.statSync(file).size, server = http.createServer((req, res) => {
    if (req.url === '/movie') { res.writeHead(302, {Location:'/media'}).end(); return; }
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range), end = b ? +b : size - 1;
    log.ranges.push([+a, end]);
    res.writeHead(206, {'Content-Range':`bytes ${a}-${end}/${size}`, 'Content-Length':end - a + 1, ETag:'"clip"'});
    const stream = fs.createReadStream(file, {start:+a, end});
    stream.on('data', part => { log.sent += part.length; });
    stream.pipe(res);
    res.on('close', () => stream.destroy());
  });
  return {server, log, url:'http://127.0.0.1:' + await listen(server) + '/movie'};
}

// Plays the clip, asks at each time, then after a seek with the remote's own
// path, and once more after the permission is gone. from: the saved place.
async function viewing(file, keep, from = 0) {
  const origin = await serve(file), service = loadService(), calls = new Map(), seen = {open:[], frames:0, frame:0, facts:[]};
  let output = null;
  const bus = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.url === '/events') { output = res; res.flushHeaders(); return; }
    let body = '';
    req.on('data', part => { body += part; }).on('end', () => {
      const {token, method, payload} = JSON.parse(body), reply = value => output.write(JSON.stringify({token, reply:value}) + '\n');
      res.end();
      if (req.url === '/cancel') { if (calls.has(token)) calls.get(token).cancel(); calls.delete(token); return; }
      if (method === 'sceneFacts') {
        if (payload.action === 'facts') seen.facts.push({at:performance.now(), body:payload.body});
        else { assert.deepEqual(payload.body, {v:1}); seen.checked = performance.now(); }
        reply({returnValue:true, reply:payload.action === 'facts' ? {...about, cards:[], clues:[], research:'done'} : about});
        return;
      }
      if (method === 'open') seen.open.push(payload.frames); else seen[method]++;
      calls.set(token, service.call(method, payload, reply));
    });
  });
  const port = await listen(bus), own = await relayPorts(1), page = await launch({loopback:[port, ...own], opaque:true});
  try {
    await page.open(path.join(__dirname, 'scene-frames.html'));
    await page.waitFor('window.__ready');
    await page.evaluate(`__connect('http://127.0.0.1:${port}')`);
    poolOf.push(own[0]);
    await page.evaluate(`__start(${JSON.stringify(origin.url)}, ${JSON.stringify(mac)}, ${keep}, ${from})`);
    const answers = [], state = () => page.evaluate('__state()');
    async function ask(time) {
      await page.waitFor(`__reached(${time})`, 45000);
      const had = seen.facts.length, ranges = origin.log.ranges.length;
      await page.key(UP);
      await page.evaluate('App.focus.set(document.querySelector(\'[data-key="p-facts"]\'))');
      await page.key(OK);
      for (let i = 0; i < 100 && seen.facts.length === had; i++) await sleep(50);
      assert.equal(seen.facts.length, had + 1, 'one request');
      const {body, at} = seen.facts[had], now = await state();
      assert.equal(now.paused, true);
      parseRequest(body);
      assert.deepEqual(Object.keys(body.consent).sort(), ['dialogue', 'disclosure', 'frame', 'research']);
      const answer = {time:+now.time.toFixed(4), ms:Math.round(at - seen.checked), number:null};
      if (body.frame) {
        const jpeg = Buffer.from(body.frame.split(',')[1], 'base64');
        answer.number = readNumber(jpeg, 320, 180);
        answer.bytes = jpeg.length;
        assert.equal(answer.number, Math.floor(now.time * FPS + 1e-6), `the picture at ${now.time} s`);
      }
      await sleep(750);
      assert.equal((await state()).panel, 'none');
      assert.equal(/picture couldn't be read/.test((await state()).text), !body.frame);
      assert.equal(origin.log.ranges.length, ranges, 'no question causes an origin request');
      await page.key(BACK);
      await page.waitFor(`!__state().panel && !__state().paused && __state().time > ${now.time}`);
      answers.push(answer);
      return answer;
    }
    // A pause may fall too close to a change of picture, where nothing is the
    // right answer. Then the question is put again a little later, so that a
    // picture can be required each time.
    const clear = [];
    async function askClear(time) {
      for (let again = 0; ; again++) {
        const answer = await ask(time + again * 0.37), shown = answer.time * FPS;
        if (keep && again < 3 && answer.number === null && Math.abs(shown - Math.round(shown)) / FPS < 0.0007) continue;
        clear.push(answer.number);
        return;
      }
    }
    for (const time of [2.3, 5.1, 8.7]) await askClear(from + time);
    const straight = {ranges:origin.log.ranges.length, answers:answers.slice(), log:origin.log.ranges.slice()};
    // Beyond what Chrome has read ahead by now.
    const [seek, after] = from ? [50, 52.3] : [30, 35];
    await page.evaluate(`__v.currentTime = ${seek}`);
    await askClear(after);
    // Withdrawn while it plays.
    await page.evaluate('App.sceneFacts.saveConsent(App.sceneFacts.companion(), {research:true, frame:true, keep:false})');
    const asked = seen.frame;
    const last = await ask(after + 2);
    assert.deepEqual([last.number, seen.frame], [null, asked]);
    const end = await state();
    assert.deepEqual([end.error, page.externalCount()], [null, 0]);
    return {straight, answers, clear, end, seen, log:origin.log.ranges, ranges:origin.log.ranges.length, bytes:origin.log.sent, app:origin.log.ranges.filter(([a, b]) => b - a === 15).length, player:page.loopbackTraffic(own[0]).requests, loaded:service.loaded.some(name => /frame/.test(name))};
  } finally {
    await page.close();
    calls.forEach(call => call.cancel());
    if (output) output.end();
    for (const server of [bus, origin.server]) { server.close(); server.closeAllConnections(); }
  }
}

// The app's own reads of the tracks of a file with its index at the end: box
// headers of 16 bytes, and the box it then reads whole from such a header,
// the index, as "start-end", in order. Chrome never begins one at a box.
function appReads(log) {
  const heads = new Set(log.filter(([a, b]) => b - a === 15 && a > 0).map(([a]) => a));
  return log.filter(([a, b]) => b - a === 15 || heads.has(a)).map(([a, b]) => a + '-' + b).sort();
}
const playback = log => log.length - appReads(log).length;

(async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'velvo-scene-frames-'));
  try {
    const file = clip(folder, 'steady'), on = await viewing(file, true), off = await viewing(file, false);
    console.log('kept ' + JSON.stringify({answers:on.answers, originRequests:on.ranges, playerRequests:on.player, stalls:on.end.stalls, dropped:on.end.dropped}));
    console.log('not kept ' + JSON.stringify({answers:off.answers, originRequests:off.ranges, playerRequests:off.player, stalls:off.end.stalls, dropped:off.end.dropped}));
    assert.deepEqual(on.seen.open, [true]);
    // Each of the four, the one after the seek as well.
    const all = one => assert.ok(one.clear.length === 4 && one.clear.every(number => number !== null), 'a picture each time: ' + one.clear);
    all(on);
    // Not permitted: no wish, no message, and the service has not even loaded it.
    assert.deepEqual([off.seen.open, off.seen.frames, off.seen.frame, off.loaded], [[undefined], 0, 0, false]);
    assert.equal(on.straight.ranges, off.straight.ranges, 'the same origin requests with and without');

    const late = clip(folder, 'late', {seconds:60, output:['-movflags', '0']}), kept = await viewing(late, true, 12), without = await viewing(late, false, 12);
    for (const [name, one] of [['index at the end, kept', kept], ['index at the end, not kept', without]]) {
      console.log(name + ' ' + JSON.stringify({answers:one.answers, originRequests:one.ranges, originBytes:one.bytes, playerRequests:one.player, stalls:one.end.stalls, dropped:one.end.dropped}));
      assert.ok(one.app > 0, 'the app read the tracks through the relay');
    }
    all(kept);
    assert.deepEqual([without.seen.frames, without.seen.frame, without.loaded], [0, 0, false]);
    // The relay has one origin connection, so the app's reads may come before
    // the seek or after it, behind playback: they are compared over the whole
    // viewing, the final index included, as are all the counts. Chrome's own
    // reads are counted before the seek too, but not compared byte for byte,
    // as it may cancel and begin its media again at another byte.
    const counts = one => ({ranges:one.ranges, player:one.player, app:appReads(one.log), playback:playback(one.log), before:playback(one.straight.log)});
    assert.ok(appReads(kept.log).some(range => !range.endsWith('-' + (+range.split('-')[0] + 15))), 'the app read the index');
    assert.deepEqual(counts(kept), counts(without), 'the same origin requests with and without');
    // Around the start at a saved place Chrome drops a picture now and then,
    // with and without.
    assert.ok(kept.end.stalls <= without.end.stalls && kept.end.dropped <= without.end.dropped + 1);
    console.log('Scene picture fixture passed.');
  } finally { fs.rmSync(folder, {recursive:true, force:true}); }
})().catch(error => { console.error(error); process.exitCode = 1; });
