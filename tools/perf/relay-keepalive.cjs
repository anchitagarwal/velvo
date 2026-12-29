#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Reproducible offline loopback benchmark comparing sequential exact byte
// ranges through the real VOD relay (service/vod-relay.js) with and without
// upstream keep-alive reuse over HTTP and HTTPS (ephemeral in-memory synthetic
// certificate). Reports connection counts, TLS handshakes, latency and verifies
// byte-identical output. Counts are those of every run (one value when all
// agree, else each run's), and the tool fails if any run made other than one
// origin request per range, or other than one connection (and HTTPS handshake)
// with reuse and one per range without. Never fails on noisy speed thresholds.
// Usage: node tools/perf/relay-keepalive.cjs [ranges=24] [runs=5]
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const {performance} = require('node:perf_hooks');
const {openRelay} = require('../../service/vod-relay');

function der(tag, ...parts) {
  const body = Buffer.concat(parts.map(part => Buffer.isBuffer(part) ? part : Buffer.from(part)));
  const size = body.length;
  const length = size < 128 ? [size] : size < 256 ? [0x81, size] : [0x82, size >> 8, size & 255];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}
const sequence = (...parts) => der(0x30, ...parts);
const oid = hex => der(0x06, Buffer.from(hex, 'hex'));
const ECDSA = sequence(oid('2a8648ce3d040302'));
const named = value => sequence(der(0x31, sequence(oid('550403'), der(0x0c, value))));
const time = at => der(0x18, new Date(at).toISOString().replace(/[-:T]|\.\d+/g, ''));
const extension = (id, critical, value) => sequence(oid(id), ...(critical ? [Buffer.from([1, 1, 255])] : []), der(0x04, value));
const pem = bytes => '-----BEGIN CERTIFICATE-----\n' + bytes.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END CERTIFICATE-----\n';

function issue({subject, issuer = null, dns = [], ips = [], ca = false}) {
  const day = 86400000;
  const {publicKey, privateKey} = crypto.generateKeyPairSync('ec', {namedCurve: 'P-256'});
  const extensions = [
    extension('551d13', true, ca ? sequence(Buffer.from([1, 1, 255])) : sequence()),
    extension('551d0f', true, ca ? Buffer.from([3, 2, 1, 6]) : Buffer.from([3, 2, 7, 0x80]))
  ];
  const sans = [...dns.map(name => der(0x82, name)), ...ips.map(octets => der(0x87, Buffer.from(octets)))];
  if (sans.length) extensions.push(extension('551d11', false, sequence(...sans)));
  const body = sequence(
    der(0xa0, Buffer.from([2, 1, 2])),
    der(0x02, Buffer.concat([Buffer.from([1]), crypto.randomBytes(8)])),
    ECDSA,
    named(issuer ? issuer.subject : subject),
    sequence(time(Date.now() - day), time(Date.now() + 30 * day)),
    named(subject),
    publicKey.export({type: 'spki', format: 'der'}),
    der(0xa3, sequence(...extensions))
  );
  const bytes = sequence(body, ECDSA, der(0x03, Buffer.from([0]), crypto.sign('sha256', body, issuer ? issuer.privateKey : privateKey)));
  return {subject, privateKey, cert: pem(bytes), key: privateKey.export({type: 'pkcs8', format: 'pem'})};
}

const CA = issue({subject: 'Benchmark Loopback CA', ca: true});
const LEAF = issue({subject: '127.0.0.1', issuer: CA, dns: ['localhost'], ips: [[127, 0, 0, 1]]});

const INDEX_SIZE = 128 * 1024;
const INDEX_END = INDEX_SIZE + 24;
const CHUNK_SIZE = 32 * 1024;

function buildMedia(ranges) {
  const mediaSize = ranges * CHUNK_SIZE + 65536;
  const content = Buffer.alloc(INDEX_END + mediaSize);
  for (let i = 0; i < content.length; i++) content[i] = (i * 17 + 3) % 251;
  content.writeUInt32BE(24, 0);
  content.write('ftyp', 4);
  content.writeUInt32BE(INDEX_SIZE, 24);
  content.write('moov', 28);
  content.writeUInt32BE(mediaSize, INDEX_END);
  content.write('mdat', INDEX_END + 4);
  return content;
}

async function runOnce(data, {secure, reuse, ranges}) {
  let connections = 0, tlsHandshakes = 0, rangeRequests = 0;
  const handler = (req, res) => {
    if (req.url === '/movie') {
      res.writeHead(302, {Location: '/signed', 'Content-Length': '0'}).end();
      return;
    }
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const start = Number(m[1]), end = Math.min(m[2] ? Number(m[2]) : data.length - 1, data.length - 1);
    rangeRequests++;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${data.length}`,
      'Content-Length': String(end - start + 1),
      ETag: '"bench"'
    });
    res.end(data.subarray(start, end + 1));
  };
  const server = secure
    ? https.createServer({cert: LEAF.cert, key: LEAF.key}, handler)
    : http.createServer(handler);
  server.on('connection', () => { connections++; });
  if (secure) server.on('secureConnection', () => { tlsHandshakes++; });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const originUrl = `${secure ? 'https' : 'http'}://127.0.0.1:${server.address().port}/movie`;
  const relay = await openRelay(originUrl, 'video/mp4', null, 'Velvo', {
    fastStart: true,
    keepAlive: reuse,
    ca: secure ? CA.cert : null
  });
  // Discard retained initial response by completing a short head read first so
  // the timed loop measures pure sequential exact range transfers.
  const head = await fetch(relay.url, {headers: {Range: `bytes=0-${INDEX_END - 1}`}});
  assert.equal(head.status, 206);
  const headBytes = Buffer.from(await head.arrayBuffer());
  assert.ok(headBytes.equals(data.subarray(0, INDEX_END)));

  const connBefore = connections, tlsBefore = tlsHandshakes, reqBefore = rangeRequests;
  const hash = crypto.createHash('sha256');
  const t0 = performance.now();
  for (let i = 0; i < ranges; i++) {
    const start = INDEX_END + i * CHUNK_SIZE;
    const end = start + CHUNK_SIZE - 1;
    const response = await fetch(relay.url, {headers: {Range: `bytes=${start}-${end}`}});
    assert.equal(response.status, 206);
    const body = Buffer.from(await response.arrayBuffer());
    assert.ok(body.equals(data.subarray(start, end + 1)), `byte mismatch at range ${i}`);
    hash.update(body);
  }
  const elapsedMs = performance.now() - t0;
  const seqConnections = connections - connBefore;
  const seqTlsHandshakes = tlsHandshakes - tlsBefore;
  const seqRangeRequests = rangeRequests - reqBefore;
  relay.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  return {
    elapsedMs,
    seqConnections,
    seqTlsHandshakes,
    seqRangeRequests,
    totalConnections: connections,
    totalTlsHandshakes: tlsHandshakes,
    digest: hash.digest('hex').slice(0, 16)
  };
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Every run's count, not the first run's: one value when all runs agree, else
// every run's value in order, so variation shows instead of hiding.
function counted(values) {
  return values.every(value => value === values[0]) ? values[0] : values;
}

// What each run must have done, whatever its speed: one origin request per
// range, and with reuse one connection (and for HTTPS one handshake) for all
// of them, without it one per range.
function checkCounts(results, {secure, reuse, ranges}) {
  const connections = reuse ? 1 : ranges;
  results.forEach((one, run) => {
    const label = `${secure ? 'https' : 'http'} reuse=${reuse} run ${run + 1}`;
    assert.equal(one.seqRangeRequests, ranges, `${label}: origin range requests`);
    assert.equal(one.seqConnections, connections, `${label}: connections`);
    assert.equal(one.seqTlsHandshakes, secure ? connections : 0, `${label}: TLS handshakes`);
  });
}

(async () => {
  const ranges = Number(process.argv[2]) || 24;
  const runs = Number(process.argv[3]) || 5;
  const data = buildMedia(ranges);
  const expectedHash = crypto.createHash('sha256')
    .update(data.subarray(INDEX_END, INDEX_END + ranges * CHUNK_SIZE))
    .digest('hex')
    .slice(0, 16);

  for (const secure of [false, true]) {
    for (const reuse of [false, true]) {
      const results = [];
      for (let i = 0; i < runs; i++) {
        const one = await runOnce(data, {secure, reuse, ranges});
        assert.equal(one.digest, expectedHash, 'digest mismatch');
        results.push(one);
      }
      const latencies = results.map(r => r.elapsedMs);
      const counts = {
        rangeRequests: counted(results.map(r => r.seqRangeRequests)),
        connections: counted(results.map(r => r.seqConnections)),
        tlsHandshakes: counted(results.map(r => r.seqTlsHandshakes))
      };
      // Print before checking, so a failing run's counts are seen.
      console.log(JSON.stringify({
        scheme: secure ? 'https' : 'http',
        reuse,
        ranges,
        runs,
        ...counts,
        medianMs: Number(median(latencies).toFixed(2)),
        minMs: Number(Math.min(...latencies).toFixed(2)),
        maxMs: Number(Math.max(...latencies).toFixed(2)),
        digest: expectedHash,
        identicalBytes: true
      }));
      checkCounts(results, {secure, reuse, ranges});
    }
  }
  console.log(JSON.stringify({countsCheckedEveryRun: true, runsPerMode: runs}));
})().catch(error => {
  console.error(error && error.message || error);
  process.exitCode = 1;
});
