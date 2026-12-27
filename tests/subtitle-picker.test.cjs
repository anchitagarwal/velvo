// Picking an English subtitle: timing evidence, ranking, the download limit
// and its records, and the player around them. All captions are synthetic,
// every request is answered by a fake and the clock is manual.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const f = require('./subtitle-picker-fixture.cjs');
const {FILM, PAL, LINES, references, move, fast, render, script, player} = f;

const plain = value => JSON.parse(JSON.stringify(value));

// ---- evidence and ranking

function module_(matcher) {
  const App = {}, timers = new Map(), clock = {now:1e12};
  let id = 0;
  const context = vm.createContext({App, window:{}, Date:class extends Date { static now() { return clock.now; } },
    setTimeout(fn, delay) { timers.set(++id, {fn, at:clock.now + (delay || 0)}); return id; }, clearTimeout(n) { timers.delete(n); }});
  for (const name of ['subtitle-sync', 'subtitle-picker']) vm.runInContext(fs.readFileSync('app/js/' + name + '.js', 'utf8'), context);
  if (matcher) App.subtitleSync.find = matcher(context);
  const wait = ms => {
    const end = clock.now + ms;
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]); clock.now = Math.max(clock.now, due[1].at); due[1].fn();
    }
    clock.now = end;
  };
  return {App, P:App.subtitlePicker, wait, timers, clock};
}
const order = (a, b) => b.downloads - a.downloads || a.id - b.id;
function judge(cues, lists = references(), duration = FILM) {
  const m = module_(), answers = [];
  m.P.check(cues, lists, duration, result => answers.push(result));
  m.wait(60000);
  assert.equal(answers.length, 1);
  assert.equal(m.timers.size, 0, 'no timer is left');
  return plain(answers[0]);
}
const judged = {};
const verdict = name => judged[name] || (judged[name] = judge({moved:() => move(f.good, 11.3), fast:() => fast(f.good), farfast:() => fast(f.good, 11.1)}[name]?.() || f[name]));

test('the measured shapes: aligned files match, moved scenes, drift, a partial file and another film do not', () => {
  assert.deepEqual(['scenes', 'drifting', 'partial', 'unrelated'].map(name => verdict(name)),
    [{state:'changes'}, {state:'changes'}, {state:'partial'}, {state:'weak'}]);
  assert.deepEqual([verdict('good').state, verdict('good').tenths, verdict('good').rate], ['match', 0, 1]);
  assert.deepEqual([verdict('moved').tenths, verdict('moved').rate], [113, 1]);
  assert.deepEqual([verdict('fast').tenths, verdict('fast').rate], [0, PAL]);
  assert.ok(verdict('good').score > verdict('fair').score + 0.05, 'noisier and thinner captions score lower');
  for (const name of ['good', 'fair', 'moved', 'fast']) assert.ok(verdict(name).score > 0 && verdict(name).score <= 1);
});

test('the best file wins in every order, with native speed and small corrections first among equals', () => {
  const {P} = module_();
  const match = (id, name, downloads = 0) => ({row:{id, downloads}, result:verdict(name)});
  const permute = list => list.length < 2 ? [list] : list.flatMap((x, i) => permute([...list.slice(0, i), ...list.slice(i + 1)]).map(rest => [x, ...rest]));
  const cases = [
    [[match(1, 'fair', 900), match(2, 'good', 5), match(3, 'moved', 500)], 2, 'fit before popularity'],
    [[match(1, 'farfast', 900), match(2, 'fast', 800), match(3, 'moved', 5)], 3, 'native speed'],
    [[match(1, 'farfast', 900), match(2, 'fast', 5)], 2, 'less to correct'],
    [[match(4, 'good', 10), match(5, 'good', 20), match(6, 'good', 20)], 5, 'identical timing: popularity, then id'],
    [[match(1, 'good', 900), {row:null, result:verdict('good')}], undefined, 'the one in use on a tie']
  ];
  for (const [matches, id, label] of cases) for (const shuffled of permute(matches)) assert.equal(P.best(shuffled, order).row?.id, id, label);
  assert.equal(P.best([match(1, 'fair', 900), match(2, 'farfast')], order).row.id, 2, 'a clearly better fit outweighs a correction');
});

test('references: repeats count once, too short or partial ones never, and a contradiction is not trusted', () => {
  const four = references(), eight = [].concat(...Array(8).fill(four));
  const prepare = (lists, duration = FILM) => {
    const m = module_(), out = [];
    let finds = 0;
    const find = m.App.subtitleSync.find;
    m.App.subtitleSync.find = (...args) => { finds++; return find(...args); };
    m.P.prepare(lists, duration, result => out.push(result));
    m.wait(60000);
    assert.equal(out.length, 1);
    return [out[0].state, out[0].lists && out[0].lists.length, finds];
  };
  assert.equal(eight.length, 32);
  assert.deepEqual(prepare(eight), ['ok', 4, 0]);
  assert.deepEqual(prepare([...four, ...[15, 16, 17].map(seed => render(LINES, seed))]), ['ok', 4, 0], 'at most four');
  assert.deepEqual(prepare([]), ['none', undefined, 0]);
  assert.deepEqual(prepare([four[0].slice(0, 60)]), ['sparse', undefined, 0]);
  assert.deepEqual(prepare([four[0].filter(c => c.start < 6336)]), ['sparse', undefined, 0], 'does not reach the end');
  assert.deepEqual(prepare([four[0], move(four[1], 9)]), ['conflict', undefined, 1]);
  assert.deepEqual(prepare([four[0], move(four[1], 9), four[2]]), ['ok', 2, 1], 'the majority');
  assert.deepEqual(prepare([four[0], f.unrelated]), ['ok', 2, 1], 'a commentary contradicts nothing');
});

test('32 tracks with one timing cost one comparison, not 32', () => {
  const m = module_(), lists = Array(32).fill(references(1)[0]), out = [];
  const seen = [];
  m.App.subtitleSync.find = (cues, tracks, duration, cb) => { seen.push(tracks.length); cb({state:'match', tenths:0}); return () => {}; };
  m.P.prepare(lists, FILM, ready => m.P.check(f.good, ready.lists, FILM, result => out.push(result)));
  assert.deepEqual(seen, [1]);
  assert.equal(out[0].state, 'match');
});

// ---- the selection by itself, with instant or held requests

function selection(options = {}) {
  const answers = options.answers || {};
  let finds = 0;
  const m = module_(context => (cues, lists, duration, cb) => {
    const own = cues.slow ? 1e9 : 100, id = context.setTimeout(() => cb(answers[cues.name] || {state:'match', tenths:0}), own);
    finds++;
    return () => context.clearTimeout(id);
  });
  const log = [], out = [], progress = [], kept = [], reserved = [];
  const s = {...m, log, out, progress, kept, reserved, live:true, ready:true, get finds() { return finds; }};
  const rows = options.rows || [1, 2, 3, 4, 5].map(id => ({id, downloads:100 - id}));
  const text = row => { const cues = (options.cues && options.cues[row.id] || f.good).slice(); cues.name = 'f' + row.id; cues.slow = options.slow === row.id; return cues; };
  s.run = m.P.run({
    mode:'auto', duration:FILM, baseline:null, spent:[], limit:3, order,
    references(cb) { log.push('references'); cb('ok', references()); return () => {}; },
    search(cb) { log.push('search'); const id = later(() => cb(null, rows)); return () => { log.push('cancel search'); stop(id); }; },
    download(row, cb) {
      log.push('download ' + row.id);
      const reply = options.replies && options.replies[row.id];
      const id = later(() => reply ? cb('HTTP', null, null, reply) : cb(null, 'text ' + row.id, text(row), {status:200, granted:true, ...(options.info && options.info[row.id])}), options.downloadMs || 50);
      return () => { log.push('cancel download'); stop(id); };
    },
    reserve(row) { if (options.full) return false; reserved.push(row.id); return true; },
    refund(row) { reserved.splice(reserved.indexOf(row.id), 1); },
    held:() => 0, live:() => s.live, ready:() => s.ready, wait() { log.push('wait'); },
    keep(pick) { kept.push(pick.row.id); }, progress(...args) { progress.push(args.filter(x => x !== undefined).join(' ')); },
    done(outcome) { out.push(outcome); }, ...options.on
  });
  function later(fn, ms = 50) { const id = Math.random(); m.timers.set(id, {fn, at:m.clock.now + ms}); return id; }
  function stop(id) { m.timers.delete(id); }
  s.outcome = () => { assert.equal(out.length, 1, 'answers once'); const {state, why, pick} = out[0]; return [state, why, pick && (pick.row ? pick.row.id : 'baseline')]; };
  return s;
}
const changes = {state:'changes'};
const again = move(f.good, 0.05), third = move(f.good, 0.1); // equally good, other timing

test('up to three files are fetched one after another and all of them compared: a later one can win', () => {
  const s = selection({answers:{f1:changes, f2:{state:'match', tenths:80}}});
  s.wait(5000);
  assert.deepEqual(s.log, ['references', 'search', 'download 1', 'download 2', 'download 3']);
  assert.deepEqual(s.progress, ['checking 1 3', 'checking 2 3', 'checking 3 3']);
  assert.equal(s.out.length, 1);
  // f3 needs no correction although the search ranked it last.
  const t = selection({cues:{2:move(f.good, 8), 3:again}, answers:{f1:changes, f2:{state:'match', tenths:80}, f3:{state:'match', tenths:0}}});
  t.wait(5000);
  assert.deepEqual(t.outcome(), ['match', '', 3]);
  assert.deepEqual(t.kept, [2, 3], 'the best so far is kept at once');
  assert.deepEqual(t.reserved, [1, 2, 3]);
  assert.equal(t.timers.size, 0);
});

test('two files with the same timing are compared once', () => {
  const s = selection({});
  s.wait(5000);
  assert.equal(s.log.filter(x => /^download/.test(x)).length, 3);
  assert.equal(s.finds, 1);
  assert.deepEqual(s.outcome(), ['match', '', 1]);
});

test('files had before are skipped and count against the limit', () => {
  const s = selection({on:{spent:[1, 3]}});
  s.wait(5000);
  assert.deepEqual(s.log, ['references', 'search', 'download 2']);
  const none = selection({on:{spent:[7, 8, 9]}});
  none.wait(5000);
  assert.deepEqual([none.log, none.outcome()], [[], ['none', 'spent', undefined]]);
  const more = selection({rows:Array.from({length:20}, (_, i) => ({id:i + 1, downloads:0})), on:{mode:'more', spent:[1, 2, 3], limit:10}});
  more.wait(20000);
  assert.deepEqual(more.reserved, [4, 5, 6, 7, 8, 9, 10], 'seven more make ten');
});

test('without timing evidence one file is taken unverified, once, and never for an explicit check', () => {
  for (const why of ['no-tracks', 'no-times', 'missing', 'unread']) {
    const references = cb => { cb(why, []); return () => {}; };
    const s = selection({on:{references}});
    s.wait(5000);
    assert.deepEqual([s.outcome(), s.reserved], [['unverified', why, 1], [1]]);
    assert.deepEqual(s.progress, [], 'no claim that timing is being checked');
    const again = selection({on:{references, spent:[1]}});
    again.wait(5000);
    assert.deepEqual([again.outcome(), again.reserved], [['none', 'spent', undefined], []]);
    const more = selection({on:{references, mode:'more', limit:10}});
    more.wait(5000);
    assert.deepEqual([more.outcome(), more.reserved], [['unavailable', why, undefined], []]);
  }
  const sparse = selection({on:{references(cb) { cb('ok', [references()[0].slice(0, 40)]); return () => {}; }}});
  sparse.wait(5000);
  assert.deepEqual(sparse.outcome(), ['unverified', 'sparse', 1]);
});

test('timing that may still come is waited for, but not forever, before anything is spent', () => {
  let asked = 0;
  const s = selection({on:{references(cb) { asked++; cb(asked < 3 ? 'pending' : 'ok', asked < 3 ? [] : references()); return () => {}; }}});
  s.wait(5900);
  assert.deepEqual([s.progress, s.reserved], [['waiting', 'waiting'], []]);
  s.wait(5000);
  assert.deepEqual(s.outcome(), ['match', '', 1]);
  const never = selection({on:{references(cb) { cb('pending', []); return () => {}; }}});
  never.wait(23000);
  assert.deepEqual(never.reserved, []);
  never.wait(3000);
  assert.deepEqual(never.outcome(), ['unverified', 'pending', 1]);
});

test('refusals stop it and cost nothing, other failures count, and only a failing connection ends it', () => {
  const stops = [
    [{1:{status:406, refused:true, limited:true, remaining:0}}, ['none', 'limit', undefined], []],
    [{2:{status:429, refused:true, limited:true}}, ['match', 'limit', 1], [1]],
    [{1:{status:401, refused:true}}, ['none', 'key', undefined], []],
    [{1:{status:0}}, ['none', 'error', undefined], [1]],
    [{2:{status:503}}, ['match', 'error', 1], [1, 2]]
  ];
  for (const [replies, outcome, reserved] of stops) {
    const s = selection({replies});
    s.wait(5000);
    assert.deepEqual([s.outcome(), s.reserved], [outcome, reserved], JSON.stringify(replies));
  }
  // A file that cannot be had, or cannot be read, only counts itself.
  const s = selection({replies:{1:{status:406, refused:true, limited:false, remaining:40}, 2:{status:200, granted:true}}});
  s.wait(5000);
  assert.deepEqual([s.outcome(), s.reserved], [['match', '', 3], [1, 2, 3]]);
  // The last download of the day is used, and no other is asked for.
  let granted = 0;
  const held = selection({info:{1:{limited:true}}, on:{held:() => granted, reserve(row) { granted = 1; held.reserved.push(row.id); return true; }}});
  held.wait(5000);
  assert.deepEqual([held.outcome(), held.reserved], [['match', 'limit', 1], [1]]);
  const before = selection({on:{held:() => 1}});
  before.wait(5000);
  assert.deepEqual([before.log, before.outcome()], [['references'], ['none', 'limit', undefined]]);
  const full = selection({full:true});
  full.wait(5000);
  assert.deepEqual([full.log.filter(x => /^download/.test(x)), full.outcome()], [[], ['none', 'storage', undefined]]);
});

test('time is limited for each comparison, each selection, and before another download', () => {
  const slow = selection({slow:1, answers:{f1:changes}, cues:{2:again}});
  slow.wait(30000);
  assert.deepEqual(slow.outcome(), ['match', '', 2], 'a comparison that takes too long is given up');
  const only = selection({rows:[{id:1, downloads:0}], slow:1});
  only.wait(30000);
  assert.deepEqual(only.outcome(), ['none', 'time', undefined], 'and is no verdict on the file');
  // 25 s for each download: none starts after a minute, and the answer comes within 90 s.
  const crawl = selection({downloadMs:25000, on:{mode:'more', limit:10}});
  crawl.wait(89000);
  assert.deepEqual(crawl.reserved, [1, 2, 3]);
  assert.deepEqual(crawl.outcome(), ['match', 'time', 1]);
  const stuck = selection({downloadMs:1e9});
  stuck.wait(89900); assert.equal(stuck.out.length, 0);
  stuck.wait(200);
  assert.deepEqual([stuck.outcome(), stuck.log.at(-1)], [['none', 'time', undefined], 'cancel download']);
  assert.equal(stuck.timers.size, 0);
});

test('time held is not used up, and work goes on where it was', () => {
  const s = selection({downloadMs:500});
  s.wait(300); s.run.hold(); s.wait(3600000);
  assert.deepEqual([s.log.slice(2), s.out], [['download 1'], []]);
  s.run.resume(); s.wait(5000);
  assert.deepEqual([s.reserved, s.outcome()], [[1, 2, 3], ['match', '', 1]]);
  // The time that did run still adds up across holds.
  const crawl = selection({downloadMs:25000, on:{mode:'more', limit:10}});
  for (let i = 0; i < 8; i++) { crawl.wait(11000); crawl.run.hold(); crawl.wait(1); crawl.run.resume(); }
  crawl.wait(3000);
  assert.deepEqual([crawl.reserved, crawl.out.length], [[1, 2, 3], 1]);
});

test('files at hand already are left out before the limit and cost no place', () => {
  const s = selection({on:{known:[1, 3]}});
  s.wait(5000);
  assert.deepEqual(s.reserved, [2, 4, 5]);
});

test('held, it starts nothing and wastes nothing; canceled or out of place, it never answers', () => {
  const s = selection({});
  s.wait(60); s.run.hold();                             // the first download is on its way
  s.wait(20000);
  assert.deepEqual([s.log.slice(2), s.finds], [['download 1'], 0]);
  s.run.resume(); s.wait(120); s.run.hold();            // compared, or while comparing
  const finds = s.finds; s.wait(10000);
  s.run.resume(); s.wait(5000);
  assert.ok(finds >= 1);
  assert.deepEqual(s.reserved, [1, 2, 3], 'none is fetched twice');
  assert.equal(s.outcome()[2], 1);
  for (let ms = 0; ms <= 700; ms += 35) for (const end of [x => x.run.cancel(), x => { x.live = false; }]) {
    const c = selection({answers:{f1:changes}, cues:{2:again, 3:third}});
    c.wait(ms);
    if (c.out.length) continue;
    const spent = c.reserved.length;
    end(c);
    c.wait(100000);
    assert.deepEqual([c.out.length, c.reserved.length, c.timers.size], [0, spent, 0], String(ms));
  }
  // Playback that is not steady holds it without being told.
  const w = selection({});
  w.ready = false; w.wait(10000);
  assert.deepEqual(w.log, ['references', 'search', 'wait']);
  w.ready = true; w.run.resume(); w.wait(5000);
  assert.equal(w.out.length, 1);
});

test('a review judges the subtitle in use without any request to the service', () => {
  const baseline = cues => ({cues:Object.assign(cues.slice(), {name:'b'})});
  for (const [answer, outcome] of [[{state:'match', tenths:0}, ['match', '', 'baseline']], [changes, ['mismatch', 'changes', undefined]]]) {
    const s = selection({answers:{b:answer}, on:{mode:'review', baseline:baseline(f.good)}});
    s.wait(5000);
    assert.deepEqual([s.log, s.reserved], [['references'], []]);
    assert.deepEqual(s.outcome(), outcome);
  }
  const slow = selection({on:{mode:'review', baseline:{cues:Object.assign(f.good.slice(), {name:'b', slow:true})}}});
  slow.wait(16000);
  assert.deepEqual([slow.out[0].state, slow.out[0].why], ['unverified', 'time'], 'only a real timeout says so');
  const s = selection({on:{mode:'review', baseline:baseline(f.good), references(cb) { cb('missing', []); return () => {}; }}});
  s.wait(5000);
  assert.deepEqual([s.out[0].state, s.out[0].why], ['unverified', 'missing']);
});

test('an explicit check keeps the subtitle in use unless another is better', () => {
  const baseline = {cues:Object.assign(f.good.slice(), {name:'b'})};
  const same = selection({on:{mode:'more', limit:10, baseline}});
  same.wait(20000);
  assert.deepEqual([same.outcome()[2], same.kept], ['baseline', []]);
  const better = selection({answers:{b:{state:'match', tenths:50}, f1:changes}, cues:{1:f.fair, 2:again, 3:f.scenes, 4:f.scenes, 5:f.scenes}, on:{mode:'more', limit:10, baseline:{cues:Object.assign(move(f.good, 5), {name:'b'})}}});
  better.wait(20000);
  assert.equal(better.outcome()[2], 2);
});
