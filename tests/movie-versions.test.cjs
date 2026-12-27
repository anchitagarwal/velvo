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
  const {catName, ...raw} = fields;
  return {...App.toItem.movie({stream_id:id, name, container_extension:'mp4', ...raw}), catName:catName || ''};
}
const ids = list => Array.from(list, item => item.id);
const groups = (App, items) => Array.from(App.discovery.groupVersions(items), group => ids(group.copies));
const labels = (App, copies, mark) => Array.from(App.discovery.versionOptions(copies, mark), option => [option.item.id, option.label]);

test('copies group by valid IMDb ID or exact cleaned title and year, keeping the first ranked card and every copy', () => {
  const App = discovery();
  const items = [
    movie(App, 1, 'Fixture Peak (2024) | 1080p'),
    movie(App, 2, 'Another Film (2024)'),
    movie(App, 3, 'Fixture Peak - 2024 | CAM'),
    movie(App, 4, 'Localized Peak', {imdb_id:'tt1234567', year:'2024'}),
    movie(App, 5, 'Fixture Peak (2024) | 4K', {imdb_id:'https://www.imdb.com/title/tt1234567/'}),
    movie(App, 6, 'Fixture Peak (1998)'),
    movie(App, 7, 'Fixture Peak (2024) | Trailer'),
    movie(App, 8, 'Fixture Peak', {imdb_id:'nm1234567', year:'2024'}),
    movie(App, 9, 'fixture peak (2024)')
  ];
  // The title copies join the only IMDb film with that title and year. The
  // remake, the trailer and the other title stay separate; an invalid ID is
  // ignored in favor of the title. Case is folded, words and accents are not.
  assert.deepEqual(groups(App, items), [[1, 3, 4, 5, 8, 9], [2], [6], [7]]);
  const grouped = App.discovery.groupVersions(items);
  assert.equal(grouped[0].item.id, 1);
  assert.equal(grouped.reduce((sum, group) => sum + group.copies.length, 0), items.length);
});

test('conflicting IDs and years never merge, and an ambiguous title does not bridge two films', () => {
  const App = discovery();
  const items = [
    movie(App, 1, 'Twin Fixture (2020)', {imdb_id:'tt1111111'}),
    movie(App, 2, 'Twin Fixture (2020)', {imdb_id:'tt2222222'}),
    movie(App, 3, 'Twin Fixture (2020) | 1080p'),
    movie(App, 4, 'Twin Fixture (2020) | 720p', {imdb_id:'tt1111111'}),
    movie(App, 5, 'Split Fixture (2019)', {imdb_id:'tt3333333'}),
    movie(App, 6, 'Split Fixture (2021)', {imdb_id:'tt3333333'}),
    movie(App, 7, 'Split Fixture', {imdb_id:'tt3333333'}),
    movie(App, 8, 'Split Fixture (2019) | 4K', {imdb_id:'tt3333333'}),
    movie(App, 9, 'Year Clash (2020)', {year:'2021', imdb_id:'tt4444444'}),
    movie(App, 10, 'Year Clash (2021)', {imdb_id:'tt4444444'}),
    movie(App, 11, 'Undated Fixture'),
    movie(App, 12, 'Undated Fixture')
  ];
  assert.deepEqual(groups(App, items), [[1, 4], [2], [3], [5, 8], [6], [7], [9], [10], [11], [12]]);
});

test('grouping stays near linear for a large genre', () => {
  const App = discovery();
  const items = [];
  for (let i = 0; i < 30000; i++) items.push(movie(App, i, `Fixture ${i % 10000} (${2000 + i % 20})`, i % 3 ? {} : {imdb_id:`tt${String(1000000 + i % 10000)}`}));
  const started = Date.now(), grouped = App.discovery.groupVersions(items);
  assert.ok(Date.now() - started < 3000);
  assert.equal(grouped.reduce((sum, group) => sum + group.copies.length, 0), items.length);
});

test('version labels lead with quality and add only the details that tell copies apart', () => {
  const App = discovery();
  const peak = [
    movie(App, 1, 'Fixture Peak (2024) | CAM'),
    movie(App, 2, 'Fixture Peak (2024) | 1080p | Hindi'),
    movie(App, 3, 'Fixture Peak (2024) | 720p'),
    movie(App, 4, 'Fixture Peak (2024) | 4K | HDR | Netflix'),
    movie(App, 5, 'Fixture Peak (2024)'),
    movie(App, 6, 'Fixture Peak (2024) | 1080p', {container_extension:'mkv'}),
    movie(App, 7, 'Fixture Peak (2024) | 1080p'),
    movie(App, 8, 'Fixture Peak (2024) | SD')
  ];
  assert.deepEqual(labels(App, peak), [[4, '4K · HDR'], [2, '1080p · Hindi'], [6, '1080p · MKV'], [7, '1080p · MP4'],
    [3, '720p'], [8, 'SD'], [5, 'MP4'], [1, 'CAM Rip']]);
  // A marked copy leads; otherwise the order above applies. Recent session
  // evidence reads "Last worked", a stored verified alternate "Verified".
  assert.deepEqual(labels(App, peak, {id:3, recent:true}).slice(0, 2), [[3, '720p'], [4, '4K · HDR']]);
  assert.equal(App.discovery.versionOptions(peak, {id:3, recent:true})[0].tag, 'Last worked');
  assert.equal(App.discovery.versionOptions(peak, {id:3, recent:false})[0].tag, 'Verified');
  assert.deepEqual(Array.from(App.discovery.versionOptions(peak, {id:3, recent:true}).slice(1), option => option.tag), Array(7).fill(''));
  assert.equal(App.discovery.versionOptions(peak).at(-1).prerelease, true);

  const same = [movie(App, 1, 'Same Fixture (2022) | 1080p'), movie(App, 2, 'Same Fixture (2022) | 1080p'), movie(App, 3, 'Same Fixture (2022) | 1080p')];
  assert.deepEqual(labels(App, same), [[1, '1080p'], [2, '1080p · Copy 2'], [3, '1080p · Copy 3']]);

  const cuts = [
    movie(App, 1, 'Cut Fixture', {imdb_id:'tt5555555', year:'2021'}),
    movie(App, 2, 'Cut Fixture 4K HDR', {imdb_id:'tt5555555', year:'2021'}),
    movie(App, 3, 'Cut Fixture (2021) | Extended Version'),
    movie(App, 4, 'Cut Fixture (2021)', {catName:'English Movies'}),
    movie(App, 5, 'Cut Fixture (2021)', {catName:'Hindi Dubbed'}),
    movie(App, 6, 'Cut Fixture (2021) | WEB-DL | 1080p'),
    movie(App, 7, 'Cut Fixture (2021) | BluRay | 1080p')
  ];
  assert.deepEqual(labels(App, cuts), [[2, '4K · HDR'], [6, '1080p · WEB'], [7, '1080p · Blu-ray'], [1, 'MP4'],
    [3, 'MP4 · Extended'], [4, 'MP4 · English'], [5, 'MP4 · Hindi']]);
});

test('labels stay truthful: explicit tags win, and distinct sources, scans and cuts keep their own names', () => {
  const App = discovery();
  // A category that names several qualities says nothing about one copy.
  const mixed = [
    movie(App, 1, 'Mixed Fixture (2023) | 720p', {catName:'4K/HD Movies'}),
    movie(App, 2, 'Mixed Fixture (2023)', {catName:'4K/HD Movies'}),
    movie(App, 3, 'Mixed Fixture (2023)', {catName:'4K UHD Movies'}),
    movie(App, 4, 'Mixed Fixture (2023) | 1080p', {catName:'4K UHD Movies'})
  ];
  assert.deepEqual(labels(App, mixed), [[3, '4K'], [4, '1080p'], [1, '720p'], [2, 'MP4']]);
  const kinds = [
    movie(App, 1, 'Kind Fixture (2023) | 1080p | Remux'),
    movie(App, 2, 'Kind Fixture (2023) | 1080p | BluRay'),
    movie(App, 3, 'Kind Fixture (2023) | 1080i'),
    movie(App, 4, 'Kind Fixture (2023) | Uncut'),
    movie(App, 5, 'Kind Fixture (2023) | Unrated'),
    movie(App, 6, 'Kind Fixture (2023) | HDTC'),
    movie(App, 7, 'Kind Fixture (2023) | HDCAM'),
    movie(App, 8, 'Kind Fixture (2023) | HDTS'),
    movie(App, 9, 'Kind Fixture (2023) | TS')
  ];
  assert.deepEqual(labels(App, kinds), [[1, '1080p · Remux'], [2, '1080p · Blu-ray'], [3, '1080i'], [4, 'MP4 · Uncut'],
    [5, 'MP4 · Unrated'], [9, 'MP4'], [6, 'Telecine'], [8, 'Telesync'], [7, 'CAM Rip']]);
  // A title that contains a cut's name is not that cut.
  const cut = [movie(App, 1, 'The Final Cut (2004)'), movie(App, 2, 'The Final Cut (2004) | 1080p'), movie(App, 3, 'The Final Cut (2004) | Extended')];
  assert.deepEqual(groups(App, cut), [[1, 2, 3]]);
  assert.deepEqual(labels(App, cut), [[2, '1080p'], [1, 'MP4'], [3, 'MP4 · Extended']]);
});

test('trailing release tags label and group copies even when every copy has them, without eating title words', () => {
  const App = discovery();
  const tagged = [movie(App, 1, 'Tag Fixture 4K HDR', {year:'2021'}), movie(App, 2, 'Tag Fixture 1080p CAM', {year:'2021'}),
    movie(App, 3, 'Tag Fixture WEB-DL 720p', {year:'2021'}), movie(App, 4, 'Tag Fixture Dolby Vision 2160p', {year:'2021'})];
  assert.deepEqual(groups(App, tagged), [[1, 2, 3, 4]]);
  assert.deepEqual(labels(App, tagged), [[1, '4K · HDR'], [4, '4K · Dolby Vision'], [3, '720p · WEB'], [2, 'CAM Rip']]);
  const bracketed = [movie(App, 1, 'Bracket Fixture (2022) [4K]'), movie(App, 2, 'Bracket Fixture (2022) [1080p]'),
    movie(App, 3, 'Bracket Fixture (2022) [Hindi]'), movie(App, 4, 'Bracket Fixture (2023) [1080p]')];
  assert.deepEqual(groups(App, bracketed), [[1, 2, 3], [4]]);
  assert.deepEqual(labels(App, bracketed.slice(0, 3)), [[1, '4K'], [2, '1080p'], [3, 'MP4 · Hindi']]);
  // Title words that look like tags stay: a lone "Cam", "HD" or "Final Cut",
  // a tag before the title's last word, and part numbers.
  const kept = [
    movie(App, 1, 'Cam (2018)'), movie(App, 2, 'Cam 1080p (2018)'), movie(App, 3, 'Cam HD (2018)'),
    movie(App, 4, 'Night Cam 1080p (2019)'), movie(App, 5, 'Night (2019)'), movie(App, 6, 'Night Cam (2019)'),
    movie(App, 7, 'Fixture Part 2 1080p (2015)'), movie(App, 8, 'Fixture (2015)'), movie(App, 9, 'Fixture Part 2 (2015)'),
    movie(App, 10, '1080p (2016)'), movie(App, 11, '1080p (2016) | 720p')
  ];
  assert.deepEqual(groups(App, kept), [[1, 2], [3], [4, 6], [5], [7, 9], [8], [10, 11]]);
  assert.deepEqual(labels(App, [kept[0], kept[1]]), [[2, '1080p'], [1, 'MP4']]);
});

test('contradictory years and placeholder IDs never group, while the display year and other matching stay unchanged', () => {
  const App = discovery();
  const items = [
    movie(App, 1, 'Clash Fixture (2024) | 2023'),
    movie(App, 2, 'Clash Fixture (2023)'),
    movie(App, 3, 'Clash Fixture (2023)', {year:'2024'}),
    movie(App, 4, 'Clash Fixture (2023) | 1080p', {year:'2023'}),
    movie(App, 5, 'Alpha Fixture (2020)', {imdb_id:'tt0000000'}),
    movie(App, 6, 'Beta Fixture (2020)', {imdb_id:'tt0000000'}),
    movie(App, 7, 'Alpha Fixture (2020) | 1080p', {imdb_id:'tt00000000'})
  ];
  assert.deepEqual(groups(App, items), [[1], [2, 4], [3], [5, 7], [6]]);
  assert.equal(items[0].year, '2023');
  assert.equal(items[2].year, '2023');
  assert.equal(items[0].yearConflict, true);
  assert.equal(items[2].yearConflict, true);
  assert.equal('yearConflict' in items[1], false);
  assert.equal('yearConflict' in items[3], false);
  assert.equal('yearConflict' in App.toItem.movie({stream_id:8, name:'Fixture - 2025', year:'0000'}), false);
});

test('genre cards gather copies from the whole normalized catalog, excluding future records and unrelated films', () => {
  const App = discovery();
  const latest = new Date().getFullYear();
  App.loadCats = (type, cb) => cb(null, [{id:'1', name:'Action Movies'}, {id:'2', name:'Drama Movies'}]);
  App.loadList = (type, id, cb) => cb(null, [
    {stream_id:1, name:'Wide Fixture (2021) | 1080p', category_id:'1', imdb_id:'tt7100001'},
    {stream_id:2, name:'Other Action (2021)', category_id:'1'},
    {stream_id:3, name:'Wide Fixture (2021) | 4K', category_id:'2'},
    {stream_id:4, name:`Wide Fixture (2021) | 720p`, category_id:'2', year:String(latest + 1)},
    {stream_id:5, name:`Future Fixture (${latest + 1})`, category_id:'2'},
    {stream_id:6, name:'Wide Fixture (2021) | CAM', category_id:'1'},
    {stream_id:7, name:'Twin Outside (2020) | 1080p', category_id:'1'},
    {stream_id:8, name:'Twin Outside (2020)', category_id:'2', imdb_id:'tt7000001'},
    {stream_id:9, name:'Twin Outside (2020)', category_id:'2', imdb_id:'tt7000002'},
    {stream_id:10, name:'Drama Fixture (2021)', category_id:'2'},
    // A future record with the same ID would make the undated copy 12
    // ambiguous if it took part in matching.
    {stream_id:11, name:`Wide Fixture (${latest + 1}) | 4K`, category_id:'2', imdb_id:'tt7100001'},
    {stream_id:12, name:'Wide Fixture | 720p', category_id:'2', imdb_id:'tt7100001'}
  ].map(record => ({container_extension:'mp4', ...record})).map(App.toItem.movie));
  App.dropCache = () => {};
  let catalog;
  App.discovery.load('movie', (err, data) => { assert.ifError(err); catalog = data; });
  const action = catalog.genres.find(genre => genre.name === 'Action');
  const results = App.discovery.genreVersions(catalog, action.items);
  assert.deepEqual(Array.from(results, result => [result.item.id, ids(result.copies)]).sort((a, b) => a[0] - b[0]),
    [[1, [1, 3, 6, 12]], [2, [2]], [7, [7]]]);
  // The card keeps its own ranked record and position.
  assert.deepEqual(Array.from(results, result => result.item.id), Array.from(action.items, item => item.id).filter(id => id !== 6));
  // The index is built once per loaded list.
  const first = App.discovery.genreVersions(catalog, action.items)[0].copies;
  App.toItem.movie = () => { throw new Error('no reload'); };
  assert.deepEqual(ids(App.discovery.genreVersions(catalog, action.items)[0].copies), ids(first));
});

test('labels do not guess from words of a shared title', () => {
  const App = discovery();
  const words = [movie(App, 1, 'The Cam HD Story (2020)'), movie(App, 2, 'The Cam HD Story (2020) | 720p')];
  assert.deepEqual(groups(App, words), [[1, 2]]);
  assert.deepEqual(labels(App, words), [[2, '720p'], [1, 'MP4']]);
});

// ---------------------------------------------------------------- genre screen

function setupGenre({copies = 3, extra = 61, verified = {}, worked = {}} = {}) {
  const s = loadApp({scripts:['discovery']}), A = s.A;
  const peak = [
    {id:100, title:'Fixture Peak', year:'2024', badges:['1080p', 'Hindi'], ext:'mp4'},
    {id:101, title:'Fixture Peak', year:'2024', badges:['4K', 'HDR'], ext:'mp4'},
    {id:102, title:'Fixture Peak', year:'2024', badges:['CAM'], ext:'mp4'},
    {id:103, title:'Fixture Peak', year:'2024', badges:['720p'], ext:'mp4'},
    {id:104, title:'Fixture Peak', year:'2024', badges:[], ext:'mkv'}
  ].slice(0, copies);
  const filler = Array.from({length:extra}, (_, i) => ({id:i, title:`Sample ${i}`, year:'2024', badges:[], ext:'mp4'}));
  // The first copy ranks second; the others follow later in the ranking.
  const ranked = [filler[0], peak[0], ...filler.slice(1, 50), ...peak.slice(1), ...filler.slice(50)]
    .map(item => ({type:'movie', poster:`fixture-${item.id}.jpg`, rating:'7.0', ...item}));
  const catalog = {items:ranked, latest:[], picks:[], genres:[{name:'Action', items:ranked}]};
  A.discovery.load = (type, cb) => cb(null, type === 'movie' ? catalog : {items:ranked, latest:[], picks:[], genres:[{name:'Action', items:ranked}]});
  A.verifiedMovieSourceId = item => verified[item.id] == null ? null : verified[item.id];
  A.movieWorkedOrder = item => worked[item.id] || 0;
  A.screens.detail = {render(el) {el.appendChild(A.fc(A.h('span', 'btn'), 'test-detail'));}};
  s.R.root('movies');
  s.R.go('movie-genres', {genre:'Action'});
  const el = () => s.R.top().el;
  const overlay = () => s.A.$('.version-ov', el());
  const options = () => Array.from(s.A.$$('.version-opt', el()), node => [node.getAttribute('data-key'), s.A.$('.version-label', node).textContent]);
  return {...s, ranked, el, overlay, options};
}

test('Movies genre results show one card per film with a version count and singles open Details directly', () => {
  const s = setupGenre();
  const cards = Array.from(s.A.$$('.pc', s.el()), card => card.getAttribute('data-key'));
  assert.equal(cards.length, 48);
  assert.deepEqual(cards.slice(0, 3), ['genre-item-0', 'genre-item-100', 'genre-item-1']);
  assert.equal(cards.includes('genre-item-101'), false);
  const grouped = s.F.byKey('genre-item-100');
  assert.equal(s.A.$('.versions-chip', grouped).textContent, '3 versions ▾');
  assert.equal(grouped.classList.contains('has-versions'), true);
  assert.equal(s.A.$('.versions-chip', s.F.byKey('genre-item-0')), null);
  // Show More continues after 48 whole films.
  s.F.set(s.F.byKey('genre-more'));
  s.press('ENTER');
  assert.equal(s.A.$$('.pc', s.el()).length, 62);
  s.F.set(s.F.byKey('genre-item-1'));
  s.press('ENTER');
  assert.equal(s.R.top().name, 'detail');
  assert.equal(s.R.top().params.id, 1);
  assert.equal(s.R.top().params.pickedCopy, undefined);
});

test('the remote opens the anchored menu, moves with Up and Down, and Back returns to the poster', () => {
  const s = setupGenre(), card = s.F.byKey('genre-item-100');
  s.F.set(card);
  s.press('ENTER');
  assert.ok(s.overlay());
  assert.equal(s.overlay().parentNode, s.el());
  assert.equal(s.F.modal, s.A.$('.version-menu', s.el()));
  assert.equal(s.A.$('.version-count', s.el()).textContent, '3 versions');
  assert.deepEqual(s.options(), [['version-101', '4K · HDR'], ['version-100', '1080p · Hindi'], ['version-102', 'CAM Rip']]);
  assert.equal(s.key(), 'version-101');
  assert.equal(s.F.byKey('genre-item-100'), null);
  assert.equal(card.classList.contains('versions-open'), true);
  s.press('UP');
  assert.equal(s.key(), 'version-101');
  s.press('DOWN');
  s.press('DOWN');
  assert.equal(s.key(), 'version-102');
  s.press('DOWN');
  s.press('LEFT');
  s.press('RIGHT');
  assert.equal(s.key(), 'version-102');
  s.press('UP');
  assert.equal(s.key(), 'version-100');
  s.press('BACK');
  assert.equal(s.overlay(), null);
  assert.equal(s.F.modal, null);
  assert.equal(s.key(), 'genre-item-100');
  assert.equal(s.R.top().name, 'movie-genres');
  assert.equal(card.classList.contains('versions-open'), false);
});

test('a chosen version opens its own Details and Back restores the page, scroll, open menu and choice', () => {
  const s = setupGenre();
  s.F.set(s.F.byKey('genre-more'));
  s.press('ENTER');
  s.F.set(s.F.byKey('genre-item-100'));
  const vtrack = s.A.$('.vtrack', s.el());
  vtrack._off = -742;
  s.press('ENTER');
  s.press('DOWN');
  s.press('ENTER');
  assert.equal(s.R.top().name, 'detail');
  assert.equal(s.R.top().params.id, 100);
  assert.equal(s.R.top().params.item.id, 100);
  assert.equal(s.R.top().params.pickedCopy, true);
  s.press('BACK');
  assert.equal(s.R.top().name, 'movie-genres');
  assert.equal(s.A.$$('.pc', s.el()).length, 62);
  assert.equal(s.A.$('.vtrack', s.el())._off, -742);
  assert.equal(s.A.$('.vtrack', s.el()).style.transform, 'translateY(-742px)');
  assert.ok(s.overlay());
  assert.equal(s.key(), 'version-100');
  s.press('BACK');
  assert.equal(s.key(), 'genre-item-100');
  // The choice stays selected when the menu opens again.
  s.press('ENTER');
  assert.equal(s.key(), 'version-100');
  s.press('BACK');
  s.press('BACK');
  assert.equal(s.R.top().name, 'movies');
});

test('the pointer opens the menu, focuses and opens a version, and a click outside dismisses it', () => {
  const s = setupGenre();
  const card = s.F.byKey('genre-item-100');
  s.pointer.hover(s.A.$('.im', card));
  assert.equal(s.key(), 'genre-item-100');
  s.pointer.click(s.A.$('.versions-chip', card));
  assert.ok(s.overlay());
  const cam = s.F.byKey('version-102');
  s.pointer.hover(s.A.$('.version-label', cam));
  assert.equal(s.key(), 'version-102');
  s.pointer.click(cam);
  assert.equal(s.R.top().params.id, 102);
  assert.equal(s.R.top().params.pickedCopy, true);
  s.R.back();
  assert.equal(s.key(), 'version-102');
  s.overlay().handlers.click({target:s.A.$('.version-menu', s.el())});
  assert.ok(s.overlay());
  s.overlay().handlers.click({target:s.overlay()});
  assert.equal(s.overlay(), null);
  assert.equal(s.key(), 'genre-item-100');
});

test('a stored verified alternate is listed first as Verified, unless records disagree', () => {
  const marked = setupGenre({copies:4, verified:{101:103}});
  marked.F.set(marked.F.byKey('genre-item-100'));
  marked.press('ENTER');
  assert.equal(marked.key(), 'version-103');
  assert.equal(marked.A.$('.version-tag', marked.F.cur).textContent, 'Verified');
  assert.equal(marked.A.$$('.version-tag', marked.el()).length, 1);
  const outside = setupGenre({copies:4, verified:{101:999}});
  outside.F.set(outside.F.byKey('genre-item-100'));
  outside.press('ENTER');
  assert.equal(outside.key(), 'version-101');
  assert.equal(outside.A.$$('.version-tag', outside.el()).length, 0);
  const disagree = setupGenre({copies:4, verified:{101:103, 100:102}});
  disagree.F.set(disagree.F.byKey('genre-item-100'));
  disagree.press('ENTER');
  assert.equal(disagree.A.$$('.version-tag', disagree.el()).length, 0);
});

test('the copy that most recently advanced this session is Last worked, even over a verified alternate', () => {
  // 100 worked after its verified alternate 103 did. 103 stays the stored
  // fallback but is not marked as the last working copy.
  const s = setupGenre({copies:4, verified:{100:103}, worked:{103:1, 100:2}});
  s.F.set(s.F.byKey('genre-item-100'));
  s.press('ENTER');
  assert.equal(s.key(), 'version-100');
  assert.deepEqual(Array.from(s.A.$$('.version-tag', s.el()), tag => tag.textContent), ['Last worked']);
  assert.equal(s.A.$('.version-tag', s.F.byKey('version-103')), null);
  const older = setupGenre({copies:4, verified:{100:103}, worked:{103:2, 100:1}});
  older.F.set(older.F.byKey('genre-item-100'));
  older.press('ENTER');
  assert.equal(older.key(), 'version-103');
  assert.equal(older.A.$('.version-tag', older.F.cur).textContent, 'Last worked');
});

test('the menu stays inside the screen, opens above low posters and scrolls long lists', () => {
  const s = setupGenre({copies:5});
  const card = s.F.byKey('genre-item-100'), im = s.A.$('.im', card);
  im.getBoundingClientRect = () => ({left:1700, right:1872, top:760, bottom:1018, width:172, height:258});
  s.F.set(card);
  s.press('ENTER');
  const panel = s.A.$('.version-menu', s.el()), list = s.A.$('.version-list', s.el());
  assert.equal(panel.style.left, `${1920 - 48 - 470}px`);
  assert.equal(panel.classList.contains('above'), true);
  const top = parseInt(panel.style.top, 10), height = parseInt(list.style.height, 10) + 84 + 28;
  assert.ok(top >= 40 && top + height <= 1040);
  assert.ok(top + height <= 760 - 9);
  assert.equal(list.style.height, `${5 * 64}px`);
  s.press('BACK');
  im.getBoundingClientRect = () => ({left:190, right:362, top:420, bottom:678, width:172, height:258});
  s.press('ENTER');
  const panel2 = s.A.$('.version-menu', s.el()), list2 = s.A.$('.version-list', s.el());
  assert.equal(panel2.classList.contains('above'), true);
  assert.equal(panel2.classList.contains('scrolls'), true);
  assert.ok(parseInt(list2.style.height, 10) < 5 * 64);
  assert.ok(parseInt(panel2.style.top, 10) >= 40);
  assert.equal(panel2.style.left, `${Math.round((190 + 362) / 2 - 172 * 1.07 / 2)}px`);
});

// ---------------------------------------------------------------- series

function setupSeriesGenre({verified = {}, worked = {}, movieWorked = {}} = {}) {
  const s = loadApp({scripts:['discovery']}), A = s.A;
  // A show with three listings, a reboot, a season listing sharing the
  // show's ID and an undated listing. Listing 202 ranks far below 200.
  const shows = [
    {id:200, title:'Fixture Saga', year:'2019', imdbId:'tt5000001', badges:['1080p', 'Hindi']},
    {id:201, title:'Fixture Saga', year:'2019', imdbId:'tt5000001', badges:['4K', 'HDR']},
    {id:202, title:'Fixture Saga', year:'2019', badges:['720p']},
    {id:203, title:'Fixture Saga', year:'2024', imdbId:'tt5000009', badges:['4K']},
    {id:204, title:'Fixture Saga S02', year:'2019', imdbId:'tt5000001', badges:[]},
    {id:205, title:'Fixture Saga', year:'', imdbId:'tt5000001', badges:['720p']}
  ];
  const filler = Array.from({length:61}, (_, i) => ({id:i, title:`Sample Show ${i}`, year:'2019', badges:[]}));
  const ranked = [filler[0], shows[0], ...filler.slice(1, 50), shows[1], shows[3], shows[4], ...filler.slice(50), shows[2], shows[5]]
    .map(item => ({type:'series', poster:`fixture-${item.id}.jpg`, rating:'7.0', ...item}));
  // Movies reuse the same numeric IDs with their own evidence.
  const films = ranked.map(item => ({...item, type:'movie', title:'Film ' + item.id}));
  const catalogs = {series:{items:ranked, latest:[], picks:[], genres:[{name:'Action', items:ranked}]},
    movie:{items:films, latest:[], picks:[], genres:[{name:'Action', items:films}]}};
  A.discovery.load = (type, cb) => cb(null, catalogs[type]);
  A.verifiedMovieSourceId = item => verified[item.id] == null ? null : verified[item.id];
  A.movieWorkedOrder = item => movieWorked[item.id] || 0;
  A.seriesWorkedOrder = item => worked[item.id] || 0;
  A.screens.detail = {render(el) {el.appendChild(A.fc(A.h('span', 'btn'), 'test-detail'));}};
  s.R.root('series');
  s.R.go('series-genres', {genre:'Action'});
  const el = () => s.R.top().el;
  const overlay = () => s.A.$('.version-ov', el());
  const options = () => Array.from(s.A.$$('.version-opt', el()), node => [node.getAttribute('data-key'), s.A.$('.version-label', node).textContent]);
  const tags = () => Array.from(s.A.$$('.version-tag', el()), tag => tag.textContent);
  return {...s, ranked, el, overlay, options, tags};
}

test('Series genre results show one card per show, keep reboots, season and undated listings apart, and singles open Details', () => {
  const s = setupSeriesGenre();
  const cards = Array.from(s.A.$$('.pc', s.el()), card => card.getAttribute('data-key'));
  assert.equal(cards.length, 48);
  assert.deepEqual(cards.slice(0, 3), ['genre-item-0', 'genre-item-200', 'genre-item-1']);
  assert.equal(s.A.$('.versions-chip', s.F.byKey('genre-item-200')).textContent, '3 versions ▾');
  s.F.set(s.F.byKey('genre-more'));
  s.press('ENTER');
  const all = Array.from(s.A.$$('.pc', s.el()), card => card.getAttribute('data-key'));
  for (const key of ['genre-item-201', 'genre-item-202']) assert.equal(all.includes(key), false);
  for (const key of ['genre-item-203', 'genre-item-204', 'genre-item-205']) {
    assert.equal(all.includes(key), true);
    assert.equal(s.A.$('.versions-chip', s.F.byKey(key)), null);
  }
  s.F.set(s.F.byKey('genre-item-204'));
  s.press('ENTER');
  assert.equal(s.R.top().name, 'detail');
  assert.equal(s.R.top().params.type, 'series');
  assert.equal(s.R.top().params.id, 204);
  assert.equal('pickedCopy' in s.R.top().params, false);
});

test('a chosen series listing opens its own ordinary Details, and Back restores page two, scroll, menu and choice', () => {
  const s = setupSeriesGenre();
  s.F.set(s.F.byKey('genre-more'));
  s.press('ENTER');
  s.F.set(s.F.byKey('genre-item-200'));
  s.A.$('.vtrack', s.el())._off = -742;
  s.press('ENTER');
  assert.ok(s.overlay());
  assert.equal(s.A.$('.version-count', s.el()).textContent, '3 versions');
  assert.deepEqual(s.options(), [['version-201', '4K · HDR'], ['version-200', '1080p · Hindi'], ['version-202', '720p']]);
  assert.equal(s.key(), 'version-201');
  s.press('DOWN');
  s.press('DOWN');
  s.press('ENTER');
  const detail = s.R.top();
  assert.equal(detail.name, 'detail');
  assert.equal(detail.params.type, 'series');
  assert.equal(detail.params.id, 202);
  assert.equal(detail.params.item.id, 202);
  assert.equal('pickedCopy' in detail.params, false);
  s.press('BACK');
  assert.equal(s.R.top().name, 'series-genres');
  // 67 listings, two folded into their show's card.
  assert.equal(s.A.$$('.pc', s.el()).length, 65);
  assert.equal(s.A.$('.vtrack', s.el())._off, -742);
  assert.equal(s.A.$('.vtrack', s.el()).style.transform, 'translateY(-742px)');
  assert.equal(s.key(), 'version-202');
  s.press('BACK');
  assert.equal(s.overlay(), null);
  assert.equal(s.key(), 'genre-item-200');
  s.press('ENTER');
  assert.equal(s.key(), 'version-202');
  // The pointer chooses too, and a click outside dismisses the menu.
  const first = s.F.byKey('version-200');
  s.pointer.hover(s.A.$('.version-label', first));
  assert.equal(s.key(), 'version-200');
  s.pointer.click(first);
  assert.equal(s.R.top().params.id, 200);
  s.R.back();
  assert.equal(s.key(), 'version-200');
  s.overlay().handlers.click({target:s.overlay()});
  assert.equal(s.overlay(), null);
  assert.equal(s.key(), 'genre-item-200');
  s.press('BACK');
  assert.equal(s.R.top().name, 'series');
});

test('series menus mark only the listing whose episode clock last advanced, never movie evidence or verified alternates', () => {
  const plain = setupSeriesGenre({verified:{200:201, 201:202}, movieWorked:{202:9, 200:8}});
  plain.F.set(plain.F.byKey('genre-item-200'));
  plain.press('ENTER');
  assert.deepEqual(plain.tags(), []);
  assert.equal(plain.key(), 'version-201');
  const worked = setupSeriesGenre({verified:{200:201}, worked:{202:3, 201:2}, movieWorked:{200:9}});
  worked.F.set(worked.F.byKey('genre-item-200'));
  worked.press('ENTER');
  assert.equal(worked.key(), 'version-202');
  assert.deepEqual(worked.tags(), ['Last worked']);
});

test('Movies genre results keep their own copies, marks and chosen-copy intent beside series evidence', () => {
  const s = setupGenre();
  s.A.seriesWorkedOrder = () => 99;
  s.F.set(s.F.byKey('genre-item-100'));
  s.press('ENTER');
  assert.deepEqual(s.options(), [['version-101', '4K · HDR'], ['version-100', '1080p · Hindi'], ['version-102', 'CAM Rip']]);
  assert.equal(s.A.$$('.version-tag', s.el()).length, 0);
  s.press('ENTER');
  assert.equal(s.R.top().params.type, 'movie');
  assert.equal(s.R.top().params.pickedCopy, true);
});

test('a year from any source itemYear reads keeps a record apart, even with a matching IMDb ID, without changing its display year', () => {
  const App = discovery();
  const items = [
    movie(App, 1, 'Same Film (2020)', {imdb_id:'tt1234567', release_date:'1999-05-01'}),
    movie(App, 2, 'Same Film (2020) | 1080p', {imdb_id:'tt1234567'}),
    movie(App, 3, 'Same Film (2020) | 720p', {imdb_id:'tt1234567', releasedate:'1999'}),
    movie(App, 4, 'Same Film (2020) | 4K', {imdb_id:'tt1234567', releaseDate:'1999/02/03'}),
    movie(App, 5, 'Same Film - 1999', {imdb_id:'tt1234567', year:'2020'}),
    movie(App, 6, 'Same Film (2020) | CAM', {imdb_id:'tt1234567', release_date:'2020-07-01', year:'2020'})
  ];
  assert.deepEqual(groups(App, items), [[1], [2, 6], [3], [4], [5]]);
  assert.deepEqual(items.map(item => item.year), ['2020', '2020', '2020', '2020', '2020', '2020']);
  assert.deepEqual(items.map(item => !!item.yearConflict), [true, false, true, true, true, false]);
  // The shared helper reads the same sources, for later reuse by Series.
  assert.equal(App.itemYearConflict(App.clean('Show (2020)'), {release_date:'1999-01-01'}), true);
  assert.equal(App.itemYearConflict(App.clean('Show (2020)'), {release_date:'2020-01-01', year:'2020'}), false);
  assert.equal(App.itemYearConflict(App.clean('Show'), {year:'0000', release_date:'2021-01-01'}), false);
});

test('weak tags after a technical anchor and bracketed tags after other scripts are set aside without guessing title words', () => {
  const App = discovery();
  const cut = [movie(App, 1, 'Same Film 1080p Director’s Cut', {year:'2020'}), movie(App, 2, 'Same Film 720p', {year:'2020'}),
    movie(App, 3, 'Same Film 1080p Hindi', {year:'2020'})];
  assert.deepEqual(groups(App, cut), [[1, 2, 3]]);
  assert.deepEqual(labels(App, cut), [[1, '1080p · Director’s Cut'], [3, '1080p · Hindi'], [2, '720p']]);
  const script = [movie(App, 1, '同じ映画 [1080p]', {year:'2020'}), movie(App, 2, '同じ映画 [720p]', {year:'2020'}),
    movie(App, 3, '同じ映画 [720p]', {year:'2021'}), movie(App, 4, '別の映画 [1080p]', {year:'2020'})];
  assert.deepEqual(groups(App, script), [[1, 2], [3], [4]]);
  assert.deepEqual(labels(App, script.slice(0, 2)), [[1, '1080p'], [2, '720p']]);
  // No anchor, an anchor before the title's last words, nothing left of the
  // title, or an unbracketed tag after another script: the title stays whole.
  const kept = [
    movie(App, 1, 'Same Film Director’s Cut', {year:'2020'}), movie(App, 2, 'Same Film', {year:'2020'}),
    movie(App, 3, 'The Final Cut 1080p', {year:'2010'}), movie(App, 4, 'The', {year:'2010'}),
    movie(App, 5, 'Gems Uncut 1080p', {year:'2019'}), movie(App, 6, 'Gems', {year:'2019'}),
    movie(App, 7, '[1080p] [Hindi]', {year:'2016'}), movie(App, 8, '[720p]', {year:'2016'}),
    movie(App, 9, '同じ映画 1080p', {year:'2018'}), movie(App, 10, '同じ映画', {year:'2018'})
  ];
  assert.deepEqual(groups(App, kept), [[1], [2], [3], [4], [5], [6], [7], [8], [9], [10]]);
});

test('common codecs and every known cut name read as release tags for labels and grouping, without eating title words', () => {
  const App = discovery();
  const cut = [movie(App, 1, 'Codec Film 1080p Uncut AAC', {year:'2020'}), movie(App, 2, 'Codec Film 720p Unrated AAC2.0', {year:'2020'}),
    movie(App, 3, 'Codec Film 4K x265 DDP5.1 Atmos', {year:'2020'}), movie(App, 4, 'Codec Film H.264 720p DTS', {year:'2020'})];
  assert.deepEqual(groups(App, cut), [[1, 2, 3, 4]]);
  assert.deepEqual(labels(App, cut.slice(0, 2)), [[1, '1080p · Uncut'], [2, '720p · Unrated']]);
  const road = [movie(App, 1, 'Road Film 1080p Cinema Cut', {year:'2021'}), movie(App, 2, 'Road Film 720p Roadshow EAC3', {year:'2021'}),
    movie(App, 3, 'Road Film 720p', {year:'2021'})];
  assert.deepEqual(groups(App, road), [[1, 2, 3]]);
  assert.deepEqual(labels(App, road), [[1, '1080p · Cinema Cut'], [2, '720p · Roadshow'], [3, '720p']]);
  // Codec names that are also words stay in a title unless a technical tag precedes them.
  const kept = [movie(App, 1, 'Holland Opus (1995)'), movie(App, 2, 'Holland (1995)'), movie(App, 3, 'Into Atmos (2001)'),
    movie(App, 4, 'Into (2001)'), movie(App, 5, 'Holland Opus 1080p (1995)')];
  assert.deepEqual(groups(App, kept), [[1, 5], [2], [3], [4]]);
});

// ---------------------------------------------------------------- series grouping

function show(App, id, name, fields = {}) {
  const {catName, ...raw} = fields;
  return {...App.toItem.series({series_id:id, name, ...raw}), catName:catName || ''};
}
const seriesGroups = (App, items) => Array.from(App.discovery.groupVersions(items, 'series'), group => ids(group.copies));

test('series listings group by valid IMDb ID or cleaned title and year, keeping reboots, conflicts and undated listings apart', () => {
  const App = discovery();
  const items = [
    show(App, 1, 'Fixture Saga (2019) | 1080p', {imdb_id:'tt5000001'}),
    show(App, 2, 'Fixture Saga (2019) | 4K | HDR'),
    show(App, 3, 'Localized Saga', {imdb_id:'tt5000001', releaseDate:'2019-03-01'}),
    show(App, 4, 'Fixture Saga (2024)', {imdb_id:'tt5000009'}),
    show(App, 5, 'Fixture Saga', {imdb_id:'tt5000001'}),
    show(App, 6, 'Fixture Saga'),
    show(App, 7, 'Fixture Saga'),
    show(App, 8, 'Fixture Saga (2019)', {releaseDate:'2016-01-01'}),
    show(App, 9, 'Twin Saga (2020)', {imdb_id:'tt6000001'}),
    show(App, 10, 'Twin Saga (2020)', {imdb_id:'tt6000002'}),
    show(App, 11, 'Twin Saga (2020) | 720p'),
    show(App, 12, 'Fixture Saga (2019) | Trailer')
  ];
  // The undated ID copy 5 joins nothing, unlike a movie. The reboot, the
  // contradictory years, conflicting IDs, the ambiguous title and the
  // trailer stay separate.
  assert.deepEqual(seriesGroups(App, items), [[1, 2, 3], [4], [5], [6], [7], [8], [9], [10], [11], [12]]);
  assert.equal(items[7].yearConflict, true);
  assert.equal(items[0].yearConflict, undefined);
  assert.deepEqual(items.map(item => item.year).slice(0, 4), ['2019', '2019', '2019', '2024']);
});

test('season and episode listings stay apart even with the show ID, by field, title, badge or category', () => {
  const App = discovery();
  const base = {imdb_id:'tt5000001', releaseDate:'2019-03-01'};
  const parts = [
    show(App, 1, 'Fixture Saga', base),
    show(App, 2, 'Fixture Saga | 4K', base),
    show(App, 3, 'Fixture Saga S01', base),
    show(App, 4, 'Fixture Saga S01E02 1080p', base),
    show(App, 5, 'Fixture Saga 1x02', base),
    show(App, 6, 'Fixture Saga Season 2', base),
    show(App, 7, 'Fixture Saga - Episode 4', base),
    show(App, 8, 'Fixture Saga | S02', base),
    show(App, 9, 'Fixture Saga', {...base, catName:'Single Episodes'}),
    show(App, 10, 'Fixture Saga', {...base, season:'2'}),
    show(App, 11, 'Fixture Saga', {...base, episode_num:3}),
    show(App, 12, 'Fixture Saga 2. Sezon', base),
    show(App, 13, 'Fixture Saga Bölüm 5', base),
    show(App, 14, 'Fixture Saga E05', base),
    show(App, 15, 'Fixture Saga (2019)', {...base, episode_run_time:'45', num:7, season:''})
  ];
  assert.deepEqual(seriesGroups(App, parts), [[1, 2, 15], [3], [4], [5], [6], [7], [8], [9], [10], [11], [12], [13], [14]]);
  assert.equal(parts[9].seriesPart, true);
  assert.equal('seriesPart' in parts[14], false);
  // Movies keep their own rules; a codec or resolution is no episode code.
  assert.deepEqual(seriesGroups(App, [show(App, 1, 'Codec Saga (2021) | x265 | 1920x1080'), show(App, 2, 'Codec Saga (2021) | 720p')]), [[1, 2]]);
});

test('series cards gather listings across genres before pagination with their own index, which never rebuilds or mixes with movies', () => {
  const App = discovery();
  App.dropCache = () => {};
  App.loadCats = (type, cb) => cb(null, type === 'series' ? [{id:'1', name:'Action Series'}, {id:'2', name:'Drama Series'}] :
    [{id:'1', name:'Action Movies'}]);
  App.loadList = (type, id, cb) => cb(null, type === 'series' ? [
    {series_id:1, name:'Wide Saga (2021) | 1080p', category_id:'1', imdb_id:'tt7200001'},
    {series_id:2, name:'Other Saga (2021)', category_id:'1'},
    {series_id:3, name:'Wide Saga (2021) | 4K', category_id:'2'},
    {series_id:4, name:'Wide Saga S01 (2021)', category_id:'1', imdb_id:'tt7200001'},
    {series_id:5, name:'Wide Saga (2021) | 720p', category_id:'1'}
  ].map(App.toItem.series) : [
    {stream_id:1, name:'Film Fixture (2021) | 1080p', category_id:'1'},
    {stream_id:2, name:'Film Fixture (2021) | 720p', category_id:'1'},
    {stream_id:3, name:'Wide Saga (2021) | 4K', category_id:'1'}
  ].map(record => App.toItem.movie({container_extension:'mp4', ...record})));
  let shows, films;
  App.discovery.load('series', (err, data) => { assert.ifError(err); shows = data; });
  App.discovery.load('movie', (err, data) => { assert.ifError(err); films = data; });
  const action = type => (type === 'series' ? shows : films).genres.find(genre => genre.name === 'Action').items;
  const results = type => Array.from(App.discovery.genreVersions(type === 'series' ? shows : films, action(type), type),
    result => [result.item.id, ids(result.copies)]);
  const movieResults = results('movie');
  assert.deepEqual(movieResults.map(([id, copies]) => [id, copies.slice().sort()]).sort((a, b) => a[0] - b[0]), [[1, [1, 2]], [3, [3]]]);
  const seriesResults = results('series');
  assert.deepEqual(seriesResults.map(([id, copies]) => [id, copies.slice().sort()]).sort((a, b) => a[0] - b[0]),
    [[1, [1, 3, 5]], [2, [2]], [4, [4]]]);
  // Each card keeps its first ranked position.
  assert.deepEqual(seriesResults.map(([id]) => id), Array.from(action('series'), item => item.id).filter(id => id !== 5));
  // Both indexes stay cached: a record added to either loaded list is not
  // picked up, so neither type rebuilt the other's index.
  films.items.push({...films.items[0], id:99});
  shows.items.push({...shows.items[0], id:98});
  assert.deepEqual(results('series'), seriesResults);
  assert.deepEqual(results('movie'), movieResults);
});

test('series version labels read only listing metadata', () => {
  const App = discovery();
  const copies = [show(App, 1, 'Fixture Saga (2019) | 1080p | Hindi'), show(App, 2, 'Fixture Saga (2019) | 4K | HDR'),
    show(App, 3, 'Fixture Saga (2019)', {catName:'Series 720p'}), show(App, 4, 'Fixture Saga (2019)')];
  assert.deepEqual(labels(App, copies), [[2, '4K · HDR'], [1, '1080p · Hindi'], [3, '720p'], [4, 'Quality unknown']]);
  assert.deepEqual(labels(App, copies, {id:4, recent:true}).slice(0, 1), [[4, 'Quality unknown']]);
});

// ---------------------------------------------------------------- conflict and part evidence

function loadCatalog(App, type, categories, records) {
  App.dropCache = () => {};
  App.loadCats = (kind, cb) => cb(null, categories);
  App.loadList = (kind, id, cb) => cb(null, records.map(record => App.toItem[type](type === 'movie' ? {container_extension:'mp4', ...record} : record)));
  let catalog;
  App.discovery.load(type, (err, data) => { assert.ifError(err); catalog = data; });
  return catalog;
}
const genreCards = (App, catalog, type) => Array.from(App.discovery.genreVersions(catalog,
  catalog.genres.find(genre => genre.name === 'Action').items, type), result => [result.item.id, ids(result.copies).sort((a, b) => a - b)])
  .sort((a, b) => a[0] - b[0]);

test('a record or repeated rows naming two valid IMDb IDs or years stay apart, ignoring placeholders and URL forms', () => {
  const records = [
    {stream_id:1, name:'Conflict Film (2020) | 1080p', category_id:'1', imdb_id:'tt1000001'},
    {stream_id:2, name:'Conflict Film (2020) | 4K', category_id:'1', imdb_id:'tt1000001', imdb:'tt1000002'},
    {stream_id:3, name:'Conflict Film (2020) | 720p', category_id:'1', imdb_id:'https://www.imdb.com/title/tt1000001/', imdb:'tt1000001'},
    {stream_id:4, name:'Conflict Film (2020) | CAM', category_id:'1', imdb_id:'0', imdb:'tt1000001', imdbId:'tt0000000'},
    {stream_id:5, name:'Conflict Film (2020) | HDR', category_id:'1', imdb:'tt1000001', imdbId:'tt1000003'},
    {stream_id:6, name:'Conflict Film (2020) | Hindi', category_id:'1', imdb_id:'tt1000001'},
    {stream_id:7, name:'Conflict Film (2020) | Tamil', category_id:'1', imdb_id:'tt1000001'},
    {stream_id:8, name:'Conflict Film (2020) | Telugu', category_id:'1'},
    {stream_id:9, name:'Conflict Film (2020) | SD', category_id:'1', imdb_id:'tt1000001'},
    {stream_id:10, name:'Other Film (2020)', category_id:'1'},
    // Repeated rows of listings 6 to 9, filed under another category.
    {stream_id:6, name:'Conflict Film (2020) | Hindi', category_id:'2', imdb_id:'tt1000004'},
    {stream_id:7, name:'Conflict Film (2021) | Tamil', category_id:'2', imdb_id:'tt1000001'},
    {stream_id:8, name:'Conflict Film (2020) | Telugu', category_id:'2', imdb_id:'tt1000001'},
    {stream_id:8, name:'Conflict Film (2020) | Telugu', category_id:'2', imdb_id:'https://www.imdb.com/title/tt1000005'},
    {stream_id:9, name:'Conflict Film (2020) | SD', category_id:'2', imdb_id:'tt1000001', imdb:'0'}
  ];
  const categories = [{id:'1', name:'Action Movies'}, {id:'2', name:'Drama Movies'}];
  const App = discovery();
  const catalog = loadCatalog(App, 'movie', categories, records);
  assert.deepEqual(genreCards(App, catalog, 'movie'), [[1, [1, 3, 4, 9]], [2, [2]], [5, [5]], [6, [6]], [7, [7]], [8, [8]], [10, [10]]]);
  const byId = Object.fromEntries(Array.from(catalog.items, item => [item.id, item]));
  assert.deepEqual([2, 5, 6, 8].map(id => byId[id].imdbConflict), [true, true, true, true]);
  assert.deepEqual([1, 3, 4, 9].map(id => 'imdbConflict' in byId[id] || 'yearConflict' in byId[id]), [false, false, false, false]);
  assert.equal(byId[7].yearConflict, true);
  // Displayed fields, the catalog and the ranking are unchanged.
  assert.deepEqual([byId[2].imdbId, byId[7].year, byId[8].imdbId], ['tt1000001', '2020', undefined]);
  const baseline = discovery();
  // The same rows without the conflicting values.
  const strip = ({imdbId, ...record}) => {
    if (record.imdb_id) delete record.imdb;
    return record;
  };
  const plain = loadCatalog(baseline, 'movie', categories, records.map((record, i) => i < 10 ? strip(record) :
    {...strip(records.find(first => first.stream_id === record.stream_id)), category_id:record.category_id}));
  assert.deepEqual(ids(catalog.items), ids(plain.items));
  const genreIds = data => Array.from(data.genres, genre => [genre.name, ids(genre.items)]);
  assert.deepEqual(genreIds(catalog), genreIds(plain));
  assert.deepEqual(ids(catalog.picks), ids(plain.picks));
  // A chosen copy's recovery reads the flag too.
  assert.equal(App.movieRatings.detailsConflict(byId[2], {}), true);
  assert.equal(App.movieRatings.detailsConflict(byId[3], {}), false);
  assert.equal('imdbConflict' in App.toItem.movie({stream_id:1, name:'X', imdb_id:'tt1234567',
    imdb:'https://m.imdb.com/title/tt1234567/?ref_=fixture'}), false);
  assert.equal(App.toItem.series({series_id:1, name:'X', imdb_id:'tt1234567', imdbId:'tt7654321'}).imdbConflict, true);
});

test('series part evidence is kept from every category, repeated row and marker form, never from quality or runtime', () => {
  const base = {category_id:'1', imdb_id:'tt5000001', releaseDate:'2019-03-01'};
  const records = [
    {series_id:1, name:'Fixture Saga | 1080p', ...base},
    {series_id:2, name:'Fixture Saga | 4K', ...base, episode_run_time:'45'},
    {series_id:3, name:'Fixture Saga | 720p', ...base, category_ids:['3']},
    {series_id:4, name:'Fixture Saga', ...base},
    {series_id:5, name:'Fixture Saga', ...base},
    {series_id:6, name:'Fixture Saga', ...base},
    {series_id:7, name:'Fixture Saga | 1080p | x265 | DDP5.1 | 1920x1080', ...base},
    ...['Season1', 'Episode1', 'S 01', 'S.01', 'S-01', 'S01EP02', 'S01E01E02', 'S01 EP 02', 'Ep.3'].map((marker, i) =>
      ({series_id:10 + i, name:`Fixture Saga ${marker}`, ...base})),
    {series_id:20, name:'Fixture Saga', ...base, season_no:'1'},
    {series_id:21, name:'Fixture Saga', ...base, seasonNumber:'S02'},
    {series_id:22, name:'Fixture Saga', ...base, episodeId:7},
    {series_id:30, name:'Fixture’s 8 (2020) | 1080p', category_id:'1'},
    {series_id:31, name:'Fixture\'s 8 (2020) | 4K', category_id:'1'},
    // Repeated rows of listings 4 to 6, with the same ID and year.
    {series_id:4, name:'Fixture Saga S02', ...base, category_id:'2'},
    {series_id:5, name:'Fixture Saga', ...base, category_id:'2', season:2},
    {series_id:6, name:'Fixture Saga | Season 3', ...base, category_id:'2'}
  ];
  const App = discovery();
  const catalog = loadCatalog(App, 'series', [{id:'1', name:'Action Series'}, {id:'2', name:'Drama Series'},
    {id:'3', name:'Season 2 Uploads'}], records);
  const separate = [3, 4, 5, 6, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20, 21, 22];
  assert.deepEqual(genreCards(App, catalog, 'series'), [[1, [1, 2, 7]], ...separate.map(id => [id, [id]]), [30, [30, 31]]]);
  const byId = Object.fromEntries(Array.from(catalog.items, item => [item.id, item]));
  // The kept rows' displayed fields are unchanged.
  assert.deepEqual([byId[4].title, byId[6].badges.length, byId[3].catName], ['Fixture Saga', 0, 'Action Series']);
  // Movies never read part evidence.
  const films = discovery();
  const movies = loadCatalog(films, 'movie', [{id:'1', name:'Action Movies'}, {id:'3', name:'Season 2 Uploads'}], [
    {stream_id:1, name:'Fixture Film (2019) | 1080p', category_id:'1'},
    {stream_id:2, name:'Fixture Film (2019) | 4K', category_id:'1', category_ids:['3']}
  ]);
  assert.deepEqual(genreCards(films, movies, 'movie'), [[1, [1, 2]]]);
});

// ---------------------------------------------------------------- IMDb evidence before grouping

// Each scenario has its own title and IDs: listing 1 states the first ID,
// listing 2 states another (or, when same, the same) ID only through one
// form, and listing 3 has no ID. Listings share title, year and category.
function evidenceRecords(type, same, cases) {
  const idKey = type === 'movie' ? 'stream_id' : 'series_id';
  const records = [];
  cases.forEach(([form, value], n) => {
    const base = `tt${2000000 + 10 * n}`, other = same ? base : `tt${2000000 + 10 * n + 1}`;
    const name = `Evidence ${form} (2019)`, start = 100 * (n + 1), common = {category_id:'1', ...(type === 'series' ? {releaseDate:'2019-03-01'} : {})};
    records.push({[idKey]:start + 1, name:name + ' | 1080p', ...common, imdb_id:base});
    if (form === 'later') {
      records.push({[idKey]:start + 2, name:name + ' | 4K', ...common});
      records.push({[idKey]:start + 2, name:name + ' | 4K', ...common, category_id:'2', imdb_id:value(other)});
    } else {
      records.push({[idKey]:start + 2, name:name + ' | 4K', ...common, ...value(other)});
    }
    records.push({[idKey]:start + 3, name:name + ' | 720p', ...common});
  });
  return records;
}
const evidenceForms = [
  ['alias', id => ({imdbID:id})],
  ['mobile', id => ({imdb:`https://m.imdb.com/title/${id}/?ref_=fixture`})],
  ['placeholder', id => ({imdb_id:'0', imdb:id})],
  ['later', id => id]
];

['movie', 'series'].forEach(type => {
  const categories = [{id:'1', name:type === 'movie' ? 'Action Movies' : 'Action Series'}, {id:'2', name:'Drama'}];

  test(`${type}: a second IMDb ID from any alias, mobile link, masked field or later row keeps listings apart`, () => {
    const App = discovery();
    const catalog = loadCatalog(App, type, categories, evidenceRecords(type, false, evidenceForms));
    const expected = [];
    evidenceForms.forEach((form, n) => { const s = 100 * (n + 1); expected.push([s + 1, [s + 1]], [s + 2, [s + 2]], [s + 3, [s + 3]]); });
    assert.deepEqual(genreCards(App, catalog, type), expected);
    const byId = Object.fromEntries(Array.from(catalog.items, item => [String(item.id), item]));
    // Displayed fields keep their usual source.
    assert.equal(byId[302].imdbId, '0');
    assert.equal(byId[402].imdbId, undefined);
    assert.equal(byId[202].imdbId, 'https://m.imdb.com/title/tt2000011/?ref_=fixture');
    assert.deepEqual([102, 202, 302, 402].map(id => byId[id].versionImdb), ['tt2000001', 'tt2000011', 'tt2000021', 'tt2000031']);
  });

  test(`${type}: the same IMDb ID in any of those forms still joins its version group`, () => {
    const App = discovery();
    const catalog = loadCatalog(App, type, categories, evidenceRecords(type, true, evidenceForms));
    assert.deepEqual(genreCards(App, catalog, type), evidenceForms.map((form, n) => {
      const s = 100 * (n + 1);
      return [s + 1, [s + 1, s + 2, s + 3]];
    }));
  });
});

test('a later row with a different ID marks a listing that gained an ID from an earlier repeated row', () => {
  const records = [
    {stream_id:1, name:'Relay Film (2019) | 1080p', category_id:'1', imdb_id:'tt1234567'},
    {stream_id:2, name:'Relay Film (2019) | 4K', category_id:'1', imdb_id:'tt0000000'},
    {stream_id:2, name:'Relay Film (2019) | 4K', category_id:'2', imdbID:'tt1234567'},
    {stream_id:2, name:'Relay Film (2019) | 4K', category_id:'2', imdb:'https://m.imdb.com/title/tt1234568/'},
    {stream_id:3, name:'Relay Film (2019) | 720p', category_id:'1'}
  ];
  const App = discovery();
  const catalog = loadCatalog(App, 'movie', [{id:'1', name:'Action Movies'}, {id:'2', name:'Drama'}], records);
  assert.deepEqual(genreCards(App, catalog, 'movie'), [[1, [1, 3]], [2, [2]]]);
  const listing = Array.from(catalog.items).find(item => item.id === 2);
  assert.deepEqual([listing.imdbConflict, listing.versionImdb, listing.imdbId], [true, 'tt1234567', 'tt0000000']);
});

test('chosen-copy Details conflict reads the grouping ID and every alias with the shared parser', () => {
  const App = discovery();
  const masked = App.toItem.movie({stream_id:1, name:'Masked (2019)', imdb_id:'0', imdb:'tt1234568'});
  assert.equal(App.movieRatings.detailsConflict(masked, {info:{imdb_id:'tt1234567'}}), true);
  assert.equal(App.movieRatings.detailsConflict(masked, {info:{imdbID:'https://m.imdb.com/title/tt1234568/'}}), false);
  assert.equal(App.movieRatings.detailsConflict(masked, {movie_data:{imdbID:'tt1234567'}}), true);
  assert.equal(App.movieRatings.detailsConflict(masked, {info:{imdb_id:'tt0000000', imdb:'nm1234567'}}), false);
  // The optional third argument receives the one normalized ID, or '' for none or several.
  const found = (item, data) => { const out = {}; App.movieRatings.detailsConflict(item, data, out); return out.imdb; };
  const bare = App.toItem.movie({stream_id:3, name:'Bare (2019)'});
  assert.deepEqual([
    found(bare, {info:{imdbID:'https://m.imdb.com/title/TT1234568/?ref_=x'}}),
    found(bare, {movie_data:{imdbID:'tt1234568'}}),
    found(bare, {info:{imdb_id:'tt0000000'}}),
    found(bare, {info:{imdbID:'tt1234567'}, movie_data:{imdb:'tt1234568'}}),
    found(masked, {info:{imdbID:'https://m.imdb.com/title/tt1234568/'}})
  ], ['tt1234568', 'tt1234568', '', '', 'tt1234568']);
  // Version identity sides with neither when the displayed and grouping IDs differ.
  const groups = App.discovery.groupVersions([{...masked, imdbId:'tt1234567'}, App.toItem.movie({stream_id:2, name:'Masked (2019)', imdb_id:'tt1234567'})]);
  assert.deepEqual(Array.from(groups, group => ids(group.copies)), [[1], [2]]);
});

test('string category IDs are trimmed before lookup and dedup; numeric IDs stay numbers', () => {
  const App = discovery();
  assert.deepEqual(Array.from(App.toItem.series({series_id:1, name:'X', category_id:' 1 ', category_ids:'1, 3 ,, 3'}).categoryIds), ['1', '3']);
  assert.deepEqual(Array.from(App.toItem.movie({stream_id:1, name:'X', category_id:1, category_ids:[3, '1', ' 4']}).categoryIds), [1, 3, '4']);
  const base = {category_id:'1', imdb_id:'tt5000009', releaseDate:'2019-03-01'};
  const catalog = loadCatalog(App, 'series', [{id:'1', name:'Action Series'}, {id:'3', name:'Season 2 Uploads'}], [
    {series_id:1, name:'Trim Saga | 1080p', ...base},
    {series_id:2, name:'Trim Saga | 4K', ...base, category_ids:'1, 3'},
    {series_id:3, name:'Trim Saga | 720p', ...base}
  ]);
  assert.deepEqual(genreCards(App, catalog, 'series'), [[1, [1, 3]], [2, [2]]]);
});

test('movie copies of unknown quality lead with what tells them apart, numbered, and still say the quality is unknown', () => {
  const App = discovery();
  const read = (copies, mark, type) => Array.from(App.discovery.versionOptions(copies, mark, type), option => [option.item.id, option.label, option.detail, option.tag]);
  const unknown = 'Quality unknown';
  const six = [1, 2, 3, 4, 5, 6].map(id => movie(App, id, 'Sparse Fixture (2024)', {container_extension:id === 2 || id === 5 ? 'mkv' : 'mp4'}));
  assert.deepEqual(read(six), [[1, 'MP4 · Copy 1', unknown, ''], [2, 'MKV · Copy 1', unknown, ''], [3, 'MP4 · Copy 2', unknown, ''],
    [4, 'MP4 · Copy 3', unknown, ''], [5, 'MKV · Copy 2', unknown, ''], [6, 'MP4 · Copy 4', unknown, '']]);
  // A mark moves a copy first without renumbering any.
  assert.deepEqual(read(six, {id:4, recent:true}).slice(0, 2), [[4, 'MP4 · Copy 3', unknown, 'Last worked'], [1, 'MP4 · Copy 1', unknown, '']]);
  assert.deepEqual(read(six, {id:5, recent:false})[0], [5, 'MKV · Copy 2', unknown, 'Verified']);
  // Explicit audio language fields count, subtitle and general ones do not, and known labels never change.
  const spoken = [movie(App, 1, 'Spoken Fixture (2024)', {container_extension:'mkv', audio_language:'hin, eng'}),
    movie(App, 2, 'Spoken Fixture (2024)', {audioLanguages:['Hindi'], subtitles:'English'}),
    movie(App, 3, 'Spoken Fixture (2024)', {language:'French', subtitle_language:'English', audio_language:'English subtitles'}),
    movie(App, 4, 'Spoken Fixture (2024) | 1080p', {audio_language:'Tamil'}),
    movie(App, 5, 'Spoken Fixture (2024) | CAM'), movie(App, 6, 'Spoken Fixture (2024)', {container_extension:''})];
  assert.deepEqual(read(spoken).map(entry => entry.slice(0, 3)), [[4, '1080p', ''], [1, 'MKV · English / Hindi', unknown], [2, 'MP4 · Hindi', unknown],
    [3, 'MP4', unknown], [6, unknown, ''], [5, 'CAM Rip', '']]);
  const bare = [1, 2].map(id => movie(App, id, 'Bare Fixture (2024)', {container_extension:''}));
  assert.deepEqual(read(bare).map(entry => entry.slice(0, 3)), [[1, 'Copy 1', unknown], [2, 'Copy 2', unknown]]);
  // A single copy and series listings keep their labels.
  assert.deepEqual(read(six.slice(0, 1)), [[1, unknown, '', '']]);
  assert.deepEqual(read([show(App, 1, 'Sparse Saga (2024)'), show(App, 2, 'Sparse Saga (2024)')], null, 'series').map(entry => entry.slice(0, 3)),
    [[1, unknown, ''], [2, unknown + ' · Copy 2', '']]);
});

test('cached Details and cached tracks of the exact source describe an unknown copy; bitrates need a stated unit', () => {
  const App = discovery(), copies = [1, 2, 3, 4, 5, 6, 7].map(id => movie(App, id, 'Cached Fixture (2024)'));
  const cached = {1:{info:{bitrate:4500}}, 2:{info:{bitrate:'4500'}}, 3:{info:{bitrate:'4500 kbps'}}, 4:{info:{bitrate:'4.5 Mbps'}, movie_data:{bitrate:'9 Mbps'}},
    5:{info:{bitrate:'4 MB/s'}}, 6:{info:{bitrate:'800 kb/s', audio_languages:'Hindi'}, movie_data:{container_extension:'mkv'}}};
  App.cachedMediaDetails = (type, id) => type === 'movie' && cached[id] || null;
  App.streamUrl = (kind, id, ext) => kind + '/' + id + '.' + ext;
  const looked = [];
  App.peekProbe = url => { looked.push(url); return url === 'movie/7.mp4' ? {audio:[{lang:'tam'}, {lang:'und'}], subs:[{lang:'eng'}]} : undefined; };
  App.probe = App.warmVod = App.api = () => { throw Error('a menu requests nothing'); };
  assert.deepEqual(Array.from(App.discovery.versionOptions(copies), option => [option.item.id, option.label, option.detail]), [
    [1, 'MP4 · Copy 1', 'Quality unknown'], [2, 'MP4 · Copy 2', 'Quality unknown'], [3, 'MP4 · Copy 3', 'Quality unknown · 4.5 Mbps'],
    [4, 'MP4 · Copy 4', 'Quality unknown'],                // two different bitrates
    [5, 'MP4 · Copy 5', 'Quality unknown'],                // bytes
    [6, 'MKV · Hindi', 'Quality unknown · 800 kbps'], [7, 'MP4 · Tamil', 'Quality unknown']
  ]);
  assert.ok(looked.includes('movie/7.mp4'));
});

test('an unknown copy is described by the container playback opens: movie_data, else the listing, never info', () => {
  const App = discovery(), looked = [];
  const copies = [1, 2, 3, 4].map(id => movie(App, id, 'Container Fixture (2024)', {container_extension:'mkv'}));
  const cached = {1:{info:{container_extension:'mp4'}, movie_data:{container_extension:'mkv'}}, 2:{info:{container_extension:'mp4'}},
    3:{info:{}, movie_data:{container_extension:'mp4'}}, 4:{info:{container_extension:'mp4'}, movie_data:{container_extension:'FLV'}}};
  App.cachedMediaDetails = (type, id) => cached[id] || null;
  App.streamUrl = (kind, id, ext) => id + '.' + ext;
  App.peekProbe = url => { looked.push(url); return url === '1.mkv' ? {audio:[{lang:'hin'}]} : url === '1.mp4' ? {audio:[{lang:'tam'}]} : undefined; };
  assert.deepEqual(labels(App, copies), [[1, 'MKV · Hindi'], [2, 'MKV'], [3, 'MP4'], [4, 'Quality unknown']]);
  assert.deepEqual(looked, ['1.mkv', '2.mkv', '3.mp4', '4.FLV'], 'one cached lookup for the exact source');
});

test('opening the menu again never changes the catalog, and evicted tracks leave no audio behind', () => {
  const App = discovery();
  const copies = [movie(App, 1, 'Repeat Fixture (2024)', {audio_language:'Klingon, Hindi'}), movie(App, 2, 'Repeat Fixture (2024)', {audio_language:'Klingon'}),
    movie(App, 3, 'Repeat Fixture (2024)')];
  // Any list a listing carries is only read.
  copies[2].audioNames = [];
  let tracks = {audio:[{lang:'tam'}, {lang:'eng'}]};
  App.streamUrl = (kind, id, ext) => id + '.' + ext;
  App.peekProbe = () => tracks;
  const before = JSON.stringify(copies), first = labels(App, copies);
  assert.deepEqual(first, [[1, 'MP4 · English / Hindi'], [2, 'MP4 · English / Tamil · Copy 1'], [3, 'MP4 · English / Tamil · Copy 2']]);
  for (let i = 0; i < 5; i++) assert.deepEqual(labels(App, copies), first);
  assert.equal(JSON.stringify(copies), before);
  tracks = undefined;
  assert.deepEqual(labels(App, copies), [[1, 'MP4 · Hindi'], [2, 'MP4 · Copy 1'], [3, 'MP4 · Copy 2']]);
  assert.equal(JSON.stringify(copies), before);
});

test('listings keep only the names of audio languages, never the provider text, a path or an address', () => {
  const App = discovery(), names = fields => { const kept = movie(App, 1, 'Audio Fixture (2024)', fields).audioNames; return kept && Array.from(kept); };
  assert.deepEqual(names({audio_language:'hin, eng'}), ['English', 'Hindi']);
  assert.deepEqual(names({audioLanguages:['Hindi 5.1', 'Dual Audio']}), ['Hindi', 'Multi audio']);
  // Codes, names and longer labels read alike, in any case and field, and keep the usual order.
  for (const [value, expected] of [['eng', ['English']], [' HIN ', ['Hindi']], ['İngilizce', ['English']], ['Türkçe / Hintçe', ['Hindi', 'Turkish']],
    ['hin|eng;hin', ['English', 'Hindi']], ['kan+mal&tel', ['Telugu', 'Malayalam', 'Kannada']], ['eng audio, Hindi subtitles', ['English']],
    ['Multi, tam', ['Tamil', 'Multi audio']], ['dual', ['Multi audio']], [['', null, 7, ['hin'], 'ger'], ['German']]]) {
    assert.deepEqual(names({audio_language:value}), expected, JSON.stringify(value));
  }
  assert.deepEqual(names({audio_language:'', audioLanguage:'tam', audio_languages:['hin'], audioLanguages:'eng'}), ['English', 'Hindi', 'Tamil']);
  for (const value of ['   ', ',;', 'und', 'pol', 'subs', 'eng hin', 'constructor', '__proto__', '/eng', 'eng=1', 0, 7, true, {eng:1}, [], [' ']]) {
    assert.equal(names({audio_language:value}), undefined, JSON.stringify(value));
  }
  for (const text of ['http://fixture.invalid/private/English/file', '/private/English/file.mkv', 'C:\\private\\hin', 'Private Studio', 'English subtitles', '']) {
    assert.equal(names({audio_language:text}), undefined, text);
  }
  assert.ok(!/private|fixture\.invalid/i.test(JSON.stringify(movie(App, 1, 'Audio Fixture (2024)', {audio_language:['Private Track, Hindi', '//fixture.invalid/hin']}))));
});
