// SPDX-License-Identifier: GPL-3.0-or-later
// Settings, keys and paired players, kept on this Mac only and outside the
// repository. Files with secrets are readable by their owner alone.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {NAME} = require('./certificate');

const HOME = process.env.SCENE_FACTS_HOME || path.join(os.homedir(), '.config', 'velvo-scene-facts');
const MAX_CLIENTS = 8;

// Addresses of a home network or this machine. Nothing else is ever bound.
function privateAddress(host) {
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(host));
  if (!parts || parts.slice(1).some(part => +part > 255 || String(+part) !== part)) return false;
  const a = +parts[1], b = +parts[2];
  return a === 127 || a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168;
}

function open(home = HOME) {
  const file = name => path.join(home, name);
  function write(name, value) {
    fs.mkdirSync(home, {recursive: true, mode: 0o700});
    const temporary = file(name + '.' + process.pid + '.tmp');
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', {mode: 0o600});
    fs.renameSync(temporary, file(name));
  }
  function read(name, fallback, secret) {
    let info;
    try { info = fs.lstatSync(file(name)); } catch (_) { return fallback; }
    if (!info.isFile() || info.size > 65536) throw new Error(name + ' is not a usable file.');
    if (secret && info.mode & 0o077) throw new Error(name + ' can be read by others. Run: chmod 600 "' + file(name) + '"');
    try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch (_) { throw new Error(name + ' is not valid JSON.'); }
  }

  function settings() {
    const value = read('config.json', null);
    if (!value) return null;
    const research = value.research || {}, analysis = value.analysis || {}, local = value.local || {}, list = given => Array.isArray(given) ? given : [];
    if (!/^[a-f0-9]{8,32}$/.test(value.instance) || !privateAddress(value.host) || !Number.isInteger(value.port) || value.port < 1024 || value.port > 65535 ||
        !list(value.sources).every(host => /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(host)) || value.revision != null && !(Number.isInteger(value.revision) && value.revision >= 0) ||
        analysis.model != null && !/^[a-z0-9][a-z0-9.-]{2,80}$/.test(analysis.model) ||
        local.program != null && !/^[a-f0-9]{64}$/.test(local.program) ||
        value.dailyCalls != null && !(Number.isInteger(value.dailyCalls) && value.dailyCalls >= 0 && value.dailyCalls <= 5000)) throw new Error('config.json holds an unusable setting.');
    if (!NAME.test(value.name) || ![value.cert, value.key].every(file => typeof file === 'string' && path.isAbsolute(file))) throw new Error('No certificate is set up. Run init again with --name, --cert and --key.');
    return {instance: value.instance, revision: value.revision || 0, host: value.host, port: value.port, name: value.name, cert: value.cert, key: value.key, sources: list(value.sources),
      dailyCalls: value.dailyCalls == null ? 200 : value.dailyCalls,
      research: {enabled: research.enabled === true, provider: research.provider || 'brave', extraSnippets: research.extraSnippets === true},
      analysis: {enabled: analysis.enabled === true, provider: analysis.provider || 'anthropic', model: analysis.model || null},
      // Clues from this Mac alone. program is the hash of the one that was built.
      local: {enabled: local.enabled === true, preview: local.preview === true, program: local.program || null}};
  }

  const hash = token => crypto.createHash('sha256').update(token).digest();
  function clients() {
    const list = read('clients.json', [], true);
    return Array.isArray(list) ? list.filter(entry => entry && /^[a-f0-9]{8}$/.test(entry.id) && /^[a-f0-9]{64}$/.test(entry.hash)) : [];
  }

  return {
    home, notes: file('notes'), settings, clients,
    // Another address or name is another service to a player, so the paired
    // ones end with it. Returns false if there was another one before.
    init({host, port, name, cert, key}) {
      if (!privateAddress(host)) throw new Error('Use an address of your home network, such as 192.168.1.20.');
      const now = read('config.json', {}) || {}, same = now.host === host && now.port === port && now.name === name && !!now.instance;
      write('config.json', {...now, instance: same ? now.instance : crypto.randomBytes(8).toString('hex'), revision: now.revision || 0, host, port,
        name, cert: path.resolve(String(cert)), key: path.resolve(String(key)),
        research: now.research || {enabled: false, provider: 'brave'}, analysis: now.analysis || {enabled: false, provider: 'anthropic'}});
      if (!same) write('clients.json', []);
      fs.mkdirSync(file('notes'), {recursive: true, mode: 0o700});
      settings();
      return same || !now.instance;
    },
    // The revision is part of what a viewer permits. So a provider that was
    // switched away and back has to be permitted again. revise is false only
    // for a change that no player is concerned by.
    change(edit, revise = true) {
      const value = read('config.json', null);
      if (!value) throw new Error('Run init first.');
      edit(value);
      if (revise) value.revision = (value.revision || 0) + 1;
      write('config.json', value);
      settings();
    },
    secret(name) { const value = read('secrets.json', {}, true)[name]; return typeof value === 'string' && value ? value : null; },
    saveSecret(name, value) {
      if (value && !/^[\x21-\x7e]{8,300}$/.test(value)) throw new Error('That does not look like a key.');
      const all = read('secrets.json', {}, true);
      if (value) all[name] = value; else delete all[name];
      write('secrets.json', all);
    },
    // Only a hash of the token is kept, so the file alone pairs nothing.
    addClient() {
      const token = crypto.randomBytes(32).toString('base64url'), id = crypto.randomBytes(4).toString('hex');
      write('clients.json', clients().concat({id, hash: hash(token).toString('hex'), added: new Date().toISOString().slice(0, 10)}).slice(-MAX_CLIENTS));
      return token;
    },
    // Read each time, so revoking takes effect at once.
    clientOf(token) {
      const given = hash(String(token));
      const found = clients().filter(entry => crypto.timingSafeEqual(Buffer.from(entry.hash, 'hex'), given))[0];
      return found ? found.id : null;
    },
    revoke(id) {
      const before = clients(), after = id === 'all' ? [] : before.filter(entry => entry.id !== id);
      write('clients.json', after);
      return before.length - after.length;
    }
  };
}

module.exports = {open, privateAddress, HOME};
