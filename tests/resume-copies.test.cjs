const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup(records, categories = []) {
  const requests = [], values = new Map();
  class XHR {
    open(method, url) { this.url = new URL(url); }
    send() { requests.push(this); }
  }
  const context = vm.createContext({
    window:{}, navigator:{}, document:{addEventListener(){}}, XMLHttpRequest:XHR,
    localStorage:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)}
  });
  ['core','movie-ratings','discovery'].forEach(file => vm.runInContext(fs.readFileSync('app/js/'+file+'.js','utf8'),context));
  const App=context.App, loads=[];
  App.creds={type:'xtream'};
  App.prefs.audio='en-hi';
  App.loadCats=(type,cb)=>cb(null,categories);
  App.loadList=(type,id,cb)=>{loads.push([type,id]);cb(null,records.map(App.toItem.movie));};
  App.dropCache=()=>{};
  return {App,loads,requests};
}

function movie(id,name,ext='mp4',fields={}) {
  return {stream_id:id,name,container_extension:ext,category_id:'main',...fields};
}
function copies(App,original,excluded=[]) {
  let result;
  App.findResumeCopies(original,excluded,(err,data)=>{assert.ifError(err);result=data;});
  return Array.from(result);
}

test('resume copies prefer compatible MP4s, omit original and attempted streams, and return at most three',()=>{
  const records=[
    movie(1,'Fixture Film (2025) | EN','mp4',{imdb_id:'tt1234567'}),
    movie(2,'Fixture Film (2025) | English','mkv',{imdb_id:'tt1234567',added:100}),
    movie(3,'Fixture Film - 2025 | ENG','mp4',{added:20}),
    movie(4,'Fixture Film (2025) | EN','mp4',{added:50}),
    movie(5,'Fixture Film (2025) | EN','mp4',{added:30}),
    movie(6,'Fixture Film (2025) | EN','mkv',{added:5}),
    movie(7,'Fixture Film (2025) | English','unknown',{added:500})
  ];
  const {App,loads,requests}=setup(records);
  const original=App.toItem.movie(records[0]);
  assert.deepEqual(copies(App,original,['4']).map(item=>item.id),[5,3,2]);
  assert.deepEqual(copies(App,original,['4',5,3]).map(item=>item.id),[2,6]);
  assert.deepEqual(loads,[['movie',null]]);
  assert.equal(requests.length,0);
});

test('exact title-year matching rejects foreign titles, conflicting external IDs, remakes, extras and different cuts',()=>{
  const original={id:1,type:'movie',title:'L’Étoile',year:'2025',imdbId:'tt1234567',badges:['EN']};
  const {App}=setup([
    movie(2,"L'E\u0301toile (2025) | English"),
    movie(3,"L'Etoile (2025) | English"),
    movie(4,"L'E\u0301toile (2024) | English"),
    movie(5,"L'E\u0301toile (2025) | English",'mp4',{imdb_id:'tt7654321'}),
    movie(6,"L'E\u0301toile (2025) | English | Extended Version"),
    movie(7,"L'E\u0301toile (2025) | English | Director's Cut"),
    movie(8,"L'E\u0301toile (2025) | English | Extra"),
    movie(9,"L'E\u0301toile (2025) | Turkish"),
    movie(10,"L'E\u0301toile (2025) | French Subtitles"),
    movie(11,'Other Localized Title (2025) | German','mp4',{imdb_id:'tt1234567'}),
    movie(12,'L’Étoile (2025) | English','mp4',{category_id:'extras'})
  ],[{id:'main',name:'Collection'},{id:'extras',name:'Trailers and bonus features'}]);
  assert.deepEqual(copies(App,original).map(item=>item.id),[2,10]);
});

test('an exact verified external ID permits a differently normalized title only without a conflicting year or edition',()=>{
  const original={id:1,type:'movie',title:'Original name',year:'2025',imdbId:'tt1234567'};
  const {App}=setup([
    movie(2,'Alternate name (2025)','mkv',{imdb_id:'tt1234567'}),
    movie(3,'Alternate name (2024)','mp4',{imdb_id:'tt1234567'}),
    movie(4,'Alternate name (2025) | Extended Version','mp4',{imdb_id:'tt1234567'}),
    movie(5,'Original name (2025)','mp4',{imdb_id:'tt7654321'}),
    movie(6,'An unrelated name (2025)','mp4'),
    movie(7,'Original name (2025)','mp4')
  ]);
  assert.deepEqual(copies(App,original).map(item=>item.id),[7,2]);
});

test('known English/Hindi alternatives and unknown audio remain eligible, while an explicitly incompatible audio label is excluded',()=>{
  const original={id:1,type:'movie',title:'Sample',year:'2025'};
  const {App}=setup([
    movie(2,'Sample (2025) | Hindi','mp4',{added:10}),
    movie(3,'Sample (2025) | German','mp4',{added:90}),
    movie(4,'Sample (2025) | English','mkv',{added:20}),
    movie(5,'Sample (2025) | MULTI','mkv',{added:1}),
    movie(6,'Sample (2025) | Spanish Subtitles','mp4',{added:4}),
    movie(7,'Sample (2025)','mp4',{category_id:'german',added:100})
  ],[{id:'main',name:'Collection'},{id:'german',name:'German Movies'}]);
  const result=copies(App,original);
  assert.deepEqual(result.map(item=>item.id),[2,6,4]);
  assert.equal(result[0].language,'Hindi');
  assert.equal(result[1].language,undefined);
  assert.equal(result[2].language,'English');
});

test('missing usable identity returns no copies without loading the catalog',()=>{
  const {App,loads}=setup([]);
  assert.deepEqual(copies(App,{id:1,type:'movie',title:'Unknown release'}),[]);
  assert.deepEqual(loads,[]);
});

test('resume lookup propagates asynchronous catalog failure without caching a false result',()=>{
  const {App}=setup([movie(2,'Sample (2025)')]);
  let callback;
  const original={id:1,title:'Sample',year:'2025',type:'movie'};
  const saved=App.loadList;
  App.loadList=(type,id,cb)=>{callback=cb;};
  let error,first;
  App.findResumeCopies(original,[],(err,items)=>{error=err;first=items;});
  callback('fixture failure');
  assert.ok(error);
  assert.deepEqual(Array.from(first||[]),[]);
  App.loadList=saved;
  assert.deepEqual(copies(App,original).map(item=>item.id),[2]);
});

// The player passes its own item: Details title, year and ID, plus the flag
// for a copy chosen from a version menu.
function chosen(App,record,fields={}) {
  const item=App.toItem.movie(record);
  return {kind:'movie',id:item.id,ext:item.ext,title:item.title,year:item.year,imdbId:item.imdbId,badges:item.badges,pickedCopy:true,...fields};
}

test('a chosen copy finds a safe same-year copy whose title differs only in release tags',()=>{
  const records=[
    movie(1,'Same Film 1080p CAM','mp4',{year:'2020'}),
    movie(2,'Same Film 720p','mp4',{year:'2020',duration_secs:5400}),
    movie(3,'Same Film 720p','mp4',{year:'2019'}),
    movie(4,'Same Film Part 2 720p','mp4',{year:'2020'})
  ];
  const {App,loads,requests}=setup(records);
  const result=copies(App,chosen(App,records[0]));
  assert.deepEqual(result.map(item=>item.id),[2]);
  // Ordinary resume keeps its exact title rule.
  const {App:plain}=setup(records);
  assert.deepEqual(copies(plain,{...chosen(plain,records[0]),pickedCopy:undefined}),[]);
  assert.deepEqual(loads,[['movie',null]]);
  assert.equal(requests.length,0);
});

test('a chosen copy is offered only copies from its own matched group, never an ambiguous outsider',()=>{
  const records=[
    movie(1,'Twin Fixture (2020) | 720p','mp4',{imdb_id:'tt1111111'}),
    movie(2,'Twin Fixture (2020)','mp4',{imdb_id:'tt2222222'}),
    movie(3,'Twin Fixture (2020) | 1080p','mp4'),
    movie(4,'Twin Fixture (2020) | 4K','mkv',{imdb_id:'tt1111111'})
  ];
  const {App}=setup(records);
  assert.deepEqual(copies(App,chosen(App,records[0])).map(item=>item.id),[4]);
  // Ordinary resume still matches the untagged title as before.
  assert.deepEqual(copies(App,{...chosen(App,records[0]),pickedCopy:false}).map(item=>item.id),[3,4]);
  // The ambiguous copy belongs to no group, so it has nothing to offer.
  assert.deepEqual(copies(App,chosen(App,records[2])),[]);
});

test('group membership alone never admits a copy, and conflicting Details metadata admits none',()=>{
  const records=[
    movie(1,'Same Film 1080p','mp4',{year:'2020',imdb_id:'tt1234567'}),
    movie(2,'Localized Name','mp4',{year:'2020',imdb_id:'tt1234567',added:9}),
    movie(3,'Same Film 720p','mp4',{year:'2020'})
  ];
  const {App}=setup(records);
  assert.deepEqual(copies(App,chosen(App,records[0])).map(item=>item.id),[2,3]);
  // Without an ID, only the matching title qualifies.
  assert.deepEqual(copies(App,chosen(App,records[0],{imdbId:''})).map(item=>item.id),[3]);
  // Details naming another film, another year or another title finds nothing.
  assert.deepEqual(copies(App,chosen(App,records[0],{imdbId:'tt7654321'})),[]);
  assert.deepEqual(copies(App,chosen(App,records[0],{year:'2021'})),[]);
  assert.deepEqual(copies(App,chosen(App,records[2],{title:'Other Film'})),[]);
});

test('a chosen copy keeps cut, language, supplement, container, year and runtime safety',()=>{
  const records=[
    movie(1,'Same Film 720p English','mp4',{year:'2020'}),
    movie(2,'Same Film 1080p German','mp4',{year:'2020',added:50}),
    movie(3,'Same Film 1080p Hindi','mp4',{year:'2020',added:40}),
    movie(4,'Same Film 1080p Director’s Cut','mp4',{year:'2020',added:30}),
    movie(5,'Same Film 1080p Trailer','mp4',{year:'2020',added:20}),
    movie(6,'Same Film 4K','unknown',{year:'2020',added:10}),
    movie(7,'Same Film 2160p','mkv',{year:'2020',added:5})
  ];
  const {App}=setup(records);
  App.toItem.movie=(raw=>{const base=App.toItem.movie;return r=>({...base(r),durSec:r.stream_id===3?5400:0});})();
  // An explicit English copy is not widened to Hindi by the audio preference.
  assert.deepEqual(copies(App,chosen(App,records[0])).map(item=>item.id),[7]);
  // A copy of unknown language uses the preference, English then Hindi.
  const result=copies(App,chosen(App,records[6]));
  assert.deepEqual(result.map(item=>item.id),[3,1]);
  assert.equal(result[0].language,'Hindi');
  assert.equal(result[0].durationSec,5400);
  assert.deepEqual(copies(App,chosen(App,records[6]),[3]).map(item=>item.id),[1]);
  // The original's own cut is kept.
  assert.deepEqual(copies(App,chosen(App,records[3])),[]);
});

test('Details ID and year are checked against every record in the chosen copy group',()=>{
  const records=[
    movie(1,'Group Film 1080p','mp4',{year:'2020'}),
    movie(2,'Group Film 720p','mp4',{year:'2020'}),
    movie(3,'Group Film 4K','mkv',{year:'2020',imdb_id:'tt1111111'})
  ];
  const {App}=setup(records);
  // All three share one group under tt1111111.
  assert.deepEqual(copies(App,chosen(App,records[0])).map(item=>item.id),[2,3]);
  assert.deepEqual(copies(App,chosen(App,records[0],{imdbId:'tt1111111'})).map(item=>item.id),[2,3]);
  // Details naming another film offers nothing, not even the ID-less sibling.
  assert.deepEqual(copies(App,chosen(App,records[0],{imdbId:'tt2222222'})),[]);
  assert.deepEqual(copies(App,chosen(App,records[1],{imdbId:'tt2222222'})),[]);
  assert.deepEqual(copies(App,chosen(App,records[0],{year:'2021'})),[]);
  // Ordinary resume is unchanged: an exact title still matches without IDs.
  assert.deepEqual(copies(App,{...chosen(App,records[0]),pickedCopy:false}),[]);
});

test('a chosen copy whose year sits before a bracketed tag still finds its sibling',()=>{
  const records=[movie(1,'Test (2022) [4K]','mp4'),movie(2,'Test (2022) [1080p]','mp4'),movie(3,'Test (2021) [720p]','mp4')];
  const {App,requests}=setup(records);
  const original=chosen(App,records[0]);
  assert.equal(original.year,'');
  assert.deepEqual(copies(App,original).map(item=>item.id),[2]);
  assert.equal(requests.length,0);
});

test('generic Details keeps the chosen record cut and language from title, badges and category',()=>{
  const records=[
    movie(1,'Cut Film 1080p Hindi Director’s Cut','mp4',{year:'2020',imdb_id:'tt3333333'}),
    movie(2,'Cut Film 1080p English','mp4',{year:'2020',imdb_id:'tt3333333',added:90}),
    movie(3,'Cut Film 720p','mp4',{year:'2020',imdb_id:'tt3333333',added:80}),
    movie(4,'Cut Film 720p English Director’s Cut','mp4',{year:'2020',imdb_id:'tt3333333',added:70}),
    movie(5,'Cut Film 4K Director’s Cut','mp4',{year:'2020',imdb_id:'tt3333333',added:60}),
    movie(6,'Cut Film 720p Director’s Cut','mp4',{year:'2020',imdb_id:'tt3333333',added:50,category_id:'hindi'}),
    movie(7,'Cut Film | Hindi','mp4',{year:'2020',imdb_id:'tt3333333',added:40}),
    movie(8,'Cut Film 1080p Extended','mp4',{year:'2020',imdb_id:'tt3333333',added:30})
  ];
  const {App}=setup(records,[{id:'main',name:'Movies'},{id:'hindi',name:'Hindi Movies'}]);
  // Details shows only the clean title, year and ID, with no badges.
  const generic=fields=>chosen(App,records[0],{title:'Cut Film',badges:[],...fields});
  assert.deepEqual(copies(App,generic()).map(item=>item.id),[5,6]);
  assert.deepEqual(copies(App,{...generic(),title:'Cut Film (2020)',year:''}).map(item=>item.id),[5,6]);
  // A badge-only Hindi record keeps Hindi; the Director’s Cut in a Hindi category keeps both.
  assert.deepEqual(copies(App,chosen(App,records[6],{title:'Cut Film',badges:[]})).map(item=>item.id),[3]);
  assert.deepEqual(copies(App,chosen(App,records[5],{title:'Cut Film',badges:[]})).map(item=>item.id),[5,1]);
  // Details contradicting the chosen cut or language offers nothing.
  assert.deepEqual(copies(App,generic({title:'Cut Film 1080p Extended'})),[]);
  assert.deepEqual(copies(App,generic({badges:['Extended']})),[]);
  // A bare word in the Details title is not read as a cut.
  assert.deepEqual(copies(App,generic({title:'Cut Film Extended'})).map(item=>item.id),[5,6]);
  assert.deepEqual(copies(App,generic({badges:['English']})),[]);
  // Extended and Director’s Cut stay apart.
  assert.deepEqual(copies(App,chosen(App,records[7],{title:'Cut Film',badges:[]})),[]);
});

test('a chosen copy lookup fails rather than answer for another account or profile',()=>{
  const records=[movie(1,'Same Film 1080p','mp4',{year:'2020'}),movie(2,'Same Film 720p','mp4',{year:'2020'})];
  const {App}=setup(records);
  const original=chosen(App,records[0]);
  let callback;
  App.loadList=(type,id,cb)=>{callback=cb;};
  let error,result;
  App.findResumeCopies(original,[],(err,items)=>{error=err;result=items;});
  App.profileId='other';
  callback(null,records.map(App.toItem.movie));
  assert.ok(error);
  assert.deepEqual(Array.from(result),[]);
});

test('a chosen copy keeps each known cut distinct, read from tags, badges and category, not title words',()=>{
  const id={year:'2020',imdb_id:'tt5151515'};
  const records=[
    movie(1,'Cut Pair 1080p Uncut','mp4',{...id,added:1}),
    movie(2,'Cut Pair 720p Unrated','mp4',{...id,added:90}),
    movie(3,'Cut Pair 4K Uncut','mp4',{...id,added:80}),
    movie(4,'Cut Pair 1080p Final Cut','mp4',{...id,added:70}),
    movie(5,'Cut Pair | 720p | Ultimate Cut','mp4',{...id,added:60}),
    movie(6,'Cut Pair 720p [Alternate Cut]','mp4',{...id,added:50}),
    movie(7,'Cut Pair 720p International Cut','mp4',{...id,added:40}),
    movie(8,'Cut Pair 2160p Final Cut','mp4',{...id,added:30}),
    movie(9,'Cut Pair 720p','mp4',{...id,added:20,category_id:'uncut'}),
    movie(10,'Cut Pair 720p','mp4',{...id,added:10})
  ];
  const {App}=setup(records,[{id:'main',name:'Movies'},{id:'uncut',name:'Uncut Movies'}]);
  assert.deepEqual(copies(App,chosen(App,records[0])).map(item=>item.id),[3,9]);
  assert.deepEqual(copies(App,chosen(App,records[3])).map(item=>item.id),[8]);
  for(const index of [1,4,5,6]) assert.deepEqual(copies(App,chosen(App,records[index])),[]);
  assert.deepEqual(copies(App,chosen(App,records[9])),[]);
  // Ordinary resume keeps its broad buckets: Unrated still joins Uncut.
  assert.ok(copies(App,{...chosen(App,records[0]),pickedCopy:false}).some(item=>item.id===2));

  // A cut word shared by every title is part of the name, not an edition.
  const film=[
    movie(1,'Uncut Gems 1080p','mp4',{year:'2019',imdb_id:'tt5727208'}),
    movie(2,'Uncut Gems 720p','mp4',{year:'2019',imdb_id:'tt5727208',added:20}),
    movie(3,'Uncut Gems 4K Unrated','mp4',{year:'2019',imdb_id:'tt5727208',added:90})
  ];
  const {App:named}=setup(film);
  assert.deepEqual(copies(named,chosen(named,film[0])).map(item=>item.id),[2]);
  assert.deepEqual(copies(named,chosen(named,film[0],{title:'Uncut Gems',badges:[]})).map(item=>item.id),[2]);
});

test('a chosen copy intersects its languages with Details and needs a shared language even from dual audio',()=>{
  const id={year:'2020',imdb_id:'tt6161616'};
  const records=[
    movie(1,'Lang Film 1080p Hindi','mp4',{...id,added:1}),
    movie(2,'Lang Film 720p English','mp4',{...id,added:90}),
    movie(3,'Lang Film 720p Dual English French','mp4',{...id,added:80}),
    movie(4,'Lang Film 4K Dual Hindi English','mp4',{...id,added:60}),
    movie(5,'Lang Film 720p Hindi','mp4',{...id,added:70}),
    movie(6,'Lang Film 720p','mp4',{...id,added:50}),
    movie(7,'Lang Film 720p Multi','mp4',{...id,added:40}),
    movie(8,'Lang Film 1080p','mp4',{...id,added:5})
  ];
  const {App}=setup(records);
  // Hindi choice, Hindi/English Details: never English or dual English/French.
  const details=chosen(App,records[0],{title:'Lang Film',badges:['Hindi','English']});
  assert.deepEqual(copies(App,details).map(item=>item.id),[5,4,6]);
  assert.deepEqual(copies(App,details,[5,4]).map(item=>item.id),[6,7,8]);
  assert.deepEqual(copies(App,chosen(App,records[0])).map(item=>item.id),[5,4,6]);
  // Details naming only English contradict the Hindi choice.
  assert.deepEqual(copies(App,chosen(App,records[0],{title:'Lang Film',badges:['English']})),[]);
  // Unknown language on the choice: Details narrow it to French, no wider.
  assert.deepEqual(copies(App,chosen(App,records[7],{badges:['French']})).map(item=>item.id),[3,6,7]);
  // Ordinary resume is unchanged and still accepts dual audio.
  assert.ok(copies(App,{...chosen(App,records[0]),pickedCopy:false}).some(item=>item.id===3));
});

test('a chosen copy keeps its cut after codecs and unknown release noise, and Cinema Cut stays apart from Roadshow',()=>{
  const id={year:'2020',imdb_id:'tt7171717'};
  const records=[
    movie(1,'Noise Film 1080p Uncut AAC','mp4',{...id,added:1}),
    movie(2,'Noise Film 720p Unrated AAC','mp4',{...id,added:90}),
    // AV2 stands for a codec the tag grammar does not know.
    movie(3,'Noise Film 4K Uncut AV2','mp4',{...id,added:80}),
    movie(4,'Noise Film 720p Unrated AV2','mp4',{...id,added:70}),
    movie(5,'Noise Film Uncut 720p AV2','mp4',{...id,added:60}),
    movie(6,'Noise Film Unrated 1080p','mp4',{...id,added:50}),
    movie(7,'Noise Film 720p','mp4',{...id,added:40})
  ];
  const {App}=setup(records);
  assert.deepEqual(copies(App,chosen(App,records[0])).map(item=>item.id),[3,5]);
  assert.deepEqual(copies(App,chosen(App,records[0],{title:'Noise Film',badges:[]})).map(item=>item.id),[3,5]);
  assert.deepEqual(copies(App,chosen(App,records[3])).map(item=>item.id),[2,6]);
  assert.deepEqual(copies(App,chosen(App,records[4])).map(item=>item.id),[3,1]);
  // An untagged copy is not assumed to share a cut, and vice versa.
  assert.deepEqual(copies(App,chosen(App,records[6])),[]);
  // Ordinary resume is unchanged.
  assert.ok(copies(App,{...chosen(App,records[0]),pickedCopy:false}).some(item=>item.id===2));

  const road={year:'2021',imdb_id:'tt7272727'};
  const cuts=[
    movie(1,'Road Film 1080p Cinema Cut','mp4',{...road,added:1}),
    movie(2,'Road Film 720p Roadshow','mp4',{...road,added:90}),
    movie(3,'Road Film 720p Roadshow AAC','mp4',{...road,added:80}),
    movie(4,'Road Film 4K Cinema Cut AV2','mp4',{...road,added:70}),
    movie(5,'Road Film 720p Cinema Cut AAC','mp4',{...road,added:60})
  ];
  const {App:roads}=setup(cuts);
  assert.deepEqual(copies(roads,chosen(roads,cuts[0])).map(item=>item.id),[4,5]);
  assert.deepEqual(copies(roads,chosen(roads,cuts[1])).map(item=>item.id),[3]);
});

test('a chosen Hindi copy with Hindi and English Details never gets English or dual English French copies behind codecs',()=>{
  const id={year:'2020',imdb_id:'tt7373737'};
  const records=[
    movie(1,'Lang Noise 1080p Hindi AAC','mp4',{...id,added:1}),
    movie(2,'Lang Noise 720p English AAC','mp4',{...id,added:90}),
    movie(3,'Lang Noise 720p Dual English French AAC','mp4',{...id,added:85}),
    movie(4,'Lang Noise 4K English AV2','mp4',{...id,added:80}),
    movie(5,'Lang Noise 4K Dual English French AV2','mp4',{...id,added:75}),
    movie(6,'Lang Noise 720p Hindi AAC','mp4',{...id,added:70}),
    movie(7,'Lang Noise 4K Hindi AV2 [English Subs]','mp4',{...id,added:65}),
    movie(8,'Lang Noise English 720p AV2','mp4',{...id,added:60}),
    movie(9,'Lang Noise Hindi 720p AV2','mp4',{...id,added:55}),
    movie(10,'Lang Noise 1080p Hindi AV2','mp4',{...id,added:2})
  ];
  const {App}=setup(records);
  const details=record=>chosen(App,record,{title:'Lang Noise',badges:['Hindi','English']});
  const safe=[1,6,7,9,10];
  for(const record of [records[0],records[9]]) {
    let seen=[],found;
    do { found=copies(App,details(record),seen).map(item=>item.id); seen=seen.concat(found); } while(found.length);
    assert.deepEqual(seen.sort((a,b)=>a-b),safe.filter(value=>value!==record.stream_id));
  }
  assert.deepEqual(copies(App,chosen(App,records[0])).map(item=>item.id),[6,7,9]);
});

test('words of a shared title are not read as release evidence for a chosen copy',()=>{
  const id={year:'2004',imdb_id:'tt7474747'};
  const records=[
    movie(1,'The Final Cut 1080p','mp4',{...id,added:1}),
    movie(2,'The Final Cut | 720p','mp4',{...id,added:90}),
    movie(3,'The Final Cut 4K Unrated AV2','mp4',{...id,added:80}),
    movie(4,'The Final Cut [720p] AV2','mp4',{...id,added:70})
  ];
  const {App}=setup(records);
  assert.deepEqual(copies(App,chosen(App,records[0])).map(item=>item.id),[2,4]);
  assert.deepEqual(copies(App,chosen(App,records[0],{title:'The Final Cut',badges:[]})).map(item=>item.id),[2,4]);
  assert.deepEqual(copies(App,chosen(App,records[2])),[]);
});

test('Details conflict reads explicit parenthesized years in every name, even before release tags',()=>{
  const {App}=setup([]);
  const conflict=(names,item={})=>App.movieRatings.detailsConflict({title:'Conflict Film',year:'2020',releaseDate:'2020-03-01',...item},
    {info:{name:names[0]},movie_data:{name:names[1]}});
  assert.equal(conflict(['Conflict Film (2019) [1080p]','Conflict Film']),true);
  assert.equal(conflict(['Conflict Film','Conflict Film (2019) 1080p AAC']),true);
  assert.equal(conflict(['Conflict Film (2020) [1080p]','Conflict Film']),false);
  assert.equal(conflict(['Conflict Film [1080p]','Conflict Film']),false);
  // Other conflict checks are kept.
  assert.equal(conflict(['Conflict Film (2020)','Conflict Film | 2021']),true);
  assert.equal(conflict(['Conflict Film','Conflict Film'],{imdbId:'tt1000001',title:'Conflict Film'}),false);
  assert.equal(App.movieRatings.detailsConflict({title:'Conflict Film',year:'2020',imdbId:'tt1000001'},
    {info:{name:'Conflict Film',imdb_id:'tt1000002'},movie_data:{}}),true);
  assert.equal(conflict(['Conflict Film','Conflict Film'],{year:'2020',releaseDate:'2019-12-01'}),true);
});
