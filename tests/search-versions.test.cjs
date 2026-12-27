const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {loadApp} = require('./fake-dom.cjs');

// Synthetic titles only: no provider data or stream addresses.
function discovery() {
  const context = vm.createContext({window:{}, navigator:{}, document:{addEventListener() {}},
    localStorage:{getItem() {}, setItem() {}}});
  ['core', 'movie-ratings', 'discovery'].forEach(file => vm.runInContext(fs.readFileSync('app/js/' + file + '.js', 'utf8'), context));
  return context.App;
}

function movie(App, id, name, fields = {}) {
  const item = App.toItem.movie({stream_id:id, name, container_extension:'mp4', ...fields});
  item.searchName = App.norm(item.title);
  return item;
}
const ids = list => Array.from(list, item => item.id);
const rows = results => Array.from(results, result => [result.item.id, ids(result.copies)]);
// The match tiers Search uses: title start, word start, inside a word.
function ranker(App, q) {
  return item => {
    const n = item.searchName || App.norm(item.title), p = n.indexOf(q);
    return p < 0 ? -1 : p === 0 ? 0 : n.charAt(p - 1) === ' ' ? 1 : 2;
  };
}
// Reference: every hit in tier order, uncapped, grouped like a genre page,
// then the first 30 films.
function reference(App, catalog, q) {
  const rank = ranker(App, q), tiers = [[], [], []];
  catalog.items.forEach(item => { const tier = rank(item); if (tier >= 0) tiers[tier].push(item); });
  return rows(App.discovery.genreVersions(catalog, tiers[0].concat(tiers[1], tiers[2]), 'movie').slice(0, 30));
}

test('search groups copies before the 30-film limit, in tier and catalog order, with every eligible copy', () => {
  const App = discovery();
  const latest = new Date().getFullYear();
  const items = [];
  // Twelve films whose title starts with the query, each with three copies.
  for (let f = 0; f < 12; f++) {
    for (let c = 0; c < 3; c++) items.push(movie(App, 1000 + f * 10 + c, `Probe Film ${f} (2020) | ${['1080p', '720p', '4K'][c]}`));
  }
  // Inside-a-word hits; one film's copy later starts with the query, so
  // the film moves up to the first tier at that copy.
  items.push(movie(App, 2001, 'Reprobe Harbor (2019) | 720p'));
  items.push(movie(App, 2002, 'Reprobe Harbor (2019) | 1080p'));
  items.push(movie(App, 2003, 'Copy Of Harbor', {imdb_id:'tt9000001', year:'2019'}));
  items.push(movie(App, 2004, 'Reprobe Harbor (2019)', {imdb_id:'tt9000001'}));
  // Word-start hits, a remake, conflicting IDs and a future record.
  items.push(movie(App, 3001, 'The Probe (2001)'));
  items.push(movie(App, 3002, 'The Probe (1970)'));
  items.push(movie(App, 3003, 'Twin Probe (2010)', {imdb_id:'tt9100001'}));
  items.push(movie(App, 3004, 'Twin Probe (2010)', {imdb_id:'tt9100002'}));
  items.push(movie(App, 3005, `The Probe (${latest + 1})`));
  items.push(movie(App, 3006, `The Probe (${latest + 1}) | 4K`));
  // A sibling that does not match the query still joins its film.
  items.push(movie(App, 4001, 'Harbor Reprobe Alias', {imdb_id:'tt9000001', year:'2019'}));
  items.push(movie(App, 4002, 'Probe Harbor (2019)', {imdb_id:'tt9000001'}));
  // More single first-tier films than fit, so the limit counts films.
  for (let f = 0; f < 25; f++) items.push(movie(App, 5000 + f, `Probe Single ${f} (2018)`));
  const catalog = {items, genres:[]};
  const timing = {};
  const results = App.discovery.searchVersions(catalog, 'movie', ranker(App, 'probe'), 30, timing);
  assert.equal(results.length, 30);
  assert.deepEqual(rows(results).slice(0, 3), [[1000, [1000, 1001, 1002]], [1010, [1010, 1011, 1012]], [1020, [1020, 1021, 1022]]]);
  // Harbor moved up to the first tier at its first title-start copy, and
  // lists every copy, including the one whose title does not match.
  assert.deepEqual(rows(results)[12], [4002, [2001, 2002, 2003, 2004, 4001, 4002]]);
  assert.deepEqual(ids(results.map(result => result.item)).slice(13), Array.from({length:17}, (_, i) => 5000 + i));
  assert.deepEqual(rows(results), reference(App, catalog, 'probe'));
  assert.equal(typeof timing.indexMs, 'number');
  assert.equal(typeof timing.groupMs, 'number');

  // Without first-tier hits the later tiers show, each in catalog order.
  // Remakes and future records stay single.
  const later = {items:items.filter(item => item.id >= 2001 && item.id <= 4001), genres:[]};
  const narrow = App.discovery.searchVersions(later, 'movie', ranker(App, 'probe'), 30);
  assert.deepEqual(rows(narrow), [[3001, [3001]], [3002, [3002]], [3003, [3003]], [3004, [3004]], [3005, [3005]], [3006, [3006]],
    [2001, [2001, 2002, 2003, 2004, 4001]]]);
  assert.deepEqual(rows(narrow), reference(App, later, 'probe'));
  // Conflicting IDs stay apart.
  const twin = App.discovery.searchVersions(catalog, 'movie', ranker(App, 'twin'), 30);
  assert.deepEqual(rows(twin), [[3003, [3003]], [3004, [3004]]]);
  assert.deepEqual(rows(App.discovery.searchVersions(catalog, 'movie', ranker(App, 'nothing'), 30)), []);
});

test('search grouping matches the uncapped reference on varied catalogs and stops early like ungrouped search', () => {
  const App = discovery();
  let seed = 7;
  const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const words = ['probe', 'reprobe', 'the probe', 'harbor', 'summit', 'probes', 'xprobe'];
  // Sizes from a few hits to far more than the limit in every tier, with
  // films whose copies match in different tiers.
  for (let round = 0; round < 60; round++) {
    const items = [], size = 20 + random(600), films = 5 + random(120);
    for (let i = 0; i < size; i++) {
      const film = random(films), year = 1990 + film % 30;
      const name = `${words[random(words.length)]} ${film} (${year})${random(3) ? ' | ' + ['1080p', '720p', '4K', 'CAM'][random(4)] : ''}`;
      items.push(movie(App, round * 1000 + i, name, random(2) ? {} : {imdb_id:`tt${8000000 + film}`, year:String(year)}));
    }
    const catalog = {items, genres:[]};
    for (const q of ['probe', 'pro', 'robe', 'har', '1 (', 'e 1']) {
      assert.deepEqual(rows(App.discovery.searchVersions(catalog, 'movie', ranker(App, q), 30)), reference(App, catalog, q), `round ${round}, ${q}`);
    }
  }
  // Thirty films at the title start end the scan, as before grouping.
  const items = [];
  for (let i = 0; i < 2000; i++) items.push(movie(App, i, `Probe ${i} (2015)`));
  let calls = 0;
  const rank = ranker(App, 'probe');
  const results = App.discovery.searchVersions({items, genres:[]}, 'movie', item => { calls++; return rank(item); }, 30);
  assert.equal(results.length, 30);
  assert.equal(calls, 30);
});

test('search reuses the genre pages\' version index for the same loaded catalog and never mixes series', () => {
  const App = discovery();
  const items = [movie(App, 1, 'Shared Fixture (2020) | 1080p'), movie(App, 2, 'Shared Fixture (2020) | 4K'), movie(App, 3, 'Other (2020)')];
  const catalog = {items, genres:[{name:'Action', items}]};
  const first = {}, second = {}, genre = {};
  App.discovery.searchVersions(catalog, 'movie', ranker(App, 'shared'), 30, first);
  assert.equal(typeof first.indexMs, 'number');
  App.discovery.searchVersions(catalog, 'movie', ranker(App, 'other'), 30, second);
  assert.equal(second.indexMs, null);
  App.discovery.genreVersions(catalog, items, 'movie', genre);
  assert.equal(genre.indexMs, null);
  // A reranked catalog keeps its items, so the index stays.
  const reranked = {items, genres:[]}, again = {};
  assert.deepEqual(rows(App.discovery.searchVersions(reranked, 'movie', ranker(App, 'shared'), 30, again)), [[1, [1, 2]]]);
  assert.equal(again.indexMs, null);
});

// ---------------------------------------------------------------- search screen

function setupSearch({coldSeries = false} = {}) {
  const s = loadApp({scripts:['discovery']}), A = s.A;
  const peak = [
    {id:100, title:'Fixture Peak', year:'2024', badges:['1080p', 'Hindi'], ext:'mp4'},
    {id:101, title:'Fixture Peak', year:'2024', badges:['4K', 'HDR'], ext:'mp4'},
    {id:102, title:'Fixture Peak', year:'2024', badges:['CAM'], ext:'mp4'}
  ];
  // A copy whose own title does not match joins by its IMDb ID.
  const alias = {id:103, title:'Localized Summit', year:'2024', imdbId:'tt5550001', badges:['720p'], ext:'mp4'};
  peak[1].imdbId = 'tt5550001';
  const movies = [
    {id:1, title:'Fixture Plain', year:'2023', badges:[], ext:'mp4'},
    peak[0], {id:2, title:'Fixture Remake', year:'1990', badges:[], ext:'mp4'}, peak[1], alias, peak[2],
    {id:3, title:'Fixture Remake', year:'2022', badges:[], ext:'mp4'}
  ].map(item => ({type:'movie', poster:`fixture-${item.id}.jpg`, rating:'7.0', searchName:A.norm(item.title), ...item}));
  const series = [
    {id:200, title:'Fixture Show', year:'2020'}, {id:201, title:'Fixture Show', year:'2020'}
  ].map(item => ({type:'series', poster:'', rating:'7.0', badges:[], searchName:A.norm(item.title), ...item}));
  const movieCatalog = {items:movies, latest:[], picks:[], genres:[]};
  const seriesCatalog = {items:series, latest:[], picks:[], genres:[]};
  const pending = {};
  A.discovery.load = (type, cb) => {
    if (type === 'movie') cb(null, movieCatalog);
    else if (coldSeries) pending.series = () => cb(null, seriesCatalog);
    else cb(null, seriesCatalog);
  };
  A.loadCats = (type, cb) => { if (coldSeries) pending.cats = () => cb(null, []); else cb(null, []); };
  A.loadList = (type, id, cb) => cb(null, [{type:'live', id:300, title:'Fixture Channel'}]);
  A.dropCache = () => {};
  A.t = text => text;
  A.screens.detail = {render(el) {el.appendChild(A.fc(A.h('span', 'btn'), 'test-detail'));}};
  s.R.root('search');
  const el = () => s.R.top().el;
  const overlay = () => A.$('.version-ov', el());
  const options = () => Array.from(A.$$('.version-opt', el()), node => [node.getAttribute('data-key'), A.$('.version-label', node).textContent]);
  const results = () => Array.from(A.$$('.results .row', el()), row => [A.$('.t-row', row).textContent,
    Array.from(A.$$('.pc', row), card => {
      const chip = A.$('.versions-chip', card);
      return card.getAttribute('data-key') + (chip ? ' ' + chip.textContent : '');
    })]);
  function flush() {
    for (const [id, timer] of [...s.timers]) if (timer.delay === 250) { s.timers.delete(id); timer.fn(); }
  }
  function search(text) {
    for (const ch of text) s.F.byKey(ch === ' ' ? 'k-sp' : 'k-' + ch).onok();
    flush();
  }
  // Dictation the TV commits after its keyboard closed.
  function dictate(text) {
    const input = A.$('.search-native', el());
    input.value = text;
    input.handlers.input({});
  }
  const debounced = () => [...s.timers.values()].filter(timer => timer.delay === 250).map(timer => timer.fn);
  return {...s, el, overlay, options, results, search, flush, dictate, debounced, pending};
}

test('Search shows one Movies card per film with the shared version count; Series and Live rows are unchanged', () => {
  const s = setupSearch();
  s.search('fixture');
  assert.deepEqual(s.results(), [
    ['Diziler · 2', ['r-series200', 'r-series201']],
    ['Filmler · 4', ['r-movie1', 'r-movie100 4 versions ▾', 'r-movie2', 'r-movie3']],
    ['Canlı TV · 1', ['r-live300']]
  ]);
  assert.equal(s.F.byKey('r-movie100').classList.contains('has-versions'), true);
  // A single copy opens Details directly.
  s.F.set(s.F.byKey('r-movie2'));
  s.press('ENTER');
  assert.equal(s.R.top().name, 'detail');
  assert.equal(s.R.top().params.id, 2);
  assert.equal(s.R.top().params.pickedCopy, undefined);
  s.press('BACK');
  assert.equal(s.R.top().name, 'search');
  assert.equal(s.key(), 'r-movie2');
  assert.equal(s.overlay(), null);
});

test('OK opens the version menu; Up and Down move; Back and Escape close it before deleting letters or leaving', () => {
  const s = setupSearch();
  s.search('fixture');
  const card = s.F.byKey('r-movie100');
  s.F.set(card);
  s.press('ENTER');
  assert.ok(s.overlay());
  assert.equal(s.F.modal, s.A.$('.version-menu', s.el()));
  assert.deepEqual(s.options(), [['version-101', '4K · HDR'], ['version-100', '1080p · Hindi'], ['version-103', '720p'], ['version-102', 'CAM Rip']]);
  assert.equal(s.key(), 'version-101');
  s.press('UP');
  assert.equal(s.key(), 'version-101');
  s.press('DOWN');
  s.press('LEFT');
  s.press('RIGHT');
  assert.equal(s.key(), 'version-100');
  s.press('BACK');
  assert.equal(s.overlay(), null);
  assert.equal(s.F.modal, null);
  assert.equal(s.key(), 'r-movie100');
  assert.equal(s.R.top().name, 'search');
  assert.equal(s.R.top().state.q, 'fixture');
  s.press('ENTER');
  s.press('ESC');
  assert.equal(s.overlay(), null);
  assert.equal(s.key(), 'r-movie100');
  assert.equal(s.R.top().state.q, 'fixture');
  // Backspace inside the menu neither deletes a letter nor closes it.
  s.press('ENTER');
  s.press('BACKSPACE');
  assert.ok(s.overlay());
  assert.equal(s.R.top().state.q, 'fixture');
  // A click outside the menu dismisses it to its poster.
  s.overlay().handlers.click({target:s.overlay()});
  assert.equal(s.overlay(), null);
  assert.equal(s.key(), 'r-movie100');
});

test('a chosen version opens that exact copy\'s Details and Back restores the query, menu and choice', () => {
  const s = setupSearch();
  s.search('fixture');
  s.F.set(s.F.byKey('r-movie100'));
  s.press('ENTER');
  s.press('DOWN');
  s.press('DOWN');
  s.press('ENTER');
  assert.equal(s.R.top().name, 'detail');
  assert.equal(s.R.top().params.id, 103);
  assert.equal(s.R.top().params.item.id, 103);
  assert.equal(s.R.top().params.pickedCopy, true);
  s.press('BACK');
  assert.equal(s.R.top().name, 'search');
  assert.equal(s.R.top().state.q, 'fixture');
  assert.ok(s.overlay());
  assert.equal(s.key(), 'version-103');
  assert.equal(s.A.$('.pc.versions-open', s.el()).getAttribute('data-key'), 'r-movie100');
  s.press('BACK');
  assert.equal(s.key(), 'r-movie100');
  s.press('ENTER');
  assert.equal(s.key(), 'version-103');
  // The pointer chooses too.
  s.pointer.hover(s.F.byKey('version-102'));
  s.pointer.click(s.F.byKey('version-102'));
  assert.equal(s.R.top().params.id, 102);
  assert.equal(s.R.top().params.pickedCopy, true);
  s.press('ESC');
  assert.equal(s.key(), 'version-102');
});

test('a new query from the keyboard or voice closes a stale menu and Back no longer reopens it', () => {
  const s = setupSearch();
  s.search('fixture');
  s.F.set(s.F.byKey('r-movie100'));
  s.press('ENTER');
  assert.ok(s.overlay());
  // Dictation committed after the keyboard closed, debounced.
  s.dictate('fixture pe');
  assert.ok(s.overlay(), 'the menu stays until the new results replace it');
  s.flush();
  assert.equal(s.overlay(), null);
  assert.equal(s.F.modal, null);
  assert.ok(s.F.cur && s.el().contains(s.F.cur));
  assert.equal(s.A.$('.key', s.el()), s.F.cur);
  assert.deepEqual(s.results(), [['Filmler · 1', ['r-movie100 4 versions ▾']]]);
  assert.equal(s.R.top().state.versionMenu, null);
  // A menu opened for the new results returns from Details as usual.
  s.F.set(s.F.byKey('r-movie100'));
  s.press('ENTER');
  s.press('ENTER');
  assert.equal(s.R.top().params.id, 101);
  s.press('BACK');
  assert.equal(s.R.top().state.q, 'fixture pe');
  assert.equal(s.key(), 'version-101');
  s.press('BACK');
  assert.equal(s.key(), 'r-movie100');
  assert.equal(s.R.top().state.versionMenu, null);
});

test('rows that arrive later leave an open menu alone, and Back after they arrive reopens it on the chosen copy', () => {
  const s = setupSearch({coldSeries:true});
  s.search('fixture');
  // Movies arrive first, so their row leads until the series catalog loads.
  assert.deepEqual(s.results().map(row => row[0]), ['Filmler · 4']);
  s.F.set(s.F.byKey('r-movie100'));
  s.press('ENTER');
  const modal = s.F.modal;
  s.pending.series();
  assert.equal(s.F.modal, modal);
  assert.equal(s.key(), 'version-101');
  assert.deepEqual(s.results().map(row => row[0]), ['Filmler · 4', 'Diziler · 2']);
  s.press('DOWN');
  s.press('ENTER');
  assert.equal(s.R.top().params.id, 100);
  // The live catalog finishes while Details is open; the old callback is ignored.
  s.pending.cats();
  assert.equal(s.R.top().name, 'detail');
  s.press('BACK');
  // Warm results now lead with Series; the menu still reopens on its card.
  assert.deepEqual(s.results().map(row => row[0]), ['Diziler · 2', 'Filmler · 4', 'Canlı TV · 1']);
  assert.ok(s.overlay());
  assert.equal(s.key(), 'version-100');
  assert.equal(s.A.$('.pc.versions-open', s.el()).getAttribute('data-key'), 'r-movie100');
});

test('Back from a result card still leaves Search once the menu is closed', () => {
  const s = setupSearch();
  s.A.screens.home = {render(el) {el.appendChild(s.A.fc(s.A.h('span', 'btn'), 'test-home'));}};
  s.search('fixture');
  s.F.set(s.F.byKey('r-movie100'));
  s.press('ENTER');
  s.press('ENTER');
  assert.equal(s.R.top().params.id, 101);
  s.press('BACK');
  s.press('BACK');
  s.press('BACK');
  // From a result card, Back leaves Search as before.
  assert.equal(s.R.top().name, 'home');
});

for (const when of ['in Details', 'after Back']) {
  test(`a version chosen before late dictation is searched survives a late refresh ${when}`, () => {
    const s = setupSearch();
    s.search('fixture');
    s.F.set(s.F.byKey('r-movie100'));
    s.press('ENTER');
    s.press('DOWN');
    s.dictate('fixture pe');
    const [late] = s.debounced();
    assert.equal(typeof late, 'function');
    s.press('ENTER');
    assert.equal(s.R.top().params.id, 100);
    assert.deepEqual(s.debounced(), [], 'leaving Search cancels its pending refresh');
    // The refresh stays harmless even if it runs anyway.
    if (when === 'in Details') {
      const modal = s.F.modal = s.el();
      late();
      assert.equal(s.F.modal, modal);
      assert.equal(s.key(), 'test-detail');
      s.F.modal = null;
    }
    s.press('BACK');
    if (when === 'after Back') late();
    assert.equal(s.R.top().state.q, 'fixture pe');
    assert.deepEqual(s.results(), [['Filmler · 1', ['r-movie100 4 versions ▾']]]);
    assert.ok(s.overlay());
    assert.equal(s.F.modal, s.A.$('.version-menu', s.el()));
    assert.equal(s.key(), 'version-100');
    assert.ok(s.el().contains(s.F.cur));
    s.press('BACK');
    assert.equal(s.overlay(), null);
    assert.equal(s.key(), 'r-movie100');
    // The restored page still searches.
    s.dictate('fixture');
    s.flush();
    assert.equal(s.results().length, 3);
  });
}

test('dictation while a card is focused moves focus to the keyboard, so OK cannot open a removed card', () => {
  for (const [from, query, rows] of [['r-movie100', 'nomatch', 0], ['r-movie2', 'nomatch', 0], ['r-movie100', 'f', 0],
    ['r-movie100', 'fixture pe', 1], ['r-series200', 'fixture pe', 1]]) {
    const s = setupSearch();
    s.search('fixture');
    const card = s.F.byKey(from);
    s.F.set(card);
    s.dictate(query);
    assert.equal(s.F.cur, card, 'focus stays until the results are replaced');
    s.flush();
    assert.equal(s.results().length, rows);
    assert.equal(s.key(), 'k-a');
    assert.ok(s.el().contains(s.F.cur));
    assert.equal(card.classList.contains('focus'), false);
    s.press('ENTER');
    assert.equal(s.R.top().name, 'search');
    assert.equal(s.overlay(), null);
    assert.equal(s.F.modal, null);
    assert.equal(s.R.top().state.q, query + 'a');
  }
});

test('typing keeps its key focused, and rows that arrive later leave a focused card alone', () => {
  const s = setupSearch({coldSeries:true});
  s.F.set(s.F.byKey('k-e'));
  s.search('fixture');
  assert.equal(s.key(), 'k-e');
  s.F.set(s.F.byKey('search-voice'));
  s.dictate('fixture p');
  s.flush();
  assert.equal(s.key(), 'search-voice');
  const card = s.F.byKey('r-movie100');
  s.F.set(card);
  const vtrack = s.A.$('.vtrack', s.el());
  vtrack._off = -200;
  s.pending.series();
  s.pending.cats();
  assert.equal(s.F.cur, card);
  assert.ok(s.el().contains(card));
  assert.equal(vtrack._off, -200);
});

test('a changed query shows its results, or its message, from the top', () => {
  const s = setupSearch();
  s.search('fixture');
  const vtrack = s.A.$('.vtrack', s.el());
  for (const query of ['fixture pe', 'nomatch', 'f', '']) {
    vtrack._off = -350;
    vtrack.style.transform = 'translateY(-350px)';
    s.dictate(query);
    assert.equal(vtrack._off, -350);
    s.flush();
    assert.equal(vtrack._off, 0, query);
    assert.equal(vtrack.style.transform, 'translateY(0px)');
  }
});

test('a query changed before Back finished restoring drops the old view', () => {
  const s = setupSearch({coldSeries:true});
  s.search('fixture');
  s.F.set(s.F.byKey('r-movie2'));
  // Details opens before the new query, which no longer has that card, runs.
  s.dictate('fixture pe');
  s.press('ENTER');
  assert.equal(s.R.top().params.id, 2);
  s.press('BACK');
  assert.equal(s.F.cur, null, 'focus waits for the remaining catalogs');
  s.dictate('fixture');
  s.flush();
  assert.equal(s.key(), 'k-a');
  s.pending.series();
  s.pending.cats();
  assert.equal(s.key(), 'k-a');
});
