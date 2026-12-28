#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// The way from a fresh Mac to a paired player that gets a clue from Qwen3-VL and
// back again, with the real commands, the real build, the real files and the
// real model. All of it happens in a temporary home with settings, certificates
// and a player of its own, on 127.0.0.1, and is deleted at the end. The files are
// cloned from where the command line says they are, to the one place where the
// service looks for them. They are only read there. Your own home, settings and
// installed files are not touched or looked at. Every program of the service is
// started so that it cannot connect anywhere, and an attempt is a failure.
// Downloads nothing. Prints states, counts and times, never a picture or a key.
//
// interpreter: a folder with bin/python3.12 and lib. packages: its site-packages.
// model: the folder with model.safetensors. picture: a small made-up JPEG of a
// bridge, 64 to 640 pixels each way. Needs a Mac with Apple silicon, Apple's
// command line tools and some 3 GB on the disk, less where files can be cloned.
// Usage: node tools/scene-vision/smoke-qwen.cjs <interpreter> <packages> <model> <picture>
'use strict';
const assert = require('node:assert/strict');
const {execFileSync, spawn, spawnSync} = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {NAME, ADDRESS, CA, LEAF, loopback} = require('../../tests/scene-facts-tls.cjs');
const {create} = require('../../service/scene-facts.js');

const given = process.argv.slice(2);
if (given.length !== 4 || given.some(one => !one || one.startsWith('-'))) { console.error('Usage: node tools/scene-vision/smoke-qwen.cjs <interpreter> <packages> <model> <picture>'); process.exit(1); }
const [interpreter, packages, model, picture] = given.map(one => fs.realpathSync(one)), CLI = path.join(__dirname, '../../companion/scene-facts/cli.js');
const QWEN = 'Qwen3-VL-2B-Instruct 4-bit (MLX)', PLACE = ['Library', 'Application Support', 'Velvo', 'SceneFacts', 'qwen-f0ded0698dd1'];
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velvo-qwen-smoke-'))), settings = path.join(home, 'settings'), runtime = path.join(home, ...PLACE), guard = path.join(home, 'guard.cjs'), tried = path.join(home, 'tried');
const env = {HOME: home, SCENE_FACTS_HOME: settings, PATH: '/usr/bin:/bin', TMPDIR: home}, running = new Set(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const clear = () => { running.forEach(one => one.kill('SIGKILL')); fs.rmSync(home, {recursive: true, force: true, maxRetries: 5}); };
process.once('exit', clear);
for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(name, () => process.exit(1));

const run = (...args) => { const {status, stdout, stderr} = spawnSync(process.execPath, ['-r', guard, CLI, ...args], {env, encoding: 'utf8', input: '', timeout: 300000}); return {status, text: stdout + stderr}; };
const works = (args, expected) => { const {status, text} = run(...args); assert.equal(status, 0, args.join(' ') + ': ' + text); assert.match(text, expected, args.join(' ')); };
const config = () => fs.readFileSync(path.join(settings, 'config.json'), 'utf8');
const refused = (args, expected) => { const before = config(), {status, text} = run(...args); assert.equal(status, 1, args.join(' ')); assert.match(text, expected, args.join(' ')); assert.doesNotMatch(text, /Pairing code|Running\./); assert.equal(config(), before, 'and changes nothing'); };
const until = async (check, what, ms = 60000) => { const from = Date.now(); while (!check()) { assert.ok(Date.now() - from < ms, what); await sleep(20); } };
const alive = pid => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };
// The model that this service has started, if it is running now.
const modelOf = pid => execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,comm='], {encoding: 'utf8'}).split('\n').map(line => line.trim().split(/\s+/)).filter(line => +line[1] === pid && /python3\.12$/.test(line.slice(2).join(' '))).map(line => +line[0])[0];
let step = Date.now();
const done = text => { console.log(text + ' (' + ((Date.now() - step) / 1000).toFixed(1) + ' s)'); step = Date.now(); };

let n = 0;
const client = create(loopback()), frame = 'data:image/jpeg;base64,' + fs.readFileSync(picture).toString('base64');
async function serve(port, ...more) {
  const one = spawn(process.execPath, ['-r', guard, CLI, 'serve', ...more], {env, stdio: ['ignore', 'pipe', 'pipe']}), o = {one, text: ''};
  running.add(one);
  one.once('close', () => { running.delete(one); o.ended = true; });
  for (const stream of [one.stdout, one.stderr]) stream.on('data', part => { o.text += part; });
  o.ready = () => until(() => { assert.ok(!o.ended, o.text); return /Running\./.test(o.text); }, 'serve');
  o.send = (action, over) => { const message = {sender: 'io.github.ftanborn.velvo', isSubscription: true, uniqueToken: 's' + ++n, payload: {action, host: ADDRESS, port, name: NAME, ca: CA.base64, body: {v: 1}, ...over}}; return new Promise(resolve => { message.respond = resolve; client.handle(message); }); };
  o.press = (token, now, consent = {}, picture = true) => o.send('facts', {token, binding: now.binding, body: {v: 1, language: 'en', work: {kind: 'movie', title: 'Spider-Man', altTitles: [], year: 2032, imdbId: null, cut: ''}, scene: {time: 600, duration: 7200},
    consent: {disclosure: now.disclosure.id, frame: picture, dialogue: false, ...(now.disclosure.web ? {research: true, wikidata: true} : {research: null, local: true}), ...consent}, ...(picture ? {frame} : {})}});
  o.stop = async () => { one.kill('SIGTERM'); await until(() => o.ended, 'the end of serve'); assert.doesNotMatch(o.text, /spider|bridge/i); };
  return o;
}

(async () => {
  fs.writeFileSync(guard, `require('node:net').Socket.prototype.connect = () => { require('node:fs').appendFileSync(${JSON.stringify(tried)}, 'x'); throw new Error('reached out'); };\n`);
  fs.writeFileSync(path.join(home, 'cert.pem'), LEAF.cert);
  fs.writeFileSync(path.join(home, 'key.pem'), LEAF.key, {mode: 0o600});
  const probe = net.createServer(), port = await new Promise(resolve => probe.listen(0, '127.0.0.1', () => { const at = probe.address().port; probe.close(() => resolve(at)); }));
  works(['init', '--host', '127.0.0.1', '--port', String(port), '--name', NAME, '--cert', path.join(home, 'cert.pem'), '--key', path.join(home, 'key.pem')], /Saved in/);
  works(['status'], /Notes: 0 titles\nWeb research: off\nPicture clues: off\nPaired/);
  refused(['local', 'qwen', 'on'], /local build/);
  works(['local', 'build'], /Built and checked/);
  refused(['local', 'qwen', 'on'], /not the ones that are pinned/);
  done('set up and built. Without its files it cannot be chosen');

  fs.mkdirSync(path.join(runtime, 'interpreter', 'bin'), {recursive: true, mode: 0o700});
  for (const [from, to] of [[path.join(interpreter, 'bin', 'python3.12'), 'interpreter/bin/python3.12'], [path.join(interpreter, 'lib'), 'interpreter/lib'], [packages, 'packages'], [model, 'model']]) execFileSync('/bin/cp', ['-Rc', from, path.join(runtime, to)]);
  done('files cloned to their place');
  works(['local', 'qwen', 'check'], /all files are the right ones\. It is off\./);
  works(['local', 'qwen', 'on'], /has no effect until local or wikidata is on/);
  works(['status'], /Picture clues: off\nPicture analyzer: Qwen3-VL is chosen, without effect/);
  works(['local', 'on'], /Local is on/);
  works(['status'], /Picture clues: Qwen3-VL-2B-Instruct 4-bit \(MLX\), on this Mac only[\s\S]*qwen3vl-2b-4bit\.[0-9a-f]{12}, all files checked/);
  done('checked, chosen and shown by status');

  let s = await serve(port, '--pair');
  await s.ready();
  const pair = await s.send('pair', {body: {v: 1, code: /player: (\d{8})/.exec(s.text)[1]}});
  assert.ok(pair.returnValue);
  const {token} = pair.reply, first = pair.reply;
  assert.deepEqual([first.disclosure.analysis, first.disclosure.local, /:qwen3vl-2b-4bit\.[0-9a-f]{12}$/.test(first.disclosure.id)], [QWEN, true, true]);
  done('serving and paired over TLS');
  const {reply} = await s.press(token, first);
  assert.deepEqual([reply.research, reply.vision, reply.clues, reply.cards], ['local', 'done', [{id: 'bridge', from: 'vision'}], []]);
  done('Spider-Man, no notes: a bridge, and no card');
  assert.equal((await s.press(token, first, {disclosure: first.disclosure.id.replace(/qwen3vl.*/, 'vision')})).reply.vision, 'consent');
  const during = s.press(token, first);
  let pid;
  await until(() => (pid = modelOf(s.one.pid)), 'the model');
  works(['local', 'qwen', 'off'], /Apple Vision looks/);
  assert.equal((await during).reason, 'changed');
  await until(() => !alive(pid), 'the end of the model', 3000);
  assert.deepEqual([(await s.send('status', {token})).reason, (await s.press(token, first)).reason], ['changed', 'changed']);
  await s.stop();
  done('turned off during a look: no answer, the model is gone, and the old permission counts for nothing');

  s = await serve(port);
  await s.ready();
  const back = (await s.send('status', {token})).reply;
  assert.deepEqual([back.disclosure.analysis, back.disclosure.id === first.disclosure.id], ['Apple Vision', false]);
  assert.equal((await s.press(token, back, {disclosure: first.disclosure.id})).reply.vision, 'consent');
  await s.stop();
  done('back to Apple Vision, for the same player and with a permission of its own');

  works(['local', 'off'], /Local is off/);
  works(['wikidata', 'on'], /www\.wikidata\.org/);
  works(['local', 'qwen', 'on'], /is on\. Restart/);
  s = await serve(port);
  await s.ready();
  const web = (await s.send('status', {token})).reply;
  assert.deepEqual([web.disclosure.web, web.disclosure.analysis], ['Wikidata', QWEN]);
  const both = (await s.press(token, web)).reply, title = (await s.press(token, web, {}, false)).reply;
  assert.deepEqual([both.research, both.vision, both.clues[0].id, both.cards], ['identity', 'done', 'bridge', []]);
  assert.deepEqual([title.research, title.vision, title.clues], ['identity', 'declined', []]);
  const removed = s.press(token, web);
  await until(() => (pid = modelOf(s.one.pid)), 'the model');
  works(['revoke', 'all'], /1 removed/);
  assert.equal((await removed).reason, 'unauthorized');
  await until(() => !alive(pid), 'the end of the model', 3000);
  await s.stop();
  done('with Wikidata: the title is not sent, the picture is looked at only if permitted, and a removed player gets nothing');

  // Turned off while "serve" is still checking the files.
  s = await serve(port, '--pair');
  await until(() => /Checking the files/.test(s.text), 'the check');
  works(['local', 'qwen', 'off'], /Apple Vision looks/);
  await until(() => s.ended, 'the end of serve');
  assert.deepEqual([s.one.exitCode, /Pairing code|Running\./.test(s.text), /not checked for the settings|changed meanwhile/.test(s.text)], [1, false, true], s.text);
  done('turned off during the start: it never serves');

  works(['local', 'qwen', 'on'], /is on\. Restart/);
  fs.appendFileSync(path.join(runtime, 'model', 'config.json'), '\n');
  refused(['serve'], /not the ones that are pinned/);
  refused(['status'], /not the ones that are pinned/);
  fs.rmSync(runtime, {recursive: true});
  works(['local', 'qwen', 'off'], /Apple Vision looks/);
  works(['wikidata', 'off'], /wikidata is off/);
  works(['status'], /Web research: off\nPicture clues: off\nPaired players: 0/);
  done('with a changed file nothing starts, and the way back needs none of them');

  assert.equal(fs.existsSync(tried), false, 'nothing tried to connect anywhere');
  assert.deepEqual(fs.readdirSync(settings).sort(), ['clients.json', 'config.json', 'notes', 'vision']);
  assert.deepEqual([fs.readdirSync(path.join(settings, 'notes')), fs.readdirSync(path.join(settings, 'vision'))], [[], ['velvo-vision']]);
  assert.doesNotMatch(config() + fs.readFileSync(path.join(settings, 'clients.json'), 'utf8'), /spider|bridge|jpeg/i);
  console.log('Passed. Nothing tried to connect, and no picture or title was kept.');
})().catch(error => { console.error(error); process.exitCode = 1; clear(); });
