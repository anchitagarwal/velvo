const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {openRelay} = require('../service/vod-relay');

test('refreshes a redirected URL and continues the same downstream response at the next byte', async (t) => {
  const content = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');
  const requests = [];
  let sequence = 0;
  const origin = http.createServer((req, res) => {
    requests.push([req.url, req.headers.range]);
    if (req.url === '/movie') {
      res.writeHead(302, {Location: '/signed/' + ++sequence}).end();
      return;
    }
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
    const start = Number(m[1]), end = Math.min(m[2] ? Number(m[2]) : content.length - 1, content.length - 1);
    res.writeHead(206, {'Content-Range': `bytes ${start}-${end}/${content.length}`, 'Content-Length': end-start+1});
    if (req.url === '/signed/2') {
      res.write(content.subarray(start, start+5));
      setTimeout(() => res.destroy(), 20);
    } else {
      res.end(content.subarray(start, end+1));
    }
  });
  await new Promise(r => origin.listen(0, '127.0.0.1', r));
  t.after(() => origin.close());
  const resumed = [];
  const relay = await openRelay('http://127.0.0.1:' + origin.address().port + '/movie', 'video/x-matroska', () => resumed.push(true));
  t.after(relay.close);
  const response = await fetch(relay.url, {headers: {Range:'bytes=4-24'}});
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('Content-Range'), 'bytes 4-24/36');
  assert.equal(await response.text(), content.subarray(4,25).toString());
  assert.deepEqual(requests, [
    ['/movie','bytes=0-0'], ['/signed/1','bytes=0-0'],
    ['/movie','bytes=4-24'], ['/signed/2','bytes=4-24'],
    ['/movie','bytes=9-24'], ['/signed/3','bytes=9-24']
  ]);
  assert.equal(resumed.length, 1);
  const invalid = await fetch(relay.url, {headers: {Range:'bytes=90-'}});
  assert.equal(invalid.status, 416);
  assert.equal(requests.length, 6);
});

test('refreshes a rejected CDN redirect and serves complete ranges capped by the CDN', async (t) => {
  const content = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');
  let sequence = 0;
  const origin = http.createServer((req, res) => {
    if (req.url === '/movie') {
      res.writeHead(302, {Location: '/signed/' + ++sequence}).end();
      return;
    }
    if (req.url === '/signed/2') { res.writeHead(403).end(); return; }
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
    const start = Number(first), end = Math.min(Number(last), start + 3);
    res.writeHead(206, {'Content-Range': `bytes ${start}-${end}/${content.length}`, 'Content-Length': end-start+1});
    res.end(content.subarray(start, end+1));
  });
  await new Promise(r => origin.listen(0, '127.0.0.1', r));
  t.after(() => origin.close());
  const relay = await openRelay('http://127.0.0.1:' + origin.address().port + '/movie', 'video/x-matroska');
  t.after(relay.close);
  const response = await fetch(relay.url, {headers: {Range:'bytes=4-24'}});
  assert.equal(response.headers.get('Content-Range'), 'bytes 4-24/36');
  assert.equal(await response.text(), content.subarray(4,25).toString());
  assert.equal(sequence, 8);
});

function movieFile(indexSize=120000) {
 const content=Buffer.alloc(indexSize+80000,0x41);
 content.writeUInt32BE(24,0);
 content.write('ftyp',4);
 content.writeUInt32BE(indexSize,24);
 content.write('moov',28);
 content.writeUInt32BE(content.length-indexSize-24,indexSize+24);
 content.write('mdat',indexSize+28);
 content.fill(0x42,indexSize+32);
 return content;
}

async function fixture(t,content,options={}) {
 const reads=[], originRequests=[];
 const origin=http.createServer((req,res)=>{
   if(req.url==='/movie'){originRequests.push(req.headers.range);res.writeHead(302,{Location:'/signed'}).end();return;}
   const [,a,b]=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
   const start=+a,end=b?+b:content.length-1;
   reads.push([start,end]);
   res.writeHead(206,{'Content-Range':'bytes '+a+'-'+end+'/'+content.length,'Content-Length':end-start+1});
   if(options.pauseAt && reads.length===1){
     // A slow first transfer remains open until the viewer leaves.
     res.write(content.subarray(0,options.pauseAt));
   } else if(options.pauseAt && reads.length===3){
     const split=Math.min(start+65536,end+1);
     res.write(content.subarray(start,split));
     setTimeout(()=>res.end(content.subarray(split,end+1)),60);
   } else if(options.slow && reads.length===1){
     res.write(content.subarray(0,72000));
     setTimeout(()=>res.end(content.subarray(72000)),90);
   } else if(options.dropPrepared && reads.length===2){
     // The prepared range sends headers, then disconnects before any bytes.
     res.flushHeaders();
     setTimeout(()=>res.destroy(),options.dropPrepared);
   } else if(options.drop && reads.length===1){
     res.write(content.subarray(0,74000));
     setTimeout(()=>res.destroy(),50);
   } else {
     res.write(content.subarray(start,Math.min(start+19,end+1)));
     setImmediate(()=>res.end(content.subarray(start+19,end+1)));
   }
 });
 await new Promise(r=>origin.listen(0,'127.0.0.1',r));
 t.after(()=>origin.close());
 return {reads,originRequests,async open(){
   const relay=await openRelay('http://127.0.0.1:'+origin.address().port+'/movie','video/mp4',null,'Velvo',{fastStart:true,warmSeconds:options.warmSeconds,onHit:options.onHit,onStartup:options.onStartup});
   t.after(relay.close);
   return relay;
 }};
}
async function read(relay,range) {
 const r=await fetch(relay.url,range?{headers:{Range:'bytes='+range}}:{});
 assert.equal(r.status,range?206:200);
 return Buffer.from(await r.arrayBuffer());
}
// Delivery marks follow the relay's response finishing, which can come
// just after the client has read the last byte.
async function marks(list,expected) {
 for(let n=0;n<100&&list.length<expected.length;n++) await new Promise(r=>setTimeout(r,5));
 assert.deepEqual(list,expected);
}

test('MP4 first response feeds native playback and local track reads, then validates a replay',async t=>{
 const data=movieFile(),f=await fixture(t,data);
 const cold=await f.open();
 assert.equal(cold.cacheHit,false);
 assert.deepEqual(await read(cold,'0-1'),data.subarray(0,2));
 assert.deepEqual(await read(cold),data);
 assert.deepEqual(await read(cold,'24-120023'),data.subarray(24,120024));
 assert.equal(f.reads.length,1);
 const warm=await f.open();
 assert.equal(warm.cacheHit,true);
 assert.deepEqual(await read(warm,'0-120023'),data.subarray(0,120024));
 assert.equal(f.reads.length,2);
 assert.deepEqual(await read(warm,'100000-150000'),data.subarray(100000,150001));
 assert.deepEqual(f.reads[2],[120024,150000]);
 data[55]++;
 const changed=await f.open();
 assert.equal(changed.cacheHit,false);
 assert.deepEqual(await read(changed,'65500-71000'),data.subarray(65500,71001));
});

test('MP4 relay resumes a broken initial response at the next byte',async t=>{
 const data=movieFile(),f=await fixture(t,data,{drop:true});
 const relay=await f.open();
 assert.deepEqual(await read(relay),data);
 assert.deepEqual(f.reads,[[0,199999],[74000,199999]]);
});

test('an interrupted large index retains received bytes and retries at the exact missing offset', async t=>{
 const indexSize=2*1024*1024, indexEnd=indexSize+24, pauseAt=1280*1024;
 const data=movieFile(indexSize), f=await fixture(t,data,{pauseAt});
 const first=await f.open();
 assert.equal(first.cacheHit,false);
 assert.equal(first.partialCacheHit,false);
 assert.equal(first.indexTotalBytes,indexEnd);
 assert.equal(first.indexInitialBytes,65536);
 assert.equal(first.mediaTotalBytes,data.length);
 const response=await fetch(first.url);
 const reader=response.body.getReader();
 let received=0;
 while(received<pauseAt){
   const {done,value}=await reader.read();
   assert.equal(done,false);
   assert.deepEqual(Buffer.from(value),data.subarray(received,received+value.length));
   received+=value.length;
 }
 await reader.cancel();
 first.close();
 const resumed=await f.open();
 assert.equal(resumed.cacheHit,false);
 assert.equal(resumed.partialCacheHit,true);
 assert.equal(resumed.indexInitialBytes,pauseAt);
 assert.equal(resumed.indexTotalBytes,indexEnd);
 const scan=read(resumed,'0-'+(indexEnd-1));
 for(let n=0;n<50&&f.reads.length<3;n++) await new Promise(r=>setTimeout(r,2));
 const playback=read(resumed);
 assert.deepEqual(await scan,data.subarray(0,indexEnd));
 assert.deepEqual(await playback,data);
 assert.deepEqual(f.reads,[[0,data.length-1],[0,data.length-1],[pauseAt,indexEnd-1],[indexEnd,data.length-1]]);
 const complete=await f.open();
 assert.equal(complete.cacheHit,true);
 assert.equal(complete.partialCacheHit,false);
 assert.equal(complete.indexInitialBytes,indexEnd);
 assert.deepEqual(await read(complete,'0-'+(indexEnd-1)),data.subarray(0,indexEnd));
 assert.equal(f.reads.length,5);
});

test('mislabelled media does not enter the MP4 fast path',async t=>{
 const f=await fixture(t,Buffer.alloc(80000));
 await assert.rejects(f.open(),/front-indexed/);
});

test('tail-indexed MP4 uses the validated redirect as a regular relay without caching a front index',async t=>{
 const data=movieFile();
 data.write('mdat',28);
 data.write('moov',120028);
 const f=await fixture(t,data,{warmSeconds:0});
 const relay=await f.open();
 assert.equal(relay.container,'mp4');
 assert.equal(relay.frontIndexed,false);
 assert.equal(relay.cacheHit,false);
 assert.deepEqual(f.originRequests,['bytes=0-']);
 assert.deepEqual(await read(relay,'120024-120031'),data.subarray(120024,120032));
 assert.deepEqual(f.originRequests,['bytes=0-']);
 assert.deepEqual(f.reads,[[0,199999],[120024,120031]]);
});

test('browsing warms a bounded playback window and serves it without a duplicate lookup',async t=>{
 let hits=0;
 const data=movieFile(), f=await fixture(t,data,{warmSeconds:0,onHit:()=>{hits++;}});
 const relay=await f.open();
 assert.deepEqual(await read(relay,'24-120023'),data.subarray(24,120024));
 for(let n=0;n<50&&f.reads.length<2;n++) await new Promise(r=>setTimeout(r,5));
 await new Promise(r=>setTimeout(r,10));
 assert.deepEqual(await read(relay,'100000-160000'),data.subarray(100000,160001));
 assert.deepEqual(f.reads,[[0,199999],[120024,199999]]);
 assert.equal(hits,1);
});

test('Play during an in-flight track scan shares its bytes and fetches only the remaining video', async t=>{
 const data=movieFile(), f=await fixture(t,data,{slow:true});
 const relay=await f.open();
 const scan=read(relay,'24-120023');
 await new Promise(r=>setTimeout(r,10));
 const playback=read(relay);
 assert.deepEqual(await scan,data.subarray(24,120024));
 assert.deepEqual(await playback,data);
 assert.deepEqual(f.reads,[[0,199999],[120024,199999]]);
});

test('a mislabeled MKV reuses its first response for both the track probe and playback',async t=>{
 const data=Buffer.alloc(140000,1);
 data.writeUInt32BE(0x1a45dfa3,0);
 const f=await fixture(t,data,{warmSeconds:100});
 const relay=await f.open();
 assert.equal(relay.container,'mkv');
 assert.deepEqual(await read(relay,'0-65535'),data.subarray(0,65536));
 const r=await fetch(relay.url);
 assert.equal(r.headers.get('content-type'),'video/x-matroska');
 assert.deepEqual(Buffer.from(await r.arrayBuffer()),data);
 assert.deepEqual(f.reads,[[0,139999]]);
});

// The initial response arrives as the 64 KiB prefix plus one further chunk
// and is then held open, so the fixture controls exactly what was received.
async function splitOrigin(t,data,extra) {
 const reads=[];let upstreamBytes=0;
 const origin=http.createServer((req,res)=>{
   if(req.url==='/movie'){res.writeHead(302,{Location:'/signed'}).end();return;}
   const [,a,b]=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
   const start=+a,end=b?+b:data.length-1;
   reads.push([start,end]);
   res.writeHead(206,{'Content-Range':'bytes '+start+'-'+end+'/'+data.length,'Content-Length':end-start+1});
   const send=(s,e)=>{upstreamBytes+=e-s;res.write(data.subarray(s,e));};
   if(reads.length===1){send(0,65536);setTimeout(()=>send(65536,65536+extra),40);}
   else {send(start,end+1);res.end();}
 });
 await new Promise(r=>origin.listen(0,'127.0.0.1',r));
 t.after(()=>{origin.closeAllConnections();origin.close();});
 return {reads,get upstreamBytes(){return upstreamBytes;},async open(probe={}){
   const milestones=[];
   const relay=await openRelay('http://127.0.0.1:'+origin.address().port+'/movie','video/mp4',null,'Velvo',
     {fastStart:true,onStartup:name=>milestones.push(name),...probe});
   t.after(relay.close);
   relay.milestones=milestones;
   // Let the held second chunk reach the relay before native demand starts.
   await new Promise(r=>setTimeout(r,80));
   return relay;
 }};
}
async function exact(relay,range,expected) {
 const r=await fetch(relay.url,{headers:{Range:'bytes='+range}});
 assert.equal(r.status,206);
 assert.equal(+r.headers.get('content-length'),expected.length);
 assert.ok(Buffer.from(await r.arrayBuffer()).equals(expected));
}

test('a short native range keeps the rest of an already received index chunk instead of downloading it again',async t=>{
 const indexSize=300000,indexEnd=indexSize+24,data=movieFile(indexSize);
 for(let i=32;i<indexEnd;i++)data[i]=i%251;
 const o=await splitOrigin(t,data,30000), relay=await o.open({indexBridgeIdleMs:40});
 assert.equal(relay.indexInitialBytes,65536);
 await exact(relay,'0-75535',data.subarray(0,75536));
 // Let the parked index bridge expire so the fallback request proves the
 // 20000-byte chunk surplus was retained in the index instead of re-fetched.
 await new Promise(r=>setTimeout(r,80));
 await exact(relay,'75536-',data.subarray(75536));
 assert.deepEqual(o.reads,[[0,data.length-1],[95536,data.length-1]]);
 assert.equal(o.upstreamBytes,data.length);
 await marks(relay.milestones,['indexServeStart','indexDemand','indexFillStart','indexFilled','indexServed']);
});

test('a short range whose chunk completes the index stays bounded at the index end and keeps the prepare trigger',async t=>{
 const indexSize=80000,indexEnd=indexSize+24,data=movieFile(indexSize);
 const o=await splitOrigin(t,data,30000), relay=await o.open({warmSeconds:0});
 await exact(relay,'0-70000',data.subarray(0,70001));
 assert.deepEqual(o.reads,[[0,data.length-1]]);
 // The exact remaining index read is served locally, then primes once.
 await exact(relay,'70001-'+(indexEnd-1),data.subarray(70001,indexEnd));
 for(let n=0;n<50&&o.reads.length<2;n++) await new Promise(r=>setTimeout(r,5));
 assert.deepEqual(o.reads,[[0,data.length-1],[indexEnd,data.length-1]]);
 await new Promise(r=>setTimeout(r,20));
 await exact(relay,indexEnd+'-'+(data.length-1),data.subarray(indexEnd));
 assert.equal(o.reads.length,2);
 await marks(relay.milestones,['indexServeStart','indexDemand','indexFillStart','indexFilled','indexServed']);
});

function largeMovie(indexSize,mediaSize) {
 const content=Buffer.alloc(indexSize+24+mediaSize);
 for(let i=0;i<content.length;i++)content[i]=i%253;
 content.writeUInt32BE(24,0);content.write('ftyp',4);
 content.writeUInt32BE(indexSize,24);content.write('moov',28);
 content.writeUInt32BE(mediaSize,indexSize+24);content.write('mdat',indexSize+28);
 return content;
}

test('reports when native demand runs past the end of the prepared range, once',async t=>{
 const prepared=4*1024*1024,data=largeMovie(120000,prepared+300000),indexEnd=120024;
 const milestones=[],hits=[];
 const f=await fixture(t,data,{warmSeconds:0,onHit:()=>hits.push(1),onStartup:name=>milestones.push(name)});
 const relay=await f.open();
 assert.deepEqual(await read(relay,'24-'+(indexEnd-1)),data.subarray(24,indexEnd));
 for(let n=0;n<200&&f.reads.length<2;n++) await new Promise(r=>setTimeout(r,5));
 await new Promise(r=>setTimeout(r,100));
 const end=indexEnd+prepared+1000;
 assert.deepEqual(await read(relay,'100000-'+end),data.subarray(100000,end+1));
 assert.deepEqual(f.reads,[[0,data.length-1],[indexEnd,indexEnd+prepared-1],[indexEnd+prepared,end]]);
 assert.equal(hits.length,1);
 // The same response continues past the prepared end into the origin.
 // Native reads never covered bytes 0-23, so the index is not served.
 const after=['indexServeStart','indexDemand','indexFillStart','indexFilled','preparedEnd','refillDemand','refillStart','refillFirstByte'];
 await marks(milestones,after);
 assert.deepEqual(await read(relay,indexEnd+'-'+(indexEnd+10)),data.subarray(indexEnd,indexEnd+11));
 assert.deepEqual(milestones,after);
});

async function preparedRelay(t,data,options={}) {
 const indexEnd=120024,milestones=[],hits=[];
 const f=await fixture(t,data,{warmSeconds:0,onHit:()=>hits.push(1),onStartup:name=>milestones.push(name),...options});
 const relay=await f.open();
 // Like a browsing scan, this native read skips bytes 0-23: its delivery
 // starts but never covers the whole index.
 assert.deepEqual(await read(relay,'24-'+(indexEnd-1)),data.subarray(24,indexEnd));
 for(let n=0;n<200&&f.reads.length<2;n++) await new Promise(r=>setTimeout(r,5));
 await new Promise(r=>setTimeout(r,100));
 return {f,relay,milestones,hits,indexEnd};
}
async function browserRead(relay,range) {
 const r=await fetch(relay.url,{headers:{Range:'bytes='+range,Origin:'null'}});
 assert.equal(r.status,206);
 return Buffer.from(await r.arrayBuffer());
}

test('a native response ending exactly on the last prepared byte reports the prepared end; browser reads do not count',async t=>{
 const prepared=4*1024*1024,data=largeMovie(120000,prepared+300000);
 const p=await preparedRelay(t,data),last=p.indexEnd+prepared-1;
 // A browser XHR inside and through the end of the prepared range takes
 // neither the first hit nor the end.
 assert.deepEqual(await browserRead(p.relay,(last-999)+'-'+last),data.subarray(last-999,last+1));
 assert.deepEqual(p.hits,[]);
 assert.deepEqual(p.milestones,['indexServeStart','indexDemand','indexFillStart','indexFilled']);
 // A shorter native read is a hit without an end.
 assert.deepEqual(await read(p.relay,p.indexEnd+'-'+(p.indexEnd+99999)),data.subarray(p.indexEnd,p.indexEnd+100000));
 assert.equal(p.hits.length,1);
 assert.deepEqual(p.milestones,['indexServeStart','indexDemand','indexFillStart','indexFilled']);
 assert.deepEqual(await read(p.relay,(p.indexEnd+100000)+'-'+last),data.subarray(p.indexEnd+100000,last+1));
 assert.equal(p.hits.length,1);
 // The end is reported once that response finished.
 await marks(p.milestones,['indexServeStart','indexDemand','indexFillStart','indexFilled','preparedEnd']);
 // The next native range starts after the prepared range and only uses the
 // origin: the refill demand.
 assert.deepEqual(await read(p.relay,(last+1)+'-'+(last+1000)),data.subarray(last+1,last+1001));
 assert.deepEqual(p.f.reads.slice(2),[[last+1,last+1000]]);
 assert.deepEqual(p.milestones,['indexServeStart','indexDemand','indexFillStart','indexFilled','preparedEnd',
   'refillDemand','refillStart','refillFirstByte']);
});

test('native demand on a prepared range that disconnects before any bytes reports a stall without a hit',async t=>{
 const prepared=4*1024*1024,data=largeMovie(120000,prepared+300000);
 const p=await preparedRelay(t,data,{dropPrepared:300});
 // Native demand waits on the matching prepared range, which then breaks.
 assert.deepEqual(await read(p.relay,p.indexEnd+'-'+(p.indexEnd+999)),data.subarray(p.indexEnd,p.indexEnd+1000));
 assert.deepEqual(p.f.reads.slice(1),[[p.indexEnd,p.indexEnd+prepared-1],[p.indexEnd,p.indexEnd+999]]);
 assert.deepEqual(p.hits,[]);
 assert.deepEqual(p.milestones,['indexServeStart','indexDemand','indexFillStart','indexFilled','preparedStall']);
});

test('a browser read before native playback cannot take the first prepared hit',async t=>{
 const prepared=4*1024*1024,data=largeMovie(120000,prepared+300000);
 const p=await preparedRelay(t,data);
 assert.deepEqual(await browserRead(p.relay,p.indexEnd+'-'+(p.indexEnd+999)),data.subarray(p.indexEnd,p.indexEnd+1000));
 assert.deepEqual(p.hits,[]);
 assert.deepEqual(await read(p.relay,p.indexEnd+'-'+(p.indexEnd+999)),data.subarray(p.indexEnd,p.indexEnd+1000));
 assert.equal(p.hits.length,1);
 assert.equal(p.f.reads.length,2);
});

test('a prepared range that ends the file reports no prepared end',async t=>{
 const data=largeMovie(120000,200000);
 const p=await preparedRelay(t,data);
 assert.deepEqual(p.f.reads[1],[p.indexEnd,data.length-1]);
 assert.deepEqual(await read(p.relay,p.indexEnd+'-'),data.subarray(p.indexEnd));
 assert.equal(p.hits.length,1);
 assert.deepEqual(p.milestones,['indexServeStart','indexDemand','indexFillStart','indexFilled']);
});

test('a full index hit reports only its delivery, with no index demand or fill',async t=>{
 // Large enough to replace an index cached by an earlier test.
 const indexSize=1100000,end=indexSize+23,data=movieFile(indexSize),milestones=[];
 const f=await fixture(t,data,{onStartup:name=>milestones.push(name)});
 const cold=await f.open();
 assert.deepEqual(await read(cold,'0-'+end),data.subarray(0,end+1));
 await marks(milestones,['indexServeStart','indexDemand','indexFillStart','indexFilled','indexServed']);
 cold.close();
 milestones.length=0;
 const hit=await f.open();
 assert.equal(hit.cacheHit,true);
 assert.deepEqual(await read(hit,'0-'+end),data.subarray(0,end+1));
 await marks(milestones,['indexServeStart','indexServed']);
});
