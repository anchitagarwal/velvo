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
 const url='http://127.0.0.1:1282/'+'0'.repeat(48);
 vm.runInNewContext(fs.readFileSync('app/js/vod-relay.js','utf8'),{
   App:A,window:{webOS:{service}},navigator:{userAgent:'test'},
   setTimeout(fn){timers.add(fn);return fn;},clearTimeout(fn){timers.delete(fn);}
 });
 return {A,url,requests,scans,remembered,timers};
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
