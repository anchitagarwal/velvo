const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Node {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attrs = {};
    this.style = {};
    this.classes = new Set();
    this.text = '';
    this.handlers = {};
    this.classList = {
      contains: c => this.classes.has(c), add: c => this.classes.add(c), remove: c => this.classes.delete(c),
      toggle: (c, on = !this.classes.has(c)) => on ? this.classes.add(c) : this.classes.delete(c)
    };
  }
  set className(value) {this.classes = new Set(value.split(/\s+/).filter(Boolean));}
  get className() {return [...this.classes].join(' ');}
  get offsetParent() {return this.parentNode && !this.classes.has('hidden') ? this.parentNode : null;}
  get firstElementChild() {return this.children[0];}
  get previousElementSibling() {return this.parentNode.children[this.parentNode.children.indexOf(this) - 1];}
  get nextElementSibling() {return this.parentNode.children[this.parentNode.children.indexOf(this) + 1];}
  appendChild(n) {this.children.push(n); n.parentNode = this; return n;}
  removeChild(n) {this.children.splice(this.children.indexOf(n), 1); n.parentNode = null;}
  contains(n) {return n === this || this.children.some(child => child.contains(n));}
  setAttribute(key, value) {if (key === 'class') this.className = String(value); else this.attrs[key] = String(value);}
  getAttribute(key) {return this.attrs[key];}
  hasAttribute(key) {return key in this.attrs;}
  addEventListener(name, fn) {this.handlers[name] = fn;}
  getBoundingClientRect() {return {left:0, top:0, right:100, bottom:100, width:100, height:100};}
  get textContent() {return this.text + this.children.map(child => child.textContent).join('');}
  set textContent(value) {this.innerHTML = ''; this.text = String(value);}
  set innerHTML(html) {
    this.children.forEach(child => {child.parentNode = null;});
    this.children = [];
    this.text = '';
    const stack = [this];
    for (const token of html.match(/<[^>]+>|[^<]+/g) || []) {
      const parent = stack.at(-1);
      if (token.startsWith('</')) {stack.pop(); continue;}
      const tag = /^<(\w+)/.exec(token);
      if (!tag) {parent.text += token; continue;}
      const n = parent.appendChild(new Node(tag[1]));
      for (const match of token.matchAll(/([\w-]+)="([^"]*)"/g)) n.setAttribute(match[1], match[2]);
      if (!/\/>$/.test(token) && !/^(img|input|br|hr)$/i.test(tag[1])) stack.push(n);
    }
  }
  descendants() {return this.children.flatMap(child => [child, ...child.descendants()]);}
  matches(selector) {
    if (selector.includes(' > ')) {
      const [parent, child] = selector.split(' > ');
      return this.matches(child) && this.parentNode && this.parentNode.matches(parent);
    }
    if (selector.includes(' ')) {
      const [parent, child] = selector.split(' ');
      if (!this.matches(child)) return false;
      for (let n = this.parentNode; n; n = n.parentNode) if (n.matches(parent)) return true;
      return false;
    }
    if (selector.startsWith('.')) return this.classes.has(selector.slice(1));
    if (selector.startsWith('#')) return this.attrs.id === selector.slice(1);
    if (selector.startsWith('[')) return this.hasAttribute(selector.slice(1, -1));
    return this.tagName.toLowerCase() === selector;
  }
  querySelectorAll(selector) {return this.descendants().filter(node => node.matches(selector));}
  querySelector(selector) {return this.querySelectorAll(selector)[0] || null;}
}

function setup({deferred=false, count=61, genreNames=['Action','Comedy']} = {}) {
  const body = new Node('body'), rail = body.appendChild(new Node('div')), host = body.appendChild(new Node('div'));
  rail.setAttribute('id','rail');
  rail.className = 'rail-zone';
  host.setAttribute('id','screens');
  const document = {body, createElement: tag => new Node(tag), addEventListener() {},
    querySelector: selector => body.querySelector(selector), querySelectorAll: selector => body.querySelectorAll(selector)};
  const store = new Map(), timers = new Map();
  let timerId = 0;
  const context = vm.createContext({window:{}, navigator:{}, document,
    localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)},
    setTimeout(fn,delay) {timers.set(++timerId,{fn,delay}); return timerId;}, clearTimeout(id) {timers.delete(id);},
    setInterval() {}, clearInterval() {}});
  vm.runInContext(fs.readFileSync('app/js/core.js','utf8'),context);
  const A = context.App, F = A.focus, R = A.router;
  ['profiles','home','movies','series','search'].forEach(key => {
    const node = A.fc(A.h('div','ri'),'rail-' + key,()=>R.root(key));
    node.setAttribute('data-go',key);
    rail.appendChild(node);
  });
  const catalog = {};
  for (const type of ['movie','series']) {
    const items = Array.from({length:count},(_,id)=>({type,id,title:`Sample ${id}`,poster:`fixture-${id}.jpg`,year:'2025',rating:'8.1'}));
    if (type === 'series') items[0].backdrop = 'fixture-landscape.jpg';
    catalog[type] = {items,latest:items.slice(0,3),picks:items.slice(0,30),trending:type === 'movie',
      genres:genreNames.map((name,i)=>({name,items:i ? items.slice(0,3) : items}))};
  }
  const pending=[], detailRequests=[];
  A.discovery = {load(type,cb) {if (deferred) pending.push({type,cb}); else cb(null,catalog[type]);}};
  A.movieRatings = {enabled:()=>false};
  A.streamUrl = () => '';
  A.loadCats = (type,cb) => cb(null,[{id:'one',name:'Provider list'},{id:'two',name:'Another category'}]);
  A.loadList = (type,id,cb) => cb(null,catalog[type].items.slice(0,4));
  A.api = (params,cb) => detailRequests.push({params,cb});
  const source = fs.readFileSync('app/js/screens.js','utf8').split('  // ---------------------------------------------------------------- başlangıç')[0] + '}(App));';
  vm.runInContext(source,context);
  A.screens.detail = {render(el,p) {el.appendChild(A.fc(A.h('span','btn'),'test-detail'));}};
  function flush(delay) {
    [...timers].filter(([,timer])=>timer.delay===delay).forEach(([id,timer])=>{timers.delete(id);timer.fn();});
  }
  return {A,F,R,rail,catalog,pending,detailRequests,flush,
    key:()=>F.cur && F.cur.getAttribute('data-key'), press:dir=>F.move(dir), ok:()=>F.cur.onok(),
    resolve() {const next=pending.shift();next.cb(null,catalog[next.type]);},
    el:()=>R.top().el};
}

test('Movies and Series feature the ordered latest titles with category actions and dot navigation', () => {
  const s = setup();
  for (const [route,type] of [['movies','movie'],['series','series']]) {
    s.R.root(route);
    assert.equal(s.key(),'hero-info');
    assert.equal(s.F.byKey('rail-' + route).classList.contains('on'),true);
    assert.equal(s.A.$('.discovery-title',s.el()).textContent,'Sample 0');
    assert.equal(s.A.$('.discovery-image',s.el()).getAttribute('src'),type === 'movie' ? 'fixture-0.jpg' : 'fixture-landscape.jpg');
    s.press('right');
    assert.equal(s.key(),'hero-categories');
    s.press('right');
    assert.equal(s.A.$('.discovery-title',s.el()).textContent,'Sample 0');
    s.press('down');
    assert.equal(s.key(),'hero-dots');
    s.press('left');
    assert.equal(s.A.$('.discovery-title',s.el()).textContent,'Sample 2');
    s.press('right');
    assert.equal(s.A.$('.discovery-title',s.el()).textContent,'Sample 0');
    s.press('up');
    assert.equal(s.key(),'hero-categories');
    s.ok();
    assert.equal(s.R.top().name,type + '-categories');
    assert.equal(s.key(),'cat-one');
    s.press('left');
    assert.equal(s.key(),'rail-' + route);
    s.press('right');
    assert.equal(s.key(),'cat-one');
    s.F.set(s.F.byKey('g2'));
    s.ok();
    assert.equal(s.R.top().params.id,2);
    s.R.back();
    assert.equal(s.key(),'g2');
    s.R.back();
    assert.equal(s.key(),'hero-categories');
    s.press('left');
    s.press('left');
    assert.equal(s.key(),'rail-' + route);
    s.press('right');
    assert.equal(s.key(),'hero-info');
    s.ok();
    assert.equal(s.R.top().params.item.type,type);
    assert.equal(s.R.top().params.item.id,0);
    s.R.back();
    assert.equal(s.key(),'hero-info');
  }
});

test('genre cards open ordered, progressively accessible results and restore the selected tile on Back', () => {
  const s=setup();
  s.R.root('movies');
  assert.equal(s.A.$('.t-row',s.A.$('.discovery-picks',s.el())).textContent,'Trend filmler');
  s.press('down');
  s.press('down');
  assert.equal(s.key(),'pick-0');
  s.press('up');
  assert.equal(s.key(),'hero-dots');
  s.press('down');
  assert.equal(s.key(),'pick-0');
  s.press('down');
  assert.equal(s.key(),'genre-Action');
  s.press('left');
  assert.equal(s.key(),'rail-movies');
  s.press('right');
  assert.equal(s.key(),'genre-Action');
  s.ok();
  assert.equal(s.R.top().name,'movie-genres');
  assert.equal(s.key(),'genre-item-0');
  assert.deepEqual(Array.from(s.A.$$('.pc',s.el()),card=>card.getAttribute('data-key')),
    Array.from({length:48},(_,id)=>'genre-item-' + id));
  s.press('left');
  assert.equal(s.key(),'rail-movies');
  s.press('right');
  assert.equal(s.key(),'genre-item-0');
  assert.equal(s.F.byKey('genre-item-47').getAttribute('data-key'),'genre-item-47');
  assert.equal(s.F.byKey('genre-item-48'),null);
  s.F.set(s.F.byKey('genre-more'));
  s.ok();
  assert.equal(s.key(),'genre-item-48');
  assert.equal(s.F.byKey('genre-item-60').getAttribute('data-key'),'genre-item-60');
  assert.equal(s.F.byKey('genre-more'),null);
  s.ok();
  assert.equal(s.R.top().params.id,48);
  s.R.back();
  assert.equal(s.key(),'genre-item-48');
  s.R.back();
  assert.equal(s.key(),'genre-Action');
  s.R.root('series');
  assert.equal(s.A.$('.t-row',s.A.$('.discovery-picks',s.el())).textContent,'Son çıkanlardan seçkiler');
});

test('Categories is available before discovery loads and later results do not steal focus', () => {
  const s=setup({deferred:true});
  s.R.root('movies');
  s.flush(0);
  assert.equal(s.key(),'hero-categories');
  s.press('left');
  assert.equal(s.key(),'rail-movies');
  s.resolve();
  assert.equal(s.key(),'rail-movies');
  s.press('right');
  assert.equal(s.key(),'hero-categories');
  s.ok();
  assert.equal(s.R.top().name,'movie-categories');
  s.R.back();
  assert.equal(s.pending.length,0);
  assert.equal(s.key(),'hero-categories');
});

test('a genre opened through Show More keeps its loaded pages and focus on Back despite a new catalog ranking', () => {
  const s=setup({count:110});
  s.R.root('movies');
  s.F.set(s.F.byKey('genre-Action'));
  s.ok();
  s.F.set(s.F.byKey('genre-more'));
  s.ok();
  s.F.set(s.F.byKey('genre-item-95'));
  s.ok();
  const catalog=s.catalog.movie, reordered=catalog.items.slice().reverse();
  s.catalog.movie={...catalog,picks:reordered.slice(0,30),genres:[{name:'Action',items:reordered}]};
  s.R.back();
  assert.equal(s.key(),'genre-item-95');
  assert.deepEqual(Array.from(s.A.$$('.pc',s.el()),card=>card.getAttribute('data-key')),Array.from({length:96},(_,id)=>'genre-item-'+id));
  s.F.set(s.F.byKey('genre-more'));
  s.ok();
  assert.equal(s.key(),'genre-item-96');
  assert.equal(s.A.$$('.pc',s.el()).length,110);
  s.R.back();
  assert.equal(s.key(),'genre-Action');
  assert.ok(s.F.byKey('pick-0'));
  s.R.root('movies');
  assert.ok(s.F.byKey('pick-109'));
  assert.equal(s.F.byKey('pick-0'),null);
  s.F.set(s.F.byKey('genre-Action'));
  s.ok();
  assert.equal(s.key(),'genre-item-109');
});

test('an untouched cold landing focuses Details as soon as the catalog is available', () => {
  const s=setup({deferred:true});
  s.R.root('movies');
  s.flush(0);
  assert.equal(s.key(),'hero-categories');
  s.resolve();
  assert.equal(s.key(),'hero-info');
});

test('movie feature detail requests are limited to the focused slide, with stale responses kept off the current artwork', () => {
  const s=setup();
  s.R.root('movies');
  s.flush(500);
  assert.equal(s.detailRequests.length,1);
  assert.equal(s.detailRequests[0].params.vod_id,0);
  s.press('down');
  s.press('right');
  s.detailRequests[0].cb(null,{info:{backdrop_path:['fixture-wide.jpg'],plot:'Synthetic plot'}});
  assert.equal(s.A.$('.discovery-title',s.el()).textContent,'Sample 1');
  assert.equal(s.A.$('.discovery-image',s.el()).getAttribute('src'),'fixture-1.jpg');
  s.press('left');
  assert.equal(s.A.$('.discovery-image',s.el()).getAttribute('src'),'fixture-wide.jpg');
  s.A.$('.discovery-image',s.el()).onerror();
  assert.equal(s.A.$('.discovery-image',s.el()).getAttribute('src'),'fixture-0.jpg');
  s.A.$('.discovery-image',s.el()).onerror();
  assert.equal(s.A.$('.discovery-art',s.el()).classList.contains('art-empty'),true);
  s.flush(500);
  assert.equal(s.detailRequests.length,1);
});

test('compact genre card opens a series genre from Search and restores its key', () => {
  const s=setup();
  s.A.screens.search = {rail:true,render(el) {
    el.appendChild(s.A.discoveryUI.genreCard('series',s.catalog.series.genres[0],'search-genre-series-Action',true));
  }};
  s.R.root('search');
  assert.equal(s.key(),'search-genre-series-Action');
  assert.equal(s.F.cur.classList.contains('compact'),true);
  s.ok();
  assert.equal(s.R.top().name,'series-genres');
  s.R.back();
  assert.equal(s.key(),'search-genre-series-Action');
});

test('Right at the end of a genre row starts the next row at its first tile and stops on the final partial row', () => {
  const s=setup({genreNames:['Action','Comedy','Drama','Horror','Sci-Fi','Western']});
  for (const route of ['movies','series']) {
    s.R.root(route);
    const rows=s.A.$$('.genre-row',s.el());
    assert.deepEqual(Array.from(rows,row=>Array.from(s.A.$$('.fc',row),card=>card.getAttribute('data-key'))),
      [['genre-Action','genre-Comedy','genre-Drama','genre-Horror'],['genre-Sci-Fi','genre-Western']]);
    // Remember the last tile of the second row, then return to the first row.
    s.F.set(s.F.byKey('genre-Western'));
    s.press('up');
    assert.equal(s.key(),'genre-Action');
    s.press('right');
    assert.equal(s.key(),'genre-Comedy');
    s.press('right');
    s.press('right');
    assert.equal(s.key(),'genre-Horror');
    s.press('right');
    assert.equal(s.key(),'genre-Sci-Fi');
    s.press('right');
    assert.equal(s.key(),'genre-Western');
    s.press('right');
    assert.equal(s.key(),'genre-Western');
    s.press('left');
    s.press('left');
    assert.equal(s.key(),'rail-' + route);
    s.press('right');
    assert.equal(s.key(),'genre-Sci-Fi');
    // Vertical movement still restores the remembered tile.
    s.F.set(s.F.byKey('genre-Drama'));
    s.press('down');
    assert.equal(s.key(),'genre-Sci-Fi');
    s.press('up');
    assert.equal(s.key(),'genre-Drama');
    s.F.set(s.F.byKey('genre-Horror'));
    s.ok();
    assert.equal(s.R.top().name,(route === 'movies' ? 'movie' : 'series') + '-genres');
    s.R.back();
    assert.equal(s.key(),'genre-Horror');
  }
});

test('a single genre row, the trending row and compact Search genres keep their normal Right behavior', () => {
  const s=setup({genreNames:['Action','Comedy','Drama','Horror']});
  s.R.root('movies');
  s.F.set(s.F.byKey('genre-Horror'));
  s.press('right');
  assert.equal(s.key(),'genre-Horror');
  s.F.set(s.F.byKey('pick-29'));
  s.press('right');
  assert.equal(s.key(),'pick-29');
  assert.equal(s.F.byKey('pick-29').onnav,undefined);
  s.A.screens.search = {rail:true,render(el) {
    el.appendChild(s.A.discoveryUI.genreCard('movie',s.catalog.movie.genres[0],'search-genre-movie-Action',true));
  }};
  s.R.root('search');
  assert.equal(s.key(),'search-genre-movie-Action');
  assert.equal(s.F.cur.onnav,undefined);
});

test('the sidebar, Movies page and genre results report their timing points to the page trace', () => {
  const s = setup({deferred:true});
  const events = [];
  s.A.discovery.activate = type => events.push(['activate', type]);
  s.A.discovery.trace = (type, fields) => {
    const name = fields && fields.genre ? 'genre' : 'landing';
    events.push([name, type, {...fields}]);
    return {catalog:timing => events.push([name + ':catalog', timing && {...timing}]), rows:() => events.push([name + ':rows']),
      grouped:timing => events.push([name + ':grouped', {...timing}]), close:() => events.push([name + ':close'])};
  };
  s.A.discovery.genreVersions = (catalog, items, type, timing) => {
    timing.indexMs = 7; timing.groupMs = 9;
    return items.map(item => ({item, copies:[item]}));
  };
  s.A.refreshRail();
  s.F.set(s.F.byKey('rail-movies'));
  s.ok();
  assert.deepEqual(events.splice(0), [['activate', 'movie'], ['landing', 'movie', {restored:0}]]);
  const {cb} = s.pending.shift();
  cb(null, s.catalog.movie, {coldLoad:1, rankMs:3});
  assert.deepEqual(events.splice(0), [['landing:catalog', {coldLoad:1, rankMs:3}], ['landing:rows']]);
  s.F.set(s.F.byKey('genre-Action'));
  s.ok();
  assert.deepEqual(events.splice(0, 2), [['landing:close'], ['genre', 'movie', {genre:1, restored:0}]]);
  s.pending.shift().cb(null, s.catalog.movie, {cachedLoad:1});
  // The catalog is stamped before grouping, which is reported apart from rendering.
  assert.deepEqual(events.splice(0), [['genre:catalog', {cachedLoad:1}],
    ['genre:grouped', {versionIndexMs:7, groupMs:9, genreEntries:61, cards:61}], ['genre:rows']]);
  s.R.back();
  assert.deepEqual(events.splice(0), [['genre:close'], ['landing', 'movie', {restored:1}], ['landing:catalog', undefined], ['landing:rows']]);
  // Series from the sidebar.
  s.F.set(s.F.byKey('rail-series'));
  s.ok();
  assert.deepEqual(events.splice(0, 3), [['activate', 'series'], ['landing:close'], ['landing', 'series', {restored:0}]]);
});
