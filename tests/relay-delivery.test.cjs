const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const {openRelay} = require('../service/vod-relay');

// Loopback only: a local origin redirects /movie to /signed and serves
// byte ranges. Per range start it can delay the response headers (Infinity
// never answers), answer with another status, or send some bytes and stall.
async function origin(t, data, options = {}) {
  const reads = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/movie') { res.writeHead(302, {Location:'/signed'}).end(); return; }
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
    const start = +a, end = b ? +b : data.length - 1;
    reads.push([start, end]);
    const status = options.status ? options.status(start) : 0;
    const stall = options.stall ? options.stall(start) : 0;
    const send = () => {
      if (status) { res.writeHead(status).end(); return; }
      res.writeHead(206, {'Content-Range':'bytes ' + start + '-' + end + '/' + data.length, 'Content-Length':end - start + 1});
      if (stall) res.write(data.subarray(start, start + stall)); else res.end(data.subarray(start, end + 1));
    };
    const delay = options.delay ? options.delay(start, reads.length) : 0;
    if (delay === Infinity) return;
    if (delay) setTimeout(send, delay); else send();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return {reads, async open(probe = {}) {
    const milestones = [], delivery = {};
    const relay = await openRelay('http://127.0.0.1:' + server.address().port + '/movie', 'video/mp4', null, 'Velvo',
      {fastStart:true, onStartup:name => milestones.push(name), onDelivery:(phase, values) => { delivery[phase] = values; }, ...probe});
    t.after(relay.close);
    relay.milestones = milestones;
    relay.delivery = delivery;
    return relay;
  }};
}

function movie(indexSize, mediaSize) {
  const content = Buffer.alloc(indexSize + 24 + mediaSize);
  for (let i = 0; i < content.length; i++) content[i] = i % 251;
  content.writeUInt32BE(24, 0); content.write('ftyp', 4);
  content.writeUInt32BE(indexSize, 24); content.write('moov', 28);
  content.writeUInt32BE(mediaSize, indexSize + 24); content.write('mdat', indexSize + 28);
  return content;
}

async function read(relay, range, browser = false) {
  const headers = {Range:'bytes=' + range};
  if (browser) headers.Origin = 'null';
  const response = await fetch(relay.url, {headers});
  assert.equal(response.status, 206);
  return Buffer.from(await response.arrayBuffer());
}

const pause = ms => new Promise(r => setTimeout(r, ms));
async function until(check) {
  for (let n = 0; n < 400 && !check(); n++) await pause(5);
  assert.ok(check(), 'condition not reached');
}

// A native read over a raw loopback socket with Connection: close. With
// pauseMs the client reads nothing for that long first, so the relay meets
// backpressure. Resolves with the body length once the relay closes.
function rawRead(relay, range, pauseMs = 0) {
  const {port, pathname} = new URL(relay.url);
  const socket = net.connect(port, '127.0.0.1');
  socket.on('error', () => {});
  if (pauseMs) { socket.pause(); setTimeout(() => socket.resume(), pauseMs); }
  socket.write('GET ' + pathname + ' HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nRange: bytes=' + range + '\r\n\r\n');
  let received = Buffer.alloc(0), length = 0;
  socket.on('data', chunk => {
    if (length) { length += chunk.length; return; }
    received = Buffer.concat([received, chunk]);
    const head = received.indexOf('\r\n\r\n');
    if (head >= 0) length = received.length - head - 4 + 1;
  });
  return new Promise(resolve => socket.on('close', () => resolve(length - 1)));
}

// Older sockets have no errored property: hide it on the relay's
// server-side sockets only, for the rest of this test.
function withoutErrored(t) {
  let proto = net.Socket.prototype, original;
  while (!(original = Object.getOwnPropertyDescriptor(proto, 'errored'))) proto = Object.getPrototypeOf(proto);
  Object.defineProperty(net.Socket.prototype, 'errored', {configurable:true,
    get() { return this.server ? undefined : original.get.call(this); }});
  t.after(() => { delete net.Socket.prototype.errored; });
}

// The fields the service forwards and the app keeps, per phase.
function allowlists() {
  const service = fs.readFileSync('service/index.js', 'utf8'), app = fs.readFileSync('app/js/startup-stats.js', 'utf8');
  const names = text => text.match(/'[A-Za-z]+'/g).map(name => name.slice(1, -1));
  const out = {};
  for (const [phase, field] of [['index', 'relayIndexDelivery'], ['refill', 'relayRefill']]) {
    out[phase] = {service:names(new RegExp(phase + ": \\[([^\\]]*)\\]").exec(service)[1]),
      app:names(new RegExp(phase + ": \\['" + field + "', \\[([^\\]]*)\\]\\]").exec(app)[1])};
  }
  return out;
}
function allowed(phase, values) {
  const list = allowlists()[phase].service;
  Object.keys(values).forEach(name => assert.ok(list.includes(name), phase + ' field ' + name + ' is not forwarded'));
  Object.values(values).forEach(value => assert.ok(Number.isSafeInteger(value) && value >= 0));
}

test('the service and app delivery allowlists match', () => {
  const lists = allowlists();
  for (const phase of ['index', 'refill']) assert.deepEqual(lists[phase].app, lists[phase].service, phase);
  assert.ok(lists.refill.service.includes('windowElapsed') && lists.refill.service.includes('failed'));
  assert.ok(!lists.refill.service.includes('firstByte'));
});

const INDEX = 1024 * 1024, INDEX_END = INDEX + 24;

test('index delivery separates one native read, paced short reads and upstream requests', async t => {
  const data = movie(INDEX, 200000);
  const one = await (await origin(t, data)).open();
  assert.ok((await read(one, '0-' + (INDEX_END - 1))).equals(data.subarray(0, INDEX_END)));
  await until(() => one.delivery.index);
  const single = one.delivery.index;
  allowed('index', single);
  assert.equal(single.reads, 1);
  assert.equal(single.fullHit, 0);
  assert.equal(single.bytes, INDEX_END);
  assert.equal(single.cacheBytes + single.upstreamBytes, INDEX_END);
  // The first 64 KiB came with the opening response; the rest continued it.
  assert.equal(single.cacheBytes, 65536);
  assert.equal(single.requests, 0);
  assert.equal(single.responseWaitMs, 0);
  assert.equal(single.gapMs, 0);
  assert.deepEqual(one.milestones, ['indexServeStart', 'indexDemand', 'indexFillStart', 'indexFilled', 'indexServed']);

  // Eight sequential native reads, 40 ms apart, as a paced decoder would.
  const o = await origin(t, data), paced = await o.open(), step = Math.ceil(INDEX_END / 8);
  // A browser read of the index is counted, never as native demand.
  assert.ok((await read(paced, '0-99', true)).equals(data.subarray(0, 100)));
  for (let start = 0; start < INDEX_END; start += step) {
    const end = Math.min(start + step, INDEX_END) - 1;
    assert.ok((await read(paced, start + '-' + end)).equals(data.subarray(start, end + 1)));
    if (end + 1 < INDEX_END) await pause(40);
  }
  await until(() => paced.delivery.index);
  const split = paced.delivery.index;
  assert.equal(split.reads, 8);
  assert.equal(split.browserReads, 1);
  assert.equal(split.bytes, INDEX_END);
  assert.ok(split.gapMs >= 7 * 35, 'gaps between native reads were not counted: ' + split.gapMs);
  assert.ok(split.maxGapMs >= 35);
  assert.ok(split.durationMs >= split.gapMs);
  // Sequential short reads reuse the opening response without extra origin requests.
  assert.equal(o.reads.length, 1);
  assert.equal(split.requests, 0);
  assert.equal(split.responseWaitMs, 0);
  assert.equal(split.cacheBytes + split.upstreamBytes, INDEX_END);
  assert.ok(split.responseWaitMs <= split.waitMs);
  ['waitMs', 'maxWaitMs', 'drainMs'].forEach(name => assert.ok(Number.isSafeInteger(split[name]), name));

  // When reads are not contiguous, each missing range opens a new origin request
  // and attributes header delay to responseWaitMs.
  const delayed = await origin(t, data, {delay:(start, n) => n > 1 ? 40 : 0}), jumped = await delayed.open();
  await read(jumped, '200000-299999');
  await read(jumped, '0-' + (INDEX_END - 1));
  await until(() => jumped.delivery.index);
  assert.equal(jumped.delivery.index.requests, delayed.reads.length - 1);
  assert.ok(jumped.delivery.index.requests >= 2);
  assert.ok(jumped.delivery.index.responseWaitMs >= 70 && jumped.delivery.index.responseWaitMs <= jumped.delivery.index.waitMs);
});

test('a full index hit reports cached delivery with no upstream requests', async t => {
  const data = movie(INDEX + 4096, 100000), end = INDEX + 4096 + 24, o = await origin(t, data);
  const cold = await o.open();
  await read(cold, '0-');
  cold.close();
  const hit = await o.open();
  assert.equal(hit.cacheHit, true);
  await read(hit, '0-1');
  await pause(30);
  assert.ok((await read(hit, '0-' + (end - 1))).equals(data.subarray(0, end)));
  await until(() => hit.delivery.index);
  const index = hit.delivery.index;
  assert.equal(index.fullHit, 1);
  assert.equal(index.reads, 2);
  // Bytes count every native index byte, the repeated first two included.
  assert.equal(index.bytes, end + 2);
  assert.equal(index.cacheBytes, end + 2);
  assert.equal(index.upstreamBytes, 0);
  assert.equal(index.requests, 0);
  assert.ok(index.gapMs >= 25);
  assert.deepEqual(hit.milestones, ['indexServeStart', 'indexServed']);
});

test('reads of the last index bytes alone never serve the index; sparse, out-of-order and repeated reads do once covered', async t => {
  const data = movie(INDEX, 100000), o = await origin(t, data);
  // Cold: a one-byte probe of the final index byte.
  const cold = await o.open();
  await read(cold, (INDEX_END - 1) + '-' + (INDEX_END - 1));
  await pause(30);
  assert.deepEqual(cold.milestones.filter(name => name.startsWith('indexServe')), ['indexServeStart']);
  assert.equal(cold.delivery.index, undefined);
  // The rest out of order, with repeats: the second half up to the probed
  // byte, the start twice, then a read across the remaining gap.
  const half = INDEX_END >> 1;
  for (const range of [half + '-' + (INDEX_END - 2), '0-999', '0-' + (half - 1001)]) {
    await read(cold, range);
    await pause(10);
    assert.equal(cold.delivery.index, undefined, range);
  }
  await read(cold, '500-' + (half + 10));
  await until(() => cold.delivery.index);
  const index = cold.delivery.index;
  assert.equal(index.reads, 5);
  // Total bytes include every repeat; coverage needed all five reads.
  assert.equal(index.bytes, 1 + (INDEX_END - 1 - half) + 1000 + (half - 1000) + (half + 11 - 500));
  assert.equal(cold.milestones.filter(name => name === 'indexServed').length, 1);
});

test('two final bytes of a full index hit do not serve the index', async t => {
  const data = movie(INDEX + 8192, 100000), end = INDEX + 8192 + 24, o = await origin(t, data);
  const cold = await o.open();
  await read(cold, '0-');
  cold.close();
  const hit = await o.open();
  assert.equal(hit.cacheHit, true);
  await read(hit, (end - 2) + '-' + (end - 1));
  await pause(30);
  assert.equal(hit.delivery.index, undefined);
  assert.deepEqual(hit.milestones, ['indexServeStart']);
});

test('overlapping native reads keep each other\'s waiting time', async t => {
  // Two reads past the opening bytes wait on separate delayed origin
  // responses: 40 ms and 200 ms. The union is the longer wait, not the
  // shorter one that ended first.
  const data = movie(INDEX, 100000);
  const o = await origin(t, data, {delay:start => start === 200000 ? 40 : start === 600000 ? 200 : 0});
  const relay = await o.open();
  await Promise.all([read(relay, '200000-299999'), read(relay, '600000-699999')]);
  await read(relay, '0-' + (INDEX_END - 1));
  await until(() => relay.delivery.index);
  const index = relay.delivery.index;
  assert.equal(index.reads, 3);
  assert.ok(index.requests >= 2);
  assert.ok(index.responseWaitMs >= 180, 'response wait ' + index.responseWaitMs);
  assert.ok(index.waitMs >= index.responseWaitMs);
  assert.ok(index.maxWaitMs >= 180 && index.maxWaitMs <= index.waitMs);
});

test('a native index read canceled in a retry pause stops waiting at once; its late cleanup keeps a later read\'s wait', async t => {
  // The origin rejects 200000 three times with a retryable status: the
  // reused redirect and the fresh one, then a direct retry, which starts a
  // one-second pause. A later read there gets headers only after 800 ms.
  let rejected = 0;
  const data = movie(INDEX, 100000);
  const o = await origin(t, data, {status:start => start === 200000 && ++rejected <= 3 ? 503 : 0,
    delay:start => start === 200000 && rejected > 3 ? 800 : 0});
  const relay = await o.open();
  const first = new AbortController();
  const canceled = fetch(relay.url, {headers:{Range:'bytes=200000-299999'}, signal:first.signal})
    .then(r => r.arrayBuffer()).catch(() => null);
  await until(() => rejected === 3);
  // Cancel during the retry pause, then leave no native read open for 400
  // ms. The pause timer fires 1000 ms after it began, while the next read
  // is still waiting for its delayed headers.
  await pause(50);
  first.abort();
  await canceled;
  await pause(400);
  assert.ok((await read(relay, '200000-' + (INDEX_END - 1))).equals(data.subarray(200000, INDEX_END)));
  assert.ok((await read(relay, '0-199999')).equals(data.subarray(0, 200000)));
  await until(() => relay.delivery.index);
  const index = relay.delivery.index;
  allowed('index', index);
  assert.equal(index.reads, 3);
  assert.ok(index.gapMs >= 380, 'gap ' + index.gapMs);
  // The second read waited its full 800 ms though the canceled read's pause
  // ended in between.
  assert.ok(index.waitMs >= 780 && index.maxWaitMs >= 780, 'wait ' + index.waitMs + ', longest ' + index.maxWaitMs);
  // Waiting needs an open read and a gap has none, so they never overlap.
  assert.ok(index.waitMs + index.gapMs <= index.durationMs + 2,
    'wait ' + index.waitMs + ' + gap ' + index.gapMs + ' > ' + index.durationMs);
});

test('index bytes a native response never finishes are not delivered', async t => {
  // A large cached index sent with one end() to a client that stops
  // reading, then disconnects: backpressure, then a canceled response.
  const size = 12 * 1024 * 1024, end = size + 24, data = movie(size, 100000), o = await origin(t, data);
  const cold = await o.open();
  await read(cold, '0-');
  cold.close();
  const hit = await o.open();
  assert.equal(hit.cacheHit, true);
  const {port, pathname} = new URL(hit.url);
  const socket = net.connect(port, '127.0.0.1');
  socket.on('error', () => {});
  socket.pause();
  socket.write('GET ' + pathname + ' HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=0-' + (end - 1) + '\r\n\r\n');
  await pause(150);
  assert.equal(hit.delivery.index, undefined);
  socket.destroy();
  await pause(50);
  assert.equal(hit.delivery.index, undefined);
  assert.deepEqual(hit.milestones, []);
  // The next complete native read serves the index, counting only its bytes.
  assert.ok((await read(hit, '0-' + (end - 1))).equals(data.subarray(0, end)));
  await until(() => hit.delivery.index);
  assert.equal(hit.delivery.index.reads, 2);
  assert.equal(hit.delivery.index.bytes, end);
  assert.deepEqual(hit.milestones, ['indexServeStart', 'indexServed']);
});

test('without socket.errored, an aborted end is not delivered but a Connection: close read is', async t => {
  const size = 12 * 1024 * 1024, end = size + 24, data = movie(size, 100000), o = await origin(t, data);
  const cold = await o.open();
  await read(cold, '0-');
  cold.close();
  withoutErrored(t);
  const hit = await o.open();
  assert.equal(hit.cacheHit, true);
  // The paused client disconnects while the end() is still pending.
  const {port, pathname} = new URL(hit.url);
  const socket = net.connect(port, '127.0.0.1');
  socket.on('error', () => {});
  socket.pause();
  socket.write('GET ' + pathname + ' HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=0-' + (end - 1) + '\r\n\r\n');
  await pause(150);
  socket.destroy();
  await pause(50);
  assert.equal(hit.delivery.index, undefined);
  assert.deepEqual(hit.milestones, []);
  // A complete read on a connection the relay closes after the response.
  assert.equal(await rawRead(hit, '0-' + (end - 1), 100), end);
  await until(() => hit.delivery.index);
  assert.equal(hit.delivery.index.reads, 2);
  assert.equal(hit.delivery.index.bytes, end);
  assert.deepEqual(hit.milestones, ['indexServeStart', 'indexServed']);
});

test('index requests count a rejected signed redirect and its fresh redirect, not the opening response', async t => {
  // The reused signed redirect at 200000 is rejected once; the fresh
  // redirect for the same range succeeds.
  let rejected = 0;
  const data = movie(INDEX, 100000);
  const o = await origin(t, data, {status:start => start === 200000 && !rejected++ ? 403 : 0});
  const relay = await o.open();
  assert.ok((await read(relay, '200000-299999')).equals(data.subarray(200000, 300000)));
  assert.ok((await read(relay, '0-' + (INDEX_END - 1))).equals(data.subarray(0, INDEX_END)));
  await until(() => relay.delivery.index);
  const index = relay.delivery.index;
  allowed('index', index);
  assert.equal(o.reads.filter(([start]) => start === 200000).length, 2);
  // Every origin range read after the opening one: two for 200000, one
  // directly for the rest of the index, as the signed redirect was dropped.
  assert.equal(index.requests, o.reads.length - 1);
  assert.equal(index.requests, 3);
});

// A 4 MiB prepared range after a small index, as a front-indexed MP4.
async function prepared(t, options, probe = {}, after = 600000) {
  const data = movie(120000, 4 * 1024 * 1024 + after), indexEnd = 120024, o = await origin(t, data, options);
  const relay = await o.open({warmSeconds:0, ...probe});
  await read(relay, '0-' + (indexEnd - 1));
  await until(() => o.reads.length >= 2);
  await pause(100);
  return {data, o, relay, start:indexEnd, end:indexEnd + 4 * 1024 * 1024};
}
const REFILL_AT = 120024 + 4 * 1024 * 1024;
function outcome(refill) {
  return ['complete', 'failed', 'canceled', 'windowElapsed'].filter(name => refill[name] === 1);
}

test('a native response crossing the prepared end reports the refill in the same response', async t => {
  const p = await prepared(t, {delay:start => start === REFILL_AT ? 60 : 0});
  // Force a tick between clock reads. Crossing in one response is one
  // event, so a clock tick cannot manufacture a gap between requests.
  const wall = Date.now;
  let tick = wall();
  t.mock.method(Date, 'now', () => (tick = Math.max(tick + 1, wall())));
  const last = p.end + 99999;
  assert.ok((await read(p.relay, (p.end - 1000) + '-' + last)).equals(p.data.subarray(p.end - 1000, last + 1)));
  await until(() => p.relay.delivery.refill);
  assert.deepEqual(p.relay.milestones.slice(-4), ['preparedEnd', 'refillDemand', 'refillStart', 'refillFirstByte']);
  const refill = p.relay.delivery.refill;
  allowed('refill', refill);
  assert.equal(refill.crossed, 1);
  assert.equal(refill.gapMs, 0);
  assert.equal(refill.bytes, 100000);
  assert.equal(refill.requests, 1);
  assert.deepEqual(outcome(refill), ['complete']);
  // The origin held its headers for 60 ms: the wait is visible as such,
  // measured from the demand.
  assert.ok(refill.responseMs >= 50 && refill.responseMs >= refill.startMs && refill.firstByteMs >= refill.responseMs);
  assert.ok(refill.responseWaitMs >= 50 && refill.waitMs >= refill.responseWaitMs);
  assert.deepEqual(p.o.reads.slice(2), [[p.end, last]]);
});

test('an exact end then a new contiguous request reports the gap; unrelated and browser ranges do not count', async t => {
  const p = await prepared(t);
  assert.ok((await read(p.relay, p.start + '-' + (p.end - 1))).equals(p.data.subarray(p.start, p.end)));
  await until(() => p.relay.milestones.at(-1) === 'preparedEnd');
  // A browser read at the first byte after the range, a native read inside
  // the prepared range and one further on are not the refill.
  await read(p.relay, p.end + '-' + (p.end + 999), true);
  await read(p.relay, (p.end - 2000) + '-' + (p.end - 1));
  await read(p.relay, (p.end + 5000) + '-' + (p.end + 5999));
  assert.equal(p.relay.milestones.at(-1), 'preparedEnd');
  assert.equal(p.relay.delivery.refill, undefined);
  await pause(50);
  assert.ok((await read(p.relay, p.end + '-' + (p.end + 49999))).equals(p.data.subarray(p.end, p.end + 50000)));
  await until(() => p.relay.delivery.refill);
  assert.deepEqual(p.relay.milestones.slice(-4), ['preparedEnd', 'refillDemand', 'refillStart', 'refillFirstByte']);
  const refill = p.relay.delivery.refill;
  assert.equal(refill.crossed, 0);
  assert.ok(refill.gapMs >= 45, 'gap from the prepared end: ' + refill.gapMs);
  assert.equal(refill.bytes, 50000);
  assert.deepEqual(outcome(refill), ['complete']);
  // Only the first refill is reported.
  await read(p.relay, (p.end + 50000) + '-' + (p.end + 59999));
  assert.equal(p.relay.milestones.filter(name => name === 'refillDemand').length, 1);
});

test('an exact end canceled before it finishes is no prepared end; the same end completed is', async t => {
  const p = await prepared(t);
  // The whole prepared range in one end() to a client that never reads,
  // then disconnects.
  const {port, pathname} = new URL(p.relay.url);
  const socket = net.connect(port, '127.0.0.1');
  socket.on('error', () => {});
  socket.pause();
  socket.write('GET ' + pathname + ' HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=' + p.start + '-' + (p.end - 1) + '\r\n\r\n');
  await pause(150);
  assert.ok(!p.relay.milestones.includes('preparedEnd'), 'the response finished before the client disconnected');
  socket.destroy();
  await pause(50);
  assert.ok(!p.relay.milestones.includes('preparedEnd'));
  // The next contiguous native read is not a refill.
  assert.ok((await read(p.relay, p.end + '-' + (p.end + 9999))).equals(p.data.subarray(p.end, p.end + 10000)));
  await pause(30);
  assert.ok(!p.relay.milestones.includes('refillDemand'));
  assert.equal(p.relay.delivery.refill, undefined);
  // The same exact end completed is the prepared end, and the next
  // contiguous read is the refill.
  assert.ok((await read(p.relay, p.start + '-' + (p.end - 1))).equals(p.data.subarray(p.start, p.end)));
  await until(() => p.relay.milestones.includes('preparedEnd'));
  assert.ok((await read(p.relay, p.end + '-' + (p.end + 9999))).equals(p.data.subarray(p.end, p.end + 10000)));
  await until(() => p.relay.delivery.refill);
  assert.equal(p.relay.delivery.refill.crossed, 0);
  assert.equal(p.relay.delivery.refill.bytes, 10000);
  assert.deepEqual(outcome(p.relay.delivery.refill), ['complete']);
});

test('refill requests count each logical origin attempt, including the fresh redirect and a direct retry', async t => {
  // The reused signed redirect is rejected; the fresh redirect succeeds.
  let signed = 0;
  const fresh = await prepared(t, {status:start => start === REFILL_AT && !signed++ ? 403 : 0});
  await read(fresh.relay, fresh.start + '-' + (fresh.end - 1));
  assert.ok((await read(fresh.relay, fresh.end + '-' + (fresh.end + 9999))).equals(fresh.data.subarray(fresh.end, fresh.end + 10000)));
  await until(() => fresh.relay.delivery.refill);
  assert.deepEqual(outcome(fresh.relay.delivery.refill), ['complete']);
  assert.equal(fresh.o.reads.filter(([start]) => start === REFILL_AT).length, 2);
  assert.equal(fresh.relay.delivery.refill.requests, 2);
  // Both redirects answer 503; the relay retries directly and succeeds.
  let busy = 0;
  const retry = await prepared(t, {status:start => start === REFILL_AT && busy++ < 2 ? 503 : 0});
  await read(retry.relay, retry.start + '-' + (retry.end - 1));
  assert.ok((await read(retry.relay, retry.end + '-' + (retry.end + 9999))).equals(retry.data.subarray(retry.end, retry.end + 10000)));
  await until(() => retry.relay.delivery.refill);
  assert.deepEqual(outcome(retry.relay.delivery.refill), ['complete']);
  assert.equal(retry.o.reads.filter(([start]) => start === REFILL_AT).length, 3);
  assert.equal(retry.relay.delivery.refill.requests, 3);
});

test('a backpressured refill measures the drain; reads outside both phases do not time it', async t => {
  const p = await prepared(t, {}, {}, 8 * 1024 * 1024);
  await read(p.relay, p.start + '-' + (p.end - 1));
  await until(() => p.relay.milestones.includes('preparedEnd'));
  const length = 6 * 1024 * 1024;
  assert.equal(await rawRead(p.relay, p.end + '-' + (p.end + length - 1), 150), length);
  await until(() => p.relay.delivery.refill);
  const refill = p.relay.delivery.refill;
  assert.deepEqual(outcome(refill), ['complete']);
  assert.equal(refill.bytes, length);
  assert.ok(refill.drainMs >= 100, 'drain ' + refill.drainMs);
  assert.equal(refill.draining, 0);
  // The same backpressure on a later native read reads no clock per chunk.
  const later = p.end + length;
  const calls = await clockReads(async () => assert.equal(await rawRead(p.relay, later + '-', 150), p.data.length - later));
  assert.ok(calls <= 8, 'Date.now() calls: ' + calls);
});

test('a canceled refill waiting on the origin reports no response or first byte', async t => {
  const p = await prepared(t, {delay:start => start === REFILL_AT ? Infinity : 0});
  await read(p.relay, p.start + '-' + (p.end - 1));
  const controller = new AbortController();
  const pending = fetch(p.relay.url, {headers:{Range:'bytes=' + p.end + '-' + (p.end + 9999)}, signal:controller.signal})
    .then(r => r.arrayBuffer()).catch(() => null);
  await until(() => p.relay.milestones.includes('refillStart'));
  await pause(80);
  controller.abort();
  await pending;
  await until(() => p.relay.delivery.refill);
  const refill = p.relay.delivery.refill;
  allowed('refill', refill);
  assert.deepEqual(outcome(refill), ['canceled']);
  assert.equal(refill.bytes, 0);
  assert.equal(refill.waiting, 1);
  assert.equal(refill.responseMs, undefined);
  assert.equal(refill.firstByteMs, undefined);
  assert.equal(typeof refill.startMs, 'number');
  assert.ok(refill.waitMs >= 70 && refill.responseWaitMs >= 70);
  assert.ok(!p.relay.milestones.includes('refillFirstByte'));
});

test('a refill the origin rejects reports a failure without a response time', async t => {
  const p = await prepared(t, {status:start => start === REFILL_AT ? 400 : 0});
  await read(p.relay, p.start + '-' + (p.end - 1));
  const failed = await fetch(p.relay.url, {headers:{Range:'bytes=' + p.end + '-' + (p.end + 9999)}})
    .then(r => r.arrayBuffer()).then(() => false, () => true);
  assert.equal(failed, true);
  await until(() => p.relay.delivery.refill);
  const refill = p.relay.delivery.refill;
  allowed('refill', refill);
  assert.deepEqual(outcome(refill), ['failed']);
  assert.equal(refill.bytes, 0);
  // The reused signed redirect and the fresh one were both rejected.
  assert.equal(p.o.reads.filter(([start]) => start === REFILL_AT).length, 2);
  assert.equal(refill.requests, 2);
  assert.equal(refill.waiting, 0);
  assert.equal(refill.responseMs, undefined);
  assert.equal(refill.firstByteMs, undefined);
  assert.equal(typeof refill.startMs, 'number');
});

test('a refill still pending when the window ends says what it was waiting for', async t => {
  // No response headers within the window.
  const silent = await prepared(t, {delay:start => start === REFILL_AT ? Infinity : 0}, {refillWindowMs:150});
  await read(silent.relay, silent.start + '-' + (silent.end - 1));
  const quiet = new AbortController();
  fetch(silent.relay.url, {headers:{Range:'bytes=' + silent.end + '-' + (silent.end + 9999)}, signal:quiet.signal})
    .then(r => r.arrayBuffer()).catch(() => null);
  await until(() => silent.relay.delivery.refill);
  const pending = silent.relay.delivery.refill;
  allowed('refill', pending);
  assert.deepEqual(outcome(pending), ['windowElapsed']);
  assert.equal(pending.waiting, 1);
  assert.equal(pending.bytes, 0);
  assert.equal(pending.responseMs, undefined);
  assert.equal(pending.firstByteMs, undefined);
  assert.ok(pending.windowMs >= 140 && pending.responseWaitMs >= 130);
  quiet.abort();
  // Headers and 5000 bytes, then the origin stalls.
  const stalled = await prepared(t, {stall:start => start === REFILL_AT ? 5000 : 0}, {refillWindowMs:150});
  await read(stalled.relay, stalled.start + '-' + (stalled.end - 1));
  const stuck = new AbortController();
  fetch(stalled.relay.url, {headers:{Range:'bytes=' + stalled.end + '-' + (stalled.end + 9999)}, signal:stuck.signal})
    .then(r => r.arrayBuffer()).catch(() => null);
  await until(() => stalled.relay.delivery.refill);
  const refill = stalled.relay.delivery.refill;
  assert.deepEqual(outcome(refill), ['windowElapsed']);
  assert.equal(refill.waiting, 1);
  assert.equal(refill.bytes, 5000);
  assert.equal(typeof refill.responseMs, 'number');
  assert.ok(refill.firstByteMs >= refill.responseMs);
  assert.ok(refill.waitMs - refill.responseWaitMs >= 100, 'chunk wait ' + (refill.waitMs - refill.responseWaitMs));
  stuck.abort();
});

// Counts Date.now() calls made while fn runs.
async function clockReads(fn) {
  const real = Date.now;
  let calls = 0;
  Date.now = () => { calls++; return real(); };
  try { await fn(); } finally { Date.now = real; }
  return calls;
}

test('long native reads outside both phases do not time each chunk', async t => {
  // 32 MiB of Matroska with no prepared range: neither phase applies.
  const mkv = Buffer.alloc(32 * 1024 * 1024, 1);
  mkv.writeUInt32BE(0x1a45dfa3, 0);
  const plain = await (await origin(t, mkv)).open();
  assert.equal(plain.container, 'mkv');
  const calls = await clockReads(async () => assert.equal((await read(plain, '65536-')).length, mkv.length - 65536));
  // Several hundred upstream chunks; a constant handful of clock reads.
  assert.ok(calls <= 8, 'Date.now() calls: ' + calls);
  // MP4 after the index was served: reads past it are not timed either.
  const data = movie(120000, 16 * 1024 * 1024), served = await (await origin(t, data)).open();
  await read(served, '0-120023');
  await until(() => served.delivery.index);
  const after = await clockReads(async () => assert.equal((await read(served, '120024-')).length, data.length - 120024));
  assert.ok(after <= 8, 'Date.now() calls after the index: ' + after);
});

// ---- Matroska with cues at the end of the file
function size(n) {
  let width = 1;
  while (n >= 2 ** (7 * width) - 1) width++;
  const bytes = Buffer.alloc(width);
  for (let i = width - 1; i >= 0; i--) { bytes[i] = n % 256; n = Math.floor(n / 256); }
  bytes[0] |= 1 << (8 - width);
  return bytes;
}
function group(id, ...parts) {
  const payload = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(id, 'hex'), size(payload.length), payload]);
}
function value(id, n, width = 4) {
  const bytes = Buffer.alloc(width);
  for (let i = width - 1; i >= 0; i--) { bytes[i] = n % 256; n = Math.floor(n / 256); }
  return group(id, bytes);
}

// A 12 MiB Matroska file: its SeekHead points at Cues near the end, which
// place the video track at 100 s in a cluster 1 MB into the segment.
function matroska(cuesKind) {
  const total = 12 * 1024 * 1024, ebml = group('1a45dfa3', group('4282', Buffer.from('matroska')));
  const segmentStart = ebml.length + 12, cuesPosition = total - segmentStart - 300000, cluster = 1000000;
  const seekHead = group('114d9b74', group('4dbb', group('53ab', Buffer.from('1c53bb6b', 'hex')), value('53ac', cuesPosition, 8)));
  const head = Buffer.concat([ebml, Buffer.from('18538067', 'hex'), Buffer.from('01ffffffffffffff', 'hex'),
    cuesKind === 'missing' ? Buffer.alloc(0) : seekHead, group('1549a966', value('2ad7b1', 1000000)),
    group('1654ae6b', group('ae', value('83', 1, 1), value('d7', 1, 1))), Buffer.from('1f43b675', 'hex'), Buffer.from('01ffffffffffffff', 'hex')]);
  const data = Buffer.alloc(total);
  for (let i = 0; i < total; i++) data[i] = (i * 7) % 253;
  head.copy(data, 0);
  let cues = group('1c53bb6b', group('bb', value('b3', 100000), group('b7', value('f7', 1, 1), value('f1', cluster))));
  // A truncated index declares more bytes than the file holds.
  if (cuesKind === 'truncated') cues = Buffer.concat([Buffer.from('1c53bb6b', 'hex'), size(400000), cues.subarray(6, 20)]);
  cues.copy(data, segmentStart + cuesPosition);
  return {data, offset:segmentStart + cluster};
}

for (const kind of ['missing', 'truncated']) test('Matroska with ' + kind + ' cues falls back to exact origin reads without a prepared range', async t => {
  const {data, offset} = matroska(kind), o = await origin(t, data), relay = await o.open({warmSeconds:100});
  assert.equal(relay.container, 'mkv');
  await pause(150);
  for (const [start, end] of [[0, 65535], [offset, offset + 199999], [data.length - 400000, data.length - 1]]) {
    assert.ok((await read(relay, start + '-' + end)).equals(data.subarray(start, end + 1)), kind + ' ' + start);
  }
  assert.deepEqual(relay.milestones, []);
  assert.equal(relay.delivery.refill, undefined);
  // No prepared cluster range was requested.
  assert.equal(o.reads.filter(([start, end]) => start === offset && end === offset + 4 * 1024 * 1024 - 1).length, 0);
});

test('Matroska cues prepare the resume cluster and report the refill after it', async t => {
  const {data, offset} = matroska('valid'), o = await origin(t, data), relay = await o.open({warmSeconds:100});
  const prepared = offset + 4 * 1024 * 1024;
  await until(() => o.reads.some(([start]) => start === offset));
  await pause(150);
  // Native demand at the cluster runs on past the prepared range.
  assert.ok((await read(relay, offset + '-' + (prepared + 29999))).equals(data.subarray(offset, prepared + 30000)));
  assert.deepEqual(relay.milestones, ['preparedEnd', 'refillDemand', 'refillStart', 'refillFirstByte']);
  const refill = relay.delivery.refill;
  assert.equal(refill.crossed, 1);
  assert.equal(refill.bytes, 30000);
  assert.equal(refill.complete, 1);
  // MKV has no MP4 index delivery.
  assert.equal(relay.delivery.index, undefined);
});
