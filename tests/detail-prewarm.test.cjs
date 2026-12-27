const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup({extension='mp4', detailExtension=extension, webOS=true, saved={t:180,dur:1800}, synchronous=null, baseId=7, alternate=null, pickedCopy=false, item=null, details=null, overrides={}} = {}) {
  const calls=[], warms=[], probes=[], infos=[], routes=[], favorites=[], timers=new Map();
  let tick=0, progress=saved, current;
  function node() {
    return {
      children:[],style:{},innerHTML:'',offsetParent:{},classList:{contains(){return false;},add(){},remove(){},toggle(){}},
      appendChild(child){child.parentNode=this;this.children.push(child);return child;},
      removeChild(child){this.children.splice(this.children.indexOf(child),1);child.parentNode=null;},
      contains(){return true;},setAttribute(){},addEventListener(){}
    };
  }
  const el=node(), body=node(), background=node(), meta=node(), buttons=node(), lang=node(), similar=node();
  const loading=node();
  const selectors={'.dbody':body,'.bgimg':background,'.meta':meta,'.dbtns':buttons,'.langbox':lang,'.similar':similar};
  const entry={el,name:'detail'};
  current=entry;
  const App={
    router:{top:()=>current,go:(name,params)=>routes.push({name,params})},focus:{cur:node(),reveal(){}},screens:{},h:node,esc:value=>String(value),extend:Object.assign,
    $(selector,root){if(selector==='.loading')return root.children.find(child=>child.loading);return selectors[selector];},
    fc(el,key,onok){el.key=key;el.onok=onok;return el;},icon:{},img:value=>value,fmtDuration:()=>'120 min',fmtTime:()=>'3:00',
    clean:title=>({title,year:'',badges:[],rating:''}),resBadge:()=>'',
    movieRatings:{fromDetails:()=>({year:'2025'}),enabled:()=>false,detailsConflict:()=>false},
    progress:{get:()=>progress,continueList:()=>[],put(){}},fav:{has:()=>false,toggle(item){favorites.push(item);return true;}},toast(){},
    api(params,cb){calls.push('info');infos.push(cb);},alive:e=>e===current,restoreFocus(){},lazy(){},
    streamUrl:(kind,id,ext)=>kind+'/'+id+'.'+ext,
    resumeMovieSource:item=>alternate||item,
    warmVod(url,seconds,cb){
      calls.push('warm');const warm={url,seconds,cb,cancelled:false};warms.push(warm);
      if(synchronous==='success') cb({status:'tamam',subs:[]});
      if(synchronous==='failure') cb(null);
      if(synchronous==='throw') throw Error('fixture warm error');
      return ()=>{warm.cancelled=true;};
    },
    probe(url,ext,cb){calls.push('probe');const probe={url,ext,cb,cancelled:false};probes.push(probe);return ()=>{probe.cancelled=true;};},
    langBadges:()=>[{text:'English'}]
  };
  Object.assign(App,overrides);
  const originalH=App.h;
  App.h=(tag,cls)=>{const n=originalH();if(cls==='loading')n.loading=true;return n;};
  const source=fs.readFileSync('app/js/screens.js','utf8').split('  // ---------------------------------------------------------------- başlangıç')[0]+'}(App));';
  vm.runInNewContext(source,{App,window:webOS?{webOS:{service:{}}}:{},
    setTimeout(fn,delay){timers.set(++tick,{fn,delay});return tick;},clearTimeout(id){timers.delete(id);},setInterval(){},clearInterval(){}});
  const params={type:'movie',id:7,item:item||{id:baseId,type:'movie',title:'Fixture',ext:extension}};
  if(pickedCopy) params.pickedCopy=true;
  App.screens.detail.render(el,params,entry,false);
  function respond(err=null){infos[0](err,err?null:details||{info:{name:'Fixture'},movie_data:{container_extension:detailExtension}});}
  function flush(){[...timers].filter(([,timer])=>timer.delay===0).forEach(([id,timer])=>{timers.delete(id);timer.fn();});}
  const button=key=>buttons.children.find(child=>child.key===key);
  return {App,entry,calls,warms,probes,infos,lang,routes,favorites,button,respond,flush,setProgress:value=>{progress=value;},leave(){App.cancelTrackPreview();current=null;},remount(){entry.el=node();App.cancelTrackPreview();}};
}

test('movie detail starts the existing warm transfer before the provider info query and badges attach to it', () => {
  const s=setup();
  assert.deepEqual(s.calls,['warm','info']);
  assert.equal(s.warms[0].url,'movie/7.mp4');
  assert.equal(s.warms[0].seconds,180);
  s.respond();
  assert.equal(s.warms.length,1);
  assert.equal(s.probes.length,0);
  assert.match(s.lang.innerHTML,/okunuyor/);
  s.warms[0].cb({status:'tamam',subs:[]});
  assert.match(s.lang.innerHTML,/English/);
  assert.equal(s.warms[0].cancelled,false);
});

test('an early or synchronous warm callback is retained until the movie badge exists', () => {
  for (const synchronous of [null,'success']) {
    const s=setup({synchronous});
    if(!synchronous)s.warms[0].cb({status:'tamam',subs:[]});
    assert.equal(s.lang.innerHTML,'');
    s.respond();
    assert.match(s.lang.innerHTML,/English/);
    assert.equal(s.warms.length,1);
    assert.equal(s.probes.length,0);
    assert.equal(s.warms[0].cancelled,false);
  }
});

test('an early warm failure falls back only after validated movie details and cancels safely', () => {
  for (const synchronous of ['failure','throw']) {
    const s=setup({synchronous});
    assert.equal(s.probes.length,0);
    s.respond();
    assert.equal(s.warms.length,1);
    assert.equal(s.probes.length,1);
    s.probes[0].cb({status:'tamam',subs:[]});
    assert.match(s.lang.innerHTML,/English/);
    s.leave();
    s.flush();
    assert.equal(s.probes[0].cancelled,true);
  }
});

test('extension and validated resume changes replace the mismatched early preparation once', () => {
  const extension=setup({detailExtension:'mkv'});
  extension.respond();
  extension.flush();
  assert.deepEqual(extension.warms.map(job=>job.url),['movie/7.mp4','movie/7.mkv']);
  assert.equal(extension.warms[0].cancelled,true);
  extension.warms[0].cb({status:'tamam',subs:[]});
  assert.match(extension.lang.innerHTML,/okunuyor/);
  extension.warms[1].cb({status:'tamam',subs:[]});
  assert.match(extension.lang.innerHTML,/English/);

  const position=setup();
  position.setProgress({t:1710,dur:1800});
  position.respond();
  position.flush();
  assert.deepEqual(position.warms.map(job=>job.seconds),[180,0]);
  assert.equal(position.warms[0].cancelled,true);
});

test('provider information failure or route replacement cancels the early preparation and ignores late results', () => {
  const failed=setup();
  failed.respond('fixture error');
  failed.flush();
  assert.equal(failed.warms[0].cancelled,true);
  assert.equal(failed.probes.length,0);
  const departed=setup();
  departed.leave();
  departed.flush();
  departed.respond();
  departed.warms[0].cb({status:'tamam',subs:[]});
  assert.equal(departed.warms[0].cancelled,true);
  assert.equal(departed.lang.innerHTML,'');
  assert.equal(departed.warms.length,1);
  const replaced=setup();
  replaced.remount();
  replaced.respond();
  assert.equal(replaced.lang.innerHTML,'');
});

test('unknown extensions, mismatched IDs and non-webOS keep the existing post-details fallback', () => {
  for (const options of [{extension:'avi'},{webOS:false},{baseId:8}]) {
    const s=setup(options);
    assert.deepEqual(s.calls,['info']);
    s.respond();
    assert.equal(s.warms.length,options.baseId ? 1 : 0);
    assert.equal(s.probes.length,options.baseId ? 0 : 1);
  }
});

test('detail warms and scans the accepted alternate source for a valid saved resume',()=>{
 const s=setup({alternate:{id:9,ext:'mp4',title:'Fixture'}});
 assert.deepEqual(s.warms.map(job=>job.url),['movie/9.mp4']);
 s.respond();s.flush();
 assert.deepEqual(s.warms.map(job=>job.url),['movie/9.mp4']);
 s.warms[0].cb({status:'tamam',subs:[]});
 assert.match(s.lang.innerHTML,/English/);
});

test('a copy chosen from a version menu warms, scans and plays itself instead of the remembered alternate',()=>{
 const s=setup({alternate:{id:9,ext:'mp4',title:'Fixture'},pickedCopy:true});
 assert.deepEqual(s.warms.map(job=>job.url),['movie/7.mp4']);
 s.respond();s.flush();
 assert.deepEqual(s.warms.map(job=>job.url),['movie/7.mp4']);
 s.warms[0].cb({status:'tamam',subs:[]});
 assert.match(s.lang.innerHTML,/English/);
 s.button('d-play').onok();
 s.button('d-restart').onok();
 assert.deepEqual(s.routes.map(route=>[route.name,route.params.item.id,route.params.item.resume,route.params.item.pickedCopy]),
  [['player',7,true,true],['player',7,false,true]]);
});

test('Details opened without the menu intent keeps the remembered alternate and plain playback',()=>{
 const s=setup({alternate:{id:9,ext:'mp4',title:'Fixture'}});
 s.respond();s.flush();
 s.button('d-play').onok();
 assert.equal(s.routes[0].params.item.id,7);
 assert.equal('pickedCopy' in s.routes[0].params.item,false);
 assert.deepEqual(s.warms.map(job=>job.url),['movie/9.mp4']);
});

// Real normalization and lookup: core, ratings and discovery share one App.
function catalogApp(records) {
  const context=vm.createContext({window:{},navigator:{},document:{addEventListener(){}},XMLHttpRequest:class {open(){} send(){}},
    localStorage:{getItem(){},setItem(){}}});
  ['core','movie-ratings','discovery'].forEach(file=>vm.runInContext(fs.readFileSync('app/js/'+file+'.js','utf8'),context));
  const App=context.App;
  App.creds={type:'xtream'};App.prefs.audio='en-hi';
  App.loadCats=(type,cb)=>cb(null,[]);
  App.loadList=(type,id,cb)=>cb(null,records.map(App.toItem.movie));
  App.dropCache=()=>{};
  return App;
}

test('contradictory Details for a chosen copy reach the player as a transient flag that blocks only recovery offers',()=>{
 const records=[
  {stream_id:7,name:'Conflict Film 1080p',container_extension:'mp4',category_id:'main',year:'2020',releasedate:'2020-03-01',imdb_id:'tt8888888'},
  {stream_id:8,name:'Conflict Film 720p',container_extension:'mp4',category_id:'main',year:'2020',imdb_id:'tt8888888'}
 ];
 const agreeing={info:{name:'Conflict Film',releasedate:'2020-03-01',imdb_id:'tt8888888'},movie_data:{container_extension:'mp4',imdb_id:'tt8888888'}};
 // The release date and info ID match the listing, so the collapsed Details
 // agree. The title year and the movie_data ID do not.
 const hidden={info:{name:'Conflict Film (2019)',releasedate:'2020-03-01',imdb_id:'tt8888888'},
  movie_data:{container_extension:'mp4',imdb_id:'https://www.imdb.com/title/tt9999999/'}};
 function play(details,fields={}){
  const real=catalogApp(records), listing={...real.toItem.movie(records[0]),...fields};
  const s=setup({pickedCopy:true,item:listing,details,overrides:{clean:real.clean,movieRatings:real.movieRatings,loadList:(type,id,cb)=>cb(null,[])}});
  s.respond();s.flush();
  s.button('d-play').onok();s.button('d-restart').onok();s.button('d-fav').onok();
  const found=[];
  s.routes.forEach(route=>real.findResumeCopies(route.params.item,[],(err,list)=>{assert.ifError(err);found.push(Array.from(list,copy=>copy.id));}));
  return {s,found,collapsed:real.movieRatings.fromDetails(listing,details)};
 }
 const control=play(agreeing);
 assert.deepEqual(control.found,[[8],[8]]);
 assert.equal('detailsConflict' in control.s.routes[0].params.item,false);
 for(const details of [hidden,
  {...agreeing,info:{...agreeing.info,name:'Conflict Film (2019)'}},
  {...agreeing,movie_data:{...agreeing.movie_data,imdb_id:'tt9999999'}},
  {...agreeing,movie_data:{...agreeing.movie_data,name:'Conflict Film | 2021'}}]){
  const {s,found,collapsed}=play(details);
  assert.equal(collapsed.imdbId,'tt8888888');
  // The chosen original still plays, from the saved place and from the start.
  assert.deepEqual(s.routes.map(route=>[route.params.item.id,route.params.item.resume,route.params.item.pickedCopy,route.params.item.detailsConflict]),
   [[7,true,true,true],[7,false,true,true]]);
  assert.deepEqual(found,[[],[]]);
  // Favorites get the Details item, never the playback flag.
  assert.equal('detailsConflict' in s.favorites[0],false);
 }
 // A listing whose own year differs from agreeing Details also offers none.
 assert.deepEqual(play(agreeing,{year:'2021'}).found,[[],[]]);
 // Placeholder IDs name no film and do not conflict.
 assert.deepEqual(play({...agreeing,movie_data:{...agreeing.movie_data,imdb_id:'tt0000000'}}).found,[[8],[8]]);
});

test('an ID-less chosen copy keeps the Details ID from every alias in recovery, so only a matching sibling is offered',()=>{
 const A='tt4444441',B='tt4444442';
 const records=[
  {stream_id:7,name:'Variant Film 1080p',container_extension:'mp4',category_id:'main',year:'2020'},
  {stream_id:8,name:'Variant Film 720p',container_extension:'mp4',category_id:'main',year:'2020',imdb_id:A}
 ];
 const mobile=id=>'https://m.imdb.com/title/'+id+'/?ref_=fixture';
 function play(details){
  const real=catalogApp(records), listing=real.toItem.movie(records[0]);
  assert.equal(real.imdbKey(listing.versionImdb)+real.imdbKey(listing.imdbId),'');
  const s=setup({pickedCopy:true,item:listing,details,overrides:{clean:real.clean,movieRatings:real.movieRatings,loadList:(type,id,cb)=>cb(null,[])}});
  s.respond();s.flush();
  s.button('d-play').onok();s.button('d-restart').onok();s.button('d-fav').onok();
  const found=[];
  s.routes.forEach(route=>real.findResumeCopies(route.params.item,[],(err,list)=>{assert.ifError(err);found.push(Array.from(list,copy=>copy.id));}));
  // The known sibling is grouped with the chosen copy by title and year.
  assert.deepEqual(Array.from(real.discovery.groupVersions(records.map(real.toItem.movie)),group=>Array.from(group.copies,copy=>copy.id)),[[7,8]]);
  return {s,found,collapsed:real.movieRatings.fromDetails(listing,details)};
 }
 const forms=[
  ['info imdbID',id=>({info:{name:'Variant Film',imdbID:id},movie_data:{container_extension:'mp4'}})],
  ['info mobile link',id=>({info:{name:'Variant Film',imdb_id:mobile(id)},movie_data:{container_extension:'mp4'}})],
  ['movie_data imdbID',id=>({info:{name:'Variant Film'},movie_data:{container_extension:'mp4',imdbID:id}})],
  ['movie_data mobile link',id=>({info:{name:'Variant Film'},movie_data:{container_extension:'mp4',imdb:mobile(id)}})]
 ];
 for(const [form,details] of forms){
  // fromDetails reads neither alias, so the collapsed Details item has no ID.
  const same=play(details(A)), other=play(details(B));
  assert.equal(same.collapsed.imdbId,'',form);
  assert.equal(other.collapsed.imdbId,'',form);
  // Matching Details keeps safe recovery; another film offers nothing.
  assert.deepEqual(same.found,[[8],[8]],form);
  assert.deepEqual(other.found,[[],[]],form);
  for(const {s} of [same,other]){
   assert.deepEqual(s.routes.map(route=>[route.params.item.id,route.params.item.pickedCopy,'detailsConflict' in route.params.item,route.params.item.imdbId]),
    [[7,true,false,''],[7,true,false,'']],form);
   // The Details ID reaches only the transient recovery field, never the
   // shown, saved or favorite item.
   assert.equal('versionImdb' in s.favorites[0],false,form);
   assert.equal(s.favorites[0].imdbId,'',form);
  }
  assert.deepEqual(same.s.routes.map(route=>route.params.item.versionImdb),[A,A],form);
  assert.deepEqual(other.s.routes.map(route=>route.params.item.versionImdb),[B,B],form);
 }
 // Generic Details with no ID still recover by title and year, unchanged.
 const generic=play({info:{name:'Variant Film'},movie_data:{container_extension:'mp4'}});
 assert.deepEqual(generic.found,[[8],[8]]);
 assert.equal('versionImdb' in generic.s.routes[0].params.item,false);
 // Two aliases naming different films remain a conflict that offers none.
 const split=play({info:{name:'Variant Film',imdbID:A},movie_data:{container_extension:'mp4',imdb:mobile(B)}});
 assert.deepEqual(split.found,[[],[]]);
 assert.deepEqual(split.s.routes.map(route=>[route.params.item.detailsConflict,'versionImdb' in route.params.item]),[[true,false],[true,false]]);
});

test('Details opened without the menu intent never gains a recovery ID',()=>{
 const records=[{stream_id:7,name:'Variant Film 1080p',container_extension:'mp4',category_id:'main',year:'2020'}];
 const real=catalogApp(records);
 const s=setup({item:real.toItem.movie(records[0]),details:{info:{name:'Variant Film',imdbID:'tt4444442'},movie_data:{container_extension:'mp4'}},
  overrides:{clean:real.clean,movieRatings:real.movieRatings,loadList:(type,id,cb)=>cb(null,[])}});
 s.respond();s.flush();
 s.button('d-play').onok();
 assert.deepEqual(['pickedCopy','detailsConflict','versionImdb'].map(key=>key in s.routes[0].params.item),[false,false,false]);
});

test('Details opened without the menu intent carries subtitle conflict evidence only',()=>{
 const s=setup({details:{info:{name:'Fixture (2019)',year:'2020'},movie_data:{container_extension:'mp4'}},
  overrides:{movieRatings:{fromDetails:()=>({year:'2020'}),enabled:()=>false,detailsConflict:()=>true}}});
 s.respond();s.flush();
 s.button('d-play').onok();
 assert.equal('detailsConflict' in s.routes[0].params.item,false);
 assert.equal(s.routes[0].params.item.subtitleDetailsConflict,true);
});

test('Start over leaves the saved place to the player, so an early exit still resumes there',()=>{
 for(const pickedCopy of [false,true]){
  const saved={t:180,dur:1800}, puts=[], store={m7:saved};
  const s=setup({pickedCopy,overrides:{progress:{get:key=>store[key]||null,continueList:()=>[],put:(key,value)=>{puts.push(key);store[key]=value;}}}});
  s.respond();s.flush();
  s.button('d-restart').onok();
  assert.deepEqual(puts,[]);
  assert.equal(store.m7,saved);
  assert.equal(s.routes.length,1);
  assert.equal(s.routes[0].params.item.resume,false);
  assert.equal('pickedCopy' in s.routes[0].params.item,pickedCopy);
 }
});
