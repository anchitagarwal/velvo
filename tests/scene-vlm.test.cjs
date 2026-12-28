'use strict';
// The other analyzer for a paused picture, Qwen3-VL. Neither the model nor its
// packages are needed here: small programs and made-up files stand in for them.
// tools/browser-fixture/run-scene-vlm.cjs runs the real ones.
const assert = require('node:assert/strict');
const child = require('node:child_process');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { loadApp } = require('./fake-dom.cjs');
const { fakeRequest, facts, work, JPEG } = require('./scene-facts-fixture.cjs');
const { wikidata, film, WORK, AT } = require('./scene-wikidata-fixture.cjs');
const { NAME, ADDRESS, CA, LEAF, loopback } = require('./scene-facts-tls.cjs');
const { create } = require('../service/scene-facts.js');
const root = '../companion/scene-facts/', folderOf = path.join(__dirname, root);
// What openVlm starts is written down, and may be replaced by a stand-in.
const plainSpawn = child.spawn, started = [];
let instead = null;
child.spawn = (file, args, options) => {
  if (file !== '/usr/bin/sandbox-exec') return plainSpawn(file, args, options);
  started.push({ file, args, options });
  return instead ? instead(options) : plainSpawn(file, args, options);
};
const { openVlm, createVlm, treeHash, NAME: QWEN, PROFILE, RUNNER } = require(root + 'vlm.js');
const { parseRequest, CLUES } = require(root + 'contract.js');
const { createService } = require(root + 'service.js');
const { createServer, createPairing } = require(root + 'server.js');
const { createTransport } = require(root + 'transport.js');
const { createWikidata } = require(root + 'wikidata.js');
const { readNote } = require(root + 'notes.js');
const config = require(root + 'config.js');
const { options: chosen, begun, pidFrom } = require('../tools/browser-fixture/scene-vlm-child.cjs');

const INSTANCE = '0a1b2c3d', VERSION = 'qwen3vl-2b-4bit.0123456789ab', wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async check => { for (let i = 0; i < 600 && !check(); i++) await wait(5); assert.ok(check()); };
const code = async promise => { try { await promise; return 'ok'; } catch (error) { return error.code || error.message; } };
const gone = pid => { try { process.kill(pid, 0); return false; } catch (_) { return true; } };
const signal = () => new AbortController().signal;
const FRAME = JPEG.split(',')[1];
function folder(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scene-vlm-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
const says = clues => `fs.writeSync(1, '{"v":1,"clues":${JSON.stringify(clues)}}\\n');`, HANG = 'setInterval(() => {}, 1000);';
// Stands in for the model. body runs once the whole picture is there.
function runner(body, options = { stdio: ['pipe', 'pipe', 'ignore'], env: {} }) {
  return plainSpawn(process.execPath, ['-e', `const fs = require('fs'), size = fs.readFileSync(0).length; ${body}`], options);
}
// The analyzer on such a stand-in. given: what still() gave, runs: the children.
function analyzer(body, over = {}) {
  const o = { given: [], runs: [], intact: true };
  const still = async () => { const made = { width: 4, height: 2, pixels: Buffer.alloc(24, 90), jpeg: Buffer.alloc(500, 7) }; o.given.push(made); return made; };
  o.vlm = createVlm({ id: VERSION, still, intact: () => o.intact, start: () => { const one = runner(body); o.runs.push(one); return one; }, ...over });
  o.look = (options = {}) => o.vlm.look({ frame: FRAME, ...options });
  return o;
}

// ------------------------------------------------------------ one picture

test('one new process gets the picture that was drawn anew, and may name one known thing or none', async () => {
  for (const ids of [['bridge'], []]) {
    const m = analyzer(`if (size === 500) ${says(ids)}`);
    assert.deepEqual(await m.look(), ids);
    assert.equal(m.runs.length, 1);
    assert.ok(m.given[0].pixels.every(byte => byte === 0) && m.given[0].jpeg.every(byte => byte === 0), 'and both copies are wiped');
  }
  assert.deepEqual([analyzer('').vlm.analyzer, analyzer('').vlm.offline, analyzer('').vlm.still], [{ id: VERSION, name: QWEN }, true, undefined]);
});

test('anything else that comes out is a failure, not an answer and not "nothing"', async () => {
  for (const body of ['', says(['bridge', 'boat']), says(['warship']), says(['constructor']), says(['bridge']) + 'process.exit(1);', 'fs.writeSync(1, "bridge\\n");', 'fs.writeSync(1, "I see a bridge.");', says(['bridge']) + says(['bridge']),
    `fs.writeSync(1, '{"v":1,"clues":["bridge"],"text":"x"}\\n');`, `fs.writeSync(1, 'x'.repeat(100000)); ${HANG}`, 'process.kill(process.pid, "SIGKILL");']) {
    const m = analyzer(body);
    assert.equal(await code(m.look()), 'failed', body.slice(0, 50));
    assert.ok(m.given[0].jpeg.every(byte => byte === 0));
    await until(() => gone(m.runs[0].pid));
  }
  assert.equal(await code(analyzer('', { start() { throw new Error('a path'); } }).look()), 'failed');
});

test('without a usable picture, or after a file was changed, nothing is started', async () => {
  const refusing = analyzer(says([]), { still: async () => { throw Object.assign(new Error('failed'), { code: 'failed' }); } });
  assert.deepEqual([await code(refusing.look()), refusing.runs.length], ['failed', 0]);
  const changed = analyzer(says([]));
  assert.equal(await code(changed.look()), 'ok');
  changed.intact = false;
  assert.deepEqual([await code(changed.look()), changed.given.length, changed.runs.length], ['failed', 1, 1]);
});

test('a file that changes while the picture is drawn anew stops the model, and leaving or being late still counts', async () => {
  const drawn = () => ({ pixels: Buffer.alloc(24, 90), jpeg: Buffer.alloc(500, 7) }), wiped = made => made.pixels.every(byte => byte === 0) && made.jpeg.every(byte => byte === 0);
  // state: what intact() says at each of the two times it is asked.
  async function run(during, over = {}, options = {}) {
    const made = drawn(), asked = [], m = analyzer(says(['bridge']), { still: async () => { await wait(5); during(); return made; }, ...over, intact: () => { asked.push(1); return over.intact ? over.intact(asked.length) : true; } });
    const result = await code(m.look(options));
    assert.ok(wiped(made), 'the picture is gone');
    return [result, m.runs.length, asked.length];
  }
  let sound = true;
  assert.deepEqual(await run(() => {}), ['ok', 1, 2]);
  assert.deepEqual(await run(() => { sound = false; }, { intact: () => sound }), ['failed', 0, 2]);
  assert.deepEqual(await run(() => {}, { intact: n => { if (n === 2) throw new Error('/a/path'); return true; } }), ['failed', 0, 2], 'and no path in the error');
  assert.deepEqual(await run(() => {}, { intact: n => n === 1 || undefined }), ['failed', 0, 2], 'only a plain yes counts');
  const left = new AbortController();
  assert.deepEqual(await run(() => left.abort(), {}, { signal: left.signal }), ['canceled', 0, 1]);
  // Removed while the files are looked at for the second time.
  let allowed = true;
  assert.deepEqual(await run(() => {}, { intact: n => { if (n === 2) allowed = false; return true; } }, { check() { if (!allowed) throw new Error('revoked'); } }), ['revoked', 0, 2]);
  // What drawing or the second check took is not given again.
  let at = 0;
  assert.deepEqual(await run(() => { at = 30000; }, { now: () => at }), ['late', 0, 1]);
  at = 0;
  assert.deepEqual(await run(() => {}, { now: () => at, intact: n => { if (n === 2) at = 30000; return true; } }), ['late', 0, 2]);
  // The place is free again after each of them.
  let asked = 0;
  const again = analyzer(says([]), { intact: () => ++asked !== 2 });
  assert.deepEqual([await code(again.look()), await code(again.look())], ['failed', 'ok']);
});

test('one runs at a time, and it is gone at once when it is late, canceled or no longer allowed', async () => {
  const m = analyzer(HANG), hangUp = new AbortController(), one = code(m.look({ signal: hangUp.signal }));
  assert.equal(await code(m.look()), 'busy', 'while the picture is still drawn anew');
  await until(() => m.runs.length === 1);
  assert.equal(await code(m.look()), 'busy');
  hangUp.abort();
  assert.equal(await one, 'canceled');
  await until(() => gone(m.runs[0].pid));
  await wait(20);
  let allowed = true;
  const two = code(m.look({ check() { if (!allowed) throw new Error('revoked'); } }));
  await until(() => m.runs.length === 2);
  allowed = false;
  assert.equal(await two, 'revoked');
  await until(() => gone(m.runs[1].pid));
  await wait(20);
  assert.deepEqual([await code(m.look({ signal: hangUp.signal })), m.runs.length], ['canceled', 2], 'nothing starts for someone who has left');
  assert.ok(m.given.every(made => made.jpeg.every(byte => byte === 0)));

  const late = analyzer(HANG, { timeout: 300 });
  assert.equal(await code(late.look()), 'late');
  await until(() => gone(late.runs[0].pid));
  // Left while the picture is drawn anew: the model never starts.
  const early = new AbortController(), left = analyzer(says([]), { still: async () => { early.abort(); return { pixels: Buffer.alloc(3), jpeg: Buffer.alloc(9, 1) }; } });
  assert.deepEqual([await code(left.look({ signal: early.signal })), left.runs.length], ['canceled', 0]);
});

test('Qwen gets 30 seconds including the redraw, and a hung model is killed at the deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let at = 0;
  let spawnMs = 0, sent = 0;
  const advance = ms => { at += ms; t.mock.timers.tick(ms); };
  let model;
  const killed = [];
  function start() {
    advance(spawnMs);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { end() { sent++; } });
    child.kill = signal => { killed.push(signal); child.emit('close', null); };
    model = child;
    return child;
  }
  const vlm = createVlm({ id: VERSION, now: () => at, intact: () => true, start,
    still: async () => { advance(4500); return { pixels: Buffer.alloc(3), jpeg: Buffer.alloc(9) }; } });
  const output = () => {
    model.stdout.emit('data', Buffer.from('{"v":1,"clues":["bridge"]}\n'));
    model.emit('close', 0);
  };

  const success = vlm.look({ frame: FRAME });
  await Promise.resolve(); // redraw finished and the child timer is armed
  advance(25000);
  output();
  assert.deepEqual(await success, ['bridge']);
  assert.deepEqual(killed, []);

  spawnMs = 2500;
  const hung = code(vlm.look({ frame: FRAME }));
  await Promise.resolve();
  advance(22999);
  assert.deepEqual(killed, []);
  advance(1);
  assert.deepEqual(killed, ['SIGKILL']);
  assert.equal(await hung, 'late');

  spawnMs = 25500;
  const before = sent;
  const lateSpawn = code(vlm.look({ frame: FRAME }));
  await Promise.resolve();
  assert.equal(sent, before, 'an expired spawn never receives the picture');
  assert.deepEqual(killed, ['SIGKILL', 'SIGKILL']);
  assert.equal(await lateSpawn, 'late');

  spawnMs = 0;
  const late = code(vlm.look({ frame: FRAME }));
  await Promise.resolve();
  at += 25500; // the child answer is handled before a delayed timeout callback
  output();
  assert.equal(await late, 'late');
});

test('a Qwen file check that exhausts the deadline never starts redraw', async () => {
  let at = 0, redraws = 0;
  const vlm = createVlm({ id: VERSION, now: () => at, intact: () => { at = 30000; return true; },
    still: async () => { redraws++; return { pixels: Buffer.alloc(3), jpeg: Buffer.alloc(9) }; } });
  assert.equal(await code(vlm.look({ frame: FRAME })), 'late');
  assert.equal(redraws, 0);
});

test('the shipped Python runner can finish a simulated 29-second inference before its OS watchdog', t => {
  const bootstrap = `
import runpy, signal, sys
from types import ModuleType, SimpleNamespace

def load(*args, **kwargs):
    # Measure the real alarm armed by main(), then advance only the model's clock.
    seconds = signal.alarm(0)
    if seconds <= 29:
        signal.raise_signal(signal.SIGALRM)
    if seconds <= 30:
        raise RuntimeError("watchdog must outlast the Mac deadline")
    return SimpleNamespace(config=None), None

mlx = ModuleType("mlx_vlm")
mlx.load = load
mlx.generate = lambda *args, prompt, **kwargs: SimpleNamespace(
    text="scene" if prompt.startswith("Which best") else "bridge", finish_reason="stop")
prompts = ModuleType("mlx_vlm.prompt_utils")
prompts.apply_chat_template = lambda processor, config, text, **kwargs: text
sys.modules.update({"mlx_vlm": mlx, "mlx_vlm.prompt_utils": prompts})

def fixture(frame, event, arg):
    if event == "call" and frame.f_code.co_name == "main" and frame.f_code.co_filename == sys.argv[0]:
        sys.settrace(None)
        # Bypass platform probes and image decoding in this offline stand-in.
        frame.f_globals.update(confined=lambda: True, watch=lambda parent: None, picture=lambda jpeg: jpeg,
            sys=SimpleNamespace(flags=sys.flags, pycache_prefix=sys.pycache_prefix,
                version_info=(3, 12), argv=sys.argv, path=sys.path))

runner = sys.argv.pop(1)
sys.settrace(fixture)
runpy.run_path(runner, run_name="__main__")
`;
  const run = child.spawnSync('python3', ['-I', '-S', '-B', '-X', 'pycache_prefix=/var/empty/none',
    '-c', bootstrap, RUNNER, '/unused/packages', '/unused/model', 'bridge'], { encoding: 'utf8', input: 'picture', timeout: 5000 });
  if (run.error?.code === 'ENOENT') { t.skip('needs Python 3'); return; }
  assert.equal(run.status, 0, run.error?.message || run.signal || run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), { v: 1, clues: ['bridge'] });
});

// ------------------------------------------------- the files and the sandbox

const mac = process.platform !== 'darwin' || process.arch !== 'arm64' || os.totalmem() < 8 * 1024 ** 3 ? 'needs a Mac with Apple silicon' : false;
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
// Made-up files in the place of the interpreter, the packages and the model.
async function files(t) {
  const home = folder(t), at = { interpreter: home + '/python', packages: home + '/packages', model: home + '/model' }, put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  put(at.interpreter + '/bin/python3.12', 'interpreter');
  put(at.interpreter + '/lib/python3.12/os.py', 'library');
  fs.symlinkSync('os.py', at.interpreter + '/lib/python3.12/link.py');
  put(at.packages + '/one/__init__.py', 'package');
  put(at.packages + '/one/__pycache__/x.pyc', 'compiled');
  put(at.model + '/model.safetensors', 'weights');
  put(at.model + '/tokenizer.json', 'tokenizer');
  const pins = { python: sha('interpreter'), library: await treeHash(at.interpreter + '/lib'), packages: await treeHash(at.packages), model: { 'model.safetensors': sha('weights'), 'tokenizer.json': sha('tokenizer') } };
  const still = async () => ({ pixels: Buffer.alloc(3), jpeg: Buffer.alloc(500, 7) });
  return { home, at, pins, put, still, open: (over = {}, own = pins) => openVlm({ ...at, still, ...over }, own) };
}
const REFUSED = /missing, changed, or not the ones that are pinned/;

test('only links to inventoried sibling files can contribute to a runtime pin', { skip: mac }, async t => {
  const f = await files(t), dir = f.at.packages + '/one', link = dir + '/alias.py';
  f.put(dir + '/__pycache__/hidden.py', 'ignored');
  for (const target of ['__pycache__/hidden.py', '__pycache__', '../one', './__init__.py']) {
    fs.symlinkSync(target, link);
    await assert.rejects(treeHash(f.at.packages), REFUSED);
    fs.unlinkSync(link);
  }
  fs.symlinkSync('__init__.py', link);
  const pinned = await treeHash(f.at.packages);
  f.put(dir + '/__init__.py', 'changed');
  assert.notEqual(await treeHash(f.at.packages), pinned);
});

test('only the very files that are pinned are taken, each and no others', { skip: mac }, async t => {
  const f = await files(t);
  assert.match((await f.open()).analyzer.id, /^qwen3vl-2b-4bit\.[0-9a-f]{12}$/);
  f.put(f.at.packages + '/one/__pycache__/x.pyc', 'other compiled');
  await f.open(); // never used, see below
  const cases = {
    'weights': g => g.put(g.at.model + '/model.safetensors', 'Weights'), 'tokenizer': g => g.put(g.at.model + '/tokenizer.json', 'x'), 'one missing': g => fs.rmSync(g.at.model + '/tokenizer.json'), 'code beside the model': g => g.put(g.at.model + '/modeling.py', 'x'),
    'interpreter': g => g.put(g.at.interpreter + '/bin/python3.12', 'x'), 'library': g => g.put(g.at.interpreter + '/lib/python3.12/os.py', 'x'), 'package': g => g.put(g.at.packages + '/one/__init__.py', 'x'), 'one more package': g => g.put(g.at.packages + '/two.py', ''),
    'writable by others': g => fs.chmodSync(g.at.packages + '/one/__init__.py', 0o666), 'a folder writable by others': g => fs.chmodSync(g.at.model, 0o777),
    'a link that leads out': g => { g.put(g.home + '/other.py', 'x'); fs.symlinkSync(g.home + '/other.py', g.at.packages + '/two.py'); }, 'a link for a file': g => { fs.renameSync(g.at.model + '/tokenizer.json', g.home + '/t.json'); fs.symlinkSync(g.home + '/t.json', g.at.model + '/tokenizer.json'); }
  };
  for (const [name, change] of Object.entries(cases)) { const g = await files(t); change(g); await assert.rejects(g.open(), REFUSED, name); }
  fs.symlinkSync(f.at.model, f.home + '/linked');
  for (const over of [{ model: f.home + '/linked' }, { model: 'model' }, { model: undefined }, { interpreter: '/usr' }, { packages: f.home + '/none' }, { still: null }]) await assert.rejects(f.open(over), REFUSED, JSON.stringify(over));
  await assert.rejects(openVlm({ ...f.at, still: f.still }), REFUSED, 'and the pins of this folder fit none of it');
  const pins = require(root + 'vlm/pins.json'), names = Object.keys(pins.model);
  assert.ok([pins.python, pins.library, pins.packages, ...Object.values(pins.model)].every(value => /^[0-9a-f]{64}$/.test(value)));
  assert.ok(names.includes('tokenizer.json') && names.includes('config.json') && names.every(name => /\.(?:json|jinja|txt|safetensors|md)$|^\.gitattributes$/.test(name)), 'nothing that runs: ' + names);
});

test('each picture is refused once any of the files is not the one from the start', { skip: mac }, async t => {
  const changes = [f => f.put(f.at.model + '/tokenizer.json', 'tokenizer'), f => f.put(f.at.packages + '/new.py', ''), f => fs.rmSync(f.at.interpreter + '/lib/python3.12/link.py'), f => fs.chmodSync(f.at.interpreter + '/bin/python3.12', 0o777)];
  instead = options => runner(says(['bridge']), options);
  t.after(() => { instead = null; });
  for (const change of changes) {
    const f = await files(t), vlm = await f.open(), before = started.length;
    assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge']);
    await wait(5);
    change(f);
    assert.deepEqual([await code(vlm.look({ frame: FRAME })), started.length], ['failed', before + 1]);
  }
});

test('a file that is replaced while the picture is drawn anew is not run', { skip: mac }, async t => {
  instead = options => runner(says(['bridge']), options);
  t.after(() => { instead = null; });
  for (const change of [f => f.put(f.at.model + '/model.safetensors', 'weights'), f => f.put(f.at.packages + '/new.py', ''), f => f.put(f.at.interpreter + '/lib/python3.12/os.py', 'x'), f => fs.chmodSync(f.home, 0o777),
    f => { fs.renameSync(f.at.interpreter, f.home + '/old'); fs.cpSync(f.home + '/old', f.at.interpreter, { recursive: true, verbatimSymlinks: true }); }]) {
    const f = await files(t), made = { pixels: Buffer.alloc(3, 1), jpeg: Buffer.alloc(500, 7) };
    let now = () => {};
    const vlm = await f.open({ still: async () => { await wait(5); now(); return { pixels: Buffer.from(made.pixels), jpeg: made.jpeg }; } }), before = started.length;
    now = () => change(f);
    assert.deepEqual([await code(vlm.look({ frame: FRAME })), started.length - before], ['failed', 0], String(change));
    assert.ok(made.jpeg.every(byte => byte === 0));
  }
});

test('nobody else may be able to replace a folder on the way to the files', { skip: mac }, async t => {
  // The files one folder further down, in one that others may or may not change.
  const inside = async (mode, base) => {
    const f = await files(t), home = base ? fs.realpathSync(fs.mkdtempSync(base)) : f.home, shared = home + '/shared';
    if (base) t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    fs.mkdirSync(shared + '/own', { recursive: true });
    const at = Object.fromEntries(Object.entries(f.at).map(([name, from]) => { const to = shared + '/own/' + name; fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true }); return [name, to]; }));
    fs.chmodSync(shared, mode);
    return { ...f, home, shared, moved: at, one: name => ({ [name]: at[name] }) };
  };
  instead = options => runner(says(['bridge']), options);
  t.after(() => { instead = null; });
  for (const mode of [0o775, 0o757, 0o777, 0o1777]) for (const name of ['interpreter', 'packages', 'model']) { const f = await inside(mode); await assert.rejects(f.open(f.one(name)), REFUSED, mode.toString(8) + ' ' + name); }
  // Private below /private/tmp, which is sticky and belongs to the system.
  const f = await inside(0o755, '/private/tmp/scene-vlm-'), vlm = await f.open(f.moved), before = started.length;
  assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge']);
  // Opened up later, for a while.
  fs.chmodSync(f.shared, 0o777);
  assert.equal(await code(vlm.look({ frame: FRAME })), 'failed');
  fs.chmodSync(f.shared, 0o755);
  assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge']);
  // As if things were otherwise than anyone but the system can make them.
  const plain = fs.lstatSync;
  t.after(() => { fs.lstatSync = plain; });
  const as = (file, over) => { fs.lstatSync = (name, options) => { const info = plain(name, options); return name === file ? Object.create(info, Object.fromEntries(Object.entries(over).map(([key, value]) => [key, { value }]))) : info; }; };
  const other = BigInt(process.getuid() + 1);
  for (const [name, file, over] of [['a folder of someone else', f.shared, { uid: other }], ['one further up', f.home, { uid: other }], ['a sticky one of someone else', '/private/tmp', { uid: other }], ['not sticky', '/private/tmp', { mode: 0o40777n }],
    ['the child of it, of someone else', f.home, { uid: other }], ['the child of it, open to a group', f.home, { mode: 0o40770n }], ['the very top', '/', { mode: 0o40777n }]]) {
    as(file, over);
    assert.equal(await code(vlm.look({ frame: FRAME })), 'failed', name);
    await assert.rejects(f.open(f.moved), REFUSED, name);
    fs.lstatSync = plain;
  }
  // Another folder in the place of one, with the very files in it.
  const kept = f.shared + '-kept';
  fs.renameSync(f.shared, kept);
  fs.mkdirSync(f.shared);
  fs.renameSync(kept + '/own', f.shared + '/own');
  assert.equal(await code(vlm.look({ frame: FRAME })), 'failed');
  fs.rmSync(f.shared, { recursive: true });
  fs.symlinkSync(kept, f.shared);
  assert.equal(await code(vlm.look({ frame: FRAME })), 'failed');
  assert.equal(started.length, before + 2);
});

test('what is started is fixed, inherits nothing, and gets no word of a request', { skip: mac }, async t => {
  const f = await files(t), names = ['PYTHONPATH', 'PYTHONSTARTUP', 'DYLD_INSERT_LIBRARIES', 'HF_TOKEN'];
  names.forEach(name => { process.env[name] = '/nowhere'; });
  instead = options => runner(says([]), options);
  t.after(() => { instead = null; names.forEach(name => delete process.env[name]); });
  const vlm = await f.open();
  await vlm.look({ frame: FRAME });
  const { file, args, options } = started.at(-1), python = f.at.interpreter + '/bin/python3.12', text = fs.readFileSync(RUNNER, 'utf8');
  assert.equal(file, '/usr/bin/sandbox-exec');
  assert.deepEqual(args, ['-D', 'PYTHON=' + python, '-D', 'LIBRARY=' + f.at.interpreter + '/lib', '-D', 'PACKAGES=' + f.at.packages, '-D', 'MODEL=' + f.at.model, '-p', PROFILE, python, '-I', '-S', '-B', '-X', 'pycache_prefix=/var/empty/none', '-c', text, f.at.packages, f.at.model, Object.keys(CLUES).join()]);
  assert.deepEqual([options.shell, options.cwd, options.stdio], [false, '/', ['pipe', 'pipe', 'ignore']]);
  assert.deepEqual(Object.keys(options.env).sort(), ['HF_HOME', 'HF_HUB_DISABLE_IMPLICIT_TOKEN', 'HF_HUB_DISABLE_TELEMETRY', 'HF_HUB_OFFLINE', 'HOME', 'TMPDIR', 'TOKENIZERS_PARALLELISM', 'TRANSFORMERS_OFFLINE']);
  assert.ok([options.env.HOME, options.env.TMPDIR, options.env.HF_HOME].every(value => value === '/var/empty'));
  // Another set of files is another analyzer, to be permitted anew.
  const g = await files(t), pins = { ...g.pins, model: { ...g.pins.model, 'tokenizer.json': sha('newer') } };
  g.put(g.at.model + '/tokenizer.json', 'newer');
  assert.notEqual((await g.open({}, pins)).analyzer.id, vlm.analyzer.id);
  assert.equal((await (await files(t)).open()).analyzer.id, vlm.analyzer.id, 'where they are does not matter');
  assert.match(text, /trust_remote_code=False, local_files_only=True/);
  assert.doesNotMatch(text, /\bprint\(|sys\.std|logging|urllib|requests|pickle|subprocess|os\.system|\beval\(|\bexec\(/);
});

test('the sandbox lets a program read the model and nothing of people, write nothing, connect to nothing and start nothing', { skip: mac }, async t => {
  const home = folder(t), model = home + '/model', mine = home + '/mine.txt';
  fs.mkdirSync(model);
  fs.writeFileSync(model + '/weights', 'weights');
  fs.writeFileSync(mine, 'private');
  const heard = [], server = net.createServer(socket => { heard.push(1); socket.on('error', () => {}); socket.destroy(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const run = (program, ...args) => new Promise(resolve => {
    const one = plainSpawn('/usr/bin/sandbox-exec', ['-D', 'PYTHON=' + program, '-D', 'LIBRARY=/usr/lib', '-D', 'PACKAGES=' + model, '-D', 'MODEL=' + model, '-p', PROFILE, program, ...args], { stdio: ['ignore', 'pipe', 'ignore'], env: {}, cwd: '/' });
    let out = '';
    one.stdout.on('data', part => { out += part; });
    one.on('close', status => resolve([status === 0, out]));
  });
  assert.deepEqual(await run('/bin/cat', model + '/weights'), [true, 'weights'], 'so that the rest means something');
  assert.deepEqual(await run('/bin/cat', mine), [false, '']);
  assert.deepEqual(await run('/bin/ls', os.homedir()), [false, '']);
  for (const file of [model + '/new', home + '/new', '/private/tmp/velvo-vlm-new-' + process.pid]) { assert.equal((await run('/usr/bin/touch', file))[0], false); assert.equal(fs.existsSync(file), false); }
  assert.equal((await run('/bin/rm', '-f', model + '/weights'))[0], false);
  assert.equal(fs.readFileSync(model + '/weights', 'utf8'), 'weights');
  assert.equal((await run('/usr/bin/nc', '-z', '-w', '1', '127.0.0.1', String(server.address().port)))[0], false);
  assert.deepEqual(heard, []);
  assert.equal((await run('/usr/bin/env', '/usr/bin/true'))[0], false);
});

// ------------------------------------------------- the service and its server

const source = { title: 'Harbor notes', url: 'https://example.org/notes' };
const NOTES = [readNote({ work: { kind: 'movie', title: 'Glass Harbor', year: 2031, duration: 7200 }, facts: [{ template: 'note', kind: 'prop', clue: 'bridge', source, values: { text: 'Any bridge.' } }] })];
const looks = (ids = ['bridge']) => { const o = { count: 0, vision: { analyzer: { id: VERSION, name: QWEN }, offline: true, look: async () => { o.count++; return ids; } } }; return o; };
const APPLE = ids => ({ look: async () => ids });
const stub = (items = [film()]) => { const world = wikidata(items), net = fakeRequest(world.answer); return { asked: world.asked, calls: net.calls, wikidata: createWikidata({ exchange: createTransport(net.request) }) }; };
const serviceOf = (vision, over = {}) => createService({ instance: INSTANCE, vision, ...over });
const own = (service, over = {}) => ({ disclosure: service.disclosure.id, research: null, frame: true, dialogue: false, local: true, ...over });
const open = (service, over = {}) => ({ disclosure: service.disclosure.id, research: true, frame: true, dialogue: false, wikidata: true, ...over });
const ask = (service, consent, body = {}) => service.facts(parseRequest(facts({ consent, ...(consent.frame ? { frame: JPEG } : {}), ...body })), signal());

test('both modes name the analyzer that really looks, with its version, in what is permitted', async () => {
  const q = looks(), local = serviceOf(q.vision), web = serviceOf(q.vision, { wikidata: stub().wikidata });
  assert.deepEqual(local.disclosure, { id: INSTANCE + ':' + VERSION, search: null, analysis: QWEN, local: true });
  assert.deepEqual(web.disclosure, { id: INSTANCE + ':wikidata:' + VERSION, search: null, analysis: QWEN, web: 'Wikidata' });
  assert.deepEqual([local.binding, web.binding, local.offline, web.offline], [local.disclosure.id, web.disclosure.id, true, true]);
  const first = await ask(local, own(local)), second = await ask(web, open(web));
  assert.deepEqual([first.research, first.vision, first.clues, first.cards], ['local', 'done', [{ id: 'bridge', from: 'vision' }], []], 'also without a single note');
  assert.deepEqual([second.research, second.cards[0].values.place, second.cards[0].match], ['done', 'Verrin Bridge, Portugal', 'related']);
  assert.equal((await ask(serviceOf(q.vision, { notes: () => NOTES }), own(local))).cards[0].match, 'related');
});

test('permission for one analyzer, version or mode is none for another, and no picture is looked at for it', async () => {
  const q = looks(), kinds = { local: serviceOf(q.vision), web: serviceOf(q.vision, { wikidata: stub().wikidata }), other: serviceOf({ ...q.vision, analyzer: { id: VERSION.replace('0123', 'ffff'), name: QWEN } }),
    revised: serviceOf(q.vision, { revision: 2 }), apple: serviceOf({ look: q.vision.look }), appleWeb: serviceOf({ look: q.vision.look }, { wikidata: stub().wikidata }) };
  assert.equal(new Set(Object.values(kinds).map(one => one.disclosure.id)).size, 6);
  const consent = one => one.disclosure.web ? open(one) : own(one);
  for (const [to, service] of Object.entries(kinds)) for (const [from, given] of Object.entries(kinds)) {
    const before = q.count, answer = await ask(service, consent(given)), right = to === from;
    assert.deepEqual([answer.clues.length, q.count - before], right ? [1, 1] : [0, 0], from + ' for ' + to);
    // The right words, but said about the other mode.
    if (!right && !!service.disclosure.web !== !!given.disclosure.web) { await ask(service, { ...consent(given), disclosure: service.disclosure.id }); assert.equal(q.count, before); }
  }
  const before = q.count;
  assert.equal((await ask(kinds.local, own(kinds.local, { frame: false }))).vision, 'declined');
  assert.equal((await ask(kinds.local, own(kinds.local), { frame: undefined })).vision, 'missing');
  assert.equal(q.count, before);
});

test('trouble with it is told as such: no clue, no other analyzer and no other mode in its place', async () => {
  for (const name of ['late', 'busy', 'failed']) {
    const vision = { ...looks().vision, look: async () => { throw Object.assign(new Error(name), { code: name }); } }, s = stub();
    const local = serviceOf(vision, { notes: () => NOTES }), web = serviceOf(vision, { wikidata: s.wikidata }), first = await ask(local, own(local)), second = await ask(web, open(web));
    assert.deepEqual([first.vision, first.clues, first.cards.map(card => card.match)], [name, [], ['title']]);
    assert.deepEqual([second.vision, second.clues, second.cards.map(card => card.match)], [name, [], ['title', 'title', 'title']]);
  }
});

test('with the web it can only be put together offline, without a preview, and on this Mac alone', () => {
  const q = looks(), live = createWikidata({ exchange: createTransport() });
  assert.deepEqual([live.live, stub().wikidata.live], [true, false]);
  assert.throws(() => serviceOf(q.vision, { wikidata: live }), /connection to the web/);
  assert.throws(() => serviceOf(q.vision, { wikidata: { lookup() {} } }), /connection to the web/, 'nor with one that does not say');
  assert.throws(() => serviceOf({ ...q.vision, offline: undefined }), /offline only/);
  assert.throws(() => serviceOf(q.vision, { still: { arrive: () => 1 } }), /no preview/);
  assert.throws(() => serviceOf(q.vision, { search: { id: 'brave', name: 'Brave Search', run() {} } }), /no other provider/);
  const at = (host, service) => createServer({ host, port: 0, name: NAME, tls: LEAF, store: {}, service, pairing: createPairing() });
  assert.throws(() => at('192.168.1.20', serviceOf(q.vision)), /this Mac alone/);
  at('127.0.0.1', serviceOf(q.vision));
  at('192.168.1.20', serviceOf(APPLE([])));
});

test('no part of the service leads to one with files or a program of the caller', () => {
  const others = fs.readdirSync(folderOf).filter(name => name.endsWith('.js') && name !== 'vlm.js'), using = [];
  assert.ok(others.length > 10);
  others.forEach(name => {
    const text = fs.readFileSync(folderOf + name, 'utf8');
    assert.doesNotMatch(text, /openVlm|createVlm/, name);
    if (/require\([^)]*vlm/.test(text)) using.push(name);
    // Only when it is needed: never while the module itself is loaded.
    assert.doesNotMatch(text, /^(?:const|let|var) [^\n]*require\([^)]*vlm/m, name);
  });
  assert.deepEqual(using, ['cli.js', 'service.js']);
  assert.match(fs.readFileSync(folderOf + 'cli.js', 'utf8'), /openInstalled\(settings\.local\.program\)/);
  const seen = child.spawnSync(process.execPath, ['-e', `require(${JSON.stringify(folderOf + 'cli.js')}); console.log(Object.keys(require.cache).some(name => /vlm/.test(name)))`], { encoding: 'utf8' });
  assert.equal(seen.stdout, 'false\n');
});

test('over TLS: a player that is removed, hangs up or asks anew ends the process, and an old permission starts none', async t => {
  const home = folder(t), store = config.open(home);
  fs.writeFileSync(home + '/cert.pem', LEAF.cert);
  fs.writeFileSync(home + '/key.pem', LEAF.key, { mode: 0o600 });
  store.init({ host: '127.0.0.1', port: 8765, name: NAME, cert: home + '/cert.pem', key: home + '/key.pem' });
  const logs = [];
  let n = 0;
  for (const mode of ['local', 'web']) {
    let hang = false;
    const m = analyzer('', { start: () => { const one = runner(hang ? HANG : says(['bridge'])); m.runs.push(one); return one; } }), service = serviceOf(m.vlm, mode === 'web' ? { wikidata: stub().wikidata } : {});
    const server = createServer({ host: '127.0.0.1', port: 0, name: NAME, tls: LEAF, store, service, pairing: createPairing(), log: text => logs.push(text) }), { port } = await server.listen(), client = create(loopback()), token = store.addClient();
    t.after(() => server.close());
    const send = (action, over = {}) => {
      const message = { sender: 'io.github.ftanborn.velvo', isSubscription: true, uniqueToken: 'v' + ++n, payload: { action, host: ADDRESS, port, name: NAME, ca: CA.base64, token, body: { v: 1 }, ...over } };
      return { message, answer: new Promise(resolve => { message.respond = resolve; client.handle(message); }) };
    };
    const press = (over = {}, consent = mode === 'web' ? open(service) : own(service)) => send('facts', { binding: service.binding, body: facts({ work: work(), consent, frame: 'data:image/jpeg;base64,' + FRAME }), ...over });
    const { reply } = await press().answer;
    assert.deepEqual([reply.clues, reply.disclosure.analysis, m.runs.length], [[{ id: 'bridge', from: 'vision' }], QWEN, 1]);
    // What was permitted for Apple Vision, by name of the service or in the request.
    assert.equal((await press({ binding: INSTANCE + (mode === 'web' ? ':wikidata' : '') + ':vision' }).answer).reason, 'changed');
    const stale = await press({}, { ...(mode === 'web' ? open(service) : own(service)), disclosure: INSTANCE + (mode === 'web' ? ':wikidata' : '') + ':vision' }).answer;
    assert.deepEqual([stale.reply.clues, m.runs.length], [[], 1]);

    hang = true;
    const left = press();
    await until(() => m.runs.length === 2);
    client.cancel(left.message);
    await until(() => gone(m.runs[1].pid));
    await wait(20);
    const removed = press();
    await until(() => m.runs.length === 3);
    store.revoke('all');
    assert.equal((await removed.answer).reason, 'unauthorized');
    await until(() => gone(m.runs[2].pid));
    assert.deepEqual([(await press().answer).reason, (await send('status').answer).reason, m.runs.length], ['unauthorized', 'unauthorized', 3]);
  }
  assert.doesNotMatch(logs.join(), /bridge|Glass|qwen/i);
});

// ------------------------------------------------- the check with the real one

test('the check with the real model keeps no picture unless a folder is named for it', () => {
  const plain = { orphan: false, interpreter: '/a', lab: '/b', home: null, shots: null };
  assert.deepEqual(chosen(['/a', '/b']), plain);
  assert.deepEqual(chosen(['/a', '/b', '--screenshots', '/c']), { ...plain, shots: '/c' });
  assert.deepEqual(chosen(['--orphan', '/a', '/b', '/home']), { ...plain, orphan: true, home: '/home' });
  for (const given of [[], ['/a'], ['/a', '/b', '/c'], ['/a', '/b', '--screenshots'], ['/a', '/b', '--screenshots', ''], ['/a', '/b', '--screenshots', '--x'], ['/a', '/b', '--shots', '/c'], ['/a', '/b', '--screenshots', '/c', '/d'], ['--orphan', '/a', '/b'], ['--orphan', '/a', '/b', '/home', '--screenshots'], ['--screenshots', '/c', '/a', '/b']]) assert.equal(chosen(given), null, given.join(' '));
  const script = path.join(__dirname, '../tools/browser-fixture/run-scene-vlm.cjs'), text = fs.readFileSync(script, 'utf8');
  assert.equal(text.match(/\.screenshot\(/g).length, 1);
  assert.match(text, /if \(shots\) await page\.screenshot\(/);
  const run = child.spawnSync(process.execPath, [script, '/a', '/b', '/c'], { encoding: 'utf8', timeout: 20000 });
  assert.deepEqual([run.status, run.stdout, /^Usage: /.test(run.stderr)], [1, '', true], 'the folder without its name is refused');
});

test('it waits for no program that never starts, and leaves none behind', async t => {
  const spawned = [], failed = Promise.reject(new Error('failed'));
  await assert.rejects(begun(spawned, 0, failed), /over before the model was started/);
  await assert.rejects(begun(spawned, 0, Promise.resolve([])), /over before the model was started/);
  await assert.rejects(begun(spawned, 0, new Promise(() => {}), 30), /not started in time/);
  await assert.rejects(begun([{ pid: undefined }], 0, new Promise(() => {})), /could not be started/);
  const soon = begun(spawned, 0, new Promise(() => {}));
  spawned.push({ pid: 5 });
  assert.equal(await soon, spawned[0]);

  const service = body => { const one = plainSpawn(process.execPath, ['-e', body], { stdio: ['ignore', 'pipe', 'ignore'] }); t.after(() => one.kill('SIGKILL')); return one; };
  for (const [body, why, ms] of [['process.exit(1);', /ended before/], ['', /ended before/], ['console.log("undefined");' + HANG, /something else/], ['console.log("0");' + HANG, /something else/], ['process.stdout.write("1".repeat(50));' + HANG, /something else/], [HANG, /in time/, 200]]) {
    const one = service(body);
    await assert.rejects(pidFrom(one, ms), why, body);
    await until(() => gone(one.pid));
  }
  await assert.rejects(pidFrom(plainSpawn('/nonexistent/program', [], { stdio: ['ignore', 'pipe', 'ignore'] })), /could not be started/);
  const one = service('console.log(process.pid);' + HANG);
  assert.equal(await pidFrom(one), one.pid);

  // The real one, with nothing to prepare from.
  const home = folder(t), script = path.join(__dirname, '../tools/browser-fixture/run-scene-vlm.cjs'), nothing = child.spawnSync(process.execPath, [script, '--orphan', home + '/python', home + '/lab', home], { encoding: 'utf8', timeout: 20000 });
  assert.deepEqual([nothing.status, nothing.stdout, nothing.stderr], [1, '', '']);
});

// ------------------------------------------------------------------- the TV

const SCRIPTS = ['i18n', 'subtitle-overlay', 'external-subtitles', 'mkv-subtitles', 'scrub', 'subtitle-sync', 'subtitle-timing', 'subtitle-picker', 'vod-relay', 'scene-facts', 'player', 'discovery'];
const LOCAL = { id: INSTANCE + ':' + VERSION, search: null, analysis: QWEN, local: true }, WEB = { id: INSTANCE + ':wikidata:' + VERSION, search: null, analysis: QWEN, web: 'Wikidata' };
const SEEN = { research: 'local', vision: 'done', clues: [{ id: 'bridge', from: 'vision' }], cards: [] }, FOUND = { ...SEEN, research: 'done' };
const json = value => JSON.parse(JSON.stringify(value));
function tv({ mac: says = LOCAL, known = says, consent, lang = 'en', answer = SEEN, title = 'Glass Harbor', statusDelay = 0, frameDelay = 0, factsDelay = 0 } = {}) {
  const clock = { now: 1e12 }, s = loadApp({ scripts: SCRIPTS, clock }), { A, F, body } = s, sent = [], canceled = [];
  const after = (delay, fn) => { if (delay) s.context.setTimeout(fn, delay); else fn(); };
  s.context.window.performance = { now: () => clock.now };
  s.context.window.webOS = { service: { request(uri, { parameters, onSuccess }) {
    if (parameters.action === 'facts') sent.push(json(parameters.body));
    after(parameters.action === 'facts' ? factsDelay : statusDelay, () => onSuccess({
      returnValue: true, reply: json({ v: 1, instance: INSTANCE, binding: says.id, disclosure: says, ...(parameters.action === 'facts' ? answer : {}) })
    }));
    return { cancel() { canceled.push(parameters.action); } };
  } } };
  A.relayFrame = null;
  A.creds = { type: 'xtream', base: 'fixture-provider', user: 'fixture-user', pass: 'fixture-password' };
  A.lang = lang;
  A.store.set('velvo_scene_companion', { address: ADDRESS + ':8765', name: NAME, ca: '', instance: INSTANCE, token: 'T'.repeat(43), binding: known.id, disclosure: known, grant: 'g1' });
  if (consent) A.prefs.sceneFacts = { grant: 'g1', id: known.id, research: !!known.web, frame: true, dialogue: false, keep: false, ...(known.web ? { web: 'Wikidata' } : { local: true }), ...consent };
  const item = { kind: 'movie', id: 1, title, year: '2031', imdbId: 'tt9900001', ext: 'mp4' }, node = name => body.descendants().find(one => one.getAttribute('data-key') === name);
  const panel = A.sceneFacts.open(body, { item, copy: item, time: 600.4, duration: 7200, dialogue() { throw new Error('a line was read'); },
    frame: done => after(frameDelay, () => done(JPEG.replace(/base64,.*/, 'base64,/9j/' + 'A'.repeat(400)))) }, { live: () => true, close() { panel.close(); } });
  if (!statusDelay && !frameDelay && !factsDelay) clock.now += 800;
  return { sent, canceled, node, wait: s.wait, close: panel.close, press(name) { F.set(node(name)); node(name).onok(); clock.now += 800; },
    seen: () => body.querySelector('.fp-seen'), focused: () => s.document.activeElement,
    get state() { return body.querySelector('.facts-panel')?.getAttribute('data-state'); }, get text() { return body.querySelector('.facts-panel').textContent; } };
}

test('a Qwen picture gets a fresh panel wait after slow status and capture in both modes', () => {
  for (const [mac, answer] of [[LOCAL, SEEN], [WEB, FOUND]]) {
    const s = tv({ mac, answer, consent: {}, statusDelay: 7900, frameDelay: 2900, factsDelay: 34999 });
    s.wait(10799);
    assert.equal(s.sent.length, 0);
    s.wait(1);
    assert.ok(s.sent[0].frame);
    s.wait(34998);
    assert.equal(s.state, 'loading');
    s.wait(1);
    assert.ok(s.seen());

    const closed = tv({ mac, answer, consent: {}, factsDelay: 31000 });
    closed.wait(24000);
    closed.close();
    assert.ok(closed.canceled.includes('facts'));
    closed.wait(10000);
    assert.equal(closed.state, undefined);
  }
});

test('status and capture keep their deadlines, and a hung picture request expires', () => {
  const overdue = tv({ consent: {}, statusDelay: 8001 });
  overdue.wait(8001);
  assert.deepEqual(overdue.sent, []);
  assert.match(overdue.text, /took too long/);

  const missed = tv({ consent: {}, statusDelay: 7900, frameDelay: 3001, factsDelay: 31000 });
  missed.wait(10900);
  assert.equal(missed.sent[0].frame, undefined);
  missed.wait(11100);
  assert.match(missed.text, /took too long/);
  missed.wait(31000);
  assert.equal(missed.seen(), null);

  const hung = tv({ consent: {}, factsDelay: 37001 });
  hung.wait(36999);
  assert.equal(hung.state, 'loading');
  hung.wait(2);
  assert.match(hung.text, /took too long/);
  assert.equal(hung.seen(), null);
});

test('the TV asks for this analyzer by its name, in both modes and languages', () => {
  for (const mac of [LOCAL, WEB]) for (const lang of ['en', 'tr']) {
    const s = tv({ mac, lang, answer: mac.web ? FOUND : SEEN });
    assert.deepEqual([s.state, s.sent.length, s.node('facts-frame').getAttribute('aria-checked')], ['consent', 0, 'false']);
    assert.ok(s.text.includes(QWEN) && !/Apple/.test(s.text));
    s.press('facts-frame');
    s.press('facts-allow');
    assert.deepEqual([s.sent.length, s.sent[0].consent.disclosure], [1, mac.id]);
    assert.ok(s.text.includes(QWEN), 'and names it with the answer');
  }
});

test('a clue is shown first and by itself, with no note, no place and no search, and never as a fact', () => {
  const texts = { en: [/^Possible visual clueYour Mac's guess from the picture, not a fact: BridgeIt may be wrong\. It does not tell which scene or place this is\.$/, /Scene facts for this moment|This scene/], tr: [/^Olası görsel ipucuMac'in görüntüden tahmini, bilgi değil: KöprüYanlış olabilir\. Hangi sahne ya da yer olduğunu göstermez\.$/, /Bu anın sahne bilgileri|Bu sahne:/] };
  for (const [lang, [right, wrong]] of Object.entries(texts)) for (const [mac, answer] of [[LOCAL, SEEN], [WEB, FOUND], [WEB, { ...FOUND, research: 'network' }], [WEB, { ...FOUND, research: 'identity' }]]) {
    const s = tv({ mac, lang, answer, consent: {} });
    assert.equal(s.state, 'none');
    assert.match(s.seen().textContent, right);
    assert.equal(s.seen().parentNode.children[0], s.seen());
    assert.doesNotMatch(s.text, wrong);
    assert.deepEqual([s.focused().getAttribute('data-key'), s.focused().getAttribute('aria-describedby'), s.seen().getAttribute('id')], ['facts-close', 'facts-seen', 'facts-seen']);
  }
  // Nothing recognized, or no look at all: nothing is claimed.
  for (const vision of ['none', 'late', 'busy', 'failed']) { const s = tv({ answer: { ...SEEN, vision, clues: [] }, consent: {} }); assert.deepEqual([s.state, s.seen()], ['none', null], vision); }
  // With places the clue stays first, and the way with the remote begins at the way to them.
  const place = { kind: 'location', template: 'filmed_at', values: { place: 'Verrin Bridge' }, match: 'title', clue: null, from: null, to: null, origin: 'wikidata', source: { title: 'Wikidata', url: 'https://www.wikidata.org/wiki/' + WORK + '#P915', place: 'https://www.wikidata.org/wiki/' + AT.bridge } };
  const s = tv({ mac: WEB, answer: { ...FOUND, cards: [place] }, consent: {} });
  assert.deepEqual([s.state, s.seen().parentNode.children[0] === s.seen(), s.focused().getAttribute('data-key')], ['none', true, 'facts-title']);
  s.press('facts-title');
  assert.equal(s.seen(), null, 'the guess is not among the facts');
  assert.match(s.node('facts-card-0').textContent, /The title in general/);
});

test('a title such as Spider-Man, which Wikidata never gets, still gets its clue', () => {
  for (const mac of [LOCAL, WEB]) {
    const s = tv({ mac, title: 'Spider-Man', answer: mac.web ? { ...FOUND, research: 'identity' } : SEEN, consent: {} });
    assert.deepEqual([s.sent.length, s.sent[0].work.title, !!s.sent[0].frame, s.state], [1, 'Spider-Man', true, 'none']);
    assert.match(s.seen().textContent, /Bridge/);
    parseRequest({ ...s.sent[0], frame: JPEG }); // the one above only has the start of a picture
  }
});

test('on the TV too a permission for Apple Vision, another version or the other mode is none', () => {
  const apple = { ...LOCAL, id: INSTANCE + ':vision', analysis: 'Apple Vision' }, appleWeb = { ...WEB, id: INSTANCE + ':wikidata:vision', analysis: 'Apple Vision' }, newer = { ...LOCAL, id: LOCAL.id.replace('0123', 'ffff') };
  for (const [known, says] of [[apple, LOCAL], [LOCAL, apple], [appleWeb, WEB], [WEB, appleWeb], [LOCAL, WEB], [WEB, LOCAL], [LOCAL, newer]]) {
    const s = tv({ known, mac: says, consent: {} });
    assert.deepEqual([s.state, s.sent.length], ['consent', 0], known.id + ' ' + says.id);
    assert.ok(s.text.includes(says.analysis));
  }
  assert.equal(tv({ consent: {} }).state, 'none', 'its own counts');
});
