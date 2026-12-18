/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const {createHash} = require('crypto');

const PREFIX_SIZE = 65536;
const MAX_INDEX_SIZE = 16 * 1024 * 1024;
const CACHE_TTL = 5 * 60 * 1000;

let cached = null;
let expiration = null;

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

function remember(identity, bytes) {
  evict();
  cached = {...identity, bytes, expires: Date.now() + CACHE_TTL};
  expiration = setTimeout(evict, CACHE_TTL);
  expiration.unref();
}

function newIndex(end, identity) {
  const index = {
    bytes: Buffer.alloc(end),
    next: 0,
    hit: false,
    append(offset, chunk) {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > index.next ||
          !Buffer.isBuffer(chunk) || offset + chunk.length <= index.next || index.next === end) return;
      index.next += chunk.copy(index.bytes, index.next, index.next - offset);
      if (index.next === end) remember(identity, index.bytes);
    }
  };
  return index;
}

function startupIndex(originURL, media, prefix) {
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
  if (cached && cached.key === key) {
    if (cached.total === total && cached.etag === identity.etag &&
        cached.lastModified === identity.lastModified && cached.prefixDigest === identity.prefixDigest) {
      return {bytes: cached.bytes, next: cached.bytes.length, hit: true, append() {}};
    }
    evict();
  }

  const end = frontIndexEnd(prefix, total);
  if (end === null) return null;
  const index = newIndex(end, identity);
  index.append(0, prefix);
  return index;
}

module.exports = {startupIndex};
