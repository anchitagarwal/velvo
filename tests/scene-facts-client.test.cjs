'use strict';
// The TV's own service against real TLS servers on this machine: the
// production client with throwaway certificates. Only the private address it
// was given leads here.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { create, read } = require('../service/scene-facts.js');
const { NAME, ADDRESS, CA, LEAF, authority, issue, loopback } = require('./scene-facts-tls.cjs');
const { fakeRequest, brave, PAGES, facts, JPEG } = require('./scene-facts-fixture.cjs');
const root = '../companion/scene-facts/';
const { createTransport } = require(root + 'transport.js');
const { SEARCH } = require(root + 'providers.js');
const { createService } = require(root + 'service.js');
const { createServer, createPairing } = require(root + 'server.js');
const config = require(root + 'config.js');

const APP = 'io.github.ftanborn.velvo', TOKEN = 'T'.repeat(43), INSTANCE = '0a1b2c3d';
const until = async check => { for (let i = 0; i < 400 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(check()); };
const payload = (port, over) => ({ action: 'facts', host: ADDRESS, port, name: NAME, ca: CA.base64, token: TOKEN, binding: INSTANCE + ':brave', body: facts(), ...over });
const checking = (port, over) => ({ action: 'status', host: ADDRESS, port, name: NAME, ca: CA.base64, token: TOKEN, body: { v: 1 }, ...over });
const pairing = (port, over) => ({ action: 'pair', host: ADDRESS, port, name: NAME, ca: CA.base64, body: { v: 1, code: '12345678' }, ...over });

let tokens = 0;
// One subscription. answers holds everything it was told.
function subscribe(client, given, over) {
  const answers = [], message = { sender: APP, isSubscription: true, uniqueToken: 'u' + ++tokens, payload: given, respond: answer => { answers.push(answer); }, ...over };
  client.handle(message);
  return { answers, message, done: async () => { await until(() => answers.length); return answers[0]; } };
}
const ask = (client, given, over) => subscribe(client, given, over).done();

// A TLS server that answers as told and notes what reached it.
async function serve(t, answer, tls = LEAF, module = https) {
  const seen = { requests: 0, bytes: 0, connections: 0, closed: 0, paths: [] };
  const handler = (request, response) => {
    seen.requests++;
    seen.paths.push(request.url);
    request.on('data', chunk => { seen.bytes += chunk.length; });
    response.on('close', () => { seen.closed++; });
    answer(request, response, seen);
  };
  const server = module.createServer({ cert: tls.cert, key: tls.key }, handler);
  server.on('checkContinue', handler);
  server.on('connection', () => { seen.connections++; });
  server.on('tlsClientError', () => {});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return { port: server.address().port, seen };
}
const json = (response, value, status = 200, headers = {}) => { response.writeHead(status, { 'Content-Type': 'application/json', ...headers }); response.end(typeof value === 'string' ? value : JSON.stringify(value)); };

async function mac(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-facts-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const store = config.open(home), codes = createPairing(), net = fakeRequest(() => brave(PAGES)), logs = [];
  store.init({ host: '127.0.0.1', port: 8765, name: NAME, cert: '/x', key: '/x' });
  const service = createService({ instance: INSTANCE, search: { id: 'brave', name: 'Brave Search', run: SEARCH.brave.create({ exchange: createTransport(net.request), key: 'k' }) } });
  const server = createServer({ host: '127.0.0.1', port: 0, name: NAME, tls: LEAF, store, service, pairing: codes, log: text => logs.push(text) }), { port } = await server.listen();
  t.after(() => server.close());
  return { store, codes, service, port, net, logs };
}

test('the TV pairs and asks for facts over verified TLS', async t => {
  const { port, codes, service, store } = await mac(t), seen = [], client = create(loopback(seen));
  const paired = await ask(client, pairing(port, { body: { v: 1, code: codes.start() } }));
  assert.equal(paired.returnValue, true);
  assert.deepEqual([paired.reply.instance, paired.reply.binding, paired.reply.disclosure], [INSTANCE, INSTANCE + ':brave', service.disclosure]);
  const status = await ask(client, checking(port, { token: paired.reply.token }));
  assert.deepEqual(status.reply, { v: 1, instance: INSTANCE, binding: INSTANCE + ':brave', disclosure: service.disclosure, scene: ['past'] });
  const body = facts({ consent: { disclosure: service.disclosure.id, research: true, frame: false, dialogue: false } });
  const one = subscribe(client, payload(port, { token: paired.reply.token, body })), answer = await one.done();
  assert.deepEqual([answer.reply.research, answer.reply.cards.length], ['done', 2]);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(one.answers.length, 1);
  seen.forEach(options => {
    assert.deepEqual([options.host, options.servername, options.rejectUnauthorized, options.agent, options.method], [ADDRESS, NAME, true, false, 'POST']);
    assert.equal(options.checkServerIdentity, undefined, 'the usual check of the name');
  });
  assert.deepEqual(seen.map(options => options.path), ['/v1/pair', '/v1/status', '/v1/facts']);
  assert.equal((await ask(client, pairing(port, { body: { v: 1, code: '00000000' } }))).reason, 'code');
  store.revoke('all');
  assert.equal((await ask(client, checking(port, { token: paired.reply.token }))).reason, 'unauthorized');
  assert.equal((await ask(client, payload(port, { token: paired.reply.token, body }))).reason, 'unauthorized');
});

test('a certificate that is not trusted, not for the name or not valid now ends it before anything is sent', async t => {
  const other = authority('Another CA'), old = { subject: NAME, issuer: CA, names: [NAME] };
  const cases = {
    'another CA': [LEAF, { ca: other.base64 }], 'the public authorities only': [LEAF, { ca: '' }],
    'another name': [LEAF, { name: 'nas.home.arpa' }],
    'expired': [issue({ ...old, to: Date.now() - 1000 })], 'not valid yet': [issue({ ...old, from: Date.now() + 3600000 })],
    'signed by itself': [issue({ subject: NAME, names: [NAME] })], 'the same CA name with another key': [issue({ ...old, issuer: authority() })]
  };
  const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // a setting of the environment changes nothing
  t.after(() => { if (before === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; else process.env.NODE_TLS_REJECT_UNAUTHORIZED = before; });
  for (const [name, [tls, over]] of Object.entries(cases)) {
    const { port, seen } = await serve(t, (request, response) => json(response, { v: 1 }), tls);
    for (const given of [pairing(port, over), checking(port, over), payload(port, over)]) {
      assert.deepEqual(await ask(create(loopback()), given), { returnValue: false, errorText: 'Scene facts unavailable', reason: 'certificate' }, name);
    }
    assert.deepEqual([seen.requests, seen.bytes, seen.connections], [0, 0, 3], name + ': one try each, and no request');
  }
});

test('there is no way back to plain HTTP', async t => {
  const { port, seen } = await serve(t, (request, response) => json(response, { v: 1 }), LEAF, http);
  assert.equal((await ask(create(loopback()), pairing(port))).returnValue, false);
  assert.deepEqual([seen.requests, seen.connections], [0, 1]);
  assert.doesNotMatch(fs.readFileSync('service/scene-facts.js', 'utf8'), /require\('http'\)|http:\/\//);
});

test('a redirect reaches no second endpoint, elsewhere or at the same address', async t => {
  const second = await serve(t, (request, response) => json(response, { v: 1 }));
  for (const status of [301, 302, 303, 307, 308]) {
    let first;
    first = await serve(t, (request, response) => json(response, '', status, { Location: `https://${NAME}:${status === 308 ? first.port : second.port}/v1/facts` }));
    for (const given of [pairing(first.port), checking(first.port), payload(first.port)]) {
      const { returnValue, reason } = await ask(create(loopback()), given);
      assert.deepEqual([returnValue, reason], [false, 'failed'], String(status));
    }
    assert.deepEqual([first.seen.requests, first.seen.bytes], [3, 0], 'the body was held back');
  }
  assert.deepEqual([second.seen.connections, second.seen.requests], [0, 0]);
});

test('titles, lines and pictures leave only after the Mac has accepted the token and the providers', async t => {
  const refused = await serve(t, (request, response) => json(response, { v: 1, error: 'token' }, 401));
  assert.equal((await ask(create(loopback()), payload(refused.port))).reason, 'unauthorized');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual([refused.seen.requests, refused.seen.bytes], [1, 0]);
  // The providers changed after the TV had checked them: the real Mac gets
  // the headers of the request and not a byte of its body.
  const { port, service, store, logs } = await mac(t), sent = [], token = store.addClient(), client = create((options, ...rest) => {
    const outgoing = loopback()(options, ...rest), end = outgoing.end;
    outgoing.end = function (...data) { sent.push(data); return end.apply(this, data); };
    return outgoing;
  });
  assert.equal((await ask(client, checking(port, { token }))).reply.binding, INSTANCE + ':brave');
  service.binding = INSTANCE + '.1:brave';
  sent.length = 0;
  assert.equal((await ask(client, payload(port, { token, body: facts({ consent: { disclosure: INSTANCE + ':brave', research: true, frame: false, dialogue: true }, dialogue: ['A made-up line.'] }) }))).reason, 'changed');
  assert.deepEqual([sent, logs.pop()], [[], 'refused binding']);
  const accepted = await serve(t, (request, response) => { response.writeContinue(); request.on('end', () => json(response, { v: 1 })); });
  assert.equal((await ask(create(loopback()), payload(accepted.port))).returnValue, true);
  assert.equal(accepted.seen.bytes, Buffer.byteLength(JSON.stringify(facts())));
});

test('only this app, a private address and the three known requests are served', async () => {
  let made = 0;
  const client = create(() => { made++; throw new Error('not reached'); }), denied = { returnValue: false, errorText: 'Scene facts request denied', reason: 'failed' };
  const refuse = async (given, over) => assert.deepEqual(await ask(client, given, over), denied, JSON.stringify([over, given]).slice(0, 200));
  await refuse(payload(8765), { sender: 'com.example.other' });
  await refuse(payload(8765), { sender: APP + '.stream' });
  await refuse(payload(8765), { sender: undefined });
  await refuse(payload(8765), { isSubscription: false });
  for (const host of ['8.8.8.8', '127.0.0.1', '0.0.0.0', '169.254.1.1', '172.32.0.1', '192.168.1.256', '192.168.01.2', '3232235796', 'mac.home.arpa', '192.168.1.20@evil.example', '::1', '', null, ['10.0.0.1']]) await refuse(payload(8765, { host }));
  for (const port of [80, 443, 0, 65536, '8765', 8765.5, null]) await refuse(payload(port));
  for (const name of ['', 'localhost', 'MAC.home.arpa', '192.168.1.20', 'a b.example', 'x.example\r\nX: y', '*.example.com', 'x'.repeat(260), null]) await refuse(payload(8765, { name }));
  for (const ca of ['x', CA.cert, CA.key, CA.base64 + 'AAAA', CA.base64.slice(0, -8), LEAF.base64 + CA.base64, null, undefined]) await refuse(payload(8765, { ca }));
  for (const action of ['open', '/v1/facts', 'constructor', '', undefined]) await refuse(payload(8765, { action }));
  for (const token of [undefined, 'x', 'T'.repeat(42) + '\n']) await refuse(payload(8765, { token }));
  await refuse(pairing(8765, { token: TOKEN }));
  for (const binding of [undefined, null, '', 'short', 'x'.repeat(81), 'a1b2c3d4\r\nX: y', 'a b c d e f']) await refuse(payload(8765, { binding }));
  await refuse(pairing(8765, { binding: INSTANCE + ':off' }));
  await refuse(checking(8765, { binding: INSTANCE + ':off' }));
  await refuse(checking(8765, { token: undefined }));
  await refuse(checking(8765, { body: { v: 1, work: {} } }));
  await refuse(checking(8765, { body: facts() }));
  await refuse(pairing(8765, { body: { v: 1, code: '1' } }));
  await refuse(pairing(8765, { body: { v: 1, code: '12345678', url: 'x' } }));
  await refuse(payload(8765, { body: { ...facts(), url: 'https://evil.example' } }));
  await refuse(payload(8765, { body: { ...facts(), v: 2 } }));
  await refuse(payload(8765, { body: { ...facts(), frame: 'x'.repeat(170 * 1024) } }));
  for (const given of [null, undefined, 'x', []]) await refuse(given);
  assert.equal(made, 0);
  // Paths, headers and the way certificates are checked cannot be chosen.
  const { options } = read(payload(8765, { path: '/x', headers: { X: 'y' }, method: 'GET', rejectUnauthorized: false, servername: 'x', checkServerIdentity: 'x' }));
  assert.deepEqual([options.path, options.method, options.rejectUnauthorized, options.servername, options.checkServerIdentity], ['/v1/facts', 'POST', true, NAME, undefined]);
  assert.deepEqual(Object.keys(options.headers).sort(), ['Accept', 'Authorization', 'Content-Length', 'Content-Type', 'Expect', 'Host', 'X-Scene-Binding']);
});

test('an answer that is too large, encoded, of another type or no JSON is refused', async t => {
  const cases = [response => json(response, ' '.repeat(70 * 1024) + '{"v":1}'), response => json(response, 'x'), response => json(response, '[]'), response => json(response, { v: 2 }),
    response => json(response, { v: 1 }, 200, { 'Content-Type': 'text/html' }), response => json(response, { v: 1 }, 200, { 'Content-Encoding': 'gzip' }), response => json(response, { v: 1 }, 500),
    response => json(response, { v: 1 }, 201)];
  for (const answer of cases) {
    const { port } = await serve(t, (request, response) => answer(response));
    assert.equal((await ask(create(loopback()), payload(port))).reason, 'failed');
  }
  const cut = await serve(t, (request, response) => { response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 100 }); response.write('{"v":1'); setTimeout(() => response.destroy(), 10); });
  assert.equal((await ask(create(loopback()), payload(cut.port))).returnValue, false);
  const busy = await serve(t, (request, response) => json(response, {}, 429));
  assert.equal((await ask(create(loopback()), payload(busy.port))).reason, 'busy');
  assert.equal((await ask(create(() => https.request({ host: '127.0.0.1', port: 1 })), payload(8765))).reason, 'offline');
});

test('canceling, a newer request and the time limit end the connection, and a stranger cannot', async t => {
  const { port, seen } = await serve(t, (request, response) => { response.writeContinue(); }), client = create(loopback());
  const first = subscribe(client, payload(port));
  await until(() => seen.bytes);
  client.cancel({ sender: APP, uniqueToken: 'someone else' });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(seen.closed, 0);
  client.cancel(first.message);
  await until(() => seen.closed === 1);
  assert.deepEqual(first.answers, [], 'nothing is said after a cancel');
  const second = subscribe(client, payload(port));
  await until(() => seen.requests === 2);
  const third = subscribe(client, payload(port));
  assert.equal((await second.done()).reason, 'busy');
  await until(() => seen.closed === 2 && seen.requests === 3);
  client.cancel(second.message); // its late cancel leaves the newer one alone
  assert.deepEqual([seen.closed, third.answers.length], [2, 0]);
  client.cancel(third.message);
  assert.equal((await ask(create(loopback(), 50), payload(port))).reason, 'timeout');
  await until(() => seen.closed === 4);
  // Canceled while connecting: nothing arrives.
  const early = await serve(t, (request, response) => json(response, { v: 1 })), gone = subscribe(client, payload(early.port));
  client.cancel(gone.message);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual([early.seen.requests, gone.answers], [0, []]);
});

test('the HTTPS bridge extends only consented Qwen picture requests in local and Wikidata modes', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let outgoing;
  const client = create(() => {
    outgoing = Object.assign(new EventEmitter(), { flushHeaders() {}, destroy() { this.destroyed = true; } });
    return outgoing;
  });
  const qwen = (web = false) => {
    const binding = INSTANCE + '.2:' + (web ? 'wikidata:' : '') + 'qwen3vl-2b-4bit.0123456789ab';
    return payload(8765, { binding, body: facts({ frame: JPEG.split(',')[1], consent: {
      disclosure: binding, frame: true, dialogue: false, ...(web ? { wikidata: true, research: true } : { local: true, research: null })
    } }) });
  };
  function reply() {
    const response = Object.assign(new EventEmitter(), { statusCode: 200, headers: { 'content-type': 'application/json' } });
    outgoing.emit('response', response);
    response.emit('data', Buffer.from('{"v":1}'));
    response.emit('end');
  }

  for (const request of [qwen(), qwen(true)]) {
    const pending = subscribe(client, request);
    t.mock.timers.tick(34999);
    assert.deepEqual(pending.answers, []);
    reply();
    assert.deepEqual(pending.answers, [{ returnValue: true, reply: { v: 1 } }]);
  }

  const hung = subscribe(client, qwen());
  t.mock.timers.tick(34999);
  assert.equal(outgoing.destroyed, undefined);
  t.mock.timers.tick(1);
  assert.equal(outgoing.destroyed, true);
  reply();
  assert.deepEqual(hung.answers.map(answer => answer.reason), ['timeout']);

  const canceled = subscribe(client, qwen(true));
  t.mock.timers.tick(25000);
  client.cancel(canceled.message);
  assert.equal(outgoing.destroyed, true);
  reply();
  assert.deepEqual(canceled.answers, []);

  const missing = qwen(), declined = qwen(true);
  delete missing.body.frame;
  declined.body.consent.research = false;
  const apple = qwen();
  apple.binding = apple.body.consent.disclosure = INSTANCE + ':vision';
  for (const request of [checking(8765), pairing(8765), payload(8765), missing, declined, apple]) {
    const pending = subscribe(client, request);
    t.mock.timers.tick(19999);
    assert.deepEqual(pending.answers, []);
    t.mock.timers.tick(1);
    assert.deepEqual(pending.answers.map(answer => answer.reason), ['timeout']);
  }
});

test('the service is registered beside the relay and loaded on its first use only', async () => {
  const methods = {}, loaded = [], calls = [];
  class Service { constructor() { this.activityManager = {}; } register(name, handler, cancel) { methods[name] = { handler, cancel }; } }
  vm.runInNewContext(fs.readFileSync('service/index.js', 'utf8'), {
    require(name) {
      loaded.push(name);
      if (name === 'webos-service') return Service;
      if (name === './package.json') return { name: 'fixture' };
      if (name === './scene-facts') return { handle: message => calls.push(['handle', message]), cancel: message => calls.push(['cancel', message]) };
      if (name === './vod-relay') return { openRelay: async () => { throw new Error('unused'); } };
      return {};
    }
  });
  assert.ok(methods.open && methods.sceneFacts);
  assert.ok(!loaded.includes('./scene-facts'));
  methods.sceneFacts.handler('a');
  methods.sceneFacts.cancel('b');
  assert.deepEqual(calls, [['handle', 'a'], ['cancel', 'b']]);
});
