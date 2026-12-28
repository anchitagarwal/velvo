// SPDX-License-Identifier: GPL-3.0-or-later
// The certificate this service proves itself with, and the public CA
// certificate a TV can be given. Nothing is created or trusted here: the
// owner brings the files, and the service does not start without valid ones.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');

const NAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const BLOCK = /-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----/g;

function readText(file, what, secret) {
  let info;
  try { info = fs.statSync(file); } catch (_) { throw new Error(what + ' cannot be read: ' + file); }
  if (!info.isFile() || info.size > 65536) throw new Error(what + ' is not a usable file: ' + file);
  if (secret && info.mode & 0o077) throw new Error(what + ' can be read by others. Run: chmod 600 "' + file + '"');
  try { return fs.readFileSync(file, 'utf8'); } catch (_) { throw new Error(what + ' cannot be read: ' + file); }
}

function certificates(text) {
  try { return (text.match(BLOCK) || []).map(block => new crypto.X509Certificate(block)); } catch (_) { return []; }
}

// {cert, key, until} for the server if the chain, the key and the name fit
// together today. Whether a TV trusts the chain is decided on the TV.
function checkTls({cert, key, name, now = Date.now()}) {
  const chain = certificates(cert), leaf = chain[0];
  if (!leaf) throw new Error('The certificate file holds no certificate.');
  let own;
  try { own = crypto.createPrivateKey(key); } catch (_) { throw new Error('The key file holds no usable private key.'); }
  if (!leaf.checkPrivateKey(own)) throw new Error('The key does not belong to the certificate.');
  if (!NAME.test(name) || !leaf.checkHost(name, {subject: 'never'})) throw new Error('The certificate is not for the name ' + name + '.');
  if (leaf.ca) throw new Error('This is a CA certificate. Use one issued for ' + name + '.');
  chain.forEach((entry, i) => {
    if (now < Date.parse(entry.validFrom) || now >= Date.parse(entry.validTo)) throw new Error('A certificate in the chain has expired or is not valid yet.');
    if (i && !(chain[i - 1].checkIssued(entry) && chain[i - 1].verify(entry.publicKey))) throw new Error('The certificates are not in order: each must be issued by the next.');
  });
  return {cert, key, until: new Date(leaf.validTo).toISOString().slice(0, 10), last: chain[chain.length - 1]};
}

const loadTls = settings => checkTls({cert: readText(settings.cert, 'The certificate'), key: readText(settings.key, 'The key', true), name: settings.name});

// The one public CA certificate in a file as base64 DER, for typing or
// pasting on the TV. A file that also holds a key is refused as a whole.
function publicCa(text) {
  const found = certificates(text);
  if (/PRIVATE KEY/.test(text)) throw new Error('This file holds a private key. Give the public CA certificate only.');
  if (found.length !== 1 || !found[0].ca) throw new Error('Give a file with exactly one CA certificate.');
  return found[0];
}
const loadCa = file => publicCa(readText(file, 'The CA certificate'));

module.exports = {NAME, checkTls, loadTls, publicCa, loadCa};
