#!/usr/bin/env node
'use strict';

// Velvo release pipeline for the LG TV, run from this Mac.
//
//   node scripts/tv-release.cjs                             check only (default)
//   node scripts/tv-release.cjs --deploy --playback-cleared  build, gate and install
//
// The only release source is the current head of fork/main. The script never
// builds from the working tree, another ref or an existing IPK. Each run exports
// the committed files of that revision into a private temporary directory, runs
// the checks there, packages app and service together into a fresh dist and
// removes everything again on exit.
//
// Deploy mode additionally requires a successful push run of the "Velvo CI"
// workflow on the fork for that exact revision, the operator's confirmation
// that nobody is watching (--playback-cleared), and holds a lock so only one
// install reaches the TV at a time. Immediately before installing it checks
// again that fork/main and CI still point at the built revision and that the
// package is unchanged, and stops otherwise. The app is updated in place on
// lg-tv, launched and verified as running. It is never removed and its data is
// never cleared.

var childProcess = require('child_process');
var crypto = require('crypto');
var fs = require('fs');
var os = require('os');
var path = require('path');

var REMOTE = 'fork';
var BRANCH = 'main';
var DEVICE = 'lg-tv';
var APP_ID = 'io.github.ftanborn.velvo';
var CI_WORKFLOW = 'Velvo CI';
var CI_WORKFLOW_FILE = 'velvo-ci.yml';
var CI_WORKFLOW_PATH = '.github/workflows/' + CI_WORKFLOW_FILE;
var REPO_ROOT = path.resolve(__dirname, '..');
var LOCK_PATH = path.join(os.tmpdir(), 'velvo-tv-release-' + DEVICE + '.lock');
var VERIFY_ATTEMPTS = 5;
var VERIFY_DELAY_MS = 2000;
var MINUTE = 60 * 1000;

var USAGE = [
  'Usage:',
  '  node scripts/tv-release.cjs                             check fork/main (default)',
  '  node scripts/tv-release.cjs --deploy --playback-cleared  install fork/main on ' + DEVICE,
  '',
  'Pass --playback-cleared only after confirming nobody is watching the TV,',
  'or after obtaining current permission to interrupt.'
].join('\n');

var state = { tempDir: null, lockHeld: false, child: null };

function ReleaseError(message) {
  this.name = 'ReleaseError';
  this.message = message;
}
ReleaseError.prototype = Object.create(Error.prototype);

function fail(message) {
  throw new ReleaseError(message);
}

function log(line) {
  process.stdout.write(line + '\n');
}

function run(command, args, options) {
  options = options || {};
  return new Promise(function (resolve) {
    var env = Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }, options.env || {});
    // A parent `node --test` would otherwise switch nested test runs to its private reporter.
    delete env.NODE_TEST_CONTEXT;
    var stdout = [];
    var settled = false;
    var timedOut = false;
    var child;
    var timer;

    function finish(result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (state.child === child) state.child = null;
      resolve(result);
    }

    try {
      child = childProcess.spawn(command, args, { cwd: options.cwd || REPO_ROOT, env: env, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (error) {
      finish({ code: -1, stdout: '' });
      return;
    }
    state.child = child;
    child.stdout.on('data', function (chunk) { stdout.push(chunk); });
    child.on('error', function () {
      finish({ code: -1, stdout: '' });
    });
    child.on('close', function (code) {
      finish({
        code: timedOut || code === null ? -1 : code,
        stdout: Buffer.concat(stdout).toString('utf8')
      });
    });
    timer = setTimeout(function () {
      timedOut = true;
      child.kill('SIGTERM');
    }, options.timeout || 10 * MINUTE);
  });
}

async function runOrFail(label, command, args, options) {
  var result = await run(command, args, options);
  if (result.code !== 0) fail(label + ' failed.');
  return result.stdout;
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function parseArgs(argv) {
  var flags = {};
  argv.forEach(function (arg) {
    if (arg === '--deploy' || arg === '--playback-cleared' || arg === '--help' || arg === '-h') {
      flags[arg] = true;
    } else {
      flags.unknown = true;
    }
  });
  if (flags.unknown) return { error: 'Unknown argument.' };
  if (flags['--help'] || flags['-h']) return { help: true };
  if (flags['--playback-cleared'] && !flags['--deploy']) return { error: '--playback-cleared is only used with --deploy.' };
  if (flags['--deploy'] && !flags['--playback-cleared']) {
    return { error: 'Deploying needs --playback-cleared: confirm nobody is watching the TV, or obtain current permission to interrupt.' };
  }
  return { deploy: !!flags['--deploy'] };
}

function forkSlug(url) {
  var match = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url || '');
  return match ? match[1] + '/' + match[2] : null;
}

function isSha(value) {
  return /^[0-9a-f]{40}$/.test(value);
}

async function fetchForkHead() {
  await runOrFail('Fetching ' + REMOTE + '/' + BRANCH, 'git', [
    'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', REMOTE,
    '+refs/heads/' + BRANCH + ':refs/remotes/' + REMOTE + '/' + BRANCH
  ], { timeout: 5 * MINUTE });
  var sha = (await runOrFail('Reading ' + REMOTE + '/' + BRANCH, 'git', ['rev-parse', '--verify', '--quiet', 'refs/remotes/' + REMOTE + '/' + BRANCH + '^{commit}'])).trim();
  if (!isSha(sha)) fail('Could not resolve ' + REMOTE + '/' + BRANCH + ' to a commit.');
  return sha;
}

async function remoteHead() {
  var ref = 'refs/heads/' + BRANCH;
  var output = await runOrFail('Checking the head of ' + REMOTE + '/' + BRANCH, 'git', ['ls-remote', '--heads', REMOTE, ref], { timeout: 2 * MINUTE });
  var fields = output.trim().split('\t');
  if (fields.length !== 2 || fields[1] !== ref || !isSha(fields[0])) fail('Could not read a single head for ' + REMOTE + '/' + BRANCH + '.');
  return fields[0];
}

// Returns success, missing, pending, failed or unavailable for the exact revision.
async function ciGate(sha) {
  var configured = await run('git', ['config', '--get-all', 'remote.' + REMOTE + '.url']);
  var slug = configured.code === 0 ? forkSlug(configured.stdout.trim()) : null;
  if (!slug) return { status: 'unavailable', detail: 'the ' + REMOTE + ' remote is not a GitHub repository' };
  var result = await run('gh', [
    'api', '--hostname', 'github.com', '--method', 'GET', 'repos/' + slug + '/actions/workflows/' + CI_WORKFLOW_FILE + '/runs',
    '-f', 'head_sha=' + sha, '-f', 'event=push', '-f', 'branch=' + BRANCH, '-f', 'per_page=100',
    '--jq', '{total_count, runs: [.workflow_runs[] | {name, path, status, conclusion, head_sha, head_branch, event}]}'
  ], { timeout: 2 * MINUTE });
  if (result.code !== 0) return { status: 'unavailable', detail: 'GitHub did not return the workflow runs' };
  var response;
  try {
    response = JSON.parse(result.stdout);
  } catch (error) {
    return { status: 'unavailable', detail: 'GitHub returned an unreadable response' };
  }
  if (!response || !Array.isArray(response.runs) || response.total_count !== response.runs.length) {
    return { status: 'unavailable', detail: 'GitHub returned an incomplete workflow run list' };
  }
  var runs = response.runs.filter(function (entry) {
    return entry && entry.name === CI_WORKFLOW && typeof entry.path === 'string' && entry.path.split('@')[0] === CI_WORKFLOW_PATH &&
      entry.head_sha === sha && entry.event === 'push' && entry.head_branch === BRANCH;
  });
  if (!runs.length) return { status: 'missing', detail: 'no ' + CI_WORKFLOW + ' push run for this revision' };
  if (runs.some(function (entry) { return entry.status !== 'completed'; })) return { status: 'pending', detail: CI_WORKFLOW + ' is still running' };
  if (runs.some(function (entry) { return entry.conclusion !== 'success'; })) return { status: 'failed', detail: CI_WORKFLOW + ' did not succeed' };
  return { status: 'success', detail: CI_WORKFLOW + ' passed' };
}

async function exportRevision(sha, dir) {
  var archive = path.join(state.tempDir, 'source.tar');
  await runOrFail('Exporting ' + sha.slice(0, 7), 'git', ['archive', '--format=tar', '--output=' + archive, sha], { timeout: 5 * MINUTE });
  fs.mkdirSync(dir, { mode: 0o700 });
  await runOrFail('Unpacking the export', 'tar', ['-xf', archive, '-C', dir], { timeout: 5 * MINUTE });
  fs.rmSync(archive, { force: true });
}

function listFiles(dir, test) {
  var found = [];
  if (!fs.existsSync(dir)) return found;
  fs.readdirSync(dir, { withFileTypes: true }).forEach(function (entry) {
    var full = path.join(dir, entry.name);
    if (entry.isDirectory()) found = found.concat(listFiles(full, test));
    else if (entry.isFile() && test(entry.name)) found.push(full);
  });
  return found.sort();
}

function readJson(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    fail(label + ' is missing or invalid in this revision.');
  }
}

async function runChecks(sha, source) {
  var tests = listFiles(path.join(source, 'tests'), function (name) { return /\.test\.cjs$/.test(name); });
  if (!tests.length) fail('No tests were found in this revision.');
  await runOrFail('Node tests', process.execPath, ['--test', '--test-reporter=tap'].concat(tests.map(function (file) { return path.relative(source, file); })), { cwd: source, timeout: 15 * MINUTE });
  log('Node tests passed (' + tests.length + ' files).');

  // What this revision brings to main (against its first parent), like `git diff --check`
  // before committing. Older vendored files are not rechecked on every release.
  var parent = await run('git', ['rev-parse', '--verify', '--quiet', sha + '^1']);
  var base = parent.code === 0 ? parent.stdout.trim() :
    (await runOrFail('Preparing the whitespace check', 'git', ['hash-object', '-t', 'tree', '/dev/null'])).trim();
  await runOrFail('Whitespace check', 'git', ['diff', '--check', base, sha]);
  log('Whitespace check passed.');

  var acorn = acornPath();
  var scripts = listFiles(path.join(source, 'app', 'js'), function (name) { return /\.js$/.test(name); });
  if (!scripts.length) fail('No app scripts were found in this revision.');
  for (var i = 0; i < scripts.length; i++) {
    await runOrFail('ES5 check', process.execPath, [acorn, '--ecma5', '--silent', scripts[i]], { cwd: source, timeout: 2 * MINUTE });
  }
  log('ES5 check passed (' + scripts.length + ' app scripts).');
}

function findOnPath(name) {
  var dirs = (process.env.PATH || '').split(path.delimiter);
  for (var i = 0; i < dirs.length; i++) {
    var candidate = path.join(dirs[i], name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch (error) {
      // keep looking
    }
  }
  return null;
}

// The webOS CLI bundles Acorn next to ares-package.
function acornPath() {
  var packager = findOnPath('ares-package');
  if (!packager) fail('ares-package was not found on PATH.');
  var cliRoot = path.resolve(path.dirname(fs.realpathSync(packager)), '..');
  var acorn = path.join(cliRoot, 'node_modules', 'acorn', 'bin', 'acorn');
  if (!fs.existsSync(acorn)) fail('The Acorn parser bundled with the webOS CLI was not found.');
  return acorn;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

async function buildPackage(source) {
  var appInfo = readJson(path.join(source, 'app', 'appinfo.json'), 'app/appinfo.json');
  var services = readJson(path.join(source, 'service', 'services.json'), 'service/services.json');
  if (!appInfo || appInfo.id !== APP_ID) fail('app/appinfo.json must name ' + APP_ID + '.');
  if (!/^[0-9]+(\.[0-9]+){0,2}$/.test(String(appInfo.version))) fail('app/appinfo.json has an invalid version.');
  if (!services || typeof services.id !== 'string' || services.id.indexOf(APP_ID + '.') !== 0) fail('service/services.json must name a ' + APP_ID + ' service.');

  var dist = path.join(state.tempDir, 'dist');
  fs.mkdirSync(dist, { mode: 0o700 });
  await runOrFail('Packaging', 'ares-package', [path.join(source, 'app'), path.join(source, 'service'), '-o', dist], { cwd: source, timeout: 10 * MINUTE });

  var expected = APP_ID + '_' + appInfo.version + '_all.ipk';
  var produced = fs.readdirSync(dist);
  if (produced.length !== 1 || produced[0] !== expected) fail('Packaging did not produce exactly ' + expected + '.');
  var file = path.join(dist, expected);

  // The package must hold this app and its service together.
  var info = await runOrFail('Reading the package', 'ares-package', ['-i', file], { cwd: source, timeout: 2 * MINUTE });
  var lines = info.split('\n').map(function (line) { return line.trim(); });
  var servicesLine = lines.filter(function (line) { return line.indexOf('services:') === 0; })[0] || '';
  if (lines.indexOf('app: ' + APP_ID) === -1 || servicesLine.indexOf('"' + services.id + '"') === -1) {
    fail('The package must contain both ' + APP_ID + ' and its declared service.');
  }
  return { file: file, name: expected, version: String(appInfo.version), bytes: fs.statSync(file).size, digest: sha256(file) };
}

function pidAlive(pid) {
  if (!(pid > 0)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function acquireLock() {
  for (var attempt = 0; attempt < 2; attempt++) {
    try {
      fs.mkdirSync(LOCK_PATH, { mode: 0o700 });
      fs.writeFileSync(path.join(LOCK_PATH, 'pid'), String(process.pid) + '\n', { mode: 0o600 });
      state.lockHeld = true;
      return;
    } catch (error) {
      if (error.code !== 'EEXIST') fail('Could not create the install lock.');
    }
    var owner = 0;
    var age = 0;
    try {
      owner = parseInt(fs.readFileSync(path.join(LOCK_PATH, 'pid'), 'utf8'), 10);
    } catch (error) {
      owner = 0;
    }
    try {
      age = Date.now() - fs.statSync(LOCK_PATH).mtimeMs;
    } catch (error) {
      age = 0;
    }
    // A lock whose owner has exited is stale. A lock without an owner is only
    // stale once it is old enough that its creator cannot still be writing it.
    if (pidAlive(owner) || (!owner && age < MINUTE)) {
      fail('Another TV install is in progress' + (owner ? ' (process ' + owner + ')' : '') + '. Try again after it finishes.');
    }
    // Remove it only if it still names the same exited owner, so a lock that
    // another run has just taken over is left alone.
    var current = 0;
    try {
      current = parseInt(fs.readFileSync(path.join(LOCK_PATH, 'pid'), 'utf8'), 10);
    } catch (error) {
      current = 0;
    }
    if (current !== owner) fail('Another TV install is in progress. Try again after it finishes.');
    fs.rmSync(LOCK_PATH, { recursive: true, force: true });
  }
  fail('Could not take the install lock.');
}

function releaseLock() {
  if (!state.lockHeld) return;
  state.lockHeld = false;
  try {
    var owner = parseInt(fs.readFileSync(path.join(LOCK_PATH, 'pid'), 'utf8'), 10);
    if (owner === process.pid) fs.rmSync(LOCK_PATH, { recursive: true, force: true });
  } catch (error) {
    // nothing left to release
  }
}

function cleanup() {
  releaseLock();
  if (state.tempDir) {
    try {
      fs.rmSync(state.tempDir, { recursive: true, force: true });
    } catch (error) {
      process.stderr.write('Could not remove a temporary directory.\n');
    }
    state.tempDir = null;
  }
}

async function confirmHead(sha, when) {
  var head = await remoteHead();
  if (head !== sha) fail(REMOTE + '/' + BRANCH + ' moved to ' + head.slice(0, 7) + ' ' + when + '. Nothing was installed. Run the release again.');
}

async function install(sha, pkg) {
  log('Taking the install lock for ' + DEVICE + '...');
  acquireLock();
  var gate = await ciGate(sha);
  if (gate.status !== 'success') fail('Release gate ' + gate.status + ' before installing: ' + gate.detail + '. Nothing was installed.');
  if (sha256(pkg.file) !== pkg.digest) fail('The package changed after it was built. Nothing was installed.');
  // Read the branch tip after the CI query so pushes during that query stop the install.
  await confirmHead(sha, 'before installing');
  log('Release gate confirmed again: ' + REMOTE + '/' + BRANCH + ' is still ' + sha.slice(0, 7) + ' and ' + CI_WORKFLOW + ' passed.');

  log('Installing in place on ' + DEVICE + '...');
  await runOrFail('Installing on ' + DEVICE, 'ares-install', ['-d', DEVICE, pkg.file], { timeout: 10 * MINUTE });
  log('Launching ' + APP_ID + '...');
  await runOrFail('Launching on ' + DEVICE, 'ares-launch', ['-d', DEVICE, APP_ID], { timeout: 3 * MINUTE });

  for (var attempt = 1; attempt <= VERIFY_ATTEMPTS; attempt++) {
    var running = await run('ares-launch', ['-d', DEVICE, '--running'], { timeout: MINUTE });
    var ids = running.stdout.split(/\s+/);
    if (running.code === 0 && ids.indexOf(APP_ID) !== -1) {
      log('Verified ' + APP_ID + ' is running on ' + DEVICE + '.');
      return;
    }
    if (attempt < VERIFY_ATTEMPTS) await sleep(VERIFY_DELAY_MS);
  }
  fail('Installed and launched, but could not verify that ' + APP_ID + ' is running on ' + DEVICE + '.');
}

async function main(argv) {
  var options = parseArgs(argv);
  if (options.help) {
    log(USAGE);
    return 0;
  }
  if (options.error) {
    process.stderr.write(options.error + '\n\n' + USAGE + '\n');
    return 2;
  }

  log('Mode: ' + (options.deploy ? 'deploy to ' + DEVICE : 'check only'));
  var sha = await fetchForkHead();
  log('Revision: ' + sha + ' (' + REMOTE + '/' + BRANCH + ')');

  if (options.deploy) {
    var gate = await ciGate(sha);
    if (gate.status !== 'success') fail('Release gate ' + gate.status + ': ' + gate.detail + '. Nothing was built or installed.');
    await confirmHead(sha, 'before building');
    log('Release gate: ' + gate.detail + '.');
  }

  state.tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velvo-release-'));
  var source = path.join(state.tempDir, 'source');
  await exportRevision(sha, source);
  log('Exported committed files of ' + sha.slice(0, 7) + ' to a private temporary directory.');

  await runChecks(sha, source);
  var pkg = await buildPackage(source);
  log('Package: ' + pkg.name + ' (' + pkg.bytes + ' bytes)');
  log('SHA-256: ' + pkg.digest);

  if (!options.deploy) {
    var status = await ciGate(sha);
    await confirmHead(sha, 'during the check');
    log('Release gate: ' + status.status + ' (' + status.detail + ').');
    log('Check passed for ' + sha.slice(0, 7) + '. The TV was not contacted. The package will be removed.');
    return 0;
  }

  await install(sha, pkg);
  log('Deployed ' + sha + ' to ' + DEVICE + ' (package SHA-256 ' + pkg.digest + ').');
  return 0;
}

function onSignal(signal) {
  if (state.child) {
    try {
      state.child.kill('SIGTERM');
    } catch (error) {
      // already gone
    }
  }
  process.stderr.write('Stopped by ' + signal + '. Cleaning up.\n');
  cleanup();
  process.exit(130);
}

if (require.main === module) {
  process.umask(0o077);
  process.on('exit', cleanup);
  ['SIGINT', 'SIGTERM', 'SIGHUP'].forEach(function (signal) { process.on(signal, onSignal); });
  main(process.argv.slice(2)).then(function (code) {
    cleanup();
    process.exitCode = code;
  }, function (error) {
    var message = error instanceof ReleaseError ? error.message : 'Unexpected release error.';
    process.stderr.write(message + '\n');
    cleanup();
    process.exitCode = 1;
  });
}

module.exports = { parseArgs: parseArgs, forkSlug: forkSlug };
