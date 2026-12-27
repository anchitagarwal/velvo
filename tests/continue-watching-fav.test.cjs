const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Node, loadApp} = require('./fake-dom.cjs');

// Synthetic titles only: no provider data or stream addresses.
function setupHome({saved = []} = {}) {
  // The movie was watched last, so its card comes first whatever the real clock does.
  const clock = {now:1700000000000}, s = loadApp({clock}), A = s.A;
  A.progress.put('s2', {type:'series', hidden:false, id:2, epId:30, season:1, epNum:4, epTitle:'Episode fixture', title:'Series fixture', poster:'fixture-s.jpg', backdrop:'fixture-sw.jpg', t:90, dur:600});
  clock.now += 60000;
  A.progress.put('m1', {type:'movie', hidden:false, id:1, title:'Movie fixture', year:'2024', poster:'fixture-m.jpg', backdrop:'fixture-mw.jpg', ext:'mp4', t:130, dur:500});
  saved.forEach(item => A.fav.toggle(item));
  const series = {type:'series', id:2, title:'Series fixture', poster:'fixture-s.jpg', backdrop:'fixture-sw.jpg', added:1};
  A.loadCats = (type, cb) => cb(null, []);
  A.homeRows = () => [{type:'series', cat:{id:'c1', name:'Series row'}, keepOrder:true}];
  A.loadList = (type, id, cb) => cb(null, [series]);
  const played = [];
  A.playMovie = (item, resume) => played.push({kind:'movie', id:item.id, resume});
  A.playSeries = (item, epId) => played.push({kind:'series', id:item.id, epId});
  s.R.root('home');
  const el = () => s.R.top().el;
  const rows = () => Array.from(s.A.$$('.rows .row', el()), row => row.classList.contains('lrow') ? 'continue' : row.classList.contains('fav-row') ? 'mylist' : 'other');
  const myList = () => {
    const row = s.A.$('.fav-row', el());
    return row ? Array.from(s.A.$$('.pc', row), card => card.getAttribute('data-key')) : null;
  };
  const savedList = () => Array.from(A.fav.list(), f => `${f.type}:${f.id}`);
  return {...s, played, el, rows, myList, savedList};
}

test('the Continue Watching heart sits beside Remove with remote navigation between both actions', () => {
  const s = setupHome();
  assert.equal(s.key(), 'hero-play');
  s.F.set(s.F.byKey('cw-m1'));
  const actions = s.A.parentWith(s.F.byKey('cw-m1-fav'), 'cw-actions');
  assert.equal(actions.parentNode.classList.contains('im'), true);
  assert.deepEqual(actions.children.map(n => n.getAttribute('data-key')), ['cw-m1-remove', 'cw-m1-fav']);
  s.press('UP');
  assert.equal(s.key(), 'cw-m1-remove');
  s.press('RIGHT');
  assert.equal(s.key(), 'cw-m1-fav');
  assert.equal(s.A.parentWith(actions, 'lc').classList.contains('actions-open'), true);
  assert.equal(s.F.cur.getAttribute('aria-label'), 'Add to My List');
  s.press('LEFT');
  assert.equal(s.key(), 'cw-m1-remove');
  assert.equal(s.A.parentWith(actions, 'lc').classList.contains('actions-open'), true);
  s.press('RIGHT');
  s.press('DOWN');
  assert.equal(s.key(), 'cw-m1');
  assert.equal(s.A.parentWith(actions, 'lc').classList.contains('actions-open'), false);
  s.press('UP');
  s.press('RIGHT');
  s.press('BACK');
  assert.equal(s.key(), 'cw-m1');
  assert.equal(s.R.stack.length, 1);
  s.press('UP');
  s.press('UP');
  assert.equal(s.key(), 'hero-dots');
  s.F.set(s.F.byKey('cw-m1'));
  s.press('ENTER');
  assert.deepEqual(s.played, [{kind:'movie', id:1, resume:true}]);
});

test('Right from the heart and Left from Remove continue through the row as before', () => {
  const s = setupHome();
  const cards = Array.from(s.A.$$('.lc', s.el()), card => card.getAttribute('data-key'));
  s.F.set(s.F.byKey(cards[0] + '-fav'));
  s.press('RIGHT');
  assert.equal(s.key(), cards[1]);
  s.F.set(s.F.byKey(cards[1] + '-remove'));
  s.press('LEFT');
  assert.equal(s.key(), cards[0]);
});

test('saving from Continue Watching stores the original title and updates My List and the carousel in place', () => {
  const s = setupHome();
  assert.deepEqual(s.rows(), ['continue', 'other']);
  assert.equal(s.F.byKey('hero-fav').classList.contains('on'), false);

  s.F.set(s.F.byKey('cw-m1-fav'));
  s.press('ENTER');
  assert.deepEqual(s.savedList(), ['movie:1']);
  assert.deepEqual(JSON.parse(JSON.stringify(s.A.fav.list()[0])),
    {type:'movie', id:1, title:'Movie fixture', poster:'fixture-m.jpg', year:'2024', badges:[]});
  assert.equal(s.key(), 'cw-m1-fav');
  assert.equal(s.F.cur.classList.contains('on'), true);
  assert.equal(s.F.cur.getAttribute('aria-label'), 'Remove from My List');
  assert.deepEqual(s.rows(), ['continue', 'mylist', 'other']);
  assert.deepEqual(s.myList(), ['fav-movie1']);
  const movieCard = s.F.byKey('fav-movie1');

  // The series heart saves the series, not the episode in progress.
  s.F.set(s.F.byKey('cw-s2-fav'));
  s.press('ENTER');
  assert.deepEqual(s.savedList(), ['series:2', 'movie:1']);
  assert.deepEqual(s.myList(), ['fav-series2', 'fav-movie1']);
  assert.equal(s.F.byKey('hero-fav').classList.contains('on'), true);
  assert.equal(s.F.byKey('fav-movie1'), movieCard);
  assert.equal(s.A.$$('.rows .row', s.el()).length, 3);

  // My List keeps its remembered tile while hearts change it.
  s.F.set(movieCard);
  s.F.set(s.F.byKey('cw-s2-fav'));
  s.press('ENTER');
  assert.deepEqual(s.savedList(), ['movie:1']);
  assert.equal(s.F.byKey('hero-fav').classList.contains('on'), false);
  assert.deepEqual(s.myList(), ['fav-movie1']);
  s.press('DOWN');
  assert.equal(s.key(), 'cw-s2');
  s.press('DOWN');
  assert.equal(s.F.cur, movieCard);

  s.F.set(s.F.byKey('cw-m1-fav'));
  s.press('ENTER');
  assert.deepEqual(s.savedList(), []);
  assert.deepEqual(s.rows(), ['continue', 'other']);
  assert.equal(s.key(), 'cw-m1-fav');
});

test('hearts reflect the saved state, follow carousel changes and survive Remove', () => {
  const s = setupHome({saved:[{type:'series', id:2, title:'Series fixture'}]});
  assert.equal(s.F.byKey('cw-s2-fav').classList.contains('on'), true);
  assert.equal(s.F.byKey('cw-m1-fav').classList.contains('on'), false);
  assert.deepEqual(s.myList(), ['fav-series2']);
  s.F.set(s.F.byKey('hero-fav'));
  s.press('ENTER');
  assert.deepEqual(s.savedList(), []);
  s.F.set(s.F.byKey('cw-s2'));
  assert.equal(s.F.byKey('cw-s2-fav').classList.contains('on'), false);

  s.F.set(s.F.byKey('cw-m1-remove'));
  s.press('ENTER');
  assert.equal(s.F.byKey('cw-m1'), null);
  assert.equal(s.key(), 'cw-s2');
  s.press('UP');
  s.press('RIGHT');
  assert.equal(s.key(), 'cw-s2-fav');
  s.press('ENTER');
  assert.deepEqual(s.savedList(), ['series:2']);
  assert.deepEqual(s.myList(), ['fav-series2']);
  assert.equal(s.F.byKey('hero-fav').classList.contains('on'), true);
  assert.equal(s.A.progress.get('m1').t, 130);
});

test('pointer hover and click use the same heart', () => {
  const s = setupHome();
  const heart = s.F.byKey('cw-m1-fav'), actions = s.A.parentWith(heart, 'cw-actions');
  s.pointer.hover(s.F.byKey('cw-m1'));
  assert.equal(s.key(), 'cw-m1');
  s.pointer.hover(heart.children[0]);
  assert.equal(s.key(), 'cw-m1-fav');
  assert.equal(s.A.parentWith(actions, 'lc').classList.contains('actions-open'), true);
  s.pointer.click(heart.children[0]);
  assert.deepEqual(s.savedList(), ['movie:1']);
  assert.equal(heart.classList.contains('on'), true);
  assert.deepEqual(s.myList(), ['fav-movie1']);
  assert.deepEqual(s.played, []);
});

// A scrolled Continue Watching row with real geometry. The track's displayed
// position follows its transform; cards are 372px wide every 398px.
function scrolledRow(cardCount = 12) {
  const {A} = loadApp();
  const row = new Node('div'), hs = row.appendChild(new Node('div')), track = hs.appendChild(new Node('div'));
  row.className = 'row mem lrow';
  hs.className = 'hs';
  track.className = 'track';
  const rect = (left, top, width, height) => ({left, top, right:left + width, bottom:top + height, width, height});
  hs.getBoundingClientRect = () => rect(190, 149, 1730, 283);
  track.getBoundingClientRect = () => rect(190 + (track._off || 0), 149, cardCount * 398, 283);
  const cards = Array.from({length:cardCount}, (_, i) => {
    const card = track.appendChild(new Node('div')), im = card.appendChild(new Node('div'));
    const actions = im.appendChild(new Node('span'));
    card.className = 'lc fc';
    im.className = 'im';
    actions.className = 'cw-actions';
    const remove = actions.appendChild(new Node('span')), heart = actions.appendChild(new Node('span'));
    remove.className = 'cw-remove fc';
    heart.className = 'cw-fav fc';
    card.getBoundingClientRect = () => rect(track.getBoundingClientRect().left + i * 398, 149, 372, 283);
    // Hidden until the card or one of its actions has focus.
    const shown = (left, width) => () => card.classList.contains('actions-open') ? rect(card.getBoundingClientRect().left + left, 163, width, 48) : rect(0, 0, 0, 0);
    remove.getBoundingClientRect = shown(14, 137);
    heart.getBoundingClientRect = shown(161, 48);
    return {card, actions, remove, heart};
  });
  return {A, row, track, cards};
}

test('hidden Continue Watching actions scroll by their card and keep the row offset stable', () => {
  const {A, row, track, cards} = scrolledRow();
  const last = cards.at(-1);
  A.focus.reveal(last.card);
  assert.equal(track._off, -3080);
  assert.equal(last.card.getBoundingClientRect().right, 1860);
  // Focus moves to the actions before their wrapper opens, so the first
  // reveal sees empty rectangles at the screen origin.
  for (const target of [last.remove, last.heart, last.remove, last.heart]) {
    A.focus.reveal(target);
    assert.equal(track._off, -3080);
    assert.equal(row._last, last.card);
    last.card.classList.add('actions-open');
    assert.ok(target.getBoundingClientRect().right <= 1860);
    last.card.classList.remove('actions-open');
  }
});

test('an action on a partly hidden card scrolls the whole card into view', () => {
  const {A, track, cards} = scrolledRow();
  track._off = -2700;
  const last = cards.at(-1);
  assert.equal(last.card.getBoundingClientRect().right, 2240);
  A.focus.reveal(last.heart);
  assert.equal(track._off, -3080);
  track._off = -3500;
  const earlier = cards[2];
  A.focus.reveal(earlier.remove);
  assert.equal(earlier.card.getBoundingClientRect().left, 190);
  assert.equal(track._off, -796);
});

test('a focused action keeps its card at the focused scale without a second focus ring', () => {
  const css = require('node:fs').readFileSync('app/css/app.css', 'utf8');
  const rule = selector => (new RegExp('^' + selector.replace(/\./g, '\\.') + ' \\{([^}]*)\\}', 'm').exec(css) || [])[1] || '';
  const scale = /transform: scale\(1\.05\)/;
  assert.match(rule('.lc.focus .im'), scale);
  assert.match(rule('.lc.actions-open .im'), scale);
  assert.doesNotMatch(rule('.lc.actions-open .im'), /box-shadow/);
  assert.match(css, /\.lc\.focus \.cw-actions, \.lc\.actions-open \.cw-actions \{ display: block; \}/);
});

test('the card marker is set only while one of its actions has focus', () => {
  const s = setupHome();
  const card = s.F.byKey('cw-m1'), heart = s.F.byKey('cw-m1-fav'), remove = s.F.byKey('cw-m1-remove');
  const other = s.F.byKey('cw-s2');
  const focused = () => s.A.$$('.focus', s.el()).map(n => n.getAttribute('data-key'));
  const marked = () => s.A.$$('.actions-open', s.el()).map(n => n.getAttribute('data-key'));
  // Pointer: hover the card, then the heart on the same card, then click.
  s.pointer.hover(card);
  s.pointer.hover(heart.children[0]);
  assert.deepEqual(Array.from(focused()), ['cw-m1-fav']);
  assert.deepEqual(Array.from(marked()), ['cw-m1']);
  s.pointer.click(heart.children[0]);
  assert.deepEqual(s.played, []);
  assert.deepEqual(Array.from(marked()), ['cw-m1']);
  // Moving between the actions keeps the marker; leaving clears it.
  s.press('LEFT');
  assert.deepEqual(Array.from(focused()), ['cw-m1-remove']);
  assert.deepEqual(Array.from(marked()), ['cw-m1']);
  s.press('DOWN');
  assert.deepEqual(Array.from(focused()), ['cw-m1']);
  assert.deepEqual(Array.from(marked()), []);
  for (const leave of [() => s.press('BACK'), () => s.pointer.hover(other), () => s.press('UP')]) {
    s.F.set(heart);
    assert.deepEqual(Array.from(marked()), ['cw-m1']);
    leave();
    assert.deepEqual(Array.from(marked()), []);
    assert.equal(s.A.$$('.focus', s.el()).length, 1);
  }
  assert.equal(s.key(), 'hero-dots');
  s.F.set(remove);
  s.press('RIGHT');
  s.press('RIGHT');
  assert.equal(s.key(), 'cw-s2');
  assert.deepEqual(Array.from(marked()), []);
});

// My List geometry: the row starts at x=190 and its 210px posters repeat
// every 236px from the track origin, which follows the track offset.
function myListGeometry() {
  const original = Node.prototype.getBoundingClientRect;
  const box = (left, width) => ({left, top:500, width, height:300, right:left + width, bottom:800});
  const inMyList = node => {for (let n = node; n; n = n.parentNode) if (n.classList.contains('fav-row')) return true; return false;};
  Node.prototype.getBoundingClientRect = function () {
    if (!inMyList(this)) return original.call(this);
    if (this.classList.contains('hs')) return box(190, 1730);
    if (this.classList.contains('track')) return box(190 + (this._off || 0), this.children.length * 236);
    if (this.classList.contains('pc')) return box(this.parentNode.getBoundingClientRect().left + this.parentNode.children.indexOf(this) * 236, 210);
    return original.call(this);
  };
  return () => {Node.prototype.getBoundingClientRect = original;};
}

const extraTitles = count => Array.from({length:count}, (_, i) => ({type:'movie', id:100 + i, title:'Saved fixture ' + i}));

test('removing titles from a scrolled My List keeps the remaining cards on screen', () => {
  const restore = myListGeometry();
  try {
    const s = setupHome({saved:[...extraTitles(8), {type:'movie', id:1, title:'Movie fixture'}, {type:'series', id:2, title:'Series fixture'}]});
    const track = s.A.$('.fav-row .track', s.el()), row = s.A.$('.fav-row', s.el());
    const cards = () => Array.from(s.A.$$('.pc', track));
    assert.equal(cards().length, 10);
    // Scroll to the last saved title, then return to Continue Watching.
    const lastCard = cards().at(-1);
    s.F.set(lastCard);
    assert.equal(track._off, -664);
    const vertical = s.A.$('.vtrack', s.el())._off;
    s.F.set(s.F.byKey('cw-m1-fav'));
    s.press('ENTER');
    // Nine cards still overflow: the row only moves back by the freed space.
    assert.equal(track._off, -428);
    assert.equal(track.style.transform, 'translateX(-428px)');
    assert.equal(cards().at(-1).getBoundingClientRect().right, 1860);
    s.F.set(s.F.byKey('cw-s2-fav'));
    s.press('ENTER');
    assert.equal(track._off, -192);
    assert.equal(cards().at(-1).getBoundingClientRect().right, 1860);
    // Focus, row memory and the vertical position are untouched.
    assert.equal(s.key(), 'cw-s2-fav');
    assert.equal(row._last, lastCard);
    assert.equal(s.A.$('.vtrack', s.el())._off, vertical);
    s.press('DOWN');
    s.press('DOWN');
    assert.equal(s.F.cur, lastCard);
  } finally {restore();}
});

test('a My List that fits after removal returns to its start and an unscrolled row is left alone', () => {
  const restore = myListGeometry();
  try {
    const s = setupHome({saved:[{type:'movie', id:1, title:'Movie fixture'}, ...extraTitles(8)]});
    const track = s.A.$('.fav-row .track', s.el());
    s.F.set(s.A.$$('.pc', track).at(-1));
    assert.equal(track._off, -428);
    // Seven titles leave elsewhere; the series heart then adds and removes
    // its title, and each change rebuilds the row from the stored list.
    for (const item of extraTitles(7)) s.A.fav.toggle(item);
    s.F.set(s.F.byKey('cw-s2-fav'));
    s.press('ENTER');
    s.press('ENTER');
    assert.deepEqual(s.myList(), ['fav-movie107', 'fav-movie1']);
    assert.equal(track._off, 0);
    assert.equal(track.style.transform, 'translateX(0px)');
    const only = s.A.$('.pc', track).getBoundingClientRect();
    assert.ok(only.left >= 190 && only.right <= 1860);

    const fresh = setupHome({saved:extraTitles(3)});
    const unscrolled = fresh.A.$('.fav-row .track', fresh.el());
    fresh.F.set(fresh.F.byKey('cw-m1-fav'));
    fresh.press('ENTER');
    assert.equal(unscrolled._off, undefined);
    assert.equal(unscrolled.style.transform, undefined);
  } finally {restore();}
});
