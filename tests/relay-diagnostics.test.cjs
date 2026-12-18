const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

async function responseFor(relay, activityManager) {
  let open;
  class Service {
    constructor() { if (activityManager) this.activityManager = activityManager; }
    register(name, handler) { if (name === 'open') open = handler; }
  }
  vm.runInNewContext(fs.readFileSync('service/index.js','utf8'),{
    require(name) {
      if (name === 'webos-service') return Service;
      if (name === './package.json') return {name:'fixture'};
      if (name === './vod-relay') return {openRelay:async()=>relay};
      throw Error('Unexpected dependency');
    }
  });
  const replies=[];
  await open({
    sender:'io.github.ftanborn.velvo',isSubscription:true,uniqueToken:'fixture',
    payload:{url:'fixture',container:'mp4',userAgent:'test'},
    respond(response){replies.push(JSON.parse(JSON.stringify(response)));}
  });
  return replies[0];
}

const base = {
  url:'http://127.0.0.1:1234/'+'a'.repeat(48),
  cacheHit:false,container:'mp4',frontIndexed:true
};

test('service propagates only validated numeric index diagnostics to an MP4 subscription',async()=>{
  const response = await responseFor({...base,partialCacheHit:true,indexTotalBytes:120000,
    indexInitialBytes:65000,mediaTotalBytes:400000000,privateField:'should not be forwarded'});
  assert.deepEqual(response,{returnValue:true,...base,partialCacheHit:true,
    indexTotalBytes:120000,indexInitialBytes:65000,mediaTotalBytes:400000000});
});

test('service omits malformed diagnostics and never attaches MP4 index measurements to an MKV response',async()=>{
  const invalid = await responseFor({...base,partialCacheHit:'invalid',indexTotalBytes:30,indexInitialBytes:31,mediaTotalBytes:-1});
  assert.deepEqual(invalid,{returnValue:true,...base,indexTotalBytes:30});
  const mkv = {...base,container:'mkv',frontIndexed:false};
  const unrelated = await responseFor({...mkv,partialCacheHit:true,indexTotalBytes:30,indexInitialBytes:20,mediaTotalBytes:500});
  assert.deepEqual(unrelated,{returnValue:true,...mkv});
});

test('service allows a finite 90-second idle interval without requiring an activity manager',async()=>{
  const manager = {idleTimeout:5};
  const response = await responseFor(base,manager);
  assert.equal(manager.idleTimeout,90);
  assert.deepEqual(response,{returnValue:true,...base});
  assert.deepEqual(await responseFor(base),{returnValue:true,...base});
});

test('confirmed invalidResume reaches only the active subscription with its validated resume target',async()=>{
  let open, cancel, nextProbe;
  class Service { register(name,handler,onCancel){if(name==='open'){open=handler;cancel=onCancel;}} }
  vm.runInNewContext(fs.readFileSync('service/index.js','utf8'),{
    require(name){
      if(name==='webos-service')return Service;
      if(name==='./package.json')return {name:'fixture'};
      if(name==='./vod-relay')return {openRelay:async(_url,_type,_resume,_ua,probe)=>{nextProbe=probe;return {...base,close(){}};}};
      throw Error('Unexpected dependency');
    }
  });
  const replies1=[],replies2=[];
  function message(token,replies){return {sender:'io.github.ftanborn.velvo',isSubscription:true,uniqueToken:token,
    payload:{url:'fixture',container:'mp4',warmSeconds:45},respond(value){replies.push(JSON.parse(JSON.stringify(value)));}};}
  await open(message('one',replies1));
  const old=nextProbe;
  await open(message('two',replies2));
  const active=nextProbe;
  assert.equal(typeof active.onInvalidResume,'function');
  old.onInvalidResume(45);
  active.onInvalidResume(45);
  active.onInvalidResume(45);
  assert.equal(replies1.length,1);
  assert.deepEqual(replies2.slice(1),[{returnValue:true,event:'invalidResume',resumeAt:45}]);
  cancel(message('two',replies2));
  active.onInvalidResume(45);
  assert.equal(replies2.length,2);
});

test('service forwards only allowlisted startup milestones from the active, open relay',async()=>{
  let open, cancel, nextProbe;
  class Service { register(name,handler,onCancel){if(name==='open'){open=handler;cancel=onCancel;}} }
  vm.runInNewContext(fs.readFileSync('service/index.js','utf8'),{
    require(name){
      if(name==='webos-service')return Service;
      if(name==='./package.json')return {name:'fixture'};
      if(name==='./vod-relay')return {openRelay:async(_url,_type,_resume,_ua,probe)=>{nextProbe=probe;return {...base,close(){}};}};
      throw Error('Unexpected dependency');
    }
  });
  const replies1=[],replies2=[];
  function message(token,replies){return {sender:'io.github.ftanborn.velvo',isSubscription:true,uniqueToken:token,
    payload:{url:'fixture',container:'mp4',warmSeconds:45},respond(value){replies.push(JSON.parse(JSON.stringify(value)));}};}
  await open(message('one',replies1));
  const old=nextProbe;
  await open(message('two',replies2));
  const active=nextProbe;
  old.onStartup('indexFilled');
  for(const name of ['indexDemand','indexFillStart','indexFilled','resumeDemand','resumeAccepted','preparedEnd','preparedStall','request','ready','private','__proto__',{}])
    active.onStartup(name);
  assert.equal(replies1.length,1);
  assert.deepEqual(replies2.slice(1).map(reply=>reply.milestone),
    ['indexDemand','indexFillStart','indexFilled','resumeDemand','resumeAccepted','preparedEnd','preparedStall']);
  assert.ok(replies2.slice(1).every(reply=>Object.keys(reply).join()==='returnValue,event,milestone'&&reply.event==='startup'));
  cancel(message('two',replies2));
  active.onStartup('resumeDemand');
  assert.equal(replies2.length,8);
});
