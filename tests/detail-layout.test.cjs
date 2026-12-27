const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {Node, loadApp} = require('./fake-dom.cjs');

// Synthetic details only: no provider data or stream addresses.
const longText = 'Synthetic words '.repeat(60);

function setupDetail({ratings = false, lang, movieInfo = {}} = {}) {
  const s = loadApp({scripts: lang ? ['i18n'] : []}), A = s.A, probes = [];
  let ratingCallback = null;
  A.streamUrl = () => 'fixture-stream';
  A.probe = (url, ext, cb) => {probes.push(cb); return () => {};};
  A.peekProbe = () => null;
  A.langBadges = () => [{text:'English'}, {text:'Hindi'}, {text:'English altyazı'}];
  A.movieRatings = {
    enabled: () => ratings,
    fromDetails: base => ({year:'2025', imdbId:''}),
    loadHome(item, cb) {ratingCallback = cb; return true;}
  };
  A.loadList = (kind, id, cb) => cb(null, [1, 2, 3, 4].map(n => ({type:'movie', id:n, title:'Similar ' + n, added:n})));
  A.api = (params, cb) => {
    if (params.action === 'get_vod_info') {
      cb(null, {info:{name:'A synthetic movie title that is long enough to wrap onto two lines', plot:longText,
        cast:longText, director:'Synthetic Director', genre:'Drama, Mystery', duration_secs:5400, rating:'7.1', ...movieInfo},
        movie_data:{container_extension:'mp4', category_id:'c1'}});
    } else {
      cb(null, {info:{name:'Synthetic series', plot:longText, cast:longText, genre:'Drama'},
        episodes:{1:[1, 2, 3].map(n => ({id:String(100 + n), episode_num:n, title:'Episode ' + n, container_extension:'mp4', info:{}})),
          2:[1, 2, 3].map(n => ({id:String(200 + n), episode_num:n, title:'Episode ' + n, container_extension:'mp4', info:{}}))}});
    }
  };
  const reveals = [], events = [], reveal = s.F.reveal;
  s.F.reveal = el => {reveals.push(el.getAttribute('data-key')); events.push('reveal ' + el.getAttribute('data-key')); reveal(el);};
  if (lang) {
    A.prefs.uiLang = lang;
    A.applyLang();
  } else {
    // Record where translation occurs for the focus-order tests.
    A.translateTree = root => events.push('translate ' + (root.classList.contains('dbody') ? 'body' : root.classList.contains('langbox') ? 'langbox:' + root.textContent : 'other'));
  }
  return {...s, probes, reveals, events, rating: value => ratingCallback(value)};
}

function open(s, type) {
  s.A.screens.blank = {render() {}};
  s.R.root('blank');
  s.R.go('detail', {type, id:type === 'movie' ? 7 : 8, item:{id:type === 'movie' ? 7 : 8, type, title:'Fixture', badges:['4K', 'HDR', 'Dolby Vision', 'Atmos', 'IMAX', 'Netflix']}});
  return s.R.top().el;
}

test('movie details put the header in normal flow and More Like This after it', () => {
  const s = setupDetail();
  const el = open(s, 'movie');
  const body = s.A.$('.dbody', el), head = s.A.$('.dhead', el), similar = s.A.$('.similar', el);
  assert.ok(head && similar);
  assert.equal(head.parentNode, body);
  assert.equal(similar.parentNode, body);
  assert.equal(body.children.indexOf(similar), body.children.indexOf(head) + 1);
  assert.equal(head.classList.contains('series'), false);
  assert.equal(similar.classList.contains('dlower'), true);
  assert.equal(head.getAttribute('style'), null);
  assert.equal(similar.getAttribute('style'), null);
  assert.ok(s.A.$('.dbtns', head));
  assert.ok(s.A.$('.kv', head));
  assert.equal(s.A.$$('.pc', similar).length, 4);
  assert.equal(s.key(), 'd-play');
  for (const action of s.A.$('.dbtns', head).children) assert.equal(action.getAttribute('data-top'), '1');
});

test('late language badges keep the focused More Like This tile in view', () => {
  const s = setupDetail();
  const el = open(s, 'movie');
  s.F.set(s.F.byKey('sim-2'));
  s.reveals.length = 0;
  s.probes.at(-1)({status:'tamam', subs:[{}]});
  assert.match(s.A.$('.langbox', el).textContent, /Hindi/);
  assert.deepEqual(s.reveals, ['sim-2']);
});

test('late ratings keep the focused control in view', () => {
  const s = setupDetail({ratings:true});
  const el = open(s, 'movie');
  s.F.set(s.F.byKey('sim-3'));
  s.reveals.length = 0;
  s.rating({imdb:'7.4', rt:'88%'});
  assert.match(s.A.$('.meta', el).textContent, /IMDb 7\.4\/10/);
  assert.deepEqual(s.reveals, ['sim-3']);
});

for (const [lang, hours, minutes] of [['en', '1 h 30 min', '45 min'], ['tr', '1 sa 30 dk', '45 dk']]) {
  test(`movie Details keep durations in ${lang} when ratings arrive`, () => {
    const s = setupDetail({ratings:true, lang, movieInfo:{name:'Detaylar', genre:'Türkçe'}});
    const el = open(s, 'movie');
    const meta = s.A.$('.meta', el);
    assert.ok(meta.textContent.includes(hours));
    assert.ok(meta.textContent.includes('★ 7.1'));

    s.rating({imdb:'7.4', rt:'88%'});
    assert.ok(meta.textContent.includes(hours), meta.textContent);
    assert.match(meta.textContent, /IMDb 7\.4\/10.*Rotten Tomatoes 88%/);
    assert.doesNotMatch(meta.textContent, /★ 7\.1/);
    assert.ok(meta.textContent.includes('Türkçe'));
    assert.equal(s.A.$('.t-hero', el).textContent, 'Detaylar');
  });

  test(`movie Details keep durations in ${lang} when ratings are unavailable`, () => {
    const s = setupDetail({ratings:true, lang, movieInfo:{duration_secs:0, duration:'00:45:00'}});
    const meta = s.A.$('.meta', open(s, 'movie'));
    assert.ok(meta.textContent.includes(minutes));

    s.rating(null);
    assert.ok(meta.textContent.includes(minutes), meta.textContent);
    assert.match(meta.textContent, /★ 7\.1.*Ratings unavailable/);
  });
}

test('series details put the episode area after the header', () => {
  const s = setupDetail();
  const el = open(s, 'series');
  const body = s.A.$('.dbody', el), head = s.A.$('.dhead', el), episodes = s.A.$('.eparea', el);
  assert.ok(head && episodes);
  assert.equal(head.classList.contains('series'), true);
  assert.equal(body.children.indexOf(episodes), body.children.indexOf(head) + 1);
  assert.equal(episodes.classList.contains('dlower'), true);
  assert.equal(episodes.getAttribute('style'), null);
  assert.equal(s.key(), 'd-play');
  for (const action of s.A.$('.dbtns', head).children) assert.equal(action.getAttribute('data-top'), '1');
  s.F.set(s.F.byKey('ep-102'));
  s.reveals.length = 0;
  s.probes.at(-1)({status:'hata'});
  assert.deepEqual(s.reveals, ['ep-102']);
});

test('the Details layout uses minimum heights, not fixed row offsets', () => {
  const screens = fs.readFileSync('app/js/screens.js', 'utf8');
  const css = fs.readFileSync('app/css/app.css', 'utf8');
  assert.doesNotMatch(screens, /top:860px|top:800px/);
  const rule = name => (new RegExp('^' + name.replace('.', '\\.') + ' \\{([^}]*)\\}', 'm').exec(css) || [])[1] || '';
  assert.match(rule('.dhead'), /min-height: 860px/);
  assert.match(rule('.dhead'), /padding: 130px 0 48px/);
  assert.doesNotMatch(rule('.dhead'), /absolute/);
  assert.match(rule('.dhead.series'), /min-height: 800px/);
  assert.doesNotMatch(rule('.dlower'), /absolute|top:/);
});

test('top-anchored actions show the page top unless a tall header would hide them', () => {
  const {A} = loadApp();
  function box(top, height) {return () => ({left:0, right:100, top, bottom:top + height, width:100, height});}
  const vs = new Node('div'), track = vs.appendChild(new Node('div')), action = track.appendChild(new Node('span'));
  vs.className = 'vs';
  vs.getBoundingClientRect = box(0, 1080);
  track.getBoundingClientRect = box(-300, 1600);
  action.setAttribute('data-top', '1');
  action.getBoundingClientRect = box(-300 + 760, 84);
  A.focus.reveal(action);
  assert.equal(track._off, 0);
  action.getBoundingClientRect = box(-300 + 1000, 84);
  A.focus.reveal(action);
  assert.equal(track._off, -44);
  assert.equal(track.style.transform, 'translateY(-44px)');
});

test('Details text is translated before focus is revealed, initially and after late badges', () => {
  for (const type of ['movie', 'series']) {
    const s = setupDetail();
    open(s, type);
    // The whole body, including the pending badge text, is translated once
    // and before the first reveal of Play.
    const first = s.events.indexOf('reveal d-play');
    assert.ok(first > 0);
    assert.deepEqual(s.events.slice(0, first), ['translate body']);
    assert.equal(s.events.filter(e => e === 'translate body').length, 1);

    const key = type === 'movie' ? 'sim-2' : 'ep-102';
    s.F.set(s.F.byKey(key));
    s.events.length = 0;
    s.probes.at(-1)({status:'tamam', subs:[{}]});
    assert.deepEqual(s.events, ['translate langbox:' + (type === 'movie' ? '' : 'S1E1') + 'EnglishHindiEnglish altyazı', 'reveal ' + key]);
  }
  const failed = setupDetail();
  open(failed, 'movie');
  failed.F.set(failed.F.byKey('sim-1'));
  failed.events.length = 0;
  failed.probes.at(-1)({status:'hata'});
  assert.deepEqual(failed.events, ['translate langbox:Altyazı durumu doğrulanamadı', 'reveal sim-1']);
});

test('Details still render when the translation helper is unavailable', () => {
  const s = setupDetail();
  delete s.A.translateTree;
  const el = open(s, 'movie');
  assert.equal(s.key(), 'd-play');
  s.F.set(s.F.byKey('sim-2'));
  s.reveals.length = 0;
  s.probes.at(-1)({status:'tamam', subs:[{}]});
  assert.match(s.A.$('.langbox', el).textContent, /Hindi/);
  assert.deepEqual(s.reveals, ['sim-2']);
});

// Season tabs on one line above one line of episodes; everything else above.
function seasonGeometry() {
  const original = Node.prototype.getBoundingClientRect;
  Node.prototype.getBoundingClientRect = function () {
    const box = (left, top, width, height) => ({left, top, width, height, right:left + width, bottom:top + height});
    const index = this.parentNode ? this.parentNode.children.indexOf(this) : 0;
    if (this.hasAttribute('data-s')) return box(110 + index * 160, 800, 150, 60);
    if (this.classList.contains('ep')) return box(110 + index * 420, 900, 400, 200);
    return box(0, 0, 100, 100);
  };
  return () => {Node.prototype.getBoundingClientRect = original;};
}

function seasonSetup() {
  const s = setupDetail(), played = [];
  s.A.playSeries = (series, epId) => played.push(String(epId));
  const el = open(s, 'series');
  const flush = () => [...s.timers].filter(([, timer]) => timer.delay === 300).forEach(([id, timer]) => {s.timers.delete(id); timer.fn();});
  const episodes = () => Array.from(s.A.$$('.ep', el), card => card.getAttribute('data-key'));
  const attached = () => el.contains(s.F.cur) && !!s.F.cur.offsetParent;
  return {...s, el, played, flush, episodes, attached};
}

test('Down from a season tab that is still pending shows its episodes before moving into them', () => {
  const restore = seasonGeometry();
  try {
    const s = seasonSetup();
    assert.deepEqual(s.episodes(), ['ep-101', 'ep-102', 'ep-103']);
    s.F.set(s.F.byKey('season-1'));
    s.press('RIGHT');
    assert.equal(s.key(), 'season-2');
    s.press('DOWN');
    assert.equal(s.key(), 'ep-201');
    assert.deepEqual(s.episodes(), ['ep-201', 'ep-202', 'ep-203']);
    s.flush();
    assert.equal(s.key(), 'ep-201');
    assert.ok(s.attached());
    s.press('ENTER');
    assert.deepEqual(s.played, ['201']);
    // Down from the current season's tab is unchanged.
    s.F.set(s.F.byKey('season-2'));
    s.flush();
    s.press('DOWN');
    assert.equal(s.key(), 'ep-201');
    assert.deepEqual(s.episodes(), ['ep-201', 'ep-202', 'ep-203']);
  } finally {restore();}
});

test('a late season change never replaces focused episodes, including after pointer moves', () => {
  const restore = seasonGeometry();
  try {
    const s = seasonSetup();
    s.F.set(s.F.byKey('season-2'));
    s.pointer.hover(s.F.byKey('ep-102'));
    s.flush();
    assert.equal(s.key(), 'ep-102');
    assert.ok(s.attached());
    assert.deepEqual(s.episodes(), ['ep-101', 'ep-102', 'ep-103']);
    assert.equal(s.A.$('.seg .on', s.el).getAttribute('data-s'), '1');
    s.press('ENTER');
    assert.deepEqual(s.played, ['102']);
    // Leaving the tab for something other than the episodes keeps the debounce.
    s.F.set(s.F.byKey('season-2'));
    s.F.set(s.F.byKey('d-play'));
    s.flush();
    assert.deepEqual(s.episodes(), ['ep-201', 'ep-202', 'ep-203']);
    assert.equal(s.key(), 'd-play');
  } finally {restore();}
});

test('Details pass what the listing itself states along with the title and year they show', () => {
  const s = setupDetail(), played = [];
  s.A.playSeries = series => played.push(series);
  s.A.playMovie = movie => played.push(movie);
  s.A.screens.blank = {render() {}};
  s.R.root('blank');
  const own = {title:'Listed name', year:'2020', ext:'mkv', versionImdb:'tt1234567', yearConflict:true};
  for (const type of ['series', 'movie']) {
    s.R.go('detail', {type, id:8, item:Object.assign({id:8, type}, own)});
    s.F.byKey('d-play').onok();
    s.R.back();
  }
  for (const item of played) {
    assert.notEqual(item.title, own.title);
    assert.deepEqual(JSON.parse(JSON.stringify(item.listing)), Object.assign({id:8}, own));
  }
});

test('automatic matching sees catalog cuts and Details conflicts on ordinary movie Play', () => {
  for (const conflict of [false, true]) {
    const {A, R, F} = loadApp({scripts:['discovery', 'movie-ratings']});
    const requests = [];
    class XHR {
      constructor() { requests.push(this); }
      open() {}
      setRequestHeader() {}
      send() {}
    }
    vm.runInNewContext(fs.readFileSync('app/js/external-subtitles.js', 'utf8'), {App:A, XMLHttpRequest:XHR});
    A.externalSubtitle.saveKey('fixture-key');
    A.streamUrl = () => 'fixture-stream';
    A.probe = () => () => {};
    A.api = (params, cb) => cb(null, {info:{name:'Fixture (2020) [4K]', imdb_id:conflict ? 'tt0005678' : 'tt0001234'},
      movie_data:{container_extension:'mkv'}});
    A.screens.blank = {render() {}};
    let item;
    A.screens.player = {render(el, params) { item = params.item; }};
    R.root('blank');
    R.go('detail', {type:'movie', id:8, item:{id:8, title:'Fixture', year:'2020', ext:'mkv', badges:['Extended'], imdbId:'tt0001234'}});
    F.byKey('d-play').onok();
    assert.ok(item);
    assert.equal(item.detailsConflict, undefined); // Ordinary playback keeps its recovery rules.
    let rows;
    A.externalSubtitle.search(item, 'en', null, 0, (err, found) => { assert.ifError(err); rows = found; }, true);
    if (conflict) {
      assert.equal(requests.length, 0);
      assert.deepEqual(Array.from(rows), []);
    } else {
      assert.equal(requests.length, 1);
      const request = requests[0];
      request.status = 200;
      request.responseText = JSON.stringify({data:['Theatrical', 'Extended'].map((release, index) => ({
        attributes:{language:'en', release, feature_details:{title:'Fixture', year:2020, imdb_id:1234}, files:[{file_id:index + 1}]}
      }))});
      request.onload();
      assert.deepEqual(Array.from(rows, row => row.id), [2]);
    }
  }
});

test('Continue Watching retains only verified subtitle evidence across fresh searches and repeated cache reuse', () => {
  for (const scenario of [
    {info:'Fixture Extended', movie:'Fixture', cut:'Extended'},
    {info:'Fixture', movie:'Fixture', badges:['Extended'], cut:'Extended'},
    {info:'Fixture Extended', movie:'Fixture Theatrical'},
    {info:'Fixture Extended', movie:'Fixture', badges:['Theatrical']},
    {info:'Fixture', movie:'Fixture', imdb:'tt0005678'},
    {legacy:true}
  ]) {
    const {A, R, F} = loadApp({scripts:['discovery', 'movie-ratings']});
    const requests = [];
    let detailsCalls = 0, item, rows;
    class XHR {
      constructor() { requests.push(this); }
      open() {}
      setRequestHeader() {}
      send() {}
    }
    const player = fs.readFileSync('app/js/player.js', 'utf8').replace('}(App));',
      'A.testSaveProgress = function (item) { P.item = item; P.v = {duration:600, currentTime:120}; saveProgress(false); }; }(App));');
    vm.runInNewContext(player, {App:A, window:{}});
    vm.runInNewContext(fs.readFileSync('app/js/external-subtitles.js', 'utf8'), {App:A, XMLHttpRequest:XHR});
    A.creds = {type:'xtream', base:'fixture-provider', user:'fixture-user', pass:'fixture-pass'};
    A.store.set('iptv_creds', A.creds);
    A.externalSubtitle.saveKey('fixture-key');
    A.streamUrl = () => 'fixture-stream';
    A.probe = () => () => {};
    A.loadCats = (kind, cb) => cb(null, []);
    A.homeRows = () => [];
    A.api = (params, cb) => {
      detailsCalls++;
      cb(null, {info:{name:scenario.info, imdb_id:scenario.imdb || 'tt0001234'},
        movie_data:{name:scenario.movie, container_extension:'mkv'}});
    };
    A.screens.blank = {render() {}};
    A.screens.player = {render(el, params) { item = params.item; }};
    const listing = {type:'movie', id:8, title:'Fixture', year:'2020', ext:'mkv', imdbId:'tt0001234', badges:scenario.badges};
    const search = () => {
      const before = requests.length;
      A.externalSubtitle.search(item, 'en', null, 0, (err, found) => { assert.ifError(err); rows = found; }, true);
      assert.equal(requests.length - before, scenario.cut ? 1 : 0);
      if (scenario.cut) {
        const request = requests.at(-1);
        request.status = 200;
        request.responseText = JSON.stringify({data:['', 'Extended'].map((release, index) => ({
          attributes:{language:'en', release, feature_details:{title:'Fixture', year:2020, imdb_id:1234}, files:[{file_id:index + 1}]}
        }))});
        request.onload();
      }
      assert.deepEqual(Array.from(rows, row => row.id), scenario.cut ? [2] : []);
    };
    if (scenario.legacy) {
      A.progress.put('m8', {...listing, t:120, dur:600});
    } else {
      R.root('blank');
      R.go('detail', {type:'movie', id:8, item:listing});
      F.byKey('d-play').onok();
      search();
      A.testSaveProgress(item);
    }
    const resume = () => {
      R.root('home');
      F.byKey('cw-m8').onok();
      assert.equal(item.resume, true);
      assert.equal(item.id, 8);
    };
    resume();
    search();
    const provider = A.externalSubtitle;
    if (scenario.cut) provider.saveAutomatic(item, rows[0], 'automatic fixture');
    for (let i = 0; i < 2; i++) {
      A.testSaveProgress(item);
      const saved = A.progress.get('m8');
      assert.equal(saved.subtitleHistory && saved.subtitleHistory.cut, scenario.cut || null);
      assert.equal(saved.listing, undefined);
      assert.equal(saved.subtitleDetailsTitles, undefined);
      resume();
      assert.equal(provider.get(item, true)?.text, scenario.cut ? 'automatic fixture' : undefined);
      if (!scenario.cut) search();
    }
    assert.equal(detailsCalls, scenario.legacy ? 0 : 1);
  }
});

function favoriteSubtitleFixture({series = false, conflict = false, detailCut = true, parentCut = '', alias = false} = {}) {
  const {A, R, F} = loadApp({scripts:['discovery', 'movie-ratings']});
  const requests = [];
  class XHR {
    constructor() { requests.push(this); }
    open() {}
    setRequestHeader() {}
    send() {}
  }
  const player = fs.readFileSync('app/js/player.js', 'utf8')
    .replace('function load(item, activation, alternate) {', 'function load(item) { return A.testLoaded(item);')
    .replace('}(App));', `A.testPlayback = function (params, time, next) {
      P.item = params.item; P.queue = params.queue; P.qi = params.qi;
      P.v = {duration:600, currentTime:time};
      if (next) playQueue(P.qi + 1); else saveProgress(false);
    }; }(App));`);
  vm.runInNewContext(player, {App:A, window:{}});
  vm.runInNewContext(fs.readFileSync('app/js/external-subtitles.js', 'utf8'), {App:A, XMLHttpRequest:XHR});
  const provider = A.externalSubtitle;
  A.creds = {type:'xtream', base:'fixture', user:'first', pass:'fixture'};
  A.store.set('iptv_creds', A.creds);
  provider.saveKey('fixture-key');
  A.streamUrl = () => 'fixture-stream';
  A.probe = () => () => {};
  A.loadCats = (kind, cb) => cb(null, []);
  A.homeRows = () => [];
  A.api = (params, cb) => cb(null, series ? {
    info:{name:'North', imdb_id:'tt0001234'}, episodes:{
      1:[{id:21, episode_num:1, title:parentCut ? 'Pilot Extended' : 'Pilot', container_extension:'mkv', info:{}},
        {id:22, episode_num:2, title:'Finale', container_extension:'mkv', info:{}}]
    }
  } : {
    info:{name:detailCut ? (alias ? 'Nord Extended' : 'North Extended') : 'North', year:'2020', imdb_id:alias ? 'tt0001234' : undefined},
    movie_data:{name:'North | HD', container_extension:'mkv'}
  });
  let playback;
  const type = series ? 'series' : 'movie';
  const listing = {type, id:8, title:parentCut ? `North | ${parentCut}` : series ? 'North' : alias ? 'Nord Extended' : conflict ? 'North Theatrical' : 'North Extended',
    year:'2020', ext:'mkv', imdbId:series || alias ? conflict ? 'tt0004321' : 'tt0001234' : undefined};
  A.screens.blank = {render() {}};
  A.screens.player = {render(el, params) { playback = params; }};
  A.testLoaded = item => { playback = {...playback, item, qi:playback.qi + 1}; };
  const press = key => F.byKey(key).onok();
  function search(source, expected, expectedId = series ? 1 : 2) {
    const before = requests.length;
    let rows;
    provider.search(source, 'en', null, 0, (err, found) => { assert.ifError(err); rows = found; }, true);
    assert.equal(requests.length - before, expected ? 1 : 0);
    if (expected) {
      const request = requests.at(-1);
      request.status = 200;
      const feature = series ? {parent_imdb_id:1234, season_number:1, episode_number:source.epNum} :
        {title:'North', year:2020, imdb_id:alias ? 1234 : undefined};
      request.responseText = JSON.stringify({data:['', 'Extended', 'Theatrical'].map((release, index) => ({
        attributes:{language:'en', release, feature_details:feature, files:[{file_id:index + 1}]}
      }))});
      request.onload();
    }
    assert.deepEqual(Array.from(rows, row => row.id), expected ? [expectedId] : []);
    return rows[0];
  }
  return {A, R, provider, listing, press, search, item:() => playback.item,
    details() { R.root('blank'); R.go('detail', {type, id:8, item:listing}); },
    resume() { R.root('home'); press(series ? 'cw-s8' : 'cw-m8'); },
    playFavorite(screen) { R.root(screen); press('fav-' + type + '8'); press('d-play'); },
    save() { A.testPlayback(playback, 120, false); },
    next() { A.testPlayback(playback, 580, true); },
    seedCache(cut = series ? '' : 'Extended', expectedId) {
      const source = series ? {kind:type, id:21, ext:'mkv', title:'North', seriesId:8, season:1, epNum:1, imdbId:'tt0001234',
        listing:{imdbId:'tt0001234', subtitleCut:cut}} : {kind:type, id:8, ext:'mkv', title:'North', year:'2020', badges:[cut]};
      provider.saveAutomatic(source, search(source, true, expectedId), 'automatic fixture');
    }
  };
}

for (const series of [false, true]) {
  for (const heart of ['Details', 'Continue Watching']) {
    for (const conflict of [true, false]) {
      test(`${heart} favorite keeps ${conflict ? 'conflicting' : 'verified'} ${series ? 'series' : 'movie'} subtitle evidence through My List and resume`, () => {
        const s = favoriteSubtitleFixture({series, conflict});
        s.seedCache();
        s.details();
        if (heart === 'Details') s.press('d-fav');
        s.press('d-play');
        s.search(s.item(), !conflict);
        s.save();
        s.resume();
        s.search(s.item(), !conflict);
        if (heart === 'Continue Watching') {
          s.R.root('home');
          s.press(series ? 'cw-s8-fav' : 'cw-m8-fav');
        }
        for (const screen of ['home', 'mylist']) {
          s.playFavorite(screen);
          assert.equal(s.item().id, series ? 21 : 8);
          assert.equal(s.item().resume, true);
          s.search(s.item(), !conflict);
          assert.equal(s.provider.get(s.item(), true)?.text, conflict ? undefined : 'automatic fixture');
          s.save();
          s.resume();
          s.search(s.item(), !conflict);
          assert.equal(s.provider.get(s.item(), true)?.text, conflict ? undefined : 'automatic fixture');
        }
      });
    }
  }
}

for (const heart of ['Details', 'Continue Watching']) {
  test(`${heart} favorite preserves the series cut independently of the current and next episodes`, () => {
    const s = favoriteSubtitleFixture({series:true, parentCut:'Theatrical'});
    s.seedCache('Extended', 2);
    const blocked = () => {
      assert.equal(s.item().id, 21);
      s.search(s.item(), false);
      assert.equal(s.provider.get(s.item(), true), undefined);
    };
    s.details();
    if (heart === 'Details') s.press('d-fav');
    s.press('d-play');
    blocked();
    s.save();
    if (heart === 'Continue Watching') {
      s.R.root('home');
      s.press('cw-s8-fav');
    }
    s.playFavorite('mylist');
    blocked();
    assert.equal(s.item().subtitleHistory?.parentCut, 'Theatrical');
    s.save();
    assert.equal(s.A.progress.get('s8').subtitleHistory?.parentCut, 'Theatrical');
    s.resume();
    blocked();
    s.next();
    assert.equal(s.item().id, 22);
    assert.equal(s.item().subtitleHistory?.parentCut, 'Theatrical');
    s.provider.saveAutomatic(s.item(), s.search(s.item(), true, 3), 'next fixture');
    s.resume();
    assert.equal(s.item().id, 22);
    s.search(s.item(), true, 3);
    assert.equal(s.provider.get(s.item(), true)?.text, 'next fixture');
    s.playFavorite('mylist');
    assert.equal(s.item().id, 22);
    assert.equal(s.provider.get(s.item(), true)?.text, 'next fixture');
  });

  test(`${heart} favorite preserves both IMDb sources for movie aliases`, () => {
    const s = favoriteSubtitleFixture({alias:true});
    s.details();
    if (heart === 'Details') s.press('d-fav');
    s.press('d-play');
    s.provider.saveAutomatic(s.item(), s.search(s.item(), true), 'alias fixture');
    for (let i = 0; i < 2; i++) {
      s.save();
      s.resume();
      s.search(s.item(), true);
      assert.equal(s.provider.get(s.item(), true)?.text, 'alias fixture');
    }
    if (heart === 'Continue Watching') {
      s.R.root('home');
      s.press('cw-m8-fav');
    }
    s.playFavorite('mylist');
    s.search(s.item(), true);
    assert.equal(s.provider.get(s.item(), true)?.text, 'alias fixture');
    s.save();
    s.resume();
    s.search(s.item(), true);
    assert.equal(s.provider.get(s.item(), true)?.text, 'alias fixture');
    for (const imdb_id of [undefined, 'tt0004321']) {
      s.A.api = (params, cb) => cb(null, {info:{name:'Nord Extended', year:'2020', imdb_id},
        movie_data:{name:'North | HD', container_extension:'mkv'}});
      s.playFavorite('mylist');
      s.search(s.item(), false);
      assert.equal(s.provider.get(s.item(), true), undefined);
    }
  });
}

test('My List retains a verified movie cut when only the original listing names it', () => {
  const s = favoriteSubtitleFixture({detailCut:false});
  s.seedCache();
  s.details();
  s.press('d-fav');
  s.playFavorite('mylist');
  s.search(s.item(), true);
  assert.equal(s.provider.get(s.item(), true)?.text, 'automatic fixture');
  const evidence = s.A.fav.list()[0].subtitleFavorite;
  assert.deepEqual(Object.keys(evidence).sort(), ['cut', 'imdb', 'listedImdb', 'name', 'scope', 'year']);
  assert.equal(evidence.name, 'north');
});

test('My List rejects changed movie Details even if fresh metadata looks complete', () => {
  const s = favoriteSubtitleFixture();
  s.details();
  s.press('d-fav');
  s.A.api = (params, cb) => cb(null, {info:{name:'South Extended', year:'2020'},
    movie_data:{name:'South', container_extension:'mkv'}});
  s.playFavorite('mylist');
  assert.equal(s.item().title, 'South');
  s.search(s.item(), false);
  s.save();
  s.resume();
  s.search(s.item(), false);
});

test('the Home carousel heart retains verified series parent identity', () => {
  const s = favoriteSubtitleFixture({series:true});
  s.seedCache();
  s.A.homeRows = () => [{type:'series', cat:{id:1, name:'Fixture catalog'}}];
  s.A.loadList = (type, id, cb) => cb(null, [{...s.listing, backdrop:'fixture.jpg'}]);
  s.R.root('home');
  s.press('hero-fav');
  s.playFavorite('mylist');
  s.search(s.item(), true);
  assert.equal(s.provider.get(s.item(), true)?.text, 'automatic fixture');
});

for (const legacy of [true, false]) {
  test(`${legacy ? 'legacy' : 'out-of-account'} My List favorites still play and keep manually downloaded subtitles`, () => {
    const s = favoriteSubtitleFixture();
    if (legacy) {
      s.A.store.set(s.A.pk('sahne_fav'), [{type:'movie', id:8, title:'North', year:'2020', badges:['HD']}]);
    } else {
      s.details();
      s.press('d-fav');
      const first = s.A.creds;
      s.A.creds = {...first, user:'second'};
      s.A.store.set('iptv_creds', s.A.creds);
      s.A.resumeAccountChanged(first, s.A.creds);
    }
    s.seedCache();
    s.playFavorite('mylist');
    assert.equal(s.item().id, 8);
    s.search(s.item(), false);
    assert.equal(s.provider.get(s.item(), true), undefined);
    s.provider.save(s.item(), {language:'en', release:'Manual fixture'}, 'manual fixture');
    s.save();
    s.resume();
    assert.equal(s.provider.get(s.item(), true).text, 'manual fixture');
    s.search(s.item(), false);
  });
}

test('series Play carries the parent ID from Details through to the episode', () => {
  const {A, R} = loadApp({scripts:['discovery', 'movie-ratings']});
  let item;
  A.screens.blank = {render() {}};
  A.screens.player = {render(el, params) { item = params.item; }};
  const details = {info:{name:'Fixture Show', imdbID:'tt0001234'}, episodes:{
    1:[{id:21, episode_num:1, title:'Pilot', container_extension:'mkv', info:{imdbID:'tt0005678'}}]
  }};
  R.root('blank');
  A.playSeries({id:5, title:'Fixture Show'}, 21, false, details);
  assert.equal(item.id, 21);
  assert.equal(item.subtitleDetailsImdb, 'tt0001234');
  assert.equal(item.subtitleDetailsConflict, false);
});
