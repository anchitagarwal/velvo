/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const MAX_PREFIX = 64 * 1024;
const MAX_INDEX_SIZE = 2 * 1024 * 1024;
const MKV = {
  EBML: 0x1a45dfa3, SEGMENT: 0x18538067, VOID: 0xec,
  INFO: 0x1549a966, TIMESTAMP_SCALE: 0x2ad7b1,
  TRACKS: 0x1654ae6b, TRACK_ENTRY: 0xae, TRACK_TYPE: 0x83, TRACK_NUMBER: 0xd7,
  SEEK_HEAD: 0x114d9b74, SEEK: 0x4dbb, SEEK_ID: 0x53ab, SEEK_POSITION: 0x53ac,
  CLUSTER: 0x1f43b675, CUES: 0x1c53bb6b, CUE_POINT: 0xbb, CUE_TIME: 0xb3,
  CUE_POSITIONS: 0xb7, CUE_TRACK: 0xf7, CUE_CLUSTER: 0xf1, CUE_REFERENCE: 0xdb,
  CUE_CODEC_STATE: 0xea, CUE_DURATION: 0xb2,
  FLAG_FORCED: 0x55aa, TRACK_SCALE: 0x23314f, TRACK_OFFSET: 0x537f
};
const SUBTITLE = 17;
const MAX_TIMING_TRACKS = 32, MAX_TRACK_TIMES = 16000, MAX_TIMES = 48000, MAX_MS = 360000000;

function requireIndex(condition) {
  if (!condition) throw new Error('Invalid Matroska cue index');
}

function vint(bytes, offset, limit, isId) {
  requireIndex(offset < limit);
  const first = bytes[offset];
  let marker = 128, width = 1;
  while (marker && !(first & marker)) { marker >>= 1; width++; }
  requireIndex(marker && width <= (isId ? 4 : 8) && width <= limit - offset);
  let value = isId ? first : first & (marker - 1);
  let unknown = !isId && value === marker - 1;
  for (let i = 1; i < width; i++) {
    value = value * 256 + bytes[offset + i];
    unknown = unknown && bytes[offset + i] === 255;
  }
  return {value, width, unknown};
}

function element(bytes, offset, limit, parentEnd = limit) {
  const id = vint(bytes, offset, limit, true);
  const size = vint(bytes, offset + id.width, limit, false);
  const start = offset + id.width + size.width;
  requireIndex(size.unknown || (Number.isSafeInteger(size.value) && size.value <= parentEnd - start));
  return {id: id.value, start, end: size.unknown ? parentEnd : start + size.value, unknown: size.unknown};
}

function* children(bytes, master) {
  requireIndex(!master.unknown && master.end <= bytes.length);
  for (let offset = master.start; offset < master.end;) {
    const child = element(bytes, offset, master.end);
    requireIndex(!child.unknown);
    yield child;
    offset = child.end;
  }
}

function uint(bytes, field) {
  requireIndex(field && field.end - field.start <= 8);
  let value = 0;
  for (let i = field.start; i < field.end; i++) value = value * 256 + bytes[i];
  requireIndex(Number.isSafeInteger(value));
  return value;
}

function fields(bytes, master, ids) {
  const found = {};
  for (const child of children(bytes, master)) {
    if (!ids.includes(child.id)) continue;
    requireIndex(!found[child.id]);
    found[child.id] = child;
  }
  return found;
}

function cueSeek(bytes, seekHead, segment) {
  let cuesOffset = null;
  for (const seek of children(bytes, seekHead)) {
    if (seek.id !== MKV.SEEK) continue;
    const found = fields(bytes, seek, [MKV.SEEK_ID, MKV.SEEK_POSITION]);
    const id = found[MKV.SEEK_ID];
    requireIndex(id);
    const target = vint(bytes, id.start, id.end, true);
    const position = uint(bytes, found[MKV.SEEK_POSITION]);
    requireIndex(target.width === id.end - id.start && position < segment.end - segment.start);
    if (target.value !== MKV.CUES) continue;
    const offset = segment.start + position;
    requireIndex(cuesOffset === null || cuesOffset === offset);
    cuesOffset = offset;
  }
  return cuesOffset;
}

function videoTrack(bytes, tracks) {
  const numbers = new Set();
  let video = null;
  for (const entry of children(bytes, tracks)) {
    if (entry.id !== MKV.TRACK_ENTRY) continue;
    const found = fields(bytes, entry, [MKV.TRACK_TYPE, MKV.TRACK_NUMBER]);
    const type = uint(bytes, found[MKV.TRACK_TYPE]);
    const number = uint(bytes, found[MKV.TRACK_NUMBER]);
    requireIndex(type > 0 && number > 0 && !numbers.has(number));
    numbers.add(number);
    if (video === null && type === 1) video = number;
  }
  return video;
}

function mkvInfo(bytes, total) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_PREFIX || !Number.isSafeInteger(total) ||
      total < bytes.length) return null;
  try {
    const ebml = element(bytes, 0, bytes.length);
    requireIndex(ebml.id === MKV.EBML && !ebml.unknown);
    let segment = element(bytes, ebml.end, bytes.length, total);
    while (segment.id === MKV.VOID) {
      requireIndex(!segment.unknown);
      segment = element(bytes, segment.end, bytes.length, total);
    }
    requireIndex(segment.id === MKV.SEGMENT);
    let cuesOffset = null, directCues = null, secondsPerTick, track;
    let offset = segment.start;
    const limit = Math.min(segment.end, bytes.length);
    while (offset < limit) {
      const child = element(bytes, offset, limit, segment.end);
      if (child.id === MKV.CLUSTER) break;
      requireIndex(!child.unknown);
      if (child.id === MKV.SEEK_HEAD) {
        const seekOffset = cueSeek(bytes, child, segment);
        requireIndex(seekOffset === null || cuesOffset === null || seekOffset === cuesOffset);
        if (seekOffset !== null) cuesOffset = seekOffset;
      } else if (child.id === MKV.INFO) {
        requireIndex(secondsPerTick === undefined);
        const found = fields(bytes, child, [MKV.TIMESTAMP_SCALE]);
        const field = found[MKV.TIMESTAMP_SCALE];
        const scale = field && field.start !== field.end ? uint(bytes, field) : 1000000;
        requireIndex(scale > 0);
        secondsPerTick = scale / 1e9;
      } else if (child.id === MKV.TRACKS) {
        requireIndex(track === undefined);
        track = videoTrack(bytes, child);
      } else if (child.id === MKV.CUES) {
        requireIndex(directCues === null && child.end - offset <= MAX_INDEX_SIZE);
        directCues = offset;
      }
      offset = child.end;
    }
    requireIndex(directCues === null || cuesOffset === null || directCues === cuesOffset);
    if (directCues !== null) cuesOffset = directCues;
    else requireIndex(cuesOffset >= offset);
    requireIndex(cuesOffset !== null && cuesOffset <= segment.end - 5 &&
      secondsPerTick > 0 && track > 0);
    return {cuesOffset, segmentStart: segment.start, secondsPerTick, track};
  } catch (error) {
    return null;
  }
}

function cuePosition(bytes, master, info, total, cuesEnd) {
  let track, position, codecState, referenced = false;
  for (const child of children(bytes, master)) {
    if (child.id === MKV.CUE_TRACK) {
      requireIndex(track === undefined);
      track = uint(bytes, child);
    } else if (child.id === MKV.CUE_CLUSTER) {
      requireIndex(position === undefined);
      position = uint(bytes, child);
    } else if (child.id === MKV.CUE_CODEC_STATE) {
      requireIndex(codecState === undefined);
      codecState = uint(bytes, child);
    } else if (child.id === MKV.CUE_REFERENCE) {
      referenced = true;
    }
  }
  requireIndex(track > 0 && position <= total - info.segmentStart - 5);
  const offset = info.segmentStart + position;
  requireIndex(offset <= info.cuesOffset - 5 || offset >= cuesEnd);
  if (track !== info.track || referenced || codecState > 0) return null;
  return offset;
}

// Video cues provide seek hints. The native player owns the actual seek and
// verifies the keyframe in the indicated cluster.
function mkvOffset(bytes, info, seconds, total) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_INDEX_SIZE || !info || !Number.isFinite(seconds) ||
      seconds < 0 || !Number.isSafeInteger(total) || !Number.isSafeInteger(info.cuesOffset) ||
      !Number.isSafeInteger(info.segmentStart) || info.segmentStart <= 0 ||
      info.cuesOffset < info.segmentStart || bytes.length > total - info.cuesOffset ||
      !Number.isSafeInteger(info.track) || info.track <= 0 ||
      !Number.isFinite(info.secondsPerTick) || info.secondsPerTick <= 0) return null;
  try {
    const cues = element(bytes, 0, bytes.length);
    requireIndex(cues.id === MKV.CUES && !cues.unknown);
    const cuesEnd = info.cuesOffset + cues.end;
    let bestTime = -1, bestOffset = null, ambiguous = false;
    for (const point of children(bytes, cues)) {
      if (point.id !== MKV.CUE_POINT) continue;
      let time = null, offset = null, positions = 0, conflicting = false;
      for (const field of children(bytes, point)) {
        if (field.id === MKV.CUE_TIME) {
          requireIndex(time === null);
          time = uint(bytes, field);
        } else if (field.id === MKV.CUE_POSITIONS) {
          positions++;
          const candidate = cuePosition(bytes, field, info, total, cuesEnd);
          if (candidate === null) continue;
          if (offset !== null && offset !== candidate) conflicting = true;
          offset = candidate;
        }
      }
      requireIndex(time !== null && positions > 0);
      if (offset === null || time < bestTime || time * info.secondsPerTick > seconds) continue;
      if (time === bestTime) ambiguous = ambiguous || conflicting || bestOffset !== offset;
      else ambiguous = conflicting;
      bestTime = time;
      bestOffset = offset;
    }
    return ambiguous ? null : bestOffset;
  } catch (error) {
    return null;
  }
}

// The subtitle tracks of a header mkvInfo accepted. Forced tracks hold only a
// few lines, and a track with its own scale or offset is not on the clock the
// index uses. total counts every subtitle track, usable or not.
function subtitleTracks(bytes, total) {
  const ebml = element(bytes, 0, bytes.length);
  let segment = element(bytes, ebml.end, bytes.length, total);
  while (segment.id === MKV.VOID) segment = element(bytes, segment.end, bytes.length, total);
  const usable = new Map();
  let count = 0;
  for (let offset = segment.start; offset < Math.min(segment.end, bytes.length);) {
    const child = element(bytes, offset, bytes.length, segment.end);
    if (child.id === MKV.CLUSTER) break;
    if (child.id === MKV.TRACKS) {
      for (const entry of children(bytes, child)) {
        if (entry.id !== MKV.TRACK_ENTRY) continue;
        const found = fields(bytes, entry, [MKV.TRACK_TYPE, MKV.TRACK_NUMBER, MKV.FLAG_FORCED, MKV.TRACK_SCALE, MKV.TRACK_OFFSET]);
        if (uint(bytes, found[MKV.TRACK_TYPE]) !== SUBTITLE) continue;
        count++;
        if (found[MKV.FLAG_FORCED] && uint(bytes, found[MKV.FLAG_FORCED]) || found[MKV.TRACK_SCALE] || found[MKV.TRACK_OFFSET] ||
            usable.size === MAX_TIMING_TRACKS) continue;
        usable.set(uint(bytes, found[MKV.TRACK_NUMBER]), []);
      }
    }
    offset = child.end;
  }
  return {count, usable};
}

// When the captions of each subtitle track are on screen, from an index that
// is already in memory: numbers only, no text and no positions in the file.
// cues starts at info.cuesOffset and must hold the whole index. A track with
// a caption whose duration the index omits is left out. Resolves to {status}
// and, for 'ok', tracks as [{track, times:[startMs, endMs, ...]}]. Yields to
// the media transfer regularly, and ends early once stopped() is true.
async function mkvSubtitleTimes(header, cues, info, total, stopped) {
  try {
    const {count, usable} = subtitleTracks(header, total);
    if (!count) return {status: 'no-tracks'};
    const index = element(cues, 0, cues.length);
    requireIndex(index.id === MKV.CUES && !index.unknown && index.end <= MAX_INDEX_SIZE);
    let work = 0, kept = 0;
    for (const point of children(cues, index)) {
      if (++work >= 256) {
        work = 0;
        await new Promise(resolve => setImmediate(resolve));
        if (stopped()) return {status: 'stopped'};
      }
      if (point.id !== MKV.CUE_POINT) continue;
      let time = null;
      const positions = [];
      for (const field of children(cues, point)) {
        if (field.id === MKV.CUE_TIME) {
          requireIndex(time === null);
          time = uint(cues, field);
        } else if (field.id === MKV.CUE_POSITIONS) {
          requireIndex(positions.length < 256);
          positions.push(field);
        }
      }
      requireIndex(time !== null);
      work += positions.length;
      for (const position of positions) {
        const found = fields(cues, position, [MKV.CUE_TRACK, MKV.CUE_DURATION]);
        const track = uint(cues, found[MKV.CUE_TRACK]), times = usable.get(track);
        if (!times) continue;
        const duration = found[MKV.CUE_DURATION] ? uint(cues, found[MKV.CUE_DURATION]) : 0;
        const start = Math.round(time * info.secondsPerTick * 1000);
        const end = Math.round((time + duration) * info.secondsPerTick * 1000);
        if (!(end > start) || end > MAX_MS || times.length >= MAX_TRACK_TIMES * 2 || kept >= MAX_TIMES) {
          kept -= times.length / 2;
          usable.delete(track);
          continue;
        }
        times.push(start, end);
        kept++;
      }
    }
    const tracks = [];
    usable.forEach((times, track) => { if (times.length) tracks.push({track, times}); });
    return tracks.length ? {status: 'ok', tracks} : {status: 'no-times'};
  } catch (error) {
    return {status: 'invalid'};
  }
}

module.exports = {mkvInfo, mkvOffset, mkvSubtitleTimes};
