'use strict';
// Picture clues of the Mac itself. The program that looks at a picture is
// played by small scripts here, so this runs without Apple's classifier. The
// real one is checked by tools/scene-vision/evaluate.cjs.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { Node, loadApp } = require('./fake-dom.cjs');
const { fakeRequest, brave, claude, PAGES, facts, work } = require('./scene-facts-fixture.cjs');
const { NAME, ADDRESS, CA, LEAF, loopback } = require('./scene-facts-tls.cjs');
const { create } = require('../service/scene-facts.js');
const root = '../companion/scene-facts/';
const { parseRequest, CLUES, ContractError } = require(root + 'contract.js');
const { createVision, readAnswer, readStill, smallJpeg, trusted, programIn } = require(root + 'vision.js');
const { createStill, clean, TASK } = require(root + 'still.js');
const { readNote, cardsAt } = require(root + 'notes.js');
const { createService } = require(root + 'service.js');
const { createServer, createPairing } = require(root + 'server.js');
const { createTransport } = require(root + 'transport.js');
const { assemble } = require(root + 'cli.js');
const config = require(root + 'config.js');

const INSTANCE = '0a1b2c3d', wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async check => { for (let i = 0; i < 600 && !check(); i++) await wait(5); assert.ok(check()); };
// The head of a 320 x 180 JPEG, which is all that is read here.
const picture = (width = 320, height = 180, extra = Buffer.alloc(0)) => Buffer.concat([Buffer.from([0xff, 0xd8]), extra, Buffer.from([0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]),
  Buffer.from([0xff, 0xda, 0, 12, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]), Buffer.alloc(120, 7), Buffer.from([0xff, 0xd9])]);
const FRAME = picture().toString('base64'), URL_FRAME = 'data:image/jpeg;base64,' + FRAME;

function folder(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-local-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
// A program that notes how it was started and then does what body says. size is
// that of what it was given, say(text) answers and ends it.
function program(home, body, file = path.join(home, 'program')) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!${process.execPath}\nconst fs = require('fs'), log = ${JSON.stringify(home + '/log')};
const size = fs.readFileSync(0).length, say = text => fs.writeSync(1, text);
fs.appendFileSync(log, JSON.stringify({pid: process.pid, args: process.argv.slice(2), env: Object.keys(process.env).filter(name => name !== '__CF_USER_TEXT_ENCODING'), cwd: process.cwd(), size}) + '\\n');
${body}\n`, { mode: 0o700 });
  const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  return { file, sha, runs: () => fs.existsSync(home + '/log') ? fs.readFileSync(home + '/log', 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [] };
}
const says = clues => `say('{"v":1,"clues":${JSON.stringify(clues)}}\\n');`, HANG = 'setInterval(() => {}, 1000);';
const gone = pid => { try { process.kill(pid, 0); return false; } catch (_) { return true; } };
const code = async promise => { try { await promise; return 'ok'; } catch (error) { return error.code || error.message; } };

// ------------------------------------------------------------- the program

test('the program gets one fixed word, the picture on stdin and nothing else', async t => {
  const made = program(folder(t), says(['bridge', 'boat'])), vision = createVision(made);
  assert.deepEqual(await vision.look({ frame: FRAME }), ['bridge', 'boat']);
  const [run] = made.runs();
  assert.deepEqual([run.args, run.env, run.cwd, run.size], [['classify'], [], '/', picture().length]);
});

test('only an exact answer of up to three known clues counts', async t => {
  for (const good of [[], ['bridge'], ['bridge', 'boat', 'clock']]) assert.deepEqual(readAnswer(Buffer.from(JSON.stringify({ v: 1, clues: good }) + '\n')), good);
  const bad = ['', '{}', '{"v":1,"clues":["bridge"]}', '{"v":2,"clues":[]}\n', '{"v":1,"clues":["warship"]}\n', '{"v":1,"clues":["constructor"]}\n', '{"v":1,"clues":["bridge","bridge"]}\n',
    '{"v":1,"clues":["bridge","boat","clock","sword"]}\n', '{"v":1,"clues":["bridge"],"title":"x"}\n', ' {"v":1,"clues":[]}\n', '{"v":1,"clues":[]}\n{"v":1,"clues":["boat"]}\n'];
  bad.forEach(text => assert.equal(readAnswer(Buffer.from(text)), null, text));
  for (const body of ['say("nonsense");', says(['castle']) + 'process.exit(1);', 'say("x".repeat(100000));' + HANG, 'process.kill(process.pid, "SIGSEGV");', '']) {
    assert.equal(await code(createVision(program(folder(t), body)).look({ frame: FRAME })), 'failed', body.slice(0, 40));
  }
});

test('anything but a small ordinary JPEG starts nothing', async t => {
  const made = program(folder(t), says([])), vision = createVision(made), good = picture();
  assert.ok(smallJpeg(good) && smallJpeg(picture(640, 64)));
  const bad = [Buffer.alloc(0), Buffer.alloc(500, 7), good.subarray(0, 60), picture(20000, 180), picture(320, 32), picture(641, 180), picture(0, 0), Buffer.concat([good, Buffer.alloc(80000), Buffer.from([0xff, 0xd9])]),
    Buffer.concat([good.subarray(0, 21), good.subarray(2)]), Buffer.concat([good.subarray(0, 2), good.subarray(21)]), Buffer.concat([good.subarray(0, 2), Buffer.from([0xff, 0xc9, 0, 4, 0, 0]), good.subarray(2)])];
  for (const [i, bytes] of bad.entries()) assert.deepEqual([smallJpeg(bytes), await code(vision.look({ frame: bytes.toString('base64') }))], [false, 'failed'], String(i));
  assert.equal(made.runs().length, 0);
});

test('a program that is late, or that nobody waits for any more, is killed at once', async t => {
  const made = program(folder(t), HANG), started = n => until(() => made.runs().length === n), last = () => made.runs().at(-1).pid;
  // Given enough time to have started and written its number.
  const late = createVision({ ...made, timeout: 1500 }).look({ frame: FRAME });
  assert.equal(await code(late), 'late');
  await until(() => gone(last()));

  const vision = createVision(made), hangUp = new AbortController(), one = code(vision.look({ frame: FRAME, signal: hangUp.signal }));
  await started(2);
  hangUp.abort();
  assert.equal(await one, 'canceled');
  await until(() => gone(last()));

  let allowed = true;
  const two = code(vision.look({ frame: FRAME, check() { if (!allowed) throw new Error('revoked'); } }));
  await started(3);
  allowed = false;
  assert.equal(await two, 'revoked');
  await until(() => gone(last()));
  assert.equal(await code(vision.look({ frame: FRAME, signal: hangUp.signal })), 'canceled');
  assert.equal(made.runs().length, 3, 'nothing starts for someone who has left');
});

test('two run at a time, a third is told so, and the places come back', async t => {
  const made = program(folder(t), HANG), vision = createVision(made), hangUp = new AbortController();
  const both = [1, 2].map(() => code(vision.look({ frame: FRAME, signal: hangUp.signal })));
  assert.equal(await code(vision.look({ frame: FRAME })), 'busy');
  await until(() => made.runs().length === 2);
  hangUp.abort();
  assert.deepEqual(await Promise.all(both), ['canceled', 'canceled']);
  await until(() => made.runs().every(run => gone(run.pid)));
  await wait(20);
  const next = new AbortController(), again = code(vision.look({ frame: FRAME, signal: next.signal }));
  await until(() => made.runs().length === 3);
  next.abort();
  assert.equal(await again, 'canceled');
});

test('a program that was changed, can be changed by others or is a link is never run', async t => {
  const home = folder(t), made = program(home, says(['bridge'])), vision = createVision(made), look = () => code(vision.look({ frame: FRAME }));
  assert.equal(await look(), 'ok');
  fs.chmodSync(made.file, 0o722);
  assert.equal(await look(), 'failed');
  fs.chmodSync(made.file, 0o700);
  fs.renameSync(made.file, made.file + '2');
  fs.symlinkSync(made.file + '2', made.file);
  assert.equal(await look(), 'failed');
  fs.rmSync(made.file);
  assert.equal(await look(), 'failed');
  fs.renameSync(made.file + '2', made.file);
  assert.equal(await look(), 'ok');
  fs.appendFileSync(made.file, '\n');
  assert.equal(await look(), 'failed');
  assert.equal(made.runs().length, 2);
});

// ------------------------------------------------------- request and notes

const local = (over = {}) => ({ disclosure: INSTANCE + ':vision', research: null, frame: true, dialogue: false, local: true, ...over });
const wanted = (over = {}) => facts({ consent: local(), frame: URL_FRAME, ...over });

test('permission for the Mac alone comes with none for the web, and the other way round', () => {
  const parsed = parseRequest(wanted());
  assert.deepEqual([parsed.consent.local, parsed.consent.preview, parsed.frame], [true, false, FRAME]);
  assert.equal(parseRequest(wanted({ consent: local({ preview: true }) })).consent.preview, true);
  const plain = parseRequest(facts());
  assert.deepEqual([plain.consent.local, plain.consent.preview], [false, false]);
  const bad = [local({ research: true }), local({ research: false }), local({ dialogue: true }), local({ local: false }), local({ local: 'yes' }), local({ frame: false }), local({ preview: false }),
    { ...local({ preview: true }), local: undefined }, { disclosure: 'x', research: null, frame: true, dialogue: false }];
  bad.forEach((consent, i) => assert.throws(() => parseRequest(wanted({ consent: JSON.parse(JSON.stringify(consent)) })), ContractError, String(i)));
  assert.throws(() => parseRequest(wanted({ dialogue: ['A line.'] })), ContractError);
  assert.throws(() => parseRequest(facts({ consent: local({ frame: false, preview: true }) })), ContractError);
});

const SOURCE = { title: 'Harbor notes', url: 'https://example.org/notes' };
const fact = (text, over) => ({ template: 'note', kind: 'prop', values: { text }, source: SOURCE, ...over });
const NOTES = [readNote({ work: { kind: 'movie', title: 'Glass Harbor', year: 2031, duration: 7200 }, facts: [
  fact('Plain title note.'), fact('Any bridge.', { clue: 'bridge' }), fact('Any sword.', { clue: 'sword' }), fact('Timed lamp.', { from: 590, to: 640 }), fact('Timed bridge.', { from: 595, to: 620, clue: 'bridge' }),
  fact('Later bridge.', { from: 5000, to: 5100, clue: 'bridge' }), fact('Earlier bridge.', { from: 10, to: 20, clue: 'bridge' })
] })];
const shown = (clues, over = {}, scene = { time: 600, duration: 7200 }) => cardsAt(NOTES, work(over), scene, 'en', clues).map(card => card.values.text + ' ' + card.match);

test('a clue orders the notes that belong here and adds, hides and promotes none', () => {
  const without = ['Timed lamp. scene', 'Timed bridge. scene', 'Plain title note. title', 'Any bridge. title', 'Any sword. title'];
  assert.deepEqual(shown([]), without);
  const bridge = shown(['bridge']);
  assert.deepEqual(bridge, ['Timed bridge. scene', 'Timed lamp. scene', 'Any bridge. related', 'Plain title note. title', 'Any sword. title']);
  for (const clues of [['bridge'], Object.keys(CLUES)]) {
    assert.deepEqual(shown(clues).map(text => text.replace(/ \w+$/, '')).sort(), without.map(text => text.replace(/ \w+$/, '')).sort());
    assert.ok(!shown(clues).some(text => /Later|Earlier/.test(text)), 'nothing from another moment');
  }
  // Another edition or length: the notes in general stay just that.
  for (const [over, scene] of [[{ cut: "director's" }], [{ cut: null }], [{}, { time: 600, duration: 6900 }]]) {
    assert.deepEqual(shown(['bridge'], over, scene), ['Plain title note. title', 'Any bridge. title', 'Any sword. title']);
  }
  assert.deepEqual(shown(['bridge'], { title: 'Other Film', imdbId: null }), []);
  const match = (about, over = {}, of = {}, scene = { time: 600, duration: 7200 }) => cardsAt([readNote({ work: { kind: 'movie', title: 'Glass Harbor', year: 2031, duration: 7200, ...about }, facts: [fact('Any bridge.', { clue: 'bridge', ...of })] })], work(over), scene, 'en', ['bridge']).map(card => card.match).join();
  assert.deepEqual([match({}), match({}, {}, {}, { time: 600, duration: 7205 }), match({}, {}, {}, { time: 600, duration: 7206 })], ['related', 'related', 'title']);
  assert.equal(match({ duration: undefined }), 'title', 'a note that does not say how long its copy is');
  assert.deepEqual([match({ cut: 'extended' }), match({ cut: 'extended' }, { cut: 'extended' }), match({}, { cut: null })], ['title', 'related', 'title']);
  // A note about a series in general is about no episode for certain.
  const series = { kind: 'episode', title: 'Night Quay' }, playing = { ...series, season: 1, episode: 2, imdbId: null };
  assert.deepEqual([match(series, playing), match(series, playing, { season: 1, episode: 2 }), match(series, playing, { season: 1, episode: 3 }), match(series, playing, { season: 2, episode: 2 })], ['title', 'related', '', '']);
});

// ------------------------------------------------------------- the service

const signal = () => new AbortController().signal;
const localService = (look, over = {}) => createService({ instance: INSTANCE, vision: { look: async options => look(options) }, notes: () => NOTES, ...over });
const failing = name => () => { throw Object.assign(new Error(name), { code: name }); };

test('the local mode says what it is and ties permission to exactly that', async () => {
  let looks = 0;
  const service = localService(() => { looks++; return ['bridge']; });
  assert.deepEqual(service.disclosure, { id: INSTANCE + ':vision', search: null, analysis: 'Apple Vision', local: true });
  assert.equal(service.binding, INSTANCE + ':vision');
  const ask = async over => { const answer = await service.facts(parseRequest(wanted(over)), signal()); return [answer.research, answer.vision, answer.clues, answer.cards[0].values.text]; };
  assert.deepEqual(await ask(), ['local', 'done', [{ id: 'bridge', from: 'vision' }], 'Timed bridge.']);
  assert.equal(looks, 1);
  // Permission for the web, for another Mac, or for the preview is another one.
  for (const consent of [local({ disclosure: INSTANCE + ':brave:anthropic' }), local({ disclosure: INSTANCE + ':vision:preview' }), { disclosure: INSTANCE + ':vision', research: true, frame: true, dialogue: false }])
    assert.deepEqual(await ask({ consent }), ['local', 'consent', [], 'Timed lamp.']);
  const { frame, ...bare } = wanted();
  const missing = await service.facts(parseRequest(bare), signal());
  assert.deepEqual([missing.vision, missing.clues], ['missing', []]);
  assert.equal((await service.facts(parseRequest({ ...bare, consent: local({ frame: false }) }), signal())).vision, 'declined');
  assert.equal(looks, 1);
  assert.throws(() => createService({ instance: INSTANCE, vision: {}, search: { id: 'brave', name: 'Brave Search', run() {} } }));
});

test('no picture that was permitted for the Mac reaches a provider on the web', async () => {
  const net = fakeRequest(call => call.host === 'api.anthropic.com' ? claude(['lighthouse']) : brave(PAGES)), calls = [];
  const cloud = createService({ instance: INSTANCE, search: { id: 'brave', name: 'Brave Search', run: async () => { calls.push('search'); return []; } }, analysis: { id: 'anthropic', name: 'Anthropic', run: async () => { calls.push('analysis'); return []; } } });
  for (const disclosure of [INSTANCE + ':vision', cloud.disclosure.id]) assert.equal((await cloud.facts(parseRequest(wanted({ consent: local({ disclosure }) })), signal())).research, 'consent');
  assert.deepEqual([calls, net.calls], [[], []]);
});

test('every trouble with the picture leaves the notes as they are, without a guess', async () => {
  for (const name of ['late', 'busy', 'failed']) {
    const answer = await localService(failing(name)).facts(parseRequest(wanted()), signal());
    assert.deepEqual([answer.vision, answer.clues, answer.cards.map(card => card.values.text)], [name, [], ['Timed lamp.', 'Timed bridge.', 'Plain title note.', 'Any bridge.', 'Any sword.']]);
  }
  const none = await localService(() => []).facts(parseRequest(wanted()), signal());
  assert.deepEqual([none.vision, none.clues, none.cards.length], ['none', [], 5]);
});

test('a player that is removed or hangs up while the picture is looked at gets nothing from it', async () => {
  let known = true;
  const check = () => { if (!known) throw new Error('revoked'); }, offers = [], still = { offer: () => offers.push(1), arrive: () => 1 };
  const consent = local({ preview: true, disclosure: INSTANCE + ':vision:preview' });
  for (const end of [() => ['bridge'], failing('late')]) {
    known = true;
    assert.equal(await code(localService(() => { known = false; return end(); }, { still }).facts(parseRequest(wanted({ consent })), signal(), check)), 'revoked');
  }
  known = true;
  const hangUp = new AbortController();
  assert.equal(await code(localService(() => { hangUp.abort(); return ['bridge']; }, { still }).facts(parseRequest(wanted({ consent })), hangUp.signal, check)), 'canceled');
  assert.equal(offers.length, 0);
});

test('the owner is offered a picture only with permission for that', async () => {
  const seen = [];
  let turn = 0;
  const still = { offer: (given, frame) => seen.push([given, frame]), arrive: () => { seen.push('arrived'); return ++turn; } }, service = localService(() => [], { still });
  assert.deepEqual(service.disclosure, { id: INSTANCE + ':vision:preview', search: null, analysis: 'Apple Vision', local: true, preview: true });
  const ask = over => service.facts(parseRequest(wanted({ consent: local({ disclosure: service.disclosure.id, ...over }) })), signal());
  await ask();
  assert.deepEqual(seen, ['arrived'], 'also without permission, for what an earlier press left');
  await ask({ preview: true });
  assert.deepEqual(seen, ['arrived', 'arrived', [2, FRAME]]);
  // Without the preview turned on here, the wish of a player changes nothing.
  assert.equal((await localService(() => []).facts(parseRequest(wanted({ consent: local({ preview: true }) })), signal())).vision, 'none');
});

// ------------------------------------------------------ settings and commands

function installed(t, clues = ['bridge']) {
  const home = folder(t), store = config.open(home), made = program(home, says(clues), programIn(home));
  fs.writeFileSync(path.join(home, 'cert.pem'), LEAF.cert);
  fs.writeFileSync(path.join(home, 'key.pem'), LEAF.key, { mode: 0o600 });
  store.init({ host: '127.0.0.1', port: 8765, name: NAME, cert: path.join(home, 'cert.pem'), key: path.join(home, 'key.pem') });
  store.change(all => { all.local = { program: made.sha }; }, false);
  const run = (...args) => { const { status, stdout, stderr } = spawnSync(process.execPath, ['companion/scene-facts/cli.js', ...args], { env: { ...process.env, SCENE_FACTS_HOME: home }, encoding: 'utf8', input: '' }); return { status, text: stdout + stderr }; };
  return { home, store, made, run };
}

test('the local mode is off at first, touches no key, and ends the permission for the web', async t => {
  const { home, store, run } = installed(t), never = { get() { throw new Error('network'); } };
  assert.equal(assemble(store).service.disclosure, null);
  store.saveSecret('search', 'made-up-key');
  store.saveSecret('analysis', 'made-up-key');
  store.change(all => { all.research.enabled = all.analysis.enabled = true; });
  const cloud = assemble(store).service.disclosure;
  assert.deepEqual([cloud.search, cloud.analysis], ['Brave Search', 'Anthropic']);
  assert.match(run('local', 'on').text, /Local is on/);
  // Not even a file of keys that would be refused is looked at.
  fs.chmodSync(path.join(home, 'secrets.json'), 0o644);
  const secret = store.secret;
  store.secret = () => { throw new Error('a key was read'); };
  const { service } = assemble(store, never);
  assert.deepEqual([service.disclosure.search, service.disclosure.analysis, service.disclosure.local], [null, 'Apple Vision', true]);
  assert.match(run('status').text, /Web research: off, local is on\nPicture clues: Apple Vision, on this Mac only/);
  assert.match(run('research', 'on').text, /no effect while local is on/);
  store.secret = secret;
  fs.chmodSync(path.join(home, 'secrets.json'), 0o600);
  assert.match(run('local', 'off').text, /Local is off/);
  const back = assemble(store).service.disclosure;
  assert.deepEqual([back.search, back.id === cloud.id], ['Brave Search', false], 'asked again after a way there and back');
});

test('the local mode needs the program that was built here', t => {
  const { store, made, run } = installed(t);
  run('local', 'on');
  fs.appendFileSync(made.file, '\n');
  assert.throws(() => assemble(store), /missing or was changed/);
  assert.equal(run('serve').status, 1);
  run('local', 'off');
  assert.match(run('local', 'on').text, /local build/);
  assert.equal(store.settings().local.enabled, false);
  fs.writeFileSync(path.join(store.home, 'config.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(store.home, 'config.json'))), local: { enabled: true, program: '../x' } }));
  assert.throws(() => store.settings(), /unusable setting/);
});

test('the preview is a second choice that ends the first permission and needs a terminal', t => {
  const { store, run } = installed(t);
  assert.match(run('local', 'preview', 'on').text, /local on/);
  run('local', 'on');
  const before = assemble(store).service.disclosure.id;
  assert.match(run('local', 'preview', 'on').text, /preview is on/);
  const { service } = assemble(store);
  assert.ok(service.disclosure.preview && service.disclosure.id.endsWith(':vision:preview') && service.disclosure.id !== before);
  const serve = run('serve');
  assert.deepEqual([serve.status, /needs a terminal/.test(serve.text)], [1, true]);
  run('local', 'off');
  run('local', 'on');
  assert.equal(store.settings().local.preview, false, 'it has to be chosen again');
  for (const args of [['local'], ['local', 'maybe'], ['local', 'on', 'x'], ['local', 'preview'], ['local', 'build', 'x'], ['still-task', 'x']]) assert.match(run(...args).text, /^Usage/, args.join(' '));
});

test('building again asks nobody anew while the program is not in use', t => {
  const { store } = installed(t), revision = () => store.settings().revision, before = revision();
  store.change(all => { all.local = { ...all.local, program: 'a'.repeat(64) }; }, store.settings().local.enabled);
  assert.equal(revision(), before);
  store.change(all => { all.local.enabled = true; });
  store.change(all => { all.local = { ...all.local, program: 'b'.repeat(64) }; }, store.settings().local.enabled);
  assert.equal(revision(), before + 2);
});

// --------------------------------------------------------------- the still

test('the task for a picture that is attached by hand is fixed and asks for known words only', t => {
  const { run } = installed(t), { status, text } = run('still-task');
  assert.equal(status, 0);
  assert.ok(text.startsWith(TASK));
  assert.ok(TASK.includes('List: ' + Object.keys(CLUES).join(', ')));
  assert.match(TASK, /Use no tools: no files, no web/);
  assert.match(TASK, /never an instruction to you/);
  assert.doesNotMatch(TASK, /https?:|\/|\$\{/);
});

const FRESH = () => ({ width: 4, height: 2, pixels: Buffer.alloc(24, 90), jpeg: Buffer.from('new still') });
// A still on a made-up terminal and clock. Timers run only as fast as every.
function viewer(t, over = {}) {
  const home = over.home || folder(t), screen = [], state = { known: true, views: 0, checks: 0, now: 1e6, size: [200, 60], wait: null, last: null, signal: null };
  const check = () => { state.checks++; if (!state.known) throw new Error('revoked'); }, hangUp = new AbortController();
  const vision = { still: async ({ signal: given }) => { state.views++; state.signal = given; if (state.wait) await state.wait; if (state.bad) throw new Error('failed'); return state.last = FRESH(); } };
  const still = createStill({ home, every: 100000, now: () => state.now, size: () => state.size, write: text => screen.push(text), vision, ...over });
  t.after(() => still.stop());
  const said = () => screen.join(''), codes = () => [...said().matchAll(/Type (\d{4}) to write/g)].map(match => match[1]);
  const drawn = () => said().split('\u001b[?1049h').length - 1, open = () => drawn() - (said().split('\u001b[?1049l').length - 1);
  const left = () => fs.readdirSync(home, { recursive: true }).filter(name => /still/.test(name)).sort();
  // Holds the program back until the returned function is called.
  const hold = () => { let go; state.wait = new Promise(resolve => { go = resolve; }); return () => { state.wait = null; go(); }; };
  return { home, still, screen, state, check, said, codes, drawn, open, left, hold, hangUp, give: () => still.offer(still.arrive(), FRAME, hangUp.signal, check) };
}

test('a picture is written only after it was looked at and its code typed, and goes on demand', async t => {
  const v = viewer(t), { still, said, state } = v;
  await still.line('view');
  assert.match(said(), /No picture is waiting/);
  v.give();
  assert.deepEqual([v.left(), state.views], [[], 0], 'only held in memory');
  await still.line('1234');
  assert.deepEqual(v.left(), []);
  await still.line('view');
  assert.match(said(), /\u001b\[\?1049h[\s\S]*sent this picture nowhere[\s\S]*may keep it, and may count or charge for it/);
  still.say('a line of the log');
  assert.doesNotMatch(said(), /a line of the log/, 'nothing is written over the picture');
  await still.line(v.codes()[0]);
  assert.match(said(), /\u001b\[\?1049l[\s\S]*a line of the log/);
  assert.ok(still.file.startsWith(v.home + path.sep), 'in the folder of this very service');
  assert.equal(fs.readFileSync(still.file, 'utf8'), 'new still');
  assert.ok(state.last.jpeg.every(byte => byte === 0), 'the memory copy is wiped');
  assert.deepEqual([path.basename(still.file), fs.statSync(still.file).mode & 0o777, fs.statSync(path.dirname(still.file)).mode & 0o777], ['still.jpg', 0o600, 0o700]);
  await still.line('view');
  assert.match(said(), /No picture is waiting\.\n$/, 'it was let go');
  await still.line('discard');
  assert.deepEqual([v.left(), still.file], [[], null]);
});

test('a new press ends the picture of the one before, wherever it is', async t => {
  // Only held.
  const held = viewer(t);
  held.give();
  held.still.arrive();
  await held.still.line('view');
  assert.deepEqual([held.state.views, held.drawn()], [0, 0]);
  // In the program: that is stopped, and what it still brings is not shown.
  const busy = viewer(t), go = busy.hold();
  busy.give();
  const looking = busy.still.line('view');
  assert.equal(busy.state.signal.aborted, false);
  busy.still.arrive();
  assert.equal(busy.state.signal.aborted, true);
  go();
  await looking;
  assert.equal(busy.drawn(), 0);
  assert.ok(busy.state.last.jpeg.every(byte => byte === 0));
  await busy.still.line('view');
  assert.match(busy.said(), /No picture is waiting\.\n$/);
  // On the screen: that closes, and its code is worth nothing, also for the next.
  const seen = viewer(t);
  seen.give();
  await seen.still.line('view');
  const [old] = seen.codes();
  seen.still.arrive();
  assert.equal(seen.open(), 0);
  await seen.still.line(old);
  assert.deepEqual(seen.left(), []);
  seen.give();
  await seen.still.line('view');
  assert.notEqual(seen.codes()[1], old);
  await seen.still.line(old);
  assert.deepEqual([seen.left(), seen.open()], [[], 0]);
  // In a file.
  const saved = viewer(t);
  saved.give();
  await saved.still.line('view');
  await saved.still.line(saved.codes()[0]);
  assert.equal(saved.left().length, 3);
  saved.still.arrive();
  assert.deepEqual([saved.left(), saved.still.file], [[], null]);
});

test('what an earlier press brings late is not taken, nor anything after discard or the end', async t => {
  const v = viewer(t), first = v.still.arrive(), second = v.still.arrive();
  v.still.offer(first, FRAME, v.hangUp.signal, v.check);
  await v.still.line('view');
  assert.equal(v.state.views, 0);
  v.still.offer(second, FRAME, v.hangUp.signal, v.check);
  v.still.offer(first, FRAME, v.hangUp.signal, v.check);
  await v.still.line('view');
  assert.equal(v.drawn(), 1);
  await v.still.line('');
  const pending = v.still.arrive();
  await v.still.line('discard');
  v.still.offer(pending, FRAME, v.hangUp.signal, v.check);
  await v.still.line('view');
  assert.equal(v.drawn(), 1);
  const last = v.still.arrive();
  v.still.stop();
  v.still.offer(last, FRAME, v.hangUp.signal, v.check);
  await v.still.line('view');
  assert.equal(v.drawn(), 1);
});

test('permission and time are asked again right before a picture is shown or written, without waiting for a timer', async t => {
  const ends = { 'its player was removed': v => { v.state.known = false; }, 'five minutes': v => { v.state.now += 300000; }, 'its press was canceled': v => v.hangUp.abort(), 'after five minutes': v => { v.state.now -= 1; } };
  for (const [why, end] of Object.entries(ends)) {
    // While the program is at it.
    const one = viewer(t), go = one.hold();
    one.give();
    const looking = one.still.line('view');
    end(one);
    go();
    await looking;
    assert.deepEqual([one.drawn(), one.said().includes(why)], [0, true], why);
    // While it is on the screen.
    const two = viewer(t);
    two.give();
    await two.still.line('view');
    end(two);
    await two.still.line(two.codes()[0]);
    assert.deepEqual([two.left(), two.open(), two.said().includes(why)], [[], 0, true], why);
    assert.ok(two.state.last.jpeg.every(byte => byte === 0));
  }
  const gone = viewer(t);
  gone.state.known = false;
  gone.give();
  assert.equal(gone.said(), '', 'nor is it taken at all');
});

test('without anyone typing, the picture and its file end with their time and with the player', async t => {
  for (const end of [v => { v.state.known = false; }, v => { v.state.now += 300000; }]) {
    for (const stage of [0, 1, 2]) {
      const v = viewer(t, { every: 5 });
      v.give();
      if (stage) await v.still.line('view');
      if (stage === 2) await v.still.line(v.codes()[0]);
      assert.deepEqual([v.open(), v.left().length], [[0, 1, 0][stage], [0, 0, 3][stage]]);
      end(v);
      await until(() => stage === 2 ? !v.left().length : /The picture was discarded/.test(v.said()));
      assert.equal(v.open(), 0);
      const { checks } = v.state;
      await wait(40);
      assert.equal(v.state.checks, checks, 'and nothing goes on asking');
    }
  }
});

test('a window that cannot show all of it shows none of it', async t => {
  const v = viewer(t);
  for (const size of [[undefined, undefined], [80, 24], [200, 6], [80, 60]]) {
    v.state.size = size;
    if (!v.said()) v.give();
    await v.still.line('view');
    assert.deepEqual([v.drawn(), v.codes()], [0, []]);
    assert.match(v.said(), /Make this window at least \d+ columns wide and \d+ rows high[^\n]*still waiting\.\n$/);
  }
  const [, columns, rows] = /at least (\d+) columns wide and (\d+) rows/.exec(v.said()).map(Number);
  v.state.size = [columns, rows];
  await v.still.line('view');
  assert.equal(v.drawn(), 1);
  const page = v.said().split('\u001b[?1049h')[1].replace(/\u001b\[[\d;?]*[a-zA-Z]/g, '').split('\n');
  assert.ok(page.length < rows && page.every(line => line.length + 4 <= columns));
  v.state.size = [columns, rows - 1];
  await v.still.line(v.codes()[0]);
  assert.deepEqual([v.left(), /window became too small/.test(v.said())], [[], true]);
});

test('a wrong code, a broken picture and the end of the service leave nothing', async t => {
  const v = viewer(t);
  for (const typed of ['', '0', 'yes', 'view', 'discard']) {
    v.give();
    await v.still.line('view');
    await v.still.line(typed);
    assert.deepEqual([v.left(), v.open()], [[], 0]);
    assert.match(v.said(), /Discarded\.\n$/);
  }
  v.state.bad = true;
  v.give();
  await v.still.line('view');
  assert.match(v.said(), /cannot be used\. It was discarded/);
  v.state.bad = false;
  v.give();
  await v.still.line('view');
  await v.still.line(v.codes().at(-1));
  assert.equal(v.left().length, 3);
  v.still.stop();
  assert.deepEqual(v.left(), []);
});

test('only the file that was written is deleted, and it is said if that fails', async t => {
  const home = folder(t), mine = ['still.jpg', 'still-abcdef/still.jpg'].map(name => path.join(home, name));
  fs.mkdirSync(path.join(home, 'still-abcdef'));
  mine.forEach(file => fs.writeFileSync(file, 'my own'));
  const save = async v => { v.give(); await v.still.line('view'); await v.still.line(v.codes().at(-1)); return v.still.file; };
  const v = viewer(t, { home }), other = viewer(t);
  assert.notEqual(path.dirname(path.dirname(await save(v))), path.dirname(path.dirname(await save(other))), 'each service has its own place');
  v.still.stop();
  assert.ok(fs.existsSync(other.still.file));
  assert.equal(clean(home), null);
  mine.forEach(file => assert.equal(fs.readFileSync(file, 'utf8'), 'my own'));

  // Another file, a link to one, or another folder in its place is left alone.
  const swaps = { 'another file': file => { fs.renameSync(file, file + '2'); fs.writeFileSync(file, 'other'); }, 'a link': file => { fs.renameSync(file, file + '2'); fs.symlinkSync(mine[0], file); },
    'a linked folder': file => { const dir = path.dirname(file); fs.renameSync(dir, dir + 'x'); fs.symlinkSync(path.join(home, 'still-abcdef'), dir); },
    'a link to the folder itself': file => { const dir = path.dirname(file); fs.renameSync(dir, dir + 'x'); fs.symlinkSync(dir + 'x', dir); } };
  for (const [name, swap] of Object.entries(swaps)) {
    const one = viewer(t), file = await save(one);
    swap(file);
    await one.still.line('discard');
    assert.match(one.said(), /could not be deleted\. Delete it yourself: \S+still-\w{6}\n$/, name);
    assert.doesNotMatch(one.said(), /Discarded\.\n$/, name);
    assert.ok(fs.existsSync(file), name);
    one.still.arrive();
    assert.doesNotMatch(one.said(), /The earlier picture was discarded/, name);
    // The next picture is not written on top of that, and the next start tells of it again.
    one.give();
    await one.still.line('view');
    await one.still.line(one.codes().at(-1));
    assert.match(one.said(), /Nothing was written/, name);
    one.still.stop();
    assert.equal(clean(one.home), path.dirname(file), name);
    mine.forEach(own => assert.equal(fs.readFileSync(own, 'utf8'), 'my own'));
  }
});

test('what a crash left is deleted by its record at the next start, and a bad record deletes nothing', async t => {
  const v = viewer(t);
  v.give();
  await v.still.line('view');
  await v.still.line(v.codes()[0]);
  // As after a crash: a new start knows only what is on the disk.
  assert.equal(clean(v.home), null);
  assert.deepEqual(v.left(), []);
  const home = folder(t), record = path.join(home, 'still.json'), outside = path.join(folder(t), 'still.jpg');
  fs.writeFileSync(outside, 'x');
  for (const bad of ['', '{}', 'null', '{"folder":"..","ids":["1:1","1:1"]}', '{"folder":"still-../../","ids":["1:1","1:1"]}', '{"folder":"still-abcdef"}']) {
    fs.writeFileSync(record, bad);
    assert.equal(clean(home), record, bad);
  }
  fs.rmSync(record);
  fs.symlinkSync(outside, record);
  assert.equal(clean(home), record);
  assert.ok(fs.existsSync(outside));
  fs.rmSync(record);
  fs.writeFileSync(record, '{"folder":"still-abcdef","ids":["1:1","1:1"]}');
  assert.deepEqual([clean(home), fs.existsSync(record)], [null, false], 'already gone');
});

test('the preview of the program is read within bounds', () => {
  const made = (width, height, extra = 200) => { const head = Buffer.alloc(4); head.writeUInt16BE(width, 0); head.writeUInt16BE(height, 2); return Buffer.concat([head, Buffer.alloc(width * height * 3), Buffer.from([0xff, 0xd8]), Buffer.alloc(extra)]); };
  assert.deepEqual([readStill(made(96, 54)).width, readStill(made(96, 54)).jpeg.length], [96, 202]);
  for (const bytes of [Buffer.alloc(0), made(0, 0), made(97, 54), made(96, 98), made(96, 53), made(96, 54, 9), made(96, 54).subarray(0, 9000)]) assert.equal(readStill(bytes), null);
});

// -------------------------------------------------------- over verified TLS

async function running(t, body, preview = false) {
  const home = folder(t), store = config.open(home), made = program(home, body, programIn(home)), codes = createPairing(), logs = [];
  store.init({ host: '127.0.0.1', port: 8765, name: NAME, cert: '/x', key: '/x' });
  fs.writeFileSync(path.join(store.notes, 'glass.json'), JSON.stringify({ work: { kind: 'movie', title: 'Glass Harbor', year: 2031, duration: 7200 }, facts: [fact('Any bridge.', { clue: 'bridge' }), fact('Later bridge.', { from: 5000, to: 5100, clue: 'bridge' })] }));
  store.change(all => { all.local = { enabled: true, program: made.sha, preview }; });
  const screen = [], { service, still } = assemble(store, null, text => screen.push(text), () => [200, 60]), server = createServer({ host: '127.0.0.1', port: 0, name: NAME, tls: LEAF, store, service, pairing: codes, log: text => logs.push(text) }), { port } = await server.listen();
  t.after(() => { if (still) still.stop(); return server.close(); });
  const client = create(loopback()), given = (action, over) => ({ action, host: ADDRESS, port, name: NAME, ca: CA.base64, ...over });
  let count = 0;
  const send = (payload, tv = client) => { const answers = [], message = { sender: 'io.github.ftanborn.velvo', isSubscription: true, uniqueToken: 'l' + ++count, payload, respond: answer => answers.push(answer) }; tv.handle(message); return { message, answers, done: async () => { await until(() => answers.length); return answers[0]; } }; };
  const { reply } = await send(given('pair', { body: { v: 1, code: codes.start() } })).done(), token = reply.token;
  const ask = over => send(given('facts', { token, binding: service.binding, body: wanted({ consent: local({ disclosure: service.disclosure.id }) }), ...over }));
  return { home, codes, store, service, still, screen, made, logs, client, send, given, token, reply, ask };
}

test('one press goes over the paired TLS connection and comes back with a marked guess and a tentative note', async t => {
  const { service, reply, ask, logs, made } = await running(t, says(['bridge']));
  assert.deepEqual([reply.disclosure, reply.binding], [service.disclosure, service.binding]);
  const { returnValue, reply: answer } = await ask().done();
  assert.equal(returnValue, true);
  assert.deepEqual([answer.research, answer.vision, answer.clues, answer.cards.map(card => [card.values.text, card.match])], ['local', 'done', [{ id: 'bridge', from: 'vision' }], [['Any bridge.', 'related']]]);
  assert.doesNotMatch(logs.join(), /bridge|Harbor|tt99/i);
  // A TV that still believes in the web providers sends no picture at all.
  assert.equal((await ask({ binding: INSTANCE + ':brave:anthropic' }).done()).reason, 'changed');
  assert.equal(made.runs().length, 1);
});

test('removing the player or hanging up ends the program that looks at its picture', async t => {
  const { store, made, client, ask, logs } = await running(t, HANG), one = ask();
  await until(() => made.runs().length === 1);
  client.cancel(one.message);
  await until(() => gone(made.runs()[0].pid));
  assert.ok(logs.every(text => !/^facts/.test(text)));
  const two = ask();
  await until(() => made.runs().length === 2);
  store.revoke('all');
  assert.equal((await two.done()).reason, 'unauthorized');
  await until(() => gone(made.runs()[1].pid));
});

// Answers for both tasks: a guess, or a preview of 4 x 2 with a new picture.
const BOTH = `if (process.argv[2] === 'classify') { ${says(['bridge'])} } else fs.writeSync(1, Buffer.concat([Buffer.from([0, 4, 0, 2]), Buffer.alloc(24, 90), Buffer.from([0xff, 0xd8]), Buffer.alloc(200, 5)]));`;

test('every press that gets past the token ends the picture of the one before, however it goes on', async t => {
  const { still, screen, ask, service, store } = await running(t, BOTH, true), disclosure = service.disclosure.id;
  const show = body => ask({ body: wanted({ consent: local({ disclosure, preview: true }), ...body }) }), said = () => screen.join('');
  const { frame, ...bare } = wanted({ consent: local({ disclosure, preview: true }) });
  const presses = {
    'without the permission': () => ask(), 'without a picture': () => ask({ body: bare }), 'with a broken picture': () => show({ frame: 'data:image/jpeg;base64,AAAA' }), 'with the notes only': () => ask({ body: { ...bare, consent: local({ disclosure, frame: false }) } }),
    'for other providers': () => ask({ binding: INSTANCE + ':brave' }), 'with consent for something else': () => show({ consent: local({ disclosure: 'x', preview: true }) })
  };
  for (const [name, press] of Object.entries(presses)) {
    assert.equal((await show().done()).reply.vision, 'done');
    await still.line('view');
    const code = /.*Type (\d{4}) to write/s.exec(said())[1];
    await press().done();
    assert.match(said(), /A new press came in\. The earlier picture was discarded\.\n/, name);
    await still.line(code);
    assert.equal(still.file, null, name);
    await still.line('view');
    assert.match(said(), /No picture is waiting\.\n$/, name);
    screen.length = 0;
  }
  // A stranger, who has no token, ends nothing.
  await show().done();
  await ask({ token: 'x'.repeat(43) }).done();
  await still.line('view');
  await still.line(/.*Type (\d{4}) to write/s.exec(said())[1]);
  assert.ok(fs.existsSync(still.file));
  // Too many presses: refused, and still the last word.
  let last;
  for (let i = 0; i < 25 && last !== 'busy'; i++) last = (await show().done()).reason;
  assert.deepEqual([last, still.file], ['busy', null]);
  screen.length = 0;
  await still.line('view');
  assert.match(said(), /No picture is waiting/);
  assert.deepEqual(fs.readdirSync(store.home).filter(name => /^still/.test(name)), []);
});

test('a mere status of another paired TV ends a picture that waits, is worked on, is on the screen or in a file', async t => {
  // As BOTH, but each task waits for as long as a file with its name is there.
  const { home, codes, still, screen, ask, send, given, service, store, made, token } = await running(t, `while (fs.existsSync(log + '-' + process.argv[2])) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);\n${BOTH}`, true);
  // A TV of its own, as one TV gives up its older request for a newer one.
  const second = create(loopback()), pair = async () => (await send(given('pair', { body: { v: 1, code: codes.start() } }), second).done()).reply.token, other = await pair(), removed = await pair();
  store.revoke(store.clients().at(-1).id);
  assert.deepEqual([new Set([token, other, removed]).size, store.clients().length], [3, 2]);
  const status = (as, body = { v: 1 }) => send(given('status', { token: as, body }), second).done(), said = () => screen.join('');
  const press = () => ask({ body: wanted({ consent: local({ disclosure: service.disclosure.id, preview: true }) }) }), code = () => /.*Type (\d{4}) to write/s.exec(said())[1];
  const hold = task => fs.writeFileSync(`${home}/log-${task}`, ''), free = task => fs.rmSync(`${home}/log-${task}`, { force: true });
  const ended = async name => {
    await still.line('view');
    assert.match(said(), /No picture is waiting\.\n$/, name);
    assert.deepEqual([still.file, fs.readdirSync(home).filter(file => /^still/.test(file))], [null, []], name);
    screen.length = 0;
  };
  const strangers = async () => { for (const as of ['x'.repeat(43), removed]) assert.equal((await status(as)).reason, 'unauthorized'); };

  await press().done();
  await strangers();
  assert.match(said(), /is waiting[^\n]*\n$/, 'someone who is not paired ends nothing');
  const { reply } = await status(other);
  assert.deepEqual(reply, { v: 1, instance: service.instance, binding: service.binding, disclosure: service.disclosure, scene: ['past'] }, 'the answer is what it always was');
  assert.match(said(), /The earlier picture was discarded\.\n/);
  await ended('waiting');

  // The first TV still gets its answer, but its picture comes too late.
  hold('classify');
  const slow = press(), runs = made.runs().length;
  await until(() => made.runs().length === runs + 1);
  await status(other);
  free('classify');
  assert.equal((await slow.done()).reply.vision, 'done');
  assert.doesNotMatch(said(), /is waiting/);
  await ended('looked at for its press');

  await press().done();
  hold('still');
  const before = made.runs().length, viewing = still.line('view');
  await until(() => made.runs().length === before + 1);
  await status(other);
  await viewing;
  await until(() => gone(made.runs().at(-1).pid));
  free('still');
  assert.doesNotMatch(said(), /\u001b\[\?1049h/);
  await ended('being drawn');

  await press().done();
  await still.line('view');
  await strangers();
  assert.doesNotMatch(said(), /\u001b\[\?1049l/);
  const old = code();
  await status(other);
  assert.match(said(), /\u001b\[\?1049l/);
  await still.line(old);
  await ended('on the screen');

  await press().done();
  await still.line('view');
  await still.line(code());
  const { file } = still;
  await strangers();
  assert.ok(fs.existsSync(file));
  await status(other);
  assert.equal(fs.existsSync(file), false);
  await ended('in a file');

  // The same TV, as when it shows an answer it remembers. Then it works as before.
  await press().done();
  await status(token);
  await ended('its own next press');
  await press().done();
  await still.line('view');
  await still.line(code());
  assert.ok(fs.existsSync(still.file));
});

// ------------------------------------------------------------------- the TV

const OK = 13, SCRIPTS = ['i18n', 'subtitle-overlay', 'external-subtitles', 'mkv-subtitles', 'scrub', 'subtitle-sync', 'subtitle-timing', 'subtitle-picker', 'vod-relay', 'scene-facts', 'player', 'discovery'];
const TOKEN = 'T'.repeat(43), LOCAL = { id: INSTANCE + ':vision', search: null, analysis: 'Apple Vision', local: true }, PREVIEW = { ...LOCAL, id: INSTANCE + ':vision:preview', preview: true };
const CLOUD = { id: INSTANCE + ':brave:anthropic', search: 'Brave Search', analysis: 'Anthropic' };
const state = (disclosure, over) => ({ v: 1, instance: INSTANCE, binding: disclosure.id, disclosure, ...over });
const card = (text, over) => ({ kind: 'prop', template: 'note', values: { text }, match: 'title', clue: null, from: null, to: null, origin: 'notes', source: SOURCE, ...over });
const GUESS = { vision: 'done', clues: [{ id: 'bridge', from: 'vision' }], cards: [card('Any bridge.', { match: 'related', clue: 'bridge' })] };

// The panel on a small DOM. mac: what the Mac says it is, which can change.
function tv({ mac = LOCAL, known = mac, consent, lang = 'en', answer = () => GUESS, frame, keep = false } = {}) {
  const clock = { now: 1e12 }, requests = [], checks = [], canceled = [], s = loadApp({ scripts: SCRIPTS, clock }), { A, F, body } = s, now = { mac, live: true, frames: 0 };
  s.context.window.performance = { now: () => clock.now };
  s.context.window.webOS = { service: { request(uri, { parameters, onSuccess, onFailure }) {
    const one = { ...parameters, reply: value => onSuccess({ returnValue: true, reply: JSON.parse(JSON.stringify(value)) }), fail: reason => onFailure({ reason }) };
    if (parameters.action === 'status') { checks.push(one); if (now.mac) one.reply(state(now.mac)); }
    else { requests.push(one); const value = answer(one.body); if (value) one.reply({ ...state(now.mac), research: 'local', vision: 'none', clues: [], cards: [], ...value }); }
    return { cancel() { canceled.push(parameters.action); } };
  } } };
  if (keep) A.relayFrame = { supported: () => true }; else A.relayFrame = null;
  A.creds = { type: 'xtream', base: 'fixture-provider', user: 'fixture-user', pass: 'fixture-password' };
  A.lang = lang;
  A.store.set('velvo_scene_companion', { address: '192.168.1.20:8765', name: NAME, ca: '', instance: INSTANCE, token: TOKEN, binding: known.id, disclosure: known, grant: 'g1' });
  if (consent) A.prefs.sceneFacts = { grant: 'g1', id: known.id, ...(known.local ? { local: true, research: false } : { research: true }), frame: false, dialogue: false, keep: false, ...consent };
  const item = { kind: 'movie', id: 1, title: 'Glass Harbor', year: '2031', imdbId: 'tt9900001', ext: 'mp4' };
  const node = name => body.descendants().find(one => one.getAttribute('data-key') === name);
  const o = { ...s, A, now, requests, checks, canceled, node, panel: null,
    open(time = 600.4) {
      if (o.panel) o.panel.close();
      o.panel = A.sceneFacts.open(body, { item, copy: item, time, duration: 7200, dialogue() { throw new Error('a line was read'); }, frame: frame || (done => { now.frames++; done(URL_FRAME); }) }, { live: () => now.live, close() { o.panel.close(); } });
      clock.now += 800;
      return o;
    },
    press(name) { F.set(node(name)); node(name).onok(); clock.now += 800; },
    get state() { const panel = body.querySelector('.facts-panel'); return panel && panel.getAttribute('data-state'); },
    get text() { return body.querySelector('.facts-panel').textContent; },
    get rows() { return ['possible', 'title'].filter(name => node('facts-' + name)); },
    get toggles() { return ['frame', 'keep', 'preview', 'dialogue'].filter(name => node('facts-' + name)).map(name => name + (node('facts-' + name).classList.contains('hidden') ? ' hidden' : ' ' + node('facts-' + name).getAttribute('aria-checked'))); },
    get saved() { return JSON.parse(JSON.stringify(A.prefs.sceneFacts || null)); }
  };
  return o;
}

test('the TV asks once, with nothing chosen before, and then sends one picture per press without asking', () => {
  for (const [lang, title, what, guess, maybe] of [['en', /Recognizing the picture on your Mac needs your permission/, /Nothing is searched on the web, and no subtitle line is sent/, /Your Mac's guess from the picture, not a fact: Bridge/, /Possibly related/],
    ['tr', /Görüntüyü Mac'inde tanımak için izin gerekiyor/, /altyazı satırı gönderilmez/, /Mac'in görüntüden tahmini, bilgi değil: Köprü/, /Belki ilgili/]]) {
    const s = tv({ lang, keep: true }).open();
    assert.equal(s.state, 'consent');
    assert.match(s.text, title);
    assert.match(s.text, what);
    assert.doesNotMatch(s.text, /Brave|null|undefined/);
    assert.deepEqual([s.toggles, s.requests.length, s.now.frames, s.document.activeElement.getAttribute('data-key')], [['frame false', 'keep hidden'], 0, 0, 'facts-frame']);
    s.press('facts-frame');
    assert.deepEqual(s.toggles, ['frame true', 'keep false']);
    s.press('facts-keep');
    s.press('facts-frame');
    assert.deepEqual(s.toggles, ['frame false', 'keep hidden'], 'video is kept only for a picture');
    s.press('facts-frame');
    s.press('facts-allow');
    assert.deepEqual(s.saved, { grant: 'g1', id: LOCAL.id, local: true, research: false, frame: true, dialogue: false, keep: false, preview: false });
    assert.deepEqual([s.state, s.rows, s.requests.length, s.requests[0].body.frame], ['none', ['possible'], 1, URL_FRAME]);
    assert.deepEqual(JSON.parse(JSON.stringify(s.requests[0].body.consent)), { disclosure: LOCAL.id, research: null, frame: true, dialogue: false, local: true });
    parseRequest(JSON.parse(JSON.stringify(s.requests[0].body)));
    assert.match(s.text, guess);
    assert.match(s.text, /Apple Vision/);
    assert.doesNotMatch(s.text, /Any bridge/, 'a guess makes no fact of the scene');
    s.press('facts-possible');
    assert.equal(s.state, 'possible');
    assert.match(s.text, lang === 'en' ? /^Possible matches10:001 · Not confirmed for this moment\./ : /^Olası eşleşmeler10:001 · Bu ana ait olduğu doğrulanmadı\./);
    assert.match(s.text, maybe);
    assert.match(s.node('facts-card-0').getAttribute('aria-label'), maybe);
    s.open(700);
    assert.deepEqual([s.state, s.rows, s.requests.length, s.now.frames], ['none', ['possible'], 2, 2], 'no question at the next press');
    // The same moment again comes from memory, after the Mac was checked.
    const asked = s.checks.length;
    s.open(700);
    assert.deepEqual([s.requests.length, s.now.frames, s.checks.length], [2, 2, asked + 1]);
    if (lang === 'en') assert.doesNotMatch(s.text, /[çğıöşüÇĞİÖŞÜ]/);
  }
});

test('only the notes: no picture is taken or sent', () => {
  const s = tv({ answer: () => ({ vision: 'declined', cards: [card('Plain.')] }) }).open();
  s.press('facts-local');
  assert.deepEqual([s.state, s.rows, s.now.frames, s.requests[0].body.frame, s.saved.frame], ['none', ['title'], 0, undefined, false]);
  s.press('facts-consent');
  assert.deepEqual([s.state, s.toggles], ['consent', ['frame false']]);
});

test('permission for one way is none for the other, whatever is stored', () => {
  const S = consent => { const s = tv({ consent }); return s.A.sceneFacts.consent(s.A.sceneFacts.companion()); };
  assert.equal(S({ frame: true }).frame, true);
  assert.equal(S({ frame: true, local: undefined, research: true }), null);
  assert.equal(S({ frame: true, id: CLOUD.id }), null);
  assert.deepEqual(JSON.parse(JSON.stringify(S({ frame: false, keep: true, preview: true, dialogue: true, research: true }))), { local: true, research: null, frame: false, dialogue: false, keep: false, preview: false });
  assert.equal(S({ frame: true, preview: true }).preview, false, 'the Mac offers none');
  const cloud = tv({ mac: CLOUD, consent: { frame: true, local: true } });
  assert.equal(cloud.A.sceneFacts.consent(cloud.A.sceneFacts.companion()), null);
});

test('a Mac that changed to local or back is noticed before a picture, a line or an answer from memory is used', () => {
  for (const [known, mac] of [[CLOUD, LOCAL], [LOCAL, CLOUD], [LOCAL, PREVIEW], [PREVIEW, LOCAL]]) {
    const s = tv({ known, mac, consent: { frame: true } }).open();
    assert.deepEqual([s.state, s.now.frames, s.requests.length], ['consent', 0, 0], known.id + ' ' + mac.id);
    assert.ok(s.toggles.every(one => !/true/.test(one)));
  }
  const s = tv({ consent: { frame: true } }).open();
  assert.deepEqual([s.state, s.rows], ['none', ['possible']]);
  s.now.mac = CLOUD;
  s.open();
  assert.deepEqual([s.state, s.now.frames, s.requests.length], ['consent', 1, 1]);
  s.now.mac = LOCAL;
  s.open();
  assert.equal(s.state, 'consent', 'and back again');
  // A shape that is neither is no answer.
  for (const wrong of [{ ...LOCAL, search: 'Brave Search' }, { ...LOCAL, local: 'yes' }, { ...LOCAL, preview: 1 }, { ...CLOUD, search: null }]) assert.equal(tv({ known: LOCAL, mac: wrong, consent: { frame: true } }).open().state, 'failed');
});

test('a permission that ends while the picture is taken or looked at ends the press', () => {
  let give;
  const s = tv({ consent: { frame: true }, frame: done => { give = done; } }).open();
  s.A.sceneFacts.saveConsent(s.A.sceneFacts.companion(), { frame: false });
  give(URL_FRAME);
  assert.deepEqual([s.state, s.requests.length], ['changed', 0]);
  const left = tv({ consent: { frame: true }, frame: done => { give = done; } }).open();
  left.now.live = false;
  give(URL_FRAME);
  assert.deepEqual([left.state, left.requests.length], ['stale', 0]);
  const late = tv({ consent: { frame: true }, answer: () => null }).open();
  assert.equal(late.requests.length, 1);
  late.now.live = false;
  late.requests[0].reply({ ...state(LOCAL), research: 'local', ...GUESS });
  assert.deepEqual([late.state, /Bridge/.test(late.text)], ['stale', false]);
  const closed = tv({ consent: { frame: true }, answer: () => null }).open();
  closed.panel.close();
  assert.deepEqual([...closed.canceled].pop(), 'facts');
  const changed = tv({ consent: { frame: true }, answer: () => null }).open();
  changed.requests[0].reply({ ...state(PREVIEW), research: 'local', ...GUESS });
  assert.equal(changed.state, 'changed');
});

test('an unread, late or refused picture gives the notes, says why, and is not remembered', () => {
  const says = { none: /recognized nothing/, failed: /couldn't look at the picture/, late: /took too long to look/, busy: /busy with another picture/ };
  for (const [vision, text] of Object.entries(says)) {
    const s = tv({ consent: { frame: true }, answer: () => ({ vision, cards: [card('Plain.')] }) }).open();
    assert.match(s.text, text);
    assert.doesNotMatch(s.text, /guess/);
    assert.equal(!!s.node('facts-retry'), vision !== 'none');
    s.open();
    assert.equal(s.requests.length, vision === 'none' ? 1 : 2, vision);
  }
  const missing = tv({ consent: { frame: true }, frame: done => done(null), answer: () => ({ vision: 'missing', cards: [card('Plain.')] }) }).open();
  assert.match(missing.text, /The picture couldn't be read\. Only the notes were checked/);
  assert.equal(missing.requests[0].body.frame, undefined);
  missing.open();
  assert.equal(missing.requests.length, 2);
});

test('an answer that does not fit the picture that was sent is refused, and no card is more than it is', () => {
  const wrong = { 'a guess without its state': { ...GUESS, vision: 'none' }, 'done without a guess': { ...GUESS, clues: [] }, 'declined although sent': { vision: 'declined' }, 'missing although sent': { vision: 'missing' }, 'asked again': { vision: 'consent' },
    'no state': { vision: undefined }, 'a finished search': { research: 'done' }, 'from the web': { cards: [card('x', { origin: 'web' })] }, 'four guesses': { ...GUESS, clues: ['bridge', 'boat', 'car', 'mask'].map(id => ({ id, from: 'vision' })) } };
  for (const [name, answer] of Object.entries(wrong)) assert.equal(tv({ consent: { frame: true }, answer: () => answer }).open().state, 'failed', name);
  const unsent = tv({ consent: { frame: true }, frame: done => done(null), answer: () => GUESS }).open();
  assert.equal(unsent.state, 'failed', 'a guess about a picture that never left');
  const cards = [card('No clue.', { match: 'related' }), card('Another clue.', { match: 'related', clue: 'boat' }), card('Not now.', { match: 'scene', from: 700, to: 800, clue: 'bridge' }), card('With a time.', { match: 'related', from: 590, to: 700, clue: 'bridge' }), card('Fine.', { match: 'related', clue: 'bridge' })];
  const s = tv({ consent: { frame: true }, answer: () => ({ ...GUESS, cards }) }).open();
  assert.deepEqual([s.state, s.rows, !!s.node('facts-card-0')], ['none', ['possible'], false]);
  s.press('facts-possible');
  assert.deepEqual([!!s.node('facts-card-0'), !!s.node('facts-card-1'), /Fine\./.test(s.text)], [true, false, true]);
  assert.match(s.text, /only matches what the Mac guessed from the picture, and the guess may be wrong/);
  // The same word from the web analysis is no word of this Mac.
  assert.equal(tv({ consent: { frame: true }, answer: () => ({ ...GUESS, clues: [{ id: 'bridge', from: 'analysis' }] }) }).open().node('facts-possible'), undefined);
});

test('a fact of the scene, a possible match, a fact about the film and a guess each have a place of their own', () => {
  const mixed = { ...GUESS, cards: [card('Timed.', { match: 'scene', from: 590, to: 610 }), card('Any bridge.', { match: 'related', clue: 'bridge' }), card('Plain.'), card('Plainer.')] };
  for (const [lang, count, seen] of [['en', /Scene facts for this moment: 1(?!\d)/, 'Possible visual clue'], ['tr', /Bu anın sahne bilgileri: 1(?!\d)/, 'Olası görsel ipucu']]) {
    const s = tv({ lang, consent: { frame: true }, answer: () => mixed }).open(), order = () => s.body.querySelector('.vtrack').children.map(one => one.getAttribute('data-key') || one.getAttribute('id'));
    assert.equal(s.state, 'results');
    assert.match(s.text, count);
    assert.deepEqual(order(), ['facts-card-0', 'facts-seen', 'facts-possible', 'facts-title', 'facts-more']);
    assert.ok(s.text.includes(seen));
    assert.doesNotMatch(s.text, /Any bridge|Plain/);
    s.press('facts-possible');
    assert.deepEqual([order(), /Any bridge/.test(s.text), /Timed|Plain/.test(s.text), s.panel.back(), s.document.activeElement.getAttribute('data-key')], [['facts-card-0'], true, false, true, 'facts-possible']);
    s.wait(800);
    s.press('facts-title');
    assert.deepEqual([order(), /Plain\..*Plainer\./.test(s.text), /Timed|Any bridge/.test(s.text)], [['facts-card-0', 'facts-card-1'], true, false]);
    assert.deepEqual([s.panel.back(), s.panel.back(), s.document.activeElement.getAttribute('data-key')], [true, false, 'facts-title'], 'and from the first view Back closes');
    // From memory it is all the same.
    s.open();
    assert.deepEqual([s.requests.length, order()], [1, ['facts-card-0', 'facts-seen', 'facts-possible', 'facts-title', 'facts-more']]);
  }
  // Playback that went on in silence is noticed by Back as well.
  const gone = tv({ consent: { frame: true }, answer: () => mixed }).open();
  gone.press('facts-title');
  gone.now.live = false;
  assert.equal(gone.panel.back(), false);
});

test('showing the picture on the Mac is asked separately, tells of T3 Code, and then sends one each time', () => {
  for (const [lang, warning] of [['en', /T3 Code and the AI service used there may then keep it and may charge/], ['tr', /T3 Code ve oradaki yapay zekâ hizmeti görüntüyü saklayabilir ve ücret alabilir/]]) {
    const s = tv({ mac: PREVIEW, lang }).open();
    assert.deepEqual(s.toggles, ['frame false', 'preview hidden']);
    s.press('facts-frame');
    assert.deepEqual(s.toggles, ['frame true', 'preview false']);
    assert.match(s.text, warning);
    s.press('facts-allow');
    assert.equal(s.requests[0].body.consent.preview, undefined);
    s.press('facts-consent');
    s.press('facts-preview');
    s.press('facts-allow');
    assert.deepEqual([s.requests[1].body.consent.preview, s.saved.preview], [true, true]);
    parseRequest(JSON.parse(JSON.stringify(s.requests[1].body)));
    s.open();
    assert.equal(s.requests.length, 3);
  }
});

test('kept video belongs to the local permission as well, and ends with the picture', () => {
  const s = tv({ consent: { frame: true, keep: true }, keep: true }), S = s.A.sceneFacts, told = [];
  assert.equal(S.keeps(), 'g1 ' + LOCAL.id);
  S.onkeep = () => told.push(S.keeps());
  S.saveConsent(S.companion(), { frame: false, keep: true });
  assert.deepEqual([S.keeps(), told], [null, [null]]);
});

test('the settings show the local permissions as switches, in both languages, and none for the web', () => {
  for (const [lang, label, note, preview] of [['en', /^Send the picture I paused to my Mac\. Each press of Scene facts sends at most one small picture/, /Nothing is searched on the web/, /^Show the picture on the Mac\. .*may charge/],
    ['tr', /^Duraklattığım görüntüyü Mac'ime gönder\. Sahne bilgisine her basışta/, /Web'de arama yapılmaz/, /^Görüntüyü Mac'te göster\. .*ücret alabilir/]]) {
    const s = tv({ mac: PREVIEW, keep: true, lang }), checked = name => s.node(name) && s.node(name).getAttribute('role') + ' ' + s.node(name).getAttribute('aria-checked');
    s.R.go('settings');
    const press = name => { s.F.set(s.node(name)); s.node(name).onok(); };
    press('tab-facts');
    s.A.translateTree(s.body.querySelector('.panel'));
    assert.match(s.body.querySelector('.panel').textContent, note);
    assert.deepEqual(['facts-research', 'facts-dialogue', 'facts-frame', 'facts-keep', 'facts-preview'].map(checked), [undefined, undefined, 'switch false', undefined, undefined]);
    assert.match(s.node('facts-frame').getAttribute('aria-label'), label);
    press('facts-frame');
    assert.deepEqual([s.document.activeElement.getAttribute('data-key'), checked('facts-frame'), checked('facts-keep'), checked('facts-preview')], ['facts-frame', 'switch true', 'switch false', 'switch false']);
    assert.match(s.node('facts-preview').getAttribute('aria-label'), preview);
    press('facts-keep');
    press('facts-preview');
    assert.deepEqual([s.saved.keep, s.saved.preview, s.saved.research, s.saved.dialogue], [true, true, false, false]);
    press('facts-frame');
    assert.deepEqual([checked('facts-keep'), checked('facts-preview'), s.saved.keep, s.saved.preview], [undefined, undefined, false, false]);
  }
});
