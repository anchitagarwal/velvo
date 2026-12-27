const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {loadApp}=require('./fake-dom.cjs');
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

function onlineSetup() {
 const {A:App}=loadApp({scripts:['discovery']});
 const requests=[];
 class XHR {
  constructor(){this.headers={};requests.push(this);}
  open(method,url){this.method=method;this.url=url;}
  setRequestHeader(key,value){this.headers[key]=value;}
  send(body){this.body=body;}
  abort(){this.aborted=true;}
  reply(status,value){this.status=status;this.responseText=value;this.onload();}
 }
 vm.runInNewContext(fs.readFileSync('app/js/external-subtitles.js','utf8'),{App,Uint8Array,XMLHttpRequest:XHR});
 App.externalSubtitle.saveKey('test-key');
 return {App,requests};
}

test('online search filters invalid files and downloads the selected release without leaking the API key', () => {
 const {App,requests}=onlineSetup();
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

function result(id, feature, options={}) {
 const {language='en', release='', fileName='', downloads=0, sdh=false}=options;
 return {attributes:{language, release, feature_details:feature, download_count:downloads, hearing_impaired:sdh,
  files:[{file_id:id,file_name:fileName}]}};
}

test('automatic search requires English, matching identity and compatible edition before ranking', () => {
 const {App,requests}=onlineSetup();
 const item={kind:'movie',id:1,title:'Example (2020) [Extended]',ext:'mp4',imdbId:'tt0001234'};
 let results;
 App.externalSubtitle.search(item,'en','unused-media-fixture',500000,(err,rows)=>{assert.ifError(err);results=rows;},true);
 assert.equal(requests.length,1);
 assert.match(requests[0].url,/^https:\/\/api\.opensubtitles\.com\/api\/v1\/subtitles\?languages=en&query=Example&type=movie&year=2020$/);
 assert.equal(requests[0].headers.Range,undefined);
 const identity={imdb_id:1234,title:'Example',year:2020};
 requests[0].reply(200,JSON.stringify({data:[
  result(1,identity,{release:'Extended',language:'es',downloads:1000}),
  result(2,identity,{release:'Theatrical',downloads:1000}),
  result(3,identity,{release:'Extended',fileName:'Example.Theatrical.srt',downloads:1000}),
  result(4,{...identity,year:2021},{release:'Extended',downloads:1000}),
  result(5,{...identity,imdb_id:999},{release:'Extended',downloads:1000}),
  result(6,{title:'Example'},{release:'Extended',downloads:1000}),
  result(7,identity,{release:'Extended',downloads:12,sdh:true}),
  result(8,identity,{release:'Extended',downloads:3}),
  result(9,{title:'Example',year:2020},{release:'Extended',downloads:20})
 ]}));
 assert.deepEqual(Array.from(results,row=>row.id),[9,8,7]);
});

test('automatic episode results must identify the series and the exact season and episode', () => {
 const {App,requests}=onlineSetup();
 const item={kind:'series',id:2,season:0,epNum:4,title:'Fixture Show',listing:{imdbId:'tt0001234'}};
 let results;
 const cancel=App.externalSubtitle.search(item,'en',null,0,(err,rows)=>{assert.ifError(err);results=rows;},true);
 assert.match(requests[0].url,/type=episode&season_number=0&episode_number=4$/);
 const identity={parent_title:'Fixture Show',season_number:0,episode_number:4};
 requests[0].reply(200,JSON.stringify({data:[
  result(1,{...identity,season_number:null}),
  result(2,{...identity,episode_number:5}),
  result(3,{...identity,parent_title:'Other Show'}),
  result(4,{...identity,parent_imdb_id:4444}),
  result(5,identity),
  result(6,{...identity,parent_title:'Translated Show',parent_imdb_id:1234}),
  result(7,identity,{release:'Unrated'})
 ]}));
 assert.deepEqual(Array.from(results,row=>row.id),[6]);
 cancel();
 assert.equal(requests[0].aborted,true);
});

test('a year-like number in a title does not conflict with the catalog release year', () => {
 const {App,requests}=onlineSetup();
 const item={kind:'movie',id:3,title:'Fixture 2049',year:'2020',ext:'mkv'};
 let rows;
 App.externalSubtitle.search(item,'en',null,0,(err,found)=>{assert.ifError(err);rows=found;},true);
 assert.match(requests[0].url,/query=Fixture%202049&type=movie&year=2020$/);
 requests[0].reply(200,JSON.stringify({data:[result(1,{title:item.title,year:2020})]}));
 assert.deepEqual(Array.from(rows,row=>row.id),[1]);
});

test('catalog and Details titles must agree for fresh and cached matches without a shared IMDb ID', () => {
 const {App,requests}=onlineSetup();
 const provider=App.externalSubtitle;
 App.accountStoreScope=()=> 'fixture-account';
 const item={kind:'movie',id:3,title:'Film: A (2020) [4K]',ext:'mkv',listing:{title:'[HD] Film A 1080p',year:2020}};
 let rows;
 const search=source=>provider.search(source,'en',null,0,(err,found)=>{assert.ifError(err);rows=found;},true);
 search(item);
 requests[0].reply(200,JSON.stringify({data:[result(1,{title:'Film A',year:2020})]}));
 provider.saveAutomatic(item,rows[0],'automatic');
 assert.equal(provider.get(item,true).text,'automatic');
 assert.equal(provider.get({...item,subtitleHistory:null},true),undefined);
 const wrongListing={title:'Different Movie',year:2020};
 for(const source of [
  {...item,listing:wrongListing},
  {...item,subtitleDetailsImdb:'tt0001234',listing:wrongListing},
  {...item,imdbId:'tt0001234',subtitleDetailsImdb:'',listing:{...wrongListing,imdbId:'tt0001234'}},
  {...item,subtitleDetailsTitles:['Other Details Title',item.title]}
 ]){
  assert.equal(provider.get(source,true),undefined);
  search(source);
  assert.deepEqual(Array.from(rows),[]);
 }
 assert.equal(requests.length,1);
 const alias={...item,subtitleDetailsImdb:'tt0001234',listing:{...wrongListing,imdbId:'tt0001234'}};
 search(alias);
 requests[1].reply(200,JSON.stringify({data:[result(2,{title:'Different Movie',year:2020,imdb_id:1234})]}));
 assert.deepEqual(Array.from(rows,row=>row.id),[2]);
 provider.saveAutomatic(alias,rows[0],'alias');
 assert.equal(provider.get(alias,true).text,'alias');
 assert.equal(provider.get({...alias,listing:wrongListing},true),undefined);
});

test('series history keeps the parent identity without carrying a previous episode cut', () => {
 const {App}=onlineSetup();
 let scope='fixture-account';
 App.accountStoreScope=()=>scope;
 const provider=App.externalSubtitle;
 const item={kind:'series',id:20,seriesId:5,season:1,epNum:1,title:'Fixture Show',epTitle:'Episode Extended',
  listing:{imdbId:'tt0001234'}};
 const evidence=provider.historyEvidence(item);
 assert.equal(evidence.imdb,'1234');
 assert.equal(evidence.parentCut,'');
 const next={...item,id:21,epNum:2,epTitle:'Episode Theatrical',listing:{},subtitleHistory:evidence,subtitleDetailsImdb:'tt0001234'};
 assert.equal(provider.canMatch(next),true);
 assert.equal(provider.canMatch({...next,subtitleDetailsImdb:'tt0004321'}),false);
 assert.equal(provider.canMatch({...next,subtitleHistory:null}),false);
 assert.equal(provider.historyEvidence({...item,listing:{...item.listing,seriesPart:true}}),null);
 scope='other-account';
 assert.equal(provider.canMatch(next),false);
});

test('legacy series records with ambiguous parent cuts cannot supply automatic matches', () => {
 const {App,requests}=onlineSetup();
 const provider=App.externalSubtitle;
 App.accountStoreScope=()=> 'fixture-account';
 const item={kind:'series',id:20,seriesId:5,season:1,epNum:1,title:'Fixture Show',epTitle:'Episode Extended',
  listing:{imdbId:'tt0001234'},subtitleDetailsImdb:'tt0001234'};
 let rows;
 const search=source=>provider.search(source,'en',null,0,(err,found)=>{assert.ifError(err);rows=found;},true);
 search(item);
 requests[0].reply(200,JSON.stringify({data:[result(1,{parent_imdb_id:1234,season_number:1,episode_number:1},{release:'Extended'})]}));
 provider.saveAutomatic(item,rows[0],'automatic');
 assert.equal(provider.get(item,true).text,'automatic');
 for(const name of [undefined,'fixture show']) {
  const legacy={...item,subtitleHistory:{scope:'fixture-account',imdb:'1234',cut:'',name}};
  assert.equal(provider.get(legacy,true),undefined);
  search(legacy);
  assert.deepEqual(Array.from(rows),[]);
 }
 assert.equal(requests.length,1);
 const namedFavorite={...item,epTitle:'Pilot',subtitleHistory:{scope:'fixture-account',imdb:'1234',cut:'Extended',name:'fixture show'}};
 assert.equal(provider.get(namedFavorite,true).text,'automatic');
 provider.save(item,{language:'en'},'manual');
 assert.equal(provider.get({...item,subtitleHistory:{scope:'fixture-account',imdb:'1234',cut:''}},true).text,'manual');
});

test('automatic episode matching declines same-name parents without a verified identity', () => {
 const {App,requests}=onlineSetup();
 const item={kind:'series',id:2,seriesId:42,imdbId:'tt0001111',season:1,epNum:1,title:'Fixture Show'};
 let results;
 App.externalSubtitle.search(item,'en',null,0,(err,rows)=>{assert.ifError(err);results=rows;},true);
 if(requests.length) requests[0].reply(200,JSON.stringify({data:[
   result(1,{parent_title:item.title,parent_imdb_id:1111,year:2000,season_number:1,episode_number:1}),
   result(2,{parent_title:item.title,parent_imdb_id:2222,year:2020,season_number:1,episode_number:1},{downloads:999})
 ]}));
 assert.deepEqual(Array.from(results),[]);
});

test('automatic cache keeps English separate from saved manual tracks and scopes it to profile and account', () => {
 const {App,requests}=onlineSetup();
 const item={kind:'movie',id:1,title:'Film',year:2020,ext:'mp4',badges:['Extended']};
 const provider=App.externalSubtitle;
 let scope='account-one';
 App.accountStoreScope=()=>scope;
 provider.save(item,{language:'tr',release:'Manual'},'manual');
 let row;
 provider.search(item,'en',null,0,(err,rows)=>{assert.ifError(err);[row]=rows;},true);
 requests[0].reply(200,JSON.stringify({data:[result(1,{title:'Film',year:2020},{release:'Extended'})]}));
 provider.saveAutomatic(item,row,'automatic');
 assert.equal(provider.get(item).text,'manual');
 assert.equal(provider.get(item,true).text,'automatic');
 const displayedAlternate={...item,title:'Title shown for the original copy',badges:[]};
 assert.equal(provider.get(displayedAlternate,true,item).text,'automatic');
 assert.equal(provider.get(displayedAlternate,true,{...item,subtitleUnverified:true}),undefined);
 assert.equal(provider.get({...item,id:2},true),undefined);
 assert.equal(provider.get({...item,year:2021},true),undefined);
 const theatrical={...item,badges:['Theatrical']};
 const conflict={...item,detailsConflict:true};
 for(const unsafe of [theatrical,conflict]){
   assert.equal(provider.get(unsafe,true),undefined);
   provider.saveAutomatic(unsafe,row,'unsafe');
   assert.equal(provider.get(unsafe,true),undefined);
   assert.equal(provider.get(unsafe).text,'manual');
 }
 assert.equal(provider.get(item,true).text,'automatic');
 App.profileId='p2';
 assert.equal(provider.get(item,true),undefined);
 App.profileId='p1';
 scope='account-two';
 assert.equal(provider.get(item,true),undefined);
 scope='account-one';
 assert.equal(provider.get(item,true).text,'automatic');
});

test('a cached episode match is tied to the parent IMDb identity', () => {
 const {App,requests}=onlineSetup();
 App.accountStoreScope=()=> 'account';
 const item={kind:'series',id:2,seriesId:3,ext:'mp4',season:1,epNum:1,title:'Fixture Show',listing:{imdbId:'tt0001234'}};
 const provider=App.externalSubtitle;
 let row;
 provider.search(item,'en',null,0,(err,rows)=>{assert.ifError(err);[row]=rows;},true);
 requests[0].reply(200,JSON.stringify({data:[result(1,{parent_imdb_id:1234,season_number:1,episode_number:1})]}));
 provider.saveAutomatic(item,row,'automatic');
 assert.equal(provider.get(item,true).text,'automatic');
 const other={...item,listing:{imdbId:'tt0004321'}};
 assert.equal(provider.get(other,true),undefined);
 provider.saveAutomatic(other,row,'wrong parent');
 assert.equal(provider.get(other,true),undefined);
});

test('automatic English is on by default for old and new profiles with a persistent per-profile opt-out', () => {
 const {A}=loadApp();
 A.store.set('sahne_prefs_p1',{sub:'en',subOffWithTrAudio:true});
 A.useProfile('p1');
 assert.equal(A.prefs.autoEnglishSubtitles,true);
 A.prefs.autoEnglishSubtitles=false;
 A.savePrefs();
 const other=A.profiles.add('Fixture profile',1);
 A.useProfile(other);
 assert.equal(A.prefs.autoEnglishSubtitles,true);
 A.useProfile('p1');
 assert.equal(A.prefs.autoEnglishSubtitles,false);
});
