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
// picture anew. One lazy persistent sandboxed worker per analyzer receives
// length-prefixed binary frames on stdin, returns one framed word (or none)
// echoing a per-job random tag, and is killed with SIGKILL after five minutes
// idle or on any abort, timeout, revocation, settings change, integrity check
// failure, protocol error or shutdown. It never says why something failed.
// Before each picture and again before it is handed over, every file that was
// checked at start must still be the one it was: a bounded membership pass that
// may yield between turns, then one flat pass of stats on the very stack that
// draws the picture anew, starts the worker or writes the picture to it.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {performance} = require('node:perf_hooks');
const {types} = require('node:util');
const config = require('./config');
const {CLUES} = require('./contract');
const {createVision, trusted, programIn, readAnswer, VisionError, ANSWER} = require('./vision');

const LISTED = fs.readFileSync(path.join(__dirname, 'vlm', 'pins.json')), PINS = JSON.parse(LISTED), RUNNER = path.join(__dirname, 'vlm', 'runner.py'), NAME = 'Qwen3-VL-2B-Instruct 4-bit (MLX)';
// For one picture on the Mac, including the redraw and checks. The TV waits
// longer. One at a time, as each worker takes about two gigabytes.
const TIMEOUT = 30000, IDLE = 5 * 60 * 1000, MEMORY = 8 * 1024 ** 3, EVERY = 250;
// A frame both ways: VLM1, the random tag of the job, the length of what
// follows (big-endian), and that many bytes: a JPEG in, an answer out.
const MAGIC = Buffer.from('VLM1', 'ascii'), TAG = 16, PREFIX = 4 + TAG, HEADER = PREFIX + 4, JPEG_MIN = 100, JPEG_MAX = 400 * 1024;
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
const unref = handle => { if (handle && typeof handle.unref === 'function') handle.unref(); };
const ref = handle => { if (handle && typeof handle.ref === 'function') handle.ref(); };

// Live worker children only (removed on close). Ensures idle unref'd workers
// never outlive this Node process even if close() was not called.
const LIVE = new Set();
process.on('exit', () => {
  for (const child of LIVE) {
    try { child.kill('SIGKILL'); } catch (_) {}
  }
  LIVE.clear();
});

// Bounded streaming directory enumeration per event-loop turn (dir opens +
// dirent reads) and periodic auth rechecks (real check() reads settings and
// clients from disk). No fs.watch or persistent handles are used.
const DIR_BUDGET = 128;
const AUTH_TURNS = 4;
const READ_FLAGS = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

const allowedOwner = (uid, selfUid) => uid === 0n || uid === selfUid;
// Ancestors on the way to the runtime may be root-owned sticky directories such
// as /private/tmp; nobody else may move what belongs to this user there.
const validWayMode = (uid, mode) => !(mode & 0o022 && !(uid === 0n && mode & 0o1000));
const sameMeta = (info, entry) => info.dev === entry.dev && info.ino === entry.ino && info.mode === entry.mode && info.uid === entry.uid;
const sameStamp = (info, ref) => info.size === ref.size && info.mtimeNs === ref.mtimeNs && info.ctimeNs === ref.ctimeNs;
const validDirAccess = (entry, uid, mode, selfUid) => entry.privateHome ? (uid === selfUid && !(mode & 0o077)) : (allowedOwner(uid, selfUid) && !(mode & 0o022));
const sameFileInfo = (info, entry, selfUid) => info.isFile() && sameMeta(info, entry) && sameStamp(info, entry) && allowedOwner(info.uid, selfUid) && !(Number(info.mode) & 0o022);

function statWay(file, selfUid) {
  const info = fs.lstatSync(file, {bigint: true}), uid = info.uid, mode = Number(info.mode);
  if (!info.isDirectory() || !allowedOwner(uid, selfUid) || !validWayMode(uid, mode)) refuse();
  return Object.freeze({path: file, dev: info.dev, ino: info.ino, mode: info.mode, uid});
}

function statNode(file, selfUid, options = {}) {
  const info = fs.lstatSync(file, {bigint: true}), uid = info.uid, mode = Number(info.mode);
  const link = info.isSymbolicLink(), dir = info.isDirectory(), regular = info.isFile();
  if (options.privateHome) {
    if (!dir || uid !== selfUid || mode & 0o077) refuse();
  } else if (!allowedOwner(uid, selfUid) || (!link && mode & 0o022)) {
    refuse();
  }
  if (dir) {
    if (options.expectFile) refuse();
    const names = fs.readdirSync(file).filter(one => !options.skipPycache || one !== '__pycache__').sort();
    return Object.freeze({kind: 'dir', path: file, dev: info.dev, ino: info.ino, mode: info.mode, uid, size: info.size, mtimeNs: info.mtimeNs, ctimeNs: info.ctimeNs, privateHome: !!options.privateHome, skipPycache: !!options.skipPycache, children: new Set(names)});
  }
  if (options.expectDir) refuse();
  if (link) {
    if (options.expectFile) refuse();
    return Object.freeze({kind: 'link', path: file, dev: info.dev, ino: info.ino, mode: info.mode, uid, size: info.size, mtimeNs: info.mtimeNs, ctimeNs: info.ctimeNs, target: fs.readlinkSync(file)});
  }
  if (!regular) refuse();
  return Object.freeze({kind: 'file', path: file, dev: info.dev, ino: info.ino, mode: info.mode, uid, size: info.size, mtimeNs: info.mtimeNs, ctimeNs: info.ctimeNs});
}

function checkWay(entry, selfUid) {
  try {
    const info = fs.lstatSync(entry.path, {bigint: true});
    return info.isDirectory() && sameMeta(info, entry) && allowedOwner(info.uid, selfUid) && validWayMode(info.uid, Number(info.mode));
  } catch (_) { return false; }
}

function statDirBefore(entry, selfUid) {
  try {
    const info = fs.lstatSync(entry.path, {bigint: true});
    if (!info.isDirectory() || !sameMeta(info, entry) || !validDirAccess(entry, info.uid, Number(info.mode), selfUid)) return null;
    if (!entry.skipPycache && !sameStamp(info, entry)) return null;
    return info;
  } catch (_) { return null; }
}

function checkDirStat(entry, stamp, selfUid) {
  try {
    const info = fs.lstatSync(entry.path, {bigint: true});
    return info.isDirectory() && sameMeta(info, entry) && validDirAccess(entry, info.uid, Number(info.mode), selfUid) && sameStamp(info, entry.skipPycache ? stamp : entry);
  } catch (_) { return false; }
}

function checkFileStat(entry, selfUid) {
  try {
    const info = fs.lstatSync(entry.path, {bigint: true});
    if (!sameMeta(info, entry) || !sameStamp(info, entry)) return false;
    if (entry.kind === 'link') return info.isSymbolicLink() && allowedOwner(info.uid, selfUid) && fs.readlinkSync(entry.path) === entry.target;
    return info.isFile() && allowedOwner(info.uid, selfUid) && !(Number(info.mode) & 0o022);
  } catch (_) { return false; }
}

// Streams one regular file with O_NOFOLLOW | O_NONBLOCK and binds the SHA-256
// digest to the inventoried entry by fstatSync on the descriptor the stream
// opened, at 'open' and again at 'end' (still open then). The stream owns that
// descriptor and closes it once; this never closes it. An error, or a close
// before a matching end, fails. It resolves at 'end', with no turn after it.
function hashOf(file, entry, selfUid) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256'), stream = fs.createReadStream(file, {flags: READ_FLAGS, highWaterMark: 4 * 1024 * 1024});
    let fd = null, settled = false;
    const bound = () => { try { return typeof fd === 'number' && stream.fd === fd && sameFileInfo(fs.fstatSync(fd, {bigint: true}), entry, selfUid); } catch (_) { return false; } };
    const fail = () => { if (settled) return; settled = true; stream.destroy(); reject(new Error('changed')); };
    stream.on('error', fail);
    stream.on('close', fail);
    stream.on('open', handle => { fd = handle; if (!bound()) fail(); });
    stream.on('data', part => { if (!settled) hash.update(part); });
    stream.on('end', () => {
      if (settled) return;
      if (!bound()) { fail(); return; }
      settled = true;
      resolve(hash.digest('hex'));
    });
  });
}

// Hashes a sorted list of inventoried {name, entry} leaves. Links must name a
// sibling regular file in the same inventoried list (never an excluded cache,
// another link, or a directory). Every regular file read is fd-bound to entry.
async function hashTreeEntries(entries, selfUid) {
  const files = new Set();
  for (const {name, entry} of entries) if (entry.kind === 'file') files.add(name);
  const lines = [];
  for (const {name, entry} of entries) {
    if (entry.kind === 'link') {
      const target = entry.target;
      if (target.includes(path.sep) || !files.has(path.join(path.dirname(name), target))) refuse();
      lines.push(name + '\0->' + target + '\n');
    } else {
      lines.push(name + '\0' + await hashOf(entry.path, entry, selfUid) + '\n');
    }
  }
  return sha(lines.join(''));
}

// Exported tree pin helper for synthetic tests and pin checks: walks root once
// (excluding __pycache__), validates sibling-only symlinks, and binds each read
// to its lstat'd entry via fstatSync on the open fd.
async function treeHash(root) {
  const selfUid = BigInt(process.getuid()), entries = [];
  (function add(name) {
    const file = path.join(root, name), node = statNode(file, selfUid, {skipPycache: true});
    if (node.kind === 'dir') { for (const one of node.children) add(path.join(name, one)); return; }
    entries.push({name, entry: node});
  }(''));
  return hashTreeEntries(entries, selfUid);
}

// Flat deduplicated immutable-in-use startup inventory split into:
// - wayEntries: strict ancestors checked for identity/owner/mode (no volatile timestamps)
// - dirEntries: guarded dirs checked top-down for exact membership via bounded opendirSync
// - fileEntries: python, model files, and all library/packages files & symlinks
//
// Two-phase check: (1) prepare() checks ancestors, then streams exact directory
// membership in bounded DIR_BUDGET turns (capturing each dir's lstat just before
// reading its names so __pycache__ creation/removal in excluded trees works while
// catching concurrent mutations); (2) finalize(stamps) runs a single NON-YIELDING
// flat lstat comparison of ALL ancestors, directories, files and symlinks directly
// on look()'s synchronous stack right before still()/spawn(), with no microtask,
// await, or check() callback gap. The linear flat final lstat pause is a deliberate
// security tradeoff so nothing modified during an earlier yield can slip past
// pre-spawn or post-hash checks. No fs.watch or persistent handles are used;
// same-user TOCTOU after the final stat before the child opens a file remains unavoidable.
function buildInventory({home, interpreter, bin, python, library, packages, model}) {
  const selfUid = BigInt(process.getuid());
  const wayEntries = [], dirEntries = [], fileEntries = [];
  const seenDirs = new Map(), seenFiles = new Map(), seenWay = new Set();

  // Validate strict ancestors first so startup never traverses via untrusted ancestors.
  const rootDirs = new Set([interpreter, bin, library, packages, model]);
  if (home) rootDirs.add(home);
  for (const root of (home ? [home, interpreter, bin, python, library, packages, model] : [interpreter, bin, python, library, packages, model])) {
    for (let at = path.dirname(root), last = root; at !== last; last = at, at = path.dirname(at)) {
      if (rootDirs.has(at) || seenWay.has(at)) continue;
      seenWay.add(at);
      wayEntries.push(statWay(at, selfUid));
    }
  }

  const addDir = (file, options) => {
    const existing = seenDirs.get(file);
    if (existing) return existing;
    const entry = statNode(file, selfUid, {expectDir: true, ...options});
    seenDirs.set(file, entry);
    dirEntries.push(entry);
    return entry;
  };
  const addFile = (file, options) => {
    const existing = seenFiles.get(file);
    if (existing) return existing;
    const entry = statNode(file, selfUid, options);
    seenFiles.set(file, entry);
    fileEntries.push(entry);
    return entry;
  };

  // Top-down order: home (if installed), interpreter, bin, model, library, packages.
  if (home) addDir(home, {privateHome: true});
  addDir(interpreter, {});
  addDir(bin, {});
  const pythonEntry = addFile(python, {expectFile: true});

  if (seenDirs.has(model)) refuse();
  const modelRoot = addDir(model, {});
  const modelEntries = [];
  for (const name of modelRoot.children) {
    modelEntries.push({name, entry: addFile(path.join(model, name), {expectFile: true})});
  }

  function walk(dirEntry, prefix, list) {
    for (const name of dirEntry.children) {
      const childPath = path.join(dirEntry.path, name), rel = prefix ? path.join(prefix, name) : name;
      let child = seenDirs.get(childPath) || seenFiles.get(childPath);
      if (!child) {
        child = statNode(childPath, selfUid, {skipPycache: true});
        if (child.kind === 'dir') { seenDirs.set(childPath, child); dirEntries.push(child); }
        else { seenFiles.set(childPath, child); fileEntries.push(child); }
      }
      if (child.kind === 'dir') walk(child, rel, list);
      else list.push({name: rel, entry: child});
    }
  }
  const libEntries = [], pkgEntries = [];
  walk(addDir(library, {skipPycache: true}), '', libEntries);
  walk(addDir(packages, {skipPycache: true}), '', pkgEntries);

  Object.freeze(wayEntries);
  Object.freeze(dirEntries);
  Object.freeze(fileEntries);

  const checkAncestorsSync = () => {
    for (let i = 0; i < wayEntries.length; i++) if (!checkWay(wayEntries[i], selfUid)) return false;
    if (home && !statDirBefore(dirEntries[0], selfUid)) return false;
    return true;
  };

  // Non-yielding final flat metadata comparison of ALL entries.
  const finalize = dirStamps => {
    if (!Array.isArray(dirStamps) || dirStamps.length !== dirEntries.length) return false;
    for (let i = 0; i < wayEntries.length; i++) if (!checkWay(wayEntries[i], selfUid)) return false;
    for (let i = 0; i < dirEntries.length; i++) if (!checkDirStat(dirEntries[i], dirStamps[i], selfUid)) return false;
    for (let i = 0; i < fileEntries.length; i++) if (!checkFileStat(fileEntries[i], selfUid)) return false;
    return true;
  };

  // Strictly synchronous directory membership enumeration (no yields).
  function prepareSync() {
    if (!checkAncestorsSync()) return null;
    const dirStamps = new Array(dirEntries.length);
    for (let d = 0; d < dirEntries.length; d++) {
      const dir = dirEntries[d], before = statDirBefore(dir, selfUid);
      if (!before) return null;
      dirStamps[d] = before;
      const expected = dir.children, maxEntries = expected.size + (dir.skipPycache ? 1 : 0);
      let handle;
      try {
        handle = fs.opendirSync(dir.path, {bufferSize: DIR_BUDGET});
        let count = 0, read = 0;
        for (;;) {
          const dirent = handle.readSync();
          if (dirent === null) break;
          if (++read > maxEntries) return null;
          const name = dirent.name;
          if (!dir.skipPycache || name !== '__pycache__' || !dirent.isDirectory()) {
            if (!expected.has(name)) return null;
            count++;
          }
        }
        if (count !== expected.size) return null;
      } catch (_) {
        return null;
      } finally {
        if (handle) try { handle.closeSync(); } catch (_) {}
      }
    }
    return dirStamps;
  }

  // Bounded yielding directory membership phase (returns dirStamps; caller runs
  // finalize(dirStamps) synchronously on its own stack right before still/spawn).
  async function prepareAsync(stop) {
    if (!checkAncestorsSync()) return null;
    const dirStamps = new Array(dirEntries.length);
    let ops = 0, yields = 0;
    const yieldTurn = async () => {
      ops = 0;
      await nextTurn();
      yields++;
      if (stop && stop(yields % AUTH_TURNS === 1)) return false;
      return checkAncestorsSync();
    };
    for (let d = 0; d < dirEntries.length; d++) {
      const dir = dirEntries[d], before = statDirBefore(dir, selfUid);
      if (!before) return null;
      dirStamps[d] = before;
      const expected = dir.children, maxEntries = expected.size + (dir.skipPycache ? 1 : 0);
      let handle;
      try {
        handle = fs.opendirSync(dir.path, {bufferSize: DIR_BUDGET});
        ops++;
        let count = 0, read = 0;
        for (;;) {
          const dirent = handle.readSync();
          if (dirent === null) break;
          if (++read > maxEntries) return null;
          const name = dirent.name;
          if (!dir.skipPycache || name !== '__pycache__' || !dirent.isDirectory()) {
            if (!expected.has(name)) return null;
            count++;
          }
          if (++ops >= DIR_BUDGET && !(await yieldTurn())) return null;
        }
        if (count !== expected.size) return null;
      } catch (_) {
        return null;
      } finally {
        if (handle) try { handle.closeSync(); } catch (_) {}
      }
      if (ops >= DIR_BUDGET && d + 1 < dirEntries.length && !(await yieldTurn())) return null;
    }
    return dirStamps;
  }

  const totalDirWork = dirEntries.reduce((sum, dir) => sum + 1 + dir.children.size, 0);
  const prepare = stop => totalDirWork <= DIR_BUDGET ? prepareSync() : prepareAsync(stop);
  const checkSync = () => { const stamps = prepareSync(); return stamps !== null && finalize(stamps); };

  return {selfUid, pythonEntry, modelEntries, libEntries, pkgEntries, prepare, finalize, checkSync};
}

// Internal. id: what a permission names, with the version. still: see
// vision.js. start() gives the child. intact(stop) says whether all it runs and
// reads is still what was checked. It is asked before the picture is touched,
// again when the picture is there and the job is about to run, as that took
// time, and once more if the job then had to wait for a killed worker to be
// gone. With finalize, intact is the membership pass of the inventory: its
// stamps, or its own Promise of them when it had to yield, the only thing ever
// awaited, and finalize(stamps) is the flat pass that ends each check on the
// stack that then draws the picture anew, starts the worker or writes the
// picture to a warm one. Without finalize (createVlm), intact() is a plain
// boolean. idle: how long a worker may wait for the next picture, on the clock
// of now().
function makeVlm({id, still, start, intact, finalize = null, timeout = TIMEOUT, idle = IDLE, now = () => performance.now()}) {
  // owner: the opaque mark of the request whose picture the worker holds or last
  // looked at. Only that request can end it by leaving. reaping: killed workers
  // that are not gone yet. Until then nothing new starts.
  let inLook = false, reaping = 0, worker = null, activeCancel = null, owner = null;
  const reapWaiters = [];
  // The membership pass, asked to stop() between its turns: its stamps, a
  // Promise of them, or null (or, without finalize, true or false).
  const membership = stop => { try { return intact(stop); } catch (_) { return null; } };
  const settled = res => !(finalize && types.isPromise(res)) ? Promise.resolve(res) : res.then(value => value, () => null);
  // Ends a check: the deadline and who may ask once more after the membership
  // pass, then the flat pass of stats, then the deadline again. What comes right
  // after it on the same stack is the redraw, or the clock of the worker and
  // then the start of a new one or the picture written to a warm one.
  const seal = ({allowed, remaining, stamps}) => {
    if (remaining() <= 0) throw new VisionError('late');
    allowed();
    if (remaining() <= 0) throw new VisionError('late');
    let ok = false;
    try { ok = finalize ? stamps !== null && finalize(stamps) === true : stamps === true; } catch (_) {}
    if (remaining() <= 0) throw new VisionError('late');
    if (!ok) throw new VisionError('failed');
  };
  // At most one, as this one was asked for one.
  const read = bytes => { const ids = readAnswer(bytes); return ids && ids.length <= 1 ? ids : null; };
  const isBusy = () => inLook || reaping > 0;
  const flushWaiters = () => {
    if (reaping === 0 && !worker) {
      while (reapWaiters.length) reapWaiters.shift()();
    }
  };
  // Once no killed worker is left. Rejects at once when its request has ended
  // or its time is up, also while the timer is made: that can run code of
  // others (async_hooks), which can also let the worker be gone.
  function reaped(remaining, signal) {
    if (reaping === 0 && !worker) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let timer = null, settled = false;
      const done = error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', aborted);
        const at = reapWaiters.indexOf(gone);
        if (at >= 0) reapWaiters.splice(at, 1);
        if (error) reject(error); else resolve();
      };
      const gone = () => done(), aborted = () => done(new VisionError('canceled'));
      const ended = () => {
        if (signal && signal.aborted) done(new VisionError('canceled'));
        else if (remaining() <= 0) done(new VisionError('late'));
        return settled;
      };
      reapWaiters.push(gone);
      if (signal) signal.addEventListener('abort', aborted);
      if (ended()) return;
      const made = setTimeout(() => done(new VisionError('late')), Math.max(0, Math.ceil(remaining())));
      if (settled) { clearTimeout(made); return; }
      timer = made;
      ended();
    });
  }

  function detachIdle(w) {
    if (w.idleTimer) { clearTimeout(w.idleTimer); w.idleTimer = null; }
    w.idleUntil = null;
  }

  function armIdle(w) {
    detachIdle(w);
    if (w.closed || w.killed || worker !== w) return;
    unref(w.child);
    unref(w.child.stdin);
    unref(w.child.stdout);
    w.idleUntil = now() + idle;
    const timer = setTimeout(() => {
      if (worker === w && !w.job) killWorker(w);
    }, idle);
    unref(timer);
    // Making it can run code of others, which can kill the worker or let it be
    // gone meanwhile.
    if (w.closed || w.killed || worker !== w) { clearTimeout(timer); return; }
    w.idleTimer = timer;
  }

  function expireIdle() {
    if (worker && !worker.job && worker.idleUntil !== null && now() >= worker.idleUntil) killWorker(worker);
  }

  function clearJob(w) {
    const job = w.job;
    if (!job) return null;
    w.job = null;
    clearTimeout(job.timer);
    clearInterval(job.poll);
    if (job.signal) job.signal.removeEventListener('abort', job.aborted);
    if (job.packet) { job.packet.fill(0); job.packet = null; }
    w.chunks = [];
    w.bytes = 0;
    w.expected = null;
    return job;
  }

  function onClosed(w) {
    if (w.closed) return;
    w.closed = true;
    LIVE.delete(w.child);
    detachIdle(w);
    if (worker === w) worker = null;
    if (!inLook && !worker) owner = null;
    const job = clearJob(w);
    if (w.reaping) { w.reaping = false; reaping--; }
    if (job) job.reject(new VisionError('failed'));
    flushWaiters();
  }

  function killWorker(w, jobError) {
    if (!w) return;
    detachIdle(w);
    const job = clearJob(w);
    if (worker === w) worker = null;
    if (!inLook && !worker) owner = null;
    if (!w.closed && !w.killed) {
      w.killed = true;
      if (!w.reaping) { w.reaping = true; reaping++; }
      ref(w.child);
      // The signal before the pipes: a worker that saw its input end first
      // could exit on its own, cleanly, before the signal came.
      try { w.child.kill('SIGKILL'); } catch (_) {}
      try { if (w.child.stdin && typeof w.child.stdin.destroy === 'function') w.child.stdin.destroy(); } catch (_) {}
      try { if (w.child.stdout && typeof w.child.stdout.destroy === 'function') w.child.stdout.destroy(); } catch (_) {}
    }
    if (job) job.reject(jobError || new VisionError('failed'));
  }

  function attachWorker(child) {
    const w = {child, closed: false, killed: false, reaping: false, idleTimer: null, idleUntil: null, job: null, chunks: [], bytes: 0, expected: null};
    LIVE.add(child);
    child.once('error', () => {
      if (child.pid === undefined) onClosed(w);
      else killWorker(w, new VisionError('failed'));
    });
    child.once('close', () => onClosed(w));
    child.stdin.on('error', () => killWorker(w, new VisionError('failed')));
    child.stdout.on('error', () => killWorker(w, new VisionError('failed')));
    child.stdout.on('end', () => {
      if (w.job) killWorker(w, new VisionError('failed'));
      else if (!w.closed) killWorker(w);
    });
    child.stdout.on('data', chunk => {
      if (w.closed || w.killed) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (buf.length === 0) return;
      const job = w.job;
      // Anything unasked for retires the worker at once. Bytes after an answer in
      // the same chunk fail that answer. Later ones cannot take back an answer
      // that was given, but the worker that sent them is not used again.
      if (!job) { killWorker(w); return; }
      w.bytes += buf.length;
      if (w.bytes > HEADER + ANSWER) { killWorker(w, new VisionError('failed')); return; }
      w.chunks.push(buf);
      if (w.expected === null) {
        const head = w.chunks.length === 1 ? w.chunks[0] : Buffer.concat(w.chunks);
        // The magic and the tag of this job, as far as they came, and a length
        // that fits: anything else fails at once, without waiting for more.
        const known = Math.min(w.bytes, PREFIX);
        if (!head.subarray(0, known).equals(job.prefix.subarray(0, known))) { killWorker(w, new VisionError('failed')); return; }
        // The least the length can still be: its bytes so far, then zeros.
        let least = 0;
        for (let at = PREFIX; at < HEADER; at++) least = least * 256 + (at < w.bytes ? head[at] : 0);
        if (w.bytes > PREFIX && least > ANSWER) { killWorker(w, new VisionError('failed')); return; }
        if (w.bytes < HEADER) return;
        if (least < 1) { killWorker(w, new VisionError('failed')); return; }
        w.expected = HEADER + least;
      }
      if (w.bytes < w.expected) return;
      if (w.bytes > w.expected) { killWorker(w, new VisionError('failed')); return; }
      const full = w.chunks.length === 1 ? w.chunks[0] : Buffer.concat(w.chunks);
      const payload = full.subarray(HEADER, w.expected);
      if (job.remaining() <= 0) { killWorker(w, new VisionError('late')); return; }
      try { job.allowed(); } catch (error) { killWorker(w, error); return; }
      const ids = read(payload);
      if (!ids) { killWorker(w, new VisionError('failed')); return; }
      clearJob(w);
      armIdle(w);
      job.resolve(ids);
    });
    return w;
  }

  // The picture goes to the worker, which is started if there is none.
  // options.stamps: the membership pass of the files after the redraw.
  function runJob(jpeg, options) {
    if (!Buffer.isBuffer(jpeg) || jpeg.length < JPEG_MIN || jpeg.length > JPEG_MAX) return Promise.reject(new VisionError('failed'));
    return pick(jpeg, options);
  }

  // The deadline, the permission and the flat pass of the files for the last
  // time, and right after them, with nothing between that could take time, the
  // clock of the worker: one that waited too long is killed instead of used,
  // even if its timer is late or ran out while the picture was drawn anew, this
  // was allowed or the files were checked. Then, on this stack and with no wait,
  // the new worker starts or the warm one gets the picture. A new one starts
  // only once a killed one is gone, and then the files are checked once more
  // from the start, as that took time.
  function pick(jpeg, options) {
    try { seal(options); } catch (error) { return Promise.reject(error); }
    expireIdle();
    if (!worker && reaping > 0) return reaped(options.remaining, options.signal).then(() => again(jpeg, options));
    return send(jpeg, options);
  }

  function again(jpeg, options) {
    try {
      if (options.remaining() <= 0) throw new VisionError('late');
      options.allowed();
    } catch (error) { return Promise.reject(error); }
    return settled(membership(options.stop)).then(stamps => pick(jpeg, {...options, stamps}));
  }

  function send(jpeg, {remaining, signal, allowed, check}) {
    return new Promise((resolve, reject) => {
      let w = worker;
      if (!w) {
        // Never a second worker while a killed one is still there, and none for
        // a press that ended or ran out of time while it was checked.
        if (reaping > 0) { reject(new VisionError('busy')); return; }
        if (signal && signal.aborted) { reject(new VisionError('canceled')); return; }
        if (remaining() <= 0) { reject(new VisionError('late')); return; }
        let child;
        try { child = start(); } catch (_) { reject(new VisionError('failed')); return; }
        w = attachWorker(child);
        worker = w;
        // Starting it took time.
        try { allowed(); } catch (error) { killWorker(w); reject(error); return; }
        if (remaining() <= 0) { killWorker(w); reject(new VisionError('late')); return; }
      } else {
        detachIdle(w);
        ref(w.child);
        ref(w.child.stdin);
        ref(w.child.stdout);
      }

      const tag = crypto.randomBytes(TAG);
      const packet = Buffer.allocUnsafe(HEADER + jpeg.length);
      MAGIC.copy(packet, 0);
      tag.copy(packet, MAGIC.length);
      packet.writeUInt32BE(jpeg.length, PREFIX);
      jpeg.copy(packet, HEADER);
      jpeg.fill(0);

      const job = {
        tag, prefix: Buffer.concat([MAGIC, tag]), remaining, allowed, signal, packet, resolve, reject,
        timer: null, poll: null,
        aborted: () => killWorker(w, new VisionError('canceled'))
      };
      w.job = job;
      w.chunks = [];
      w.bytes = 0;
      w.expected = null;

      // Making a timer can run code of others (async_hooks), which can end the
      // job meanwhile, and then the timer is cleared and nothing more is done.
      const kept = (timer, clear) => {
        if (w.job === job) return true;
        clear(timer);
        reject(new VisionError('failed'));
        return false;
      };
      if (check) {
        const poll = setInterval(() => { try { check(); } catch (error) { killWorker(w, error); } }, EVERY);
        if (!kept(poll, clearInterval)) return;
        job.poll = poll;
      }
      if (signal) signal.addEventListener('abort', job.aborted);
      const doneWrite = err => {
        if (job.packet) { job.packet.fill(0); job.packet = null; }
        if (err && w.job === job) killWorker(w, new VisionError('failed'));
      };

      // Making the packet took time too. The worker gets what is left for its
      // answer, and right before the packet goes out, with nothing between that
      // could take any time, the end of the request and the deadline once more.
      if (signal && signal.aborted) { killWorker(w, new VisionError('canceled')); return; }
      const waitMs = Math.min(timeout, Math.ceil(remaining()));
      if (waitMs <= 0) { killWorker(w, new VisionError('late')); return; }
      const timer = setTimeout(() => killWorker(w, new VisionError('late')), waitMs);
      if (!kept(timer, clearTimeout)) return;
      job.timer = timer;
      if (signal && signal.aborted) { killWorker(w, new VisionError('canceled')); return; }
      if (remaining() <= 0) { killWorker(w, new VisionError('late')); return; }
      try {
        w.child.stdin.write(packet, doneWrite);
      } catch (_) {
        doneWrite(new Error('write'));
      }
    });
  }

  // owner: an opaque mark of the request, a symbol. Only invalidateIfOwned() with
  // the same one ends this picture or, after it, the worker.
  async function look({frame, signal, check = () => {}, owner: givenOwner} = {}) {
    const until = now() + timeout, remaining = () => until - now();
    // Busy while another picture is looked at or a killed worker is not gone.
    if (isBusy()) throw new VisionError('busy');
    inLook = true;
    const myOwner = typeof givenOwner === 'symbol' ? givenOwner : Symbol();
    // Claimed at once, also for the redraw, so that an earlier request that
    // leaves late cannot end this one.
    owner = myOwner;
    expireIdle();
    const cancel = new AbortController();
    activeCancel = cancel;
    const onCancel = () => {
      if (worker && owner === myOwner) killWorker(worker, new VisionError('canceled'));
    };
    cancel.signal.addEventListener('abort', onCancel, {once: true});
    const onAbort = () => cancel.abort();
    if (signal) {
      if (signal.aborted) cancel.abort();
      else signal.addEventListener('abort', onAbort);
    }
    const allowed = () => { check(); if (cancel.signal.aborted) throw new VisionError('canceled'); };
    const within = () => { if (remaining() <= 0) throw new VisionError('late'); };
    // Asked by the membership pass between its turns: true once it should stop,
    // also when this picture was ended from elsewhere.
    const stop = (auth = true) => {
      try {
        if (cancel.signal.aborted) return true;
        if (remaining() <= 0) return true;
        if (auth) check();
        return false;
      } catch (_) { return true; }
    };
    let made = null, answer, ok = false;
    try {
      if (cancel.signal.aborted) throw new VisionError('canceled');
      within();
      let stamps = membership(stop);
      if (finalize && types.isPromise(stamps)) stamps = await settled(stamps);
      // Nothing between this and the redraw. A check that fails ends a warm
      // worker too (below), as what it loaded can no longer be trusted.
      seal({allowed, remaining, stamps});
      made = await still({frame, signal: cancel.signal, check, remaining});
      made.pixels.fill(0);
      allowed();
      within();
      stamps = membership(stop);
      if (finalize && types.isPromise(stamps)) stamps = await settled(stamps);
      // Redrawing and both checks use part of the model's time. runJob() asks
      // for the deadline and the permission once more and seals the check of the
      // files right before the worker gets the picture.
      answer = await runJob(made.jpeg, {remaining, signal: cancel.signal, allowed, check, stop, stamps});
      allowed();
      within();
      ok = true;
    } finally {
      cancel.signal.removeEventListener('abort', onCancel);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (activeCancel === cancel) activeCancel = null;
      if (made) { made.pixels.fill(0); made.jpeg.fill(0); }
      if (!ok) {
        if (owner === myOwner) owner = null;
        if (worker) killWorker(worker);
      }
      inLook = false;
    }
    return answer;
  }

  // A request that left. It ends the picture and the worker only if they are
  // still its own, never those of another request that came since. Resolves
  // when the worker is gone.
  function invalidateIfOwned(marker) {
    if (typeof marker !== 'symbol' || owner !== marker) return Promise.resolve();
    owner = null;
    if (activeCancel) activeCancel.abort();
    if (worker) killWorker(worker, new VisionError('canceled'));
    if (reaping === 0 && !worker) return Promise.resolve();
    return new Promise(resolve => { reapWaiters.push(resolve); });
  }

  // Revocation, other settings and shutdown: whoever it was for, the picture
  // ends and the worker is killed. Resolves when it is gone. It can be used
  // again afterwards, with a new worker.
  function close() {
    owner = null;
    if (activeCancel) activeCancel.abort();
    if (worker) killWorker(worker, new VisionError('canceled'));
    if (reaping === 0 && !worker) return Promise.resolve();
    return new Promise(resolve => { reapWaiters.push(resolve); });
  }

  return Object.freeze({analyzer: Object.freeze({id, name: NAME}), offline: true, look, invalidateIfOwned, close});
}

// For checks on this Mac with a stand-in, as makeVlm() above. intact() is asked
// before the picture is touched, when it is about to be handed over, and after
// any wait for a killed worker. Only a plain true, given at once, counts.
// Anything else fails at once: a promise is never awaited (a rejected one is
// drained), and no other thenable is touched. No finalize of the caller is used.
function createVlm({id, still, start, intact, timeout = TIMEOUT, idle = IDLE, now = () => performance.now()}) {
  const yes = () => {
    let res;
    try { res = intact(); } catch (_) { return false; }
    if (res === true) return true;
    if (types.isPromise(res)) try { Promise.prototype.then.call(res, undefined, () => {}); } catch (_) {}
    return false;
  };
  return makeVlm({id, still, start, intact: yes, timeout, idle, now});
}

// Checks every file once, which takes some seconds, and that none has changed
// since, before each picture and right before the model gets it. interpreter: the folder that Python was unpacked to.
// packages: its site-packages. model: the folder with the model. still: as above.
async function verify({interpreter, packages, model, still}, pins, home = null) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || os.totalmem() < MEMORY) throw new Error('This picture analyzer needs a Mac with Apple silicon and 8 GB of memory.');
  let inventory;
  const python = path.join(String(interpreter), 'bin', 'python3.12'), bin = path.dirname(python), base = path.dirname(bin), library = path.join(String(interpreter), 'lib');
  try {
    // No links on the way to them, which could lead elsewhere later.
    const roots = home ? [home, base, bin, python, library, packages, model] : [base, bin, python, library, packages, model];
    if (typeof still !== 'function' || !roots.every(file => path.isAbsolute(file) && fs.realpathSync(file) === file)) refuse();
    inventory = buildInventory({home, interpreter: base, bin, python, library, packages, model});
    const names = Object.keys(pins.model).sort();
    // Plain files only, matching the pinned list exactly.
    if (inventory.modelEntries.length !== names.length || !inventory.modelEntries.every(({name}, index) => name === names[index])) refuse();
    for (const {name, entry} of inventory.modelEntries) if (await hashOf(entry.path, entry, inventory.selfUid) !== pins.model[name]) refuse();
    if (await hashOf(python, inventory.pythonEntry, inventory.selfUid) !== pins.python ||
      await hashTreeEntries(inventory.libEntries, inventory.selfUid) !== pins.library ||
      await hashTreeEntries(inventory.pkgEntries, inventory.selfUid) !== pins.packages ||
      inventory.checkSync() !== true) refuse();
  } catch (_) { refuse(); }
  const code = fs.readFileSync(RUNNER, 'utf8'), ids = Object.keys(CLUES).join();
  // Another file, prompt, sandbox or word is another analyzer, to be asked for anew.
  const id = 'qwen3vl-2b-4bit.' + sha(JSON.stringify([pins, code, ids, PROFILE, ENV])).slice(0, 12);
  const args = ['-D', 'PYTHON=' + python, '-D', 'LIBRARY=' + library, '-D', 'PACKAGES=' + packages, '-D', 'MODEL=' + model, '-p', PROFILE, python, '-I', '-S', '-B', '-X', 'pycache_prefix=/var/empty/none', '-c', code, packages, model, ids];
  return {id, still, start: () => spawn('/usr/bin/sandbox-exec', args, {stdio: ['pipe', 'pipe', 'ignore'], env: ENV, cwd: '/', shell: false}),
    intact: inventory.prepare, finalize: inventory.finalize};
}

// For checks only, with files, a program and pins of the caller's choice.
const openVlm = async (given, pins = PINS) => makeVlm(await verify(given, pins));

// The real one: the files in folder(), the pins of this version, and pictures
// drawn anew by the program that "local build" made. program: the hash of that.
// The folder has to be private to this user, now and before each picture.
async function openInstalled(program) {
  const home = folder(), file = programIn(config.HOME);
  try {
    const info = fs.lstatSync(home, {bigint: true});
    if (typeof program !== 'string' || !trusted(file, program) || !info.isDirectory() || info.uid !== BigInt(process.getuid()) || Number(info.mode) & 0o077) refuse();
  } catch (_) { refuse(); }
  const made = await verify({interpreter: path.join(home, 'interpreter'), packages: path.join(home, 'packages'), model: path.join(home, 'model'), still: createVision({file, sha: program}).still}, PINS, home);
  const vlm = makeVlm(made);
  INSTALLED.add(vlm);
  return vlm;
}

module.exports = {openInstalled, isInstalled, folder, openVlm, createVlm, treeHash, NAME, PROFILE, RUNNER, IDLE};
