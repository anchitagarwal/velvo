// Version labels when listing metadata is sparse (C3: 533 of 537 copies were
// "Quality unknown"). Quality comes from explicit tags, the listing's own
// resolution field, cached Details and, for a copy whose clock advanced, the
// frame size the TV decoded. Synthetic data only; nothing is requested.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const account = {type:'xtream', base:'http://fixture.invalid', user:'fixture', pass:'fixture'};

function setup() {
  const requests = [], values = new Map([['iptv_creds', JSON.stringify(account)]]);
  class XHR {
    open(method, url) { this.url = new URL(url); requests.push(this); }
    send() {}
    reply(value) { this.status = 200; this.responseText = JSON.stringify(value); this.onload(); }
  }
  const context = vm.createContext({window:{}, navigator:{}, document:{addEventListener() {}, removeEventListener() {}}, XMLHttpRequest:XHR,
    localStorage:{getItem:k => values.has(k) ? values.get(k) : null, setItem:(k, v) => values.set(k, v)}, setTimeout, clearTimeout});
  ['core', 'player', 'movie-ratings', 'discovery'].forEach(file => vm.runInContext(fs.readFileSync('app/js/' + file + '.js', 'utf8'), context));
  const App = context.App;
  App.creds = account;
  App.profileId = 'p1';
  return {App, requests};
}

function details(s, type, id, data) {
  s.App.api(type === 'movie' ? {action:'get_vod_info', vod_id:id} : {action:'get_series_info', series_id:id}, () => {});
  s.requests.at(-1).reply(data);
}
const movie = (App, id, name, fields = {}) => App.toItem.movie(Object.assign({stream_id:id, name, container_extension:'mp4', category_id:'1'}, fields));
const show = (App, id, name, fields = {}) => App.toItem.series(Object.assign({series_id:id, name, category_id:'1'}, fields));
// These tests read quality only: an unknown movie copy counts as such whatever else describes it.
const labels = (App, copies, type) => Array.from(App.discovery.versionOptions(copies, null, type), option => [option.item.id, option.detail || option.label]);

test('a resolution or quality the listing states survives conversion for movies and shows; anything else is dropped', () => {
  const {App} = setup();
  assert.equal(movie(App, 1, 'A (2020)', {resolution:'1920x1080'}).resolution, '1920x1080');
  assert.equal(movie(App, 2, 'A (2020)', {video_resolution:'3840 × 1600'}).resolution, '3840x1600');
  assert.equal(movie(App, 3, 'A (2020)', {quality:'UHD'}).resolution, '4K');
  assert.equal(movie(App, 4, 'A (2020)', {video_quality:'1080i'}).resolution, '1080i');
  assert.equal(show(App, 5, 'S (2020)', {quality:'FHD'}).resolution, '1080p');
  for (const junk of [{resolution:'abc'}, {resolution:'99999x1'}, {quality:'Best'}, {quality:'HDR'}, {resolution:0}, {}]) {
    assert.equal(movie(App, 6, 'A (2020)', junk).resolution, undefined, JSON.stringify(junk));
  }
});

test('cached Details frame sizes label untagged copies; the rest stay explicitly unknown', () => {
  const s = setup(), App = s.App;
  const copies = [1, 2, 3, 4].map(id => movie(App, id, 'Sparse Film (2024)'));
  assert.deepEqual(labels(App, copies), [[1, 'Quality unknown'], [2, 'Quality unknown'], [3, 'Quality unknown'], [4, 'Quality unknown']]);
  details(s, 'movie', 2, {info:{video:{width:3840, height:1600}}});
  details(s, 'movie', 3, {info:{video:{width:1280, height:534}}});
  details(s, 'movie', 4, {info:{video:[]}});
  const requests = s.requests.length;
  // Higher resolutions first; the unknown copies keep catalog order.
  assert.deepEqual(labels(App, copies), [[2, '4K'], [3, '720p'], [1, 'Quality unknown'], [4, 'Quality unknown']]);
  assert.equal(s.requests.length, requests, 'labels read only cached Details');
});

test('tags, the listing field and Details must agree; a conflict keeps the quality unknown', () => {
  const s = setup(), App = s.App;
  const copies = [
    movie(App, 11, 'Clash Film (2022) | 4K'),          // Details 1280 wide: conflict
    movie(App, 12, 'Clash Film (2022) | HD'),          // Details 1920 wide: HD narrows to 1080p
    movie(App, 13, 'Clash Film (2022) | 1080i'),       // Details 1920 wide: interlaced claim kept
    movie(App, 14, 'Clash Film (2022)', {resolution:'1920x1080'}),
    movie(App, 15, 'Clash Film (2022)', {resolution:'720p'}), // Details 3840 wide: conflict
    movie(App, 16, 'Clash Film (2022) | 4K')           // no Details
  ];
  details(s, 'movie', 11, {info:{video:{width:1280, height:720}}});
  details(s, 'movie', 12, {info:{video:{width:1920, height:1080}}});
  details(s, 'movie', 13, {info:{video:{width:1920, height:1080}}});
  details(s, 'movie', 15, {info:{video:{width:3840, height:2160}}});
  assert.deepEqual(labels(App, copies), [[16, '4K'], [12, '1080p'], [13, '1080i'], [14, '1080p · Copy 2'], [11, 'Quality unknown'], [15, 'Quality unknown']]);
});

test('a size the TV decoded after this copy advanced decides for that copy only', () => {
  const s = setup(), App = s.App;
  const copies = [movie(App, 21, 'Decoded Film (2021) | 4K'), movie(App, 22, 'Decoded Film (2021)')];
  App.movieWorkedVideo = item => item.id === 21 ? {width:1920, height:800} : null;
  assert.deepEqual(labels(App, copies), [[21, '1080p'], [22, 'Quality unknown']]);
});

test('series menus read episodes as samples and never infer the whole listing from one', () => {
  const s = setup(), App = s.App;
  const ep = (id, width, height) => ({id, info:width ? {video:{width, height}} : {}});
  const shows = [show(App, 31, 'Sample Show (2020)'), show(App, 32, 'Sample Show (2020)'), show(App, 33, 'Sample Show (2020)'),
    show(App, 34, 'Sample Show (2020) | 4K'), show(App, 35, 'Sample Show (2020) | 1080p'), show(App, 36, 'Sample Show (2020)')];
  details(s, 'series', 31, {info:{}, episodes:{1:[ep(301, 1920, 1080), ep(302, 1920, 1080)], 2:[ep(303, 1916, 800)]}});
  details(s, 'series', 32, {info:{}, episodes:{1:[ep(311, 1280, 720), ep(312)]}});
  details(s, 'series', 33, {info:{}, episodes:{1:[ep(321, 1280, 720), ep(322, 3840, 2160)]}});
  details(s, 'series', 34, {info:{}, episodes:{1:[ep(331, 1920, 1080)]}});
  details(s, 'series', 35, {info:{}, episodes:{1:[ep(341, 1920, 1080), ep(342)]}});
  App.seriesWorkedVideo = item => item.id === 36 ? {401:{width:1280, height:720}} : null;
  assert.deepEqual(labels(App, shows, 'series'), [
    [31, '1080p'],                 // every listed episode has a size
    [35, '1080p · Copy 2'],        // the listing's own tag, which the sample agrees with
    [32, '720p (sampled)'],
    [36, '720p (sampled) · Copy 2'], // an episode the TV played, without Details
    [33, 'Quality unknown'],       // episodes disagree
    [34, 'Quality unknown · Copy 2'] // a 4K tag the episode contradicts
  ]);
  // A movie of the same ID never reads series Details.
  assert.deepEqual(labels(App, [movie(App, 31, 'Other (2020)')]), [[31, 'Quality unknown']]);
});

test('a category names the quality only when the record\'s categories name exactly one, and title words never do', () => {
  const s = setup(), App = s.App;
  App.cats.movie = [{id:'1', name:'Science Fiction'}, {id:'2', name:'4K UHD Movies'}, {id:'3', name:'1080p Movies'}, {id:'4', name:'HD Cam Collection'}];
  const copies = [
    movie(App, 41, 'Category Film (2019)', {category_id:'1', category_ids:['1', '2']}),
    movie(App, 42, 'Category Film (2019)', {category_id:'2', category_ids:['2', '3']}),
    movie(App, 43, 'Category Film (2019)', {category_id:'1'})
  ];
  assert.deepEqual(labels(App, copies), [[41, '4K'], [42, 'Quality unknown'], [43, 'Quality unknown']]);
  const titled = [movie(App, 51, 'Cam (2020)'), movie(App, 52, 'HD Hunters (2020)'), movie(App, 53, 'The 1080p Affair (2020)')];
  assert.deepEqual(labels(App, titled).map(([, label]) => label.replace(/ · Copy \d$/, '')), ['Quality unknown', 'Quality unknown', 'Quality unknown']);
});

test('only verified clock movement records the decoded size, for the copy that actually played', () => {
  const s = setup(), App = s.App, events = {};
  // This account and profile verified copy 62 as the alternate for 61.
  App.store.set('velvo_resume_account_scope', 'fixture-scope-0001');
  App.store.set('velvo_resume_sources_p1', {scope:'fixture-scope-0001', entries:{m61:{id:62, ext:'mp4', year:2020}}});
  App.progress = {get() { return {t:300, dur:600}; }, put() {}};
  const relays = [];
  App.openVodRelay = (url, container, ready) => { relays.push(ready); return () => {}; };
  App.streamUrl = (kind, id) => kind + '-' + id;
  App.router = {top() { return {name:'player'}; }, back() {}};
  const code = fs.readFileSync('app/js/player.js', 'utf8');
  assert.ok(code.includes('decodedSize(v)'));
  // Drive the real player with a minimal native element.
  const ctx = vm.createContext({App, window:{}, document:{removeEventListener() {}}, Uint8Array, setTimeout() { return 0; }, clearTimeout() {}, clearInterval() {}});
  vm.runInContext(code.replace('}(App));', 'updateBar=labels=armHide=applyPrefs=showControls=function(){};App.__player={load:load,bindVideo:bindVideo,P:P};}(App));'), ctx);
  App.probe = (url, ext, cb, prepare) => { prepare('mp4', () => {}); return () => {}; };
  const player = App.__player, el = () => ({classList:{add() {}, remove() {}, contains() { return true; }}});
  let time = 0;
  const v = {readyState:0, duration:600, paused:false, videoWidth:0, videoHeight:0, get currentTime() { return time; }, set currentTime(t) { time = t; },
    addEventListener(name, fn) { events[name] = fn; }, load() {}, play() { this.paused = false; }, pause() { this.paused = true; }, removeAttribute() {}};
  Object.assign(player.P, {v, title:{}, sub:{}, spin:el(), pauseIcon:el(), bottom:el(), el:{appendChild() {}}});
  player.bindVideo(v);
  player.load({kind:'movie', id:61, title:'Played Film', year:'2020', ext:'mp4', resume:true});
  relays[0]('local', false, 'mp4', true);
  v.readyState = 4;
  v.videoWidth = 3840; v.videoHeight = 2160;
  events.loadedmetadata();
  assert.equal(App.movieWorkedVideo({id:62}), null, 'metadata and a seek are not playback');
  time = 300.1; events.timeupdate();
  assert.equal(App.movieWorkedVideo({id:62}), null, 'one sample is not playback');
  time = 300.5; events.timeupdate();
  assert.deepEqual({...App.movieWorkedVideo({id:62})}, {width:3840, height:2160}, 'the alternate that actually played');
  assert.equal(App.movieWorkedVideo({id:61}), null, 'not the original listing');
  assert.equal(App.movieWorkedOrder({id:62}) > 0, true);
  // An episode that advances adds a sample to its own series listing only.
  v.videoWidth = 1280; v.videoHeight = 720; v.readyState = 0;
  player.load({kind:'series', id:701, seriesId:70, season:1, epNum:1, ext:'mp4', title:'Played Show'});
  relays.at(-1)('local', false, 'mp4', true);
  v.readyState = 4;
  events.loadedmetadata();
  assert.equal(App.seriesWorkedVideo({id:70}), null);
  time = 1; events.timeupdate(); time = 1.5; events.timeupdate();
  assert.deepEqual(JSON.parse(JSON.stringify(App.seriesWorkedVideo({id:70}))), {701:{width:1280, height:720}});
  assert.equal(App.movieWorkedVideo({id:70}), null);
  // Another profile sees nothing.
  App.profileId = 'p2';
  assert.equal(App.movieWorkedVideo({id:62}), null);
  assert.equal(App.seriesWorkedVideo({id:70}), null);
});

test('conflicting claims stay unknown: several tags, several listing fields and repeated listing rows', () => {
  const s = setup(), App = s.App;
  assert.equal(movie(App, 81, 'A (2020)', {resolution:'1920x1080', quality:'720p'}).resolution, '1920x1080,720p');
  assert.equal(movie(App, 82, 'A (2020)', {resolution:'1920x1080', quality:'1080p', video_quality:'1080p'}).resolution, '1920x1080,1080p');
  const copies = [
    movie(App, 71, 'Many Tags (2023) | 4K | 720p'),
    movie(App, 72, 'Many Tags (2023)', {resolution:'1920x1080', quality:'720p'}),
    movie(App, 73, 'Many Tags (2023)', {resolution:'1920x1080', quality:'1080p'}),
    movie(App, 74, 'Many Tags (2023) | 4K | UHD'),
    movie(App, 75, 'Many Tags (2023) | 4K | 720p')
  ];
  // A size the TV decoded for this copy still decides.
  App.movieWorkedVideo = item => item.id === 75 ? {width:1280, height:720} : null;
  assert.deepEqual(labels(App, copies), [[74, '4K'], [73, '1080p'], [75, '720p'], [71, 'Quality unknown'], [72, 'Quality unknown']]);
  App.movieWorkedVideo = null;

  // Repeated catalog rows of one listing: every row's claims count.
  App.loadCats = (type, cb) => cb(null, [{id:'1', name:'New Releases'}]);
  App.loadList = (type, id, cb) => cb(null, [
    {stream_id:91, name:'Row Film (2021) | 4K', category_id:'1'}, {stream_id:91, name:'Row Film (2021) | 720p', category_id:'1'},
    {stream_id:92, name:'Row Film (2021)', category_id:'1', resolution:'3840x2160'}, {stream_id:92, name:'Row Film (2021)', category_id:'1', quality:'720p'},
    {stream_id:93, name:'Row Film (2021) | 1080p', category_id:'1'}, {stream_id:93, name:'Row Film (2021) | FHD', category_id:'1'}
  ].map(App.toItem.movie));
  App.dropCache = () => {};
  let catalog;
  App.discovery.load('movie', (err, result) => { assert.ifError(err); catalog = result; });
  const byId = id => catalog.items.find(item => item.id === id);
  assert.deepEqual(labels(App, [byId(91), byId(92), byId(93)]), [[93, '1080p'], [91, 'Quality unknown'], [92, 'Quality unknown']]);
});

test('measured sizes keep conventional tiers for cropped frames and show other sizes as measured', () => {
  const s = setup(), App = s.App;
  const sizes = {101:[1920, 800], 102:[3840, 1600], 103:[1440, 1080], 104:[960, 720], 105:[720, 576], 106:[2560, 1440], 107:[7680, 4320], 108:[1366, 768]};
  const copies = Object.keys(sizes).map(id => movie(App, +id, 'Sized Film (2022)'));
  Object.keys(sizes).forEach(id => details(s, 'movie', +id, {info:{video:{width:sizes[id][0], height:sizes[id][1]}}}));
  assert.deepEqual(labels(App, copies), [
    [107, '7680×4320'], [102, '4K'], [106, '2560×1440'], [101, '1080p'], [103, '1080p · Copy 2'],
    [108, '1366×768'], [104, '720p'], [105, 'SD']]);
  // A measured size agrees only with itself: a 1080p tag on a 1440-line copy is a conflict.
  const tagged = movie(App, 109, 'Sized Film (2022) | 1080p');
  details(s, 'movie', 109, {info:{video:{width:2560, height:1440}}});
  assert.deepEqual(labels(App, [tagged]), [[109, 'Quality unknown']]);
  App.movieWorkedVideo = item => item.id === 110 ? {width:2560, height:1440} : null;
  assert.deepEqual(labels(App, [movie(App, 110, 'Sized Film (2022) | 4K')]), [[110, '2560×1440']]);
});

test('a sampled episode never narrows or replaces the listing\'s own claim', () => {
  const s = setup(), App = s.App;
  const ep = (id, width, height) => ({id, info:width ? {video:{width, height}} : {}});
  const shows = [show(App, 121, 'Tagged Show (2020) | HD'), show(App, 122, 'Tagged Show (2020) | 4K'), show(App, 123, 'Tagged Show (2020)'),
    show(App, 124, 'Tagged Show (2020) | HD')];
  details(s, 'series', 121, {info:{}, episodes:{1:[ep(501, 1280, 720), ep(502)]}});
  details(s, 'series', 122, {info:{}, episodes:{1:[ep(511, 1280, 720), ep(512)]}});
  details(s, 'series', 123, {info:{}, episodes:{1:[ep(521, 1280, 720), ep(522)]}});
  details(s, 'series', 124, {info:{}, episodes:{1:[ep(531, 1280, 720), ep(532, 1280, 720)]}});
  assert.deepEqual(labels(App, shows, 'series'), [
    [123, '720p (sampled)'],       // no claim of its own: the sample, qualified
    [124, '720p'],                 // every listed episode measured: HD narrows
    [121, 'HD'],                   // tagged HD with one measured and one missing episode
    [122, 'Quality unknown']       // a sample contradicts the 4K tag
  ]);
});

test('every repeated row of a listing counts, however many rows come between', () => {
  const s = setup(), App = s.App;
  const rows = (id, names) => names.map(name => ({stream_id:id, name:'Repeat Film (2020)' + name, category_id:'1'}));
  App.loadCats = (type, cb) => cb(null, [{id:'1', name:'New Releases'}]);
  App.loadList = (type, id, cb) => cb(null, [].concat(
    rows(131, [' | 4K', ' | HDR', ' | HDR10', ' | HDR | x265', ' | HDR | DTS', ' | 720p']),
    rows(132, [' | 4K', ' | HDR', ' | HDR10', ' | HDR | x265', ' | HDR | DTS', ' | UHD'])
  ).map(App.toItem.movie));
  App.dropCache = () => {};
  let catalog;
  App.discovery.load('movie', (err, result) => { assert.ifError(err); catalog = result; });
  const byId = id => catalog.items.find(item => item.id === id);
  assert.deepEqual(labels(App, [byId(131), byId(132)]), [[132, '4K'], [131, 'Quality unknown']]);
});

test('rows of one episode must agree, and rows without a size or an ID leave coverage incomplete', () => {
  const s = setup(), App = s.App;
  const ep = (id, width, height) => ({id, info:width ? {video:{width, height}} : {}});
  const shows = [141, 142, 143, 144, 145].map(id => show(App, id, 'Episode Rows (2021)'));
  details(s, 'series', 141, {info:{}, episodes:{1:[ep(601, 1280, 720), ep(602, 1920, 1080)], 2:[ep(601, 1920, 1080)]}});
  details(s, 'series', 142, {info:{}, episodes:{1:[ep(611, 1280, 720), ep(612, 1920, 1080)], 2:[ep(611, 1920, 1080)]}});
  details(s, 'series', 143, {info:{}, episodes:{1:[ep(621, 1920, 1080), {info:{video:{width:1920, height:1080}}}]}});
  details(s, 'series', 144, {info:{}, episodes:{1:[ep(631, 1920, 1080), ep(631)]}});
  details(s, 'series', 145, {info:{}, episodes:{1:[ep(641, 1920, 1080), ep(642, 0, 0), null]}});
  // Verified playback of the disputed episode decides it.
  App.seriesWorkedVideo = item => item.id === 142 ? {611:{width:1920, height:1080}} : null;
  assert.deepEqual(labels(App, shows, 'series'), [
    [142, '1080p'],
    [143, '1080p (sampled)'],      // a row without an ID
    [144, '1080p (sampled) · Copy 2'], // a repeated row without a size
    [145, '1080p (sampled) · Copy 3'], // a row with an invalid size and an empty row
    [141, 'Quality unknown']       // episode 601 is 720p in one row and 1080p in another
  ]);
});

test('explicit 1080i and 1080p conflict; a measured 1080-line frame keeps an explicit scan type and never settles a conflict', () => {
  const s = setup(), App = s.App;
  const ep = (id, width, height) => ({id, info:{video:{width, height}}});
  const copies = [
    movie(App, 151, 'Scan Film (2020)', {resolution:'1080i', quality:'1080p'}),
    movie(App, 152, 'Scan Film (2020) | 1080i | 1080p'),
    movie(App, 153, 'Scan Film (2020) | 1080i', {resolution:'1920x1080'}),
    movie(App, 154, 'Scan Film (2020) | 1080i'),
    movie(App, 155, 'Scan Film (2020) | 1080i | 1080p'),
    movie(App, 156, 'Scan Film (2020) | 1080i | 1080p'),
    movie(App, 157, 'Scan Film (2020) | 1080p', {quality:'1080i'})
  ];
  details(s, 'movie', 157, {info:{video:{width:1920, height:1080}}});
  App.movieWorkedVideo = item => item.id === 154 || item.id === 155 ? {width:1920, height:1080} :
    item.id === 156 ? {width:3840, height:2160} : null;
  assert.deepEqual(labels(App, copies), [
    [156, '4K'],                   // a decoded 4K frame decides the frame size
    [153, '1080i'],                // the listing's size agrees with the tag
    [154, '1080i · Copy 2'],       // a decoded 1080-line frame keeps the tag's scan
    [151, 'Quality unknown'],      // conflicting fields
    [152, 'Quality unknown'], // conflicting title tags
    [155, 'Quality unknown'], // a decoded frame does not settle the scan
    [157, 'Quality unknown']  // a tag against a field, despite a measured 1080 frame
  ]);
  App.movieWorkedVideo = null;

  // Repeated rows of one listing.
  App.loadCats = (type, cb) => cb(null, [{id:'1', name:'New Releases'}]);
  App.loadList = (type, id, cb) => cb(null, [
    {stream_id:161, name:'Scan Rows (2020) | 1080i', category_id:'1'}, {stream_id:161, name:'Scan Rows (2020) | 1080p', category_id:'1'},
    {stream_id:162, name:'Scan Rows (2020) | 1080i', category_id:'1'}, {stream_id:162, name:'Scan Rows (2020) | 1080i | HDR', category_id:'1'}
  ].map(App.toItem.movie));
  App.dropCache = () => {};
  let catalog;
  App.discovery.load('movie', (err, result) => { assert.ifError(err); catalog = result; });
  const byId = id => catalog.items.find(item => item.id === id);
  assert.deepEqual(labels(App, [byId(161), byId(162)]), [[162, '1080i'], [161, 'Quality unknown']]);

  // Shows: a measured season keeps an interlaced tag; conflicting fields stay unknown.
  const shows = [show(App, 171, 'Scan Show (2020) | 1080i'), show(App, 172, 'Scan Show (2020)', {quality:'1080i', video_quality:'1080p'})];
  details(s, 'series', 171, {info:{}, episodes:{1:[ep(701, 1920, 1080), ep(702, 1920, 1080)]}});
  details(s, 'series', 172, {info:{}, episodes:{1:[ep(711, 1920, 1080)]}});
  assert.deepEqual(labels(App, shows, 'series'), [[171, '1080i'], [172, 'Quality unknown']]);
});

test('cached movie_data sizes count like info sizes, disagreeing parts stay unknown, and blank episode IDs never complete coverage', () => {
  const s = setup(), App = s.App;
  const copies = [181, 182, 183, 184, 185].map(id => movie(App, id, 'Parts Film (2021)'));
  details(s, 'movie', 181, {movie_data:{stream_id:181, video:{width:3840, height:2160}}});
  details(s, 'movie', 182, {info:{video:{width:1920, height:1080}}, movie_data:{stream_id:182, video:{width:1920, height:800}}});
  details(s, 'movie', 183, {info:{video:{width:1920, height:1080}}, movie_data:{stream_id:183, video:{width:1280, height:720}}});
  details(s, 'movie', 184, {info:{video:{width:3840, height:2160}}, movie_data:{stream_id:184, video:{width:1280, height:720}}});
  details(s, 'movie', 185, {});
  const requests = s.requests.length;
  // Verified playback of copy 184 decides between its parts.
  App.movieWorkedVideo = item => item.id === 184 ? {width:1280, height:720} : null;
  assert.deepEqual(labels(App, copies), [[181, '4K'], [182, '1080p'], [184, '720p'], [183, 'Quality unknown'], [185, 'Quality unknown']]);
  assert.equal(s.requests.length, requests, 'labels read only cached Details');
  App.movieWorkedVideo = null;

  const ep = (id, width, height) => ({id, info:width ? {video:{width, height}} : {}});
  const shows = [191, 192, 193, 194, 195].map(id => show(App, id, 'Blank Show (2022) | HD'));
  details(s, 'series', 191, {info:{}, episodes:{1:[ep('', 1280, 720)]}});
  details(s, 'series', 192, {info:{}, episodes:{1:[ep('   ', 1280, 720), ep(1, 1280, 720)]}});
  details(s, 'series', 193, {info:{}, episodes:{1:[ep(NaN, 1280, 720), ep({}, 1280, 720), ep(true, 1280, 720)]}});
  details(s, 'series', 194, {info:{}, episodes:{1:[ep(' 7 ', 1280, 720), ep('8', 1280, 720)]}});
  details(s, 'series', 195, {episodes:{1:[ep(9, 1280, 720)]}});           // no info
  assert.deepEqual(labels(App, shows, 'series'), [
    [194, '720p'],                 // trimmed string IDs, all measured
    [195, '720p · Copy 2'],        // an episode list without info
    [191, 'HD'],                   // a blank ID is not coverage
    [192, 'HD · Copy 2'],
    [193, 'HD · Copy 3']           // null (JSON's NaN), object and boolean IDs
  ]);
});

test('explicit values are read strictly: whole known names, sizes and line counts of a resolution field', () => {
  const {App} = setup();
  const read = (fields, frame) => App.qualityEvidence(fields, frame);
  assert.equal(read({resolution:'4K UHD', video_quality:'FullHD'}), '4K,1080p');
  assert.equal(read({resolution:1080, video_resolution:'720'}), '1080,720');
  assert.equal(read({video:{width:'1920', height:'800'}}, true), '1920x800');
  for (const height of [undefined, null, '']) assert.equal(read({video:{width:1920, height}}, true), '1920x0', 'no height stated');
  assert.equal(read({video:{width:1920, height:1080}}), '', 'only where a probed video is expected');
  for (const junk of [{quality:1080}, {quality:'Best 1080p'}, {resolution:'8000 kbps'}, {resolution:'1081'}, {quality:['1080p']}, {quality:true},
    {video:[{width:1920, height:1080}]}, {video:{width:[1920], height:1080}}, {video:{width:true}}, {video:{width:1920, height:'abc'}},
    {resolution:'1920x000'}, {video_resolution:'3840x000'}, {video:{width:1920, height:0}}, {video:{width:'3840', height:'000'}},
    {video:{width:1920, height:40}}, {video:{width:50, height:1080}}, {video:{bit_rate:8000000}}, {video:'1920x1080'}]) {
    assert.equal(read(junk, true), '', JSON.stringify(junk));
  }
  // A bare line count does not state the scan type.
  const copies = [movie(App, 1, 'Lines Film (2020) | 1080i', {resolution:'1080'}), movie(App, 2, 'Lines Film (2020)', {resolution:'1080'}),
    movie(App, 3, 'Lines Film (2020) | 720p', {resolution:'1080'})];
  assert.deepEqual(labels(App, copies), [[1, '1080i'], [2, '1080p'], [3, 'Quality unknown']]);
});

test('resolution and quality fields in cached movie Details label untagged copies and keep every conflict', () => {
  const s = setup(), App = s.App;
  const names = {201:'', 202:'', 203:' | 1080i', 204:' | 4K', 205:'', 206:' | 1080p', 207:'', 208:''};
  const copies = Object.keys(names).map(id => movie(App, +id, 'Stated Film (2022)' + names[id]));
  details(s, 'movie', 201, {info:{resolution:'3840x2160', video:[]}});
  details(s, 'movie', 202, {movie_data:{stream_id:202, quality:'FHD'}});
  details(s, 'movie', 203, {info:{video_quality:'1080p'}});              // scan conflict with the tag
  details(s, 'movie', 204, {info:{quality:'720p'}});
  details(s, 'movie', 205, {info:{quality:'1080p'}, movie_data:{stream_id:205, resolution:'1280x720'}});
  details(s, 'movie', 206, {info:{quality:'1080i'}});
  details(s, 'movie', 207, {info:{name:'Stated Film 4K', bitrate:25000, quality:'Excellent'}});
  details(s, 'movie', 208, {info:{quality:'1080i'}, movie_data:{stream_id:208, quality:'1080p'}});
  App.movieWorkedVideo = item => item.id === 206 || item.id === 208 ? {width:1920, height:1080} : null;
  const found = Object.fromEntries(labels(App, copies));
  assert.deepEqual(found, {201:'4K', 202:'1080p', 203:'Quality unknown', 204:'Quality unknown', 205:'Quality unknown',
    206:'Quality unknown', 207:'Quality unknown', 208:'Quality unknown'});
});

test('episode rows and series Details may state a quality; samples stay samples and scan conflicts stay unknown', () => {
  const s = setup(), App = s.App;
  const ep = (id, info, fields) => Object.assign({id, info:info || {}}, fields);
  const size = (width, height) => ({video:{width, height}});
  const cases = {
    211:['', {}, [ep(1, {resolution:'1080p'}), ep(2, null, {quality:'FHD'})], '1080p'],
    212:['', {}, [ep(1, {quality:'720p'}), ep(2)], '720p (sampled)'],
    213:['', {}, [ep(1, {quality:'1080i'}), ep(2, {quality:'1080p'})], 'Quality unknown'],
    214:[' | 1080p', {}, [ep(1, {quality:'1080i'})], 'Quality unknown'],
    215:['', {}, [ep(1, {quality:'HD'}), ep(2, size(1280, 720))], 'HD'],                    // one episode never narrows another
    216:['', {}, [ep(1, {quality:'HD'}), ep(1, size(1280, 720))], '720p'],                  // two rows of one episode do
    217:['', {}, [ep(1, Object.assign({quality:'4K'}, size(1280, 720)))], 'Quality unknown'],
    218:['', {quality:'1080p'}, [ep(1)], '1080p'],                                          // the show's own claim
    219:['', {quality:'1080p'}, [ep(1, {quality:'720p'})], 'Quality unknown'],
    220:['', size(1920, 1080), [ep(1)], '1080p (sampled)'],                                 // a probed file, not the whole show
    221:['', size(1920, 1080), [ep(1, size(1280, 720))], 'Quality unknown'],
    222:[' | 720p', {}, [ep(1, {quality:'1080i'}), ep(2, size(1920, 1080))], 'Quality unknown'],
    // Measured 1080 lines agree with 1080i: the tier stays, in any order.
    224:['', {}, [ep(1, size(1920, 1080)), ep(2, {quality:'1080i'})], '1080i'],
    225:['', {}, [ep(1, {quality:'1080i'}), ep(2, size(1920, 800))], '1080i'],
    226:['', {}, [ep(1, size(1920, 1080)), ep(2, {quality:'1080i'}), ep(3)], '1080i (sampled)'],
    227:['', {}, [ep(1, size(1920, 1080)), ep(2, {quality:'1080p'})], '1080p'],
    228:['', {}, [ep(1, size(1920, 1080)), ep(2, {quality:'1080i'}), ep(3, {quality:'1080p'})], 'Quality unknown'],
    229:['', {}, [ep(1, size(1920, 1080)), ep(2, {quality:'1080i'}), ep(3, {quality:'HD'})], 'HD'],   // HD is not narrowed
    230:['', {}, [ep(1, size(1920, 1080)), ep(2, size(1280, 720))], 'Quality unknown'],
    231:[' | HD', {}, [ep(1, size(1920, 1080)), ep(2, {quality:'1080i'}), ep(3)], 'HD'],
    // The show's own frame size or lines against its episodes.
    232:['', size(1920, 1080), [ep(1, {quality:'1080i'})], '1080i'],
    233:['', size(1920, 1080), [ep(1, {quality:'1080i'}), ep(2)], '1080i (sampled)'],
    234:['', {resolution:'1920x1080'}, [ep(1, {quality:'1080i'})], '1080i'],
    235:['', {resolution:'1920x1080'}, [ep(1, {quality:'1080i'}), ep(2)], '1080i (sampled)'],
    236:['', {quality:'1080i'}, [ep(1, size(1920, 1080)), ep(2)], '1080i'],
    237:['', {quality:'1080p'}, [ep(1, size(1920, 1080)), ep(2, {quality:'1080i'})], 'Quality unknown'],
    238:['', size(1920, 1080), [ep(1, {quality:'HD'})], 'HD']
  };
  for (const id of Object.keys(cases)) {
    const [tags, info, rows, expected] = cases[id];
    details(s, 'series', +id, {info, episodes:{1:rows}});
    assert.deepEqual(labels(App, [show(App, +id, 'Stated Show (2021)' + tags)], 'series'), [[+id, expected]]);
  }
  // A decoded episode decides its frame size but not its scan type.
  details(s, 'series', 223, {info:{}, episodes:{1:[ep(1, {quality:'1080i'}), ep(2, {quality:'1080p'})]}});
  App.seriesWorkedVideo = () => ({1:{width:1920, height:1080}});
  assert.deepEqual(labels(App, [show(App, 223, 'Stated Show (2021)')], 'series'), [[223, 'Quality unknown']]);
});

test('file names and labels state a quality only through technical release tokens, and never reach the catalog', () => {
  const {App} = setup(), read = fields => App.qualityEvidence(fields, true);
  const cases = {
    'Some.Film.2020.1080p.WEB-DL.x264-GROUP.mkv':'1080p', 'Some Film (2020) 2160p HDR.mkv':'4K', 'Film.2020.4K.WEB-DL.mkv':'4K',
    'Film.2020.1080i.HDTV.ts':'1080i', 'Show.S01E02.720p.mkv':'720p', 'Film.1920x800.x264.mp4':'1920x800', 'फ़िल्म.1080p.mkv':'1080p',
    '/movies/Some.Film.2020.720p.mkv':'720p', '2012.1080p.mkv':'1080p',
    'Film.2020.1080p.BluRay.720p.mkv':'1080p,720p',        // two claims, kept to conflict
    'Film.2020.1080p.BluRay.4K.Remastered.mkv':'1080p',    // the master, not the file
    'The.1080p.Affair.2020.mkv':'', '4K.Story.2020.mkv':'', '1080p.mkv':'', 'HD.Hunters.2020.mkv':'', 'Film.2020.UHD.BluRay.mkv':'',
    '/4K/x264/Some.Film.2020.mkv':'', 'C:\\1080p\\Film.2020.mkv':'', 'http://fixture.invalid/Film.2020.1080p.mkv':'', '//host/a.2020.1080p.mkv':'',
    'Film.2020.mkv?quality=1080p':'', 'Film.2020.mkv#1080p':'', 'x%2FFilm.2020.1080p.mkv':'', 'Film.2020.1920x000.mkv':'', 'Film 1080 minutes.mkv':''
  };
  for (const name of Object.keys(cases)) {
    assert.equal(read({filename:name}), cases[name], name);
    assert.equal(read({file_name:name}), cases[name], name);
  }
  assert.equal(read({label:'1080p'}), '1080p');
  assert.equal(read({label:'Some Film 720p HEVC'}), '720p');
  for (const label of ['1080p / 4K', 'The 1080p Affair', ['1080p'], 1080, 'Best']) assert.equal(read({label}), '');
  assert.equal(read({filename:'Film.2020.720p.mkv', quality:'1080p'}), '1080p,720p');
  // A listing keeps only the names found; one file never speaks for a show.
  const item = movie(App, 1, 'Some Film (2020)', {filename:'/private-dir/Secret.Name.2020.1080p.WEB.mkv', label:'Private 1080p'});
  assert.equal(item.resolution, '1080p');
  assert.ok(!/Secret|private/i.test(JSON.stringify(item)));
  assert.equal(show(App, 2, 'Some Show (2020)', {filename:'Some.Show.2020.1080p.mkv'}).resolution, undefined);
});

test('cached Details and episode rows add file name evidence that must agree with every other claim', () => {
  const s = setup(), App = s.App;
  details(s, 'movie', 301, {info:{}, movie_data:{stream_id:301, filename:'Named.Film.2020.1080p.WEB.mkv'}});
  details(s, 'movie', 302, {info:{file_name:'Named.Film.2020.1080p.WEB.mkv', video:{width:1280, height:720}}});
  details(s, 'movie', 303, {info:{filename:'Named.Film.2020.1080p.WEB.mkv'}});
  assert.deepEqual(labels(App, [movie(App, 301, 'Named Film (2020)'), movie(App, 302, 'Named Film (2020)'), movie(App, 303, 'Named Film (2020) | 1080i')]),
    [[301, '1080p'], [302, 'Quality unknown'], [303, 'Quality unknown']]);
  details(s, 'series', 304, {info:{filename:'Named.Show.2020.720p.mkv'}, episodes:{1:[{id:1, info:{filename:'Named.Show.S01E01.1080p.WEB.mkv'}}, {id:2, info:{}}]}});
  assert.deepEqual(labels(App, [show(App, 304, 'Named Show (2020)')], 'series'), [[304, '1080p (sampled)']]);
});

test('every adjacent quality token counts, so a run that disagrees stays unknown instead of its last value', () => {
  const s = setup(), App = s.App, read = fields => App.qualityEvidence(fields, true);
  const names = {
    'Film.1080p.720p.mkv':'1080p,720p', 'Film.1080i.1080p.mkv':'1080i,1080p', 'Film.2020.1080p.720p.GROUP.mkv':'1080p,720p', 'Film.720p.4K.WEB-DL.mkv':'720p,4K',
    'Film.WEB.1080p.720p.GROUP.mkv':'1080p,720p', 'Film.1920x1080.720p.mkv':'1920x1080,720p', 'Film.1080p.1080p.mkv':'1080p', '1080p.720p.mkv':'1080p,720p',
    'Film.2020.1080p.4K.Remastered.mkv':'1080p',             // the master, not the file
    'The.1080p.720p.Affair.2020.mkv':'', '1080p.720p.Story.2020.mkv':'', '/1080p/720p/Film.2020.mkv':'', '1080p.WEB-DL.mkv':'', '1080p.mkv':''
  };
  for (const name of Object.keys(names)) assert.equal(read({filename:name}), names[name], name);
  const stated = {
    '1080p 720p':'1080p,720p', '1080i 1080p':'1080i,1080p', '1080p WEB-DL':'1080p', '4K HDR':'4K', '4K HDR10 HEVC':'4K', 'UHD HDR':'4K', '1080p UHD':'1080p,4K',
    '1080p UHD BluRay':'1080p', '1080p WEB 720p':'1080p,720p', 'WEB-DL x264':'',
    '1080p Affair':'', '4K Story HDR':'', '4K Remaster':'', '4K Remastered HDR':'', '1080p/WEB-DL':'', 'http://fixture.invalid/1080p WEB':'', '//1080p WEB':''
  };
  for (const label of Object.keys(stated)) assert.equal(read({label}), stated[label], label);
  details(s, 'movie', 402, {info:{}, movie_data:{label:'1080p 720p'}});
  assert.deepEqual(labels(App, [movie(App, 401, 'Run Film (2020)', {filename:'Film.1080p.720p.mkv'}), movie(App, 402, 'Run Film (2020)'),
    movie(App, 403, 'Run Film (2020)', {filename:'Film.1080i.1080p.mkv'}), movie(App, 404, 'Run Film (2020)', {label:'1080p WEB-DL'}),
    movie(App, 405, 'Run Film (2020) | 720p', {label:'4K HDR'})]),
  [[404, '1080p'], [401, 'Quality unknown'], [402, 'Quality unknown'], [403, 'Quality unknown'], [405, 'Quality unknown']]);
});
