const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup() {
  const values = new Map(), requests = [];
  class XHR {
    open(method, url) {this.url = new URL(url);}
    send() {requests.push(this);}
    reply(value) {this.status=200; this.responseText=typeof value==='string' ? value : JSON.stringify(value); this.onload();}
  }
  const context = vm.createContext({window:{},navigator:{},document:{addEventListener(){}},XMLHttpRequest:XHR,
    localStorage:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)}});
  ['core','movie-ratings','discovery'].forEach(file => vm.runInContext(fs.readFileSync('app/js/'+file+'.js','utf8'),context));
  return {App:context.App,requests};
}

function fixture(App, categories, records) {
  const loads = [], drops = [];
  App.loadCats = (type,cb) => cb(null,categories[type] || []);
  App.loadList = (type,id,cb) => {loads.push([type,id]); cb(null,(records[type] || []).map(App.toItem[type]));};
  App.dropCache = (action,fullOnly) => drops.push([action,fullOnly]);
  return {loads,drops};
}

function catalog(App,type) {
  let result;
  App.discovery.load(type,(err,data) => {assert.ifError(err); result=data;});
  return result;
}
function ids(items) {return Array.from(items,item=>item.id);}
function genre(result,name) {return result.genres.find(item=>item.name===name);}

test('converted movies and series preserve release year, full rating precision and available metadata', () => {
  const {App} = setup();
  const movie=App.toItem.movie({stream_id:1,name:'Fixture - 2025',year:'0000',rating:'7.54',release_date:'2025-03-02',
    genre:'Action',genres:[{name:'Mystery'},{id:123}],category_id:'7',category_ids:['7',8],backdrop_path:['','https://example.invalid/back.jpg'],plot:'Plot'});
  assert.equal(movie.year,'2025');
  assert.equal(movie.releaseDate,'2025-03-02');
  assert.equal(movie.playlistRating,7.54);
  assert.equal(movie.genre,'Action / Mystery');
  assert.deepEqual(Array.from(movie.categoryIds),['7',8]);
  assert.equal(movie.backdrop,'https://example.invalid/back.jpg');
  assert.equal(movie.plot,'Plot');
  const series=App.toItem.series({series_id:9,name:'Fixture – 2024',rating:'7.51',releaseDate:'N/A',genres:['Comedy','Drama']});
  assert.equal(series.year,'2024');
  assert.equal(series.playlistRating,7.51);
  assert.equal(series.genre,'Comedy / Drama');
});

test('movie discovery uses explicit trending membership, cached IMDb ranking, all genre matches and distinct recent artwork', () => {
  const {App,requests} = setup(), image='https://example.invalid/cover.jpg';
  App.movieRatings.saveKey('example-key');
  App.movieRatings.load({title:'Fixture Alpha',year:'2025'},()=>{});
  requests[0].reply({Response:'True',Type:'movie',Title:'Fixture Alpha',Year:'2025',imdbID:'tt12345678',imdbRating:'9.1',Ratings:[]});
  const {loads,drops}=fixture(App,{movie:[{id:'t',name:'Provider Trending'},{id:'a',name:'Action Movies'},{id:'s',name:'Sports'},{id:'g',name:'Generic collection'}]}, {movie:[
    {stream_id:1,name:'Fixture Alpha - 2025',rating:'7.01',category_id:'t',category_ids:['t','a'],added:10,stream_icon:image},
    {stream_id:2,name:'Fixture Beta - 2025',rating:'8.54',category_id:'t',genre:'Aksiyon / Science Fiction',added:20,stream_icon:image},
    {stream_id:3,name:'Fixture Alpha (2025)',rating:'6.01',category_id:'t',added:1,stream_icon:image},
    {stream_id:1,name:'Fixture Alpha - 2025',category_id:'s'},
    {stream_id:4,name:'Highest non-trend (2026)',rating:'10',category_id:'a',added:30,stream_icon:image},
    {stream_id:5,name:'Future (2099)',rating:'10',category_id:'a',category_ids:['a','t'],stream_icon:image},
    {stream_id:6,name:'Unknown release',rating:'10',category_id:'a'},
    {stream_id:7,name:'Bad image (2026)',rating:'10',category_id:'g',stream_icon:'invalid'},
    {stream_id:8,name:'No genre (2024)',rating:'7',category_id:'g',added:50,stream_icon:image}
  ]});
  const result=catalog(App,'movie');
  assert.equal(result.trending,true);
  assert.equal(result.items.length,8);
  assert.deepEqual(ids(result.picks),[1,2]);
  assert.deepEqual(ids(genre(result,'Action').items),[4,1,2,6]);
  assert.deepEqual(ids(genre(result,'Sports').items),[1]);
  assert.deepEqual(ids(genre(result,'Science Fiction').items),[2]);
  assert.deepEqual(ids(result.latest),[4,2,1,8]);
  assert.equal(result.items[0].catName,'Provider Trending');
  assert.equal(result.items.find(item=>item.id===5).year,'2099');
  assert.deepEqual(Array.from(App.discovery.matchGenres(result,'sci fi'),item=>item.name),['Science Fiction']);
  assert.deepEqual(Array.from(App.discovery.matchGenres(result,'action movies'),item=>item.name),['Action']);
  assert.equal(App.discovery.matchGenres(result,'reaction').length,0);
  assert.equal(catalog(App,'movie'),result);
  assert.deepEqual(loads,[['movie',null]]);
  assert.deepEqual(drops,[['get_vod_streams',true]]);
});

test('series top picks use unrounded rating and valid years, preserve unknown genres and non-Latin titles', () => {
  const {App}=setup(), image='https://example.invalid/cover.jpg';
  fixture(App,{series:[{id:1,name:'Collection'}]},{series:[
    {series_id:1,name:'第一部',year:2025,rating:'7.51',category_id:1,genre:'Drama, Mystery',cover:image,last_modified:99},
    {series_id:2,name:'第二部',year:2025,rating:'7.54',category_id:1,genres:['Drama','Action & Adventure'],cover:image,last_modified:10},
    {series_id:3,name:'No date',rating:'10',category_id:1,genre:'Drama'},
    {series_id:4,name:'Old (2024)',rating:'9.9',category_id:1,genre:'Drama',cover:image},
    {series_id:5,name:'Future (2099)',rating:'10',category_id:1,genre:'Drama',cover:image}
  ]});
  const result=catalog(App,'series');
  assert.equal(result.trending,false);
  assert.deepEqual(ids(result.picks),[2,1,4,3]);
  assert.deepEqual(ids(result.latest),[1,2,4]);
  assert.deepEqual(ids(genre(result,'Drama').items),[2,1,4,3]);
  assert.deepEqual(ids(genre(result,'Adventure').items),[2]);
  assert.deepEqual(Array.from(App.discovery.matchGenres(result,'macera'),item=>item.name),['Adventure']);
});

test('new cached IMDb scores rerank only needed years and genre arrays on the next catalog snapshot', () => {
  const {App,requests}=setup();
  App.movieRatings.saveKey('example-key');
  const calls=[], order=App.movieRatings.orderHome;
  App.movieRatings.orderHome=items=>{calls.push(items.length);return order(items);};
  fixture(App,{movie:[{id:'a',name:'Action'},{id:'g',name:'Collection'}]},{movie:[
    ...Array.from({length:50},(_,i)=>({stream_id:i,name:'Recent '+i,year:2025,rating:8-i/100,category_id:i<2?'a':'g',added:i})),
    ...Array.from({length:100},(_,i)=>({stream_id:100+i,name:'Old '+i,year:2024,rating:9,category_id:'g'}))
  ]});
  const original=catalog(App,'movie'), count=calls.length;
  assert.equal(original.picks[0].id,0);
  assert.deepEqual(ids(genre(original,'Action').items),[0,1]);
  assert.equal(catalog(App,'movie'),original);
  assert.equal(calls.length,count);
  App.movieRatings.load({title:'Missing rating',year:'2025'},()=>{});
  requests[0].reply({Response:'False',Error:'Movie not found!'});
  assert.equal(catalog(App,'movie'),original);
  assert.equal(calls.length,count);
  App.movieRatings.load({title:'Recent 1',year:'2025'},()=>{});
  requests[1].reply({Response:'True',Type:'movie',Title:'Recent 1',Year:'2025',imdbID:'tt12345678',imdbRating:'9.2',Ratings:[]});
  const updated=catalog(App,'movie');
  assert.notEqual(updated,original);
  assert.equal(updated.items,original.items);
  assert.equal(updated.picks[0].id,1);
  assert.deepEqual(ids(genre(updated,'Action').items),[1,0]);
  assert.equal(original.picks[0].id,0);
  assert.deepEqual(ids(genre(original,'Action').items),[0,1]);
  assert.deepEqual(calls.slice(count),[50,2]);
  assert.equal(catalog(App,'movie'),updated);
});

test('M3U full catalog retains optional genre, artwork and plot metadata', () => {
  const {App,requests}=setup();
  App.creds={type:'m3u',url:'https://example.invalid/playlist.m3u'};
  let result;
  App.discovery.load('movie',(err,data)=>{assert.ifError(err); result=data;});
  requests[0].reply('#EXTM3U\n#EXTINF:-1 tvg-logo="https://example.invalid/movie.jpg" tvg-backdrop="https://example.invalid/back.jpg" tvg-plot="Fixture plot" tvg-genre="Mystery" group-title="Action Movies",Fixture (2025)\nhttps://example.invalid/movie/fixture.mp4');
  assert.equal(result.items[0].catName,'Action Movies');
  assert.equal(result.latest[0].backdrop,'https://example.invalid/back.jpg');
  assert.equal(result.latest[0].plot,'Fixture plot');
  assert.equal(genre(result,'Mystery').items[0],result.items[0]);
  assert.equal(genre(result,'Action').items[0],result.items[0]);
  assert.equal(requests.length,1);
});

test('failed and stale catalog requests do not poison retry or a replacement account', () => {
  const {App}=setup(), pending=[];
  App.creds={type:'xtream'};
  App.loadCats=(type,cb)=>cb(null,[]);
  App.loadList=(type,id,cb)=>pending.push(cb);
  let first,second;
  App.discovery.load('movie',err=>{first=err;});
  App.discovery.load('movie',err=>{second=err;});
  assert.equal(pending.length,1);
  pending[0]('fixture error');
  assert.equal(first,'fixture error');
  assert.equal(second,'fixture error');
  App.discovery.load('movie',err=>{first=err;});
  App.creds={type:'xtream'};
  App.clearCache();
  let current;
  App.discovery.load('movie',(err,data)=>{assert.ifError(err); current=data;});
  pending[1](null,[App.toItem.movie({stream_id:1,name:'Old fixture'})]);
  assert.ok(first);
  pending[2](null,[App.toItem.movie({stream_id:2,name:'New fixture'})]);
  assert.deepEqual(ids(current.items),[2]);
  assert.equal(catalog(App,'movie'),current);
});

test('clearing an account cache cannot reuse an in-flight provider response and dropping the full list preserves categories', () => {
  const {App,requests}=setup();
  App.creds={base:'https://example.invalid',user:'fixture',pass:'fixture'};
  const full={action:'get_vod_streams'}, category={action:'get_vod_streams',category_id:1};
  let stale,current;
  App.api(full,err=>{stale=err;});
  App.creds={base:'https://example.invalid',user:'another-fixture',pass:'fixture'};
  App.clearCache();
  App.api(full,(err,data)=>{assert.ifError(err); current=data;});
  requests[0].reply([{stream_id:1}]);
  assert.ok(stale);
  requests[1].reply([{stream_id:2}]);
  assert.deepEqual(ids(Array.from(current,item=>App.toItem.movie(item))),[2]);
  App.api(category,()=>{});
  requests[2].reply([{stream_id:3}]);
  App.dropCache('get_vod_streams',true);
  App.api(category,()=>{});
  assert.equal(requests.length,3);
  App.api(full,()=>{});
  assert.equal(requests.length,4);
});
