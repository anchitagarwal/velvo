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
const tls = require('node:tls');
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
const { openVlm, createVlm, treeHash, NAME: QWEN, PROFILE, RUNNER, IDLE } = require(root + 'vlm.js');
const { parseRequest, CLUES } = require(root + 'contract.js');
const { createService } = require(root + 'service.js');
const { createServer, createPairing } = require(root + 'server.js');
const { createTransport, ProviderError } = require(root + 'transport.js');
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
const MAGIC = Buffer.from('VLM1', 'ascii');
function frameOf(tag, body) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1');
  const head = Buffer.alloc(24);
  MAGIC.copy(head, 0);
  tag.copy(head, 4);
  head.writeUInt32BE(payload.length, 20);
  return Buffer.concat([head, payload]);
}
const says = clues => `reply(tag, '{"v":1,"clues":${JSON.stringify(clues)}}\\n');`, HANG = 'setInterval(() => {}, 1000);';
// Persistent binary-framed stand-in for the model. body runs once per received VLM1 frame.
function runner(body, options = { stdio: ['pipe', 'pipe', 'ignore'], env: {} }) {
  const script = `
const fs = require('fs');
const MAGIC = Buffer.from('VLM1', 'ascii');
const BRIDGE = '{"v":1,"clues":["bridge"]}\\n';
let buf = Buffer.alloc(0);
function frame(tag, text) {
  const body = Buffer.isBuffer(text) ? text : Buffer.from(text, 'latin1');
  const head = Buffer.alloc(24);
  MAGIC.copy(head, 0);
  tag.copy(head, 4);
  head.writeUInt32BE(body.length, 20);
  return Buffer.concat([head, body]);
}
const reply = (tag, text) => fs.writeSync(1, frame(tag, text));
const rawWrite = data => fs.writeSync(1, Buffer.isBuffer(data) ? data : Buffer.from(data, 'latin1'));
process.stdin.on('data', chunk => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 24) {
    if (!buf.subarray(0, 4).equals(MAGIC)) process.exit(1);
    const len = buf.readUInt32BE(20);
    if (buf.length < 24 + len) return;
    const tag = Buffer.from(buf.subarray(4, 20));
    const payload = Buffer.from(buf.subarray(24, 24 + len));
    const size = payload.length;
    buf = buf.subarray(24 + len);
    ${body}
  }
});
process.stdin.resume();
`;
  return plainSpawn(process.execPath, ['-e', script], options);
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

test('one lazy persistent worker gets the redrawn picture, reuses across looks, and may name one known thing or none', async () => {
  for (const ids of [['bridge'], []]) {
    const m = analyzer(`if (size === 500) ${says(ids)}`);
    assert.equal(m.runs.length, 0, 'lazy: nothing spawned before first look');
    assert.deepEqual(await m.look(), ids);
    assert.equal(m.runs.length, 1);
    assert.deepEqual(await m.look(), ids);
    assert.equal(m.runs.length, 1, 'second look reuses the warm worker');
    assert.ok(m.given.every(g => g.pixels.every(byte => byte === 0) && g.jpeg.every(byte => byte === 0)), 'all copies are wiped');
    await m.vlm.close();
    assert.equal(gone(m.runs[0].pid), true);
  }
  assert.deepEqual([analyzer('').vlm.analyzer, analyzer('').vlm.offline, analyzer('').vlm.still], [{ id: VERSION, name: QWEN }, true, undefined]);
});

test('anything else that comes out is a failure, not an answer and not "nothing"', async () => {
  for (const body of ['process.exit(0);', says(['bridge', 'boat']), says(['warship']), says(['constructor']), 'rawWrite("bridge\\n");', 'rawWrite("I see a bridge.");',
    `rawWrite(Buffer.concat([frame(tag, BRIDGE), frame(tag, BRIDGE)]));`, `rawWrite(Buffer.concat([frame(tag, BRIDGE), Buffer.from('X')]));`, `reply(tag, '{"v":1,"clues":["bridge"],"text":"x"}\\n');`, `rawWrite('x'.repeat(100000));`, 'process.kill(process.pid, "SIGKILL");',
    `reply(Buffer.alloc(16, 9), '{"v":1,"clues":["bridge"]}\\n');`, `reply(tag, '');`, `rawWrite(Buffer.concat([Buffer.from('BAD1'), tag, Buffer.from([0,0,0,4]), Buffer.from('test')]));`,
    `rawWrite(Buffer.concat([MAGIC, tag, Buffer.from([0,0,1,1]), Buffer.alloc(257, 65)]));`, `rawWrite(Buffer.concat([MAGIC, tag, Buffer.from([0,0,0,25]), Buffer.from('{"v":1,"clues":["bridge"]}\\nX')]));`,
    `rawWrite(Buffer.concat([MAGIC, tag, Buffer.from([0,0,0,10]), Buffer.from('short')])); process.exit(0);`]) {
    const m = analyzer(body);
    assert.equal(await code(m.look()), 'failed', body.slice(0, 60));
    assert.ok(m.given[0].jpeg.every(byte => byte === 0));
    await until(() => gone(m.runs[0].pid));
  }
  assert.equal(await code(analyzer('', { start() { throw new Error('a path'); } }).look()), 'failed');
});

test('a wrong magic, tag or length fails at once, without waiting for a body or the deadline', async () => {
  const wrong = [`rawWrite('VLM2');`, `rawWrite(Buffer.concat([MAGIC, Buffer.alloc(6, 9)]));`, `rawWrite(Buffer.concat([MAGIC, Buffer.alloc(16, 9), Buffer.from([0, 0, 0, 27])]));`,
    `rawWrite(Buffer.concat([MAGIC, tag, Buffer.from([0, 0, 1, 1])]));`, `rawWrite(Buffer.concat([MAGIC, tag, Buffer.from([0, 0, 0, 0])]));`,
    // A length that cannot be 1 to 256 any more, whatever its last bytes are.
    `rawWrite(Buffer.concat([MAGIC, tag, Buffer.from([1])]));`, `rawWrite(Buffer.concat([MAGIC, tag, Buffer.from([0, 1])]));`, `rawWrite(Buffer.concat([MAGIC, tag, Buffer.from([0, 0, 2])]));`,
    `rawWrite(Buffer.concat([MAGIC, tag])); setTimeout(() => rawWrite(Buffer.from([0x80])), 20);`];
  for (const body of wrong) {
    const m = analyzer(body + HANG, { timeout: 3000 }), from = performance.now();
    assert.equal(await code(m.look()), 'failed', body);
    assert.ok(performance.now() - from < 2000, body + ': at once, not after 30 s');
    await until(() => gone(m.runs[0].pid));
  }
  // The start of the right header is no answer yet: it waits, and is late.
  for (const start of ['tag.subarray(0, 8)', 'tag', 'tag, Buffer.from([0])', 'tag, Buffer.from([0, 0])', 'tag, Buffer.from([0, 0, 1])', 'tag, Buffer.from([0, 0, 0])']) {
    const right = analyzer(`rawWrite(Buffer.concat([MAGIC, ${start}]));` + HANG, { timeout: 300 });
    assert.equal(await code(right.look()), 'late', start);
    await until(() => gone(right.runs[0].pid));
  }
  // A length of 256, split before its last byte, still waits for its body.
  const long = analyzer(`rawWrite(Buffer.concat([MAGIC, tag, Buffer.from([0, 0, 1])])); setTimeout(() => rawWrite(Buffer.from([0])), 20);` + HANG, { timeout: 300 });
  assert.equal(await code(long.look()), 'late');
  await until(() => gone(long.runs[0].pid));
});

test('bytes after an answer fail it in the same chunk, and when they come later the worker is not used again', async () => {
  for (const later of [`rawWrite('X');`, `reply(tag, BRIDGE);`]) {
    const m = analyzer(`reply(tag, BRIDGE); setTimeout(() => { ${later} }, 40);`);
    assert.deepEqual(await m.look(), ['bridge'], 'what was given cannot be taken back');
    await until(() => gone(m.runs[0].pid));
    assert.deepEqual([await m.look(), m.runs.length], [['bridge'], 2], 'a new worker for the next picture');
    await m.vlm.close();
  }
});

test('without a usable picture, or after a file was changed, nothing is started and any warm worker is killed', async () => {
  const refusing = analyzer(says([]), { still: async () => { throw Object.assign(new Error('failed'), { code: 'failed' }); } });
  assert.deepEqual([await code(refusing.look()), refusing.runs.length], ['failed', 0]);
  const changed = analyzer(says([]));
  assert.equal(await code(changed.look()), 'ok');
  assert.equal(gone(changed.runs[0].pid), false, 'warm worker stays alive while valid');
  changed.intact = false;
  assert.deepEqual([await code(changed.look()), changed.given.length, changed.runs.length], ['failed', 1, 1]);
  await until(() => gone(changed.runs[0].pid));
});

test('a file that changes while the picture is drawn anew stops the model, and leaving or being late still counts', async () => {
  const drawn = () => ({ pixels: Buffer.alloc(24, 90), jpeg: Buffer.alloc(500, 7) }), wiped = made => made.pixels.every(byte => byte === 0) && made.jpeg.every(byte => byte === 0);
  // state: what intact() says at each of the two times it is asked.
  async function run(during, over = {}, options = {}) {
    const made = drawn(), asked = [], m = analyzer(says(['bridge']), { still: async () => { await wait(5); during(); return made; }, ...over, intact: () => { asked.push(1); return over.intact ? over.intact(asked.length) : true; } });
    const result = await code(m.look(options));
    assert.ok(wiped(made), 'the picture is gone');
    await m.vlm.close();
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
  await again.vlm.close();
});

test('warm worker is immediately SIGKILLed on abort, timeout, or integrity failure during redraw', async () => {
  for (const kind of ['abort', 'late', 'intact2', 'revoked']) {
    let phase = 0, at = 0;
    const ctrl = new AbortController();
    let allow = true, okIntact = true;
    const m = analyzer(says(['bridge']), {
      now: () => at,
      intact: () => okIntact,
      still: async () => {
        phase++;
        if (phase === 2) {
          await wait(5);
          if (kind === 'abort') ctrl.abort();
          else if (kind === 'late') at = 30000;
          else if (kind === 'intact2') okIntact = false;
          else if (kind === 'revoked') allow = false;
        }
        return { pixels: Buffer.alloc(24, 90), jpeg: Buffer.alloc(500, 7) };
      }
    });
    assert.deepEqual(await m.look(), ['bridge']);
    assert.equal(gone(m.runs[0].pid), false);
    const res = await code(m.look({ signal: ctrl.signal, check() { if (!allow) throw new Error('revoked'); } }));
    assert.equal(res, kind === 'abort' ? 'canceled' : kind === 'intact2' ? 'failed' : kind, kind);
    await until(() => gone(m.runs[0].pid));
    assert.equal(m.runs.length, 1);
  }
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

test('Qwen gets 30 seconds including the redraw, reuses warm worker within 5 minutes idle, and kills at deadline or idle expiry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let at = 0;
  let spawnMs = 0, sent = 0, spawns = 0, lastTag = null;
  const advance = ms => { at += ms; t.mock.timers.tick(ms); };
  let model;
  const killed = [];
  function start() {
    spawns++;
    advance(spawnMs);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), {
      write(chunk, cb) {
        sent++;
        lastTag = Buffer.from(chunk.subarray(4, 20));
        if (cb) cb(null);
        return true;
      }
    });
    child.kill = signal => { killed.push(signal); child.emit('close', null); };
    model = child;
    return child;
  }
  const vlm = createVlm({ id: VERSION, now: () => at, intact: () => true, start,
    still: async () => { advance(4500); return { pixels: Buffer.alloc(3), jpeg: Buffer.alloc(120) }; } });
  const output = (body = '{"v":1,"clues":["bridge"]}\n', tag = lastTag) => {
    model.stdout.emit('data', frameOf(tag, body));
  };

  assert.equal(IDLE, 300000);
  const success = vlm.look({ frame: FRAME });
  await Promise.resolve(); // redraw finished and the child timer is armed
  advance(25000);
  output();
  assert.deepEqual(await success, ['bridge']);
  assert.deepEqual([spawns, killed], [1, []]);

  // Idle for 250 s (< 5 min): still warm; reuse resets the 5-minute idle timer.
  advance(250000);
  assert.deepEqual(killed, []);
  const warm = vlm.look({ frame: FRAME });
  await Promise.resolve();
  assert.equal(spawns, 1, 'reused warm worker within 5 minutes');
  output('{"v":1,"clues":["tower"]}\n');
  assert.deepEqual(await warm, ['tower']);
  // Idle 299999 ms after warm reuse -> still alive; +1 ms -> SIGKILLed!
  advance(299999);
  assert.deepEqual(killed, []);
  advance(1);
  assert.deepEqual(killed, ['SIGKILL']);

  // After idle SIGKILL, next look spawns a fresh worker and honors 30 s total deadline.
  spawnMs = 2500;
  const hung = code(vlm.look({ frame: FRAME }));
  await Promise.resolve();
  assert.equal(spawns, 2);
  advance(22999);
  assert.deepEqual(killed, ['SIGKILL']);
  advance(1);
  assert.deepEqual(killed, ['SIGKILL', 'SIGKILL']);
  assert.equal(await hung, 'late');

  spawnMs = 25500;
  const before = sent;
  const lateSpawn = code(vlm.look({ frame: FRAME }));
  await Promise.resolve();
  assert.equal(sent, before, 'an expired spawn never receives the picture');
  assert.deepEqual(killed, ['SIGKILL', 'SIGKILL', 'SIGKILL']);
  assert.equal(await lateSpawn, 'late');

  spawnMs = 0;
  const late = code(vlm.look({ frame: FRAME }));
  await Promise.resolve();
  at += 25500; // the child answer is handled before a delayed timeout callback
  output();
  assert.equal(await late, 'late');
  assert.equal(killed.length, 4);
});

// Workers by hand: what each was sent, when it is killed, and when it is gone.
// ends: the signal and the closing of each pipe, in order. throwing: a signal
// that cannot be sent.
function manual() {
  const o = { children: [], kills: [], order: [], ends: [], throwing: false };
  o.start = () => {
    const one = new EventEmitter(), pid = 1000 + o.children.length;
    one.pid = pid;
    one.stdout = Object.assign(new EventEmitter(), { destroy() { o.ends.push('stdout ' + pid); } });
    one.stdin = Object.assign(new EventEmitter(), { sent: [], write(packet, done) { one.stdin.sent.push(Buffer.from(packet)); if (done) done(null); return true; }, destroy() { o.ends.push('stdin ' + pid); } });
    one.kill = sig => { o.ends.push('kill ' + pid); if (o.throwing) throw new Error('ESRCH'); o.kills.push(sig); o.order.push('kill ' + pid); };
    one.reap = () => { o.order.push('gone ' + pid); one.emit('close', null, 'SIGKILL'); };
    one.answer = (body = '{"v":1,"clues":["bridge"]}\n') => one.stdout.emit('data', frameOf(one.stdin.sent.at(-1).subarray(4, 20), body));
    o.order.push('start ' + pid);
    o.children.push(one);
    return one;
  };
  return o;
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const drawn = () => ({ pixels: Buffer.alloc(3), jpeg: Buffer.alloc(120, 7) });

test('a worker is sent SIGKILL before its pipes are closed, which are closed even if the signal fails, and one that would exit cleanly at the end of its input dies of the signal', async t => {
  const m = manual(), vlm = createVlm({ id: VERSION, intact: () => true, start: m.start, still: async () => drawn() });
  for (const throwing of [false, true]) {
    m.throwing = throwing;
    const press = vlm.look({ frame: FRAME });
    await flush();
    m.children.at(-1).answer();
    assert.deepEqual(await press, ['bridge']);
    const pid = m.children.at(-1).pid, closing = vlm.close();
    assert.deepEqual(m.ends.splice(0), ['kill ' + pid, 'stdin ' + pid, 'stdout ' + pid], throwing ? 'the pipes even so' : 'the signal first');
    assert.equal(await code(vlm.look({ frame: FRAME })), 'busy', 'still busy until it is gone');
    m.children.at(-1).reap();
    await closing;
  }

  // A real worker on real pipes that exits with 0 as soon as its input ends,
  // as the runner does: killed when idle, at shutdown, or after a failed answer.
  const probe = child.spawnSync('python3', ['-c', 'import sys'], { timeout: 3000 });
  if (probe.error?.code === 'ENOENT') { t.skip('needs Python 3'); return; }
  const script = String.raw`
import os, struct
def read(size):
    out = b""
    while len(out) < size:
        part = os.read(0, size - len(out))
        if not part:
            os._exit(0)
        out += part
    return out
while True:
    head = read(24)
    read(struct.unpack(">I", head[20:24])[0])
    body = b'{"v":1,"clues":["bridge"]}\n' if os.environ.get("ANSWER") else b"nonsense"
    os.write(1, head[:20] + struct.pack(">I", len(body)) + body)
`;
  for (const way of ['close', 'idle', 'failed', 'close', 'idle', 'failed', 'close', 'idle']) {
    const runs = [], vlm = createVlm({ id: VERSION, intact: () => true, idle: 40, still: async () => drawn(),
      start: () => { const one = plainSpawn('python3', ['-c', script], { stdio: ['pipe', 'pipe', 'ignore'], env: way === 'failed' ? {} : { ANSWER: '1' } }); runs.push(one); return one; } });
    const ended = () => new Promise(resolve => { if (runs[0].exitCode !== null || runs[0].signalCode !== null) resolve(); else runs[0].once('exit', () => resolve()); });
    assert.equal(await code(vlm.look({ frame: FRAME })), way === 'failed' ? 'failed' : 'ok');
    if (way === 'close') await vlm.close();
    await ended();
    assert.deepEqual([runs[0].exitCode, runs[0].signalCode], [null, 'SIGKILL'], way);
  }
});

test('a file or permission that changes while a killed worker is not gone yet starts nothing, and the picture is wiped', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let at = 0, ok = true, asked = 0, denied = false;
  const made = [], m = manual();
  const vlm = createVlm({ id: VERSION, now: () => at, intact: () => { asked++; return ok; }, start: m.start, still: async () => { const one = drawn(); made.push(one); return one; } });
  const check = () => { if (denied) throw Object.assign(new Error('revoked'), { code: 'revoked' }); };
  const idle = async () => {
    const warm = vlm.look({ frame: FRAME });
    await flush();
    m.children.at(-1).answer();
    assert.deepEqual(await warm, ['bridge']);
    at += IDLE;
  };
  await idle();
  assert.equal(asked, 2, 'twice when nothing has to be waited for');

  for (const [change, expected] of [[() => { ok = false; }, 'failed'], [() => { denied = true; }, 'revoked']]) {
    const before = asked, children = m.children.length, press = code(vlm.look({ frame: FRAME, check }));
    await flush();
    assert.deepEqual([m.kills.length, m.children.length, asked - before], [children, children, 2], 'killed at once, nothing new, both checks passed');
    change();
    m.children.at(-1).reap();
    await flush();
    assert.equal(m.children.length, children, 'nothing started after the wait');
    assert.equal(await press, expected);
    assert.equal(asked - before, expected === 'failed' ? 3 : 2, 'the files are asked once more after the wait');
    assert.ok([made.at(-1).jpeg, made.at(-1).pixels].every(bytes => bytes.every(byte => byte === 0)), 'the picture is wiped');
    ok = true;
    denied = false;
    await idle();
  }

  // Unchanged, the wait is followed by a new worker.
  const before = asked, press = vlm.look({ frame: FRAME, check });
  await flush();
  m.children.at(-1).reap();
  await flush();
  assert.equal(asked - before, 3);
  m.children.at(-1).answer();
  assert.deepEqual(await press, ['bridge']);
  const closing = vlm.close();
  m.children.at(-1).reap();
  await closing;
  assert.equal(m.children.length, 4);
});

test('what a redraw gives is wiped unless it is a picture, all of it when reading it fails, and what is read stays the caller\'s', async () => {
  const { once, readStill } = require(root + 'vision.js');
  const still = (width = 2, height = 2) => { const head = Buffer.alloc(4); head.writeUInt16BE(width, 0); head.writeUInt16BE(height, 2); return Buffer.concat([head, Buffer.alloc(width * height * 3, 5), Buffer.from([0xff, 0xd8]), Buffer.alloc(120, 6)]); };
  const run = (parts, read, { status = 0, limit = 1 << 20 } = {}) => {
    const one = new EventEmitter(), sent = parts.map(part => Buffer.from(part)), seen = [];
    one.stdout = new EventEmitter();
    one.stdin = Object.assign(new EventEmitter(), { end() { setImmediate(() => { for (const part of sent) one.stdout.emit('data', part); one.emit('close', status); }); } });
    one.kill = () => {};
    const result = once({ start: () => one, bytes: Buffer.alloc(1), limit, timeout: 1000, gone: () => {}, read: all => { seen.push(all); return read(all); } });
    return { result, sent, seen };
  };
  const zero = bytes => bytes.every(byte => byte === 0);
  for (const [parts, read] of [[[Buffer.alloc(200, 9)], readStill], [[still().subarray(0, 50), still().subarray(50)], () => null], [[still()], () => { throw new Error('bad'); }]]) {
    const one = run(parts, read);
    assert.equal(await code(one.result), 'failed');
    assert.equal(one.seen.length, 1);
    assert.ok(zero(one.seen[0]) && one.seen[0].length > 0 && one.sent.every(zero), 'the copy that was read and what came out are wiped');
  }
  const good = run([still().subarray(0, 7), still().subarray(7)], readStill), value = await good.result;
  assert.deepEqual([value.width, value.height, value.pixels.equals(Buffer.alloc(12, 5)), value.jpeg.equals(still().subarray(16))], [2, 2, true, true], 'the answer is left as it is');
  assert.ok(good.sent.every(zero), 'only what came out is wiped');
  const late = run([still()], readStill, { limit: 10 });
  assert.equal(await code(late.result), 'failed');
  assert.deepEqual([late.seen.length, late.sent.every(zero)], [0, true], 'nothing is put together once it failed');
  const ended = run([still()], readStill, { status: 1 });
  assert.equal(await code(ended.result), 'failed');
  assert.deepEqual([ended.seen.length, ended.sent.every(zero)], [0, true]);
});

test('a redraw whose request ends or whose time is up while it is started, given the picture or its timers are made is killed at once, leaves no timer, wipes what came out and is gone only when it is', async t => {
  const { once, readStill } = require(root + 'vision.js');
  const timers = timing(t), zero = bytes => bytes.every(byte => byte === 0);
  // A program that never ends by itself: what it gives is held until it is
  // gone. With a timeout only, and no permission to check, or with both.
  const run = (when, change, throwing = false) => {
    const o = { at: 0, kills: [], gone: 0, sent: [], out: Buffer.alloc(50, 9), leave: new AbortController(), result: 'pending' };
    const one = new EventEmitter();
    one.pid = 7;
    one.stdout = new EventEmitter();
    one.stdin = Object.assign(new EventEmitter(), { end(bytes) { o.sent.push(Buffer.from(bytes)); one.stdout.emit('data', o.out); if (when === 'end') change(o); } });
    one.kill = signal => { o.kills.push(signal); if (throwing) throw new Error('ESRCH'); };
    o.child = one;
    timers.tracking = true;
    if (when === 'timeout' || when === 'poll') timers.during = { skip: when === 'timeout' ? 0 : 1, run: () => change(o) };
    once({ start: () => { if (when === 'start') change(o); return one; }, bytes: Buffer.alloc(8, 3), limit: 1 << 20, read: readStill, timeout: 1000,
      remaining: () => 30000 - o.at, signal: o.leave.signal, check: when === 'timeout' ? undefined : () => {}, gone: () => { o.gone++; } }).then(() => 'ok', error => error.code).then(value => { o.result = value; });
    timers.tracking = false;
    return o;
  };
  const cases = [];
  for (const when of ['start', 'end', 'timeout', 'poll']) for (const [change, expected] of [[o => o.leave.abort(), 'canceled'], [o => { o.at += 30000; }, 'late']]) cases.push([when, change, expected, false]);
  for (const when of ['start', 'timeout']) cases.push([when, o => o.leave.abort(), 'canceled', true]);
  for (const [when, change, expected, throwing] of cases) {
    const name = `${expected} during ${when}${throwing ? ', and the signal fails' : ''}`, o = run(when, change, throwing);
    await flush();
    assert.deepEqual([timers.during, o.result, o.kills, timers.live.size, o.gone], [null, expected, ['SIGKILL'], 0, 0], name + ': at once, killed, no timer left, and not gone yet');
    assert.deepEqual([o.sent.length, when === 'start' || zero(o.out)], [when === 'start' ? 0 : 1, true], name + ': the picture only if it was not over yet, and what came out is wiped');
    o.child.emit('close', null);
    await flush();
    assert.deepEqual([o.gone, o.result], [1, expected], name + ': gone once it is');
  }
});

test('a worker idle for five minutes is never used again, even if its timer is late or runs out during the redraw, and the next starts only once it is gone', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let at = 0, redraw = 0;
  const m = manual(), vlm = createVlm({ id: VERSION, now: () => at, intact: () => true, start: m.start,
    still: async () => { if (redraw) { at += redraw; t.mock.timers.tick(redraw); } return drawn(); } });
  const first = vlm.look({ frame: FRAME });
  await flush();
  m.children[0].answer();
  assert.deepEqual(await first, ['bridge']);

  // Five minutes on the clock, and the timer has not fired yet.
  at += IDLE;
  const second = vlm.look({ frame: FRAME });
  assert.deepEqual(m.kills, ['SIGKILL'], 'killed at once instead of being used');
  await flush();
  assert.equal(m.children.length, 1, 'nothing new while the old one is not gone');
  assert.equal(await code(vlm.look({ frame: FRAME })), 'busy');
  m.children[0].reap();
  await flush();
  m.children[1].answer();
  assert.deepEqual(await second, ['bridge']);

  // Its time runs out while the picture of a press is drawn anew.
  at += IDLE - 1000;
  t.mock.timers.tick(IDLE - 1000);
  assert.equal(m.kills.length, 1, 'still warm a second before');
  redraw = 2000;
  const third = vlm.look({ frame: FRAME });
  await flush();
  redraw = 0;
  assert.deepEqual([m.kills.length, m.children.length], [2, 2], 'killed during the redraw, and nothing new yet');
  m.children[1].reap();
  await flush();
  m.children[2].answer();
  assert.deepEqual(await third, ['bridge']);

  // One that is never gone: the press is late, and still nothing new starts.
  at += IDLE;
  const fourth = code(vlm.look({ frame: FRAME }));
  await flush();
  at += 30000;
  t.mock.timers.tick(30000);
  assert.equal(await fourth, 'late');
  assert.deepEqual([m.children.length, await code(vlm.look({ frame: FRAME }))], [3, 'busy']);
  m.children[2].reap();
  const fifth = vlm.look({ frame: FRAME });
  await flush();
  m.children[3].answer();
  assert.deepEqual(await fifth, ['bridge']);
  const closing = vlm.close();
  m.children[3].reap();
  await closing;
  assert.deepEqual(m.order, ['start 1000', 'kill 1000', 'gone 1000', 'start 1001', 'kill 1001', 'gone 1001', 'start 1002', 'kill 1002', 'gone 1002', 'start 1003', 'kill 1003', 'gone 1003']);
});

test('a worker whose five minutes run out while a press is allowed is never used: it is killed, and once it is gone the files are checked again and a new one gets the picture', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  // The clock passes the five minutes during the first check of the
  // permission in a press, the second, and so on.
  const outcomes = [];
  for (let crossing = 1; crossing <= 6; crossing++) {
    let at = 0, calls = 0, asked = 0;
    const m = manual(), vlm = createVlm({ id: VERSION, now: () => at, intact: () => { asked++; return true; }, start: m.start, still: async () => drawn() });
    const first = vlm.look({ frame: FRAME });
    await flush();
    m.children[0].answer();
    assert.deepEqual(await first, ['bridge']);
    at = IDLE - 1;
    const warm = m.children[0], write = warm.stdin.write, sentAt = [];
    warm.stdin.write = (packet, done) => { sentAt.push(at); return write(packet, done); };
    const before = asked, press = vlm.look({ frame: FRAME, check: () => { if (++calls === crossing) at = IDLE; } });
    await flush();
    if (sentAt.length) {
      assert.deepEqual([sentAt, m.kills], [[IDLE - 1], []], crossing + ': only ever taken while it is warm');
      warm.answer();
      outcomes.push('warm');
    } else {
      assert.deepEqual([m.kills, m.children.length], [['SIGKILL'], 1], crossing + ': killed at once instead, and nothing new while it is not gone');
      warm.reap();
      await flush();
      assert.equal(asked - before, 3, crossing + ': the files once more after the wait');
      assert.deepEqual([m.order, m.children[1].stdin.sent.length], [['start 1000', 'kill 1000', 'gone 1000', 'start 1001'], 1], crossing + ': a new one gets the picture');
      m.children[1].answer();
      outcomes.push('cold');
    }
    assert.deepEqual(await press, ['bridge']);
    const closing = vlm.close();
    m.children.at(-1).reap();
    await closing;
  }
  const last = outcomes.lastIndexOf('cold') + 1;
  assert.ok(last > 0 && outcomes.slice(0, last).every(one => one === 'cold') && outcomes.slice(last).every(one => one === 'warm'), outcomes.join());

  // Real workers, with the clock passing at the last check before one is chosen.
  let at = 0, calls = 0, asked = 0, crossing = Infinity;
  const runs = [], alive = [];
  const vlm = createVlm({ id: VERSION, now: () => at, intact: () => { asked++; return true; }, still: async () => drawn(),
    start: () => { alive.push(runs.filter(one => one.exitCode === null && one.signalCode === null).length); const one = runner(says(['bridge'])); runs.push(one); return one; } });
  assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge']);
  at = IDLE - 1;
  const sent = [], write = runs[0].stdin.write.bind(runs[0].stdin);
  runs[0].stdin.write = (...args) => { sent.push(at); return write(...args); };
  const before = asked, closed = new Promise(resolve => runs[0].once('close', resolve));
  crossing = last;
  assert.deepEqual(await vlm.look({ frame: FRAME, check: () => { if (++calls === crossing) at = IDLE; } }), ['bridge']);
  await closed;
  assert.deepEqual([sent, runs[0].signalCode, runs.length, alive, asked - before], [[], 'SIGKILL', 2, [0, 0], 3], 'never sent the picture, killed, gone before the next starts, files asked again');
  await vlm.close();
  assert.equal(runs[1].signalCode, 'SIGKILL');
});

test('a press that runs out of time, is revoked or ends during its last checks starts no worker, also after the wait for a killed one, and its picture is wiped', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const setup = () => {
    const o = { at: 0, made: [], starts: [], m: manual(), intact: () => true };
    o.vlm = createVlm({ id: VERSION, now: () => o.at, intact: () => o.intact(), start: () => { o.starts.push(o.at); return o.m.start(); },
      still: async () => { const one = { pixels: Buffer.alloc(3, 5), jpeg: Buffer.alloc(120, 7) }; o.made.push(one); return one; } });
    o.wiped = () => o.made.every(one => [one.jpeg, one.pixels].every(bytes => bytes.every(byte => byte === 0)));
    return o;
  };
  // No worker yet, and the 30 s run out during the first check of the
  // permission in a press, the second, and so on.
  const outcomes = [];
  for (let crossing = 1; crossing <= 4; crossing++) {
    const o = setup();
    let calls = 0;
    const press = code(o.vlm.look({ frame: FRAME, check: () => { if (++calls === crossing) o.at += 30000; } }));
    await flush();
    assert.equal(await press, 'late', crossing);
    assert.ok(o.starts.every(at => at < 30000) && o.wiped(), crossing + ': started only in time, and the picture is wiped');
    assert.deepEqual(o.m.kills.length, o.m.children.length, crossing + ': and killed then');
    outcomes.push(o.m.children.length ? 'killed' : 'none');
    if (o.m.children.length) o.m.children[0].reap();
  }
  // The check after a start that took the time is still made.
  assert.deepEqual(outcomes.slice(-1), ['killed']);
  assert.ok(outcomes.slice(0, -1).every(one => one === 'none'), outcomes.join());

  // The files are checked again after the wait for a worker past its five
  // minutes, and meanwhile the time runs out, the permission is revoked, or the
  // request ends. Nothing new starts, and the next press gets a new one.
  for (const [change, expected] of [[o => { o.at += 30000; }, 'late'], [o => { o.denied = true; }, 'revoked'], [o => o.leave.abort(), 'canceled']]) {
    const o = setup();
    const first = o.vlm.look({ frame: FRAME });
    await flush();
    o.m.children[0].answer();
    assert.deepEqual(await first, ['bridge']);
    o.at += IDLE;
    let asked = 0;
    o.intact = () => { if (++asked === 3) change(o); return true; };
    o.leave = new AbortController();
    const check = () => { if (o.denied) throw Object.assign(new Error('revoked'), { code: 'revoked' }); };
    const press = code(o.vlm.look({ frame: FRAME, signal: o.leave.signal, check }));
    await flush();
    assert.deepEqual([o.m.kills, o.m.children.length, asked], [['SIGKILL'], 1, 2], expected + ': the old one killed at once');
    o.m.children[0].reap();
    assert.equal(await press, expected);
    assert.deepEqual([asked, o.m.order, o.starts.length], [3, ['start 1000', 'kill 1000', 'gone 1000'], 1], expected + ': nothing started after the files were checked again');
    assert.ok(o.wiped(), expected + ': the picture is wiped');
    const next = o.vlm.look({ frame: FRAME });
    await flush();
    o.m.children[1].answer();
    assert.deepEqual(await next, ['bridge']);
    const closing = o.vlm.close();
    o.m.children[1].reap();
    await closing;
  }
});

test('a deadline that passes or a request that ends while the packet is made sends nothing, kills the worker and wipes the picture, and the worker gets only the time left', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  // What happens while the packet is made, from its random tag on.
  const random = crypto.randomBytes;
  let during = null;
  t.mock.method(crypto, 'randomBytes', (...args) => { const one = during; during = null; if (one) one(); return random(...args); });
  const setup = async warm => {
    const o = { at: 0, made: [], m: manual(), leave: new AbortController() };
    o.vlm = createVlm({ id: VERSION, now: () => o.at, intact: () => true, start: o.m.start,
      still: async () => { const one = { pixels: Buffer.alloc(3, 5), jpeg: Buffer.alloc(120, 7) }; o.made.push(one); return one; } });
    if (warm) {
      const first = o.vlm.look({ frame: FRAME });
      await flush();
      o.m.children[0].answer();
      assert.deepEqual(await first, ['bridge']);
    }
    // packet: what the packet was made in.
    o.press = change => {
      const packets = t.mock.method(Buffer, 'allocUnsafe');
      during = () => change(o);
      return code(o.vlm.look({ frame: FRAME, signal: o.leave.signal })).finally(() => {
        packets.mock.restore();
        o.packet = packets.mock.calls.map(call => call.result).find(one => one.length === 24 + 120);
      });
    };
    return o;
  };
  const zero = bytes => bytes.every(byte => byte === 0);
  for (const warm of [true, false]) {
    for (const [change, expected] of [[o => { o.at += 30000; }, 'late'], [o => o.leave.abort(), 'canceled']]) {
      const o = await setup(warm), name = (warm ? 'warm ' : 'cold ') + expected, press = o.press(change);
      await flush();
      assert.deepEqual([o.m.children.length, o.m.children[0].stdin.sent.length, o.m.kills], [1, warm ? 1 : 0, ['SIGKILL']], name + ': nothing sent, and killed');
      assert.equal(await press, expected, name);
      assert.ok(o.packet && zero(o.packet) && zero(o.made.at(-1).jpeg), name + ': the packet and the picture are wiped');
      o.m.children[0].reap();
      const next = o.vlm.look({ frame: FRAME });
      await flush();
      o.m.children[1].answer();
      assert.deepEqual(await next, ['bridge'], name + ': the next press gets a new one');
    }
    // Making the packet took 10 of the 30 s: the worker has 20 s for its answer.
    const o = await setup(warm), name = warm ? 'warm' : 'cold', press = o.press(o => { o.at += 10000; });
    await flush();
    assert.equal(o.m.children[0].stdin.sent.length, warm ? 2 : 1, name + ': sent in time');
    t.mock.timers.tick(19999);
    assert.deepEqual(o.m.kills, [], name + ': still waiting');
    o.at += 19999;
    t.mock.timers.tick(1);
    assert.deepEqual(o.m.kills, ['SIGKILL'], name + ': killed when the 30 s are up');
    assert.equal(await press, 'late');
  }
});

// Code that runs while a timer is made, from a real async_hooks init as other
// code can have one: during = {skip, run} runs it for the timer after skip
// others. live: the timers made while tracking that are not cleared.
function timing(t) {
  const o = { live: new Set(), tracking: false, during: null }, real = { setTimeout, setInterval, clearTimeout, clearInterval };
  for (const make of ['setTimeout', 'setInterval']) t.mock.method(globalThis, make, (...args) => { const one = real[make](...args); if (o.tracking) o.live.add(one); return one; });
  for (const clear of ['clearTimeout', 'clearInterval']) t.mock.method(globalThis, clear, one => { o.live.delete(one); return real[clear](one); });
  const hook = require('node:async_hooks').createHook({ init(id, type) {
    if (type === 'Timeout' && o.during && o.during.skip-- === 0) { const one = o.during.run; o.during = null; one(); }
  } }).enable();
  t.after(() => { hook.disable(); for (const one of o.live) real.clearInterval(one); });
  return o;
}

test('code that runs while a timer of the job is made, as async_hooks can, and ends the request or takes its time sends nothing, leaves no timer and wipes the picture', async t => {
  const timers = timing(t), zero = bytes => bytes.every(byte => byte === 0);
  for (const warm of [true, false]) {
    for (const [made, skip] of [['poll', 0], ['timer', 1]]) {
      for (const [change, expected] of [[o => { o.at += 30000; }, 'late'], [o => o.leave.abort(), 'canceled']]) {
        const o = { at: 0, made: [], m: manual(), leave: new AbortController() }, name = `${warm ? 'warm' : 'cold'} ${made} ${expected}`;
        const vlm = createVlm({ id: VERSION, now: () => o.at, intact: () => true, start: o.m.start,
          still: async () => { const one = { pixels: Buffer.alloc(3, 5), jpeg: Buffer.alloc(120, 7) }; o.made.push(one); return one; } });
        if (warm) {
          const first = vlm.look({ frame: FRAME });
          await flush();
          o.m.children[0].answer();
          assert.deepEqual(await first, ['bridge']);
        }
        const packets = t.mock.method(Buffer, 'allocUnsafe');
        timers.tracking = true;
        timers.during = { skip, run: () => change(o) };
        const press = code(vlm.look({ frame: FRAME, signal: o.leave.signal }));
        await flush();
        assert.deepEqual([timers.during, o.m.children[0].stdin.sent.length, o.m.kills], [null, warm ? 1 : 0, ['SIGKILL']], name + ': nothing sent, and killed');
        assert.equal(await press, expected, name);
        timers.tracking = false;
        packets.mock.restore();
        const packet = packets.mock.calls.map(call => call.result).find(one => one.length === 24 + 120);
        assert.equal(timers.live.size, 0, name + ': no timer left');
        assert.ok(packet && zero(packet) && zero(o.made.at(-1).jpeg), name + ': the packet and the picture are wiped');
        o.m.children[0].reap();
      }
    }
  }
});

test('code that runs while the timer of the wait for a killed worker, or of an idle one, is made leaves no timer, ends the press at once, starts and sends nothing, and it stays busy until the worker is gone', async t => {
  const timers = timing(t), zero = bytes => bytes.every(byte => byte === 0);
  const setup = async (warm, idle = IDLE) => {
    const o = { at: 0, redraw: 0, idle, made: [], m: manual(), leave: new AbortController() };
    o.vlm = createVlm({ id: VERSION, now: () => o.at, idle, intact: () => true, start: o.m.start,
      still: async () => { o.at += o.redraw; const one = { pixels: Buffer.alloc(3, 5), jpeg: Buffer.alloc(120, 7) }; o.made.push(one); return one; } });
    // result: what the press ended with, as soon as it has, never waited for.
    o.press = () => { const one = { result: 'pending' }; one.done = code(o.vlm.look({ frame: FRAME, signal: o.leave.signal })).then(value => { one.result = value; }); return one; };
    if (warm) {
      const first = o.press();
      await flush();
      o.m.children[0].answer();
      await first.done;
      assert.equal(first.result, 'ok');
    }
    return o;
  };
  // Busy until the old worker is gone, if it was killed, and then a new one.
  const after = async (o, name, killed = true) => {
    if (killed) {
      assert.equal(await code(o.vlm.look({ frame: FRAME })), 'busy', name + ': busy until it is gone');
      o.m.children[0].reap();
    }
    const next = o.vlm.look({ frame: FRAME });
    await flush();
    o.m.children[1].answer();
    assert.deepEqual(await next, ['bridge'], name);
    assert.deepEqual(o.m.order, ['start 1000', ...(killed ? ['kill 1000'] : []), 'gone 1000', 'start 1001'], name + ': one at a time');
  };

  // The wait for a worker killed after five minutes: the request ends, the
  // time runs out, or the worker is gone, while its timer is made.
  for (const [name, change, expected] of [['abort', o => o.leave.abort(), 'canceled'], ['deadline', o => { o.at += 30000; }, 'late'], ['gone', o => o.m.children[0].reap(), 'ok']]) {
    const o = await setup(true);
    o.at += IDLE;
    timers.tracking = true;
    timers.during = { skip: 0, run: () => change(o) };
    const press = o.press();
    await flush();
    assert.equal(timers.during, null, name + ': the code ran');
    if (name === 'gone') {
      assert.deepEqual([o.m.order, o.m.children[1].stdin.sent.length], [['start 1000', 'kill 1000', 'gone 1000', 'start 1001'], 1], name + ': the wait is over, and a new one gets the picture');
      timers.tracking = false;
      o.m.children[1].answer();
      await press.done;
      assert.deepEqual([press.result, timers.live.size], ['ok', 0], name + ': no timer left');
      continue;
    }
    assert.deepEqual([press.result, o.m.kills, o.m.children.length, o.m.children[0].stdin.sent.length], [expected, ['SIGKILL'], 1, 1], name + ': at once, without waiting for the worker, and nothing started or sent');
    timers.tracking = false;
    assert.ok(timers.live.size === 0 && zero(o.made.at(-1).jpeg), name + ': no timer left, and the picture is wiped');
    await after(o, name);
  }
  {
    // Or the request ended already: its five minutes run out during the
    // redraw, and when it is killed before the wait, the request ends.
    const o = await setup(true), kill = o.m.children[0].kill;
    o.at += IDLE - 1;
    o.redraw = 1;
    o.m.children[0].kill = sig => { kill(sig); o.leave.abort(); };
    timers.tracking = true;
    const press = o.press();
    await flush();
    o.redraw = 0;
    assert.deepEqual([press.result, o.m.kills, o.m.children.length, o.m.children[0].stdin.sent.length], ['canceled', ['SIGKILL'], 1, 1], 'ended before: at once');
    timers.tracking = false;
    assert.ok(timers.live.size === 0 && zero(o.made.at(-1).jpeg), 'ended before: no timer left, and the picture is wiped');
    await after(o, 'ended before');
  }

  // The idle timer of a worker that has just answered: the request ends, the
  // worker is gone, or its idle time, here a second, passes while it is made.
  for (const [name, change, expected] of [['abort', o => o.leave.abort(), 'canceled'], ['gone', o => o.m.children[0].reap(), 'ok'], ['expiry', o => { o.at += o.idle; }, 'ok']]) {
    const o = await setup(false, 1000);
    timers.tracking = true;
    timers.during = { skip: 2, run: () => change(o) };
    const press = o.press();
    await flush();
    o.m.children[0].answer();
    await flush();
    timers.tracking = false;
    assert.deepEqual([timers.during, press.result], [null, expected], name + ': the code ran, and no answer if the request ended');
    if (name === 'expiry') {
      const next = o.press();
      await flush();
      assert.deepEqual([o.m.kills, timers.live.size, o.m.children.length], [['SIGKILL'], 0, 1], name + ': not used again');
      o.m.children[0].reap();
      await flush();
      o.m.children[1].answer();
      await next.done;
      assert.equal(next.result, 'ok');
      continue;
    }
    assert.deepEqual([o.m.kills, timers.live.size], [name === 'abort' ? ['SIGKILL'] : [], 0], name + ': no timer left');
    await after(o, name, name === 'abort');
  }
});

test('leaving during the redraw kills the warm worker at once, an earlier request that leaves late ends nothing of a later one, and close() ends all', async () => {
  const m = manual();
  let gate = null;
  const vlm = createVlm({ id: VERSION, intact: () => true, start: m.start, still: async () => { if (gate) await gate.promise; return drawn(); } });
  const X = Symbol('x'), Y = Symbol('y'), Z = Symbol('z');
  const first = vlm.look({ frame: FRAME, owner: X });
  await flush();
  m.children[0].answer();
  await first;

  gate = deferred();
  const left = new AbortController(), second = code(vlm.look({ frame: FRAME, owner: Y, signal: left.signal }));
  await flush();
  await vlm.invalidateIfOwned(X);
  await vlm.invalidateIfOwned('y');
  assert.deepEqual(m.kills, [], 'X left late, or no mark at all: the redraw of Y goes on');
  left.abort();
  assert.deepEqual(m.kills, ['SIGKILL'], 'Y leaves while its picture is drawn anew: killed in the same tick');
  gate.resolve();
  gate = null;
  assert.equal(await second, 'canceled');
  m.children[0].reap();

  const third = vlm.look({ frame: FRAME, owner: Z });
  await flush();
  await vlm.invalidateIfOwned(Y);
  await vlm.invalidateIfOwned(X);
  assert.deepEqual([m.kills.length, m.children.length], [1, 2], 'nor during the job of Z');
  m.children[1].answer();
  assert.deepEqual(await third, ['bridge']);
  const leaving = vlm.invalidateIfOwned(Z);
  assert.equal(m.kills.length, 2, 'Z leaves after its answer, while its title may still be asked for');
  m.children[1].reap();
  await leaving;

  // Revoked, other settings or shutdown: for whoever it was.
  const warm = vlm.look({ frame: FRAME });
  await flush();
  m.children[2].answer();
  await warm;
  gate = deferred();
  const last = code(vlm.look({ frame: FRAME, owner: Symbol('w') }));
  await flush();
  const closing = vlm.close();
  assert.equal(m.kills.length, 3);
  gate.resolve();
  assert.equal(await last, 'canceled');
  m.children[2].reap();
  await closing;
  assert.equal(m.children.length, 3);
});

test('cold vs warm latency, real idle SIGKILL and recovery, busy until reaped, crash/stream recovery, and chunked/unsolicited protocol', async () => {
  // 1. Cold startup delay vs warm reuse latency, plus both intact checks on every warm call.
  let intactCalls = 0;
  const coldWarm = analyzer(says(['bridge']), {
    intact: () => { intactCalls++; return true; },
    idle: 180,
    start: () => {
      const one = plainSpawn(process.execPath, ['-e', `
        setTimeout(() => {
          const fs = require('fs');
          const MAGIC = Buffer.from('VLM1', 'ascii');
          let buf = Buffer.alloc(0);
          process.stdin.on('data', chunk => {
            buf = Buffer.concat([buf, chunk]);
            while (buf.length >= 24) {
              const len = buf.readUInt32BE(20);
              if (buf.length < 24 + len) return;
              const tag = Buffer.from(buf.subarray(4, 20));
              buf = buf.subarray(24 + len);
              const body = Buffer.from('{"v":1,"clues":["bridge"]}\\n', 'latin1');
              const head = Buffer.alloc(24);
              MAGIC.copy(head, 0); tag.copy(head, 4); head.writeUInt32BE(body.length, 20);
              // Write 1 byte at a time to exercise partial reads in Node.
              const full = Buffer.concat([head, body]);
              for (let i = 0; i < full.length; i++) fs.writeSync(1, full.subarray(i, i + 1));
            }
          });
          process.stdin.resume();
        }, 120);
      `], { stdio: ['pipe', 'pipe', 'ignore'], env: {} });
      coldWarm.runs.push(one);
      return one;
    }
  });
  const t0 = performance.now();
  assert.deepEqual(await coldWarm.look(), ['bridge']);
  const coldMs = performance.now() - t0;
  const t1 = performance.now();
  assert.deepEqual(await coldWarm.look(), ['bridge']);
  const warmMs = performance.now() - t1;
  assert.equal(coldWarm.runs.length, 1);
  assert.equal(intactCalls, 4, 'two intact checks per look even when warm');
  assert.ok(coldMs >= 100 && warmMs < coldMs, `expected warm (${warmMs.toFixed(1)} ms) faster than cold (${coldMs.toFixed(1)} ms)`);
  // Wait for 180 ms real idle expiry -> hard SIGKILL, then recover with fresh PID.
  await until(() => gone(coldWarm.runs[0].pid));
  assert.deepEqual(await coldWarm.look(), ['bridge']);
  assert.equal(coldWarm.runs.length, 2);
  assert.notEqual(coldWarm.runs[1].pid, coldWarm.runs[0].pid);
  await coldWarm.vlm.close();

  // 2. Keep busy until killed child is actually reaped.
  let mockChild = null, kills = 0, tagSeen = null;
  const reapVlm = createVlm({
    id: VERSION, intact: () => true,
    still: async () => ({ pixels: Buffer.alloc(3), jpeg: Buffer.alloc(120, 7) }),
    start: () => {
      const c = new EventEmitter();
      c.stdout = new EventEmitter();
      c.stdin = Object.assign(new EventEmitter(), {
        write(buf, cb) { tagSeen = Buffer.from(buf.subarray(4, 20)); if (cb) cb(null); return true; }
      });
      c.kill = sig => { assert.equal(sig, 'SIGKILL'); kills++; }; // intentionally does NOT emit 'close' yet
      mockChild = c;
      return c;
    }
  });
  const ac = new AbortController();
  const pending = code(reapVlm.look({ frame: FRAME, signal: ac.signal }));
  await wait(5);
  ac.abort();
  assert.equal(await pending, 'canceled');
  assert.equal(kills, 1);
  assert.equal(await code(reapVlm.look({ frame: FRAME })), 'busy', 'stays busy until killed child is reaped');
  mockChild.emit('close', null);
  const next = reapVlm.look({ frame: FRAME });
  await wait(5);
  mockChild.stdout.emit('data', frameOf(tagSeen, '{"v":1,"clues":["bridge"]}\n'));
  assert.deepEqual(await next, ['bridge']);

  // 3. Unsolicited byte while idle kills worker immediately and stays busy until reaped.
  mockChild.stdout.emit('data', Buffer.from('X'));
  assert.equal(kills, 2);
  assert.equal(await code(reapVlm.look({ frame: FRAME })), 'busy');
  mockChild.emit('close', null);

  // 4. Stdin/stdout stream error fails fast and recovers on next call.
  const errJob = code(reapVlm.look({ frame: FRAME }));
  await wait(5);
  mockChild.stdin.emit('error', new Error('EPIPE'));
  assert.equal(await errJob, 'failed');
  assert.equal(kills, 3);
  mockChild.emit('close', null);

  // 5. Crash while idle recovers cleanly on next call.
  const okJob = reapVlm.look({ frame: FRAME });
  await wait(5);
  mockChild.stdout.emit('data', frameOf(tagSeen, '{"v":1,"clues":[]}\n'));
  assert.deepEqual(await okJob, []);
  mockChild.emit('close', 1); // crashed while idle
  const recovered = reapVlm.look({ frame: FRAME });
  await wait(5);
  mockChild.stdout.emit('data', frameOf(tagSeen, '{"v":1,"clues":["tower"]}\n'));
  assert.deepEqual(await recovered, ['tower']);
  mockChild.emit('close', 0);
});

test('an idle warm worker does not hold the Node process open and is SIGKILLed on exit', async () => {
  const script = `
    const child = require('node:child_process');
    const { createVlm } = require(${JSON.stringify(path.join(folderOf, 'vlm.js'))});
    const workerCode = \`
      const fs = require('fs'), MAGIC = Buffer.from('VLM1', 'ascii');
      let buf = Buffer.alloc(0);
      process.stdin.on('data', chunk => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 24) {
          const len = buf.readUInt32BE(20);
          if (buf.length < 24 + len) return;
          const tag = Buffer.from(buf.subarray(4, 20));
          buf = buf.subarray(24 + len);
          const body = Buffer.from('{"v":1,"clues":["bridge"]}\\\\n');
          const head = Buffer.alloc(24);
          MAGIC.copy(head, 0); tag.copy(head, 4); head.writeUInt32BE(body.length, 20);
          fs.writeSync(1, Buffer.concat([head, body]));
        }
      });
      process.stdin.resume();
    \`;
    let pid = 0;
    const vlm = createVlm({
      id: 'qwen3vl-2b-4bit.0123456789ab',
      intact: () => true,
      still: async () => ({ pixels: Buffer.alloc(12), jpeg: Buffer.alloc(200, 7) }),
      start: () => { const c = child.spawn(process.execPath, ['-e', workerCode], { stdio: ['pipe', 'pipe', 'ignore'], env: {} }); pid = c.pid; return c; }
    });
    vlm.look({ frame: '' }).then(ids => { console.log(pid + ' ' + JSON.stringify(ids)); });
  `;
  const startedAt = performance.now();
  const res = child.spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 5000 });
  const elapsed = performance.now() - startedAt;
  assert.equal(res.status, 0, res.stderr || res.error?.message);
  assert.ok(elapsed < 3000, `process exited promptly (${Math.round(elapsed)} ms), not held open by 5-minute idle timer`);
  const match = /^(\d+) \["bridge"\]\n$/.exec(res.stdout);
  assert.ok(match, res.stdout);
  await until(() => gone(+match[1]));
});

test('a Qwen file check that exhausts the deadline never starts redraw', async () => {
  let at = 0, redraws = 0;
  const vlm = createVlm({ id: VERSION, now: () => at, intact: () => { at = 30000; return true; },
    still: async () => { redraws++; return { pixels: Buffer.alloc(3), jpeg: Buffer.alloc(9) }; } });
  assert.equal(await code(vlm.look({ frame: FRAME })), 'late');
  assert.equal(redraws, 0);
});

test('the shipped Python runner loads once, gives each job a fresh copy with new array objects over the loaded memory and nothing else shared that can change, wipes and releases it, syncs and clears MLX, and fails closed', async t => {
  const probe = child.spawnSync('python3', ['-c', 'import sys'], { timeout: 3000 });
  if (probe.error?.code === 'ENOENT') { t.skip('needs Python 3'); return; }

  const makeJpeg = fill => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(150, fill), Buffer.from([0xff, 0xd9])]);
  // Stands in for PIL, MLX and mlx_vlm, and records what the runner does with
  // them: what each job gets, what is shared, wiped and released, and when.
  const bootstrap = String.raw`
import collections, dataclasses, enum, fractions, io, json, os, runpy, signal, sys, threading, weakref
from types import MethodType, ModuleType, SimpleNamespace

MODE = os.environ.get("TEST_MODE", "")
log_file = sys.argv.pop(1)
runner = sys.argv.pop(1)
events, jobs, pil_events, bio_zeroed, raw_seen, idle_alarms, retained, job_refs = [], [], [], [], [], [], [], []
copies, views, loads, BASE = [0], [0], [0], {}
# What the vision tower of each job encoded, what each question got from it,
# each reshape that made a new array object, and each mx.eval().
towers, feats, reshapes, evals = [], [], [], [0]


# Like a dtype of nanobind that cannot be copied: the runner has to keep it.
class FakeDtype:
    def __init__(self, name):
        self.name = name

    def __deepcopy__(self, memo):
        raise TypeError("cannot copy a dtype")


FLOAT16 = FakeDtype("float16")


class Memory:
    def __init__(self, values):
        self.values = values


# Like an array of MLX: mx.reshape() of one to its own shape is a new object
# over the same memory, and an assignment into one gives that object new
# memory, never changing the old. The runner makes them by reshape alone.
class FakeArray:
    def __new__(cls, given, *rest):
        if MODE == "same" and isinstance(given, FakeArray):
            return given
        return object.__new__(cls)

    def __init__(self, given):
        if self is given:
            return
        if isinstance(given, FakeArray):
            views[0] += 1
            self.name, self.memory, self.dtype = given.name, given.memory, given.dtype
            self.shape = given.shape + ((1,) if MODE == "shape" else ())
        else:
            self.name, self.memory, self.dtype, self.shape = given, Memory((0, 0, 0, 0)), FLOAT16, (4,)

    def __getitem__(self, at):
        return self.memory.values[at]

    def __setitem__(self, at, value):
        values = list(self.memory.values)
        values[at] = value
        self.memory = Memory(tuple(values))

    def __deepcopy__(self, memo):
        copies[0] += 1
        return FakeArray(self.name)


# Like an MLX module: a dict that keeps arrays, modules, lists and dicts as items.
class Module(dict):
    def __getattr__(self, key):
        if key in self:
            return self[key]
        raise AttributeError(key)

    def __setattr__(self, key, value):
        if isinstance(value, (FakeArray, dict, list, tuple)):
            self[key] = value
        else:
            object.__setattr__(self, key, value)


class SelfCopy(Module):
    def __deepcopy__(self, memo):
        return self


# Like the vision tower of Qwen3-VL: a module with a weight that encodes a
# picture into features and DeepStack features, new ones on each call.
class Tower(Module):
    def __call__(self, pixels, grid):
        towers.append([self is BASE["model"]["vision_tower"], pixels.im[0]])
        return ("features", pixels.im[0], len(towers)), ["ds0", "ds1", "ds2"]


# A detokenizer, say, whose deep copy is itself, with what it keeps.
class Keeper:
    def __init__(self):
        self.history = []

    def __deepcopy__(self, memo):
        return self


class Slotted:
    __slots__ = ("weight", "__weakref__")

    def __init__(self, weight):
        self.weight = weight


# Anything in a slot under a private name, which Python stores as _Vault__inner.
class Vault:
    __slots__ = ("__inner", "__weakref__")

    def __init__(self, inner):
        self.__inner = inner

    def inner(self):
        return self.__inner


class Holder:
    def __init__(self, weight):
        self.weight = weight

    def method(self):
        return self.weight


class Resample(enum.Enum):
    BICUBIC = 3


# Members that hold what can change: a list as the value, or as an attribute.
class Listed(enum.Enum):
    ENTRY = []


class Extra(enum.Enum):
    ONE = 1


Extra.ONE.cache = {}


# Members with a slot, under a private name and from the enum they derive
# from, and members that are lists themselves, with a value that is not.
class Noted(enum.Enum):
    __slots__ = ("__notes",)


class Note(Noted):
    ONE = 1


class Bag(list, enum.Enum):
    def __new__(cls, value):
        made = list.__new__(cls)
        made._value_ = value
        return made

    def __init__(self, value):
        list.__init__(self)

    ONE = 1


Size = collections.namedtuple("Size", "height width")


@dataclasses.dataclass
class Settings:
    sides: dict


HIDDEN = FakeArray("hidden")


# An array that only a reduction leads to, never an attribute or an item.
class Hidden:
    __slots__ = ()

    def __new__(cls, *args):
        return object.__new__(cls)

    def __reduce_ex__(self, protocol):
        return (Hidden, (HIDDEN,))


# One whose deep copy makes an array of its own, such as a copy of a weight.
class Maker:
    def __init__(self):
        self.weight = None

    def __deepcopy__(self, memo):
        made = Maker()
        made.weight = FakeArray("made")
        return made


class Plain:
    pass


OUTSIDE = Plain()


def remember(value, seen=[]):
    seen.append(value)


# Callbacks a processor may hold, bound to one of its objects or not. Safe: a
# default and an attribute that never change, a closure that only reads.
def scaled(self, by=2):
    return by


def labeled(value: int) -> int:
    return value


labeled.label = "plain"


# And those that could carry something from one job to the next: a list in a
# closure or a default, a variable assigned anew, by the function itself or by
# one in it, and a list as an attribute.
def bound_closure():
    seen = []

    def bound(self):
        seen.append(self)
        return len(seen)
    return bound


def bound_default(self, seen=[]):
    seen.append(self)


def bound_counter():
    count = 0

    def bound(self):
        nonlocal count
        count += 1
        return count
    return bound


def nested_counter():
    count = 0

    def outer():
        def inner():
            nonlocal count
            count += 1
        inner()
        return count
    return outer


def counted():
    counted.calls.append(1)


counted.calls = []


# A keyword default that is fixed until a job changes it.
def keyword_bound(self, *, mark=0):
    return mark


def annotated(value):
    return value


annotated.__annotations__["seen"] = []


# What the collector frees after the job, and that changes then what the copy
# shares.
class Closer:
    def __init__(self):
        self.me = self

    def __del__(self):
        keyword_bound.__kwdefaults__["mark"] = 7


class Result:
    def __init__(self, text):
        self.text = text
        self.finish_reason = "stop"


# Every array of the graph, by where it is.
def arrays(model, processor):
    return {"layer0": model.language_model.layers[0].weight, "layer1": model.language_model.layers[1].weight, "norm": model.language_model["norm"],
            "embed": model.embed.weight, "head": model.head.weight, "cache": model._cache[0], "slot": model.slotted.weight,
            "bound": processor.callback.__self__.weight, "vault": processor.vault.inner(), "layer": processor.layer.weight}


def load(*args, **kwargs):
    loads[0] += 1
    events.append("load")
    seconds = signal.alarm(0)
    signal.alarm(seconds)
    if seconds <= 30:
        raise RuntimeError("the watchdog has to outlast the deadline of the Mac")
    model = SelfCopy() if MODE == "self" else Module()
    model.config = Plain()
    model.dtype = FLOAT16
    lm = Module()
    lm.layers = [Module(), Module()]
    for at, layer in enumerate(lm.layers):
        layer.weight = FakeArray("layer%d" % at)
    lm["norm"] = FakeArray("norm")
    model.language_model = lm
    tied = Module()
    tied.weight = FakeArray("tied")
    model.embed = tied
    model.head = tied
    model._cache = [FakeArray("cache")]
    model.vision_tower = None if MODE == "notower" else Tower()
    if model.vision_tower is not None:
        model.vision_tower.weight = FakeArray("tower")
    model._rope_deltas = None
    model.extras = {"nested": {"deep": [1, 2]}, ("key", 1): frozenset({"a"})}
    model.slotted = Slotted(FakeArray("slot"))
    processor = Plain()
    processor.tokenizer = Plain()
    processor.tokenizer.vocab = {"bridge": 1, "tower": 2}
    processor.detokenizer = Plain()
    processor.detokenizer.tokenizer = processor.tokenizer
    processor.detokenizer.tokens = []
    processor.detokenizer.text = ""
    processor.mean = [0.5, 0.5, 0.5]
    processor.history = []
    processor._last_prompt = None
    processor.layer = lm.layers[0]
    processor.callback = Holder(FakeArray("bound")).method
    processor.vault = Vault(FakeArray("vault"))
    # What a processor may use and share: values, code, and a weak reference out.
    processor.resample = Resample.BICUBIC
    processor.size = Size(64, 64)
    processor.norm = lambda value: value
    processor.count = len
    processor.digits = str.isdigit
    processor.dump = json.dumps
    processor.outside = weakref.ref(Plain)
    processor.scaled = MethodType(scaled, processor.tokenizer)
    processor.offset = (lambda base: lambda value: value + base)(1)
    processor.labeled = labeled
    processor.note = Note.ONE
    processor.settings = Settings({"longest": 640})
    # Its generated __repr__ keeps a set of its own in a closure: code of the
    # class, not of this graph.
    processor.show = processor.settings.__repr__
    if MODE == "unshared":
        model.hidden = Hidden()
    if MODE == "made":
        processor.maker = Maker()
    if MODE == "module":
        model.helper = json
    if MODE == "lock":
        processor.lock = threading.Lock()
    # What a copy would share with the loaded graph, and could change.
    if MODE == "detok":
        processor.detokenizer = Keeper()
    if MODE == "keyed":
        processor.table = {Keeper(): 1}
    if MODE == "mangled":
        processor.safe = Vault(Keeper())
    if MODE == "weak":
        processor.owner = weakref.ref(processor.tokenizer)
    if MODE == "builtin":
        processor.push = processor.history.append
    if MODE == "closure":
        processor.hook = (lambda kept: lambda: kept)(processor.tokenizer)
    if MODE == "default":
        processor.remember = remember
    if MODE == "proxy":
        processor.peer = weakref.proxy(processor.tokenizer)
    if MODE == "outside":
        processor.outside = weakref.ref(OUTSIDE)
    if MODE == "mclosure":
        processor.cb = MethodType(bound_closure(), processor.tokenizer)
    if MODE == "mdefault":
        processor.cb = MethodType(bound_default, processor.tokenizer)
    if MODE == "nonlocal":
        processor.cb = MethodType(bound_counter(), processor.tokenizer)
    if MODE == "nested":
        processor.tick = nested_counter()
    if MODE == "fnattr":
        processor.counted = counted
    if MODE in ("kwdefaults", "synced", "finalizer"):
        processor.cb = MethodType(keyword_bound, processor.tokenizer)
    if MODE == "finalizer":
        processor.closer = Closer()
    if MODE == "weakfn":
        processor.later = weakref.ref(bound_default)
    if MODE == "enumlist":
        processor.mode = Listed.ENTRY
    if MODE == "enumextra":
        processor.mode = Extra.ONE
    if MODE == "enumslot":
        Note.ONE._Noted__notes = []
    if MODE == "enumbag":
        processor.mode = Bag.ONE
    if MODE == "fraction":
        processor.ratio = fractions.Fraction(1, 2)
    if MODE == "annotations":
        processor.annotated = annotated
    found = arrays(model, processor)
    BASE.update(model=model, processor=processor, arrays=found, memory={name: one.memory for name, one in found.items()})
    return model, processor


def generate(model, processor, prompt, image, **kwargs):
    wrapper = model.vision_tower
    inner = wrapper.tower
    feats.append([wrapper(image[0], None), inner is not BASE["model"]["vision_tower"] and inner.weight is not BASE["model"]["vision_tower"].weight
                  and inner.weight.memory is BASE["model"]["vision_tower"].weight.memory])
    if MODE == "towerleak":
        retained.append(wrapper)
    if not prompt.startswith("Which best"):
        return Result("bridge" if image[0].im[0] == 7 else "tower")
    events.append("job")
    base, before = BASE["model"], BASE["processor"]
    given, loaded = arrays(model, processor), arrays(base, before)
    left = signal.alarm(0)
    signal.alarm(left)
    jobs.append({
        "alarm": left, "pixel": image[0].im[0],
        "released": all(ref() is None for refs in job_refs for ref in refs),
        "views": all(type(given[name]) is FakeArray and given[name] is not loaded[name] and given[name].memory is BASE["memory"][name] for name in loaded)
            and not {id(one) for one in given.values()} & {id(one) for one in loaded.values()},
        "aliases": model.embed is model.head and given["embed"] is given["head"] and given["layer"] is given["layer0"]
            and processor.detokenizer.tokenizer is processor.tokenizer and processor.layer is model.language_model.layers[0],
        "fresh": model is not base and processor is not before and model.language_model is not base.language_model and model.embed is not base.embed
            and model._cache is not base._cache and model.extras["nested"] is not base.extras["nested"] and model.slotted is not base.slotted
            and processor.tokenizer is not before.tokenizer and processor.callback.__self__ is not before.callback.__self__ and processor.vault is not before.vault,
        "kept": model.dtype is FLOAT16 and processor.resample is Resample.BICUBIC and processor.outside() is Plain and processor.size == (64, 64)
            and processor.scaled.__self__ is processor.tokenizer and processor.scaled() == 2 and processor.offset(1) == 2 and processor.labeled.label == "plain"
            and processor.count is len and processor.digits is str.isdigit and processor.dump is json.dumps and processor.norm(5) == 5
            and processor.note is Note.ONE and processor.settings is not before.settings and processor.show.__self__ is processor.settings and processor.settings.sides == {"longest": 640},
        "clean": model._rope_deltas is None and "_leaked" not in vars(model) and sorted(model) == sorted(base) and sorted(model.language_model) == ["layers", "norm"]
            and [sorted(layer) for layer in model.language_model.layers] == [["weight"], ["weight"]] and [one.name for one in model._cache] == ["cache"]
            and model.extras == {"nested": {"deep": [1, 2]}, ("key", 1): frozenset({"a"})} and model.embed.weight.name == "tied" and model.slotted.weight.name == "slot"
            and processor._last_prompt is None and processor.history == [] and processor.mean == [0.5, 0.5, 0.5] and processor.tokenizer.vocab == {"bridge": 1, "tower": 2}
            and processor.detokenizer.tokens == [] and processor.detokenizer.text == "" and processor.callback.__self__.weight.name == "bound"
            and all(one.memory.values == (0, 0, 0, 0) for one in given.values()),
        "pristine": base._rope_deltas is None and [one.name for one in base._cache] == ["cache"] and base.extras["nested"] == {"deep": [1, 2]} and base.embed.weight.name == "tied"
            and "kv_cache" not in base.language_model and before.history == [] and before.tokenizer.vocab == {"bridge": 1, "tower": 2} and before.mean[0] == 0.5
            and all(loaded[name] is BASE["arrays"][name] and loaded[name].memory is BASE["memory"][name] and loaded[name].memory.values == (0, 0, 0, 0) for name in loaded),
    })
    job_refs.append((weakref.ref(model), weakref.ref(processor), weakref.ref(image[0]), weakref.ref(processor.tokenizer), weakref.ref(model.language_model.layers[1]), weakref.ref(given["embed"])))
    # Assignments into arrays, as MLX makes them: seen wherever the copy has
    # that array, and not in the loaded one.
    model.embed.weight[0] = 99
    processor.layer.weight[1] = 5
    processor.vault.inner()[2] = 7
    jobs[-1]["written"] = (model.head.weight[0] == 99 and model.language_model.layers[0].weight[1] == 5 and base.embed.weight[0] == 0
                           and base.language_model.layers[0].weight[1] == 0 and before.vault.inner()[2] == 0)
    # What a job may leave behind: keys at any depth, replaced objects, longer
    # lists, other arrays, a prompt, a picture, tokens.
    model._rope_deltas = [1, 2, 3]
    object.__setattr__(model, "_leaked", "frame")
    model.language_model["kv_cache"] = [FakeArray("kv")]
    model.language_model.layers[1]["extra"] = {"leak": [1]}
    model.extras["nested"]["deep"].append(3)
    model._cache.append(FakeArray("new"))
    model._cache[0] = FakeArray("replaced")
    model.embed.weight = FakeArray("rebound")
    model.slotted.weight = FakeArray("rebound")
    processor._last_prompt = prompt
    processor.history.append(image[0])
    processor.tokenizer.vocab["leak"] = 3
    processor.detokenizer.tokens.append(42)
    processor.detokenizer.text = "bridge"
    processor.mean[0] = 9
    processor.callback.__self__.weight = FakeArray("rebound")
    # What a job may change in what the copy shares, for the next job to find.
    if MODE == "nonlocal":
        processor.cb()
    if MODE == "nested":
        processor.tick()
    if MODE == "kwdefaults":
        processor.cb.__func__.__kwdefaults__["mark"] = 7
    if MODE == "attribute":
        processor.labeled.cache = []
    if MODE == "cell":
        processor.offset.__closure__[0].cell_contents = 5
    if MODE == "defaults":
        processor.scaled.__func__.__defaults__ = (3,)
    if MODE == "code":
        processor.norm.__code__ = (lambda value: -value).__code__
    if MODE == "enumattr":
        processor.resample.extra = 1
    if MODE == "enumslotset":
        processor.note._Noted__notes = 1
    if MODE == "annotmap":
        processor.labeled.__annotations__["leak"] = 1
    if MODE == "meta":
        processor.labeled.__qualname__ = "other"
    if MODE == "native":
        processor.count.__module__ = "elsewhere"
    if MODE == "retain":
        retained.append(processor)
    if MODE == "deep":
        retained.append(processor.tokenizer)
    if MODE == "kept":
        retained.append(given["embed"])
    return Result("scene")


class FakeImage:
    def __init__(self, fill, size):
        self.mode = "RGB"
        self.size = size
        self.im = bytearray([fill] * 64)
        self.info = {"exif": b"meta"}
        self.pasted = False

    def load(self):
        return None

    def copy(self):
        made = FakeImage(self.im[0], self.size)
        made.info = dict(self.info)
        return made

    def paste(self, color, box):
        if MODE == "paste":
            raise RuntimeError("paste")
        if color == (0, 0, 0) and box == (0, 0) + tuple(self.size):
            self.im[:] = bytes(len(self.im))
            self.pasted = True

    def close(self):
        pil_events.append([self.pasted, all(b == 0 for b in self.im), len(self.info)])


class FakePIL:
    @staticmethod
    def open(bio, formats=None):
        if formats != ["JPEG"]:
            raise ValueError()
        view = bio.getbuffer()
        try:
            fill = view[3]
        finally:
            view.release()
        return FakeImage(fill, (32, 32) if MODE == "size" else (64, 64))


class TrackedBytesIO(io.BytesIO):
    def close(self):
        if not self.closed:
            view = self.getbuffer()
            bio_zeroed.append(all(b == 0 for b in view))
            view.release()
        super().close()


def sync():
    events.append("sync" if all(ref() is None for refs in job_refs for ref in refs) else "sync-live")
    if MODE == "synced":
        keyword_bound.__kwdefaults__["mark"] = 7
    if MODE == "sync":
        raise RuntimeError("mlx sync error")


def clear():
    events.append("clear")
    if MODE == "clear":
        raise RuntimeError("mlx clear error")


def reshape(one, shape):
    reshapes.append(tuple(shape) == tuple(one.shape))
    return FakeArray(one)


def evaluate(*given):
    evals[0] += 1


pil = ModuleType("PIL")
pil.Image = FakePIL
mlx = ModuleType("mlx")
core = ModuleType("mlx.core")
core.array = FakeArray
core.Dtype = FakeDtype
core.clear_cache = clear
core.eval = evaluate
if MODE != "nomx":
    core.synchronize = sync
if MODE != "noreshape":
    core.reshape = reshape
nn = ModuleType("mlx.nn")
nn.Module = Module
mlx.core, mlx.nn = core, nn
vlm = ModuleType("mlx_vlm")
vlm.load, vlm.generate = load, generate
prompts = ModuleType("mlx_vlm.prompt_utils")
prompts.apply_chat_template = lambda processor, config, text, **kwargs: text
sys.modules.update({"PIL": pil, "mlx": mlx, "mlx.core": core, "mlx.nn": nn, "mlx_vlm": vlm, "mlx_vlm.prompt_utils": prompts})


def fixture(frame, event, arg):
    if event == "call" and frame.f_code.co_name == "main" and frame.f_code.co_filename == runner:
        sys.settrace(None)
        given = frame.f_globals
        plain = {name: given[name] for name in ("picture", "quit", "read_frame", "write_exact")}

        def picture(raw):
            raw_seen.append(raw)
            return plain["picture"](raw)

        def quit(code=1):
            error = sys.exc_info()[1]
            with open(log_file, "w") as out:
                json.dump({"code": code, "caller": sys._getframe(1).f_code.co_name, "error": repr(error) if error else None, "events": events, "jobs": jobs,
                           "loads": loads[0], "copies": copies[0], "views": views[0], "pil": pil_events, "bio": bio_zeroed, "raw": [all(b == 0 for b in one) for one in raw_seen],
                           "idle": idle_alarms, "released": all(ref() is None for refs in job_refs for ref in refs),
                           "towers": towers, "feats": [[one[0][0][1], one[0][0][2], one[0] is feats[at - at % 3][0], one[1]] for at, one in enumerate(feats)],
                           "reshapes": reshapes, "evals": evals[0]}, out)
            plain["quit"](code)

        def read_frame(fd, stream):
            left = signal.alarm(0)
            idle_alarms.append(left)
            if left:
                signal.alarm(left)
            events.append("idle")
            return plain["read_frame"](fd, stream)

        def write_exact(fd, data):
            events.append("reply")
            return plain["write_exact"](fd, data)

        given.update(confined=lambda: True, watch=lambda parent: None, picture=picture, quit=quit, read_frame=read_frame, write_exact=write_exact,
                     io=SimpleNamespace(BytesIO=TrackedBytesIO, FileIO=io.FileIO),
                     sys=SimpleNamespace(flags=sys.flags, pycache_prefix=sys.pycache_prefix, version_info=(3, 12), argv=sys.argv, path=sys.path, modules=sys.modules))


sys.settrace(fixture)
runpy.run_path(runner, run_name="__main__")
`;
  const flags = ['-I', '-S', '-B', '-X', 'pycache_prefix=/var/empty/none'], dir = folder(t), ids = 'bridge,tower';
  const argsOf = name => [...flags, '-c', bootstrap, path.join(dir, name + '.json'), RUNNER, '/unused/packages', '/unused/model', ids];
  const report = name => JSON.parse(fs.readFileSync(path.join(dir, name + '.json'), 'utf8'));
  const tags = [1, 2, 3, 4].map(() => crypto.randomBytes(16)), frames = tags.map((tag, i) => frameOf(tag, makeJpeg(i % 2 ? 9 : 7)));

  // Four pictures, two of each, over a real pipe: the first in three parts, the
  // last two in one write.
  const py = plainSpawn('python3', argsOf('ok'), { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, TEST_MODE: '' } });
  let out = Buffer.alloc(0), err = '';
  py.stdout.on('data', part => { out = Buffer.concat([out, part]); });
  py.stderr.on('data', part => { err += part; });
  const answer = async tag => {
    await until(() => out.length >= 24 && out.length >= 24 + out.readUInt32BE(20));
    assert.ok(out.subarray(0, 4).equals(MAGIC) && out.subarray(4, 20).equals(tag), 'its own tag');
    const body = out.subarray(24, 24 + out.readUInt32BE(20));
    out = out.subarray(24 + body.length);
    return JSON.parse(body.toString('utf8'));
  };
  py.stdin.write(frames[0].subarray(0, 10));
  await wait(15);
  py.stdin.write(frames[0].subarray(10, 40));
  await wait(15);
  py.stdin.write(frames[0].subarray(40));
  assert.deepEqual(await answer(tags[0]), { v: 1, clues: ['bridge'] });
  py.stdin.write(frames[1]);
  assert.deepEqual(await answer(tags[1]), { v: 1, clues: ['tower'] });
  py.stdin.write(Buffer.concat([frames[2], frames[3]]));
  assert.deepEqual([await answer(tags[2]), await answer(tags[3])], [{ v: 1, clues: ['bridge'] }, { v: 1, clues: ['tower'] }]);
  await wait(30);
  assert.equal(out.length, 0, 'nothing else comes out');
  py.stdin.end();
  assert.equal(await new Promise(resolve => py.once('close', resolve)), 0, err);

  const ok = report('ok');
  assert.deepEqual([ok.loads, ok.jobs.length, ok.copies, ok.views, ok.code], [1, 4, 0, 4 * 9, 0], 'loaded once, no array copied, a new object over each of the 9 arrays per job');
  assert.deepEqual(ok.reshapes, Array(4 * 9).fill(true), 'each new array object comes from a reshape to its own shape, none from mx.array()');
  // One encode by the tower of the copy of each job, never by the loaded one,
  // evaluated once, and its result for all three questions of that picture alone.
  assert.deepEqual([ok.towers, ok.evals], [[[false, 7], [false, 9], [false, 7], [false, 9]], 4]);
  assert.deepEqual(ok.feats, [7, 9, 7, 9].flatMap((pixel, job) => Array(3).fill([pixel, job + 1, true, true])), 'cached per picture, never across pictures');
  assert.deepEqual(ok.jobs.map(job => job.pixel), [7, 9, 7, 9], 'each job sees its own picture');
  for (const name of ['fresh', 'views', 'aliases', 'kept', 'clean', 'pristine', 'written', 'released']) assert.ok(ok.jobs.every(job => job[name] === true), name);
  assert.ok(ok.jobs.every(job => job.alarm >= 31 && job.alarm <= 35), 'the 35 s alarm is armed anew for each job');
  assert.deepEqual(ok.idle, [0, 0, 0, 0, 0], 'and off while it waits');
  assert.deepEqual(ok.events, ['load', ...Array(4).fill(['idle', 'job', 'sync', 'clear', 'reply']).flat(), 'idle'], 'the copy is gone before MLX is synchronized and cleared, both before each reply');
  assert.deepEqual(ok.pil, Array(4).fill([[true, true, 1], [true, true, 0]]).flat(), 'both images wiped before they are closed, the kept one without metadata');
  assert.deepEqual([ok.bio, ok.raw, ok.released], [[true, true, true, true], [true, true, true, true], true]);

  // Anything that cannot be copied, cleaned up or let go ends it without an answer.
  const shared = /shared with the loaded graph/;
  const why = {
    unshared: /an array that was not there at load/, made: /an array that was not there at load/, module: /cannot pickle 'module'/, lock: /cannot pickle/, sync: /mlx sync error/, clear: /mlx clear error/,
    paste: /paste/, size: /ValueError/, nomx: 'resolve_mlx',
    // Shared with what was loaded, and could be changed by a job for the next.
    self: shared, detok: shared, keyed: shared, mangled: shared, builtin: shared, closure: shared, default: shared, mclosure: shared, mdefault: shared, fnattr: shared,
    enumlist: shared, enumextra: shared, enumslot: shared, enumbag: /shared with the loaded graph|cannot be pickled/, fraction: shared, annotations: shared,
    weak: /a weak reference to what the copy does not hold/, outside: /a weak reference to what the copy does not hold/, weakfn: /a weak reference to what the copy does not hold/, proxy: /a weak proxy/, same: /no new array over the same memory/, shape: /no new array over the same memory/,
    // Kept after the job: the copy, a part of it, or one of its arrays.
    retain: 'released', deep: 'released', kept: 'released', towerleak: 'released', noreshape: 'resolve_mlx', notower: /missing vision_tower/,
    // Changed by the job in what the copy shared: a closure variable, by the
    // function itself, one in it or from outside, a keyword default, a new
    // attribute, defaults, code, an annotation, a name, the module of a
    // built-in, or an attribute or slot of an enum member. Or by a finalizer
    // or MLX after the job.
    nonlocal: 'unchanged', nested: 'unchanged', cell: 'unchanged', kwdefaults: 'unchanged', attribute: 'unchanged', defaults: 'unchanged', code: 'unchanged', enumattr: 'unchanged',
    enumslotset: 'unchanged', annotmap: 'unchanged', meta: 'unchanged', native: 'unchanged', finalizer: 'unchanged', synced: 'unchanged'
  };
  for (const [mode, reason] of Object.entries(why)) {
    const run = child.spawnSync('python3', argsOf(mode), { input: frames[0], env: { ...process.env, TEST_MODE: mode }, timeout: 10000 }), log = report(mode);
    assert.deepEqual([run.status, run.stdout.length, log.events.includes('reply'), log.copies], [1, 0, false, 0], mode);
    if (typeof reason === 'string') assert.equal(log.caller, reason, mode); else assert.match(log.error, reason, mode);
    if (typeof reason !== 'string' && !['sync', 'clear'].includes(mode)) assert.equal(log.events.includes('job'), false, mode + ': before the job');
    if (!['nomx', 'noreshape'].includes(mode)) assert.deepEqual(log.raw, [true], mode + ': the picture is wiped');
  }

  // Malformed, short, oversize or truncated frames, or no JPEG: no answer either.
  for (const bad of [Buffer.from('NOT_VLM1_HEADER_AT_ALL_0000'), Buffer.concat([MAGIC, tags[0], Buffer.from([0, 0, 0, 50]), Buffer.alloc(50, 7)]),
    Buffer.concat([MAGIC, tags[0], Buffer.from([0, 7, 0, 0]), Buffer.alloc(200, 7)]), frames[0].subarray(0, 12), frames[0].subarray(0, 80), frameOf(tags[0], Buffer.alloc(150, 7))]) {
    const run = child.spawnSync('python3', argsOf('bad'), { input: bad, env: { ...process.env, TEST_MODE: '' }, timeout: 10000 });
    assert.deepEqual([run.status, run.stdout.length, report('bad').events.includes('job')], [1, 0, false]);
  }

  // The watchdog kills it with SIGKILL, or else _exit, also while it waits.
  const watchBoot = String.raw`
import os, runpy, signal, sys
from types import ModuleType, SimpleNamespace

class Plain:
    pass

mlx = ModuleType("mlx")
core = ModuleType("mlx.core")
core.array, core.reshape, core.synchronize, core.clear_cache = Plain, lambda one, shape: one, lambda: None, lambda: None
nn = ModuleType("mlx.nn")
nn.Module = Plain
mlx.core, mlx.nn = core, nn
vlm = ModuleType("mlx_vlm")
vlm.load = lambda *args, **kwargs: (Plain(), Plain())
vlm.generate = lambda *args, **kwargs: None
prompts = ModuleType("mlx_vlm.prompt_utils")
prompts.apply_chat_template = lambda *args, **kwargs: ""
sys.modules.update({"mlx": mlx, "mlx.core": core, "mlx.nn": nn, "mlx_vlm": vlm, "mlx_vlm.prompt_utils": prompts})
mode = sys.argv.pop(1)
runner = sys.argv.pop(1)

def fixture(frame, event, arg):
    if event == "call" and frame.f_code.co_name == "main" and frame.f_code.co_filename == runner:
        sys.settrace(None)
        overrides = dict(confined=lambda: True, sys=SimpleNamespace(flags=sys.flags, pycache_prefix=sys.pycache_prefix, version_info=(3, 12), argv=sys.argv, path=sys.path, modules=sys.modules))
        fake_os = SimpleNamespace(**{name: getattr(os, name) for name in dir(os)})
        if mode == "mem-kill":
            overrides["footprint"] = lambda: 5 * 1024 ** 3
        elif mode == "mem-fallback":
            overrides["footprint"] = lambda: 5 * 1024 ** 3
            def deny(pid, sig):
                raise PermissionError("denied")
            fake_os.kill = deny
            overrides["os"] = fake_os
        elif mode == "parent-dead":
            overrides["footprint"] = lambda: 1024
            calls = [0]
            def ppid():
                calls[0] += 1
                return 1 if calls[0] >= 2 else os.getppid()
            fake_os.getppid = ppid
            overrides["os"] = fake_os
        frame.f_globals.update(overrides)

sys.settrace(fixture)
runpy.run_path(runner, run_name="__main__")
`;
  for (const [mode, expected] of [['mem-kill', [null, 'SIGKILL']], ['mem-fallback', [1, null]], ['parent-dead', [null, 'SIGKILL']]]) {
    const one = plainSpawn('python3', [...flags, '-c', watchBoot, mode, RUNNER, '/unused/packages', '/unused/model', 'bridge'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let ours = false;
    const guard = setTimeout(() => { ours = true; one.kill('SIGKILL'); }, 5000);
    // stdin stays open: it is waiting for a picture when the watchdog ends it.
    const ended = await new Promise(resolve => one.once('close', (status, sig) => resolve([status, sig])));
    clearTimeout(guard);
    assert.deepEqual([ended, ours], [expected, false], mode);
  }
});

test('the shipped Python runner memoizes vision_tower with DeepStack per look and restores cleanly', t => {
  const script = `
import gc, runpy, sys, weakref
from types import ModuleType, SimpleNamespace

class FakeArray:
    def __init__(self, tag, nbytes=16, dtype="bf16"):
        self.tag = tag
        self.nbytes = nbytes
        self.dtype = dtype
        self.evaluated = False

def tree_reduce(fn, tree, acc=0):
    if isinstance(tree, (list, tuple)):
        for item in tree:
            acc = tree_reduce(fn, item, acc)
    elif isinstance(tree, dict):
        for item in tree.values():
            acc = tree_reduce(fn, item, acc)
    else:
        return fn(acc, tree)
    return acc

class FakeModule(dict):
    def __init__(self):
        self._training = True
    @property
    def training(self):
        return self._training
    def __getattr__(self, key):
        if key in self:
            return self[key]
        raise AttributeError(key)
    def __setattr__(self, key, val):
        if isinstance(val, (FakeArray, dict, list, tuple)):
            if key in self.__dict__:
                del self.__dict__[key]
            self[key] = val
        else:
            super().__setattr__(key, val)
            self.pop(key, None)
    def parameters(self):
        def walk(v):
            if isinstance(v, FakeModule):
                return {k: walk(x) for k, x in v.items() if not k.startswith("_") and isinstance(x, (FakeArray, dict, list))}
            if isinstance(v, list):
                return [walk(x) for x in v]
            return v
        return walk(self)

class FakeVisionTower(FakeModule):
    def __init__(self):
        super().__init__()
        self._training = False
        self.calls = []
        self.fail = False
        self.patch_embed = FakeModule()
        self.patch_embed.proj = FakeModule()
        self.patch_embed.proj.weight = FakeArray("patch_w", nbytes=128, dtype="bf16")
        self.block_weight = FakeArray("vit_w", nbytes=256, dtype="bf16")
        self.last_refs = []
    def __call__(self, pixels, grid):
        self.calls.append((pixels, grid))
        if self.fail:
            raise RuntimeError("tower failed")
        features = FakeArray(("feat", pixels), nbytes=512)
        deepstack = [FakeArray(("ds", i, pixels), nbytes=64) for i in range(3)]
        self.last_refs = [weakref.ref(features)] + [weakref.ref(d) for d in deepstack]
        return features, deepstack

class FakeModel(FakeModule):
    def __init__(self):
        super().__init__()
        self._training = False
        self.config = SimpleNamespace(tag="qwen3_vl")
        self.vision_tower = FakeVisionTower()
        self.lm_weight = FakeArray("lm_w", nbytes=1024)

state = {}
def fake_eval(*args):
    state["eval_calls"] += 1
    if state.get("eval_fail"):
        raise RuntimeError("eval failed")
    def mark(node):
        if isinstance(node, FakeArray):
            node.evaluated = True
        elif isinstance(node, (list, tuple)):
            for x in node:
                mark(x)
        elif isinstance(node, dict):
            for x in node.values():
                mark(x)
    for a in args:
        mark(a)

def make_env(model, replies, fail_on=None):
    state.clear()
    state.update(model=model, replies=list(replies), fail_on=fail_on, eval_calls=0, eval_fail=False,
        gen_calls=[], seen_outputs=[], wired_bytes=[], param_tags=[])

def model_bytes(m):
    return tree_reduce(lambda acc, x: acc + x.nbytes if isinstance(x, FakeArray) else acc, m, 0)

def param_tags(m):
    return tree_reduce(lambda acc, x: acc + [x.tag] if isinstance(x, FakeArray) else acc, m.parameters(), [])

def fake_load(folder, *, trust_remote_code, local_files_only):
    assert trust_remote_code is False and local_files_only is True
    return state["model"], SimpleNamespace(tag="proc")

def fake_generate(model, processor, *, prompt, image, max_tokens, temperature, verbose):
    assert temperature == 0 and verbose is False and len(image) == 1
    idx = len(state["gen_calls"])
    state["gen_calls"].append((prompt, image[0], max_tokens))
    assert isinstance(model.vision_tower, FakeModule)
    assert model.vision_tower.training is False
    dtype = model.vision_tower.patch_embed.proj.weight.dtype
    assert dtype == "bf16"
    state["wired_bytes"].append(model_bytes(model))
    state["param_tags"].append(sorted(param_tags(model)))
    features, deepstack = model.vision_tower(image[0], (1, 2, 2))
    assert features.evaluated and all(d.evaluated for d in deepstack)
    state["seen_outputs"].append((features, list(deepstack)))
    if state["fail_on"] == idx:
        raise RuntimeError(f"generate failed at {idx}")
    text, reason = state["replies"][idx]
    return SimpleNamespace(text=text, finish_reason=reason)

mlx_pkg = ModuleType("mlx")
mlx_core = ModuleType("mlx.core")
mlx_core.Array = FakeArray
mlx_core.eval = fake_eval
mlx_nn = ModuleType("mlx.nn")
mlx_nn.Module = FakeModule
mlx_vlm = ModuleType("mlx_vlm")
mlx_vlm.load = fake_load
mlx_vlm.generate = fake_generate
prompts = ModuleType("mlx_vlm.prompt_utils")
prompts.apply_chat_template = lambda processor, config, text, *, num_images: (num_images, text)
sys.modules.update({
    "mlx": mlx_pkg, "mlx.core": mlx_core, "mlx.nn": mlx_nn,
    "mlx_vlm": mlx_vlm, "mlx_vlm.prompt_utils": prompts,
})

runner_ns = {}
def stop_at_main(frame, event, arg):
    if event == "call" and frame.f_code.co_name == "main" and frame.f_code.co_filename == runner:
        sys.settrace(None)
        runner_ns.update(frame.f_globals)
        frame.f_globals["quit"] = lambda code=0: None
        raise RuntimeError("loaded")

runner = sys.argv.pop(1)
sys.settrace(stop_at_main)
runpy.run_path(runner, run_name="__main__")
shipped_look, TYPE, CLUE = runner_ns["look"], runner_ns["TYPE"], runner_ns["CLUE"]
ids = ["bridge", "boat", "castle"]


# The warm worker loads once and hands look() the copy of each job, with the
# calls of mlx_vlm and MLX it found. Here the model of make_env() is that copy.
def look(image, folder, given_ids):
    assert folder == "/unused/model"
    return shipped_look(image, state["model"], SimpleNamespace(tag="proc"), given_ids, mlx_vlm.generate, prompts.apply_chat_template, mlx_core, mlx_nn)

def assert_restored_and_cleaned(model, tower):
    assert model.vision_tower is tower and model["vision_tower"] is tower
    state["seen_outputs"].clear()
    gc.collect()
    assert all(r() is None for r in tower.last_refs), "cached tensors were retained"

# 1. Happy path (scene and object): 3 generations, 1 vision_tower call, unchanged DeepStack, wired_limit preserved
for kind in ("scene", "object"):
    model = FakeModel()
    tower = model.vision_tower
    expected_bytes = model_bytes(model)
    expected_tags = sorted(param_tags(model))
    make_env(model, [(kind, "stop"), ("  bridge \\n", "stop"), ("\\tbridge\\r\\n", "stop")])
    assert look("img-1", "/unused/model", ids) == ["bridge"]
    assert len(state["gen_calls"]) == 3
    assert [c[2] for c in state["gen_calls"]] == [5, 8, 8]
    assert [c[0] for c in state["gen_calls"]] == [
        (1, TYPE),
        (1, CLUE.format("bridge, boat, castle")),
        (1, CLUE.format("castle, boat, bridge")),
    ]
    assert len(tower.calls) == 1 and state["eval_calls"] == 1
    f0, ds0 = state["seen_outputs"][0]
    for f, ds in state["seen_outputs"][1:]:
        assert f is f0 and len(ds) == 3 and all(a is b for a, b in zip(ds, ds0))
    del f0, ds0, f, ds
    assert state["wired_bytes"] == [expected_bytes] * 3
    assert state["param_tags"] == [expected_tags] * 3
    assert_restored_and_cleaned(model, tower)

# 2. TYPE rejection and truncation short-circuit after 1 generation
for reply in (("text", "stop"), ("abstract", "stop"), ("scene.", "stop"), ("scene", "length")):
    model = FakeModel()
    tower = model.vision_tower
    make_env(model, [reply])
    assert look("img-reject", "/unused/model", ids) == []
    assert len(state["gen_calls"]) == 1 and len(tower.calls) == 1
    assert_restored_and_cleaned(model, tower)

# 3. CLUE allowlist / truncation on pass 2 short-circuits before pass 3
for reply in (("none", "stop"), ("warship", "stop"), ("bridge", "length")):
    model = FakeModel()
    tower = model.vision_tower
    make_env(model, [("scene", "stop"), reply])
    assert look("img-p2", "/unused/model", ids) == []
    assert len(state["gen_calls"]) == 2 and len(tower.calls) == 1
    assert_restored_and_cleaned(model, tower)

# 4. CLUE order disagreement or truncation on pass 3 returns [] with 1 tower call
for replies in (
    [("scene", "stop"), ("bridge", "stop"), ("boat", "stop")],
    [("scene", "stop"), ("bridge", "stop"), ("bridge", "length")],
):
    model = FakeModel()
    tower = model.vision_tower
    make_env(model, replies)
    assert look("img-p3", "/unused/model", ids) == []
    assert len(state["gen_calls"]) == 3 and len(tower.calls) == 1
    assert_restored_and_cleaned(model, tower)

# 5. Errors in tower, mx.eval, or generate pass 2/3 propagate, restore tower, and clear cache
model = FakeModel()
tower = model.vision_tower
tower.fail = True
make_env(model, [("scene", "stop")])
try:
    look("img-tower-err", "/unused/model", ids)
    assert False
except RuntimeError as exc:
    assert "tower failed" in str(exc)
assert model.vision_tower is tower and model["vision_tower"] is tower
tower.fail = False

make_env(model, [("scene", "stop")])
state["eval_fail"] = True
try:
    look("img-eval-err", "/unused/model", ids)
    assert False
except RuntimeError as exc:
    assert "eval failed" in str(exc)
assert_restored_and_cleaned(model, tower)

for fail_pass in (1, 2):
    make_env(model, [("scene", "stop"), ("bridge", "stop"), ("bridge", "stop")], fail_on=fail_pass)
    try:
        look(f"img-gen-err-{fail_pass}", "/unused/model", ids)
        assert False
    except RuntimeError as exc:
        assert f"generate failed at {fail_pass}" in str(exc)
    assert_restored_and_cleaned(model, tower)

# Missing vision_tower fails fast with no fallback
no_tower = FakeModel()
no_tower.vision_tower = None
make_env(no_tower, [("scene", "stop")])
try:
    look("img-none", "/unused/model", ids)
    assert False
except ValueError:
    pass

# 6. Cache isolation across sequential look() calls reusing the same model instance
shared = FakeModel()
tower = shared.vision_tower
make_env(shared, [("scene", "stop"), ("bridge", "stop"), ("bridge", "stop")])
assert look("image-A", "/unused/model", ids) == ["bridge"]
assert [f.tag for f, _ in state["seen_outputs"]] == [("feat", "image-A")] * 3
assert [ds[0].tag for _, ds in state["seen_outputs"]] == [("ds", 0, "image-A")] * 3
assert_restored_and_cleaned(shared, tower)

make_env(shared, [("object", "stop"), ("castle", "stop"), ("castle", "stop")])
assert look("image-B", "/unused/model", ids) == ["castle"]
assert [f.tag for f, _ in state["seen_outputs"]] == [("feat", "image-B")] * 3
assert [ds[0].tag for _, ds in state["seen_outputs"]] == [("ds", 0, "image-B")] * 3
assert [c[0] for c in tower.calls] == ["image-A", "image-B"]
assert_restored_and_cleaned(shared, tower)
`;
  const run = child.spawnSync('python3', ['-I', '-S', '-B', '-X', 'pycache_prefix=/var/empty/none',
    '-c', script, RUNNER], { encoding: 'utf8', timeout: 5000 });
  if (run.error?.code === 'ENOENT') { t.skip('needs Python 3'); return; }
  assert.equal(run.status, 0, run.error?.message || run.signal || run.stderr);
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
  // Opened up later, for a while: kills warm worker, then recovers after reap.
  fs.chmodSync(f.shared, 0o777);
  assert.equal(await code(vlm.look({ frame: FRAME })), 'failed');
  await vlm.close();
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
    await vlm.close();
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
  await vlm.close();
});

test('per-press integrity catches same-size edits, nested adds/removes/swaps, renames, symlink swaps and ancestor widening before and during still', { skip: mac }, async t => {
  instead = options => runner(says(['bridge']), options);
  t.after(() => { instead = null; });
  async function rich() {
    const f = await files(t);
    f.put(f.at.packages + '/one/sub/leaf.py', 'leaf-data');
    fs.mkdirSync(f.at.packages + '/one/empty');
    f.put(f.at.interpreter + '/lib/python3.12/alt.py', 'alt-lib');
    const pins = { ...f.pins, library: await treeHash(f.at.interpreter + '/lib'), packages: await treeHash(f.at.packages) };
    return { ...f, pins, open: (over = {}, own = pins) => openVlm({ ...f.at, still: f.still, ...over }, own) };
  }
  // Unused __pycache__ edits and volatile unrelated ancestor timestamps remain allowed.
  {
    const f = await rich(), vlm = await f.open();
    assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge']);
    await wait(5);
    f.put(f.at.packages + '/one/__pycache__/x.pyc', 'rewritten-pyc');
    f.put(f.at.packages + '/one/__pycache__/y.pyc', 'extra-pyc');
    f.put(f.home + '/unrelated-ancestor-file', 'temp');
    fs.rmSync(f.home + '/unrelated-ancestor-file');
    assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge']);
  }
  const mutations = [
    ['same-size model edit', f => f.put(f.at.model + '/tokenizer.json', 'Tokenizer')],
    ['same-size nested edit with preserved mtime', f => {
      const leaf = f.at.packages + '/one/sub/leaf.py', st = fs.statSync(leaf);
      fs.writeFileSync(leaf, 'LEAF-DATA');
      fs.utimesSync(leaf, st.atime, st.mtime);
    }],
    ['nested file add', f => f.put(f.at.packages + '/one/sub/extra.py', 'x')],
    ['nested empty dir add', f => fs.mkdirSync(f.at.packages + '/one/sub/newdir')],
    ['nested file remove', f => fs.rmSync(f.at.packages + '/one/sub/leaf.py')],
    ['nested empty dir remove', f => fs.rmdirSync(f.at.packages + '/one/empty')],
    ['empty dir swap', f => { fs.rmdirSync(f.at.packages + '/one/empty'); fs.mkdirSync(f.at.packages + '/one/empty'); }],
    ['interpreter/bin unexpected entry', f => f.put(f.at.interpreter + '/bin/extra', 'x')],
    ['interpreter unexpected entry', f => f.put(f.at.interpreter + '/pyvenv.cfg', 'home = /tmp')],
    ['rename replacement of nested file', f => { f.put(f.home + '/repl.py', 'leaf-data'); fs.renameSync(f.home + '/repl.py', f.at.packages + '/one/sub/leaf.py'); }],
    ['rename replacement of python', f => { f.put(f.home + '/repl-py', 'interpreter'); fs.renameSync(f.home + '/repl-py', f.at.interpreter + '/bin/python3.12'); }],
    ['symlink target swap', f => { const link = f.at.interpreter + '/lib/python3.12/link.py'; fs.unlinkSync(link); fs.symlinkSync('alt.py', link); }],
    ['file replaced by symlink', f => { const leaf = f.at.packages + '/one/sub/leaf.py'; fs.unlinkSync(leaf); fs.symlinkSync('../__init__.py', leaf); }],
    ['empty dir replaced by symlink', f => { fs.rmdirSync(f.at.packages + '/one/empty'); fs.mkdirSync(f.home + '/other-empty'); fs.symlinkSync(f.home + '/other-empty', f.at.packages + '/one/empty'); }]
  ];
  for (const [name, mutate] of mutations) {
    // Before still (Gate 1): neither still nor spawn runs.
    {
      const f = await rich();
      let stillCalls = 0;
      const vlm = await f.open({ still: async () => { stillCalls++; return f.still(); } }), before = started.length;
      await wait(5);
      mutate(f);
      assert.deepEqual([await code(vlm.look({ frame: FRAME })), stillCalls, started.length - before], ['failed', 0, 0], 'before still: ' + name);
    }
    // During still (Gate 2): still runs, JPEG is wiped, spawn never runs.
    {
      const f = await rich(), made = { pixels: Buffer.alloc(3, 1), jpeg: Buffer.alloc(500, 7) };
      let stillCalls = 0;
      const vlm = await f.open({ still: async () => { stillCalls++; await wait(5); mutate(f); return { pixels: Buffer.from(made.pixels), jpeg: made.jpeg }; } }), before = started.length;
      assert.deepEqual([await code(vlm.look({ frame: FRAME })), stillCalls, started.length - before], ['failed', 1, 0], 'during still: ' + name);
      assert.ok(made.jpeg.every(byte => byte === 0), 'wiped: ' + name);
    }
  }
  // Ancestor permission widening (e.g. 0700 -> 0755/0710), swap, symlink, and uid change.
  const privateAncestor = async () => {
    const f = await rich(), base = fs.realpathSync(fs.mkdtempSync('/private/tmp/scene-vlm-')), shared = base + '/shared';
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    fs.mkdirSync(shared + '/own', { recursive: true, mode: 0o700 });
    fs.chmodSync(shared, 0o700);
    const moved = Object.fromEntries(Object.entries(f.at).map(([k, from]) => { const to = shared + '/own/' + k; fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true }); return [k, to]; }));
    return { ...f, base, shared, moved };
  };
  const plainLstat = fs.lstatSync;
  t.after(() => { fs.lstatSync = plainLstat; });
  for (const [name, change, restore] of [
    ['widen 0700 to 0755', g => fs.chmodSync(g.shared, 0o755)],
    ['widen 0700 to 0710', g => fs.chmodSync(g.shared, 0o710)],
    ['swap ancestor dir keeping 0700', g => { const kept = g.shared + '-kept'; fs.renameSync(g.shared, kept); fs.mkdirSync(g.shared, { mode: 0o700 }); fs.renameSync(kept + '/own', g.shared + '/own'); }],
    ['swap ancestor with symlink', g => { const kept = g.shared + '-kept'; fs.renameSync(g.shared, kept); fs.symlinkSync(kept, g.shared); }],
    ['ancestor uid change to root', g => { fs.lstatSync = (file, opts) => { const info = plainLstat(file, opts); return file === g.shared ? Object.create(info, { uid: { value: 0n } }) : info; }; }, () => { fs.lstatSync = plainLstat; }]
  ]) {
    const g = await privateAncestor(), before = started.length;
    const vlm = await g.open(g.moved);
    assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge']);
    change(g);
    assert.deepEqual([await code(vlm.look({ frame: FRAME })), started.length - before], ['failed', 1], name);
    if (restore) restore();
  }
});

test('batched checks yield across turns, catch late changes right before spawn, honor cancel/revoke/deadline, and sanitize errors', { skip: mac }, async t => {
  instead = options => runner(says(['bridge']), options);
  t.after(() => { instead = null; });
  async function large() {
    const f = await files(t);
    for (let i = 0; i < 220; i++) f.put(f.at.packages + `/bulk/d${i % 10}/f${i}.py`, 'x = ' + i);
    const pins = { ...f.pins, packages: await treeHash(f.at.packages) };
    return { ...f, pins, open: (over = {}) => openVlm({ ...f.at, still: f.still, ...over }, pins) };
  }
  // Yielding in both Gate 1 and Gate 2, plus busy while yielding.
  {
    const f = await large();
    let gate1Yielded = false, gate2Yielded = false, stillStarted = false, spawnCountAtGate2Probe = -1;
    const vlm = await f.open({
      still: async () => {
        stillStarted = true;
        const made = await f.still();
        setImmediate(() => { if (started.length === before) gate2Yielded = true; spawnCountAtGate2Probe = started.length; });
        return made;
      }
    });
    const before = started.length;
    setImmediate(() => { if (!stillStarted) gate1Yielded = true; });
    const pending = vlm.look({ frame: FRAME });
    assert.equal(await code(vlm.look({ frame: FRAME })), 'busy', 'busy while yielding in gate 1');
    assert.deepEqual(await pending, ['bridge']);
    assert.equal(gate1Yielded, true, 'gate 1 yielded before still');
    assert.equal(gate2Yielded, true, 'gate 2 yielded after still and before spawn');
    assert.equal(spawnCountAtGate2Probe, before);
    assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge'], 'busy released after completion');
  }
  // Failure right before spawn: tamper during Gate 2 yields after early directories
  // (such as packages/bulk/d0) have already been enumerated in Phase 1.
  {
    const plainOpendir = fs.opendirSync;
    t.after(() => { fs.opendirSync = plainOpendir; });
    for (const [name, tamper] of [
      ['early nested file same-size edit with preserved mtime during gate 2 yield', f => {
        const target = f.at.packages + '/bulk/d0/f0.py', st = fs.statSync(target);
        fs.writeFileSync(target, 'X = 0');
        fs.utimesSync(target, st.atime, st.mtime);
      }],
      ['late file added to already-enumerated early dir during gate 2 yield', f => f.put(f.at.packages + '/bulk/d0/late.py', 'x')],
      ['late empty dir added to already-enumerated early dir during gate 2 yield', f => fs.mkdirSync(f.at.packages + '/bulk/d0/late-dir')],
      ['model same-size edit during gate 2 yields', f => f.put(f.at.model + '/tokenizer.json', 'Tokenizer')],
      ['interpreter/bin add during gate 2 yields', f => f.put(f.at.interpreter + '/bin/late', 'x')],
      ['python same-size edit during gate 2 yields', f => f.put(f.at.interpreter + '/bin/python3.12', 'Interpreter')],
      ['ancestor widening during gate 2 yields', f => fs.chmodSync(f.home, 0o777)]
    ]) {
      const f = await large(), made = { pixels: Buffer.alloc(3, 1), jpeg: Buffer.alloc(500, 7) };
      const before = started.length, earlyDir = f.at.packages + '/bulk/d0';
      let sawEarlyDirInGate2 = false, gate2 = false;
      const vlm = await f.open({
        still: async () => {
          gate2 = true;
          setImmediate(() => {
            assert.equal(sawEarlyDirInGate2, true, 'd0 already enumerated before yield: ' + name);
            tamper(f);
          });
          return { pixels: Buffer.from(made.pixels), jpeg: made.jpeg };
        }
      });
      fs.opendirSync = (dir, opts) => {
        if (gate2 && dir === earlyDir) sawEarlyDirInGate2 = true;
        return plainOpendir(dir, opts);
      };
      const outcome = await code(vlm.look({ frame: FRAME }));
      fs.opendirSync = plainOpendir;
      assert.deepEqual([outcome, started.length - before], ['failed', 0], name);
      assert.ok(made.jpeg.every(byte => byte === 0), 'jpeg wiped: ' + name);
    }
  }
  // Post-hash startup verification is strictly non-yielding and catches startup tamper.
  {
    const plainStream = fs.createReadStream;
    t.after(() => { fs.createReadStream = plainStream; });
    for (const [name, tamper] of [
      ['early nested file same-size edit during startup hashing', f => f.put(f.at.packages + '/bulk/d0/f0.py', 'X = 0')],
      ['file added to already-hashed dir during startup hashing', f => f.put(f.at.packages + '/bulk/d0/during-hash.py', 'x')]
    ]) {
      const f = await large();
      let tripped = false;
      fs.createReadStream = (file, opts) => {
        const stream = plainStream(file, opts);
        if (!tripped && String(file).endsWith('/bulk/d9/f99.py')) {
          tripped = true;
          tamper(f);
        }
        return stream;
      };
      await assert.rejects(f.open(), REFUSED, name);
      fs.createReadStream = plainStream;
      assert.equal(tripped, true, name);
    }
    // No event-loop turn occurs once post-hash final verification begins.
    const f = await large();
    let immediateRan = false, lastStreamEnded = false;
    fs.createReadStream = (file, opts) => {
      const stream = plainStream(file, opts);
      if (String(file).endsWith('/one/__init__.py')) {
        stream.once('end', () => {
          lastStreamEnded = true;
          setImmediate(() => { immediateRan = true; });
        });
      }
      return stream;
    };
    await f.open();
    fs.createReadStream = plainStream;
    assert.deepEqual([lastStreamEnded, immediateRan], [true, false], 'post-hash check finished without yielding');
  }
  // Excluded __pycache__ directory creation and removal work in library/packages,
  // while non-excluded dirs and parent dir identity/mode remain strictly enforced.
  {
    const f = await files(t);
    fs.rmSync(f.at.packages + '/one/__pycache__', { recursive: true, force: true });
    const pins = { ...f.pins, packages: await treeHash(f.at.packages) };
    const vlm = await f.open({}, pins);
    assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge']);
    await wait(5);
    // Create brand-new __pycache__ dirs (changing parent size/mtimeNs/ctimeNs).
    f.put(f.at.packages + '/one/__pycache__/mod.cpython-312.pyc', 'pyc-1');
    f.put(f.at.packages + '/__pycache__/root.pyc', 'pyc-2');
    f.put(f.at.interpreter + '/lib/python3.12/__pycache__/os.pyc', 'pyc-3');
    assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge'], 'creating __pycache__ dirs allowed');
    await wait(5);
    // Remove entire __pycache__ dirs (changing parent size/mtimeNs/ctimeNs again).
    fs.rmSync(f.at.packages + '/one/__pycache__', { recursive: true });
    fs.rmSync(f.at.packages + '/__pycache__', { recursive: true });
    fs.rmSync(f.at.interpreter + '/lib/python3.12/__pycache__', { recursive: true });
    assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge'], 'removing __pycache__ dirs allowed');
    // Non-excluded directories still reject __pycache__.
    for (const target of [f.at.model + '/__pycache__', f.at.interpreter + '/bin/__pycache__', f.at.interpreter + '/__pycache__']) {
      fs.mkdirSync(target);
      assert.equal(await code(vlm.look({ frame: FRAME })), 'failed', target);
      fs.rmdirSync(target);
      // A failed check kills the warm worker, and until it is gone a press is busy.
      await vlm.close();
    }
    // Parent directory identity and mode are still strictly enforced.
    const oneDir = f.at.packages + '/one';
    fs.chmodSync(oneDir, 0o777);
    assert.equal(await code(vlm.look({ frame: FRAME })), 'failed', 'parent mode widening');
    fs.chmodSync(oneDir, 0o755);
    const kept = f.home + '/one-kept';
    fs.renameSync(oneDir, kept);
    fs.mkdirSync(oneDir);
    fs.renameSync(kept + '/__init__.py', oneDir + '/__init__.py');
    assert.equal(await code(vlm.look({ frame: FRAME })), 'failed', 'parent dir swap');
  }
  // Wide single directory yields via streaming opendirSync (no readdirSync),
  // bounds check() calls, checks ancestors before traversal, and fails closed on growth.
  {
    const f = await files(t), wide = f.at.packages + '/wide';
    for (let i = 0; i < 320; i++) f.put(`${wide}/f${String(i).padStart(3, '0')}.py`, 'v = ' + i);
    const pins = { ...f.pins, packages: await treeHash(f.at.packages) };
    const vlm = await f.open({}, pins);
    const plainReaddir = fs.readdirSync, plainOpendir = fs.opendirSync;
    t.after(() => { fs.readdirSync = plainReaddir; fs.opendirSync = plainOpendir; });
    fs.readdirSync = () => { throw new Error('unbounded readdirSync should not be used per press'); };
    let wideYields = 0, wideOpen = false, done = false, checkCalls = 0;
    const pump = () => {
      if (done) return;
      if (wideOpen) wideYields++;
      setImmediate(pump);
    };
    fs.opendirSync = (dir, opts) => {
      const h = plainOpendir(dir, opts);
      if (dir !== wide) return h;
      wideOpen = true;
      const plainClose = h.closeSync.bind(h);
      h.closeSync = () => { wideOpen = false; return plainClose(); };
      return h;
    };
    setImmediate(pump);
    assert.deepEqual(await vlm.look({ frame: FRAME, check() { checkCalls++; } }), ['bridge']);
    done = true;
    fs.readdirSync = plainReaddir;
    fs.opendirSync = plainOpendir;
    assert.ok(wideYields >= 4, 'wide directory yielded across turns in both gates: ' + wideYields);
    assert.ok(checkCalls <= 10, 'auth check() stayed bounded instead of per-file: ' + checkCalls);

    // Oversized untrusted growth fails closed early and closes the opendir handle.
    for (let i = 0; i < 500; i++) f.put(`${wide}/extra-${i}.py`, 'x');
    let reads = 0, closes = 0;
    fs.opendirSync = (dir, opts) => {
      const h = plainOpendir(dir, opts);
      if (dir !== wide) return h;
      const plainRead = h.readSync.bind(h), plainClose = h.closeSync.bind(h);
      h.readSync = () => { reads++; return plainRead(); };
      h.closeSync = () => { closes++; return plainClose(); };
      return h;
    };
    assert.equal(await code(vlm.look({ frame: FRAME })), 'failed');
    fs.opendirSync = plainOpendir;
    assert.ok(reads < 400 && closes === 1, `stopped early (${reads} reads) and closed handle (${closes})`);
    // That failed check killed the warm worker. Until it is gone a press is busy.
    await vlm.close();

    // Changed ancestor stops before opening any runtime directory.
    let opens = 0;
    fs.chmodSync(f.home, 0o777);
    fs.opendirSync = (...args) => { opens++; return plainOpendir(...args); };
    assert.equal(await code(vlm.look({ frame: FRAME })), 'failed');
    fs.opendirSync = plainOpendir;
    assert.equal(opens, 0, 'did not traverse directories via changed ancestor');
  }
  // Cancel and revoke during async batched checks in Gate 1 and Gate 2, stopping early.
  {
    const f = await large();
    const plainLstat = fs.lstatSync;
    t.after(() => { fs.lstatSync = plainLstat; });
    for (const gate of [1, 2]) for (const kind of ['canceled', 'revoked']) {
      let stillCalls = 0, allowed = true, stats = 0;
      const made = { pixels: Buffer.alloc(3, 1), jpeg: Buffer.alloc(500, 7) }, ac = new AbortController();
      const trip = () => { if (kind === 'canceled') ac.abort(); else allowed = false; };
      const vlm = await f.open({
        still: async () => {
          stillCalls++;
          if (gate === 2) setImmediate(trip);
          return { pixels: Buffer.from(made.pixels), jpeg: made.jpeg };
        }
      });
      const before = started.length;
      fs.lstatSync = (...args) => { stats++; return plainLstat(...args); };
      if (gate === 1) setImmediate(trip);
      const outcome = await code(vlm.look({ frame: FRAME, signal: ac.signal, check() { if (!allowed) throw new Error('revoked'); } }));
      fs.lstatSync = plainLstat;
      assert.equal(outcome, kind, `gate ${gate} ${kind}`);
      assert.equal(stillCalls, gate === 1 ? 0 : 1);
      assert.equal(started.length, before);
      if (gate === 2) assert.ok(made.jpeg.every(byte => byte === 0));
      if (gate === 1) assert.ok(stats < 100, 'stopped early in Phase 1 without running final flat stat pass: ' + stats);
      assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge'], 'busy released after ' + kind);
    }
  }
  // Deadline expiry while the real membership check yields, in Gate 1 and Gate 2.
  {
    const f = await large(), { performance } = require('node:perf_hooks'), real = performance.now.bind(performance), plainOpendir = fs.opendirSync;
    let skew = 0;
    t.after(() => { delete performance.now; fs.opendirSync = plainOpendir; });
    for (const gate of [1, 2]) {
      let stillCalls = 0, opens = 0, opensWhenLate = -1;
      const made = { pixels: Buffer.alloc(3, 1), jpeg: Buffer.alloc(500, 7) };
      const late = () => setImmediate(() => { opensWhenLate = opens; skew = 30000; });
      const vlm = await f.open({ still: async () => { if (++stillCalls === 1 && gate === 2) { opens = 0; late(); } return { pixels: Buffer.from(made.pixels), jpeg: made.jpeg }; } });
      const before = started.length;
      skew = 0;
      performance.now = () => real() + skew;
      fs.opendirSync = (...args) => { opens++; return plainOpendir(...args); };
      if (gate === 1) late();
      const outcome = await code(vlm.look({ frame: FRAME }));
      fs.opendirSync = plainOpendir;
      delete performance.now;
      skew = 0;
      assert.deepEqual([outcome, stillCalls, started.length - before], ['late', gate - 1, 0], 'deadline during yielding check, gate ' + gate);
      assert.ok(opensWhenLate > 0, 'the check had begun and yielded: ' + opensWhenLate);
      if (gate === 2) assert.ok(made.jpeg.every(byte => byte === 0));
      assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge'], 'busy released after late, gate ' + gate);
    }
  }
  // Public createVlm: only a plain synchronous true counts. A pending, rejected or
  // resolved promise, or any other thenable, fails before the next turn, wipes the
  // picture and frees the slot. Nothing is awaited or invoked, nothing is unhandled.
  {
    const unhandled = [], onUnhandled = reason => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    t.after(() => process.off('unhandledRejection', onUnhandled));
    let invoked = 0;
    const thenable = then => ({ then(...args) { invoked++; return then(...args); } });
    for (const [name, bad] of [
      ['pending promise', () => new Promise(() => {})],
      ['rejected promise', () => Promise.reject(new Error('/secret/private/path'))],
      ['async rejection', async () => { throw new Error('/secret/async'); }],
      ['promise of true', () => Promise.resolve(true)],
      ['async true', async () => true],
      ['async false', async () => false],
      ['pending thenable', () => thenable(() => {})],
      ['thenable of true', () => thenable(resolve => resolve(true))],
      ['throwing then getter', () => ({ get then() { invoked++; throw new Error('/secret/then'); } })],
      ['callable thenable', () => Object.assign(() => true, { then: resolve => { invoked++; resolve(true); } })],
      ['promise with its own then', () => Object.assign(Promise.resolve(true), { then: resolve => { invoked++; resolve(true); } })],
      ['proxy of a promise', () => new Proxy(Promise.resolve(true), { get: () => { invoked++; return () => {}; }, getPrototypeOf: () => { invoked++; return Promise.prototype; } })],
      ['object', () => ({})], ['one', () => 1], ['string', () => 'true'], ['undefined', () => undefined]
    ]) for (const gate of [1, 2]) {
      let calls = 0, stillCalls = 0, startCalls = 0, turned = false;
      const made = { pixels: Buffer.alloc(3, 1), jpeg: Buffer.alloc(500, 7) };
      const vlm = createVlm({
        id: VERSION,
        still: async () => { stillCalls++; return { pixels: Buffer.from(made.pixels), jpeg: made.jpeg }; },
        start: () => { startCalls++; return runner(says(['bridge'])); },
        intact: () => (++calls === gate ? bad() : calls < gate)
      });
      setImmediate(() => { turned = true; });
      const outcome = await Promise.race([code(vlm.look({ frame: FRAME })), wait(1000).then(() => 'hung')]);
      assert.deepEqual([outcome, turned, stillCalls, startCalls], ['failed', false, gate - 1, 0], `${name}, gate ${gate}`);
      if (gate === 2) assert.ok(made.jpeg.every(byte => byte === 0), 'wiped: ' + name);
      assert.equal(await code(vlm.look({ frame: FRAME })), 'failed', 'slot freed: ' + name);
    }
    await wait(20);
    assert.deepEqual([unhandled.length, invoked], [0, 0]);
  }
  {
    // Unexpected fs.lstatSync error during real openVlm check is sanitized to 'failed'.
    const f = await files(t), vlm = await f.open(), plainLstat = fs.lstatSync;
    t.after(() => { fs.lstatSync = plainLstat; });
    fs.lstatSync = () => { throw new Error('EACCES: /secret/runtime/path'); };
    assert.equal(await code(vlm.look({ frame: FRAME })), 'failed');
    fs.lstatSync = plainLstat;
    assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge'], 'busy released after lstat error');
  }
});

// The warm worker meets the batched checks: whatever their yields bring, a
// late change, a revocation or close(), the worker that is still loaded is
// killed without being given the picture, and nothing new is started.
test('a warm worker gets nothing once a late change, a revocation or close() comes during the batched checks, and is killed', { skip: mac }, async t => {
  const log = path.join(folder(t), 'frames'), kids = [];
  const frames = () => { try { return fs.readFileSync(log, 'latin1').length; } catch (_) { return 0; } };
  instead = options => { const one = runner(`fs.appendFileSync(${JSON.stringify(log)}, 'x'); ${says(['bridge'])}`, options); kids.push(one); return one; };
  t.after(() => { instead = null; });
  async function large(over) {
    const f = await files(t);
    for (let i = 0; i < 220; i++) f.put(f.at.packages + `/bulk/d${i % 10}/f${i}.py`, 'x = ' + i);
    const pins = { ...f.pins, packages: await treeHash(f.at.packages) };
    const vlm = await openVlm({ ...f.at, still: f.still, ...over }, pins);
    t.after(() => vlm.close());
    return { f, vlm };
  }
  // Whatever happens next, at the first turn the checks after the redraw give.
  let next = null;
  const still = f => async () => { const made = await f.still(); const go = next; next = null; if (go) setImmediate(go); return made; };
  for (const kind of ['changed', 'revoked', 'closed']) {
    let revoked = false, f = null;
    const made = await large({ still: () => still(f)() });
    f = made.f;
    const vlm = made.vlm, check = () => { if (revoked) throw new Error('revoked'); };
    const before = started.length, sent = frames();
    assert.deepEqual(await vlm.look({ frame: FRAME, check }), ['bridge'], kind);
    assert.deepEqual([started.length - before, frames() - sent], [1, 1], kind);
    const warm = kids.at(-1);
    assert.equal(gone(warm.pid), false, 'warm: ' + kind);
    next = kind === 'changed' ? () => f.put(f.at.packages + '/bulk/d9/late.py', 'x')
      : kind === 'revoked' ? () => { revoked = true; } : () => vlm.close();
    assert.equal(await code(vlm.look({ frame: FRAME, check })), kind === 'changed' ? 'failed' : kind === 'revoked' ? 'revoked' : 'canceled', kind);
    await until(() => gone(warm.pid));
    assert.deepEqual([started.length - before, frames() - sent], [1, 1], 'nothing sent, nothing started: ' + kind);
    if (kind === 'changed') {
      // The change stays: no later press starts anything either.
      assert.equal(await code(vlm.look({ frame: FRAME, check })), 'failed');
      assert.equal(started.length - before, 1);
    }
  }
});

test('startup hashing binds every open fd and tree list to the inventoried tree', { skip: mac }, async t => {
  const plainStream = fs.createReadStream;
  t.after(() => { fs.createReadStream = plainStream; });
  // Swapping a strict ancestor after inventory creation to supply valid pinned
  // files and restoring the unverified original before checkSync must fail.
  for (const [name, trigger, corrupt] of [
    ['corrupt model file', '/model/model.safetensors', own => fs.writeFileSync(own + '/model/tokenizer.json', 'EVIL-FILE')],
    ['corrupt package file', '/packages/one/__init__.py', own => fs.writeFileSync(own + '/packages/one/__init__.py', 'evilpkg')],
    ['corrupt library symlink target', '/interpreter/lib/python3.12/os.py', own => {
      fs.writeFileSync(own + '/interpreter/lib/python3.12/other.py', 'library');
      fs.unlinkSync(own + '/interpreter/lib/python3.12/link.py');
      fs.symlinkSync('other.py', own + '/interpreter/lib/python3.12/link.py');
    }]
  ]) {
    const f = await files(t), base = folder(t), shared = base + '/shared', good = base + '/good', backup = base + '/backup';
    fs.mkdirSync(shared + '/own', { recursive: true });
    fs.mkdirSync(good + '/own', { recursive: true });
    const copy = dst => Object.fromEntries(Object.entries(f.at).map(([k, from]) => {
      const to = dst + '/own/' + k;
      fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
      return [k, to];
    }));
    const moved = copy(shared);
    copy(good);
    corrupt(shared + '/own');
    let swapped = false;
    const restore = () => {
      if (!swapped) return;
      swapped = false;
      fs.renameSync(shared, good);
      fs.renameSync(backup, shared);
    };
    fs.createReadStream = (file, opts) => {
      if (!swapped && String(file).endsWith(trigger)) {
        swapped = true;
        fs.renameSync(shared, backup);
        fs.renameSync(good, shared);
      }
      const stream = plainStream(file, opts);
      if (String(file).endsWith('/one/__init__.py')) stream.once('end', restore);
      return stream;
    };
    try {
      await assert.rejects(openVlm({ ...moved, still: f.still }, f.pins), REFUSED, name);
      assert.equal(swapped, true, name);
    } finally {
      fs.createReadStream = plainStream;
      restore();
    }
  }
  // In-place tamper mid-stream (after open passes, before end resolves) is caught by end fstatSync.
  {
    const f = await files(t);
    let tampered = false;
    fs.createReadStream = (file, opts) => {
      const stream = plainStream(file, opts);
      if (!tampered && String(file).endsWith('/model/tokenizer.json')) {
        stream.once('data', () => {
          tampered = true;
          const next = new Date(Date.now() + 5000);
          fs.utimesSync(file, next, next);
        });
      }
      return stream;
    };
    try {
      await assert.rejects(f.open(), REFUSED, 'mid-stream tamper caught at end fstatSync');
      assert.equal(tampered, true);
    } finally {
      fs.createReadStream = plainStream;
    }
  }
  // A descriptor that no longer matches is closed exactly once, by its own stream,
  // and never by hand. A stream that closes before its end fails, and does not hang.
  {
    const plainClose = fs.close, plainCloseSync = fs.closeSync;
    t.after(() => { fs.close = plainClose; fs.closeSync = plainCloseSync; });
    const later = file => { const next = new Date(Date.now() + 5000); fs.utimesSync(file, next, next); };
    for (const [name, trip] of [
      ['changed before open', (file, stream) => later(file)],
      ['changed before end', (file, stream) => stream.once('data', () => later(file))],
      ['closed before end', (file, stream) => stream.once('open', () => stream.destroy())]
    ]) {
      const f = await files(t), target = f.at.model + '/tokenizer.json', closes = [], errors = [];
      let fd = null;
      fs.close = (handle, done) => {
        if (handle === fd) closes.push('close');
        return plainClose(handle, error => { if (error && handle === fd) errors.push(error.code); if (typeof done === 'function') done(error); });
      };
      fs.closeSync = handle => {
        if (handle === fd) closes.push('closeSync');
        try { return plainCloseSync(handle); } catch (error) { if (handle === fd) errors.push(error.code); throw error; }
      };
      fs.createReadStream = (file, opts) => {
        if (String(file) !== target) return plainStream(file, opts);
        const stream = plainStream(file, opts);
        stream.once('open', handle => { fd = handle; });
        trip(file, stream);
        return stream;
      };
      try {
        const outcome = await Promise.race([f.open().then(() => 'opened', error => REFUSED.test(error.message) ? 'refused' : error.message), wait(2000).then(() => 'hung')]);
        await wait(20);
        assert.deepEqual([outcome, typeof fd, closes, errors], ['refused', 'number', ['close'], []], name);
      } finally {
        fs.createReadStream = plainStream;
        fs.close = plainClose;
        fs.closeSync = plainCloseSync;
      }
    }
  }
});

test('a small tree checked without yielding asks again who may ask right before its final stats', { skip: mac }, async t => {
  instead = options => runner(says(['bridge']), options);
  const plainOpendir = fs.opendirSync;
  t.after(() => { instead = null; fs.opendirSync = plainOpendir; });
  // packages/one is the last directory of the membership check.
  const f = await files(t), lastDir = f.at.packages + '/one';
  for (const gate of [1, 2]) for (const kind of ['revoked', 'canceled']) {
    let inGate2 = false, stillCalls = 0, allowed = true, tripped = false, turned = false;
    const ac = new AbortController(), made = { pixels: Buffer.alloc(3, 1), jpeg: Buffer.alloc(500, 7) };
    const vlm = await f.open({ still: async () => { stillCalls++; inGate2 = true; return { pixels: Buffer.from(made.pixels), jpeg: made.jpeg }; } });
    const before = started.length;
    fs.opendirSync = (dir, opts) => {
      if (!tripped && dir === lastDir && inGate2 === (gate === 2)) {
        tripped = true;
        if (kind === 'canceled') ac.abort(); else allowed = false;
      }
      return plainOpendir(dir, opts);
    };
    setImmediate(() => { turned = true; });
    const outcome = await code(vlm.look({ frame: FRAME, signal: ac.signal, check() { if (!allowed) throw new Error('revoked'); } }));
    fs.opendirSync = plainOpendir;
    assert.deepEqual([outcome, tripped, turned, stillCalls, started.length - before], [kind, true, false, gate - 1, 0], `gate ${gate} ${kind}`);
    if (gate === 2) assert.ok(made.jpeg.every(byte => byte === 0));
    assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge'], `busy released after gate ${gate} ${kind}`);
  }
});

test('final flat stat pass runs on look stack with no microtask gap before spawn and no duplicate small-tree stats', { skip: mac }, async t => {
  const plainLstat = fs.lstatSync;
  t.after(() => { instead = null; fs.lstatSync = plainLstat; });
  // Large yielding runtime (prepareAsync + finalize): a microtask queued during
  // the last lstatSync of finalize() must run AFTER spawn(), not before.
  {
    const f = await files(t);
    for (let i = 0; i < 220; i++) f.put(f.at.packages + `/bulk/d${i % 10}/f${i}.py`, 'x = ' + i);
    const pins = { ...f.pins, packages: await treeHash(f.at.packages) };
    const lastFile = f.at.packages + '/one/__init__.py';
    const order = [];
    let gate2 = false, queued = false;
    instead = options => { order.push('spawn'); return runner(says(['bridge']), options); };
    const vlm = await openVlm({ ...f.at, still: async () => { gate2 = true; return f.still(); } }, pins);
    fs.lstatSync = (file, opts) => {
      const info = plainLstat(file, opts);
      if (gate2 && !queued && file === lastFile) {
        queued = true;
        queueMicrotask(() => { order.push('microtask'); f.put(lastFile, 'mutated'); });
      }
      return info;
    };
    assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge']);
    fs.lstatSync = plainLstat;
    assert.equal(queued, true);
    assert.deepEqual(order, ['spawn', 'microtask']);
    assert.equal(await code(vlm.look({ frame: FRAME })), 'failed', 'mutation happened after spawn and blocks next press');
  }
  // Small tree (prepareSync + finalize): same zero-microtask guarantee and no duplicate file stats.
  {
    const f = await files(t), lastFile = f.at.packages + '/one/__init__.py', order = [];
    let gate2 = false, queued = false, fileStats = 0;
    instead = options => { order.push('spawn'); return runner(says(['bridge']), options); };
    const vlm = await f.open({ still: async () => { gate2 = true; return f.still(); } });
    fs.lstatSync = (file, opts) => {
      if (file === lastFile) {
        fileStats++;
        if (gate2 && !queued) {
          queued = true;
          queueMicrotask(() => order.push('microtask'));
        }
      }
      return plainLstat(file, opts);
    };
    assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge']);
    fs.lstatSync = plainLstat;
    assert.deepEqual(order, ['spawn', 'microtask']);
    assert.equal(fileStats, 2, 'exactly one lstat per gate on small tree (no duplicate final pass)');
  }
  // Public createVlm ignores any caller-supplied finalize option and enforces strict intact() === true.
  {
    let starts = 0;
    const vlm = createVlm({
      id: VERSION,
      still: async () => ({ pixels: Buffer.alloc(3), jpeg: Buffer.alloc(9) }),
      start: () => { starts++; return runner(says(['bridge'])); },
      intact: () => ['fake-stamps'],
      finalize: () => true
    });
    assert.deepEqual([await code(vlm.look({ frame: FRAME })), starts], ['failed', 0]);
  }
});

test('integrity verification does not depend on fs.watch or fs.watchFile', { skip: mac }, async t => {
  instead = options => runner(says(['bridge']), options);
  const plainWatch = fs.watch, plainWatchFile = fs.watchFile, plainPromisesWatch = fs.promises.watch;
  let watchCalls = 0;
  const unavailable = () => { watchCalls++; throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' }); };
  fs.watch = unavailable;
  fs.watchFile = unavailable;
  fs.promises.watch = unavailable;
  t.after(() => { instead = null; fs.watch = plainWatch; fs.watchFile = plainWatchFile; fs.promises.watch = plainPromisesWatch; });
  const f = await files(t), vlm = await f.open(), before = started.length;
  assert.deepEqual(await vlm.look({ frame: FRAME }), ['bridge']);
  await wait(5);
  f.put(f.at.packages + '/one/__init__.py', 'tampered');
  assert.deepEqual([await code(vlm.look({ frame: FRAME })), started.length - before, watchCalls], ['failed', 1, 0]);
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
  assert.doesNotMatch(text, /\bprint\(|sys\.std|logging|urllib|requests|pickle|subprocess|os\.system|(?<!\bmx\.)\beval\(|\bexec\(/);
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

test('late cancellation or revocation during parallel Wikidata after look() kills the warm worker immediately', async () => {
  for (const kind of ['abort', 'revoked']) {
    const m = analyzer(says(['bridge']));
    let release;
    const pendingLookup = new Promise(resolve => { release = resolve; });
    const slowWikidata = {
      live: false,
      async lookup({ signal, check }) {
        await new Promise((resolve, reject) => {
          const onAbort = () => reject(new Error('canceled'));
          if (signal.aborted) { onAbort(); return; }
          signal.addEventListener('abort', onAbort, { once: true });
          pendingLookup.then(() => { signal.removeEventListener('abort', onAbort); resolve(); });
        });
        check();
        return null;
      }
    };
    const service = serviceOf(m.vlm, { wikidata: slowWikidata });
    const ctrl = new AbortController();
    let allowed = true;
    const req = service.facts(parseRequest(facts({ consent: open(service), frame: JPEG })), ctrl.signal, () => { if (!allowed) throw new Error('revoked'); });
    // Wait until look() has spawned and finished on the warm worker, while Wikidata is still pending.
    await until(() => m.runs.length === 1);
    await wait(60);
    assert.equal(gone(m.runs[0].pid), false, 'worker is warm and idle while Wikidata is still running');
    if (kind === 'abort') ctrl.abort();
    else { allowed = false; release(); }
    assert.equal(await code(req), kind === 'abort' ? 'canceled' : 'revoked');
    await until(() => gone(m.runs[0].pid));
    release();
  }
});

test('with Wikidata a busy, title-only, declined or earlier request that ends cannot end another picture, its own can, and revocation ends all', async () => {
  const m = manual();
  let gate = null;
  const vlm = createVlm({ id: VERSION, intact: () => true, start: m.start, still: async () => { if (gate) await gate.promise; return drawn(); } });
  // The title is never found: each lookup waits until its request ends.
  const slow = { live: false, lookup: ({ signal }) => new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(new ProviderError('canceled')), { once: true }); }) };
  const service = serviceOf(vlm, { wikidata: slow });
  const requestOf = (consent = {}, frame = true) => parseRequest(facts({ consent: open(service, consent), ...(frame ? { frame: JPEG } : {}) }));
  const press = (request, name) => { const left = new AbortController(); return { left, answer: code(service.facts(request, left.signal, () => {}, undefined, Symbol(name))) }; };

  gate = deferred();
  const a = press(requestOf(), 'a');
  await flush();
  const others = [press(requestOf(), 'busy'), press(requestOf({ frame: false }, false), 'declined'), press(requestOf({}, false), 'missing')];
  await flush();
  others.forEach(one => one.left.abort());
  assert.deepEqual(await Promise.all(others.map(one => one.answer)), ['canceled', 'canceled', 'canceled']);
  service.invalidateIfOwned(Symbol('stale'));
  await flush();
  assert.deepEqual([m.kills, m.children.length], [[], 0], 'the picture of a is still drawn anew');
  gate.resolve();
  gate = null;
  await flush();
  m.children[0].answer();
  await flush();

  // a has its clue and waits for its title. Meanwhile b is let in.
  gate = deferred();
  const b = press(requestOf(), 'b');
  await flush();
  a.left.abort();
  assert.equal(await a.answer, 'canceled');
  assert.deepEqual(m.kills, [], 'a leaving late ends nothing of b, not even in its redraw');
  gate.resolve();
  gate = null;
  await flush();
  m.children[0].answer();
  await flush();
  assert.deepEqual([m.kills, m.children.length], [[], 1], 'b used the same warm worker');
  b.left.abort();
  assert.equal(await b.answer, 'canceled');
  assert.deepEqual(m.kills, ['SIGKILL'], 'b leaving while its title is asked for ends its own worker');
  m.children[0].reap();

  // Revoked, other settings or shutdown: for whoever it is.
  gate = deferred();
  const c = press(requestOf(), 'c');
  await flush();
  service.invalidate();
  gate.resolve();
  assert.equal(await c.answer, 'canceled');
  await service.close();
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
    // Second press reuses the warm worker.
    assert.deepEqual([(await press().answer).reply.clues, m.runs.length], [[{ id: 'bridge', from: 'vision' }], 1]);
    // What was permitted for Apple Vision, by name of the service or in the request.
    assert.equal((await press({ binding: INSTANCE + (mode === 'web' ? ':wikidata' : '') + ':vision' }).answer).reason, 'changed');
    const stale = await press({}, { ...(mode === 'web' ? open(service) : own(service)), disclosure: INSTANCE + (mode === 'web' ? ':wikidata' : '') + ':vision' }).answer;
    assert.deepEqual([stale.reply.clues, m.runs.length], [[], 1]);
    // Drop the warm worker so the next press spawns a hanging stand-in.
    await m.vlm.close();
    assert.equal(gone(m.runs[0].pid), true);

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

test('over TLS a ninth pairing that removes the oldest player kills the warm worker before it answers, a stranger does not, and a revocation from elsewhere does while idle', async t => {
  const home = folder(t), store = config.open(home);
  fs.writeFileSync(home + '/cert.pem', LEAF.cert);
  fs.writeFileSync(home + '/key.pem', LEAF.key, { mode: 0o600 });
  store.init({ host: '127.0.0.1', port: 8765, name: NAME, cert: home + '/cert.pem', key: home + '/key.pem' });
  const tokens = Array.from({ length: 8 }, () => store.addClient()), m = analyzer(says(['bridge'])), service = serviceOf(m.vlm), pairing = createPairing();
  // Which kills come from a pairing itself, in the same turn, and which later.
  const plainAdd = store.addClient, plainInvalidate = service.invalidate, by = [];
  let pairingNow = false;
  store.addClient = () => { pairingNow = true; setImmediate(() => { pairingNow = false; }); return plainAdd(); };
  service.invalidate = () => { by.push(pairingNow ? 'pairing' : 'later'); plainInvalidate(); };
  const server = createServer({ host: '127.0.0.1', port: 0, name: NAME, tls: LEAF, store, service, pairing }), { port } = await server.listen(), client = create(loopback());
  t.after(() => server.close());
  let n = 0;
  const send = (action, payload = {}) => new Promise(resolve => client.handle({ sender: 'io.github.ftanborn.velvo', isSubscription: true, uniqueToken: 'p' + ++n, respond: resolve,
    payload: { action, host: ADDRESS, port, name: NAME, ca: CA.base64, body: { v: 1 }, ...payload } }));
  const body = () => facts({ work: work(), consent: own(service), frame: 'data:image/jpeg;base64,' + FRAME });
  const press = token => send('facts', { token, binding: service.binding, body: body() });
  assert.deepEqual((await press(tokens[7])).reply.clues, [{ id: 'bridge', from: 'vision' }]);

  for (const token of ['X'.repeat(43), 'Y'.repeat(43)]) {
    assert.equal((await send('status', { token })).reason, 'unauthorized');
    assert.equal((await send('facts', { token, binding: service.binding, body: body() })).reason, 'unauthorized');
  }
  await wait(400);
  assert.deepEqual([by, gone(m.runs[0].pid), m.runs[0].killed], [[], false, false], 'strangers end nothing, also not by the poll');

  const paired = await send('pair', { body: { v: 1, code: pairing.start() } });
  assert.ok(paired.returnValue);
  assert.deepEqual([by[0], m.runs[0].killed], ['pairing', true], 'the ninth pairing itself kills it');
  await until(() => gone(m.runs[0].pid));
  assert.equal((await send('status', { token: tokens[0] })).reason, 'unauthorized', 'the oldest was removed');
  assert.deepEqual([(await press(tokens[7])).reply.clues.length, m.runs.length], [1, 2], 'the others go on with a new worker');

  by.length = 0;
  store.revoke(store.clientOf(tokens[1]));
  await until(() => gone(m.runs[1].pid));
  assert.equal(by[0], 'later');
  assert.deepEqual([(await press(tokens[7])).reply.clues.length, m.runs.length], [1, 3]);
});

test('over TLS a player that hangs up while its answer is on the way ends its own warm worker, never that of a newer press, and a delivered answer keeps it', async t => {
  const home = folder(t), store = config.open(home);
  fs.writeFileSync(home + '/cert.pem', LEAF.cert);
  fs.writeFileSync(home + '/key.pem', LEAF.key, { mode: 0o600 });
  store.init({ host: '127.0.0.1', port: 8765, name: NAME, cert: home + '/cert.pem', key: home + '/key.pem' });
  const m = manual(), vlm = createVlm({ id: VERSION, intact: () => true, start: m.start, still: async () => drawn() }), service = serviceOf(vlm);
  // An answer too long to be delivered to a player that reads none of it.
  const plainFacts = service.facts, given = [];
  let pad = 0;
  service.facts = async (...args) => { const answer = await plainFacts(...args); given.push(args[4]); return pad ? { ...answer, padding: 'x'.repeat(pad) } : answer; };
  const server = createServer({ host: '127.0.0.1', port: 0, name: NAME, tls: LEAF, store, service, pairing: createPairing() }), { port } = await server.listen(), client = create(loopback()), token = store.addClient();
  t.after(() => server.close());
  const body = () => facts({ work: work(), consent: own(service), frame: 'data:image/jpeg;base64,' + FRAME });
  let n = 0;
  const press = () => new Promise(resolve => client.handle({ sender: 'io.github.ftanborn.velvo', isSubscription: true, uniqueToken: 'd' + ++n, respond: resolve,
    payload: { action: 'facts', host: ADDRESS, port, name: NAME, ca: CA.base64, token, binding: service.binding, body: body() } }));
  const unread = () => {
    const text = JSON.stringify(body()), socket = tls.connect({ host: '127.0.0.1', port, servername: NAME, ca: CA.cert });
    socket.on('error', () => {});
    socket.write(`POST /v1/facts HTTP/1.1\r\nHost: ${NAME}:${port}\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nX-Scene-Binding: ${service.binding}\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
    return socket;
  };
  const sent = (child, count) => until(() => m.children.length > child && m.children[child].stdin.sent.length === count);

  // Its own: the worker that looked at its picture ends when it hangs up.
  pad = 32 * 1024 * 1024;
  const first = unread();
  await sent(0, 1);
  m.children[0].answer();
  await until(() => given.length === 1);
  await wait(100);
  assert.deepEqual(m.kills, [], 'warm while its answer is on the way');
  first.destroy();
  await until(() => m.kills.length === 1);
  m.children[0].reap();

  // A newer press holds the worker when an earlier one hangs up.
  const second = unread();
  await sent(1, 1);
  m.children[1].answer();
  await until(() => given.length === 2);
  pad = 0;
  const newer = press();
  await sent(1, 2);
  second.destroy();
  await wait(150);
  assert.equal(m.kills.length, 1, 'the earlier one ends nothing of the newer one');
  m.children[1].answer();
  assert.deepEqual((await newer).reply.clues, [{ id: 'bridge', from: 'vision' }]);
  assert.notEqual(given[2], given[1]);

  // Delivered: the next press uses the same warm worker.
  await wait(50);
  const next = press();
  await sent(1, 3);
  m.children[1].answer();
  assert.deepEqual((await next).reply.clues, [{ id: 'bridge', from: 'vision' }]);
  assert.deepEqual([m.children.length, m.kills.length], [2, 1]);
  const closing = vlm.close();
  m.children[1].reap();
  await closing;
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
