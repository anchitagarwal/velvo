// Decoded frame sizes kept across launches for version labels: written only
// by verified playback in the real player, read once per menu, and used only
// for the same account, profile, source, container and identity.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const account = {type:'xtream', base:'http://fixture.invalid', user:'fixture', pass:'fixture'};
const KEY = 'velvo_decoded_sizes_p1';

// One launch of the app over the given storage.
function launch(values = new Map([['iptv_creds', JSON.stringify(account)]]), {creds, profileId = 'p1', readOnly = false} = {}) {
  const events = {}, relays = [], requests = [], reads = [];
  class XHR {
    open(method, url) { this.url = new URL(url); requests.push(this); }
    send() {}
    reply(value) { this.status = 200; this.responseText = JSON.stringify(value); this.onload(); }
  }
  const context = vm.createContext({window:{}, navigator:{}, Uint8Array, document:{addEventListener() {}, removeEventListener() {}}, XMLHttpRequest:XHR,
    localStorage:{getItem(k) { reads.push(k); return values.has(k) ? values.get(k) : null; },
      setItem(k, v) { if (readOnly) throw Error('full'); values.set(k, v); }},
    setTimeout() { return 0; }, clearTimeout() {}, clearInterval() {}});
  for (const file of ['core', 'player', 'movie-ratings', 'discovery']) {
    let code = fs.readFileSync('app/js/' + file + '.js', 'utf8');
    if (file === 'player') code = code.replace('}(App));',
      'updateBar=labels=armHide=applyPrefs=showControls=function(){};App.__player={load:load,bindVideo:bindVideo,playQueue:playQueue,P:P};}(App));');
    vm.runInContext(code, context);
  }
  // The real playMovie and playSeries, routing to the player below.
  const screens = fs.readFileSync('app/js/screens.js', 'utf8').split('  A.playMovie = ')[1].split('  // ---------------------------------------------------------------- sol menü')[0];
  let route;
  context.go = (name, params) => { route = params; };
  vm.runInContext('(function (A, R) { A.playMovie = ' + screens + '}(App, {go:go}));', context);
  const App = context.App;
  App.creds = creds || JSON.parse(values.get('iptv_creds'));
  App.profileId = profileId;
  App.log = () => {};
  App.progress = {get() { return {t:300, dur:600}; }, put() {}};
  const invalid = [];
  App.openVodRelay = (url, container, ready, fast, at, bad) => { relays.push(ready); invalid.push(bad); return () => {}; };
  App.probe = (url, ext, cb, prepare) => { prepare('mp4', () => {}); return () => {}; };
  App.router = {top() { return {name:'player'}; }, back() {}};
  const el = () => ({classList:{add() {}, remove() {}, contains() { return true; }}});
  let time = 0;
  const v = {readyState:0, duration:600, paused:false, videoWidth:0, videoHeight:0, get currentTime() { return time; }, set currentTime(t) { time = t; },
    addEventListener(name, fn) { events[name] = fn; }, load() {}, play() { this.paused = false; }, pause() { this.paused = true; }, removeAttribute() {}};
  Object.assign(App.__player.P, {v, title:{}, sub:{}, spin:el(), pauseIcon:el(), bottom:el(), el:{appendChild() {}}});
  App.__player.bindVideo(v);
  // Plays an item until its clock is verified, with the size the TV reports.
  function play(item, width, height, verified = true) {
    v.readyState = 0;
    if (typeof item === 'function') item(); else App.__player.load(item);
    relays.at(-1)('local', false, 'mp4', true);
    v.readyState = 4; v.videoWidth = width; v.videoHeight = height;
    events.loadedmetadata();
    const at = App.__player.P.item.resume ? 300 : 0;
    time = at + 0.1; events.timeupdate();
    if (verified) { time = at + 0.6; events.timeupdate(); }
  }
  // Plays through App.playMovie or App.playSeries, as a screen would.
  function open(name, args, width, height) {
    App.toast = () => {};
    App[name](...args);
    Object.assign(App.__player.P, {queue:route.queue, qi:route.qi});
    play(route.item, width, height);
  }
  function details(type, id, data) {
    App.api(type === 'movie' ? {action:'get_vod_info', vod_id:id} : {action:'get_series_info', series_id:id}, () => {});
    requests.at(-1).reply(data);
  }
  const labels = (copies, type) => Array.from(App.discovery.versionOptions(copies, null, type), option => option.detail || option.label);
  return {App, values, play, open, route:() => route, fail:() => invalid.at(-1)(300), details, labels, requests, reads,
    movie:(id, name, fields) => App.toItem.movie(Object.assign({stream_id:id, name, container_extension:'mp4', category_id:'1'}, fields)),
    show:(id, name, fields) => App.toItem.series(Object.assign({series_id:id, name, category_id:'1'}, fields)),
    stored:() => values.has(KEY) ? JSON.parse(values.get(KEY)) : null};
}
const film = (id, fields) => Object.assign({kind:'movie', id, title:'Kept Film', year:'2024', ext:'mp4', resume:false}, fields);

test('a size decoded by verified playback labels that copy after a relaunch, with no request, mark or readable metadata', () => {
  const first = launch();
  first.play(film(1), 1920, 800, false);
  assert.equal(first.stored(), null, 'an unverified start stores nothing');
  first.play(film(1), 1920, 800);
  const raw = first.values.get(KEY);
  assert.deepEqual(Object.keys(first.stored().entries), ['m1']);
  assert.deepEqual(first.stored().entries.m1.slice(0, 3), [1920, 800, 'mp4']);
  assert.ok(!/Kept|2024|http|fixture\.invalid|order/i.test(raw), 'no title, year, address or play order');
  const next = launch(first.values);
  const copies = [next.movie(1, 'Kept Film (2024)'), next.movie(2, 'Kept Film (2024)')];
  assert.deepEqual(next.labels(copies), ['1080p', 'Quality unknown']);
  assert.equal(next.App.movieWorkedOrder({id:1}), 0);
  assert.equal(next.requests.length, 0);
});

test('a remembered alternate stores its own size, not the original\'s', () => {
  const first = launch();
  first.values.set('velvo_resume_account_scope', '"fixture-scope-0001"');
  first.values.set('velvo_resume_sources_p1', JSON.stringify({scope:'fixture-scope-0001', entries:{m1:{id:2, ext:'mkv', year:2024}}}));
  first.play(film(1, {resume:true}), 3840, 2160);
  assert.deepEqual(Object.keys(first.stored().entries), ['m2']);
  const next = launch(first.values);
  assert.deepEqual(next.labels([next.movie(1, 'Kept Film (2024)'), next.movie(2, 'Kept Film (2024)', {container_extension:'mkv'})]), ['4K', 'Quality unknown']);
});

test('a stored size needs the same identity and container and never overrides a conflicting claim', () => {
  const first = launch();
  first.play(film(1, {imdbId:'tt1234567'}), 1280, 720);
  const next = launch(first.values), label = (name, fields) => next.labels([next.movie(1, name, fields)])[0];
  assert.equal(label('Kept Film (2024)'), '720p');
  assert.equal(label('Kept Film (2024) | HD', {imdb_id:'tt1234567'}), '720p');
  assert.equal(label('Another Film (2024)'), 'Quality unknown');
  assert.equal(label('Kept Film (2023)'), 'Quality unknown');
  assert.equal(label('Kept Film'), 'Quality unknown');
  assert.equal(label('Kept Film (2024)', {imdb_id:'tt7654321'}), 'Quality unknown');
  assert.equal(label('Kept Film (2024)', {container_extension:'mkv'}), 'Quality unknown');
  assert.equal(label('Kept Film (2024) | 4K'), 'Quality unknown', 'the file may have been replaced');
  // Unidentified, contradictory or non-numeric sources are never stored.
  const skipped = launch();
  skipped.play(film(3, {year:''}), 1280, 720);
  skipped.play(film(4, {pickedCopy:true, detailsConflict:true}), 1280, 720);
  skipped.play(film('abc'), 1280, 720);
  skipped.play(film(5, {ext:'xyz'}), 1280, 720);
  assert.equal(skipped.stored(), null);
});

test('stored sizes stay with the account and profile and disappear when either is removed', () => {
  const first = launch();
  first.play(film(1), 1280, 720);
  const label = s => s.labels([s.movie(1, 'Kept Film (2024)')])[0];
  assert.equal(label(launch(new Map(first.values))), '720p');
  assert.equal(label(launch(new Map(first.values), {profileId:'p2'})), 'Quality unknown');
  assert.equal(label(launch(new Map(first.values), {creds:{...account, user:'other'}})), 'Quality unknown', 'an account that is not saved');
  const removed = launch(new Map(first.values));
  removed.App.clearResumeProfile('p1');
  assert.equal(label(removed), 'Quality unknown');
  const switched = launch(new Map(first.values)), other = {...account, user:'other'};
  switched.App.resumeAccountChanged(account, other);
  switched.values.set('iptv_creds', JSON.stringify(other));
  switched.App.creds = other;
  assert.equal(label(switched), 'Quality unknown');
  assert.equal(label(launch(switched.values)), 'Quality unknown');
  // M3U lists and storage that refuses writes keep the session evidence only.
  const m3u = launch(new Map([['iptv_creds', JSON.stringify({type:'m3u', url:'fixture'})]]));
  m3u.App.streamUrl = () => 'stream';
  m3u.play(film(1), 1280, 720);
  assert.equal(m3u.stored(), null);
  const full = launch(undefined, {readOnly:true});
  full.play(film(1), 1280, 720);
  assert.equal(full.stored(), null);
  assert.equal(label(full), '720p');
});

test('damaged records and entries are ignored', () => {
  const first = launch();
  first.play(film(1), 1280, 720);
  const good = first.stored(), entry = good.entries.m1;
  const label = record => {
    const values = new Map(first.values);
    values.set(KEY, typeof record === 'string' ? record : JSON.stringify(record));
    const s = launch(values);
    return s.labels([s.movie(1, 'Kept Film (2024)')])[0];
  };
  assert.equal(label(good), '720p');
  for (const bad of ['{', 'null', '[]', {...good, v:9}, {...good, scope:'another-scope-01'}, {...good, entries:[entry]}, {...good, entries:null}]) {
    assert.equal(label(bad), 'Quality unknown', JSON.stringify(bad));
  }
  for (const bad of [null, {}, [], ['1280', 720].concat(entry.slice(2)), [12, 720].concat(entry.slice(2)), [1280, 99999].concat(entry.slice(2)), [1280.5, 720].concat(entry.slice(2)), [1280, 0].concat(entry.slice(2)),
    [1280, 720, 'exe'].concat(entry.slice(3)), entry.slice(0, 4), [1280, 720, 'mp4', '', '']]) {
    assert.equal(label({...good, entries:{m1:bad}}), 'Quality unknown', JSON.stringify(bad));
  }
});

test('the store is bounded, unchanged sizes are not written again and a menu reads storage once', () => {
  const s = launch();
  for (let id = 1; id <= 230; id++) s.play(film(id), 1280, 720);
  const keys = Object.keys(s.stored().entries);
  assert.equal(keys.length, 200);
  assert.deepEqual([keys[0], keys.at(-1)], ['m31', 'm230']);
  assert.ok(s.values.get(KEY).length < 16000);
  s.play(film(40), 1280, 720);
  assert.equal(Object.keys(s.stored().entries).at(-1), 'm230');
  const next = launch(s.values), copies = [];
  for (let id = 1; id <= 60; id++) copies.push(next.movie(id, 'Kept Film (2024)'));
  next.reads.length = 0;
  next.labels(copies);
  assert.equal(next.reads.filter(key => key === KEY).length, 1);
  assert.ok(next.reads.length <= 3, 'storage reads do not grow with the copies');
});

test('a copy that fails at the saved position loses its stored size', () => {
  const s = launch();
  s.play(film(1), 1280, 720);
  s.play(film(2), 1280, 720);
  const node = () => ({appendChild(child) { child.parentNode = this; }, removeChild() {}});
  s.App.h = node; s.App.fc = el => el; s.App.focus = {set() {}};
  s.App.findResumeCopies = () => {};
  s.play(film(1, {resume:true, pickedCopy:true}), 1280, 720, false);
  s.fail();
  assert.equal(s.App.__player.P.suspended, true);
  assert.deepEqual(Object.keys(s.stored().entries), ['m2']);
  assert.equal(s.App.movieWorkedVideo({id:1}), null);
});

test('episode sizes persist per series and episode as samples, checked against cached Details', () => {
  const first = launch();
  const play = (id, fields) => first.play(Object.assign({kind:'series', id, seriesId:50, listing:{id:50, title:'Kept Show', year:'2020'}, season:1, epNum:1, ext:'mp4', title:'Kept Show', resume:false}, fields), 1280, 720);
  play(501); play('502');
  play(503, {seriesId:51, listing:undefined});
  assert.deepEqual(Object.keys(first.stored().entries), ['e50.501', 'e50.502']);
  const label = (rows, name = 'Kept Show (2020)', id = 50) => {
    const s = launch(new Map(first.values));
    if (rows) s.details('series', id, {info:{}, episodes:{1:rows}});
    return s.labels([s.show(id, name)], 'series')[0];
  };
  const ep = (id, ext = 'mp4', info = {}) => ({id, container_extension:ext, info});
  assert.equal(label(), '720p (sampled)');
  assert.equal(label([ep('501'), ep('502'), ep('504')]), '720p (sampled)', 'one episode has no size');
  assert.equal(label([ep('501'), ep('502')]), '720p', 'every listed episode has one');
  assert.equal(label([ep('501', 'mkv'), ep('504')]), 'Quality unknown', 'another container');
  assert.equal(label([ep('601')]), 'Quality unknown', 'episodes no longer listed');
  assert.equal(label([ep('501', 'mp4', {video:{width:1920, height:1080}}), ep('502')]), 'Quality unknown', 'Details disagree');
  assert.equal(label(null, 'Other Show (2020)'), 'Quality unknown');
  assert.equal(label(null, 'Kept Show (2020)', 52), 'Quality unknown');
  // A movie numbered like the series or an episode reads neither.
  const s = launch(new Map(first.values));
  assert.deepEqual(s.labels([s.movie(50, 'Kept Show (2020)')]), ['Quality unknown']);
});

test('session sizes need the same title, year, IMDb ID and container; what neither side knows is no difference', () => {
  const s = launch();
  s.play(film(1, {imdbId:'tt1234567'}), 1280, 720);
  s.values.delete(KEY);                    // session evidence only
  const label = (name, fields) => s.labels([s.movie(1, name, fields)])[0];
  assert.equal(label('Kept Film (2024)'), '720p');
  assert.equal(label('Kept Film (2024) | 4K'), '720p', 'the decoded size still decides');
  assert.equal(label('Kept Film (2024) [1080p]', {container_extension:undefined}), '720p');
  assert.equal(label('Kept Film'), '720p', 'no year to compare');
  assert.equal(label('Another Film (2024)'), 'Quality unknown');
  assert.equal(label('Another Film'), 'Quality unknown');
  assert.equal(label('Kept Film (2023)'), 'Quality unknown');
  assert.equal(label('Kept Film (2024)', {container_extension:'mkv'}), 'Quality unknown');
  assert.equal(label('Kept Film (2024)', {imdb_id:'tt7654321'}), 'Quality unknown');
  assert.equal(label('Kept Film (2024)', {imdb_id:'tt1234567', imdbID:'tt7654321'}), 'Quality unknown', 'rows that now name two films');
  assert.equal(label('Another Film (2024) | 4K'), '4K', 'the new file keeps its own claim');
  assert.deepEqual({...s.App.movieWorkedVideo({id:1})}, {width:1280, height:720}, 'the public shape is unchanged');
  // Playing the replaced copy replaces the evidence.
  s.open('playMovie', [s.movie(1, 'Another Film (2024)', {container_extension:'mkv'}), false], 3840, 2160);
  assert.equal(label('Another Film (2024)', {container_extension:'mkv'}), '4K');
  assert.equal(label('Kept Film (2024)'), 'Quality unknown');
  // Details that now name another container describe another file.
  s.details('movie', 1, {info:{}, movie_data:{stream_id:1, container_extension:'mp4'}});
  assert.equal(label('Another Film (2024)', {container_extension:'mkv'}), 'Quality unknown');
});

test('a copy keeps its size when Details show another title or container than its listing, only while they are cached', () => {
  const s = launch(), listing = s.movie(1, 'Listed Film (2024)');
  const data = {info:{}, movie_data:{stream_id:1, container_extension:'mkv'}};
  s.details('movie', 1, data);
  const shown = Object.assign({}, listing, {title:'Provider Name', year:'2024', ext:'mkv', listing});
  s.open('playMovie', [shown, false], 1280, 720);
  assert.deepEqual(s.labels([listing]), ['720p']);
  assert.equal(s.App.__player.P.item.title, 'Provider Name');
  assert.deepEqual(s.stored().entries.m1.slice(0, 3), [1280, 720, 'mkv']);
  // Without them the listing opens its MP4, another file, in this session
  // and after a relaunch.
  const next = launch(new Map(s.values));
  s.App.clearCache();
  for (const run of [s, next]) {
    assert.deepEqual(run.labels([listing]), ['Quality unknown']);
    assert.deepEqual(run.labels([run.movie(1, 'Listed Film (2024)', {container_extension:undefined})]), ['Quality unknown']);
    assert.deepEqual(run.labels([run.movie(1, 'Listed Film (2024)', {container_extension:'MKV'})]), ['720p']);
    run.details('movie', 1, data);
    assert.deepEqual(run.labels([listing]), ['720p'], 'Details name the played file again');
  }
  s.App.clearCache();
  assert.deepEqual({...s.App.movieWorkedVideo({id:1})}, {width:1280, height:720}, 'an ID alone names no container');
});

test('a missing container is the MP4 playback opens, an unfamiliar one matches nothing, in the session and after a relaunch', () => {
  // The label of a copy played as one container and now listed as another,
  // with or without a container its Details name.
  const label = (played, listed, details) => {
    const s = launch(), named = ext => ({container_extension:ext});
    s.open('playMovie', [s.movie(1, 'Kept Film (2024)', named(played)), false], 1280, 720);
    const next = launch(new Map(s.values));
    s.values.delete(KEY);
    const found = [s, next].map(run => {
      if (details !== undefined) run.details('movie', 1, {info:{}, movie_data:named(details)});
      return run.labels([run.movie(1, 'Kept Film (2024)', named(listed))])[0];
    });
    assert.equal(found[0], found[1], JSON.stringify([played, listed, details]));
    return found[0];
  };
  const unknown = 'Quality unknown';
  for (const [played, listed, details, expected] of [
    [undefined, undefined, undefined, '720p'], [undefined, 'mp4', undefined, '720p'], ['mp4', '', undefined, '720p'], ['MP4', 'mp4', undefined, '720p'],
    ['mkv', undefined, undefined, unknown], [undefined, 'mkv', undefined, unknown], ['mkv', 'mp4', undefined, unknown],
    ['mkv', undefined, 'mkv', '720p'], ['mkv', 'mp4', '', unknown], ['mkv', 'mkv', '', '720p'], ['mp4', 'mkv', 'mp4', '720p'],
    ['mp4', 'exe', undefined, unknown], ['mp4', ' ', undefined, unknown], ['exe', 'exe', undefined, unknown], ['exe', undefined, undefined, unknown],
    ['mp4', 'mp4', 'exe', unknown]
  ]) assert.equal(label(played, listed, details), expected, JSON.stringify([played, listed, details]));
  // The default serves comparison only: no menu shows or invents an MP4.
  const s = launch();
  const copies = [1, 2].map(id => s.movie(id, 'Bare Film (2024)', {container_extension:undefined}));
  assert.deepEqual(Array.from(s.App.discovery.versionOptions(copies), option => option.label), ['Copy 1', 'Copy 2']);
  // A stored entry without a known container is never read as an MP4.
  s.play(film(1), 1280, 720);
  const record = s.stored();
  for (const ext of ['', null, 'exe', 'MP4']) {
    record.entries.m1[2] = ext;
    const next = launch(new Map(s.values).set(KEY, JSON.stringify(record)));
    assert.deepEqual(next.labels([next.movie(1, 'Kept Film (2024)')]), [unknown], String(ext));
  }
});

test('an episode row without a container is an MP4, an unfamiliar one is another file, in the session and after a relaunch', () => {
  const label = (played, ext, info = {}) => {
    const s = launch(), show = {kind:'series', id:501, seriesId:50, listing:{id:50, title:'Kept Show', year:'2020'}, season:1, epNum:1, title:'Kept Show', resume:false};
    s.play({...show, ext:played}, 1280, 720);
    const next = launch(new Map(s.values));
    s.values.delete(KEY);
    assert.deepEqual(s.labels([s.show(50, 'Kept Show (2020)')], 'series'), ['720p (sampled)'], 'a sample while no Details are cached');
    const found = [s, next].map(run => {
      run.details('series', 50, {info:{}, episodes:{1:[{id:501, container_extension:ext, info}]}});
      return run.labels([run.show(50, 'Kept Show (2020)')], 'series')[0];
    });
    assert.equal(found[0], found[1], JSON.stringify([played, ext]));
    return found[0];
  };
  assert.equal(label('mkv', undefined), 'Quality unknown', 'the updated row opens an MP4');
  assert.equal(label('mkv', undefined, {video:{width:3840, height:2160}}), '4K');
  assert.equal(label('mkv', 'mkv'), '720p');
  assert.equal(label(undefined, undefined), '720p');
  assert.equal(label(undefined, 'mp4'), '720p');
  assert.equal(label('mp4', ''), '720p');
  assert.equal(label('mp4', 'exe'), 'Quality unknown');
});

test('a session episode size needs the same show and, where Details name it, the same container', () => {
  const show = {kind:'series', id:501, seriesId:50, listing:{id:50, title:'Kept Show', year:'2020'}, season:1, epNum:1, ext:'mp4', title:'Kept Show', resume:false};
  const label = (rows, name = 'Kept Show (2020)', fields) => {
    const s = launch();
    s.play(show, 1280, 720);
    s.values.delete(KEY);
    if (rows) s.details('series', 50, {info:{}, episodes:{1:rows}});
    assert.deepEqual(JSON.parse(JSON.stringify(s.App.seriesWorkedVideo({id:50}))), {501:{width:1280, height:720}});
    return s.labels([s.show(50, name, fields)], 'series')[0];
  };
  const uhd = {video:{width:3840, height:2160}};
  assert.equal(label(), '720p (sampled)');
  assert.equal(label([{id:501, container_extension:'mkv', info:uhd}]), '4K', 'the episode is another file now');
  assert.equal(label([{id:501, container_extension:'mp4', info:uhd}]), '720p', 'the decoded size still decides the same file');
  assert.equal(label([{id:501, info:{}}, {id:502, info:{}}]), '720p (sampled)', 'no container named');
  assert.equal(label([{id:501, container_extension:'mkv', info:{}}, {id:502, info:uhd}]), '4K (sampled)');
  assert.equal(label([{id:601, container_extension:'mp4', info:{}}]), 'Quality unknown', 'the episode is no longer listed');
  assert.equal(label(null, 'Other Show (2020)'), 'Quality unknown');
  assert.equal(label(null, 'Kept Show (2021)'), 'Quality unknown');
});

test('a series size stays with the show its listing named: IMDb ID, conflicts and the queue included', () => {
  const rows = {1:[{id:501, episode_num:1, container_extension:'mp4', info:{}}, {id:502, episode_num:2, container_extension:'mp4', info:{}}]};
  const first = launch(), known = first.show(50, 'Kept Show (2020)', {imdbID:'tt1234567'});
  first.details('series', 50, {info:{}, episodes:rows});
  first.open('playSeries', [known, 501, true], 1280, 720);
  first.play(() => first.App.__player.playQueue(1), 1280, 720);
  assert.deepEqual(Object.keys(first.stored().entries), ['e50.501', 'e50.502']);
  assert.ok(first.stored().entries['e50.502'][4], 'the queue keeps the IMDb ID');
  assert.ok(!/tt1234567|Kept/.test(first.values.get(KEY)));
  // Continue Watching knows no IMDb ID, and never erases a known one.
  first.open('playSeries', [{id:50, title:'Kept Show', year:'2020'}, 501, true], 1920, 1080);
  first.open('playSeries', [{id:50, title:'Kept Show', year:'2020'}, 501, true], 1280, 720);
  const label = (fields, name = 'Kept Show (2020)', info) => {
    const next = launch(new Map(first.values));
    if (info) next.details('series', 50, {info, episodes:rows});
    return next.labels([next.show(50, name, fields)], 'series')[0];
  };
  assert.equal(label(), '720p (sampled)');
  assert.equal(label({imdb_id:'tt1234567'}), '720p (sampled)');
  assert.equal(label({imdb_id:'tt7654321'}), 'Quality unknown');
  assert.equal(label({imdb_id:'tt1234567', imdb:'tt7654321'}), 'Quality unknown');
  assert.equal(label({year:'2021'}), 'Quality unknown', 'a listing that names two years');
  assert.equal(label({}, undefined, {imdb_id:'tt7654321'}), 'Quality unknown', 'Details name another show');
  assert.equal(label({}, undefined, {releaseDate:'2021-01-01'}), 'Quality unknown', 'Details name another year');
  // A listing that contradicts itself is never stored.
  for (const fields of [{year:'2021'}, {imdb_id:'tt1234567', imdb:'tt7654321'}]) {
    const s = launch();
    s.details('series', 50, {info:{}, episodes:rows});
    s.open('playSeries', [s.show(50, 'Kept Show (2020)', fields), 501, true], 1280, 720);
    assert.equal(s.stored(), null);
    assert.deepEqual(s.labels([s.show(50, 'Kept Show (2020)', fields)], 'series'), ['720p (sampled)'], 'the unchanged listing keeps its session size');
  }
});

test('a listing without a year reads the one its cached Details name, at playback and in the menu', () => {
  const show = {info:{releaseDate:'2020-05-01'}, episodes:{1:[{id:601, episode_num:1, container_extension:'mp4', info:{}}]}};
  const first = launch();
  first.details('series', 60, show);
  first.open('playSeries', [first.show(60, 'Yearless Show'), 601, true], 1280, 720);
  const label = info => {
    const next = launch(new Map(first.values));
    if (info) next.details('series', 60, {...show, info});
    const count = next.requests.length, result = next.labels([next.show(60, 'Yearless Show')], 'series')[0];
    assert.equal(next.requests.length, count);
    return result;
  };
  assert.equal(label(show.info), '720p');
  assert.equal(label(), 'Quality unknown', 'no year without Details');
  assert.equal(label({releaseDate:'2021-05-01'}), 'Quality unknown');
  assert.equal(label({releaseDate:'2020-05-01', year:'2021'}), 'Quality unknown', 'Details name two years');
  const film = launch(), data = {info:{releasedate:'2024-02-03'}, movie_data:{stream_id:7, container_extension:'mp4'}};
  film.details('movie', 7, data);
  film.open('playMovie', [film.movie(7, 'Yearless Film'), false], 1280, 720);
  const next = launch(film.values);
  next.details('movie', 7, data);
  assert.deepEqual(next.labels([next.movie(7, 'Yearless Film')]), ['720p']);
});

test('Details cached after playback that name another film, show or year hide the session size', () => {
  const rows = {1:[{id:501, episode_num:1, container_extension:'mp4', info:{}}]};
  const cases = [{imdb_id:'tt7654321'}, {releaseDate:'2021-01-01'}, {imdb:'tt1234567', imdbId:'tt7654321'}];
  for (const info of cases) {
    const s = launch(), listing = s.show(50, 'Kept Show (2020)', {imdb_id:'tt1234567'});
    s.open('playSeries', [listing, 501, true, {info:{}, episodes:rows}], 1280, 720);
    assert.deepEqual(s.labels([listing], 'series'), ['720p (sampled)']);
    s.details('series', 50, {info, episodes:rows});
    assert.deepEqual(s.labels([listing], 'series'), ['Quality unknown'], JSON.stringify(info));
    assert.equal(s.App.seriesWorkedVideo(listing), null);
    const next = launch(s.values);
    next.details('series', 50, {info, episodes:rows});
    assert.deepEqual(next.labels([next.show(50, 'Kept Show (2020)')], 'series'), ['Quality unknown'], 'after a relaunch');
    const f = launch(), copy = f.movie(1, 'Kept Film (2020)', {imdb_id:'tt1234567'});
    f.open('playMovie', [copy, false], 1280, 720);
    f.details('movie', 1, {info:{}, movie_data:info});
    assert.deepEqual(f.labels([copy]), ['Quality unknown'], JSON.stringify(info));
  }
  // What the listing left out, or repeats, is no contradiction, and a pure
  // quality conflict leaves the decoded size in charge.
  for (const [fields, info, expected] of [[{}, {imdb_id:'tt1234567', releaseDate:'2020-01-01'}, '720p'], [{imdb_id:'tt1234567'}, {imdbID:'tt1234567'}, '720p'],
    [{imdb_id:'tt1234567'}, {quality:'1080p'}, '720p'], [{}, {imdb:'tt1234567', imdbId:'tt7654321'}, 'Quality unknown']]) {
    const s = launch(), copy = s.movie(1, 'Kept Film (2020)', fields);
    s.open('playMovie', [copy, false], 1280, 720);
    s.details('movie', 1, {info, movie_data:{}});
    assert.deepEqual(s.labels([copy]), [expected], JSON.stringify([fields, info]));
  }
});

test('a contradiction already known at playback keeps the session size until a further one appears', () => {
  const s = launch(), copy = s.movie(1, 'Kept Film (2020)', {imdb_id:'tt1234567'});
  s.details('movie', 1, {info:{imdb_id:'tt7654321'}, movie_data:{}});
  s.open('playMovie', [copy, false], 1280, 720);
  assert.equal(s.stored(), null);
  assert.deepEqual(s.labels([copy]), ['720p']);
  assert.deepEqual(s.labels([s.movie(1, 'Kept Film (2020)', {imdb_id:'tt1234567', imdb:'tt5555555'})]), ['Quality unknown']);
  s.App.clearCache();
  assert.deepEqual(s.labels([copy]), ['720p'], 'no Details to disagree');
  s.details('movie', 1, {info:{imdb_id:'tt7654321', releasedate:'2023-01-01'}, movie_data:{}});
  assert.deepEqual(s.labels([copy]), ['Quality unknown']);
});

test('the container of a decoded size is the one playback uses: movie_data, else the listing, never info', () => {
  const details = {info:{container_extension:'mp4'}, movie_data:{stream_id:1, container_extension:'mkv'}};
  const s = launch(), copy = s.movie(1, 'Kept Film (2024)', {container_extension:'mkv'});
  s.details('movie', 1, details);
  s.open('playMovie', [Object.assign({}, copy, {listing:copy}), false], 1280, 720);
  assert.deepEqual(s.labels([copy]), ['720p']);
  const label = (ext, data) => {
    const next = launch(new Map(s.values));
    if (data) next.details('movie', 1, data);
    return next.labels([next.movie(1, 'Kept Film (2024)', {container_extension:ext})])[0];
  };
  assert.equal(label('mkv', details), '720p');
  assert.equal(label('mkv', {info:{container_extension:'mp4'}}), '720p');
  assert.equal(label('mp4', details), '720p', 'playback opens the container movie_data names');
  assert.equal(label('mp4'), 'Quality unknown');
  assert.equal(label('mkv', {info:{}, movie_data:{container_extension:'mp4'}}), 'Quality unknown');
  assert.equal(label('mkv', {info:{}, movie_data:{container_extension:'flv'}}), 'Quality unknown', 'another file, whatever it is');
});

test('episodes that load after a profile or account change open no player', () => {
  for (const change of ['profileId', 'creds', null]) {
    const s = launch(), replies = [];
    s.App.toast = () => {};
    s.App.api = (params, cb) => replies.push(cb);
    s.App.playSeries({id:50, title:'Kept Show', year:'2020'}, 501, true);
    if (change) s.App[change] = change === 'creds' ? {...account, user:'other'} : 'p2';
    replies[0](null, {info:{}, episodes:{1:[{id:501, episode_num:1, container_extension:'mp4', info:{}}]}});
    assert.equal(!!s.route(), !change, String(change));
  }
});
