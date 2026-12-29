// SPDX-License-Identifier: GPL-3.0-or-later
// Pictures from an origin that does not name its copy with a strong ETag. They
// need one single answer of the origin that brought all there is to know: the
// header or index, and the video, as native playback got it. The origin is a
// loopback server, the relay and the service are real, the media is synthetic
// (relay-frame-fixture.cjs, mkv-video-fixture.cjs). Every sample of an answer
// is compared with the file it has to be from, byte for byte and in time. Real
// decoding is checked by tools/browser-fixture/run-relay-frame.cjs answer.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const {movie, picture, full, u32, FPS, STEP} = require('./relay-frame-fixture.cjs');
const {mkv} = require('./mkv-video-fixture.cjs');
const {loadService} = require('./luna-fixture.cjs');
const {openRelay} = require('../service/vod-relay');
const {createFrameCapture} = require('../service/frame-capture');

const PAD = 96000;                     // makes an index longer than what an opening reads first
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (condition, what) => { for (let i = 0; i < 600; i++) { if (condition()) return; await sleep(5); } assert.fail('waited for ' + what); };
const settle = () => sleep(20);
const frameTime = number => (number + 0.4) / FPS;
// The service's clock stands still, so that a busy computer does not end the
// capture of an MKV.
const still = t => t.mock.method(process, 'hrtime', () => [0, 0]);

// tag: an ETag or null. body(n): the file that answer n is cut from. last(n):
// where answer n ends at the latest. breakAt: where the answer to the opening
// breaks off, once. gate(n, at, res): wait until more may be sent or the response closes.
async function origin(t, film, {tag = null, body = () => film.file, last = () => Infinity, breakAt = null, address = () => '/media', gate = null} = {}) {
  const answers = [], server = http.createServer((req, res) => {
    if (req.url === '/movie') { res.writeHead(302, {Location:address(answers.length)}).end(); return; }
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range), number = answers.length, size = film.file.length;
    const end = Math.min(b ? +b : size - 1, last(number)), file = body(number), log = {from:+a, end, sent:0, canceled:false}, cut = breakAt !== null && !number ? breakAt : Infinity;
    answers.push(log);
    res.writeHead(206, {'Content-Range':`bytes ${a}-${end}/${size}`, 'Content-Length':end - a + 1, ...(tag === null ? {} : {ETag:tag})});
    let goOn = () => {};
    res.on('drain', () => goOn()).on('close', () => { log.canceled = !res.writableFinished; goOn(); });
    (async () => {
      for (let at = +a; at <= end && !res.destroyed;) {
        if (at >= cut) { res.destroy(); return; }
        if (gate) {
          await gate(number, at, res);
          if (res.destroyed) return;
        }
        const next = Math.min(end + 1, cut, at + 1 + (at * 7919) % 48000), more = res.write(file.subarray(at, next));
        log.sent += next - at;
        at = next;
        if (!more && !res.destroyed) await new Promise(resolve => { goOn = resolve; });
      }
      res.end();
    })();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return {url:`http://127.0.0.1:${server.address().port}/movie`, answers, ranges:() => answers.map(one => [one.from, one.end])};
}

// A player that can stop reading: to(n) resolves once n bytes came. close()
// gives the read up.
function player(address, range, headers = {}) {
  const parts = [];
  let length = 0, response = null, wanted = Infinity, over = false, failed = false;
  const request = http.get(address, {headers:{Range:'bytes=' + range, ...headers}, agent:false}, res => {
    response = res;
    res.on('data', part => { parts.push(part); length += part.length; if (length >= wanted) res.pause(); });
    res.on('end', () => { over = true; });
    res.on('error', () => { over = failed = true; });
  });
  request.on('error', () => { over = failed = true; });
  return {
    async to(count) { wanted = count; if (response) response.resume(); await until(() => length >= count || over, count + ' bytes'); return Buffer.concat(parts); },
    async all() { await this.to(Infinity); return failed ? null : Buffer.concat(parts); },
    length:() => length, over:() => over,
    close() { request.destroy(); }
  };
}
const read = (address, range, headers) => player(address, range, headers).all();
const APP = {Origin:'null'};           // what tells the app's own reads from those of the player

// The service with one relay open, as the app opens it.
async function opened(t, film, {container = 'mp4', frames = true, warmSeconds, source = null, ...options} = {}) {
  const service = loadService(), from = source || await origin(t, film, options);
  const open = service.call('open', {url:from.url, container, fastStart:true, frames:frames || undefined, warmSeconds, subscribe:true});
  await open.done;
  const {url} = open.replies[0];
  t.after(() => open.cancel());
  return {service, source:from, url, close:open.cancel, arm() {
    const call = service.call('frames', {relay:url, subscribe:true}), first = call.replies[0];
    const ask = payload => service.call('frame', {arm:first.arm || '0'.repeat(32), id:1, ...payload}).replies[0];
    // The whole answer for a time, against the film. The picture's number, or the reason.
    function number(seconds, of = film) {
      const reply = ask({seconds}), parts = [];
      if (reply.status !== 'hit') return reply.reason;
      for (let part = 0, one = reply; ; one = ask({part})) { assert.equal(one.status, 'hit'); parts.push(Buffer.from(one.data, 'base64')); if (++part === reply.parts) break; }
      assert.equal(ask({confirm:true}).status, 'confirmed');
      return same(of, reply, Buffer.concat(parts), seconds);
    }
    return {...call, first, ask, number, ends:() => call.replies.slice(1).map(reply => reply.reason)};
  }};
}
// Times, sizes and bytes of every sample, and that the last one is on screen.
function same(film, reply, data, seconds) {
  const stamp = item => Math.round(item.pts / film.scale * 1e6), first = film.samples.findIndex(item => stamp(item) === reply.stamps[0]), used = film.samples.slice(first, first + reply.sizes.length);
  assert.ok(first >= 0 && used[0].key);
  assert.deepEqual(reply.stamps, used.map(stamp));
  assert.deepEqual(reply.sizes, used.map(item => item.bytes.length));
  assert.ok(data.equals(Buffer.concat(used.map(item => item.bytes))));
  const shown = used[used.length - 1];
  assert.equal(reply.target, stamp(shown));
  assert.ok(seconds >= shown.pts / film.scale && seconds < shown.end / film.scale);
  return shown.number;
}
// The gate of an origin that sends the first answer no further ahead of what
// the player got than a slow network would hold on the way. Without it the
// buffers of loopback connections may take the rest of a film whatever the
// player does (Linux takes megabytes), and the answer is over though the
// player holds back. got(): what the player has, from the first byte on.
const AHEAD = 2 * 1024 * 1024;
const behind = got => async (n, at, res) => {
  while (!n && !res.destroyed && at - got() >= AHEAD) await sleep(2);
};
const proof = ({first}) => first.proof;
const front = (options = {}) => movie({gops:8, gop:24, pad:PAD, ...options});
const film = {mkv:(options = {}) => mkv({gops:8, gop:24, ...options}), mp4:front};
// The same places and lengths of everything, but other pictures.
function changed(kind, one, options = {}) {
  const other = film[kind]({...options, sample:(item, r) => picture(item.number + 1000, item.key ? 5 : 1, one.samples[item.index].bytes.length - 4, r)});
  assert.equal(other.file.length, one.file.length);
  assert.ok(!other.file.equals(one.file));
  return other;
}

// ---- one answer that brings everything

for (const kind of ['mkv', 'mp4']) for (const [name, tag] of [['no', null], ['a weak', 'W/"film"'], ['a malformed', 'film']]) test(`${kind} with ${name} tag: one answer gives the exact pictures, and asks for nothing more than without`, async t => {
  still(t);
  const one = film[kind](), off = await opened(t, one, {container:kind, tag, frames:false}), on = await opened(t, one, {container:kind, tag}), arm = on.arm();
  assert.equal(arm.first.event, 'armed');
  assert.deepEqual(proof(arm), {basis:'answer', tag:{no:'absent', 'a weak':'weak', 'a malformed':'malformed'}[name], index:'fresh', resource:'same', answer:'one'});
  assert.ok(one.header > 65536 === (kind === 'mp4'));
  assert.ok((await read(on.url, '0-')).equals(one.file) && (await read(off.url, '0-')).equals(one.file));
  await settle();
  // The start of an index that arrives with its last piece takes a group along,
  // and an MKV does not know when its last picture ends.
  for (const number of [30, 47, 48, 70, 100, 140, 167]) assert.equal(arm.number(frameTime(number)), number);
  assert.ok(['missing', 5].includes(arm.number(frameTime(5))));
  const answers = on.source.answers;
  assert.deepEqual(on.source.ranges(), off.source.ranges());
  assert.deepEqual(on.source.ranges(), [[0, one.file.length - 1]], 'one answer');
  assert.deepEqual(answers.map(item => [item.sent, item.canceled]), [[one.file.length, false]]);
  assert.ok(off.service.loaded.every(item => !/frame/.test(item)), 'without the wish none of it is loaded');
  arm.cancel();
});

test('what is ready counts while the answer goes on, and while the player holds it back', async t => {
  still(t);
  for (const kind of ['mkv', 'mp4']) {
    // Larger than all that the connections in between may hold.
    let reads = null;
    const one = film[kind]({gops:80, sizes:[60000, 9000]}), on = await opened(t, one, {container:kind, gate:behind(() => reads ? reads.length() : 0)}), arm = on.arm();
    reads = player(on.url, '0-');
    assert.ok(one.file.length > one.samples[200].offset + AHEAD + 48000);
    await reads.to(one.samples[200].offset);
    await settle();
    assert.equal(arm.number(frameTime(100)), 100);
    assert.ok(on.source.answers[0].sent < one.file.length, 'the player holds it back');
    assert.ok((await reads.all()).equals(one.file));
    await settle();
    assert.equal(arm.number(frameTime(800)), 800);
    assert.deepEqual(arm.ends(), []);
    assert.equal(on.source.answers.length, 1);
  }
});

test('a small file that the opening holds whole was one answer', async t => {
  still(t);
  const one = mkv({gops:3, gop:12, sizes:[2000, 300], sound:40}), on = await opened(t, one, {container:'mkv'}), arm = on.arm();
  assert.ok(one.file.length < 65536);
  assert.ok((await read(on.url, '0-')).equals(one.file));
  assert.ok((await read(on.url, '100-')).equals(one.file.subarray(100)));
  assert.equal(arm.number(frameTime(5)), 5);
  assert.equal(on.source.answers.length, 1);
});

test('the opening\'s bytes may be read in pieces, as long as the same answer goes on', async t => {
  still(t);
  const one = film.mkv(), on = await opened(t, one, {container:'mkv'}), arm = on.arm();
  for (const range of ['0-1', '0-1023', '1024-65535', '65536-']) await read(on.url, range);
  assert.equal(arm.number(frameTime(100)), 100);
  assert.equal(on.source.answers.length, 1);
});

// ---- what is not one answer

// Refused from the start. Playback is the same as without.
test('an index that came with another answer than the video is refused, and the reason says which', async t => {
  still(t);
  const cases = {
    'a short index':[movie({gops:8, gop:24}), {}, {index:'fresh', answer:'short-index'}, 'no-validator'],
    'an index at the end':[movie({gops:8, gop:24, tail:true}), {}, {index:'late', answer:'no-index'}, 'no-validator'],
    'an index at the end, longer':[movie({gops:8, gop:24, tail:true, pad:PAD}), {}, {index:'late', answer:'no-index'}, 'no-validator'],
    'an answer that ends with the first bytes':[front(), {last:n => n ? Infinity : 65535}, {index:'fresh', answer:'short-opening'}, 'no-validator']
  };
  for (const [name, [one, options, wanted, reason]] of Object.entries(cases)) for (const tag of [null, 'W/"film"']) {
    const off = await opened(t, one, {...options, tag, frames:false}), on = await opened(t, one, {...options, tag}), arm = on.arm();
    assert.deepEqual([arm.first.returnValue, arm.first.reason], [false, reason], name);
    assert.deepEqual(proof(arm), {basis:'none', tag:tag ? 'weak' : 'absent', resource:'same', ...wanted}, name);
    assert.ok((await read(on.url, '0-')).equals(one.file) && (await read(off.url, '0-')).equals(one.file), name);
    assert.deepEqual(on.source.ranges(), off.source.ranges(), name);
    assert.equal(arm.number(frameTime(100)), 'stale');
    on.close(); off.close();
  }
});

test('an index remembered from an earlier opening is of another answer, whole or in part', async t => {
  for (const whole of [false, true]) {
    const one = front({pad:PAD * 16}), source = await origin(t, one), first = await opened(t, one, {source});
    const reads = player(first.url, whole ? '0-' : '0-1100000');
    await reads.all();
    first.close();
    const second = await opened(t, one, {source}), arm = second.arm();
    assert.deepEqual(proof(arm), {basis:'none', tag:'absent', index:'remembered', resource:'same', answer:'remembered-index'}, String(whole));
    assert.ok((await read(second.url, '0-')).equals(one.file));
    assert.equal(arm.number(frameTime(100)), 'stale');
    second.close();
  }
});

test('an answer that ends early and is followed by another ends the arm before a byte of that is used', async t => {
  still(t);
  for (const kind of ['mkv', 'mp4']) {
    const one = film[kind]({gops:20}), other = changed(kind, one, {gops:20}), cut = one.samples[200].offset + 100;
    const on = await opened(t, one, {container:kind, last:n => n ? Infinity : cut - 1, body:n => n ? other.file : one.file}), arm = on.arm(), reads = player(on.url, '0-');
    let atForeign = null;
    // The bytes that are only in the second one. By then it has to be over.
    const first = other.samples.find(item => item.offset > cut);
    const got = await reads.to(first.offset + first.bytes.length);
    atForeign = arm.ends().slice();
    assert.ok(got.subarray(0, cut).equals(one.file.subarray(0, cut)) && got.subarray(cut, first.offset).equals(other.file.subarray(cut, first.offset)));
    assert.deepEqual(atForeign, ['second-answer']);
    await reads.all();
    for (const number of [100, 190, 210, 400]) assert.equal(arm.number(frameTime(number)), 'stale');
    const again = on.arm();
    assert.deepEqual([again.first.returnValue, again.first.reason, proof(again).answer], [false, 'no-validator', 'second-answer']);
    assert.deepEqual(on.source.ranges(), [[0, cut - 1], [cut, one.file.length - 1]]);
  }
});

test('a break and a new connection end it for good, whatever the new one brings', async t => {
  still(t);
  for (const kind of ['mkv', 'mp4']) for (const same of [true, false]) {
    const one = film[kind]({gops:20}), other = same ? one : changed(kind, one, {gops:20}), cut = one.samples[200].offset + 100;
    const on = await opened(t, one, {container:kind, breakAt:cut, body:n => n ? other.file : one.file}), arm = on.arm(), got = await read(on.url, '0-'), at = on.source.answers[1].from;
    assert.ok(at <= cut && got.subarray(0, at).equals(one.file.subarray(0, at)) && got.subarray(at).equals(other.file.subarray(at)), 'it plays');
    assert.deepEqual(arm.ends(), ['interrupted'], 'not a reset, after which the app would arm again');
    assert.equal(arm.number(frameTime(100)), 'stale');
    // From the first byte on again: still not one answer.
    await read(on.url, '0-');
    assert.deepEqual([on.arm().first.reason, proof(on.arm()).answer], ['no-validator', 'interrupted']);
  }
});

test('a read that the player gives up ends it, also if all it got was in memory', async t => {
  still(t);
  for (const kind of ['mkv', 'mp4']) for (const stage of ['in the first bytes', 'in the video']) {
    const one = film[kind]({gops:40, sizes:[60000, 9000]}), late = [];
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const on = await opened(t, one, {container:kind, gate:(n, at) => stage === 'in the first bytes' && at >= 65536 ? held : null}), arm = on.arm(), reads = player(on.url, '0-');
    await reads.to(stage === 'in the video' ? one.samples[200].offset : 60000);
    await settle();
    if (stage === 'in the video') assert.equal(arm.number(frameTime(100)), 100);
    reads.close();
    await until(() => arm.ends().length, 'the end');
    release();
    assert.deepEqual(arm.ends(), ['aborted'], stage);
    late.push(arm.number(frameTime(100)));
    await read(on.url, '0-');
    late.push(on.arm().first.reason, proof(on.arm()).answer);
    assert.deepEqual(late, ['stale', 'no-validator', 'aborted']);
  }
});

test('a second read by the player: of what is in memory it does no harm, of anything else it ends it', async t => {
  still(t);
  for (const kind of ['mkv', 'mp4']) {
    const one = film[kind]({gops:40, sizes:[60000, 9000]}), other = changed(kind, one, {gops:40, sizes:[60000, 9000]});
    let reads = null;
    const on = await opened(t, one, {container:kind, body:n => n ? other.file : one.file, gate:behind(() => reads ? reads.length() : 0)}), arm = on.arm();
    reads = player(on.url, '0-');
    assert.ok(one.file.length > one.samples[200].offset + AHEAD + 48000);
    await reads.to(one.samples[200].offset);
    await settle();
    assert.ok((await read(on.url, '0-4000')).equals(one.file.subarray(0, 4001)));
    assert.equal(arm.number(frameTime(100)), 100, 'the same bytes of the same answer');
    const at = one.samples[100].offset;
    const second = read(on.url, `${at}-${at + 500}`);
    await settle();
    assert.equal(on.source.answers.length, 1, 'no second upstream request until the first drains');
    assert.ok((await reads.all()).equals(one.file));
    assert.ok((await second).equals(other.file.subarray(at, at + 501)), 'an overlap from another answer');
    assert.deepEqual(arm.ends(), ['second-answer']);
    assert.equal(arm.number(frameTime(100)), 'stale');
    assert.equal(on.arm().first.reason, 'no-validator');
  }
});

test('what the player got before the arm counts as well', async t => {
  still(t);
  const one = front({gops:40, sizes:[60000, 9000]}), other = changed('mp4', one, {gops:40, sizes:[60000, 9000]}), body = n => n ? other.file : one.file;
  // The group of picture 900, from 888 on, lies past all the relay may pass on
  // before the arm.
  assert.ok(one.samples[888].key && one.samples[888].offset > one.samples[200].offset + AHEAD + 48000);
  // One answer so far: later groups are there.
  let reads = null, first = null;
  const good = await opened(t, one, {frames:false, body, gate:behind(() => reads ? reads.length() : 0)});
  reads = player(good.url, '0-');
  await reads.to(one.samples[200].offset);
  await settle();
  const arm = good.arm();
  assert.equal(proof(arm).basis, 'answer');
  assert.equal(arm.number(frameTime(100)), 'pending');
  await reads.all();
  await settle();
  assert.deepEqual([arm.number(frameTime(100)), arm.number(frameTime(900))], ['missing', 900]);
  // Another answer reached the player before anyone looked. With strict
  // single-socket serialization, the second read queues until the first drains.
  const bad = await opened(t, one, {frames:false, body, gate:behind(() => first ? first.length() : 0)});
  first = player(bad.url, '0-');
  await first.to(one.samples[200].offset);
  const second = read(bad.url, `${one.samples[700].offset}-${one.samples[700].offset + 9}`);
  await settle();
  assert.equal(bad.source.answers.length, 1, 'no second upstream request until the first drains');
  assert.ok((await first.all()).equals(one.file));
  assert.ok((await second).equals(other.file.subarray(one.samples[700].offset, one.samples[700].offset + 10)));
  const late = bad.arm();
  assert.deepEqual([late.first.reason, proof(late).answer], ['no-validator', 'second-answer']);
  assert.equal(late.number(frameTime(900)), 'stale');
});

test('an opening that waits too long for the player is let go, and so are the pictures', async t => {
  still(t);
  const real = globalThis.setTimeout, one = film.mkv();
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...rest) => real(fn, ms === 8000 ? 60 : ms, ...rest));
  const on = await opened(t, one, {container:'mkv'}), arm = on.arm();
  assert.equal(arm.first.event, 'armed');
  await until(() => arm.ends().length, 'the end');
  assert.deepEqual(arm.ends(), ['released']);
  assert.ok((await read(on.url, '0-')).equals(one.file));
  assert.deepEqual([on.source.answers.length, on.arm().first.reason, proof(on.arm()).answer], [2, 'no-validator', 'released']);
});

test('a film that starts from a prepared range or at a saved place has none, and plays as without', async t => {
  still(t);
  // Prepared while browsing: the app reads the index, the relay the first media.
  const one = front({gops:60}), ranges = [];
  for (const frames of [false, true]) {
    const {url, source, arm, close} = await opened(t, one, {warmSeconds:0, frames});
    await read(url, `0-${one.header - 1}`, APP);
    await until(() => source.answers.length > 1, 'the prepared range');
    await sleep(50);
    if (frames) assert.equal(proof(arm()).answer, 'released', 'the answer went to the app');
    assert.ok((await read(url, '0-')).equals(one.file));
    ranges.push(source.ranges());
    close();
  }
  assert.deepEqual(ranges[0], ranges[1]);
  // Resumed: the index with one answer, the video with the next.
  const at = 40, target = one.samples.filter(item => item.key && item.pts / one.scale <= at).pop();
  const resumed = await opened(t, one, {warmSeconds:at, source:await origin(t, one, {tag:'W/"new"'})}), saved = resumed.arm();
  assert.equal(saved.first.event, 'armed', 'nothing speaks against it yet');
  const start = player(resumed.url, '0-');
  await start.to(one.header);
  await start.close();
  assert.ok((await read(resumed.url, `${target.offset}-`)).equals(one.file.subarray(target.offset)));
  assert.equal(saved.number(frameTime(target.number + 3)), 'stale');
  assert.ok(['aborted', 'second-answer'].includes(saved.ends()[0]));
  // MKV: priming intentionally releases the opening answer so single-socket
  // preparation of Cues and the resume cluster does not stall behind it.
  const long = mkv({gops:50, gop:24, sizes:[4000, 900], seeks:[['1549a966', null], ['1654ae6b', null], ['1c53bb6b', null]]}), film = await opened(t, long, {container:'mkv', warmSeconds:40}), place = long.clusters.filter((_, i) => long.samples[i * 40].pts <= 40000).at(-1), third = film.arm();
  assert.deepEqual([third.first.reason, proof(third).answer], ['no-validator', 'released']);
  await until(() => film.source.answers.length >= 3, 'what is prepared');
  await sleep(30);
  assert.ok((await read(film.url, `0-${long.header + 3000}`)).equals(long.file.subarray(0, long.header + 3001)));
  assert.ok((await read(film.url, `${place}-`)).equals(long.file.subarray(place)));
  assert.equal(film.source.answers.length, 3);
});

// ---- reads by the app

test('what the app reads is no proof and does no harm, whatever answer and address it comes from', async t => {
  still(t);
  // Until it is asked what is kept of the app's read, the player's answer stops
  // a little after picture 330 (a part sent is under 48000 bytes). Picture 700
  // can then only have come with the app's read, however far the player's
  // socket reads ahead, which on Linux is much further than on macOS. The
  // player that reads all it can (ahead) is the control for that. On the
  // relay's one origin connection the app's read waits for the player's
  // answer to end, and asks only after it.
  for (const kind of ['mkv', 'mp4']) for (const ahead of [false, true]) {
    const one = film[kind]({gops:40, sizes:[60000, 9000]}), other = changed(kind, one, {gops:40, sizes:[60000, 9000]}), real = Date.now, stop = one.samples[330].offset;
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const on = await opened(t, one, {container:kind, body:n => n ? other.file : one.file, address:n => n ? '/other' : '/media', gate:(n, at) => !n && at >= stop ? held : null}), arm = on.arm(), reads = player(on.url, '0-');
    await reads.to(one.samples[200].offset);
    if (ahead) {
      reads.to(Infinity).catch(() => {});
      await until(() => reads.length() >= stop, 'all the player can read');
    }
    await settle();
    Date.now = () => real() + 13000;       // the first address is forgotten
    try {
      const appRead = read(on.url, `${one.samples[300].offset}-`, APP);
      await settle();
      assert.equal(on.source.answers.length, 1, 'no second upstream request while live native stream is open');
      assert.deepEqual([arm.number(frameTime(100)), arm.ends()], [100, []]);
      assert.ok(on.source.answers[0].sent < stop + 48000, 'the player\'s answer waits');
      assert.ok(['missing', 'range'].includes(arm.number(frameTime(700))), 'nothing of the app\'s read is kept');
      release();
      assert.ok((await reads.all()).equals(one.file));
      assert.ok((await appRead).equals(other.file.subarray(one.samples[300].offset)));
    } finally { Date.now = real; release(); }
    await settle();
    assert.deepEqual([arm.number(frameTime(700)), arm.ends()], [700, []], 'only of the player\'s');
    assert.equal(proof(on.arm()).resource, 'address');
    assert.equal(on.source.answers.length, 2);
  }
});

test('the answer of the opening may go to the app, and then none is left for the player', async t => {
  still(t);
  const one = film.mkv(), on = await opened(t, one, {container:'mkv'}), arm = on.arm();
  await read(on.url, '65536-70000', APP);
  assert.deepEqual(arm.ends(), ['released']);
  assert.ok((await read(on.url, '0-')).equals(one.file));
  assert.equal(on.arm().first.reason, 'no-validator');
});

// Two files that differ only in when two pictures are shown, by their index.
function versions() {
  const plain = {gops:40, gop:24, delay:3 * STEP, movieBoxes:[]}, {samples} = front(plain), pts = samples.map(item => item.pts), swapped = pts.slice();
  [swapped[25], swapped[26]] = [pts[26], pts[25]];
  // The padding is in front of the tables, so that they come after 64 KiB.
  const timed = list => front({...plain, pad:0, trackBoxes:[Buffer.concat([u32(PAD * 3 + 8), Buffer.from('free'), Buffer.alloc(PAD * 3)])], ctts:full('ctts', u32(list.length), ...list.map((at, i) => Buffer.concat([u32(1), u32(at + 3 * STEP - i * STEP)])))});
  const a = timed(pts), b = timed(swapped);
  assert.ok(a.file.length === b.file.length && a.header === b.header && a.file.subarray(a.header).equals(b.file.subarray(b.header)) && !a.file.equals(b.file));
  assert.ok(a.file.subarray(0, PAD * 3).equals(b.file.subarray(0, PAD * 3)), 'nothing tells them apart so far');
  return {a, b};
}

test('an index is only of one answer if no byte of it came with another, however alike they look', async t => {
  const {a, b} = versions(), body = n => n ? b.file : a.file, never = new Promise(() => {}), gate = (n, at) => !n && at > 70000 ? never : null;
  // The player has the start of the index from the first answer. The app's read
  // brings the rest from the second, with other times for two pictures.
  const on = await opened(t, a, {body, gate}), arm = on.arm();
  await read(on.url, '0-70000');
  assert.equal(arm.first.event, 'armed');
  await read(on.url, `0-${a.header - 1}`, APP);
  assert.deepEqual(arm.ends(), ['index-filled']);
  await read(on.url, '70001-');
  assert.deepEqual([arm.number(frameTime(27)), proof(on.arm()).answer], ['stale', 'index-filled']);
  // The player alone, in two reads when the first answer ends mid-index. The
  // rest of the index is of the second answer.
  const two = await opened(t, a, {body, last:n => n ? Infinity : 120000}), second = two.arm();
  await read(two.url, '0-70000');
  await read(two.url, '70001-');
  assert.deepEqual([second.number(frameTime(27)), second.ends()], ['stale', ['index-filled']]);
  // All of one answer: its own times, also while the other version is around.
  const whole = await opened(t, a, {body}), third = whole.arm(), reads = player(whole.url, '0-');
  await reads.to(a.samples[60].offset);
  const seen = await read(whole.url, `0-${a.header - 1}`, APP);
  assert.ok(seen.equals(a.file.subarray(0, a.header)), 'the app has it from memory');
  await reads.all();
  const reply = third.ask({seconds:frameTime(100)});
  assert.equal(reply.status, 'hit');
  assert.deepEqual(third.ends(), []);
});

// ---- what the player really got

// Holds back what the relay hands to its own connections with method, 'write'
// or 'end', from byte skip of a response on, and says that all is well. As if
// the socket had it and never passed it on.
function withheld(t, method, skip = 0) {
  const real = http.ServerResponse.prototype[method], held = [], passed = new Map();
  const mock = t.mock.method(http.ServerResponse.prototype, method, function (bytes, ...rest) {
    const before = passed.get(this) || 0;
    if (!this.getHeader('Access-Control-Allow-Origin') || !bytes || before < skip) { if (bytes) passed.set(this, before + bytes.length); return real.call(this, bytes, ...rest); }
    held.push(() => real.call(this, bytes, ...rest));
    return true;
  });
  return {held, release() { mock.mock.restore(); held.splice(0).forEach(go => go()); }};
}
const tiny = () => mkv({gops:3, gop:12, sizes:[2000, 300], sound:40});

test('the last bytes of a response count once it has finished, not when they were handed over', async t => {
  still(t);
  for (const outcome of ['given up', 'delivered']) {
    const one = tiny(), on = await opened(t, one, {container:'mkv'}), arm = on.arm(), hold = withheld(t, 'end'), reads = player(on.url, '0-');
    await until(() => hold.held.length, 'the end of the response');
    await settle();
    assert.equal(reads.length(), 0, 'nothing has reached the player');
    assert.equal(arm.ask({seconds:frameTime(4)}).status, 'miss');
    assert.equal(arm.ask({confirm:true}).status, 'miss');
    if (outcome === 'delivered') {
      hold.release();
      assert.ok((await reads.all()).equals(one.file));
      await settle();
      assert.equal(arm.number(frameTime(4)), 4);
    } else {
      reads.close();
      await until(() => arm.ends().length, 'the end');
      assert.deepEqual([arm.ends(), arm.number(frameTime(4))], [['aborted'], 'stale']);
      hold.release();
      await settle();
      assert.equal(proof(on.arm()).answer, 'aborted');
    }
    on.close();
  }
});

test('what was written counts once the connection took it', async t => {
  still(t);
  for (const kind of ['mkv', 'mp4']) {
    const one = film[kind]({gops:20}), on = await opened(t, one, {container:kind, gate:(n, at) => at > one.samples[200].offset ? new Promise(() => {}) : null}), arm = on.arm(), hold = withheld(t, 'write'), reads = player(on.url, '0-');
    await until(() => hold.held.length > 5, 'some of the film');
    await settle();
    assert.equal(reads.length(), 0);
    assert.equal(arm.ask({seconds:frameTime(60)}).status, 'miss', kind);
    reads.close();
    await until(() => arm.ends().length, 'the end');
    assert.deepEqual(arm.ends(), ['aborted']);
    hold.release();
    on.close();
  }
});

// The connection fails, and that is known before the response closes. Whoever
// asks in between gets nothing, whatever was collected before.
const BROKEN = Object.assign(new Error('write EPIPE'), {code:'EPIPE'});
const refused = (arm, again, name, word = 'aborted') => {
  for (const payload of [{confirm:true}, {part:1}, {seconds:frameTime(4)}]) assert.deepEqual([arm.ask(payload).status, arm.ask(payload).reason], ['miss', 'stale'], name + JSON.stringify(payload));
  assert.deepEqual(arm.ends(), [word], name);
  assert.deepEqual([again.first.returnValue, again.first.reason, proof(again).answer], [false, 'no-validator', word], name);
};

test('a write that failed ends it when the callback says so, or when it throws, not when the response closes', async t => {
  still(t);
  for (const kind of ['mkv', 'mp4']) for (const how of ['the callback', 'the callback, at once', 'a throw']) for (const left of ['the confirmation', 'parts']) {
    const one = film[kind]({gops:20, sizes:[700000, 60000]}), cut = one.samples[300].offset, name = [kind, how, left].join(', ');
    let release, failed = 0, over = false;
    const held = new Promise(resolve => { release = resolve; });
    const on = await opened(t, one, {container:kind, gate:(n, at) => !n && at > cut - 48000 ? held : null}), arm = on.arm(), reads = player(on.url, '0-');
    await until(() => arm.ask({seconds:frameTime(200)}).status === 'hit', 'a picture');
    await settle();
    const {parts} = arm.ask({seconds:frameTime(200)});
    assert.ok(parts > 2);
    if (left === 'the confirmation') for (let part = 1; part < parts; part++) assert.equal(arm.ask({part}).status, 'hit');
    const real = http.ServerResponse.prototype.write, mock = t.mock.method(http.ServerResponse.prototype, 'write', function (bytes, encoding, done) {
      if (!this.getHeader('Access-Control-Allow-Origin')) return real.call(this, bytes, encoding, done);
      if (!failed++) this.on('close', () => { over = true; });
      if (how === 'a throw') throw BROKEN;
      if (how === 'the callback') setImmediate(done, BROKEN); else done(BROKEN);
      return true;
    });
    release();
    await until(() => failed, 'the write');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(over, false, 'the response has not closed');
    refused(arm, on.arm(), name);
    reads.close();
    await until(() => over, 'the close');
    mock.mock.restore();
    on.close();
  }
});

test('a failure at the end of a response ends it at once as well', async t => {
  still(t);
  for (const how of ['end() throws', 'it finishes on a broken connection', 'the connection reports an error', 'a write from memory throws']) {
    const one = how === 'a write from memory throws' ? mkv({gops:20}) : tiny(), on = await opened(t, one, {container:'mkv'}), arm = on.arm();
    await read(on.url, '0-');
    await settle();
    assert.equal(arm.ask({seconds:frameTime(4)}).status, 'hit');
    let checked = 0;
    const check = () => { if (!checked++) refused(arm, on.arm(), how); };
    const method = how === 'a write from memory throws' ? 'write' : 'end', real = http.ServerResponse.prototype[method];
    const mock = t.mock.method(http.ServerResponse.prototype, method, function (...rest) {
      if (!this.getHeader('Access-Control-Allow-Origin')) return real.apply(this, rest);
      this.on('close', check);
      if (how === 'it finishes on a broken connection') { Object.defineProperty(this.socket, 'errored', {value:BROKEN, configurable:true}); this.listeners('finish').at(-1).call(this); check(); this.socket.destroy(); return this; }
      if (how === 'the connection reports an error') { this.socket.emit('error', BROKEN); check(); return this; }
      const {destroy} = this;             // the relay gives it up, and it has not closed yet
      this.destroy = function (...given) { check(); return destroy.apply(this, given); };
      throw BROKEN;
    });
    // The header once more, from memory. That alone would do no harm.
    await read(on.url, how === 'a write from memory throws' ? '0-' : '0-4000');
    await until(() => checked, 'the failure');
    mock.mock.restore();
    on.close();
  }
});

// Calls back within the event, right after everyone in the relay heard of it,
// when an answer of the origin breaks off.
function onBreak(t, event, heard) {
  const real = http.IncomingMessage.prototype.emit;
  return t.mock.method(http.IncomingMessage.prototype, 'emit', function (name, ...rest) {
    const out = real.call(this, name, ...rest);
    if (name === event && this.statusCode === 206 && !this.headers['access-control-allow-origin']) heard(this);
    return out;
  });
}
// As opened(), and with the relay's own end of the answer to the opening.
async function caught(t, ...rest) {
  let first = null;
  const spy = onBreak(t, 'readable', response => { first = first || response; }), on = await opened(t, ...rest);
  spy.mock.restore();
  return {...on, first};
}
// From the next write on, the relay is told to wait for the player.
function blocked(t) {
  const real = http.ServerResponse.prototype.write, waiting = new Set(), mock = t.mock.method(http.ServerResponse.prototype, 'write', function (...rest) {
    const more = real.apply(this, rest);
    if (!this.getHeader('Access-Control-Allow-Origin')) return more;
    if (!waiting.has(this)) this.emit = function (name, ...given) { return name === 'drain' ? false : http.ServerResponse.prototype.emit.call(this, name, ...given); };
    waiting.add(this);
    return false;
  });
  return {waiting, release() { mock.mock.restore(); for (const res of waiting) { delete res.emit; res.emit('drain'); } }};
}

test('an origin that breaks off ends it at once, also while the relay waits for the player', async t => {
  still(t);
  for (const kind of ['mkv', 'mp4']) for (const left of ['the confirmation', 'parts']) {
    const one = film[kind]({gops:20, sizes:[700000, 60000]}), cut = one.samples[300].offset, name = kind + ', ' + left;
    let release, heard = 0;
    const held = new Promise(resolve => { release = resolve; });
    const on = await caught(t, one, {container:kind, gate:(n, at) => !n && at >= cut ? held : null}), arm = on.arm(), reads = player(on.url, '0-');
    await until(() => arm.ask({seconds:frameTime(200)}).status === 'hit', 'a picture');
    await settle();
    const {parts} = arm.ask({seconds:frameTime(200)});
    if (left === 'the confirmation') for (let part = 1; part < parts; part++) assert.equal(arm.ask({part}).status, 'hit');
    const block = blocked(t), mock = onBreak(t, 'aborted', () => { if (!heard++) refused(arm, on.arm(), name, 'interrupted'); });
    release();
    await until(() => block.waiting.size, 'a write');
    await settle();
    on.first.destroy(BROKEN);
    await until(() => heard, 'the break');
    mock.mock.restore();
    assert.equal(block.waiting.size, 1, 'the player still holds it back');
    await sleep(30);
    assert.equal(on.source.answers.length, 1, 'nothing is asked for before the player goes on');
    block.release();
    assert.ok((await reads.all()).equals(one.file), 'it plays on');
    refused(arm, on.arm(), name, 'interrupted');
    assert.equal(on.source.answers.length, 2);
    on.close();
  }
});

test('an origin that breaks off before the player came, or while it reads the header, ends it as well', async t => {
  still(t);
  for (const kind of ['mkv', 'mp4']) for (const how of ['before the player', 'while the header waits', 'an error of its own']) {
    const one = film[kind]({gops:20}), name = kind + ', ' + how;
    let release, heard = 0, reads = null, block = null;
    const wait = new Promise(resolve => { release = resolve; });
    const on = await caught(t, one, {container:kind, breakAt:how === 'an error of its own' ? null : 120000, gate:(n, at) => !n && at >= 65536 ? wait : null}), arm = on.arm();
    assert.equal(arm.first.event, 'armed', name);
    if (how === 'while the header waits') { block = blocked(t); reads = player(on.url, '0-'); await until(() => block.waiting.size, 'the header'); }
    const mock = onBreak(t, how === 'an error of its own' ? 'error' : 'aborted', () => { if (!heard++) refused(arm, on.arm(), name, 'interrupted'); });
    if (how === 'an error of its own') on.first.destroy(BROKEN); else release();
    await until(() => heard, 'the break');
    mock.mock.restore();
    release();
    if (block) block.release();
    assert.ok((await (reads || player(on.url, '0-')).all()).equals(one.file), name + ': it plays');
    on.close();
  }
});

test('the relay\'s own timeout for an idle origin ends it as well, during the pause', async t => {
  still(t);
  const real = http.ClientRequest.prototype.setTimeout, mock = t.mock.method(http.ClientRequest.prototype, 'setTimeout', function (ms, done) { return real.call(this, ms === 30000 ? 400 : ms, done); });
  const one = front({gops:40, sizes:[60000, 9000]}), on = await opened(t, one, {gate:(n, at) => !n && at >= one.samples[300].offset ? new Promise(() => {}) : null}), arm = on.arm(), reads = player(on.url, '0-');
  mock.mock.restore();
  await until(() => arm.ask({seconds:frameTime(200)}).status === 'hit', 'a picture');
  const block = blocked(t);
  await until(() => arm.ends().length, 'the timeout');
  refused(arm, on.arm(), 'idle', 'interrupted');
  block.release();
  reads.close();
});

test('an answer that is whole, or that the relay itself has done with, broke nothing', async t => {
  still(t);
  for (const kind of ['mkv', 'mp4']) {
    // Read up to somewhere in the middle: the relay closes it, and that is done
    // before the response to the player is.
    const one = film[kind]({gops:20, sizes:[60000, 9000]}), half = await opened(t, one, {container:kind}), arm = half.arm();
    const {end} = http.ServerResponse.prototype, slow = t.mock.method(http.ServerResponse.prototype, 'end', function (...rest) { if (this.getHeader('Access-Control-Allow-Origin')) setTimeout(() => end.apply(this, rest), 60); else end.apply(this, rest); });
    const closed = [], ours = onBreak(t, 'close', response => { if (!response.complete) closed.push(arm.ends().length); });
    // A player that does not hang up as soon as it has all.
    const {port, pathname} = new URL(half.url), socket = net.connect(+port, '127.0.0.1');
    socket.on('error', () => {}).resume().write(`GET ${pathname} HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=0-${one.samples[200].offset}\r\n\r\n`);
    await until(() => closed.length, 'the relay to close it');
    await sleep(80);
    socket.destroy();
    ours.mock.restore(); slow.mock.restore();
    assert.deepEqual(closed, [0], 'closed by the relay, and nothing ended');
    await settle();
    assert.deepEqual([arm.number(frameTime(100)), arm.ends(), proof(half.arm()).answer], [100, [], 'one'], kind);
    // Whole, while the player holds back what is left, and after.
    const all = await opened(t, one, {container:kind, gate:n => n ? sleep(40) : null}), whole = all.arm(), reads = player(all.url, '0-');
    await until(() => whole.ask({seconds:frameTime(100)}).status === 'hit', 'a picture');
    await reads.all();
    await sleep(30);
    assert.deepEqual([whole.number(frameTime(100)), whole.ends()], [100, []]);
    // An answer to the app that breaks off is not this one.
    const heard = [], mock = onBreak(t, 'aborted', () => heard.push(whole.ends().length)), other = player(all.url, `${one.samples[100].offset}-`, APP);
    await other.to(1000);
    other.close();
    await until(() => heard.length, 'the break');
    mock.mock.restore();
    assert.deepEqual([heard, whole.number(frameTime(100)), whole.ends()], [[0], 100, []]);
    half.close(); all.close();
  }
});

test('a response that finishes within end() is shown once, and one held back is shown to no later watcher', async t => {
  const one = tiny(), source = await origin(t, one);
  const open = async () => { const relay = await openRelay(source.url, 'video/x-matroska', null, 'Velvo', {fastStart:true}); t.after(() => relay.close()); return relay; };
  const watch = relay => { const seen = []; let detach; relay.watch(given => { assert.equal(given.sole(), true); detach = given.detach; return {observe(from, bytes) { seen.push([from, from + bytes.length, given.through()]); }, reset() {}, stop() {}}; }); return {seen, detach}; };
  const all = [[0, one.file.length, one.file.length]];
  let relay = await open(), first = watch(relay);
  const real = http.ServerResponse.prototype.end, sync = t.mock.method(http.ServerResponse.prototype, 'end', function (...rest) { const out = real.apply(this, rest); if (this.getHeader('Access-Control-Allow-Origin')) this.listeners('finish').at(-1).call(this); return out; });
  await read(relay.url, '0-');
  sync.mock.restore();
  await settle();
  assert.deepEqual(first.seen, all);
  // Replaced, or withdrawn, while the end was held back.
  relay = await open(); first = watch(relay);
  const hold = withheld(t, 'end'), reads = player(relay.url, '0-');
  await until(() => hold.held.length, 'the end of the response');
  first.detach();
  const second = watch(relay);
  hold.release();
  await reads.all();
  await settle();
  assert.deepEqual([first.seen, second.seen], [[], []]);
  await read(relay.url, '0-');
  await settle();
  assert.deepEqual(second.seen, all, 'only what it saw itself');
});

test('a header or index the player did not get in full is no proof', async t => {
  still(t);
  const one = tiny(), skipped = await opened(t, one, {container:'mkv'}), arm = skipped.arm();
  assert.ok((await read(skipped.url, `${one.header}-`)).equals(one.file.subarray(one.header)));
  await settle();
  assert.equal(arm.number(frameTime(4)), 'undelivered', 'it began at the first cluster');
  await read(skipped.url, '0-', APP);
  assert.equal(arm.number(frameTime(4)), 'undelivered', 'the app is not the player');
  await read(skipped.url, `0-${one.header - 2}`);
  await settle();
  assert.equal(arm.number(frameTime(4)), 'undelivered', 'one byte is missing');
  await read(skipped.url, `${one.header - 1}-${one.header - 1}`);
  await settle();
  assert.equal(arm.number(frameTime(4)), 4, 'and there it is');
  // It stays so for a later arm, which needs only the video.
  const again = skipped.arm();
  await read(skipped.url, `${one.header}-`);
  await settle();
  assert.equal(again.number(frameTime(4)), 4);
  // Each in turn, with a gap in front.
  const gaps = await opened(t, one, {container:'mkv'}), late = gaps.arm();
  for (const range of ['1-', `${one.header - 20}-${one.header + 20}`]) await read(gaps.url, range);
  await settle();
  assert.equal(late.number(frameTime(4)), 'undelivered');
  // An index of an MP4: from its second byte on, all from the first answer.
  const long = front(), part = await opened(t, long), last = part.arm();
  assert.ok((await read(part.url, '1-')).equals(long.file.subarray(1)));
  await settle();
  assert.equal(part.source.answers.length, 1);
  assert.equal(last.number(frameTime(100)), 'undelivered');
  await read(part.url, '0-0');
  await settle();
  assert.equal(last.number(frameTime(100)), 'undelivered', 'known only in order, from the first byte on');
});

test('an MP4 also needs the header of its media data to have reached the player', async t => {
  still(t);
  const one = front();
  let through = 0;
  const capture = createFrameCapture({container:'mp4', single:false, sole:() => true, through:() => through, total:one.file.length, held:() => [],
    index:() => ({state:'whole', bytes:one.file.subarray(0, one.header), mediaData:{start:one.header + 8, end:one.file.length}})});
  await sleep(50);
  capture.observe(one.header + 8, one.file.subarray(one.header + 8));
  for (const [place, wanted] of [[one.header, 'undelivered'], [one.header + 7, 'undelivered'], [one.header + 8, undefined]]) { through = place; assert.equal(capture.take(frameTime(100)).reason, wanted, String(place)); }
});

// ---- a question on its way

test('parts and the confirmation of an answer are refused once a byte came from elsewhere', async t => {
  still(t);
  for (const kind of ['mkv', 'mp4']) for (const how of ['another answer', 'given up', 'interrupted']) {
    const one = film[kind]({gops:20, sizes:[700000, 60000]}), cut = one.samples[300].offset;
    let release, broken;
    const held = new Promise(resolve => { release = resolve; }), breaks = new Promise(resolve => { broken = resolve; });
    const on = await opened(t, one, {container:kind, breakAt:how === 'interrupted' ? cut : null, gate:(n, at) => !n && at > cut - 48000 && at < cut ? (how === 'interrupted' ? breaks : held) : null});
    const arm = on.arm(), reads = player(on.url, '0-');
    await until(() => arm.ask({seconds:frameTime(200)}).status === 'hit', 'a picture');
    const reply = arm.ask({seconds:frameTime(200)});
    assert.ok(reply.parts > 2);
    const collect = () => { arm.ask({seconds:frameTime(200)}); for (let part = 1; part < reply.parts; part++) assert.equal(arm.ask({part}).status, 'hit'); };
    if (how !== 'given up') collect();       // all that is left is the confirmation
    if (how === 'another answer') {
      const second = read(on.url, `${one.samples[250].offset}-${one.samples[250].offset + 5}`);
      await settle();
      assert.equal(on.source.answers.length, 1, 'no second upstream request while the first is gated');
      release();
      assert.ok((await reads.all()).equals(one.file));
      assert.ok((await second).equals(one.file.subarray(one.samples[250].offset, one.samples[250].offset + 6)));
    }
    if (how === 'given up') reads.close();
    if (how === 'interrupted') broken();
    await until(() => arm.ends().length, 'the end');
    for (const payload of [{confirm:true}, {part:1}, {seconds:frameTime(200)}, {id:2, seconds:frameTime(200)}]) {
      const late = arm.ask(payload);
      assert.deepEqual([late.status, late.reason, 'data' in late], ['miss', 'stale', false], how + JSON.stringify(payload));
    }
    release(); broken(); reads.close();
    on.close();
  }
});

test('armed again within the same answer: nothing from before, and an old arm gets nothing', async t => {
  still(t);
  const one = front({gops:40, sizes:[60000, 9000]}), on = await opened(t, one), first = on.arm(), reads = player(on.url, '0-');
  await reads.to(one.samples[200].offset);
  await settle();
  assert.equal(first.number(frameTime(100)), 100);
  const second = on.arm();
  first.cancel();
  assert.deepEqual([first.number(frameTime(100)), second.number(frameTime(100))], ['stale', 'pending']);
  await reads.all();
  await settle();
  assert.deepEqual([second.number(frameTime(100)), second.number(frameTime(800)), first.number(frameTime(800))], ['missing', 800, 'stale']);
  // The end of the file has been read. A seek to anywhere is another answer.
  await read(on.url, `${one.samples[480].offset}-`);
  assert.deepEqual([second.number(frameTime(800)), second.ends()], ['stale', ['second-answer']]);
  // An MKV has no way back in but its first cluster, which only a second answer has.
  const film = mkv({gops:40, gop:24}), other = await opened(t, film, {container:'mkv'}), before = other.arm();
  await read(other.url, '0-');
  const after = other.arm();
  before.cancel();
  assert.deepEqual([after.first.event, after.number(frameTime(100))], ['armed', 'missing']);
  await read(other.url, '0-');
  assert.deepEqual([after.number(frameTime(100)), after.ends()], ['stale', ['second-answer']]);
});

test('a write that was still waiting for the player belongs to no later arm, and another answer meanwhile ends that one', async t => {
  const one = front({gops:40, sizes:[300000, 60000]}), source = await origin(t, one), relay = await openRelay(source.url, 'video/mp4', null, 'Velvo', {fastStart:true}), ends = [];
  t.after(() => relay.close());
  const watch = () => { const seen = []; relay.watch(given => { assert.deepEqual([given.single, given.sole()], [false, true]); return {observe(from, bytes) { seen.push([from, from + bytes.length]); }, reset(reason) { ends.push(reason); }, stop() {}}; }); return seen; };
  // A staged write's callback is held from the moment the relay makes the
  // write, until released here and the socket really took it. So a write of
  // the old watcher is pending at the handoff however much the player already
  // holds and however the loopback buffers fill, and later writes stay
  // pending while the single upstream connection finishes the first answer
  // for the next read.
  const realWrite = http.ServerResponse.prototype.write;
  const held = {old:[], later:[]};
  let stage = 'pass';
  const mockWrite = t.mock.method(http.ServerResponse.prototype, 'write', function (bytes, enc, cb) {
    if (stage === 'pass' || typeof cb !== 'function' || !this.getHeader('Access-Control-Allow-Origin')) return realWrite.call(this, bytes, enc, cb);
    const hold = {taken:false, error:undefined, released:false, called:false};
    const go = () => { if (hold.taken && hold.released && !hold.called) { hold.called = true; cb(hold.error); } };
    hold.release = () => { hold.released = true; go(); };
    held[stage].push(hold);
    return realWrite.call(this, bytes, enc, error => { hold.taken = true; hold.error = error; go(); });
  });
  const reads = player(relay.url, '0-');
  let detach = null;
  const old = [];
  relay.watch(given => { detach = given.detach; return {observe(from, bytes) { old.push(from + bytes.length); }, reset() { assert.fail('it was over'); }, stop() {}}; });
  await reads.to(200000);
  await until(() => old.length > 1, 'initial writes observed');
  stage = 'old';
  // Read on, a little at a time, until the relay has made a write for the old
  // watcher: it does as soon as the player takes enough, wherever it stood.
  for (let want = reads.length() + 65536; !held.old.length && !reads.over(); want += 65536) await reads.to(want);
  assert.ok(held.old.length > 0, 'a pending write callback for the old watcher');
  detach();
  stage = 'later';
  const seen = watch();
  // Pending callbacks from the old watcher never reach the new watcher.
  for (const hold of held.old.splice(0)) hold.release();
  assert.deepEqual(seen, [], 'pending old writes never reach the later watcher');
  const second = read(relay.url, `${one.samples[50].offset}-${one.samples[50].offset + 10}`);
  await settle();
  assert.equal(source.answers.length, 1, 'no second upstream request until the first drains');
  assert.ok((await reads.all()).equals(one.file));
  mockWrite.mock.restore();
  assert.ok((await second).equals(one.file.subarray(one.samples[50].offset, one.samples[50].offset + 11)));
  assert.deepEqual([ends, seen], [['second-answer'], []], 'before a byte of it was shown to anyone');
  for (const hold of held.later.splice(0)) hold.release();
  await settle();
  assert.ok(!seen.length || seen[0][0] >= old[old.length - 1]);
});

// ---- a strong tag, as ever

test('with a strong tag a break counts when the relay reads on, as ever', async t => {
  still(t);
  for (const kind of ['mkv', 'mp4']) {
    const one = film[kind]({gops:20, sizes:[60000, 9000]}), cut = one.samples[300].offset;
    let release, heard = 0;
    const held = new Promise(resolve => { release = resolve; });
    const on = await caught(t, one, {container:kind, tag:'"film"', gate:(n, at) => !n && at >= cut ? held : null}), arm = on.arm(), reads = player(on.url, '0-');
    await until(() => arm.ask({seconds:frameTime(200)}).status === 'hit', 'a picture');
    await settle();
    const block = blocked(t), mock = onBreak(t, 'aborted', () => { heard++; });
    release();
    await until(() => block.waiting.size, 'a write');
    await settle();
    on.first.destroy(BROKEN);
    await until(() => heard, 'the break');
    mock.mock.restore();
    assert.deepEqual([arm.number(frameTime(200)), arm.ends()], [200, []], kind);
    block.release();
    assert.ok((await reads.all()).equals(one.file));
    assert.deepEqual(arm.ends(), ['reset']);
    assert.equal(on.arm().first.event, 'armed');
    on.close();
  }
});

test('with a strong tag a failed write ends that response, and no picture', async t => {
  still(t);
  const one = front({gops:20, sizes:[60000, 9000]}), on = await opened(t, one, {tag:'"film"'}), arm = on.arm();
  await read(on.url, '0-');
  await settle();
  const mock = t.mock.method(http.ServerResponse.prototype, 'end', () => { throw BROKEN; });
  assert.equal(await read(on.url, '0-4000'), null);
  mock.mock.restore();
  assert.deepEqual([arm.number(frameTime(100)), arm.ends(), proof(on.arm()).basis], [100, [], 'tag']);
});


test('a strong tag goes on as before, over many answers, and never by the other way', async t => {
  still(t);
  for (const kind of ['mkv', 'mp4']) {
    const one = film[kind]({gops:20}), cut = one.samples[200].offset + 100, on = await opened(t, one, {container:kind, tag:'"film"', last:n => n ? Infinity : cut - 1}), arm = on.arm();
    assert.deepEqual(proof(arm), {basis:'tag', tag:'strong', index:'fresh', resource:'same', answer:'one'});
    assert.ok((await read(on.url, '0-')).equals(one.file));
    assert.equal(on.source.answers.length, 2);
    for (const number of [100, 200, 300]) assert.equal(arm.number(frameTime(number)), number);
    assert.deepEqual([arm.ends(), proof(on.arm()).answer], [[], 'second-answer'], 'it says so, and no more');
  }
  // Short and late indexes, as before.
  for (const one of [movie({gops:8, gop:24}), movie({gops:8, gop:24, pad:PAD})]) {
    const on = await opened(t, one, {tag:'"film"'}), arm = on.arm();
    for (const range of [`0-${one.samples[70].offset}`, `${one.samples[70].offset + 1}-`]) await read(on.url, range);
    assert.equal(arm.number(frameTime(100)), 100);
  }
  // Another address ends it, although all the player got was one answer.
  const one = front({gops:40, sizes:[60000, 9000]}), on = await opened(t, one, {tag:'"film"', address:n => n ? '/other' : '/media'}), arm = on.arm(), reads = player(on.url, '0-'), real = Date.now;
  await reads.to(one.samples[200].offset);
  Date.now = () => real() + 13000;
  try {
    const appRead = read(on.url, `${one.samples[300].offset}-${one.samples[300].offset + 5}`, APP);
    await settle();
    assert.equal(on.source.answers.length, 1, 'no second upstream request until the first drains');
    assert.ok((await reads.all()).equals(one.file));
    assert.ok((await appRead).equals(one.file.subarray(one.samples[300].offset, one.samples[300].offset + 6)));
  } finally { Date.now = real; }
  assert.deepEqual([arm.ends(), on.arm().first.reason, proof(on.arm())], [['resource'], 'no-validator', {basis:'none', tag:'strong', index:'fresh', resource:'address', answer:'one'}]);
  reads.close();
});

// ---- limits and what is said

test('the same limits hold: codec, timeline, ring, too much work', async t => {
  still(t);
  for (const [name, one, container, reason] of [['HEVC', mkv({gops:4, gop:24, codec:'V_MPEGH/ISO/HEVC'}), 'mkv', 'codec'], ['a late start', mkv({gops:4, gop:24, ticks:i => 40 + Math.round(i * 1000 / 24)}), 'mkv', 'start'],
    ['another codec', front({sampleType:'hvc1'}), 'mp4', 'codec'], ['a delay', front({edit:null}), 'mp4', null]]) {
    const on = await opened(t, one, {container}), arm = on.arm();
    assert.ok((await read(on.url, '0-')).equals(one.file), name);
    await settle();
    const said = arm.ends()[0] || arm.first.reason;
    if (reason) assert.equal(said, reason, name); else assert.ok(said, name);
    assert.equal(arm.number(frameTime(30)), 'stale', name);
  }
  const large = front({gops:60, sizes:[900000, 90000]}), source = await origin(t, large), relay = await openRelay(source.url, 'video/mp4', null, 'Velvo', {fastStart:true});
  t.after(() => relay.close());
  let end = null;
  const capture = relay.watch(given => createFrameCapture({...given, onEnd(reason) { end = reason; }}));
  assert.ok(large.file.length > 40 * 1048576);
  await read(relay.url, '0-');
  const stats = capture.stats();
  assert.ok(end === null && stats.evicted > 0 && stats.maxMemory <= 24 * 1048576 + 200000);
  assert.deepEqual([capture.take(frameTime(30)).reason, capture.take(frameTime(1430)).reason], ['missing', undefined]);
  relay.close();
  assert.deepEqual([end, capture.stats().memory], ['stopped', 0]);
});

test('withdrawn, closed or unclaimed, everything is let go', async t => {
  const one = front(), on = await opened(t, one), arm = on.arm(), taken = [];
  await read(on.url, '0-');
  assert.equal(arm.number(frameTime(100)), 100);
  arm.cancel();
  taken.push(arm.number(frameTime(100)));
  const next = on.arm();
  await settle();
  taken.push(next.number(frameTime(100)));
  on.close();
  taken.push(next.number(frameTime(100)), next.ends()[0]);
  assert.deepEqual(taken, ['stale', 'missing', 'stale', 'stopped']);
});

test('what the service says about it is a few fixed words', async t => {
  still(t);
  const words = {basis:['tag', 'answer', 'none'], tag:['strong', 'weak', 'malformed', 'absent'], index:['fresh', 'remembered', 'late'], resource:['same', 'address', 'tag'],
    answer:['one', 'short-index', 'short-opening', 'remembered-index', 'no-index', 'released', 'prepared', 'second-answer', 'index-filled', 'interrupted', 'aborted']};
  for (const [one, options] of [[film.mkv(), {container:'mkv', tag:'W/"secret-77"'}], [front(), {tag:'secret-77'}], [movie({gops:3, gop:24}), {tag:'"secret-77"'}]]) {
    const on = await opened(t, one, options), arm = on.arm();
    assert.deepEqual(Object.keys(proof(arm)), Object.keys(words));
    for (const [name, value] of Object.entries(proof(arm))) assert.ok(words[name].includes(value), name + ' ' + value);
    assert.ok(!/secret|127\.0|movie/.test(JSON.stringify(arm.replies)));
    on.close();
  }
});

test('what the relay holds of another answer is not shown to one that lives on the first', async t => {
  const one = front(), source = await origin(t, one), relay = await openRelay(source.url, 'video/mp4', null, 'Velvo', {fastStart:true, warmSeconds:0});
  t.after(() => relay.close());
  await read(relay.url, `0-${one.header - 1}`);
  await until(() => source.answers.length > 1, 'the prepared range');
  await sleep(50);
  const pieces = [];
  relay.watch(given => { pieces.push(given.held().length); assert.equal(given.sole(), true); pieces.push(given.held().length); return null; });
  assert.deepEqual(pieces, [1, 0]);
});

test('a watcher that does not live on one answer, as for speech, goes on over many', async t => {
  const one = front(), cut = one.samples[60].offset, source = await origin(t, one, {last:n => n ? Infinity : cut - 1}), relay = await openRelay(source.url, 'video/mp4', null, 'Velvo', {fastStart:true}), seen = [];
  t.after(() => relay.close());
  let stopped = 0;
  relay.watch(given => { assert.equal(given.single, false); return {observe(from, bytes) { seen.push(bytes.length); }, reset() { assert.fail('nothing broke off'); }, stop() { stopped++; }}; });
  assert.ok((await read(relay.url, '0-')).equals(one.file));
  assert.deepEqual([seen.reduce((sum, n) => sum + n, 0), stopped, relay.proof().answer], [one.file.length, 0, 'second-answer']);
});
