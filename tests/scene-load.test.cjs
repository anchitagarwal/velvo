'use strict';
// The work of following a Matroska file, against what a busy TV does to the
// clock (service/frame-capture.js), on films shaped as the HEVC film that ended
// with 'load' on a TV. All of it is synthetic (scene-load-fixture.cjs). Every
// answer is the picture on screen or none: too much work ends the capture.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {hevc, slice, unit, MAIN, MAIN10} = require('./hevc-fixture.cjs');
const {mkv, el, num} = require('./mkv-video-fixture.cjs');
const {random} = require('./relay-frame-fixture.cjs');
const {DELAY, PIECE, MIB, C3, PROBES, SHOWN, film, fellowship, shown, tv, steady, startup, filling, burst, uneven, again, step, delivering, busy, stall, both} = require('./scene-load-fixture.cjs');
const {EventEmitter} = require('node:events');
const {APP} = require('./luna-fixture.cjs');
const {ADDRESS, NAME} = require('./scene-facts-tls.cjs');
const frameSession = require('../service/frame-session');
const sceneFacts = require('../service/scene-facts');
const {createFrameCapture, createBudget} = require('../service/frame-capture');

const WORK = ['stage', 'limit', 'ageMs', 'calls', 'limited', 'slow', 'stepped', 'waited', 'deferred', 'setups', 'maxPending', 'kept', 'cpuMs', 'maxMs', 'setupMs', 'maxLagMs', 'lastMs',
  'lastSteps', 'windowMs', 'extraMs'];
function plain(work) {
  assert.deepEqual(Object.keys(work), WORK);
  for (const name of WORK.slice(2)) assert.ok(Number.isSafeInteger(work[name]) && work[name] >= 0 && work[name] <= 1e9, name);
  for (const name of ['stage', 'limit']) assert.ok(work[name] === null || /^[a-z]{1,8}$/.test(work[name]), name);
  return work;
}
// The pieces one by one, with the questions asked after each: an answer is
// the picture on screen, or none. Gives the run. Asked only while no picture
// waits, which would be work in itself (behind, below).
function honest(run, name, pieces) {
  for (const [at, from, to] of pieces) {
    run.wait(at).deliver(at, from, to);
    if (run.capture.stats().pending) continue;
    run.probes().forEach((answer, i) => assert.ok(typeof SHOWN[name][i] === 'number' ? answer === SHOWN[name][i] || typeof answer === 'string' : typeof answer === 'string', `${name}: ${answer} at ${PROBES[i]}`));
  }
  return run.wait();
}
// How it ended: all of the pictures, or a capture that ended for its load and
// gives none.
function outcome(run, name) {
  const work = plain(run.capture.summary()), probes = run.probes();
  if (run.end === null) { assert.deepEqual(probes, SHOWN[name]); return 'shown'; }
  assert.deepEqual([run.end, probes.every(answer => answer === 'ended'), run.jobs.length], ['load', true, 0]);
  assert.ok(['setup', 'follow', 'look'].includes(work.stage) && ['steps', 'time', 'budget', 'lag', 'pending', 'behind'].includes(work.limit), JSON.stringify(work));
  assert.deepEqual(work, run.work, 'what the end told is what is known after it');
  return `${work.stage} ${work.limit}`;
}

// ---- the original failure

test('with a clock that stands still, the pictures are the ones on screen, of each kind', () => {
  for (const name of ['main', 'main10', 'avc']) {
    const run = tv(film(name)).play(steady(film(name))).wait();
    assert.deepEqual([run.end, run.probes()], [null, SHOWN[name]], name);
    plain(run.capture.summary());
  }
});

test('one step of 11 ms of the clock, in the header or in the first piece, ends nothing, unless it is in the middle of following', () => {
  // With sound of 128 kbit/s in place of 384, the first 64 KiB hold more than
  // 64 elements, so the clock is read in the middle of following them. A step
  // there ends it, at the next read after following (pictures to look at) or at
  // the end of the call it does not.
  const small = hevc({record:MAIN, delay:DELAY, ...C3, sound:512}), dry = tv(small).deliver(0, ...steady(small)[0].slice(1));
  const ends = Array.from({length:dry.inPiece}, (_, i) => tv(small, {cost:log => log.pieces === 1 && log.inPiece === i + 1 ? 11 : 0}).play(steady(small)).wait());
  assert.deepEqual(ends.map(run => run.end ? [run.end, run.work.stage, run.work.limit, run.work.lastSteps] : run.probes()), [SHOWN.main, ['load', 'follow', 'time', 64], SHOWN.main, SHOWN.main]);
  for (const name of ['main', 'main10', 'avc']) {
    // How often the clock is read while the header is read, and in the first 64 KiB.
    const plainRun = tv(film(name)), header = plainRun.reads;
    plainRun.play(steady(film(name)).slice(0, 1));
    const first = plainRun.reads;
    assert.ok(header >= 2 && first > header, `${header} reads, then ${first}`);
    const runs = Array.from({length:first + 1}, (_, i) => tv(film(name), {cost:step(i + 1, 11)}).play(steady(film(name))).wait());
    assert.deepEqual(runs.map(run => [run.end, run.probes()]), runs.map(() => [null, SHOWN[name]]), `${name}: the step at read 1 to ${first + 1}`);
    assert.ok(runs.every(run => !run.jobs.length), 'nothing is left to do');
    // The step in the header has it read again. Later it is a slow call
    // that did all of its work: none of those reads is in the middle of following.
    const tries = runs.map(run => plain(run.capture.summary()).setups);
    assert.ok(tries.slice(1, header - 1).every(count => count === 2) && tries.slice(header).every(count => count === 1), tries.join());
  }
});

test('0.32 ms for each read in a piece, all pieces at once: more than the rolling second allows, so it ends, and no answer is wrong on the way', () => {
  for (const name of ['main', 'main10', 'avc']) {
    const run = honest(tv(film(name), {cost:delivering(0.32)}), name, burst(film(name)));
    assert.equal(outcome(run, name), 'follow budget', name);
    assert.ok(run.work.windowMs >= 40 && run.work.cpuMs < 48, JSON.stringify(run.work));
  }
});

test('as a player starts on a busy TV, and with uneven pieces: the pictures on screen, or an end for the load, never a wrong one', () => {
  // A TV that is busy with other work: a read now and then 4 to 34 ms after
  // the one before. Where that falls in the middle of following, or the
  // rolling second has no room left for it, the capture ends.
  const outcomes = {};
  for (const name of ['main', 'main10', 'avc']) for (let seed = 1; seed <= 3; seed++) {
    const r = random(seed * 7 + name.length);
    for (const [kind, pieces] of [['startup', startup(film(name))], ['uneven', uneven(film(name), r)]]) {
      const key = `${kind}: ${outcome(honest(tv(film(name), {cost:busy(r)}), name, pieces), name)}`;
      outcomes[key] = (outcomes[key] || 0) + 1;
    }
  }
  assert.deepEqual(outcomes, {'startup: shown':5, 'startup: follow time':3, 'startup: follow budget':1, 'uneven: shown':2, 'uneven: follow time':6, 'uneven: follow budget':1});
});

test('the 4 MiB the relay prepared, cold: over 8 ms half way it ends, at its end it is slow and the pictures wait', () => {
  for (const name of ['main', 'main10']) {
    // 15 ms a read in the 4 MiB: the first read in the middle of following is 15 ms on.
    const half = tv(film(name), {cost:log => log.pieces === 2 && log.delivering ? 15 : 0}).play(startup(film(name))).wait();
    assert.equal(outcome(half, name), 'follow time', name);
    assert.deepEqual([half.work.lastSteps, half.work.lastMs], [64, 30], 'it ended at the first read');
    // 30 ms between the last two reads of that call: all of it was followed.
    const dry = tv(film(name)).play(startup(film(name)).slice(0, 2)), last = dry.inPiece;
    const end = tv(film(name), {cost:log => log.pieces === 2 && log.inPiece === last ? 30 : 0}).play(startup(film(name))).wait();
    assert.equal(outcome(end, name), 'shown', name);
    const work = end.capture.summary();
    assert.ok(work.slow === 1 && work.maxMs === 30 && work.waited >= 1 && work.maxPending >= 90, JSON.stringify(work));
    assert.ok(work.maxLagMs > 1000 && work.maxLagMs < 1100, `the pictures waited for the second to have room: ${work.maxLagMs} ms`);
  }
});

test('work that never lets up ends it within a second, and says so, as of after that call', () => {
  const run = tv(film('main'), {cost:delivering(3)});
  for (const piece of steady(film('main'), 16384)) if (run.deliver(piece[0], piece[1], piece[2]).end) break;
  assert.equal(run.end, 'load');
  const work = plain(run.work);
  assert.deepEqual([work.stage, work.limit, work.waited > 0], ['follow', 'budget', true]);
  assert.ok(work.ageMs < 1000 && work.cpuMs <= 48 && work.windowMs >= 40, JSON.stringify(work));
  assert.deepEqual(work, run.capture.summary());
  assert.deepEqual([run.jobs.length, run.ask(8.1)], [0, 'ended']);
});

// ---- the extra of the start (the H.264 film of the C3)

// 0.15 ms a read in a piece: some 0.34 ms a call with a picture to look at, as
// on the C3 as it started. A capture of a relay shares its budget, the rolling
// second and the extra of the start, with all others of that relay
// (frame-session.js); one without has a second of its own and no extra.
const C3_COST = delivering(0.15), MAX_CALL = 8;
const started = (film, budget, more = {}) => tv(film, {cost:C3_COST, create:options => createFrameCapture(budget ? {...options, budget} : options), ...more});
// The pieces, and after every 50th of them while no picture waits, the
// picture at each of times, which is the one on screen or none.
function truthful(run, film, pieces, times) {
  pieces.forEach(([at, from, to], i) => {
    run.wait(at).deliver(at, from, to);
    if (i % 50 || run.capture.stats().pending) return;
    for (const seconds of times) { const answer = run.ask(seconds); assert.ok(answer === film.at(seconds) || typeof answer === 'string', `${answer} at ${seconds}`); }
  });
  return run.wait();
}
const shift = (pieces, by) => pieces.map(([at, from, to]) => [at + by, from, to]);

test('as the H.264 film of the C3 starts, the rolling second alone ends it as it did there, and the extra of the start carries it to the pictures on screen, early and later', () => {
  const film = fellowship(), pieces = filling(film), times = [2.1, 30.1];
  const alone = truthful(started(film), film, pieces, times), work = plain(alone.work);
  assert.deepEqual([alone.end, work.stage, work.limit, work.extraMs], ['load', 'follow', 'budget', 0]);
  assert.ok(work.ageMs < 1500 && work.windowMs >= 40 && work.kept > 90 && work.maxPending > 30, JSON.stringify(work));
  const shared = createBudget(), carried = started(film, shared);
  let early = null;
  pieces.forEach(([at, from, to]) => {
    carried.wait(at).deliver(at, from, to);
    if (early === null && at >= 2500 && !carried.capture.stats().pending) early = [at, carried.ask(2.1)];
  });
  carried.wait();
  const after = plain(carried.capture.summary());
  // Asked 2.5 s after the first byte, while the player still takes 6 times the rate of the film.
  assert.deepEqual([carried.end, early[1], carried.ask(2.1), carried.ask(30.1)], [null, film.at(2.1), film.at(2.1), film.at(30.1)]);
  assert.ok(early[0] < 2600, `asked at ${early[0]} ms`);
  // It began with the first bytes followed, and is never more than 40 ms in any second until a second after its end.
  assert.ok(shared.until > 10000 && shared.until < 10001, String(shared.until));
  assert.ok(after.extraMs > 40 && after.extraMs <= 40 * 11 && after.maxLagMs < 1000 && after.windowMs < 40, JSON.stringify(after));
});

test('the extra of the start ends by its time and rolls off: work spent of it is carried past its end, more than the rolling second allows then ends after it, and it is given once', () => {
  const film = fellowship(100), times = [2.1, 30.1];
  // The player takes 6 times the rate of the film until 10.3 s: at 10 s the
  // second holds more than 40 ms, and it goes on.
  const shared = createBudget(), past = started(film, shared), pieces = filling(film, {ahead:60});
  let before = null, extra = null;
  for (const [at, from, to] of pieces) {
    past.wait(at).deliver(at, from, to);
    if (before === null && at > 9900) before = past.capture.summary().windowMs;
    if (extra === null && at > shared.until + 50) extra = past.capture.summary().extraMs;
  }
  past.wait();
  assert.ok(before > 40, `${before} ms in the second before its end`);
  assert.deepEqual([past.end, past.capture.summary().extraMs, past.ask(2.1), past.ask(30.1)], [null, extra, film.at(2.1), film.at(30.1)]);
  // Until 16.9 s: with the 40 ms after its end, the pictures wait more than
  // 6 s and that ends it, after the extra, not at its end.
  const longer = truthful(started(film, createBudget()), film, filling(film, {ahead:100}), times), work = plain(longer.work);
  assert.deepEqual([longer.end, work.stage, work.limit], ['load', 'look', 'lag']);
  assert.ok(work.ageMs > 10250 && work.ageMs < 17000, String(work.ageMs));
  // A later capture of the same relay, after a break or another arm, has
  // none, nor one whose clock went back to before that end. One of another
  // relay, with a budget of its own, has it.
  const later = shared.until + 5000, again = started(film, shared, {time:later}).play(shift(filling(film), later)).wait();
  assert.deepEqual([again.end, again.work.stage, again.work.limit, again.work.extraMs, shared.until > 10000 && shared.until < 10001, shared.over], ['load', 'follow', 'budget', 0, true, true]);
  const back = started(film, shared, {time:7000}).play(shift(filling(film), 7000)).wait();
  assert.deepEqual([back.end, back.work.limit, back.work.extraMs], ['load', 'budget', 0]);
  const other = started(film, createBudget(), {time:later}).play(shift(filling(film), later)).wait();
  assert.deepEqual([other.end, other.ask(30.1)], [null, film.at(30.1)]);
});

test('a clock that goes back ends the extra of the start for good, before its end too, and the rolling second keeps what it had', () => {
  const film = fellowship(), budget = createBudget(), first = started(film, budget, {time:3000});
  first.play(shift(filling(film).slice(0, 60), 3000));
  const until = budget.until, spent = budget.total;
  assert.ok(until > 13000 && until < 13001 && !budget.over && first.capture.stats().extraMs > 0, String(until));
  first.capture.reset();
  // Another capture of the relay with a clock 1 s behind: no extra, from now on.
  const back = started(film, budget, {time:2000}).play(shift(filling(film).slice(0, 2), 2000));
  assert.deepEqual([budget.over, budget.until, back.capture.stats().extraMs], [true, until, 0]);
  assert.ok(budget.total >= spent, 'what was spent stays');
  back.capture.reset();
  const ahead = started(film, budget, {time:4000}).play(shift(filling(film), 4000)).wait();
  assert.deepEqual([ahead.end, ahead.work.limit, ahead.work.extraMs], ['load', 'budget', 0]);
});

test('within a call the clock reads later than as it began, and that is no clock that went back: a call that follows a big piece and then looks at pictures keeps the extra', () => {
  // Pieces of 256 KiB: following one reads the clock, and pictures wait to be
  // looked at after it in the same call.
  const film = fellowship(), budget = createBudget(), run = started(film, budget);
  const pieces = filling(film, {piece:262144}).filter(([time]) => time < 3000);
  run.play(pieces);
  const stats = run.capture.stats();
  assert.ok(pieces.length > 15 && stats.kept > 0 && stats.maxPending > 0, JSON.stringify(stats));
  assert.deepEqual([budget.over, stats.active, budget.until !== null, stats.extraMs > 0], [false, true, true, true]);
});

test('a call across the end of the extra: what came after it is counted as the 40 ms, and is checked against them as it goes', () => {
  // The first bytes at 0, so the extra ends at 10 s. Calls that bring bytes
  // played before take only what their last read of the clock costs.
  const film = fellowship(), make = cost => { const budget = createBudget(), run = tv(film, {cost, create:options => createFrameCapture({...options, budget})}); run.deliver(0, 0, PIECE); return {run, budget}; };
  // 6 ms from 2 ms before the end: 2 of them are extra, 4 are counted after it.
  const {run:split, budget:one} = make(log => log.delivering && log.pieces === 2 && log.inPiece === 2 ? 6 : 0);
  split.deliver(9998, 0, 1024);
  const at = split.capture.stats();
  split.deliver(10005, 1024, 2048);
  assert.deepEqual([one.until, one.over, at.extraMs, split.capture.stats().windowMs], [10000, true, 2, 4]);
  // 40 ms of extra end at 8.95 s and leave the second at 9.95 s, 36 ms that
  // are not stay until 10.05 s. A piece that takes 3 ms twice from 9.998 s on
  // has the 80 ms before the end, and only the 40 after it: at 10.004 s it
  // comes to 40, and that ends it there, in the middle of following.
  const big = 65536 + MIB, costs = {2:40, 3:36}, pieceCost = log => log.delivering && log.pieces === 4 && (log.inPiece === 2 || log.inPiece === 3) ? 3 : 0;
  const {run:across} = make(log => log.delivering && costs[log.pieces] && log.inPiece === 2 ? costs[log.pieces] : pieceCost(log));
  across.deliver(8900, 0, 1024).deliver(9010, 1024, 2048);
  assert.equal(across.capture.stats().extraMs, 40);
  across.deliver(9998, PIECE, big);
  assert.deepEqual([across.end, across.work.stage, across.work.limit, across.work.extraMs, across.work.lastMs], ['load', 'follow', 'budget', 42, 6]);
  // Without the 36 ms the same piece is followed to its end.
  const {run:room} = make(log => log.delivering && log.pieces === 2 && log.inPiece === 2 ? 40 : log.delivering && log.pieces === 3 && (log.inPiece === 2 || log.inPiece === 3) ? 3 : 0);
  room.deliver(8900, 0, 1024).deliver(9998, PIECE, big);
  assert.equal(room.end, null);
});


// An arm of the app for the relay of session, on a TV whose clock begins at
// time, and what the app hears: armed, and how it ended (frame-session.js
// tells it).
function armAt(film, session, time) {
  const replies = [], message = {uniqueToken:'t' + Math.random(), payload:{}, respond(reply) { replies.push(reply); }};
  const run = tv(film, {cost:C3_COST, time, create:options => {
    let made = null;
    session.relay.watch = make => made = make(options);
    frameSession.arm(session, message);
    return made;
  }});
  return Object.assign(run, {replies});
}
const told = run => run.replies.map(reply => reply.event === 'end' ? `end ${reply.reason} ${reply.work.limit} ${reply.work.extraMs}` : reply.returnValue === false ? `refused ${reply.reason} ${reply.work.limit} ${reply.work.extraMs}` : reply.event);
const relay = () => ({relay:{proof:() => ({basis:'tag'}), forgetIndex() {}}});

test('every capture of one relay shares one extra of the start, whatever ended the one before; another relay has its own (frame-session.js)', () => {
  const film = fellowship(), own = relay(), arm = (session, time) => armAt(film, session, time);
  const first = arm(own, 0).play(filling(film)).wait();
  assert.ok(first.capture.summary().extraMs > 40);
  // The origin broke off, and the app arms again later.
  first.capture.reset();
  const later = 15000, second = arm(own, later).play(shift(filling(film), later)).wait();
  assert.deepEqual([told(first), told(second)], [['armed', `end reset null ${first.capture.summary().extraMs}`], ['armed', 'end load budget 0']]);
  // Replaced by another arm before its film came: none either.
  const third = arm(own, 2 * later), fourth = arm(own, 2 * later).play(shift(filling(film), 2 * later)).wait();
  assert.deepEqual([told(third), told(fourth)], [['armed', 'end stopped null 0'], ['armed', 'end load budget 0']]);
  // A relay opened anew, as for the next playback.
  const fresh = arm(relay(), later).play(shift(filling(film), later)).wait();
  assert.deepEqual([told(fresh), fresh.ask(30.1)], [['armed'], film.at(30.1)]);
});

test('arms of one relay in its first second, each after a break, share one rolling second and one extra: none starts with its own, and a clock that went back gets none (frame-session.js)', () => {
  // 120 pieces at once at each, then the origin breaks off.
  const film = fellowship(), own = relay(), runs = [];
  for (const time of [0, 220, 440, 660]) {
    const run = armAt(film, own, time);
    for (const [, from, to] of filling(film).slice(0, 120)) if (!run.capture.stats().active) break; else run.deliver(time, from, to);
    runs.push(run);
    run.capture.reset();
  }
  const stats = runs.map(run => run.capture.stats()), extra = stats.reduce((sum, one) => sum + one.extraMs, 0), work = stats.reduce((sum, one) => sum + one.cpuMs, 0);
  // All within one second: 40 ms of extra, 80 in all and the last call over it.
  assert.ok(stats[0].extraMs > 20 && extra <= 40 + 1e-9 && work <= 80 + MAX_CALL, JSON.stringify(stats.map(one => [one.cpuMs, one.extraMs, one.windowMs])));
  assert.ok(stats[1].windowMs > stats[0].windowMs && stats[2].windowMs > stats[1].windowMs, 'each counts in the second of the ones before');
  // The last one stops for the rolling second, as it is armed or as it goes.
  assert.match(told(runs[3]).slice(-1)[0], /^(end|refused) load budget 0$/);
  // After the end of the extra, and then with a clock 4 s behind it.
  for (const time of [11000, 7000]) {
    const run = armAt(film, own, time);
    for (const [, from, to] of filling(film).slice(0, 120)) if (run.capture.stats().active) run.deliver(time, from, to);
    assert.equal(run.capture.stats().extraMs, 0, String(time));
    run.capture.reset();
  }
});

// ---- what is kept, and for how long

test('nothing of the sound or the subtitles is kept, only the video, however late it is looked at', () => {
  const main = film('main'), video = main.samples.reduce((sum, item) => sum + item.bytes.length, 0);
  assert.ok(main.file.length > 10 * video, 'mostly sound');
  // 30 ms in a call that only read the clock: no picture is looked at for a
  // second, while all of the film comes.
  for (const cost of [() => 0, stall(2, 30)]) {
    const run = tv(main, {cost}).play([burst(main)[0], again(0), ...burst(main).slice(1)]), stats = run.capture.stats();
    assert.ok(stats.maxMemory <= Math.ceil(video / MIB) * MIB + 65536, `${stats.maxMemory} bytes for ${video} of video`);
    if (stats.pending) assert.ok(stats.pending > 600 && run.ask(8.1) === 'behind', `${stats.pending} wait`);
    run.wait();
    assert.deepEqual([run.end, run.probes()], [null, SHOWN.main]);
  }
});

test('large pictures in large pieces, and a copy that takes too long', () => {
  const big = hevc({record:MAIN10, delay:DELAY, ...C3, gops:4, sample:(item, own) => item.key ? Buffer.concat([unit(slice(item.number ? 21 : 20, item.number, 3900000, own))]) : null});
  for (const piece of [PIECE, 4 * MIB]) {
    const run = tv(big, {cost:() => 0.01}).play(steady(big, piece)).wait();
    assert.deepEqual([run.end, PROBES.slice(0, 1).map(run.ask)], [null, [194]], `pieces of ${piece}`);
    assert.ok(run.capture.stats().maxMemory <= 24 * MIB);
  }
  // The clock is read after each 256 KiB of a picture: 1 ms for each of those
  // in a picture of 3.9 MB is too long for one call.
  const copy = tv(big, {cost:delivering(1)}).play(steady(big, 4 * MIB));
  assert.deepEqual([copy.end, copy.work.stage, copy.work.limit], ['load', 'follow', 'time']);
  assert.ok(copy.work.lastSteps < 64 && copy.work.lastMs === 10, JSON.stringify(copy.work));
  const huge = hevc({record:MAIN10, ...C3, gops:2, sample:item => item.number === 96 ? unit(slice(21, 96, 4 * MIB, random(1))) : null});
  assert.equal(tv(huge).play(steady(huge, 4 * MIB)).wait().end, 'oversized', 'as before');
});

test('pictures wait for a while and in a number, never longer or more', () => {
  // 30 ms spent at once, and a clock that stands still after it: no picture
  // is looked at for a second, so they pile up, of a film with thousands.
  const many = mkv({gops:50, gop:100, sizes:[300, 60], sound:40, perCluster:100}), pieces = burst(many);
  const piled = tv(many, {cost:stall(2, 30)}).play([pieces[0], again(0), ...pieces.slice(1)]);
  assert.deepEqual([piled.end, piled.work.stage, piled.work.limit, piled.work.maxPending], ['load', 'follow', 'pending', 4096]);
  assert.equal(piled.jobs.length, 0);
  // An event loop that does not get to them for 7 s.
  const main = film('main'), steadily = steady(main), late = tv(main, {cost:stall(2, 30)});
  late.deliver(0, ...steadily[0].slice(1)).deliver(0, ...again(0).slice(1)).deliver(0, ...steadily[1].slice(1));
  assert.deepEqual([late.end, late.capture.stats().pending > 0, late.jobs.length], [null, true, 1]);
  late.deliver(7000, ...steadily[2].slice(1));
  assert.deepEqual([late.end, late.work.stage, late.work.limit, late.jobs.length], ['load', 'look', 'lag', 0]);
  assert.ok(late.work.maxLagMs > 6000);
  // A ring too small for what waits in it.
  const small = tv(main, {capacity:MIB / 4, cost:stall(2, 30)}).play([burst(main)[0], again(0), ...burst(main).slice(1)]);
  assert.deepEqual([small.end, small.ask(8.1)], [null, 'behind']);
  small.wait();
  assert.deepEqual([small.end, small.work.stage, small.work.limit], ['load', 'look', 'behind']);
});

test('pictures that wait are looked at again at once only while the rolling second has room, however slow each try is', () => {
  // The first piece leaves its pictures to a call of their own (11 ms at its
  // look). Each read of the clock in a call that comes later takes so long:
  // each of those runs out of time, and is followed by another at once only
  // while the rolling second, with it, has room. Then the next comes once it
  // has room again, until the pictures waited too long.
  const main = film('main');
  for (const cost of [9, 11, 16, 50]) {
    const run = tv(main, {cost:log => !log.pieces ? 0 : log.delivering ? stall(1, 11)(log) : cost});
    run.deliver(0, 0, PIECE).wait(950);
    assert.ok(run.ran <= 1 && run.capture.stats().pending > 0 && run.jobs.length === 1 && run.jobs[0].due >= 1000, `${cost} ms: ${run.ran} calls, then one at ${run.jobs[0].due}`);
    run.wait();
    assert.deepEqual([run.end, run.work.stage, run.work.limit, run.jobs.length], ['load', 'look', 'lag', 0], `${cost} ms`);
    assert.ok(run.ran <= 12 && run.ran === run.work.deferred && run.work.waited >= run.ran - 6, `${cost} ms: ${JSON.stringify(run.work)}, ${run.ran} calls`);
  }
  // One that was to come at once gives way, once a call in between spent the
  // rolling second (30 ms at its look).
  const pieces = steady(main), crowded = tv(main, {cost:log => log.pieces === 1 && log.inPiece === 2 ? 9 : log.pieces === 2 && log.inPiece === 2 ? 30 : 0});
  crowded.deliver(0, ...pieces[0].slice(1));
  assert.deepEqual([crowded.jobs.length, crowded.jobs[0].due, crowded.capture.stats().pending > 0], [1, crowded.time, true], 'at once');
  crowded.deliver(0, ...again(0).slice(1));
  assert.deepEqual([crowded.jobs.length, crowded.jobs[0].due >= 1000, crowded.capture.summary().windowMs], [1, true, 39], 'once the second has room');
  crowded.play(pieces.slice(1)).wait();
  assert.deepEqual([crowded.end, crowded.probes()], [null, SHOWN.main]);
});

test('bytes from elsewhere end it while following, whatever was done before in that call or the one before', () => {
  const main = film('main'), elsewhere = () => Buffer.alloc(9 * MIB);
  // The header waits for another try, which these bytes make at once.
  const header = tv(main, {cost:step(2, 11)});
  header.capture.observe(main.file.length, elsewhere());
  assert.deepEqual([header.end, header.work.stage, header.work.limit, header.work.setups], ['no-anchor', 'follow', null, 2]);
  // After a call that looked at pictures.
  const looked = tv(main, {cost:stall(1, 9)}).deliver(0, ...steady(main)[0].slice(1)).wait();
  assert.equal(looked.ran, 1);
  looked.capture.observe(main.file.length, elsewhere());
  assert.deepEqual([looked.end, looked.work.stage, looked.work.limit], ['no-anchor', 'follow', null]);
});

// ---- no answer while a picture waits

// A film with a picture that cannot be (number 50 at 0.2 s) or is no picture,
// in pieces: up to the two pictures before it, after the IDR picture of its
// group, and the rest.
function flawed(kind, flaw, more = {}) {
  const make = kind === 'hevc' ? hevc : mkv, film = make({gops:4, gop:24, sound:0, subtitles:false, ...more,
    ...flaw === 'timing' ? {ticks:n => n === 50 ? 200 : Math.round(n * 1000 / 24)} : {sample:item => item.number === 50 ? unit(Buffer.alloc(8)) : null}});
  const at = film.samples.findIndex(item => item.number === 50), cut = film.samples[at - 2].offset - 16;
  return {film, cut, rest:film.samples[at + 1].offset + film.samples[at + 1].bytes.length};
}

test('an answer waits until every picture that arrived was looked at, of AVC and HEVC: a later one may tell that it is wrong', () => {
  for (const kind of ['avc', 'hevc']) for (const flaw of ['timing', 'malformed']) {
    const {film, cut} = flawed(kind, flaw), label = `${kind} ${flaw}`;
    // The rolling second spent (30 ms), so that what comes waits to be looked at.
    const waits = tv(film, {cost:stall(2, 30)}).deliver(0, 0, cut);
    assert.equal(waits.ask(0.2), 4, label);
    waits.deliver(1, ...again(0).slice(1)).deliver(2, cut, film.file.length);
    assert.ok(waits.capture.stats().pending > 3, label);
    assert.deepEqual([waits.ask(0.2), waits.ask(0.9), waits.capture.current(), waits.end], ['behind', 'behind', false, null], label);
    waits.wait();
    assert.deepEqual([waits.end, waits.ask(0.2), waits.capture.current()], [flaw, 'ended', false], label);
    // No time left in the call that followed it (9 ms at its first look): the
    // question looks at them first, which ends it.
    const asked = tv(film, {cost:stall(2, 9)}).deliver(0, 0, cut);
    assert.equal(asked.ask(0.2), 4, label);
    asked.deliver(1, cut, film.file.length);
    assert.deepEqual([asked.end, asked.capture.stats().pending > 3, asked.jobs.length], [null, true, 1], label);
    assert.deepEqual([asked.ask(0.2), asked.end, asked.jobs.length], ['ended', flaw, 0], label);
    // The same as the answer is confirmed.
    const confirmed = tv(film, {cost:stall(2, 9)}).deliver(0, 0, cut);
    confirmed.deliver(1, cut, film.file.length);
    assert.deepEqual([confirmed.capture.current(), confirmed.end], [false, flaw], label);
  }
  // A picture whose time cannot be, on its way: its time is looked at once
  // all before it were, whole or not.
  const {film, cut} = flawed('avc', 'timing'), at = film.samples.find(item => item.number === 50).offset;
  const early = tv(film).deliver(0, 0, cut).deliver(1, cut, at + 1);
  assert.equal(early.end, 'timing');
});

// What the app and scene-facts.js get (frame-session.js), on the TV of tv().
function armed(film, {cost, hevc = false, capacity} = {}) {
  const replies = [], message = {uniqueToken:'t' + Math.random(), payload:{hevc}, respond(reply) { replies.push(reply); }};
  const own = {relay:{proof:() => ({basis:'tag'}), forgetIndex() {}}};
  const run = tv(film, {cost, hevc, capacity, create:options => {
    let made = null;
    own.relay.watch = make => made = make(options);
    frameSession.arm(own, message);
    return made;
  }});
  const ask = payload => { const got = []; frameSession.frame(own, {payload:{arm:replies[0].arm, ...payload}, respond:reply => got.push(reply)}); return got[0]; };
  return {run, own, replies, ask, still:(seconds, gone = () => {}) => frameSession.still(own, {arm:replies[0].arm, id:1, seconds}, gone)};
}

test('no part of an answer, no confirmation and no picture from the Mac while a picture waits, and asking may end it', () => {
  // AVC, an answer in two parts.
  for (const flaw of ['timing', 'malformed']) {
    const {film, cut, rest} = flawed('avc', flaw, {sizes:[250000, 9000]});
    // Waits for the rolling second: no next part, no confirmation. An arm
    // has the extra of the start (frame-session.js), so 70 ms, more than it
    // lets pictures be looked at (60).
    const waits = armed(film, {cost:stall(2, 70)});
    waits.run.deliver(0, 0, cut);
    const first = waits.ask({id:1, seconds:0.2});
    assert.deepEqual([waits.replies[0].event, first.status, first.parts], ['armed', 'hit', 2], flaw);
    waits.run.deliver(1, ...again(0).slice(1)).deliver(2, cut, rest);
    assert.deepEqual(waits.ask({id:1, part:1}), {returnValue:true, status:'miss', id:1, reason:'behind'}, flaw);
    assert.equal(waits.ask({id:1, confirm:true}).reason, 'stale', 'that answer is gone');
    // All parts were collected before what waits came.
    const whole = armed(film, {cost:stall(2, 70)});
    whole.run.deliver(0, 0, cut);
    assert.deepEqual([whole.ask({id:1, seconds:0.2}).status, whole.ask({id:1, part:1}).status], ['hit', 'hit']);
    whole.run.deliver(1, ...again(0).slice(1)).deliver(2, cut, rest);
    assert.deepEqual(whole.ask({id:1, confirm:true}), {returnValue:true, status:'miss', id:1, reason:'behind'}, flaw);
    whole.run.wait();
    assert.deepEqual([whole.replies.length, whole.replies[1].event, whole.replies[1].reason, whole.own.frames], [2, 'end', flaw, null]);
    // Asking for the next part looks at what waits, which ends it: the app
    // hears of the end first, and the part is a miss.
    const ends = armed(film, {cost:stall(2, 9)});
    ends.run.deliver(0, 0, cut);
    assert.equal(ends.ask({id:1, seconds:0.2}).status, 'hit');
    ends.run.deliver(1, cut, rest);
    assert.deepEqual([ends.ask({id:1, part:1}).reason, ends.replies[1].event, ends.replies[1].reason, ends.run.jobs.length], ['ended', 'end', flaw, 0]);
    assert.equal(ends.ask({id:1, confirm:true}).reason, 'stale');
  }
  // HEVC: ready() says whether the picture from the Mac may be used.
  for (const flaw of ['timing', 'malformed']) {
    const {film, cut, rest} = flawed('hevc', flaw);
    const gone = [], waits = armed(film, {cost:stall(2, 70), hevc:true});
    waits.run.deliver(0, 0, cut);
    assert.equal(waits.replies[0].remote, true);
    const found = waits.still(0.2, () => gone.push('gone'));
    assert.ok(found.body && found.pictures > 0, flaw);
    waits.run.deliver(1, ...again(0).slice(1)).deliver(2, cut, rest);
    assert.deepEqual([found.ready(), gone, waits.ask({id:1, confirm:true}).reason], [false, [], 'stale'], flaw);
    const ends = armed(film, {cost:stall(2, 9), hevc:true});
    ends.run.deliver(0, 0, cut);
    const later = ends.still(0.2, () => gone.push('gone'));
    ends.run.deliver(1, cut, rest);
    assert.deepEqual([later.ready(), gone, ends.replies[1].event, ends.replies[1].reason], [false, [], 'end', flaw], flaw);
    assert.deepEqual(ends.still(0.2), {reason:'stale'});
  }
  // Nothing waits: all as before.
  const {film, cut} = flawed('avc', 'timing', {sizes:[250000, 9000]}), fine = armed(film);
  fine.run.deliver(0, 0, cut);
  assert.deepEqual([fine.ask({id:1, seconds:0.2}).status, fine.ask({id:1, part:1}).status, fine.ask({id:1, confirm:true}).status], ['hit', 'hit', 'confirmed']);
});

// ---- what arrives after an answer

// scene-facts.js with a Mac over no network, for the picture at 0.18 s of an
// arm of armed(): go() is its 100 Continue, back() its reply, the picture of
// that very moment.
function mac(at) {
  const log = {requests:0, sent:0, reply:null, stamp:null};
  const out = Object.assign(new EventEmitter(), {write(bytes) { log.sent += bytes.length; return true; }, destroy() {}, flushHeaders() {}, end() {}});
  const payload = {arm:at.replies[0].arm, id:1, seconds:0.18, host:ADDRESS, name:NAME, port:8765, ca:'', token:'s'.repeat(43), binding:'synthetic', video:1};
  sceneFacts.create(() => { log.requests++; return out; }, 1000).still({sender:APP, isSubscription:true, payload, respond:reply => log.reply = reply}, gone => {
    const found = frameSession.still(at.own, payload, gone);
    log.stamp = found.stamp;
    return found;
  });
  log.go = () => { out.emit('continue'); return log; };
  log.back = () => {
    const response = Object.assign(new EventEmitter(), {statusCode:200, headers:{'content-type':'application/json'}});
    out.emit('response', response);
    response.emit('data', Buffer.from(JSON.stringify({v:1, binding:'synthetic', still:{stamp:log.stamp, width:320, height:133, jpeg:Buffer.from([255, 216, 255, 255, 217]).toString('base64')}})));
    response.emit('end');
    return log;
  };
  return log;
}

// The film of the picture at 0.18 s (#4, shown from 0.167 s, once #5 is
// there), in a group of 24 that is open. What comes next, #9, #7 and #8, has
// #8 at the time of #4, between #4 and #5, or as no picture. Or #8 between #4
// and #5 is on its way, with its time known (split), its block in a block
// group (group), or where it belongs after an element no one knows (unknown).
const AFTER = {
  same:{time:167, why:'timing'}, between:{time:190, why:'timing'}, malformed:{why:'malformed'},
  split:{time:175, why:'behind'}, unknown:{why:'missing'}, group:{time:175, why:'missing'}
};
function afterward(flaw) {
  const {time} = AFTER[flaw] || {};
  const film = hevc({gops:3, gop:24, ticks:n => n === 8 && time ? time : Math.round(n * 1000 / 24), sample:item => flaw === 'malformed' && item.number === 8 ? unit(Buffer.alloc(8)) : null,
    block:(item, plain) => item.number !== 8 ? null : flaw === 'unknown' ? [el('4bad', Buffer.alloc(3)), plain] : flaw === 'group' ? [el('a0', el('a1', plain.subarray(plain.length - item.bytes.length - 4)))] : null});
  const eight = film.samples.find(item => item.number === 8);
  return {film, cut:film.samples[7].offset - 10, to:flaw === 'split' ? eight.offset - 1 : film.samples[10].offset - 10};
}

test('a picture that arrives after an answer and shows it was wrong: no video leaves for the Mac, the picture from it is not used, and it is not confirmed', () => {
  // Each while the Mac is asked to take the video, as it goes, or after the
  // picture came back, looked at at once or in a call of their own later
  // (9 ms at the first look).
  for (const flaw of [null, ...Object.keys(AFTER)]) for (const when of ['handshake', 'sending', 'back']) for (const later of [false, true]) {
    const {film, cut, to} = afterward(flaw), label = `${flaw} ${when} ${later ? 'later' : 'at once'}`;
    const at = armed(film, {hevc:true, cost:later ? stall(2, 9) : () => 0});
    at.run.deliver(0, 0, cut);
    const asked = mac(at), arrive = () => {
      at.run.deliver(1, cut, to);
      assert.equal(at.run.capture.stats().pending > 0, later, label);
    };
    if (when === 'handshake') arrive();
    asked.go();
    if (when === 'sending') arrive();
    if (asked.sent) asked.back();
    if (when === 'back') arrive();
    const confirmed = at.ask({id:1, confirm:true}), {reply} = asked;
    const why = flaw === 'malformed' ? later ? 'ended' : 'stale' : flaw && AFTER[flaw].why;
    if (!flaw) {
      assert.deepEqual([asked.sent > 5000, reply.returnValue, reply.still.seconds, confirmed.status, at.run.capture.take(0.18).seconds], [true, true, 0.167, 'confirmed', 0.167], label);
    } else if (when === 'back') {
      assert.deepEqual([asked.sent > 5000, reply.returnValue, confirmed.status, confirmed.reason], [true, true, 'miss', why], label);
    } else {
      // The video left only if it was in time for that, and offered says so.
      assert.deepEqual([asked.sent > 5000, reply, confirmed.reason], [when === 'sending', {returnValue:false, errorText:'Scene facts unavailable', reason:why, ...when === 'sending' ? {offered:true} : {}}, 'stale'], label);
      if (when === 'handshake') assert.equal(asked.sent, 0, label);
    }
    if (flaw === 'malformed') assert.deepEqual([at.replies[1].event, at.replies[1].reason, at.own.frames], ['end', 'malformed', null], label);
    else if (flaw) assert.equal(at.run.capture.take(0.18).reason, why, `${label}: a new question says the same`);
    assert.equal(asked.requests, 1, 'no other request');
  }
});

test('a picture on its way counts once its block says that it is of the video, wherever that block is cut, and one later than the answer changes nothing', () => {
  // #8 between #4 and #5, at the time of #4, of #5 or of #9, or where it
  // belongs. Its block: a3, two bytes of size, the track, two of time, the
  // flags. Cut anywhere from its first byte to its last.
  for (const time of [175, 167, 208, 375, 333]) {
    const film = hevc({gops:3, gop:24, ticks:n => n === 8 ? time : Math.round(n * 1000 / 24)});
    const eight = film.samples.find(item => item.number === 8), at = eight.offset, end = at + eight.bytes.length, cut = film.samples[7].offset - 10;
    assert.deepEqual([film.file[at - 7], film.file[at - 4]], [0xa3, 0x81]);
    for (let to = at - 7; to <= end; to = to === at + 2 ? end - 1 : to + 1) {
      const run = tv(film).deliver(0, 0, cut);
      assert.equal(run.ask(0.18), 4);
      run.deliver(1, cut, to);
      // Up to its track nothing is known. Then its time is not, then it is.
      const why = to <= at - 4 ? null : to <= at - 2 || time !== 333 && to < end ? 'behind' : time !== 333 ? 'timing' : null;
      assert.deepEqual([run.capture.lapsed(), run.ask(0.18)], [why, why || 4], `${time} cut at ${to - at}`);
    }
  }
  // AVC: its groups are closed when they answer. One on its way in the next
  // is looked at as soon as its time is known, and if that cannot be it ends.
  for (const time of [175, 1125]) {
    const film = mkv({gops:3, gop:24, ticks:n => n === 27 ? time : Math.round(n * 1000 / 24)});
    const one = film.samples.find(item => item.number === 27), at = one.offset, end = at + one.bytes.length, cut = at - 7;
    assert.equal(film.file[cut], 0xa3);
    for (let to = cut + 1; to <= end; to = to === at + 2 ? end - 1 : to + 1) {
      const run = tv(film).deliver(0, 0, cut);
      assert.equal(run.ask(0.18), 4);
      run.deliver(1, cut, to);
      const ends = time === 175 && to >= at - 1;
      assert.deepEqual([run.end, run.ask(0.18)], ends ? ['timing', 'ended'] : [null, 4], `${time} cut at ${to - at}`);
    }
  }
  // A leading picture of the next group on its way does not touch the group
  // before, and one whose time cannot be ends it.
  for (const time of [917, 175]) {
    const film = hevc({open:2, gops:3, gop:24, ticks:n => n === 22 ? time : Math.round(n * 1000 / 24)});
    const one = film.samples.find(item => item.number === 22), run = tv(film).deliver(0, 0, one.offset + 1);
    assert.deepEqual([run.end, run.ask(0.18)], time === 175 ? ['timing', 'ended'] : [null, 4], `leading at ${time}`);
  }
});

// The picture n in a block group, in place of a simple block: the same
// track, time and video, without flags, which are reserved there.
const grouped = n => (item, plain) => {
  if (item.number !== n) return null;
  const body = Buffer.from(plain.subarray(plain.length - item.bytes.length - 4));
  body[3] = 0;
  return [el('a0', el('a1', body))];
};

test('a leading picture in a block group loses the group before it, at a new question and at each of the three gates; in a simple block it does not', () => {
  // Open groups: #24 begins the second, #22 and #23 come after it and are
  // shown before it. The picture at 0.18 s (#4), then the rest of the film
  // during the handshake, while the video goes, or after the picture came back.
  for (const n of [null, 22]) for (const when of ['handshake', 'sending', 'back']) {
    const film = hevc({open:2, gops:3, gop:24, block:n && grouped(n)}), cut = film.samples[7].offset - 10, label = `${n ? 'in a block group' : 'simple'} ${when}`;
    const at = armed(film, {hevc:true});
    at.run.deliver(0, 0, cut);
    const asked = mac(at), arrive = () => at.run.deliver(1, cut, film.file.length);
    if (when === 'handshake') arrive();
    asked.go();
    if (when === 'sending') arrive();
    if (asked.sent) asked.back();
    if (when === 'back') arrive();
    const confirmed = at.ask({id:1, confirm:true}), {reply} = asked;
    if (!n) assert.deepEqual([reply.returnValue, confirmed.status], [true, 'confirmed'], label);
    else if (when === 'back') assert.deepEqual([reply.returnValue, confirmed.status, confirmed.reason], [true, 'miss', 'missing'], label);
    else assert.deepEqual([asked.sent > 0, reply, confirmed.reason], [when === 'sending', {returnValue:false, errorText:'Scene facts unavailable', reason:'missing', ...when === 'sending' ? {offered:true} : {}}, 'stale'], label);
    // A new question: the next groups answer either way.
    assert.deepEqual([at.run.capture.take(0.18).reason || 'hit', at.run.capture.take(1.18).reason || 'hit', at.run.capture.take(2.18).reason || 'hit'], [n ? 'missing' : 'hit', 'hit', 'hit'], label);
    assert.equal(asked.requests, 1, 'no other request');
  }
});

// The picture at 0.18 s (#4), then the film up to mid, then the rest: why an
// answer from before counts no more at each, or null, and the same for a new
// question at each, in a run of its own. 4: the answer.
function partway(film, mid) {
  const cut = film.samples[7].offset - 10;
  return [false, true].map(fresh => {
    const run = tv(film).deliver(0, 0, cut), check = () => fresh ? run.ask(0.18) : run.capture.lapsed();
    assert.equal(run.ask(0.18), 4);
    const out = [check(run.deliver(1, cut, mid)), check(run.deliver(2, mid, film.file.length))];
    return fresh ? out : out.map(why => why || 4);
  });
}

test('a picture in a block group on its way holds every answer of a group it may lose, whatever its time, until its kind is known', () => {
  // Leading (#22 at 0.917 s, well after #4 and #5): the group before waits for it.
  for (const n of [null, 22]) {
    const film = hevc({open:2, gops:3, gop:24, block:n && grouped(22)}), one = film.samples.find(item => item.number === 22);
    const out = n ? ['behind', 'missing'] : [4, 4];
    assert.deepEqual(partway(film, one.offset + 1), [out, out], `leading ${n ? 'in a block group' : 'simple'}`);
  }
  // Neither (#8 where it belongs, 0.333 s): the open group waits for it.
  const film = hevc({gops:3, gop:24, block:grouped(8)}), eight = film.samples.find(item => item.number === 8);
  assert.deepEqual(partway(film, eight.offset + 1), [['behind', 'missing'], ['behind', 'missing']]);
  // An entry (#24): the group it would end waits for it, and answers again
  // once it is known as one. It begins no group, so its time is of the group
  // before, after the end of that (leading). The next entry in a simple block
  // begins one that answers.
  const entry = hevc({gops:3, gop:24, block:grouped(24)}), first = entry.samples.find(item => item.number === 24);
  assert.deepEqual(partway(entry, first.offset + 1), [['behind', 4], ['behind', 4]]);
  const ends = tv(entry).play(steady(entry)).wait();
  assert.deepEqual([ends.end, ends.ask(0.18), ends.ask(1.18), ends.ask(2.18)], [null, 4, 'leading', 52]);
});

test('a group of HEVC that may have lost a picture gives no answer: in a block group, after an element no one knows, after its 1,024th, of AVC as before', () => {
  // #8 where it belongs, or between #4 and #5. An answer before it counts no
  // more, nor is a new one given. The next group answers again, and so does
  // one that was whole before.
  for (const flaw of ['unknown', 'group']) for (const time of [333, 175]) {
    const film = hevc({gops:3, gop:24, ticks:n => n === 8 ? time : Math.round(n * 1000 / 24),
      block:(item, plain) => item.number !== 8 ? null : flaw === 'unknown' ? [el('4bad', Buffer.alloc(3)), plain] : [el('a0', el('a1', plain.subarray(plain.length - item.bytes.length - 4)))]});
    const cut = film.samples[7].offset - 10, run = tv(film).deliver(0, 0, cut), label = `${flaw} ${time}`;
    assert.equal(run.ask(0.18), 4);
    run.deliver(1, cut, film.file.length);
    assert.deepEqual([run.end, run.capture.lapsed(), run.ask(0.18), run.ask(0.9), run.ask(1.18), run.ask(2.18)], [null, 'missing', 'missing', 'missing', 28, 52], label);
  }
  // In the second group: the first stays as it was.
  const second = hevc({gops:3, gop:24, block:(item, plain) => item.number === 32 ? [el('4bad', Buffer.alloc(3)), plain] : null}), whole = tv(second).play(steady(second)).wait();
  assert.deepEqual([whole.end, whole.ask(0.18), whole.ask(1.18), whole.ask(2.18)], [null, 4, 'missing', 52]);
  // More pictures than a group may have: it answers until the one after
  // 1,024 of them in decoding order comes. The next one is as long.
  const long = hevc({gops:2, gop:1100}), last = long.samples[1024].offset - 10, crowded = tv(long).deliver(0, 0, last);
  assert.equal(crowded.ask(0.18), 4);
  crowded.deliver(1, last, long.file.length);
  assert.deepEqual([crowded.end, crowded.capture.lapsed(), crowded.ask(0.18), crowded.ask(46.1)], [null, 'missing', 'missing', 'missing']);
  // AVC: such a group never closes, as before, and the next one answers.
  const avc = mkv({gops:3, gop:24, block:(item, plain) => item.number === 8 ? [el('4bad', Buffer.alloc(3)), plain] : null}), plainAvc = tv(avc).play(steady(avc)).wait();
  assert.deepEqual([plainAvc.end, plainAvc.ask(0.18), plainAvc.ask(1.18)], [null, 'missing', 28]);
});

test('an answer whose pictures were pushed out of the ring before it was used counts no more, of AVC and HEVC', () => {
  // AVC: the picture at 0.2 s, in two parts, once its group is closed. Then
  // the rest of the film, in a ring of 1 MiB.
  const avc = mkv({gops:4, gop:24, sizes:[250000, 9000]}), closed = avc.samples.find(item => item.number === 27).offset;
  for (const capacity of [MIB, undefined]) for (const what of ['part', 'confirm']) {
    const at = armed(avc, {capacity}), label = `${capacity ? 'pushed out' : 'kept'}, ${what}`;
    at.run.deliver(0, 0, closed);
    assert.deepEqual([at.ask({id:1, seconds:0.2}).parts, what === 'confirm' && at.ask({id:1, part:1}).status], [2, what === 'confirm' && 'hit'], label);
    at.run.deliver(1, closed, avc.file.length);
    assert.equal(at.run.capture.stats().evicted > 0, !!capacity, label);
    const last = at.ask(what === 'part' ? {id:1, part:1} : {id:1, confirm:true});
    assert.deepEqual([last.status, last.reason], capacity ? ['miss', 'missing'] : [what === 'part' ? 'hit' : 'confirmed', undefined], label);
  }
  // HEVC, in a ring of 64 KiB, up to #60: the first picture of the group is pushed out.
  const hv = hevc({gops:4, gop:24}), cut = hv.samples[7].offset - 10, more = hv.samples[60].offset;
  for (const capacity of [65536, undefined]) {
    const at = armed(hv, {capacity, hevc:true});
    at.run.deliver(0, 0, cut);
    const found = frameSession.still(at.own, {arm:at.replies[0].arm, id:1, seconds:0.18}, () => assert.fail('let go without gone()'));
    assert.ok(found.body, 'found');
    at.run.deliver(1, cut, more);
    assert.deepEqual([found.lapsed(), found.ready(), at.replies.length], capacity ? ['missing', false, 1] : [null, true, 1]);
  }
});

// ---- the end, whenever it comes

test('a stop, a reset or a seek ends all that was to come', () => {
  const main = film('main'), pieces = [burst(main)[0], again(0), ...burst(main).slice(1)];
  for (const how of ['stop', 'reset', 'seek']) {
    const run = tv(main, {cost:stall(2, 30)}).play(pieces.slice(0, 120));
    assert.ok(run.jobs.length === 1 && run.jobs[0].due >= 1050 && run.capture.stats().pending > 0, 'pictures wait for the rolling second');
    if (how === 'stop') run.capture.stop(); else run.capture.reset(how === 'reset' ? 'reset' : 'resource');
    assert.deepEqual([run.end, run.jobs.length, run.capture.stats().pending], [how === 'stop' ? 'stopped' : how === 'reset' ? 'reset' : 'resource', 0, 0]);
    assert.deepEqual([run.work.stage, run.work.limit], [null, null], 'not in its own work');
    const calls = run.capture.stats().calls;
    run.play(pieces.slice(120)).wait();
    assert.deepEqual([run.capture.stats().calls, run.ran, run.ask(8.1)], [calls, 0, 'ended']);
  }
  // While the header waits for another try.
  const run = tv(main, {cost:step(2, 11)});
  assert.deepEqual([run.end, run.jobs.length], [null, 1]);
  run.capture.stop();
  assert.deepEqual([run.end, run.jobs.length, run.wait().ran, run.capture.summary().setups], ['stopped', 0, 0, 1]);
});

// ---- the header

test('the header is tried again when time ran out, at most three times, within the rolling second, and never for its steps', () => {
  const main = film('main');
  // Each try runs out of time: 22 ms each. The third waits for the rolling
  // second, until the first two are a second ago.
  const slow = tv(main, {cost:log => log.pieces ? 0 : 11}).wait();
  assert.deepEqual([slow.end, slow.work.stage, slow.work.limit, slow.work.setups, slow.work.waited, slow.work.lastMs], ['load', 'setup', 'time', 3, 1, 22]);
  assert.ok(slow.work.ageMs > 1050, `${slow.work.ageMs} ms`);
  assert.deepEqual(plain(slow.work), slow.capture.summary(), 'what the end told is what is known after it');
  // The first does, and the first piece of the file comes before the next
  // try: that piece cannot wait, so the try is made at once.
  const pieces = steady(main), forced = tv(main, {cost:step(2, 11)});
  assert.equal(forced.jobs.length, 1);
  forced.deliver(0, ...pieces[0].slice(1));
  assert.deepEqual([forced.end, forced.jobs.length, forced.capture.summary().setups, forced.capture.remote()], [null, 0, 2, true]);
  forced.play(pieces.slice(1)).wait();
  assert.deepEqual(forced.probes(), SHOWN.main);
  // And if that one runs out of time as well, it ends.
  const last = tv(main, {cost:log => log.reads === 2 || stall(1, 11)(log) ? 11 : 0});
  last.deliver(0, ...pieces[0].slice(1));
  assert.deepEqual([last.end, last.work.limit, last.work.setups, last.jobs.length], ['load', 'time', 2, 0]);
  // Or if it comes while the rolling second has no room.
  const spent = tv(main, {cost:log => log.pieces ? 0 : 11}).wait(500);
  assert.deepEqual([spent.capture.summary().setups, spent.capture.summary().waited, spent.jobs.length], [2, 1, 1]);
  spent.deliver(500, ...pieces[0].slice(1));
  assert.deepEqual([spent.end, spent.work.stage, spent.work.limit, spent.work.setups, spent.jobs.length], ['load', 'setup', 'budget', 2, 0]);
  // Too many elements are too many at once.
  const nothing = count => Buffer.alloc(count * 2, Buffer.from('ec80', 'hex'));
  const crowded = mkv({gops:2, gop:12, tracks:Array.from({length:4095}, (_, i) => el('ae', num('d7', i + 4), num('83', 33))), extras:[nothing(13500)]});
  const steps = tv(crowded, {header:crowded.header + 16});
  assert.deepEqual([steps.end, steps.work.stage, steps.work.limit, steps.work.setups, steps.jobs.length], ['load', 'setup', 'steps', 1, 0]);
  // A file that is not one of these is refused for that, not for its load.
  const timing = tv(hevc({record:MAIN10, ...C3, gops:1, delay:30000000}));
  assert.deepEqual([timing.end, timing.work.stage, timing.work.limit], ['edits', 'setup', null]);
});

// ---- what the app is told (frame-session.js)

test('the app hears that it is armed once the header was read, or that it is refused, and why it ended, in numbers and words', () => {
  // The first try runs out of time: the answer waits for the next, which says
  // where the pictures are to be made, and what both took.
  const own = armed(film('main'), {cost:step(2, 11), hevc:true});
  assert.equal(own.replies.length, 0);
  own.run.wait();
  assert.deepEqual(own.replies.map(reply => [reply.event, reply.remote, reply.work.setups, reply.work.slow, reply.work.lastMs <= 1, reply.proof.basis]), [['armed', true, 2, 1, true, 'tag']]);
  assert.deepEqual(plain(own.replies[0].work), own.run.capture.summary(), 'as of after the call that read it');
  own.run.capture.reset('reset');
  assert.deepEqual([own.replies[1].event, own.replies[1].reason, plain(own.replies[1].work).stage], ['end', 'reset', null], 'not in its own work');
  // Every try runs out of time, the last a second later: refused then, as at
  // once, with the proof and the work of all three.
  const refused = armed(film('main'), {cost:log => log.pieces ? 0 : 11, hevc:true});
  assert.equal(refused.replies.length, 0);
  refused.run.wait();
  assert.deepEqual(refused.replies.map(reply => [reply.returnValue, reply.errorText, reply.reason, reply.work.stage, reply.work.limit, reply.work.setups, reply.proof.basis]),
    [[false, 'Frames unavailable', 'load', 'setup', 'time', 3, 'tag']]);
  assert.deepEqual(refused.replies[0].work, refused.run.capture.summary());
  assert.equal(refused.own.frames, null);
  // A capture that ended before the arm, as playback began: the refusal tells of it.
  const early = {relay:{proof:() => ({basis:'tag'}), forgetIndex() {}}}, first = [];
  tv(film('main'), {cost:() => 11, create:options => {
    let made = null;
    early.relay.watch = make => made = make(options);
    frameSession.attach(early, true);
    return made;
  }}).wait();
  frameSession.arm(early, {uniqueToken:'t', payload:{hevc:true}, respond:reply => first.push(reply)});
  assert.deepEqual([first[0].returnValue, first[0].reason, first[0].work.limit, first[0].work.setups], [false, 'load', 'time', 3]);
  // MP4 says nothing of this.
  assert.equal(createFrameCapture({container:'mp4', single:true, total:10, index:() => ({state:'partial', bytes:Buffer.alloc(1)}), held:() => []}).summary(), null);
});
