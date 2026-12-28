// SPDX-License-Identifier: GPL-3.0-or-later
// Makes one small picture of a paused moment from compressed HEVC video, which
// the TV cannot decode for its app, with the small program in video/main.swift.
// Off until "video on", and a permission of its own on the TV. The video comes
// from the TV over the paired connection, goes to the program on stdin, and is
// kept nowhere. No shell, no network, no file: see vision.js.
'use strict';

const path = require('node:path');
const {spawn} = require('node:child_process');
const {command, compile, once, smallJpeg, trusted, VisionError} = require('./vision');
const {readParameterSets} = require('./hevc-params');

const SOURCE = path.join(__dirname, 'video', 'main.swift'), PROGRAM = 'velvo-video';
// What a player permits, and what the bytes are. Another one is another question.
const VERSION = 1;
// The same bounds as in main.swift and in the service of the TV.
const BYTES = 8 * 1024 * 1024 + 64 * 1024, SETS = [3, 10], UNITS = 360, MAX_STAMP = 10000000, WIDTH = 4096, HEIGHT = 2304, OUT = [320, 180], JPEG = 70 * 1024;
const TIMEOUT = 5000;
// Two pictures of 64 x 64, dark and then light, in Main 10. The program has to
// turn them into the second one before it is ever used.
const SAMPLE = Buffer.from('VkhWMQBAAEAAAwACABgAKAAHAAAAEwAAAAAAAABOAACkEEABDAH//wIgAAADAJAAAAMAAAMAHpKAkEIBAQIgAAADAJAAAAMAAAMAHqAggQTZZKkkyvAWgIAAAAMAgAAADAREAcFytCJAAAAADygBrx2ADeUUXR//ZviqmwAAAEoCAdAJfhDGO/7OQUruvp/dTSfKwTmzwaV7L6Jik3YE+MJlIR8V+yMRKKqWTn2bnoTjD0eudSNAoP2Duy0CoX0BZwMm54tfggT5kA==', 'base64');

const programIn = home => path.join(home, 'video', PROGRAM);
const fail = () => { throw new VisionError('failed'); };

// What the TV sent (packHevc() in service/hevc-track.js): {width, height, stamp}
// of the picture that is to be made, or null unless it is just that, down to
// the last byte: strictly parsed VPS, SPS and PPS through rbsp_trailing_bits(),
// then the slices of whole pictures within the 10-second span. The first one is
// a place to start, and no other is, or is shown before it. Slice payloads
// beyond their NAL header and first-slice bit are left to the decoder.
function readVideo(bytes) {
  if (bytes.length < 13 || bytes.length > BYTES || bytes.toString('latin1', 0, 4) !== 'VHV1') return null;
  const [width, height, sets, units] = [4, 6, 8, 10].map(at => bytes.readUInt16BE(at)), table = 12 + sets * 2, stamps = new Set();
  let at = table + units * 8;
  if (width < 16 || width > WIDTH || height < 16 || height > HEIGHT || sets < SETS[0] || sets > SETS[1] || !units || units > UNITS || at >= bytes.length) return null;
  // One layer, and a type of the right kind.
  const type = from => bytes[from] & 0x81 || bytes[from + 1] & 0xf8 || !(bytes[from + 1] & 7) ? -1 : bytes[from] >> 1;
  const paramSets = [];
  for (let i = 0; i < sets; i++) {
    const size = bytes.readUInt16BE(12 + i * 2);
    if (size < 3 || size > bytes.length - at || type(at) !== [32, 33, 34][Math.min(i, 2)]) return null;
    paramSets.push(bytes.subarray(at, at + size));
    at += size;
  }
  let parsed;
  try { parsed = readParameterSets(paramSets); } catch (_) { return null; }
  if (parsed.width !== width || parsed.height !== height) return null;
  let stamp = 0;
  for (let i = 0; i < units; i++) {
    const size = bytes.readUInt32BE(table + i * 8), end = at + size;
    stamp = bytes.readUInt32BE(table + 4 + i * 8);
    if (size < 7 || end > bytes.length || (i ? !stamp || stamp > MAX_STAMP : stamp) || stamps.has(stamp)) return null;
    stamps.add(stamp);
    for (let kind = null, first = true; at < end; first = false) {
      const length = end - at > 6 ? bytes.readUInt32BE(at) : 0, own = length > 2 && length <= end - at - 4 ? type(at + 4) : -1;
      // The first bit after the header says that a picture begins.
      if (own < 0 || (i ? own > 5 : own < 16 || own > 21) || !first && own !== kind || (bytes[at + 6] >> 7 === 1) !== first) return null;
      kind = own;
      at += 4 + length;
    }
  }
  return at === bytes.length ? {width, height, stamp} : null;
}

// The picture that the program gives for it, or null.
function readStill(bytes, {width, height, stamp}) {
  const scale = Math.min(1, OUT[0] / width, OUT[1] / height), sides = [width, height].map(side => Math.max(1, Math.round(side * scale)));
  if (bytes.length < 108 || bytes.length > 8 + JPEG || bytes.readUInt16BE(0) !== sides[0] || bytes.readUInt16BE(2) !== sides[1] || bytes.readUInt32BE(4) !== stamp) return null;
  const jpeg = bytes.subarray(8);
  return smallJpeg(jpeg, sides) ? {width: sides[0], height: sides[1], stamp, jpeg} : null;
}

// program: {file, sha}. timeout is only replaced in tests. At most one runs at
// a time, and a second is told so at once.
function createVideo({file, sha, timeout = TIMEOUT}) {
  let running = false;
  return {
    version: VERSION,
    async decode({bytes, signal, check}) {
      const wanted = readVideo(bytes);
      if (signal && signal.aborted) throw new VisionError('canceled');
      if (!wanted || !trusted(file, sha)) fail();
      if (running) throw new VisionError('busy');
      running = true;
      return once({start: () => spawn(file, ['still'], {stdio: ['pipe', 'pipe', 'ignore'], env: {}, cwd: '/', shell: false}), bytes, limit: 8 + JPEG,
        read: out => readStill(out, wanted), timeout, signal, check, gone: () => { running = false; }});
    }
  };
}

// Compiles the program into the settings folder and tries it. Returns the hash
// it is known by from then on.
const build = home => compile({home, folder: 'video', program: PROGRAM, source: SOURCE, async check(made, sha) {
  try {
    if (await command(made, ['check'], {env: {}, cwd: '/', timeout: 60000, killSignal: 'SIGKILL'}) !== 'ok\n') fail();
    await createVideo({file: made, sha, timeout: 60000}).decode({bytes: SAMPLE});
  } catch (_) { throw new Error('This Mac cannot decode the video, or the program is not shut in as it should be.'); }
}});

module.exports = {createVideo, build, programIn, readVideo, SAMPLE, VERSION, BYTES};
