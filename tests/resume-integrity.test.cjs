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
  const {data,indexEnd,seek}=movie(options.codec), requests=[], originRanges=[], events=[];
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
      if(attempt<=(options.corrupt||0)){res.end(Buffer.alloc(end-start+1));return;}
      }
      res.end(data.subarray(start,end+1));
    }
    if(options.delayAhead&&attempt===1)setTimeout(respond,80);else respond();
  });
  await new Promise(r=>origin.listen(0,'127.0.0.1',r));
  t.after(()=>{origin.closeAllConnections();origin.close();});
  const relay=await openRelay('http://127.0.0.1:'+origin.address().port+'/movie','video/mp4',null,'Velvo',{
    fastStart:true,warmSeconds:options.resumeAt==null?45:options.resumeAt,onInvalidResume:seconds=>events.push(seconds)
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
  return {data,seek,requests,originRanges,events,read,relay};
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
