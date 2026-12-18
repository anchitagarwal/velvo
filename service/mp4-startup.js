/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const {createHash} = require('crypto');

const PREFIX_SIZE = 65536;
const MAX_INDEX_SIZE = 16 * 1024 * 1024;
const RETAIN_LARGE_INDEX = 1024 * 1024;
const CACHE_TTL = 5 * 60 * 1000;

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
    return;
  }
  // A short browse should not evict a substantial index from an earlier
  // playback attempt. Replace it only once meaningful bytes have arrived.
  if (cached && cached.key !== identity.key && index.next < RETAIN_LARGE_INDEX &&
      (!complete || cached.next > PREFIX_SIZE)) return;
  evict();
  const entry = cached = {...identity, bytes: index.bytes, next: index.next, owner, expires};
  expiration = setTimeout(() => { if (cached === entry) evict(); }, Math.max(0, expires - Date.now()));
  expiration.unref();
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
    append(offset, chunk) {
      if (owner !== generation || !Number.isSafeInteger(offset) || offset < 0 || offset > index.next ||
          !Buffer.isBuffer(chunk) || offset + chunk.length <= index.next || index.next === end) return;
      const overlap = index.next - offset;
      if (overlap && !chunk.subarray(0, overlap).equals(index.bytes.subarray(offset, index.next))) return;
      index.next += chunk.copy(index.bytes, index.next, index.next - offset);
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

module.exports = {startupIndex};
