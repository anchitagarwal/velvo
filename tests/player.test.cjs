const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const vm=require('node:vm');
function setup(){
 const calls=[],toasts=[];const App={screens:{},log(){},toast(s){toasts.push(s);},luna(uri,params,cb){calls.push({method:uri.split('/').pop(),params,cb});},prefs:{subSize:2,subColor:2,subPos:0}};
 let code=fs.readFileSync('app/js/player.js','utf8').replace('}(App));','App.__test={selectSub:selectSub,P:P,applyPrefs:applyPrefs,pickAudio:pickAudio};\n}(App));');
 vm.runInNewContext(code,{App,window:{},Uint8Array,XMLHttpRequest:function(){throw Error('unexpected request');},setTimeout,clearTimeout});
 const P=App.__test.P;P.v={mediaId:'first'};P.subSel=-1;
 return {App,P,calls,toasts,select:App.__test.selectSub};
}
test('does not claim success until selectTrack acknowledges selection',()=>{const s=setup();s.select(0);assert.equal(s.P.subSel,-1);s.calls[0].cb(null,{});assert.equal(s.P.subSel,-1);s.calls[1].cb(null,{});assert.equal(s.P.subSel,0);});
test('failed selectTrack retains previous selection and reports failure',()=>{const s=setup();s.P.subSel=2;s.select(0);s.calls[0].cb(null,{});s.calls[1].cb('failed',{});assert.equal(s.P.subSel,2);assert.ok(s.toasts.length);});
test('stale enable callbacks cannot select a track in a new video',()=>{const s=setup();s.select(0);s.P.v={mediaId:'second'};s.calls[0].cb(null,{});assert.equal(s.calls.length,1);});
test('latest selection wins when enable callbacks arrive out of order',()=>{const s=setup();s.select(0);s.select(1);s.calls[0].cb(null,{});assert.equal(s.calls.length,2);s.calls[1].cb(null,{});s.calls[2].cb(null,{});assert.equal(s.P.subSel,1);});
test('does not treat a per-file native failure as permanent TV incompatibility',()=>{const s=setup();s.select(0);s.calls[0].cb('failed',{});assert.equal(!!s.App.subUnsupported,false);});
function probeSetup(bytes){
 let reads=0,mp4=0;class XHR{open(){}overrideMimeType(){}abort(){}send(){reads++;this.status=200;this.responseText=String.fromCharCode(...bytes);this.onload();}}
 const App={screens:{},log(){},probeMP4(url,cb){mp4++;cb({status:'tamam',audio:[],subs:[{lang:'eng'}]});}};
 vm.runInNewContext(fs.readFileSync('app/js/player.js','utf8'),{App,window:{},Uint8Array,XMLHttpRequest:XHR});
 return {App,get reads(){return reads;},get mp4(){return mp4;}};
}
test('sniffs MP4 even when provider extension is mkv and caches successful result',()=>{const s=probeSetup([0,0,0,16,102,116,121,112,...Array(24).fill(0)]);let r;s.App.probe('example','mkv',x=>r=x);assert.equal(r.subs.length,1);assert.equal(s.mp4,1);s.App.probe('example','mkv',()=>{});assert.equal(s.reads,1);});
test('sniffs MKV despite provider MP4 extension',()=>{
 const el=(id,data)=>[...id,128+data.length,...data];const sub=el([0xae],[...el([0x83],[17]),...el([0x86],Array.from(Buffer.from('S_TEXT/UTF8')))]);
 const b=[0x1a,0x45,0xdf,0xa3,0x80,...el([0x18,0x53,0x80,0x67],el([0x16,0x54,0xae,0x6b],sub))];
 const s=probeSetup(b);let r;s.App.probe('mkv','mp4',x=>r=x);assert.equal(r.status,'tamam');assert.equal(r.subs[0].codec,'S_TEXT/UTF8');assert.equal(s.mp4,0);
});

test('automatic preferences announce subtitles only after successful acknowledgement',()=>{const s=setup();s.P.probe={subs:[{lang:'eng'}],audio:[]};s.P.item={kind:'movie'};s.P.v.readyState=4;s.App.prefs.sub='en';s.App.__test.applyPrefs();assert.equal(s.toasts.length,0);s.calls[0].cb(null,{});s.calls[1].cb('failed',{});assert.equal(s.toasts.length,1);assert.equal(s.P.subSel,-1);});

test('VOD discovery completes before native playback starts',()=>{
 const App={screens:{},log(){},streamUrl(){return 'stream';}};let callback;App.probe=(url,ext,cb)=>callback=cb;
 let code=fs.readFileSync('app/js/player.js','utf8').replace('}(App));','updateBar=labels=showControls=function(){};App.__test={load:load,P:P};}(App));');
 vm.runInNewContext(code,{App,window:{},Uint8Array,clearTimeout});const P=App.__test.P;const events=[];
 P.title={};P.sub={};P.spin={classList:{remove(){}}};App.esc=x=>x;P.v={readyState:0,pause(){},removeAttribute(){},load(){events.push('load');},play(){events.push('play');}};
 App.probe=(url,ext,cb)=>callback=cb;App.__test.load({kind:'movie',title:'test',ext:'mp4'});assert.ok(!events.includes('play'));callback({status:'tamam',audio:[],subs:[]});assert.equal(events.at(-1),'play');
});

function recoverySetup() {
 const callbacks = new Map(), calls = [], events = {}, toasts = [];
 let nextTimer = 0;
 const App = {screens:{}, log(){}, toast(message){toasts.push(message);}, luna(uri, params, cb) {
   calls.push([uri.split('/').pop(), params]); if (cb) cb(null);
 }, prefs:{}, progress:{put(){},get(){ throw Error('Recovery must use the current position'); }}};
 const code = fs.readFileSync('app/js/player.js','utf8').replace('}(App));',
  'updateBar=labels=armHide=function(){}; showControls=function(){App.onControls();}; App.__test={bindVideo:bindVideo,P:P}; }(App));');
 App.onControls=()=>calls.push(['controls']);
 vm.runInNewContext(code,{App,window:{},setTimeout(fn,delay){callbacks.set(++nextTimer,{fn,delay});return nextTimer;},
  clearTimeout(id){callbacks.delete(id);}});
 const element = () => {
   const classes = new Set(['hidden']);
   return {classList:{add(c){classes.add(c);},remove(c){classes.delete(c);},contains(c){return classes.has(c);}}};
 };
 const P = App.__test.P;
 const v = {readyState:4, currentTime:123.5,duration:600,mediaId:'old',
  audioTracks:[{enabled:false},{enabled:true}],
  addEventListener(name,fn){events[name]=fn;},
  load(){calls.push(['load']);this.error=null;this.readyState=0;this.currentTime=0;this.mediaId='new';this.audioTracks=[{enabled:true},{enabled:false}];},
  play(){calls.push(['play']);},
 };
 Object.assign(P,{v,item:{kind:'movie',resume:true},applied:true,subSel:1,probe:{subs:[{},{}]},
  spin:element(),pauseIcon:element(),bottom:element(),loadRequest:1,stopOverlay(){calls.push(['stopOverlay']);}});
 App.__test.bindVideo(v);
 return {App,P,v,calls,toasts,fire(name){events[name]();},run(){
   const [entry] = Array.from(callbacks).sort((a,b)=>a[1].delay-b[1].delay);
   if (!entry) return;
   callbacks.delete(entry[0]);
   entry[1].fn();
   return entry[1].delay;
 }};
}

test('a VOD network error reloads in place, then restores exact position and track selections',()=>{
 const s=recoverySetup();
 s.v.error={code:2};
 s.fire('error');
 assert.deepEqual(s.calls,[['stopOverlay']]);
 s.run();
 assert.deepEqual(s.calls.slice(-2),[['load'],['play']]);
 s.v.readyState=4;
 s.fire('loadedmetadata');
 assert.equal(s.v.currentTime,123.5);
 s.fire('playing');
 assert.equal(s.v.audioTracks[1].enabled,true);
 assert.ok(s.calls.some(([name,p])=>name==='selectTrack'&&p.index===1&&p.mediaId==='new'));
});

test('repeated network drops restore the small embedded subtitle overlay with the same cue cache', () => {
 const s = recoverySetup();
 s.P.probe = {
   mkv: {cuesOffset:100, secondsPerTick:0.001},
   subs: [{}, {number:2, codec:'S_TEXT/UTF8', mkvIndex:{samples:[{start:120,end:125}], total:5000}}]
 };
 s.P.overlay = {style:{}};
 s.App.supportsMkvText = () => true;
 const caches = [];
 s.App.subtitleOverlay = (video, layer, url, samples, total, onError, decode, state) => {
   s.calls.push(['range overlay']);
   caches.push(state);
   return () => {};
 };
 function dropAndResume() {
   s.v.error = {code:2};
   s.fire('error');
   s.run();
   s.v.readyState = 4;
   s.fire('loadedmetadata');
   s.fire('playing');
   assert.equal(s.P.subSel,1);
   assert.equal(s.v.currentTime,123.5);
   assert.equal(s.v.audioTracks[1].enabled,true);
   s.v.currentTime += 31;
   s.fire('timeupdate');
   s.v.currentTime = 123.5;
 }
 dropAndResume(); // Establish an active range overlay.
 dropAndResume(); // An isolated network error still restores the small overlay.
 assert.equal(s.calls.filter(([name])=>name==='range overlay').length,2);
 dropAndResume();
 assert.equal(caches.length,3);
 assert.ok(caches[0]);
 assert.equal(caches[1],caches[0]);
 assert.equal(caches[2],caches[0]);
 assert.equal(s.calls.some(([name])=>name==='selectTrack'),false);
});

test('the retry budget stops a persistent VOD network failure from reloading forever',()=>{
 const s=recoverySetup();
 for(let i=0;i<4;i++){s.v.error={code:2};s.fire('error');while(s.run()!==undefined) {}}
 assert.equal(s.calls.filter(([name])=>name==='load').length,2);
});


test('the first reconnect starts immediately and keeps the player controls quiet', () => {
 const s = recoverySetup();
 s.P.bottom.classList.add('off');
 s.v.error = {code:2};
 s.fire('error');
 s.fire('pause');
 s.fire('waiting');
 assert.equal(s.toasts.length,0);
 assert.equal(s.P.pauseIcon.classList.contains('hidden'),true);
 assert.equal(s.P.spin.classList.contains('hidden'),true);
 assert.equal(s.calls.some(([name])=>name==='controls'),false);
 assert.equal(s.run(),0);
 assert.deepEqual(s.calls.slice(-2),[['load'],['play']]);
 assert.equal(s.run(),700);
 assert.equal(s.P.spin.classList.contains('hidden'),false);
 s.v.readyState=4;
 s.fire('loadedmetadata');
 s.fire('playing');
 assert.equal(s.P.spin.classList.contains('hidden'),true);
});

test('a failed first reconnect explains the second retry and keeps its backoff', () => {
 const s = recoverySetup();
 s.v.error={code:2};
 s.fire('error');
 assert.equal(s.run(),0);
 s.v.error={code:2};
 s.fire('error');
 assert.equal(s.toasts.length,1);
 assert.equal(s.run(),2500);
 assert.equal(s.calls.filter(([name])=>name==='load').length,2);
});

test('canceling a browsing probe aborts its request and discards late results', () => {
 const requests = [], results = [];
 class XHR {
   open() { requests.push(this); }
   overrideMimeType() {}
   send() {}
   abort() { this.aborted = true; }
 }
 const App={screens:{},log(){},probeMP4(){ throw Error('Canceled probe must not start an MP4 range request'); }};
 vm.runInNewContext(fs.readFileSync('app/js/player.js','utf8'),{App,window:{},Uint8Array,XMLHttpRequest:XHR});
 const cancel=App.probe('example','mp4',result=>results.push(result));
 assert.equal(typeof cancel,'function');
 cancel();
 requests[0].status=200;
 requests[0].responseText='\x00\x00\x00\x10ftypisom';
 requests[0].onload();
 assert.equal(requests[0].aborted,true);
 assert.deepEqual(results,[]);
});

test('online search downloads the highest-ranked result and keeps alternatives available', () => {
 const choices=[], downloads=[], selected=[];
 const rows=[{id:15,language:'en',match:true},{id:22,language:'en',release:'Alternative'}];
 let searchCallback, failAlternative = true;
 const translations = {'İngilizce':'English','Tam dosya eşleşmesi':'Exact file match'};
 const App={screens:{},prefs:{sub:'en'},t:x=>translations[x] || x,h(){return {};},esc:x=>x,toast(){},
   externalSubtitle:{key(){return 'fixture';},search(item,lang,url,total,cb){searchCallback=cb;return function(){};},
     download(row,cb){
       downloads.push(row.id);
       if(row.id===22 && failAlternative){failAlternative=false;cb('HTTP 503');}
       else cb(null,'raw',[{text:'test'}]);
       return function(){};
     },save(){return true;}}};
 const code=fs.readFileSync('app/js/player.js','utf8').replace('}(App));',
   "openPop=function(kind,render){P.popOpen=kind;choices.length=0;render({appendChild:function(){}});};"+
   "closePop=function(){P.popOpen=null;}; labels=function(){};"+
   "opt=function(box,on,label,small,fn,key){choices.push({key,label,fn});};"+
   "selectSub=function(index,cb){selected.push(index);cb(null);};"+
   "App.__test={onlineSubtitles:onlineSubtitles,P:P};}(App));");
 vm.runInNewContext(code,{App,window:{},choices,selected});
 App.__test.P.item={id:1,title:'Fixture'};
 App.__test.onlineSubtitles();
 searchCallback(null,rows);
 assert.deepEqual(downloads,[15]);
 assert.deepEqual(selected,[-2]);
 App.__test.onlineSubtitles(false,true);
 assert.equal(choices.find(choice=>choice.key==='sub-online-result-0').label,'English · Exact file match');
 assert.deepEqual(downloads,[15]);
 choices.find(choice=>choice.key==='sub-online-result-1').fn();
 assert.deepEqual(downloads,[15,22]);
 assert.deepEqual(selected,[-2]);
 choices.find(choice=>choice.key==='sub-online-retry').fn();
 assert.deepEqual(downloads,[15,22,22]);
 assert.deepEqual(selected,[-2,-2]);
});


test('leaving online results during native selection cannot activate a downloaded track', () => {
 const s = setup();
 s.P.item={kind:'movie'};
 s.P.overlay={};
 s.App.externalSubtitle={get(){return undefined;}};
 s.App.externalSubtitleOverlay=function(){throw Error('Canceled download must not activate');};
 let open=true;
 s.select(-2,()=>assert.fail('Canceled track must not report success'),false,[{text:'Fixture'}],()=>open);
 open=false;
 s.calls[0].cb(null,{});
 assert.equal(s.P.subSel,-1);
});


test('English then Hindi selects by preference order and leaves other tracks to the player', () => {
 const {App} = setup();
 const choose = langs => App.__test.pickAudio(langs.map(lang=>({lang})), 'en-hi');
 assert.equal(choose(['hin', 'en-US', 'spa']), 1);
 assert.equal(choose(['tam', 'hin', 'spa']), 1);
 assert.equal(choose(['spa', 'tel']), -1);
 assert.equal(App.__test.pickAudio([{lang:'hin'}], 'en'), -1);
});

test('a player adopts a browsing scan and only the final cancellation aborts it',()=>{
 const requests=[],results=[];
 class XHR {
  open(){requests.push(this);} overrideMimeType(){} send(){} abort(){this.aborted=true;}
 }
 const App={screens:{}};
 vm.runInNewContext(fs.readFileSync('app/js/player.js','utf8'),{App,window:{},XMLHttpRequest:XHR,Uint8Array});
 const stop=App.probe('movie','mp4',()=>results.push('browse'));
 App.probe('movie','mp4',()=>results.push('play'));
 stop();
 assert.equal(requests.length,1);
 assert.ok(!requests[0].aborted);
 requests[0].status=200;requests[0].responseText='unrecognized';requests[0].onload();
 assert.deepEqual(results,['play']);
});
test('front MP4 starts once on relay readiness and reads tracks from the relay',()=>{
 const App={screens:{},log(){},streamUrl(){return 'stream';},esc:x=>x};
 const code=fs.readFileSync('app/js/player.js','utf8').replace('}(App));','updateBar=labels=showControls=function(){};App.__test={load:load,P:P};}(App));');
 vm.runInNewContext(code,{App,window:{},Uint8Array,clearTimeout});
 let finish,ready,opens=0,plays=0;
 const P=App.__test.P;
 P.title={};P.sub={};P.spin={classList:{remove(){}}};
 P.v={pause(){},removeAttribute(){},load(){},play(){plays++;}};
 App.probe=(u,e,cb,detect)=>{finish=()=>cb({container:'mp4',audio:[],subs:[]});detect('mp4',src=>{assert.equal(src,'local');finish();});};
 App.openVodRelay=(u,c,cb)=>{opens++;ready=()=>cb('local');};
 App.__test.load({kind:'movie',title:'test',ext:'mp4'});
 assert.equal(opens,1);
 assert.equal(plays,0);
 ready();
 assert.equal(plays,1);
 assert.equal(P.v.src,'local');
 P.readTracks();
 assert.equal(plays,1);
 assert.equal(opens,1);
});

test('failed fast relay starts direct playback before scanning and never opens a second relay', () => {
 const logs=[],events=[];
 const App={screens:{},log(message){logs.push(message);},streamUrl(){return 'stream';},esc:x=>x};
 const code=fs.readFileSync('app/js/player.js','utf8').replace('}(App));',
   'updateBar=labels=showControls=function(){};applyPrefs=function(){App.applied(P.probe);};App.__test={load:load,P:P};}(App));');
 vm.runInNewContext(code,{App,window:{},Uint8Array,clearTimeout});
 let ready, finish;
 const P=App.__test.P;
 P.title={};P.sub={};P.spin={classList:{remove(){}}};
 P.v={pause(){},removeAttribute(){},load(){},play(){events.push('play');}};
 App.probe=(u,e,cb,prepare)=>{
   finish=cb;
   prepare('mp4',source=>{assert.equal(source,undefined);events.push('scan');});
 };
 App.openVodRelay=(u,c,cb)=>{events.push('relay');ready=cb;};
 App.applied=probe=>events.push(probe.subs.length);
 App.__test.load({kind:'movie',title:'Synthetic private title',ext:'private-fixture'});
 assert.deepEqual(logs,['oynat: movie [unknown]']);
 assert.deepEqual(events,['relay']);
 ready(null);
 assert.deepEqual(events,['relay','play']);
 assert.equal(P.v.src,'stream');
 assert.equal(P.usingRelay,false);
 P.readTracks();
 finish({status:'tamam',container:'mp4',audio:[],subs:[{lang:'eng'}]});
 assert.deepEqual(events,['relay','play','scan',1]);
});

test('regular MP4 relay reads tracks without classifying the result as front indexed', () => {
 const App={screens:{},log(){},streamUrl(){return 'stream';},esc:x=>x};
 const code=fs.readFileSync('app/js/player.js','utf8').replace('}(App));',
   'updateBar=labels=showControls=function(){};App.__test={load:load,P:P};}(App));');
 vm.runInNewContext(code,{App,window:{},Uint8Array,clearTimeout});
 let ready, opens=0, plays=0;
 const P=App.__test.P;
 P.title={};P.sub={};P.spin={classList:{remove(){}}};
 P.v={pause(){},removeAttribute(){},load(){},play(){plays++;}};
 App.openVodRelay=(u,c,cb)=>{opens++;ready=cb;};
 App.probeMP4=(source,cb)=>{assert.equal(source,'local');cb({status:'tamam',container:'mp4',audio:[],subs:[]});};
 App.__test.load({kind:'movie',title:'Sample',ext:'mp4'});
 ready('local',false,'mp4',false);
 assert.equal(P.v.src,'local');
 P.readTracks();
 assert.equal(App.peekProbe('stream').frontIndex,false);
 assert.equal(plays,1);
 assert.equal(opens,1);
});

test('changing media cancels a pending relay fallback and ignores its stale readiness callback', () => {
 const callbacks=[], canceled=[], starts=[];
 const App={screens:{},log(){},streamUrl(kind,id){return `stream-${id}`;},esc:x=>x};
 const code=fs.readFileSync('app/js/player.js','utf8').replace('}(App));',
   'updateBar=labels=showControls=function(){};App.__test={load:load,P:P};}(App));');
 vm.runInNewContext(code,{App,window:{},Uint8Array,clearTimeout});
 const P=App.__test.P;
 P.title={};P.sub={};P.spin={classList:{remove(){}}};
 P.v={pause(){},removeAttribute(){},load(){},play(){starts.push(this.src);}};
 App.probe=(url,ext,cb,prepare)=>{
   prepare('mp4',()=>assert.fail('Replaced media must not scan'));
   return ()=>canceled.push(url);
 };
 App.openVodRelay=(url,container,cb)=>{callbacks.push(cb);};
 App.__test.load({kind:'movie',id:1,title:'Sample 1',ext:'mp4'});
 App.__test.load({kind:'movie',id:2,title:'Sample 2',ext:'mp4'});
 callbacks[0](null);
 assert.deepEqual(canceled,['stream-1']);
 assert.deepEqual(starts,[]);
 assert.equal(P.readTracks,null);
 callbacks[1](null);
 assert.deepEqual(starts,['stream-2']);
 App.__test.load({kind:'live',id:3,title:'Sample 3'});
 assert.deepEqual(canceled,['stream-1','stream-2']);
 assert.deepEqual(starts,['stream-2','stream-3']);
 assert.equal(P.readTracks,null);
});

const testAccount={type:'xtream',base:'fixture-provider',user:'fixture-user',pass:'fixture-password'};
function resumeSetup({storage={},profileId='p1',creds={...testAccount},progress={t:120,dur:600},storageUnavailable=false,prefs,applyTrackPrefs=false}={}) {
 const writes=[],calls=[],toasts=[],relays=[],events={},callbacks=new Map(),choices={},store=storage;
 if(!Object.hasOwn(store,'iptv_creds')) store.iptv_creds={...creds};
 let saved=progress;
 let clock=0;
 const App={screens:{},creds,profileId,log(){},toast(message){toasts.push(message);},esc(x){return x;},
  streamUrl(kind,id){return 'stream-'+id;},prefs:prefs || {},progress:{get(){return saved;},put(key,value){writes.push([key,value.t]);saved={...saved,...value};}},
  store:{get(key,fallback){return storageUnavailable?fallback:Object.hasOwn(store,key)?JSON.parse(JSON.stringify(store[key])):fallback;},set(key,value){if(!storageUnavailable)store[key]=JSON.parse(JSON.stringify(value));}},
  isM3U(){return this.creds?.type==='m3u';},
  h(tag,cls,html){const node={tag,cls,html,children:[],appendChild(child){child.parentNode=this;this.children.push(child);return child;},removeChild(child){this.children.splice(this.children.indexOf(child),1);child.parentNode=null;}};return node;},
  fc(node,key,fn){choices[key]=fn;return node;},focus:{cur:null,set(){},modal:null},closeKeyboard(){},
  openVodRelay(url,container,ready,fastStart,resumeAt,invalid){
   relays.push({url,ready,resumeAt,invalid});return ()=>calls.push(['cancelRelay']);
  }};
 const code=fs.readFileSync('app/js/player.js','utf8').replace('}(App));',
  'updateBar=labels=armHide=showControls=function(){};' + (applyTrackPrefs ? '' : 'applyPrefs=function(){};') +
  'App.__test={load:load,bindVideo:bindVideo,saveProgress:saveProgress,togglePlay:togglePlay,openPop:openPop,' +
  'playQueue:playQueue,restart:restartFromBeginning,seekBy:seekBy,rememberTracks:rememberTracks,P:P};}(App));');
 vm.runInNewContext(code,{App,window:{},document:{removeEventListener(){}},Uint8Array,
  setTimeout(fn){callbacks.set(++clock,fn);return clock;},clearTimeout(id){callbacks.delete(id);},clearInterval(){}});
 App.probe=(url,ext,cb,prepare)=>{prepare('mp4',()=>{});return ()=>calls.push(['cancelProbe']);};
 const element=()=>{const classes=new Set(['hidden']);return {classList:{add(c){classes.add(c);},remove(c){classes.delete(c);},contains(c){return classes.has(c);}}};};
 const P=App.__test.P;
 const v={readyState:0,duration:600,currentTime:0,mediaId:'test',paused:false,src:null,
  addEventListener(name,fn){events[name]=fn;},load(){calls.push(['load']);},play(){this.paused=false;calls.push(['play']);},
  pause(){this.paused=true;calls.push(['pause']);},removeAttribute(){this.src=null;calls.push(['remove-src']);}};
 Object.assign(P,{v,title:{},sub:{},spin:element(),pauseIcon:element(),bottom:element(),el:App.h('div','player')});
 App.router={back(){calls.push(['back']);App.screens.player.leave();}};
 App.__test.bindVideo(v);
 const start=(id=1)=>{App.__test.load({kind:'movie',id,title:'Fixture',year:'2020',ext:'mp4',resume:true});};
 return {App,P,v,calls,writes,toasts,relays,choices,store,get saved(){return saved;},start,save:App.__test.saveProgress,commit:App.__test.togglePlay,
  fire(name){events[name]();},ready(){relays.at(-1).ready('local',false,'mp4',true);v.readyState=4;},run(){for(const [id,cb] of callbacks){callbacks.delete(id);cb();}}};
}

test('saved resume survives startup events and exit when the native clock never advances at the target',()=>{
 const s=resumeSetup();s.start();s.ready();
 s.save(false); // metadata not loaded, duration may still reflect the previous video
 s.fire('loadedmetadata');assert.equal(s.v.currentTime,120);
 s.fire('seeked');s.fire('playing');s.fire('timeupdate');s.save(false);
 s.v.currentTime=0;s.fire('timeupdate');s.App.screens.player.leave();
 assert.deepEqual(s.writes,[]);
});

function autoSubtitleSetup({prefs={}, subs=[], saved, status='tamam', key='configured', mkv, storage}={}) {
 const s=resumeSetup({storage,applyTrackPrefs:true,prefs:{sub:'en',autoEnglishSubtitles:true,subOffWithTrAudio:true,...prefs}});
 const {App,P,v}=s, searches=[], downloads=[], selections=[], overlays=[], saves=[];
 const cues=[{start:1,end:2,text:'Fixture cue'}];
 const row={id:10,language:'en'};
 vm.runInNewContext(fs.readFileSync('app/js/subtitle-picker.js','utf8'),{App,setTimeout(){return 1;},clearTimeout(){}});
 const spent=[];
 App.pk=name=>name+'_'+App.profileId;
 App.KEY={BLUE:406};
 App.parseSubtitleFile=text=>text==='invalid'?[]:cues;
 App.probe=(url,ext,cb,prepare)=>{
   prepare(mkv ? 'mkv' : 'mp4',()=>cb({status, audio:[], subs, mkv}));
   return ()=>{};
 };
 App.externalSubtitle={
   get(item,englishOnly){return !englishOnly || saved?.language==='en' ? saved : undefined;},
   key(){return key;},keyVersion(){return 0;},automatic(){},
   MAX_CHECKS:10,checked(){return spent.slice();},reserve(item,row){spent.push(row.id);return true;},
   refund(){},heldUntil(){return 0;},order(a,b){return a.id-b.id;},
   search(item,lang,url,size,reply,automatic){
     const request={item,lang,url,size,reply,automatic};searches.push(request);
     return ()=>{request.canceled=true;};
   },
   download(result,reply){
     const request={result,reply};downloads.push(request);
     return ()=>{request.canceled=true;};
   },
   saveAutomatic(item,result,text){saves.push({item,result,text});}
 };
 App.externalSubtitleOverlay=(video,layer,lines)=>{overlays.push(lines);return ()=>{};};
 App.luna=(uri,params,reply)=>{
   if(reply)selections.push({method:uri.split('/').pop(),params,reply});
 };
 v.audioTracks=[{language:'eng',enabled:true}];
 P.overlay={style:{}};
 const tick=time=>{v.currentTime=time;s.fire('timeupdate');};
 const advance=(at=120)=>{tick(at);tick(at+0.5);tick(at+1);};
 const ready=()=>{s.ready();s.fire('loadedmetadata');s.fire('playing');};
 const load=(item)=>{App.__test.load(item);ready();};
 const start=()=>{s.start();ready();};
 return {...s,searches,downloads,selections,overlays,saves,row,cues,tick,advance,load,start};
}

test('automatic indexed MKV subtitles issue their first Range only after verified clock motion',()=>{
 for(const enabled of [true,false]){
   const s=autoSubtitleSetup({prefs:{autoEnglishSubtitles:enabled},
     subs:[{lang:'eng',number:2,codec:'S_TEXT/UTF8'}],mkv:{cuesOffset:800,segmentStart:32,secondsPerTick:0.001}});
   const requests=[];
   class XHR {
     constructor(){requests.push(this);}
     open(){}
     setRequestHeader(name,value){if(name==='Range')this.range=value;}
     send(){}
     abort(){this.aborted=true;}
   }
   vm.runInNewContext(fs.readFileSync('app/js/mkv-subtitles.js','utf8'),{App:s.App,XMLHttpRequest:XHR});
   s.App.__test.load({kind:'movie',id:1,title:'Fixture',ext:'mkv',resume:true});
   s.ready();
   s.fire('loadedmetadata');
   s.fire('playing');
   s.fire('seeked');
   s.tick(120);
   assert.deepEqual(requests,[]);
   s.advance();
   assert.deepEqual(requests.map(request=>request.range),enabled?['bytes=800-815']:[]);
   assert.equal(s.searches.length,0);
   if(enabled){
     s.App.screens.player.onKey(s.App.KEY.BLUE);
     assert.equal(requests[0].aborted,true);
     assert.equal(requests.length,2); // The manual choice may read immediately.
   }
 }
});

test('an unavailable remembered series subtitle language prevents English auto selection',()=>{
 for(const subs of [[],[{lang:'eng'}]]){
   const s=autoSubtitleSetup({subs,saved:{language:'en',text:'saved'}});
   s.store.sahne_trackmem_p1={5:{sub:'tr'}};
   s.load({kind:'series',id:20,seriesId:5,season:1,epNum:1,title:'Fixture series',ext:'mp4'});
   s.advance(0);
   assert.deepEqual(s.selections,[]);
   assert.deepEqual(s.searches,[]);
 }
});

test('remembered English series subtitles wait for forward motion, retain SDH and allow manual Off',()=>{
 for(const choice of ['sdh','off','manual-off','disabled']){
   const s=autoSubtitleSetup({prefs:{autoEnglishSubtitles:choice!=='disabled'},
     subs:[{lang:'eng',number:2,codec:'S_TEXT/UTF8'},{lang:'eng',name:'English SDH',number:3,codec:'S_TEXT/UTF8'}],
     mkv:{cuesOffset:800,segmentStart:32,secondsPerTick:0.001}});
   s.store.sahne_trackmem_p1={5:{sub:choice==='off'?'off':'en',sdh:true}};
   const reads=[];
   s.App.supportsMkvText=()=>true;
   s.App.loadMkvTextIndex=(_url,info,cb)=>{
     const request={info,cb};
     reads.push(request);
     return ()=>{request.canceled=true;};
   };
   s.App.__test.load({kind:'series',id:20,seriesId:5,season:1,epNum:1,title:'Fixture series',ext:'mkv'});
   s.ready();s.fire('loadedmetadata');
   assert.deepEqual(reads.map(read=>read.info.track),choice==='disabled'?[3]:[]);
   s.fire('playing');s.tick(0);s.tick(0);
   assert.equal(reads.length,choice==='disabled'?1:0);
   s.advance(0);
   assert.deepEqual(reads.map(read=>read.info.track),choice==='off'?[]:[3]);
   if(choice==='manual-off'){
     // With embedded selection still pending, the quick menu can make an
     // explicit Off choice after cycling to the second embedded track.
     for(let i=0;i<2;i++){
       s.App.screens.player.onKey(s.App.KEY.BLUE);
       const latest=reads.at(-1);
       latest.cb('fixture index unavailable');
       s.selections.at(-1).reply(null);
       s.selections.at(-1).reply(null);
     }
     s.App.screens.player.onKey(s.App.KEY.BLUE);
     s.selections.at(-1).reply(null);
     assert.equal(reads[0].canceled,true);
     assert.equal(s.P.subSel,-1);
     assert.equal(s.store.sahne_trackmem_p1[5].sub,'off');
     s.advance(5);
     assert.equal(reads.length,3);
   }
   assert.equal(s.searches.length,0);
 }
});

test('English auto subtitles wait for forward playback and fetch once in the background with English audio',()=>{
 const s=autoSubtitleSetup();
 s.start();
 s.fire('seeked');
 s.tick(120);s.tick(120);
 assert.equal(s.searches.length,0);
 s.tick(120.5);
 assert.equal(s.searches.length,0);
 s.tick(121);
 assert.equal(s.searches.length,1);
 const request=s.searches[0], callsBefore=s.calls.slice();
 assert.deepEqual([request.item.id,request.lang,request.url,request.size,request.automatic],[1,'en',null,0,true]);
 request.reply(null,[s.row,{id:11,language:'en'}]);
 assert.deepEqual(s.downloads.map(x=>x.result),[s.row]);
 s.downloads[0].reply(null,'download',s.cues);
 assert.equal(s.overlays.length,0);
 assert.equal(s.saves.length,0);
 s.selections[0].reply(null);
 assert.equal(s.P.subSel,-2);
 assert.deepEqual(s.overlays,[s.cues]);
 assert.deepEqual(s.saves.map(x=>[x.item.id,x.text]),[[1,'download']]);
 s.advance(122);
 assert.equal(s.searches.length,1);
 assert.deepEqual(s.calls,callsBefore);
 assert.deepEqual(s.toasts,[]);
});

test('automatic English uses embedded, then saved, with legacy behavior when disabled',()=>{
 const embedded=autoSubtitleSetup({subs:[{lang:'eng'}],saved:{language:'en',text:'saved'}});
 embedded.start();embedded.advance();embedded.selections[0].reply(null);embedded.selections[1].reply(null);
 assert.equal(embedded.P.subSel,0);
 assert.equal(embedded.searches.length,0);
 const saved=autoSubtitleSetup({subs:[{lang:'tr'}],saved:{language:'en',text:'saved'}});
 saved.start();saved.selections[0].reply(null);saved.advance();
 assert.deepEqual(saved.overlays,[saved.cues]);
 assert.equal(saved.searches.length,0);
 const disabled=autoSubtitleSetup({prefs:{autoEnglishSubtitles:false},subs:[{lang:'eng'}]});
 disabled.start();disabled.advance();
 assert.deepEqual(disabled.selections,[]);
 assert.equal(disabled.searches.length,0);
});

test('automatic English stays idle without track evidence, a key, English preference or with explicit Off',()=>{
 for(const options of [{status:'hata'},{status:'yok'},{key:''},{prefs:{sub:'off'}},{prefs:{sub:'tr'}}]){
   const s=autoSubtitleSetup(options);
   s.start();s.advance();
   assert.equal(s.searches.length,0,JSON.stringify(options));
 }
 const live=autoSubtitleSetup();
 live.App.__test.load({kind:'live',id:8,title:'Live fixture'});
 live.v.readyState=4;live.fire('loadedmetadata');live.advance(0);
 assert.equal(live.searches.length,0);
 const series=autoSubtitleSetup();
 series.store.sahne_trackmem_p1={5:{sub:'off'}};
 series.load({kind:'series',id:20,seriesId:5,season:1,epNum:1,title:'Fixture series',ext:'mp4'});
 series.advance(0);
 assert.equal(series.searches.length,0);
});

test('manual track selection and Off cancel automatic subtitle work before late replies',()=>{
 for(const subs of [[],[{lang:'tr'}]]){
   const s=autoSubtitleSetup({subs});
   s.start();s.advance();
   s.searches[0].reply(null,[s.row]);
   s.App.screens.player.onKey(s.App.KEY.BLUE);
   assert.equal(s.downloads[0].canceled,true);
   s.downloads[0].reply(null,'download',s.cues);
   assert.equal(s.selections.length,1);
   s.selections[0].reply(null);
   if (subs.length) s.selections[1].reply(null);
   assert.equal(s.P.subSel,subs.length ? 0 : -1);
   s.advance(122);
   assert.equal(s.searches.length,1);
   assert.deepEqual(s.saves,[]);
 }
});

test('scrub, restart and exit discard automatic subtitle work without a retry on the same load',()=>{
 const actions={
   scrub(s){s.P.scrub={pending:()=>false,step(){}};s.App.__test.seekBy(10);},
   restart(s){s.App.__test.restart();},
   exit(s){s.App.screens.player.leave();}
 };
 for(const [label,action] of Object.entries(actions)){
   const s=autoSubtitleSetup();
   s.start();s.advance();
   action(s);
   assert.equal(s.searches[0].canceled,true,label);
   s.searches[0].reply(null,[s.row]);
   s.advance(label==='restart'?0:122);
   assert.equal(s.searches.length,1,label);
   assert.deepEqual(s.downloads,[],label);
 }
});

test('late automatic subtitle selection is discarded on a source, profile, account or route change',()=>{
 const changes={
   source(s){s.App.__test.load({kind:'movie',id:2,title:'Another',ext:'mp4'});},
   profile(s){s.App.profileId='p2';},
   account(s){s.App.creds={...s.App.creds};},
   route(s){s.App.alive=()=>false;}
 };
 for(const [label,change] of Object.entries(changes)){
   const s=autoSubtitleSetup();
   s.P.entry={};s.App.alive=()=>true;
   s.start();s.advance();
   s.searches[0].reply(null,[s.row]);s.downloads[0].reply(null,'download',s.cues);
   change(s);
   s.selections[0].reply(null);
   assert.equal(s.P.subSel,-1,label);
   assert.deepEqual(s.overlays,[],label);
   assert.deepEqual(s.saves,[],label);
 }
});

test('automatic lookup uses the actual alternate movie and the current queued episode',()=>{
 const alternate=autoSubtitleSetup();
 alternate.App.__test.load({kind:'movie',id:1,title:'Fixture',year:'2020',ext:'mp4',resume:true},
   null,{id:2,title:'Fixture [Extended]',year:'2020',ext:'mkv'});
 alternate.ready();alternate.fire('loadedmetadata');alternate.advance();
 assert.equal(alternate.searches[0].item.id,2);
 assert.equal(alternate.searches[0].item.title,'Fixture [Extended]');
 alternate.start();alternate.advance();
 assert.equal(alternate.searches[1].item.title,'Fixture [Extended]');

 const s=autoSubtitleSetup();
 s.P.queue=[{id:21,num:1,season:1,ext:'mp4',title:'First'},{id:22,num:2,season:1,ext:'mp4',title:'Second'}];
 s.load({kind:'series',id:21,seriesId:5,season:1,epNum:1,title:'Fixture series',ext:'mp4',subtitleDetailsImdb:'tt0001234'});
 s.App.__test.rememberTracks(0);
 assert.equal(s.store.sahne_trackmem_p1[5].sub,null);
 s.advance(0);
 s.App.__test.playQueue(1);s.ready();s.fire('loadedmetadata');s.advance();
 assert.equal(s.searches[0].canceled,true);
 s.searches[0].reply(null,[s.row]);
 assert.equal(s.downloads.length,0);
 assert.deepEqual(s.searches.map(x=>[x.item.id,x.item.season,x.item.epNum]),[[21,1,1],[22,1,2]]);
 assert.equal(s.searches[1].item.subtitleDetailsImdb,'tt0001234');
});

test('resume starts saving progress once native timeupdates show genuine forward playback near the saved target',()=>{
 const s=resumeSetup();s.start();s.ready();s.fire('loadedmetadata');
 s.fire('seeked');s.fire('playing');s.fire('timeupdate');s.save(false);
 assert.deepEqual(s.writes,[]);
 s.v.currentTime=124;s.fire('timeupdate');s.save(false);
 assert.deepEqual(s.writes,[['m1',124]]);
});

test('confirmed invalid resume stops native and relay playback, returns to browsing, and preserves saved progress',()=>{
 const s=resumeSetup();s.start();s.ready();s.fire('loadedmetadata');
 s.v.currentTime=0;s.save(false);
 assert.equal(typeof s.relays[0].invalid,'function');
 s.relays[0].invalid(120);
 assert.equal(s.v.src,null);
 assert.equal(s.calls.filter(([name])=>name==='back').length,1);
 assert.equal(s.calls.filter(([name])=>name==='cancelRelay').length,1);
 assert.ok(s.toasts.some(message=>/place is saved/i.test(message)));
 assert.deepEqual(s.writes,[]);
 // Native events can arrive even after the abandoned video has been torn down.
 s.v.error={code:2};s.fire('error');s.fire('waiting');s.run();
 assert.equal(s.calls.filter(([name])=>name==='play').length,1);
 assert.equal(s.P.spin.classList.contains('hidden'),true);
});

test('invalid resume callbacks are ignored after playback advances, manual seek away, or switching media',()=>{
 const s=resumeSetup();s.start();s.ready();s.fire('loadedmetadata');
 s.relays[0].invalid?.(200); // unrelated warm target cannot interrupt playback
 s.fire('timeupdate');s.v.currentTime=121;s.fire('timeupdate');s.relays[0].invalid?.(120);
 assert.equal(s.calls.filter(([name])=>name==='back').length,0);
 s.start(2);s.ready();s.fire('loadedmetadata');
 let pending=true;
 s.P.scrub={pending:()=>pending,destination:()=>180,finish(){pending=false;s.v.currentTime=180;},reset(){pending=false;}};
 s.commit();s.relays[1].invalid?.(120);
 assert.equal(s.calls.filter(([name])=>name==='back').length,0);
 s.save(false);assert.deepEqual(s.writes,[]);
 s.fire('timeupdate');s.v.currentTime=185;s.fire('timeupdate');s.save(false);
 assert.deepEqual(s.writes,[['m2',185]]);
 s.start(3);s.ready();s.fire('loadedmetadata');s.relays[1].invalid?.(120);
 assert.equal(s.calls.filter(([name])=>name==='back').length,0);
});

test('canceling a scrub after a confirmed invalid resume returns without restarting the broken position',()=>{
 const s=resumeSetup();s.start();s.ready();s.fire('loadedmetadata');
 let pending=true;
 s.P.scrub={pending:()=>pending,destination:()=>180,
  cancel(){pending=false;s.v.play();},reset(){pending=false;}};
 s.App.KEY={BACK:461,ESC:27};s.App.focus={cur:null};
 s.relays[0].invalid(120);
 assert.equal(s.calls.filter(([name])=>name==='back').length,0);
 s.App.screens.player.onKey(461);
 assert.equal(s.calls.filter(([name])=>name==='back').length,1);
 assert.equal(s.calls.filter(([name])=>name==='play').length,1);
 assert.deepEqual(s.writes,[]);
});

test('confirmation of missing resume bytes cancels a reconnect that was already scheduled',()=>{
 const s=resumeSetup();s.start();s.ready();s.fire('loadedmetadata');
 s.v.error={code:2};s.fire('error');s.relays[0].invalid(120);s.run();
 assert.equal(s.calls.filter(([name])=>name==='back').length,1);
 assert.equal(s.calls.filter(([name])=>name==='play').length,1);
 assert.deepEqual(s.writes,[]);
});

test('matching alternate copies pause playback until explicitly selected and resume the original watch entry on the new stream',()=>{
 const s=resumeSetup();let result;
 s.App.findResumeCopies=(item,excluded,cb)=>{assert.equal(item.id,1);assert.deepEqual(Array.from(excluded),[1]);result=cb;};
 s.start();s.ready();s.fire('loadedmetadata');s.relays[0].invalid(120);
 assert.equal(s.v.src,null);assert.equal(s.relays.length,1);assert.equal(s.calls.filter(([name])=>name==='back').length,0);
 assert.equal(s.calls.filter(([name])=>name==='cancelRelay').length,1);
 result(null,[{id:2,ext:'mp4',title:'Fixture',year:'2020',badges:['1080p']}]);
 assert.equal(s.relays.length,1);
 s.choices['resume-copy-0']();
 assert.equal(s.relays[1].url,'stream-2');assert.equal(s.relays[1].resumeAt,120);
 s.ready();s.fire('loadedmetadata');assert.equal(s.v.currentTime,120);assert.equal(s.P.sourceItem.id,2);
 s.save(false);assert.deepEqual(s.writes,[]);
 s.fire('timeupdate');s.v.currentTime=124;s.fire('timeupdate');s.save(false);
 assert.deepEqual(s.writes,[['m1',124]]);assert.equal(s.saved.source,undefined);
 assert.equal(s.App.resumeMovieSource({id:1}).id,2);
 s.start();assert.equal(s.relays[2].url,'stream-2');assert.equal(s.relays[2].resumeAt,124);
 s.App.profileId='a-different-profile';assert.equal(s.App.resumeMovieSource({id:1}).id,1);
});

test('canceling alternate lookup ignores late catalog results and keeps the original resume position',()=>{
 const s=resumeSetup();let result;
 s.App.findResumeCopies=(item,excluded,cb)=>{result=cb;};
 s.start();s.ready();s.fire('loadedmetadata');s.relays[0].invalid(120);
 assert.equal(typeof s.choices['resume-copy-cancel'],'function');
 s.choices['resume-copy-cancel']();
 result(null,[{id:2,ext:'mp4',title:'Fixture',year:'2020'}]);
 assert.equal(s.choices['resume-copy-0'],undefined);
 assert.equal(s.relays.length,1);assert.deepEqual(s.writes,[]);
});

test('an invalid resume while the subtitle popup is open cancels pending work and ignores late media events',()=>{
 const s=resumeSetup();let result,canceled=0;
 s.App.findResumeCopies=(item,excluded,cb)=>{result=cb;};
 s.start();s.ready();s.fire('loadedmetadata');
 s.P.popOpen='online';s.P.pop={classList:{add(){}}};s.P.cancelOnlineSubtitle=()=>canceled++;
 s.relays[0].invalid(120);
 assert.equal(canceled,1);assert.equal(s.P.popOpen,null);assert.equal(s.v.src,null);
 s.v.error={code:2};s.fire('error');s.fire('waiting');s.run();
 assert.equal(s.calls.filter(([name])=>name==='play').length,1);
 result(null,[]);
 s.choices['resume-copy-cancel']();
 assert.equal(s.calls.filter(([name])=>name==='back').length,1);assert.deepEqual(s.writes,[]);
});

test('opening track controls after an invalid resume during scrub preserves the resume-copy sheet',()=>{
 const s=resumeSetup();
 s.App.findResumeCopies=(_item,_excluded,cb)=>cb(null,[]);
 s.start();s.ready();s.fire('loadedmetadata');
 let pending=true;
 s.P.scrub={pending:()=>pending,destination:()=>180,reset(){pending=false;},cancel(){pending=false;}};
 const trackPopup=s.P.pop={innerHTML:'',style:{},classList:{add(){},remove(){}}};
 s.P.popOpen=null;
 const trackBox=s.App.h('div','vtrack');
 s.P.bAudio={getBoundingClientRect:()=>({right:1000})};
 s.App.t=x=>x;
 s.App.$=selector=>selector==='.vtrack'?trackBox:selector==='.pv'?{style:{}}:null;
 s.relays[0].invalid(120);
 s.App.__test.openPop('audio');
 assert.equal(s.P.suspended,true);
 assert.equal(s.P.popOpen,null);
 assert.notEqual(s.App.focus.modal,trackPopup);
 assert.equal(trackPopup.innerHTML,'');
 assert.equal(s.v.src,null);
 assert.deepEqual(s.writes,[]);
});

test('a selected alternate whose real duration cannot preserve the saved position is excluded before seeking',()=>{
 for(const duration of [100,125,900,Infinity]){
   const s=resumeSetup(), lookups=[];
   s.App.findResumeCopies=(_item,excluded,cb)=>{lookups.push(Array.from(excluded));cb(null,[{id:excluded.length===1?2:3,ext:'mp4',title:'Fixture',year:'2020'}]);};
   s.start();s.ready();s.fire('loadedmetadata');s.relays[0].invalid(120);
   s.choices['resume-copy-0']();
   s.ready();s.v.duration=duration;s.v.currentTime=0;s.fire('loadedmetadata');
   assert.equal(s.P.suspended,true);
   assert.equal(s.v.currentTime,0);
   assert.equal(s.v.src,null);
   assert.deepEqual(lookups,[[1],[1,2]]);
   assert.deepEqual(s.writes,[]);
   s.choices['resume-copy-0']();s.ready();s.v.duration=600;s.fire('loadedmetadata');
   assert.equal(s.v.currentTime,120);
   assert.equal(s.P.sourceItem.id,3);
 }
});

function chooseAlternate(s) {
 s.App.findResumeCopies=(_item,_excluded,cb)=>cb(null,[{id:2,ext:'mp4',title:'Fixture - altered provider text',year:'2020',badges:['HD']}]);
 s.start();s.ready();s.fire('loadedmetadata');s.relays[0].invalid(120);
 s.choices['resume-copy-0']();s.ready();s.fire('loadedmetadata');
}
function advanceAlternate(s) {
 s.fire('timeupdate');s.v.currentTime=124;s.fire('timeupdate');
}

function advanceStart(s) {
 s.ready();s.v.currentTime=0;s.fire('loadedmetadata');s.fire('timeupdate');s.v.currentTime=0.5;s.fire('timeupdate');
}

test('a verified alternate is persisted separately from progress and restored as the source after a restart',()=>{
 const s=resumeSetup();chooseAlternate(s);
 assert.equal(s.store.velvo_resume_sources_p1,undefined);
 advanceAlternate(s);
 const mapping=s.store.velvo_resume_sources_p1;
 assert.equal(mapping.scope,s.store.velvo_resume_account_scope);
 assert.deepEqual(mapping.entries,{m1:{id:2,ext:'mp4',year:2020}});
 assert.deepEqual(s.writes,[]);
 const restored=resumeSetup({storage:s.store});restored.start();
 assert.equal(restored.relays[0].url,'stream-2');
 assert.equal(restored.relays[0].resumeAt,120);
 assert.equal(restored.P.item.id,1);
 assert.equal(restored.P.sourceItem.title,'Fixture');
 restored.ready();restored.fire('loadedmetadata');advanceAlternate(restored);restored.save(false);
 assert.deepEqual(restored.writes,[['m1',124]]);
});

test('a restored alternate without its original release evidence cannot start automatic lookup',()=>{
 const selected=resumeSetup();
 chooseAlternate(selected);advanceAlternate(selected);
 const restored=autoSubtitleSetup({storage:selected.store});
 restored.start();restored.advance();
 assert.equal(restored.relays[0].url,'stream-2');
 assert.deepEqual(restored.searches,[]);
});

test('verified alternate subtitles retain their own cut in the session and never replace original history evidence',()=>{
 const {A}=require('./fake-dom.cjs').loadApp({scripts:['discovery']});
 const s=autoSubtitleSetup(), requests=[];
 class XHR {
   constructor(){requests.push(this);}
   open(){}
   setRequestHeader(){}
   send(body){this.body=body;}
   abort(){}
   reply(text){this.status=200;this.responseText=text;this.onload();}
 }
 function installProvider(player){
   for(const name of ['clean','norm','imdbKey','extend','subtitleRelease']) player.App[name]=A[name];
   const overlay=player.App.externalSubtitleOverlay;
   vm.runInNewContext(fs.readFileSync('app/js/external-subtitles.js','utf8'),{App:player.App,XMLHttpRequest:XHR});
   player.App.externalSubtitleOverlay=overlay;
   player.App.externalSubtitle.saveKey('fixture-key');
 }
 installProvider(s);
 const original={kind:'movie',id:1,title:'Fixture',year:'2020',ext:'mp4',resume:true,subtitleDetailsTitles:['Fixture Extended']};
 const alternate={id:2,title:'Fixture Theatrical',year:'2020',ext:'mp4'};
 s.App.__test.load(original,null,alternate);
 s.ready();s.fire('loadedmetadata');s.advance();
 const provider=s.App.externalSubtitle;
 assert.equal(requests.length,1);
 requests[0].reply(JSON.stringify({data:['Extended','Theatrical'].map((release,i)=>({
   attributes:{language:'en',release,feature_details:{title:'Fixture',year:2020},files:[{file_id:i+1}]}
 }))}));
 assert.equal(JSON.parse(requests[1].body).file_id,2);
 requests[1].reply(JSON.stringify({link:'https://opensubtitles.com/fixture'}));
 requests[2].reply('1\n00:00:00,000 --> 00:00:01,000\nFixture');
 s.selections.at(-1).reply(null);
 s.save(false);
 const saved=s.App.progress.get();
 assert.equal(saved.id,1);
 assert.equal(saved.subtitleHistory.cut,'Extended');
 const history={...original,subtitleDetailsTitles:undefined,subtitleHistory:saved.subtitleHistory};
 assert.equal(provider.get(history,true),undefined);
 const before=requests.length;
 s.load(history);s.advance();
 s.selections.at(-1).reply(null);
 assert.equal(s.P.sourceItem.id,2);
 assert.equal(s.overlays.length,2);
 assert.equal(requests.length,before);
 const restored=autoSubtitleSetup({storage:s.store});
 installProvider(restored);
 restored.load(history);restored.advance();
 assert.equal(restored.P.sourceItem.id,2);
 assert.deepEqual(restored.overlays,[]);
 assert.equal(requests.length,before);
});

test('persisted sources are scoped to the saved account and profile and survive a temporary failed login',()=>{
 const s=resumeSetup();chooseAlternate(s);advanceAlternate(s);
 const mapping=s.store.velvo_resume_sources_p1, original={id:1,year:'2020'};
 const other=resumeSetup({storage:s.store,profileId:'p2'});
 assert.equal(other.App.resumeMovieSource(original).id,1);
 const restarted=resumeSetup({storage:s.store});
 const old=restarted.App.creds, newAccount={...old,user:'another-user'};
 restarted.App.creds=newAccount;
 assert.equal(restarted.App.resumeMovieSource(original).id,1);
 restarted.App.creds=old;
 assert.equal(restarted.App.resumeMovieSource(original).id,2);
 assert.deepEqual(restarted.store.velvo_resume_sources_p1,mapping);
 restarted.App.resumeAccountChanged(old,{...old});
 assert.equal(restarted.App.resumeMovieSource(original).id,2);
 restarted.App.resumeAccountChanged(old,newAccount);
 restarted.store.iptv_creds=newAccount;
 const switched=resumeSetup({storage:s.store,creds:{...newAccount}});
 assert.equal(switched.App.resumeMovieSource(original).id,1);
});

test('a persisted alternate with a definitive native source failure is forgotten and the user can choose another copy',()=>{
 const s=resumeSetup();chooseAlternate(s);advanceAlternate(s);
 const restarted=resumeSetup({storage:s.store});
 let lookup;
 restarted.App.findResumeCopies=(_item,excluded,cb)=>{lookup=Array.from(excluded);cb(null,[]);};
 restarted.start();restarted.ready();restarted.P.usingRelay=false;
 restarted.v.error={code:4};restarted.fire('error');
 assert.deepEqual(lookup,[1,2]);
 assert.equal(restarted.P.suspended,true);
 assert.equal(restarted.App.resumeMovieSource({id:1,year:2020}).id,1);
 assert.equal(restarted.store.velvo_resume_sources_p1.entries.m1,undefined);
 assert.deepEqual(restarted.writes,[]);
});

test('M3U selections and unavailable storage retain session-only alternatives',()=>{
 for(const options of [{creds:{type:'m3u',url:'fixture-playlist'}},{storageUnavailable:true}]){
  const s=resumeSetup(options);chooseAlternate(s);advanceAlternate(s);
  assert.equal(s.App.resumeMovieSource({id:1,year:2020}).id,2);
  assert.equal(s.store.velvo_resume_sources_p1,undefined);
  const restarted=resumeSetup({...options,storage:s.store});
  assert.equal(restarted.App.resumeMovieSource({id:1,year:2020}).id,1);
 }
});

test('a source remembered in the session is ignored when the original ID has acquired a conflicting movie identity',()=>{
 const s=resumeSetup();chooseAlternate(s);advanceAlternate(s);
 assert.equal(s.App.resumeMovieSource({id:1,year:2020}).id,2);
 assert.equal(s.App.resumeMovieSource({id:1,year:2021}).id,1);
});

test('invalid persisted source descriptors are ignored even when coercion would resemble an allowed value',()=>{
 for(const malformed of [{ext:['mp4']},{imdbId:['tt1234567']},{id:'2'},{year:'2020'}]){
  const s=resumeSetup();chooseAlternate(s);advanceAlternate(s);
  Object.assign(s.store.velvo_resume_sources_p1.entries.m1,malformed);
  const restarted=resumeSetup({storage:s.store});
  assert.equal(restarted.App.resumeMovieSource({id:1,year:2020}).id,1);
 }
});

test('starting from the beginning and deleting a profile remove the persisted alternate',()=>{
 const s=resumeSetup();chooseAlternate(s);advanceAlternate(s);
 const restarted=resumeSetup({storage:s.store});
 restarted.App.__test.load({kind:'movie',id:1,title:'Fixture',year:'2020',ext:'mp4',resume:false});
 assert.equal(restarted.relays[0].url,'stream-1');
 // Only a start that advances gives up the alternate.
 assert.equal(restarted.store.velvo_resume_sources_p1.entries.m1.id,2);
 advanceStart(restarted);
 assert.equal(restarted.store.velvo_resume_sources_p1.entries.m1,undefined);
 const second=resumeSetup({storage:s.store});chooseAlternate(second);advanceAlternate(second);
 second.App.clearResumeProfile('p1');
 assert.equal(second.App.resumeMovieSource({id:1,year:2020}).id,1);
 assert.equal(resumeSetup({storage:s.store}).App.resumeMovieSource({id:1,year:2020}).id,1);
});

test('a copy chosen from a version menu resumes itself and keeps the alternate verified for it',()=>{
 const s=resumeSetup();chooseAlternate(s);advanceAlternate(s);
 const mapping=JSON.parse(JSON.stringify(s.store.velvo_resume_sources_p1));
 const picked=resumeSetup({storage:s.store});
 assert.equal(picked.App.verifiedMovieSourceId({id:1,year:'2020'}),2);
 assert.equal(picked.App.verifiedMovieSourceId({id:2,year:'2020'}),null);
 picked.App.__test.load({kind:'movie',id:1,title:'Fixture',year:'2020',ext:'mp4',resume:true,pickedCopy:true});
 assert.equal(picked.relays[0].url,'stream-1');
 assert.equal(picked.relays[0].resumeAt,120);
 assert.equal(picked.P.sourceItem,picked.P.item);
 picked.ready();picked.fire('loadedmetadata');advanceAlternate(picked);picked.save(false);
 assert.deepEqual(picked.writes,[['m1',124]]);
 assert.deepEqual(picked.store.velvo_resume_sources_p1,mapping);
 // Without the menu intent, the verified alternate still resumes.
 const later=resumeSetup({storage:s.store});later.start();
 assert.equal(later.relays[0].url,'stream-2');
});

test('a chosen copy that fails at the saved position offers other copies without forgetting its verified alternate',()=>{
 const s=resumeSetup();chooseAlternate(s);advanceAlternate(s);
 const mapping=JSON.parse(JSON.stringify(s.store.velvo_resume_sources_p1));
 const picked=resumeSetup({storage:s.store});
 let lookup;
 picked.App.findResumeCopies=(_item,excluded,cb)=>{lookup=Array.from(excluded);cb(null,[]);};
 picked.App.__test.load({kind:'movie',id:1,title:'Fixture',year:'2020',ext:'mp4',resume:true,pickedCopy:true});
 picked.ready();picked.fire('loadedmetadata');picked.relays[0].invalid(120);
 assert.deepEqual(lookup,[1]);
 assert.equal(picked.P.suspended,true);
 assert.deepEqual(picked.store.velvo_resume_sources_p1,mapping);
 assert.deepEqual(picked.writes,[]);
});

test('reading the verified alternate for a version menu never changes stored or session records',()=>{
 const s=resumeSetup();chooseAlternate(s);advanceAlternate(s);
 const restarted=resumeSetup({storage:s.store}), mapping=JSON.parse(JSON.stringify(s.store.velvo_resume_sources_p1));
 assert.equal(restarted.App.verifiedMovieSourceId({id:1,year:'2021'}),null);
 assert.deepEqual(restarted.store.velvo_resume_sources_p1,mapping);
 assert.equal(restarted.App.verifiedMovieSourceId({id:1,year:'2020'}),2);
 restarted.App.creds={...restarted.App.creds,user:'another-user'};
 assert.equal(restarted.App.verifiedMovieSourceId({id:1,year:'2020'}),null);
 assert.equal(s.App.verifiedMovieSourceId({id:1,year:'2020'}),2);
 assert.equal(s.App.verifiedMovieSourceId({id:1,year:'2021'}),null);
 assert.equal(s.App.resumeMovieSource({id:1,year:2020}).id,2);
});

test('starting a chosen copy from the beginning keeps the alternate verified for it',()=>{
 const s=resumeSetup();chooseAlternate(s);advanceAlternate(s);
 const mapping=JSON.parse(JSON.stringify(s.store.velvo_resume_sources_p1));
 const picked=resumeSetup({storage:s.store,progress:null});
 picked.App.__test.load({kind:'movie',id:1,title:'Fixture',year:'2020',ext:'mp4',resume:false,pickedCopy:true});
 assert.equal(picked.relays[0].url,'stream-1');
 assert.deepEqual(picked.store.velvo_resume_sources_p1,mapping);
 assert.equal(picked.App.verifiedMovieSourceId({id:1,year:'2020'}),2);
 advanceStart(picked);
 assert.deepEqual(picked.store.velvo_resume_sources_p1,mapping);
 // A plain start still forgets it, once it advances.
 picked.App.__test.load({kind:'movie',id:1,title:'Fixture',year:'2020',ext:'mp4',resume:false});
 assert.equal(picked.App.verifiedMovieSourceId({id:1,year:'2020'}),2);
 advanceStart(picked);
 assert.equal(picked.App.verifiedMovieSourceId({id:1,year:'2020'}),null);
});

function pickedResume(s,candidates=[]){
 const picked=resumeSetup({storage:s.store}),lookups=[];
 picked.App.findResumeCopies=(_item,excluded,cb)=>{lookups.push(Array.from(excluded));cb(null,candidates);};
 picked.App.__test.load({kind:'movie',id:1,title:'Fixture',year:'2020',ext:'mp4',resume:true,pickedCopy:true});
 picked.ready();picked.fire('loadedmetadata');
 return {picked,lookups};
}

test('a chosen copy with a native decode or source error at the saved position offers the recovery picker',()=>{
 for(const code of [3,4]){
  const s=resumeSetup();chooseAlternate(s);advanceAlternate(s);
  const mapping=JSON.parse(JSON.stringify(s.store.velvo_resume_sources_p1));
  const {picked,lookups}=pickedResume(s);
  picked.P.usingRelay=false;picked.v.error={code};picked.fire('error');
  assert.deepEqual(lookups,[[1]]);
  assert.equal(picked.P.suspended,true);
  assert.equal(picked.P.resumeAttempt.target,120);
  assert.deepEqual(picked.store.velvo_resume_sources_p1,mapping);
  assert.deepEqual(picked.writes,[]);
 }
 // A plain resume of a movie without an alternate keeps its usual error.
 const plain=resumeSetup();plain.App.findResumeCopies=()=>assert.fail('no picker');
 plain.start();plain.ready();plain.fire('loadedmetadata');plain.P.usingRelay=false;plain.v.error={code:4};plain.fire('error');
 assert.equal(plain.P.suspended,false);
 assert.ok(plain.toasts.some(message=>/hata 4/.test(message)));
});

test('a chosen copy with contradictory Details still plays itself, and its flag reaches only the recovery lookup',()=>{
 const s=resumeSetup(),items=[];
 s.App.findResumeCopies=(item,excluded,cb)=>{items.push(item);cb(null,[]);};
 s.App.__test.load({kind:'movie',id:1,title:'Fixture',year:'2020',ext:'mp4',resume:true,pickedCopy:true,detailsConflict:true});
 assert.equal(s.relays[0].url,'stream-1');
 assert.equal(s.relays[0].resumeAt,120);
 s.ready();s.fire('loadedmetadata');advanceAlternate(s);s.save(false);
 assert.deepEqual(s.writes,[['m1',124]]);
 assert.equal('detailsConflict' in s.saved,false);
 assert.equal('pickedCopy' in s.saved,false);
 const failed=resumeSetup(),seen=[];
 failed.App.findResumeCopies=(item,excluded,cb)=>{seen.push(item.detailsConflict);cb(null,[]);};
 failed.App.__test.load({kind:'movie',id:1,title:'Fixture',year:'2020',ext:'mp4',resume:true,pickedCopy:true,detailsConflict:true});
 failed.ready();failed.fire('loadedmetadata');failed.relays[0].invalid(120);
 assert.deepEqual(seen,[true]);
 assert.equal(failed.P.suspended,true);
 assert.equal(failed.saved.t,120);
 assert.equal(Object.keys(failed.choices).filter(key=>/^resume-copy-\d/.test(key)).length,0);
});

test('a chosen copy whose retries run out offers the recovery picker and keeps its saved place',()=>{
 const s=resumeSetup();chooseAlternate(s);advanceAlternate(s);
 const mapping=JSON.parse(JSON.stringify(s.store.velvo_resume_sources_p1));
 const {picked,lookups}=pickedResume(s);
 for(let i=0;i<3;i++){picked.v.error={code:2};picked.fire('error');picked.run();}
 assert.deepEqual(lookups,[[1]]);
 assert.equal(picked.P.suspended,true);
 assert.deepEqual(picked.store.velvo_resume_sources_p1,mapping);
 assert.deepEqual(picked.writes,[]);
 assert.equal(picked.saved.t,120);
});

test('a failed picker copy forgets the chosen copy\'s alternate only when that alternate is what failed',()=>{
 const s=resumeSetup();chooseAlternate(s);advanceAlternate(s);
 const mapping=JSON.parse(JSON.stringify(s.store.velvo_resume_sources_p1));
 // An unrelated candidate fails: the verified alternate 2 stays.
 const other=pickedResume(s,[{id:3,ext:'mp4',title:'Fixture',year:'2020',badges:[]}]);
 other.picked.relays[0].invalid(120);
 other.picked.choices['resume-copy-0']();other.picked.ready();other.picked.fire('loadedmetadata');
 assert.equal(other.picked.relays.at(-1).url,'stream-3');
 other.picked.relays.at(-1).invalid(120);
 assert.deepEqual(other.lookups,[[1],[1,3]]);
 assert.deepEqual(other.picked.store.velvo_resume_sources_p1,mapping);
 // The verified alternate itself fails: it is forgotten.
 const same=pickedResume(s,[{id:2,ext:'mp4',title:'Fixture',year:'2020',badges:[]}]);
 same.picked.relays[0].invalid(120);
 same.picked.choices['resume-copy-0']();same.picked.ready();same.picked.fire('loadedmetadata');
 same.picked.relays.at(-1).invalid(120);
 assert.equal(same.picked.App.verifiedMovieSourceId({id:1,year:'2020'}),null);
});

test('session evidence follows confirmed clock movement and keeps the verified fallback separate',()=>{
 const s=resumeSetup();
 assert.equal(s.App.movieWorkedOrder({id:2}),0);
 chooseAlternate(s);
 assert.equal(s.App.movieWorkedOrder({id:2}),0);
 advanceAlternate(s);
 assert.ok(s.App.movieWorkedOrder({id:2})>0);
 assert.equal(s.App.movieWorkedOrder({id:1}),0);
 // The chosen copy 1 then advances at its own saved position.
 s.App.__test.load({kind:'movie',id:1,title:'Fixture',year:'2020',ext:'mp4',resume:true,pickedCopy:true});
 assert.equal(s.relays.at(-1).url,'stream-1');
 assert.equal(s.relays.at(-1).resumeAt,120);
 s.ready();s.fire('loadedmetadata');
 s.fire('playing');s.fire('seeked');
 assert.equal(s.App.movieWorkedOrder({id:1}),0);
 s.v.currentTime=120;advanceAlternate(s);
 assert.ok(s.App.movieWorkedOrder({id:1})>s.App.movieWorkedOrder({id:2}));
 assert.equal(s.App.verifiedMovieSourceId({id:1,year:'2020'}),2);
 // From the beginning, the clock must move, not just report playing.
 s.App.__test.load({kind:'movie',id:3,title:'Other',year:'2021',ext:'mp4',resume:false});
 s.ready();s.v.currentTime=0;s.fire('loadedmetadata');s.fire('playing');s.fire('timeupdate');
 assert.equal(s.App.movieWorkedOrder({id:3}),0);
 s.v.currentTime=0.5;s.fire('timeupdate');
 assert.ok(s.App.movieWorkedOrder({id:3})>s.App.movieWorkedOrder({id:1}));
 // Nothing is stored, and the evidence belongs to this account and profile.
 assert.equal(JSON.stringify(s.store).includes('worked'),false);
 s.App.profileId='p2';
 assert.equal(s.App.movieWorkedOrder({id:3}),0);
 s.App.profileId='p1';
 assert.equal(s.App.movieWorkedOrder({id:3}),0);
});

test('a seek from the beginning never counts as advancement until two samples after it',()=>{
 const s=resumeSetup();
 s.App.__test.load({kind:'movie',id:3,title:'Other',year:'2021',ext:'mp4',resume:false});
 s.ready();s.v.currentTime=0;s.fire('loadedmetadata');s.fire('playing');
 s.v.currentTime=10;s.fire('timeupdate');
 // The native element may not report seeking on its next timeupdate.
 s.fire('seeking');s.v.currentTime=60;s.fire('timeupdate');
 assert.equal(s.App.movieWorkedOrder({id:3}),0);
 s.fire('seeked');s.v.currentTime=60.1;s.fire('timeupdate');
 assert.equal(s.App.movieWorkedOrder({id:3}),0);
 s.v.currentTime=60.4;s.fire('timeupdate');
 assert.ok(s.App.movieWorkedOrder({id:3})>0);
});

const episode=(seriesId,id,resume=true)=>({kind:'series',id,ext:'mp4',title:'Saga',seriesId,season:1,epNum:2,epTitle:'Two',resume});

test('an episode whose clock advances marks its series listing for this session only, apart from movies',()=>{
 const s=resumeSetup();
 // A resumed episode: playing and seeked alone are not evidence.
 s.App.__test.load(episode(200,9001));
 assert.equal(s.relays.at(-1).url,'stream-9001');
 s.ready();s.fire('loadedmetadata');s.fire('playing');s.fire('seeked');
 assert.equal(s.App.seriesWorkedOrder({id:200}),0);
 s.v.currentTime=120;advanceAlternate(s);
 assert.ok(s.App.seriesWorkedOrder({id:200})>0);
 // Episode and movie IDs never stand in for the listing or each other.
 assert.equal(s.App.seriesWorkedOrder({id:9001}),0);
 assert.equal(s.App.movieWorkedOrder({id:200}),0);
 assert.equal(s.App.movieWorkedOrder({id:9001}),0);
 // An episode from the beginning of another listing needs forward clock movement.
 s.App.__test.load(episode(201,9101,false));
 s.ready();s.v.currentTime=0;s.fire('loadedmetadata');s.fire('playing');s.fire('timeupdate');
 assert.equal(s.App.seriesWorkedOrder({id:201}),0);
 s.v.currentTime=0.5;s.fire('timeupdate');
 assert.ok(s.App.seriesWorkedOrder({id:201})>s.App.seriesWorkedOrder({id:200}));
 // A movie advancing with the same number marks only the movie.
 s.App.__test.load({kind:'movie',id:200,title:'Film',year:'2021',ext:'mp4',resume:false});
 s.ready();s.v.currentTime=0;s.fire('loadedmetadata');s.fire('timeupdate');s.v.currentTime=0.5;s.fire('timeupdate');
 assert.ok(s.App.movieWorkedOrder({id:200})>0);
 assert.ok(s.App.seriesWorkedOrder({id:201})>s.App.seriesWorkedOrder({id:200}));
 // Nothing is stored, and the evidence belongs to this account and profile.
 assert.equal(JSON.stringify(s.store).includes('worked'),false);
 assert.deepEqual(s.writes.filter(([key])=>key.charAt(0)==='s'),[]);
 s.App.profileId='p2';
 assert.equal(s.App.seriesWorkedOrder({id:201}),0);
 s.App.profileId='p1';
 assert.equal(s.App.seriesWorkedOrder({id:201}),0);
});

test('a series listing is not marked when its episode never advances, is only seeked, or fails',()=>{
 const s=resumeSetup({progress:null});
 s.App.__test.load(episode(300,9201,false));
 s.ready();s.v.currentTime=0;s.fire('loadedmetadata');s.fire('playing');s.fire('timeupdate');
 s.fire('seeking');s.v.currentTime=60;s.fire('timeupdate');
 s.fire('seeked');s.v.currentTime=60.1;s.fire('timeupdate');
 assert.equal(s.App.seriesWorkedOrder({id:300}),0);
 s.v.paused=true;s.v.currentTime=61;s.fire('timeupdate');
 assert.equal(s.App.seriesWorkedOrder({id:300}),0);
 s.App.__test.load(episode(301,9301,false));
 s.ready();s.v.currentTime=0;s.fire('loadedmetadata');s.v.error={code:4};s.fire('timeupdate');s.v.currentTime=1;s.fire('timeupdate');
 assert.equal(s.App.seriesWorkedOrder({id:301}),0);
 // An episode item without its listing ID marks nothing.
 s.v.error=null;
 s.App.__test.load({...episode(null,9401,false),seriesId:undefined});
 s.ready();s.v.currentTime=0;s.fire('loadedmetadata');s.fire('timeupdate');s.v.currentTime=1;s.fire('timeupdate');
 assert.equal(s.App.seriesWorkedOrder({id:9401}),0);
});

test('a file header that arrives for a former profile starts no index scan, while another reader of that file still gets its tracks',()=>{
 for(const shared of [false,true]){
  const requests=[],scans=[],relays=[],read=[];
  class XHR{open(method,url){this.url=url;requests.push(this);}send(){}setRequestHeader(){}overrideMimeType(){}abort(){this.aborted=true;}}
  const App={screens:{},profileId:'p1',log(){},streamUrl(){return 'stream';},esc:x=>x};
  const code=fs.readFileSync('app/js/player.js','utf8').replace('}(App));','updateBar=labels=showControls=function(){};App.__test={load:load,P:P};}(App));');
  vm.runInNewContext(code,{App,window:{},Uint8Array,XMLHttpRequest:XHR,clearTimeout});
  App.frontMoov=()=>({offset:32,size:1e6});
  App.probeMP4=(url,cb)=>{scans.push(cb);return ()=>{};};
  App.openVodRelay=(url)=>{relays.push(url);return ()=>{};};
  const P=App.__test.P;
  P.title={};P.sub={};P.spin={classList:{remove(){}}};
  P.v={src:null,pause(){},removeAttribute(){},load(){},play(){}};
  App.__test.load({kind:'movie',title:'Fixture',ext:'avi'});
  if(shared) App.probe('stream','avi',tracks=>read.push(tracks));
  App.profileId='p2';
  requests[0].status=200;
  requests[0].responseText=String.fromCharCode(0,0,0,16,102,116,121,112,...Array(24).fill(0));
  requests[0].onload();
  assert.deepEqual([requests.length,relays.length,scans.length,P.v.src],[1,0,shared?1:0,null]);
  if(!shared) continue;
  scans[0]({status:'tamam',container:'mp4',audio:[],subs:[]});
  assert.equal(read.length,1);
  assert.equal(P.probe,null);
  assert.equal(P.v.src,null);
 }
});
