'use strict';
// Throwaway certificates for the scene facts tests. Keys are made in memory
// for one run, are never written into the repository, and nothing here touches
// the certificates this machine trusts.
const crypto = require('node:crypto');
const https = require('node:https');

const NAME = 'mac.home.arpa', ADDRESS = '192.168.1.20';

function der(tag, ...parts) {
  const body = Buffer.concat(parts.map(part => Buffer.isBuffer(part) ? part : Buffer.from(part))), size = body.length;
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

const DAY = 86400000;
// {cert, key, der}: a certificate for names, by issuer or by itself.
function issue({ subject, issuer = null, names = [], ca = false, from = Date.now() - DAY, to = Date.now() + 30 * DAY }) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const extensions = [extension('551d13', true, ca ? sequence(Buffer.from([1, 1, 255])) : sequence()), extension('551d0f', true, ca ? Buffer.from([3, 2, 1, 6]) : Buffer.from([3, 2, 7, 0x80]))];
  if (names.length) extensions.push(extension('551d11', false, sequence(...names.map(name => der(0x82, name)))));
  const body = sequence(der(0xa0, Buffer.from([2, 1, 2])), der(0x02, Buffer.concat([Buffer.from([1]), crypto.randomBytes(8)])), ECDSA, named(issuer ? issuer.subject : subject),
    sequence(time(from), time(to)), named(subject), publicKey.export({ type: 'spki', format: 'der' }), der(0xa3, sequence(...extensions)));
  const bytes = sequence(body, ECDSA, der(0x03, Buffer.from([0]), crypto.sign('sha256', body, issuer ? issuer.privateKey : privateKey)));
  return { subject, privateKey, der: bytes, cert: pem(bytes), key: privateKey.export({ type: 'pkcs8', format: 'pem' }), base64: bytes.toString('base64') };
}
const authority = (subject = 'Fixture CA') => issue({ subject, ca: true });

const CA = authority(), LEAF = issue({ subject: NAME, issuer: CA, names: [NAME] });

// https.request for the TV service that leads its private address to this
// machine. Only the address changes, never how the certificate is checked.
const loopback = (seen = []) => options => { seen.push(options); return https.request({ ...options, host: '127.0.0.1' }); };

module.exports = { NAME, ADDRESS, CA, LEAF, authority, issue, loopback };
