// SPDX-License-Identifier: GPL-3.0-or-later
// Another way to name what one paused picture shows, on this Mac: Qwen3-VL-2B in
// its 4-bit form for MLX, instead of Apple Vision. Off until "local qwen on".
//
// There are two ways to it. openInstalled() is the one of the commands. It takes
// no file, folder, program or pin, only the hash of the program in vision/, and
// what it gives is the only thing that may answer a TV. createVlm() and openVlm()
// take all of that and are for checks on this Mac alone: service.js and server.js
// refuse them any connection to the web and any address but 127.0.0.1.
//
// Every file it runs or reads has to be the very one that vlm/pins.json names.
// Nothing here ever downloads one. The program in vision/ first draws the
// picture anew. Then one new process gets it on stdin, may give back one known
// word, and ends. It never says why something failed.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {performance} = require('node:perf_hooks');
const config = require('./config');
const {CLUES} = require('./contract');
const {createVision, trusted, programIn, once, readAnswer, VisionError, ANSWER} = require('./vision');

const LISTED = fs.readFileSync(path.join(__dirname, 'vlm', 'pins.json')), PINS = JSON.parse(LISTED), RUNNER = path.join(__dirname, 'vlm', 'runner.py'), NAME = 'Qwen3-VL-2B-Instruct 4-bit (MLX)';
// For one picture on the Mac, including the redraw. The TV waits longer.
// One at a time, as each takes about two gigabytes.
const TIMEOUT = 30000, MEMORY = 8 * 1024 ** 3;
// Forbids everything but what is listed: reading the system, the interpreter,
// its packages and the model, and the graphics processor. No network, no other
// program and no file. The compiler of Metal is a service of macOS and keeps its
// own output in the two folders that are named, as for any app. What it gets is
// code of MLX, never a picture.
const PROFILE = `(version 1)
(deny default)
(allow process-exec* (literal (param "PYTHON")))
(allow sysctl-read)
(allow process-info* (target self))
(allow iokit-open)
(allow iokit-get-properties)
(allow mach-lookup (xpc-service-name "com.apple.MTLCompilerService") (global-name "com.apple.system.opendirectoryd.membership"))
(allow file-issue-extension (regex #"^(/private)?/var/folders/[^/]+/[^/]+/C//?com\\.apple\\.(metalfe|gpuarchiver)(/|$)"))
(allow file-read-metadata)
(allow file-write-data (literal "/dev/null"))
(allow file-read* (literal "/") (literal "/dev/null") (literal "/dev/urandom") (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share")
  (subpath "/private/var/db/dyld") (subpath "/private/var/db/timezone") (subpath (param "LIBRARY")) (literal (param "PYTHON")) (subpath (param "PACKAGES")) (subpath (param "MODEL")))
`;
// All there is. /var/empty belongs to the system and nobody can write there.
const ENV = {HOME: '/var/empty', TMPDIR: '/var/empty', HF_HOME: '/var/empty', HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', HF_HUB_DISABLE_IMPLICIT_TOKEN: '1', TRANSFORMERS_OFFLINE: '1', TOKENIZERS_PARALLELISM: 'false'};

const sha = value => crypto.createHash('sha256').update(value).digest('hex');
// Where the files are, and nowhere else. Other pins are another folder, so two
// versions never mix.
const folder = () => path.join(os.homedir(), 'Library', 'Application Support', 'Velvo', 'SceneFacts', 'qwen-' + sha(LISTED).slice(0, 12));
// What openInstalled() made. A copy of one, or anything that looks like it, is
// not in here, and nothing outside this file can add to it.
const INSTALLED = new WeakSet(), isInstalled = given => INSTALLED.has(given);
const refuse = () => { throw new Error('The files for this picture analyzer are missing, changed, or not the ones that are pinned.'); };

// The folders on the way to a file. Whoever can write to one of them can put
// another tree in its place, so each has to belong to this user or the system,
// and nobody else may write there. /private/tmp is the exception: in a sticky
// folder of the system nobody can move what belongs to someone else.
function way(file) {
  const out = [];
  for (let at = path.dirname(file), last = file; at !== last; last = at, at = path.dirname(at)) {
    const info = fs.lstatSync(at, {bigint: true}), mode = Number(info.mode), owner = Number(info.uid);
    if (!info.isDirectory() || ![0, process.getuid()].includes(owner) || mode & 0o022 && !(owner === 0 && mode & 0o1000)) refuse();
    out.push([at, info.dev, info.ino].join());
  }
  return out;
}
// Everything below a folder, or one file: [name, whether it is a link, what tells
// a changed file from the one that was there]. Only files of this user or the
// system that nobody else can write to. Compiled code in __pycache__ is left out
// and never used: the interpreter is told to look elsewhere.
function listing(root) {
  const out = [];
  (function add(name) {
    const file = path.join(root, name), info = fs.lstatSync(file, {bigint: true}), link = info.isSymbolicLink();
    if (![0, process.getuid()].includes(Number(info.uid)) || !link && Number(info.mode) & 0o022) refuse();
    if (info.isDirectory()) { fs.readdirSync(file).filter(one => one !== '__pycache__').sort().forEach(one => add(path.join(name, one))); return; }
    if (!link && !info.isFile()) refuse();
    out.push([name, link, [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join()]);
  }(''));
  return out;
}
function hashOf(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file, {highWaterMark: 4 * 1024 * 1024}).on('error', reject).on('data', part => hash.update(part)).on('end', () => resolve(hash.digest('hex')));
  });
}
// The runtime's links name regular files in the same folder. Require a direct
// target in the hashed inventory, so even a link inside the tree cannot point
// into an excluded cache, another link or a directory.
async function treeHash(root) {
  const lines = [], entries = listing(root);
  const files = new Set(entries.filter(([, link]) => !link).map(([name]) => name));
  for (const [name, link] of entries) {
    const file = path.join(root, name);
    const target = link && fs.readlinkSync(file);
    if (link && (target.includes(path.sep) || !files.has(path.join(path.dirname(name), target)))) refuse();
    lines.push(name + '\0' + (link ? '->' + target : await hashOf(file)) + '\n');
  }
  return sha(lines.join(''));
}

// id: what a permission names, with the version. still: see vision.js. start()
// gives the child, and intact() says whether all it runs and reads is still
// what was checked. It is asked before the picture is touched, and again when
// the picture is there and the child is about to start, as that took time.
function createVlm({id, still, start, intact, timeout = TIMEOUT, now = () => performance.now()}) {
  let busy = false;
  const same = () => { try { return intact() === true; } catch (_) { return false; } };
  // At most one, as this one was asked for one.
  const read = bytes => { const ids = readAnswer(bytes); return ids && ids.length <= 1 ? ids : null; };

  async function look({frame, signal, check = () => {}}) {
    const until = now() + timeout, remaining = () => until - now();
    const allowed = () => { check(); if (signal && signal.aborted) throw new VisionError('canceled'); };
    const within = () => { if (remaining() <= 0) throw new VisionError('late'); };
    if (busy) throw new VisionError('busy');
    busy = true;
    let running = false, over = false, made = null, answer;
    try {
      allowed();
      within();
      if (!same()) throw new VisionError('failed');
      within();
      made = await still({frame, signal, check, remaining});
      made.pixels.fill(0);
      allowed();
      within();
      if (!same()) throw new VisionError('failed');
      // Redrawing and both checks use part of the model's time.
      allowed();
      within();
      running = true;
      answer = await once({start, bytes: made.jpeg, limit: ANSWER, read, timeout, remaining, signal, check, gone: () => { running = false; if (over) busy = false; }});
    } finally {
      if (made) made.jpeg.fill(0);
      over = true;
      // The place is free again when the process is really gone.
      if (!running) busy = false;
    }
    allowed();
    within();
    return answer;
  }
  return Object.freeze({analyzer: Object.freeze({id, name: NAME}), offline: true, look});
}

// Checks every file once, which takes some seconds, and that none has changed
// since, before each picture and right before the model gets it. interpreter: the folder that Python was unpacked to.
// packages: its site-packages. model: the folder with the model. still: as above.
async function verify({interpreter, packages, model, still}, pins) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || os.totalmem() < MEMORY) throw new Error('This picture analyzer needs a Mac with Apple silicon and 8 GB of memory.');
  let seen;
  const python = path.join(String(interpreter), 'bin', 'python3.12'), library = path.join(String(interpreter), 'lib');
  const look = () => JSON.stringify([python, library, packages, model].map(root => [way(root), listing(root)]));
  try {
    // No links on the way to them, which could lead elsewhere later.
    if (typeof still !== 'function' || ![python, library, packages, model].every(file => path.isAbsolute(file) && fs.realpathSync(file) === file)) refuse();
    seen = look();
    const names = Object.keys(pins.model).sort();
    // Plain files, as a change behind a link would not be seen.
    if (JSON.stringify(listing(model).map(one => one.slice(0, 2))) !== JSON.stringify(names.map(name => [name, false]))) refuse();
    for (const name of names) if (await hashOf(path.join(model, name)) !== pins.model[name]) refuse();
    if (await hashOf(python) !== pins.python || await treeHash(library) !== pins.library || await treeHash(packages) !== pins.packages || look() !== seen) refuse();
  } catch (_) { refuse(); }
  const code = fs.readFileSync(RUNNER, 'utf8'), ids = Object.keys(CLUES).join();
  // Another file, prompt, sandbox or word is another analyzer, to be asked for anew.
  const id = 'qwen3vl-2b-4bit.' + sha(JSON.stringify([pins, code, ids, PROFILE, ENV])).slice(0, 12);
  const args = ['-D', 'PYTHON=' + python, '-D', 'LIBRARY=' + library, '-D', 'PACKAGES=' + packages, '-D', 'MODEL=' + model, '-p', PROFILE, python, '-I', '-S', '-B', '-X', 'pycache_prefix=/var/empty/none', '-c', code, packages, model, ids];
  return {id, still, start: () => spawn('/usr/bin/sandbox-exec', args, {stdio: ['pipe', 'pipe', 'ignore'], env: ENV, cwd: '/', shell: false}),
    intact: () => look() === seen};
}

// For checks only, with files, a program and pins of the caller's choice.
const openVlm = async (given, pins = PINS) => createVlm(await verify(given, pins));

// The real one: the files in folder(), the pins of this version, and pictures
// drawn anew by the program that "local build" made. program: the hash of that.
// The folder has to be private to this user, now and before each picture.
async function openInstalled(program) {
  const home = folder(), file = programIn(config.HOME);
  const own = () => { const info = fs.lstatSync(home); return info.isDirectory() && info.uid === process.getuid() && !(info.mode & 0o077); };
  try { if (typeof program !== 'string' || !trusted(file, program) || !own()) refuse(); } catch (_) { refuse(); }
  const made = await verify({interpreter: path.join(home, 'interpreter'), packages: path.join(home, 'packages'), model: path.join(home, 'model'), still: createVision({file, sha: program}).still}, PINS);
  const vlm = createVlm({...made, intact: () => own() && made.intact()});
  INSTALLED.add(vlm);
  return vlm;
}

module.exports = {openInstalled, isInstalled, folder, openVlm, createVlm, treeHash, NAME, PROFILE, RUNNER};
