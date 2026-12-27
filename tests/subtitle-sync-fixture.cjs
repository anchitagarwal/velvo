// Synthetic caption timing for the automatic sync tests. Nothing here comes
// from a real subtitle: a seeded script of utterances is rendered into
// tracks the way different translations of one film differ.
function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
const normal = r => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
const ms = value => Math.round(value * 1000) / 1000;

// count utterances from first to last seconds: runs of dialogue, pauses and
// now and then a long stretch without any.
function script(seed, {count = 1404, first = 32.913, last = 10213} = {}) {
  const r = random(seed), lines = [];
  let t = 0;
  for (let i = 0; i < count; i++) {
    const length = 0.9 + r() * 3.2, kind = r();
    lines.push([t, t + length]);
    t += length + (kind < 0.68 ? 0.08 + r() * 1.4 : kind < 0.94 ? 2 + r() * 9 : 20 + r() * 60);
  }
  const scale = (last - first - 2) / lines[count - 1][0];
  return lines.map(([start, end]) => ({start:ms(first + start * scale), end:ms(first + start * scale + (end - start))}))
    .map((line, i, all) => ({start:line.start, end:i + 1 < all.length ? Math.max(line.start + 0.3, Math.min(line.end, all[i + 1].start)) : last}));
}

// One translation: starts that wander, lines merged, split, dropped or added.
function render(lines, seed, {jitter = 0.1, merge = 0.12, split = 0.06, drop = 0.05, add = 0, shift = 0} = {}) {
  const r = random(seed), out = [];
  for (let i = 0; i < lines.length; i++) {
    if (r() < drop) continue;
    const start = lines[i].start + normal(r) * jitter;
    let end = lines[i].end;
    if (r() < merge && lines[i + 1] && lines[i + 1].start - end < 1.5) end = lines[++i].end;
    if (r() < split && end - start > 2) {
      const middle = start + (end - start) * (0.35 + r() * 0.3);
      out.push({start, end:middle}, {start:middle + 0.04, end});
    } else out.push({start, end:Math.max(end, start + 0.3)});
    if (r() < add) out.push({start:end + 0.3 + r(), end:end + 2});
  }
  return out.map(c => ({start:ms(c.start + shift), end:ms(c.end + shift)})).filter(c => c.start >= 0).sort((a, b) => a.start - b.start);
}

// ---- captions made for another speed, for the conversions of the sync

const F = 24000 / 1001;
const RATES = [F / 25, 24 / 25, 25 / F, 25 / 24, F / 24, 24 / F];
const NOISY = {jitter:0.2, merge:0.2, split:0.1, drop:0.1}, SOUNDS = {add:0.4};
const EPISODE = {count:330, first:12, last:1290}, HOUR = {count:650, first:12, last:2580};

// Captions that are right after a conversion, and the tracks of the video.
// Every one of these captions keeps its true time in the video.
function make(seed, {kind = {}, size, rate = RATES[seed % 6], refs = 2, shift = [0, 0.2, -3.1, 14, -40, 95][seed % 5]} = {}) {
  const video = script(seed + 1000, size), last = video[video.length - 1].end;
  const own = render(video, seed + 1, kind).map(c => ({truth:c.start, start:ms((c.start + shift) / rate), end:ms((c.end + shift) / rate)})).filter(c => c.start >= 0);
  return {own, video, tracks:Array.from({length:refs}, (_, i) => render(video, seed + 20000 + i * 97, kind)), duration:last + 50, rate, shift};
}
const change = (made, fn) => ({...made, own:made.own.map(fn).filter(Boolean).sort((a, b) => a.start - b.start)});
const move = (c, by) => ({truth:c.truth, start:c.start + by, end:c.end + by});
// count whole captions from an index, moved by further seconds.
function moveScene(made, from, count, by) {
  if (!(from >= 0) || from + count > made.own.length) throw new Error('Not ' + count + ' captions from ' + from);
  return change(made, (c, i) => i >= from && i < from + count ? move(c, by) : c);
}

module.exports = {random, script, render, ms, RATES, NOISY, SOUNDS, EPISODE, HOUR, make, change, move, moveScene};
