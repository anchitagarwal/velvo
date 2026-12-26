#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline loopback timing of MP4 index delivery through the real relay
// (service/vod-relay.js). A local origin serves a synthetic 1 MiB front
// index, optionally delaying each response's headers, and native-style
// reads fetch it in one range or in eight sequential ranges, optionally
// paced. Prints the relay's own delivery summary (counts, bytes and
// milliseconds) per case. Nothing leaves the machine and nothing fails on
// timing. Usage: node tools/perf/relay-index-delivery.cjs [latencyMs=0,100]
'use strict';
const http = require('node:http');
const {openRelay} = require('../../service/vod-relay');

const INDEX = 1024 * 1024, END = INDEX + 24;
function movie() {
  const content = Buffer.alloc(END + 400000);
  for (let i = 0; i < content.length; i++) content[i] = i % 251;
  content.writeUInt32BE(24, 0); content.write('ftyp', 4);
  content.writeUInt32BE(INDEX, 24); content.write('moov', 28);
  content.writeUInt32BE(400000, END); content.write('mdat', END + 4);
  return content;
}

async function run(latency, reads, gap) {
  const data = movie();
  let requests = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/movie') { res.writeHead(302, {Location:'/signed'}).end(); return; }
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
    const start = +a, end = b ? +b : data.length - 1;
    requests++;
    setTimeout(() => {
      res.writeHead(206, {'Content-Range':'bytes ' + start + '-' + end + '/' + data.length, 'Content-Length':end - start + 1});
      res.end(data.subarray(start, end + 1));
    }, requests === 1 ? 0 : latency);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  let summary = null;
  const relay = await openRelay('http://127.0.0.1:' + server.address().port + '/movie', 'video/mp4', null, 'Velvo',
    {fastStart:true, onDelivery:(phase, values) => { if (phase === 'index') summary = values; }});
  const step = Math.ceil(END / reads), started = Date.now();
  for (let start = 0; start < END; start += step) {
    const end = Math.min(start + step, END) - 1;
    const response = await fetch(relay.url, {headers:{Range:'bytes=' + start + '-' + end}});
    await response.arrayBuffer();
    if (gap && end + 1 < END) await new Promise(r => setTimeout(r, gap));
  }
  const wall = Date.now() - started;
  // The summary follows the last native response finishing.
  for (let n = 0; n < 200 && !summary; n++) await new Promise(r => setTimeout(r, 5));
  relay.close();
  server.closeAllConnections();
  server.close();
  return {latencyMs:latency, reads, paceMs:gap, wallMs:wall, durationMs:summary.durationMs, requests:summary.requests,
    waitMs:summary.waitMs, maxWaitMs:summary.maxWaitMs, responseWaitMs:summary.responseWaitMs, gapMs:summary.gapMs, drainMs:summary.drainMs,
    cacheBytes:summary.cacheBytes, upstreamBytes:summary.upstreamBytes};
}

(async () => {
  const latencies = (process.argv[2] || '0,100').split(',').map(Number);
  for (const latency of latencies) {
    for (const [reads, gap] of [[1, 0], [8, 0], [8, 40]]) console.log(JSON.stringify(await run(latency, reads, gap)));
  }
})();
