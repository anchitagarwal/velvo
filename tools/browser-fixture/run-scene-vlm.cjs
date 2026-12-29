#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline end-to-end check of the other analyzer for a paused picture, the real
// Qwen3-VL in its sandbox, in headless Chrome. The whole app plays a clip from a
// loopback origin through the real relay, is paired with the real Mac service
// over verified TLS on 127.0.0.1, and the viewer opens Scene facts with the
// remote. Without a single note: what is seen in two clips that show the same
// things in another order, in English and Turkish, alone and with a made-up
// Wikidata. Then a clip that shows only text, video that may not be kept, Back
// during a look, permission for Apple Vision, a service that is killed, and the
// runner outside its sandbox. Prints ids, counts, times and memory only.
//
// Downloads nothing. It needs Chrome, ffmpeg, Apple's command line tools and what
// vlm/pins.json names, all given on the command line:
// interpreter: the folder Python was unpacked to. lab: a folder with vlm/ (the
// model), venv-vlm/lib/python3.12/site-packages, forward.mp4 and reverse.mp4 (16 s,
// a bridge, a cat and a tower at 2.28, 5.25 and 9.26 s, and in reverse a tower, the
// cat and the bridge), pics/bridge.bridge.jpg and pics/none.text-order.jpg. Nothing
// is written there. No picture is kept, unless --screenshots names a folder: then
// the panel is saved there as it looks, with the picture of the clip behind it.
// Usage: node tools/browser-fixture/run-scene-vlm.cjs <interpreter> <lab> [--screenshots <directory>]
'use strict';
const assert = require('node:assert/strict');
const child = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
// Each start of the model is counted, and each job write to its stdin is counted
// so cancellation tests can synchronize on an actually in-flight frame.
// measured: through a program that tells how much memory it took.
const spawned = [], plainSpawn = child.spawn;
let measured = false, stdinWrites = 0;
child.spawn = (file, args, options) => {
  if (file !== '/usr/bin/sandbox-exec') return plainSpawn(file, args, options);
  const one = measured ? plainSpawn('/usr/bin/time', ['-l', file, ...args], {...options, stdio: ['pipe', 'pipe', 'pipe']}) : plainSpawn(file, args, options);
  const plainWrite = one.stdin.write.bind(one.stdin);
  one.stdin.write = (...writeArgs) => { stdinWrites++; return plainWrite(...writeArgs); };
  spawned.push({pid: one.pid, args, one});
  return one;
};
const root = '../../companion/scene-facts/';
const {openVlm, PROFILE, NAME: QWEN} = require(root + 'vlm.js');
const {build, programIn, createVision} = require(root + 'vision.js');
const {createService} = require(root + 'service.js');
const {createServer, createPairing} = require(root + 'server.js');
const {createTransport} = require(root + 'transport.js');
const {createWikidata} = require(root + 'wikidata.js');
const {parseRequest} = require(root + 'contract.js');
const config = require(root + 'config.js');
const {launch, sleep} = require('./cdp.cjs');
const {listen, relayPorts, poolOf} = require('./clips.cjs');
const {USAGE, options, begun, pidFrom} = require('./scene-vlm-child.cjs');
const {loadService} = require('../../tests/luna-fixture.cjs');
const {fakeRequest} = require('../../tests/scene-facts-fixture.cjs');
const {wikidata, film, item, place, all, AT, BRIDGE} = require('../../tests/scene-wikidata-fixture.cjs');
const {NAME, ADDRESS, CA, LEAF, loopback} = require('../../tests/scene-facts-tls.cjs');
const {create} = require('../../service/scene-facts.js');

const OK = 13, UP = 38, BACK = 461, TIMES = [2.28, 5.25, 9.26];
const chosen = options(process.argv.slice(2));
if (!chosen) { console.error(USAGE); process.exit(1); }
const {orphan, interpreter, lab, shots} = chosen;
const shot = async (page, name) => { if (shots) await page.screenshot(path.join(shots, name + '.png')); };
const alive = pid => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };
const dead = async pid => { const from = performance.now(); while (alive(pid) && performance.now() - from < 2000) await sleep(5); if (alive(pid)) { process.kill(pid, 'SIGKILL'); assert.fail('the model was still running'); } return Math.round(performance.now() - from); };
const median = list => list.slice().sort((a, b) => a - b)[list.length >> 1];
const open = home => { const file = programIn(home); return openVlm({interpreter, packages: path.join(lab, 'venv-vlm/lib/python3.12/site-packages'), model: path.join(lab, 'vlm'),
  still: createVision({file, sha: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}).still}); };
const pictureOf = name => fs.readFileSync(path.join(lab, 'pics', name)).toString('base64');

// The service in a process of its own, which is then killed. It says the number
// of the model, or nothing at all and ends.
if (orphan) (async () => {
  const vlm = await open(chosen.home);
  console.log((await begun(spawned, 0, vlm.look({frame: pictureOf('bridge.bridge.jpg')}))).pid);
})().catch(() => process.exit(1));

async function serve(file) {
  const log = {requests: 0}, size = fs.statSync(file).size, server = http.createServer((req, res) => {
    if (req.url === '/movie') { res.writeHead(302, {Location: '/media'}).end(); return; }
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range), end = b ? +b : size - 1;
    log.requests++;
    res.writeHead(206, {'Content-Range': `bytes ${a}-${end}/${size}`, 'Content-Length': end - a + 1, ETag: '"clip"'});
    const stream = fs.createReadStream(file, {start: +a, end});
    stream.pipe(res);
    res.on('close', () => stream.destroy());
  });
  return {server, log, url: 'http://127.0.0.1:' + await listen(server) + '/movie'};
}

const TOWER = 'Q990000205', SECOND = 'Q990000206';
const WORLD = twins => [film({P915: all(AT.town, AT.bridge, TOWER, ...(twins ? [SECOND] : []))}), item('Q12518', 'tower', {P279: 'Q811979'}), place(TOWER, {en: 'Barra Tower', tr: 'Barra Kulesi'}, 'Q12518'), ...(twins ? [place(SECOND, {en: 'Old Bridge', tr: 'Eski Köprü'}, BRIDGE)] : [])];

// One viewing: pairs, plays, and asks at each time. wants: what should be seen.
async function viewing({name, file, vlm, home, lang = 'en', keep = true, web = null, times = TIMES, wants, after}) {
  const origin = await serve(file), relay = loadService(), calls = new Map(), messages = new Map(), facts = [], took = [], logs = [];
  const store = config.open(fs.mkdtempSync(path.join(home, 'store-')));
  store.init({host: '127.0.0.1', port: 8765, name: NAME, cert: path.join(home, 'cert.pem'), key: path.join(home, 'key.pem')});
  const world = web && fakeRequest(wikidata(web).answer), pairing = createPairing();
  const service = createService({instance: '0a1b2c3d', vision: vlm, wikidata: web && createWikidata({exchange: createTransport(world.request)})});
  const mac = createServer({host: '127.0.0.1', port: 0, name: NAME, tls: LEAF, store, service, pairing, log: text => logs.push(text)}), {port: at} = await mac.listen(), client = create(loopback());
  let output = null, n = 0, page = null;
  const bus = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.url === '/events') { output = res; res.flushHeaders(); return; }
    let body = '';
    req.on('data', part => { body += part; }).on('end', () => {
      const {token, method, payload} = JSON.parse(body), reply = value => output.write(JSON.stringify({token, reply: value}) + '\n');
      res.end();
      if (req.url === '/cancel') {
        if (calls.has(token)) calls.get(token).cancel();
        if (messages.has(token)) client.cancel(messages.get(token));
        calls.delete(token); messages.delete(token);
        return;
      }
      if (method !== 'sceneFacts') { calls.set(token, relay.call(method, payload, reply)); return; }
      const from = performance.now(), asked = payload.action === 'facts';
      if (asked) facts.push(payload.body);
      const message = {sender: 'io.github.ftanborn.velvo', isSubscription: true, uniqueToken: 'm' + ++n, payload, respond: result => { if (asked) took.push(Math.round(performance.now() - from)); reply(result); }};
      messages.set(token, message);
      client.handle(message);
    });
  });
  try {
    const port = await listen(bus), own = await relayPorts(1);
    page = await launch({loopback: [port, ...own], opaque: true});
    await page.open(path.join(__dirname, 'scene-frames.html'));
    await page.waitFor('window.__ready');
    await page.evaluate(`__connect('http://127.0.0.1:${port}')`);
    await page.evaluate(`App.lang = '${lang}'`);
    assert.equal(await page.evaluate(`new Promise(function (done) { App.sceneFacts.pair(${JSON.stringify({address: ADDRESS + ':' + at, name: NAME, ca: CA.base64, code: pairing.start()})}, done); })`), null, 'paired');
    assert.equal(await page.evaluate('App.sceneFacts.consent(App.sceneFacts.companion())'), null, 'pairing permits nothing');
    poolOf.push(own[0]);
    await page.evaluate(`__start(${JSON.stringify(origin.url)}, App.sceneFacts.companion(), ${keep}, 0)`);
    const state = () => page.evaluate('__state()'), focus = () => page.evaluate('document.activeElement.getAttribute("data-key")'), answers = [];
    // Returns how many requests playing alone had made by then.
    async function press(time) {
      await page.waitFor(`__reached(${time})`, 30000);
      const {requests} = origin.log;
      await page.key(UP);
      await page.evaluate('App.focus.set(document.querySelector(\'[data-key="p-facts"]\'))');
      await page.key(OK);
      return requests;
    }
    async function close(from) {
      await page.key(BACK);
      await page.waitFor(`!__state().panel && !__state().paused && __state().time > ${from}`);
    }
    for (const [i, time] of times.entries()) {
      const runs = spawned.length, had = facts.length, requests = await press(time);
      await page.waitFor('/^(?:none|results)$/.test(__state().panel)', keep ? 50000 : 20000);
      const now = await state(), body = facts[had], seen = await page.evaluate('(function () { var n = document.querySelector(".fp-seen"); return n && n.textContent; }())'), cards = [], landed = await focus();
      assert.equal(facts.length, had + 1, 'one request');
      assert.equal(now.paused, true);
      parseRequest(body);
      assert.deepEqual([body.consent.disclosure, !!body.consent.local, !!body.consent.wikidata, !!body.frame], [service.disclosure.id, !web, !!web, keep]);
      // Each viewing ends with mac.close(), which kills the worker: its first
      // picture starts one, and the others find it warm. None without a picture.
      assert.equal(spawned.length - runs, keep && i === 0 ? 1 : 0, 'the model starts once per viewing and never without a picture');
      const want = wants[i], words = {bridge: ['Bridge', 'Köprü'], tower: ['Tower', 'Kule']}, en = lang === 'en';
      if (want) {
        assert.ok(seen && seen.includes((en ? 'not a fact: ' : 'bilgi değil: ') + words[want][en ? 0 : 1] + (en ? 'It may be wrong' : 'Yanlış olabilir')), `${name} ${time}: ${want} is shown`);
        assert.ok(await page.evaluate('(function () { var r = document.querySelector(".fp-seen").getBoundingClientRect(), b = document.querySelector(".fp-body").getBoundingClientRect(); return r.height > 60 && r.top >= b.top && r.bottom <= b.bottom; }())'), 'and in view');
      } else assert.equal(seen, null, `${name} ${time}: nothing is claimed`);
      if (keep) assert.ok(now.text.includes(QWEN) && !/Apple/.test(now.text), 'names what looked');
      else assert.match(now.text, /picture couldn't be read/);
      // None of it is a fact of the scene. What there is lies behind a row each.
      assert.deepEqual([now.panel, await page.evaluate('document.querySelectorAll(".fp-card").length')], ['none', 0]);
      for (const view of ['possible', 'title']) {
        if (!await page.evaluate(`!!document.querySelector('[data-key="facts-${view}"]')`)) continue;
        await sleep(750);
        await page.evaluate(`App.focus.set(document.querySelector('[data-key="facts-${view}"]'))`);
        await page.key(OK);
        cards.push(...await page.evaluate('Array.prototype.map.call(document.querySelectorAll(".fp-card"), function (n) { return n.querySelector(".fp-value").textContent + (n.classList.contains("related") ? " related" : " title"); })'));
        await page.key(BACK);
      }
      const related = cards.filter(card => / related$/.test(card)), twins = web && web.some(one => one.labels.en.value === 'Old Bridge');
      if (!web) assert.deepEqual(cards, []); else {
        assert.equal(cards.length, twins ? 4 : 3);
        assert.equal(related.length, want && !(twins && want === 'bridge') ? 1 : 0, `${name} ${time}: ${related}`);
        if (related.length) assert.match(related[0], want === 'bridge' ? /^Verrin/ : /^Barra/);
      }
      assert.equal(landed, related.length ? 'facts-possible' : cards.length ? 'facts-title' : 'facts-close');
      assert.deepEqual(await page.evaluate('Array.prototype.filter.call(document.querySelectorAll(".facts-panel *"), function (n) { var r = n.getBoundingClientRect(); return r.width && !n.closest("svg") && (r.left < 1140 || r.right > 1920); }).length'), 0, 'nothing runs out of the panel');
      await shot(page, `${name}-${i + 1}`);
      assert.equal(origin.log.requests, requests, 'no question causes an origin request');
      answers.push(want || '-');
      await sleep(750); // a key sooner than that was meant for what was there before
      await close(now.time);
    }
    if (after) await after({page, press, close, state, focus, facts});
    const end = await state();
    assert.deepEqual([end.error, page.externalCount()], [null, 0]);
    assert.doesNotMatch(logs.join(), /bridge|tower|Harbor|qwen/i);
    if (world) assert.doesNotMatch(world.calls.map(call => call.path).join(), /bridge|tower|vision|qwen|jpeg/i);
    // The first look of a viewing starts the worker, the others find it warm.
    // Presses in after() are not counted.
    const looks = took.slice(0, times.length);
    console.log(name + ' ' + JSON.stringify({seen: answers, coldMs: looks[0], warmMs: looks.slice(1), stalls: end.stalls, originRequests: origin.log.requests, external: page.externalCount()}));
    return {took: looks, requests: origin.log.requests};
  } finally {
    if (page) await page.close();
    calls.forEach(call => call.cancel());
    if (output) output.end();
    for (const server of [bus, origin.server]) { server.close(); server.closeAllConnections(); }
    await mac.close();
  }
}

if (!orphan) (async () => {
  if (shots) fs.mkdirSync(shots, {recursive: true});
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velvo-scene-vlm-')));
  let service = null;
  try {
    fs.writeFileSync(path.join(home, 'cert.pem'), LEAF.cert);
    fs.writeFileSync(path.join(home, 'key.pem'), LEAF.key, {mode: 0o600});
    await build(home);
    let from = performance.now();
    const vlm = await open(home);
    console.log(`checked against the pins in ${Math.round(performance.now() - from)} ms: ${vlm.analyzer.id}`);

    // By itself first: cold and warm time, memory, and what it does outside its sandbox.
    const frame = pictureOf('bridge.bridge.jpg');
    measured = true;
    from = performance.now();
    const looking = vlm.look({frame});
    const first = await begun(spawned, 0, looking), firstClosed = new Promise(resolve => first.one.once('close', resolve));
    let told = '';
    first.one.stderr.on('data', part => { told += part; });
    assert.deepEqual(await looking, ['bridge']);
    const cold = Math.round(performance.now() - from);
    const warmFrom = performance.now();
    assert.deepEqual(await vlm.look({frame}), ['bridge']);
    const warm = Math.round(performance.now() - warmFrom);
    assert.equal(spawned.length, 1, 'second picture reuses the warm worker');
    // End the measured worker with the end of its input, so that /usr/bin/time
    // prints what it took, and read all of that before going on.
    first.one.stdin.end();
    await dead(first.pid);
    await firstClosed;
    await vlm.close();
    measured = false;
    const mib = name => Math.round(+new RegExp('(\\d+)\\s+' + name).exec(told)[1] / 1024 ** 2);
    console.log('one picture ' + JSON.stringify({coldMs: cold, warmMs: warm, maxResidentMiB: mib('maximum resident set size'), peakFootprintMiB: mib('peak memory footprint')}));
    const {args} = first, bare = args.slice(args.indexOf(PROFILE) + 1);
    const probeBytes = Buffer.from(frame, 'base64'), probeHead = Buffer.alloc(24);
    Buffer.from('VLM1', 'ascii').copy(probeHead, 0);
    crypto.randomBytes(16).copy(probeHead, 4);
    probeHead.writeUInt32BE(probeBytes.length, 20);
    const loose = child.spawnSync(bare[0], bare.slice(1), {input: Buffer.concat([probeHead, probeBytes]), env: {HOME: '/var/empty', TMPDIR: '/var/empty'}, cwd: '/', timeout: 20000, killSignal: 'SIGKILL'});
    assert.deepEqual([loose.status, loose.stdout.length], [1, 0], 'without the sandbox it refuses to look');

    const forward = path.join(lab, 'forward.mp4'), reverse = path.join(lab, 'reverse.mp4'), base = {vlm, home}, all = [], colds = [], warms = [], add = ({took}) => { colds.push(took[0]); warms.push(...took.slice(1)); all.push(...took); };
    const kept = await viewing({...base, name: 'local-forward-en', file: forward, wants: ['bridge', null, 'tower'], async after({page, press, close, state, focus, facts}) {
      // Back while the warm model is actively processing an in-flight frame.
      const runs = spawned.length, writesBefore = stdinWrites;
      assert.equal(runs, 2, 'one cold worker reused across all three looks');
      const {pid} = spawned.at(-1);
      assert.ok(alive(pid));
      await press(11);
      const deadline = performance.now() + 20000;
      while (stdinWrites === writesBefore && performance.now() < deadline) await sleep(10);
      assert.ok(stdinWrites > writesBefore, 'the frame reached the warm worker stdin');
      const {time} = await state();
      assert.ok(alive(pid));
      from = performance.now();
      await close(time);
      const ms = await dead(pid);
      console.log(`Back during a look: the panel is gone, playing goes on, and the model with it (${Math.round(performance.now() - from)} ms, ${ms} of them waited)`);
      // What was permitted for Apple Vision counts for nothing here.
      await page.evaluate('App.prefs.sceneFacts.id = "0a1b2c3d:vision"');
      const asked = facts.length;
      await press(12);
      await page.waitFor('__state().panel === "consent"');
      assert.ok((await state()).text.includes(QWEN));
      assert.deepEqual([facts.length, spawned.length, await focus(), await page.evaluate('document.activeElement.getAttribute("aria-checked")')], [asked, runs, 'facts-frame', 'false']);
      await shot(page, 'local-consent-en');
      await sleep(750);
      await close((await state()).time);
    }});
    add(kept);
    add(await viewing({...base, name: 'local-reverse-tr', file: reverse, lang: 'tr', wants: ['tower', null, 'bridge']}));
    add(await viewing({...base, name: 'wikidata-forward-en', file: forward, web: WORLD(false), wants: ['bridge', null, 'tower']}));
    add(await viewing({...base, name: 'wikidata-two-bridges-reverse-tr', file: reverse, lang: 'tr', web: WORLD(true), wants: ['tower', null, 'bridge']}));

    const text = path.join(home, 'text.mp4');
    child.execFileSync('ffmpeg', ['-v', 'error', '-loop', '1', '-framerate', '24', '-t', '10', '-i', path.join(lab, 'pics/none.text-order.jpg'), '-f', 'lavfi', '-t', '10', '-i', 'anullsrc=r=48000:cl=stereo', '-vf', 'scale=1280:720', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '48', '-c:a', 'aac', '-movflags', '+faststart', text], {stdio: ['ignore', 'ignore', 'inherit'], timeout: 60000, killSignal: 'SIGKILL'});
    add(await viewing({...base, name: 'text-only-en', file: text, times: [2.28], wants: [null]}));
    const without = await viewing({...base, name: 'not-kept-en', file: forward, keep: false, wants: [null, null, null]});
    assert.equal(kept.requests, without.requests, 'the same origin requests with and without');

    service = plainSpawn(process.execPath, [__filename, '--orphan', interpreter, lab, home], {stdio: ['ignore', 'pipe', 'inherit']});
    const pid = await pidFrom(service);
    await sleep(1500);
    assert.ok(alive(pid));
    service.kill('SIGKILL');
    console.log(`service killed: the model ended after ${await dead(pid)} ms`);
    for (const one of spawned) await dead(one.pid);
    console.log(`Scene picture check with ${QWEN} passed. ${all.length} looks, median ${median(all)} ms, slowest ${Math.max(...all)} ms from the request to the answer; cold median ${median(colds)} ms, warm median ${median(warms)} ms. ${shots ? 'Screenshots: ' + shots : 'No picture was kept.'}`);
  } finally {
    // Whatever went wrong, nothing that was started here goes on. A model whose
    // service is gone ends by itself.
    if (service) service.kill('SIGKILL');
    spawned.forEach(({one}) => one.kill('SIGKILL'));
    fs.rmSync(home, {recursive: true, force: true});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
