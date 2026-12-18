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
    loadList(type,cat,cb){cb(null,[]);}, dropCache(){},
    discovery:{load(type,cb){cb(null,{items:[],genres:[]});}, matchGenres(){return [];}}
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

test('genre and title search shows available catalogs before slow series/live results without replacing focused tiles', () => {
  function node(tag='', cls='', html='') {
    const classes=new Set(cls.split(' ').filter(Boolean)), attrs={};
    let markup=html;
    return {
      children:[], parentNode:null, style:{}, value:'',
      classList:{contains:c=>classes.has(c),add:c=>classes.add(c),remove:c=>classes.delete(c)},
      appendChild(child){child.parentNode=this;this.children.push(child);return child;},
      removeChild(child){this.children.splice(this.children.indexOf(child),1);child.parentNode=null;},
      set innerHTML(value){markup=value;this.children=[];},get innerHTML(){return markup;},
      getAttribute:k=>attrs[k],setAttribute(k,v){attrs[k]=v;},
      addEventListener(){}, focus(){},select(){},blur(){}
    };
  }
  const elements={};
  ['.search-display','.search-native','.keys','.results','.search-voice'].forEach(s=>elements[s]=node());
  const root=node(), action={name:'Action',items:[]}, opened=[];
  const movie={items:[{type:'movie',id:1,title:'Action Feature',searchName:'action feature',year:'2025'}],genres:[action]};
  let seriesDone, liveDone, restored=0;
  function descendants(el){return el.children.flatMap(child=>[child,...descendants(child)]);}
  const App={
    router:{},focus:{byKey:key=>descendants(elements['.results']).find(el=>el.getAttribute('data-key')===key)},screens:{},cats:{},lang:'en',
    t:x=>x,esc:x=>String(x),img:()=>'',icon:{},streamUrl:()=>'', movieRatings:{enabled:()=>false},
    $:(selector,parent)=>parent===root ? elements[selector] : descendants(parent).find(el=>el.classList.contains(selector.slice(1))),
    h:node,fc(el,key,onok){el.setAttribute('data-key',key);el.onok=onok;return el;},norm:s=>s.toLowerCase(),alive:()=>true,lazy(){},
    restoreFocus(){restored++;},loadCats(type,cb){cb(null,[]);},loadList(type,id,cb){liveDone=cb;},dropCache(){},
    discovery:{load(type,cb){if(type==='movie')cb(null,movie);else seriesDone=cb;},matchGenres(cat){return cat?cat.genres:[];}}
  };
  const source=fs.readFileSync('app/js/screens.js','utf8').split('  // ---------------------------------------------------------------- başlangıç')[0]+'}(App));';
  vm.runInNewContext(source,{App,setTimeout:()=>0,clearTimeout});
  App.discoveryUI={genreCard(type,genre,key,compact){assert.equal(compact,true);return App.fc(node('div','genre-card'),key,()=>opened.push([type,genre.name]));}};
  const entry={el:root,state:{q:'action'},focusKey:'r-genre-movie-Action'};
  App.screens.search.render(root,{},entry,true);
  const movieGenre=App.focus.byKey('r-genre-movie-Action');
  assert.ok(movieGenre);
  assert.ok(App.focus.byKey('r-movie1'));
  assert.equal(restored,1);
  assert.ok(seriesDone);
  assert.equal(liveDone,undefined);
  movieGenre.onok();
  assert.deepEqual(opened,[['movie','Action']]);
  seriesDone(null,{items:[],genres:[action]});
  assert.equal(App.focus.byKey('r-genre-movie-Action'),movieGenre);
  assert.ok(App.focus.byKey('r-genre-series-Action'));
  assert.equal(restored,1);
  liveDone(null,[{type:'live',id:2,title:'Action Channel'}]);
  assert.ok(App.focus.byKey('r-live2'));
  assert.equal(App.focus.byKey('r-genre-movie-Action'),movieGenre);
});
