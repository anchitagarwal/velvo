// SPDX-License-Identifier: GPL-3.0-or-later
// Names what one paused picture shows, on this Mac, with the small program in
// vision/main.swift. No shell, no network, no file and no key: the picture goes
// in on stdin, a few known words come out, and everything else is an error.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {execFile, spawn} = require('node:child_process');
const {CLUES, LIMITS} = require('./contract');

// What players are told looks at the picture, and what their permission names.
const APPLE = {id: 'vision', name: 'Apple Vision'};
const SOURCE = path.join(__dirname, 'vision', 'main.swift'), PROGRAM = 'velvo-vision';
// The same bounds as in main.swift. At most two run at a time. A third is told
// so at once, since a viewer who waits is better off with the notes.
const BYTES = 72 * 1024, SIDE = [64, 640], ANSWER = 256, STILL = 4 + 96 * 96 * 3 + 400 * 1024, TIMEOUT = 5000, AT_ONCE = 2, EVERY = 250;

class VisionError extends Error { constructor(code) { super(code); this.code = code; } }

const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const programIn = home => path.join(home, 'vision', PROGRAM);

// True if this is the very program that "local build" made: a plain file of
// this user that nobody else can write to.
function trusted(file, sha) {
  try {
    const info = fs.lstatSync(file);
    return info.isFile() && info.uid === process.getuid() && !(info.mode & 0o022) && info.size < 16 * 1024 * 1024 && digest(file) === sha;
  } catch (_) { return false; }
}

// Reads the size in the header, so that nothing but a small ordinary JPEG is
// ever handed to the program. That one checks again, and the whole of it.
// sides: the only size that is right, if there is one.
function smallJpeg(bytes, sides = null) {
  const end = bytes.length;
  if (end < 100 || end > BYTES || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(end - 2) !== 0xffd9) return false;
  let sized = false;
  for (let at = 2; at + 4 <= end;) {
    const marker = bytes[at + 1], length = bytes.readUInt16BE(at + 2);
    if (bytes[at] !== 0xff || length < 2 || at + 2 + length > end) return false;
    if (marker === 0xda) return sized;
    if (marker === 0xc0) {
      if (sized || length < 8 || bytes[at + 4] !== 8) return false;
      const height = bytes.readUInt16BE(at + 5), width = bytes.readUInt16BE(at + 7);
      if ([height, width].some(side => side < SIDE[0] || side > SIDE[1]) || sides && (width !== sides[0] || height !== sides[1])) return false;
      sized = true;
    } else if (![0xc4, 0xdb, 0xdd, 0xfe].includes(marker) && (marker < 0xe0 || marker > 0xef)) return false;
    at += 2 + length;
  }
  return false;
}

// Exactly {"v":1,"clues":[...]} with up to three different known ids, or null.
function readAnswer(bytes) {
  const match = /^\{"v":1,"clues":\[((?:"[a-z]+"(?:,"[a-z]+")*)?)\]\}\n$/.exec(bytes.toString('latin1')), ids = match && JSON.parse('[' + match[1] + ']');
  return ids && ids.length <= LIMITS.clues && new Set(ids).size === ids.length && ids.every(id => Object.hasOwn(CLUES, id)) ? ids : null;
}

// Two sides, the pixels of the preview, and the picture made anew, or null.
function readStill(bytes) {
  if (bytes.length < 4) return null;
  const width = bytes.readUInt16BE(0), height = bytes.readUInt16BE(2), at = 4 + width * height * 3;
  if (!width || !height || width > 96 || height > 96 || height % 2 || bytes.length < at + 100 || bytes.readUInt16BE(at) !== 0xffd8) return null;
  return {width, height, pixels: bytes.subarray(4, at), jpeg: bytes.subarray(at)};
}

// One run of a program: bytes go in, and what read() makes of up to limit bytes
// that come out is the answer. start() gives the child. check() throws once the
// player may no longer ask. It is asked throughout, and the program is killed at
// once then, or when the player hangs up. gone() is told when it really is.
// remaining() optionally caps this run with the caller's ongoing deadline.
// What came out is wiped once it was read, as it may be a picture.
function once({start, bytes, limit, read, timeout, remaining, signal, check, gone}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, settled = false, counted = true, timer = null, poll = null, child;
    const left = () => { if (counted) { counted = false; gone(); } };
    const settle = (error, value) => {
      if (settled) return;
      settled = true;
      chunks.forEach(chunk => chunk.fill(0));
      clearTimeout(timer); clearInterval(poll);
      if (signal) signal.removeEventListener('abort', aborted);
      if (error) {
        try { child.kill('SIGKILL'); } catch (_) {}
        reject(error);
      } else resolve(value);
    };
    const aborted = () => settle(new VisionError('canceled'));
    const expired = () => remaining && remaining() <= 0;
    // Whether it is over. Starting the program, giving it the bytes and making
    // each timer can run code of others (async_hooks), which can end the request
    // or take its time meanwhile, so this is asked after each.
    const over = () => {
      if (!settled && signal && signal.aborted) aborted();
      if (!settled && expired()) settle(new VisionError('late'));
      return settled;
    };
    if (signal && signal.aborted) { left(); reject(new VisionError('canceled')); return; }
    if (expired()) { left(); reject(new VisionError('late')); return; }
    try { child = start(); } catch (_) { left(); reject(new VisionError('failed')); return; }
    child.once('error', () => { if (child.pid === undefined) left(); settle(new VisionError('failed')); });
    child.once('close', code => {
      left();
      if (settled) return;
      if (expired()) { settle(new VisionError('late')); return; }
      if (code !== 0) { settle(new VisionError('failed')); return; }
      // A copy of what came out. What read() gives back is part of it and is the
      // caller's; anything else of it is wiped here.
      const all = Buffer.concat(chunks);
      let value = null;
      try { value = read(all); } catch (_) { value = null; }
      if (!value) all.fill(0);
      settle(value ? null : new VisionError('failed'), value);
    });
    child.stdout.on('error', () => {});
    child.stdout.on('data', chunk => { size += chunk.length; if (settled || size > limit) { chunk.fill(0); settle(new VisionError('failed')); } else chunks.push(chunk); });
    child.stdin.on('error', () => {}); // it may end before it has read all
    if (signal) signal.addEventListener('abort', aborted);
    if (over()) return;
    child.stdin.end(bytes);
    if (over()) return;
    const wait = remaining ? Math.min(timeout, Math.ceil(remaining())) : timeout;
    if (remaining && wait <= 0) { settle(new VisionError('late')); return; }
    const made = setTimeout(() => settle(new VisionError('late')), wait);
    if (settled) { clearTimeout(made); return; }
    timer = made;
    if (over() || !check) return;
    const every = setInterval(() => { try { check(); } catch (error) { settle(error); } }, EVERY);
    if (settled) { clearInterval(every); return; }
    poll = every;
    over();
  });
}

// program: {file, sha}. timeout is only replaced in tests.
function createVision({file, sha, timeout = TIMEOUT}) {
  let running = 0;

  async function run(task, frame, limit, read, signal, check, remaining) {
    // The picture is wiped once it is over, whatever the outcome.
    const bytes = Buffer.from(frame, 'base64');
    try {
      if (signal && signal.aborted) throw new VisionError('canceled');
      if (!smallJpeg(bytes) || !trusted(file, sha)) throw new VisionError('failed');
      if (running >= AT_ONCE) throw new VisionError('busy');
      running++;
      // The place is free again when the program is really gone.
      return await once({start: () => spawn(file, [task], {stdio: ['pipe', 'pipe', 'ignore'], env: {}, cwd: '/', shell: false}), bytes, limit, read, timeout, remaining, signal, check, gone: () => { running--; }});
    } finally { bytes.fill(0); }
  }

  return {
    analyzer: APPLE,
    look: ({frame, signal, check}) => run('classify', frame, ANSWER, readAnswer, signal, check),
    still: ({frame, signal, check, remaining}) => run('still', frame, STILL, readStill, signal, check, remaining)
  };
}

const command = (file, args, options) => new Promise((resolve, reject) => execFile(file, args, {shell: false, maxBuffer: 1024 * 1024, ...options}, (error, out) => error ? reject(error) : resolve(out)));

// Compiles a program from its source in this folder, with Apple's compiler,
// into a folder of the settings. Returns the hash it is known by from then on.
// check(file, hash) throws if it is of no use here.
async function compile({home, folder: name, program, source, check}) {
  if (process.platform !== 'darwin') throw new Error('Local picture clues need a Mac.');
  const env = {PATH: '/usr/bin:/bin'}, folder = path.join(home, name);
  // Asked first: without the tools, swiftc would open an install window.
  try { await command('/usr/bin/xcode-select', ['-p'], {env}); } catch (_) { throw new Error('Apple\'s command line tools are missing. Install them with: xcode-select --install'); }
  fs.mkdirSync(folder, {recursive: true, mode: 0o700});
  const work = fs.mkdtempSync(path.join(folder, 'build-')), made = path.join(work, program);
  try {
    try { await command('/usr/bin/swiftc', ['-O', '-module-cache-path', path.join(work, 'cache'), '-o', made, source], {env: {...env, TMPDIR: work}, cwd: work, timeout: 600000}); }
    catch (_) { throw new Error('The program could not be compiled. Its source is ' + source); }
    fs.chmodSync(made, 0o700);
    const sha = digest(made);
    await check(made, sha);
    fs.renameSync(made, path.join(folder, program));
    return sha;
  } finally { fs.rmSync(work, {recursive: true, force: true}); }
}
const build = home => compile({home, folder: 'vision', program: PROGRAM, source: SOURCE, async check(made) {
  let answer = null;
  try { answer = readAnswer(Buffer.from(await command(made, ['check'], {env: {}, cwd: '/', timeout: 60000, killSignal: 'SIGKILL'}))); } catch (_) { /* below */ }
  if (!answer) throw new Error('Apple\'s classifier does not run on this Mac.');
}});

module.exports = {createVision, build, command, compile, trusted, programIn, smallJpeg, readAnswer, readStill, once, VisionError, APPLE, ANSWER};
