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
const video = require('./video');
const {createWikidata} = require('./wikidata');
const {createStill, clean, TASK} = require('./still');

const HELP = `Usage: node cli.js <command>
  init --host <address> --name <name> --cert <file> --key <file> [--port 8765]
                                        address of this Mac, and the certificate for that name
  ca <file>                             print a public CA certificate for the TV
  key search | key analysis             save an API key, typed or piped in, empty to remove it
  research on|off                       web research with Brave Search
  analysis on|off                       picture clues with Anthropic, needs research
  model <id>                            model for the analysis
  wikidata on|off                       filming locations from Wikidata, without a key, instead of web research
  local build                           compile the picture clues of this Mac from their source
  local on|off                          picture clues on this Mac only, instead of any web research
  local preview on|off                  let serve show you a picture, needs local
  local qwen check                      check the files of Qwen3-VL on this Mac, and change nothing
  local qwen on|off                     let Qwen3-VL look at the picture instead of Apple Vision, with local or wikidata
  video build                           compile the video decoder of this Mac from its source
  video on|off                          let the TV send a paused moment of HEVC video to be decoded here, with local or wikidata
  still-task                            print a task for a picture you attach by hand
  brief [--clue <id>]                   print a research task to paste into a scratch thread you start
  add [--leads <file>]                  check a source yourself and save one timed note
  serve [--pair]                        run, and with --pair show a code for one player
  clients | revoke <id>|all             paired players
  status                                what is set up`;

// Settings that players permitted are gone at once, also for a running service.
const RESTART = 'Restart the service. Until then a running one answers no player. Each profile on the TV is asked anew.';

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

const REBUILD = 'The program for local picture clues is missing or was changed. Run: node cli.js local build';
const REBUILD_VIDEO = 'The program that decodes video is missing or was changed. Run: node cli.js video build, or: node cli.js video off';
const BACK = ' To go back to Apple Vision: node cli.js local qwen off';

// Whether the other analyzer is to look at pictures: it was chosen, and there is
// a mode that it is chosen for. Without one it is not even loaded.
const another = settings => !!settings.local.analyzer && (settings.local.enabled || settings.wikidata.enabled);

// Checks all of its files, which takes some seconds. If any of them is not the
// right one this ends here. Nothing is ever used in its place.
async function openQwen(store, settings) {
  if (!settings.local.program || !trusted(programIn(store.home), settings.local.program)) throw new Error(REBUILD);
  process.stderr.write('Checking the files of Qwen3-VL. This takes some seconds.\n');
  const {openInstalled, folder} = require('./vlm');
  try { return await openInstalled(settings.local.program); }
  catch (error) { throw new Error(error.message + ' They belong in "' + folder() + '", which has to be yours alone. See README.md.' + BACK); }
}

// The service for the settings and keys in store. exchange is only replaced
// in tests. The local mode returns before any key or provider is looked at,
// and Wikidata before any key.
// write: the terminal, only for "serve".
// qwen: {vision, settings}, the other analyzer and the settings it was opened
// for, see ready().
function assemble(store, exchange = null, write = null, size = () => [0, 0], qwen = null) {
  const settings = store.settings(), {notes, invalid} = loadNotes(store.notes);
  if (!settings) throw new Error('Run init first.');
  const chosen = another(settings);
  if (chosen || qwen) {
    if (!qwen || !chosen || JSON.stringify(qwen.settings) !== JSON.stringify(settings)) throw new Error('The files of Qwen3-VL were not checked for the settings there are now. Run it again.');
    if (!require('./vlm').isInstalled(qwen.vision)) throw new Error('This is not the installed Qwen3-VL.');
    if (qwen.vision.analyzer.id !== settings.local.analyzer) throw new Error('This is another version of Qwen3-VL than the one that was chosen. To choose it: node cli.js local qwen on.' + BACK);
  }
  // Read anew each time, so that a change counts at once, and not only when the
  // service is started again. Every one that a permission depends on has its own
  // revision, a switch to Wikidata, from it or back again among them.
  // With the other analyzer every setting has to be the same.
  const current = () => { try { const now = store.settings(); return now.instance === settings.instance && now.revision === settings.revision && (!chosen || JSON.stringify(now) === JSON.stringify(settings)); } catch (_) { return false; } };
  // Decodes video for a picture that is looked at here, and for nothing else.
  const decoder = () => {
    if (!settings.video.enabled) return null;
    const file = video.programIn(store.home), sha = settings.video.program;
    if (!sha || !trusted(file, sha)) throw new Error(REBUILD_VIDEO);
    return video.createVideo({file, sha});
  };
  if (settings.local.enabled) {
    const file = programIn(store.home), sha = settings.local.program;
    if (!sha || !trusted(file, sha)) throw new Error(REBUILD);
    // Without a terminal there is nobody to show a picture to.
    const vision = chosen ? qwen.vision : createVision({file, sha}), still = settings.local.preview ? createStill({vision, write: write || (() => {}), size, home: store.home}) : null;
    return {settings, invalid, count: notes.length, still, service: createService({instance: settings.instance, revision: settings.revision, vision, still, video: decoder(), current, notes: () => notes})};
  }
  exchange = exchange || createTransport();
  if (settings.wikidata.enabled) {
    // The picture is looked at only if its program was built, and never by one
    // that is not that very one.
    const file = programIn(store.home), sha = settings.local.program;
    if (sha && !trusted(file, sha)) throw new Error(REBUILD);
    return {settings, invalid, count: notes.length, still: null, service: createService({instance: settings.instance, revision: settings.revision, wikidata: createWikidata({exchange}),
      vision: chosen ? qwen.vision : sha ? createVision({file, sha}) : null, video: chosen || sha ? decoder() : null, current, notes: () => notes, dailyCalls: settings.dailyCalls})};
  }
  const adapter = (part, all, name) => {
    if (!settings[part].enabled) return null;
    const kind = Object.hasOwn(all, settings[part].provider) ? all[settings[part].provider] : null, key = store.secret(name);
    if (!kind) throw new Error('Unknown provider for ' + part + '.');
    if (!key) throw new Error('No key for ' + part + '. Run: node cli.js key ' + name);
    return {id: settings[part].provider, name: kind.name, run: kind.create({...settings[part], exchange, key, model: settings.analysis.model || kind.model})};
  };
  const search = adapter('research', SEARCH, 'search'), analysis = search && adapter('analysis', ANALYSIS, 'analysis');
  return {settings, invalid, count: notes.length, still: null, service: createService({instance: settings.instance, revision: settings.revision, search, analysis, current, notes: () => notes,
    sources: SOURCES.concat(settings.sources), dailyCalls: settings.dailyCalls})};
}

// The same, with the other analyzer opened first if it is to be used. What was
// changed while that took its time is noticed by assemble().
async function ready(store, ...rest) {
  const settings = store.settings(), [exchange = null, write = null, size] = rest;
  return assemble(store, exchange, write, size, settings && another(settings) ? {vision: await openQwen(store, settings), settings} : null);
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
    say(command + ' is ' + value + '. ' + (store.settings().local.enabled ? 'It has no effect while local is on. ' : store.settings().wikidata.enabled ? 'It has no effect while wikidata is on. ' : '') + RESTART);
  } else if (command === 'model' && value) {
    store.change(all => { all.analysis = {...all.analysis, model: value}; });
    say('Model saved. ' + RESTART);
  } else if (command === 'wikidata' && turned !== null && args.length === 2) {
    const now = store.settings();
    if (!now) throw new Error('Run init first.');
    if (turned !== now.wikidata.enabled) store.change(all => { all.wikidata = {enabled: turned}; });
    say('wikidata is ' + value + '. ' + (now.local.enabled ? 'It has no effect while local is on. ' : turned ? 'Titles that a profile permits are looked up at www.wikidata.org. ' + (now.local.program ? '' : 'Pictures are not looked at until you run: node cli.js local build. ') : '') + RESTART);
  } else if (command === 'local' && value === 'build' && args.length === 2) {
    if (!store.settings()) throw new Error('Run init first.');
    process.stderr.write('Compiling. This can take a minute or two.\n');
    const program = await build(store.home);
    // What players permitted concerns this program only while it is in use.
    store.change(all => { all.local = {...all.local, program}; }, store.settings().local.enabled || store.settings().wikidata.enabled);
    say('Built and checked. ' + (store.settings().local.enabled || store.settings().wikidata.enabled ? 'Restart the service to use it.' : 'Turn it on with: node cli.js local on'));
  } else if (command === 'local' && turned !== null && args.length === 2) {
    const now = store.settings();
    if (!now) throw new Error('Run init first.');
    if (turned && !(now.local.program && trusted(programIn(store.home), now.local.program))) throw new Error('Run this first: node cli.js local build');
    if (turned !== now.local.enabled) store.change(all => { all.local = {...all.local, enabled: turned, preview: false}; });
    say(turned ? 'Local is on. No web research and no key is used while it is. Restart the service, then each profile on the TV has to permit it.' : 'Local is off. Restart the service. Each profile on the TV has to permit what it uses then.');
  } else if (command === 'local' && value === 'preview' && ['on', 'off'].includes(args[2]) && args.length === 3) {
    const now = store.settings(), preview = args[2] === 'on';
    if (!now || !now.local.enabled) throw new Error('Run this first: node cli.js local on');
    if (preview && now.local.analyzer) throw new Error('There is no preview with Qwen3-VL.' + BACK);
    if (preview !== now.local.preview) store.change(all => { all.local = {...all.local, preview}; });
    say('The preview is ' + args[2] + '. Restart the service, then each profile on the TV has to permit it anew.');
  } else if (command === 'local' && value === 'qwen' && args[2] === 'off' && args.length === 3) {
    // Needs neither the files nor a choice that can be read.
    say(store.choose(null) ? 'Qwen3-VL is off. Apple Vision looks at the picture, if local or wikidata is on. ' + RESTART : 'Qwen3-VL was not on. Nothing was changed.');
  } else if (command === 'local' && value === 'qwen' && ['check', 'on'].includes(args[2]) && args.length === 3) {
    const now = store.settings();
    if (!now) throw new Error('Run init first.');
    if (args[2] === 'on' && now.local.preview) throw new Error('There is no preview with Qwen3-VL. Run this first: node cli.js local preview off');
    const {id, name} = (await openQwen(store, now)).analyzer;
    if (args[2] === 'check') say(name + ', ' + id + ': all files are the right ones. ' + (now.local.analyzer === id ? 'It is on.' : now.local.analyzer ? 'Another version was chosen. To choose this one: node cli.js local qwen on' : 'It is off.'));
    else say(store.choose(id, now) ? name + ' is on. ' + (another(store.settings()) ? '' : 'It has no effect until local or wikidata is on. ') + RESTART : name + ' was on already. Nothing was changed.');
  } else if (command === 'video' && value === 'build' && args.length === 2) {
    if (!store.settings()) throw new Error('Run init first.');
    process.stderr.write('Compiling. This can take a minute or two.\n');
    const program = await video.build(store.home), {enabled} = store.settings().video;
    store.change(all => { all.video = {...all.video, program}; }, enabled);
    say('Built and checked. ' + (enabled ? RESTART : 'Turn it on with: node cli.js video on'));
  } else if (command === 'video' && turned !== null && args.length === 2) {
    const now = store.settings();
    if (!now) throw new Error('Run init first.');
    if (turned && !(now.video.program && trusted(video.programIn(store.home), now.video.program))) throw new Error('Run this first: node cli.js video build');
    if (turned !== now.video.enabled) store.change(all => { all.video = {...all.video, enabled: turned}; });
    say('video is ' + value + '. ' + (turned && !(now.local.program && (now.local.enabled || now.wikidata.enabled)) ? 'It has no effect until this Mac looks at pictures, with local or wikidata. ' : '') + RESTART);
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
    const {settings, service, still, count, invalid} = await ready(store, null, serving ? text => process.stdout.write(text) : null, () => [process.stdout.columns, process.stdout.rows]), tls = loadTls(settings), {local} = settings, {disclosure} = service;
    say(`Address ${settings.host}:${settings.port}\nCertificate for ${settings.name}, valid until ${tls.until}\nNotes: ${count} titles${invalid ? ', ' + invalid + ' unusable files' : ''}\nWeb research: ` +
      (local.enabled ? 'off, local is on' : disclosure ? disclosure.web || disclosure.search : 'off') + '\nPicture clues: ' + (disclosure && disclosure.analysis || 'off') + (disclosure && disclosure.web && disclosure.analysis ? ', on this Mac only' : '') + (local.enabled ? ', on this Mac only\nPreview of a picture: ' + (local.preview ? 'on' : 'off') : '') +
      (another(settings) ? '\nPicture analyzer: ' + local.analyzer + ', all files checked' : local.analyzer ? '\nPicture analyzer: Qwen3-VL is chosen, without effect until local or wikidata is on' : '') +
      (settings.video.enabled ? '\nVideo from the TV: ' + (service.frame ? 'decoded on this Mac only' : 'on, without effect until this Mac looks at pictures') : '') + '\nPaired players: ' + store.clients().length);
    if (command === 'status') return;
    const pairing = createPairing();
    const server = createServer({...settings, tls, store, service, pairing, log: text => (still ? still.say : say)(new Date().toISOString().slice(11, 19) + ' ' + text)});
    await server.listen();
    // Opening the other analyzer takes a while. What was permitted meanwhile, or
    // switched off, counts before any player is told anything.
    if (another(settings) && !service.current()) { await server.close(); throw new Error('The settings were changed meanwhile. Run it again.'); }
    // A still that a crash left behind. Now, as another "serve" with the same
    // settings would have ended above, and may have one in use.
    const left = clean(store.home);
    if (left) say('A picture from an earlier run may be left, and what is there now is not what was written. Look at it and delete it yourself: ' + left);
    if (args.includes('--pair')) say('\nPairing code, for five minutes and one player: ' + pairing.start());
    say('\nRunning. Press Control-C to stop.');
    let stopping = false;
    const stop = () => { if (stopping) return; stopping = true; if (still) still.stop(); server.close().then(() => process.exit(0)); };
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
module.exports = {assemble, ready};
