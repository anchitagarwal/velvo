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
 const page={entry:{name:'home'}};
 A.router={top:()=>page.entry};
 const window={webOS:{service},__velvoStartup:[]};
 const url='http://127.0.0.1:1282/'+'0'.repeat(48);
 vm.runInNewContext(fs.readFileSync('app/js/vod-relay.js','utf8'),{
   App:A,window,navigator:{userAgent:'test'},
   setTimeout(fn){timers.add(fn);return fn;},clearTimeout(fn){timers.delete(fn);}
 });
 return {A,url,requests,scans,remembered,timers,window,page};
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
