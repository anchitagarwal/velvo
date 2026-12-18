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
