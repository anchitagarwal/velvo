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

// `kept` starts from what an earlier launch left in storage, with its own key.
// `now` is the clock the code under test reads, if not the real one. It runs in
// a context of its own, where a changed Date.now of this file is not seen.
function onlineSetup(kept,now) {
 const {A:App,store}=loadApp({scripts:['discovery']});
 if(kept)kept.forEach((value,name)=>store.set(name,value));
 const requests=[];
 class XHR {
  constructor(){this.headers={};requests.push(this);}
  open(method,url){this.method=method;this.url=url;}
  setRequestHeader(key,value){this.headers[key]=value;}
  send(body){this.body=body;}
  abort(){this.aborted=true;}
  reply(status,value){this.status=status;this.responseText=value;this.onload();}
 }
 vm.runInNewContext(fs.readFileSync('app/js/external-subtitles.js','utf8'),{App,Uint8Array,XMLHttpRequest:XHR,...(now?{Date:{now,parse:Date.parse}}:{})});
 if(!kept)App.externalSubtitle.saveKey('test-key');
 return {App,requests,store};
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

// ---- what the picker needs: distinct files, the allowance and the downloads spent

const film={kind:'movie',id:1,title:'Film',year:2020,ext:'mp4'};
function found(App,requests,data,item=film){
 let rows;
 App.externalSubtitle.search(item,'en',null,0,(err,list)=>{assert.ifError(err);rows=list;},true);
 requests.at(-1).reply(200,JSON.stringify({data}));
 return rows;
}
const raw=(id,extra)=>{const row=result(id,{title:'Film',year:2020});Object.assign(row.attributes,extra);return row;};
const some=(count,first=1)=>Array.from({length:count},(_,i)=>result(first+i,{title:'Film',year:2020},{downloads:2000-first-i}));

test('repeated files and known parts are dropped before the limit, and machine translations are tried last', () => {
 const {App,requests}=onlineSetup();
 const repeated=[...some(6),...some(6),...some(6),...some(20,7)];
 let rows;
 App.externalSubtitle.search(film,'en',null,0,(err,list)=>{rows=list;});
 requests.at(-1).reply(200,JSON.stringify({data:repeated}));
 assert.deepEqual([rows.length,new Set(rows.map(r=>r.id)).size],[10,10]);
 assert.deepEqual(Array.from(found(App,requests,repeated),r=>r.id),Array.from({length:20},(_,i)=>i+1));
 const parts=raw(5,{download_count:9000,nb_cd:2});
 const signs=raw(6,{download_count:8000,foreign_parts_only:true});
 const machine=raw(7,{download_count:7000,machine_translated:true});
 assert.deepEqual(Array.from(found(App,requests,[parts,signs,machine,...some(2)]),r=>r.id),[1,2,7]);
 for(const part of [{nb_cd:'2'},{files:[{file_id:8,cd_number:2}]},{files:[{file_id:8,file_name:'Film.2020.CD1.srt'}]},{files:[{file_id:8},{file_id:9}]}])
  assert.equal(found(App,requests,[raw(8,part)]).length,0,JSON.stringify(part));
 const named=(release,title='Film',file_name='subtitle.srt')=>found(App,requests,[result(8,{title,year:2020},{release,fileName:file_name})],{...film,title}).length;
 for(const release of ['Film.2020.CD1','Film 2020 cd 2 XviD','Film.2020.CD-1','Film_2020_CD1of2','CD1'])assert.equal(named(release),0,release);
 for(const [release,title] of [['Film.2020.2CD'],['Film.2020.ABCD.1'],['Film.2020.CD10x'],['The.CD.1.Story.2020.1080p','The CD 1 Story'],['ABCD.2.2020','ABCD 2'],['A.Long.Film.Name.2020.WEB','A Long Film Name']])
  assert.equal(named(release,title),1,release);
 assert.equal(named('The.CD.1.Story.2020.CD2','The CD 1 Story'),0);
 assert.equal(named('','The CD 1 Story','The.CD.1.Story.2020.srt'),1);
 App.externalSubtitle.search(film,'en',null,0,(err,list)=>{rows=list;});
 requests.at(-1).reply(200,JSON.stringify({data:[raw(8,{release:'Film.2020.CD1'})]}));
 assert.equal(rows.length,1,'by hand it is listed');
 for(const whole of [{nb_cd:1},{files:[{file_id:8,cd_number:1,file_name:'Film.2020.srt'}]},{foreign_parts_only:false}])
  assert.equal(found(App,requests,[raw(8,whole)]).length,1,JSON.stringify(whole));
 // Twenty parts in front hide nothing, and a search by hand lists them.
 assert.equal(found(App,requests,[...Array.from({length:20},(_,i)=>raw(100+i,{nb_cd:2,download_count:9000})),...some(2)]).length,2);
 App.externalSubtitle.search(film,'en',null,0,(err,list)=>{rows=list;});
 requests.at(-1).reply(200,JSON.stringify({data:[parts,signs]}));
 assert.equal(rows.length,2);
});

test('the answer to a download says what is left and holds further ones for the time given', () => {
 const {App,requests}=onlineSetup(), P=App.externalSubtitle, HOUR=3600000;
 const ask=(status,body,headers={})=>{
  let answer;
  P.download({id:3},(err,text,cues,a)=>{answer=a;});
  const xhr=requests.at(-1);
  xhr.getResponseHeader=name=>headers[name]||null;
  const count=requests.length;
  xhr.reply(status,typeof body==='string'?body:JSON.stringify(body));
  if(requests.length>count)requests.at(-1).reply(200,'1\n00:00:01,000 --> 00:00:02,000\nHi');
  return {...answer};
 };
 const left=()=>Math.round((P.heldUntil()-Date.now())/60000);
 const reset=new Date(Date.now()+3*HOUR).toISOString(), link='https://dl.opensubtitles.com/3';
 let a=ask(200,{link,remaining:4,reset_time_utc:reset});
 assert.deepEqual([a.granted,a.limited,a.refused,P.heldUntil()],[true,false,false,0]);
 a=ask(200,{link,remaining:0,reset_time_utc:reset});
 assert.deepEqual([a.granted,a.limited,a.refused,left()],[true,true,false,180]);
 a=ask(200,{link,remaining:9});assert.equal(P.heldUntil(),0,'a file handed out ends the hold');
 a=ask(406,{remaining:0,reset_time_utc:reset});assert.deepEqual([a.limited,a.refused,left()],[true,true,180]);
 P.saveKey('second-key');assert.equal(P.heldUntil(),0);
 a=ask(406,{remaining:12});assert.deepEqual([a.limited,a.refused,P.heldUntil()],[false,true,0],'only this file');
 a=ask(406,'not json');assert.deepEqual([a.limited,left()],[true,60]);
 P.saveKey('third-key');
 a=ask(429,'',{'Retry-After':'600'});assert.deepEqual([a.limited,a.refused,left()],[true,true,10]);
 a=ask(429,'');assert.equal(left(),1);
 a=ask(429,'',{'Retry-After':'999999'});assert.equal(left(),60);
 P.saveKey('fourth-key');
 a=ask(406,{remaining:0,reset_time_utc:'2999-01-01T00:00:00Z'});assert.equal(left(),24*60,'never longer than a day');
 P.saveKey('fifth-key');
 for(const status of [500,503]){a=ask(status,'');assert.deepEqual([a.limited,a.refused,P.heldUntil()],[false,false,0]);}
 a=ask(401,'');assert.deepEqual([a.limited,a.refused],[false,true]);
 let error;
 P.search(film,'en',null,0,err=>{error=err;},true);
 requests.at(-1).getResponseHeader=()=>'30';requests.at(-1).reply(429,'');
 assert.ok(error&&P.heldUntil()>Date.now());
});

test('Retry-After may be a date', () => {
 const {App,requests}=onlineSetup(), P=App.externalSubtitle;
 let n=0;
 const held=(after,date)=>{
  P.saveKey('key-'+n++);
  P.download({id:3},()=>{});
  requests.at(-1).getResponseHeader=name=>name==='Retry-After'?after:name==='Date'?date||null:null;
  requests.at(-1).reply(429,'');
  return Math.round((P.heldUntil()-Date.now())/1000);
 };
 const near=(value,wanted)=>assert.ok(Math.abs(value-wanted)<=2,value+' '+wanted);
 const at=seconds=>new Date(Date.now()+seconds*1000).toUTCString();
 near(held(at(300)),300);
 near(held(at(9*3600)),3600);
 near(held(at(-300)),60);
 near(held('nonsense'),60);
 near(held(' 300 '),300);
 near(held(at(7500),at(7200)),300);       // a TV clock two hours behind
});

test('an answer to an earlier key changes nothing about the allowance of the present one', () => {
 const {App,requests}=onlineSetup(), P=App.externalSubtitle, link='https://dl.opensubtitles.com/3';
 const reset=new Date(Date.now()+3*3600000).toISOString();
 const late=(start,status,body)=>{
  P.saveKey('old-key');start();const xhr=requests.at(-1);xhr.getResponseHeader=()=>'600';
  P.saveKey('new-key');
  return ()=>xhr.reply(status,JSON.stringify(body));
 };
 const download=()=>P.download({id:3},()=>{}), manual=()=>P.search(film,'en',null,0,()=>{}), automatic=()=>P.search(film,'en',null,0,()=>{},true);
 for(const answer of [late(download,429,{}),late(download,406,{remaining:0,reset_time_utc:reset}),late(download,200,{link,remaining:0,reset_time_utc:reset}),late(manual,429,{}),late(automatic,429,{})]){
  answer();
  assert.equal(P.heldUntil(),0);
 }
 // Nor does it end a hold of the new key.
 const granted=late(download,200,{link,remaining:50});
 download();requests.at(-1).getResponseHeader=()=>'600';requests.at(-1).reply(429,'{}');
 const until=P.heldUntil();assert.ok(until);
 granted();assert.equal(P.heldUntil(),until);
 // Not even once the first key is back: that is a new start.
 P.saveKey('old-key');download();
 const again=requests.at(-1);again.getResponseHeader=()=>'600';
 P.saveKey('new-key');P.saveKey('old-key');again.reply(429,'{}');
 assert.equal(P.heldUntil(),0);
 for(const start of [manual,automatic]){start();const xhr=requests.at(-1);xhr.getResponseHeader=()=>'600';P.saveKey('new-key');P.saveKey('old-key');xhr.reply(429,'{}');assert.equal(P.heldUntil(),0);}
 // The same key is still held.
 P.saveKey('third-key');download();requests.at(-1).getResponseHeader=()=>'600';P.saveKey('third-key');requests.at(-1).reply(429,'{}');
 assert.ok(P.heldUntil());
});

// A saved account, as the player reports it.
function signIn(App,user){
 App.creds={type:'xtream',base:'http://fixture',user,pass:'fixture'};
 App.store.set('iptv_creds',App.creds);
 App.accountSaved=()=>true;
 App.accountStoreScope=()=>'scope-'+user;
}

test('downloads spent on a copy are remembered by identity, never twice and at most ten', () => {
 const {App,requests}=onlineSetup(), P=App.externalSubtitle, ids=item=>Array.from(P.checked(item));
 signIn(App,'one');
 const rows=found(App,requests,some(20));
 assert.deepEqual(ids(film),[]);
 for(const row of rows.slice(0,10))assert.equal(P.reserve(film,row),true);
 assert.equal(P.reserve(film,rows[10]),false,'ten');
 P.refund(film,rows[9]);
 assert.deepEqual(ids(film),[1,2,3,4,5,6,7,8,9]);
 assert.equal(P.reserve(film,rows[2]),false,'the same file twice');
 assert.equal(P.reserve(film,rows[11]),true);
 assert.equal(P.reserve({...film,id:2},rows[12]),false,'a row found for another copy');
 // Details add an ID to the same copy. Another ID, year, copy or cut is not it.
 const detailed={...film,imdbId:'tt1234567'};
 assert.equal(ids(detailed).length,10);
 for(const other of [{...film,id:2},{...film,ext:'mkv'},{...film,badges:['Extended']},{...film,year:2021}])assert.deepEqual(ids(other),[]);
 for(const [item,n] of [[{...film,id:7},1],[{...film,id:7,imdbId:'tt1234567'},2]]){
  assert.equal(P.reserve(item,found(App,requests,some(3),item)[n]),true);
 }
 assert.deepEqual(ids({...film,id:7,imdbId:'tt1234567'}),[2,3],'one record, whichever was first');
 assert.deepEqual(ids({...film,id:7,imdbId:'tt7654321'}),[]);
 App.profileId='p2';assert.deepEqual(ids(film),[]);
 App.profileId='p1';signIn(App,'two');assert.deepEqual(ids(film),[]);
 signIn(App,'one');assert.equal(ids(film).length,10,'back again');
});

test('records of spent downloads are bounded, survive bad data and fail closed', () => {
 // Each look at the clock is a second later, so that no two uses are at once.
 let time=Date.now();
 const {App,requests}=onlineSetup(null,()=>time+=1000), P=App.externalSubtitle, name=App.pk('velvo_subtitle_checks');
 signIn(App,'one');
 const [row,next]=found(App,requests,some(2));
 assert.equal(P.reserve(film,row),true);
 const good=App.store.get(name), [code]=Object.keys(good.accounts);
 assert.match(code,/^a[0-9a-z]{1,7}$/);
 for(const bad of ['x',5,[],{accounts:good.accounts},{salt:good.salt},{salt:good.salt,accounts:'x'},{salt:good.salt,accounts:[]},...['x',[],{},{entries:'x'},{entries:[]},{entries:{'not json':{ids:[1]}}}].map(account=>({salt:good.salt,accounts:{[code]:account}}))]){
  App.store.set(name,bad);
  assert.equal(P.checked(film).length,0);
  assert.equal(P.reserve(film,row),true,JSON.stringify(bad));
  assert.deepEqual(Array.from(P.checked(film)),[1]);
 }
 const entries={};
 for(let i=0;i<320;i++)entries[JSON.stringify(['movie','x'+i,'mp4','film',2020,'','',"",0,0])]={ids:[1],at:i};
 App.store.set(name,{salt:good.salt,accounts:{[code]:{at:1,entries}}});
 assert.equal(P.reserve(film,row),true);
 const kept=App.store.get(name).accounts[code].entries;
 assert.equal(Object.keys(kept).length,300);
 assert.ok(!Object.keys(kept).some(key=>/"x0"/.test(key)),'the oldest go first');
 // Four accounts for each profile, the one used longest ago goes first.
 for(const user of ['two','three','four','one','five']){signIn(App,user);P.reserve({...film,id:9},found(App,requests,some(1),{...film,id:9})[0]);}
 assert.equal(Object.keys(App.store.get(name).accounts).length,4);
 signIn(App,'two');assert.equal(P.checked({...film,id:9}).length,0);
 for(const user of ['one','three','four','five']){signIn(App,user);assert.equal(P.checked({...film,id:9}).length,1,user);}
 signIn(App,'one');
 const set=App.store.set;
 App.store.set=(key,value)=>{if(key!==name)set.call(App.store,key,value);};
 assert.equal(P.reserve(film,next),false);
 App.store.set=set;
 // Nothing is spent without a place to keep the winner, or for an account
 // that is not the saved one.
 App.accountStoreScope=()=>null;assert.equal(P.reserve(film,next),false);
 App.accountSaved=()=>false;assert.equal(P.reserve(film,next),false);
 App.store.set('iptv_creds',null);
 assert.equal(P.reserve(film,next),true,'an unsaved account ends with the session');
 assert.deepEqual(Array.from(P.checked(film)),[2]);
});

test('a hold that storage refuses lasts for the session, and only for its key', () => {
 const {App,requests}=onlineSetup(), P=App.externalSubtitle, set=App.store.set;
 const row=found(App,requests,some(1))[0];
 const ask=(status,body,after)=>{P.download(row,()=>{});const xhr=requests.at(-1);if(after)xhr.getResponseHeader=name=>name==='Retry-After'?after:'';xhr.reply(status,JSON.stringify(body));};
 let refuse=/quota/;
 App.store.set=(key,value)=>{if(!refuse||!refuse.test(key))set.call(App.store,key,value);};
 ask(429,{},'600');
 const until=P.heldUntil();
 assert.ok(until>Date.now()+590000&&until<=Date.now()+600000);
 assert.equal(App.store.get('velvo_subtitle_quota',null),null);
 // A key that could not be replaced keeps its hold.
 refuse=/quota|key/;P.saveKey('second-key');
 assert.deepEqual([P.key(),P.heldUntil()],['test-key',until]);
 refuse=/quota/;P.saveKey('second-key');
 assert.equal(P.heldUntil(),0,'another key');
 // An old hold that cannot be removed does not come back for the new key.
 refuse=null;ask(429,{},'600');assert.ok(App.store.get('velvo_subtitle_quota').until);
 refuse=/quota/;P.saveKey('third-key');
 assert.equal(P.heldUntil(),0);
 // A late answer to an earlier key changes nothing, one file handed out ends a hold.
 P.download(row,()=>{});const late=requests.at(-1);late.getResponseHeader=()=>'600';
 P.saveKey('fourth-key');late.reply(429,'{}');assert.equal(P.heldUntil(),0);
 ask(429,{},'600');assert.ok(P.heldUntil());
 ask(200,{link:'https://dl.opensubtitles.com/1',remaining:9});assert.equal(P.heldUntil(),0);
 App.store.set=set;
});

// One launch of the app. `limit` is a download the service answers with 429,
// `relaunch` starts again from storage alone. Writes matching `refuse` fail.
function keySession(kept) {
 const session=onlineSetup(kept), {App,requests,store}=session, P=App.externalSubtitle, set=App.store.set;
 session.refuse=null;
 App.store.set=(name,value)=>{if(!session.refuse||!session.refuse.test(name))set.call(App.store,name,value);};
 const ask=()=>{P.download({id:3},()=>{});const xhr=requests.at(-1);xhr.getResponseHeader=name=>name==='Retry-After'?'600':'';return ()=>xhr.reply(429,'{}');};
 return Object.assign(session,{P,ask,limit:()=>{ask()();return P.heldUntil();},relaunch:()=>keySession(new Map(store))});
}
const QUOTA='velvo_subtitle_quota', KEY='velvo_opensubtitles_key';

test('a replaced key does not inherit the hold of the earlier one after a restart', () => {
 for(const next of ['second-key','']){
  const first=keySession(), until=first.limit();
  assert.ok(until>Date.now());
  assert.equal(first.relaunch().P.heldUntil(),until,'the same key is still held');
  first.refuse=/quota/;first.P.saveKey(next);
  assert.ok(first.store.get(QUOTA).includes(until),'the old hold stayed in storage');
  assert.equal(first.P.heldUntil(),0);
  const second=first.relaunch();
  assert.deepEqual([second.P.key(),second.P.heldUntil()],[next,0]);
  // The first key again is a new entry, which the old hold does not name.
  second.refuse=/quota/;second.P.saveKey('test-key');
  assert.equal(second.P.heldUntil(),0);
  const third=second.relaunch();
  assert.deepEqual([third.P.key(),third.P.heldUntil()],['test-key',0]);
  const again=third.limit();
  assert.ok(again);assert.equal(third.relaunch().P.heldUntil(),again);
 }
});

test('a key saved again or not replaced keeps its hold after a restart', () => {
 const s=keySession(), until=s.limit(), version=s.P.keyVersion();
 s.P.saveKey('test-key');
 assert.deepEqual([s.P.heldUntil(),s.P.keyVersion()],[until,version]);
 assert.equal(s.relaunch().P.heldUntil(),until);
 for(const refuse of [/key/,/key|quota/]){
  s.refuse=refuse;s.P.saveKey('second-key');s.P.saveKey('');
  assert.deepEqual([s.P.key(),s.P.heldUntil(),s.P.keyVersion()],['test-key',until,version]);
  const next=s.relaunch();
  assert.deepEqual([next.P.key(),next.P.heldUntil()],['test-key',until]);
 }
});

test('a hold storage refuses and a late answer never reach another key after a restart', () => {
 const s=keySession(), until=s.limit();
 // The second key is held in memory only; the hold left in storage is not its own.
 s.refuse=/quota/;s.P.saveKey('second-key');
 const late=s.ask();
 assert.ok(s.limit()>=until);
 assert.equal(s.relaunch().P.heldUntil(),0);
 s.refuse=null;s.P.saveKey('third-key');late();
 assert.equal(s.P.heldUntil(),0);
 assert.equal(s.relaunch().P.heldUntil(),0);
});

test('a key and hold saved by an earlier version are used as they are', () => {
 const until=Date.now()+600000;
 const installed=()=>keySession(new Map([[KEY,'"installed-key"'],[QUOTA,JSON.stringify({until})]]));
 const s=installed();
 assert.deepEqual([s.P.key(),s.P.heldUntil()],['installed-key',until]);
 s.P.saveKey('installed-key');
 assert.equal(s.store.get(KEY),'"installed-key"');
 assert.equal(s.relaunch().P.heldUntil(),until);
 const held=s.limit();assert.equal(s.relaunch().P.heldUntil(),held);
 const replaced=installed();
 replaced.refuse=/quota/;replaced.P.saveKey('second-key');
 const next=replaced.relaunch();
 assert.deepEqual([next.P.key(),next.P.heldUntil()],['second-key',0]);
 for(const damaged of ['{}','{"key":5}','7','null','not json']){
  assert.equal(keySession(new Map([[KEY,damaged]])).P.key(),'');
 }
});

test('the stored hold names its key by a random code only', () => {
 const codes=[1,2].map(()=>{
  const s=keySession();s.limit();
  const {until,id,...rest}=JSON.parse(s.store.get(QUOTA));
  assert.deepEqual([typeof until,typeof id,rest],['number','string',{}]);
  assert.ok(id.length>=8);
  s.store.forEach((value,name)=>{if(name!==KEY)assert.doesNotMatch(value,/test-key/,name);});
  return id;
 });
 assert.notEqual(codes[0],codes[1],'the same key gives another code');
});

test('an account is known by its usual endpoint and username alone, and only by a code', () => {
 const {App,requests}=onlineSetup(), P=App.externalSubtitle;
 const [row]=found(App,requests,some(1));
 const use=creds=>{App.creds=creds;App.store.set('iptv_creds',creds);App.accountSaved=()=>true;App.accountStoreScope=()=>'scope';return P.checked(film).length;};
 const x=(base,user,pass='p')=>({type:'xtream',base,user,pass}), m=url=>({type:'m3u',url});
 const start=creds=>{App.store.set(App.pk('velvo_subtitle_checks'),null);use(creds);assert.equal(P.reserve(film,row),true);};
 for(const [a,b,same] of [
  [x('http://h:8080','u'),x('http://h:8080','u','other'),1],[x('http://h:80','u'),x('http://H','u'),1],[x('http://h:443','u'),x('https://H','u'),0],[x('https://h:443','u'),x('https://H','u'),1],[x('http://h','u'),x('https://h','u'),0],[x('http://h','u'),x('http://h/panel','u'),0],[x('h','u'),x('http://h/','u'),1],
  [x('http://h:8080','u'),x('http://h:8081','u'),0],[x('http://h','u'),x('http://h','v'),0],[x('http://h','u'),m('http://h/get.php?username=u'),0],
  [m('http://h/get.php?username=u&password=p'),m('http://h/get.php?password=q&username=u'),1],[m('http://h/get.php?username=u&password=p'),m('http://h/get.php?username=u&password=p&output=ts'),0],[m('http://h/get.php?username=u&password=p&type=m3u_plus&output=ts'),m('http://h/get.php?output=ts&username=u&type=m3u_plus&password=q'),1],[m('http://h/get.php?username=u&password=p'),m('http://h/x/get.php?username=u&password=p'),0],
  [m('http://h/get.php?username=u&password=p'),m('http://h/get.php?username=v&password=p'),0],
 ]){
  start(a);
  assert.equal(use(b),same,JSON.stringify([a,b]));
 }
 // A path, another field or a name without a password may be a token. Such an
 // address is not used, nor is one that cannot be read. Only the scope of the
 // active account tells those apart.
 // The code does not depend on the address, as it is the same for another one.
 const secret=[m('http://h/token-1/list.m3u'),m('http://u:p@h/list'),m('http://u:p@h/get.php?username=u&password=p'),m('http://h/get.php?username=u'),m('http://h/get.php?username=u&password=p&key=1'),m('http://h/get.php?username=u&password=p&output=token'),m('http://h/get.php?username=u&password=p&password=q'),m('http://h/get.php?username=u&password=p#x'),x('http://h/token','u'),x('http://u:p@h','u'),x('http://h?token=1','u'),m('http://i/a?token=1'),m('http://token@h/list'),m('http://token:@h/list'),m('http://u:p/w@h/list'),m('http://h/get.php?username=&password=p'),x('','u'),x('http://h','')];
 let anonymous='';
 for(const creds of secret){
  start(creds);
  const record=App.store.get(App.pk('velvo_subtitle_checks')), [code]=Object.keys(record.accounts);
  assert.equal(record.accounts[code].anonymous,true,JSON.stringify(creds));
  App.store.set(App.pk('velvo_subtitle_checks'),{salt:'fixed-salt',accounts:{}});
  assert.equal(P.reserve(film,row),true);
  const [fixed]=Object.keys(App.store.get(App.pk('velvo_subtitle_checks')).accounts);
  assert.ok(!anonymous||anonymous===fixed);anonymous=fixed;
  App.accountStoreScope=()=>'scope-2';assert.equal(P.checked(film).length,0,'another scope');
 }
 // Unsaved lists are told apart in memory.
 App.accountSaved=()=>false;App.store.set('iptv_creds',null);
 App.creds=secret[0];assert.equal(P.reserve(film,row),true);
 App.creds=secret[1];assert.equal(P.checked(film).length,0);
 App.creds={...secret[0]};assert.equal(P.checked(film).length,1);
 // The code differs between profiles and says nothing by itself.
 const codes=[];
 for(const profile of ['p1','p2']){App.profileId=profile;start(x('http://h','u'));codes.push(Object.keys(App.store.get(App.pk('velvo_subtitle_checks')).accounts)[0]);}
 assert.notEqual(codes[0],codes[1]);
});
