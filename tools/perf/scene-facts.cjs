#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Times the parts of scene facts that run on this machine: the TV's client and
// the Mac's service over loopback TLS, a new connection each, with made-up
// search answers that arrive at once, and the picture check of the TV on
// synthetic pixels. The time of a real search, the
// home network and the TV is not part of any number.
// Usage: node tools/perf/scene-facts.cjs [repeats]
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {fakeRequest, page, brave, work, facts} = require('../../tests/scene-facts-fixture.cjs');
process.chdir(path.join(__dirname, '../..'));
const {NAME, ADDRESS, CA, LEAF, loopback} = require('../../tests/scene-facts-tls.cjs');
const client = require('../../service/scene-facts.js').create(loopback());
const {loadApp} = require('../../tests/fake-dom.cjs');
const root = '../../companion/scene-facts/';
const {createTransport} = require(root + 'transport.js');
const {createServer, createPairing} = require(root + 'server.js');
const {assemble} = require(root + 'cli.js');
const config = require(root + 'config.js');

const repeats = Math.max(20, +process.argv[2] || 300);
const quantile = (list, q) => list.slice().sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * q))].toFixed(1);
async function time(name, count, run) {
  const taken = [];
  for (let i = 0; i < count; i++) { const from = performance.now(); await run(i); taken.push(performance.now() - from); }
  console.log(`${name.padEnd(46)} median ${quantile(taken, 0.5).padStart(6)} ms   95% ${quantile(taken, 0.95).padStart(6)} ms   n=${count}`);
}

(async () => {
  // Twenty results with five longer snippets each, as large as a search gives.
  const filler = 'The film received wide attention at festivals and was praised for its quiet tone, its cast and its use of natural light. '.repeat(3);
  const net = fakeRequest(call => {
    const name = /"([^"]+)"/.exec(new URL('https://x.invalid' + call.path).searchParams.get('q'))[1];
    return brave(Array.from({length: 20}, (_, i) => page(name + ' (2031 film)', 'https://en.wikipedia.org/wiki/' + i, name + ' is a 2031 film. The film was shot in Aveiro, Portugal.', filler, filler, filler, filler, filler)));
  });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-facts-')), store = config.open(home);
  store.init({host: '127.0.0.1', port: 8765, name: NAME, cert: '/x', key: '/x'});
  store.saveSecret('search', 'made-up-key');
  store.change(all => { all.research.enabled = true; all.dailyCalls = 5000; });
  const {service} = assemble(store, createTransport(net.request));
  let clock = 0; // a minute per request, to stay within the allowed rate
  const server = createServer({host: '127.0.0.1', port: 0, name: NAME, tls: LEAF, store, service, pairing: createPairing(), now: () => { clock += 60000; return clock; }}), {port} = await server.listen();
  const token = store.addClient();
  let last = 0;
  const send = (payload, done) => client.handle({sender: 'io.github.ftanborn.velvo', isSubscription: true, uniqueToken: String(++last), payload: {host: ADDRESS, port, name: NAME, ca: CA.base64, token, ...payload}, respond: done});
  const check = () => new Promise((resolve, reject) => send({action: 'status', body: {v: 1}}, ({reply, reason}) => { if (reply && reply.binding === service.binding) resolve(); else reject(new Error('Unexpected status ' + reason)); }));
  const ask = (title, research = true) => new Promise((resolve, reject) => {
    const body = facts({work: work({title}), consent: {disclosure: service.disclosure.id, research, frame: false, dialogue: false}});
    send({action: 'facts', binding: service.binding, body}, ({reply, reason}) => { if (!reply || research && reply.cards.length !== 1) reject(new Error('Unexpected answer ' + (reason || reply.research))); else resolve(); });
  });
  await ask('Warm Up');
  // All that a press costs when the TV remembers the answer.
  await time('Check of the Mac', repeats, check);
  await time('New title, search answers at once', repeats, async i => { await check(); await ask('Glass Harbor ' + String.fromCharCode(65 + i % 26, 97 + (i / 26 | 0) % 26, 97 + (i / 676 | 0))); });
  await ask('Glass Harbor'); // the many titles above push out older ones
  const made = net.calls.length;
  await time('Same title from the memory of the Mac', repeats, async () => { await check(); await ask('Glass Harbor'); });
  await time('No research allowed', repeats, async () => { await check(); await ask('Glass Harbor', false); });
  if (net.calls.length !== made) throw new Error('The memory of the service was not used as expected.');
  await server.close();
  fs.rmSync(home, {recursive: true, force: true});

  const {A, document} = loadApp({scripts: ['i18n', 'scene-facts']}), pixels = new Uint8ClampedArray(320 * 180 * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set([i / 4 % 256, i % 199, i % 97, 255], i);
  document.createElement = () => ({getContext: () => ({fillRect() {}, drawImage() {}, getImageData: () => ({data: pixels})}), toDataURL: () => 'data:image/jpeg;base64,/9j/'});
  await time('TV code, picture check, pixels only', repeats, () => { if (!A.sceneFacts.frame({}, () => true)) throw new Error('The picture was refused.'); });
  console.log('Synthetic, on this machine. Not a measure of the C3, a home network or a real search.');
})().catch(error => { console.error(error); process.exit(1); });
