const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// The real core, movie-ratings and discovery scripts with a manual clock,
// animation frames, timers and window input listeners.
function setup(seed = {}, date = null) {
  const values = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  const listeners = {capture:{}, bubble:{}}, frames = [], timers = [], requests = [];
  const clock = {now:1000};
  class XHR {
    open(method, url) {this.url = new URL(url);}
    send() {requests.push(this);}
    reply(value) {this.status = 200; this.responseText = JSON.stringify(value); this.onload();}
  }
  const window = {performance:{now:() => clock.now},
    addEventListener(name, fn, capture) {(listeners[capture ? 'capture' : 'bubble'][name] ||= []).push(fn);},
    requestAnimationFrame(fn) {frames.push(fn);}};
  const context = vm.createContext({window, navigator:{}, document:{addEventListener() {}}, XMLHttpRequest:XHR,
    setTimeout(fn) {timers.push(fn); return timers.length;}, clearTimeout() {},
    localStorage:{getItem:k => values.get(k), setItem:(k, v) => values.set(k, v)}});
  // An optional manual wall clock for the scripts' Date.now().
  if (date) vm.runInContext('Date', context).now = () => date.now;
  ['core', 'movie-ratings', 'discovery'].forEach(file => vm.runInContext(fs.readFileSync('app/js/' + file + '.js', 'utf8'), context));
  const App = context.App;
  App.creds = {type:'xtream', base:'https://example.invalid', user:'u', pass:'p'};
  // stop: the page's handler stops propagation before the window bubbles.
  function dispatch(name, timeStamp, handler, stop = false, event = {timeStamp}) {
    (listeners.capture[name] || []).forEach(fn => fn(event));
    if (handler) handler();
    if (!stop) (listeners.bubble[name] || []).forEach(fn => fn(event));
  }
  function paint() {
    frames.splice(0).forEach(fn => fn(clock.now));
    timers.splice(0).forEach(fn => fn());
  }
  return {App, window, clock, dispatch, paint, requests, timers};
}

function movie(id, year, rating, added, extra = {}) {
  return Object.assign({type:'movie', id, title:'Fixture ' + id, year:String(year), playlistRating:rating, rating:String(rating), added}, extra);
}

test('a ranking snapshot reads each listing once and keeps the order of ranking every row on its own', () => {
  const until = Date.now() + 86400000;
  const {App} = setup({velvo_omdb_key:'offline-key', velvo_movie_ratings:{
    tt1000001:{scores:{imdb:'9.0', rt:''}, until, matched:true},
    tt1000002:{scores:{imdb:'5.0', rt:''}, until:Date.now() - 1, matched:true}}});
  let reads = 0;
  // Exact ties keep their row order; a fresh IMDb score outranks the
  // playlist, an expired one does not; missing years and IDs sort last.
  const items = [movie(1, 2020, 6, 5, {imdbId:'tt1000001'}), movie(2, 2020, 8, 5, {imdbId:'tt1000002'}), movie(3, 2020, 7, 5),
    movie(4, 2020, 7, 5), movie(5, 2021, 0, 0), movie(6, 0, 9, 9), movie(null, 2020, 7, 5), movie(7, 2019, 7, 1)];
  items.forEach(item => {
    let title = item.title;
    Object.defineProperty(item, 'title', {get() { reads++; return title; }, set(value) { title = value; }});
  });
  // Another record with a listed ID is ranked from its own fields.
  const twin = movie(3, 2022, 1, 0);
  const rows = [items, items.slice(2), [items[7], items[3], items[2], twin, items[0]], items.slice().reverse()];
  const separate = rows.map(row => Array.from(App.movieRatings.orderHome(row), item => item.id));
  assert.deepEqual(separate[0], [5, 1, 2, 3, 4, null, 7, 6]);
  assert.equal(App.movieRatings.orderHome(rows[2])[0], twin);
  reads = 0;
  App.movieRatings.orderHome(items);
  const once = reads;
  reads = 0;
  App.movieRatings.orderHome([items[6]]);
  const withoutId = reads;
  reads = 0;
  App.movieRatings.orderHome([items[2]]);
  const replaced = reads;
  reads = 0;
  const snapshot = App.movieRatings.rankingSnapshot();
  const shared = rows.map(row => App.movieRatings.orderHome(row, snapshot));
  assert.deepEqual(shared.map(row => Array.from(row, item => item.id)), separate);
  assert.equal(shared[2][0], twin);
  // Every listing is read once, except the record without an ID, read in
  // each of its three rows, and the listing whose ID the other record took
  // over in the third row, read again in the fourth.
  assert.equal(reads, once + 2 * withoutId + replaced);
});

test('a cached catalog ranks again with a fresh snapshot after new IMDb scores', () => {
  const {App, requests} = setup({velvo_omdb_key:'offline-key'});
  const raw = [
    {stream_id:1, name:'Fixture One (2024)', rating:'6', category_id:'a', added:1},
    {stream_id:2, name:'Fixture Two (2024)', rating:'8', category_id:'a', added:2}];
  App.loadCats = (type, cb) => cb(null, [{id:'a', name:'Action'}]);
  App.loadList = (type, id, cb) => cb(null, raw.map(App.toItem.movie), {fetchMs:3, mapMs:4});
  App.dropCache = () => {};
  const loads = [];
  App.discovery.load('movie', (err, catalog, timing) => loads.push({catalog, timing}));
  assert.deepEqual(Array.from(loads[0].catalog.genres[0].items, item => item.id), [2, 1]);
  const cold = loads[0].timing;
  assert.equal(cold.coldLoad, 1);
  assert.equal(cold.listFetchMs, 3);
  assert.equal(cold.listMapMs, 4);
  assert.equal(cold.listings, 2);
  assert.equal(cold.rankedEntries, 4);
  ['categoriesMs', 'buildMs', 'rankMs'].forEach(name => assert.equal(typeof cold[name], 'number', name));
  App.discovery.load('movie', (err, catalog, timing) => loads.push({catalog, timing}));
  assert.deepEqual({...loads[1].timing}, {cachedLoad:1, rerankMs:null, rankedEntries:null, genreUpdates:0});
  App.movieRatings.load({title:'Fixture One', year:'2024'}, () => {});
  requests[0].reply({Response:'True', Type:'movie', Title:'Fixture One', Year:'2024', imdbID:'tt7654321', imdbRating:'9.4', Ratings:[]});
  App.discovery.load('movie', (err, catalog, timing) => loads.push({catalog, timing}));
  assert.deepEqual(Array.from(loads[2].catalog.genres[0].items, item => item.id), [1, 2]);
  assert.equal(loads[2].timing.cachedLoad, 1);
  assert.equal(typeof loads[2].timing.rerankMs, 'number');
  assert.equal(loads[2].timing.rankedEntries, 4);
});

test('a score that expires while the catalog is ranked makes the next load rank again', () => {
  const date = {now:1700000000000};
  const {App} = setup({velvo_omdb_key:'offline-key', velvo_movie_ratings:{
    tt1000001:{scores:{imdb:'9.4', rt:''}, until:date.now + 50, matched:true}}}, date);
  App.loadCats = (type, cb) => cb(null, [{id:'a', name:'Action'}]);
  App.loadList = (type, id, cb) => {
    const items = [{stream_id:1, name:'Fixture One (2024)', rating:'6', category_id:'a', added:1},
      {stream_id:2, name:'Fixture Two (2024)', rating:'8', category_id:'a', added:2}].map(App.toItem.movie);
    items[0].imdbId = 'tt1000001';
    cb(null, items);
  };
  App.dropCache = () => {};
  // Ranking reads its scores at the snapshot time, then takes 100 ms, past
  // the cached score's expiry.
  const snapshot = App.movieRatings.rankingSnapshot;
  App.movieRatings.rankingSnapshot = () => { const value = snapshot(); date.now += 100; return value; };
  const loads = [];
  App.discovery.load('movie', (err, catalog, timing) => loads.push({catalog, timing}));
  assert.deepEqual(Array.from(loads[0].catalog.genres[0].items, item => item.id), [1, 2]);
  App.movieRatings.rankingSnapshot = snapshot;
  // The cached catalog was ranked with the now expired 9.4: rank again.
  App.discovery.load('movie', (err, catalog, timing) => loads.push({catalog, timing}));
  assert.equal(typeof loads[1].timing.rerankMs, 'number');
  assert.deepEqual(Array.from(loads[1].catalog.genres[0].items, item => item.id), [2, 1]);
  App.discovery.load('movie', (err, catalog, timing) => loads.push({catalog, timing}));
  assert.equal(loads[2].timing.rerankMs, null);
});

test('callers joining a catalog load are told apart from the cold load', () => {
  const {App} = setup();
  let finish;
  App.loadCats = (type, cb) => cb(null, []);
  App.loadList = (type, id, cb) => { finish = cb; };
  App.dropCache = () => {};
  const seen = [];
  App.discovery.load('series', (err, catalog, timing) => seen.push(timing));
  App.discovery.load('series', (err, catalog, timing) => seen.push(timing));
  finish(null, [App.toItem.series({series_id:1, name:'Fixture Show (2020)', category_id:'x'})]);
  assert.equal(seen[0].coldLoad, 1);
  assert.equal(seen[1].coldLoad, 0);
  assert.equal(seen[1].joinedLoad, 1);
  assert.equal(seen[0].listings, 1);
  // No list timing from the provider leaves those fields unobserved.
  assert.equal(seen[0].listFetchMs, null);
});

function numeric(record) {
  Object.entries(record).forEach(([name, value]) => {
    assert.ok(value === null || typeof value === 'number' && Number.isFinite(value), name + ' is not a bounded number');
  });
}

test('the Movies page trace separates sidebar input delay, loading, rows, paint opportunity and the first response', () => {
  const s = setup();
  // The sidebar OK was queued for 40 ms behind other work.
  s.clock.now = 2040;
  s.dispatch('keydown', 2000, () => {
    s.clock.now = 2045;
    s.App.discovery.activate('movie');
    s.clock.now = 2050;
    var trace = s.window.trace = s.App.discovery.trace('movie');
    assert.ok(trace);
  });
  const trace = s.window.trace;
  // A key pressed while the catalog loads is only counted, with its delay.
  s.clock.now = 2300;
  s.dispatch('keydown', 2100);
  s.clock.now = 2500;
  trace.catalog({coldLoad:1, categoriesMs:12.4, listFetchMs:300.2, listMapMs:90.6, listings:12000, buildMs:60, rankMs:30,
    rankedEntries:36706, title:'Fixture', rerankMs:'7'});
  s.clock.now = 2620;
  trace.rows();
  s.clock.now = 2700;
  s.paint();
  // The viewer waits two seconds, then the key waits 30 ms and takes 15 ms.
  s.clock.now = 4730;
  s.dispatch('keydown', 4700, () => { s.clock.now = 4745; });
  s.clock.now = 4760;
  s.paint();
  s.clock.now = 5000;
  s.dispatch('keydown', 4990);
  const record = s.window.__velvoDiscovery[0];
  assert.deepEqual({...record}, {
    movie:1, genre:0, sidebar:1, activationInputDelay:40, activationToRender:5, restored:0, coldLoad:1, joinedLoad:0, cachedLoad:0,
    activationToCatalog:455, categoriesMs:12, listFetchMs:300, listMapMs:91, listings:12000, buildMs:60, rankMs:30,
    rankedEntries:36706, rerankMs:null, genreUpdates:null, genreEntries:null, versionIndexMs:null, groupMs:null, cards:null,
    activationToRows:575, rowsRenderMs:120, activationToPaintOpportunity:655,
    inputsBeforeRows:1, maxInputDelayBeforeRows:200, activationToFirstInput:2685, firstInputDelay:30,
    firstInputHandlerMs:15, firstInputToPaintOpportunity:30, timedOut:0});
  numeric(record);
});

test('page traces are bounded, close on leave and stop at the limit', () => {
  const s = setup();
  for (let i = 0; i < 10; i++) s.App.discovery.trace(i % 2 ? 'series' : 'movie', {genre:1});
  assert.equal(s.window.__velvoDiscovery.length, 8);
  s.window.__velvoDiscovery.forEach(numeric);
  // Without a sidebar activation the page's render is the activation.
  const own = s.App.discovery.trace('movie', {restored:1});
  const record = s.window.__velvoDiscovery.at(-1);
  assert.equal(record.sidebar, 0);
  assert.equal(record.activationToRender, 0);
  assert.equal(record.restored, 1);
  // A sidebar activation for the other type is not used.
  s.App.discovery.activate('series');
  s.App.discovery.trace('movie');
  assert.equal(s.window.__velvoDiscovery.at(-1).sidebar, 0);
  own.close();
  s.clock.now += 100;
  own.rows();
  assert.equal(record.activationToRows, null);
  const late = s.App.discovery.trace('movie');
  s.clock.now += 60001;
  late.rows();
  s.dispatch('keydown', s.clock.now);
  const timed = s.window.__velvoDiscovery.at(-1);
  assert.equal(timed.timedOut, 1);
  assert.equal(timed.activationToRows, null);
  assert.equal(timed.activationToFirstInput, null);
});

test('an input that leaves the page still reports its handling and paint opportunity', () => {
  const s = setup();
  const trace = s.App.discovery.trace('movie');
  trace.catalog({cachedLoad:1});
  trace.rows();
  s.clock.now += 1000;
  const at = s.clock.now;
  // The OK opens a genre page, which closes this trace and starts another.
  s.dispatch('keydown', at, () => {
    s.clock.now = at + 25;
    trace.close();
    s.App.discovery.trace('movie', {genre:1});
  });
  s.clock.now = at + 70;
  s.paint();
  const [landing, genre] = s.window.__velvoDiscovery;
  assert.equal(landing.cachedLoad, 1);
  assert.equal(landing.firstInputHandlerMs, 25);
  assert.equal(landing.firstInputToPaintOpportunity, 70);
  assert.equal(genre.genre, 1);
  assert.equal(genre.activationToFirstInput, null);
  assert.equal(genre.inputsBeforeRows, 0);
});

test('genre grouping reports a new version index separately from reuse', () => {
  const {App} = setup();
  const items = [movie(1, 2020, 7, 1, {imdbId:'tt1234567'}), movie(2, 2020, 6, 2, {imdbId:'tt1234567'}), movie(3, 2019, 5, 3)];
  const catalog = {items};
  const first = {}, second = {};
  const results = App.discovery.genreVersions(catalog, items, 'movie', first);
  assert.equal(results.length, 2);
  assert.equal(typeof first.indexMs, 'number');
  assert.equal(typeof first.groupMs, 'number');
  App.discovery.genreVersions(catalog, items.slice(1), 'movie', second);
  assert.equal(second.indexMs, null);
  assert.equal(typeof second.groupMs, 'number');
});

test('a click whose handler stops propagation, like a carousel dot, still finishes its timing once', () => {
  const s = setup();
  const trace = s.App.discovery.trace('movie');
  trace.catalog({cachedLoad:1});
  trace.rows();
  s.clock.now = 1100;
  s.paint();
  s.clock.now = 3000;
  s.dispatch('click', 2990, () => { s.clock.now = 3012; }, true);
  const record = s.window.__velvoDiscovery[0];
  assert.equal(record.activationToFirstInput, 2000);
  assert.equal(record.firstInputDelay, 10);
  // The first task after the click ends the handling.
  s.clock.now = 3020;
  s.paint();
  assert.equal(record.firstInputHandlerMs, 20);
  s.clock.now = 3040;
  s.paint();
  assert.equal(record.firstInputToPaintOpportunity, 40);
  // Later inputs, stopped or not, sample nothing again.
  s.clock.now = 5000;
  s.dispatch('click', 5000, () => { s.clock.now = 5100; }, true);
  s.dispatch('keydown', 5100);
  s.paint();
  s.paint();
  assert.equal(record.activationToFirstInput, 2000);
  assert.equal(record.firstInputHandlerMs, 20);
  assert.equal(record.firstInputToPaintOpportunity, 40);
});

test('a stopped input is ended by the next input rather than left open', () => {
  const s = setup();
  const trace = s.App.discovery.trace('movie');
  trace.rows();
  s.clock.now = 2000;
  s.dispatch('click', 2000, () => { s.clock.now = 2005; }, true);
  // The next key arrives before the fallback task runs.
  s.clock.now = 2030;
  s.dispatch('keydown', 2030);
  assert.equal(s.window.__velvoDiscovery[0].firstInputHandlerMs, 30);
});

test('a stale fallback from a stopped input never ends the next page\'s first input', () => {
  const s = setup();
  const first = s.App.discovery.trace('movie');
  first.rows();
  let next = null;
  // Two fast stopped clicks: the first opens a page shown from saved
  // results, the second is that page's first input. Neither fallback task
  // has run yet.
  s.clock.now = 2000;
  s.dispatch('click', 2000, () => {
    s.clock.now = 2004;
    first.close();
    next = s.App.discovery.trace('movie', {restored:1});
    next.rows();
  }, true);
  s.clock.now = 2010;
  s.dispatch('click', 2010, () => { s.clock.now = 2012; }, true);
  const [landing, restored] = s.window.__velvoDiscovery;
  // The second click's capture listener ended the first input.
  assert.equal(landing.firstInputHandlerMs, 10);
  assert.equal(restored.activationToFirstInput, 6);
  assert.equal(s.timers.length, 2);
  // The first click's fallback runs late and ends nothing.
  s.clock.now = 2100;
  s.timers.shift()();
  assert.equal(restored.firstInputHandlerMs, null);
  // The second click's own fallback ends its input.
  s.clock.now = 2130;
  s.timers.shift()();
  assert.equal(restored.firstInputHandlerMs, 120);
  assert.equal(landing.firstInputHandlerMs, 10);
});

test('a quick first input before the rows paint keeps the rows paint opportunity; leaving the page drops it', () => {
  const s = setup();
  const trace = s.App.discovery.trace('movie');
  trace.catalog({cachedLoad:1});
  s.clock.now = 1200;
  trace.rows();
  s.clock.now = 1210;
  s.dispatch('keydown', 1210, () => { s.clock.now = 1215; });
  s.clock.now = 1250;
  s.paint();
  const record = s.window.__velvoDiscovery[0];
  assert.equal(record.firstInputHandlerMs, 5);
  assert.equal(record.activationToPaintOpportunity, 250);
  s.paint();
  assert.equal(record.firstInputToPaintOpportunity, 40);
  // Rows of a page closed before its paint opportunity report none.
  const left = s.App.discovery.trace('movie');
  left.rows();
  left.close();
  s.paint();
  assert.equal(s.window.__velvoDiscovery[1].activationToPaintOpportunity, null);
});

test('input timing keeps no event after its dispatch', () => {
  const s = setup();
  s.App.discovery.trace('movie').rows();
  const {proxy, revoke} = Proxy.revocable({timeStamp:990}, {});
  s.clock.now = 1000;
  s.dispatch('keydown', 990, null, false, proxy);
  revoke();
  // A sidebar activation reads only the numbers kept from that input.
  s.clock.now = 1100;
  s.App.discovery.activate('movie');
  s.App.discovery.trace('movie');
  assert.equal(s.window.__velvoDiscovery.at(-1).activationInputDelay, 10);
  s.paint();
});
