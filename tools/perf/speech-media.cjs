// SPDX-License-Identifier: GPL-3.0-or-later
// Synthetic films for the speech measurements: sentences from the macOS
// speech synthesizer over generated music, effects and room noise. Runs
// offline. Everything is written to a temporary folder that close() deletes.
// Needs macOS (say) and ffmpeg. Computer voices are cleaner than actors in a
// film mix, so results are an upper bound, not an accuracy claim.
'use strict';
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {random} = require('../../tests/speech-fixture.cjs');

const RATE = 48000;
const VOICES = ['Daniel', 'Samantha', 'Karen', 'Moira', 'Fred', 'Rishi', 'Tessa', 'Kathy', 'Ralph', 'Aman'];
const SENTENCES = ['I told you not to come back here.', 'Where were you last night?', 'He was standing right there when it happened.', 'No.',
  'We have to leave now, before they find us.', 'That is not what I meant and you know it.', 'Listen to me. There is no other way out of this valley.',
  'Who gave you the key?', 'You should have called me.', 'It was raining when the train finally arrived at the station.', 'Stop it.',
  'I do not believe a single word he says anymore.', 'Maybe tomorrow.', 'The doctor said it could take weeks, perhaps longer.',
  'Give me the map and stay close.', 'Did you hear that?', 'They built this bridge three hundred years ago.', 'What do you want from me?',
  'Come on, we are almost there.', 'She never wrote back, not even once.'];

function open() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'velvo-speech-'));
  const close = () => fs.rmSync(folder, {recursive:true, force:true});
  const clips = [];
  try {
    const known = execFileSync('say', ['-v', '?']).toString();
    for (const voice of VOICES.filter(name => known.includes(name + ' '))) SENTENCES.forEach((text, i) => {
      const spoken = path.join(folder, 'clip.aiff');
      execFileSync('say', ['-v', voice, '-r', String(150 + i * 37 % 60), '-o', spoken, text]);
      const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', spoken, '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-'], {maxBuffer:1 << 26});
      const sound = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
      const top = sound.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
      let from = 0, to = sound.length;
      while (Math.abs(sound[from]) < top * 0.02) from++;
      while (Math.abs(sound[to - 1]) < top * 0.02) to--;
      clips.push(sound.subarray(from, to).map(value => value / top));
    });
    if (!clips.length) throw new Error('No voices');
  } catch (error) {
    close();
    throw new Error('Needs macOS say and ffmpeg: ' + error.message);
  }
  return {folder, clips, close};
}

function music(n, r, kind) {
  const out = new Float32Array(n), tone = (f, i) => Math.sin(2 * Math.PI * f * i / RATE);
  if (kind !== 'melody') for (let t = 0; t < n;) { // slow chords
    const long = Math.floor(RATE * (1.5 + r() * 2.5)), root = 110 * 2 ** (Math.floor(r() * 12) / 12);
    for (const m of [1, 1.25, 1.5, 2]) for (let i = 0; i < long && t + i < n; i++) {
      const env = Math.min(1, i / 4000, (long - i) / 4000);
      out[t + i] += (tone(root * m, i) + tone(root * m * 2, i) / 4 + tone(root * m * 3, i) / 9) * env * 0.12;
    }
    t += long;
  }
  if (kind !== 'chords') for (let t = 0; t < n; t += 12000) { // drums and a plucked tune
    if (t % 24000 === 0) for (let i = 0; i < 9000 && t + i < n; i++) out[t + i] += tone(60 + 80 * Math.exp(-i / 900), i) * Math.exp(-i / 2500) * 0.5;
    const f = 330 * 2 ** ([0, 3, 5, 7, 10][Math.floor(r() * 5)] / 12);
    for (let i = 0; i < 12000 && t + i < n; i++) out[t + i] += (tone(f, i) + tone(2 * f, i) / 2) * Math.min(1, i / 300) * Math.exp(-i / 9000) * 0.2;
  }
  return out;
}
function effects(n, r) {
  const out = new Float32Array(n);
  for (let t = 0; t < n;) {
    t += Math.floor(RATE * (0.5 + r() * 5));
    const long = Math.floor(RATE * (0.1 + r() * 2)), smooth = 0.02 + r() * 0.5, gain = 0.2 + r() * 0.8;
    for (let i = 0, y = 0; i < long && t + i < n; i++) { y += smooth * (r() * 2 - 1 - y); out[t + i] += y * gain * Math.min(1, i / 200) * Math.exp(-3 * i / long) / Math.sqrt(smooth) * 0.7; }
  }
  return out;
}

// Who speaks when. Each line is {start, end, clip, gain}.
function plan(clips, seed, seconds) {
  const r = random(seed), lines = [];
  for (let t = 3 + r() * 4; t < seconds - 8;) {
    const clip = clips[Math.floor(r() * clips.length)], end = t + clip.length / RATE, kind = r();
    lines.push({start:t, end, clip, gain:0.25 + r() * 0.35});
    t = end + (kind < 0.62 ? 0.15 + r() * 1.3 : kind < 0.94 ? 1.8 + r() * 6 : 12 + r() * 15);
  }
  return lines;
}
// The sound of [from, from + seconds) as {left, right}.
function sound(lines, seed, from, seconds, {speech = true, bed = null, bedGain = 0.15, effect = 0, room = 0.003} = {}) {
  const n = Math.round(seconds * RATE), left = new Float32Array(n), right = new Float32Array(n), r = random(seed * 7919 + Math.round(from));
  if (speech) for (const line of lines) {
    const at = Math.round((line.start - from) * RATE);
    if (at > n || at + line.clip.length < 0) continue;
    for (let i = Math.max(0, -at); i < line.clip.length && at + i < n; i++) { const v = line.clip[i] * line.gain; left[at + i] += v; right[at + i] += v; }
  }
  const add = (layer, gain, delay) => { for (let i = 0; i < n; i++) { left[i] += layer[i] * gain; right[i] += layer[Math.max(0, i - delay)] * gain; } };
  if (bed) add(music(n, r, bed), bedGain, 300);
  if (effect) add(effects(n, r), effect, 150);
  let y = 0;
  add(Float32Array.from({length:n}, () => { y += 0.1 * (r() * 2 - 1 - y); return y * room * 4; }), 1, 97);
  return {left, right};
}

const MIXES = {
  'clear speech':{}, 'quiet chords':{bed:'chords'}, 'loud chords':{bed:'chords', bedGain:0.45}, 'song under speech':{bed:'song', bedGain:0.25},
  'effects':{effect:0.5}, 'chords and effects':{bed:'chords', bedGain:0.2, effect:0.5}, 'room noise':{room:0.02}
};
const EMPTY = {'chords only':{bed:'chords', bedGain:0.6}, 'song only':{bed:'song', bedGain:0.6}, 'melody only':{bed:'melody', bedGain:0.6}, 'effects only':{effect:1}, 'noise only':{room:0.02}};
Object.values(EMPTY).forEach(mix => { mix.speech = false; });

module.exports = {open, plan, sound, RATE, MIXES, EMPTY};
