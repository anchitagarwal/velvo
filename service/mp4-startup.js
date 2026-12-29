/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const {createHash} = require('crypto');

const PREFIX_SIZE = 65536;
const MAX_INDEX_SIZE = 16 * 1024 * 1024;
const RETAIN_LARGE_INDEX = 1024 * 1024;
const CACHE_TTL = 5 * 60 * 1000;
const FOLLOWING = 64;                    // bytes looked at right after an index, none of them kept
const FILLER = ['free', 'skip', 'wide', 'uuid']; // boxes that may come before the media data
// The least size of a box whose header takes so many bytes: a uuid box also
// has to hold its 16-byte user type.
const leastSize = (type, header) => type === 'uuid' ? header + 16 : header;

let cached = null;
let expiration = null;
let generation = 0;

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function frontIndexEnd(prefix, total) {
  for (let offset = 0; offset + 8 <= prefix.length;) {
    let size = prefix.readUInt32BE(offset);
    let headerSize = 8;
    const type = prefix.toString('latin1', offset + 4, offset + 8);
    if (size === 1) {
      headerSize = 16;
      if (offset + headerSize > prefix.length) return null;
      size = prefix.readUInt32BE(offset + 8) * 4294967296 + prefix.readUInt32BE(offset + 12);
    }
    if (!Number.isSafeInteger(size) || size < headerSize || size > total - offset) return null;
    if (offset === 0 && type !== 'ftyp') return null;
    if (type === 'mdat' || type === 'moof') return null;
    if (type === 'moov') {
      const end = offset + size;
      return end <= MAX_INDEX_SIZE ? end : null;
    }
    offset += size;
  }
  return null;
}

function evict() {
  clearTimeout(expiration);
  expiration = null;
  cached = null;
}

function remember(identity, index, owner, expires) {
  const now = Date.now();
  if (cached && cached.expires <= now) evict();
  if (owner !== generation || now >= expires) return;
  const complete = index.next === index.bytes.length;
  if (!complete && index.next <= PREFIX_SIZE) return; // revalidation already downloads this prefix
  if (cached && cached.owner === owner) {
    cached.next = index.next;
    cached.mediaData = index.mediaData;
    return;
  }
  // A short browse should not evict a substantial index from an earlier
  // playback attempt. Replace it only once meaningful bytes have arrived.
  if (cached && cached.key !== identity.key && index.next < RETAIN_LARGE_INDEX &&
      (!complete || cached.next > PREFIX_SIZE)) return;
  evict();
  const entry = cached = {...identity, bytes: index.bytes, next: index.next, mediaData: index.mediaData, owner, expires};
  expiration = setTimeout(() => { if (cached === entry) evict(); }, Math.max(0, expires - Date.now()));
  expiration.unref();
}

// Where the media data box after an index lies: {start, end} of its content,
// or null. bytes are what followed the index, which ends at from. These two
// numbers are all that is kept, checked against the size of the file, so
// neither the content of a box in between nor a view of bytes survives.
function mediaPlace(bytes, from, total) {
  const seen = Math.min(bytes.length, FOLLOWING);
  for (let at = 0; at + 8 <= seen;) {
    const type = bytes.toString('latin1', at + 4, at + 8), left = total - from - at;
    let size = bytes.readUInt32BE(at), head = 8;
    if (size === 1) {
      head = 16;
      if (at + head > seen) return null;
      size = bytes.readUInt32BE(at + 8) * 4294967296 + bytes.readUInt32BE(at + 12);
    } else if (size === 0 && type === 'mdat') size = left; // up to the end of the file
    if (!Number.isSafeInteger(size) || size < leastSize(type, head) || size > left) return null;
    if (type === 'mdat') return {start:from + at + head, end:from + at + size};
    if (!FILLER.includes(type)) return null;
    at += size;
  }
  return null;
}

// Follows the boxes at the top of an MP4 from its first byte, each by the size
// of the one before, for a file whose index was not at hand at the opening
// (mp4-late-index.js). walk is what is known so far: where the next box starts
// (at), and once passed, where the content of the one mdat lies (media) and
// the one moov itself (index, with its header). The headers passed are held to
// compare them with whatever is read again (boxes), and up to 15 bytes of the
// one being read, nothing else. Bytes may come in any order and pieces; those
// that do not hold the next header change nothing. It ends with done at the
// exact end of the file, or for good with a reason.
const MAX_ROOTS = 64;
const FRAGMENTS = ['moof', 'mfra', 'sidx', 'ssix', 'styp'];
const NOTHING = Buffer.alloc(0);

function boxWalk(total) {
  return {total, at:0, count:0, header:NOTHING, boxes:[], media:null, index:null, done:false, reason:null};
}

// Bytes in memory of their own, so that no shared block stays with them.
function own(bytes) {
  const copy = Buffer.alloc(bytes.length);
  bytes.copy(copy);
  return copy;
}

function walkOn(walk, from, bytes) {
  while (!walk.done && !walk.reason) {
    const {header, at} = walk, left = walk.total - at;
    if (left < 8) { walk.reason = 'layout'; return walk; }
    const wanted = header.length >= 8 && header.readUInt32BE(0) === 1 ? 16 : 8, next = at + header.length;
    if (header.length < wanted) {
      if (next < from || next >= from + bytes.length) return walk;
      walk.header = Buffer.concat([header, bytes.subarray(next - from, next - from + wanted - header.length)]);
      continue;
    }
    const kept = own(header), type = header.toString('latin1', 4, 8), short = header.readUInt32BE(0);
    walk.boxes.push({at, header:kept});
    const size = short === 1 ? header.readUInt32BE(8) * 4294967296 + header.readUInt32BE(12) : short || (type === 'mdat' ? left : 0);
    if (FRAGMENTS.includes(type)) walk.reason = 'fragmented';
    else if (++walk.count > MAX_ROOTS || !(size >= leastSize(type, wanted) && size <= left) || (type === 'ftyp') !== (at === 0)) walk.reason = 'layout';
    else if (type === 'mdat' && !walk.media) walk.media = {start:at + wanted, end:at + size};
    else if (type === 'moov' && !walk.index) {
      walk.index = {start:at, end:at + size, header:kept};
      if (size > MAX_INDEX_SIZE) walk.reason = 'oversize';
    } else if (type !== 'ftyp' && !FILLER.includes(type)) walk.reason = 'layout';
    walk.at += size;
    walk.header = NOTHING;
    walk.done = !walk.reason && walk.at === walk.total;
    if (walk.done && !(walk.index && walk.media)) walk.reason = 'no-index';
  }
  return walk;
}

// What an opening shows of a file whose index it did not find in front: the
// boxes, and if the index starts within the prefix, how much of it was there
// and its digest, to check what is read later (begin). No media.
function openingWalk(total, prefix) {
  const walk = walkOn(boxWalk(total), 0, prefix);
  if (walk.index && !walk.reason) {
    const part = prefix.subarray(walk.index.start, walk.index.end);
    walk.begin = {length:part.length, digest:digest(part)};
  }
  return walk;
}

// Whether two pieces of the file agree where they overlap.
function agree(from, bytes, at, known) {
  const first = Math.max(from, at), last = Math.min(from + bytes.length, at + known.length);
  return first >= last || bytes.subarray(first - from, last - from).equals(known.subarray(first - at, last - at));
}
// Whether bytes agree with every header that is known, whole or in part.
function sameHeaders(walk, from, bytes) {
  return walk.boxes.every(box => agree(from, bytes, box.at, box.header)) && agree(from, bytes, walk.at, walk.header);
}
// Whether bytes reach beyond the next header that is still missing. Nobody can
// tell yet what they are. Where they end before it, they are of known boxes.
function beyond(walk, from, bytes) {
  return !walk.done && from + bytes.length > walk.at + walk.header.length;
}

// Native playback got these bytes while no one put the index together
// (mp4-late-index.js). The player goes by what it read, so if any of them is of
// the index, or may be, no index put together later can be known to be the
// player's: the file is refused for good (unseen). Media and headers that are
// known already do no harm.
function passedUnseen(walk, from, bytes) {
  const {media, index} = walk, to = from + bytes.length;
  if (walk.reason || !bytes.length || media && from >= media.start && to <= media.end) return;
  if (!sameHeaders(walk, from, bytes)) walk.reason = 'conflict';
  else if (beyond(walk, from, bytes) || index && from < index.end && to > index.start) walk.reason = 'unseen';
}

function newIndex(end, identity, owner, retained) {
  const expires = retained ? retained.expires : Date.now() + CACHE_TTL;
  const complete = !!(retained && retained.next === end);
  const index = {
    // Revalidated partial indexes hand their allocation to the new owner.
    // Only [0,next) contains usable bytes, and old owners cannot append.
    bytes: retained ? retained.bytes : Buffer.alloc(end),
    next: retained ? retained.next : 0,
    hit: complete,
    partialHit: !!retained && !complete,
    // Known when the bytes that completed the index went on that far. Only
    // speech-capture.js reads it.
    mediaData: retained ? retained.mediaData : null,
    owned() { return owner === generation; },
    append(offset, chunk) {
      if (owner !== generation || !Number.isSafeInteger(offset) || offset < 0 || offset > index.next ||
          !Buffer.isBuffer(chunk) || offset + chunk.length <= index.next || index.next === end) return;
      const overlap = index.next - offset;
      if (overlap && !chunk.subarray(0, overlap).equals(index.bytes.subarray(offset, index.next))) return;
      index.next += chunk.copy(index.bytes, index.next, index.next - offset);
      if (index.next === end && offset + chunk.length > end) index.mediaData = mediaPlace(chunk.subarray(end - offset), end, identity.total);
      remember(identity, index, owner, expires);
    }
  };
  return index;
}

function startupIndex(originURL, media, prefix) {
  const owner = ++generation;
  const total = media.total;
  const key = digest(originURL.href);
  if (cached && cached.expires <= Date.now()) evict();
  if (!Number.isSafeInteger(total) || total <= 0 || !Buffer.isBuffer(prefix) ||
      prefix.length !== Math.min(PREFIX_SIZE, total)) {
    if (cached && cached.key === key) evict();
    return null;
  }

  const tag = media.etag;
  const headers = media.response.headers;
  const identity = {
    key,
    total,
    etag: tag && !tag.startsWith('W/') ? tag : null,
    lastModified: headers['last-modified'] || null,
    // The prefix may include the start of mdat. Keep its digest, not its bytes.
    prefixDigest: digest(prefix)
  };
  const end = frontIndexEnd(prefix, total);
  if (cached && cached.key === key) {
    if (cached.total === total && cached.etag === identity.etag &&
        cached.lastModified === identity.lastModified && cached.prefixDigest === identity.prefixDigest &&
        cached.bytes.length === end) {
      cached.owner = owner;
      return newIndex(end, identity, owner, cached);
    }
    evict();
  }

  if (end === null) return null;
  const index = newIndex(end, identity, owner, null);
  index.append(0, prefix);
  return index;
}

module.exports = {startupIndex, boxWalk, walkOn, openingWalk, passedUnseen, agree, sameHeaders, beyond, FILLER, leastSize};
