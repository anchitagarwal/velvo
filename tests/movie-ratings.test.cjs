const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup(initial = {}) {
  const values = new Map(Object.entries(initial).map(([key, value]) => [key, JSON.stringify(value)])), calls = [], providerCalls = [];
  let now = 1000000000;
  const localStorage = {
    getItem: key => values.get(key),
    setItem: (key, value) => values.set(key, value)
  };
  class XHR {
    open(method, url) {this.url = new URL(url);}
    send() {calls.push(this);}
    reply(data, status = 200) {this.status = status; this.responseText = JSON.stringify(data); this.onload();}
  }
  class Clock extends Date {static now() {return now;}}
  const context = vm.createContext({window: {}, navigator: {}, document: {addEventListener() {}}, localStorage, XMLHttpRequest: XHR, Date: Clock});
  vm.runInContext(fs.readFileSync('app/js/core.js', 'utf8'), context);
  vm.runInContext(fs.readFileSync('app/js/movie-ratings.js', 'utf8'), context);
  context.App.api = (params, cb) => providerCalls.push({params, cb});
  return {ratings:context.App.movieRatings, toMovie:context.App.toItem.movie, calls, providerCalls, App:context.App, advance: ms => {now += ms;}};
}

const movie = {title:'Example Film - 2026', year:'2026'};
const reply = {Response:'True', Type:'movie', Title:'Example Film', Year:'2026', imdbID:'tt12345678',
  imdbRating:'7.5', Ratings:[{Source:'Rotten Tomatoes', Value:'88%'}]};

test('deduplicates title and year requests and caches both validated scores', () => {
  const {ratings, calls} = setup();
  const received = [];
  assert.equal(ratings.load(movie, value => received.push(value)), true);
  assert.deepEqual(received, [null]);
  ratings.saveKey('example-key');
  ratings.load(movie, value => received.push(value));
  ratings.load(movie, value => received.push(value));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.searchParams.get('t'), 'Example Film');
  assert.equal(calls[0].url.searchParams.get('y'), '2026');
  calls[0].reply(reply);
  ratings.load(movie, value => received.push(value));
  assert.equal(calls.length, 1);
  assert.deepEqual(received.map(value => value && [value.imdb,value.rt]), [null,['7.5','88%'],['7.5','88%'],['7.5','88%']]);
});

test('rejects a remake match, prefers an IMDb ID, and accepts one verified score', () => {
  const {ratings, calls} = setup();
  ratings.saveKey('example-key');
  let value;
  ratings.load(movie, result => {value = result;});
  calls[0].reply({...reply, Year:'1997'});
  assert.equal(value, null);
  ratings.load({title:'Local title', imdbId:'tt12345678'}, result => {value = result;});
  assert.equal(calls[1].url.searchParams.get('i'), 'tt12345678');
  calls[1].reply({...reply, imdbRating:'N/A'});
  assert.equal(value.imdb, '');
  assert.equal(value.rt, '88%');
});

test('limits Home requests and ignores responses from a removed key', () => {
  const {ratings, calls} = setup();
  ratings.saveKey('example-key');
  const received=[];
  ratings.load(movie, result => received.push(result));
  ratings.load({title:'Another movie', year:'2025'}, () => {});
  assert.equal(ratings.load({title:'Third movie', year:'2024'}, () => {}), false);
  ratings.saveKey('');
  calls[0].reply(reply);
  assert.deepEqual(received, [null]);
});

test('Home orders all candidates by release year, score and date added without mutating the catalog', () => {
  const {ratings, calls} = setup();
  const items = [
    {title:'No release date', rating:'10'},
    {title:'Old (2023)', rating:10},
    {title:'New - 2026', rating:5, added:30},
    {title:'Tie A', year:2026, rating:'5', added:40},
    {title:'Tie B', year:2026, rating:5, added:40},
    {title:'Missing score', year:2026, rating:'N/A', added:90},
    {title:'Highest – 2026', rating:9}
  ];
  const before = items.slice();
  assert.deepEqual(ratings.orderHome(items), [6,3,4,2,5,1,0].map(i => before[i]));
  assert.deepEqual(items, before);
  assert.equal(calls.length, 0);
});

test('Home uses a cached IMDb score on the next render without fetching or moving visible cards', () => {
  const {ratings, calls} = setup();
  ratings.saveKey('example-key');
  const a = {...movie, rating:3}, b = {title:'Another movie', year:2026, rating:6};
  const visible = ratings.orderHome([a, b]);
  ratings.load(a, () => {});
  calls[0].reply(reply);
  assert.deepEqual(visible, [b, a]);
  assert.deepEqual(ratings.orderHome([a, b]), [a, b]);
  assert.equal(calls.length, 1);
});

test('Home sorts converted movies using valid release year candidates and unrounded playlist scores', () => {
  const {ratings, toMovie, calls} = setup();
  const items = [
    {stream_id:1, name:'Sample 1', year:'0', release_date:'2026-08-01', rating:'7.51', added:50},
    {stream_id:2, name:'Sample 2', year:'', releasedate:'2026-07-01', rating:'7.54', added:10},
    {stream_id:3, name:'Sample 3 | 0', releaseDate:'2026-06-01', rating:'8.2'},
    {stream_id:4, name:'Sample 4 (0000)', year:'0000', release_date:'2025-01-01', rating:'9.5'},
    {stream_id:5, name:'Sample 5', year:'0', rating:'10'},
    {stream_id:6, name:'Sample 6 | 2026 | 6.00', rating:'8.9'},
    {stream_id:7, name:'Sample 7 – 2026', rating:'N/A', added:99},
    {stream_id:8, name:'Sample 8', year:'2026', rating:'0', added:100},
    {stream_id:9, name:'Sample 9', year:'2026', rating:'12', added:100},
    {stream_id:10, name:'Sample 10', year:'2026', rating:'7.51', added:50}
  ].map(toMovie);
  assert.deepEqual(items.map(item => item.year).slice(0, 6), ['2026', '2026', '2026', '2025', '', '2026']);
  assert.deepEqual(items.map(item => item.rating).slice(0, 6), ['7.5', '7.5', '8.2', '9.5', '10.0', '6.00']);
  assert.deepEqual(ratings.orderHome(items).map(item => item.id), [3,2,1,10,6,8,9,7,4,5]);
  assert.equal(calls.length, 0);
});

test('Home prefers a valid cached IMDb score then falls back to the converted playlist score', () => {
  const {ratings, toMovie, calls} = setup();
  ratings.saveKey('example-key');
  const a = toMovie({stream_id:1, name:'Sample 1', year:'2026', rating:'6.02', imdb_id:'tt12345678'});
  const b = toMovie({stream_id:2, name:'Sample 2', year:'2026', rating:'7.54', imdb_id:'tt12345679'});
  ratings.load(a, () => {});
  calls[0].reply({...reply, imdbRating:'9.2'});
  ratings.load(b, () => {});
  calls[1].reply({...reply, imdbID:'tt12345679', imdbRating:'0.0'});
  assert.deepEqual(ratings.orderHome([b,a]), [a,b]);
  const c = toMovie({name:'Sample 3', year:'2026', rating:'7.51'});
  assert.deepEqual(ratings.orderHome([c,b]), [b,c]);
  assert.equal(calls.length, 2);
});

test('temporary failures defer other requests and expire without poisoning the cache', () => {
  const {ratings, calls, advance} = setup();
  ratings.saveKey('example-key');
  const results = [];
  const receive = (value, retryAt) => results.push({value, retryAt});
  ratings.load(movie, receive);
  calls[0].ontimeout();
  ratings.load(movie, receive);
  ratings.load({title:'Another film', year:2026}, receive);
  assert.equal(calls.length, 1);
  assert.equal(results[0].value, null);
  assert.ok(results[0].retryAt > 1000000000);
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(results[0], results[2]);
  advance(30001);
  ratings.load(movie, receive);
  calls[1].reply(reply);
  assert.equal(results[3].value.imdb, '7.5');
});

test('quota backoff preserves positive cache hits and changing the key ignores old generation callbacks', () => {
  const {ratings, calls} = setup();
  ratings.saveKey('example-key');
  ratings.load(movie, () => {});
  calls[0].reply(reply);
  const another = {title:'Another film', year:'2026'};
  ratings.load(another, () => {});
  calls[1].reply({Response:'False', Error:'Request limit reached!'}, 429);
  let received, retryAt;
  ratings.load(movie, value => {received = value;});
  assert.equal(received.imdb, '7.5');
  ratings.load(another, (value, retry) => {retryAt = retry;});
  assert.ok(retryAt > 1000000000);
  assert.equal(calls.length, 2);
  ratings.saveKey('example-key');
  ratings.load(another, () => {});
  ratings.saveKey('example-key');
  ratings.load(another, value => {received = value;});
  assert.equal(calls.length, 4);
  calls[2].reply({Response:'False', Error:'Request limit reached!'}, 429);
  calls[3].reply({...reply, Title:another.title});
  assert.equal(received.imdb, '7.5');
  ratings.load({title:'New film', year:'2026'}, () => {});
  assert.equal(calls.length, 5);
});

test('reads IMDb source ratings if the top-level score is missing and reuses verified ID caches', () => {
  const {ratings, calls} = setup();
  ratings.saveKey('example-key');
  let received;
  ratings.load(movie, () => {});
  calls[0].reply({...reply, imdbRating:'N/A', Ratings:[{Source:'Internet Movie Database', Value:'7.4/10'}, {Source:'Metacritic', Value:'90/100'}]});
  ratings.load({imdbId:'https://www.imdb.com/title/tt12345678/?ref_=fixture'}, value => {received = value;});
  assert.equal(calls.length, 1);
  assert.equal(received.imdb, '7.4');
  assert.equal(received.rt, '');
});

test('cached negative Home matches retry with provider metadata and use only a verified IMDb ID', () => {
  const {ratings, calls, providerCalls, App} = setup({velvo_omdb_key:'example-key', velvo_movie_ratings:{'2026:examplefilm':{scores:null, until:1000000001}}});
  App.creds = {type:'xtream'};
  const target = {...movie, id:1, type:'movie'};
  let state;
  const receive = (value, retryAt, deferred) => {state = {value, retryAt, deferred};};
  const active = () => true;
  ratings.loadHome(target, receive, active);
  assert.equal(providerCalls.length, 1);
  assert.equal(calls.length, 0);
  providerCalls[0].cb(null, {info:{name:'Local title', imdb_id:'0', imdb:'tt12345678'}, movie_data:{name:'Local title'}});
  assert.equal(state.deferred, true);
  ratings.loadHome(target, receive, active);
  assert.equal(calls[0].url.searchParams.get('i'), 'tt12345678');
  calls[0].reply(reply);
  assert.equal(state.value.imdb, '7.5');
  ratings.loadHome(target, receive, active);
  assert.equal(calls.length, 1);
  assert.equal(providerCalls.length, 1);
});

test('a cached match miss can search one complete page, verify a unique exact same-year movie and fetch by ID', () => {
  const {ratings, calls} = setup();
  ratings.saveKey('example-key');
  let state;
  const receive = (value, retryAt, deferred) => {state = {value, retryAt, deferred};};
  ratings.loadHome(movie, receive, () => true);
  calls[0].reply({Response:'False', Error:'Movie not found!'});
  assert.equal(state.deferred, true);
  ratings.loadHome(movie, receive, () => true);
  assert.equal(calls[1].url.searchParams.get('s'), 'Example Film');
  assert.equal(calls[1].url.searchParams.get('y'), '2026');
  calls[1].reply({Response:'True', totalResults:'2', Search:[reply, {...reply, Year:'1997', imdbID:'tt12345679'}]});
  assert.equal(calls[2].url.searchParams.get('i'), 'tt12345678');
  calls[2].reply(reply);
  assert.equal(state.value.rt, '88%');
  ratings.loadHome(movie, receive, () => true);
  assert.equal(calls.length, 3);
});

test('an ambiguous, wrong-year or incomplete search never fetches an ID or repeats a confirmed miss', () => {
  const candidates = [
    {Response:'True', totalResults:'2', Search:[reply, {...reply, imdbID:'tt12345679'}]},
    {Response:'True', totalResults:'1', Search:[{...reply, Year:'2025'}]},
    {Response:'True', totalResults:'11', Search:[reply]},
    {Response:'True', totalResults:'1', Search:[{...reply, Title:'Example Films'}]}
  ];
  for (const response of candidates) {
    const {ratings, calls} = setup({velvo_omdb_key:'example-key', velvo_movie_ratings:{'2026:examplefilm':{scores:null, until:1000000001}}});
    let received;
    ratings.loadHome(movie, value => {received = value;}, () => true);
    calls[0].reply(response);
    assert.equal(received, null);
    ratings.loadHome(movie, value => {received = value;}, () => true);
    assert.equal(calls.length, 1);
    assert.equal(received, null);
  }
});

test('search completion after leaving Home saves an ID without spending another request until visible again', () => {
  const {ratings, calls} = setup({velvo_omdb_key:'example-key', velvo_movie_ratings:{'2026:examplefilm':{scores:null, until:1000010000}}});
  let active = true, deferred;
  ratings.loadHome(movie, (_value, _retry, pending) => {deferred = pending;}, () => active);
  active = false;
  calls[0].reply({Response:'True', totalResults:'1', Search:[reply]});
  assert.equal(deferred, true);
  assert.equal(calls.length, 1);
  active = true;
  ratings.loadHome(movie, () => {}, () => active);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url.searchParams.get('i'), 'tt12345678');
});

test('a verified movie with no supplied scores is cached without search or provider enrichment', () => {
  const {ratings, calls, providerCalls, App} = setup();
  ratings.saveKey('example-key');
  App.creds = {type:'xtream'};
  const target = {...movie, id:1};
  let result;
  ratings.loadHome(target, value => {result = value;}, () => true);
  calls[0].reply({...reply, imdbRating:'N/A', Ratings:[]});
  ratings.loadHome(target, value => {result = value;}, () => true);
  assert.equal(result, null);
  assert.equal(calls.length, 1);
  assert.equal(providerCalls.length, 0);
});

const alternate = {title:"Silver Harbor and the Sailor's Compass", year:'2001'};
const canonical = {...reply, Title:"Silver Harbor and the Explorer's Compass", Year:'2001'};

test('a distinctive short prefix recovers a long alternate title despite old negative search caches', () => {
  const {ratings, calls} = setup({velvo_omdb_key:'example-key', velvo_movie_ratings:{
    '2001:silverharborandthesailorscompass':{scores:null, until:1000010000},
    "search:2001:silver harbor and the sailor's compass":{scores:null, until:1000010000}
  }});
  let value, deferred;
  const receive = (result, _retryAt, pending) => {value = result; deferred = pending;};
  const active = () => true;
  ratings.loadHome(alternate, receive, active);
  assert.equal(calls[0].url.searchParams.get('s'), alternate.title);
  calls[0].reply({Response:'False',Error:'Movie not found!'});
  assert.equal(deferred, true);
  ratings.loadHome(alternate, receive, active);
  assert.equal(calls[1].url.searchParams.get('s'), 'Silver Harbor');
  assert.equal(calls[1].url.searchParams.get('y'), '2001');
  calls[1].reply({Response:'True', totalResults:'1', Search:[canonical]});
  assert.equal(calls[2].url.searchParams.get('i'), canonical.imdbID);
  calls[2].reply(canonical);
  assert.equal(value.imdb, canonical.imdbRating);
  ratings.loadHome(alternate, receive, active);
  assert.equal(calls.length, 3);
  assert.equal(value.rt, canonical.Ratings[0].Value);
  assert.deepEqual(ratings.orderHome([{title:'Another title',year:'2001',rating:'6'},alternate]).map(item => item.title), [alternate.title,'Another title']);
});

test('fuzzy fallbacks accept strongly supported typos and explicit release-marker normalization', () => {
  const options = [
    [{title:'Silver Harobr Compass',year:'2001'}, {...canonical,Title:'Silver Harbor Compass'}],
    [{title:'Café Voyage – Night [1080p]',year:'2001'}, {...canonical,Title:'Cafe Voyage: Night'}]
  ];
  for (const [target, candidate] of options) {
    const {ratings, calls} = setup();
    ratings.saveKey('example-key');
    let value;
    const receive = result => {value = result;};
    ratings.loadHome(target, receive, () => true);
    calls[0].reply({Response:'False',Error:'Movie not found!'});
    ratings.loadHome(target, receive, () => true);
    if (target.title.includes('1080p')) {
      calls[1].reply({Response:'False',Error:'Movie not found!'});
      ratings.loadHome(target, receive, () => true);
      assert.equal(calls[2].url.searchParams.get('s'), 'Café Voyage – Night');
    }
    calls.at(-1).reply({Response:'True', totalResults:'1', Search:[candidate]});
    assert.equal(calls.at(-1).url.searchParams.get('i'), candidate.imdbID);
    calls.at(-1).reply(candidate);
    assert.equal(value.imdb, candidate.imdbRating);
  }
});

test('fuzzy search refuses different years, weak or ambiguous variants and sequel number changes', () => {
  const scenarios = [
    [alternate.title,[{...canonical,Year:'2002'}]],
    [alternate.title,[canonical,{...canonical,Title:"Silver Harbor and the Raider's Compass",imdbID:'tt12345679'}]],
    ['Silver Harbor and the 2 Compass',[{...canonical,Title:'Silver Harbor and the 3 Compass'}]],
    ['Silver Harbor and the II Compass',[{...canonical,Title:'Silver Harbor and the III Compass'}]],
    ['Silver Harbor and the Second Compass',[{...canonical,Title:'Silver Harbor and the Third Compass'}]],
    ['Silver Harbor',[{...canonical,Title:'Silver Harbour'}]],
    [alternate.title,[{...canonical,Title:"Silver Harbor and the Explorer's Sword"}]],
    [alternate.title,[{...canonical,Type:'series'}]]
  ];
  for (const [title, candidates] of scenarios) {
    const {ratings, calls} = setup();
    ratings.saveKey('example-key');
    let value, deferred;
    const receive = (result, _retryAt, pending) => {value = result; deferred = pending;};
    const target = {title,year:'2001'};
    ratings.loadHome(target, receive, () => true);
    calls[0].reply({Response:'False',Error:'Movie not found!'});
    ratings.loadHome(target, receive, () => true);
    const response = {Response:'True', totalResults:String(candidates.length), Search:candidates};
    calls[1].reply(response);
    if (deferred) {
      ratings.loadHome(target, receive, () => true);
      assert.ok(calls[2].url.searchParams.has('s'));
      calls[2].reply(response);
    }
    assert.equal(value, null);
    const count = calls.length;
    ratings.loadHome(target, receive, () => true);
    assert.equal(calls.length, count);
    assert.ok(calls.every(call => !call.url.searchParams.has('i')));
  }
});

test('exact search candidates outrank alternate wording and ID lookup validates the search result metadata', () => {
  const {ratings, calls} = setup();
  ratings.saveKey('example-key');
  let value;
  const receive = result => {value = result;};
  ratings.loadHome(alternate, receive, () => true);
  calls[0].reply({Response:'False',Error:'Movie not found!'});
  ratings.loadHome(alternate, receive, () => true);
  const exact = {...canonical,Title:alternate.title,imdbID:'tt12345679'};
  calls[1].reply({Response:'True', totalResults:'2', Search:[canonical,exact]});
  assert.equal(calls[2].url.searchParams.get('i'), exact.imdbID);
  calls[2].reply({...exact,Year:'2002'});
  assert.equal(value, null);
});

test('fuzzy search pauses across navigation and reuses a confirmed cached ID on return', () => {
  const {ratings, calls} = setup();
  ratings.saveKey('example-key');
  ratings.load({imdbId:canonical.imdbID}, () => {});
  calls[0].reply(canonical);
  let active = true, value;
  const receive = result => {value = result;};
  ratings.loadHome(alternate, receive, () => active);
  calls[1].reply({Response:'False',Error:'Movie not found!'});
  ratings.loadHome(alternate, receive, () => active);
  active = false;
  calls[2].reply({Response:'False',Error:'Movie not found!'});
  assert.equal(calls.length, 3);
  active = true;
  ratings.loadHome(alternate, receive, () => active);
  assert.equal(calls[3].url.searchParams.get('s'), 'Silver Harbor');
  calls[3].reply({Response:'True',totalResults:'1',Search:[canonical]});
  assert.equal(calls.length, 4);
  assert.equal(value.imdb, canonical.imdbRating);
});

test('an explicit IMDb ID bypasses all title-based fuzzy matching and title cache misses', () => {
  const {ratings, calls, providerCalls, App} = setup({velvo_omdb_key:'example-key', velvo_movie_ratings:{
    '2001:silverharborandthesailorscompass':{scores:null, until:1000010000}
  }});
  App.creds = {type:'xtream'};
  const target = {...alternate,id:1,imdbId:canonical.imdbID};
  let value;
  ratings.loadHome(target, result => {value = result;}, () => true);
  assert.equal(calls[0].url.searchParams.get('i'), canonical.imdbID);
  calls[0].reply({...canonical,Title:'Entirely Different Localized Title'});
  assert.equal(value.imdb, canonical.imdbRating);
  assert.equal(calls.length, 1);
  assert.equal(providerCalls.length, 0);
});

function setupVisibleCards() {
  let now = 1000000000, lazyCalls = 0;
  const callbacks = [], cards = [], timers = new Map();
  const screen = {contains: card => cards.includes(card)};
  const viewport = {getBoundingClientRect: () => ({left:840, right:1920, top:0, bottom:1080})};
  const entry = {name:'search', el:screen, rail:true};
  const App = {
    router: {top: () => entry}, focus: {},
    alive: candidate => candidate === entry,
    parentWith: () => viewport,
    lazy: () => {lazyCalls++;},
    $$: () => cards.filter(card => card.pending), $: (sel, card) => sel === '.tile-ratings' ? card.line : card.meta,
    movieRatings: {enabled: () => true, loadHome(item, cb, active) {callbacks.push({item, cb, active}); return true;}}
  };
  const source = fs.readFileSync('app/js/screens.js', 'utf8').split('  // One browsing probe at a time.')[0] + '}(App));';
  class Clock extends Date {static now() {return now;}}
  let sequence = 0;
  vm.runInNewContext(source, {App, Date: Clock, setTimeout(fn) {timers.set(++sequence, fn); return sequence;}, clearTimeout(id) {timers.delete(id);}});
  function add(left) {
    const card = {
      pending: true, movieForRatings: movie, offsetParent: screen,
      line: {textContent:'', setAttribute() {}}, meta: {textContent:'2026 · ★ 8.2'},
      classList: {contains: name => name === 'pc'},
      getBoundingClientRect: () => ({left, right:left + 172, top:200, bottom:500}),
      removeAttribute() {this.pending = false;}
    };
    cards.push(card);
    return card;
  }
  return {App, cards, add, callbacks, entry, advance: delta => {now += delta;}, lazyCalls: () => lazyCalls};
}

test('visible-card loader skips clipped results and distinguishes missing sources from transient requests', () => {
  const {App, add, callbacks, advance} = setupVisibleCards();
  const clipped = add(400), visible = add(860);
  App.loadVisibleMovieRatings();
  assert.equal(callbacks.length, 1);
  assert.equal(clipped.line.textContent, '');
  callbacks[0].cb(null, 1000030000);
  assert.equal(visible.pending, true);
  assert.equal(visible.line.textContent, '');
  App.loadVisibleMovieRatings();
  assert.equal(callbacks.length, 1);
  advance(30001);
  App.loadVisibleMovieRatings();
  assert.equal(callbacks.length, 2);
  callbacks[1].cb({imdb:'7.5',rt:''});
  assert.equal(visible.line.textContent, 'IMDb 7.5 · RT —');
  assert.equal(visible.meta.textContent, '2026');
  assert.equal(visible.pending, false);
  const missing = add(1100);
  App.loadVisibleMovieRatings();
  callbacks[2].cb(null);
  assert.equal(missing.line.textContent, 'Ratings unavailable');
  assert.equal(missing.meta.textContent, '2026 · ★ 8.2');
});

test('stale screen completions wake the live queue without touching replaced cards', () => {
  const {App, add, callbacks, entry, lazyCalls} = setupVisibleCards();
  const old = add(860);
  App.loadVisibleMovieRatings();
  entry.el = {contains: () => false};
  assert.equal(callbacks[0].active(), false);
  callbacks[0].cb({imdb:'7.5',rt:'88%'});
  assert.equal(lazyCalls(), 1);
  assert.equal(old.line.textContent, '');
});
