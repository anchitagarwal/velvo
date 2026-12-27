const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {Node, loadApp} = require('./fake-dom.cjs');

// Synthetic details only: no provider data or stream addresses.
const longText = 'Synthetic words '.repeat(60);

function setupDetail({type = 'movie', ratings = false} = {}) {
  const s = loadApp(), A = s.A, probes = [];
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
        cast:longText, director:'Synthetic Director', genre:'Drama, Mystery', duration_secs:5400, rating:'7.1'},
        movie_data:{container_extension:'mp4', category_id:'c1'}});
    } else {
      cb(null, {info:{name:'Synthetic series', plot:longText, cast:longText, genre:'Drama'},
        episodes:{1:[1, 2, 3].map(n => ({id:String(100 + n), episode_num:n, title:'Episode ' + n, container_extension:'mp4', info:{}})),
          2:[1, 2, 3].map(n => ({id:String(200 + n), episode_num:n, title:'Episode ' + n, container_extension:'mp4', info:{}}))}});
    }
  };
  const reveals = [], events = [], reveal = s.F.reveal;
  s.F.reveal = el => {reveals.push(el.getAttribute('data-key')); events.push('reveal ' + el.getAttribute('data-key')); reveal(el);};
  // Stand-in for the i18n tree walk: record which part was translated and
  // whether its text was already in place at that moment.
  A.translateTree = root => events.push('translate ' + (root.classList.contains('dbody') ? 'body' : root.classList.contains('langbox') ? 'langbox:' + root.textContent : 'other'));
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
