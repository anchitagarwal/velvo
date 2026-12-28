'use strict';
// Loaded before the scene facts service, with "node -r" or first in a test, so
// that the way of the real commands to Qwen3-VL can be tested without the model.
// Nothing in the service knows of this. It puts small made-up files and their
// hashes in the place of vlm/pins.json, a stand-in in the place of the sandbox,
// and lets nothing connect anywhere. What was started and tried is written down
// in the folder that SCENE_QWEN_FIXTURE names.
const child = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const folder = process.env.SCENE_QWEN_FIXTURE, note = (name, text) => fs.appendFileSync(path.join(folder, name), text + '\n');

const plainRead = fs.readFileSync, plainSpawn = child.spawn, plainStream = fs.createReadStream;
const given = file => { try { return plainRead(path.join(folder, file), 'utf8'); } catch (_) { return null; } };
fs.readFileSync = (file, ...rest) => plainRead(String(file).endsWith(path.join('vlm', 'pins.json')) ? path.join(folder, 'pins.json') : file, ...rest);
// What the model says: the text in the file "answer", or nothing for ever.
child.spawn = (file, args, options) => {
  if (file !== '/usr/bin/sandbox-exec') return plainSpawn(file, args, options);
  const answer = given('answer'), one = plainSpawn(process.execPath, ['-e', answer === null ? 'setInterval(() => {}, 1000);' : `require('fs').readFileSync(0); require('fs').writeSync(1, ${JSON.stringify(answer)});`], options);
  note('models', String(one.pid));
  return one;
};
// Something that happens while the files are checked: a command, once.
fs.createReadStream = (file, ...rest) => {
  const during = path.join(folder, 'during');
  if (String(file).endsWith('model.safetensors') && fs.existsSync(during)) {
    const args = JSON.parse(plainRead(during, 'utf8'));
    fs.rmSync(during);
    const { status } = child.spawnSync(process.execPath, [path.join(__dirname, '../companion/scene-facts/cli.js'), ...args]);
    note('done', args.join(' ') + ' ' + status);
  }
  return plainStream(file, ...rest);
};
if (process.env.SCENE_QWEN_ALONE) net.Socket.prototype.connect = function () { note('connections', 'one'); throw new Error('reached out'); };
