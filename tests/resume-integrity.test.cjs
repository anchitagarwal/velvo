const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {openRelay} = require('../service/vod-relay');

function words(...values) {
  const bytes=Buffer.alloc(values.length*4);
  values.forEach((value,i)=>bytes.writeUInt32BE(value,i*4));
  return bytes;
}
function box(type,...parts) {
  const b=Buffer.concat(parts);
  return Buffer.concat([words(b.length+8),Buffer.from(type),b]);
}
function movie(codec='avc1') {
  const sampleSize=20000, count=70;
  const ftyp=box('ftyp',Buffer.from('isom'),words(0));
  const hdlr=box('hdlr',words(0,0),Buffer.from('vide'),words(0));
  const mdhd=box('mdhd',words(0,0,0,1000,count*1000,0));
  const config=Buffer.from([1,0,0,0,255]);
  const description=box('stsd',words(0,1),box(codec,Buffer.alloc(78),box('avcC',config)));
  function index(offset) {
    const stbl=box('stbl',description,box('stts',words(0,1,count,1000)),box('stss',words(0,3,1,31,61)),
      box('stsc',words(0,1,1,1,1)),box('stco',words(0,count,...Array.from({length:count},(_,i)=>offset+i*sampleSize))),
      box('stsz',words(0,sampleSize,count)));
    return Buffer.concat([ftyp,box('moov',box('free',Buffer.alloc(70000)),box('trak',box('mdia',mdhd,hdlr,box('minf',stbl))))]);
  }
  const header=index(0), start=header.length+8;
  const payload=Buffer.alloc(sampleSize*count,0x42);
  for(let i=0;i<count;i++){
    payload.writeUInt32BE(sampleSize-4,i*sampleSize);
    payload[i*sampleSize+4]=0x65;
  }
  const data=Buffer.concat([index(start),box('mdat',payload)]);
  // At 45 seconds the previous sync sample is sample 31 (decode time 30s).
  const seek=start+30*sampleSize;
  return {data,indexEnd:header.length,seek};
}

async function fixture(t,options={}) {
  const {data,indexEnd,seek}=movie(options.codec), requests=[], originRanges=[], events=[], milestones=[], hits=[];
  let redirects=0, seekRequests=0;
  const origin=http.createServer((req,res)=>{
    const range=req.headers.range;
    if(req.url==='/movie'){
      originRanges.push(range);
      res.writeHead(302,{Location:'/signed/'+(++redirects)}).end();return;
    }
    const [,first,last]=range.match(/^bytes=(\d+)-(\d*)$/);
    const start=+first,end=last?+last:data.length-1;
    requests.push({range,start,end,path:req.url});
    const attempt=start===seek?++seekRequests:0;
    const headers={'Content-Range':`bytes ${start}-${end}/${data.length}`,'Content-Length':end-start+1};
    if(!options.validatorChange)headers.ETag='"fixture"';
    else if(attempt)headers.ETag=attempt===1?'"old"':'"new"';
    function respond(){
      res.writeHead(206,headers);
      if(attempt){
      if(options.stall){res.write(Buffer.alloc(1024));return;}
      if(options.aheadBreak&&attempt===1){res.write(data.subarray(start,start+30000));setTimeout(()=>res.destroy(),60);return;}
      // A short all-zero prefix, below the 16 KiB check, then the prepared transfer breaks or holds.
      if(options.aheadZero&&attempt===1){res.write(Buffer.alloc(8192));if(options.aheadZero==='break')setTimeout(()=>res.destroy(),60);return;}
      if(attempt<=(options.corrupt||0)){res.end(Buffer.alloc(end-start+1));return;}
      }
      res.end(data.subarray(start,end+1));
    }
    if(options.delayAhead&&attempt===1)setTimeout(respond,80);else respond();
  });
  await new Promise(r=>origin.listen(0,'127.0.0.1',r));
  t.after(()=>{origin.closeAllConnections();origin.close();});
  const relay=await openRelay('http://127.0.0.1:'+origin.address().port+'/movie','video/mp4',null,'Velvo',{
    fastStart:true,warmSeconds:options.resumeAt==null?45:options.resumeAt,onInvalidResume:seconds=>events.push(seconds),
    onStartup:name=>milestones.push(name),onHit:()=>hits.push(1)
  });
  t.after(relay.close);
  async function read(range,cors=false){
    const headers=range?{Range:'bytes='+range}:{};
    if(cors)headers.Origin='null';
    return fetch(relay.url,{headers});
  }
  // Fill the index with a native open-ended request (cold and no prefetch),
  // or the browser's exact index scan (which starts the existing ahead read).
  const initial=await read(options.ahead?'0-'+(indexEnd-1):null,!!options.ahead);
  assert.deepEqual(Buffer.from(await initial.arrayBuffer()),options.ahead?data.subarray(0,indexEnd):data);
  if(options.ahead){for(let i=0;i<100&&seekRequests===0;i++)await new Promise(r=>setTimeout(r,5));assert.equal(seekRequests,1);}
  return {data,seek,requests,originRanges,events,milestones,hits,read,relay};
}

test('a corrupted native resume range is retried once through the fresh origin and only correct bytes are delivered',async t=>{
  const f=await fixture(t,{corrupt:1});
  const range=f.seek+'-'+(f.seek+39999);
  const response=await f.read(range);
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(f.data.subarray(f.seek,f.seek+40000)),'native received corrupted bytes instead of the retried range');
  const attempts=f.requests.filter(request=>request.start===f.seek);
  assert.equal(attempts.length,2);
  assert.equal(attempts[0].range,'bytes='+range);
  assert.equal(attempts[1].range,'bytes='+range);
  assert.notEqual(attempts[1].path,attempts[0].path);
  assert.equal(f.originRanges.filter(value=>value==='bytes='+range).length,1);
  assert.deepEqual(f.events,[]);
});

test('two confirmed corrupt resume responses send a single invalidResume notification before the body fails',async t=>{
  const f=await fixture(t,{corrupt:2});
  await assert.rejects(async()=>{
    const response=await f.read(f.seek+'-'+(f.seek+39999));
    await response.arrayBuffer();
  },()=>f.events.length===1);
  assert.deepEqual(f.events,[45]);
  assert.equal(f.requests.filter(request=>request.start===f.seek).length,2);
});

test('a corrupt prefetched resume window is discarded and retried at the native requested range',async t=>{
  const f=await fixture(t,{ahead:true,corrupt:1});
  const range=f.seek+'-'+(f.seek+39999), response=await f.read(range);
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(f.data.subarray(f.seek,f.seek+40000)),'native received corrupted prefetched bytes');
  const attempts=f.requests.filter(request=>request.start===f.seek);
  assert.equal(attempts.length,2);
  assert.equal(attempts[1].range,'bytes='+range);
  assert.equal(f.originRanges.filter(value=>value==='bytes='+range).length,1);
  // The discarded zero-filled prepared bytes never reached the decoder.
  assert.deepEqual(f.hits,[]);
});

test('a prepared hit counts only once prepared native bytes are forwarded, including a held zero prefix accepted by origin bytes',async t=>{
  const healthy=await fixture(t,{ahead:true});
  assert.deepEqual(healthy.hits,[]);
  const good=await healthy.read(healthy.seek+'-'+(healthy.seek+39999));
  assert.ok(Buffer.from(await good.arrayBuffer()).equals(healthy.data.subarray(healthy.seek,healthy.seek+40000)));
  await (await healthy.read(healthy.seek+'-'+(healthy.seek+39999))).arrayBuffer();
  assert.deepEqual(healthy.hits,[1]);
  healthy.relay.close();
  // 8 KiB of prepared zeros are held, then the prepared transfer breaks and
  // healthy origin bytes accept the sample: the held prepared bytes count.
  const edge=await fixture(t,{ahead:true,aheadZero:'break'});
  const flushed=await edge.read(edge.seek+'-'+(edge.seek+39999));
  const body=Buffer.from(await flushed.arrayBuffer());
  assert.ok(body.subarray(0,8192).equals(Buffer.alloc(8192)));
  assert.ok(body.subarray(8192).equals(edge.data.subarray(edge.seek+8192,edge.seek+40000)));
  assert.deepEqual(edge.hits,[1]);
  assert.ok(edge.milestones.includes('preparedStall'));
  edge.relay.close();
  // Native demand canceled while prepared zeros are still held never counts.
  const canceled=await fixture(t,{ahead:true,aheadZero:'hold'});
  const request=http.get(canceled.relay.url,{headers:{Range:'bytes='+canceled.seek+'-'+(canceled.seek+39999)}});
  request.on('error',()=>{});
  for(let i=0;i<100&&!canceled.milestones.includes('resumeDemand');i++)await new Promise(r=>setTimeout(r,5));
  await new Promise(r=>setTimeout(r,100));
  request.destroy();
  await new Promise(r=>setTimeout(r,1500));
  assert.deepEqual(canceled.hits,[]);
  assert.equal(canceled.requests.filter(r=>r.start>canceled.seek).length,0);
});

test('healthy native resume data, unrelated positions, browser ranges and encrypted video do not cause a corruption retry',async t=>{
  const healthy=await fixture(t);
  const good=await healthy.read(healthy.seek+'-'+(healthy.seek+39999));
  assert.deepEqual(Buffer.from(await good.arrayBuffer()),healthy.data.subarray(healthy.seek,healthy.seek+40000));
  assert.equal(healthy.requests.filter(request=>request.start===healthy.seek).length,1);
  healthy.relay.close();
  for(const [options,cors] of [[{corrupt:2},true],[{corrupt:2,codec:'encv'},false],[{corrupt:2,resumeAt:0},false]]){
    const f=await fixture(t,options);
    const response=await f.read(f.seek+'-'+(f.seek+39999),cors);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),Buffer.alloc(40000));
    assert.equal(f.requests.filter(request=>request.start===f.seek).length,1);
    assert.deepEqual(f.events,[]);
    f.relay.close();
  }
});

test('a fresh corrupt-range retry must preserve the validator established by the first target response',async t=>{
  const f=await fixture(t,{corrupt:1,validatorChange:true});
  await assert.rejects(async()=>{const response=await f.read(f.seek+'-'+(f.seek+39999));await response.arrayBuffer();});
  assert.equal(f.requests.filter(request=>request.start===f.seek).length,2);
  assert.deepEqual(f.events,[]);
});

test('a native request waiting for its ahead response preserves the validator once the bytes arrive',async t=>{
  const f=await fixture(t,{ahead:true,corrupt:1,validatorChange:true,delayAhead:true});
  await assert.rejects(async()=>{const response=await f.read(f.seek+'-'+(f.seek+39999));await response.arrayBuffer();});
  assert.equal(f.requests.filter(request=>request.start===f.seek).length,2);
  assert.deepEqual(f.events,[]);
});

test('closing a native request while the leading sample bytes are still pending does not retry or notify',async t=>{
  const f=await fixture(t,{stall:true});
  const request=http.get(f.relay.url,{headers:{Range:'bytes='+f.seek+'-'+(f.seek+39999)}});
  request.on('error',()=>{});
  for(let i=0;i<100&&!f.requests.some(r=>r.start===f.seek);i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(f.requests.filter(r=>r.start===f.seek).length,1);
  request.destroy();
  await new Promise(r=>setTimeout(r,30));
  assert.equal(f.requests.filter(r=>r.start===f.seek).length,1);
  assert.deepEqual(f.events,[]);
});

test('startup milestones mark the native resume demand and its first accepted bytes once, including after a retry',async t=>{
  const healthy=await fixture(t);
  // The native open-ended index read also reports when it was served.
  const index=['indexServeStart','indexDemand','indexFillStart','indexFilled','indexServed'];
  assert.deepEqual(healthy.milestones,index);
  await (await healthy.read(healthy.seek+'-'+(healthy.seek+39999))).arrayBuffer();
  await (await healthy.read(healthy.seek+'-'+(healthy.seek+39999))).arrayBuffer();
  assert.deepEqual(healthy.milestones,[...index,'resumeDemand','resumeAccepted']);
  healthy.relay.close();
  const retried=await fixture(t,{corrupt:1});
  await (await retried.read(retried.seek+'-'+(retried.seek+39999))).arrayBuffer();
  assert.deepEqual(retried.milestones.slice(index.length),['resumeDemand','resumeAccepted']);
  retried.relay.close();
  const invalid=await fixture(t,{corrupt:2});
  await assert.rejects(async()=>{await (await invalid.read(invalid.seek+'-'+(invalid.seek+39999))).arrayBuffer();});
  assert.deepEqual(invalid.milestones.slice(index.length),['resumeDemand']);
  invalid.relay.close();
  // Browser reads and other offsets are not native resume demand.
  const other=await fixture(t);
  await (await other.read(other.seek+'-'+(other.seek+39999),true)).arrayBuffer();
  await (await other.read((other.seek+20000)+'-'+(other.seek+39999))).arrayBuffer();
  assert.deepEqual(other.milestones,index);
});

test('a prepared resume range that breaks mid-transfer reports a prepared stall and continues at the exact byte',async t=>{
  const f=await fixture(t,{ahead:true,aheadBreak:true});
  const response=await f.read(f.seek+'-'+(f.seek+59999));
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(f.data.subarray(f.seek,f.seek+60000)));
  const tail=f.requests.filter(request=>request.start>f.seek);
  assert.equal(tail.length,1);
  assert.ok(tail[0].start<=f.seek+30000);
  assert.deepEqual(f.milestones,['indexDemand','indexFillStart','indexFilled','resumeDemand','resumeAccepted','preparedStall']);
});
