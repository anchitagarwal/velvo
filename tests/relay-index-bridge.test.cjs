// SPDX-License-Identifier: GPL-3.0-or-later
// Offline loopback regressions for MP4 front-index response bridging in
// service/vod-relay.js: contiguous/paced reads, surplus cache continuations,
// bounded requests, idle expiry, disconnects, seeks/XHR/aborts, ownership,
// validators, sole-answer frame capture, overlap, prime/resumeEarly, refill,
// a newer read retiring an active bridge (no time limit, cancellation, no
// cycle), widening only for a copy a strong opening tag names, refused
// widened requests, widened or opening answers that break (never widened
// again, exact retries from a fresh redirect), surplus of any other answer
// kept only with its response (exact ranges of one answer after a break, the
// idle limit, a read elsewhere, a reopen or an address signed anew), a
// discarded bridge closing before the next request,
// pipelined handoff and watcher resets,
// and taking turns at the origin: pipelined reads in order while turns are
// taken and as before otherwise, a retired read going on from memory and
// never sharing the origin (a third read, retries, a prepared range), a
// blocked holder or filler handing over to index demand but not to media
// demand, and the bridge ending with the index so that reads met from memory
// or elsewhere leave it alone.
'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const {openRelay} = require('../service/vod-relay');
const {movie:avcMovie, FPS} = require('./relay-frame-fixture.cjs');
const {loadService} = require('./luna-fixture.cjs');

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label = 'condition') {
  for (let i = 0; i < 600 && !check(); i++) await pause(5);
  assert.ok(check(), 'timed out waiting for ' + label);
}

function syntheticMovie(indexSize, mediaSize = 300000) {
  const data = Buffer.alloc(indexSize + 24 + mediaSize);
  for (let i = 0; i < data.length; i++) data[i] = (i * 13 + 7) % 251;
  data.writeUInt32BE(24, 0); data.write('ftyp', 4);
  data.writeUInt32BE(indexSize, 24); data.write('moov', 28);
  data.writeUInt32BE(mediaSize, indexSize + 24); data.write('mdat', indexSize + 28);
  return {data, indexEnd: indexSize + 24};
}

function words(...values) {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => bytes.writeUInt32BE(value, i * 4));
  return bytes;
}
function box(type, ...parts) {
  const body = Buffer.concat(parts);
  return Buffer.concat([words(body.length + 8), Buffer.from(type), body]);
}
function resumeMovie() {
  const sampleSize = 20000, count = 70;
  const ftyp = box('ftyp', Buffer.from('isom'), words(0));
  const hdlr = box('hdlr', words(0, 0), Buffer.from('vide'), words(0));
  const mdhd = box('mdhd', words(0, 0, 0, 1000, count * 1000, 0));
  const description = box('stsd', words(0, 1), box('avc1', Buffer.alloc(78), box('avcC', Buffer.from([1, 0, 0, 0, 255]))));
  function build(offset) {
    const stbl = box('stbl', description, box('stts', words(0, 1, count, 1000)), box('stss', words(0, 3, 1, 31, 61)),
      box('stsc', words(0, 1, 1, 1, 1)), box('stco', words(0, count, ...Array.from({length:count}, (_, i) => offset + i * sampleSize))),
      box('stsz', words(0, sampleSize, count)));
    return Buffer.concat([ftyp, box('moov', box('free', Buffer.alloc(220000)), box('trak', box('mdia', mdhd, hdlr, box('minf', stbl))))]);
  }
  const header = build(0), start = header.length + 8;
  const payload = Buffer.alloc(sampleSize * count, 0x42);
  for (let i = 0; i < count; i++) {
    payload.writeUInt32BE(sampleSize - 4, i * sampleSize);
    payload[i * sampleSize + 4] = 0x65;
  }
  const data = Buffer.concat([build(start), box('mdat', payload)]);
  return {data, indexEnd: header.length, seek: start + 30 * sampleSize};
}

async function createOrigin(t, data, options = {}) {
  const reads = [], logs = [], timers = new Set();
  let active = 0, maxActive = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/movie') {
      const target = options.redirect ? options.redirect(reads.length) : '/signed';
      res.writeHead(302, {Location: target}).end();
      return;
    }
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
    const index = reads.length;
    const start = +a, end = Math.min(b ? +b : data.length - 1, options.cap ? options.cap(index, start, b ? +b : data.length - 1) : data.length - 1);
    const entry = {index, url: req.url, start, end, sent: 0, closed: false, canceled: false, res, at: performance.now(), closedAt: null};
    reads.push([start, end]);
    logs.push(entry);
    active++;
    if (active > maxActive) maxActive = active;
    let counted = true;
    const doneActive = () => {
      if (!counted) return;
      counted = false;
      active--;
      entry.closed = true;
      entry.closedAt = performance.now();
      entry.canceled = !res.writableFinished;
    };
    res.on('close', doneActive);
    res.on('finish', doneActive);

    const respond = () => {
      if (res.destroyed) return;
      if (options.handler) { options.handler(req, res, entry, data); return; }
      const extraHeaders = options.headers ? options.headers(index, start, end) : {};
      const total = options.total ? options.total(index) : data.length;
      const body = options.body ? options.body(index, start, end) : data.subarray(start, end + 1);
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': end - start + 1,
        ...extraHeaders
      });
      if (options.stream) { options.stream(res, entry, data); return; }
      entry.sent = body.length;
      res.end(body);
    };
    const delay = options.delay ? options.delay(index, start, end) : 0;
    if (delay > 0) {
      const timer = setTimeout(() => { timers.delete(timer); respond(); }, delay);
      timers.add(timer);
    } else respond();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  // An answer still held back is never sent.
  t.after(() => { timers.forEach(clearTimeout); server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/movie`;
  return {
    url, reads, logs,
    get active() { return active; },
    get maxActive() { return maxActive; },
    async open(probe = {}, onResume = null) {
      const milestones = [], delivery = {};
      const relay = await openRelay(url, 'video/mp4', onResume, 'Velvo', {
        fastStart: true,
        onStartup: name => milestones.push(name),
        onDelivery: (phase, values) => { delivery[phase] = values; },
        ...probe
      });
      t.after(relay.close);
      relay.milestones = milestones;
      relay.delivery = delivery;
      return relay;
    }
  };
}

async function fetchRange(relay, start, end, browser = false) {
  const headers = {Range: 'bytes=' + start + '-' + (end === undefined ? '' : end)};
  if (browser) headers.Origin = 'null';
  const response = await fetch(relay.url, {headers});
  assert.equal(response.status, 206);
  return Buffer.from(await response.arrayBuffer());
}

function rawRead(relay, range, pauseMs = 0) {
  const {port, pathname} = new URL(relay.url);
  const socket = net.connect(port, '127.0.0.1');
  socket.on('error', () => {});
  if (pauseMs) { socket.pause(); setTimeout(() => socket.resume(), pauseMs); }
  socket.write(`GET ${pathname} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nRange: bytes=${range}\r\n\r\n`);
  const parts = [];
  let body = false;
  socket.on('data', chunk => {
    if (body) { parts.push(chunk); return; }
    parts.push(chunk);
    const joined = Buffer.concat(parts);
    const sep = joined.indexOf('\r\n\r\n');
    if (sep >= 0) {
      body = true;
      parts.length = 0;
      parts.push(joined.subarray(sep + 4));
    }
  });
  return new Promise(resolve => socket.on('close', () => resolve(Buffer.concat(parts))));
}

test('contiguous and paced short native index reads reuse one opening response and separate gap, chunk wait and drain', async t => {
  const {data, indexEnd} = syntheticMovie(1024 * 1024);
  const step = Math.ceil(indexEnd / 8);

  // Unpaced with 80 ms latency on any new origin request: zero extra requests.
  const fastOrigin = await createOrigin(t, data, {delay: n => n > 0 ? 80 : 0});
  const fast = await fastOrigin.open();
  for (let start = 0; start < indexEnd; start += step) {
    const end = Math.min(start + step, indexEnd) - 1;
    assert.ok((await fetchRange(fast, start, end)).equals(data.subarray(start, end + 1)));
  }
  await until(() => fast.delivery.index, 'unpaced index summary');
  assert.equal(fastOrigin.reads.length, 1);
  assert.equal(fastOrigin.maxActive, 1);
  assert.equal(fast.delivery.index.requests, 0);
  assert.equal(fast.delivery.index.responseWaitMs, 0);
  assert.equal(fast.delivery.index.reads, 8);
  assert.equal(fast.delivery.index.cacheBytes + fast.delivery.index.upstreamBytes, indexEnd);
  fast.close();

  // Paced reads (30 ms gap) with a slow upstream chunk mid-index: responseWaitMs
  // stays 0 while waitMs captures chunk arrival and gapMs captures native pacing.
  let releaseChunk;
  const chunkGate = new Promise(resolve => { releaseChunk = resolve; });
  const slowOrigin = await createOrigin(t, data, {
    delay: n => n > 0 ? 80 : 0,
    stream(res, entry) {
      const pauseAt = step * 3;
      res.write(data.subarray(0, pauseAt));
      entry.sent = pauseAt;
      chunkGate.then(() => {
        if (!res.destroyed) { entry.sent = data.length; res.end(data.subarray(pauseAt)); }
      });
    }
  });
  const paced = await slowOrigin.open();
  for (let i = 0, start = 0; start < indexEnd; i++, start += step) {
    const end = Math.min(start + step, indexEnd) - 1;
    if (i === 3) setTimeout(releaseChunk, 70);
    assert.ok((await fetchRange(paced, start, end)).equals(data.subarray(start, end + 1)));
    if (end + 1 < indexEnd) await pause(30);
  }
  await until(() => paced.delivery.index, 'paced index summary');
  assert.equal(slowOrigin.reads.length, 1);
  assert.equal(slowOrigin.maxActive, 1);
  assert.equal(paced.delivery.index.requests, 0);
  assert.equal(paced.delivery.index.responseWaitMs, 0);
  assert.ok(paced.delivery.index.waitMs >= 55, 'expected chunk wait in waitMs: ' + paced.delivery.index.waitMs);
  assert.ok(paced.delivery.index.gapMs >= 7 * 25, 'expected native gapMs: ' + paced.delivery.index.gapMs);
  paced.close();

  // Backpressured short bridged read still measures drainMs and delivers exact bytes.
  // Use an 8 MiB front index so macOS loopback buffers fill and trigger drain.
  const drainMovie = syntheticMovie(8 * 1024 * 1024, 100000);
  const drainOrigin = await createOrigin(t, drainMovie.data);
  const drained = await drainOrigin.open();
  const half = 6 * 1024 * 1024;
  const got = await rawRead(drained, '0-' + (half - 1), 150);
  assert.ok(got.equals(drainMovie.data.subarray(0, half)));
  assert.ok((await fetchRange(drained, half, drainMovie.indexEnd - 1)).equals(drainMovie.data.subarray(half, drainMovie.indexEnd)));
  await until(() => drained.delivery.index, 'drained index summary');
  assert.equal(drainOrigin.reads.length, 1);
  assert.equal(drained.delivery.index.requests, 0);
  assert.ok(drained.delivery.index.drainMs >= 80, 'expected drainMs: ' + drained.delivery.index.drainMs);
});

test('tracks native end separately from upstream frontier across chunk surplus and cache-only continuations', async t => {
  const {data, indexEnd} = syntheticMovie(400000);
  let releaseRest;
  const gate = new Promise(resolve => { releaseRest = resolve; });
  const frontier = 65536 + 50000;
  const o = await createOrigin(t, data, {
    stream(res, entry) {
      if (entry.index > 0) {
        entry.sent = entry.end - entry.start + 1;
        res.end(data.subarray(entry.start, entry.end + 1));
        return;
      }
      res.write(data.subarray(0, 65536));
      entry.sent = 65536;
      setTimeout(() => {
        if (res.destroyed) return;
        res.write(data.subarray(65536, frontier));
        entry.sent = frontier;
        gate.then(() => {
          if (!res.destroyed) { entry.sent = data.length; res.end(data.subarray(frontier)); }
        });
      }, 20);
    }
  });
  const relay = await o.open();
  await pause(50);

  // Read #1 stops at 80000 while upstream chunk filled index through frontier (115536).
  assert.ok((await fetchRange(relay, 0, 80000)).equals(data.subarray(0, 80001)));
  // Reads #2, #3, #4 are cache-only continuations inside the retained surplus;
  // none of them pull upstream or discard the parked opening response.
  assert.ok((await fetchRange(relay, 80001, 95000)).equals(data.subarray(80001, 95001)));
  assert.ok((await fetchRange(relay, 95001, 105000)).equals(data.subarray(95001, 105001)));
  assert.ok((await fetchRange(relay, 105001, frontier - 1)).equals(data.subarray(105001, frontier)));
  assert.equal(o.logs[0].sent, frontier);
  assert.equal(o.logs[0].closed, false);

  // Read #5 resumes the exact parked response at the upstream frontier.
  releaseRest();
  assert.ok((await fetchRange(relay, frontier, 280000)).equals(data.subarray(frontier, 280001)));
  assert.ok((await fetchRange(relay, 280001, indexEnd - 1)).equals(data.subarray(280001, indexEnd)));
  await until(() => relay.delivery.index, 'surplus index summary');
  assert.equal(o.reads.length, 1);
  assert.equal(relay.delivery.index.requests, 0);
  assert.equal(relay.delivery.index.reads, 6);
  // Never parked beyond index completion: reading media starts a fresh request.
  await until(() => o.logs[0].closed, 'opening closed at index end');
  assert.ok((await fetchRange(relay, indexEnd, indexEnd + 9999)).equals(data.subarray(indexEnd, indexEnd + 10000)));
  assert.deepEqual(o.reads, [[0, data.length - 1], [indexEnd, indexEnd + 9999]]);
});

test('partial cache hit bounds a new bridgeable request strictly to index end and never parks past completion', async t => {
  const {data, indexEnd} = syntheticMovie(1400000, 400000);
  const pauseAt = 1150000;
  // Read across the partial boundary in four sequential short ranges.
  const ranges = [
    [0, 500000],
    [500001, pauseAt + 50000],
    [pauseAt + 50001, pauseAt + 120000],
    [pauseAt + 120001, indexEnd - 1]
  ];
  // With a strong tag the rest of the index is asked for at once; without one
  // each read asks for exactly its own range, as before the bridge.
  for (const tag of ['"v1"', null]) {
    let releaseFirst;
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    const o = await createOrigin(t, data, {
      headers: () => tag ? {ETag: tag} : {},
      stream(res, entry) {
        if (entry.index === 0) {
          res.write(data.subarray(0, pauseAt));
          entry.sent = pauseAt;
          firstGate.then(() => { if (!res.destroyed) res.destroy(); });
          return;
        }
        entry.sent = entry.end - entry.start + 1;
        res.end(data.subarray(entry.start, entry.end + 1));
      }
    });
    const first = await o.open();
    const res = await fetch(first.url);
    const reader = res.body.getReader();
    let got = 0;
    while (got < pauseAt) {
      const {done, value} = await reader.read();
      assert.equal(done, false);
      got += value.length;
    }
    await reader.cancel();
    releaseFirst();
    first.close();

    const resumed = await o.open();
    assert.equal(resumed.partialCacheHit, true);
    assert.equal(resumed.indexInitialBytes, pauseAt);
    for (const [start, end] of ranges) {
      assert.ok((await fetchRange(resumed, start, end)).equals(data.subarray(start, end + 1)));
    }
    await until(() => resumed.delivery.index, 'partial hit summary');
    // Opening of relay 1, opening of relay 2, then ONE bounded index request,
    // or the exact ranges.
    const asked = tag ? [[pauseAt, indexEnd - 1]] : [[pauseAt, pauseAt + 50000], ...ranges.slice(2)];
    assert.deepEqual(o.reads.slice(2), asked, String(tag));
    assert.equal(resumed.delivery.index.requests, asked.length);
    // Media read after index completion uses a fresh request.
    assert.ok((await fetchRange(resumed, indexEnd, indexEnd + 49999)).equals(data.subarray(indexEnd, indexEnd + 50000)));
    assert.deepEqual(o.reads.slice(2), [...asked, [indexEnd, indexEnd + 49999]]);
    resumed.close();
  }
});

test('does not background-pull a large index while parked', async t => {
  // Measured at the relay: what it took from its connection to the origin.
  // What the origin wrote may lie in the buffers of the connection, which on
  // some computers hold all of it (Linux takes megabytes).
  const {data, indexEnd} = syntheticMovie(4 * 1024 * 1024, 200000);
  const relaySockets = [];
  const realConnect = http.Agent.prototype.createConnection;
  t.mock.method(http.Agent.prototype, 'createConnection', function (...args) {
    const socket = realConnect.apply(this, args);
    relaySockets.push(socket);
    return socket;
  });
  let sentWhileOpen = 0, waiting = false;
  const o = await createOrigin(t, data, {
    stream(res, entry) {
      let at = entry.start;
      const push = () => {
        waiting = false;
        while (at <= entry.end && !res.destroyed) {
          const next = Math.min(entry.end + 1, at + 32768);
          const ok = res.write(data.subarray(at, next));
          sentWhileOpen += next - at;
          entry.sent = sentWhileOpen;
          at = next;
          if (!ok) { waiting = true; res.once('drain', push); return; }
        }
        if (!res.destroyed) res.end();
      };
      push();
    }
  });
  const relay = await o.open();
  const socket = relaySockets[relaySockets.length - 1];
  assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
  // The origin waits for room, or wrote it all: where the relay still read,
  // it would not wait long.
  await until(() => waiting || sentWhileOpen === data.length, 'the origin waits for room or wrote all');
  await pause(120);
  // The 90001 bytes it gave, and what Node holds of a paused response: a few
  // reads of the socket of 64 KiB each (Node 24 takes 327680 bytes in all,
  // Node 26 262144). Far from the 4 MiB index.
  const taken = socket.bytesRead;
  assert.ok(taken < 1024 * 1024, 'expected the parked response not to pull the 4 MiB index: took ' + taken + ', origin wrote ' + sentWhileOpen);
  await pause(120);
  assert.equal(socket.bytesRead, taken, 'the relay takes nothing more while parked');
  assert.ok((await fetchRange(relay, 90001, indexEnd - 1)).equals(data.subarray(90001, indexEnd)));
  assert.equal(o.reads.length, 1);
});

test('idle timeout and origin disconnects while parked or mid-read discard cleanly and recover', async t => {
  const {data, indexEnd} = syntheticMovie(500000);

  // 1. Bounded idle expiry discards the parked response. With a strong tag the
  // next read asks for the rest of the index; without one, for its own range.
  for (const tag of ['"s"', null]) {
    const idleOrigin = await createOrigin(t, data, {delay: n => n > 0 ? 40 : 0, headers: () => tag ? {ETag: tag} : {}});
    const idle = await idleOrigin.open({indexBridgeIdleMs: 50});
    assert.ok((await fetchRange(idle, 0, 120000)).equals(data.subarray(0, 120001)));
    await pause(110);
    await until(() => idleOrigin.logs[0].closed, 'idle expiry closes origin request');
    assert.ok((await fetchRange(idle, 120001, 240000)).equals(data.subarray(120001, 240001)));
    assert.ok((await fetchRange(idle, 240001, indexEnd - 1)).equals(data.subarray(240001, indexEnd)));
    await until(() => idle.delivery.index, 'idle expiry summary');
    const ends = idleOrigin.reads.slice(1).map(read => read[1]);
    assert.deepEqual(ends, tag ? [indexEnd - 1] : [240000, indexEnd - 1], String(tag));
    if (!tag) assert.equal(idleOrigin.reads[2][0], 240001);
    assert.equal(idle.delivery.index.requests, ends.length);
    assert.ok(idle.delivery.index.responseWaitMs >= 30);
    idle.close();
  }

  // 2. Origin drops connection while parked between reads.
  let dropParked;
  const breakOrigin = await createOrigin(t, data, {
    stream(res, entry) {
      if (entry.index === 0) {
        res.write(data.subarray(0, 140000));
        entry.sent = 140000;
        dropParked = () => res.destroy();
        return;
      }
      entry.sent = entry.end - entry.start + 1;
      res.end(data.subarray(entry.start, entry.end + 1));
    }
  });
  const broken = await breakOrigin.open();
  assert.ok((await fetchRange(broken, 0, 100000)).equals(data.subarray(0, 100001)));
  dropParked();
  await until(() => breakOrigin.logs[0].closed, 'parked break observed');
  await pause(20);
  assert.ok((await fetchRange(broken, 100001, indexEnd - 1)).equals(data.subarray(100001, indexEnd)));
  assert.equal(breakOrigin.reads.length, 2);
  // Resumes at the exact consumed frontier (no background pull past read #1's chunk).
  assert.ok(breakOrigin.reads[1][0] >= 100001 && breakOrigin.reads[1][0] <= 140000);
  broken.close();

  // 3. Origin drops mid-read after the parked bridge was claimed: retries cleanly and fires onResume.
  let releaseBreak;
  const midGate = new Promise(resolve => { releaseBreak = resolve; });
  const resumedEvents = [];
  const midOrigin = await createOrigin(t, data, {
    stream(res, entry) {
      if (entry.index === 0) {
        res.write(data.subarray(0, 140000));
        entry.sent = 140000;
        midGate.then(() => {
          if (res.destroyed) return;
          res.write(data.subarray(140000, 190000));
          setTimeout(() => res.destroy(), 15);
        });
        return;
      }
      entry.sent = entry.end - entry.start + 1;
      res.end(data.subarray(entry.start, entry.end + 1));
    }
  });
  const mid = await midOrigin.open({}, () => resumedEvents.push(true));
  assert.ok((await fetchRange(mid, 0, 100000)).equals(data.subarray(0, 100001)));
  setTimeout(releaseBreak, 10);
  assert.ok((await fetchRange(mid, 100001, 260000)).equals(data.subarray(100001, 260001)));
  assert.equal(resumedEvents.length, 1);
  assert.equal(midOrigin.reads.length, 2);
  assert.equal(midOrigin.reads[1][0], 190000);
});

test('noncontiguous seek, backward read, XHR, client abort and index ownership loss discard the bridge', async t => {
  const {data, indexEnd} = syntheticMovie(500000);
  const holdAfter = (cut) => ({
    stream(res, entry) {
      if (entry.index === 0) {
        res.write(data.subarray(0, cut));
        entry.sent = cut;
        return;
      }
      entry.sent = entry.end - entry.start + 1;
      res.end(data.subarray(entry.start, entry.end + 1));
    }
  });

  // Noncontiguous forward jump discards parked bridge and does not widen jump range.
  const jumpOrigin = await createOrigin(t, data, holdAfter(120000));
  const jump = await jumpOrigin.open();
  assert.ok((await fetchRange(jump, 0, 100000)).equals(data.subarray(0, 100001)));
  assert.ok((await fetchRange(jump, 300000, 320000)).equals(data.subarray(300000, 320001)));
  await until(() => jumpOrigin.logs[0].closed, 'forward jump discards bridge');
  assert.deepEqual(jumpOrigin.reads[1], [300000, 320000]);
  jump.close();

  // Backward read (0-1) discards parked bridge.
  const backOrigin = await createOrigin(t, data, holdAfter(120000));
  const back = await backOrigin.open();
  assert.ok((await fetchRange(back, 0, 100000)).equals(data.subarray(0, 100001)));
  assert.ok((await fetchRange(back, 0, 1)).equals(data.subarray(0, 2)));
  await until(() => backOrigin.logs[0].closed, 'backward read discards bridge');
  back.close();

  // Browser XHR discards parked bridge and never widens. It asks from the
  // first missing byte, wherever the last chunk of the first read ended.
  const xhrOrigin = await createOrigin(t, data, holdAfter(120000));
  const xhr = await xhrOrigin.open();
  assert.ok((await fetchRange(xhr, 0, 100000)).equals(data.subarray(0, 100001)));
  assert.ok((await fetchRange(xhr, 100001, 150000, true)).equals(data.subarray(100001, 150001)));
  await until(() => xhrOrigin.logs[0].closed, 'XHR discards bridge');
  assert.equal(xhrOrigin.reads.length, 2);
  assert.ok(xhrOrigin.reads[1][0] > 100000 && xhrOrigin.reads[1][0] <= 120000, String(xhrOrigin.reads[1]));
  assert.equal(xhrOrigin.reads[1][1], 150000);
  xhr.close();

  // Client abort on a backpressured response discards the bridge before finish.
  const big = syntheticMovie(8 * 1024 * 1024, 100000);
  const abortOrigin = await createOrigin(t, big.data);
  const aborted = await abortOrigin.open();
  const {port, pathname} = new URL(aborted.url);
  const socket = net.connect(port, '127.0.0.1');
  socket.on('error', () => {});
  socket.pause();
  socket.write(`GET ${pathname} HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=0-4000000\r\n\r\n`);
  await pause(80);
  socket.destroy();
  await until(() => abortOrigin.logs[0].closed, 'aborted client closes upstream');
  assert.ok((await fetchRange(aborted, 0, 1000)).equals(big.data.subarray(0, 1001)));
  aborted.close();

  // Index ownership loss (another relay opens and bumps mp4-startup generation)
  // prevents reusing or widening the bridge while keeping playback exact.
  const ownerOrigin = await createOrigin(t, data);
  const owned = await ownerOrigin.open();
  assert.ok((await fetchRange(owned, 0, 100000)).equals(data.subarray(0, 100001)));
  const otherMovie = syntheticMovie(150000);
  const otherOrigin = await createOrigin(t, otherMovie.data);
  const other = await otherOrigin.open();
  other.close();
  assert.ok((await fetchRange(owned, 100001, 200000)).equals(data.subarray(100001, 200001)));
  await until(() => ownerOrigin.logs[0].closed, 'ownership loss discards bridge');
  assert.equal(ownerOrigin.reads.length, 2);
  assert.equal(ownerOrigin.reads[1][1], 200000);
  owned.close();
});

test('validator rules hold across bridged and fallback index reads (strong, weak, missing, changed, Content-Range, sameResource)', async t => {
  const {data, indexEnd} = syntheticMovie(400000);

  // Strong ETag: bridged reads succeed; changed ETag after idle expiry is rejected.
  const strongChanged = await createOrigin(t, data, {
    headers: n => ({ETag: n === 0 ? '"v1"' : '"v2"'})
  });
  const s1 = await strongChanged.open({indexBridgeIdleMs: 30});
  assert.ok((await fetchRange(s1, 0, 100000)).equals(data.subarray(0, 100001)));
  assert.ok((await fetchRange(s1, 100001, 180000)).equals(data.subarray(100001, 180001)));
  assert.equal(strongChanged.reads.length, 1);
  await pause(70);
  await assert.rejects(fetchRange(s1, 180001, indexEnd - 1));
  s1.close();

  // Weak ETag + Last-Modified: bridged reads succeed; changed Last-Modified after expiry is rejected.
  const weakModified = await createOrigin(t, data, {
    headers: n => ({
      ETag: 'W/"v1"',
      'Last-Modified': n === 0 ? 'Mon, 01 Jan 2026 00:00:00 GMT' : 'Tue, 02 Jan 2026 00:00:00 GMT'
    })
  });
  const w1 = await weakModified.open({indexBridgeIdleMs: 30});
  assert.ok((await fetchRange(w1, 0, 100000)).equals(data.subarray(0, 100001)));
  assert.ok((await fetchRange(w1, 100001, 180000)).equals(data.subarray(100001, 180001)));
  assert.equal(weakModified.reads.length, 1);
  await pause(70);
  await assert.rejects(fetchRange(w1, 180001, indexEnd - 1));
  w1.close();

  // Missing ETag + changed Content-Range total after expiry is rejected.
  const badRange = await createOrigin(t, data, {
    total: n => n === 0 ? data.length : data.length + 1
  });
  const b1 = await badRange.open({indexBridgeIdleMs: 30});
  assert.ok((await fetchRange(b1, 0, 100000)).equals(data.subarray(0, 100001)));
  await pause(70);
  await assert.rejects(fetchRange(b1, 100001, indexEnd - 1));
  b1.close();

  // sameResource: address change after expiry marks resource: 'address'.
  const movedOrigin = await createOrigin(t, data, {
    redirect: n => n === 0 ? '/signed-a' : '/signed-b',
    headers: () => ({ETag: '"same"'})
  });
  const realNow = Date.now;
  const moved = await movedOrigin.open({indexBridgeIdleMs: 30});
  assert.ok((await fetchRange(moved, 0, 100000)).equals(data.subarray(0, 100001)));
  assert.equal(moved.proof().resource, 'same');
  await pause(70);
  Date.now = () => realNow() + 15000;
  try {
    assert.ok((await fetchRange(moved, 100001, indexEnd - 1)).equals(data.subarray(100001, indexEnd)));
  } finally { Date.now = realNow; }
  assert.equal(moved.proof().resource, 'address');
  moved.close();
});

test('sole-answer frame capture works across contiguous bridged short index reads and refuses two-answer or broken streams', async t => {
  t.mock.method(process, 'hrtime', () => [0, 0]);
  const film = avcMovie({gops: 8, gop: 24, pad: 180000});
  assert.ok(film.header > 150000);

  async function openService(tag, stream) {
    const o = await createOrigin(t, film.file, {
      headers: () => tag ? {ETag: tag} : {},
      stream
    });
    const service = loadService();
    const open = service.call('open', {url: o.url, container: 'mp4', fastStart: true, frames: true, subscribe: true});
    await open.done;
    const {url} = open.replies[0];
    t.after(() => open.cancel());
    const arm = service.call('frames', {relay: url, subscribe: true});
    const ask = payload => service.call('frame', {arm: arm.replies[0].arm || '0'.repeat(32), id: 1, ...payload}).replies[0];
    function capture(frameNum) {
      const reply = ask({seconds: (frameNum + 0.4) / FPS});
      if (reply.status !== 'hit') return reply.reason;
      for (let part = 1; part < reply.parts; part++) assert.equal(ask({part}).status, 'hit');
      assert.equal(ask({confirm: true}).status, 'confirmed');
      return 'hit';
    }
    return {o, url, arm, capture, close: open.cancel};
  }

  // 1. Weak and absent ETag: three contiguous native reads (last continues into mdat)
  // stay on the single opening answer and deliver verified frames.
  for (const tag of [null, 'W/"weak"']) {
    const s = await openService(tag);
    assert.equal(s.arm.replies[0].event, 'armed');
    assert.deepEqual(s.arm.replies[0].proof, {
      basis: 'answer', tag: tag ? 'weak' : 'absent', index: 'fresh', resource: 'same', answer: 'one'
    });
    for (const [start, end] of [[0, 80000], [80001, 130000], [130001, undefined]]) {
      const got = await fetchRange({url: s.url}, start, end);
      assert.ok(got.equals(film.file.subarray(start, end === undefined ? undefined : end + 1)));
    }
    await pause(30);
    assert.equal(s.o.reads.length, 1);
    assert.equal(s.capture(70), 'hit');
    assert.equal(s.capture(140), 'hit');
    assert.deepEqual(s.arm.replies.slice(1), []);
    s.close();
  }

  // 2. Stopping at exact indexEnd - 1 never parks past completion, so a later
  // media read uses a second answer and ends sole proof cleanly.
  const split = await openService(null);
  assert.ok((await fetchRange({url: split.url}, 0, 80000)).equals(film.file.subarray(0, 80001)));
  assert.ok((await fetchRange({url: split.url}, 80001, film.header - 1)).equals(film.file.subarray(80001, film.header)));
  assert.ok((await fetchRange({url: split.url}, film.header, undefined)).equals(film.file.subarray(film.header)));
  await pause(30);
  assert.equal(split.o.reads.length, 2);
  assert.deepEqual(split.arm.replies.slice(1).map(r => r.reason), ['second-answer']);
  assert.equal(split.capture(70), 'stale');
  split.close();

  // 3. Origin break while parked ends sole proof immediately before the next read.
  let breakOrigin;
  const broken = await openService('W/"weak"', (res, entry) => {
    if (entry.index === 0) {
      res.write(film.file.subarray(0, 110000));
      entry.sent = 110000;
      breakOrigin = () => res.destroy();
      return;
    }
    res.end(film.file.subarray(entry.start, entry.end + 1));
  });
  assert.ok((await fetchRange({url: broken.url}, 0, 80000)).equals(film.file.subarray(0, 80001)));
  assert.deepEqual(broken.arm.replies.slice(1), []);
  breakOrigin();
  await until(() => broken.arm.replies.length > 1, 'sole interrupted while parked');
  assert.deepEqual(broken.arm.replies.slice(1).map(r => r.reason), ['interrupted']);
  broken.close();
});

test('an opening whose first chunk after the prefix already runs past the index still bridges contiguous index reads, and never past the index end', async t => {
  // How far that chunk runs is the runtime's: Node 12 and 24 join all they
  // hold. Here the opening sends 4000 bytes past the index and holds, and
  // every one of them has reached the relay's socket before the first read,
  // so the chunk the first read takes after the 64 KiB prefix runs past the
  // index wherever it is run.
  const {data, indexEnd} = syntheticMovie(71976);
  assert.equal(indexEnd, 72000);
  const sent = indexEnd + 4000;
  const relaySockets = [];
  const realConnect = http.Agent.prototype.createConnection;
  t.mock.method(http.Agent.prototype, 'createConnection', function (...args) {
    const socket = realConnect.apply(this, args);
    relaySockets.push(socket);
    return socket;
  });
  for (const second of [[70001, 71000], [70001, indexEnd - 1]]) {
    const label = 'second read ' + second.join('-');
    let release = null, written = null;
    const o = await createOrigin(t, data, {stream(res, entry) {
      if (entry.index > 0) { entry.sent = entry.end - entry.start + 1; res.end(data.subarray(entry.start, entry.end + 1)); return; }
      res.write(data.subarray(0, sent), () => { written = res.socket.bytesWritten; });
      release = () => { if (!res.destroyed) { entry.sent = data.length; res.end(data.subarray(sent)); } };
    }});
    const relay = await o.open();
    const socket = relaySockets[relaySockets.length - 1];
    await until(() => written !== null && socket.bytesRead === written, label + ': all the opening sent reached the relay');
    assert.ok((await fetchRange(relay, 0, 70000)).equals(data.subarray(0, 70001)), label);
    assert.ok((await fetchRange(relay, second[0], second[1])).equals(data.subarray(second[0], second[1] + 1)), label);
    const rest = fetchRange(relay, second[1] + 1);
    if (second[1] === indexEnd - 1) await until(() => o.logs[0].closed, label + ': the opening let go');
    release();
    assert.ok((await rest).equals(data.subarray(second[1] + 1)), label + ': the rest');
    if (second[1] < indexEnd - 1) {
      // Each read inside the index left the opening's answer to the next,
      // also what it brought past the index: one answer for all of them.
      assert.deepEqual(o.reads, [[0, data.length - 1]], label);
      assert.equal(o.logs[0].canceled, false, label);
    } else {
      // A read that ends with the index leaves no bridge: the read after it
      // asks for itself, and the opening is let go.
      assert.deepEqual(o.reads, [[0, data.length - 1], [indexEnd, data.length - 1]], label);
      assert.equal(o.logs[0].canceled, true, label);
    }
    relay.close();
  }
});

test('overlapping demand prevents stale re-parking and preserves prime, resumeEarly, refill and resume integrity', async t => {
  // 1. Overlapping demand: slow Read A is overlapped by Read B, so stale Read A never parks.
  const {data, indexEnd} = syntheticMovie(500000);
  let releaseA;
  const gateA = new Promise(resolve => { releaseA = resolve; });
  const overlapOrigin = await createOrigin(t, data, {
    stream(res, entry) {
      if (entry.index === 0) {
        res.write(data.subarray(0, 65536));
        gateA.then(() => { if (!res.destroyed) res.end(data.subarray(65536)); });
        return;
      }
      res.end(data.subarray(entry.start, entry.end + 1));
    }
  });
  const overlap = await overlapOrigin.open();
  const readA = fetchRange(overlap, 0, 120000);
  await pause(20);
  const readB = fetchRange(overlap, 300000, 350000);
  assert.ok((await readB).equals(data.subarray(300000, 350001)));
  releaseA();
  assert.ok((await readA).equals(data.subarray(0, 120001)));
  await until(() => overlapOrigin.logs[0].closed, 'stale overlapped Read A did not park');
  overlap.close();

  // 2. Bridged short index reads + warmSeconds: 0 -> prime() + prepared range + refill.
  const preparedSize = 4 * 1024 * 1024;
  const big = syntheticMovie(300000, preparedSize + 200000);
  const refillOrigin = await createOrigin(t, big.data, {
    delay: (n, start) => start === big.indexEnd + preparedSize ? 50 : 0
  });
  let hits = 0;
  const withRefill = await refillOrigin.open({warmSeconds: 0, onHit: () => hits++});
  const step = Math.ceil(big.indexEnd / 4);
  for (let start = 0; start < big.indexEnd; start += step) {
    const end = Math.min(start + step, big.indexEnd) - 1;
    assert.ok((await fetchRange(withRefill, start, end)).equals(big.data.subarray(start, end + 1)));
  }
  await until(() => withRefill.delivery.index, 'refill test index served');
  assert.equal(withRefill.delivery.index.requests, 0);
  await until(() => refillOrigin.reads.length >= 2, 'prepared range started');
  await until(() => refillOrigin.logs[1].closed, 'prepared range finished');
  assert.deepEqual(refillOrigin.reads, [[0, big.data.length - 1], [big.indexEnd, big.indexEnd + preparedSize - 1]]);
  // Native playback crosses from prepared range into refill.
  const refillEnd = big.indexEnd + preparedSize + 49999;
  assert.ok((await fetchRange(withRefill, big.indexEnd, refillEnd)).equals(big.data.subarray(big.indexEnd, refillEnd + 1)));
  await until(() => withRefill.delivery.refill, 'refill summary');
  assert.equal(hits, 1);
  assert.equal(withRefill.delivery.refill.crossed, 1);
  assert.equal(withRefill.delivery.refill.bytes, 50000);
  assert.equal(withRefill.delivery.refill.complete, 1);
  assert.equal(withRefill.delivery.refill.requests, 1);
  withRefill.close();

  // 3. Bridged short index reads + warmSeconds: 45 -> resumeEarly() closes index stream
  // before opening prepared resume range (max 1 concurrent origin connection), and
  // resume corruption guard still retries a corrupt keyframe cleanly.
  const rm = resumeMovie();
  let seekAttempts = 0;
  const resumeOrigin = await createOrigin(t, rm.data, {
    redirect: n => '/signed/' + n,
    headers: () => ({ETag: '"resume"'}),
    body(n, start, end) {
      if (start === rm.seek && ++seekAttempts === 1) return Buffer.alloc(end - start + 1);
      return rm.data.subarray(start, end + 1);
    }
  });
  const withResume = await resumeOrigin.open({warmSeconds: 45});
  const rStep = Math.ceil(rm.indexEnd / 4);
  for (let start = 0; start < rm.indexEnd; start += rStep) {
    const end = Math.min(start + rStep, rm.indexEnd) - 1;
    assert.ok((await fetchRange(withResume, start, end)).equals(rm.data.subarray(start, end + 1)));
  }
  await until(() => withResume.delivery.index, 'resume test index served');
  assert.equal(withResume.delivery.index.requests, 0);
  assert.equal(resumeOrigin.maxActive, 1, 'no concurrent origin connections across index bridge and resumeEarly');
  await until(() => seekAttempts >= 1, 'resumeEarly prepared seek');
  const gotSeek = await fetchRange(withResume, rm.seek, rm.seek + 39999);
  assert.ok(gotSeek.equals(rm.data.subarray(rm.seek, rm.seek + 40000)));
  assert.equal(seekAttempts, 2);
});

// The opening answer sends its first upTo bytes and then holds, like an origin
// that throttles one long response. Any other answer is sent at once (body).
function holdOpening(data, upTo, body) {
  return (res, entry) => {
    if (entry.index === 0) { res.write(data.subarray(0, upTo)); entry.sent = upTo; return; }
    const bytes = body ? body(entry) : data.subarray(entry.start, entry.end + 1);
    entry.sent = bytes.length;
    res.end(bytes);
  };
}
function partial(res, entry, data, extra = {}) {
  res.writeHead(206, {'Content-Range': `bytes ${entry.start}-${entry.end}/${data.length}`, 'Content-Length': entry.end - entry.start + 1, ...extra});
}
// A read whose body is read to its end, or the name of what stopped it.
function abortable(relay, range, controller) {
  return fetch(relay.url, {headers: {Range: 'bytes=' + range}, signal: controller.signal})
    .then(response => response.arrayBuffer()).then(body => Buffer.from(body), error => error.name);
}
// Sends all requests in one write on one connection: HTTP pipelining. Resolves
// with the bodies in order once the relay closes it after the last. The
// connection is not read from for pauseMs.
function pipelined(relay, ranges, pauseMs = 0) {
  const {port, pathname} = new URL(relay.url);
  const socket = net.connect(port, '127.0.0.1'), parts = [];
  socket.on('error', () => {});
  if (pauseMs) { socket.pause(); setTimeout(() => socket.resume(), pauseMs); }
  socket.write(ranges.map((range, i) => `GET ${pathname} HTTP/1.1\r\nHost: 127.0.0.1\r\n` +
    (i === ranges.length - 1 ? 'Connection: close\r\n' : '') + `Range: bytes=${range}\r\n\r\n`).join(''));
  socket.on('data', chunk => parts.push(chunk));
  return new Promise(resolve => socket.on('close', () => {
    let rest = Buffer.concat(parts);
    const bodies = [];
    for (let sep = rest.indexOf('\r\n\r\n'); sep >= 0; sep = rest.indexOf('\r\n\r\n')) {
      const length = +/content-length: (\d+)/i.exec(rest.subarray(0, sep).toString('latin1'))[1];
      bodies.push(rest.subarray(sep + 4, sep + 4 + length));
      rest = rest.subarray(sep + 4 + length);
    }
    resolve(bodies);
  }));
}

test('a newer read ends an active bridge and the older one asks again only once that one is over, however long', async t => {
  // A 1 MB file whose index ends at 500,024. The opening answer holds after
  // 120,000 bytes, and the newer read's answer takes longer than the 2 s
  // that an earlier version waited before it asked anyway.
  const {data, indexEnd} = syntheticMovie(500000, 499976);
  assert.deepEqual([data.length, indexEnd], [1000000, 500024]);
  // One relay at a time: mp4-startup.js fills the index of the newest only.
  async function race(browser, hold) {
    const o = await createOrigin(t, data, {delay: (n, start) => start === 650000 ? hold : 0, stream: holdOpening(data, 120000)});
    const relay = await o.open();
    assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
    const second = fetchRange(relay, 90001, 200000);
    await pause(80);                    // past what is in memory, waiting on the held answer
    const asked = performance.now();
    const [rest, sought] = await Promise.all([second, fetchRange(relay, 650000, 665555, browser)]);
    assert.ok(rest.equals(data.subarray(90001, 200001)));
    assert.ok(sought.equals(data.subarray(650000, 665556)));
    assert.equal(o.maxActive, 1, 'one origin connection at a time');
    assert.equal(o.reads.length, 3);
    assert.deepEqual(o.reads[1], [650000, 665555]);
    // Exactly the rest of the older read, and only after the seek was over.
    assert.ok(o.reads[2][0] > 90000 && o.reads[2][0] <= 120000, String(o.reads[2]));
    assert.equal(o.reads[2][1], 200000);
    assert.equal(o.logs[0].canceled, true);
    assert.ok(o.logs[2].at >= o.logs[1].closedAt, 'no request while the newer read held the origin');
    assert.ok(o.logs[2].at - asked >= hold, 'waited past any time limit: ' + (o.logs[2].at - asked));
    relay.close();
  }
  await race(false, 2600);              // a native seek
  await race(true, 2200);               // an app read
});

test('a widened request retired before its headers, and either read canceled while one waits, end cleanly', async t => {
  const {data, indexEnd} = syntheticMovie(500000, 499976);

  // 1. Retired before its headers: the newer read goes first, then exactly the
  // rest. Only a copy named by a strong tag is widened.
  {
    const o = await createOrigin(t, data, {
      delay: (n, start, end) => n > 0 && end === indexEnd - 1 ? 400 : start === 650000 ? 300 : 0,
      headers: () => ({ETag: '"s"'}),
      stream: holdOpening(data, 120000)
    });
    const relay = await o.open({indexBridgeIdleMs: 40});
    assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
    await until(() => o.logs[0].closed, 'idle bridge given up');
    const second = fetchRange(relay, 90001, 200000);
    await until(() => o.reads.length === 2, 'widened request sent');
    assert.equal(o.reads[1][1], indexEnd - 1);
    const [rest, sought] = await Promise.all([second, fetchRange(relay, 650000, 665555)]);
    assert.ok(rest.equals(data.subarray(90001, 200001)));
    assert.ok(sought.equals(data.subarray(650000, 665556)));
    assert.equal(o.maxActive, 1);
    assert.equal(o.logs[1].canceled, true);
    assert.deepEqual(o.reads.slice(2), [[650000, 665555], [o.reads[1][0], 200000]]);
    assert.ok(o.logs[3].at >= o.logs[2].closedAt);
  }

  // 2. The older read is canceled while it waits: it asks for nothing more.
  {
    const o = await createOrigin(t, data, {delay: (n, start) => start === 650000 ? 300 : 0, stream: holdOpening(data, 120000)});
    const relay = await o.open();
    assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
    const controller = new AbortController(), second = abortable(relay, '90001-200000', controller);
    await pause(80);
    const seek = fetchRange(relay, 650000, 665555);
    await until(() => o.reads.length === 2, 'seek sent');
    controller.abort();
    assert.equal(await second, 'AbortError');
    assert.ok((await seek).equals(data.subarray(650000, 665556)));
    await pause(100);
    assert.equal(o.reads.length, 2);
    assert.equal(o.maxActive, 1);
  }

  // 3. The newer read is canceled before its headers: the older one goes on at once.
  {
    const o = await createOrigin(t, data, {delay: (n, start) => start === 650000 ? 1500 : 0, stream: holdOpening(data, 120000)});
    const relay = await o.open();
    assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
    const second = fetchRange(relay, 90001, 200000);
    await pause(80);
    const controller = new AbortController(), asked = performance.now();
    const seek = abortable(relay, '650000-665555', controller);
    await until(() => o.reads.length === 2, 'seek sent');
    controller.abort();
    assert.equal(await seek, 'AbortError');
    assert.ok((await second).equals(data.subarray(90001, 200001)));
    assert.equal(o.maxActive, 1);
    assert.equal(o.logs[1].canceled, true);
    assert.equal(o.reads.length, 3);
    assert.deepEqual(o.reads[2], [o.reads[2][0], 200000]);
    assert.ok(o.logs[2].at >= o.logs[1].closedAt);
    assert.ok(o.logs[2].at - asked < 1200, 'did not wait for the canceled answer');
  }
});

// Two reads waiting for each other would hang: the time limit makes that a failure.
test('a read that would wait for the retired one to fill the index goes on by itself, and the retired one waits for it', {timeout: 15000}, async t => {
  const {data, indexEnd} = syntheticMovie(500000, 499976);
  const o = await createOrigin(t, data, {delay: (n, start, end) => n > 0 && end === 150000 ? 200 : 0, stream: holdOpening(data, 120000)});
  const relay = await o.open();
  assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
  // To the end of the index: this read is the one that fills it.
  const filling = fetchRange(relay, 90001, indexEnd - 1);
  await pause(80);
  const [rest, app] = await Promise.all([filling, fetchRange(relay, 100000, 150000, true)]);
  assert.ok(rest.equals(data.subarray(90001, indexEnd)));
  assert.ok(app.equals(data.subarray(100000, 150001)));
  assert.equal(o.maxActive, 1);
  assert.equal(o.reads.length, 3);
  assert.deepEqual(o.reads[1], [120000, 150000]);
  // The app read put 120,000-150,000 in memory: the retired read goes on from
  // there and asks for none of it again.
  assert.deepEqual(o.reads[2], [150001, indexEnd - 1]);
  assert.ok(o.logs[2].at >= o.logs[1].closedAt);
});

test('a refused widened range falls back to exactly the read range, validated the same way', async t => {
  const {data, indexEnd} = syntheticMovie(500000, 499976);
  const widened = entry => entry.index > 0 && entry.end === indexEnd - 1;
  const other = entry => Buffer.alloc(entry.end - entry.start + 1, 0xee);
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; });

  // 1. The remembered redirect aged out, and only the widened answer is of
  // another copy. The exact one is asked for and used; the other never is.
  {
    const o = await createOrigin(t, data, {
      headers: (n, start, end) => ({ETag: n > 0 && end === indexEnd - 1 ? '"v2"' : '"v1"'}),
      stream: holdOpening(data, 120000, entry => widened(entry) ? other(entry) : data.subarray(entry.start, entry.end + 1))
    });
    const relay = await o.open({indexBridgeIdleMs: 40});
    assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
    await until(() => o.logs[0].closed, 'idle bridge given up');
    Date.now = () => realNow() + 15000;
    try {
      assert.ok((await fetchRange(relay, 90001, 200000)).equals(data.subarray(90001, 200001)));
    } finally { Date.now = realNow; }
    assert.equal(o.reads.length, 3);
    assert.equal(o.reads[1][1], indexEnd - 1);
    assert.deepEqual(o.reads[2], [o.reads[1][0], 200000]);
    assert.equal(relay.proof().resource, 'same');
  }

  // 2. The exact answer is of another copy too: none of it reaches the player,
  // and a changed copy is not asked for again.
  {
    const o = await createOrigin(t, data, {headers: n => ({ETag: n > 0 ? '"v2"' : '"v1"'}), stream: holdOpening(data, 120000, other)});
    const relay = await o.open({indexBridgeIdleMs: 40});
    assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
    await until(() => o.logs[0].closed, 'idle bridge given up');
    const got = await rawRead(relay, '90001-200000');
    assert.ok(got.length < 110000, 'cut short: ' + got.length);
    assert.ok(got.equals(data.subarray(90001, 90001 + got.length)), 'only bytes of the first copy');
    assert.equal(o.reads.length, 3);
    assert.deepEqual(o.reads[2], [o.reads[1][0], 200000]);
  }

  // 3. The opening answer ends at 89,999 and the origin refuses ranges of
  // more than 100,000 bytes: the exact 90,000-109,999 works, and nothing is
  // widened again.
  {
    const o = await createOrigin(t, data, {
      handler(req, res, entry) {
        if (entry.index === 0) {
          res.writeHead(206, {'Content-Range': 'bytes 0-89999/' + data.length, 'Content-Length': 90000, ETag: '"s"'});
          res.end(data.subarray(0, 90000));
        } else if (entry.end - entry.start + 1 > 100000) {
          res.writeHead(416, {'Content-Range': 'bytes */' + data.length}).end();
        } else {
          partial(res, entry, data, {ETag: '"s"'});
          res.end(data.subarray(entry.start, entry.end + 1));
        }
      }
    });
    const relay = await o.open();
    assert.ok((await fetchRange(relay, 0, 89999)).equals(data.subarray(0, 90000)));
    assert.ok((await fetchRange(relay, 90000, 109999)).equals(data.subarray(90000, 110000)));
    assert.deepEqual(o.reads.slice(1), [[90000, indexEnd - 1], [90000, 109999]]);
    assert.ok((await fetchRange(relay, 110000, 150000)).equals(data.subarray(110000, 150001)));
    assert.deepEqual(o.reads.slice(3), [[110000, 150000]]);
  }

  // 4. The remembered redirect expired: the widened request is its one
  // rejection, and the exact range comes from a freshly resolved address.
  {
    const o = await createOrigin(t, data, {
      redirect: n => '/signed/' + n,
      handler(req, res, entry) {
        if (entry.index === 0) { partial(res, entry, data, {ETag: '"s"'}); res.write(data.subarray(0, 120000)); return; }
        if (entry.url === '/signed/0') { res.writeHead(403).end(); return; }
        partial(res, entry, data, {ETag: '"s"'});
        res.end(data.subarray(entry.start, entry.end + 1));
      }
    });
    const relay = await o.open({indexBridgeIdleMs: 40});
    assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
    await until(() => o.logs[0].closed, 'idle bridge given up');
    assert.ok((await fetchRange(relay, 90001, 200000)).equals(data.subarray(90001, 200001)));
    assert.equal(o.reads[1][1], indexEnd - 1);
    assert.deepEqual(o.reads[2], [o.reads[1][0], 200000]);
    assert.ok((await fetchRange(relay, 200001, indexEnd - 1)).equals(data.subarray(200001, indexEnd)));
    await until(() => relay.delivery.index, 'index summary');
    assert.deepEqual(o.logs.map(entry => entry.url), ['/signed/0', '/signed/0', '/signed/2', '/signed/3']);
    // Widened, exact, and the rest of the index: one request each.
    assert.equal(relay.delivery.index.requests, 3);
  }
});

test('a pipelined read that comes before the parking read finished does not take the bridge on', async t => {
  const {data} = syntheticMovie(400000);
  // The opening answer stops at 128 KiB until it is given up, so a chunk never
  // brings more, however the runtime joins them (Node 12 joins all it holds).
  const o = await createOrigin(t, data, {stream: holdOpening(data, 131072)});
  const relay = await o.open();
  // One byte past the opening's first 64 KiB: the chunk it came in stays in
  // memory and the rest of the answer is parked.
  assert.ok((await fetchRange(relay, 0, 65536)).equals(data.subarray(0, 65537)));
  // Two reads in one go on one connection. The first is met from memory and
  // parks the bridge again at once; the second arrives before that response
  // has finished and needs more than one chunk holds.
  const [first, second] = await pipelined(relay, ['65537-65537', '65538-200000']);
  assert.ok(first.equals(data.subarray(65537, 65538)));
  assert.ok(second.equals(data.subarray(65538, 200001)));
  // It asked the origin itself, from the first missing byte.
  assert.equal(o.logs[0].closed, true);
  assert.equal(o.reads.length, 2);
  assert.ok(o.reads[1][0] > 65537 && o.reads[1][0] <= 65536 * 2, String(o.reads[1]));
});

test('an origin break while parked tells a strong-tag watcher once, at the next native read; a one-answer watcher at once', async t => {
  const {data} = syntheticMovie(500000, 499976);
  async function parked(tag) {
    let drop = null;
    const o = await createOrigin(t, data, {
      headers: () => tag ? {ETag: tag} : {},
      stream(res, entry) {
        if (entry.index === 0) { res.write(data.subarray(0, 140000)); drop = () => res.destroy(); return; }
        res.end(data.subarray(entry.start, entry.end + 1));
      }
    });
    return {o, relay: await o.open(), drop: () => drop()};
  }
  function watch(relay, sole) {
    const seen = {resets:[], options:null};
    assert.ok(relay.watch(options => {
      seen.options = options;
      if (sole) assert.equal(options.sole(), true);
      return {observe() {}, reset(reason) { seen.resets.push(reason || 'reset'); }, stop() {}};
    }));
    return seen;
  }

  // Strong tag: not at the break, not at an app read, once at the next native read.
  {
    const {o, relay, drop} = await parked('"strong"');
    const seen = watch(relay, false);
    assert.equal(seen.options.single, true);
    assert.ok((await fetchRange(relay, 0, 100000)).equals(data.subarray(0, 100001)));
    drop();
    await until(() => o.logs[0].closed, 'parked answer broken');
    await pause(20);
    assert.deepEqual(seen.resets, []);
    assert.ok((await fetchRange(relay, 100001, 110000, true)).equals(data.subarray(100001, 110001)));
    assert.deepEqual(seen.resets, []);
    assert.ok((await fetchRange(relay, 100001, 200000)).equals(data.subarray(100001, 200001)));
    assert.deepEqual(seen.resets, ['reset']);
    assert.ok((await fetchRange(relay, 200001, 250000)).equals(data.subarray(200001, 250001)));
    assert.deepEqual(seen.resets, ['reset']);
  }

  // Strong tag, watcher replaced after the break: neither one is told.
  {
    const {o, relay, drop} = await parked('"strong"');
    const old = watch(relay, false);
    assert.ok((await fetchRange(relay, 0, 100000)).equals(data.subarray(0, 100001)));
    drop();
    await until(() => o.logs[0].closed, 'parked answer broken');
    old.options.detach();
    const next = watch(relay, false);
    assert.ok((await fetchRange(relay, 100001, 200000)).equals(data.subarray(100001, 200001)));
    assert.deepEqual([old.resets, next.resets], [[], []]);
  }

  // Weak or no tag: one answer was all the proof, and it ends with the break.
  for (const tag of ['W/"weak"', null]) {
    const {relay, drop} = await parked(tag);
    const seen = watch(relay, true);
    assert.equal(seen.options.single, false);
    assert.ok((await fetchRange(relay, 0, 100000)).equals(data.subarray(0, 100001)));
    assert.deepEqual(seen.resets, []);
    drop();
    await until(() => seen.resets.length, 'told at once');
    assert.deepEqual(seen.resets, ['interrupted']);
    assert.equal(relay.proof().answer, 'interrupted');
    assert.ok((await fetchRange(relay, 100001, 200000)).equals(data.subarray(100001, 200001)));
    assert.deepEqual(seen.resets, ['interrupted']);
  }
});

// An opening answer that sends its first upTo bytes, then more each time
// release(to) is called. Any other answer is sent at once, or held (headers
// late) as delay says.
function steppedOpening(data, upTo) {
  let res = null, sent = 0, target = upTo;
  function push() {
    if (!res || res.destroyed || sent >= target) return;
    const to = Math.min(target, data.length);
    res.write(data.subarray(sent, to));
    sent = to;
    if (sent === data.length) res.end();
  }
  return {
    stream(r, entry) {
      if (entry.index > 0) { entry.sent = entry.end - entry.start + 1; r.end(data.subarray(entry.start, entry.end + 1)); return; }
      res = r;
      push();
    },
    release(to) { target = to; push(); }
  };
}
// The active origin connections whenever a new one arrived.
function activeAtStart(o) {
  return o.logs.map(entry => o.logs.filter(other => other !== entry && other.at <= entry.at && (other.closedAt === null || other.closedAt > entry.at)).length);
}

test('pipelined reads on one connection take the origin in order, also three of them, and all finish', {timeout: 20000}, async t => {
  const {data} = syntheticMovie(500000, 3499976);
  assert.equal(data.length, 4000000);
  for (const ranges of [['90001-200000', '650000-3755555'], ['90001-200000', '200001-300000', '650000-3755555']]) {
    const o = await createOrigin(t, data, {stream: holdOpening(data, 120000)});
    const relay = await o.open();
    assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
    const started = performance.now();
    const bodies = await pipelined(relay, ranges);
    assert.ok(performance.now() - started < 3000, 'took ' + (performance.now() - started));
    assert.equal(bodies.length, ranges.length);
    ranges.forEach((range, i) => {
      const [a, b] = range.split('-').map(Number);
      assert.ok(bodies[i].equals(data.subarray(a, b + 1)), range + ': ' + bodies[i].length);
    });
    assert.equal(o.maxActive, 1, 'one origin connection at a time');
    // The first read asks for the rest of its own range, then each later one in turn.
    assert.ok(o.reads[1][0] > 90000 && o.reads[1][0] <= 120000 && o.reads[1][1] === 200000, String(o.reads[1]));
    assert.deepEqual(o.reads.slice(2), ranges.slice(1).map(range => range.split('-').map(Number)));
    for (let i = 2; i < o.logs.length; i++) assert.ok(o.logs[i].at >= o.logs[i - 1].closedAt);
    relay.close();
  }
});

test('a retired read takes what other reads filled meanwhile and never asks while another connection is open', {timeout: 20000}, async t => {
  const {data, indexEnd} = syntheticMovie(500000, 3499976);
  // 1. The newer read fills the rest of the index, and prime starts a prepared
  // range that the origin holds: the retired read is met from memory.
  {
    const o = await createOrigin(t, data, {delay: (n, start) => start === indexEnd ? 60000 : 0, stream: holdOpening(data, 120000)});
    const relay = await o.open({warmSeconds: 0});
    assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
    const first = fetchRange(relay, 90001, 200000);
    await pause(80);
    const [rest, index] = await Promise.all([first, fetchRange(relay, 100000, indexEnd - 1)]);
    assert.ok(rest.equals(data.subarray(90001, 200001)));
    assert.ok(index.equals(data.subarray(100000, indexEnd)));
    await until(() => o.reads.length === 3, 'prepared range asked for');
    await pause(100);
    assert.deepEqual(o.reads.slice(1), [[120000, indexEnd - 1], [indexEnd, data.length - 1]]);
    assert.equal(o.maxActive, 1);
    relay.close();
  }
  // 2. A third read holds the origin when the newer one is canceled: the
  // retired read waits for it as well. On the relay's one connection the
  // third read waits for the seek, which is canceled before its headers.
  {
    const o = await createOrigin(t, data, {delay: (n, start) => start === 650000 ? 1500 : start === 700000 ? 500 : 0, stream: holdOpening(data, 120000)});
    const relay = await o.open();
    assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
    const first = fetchRange(relay, 90001, 200000);
    await pause(80);
    const controller = new AbortController(), seek = abortable(relay, '650000-665555', controller);
    await until(() => o.reads.length === 2, 'seek sent');
    const third = fetchRange(relay, 700000, 750000);
    await pause(150);
    assert.equal(o.reads.length, 2, 'the third read waits for the one connection');
    controller.abort();
    assert.equal(await seek, 'AbortError');
    await until(() => o.reads.length === 3, 'third read sent');
    assert.ok((await third).equals(data.subarray(700000, 750001)));
    assert.ok((await first).equals(data.subarray(90001, 200001)));
    assert.equal(o.reads.length, 4);
    assert.ok(o.reads[3][0] > 90000 && o.reads[3][0] <= 120000 && o.reads[3][1] === 200000, String(o.reads[3]));
    assert.ok(o.logs[2].at >= o.logs[1].closedAt, 'the third read asked once the seek was closed');
    assert.ok(o.logs[3].at >= o.logs[2].closedAt && o.logs[3].at >= o.logs[1].closedAt, 'asked only once the others were closed');
    assert.equal(activeAtStart(o)[3], 0);
    assert.equal(o.maxActive, 1);
    relay.close();
  }
});

// The index bridge's taking turns meets the keep-alive transport's right of way
// for playback that adopted prepared bytes: the app waits for that playback
// outside the queue for the origin and holds no turn meanwhile, so a retired
// read that adopted them goes on past them, and the app's read follows it.
test('an app read waiting for adopted playback holds no turn: the retired read goes on past the prepared bytes first', {timeout: 20000}, async t => {
  const {data, indexEnd} = syntheticMovie(500000, 4 * 1024 * 1024 + 400000), window = 4 * 1024 * 1024;
  const o = await createOrigin(t, data, {stream(res, entry) {
    if (entry.index === 0) { res.write(data.subarray(0, 120000)); entry.sent = 120000; return; }
    if (entry.start === indexEnd) {
      // The prepared range comes 256 KiB at a time.
      let at = entry.start;
      const step = () => {
        if (res.destroyed) return;
        const to = Math.min(entry.end + 1, at + 262144);
        res.write(data.subarray(at, to));
        entry.sent += to - at;
        at = to;
        if (at > entry.end) res.end(); else setTimeout(step, 40);
      };
      step();
      return;
    }
    entry.sent = entry.end - entry.start + 1;
    res.end(data.subarray(entry.start, entry.end + 1));
  }});
  const relay = await o.open({warmSeconds: 0});
  assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
  const whole = fetchRange(relay, 90001, data.length - 1);
  await pause(80);
  // A newer read of the rest of the index retires the bridge read, and the
  // full index prepares the 4 MiB after it, which the retired read adopts.
  assert.ok((await fetchRange(relay, 100000, indexEnd - 1)).equals(data.subarray(100000, indexEnd)));
  await until(() => o.logs.length === 3, 'prepared range asked for');
  await pause(200);
  assert.ok(!o.logs[2].closed, 'still preparing');
  const app = fetchRange(relay, data.length - 1000, data.length - 1, true);
  assert.ok((await whole).equals(data.subarray(90001)));
  assert.ok((await app).equals(data.subarray(data.length - 1000)));
  assert.deepEqual(o.reads.slice(1), [[120000, indexEnd - 1], [indexEnd, indexEnd + window - 1],
    [indexEnd + window, data.length - 1], [data.length - 1000, data.length - 1]]);
  assert.ok(o.logs[4].at >= o.logs[3].closedAt, 'the app asked once playback was done');
  assert.equal(o.maxActive, 1, 'never two origin connections');
});

test('a newer read that the player stops reading hands the origin to the starved retired read, then goes on', {timeout: 20000}, async t => {
  const {data} = syntheticMovie(500000, 11499976);
  assert.equal(data.length, 12000000);
  const o = await createOrigin(t, data, {stream: holdOpening(data, 120000)});
  const relay = await o.open();
  assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
  const asked = performance.now();
  const first = fetchRange(relay, 90001, 200000).then(body => ({body, at: performance.now()}));
  await pause(80);
  // Read over a connection that is not read from for 4 s.
  const seek = rawRead(relay, '650000-11999999', 4000);
  const {body, at} = await first;
  assert.ok(body.equals(data.subarray(90001, 200001)));
  assert.ok(at - asked < 3500, 'starved for ' + (at - asked));
  const got = await seek;
  assert.ok(got.equals(data.subarray(650000)), 'seek: ' + got.length);
  assert.equal(o.maxActive, 1, 'never two origin connections');
  assert.equal(o.reads.length, 4);
  assert.deepEqual(o.reads[1], [650000, 11999999]);
  assert.ok(o.reads[2][0] > 90000 && o.reads[2][0] <= 120000 && o.reads[2][1] === 200000, String(o.reads[2]));
  // The seek gave up its connection where the player had stopped reading it,
  // and asked again from there once it had a turn.
  assert.ok(o.reads[3][0] > 650000 && o.reads[3][0] < 11999999 && o.reads[3][1] === 11999999, String(o.reads[3]));
  assert.ok(o.logs[2].at >= o.logs[1].closedAt && o.logs[3].at >= o.logs[2].closedAt);
});

test('the bridge ends with the index: a read going on into the media keeps its answer when others come', {timeout: 20000}, async t => {
  // On the relay's one origin connection, another read that needs the origin
  // waits for that answer to end: it is never cut for it.
  // The first 120000 bytes may have filled all of the index before
  // the second read adopts the response, or the second read may fill it.
  for (const indexSize of [500000, 100000]) for (const other of ['0-10', '3000000-3100000']) {
    const {data} = syntheticMovie(indexSize, 4000000 - indexSize - 24);
    const opening = steppedOpening(data, 120000);
    const o = await createOrigin(t, data, {stream: opening.stream});
    const relay = await o.open();
    assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
    const {port, pathname} = new URL(relay.url);
    const socket = net.connect(port, '127.0.0.1');
    socket.on('error', () => {});
    socket.write(`GET ${pathname} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nRange: bytes=90001-3999999\r\n\r\n`);
    let received = 0;
    const parts = [];
    socket.on('data', chunk => { parts.push(chunk); received += chunk.length; });
    const closed = new Promise(resolve => socket.on('close', resolve));
    await pause(50);
    opening.release(800000);
    await until(() => received > 700000 - 90001, 'read into the media');
    const [a, b] = other.split('-').map(Number);
    const read = fetchRange(relay, a, b, a === 0);
    if (a === 0) assert.ok((await read).equals(data.subarray(a, b + 1)));
    else {
      await pause(150);
      assert.equal(o.reads.length, 1, 'waits for the one connection');
    }
    opening.release(data.length);
    await closed;
    assert.ok((await read).equals(data.subarray(a, b + 1)));
    const all = Buffer.concat(parts);
    assert.ok(all.subarray(all.indexOf('\r\n\r\n') + 4).equals(data.subarray(90001)));
    assert.equal(o.logs[0].canceled, false, 'the opening answer was read to its end');
    assert.deepEqual(o.reads.slice(1), a === 0 ? [] : [[a, b]]);
    if (a !== 0) assert.ok(o.logs[1].at >= o.logs[0].closedAt, 'asked once the opening answer had ended');
    assert.equal(o.maxActive, 1);
    assert.equal(relay.proof().answer, a === 0 ? 'one' : 'second-answer');
    relay.close();
  }
});

test('a retired read waits through the retries of the read that holds the origin', {timeout: 20000}, async t => {
  const {data} = syntheticMovie(500000, 3499976);
  let seekAnswers = 0;
  const o = await createOrigin(t, data, {stream(res, entry) {
    if (entry.index === 0) { res.write(data.subarray(0, 120000)); return; }
    // The seek's first two answers break off; the pause before the third is 1 s.
    if (entry.end === 3999999 && entry.start >= 650000 && ++seekAnswers <= 2) {
      res.write(data.subarray(entry.start, entry.start + 20000));
      setTimeout(() => res.destroy(), 20);
      return;
    }
    res.end(data.subarray(entry.start, entry.end + 1));
  }});
  const relay = await o.open();
  assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
  const first = fetchRange(relay, 90001, 200000);
  await pause(80);
  const [rest, sought] = await Promise.all([first, fetchRange(relay, 650000, 3999999)]);
  assert.ok(rest.equals(data.subarray(90001, 200001)));
  assert.ok(sought.equals(data.subarray(650000)));
  assert.equal(o.maxActive, 1);
  assert.equal(o.reads.length, 5);
  assert.deepEqual(o.reads.slice(1, 4).map(r => r[1]), [3999999, 3999999, 3999999]);
  assert.ok(o.reads[4][0] > 90000 && o.reads[4][0] <= 120000 && o.reads[4][1] === 200000, String(o.reads[4]));
  assert.ok(o.logs[4].at >= o.logs[3].closedAt, 'not during the retry pause');
});

test('pipelined reads with no bridge and no turns taken ask the origin in order on the one connection', async t => {
  const {data, indexEnd} = syntheticMovie(100000, 2000000);
  // The first answer's headers come 200 ms late, so whoever waits for it shows.
  // A later read never takes the one origin connection before an earlier one
  // on its own player connection, which could not be written before it.
  const o = await createOrigin(t, data, {delay: (n, start) => start === indexEnd ? 200 : 0});
  const relay = await o.open();
  assert.ok((await fetchRange(relay, 0, indexEnd - 1)).equals(data.subarray(0, indexEnd)));
  const ranges = [indexEnd + '-' + (indexEnd + 299999), '900000-1499999', '1600000-1700000'];
  const bodies = await pipelined(relay, ranges);
  ranges.forEach((range, i) => {
    const [a, b] = range.split('-').map(Number);
    assert.ok(bodies[i].equals(data.subarray(a, b + 1)), range);
  });
  const asked = o.logs.slice(1);
  assert.deepEqual(asked.map(entry => entry.start + '-' + entry.end), ranges);
  asked.slice(1).forEach((entry, i) => assert.ok(entry.at >= asked[i].closedAt, entry.start + ' asked early'));
  assert.equal(o.maxActive, 1);
});

test('a read met from memory leaves a bridge read alone, also inside the index', {timeout: 20000}, async t => {
  const {data} = syntheticMovie(500000, 3499976);
  for (const browser of [true, false]) {
    const opening = steppedOpening(data, 120000);
    const o = await createOrigin(t, data, {stream: opening.stream});
    const relay = await o.open();
    assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
    const whole = fetchRange(relay, 90001, 3999999);
    await pause(50);
    opening.release(300000);
    await pause(50);
    // Inside the index, from memory only: a native read and an app read.
    assert.ok((await fetchRange(relay, 0, 250000, browser)).equals(data.subarray(0, 250001)));
    opening.release(data.length);
    assert.ok((await whole).equals(data.subarray(90001)));
    assert.equal(o.reads.length, 1);
    assert.equal(o.logs[0].canceled, false);
    assert.equal(relay.proof().answer, 'one');
    relay.close();
  }
});

test('a prepared range takes the turn from a retired read, which goes on from it', {timeout: 20000}, async t => {
  const {data, indexEnd} = syntheticMovie(500000, 3499976);
  const o = await createOrigin(t, data, {delay: (n, start) => start === 650000 ? 200 : 0, stream: holdOpening(data, 120000)});
  const relay = await o.open({warmSeconds: 0});
  assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
  // The retired read goes on to the end of the file, over a connection that
  // is not read from for 1.5 s.
  const whole = rawRead(relay, '90001-3999999', 1500);
  await pause(80);
  assert.ok((await fetchRange(relay, 650000, 665555)).equals(data.subarray(650000, 665556)));
  // Its turn: it asks for the rest and fills the index. A native read of all
  // of the index from memory then primes the prepared range.
  await until(() => o.reads.length === 3, 'retired read asks');
  await pause(300);
  assert.ok((await fetchRange(relay, 0, indexEnd - 1)).equals(data.subarray(0, indexEnd)));
  const got = await whole;
  assert.ok(got.equals(data.subarray(90001)), 'retired read: ' + got.length);
  assert.equal(o.maxActive, 1, 'never two origin connections');
  assert.deepEqual(o.reads.slice(1, 4), [[650000, 665555], [o.reads[2][0], 3999999], [indexEnd, 3999999]]);
  assert.ok(o.logs[3].at >= o.logs[2].closedAt);
  // It went on from the prepared range, which holds the rest of the file.
  assert.equal(o.reads.length, 4);
});

test('a retired read that needs the index takes the origin from a filler whose player stopped reading it', {timeout: 30000}, async t => {
  // 15 MB, with an index that ends at 12,000,024. The opening answer holds
  // after 120,000 bytes.
  const {data, indexEnd} = syntheticMovie(12000000, 2999976);
  assert.deepEqual([data.length, indexEnd], [15000000, 12000024]);
  const o = await createOrigin(t, data, {stream: holdOpening(data, 120000)});
  const relay = await o.open();
  assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
  const asked = performance.now();
  const first = fetchRange(relay, 90001, 11000000).then(body => ({body, at: performance.now()}));
  await pause(100);
  // To the end of the index, over a connection that is not read from for 4 s:
  // it retires the first read, fills part of the index and stalls.
  const filler = rawRead(relay, '100000-' + (indexEnd - 1), 4000);
  const {body, at} = await first;
  assert.ok(body.equals(data.subarray(90001, 11000001)), 'retired read: ' + body.length);
  assert.ok(at - asked < 3500, 'starved for ' + (at - asked));
  const got = await filler;
  assert.ok(got.equals(data.subarray(100000, indexEnd)), 'filler: ' + got.length);
  assert.equal(o.maxActive, 1, 'never two origin connections');
  assert.equal(o.reads.length, 4);
  assert.deepEqual(o.reads[1], [120000, indexEnd - 1]);
  // The retired read asked from where the stalled filler had brought the
  // index, and the filler from where the retired one ended, once that was over.
  assert.ok(o.reads[2][0] > 120000 && o.reads[2][0] < 11000000 && o.reads[2][1] === 11000000, String(o.reads[2]));
  assert.deepEqual(o.reads[3], [11000001, indexEnd - 1]);
  for (let i = 2; i < o.logs.length; i++) assert.ok(o.logs[i].at >= o.logs[i - 1].closedAt);
});

test('a retired read takes the origin when the filler waits behind a read its player stopped reading', {timeout: 30000}, async t => {
  const {data, indexEnd} = syntheticMovie(12000000, 2999976);
  const o = await createOrigin(t, data, {stream: holdOpening(data, 120000)});
  const relay = await o.open();
  assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
  const asked = performance.now();
  const first = fetchRange(relay, 90001, 11000000).then(body => ({body, at: performance.now()}));
  await pause(100);
  // On one connection not read from for 4 s: media, which retires the first
  // read and stalls, then the rest of the index, which waits for it in order.
  const ranges = [indexEnd + '-' + (data.length - 1), '120000-' + (indexEnd - 1)];
  const both = pipelined(relay, ranges, 4000);
  const {body, at} = await first;
  assert.ok(body.equals(data.subarray(90001, 11000001)), 'retired read: ' + body.length);
  assert.ok(at - asked < 3500, 'starved for ' + (at - asked));
  const bodies = await both;
  assert.ok(bodies[0].equals(data.subarray(indexEnd)), 'media: ' + bodies[0].length);
  assert.ok(bodies[1].equals(data.subarray(120000, indexEnd)), 'index: ' + bodies[1].length);
  assert.equal(o.maxActive, 1, 'never two origin connections');
  assert.deepEqual(o.reads.slice(1, 3), [[indexEnd, data.length - 1], [120000, 11000000]]);
  assert.ok(o.reads[3][0] > indexEnd && o.reads[3][1] === data.length - 1, String(o.reads[3]));
  assert.deepEqual(o.reads.slice(4), [[11000001, indexEnd - 1]]);
  for (let i = 2; i < o.logs.length; i++) assert.ok(o.logs[i].at >= o.logs[i - 1].closedAt);
});

test('a retired read that needs only media leaves the newer read\'s playback alone', {timeout: 30000}, async t => {
  // An index that ends at 200,024 in a 12 MB file. The opening answer holds
  // after 120,000 bytes.
  const {data, indexEnd} = syntheticMovie(200000, 11799976);
  assert.deepEqual([data.length, indexEnd], [12000000, 200024]);
  const o = await createOrigin(t, data, {stream: holdOpening(data, 120000)});
  const relay = await o.open();
  assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)));
  const first = fetchRange(relay, 90001, 800000).then(body => ({body, at: performance.now()}));
  await pause(80);
  // It retires the first read, fills the index and goes on into the media
  // over a connection that is not read from for 2.5 s.
  const asked = performance.now();
  const newer = rawRead(relay, '100000-11999999', 2500).then(body => ({body, at: performance.now()}));
  const [older, later] = await Promise.all([first, newer]);
  assert.ok(older.body.equals(data.subarray(90001, 800001)), 'retired read: ' + older.body.length);
  assert.ok(later.body.equals(data.subarray(100000)), 'newer read: ' + later.body.length);
  assert.equal(o.maxActive, 1, 'never two origin connections');
  // The newer read kept its answer to the end; the retired one then asked for
  // the media it still needed, and nothing else.
  assert.deepEqual(o.reads.slice(1), [[120000, 11999999], [indexEnd, 800000]]);
  assert.equal(o.logs[1].canceled, false, 'the newer read kept its connection');
  assert.ok(o.logs[2].at >= o.logs[1].closedAt);
  // That is the cost: the retired read waited for the newer read's player.
  assert.ok(older.at - asked >= 2500, 'waited ' + (older.at - asked));
});

test('a widened answer that breaks is never asked for again: the read asks for exactly what it still misses', {timeout: 30000}, async t => {
  const {data, indexEnd} = syntheticMovie(500000, 499976);
  const widened = entry => entry.start >= 90000 && entry.start < 150000 && entry.end === indexEnd - 1;

  // 1. The opening answer, of a copy named by a strong tag, ends at 89,999, and
  // the widened answer breaks before its body, part way, cut short, or with
  // bytes it should not have.
  const s = {ETag: '"s"'};
  for (const how of ['before its body', 'part way', 'cut short', 'too long']) {
    let resumes = 0;
    const o = await createOrigin(t, data, {
      redirect: n => '/signed/' + n,
      handler(req, res, entry) {
        if (entry.index === 0) {
          res.writeHead(206, {'Content-Range': 'bytes 0-89999/' + data.length, 'Content-Length': 90000, ...s});
          res.end(data.subarray(0, 90000));
        } else if (!widened(entry)) {
          partial(res, entry, data, s);
          res.end(data.subarray(entry.start, entry.end + 1));
        } else if (how === 'too long') {
          // A valid shorter range, and more bytes than it claims.
          res.writeHead(206, {'Content-Range': `bytes ${entry.start}-${entry.start + 4999}/${data.length}`, ...s});
          res.end(data.subarray(entry.start, entry.start + 6000));
        } else {
          partial(res, entry, data, s);
          if (how === 'before its body') res.flushHeaders(); else res.write(data.subarray(entry.start, entry.start + 5000));
          setTimeout(() => { if (how === 'cut short') res.socket.end(); else res.destroy(); }, 20);
        }
      }
    });
    const relay = await o.open({}, () => resumes++);
    assert.ok((await fetchRange(relay, 0, 89999)).equals(data.subarray(0, 90000)), how);
    assert.ok((await fetchRange(relay, 90000, 109999)).equals(data.subarray(90000, 110000)), how);
    assert.equal(o.reads.length, 3, how + ': ' + JSON.stringify(o.reads));
    assert.deepEqual(o.reads[1], [90000, indexEnd - 1], how);
    // Only what is still missing, from a freshly resolved address.
    const from = o.reads[2][0];
    assert.ok(how === 'before its body' ? from === 90000 : from >= 90000 && from <= 95000, how + ': ' + from);
    assert.equal(o.reads[2][1], 109999, how);
    assert.deepEqual(o.logs.map(entry => entry.url), ['/signed/0', '/signed/0', '/signed/2'], how);
    assert.equal(resumes, 1, how);
    // Never widened again.
    assert.ok((await fetchRange(relay, 110000, 150000)).equals(data.subarray(110000, 150001)), how);
    assert.ok((await fetchRange(relay, 150001, indexEnd - 1)).equals(data.subarray(150001, indexEnd)), how);
    assert.deepEqual(o.reads.slice(3), [[110000, 150000], [150001, indexEnd - 1]], how);
    await until(() => relay.delivery.index, 'index summary');
    assert.equal(relay.delivery.index.requests, 4, how);
    // Before its body, the first answer was all the player had when it broke,
    // and that ends it as for any read whose answer breaks. A byte of the
    // widened one in the index ends it before.
    const answer = relay.proof().answer;
    if (how === 'before its body') assert.equal(answer, 'interrupted', how);
    else if (how === 'too long') assert.ok(['interrupted', 'index-filled'].includes(answer), how + ': ' + answer);
    else assert.equal(answer, 'index-filled', how);
    relay.close();
  }

  // 2. The exact range is still checked: one of another copy is refused, and
  // none of it reaches the player.
  {
    const o = await createOrigin(t, data, {
      handler(req, res, entry) {
        if (entry.index === 0) {
          res.writeHead(206, {'Content-Range': 'bytes 0-89999/' + data.length, 'Content-Length': 90000, ETag: '"v1"'});
          res.end(data.subarray(0, 90000));
          return;
        }
        res.writeHead(206, {'Content-Range': `bytes ${entry.start}-${entry.end}/${data.length}`, 'Content-Length': entry.end - entry.start + 1,
          ETag: widened(entry) ? '"v1"' : '"v2"'});
        if (widened(entry)) { res.flushHeaders(); setTimeout(() => res.destroy(), 20); return; }
        res.end(Buffer.alloc(entry.end - entry.start + 1, 0xee));
      }
    });
    const relay = await o.open();
    assert.ok((await fetchRange(relay, 0, 89999)).equals(data.subarray(0, 90000)));
    const got = await rawRead(relay, '90000-109999');
    assert.equal(got.length, 0, 'nothing of either answer');
    assert.deepEqual(o.reads.slice(1), [[90000, indexEnd - 1], [90000, 109999]]);
  }
});

test('a widened answer that breaks while parked or after it was taken on, and a broken opening, leave only exact requests', {timeout: 30000}, async t => {
  const {data, indexEnd} = syntheticMovie(500000, 499976);
  function watch(relay) {
    const resets = [];
    assert.ok(relay.watch(() => ({observe() {}, reset(reason) { resets.push(reason || 'reset'); }, stop() {}})));
    return resets;
  }

  // 1. Widened, parked, then broken while parked or once the next read took it on.
  for (const when of ['parked', 'taken on']) {
    let widenedRes = null;
    const o = await createOrigin(t, data, {
      handler(req, res, entry) {
        if (entry.index === 0) {
          res.writeHead(206, {'Content-Range': 'bytes 0-89999/' + data.length, 'Content-Length': 90000, ETag: '"s"'});
          res.end(data.subarray(0, 90000));
          return;
        }
        res.writeHead(206, {'Content-Range': `bytes ${entry.start}-${entry.end}/${data.length}`, 'Content-Length': entry.end - entry.start + 1, ETag: '"s"'});
        if (entry.index === 1) { widenedRes = res; res.write(data.subarray(90000, 120000)); return; }
        res.end(data.subarray(entry.start, entry.end + 1));
      }
    });
    const relay = await o.open(), resets = watch(relay);
    assert.ok((await fetchRange(relay, 0, 89999)).equals(data.subarray(0, 90000)));
    assert.ok((await fetchRange(relay, 90000, 109999)).equals(data.subarray(90000, 110000)), when);
    assert.deepEqual(o.reads[1], [90000, indexEnd - 1]);
    assert.equal(o.logs[1].closed, false, 'parked');
    if (when === 'parked') {
      widenedRes.destroy();
      await until(() => o.logs[1].closed, 'parked answer broken');
      await pause(20);
      assert.deepEqual(resets, [], 'told at the next native read');
      assert.ok((await fetchRange(relay, 110000, 150000)).equals(data.subarray(110000, 150001)), when);
      assert.deepEqual(resets, ['reset']);
      assert.equal(o.reads.length, 3);
      assert.ok(o.reads[2][0] > 110000 && o.reads[2][0] <= 120000 && o.reads[2][1] === 150000, String(o.reads[2]));
    } else {
      const taken = fetchRange(relay, 110000, 150000);
      await pause(50);
      assert.equal(o.reads.length, 2, 'it went on with the parked answer');
      widenedRes.write(data.subarray(120000, 130000));
      setTimeout(() => widenedRes.destroy(), 20);
      assert.ok((await taken).equals(data.subarray(110000, 150001)), when);
      assert.equal(o.reads.length, 3);
      assert.ok(o.reads[2][0] > 120000 && o.reads[2][0] <= 130000 && o.reads[2][1] === 150000, String(o.reads[2]));
      assert.deepEqual(resets, ['reset']);
    }
    assert.ok((await fetchRange(relay, 150001, 200000)).equals(data.subarray(150001, 200001)), when);
    assert.deepEqual(o.reads.slice(3), [[150001, 200000]], when);
    relay.close();
  }

  // 2. The opening answer breaks before the player came, while parked, or
  // under the read that took it on: the first retry is exact, and so is
  // every request after it.
  for (const when of ['before the player', 'parked', 'taken on']) {
    let drop = null;
    const upTo = when === 'before the player' ? 70000 : 120000;
    const o = await createOrigin(t, data, {stream(res, entry) {
      if (entry.index === 0) { res.write(data.subarray(0, upTo)); drop = () => res.destroy(); return; }
      res.end(data.subarray(entry.start, entry.end + 1));
    }});
    const relay = await o.open();
    if (when === 'before the player') {
      drop();
      await until(() => o.logs[0].closed, 'opening broken');
      await pause(20);
      assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)), when);
      assert.ok(o.reads[1][0] >= 65536 && o.reads[1][0] <= upTo && o.reads[1][1] === 90000, when + ': ' + o.reads[1]);
    } else {
      assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)), when);
      if (when === 'parked') {
        drop();
        await until(() => o.logs[0].closed, 'opening broken');
        await pause(20);
        assert.ok((await fetchRange(relay, 90001, 200000)).equals(data.subarray(90001, 200001)), when);
      } else {
        const taken = fetchRange(relay, 90001, 200000);
        await pause(50);
        drop();
        assert.ok((await taken).equals(data.subarray(90001, 200001)), when);
      }
      assert.ok(o.reads[1][0] > 90000 && o.reads[1][0] <= upTo && o.reads[1][1] === 200000, when + ': ' + o.reads[1]);
    }
    assert.equal(o.reads.length, 2, when);
    const next = o.reads[1][1] + 1;
    assert.ok((await fetchRange(relay, next, next + 50000)).equals(data.subarray(next, next + 50001)), when);
    assert.deepEqual(o.reads.slice(2), [[next, next + 50000]], when);
    assert.equal(relay.proof().answer, 'interrupted', when);
    relay.close();
  }
});

// The opening answer ends at 89,999 with the opening headers. The widened one
// (the rest of the index) has the widened headers, sends 90,000 to upTo - 1
// and is held open. Every other answer has the later headers and, if bad,
// bytes of another copy.
async function widenedOrigin(t, data, indexEnd, {opening = {}, widened = {}, later = {}, bad = true, upTo = 120000, redirect} = {}) {
  let held = null;
  const o = await createOrigin(t, data, {
    redirect,
    handler(req, res, entry) {
      const head = extra => res.writeHead(206, {'Content-Range': `bytes ${entry.start}-${entry.end}/${data.length}`,
        'Content-Length': entry.end - entry.start + 1, ...extra});
      if (entry.start === 0) {
        res.writeHead(206, {'Content-Range': 'bytes 0-89999/' + data.length, 'Content-Length': 90000, ...opening});
        res.end(data.subarray(0, 90000));
      } else if (entry.start === 90000 && entry.end === indexEnd - 1) {
        head(widened);
        held = res;
        if (upTo === indexEnd) res.end(data.subarray(90000, indexEnd)); else res.write(data.subarray(90000, upTo));
      } else if (o.refuse && o.refuse(entry)) {
        res.writeHead(403).end();
      } else {
        head(later);
        res.end(bad ? Buffer.alloc(entry.end - entry.start + 1, 0xee) : data.subarray(entry.start, entry.end + 1));
      }
    }
  });
  o.breakWidened = () => held.destroy();
  return o;
}

// Another copy of the file: every byte differs.
function otherCopy(data, start, end) {
  const bytes = Buffer.from(data.subarray(start, end + 1));
  for (let i = 0; i < bytes.length; i++) bytes[i] ^= 0xff;
  return bytes;
}
const DATE = {'Last-Modified': 'Mon, 01 Jan 2026 00:00:00 GMT'};

test('without a strong opening tag nothing is widened: absent, weak or date-only answers are asked for exactly, never spliced', {timeout: 30000}, async t => {
  const {data, indexEnd} = syntheticMovie(500000, 499976);
  // The opening ends at 89,999. Every later answer is of another copy, with
  // headers that cannot tell (the same date, a weak tag), or a tag of its own,
  // which is taken as ever where the opening named none.
  for (const [opening, later] of [[{}, {}], [{ETag: 'W/"w"'}, {ETag: 'W/"w"'}], [DATE, DATE],
    [{ETag: 'W/"w"', ...DATE}, {ETag: 'W/"w"', ...DATE}], [{}, {ETag: '"v2"'}], [{}, DATE]]) {
    const label = JSON.stringify([opening, later]);
    const o = await createOrigin(t, data, {handler(req, res, entry) {
      if (entry.index === 0) {
        res.writeHead(206, {'Content-Range': 'bytes 0-89999/' + data.length, 'Content-Length': 90000, ...opening});
        res.end(data.subarray(0, 90000));
        return;
      }
      partial(res, entry, data, later);
      res.end(otherCopy(data, entry.start, entry.end));
    }});
    const relay = await o.open();
    assert.ok((await fetchRange(relay, 0, 89999)).equals(data.subarray(0, 90000)), label);
    // Each body is all of one answer, exactly the range asked for.
    for (const [start, end] of [[90000, 109999], [110000, 149999]]) {
      assert.ok((await fetchRange(relay, start, end)).equals(otherCopy(data, start, end)), label + ' ' + start);
    }
    assert.deepEqual(o.reads.slice(1), [[90000, 109999], [110000, 149999]], label);
    assert.notEqual(relay.proof().basis, 'tag', label);
    relay.close();
  }
});

test('without a strong tag, what a continued read leaves of a chunk stays with its answer: never spliced after a break, the idle limit, a read elsewhere or a reopen', {timeout: 30000}, async t => {
  const {data, indexEnd} = syntheticMovie(500000, 499976);
  // A relay opened again finds this index only once no other one is kept
  // (mp4-startup.js keeps a longer one from before): that one ages out.
  const realNow = Date.now;
  let shift = 0;
  t.after(() => { Date.now = realNow; });
  for (const headers of [{}, {ETag: 'W/"w"'}, DATE, {ETag: '"v1"'}]) {
    const strong = !!headers.ETag && !headers.ETag.startsWith('W/');
    for (const how of ['parked', 'idle', 'jump', 'reopened']) {
      const label = how + ' ' + JSON.stringify(headers);
      // The opening sends 0-119,999 and holds, then 120,000-159,999 once
      // released, and holds again. Every later answer is of another copy
      // with the same headers, unless the strong tag says otherwise.
      let opening = null;
      const o = await createOrigin(t, data, {headers: () => headers, stream(res, entry) {
        if (entry.start === 0) { opening = res; res.write(data.subarray(0, 120000)); return; }
        res.end(strong ? data.subarray(entry.start, entry.end + 1) : otherCopy(data, entry.start, entry.end));
      }});
      const by = shift += 600000;
      Date.now = () => realNow() + by;
      let relay;
      try { relay = await o.open(how === 'idle' ? {indexBridgeIdleMs: 40} : {}); } finally { Date.now = realNow; }
      assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)), label);
      // Goes on with the parked opening, which then sends 40,000 bytes at once:
      // this read takes 5,001 of them.
      const second = fetchRange(relay, 90001, 125000);
      await pause(50);
      opening.write(data.subarray(120000, 160000));
      assert.ok((await second).equals(data.subarray(90001, 125001)), label);
      assert.equal(o.reads.length, 1, label);
      assert.equal(o.logs[0].closed, false, label + ': parked');
      if (how === 'parked') {
        opening.destroy();
        await until(() => o.logs[0].closed, 'parked answer broken');
        await pause(20);
      } else if (how === 'idle') {
        await until(() => o.logs[0].closed, 'idle bridge given up');
      } else if (how === 'jump') {
        const away = await fetchRange(relay, 300000, 310000);
        assert.ok(away.equals(strong ? data.subarray(300000, 310001) : otherCopy(data, 300000, 310000)), label);
        assert.equal(o.logs[0].closed, true, label);
      } else {
        relay.close();
        await until(() => o.logs[0].closed, 'first relay closed');
        relay = await o.open();
        assert.equal(relay.partialCacheHit, true, label);
        // What the second read took, and nothing past it, unless the tag names the copy.
        if (strong) assert.ok(relay.indexInitialBytes > 125001, label + ': ' + relay.indexInitialBytes);
        else assert.equal(relay.indexInitialBytes, 125001, label);
      }
      const got = await rawRead(relay, '125001-170000'), exact = o.reads[o.reads.length - 1];
      if (strong) {
        // The rest of the chunk was kept: only what is missing is asked for,
        // with the rest of the index unless the opening broke.
        assert.ok(got.equals(data.subarray(125001, 170001)), label);
        assert.ok(exact[0] > 125001 && exact[0] <= 160000, label + ': ' + exact);
        assert.equal(exact[1], how === 'parked' ? 170000 : indexEnd - 1, label);
      } else {
        // Exactly the range, all of it of the later answer.
        assert.deepEqual(exact, [125001, 170000], label);
        assert.ok(got.equals(otherCopy(data, 125001, 170000)), label + ': one answer');
      }
      relay.close();
    }
  }
});

test('a widened answer from an address signed anew keeps nothing past its read in the index, and the bridge goes on with it', {timeout: 30000}, async t => {
  const {data, indexEnd} = syntheticMovie(500000, 499976);
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; });
  for (const when of ['parked', 'taken on']) {
    // The opening, of a copy named "s", ends at 89,999. The widened answer has
    // the same tag at another address, sends 90,000-119,999 and holds. Later
    // ones: the same tag, of another copy.
    let held = null;
    const s = {ETag: '"s"'};
    const o = await createOrigin(t, data, {redirect: n => '/signed/' + n, handler(req, res, entry) {
      if (entry.index === 0) {
        res.writeHead(206, {'Content-Range': 'bytes 0-89999/' + data.length, 'Content-Length': 90000, ...s});
        res.end(data.subarray(0, 90000));
      } else if (entry.end === indexEnd - 1 && entry.start === 90000) {
        partial(res, entry, data, s);
        held = res;
        res.write(data.subarray(90000, 120000));
      } else {
        partial(res, entry, data, s);
        res.end(otherCopy(data, entry.start, entry.end));
      }
    }});
    const relay = await o.open();
    assert.ok((await fetchRange(relay, 0, 89999)).equals(data.subarray(0, 90000)));
    // The remembered redirect aged out: the widened request resolves another.
    Date.now = () => realNow() + 15000;
    try {
      assert.ok((await fetchRange(relay, 90000, 109999)).equals(data.subarray(90000, 110000)), when);
    } finally { Date.now = realNow; }
    assert.deepEqual(o.reads[1], [90000, indexEnd - 1]);
    assert.deepEqual(o.logs.map(entry => entry.url), ['/signed/0', '/signed/1'], when);
    assert.equal(relay.proof().resource, 'address');
    assert.equal(o.logs[1].closed, false, 'parked');
    if (when === 'parked') {
      held.destroy();
      await until(() => o.logs[1].closed, 'parked answer broken');
      await pause(20);
      // Exactly the range, from a fresh redirect, all of one answer.
      assert.ok((await fetchRange(relay, 110000, 149999)).equals(otherCopy(data, 110000, 149999)), when);
      assert.deepEqual(o.reads.slice(2), [[110000, 149999]], when);
      assert.equal(o.logs[2].url, '/signed/2');
    } else {
      // The next reads get the rest of the widened answer, one after the other.
      const taken = fetchRange(relay, 110000, 149999);
      await pause(50);
      held.end(data.subarray(120000, indexEnd));
      assert.ok((await taken).equals(data.subarray(110000, 150000)), when);
      assert.ok((await fetchRange(relay, 150000, 199999)).equals(data.subarray(150000, 200000)), when);
      assert.equal(o.reads.length, 2, when);
    }
    // Never widened again.
    assert.ok((await fetchRange(relay, 300000, 349999)).equals(otherCopy(data, 300000, 349999)), when);
    assert.deepEqual(o.reads[o.reads.length - 1], [300000, 349999], when);
    relay.close();
  }
});

test('a long answer that broke leaves its redirect behind: the next exact request asks the origin afresh, once', {timeout: 30000}, async t => {
  const {data, indexEnd} = syntheticMovie(500000, 499976);
  const urls = o => o.logs.map(entry => entry.url);
  function watch(relay) {
    const resets = [];
    assert.ok(relay.watch(() => ({observe() {}, reset(reason) { resets.push(reason || 'reset'); }, stop() {}})));
    return resets;
  }

  // 1. A widened answer parked, then broken. The redirect it came from would
  // refuse now: a request there would be one more, rejected.
  for (const when of ['parked', 'taken on']) {
    let broken = false;
    const o = await widenedOrigin(t, data, indexEnd, {opening: {ETag: '"s"'}, widened: {ETag: '"s"'}, later: {ETag: '"s"'}, bad: false,
      redirect: n => '/signed/' + n});
    o.refuse = entry => broken && entry.url === '/signed/0';
    const relay = await o.open(), resets = watch(relay);
    assert.ok((await fetchRange(relay, 0, 89999)).equals(data.subarray(0, 90000)));
    assert.ok((await fetchRange(relay, 90000, 109999)).equals(data.subarray(90000, 110000)));
    assert.deepEqual(urls(o), ['/signed/0', '/signed/0'], 'the widened request reused the redirect');
    if (when === 'parked') {
      o.breakWidened();
      broken = true;
      await until(() => o.logs[1].closed, 'parked answer broken');
      await pause(20);
      assert.ok((await fetchRange(relay, 110000, 149999)).equals(data.subarray(110000, 150000)), when);
    } else {
      const taken = fetchRange(relay, 110000, 149999);
      await pause(50);
      broken = true;
      o.breakWidened();
      assert.ok((await taken).equals(data.subarray(110000, 150000)), when);
    }
    assert.deepEqual(urls(o), ['/signed/0', '/signed/0', '/signed/2'], when);
    assert.ok(o.reads[2][0] >= 110000 && o.reads[2][0] <= 120000 && o.reads[2][1] === 149999, when + ': ' + o.reads[2]);
    // Told of the break, at the next native read once parked, and then of
    // the address signed anew (the first ends a capture, frame-capture.js).
    const told = ['reset', 'resource'];
    assert.deepEqual(resets, told, when);
    assert.ok((await fetchRange(relay, 150000, indexEnd - 1)).equals(data.subarray(150000, indexEnd)), when);
    assert.deepEqual(urls(o).slice(3), ['/signed/3'], when);
    await until(() => relay.delivery.index, 'index summary');
    // Widened, exact and the rest: no rejected attempt among them.
    assert.equal(relay.delivery.index.requests, 3, when);
    assert.deepEqual(resets, told, when);
    relay.close();
  }

  // 2. The opening answer breaks before the player came, or while parked.
  for (const when of ['before the player', 'parked']) {
    for (const tag of ['"s"', null]) {
      let drop = null, broken = false;
      const o = await createOrigin(t, data, {
        redirect: n => '/signed/' + n,
        headers: () => tag ? {ETag: tag} : {},
        stream(res, entry) {
          if (entry.index === 0) { res.write(data.subarray(0, 120000)); drop = () => { broken = true; res.destroy(); }; return; }
          if (broken && entry.url === '/signed/0') { res.destroy(); return; }
          res.end(data.subarray(entry.start, entry.end + 1));
        }
      });
      const relay = await o.open(), label = when + ' ' + tag;
      if (when === 'parked') assert.ok((await fetchRange(relay, 0, 90000)).equals(data.subarray(0, 90001)), label);
      drop();
      await until(() => o.logs[0].closed, 'opening broken');
      await pause(20);
      const start = when === 'parked' ? 90001 : 0;
      assert.ok((await fetchRange(relay, start, 200000)).equals(data.subarray(start, 200001)), label);
      assert.deepEqual(urls(o), ['/signed/0', '/signed/1'], label);
      assert.ok((await fetchRange(relay, 200001, indexEnd - 1)).equals(data.subarray(200001, indexEnd)), label);
      assert.deepEqual(urls(o), ['/signed/0', '/signed/1', '/signed/2'], label);
      await until(() => relay.delivery.index, 'index summary');
      assert.equal(relay.delivery.index.requests, 2, label);
      assert.equal(relay.proof().answer, 'interrupted', label);
      relay.close();
    }
  }
});

test('a parked bridge that a read met from memory gives up closes before the next read asks the origin', {timeout: 20000}, async t => {
  const {data} = syntheticMovie(400000);
  for (let run = 0; run < 5; run++) {
    const o = await createOrigin(t, data, {stream: holdOpening(data, 140000)});
    const relay = await o.open();
    assert.ok((await fetchRange(relay, 0, 100000)).equals(data.subarray(0, 100001)));
    assert.equal(o.logs[0].closed, false, 'parked');
    // Met from memory, then at once a read that needs the origin.
    const [first, second] = await pipelined(relay, ['0-1000', '100001-200000']);
    assert.ok(first.equals(data.subarray(0, 1001)));
    assert.ok(second.equals(data.subarray(100001, 200001)));
    assert.equal(o.reads.length, 2);
    assert.deepEqual(activeAtStart(o), [0, 0], 'run ' + run);
    relay.close();
  }
});
