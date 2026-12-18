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

test('reuses initialized partial bytes without copying, and reports a complete hit only after filling the index', () => {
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
  const partial = open('large-index', file);
  assert.equal(partial.hit, false);
  assert.equal(partial.partialHit, true);
  assert.equal(partial.next, PREFIX_SIZE + 1000);
  assert.equal(partial.bytes, first.bytes);

  // The former owner cannot mutate the shared allocation or republish it.
  first.append(first.next, file.subarray(first.next));
  assert.equal(first.next, PREFIX_SIZE + 1000);
  assert.equal(partial.bytes[partial.next], 0);
  partial.append(partial.next, file.subarray(partial.next));
  assert.equal(partial.next, index.length);
  assert.deepEqual(partial.bytes, index);
  const second = open('large-index', file);
  assert.equal(second.hit, true);
  assert.equal(second.partialHit, false);
  assert.equal(second.next, index.length);
  assert.deepEqual(second.bytes, index);
});

test('partial indexes grow only across contiguous and matching overlapping bytes', () => {
  const {file} = fixture(2 * 1024 * 1024);
  const index = open('contiguous', file);
  const stop = 1024 * 1024 + 10;
  index.append(index.next + 50, file.subarray(index.next + 50, stop));
  assert.equal(index.next, PREFIX_SIZE);
  index.append(index.next, file.subarray(index.next, stop));
  assert.equal(index.next, stop);
  const conflicting = Buffer.from(file.subarray(stop - 20, stop + 400));
  conflicting[0] ^= 1;
  index.append(stop - 20, conflicting);
  assert.equal(index.next, stop);
  index.append(stop - 20, file.subarray(stop - 20, stop + 400));
  assert.equal(index.next, stop + 400);
  const reused = open('contiguous', file);
  assert.equal(reused.partialHit, true);
  assert.deepEqual(reused.bytes.subarray(0, reused.next), file.subarray(0, stop + 400));
});

test('a large partial or completed index survives unrelated failed and tiny browsing attempts', () => {
  const {file, index:full} = fixture(2 * 1024 * 1024);
  const large = open('valuable', file);
  const retained = 1024 * 1024 + 65536;
  large.append(large.next, file.subarray(large.next, retained));
  assert.equal(open('small-malformed', Buffer.alloc(64)), null);
  large.append(retained, file.subarray(retained));
  assert.equal(large.next, retained);
  assert.equal(open('tiny', fixture(256).file).hit, false);
  const shortFile = fixture(200000).file;
  const short = open('short-attempt', shortFile);
  short.append(short.next, shortFile.subarray(short.next, short.next + 1024));
  const partial = open('valuable', file);
  assert.equal(partial.partialHit, true);
  assert.equal(partial.next, retained);
  partial.append(retained, file.subarray(retained));
  assert.equal(open('tiny', fixture(256).file).hit, false);
  const complete = open('valuable', file);
  assert.equal(complete.hit, true);
  assert.deepEqual(complete.bytes, full);
  const malformed = Buffer.from(file);
  malformed.write('junk', 4);
  assert.equal(open('valuable', malformed), null);
  assert.equal(open('valuable', file).hit, false);
});

test('partial indexes require the same origin, length, validators and prefix', () => {
  const {file} = fixture(2 * 1024 * 1024);
  const modified = 'Tue, 07 Jul 2026 10:00:00 GMT';
  const newer = 'Wed, 08 Jul 2026 10:00:00 GMT';
  const changes = [
    ['etag', '"new"', modified, file, file.length],
    ['last-modified', '"v1"', newer, file, file.length],
    ['total', '"v1"', modified, file, file.length + 1],
    ['prefix', '"v1"', modified, Buffer.from(file), file.length]
  ];
  changes[3][3][100] ^= 1;
  for (const [name, tag, stamp, changed, total] of changes) {
    const current = open('partial-' + name, file, '"v1"', modified);
    current.append(current.next, file.subarray(current.next, 1536 * 1024));
    const other = open('other-' + name, file, '"v1"', modified);
    assert.equal(other.partialHit, false);
    const retained = open('partial-' + name, file, '"v1"', modified);
    assert.equal(retained.partialHit, true);
    const invalidated = open('partial-' + name, changed, tag, stamp, total);
    assert.equal(invalidated.hit, false);
    assert.equal(invalidated.partialHit, false);
    assert.equal(invalidated.next, PREFIX_SIZE);
    retained.append(retained.next, file.subarray(retained.next));
    assert.equal(open('partial-' + name, file, '"v1"', modified).partialHit, false);
  }
});

test('a partial hit and later appends do not renew the original five-minute deadline', () => {
  const {file} = fixture(2 * 1024 * 1024);
  const now = Date.now;
  let elapsed = 0;
  const started = now();
  Date.now = () => started + elapsed;
  try {
    const first = open('partial-expiry', file, null);
    first.append(first.next, file.subarray(first.next, 1100 * 1024));
    elapsed = 250000;
    const replay = open('partial-expiry', file, null);
    assert.equal(replay.partialHit, true);
    replay.append(replay.next, file.subarray(replay.next, 1400 * 1024));
    elapsed = 300000;
    replay.append(replay.next, file.subarray(replay.next));
    const expired = open('partial-expiry', file, null);
    assert.equal(expired.partialHit, false);
    assert.equal(expired.hit, false);
    assert.equal(expired.next, PREFIX_SIZE);
  } finally { Date.now = now; }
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
