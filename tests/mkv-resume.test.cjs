const {test} = require('node:test');
const assert = require('node:assert/strict');
const {mkvInfo, mkvOffset} = require('../service/mkv-resume');

function size(n, width = 1) {
  while (n >= 2 ** (7 * width) - 1) width++;
  const bytes = Buffer.alloc(width);
  for (let i = width - 1; i >= 0; i--) {
    bytes[i] = n % 256;
    n = Math.floor(n / 256);
  }
  bytes[0] |= 1 << (8 - width);
  return bytes;
}

function group(id, ...parts) {
  const payload = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(id, 'hex'), size(payload.length), payload]);
}

function value(id, n, width = 1) {
  while (n >= 2 ** (8 * width)) width++;
  const bytes = Buffer.alloc(width);
  for (let i = width - 1; i >= 0; i--) {
    bytes[i] = n % 256;
    n = Math.floor(n / 256);
  }
  return group(id, bytes);
}

function seek(position, id = '1c53bb6b') {
  return group('4dbb', group('53ab', Buffer.from(id, 'hex')), value('53ac', position, 8));
}

function entry(type, track) {
  return group('ae', value('83', type), value('d7', track));
}

function pos(track, cluster, ...extra) {
  return group('b7', value('f7', track), value('f1', cluster), ...extra);
}

function point(time, ...positions) {
  return group('bb', value('b3', time), ...positions);
}

function cues(...points) {
  return group('1c53bb6b', ...points);
}

const TOTAL = 2 ** 32 + 5000000;
const CUES_POSITION = TOTAL - 1000000;
const UNKNOWN = Buffer.from('01ffffffffffffff', 'hex');
const EBML = group('1a45dfa3', group('4282', Buffer.from('matroska')));
const SEGMENT_START = EBML.length + 12;
const TRACKS = group('1654ae6b', entry(2, 1), entry(1, 3), entry(1, 4));
const SEEK_HEAD = group('114d9b74', seek(CUES_POSITION), seek(300, '1654ae6b'));
const INFO = group('1549a966', value('2ad7b1', 2000000));

function prefix({seekHead = SEEK_HEAD, info = INFO, tracks = TRACKS, direct = Buffer.alloc(0),
  known = false, total = TOTAL} = {}) {
  return Buffer.concat([EBML, Buffer.from('18538067', 'hex'),
    known ? size(total - SEGMENT_START, 8) : UNKNOWN,
    seekHead, info, tracks, direct, Buffer.from('1f43b675', 'hex'), UNKNOWN]);
}

test('locates the segment-relative SeekHead Cues position and first video track', () => {
  const expected = {cuesOffset: SEGMENT_START + CUES_POSITION, segmentStart: SEGMENT_START,
    secondsPerTick: 0.002, track: 3};
  assert.deepEqual(mkvInfo(prefix(), TOTAL), expected);
  assert.deepEqual(mkvInfo(prefix({known: true}), TOTAL), expected);
  assert.deepEqual(mkvInfo(prefix({info: group('1549a966')}), TOTAL),
    {...expected, secondsPerTick: 0.001});
});

test('accepts a direct front Cues element and seeks to clusters beyond it', () => {
  const index = cues(point(5000, pos(3, 500000)));
  const info = mkvInfo(prefix({seekHead: Buffer.alloc(0), direct: index}), TOTAL);
  assert.deepEqual(info, {cuesOffset: SEGMENT_START + INFO.length + TRACKS.length,
    segmentStart: SEGMENT_START, secondsPerTick: 0.002, track: 3});
  assert.equal(mkvOffset(index, info, 10, TOTAL), SEGMENT_START + 500000);
});

test('returns the latest eligible cue for the chosen video track at or before the requested time', () => {
  const info = mkvInfo(prefix(), TOTAL);
  const index = cues(
    point(1000, pos(1, 50000), pos(3, 60000, value('f0', 37))),
    point(3000, pos(4, 70000), pos(3, 70000)),
    point(2000, pos(1, 65000)),
    point(4000, pos(3, 80000, group('db', value('96', 3000)))),
    point(4500, pos(3, 90000, value('ea', 100))),
    point(5000, pos(3, 2 ** 32 + 100000)));
  assert.equal(mkvOffset(index, info, 1.999, TOTAL), null);
  assert.equal(mkvOffset(index, info, 2, TOTAL), SEGMENT_START + 60000);
  assert.equal(mkvOffset(index, info, 5.999, TOTAL), SEGMENT_START + 60000);
  assert.equal(mkvOffset(index, info, 6, TOTAL), SEGMENT_START + 70000);
  assert.equal(mkvOffset(index, info, 9.5, TOTAL), SEGMENT_START + 70000);
  assert.equal(mkvOffset(index, info, 10, TOTAL), SEGMENT_START + 2 ** 32 + 100000);
  assert.equal(mkvOffset(index, info, 100, TOTAL), SEGMENT_START + 2 ** 32 + 100000);
  assert.equal(mkvOffset(Buffer.concat([index, Buffer.alloc(64)]), info, 10, TOTAL),
    SEGMENT_START + 2 ** 32 + 100000);
});

test('falls back for missing, conflicting, truncated or unsafe front metadata', () => {
  const fixtures = [
    prefix({seekHead: Buffer.alloc(0)}),
    prefix({seekHead: group('114d9b74', seek(TOTAL))}),
    prefix({seekHead: group('114d9b74', seek(2 ** 53))}),
    prefix({seekHead: group('114d9b74', seek(CUES_POSITION), seek(CUES_POSITION - 1))}),
    prefix({seekHead: group('114d9b74', group('4dbb', group('53ab', Buffer.from('1c53bb6b', 'hex'))))}),
    prefix({seekHead: group('114d9b74', seek(3))}),
    prefix({info: Buffer.alloc(0)}),
    prefix({info: group('1549a966', value('2ad7b1', 0))}),
    prefix({info: group('1549a966', value('2ad7b1', 1000), value('2ad7b1', 2000))}),
    prefix({tracks: group('1654ae6b', entry(2, 1))}),
    prefix({tracks: group('1654ae6b', group('ae', value('83', 1)))}),
    prefix({tracks: group('1654ae6b', entry(2, 1), entry(1, 1))}),
    prefix({direct: cues(point(0, pos(3, 100000)))}),
    prefix().subarray(0, 40),
    prefix({known: true, total: TOTAL + 1}),
    Buffer.alloc(65537),
    Buffer.from([0, 0])
  ];
  for (const bytes of fixtures) assert.equal(mkvInfo(bytes, TOTAL), null);
  assert.equal(mkvInfo(null, TOTAL), null);
  assert.equal(mkvInfo(prefix(), 2 ** 53), null);
});

test('rejects incomplete, malformed, ambiguous or out-of-bounds cue indexes', () => {
  const info = mkvInfo(prefix(), TOTAL);
  const index = cues(point(0, pos(3, 100000)));
  const fixtures = [
    index.subarray(0, index.length - 1),
    cues(point(0, pos(1, 100000))),
    cues(point(0, pos(3, 100000), pos(3, 100001))),
    cues(point(0, pos(3, 100000)), point(0, pos(3, 100001))),
    cues(group('bb', pos(3, 100000))),
    cues(group('bb', value('b3', 0), value('b3', 1), pos(3, 100000))),
    cues(point(0, group('b7', value('f7', 3)))),
    cues(point(0, group('b7', value('f7', 3), value('f7', 4), value('f1', 100000)))),
    cues(point(0, pos(3, TOTAL))),
    cues(point(0, pos(3, 2 ** 53))),
    cues(point(0, pos(3, CUES_POSITION))),
    cues(point(0, pos(3, 100000)), point(5000, pos(3, TOTAL))),
    cues(point(0, pos(3, 100000, group('db', value('96', 0))))),
    Buffer.from('1c53bb6bff', 'hex'),
    Buffer.alloc(2 * 1024 * 1024 + 1)
  ];
  for (const bytes of fixtures) assert.equal(mkvOffset(bytes, info, 0, TOTAL), null);
  for (const seconds of [-1, Infinity, NaN, '1', null]) assert.equal(mkvOffset(index, info, seconds, TOTAL), null);
  assert.equal(mkvOffset(index, null, 0, TOTAL), null);
  assert.equal(mkvOffset(index, info, 0, info.cuesOffset + index.length - 1), null);
  assert.equal(mkvOffset(cues(point(0, pos(3, 100000)), point(0, pos(3, 100000))), info, 0, TOTAL),
    SEGMENT_START + 100000);
});
