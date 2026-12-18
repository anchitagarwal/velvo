/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const MAX_INDEX_SIZE = 16 * 1024 * 1024;
const MAX_BOXES = 4096;
const MAX_ENTRIES = 1000000;

function requireIndex(condition) {
  if (!condition) throw new Error('Invalid MP4 sample index');
}

function uint64(bytes, offset) {
  return bytes.readUInt32BE(offset) * 4294967296 + bytes.readUInt32BE(offset + 4);
}

function child(boxes, type) {
  const matches = boxes.filter(box => box.type === type);
  requireIndex(matches.length <= 1);
  return matches[0];
}

function payload(box, length) {
  requireIndex(box && box.end - box.start >= length);
  return box.start;
}

function table(bytes, box, stride) {
  const start = payload(box, 8);
  const count = bytes.readUInt32BE(start + 4);
  requireIndex(bytes[start] === 0 && count > 0 && count <= MAX_ENTRIES);
  payload(box, 8 + count * stride);
  return {start: start + 8, count};
}

function timescale(bytes, box) {
  const version = bytes[payload(box, 1)];
  requireIndex(version <= 1);
  const scale = bytes.readUInt32BE(payload(box, version ? 24 : 16) + (version ? 20 : 12));
  requireIndex(scale > 0);
  return scale;
}

function mediaTarget(bytes, seconds, scale, movie, track, children) {
  const edits = child(track, 'edts');
  if (!edits) return Math.floor(seconds * scale);

  const edit = child(children(edits), 'elst');
  const start = payload(edit, 8);
  const version = bytes[start];
  const count = bytes.readUInt32BE(start + 4);
  const stride = version ? 20 : 12;
  requireIndex(version <= 1 && count > 0 && count <= 2);
  payload(edit, 8 + count * stride);
  const movieScale = timescale(bytes, child(movie, 'mvhd'));
  let movieTime = seconds * movieScale;
  let target = null;
  for (let i = 0; i < count; i++) {
    const row = start + 8 + i * stride;
    const duration = version ? uint64(bytes, row) : bytes.readUInt32BE(row);
    const media = version ? bytes.readInt32BE(row + 8) * 4294967296 + bytes.readUInt32BE(row + 12) : bytes.readInt32BE(row + 4);
    requireIndex(Number.isSafeInteger(duration) && Number.isSafeInteger(media) && duration > 0 &&
      bytes.readUInt32BE(row + stride - 4) === 65536 && (i === count - 1 ? media >= 0 : media === -1));
    if (media >= 0 && movieTime >= 0 && movieTime < duration) target = Math.floor(media + movieTime / movieScale * scale);
    movieTime -= duration;
  }
  return target;
}

function sampleOffset(bytes, tables, target, total, includeSample) {
  const sizeBox = child(tables, 'stsz');
  const sizeStart = payload(sizeBox, 12);
  const fixedSize = bytes.readUInt32BE(sizeStart + 4);
  const samples = bytes.readUInt32BE(sizeStart + 8);
  requireIndex(bytes[sizeStart] === 0 && samples > 0 && samples <= MAX_ENTRIES);
  if (!fixedSize) payload(sizeBox, 12 + samples * 4);

  const timing = table(bytes, child(tables, 'stts'), 8);
  let timedSamples = 0;
  let time = 0;
  let sample = 0;
  for (let i = 0; i < timing.count; i++) {
    const row = timing.start + i * 8;
    const count = bytes.readUInt32BE(row);
    const delta = bytes.readUInt32BE(row + 4);
    const end = time + count * delta;
    requireIndex(count > 0 && delta > 0 && count <= samples - timedSamples && Number.isSafeInteger(end));
    if (!sample && target < end) sample = timedSamples + Math.floor((target - time) / delta) + 1;
    timedSamples += count;
    time = end;
  }
  requireIndex(timedSamples === samples && sample > 0 && sample <= samples);

  const syncBox = child(tables, 'stss');
  if (syncBox) {
    const sync = table(bytes, syncBox, 4);
    let previous = 0;
    let last = 0;
    for (let i = 0; i < sync.count; i++) {
      const current = bytes.readUInt32BE(sync.start + i * 4);
      requireIndex(current > last && current <= samples);
      if (current <= sample) previous = current;
      last = current;
    }
    requireIndex(previous > 0);
    sample = previous;
  }

  const mapping = table(bytes, child(tables, 'stsc'), 12);
  const wide = child(tables, 'co64');
  const narrow = child(tables, 'stco');
  requireIndex(!!wide !== !!narrow);
  const stride = wide ? 8 : 4;
  const offsets = table(bytes, wide || narrow, stride);
  requireIndex(bytes.readUInt32BE(mapping.start) === 1);
  let mappedSamples = 0;
  let chunk = 0;
  let firstSample = 0;
  let chunkSamples = 0;
  let description = 0;
  for (let i = 0; i < mapping.count; i++) {
    const row = mapping.start + i * 12;
    const first = bytes.readUInt32BE(row);
    const next = i + 1 < mapping.count ? bytes.readUInt32BE(row + 12) : offsets.count + 1;
    const perChunk = bytes.readUInt32BE(row + 4);
    requireIndex(first < next && next <= offsets.count + 1 && perChunk > 0 && bytes.readUInt32BE(row + 8) > 0);
    const count = (next - first) * perChunk;
    requireIndex(count <= samples - mappedSamples);
    if (!chunk && sample <= mappedSamples + count) {
      const withinRun = sample - mappedSamples - 1;
      chunk = first + Math.floor(withinRun / perChunk);
      firstSample = sample - withinRun % perChunk;
      chunkSamples = perChunk;
      description = bytes.readUInt32BE(row + 8);
    }
    mappedSamples += count;
  }
  requireIndex(mappedSamples === samples && chunk > 0);

  const row = offsets.start + (chunk - 1) * stride;
  const offset = wide ? uint64(bytes, row) : bytes.readUInt32BE(row);
  requireIndex(Number.isSafeInteger(offset) && offset >= bytes.length && offset < total);
  let before = fixedSize * (sample - firstSample);
  let length = fixedSize * chunkSamples;
  if (!fixedSize) {
    for (let i = firstSample; i < firstSample + chunkSamples; i++) {
      const size = bytes.readUInt32BE(sizeStart + 12 + (i - 1) * 4);
      requireIndex(size > 0);
      if (i < sample) before += size;
      length += size;
    }
  }
  requireIndex(Number.isSafeInteger(length) && length <= total - offset);
  if (includeSample) {
    const size = fixedSize || bytes.readUInt32BE(sizeStart + 12 + (sample - 1) * 4);
    requireIndex(size > 0 && offset + before + size <= total);
    return {offset:offset + before, size, description};
  }
  return offset + before;
}

// This maps decode time to a sync sample for prefetch. The native player owns
// the presentation timeline (including composition offsets) and actual seek.
function resumeLocation(bytes, seconds, total, validateSample) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_INDEX_SIZE || !Number.isFinite(seconds) ||
      seconds < 0 || !Number.isSafeInteger(total) || total <= bytes.length) return null;

  let boxCount = 0;
  function children(parent) {
    requireIndex(parent);
    const boxes = [];
    for (let offset = parent.start; offset < parent.end;) {
      requireIndex(++boxCount <= MAX_BOXES && parent.end - offset >= 8);
      let size = bytes.readUInt32BE(offset);
      const type = bytes.toString('latin1', offset + 4, offset + 8);
      const header = size === 1 ? 16 : 8;
      requireIndex(parent.end - offset >= header);
      if (size === 1) size = uint64(bytes, offset + 8);
      requireIndex(Number.isSafeInteger(size) && size >= header && size <= parent.end - offset);
      boxes.push({type, start: offset + header, end: offset + size});
      offset += size;
    }
    return boxes;
  }

  try {
    const roots = children({start: 0, end: bytes.length});
    const moov = child(roots, 'moov');
    requireIndex(roots.length >= 2 && roots[0].type === 'ftyp' && roots[roots.length - 1] === moov &&
      !child(roots, 'mdat') && !child(roots, 'moof'));
    const movie = children(moov);
    requireIndex(!child(movie, 'mvex'));
    for (const box of movie) {
      if (box.type !== 'trak') continue;
      const track = children(box);
      const media = children(child(track, 'mdia'));
      const handler = payload(child(media, 'hdlr'), 12);
      if (bytes.toString('latin1', handler + 8, handler + 12) !== 'vide') continue;
      const scale = timescale(bytes, child(media, 'mdhd'));
      const target = mediaTarget(bytes, seconds, scale, movie, track, children);
      requireIndex(Number.isSafeInteger(target) && target >= 0);
      const minf = children(child(media, 'minf'));
      const tables = children(child(minf, 'stbl'));
      const location = sampleOffset(bytes, tables, target, total, validateSample);
      if (!validateSample) return location;

      // The guard is only meaningful for a known, unencrypted length-prefixed
      // AVC/HEVC video sample. Do not infer video content from a file extension.
      requireIndex(!child(tables, 'senc') && !child(tables, 'saiz') && !child(tables, 'saio'));
      const stsd = child(tables, 'stsd'), start = payload(stsd, 8);
      const count = bytes.readUInt32BE(start + 4);
      requireIndex(bytes[start] === 0 && count > 0 && count <= 32);
      const descriptions = children({start:start + 8, end:stsd.end});
      requireIndex(descriptions.length === count && location.description <= count);
      const entry = descriptions[location.description - 1];
      const avc = entry.type === 'avc1' || entry.type === 'avc3';
      const hevc = entry.type === 'hvc1' || entry.type === 'hev1';
      requireIndex((avc || hevc) && entry.end - entry.start >= 78);
      const configBoxes = children({start:entry.start + 78, end:entry.end});
      requireIndex(!child(configBoxes, 'sinf'));
      const config = child(configBoxes, avc ? 'avcC' : 'hvcC');
      const position = payload(config, avc ? 5 : 22);
      requireIndex(bytes[position] === 1);
      const nalLength = (bytes[position + (avc ? 4 : 21)] & 3) + 1;
      requireIndex([1, 2, 4].includes(nalLength) && location.size >= nalLength + (avc ? 1 : 2));
      return {offset:location.offset, size:location.size};
    }
  } catch (error) {
    return null;
  }
  return null;
}

function resumeOffset(bytes, seconds, total) {
  return resumeLocation(bytes, seconds, total, false);
}

function resumeKeyframe(bytes, seconds, total) {
  return resumeLocation(bytes, seconds, total, true);
}

module.exports = {resumeOffset, resumeKeyframe};
