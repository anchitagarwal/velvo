const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setupCore() {
  const handlers = {}, values = new Map(), window = {};
  const document = {addEventListener(name, handler) {handlers[name] = handler;}};
  const localStorage = {getItem: key => values.get(key), setItem: (key, value) => values.set(key, value)};
  const context = vm.createContext({window, document, navigator: {}, localStorage, setTimeout() {}, clearTimeout() {}});
  vm.runInContext(fs.readFileSync('app/js/core.js', 'utf8'), context);
  return {App:context.App, context, handlers, window, document};
}

function element(classes, left=0, top=0, width=0, height=0) {
  const active = new Set(classes.split(' ').filter(Boolean)), attrs = {};
  return {
    children: [], style: {}, parentNode: null, displayedX: 0, displayedY: 0,
    classList: {
      contains: c => active.has(c), add: c => active.add(c), remove: c => active.delete(c),
      toggle(c, on) {if (on) active.add(c); else active.delete(c);}
    },
    appendChild(child) {this.children.push(child); child.parentNode = this; return child;},
    contains(child) {return child === this || this.children.some(n => n.contains(child));},
    get offsetParent() {return this.parentNode;},
    get firstElementChild() {return this.children[0];},
    get previousElementSibling() {return this.parentNode.children[this.parentNode.children.indexOf(this) - 1];},
    get nextElementSibling() {return this.parentNode.children[this.parentNode.children.indexOf(this) + 1];},
    getAttribute(name) {return attrs[name];},
    hasAttribute(name) {return name in attrs;},
    setAttribute(name, value) {attrs[name] = value;},
    getBoundingClientRect() {
      // Simulate CSS transitions by letting the displayed offsets lag behind
      // the transform targets assigned by F.reveal on successive key presses.
      let x = left, y = top;
      for (let e = this; e; e = e.parentNode) {x += e.displayedX; y += e.displayedY;}
      return {left:x, top:y, width, height, right:x + width, bottom:y + height};
    }
  };
}

function setupHome({continueWatching=false, heroVisible=true, dotsVisible=true} = {}) {
  const {App, document, handlers} = setupCore();
  const body = document.body = element('');
  const rail = body.appendChild(element('rail-zone'));
  const railHome = rail.appendChild(App.fc(element('ri',24,160,330,72),'rail-home'));
  const railSearch = rail.appendChild(App.fc(element('ri',24,246,330,72),'rail-search'));
  const home = body.appendChild(element('screen'));
  const vs = home.appendChild(element('vs',150,0,1770,1080));
  vs.setAttribute('data-toppad','96');
  const vtrack = vs.appendChild(element('vtrack',150,0,1770,2050));
  const hero = heroVisible ? vtrack.appendChild(App.fc(element('btn',190,460,260,84),'hero-play')) : null;
  if (hero) hero.setAttribute('data-top','1');
  const dots = heroVisible && dotsVisible ? vtrack.appendChild(App.fc(element('dots',190,570,260,40),'hero-dots')) : null;
  if (dots) dots.setAttribute('data-top','1');
  const rows = vtrack.appendChild(element('rows'));
  const rowCards = [], rowTracks = [];
  for (let r = 0; r < 3; r++) {
    const row = rows.appendChild(element('row mem',190,640 + r * 470,1730,470));
    const hs = row.appendChild(element('hs',190,710 + r * 470,1730,400));
    const track = hs.appendChild(element('track',190,710 + r * 470,2124,400));
    rowTracks.push(track);
    rowCards.push(Array.from({length:9}, (_, c) => track.appendChild(App.fc(element('pc',190 + c * 236,710 + r * 470,210,400), `r${r}-c${c}`))));
  }
  let remove;
  if (continueWatching) {
    const card = rowCards[0][0];
    card.classList.remove('pc');
    card.classList.add('lc');
    const image = card.appendChild(element('im',190,710,372,209));
    remove = image.appendChild(App.fc(element('cw-remove',210,725,120,35),'cw-m1-remove'));
    card.onnav = direction => {
      if (direction !== 'up') return false;
      App.focus.set(remove);
      return true;
    };
    remove.onnav = direction => {
      if (direction === 'up') return false;
      App.focus.set(card);
      if (direction !== 'down') App.focus.move(direction);
      return true;
    };
  }
  function descendants(node) {return node.children.flatMap(child => [child, ...descendants(child)]);}
  App.$$ = (selector, root) => {
    if (selector === '.rows .row') return descendants(root).filter(child => child.classList.contains('row'));
    if (selector === '.fc') return descendants(root).filter(child => child.classList.contains('fc'));
    if (selector === '[data-autofocus]') return descendants(root).filter(child => child.hasAttribute('data-autofocus'));
    throw Error(`Unexpected selector ${selector}`);
  };
  App.$ = (selector, root) => {
    if (selector === '#rail') return rail;
    if (selector === '.track > .fc') return App.$$('.fc',root).find(child => child.parentNode.classList.contains('track'));
    throw Error(`Unexpected selector ${selector}`);
  };
  App.router.stack.push({name:'home', rail:true, el:home});
  function press(key) {handlers.keydown({keyCode:App.KEY[key], preventDefault() {}});}
  return {App, hero, dots, remove, rail, railHome, railSearch, rowCards, rowTracks, vtrack, press};
}

test('Down from the carousel dots focuses the first poster row, and Up returns to the dots', () => {
  const {App, dots, rowCards, press, vtrack} = setupHome();
  App.focus.set(dots);
  press('DOWN');
  assert.equal(App.focus.cur, rowCards[0][0]);
  assert.equal(vtrack._off, -70);
  press('UP');
  assert.equal(App.focus.cur.getAttribute('data-key'), 'hero-dots');
  assert.equal(vtrack._off, 0);
});

test('Up from Continue Watching visits Remove before the carousel dots', () => {
  const {App, dots, remove, rowCards, press} = setupHome({continueWatching:true});
  App.focus.set(rowCards[0][0]);
  press('UP');
  assert.equal(App.focus.cur.getAttribute('data-key'), remove.getAttribute('data-key'));
  press('UP');
  assert.equal(App.focus.cur.getAttribute('data-key'), dots.getAttribute('data-key'));
  press('DOWN');
  assert.equal(App.focus.cur, rowCards[0][0]);
});

test('Up from the first row falls back to Play without dots and stays in the row without a hero', () => {
  const withPlay = setupHome({dotsVisible:false});
  withPlay.App.focus.set(withPlay.rowCards[0][0]);
  withPlay.press('UP');
  assert.equal(withPlay.App.focus.cur.getAttribute('data-key'), 'hero-play');

  const withoutHero = setupHome({heroVisible:false});
  withoutHero.App.focus.set(withoutHero.rowCards[0][0]);
  withoutHero.press('UP');
  assert.equal(withoutHero.App.focus.cur.getAttribute('data-key'), 'r0-c0');
});

test('leaving the expanded sidebar restores the original tile after vertical menu movement', () => {
  const {App, rail, railHome, railSearch, rowCards, press} = setupHome();
  App.focus.set(rowCards[1][0]);
  press('LEFT');
  assert.equal(App.focus.cur, railHome);
  assert.equal(rail.classList.contains('open'), true);
  press('DOWN');
  assert.equal(App.focus.cur, railSearch);
  press('RIGHT');
  assert.equal(App.focus.cur, rowCards[1][0]);
  assert.equal(rail.classList.contains('open'), false);
});

test('rapid horizontal key presses stay inside the row during a pending transform', () => {
  const {App, rowCards, rowTracks, railHome, press} = setupHome();
  App.focus.set(rowCards[1][0]);
  for (let c = 1; c < 9; c++) {
    press('RIGHT');
    assert.equal(App.focus.cur, rowCards[1][c]);
  }
  assert.equal(rowTracks[1]._off, -428);
  press('RIGHT');
  assert.equal(App.focus.cur, rowCards[1][8]);
  rowTracks[1].displayedX = -150;
  for (let c = 7; c >= 0; c--) {
    press('LEFT');
    assert.equal(App.focus.cur, rowCards[1][c]);
  }
  assert.equal(rowTracks[1]._off, 0);
  press('LEFT');
  assert.equal(App.focus.cur, railHome);
  press('RIGHT');
  assert.equal(App.focus.cur, rowCards[1][0]);
});

test('rapid vertical moves preserve the last focused card in each row', () => {
  const {App, rowCards, press, vtrack} = setupHome();
  App.focus.set(rowCards[0][4]);
  press('DOWN');
  assert.equal(App.focus.cur, rowCards[1][0]);
  press('RIGHT');
  press('RIGHT');
  press('DOWN');
  assert.equal(App.focus.cur, rowCards[2][0]);
  assert.equal(vtrack._off, -1010);
  vtrack.displayedY = -400;
  press('UP');
  assert.equal(App.focus.cur, rowCards[1][2]);
  press('UP');
  assert.equal(App.focus.cur, rowCards[0][4]);
  press('UP');
  assert.equal(App.focus.cur.getAttribute('data-key'), 'hero-dots');
  press('DOWN');
  assert.equal(App.focus.cur, rowCards[0][4]);
  press('DOWN');
  assert.equal(App.focus.cur, rowCards[1][2]);
  assert.equal(vtrack._off, -540);
});

test('browser and service errors log safe diagnostic context, preserving callback details', () => {
  const {App, context, window} = setupCore();
  const logged = [], results = [], detail = 'synthetic private diagnostic';
  App.log = message => logged.push(message);
  window.onerror(detail, 'file:///app/js/player.js?private-fixture', 27);
  window.onerror(detail, 'https://example.invalid/private-fixture.js', 14);
  window.webOS = context.webOS = {service:{request(service, options) {
    options.onFailure({returnValue:false, errorText:detail});
  }}};
  App.luna('luna://com.webos.media/selectTrack', {}, error => results.push(error));
  window.webOS = null;
  context.PalmServiceBridge = function () {
    this.call = () => this.onservicecallback(JSON.stringify({returnValue:false, errorText:detail}));
  };
  App.luna('luna://com.webos.media/setSubtitleEnable', {}, error => results.push(error));
  assert.deepEqual(logged, ['HATA @player.js:27', 'HATA @script:14', 'luna selectTrack -> hata', 'luna setSubtitleEnable -> hata']);
  assert.deepEqual(results, [detail, detail]);
});
