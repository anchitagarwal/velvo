const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function moduleUnderTest(){
 const App={};
 const path='app/js/external-subtitles.js';
 if(fs.existsSync(path))vm.runInNewContext(fs.readFileSync(path,'utf8'),{App,Uint8Array});
 return App;
}
test('parses SRT and VTT timestamp formats, strips supported markup, and preserves line breaks',()=>{
 const App=moduleUnderTest();
 assert.equal(typeof App.parseSubtitleFile,'function');
 const text='\ufeffWEBVTT\r\n\r\nA\r\n00:02.100 --> 00:04.250 line:90%\r\n<i>Hi!</i>\r\nYou &amp; me\r\n\r\n2\r\n01:02:03,250 --> 01:02:05,250\r\nBye';
 assert.deepEqual(JSON.parse(JSON.stringify(App.parseSubtitleFile(text))),[
  {start:2.1,end:4.25,text:'Hi!\nYou & me'},
  {start:3723.25,end:3725.25,text:'Bye'}
 ]);
});
test('combines little-endian hash words with carry and wraps at 64 bits',()=>{
 const App=moduleUnderTest();
 assert.equal(typeof App.openSubtitleHash,'function');
 const a=new Uint8Array(8).fill(255), b=new Uint8Array([3,0,0,0,0,0,0,0]);
 assert.equal(App.openSubtitleHash(0xffffffff,a,b),'0000000100000001');
});

test('online search filters invalid files and downloads the selected release without leaking the API key', () => {
 const App={}, requests=[], db=new Map();
 App.pk=k=>k;
 App.store={get(k,f){return db.has(k)?db.get(k):f;},set(k,v){db.set(k,JSON.parse(JSON.stringify(v)));}};
 class XHR {
  constructor(){this.headers={};requests.push(this);}
  open(method,url){this.method=method;this.url=url;}
  setRequestHeader(key,value){this.headers[key]=value;}
  send(body){this.body=body;}
  abort(){}
  reply(status,value){this.status=status;this.responseText=value;this.onload();}
 }
 vm.runInNewContext(fs.readFileSync('app/js/external-subtitles.js','utf8'),{App,Uint8Array,XMLHttpRequest:XHR});
 App.externalSubtitle.saveKey('test-key');
 const movie={kind:'movie',id:42,title:'Example',year:'2001',badges:['Uzun versiyon'],ext:'mp4'};
 let results;
 App.externalSubtitle.search(movie,'en',null,0,(err,rows)=>{assert.ifError(err);results=rows;});
 assert.match(requests[0].url,/query=Example&type=movie&year=2001$/);
 assert.equal(requests[0].headers['Api-Key'],'test-key');
 requests[0].reply(200,JSON.stringify({data:[
  {attributes:{files:[{file_id:7}],release:'Theatrical',download_count:500}},
  {attributes:{files:[{file_id:9}],release:'Extended',download_count:20}},
  {attributes:{files:[{file_id:10}],release:'Extended',download_count:300,hearing_impaired:true}},
  {attributes:{files:[{file_id:8}],release:'Same file',moviehash_match:true}},
  {attributes:{files:[{file_id:'bad'}]}}
 ]}));
 assert.deepEqual(Array.from(results,row=>row.id),[8,9,10,7]);
 let downloaded;
 App.externalSubtitle.download(results[0],(err,raw,cues)=>{assert.ifError(err);downloaded={raw,cues};});
 assert.equal(JSON.parse(requests[1].body).file_id,8);
 requests[1].reply(200,JSON.stringify({link:'https://dl.opensubtitles.com/subtitle.srt'}));
 assert.equal(requests[2].headers['Api-Key'],undefined);
 requests[2].reply(200,'1\n00:00:00,500 --> 00:00:03,100\nExample');
 assert.equal(downloaded.cues[0].text,'Example');
 assert.equal(App.externalSubtitle.save(movie,results[0],downloaded.raw),true);
 assert.equal(App.externalSubtitle.get(movie).release,'Same file');
 assert.equal(App.externalSubtitle.get({...movie,id:43}),undefined);
});
