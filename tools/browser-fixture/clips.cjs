// SPDX-License-Identifier: GPL-3.0-or-later
// Shared by the fixtures that play real video in Chrome: clips whose pictures
// carry their own number, and ports that Chrome can be confined to.
'use strict';
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const http = require('node:http');
const path = require('node:path');

const BITS = 12, SECONDS = 40;
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

// ---- clips. The number is drawn twice, the second time inverted.

function clip(folder, name, {rate = '24', size = '1280x720', gop = 48, bitrate = '4M', seconds = SECONDS, noise = 14, drop = null, input = [], output = []} = {}) {
  const file = path.join(folder, name + '.mp4'), box = +size.split('x')[0] / 16;
  const drawn = [[0, 1], [1, 0]].flatMap(([row, value]) => Array.from({length:BITS}, (_, bit) =>
    `drawbox=x=${bit * box}:y=${row * box}:w=${box}:h=${box}:color=white:t=fill:enable='eq(mod(floor(n/${2 ** bit}),2),${value})'`));
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=black:s=${size}:r=${rate}:d=${seconds}`, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-shortest', ...input,
    '-vf', [`drawbox=y=${box * 2}:w=iw:h=ih:color=gray:t=fill`, `noise=alls=${noise}:allf=t`, ...drawn, ...(drop ? [drop] : [])].join(','),
    '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', bitrate, '-maxrate', bitrate, '-bufsize', bitrate, '-pix_fmt', 'yuv420p', '-g', String(gop), '-sc_threshold', '0',
    '-c:a', 'aac', '-b:a', '128k', ...(drop ? ['-fps_mode', 'passthrough'] : []), '-movflags', '+faststart', ...output, file], {stdio:['ignore', 'ignore', 'inherit']});
  return file;
}
function readNumber(jpeg, width, height) {
  const gray = execFileSync('ffmpeg', ['-v', 'error', '-f', 'mjpeg', '-i', '-', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], {input:jpeg, maxBuffer:1 << 24});
  assert.equal(gray.length, width * height, 'the stated size is that of the JPEG');
  const box = width / 16, bit = (column, row) => gray[Math.floor((row + 0.5) * box) * width + Math.floor((column + 0.5) * box)] > 127;
  let number = 0;
  for (let i = 0; i < BITS; i++) {
    assert.notEqual(bit(i, 0), bit(i, 1), 'a readable number');
    if (bit(i, 0)) number += 2 ** i;
  }
  return number;
}

// Chrome is confined to ports known beforehand, but a relay takes any free
// one. In this process relays get theirs from a list.
async function relayPorts(count) {
  const servers = Array.from({length:count}, () => http.createServer()), ports = await Promise.all(servers.map(listen));
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  return ports;
}
const poolOf = [];
const plainListen = http.Server.prototype.listen;
http.Server.prototype.listen = function (port, ...rest) { return plainListen.call(this, port === 0 && poolOf.length ? poolOf.shift() : port, ...rest); };

module.exports = {clip, readNumber, listen, relayPorts, poolOf};
