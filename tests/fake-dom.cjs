// Minimal DOM used by the screen tests. Layout is not simulated: every
// element reports the same rectangle unless a test supplies its own.
const fs = require('node:fs');
const vm = require('node:vm');

// Listeners by event name. handlers[name](event) calls every one of them.
function events(target) {
  const listeners = {};
  target.handlers = {};
  target.addEventListener = (name, fn) => {
    const list = listeners[name] || (listeners[name] = []);
    if (!list.includes(fn)) list.push(fn);
    target.handlers[name] = event => list.slice().forEach(listener => listener.call(target, event));
  };
  target.removeEventListener = (name, fn) => {
    const list = listeners[name] || [];
    if (list.includes(fn)) list.splice(list.indexOf(fn), 1);
  };
  return target;
}
let page = {activeElement:null}; // the document of the last app loaded

class Node {
  constructor(tag) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attrs = {};
    this.style = {};
    this.classes = new Set();
    this.textNodes = [];
    events(this);
    this.classList = {
      contains: c => this.classes.has(c), add: c => this.classes.add(c), remove: c => this.classes.delete(c),
      toggle: (c, on = !this.classes.has(c)) => on ? this.classes.add(c) : this.classes.delete(c)
    };
  }
  set className(value) {this.classes = new Set(value.split(/\s+/).filter(Boolean));}
  get className() {return [...this.classes].join(' ');}
  get offsetParent() {return this.parentNode && !this.classes.has('hidden') ? this.parentNode : null;}
  get firstElementChild() {return this.children[0];}
  get firstChild() {return this.children[0] || null;}
  get nextSibling() {return this.parentNode && this.parentNode.children[this.parentNode.children.indexOf(this) + 1] || null;}
  get previousElementSibling() {return this.parentNode.children[this.parentNode.children.indexOf(this) - 1];}
  get nextElementSibling() {return this.parentNode.children[this.parentNode.children.indexOf(this) + 1];}
  appendChild(n) {if (n.parentNode) n.parentNode.removeChild(n); this.children.push(n); n.parentNode = this; return n;}
  insertBefore(n, ref) {
    if (!ref) return this.appendChild(n);
    if (n.parentNode) n.parentNode.removeChild(n);
    this.children.splice(this.children.indexOf(ref), 0, n);
    n.parentNode = this;
    return n;
  }
  replaceChild(n, old) {this.insertBefore(n, old); return this.removeChild(old);}
  removeChild(n) {this.children.splice(this.children.indexOf(n), 1); n.parentNode = null; return n;}
  contains(n) {return n === this || this.children.some(child => child.contains(n));}
  setAttribute(key, value) {if (key === 'class') this.className = String(value); else this.attrs[key] = String(value);}
  getAttribute(key) {return key in this.attrs ? this.attrs[key] : null;}
  hasAttribute(key) {return key in this.attrs;}
  dispatch(name, event = {}) {if (this.handlers[name]) this.handlers[name]({target:this, preventDefault() {}, ...event});}
  focus() {
    if (page.activeElement === this) return;
    if (page.activeElement && page.activeElement.blur) page.activeElement.blur();
    page.activeElement = this;
    this.dispatch('focus');
  }
  blur() {
    if (page.activeElement !== this) return;
    page.activeElement = page.body;
    this.dispatch('blur');
  }
  getBoundingClientRect() {return {left:0, top:0, right:100, bottom:100, width:100, height:100};}
  appendText(value) {this.textNodes.push({nodeType:3, nodeValue:String(value), parentNode:this});}
  get textContent() {return [...this.textNodes.map(node => node.nodeValue), ...this.children.map(child => child.textContent)].join('');}
  set textContent(value) {this.innerHTML = ''; this.appendText(value);}
  get innerHTML() {return this.rawHTML || '';}
  set innerHTML(html) {
    this.rawHTML = html;
    this.children.forEach(child => {child.parentNode = null;});
    this.children = [];
    this.textNodes = [];
    const stack = [this];
    for (const token of html.match(/<[^>]+>|[^<]+/g) || []) {
      const parent = stack.at(-1);
      if (token.startsWith('</')) {stack.pop(); continue;}
      const tag = /^<(\w+)/.exec(token);
      if (!tag) {parent.appendText(token); continue;}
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
    if (selector.startsWith('.')) return selector.slice(1).split('.').every(name => this.classes.has(name));
    if (selector.startsWith('#')) return this.attrs.id === selector.slice(1);
    if (selector.startsWith('[')) {
      const [name, value] = selector.slice(1, -1).split('=');
      return value === undefined ? this.hasAttribute(name) : this.getAttribute(name) === value.replace(/^"|"$/g, '');
    }
    return this.tagName.toLowerCase() === selector;
  }
  querySelectorAll(selector) {return this.descendants().filter(node => node.matches(selector));}
  querySelector(selector) {return this.querySelectorAll(selector)[0] || null;}
}

// Load core.js and the screen definitions with an empty rail and screen host.
// scripts: other app files to run before the screens, such as 'discovery'.
// globals: extra or replaced globals. patch(name, source): the source to run
// for one of scripts, for a consumer not in the app yet. clock: {now} in milliseconds, for a
// manual Date.now that also stamps timers and intervals with when they run.
function loadApp({scripts = [], globals = {}, clock = null, patch = (name, source) => source} = {}) {
  const body = new Node('body'), rail = body.appendChild(new Node('div')), host = body.appendChild(new Node('div'));
  rail.setAttribute('id', 'rail');
  rail.className = 'rail-zone';
  host.setAttribute('id', 'screens');
  body.appendChild(new Node('div')).setAttribute('id', 'toast');
  const document = page = {body, activeElement:body, documentElement:new Node('html'), createElement: tag => new Node(tag),
    createTreeWalker(root) {
      const text = [root, ...root.descendants()].flatMap(node => node.textNodes);
      return {nextNode: () => text.shift() || null};
    },
    querySelector: selector => body.querySelector(selector), querySelectorAll: selector => body.querySelectorAll(selector)};
  const {handlers} = events(document);
  const store = new Map(), timers = new Map();
  let timerId = 0;
  const now = () => clock ? clock.now : 0;
  const context = vm.createContext({window: {}, navigator: {}, document, NodeFilter:{SHOW_TEXT:4},
    localStorage: {getItem: k => store.get(k), setItem: (k, v) => store.set(k, v)},
    setTimeout(fn, delay) {timers.set(++timerId, {fn, delay, at:now() + (delay || 0)}); return timerId;}, clearTimeout(id) {timers.delete(id);},
    setInterval(fn, delay) {if (!clock) return; timers.set(++timerId, {fn, delay, at:now() + delay, every:delay}); return timerId;},
    clearInterval(id) {if (clock) timers.delete(id);},
    ...(clock ? {Date:class extends Date {constructor(...args) {super(...(args.length ? args : [clock.now]));} static now() {return clock.now;}}} : {}),
    ...globals});
  vm.runInContext(fs.readFileSync('app/js/core.js', 'utf8'), context);
  const A = context.App;
  ['profiles', 'home', 'movies', 'series', 'search'].forEach(key => {
    const node = A.fc(A.h('div', 'ri'), 'rail-' + key, () => A.router.root(key));
    node.setAttribute('data-go', key);
    rail.appendChild(node);
  });
  scripts.forEach(name => vm.runInContext(patch(name, fs.readFileSync('app/js/' + name + '.js', 'utf8')), context));
  if (!A.movieRatings) A.movieRatings = {enabled: () => false};
  A.streamUrl = () => '';
  const source = fs.readFileSync('app/js/screens.js', 'utf8').split('  // ---------------------------------------------------------------- başlangıç')[0] + '}(App));';
  vm.runInContext(source, context);
  function press(name) {handlers.keydown({keyCode: A.KEY[name], preventDefault() {}});}
  const pointer = {hover: target => handlers.mouseover({target}), click: target => handlers.click({target})};
  // Moves the manual clock, running timers in order.
  function wait(ms) {
    const end = clock.now + ms;
    for (;;) {
      const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [id, timer] = due;
      clock.now = Math.max(clock.now, timer.at);
      if (timer.every) timer.at += timer.every; else timers.delete(id);
      timer.fn();
    }
    clock.now = end;
  }
  return {document, handlers, context, wait, A, F: A.focus, R: A.router, body, rail, store, timers, press, pointer,
    key: () => A.focus.cur && A.focus.cur.getAttribute('data-key')};
}

module.exports = {Node, loadApp};
