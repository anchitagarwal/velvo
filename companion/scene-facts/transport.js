// SPDX-License-Identifier: GPL-3.0-or-later
// The only way out of this service: one bounded JSON exchange with one of the
// hosts below. Redirects are never followed, nothing is retried, and an error
// carries a code only, never an address, header or body.
'use strict';

const https = require('node:https');
const zlib = require('node:zlib');

const WIKIDATA = 'www.wikidata.org', HOSTS = ['api.search.brave.com', 'api.anthropic.com', WIKIDATA];

// Retry-After is a number of seconds or a date.
function wait(value) {
  if (/^\d{1,9}$/.test(value)) return +value;
  const at = /^[A-Z][a-z]{2}, \d\d [A-Z][a-z]{2} \d{4} \d\d:\d\d:\d\d GMT$/.test(value) ? Date.parse(value) : NaN;
  return Number.isNaN(at) ? 0 : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

// retry: the seconds after which a provider that refused wants to be asked again.
class ProviderError extends Error {
  constructor(code, retry = 0) { super(code); this.code = code; this.retry = retry; }
}

// request is https.request, or a stand-in for tests. live says which.
function createTransport(request = https.request) {
  return Object.assign(function exchange({host, path, method = 'GET', headers = {}, body = null, timeout = 8000, maxBytes = 512 * 1024, signal}) {
    if (!HOSTS.includes(host) || !path.startsWith('/')) return Promise.reject(new ProviderError('response'));
    return new Promise((resolve, reject) => {
      let settled = false, outgoing = null;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', cancel);
        if (error && outgoing) outgoing.destroy();
        if (error) reject(error); else resolve(value);
      };
      const fail = (code, retry) => finish(new ProviderError(code, retry)), cancel = () => fail('canceled');
      const timer = setTimeout(() => fail('timeout'), timeout);
      if (signal && signal.aborted) { cancel(); return; }
      if (signal) signal.addEventListener('abort', cancel);
      const data = body === null ? null : Buffer.from(JSON.stringify(body));
      try {
        outgoing = request({host, port: 443, path, method, headers: {Accept: 'application/json', 'Accept-Encoding': 'gzip', ...headers,
          ...(data ? {'Content-Type': 'application/json', 'Content-Length': data.length} : {})}});
      } catch (_) { fail('network'); return; }
      outgoing.on('error', () => fail('network'));
      outgoing.on('response', response => {
        const status = response.statusCode;
        response.on('error', () => fail('network'));
        response.on('aborted', () => fail('network'));
        // Any other status, a redirect included, ends here.
        if (status !== 200) {
          response.resume();
          // Wikimedia also says with 503 that it wants to be asked less.
          fail(status === 401 || status === 403 ? 'auth' : status === 429 || status === 529 || status === 503 && host === WIKIDATA ? 'limit' : 'response', wait(response.headers['retry-after']));
          return;
        }
        const chunks = [];
        let size = 0;
        response.on('data', chunk => {
          size += chunk.length;
          if (size > maxBytes) fail('response'); else chunks.push(chunk);
        });
        response.on('end', () => {
          try {
            const raw = Buffer.concat(chunks), gzip = /^gzip$/i.test(response.headers['content-encoding'] || '');
            finish(null, JSON.parse((gzip ? zlib.gunzipSync(raw, {maxOutputLength: maxBytes}) : raw).toString('utf8')));
          } catch (_) { fail('response'); }
        });
      });
      outgoing.end(data);
    });
  }, {live: request === https.request});
}

module.exports = {createTransport, ProviderError, HOSTS};
