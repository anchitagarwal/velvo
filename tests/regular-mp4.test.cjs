// SPDX-License-Identifier: GPL-3.0-or-later
// Pictures from MP4 files whose index is not at their front: how the index is
// found, put together and refused (mp4-late-index.js), and how long it is kept.
// Media is synthetic (relay-frame-fixture.cjs), the relay and the service are
// real. Real decoding is checked by the fixtures in tools/browser-fixture.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {movie, random, box, full, u16, u32, FPS, STEP} = require('./relay-frame-fixture.cjs');
const {loadService} = require('./luna-fixture.cjs');
// Lets a test hold back what the parser found (held). It has to be here before
// anything takes the function from the module.
const parser = require('../service/avc-track'), parse = parser.readVideoTrack;
let held = null;
parser.readVideoTrack = async (...args) => { const found = await parse(...args); if (held) { held.reached(); await held.until; } return found; };
function hold() {
  let reached, release;
  const at = new Promise(resolve => { reached = resolve; });
  held = {reached, until:new Promise(resolve => { release = resolve; })};
  return {at, release() { held = null; release(); }};
}
const {boxWalk, walkOn, openingWalk, passedUnseen} = require('../service/mp4-startup');
const {createLateIndex} = require('../service/mp4-late-index');
const {readVideoTrack} = require('../service/avc-track');
const {createFrameCapture} = require('../service/frame-capture');
const {openRelay} = require('../service/vod-relay');

const settle = async (turns = 40) => { for (let i = 0; i < turns; i++) await new Promise(resolve => setImmediate(resolve)); };
const frameTime = number => (number + 0.4) / FPS;
const regular = (options = {}) => movie({gops:6, gop:24, tail:true, ...options});
const box64 = (type, content) => Buffer.concat([u32(1), Buffer.from(type), u32(0), u32(content.length + 16), content]);

// Feeds a file, or parts of it, to a late index. Resolves to what it says, or
// null if it says nothing.
async function told(file, pieces = [[0, file.length]]) {
  const late = createLateIndex(boxWalk(file.length));
  let said = null, times = 0;
  late.wait(result => { said = result; times++; });
  for (const [from, to] of pieces) late.add(from, file.subarray(from, to));
  await settle();
  assert.ok(times <= 1);
  return Object.assign({late}, said);
}

// ---- finding and reading the index

test('the index is found by the sizes of the boxes from the start of the file, in whatever pieces they come', async () => {
  const film = regular(), {file, moov, media} = film, r = random(5);
  // Something that looks like an index in the middle of the media.
  const decoy = regular({sample:(item, r) => item.index === 40 ? Buffer.concat([film.samples[40].bytes.subarray(0, 40), film.file.subarray(moov.start, moov.start + 900)]) : null});
  for (const one of [film, decoy]) {
    const pieces = [[[0, one.file.length]], [[0, 5], [5, 17], [17, 40], [40, one.moov.start + 3], [one.moov.start + 3, one.moov.start + 11], [one.moov.start + 11, one.file.length]],
      // The app's own way: sixteen bytes at each box, then the index.
      [[0, 16], [16, 32], [one.media.start - 8, one.media.start + 8], [one.moov.start, one.moov.start + 16], [one.moov.start, one.moov.end]],
      // A player's: some of the start, the end, twice and from before the index.
      [[0, 9000], [one.moov.start - 500, one.moov.start + 700], [one.moov.start - 100, one.moov.start + 90], [one.moov.start + 600, one.file.length]]];
    for (let i = 0; i < 20; i++) {
      const cuts = [0, ...Array.from({length:30}, () => Math.floor(r() * one.file.length)), one.file.length].sort((a, b) => a - b);
      pieces.push(cuts.slice(1).map((to, n) => [cuts[n], to]));
    }
    for (const list of pieces) {
      const {track, place, late} = await told(one.file, list);
      assert.deepEqual(place, one.media);
      assert.equal(track.samples, one.samples.length);
      assert.equal(late.memory(), one.moov.end - one.moov.start, 'the index and nothing else');
    }
  }
  // Byte by byte.
  const small = regular({gops:1, gop:4});
  assert.ok((await told(small.file, Array.from(small.file, (_, i) => [i, i + 1]))).track);
  // Boxes without meaning anywhere, long headers, an index that comes first.
  const free = n => box('free', Buffer.alloc(n));
  const odd = regular({behind:[free(3), box('uuid', Buffer.alloc(16))], after:[free(0), box('skip', Buffer.alloc(70))], between:[box('wide')]});
  assert.ok((await told(odd.file)).track);
  const index = file.subarray(moov.start, moov.end), long = regular({between:[], brand:box('ftyp', Buffer.from('isom'), Buffer.alloc(4))});
  assert.ok((await told(Buffer.concat([file.subarray(0, moov.start), box64('moov', index.subarray(8))]))).track, 'an index with a long header');
  const wide = regular({between:[], offset:8}), body = wide.file.subarray(wide.media.start, wide.media.end);
  const stretched = await told(Buffer.concat([wide.file.subarray(0, 16), box64('mdat', body), wide.file.subarray(wide.moov.start)]));
  assert.deepEqual([!!stretched.track, stretched.place], [true, {start:wide.media.start + 8, end:wide.media.end + 8}]);
  assert.ok((await told(long.file)).track);
  const front = movie({gops:3, gop:24}), seen = await told(front.file);
  assert.ok(seen.track && seen.place.start > front.header, 'also where the relay was opened without looking');
});

test('the boxes have to be plain, once each, and to add up to the file', async () => {
  const film = regular(), {file, moov, media} = film, index = file.subarray(moov.start, moov.end), head = file.subarray(0, 16), start = file.subarray(0, moov.start), join = (...parts) => Buffer.concat(parts);
  const sized = (type, size, content = Buffer.alloc(0)) => join(u32(size), Buffer.from(type), content), mdat = file.subarray(media.start - 8, media.end), changed = (at, value) => { const copy = Buffer.from(file); copy.writeUInt32BE(value, at); return copy; };
  const cases = {
    'no first box':['layout', file.subarray(16)], 'another container':['layout', join(Buffer.from('1a45dfa3934282886d6174726f736b61', 'hex'), file)], 'the first box twice':['layout', join(head, file)], 'the first box later':['layout', join(box('free'), file)],
    'two media boxes':['layout', join(start, box('mdat', Buffer.alloc(20)), index)], 'an empty one more':['layout', join(head, box('mdat'), file.subarray(16))], 'media after the index':['layout', join(file, box('mdat', Buffer.alloc(9)))],
    'two indexes':['layout', join(file, index)], 'one at each end':['layout', join(head, index, file.subarray(16))], 'an unknown box':['layout', join(start, box('meta', Buffer.alloc(9)), index)], 'an unknown box after it':['layout', join(file, box('udta'))],
    'fragments':['fragmented', join(file, box('moof', Buffer.alloc(30)), box('mdat'))], 'fragments before it':['fragmented', join(start, box('moof'), index)], 'a list of fragments':['fragmented', join(head, box('sidx', Buffer.alloc(30)), file.subarray(16))], 'its counterpart at the end':['fragmented', join(file, box('mfra', Buffer.alloc(30)))],
    'media up to the end':['no-index', join(head, sized('mdat', 0, Buffer.alloc(300)))], 'no index':['no-index', start], 'no media':['no-index', join(head, index)],
    'an index without a size':['layout', join(start, sized('moov', 0, index.subarray(8)))], 'too small a box':['layout', join(head, sized('free', 7), file.subarray(16))], 'too small a uuid':['layout', join(head, box('uuid', Buffer.alloc(8)), file.subarray(16))],
    'a long header with a short size':['layout', join(head, u32(1), Buffer.from('free'), u32(0), u32(15), file.subarray(16))], 'an unsafe size':['layout', join(head, u32(1), Buffer.from('free'), u32(0x7fffffff), u32(0), file.subarray(16))],
    'bytes left over':['layout', join(file, Buffer.alloc(5))], 'media beyond the file':['layout', changed(media.start - 8, file.length)], 'an index cut off':['layout', file.subarray(0, file.length - 9)],
    'more boxes than any file needs':['layout', join(head, ...Array(70).fill(box('free')), mdat, index)], 'too large an index':['oversize', join(start, box('moov', Buffer.alloc(16 * 1048576)))],
    'media one byte short':['layout', changed(media.start - 8, media.end - media.start + 7)], 'fragments to come':['fragmented', regular({movieBoxes:[box('mvex')]}).file], 'encrypted':['encrypted', regular({sampleType:'encv'}).file],
    'no picture track':['video-tracks', regular({videoTracks:0}).file], 'two picture tracks':['video-tracks', regular({videoTracks:2}).file], 'another codec':['codec', regular({sampleType:'hvc1'}).file], 'a compressed index':['timing', join(start, box('moov', box('cmov', Buffer.alloc(50))))]
  };
  for (const [name, [reason, bytes]] of Object.entries(cases)) {
    const answer = await told(bytes);
    assert.deepEqual([answer.reason, answer.track, answer.late.memory()], [reason, undefined, 0], name);
    // It is final. The real file afterwards changes nothing.
    answer.late.add(0, file);
    await settle();
    let again;
    answer.late.wait(result => { again = result; });
    assert.equal(again.reason, reason, name);
  }
});

test('an index with a hole, unproven boxes behind it, or two versions of a byte is not used', async () => {
  const film = regular({after:[box('free', Buffer.alloc(40))]}), {file, moov, media} = film, middle = moov.start + 2000;
  for (const pieces of [[[0, 100]], [[0, 100], [moov.start, moov.end - 1]], [[0, 100], [moov.start, middle], [middle + 1, file.length]], [[0, 100], [moov.start, moov.end]], [[0, 100], [moov.start, moov.end + 7]]]) {
    const answer = await told(file, pieces);
    assert.deepEqual([answer.track, answer.reason], [undefined, undefined], JSON.stringify(pieces));
  }
  // Bytes beyond the next missing header may be of the index, and nobody can tell.
  for (const pieces of [[[0, 100], [moov.start + 1, file.length]], [[media.start, file.length]], [[16, file.length]], [[0, 6], [7, file.length]], [[0, 100], [moov.end + 3, moov.end + 9]], [[0, 100], [file.length - 1, file.length]]]) {
    const answer = await told(file, [...pieces, [0, file.length]]);
    assert.deepEqual([answer.track, answer.reason, answer.late.memory()], [undefined, 'unseen', 0], JSON.stringify(pieces));
  }
  // What is missing may come later, in any way.
  assert.ok((await told(file, [[0, 100], [moov.start, middle], [middle + 1, file.length], [middle - 5, middle + 1], [middle + 1, file.length]])).track);
  assert.ok((await told(file, [[0, 100], [moov.start, moov.end], [moov.end - 4, moov.end + 8]])).track);
  const late = createLateIndex(boxWalk(file.length)), other = Buffer.from(file);
  let said = null;
  late.wait(result => { said = result; });
  late.add(0, file.subarray(0, 100));
  late.add(moov.start, file.subarray(moov.start, middle));
  other[middle - 10] ^= 1;
  late.add(moov.start, other.subarray(moov.start, file.length));
  await settle();
  assert.deepEqual([said, late.memory()], [{reason:'conflict'}, 0]);
  // Given up while it is read: nothing is said and nothing kept.
  const stopped = createLateIndex(boxWalk(file.length));
  stopped.wait(() => assert.fail('it was stopped'));
  stopped.add(0, file);
  stopped.stop();
  await settle();
  stopped.add(0, file);
  await settle();
  assert.equal(stopped.memory(), 0);
});

test('the opening tells where the boxes lie and keeps no media', () => {
  const film = regular(), walk = walkOn(boxWalk(film.file.length), 0, film.file.subarray(0, 65536));
  assert.deepEqual([walk.at, walk.media, walk.index, walk.done, walk.reason, walk.header.length], [film.moov.start, film.media, null, false, null, 0]);
  const cut = walkOn(boxWalk(film.file.length), 0, film.file.subarray(0, film.media.start - 2));
  assert.deepEqual([cut.at, cut.header.length], [film.media.start - 8, 6], 'at most the header it is in');
});

test('wherever the index lies, the same pictures belong to the same times', async () => {
  const r = random(9);
  for (const options of [{}, {durations:i => STEP / 2 * (1 + i * 7 % 4), delay:3000}, {scale:24000, durations:() => 1001, delay:2002}, {ctts:null, gop:2, gops:20, delay:0}, {perChunk:1, sync:null, gop:1, gops:9}, {audioTrack:null, sound:0}]) {
    const late = regular(options), front = movie({gops:6, gop:24, ...options}), {track, reason} = await told(late.file), {track:plain} = await readVideoTrack(front.file.subarray(0, front.header), front.file.length);
    assert.equal(reason, undefined);
    let hits = 0;
    for (let i = 0; i < 800; i++) {
      const t = r() * late.seconds * 1.02, shown = track.shown(t);
      assert.deepEqual(shown, plain.shown(t));
      if (!shown.reason) { hits++; assert.equal(late.samples[shown.sample].number, late.at(t)); }
    }
    assert.ok(hits > 600);
    const seen = [];
    track.visit(0, late.file.length, (sample, offset, size) => seen.push([offset, size]), () => false);
    assert.deepEqual(seen, late.samples.map(item => [item.offset, item.bytes.length]));
  }
});

test('all media has to lie in the media box, whatever the length of the index', async () => {
  const {file, media, moov} = regular(), moved = by => regular({offset:by}).file;
  // The index is longer than where the media starts, which says nothing here.
  assert.ok(moov.end - moov.start > media.start);
  for (const by of [-1, -media.start, 1, moov.end - media.end]) assert.equal((await told(moved(by))).reason, 'layout', String(by));
  const sound = change => regular({audio:(places, parts) => Object.values({...parts, stco:full('stco', u32(places.length), ...places.map((at, i) => u32(change(at, i))))})}).file;
  assert.equal((await told(sound((at, i) => i ? at : 20))).reason, 'layout', 'sound before the media box');
  assert.equal((await told(sound((at, i) => i ? at : moov.start + 9))).reason, 'layout', 'sound in the index');
  assert.equal((await told(sound((at, i) => i === 3 ? at + 1 : at))).reason, 'overlap');
  // Beyond 4 GiB: only the bytes that matter are there.
  const far = 5e9, places64 = places => full('co64', u32(places.length), ...places.flatMap(at => [u32(Math.floor(at / 4294967296)), u32(at % 4294967296)]));
  const film = regular({stco:places => places64(places.map(at => at + far)), audio:(places, parts) => { delete parts.stco; return [...Object.values(parts), places64(places.map(at => at + far))]; }}), total = film.file.length + far + 8;
  const late = createLateIndex(boxWalk(total)), index = film.file.subarray(film.moov.start), size = film.media.end - film.media.start + far + 16;
  let said;
  late.wait(result => { said = result; });
  late.add(0, Buffer.concat([film.file.subarray(0, film.media.start - 8), u32(1), Buffer.from('mdat'), u32(Math.floor(size / 4294967296)), u32(size % 4294967296)]));
  late.add(total - index.length, index);
  await settle();
  assert.equal(said.reason, undefined);
  const seen = [], {track, place} = said, wanted = film.samples[70];
  assert.deepEqual(place, {start:film.media.start + 8, end:film.media.end + far + 8});
  track.visit(wanted.offset + far, wanted.offset + far + 1, (sample, offset, size) => seen.push([sample, offset, size]), () => false);
  assert.deepEqual(seen, [[70, wanted.offset + far, wanted.bytes.length]]);
});

test('no damage to the index or the boxes gives anything but a reason, silence or a sound track', async () => {
  const film = regular({gops:2}), r = random(11);
  let tracks = 0;
  for (let i = 0; i < 1200; i++) {
    const damaged = Buffer.from(film.file);
    for (let n = 0; n < 1 + i % 3; n++) damaged[i % 4 ? film.moov.start + Math.floor(r() * (film.moov.end - film.moov.start)) : Math.floor(r() * film.media.start)] = Math.floor(r() * 256);
    const {track, reason} = await told(damaged);
    if (reason) assert.match(reason, /^[a-z-]+$/);
    if (!track) continue;
    tracks++;
    track.visit(0, damaged.length, (sample, offset, size) => assert.ok(offset >= film.media.start - 8 && offset + size <= film.media.end + 8), () => false);
    for (let t = 0; t < 2; t += 0.37) { const shown = track.shown(t); assert.ok(shown.reason || shown.sample < 1000); }
  }
  assert.ok(tracks);
});

test('an index as long as that of a film of 145 minutes is read in slices, with memory in proportion', async () => {
  // As many pictures and as much sound as 8,700 s have, one of each per chunk.
  const count = 208800, table = (each, fill) => { const bytes = Buffer.alloc(count * each); for (let i = 0; i < count; i++) fill(bytes, i * each, i); return bytes; }, rows = (type, ...values) => full(type, u32(1), ...values.map(u32));
  const place = by => full('stco', u32(count), table(4, (bytes, at, i) => bytes.writeUInt32BE(1000 + i * 20 + by, at))), size = full('stsz', u32(0), u32(count), table(4, (bytes, at) => bytes.writeUInt32BE(10, at)));
  const film = regular({gops:1, gop:1, ticks:count * STEP, stts:rows('stts', count, STEP), ctts:full('ctts', u32(count), table(8, (bytes, at) => { bytes.writeUInt32BE(1, at); bytes.writeUInt32BE(STEP, at + 4); })), stsz:size, stsc:rows('stsc', 1, 1, 1), stco:() => place(0), sync:null,
    edit:full('elst', u32(1), u32(Math.round(count / FPS * 1000)), u32(STEP), u32(65536)), audio:(_, parts) => [parts.stsd, rows('stts', count, STEP), size, rows('stsc', 1, 1, 1), place(10)]});
  const index = film.file.subarray(film.moov.start, film.moov.end), end = 1000 + count * 20, late = createLateIndex(boxWalk(end + index.length)), piece = 65536;
  let turns = 0, longest = 0, last = performance.now(), said = null;
  late.wait(result => { said = result; });
  late.add(0, Buffer.concat([film.file.subarray(0, 16), u32(end - 16), Buffer.from('mdat')]));
  const began = performance.now();
  let adding = 0;
  for (let at = 0; at < index.length; at += piece) { const from = performance.now(); late.add(end + at, index.subarray(at, at + piece)); adding = Math.max(adding, performance.now() - from); }
  last = performance.now();
  while (!said) { await new Promise(resolve => setImmediate(resolve)); const now = performance.now(); longest = Math.max(longest, now - last); last = now; turns++; }
  assert.equal(said.reason, undefined);
  assert.equal(said.track.samples, count);
  assert.equal(late.memory(), index.length);
  assert.ok(index.length < 6 * 1048576 && said.track.memory <= count * 12 + 16);
  assert.ok(turns > 100 && longest < 250 && adding < 50, `${turns} turns, ${longest} ms, ${adding} ms, ${performance.now() - began} ms in all`);
});

// ---- through the relay

// One address behind a redirect. address(n), tag(n): for the request after n answers.
async function origin(t, film, {tag = () => '"film"', address = () => '/media', body = () => film.file, breakAt = null} = {}) {
  const ranges = [], server = http.createServer((req, res) => {
    if (req.url === '/movie') { res.writeHead(302, {Location:address(ranges.length)}).end(); return; }
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range), end = b ? +b : film.file.length - 1, file = body(ranges.length), name = tag(ranges.length);
    ranges.push([+a, end]);
    res.writeHead(206, {'Content-Range':`bytes ${a}-${end}/${film.file.length}`, 'Content-Length':end - a + 1, ...(name ? {ETag:name} : {})});
    if (breakAt !== null && !server.broken && +a > 0 && +a < breakAt && end > breakAt) { server.broken = true; res.write(file.subarray(+a, breakAt), () => setTimeout(() => res.destroy(), 30)); return; }
    let at = +a;
    (function send() {
      while (at <= end) { const next = Math.min(end + 1, at + 1 + (at * 7919) % 48000), more = res.write(file.subarray(at, next)); at = next; if (!more) { res.once('drain', send); return; } }
      res.end();
    }());
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return {url:'http://127.0.0.1:' + server.address().port + '/movie', ranges};
}
async function read(url, from, to, app = false) {
  const response = await fetch(url, {headers:{Range:`bytes=${from}-${to === undefined ? '' : to}`, ...(app ? {Origin:'null'} : {})}});
  const bytes = Buffer.from(await response.arrayBuffer());
  await settle();
  return bytes;
}
// How the app reads the names of the tracks (A.probeMP4).
async function names(url, film) {
  for (let at = 0; at < film.file.length;) {
    const head = await read(url, at, at + 15, true), size = head.readUInt32BE(0);
    if (head.toString('latin1', 4, 8) === 'moov') { await read(url, at, at + size - 1, true); return; }
    at += size;
  }
}
// How a player starts: the beginning, then the index, then the media.
async function begins(url, film, first = 200) { await read(url, 0, film.media.start + first); await read(url, film.moov.start); }

// The service with one relay open. arm() is one subscription.
async function opened(t, film, {fast = true, keep = true, ...options} = {}) {
  const source = await origin(t, film, options), service = loadService();
  const open = service.call('open', {url:source.url, container:'mp4', subscribe:true, ...(fast ? {fastStart:true} : {}), ...(keep ? {frames:true} : {})});
  await open.done;
  t.after(() => open.cancel());
  const {url, frontIndexed} = open.replies[0];
  assert.equal(frontIndexed, false);
  let ids = 0;
  return {source, service, url, open, arm() {
    let heard = () => {};
    const one = service.call('frames', {relay:url, subscribe:true}, reply => heard(reply)), id = one.replies[0].arm;
    return {...one, id, on(call) { heard = call; }, number(number) {
      const reply = service.call('frame', {arm:id, id:++ids, seconds:frameTime(number)}).replies[0];
      if (reply.status !== 'hit') return reply.reason;
      return Math.round(reply.seconds * FPS);
    }};
  }};
}

test('pictures come from what a player reads anyway, however the relay was opened, without a request or byte more', async t => {
  const film = regular({gops:8}), log = [];
  for (const [fast, keep] of [[true, true], [true, false], [false, true], [false, false]]) {
    const {url, source, arm, service} = await opened(t, film, {fast, keep}), frames = keep ? arm() : null;
    await begins(url, film);
    assert.ok((await read(url, film.media.start)).equals(film.file.subarray(film.media.start)));
    const before = source.ranges.length;
    if (keep) for (const number of [0, 1, 2, 3, 23, 24, 25, 100, 191]) assert.equal(frames.number(number), number);
    assert.equal(source.ranges.length, before, 'asking fetched nothing');
    log.push(source.ranges);
    if (!keep) assert.ok(!service.loaded.some(name => /frame/.test(name)));
  }
  assert.deepEqual(log[0], log[1]);
  assert.deepEqual(log[2], log[3]);
});

test('no media is kept before the index is proven, and none from reads of the app', async t => {
  const film = regular({gops:8}), {url, arm} = await opened(t, film), frames = arm(), cut = film.samples[60].offset;
  await read(url, 0, cut);
  assert.equal(frames.number(10), 'pending');
  // The app alone brings the index. The media it reads along is not kept.
  await names(url, film);
  assert.equal(frames.number(10), 'missing', 'what went by before is gone');
  await read(url, 0, cut, true);
  assert.equal(frames.number(10), 'missing');
  // The player goes on from there: the group it is in lacks its start.
  await read(url, cut + 1);
  for (const [number, wanted] of [[10, 'missing'], [50, 'missing'], [71, 'missing'], [72, 72], [150, 150]]) assert.equal(frames.number(number), wanted, String(number));
});

test('a relay prepared while browsing: what the opening told and the player\'s later reads are enough', async t => {
  const film = regular({gops:8}), {url, arm, source} = await opened(t, film, {keep:false});
  await names(url, film);                    // for the details page, before anyone may keep anything
  const frames = arm();
  assert.equal(frames.number(10), 'pending');
  await read(url, film.moov.start);
  await read(url, film.samples[24].offset);
  for (const [number, wanted] of [[10, 'missing'], [30, 30], [191, 191]]) assert.equal(frames.number(number), wanted);
  assert.equal(source.ranges.length, 8);
});

test('only one named copy at one address counts, for the index as for the media', async t => {
  const film = regular({gops:8}), other = {...film, file:Buffer.from(film.file)};
  other.file.fill(7, film.samples[80].offset, film.samples[90].offset);
  for (const tag of [null, 'W/"film"', 'film', '""']) {
    const {url, service} = await opened(t, film, {tag:() => tag}), armed = service.call('frames', {relay:url, subscribe:true});
    assert.equal(armed.replies[0].reason, 'no-validator', String(tag));
    await begins(url, film);
    assert.ok((await read(url, film.media.start)).length, 'it plays');
  }
  // The redirect leads elsewhere from the third request on, or to the index only.
  for (const address of [n => n < 3 ? '/a' : '/b', n => n === 1 ? '/b' : '/a', n => `/m?${n}`]) {
    const {url, service, arm} = await opened(t, film, {fast:false, address, body:n => n < 3 ? film.file : other.file}), frames = arm();
    await begins(url, film);
    await read(url, film.media.start);
    assert.equal(frames.number(100), 'stale');
    assert.equal(service.log.filter(entry => entry.reason === 'resource').length, 1);
    assert.equal(service.call('frames', {relay:url, subscribe:true}).replies[0].reason, 'no-validator');
  }
});

test('a file that cannot be used is refused once and for all, and plays', async t => {
  const film = regular({movieBoxes:[box('mvex')]}), {url, arm, service} = await opened(t, film), frames = arm();
  await begins(url, film);
  assert.deepEqual(frames.replies.slice(1), [{returnValue:true, event:'end', reason:'fragmented'}]);
  assert.ok((await read(url, 0)).equals(film.file));
  assert.ok(service.log.length);
  // What the opening shows is enough to say no at once.
  const odd = regular({between:[box('meta', Buffer.alloc(20))]}), second = await opened(t, odd);
  assert.equal(second.service.call('frames', {relay:second.url, subscribe:true}).replies[0].reason, 'layout');
  assert.ok((await read(second.url, 0)).equals(odd.file));
  // Matroska by the wrong name, opened without a look at it.
  const wrong = {file:Buffer.concat([Buffer.from('1a45dfa3934282886d6174726f736b61', 'hex'), Buffer.alloc(90000, 9)])}, third = await opened(t, wrong, {fast:false}), named = third.arm();
  await read(third.url, 0);
  assert.equal(named.replies[1].reason, 'layout');
});

test('the origin breaks off in the index and in the media: the index goes on, no video does', async t => {
  const film = regular({gops:8});
  const inside = await opened(t, film, {breakAt:film.moov.start + 3000}), first = inside.arm();
  await begins(inside.url, film);
  assert.equal(first.replies[1].reason, 'reset');
  const second = inside.arm();
  await read(inside.url, film.media.start);
  assert.equal(second.number(5), 5, 'put together from both connections');
  const later = await opened(t, film, {breakAt:film.samples[100].offset + 7}), old = later.arm();
  await begins(later.url, film);
  assert.equal(old.number(5), 'missing');
  let fresh = null;
  old.on(reply => { if (reply.event === 'end') fresh = later.arm(); });
  assert.ok((await read(later.url, film.media.start)).equals(film.file.subarray(film.media.start)));
  for (const [number, wanted] of [[5, 'missing'], [97, 'missing'], [120, 120]]) assert.equal(fresh.number(number), wanted);
});

// ---- how long the index is kept

test('after a seek the next arm has the index at once and none of the video', async t => {
  const film = regular({gops:8}), {url, arm} = await opened(t, film), first = arm();
  await begins(url, film);
  await read(url, film.media.start, film.samples[72].offset);
  assert.equal(first.number(30), 30);
  const second = arm();                      // the new one, then the end of the old one
  first.cancel();
  assert.deepEqual([first.number(30), second.number(30)], ['stale', 'missing']);
  // The very first picture after the seek is there: nothing had to be read.
  await read(url, film.samples[120].offset);
  for (const [number, wanted] of [[30, 'missing'], [120, 120], [121, 121]]) assert.equal(second.number(number), wanted);
  // Canceled with no other after it, the permission is over, and so is the index.
  second.cancel();
  const third = arm();
  await read(url, film.samples[24].offset, film.samples[60].offset);
  assert.equal(third.number(30), 'pending');
  await read(url, film.samples[60].offset); // on to the end of the file, so past the index
  await read(url, film.samples[24].offset, film.samples[60].offset);
  assert.equal(third.number(30), 30, 'put together anew, from what the player reads again');
});

test('frame-session.js keeps the index from arm to arm, and for a moment after a break, and lets it go with everything else', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const session = require('../service/frame-session'), watchers = [];
  let forgotten = 0, single = true;
  const relay = {watch(create) { const seen = {end:null}, one = create({container:'mp4', single, total:9e6, held:() => [], index:() => ({state:'none', bytes:null, mediaData:null}), late:() => ({wait() {}, memory:() => 0}), detach() {}}); watchers.push(Object.assign(seen, {one})); return one.stats().active ? one : null; }, forgetIndex() { forgotten++; }};
  const start = () => { forgotten = 0; watchers.length = 0; return {relay}; }, message = token => ({uniqueToken:token, respond() {}}), last = () => watchers[watchers.length - 1].one;
  let own = start();
  session.attach(own);
  t.mock.timers.tick(14999); assert.equal(forgotten, 0);
  t.mock.timers.tick(2); assert.equal(forgotten, 1, 'nobody claimed it');
  own = start(); session.attach(own); session.arm(own, message('1')); t.mock.timers.tick(60000);
  assert.deepEqual([forgotten, watchers.length], [0, 1]);
  session.arm(own, message('2')); session.disarm(own, '1');
  assert.deepEqual([forgotten, last().stats().active], [0, true], 'one after the other');
  session.disarm(own, '2');
  assert.equal(forgotten, 1);
  own = start(); session.arm(own, message('1')); last().reset(); t.mock.timers.tick(14999);
  assert.equal(forgotten, 0);
  session.arm(own, message('2')); session.disarm(own, '1'); t.mock.timers.tick(60000);
  assert.equal(forgotten, 0, 'armed again after the break');
  last().reset(); session.disarm(own, '2');
  assert.equal(forgotten, 1, 'canceled after the break');
  own = start(); session.arm(own, message('1')); last().reset(); t.mock.timers.tick(15001);
  assert.equal(forgotten, 1, 'nobody came back');
  own = start(); session.attach(own); last().reset(); t.mock.timers.tick(15001);
  assert.equal(forgotten, 1, 'a break before the first arm');
  own = start(); session.arm(own, message('1')); last().reset('resource');
  assert.equal(forgotten, 1, 'another address');
  own = start(); single = false; session.arm(own, message('1'));
  assert.equal(forgotten, 1, 'refused');
});

test('the relay drops it when it closes, when another address answers, and only makes one when asked', async t => {
  const film = regular({gops:8}), source = await origin(t, film, {address:n => n < 4 ? '/a' : '/b'}), relay = await openRelay(source.url, 'video/mp4', null, 'Velvo', {});
  t.after(() => relay.close());
  let late = null;
  relay.watch(() => ({observe() {}, stop() {}}));
  await begins(relay.url, film);             // no one asked, so nothing was put together
  relay.watch(() => null);
  const other = await openRelay(source.url, 'video/mp4', null, 'Velvo', {});
  t.after(() => other.close());
  assert.equal(other.watch(given => { late = given.late(); assert.equal(given.late(), late); return null; }), null);
  await begins(other.url, film);
  let said = 'nothing';
  late.wait(result => { said = result; });
  assert.deepEqual([said, late.memory()], ['nothing', 0], 'the address changed');
  // An MP4 with its index in memory and a Matroska file have none.
  const front = movie({gops:2, gop:24}), plain = await openRelay((await origin(t, front)).url, 'video/mp4', null, 'Velvo', {fastStart:true});
  t.after(() => plain.close());
  let none = 'nothing';
  plain.watch(given => { none = given.late(); return null; });
  assert.equal(none, null);
  const again = await origin(t, film), closing = await openRelay(again.url, 'video/mp4', null, 'Velvo', {fastStart:true}), ends = [];
  closing.watch(given => { late = given.late(); return createFrameCapture({...given, onEnd(reason) { ends.push(reason); }}); });
  await begins(closing.url, film);
  assert.ok(late.memory() > 1000);
  closing.close();
  assert.deepEqual([late.memory(), ends], [0, ['stopped']]);
});

// ---- two versions of one file, with the same address, length and tag

// They differ only in when two pictures of the second group are shown: samples
// 25 and 26 change places. Media, tables and lengths are the same, and each is
// sound by itself. The picture at frameTime(27) is sample 25 in a and 26 in b.
function versions(options = {}) {
  const plain = {gops:5, gop:24, delay:3 * STEP, after:[box('free', Buffer.alloc(48))], ...options}, {samples} = regular(plain), pts = samples.map(item => item.pts);
  const timed = list => full('ctts', u32(list.length), ...list.map((at, i) => Buffer.concat([u32(1), u32(at + 3 * STEP - i * STEP)]))), swapped = pts.slice();
  [swapped[25], swapped[26]] = [pts[26], pts[25]];
  const a = regular({...plain, ctts:timed(pts)}), b = regular({...plain, ctts:timed(swapped)});
  assert.deepEqual([a.file.length, a.moov, a.media], [b.file.length, b.moov, b.media]);
  assert.ok(a.file.subarray(0, a.moov.start).equals(b.file.subarray(0, b.moov.start)) && !a.file.equals(b.file));
  return {a, b};
}
// The video of the answer has to be the group up to one sample, byte for byte.
function given(service, arm, film, last, id = 1) {
  const reply = service.call('frame', {arm:arm.id, id, seconds:frameTime(27)}).replies[0];
  assert.deepEqual([reply.status, reply.parts, reply.sizes.length], ['hit', 1, last - 23], JSON.stringify(reply.reason));
  assert.ok(Buffer.from(reply.data, 'base64').equals(Buffer.concat(film.samples.slice(24, last + 1).map(item => item.bytes))), 'its video');
  return {confirm:() => service.call('frame', {arm:arm.id, id, confirm:true}).replies[0]};
}
// Nothing from this relay any more, whatever is read and from which version.
async function poisoned({service, url, source}, film, use, reason = 'conflict') {
  for (const file of [film.a, film.b, film.a]) {
    use(file);
    const armed = service.call('frames', {relay:url, subscribe:true});
    assert.deepEqual([armed.replies.length, armed.replies[0].returnValue, armed.replies[0].reason], [1, false, reason]);
    await begins(url, file);
    assert.ok((await read(url, file.media.start)).equals(file.file.subarray(file.media.start)), 'it plays, byte for byte');
    assert.equal(service.call('frame', {arm:'0'.repeat(32), id:99, seconds:frameTime(27)}).replies[0].reason, 'stale');
    armed.cancel();
  }
  const before = source.ranges.length;
  await settle();
  assert.equal(source.ranges.length, before);
}

// Of the file itself, what a relay remembers without permission is headers.
const held16 = value => value instanceof Uint8Array ? value.length <= 16 : !value || typeof value !== 'object' || Object.values(value).every(held16);

test('both versions are sound, and each shows a sample of its own at the same time', async () => {
  const {a, b} = versions(), [first, second] = await Promise.all([told(a.file), told(b.file)]);
  assert.deepEqual([first.track.shown(frameTime(27)).sample, second.track.shown(frameTime(27)).sample], [25, 26]);
});

for (const app of [true, false]) test(`an index that is contradicted by a read of ${app ? 'the app' : 'the player'} is never used again, whenever that comes`, async t => {
  const film = versions(), {moov, media} = film.a;
  for (const stage of ['before the last box', 'while it is parsed', 'after it was handed out']) {
    let now = film.a;
    const use = file => { now = file; }, one = await opened(t, film.a, {body:() => now.file}), {url, service, arm} = one, frames = arm();
    let answer = null, gate = null;
    await read(url, 0, media.start + 200);
    if (stage === 'before the last box') {
      await read(url, moov.start, moov.end - 1);
      await read(url, media.start, media.end - 1);
      assert.equal(frames.number(27), 'pending');
    } else {
      if (stage === 'while it is parsed') gate = hold();
      await read(url, moov.start);
      if (gate) await gate.at;
      await read(url, media.start, media.end - 1);
      if (gate) assert.equal(frames.number(27), 'pending');
      else answer = given(service, frames, film.a, 25);
    }
    const requests = one.source.ranges.length;
    use(film.b);
    assert.ok((await read(url, moov.start, moov.end - 1, app)).equals(film.b.file.subarray(moov.start, moov.end)), 'and who asked gets what the origin sent');
    assert.equal(one.source.ranges.length, requests + 1, 'nothing more was asked for');
    if (gate) { gate.release(); await settle(); }
    assert.deepEqual(frames.replies.slice(1), [{returnValue:true, event:'end', reason:'conflict'}], stage);
    if (answer) assert.deepEqual([answer.confirm().status, frames.number(27)], ['miss', 'stale']);
    await read(url, moov.end);                 // the last box
    await read(url, media.start, media.end - 1);
    assert.equal(frames.number(27), 'stale', stage);
    await poisoned(one, film, use);
  }
});

test('reading the same again changes nothing, at any stage and by anyone', async t => {
  const film = versions(), {moov, media} = film.a, {url, service, arm} = await opened(t, film.a), frames = arm();
  const again = async () => { for (const app of [true, false]) { await read(url, moov.start, moov.end - 1, app); await read(url, moov.start + 700, moov.start + 1900, app); await read(url, 0, 15, app); await read(url, moov.start - 9, moov.start + 5, app); } };
  await read(url, 0, media.start + 200);
  await again();
  const gate = hold();
  await read(url, moov.start);
  await gate.at;
  await again();
  gate.release();
  await settle();
  await read(url, media.start, media.end - 1);
  const answer = given(service, frames, film.a, 25);
  await again(); await read(url, moov.start);
  assert.equal(answer.confirm().status, 'confirmed');
  const next = arm();
  frames.cancel();
  await again();
  await read(url, media.start, media.end - 1);
  assert.equal(given(service, next, film.a, 25).confirm().status, 'confirmed');
  assert.equal(next.replies.length, 1);
  // The other version alone is as good as the first.
  const other = await opened(t, film.b), plain = other.arm();
  await begins(other.url, film.b); await read(other.url, media.start, media.end - 1);
  assert.equal(given(other.service, plain, film.b, 26).confirm().status, 'confirmed');
});

test('a contradiction counts between two arms, after a break, before the first arm and across a withdrawn permission', async t => {
  const film = versions(), {moov, media} = film.a, start = async (options = {}) => { let now = film.a; const one = await opened(t, film.a, {body:() => now.file, ...options}); return {...one, use(file) { now = file; }}; };
  // Handed on to a second arm, and contradicted then.
  let one = await start(), first = one.arm();
  await begins(one.url, film.a); await read(one.url, media.start, media.end - 1);
  let second = one.arm();
  first.cancel();
  await read(one.url, media.start, media.end - 1);
  let answer = given(one.service, second, film.a, 25);
  one.use(film.b);
  const differs = film.a.file.findIndex((byte, i) => byte !== film.b.file[i]);
  await read(one.url, moov.start, differs - 1, true); await read(one.url, media.start, media.end - 1, true);
  assert.equal(second.replies.length, 1, 'no byte of it differs so far');
  await read(one.url, differs, differs, true);
  assert.deepEqual([answer.confirm().status, second.replies[1].reason, first.replies.length], ['miss', 'conflict', 2]);
  await poisoned(one, film, one.use);
  // The origin broke off, and the other version comes before the next arm.
  one = await start({breakAt:film.a.samples[60].offset + 9}); first = one.arm();
  await begins(one.url, film.a); await read(one.url, media.start, media.end - 1);
  assert.equal(first.replies[1].reason, 'reset');
  one.use(film.b);
  await read(one.url, moov.start, moov.end - 1);
  await poisoned(one, film, one.use);
  // The capture from the opening on has no arm yet.
  one = await start();
  await begins(one.url, film.a);
  one.use(film.b);
  await read(one.url, moov.start, moov.end - 1, true);
  await poisoned(one, film, one.use);
  // Contradicted, then withdrawn: a new permission does not bring it back.
  one = await start(); first = one.arm();
  await begins(one.url, film.a);
  one.use(film.b);
  await read(one.url, moov.start, moov.end - 1);
  first.cancel();
  await poisoned(one, film, one.use);
  // Withdrawn with the index whole. It is gone, but what comes after the next
  // permission has to be the same.
  for (const [next, wanted] of [[film.b, 'conflict'], [film.a, null]]) {
    one = await start(); first = one.arm();
    await begins(one.url, film.a);
    first.cancel();
    one.use(next);
    second = one.arm();
    assert.equal(second.number(27), 'pending');
    await begins(one.url, film.a); await read(one.url, media.start, media.end - 1);
    if (wanted) { assert.equal(second.replies[1].reason, wanted); await poisoned(one, film, one.use); }
    else assert.equal(given(one.service, second, film.a, 25).confirm().status, 'confirmed');
  }
});

test('one byte is enough, in any header or part of the index, at any stage, and all of it is let go', async () => {
  const film = regular({gops:2, after:[box('free', Buffer.alloc(40))]}), {file, moov, media} = film, r = random(3), whole = [0, file.length];
  const headers = [0, 16, media.start - 8, moov.start, moov.end];
  assert.deepEqual(headers.map(at => file.toString('latin1', at + 4, at + 8)), ['ftyp', 'free', 'mdat', 'moov', 'free']);
  const places = [...headers.flatMap(at => [0, 3, 4, 7].map(n => at + n)), moov.start + 8, moov.end - 1, ...Array.from({length:40}, () => moov.start + Math.floor(r() * (moov.end - moov.start)))];
  const stages = {whole:[whole], 'without its last box':[[0, moov.end]], 'with a hole':[[0, moov.start + 500], [moov.start + 501, moov.end]], 'first the end':[[0, moov.start + 8], [moov.start + 900, moov.end]]};
  for (const [stage, pieces] of Object.entries(stages)) for (const parsed of [false, true]) for (const at of places) {
    if (!pieces.some(([from, to]) => at >= from && at < to)) continue;
    const roots = boxWalk(file.length), ends = [], heard = [], late = createLateIndex(roots, () => ends.push(late.memory())), other = Buffer.from(file);
    late.wait(found => heard.push(found.reason || 'track'));
    for (const [from, to] of pieces) late.add(from, file.subarray(from, to));
    if (parsed) await settle(12);
    const before = heard.slice();
    other[at] ^= 1;
    late.add(at + 1, other.subarray(at + 1, at + 5)); // next to it: nothing wrong
    assert.deepEqual([ends, heard], [[], before], `${stage}, next to ${at}`);
    if (r() < 0.5) late.add(at, other.subarray(at, at + 1)); else late.add(Math.max(0, at - 30), other.subarray(Math.max(0, at - 30), at + 30));
    assert.deepEqual([ends, heard, late.memory(), roots.reason], [[0], before.length ? before : ['conflict'], 0, 'conflict'], `${stage}, ${parsed}, ${at}`);
    late.add(0, file);
    await settle(12);
    assert.equal(heard.length, 1, 'no track afterwards');
    let again = null;
    createLateIndex(roots, () => assert.fail('it is known')).wait(found => { again = found.reason; });
    assert.equal(again, 'conflict');
  }
  // The header that is being read, and one that is known from the opening.
  const roots = boxWalk(file.length), late = createLateIndex(roots);
  late.add(0, file.subarray(0, 5)); late.add(3, Buffer.from([file[3] ^ 1]));
  assert.equal(roots.reason, 'conflict');
  const seen = openingWalk(file.length, file.subarray(0, media.start)), second = createLateIndex(seen);
  second.add(media.start - 2, Buffer.from('xx'));
  assert.equal(seen.reason, 'conflict');
});

test('what the opening showed of the index counts as read', async t => {
  // A file so short that its whole index is within the first 64 KiB.
  const small = {gops:3, sizes:[900, 300]}, film = versions(small), {moov} = film.a;
  assert.ok(film.a.file.length < 65536);
  const shown = openingWalk(film.a.file.length, film.a.file);
  assert.equal(shown.begin.length, moov.end - moov.start);
  assert.equal(openingWalk(film.a.file.length, film.a.file.subarray(0, moov.start + 100)).begin.length, 100);
  assert.ok(held16(shown), 'a digest, not the bytes');
  let now = film.a;
  const use = file => { now = file; }, one = await opened(t, film.a, {body:() => now.file}), frames = one.arm();
  use(film.b);
  await begins(one.url, film.b);
  assert.equal(frames.replies[1].reason, 'conflict');
  await poisoned(one, film, use);
  const same = await opened(t, film.a), plain = same.arm();
  await read(same.url, 0); await read(same.url, 0);
  assert.equal(given(same.service, plain, film.a, 25).confirm().status, 'confirmed');
});

test('parts of the index in any order are all kept and compared, up to a limit', async () => {
  const film = regular({gops:8}), {file, moov} = film, length = moov.end - moov.start, r = random(21);
  for (let round = 0; round < 60; round++) {
    const late = createLateIndex(boxWalk(file.length)), cuts = [0, ...Array.from({length:20}, () => Math.floor(r() * length)), length].sort((a, b) => a - b), pieces = cuts.slice(1).map((to, i) => [cuts[i], to]).sort(() => r() - 0.5);
    let said = null;
    late.wait(found => { said = found; });
    late.add(0, file.subarray(0, moov.start + 8));
    for (const [from, to] of pieces) { late.add(moov.start + from, file.subarray(moov.start + from, moov.start + to)); assert.equal(late.memory(), length); }
    await settle(12);
    assert.equal(said.track.samples, film.samples.length);
  }
  const roots = boxWalk(file.length), late = createLateIndex(roots);
  late.add(0, file.subarray(0, moov.start + 8));
  for (let i = 0; i < 63; i++) late.add(moov.start + 20 + i * 4, file.subarray(moov.start + 20 + i * 4, moov.start + 21 + i * 4));
  assert.equal(roots.reason, null);
  late.add(moov.start + 800, file.subarray(moov.start + 800, moov.start + 801));
  assert.deepEqual([roots.reason, late.memory()], ['pieces', 0]);
});

test('a refusal holds for the relay, also if the origin sends a sound version later', async t => {
  const good = regular({gops:3}), bad = {...good, file:Buffer.from(good.file)};
  bad.file.write('hvc1', bad.file.indexOf('avc1', good.moov.start));
  let now = bad;
  const {url, arm, service} = await opened(t, good, {body:() => now.file}), frames = arm();
  await begins(url, good);
  assert.equal(frames.replies[1].reason, 'codec');
  now = good;
  await begins(url, good);
  assert.equal(service.call('frames', {relay:url, subscribe:true}).replies[0].reason, 'codec');
});

// ---- the version the player read is the only one that counts

test('an index the player read, in whole or part, before anyone could watch is never replaced by one that comes later', async t => {
  const film = versions(), {moov, media} = film.a;
  const reads = {'all of it':[moov.start], 'one byte':[moov.start + 1000, moov.start + 1000], 'its header':[moov.start, moov.start + 15], 'its last box':[moov.end, moov.end + 7], 'up to it':[media.end - 50, moov.start + 2]};
  for (const fast of [true, false]) for (const [what, [from, to]] of Object.entries(reads)) for (const app of [true, false]) {
    let now = film.a;
    const use = file => { now = file; }, one = await opened(t, film.a, {fast, keep:false, body:() => now.file});
    await read(one.url, 0, media.start + 200);
    await read(one.url, from, to);
    use(film.b);
    const armed = one.service.call('frames', {relay:one.url, subscribe:true});
    assert.equal(armed.replies[0].reason, 'unseen', `${what}, ${fast}`);
    await read(one.url, moov.start, undefined, app);
    await read(one.url, media.start, media.end - 1);
    assert.equal(one.service.call('frame', {arm:'0'.repeat(32), id:1, seconds:frameTime(27)}).replies[0].reason, 'stale');
    await poisoned(one, film, use, 'unseen');
  }
  // A header that is not the one the opening showed.
  const odd = {file:Buffer.from(film.a.file)}, other = await opened(t, film.a, {keep:false, body:n => n ? odd.file : film.a.file});
  odd.file[media.start - 5] ^= 1;
  await read(other.url, 0, media.start + 200);
  assert.equal(other.service.call('frames', {relay:other.url, subscribe:true}).replies[0].reason, 'conflict');
});

test('what the player read of the media before, and what only the app read, does no harm', async t => {
  const film = versions(), {moov, media} = film.a;
  let now = film.b;
  const one = await opened(t, film.a, {keep:false, body:() => now.file});
  await names(one.url, film.b);              // while browsing, and the player never sees it
  await read(one.url, moov.start, undefined, true);
  now = film.a;
  await read(one.url, 0, media.start + 5000); await read(one.url, media.start + 9000, media.end - 1); await read(one.url, media.start - 3, media.start + 40);
  const frames = one.arm();
  await read(one.url, moov.start);
  await read(one.url, media.start, media.end - 1);
  assert.equal(given(one.service, frames, film.a, 25).confirm().status, 'confirmed');
  // Withdrawn. The media goes on, and only that. Then the same index once more.
  frames.cancel();
  await read(one.url, media.start, media.end - 1);
  let next = one.arm();
  await read(one.url, moov.start); await read(one.url, media.start, media.end - 1);
  assert.equal(given(one.service, next, film.a, 25).confirm().status, 'confirmed');
  // But if the player reads some of the index in between, it is over.
  next.cancel();
  now = film.b;
  await read(one.url, moov.start + 50, moov.end - 1);
  await poisoned(one, film, file => { now = file; }, 'unseen');
});

test('an index read before the header of a box in front of it is known ends it, whoever reads it', async t => {
  const film = versions({behind:[box('free', Buffer.alloc(32))]}), {moov, media} = film.a;
  assert.equal(moov.start, media.end + 40);
  for (const app of [false, true]) {
    let now = film.a;
    const use = file => { now = file; }, one = await opened(t, film.a, {body:() => now.file}), frames = one.arm();
    await read(one.url, 0, media.start + 200); await read(one.url, media.start, media.end - 1); await read(one.url, media.end - 700, media.end - 1);
    assert.deepEqual([frames.replies.length, frames.number(27)], [1, 'pending'], 'media is no reason');
    await read(one.url, moov.start, moov.end - 1, app);
    assert.equal(frames.replies[1].reason, 'unseen');
    await read(one.url, media.end, media.end + 15, true);
    use(film.b);
    await read(one.url, moov.start, undefined, true);
    await read(one.url, media.start, media.end - 1);
    assert.equal(frames.number(27), 'stale');
    await poisoned(one, film, use, 'unseen');
  }
  // As a player goes on from the end of the media.
  const one = await opened(t, film.a), frames = one.arm();
  await read(one.url, 0, media.start + 200); await read(one.url, media.end); await read(one.url, media.start, media.end - 1);
  assert.equal(given(one.service, frames, film.a, 25).confirm().status, 'confirmed');
});

test('withdrawn before the index is proven: no later one is used, not even the same', async t => {
  const film = versions(), {moov, media} = film.a;
  for (const next of [film.b, film.a]) for (const [from, to] of [[moov.start, moov.end - 1], [moov.start, moov.start + 900], [moov.start, moov.start + 15]]) {
    let now = film.a;
    const use = file => { now = file; }, one = await opened(t, film.a, {body:() => now.file}), first = one.arm();
    await read(one.url, 0, media.start + 200); await read(one.url, from, to);
    first.cancel();
    use(next);
    const second = one.service.call('frames', {relay:one.url, subscribe:true});
    assert.equal(second.replies[0].reason, 'unseen');
    await read(one.url, moov.start, undefined, true); await read(one.url, media.start, media.end - 1);
    await poisoned(one, film, use, 'unseen');
  }
  // Proven once. After the next permission the player gets part of another
  // version, which is given up before it can be checked.
  let now = film.a;
  const use = file => { now = file; }, one = await opened(t, film.a, {body:() => now.file}), first = one.arm();
  await begins(one.url, film.a);
  first.cancel();
  const second = one.arm();
  use(film.b);
  await read(one.url, moov.start, moov.end - 2);
  second.cancel();
  use(film.a);
  await poisoned(one, film, use, 'unseen');
});

test('stopped at once, while its digest is made, or after it: another version is never taken for the first', async () => {
  const tick = () => new Promise(resolve => setImmediate(resolve));
  for (const pad of [0, 600000]) {
    const film = versions({pad}), {moov, media} = film.a, length = film.a.file.length, {file} = film.a;
    const whole = [[0, length]], stages = {
      immediate:[whole, 0, 'unseen'], 'after a turn':[whole, 1, pad ? 'unseen' : null], settled:[whole, 60, null],
      partial:[[[0, moov.start + 700]], 5, 'unseen'], 'without the last box':[[[0, moov.end]], 5, 'unseen'], gapped:[[[0, moov.start + 100], [moov.start + 5000, length]], 5, 'unseen'],
      'only headers':[[[0, media.start], [moov.start, moov.start + 5]], 5, 'nothing lost']};
    for (const [stage, [pieces, turns, lost]] of Object.entries(stages)) for (const version of ['a', 'b']) {
      const roots = boxWalk(length), one = createLateIndex(roots), say = `${stage}, ${pad}, ${version}`;
      one.wait(() => {});
      for (const [from, to] of pieces) one.add(from, file.subarray(from, to));
      for (let i = 0; i < turns; i++) await tick();
      one.stop();
      assert.ok(held16(roots) && one.memory() === 0, 'no byte of the index is left: ' + say);
      const two = createLateIndex(roots);
      let said = null;
      two.wait(found => { said = found; });
      two.add(0, film[version].file);
      for (let i = 0; i < 60 && !said; i++) await tick();
      const proven = version === 'a' ? undefined : 'conflict';
      // After one turn of a short index either is right, as long as it holds.
      if (stage === 'after a turn' && !lost) assert.ok(said.reason === 'unseen' || said.reason === proven, say);
      else assert.equal(said.reason, lost === 'unseen' ? 'unseen' : lost ? undefined : proven, say);
      if (said.track) assert.equal(said.track.shown(frameTime(27)).sample, version === 'a' ? 25 : 26, say);
      // Given up once more, or proven: what is known stays known.
      two.stop();
      const three = createLateIndex(roots);
      three.wait(found => { said = found; });
      three.add(0, film.b.file);
      for (let i = 0; i < 60; i++) await tick();
      assert.ok(said.reason || version === 'b' && lost === 'nothing lost', say);
    }
    // A header of which five bytes are known.
    const roots = boxWalk(length), one = createLateIndex(roots), odd = Buffer.from(file);
    one.add(0, file.subarray(0, media.start)); one.add(moov.start, file.subarray(moov.start, moov.start + 5)); one.stop();
    odd[moov.start + 3] ^= 1;
    createLateIndex(roots).add(moov.start, odd.subarray(moov.start));
    assert.equal(roots.reason, 'conflict');
  }
});

// Two pairs, with where they differ. The second has a box in front of its index.
const films = [versions({gops:3, sizes:[900, 300]}), versions({gops:3, sizes:[900, 300], behind:[box('free', Buffer.alloc(16))]})].map(film => {
  const places = [];
  film.a.file.forEach((byte, i) => { if (byte !== film.b.file[i]) places.push(i); });
  return {...film, places, differs:places[0]};
});
test('whatever is read by whom, in any order, with permissions that come and go: an index in use is the one the player read', async () => {
  const r = random(77), tick = () => new Promise(resolve => setImmediate(resolve)), pick = list => list[Math.floor(r() * list.length)];
  let used = 0, refused = 0, other = 0;
  for (let round = 0; round < 2500; round++) {
    const film = pick(films), {moov, media, file} = film.a, length = file.length, opening = r() < 0.6;
    const roots = opening ? openingWalk(length, file.subarray(0, media.start + 300)) : boxWalk(length), seen = new Set();
    let late = null, found = null;
    const arm = () => { if (late) return; found = null; late = createLateIndex(roots, () => { found = null; }); late.wait(answer => { found = answer; }); };
    const cancel = () => { if (late) late.stop(); late = found = null; };
    // Mostly one version, or hardly anything would ever be used.
    const usual = pick(['a', 'b']), strange = r() < 0.6 ? 0.12 : 0;
    const edges = [0, 0, 16, media.start - 8, media.start, media.end, moov.start, moov.start, moov.start + 8, film.differs, film.differs + 1, moov.end, length];
    if (r() < 0.7) arm();
    for (let step = 0; step < 14; step++) {
      const act = r();
      if (act < 0.1) cancel(); else if (act < 0.25) arm(); else if (act < 0.4) for (let i = Math.floor(r() * 12); i >= 0; i--) await tick();
      else {
        const version = r() < strange ? pick(['a', 'b']) : usual, native = r() < 0.6;
        let from = pick(edges), to = r() < 0.5 ? length : pick(edges);
        if (r() < 0.2) from = Math.floor(r() * length);
        if (from > to) [from, to] = [to, from];
        const step = r() < 0.5 ? length : 20000 + Math.floor(r() * 60000);
        for (let at = from; at < to; at += step) {
          const bytes = film[version].file.subarray(at, Math.min(to, at + step));
          if (late) late.add(at, bytes); else if (native) passedUnseen(roots, at, bytes); // as passedBy in vod-relay.js
          if (native && film.places.some(place => place >= at && place < at + bytes.length)) seen.add(version);
        }
      }
      if (roots.reason) assert.ok(!found || found.reason, 'over at once');
      if (found && found.track) {
        const version = found.track.shown(frameTime(27)).sample === 25 ? 'a' : 'b';
        used++;
        assert.ok([...seen].every(one => one === version), `round ${round}: ${version} is used, the player read ${[...seen]}`);
        if (seen.size) other++;
      }
    }
    if (roots.reason) refused++;
    cancel();
    assert.ok(held16(roots));
  }
  assert.ok(used > 500 && other > 300 && refused > 500, `${used} ${other} ${refused}`);
});
