'use strict';
// Loaded before the scene facts service, with "node -r" or first in a test, so
// that the way of the real commands to Qwen3-VL can be tested without the model.
// Nothing in the service knows of this. It puts small made-up files and their
// hashes in the place of vlm/pins.json, a stand-in persistent binary-framed
// worker in the place of the sandbox, and lets nothing connect anywhere. What
// was started and tried is written down in the folder that SCENE_QWEN_FIXTURE
// names.
const child = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const folder = process.env.SCENE_QWEN_FIXTURE, note = (name, text) => fs.appendFileSync(path.join(folder, name), text + '\n');

const plainRead = fs.readFileSync, plainSpawn = child.spawn, plainStream = fs.createReadStream;
fs.readFileSync = (file, ...rest) => plainRead(String(file).endsWith(path.join('vlm', 'pins.json')) ? path.join(folder, 'pins.json') : file, ...rest);

// Persistent binary-framed stand-in worker. On each VLM1 request frame it reads
// the current "answer" file: if absent, it hangs without replying; otherwise it
// echoes the 16-byte tag with that payload and stays alive for the next frame.
const WORKER = `
const fs = require('node:fs');
const path = require('node:path');
const folder = ${JSON.stringify(folder)};
const MAGIC = Buffer.from('VLM1', 'ascii');
let buf = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 24) {
    if (!buf.subarray(0, 4).equals(MAGIC)) process.exit(1);
    const len = buf.readUInt32BE(20);
    if (buf.length < 24 + len) return;
    const tag = Buffer.from(buf.subarray(4, 20));
    buf = buf.subarray(24 + len);
    let answer = null;
    try { answer = fs.readFileSync(path.join(folder, 'answer'), 'utf8'); } catch (_) {}
    if (answer === null) return;
    const body = Buffer.from(answer, 'latin1');
    const head = Buffer.alloc(24);
    MAGIC.copy(head, 0);
    tag.copy(head, 4);
    head.writeUInt32BE(body.length, 20);
    process.stdout.write(Buffer.concat([head, body]));
  }
});
process.stdin.resume();
`;

child.spawn = (file, args, options) => {
  if (file !== '/usr/bin/sandbox-exec') return plainSpawn(file, args, options);
  const one = plainSpawn(process.execPath, ['-e', WORKER], options);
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
