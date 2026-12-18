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
