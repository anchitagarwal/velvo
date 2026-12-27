const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');

function setup() {
 const requests=[],scans=[],remembered=[],timers=new Set();
 const A={log(){},rememberProbe(url,tracks){remembered.push(tracks);},readRelayTracks(url,kind,cb){
   const scan={url,cb};scans.push(scan);return ()=>{scan.canceled=true;};
 }};
 const service={request(uri,opts){
   requests.push(opts);
   return {cancel(){opts.canceled=true;}};
 }};
 const page={entry:{name:'home'}},clock={now:1000};
 A.router={top:()=>page.entry};
 A.startupNow=()=>clock.now;
 const window={webOS:{service},__velvoStartup:[]};
 const url='http://127.0.0.1:1282/'+'0'.repeat(48);
 vm.runInNewContext(fs.readFileSync('app/js/vod-relay.js','utf8'),{
   App:A,window,navigator:{userAgent:'test'},
   setTimeout(fn){timers.add(fn);return fn;},clearTimeout(fn){timers.delete(fn);}
 });
 return {A,url,requests,scans,remembered,timers,window,page,clock};
}
for (const phase of ['opening','scanning','ready']) test('play takes over '+phase+' relay without closing or starting twice',()=>{
 const {A,url,requests,scans,timers}=setup();
 const seen=[];
 const stop=A.warmVod('movie',100,()=>{});
 if (phase!=='opening') requests[0].onSuccess({url});
 if (phase==='ready') scans[0].cb({status:'tamam'});
 const leave=A.openVodRelay('movie','mp4',u=>seen.push(u),true,100);
 stop();
 if (phase==='opening') requests[0].onSuccess({url});
 assert.deepEqual(seen,[url]);
 assert.equal(requests.length,1);
 assert.ok(!requests[0].canceled);
 if (phase==='scanning') scans[0].cb({status:'tamam'});
 assert.deepEqual(seen,[url]);
 leave();
 assert.equal(requests[0].canceled,true);
 assert.equal(timers.size,0);
});
test('switching titles cancels prepared bytes, stale callbacks cannot play the wrong movie',()=>{
 const {A,url,requests,scans}=setup();
 const stop=A.warmVod('one',45,()=>assert.fail());
 requests[0].onSuccess({url});
 const leave=A.openVodRelay('two','mp4',()=>{},true);
 assert.equal(requests[0].canceled,true);
 assert.equal(scans[0].canceled,true);
 stop();scans[0].cb({status:'tamam'});
 assert.ok(!requests[1].canceled);
 leave();
});

test('a warmed regular MP4 relay preserves the non-front index classification when handed off',()=>{
 const {A,url,requests,scans,remembered}=setup();
 const selected=[];
 A.warmVod('movie',0,()=>{});
 requests[0].onSuccess({url,container:'mp4',frontIndexed:false});
 scans[0].cb({status:'tamam',container:'mp4'});
 assert.equal(remembered[0].frontIndex,false);
 // Once the scan is cached as a tail index, playback requests a regular relay.
 const leave=A.openVodRelay('movie','mp4',(...args)=>selected.push(args));
 assert.deepEqual(selected,[[url,false,'mp4',false]]);
 assert.equal(requests.length,1);
 leave();
});

test('claiming a tail-indexed relay cancels an unfinished browsing scan before playback',()=>{
 const {A,url,requests,scans}=setup();
 A.warmVod('movie',0,()=>{});
 requests[0].onSuccess({url,container:'mp4',frontIndexed:false});
 let selected;
 const leave=A.openVodRelay('movie','mp4',source=>{selected=source;},true);
 assert.equal(selected,url);
 assert.equal(scans[0].canceled,true);
 assert.equal(requests.length,1);
 assert.equal(requests[0].canceled,undefined);
 leave();
});

test('records only the allowlisted index measurements on the active player startup',()=>{
 const {A,url,requests,page,window}=setup();
 page.entry={name:'player'};
 const startup={};window.__velvoStartup.push(startup);
 const args=[];
 const leave=A.openVodRelay('private movie','mp4',(...values)=>args.push(values),true,100);
 requests[0].onSuccess({url,container:'mp4',frontIndexed:true,cacheHit:false,partialCacheHit:true,
   indexTotalBytes:10000,indexInitialBytes:6000,mediaTotalBytes:500000000,privateField:'secret'});
 assert.deepEqual(args,[[url,false,'mp4',true]]);
 assert.deepEqual(JSON.parse(JSON.stringify(startup.mp4Relay)),{
   partialCacheHit:1,indexTotalBytes:10000,indexInitialBytes:6000,mediaTotalBytes:500000000,
   cacheHit:0,warmClaim:0,frontIndexed:1
 });
 leave();
});

for (const phase of ['opening','ready']) test('index diagnostics wait for a playback claim of the '+phase+' browsing warm-up',()=>{
 const {A,url,requests,scans,page,window}=setup();
 const previous={};window.__velvoStartup.push(previous);
 const response={url,container:'mp4',frontIndexed:true,cacheHit:true,partialCacheHit:false,
   indexTotalBytes:10000,indexInitialBytes:10000,mediaTotalBytes:500000000};
 A.warmVod('one',100,()=>{});
 if (phase==='ready') {
   requests[0].onSuccess(response);
   scans[0].cb({status:'tamam',container:'mp4'});
 }
 assert.equal(previous.mp4Relay,undefined);
 page.entry={name:'player'};
 const startup={};window.__velvoStartup.push(startup);
 const leave=A.openVodRelay('one','mp4',()=>{},true,100);
 if (phase==='opening') requests[0].onSuccess(response);
 assert.equal(previous.mp4Relay,undefined);
 assert.equal(startup.mp4Relay.warmClaim,1);
 assert.equal(startup.mp4Relay.indexInitialBytes,10000);
 assert.equal(startup.mp4Relay.cacheHit,1);
 leave();
});

test('a stale relay and an unrelated browsing job cannot attach diagnostics to a later startup',()=>{
 const {A,url,requests,page,window}=setup();
 page.entry={name:'player'};
 const original={};window.__velvoStartup.push(original);
 const leave=A.openVodRelay('one','mp4',()=>{},true);
 const latest={};window.__velvoStartup.push(latest);
 requests[0].onSuccess({url,container:'mp4',indexTotalBytes:100});
 assert.equal(original.mp4Relay,undefined);
 assert.equal(latest.mp4Relay,undefined);
 leave();
});

test('malformed index values are never retained in startup diagnostics',()=>{
 const {A,url,requests,page,window}=setup();
 page.entry={name:'player'};
 const startup={};window.__velvoStartup.push(startup);
 const leave=A.openVodRelay('one','mp4',()=>{},true);
 requests[0].onSuccess({url,container:'mp4',frontIndexed:true,partialCacheHit:'private',
   indexTotalBytes:100,indexInitialBytes:101,mediaTotalBytes:Infinity});
 assert.deepEqual(JSON.parse(JSON.stringify(startup.mp4Relay)),{indexTotalBytes:100,cacheHit:0,warmClaim:0,frontIndexed:1});
 leave();
});

for (const phase of ['direct', 'opening', 'ready']) test('invalid resume reaches only the active '+phase+' relay subscriber',()=>{
 const {A,url,requests,scans}=setup();
 const events=[], ready=[];
 if (phase!=='direct') A.warmVod('movie',100,()=>{});
 if (phase==='ready') {
  requests[0].onSuccess({url,container:'mp4',frontIndexed:true});
  scans[0].cb({status:'tamam',container:'mp4'});
 }
 const leave=A.openVodRelay('movie','mp4',source=>ready.push(source),true,100,time=>events.push(time));
 if (phase!=='ready') requests[0].onSuccess({url,container:'mp4',frontIndexed:true});
 requests[0].onSuccess({returnValue:true,event:'invalidResume',resumeAt:100});
 assert.deepEqual(ready,[url]);
 assert.deepEqual(events,[100]);
 leave();
 requests[0].onSuccess({returnValue:true,event:'invalidResume',resumeAt:100});
 assert.deepEqual(events,[100]);
});

test('a warm relay for a different resume target is replaced at playback',()=>{
 const {A,url,requests}=setup();
 A.warmVod('movie',100,()=>{});
 requests[0].onSuccess({url,container:'mp4'});
 const leave=A.openVodRelay('movie','mp4',()=>{},true,125);
 assert.equal(requests[0].canceled,true);
 assert.equal(requests.length,2);
 assert.equal(requests[1].parameters.warmSeconds,125);
 leave();
});

for (const phase of ['direct','claimed']) test('a saved MP4 resume retries an opening timeout once for '+phase+' playback',()=>{
 const {A,url,requests,timers}=setup();const seen=[];
 if (phase==='claimed') A.warmVod('movie',100,()=>assert.fail('A claimed warm relay belongs to playback'));
 const leave=A.openVodRelay('movie','mp4',source=>seen.push(source),true,100);
 const timeout=()=>{const timer=Array.from(timers).at(-1);timers.delete(timer);timer();};
 timeout();
 assert.equal(requests[0].canceled,true);
 assert.equal(requests.length,2);
 assert.equal(requests[1].parameters.warmSeconds,100);
 requests[0].onSuccess({url,container:'mp4'});
 assert.deepEqual(seen,[]);
 if (phase==='direct') requests[1].onSuccess({url,container:'mp4'});
 else timeout();
 assert.deepEqual(seen,phase==='direct'?[url]:[null]);
 assert.equal(requests.length,2);
 leave();
 assert.equal(requests[1].canceled,true);
});

test('canceling a timed-out MP4 resume retry ignores all stale service responses',()=>{
 const {A,url,requests,timers}=setup();const seen=[];
 const leave=A.openVodRelay('movie','mp4',source=>seen.push(source),true,100);
 const timer=Array.from(timers).at(-1);timers.delete(timer);timer();
 assert.equal(requests.length,2);
 leave();
 requests.forEach(req=>req.onSuccess({url,container:'mp4'}));
 assert.deepEqual(seen,[]);
 assert.equal(timers.size,0);
});

test('an ordinary VOD relay opening timeout goes directly to the usual fallback',()=>{
 const {A,requests,timers}=setup();const seen=[];
 const leave=A.openVodRelay('movie','mp4',source=>seen.push(source),true,0);
 const timer=Array.from(timers).at(-1);timers.delete(timer);timer();
 assert.equal(requests.length,1);assert.deepEqual(seen,[null]);
 leave();
});

function startupRecord(window){
 const marks=[],record={};
 Object.defineProperty(record,'mark',{value:(name,stamp)=>marks.push([name,stamp])});
 window.__velvoStartup.push(record);
 return marks;
}
const milestone=name=>({returnValue:true,event:'startup',milestone:name});

test('relay milestones reach only the active startup after the relay is ready',()=>{
 const {A,url,requests,page,window,clock}=setup();
 page.entry={name:'player'};
 const marks=startupRecord(window);
 const leave=A.openVodRelay('movie','mp4',()=>{},true,100);
 requests[0].onSuccess(milestone('indexFilled'));
 clock.now=1300;requests[0].onSuccess({url,container:'mp4',frontIndexed:true});
 clock.now=1400;requests[0].onSuccess(milestone('indexDemand'));
 clock.now=1500;requests[0].onSuccess(milestone('indexFillStart'));
 clock.now=1600;requests[0].onSuccess({returnValue:true,event:'buffered'});
 requests[0].onSuccess(milestone('private'));
 requests[0].onSuccess(milestone('constructor'));
 requests[0].onSuccess(milestone('request'));
 requests[0].onSuccess(milestone('ready'));
 clock.now=1700;requests[0].onSuccess(milestone('resumeAccepted'));
 // A cold open: the subscription request, its ready result, then demand.
 assert.deepEqual(marks,[['request',1000],['ready',1300],['indexDemand',1400],['indexFillStart',1500],
   ['preparedHit',1600],['resumeAccepted',1700]]);
 startupRecord(window);
 requests[0].onSuccess(milestone('preparedEnd'));
 assert.equal(marks.length,6);
 leave();
 window.__velvoStartup.pop();
 requests[0].onSuccess(milestone('preparedEnd'));
 assert.equal(marks.length,6);
});

test('browsing milestones are replayed with their original stamps only to the matching playback claim',()=>{
 const {A,url,requests,scans,page,window,clock}=setup();
 A.warmVod('movie',100,()=>{});
 clock.now=1050;requests[0].onSuccess({url,container:'mp4',frontIndexed:true});
 clock.now=1100;requests[0].onSuccess(milestone('indexFillStart'));
 clock.now=1200;requests[0].onSuccess(milestone('indexFilled'));
 scans[0].cb({status:'tamam',container:'mp4'});
 page.entry={name:'player'};
 const marks=startupRecord(window);
 clock.now=2000;
 const leave=A.openVodRelay('movie','mp4',()=>{},true,100);
 // The claim keeps the real browsing request and ready stamps from before Play.
 assert.deepEqual(marks,[['request',1000],['ready',1050],['indexFillStart',1100],['indexFilled',1200]]);
 clock.now=2500;requests[0].onSuccess(milestone('resumeDemand'));
 assert.deepEqual(marks.at(-1),['resumeDemand',2500]);
 leave();
 requests[0].onSuccess(milestone('resumeAccepted'));
 assert.equal(marks.length,5);
});

test('a replaced browsing relay or a timed-out first subscription cannot mark playback',()=>{
 const {A,url,requests,page,window,timers}=setup();
 A.warmVod('one',100,()=>{});
 requests[0].onSuccess({url,container:'mp4'});
 requests[0].onSuccess(milestone('indexFilled'));
 page.entry={name:'player'};
 const marks=startupRecord(window);
 const leave=A.openVodRelay('two','mp4',()=>{},true,100);
 requests[0].onSuccess(milestone('indexFillStart'));
 assert.deepEqual(marks,[]);
 const timer=Array.from(timers).at(-1);timers.delete(timer);timer();
 assert.equal(requests.length,3);
 requests[1].onSuccess({url,container:'mp4'});
 requests[1].onSuccess(milestone('resumeDemand'));
 assert.deepEqual(marks,[]);
 requests[2].onSuccess({url,container:'mp4'});
 requests[2].onSuccess(milestone('resumeDemand'));
 assert.deepEqual(marks.map(m=>m[0]),['request','ready','resumeDemand']);
 leave();
});

test('a full index hit still reports the opening request and ready stamps',()=>{
 const {A,url,requests,page,window,clock}=setup();
 page.entry={name:'player'};
 const marks=startupRecord(window);
 clock.now=2000;
 const leave=A.openVodRelay('movie','mp4',()=>{},true,100);
 clock.now=2600;requests[0].onSuccess({url,container:'mp4',frontIndexed:true,cacheHit:true});
 clock.now=2700;requests[0].onSuccess({url,container:'mp4'});
 assert.deepEqual(marks,[['request',2000],['ready',2600]]);
 leave();
});

test('after a timeout only the retried subscription reports its request and ready stamps',()=>{
 const {A,url,requests,page,window,timers,clock}=setup();
 page.entry={name:'player'};
 const marks=startupRecord(window);
 clock.now=2000;
 const leave=A.openVodRelay('movie','mp4',()=>{},true,100);
 clock.now=8000;
 const timer=Array.from(timers).at(-1);timers.delete(timer);timer();
 assert.equal(requests.length,2);
 clock.now=8100;requests[0].onSuccess({url,container:'mp4'});
 assert.deepEqual(marks,[]);
 clock.now=9200;requests[1].onSuccess({url,container:'mp4'});
 assert.deepEqual(marks,[['request',8000],['ready',9200]]);
 leave();
});

function fullRecord(window){
 const calls=[],record={};
 ['mark','attempt','delivery'].forEach(name=>Object.defineProperty(record,name,{value:(...args)=>calls.push([name,...args])}));
 window.__velvoStartup.push(record);
 return calls;
}
const delivery=(phase,values)=>({returnValue:true,event:'delivery',phase,...values});

test('every subscription attempt and timeout is recorded while request and ready stay with the successful one',()=>{
 const {A,url,requests,page,window,timers,clock}=setup();
 page.entry={name:'player'};
 const calls=fullRecord(window);
 clock.now=2000;
 const leave=A.openVodRelay('movie','mp4',()=>{},true,100);
 // Delivery before ready and from the timed-out subscription never counts.
 requests[0].onSuccess(delivery('index',{reads:1}));
 clock.now=8000;
 const timer=Array.from(timers).at(-1);timers.delete(timer);timer();
 clock.now=8100;requests[0].onSuccess({url,container:'mp4'});
 requests[0].onSuccess(delivery('index',{reads:2}));
 clock.now=9200;requests[1].onSuccess({url,container:'mp4'});
 clock.now=9300;requests[1].onSuccess(delivery('index',{reads:8,gapMs:280}));
 requests[1].onSuccess(delivery('private',{reads:3}));
 requests[1].onSuccess(delivery('constructor',{reads:3}));
 clock.now=9400;requests[1].onSuccess(milestone('refillDemand'));
 assert.deepEqual(calls.map(call=>call[0]==='delivery'?call.slice(0,2):call),[['attempt','attempt',2000],['attempt','timeout',8000],
   ['attempt','attempt',8000],['mark','request',8000],['mark','ready',9200],['delivery','index'],['mark','refillDemand',9400]]);
 assert.equal(calls[5][2].reads,8);
 assert.equal(calls[5][2].gapMs,280);
 leave();
 requests[1].onSuccess(delivery('refill',{bytes:1}));
 requests[1].onSuccess(milestone('refillStart'));
 assert.equal(calls.length,7);
});

test('an ordinary relay timeout records the failed attempt before the direct fallback',()=>{
 const {A,requests,page,window,timers,clock}=setup();
 page.entry={name:'player'};
 const calls=fullRecord(window),seen=[];
 clock.now=3000;
 const leave=A.openVodRelay('movie','mp4',source=>seen.push(source),true,0);
 clock.now=9000;
 const timer=Array.from(timers).at(-1);timers.delete(timer);timer();
 requests[0].onFailure({returnValue:false,reason:'unavailable'});
 assert.deepEqual(seen,[null]);
 assert.deepEqual(calls,[['attempt','attempt',3000],['attempt','timeout',9000]]);
 leave();
});

test('a claimed browsing relay replays its attempt with the browsing stamp, then marks the claim and later delivery',()=>{
 const {A,url,requests,scans,page,window,clock}=setup();
 clock.now=1000;A.warmVod('movie',100,()=>{});
 clock.now=1050;requests[0].onSuccess({url,container:'mp4',frontIndexed:true});
 scans[0].cb({status:'tamam',container:'mp4'});
 page.entry={name:'player'};
 const calls=fullRecord(window);
 clock.now=2000;
 const leave=A.openVodRelay('movie','mp4',()=>{},true,100);
 assert.deepEqual(calls,[['attempt','attempt',1000],['mark','request',1000],['mark','ready',1050],['attempt','claim',2000]]);
 clock.now=2500;requests[0].onSuccess(delivery('refill',{crossed:0,bytes:4096}));
 assert.deepEqual(calls.at(-1).slice(0,2),['delivery','refill']);
 assert.equal(calls.at(-1)[2].bytes,4096);
 leave();
});

for (const change of ['profileId','creds']) for (const outcome of ['ready','timeout','failure']) test('a relay '+outcome+' for a former '+(change==='creds'?'account':'profile')+' is closed, neither retried nor reported',()=>{
 const {A,url,requests,timers,window,page}=setup();
 A.creds={};A.profileId='p1';
 page.entry={name:'player'};
 startupRecord(window);
 const leave=A.openVodRelay('movie','mp4',()=>assert.fail('the former owner has no player'),true,100,()=>assert.fail());
 A[change]=change==='creds'?{}:'p2';
 if (outcome==='ready') requests[0].onSuccess({url,container:'mp4'});
 else if (outcome==='failure') requests[0].onFailure({});
 else {const timer=Array.from(timers).at(-1);timers.delete(timer);timer();}
 requests[0].onSuccess({event:'invalidResume',resumeAt:100});
 assert.equal(requests.length,1);
 assert.equal(requests[0].canceled,true);
 assert.equal(window.__velvoStartup[0].mp4Relay,undefined);
 assert.equal(timers.size,0);
 leave();
});
