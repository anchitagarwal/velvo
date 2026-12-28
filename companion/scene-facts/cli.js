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
const curate = require('./curate');
const {createVision, build, trusted, programIn} = require('./vision');
const {createStill, clean, TASK} = require('./still');

const HELP = `Usage: node cli.js <command>
  init --host <address> --name <name> --cert <file> --key <file> [--port 8765]
                                        address of this Mac, and the certificate for that name
  ca <file>                             print a public CA certificate for the TV
  key search | key analysis             save an API key, typed or piped in, empty to remove it
  research on|off                       web research with Brave Search
  analysis on|off                       picture clues with Anthropic, needs research
  model <id>                            model for the analysis
  local build                           compile the picture clues of this Mac from their source
  local on|off                          picture clues on this Mac only, instead of any web research
  local preview on|off                  let serve show you a picture, needs local
  still-task                            print a task for a picture you attach by hand
  brief [--clue <id>]                   print a research task to paste into a scratch thread you start
  add [--leads <file>]                  check a source yourself and save one timed note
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
// in tests. The local mode returns before any key or provider is looked at.
// write: the terminal, only for "serve".
function assemble(store, exchange = null, write = null, size = () => [0, 0]) {
  const settings = store.settings(), {notes, invalid} = loadNotes(store.notes);
  if (!settings) throw new Error('Run init first.');
  if (settings.local.enabled) {
    const file = programIn(store.home), sha = settings.local.program;
    if (!sha || !trusted(file, sha)) throw new Error('The program for local picture clues is missing or was changed. Run: node cli.js local build');
    // Without a terminal there is nobody to show a picture to.
    const vision = createVision({file, sha}), still = settings.local.preview ? createStill({vision, write: write || (() => {}), size, home: store.home}) : null;
    return {settings, invalid, count: notes.length, still, service: createService({instance: settings.instance, revision: settings.revision, vision, still, notes: () => notes})};
  }
  exchange = exchange || createTransport();
  const adapter = (part, all, name) => {
    if (!settings[part].enabled) return null;
    const kind = Object.hasOwn(all, settings[part].provider) ? all[settings[part].provider] : null, key = store.secret(name);
    if (!kind) throw new Error('Unknown provider for ' + part + '.');
    if (!key) throw new Error('No key for ' + part + '. Run: node cli.js key ' + name);
    return {id: settings[part].provider, name: kind.name, run: kind.create({...settings[part], exchange, key, model: settings.analysis.model || kind.model})};
  };
  const search = adapter('research', SEARCH, 'search'), analysis = search && adapter('analysis', ANALYSIS, 'analysis');
  return {settings, invalid, count: notes.length, still: null, service: createService({instance: settings.instance, revision: settings.revision, search, analysis, notes: () => notes,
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
    say(command + ' is ' + value + '. ' + (store.settings().local.enabled ? 'It has no effect while local is on.' : 'Restart the service to use it.'));
  } else if (command === 'model' && value) {
    store.change(all => { all.analysis = {...all.analysis, model: value}; });
    say('Model saved. Restart the service to use it.');
  } else if (command === 'local' && value === 'build' && args.length === 2) {
    if (!store.settings()) throw new Error('Run init first.');
    process.stderr.write('Compiling. This can take a minute or two.\n');
    const program = await build(store.home);
    // What players permitted concerns this program only while it is in use.
    store.change(all => { all.local = {...all.local, program}; }, store.settings().local.enabled);
    say('Built and checked. ' + (store.settings().local.enabled ? 'Restart the service to use it.' : 'Turn it on with: node cli.js local on'));
  } else if (command === 'local' && turned !== null && args.length === 2) {
    const now = store.settings();
    if (!now) throw new Error('Run init first.');
    if (turned && !(now.local.program && trusted(programIn(store.home), now.local.program))) throw new Error('Run this first: node cli.js local build');
    if (turned !== now.local.enabled) store.change(all => { all.local = {...all.local, enabled: turned, preview: false}; });
    say(turned ? 'Local is on. No web research and no key is used while it is. Restart the service, then each profile on the TV has to permit it.' : 'Local is off. Restart the service. Each profile on the TV has to permit what it uses then.');
  } else if (command === 'local' && value === 'preview' && ['on', 'off'].includes(args[2]) && args.length === 3) {
    const now = store.settings(), preview = args[2] === 'on';
    if (!now || !now.local.enabled) throw new Error('Run this first: node cli.js local on');
    if (preview !== now.local.preview) store.change(all => { all.local = {...all.local, preview}; });
    say('The preview is ' + args[2] + '. Restart the service, then each profile on the TV has to permit it anew.');
  } else if (command === 'still-task' && args.length === 1) {
    say(TASK);
    process.stderr.write('\nPaste this into a new, empty scratch thread that you start yourself, with the picture attached by hand. See README.md.\n');
  } else if (command === 'brief' && (args.length === 1 || args.length === 3 && value === '--clue')) {
    say(curate.brief(SOURCES, args.length === 3 ? args[2] : null));
    process.stderr.write('\nPaste this into a new, empty scratch thread that you start yourself. Fill in the title there. See README.md.\n');
  } else if (command === 'add' && (args.length === 1 || args.length === 3 && value === '--leads')) {
    const settings = store.settings();
    if (!settings) throw new Error('Run init first.');
    const hosts = SOURCES.concat(settings.sources), leads = args.length === 3 ? curate.readLeads(args[2], hosts) : null, io = curate.terminal();
    try { await curate.add(io, {folder: store.notes, hosts, leads}); } finally { io.close(); }
  } else if (command === 'clients') {
    const list = store.clients();
    say(list.length ? list.map(entry => entry.id + '  paired ' + entry.added).join('\n') : 'No paired players.');
  } else if (command === 'revoke' && value) say(store.revoke(value) + ' removed.');
  else if (command === 'status' || command === 'serve') {
    const serving = command === 'serve', wanted = store.settings();
    if (serving && wanted && wanted.local.enabled && wanted.local.preview && !(process.stdin.isTTY && process.stdout.isTTY)) throw new Error('The preview needs a terminal window. Run: node cli.js local preview off');
    const {settings, service, still, count, invalid} = assemble(store, null, serving ? text => process.stdout.write(text) : null, () => [process.stdout.columns, process.stdout.rows]), tls = loadTls(settings), {local} = settings;
    say(`Address ${settings.host}:${settings.port}\nCertificate for ${settings.name}, valid until ${tls.until}\nNotes: ${count} titles${invalid ? ', ' + invalid + ' unusable files' : ''}\nWeb research: ` +
      (local.enabled ? 'off, local is on' : service.disclosure ? service.disclosure.search : 'off') + '\nPicture clues: ' + (service.disclosure && service.disclosure.analysis || 'off') + (local.enabled ? ', on this Mac only\nPreview of a picture: ' + (local.preview ? 'on' : 'off') : '') + '\nPaired players: ' + store.clients().length);
    if (command === 'status') return;
    const pairing = createPairing();
    const server = createServer({...settings, tls, store, service, pairing, log: text => (still ? still.say : say)(new Date().toISOString().slice(11, 19) + ' ' + text)});
    await server.listen();
    // A still that a crash left behind. Now, as another "serve" with the same
    // settings would have ended above, and may have one in use.
    const left = clean(store.home);
    if (left) say('A picture from an earlier run may be left, and what is there now is not what was written. Look at it and delete it yourself: ' + left);
    if (args.includes('--pair')) say('\nPairing code, for five minutes and one player: ' + pairing.start());
    say('\nRunning. Press Control-C to stop.');
    const stop = () => { if (still) still.stop(); server.close().then(() => process.exit(0)); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop); process.once('SIGHUP', stop);
    if (still) {
      process.once('exit', () => still.stop());
      const input = readline.createInterface({input: process.stdin});
      input.on('line', text => { still.line(text); });
      input.once('close', stop);
    }
  } else { say(HELP); if (command) process.exitCode = 1; }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
module.exports = {assemble};
