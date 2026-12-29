// SPDX-License-Identifier: GPL-3.0-or-later
// The kept video and the paused picture, from the service's bookkeeping to
// the app's client. Media is synthetic (relay-frame-fixture.cjs); the decoder
// is a stand-in that reads the number each sample carries. Real decoding is
// checked by tools/browser-fixture/run-relay-frame.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const vm = require('node:vm');
const {movie, picture, sliceHead, numberOf, unit, random, box, full, u16, u32, FPS, STEP, SCALE} = require('./relay-frame-fixture.cjs');
const {mkv, el} = require('./mkv-video-fixture.cjs');
const {avcSps, avcRecord, ue, ENCODED, pasp} = require('./media-header-fixture.cjs');
const {loadService, APP} = require('./luna-fixture.cjs');
const {readVideoTrack, pictureKind} = require('../service/avc-track');
const {createFrameCapture, createBudget} = require('../service/frame-capture');
const {openRelay} = require('../service/vod-relay');

const settle = async (turns = 40) => { for (let i = 0; i < turns; i++) await new Promise(resolve => setImmediate(resolve)); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (condition, what) => { for (let i = 0; i < 400; i++) { if (condition()) return; await sleep(5); } assert.fail('waited for ' + what); };
const frameTime = number => (number + 0.4) / FPS;

// ---- reading the index

const track = async (film, total = film.file.length) => readVideoTrack(film.file.subarray(0, film.header), total);

test('times map to the picture on screen, across reordering, uneven durations and boundaries', async () => {
  const r = random(7);
  const films = [movie(), movie({gop:1, gops:40}), movie({ctts:null, gop:2, gops:20, delay:0}), movie({durations:i => STEP / 2 * (1 + i * 7 % 4), delay:3000}),
    movie({durations:i => i === 31 ? STEP * 60 : 3 + i % 5 * 200, delay:900}), movie({scale:24000, durations:() => 1001, delay:2002}), movie({perChunk:1, sync:null, gop:1, gops:9})];
  for (const film of films) {
    const {track:found, reason} = await track(film);
    assert.equal(reason, undefined);
    let boundaries = 0, hits = 0;
    // The last picture on screen ends after its own duration, or with the track.
    const starts = film.samples.map(item => item.pts).sort((a, b) => a - b).concat(film.seconds * film.scale), last = film.samples.reduce((a, b) => a.pts > b.pts ? a : b);
    const ends = Math.min(film.seconds, (last.pts + starts[last.index + 1] - starts[last.index]) / film.scale);
    for (let i = 0; i < 1500; i++) {
      const t = r() * film.seconds, shown = found.shown(t);
      const edge = Math.min(...film.samples.map(item => Math.abs(item.pts / film.scale - t)), Math.abs(ends - t));
      if (shown.reason === 'range') { assert.ok(t >= ends); continue; }
      if (shown.reason) { assert.equal(shown.reason, 'boundary'); assert.ok(edge <= 0.00051); boundaries++; continue; }
      assert.ok(t < ends);
      hits++;
      const sample = film.samples[shown.sample];
      assert.equal(sample.number, film.at(t));
      assert.ok(Math.abs(shown.seconds - sample.pts / film.scale) < 1e-9);
    }
    assert.ok(hits > 1300, String(boundaries));
    // The exact start of a picture belongs to it; the last moment does not.
    for (const item of film.samples.slice(0, 60)) if (item !== last && item.end - item.pts > 0.0006 * film.scale) assert.equal(film.samples[found.shown(item.pts / film.scale).sample].number, item.number);
    for (const t of [film.seconds, film.seconds + 1, -0.01]) assert.equal(found.shown(t).reason, 'range');
  }
});

test('an index that is not plainly this one case is refused with a reason', async () => {
  const elst = (...rows) => full('elst', u32(rows.length), ...rows.flat().map(u32));
  const record = (fields, profile = 100) => avcRecord(avcSps({width:1280, height:720, profile, format:profile === 100 ? ue(1) + ue(0) + ue(0) + '0' + '0' : '', ...fields}));
  const fix = bytes => { bytes[1] = bytes[9]; bytes[2] = bytes[10]; bytes[3] = bytes[11]; return bytes; };
  const cases = [
    ['fragmented', {movieBoxes:[box('mvex')]}], ['encrypted', {movieBoxes:[box('pssh', Buffer.alloc(20))]}], ['encrypted', {sampleType:'encv'}], ['encrypted', {entryBoxes:[box('sinf')]}],
    ['encrypted', {tables:[box('senc', Buffer.alloc(8))]}], ['encrypted', {tables:[full('sgpd', Buffer.from('seig'), u32(0))]}],
    ['codec', {sampleType:'hvc1'}], ['codec', {sampleType:'avc3'}], ['config', {record:null}], ['config', {record:Buffer.from([1, 100, 0, 31, 255, 0xe1, 0])}],
    ['config', {entryBoxes:[box('avcC', Buffer.alloc(9))]}], ['video-tracks', {videoTracks:2}], ['video-tracks', {flags:0}], ['video-tracks', {videoTracks:0}],
    ['rotation', {matrix:[0, 65536, 0, -65536, 0, 0, 0, 0, 1073741824]}], ['rotation', {movieMatrix:[0, 65536, 0, -65536, 0, 0, 0, 0, 1073741824]}], ['anamorphic', {entryBoxes:[pasp(4, 3)]}],
    ['edits', {edit:elst([1000, -1, 65536], [5000, STEP, 65536])}], ['edits', {edit:elst([6250, STEP, 131072])}], ['edits', {edit:elst([3000, STEP, 65536])}], ['edits', {edit:elst([6250, SCALE, 65536])}],
    ['edits', {edit:Buffer.alloc(0)}], ['edits', {edit:null}], ['edits', {edit:elst([6250, 0, 65536])}],
    ['timing', {stts:full('stts', u32(1), u32(149), u32(STEP))}], ['timing', {stts:full('stts', u32(1), u32(0xffffffff), u32(STEP))}], ['timing', {stts:full('stts', u32(1), u32(150), u32(0))}],
    ['timing', {ctts:full('ctts', u32(1), u32(150), u32(0xfffffff0))}], ['timing', {ctts:full('ctts', u32(2), u32(149), u32(0), u32(1), u32(SCALE * 3))}],
    ['layout', {sync:() => [5, 5]}], ['layout', {sync:() => [1, 999]}], ['layout', {stsz:full('stsz', u32(0), u32(150), u32(9))}], ['layout', {stsz:full('stsz', u32(0), u32(600000))}],
    ['layout', {stsc:full('stsc', u32(1), u32(1), u32(12), u32(2))}], ['layout', {stsc:full('stsc', u32(1), u32(1), u32(0xffffffff), u32(1))}], ['layout', {stco:places => full('stco', u32(places.length), ...places.slice().reverse().map(u32))}],
    ['layout', {stco:places => full('stco', u32(places.length), ...places.map(() => u32(0x7fffffff)))}], ['layout', {reference:full('dref', u32(1), box('url ', u32(0), Buffer.from('other\0')))}],
    ['interlaced', {record:ENCODED['x264 1080i'][3]}], ['codec', {record:ENCODED['x264 4:2:2'][3]}], ['codec', {record:ENCODED['x264 4:4:4'][3]}], ['dimensions', {record:avcRecord(avcSps({width:8192, height:720}))}]
  ];
  for (const [reason, options] of cases) assert.equal((await track(movie(options))).reason, reason, reason + ' ' + Object.keys(options) + ' ' + JSON.stringify(options).slice(0, 80));
  for (const name of ['x264 720p', 'x264 baseline', 'x264 1080p', 'x264 scope', 'Mac H.264 1080p']) {
    const {track:found, reason} = await track(movie({record:ENCODED[name][3]}));
    assert.equal(reason, undefined, name);
    assert.deepEqual([found.config.width, found.config.height], ENCODED[name].slice(1, 3));
    assert.ok(found.config.description.equals(ENCODED[name][3]));
  }
  assert.equal((await track(movie({record:fix(record({order:ue(3)}, 77))}))).reason, 'config', 'a parameter set that ends early or contradicts itself');
  // Any cut or changed byte gives a track or a reason, never an exception.
  const film = movie({gops:2}), header = film.file.subarray(0, film.header), r = random(3);
  for (let i = 0; i < 1500; i++) {
    const damaged = Buffer.from(header);
    for (let n = 0; n < 1 + i % 3; n++) damaged[Math.floor(r() * damaged.length)] = Math.floor(r() * 256);
    const result = await readVideoTrack(i % 5 ? damaged : damaged.subarray(0, Math.floor(r() * damaged.length)), film.file.length);
    assert.ok(result.track || /^[a-z-]+$/.test(result.reason));
    if (result.track) for (let t = 0; t < 2; t += 0.37) { const shown = result.track.shown(t); assert.ok(shown.reason || shown.sample < 1000); }
  }
});

// A track of so many samples of a few bytes, one in each chunk.
const plainTrack = (chunks, {type = 'text', size = 10, ticks = chunks.length, unit = 1000, stco = full('stco', u32(chunks.length), ...chunks.map(u32)), drop = null, edit = [], extra = [], inMedia = [], inInfo = [], reference = full('dref', u32(1), box('url ', u32(1)))} = {}) => {
  const n = chunks.length, list = {stsd:full('stsd', u32(1), box(type, Buffer.alloc(6), u16(1), Buffer.alloc(20))), stts:full('stts', u32(1), u32(n), u32(ticks / n)), stsz:full('stsz', u32(size), u32(n)), stsc:full('stsc', u32(1), u32(1), u32(1), u32(1)), stco};
  if (drop) delete list[drop];
  return box('trak', full('tkhd', Buffer.alloc(80)), ...edit, box('mdia', full('mdhd', Buffer.alloc(8), u32(unit), u32(ticks), u32(0)), full('hdlr', u32(0), Buffer.from(type), Buffer.alloc(12)), ...inMedia, box('minf', box('dinf', reference), ...inInfo, box('stbl', ...Object.values(list), ...extra))));
};
const offsets = list => full('stco', u32(list.length), ...list.map(u32));
const placeOfMedia = film => ({start:film.places[0] - (film.sounds[0] === film.places[0] ? 0 : film.places[0] - film.sounds[0]), end:film.file.length - 72});

test('video that shares a byte with another track is refused before anything is kept', async () => {
  // As reported: the first chunk points 400 bytes too early, into the sound.
  const shifted = by => ({stco:places => offsets(places.map((at, i) => at + (typeof by === 'function' ? by(i) : by)))}), sound = by => ({audio:(places, parts) => Object.values({...parts, stco:offsets(places.map(by))})});
  const cases = [shifted(i => i ? 0 : -400), shifted(i => i ? 0 : -1), shifted(i => i === 5 ? -1 : 0), shifted(-1), shifted(-400), sound(at => at + 1), sound((at, i) => at + (i === 4 ? 1 : 0)), sound((at, i) => at + (i === 0 ? 400 : 0)),
    {moreTracks:places => [plainTrack([places[2] + 3000])]}, {moreTracks:(places, sounds) => [plainTrack([sounds[0], sounds[1]]), plainTrack([sounds[3], places[3] - 9])]}, {moreTracks:places => [plainTrack([places[1]], {type:'tmcd', size:4})]},
    {moreTracks:places => [plainTrack([places[0] - 10], {size:60000})]}];
  for (const [i, options] of cases.entries()) {
    const film = movie({gops:3, gop:24, ...options}), run = kept(film);
    assert.equal((await track(film)).reason, 'overlap', String(i));
    for (let at = film.header; at < film.file.length; at += 9004) { run.capture.observe(at, film.file.subarray(at, at + 9004)); await settle(2); }
    assert.deepEqual([run.end, run.capture.stats().maxMemory < 20000, run.capture.stats().kept, run.capture.stats().memory], ['overlap', true, 0, 0], String(i));
  }
  // Right up to each other is fine, in any order, and shared sound is too.
  for (const moreTracks of [(places, sounds) => [plainTrack(sounds.map(at => at + 390).reverse())], (places, sounds) => [plainTrack([places[1] - 400], {size:400}), plainTrack([sounds[4]], {type:'tmcd', size:4})]]) {
    const film = movie({gops:3, gop:24, moreTracks}), {track:found, reason} = await track(film);
    assert.equal(reason, undefined);
    assert.equal(found.provedBy(placeOfMedia(film)), true);
  }
  assert.equal((await track(movie({sound:0}))).reason, undefined, 'a film without sound');
});

test('a track that does not say in full where its media lies leaves nothing certain', async () => {
  const without = name => ({audio:(places, parts) => Object.entries(parts).filter(([key]) => key !== name).map(([, value]) => value)}), changed = change => ({audio:(places, parts) => Object.values({...parts, ...change(places, parts)})});
  const cases = [...['stsd', 'stts', 'stsz', 'stsc', 'stco'].map(without), {audioTrack:box('trak', full('tkhd', Buffer.alloc(80)), box('mdia', full('hdlr', u32(0), Buffer.from('soun'), Buffer.alloc(12))))}, {audioTrack:box('trak')},
    changed(() => ({stsz:full('stz2', u32(8), u32(4), u32(0))})), changed((places, parts) => ({extra:parts.stco})), changed((places, parts) => ({extra:full('co64', u32(1), u32(0), u32(places[0]))})),
    changed(places => ({stco:offsets(places.slice(1))})), changed(places => ({stco:offsets([...places, places[0]])})), changed(() => ({stsz:full('stsz', u32(100), u32(3))})), changed(() => ({stsz:full('stsz', u32(100), u32(0xffffffff))})),
    changed(() => ({stsc:full('stsc', u32(1), u32(2), u32(4), u32(1))})), changed(() => ({stsc:full('stsc', u32(1), u32(1), u32(4), u32(2))})), changed(() => ({stsc:full('stsc', u32(1), u32(1), u32(0), u32(1))})), changed(() => ({stsc:full('stsc', u32(1), u32(1), u32(0xffffffff), u32(1))})),
    changed(places => ({stco:offsets(places.map(() => 40))})), changed(places => ({stco:offsets(places.map(() => 0x7fffffff))})), changed(() => ({stsd:full('stsd', u32(2), box('mp4a', Buffer.alloc(6), u16(1)))})), changed(() => ({stsd:full('stsd', u32(1), box('mp4a', Buffer.alloc(6), u16(2)))})),
    {moreTracks:(places, sounds) => [plainTrack([sounds[0]], {reference:full('dref', u32(1), box('url ', u32(0), Buffer.from('other\0')))})]}, {moreTracks:(places, sounds) => [plainTrack([sounds[0]], {reference:full('dref', u32(1), box('alis', u32(1)))})]}];
  for (const [i, options] of cases.entries()) assert.match((await track(movie({gops:3, gop:24, ...options}))).reason || 'accepted', /^(layout|timing)$/, String(i));
  // A track with no media claims nothing, if all its tables say so.
  const empty = (rest = [full('stco', u32(0))]) => () => [box('trak', full('tkhd', Buffer.alloc(80)), box('mdia', full('mdhd', Buffer.alloc(8), u32(1000), u32(0), u32(0)), full('hdlr', u32(0), Buffer.from('text'), Buffer.alloc(12)),
    box('minf', box('dinf', full('dref', u32(1), box('url ', u32(1)))), box('stbl', full('stsd', u32(1), box('text', Buffer.alloc(6), u16(1))), full('stts', u32(0)), full('stsz', u32(0), u32(0)), full('stsc', u32(0)), ...rest))))];
  assert.equal((await track(movie({moreTracks:empty()}))).reason, undefined);
  for (const rest of [[], [full('stco', u32(1), u32(9000))], [full('co64', u32(1), u32(0), u32(9000))]]) assert.equal((await track(movie({moreTracks:empty(rest)}))).reason, 'layout');
  // All tables off by the same few bytes agree with each other. The place of
  // the media data does not agree with them.
  for (const by of [-8, -1, 1, 8]) {
    const film = movie({gops:3, gop:24, stco:places => offsets(places.map(at => at + by)), audio:(places, parts) => Object.values({...parts, stco:offsets(places.map(at => at + by))})}), run = kept(film);
    const {track:found, reason} = await track(film);
    assert.equal(reason, undefined);
    assert.throws(() => found.provedBy(placeOfMedia(film)), {reason:'layout'}, String(by));
    await settle();
    run.capture.observe(film.header, film.file.subarray(film.header));
    assert.deepEqual([run.end, run.capture.stats().kept], ['layout', 0]);
  }
});

test('tables that say one thing twice, in two forms, in another place or with more rows than they count are refused', async () => {
  const film = {gops:3, gop:24}, plain = movie(film), n = plain.sounds.length * 4, count = plain.samples.length, sizes = plain.samples.map(item => u32(item.bytes.length));
  const compact = (samples, size, bits = 8) => full('stz2', u32(bits), u32(samples), Buffer.alloc(samples * bits / 8, bits === 16 ? u16(size) : size));
  const sound = change => ({audio:(places, parts) => change(parts, places)}), beside = (...more) => sound(parts => [...Object.values(parts), ...more]), text = options => ({moreTracks:(places, sounds) => [plainTrack([sounds[0]], options)]});
  const wide = places => full('co64', u32(places.length), ...places.flatMap(at => [u32(0), u32(at)])), first = {'before':list => list, 'after':list => list.reverse()};
  const cases = {
    // As reported: four samples of 100 bytes in one table, of 125 in the other,
    // which reach into the video.
    'sound: other sizes in stz2':beside(compact(n, 125)), 'sound: the same sizes in stz2':beside(compact(n, 100)), 'sound: stz2 alone':sound(({stsz, ...parts}) => [...Object.values(parts), compact(n, 100)]),
    'sound: 16 bits a size':beside(compact(n, 100, 16)), 'sound: stz2 twice':beside(compact(n, 100), compact(n, 100)), 'sound: an empty stz2':beside(compact(0, 0)), 'sound: stz2 cut short':beside(box('stz2')),
    ...Object.fromEntries(Object.entries(first).map(([name, order]) => ['sound: stz2 ' + name, sound(parts => order([compact(n, 125), ...Object.values(parts)]))])),
    'video: stz2 as well':{tables:[compact(count, 200)]}, 'video: stz2 alone':{stsz:compact(count, 200)}, 'video: empty stz2':{tables:[compact(0, 0)]},
    'text: stz2 as well':text({extra:[compact(1, 10)]}), 'text: stz2 alone':text({drop:'stsz', extra:[compact(1, 10)]}),
    'a track without media: stz2':{moreTracks:() => [box('trak', box('mdia', full('hdlr', u32(0), Buffer.from('text'), Buffer.alloc(12)), box('minf', box('dinf', full('dref', u32(1), box('url ', u32(1)))), box('stbl', full('stsd', u32(1), box('text', Buffer.alloc(6), u16(1))), full('stts', u32(0)), full('stsz', u32(0), u32(0)), full('stsc', u32(0)), full('stco', u32(0)), compact(4, 125)))))]},
    // The same table again, whether it agrees or not.
    ...Object.fromEntries(['stsd', 'stts', 'stsz', 'stsc', 'stco'].map(name => ['sound: twice ' + name, sound(parts => [...Object.values(parts), parts[name]])])),
    'sound: another stsz':beside(full('stsz', u32(125), u32(n))), 'sound: co64 as well':sound((parts, places) => [...Object.values(parts), wide(places)]), 'sound: empty co64 as well':beside(full('co64', u32(0))), 'sound: ctts twice':beside(full('ctts', u32(1), u32(n), u32(0)), full('ctts', u32(1), u32(n), u32(0))),
    'video: another stsz':{tables:[full('stsz', u32(200), u32(count))]}, 'video: stts twice':{tables:[full('stts', u32(1), u32(count), u32(STEP))]}, 'video: ctts twice':{tables:[full('ctts', u32(1), u32(count), u32(STEP))]}, 'video: stss twice':{tables:[full('stss', u32(1), u32(1))]},
    'video: stsc twice':{tables:[full('stsc', u32(1), u32(1), u32(12), u32(1))]}, 'video: co64 as well':{tables:[wide(plain.places)]}, 'video: stco twice':{tables:[offsets(plain.places)]},
    // One size for all and a list of sizes, or rows nobody counts.
    'sound: one size and a list':sound(parts => Object.values({...parts, stsz:full('stsz', u32(100), u32(n), ...Array(n).fill(u32(125)))})), 'video: a size too many':{stsz:full('stsz', u32(0), u32(count), ...sizes, u32(9))}, 'video: a byte too many':{stsz:full('stsz', u32(0), u32(count), ...sizes, Buffer.alloc(1))},
    'video: a size too few':{stsz:full('stsz', u32(0), u32(count), ...sizes.slice(1))}, 'sound: a place too many':sound((parts, places) => Object.values({...parts, stco:full('stco', u32(places.length), ...places.map(u32), u32(places[0]))})), 'sound: a run too many':sound(parts => Object.values({...parts, stsc:full('stsc', u32(1), ...[1, 4, 1, 2, 5, 1].map(u32))})),
    'video: a sync row too many':{sync:null, tables:[full('stss', u32(1), u32(1), u32(25))]}, 'video: a time too many':{stts:full('stts', u32(1), ...[count, STEP, 1, STEP].map(u32))}, 'video: a shift too many':{ctts:full('ctts', u32(1), ...[count, STEP, 1, STEP].map(u32))}, 'video: an impossible count':{tables:[], ctts:full('ctts', u32(0xffffffff), u32(count), u32(STEP))},
    // Some readers take a table wherever it is.
    'stz2 in the movie':{movieBoxes:[compact(n, 125)]}, 'stz2 in the video track':{trackBoxes:[compact(count, 125)]}, 'stz2 in the media of a track':text({inMedia:[compact(1, 125)]}), 'stz2 next to the tables':text({inInfo:[compact(1, 125)]}), 'stsz next to the tables':text({inInfo:[full('stsz', u32(125), u32(1))]}),
    'two sets of tables':text({inInfo:[box('stbl')]}), 'tables in tables':text({extra:[box('stbl', compact(1, 125))]})
  };
  for (const [name, options] of Object.entries(cases)) {
    const changed = movie({...film, ...options}), run = kept(changed);
    assert.equal((await track(changed)).reason, 'layout', name);
    for (let at = changed.header; at < changed.file.length; at += 9004) { run.capture.observe(at, changed.file.subarray(at, at + 9004)); await settle(2); }
    assert.deepEqual([run.end, run.capture.stats().kept, run.capture.stats().keptBytes, run.capture.stats().memory, run.capture.take(1).reason], ['layout', 0, 0, 0, 'ended'], name);
  }
  // Each fact once, in either form that is read, and boxes that are no tables.
  for (const options of [{}, {stco:wide}, sound((parts, places) => Object.values({...parts, stco:wide(places)})), sound(parts => Object.values({...parts, stsz:full('stsz', u32(100), u32(n))})), beside(full('ctts', u32(1), u32(n), u32(0))), text({}), {tables:[full('sdtp', Buffer.alloc(count))]}, {trackBoxes:[box('udta', Buffer.from('stz2'))]}]) assert.equal((await track(movie({...film, ...options}))).reason, undefined);
});

test('lengths that contradict the pictures, or say nothing, are refused in either form', async () => {
  const base = {gops:1, gop:24}, plain = movie(base), long = 1000, ticks = SCALE; // one second
  assert.equal(plain.seconds, 1);
  for (const version of [0, 1]) {
    const reason = async (lengths, more = {}) => (await track(movie({...base, version, lengths, ...more}))).reason;
    assert.equal(await reason({}), undefined);
    // As reported, and each of the three alone.
    for (const lengths of [{movie:1, media:1}, {media:1}, {movie:1}, {track:1}, {movie:1, track:1}, {movie:1, track:1, media:1}, {movie:0}, {track:0}, {media:0}, {media:ticks + 1}, {media:ticks * 2}, {media:ticks - STEP}, {media:ticks - STEP - 1},
      {movie:long - 2}, {movie:long + 2}, {movie:long * 100}, {track:long - 2}, {track:long + 2}, {track:long + 2, movie:long + 2}, {track:long / 2}, ...(version ? [2 ** 53, 2 ** 40, 2 ** 64 - 2048] : [0xffffffff, 0xfffffffe]).flatMap(n => [{movie:n}, {track:n}, {media:n}, {movie:n, track:n, media:n}])]) {
      assert.equal(await reason(lengths), 'timing', version + ' ' + JSON.stringify(lengths));
    }
    // Rounded either way.
    for (const lengths of [{movie:long - 1}, {movie:long + 1}, {track:long - 1}, {track:long + 1}, {track:long + 1, movie:long + 1}, {track:long - 1, movie:long - 1}]) assert.equal(await reason(lengths), undefined, JSON.stringify(lengths));
    // A longer movie is right when something in it lasts that long.
    const waits = full('elst', u32(2), u32(500), u32(0xffffffff), u32(65536), u32(1000), u32(0), u32(65536));
    assert.equal(await reason({}, {audioTicks:ticks * 3}), undefined);
    assert.equal(await reason({movie:3000}, {audioTicks:ticks * 3}), undefined);
    assert.equal(await reason({movie:3002}, {audioTicks:ticks * 3}), 'timing');
    assert.equal(await reason({movie:1500}, {audioEdit:waits}), undefined);
    assert.equal(await reason({movie:1502}, {audioEdit:waits}), 'timing');
    assert.equal(await reason({movie:1500}), 'timing');
    assert.equal(await reason({movie:1500}, {audioTrack:null}), 'timing');
    // Without an edit the track is as long as its media.
    const bare = {edit:null, delay:0, ctts:null};
    assert.equal(await reason({}, bare), undefined);
    for (const lengths of [{track:long - 2, movie:long}, {track:long + 2, movie:long + 2}, {media:1}, {movie:1}]) assert.equal(await reason(lengths, bare), 'timing', JSON.stringify(lengths));
  }
  // Units of the movie too coarse to tell anything, and the usual ones.
  for (const [movieUnit, wanted] of [[1, 'timing'], [24, 'timing'], [99, 'timing'], [600, undefined], [90000, undefined], [48000, undefined]]) assert.equal((await track(movie({gops:3, gop:23, movieUnit}))).reason, wanted, String(movieUnit));
});

test('where the lengths differ by a rounding or part of a picture, nothing is shown beyond the earliest', async () => {
  const at = async options => { const film = movie({gops:1, gop:24, ...options}), {track:found, reason} = await track(film); assert.equal(reason, undefined); return t => { const shown = found.shown(t); return shown.reason || film.samples[shown.sample].number; }; };
  for (const lengths of [{movie:999, track:999}, {track:999}, {movie:999}]) assert.deepEqual([0.998, 0.99875, 0.9992].map(await at({lengths})), [23, 'boundary', 'range'], JSON.stringify(lengths));
  for (const lengths of [{movie:1001}, {track:1001, movie:1001}]) assert.deepEqual([0.998, 0.9997, 1.0002].map(await at({lengths})), [23, 'boundary', 'range'], JSON.stringify(lengths));
  // The media ends in the middle of its last picture, as with a last sample
  // whose own length was not written.
  const middle = SCALE - STEP / 2, ends = middle / SCALE;
  assert.deepEqual([ends - 0.001, ends - 0.0001, ends + 0.0001].map(await at({lengths:{media:middle}})), [23, 'boundary', 'range']);
  const bare = await at({lengths:{media:middle, track:979, movie:979}, edit:null, delay:0, ctts:null, audioTicks:middle});
  assert.deepEqual([0.978, 0.9795].map(bare), [22, 'range'], 'in the order decoded, whose last number is 22');
  // Uneven durations: the span on screen and the sum of the samples differ, as
  // ffmpeg and the Mac state them. Anything longer than both is refused.
  const uneven = {gops:2, gop:24, delay:900, durations:i => 3 + i % 5 * 200}, film = movie(uneven), pts = film.samples.map(item => item.pts), sum = film.seconds * SCALE;
  const own = film.samples.map((item, i) => item.pts + ((i + 1 < pts.length ? pts.slice().sort((a, b) => a - b)[i + 1] : sum) - pts.slice().sort((a, b) => a - b)[i])), span = Math.max(...own) - Math.min(...pts), most = Math.max(span, sum), last = Math.max(...pts);
  assert.notEqual(span, sum);
  for (const [media, wanted] of [[span, undefined], [sum, undefined], [most + 1, 'timing'], [last, 'timing'], [last + 1, undefined]]) assert.equal((await track(movie({...uneven, lengths:{media}}))).reason, wanted, `${media} of ${span} and ${sum}`);
});

test('the largest index is read in slices and can be given up at any of them', async () => {
  const count = 500000, rows = (type, ...values) => full(type, u32(1), ...values.map(u32));
  // One sample per chunk and a composition entry each: the most work there is.
  const places = Buffer.alloc(count * 4), shifts = Buffer.alloc(count * 8);
  for (let i = 0; i < count; i++) { places.writeUInt32BE(40000000 + i * 10, i * 4); shifts.writeUInt32BE(1, i * 8); shifts.writeUInt32BE(STEP, i * 8 + 4); }
  const film = movie({gops:1, gop:1, ticks:count * STEP, stts:rows('stts', count, STEP), ctts:full('ctts', u32(count), shifts), stsz:full('stsz', u32(10), u32(count)), stsc:rows('stsc', 1, 1, 1),
    stco:() => full('stco', u32(count), places), sync:null, edit:full('elst', u32(1), u32(Math.round(count / FPS * 1000)), u32(STEP), u32(65536))});
  let turns = 0, longest = 0, last = performance.now(), running = true;
  (function turn() { const now = performance.now(); longest = Math.max(longest, now - last); last = now; turns++; if (running) setImmediate(turn); }());
  const {track:found, reason} = await readVideoTrack(film.file.subarray(0, film.header), 50000000);
  running = false;
  assert.equal(reason, undefined);
  assert.equal(found.samples, count);
  assert.ok(found.memory <= count * 12 + 16);
  assert.ok(turns > 200 && longest < 250, `${turns} turns, ${longest} ms`);
  assert.equal(found.shown(20000 + 0.02).sample, 480000);
  // The same with sound between all of it: a chunk and a size for each sample.
  const between = Buffer.alloc(count * 4), sizes = Buffer.alloc(count * 4);
  for (let i = 0; i < count; i++) { places.writeUInt32BE(40000000 + i * 20, i * 4); between.writeUInt32BE(40000010 + i * 20, i * 4); sizes.writeUInt32BE(10, i * 4); }
  const both = movie({gops:1, gop:1, ticks:count * STEP, stts:rows('stts', count, STEP), ctts:full('ctts', u32(count), shifts), stsz:full('stsz', u32(10), u32(count)), stsc:rows('stsc', 1, 1, 1), stco:() => full('stco', u32(count), places), sync:null,
    edit:full('elst', u32(1), u32(Math.round(count / FPS * 1000)), u32(STEP), u32(65536)), audio:(_, parts) => [parts.stsd, rows('stts', count, STEP), full('stsz', u32(0), u32(count), sizes), rows('stsc', 1, 1, 1), full('stco', u32(count), between)]}).file;
  longest = turns = 0; last = performance.now(); running = true;
  (function turn() { const now = performance.now(); longest = Math.max(longest, now - last); last = now; turns++; if (running) setImmediate(turn); }());
  const index = both.subarray(0, both.indexOf('mdat') - 20), interleaved = await readVideoTrack(index, 50000000);
  running = false;
  assert.deepEqual([interleaved.reason, interleaved.track && interleaved.track.samples], [undefined, count]);
  assert.ok(turns > 1000 && longest < 250, `${turns} turns, ${longest} ms`);
  let asked = 0;
  assert.deepEqual(await readVideoTrack(film.file.subarray(0, film.header), 50000000, () => ++asked > 5), {reason:'stopped'});
});

test('no time ever gives a picture that starts later, however close it is', async () => {
  for (const film of [movie(), movie({scale:24000, durations:() => 1001, delay:2002}), movie({durations:i => STEP / 2 * (1 + i * 7 % 4), delay:3000})]) {
    const {track:found} = await track(film), sorted = film.samples.slice().sort((a, b) => a.pts - b.pts);
    for (const item of sorted.slice(1, 80)) {
      const start = item.pts / film.scale;
      assert.equal(film.samples[found.shown(start).sample].number, item.number, 'the very number it starts at');
      for (const off of [2 ** -44, 1e-9, 5e-7, 1e-6, 1e-4, 0.00049]) {
        assert.deepEqual(found.shown(start - off), {reason:'boundary'}, 'before ' + off);
        assert.deepEqual(found.shown(start + off), {reason:'boundary'}, 'after ' + off);
      }
      assert.equal(film.samples[found.shown(start - 0.00051).sample].number, item.number - 1);
      assert.equal(film.samples[found.shown(start + 0.00051).sample].number, item.number);
    }
  }
  // Pictures shorter than a clock can tell apart are never given.
  const {track:found} = await track(movie({durations:i => i === 10 ? 5 : STEP}));
  assert.equal(found.shown(10 * STEP / SCALE).reason, 'boundary');
});

test('nothing is shown after the edit ends or after the last picture, in whatever order they were decoded', async () => {
  const elst = (length, media = STEP) => full('elst', u32(1), u32(length), u32(media), u32(65536));
  const at = async options => { const film = movie(options), {track:found, reason} = await track(film); assert.equal(reason, undefined); return {film, ask:t => { const shown = found.shown(t); return shown.reason || film.samples[shown.sample].number; }}; };
  // 0.8 of one second, and 2.8 of three.
  let {ask} = await at({gops:1, gop:24, edit:elst(800)});
  assert.deepEqual([0.78, 0.7996, 0.8, 0.9, 0.99].map(ask), [18, 'boundary', 'range', 'range', 'range']);
  ({ask} = await at({gops:3, gop:24, edit:elst(2800)}));
  assert.deepEqual([2.79, 2.8, 2.93, 2.999].map(ask), [66, 'range', 'range', 'range']);
  const long = full('elst', u32(1), u32(0), u32(2800), u32(0), u32(STEP), u32(65536)); long[8] = 1;
  ({ask} = await at({gops:3, gop:24, edit:long}));
  assert.deepEqual([2.79, 2.93].map(ask), [66, 'range'], 'also with 64-bit times');
  // An edit longer than the media shows nothing more.
  ({ask} = await at({gops:3, gop:24, edit:elst(3200)}));
  assert.deepEqual([2.99, 2.9996, 3, 3.1].map(ask), [71, 'boundary', 'range', 'range']);
  // The last on screen, 23, was decoded before 22 and has the duration of that
  // place, 0.0208 s, though the track goes on for 0.1 s.
  const sudden = await at({gops:1, gop:24, durations:i => i === 22 ? 256 : i === 23 ? 1200 : STEP}), last = sudden.film.samples.find(item => item.number === 23);
  assert.ok(last.index < 23);
  assert.deepEqual([0.01, 0.0206, 0.021, 0.09].map(t => sudden.ask(last.pts / SCALE + t)), [23, 'boundary', 'range', 'range']);
  // One that lasts longer than the track ends with the track.
  const over = await at({gops:1, gop:24, delay:3000, edit:elst(1158, 3000), durations:i => i === 22 ? 2400 : STEP});
  assert.deepEqual([0.03, 0.0435, 0.1].map(t => over.ask(over.film.samples.find(item => item.number === 23).pts / SCALE + t)), [23, 'range', 'range']);
  // The sound's own edits are still read as strictly as before.
  assert.equal((await track(movie({gops:3, gop:24, edit:elst(2700)}))).reason, 'edits');
});

// Slices x264 and the Mac's encoder wrote, up to where their data has begun.
const REAL = {
  'arithmetic, weights, 16 references':['01640032ffe1001a67640032ac7611014016ec0440000003004000000c03c60c611801000668e8438f2c8bfdf8f800', ['6588810011fff846de2e98295b6ab66be66d'],
    ['419a085b111fc5e28bc2072596b0780a90c3f3807ea2', '419b000f0204081ffffff90c68109c0842408426042280000003017fdc8cf23729e1', '419e10ce23bfbf52a412d5041c95c0fca88cf76fdc3e']],
  'plain coding, B pictures':['014d401fffe10019674d401feca02802dd80880000030008000003018078c18cb001000568cbe3cb20', ['65888403f1088ab830217e021464200016b5028d'],
    ['419a226c7f8662e16b227c20001001002824c840', '019e417814f7ad4a17444f11d48c6f800d91663a', '019f0c6a05395f859ef1e86f66002ecce451fdbf']],
  'baseline':['0142c01fffe100196742c01fd9005005bb011000000300100000030300f183248001000568cb83cb20', ['658884fc4222ae0c085f808519080005ad40a34a'], ['419a39fe198b85ac89f080004014005059508000', '419b03cbe1c1900074ce3134954a9af704d20921']],
  'Mac':['0164001fffe1000a2764001fac56805005b901000428ee3cb0fdf8f800', ['25b82004ffd2cc4e33b0ffc22d986e3379a0de12'], ['21e104457fd7cb7a90574aeba83e8f971815b01c', '21e208447fdf8c007b5d638081510bc358a94849', '21e30c4dffda1193f15e3b528d52ae51cf13a5e3']]
};
const SLICES = [['6588840047f846de2e98295b6ab6', '6500f088840047895563bfe12568', '65006e22210011ff86d39f64cfe1', '65002a888840047fa46a817ff092'], ['419b0849e10f265302bfa1813902', '4100f09b0849e10f26530223ffca', '41006e26c2127843c994c088ffc3', '41002a89b0849e10f26530223fbe']];
const configured = async record => (await track(movie(record ? {record} : {}))).track.config;

test('a sample counts as a picture only when all of it is in order', async () => {
  const r = random(5), config = await configured(), [sps, pps] = config.sets;
  const good = picture(3, 5, 90, r), plain = picture(3, 1, 90, r), kind = bytes => pictureKind(config, bytes);
  assert.equal(kind(good), 'idr');
  assert.equal(kind(plain), 'slice');
  const more = (type, first, head, parts) => unit(Buffer.concat([sliceHead(type, first, head, parts), Buffer.alloc(80, 0x33)])), later = more(5, 1800);
  assert.equal(kind(Buffer.concat([unit(Buffer.from([9, 16])), unit(sps), unit(pps), unit(Buffer.from([6, 5, 1])), good, later])), 'idr');
  assert.equal(kind(more(1, 0, 0x01)), 'slice', 'no other picture needs it');
  for (const bad of [Buffer.alloc(0), Buffer.alloc(90), good.subarray(0, 60), Buffer.concat([good, Buffer.from([0])]), Buffer.concat([good, u32(0)]), Buffer.concat([good, plain]), Buffer.concat([good, good]),
    later, Buffer.concat([later, good]), Buffer.concat([good, later, later]), unit(sps), Buffer.concat([unit(Buffer.from([0x67, 1, 3])), good]), Buffer.concat([unit(Buffer.from([0x62, 0x88, 1])), good]), Buffer.concat([unit(Buffer.from([0xe5, 0x88])), good])]) assert.equal(kind(bad), null);
  // The reported cases: two bytes, no reference, a slice that breaks off.
  for (const bytes of ['6588', '0588', '05888400112233445566778899aabbccddeeff', '65888400', '6500', '65ff', '658884']) assert.equal(kind(unit(Buffer.from(bytes, 'hex'))), null, bytes);
  assert.equal(kind(unit(Buffer.concat([sliceHead(5), Buffer.alloc(20, 0x33)]))), null, 'less than 3,600 blocks can take');
  // One field at a time.
  for (const [type, head, parts] of [[5, 0x05, {}], [5, 0x65, {set:'010'}], [5, 0x65, {type:'00110'}], [5, 0x65, {type:'00101'}], [5, 0x65, {type:'0001011'}], [5, 0x65, {number:'0001'}], [5, 0x65, {first:'0000000000001111000010001'}],
    [5, 0x65, {quality:'00000111001'}], [5, 0x65, {deblocking:'00100'}], [5, 0x65, {deblocking:'1000111011'}], [5, 0x65, {set:'0'.repeat(40)}], [1, 0x41, {type:'00100'}], [1, 0x41, {references:'1000010001' + '0'}],
    [1, 0x41, {references:'01' + '011'.repeat(10) + '00100'}], [1, 0x41, {marking:'100001001'}], [1, 0x41, {start:'00100'}], [1, 0x41, {weights:'000100111'}]]) {
    const bytes = more(type, 0, head, parts);
    assert.equal(kind(bytes), null, JSON.stringify([type, head, parts]));
  }
  // Slices of one picture agree with each other.
  for (const parts of [{number:'0010'}, {order:'000100'}]) assert.equal(kind(Buffer.concat([more(1, 0), more(1, 900, 0x41, parts)])), null);
  assert.equal(kind(Buffer.concat([more(1, 0), more(1, 900, 0x01)])), null);
  assert.equal(kind(Buffer.concat([more(1, 0), more(1, 900)])), 'slice');
  // The start of the data, its end, and bytes no unit may hold.
  const cut = Buffer.concat([sliceHead(5), Buffer.alloc(80, 0x33)]);
  for (const [at, value] of [[sliceHead(5).length - 1, sliceHead(5)[sliceHead(5).length - 1] ^ 1], [cut.length - 1, 0]]) { const bytes = Buffer.from(cut); bytes[at] = value; assert.equal(kind(unit(bytes)), null, at + ' ' + value); }
  assert.equal(kind(unit(Buffer.concat([Buffer.from([0x65, 0x88, 0, 0, 1]), Buffer.alloc(90, 0x33)]))), null);
});

test('a slice of any kind with less data than its blocks can take is refused, one that repeats a picture is not', async () => {
  const config = await configured(), blocks = config.sequence.blocks;
  assert.equal(blocks, 3600);
  const slice = (type, bytes, first = 0, head, parts) => unit(Buffer.concat([sliceHead(type, first, head, parts), Buffer.alloc(bytes, 0x33)])), kind = (...units) => pictureKind(config, Buffer.concat(units));
  const kinds = {'P, not referred to':[1, 0x01, {}], P:[1, 0x41, {}], B:[1, 0x01, {type:ue(6), references:'0' + '0' + '00', weights:'', start:ue(0)}], 'I, not IDR':[1, 0x41, {type:ue(7), references:'', weights:'', start:''}], IDR:[5, 0x65, {}]};
  // As reported: a header in order and two bytes.
  for (const [name, [type, head, parts]] of Object.entries(kinds)) {
    const intra = /I/.test(name), least = Math.ceil(blocks * (intra ? 0.1 : 0.031) / 8) - 1;
    for (const bytes of [2, 3, 8, least - 1]) assert.equal(kind(slice(type, bytes, 0, head, parts)), null, name + ' ' + bytes);
    for (const bytes of [least, least + 1, 400]) assert.equal(kind(slice(type, bytes, 0, head, parts)), type === 5 ? 'idr' : 'slice', name + ' ' + bytes);
  }
  // Each slice for its own blocks: another one's data does not make up for it.
  assert.equal(kind(slice(1, 14), slice(1, 200, 1800)), 'slice');
  assert.equal(kind(slice(1, 2), slice(1, 200, 1800)), null);
  assert.equal(kind(slice(1, 200), slice(1, 2, 1800)), null);
  assert.equal(kind(slice(1, 200), slice(1, 2, 3599)), 'slice', 'one block can be that short');
  assert.equal(kind(slice(5, 400), slice(5, 3, 1800)), null);
  // Plain coding skips a whole picture in three bytes.
  const plain = await configured(Buffer.from('0142c01fffe100196742c01fd9005005bb011000000300100000030300f183248001000568cb80e4b2', 'hex')), whole = '419a3819e0038460';
  assert.equal(pictureKind(plain, unit(Buffer.from(whole, 'hex'))), 'slice');
  for (const cut of ['419a3819', '419a3819e0', '419a3819e001']) assert.equal(pictureKind(plain, unit(Buffer.from(cut, 'hex'))), null, cut);
  // The shortest pictures x264 makes of a black film, at several sizes.
  for (const [record, bytes] of [['014d401fffe10019674d401feca02802dd80880000030008000003018078c18cb001000568ebe0e4b2', '00000020419e427885ff0000030000030000030000030000030000030000030000030293'],
    ['01640028ffe1001b67640028acc8501e0089f97011000003000100000300300f18319601000668e938392c8bfdf8f800', '0000003f419e423c437f' + '000003'.repeat(18) + '00012f'], ['014d400affe10016674d400aeca106d808800000030080000018078912cb01000568ebe0e4b2', '00000008419e427885ff1dd1'],
    ['0164001fffe1001a6764001facd9805005bb011000000300100000030300f18319a001000768e978194b22c0fdf8f800', '0000000d419e42388dff000003000099810000000f41006e27908e237f000003000013b10000000f41003989e42388df0000030000998100000010410015427908e237ff00000300009981']]) {
    assert.equal(pictureKind(await configured(Buffer.from(record, 'hex')), Buffer.from(bytes, 'hex')), 'slice');
  }
  // In a group, the whole answer is refused.
  const film = movie({gops:2, gop:24, sample:item => item.index === 30 ? slice(1, 2, 0, 0x01) : null}), {capture} = kept(film);
  await settle();
  capture.observe(film.header, film.file.subarray(film.header));
  assert.deepEqual(capture.take(frameTime(40)), {reason:'malformed'});
  assert.equal(whole.length && capture.take(frameTime(10)).reason, undefined);
});

test('slices of real encoders are read to the end of their headers', async () => {
  const filled = text => unit(Buffer.concat([Buffer.from(text, 'hex'), Buffer.alloc(4000, 0x5a)]));
  for (const [name, [record, idr, others]] of Object.entries(REAL)) {
    const config = await configured(Buffer.from(record, 'hex'));
    for (const text of idr) assert.equal(pictureKind(config, filled(text)), 'idr', name);
    for (const text of others) assert.equal(pictureKind(config, filled(text)), 'slice', name + ' ' + text);
    // With the sets of another stream they make no sense, or not this one.
    assert.equal(config.sets.length, 2);
  }
  const config = await configured(), whole = SLICES.map(list => Buffer.concat(list.map(filled)));
  assert.deepEqual(whole.map(bytes => pictureKind(config, bytes)), ['idr', 'slice']);
  assert.equal(pictureKind(config, Buffer.concat([filled(SLICES[0][1]), filled(SLICES[0][0])])), null);
});

// A record with pictures ordered in one of the three ways and two picture
// parameter sets, 0 and 1, alike but for their number.
const ORDERS = {'numbers':[ue(0) + ue(0), false], 'numbers, both halves':[ue(0) + ue(0), true], 'steps':[ue(1) + '0' + ue(0).repeat(3), false], 'steps, both halves':[ue(1) + '0' + ue(0).repeat(3), true],
  'fixed steps':[ue(1) + '1' + ue(0).repeat(3), true], 'as decoded':[ue(2), true]};
const packed = (head, text) => Buffer.from([head, ...text.padEnd(Math.ceil(text.length / 8) * 8, '0').match(/.{8}/g).map(byte => parseInt(byte, 2))]);
const sized = (...sets) => Buffer.concat([Buffer.from([sets.length]), ...sets.flatMap(set => [u16(set.length), set])]);
const twoSets = name => { const sps = avcSps({width:1280, height:720, order:ORDERS[name][0]}), pps = id => packed(0x68, ue(id) + ue(0) + '1' + (ORDERS[name][1] ? '1' : '0') + ue(0).repeat(3) + '000' + ue(0).repeat(3) + '000' + '1');
  return Buffer.concat([Buffer.from([1]), sps.subarray(1, 4), Buffer.from([255, 0xe1]), sized(sps).subarray(1), sized(pps(0), pps(1))]); };

test('slices are of one picture only if every field that tells pictures apart is the same', async () => {
  const no = {weights:'', deblocking:''}, minus = ue(2), cases = {'numbers':['0011', '0100'], 'numbers, both halves':['0011' + ue(1), '0100' + ue(1), '0011' + ue(0), '0011' + minus], 'steps':[ue(1), ue(0), minus],
    'steps, both halves':[ue(1) + ue(1), ue(0) + ue(1), ue(1) + ue(0), ue(1) + minus, minus + ue(1)], 'fixed steps':[''], 'as decoded':['']};
  for (const [name, orders] of Object.entries(cases)) {
    const config = await configured(twoSets(name)), usual = {...no, order:orders[0]};
    assert.equal(config.pictures.size, 2);
    for (const type of [5, 1]) {
      const wanted = type === 5 ? 'idr' : 'slice', slice = (first, parts = {}, head) => unit(Buffer.concat([sliceHead(type, first, head, {...usual, ...parts}), Buffer.alloc(80, 0x33)]));
      const kind = (...parts) => pictureKind(config, Buffer.concat(parts));
      assert.equal(kind(slice(0), slice(900), slice(1800), slice(2700)), wanted, name);
      const others = [...orders.slice(1).map(order => ({order})), {set:ue(1)}, ...(type === 5 ? [{again:ue(1)}, {marking:'01'}, {marking:'10'}] : [{number:'0010'}, {marking:'1' + ue(1) + ue(0) + ue(0)}, {marking:'1' + ue(0)}])];
      for (const parts of others) {
        const what = `${name} ${type} ${JSON.stringify(parts)}`;
        assert.equal(kind(slice(0, parts), slice(1800, parts)), wanted, what + ' in both');
        assert.equal(kind(slice(0), slice(1800, parts)), null, what + ' in the second');
        assert.equal(kind(slice(0, parts), slice(1800)), null, what + ' in the first');
        assert.equal(kind(slice(0), slice(900), slice(1800, parts), slice(2700)), null, what + ' in the third');
      }
      // In the marking, the numbers count as much as the kinds of change.
      if (type === 1) assert.equal(kind(slice(0, {marking:'1' + ue(1) + ue(0) + ue(0)}), slice(1800, {marking:'1' + ue(1) + ue(1) + ue(0)})), null);
      if (type === 1) assert.equal(kind(slice(0), slice(1800, {marking:''}, 0x01)), null, 'one that others refer to and one that none does');
    }
    // Slices may differ in kind, unless one says that all are of its kind.
    const mixed = (...kinds) => pictureKind(config, Buffer.concat(kinds.map((kind, i) => unit(Buffer.concat([sliceHead(1, i * 900, 0x41, {...usual, type:ue(kind), ...(kind % 5 === 2 ? {references:'', start:''} : {})}), Buffer.alloc(200, 0x33)])))));
    for (const kinds of [[0, 2, 0], [2, 0], [0, 5, 0], [7, 2]]) assert.equal(mixed(...kinds), 'slice', String(kinds));
    for (const kinds of [[5, 2], [2, 5], [0, 2, 5], [0, 7], [2, 0, 7], [5, 7]]) assert.equal(mixed(...kinds), null, String(kinds));
  }
  // As reported: one IDR picture whose slices name parameter sets 0 and 1.
  const film = movie({gops:3, gop:24, record:twoSets('numbers'), sample:item => {
    const type = item.key ? 5 : 1, slice = (first, parts) => unit(Buffer.concat([sliceHead(type, first, undefined, {...no, order:'0011', ...parts}), Buffer.alloc(80, 0x33)]));
    return Buffer.concat([slice(0), slice(1800, item.index === 24 || item.index === 52 ? {set:ue(1)} : {})]);
  }}), {capture} = kept(film);
  await settle();
  capture.observe(film.header, film.file.subarray(film.header));
  assert.deepEqual([10, 40, 70].map(number => capture.take(frameTime(number)).reason), [undefined, 'malformed', 'malformed']);
});

test('nothing that begins another picture may follow a slice, and a sample has one delimiter at most', async () => {
  const config = await configured(), [sps, pps] = config.sets.map(unit), delimiter = unit(Buffer.from([9, 0xf0])), note = unit(Buffer.from([6, 5, 1, 0, 0x80])), filler = unit(Buffer.from([12, 255, 128]));
  for (const type of [5, 1]) {
    const wanted = type === 5 ? 'idr' : 'slice', kind = (...units) => pictureKind(config, Buffer.concat(units)), [a, b, c] = [0, 1200, 2400].map(first => unit(Buffer.concat([sliceHead(type, first), Buffer.alloc(80, 0x33)])));
    for (const units of [[a, b, c], [delimiter, sps, pps, note, a, b, c], [note, delimiter, a, b, c], [note, delimiter, sps, pps, note, note, a, b, c], [delimiter, a, filler, b, c, filler, filler], [sps, pps, pps, a, b, c]]) assert.equal(kind(...units), wanted);
    for (const [name, other] of Object.entries({delimiter, sps, pps, note, both:Buffer.concat([sps, pps]), all:Buffer.concat([delimiter, sps, pps, note])})) {
      for (const units of [[a, other, b, c], [a, b, other, c], [a, b, c, other], [a, filler, other, b, c]]) assert.equal(kind(...units), null, name);
    }
    assert.equal(kind(delimiter, delimiter, a, b, c), null);
    assert.equal(kind(delimiter, note, delimiter, a, b, c), null);
    for (const end of [10, 11, 14, 19, 20]) assert.equal(kind(a, b, c, unit(Buffer.from([end, 0x80]))), null, String(end));
    // Two pictures cut in half, with all their fields alike.
    assert.equal(kind(delimiter, a, b, delimiter, b, c), null);
    assert.equal(kind(delimiter, a, delimiter, b, c), null);
  }
});

// Whole pictures of 64 x 64 that ffmpeg wrote with x264, slices=2 and 3.
const SLICED = [['numbered, B pictures, one message each', '0164000affe100216764000aacd10426c044000003000400000300c180804e00061ae883007891289001000568ebecb22cfdf8f800', {
  P:'0000000209300000000606010201068000000046419a26d8835fac1ffb88e846dcf853c7da3e3d31e8a62591b6ffb9abe4f526819d8b3f2f49519215ceb559d8575fede74a16cee09ffcb919f1e0391e7f541e814045ad1826400000003b4112689b620d7ffe8b63a571be4e9087a8d103b47d64985e96f87668da8e79e49c1046b8fcfc83e504c5a0073b9cdea507176cdf08b127e4eddf7c',
  B:'000000020950000000060601020200800000000c019e42f20d7fcaec3ffdc8710000000f0112790bc82fff33228b3e074c6d5d', 'short B':'0000000209500000000606010203008000000008019e44f20d7f031a0000000901127913c82fff079c'}],
['as decoded, parameter sets repeated', '0164000affe100186764000aacb2084d8088000003000800000301807891324001000668ebc3cb22c0fdf8f800', {
  P:'00000002093000000007419a3b117ffe1c0000000b4129a3b117ff77d89f2c6000000008411a68ec45fffe1c', 'next P':'0000000209300000000b419a4f0864ca6117fffe1d0000000c4129a4f0864ca6117ffae1810000000b411a693c219329845ffe1d', IDR:'000000020910000000186764000aacb2084d808800000300080000030180789132400000000668ebc3cb22c00000002565888417fffcdef2cfa1e5dbca7eb5ec4a23607c6f246c13a3633a09ae9162eb6eeaa0198d00000045652888417fe37901d0cbb540ff8159811d3230c8fecfd3c6496f9f2c3d423aef16d9fa1c5e9387b10ea0a5d761d832de7b6174a2524a901e2d2f757867df7ff452adb463c70000002d651a22105ffe255fffbf9337b94a4c5b7ef897bfdf6c65e460a458f0a298ef4f191fc746375bbd16b33289b641'}]];

test('pictures ffmpeg wrote in several slices stay whole, and halves of two are never one', async () => {
  const split = bytes => { const list = []; for (let at = 0; at < bytes.length;) { const size = 4 + bytes.readUInt32BE(at); list.push(bytes.subarray(at, at += size)); } return list; };
  for (const [name, record, pictures] of SLICED) {
    const config = await configured(Buffer.from(record, 'hex')), kind = units => pictureKind(config, Buffer.concat(units)), own = Object.entries(pictures).map(([type, text]) => [type, split(Buffer.from(text, 'hex'))]);
    for (const [type, units] of own) {
      const slices = units.filter(item => [1, 5].includes(item[4] & 31)), before = units.slice(0, units.length - slices.length);
      assert.ok(slices.length > 1);
      assert.equal(kind(units), type === 'IDR' ? 'idr' : 'slice', name + ' ' + type);
      // ffmpeg puts x264's note about itself before the delimiter.
      assert.equal(kind([unit(Buffer.from([6, 5, 1, 0, 0x80])), ...units]), kind(units));
      for (const other of before) assert.equal(kind([...before, slices[0], other, ...slices.slice(1)]), null);
      for (const [another, list] of own) if (another !== type) assert.equal(kind([...before, slices[0], ...list.filter(item => [1, 5].includes(item[4] & 31)).slice(1)]), null, `${name}: ${type} and ${another}`);
    }
  }
});

test('parameter sets have to belong together, and the work on a sample has an end', async () => {
  const [sps, pps] = (await configured()).sets, list = sets => Buffer.concat(sets.map(set => Buffer.concat([u16(set.length), set])));
  const record = (...sets) => Buffer.concat([Buffer.from([1]), sps.subarray(1, 4), Buffer.from([255, 0xe1]), list([sps]), Buffer.from([sets.length]), list(sets)]);
  const bitsOf = text => Buffer.from([0x68, ...text.padEnd(Math.ceil(text.length / 8) * 8, '0').match(/.{8}/g).map(byte => parseInt(byte, 2))]);
  const fields = (id, sequence, groups = '1', redundant = '0') => bitsOf(id + sequence + '10' + groups + '11' + '000' + '111' + '10' + redundant + '1');
  assert.equal((await track(movie({record:record(pps, fields('010', '1'))}))).reason, undefined, 'a second one with a number of its own');
  for (const [reason, sets] of [['config', [pps, fields('1', '1')]], ['config', [fields('1', '010')]], ['config', [pps.subarray(0, 3)]], ['codec', [fields('1', '1', '010')]], ['codec', [fields('1', '1', '1', '1')]],
    ['config', [Buffer.concat([Buffer.from([0x08]), pps.subarray(1)])]]]) assert.equal((await track(movie({record:record(...sets)}))).reason, reason);
  assert.equal((await track(movie({record:Buffer.concat([record(pps), Buffer.alloc(5000)])}))).reason, 'config', 'too large');
  // A box at the end of the entry may end in zeros of its own, as x264's does
  // without a target bitrate. Four bytes after it are passed over.
  for (const entryBoxes of [[box('btrt', Buffer.alloc(12))], [box('btrt', Buffer.alloc(12)), Buffer.alloc(4)], [Buffer.alloc(4)]]) assert.equal((await track(movie({entryBoxes}))).reason, undefined);
  for (const entryBoxes of [[Buffer.from([0, 0, 0, 1])], [Buffer.alloc(3)]]) assert.equal((await track(movie({entryBoxes}))).reason, 'config');
  const config = await configured(), good = picture(1, 1, 300, random(2)), filler = unit(Buffer.from([12, 255, 128]));
  assert.equal(pictureKind(config, Buffer.concat([...Array(127).fill(filler), good])), 'slice');
  assert.equal(pictureKind(config, Buffer.concat([...Array(128).fill(filler), good])), null);
  const work = {units:5}, pair = Buffer.concat([filler, good]);
  assert.deepEqual([1, 2, 3].map(() => pictureKind(config, pair, work)), ['slice', 'slice', null], 'one limit for a whole group');
  // The most units one answer may walk, each a slice with a long header.
  const small = '0000000' + '1'.repeat(8), wide = '00000000' + '1'.repeat(9), weights = '11' + ('1' + small + small + '1' + (small + wide).repeat(2)).repeat(3);
  const slices = Buffer.concat(Array.from({length:128}, (_, i) => unit(Buffer.concat([sliceHead(1, i, 0x41, {weights}), Buffer.alloc(i === 127 ? 20 : 8, 0x33)])))), budget = {units:4096};
  const began = performance.now();
  for (let i = 0; i < 32; i++) assert.equal(pictureKind(config, slices, budget), 'slice');
  const took = performance.now() - began;
  assert.equal(pictureKind(config, slices, budget), null);
  assert.ok(took < 500, `${took} ms`);
});

// ---- keeping what went by

function kept(film, options = {}) {
  const log = {end:null, detached:0}, header = film.file.subarray(0, film.header);
  const capture = createFrameCapture({container:'mp4', single:true, total:film.file.length, held:() => [], index:() => ({state:'whole', bytes:header, mediaData:null}),
    detach() { log.detached++; }, onEnd(reason) { log.end = reason; }, ...options});
  return Object.assign(log, {capture});
}
// The samples of an answer, against the file's.
function whole(film, answer) {
  let at = 0;
  const first = film.samples.findIndex(item => Math.round(item.pts / film.scale * 1e6) === answer.units[0].stamp);
  assert.ok(film.samples[first].key && answer.units[0].key);
  answer.units.forEach((item, i) => {
    const sample = film.samples[first + i];
    assert.ok(answer.data.subarray(at, at += item.size).equals(sample.bytes));
    assert.equal(item.stamp, Math.round(sample.pts / film.scale * 1e6));
  });
  assert.equal(at, answer.data.length);
  const last = film.samples[first + answer.units.length - 1];
  assert.equal(answer.target, Math.round(last.pts / film.scale * 1e6));
  return last.number;
}

test('any order and size of pieces gives exact groups or nothing', async () => {
  const film = movie({gops:8, gop:24}), r = random(11);
  for (let round = 0; round < 12; round++) {
    const {capture} = kept(film, {capacity:round % 2 ? 24 * 1048576 : 150000}), data = film.file;
    await settle();
    let bytes = 0;
    for (let at = film.header; at < data.length; at += bytes) {
      bytes = 1 + Math.floor(r() * r() * 60000);
      if (round > 3 && r() < 0.08) continue;                      // lost
      const piece = Buffer.from(data.subarray(at, at + bytes));
      capture.observe(at, piece);
      piece.fill(0);                                               // a network buffer is used again
      if (round > 5 && r() < 0.3) capture.observe(Math.max(film.header, at - 30000), data.subarray(Math.max(film.header, at - 30000), at + 500)); // read again
    }
    await settle();
    let hits = 0;
    for (const item of film.samples) {
      const answer = capture.take(frameTime(item.number));
      if (answer.reason) { assert.equal(answer.reason, 'missing'); continue; }
      hits++;
      assert.equal(whole(film, answer), item.number);
    }
    const stats = capture.stats();
    if (round < 4 && !(round % 2 === 0)) assert.equal(hits, film.samples.length);
    assert.ok(hits > 0);
    if (round % 2 === 0) { assert.ok(stats.evicted > 0); assert.ok(stats.memory <= 150000 + 16 * film.samples.length); }
    capture.stop();
    assert.equal(capture.stats().memory, 0);
    assert.deepEqual(capture.take(1), {reason:'ended'});
  }
});

test('one missing byte anywhere in a group, or before its first picture, means no answer', async () => {
  const film = movie({gops:3, gop:24}), target = film.samples[24 + 20], first = film.samples[24];
  const without = async (from, to) => {
    const {capture} = kept(film);
    await settle();
    capture.observe(film.header, film.file.subarray(film.header, from));
    await settle();
    capture.observe(to, film.file.subarray(to));
    await settle();
    return capture;
  };
  assert.equal(whole(film, (await without(first.offset, first.offset)).take(frameTime(target.number))), target.number);
  for (const at of [first.offset, first.offset + first.bytes.length - 1, target.offset - 1, target.offset + target.bytes.length - 1]) {
    const capture = await without(at, at + 1);
    assert.deepEqual(capture.take(frameTime(target.number)), {reason:'missing'});
    assert.equal(whole(film, capture.take(frameTime(50))), 50, 'the next group is complete');
  }
  const after = (await without(target.offset + target.bytes.length, target.offset + target.bytes.length + 1)).take(frameTime(target.number));
  assert.equal(whole(film, after), target.number, 'what follows in decoding order is not needed');
});

test('damaged media, false starts and other parameter sets are refused, not decoded', async () => {
  const at = async options => { const film = movie({gops:2, gop:24, ...options}), {capture} = kept(film); await settle(); capture.observe(film.header, film.file.subarray(film.header)); return {film, capture}; };
  const damage = (index, change) => ({sample(item) { if (item.index === index) return change(Buffer.from(item.bytes)); return null; }});
  for (const change of [bytes => bytes.fill(0), bytes => { bytes[0] = 1; return bytes; }, bytes => { bytes[4] = 0x67; return bytes; }, bytes => { bytes[5] = 0x40; return bytes; }]) {
    for (const index of [24, 30]) {
      const {capture} = await at(damage(index, change));
      assert.deepEqual(capture.take(frameTime(40)), {reason:'malformed'});
      assert.equal(capture.take(frameTime(10)).reason, undefined, 'the group before is untouched');
    }
  }
  const foreign = await at(damage(24, bytes => Buffer.concat([unit(Buffer.from([0x68, 1, 2, 3])), bytes])));
  assert.deepEqual(foreign.capture.take(frameTime(40)), {reason:'malformed'});
  // Listed for seeking, yet not a picture that forgets all before it: the
  // group begins at the one before.
  const open = await at({sample:(item, r) => item.index === 24 ? picture(item.number, 1, 3000, r) : null}), answer = open.capture.take(frameTime(40));
  assert.equal(whole(open.film, answer), 40);
  assert.equal(answer.units[0].stamp, 0);
  // Two pictures at one time cannot be told apart.
  const twice = await at({gops:20, gop:1, ctts:full('ctts', ...[3, 9, STEP, 1, STEP * 2, 10, STEP].map(u32))});
  assert.equal(twice.capture.take(frameTime(10)).reason, 'timing');
  assert.equal(whole(twice.film, twice.capture.take(frameTime(12))), 12);
  // Outside the media data, whatever the tables say.
  const outside = kept(movie({mdatSize:5000}));
  await settle();
  const file = movie({mdatSize:5000});
  outside.capture.observe(file.header, file.file.subarray(file.header));
  assert.equal(outside.end, 'layout');
  assert.equal(outside.detached, 1);
});

test('too long and too large groups are refused', async () => {
  const long = movie({gops:1, gop:400, sizes:[500, 50]}), {capture} = kept(long);
  await settle();
  capture.observe(long.header, long.file.subarray(long.header)); await settle();
  assert.equal(capture.take(frameTime(300)).reason, undefined);
  assert.equal(capture.take(frameTime(390)).reason, 'limit');
  const large = movie({gops:1, gop:7, sizes:[3500000, 10], sample:(item, r) => item.index && item.index < 3 ? picture(item.number, 1, 3000000, r) : null}), second = kept(large);
  await settle();
  second.capture.observe(large.header, large.file.subarray(large.header, large.header + 10)); await settle();
  for (let at = large.header; at < large.file.length; at += 500000) second.capture.observe(at, large.file.subarray(at, at + 500000));
  await settle();
  assert.equal(second.capture.take(frameTime(0)).reason, undefined);
  assert.equal(second.capture.take(frameTime(6)).reason, 'limit');
  assert.ok(second.capture.stats().maxMemory <= 24 * 1048576 + 1000);
});

test('nothing at all is kept before the index is read and the media data found, however much goes by', async () => {
  const film = movie({gops:4, gop:24, pad:70000}), header = film.file.subarray(0, film.header), body = film.file.subarray(film.header);
  let state = 'partial';
  const wait = kept(film, {index:() => ({state, bytes:header, mediaData:null})}), {capture} = wait;
  await settle();
  // 400 bytes of nothing but sound, as in the reported case, then a flood.
  const sound = body.subarray(24, 424);
  assert.ok(sound.every(byte => byte === 0x21));
  capture.observe(film.header + 24, sound);
  assert.deepEqual([capture.stats().memory, capture.stats().unsynced], [0, 400]);
  for (let i = 0; i < 40; i++) capture.observe(film.header + 24 + i * 1048576, Buffer.alloc(1048576, 1));
  capture.observe(0, header.subarray(0, 60000));
  assert.deepEqual([capture.stats().memory, capture.stats().maxMemory, wait.end], [0, 0, null]);
  assert.deepEqual(capture.take(1), {reason:'pending'});
  // The rest of the index and the first media arrive in one piece. That media
  // went by unread, so its group is given up. Later ones are whole.
  state = 'whole';
  capture.observe(60000, film.file.subarray(60000, film.header + 40000));
  assert.deepEqual([capture.stats().memory, capture.stats().kept], [0, 0]);
  await settle();
  capture.observe(film.header + 40000, film.file.subarray(film.header + 40000));
  assert.deepEqual(capture.take(frameTime(2)), {reason:'missing'});
  for (const number of [48, 95]) assert.equal(whole(film, capture.take(frameTime(number))), number);
  // From then on only whole or begun samples of the video track are copied.
  const stats = capture.stats();
  assert.equal(stats.keptBytes, film.samples.filter(item => item.offset >= film.header + 40000).reduce((sum, item) => sum + item.bytes.length, 0));
  const none = kept(film, {index:() => ({state:'none', bytes:null, mediaData:null})}), other = kept(film, {container:'avi'});
  assert.deepEqual([none.end, none.detached, other.end, other.detached], ['no-index', 1, 'container', 1]);
  // What an MP4 says is not taken for a Matroska file's header, nor is there one to be had later.
  for (const header of [undefined, film.file.subarray(0, 65536)]) assert.ok(['no-index', 'layout'].includes(kept(film, {container:'mkv', header}).end));
});

test('a long index is read while playback goes on: late media is given up, stopping ends the reading', async () => {
  // Enough samples for the reader to pause many times.
  const film = movie({gops:500, gop:60, sizes:[900, 60]}), head = film.samples[0].offset, observed = [];
  const run = kept(film), {capture} = run;
  let at = film.header;
  const feed = to => { while (at < to) { capture.observe(at, film.file.subarray(at, at + 4000)); at += 4000; } };
  assert.ok(film.samples.length > 8192 * 3);
  feed(head + 200000);                       // the first of it, in one turn: nothing is known yet
  assert.deepEqual([capture.stats().ready, capture.stats().memory], [false, 0]);
  await until(() => capture.stats().ready, 'the index');
  const from = at, next = film.samples.find(item => item.key && item.offset >= from);
  feed(from + 400000);
  for (const item of film.samples) {
    if (item.offset > from + 300000) break;
    const answer = capture.take(frameTime(item.number));
    if (answer.reason) observed.push(item.offset); else assert.equal(whole(film, answer), item.number);
  }
  assert.ok(observed.length && Math.max(...observed) < next.offset, 'the first whole group after it is there, whatever was before is not');
  capture.stop();
  const hasty = kept(film);
  hasty.capture.observe(film.header, film.file.subarray(film.header, film.header + 9000));
  hasty.capture.stop();
  await settle();
  assert.deepEqual([hasty.end, hasty.detached, hasty.capture.stats().memory, hasty.capture.stats().ready], ['stopped', 1, 0, false]);
  hasty.capture.observe(film.header, film.file.subarray(film.header, film.header + 9000));
  assert.equal(hasty.capture.stats().calls, 1);
});

test('where the media data lies is noted while the index is still read, in two numbers', async () => {
  // A box in between is longer than what the relay itself looks at.
  const film = movie({gops:4, gop:24, between:[box('free', Buffer.alloc(5000))]}), run = kept(film), {capture} = run;
  capture.observe(film.header, film.file.subarray(film.header, film.samples[0].offset));
  assert.equal(capture.stats().memory, 0);
  await settle();
  capture.observe(film.samples[0].offset, film.file.subarray(film.samples[0].offset));
  assert.equal(whole(film, capture.take(frameTime(2))), 2);
  assert.equal(run.end, null);
});

test('without one strong ETag nothing is kept, whatever else matches', () => {
  const film = movie({gops:2, gop:24});
  for (const single of [undefined, false, 'yes']) {
    const run = kept(film, {single});
    assert.deepEqual([run.end, run.detached, run.capture.stats().memory], ['no-validator', 1, 0]);
  }
});

test('too much work for playback makes it step aside, and then end', async () => {
  const film = movie({gops:4, gop:24});
  let time = 0, cost = 0;
  // The second of work that the Matroska captures of a relay share is nothing
  // to an MP4: it neither counts in it nor begins its extra.
  const budget = createBudget(), slow = kept(film, {now:() => time += cost, budget});
  await settle();
  cost = 50;                                 // every look at the clock takes 50 ms
  const feed = () => slow.capture.observe(film.header, film.file.subarray(film.header));
  feed();
  assert.equal(slow.capture.stats().rests, 1);
  const calls = slow.capture.stats().kept;
  feed();
  assert.equal(slow.capture.stats().kept, calls, 'it rests');
  cost = 0; time += 2100; cost = 50; feed();
  cost = 0; time += 2100; cost = 50; feed();
  assert.equal(slow.end, 'load');
  assert.equal(slow.capture.stats().memory, 0);
  assert.deepEqual([budget.until, budget.over, budget.total, budget.rolling.some(Boolean), slow.capture.summary()], [null, false, 0, false, null]);
});

// ---- through the relay and the service

// Every request is redirected to one address, unless address(n) names another
// for the request after n answers. tag: the ETag, or a function of the number
// of the answer.
// hold: what the break waits for. refused: how many requests after it fail.
async function origin(t, film, {breakAt = null, tag = '"film"', refused = 0, hold = null, always = false, body = () => film.file, headers = {}, address = () => '/media?id=1'} = {}) {
  const ranges = [], asked = [], server = http.createServer((req, res) => {
    if (req.url === '/movie') { res.writeHead(302, {Location:address(ranges.length)}).end(); return; }
    asked.push(req.url);
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range), end = b ? +b : film.file.length - 1;
    if (server.broken && refused-- > 0) { res.writeHead(503).end(); return; }
    ranges.push([+a, end]);
    const file = body(ranges.length), own = typeof tag === 'function' ? tag(ranges.length) : tag;
    res.writeHead(206, {'Content-Range':`bytes ${a}-${end}/${film.file.length}`, 'Content-Length':end - a + 1, ...headers, ...(own === null ? {} : {ETag:own})});
    if (breakAt !== null && +a < breakAt && end > breakAt && (always || ranges.length > 1) && !server.broken) {
      server.broken = !hold;
      res.write(file.subarray(+a, breakAt), () => setTimeout(() => Promise.resolve(hold).then(() => { server.broken = true; res.destroy(); }), 30));
      return;
    }
    let at = +a;
    (function send() {
      while (at <= end) { const next = Math.min(end + 1, at + 1 + (at * 7919) % 48000), more = res.write(file.subarray(at, next)); at = next; if (!more) { res.once('drain', send); return; } }
      res.end();
    }());
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return {url:'http://127.0.0.1:' + server.address().port + '/movie', ranges, asked};
}
async function read(url, range, headers = {}) {
  return Buffer.from(await (await fetch(url, {headers:{Range:'bytes=' + range, ...headers}})).arrayBuffer());
}

// The app's own scripts in a page of their own. Its bus is the service given,
// unless a test answers itself through fault(method, payload, deliver).
function client(service, {fault = null, decoder = {}} = {}) {
  const requests = [], frames = {open:0, made:0}, timers = new Map(), page = {timers, ahead:0};
  let timer = 0;
  class VideoDecoder {
    constructor(on) { Object.assign(this, {on, state:'unconfigured', decodeQueueSize:0, got:[]}); page.decoders.push(this); }
    configure(config) { this.config = config; this.state = 'configured'; if (decoder.refuse) throw new Error('unsupported'); }
    decode(chunk) { if (this.state !== 'configured') throw new Error('closed'); assert.equal(chunk.type, this.got.length ? 'delta' : 'key'); this.got.push(chunk); if (decoder.error === this.got.length) this.on.error(new Error('damaged')); }
    flush() {
      if (decoder.before) decoder.before();
      if (decoder.stall) return new Promise(() => {});
      return Promise.resolve().then(() => {
        if (!decoder.late && this.state !== 'configured') return;
        let out = this.got.map(chunk => this.frame(chunk)).sort((a, b) => a.timestamp - b.timestamp);
        if (decoder.change) out = decoder.change(out);
        out.forEach(frame => { if (decoder.late || this.state === 'configured') this.on.output(frame); });
      });
    }
    frame(chunk) { frames.open++; frames.made++; let closed = false; return {timestamp:chunk.timestamp, displayWidth:decoder.width || 1280, displayHeight:decoder.height || 720, number:numberOf(Buffer.from(chunk.data)), close() { if (!closed) { closed = true; frames.open--; } }}; }
    close() { this.state = 'closed'; page.closed++; }
  }
  const window = {performance:{now:() => performance.now() + page.ahead}, VideoDecoder, EncodedVideoChunk:function (init) { Object.assign(this, init, {data:Uint8Array.from(init.data)}); }, atob, HTMLCanvasElement:function () {},
    FileReader:function () { this.readAsArrayBuffer = blob => setImmediate(() => { this.result = Uint8Array.from(blob.bytes).buffer; page.encoded.push(new Uint8Array(this.result)); this.onload(); if (decoder.queued) decoder.queued(); }); },
    webOS:{service:{request(uri, options) {
      assert.equal(uri, 'luna://io.github.ftanborn.velvo.stream');
      const payload = {...options.parameters, ...(options.subscribe ? {subscribe:true} : {})}, request = {method:options.method, payload, options, canceled:false, call:null};
      requests.push(request);
      const deliver = reply => { if (!request.canceled) (reply.returnValue === false ? options.onFailure : options.onSuccess)(reply); };
      if (!fault || !fault(request, deliver)) setImmediate(() => { request.call = service.call(options.method, payload, reply => setImmediate(deliver, reply)); if (request.canceled) request.call.cancel(); });
      return {cancel() { if (request.canceled) return; request.canceled = true; if (request.call) request.call.cancel(); }};
    }}}};
  window.HTMLCanvasElement.prototype.toBlob = () => {};
  const document = {};
  document.createElement = () => { const canvas = {width:0, height:0, drawn:null, getContext:() => ({drawImage:(frame, x, y, w, h) => { assert.deepEqual([w, h], [canvas.width, canvas.height]); canvas.drawn = [frame.number, w, h]; }}),
    toBlob(done, type) { const [number, w, h] = canvas.drawn; const {size, length = size || 12, cut = false, type:other = type} = decoder.jpeg || {}, bytes = [255, 216, number >> 8, number & 255, w >> 8, w & 255, h >> 8, h & 255, ...Array(Math.max(0, length - 10)).fill(1), 255, cut ? 0 : 217].slice(-Math.max(length, 3));
      setImmediate(() => { done(decoder.blob === null ? null : {type:other, size:size || length, bytes}); if (decoder.drawn) decoder.drawn(); }); }}; return canvas; };
  const App = {creds:{}, profileId:'p1', log() {}};
  // Zero and short waits are real; long ones are for the test to run out.
  const context = {App, window, document, navigator:{userAgent:'test'}, Uint8Array, Promise, Math, Array, isFinite,
    setTimeout(fn, ms) { const id = ++timer; timers.set(id, {fn, ms, real:ms < 100 ? setTimeout(() => { timers.delete(id); fn(); }, ms) : null}); return id; },
    clearTimeout(id) { const item = timers.get(id); if (item && item.real) clearTimeout(item.real); timers.delete(id); }};
  for (const file of ['vod-relay', 'relay-frame']) vm.runInNewContext(fs.readFileSync(`app/js/${file}.js`, 'utf8'), context);
  Object.assign(page, {App, window, requests, frames, decoders:[], encoded:[], closed:0, numberIn:jpeg => jpeg[2] * 256 + jpeg[3],
    replyTo:request => service.call(request.method, request.payload).replies[0],
    elapse(ms) { for (const [id, item] of [...timers]) if (!item.real && item.ms <= ms) { timers.delete(id); item.fn(); } }, waiting:() => timers.size,
    // Resolves to the number, 'null' or 'silence', checking all that holds for any picture.
    ask(session, seconds, still = () => true, wait = 400) {
      return new Promise(resolve => {
        let answers = 0;
        const quiet = setTimeout(() => resolve('silence'), wait), before = page.sync = {};
        session.capture(seconds, still, result => {
          assert.equal(before.returned, true, 'never before capture returned');
          assert.equal(++answers, 1);
          clearTimeout(quiet);
          if (!result) { resolve('null'); return; }
          const jpeg = result.jpeg, number = jpeg[2] * 256 + jpeg[3];
          assert.ok(jpeg[0] === 255 && result.width === 320 && result.height === 180 && jpeg[4] * 256 + jpeg[5] === 320);
          assert.ok(Math.abs(result.ptsSeconds - number / FPS) < (page.slack || 1e-6));
          result.dispose(); result.dispose();
          assert.ok(result.jpeg === null && jpeg.every(byte => byte === 0));
          resolve(number);
        });
        before.returned = true;
      });
    }});
  return page;
}

async function opened(t, film, {options = {}, keep = true, before} = {}) {
  const service = loadService(), source = await origin(t, film, options.origin), page = client(service, options);
  const address = await new Promise(resolve => { page.close = page.App.openVodRelay(source.url, 'mp4', resolve, true, undefined, null, keep); });
  t.after(() => page.close());
  assert.ok(address);
  if (before) await before(address);
  return {service, source, page, address, arm:(current = () => true) => page.App.relayFrame.arm(address, current)};
}

test('a paused picture comes from ordinary traffic, whichever it is, without a request or byte more', async t => {
  const film = movie({gops:8, gop:24});
  const plain = await opened(t, film, {keep:false}), {source, page, address, arm, service} = await opened(t, film);
  assert.deepEqual(plain.page.requests[0].payload.frames, undefined);
  assert.equal(page.requests[0].payload.frames, true);
  const session = arm();                    // playback starts at once, whatever comes of it
  const half = film.samples[90].offset + 5, reads = async url => Buffer.concat([await read(url, `0-${half}`), await read(url, `${half + 1}-`)]);
  assert.ok((await reads(address)).equals(film.file) && (await reads(plain.address)).equals(film.file));
  assert.deepEqual(source.ranges, plain.source.ranges);
  for (const number of [0, 1, 2, 3, 23, 24, 25, 70, 100, 191]) assert.equal(await page.ask(session, frameTime(number)), number);
  assert.equal(await page.ask(session, 30 / FPS), 30, 'the very start of a picture');
  assert.equal(await page.ask(session, 30 / FPS - 0.0002), 'null', 'nearly there could be either');
  assert.equal(await page.ask(session, film.seconds + 1), 'null');
  assert.equal(source.ranges.length, plain.source.ranges.length, 'asking fetched nothing');
  assert.equal(page.frames.open, 0);
  assert.ok(page.decoders.every(decoder => decoder.state === 'closed'));
  assert.equal(page.decoders[0].config.codec, 'avc1.64001f');
  assert.ok(plain.service.loaded.every(name => !/frame/.test(name)) && service.loaded.some(name => /frame/.test(name)), 'without the wish none of it is even loaded');
  assert.ok(service.log.every(entry => entry.bytes < 400000 && !/^watch/.test(entry.method)));
  // Reads by the app are not playback.
  session.stop();
  await settle();
  const fresh = arm();
  await settle();
  await read(address, '0-', {Origin:'null'});
  assert.equal(await page.ask(fresh, frameTime(5)), 'null');
  assert.equal(page.waiting(), 0, 'no timer is left');
});

test('an arm that comes after the first range misses that group and finds the next', async t => {
  const film = movie({gops:6, gop:24}), {page, address, arm} = await opened(t, film, {keep:false}), cut = film.samples[3].offset;
  await read(address, `0-${cut - 1}`);
  const session = arm();
  await until(() => page.requests.length === 2 && page.requests[1].call, 'the arm');
  await settle();
  await read(address, `${cut}-`);
  assert.equal(await page.ask(session, frameTime(2)), 'null', 'its first picture went by before');
  assert.equal(await page.ask(session, frameTime(20)), 'null');
  assert.equal(await page.ask(session, frameTime(30)), 30);
});

test('kept from the opening on: an index that is there at once loses nothing, one still to be fetched only the first group', async t => {
  // The everyday file: index first and short enough to come with the opening.
  const small = await opened(t, movie({gops:3, gop:24})), early = small.arm();
  await read(small.address, '0-');
  assert.equal(await small.page.ask(early, frameTime(0)), 0);
  // Opened again, its index is remembered. All of it is in the prefix, which
  // is read again, so nothing is lost.
  let warm;
  small.page.close();
  const short = await new Promise(resolve => { small.page.close = small.page.App.openVodRelay(small.source.url, 'mp4', (address, hit) => { warm = hit; resolve(address); }, true, undefined, null, true); });
  const second = small.page.App.relayFrame.arm(short, () => true);
  await read(short, '0-');
  assert.equal(warm, true);
  for (const number of [0, 5, 60]) assert.equal(await small.page.ask(second, frameTime(number)), number);
  // One that playback itself has to fetch. Its last piece brings the first
  // video along, before anyone could know that it is video.
  const film = movie({gops:6, gop:24, pad:300000}), {page, address, arm, source, service} = await opened(t, film);
  assert.ok(film.header > 65536 * 4);
  let session = arm();
  assert.ok((await read(address, '0-')).equals(film.file));
  await settle();
  const first = await page.ask(session, frameTime(5));
  assert.ok(first === 'null' || first === 5);
  for (const number of [50, 95, 143]) assert.equal(await page.ask(session, frameTime(number)), number);
  assert.ok(source.ranges.length <= 2);
  // Opened again, the service still has the index. Playback uses it as ever.
  // What lies beyond the fresh prefix is not known to be of this copy, though.
  page.close();
  const hits = [], before = service.log.length;
  const again = await new Promise(resolve => { page.close = page.App.openVodRelay(source.url, 'mp4', (address, hit) => { hits.push(hit); resolve(address); }, true, undefined, null, true); });
  session = page.App.relayFrame.arm(again, () => true);
  assert.ok((await read(again, '0-')).equals(film.file));
  assert.deepEqual(hits, [true]);
  for (const number of [0, 5, 143]) assert.equal(await page.ask(session, frameTime(number)), 'null');
  assert.deepEqual(service.log.slice(before).filter(entry => entry.reason).map(entry => entry.reason), ['no-validator']);
});

// ---- the origin breaks off

const LARGE = {gops:8, gop:12, sizes:[700000, 60000]};
// Raw messages about one arm, as another client could send them.
function rawArm(service, address) {
  const armed = service.call('frames', {relay:address, subscribe:true}), id = armed.replies[0].arm;
  assert.equal(armed.replies[0].event, 'armed');
  return {...armed, ask:payload => service.call('frame', {arm:id, id:1, ...payload}).replies[0]};
}

test('a break of the origin ends the arm and its answer before the pause that follows', async t => {
  let release;
  const film = movie(LARGE), gate = new Promise(resolve => { release = resolve; }), breakAt = film.samples[64].offset + 10;
  const {service, source, address} = await opened(t, film, {options:{origin:{breakAt, hold:gate, refused:1}}}), old = rawArm(service, address);
  let done = false;
  const reading = read(address, '0-').then(bytes => { done = true; return bytes; });
  await until(() => old.ask({seconds:frameTime(30)}).status === 'hit', 'the group before the break');
  // The origin is silent, not gone: the answer is still collected.
  assert.equal(old.ask({part:1}).status, 'hit');
  old.ask({seconds:frameTime(30)});
  const before = source.ranges.length;
  release();
  await until(() => old.replies.length > 1, 'the end of the arm');
  assert.deepEqual(old.replies.slice(1), [{returnValue:true, event:'end', reason:'reset'}]);
  for (const payload of [{part:1}, {drop:true}, {seconds:frameTime(30)}, {id:2, seconds:frameTime(30)}]) {
    const reply = old.ask(payload);
    assert.deepEqual([reply.status, reply.reason, 'data' in reply], ['miss', 'stale', false], JSON.stringify(payload));
  }
  // A new arm in the pause has nothing, and only gets what the new connection
  // brings. The refused request in between is no break for it.
  const fresh = rawArm(service, address);
  assert.equal(fresh.ask({seconds:frameTime(30)}).status, 'miss');
  assert.deepEqual([done, source.ranges.length], [false, before], 'all of this was before the next connection');
  old.cancel();                             // late, from the one that ended
  assert.ok((await reading).equals(film.file), 'playback got every byte');
  await settle();
  for (const number of [0, 30, 60]) assert.equal(fresh.ask({seconds:frameTime(number)}).reason, 'missing', String(number));
  assert.equal(fresh.ask({seconds:frameTime(80)}).status, 'hit');
  assert.equal(old.ask({part:1}).reason, 'stale');
  assert.equal(fresh.replies.length, 1);
  assert.equal(source.ranges.length, before + 1);
});

test('a break while nobody has claimed the capture yet, or in the index, leaves an arm that starts over', async t => {
  const film = movie({gops:6, gop:24}), {page, address, arm} = await opened(t, film, {options:{origin:{breakAt:film.samples[60].offset + 10}}});
  assert.ok((await read(address, '0-')).equals(film.file));
  const session = arm();                    // the capture from the opening ended with the break
  assert.equal(await page.ask(session, frameTime(80)), 'null', 'what came before the arm stays gone');
  await read(address, '0-');
  assert.equal(await page.ask(session, frameTime(80)), 80);
  const long = movie({gops:4, gop:24, pad:300000}), other = await opened(t, long, {options:{origin:{breakAt:200000, always:true}}}), first = other.arm();
  assert.ok((await read(other.address, '0-')).equals(long.file));
  assert.equal(await other.page.ask(first, frameTime(80)), 'null');
  const second = other.arm();
  await settle();
  await read(other.address, '0-');
  assert.equal(await other.page.ask(second, frameTime(80)), 80);
});

test('the caller is told once that nothing is kept any more, and why only after a break', async t => {
  const film = movie({gops:6, gop:24}), told = [], end = reason => told.push(reason);
  const broken = await opened(t, film, {options:{origin:{breakAt:film.samples[60].offset + 10}}}), session = broken.page.App.relayFrame.arm(broken.address, () => true, end);
  await until(() => broken.page.requests.some(one => one.method === 'frames' && one.call), 'the arm');
  await read(broken.address, '0-');
  await until(() => told.length, 'the break');
  await settle();
  assert.deepEqual(told, ['reset']);
  assert.equal(await broken.page.ask(session, frameTime(30)), 'null');
  // A refusal. Then stopping and a guard that no longer holds, which the caller knows of.
  const refused = await opened(t, film, {options:{origin:{tag:null}}});
  refused.page.App.relayFrame.arm(refused.address, () => true, end);
  await until(() => told.length > 1, 'the refusal');
  assert.deepEqual(told, ['reset', null]);
  const fine = await opened(t, film);
  let holds = true;
  fine.page.App.relayFrame.arm(fine.address, () => true, end).stop();
  fine.page.App.relayFrame.arm(fine.address, () => holds, end);
  await settle();
  holds = false;
  fine.page.close();
  await settle();
  assert.equal(told.length, 2);
  assert.equal(fine.page.App.relayFrame.supported(), true);
});

test('the client: a break in the middle of an answer is one null, and what arrives late reaches nobody', async t => {
  let release;
  const film = movie(LARGE), gate = new Promise(resolve => { release = resolve; }), held = [];
  const {page, address, arm, source} = await opened(t, film, {options:{origin:{breakAt:film.samples[64].offset + 10, hold:gate},
    // The second part is on its way for good.
    fault:(request, deliver) => { if (request.method !== 'frame' || request.payload.part !== 1 || held.length) return false; held.push({request, deliver}); return true; }}});
  const session = arm(), reading = read(address, '0-');
  await until(() => page.requests.length > 1 && page.requests[1].call, 'the arm');
  await sleep(100);
  const asked = page.ask(session, frameTime(30), undefined, 2000);
  await until(() => held.length, 'the second part');
  const late = page.replyTo(held[0].request);
  release();
  assert.equal(await asked, 'null');
  assert.ok(page.decoders.every(decoder => decoder.state === 'closed'));
  const sent = page.requests.length;
  held[0].request.options.onSuccess(late);  // even past a bus that forgot the cancel
  assert.equal(await page.ask(session, frameTime(30)), 'null', 'this arm is over');
  assert.equal(page.requests.length, sent, 'and says so without a message');
  assert.ok((await reading).equals(film.file));
  const count = source.ranges.length, fresh = arm();
  await settle();
  await read(address, `${film.samples[48].offset}-`);
  assert.equal(await page.ask(fresh, frameTime(80)), 80);
  assert.equal(await page.ask(fresh, frameTime(30)), 'null');
  session.stop();
  assert.equal(await page.ask(fresh, frameTime(80)), 80, 'an old stop leaves the fresh one alone');
  assert.equal(source.ranges.length, count + 1, 'only the read itself');
  assert.equal(page.frames.open, 0);
});

test('at every stage of a picture: what ends it, wipes it, and who is told', async t => {
  const film = movie({gops:3, gop:24}), all = [];
  for (const stage of ['before', 'drawn', 'queued']) for (const action of ['nothing', 'end', 'stop', 'cancel', 'moved', 'profile', 'newer', 'newer moved', 'rearm']) {
    let subscription, still = true, cancel, second = null;
    const decoder = {}, log = [], options = {decoder, fault:(request, deliver) => { if (request.method === 'frames' && !subscription) subscription = deliver; return false; }};
    const {page, address, arm} = await opened(t, film, {options}), session = arm();
    await read(address, '0-');
    const note = name => result => { log.push([name, result ? page.numberIn(result.jpeg) : null]); if (result) result.dispose(); };
    decoder[stage] = () => {
      if (second !== null) return;
      second = 0;
      if (action === 'end') subscription({returnValue:true, event:'end', reason:'reset'});
      if (action === 'stop') session.stop();
      if (action === 'cancel') cancel();
      if (action === 'moved') still = false;
      if (action === 'profile') page.App.profileId = 'p2';
      if (action === 'newer moved') still = false;
      if (/^newer/.test(action)) session.capture(frameTime(40), () => true, note('second'));
      if (action === 'rearm') { session.stop(); arm(); }
    };
    cancel = session.capture(frameTime(30), () => still, note('first'));
    await until(() => second !== null, stage);
    await sleep(60);
    const wanted = {nothing:[['first', 30]], end:[['first', null]], newer:[['first', null], ['second', 40]], 'newer moved':[['second', 40]]}[action] || [];
    assert.deepEqual(log.sort((a, b) => a[0] < b[0] ? -1 : 1), wanted, stage + ' ' + action);
    assert.equal(page.frames.open, 0);
    assert.ok(page.encoded.every(bytes => bytes.every(byte => byte === 0)), stage + ' ' + action + ': no JPEG is left behind');
    all.push(page.encoded.length);
    page.close();
  }
  assert.ok(all.some(Boolean));
});

test('a guard that stops, cancels or asks again itself leaves one answer at most', async t => {
  const film = movie({gops:3, gop:24});
  for (const action of ['stop', 'cancel', 'ask']) for (let turn = 1; turn < 9; turn++) {
    const {page, address, arm} = await opened(t, film), session = arm(), log = [];
    await read(address, '0-');
    let looks = 0, cancel = null, acted = false;
    cancel = session.capture(frameTime(30), () => {
      if (++looks === turn) { acted = action !== 'cancel' || !!cancel; if (action === 'stop') session.stop(); if (action === 'cancel' && cancel) cancel(); if (action === 'ask') session.capture(frameTime(40), () => true, result => { log.push(result ? page.numberIn(result.jpeg) : 'second null'); if (result) result.dispose(); }); }
      return true;
    }, result => { log.push(result ? page.numberIn(result.jpeg) : 'null'); if (result) result.dispose(); });
    await sleep(40);
    assert.deepEqual(log.sort(), !acted ? [30] : action === 'ask' ? [40, 'null'] : [], action + turn);
    assert.equal(page.frames.open, 0);
    page.close();
  }
});

test('bytes written for an old watcher never reach the one that follows, nor does its connection\'s end', async t => {
  const film = movie({gops:20, gop:24, sizes:[300000, 60000]}), breakAt = Math.floor(film.file.length * 0.7);
  for (const broken of [false, true]) {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const source = await origin(t, film, broken ? {breakAt, hold:gate} : {}), relay = await openRelay(source.url, 'video/mp4', null, 'Velvo', {fastStart:true});
    t.after(() => relay.close());
    const watcher = () => { const seen = {from:null, to:null, resets:0, detach:null}; seen.capture = relay.watch(options => { seen.detach = options.detach; return {observe(from, bytes) {
      if (seen.from === null) seen.from = from; else assert.equal(from, seen.to, 'without a gap');
      seen.to = from + bytes.length;
    }, reset() { seen.resets++; }, stop() {}}; }); return seen; };
    const old = watcher(), chunks = [];
    // Count actual writes to the player. A quiet origin can also leave old.to
    // unchanged, even though there is no write waiting for the player.
    let written = 0;
    const write = http.ServerResponse.prototype.write;
    const count = t.mock.method(http.ServerResponse.prototype, 'write', function (bytes, ...args) {
      const more = write.call(this, bytes, ...args);
      if (this.getHeader('Access-Control-Allow-Origin')) written += bytes.length;
      return more;
    });
    // A player that does not read yet: the relay waits for it to go on.
    const response = await new Promise((resolve, reject) => http.get(relay.url, {headers:{Range:'bytes=0-'}}, resolve).on('error', reject));
    await until(() => old.to !== null && written > old.to, 'a pending write to the player');
    count.mock.restore();
    assert.ok(old.to < breakAt);
    old.detach();
    const fresh = watcher();
    assert.ok(fresh.capture);
    if (broken) release();
    await new Promise((resolve, reject) => { response.on('data', part => chunks.push(part)); response.on('end', resolve); response.on('error', reject); });
    assert.ok(Buffer.concat(chunks).equals(film.file));
    assert.ok(fresh.from > old.to, 'the write that was waiting belongs to neither');
    assert.equal(fresh.from, written, 'the new watcher starts with the next write');
    assert.deepEqual([old.resets, fresh.resets, fresh.to], [0, broken ? 1 : 0, film.file.length]);
  }
});

test('armed again after a seek: nothing from before it, whatever the old response still sends', async t => {
  const film = movie(LARGE), {page, address, arm} = await opened(t, film), first = arm();
  await read(address, `0-${film.samples[60].offset}`);
  assert.equal(await page.ask(first, frameTime(30)), 30);
  const pending = page.ask(first, frameTime(31), undefined, 200);
  first.stop();
  const second = arm();
  await settle();
  await read(address, `${film.samples[72].offset}-`);
  assert.equal(await page.ask(second, frameTime(30)), 'null');
  assert.equal(await page.ask(second, frameTime(80)), 80);
  assert.equal(await pending, 'silence');
});

// ---- one copy of the file

test('only an origin that names its copy with a strong ETag gives pictures, and playback never notices', async t => {
  const film = movie({gops:3, gop:24}), headers = {'Last-Modified':'Sat, 26 Dec 2026 10:00:00 GMT'}, ranges = [];
  for (const [tag, wanted] of [['"a1"', 30], ['"caf\u00e9-1/2"', 30], [null, 'null'], ['W/"a1"', 'null'], ['w/"a1"', 'null'], ['a1', 'null'], ['""', 'null'], ['"', 'null'], ['"a1', 'null'], ['"a"1"', 'null'], ['"a 1"', 'null'], ['"a1", "a2"', 'null']]) {
    const {page, address, arm, source, service} = await opened(t, film, {options:{origin:{tag, headers}}}), session = arm();
    assert.ok((await read(address, '0-')).equals(film.file));
    assert.equal(await page.ask(session, frameTime(30)), wanted, String(tag));
    assert.deepEqual(service.log.filter(entry => entry.reason).map(entry => entry.reason), wanted === 30 ? [] : ['no-validator'], String(tag));
    ranges.push(JSON.stringify(source.ranges));
    page.close();
  }
  assert.equal(new Set(ranges).size, 1, 'the same requests in every case');
});

test('two copies of the same length are never mixed, whether they are unnamed or named differently', async t => {
  // As reported: the group's first picture from one copy, the next from the other.
  const film = movie({gops:3, gop:24}), other = movie({gops:3, gop:24, sample:(item, r) => picture(item.number + 100, item.key ? 5 : 1, film.samples[item.index].bytes.length - 4, r)});
  assert.equal(other.file.length, film.file.length);
  const cut = film.samples[25].offset, body = n => n % 2 ? film.file : other.file;
  for (const tag of [null, n => `"copy-${n % 2}"`]) {
    const {page, address, arm} = await opened(t, film, {options:{origin:{tag, body}}}), session = arm();
    // Playback itself behaves as before: it accepts unnamed copies and
    // refuses a name that changed.
    const parts = await Promise.all([`0-${cut - 1}`].map(range => read(address, range).catch(() => null)));
    const rest = await read(address, `${cut}-`).catch(() => null);
    if (tag === null) assert.ok(parts[0] && rest);
    for (const number of [24, 26, 30, 50]) assert.equal(await page.ask(session, frameTime(number)), 'null', String(number));
    page.close();
  }
  // The name changes with the connection that replaces a broken one.
  const {page, address, arm} = await opened(t, film, {options:{origin:{tag:n => n < 3 ? '"one"' : '"two"', breakAt:film.samples[40].offset}}}), session = arm();
  assert.equal(await read(address, '0-').catch(() => 'refused'), 'refused');
  assert.equal(await page.ask(session, frameTime(10)), 'null');
});

// ---- one resource: a tag counts only at the address that gave it

// The same tag and length, and halves that would make up one group. Two
// answers give different files, so any mix of them is a wrong picture.
const twoFiles = () => {
  const film = movie({gops:3, gop:24}), other = movie({gops:3, gop:24, sample:(item, r) => picture(item.number + 100, item.key ? 5 : 1, film.samples[item.index].bytes.length - 4, r)});
  assert.equal(other.file.length, film.file.length);
  assert.ok(other.file.subarray(0, film.header).equals(film.file.subarray(0, film.header)));
  return {film, other};
};

test('halves of a group from two addresses with one tag and length are never joined', async t => {
  const {film, other} = twoFiles(), cut = film.samples[30].offset;
  // As reported; another query; another case; another host name; a fragment.
  const port = {};
  for (const [name, address] of [['path', n => n < 2 ? '/a' : '/b'], ['query', n => `/media?token=${Math.min(n, 2)}`], ['case', n => n < 2 ? '/media' : '/Media'], ['order', n => n < 2 ? '/media?a=1&b=2' : '/media?b=2&a=1'],
    ['host', n => n < 2 ? '/media' : `http://localhost:${port.number}/media`]]) {
    const {page, address:relay, arm, source, service} = await opened(t, film, {options:{origin:{tag:'"same"', address, body:n => n < 3 ? film.file : other.file}}});
    port.number = +new URL(source.url).port;
    // The redirect is remembered for some seconds. The third range comes from
    // elsewhere once that is over.
    const real = Date.now, session = arm();
    try {
      assert.ok((await read(relay, `0-${film.samples[10].offset - 1}`)).length);
      await read(relay, `${film.samples[10].offset}-${cut - 1}`);
      assert.equal(await page.ask(session, frameTime(5)), 5, name + ': one address so far');
      Date.now = () => real() + 13000;
      // Playback takes it, as ever.
      assert.ok((await read(relay, `${cut}-`)).equals(other.file.subarray(cut)), name);
    } finally { Date.now = real; }
    for (const number of [5, 24, 29, 31, 40, 60]) assert.equal(await page.ask(session, frameTime(number)), 'null', name + ' ' + number);
    assert.equal(service.log.filter(entry => entry.reason === 'resource').length, 1);
    // No later arm of this relay is taken, even if the first address returns.
    const ranges = source.ranges.length, refused = service.call('frames', {relay, subscribe:true});
    assert.deepEqual(refused.replies, [{returnValue:false, errorText:'Frames unavailable', reason:'no-validator',
      proof:{basis:'none', tag:'strong', index:'fresh', resource:'address', answer:'short-index'}}]);
    assert.equal(source.ranges.length, ranges);
    page.close();
  }
});

test('prepared ranges, retries and reads by the app count as well, before a byte of them is used', async t => {
  const {film, other} = twoFiles();
  const states = async (probe, act, options) => {
    const ends = [], source = await origin(t, film, {tag:'"same"', ...options}), relay = await openRelay(source.url, 'video/mp4', null, 'Velvo', {fastStart:true, ...probe});
    t.after(() => relay.close());
    const watch = () => relay.watch(given => createFrameCapture({...given, onEnd(reason) { ends.push(reason); }})), capture = watch();
    await act({relay, source, capture});
    return {ends, relay, source, capture, watch};
  };
  // The remembered redirect is refused, and the fresh one leads elsewhere.
  const real = Date.now;
  const prepared = await states({warmSeconds:0}, async ({relay, source}) => {
    Date.now = () => real() + 13000;
    try { await read(relay.url, `0-${film.header - 1}`); await until(() => source.ranges.length > 1, 'the prepared range'); await settle(); } finally { Date.now = real; }
  }, {address:n => n < 1 ? '/a' : '/b', body:n => n < 2 ? film.file : other.file});
  assert.deepEqual(prepared.ends, ['resource'], 'before playback read any of it');
  assert.equal(prepared.watch(), null);
  assert.deepEqual(prepared.ends, ['resource', 'no-validator']);
  assert.equal((await read(prepared.relay.url, `${film.header}-`)).length, film.file.length - film.header);
  // After a break the next connection is redirected elsewhere: the new arm
  // that began in between ends too.
  const breakAt = film.samples[40].offset + 9;
  const broken = await states({}, async ({relay, source}) => {
    assert.ok((await read(relay.url, '0-')).length === film.file.length);
    assert.ok(source.asked.includes('/b'));
  }, {breakAt, address:n => n < 2 ? '/a' : '/b', always:false});
  assert.deepEqual(broken.ends, ['reset']);
  const later = [];
  broken.relay.watch(given => { later.push(given.single); return null; });
  assert.deepEqual(later, [false]);
  // A read by the app is not playback, but may fill the index both share.
  const long = movie({gops:4, gop:24, pad:300000}), shared = await origin(t, long, {tag:'"same"', address:n => n < 1 ? '/a' : '/b'});
  const relay = await openRelay(shared.url, 'video/mp4', null, 'Velvo', {fastStart:true}), ends = [];
  t.after(() => relay.close());
  relay.watch(given => createFrameCapture({...given, onEnd(reason) { ends.push(reason); }}));
  Date.now = () => real() + 13000;
  try { await read(relay.url, '200000-200100', {Origin:'null'}); } finally { Date.now = real; }
  assert.deepEqual(ends, ['resource']);
  // Speech capture and any other watcher without a reset stays as it was.
  const plain = await origin(t, film, {tag:'"same"', address:n => `/m?${n}`}), other2 = await openRelay(plain.url, 'video/mp4', null, 'Velvo', {fastStart:true});
  t.after(() => other2.close());
  let seen = 0, stopped = 0;
  other2.watch(() => ({observe(from, bytes) { seen += bytes.length; }, stop() { stopped++; }}));
  Date.now = () => real() + 13000;
  try { await read(other2.url, `0-${film.header - 1}`); await read(other2.url, `${film.header}-`); await read(other2.url, `${film.header}-`); } finally { Date.now = real; }
  assert.equal(seen, film.file.length * 2 - film.header);
  assert.equal(stopped, 0);
  assert.ok(new Set(plain.asked).size > 1);
});

test('a signed address that changes with every redirect costs the pictures, never the playback', async t => {
  const film = movie({gops:4, gop:24}), ranges = [];
  for (const address of [() => '/media?id=1', n => `/media?id=1&token=${n}`]) {
    const {page, address:relay, arm, source} = await opened(t, film, {options:{origin:{address}}}), session = arm(), real = Date.now;
    await read(relay, `0-${film.samples[30].offset - 1}`);
    assert.equal(await page.ask(session, frameTime(20)), 20, 'the first address alone is fine');
    Date.now = () => real() + 13000;
    try { assert.ok((await read(relay, `${film.samples[30].offset}-`)).equals(film.file.subarray(film.samples[30].offset))); } finally { Date.now = real; }
    assert.equal(await page.ask(session, frameTime(60)), ranges.length ? 'null' : 60);
    ranges.push(source.ranges);
    page.close();
  }
  assert.deepEqual(ranges[0], ranges[1], 'the same requests');
});

test('a remembered index is used for pictures only as far as this opening read it again', async t => {
  const {startupIndex} = require('../service/mp4-startup');
  // Another file under the same address, tag, date and length, whose index
  // differs only beyond the first 64 KiB, where the tables are.
  const own = movie({gops:4, gop:24, movieBoxes:[]}), front = [box('udta', Buffer.alloc(1100000))]; // so long that it takes the one place in memory
  const [film, other] = [50, 100].map(off => movie({gops:4, gop:24, trackBoxes:front, delay:STEP * 2, durations:i => i % 2 ? STEP - off : STEP + off}));
  assert.ok(own.header < 65536 && film.header > 65536);
  assert.equal(film.file.length, other.file.length);
  assert.ok(film.file.subarray(0, 65536).equals(other.file.subarray(0, 65536)) && !film.file.subarray(0, film.header).equals(other.file.subarray(0, other.header)));
  let current = film;
  const source = await origin(t, film, {tag:'"same"', body:() => current.file}), hits = [], captures = [];
  for (const next of [film, other]) {
    current = next;
    const relay = await openRelay(source.url, 'video/mp4', null, 'Velvo', {fastStart:true}), ends = [];
    t.after(() => relay.close());
    hits.push([relay.cacheHit, relay.partialCacheHit]);
    captures.push([!!relay.watch(given => createFrameCapture({...given, onEnd(reason) { ends.push(reason); }})), ends]);
    await read(relay.url, '0-');
  }
  assert.deepEqual(hits, [[false, false], [true, false]], 'playback uses it as before');
  assert.deepEqual(captures, [[true, []], [false, ['no-validator']]]);
  // The place of the media data of a short index was read again as well. The
  // long one has to leave the memory first.
  assert.equal(startupIndex(new URL(source.url), {total:1, response:{headers:{}}}, Buffer.alloc(0)), null);
  const media = {total:own.file.length, etag:'"a"', response:{headers:{}}}, prefix = Buffer.from(own.file.subarray(0, Math.min(65536, own.file.length)));
  const first = startupIndex(new URL('http://127.0.0.1/place'), media, prefix), again = startupIndex(new URL('http://127.0.0.1/place'), media, Buffer.from(prefix));
  assert.deepEqual([again.hit, again.mediaData], [true, first.mediaData]);
  const moved = Buffer.from(prefix);
  moved.writeUInt32BE(moved.readUInt32BE(own.header + 16) - 8, own.header + 16);
  const changed = startupIndex(new URL('http://127.0.0.1/place'), media, moved);
  assert.deepEqual([changed.hit, changed.mediaData.end], [false, first.mediaData.end - 8]);
});

// ---- the last word of the service

test('a picture that is ready is given only after the service confirmed it, whatever it has not said yet', async t => {
  const film = movie({gops:3, gop:24}), large = movie({gops:3, gop:24, sizes:[700000, 60000]});
  // As reported: the relay closes once the JPEG is encoded, and the notice of
  // the subscription is late. The same with a break, a newer arm or relay, and
  // with a reply that is late, missing or no confirmation of this question.
  for (const action of ['nothing', 'close', 'break', 'newer arm', 'newer relay', 'late reply', 'no reply', 'wrong id', 'refused', 'nonsense']) {
    let confirms = 0, release, page, own, address;
    const ended = [], gate = new Promise(resolve => { release = resolve; }), service = loadService(), used = action === 'break' ? large : film;
    const source = await origin(t, used, action === 'break' ? {breakAt:used.samples[60].offset, hold:gate} : {}), others = [];
    const fault = (request, deliver) => {
      if (request.method === 'frames') {   // the end of the subscription takes 100 ms
        request.call = service.call('frames', request.payload, reply => { if (reply.event === 'end') ended.push(reply.reason); setTimeout(deliver, reply.event === 'end' ? 100 : 0, reply); });
        return true;
      }
      if (request.method !== 'frame' || !request.payload.confirm) return false;
      confirms++;
      assert.equal(page.encoded.length, 1, 'the JPEG is made by now');
      const answer = change => deliver({...service.call('frame', request.payload).replies[0], ...change});
      if (action === 'close') own.cancel();
      if (action === 'newer arm') others.push(service.call('frames', {relay:address, subscribe:true}));
      if (action === 'newer relay') others.push(service.call('open', {url:source.url, container:'mp4', fastStart:true, subscribe:true}));
      if (action === 'break') { release(); until(() => ended.length, 'the break').then(() => answer()); }
      else if (action === 'late reply') setTimeout(answer, 60);
      else if (action === 'wrong id') answer({id:request.payload.id + 1});
      else if (action === 'refused') deliver({returnValue:false});
      else if (action === 'nonsense') deliver({returnValue:true, status:'hit', id:request.payload.id});
      else if (action !== 'no reply') answer();
      return true;
    };
    page = client(service, {fault});
    own = service.call('open', {url:source.url, container:'mp4', fastStart:true, subscribe:true}); // the page does not learn when it closes
    await own.done;
    address = own.replies[0].url;
    const session = page.App.relayFrame.arm(address, () => true), reading = read(address, '0-').catch(() => null);
    if (action === 'break') await sleep(100); else await reading;
    const asked = page.ask(session, frameTime(30), undefined, 3000);
    await until(() => confirms, 'the confirmation');
    if (action === 'no reply') { await settle(); page.elapse(3000); }
    assert.equal(await asked, action === 'nothing' || action === 'late reply' ? 30 : 'null', action);
    assert.equal(ended.length, ['close', 'break', 'newer arm', 'newer relay'].includes(action) ? 1 : 0, action);
    assert.equal(confirms, 1);
    assert.ok(page.encoded.every(bytes => bytes.every(byte => byte === 0)), action + ': wiped');
    assert.equal(page.frames.open, 0);
    session.stop();
    for (const call of others) { await call.done; call.cancel(); }
    own.cancel();
    await reading;
  }
});

test('while the confirmation is out, all that ends a question ends it, and its reply changes nothing', async t => {
  const film = movie({gops:3, gop:24});
  for (const action of ['stop', 'cancel', 'moved', 'profile', 'newer', 'rearm', 'end', 'deadline']) {
    let held = null, subscription = null, still = true;
    const log = [], fault = (request, deliver) => {
      if (request.method === 'frames' && !subscription) subscription = deliver;
      if (request.method !== 'frame' || !request.payload.confirm || held) return false;
      held = {request, deliver};
      return true;
    };
    const {page, address, arm, service} = await opened(t, film, {options:{fault}}), session = arm();
    await read(address, '0-');
    const cancel = session.capture(frameTime(30), () => still, result => { log.push(result ? page.numberIn(result.jpeg) : null); if (result) result.dispose(); });
    await until(() => held, 'the confirmation');
    assert.ok(page.encoded[0].some(Boolean) && !log.length, 'the picture waits');
    const yes = service.call('frame', held.request.payload).replies[0];
    assert.equal(yes.status, 'confirmed');
    if (action === 'stop') session.stop();
    if (action === 'cancel') cancel();
    if (action === 'moved') still = false;
    if (action === 'profile') page.App.profileId = 'p2';
    if (action === 'newer') session.capture(frameTime(40), () => true, result => { log.push(result ? page.numberIn(result.jpeg) : 'second null'); if (result) result.dispose(); });
    if (action === 'rearm') { session.stop(); arm(); }
    if (action === 'end') subscription({returnValue:true, event:'end', reason:'stopped'});
    if (action === 'deadline') page.elapse(8000);
    held.request.options.onSuccess(yes);     // even past a bus that forgot the cancel
    await sleep(60);
    assert.deepEqual(log.sort(), {newer:[40, null], end:[null], deadline:[null]}[action] || [], action);
    assert.ok(page.encoded.every(bytes => bytes.every(byte => byte === 0)), action + ': wiped');
    page.close();
  }
});

// Where one answer is the proof, a second one ends it. Who wins is decided by the
// service, in one step. What two processes cannot decide is the last case: the
// yes was given, and what came after it is not known here yet.
test('a second answer and the confirmation: the service decides which came first, and a yes counts only for a second', async t => {
  const film = movie({gops:8, gop:24, pad:96000});
  for (const [action, wanted] of [['before the question reaches the service', 'null'], ['after the yes, and the end is known first', 'null'], ['after the yes, which is known first', 100], ['after the yes, which takes too long', 'null'],
    ['after the yes, late, while the timer is late as well', 'null'], ['after the yes, just in time', 100], ['after the yes, by a clock that goes back', 'null'], ['after the yes, without a clock', 'null']]) {
    let held = null, notice = null;
    const {page, address, arm, service} = await opened(t, film, {options:{origin:{tag:null}, fault(request, deliver) {
      if (request.method === 'frames') { request.call = service.call('frames', request.payload, reply => { if (reply.event === 'end') notice = () => deliver(reply); else setImmediate(deliver, reply); }); return true; }
      if (request.method !== 'frame' || !request.payload.confirm) return false;
      held = {payload:request.payload, deliver};
      return true;
    }}}), session = arm(), ask = () => service.call('frame', held.payload).replies[0];
    await read(address, '0-');
    await settle();
    const asked = page.ask(session, frameTime(100), undefined, 3000);
    await until(() => held, 'the confirmation');
    const yes = /^after/.test(action) ? ask() : null;
    if (yes) assert.equal(yes.status, 'confirmed');
    await read(address, `${film.samples[60].offset}-${film.samples[60].offset + 9}`);
    await until(() => notice, 'the end');
    assert.deepEqual([ask().status, ask().reason], ['miss', 'stale'], 'never a yes after that');
    if (action.endsWith('the end is known first')) notice();
    if (action.endsWith('too long')) page.elapse(1000);
    // The page stood still: its timer has not fired, and the reply comes first.
    if (action.endsWith('late as well')) page.ahead = 1001;
    if (action.endsWith('in time')) page.ahead = 500;
    if (action.endsWith('goes back')) page.ahead = -5000;
    if (action.endsWith('without a clock')) page.window.performance = undefined;
    held.deliver(yes || ask());
    assert.equal(await asked, wanted, action);
    notice();
    await settle();
    assert.ok(page.encoded.every(bytes => bytes.every(byte => byte === 0)), action + ': wiped');
    page.close();
  }
});

test('an answer runs out after 10 s by a clock that no one sets, also if the timer is late', async t => {
  const film = movie({gops:3, gop:24, sizes:[700000, 60000]}), real = {time:process.hrtime, timer:globalThis.setTimeout, date:Date.now}, timers = [];
  let ahead = 0;
  t.mock.method(process, 'hrtime', () => { const [seconds, nanos] = real.time(), at = seconds * 1000 + nanos / 1e6 + ahead; return [Math.floor(at / 1000), at % 1000 * 1e6]; });
  // The timer of an answer never fires by itself here.
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...rest) => { if (ms !== 10000) return real.timer(fn, ms, ...rest); timers.push(fn); return {unref() {}}; });
  const {address, service} = await opened(t, film);
  const call = service.call('frames', {relay:address, subscribe:true}), {arm} = call.replies[0], ask = payload => service.call('frame', {arm, id:1, ...payload}).replies[0];
  await read(address, '0-');
  await settle();
  const {parts} = ask({seconds:frameTime(30)}), wait = ms => { ahead += ms; }, said = reply => reply.reason || reply.status;
  assert.ok(parts > 2);
  const collect = () => { assert.equal(said(ask({seconds:frameTime(30)})), 'hit'); for (let part = 1; part < parts; part++) assert.equal(said(ask({part})), 'hit'); };
  // In time.
  collect(); wait(9900);
  assert.equal(said(ask({confirm:true})), 'confirmed');
  // Late, for the confirmation and for each part.
  collect(); wait(10001);
  assert.equal(said(ask({confirm:true})), 'stale');
  for (let part = 1; part < parts; part++) {
    ask({seconds:frameTime(30)});
    for (let i = 1; i < part; i++) assert.equal(said(ask({part:i})), 'hit');
    wait(10001);
    const late = ask({part});
    assert.deepEqual([late.status, late.reason, 'data' in late], ['miss', 'stale', false], 'part ' + part);
    assert.equal(said(ask({part})), 'stale');
  }
  // Every part in time does not make the whole any longer.
  ask({seconds:frameTime(30)}); wait(6000);
  assert.equal(said(ask({part:1})), 'hit'); wait(6000);
  assert.equal(said(ask({part:2})), 'stale');
  // It is let go then, and does not come back with the clock.
  collect(); wait(10001);
  assert.equal(said(ask({id:2, confirm:true})), 'stale');
  wait(-10001);
  assert.equal(said(ask({confirm:true})), 'stale');
  // A clock that went back tells nothing.
  collect(); wait(-5000);
  assert.equal(said(ask({confirm:true})), 'stale');
  // The time of day may change as it likes.
  for (const change of [-1e9, 1e9]) {
    collect();
    Date.now = () => real.date() + change;
    try { assert.equal(said(ask({confirm:true})), 'confirmed'); } finally { Date.now = real.date; }
  }
  // The timer does as before, and one of an earlier answer touches no later one.
  collect(); const own = timers.at(-1);
  timers.slice(0, -1).forEach(fire => fire());
  own();
  assert.equal(said(ask({confirm:true})), 'stale');
  collect(); own();
  assert.equal(said(ask({confirm:true})), 'confirmed');
  call.cancel();
});

test('the service confirms the newest question of the current arm, once, when all of it was collected', async t => {
  const film = movie({gops:2, gop:24, sizes:[700000, 60000]}), {service, address} = await opened(t, film), arm = rawArm(service, address);
  await read(address, '0-');
  const ask = payload => { const {status, reason, data, returnValue, ...rest} = arm.ask(payload); assert.ok(data === undefined || status === 'hit'); return status + (reason ? ' ' + reason : ''); };
  const parts = arm.ask({seconds:frameTime(30)}).parts, collect = (id = 1) => { assert.equal(ask({id, seconds:frameTime(30)}), 'hit'); for (let part = 1; part < parts; part++) assert.equal(ask({id, part}), 'hit'); };
  assert.ok(parts > 2);
  assert.equal(ask({confirm:true}), 'miss stale', 'not all of it was collected');
  assert.equal(ask({part:1}), 'miss stale', 'and that ended it');
  collect();
  assert.equal(ask({confirm:true}), 'confirmed');
  assert.equal(ask({confirm:true}), 'miss stale', 'once');
  for (const payload of [{part:parts}, {part:0}, {drop:true}, {}, {confirm:'yes'}, {confirm:1}]) { collect(); assert.match(ask(payload), /^miss/); assert.equal(ask({confirm:true}), 'miss stale', JSON.stringify(payload)); }
  collect(); assert.equal(ask({id:2, confirm:true}), 'miss stale', 'another question'); assert.equal(ask({confirm:true}), 'confirmed', 'does not touch this one');
  collect(); collect(2); assert.equal(ask({confirm:true}), 'miss stale', 'a newer one took its place'); assert.equal(ask({id:2, confirm:true}), 'confirmed');
  collect(); ask({id:3, seconds:1e5}); assert.equal(ask({confirm:true}), 'miss stale', 'also one that found nothing');
  collect();
  assert.equal(service.call('frame', {arm:'0'.repeat(32), id:1, confirm:true}).replies[0].reason, 'stale');
  assert.equal(service.call('frame', {id:1, confirm:true}).replies[0].reason, 'stale');
  assert.equal(service.call('frame', {id:1, confirm:true}, undefined, 'com.example.app').replies[0].returnValue, false);
  const newer = rawArm(service, address);
  assert.equal(ask({confirm:true}), 'miss stale');
  assert.equal(newer.ask({confirm:true}).reason, 'stale');
  newer.cancel();
  assert.equal(newer.ask({confirm:true}).reason, 'stale');
});

// ---- the JPEG

test('the JPEG keeps its shape within 320 by 180 and is refused when it is too large, by either size', async t => {
  const cases = [[{size:71680}, 30], [{size:71681}, 'null'], [{size:71680, length:71681}, 'null'], [{size:12, length:200000}, 'null'], [{size:200000}, 'null'], [{size:71681, length:12}, 'null'], [{length:3}, 'null'], [{cut:true}, 'null'], [{type:'image/png'}, 'null']];
  const film = movie({gops:2, gop:24});
  for (const [jpeg, wanted] of cases) {
    const {page, address, arm} = await opened(t, film, {options:{decoder:{jpeg}}}), session = arm();
    await read(address, '0-');
    assert.equal(await page.ask(session, frameTime(30)), wanted, JSON.stringify(jpeg));
    assert.ok(page.encoded.every(bytes => bytes.every(byte => byte === 0)));
    page.close();
  }
  assert.ok('data:image/jpeg;base64,'.length + Buffer.alloc(71680).toString('base64').length <= 98304);
  const wide = await opened(t, movie({gops:2, gop:24, record:ENCODED['x264 scope'][3]}), {options:{decoder:{width:1920, height:800}}}), session = wide.arm();
  await read(wide.address, '0-');
  const result = await new Promise(resolve => session.capture(frameTime(30), () => true, resolve));
  assert.deepEqual([result.width, result.height, result.jpeg.length], [320, 133, 12]);
  result.dispose();
});

test('only the app, for the open relay, with its own arm gets anything', async t => {
  const film = movie({gops:2, gop:24}), {service, address, page, arm} = await opened(t, film);
  await read(address, '0-');
  const denied = (method, payload, sender) => { const {replies} = service.call(method, payload, undefined, sender); assert.equal(replies.length, 1); assert.equal(replies[0].returnValue, false); assert.ok(!('data' in replies[0])); };
  const other = address.replace(/.$/, last => last === '0' ? '1' : '0');
  for (const sender of [undefined, '', 'com.example.app', APP + '.stream', APP + 'x']) if (sender !== undefined) { denied('frames', {relay:address, subscribe:true}, sender); denied('frame', {arm:'x', id:1, seconds:1}, sender); }
  denied('frames', {relay:address}); denied('frames', {relay:other, subscribe:true}); denied('frames', {subscribe:true}); denied('frames', {relay:{}, subscribe:true});
  const status = payload => { const {replies} = service.call('frame', payload); assert.equal(replies.length, 1); assert.ok(!('data' in replies[0]) || replies[0].status === 'hit'); return replies[0].status + ' ' + (replies[0].reason || ''); };
  assert.equal(status({arm:'0'.repeat(32), id:1, seconds:1}), 'miss stale');
  const armed = service.call('frames', {relay:address, subscribe:true}), id = armed.replies[0].arm;
  assert.match(id, /^[a-f0-9]{32}$/);
  assert.equal(status({arm:id, id:1, seconds:1}), 'hit ');
  for (const [payload, wanted] of [[{id:2, seconds:1}, 'miss stale'], [{arm:id, id:0, seconds:1}, 'miss stale'], [{arm:id, id:3, part:1}, 'miss stale'], [{arm:id, id:4}, 'miss stale'], [{arm:id, id:5, seconds:'1'}, 'miss range'],
    [{arm:id, id:5, seconds:-1}, 'miss range'], [{arm:id, id:5, seconds:1e9}, 'miss range'], [{arm:id, id:5, seconds:null}, 'miss range'], [{arm:id, id:5, start:0, end:10}, 'miss stale']]) assert.equal(status(payload), wanted, JSON.stringify(payload));
  // The newest arm takes over; the end of the old one changes nothing.
  const second = service.call('frames', {relay:address, subscribe:true});
  assert.deepEqual(armed.replies.slice(1), [{returnValue:true, event:'end', reason:'stopped'}]);
  assert.equal(status({arm:id, id:6, seconds:1}), 'miss stale');
  await settle();
  await read(address, '0-');
  armed.cancel();
  assert.equal(status({arm:second.replies[0].arm, id:1, seconds:1}), 'hit ');
  second.cancel();
  assert.equal(status({arm:second.replies[0].arm, id:2, seconds:1}), 'miss stale');
  // Another relay: its predecessor's arm ends with it.
  const session = arm();
  await until(() => service.log.filter(entry => entry.method === 'frames').length >= 11, 'the arm');
  const next = await origin(t, film), replacing = service.call('open', {url:next.url, container:'mp4', fastStart:true, subscribe:true});
  await replacing.done;
  assert.equal(await page.ask(session, 1), 'null');
  denied('frames', {relay:address, subscribe:true});
  replacing.cancel();
});

test('an answer larger than one message is collected part by part and let go when it is not', async t => {
  const film = movie({gops:2, gop:24, sizes:[700000, 60000]}), {service, address, page, arm} = await opened(t, film);
  await read(address, '0-');
  assert.equal(await page.ask(arm(), frameTime(30)), 30);
  const sent = page.requests.filter(request => request.method === 'frame').map(request => request.payload), last = sent.pop(), parts = sent.map(payload => payload.part);
  assert.deepEqual([last.confirm, last.id, last.arm, 'part' in last], [true, sent[0].id, sent[0].arm, false], 'and then asked about once more');
  assert.ok(parts.length > 3);
  assert.deepEqual(parts, [undefined, ...Array.from({length:parts.length - 1}, (_, i) => i + 1)]);
  const armed = service.call('frames', {relay:address, subscribe:true}), id = armed.replies[0].arm, ask = payload => service.call('frame', {arm:id, id:1, ...payload}).replies[0];
  await settle();
  await read(address, '0-');
  assert.equal(ask({seconds:frameTime(30)}).parts, parts.length);
  assert.equal(ask({part:2}).reason, 'stale', 'only the next one');
  assert.equal(ask({part:1}).reason, 'stale', 'and a wrong one ends it');
  ask({seconds:frameTime(30)});
  assert.equal(ask({part:1}).status, 'hit');
  assert.equal(ask({drop:true}).reason, 'dropped');
  assert.equal(ask({part:2}).reason, 'stale');
  ask({seconds:frameTime(30)});
  assert.equal(service.call('frame', {arm:id, id:2, seconds:0.1}).replies[0].status, 'hit');
  assert.equal(ask({part:1}).reason, 'stale', 'a new question replaces it');
  armed.cancel();
});

test('what nobody collects or claims is let go', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const session = require('../service/frame-session'), film = movie({gops:2, gop:24, sizes:[700000, 60000]}), captures = [];
  const header = film.file.subarray(0, film.header), relay = {watch(create) {
    const one = create({container:'mp4', single:true, total:film.file.length, held:() => [], index:() => ({state:'whole', bytes:header, mediaData:null}), detach() {}});
    captures.push({one});
    return one;
  }};
  const own = {relay}, replies = [], message = token => ({uniqueToken:token, respond(reply) { replies.push(reply); }});
  session.attach(own);
  assert.equal(captures[0].one.stats().active, true);
  t.mock.timers.tick(14999); assert.equal(captures[0].one.stats().active, true);
  t.mock.timers.tick(2); assert.equal(captures[0].one.stats().active, false, 'no arm came');
  session.arm(own, message('1'));
  assert.equal(replies.length, 1);
  assert.equal(replies[0].event, 'armed');
  await settle();
  const {one} = captures[1];
  one.observe(film.header, film.file.subarray(film.header));
  await settle();
  t.mock.timers.tick(60000);
  assert.equal(one.stats().active, true, 'a claimed one stays');
  const ask = payload => { session.frame(own, {payload:{arm:replies[0].arm, id:1, ...payload}, respond(reply) { replies.push(reply); }}); return replies[replies.length - 1]; };
  assert.equal(ask({seconds:frameTime(30)}).status, 'hit');
  t.mock.timers.tick(10001);
  assert.equal(ask({part:1}).reason, 'stale', 'the answer expired');
  session.disarm(own, 'another'); assert.equal(one.stats().active, true);
  const before = replies.length;
  session.disarm(own, '1'); assert.equal(one.stats().active, false);
  assert.equal(replies.length, before, 'the one who canceled is not told');
});

test('stopping before the arm is answered, and an old stop next to a fresh arm', async t => {
  const film = movie({gops:3, gop:24}), {page, address, arm, service} = await opened(t, film);
  const hasty = arm();
  hasty.stop(); hasty.stop();
  await settle();
  assert.equal(await page.ask(hasty, 1, undefined, 60), 'silence');
  const old = arm(), fresh = arm();
  const asked = page.ask(old, 1);           // the service ends the old arm for the new one
  assert.equal(await asked, 'null');
  await read(address, '0-');
  old.stop();
  await settle();
  assert.equal(await page.ask(fresh, frameTime(30)), 30);
  const pending = page.ask(fresh, frameTime(31), undefined, 100);
  fresh.stop();
  assert.equal(await pending, 'silence');
  await settle();
  const {replies} = service.call('frames', {relay:address, subscribe:true});
  assert.equal(replies[0].event, 'armed', 'the place is free');
});

test('a session that follows another is announced first, and the one before is let go once that is answered', async t => {
  const film = movie({gops:3, gop:24}), service = loadService(), source = await origin(t, film), held = [];
  const page = client(service, {fault:(request, deliver) => { if (request.method !== 'frames') return false; held.push({request, deliver}); return true; }});
  const address = await new Promise(resolve => { page.close = page.App.openVodRelay(source.url, 'mp4', resolve, true, undefined, null, true); });
  t.after(() => page.close());
  const arm = (before, current = () => true, end) => page.App.relayFrame.arm(address, current, end, before), armed = i => held[i].deliver({returnValue:true, event:'armed', arm:String(i).repeat(32)}), canceled = () => held.map(item => item.request.canceled);
  const one = arm(null);
  armed(0);
  // Two seeks before anything is answered.
  const two = arm(one), three = arm(two);
  assert.equal(await page.ask(one, 1), 'silence', 'stopped at once');
  assert.deepEqual(canceled(), [false, false, false]);
  armed(2);
  assert.deepEqual(canceled(), [true, true, false]);
  // Stopped before an answer: with it all before.
  const four = arm(three), five = arm(four);
  five.stop();
  assert.deepEqual(canceled(), [true, true, true, true, true]);
  // A break: the caller arms again from the notice, and that comes first too.
  let next = null;
  const six = arm(null, () => true, reason => { assert.equal(reason, 'reset'); next = arm(six); });
  armed(5);
  held[5].deliver({returnValue:true, event:'end', reason:'reset'});
  assert.deepEqual(canceled().slice(5), [false, false]);
  armed(6);
  assert.deepEqual(canceled().slice(5), [true, false]);
  // If the caller does not go on, or may not, the end is told at once.
  let seen = null;
  const seven = arm(next, () => true, reason => { seen = canceled().slice(5); throw new Error(String(reason)); });
  armed(7);
  assert.throws(() => held[7].deliver({returnValue:true, event:'end', reason:'reset'}));
  assert.deepEqual([seen, canceled().slice(5)], [[true, true, false], [true, true, true]]);
  const eight = arm(seven);
  assert.equal(arm(eight, () => false), null);
  assert.ok(canceled().every(Boolean));
  // No answer at all.
  const nine = arm(null), ten = arm(nine);
  page.elapse(4000);
  assert.ok(canceled().every(Boolean));
  ten.stop();
  assert.equal(page.waiting(), 0);
});

test('one question at a time: the newest counts, a canceled or outdated one stays silent', async t => {
  const film = movie({gops:3, gop:24}), {page, address, arm} = await opened(t, film), session = arm();
  await read(address, '0-');
  const log = [], note = name => result => { log.push([name, result ? result.jpeg[3] : null]); if (result) result.dispose(); };
  const always = () => true;
  session.capture(frameTime(5), always, note('first'));
  const cancel = session.capture(frameTime(6), always, note('canceled'));
  cancel(); cancel();
  const late = session.capture(frameTime(7), always, note('replaced and canceled'));
  session.capture(frameTime(8), () => false, note('moved'));
  late();
  session.capture(NaN, always, note('no time'));
  let still = true;
  session.capture(frameTime(9), () => { throw new Error('gone'); }, note('broken guard'));
  session.capture(frameTime(10), always, note('last'));
  await sleep(150);
  // Each once. Which of them is told first is not promised.
  assert.deepEqual(log.sort(), [['first', null], ['last', 10], ['no time', null]]);
  // The guard is asked at every step, and again at the very end.
  let looks = 0;
  assert.equal(await page.ask(session, frameTime(11), () => { looks++; return true; }), 11);
  const last = looks;
  assert.ok(last > 3);
  looks = 0;
  assert.equal(await page.ask(session, frameTime(11), () => ++looks < last, 150), 'silence');
  const moved = page.ask(session, frameTime(12), () => still, 150);
  still = false;                            // the question is out, its answer finds the player elsewhere
  assert.equal(await moved, 'silence');
  assert.equal(await page.ask(session, frameTime(13)), 13, 'the session goes on');
  assert.equal(page.frames.open, 0);
});

test('another account, profile or load ends the session for good', async t => {
  const film = movie({gops:3, gop:24});
  for (const change of [page => { page.App.creds = {}; }, page => { page.App.profileId = 'p2'; }, (page, own) => { own.current = false; }, (page, own) => { own.thrown = true; }]) {
    const {page, address, arm, service} = await opened(t, film), own = {current:true};
    const session = arm(() => { if (own.thrown) throw new Error('gone'); return own.current; });
    await read(address, '0-');
    assert.equal(await page.ask(session, frameTime(30)), 30);
    const asked = page.ask(session, frameTime(31), undefined, 100);
    change(page, own);
    assert.equal(await asked, 'silence');
    own.current = true; own.thrown = false;
    assert.equal(await page.ask(session, frameTime(30), undefined, 60), 'silence', 'also when it looks right again');
    await settle();
    assert.equal(service.call('frame', {arm:'0'.repeat(32), id:1, seconds:1}).replies[0].reason, 'stale');
    page.close();
  }
  const {page, address, arm} = await opened(t, film);
  assert.equal(arm(() => false), null);
  assert.equal(page.App.relayFrame.arm(address), null);
  for (const source of [null, '', 'http://example.com/a', address + '/x', address.replace('127.0.0.1', '10.0.0.1')]) assert.equal(page.App.relayFrame.arm(source, () => true), null);
  assert.equal(page.requests.length, 1, 'nothing was sent');
});

test('window.__velvoFrames says in fixed words why there were pictures or none, for the last eight sessions', async t => {
  const film = movie({gops:8, gop:24, pad:96000}), {page, address, arm, service, source} = await opened(t, film, {options:{origin:{tag:null}}}), session = arm(), plain = value => JSON.parse(JSON.stringify(value));
  const last = () => plain(page.window.__velvoFrames.at(-1)), proof = {basis:'answer', tag:'absent', index:'fresh', resource:'same', answer:'one'};
  assert.equal(last().state, 'asked');
  await read(address, '0-');
  assert.equal(await page.ask(session, frameTime(100)), 100);
  for (const time of [frameTime(1e4), 100 / FPS - 0.0002, 100 / FPS - 0.0002]) assert.equal(await page.ask(session, time), 'null');
  assert.deepEqual(last(), {state:'armed', reason:null, proof, pictures:1, misses:{range:1, boundary:2}, work:null, offered:0});
  // Read again: that is a second answer.
  await read(address, `${film.samples[60].offset}-`);
  await settle();
  assert.equal(source.ranges.length, 2);
  assert.equal(await page.ask(session, frameTime(100)), 'null');
  assert.deepEqual([last().state, last().reason], ['ended', 'second-answer']);
  const refused = arm();
  await settle();
  assert.deepEqual(last(), {state:'refused', reason:'no-validator', proof:{...proof, basis:'none', answer:'second-answer'}, pictures:0, misses:{}, work:null, offered:0});
  refused.stop();
  for (let i = 0; i < 9; i++) { arm(); await settle(); }
  assert.equal(page.window.__velvoFrames.length, 8);
  assert.ok(!/127\.0|movie|media\?|[a-f0-9]{16}/.test(JSON.stringify(page.window.__velvoFrames)));
  // Whatever arrives, only words of that kind stay.
  const bad = {basis:'http://a.example/x?token=1', tag:'"secret"', index:7, resource:{a:1}, title:'x'}, work = {stage:'../x', limit:'budget', ageMs:5, calls:-1, cpuMs:1.5, maxMs:'7', kept:1e10, title:'x', setups:2};
  const answers = [{returnValue:false, reason:'A Title 2026', proof:bad, work}, {returnValue:true, event:'end', reason:'../x', proof:bad, work:'http://a.example/'}];
  const odd = await opened(t, film, {options:{fault:(request, deliver) => { if (request.method !== 'frames') return false; setImmediate(deliver, answers.shift()); return true; }}});
  odd.arm(); await settle(); odd.arm(); await settle();
  const none = {ageMs:5, calls:null, limited:null, slow:null, stepped:null, waited:null, deferred:null, setups:2, maxPending:null, kept:null, cpuMs:null, maxMs:null, setupMs:null, maxLagMs:null, lastMs:null, lastSteps:null, windowMs:null, extraMs:null};
  assert.deepEqual(plain(odd.page.window.__velvoFrames), [{state:'refused', reason:null, proof:{basis:null, tag:null, index:null, resource:null, answer:null}, pictures:0, misses:{}, work:{stage:null, limit:'budget', ...none}, offered:0},
    {state:'ended', reason:null, proof:null, pictures:0, misses:{}, work:null, offered:0}]);
  assert.ok(service.log.every(entry => entry.bytes < 400000));
});

test('an arm that only lets go of what was kept leaves no record', async t => {
  const film = movie({gops:3, gop:24}), {page, address, service} = await opened(t, film), {relayFrame} = page.App;
  const unwanted = relayFrame.arm(address, () => true, null, null, true);
  unwanted.stop();
  await settle();
  assert.equal(page.window.__velvoFrames, undefined);
  const [call] = page.requests.filter(request => request.method === 'frames');
  assert.ok(call.canceled && call.call, 'the service heard of it');
  await read(address, '0-');
  assert.equal(await page.ask(unwanted, frameTime(30)), 'silence');
  // Nothing was left of what was kept from the opening on.
  const session = relayFrame.arm(address, () => true);
  await settle();
  assert.equal(await page.ask(session, frameTime(30)), 'null');
  assert.deepEqual(JSON.parse(JSON.stringify(page.window.__velvoFrames)).map(({state, misses}) => [state, misses]), [['armed', {missing:1}]]);
  assert.ok(service.log.length);
});

test('silence from the service or the decoder ends in one null, and late replies are ignored', async t => {
  const film = movie({gops:2, gop:24}), held = [];
  const lost = name => request => { if (request.method !== name) return false; held.push(request); return true; };
  // The arm is never answered.
  let one = await opened(t, film, {options:{fault:lost('frames')}}), session = one.arm(), asked = one.page.ask(session, 1);
  await settle(); one.page.elapse(3999); await settle(); one.page.elapse(4000);
  assert.equal(await asked, 'null');
  assert.equal(held[0].canceled, true);
  assert.equal(await one.page.ask(session, 1), 'null', 'and at once from then on');
  // The question is never answered.
  held.length = 0;
  one = await opened(t, film, {options:{fault:lost('frame')}}); session = one.arm(); asked = one.page.ask(session, 1);
  await until(() => held.length, 'the question');
  one.page.elapse(3000);
  assert.equal(await asked, 'null');
  assert.deepEqual(held.map(request => request.payload.drop), [undefined, true], 'the service is told');
  // The decoder says nothing.
  one = await opened(t, film, {options:{decoder:{stall:true}}}); session = one.arm();
  await read(one.address, '0-');
  asked = one.page.ask(session, frameTime(5));
  await until(() => one.page.decoders.length && one.page.decoders[0].got.length === 6 || one.page.decoders.length && one.page.decoders[0].got.length >= 5, 'decoding');
  await settle(); one.page.elapse(8000);
  assert.equal(await asked, 'null');
  assert.equal(one.page.decoders[0].state, 'closed');
  // A refusal, or nonsense, is a null too.
  for (const reply of [{returnValue:false}, {returnValue:true}, {returnValue:true, status:'hit', id:1, part:0}, {returnValue:true, status:'hit', id:9, part:0},
    {returnValue:true, status:'hit', id:1, part:0, codec:'avc1.64001f', description:'AAAA', width:1280, height:720, sizes:[1e9], stamps:[0], target:0, seconds:0, bytes:1e9, parts:1, partBytes:262144, data:''}]) {
    one = await opened(t, film, {options:{fault(request, deliver) { if (request.method !== 'frame') return false; setImmediate(deliver, reply); return true; }}});
    assert.equal(await one.page.ask(one.arm(), 1), 'null');
  }
});

test('pictures are given only when the decoder returned all of them, in order and as declared', async t => {
  const film = movie({gops:2, gop:24});
  const cases = [{refuse:true}, {error:1}, {error:5}, {change:out => out.slice(1)}, {change:out => out.slice(0, -1)}, {change:out => out.reverse()}, {change:out => [...out, out[0]]},
    {change:out => { out[3].timestamp += 1; return out; }}, {change:() => []}, {width:1920}, {blob:null}];
  for (const decoder of cases) {
    const {page, address, arm} = await opened(t, film, {options:{decoder}}), session = arm();
    await read(address, '0-');
    assert.equal(await page.ask(session, frameTime(30)), 'null', JSON.stringify(decoder) + decoder.change);
    if (!decoder.change) assert.equal(page.frames.open, 0);
  }
  // Pictures that come after the question was dropped are closed as they arrive.
  const late = {late:true}, {page, address, arm} = await opened(t, film, {options:{decoder:late}}), session = arm();
  late.before = () => session.stop();
  await read(address, '0-');
  const asked = page.ask(session, frameTime(30), undefined, 120);
  assert.equal(await asked, 'silence');
  assert.ok(page.frames.made > 0 && page.frames.open === 0);
});

// ---- Matroska, the same way. What counts as a picture there is tested in
// relay-frame-mkv.test.cjs.

// The service's clock stands still, so that a busy computer does not end it.
const still = t => t.mock.method(process, 'hrtime', () => [0, 0]);
const matroska = (t, film, options) => still(t) && opened(t, film, options).then(all => { all.page.slack = 0.00051; return all; }); // whole milliseconds

test('Matroska: a paused picture comes from ordinary traffic, without a request or byte more', async t => {
  // The listing calls it an MP4. The service knows better.
  const film = mkv({gops:8, gop:24}), plain = await matroska(t, film, {keep:false}), {source, page, address, arm, service} = await matroska(t, film);
  assert.ok(film.header < 65536 && film.file.length > 65536 * 3);
  const session = arm(), half = film.samples[90].offset + 5;
  // Its first bytes, its cues as a player looks for them, and the rest.
  const reads = async url => { const parts = [await read(url, `0-${half}`), await read(url, `${film.end}-`), await read(url, `${half + 1}-`)]; return Buffer.concat([parts[0], parts[2]]); };
  assert.ok((await reads(address)).equals(film.file) && (await reads(plain.address)).equals(film.file));
  assert.deepEqual(source.ranges, plain.source.ranges);
  const asked = source.ranges.length;
  for (const number of [0, 1, 2, 3, 23, 24, 25, 70, 100, 167]) assert.equal(await page.ask(session, frameTime(number)), number);
  for (const time of [24 / FPS, 24 / FPS - 0.001, 24 / FPS + 0.001, frameTime(168), frameTime(191), film.seconds + 1]) assert.equal(await page.ask(session, time), 'null', String(time));
  assert.equal(source.ranges.length, asked, 'asking fetched nothing');
  assert.equal(page.frames.open, 0);
  assert.deepEqual([page.decoders[0].config.codec, page.decoders[0].got[0].type], ['avc1.64001f', 'key']);
  assert.ok(service.log.every(entry => entry.bytes < 400000));
  assert.ok(plain.service.loaded.every(name => !/frame|avc/.test(name)), 'without the wish none of it is even loaded');
  // Armed again, as after a seek: it needs the file from its first cluster on.
  session.stop();
  await settle();
  const fresh = arm();
  await settle();
  await read(address, `${film.samples[60].offset}-`);
  assert.equal(await page.ask(fresh, frameTime(80)), 'null');
  await read(address, '0-', {Origin:'null'});
  assert.equal(await page.ask(fresh, frameTime(80)), 'null', 'reads by the app are not playback');
  await read(address, '0-');
  assert.equal(await page.ask(fresh, frameTime(80)), 80);
  assert.equal(page.waiting(), 0, 'no timer is left');
});

test('Matroska: a film no longer than what the relay reads first gives pictures once it was delivered', async t => {
  const film = mkv({gops:3, gop:12, sizes:[2000, 300], sound:40}), {page, address, arm} = await matroska(t, film), session = arm();
  assert.ok(film.file.length < 65536);
  await settle();
  assert.equal(await page.ask(session, frameTime(5)), 'null', 'what the relay holds was not delivered');
  assert.ok((await read(address, '0-')).equals(film.file));
  assert.equal(await page.ask(session, frameTime(5)), 5);
});

test('Matroska: a header with too much in it is given up at every arm, and playback goes on', async t => {
  const film = mkv({gops:4, gop:24, tracks:Array.from({length:4095}, (_, i) => el('ae', el('d7', Buffer.from([(i + 4) >> 8, i + 4 & 255])), el('83', Buffer.from([33])))), extras:[Buffer.alloc(20000, Buffer.from('ec80', 'hex'))]});
  assert.ok(film.header < 65536);
  const {page, address, arm, service} = await matroska(t, film);
  for (let i = 1; i <= 3; i++) {
    const session = arm();
    await settle();
    assert.equal(await page.ask(session, frameTime(30)), 'null');
    assert.deepEqual(service.log.filter(entry => entry.reason).map(entry => entry.reason), Array(i).fill('load'));
  }
  assert.ok((await read(address, '0-')).equals(film.file));
});

test('Matroska: window.__velvoFrames tells too much work from a file that is refused, and what the work was', async t => {
  const plain = value => JSON.parse(JSON.stringify(value)), seen = page => plain(page.window.__velvoFrames);
  const numbers = work => Object.entries(work).every(([name, value]) => /^(?:stage|limit)$/.test(name) ? value === null || /^[a-z]+$/.test(value) : Number.isSafeInteger(value) && value >= 0);
  // Too much in the header: refused before the arm, and at the next one.
  const crowded = mkv({gops:4, gop:24, tracks:Array.from({length:4095}, (_, i) => el('ae', el('d7', Buffer.from([(i + 4) >> 8, i + 4 & 255])), el('83', Buffer.from([33])))), extras:[Buffer.alloc(20000, Buffer.from('ec80', 'hex'))]});
  const one = await matroska(t, crowded);
  for (let i = 0; i < 2; i++) { one.arm(); await settle(); }
  assert.deepEqual(seen(one.page).map(entry => [entry.state, entry.reason, entry.work.stage, entry.work.limit, entry.work.setups, entry.offered]), [['refused', 'load', 'setup', 'steps', 1, 0], ['refused', 'load', 'setup', 'steps', 1, 0]]);
  // A file of a kind there are no pictures of: refused for that, with no limit.
  const odd = await matroska(t, mkv({gops:2, gop:12, scan:[el('9a', Buffer.from([1]))]}));
  odd.arm();
  await settle();
  assert.deepEqual(seen(odd.page).map(entry => [entry.state, entry.reason, entry.work.stage, entry.work.limit]), [['refused', 'interlaced', 'setup', null]]);
  // Armed, and ended later: the end says where it was.
  const film = mkv({gops:6, gop:24}), two = await matroska(t, film, {options:{origin:{tag:null}}}), session = two.arm();
  await settle();
  const armed = seen(two.page)[0];
  assert.deepEqual([armed.state, armed.work.stage, armed.work.limit, armed.work.setups], ['armed', null, null, 1]);
  await read(two.address, '0-');
  assert.equal(await two.page.ask(session, frameTime(30)), 30);
  await read(two.address, `${film.samples[60].offset}-`);
  await settle();
  const ended = seen(two.page)[0];
  assert.deepEqual([ended.state, ended.reason, ended.work.stage, ended.work.limit, ended.pictures], ['ended', 'second-answer', null, null, 1], 'not in its own work');
  assert.ok(ended.work.calls > 0 && ended.work.kept > 0 && [armed, ended, ...seen(one.page), ...seen(odd.page)].every(entry => numbers(entry.work)));
  assert.ok(!/127\.0|media\?|[a-f0-9]{16}/.test(JSON.stringify([seen(one.page), seen(odd.page), seen(two.page)])));
});

test('Matroska: an unnamed copy counts while it is one answer. Another address, a break and a header that is too long give nothing, and playback goes on', async t => {
  const film = mkv({gops:6, gop:24});
  for (const [what, options, reason, made = film] of [['no tag', {tag:null}, null], ['a weak one', {tag:'W/"a"'}, null], ['a long header', {}, 'no-index', mkv({gops:6, gop:24, extras:[el('ec', Buffer.alloc(70000))]})],
    ['HEVC', {}, 'codec', mkv({gops:6, gop:24, codec:'V_MPEGH/ISO/HEVC'})]]) {
    const {page, address, arm, service} = await matroska(t, made, {options:{origin:options}}), session = arm();
    assert.ok((await read(address, '0-')).equals(made.file), what);
    assert.equal(await page.ask(session, frameTime(30)), reason ? 'null' : 30, what);
    assert.deepEqual(service.log.filter(entry => entry.reason).map(entry => entry.reason), reason ? [reason] : [], what);
  }
  // The second connection leads elsewhere, with the same tag and length.
  const other = mkv({gops:6, gop:24, sample:(item, r) => picture(item.number + 100, item.key ? 5 : 1, film.samples[item.index].bytes.length - 4, r)}), cut = film.samples[60].offset + 9;
  assert.equal(other.file.length, film.file.length);
  const moved = await matroska(t, film, {options:{origin:{address:n => '/media?id=' + (n ? 2 : 1), body:n => n > 1 ? other.file : film.file, breakAt:cut, always:true}}}), one = moved.arm();
  assert.equal((await read(moved.address, '0-')).length, film.file.length);
  for (const number of [30, 50, 80]) assert.equal(await moved.page.ask(one, frameTime(number)), 'null');
  // The same address again: the arm is over, the next one gets what is read from the start.
  const broken = await matroska(t, film, {options:{origin:{breakAt:cut, always:true}}}), first = broken.arm();
  assert.ok((await read(broken.address, '0-')).equals(film.file));
  assert.equal(await broken.page.ask(first, frameTime(30)), 'null');
  assert.ok(broken.service.log.some(entry => entry.reason === 'reset'));
  const second = broken.arm();
  await settle();
  await read(broken.address, '0-');
  assert.equal(await broken.page.ask(second, frameTime(80)), 80);
});

test('Matroska: a film resumed at a saved place plays from what was prepared and has no picture', async t => {
  still(t);
  const film = mkv({gops:50, gop:24, sizes:[4000, 900], seeks:[['1549a966', null], ['1654ae6b', null], ['1c53bb6b', null]]}), all = [];
  for (const keep of [false, true]) {
    const source = await origin(t, film), relay = await openRelay(source.url, 'video/x-matroska', null, 'Velvo', {fastStart:true, warmSeconds:40}), log = {end:null};
    t.after(() => relay.close());
    const capture = keep ? relay.watch(options => createFrameCapture({...options, onEnd(reason) { log.end = reason; }})) : null, place = film.clusters.filter((at, i) => film.samples[i * 40].pts <= 40000).at(-1);
    await until(() => source.ranges.length >= 3, 'what is prepared');
    await sleep(30);
    await read(relay.url, `0-${film.header + 3000}`);
    assert.ok((await read(relay.url, `${place}-`)).equals(film.file.subarray(place)));
    all.push(JSON.stringify(source.ranges));
    if (capture) for (const at of [1, 40.02, 41.02]) assert.equal(capture.take(at).reason, 'missing');
    if (capture) assert.deepEqual([log.end, capture.stats().memory <= 1048576], [null, true]);
  }
  assert.equal(all[0], all[1]);
});

test('one watcher at a time, and one that cannot be reset disturbs nothing', async t => {
  const film = movie({gops:2, gop:24}), source = await origin(t, film), relay = await openRelay(source.url, 'video/mp4', null, 'Velvo', {fastStart:true});
  t.after(() => relay.close());
  const session = require('../service/frame-session'), own = {relay}, replies = [];
  const speech = relay.watch(() => ({observe() {}, stop() {}}));
  assert.ok(speech);
  session.arm(own, {uniqueToken:'1', respond(reply) { replies.push(reply); }});
  assert.deepEqual(replies, [{returnValue:false, errorText:'Frames unavailable', reason:'busy',
    proof:{basis:'tag', tag:'strong', index:'fresh', resource:'same', answer:'short-index'}}]);
  // A watcher without reset, or with a broken one, leaves delivery alone.
  const broken = await origin(t, film, {breakAt:film.samples[30].offset});
  for (const reset of [undefined, () => { throw new Error('broken'); }]) {
    const next = await openRelay(broken.url, 'video/mp4', null, 'Velvo', {fastStart:true});
    next.watch(() => ({observe() {}, stop() {}, reset}));
    assert.ok((await read(next.url, '0-')).equals(film.file));
    next.close();
  }
});

// How the player uses it, and only with a permission of its own, is tested in
// scene-frames.test.cjs.
test('only the player asks for it, never browsing, and none of it stores, sends or logs', () => {
  const read = name => fs.readFileSync('app/' + name, 'utf8'), page = read('index.html');
  assert.ok(page.indexOf('js/vod-relay.js') < page.indexOf('js/relay-frame.js') && page.indexOf('js/relay-frame.js') < page.indexOf('js/scene-facts.js'));
  for (const name of ['screens', 'discovery', 'core', 'mp4']) assert.doesNotMatch(read('js/' + name + '.js'), /relayFrame|keepFrames/, name);
  assert.equal(read('js/player.js').match(/relayFrame\.arm\(/g).length, 2);
  const client = fs.readFileSync('app/js/relay-frame.js', 'utf8');
  assert.doesNotMatch(client, /localStorage|sessionStorage|indexedDB|XMLHttpRequest|fetch\(|sendBeacon|console|A\.log|querySelector|<video|captureStream/);
  for (const name of ['avc-track', 'hevc-params', 'hevc-track', 'avc-mkv', 'frame-capture', 'frame-session', 'mp4-late-index']) assert.doesNotMatch(fs.readFileSync(`service/${name}.js`, 'utf8'), /console|require\('(?:node:)?(?:https?|fs|net|child_process)'\)|speech-capture/);
  assert.doesNotMatch(fs.readFileSync('service/index.js', 'utf8'), /speech/i);
});
