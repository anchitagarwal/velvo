#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Sets up and runs the scene facts service. See README.md in this folder.
'use strict';

const os = require('node:os');
const readline = require('node:readline');
const {Writable} = require('node:stream');
const {loadTls, loadCa} = require('./certificate');
const config = require('./config');
const {SEARCH, ANALYSIS} = require('./providers');
const {createServer, createPairing} = require('./server');
const {createService, SOURCES} = require('./service');
const {createTransport} = require('./transport');
const {loadNotes} = require('./notes');

const HELP = `Usage: node cli.js <command>
  init --host <address> --name <name> --cert <file> --key <file> [--port 8765]
                                        address of this Mac, and the certificate for that name
  ca <file>                             print a public CA certificate for the TV
  key search | key analysis             save an API key, typed or piped in, empty to remove it
  research on|off                       web research with Brave Search
  analysis on|off                       picture clues with Anthropic, needs research
  model <id>                            model for the analysis
  serve [--pair]                        run, and with --pair show a code for one player
  clients | revoke <id>|all             paired players
  status                                what is set up`;

// Without echo, so the key is not left on the screen or in the shell history.
function ask(prompt) {
  return new Promise(resolve => {
    process.stderr.write(process.stdin.isTTY ? prompt : '');
    const input = readline.createInterface({input: process.stdin, output: new Writable({write(chunk, encoding, done) { done(); }}), terminal: !!process.stdin.isTTY});
    let answer = '';
    input.once('line', line => { answer = line.trim(); input.close(); });
    input.once('close', () => { if (process.stdin.isTTY) process.stderr.write('\n'); resolve(answer); });
  });
}

// The service for the settings and keys in store. exchange is only replaced
// in tests.
function assemble(store, exchange = createTransport()) {
  const settings = store.settings(), {notes, invalid} = loadNotes(store.notes);
  if (!settings) throw new Error('Run init first.');
  const adapter = (part, all, name) => {
    if (!settings[part].enabled) return null;
    const kind = Object.hasOwn(all, settings[part].provider) ? all[settings[part].provider] : null, key = store.secret(name);
    if (!kind) throw new Error('Unknown provider for ' + part + '.');
    if (!key) throw new Error('No key for ' + part + '. Run: node cli.js key ' + name);
    return {id: settings[part].provider, name: kind.name, run: kind.create({...settings[part], exchange, key, model: settings.analysis.model || kind.model})};
  };
  const search = adapter('research', SEARCH, 'search'), analysis = search && adapter('analysis', ANALYSIS, 'analysis');
  return {settings, invalid, count: notes.length, service: createService({instance: settings.instance, revision: settings.revision, search, analysis, notes: () => notes,
    sources: SOURCES.concat(settings.sources), dailyCalls: settings.dailyCalls})};
}

async function main(args) {
  const store = config.open(), [command, value] = args, option = name => { const i = args.indexOf('--' + name); return i < 0 ? null : args[i + 1]; };
  const say = text => process.stdout.write(text + '\n'), turned = value === 'on' || (value === 'off' ? false : null);
  if (command === 'init') {
    const host = option('host'), mine = Object.values(os.networkInterfaces()).flat().map(entry => entry.address).filter(config.privateAddress);
    if (!host || !mine.includes(host)) throw new Error('Give one of the addresses of this Mac with --host: ' + mine.join(', '));
    const [name, cert, key] = ['name', 'cert', 'key'].map(option);
    if (!name || !cert || !key) throw new Error('Give the certificate with --name, --cert and --key. See README.md.');
    loadTls({name, cert, key});
    say((store.init({host, port: option('port') === null ? 8765 : Number(option('port')), name, cert, key}) ? 'Saved in ' : 'Saved. Players have to be paired again. Settings are in ') + store.home);
  } else if (command === 'ca' && value) {
    // Public, but only as good as the way it takes to the TV.
    const ca = loadCa(value), text = ca.raw.toString('base64'), settings = store.settings();
    say(text);
    process.stderr.write(`${text.length} characters, ending in ${text.slice(-8)}. SHA-256 ${ca.fingerprint256}\n`);
    if (settings) {
      const {last} = loadTls(settings);
      if (!last.checkIssued(ca) || !last.verify(ca.publicKey)) throw new Error('The certificate of this service was not issued by this CA.');
    }
  } else if (command === 'key' && ['search', 'analysis'].includes(value)) {
    const key = await ask('Key (not shown): ');
    store.saveSecret(value, key);
    say(key ? 'Key saved on this Mac.' : 'Key removed.');
  } else if ((command === 'research' || command === 'analysis') && turned !== null) {
    store.change(all => { all[command] = {...all[command], enabled: turned}; });
    say(command + ' is ' + value + '. Restart the service to use it.');
  } else if (command === 'model' && value) {
    store.change(all => { all.analysis = {...all.analysis, model: value}; });
    say('Model saved. Restart the service to use it.');
  } else if (command === 'clients') {
    const list = store.clients();
    say(list.length ? list.map(entry => entry.id + '  paired ' + entry.added).join('\n') : 'No paired players.');
  } else if (command === 'revoke' && value) say(store.revoke(value) + ' removed.');
  else if (command === 'status' || command === 'serve') {
    const {settings, service, count, invalid} = assemble(store), tls = loadTls(settings);
    say(`Address ${settings.host}:${settings.port}\nCertificate for ${settings.name}, valid until ${tls.until}\nNotes: ${count} titles${invalid ? ', ' + invalid + ' unusable files' : ''}\nWeb research: ` +
      (service.disclosure ? service.disclosure.search : 'off') + '\nPicture clues: ' + (service.disclosure && service.disclosure.analysis || 'off') + '\nPaired players: ' + store.clients().length);
    if (command === 'status') return;
    const pairing = createPairing();
    const server = createServer({...settings, tls, store, service, pairing, log: text => say(new Date().toISOString().slice(11, 19) + ' ' + text)});
    await server.listen();
    if (args.includes('--pair')) say('\nPairing code, for five minutes and one player: ' + pairing.start());
    say('\nRunning. Press Control-C to stop.');
    const stop = () => server.close().then(() => process.exit(0));
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
  } else { say(HELP); if (command) process.exitCode = 1; }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
module.exports = {assemble};
