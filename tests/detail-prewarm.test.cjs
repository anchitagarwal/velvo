const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup({extension='mp4', detailExtension=extension, webOS=true, saved={t:180,dur:1800}, synchronous=null, baseId=7, alternate=null} = {}) {
  const calls=[], warms=[], probes=[], infos=[], timers=new Map();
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
    router:{top:()=>current},focus:{cur:node(),reveal(){}},screens:{},h:node,esc:value=>String(value),extend:Object.assign,
    $(selector,root){if(selector==='.loading')return root.children.find(child=>child.loading);return selectors[selector];},
    fc(el,key,onok){el.key=key;el.onok=onok;return el;},icon:{},img:value=>value,fmtDuration:()=>'120 min',fmtTime:()=>'3:00',
    clean:title=>({title,year:'',badges:[],rating:''}),resBadge:()=>'',
    movieRatings:{fromDetails:()=>({year:'2025'}),enabled:()=>false},
    progress:{get:()=>progress,continueList:()=>[],put(){}},fav:{has:()=>false},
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
  const originalH=App.h;
  App.h=(tag,cls)=>{const n=originalH();if(cls==='loading')n.loading=true;return n;};
  const source=fs.readFileSync('app/js/screens.js','utf8').split('  // ---------------------------------------------------------------- başlangıç')[0]+'}(App));';
  vm.runInNewContext(source,{App,window:webOS?{webOS:{service:{}}}:{},
    setTimeout(fn,delay){timers.set(++tick,{fn,delay});return tick;},clearTimeout(id){timers.delete(id);},setInterval(){},clearInterval(){}});
  App.screens.detail.render(el,{type:'movie',id:7,item:{id:baseId,type:'movie',title:'Fixture',ext:extension}},entry,false);
  function respond(err=null){infos[0](err,err?null:{info:{name:'Fixture'},movie_data:{container_extension:detailExtension}});}
  function flush(){[...timers].filter(([,timer])=>timer.delay===0).forEach(([id,timer])=>{timers.delete(id);timer.fn();});}
  return {App,entry,calls,warms,probes,infos,lang,respond,flush,setProgress:value=>{progress=value;},leave(){App.cancelTrackPreview();current=null;},remount(){entry.el=node();App.cancelTrackPreview();}};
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
