const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup(count = 3) {
  function node(classes = '') {
    const active = new Set(classes.split(' ').filter(Boolean)), attrs = {}, handlers = {};
    return {
      children: [], style: {}, handlers,
      classList: {
        contains: c => active.has(c), add: c => active.add(c), remove: c => active.delete(c)
      },
      appendChild(child) {this.children.push(child); return child;},
      setAttribute(key, value) {attrs[key] = value;},
      getAttribute(key) {return attrs[key];},
      addEventListener(name, fn) {handlers[name] = fn;},
      set innerHTML(html) {
        this.children = [];
        if (html.includes('class="hero-info"')) {
          this.appendChild(node('bgimg'));
          const track = this.appendChild(node('vtrack'));
          const hero = track.appendChild(node('hero-space'));
          hero.appendChild(node('hero-info'));
          track.appendChild(node('rows'));
        } else if (html.includes('class="hbtns"')) {
          this.appendChild(node('hbtns'));
        } else if (html.includes('class="im"')) {
          this.appendChild(node('im'));
        }
      }
    };
  }
  function descendants(el) {
    return el.children.flatMap(child => [child, ...descendants(child)]);
  }
  const screen = node(), entry = {el: screen}, timers = new Map();
  let interval, sequence = 0;
  const F = {
    cur: null,
    byKey(key) {return descendants(screen).find(el => el.getAttribute('data-key') === key);},
    set(el) {
      if (this.cur) this.cur.classList.remove('focus');
      this.cur = el;
      el.classList.add('focus');
      if (el.onfocusx) el.onfocusx();
    }
  };
  const App = {
    router: {}, focus: F, screens: {}, prefs: {homeRows: [{type:'series', id:1}]},
    cats: {series:[{id:1,name:'Example category'}],movie:[]},
    h(tag, classes, html) {const el = node(classes); if (html) el.innerHTML = html; return el;},
    $(selector, root = screen) {
      return descendants(root).find(el => el.classList.contains(selector.slice(1)));
    },
    esc: value => String(value), img: value => value, icon: {},
    fav: {list: () => [], has: () => false}, progress: {continueList: () => []},
    movieRatings: {enabled: () => false}, streamUrl: () => null,
    alive: () => true, lazy() {}, restoreFocus() {},
    loadCats(type, cb) {cb();},
    loadList(type, id, cb) {
      cb(null, Array.from({length:count}, (_, i) => ({
        type:'series', id:i, title:'Sample ' + i, backdrop:'image-' + i
      })));
    },
    fc(el, key, onok) {el.setAttribute('data-key',key); el.onok = onok; return el;}
  };
  const source = fs.readFileSync('app/js/screens.js', 'utf8').split('  // ---------------------------------------------------------------- başlangıç')[0] + '}(App));';
  vm.runInNewContext(source, {
    App,
    setTimeout(fn, delay) {const id = ++sequence; timers.set(id,{fn,delay}); return id;},
    clearTimeout(id) {timers.delete(id);},
    setInterval(fn) {interval = fn; return 1;},
    clearInterval() {}
  });
  App.screens.home.render(screen, {}, entry);
  return {
    F, App, activeIndex: () => F.byKey('hero-dots').children.findIndex(dot => dot.classList.contains('on')),
    press: dir => F.cur.onnav(dir), tick: () => interval(),
    flushBackground() {
      const pending = [...timers.entries()].filter(([, timer]) => timer.delay === 250);
      pending.forEach(([id, timer]) => {timers.delete(id); timer.fn();});
      return pending.length;
    },
    background: () => App.$('.bgimg').style.backgroundImage
  };
}

test('hero buttons lead to the single carousel control and remember the previous action', () => {
  const {F, press, activeIndex} = setup();
  assert.equal(F.cur, F.byKey('hero-play'));
  assert.equal(press('left'), false);
  press('right');
  assert.equal(F.cur, F.byKey('hero-info'));
  const index = activeIndex();
  press('right');
  assert.equal(F.cur, F.byKey('hero-fav'));
  assert.equal(press('right'), true);
  assert.equal(F.cur, F.byKey('hero-fav'));
  assert.equal(activeIndex(), index);
  for (const key of ['hero-play','hero-info','hero-fav']) {
    F.set(F.byKey(key));
    assert.equal(press('down'), true);
    assert.equal(F.cur, F.byKey('hero-dots'));
    assert.equal(press('right'), true);
    assert.equal(F.cur, F.byKey('hero-dots'));
    assert.equal(press('up'), true);
    assert.equal(F.cur, F.byKey(key));
  }
  press('down');
  assert.equal(press('down'), false);
});

test('carousel wraps, supports pointer selection, and pauses auto-rotation while focused', () => {
  const {F, press, activeIndex, tick, flushBackground, background} = setup();
  press('down');
  assert.equal(activeIndex(), 0);
  press('left');
  assert.equal(activeIndex(), 2);
  press('right');
  assert.equal(activeIndex(), 0);
  tick();
  assert.equal(activeIndex(), 0);
  let stopped = false;
  F.byKey('hero-dots').children[1].handlers.click({stopPropagation() {stopped = true;}});
  assert.equal(stopped, true);
  assert.equal(activeIndex(), 1);
  assert.equal(F.cur, F.byKey('hero-dots'));
  assert.equal(flushBackground(), 1);
  const selected = background();
  press('left');
  assert.equal(flushBackground(), 1);
  assert.notEqual(background(), selected);
});

test('a one-slide carousel leaves arrow selection and focus intact', () => {
  const {F, press, activeIndex} = setup(1);
  press('down');
  assert.equal(press('left'), true);
  assert.equal(press('right'), true);
  assert.equal(activeIndex(), 0);
  assert.equal(F.cur, F.byKey('hero-dots'));
});
