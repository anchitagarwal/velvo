const {test} = require('node:test');
const assert = require('node:assert/strict');
const {resumeOffset} = require('../service/mp4-resume');

function words(...values) {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => bytes.writeUInt32BE(value, i * 4));
  return bytes;
}

function box(type, ...parts) {
  const payload = Buffer.concat(parts);
  return Buffer.concat([words(payload.length + 8), Buffer.from(type), payload]);
}

function wideBox(type, ...parts) {
  const payload = Buffer.concat(parts);
  return Buffer.concat([words(1), Buffer.from(type), words(0, payload.length + 16), payload]);
}

function table(type, rows) {
  return box(type, words(0, rows.length, ...rows.flat()));
}

function clock(type, scale, version = 0) {
  return box(type, version ? words(0x01000000, 0, 0, 0, 0, scale, 0, 0, 0) : words(0, 0, 0, scale, 0, 0));
}

function handler(type) {
  return box('hdlr', words(0, 0), Buffer.from(type), words(0, 0, 0));
}

function fixture({timing = [[4, 1000], [5, 500]], sync = [1, 3, 7], mapping = [[1, 3, 1], [3, 1, 1]],
  offsets = [2000, 3000, 4000, 5000, 6000], sizes = [11, 12, 13, 21, 22, 23, 31, 41, 51],
  fixedSize = 0, count = sizes.length, wide = false, version = 0, edit = null, scale = 1000,
  extras = [], fragmented = false} = {}) {
  const stbl = box('stbl',
    table('stts', timing),
    ...(sync === null ? [] : [table('stss', sync)]),
    table('stsc', mapping),
    wide ? table('co64', offsets.map(value => [Math.floor(value / 2 ** 32), value % 2 ** 32])) : table('stco', offsets),
    box('stsz', words(0, fixedSize, count, ...(fixedSize ? [] : sizes))),
    ...extras);
  const audio = box('trak', box('mdia', handler('soun')));
  const video = box('trak', ...(edit ? [box('edts', edit)] : []),
    box('mdia', clock('mdhd', scale, version), handler('vide'), box('minf', stbl)));
  return Buffer.concat([box('ftyp', Buffer.from('isom'), words(0)), box('free'),
    wideBox('moov', clock('mvhd', 1000), audio, video, ...(fragmented ? [box('mvex')] : []))]);
}

test('maps decode times to earlier video sync samples, including the position within their chunk', () => {
  const bytes = fixture();
  assert.equal(resumeOffset(bytes, 0, 10000), 2000);
  assert.equal(resumeOffset(bytes, 1.999, 10000), 2000);
  assert.equal(resumeOffset(bytes, 2, 10000), 2023);
  assert.equal(resumeOffset(bytes, 4.75, 10000), 2023);
  assert.equal(resumeOffset(bytes, 5, 10000), 4000);
  assert.equal(resumeOffset(bytes, 6.499, 10000), 4000);
  assert.equal(resumeOffset(bytes, 6.5, 10000), null);
});

test('supports all-sync video, fixed sizes, co64 offsets and version 1 media headers', () => {
  const start = 2 ** 32;
  const bytes = fixture({sync: null, fixedSize: 100, wide: true, version: 1,
    offsets: [start + 1000, start + 2000, start + 3000, start + 4000, start + 5000]});
  assert.equal(resumeOffset(bytes, 2.5, start + 10000), start + 1200);
  assert.equal(resumeOffset(bytes, 4, start + 10000), start + 2100);
  assert.equal(resumeOffset(bytes, 6.1, start + 10000), start + 5000);
  assert.equal(resumeOffset(fixture({sync: null}), 4, 10000), 3021);
});

test('supports simple edit-list time shifts and falls back during an empty leading edit', () => {
  const edit = table('elst', [[1000, 0xffffffff, 65536], [4500, 2000, 65536]]);
  const bytes = fixture({edit});
  assert.equal(resumeOffset(bytes, 0.5, 10000), null);
  assert.equal(resumeOffset(bytes, 1, 10000), 2023);
  assert.equal(resumeOffset(bytes, 4, 10000), 4000);
  assert.equal(resumeOffset(bytes, 5.5, 10000), null);
  assert.equal(resumeOffset(fixture({edit: table('elst', [[1000, 0, 0]])}), 0, 10000), null);
  assert.equal(resumeOffset(fixture({edit: table('elst', [[1000, 0, 65536], [1000, 0, 65536]])}), 0, 10000), null);
});

test('rejects missing, truncated, inconsistent or out-of-bounds sample tables', () => {
  const bad = [
    fixture({timing: [[8, 1000]]}),
    fixture({timing: [[9, 0]]}),
    fixture({sync: [2, 1]}),
    fixture({sync: [1, 10]}),
    fixture({sync: []}),
    fixture({mapping: [[2, 3, 1], [3, 1, 1]]}),
    fixture({mapping: [[1, 3, 1], [1, 1, 1]]}),
    fixture({mapping: [[1, 2, 1]]}),
    fixture({mapping: [[1, 0, 1]]}),
    fixture({count: 1000001}),
    fixture({count: 10}),
    fixture({scale: 0}),
    fixture({offsets: [8, 3000, 4000, 5000, 6000]}),
    fixture({offsets: [9990, 3000, 4000, 5000, 6000]}),
    fixture({wide: true, offsets: [2 ** 53, 3000, 4000, 5000, 6000]}),
    fixture({extras: [table('co64', [[0, 2000]])]}),
    fixture({fragmented: true}),
    fixture({sync: [3, 7]})
  ];
  for (const bytes of bad) assert.equal(resumeOffset(bytes, 0, 10000), null);
});

test('requires a bounded contiguous front index and valid seek arguments', () => {
  const bytes = fixture();
  const invalid = [null, Buffer.alloc(0), bytes.subarray(0, bytes.length - 1),
    bytes.subarray(16), Buffer.concat([bytes, box('free')]), Buffer.alloc(16 * 1024 * 1024 + 1),
    Buffer.concat([box('ftyp'), box('moov', box('trak', box('mdia', handler('soun'))))])];
  for (const input of invalid) assert.equal(resumeOffset(input, 0, 10000), null);
  for (const seconds of [-1, NaN, Infinity, '1', null]) assert.equal(resumeOffset(bytes, seconds, 10000), null);
  assert.equal(resumeOffset(bytes, 0, bytes.length), null);
  assert.equal(resumeOffset(bytes, 0, 2 ** 53), null);
});
