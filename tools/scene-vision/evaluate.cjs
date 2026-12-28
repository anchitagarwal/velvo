#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Builds the real program for local picture clues in a temporary folder, as
// "local build" does, and runs it through the real module on drawn pictures and
// on broken ones. Needs a Mac with Apple's command line tools. Prints what it
// saw: these are drawings and emoji, so it says nothing about films.
// Usage: node tools/scene-vision/evaluate.cjs [folder to keep the pictures in]
'use strict';
const assert = require('node:assert/strict');
const {execFileSync, spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createVision, build, programIn, trusted} = require('../../companion/scene-facts/vision.js');

(async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-vision-')), pictures = process.argv[2] ? path.resolve(process.argv[2]) : path.join(home, 'pictures');
  try {
    let from = Date.now();
    const sha = await build(home), file = programIn(home), raw = (task, input) => spawnSync(file, [].concat(task), {input, env: {}, cwd: '/', maxBuffer: 4e6});
    assert.ok(trusted(file, sha));
    assert.deepEqual(fs.readdirSync(path.join(home, 'vision')), ['velvo-vision'], 'nothing is left of the build');
    console.log(`Built and checked in ${((Date.now() - from) / 1000).toFixed(1)} s, ${fs.statSync(file).size} bytes`);
    fs.mkdirSync(pictures, {recursive: true});
    const painter = path.join(home, 'pictures-tool');
    execFileSync('/usr/bin/swiftc', ['-module-cache-path', path.join(home, 'cache'), '-o', painter, path.join(__dirname, 'pictures.swift')]);
    execFileSync(painter, [pictures]);

    const vision = createVision({file, sha}), names = fs.readdirSync(pictures).filter(name => name.endsWith('.jpg')).sort(), took = [];
    const right = [], missed = [], wrong = [], quiet = [];
    for (const name of names) {
      const expected = name.split('.')[0], label = name.slice(0, -4), frame = fs.readFileSync(path.join(pictures, name)).toString('base64');
      from = process.hrtime.bigint();
      const ids = await vision.look({frame});
      took.push(Number(process.hrtime.bigint() - from) / 1e6);
      if (ids.includes(expected)) right.push(label); else if (expected !== 'none') missed.push(label);
      const false_ = ids.filter(id => id !== expected);
      if (false_.length) wrong.push(label + ' -> ' + false_.join(', ')); else if (expected === 'none') quiet.push(label);
    }
    const first = took[0], sorted = took.slice().sort((a, b) => a - b), at = share => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))].toFixed(0);
    console.log(`Pictures: ${names.length}, ${right.length + missed.length} with something to name and ${names.length - right.length - missed.length} without`);
    console.log(`Named rightly: ${right.length} (${right.join(', ') || '-'})\nMissed: ${missed.length} (${missed.join(', ') || '-'})\nFalse guesses: ${wrong.length} (${wrong.join('; ') || '-'})\nRightly silent: ${quiet.length}`);
    console.log(`Time for one, with starting the program: first ${first.toFixed(0)} ms, median ${at(0.5)} ms, 95% ${at(0.95)} ms, longest ${at(1)} ms`);

    // Two at once, and a third that is turned away.
    const good = fs.readFileSync(path.join(pictures, names[0])), frame = good.toString('base64');
    const crowd = await Promise.allSettled([1, 2, 3].map(() => vision.look({frame})));
    assert.deepEqual(crowd.map(one => one.status === 'fulfilled' ? 'ok' : one.reason.code), ['ok', 'ok', 'busy']);

    // The program refuses all of this by itself, without the module before it.
    const sof = good.indexOf(Buffer.from([0xff, 0xc0])), sized = (width, height) => { const copy = Buffer.from(good); copy.writeUInt16BE(height, sof + 5); copy.writeUInt16BE(width, sof + 7); return copy; };
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const broken = {empty: Buffer.alloc(0), png, noise: Buffer.alloc(5000, 7), 'cut off': good.subarray(0, good.length >> 1), 'cut off with an end': Buffer.concat([good.subarray(0, good.length >> 1), Buffer.from([0xff, 0xd9])]),
      'header only': Buffer.concat([good.subarray(0, sof + 19), Buffer.from([0xff, 0xd9])]), 'too large': Buffer.concat([good.subarray(0, 2), Buffer.from([0xff, 0xfe, 0xff, 0xff]), Buffer.alloc(80000)]),
      'too wide': sized(20000, 180), 'too small': sized(8, 8), 'two sizes': Buffer.concat([good.subarray(0, sof), good.subarray(sof, sof + 19), good.subarray(sof)]), 'more behind it': Buffer.concat([good, Buffer.alloc(9)]), 'two pictures': Buffer.concat([good, good])};
    for (const [name, input] of Object.entries(broken)) for (const task of ['classify', 'still']) {
      const {status, stdout, stderr} = raw(task, input);
      assert.deepEqual([status, stdout.length, stderr.length], [1, 0, 0], task + ': ' + name);
    }
    for (const task of [[], ['other'], ['classify', '/etc/hosts'], ['--help']]) assert.deepEqual([raw(task, good).status, raw(task, good).stdout.length], [2, 0]);

    // The new still holds no metadata, whatever the old one held.
    const secret = 'PRIVATE-TITLE', comment = Buffer.concat([Buffer.from([0xff, 0xfe, 0, secret.length + 2]), Buffer.from(secret)]);
    const {jpeg, width, height} = await vision.still({frame: Buffer.concat([good.subarray(0, 2), comment, good.subarray(2)]).toString('base64')}), kinds = [];
    for (let i = 2; jpeg[i + 1] !== 0xda; i += 2 + jpeg.readUInt16BE(i + 2)) kinds.push(jpeg[i + 1]);
    assert.ok(!jpeg.includes(secret) && !jpeg.includes('Exif') && !jpeg.includes('JFIF') && kinds.every(kind => (kind < 0xe0 || kind > 0xef) && kind !== 0xfe));
    fs.writeFileSync(path.join(home, 'still.jpg'), jpeg);
    assert.match(execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', path.join(home, 'still.jpg')]).toString(), /pixelWidth: 320\s+pixelHeight: 180/);
    console.log(`Broken input refused: ${Object.keys(broken).length} kinds. The still has no metadata, preview ${width}x${height}`);
  } finally { fs.rmSync(home, {recursive: true, force: true}); }
})().catch(error => { console.error(error); process.exitCode = 1; });
