const {test} = require('node:test');
const assert = require('node:assert/strict');
const {startupIndex} = require('../service/mp4-startup');

const PREFIX_SIZE = 65536;

function header(type, size, wide = false) {
  const bytes = Buffer.alloc(wide ? 16 : 8);
  bytes.writeUInt32BE(wide ? 1 : size, 0);
  bytes.write(type, 4, 'latin1');
  if (wide) {
    bytes.writeUInt32BE(Math.floor(size / 4294967296), 8);
    bytes.writeUInt32BE(size % 4294967296, 12);
  }
  return bytes;
}

function box(type, payloadSize, wide = false) {
  return Buffer.concat([header(type, payloadSize + (wide ? 16 : 8), wide), Buffer.alloc(payloadSize, 42)]);
}

function fixture(moovSize, wide = false) {
  const index = Buffer.concat([box('ftyp', 8, wide), box('free', 16), box('moov', moovSize, wide)]);
  const file = Buffer.concat([index, box('mdat', PREFIX_SIZE)]);
  return {file, index};
}

function open(name, file, etag = '"v1"', lastModified = null, total = file.length) {
  const url = new URL('https://origin.example/' + name);
  const headers = lastModified ? {'last-modified': lastModified} : {};
  return startupIndex(url, {total, etag, response: {headers}}, file.subarray(0, Math.min(total, PREFIX_SIZE)));
}

test('seeds and fills a bounded contiguous index, caching it only once complete', () => {
  const {file, index} = fixture(PREFIX_SIZE + 20000);
  const first = open('large-index', file);
  assert.equal(first.hit, false);
  assert.equal(first.next, PREFIX_SIZE);
  assert.equal(first.bytes.length, index.length);
  assert.deepEqual(first.bytes.subarray(0, first.next), file.subarray(0, first.next));

  first.append(first.next + 100, file.subarray(first.next + 100));
  assert.equal(first.next, PREFIX_SIZE);
  first.append(PREFIX_SIZE - 100, file.subarray(PREFIX_SIZE - 100, PREFIX_SIZE + 1000));
  assert.equal(first.next, PREFIX_SIZE + 1000);
  assert.equal(open('large-index', file).hit, false);

  first.append(first.next, file.subarray(first.next));
  assert.equal(first.next, index.length);
  assert.deepEqual(first.bytes, index);
  const second = open('large-index', file);
  assert.equal(second.hit, true);
  assert.equal(second.next, index.length);
  assert.deepEqual(second.bytes, index);
});

test('supports extended MP4 sizes and retains no bytes after the front moov', () => {
  const {file, index} = fixture(1024, true);
  const first = open('extended', file);
  assert.equal(first.hit, false);
  assert.equal(first.next, index.length);
  assert.deepEqual(first.bytes, index);
  assert.equal(open('extended', file).hit, true);
});

test('invalidates the last completed index when origin or media validators differ', () => {
  const {file} = fixture(100);
  const modified = 'Tue, 07 Jul 2026 10:00:00 GMT';
  const newer = 'Wed, 08 Jul 2026 10:00:00 GMT';
  assert.equal(open('same?token=a', file, '"v1"', modified).hit, false);
  assert.equal(open('same?token=a', file, '"v1"', modified).hit, true);
  assert.equal(open('same?token=b', file, '"v1"', modified).hit, false);
  assert.equal(open('same?token=a', file, '"v1"', modified).hit, false);
  assert.equal(open('same?token=a', file, '"v2"', modified).hit, false);
  assert.equal(open('same?token=a', file, '"v2"', newer).hit, false);
  assert.equal(open('same?token=a', file, '"v2"', null).hit, false);
  assert.equal(open('same?token=a', file, null, null).hit, false);
  assert.equal(open('same?token=a', file, null, null, file.length + 1).hit, false);
  assert.equal(open('same?token=a', file, null, null, file.length + 1).hit, true);
});

test('revalidates every prefix including bytes after moov, even with a strong ETag', () => {
  const {file, index} = fixture(256);
  assert.equal(open('prefix-change', file).hit, false);
  const changed = Buffer.from(file);
  changed[index.length + 8] ^= 1;
  const second = open('prefix-change', changed);
  assert.equal(second.hit, false);
  assert.deepEqual(second.bytes, index);
  assert.equal(open('prefix-change', changed).hit, true);
  assert.equal(open('prefix-change', file).hit, false);
});

test('a validator-free index expires within five minutes and hits do not renew it', () => {
  const {file} = fixture(200);
  const now = Date.now;
  let elapsed = 0;
  const start = now();
  Date.now = () => start + elapsed;
  try {
    assert.equal(open('expiry', file, null).hit, false);
    elapsed = 1000;
    assert.equal(open('expiry', file, 'W/"weak"').hit, true);
    elapsed = 300000;
    assert.equal(open('expiry', file, null).hit, false);
  } finally {
    Date.now = now;
  }
});

test('rejects absent, non-front, truncated, invalid or oversized MP4 indexes', () => {
  const ftyp = box('ftyp', 8);
  const moov = box('moov', 10);
  const badFiles = [
    Buffer.alloc(7),
    moov,
    Buffer.concat([ftyp, box('mdat', 10), moov]),
    Buffer.concat([ftyp, box('moof', 10), moov]),
    Buffer.concat([ftyp, header('moov', 100)]),
    Buffer.concat([ftyp, header('moov', 7)]),
    Buffer.concat([ftyp, header('moov', 0)]),
    Buffer.concat([ftyp, header('moov', 12, true)]),
    Buffer.concat([ftyp, header('moov', 32, true).subarray(0, 12)]),
    Buffer.concat([ftyp, box('free', PREFIX_SIZE), moov])
  ];
  for (const file of badFiles) assert.equal(open('bad', file), null);

  const oversized = Buffer.concat([ftyp, header('moov', 16 * 1024 * 1024, true), Buffer.alloc(PREFIX_SIZE)]);
  assert.equal(open('bad', oversized, null, null, 32 * 1024 * 1024), null);
  const unsafe = Buffer.concat([ftyp, header('moov', 2 ** 53, true), Buffer.alloc(PREFIX_SIZE)]);
  assert.equal(open('bad', unsafe, null, null, Number.MAX_SAFE_INTEGER), null);
});
