'use strict';
// Offline stand-ins for the scene facts tests: https.request that answers
// from a function, and made-up search results for a made-up title.
const { EventEmitter } = require('node:events');
const zlib = require('node:zlib');

// answer(call) gives {status, json, raw, headers, gzip, hang, delay, error}. call has
// what was sent: {host, path, method, headers, body}.
function fakeRequest(answer) {
  const calls = [];
  function request(options) {
    const outgoing = new EventEmitter(), call = { host: options.host, path: options.path, method: options.method, headers: options.headers, port: options.port, destroyed: false };
    outgoing.destroy = () => { call.destroyed = true; };
    outgoing.end = data => {
      call.body = data ? JSON.parse(data.toString()) : null;
      calls.push(call);
      const reply = answer(call) || {};
      if (reply.hang) return;
      (reply.delay ? run => setTimeout(run, reply.delay) : setImmediate)(() => {
        if (reply.error) { outgoing.emit('error', new Error('secret detail')); return; }
        const response = new EventEmitter();
        response.statusCode = reply.status || 200;
        response.headers = reply.headers || {};
        response.resume = () => {};
        outgoing.emit('response', response);
        let raw = Buffer.from(reply.raw === undefined ? JSON.stringify(reply.json || {}) : reply.raw);
        if (reply.gzip) { raw = zlib.gzipSync(raw); response.headers['content-encoding'] = 'gzip'; }
        response.emit('data', raw);
        response.emit('end');
      });
    };
    return outgoing;
  }
  return { request, calls };
}

const page = (title, url, ...snippets) => ({ title, url, description: snippets[0], extra_snippets: snippets.slice(1), family_friendly: true });
const brave = results => ({ json: { type: 'search', web: { results } } });
const claude = clues => ({ json: { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ clues }) }] } });

// "Glass Harbor" (2031) is not a real film.
const PAGES = [
  page('Glass Harbor (film) - Wikipedia', 'https://en.wikipedia.org/wiki/Glass_Harbor_(film)',
    '<strong>Glass Harbor</strong> is a 2031 drama film. The film was shot in Aveiro, Portugal. Cinematography was by Lena Ortqvist.',
    'The lighthouse scene of Glass Harbor was filmed at Barra Point, Portugal. The sword used in Glass Harbor was made by Tomas Verrin.')
];

const work = over => Object.assign({ kind: 'movie', title: 'Glass Harbor', altTitles: [], year: 2031, imdbId: 'tt9900001', cut: '' }, over);
const facts = over => Object.assign({ v: 1, language: 'en', work: work(), scene: { time: 600, duration: 7200 },
  consent: { disclosure: null, research: null, frame: false, dialogue: false } }, over);

// The smallest thing that passes for a JPEG.
const JPEG = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(120, 7), Buffer.from([0xff, 0xd9])]).toString('base64');

module.exports = { fakeRequest, page, brave, claude, PAGES, work, facts, JPEG };
