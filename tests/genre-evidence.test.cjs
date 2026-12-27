// Genre membership from Details: the C3 case where Science Fiction stopped at
// 2021 because newer listings had empty genre fields and only Details named
// the genre. Synthetic titles only; no request leaves the test.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const account = {type:'xtream', base:'http://fixture.invalid', user:'fixture', pass:'fixture'};

function setup({values = new Map(), creds = account} = {}) {
  const requests = [];
  class XHR {
    open(method, url) { this.url = new URL(url); requests.push(this); }
    send() {}
    reply(value) { this.status = 200; this.responseText = JSON.stringify(value); this.onload(); }
  }
  if (!values.has('iptv_creds')) values.set('iptv_creds', JSON.stringify(creds));
  const context = vm.createContext({window:{}, navigator:{}, document:{addEventListener() {}, removeEventListener() {}}, XMLHttpRequest:XHR,
    localStorage:{getItem:k => values.has(k) ? values.get(k) : null, setItem:(k, v) => values.set(k, v)}, setTimeout, clearTimeout});
  ['core', 'player', 'movie-ratings', 'discovery'].forEach(file => vm.runInContext(fs.readFileSync('app/js/' + file + '.js', 'utf8'), context));
  const App = context.App;
  App.creds = creds;
  App.profileId = 'p1';
  const lists = [];
  return {App, requests, values, lists};
}

function provider(s, categories, records) {
  s.App.loadCats = (type, cb) => cb(null, categories[type] || []);
  s.App.loadList = (type, id, cb) => { s.lists.push([type, id]); cb(null, (records[type] || []).map(s.App.toItem[type])); };
  s.App.dropCache = () => {};
}

function load(App, type) {
  let result;
  App.discovery.load(type, (err, catalog, timing) => { assert.ifError(err); result = {catalog, timing}; });
  return result;
}
const ids = items => Array.from(items || [], item => item.id);
const row = (catalog, name) => (catalog.genres.find(genre => genre.name === name) || {items:[]}).items;

// Details opened somewhere in the app: one provider reply through A.api.
function details(s, type, id, info, extra = {}) {
  const params = type === 'movie' ? {action:'get_vod_info', vod_id:id} : {action:'get_series_info', series_id:id};
  s.App.api(params, () => {});
  s.requests.at(-1).reply(Object.assign({info}, extra));
}

const movieCats = {movie:[{id:'a', name:'Action Movies'}, {id:'s', name:'Sci-Fi & Fantasy'}, {id:'n', name:'New Releases'}]};
function movieRecords() {
  return {movie:[
    {stream_id:1, name:'Older Space Film (2021)', category_id:'s', rating:'6.0'},
    {stream_id:2, name:'Desert Saga Two (2024)', category_id:'a', genre:'', rating:'8.5'},
    {stream_id:3, name:'Desert Saga Two (2024) | 4K', category_id:'n', rating:'8.4'},
    {stream_id:4, name:'Wormhole Voyage (2014)', category_id:'n', genre:'', rating:'8.7'},
    {stream_id:5, name:'Plain Drama (2023)', category_id:'n', rating:'7.0'},
    {stream_id:6, name:'Future Listing (2099)', category_id:'n', rating:'9.0'}
  ]};
}

test('C3 case: Details genres reach a cached catalog on the next load without a new list, build or request', () => {
  const s = setup();
  provider(s, movieCats, movieRecords());
  const first = load(s.App, 'movie');
  assert.deepEqual(ids(row(first.catalog, 'Science Fiction')), [1], 'only the category-tagged 2021 film is known');
  assert.deepEqual(ids(row(first.catalog, 'Action')), [2]);
  const actionRow = first.catalog.genres.find(genre => genre.name === 'Action');
  // Details opened for the 2024 copy and the 2014 film.
  details(s, 'movie', 2, {name:'Desert Saga Two', genre:'Action, Sci-Fi, Adventure'});
  details(s, 'movie', 4, {name:'Wormhole Voyage', genres:[{id:878, name:'Science Fiction'}, {id:18, title:'Drama'}]});
  const requests = s.requests.length;
  const next = load(s.App, 'movie');
  assert.equal(s.lists.length, 1, 'the provider list was not fetched again');
  assert.equal(s.requests.length, requests, 'no request was made');
  assert.equal(next.timing.cachedLoad, 1);
  assert.equal(next.timing.buildMs, undefined);
  assert.equal(next.timing.genreUpdates, 3, 'Science Fiction, Adventure and Drama changed');
  assert.equal(typeof next.timing.rerankMs, 'number');
  // Newest first, then rating; the 2024 film is now in both genres.
  assert.deepEqual(ids(row(next.catalog, 'Science Fiction')), [2, 1, 4]);
  assert.deepEqual(ids(row(next.catalog, 'Action')), [2]);
  assert.deepEqual(ids(row(next.catalog, 'Adventure')), [2]);
  assert.deepEqual(ids(row(next.catalog, 'Drama')), [4]);
  assert.equal(next.timing.rankedEntries, 5, 'only the changed rows were ranked');
  assert.equal(next.catalog.genres.find(genre => genre.name === 'Action'), actionRow, 'unchanged rows are reused');
  assert.equal(next.catalog.items, first.catalog.items);
  assert.equal(next.catalog.picks, first.catalog.picks);
  // The earlier catalog, which a Back snapshot may still show, is unchanged.
  assert.deepEqual(ids(row(first.catalog, 'Science Fiction')), [1]);
  assert.equal(next.catalog.items.find(item => item.id === 2).genre, 'Action, Sci-Fi, Adventure');
  // Nothing new: the same catalog object, nothing ranked.
  const again = load(s.App, 'movie');
  assert.equal(again.catalog, next.catalog);
  assert.equal(again.timing.genreUpdates, 0);
  assert.equal(again.timing.rerankMs, null);
});

test('grouping before pagination: one Details copy brings its whole version card into the genre at its new position', () => {
  const s = setup();
  provider(s, movieCats, movieRecords());
  load(s.App, 'movie');
  details(s, 'movie', 3, {genre:'Science Fiction'});
  const {catalog} = load(s.App, 'movie');
  const results = s.App.discovery.genreVersions(catalog, row(catalog, 'Science Fiction'), 'movie');
  assert.deepEqual(Array.from(results, result => result.item.id), [3, 1]);
  assert.deepEqual(Array.from(results, result => ids(result.copies)), [[2, 3], [1]]);
});

test('the first build uses Details already cached, categories Details name and multi-genre categories', () => {
  const s = setup();
  provider(s, movieCats, movieRecords());
  details(s, 'movie', 4, {genre_names:['Science-Fiction']});
  details(s, 'movie', 5, {genre:''}, {movie_data:{stream_id:5, category_id:'s'}});
  const {catalog} = load(s.App, 'movie');
  assert.deepEqual(ids(row(catalog, 'Science Fiction')), [5, 1, 4]);
  assert.deepEqual(ids(row(catalog, 'Fantasy')), [5, 1]);
  // Future-dated records stay out of genre rows even when Details tag them.
  details(s, 'movie', 6, {genre:'Science Fiction'});
  assert.deepEqual(ids(row(load(s.App, 'movie').catalog, 'Science Fiction')), [5, 1, 4]);
});

test('Details with no genre add nothing, and unknown text or numeric IDs are never read as a genre', () => {
  const s = setup();
  provider(s, movieCats, movieRecords());
  load(s.App, 'movie');
  details(s, 'movie', 2, {genre:''});
  details(s, 'movie', 4, {genre_ids:[878], genres:[878, {id:12}], genre:'Weltraum'});
  const next = load(s.App, 'movie');
  assert.equal(next.timing.genreUpdates, 0);
  assert.deepEqual(ids(row(next.catalog, 'Science Fiction')), [1]);
  assert.equal(s.values.get('velvo_genre_evidence'), undefined);
});

test('series genre rows update from Details the same way', () => {
  const s = setup();
  provider(s, {series:[{id:'d', name:'Drama Series'}]}, {series:[
    {series_id:21, name:'Station Log (2025)', category_id:'d', rating:'8'},
    {series_id:22, name:'Old Station (2019)', category_id:'d', genre:'Sci-Fi & Fantasy', rating:'7'}
  ]});
  const first = load(s.App, 'series');
  assert.deepEqual(ids(row(first.catalog, 'Science Fiction')), [22]);
  details(s, 'series', 21, {name:'Station Log', genre:'Sci-Fi & Fantasy, Drama'});
  const next = load(s.App, 'series');
  assert.deepEqual(ids(row(next.catalog, 'Science Fiction')), [21, 22]);
  assert.deepEqual(ids(row(next.catalog, 'Fantasy')), [21, 22]);
  assert.deepEqual(ids(row(next.catalog, 'Drama')), [21, 22]);
});

test('genres from Details are remembered for the next cold launch of the same account, by matching identity only', () => {
  const values = new Map();
  const s = setup({values});
  provider(s, movieCats, movieRecords());
  load(s.App, 'movie');
  details(s, 'movie', 2, {genre:'Science Fiction'});
  details(s, 'movie', 4, {genre:'Sci-Fi'});
  load(s.App, 'movie');
  const stored = JSON.parse(values.get('velvo_genre_evidence'));
  assert.equal(stored.v, 3);
  assert.equal(stored.scope, JSON.parse(values.get('velvo_resume_account_scope')));
  assert.deepEqual(Object.keys(stored.entries), ['m2', 'm4']);
  assert.equal(stored.entries.m2[1], 'Science Fiction');
  assert.doesNotMatch(values.get('velvo_genre_evidence'), /Desert|Wormhole|fixture/i, 'titles and account details are not stored');

  // A new launch: empty API cache, same storage.
  const cold = setup({values});
  const records = movieRecords();
  records.movie[3].name = 'Wormhole Voyage (2015)';    // same ID now lists another year
  provider(cold, movieCats, records);
  const {catalog} = load(cold.App, 'movie');
  assert.deepEqual(ids(row(catalog, 'Science Fiction')), [2, 1]);
  assert.equal(cold.requests.length, 0);

  // Another account never reads it, and switching accounts removes it.
  const other = setup({values:new Map(values), creds:{...account, user:'someone-else'}});
  provider(other, movieCats, movieRecords());
  assert.deepEqual(ids(row(load(other.App, 'movie').catalog, 'Science Fiction')), [1]);
  const switched = setup({values});
  switched.App.resumeAccountChanged(account, {...account, user:'someone-else'});
  assert.equal(values.get('velvo_genre_evidence'), 'null');
});

test('fresh Details without a genre replace a remembered entry, M3U keeps nothing, and the memory stays bounded', () => {
  const values = new Map();
  const s = setup({values});
  provider(s, movieCats, movieRecords());
  load(s.App, 'movie');
  details(s, 'movie', 2, {genre:'Science Fiction'});
  load(s.App, 'movie');
  assert.ok(JSON.parse(values.get('velvo_genre_evidence')).entries.m2);
  const later = setup({values});
  provider(later, movieCats, movieRecords());
  details(later, 'movie', 2, {genre:''});
  assert.deepEqual(ids(row(load(later.App, 'movie').catalog, 'Science Fiction')), [1]);
  assert.equal(JSON.parse(values.get('velvo_genre_evidence')).entries.m2, undefined);

  // M3U Details never pass through the API cache; whatever evidence a list
  // gives updates the session only.
  const m3u = setup({creds:{type:'m3u', url:'http://fixture.invalid/list.m3u'}});
  provider(m3u, movieCats, movieRecords());
  load(m3u.App, 'movie');
  m3u.App.mediaDetailsEvidence = () => [{id:'2', genre:'Science Fiction', categories:[]}];
  assert.deepEqual(ids(row(load(m3u.App, 'movie').catalog, 'Science Fiction')), [2, 1], 'the session still updates');
  assert.equal(m3u.values.get('velvo_genre_evidence'), undefined);

  const big = setup();
  const many = Array.from({length:850}, (_, i) => ({stream_id:1000 + i, name:'Synthetic Title ' + i + ' (2020)', category_id:'n'}));
  provider(big, movieCats, {movie:many});
  load(big.App, 'movie');
  many.forEach(record => big.App.api({action:'get_vod_info', vod_id:record.stream_id}, () => {}));
  big.requests.forEach(request => request.reply({info:{genre:'Science Fiction'}}));
  const updated = load(big.App, 'movie');
  assert.equal(row(updated.catalog, 'Science Fiction').length, 850);
  const entries = Object.keys(JSON.parse(big.values.get('velvo_genre_evidence')).entries);
  assert.equal(entries.length, 800);
  assert.equal(entries[0], 'm1050', 'the oldest entries were dropped');
});

test('fresh Details replace earlier Details and remembered genres, losses included, but never listing or category genres', () => {
  const values = new Map();
  const s = setup({values});
  provider(s, movieCats, movieRecords());
  load(s.App, 'movie');
  details(s, 'movie', 2, {genre:'Science Fiction, Thriller'});
  details(s, 'movie', 1, {genre:'Science Fiction'});
  load(s.App, 'movie');
  assert.equal(JSON.parse(values.get('velvo_genre_evidence')).entries.m2[1], 'Science Fiction|Thriller');

  // A cold launch recalls Science Fiction; fresh Details then name only Drama.
  const cold = setup({values});
  provider(cold, movieCats, movieRecords());
  const first = load(cold.App, 'movie');
  assert.deepEqual(ids(row(first.catalog, 'Science Fiction')), [2, 1]);
  assert.deepEqual(ids(row(first.catalog, 'Thriller')), [2]);
  const actionRow = first.catalog.genres.find(genre => genre.name === 'Action');
  details(cold, 'movie', 2, {genre:'Drama'});
  // The 2021 film is in a Sci-Fi category: its own Details cannot remove that.
  details(cold, 'movie', 1, {genre:'Drama'});
  const next = load(cold.App, 'movie');
  assert.equal(next.timing.cachedLoad, 1);
  assert.equal(next.timing.genreUpdates, 3, 'Science Fiction, Thriller and Drama changed');
  assert.deepEqual(ids(row(next.catalog, 'Science Fiction')), [1]);
  assert.deepEqual(ids(row(next.catalog, 'Thriller')), []);
  assert.equal(next.catalog.genres.some(genre => genre.name === 'Thriller'), false, 'an emptied row disappears');
  assert.deepEqual(ids(row(next.catalog, 'Drama')), [2, 1]);
  assert.deepEqual(ids(row(next.catalog, 'Action')), [2], 'the listing category still counts');
  assert.equal(next.catalog.genres.find(genre => genre.name === 'Action'), actionRow, 'unchanged rows are reused');
  // The earlier catalog, which a Back snapshot may still show, is unchanged.
  assert.deepEqual(ids(row(first.catalog, 'Science Fiction')), [2, 1]);
  assert.deepEqual(ids(row(first.catalog, 'Thriller')), [2]);
  assert.equal(next.catalog.items.find(item => item.id === 2).genre, 'Drama');
  assert.equal(JSON.parse(values.get('velvo_genre_evidence')).entries.m2[1], 'Drama');

  // Later Details replace these again (the API cache would serve a repeat
  // read from memory, so the arrival is fed directly).
  const feed = cold.App.mediaDetailsEvidence;
  cold.App.mediaDetailsEvidence = (type, all) => all ? feed(type, all) : [{id:'2', genre:'Science Fiction', categories:[]}];
  const third = load(cold.App, 'movie');
  assert.deepEqual(ids(row(third.catalog, 'Science Fiction')), [2, 1]);
  assert.deepEqual(ids(row(third.catalog, 'Drama')), [1]);
  assert.equal(third.catalog.items.find(item => item.id === 2).genre, 'Science Fiction');

  // A listing genre and a duplicate row's genre stay when Details omit them.
  const own = setup();
  const records = movieRecords();
  records.movie.push({stream_id:7, name:'Night Run (2022)', category_id:'n', genre:'Thriller'},
    {stream_id:7, name:'Night Run (2022)', category_id:'n', genre:'Crime'});
  provider(own, movieCats, records);
  details(own, 'movie', 7, {genre:'Science Fiction'});
  const built = load(own.App, 'movie');
  assert.equal(built.catalog.items.find(item => item.id === 7).genre, 'Thriller / Crime / Science Fiction');
  own.App.mediaDetailsEvidence = (type, all) => all ? [] : [{id:'7', genre:'Drama', categories:[]}];
  const replaced = load(own.App, 'movie');
  assert.deepEqual(ids(row(replaced.catalog, 'Science Fiction')), [1]);
  assert.deepEqual(ids(row(replaced.catalog, 'Thriller')), [7]);
  assert.deepEqual(ids(row(replaced.catalog, 'Crime')), [7]);
  assert.deepEqual(ids(row(replaced.catalog, 'Drama')), [7]);
  assert.equal(replaced.catalog.items.find(item => item.id === 7).genre, 'Thriller / Crime / Drama');
});

test('remembered genres need the exact cleaned title and discard earlier record formats', () => {
  const values = new Map();
  const s = setup({values});
  const cats = {movie:[{id:'n', name:'New Releases'}]};
  provider(s, cats, {movie:[{stream_id:9, name:'Saga 東京 (2020)', category_id:'n'}]});
  load(s.App, 'movie');
  details(s, 'movie', 9, {genre:'Science Fiction'});
  load(s.App, 'movie');
  assert.ok(JSON.parse(values.get('velvo_genre_evidence')).entries.m9);

  // The same ID and year now list a different title in the same script.
  const renamed = setup({values});
  provider(renamed, cats, {movie:[{stream_id:9, name:'Saga 大阪 (2020)', category_id:'n'}]});
  assert.deepEqual(ids(row(load(renamed.App, 'movie').catalog, 'Science Fiction')), []);
  for (const name of ['saga 東京 (2020)', 'Saga  東京 (2020)', 'Saga 東京! (2020)']) {
    const other = setup({values});
    provider(other, cats, {movie:[{stream_id:9, name, category_id:'n'}]});
    assert.deepEqual(ids(row(load(other.App, 'movie').catalog, 'Science Fiction')), [], name);
  }
  const same = setup({values});
  provider(same, cats, {movie:[{stream_id:9, name:'Saga 東京 (2020)', category_id:'n'}]});
  assert.deepEqual(ids(row(load(same.App, 'movie').catalog, 'Science Fiction')), [9], 'the exact title still applies');

  // An accent alone separates two titles.
  const accented = setup({values});
  provider(accented, cats, {movie:[{stream_id:10, name:'Çag (2024)', category_id:'n'}]});
  load(accented.App, 'movie');
  details(accented, 'movie', 10, {genre:'Science Fiction'});
  load(accented.App, 'movie');
  const plain = setup({values});
  provider(plain, cats, {movie:[{stream_id:10, name:'Cag (2024)', category_id:'n'}]});
  assert.deepEqual(ids(row(load(plain.App, 'movie').catalog, 'Science Fiction')), []);

  // Records of earlier versions are never read, and the next write replaces them.
  for (const version of [1, 2]) {
    const old = JSON.parse(values.get('velvo_genre_evidence'));
    old.v = version;
    values.set('velvo_genre_evidence', JSON.stringify(old));
    const earlier = setup({values});
    provider(earlier, cats, {movie:[{stream_id:9, name:'Saga 東京 (2020)', category_id:'n'}]});
    assert.deepEqual(ids(row(load(earlier.App, 'movie').catalog, 'Science Fiction')), [], 'version ' + version);
  }
  const v1 = setup({values});
  provider(v1, cats, {movie:[{stream_id:9, name:'Saga 東京 (2020)', category_id:'n'}]});
  assert.deepEqual(ids(row(load(v1.App, 'movie').catalog, 'Science Fiction')), []);
  details(v1, 'movie', 9, {genre:'Drama'});
  load(v1.App, 'movie');
  const rewritten = JSON.parse(values.get('velvo_genre_evidence'));
  assert.equal(rewritten.v, 3);
  assert.deepEqual(Object.keys(rewritten.entries), ['m9']);
  assert.equal(rewritten.entries.m9[1], 'Drama');
});

test('movie Details name genres and categories in info, movie_data or both, on the first build and later', () => {
  const cats = {movie:[{id:'n', name:'New Releases'}, {id:'s', name:'Sci-Fi Movies'}, {id:'h', name:'Horror Movies'}]};
  const records = {movie:[
    {stream_id:1, name:'Info Category (2023)', category_id:'n'},
    {stream_id:2, name:'Data Genre (2022)', category_id:'n'},
    {stream_id:3, name:'Both Parts (2021)', category_id:'n'}
  ]};
  const replies = s => {
    details(s, 'movie', 1, {name:'Info Category', category_id:'s'}, {movie_data:{stream_id:1}});
    details(s, 'movie', 2, {name:'Data Genre'}, {movie_data:{stream_id:2, genre:'Science Fiction'}});
    details(s, 'movie', 3, {genre:'Drama', category_ids:['h']}, {movie_data:{stream_id:3, category_id:'s', genre:'Thriller'}});
  };
  const check = catalog => {
    assert.deepEqual(ids(row(catalog, 'Science Fiction')), [1, 2, 3]);
    assert.deepEqual(ids(row(catalog, 'Horror')), [3]);
    assert.deepEqual(ids(row(catalog, 'Drama')), [3]);
    assert.deepEqual(ids(row(catalog, 'Thriller')), [3]);
  };
  const cold = setup();
  provider(cold, cats, records);
  replies(cold);
  check(load(cold.App, 'movie').catalog);
  const later = setup();
  provider(later, cats, records);
  assert.deepEqual(ids(row(load(later.App, 'movie').catalog, 'Science Fiction')), []);
  replies(later);
  const next = load(later.App, 'movie');
  assert.equal(next.timing.cachedLoad, 1);
  check(next.catalog);
  assert.equal(next.catalog.items.find(item => item.id === 3).genre, 'Drama / Thriller');
});

test('movie Details with movie_data and no info add and remove genres after a cold build too', () => {
  const values = new Map();
  const cats = {movie:[{id:'n', name:'New Releases'}, {id:'s', name:'Sci-Fi Movies'}]};
  const records = {movie:[{stream_id:1, name:'Data Only (2023)', category_id:'n'}, {stream_id:2, name:'Data Category (2022)', category_id:'n'}]};
  const raw = (s, id, movieData) => {
    s.App.api({action:'get_vod_info', vod_id:id}, () => {});
    s.requests.at(-1).reply(movieData ? {movie_data:Object.assign({stream_id:id}, movieData)} : {});
  };
  // First launch: movie_data-only Details read after the build.
  const s = setup({values});
  provider(s, cats, records);
  assert.deepEqual(ids(row(load(s.App, 'movie').catalog, 'Science Fiction')), []);
  raw(s, 1, {genre:'Science Fiction'});
  raw(s, 2, {category_id:'s', genre:''});
  const next = load(s.App, 'movie');
  assert.equal(next.timing.genreUpdates, 1);
  assert.deepEqual(ids(row(next.catalog, 'Science Fiction')), [1, 2]);
  assert.deepEqual(Object.keys(JSON.parse(values.get('velvo_genre_evidence')).entries), ['m1', 'm2']);
  // Next launch: remembered, then fresh movie_data-only Details drop it.
  const cold = setup({values});
  provider(cold, cats, records);
  assert.deepEqual(ids(row(load(cold.App, 'movie').catalog, 'Science Fiction')), [1, 2]);
  raw(cold, 1, {genre:'Drama'});
  raw(cold, 2, {name:'Data Category'});
  const replaced = load(cold.App, 'movie');
  assert.deepEqual(ids(row(replaced.catalog, 'Science Fiction')), []);
  assert.deepEqual(ids(row(replaced.catalog, 'Drama')), [1]);
  assert.deepEqual(Object.keys(JSON.parse(values.get('velvo_genre_evidence')).entries), ['m1']);
  // A reply with neither part marks nothing.
  raw(cold, 3, null);
  assert.equal(load(cold.App, 'movie').timing.genreUpdates, 0);
});
