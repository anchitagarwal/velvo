'use strict';
// How the owner of the Mac turns Qwen3-VL on for paired players, with the real
// commands in processes of their own. scene-qwen-preload.cjs stands in for the
// model and its files. tools/scene-vision/smoke-qwen.cjs uses the real ones.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { test } = require('node:test');

// Before anything of the service is loaded: a home, settings and pins of its own.
const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scene-qwen-'))), FIXTURE = path.join(HOME, 'fixture'), SETTINGS = path.join(HOME, 'settings');
process.on('exit', () => fs.rmSync(HOME, { recursive: true, force: true }));
Object.assign(process.env, { HOME, SCENE_FACTS_HOME: SETTINGS, SCENE_QWEN_FIXTURE: FIXTURE });
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const FILES = { 'interpreter/bin/python3.12': 'interpreter', 'interpreter/lib/python3.12/os.py': 'library', 'packages/one/__init__.py': 'package', 'model/model.safetensors': 'weights', 'model/tokenizer.json': 'tokenizer' };
const PINS = JSON.stringify({ python: sha('interpreter'), library: sha('python3.12/os.py\0' + sha('library') + '\n'), packages: sha('one/__init__.py\0' + sha('package') + '\n'), model: { 'model.safetensors': sha('weights'), 'tokenizer.json': sha('tokenizer') } });
fs.mkdirSync(FIXTURE);
fs.writeFileSync(path.join(FIXTURE, 'pins.json'), PINS);
const PRELOAD = path.join(__dirname, 'scene-qwen-preload.cjs');
require(PRELOAD);

const { NAME, ADDRESS, CA, LEAF, loopback } = require('./scene-facts-tls.cjs');
const { facts, work, fakeRequest } = require('./scene-facts-fixture.cjs');
const { wikidata, film } = require('./scene-wikidata-fixture.cjs');
const { create } = require('../service/scene-facts.js');
const root = '../companion/scene-facts/', CLI = path.join(__dirname, root, 'cli.js');
const vlm = require(root + 'vlm.js');
const { assemble, ready } = require(root + 'cli.js');
const { createService } = require(root + 'service.js');
const { createServer, createPairing } = require(root + 'server.js');
const { createTransport } = require(root + 'transport.js');
const { createWikidata } = require(root + 'wikidata.js');
const { programIn } = require(root + 'vision.js');
const config = require(root + 'config.js');

const mac = process.platform !== 'darwin' || process.arch !== 'arm64' || os.totalmem() < 8 * 1024 ** 3 ? 'needs a Mac with Apple silicon' : false;
const RUNTIME = path.join(HOME, 'Library', 'Application Support', 'Velvo', 'SceneFacts', 'qwen-' + sha(PINS).slice(0, 12)), CONFIG = path.join(SETTINGS, 'config.json');
const QWEN = /^qwen3vl-2b-4bit\.[0-9a-f]{12}$/, BRIDGE = '{"v":1,"clues":["bridge"]}\n', REFUSED = /missing, changed, or not the ones that are pinned/;
const FRAME = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 180, 1, 64, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xda, 0, 12, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]), Buffer.alloc(120, 7), Buffer.from([0xff, 0xd9])]).toString('base64');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async check => { for (let i = 0; i < 1000 && !check(); i++) await wait(5); assert.ok(check()); };
const code = async promise => { try { await promise; return 'ok'; } catch (error) { return error.code || error.message; } };
const gone = pid => { try { process.kill(pid, 0); return false; } catch (_) { return true; } };
const saved = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8')), edit = change => { const all = saved(); change(all); fs.writeFileSync(CONFIG, JSON.stringify(all)); };
const lines = name => { const file = path.join(FIXTURE, name); return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []; };
const says = text => text === null ? fs.rmSync(path.join(FIXTURE, 'answer'), { force: true }) : fs.writeFileSync(path.join(FIXTURE, 'answer'), text);
const args = given => ['-r', PRELOAD, CLI, ...given], env = { ...process.env, SCENE_QWEN_ALONE: '1' };
const run = (...given) => { const { status, stdout, stderr } = spawnSync(process.execPath, args(given), { env, encoding: 'utf8', input: '', timeout: 60000 }); return { status, text: stdout + stderr }; };

// Everything anew: settings with a program that would answer as Apple Vision
// with "castle", so that a fallback to it would show, and the made-up files.
function setUp({ files = true, local = true } = {}) {
  for (const old of [SETTINGS, path.join(HOME, 'Library')]) fs.rmSync(old, { recursive: true, force: true });
  for (const name of ['answer', 'models', 'connections', 'during', 'done']) fs.rmSync(path.join(FIXTURE, name), { force: true });
  says(BRIDGE);
  const store = config.open();
  fs.mkdirSync(SETTINGS, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(SETTINGS, 'cert.pem'), LEAF.cert);
  fs.writeFileSync(path.join(SETTINGS, 'key.pem'), LEAF.key, { mode: 0o600 });
  store.init({ host: '127.0.0.1', port: 8765, name: NAME, cert: path.join(SETTINGS, 'cert.pem'), key: path.join(SETTINGS, 'key.pem') });
  if (files) for (const [name, text] of Object.entries(FILES)) { fs.mkdirSync(path.dirname(path.join(RUNTIME, name)), { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(RUNTIME, name), text); }
  if (local) {
    const file = programIn(SETTINGS);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!${process.execPath}\nconst fs = require('fs'); fs.readFileSync(0);\nif (process.argv[2] === 'still') fs.writeSync(1, Buffer.concat([Buffer.from([0, 2, 0, 2]), Buffer.alloc(12, 9), Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(120, 7), Buffer.from([0xff, 0xd9])]));\nelse { fs.appendFileSync(${JSON.stringify(FIXTURE + '/apple')}, 'x'); fs.writeSync(1, '{"v":1,"clues":["castle"]}\\n'); }\n`, { mode: 0o700 });
    store.change(all => { all.local = { program: sha(fs.readFileSync(file)) }; }, false);
  }
  return store;
}
// Chosen, and one of the two modes on.
async function chosen(mode = 'local') {
  const store = setUp(), { analyzer } = await vlm.openInstalled(store.settings().local.program);
  assert.equal(store.choose(analyzer.id, store.settings()), true);
  if (mode) store.change(all => { all[mode] = { ...all[mode], enabled: true }; });
  return { store, id: analyzer.id };
}
const apple = () => fs.existsSync(path.join(FIXTURE, 'apple'));

// ------------------------------------------------------------- what is opened

test('the files have one place, named by the pins, and off means that nothing of it is loaded', () => {
  assert.equal(vlm.folder(), RUNTIME);
  const { stdout } = spawnSync(process.execPath, ['-p', `require(${JSON.stringify(path.join(__dirname, root, 'vlm.js'))}).folder()`], { encoding: 'utf8', env: { HOME: '/made/up' } });
  assert.equal(stdout, '/made/up/Library/Application Support/Velvo/SceneFacts/qwen-f0ded0698dd1\n', 'and with the real ones');
  const store = setUp(), before = store.settings().revision;
  for (const mode of ['local', 'wikidata']) {
    store.change(all => { all.local.enabled = mode === 'local'; all.wikidata = { enabled: mode === 'wikidata' }; });
    const script = `const {assemble} = require(${JSON.stringify(CLI)}); const {id} = assemble(require(${JSON.stringify(path.join(__dirname, root, 'config.js'))}).open()).service.disclosure; console.log(id.replace(/^[0-9a-f.]+/, ''), Object.keys(require.cache).some(name => /vlm/.test(name)))`;
    const seen = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env });
    assert.equal(seen.stdout, (mode === 'local' ? ':vision' : ':wikidata:vision') + ' false\n', seen.stderr);
  }
  assert.ok(store.settings().revision > before);
  assert.equal(store.settings().local.analyzer, null);
});

test('only the very one that was opened from there may serve players, and no copy or look-alike', { skip: mac }, async () => {
  const { store } = await chosen(), program = store.settings().local.program, real = await vlm.openInstalled(program), current = () => true, instance = '0a1b2c3d';
  assert.match(real.analyzer.id, QWEN);
  assert.ok(Object.isFrozen(real) && Object.isFrozen(real.analyzer));
  const still = async () => ({ pixels: Buffer.alloc(3), jpeg: Buffer.alloc(500, 7) }), at = { interpreter: RUNTIME + '/interpreter', packages: RUNTIME + '/packages', model: RUNTIME + '/model' };
  // The same files and the same ID, opened the way that checks do.
  const others = { opened: await vlm.openVlm({ ...at, still }), made: vlm.createVlm({ id: real.analyzer.id, still, start() {}, intact: () => true }), copy: { ...real }, child: Object.create(real), proxy: new Proxy(real, {}) };
  assert.equal(others.opened.analyzer.id, real.analyzer.id);
  const live = createWikidata({ exchange: createTransport() }), serve = (host, service) => createServer({ host, port: 0, name: NAME, tls: LEAF, store, service, pairing: createPairing() });
  assert.equal(live.live, true);
  const own = createService({ instance, vision: real, current }), web = createService({ instance, vision: real, wikidata: live, current });
  assert.deepEqual([own.offline, web.offline], [false, false]);
  serve('192.168.1.20', own);
  serve('192.168.1.20', web);
  assert.throws(() => createService({ instance, vision: real }), /settings are still the same/);
  assert.throws(() => createService({ instance, vision: real, current, still: { arrive: () => 1 } }), /no preview/);
  assert.throws(() => createService({ instance, vision: real, current, search: { id: 'brave', name: 'Brave Search', run() {} } }), /no other provider/);
  const settings = store.settings();
  assemble(store, null, null, undefined, { vision: real, settings });
  for (const [name, vision] of Object.entries(others)) {
    assert.equal(vlm.isInstalled(vision), false, name);
    assert.throws(() => createService({ instance, vision, wikidata: live, current }), /connection to the web/, name);
    assert.throws(() => serve('192.168.1.20', createService({ instance, vision, current })), /this Mac alone/, name);
    assert.throws(() => assemble(store, null, null, undefined, { vision, settings }), /not the installed/, name);
  }
  assert.throws(() => createService({ instance, vision: { ...real, offline: false }, current }), /offline only/);
  assert.throws(() => assemble(store), /not checked/, 'and none is taken for granted');
  // Nothing but the hash of the program can be given.
  assert.equal(vlm.openInstalled.length, 1);
  for (const given of [undefined, null, 'x', [program], { program, ...at }, sha('other')]) await assert.rejects(vlm.openInstalled(given), REFUSED);
});

test('the folder has to be there, private and unchanged, at the start and before each picture', { skip: mac }, async () => {
  const start = async () => { const store = setUp(); return vlm.openInstalled(store.settings().local.program); }, look = one => one.look({ frame: FRAME.split(',')[1] });
  assert.deepEqual(await look(await start()), ['bridge']);
  const changes = { 'open to others': () => fs.chmodSync(RUNTIME, 0o755), 'to a group': () => fs.chmodSync(RUNTIME, 0o710), 'a model file': () => fs.writeFileSync(RUNTIME + '/model/tokenizer.json', 'x'), 'one more': () => fs.writeFileSync(RUNTIME + '/packages/two.py', ''),
    'gone': () => fs.rmSync(RUNTIME, { recursive: true }), 'a link': () => { fs.renameSync(RUNTIME, RUNTIME + '-2'); fs.symlinkSync(RUNTIME + '-2', RUNTIME); }, 'the program that draws it anew': () => fs.appendFileSync(programIn(SETTINGS), '\n') };
  for (const [name, change] of Object.entries(changes)) {
    const one = await start(), before = lines('models').length;
    await wait(5);
    change();
    assert.deepEqual([await code(look(one)), lines('models').length], ['failed', before], name);
    await assert.rejects(vlm.openInstalled(config.open().settings().local.program), REFUSED, name);
  }
});

test('installed home guards unexpected entries, interpreter/bin, widening before and during still, and needs no watchers', { skip: mac }, async t => {
  const plainWatch = fs.watch, plainWatchFile = fs.watchFile, plainPromisesWatch = fs.promises.watch;
  let watchCalls = 0;
  const unavailable = () => { watchCalls++; throw Object.assign(new Error('EMFILE'), { code: 'EMFILE' }); };
  fs.watch = unavailable;
  fs.watchFile = unavailable;
  fs.promises.watch = unavailable;
  t.after(() => { fs.watch = plainWatch; fs.watchFile = plainWatchFile; fs.promises.watch = plainPromisesWatch; });

  const start = async () => { const store = setUp(); return vlm.openInstalled(store.settings().local.program); };
  const look = one => one.look({ frame: FRAME.split(',')[1] });

  // Unrelated sibling activity in the parent SceneFacts folder and excluded
  // __pycache__ creation/removal under packages do not break checks.
  {
    const one = await start(), unrelated = path.join(path.dirname(RUNTIME), 'unrelated.tmp');
    const cache = path.join(RUNTIME, 'packages', 'one', '__pycache__');
    fs.writeFileSync(unrelated, 'ok');
    fs.rmSync(unrelated);
    fs.mkdirSync(cache);
    fs.writeFileSync(path.join(cache, 'x.pyc'), 'pyc');
    assert.deepEqual(await look(one), ['bridge']);
    fs.rmSync(cache, { recursive: true });
    assert.deepEqual(await look(one), ['bridge']);
  }

  // Post-startup unexpected entries in home and interpreter/bin, and widening of private home or ancestor.
  const parent = path.dirname(RUNTIME);
  const postChanges = [
    ['unexpected file in installed home', () => fs.writeFileSync(path.join(RUNTIME, 'extra.txt'), 'x')],
    ['unexpected empty dir in installed home', () => fs.mkdirSync(path.join(RUNTIME, 'extra-dir'))],
    ['__pycache__ directly in installed home', () => fs.mkdirSync(path.join(RUNTIME, '__pycache__'))],
    ['unexpected entry in interpreter/bin', () => fs.writeFileSync(path.join(RUNTIME, 'interpreter', 'bin', 'extra'), 'x')],
    ['private home widened to 0704', () => fs.chmodSync(RUNTIME, 0o704)],
    ['ancestor widened from 0700 to 0755', () => fs.chmodSync(parent, 0o755)]
  ];
  for (const [name, change] of postChanges) {
    const store = setUp();
    fs.chmodSync(parent, 0o700);
    const one = await vlm.openInstalled(store.settings().local.program), before = lines('models').length;
    await wait(5);
    change();
    assert.deepEqual([await code(look(one)), lines('models').length], ['failed', before], name);
  }

  // Private home permission widening during still() stops spawn at Gate 2.
  {
    const store = setUp(), file = programIn(SETTINGS);
    fs.writeFileSync(file, `#!${process.execPath}\nconst fs = require('fs'); fs.readFileSync(0);\nfs.chmodSync(${JSON.stringify(RUNTIME)}, 0o755);\nfs.writeSync(1, Buffer.concat([Buffer.from([0, 2, 0, 2]), Buffer.alloc(12, 9), Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(120, 7), Buffer.from([0xff, 0xd9])]));\n`, { mode: 0o700 });
    const program = sha(fs.readFileSync(file));
    store.change(all => { all.local = { program }; }, false);
    const one = await vlm.openInstalled(program), before = lines('models').length;
    assert.deepEqual([await code(look(one)), lines('models').length], ['failed', before], 'home widened during still');
  }

  assert.equal(watchCalls, 0);
});

// ------------------------------------------------------------------ settings

test('once it is chosen, a setting that is not quite right ends the service and is never "off"', { skip: mac }, async () => {
  const wrong = [all => { all.local.enabled = 'true'; }, all => { all.local.enabled = 1; }, all => { all.local.enabled = null; }, all => { all.local.preview = 'on'; }, all => { all.local.preview = true; }, all => { all.local.mode = 'x'; },
    all => { all.wikidata = { enabled: 'yes' }; }, all => { all.wikidata = true; }, all => { all.wikidata = null; }, all => { all.wikidata = { enabled: true, live: true }; }, all => { all.research.enabled = 'on'; }, all => { all.analysis = []; },
    all => { delete all.local.program; }, all => { all.local.program = [all.local.program]; }, all => { all.revision = '7'; },
    ...[null, true, '', 'qwen', 'vision', '/tmp/x', 'qwen3vl-2b-4bit.0123456789ab\n', 'qwen3vl-2b-4bit.0123456789AB', ['qwen3vl-2b-4bit.0123456789ab'], { id: 'x' }].map(value => all => { all.local.analyzer = value; })];
  const { store } = await chosen(), right = fs.readFileSync(CONFIG);
  store.settings();
  for (const change of wrong) {
    fs.writeFileSync(CONFIG, right);
    edit(change);
    assert.throws(() => store.settings(), /unusable setting/, String(change));
    assert.throws(() => assemble(store), /unusable setting/);
    await assert.rejects(ready(store), /unusable setting/);
  }
  // Without the choice such settings are read as they always were.
  fs.writeFileSync(CONFIG, right);
  edit(all => { delete all.local.analyzer; all.local.enabled = 'true'; all.wikidata = { enabled: 1 }; });
  assert.deepEqual([store.settings().local.enabled, store.settings().wikidata.enabled], [false, false]);
});

test('going back works with a choice that cannot be read, and never turns another mode on by it', { skip: mac }, async () => {
  const { store } = await chosen(), before = store.settings().revision;
  edit(all => { all.local.analyzer = { broken: true }; all.wikidata = { enabled: true }; });
  assert.equal(store.choose(null), true);
  assert.deepEqual([store.settings().local.analyzer, store.settings().local.enabled, store.settings().revision, 'analyzer' in saved().local], [null, true, before + 1, false]);
  assert.equal(store.choose(null), false);
  assert.equal(store.settings().revision, before + 1, 'nothing changes twice');
  // A mode that cannot be read would count as off without the choice, and leave Wikidata on.
  edit(all => { all.local.analyzer = 'x'; all.local.enabled = 'true'; });
  const text = fs.readFileSync(CONFIG, 'utf8');
  assert.throws(() => store.choose(null), /unusable setting/);
  assert.equal(fs.readFileSync(CONFIG, 'utf8'), text);
});

// ------------------------------------------------------------------ commands

test('it takes a command of its own, which needs the built program and the files, and changes nothing without them', { skip: mac }, () => {
  setUp({ local: false });
  const same = (given, expected) => { const before = fs.readFileSync(CONFIG, 'utf8'), { status, text } = run(...given); assert.match(text, expected, given.join(' ')); assert.equal(status, 1); assert.equal(fs.readFileSync(CONFIG, 'utf8'), before); };
  same(['local', 'qwen', 'on'], /Run: node cli\.js local build/);
  setUp({ files: false });
  for (const what of ['on', 'check']) same(['local', 'qwen', what], /not the ones that are pinned[\s\S]*Velvo\/SceneFacts\/qwen-[0-9a-f]{12}"[\s\S]*local qwen off/);
  const store = setUp();
  for (const given of [['local', 'qwen'], ['local', 'qwen', 'yes'], ['local', 'qwen', 'on', '/tmp/model'], ['local', 'qwen', 'check', '--pins', 'x'], ['local', 'qwen', 'off', 'x']]) same(given, /^Usage/);
  store.change(all => { all.local = { ...all.local, enabled: true, preview: true }; });
  same(['local', 'qwen', 'on'], /no preview with Qwen3-VL/);
  store.change(all => { all.local = { ...all.local, enabled: false, preview: false }; });

  const { revision } = store.settings();
  assert.match(run('local', 'qwen', 'check').text, /all files are the right ones\. It is off\./);
  assert.match(run('local', 'qwen', 'off').text, /was not on/);
  assert.equal(store.settings().revision, revision);
  assert.match(run('local', 'qwen', 'on').text, /is on\. It has no effect until local or wikidata is on\. Restart/);
  assert.deepEqual([store.settings().revision, QWEN.test(store.settings().local.analyzer), store.settings().local.enabled, store.settings().wikidata.enabled], [revision + 1, true, false, false]);
  assert.match(run('local', 'qwen', 'on').text, /was on already/);
  assert.match(run('local', 'qwen', 'check').text, /It is on\./);
  assert.match(run('status').text, /Picture clues: off\nPicture analyzer: Qwen3-VL is chosen, without effect/);
  run('local', 'on');
  assert.match(run('status').text, /Web research: off, local is on\nPicture clues: Qwen3-VL-2B-Instruct 4-bit \(MLX\), on this Mac only\nPreview of a picture: off\nPicture analyzer: qwen3vl-2b-4bit\.[0-9a-f]{12}, all files checked\n/);
  same(['local', 'preview', 'on'], /no preview with Qwen3-VL/);
  run('local', 'off');
  assert.ok(store.settings().local.analyzer, 'the choice stays with the mode off');
  run('wikidata', 'on');
  assert.match(run('status').text, /Web research: Wikidata\nPicture clues: Qwen3-VL/);
  // Going back needs none of the files.
  fs.rmSync(RUNTIME, { recursive: true });
  for (const what of ['status', 'serve']) { const { status, text } = run(what); assert.deepEqual([status, /not the ones that are pinned/.test(text), /Running|Pairing/.test(text)], [1, true, false], 'nothing takes its place'); }
  const at = store.settings().revision;
  assert.match(run('local', 'qwen', 'off').text, /Apple Vision looks at the picture[\s\S]*Restart/);
  assert.equal(store.settings().revision, at + 1);
  assert.match(run('status').text, /Picture clues: Apple Vision, on this Mac only\nPaired/);
  assert.deepEqual(lines('connections'), []);
  assert.deepEqual(lines('models'), [], 'none of it starts the model');
});

test('another version than the one that was chosen is not used until it is chosen', { skip: mac }, async () => {
  const { store, id } = await chosen(), other = id.slice(0, -12) + 'f'.repeat(12);
  edit(all => { all.local.analyzer = other; });
  const serve = run('serve');
  assert.deepEqual([serve.status, /another version[\s\S]*local qwen on[\s\S]*local qwen off/.test(serve.text)], [1, true]);
  assert.match(run('local', 'qwen', 'check').text, /Another version was chosen/);
  assert.equal(store.settings().local.analyzer, other);
  run('local', 'qwen', 'on');
  assert.equal(store.settings().local.analyzer, id);
});

test('what is changed while the files are checked counts: nothing starts, and nothing is chosen', { skip: mac }, async () => {
  // Also by hand, without a new revision.
  const changes = [store => store.choose(null), store => store.change(all => { all.local.enabled = false; all.wikidata = { enabled: true }; }), store => store.change(all => { all.research.enabled = true; }), () => edit(all => { all.dailyCalls = 7; }), () => edit(all => { all.local.enabled = false; }), () => edit(all => { all.local.enabled = 'x'; }), () => fs.rmSync(CONFIG)];
  for (const change of changes) {
    const { store } = await chosen(), opening = ready(store);
    change(store);
    await assert.rejects(opening, /not checked for the settings|unusable setting|Run init first/, String(change));
  }
  for (const [change, expected] of [[['local', 'qwen', 'off'], /not checked/], [['local', 'off'], /not checked/], [['wikidata', 'on'], /not checked/]]) {
    const { store } = await chosen();
    fs.writeFileSync(path.join(FIXTURE, 'during'), JSON.stringify(change));
    const serve = run('serve', '--pair');
    assert.deepEqual([serve.status, /Pairing code|Running/.test(serve.text), lines('done')], [1, false, [change.join(' ') + ' 0']]);
    assert.match(serve.text, expected);
    assert.equal(store.clients().length, 0);
  }
  const store = setUp();
  fs.writeFileSync(path.join(FIXTURE, 'during'), JSON.stringify(['wikidata', 'on']));
  const late = run('local', 'qwen', 'on');
  assert.deepEqual([late.status, /changed meanwhile\. Nothing was done/.test(late.text), store.settings().local.analyzer], [1, true, null]);
});

// ------------------------------------------------------- with a paired player

let n = 0;
// "serve --pair" as the owner runs it, and a player that pairs with it.
async function serving(t, beforePair) {
  const probe = require('node:net').createServer();
  const port = await new Promise(resolve => probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }));
  edit(all => { all.port = port; });
  const one = spawn(process.execPath, args(['serve', '--pair']), { env, stdio: ['ignore', 'pipe', 'pipe'] }), client = create(loopback()), o = { one, text: '' };
  t.after(() => one.kill('SIGKILL'));
  for (const stream of [one.stdout, one.stderr]) stream.on('data', part => { o.text += part; });
  await until(() => /Running\./.test(o.text) || one.exitCode !== null);
  const send = (action, over) => { const message = { sender: 'io.github.ftanborn.velvo', isSubscription: true, uniqueToken: 'q' + ++n, payload: { action, host: ADDRESS, port, name: NAME, ca: CA.base64, body: { v: 1 }, ...over } }; return { message, answer: new Promise(resolve => { message.respond = resolve; client.handle(message); }) }; };
  if (beforePair) beforePair();
  const pair = await send('pair', { body: { v: 1, code: /player: (\d{8})/.exec(o.text)[1] } }).answer;
  if (beforePair) return pair;
  assert.ok(pair.returnValue, o.text);
  const { token, disclosure, binding } = pair.reply;
  return Object.assign(o, { disclosure, binding, token,
    leave: message => client.cancel(message), status: (given = token) => send('status', { token: given }).answer,
    press: ({ given = token, bound = binding, consent = {}, ...over } = {}) => send('facts', { token: given, binding: bound, body: facts({ work: work({ title: 'Spider-Man', year: 2032, imdbId: null }), frame: FRAME,
      consent: { disclosure: disclosure.id, frame: true, dialogue: false, ...(disclosure.web ? { research: true, wikidata: true } : { research: null, local: true }), ...consent }, ...over }) }),
    stop: async () => { one.kill('SIGTERM'); await until(() => one.exitCode !== null || one.signalCode !== null); } });
}

test('switching Qwen off invalidates an unused pairing code without evicting a player', { skip: mac }, async t => {
  const { store } = await chosen();
  for (let i = 0; i < 8; i++) store.addClient();
  const clients = store.clients();
  const result = await serving(t, () => { assert.equal(run('local', 'qwen', 'off').status, 0); });
  assert.equal(result.reason, 'changed');
  assert.equal(result.reply, undefined);
  assert.deepEqual(store.clients(), clients);
});

test('a paired player gets a clue for Spider-Man without a single note, and only for the permission of this version', { skip: mac }, async t => {
  const { store, id } = await chosen(), s = await serving(t);
  assert.deepEqual([s.disclosure.local, s.disclosure.analysis, s.disclosure.id], [true, vlm.NAME, store.settings().instance + '.' + store.settings().revision + ':' + id]);
  const { reply } = await s.press().answer;
  assert.deepEqual([reply.research, reply.vision, reply.clues, reply.cards], ['local', 'done', [{ id: 'bridge', from: 'vision' }], []]);
  assert.equal(lines('models').length, 1);
  const old = s.disclosure.id.replace(id, 'vision'), consents = [{ disclosure: old }, { disclosure: null }, { disclosure: s.disclosure.id.slice(0, -1) + 'x' }];
  for (const consent of consents) { const { reply } = await s.press({ consent }).answer; assert.deepEqual([reply.vision, reply.clues], ['consent', []]); }
  assert.equal((await s.press({ bound: old }).answer).reason, 'changed');
  const declined = (await s.press({ consent: { frame: false }, frame: undefined }).answer).reply;
  assert.deepEqual([declined.vision, declined.clues, lines('models').length], ['declined', [], 1]);
  // A second successful press reuses the warm worker without spawning another.
  assert.deepEqual((await s.press().answer).reply.clues, [{ id: 'bridge', from: 'vision' }]);
  assert.equal(lines('models').length, 1);
  // A model that fails is told as such, kills the warm worker, and nothing else looks instead.
  says('a bridge');
  const failed = (await s.press().answer).reply;
  assert.deepEqual([failed.vision, failed.clues, apple()], ['failed', [], false]);
  await until(() => gone(+lines('models')[0]));

  // Leaving, and then going back while a picture is looked at.
  says(null);
  const left = s.press();
  await until(() => lines('models').length === 2);
  s.leave(left.message);
  await until(() => gone(+lines('models')[1]));
  await wait(50);
  const during = s.press();
  await until(() => lines('models').length === 3);
  assert.match(run('local', 'qwen', 'off').text, /Apple Vision/);
  assert.equal((await during.answer).reason, 'changed');
  await until(() => gone(+lines('models')[2]));
  assert.deepEqual([(await s.status()).reason, (await s.press().answer).reason, lines('models').length], ['changed', 'changed', 3]);
  run('local', 'qwen', 'on');
  assert.equal((await s.status()).reason, 'changed', 'on again is another permission');
  await s.stop();
  assert.doesNotMatch(s.text, /Spider|bridge|castle/i);
  const again = await serving(t);
  assert.notEqual(again.disclosure.id, s.disclosure.id);
  says(BRIDGE);
  assert.equal((await again.press({ consent: { disclosure: s.disclosure.id } }).answer).reply.vision, 'consent');
  // A change by hand, with the revision left as it was.
  edit(all => { all.dailyCalls = 5; });
  assert.equal((await again.status()).reason, 'changed');
  await again.stop();
  run('local', 'qwen', 'off');
  const back = await serving(t);
  assert.deepEqual([back.disclosure.analysis, (await back.press().answer).reply.clues[0].id, apple()], ['Apple Vision', 'castle', true]);
  await back.stop();
  assert.deepEqual(lines('connections'), []);
  fs.rmSync(path.join(FIXTURE, 'apple'));
});

test('a player that is removed while its picture is looked at gets nothing, and the model ends', { skip: mac }, async t => {
  await chosen();
  says(null);
  const s = await serving(t), one = s.press();
  await until(() => lines('models').length === 1);
  run('revoke', 'all');
  assert.equal((await one.answer).reason, 'unauthorized');
  await until(() => gone(+lines('models')[0]));
  assert.equal((await s.status()).reason, 'unauthorized');
  await s.stop();
});

test('an idle warm worker is killed across processes on revoke, qwen off, settings edit and shutdown, but not by an unauthenticated bad token', { skip: mac }, async t => {
  // 1. CLI revoke all while worker is idle kills it immediately.
  await chosen();
  let s = await serving(t);
  assert.equal((await s.press().answer).reply.vision, 'done');
  assert.equal(lines('models').length, 1);
  let pid = +lines('models')[0];
  assert.equal(gone(pid), false, 'worker stays warm while idle');
  run('revoke', 'all');
  await until(() => gone(pid));
  assert.equal((await s.status()).reason, 'unauthorized');
  await s.stop();

  // 2. CLI local qwen off while worker is idle kills it immediately.
  await chosen();
  s = await serving(t);
  assert.equal((await s.press().answer).reply.vision, 'done');
  pid = +lines('models')[0];
  assert.equal(gone(pid), false);
  assert.equal(run('local', 'qwen', 'off').status, 0);
  await until(() => gone(pid));
  assert.equal((await s.status()).reason, 'changed');
  await s.stop();

  // 3. Direct config.json edit (without revision bump) while idle kills it immediately.
  await chosen();
  s = await serving(t);
  assert.equal((await s.press().answer).reply.vision, 'done');
  pid = +lines('models')[0];
  assert.equal(gone(pid), false);
  edit(all => { all.dailyCalls = 9; });
  await until(() => gone(pid));
  assert.equal((await s.status()).reason, 'changed');
  await s.stop();

  // 4. Revoking one of two paired players kills the idle worker, and the remaining player recovers.
  const { store } = await chosen();
  const secondToken = store.addClient();
  s = await serving(t);
  assert.equal((await s.press().answer).reply.vision, 'done');
  pid = +lines('models')[0];
  assert.equal(gone(pid), false);
  const firstId = store.clientOf(s.token);
  assert.ok(firstId);
  assert.equal(run('revoke', firstId).status, 0);
  await until(() => gone(pid));
  assert.equal((await s.press({ given: secondToken }).answer).reply.vision, 'done');
  assert.equal(lines('models').length, 2);
  const pid2 = +lines('models')[1];
  assert.equal(gone(pid2), false);

  // 5. Unauthenticated bad token (401) must NOT kill an idle warm worker.
  assert.equal((await s.status('X'.repeat(43))).reason, 'unauthorized');
  await wait(80);
  assert.equal(gone(pid2), false, 'unauthenticated stranger cannot kill a warm worker');
  assert.equal((await s.press({ given: secondToken }).answer).reply.vision, 'done');
  assert.equal(lines('models').length, 2, 'warm worker is still reused');

  // 6. Service shutdown (SIGTERM) kills and reaps an idle warm worker.
  await s.stop();
  assert.equal(gone(pid2), true);
});

test('with Wikidata the title and the picture are permitted apart, and Spider-Man still goes to nobody', { skip: mac }, async t => {
  await chosen('wikidata');
  const s = await serving(t);
  assert.deepEqual([s.disclosure.web, s.disclosure.analysis, s.disclosure.local], ['Wikidata', vlm.NAME, undefined]);
  const both = (await s.press().answer).reply;
  assert.deepEqual([both.research, both.vision, both.clues, both.cards], ['identity', 'done', [{ id: 'bridge', from: 'vision' }], []]);
  const title = (await s.press({ consent: { frame: false }, frame: undefined }).answer).reply;
  assert.deepEqual([title.research, title.vision, title.clues], ['identity', 'declined', []]);
  assert.equal((await s.press({ consent: { research: false } }).answer).reason, 'failed', 'a picture without the title is refused');
  // A title that may be sent does try to go out, so that the rest means something.
  assert.deepEqual([lines('connections'), lines('models').length], [[], 1]);
  assert.equal((await s.press({ consent: { frame: false }, frame: undefined, work: work() }).answer).reply.research, 'network');
  assert.deepEqual([lines('connections').length, lines('models').length], [1, 1]);
  await s.stop();
  // And one that is found gets its places with the clue, without the picture as without it.
  const { store } = await chosen('wikidata'), world = wikidata([film()]), net = fakeRequest(world.answer), { service } = await ready(store, createTransport(net.request));
  const ask = (consent, frame) => service.facts(require(root + 'contract.js').parseRequest(facts({ consent: { disclosure: service.disclosure.id, research: true, dialogue: false, wikidata: true, ...consent }, ...(frame ? { frame } : {}) })), new AbortController().signal);
  const first = await ask({ frame: true }, FRAME), second = await ask({ frame: false });
  assert.deepEqual([first.clues[0].id, first.cards[0].match, second.clues, second.cards.length], ['bridge', 'related', [], first.cards.length]);
  assert.ok(second.cards.every(card => card.match === 'title'));
  assert.doesNotMatch(net.calls.map(call => call.path).join(), /bridge|qwen|jpeg/i);
});
