'use strict';

// Exercises scripts/tv-release.cjs against a temporary fake fork and stub TV
// commands. Nothing here touches the network, a real TV or the real fork.

var test = require('node:test');
var assert = require('node:assert/strict');
var childProcess = require('child_process');
var crypto = require('crypto');
var fs = require('fs');
var os = require('os');
var path = require('path');

var SCRIPT = path.resolve(__dirname, '..', 'scripts', 'tv-release.cjs');
var APP_ID = 'io.github.ftanborn.velvo';
var FORK_URL = 'https://github.com/velvo-test/velvo.git';
var WORKFLOW_PATH = '.github/workflows/velvo-ci.yml';
var WORKFLOW_RUNS_ENDPOINT = 'repos/velvo-test/velvo/actions/workflows/velvo-ci.yml/runs';
var release = require(SCRIPT);

function git(cwd, args) {
  return childProcess.execFileSync('git', args, {
    cwd: cwd,
    encoding: 'utf8',
    env: Object.assign({}, process.env, gitEnv()),
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
}

function gitEnv() {
  return {
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_ALLOW_PROTOCOL: 'file'
  };
}

function write(file, content, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, mode ? { mode: mode } : undefined);
}

function stub(root, file, body) {
  write(file, '#!' + process.execPath + '\n\'use strict\';\nvar fs = require(\'fs\');\nvar path = require(\'path\');\n' +
    'var world = ' + JSON.stringify(root) + ';\n' +
    'function flag(name) { return fs.existsSync(path.join(world, \'flags\', name)); }\n' +
    'function record(line) { fs.appendFileSync(path.join(world, \'calls.log\'), line + \'\\n\'); }\n' +
    body, 0o755);
}

// A fake fork (bare repo), a seed clone that pushes to it, and an operator
// checkout whose `fork` remote has a GitHub URL rewritten to the bare repo.
function makeWorld(seedFiles) {
  var root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velvo-release-test-')));
  var world = {
    root: root,
    bare: path.join(root, 'fork.git'),
    seed: path.join(root, 'seed'),
    work: path.join(root, 'work'),
    tmp: path.join(root, 'tmp'),
    flags: path.join(root, 'flags')
  };
  fs.mkdirSync(world.tmp);
  fs.mkdirSync(world.flags);

  git(root, ['init', '--quiet', '--bare', '--initial-branch=main', world.bare]);
  git(root, ['init', '--quiet', '--initial-branch=main', world.seed]);
  var files = Object.assign({
    'app/appinfo.json': JSON.stringify({ id: APP_ID, version: '1.0.0', main: 'index.html' }) + '\n',
    'app/index.html': '<!doctype html>\n',
    'app/js/main.js': 'var answer = 42;\n',
    'service/services.json': JSON.stringify({ id: APP_ID + '.stream' }) + '\n',
    'service/index.js': 'module.exports = {};\n',
    'tests/ok.test.cjs': "require('node:test')('ok', function () {});\n"
  }, seedFiles || {});
  Object.keys(files).forEach(function (name) {
    if (files[name] !== null) write(path.join(world.seed, name), files[name]);
  });
  git(world.seed, ['add', '-A']);
  git(world.seed, ['commit', '--quiet', '-m', 'PrivateCommitSubject']);
  git(world.seed, ['remote', 'add', 'origin', world.bare]);
  git(world.seed, ['push', '--quiet', 'origin', 'main']);
  world.sha = git(world.seed, ['rev-parse', 'HEAD']);

  git(root, ['clone', '--quiet', world.bare, world.work]);
  git(world.work, ['remote', 'rename', 'origin', 'fork']);
  git(world.work, ['remote', 'set-url', 'fork', FORK_URL]);
  git(world.work, ['config', 'url.file://' + world.bare + '.insteadOf', FORK_URL]);
  write(path.join(world.work, 'scripts', 'tv-release.cjs'), fs.readFileSync(SCRIPT));
  // Operator files that must survive and never reach the package.
  write(path.join(world.work, 'app', 'js', 'main.js'), 'var answer = 42; // LOCAL EDIT\n');
  write(path.join(world.work, 'dist', APP_ID + '_1.0.0_all.ipk'), 'STALE PACKAGE');
  write(path.join(world.work, 'notes.txt'), 'keep me');
  world.ci = path.join(root, 'ci.json');
  setCi(world, [workflowRun()]);

  var moveHead = "require('child_process').execFileSync('sh', ['-c', 'cd \"$1\" && git commit --quiet --allow-empty -m moved && git push --quiet origin main', 'sh', path.join(world, 'seed')]);";

  stub(root, path.join(root, 'bin', 'gh'),
    "record('gh ' + process.argv.slice(2).join(' '));\n" +
    "if (!process.argv.includes(" + JSON.stringify(WORKFLOW_RUNS_ENDPOINT) + ")) process.exit(1);\n" +
    "if (flag('gh-down')) { process.stderr.write('error connecting to https://api.github.com PrivateGitHubError\\n'); process.exit(1); }\n" +
    "if (flag('move-head-during-ci') && fs.existsSync(path.join(world, 'packaged.txt'))) { " + moveHead + " }\n" +
    "var sha = (process.argv.find(function (a) { return a.indexOf('head_sha=') === 0; }) || '').slice(9);\n" +
    "process.stdout.write(fs.readFileSync(path.join(world, 'ci.json'), 'utf8').split('HEAD_SHA').join(sha));\n");

  // ares-package: records which content it packaged and writes a deterministic IPK.
  stub(root, path.join(root, 'cli', 'bin', 'ares-package'),
    "var args = process.argv.slice(2);\n" +
    "if (args[0] === '-i') { record('ares-package -i ' + path.basename(args[1])); process.stdout.write(flag('no-service') ? 'app: " + APP_ID + "\\nservices: []\\n' : 'Package: x\\napp: " + APP_ID + "\\nservices: [\"" + APP_ID + ".stream\"]\\n'); process.exit(0); }\n" +
    "var out = args[args.indexOf('-o') + 1];\n" +
    "var dirs = args.filter(function (a, i) { return a !== '-o' && args[i - 1] !== '-o'; });\n" +
    "record('ares-package ' + dirs.map(function (d) { return path.basename(d); }).join(' ') + ' fresh=' + (fs.readdirSync(out).length === 0));\n" +
    "function walk(d) { return fs.readdirSync(d).sort().map(function (n) { var f = path.join(d, n); return fs.statSync(f).isDirectory() ? walk(f) : n + ':' + fs.readFileSync(f, 'utf8'); }).join('\\n'); }\n" +
    "var body = dirs.map(walk).join('\\n');\n" +
    "var info = JSON.parse(fs.readFileSync(path.join(dirs[0], 'appinfo.json'), 'utf8'));\n" +
    "fs.writeFileSync(path.join(out, info.id + '_' + info.version + '_all.ipk'), body);\n" +
    "fs.writeFileSync(path.join(world, 'packaged.txt'), body);\n" +
    "if (flag('extra-package')) fs.writeFileSync(path.join(out, 'other.ipk'), 'x');\n" +
    "if (flag('move-head')) { " + moveHead + " }\n" +
    "if (flag('ci-pending-after-build')) fs.writeFileSync(path.join(world, 'ci.json'), " +
    JSON.stringify(JSON.stringify(ciResponse([workflowRun({ status: 'in_progress', conclusion: null })]))) + ");\n");
  fs.symlinkSync(path.join(root, 'cli', 'bin', 'ares-package'), path.join(root, 'bin', 'ares-package'));

  // Stand-in for the Acorn bundled with the webOS CLI: rejects obvious ES2015 syntax.
  stub(root, path.join(root, 'cli', 'node_modules', 'acorn', 'bin', 'acorn'),
    "var args = process.argv.slice(2); record('acorn ' + args.filter(function (a) { return a[0] === '-'; }).join(' ') + ' ' + path.basename(args[args.length - 1]));\n" +
    "var src = fs.readFileSync(args[args.length - 1], 'utf8');\n" +
    "if (/\\b(let|const)\\s|=>/.test(src)) { process.stderr.write('Unexpected token (1:4)\\n'); process.exit(1); }\n");

  stub(root, path.join(root, 'bin', 'ares-install'),
    "record('ares-install ' + process.argv.slice(2).map(function (a) { return a.indexOf('/') === -1 ? a : path.basename(a); }).join(' '));\n" +
    "if (flag('install-fails')) { process.stderr.write('[Tips] connect to https://user:hunter2@10.0.0.7:9922/x failed PrivateInstallError 192.168.1.20\\n'); process.exit(1); }\n" +
    "var ipk = process.argv[process.argv.length - 1]; fs.writeFileSync(path.join(world, 'installed.txt'), fs.readFileSync(ipk));\n");

  stub(root, path.join(root, 'bin', 'ares-launch'),
    "var args = process.argv.slice(2); record('ares-launch ' + args.join(' '));\n" +
    "if (args.indexOf('--running') !== -1) { if (!flag('not-running')) process.stdout.write('com.webos.app.home\\n" + APP_ID + "\\n'); }\n");

  return world;
}

function workflowRun(overrides) {
  return Object.assign({
    name: 'Velvo CI', path: WORKFLOW_PATH, status: 'completed', conclusion: 'success',
    head_sha: 'HEAD_SHA', head_branch: 'main', event: 'push'
  }, overrides);
}

function ciResponse(runs) {
  return { total_count: runs.length, runs: runs };
}

function setCi(world, runs) {
  fs.writeFileSync(world.ci, JSON.stringify(ciResponse(runs)));
}

function setFlag(world, name) {
  fs.writeFileSync(path.join(world.flags, name), '');
}

function runRelease(world, args) {
  var env = Object.assign({}, process.env, gitEnv(), {
    PATH: [path.join(world.root, 'bin'), path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
    TMPDIR: world.tmp
  });
  var result = childProcess.spawnSync(process.execPath, [path.join(world.work, 'scripts', 'tv-release.cjs')].concat(args || []), {
    cwd: world.work, env: env, encoding: 'utf8', timeout: 120000
  });
  result.output = result.stdout + result.stderr;
  result.calls = fs.existsSync(path.join(world.root, 'calls.log')) ? fs.readFileSync(path.join(world.root, 'calls.log'), 'utf8').trim().split('\n') : [];
  return result;
}

function callsOf(result, command) {
  return result.calls.filter(function (line) { return line.indexOf(command + ' ') === 0; });
}

function assertCleanedUp(world) {
  assert.deepEqual(fs.readdirSync(world.tmp), [], 'temporary files and the lock are removed');
  assert.equal(fs.readFileSync(path.join(world.work, 'notes.txt'), 'utf8'), 'keep me');
  assert.equal(fs.readFileSync(path.join(world.work, 'dist', APP_ID + '_1.0.0_all.ipk'), 'utf8'), 'STALE PACKAGE');
  assert.match(fs.readFileSync(path.join(world.work, 'app', 'js', 'main.js'), 'utf8'), /LOCAL EDIT/);
}

function assertNotInstalled(result) {
  assert.deepEqual(callsOf(result, 'ares-install'), []);
  assert.deepEqual(callsOf(result, 'ares-launch'), []);
}

function removeWorld(world) {
  fs.rmSync(world.root, { recursive: true, force: true });
}

test('arguments allow only check and confirmed deploy modes', function () {
  assert.deepEqual(release.parseArgs([]), { deploy: false });
  assert.deepEqual(release.parseArgs(['--deploy', '--playback-cleared']), { deploy: true });
  assert.match(release.parseArgs(['--deploy']).error, /playback-cleared/);
  assert.match(release.parseArgs(['--playback-cleared']).error, /only used with --deploy/);
  assert.match(release.parseArgs(['--ref=feature']).error, /Unknown argument/);
  assert.match(release.parseArgs(['--deploy', '--playback-cleared', 'old.ipk']).error, /Unknown argument/);
});

test('fork URLs map to a GitHub slug', function () {
  assert.equal(release.forkSlug('https://github.com/owner/velvo.git'), 'owner/velvo');
  assert.equal(release.forkSlug('git@github.com:owner/velvo.git'), 'owner/velvo');
  assert.equal(release.forkSlug('https://token@github.com/owner/velvo'), 'owner/velvo');
  assert.equal(release.forkSlug('/tmp/fork.git'), null);
});

test('usage errors exit before contacting git, GitHub or the TV', function (t) {
  var world = makeWorld();
  t.after(function () { removeWorld(world); });
  [['--deploy'], ['--playback-cleared'], ['--ref', 'PrivateArgument'], ['--deploy', '--playback-cleared', 'old.ipk']].forEach(function (args) {
    var result = runRelease(world, args);
    assert.equal(result.status, 2, args.join(' '));
    assert.deepEqual(result.calls, []);
    assert.doesNotMatch(result.output, /PrivateArgument|old\.ipk/);
  });
  assertCleanedUp(world);
});

test('check mode builds the committed fork head only and leaves the TV alone', function (t) {
  var world = makeWorld();
  t.after(function () { removeWorld(world); });
  // An unpushed local commit and a local edit must not be packaged.
  git(world.work, ['commit', '--quiet', '--allow-empty', '-m', 'local only']);
  var result = runRelease(world, []);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, new RegExp('Revision: ' + world.sha));
  assert.match(result.output, /Node tests passed \(1 files\)/);
  assert.match(result.output, /Whitespace check passed/);
  assert.match(result.output, /ES5 check passed \(1 app scripts\)/);
  assert.match(result.output, /Release gate: success/);
  var packaged = fs.readFileSync(path.join(world.root, 'packaged.txt'));
  assert.doesNotMatch(packaged.toString(), /LOCAL EDIT/);
  assert.match(packaged.toString(), /services\.json/);
  var digest = crypto.createHash('sha256').update(packaged).digest('hex');
  assert.match(result.output, new RegExp('SHA-256: ' + digest));
  assert.deepEqual(callsOf(result, 'ares-package'), ['ares-package app service fresh=true', 'ares-package -i ' + APP_ID + '_1.0.0_all.ipk']);
  assert.deepEqual(callsOf(result, 'acorn'), ['acorn --ecma5 --silent main.js']);
  assert.ok(callsOf(result, 'gh')[0].includes(WORKFLOW_RUNS_ENDPOINT));
  assert.match(callsOf(result, 'gh')[0], new RegExp('head_sha=' + world.sha));
  assertNotInstalled(result);
  assert.doesNotMatch(result.output, /velvo-test|github\.com|fork\.git|PrivateCommitSubject/);
  assertCleanedUp(world);
});

test('check mode reports pending CI and still completes its local checks', function (t) {
  var world = makeWorld();
  t.after(function () { removeWorld(world); });
  setCi(world, [workflowRun({ status: 'queued', conclusion: null })]);
  var result = runRelease(world, []);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /Release gate: pending/);
  assert.match(result.output, /Check passed/);
  assert.equal(callsOf(result, 'ares-package').length, 2);
  assertNotInstalled(result);
  assertCleanedUp(world);
});

test('deploy installs in place, launches and verifies the exact package', function (t) {
  var world = makeWorld();
  t.after(function () { removeWorld(world); });
  setCi(world, [workflowRun({ path: WORKFLOW_PATH + '@refs/heads/main' })]);
  var result = runRelease(world, ['--deploy', '--playback-cleared']);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(callsOf(result, 'ares-install'), ['ares-install -d lg-tv ' + APP_ID + '_1.0.0_all.ipk']);
  assert.deepEqual(callsOf(result, 'ares-launch'), ['ares-launch -d lg-tv ' + APP_ID, 'ares-launch -d lg-tv --running']);
  assert.equal(result.calls.filter(function (line) { return / (-r|--remove)\b/.test(line); }).length, 0);
  assert.deepEqual(fs.readFileSync(path.join(world.root, 'installed.txt')), fs.readFileSync(path.join(world.root, 'packaged.txt')));
  // CI is checked before building and again right before installing.
  assert.equal(callsOf(result, 'gh').length, 2);
  assert.ok(result.calls.lastIndexOf(callsOf(result, 'gh')[1]) < result.calls.indexOf(callsOf(result, 'ares-install')[0]));
  assert.match(result.output, new RegExp('Deployed ' + world.sha + ' to lg-tv'));
  assertCleanedUp(world);
});

test('deploy stops before building unless CI passed for the exact revision', function (t) {
  var cases = [
    ['missing', []],
    ['missing', [workflowRun({ head_sha: 'f'.repeat(40) })]],
    ['missing', [workflowRun({ event: 'pull_request' })]],
    ['missing', [workflowRun({ head_branch: 'feature' })]],
    ['missing', [workflowRun({ name: 'Different CI' })]],
    ['missing', [workflowRun({ path: '.github/workflows/copied-ci.yml' })]],
    ['missing', [workflowRun({ path: undefined })]],
    ['pending', [workflowRun({ status: 'queued', conclusion: null })]],
    ['failed', [
      workflowRun(),
      workflowRun({ conclusion: 'failure' })
    ]],
    ['unavailable', JSON.stringify({ total_count: 2, runs: [workflowRun()] })],
    ['unavailable', 'not json']
  ];
  var world = makeWorld();
  t.after(function () { removeWorld(world); });
  cases.forEach(function (entry) {
    fs.rmSync(path.join(world.root, 'calls.log'), { force: true });
    if (typeof entry[1] === 'string') fs.writeFileSync(world.ci, entry[1]);
    else setCi(world, entry[1]);
    var result = runRelease(world, ['--deploy', '--playback-cleared']);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, new RegExp('Release gate ' + entry[0]));
    assert.deepEqual(callsOf(result, 'ares-package'), []);
    assertNotInstalled(result);
    assertCleanedUp(world);
  });

  setFlag(world, 'gh-down');
  var down = runRelease(world, ['--deploy', '--playback-cleared']);
  assert.equal(down.status, 1);
  assert.match(down.output, /Release gate unavailable/);
  assert.doesNotMatch(down.output, /PrivateGitHubError|api\.github\.com/);
});

test('deploy fails closed when the fork head or CI changes after the build', function (t) {
  ['move-head', 'move-head-during-ci', 'ci-pending-after-build'].forEach(function (name) {
    var world = makeWorld();
    t.after(function () { removeWorld(world); });
    setFlag(world, name);
    var result = runRelease(world, ['--deploy', '--playback-cleared']);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, name === 'ci-pending-after-build' ? /Release gate pending before installing/ : /moved to [0-9a-f]{7} before installing/);
    assert.match(result.output, /Nothing was installed/);
    assertNotInstalled(result);
    assertCleanedUp(world);
  });
});

test('installs are serialized and stale locks are recovered', function (t) {
  var world = makeWorld();
  t.after(function () { removeWorld(world); });
  var lock = path.join(world.tmp, 'velvo-tv-release-lg-tv.lock');
  write(path.join(lock, 'pid'), String(process.pid));
  var blocked = runRelease(world, ['--deploy', '--playback-cleared']);
  assert.equal(blocked.status, 1, blocked.output);
  assert.match(blocked.output, /Another TV install is in progress/);
  assertNotInstalled(blocked);
  assert.ok(fs.existsSync(path.join(lock, 'pid')), 'a live lock is left for its owner');
  assert.deepEqual(fs.readdirSync(world.tmp), ['velvo-tv-release-lg-tv.lock']);

  // A lock left by a process that no longer exists does not block installs.
  var dead = childProcess.spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
  write(path.join(lock, 'pid'), dead);
  var result = runRelease(world, ['--deploy', '--playback-cleared']);
  assert.equal(result.status, 0, result.output);
  assert.equal(callsOf(result, 'ares-install').length, 1);
  assertCleanedUp(world);
});

test('check failures stop before packaging', function (t) {
  var cases = [
    [{ 'tests/broken.test.cjs': "require('node:test')('PrivateTestName', function () { throw new Error('PrivateTestError'); });\n" }, /Node tests failed/],
    [{ 'app/js/main.js': 'let answer = 42;\n' }, /ES5 check failed/],
    [{ 'service/index.js': 'module.exports = {}; \n' }, /Whitespace check failed/],
    [{ 'app/appinfo.json': JSON.stringify({ id: 'PrivateManifestValue', version: '1.0.0' }) }, /app\/appinfo\.json must name io\.github\.ftanborn\.velvo/],
    [{ 'service/services.json': null }, /service\/services\.json is missing or invalid/]
  ];
  cases.forEach(function (entry) {
    var world = makeWorld(entry[0]);
    t.after(function () { removeWorld(world); });
    var result = runRelease(world, ['--deploy', '--playback-cleared']);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, entry[1]);
    assert.doesNotMatch(result.output, /PrivateTestName|PrivateTestError|PrivateManifestValue/);
    assert.deepEqual(callsOf(result, 'ares-package'), []);
    assertNotInstalled(result);
    assertCleanedUp(world);
  });
});

test('unexpected package output is rejected', function (t) {
  [['extra-package', /did not produce exactly io\.github\.ftanborn\.velvo_1\.0\.0_all\.ipk/],
    ['no-service', /must contain both io\.github\.ftanborn\.velvo and its declared service/]].forEach(function (entry) {
    var world = makeWorld();
    t.after(function () { removeWorld(world); });
    setFlag(world, entry[0]);
    var result = runRelease(world, ['--deploy', '--playback-cleared']);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, entry[1]);
    assertNotInstalled(result);
    assertCleanedUp(world);
  });
});

test('install failures stop without launching and never echo secrets or addresses', function (t) {
  var world = makeWorld();
  t.after(function () { removeWorld(world); });
  setFlag(world, 'install-fails');
  var result = runRelease(world, ['--deploy', '--playback-cleared']);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /Installing on lg-tv failed/);
  assert.deepEqual(callsOf(result, 'ares-launch'), []);
  assert.doesNotMatch(result.output, /hunter2|PrivateInstallError|10\.0\.0\.7|192\.168\.1\.20/);
  assertCleanedUp(world);
});

test('deploy reports failure when the app is not seen running', function (t) {
  var world = makeWorld();
  t.after(function () { removeWorld(world); });
  setFlag(world, 'not-running');
  var result = runRelease(world, ['--deploy', '--playback-cleared']);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /could not verify that io\.github\.ftanborn\.velvo is running/);
  assert.equal(callsOf(result, 'ares-launch').filter(function (line) { return /--running/.test(line); }).length, 5);
  assertCleanedUp(world);
});

test('an unreachable fork stops the run without printing its location', function (t) {
  var world = makeWorld();
  t.after(function () { removeWorld(world); });
  git(world.work, ['config', 'url.file://' + path.join(world.root, 'missing.git') + '.insteadOf', FORK_URL]);
  git(world.work, ['config', '--unset', 'url.file://' + world.bare + '.insteadOf']);
  var result = runRelease(world, []);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /Fetching fork\/main failed/);
  assert.doesNotMatch(result.output, /github\.com|velvo-test/);
  assert.deepEqual(callsOf(result, 'ares-package'), []);
  assertCleanedUp(world);
});

test('the whitespace check covers what the released revision adds to main', function (t) {
  var world = makeWorld();
  t.after(function () { removeWorld(world); });
  function push(file, content, message) {
    write(path.join(world.seed, file), content);
    git(world.seed, ['add', '-A']);
    git(world.seed, ['commit', '--quiet', '-m', message]);
    git(world.seed, ['push', '--quiet', 'origin', 'main']);
  }
  push('app/lib/LICENSE.txt', 'vendored\n\n', 'Vendor a file with a blank line at EOF');
  push('app/js/main.js', 'var answer = 43;\n', 'Clean change');
  var clean = runRelease(world, []);
  assert.equal(clean.status, 0, clean.output);
  assert.match(clean.output, /Whitespace check passed/);

  push('app/js/main.js', 'var answer = 44;\t\n', 'Change with trailing whitespace');
  var dirty = runRelease(world, []);
  assert.equal(dirty.status, 1, dirty.output);
  assert.match(dirty.output, /Whitespace check failed/);
  assertCleanedUp(world);
});
