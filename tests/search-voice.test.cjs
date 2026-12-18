const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('native keyboard text can reach Search after the keyboard closes', () => {
  let active;
  function node() {
    const handlers = {};
    const classes = new Set();
    return {
      children: [], value: '', innerHTML: '',
      classList: {add(c) {classes.add(c);}, remove(c) {classes.delete(c);}},
      appendChild(child) {this.children.push(child);},
      setAttribute() {},
      addEventListener(name, fn) {handlers[name] = fn;},
      emit(name) {if (handlers[name]) handlers[name]({});},
      focus() {active = this;},
      select() {},
      blur() {active = null; this.emit('blur');}
    };
  }
  const elements = {};
  ['.search-display','.search-native','.keys','.results','.search-voice'].forEach(s => elements[s]=node());
  const App = {
    router:{}, focus:{}, screens:{}, cats:{}, lang:'en', t:x=>x, esc:x=>x,
    $: (selector,parent) => selector==='.key' ? parent.children[0] : elements[selector],
    h: node, fc(el,key,onok) {el.onok=onok;return el;},
    norm:s=>s.toLowerCase(), alive:()=>true, lazy(){}, loadCats(type,cb){cb();},
    loadList(type,cat,cb){cb(null,[]);}, dropCache(){}
  };
  const source=fs.readFileSync('app/js/screens.js','utf8').split('  // ---------------------------------------------------------------- başlangıç')[0]+'}(App));';
  vm.runInNewContext(source,{App,setTimeout:()=>0,clearTimeout});
  const el=node(), entry={el};
  App.screens.search.render(el,{},entry);
  elements['.search-voice'].children[0].onok();
  const input=elements['.search-native'];
  assert.equal(active,input);
  input.blur();
  input.value='Sample Adventure';
  input.emit('input');
  assert.equal(entry.state.q,'Sample Adventure');
});
