// Frame sizes read from the MP4 and MKV headers a track scan already
// fetched, as one more weak claim for version labels. Synthetic files and
// listings only, through the real screens, probe, relay client and player.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {Node, loadApp} = require('./fake-dom.cjs');
const {u16, u32, box, full, RECORDS, ENCODED, ue, nal, avcSps, hevcSps, avcRecord, hevcRecord, ones, MEDIA, sampleIndex, videoTrack, plainTrack, pasp, mvhd, mp4, group, value, size, UNKNOWN, mkvCluster, mkvVideo, mkvPlain, mkv} = require('./media-header-fixture.cjs');

for (const name of ['play', 'pause', 'load', 'removeAttribute']) if (!Node.prototype[name]) Node.prototype[name] = function () {};
const account = {type:'xtream', base:'http://fixture.invalid', user:'fixture', pass:'fixture'};
const unknown = 'Quality unknown';

// The app with a provider that lists films and shows and serves files by
// name ('7.mp4'). Requests wait until answered. relay: how the service
// answers an open, or false without a service.
function launch({films = [], shows = [], details = {}, files = {}, relay = {}, creds = account} = {}) {
  const queue = [], log = [], opens = [];
  let current = null;
  class XHR {
    constructor() { this.headers = {}; }
    open(method, url) { this.url = String(url); }
    overrideMimeType() {}
    setRequestHeader(name, text) { this.headers[name] = text; }
    getResponseHeader(name) { return name === 'Content-Range' ? this.range : null; }
    abort() { this.aborted = true; }
    send() {
      const api = /player_api\.php\?(.*)$/.exec(this.url), local = /^http:\/\/127\.0\.0\.1:/.test(this.url);
      const params = api ? Object.fromEntries(new URLSearchParams(api[1])) : null;
      this.name = api ? params.action : (local ? 'relay ' : '') + (local ? current : this.url.split('/').pop());
      log.push(this.name + (this.headers.Range ? ' ' + this.headers.Range.slice(6) : ''));
      queue.push(() => {
        if (this.aborted) return;
        if (api) { this.status = 200; this.responseText = JSON.stringify(reply(params)); this.onload(); return; }
        const file = files[local ? current : this.name];
        if (file === null) { this.onerror(); return; }
        if (!file) { this.status = 404; this.responseText = ''; this.onload(); return; }
        const [, a, z] = /bytes=(\d+)-(\d+)/.exec(this.headers.Range) || [0, 0, file.length - 1];
        const part = file.subarray(+a, Math.min(+z + 1, file.length));
        this.status = this.headers.Range && !file.wholeOnly ? 206 : 200;
        this.range = file.noRange ? null : `bytes ${a}-${+a + part.length - 1}/${file.length}`;
        if (this.responseType === 'arraybuffer') this.response = part.buffer.slice(part.byteOffset, part.byteOffset + part.length);
        else this.responseText = part.toString('latin1');
        if (this.onprogress) this.onprogress({loaded:part.length, total:file.length, lengthComputable:true});
        if (!this.aborted) this.onload();
      });
    }
  }
  function reply(params) {
    if (params.action === 'get_vod_streams') return films;
    if (params.action === 'get_series') return shows;
    if (/_categories$/.test(params.action)) return [{category_id:'1', category_name:'Action'}];
    const id = params.vod_id || params.series_id;
    return details[id] || (params.vod_id ? {info:{name:'Fixture'}, movie_data:{stream_id:+id}} : {info:{}, episodes:{}});
  }
  const window = relay ? {webOS:{service:{request(uri, options) {
    if (!/\.stream$/.test(uri)) return {cancel() {}};
    const open = {name:options.parameters.url.split('/').pop(), options, canceled:false};
    opens.push(open);
    log.push('open ' + open.name);
    queue.push(() => {
      if (open.canceled) return;
      if (relay.fail) { options.onFailure({}); return; }
      current = open.name;
      const mkvFile = files[open.name] && files[open.name][0] === 0x1a;
      options.onSuccess({url:'http://127.0.0.1:9/' + '0'.repeat(48), container:mkvFile ? 'mkv' : 'mp4', frontIndexed:!mkvFile, cacheHit:!!relay.hit});
    });
    return {cancel() { open.canceled = true; }};
  }}}} : {};
  const clock = {now:Date.UTC(2026, 11, 1)};
  const s = loadApp({scripts:['mp4', 'vod-relay', 'scrub', 'player', 'movie-ratings', 'discovery'], clock, globals:{window, XMLHttpRequest:XHR, Uint8Array}});
  const {A, R, F} = s, press = name => { s.press(name); if (s.handlers.keyup) s.handlers.keyup({keyCode:A.KEY[name]}); };
  A.streamUrl = (kind, id, ext) => A.creds.base + '/' + kind + '/' + A.creds.user + '/' + A.creds.pass + '/' + id + '.' + (ext || 'mp4');
  A.creds = creds;
  A.store.set('iptv_creds', creds);
  A.profileId = 'p1';
  A.log = () => {};
  A.t = text => text;
  // Answers everything outstanding, in order. count: only so many.
  function flush(count = Infinity) { while (queue.length && count-- > 0) queue.shift()(); }
  const settle = () => { for (let i = 0; i < 6; i++) { flush(); s.wait(50); } };
  // OK on a card's menu, or the menu as it stands: [id, label] per option.
  const menu = () => Array.from(A.$$('.version-opt', R.top().el), node => [node.getAttribute('data-key').slice(8),
    ((A.$('.version-detail', node) || {}).textContent || A.$('.version-label', node).textContent)]);
  function genre(type, card) {
    R.root(type === 'movie' ? 'movies' : 'series');
    settle();
    R.go(type === 'movie' ? 'movie-genres' : 'series-genres', {genre:'Action'});
    settle();
    F.set(F.byKey('genre-item-' + card));
    press('ENTER');
    return menu();
  }
  // Opens the copy a menu shows, as OK on it would.
  function choose(id) { F.set(F.byKey('version-' + id)); press('ENTER'); }
  function back() { press('BACK'); s.wait(0); return menu(); }
  // The label of listings outside any screen.
  const labels = (items, type) => Array.from(A.discovery.versionOptions(items, null, type), option => option.detail || option.label);
  const film = (id, name = 'Bare Film (2024)', fields) => A.toItem.movie({stream_id:id, name, container_extension:'mp4', category_id:'1', ...fields});
  const show = (id, name = 'Bare Show (2020)', fields) => A.toItem.series({series_id:id, name, category_id:'1', ...fields});
  const video = () => s.body.querySelector('#video');
  // The player reports metadata, then a clock that advances from zero.
  function metadata() { const v = video(); Object.assign(v, {duration:600, readyState:4, paused:false, currentTime:0}); v.dispatch('loadedmetadata'); }
  function advance(width = 0, height = 0) {
    const v = video();
    Object.assign(v, {videoWidth:width, videoHeight:height});
    for (const at of [0.1, 0.6, 1.2]) { v.currentTime = at; v.dispatch('timeupdate'); }
  }
  return {...s, files, press, log, opens, queue, flush, settle, menu, genre, choose, back, labels, film, show, metadata, advance};
}
const twoFilms = [1, 2].map(id => ({stream_id:id, name:'Bare Film (2024)', container_extension:'mp4', category_id:'1', added:100 - id}));

// ---------------------------------------------------------------- real flows

test('browsing Details of one copy labels exactly that copy on Back, from the relay scan alone', () => {
  for (const [ext, file] of [['mp4', mp4({video:{width:1920, height:800}})], ['mkv', mkv({video:{width:1920, height:800}})]]) {
    const s = launch({films:twoFilms.map(film => ({...film, container_extension:ext})), files:{['2.' + ext]:file}});
    assert.deepEqual(s.genre('movie', 1), [['1', unknown], ['2', unknown]]);
    s.log.length = 0;
    s.choose(2);
    s.settle();
    assert.equal(s.R.top().name, 'detail');
    assert.deepEqual(s.log.filter(name => /^open/.test(name)), ['open 2.' + ext], 'the one relay Details already prepares');
    assert.ok(s.log.filter(name => /^relay/.test(name)).length, 'its header came through the relay');
    assert.ok(!s.log.some(name => /^2\./.test(name)), 'and not from the provider again');
    const before = s.log.length;
    assert.deepEqual(s.back(), [['1', unknown], ['2', '1080p']], ext + ': labeled in place, the order unchanged');
    assert.equal(s.log.length, before, 'the menu requests nothing');
    assert.equal(s.A.movieWorkedOrder({id:2}), 0, 'browsing is not playback');
    assert.ok(![...s.store.keys()].some(key => /decoded_sizes/.test(key)), 'nothing is kept across launches');
  }
});

test('without the relay the direct probe labels the copy with the reads it already made', () => {
  for (const [ext, front, reads] of [['mp4', true, ['2.mp4']], ['mp4', false, null], ['mkv', true, ['2.mkv']]]) {
    const s = launch({films:twoFilms.map(film => ({...film, container_extension:ext})), relay:false,
      files:{['2.' + ext]:ext === 'mkv' ? mkv({video:{width:1280, height:720}}) : mp4({video:{width:1280, height:720}, front, media:front ? 4096 : 200000})}});
    s.genre('movie', 1);
    s.log.length = 0;
    s.choose(2);
    s.settle();
    if (reads) assert.deepEqual(s.log.filter(name => /^2\./.test(name)), reads);
    assert.deepEqual(s.back(), [['1', unknown], ['2', '720p']]);
  }
});

test('a relay that fails leaves the direct probe to deliver the size', () => {
  const s = launch({films:twoFilms, relay:{fail:true}, files:{'2.mp4':mp4({video:{width:1280, height:720}})}});
  s.genre('movie', 1);
  s.choose(2);
  s.settle();
  assert.deepEqual(s.back(), [['1', unknown], ['2', '720p']]);
});

test('playback scans the relay once metadata loads, on a service hit too, and labels the copy before any picture is verified', () => {
  for (const hit of [false, true]) for (const [ext, make] of [['mp4', mp4], ['mkv', mkv]]) {
    const s = launch({films:twoFilms, relay:{hit}, files:{['2.' + ext]:make({video:{width:3840, height:1600}})}});
    const listing = s.film(2, undefined, {container_extension:ext});
    s.A.playMovie(listing, false);
    s.settle();
    assert.deepEqual(s.log.filter(name => /relay/.test(name)), [], 'no scan competes with startup');
    assert.deepEqual(s.labels([listing]), [unknown]);
    s.metadata();
    s.settle();
    assert.deepEqual(s.labels([listing]), ['4K'], `${ext}, hit ${hit}`);
    assert.equal(s.opens.length, 1);
    // What the TV decodes decides, whatever the header said.
    s.advance(1280, 720);
    assert.deepEqual(s.labels([listing]), ['720p']);
  }
});

test('playing right after browsing takes over the prepared relay and keeps the label', () => {
  const s = launch({films:twoFilms, relay:{hit:true}, files:{'2.mp4':mp4()}});
  s.genre('movie', 1);
  s.choose(2);
  s.settle();
  s.log.length = 0;
  s.press('ENTER');
  assert.equal(s.R.top().name, 'player');
  s.settle();
  s.metadata();
  s.settle();
  assert.deepEqual(s.log, [], 'the relay and the scan are reused');
  assert.deepEqual(s.labels([s.film(1), s.film(2)]), [unknown, '1080p']);
});

const episodes = ids => ({info:{}, episodes:{1:ids.map((id, i) => ({id, episode_num:i + 1, title:'Part', container_extension:'mp4', info:{}}))}});
const twoShows = [50, 51].map(id => ({series_id:id, name:'Bare Show (2020)', category_id:'1', last_modified:100 - id}));

test('Details of a show scan one episode, which labels that show alone as a sample', () => {
  const s = launch({shows:twoShows, details:{51:episodes([501, 502]), 50:episodes([501, 502])}, files:{'501.mp4':mp4({video:{width:1280, height:720}})}});
  assert.deepEqual(s.genre('series', 50), [['50', unknown], ['51', unknown + ' · Copy 2']]);
  s.choose(51);
  s.settle();
  assert.deepEqual(s.back(), [['50', unknown], ['51', '720p (sampled)']], 'the same episode ID in another show says nothing');
  // Once every listed episode has a size it is no sample.
  const single = launch({shows:twoShows, details:{51:episodes([501])}, files:{'501.mp4':mp4({video:{width:1280, height:720}})}});
  single.genre('series', 50);
  single.choose(51);
  single.settle();
  assert.deepEqual(single.back(), [['50', unknown], ['51', '720p']]);
});

test('focusing cards and episodes scans as before and labels the listing they belong to', () => {
  const s = launch({films:twoFilms, shows:twoShows, details:{50:episodes([501, 502])}, files:{'1.mp4':mp4(), '501.mp4':mp4({video:{width:1280, height:720}}), '502.mp4':mp4({video:{width:3840, height:2160}})}});
  s.genre('movie', 1);
  s.press('BACK');
  s.wait(600);
  s.settle();
  assert.deepEqual(s.labels([s.film(1), s.film(2)]), ['1080p', unknown]);
  s.genre('series', 50);
  s.press('BACK');
  s.wait(600);
  s.settle();
  assert.deepEqual(s.labels([s.show(50), s.show(51)], 'series'), ['720p (sampled)', unknown]);
  // An episode card in Details.
  s.R.go('detail', {type:'series', id:50, item:s.show(50)});
  s.settle();
  s.F.set(s.F.byKey('ep-502'));
  s.wait(600);
  s.settle();
  assert.deepEqual(s.labels([s.show(50)], 'series'), [unknown], 'episodes of two sizes conflict');
});

test('Continue Watching labels the copy or episode it prepares, a remembered alternate as itself', () => {
  const s = launch({films:twoFilms, files:{'1.mp4':mp4(), '2.mp4':mp4({video:{width:1280, height:720}}), '501.mp4':mp4()}});
  const focus = item => {
    s.A.progress.put((item.type === 'movie' ? 'm' : 's') + item.id, {t:300, dur:600, hidden:false, badges:[], ...item});
    s.R.root('home');
    s.settle();
    const card = s.body.descendants().find(node => node.getAttribute('data-key') === 'cw-' + (item.type === 'movie' ? 'm' : 's') + item.id);
    s.F.set(card);
    s.wait(700);
    s.settle();
  };
  s.A.resumeMovieSource = item => ({kind:'movie', id:2, ext:'mp4', title:item.title, year:item.year, badges:[]});
  focus({type:'movie', id:1, title:'Bare Film', year:'2024', ext:'mp4'});
  assert.deepEqual(s.opens.map(open => open.name), ['2.mp4']);
  assert.deepEqual(s.labels([s.film(1), s.film(2)]), ['720p', unknown].reverse(), 'the original is not the alternate');
  focus({type:'series', id:50, title:'Bare Show', epId:501, season:1, epNum:1, ext:'mp4'});
  assert.deepEqual(s.labels([s.show(50), s.show(51)], 'series'), ['1080p (sampled)', unknown]);
});

// ---------------------------------------------------------------- whose size it is

const scan = (s, item, source = item) => s.A.probe(s.A.streamUrl('movie', source.id, source.ext), source.ext, () => {}, null, s.A.scanOrigin('movie', item, source));

test('a size belongs to the listing, container and address it was scanned for', () => {
  const s = launch({relay:false, files:{'1.mp4':mp4()}}), listing = s.film(1, 'Bare Film (2024)', {imdb_id:'tt1234567'});
  scan(s, listing);
  s.settle();
  const label = (name, fields) => s.labels([s.film(1, name, fields)])[0];
  assert.equal(label(), '1080p');
  assert.equal(label('Bare Film'), '1080p', 'what one side leaves out is no difference');
  assert.equal(label('Other Film (2024)'), unknown);
  assert.equal(label('Bare Film (2023)'), unknown);
  assert.equal(label(undefined, {imdb_id:'tt7654321'}), unknown);
  assert.equal(label(undefined, {imdb_id:'tt1234567', imdbID:'tt7654321'}), unknown, 'a listing that now names two films');
  assert.equal(label(undefined, {container_extension:'mkv'}), unknown);
  assert.equal(label(undefined, {container_extension:undefined}), '1080p', 'playback opens an MP4');
  assert.equal(label(''), unknown, 'an ID and address alone name no film');
  assert.equal(s.labels([s.show(1, 'Bare Film (2024)')], 'series')[0], unknown);
  // A reused ID reads the cached scan of the earlier film, which says
  // nothing about the new one.
  const reused = s.film(1, 'Other Film (2024)'), reads = s.log.length;
  scan(s, reused);
  s.settle();
  assert.equal(s.log.length, reads, 'the cached scan answers');
  assert.deepEqual(s.labels([reused]), [unknown]);
  assert.deepEqual(s.labels([listing]), ['1080p']);
});

test('Details cached later that name another film, year or container hide the size', () => {
  for (const data of [{info:{imdb_id:'tt7654321'}, movie_data:{}}, {info:{releasedate:'2021-01-01'}, movie_data:{}}, {info:{}, movie_data:{container_extension:'mkv'}}]) {
    const s = launch({relay:false, files:{'1.mp4':mp4()}, details:{1:data}}), listing = s.film(1, undefined, {imdb_id:'tt1234567'});
    scan(s, listing);
    s.settle();
    assert.deepEqual(s.labels([listing]), ['1080p']);
    s.A.api({action:'get_vod_info', vod_id:1}, () => {});
    s.settle();
    assert.deepEqual(s.labels([listing]), [unknown], JSON.stringify(data));
  }
});

test('pending and cached scans are never handed to another profile, account or listing', () => {
  const change = {
    profile:s => { s.A.profileId = 'p2'; },
    account:s => { s.A.creds = {...account, pass:'other'}; }
  };
  for (const [name, apply] of Object.entries(change)) {
    // Pending across the change.
    const late = launch({relay:false, files:{'1.mp4':mp4()}}), listing = late.film(1);
    let answered = 0;
    late.A.probe(late.A.streamUrl('movie', 1, 'mp4'), 'mp4', () => { answered++; }, null, late.A.scanOrigin('movie', listing, listing));
    apply(late);
    late.settle();
    assert.equal(answered, 1, 'the scan itself still answers');
    assert.deepEqual(late.labels([listing]), [unknown], name + ', pending');
    // Finished before it, then read from the cache after it.
    const s = launch({relay:false, files:{'1.mp4':mp4()}});
    scan(s, listing);
    s.settle();
    assert.deepEqual(s.labels([listing]), ['1080p']);
    apply(s);
    assert.deepEqual(s.labels([listing]), [unknown], name + ', finished');
    const url = late.A.streamUrl.call(null, 'movie', 1, 'mp4');
    s.A.probe(name === 'account' ? url.replace('/other/', '/fixture/') : url, 'mp4', () => {}, null, s.A.scanOrigin('movie', listing, listing));
    s.settle();
    assert.deepEqual(s.labels([listing]), [unknown], name + ', cached');
  }
  // Joining a pending scan started for a listing with the same address.
  const s = launch({relay:false, files:{'1.mp4':mp4()}}), first = s.film(1), second = s.film(1, 'Other Film (2024)');
  scan(s, first);
  scan(s, second);
  s.settle();
  assert.deepEqual(s.labels([first]), ['1080p']);
  assert.deepEqual(s.labels([second]), [unknown]);
  // The profile returns while its scan is pending: evidence from before is gone.
  const back = launch({relay:false, files:{'1.mp4':mp4()}});
  scan(back, back.film(1));
  back.A.profileId = 'p2';
  back.labels([back.film(1)]);
  back.A.profileId = 'p1';
  back.settle();
  assert.deepEqual(back.labels([back.film(1)]), [unknown]);
  // The same through the app's own switch, without a look at any label between.
  for (const relay of [false, {}]) {
    const away = launch({relay, files:{'1.mp4':mp4()}}), film = away.film(1), start = () => relay ? prepare(away, film) : scan(away, film);
    away.A.profiles.save([{id:'p1', name:'One'}, {id:'p2', name:'Two'}]);
    start();
    away.A.useProfile('p2');
    away.A.useProfile('p1');
    away.settle();
    assert.deepEqual(away.labels([film]), [unknown], relay ? 'relay' : 'direct');
    forgetTracks(away);
    start();
    away.A.useProfile('p1');
    away.settle();
    assert.deepEqual(away.labels([film]), ['1080p'], 'choosing the same profile changes nothing');
  }
});

test('a relay prepared for one profile gives another nothing, and a canceled one gives no one anything', () => {
  for (const leave of [false, true]) {
    const s = launch({files:{'1.mp4':mp4()}}), listing = s.film(1);
    const stop = s.A.warmVod(s.A.streamUrl('movie', 1, 'mp4'), 0, () => {}, s.A.scanOrigin('movie', listing, listing));
    s.flush(1);
    if (leave) stop(); else s.A.profileId = 'p2';
    s.settle();
    assert.deepEqual(s.labels([listing]), [unknown]);
    s.A.profileId = 'p1';
    assert.deepEqual(s.labels([listing]), [unknown]);
  }
});

test('clearing a profile or changing the account forgets the sizes, and they are bounded', () => {
  const files = {};
  for (let id = 1; id <= 230; id++) files[id + '.mp4'] = mp4();
  const s = launch({relay:false, files});
  for (let id = 1; id <= 230; id++) { scan(s, s.film(id)); s.flush(); }
  const labels = s.labels(Array.from({length:230}, (_, i) => s.film(i + 1)));
  assert.equal(labels.filter(label => /^1080p/.test(label)).length, 200);
  assert.deepEqual(s.labels([s.film(230)]), ['1080p']);
  assert.deepEqual(s.labels([s.film(30)]), [unknown]);
  s.A.clearResumeProfile('p1');
  assert.deepEqual(s.labels([s.film(230)]), [unknown]);
});

// ---------------------------------------------------------------- how much it counts

test('a header size is one weak claim: tags, scans, conflicts, order and marks stay', () => {
  const s = launch({relay:false, files:{'1.mp4':mp4(), '2.mp4':mp4({video:{width:3840, height:2160}}), '3.mp4':mp4({video:{width:1280, height:720}}), '4.mp4':mp4({video:{width:2560, height:1440}})}});
  const seen = (id, name, fields) => { const item = s.film(id, name, fields); scan(s, item); s.settle(); return item; };
  const label = (...args) => s.labels([seen(...args)])[0];
  assert.equal(label(1, 'Bare Film (2024) | 1080p'), '1080p');
  assert.equal(s.labels([s.film(1, 'Bare Film (2024) | 1080i')])[0], '1080i', 'a frame says nothing about scanning');
  assert.equal(s.labels([s.film(1, 'Bare Film (2024) | HD')])[0], '1080p');
  assert.equal(s.labels([s.film(1, 'Bare Film (2024) | 4K')])[0], unknown, 'claims that disagree stay unknown');
  assert.equal(s.labels([s.film(1, 'Bare Film (2024) | 4K | 720p')])[0], unknown, 'and are not settled by a header');
  assert.equal(s.labels([s.film(1, 'Bare Film (2024) | 1080i', {quality:'1080p'})])[0], unknown);
  assert.equal(s.labels([s.film(1, 'Bare Film (2024) | CAM')])[0], 'CAM Rip');
  assert.equal(label(4), '2560×1440');
  seen(2); seen(3);
  // Order: the best size does not lead, a tagged one still does.
  const copies = [s.film(3), s.film(5, 'Bare Film (2024) | 720p'), s.film(1), s.film(2), s.film(6)];
  const options = Array.from(s.A.discovery.versionOptions(copies), option => [option.item.id, option.detail || option.label, option.tag]);
  assert.deepEqual(options, [[5, '720p · Copy 2', ''], [3, '720p', ''], [1, '1080p', ''], [2, '4K', ''], [6, unknown, '']]);
});

test('episode header sizes stay samples, need the listed container and never settle a conflict', () => {
  const s = launch({relay:false, details:{50:episodes([501, 502])}, files:{'501.mp4':mp4(), '502.mp4':mp4()}});
  const scanEpisode = (id, show = s.show(50), ext = 'mp4') => {
    s.A.probe(s.A.streamUrl('series', id, ext), ext, () => {}, null, s.A.scanOrigin('series', show, {id, ext}));
    s.settle();
  };
  scanEpisode(501);
  const label = (name, fields) => s.labels([s.show(50, name, fields)], 'series')[0];
  assert.equal(label(), '1080p (sampled)');
  s.A.api({action:'get_series_info', series_id:50}, () => {});
  s.settle();
  assert.equal(label(), '1080p (sampled)');
  assert.equal(label('Bare Show (2020) | HD'), 'HD', 'a sample never narrows the listing');
  assert.equal(label('Bare Show (2020) | 720p'), unknown);
  assert.equal(label('Other Show (2020)'), unknown);
  scanEpisode(502);
  assert.equal(label(), '1080p');
  assert.equal(label('Bare Show (2020) | 1080i'), '1080i');
  s.A.clearCache();
  s.A.api = (params, cb) => cb(null, null);
  const other = launch({relay:false, details:{50:{info:{}, episodes:{1:[{id:501, container_extension:'mkv', info:{}}]}}}, files:{'501.mp4':mp4()}});
  other.A.probe(other.A.streamUrl('series', 501, 'mp4'), 'mp4', () => {}, null, other.A.scanOrigin('series', other.show(50), {id:501, ext:'mp4'}));
  other.A.api({action:'get_series_info', series_id:50}, () => {});
  other.settle();
  assert.deepEqual(other.labels([other.show(50)], 'series'), [unknown], 'Details list another file');
  // Details that arrive later and list no episode at all, or say nothing of episodes.
  for (const [name, details, expected] of [['an empty season', {info:{}, episodes:{1:[]}}, unknown], ['empty seasons', {info:{}, episodes:{1:[], 2:[]}}, unknown], ['no season', {info:{}, episodes:{}}, unknown], ['an empty list', {info:{}, episodes:[]}, unknown],
    ['no list', {info:{name:'Bare Show'}}, '1080p (sampled)'], ['an unreadable one', {info:{name:'Bare Show'}, episodes:{1:null}}, '1080p (sampled)']]) {
    const late = launch({relay:false, details:{50:details}, files:{'501.mp4':mp4()}}), show = late.show(50);
    late.A.probe(late.A.streamUrl('series', 501, 'mp4'), 'mp4', () => {}, null, late.A.scanOrigin('series', show, {id:501, ext:'mp4'}));
    late.settle();
    assert.deepEqual(late.labels([show], 'series'), ['1080p (sampled)'], name + ', before Details');
    late.A.api({action:'get_series_info', series_id:50}, () => {});
    late.settle();
    assert.ok(late.A.cachedMediaDetails('series', 50));
    assert.deepEqual(late.labels([show], 'series'), [expected], name);
  }
});

test('a newer scan replaces the size, also when it can no longer tell', () => {
  const files = {'1.mp4':mp4()}, s = launch({relay:{}, files}), listing = s.film(1);
  const warm = () => { s.A.warmVod(s.A.streamUrl('movie', 1, 'mp4'), 0, () => {}, s.A.scanOrigin('movie', listing, listing)); s.settle(); };
  warm();
  assert.deepEqual(s.labels([listing]), ['1080p']);
  files['1.mp4'] = mp4({video:{width:1280, height:720}});
  warm();
  assert.deepEqual(s.labels([listing]), ['720p']);
  files['1.mp4'] = mp4({video:[videoTrack(), videoTrack()]});
  warm();
  assert.deepEqual(s.labels([listing]), [unknown]);
});

test('every request, relay and byte range of browsing and playback is the one made without sizes', () => {
  // Recorded at 1b48af0, before headers gave any size.
  const expected = {
    'mp4 relay':['open 2.mp4', 'get_vod_info', 'relay 2.mp4 0-15', 'get_vod_streams', 'relay 2.mp4 16-31', 'relay 2.mp4 16-2026',
      'relay 2.mp4 0-15', 'relay 2.mp4 16-31', 'relay 2.mp4 16-2026'],
    'mkv relay':['open 2.mkv', 'get_vod_info', 'relay 2.mkv 0-65535', 'get_vod_streams', 'relay 2.mkv 0-65535'],
    'mp4 direct':['get_vod_info', '2.mp4', 'get_vod_streams'],
    'mkv direct':['get_vod_info', '2.mkv', 'get_vod_streams']
  };
  for (const [name, list] of Object.entries(expected)) {
    const [ext, way] = name.split(' '), file = ext === 'mp4' ? mp4() : mkv();
    const s = launch({films:twoFilms.map(film => ({...film, container_extension:ext})), relay:way === 'relay' ? {} : false, files:{['2.' + ext]:file}});
    s.genre('movie', 1);
    s.log.length = 0;
    s.choose(2);
    s.settle();
    s.press('ENTER');
    assert.equal(s.R.top().name, 'player');
    s.settle();
    s.metadata();
    s.settle();
    s.advance();
    s.settle();
    assert.deepEqual(s.log, list, name);
  }
});

test('menus read a show once however many episodes were scanned, and nothing more without a scan', () => {
  const files = {}, s = launch({relay:false, files}), show = s.show(50);
  let calls = 0;
  const identity = s.A.sizeIdentity;
  s.A.sizeIdentity = function () { calls++; return identity.apply(this, arguments); };
  s.labels([show], 'series');
  s.labels([s.film(1)]);
  assert.equal(calls, 0);
  for (let id = 1; id <= 150; id++) {
    files[id + '.mp4'] = mp4();
    s.A.probe(s.A.streamUrl('series', id, 'mp4'), 'mp4', () => {}, null, s.A.scanOrigin('series', show, {id, ext:'mp4'}));
    s.flush();
  }
  calls = 0;
  assert.deepEqual(s.labels([show], 'series'), ['1080p (sampled)']);
  assert.ok(calls <= 2, calls + ' reads');
});

test('sizes no film has are dropped', () => {
  for (const [width, height] of [[0, 0], [64, 36], [1920, 40], [20000, 1080]]) for (const [ext, file] of [['mp4', mp4({video:{width, height}})], ['mkv', mkv({video:{width, height}})]]) {
    const s = launch({relay:false, files:{['1.' + ext]:file}}), listing = s.film(1, undefined, {container_extension:ext});
    scan(s, listing);
    s.settle();
    assert.deepEqual([s.labels([listing]), s.A.movieScannedVideo(listing)], [[unknown], null], `${ext} ${width}x${height}`);
  }
});

// ---------------------------------------------------------------- newer and older scans

const garbage = Buffer.alloc(5000, 0x55);
const prepare = (s, item) => s.A.warmVod(s.A.streamUrl('movie', item.id, item.ext), 0, () => {}, s.A.scanOrigin('movie', item, item));
const forgetTracks = s => { for (let i = 0; i < 33; i++) s.A.rememberProbe('filler' + i, {}); }; // the track cache holds 32

test('new bytes that show no size take an earlier label back, however they are read', () => {
  const moov = mp4(), broken = Buffer.from(moov);
  broken.writeUInt32BE(9, moov.indexOf('trak') - 4);
  const unreadable = {garbage, 'a page of text':Buffer.from('<html>' + ' '.repeat(100)), 'a broken index':broken, 'a cut file':moov.subarray(0, 300), fragments:Buffer.concat([moov.subarray(0, 16), box('moof', Buffer.alloc(40))]),
    'an MKV without tracks':Buffer.concat([mkv().subarray(0, 30), Buffer.alloc(100)])};
  for (const [name, bytes] of Object.entries(unreadable)) {
    for (const way of ['relay', 'direct', 'playback']) {
      const files = {'1.mp4':moov}, s = launch({relay:way === 'direct' ? false : {}, files}), listing = s.film(1);
      if (way === 'direct') scan(s, listing); else prepare(s, listing);
      s.settle();
      assert.deepEqual(s.labels([listing]), ['1080p']);
      files['1.mp4'] = bytes;
      if (way === 'relay') prepare(s, listing);
      else if (way === 'direct') { forgetTracks(s); scan(s, listing); }
      else s.A.playMovie(listing, false);
      s.settle();
      if (way === 'playback') { assert.deepEqual(s.labels([listing]), ['1080p'], 'nothing read yet'); s.metadata(); s.settle(); }
      assert.deepEqual(s.labels([listing]), [unknown], name + ', ' + way);
    }
  }
});

test('bytes a relay showed count even when the direct scan after it is lost', () => {
  const files = {'1.mp4':mp4()}, s = launch({relay:false, files}), listing = s.film(1);
  scan(s, listing);
  s.settle();
  forgetTracks(s);
  assert.deepEqual(s.labels([listing]), ['1080p']);
  // The index is longer than the first read, so the relay reads the rest.
  files['1.mp4'] = mp4({more:[box('free', Buffer.alloc(70000))]});
  files['2.mp4'] = Buffer.alloc(files['1.mp4'].length, 1);
  let result;
  s.A.probe(s.A.streamUrl('movie', 1, 'mp4'), 'm4v', res => { result = res; }, (kind, read) => {
    files['1.mp4'] = null;
    read(s.A.streamUrl('movie', 2, 'mp4'));
    return true;
  }, s.A.scanOrigin('movie', listing, listing));
  s.settle();
  assert.equal(result.status, 'hata');
  assert.deepEqual(s.labels([listing]), [unknown]);
});

test('a scan that reads nothing new leaves the label: failures, cancellation and the cache', () => {
  const ignoring = Object.assign(mp4({front:false, media:200000}), {wholeOnly:true});
  for (const [name, act] of Object.entries({
    'a missing file':(s, files) => { files['1.mp4'] = undefined; scan(s, s.film(1)); }, 'a lost connection':(s, files) => { files['1.mp4'] = null; scan(s, s.film(1)); }, 'an empty reply':(s, files) => { files['1.mp4'] = Buffer.alloc(0); scan(s, s.film(1)); },
    'ranges ignored':(s, files) => { files['1.mp4'] = ignoring; scan(s, s.film(1)); }, 'canceled':(s, files) => { files['1.mp4'] = garbage; s.A.probe(s.A.streamUrl('movie', 1, 'mp4'), 'mp4', () => {}, null, s.A.scanOrigin('movie', s.film(1), s.film(1)))(); },
    'the relay lost':(s, files) => { files['1.mp4'] = null; prepare(s, s.film(1)); }, 'a canceled relay':(s, files) => { files['1.mp4'] = garbage; const stop = prepare(s, s.film(1)); s.flush(1); stop(); }
  })) {
    const files = {'1.mp4':mp4()}, s = launch({relay:/relay/.test(name) ? {} : false, files});
    scan(s, s.film(1));
    s.settle();
    forgetTracks(s);
    act(s, files);
    s.settle();
    assert.deepEqual(s.labels([s.film(1)]), ['1080p'], name);
  }
  const files = {'1.mp4':mp4()}, s = launch({relay:false, files});
  scan(s, s.film(1));
  s.settle();
  files['1.mp4'] = garbage;
  scan(s, s.film(1));
  s.settle();
  assert.deepEqual(s.labels([s.film(1)]), ['1080p'], 'the cached tracks answer');
});

test('an older scan that answers late neither replaces nor clears what a newer one found', () => {
  const small = mp4({video:{width:1280, height:720}});
  // The older direct scan answers with one file after the relay read another.
  for (const [older, newer, expected] of [[small, mp4(), '1080p'], [garbage, mp4(), '1080p'], [small, garbage, unknown], [small, mp4({video:[]}), unknown]]) {
    const files = {}, s = launch({relay:{}, files}), listing = s.film(1), log = s.log;
    scan(s, listing);
    const held = s.queue.shift(), reads = log.length;
    files['1.mp4'] = newer;
    prepare(s, listing);
    for (let i = 0; i < 6; i++) { s.flush(); s.wait(50); }
    assert.deepEqual(s.labels([listing]), [expected]);
    files['1.mp4'] = older;
    held();
    s.settle();
    assert.deepEqual(s.labels([listing]), [expected], 'after the older answer');
    assert.ok(log.length > reads);
  }
  // In order, the newer one decides.
  const files = {'1.mp4':mp4()}, s = launch({files}), listing = s.film(1);
  prepare(s, listing);
  s.settle();
  files['1.mp4'] = small;
  prepare(s, listing);
  s.settle();
  assert.deepEqual(s.labels([listing]), ['720p']);
});

test('the order of scans is remembered within the same bound', () => {
  const files = {'1.mp4':garbage}, s = launch({relay:false, files}), first = s.film(1), url = s.A.streamUrl('movie', 1, 'mp4');
  // A held scan of film 1, a newer one that finds nothing, then 210 more.
  s.A.probe(url + '#held', 'mp4', () => {}, null, s.A.scanOrigin('movie', first, first));
  const held = s.queue.shift();
  scan(s, first);
  s.settle();
  for (let id = 2; id <= 211; id++) { files[id + '.mp4'] = mp4(); scan(s, s.film(id)); s.flush(); }
  files['1.mp4#held'] = mp4();
  held();
  s.settle();
  assert.deepEqual(s.labels([first]), [unknown]);
  assert.deepEqual(s.labels([s.film(211)]), ['1080p']);
});

test('a listing that contradicts itself when it is scanned labels nothing', () => {
  for (const [name, fields] of [['Bare Film (2024)', {imdb_id:'tt1234567', imdb:'tt7654321'}], ['Bare Film (2024)', {year:'2021'}]]) {
    const s = launch({relay:false, files:{'1.mp4':mp4()}}), listing = s.film(1, name, fields);
    scan(s, listing);
    s.settle();
    assert.deepEqual(s.labels([listing]), [unknown], JSON.stringify(fields));
    assert.deepEqual(s.labels([s.film(1)]), [unknown], 'nor a clean listing of the same ID');
    assert.deepEqual(s.labels([s.film(1, undefined, {imdb_id:'tt1234567'})]), [unknown]);
  }
  // Details already cached that contradict the listing.
  const s = launch({relay:false, files:{'1.mp4':mp4()}, details:{1:{info:{imdb_id:'tt7654321'}, movie_data:{}}}}), listing = s.film(1, undefined, {imdb_id:'tt1234567'});
  s.A.api({action:'get_vod_info', vod_id:1}, () => {});
  s.settle();
  scan(s, listing);
  s.settle();
  s.A.clearCache();
  assert.deepEqual(s.labels([listing]), [unknown]);
  // An alternate named only by a film that contradicts itself.
  for (const play of [false, true]) {
    const a = launch({relay:play ? {} : false, files:{'2.mp4':mp4()}}), film = a.film(1, undefined, {imdb_id:'tt1234567', imdb:'tt7654321'});
    a.A.resumeMovieSource = () => ({kind:'movie', id:2, ext:'mp4', title:film.title, year:film.year, imdbId:film.imdbId, badges:[]});
    if (play) {
      a.A.progress.put('m1', {type:'movie', id:1, title:film.title, t:300, dur:600});
      a.A.playMovie(film, true);
      a.settle(); a.metadata(); a.settle();
    } else { scan(a, film, a.A.resumeMovieSource(film)); a.settle(); }
    assert.ok(a.log.some(name => /2\.mp4/.test(name)));
    assert.deepEqual(a.labels([a.film(2)]), [unknown], play ? 'playback' : 'browsing');
  }
});

test('failing to tell whose scan it is never breaks playback', () => {
  const s = launch({files:{'1.mp4':mp4()}});
  s.A.sizeIdentity = () => { throw new Error('fixture'); };
  s.A.playMovie({id:1, title:'Bare Film', year:'2024', ext:'mp4'}, false);
  s.settle();
  assert.match(s.body.querySelector('#video').src, /^http:\/\/127/);
});

// ---------------------------------------------------------------- headers

// The scan of one file without a listing: its tracks and size.
// blind: the server does not say how long the file is. bare: only the MP4
// reader, by ranges and without a first read, as over the relay.
function read(file, ext, {blind = false, bare = false} = {}) {
  let result;
  const requests = [];
  class XHR {
    constructor() { this.headers = {}; }
    open() {} overrideMimeType() {} abort() { this.done = true; }
    setRequestHeader(name, text) { this.headers[name] = text; }
    getResponseHeader() { return this.range; }
    send() {
      requests.push(this.headers.Range || 'head');
      const [, a, z] = /bytes=(\d+)-(\d+)/.exec(this.headers.Range) || [0, 0, file.length - 1], part = file.subarray(+a, +z + 1);
      this.status = this.headers.Range ? 206 : 200;
      this.range = `bytes ${a}-${+a + part.length - 1}/${file.length}`;
      this.response = part.buffer.slice(part.byteOffset, part.byteOffset + part.length);
      this.responseText = part.toString('latin1');
      if (this.onprogress) this.onprogress({loaded:part.length, total:blind ? 0 : file.length, lengthComputable:!blind});
      if (!this.done) this.onload();
    }
  }
  const App = {screens:{}, log() {}}, sizes = [];
  const context = vm.createContext({App, window:{}, Uint8Array, XMLHttpRequest:XHR});
  for (const name of ['mp4', 'player']) vm.runInContext(fs.readFileSync('app/js/' + name + '.js', 'utf8'), context);
  const remember = App.rememberProbe;
  App.rememberProbe = function (url, res) { sizes.push(res.video && [res.video.width, res.video.height]); return remember.apply(this, arguments); };
  if (bare) App.probeMP4('file.' + ext, res => { result = res; sizes.push(res.video && [res.video.width, res.video.height]); });
  else App.probe('file.' + ext, ext, res => { result = res; });
  return {size:sizes[0] || null, requests, status:result.status, audio:Array.from(result.audio, track => track.lang), subs:Array.from(result.subs, track => track.lang), kept:'video' in result};
}
const tracksOnly = {status:'tamam', audio:['eng'], subs:['hin'], kept:false};
function check(file, ext, expected, name) {
  const {size, requests, ...rest} = read(file, ext);
  assert.deepEqual(size, expected, name);
  assert.deepEqual(rest, tracksOnly, name + ': tracks are read as before');
  assert.deepEqual(requests, ['head'], name + ': no further read');
}

test('MP4: one enabled, unrotated, square video track with a known codec gives its size', () => {
  for (const [name, video] of Object.entries({
    avc:{}, 'version 1 header':{version:1}, hevc:{codec:'hvc1', width:3840, height:1606}, 'hevc in band':{codec:'hev1'}, 'one size for all samples':{fixed:2},
    'square pixels':{extra:[pasp(1, 1)]}, 'equal spacing':{extra:[pasp(40, 40)]}, 'other sample entry boxes':{extra:[box('colr', Buffer.alloc(11)), box('btrt', Buffer.alloc(12))]}, '4-bit sizes':{compact:4, samples:241}, '8-bit sizes':{compact:8}, '16-bit sizes':{compact:16},
    'long chunk offsets':{index:[...sampleIndex().slice(0, 2), full('co64', u32(1), u32(0), u32(MEDIA))]}, 'a Dolby Vision record too':{codec:'hvc1', extra:[box('dvvC', Buffer.alloc(24))]}
  })) check(mp4({video}), 'mp4', [video.width || 1920, video.height || 1080], name);
});

test('MP4: anything else gives no size and leaves tracks, status and reads alone', () => {
  const rotated = [0, 0x10000, 0, 0xffff0000, 0, 0, 0, 0, 0x40000000];
  for (const [name, options] of Object.entries({
    'no video':{video:[]}, 'two video tracks':{video:[videoTrack(), videoTrack()]}, 'a second, smaller one':{video:[videoTrack(), videoTrack({width:320, height:180})]},
    'a still next to it':{video:[videoTrack(), videoTrack({handler:'pict'})]}, 'an auxiliary picture':{video:[videoTrack(), videoTrack({handler:'auxv'})]},
    'cover art':{video:{codec:'jpeg', config:''}}, 'png':{video:{codec:'png ', config:''}}, 'mp4v, which may hold a JPEG':{video:{codec:'mp4v', config:'esds'}}, 'encrypted':{video:{codec:'encv', config:'avcC'}},
    'one sample':{video:{samples:1}}, 'no samples':{video:{samples:0}}, 'disabled':{video:{flags:2}}, 'rotated':{video:{matrix:rotated}},
    'mirrored':{video:{matrix:[0xffff0000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]}}, 'shifted':{video:{matrix:[0x10000, 0, 0, 0, 0x10000, 0, 0x10000, 0, 0x40000000]}},
    'a rotated movie':{head:[mvhd(rotated)]}, 'two movie headers':{head:[mvhd(), mvhd()]}, 'no movie header':{head:[]}, 'fragments':{more:[box('mvex', full('trex', Buffer.alloc(20)))]},
    'shown at another size':{video:{width:1440, height:1080, display:[1920, 1080]}}, 'stretched pixels':{video:{extra:[pasp(4, 3)]}}, 'no spacing':{video:{extra:[pasp(0, 0)]}},
    'two spacings':{video:{extra:[pasp(1, 1), pasp(1, 1)]}}, 'cropped':{video:{extra:[box('clap', Buffer.alloc(32))]}}, 'stereoscopic':{video:{extra:[full('st3d', Buffer.from([1]))]}},
    'spherical':{video:{extra:[box('sv3d', Buffer.alloc(4))]}}, 'two sample entries':{video:{entries:2}}, 'no configuration':{video:{config:''}}, 'another codec\'s configuration':{video:{config:'hvcC'}},
    'a cut sample entry box':{video:{extra:[u32(500)]}},
    ...Object.fromEntries(['tkhd', 'stsd', 'stsz', 'avcC'].map(again => ['two ' + again, {video:{again:[again]}}])),
    'a video track without a header':{video:[plainTrack('vide', 'avc1')]}
  })) check(mp4(options), 'mp4', null, name);
});

test('MP4: sample tables and codec records must be whole and agree', () => {
  const table = (type, ...parts) => ({table:full(type, ...parts)}), {avcC, hvcC, baseline} = RECORDS;
  const index = (at, ...boxes) => { const list = sampleIndex(); list.splice(at, 1, ...boxes); return {index:list}; };
  const edit = (record, at, ...bytes) => { const copy = Buffer.from(record); copy.set(bytes, at); return copy; };
  const hevc = record => ({codec:'hvc1', record});
  for (const [name, video] of Object.entries({
    'sizes left out':table('stsz', u32(0), u32(240)), 'one size short':table('stsz', u32(0), u32(240), ones(239)), 'one size over':table('stsz', u32(0), u32(240), ones(241)),
    'sizes next to a fixed one':table('stsz', u32(7), u32(240), ones(240)), 'a huge count':table('stsz', u32(0), u32(0xffffffff), ones(240)),
    'compact sizes left out':table('stz2', u32(8), u32(240)), 'compact sizes one short':table('stz2', u32(4), u32(241), Buffer.alloc(120, 0x11)), 'compact sizes one over':table('stz2', u32(16), u32(240), Buffer.alloc(482, 1)),
    'an unknown compact width':table('stz2', u32(12), u32(240), Buffer.alloc(360, 0x11)), 'both kinds of sizes':index(3, full('stz2', u32(8), u32(240), Buffer.alloc(240, 1))),
    'no times':index(0), 'short times':index(0, full('stts', u32(2), u32(240), u32(1))), 'no chunks':index(1), 'short chunks':index(1, full('stsc', u32(1), u32(1))), 'no offsets':index(2),
    'empty offsets':index(2, full('stco', u32(0))), 'two kinds of offsets':index(2, full('stco', u32(1), u32(MEDIA)), full('co64', u32(1), u32(0), u32(MEDIA))),
    'a short avcC':{record:avcC.subarray(0, 4)}, 'an empty avcC':{record:Buffer.alloc(0)}, 'an avcC of another version':{record:edit(avcC, 0, 0)}, 'an avcC without parameter sets':{record:Buffer.from([1, 100, 0, 31, 255, 224, 0])},
    'an avcC with an invalid length size':{record:edit(avcC, 4, 0xfe)}, 'an SPS longer than its record':{record:edit(avcC, 6, 0x40)}, 'an SPS of another type':{record:edit(avcC, 8, 0x68)}, 'no PPS':{record:avcC.subarray(0, 34)},
    'data after a baseline record':{record:Buffer.concat([baseline, Buffer.from([0])])}, 'a cut high profile extension':{record:avcC.subarray(0, avcC.length - 1)},
    'a short hvcC':hevc(hvcC.subarray(0, 22)), 'an hvcC without its arrays':hevc(hvcC.subarray(0, 23)), 'an hvcC naming none':hevc(edit(hvcC, 22, 0).subarray(0, 23)), 'an hvcC with a cut array':hevc(hvcC.subarray(0, hvcC.length - 1)),
    'data after an hvcC':hevc(Buffer.concat([hvcC, Buffer.from([0])])), 'an array of another type':hevc(edit(hvcC, 23, 0x21)), 'avc with an hevc record':{record:hvcC}, 'hevc with an avc record':hevc(avcC),
    'both records':{extra:[box('hvcC', hvcC)]}, 'an AV1 record too':{extra:[box('av1C', Buffer.from([0x81, 8, 12, 0]))]}, 'an MPEG-4 descriptor too':{extra:[box('esds', Buffer.alloc(30))]}, 'a second layer':{codec:'hvc1', extra:[box('lhvC', hvcC)]},
    'av1, not read':{codec:'av01', config:'av1C'}, 'vp9, not read':{codec:'vp09', config:'vpcC'}
  })) check(mp4({video:video.record ? {width:1280, height:720, ...video} : video}), 'mp4', null, name);
  // Every cut of a record.
  for (const [codec, record] of [['avc1', avcC], ['avc1', baseline], ['hvc1', hvcC]]) for (let end = 0; end < record.length; end++) {
    if (codec === 'avc1' && record === avcC && end === avcC.length - 4) continue; // older writers leave the extension out
    assert.equal(read(mp4({video:{codec, width:1280, height:720, record:record.subarray(0, end)}}), 'mp4').size, null, codec + ' cut at ' + end);
  }
});

test('a codec record must state the size its container states', () => {
  const both = (config, width, height, record) => [
    ['mp4', mp4({video:{codec:config === 'avcC' ? 'avc1' : 'hvc1', width, height, record}})],
    ['mkv', mkv({video:{codec:config === 'avcC' ? 'V_MPEG4/ISO/AVC' : 'V_MPEGH/ISO/HEVC', width, height, record}})]
  ];
  const expect = (config, width, height, record, expected, name) => both(config, width, height, record).forEach(([ext, file]) => check(file, ext, expected, `${name}, ${ext}`));
  for (const [name, [config, width, height, record]] of Object.entries(ENCODED)) {
    expect(config, width, height, record, [width, height], name);
    for (const [w, h] of [[width === 1920 ? 1280 : 1920, height], [width, height + 8], [width, 16 * Math.ceil(height / 16) + 16], [3840, 2160]]) expect(config, w, h, record, null, `${name} in ${w}x${h}`);
  }
  // 1080 lines are stored as 1088 and cropped.
  expect('avcC', 1920, 1088, ENCODED['x264 1080p'][3], null, 'the stored lines');
  const hd = {width:1920, height:1080}, small = {width:1280, height:720};
  const matrices = ue(1) + ue(0) + ue(0) + '0' + '1' + '0'.repeat(8), endless = nal([0x67, 77, 0, 40], '0'.repeat(20000));
  for (const [name, record] of Object.entries({
    'a placeholder':avcRecord(Buffer.from([0x67, 77, 0])), 'a longer one':avcRecord(Buffer.from([0x67, 77, 0, 40, 0x80])), 'an endless number':avcRecord(endless),
    'two sizes':avcRecord(avcSps(hd), avcSps(small)), 'the other one first':avcRecord(avcSps(small), avcSps(hd)), 'cropped away':avcRecord(avcSps({...hd, crop:[0, 960, 0, 4]})), 'cropped below zero':avcRecord(avcSps({...hd, crop:[500, 500, 0, 4]})),
    'cropped further':avcRecord(avcSps({...hd, crop:[0, 0, 70, 74]})), 'an unknown color format':avcRecord(avcSps({...hd, profile:100, format:ue(4) + ue(0) + ue(0) + '00'})),
    'an unknown picture order':avcRecord(avcSps({...hd, order:ue(3)})), 'scaling lists, not read':avcRecord(avcSps({...hd, profile:100, format:matrices}))
  })) expect('avcC', 1920, 1080, record, null, name);
  for (const [name, record] of Object.entries({
    'a placeholder':hevcRecord(Buffer.from([0x42, 1, 1])), 'two sizes':hevcRecord(hevcSps(hd), hevcSps(small)), 'cropped away':hevcRecord(hevcSps({...hd, crop:[0, 960, 0, 0]})),
    'cropped further':hevcRecord(hevcSps({...hd, crop:[0, 0, 100, 100]})), 'another layer':hevcRecord(Object.assign(hevcSps(hd), {1:9}))
  })) expect('hvcC', 1920, 1080, record, null, name);
  expect('avcC', 1920, 1080, avcRecord(avcSps(hd), avcSps(hd)), [1920, 1080], 'the same size twice');
  expect('avcC', 1920, 1080, avcRecord(avcSps({...hd, order:ue(1) + '0' + ue(0) + ue(0) + ue(2) + ue(1) + ue(2)})), [1920, 1080], 'a listed picture order');
  expect('avcC', 1920, 1080, avcRecord(avcSps({...hd, profile:100, format:ue(1) + ue(0) + ue(0) + '00'})), [1920, 1080], 'a high profile');
  expect('hvcC', 1920, 1080, hevcRecord(hevcSps(hd), hevcSps(hd)), [1920, 1080], 'the same HEVC size twice');
  // Cut before the size is whole, an SPS gives none.
  for (const [make, sps] of [[avcRecord, avcSps(hd)], [hevcRecord, hevcSps(hd)]]) for (let end = 3; end < sps.length - 1; end++) {
    for (const [ext, file] of both(make === avcRecord ? 'avcC' : 'hvcC', 1920, 1080, make(sps.subarray(0, end)))) assert.equal(read(file, ext).size, null, ext + ' cut at ' + end);
  }
});

test('MKV: a codec record that is there must be whole and the only one', () => {
  const {avcC} = RECORDS, small = record => ({video:{width:1280, height:720, record}});
  for (const [name, options] of Object.entries({
    'empty':small(Buffer.alloc(0)), 'cut':small(avcC.subarray(0, 20)), 'of HEVC':small(RECORDS.hvcC), 'too long':small(Buffer.concat([avcC, Buffer.alloc(100)])),
    'twice':{video:{width:1280, height:720, record:avcC, fields:[group('63a2', avcC)]}}
  })) check(mkv(options), 'mkv', null, name);
  check(mkv({video:{record:null}}), 'mkv', [1920, 1080], 'none stated');
  check(mkv({video:{codec:'V_AV1', record:Buffer.from([0x81, 8, 12, 0])}}), 'mkv', [1920, 1080], 'one of a codec not read');
});

test('MP4: the sample tables must describe the same samples', () => {
  const times = (...runs) => full('stts', u32(runs.length), ...runs.flat().map(u32)), chunks = (...runs) => full('stsc', u32(runs.length), ...runs.flat().map(u32));
  const index = (stts, stsc, offsets = 1) => ({index:[stts, stsc, full('stco', u32(offsets), Buffer.alloc(offsets * 4, u32(MEDIA)))]});
  const timed = times([240, 1]), mapped = chunks([1, 240, 1]);
  for (const [name, video] of Object.entries({
    'one timed and mapped':index(times([1, 1]), chunks([1, 1, 1])), 'one timed':index(times([1, 1]), mapped), 'one mapped':index(timed, chunks([1, 1, 1])), 'one time short':index(times([200, 1], [39, 2]), mapped), 'one time over':index(times([200, 1], [41, 2]), mapped),
    'an empty run of times':index(times([240, 1], [0, 1]), mapped), 'huge times':index(times([0xffffffff, 1], [241, 1]), mapped), 'one mapped short':index(timed, chunks([1, 24, 1], [10, 23, 1]), 10), 'one chunk too many':index(timed, chunks([1, 24, 1]), 11),
    'chunks not from the first':index(timed, chunks([2, 240, 1]), 2), 'chunks from zero':index(timed, chunks([0, 240, 1])), 'chunks out of order':index(timed, chunks([1, 24, 1], [6, 24, 1], [4, 24, 1]), 10), 'a chunk run twice':index(timed, chunks([1, 24, 1], [1, 24, 1]), 10),
    'chunks past the last':index(timed, chunks([1, 24, 1], [11, 24, 1]), 10), 'empty chunks':index(timed, chunks([1, 0, 1], [2, 240, 1]), 2), 'huge chunks':index(timed, chunks([1, 0xffffffff, 1]), 0x100),
    'another description':index(timed, chunks([1, 240, 2])), 'one of them later':index(timed, chunks([1, 24, 1], [10, 24, 2]), 10), 'no description':index(timed, chunks([1, 240, 0]))
  })) check(mp4({video}), 'mp4', null, name);
  check(mp4({video:index(times([200, 1], [40, 2]), chunks([1, 24, 1], [4, 30, 1], [6, 12, 1], [10, 60, 1]), 10)}), 'mp4', [1920, 1080], 'several runs');
  // Tables with a row per sample, as remuxed films have, up to a limit.
  const rows = count => mp4({media:count + 4096, video:{samples:count, fixed:1, index:[full('stts', u32(count), Buffer.concat(Array.from({length:count * 2}, (_, i) => u32(i % 2 ? 41 + i % 4 : 1)))), chunks([1, count, 1]), full('stco', u32(1), u32(MEDIA))]}});
  assert.deepEqual(read(rows(170000), 'mp4').size, [1920, 1080], 'a two-hour film');
  assert.equal(read(rows(300000), 'mp4').size, null, 'more rows than the limit');
});

test('MP4: every sample must have bytes, all inside the file', () => {
  const chunks = (...runs) => full('stsc', u32(runs.length), ...runs.flat().map(u32)), at = (...offsets) => full('stco', u32(offsets.length), ...offsets.map(u32));
  const sized = (bits, zero) => { const bytes = Buffer.alloc(240 * bits / 8, bits === 16 ? u16(1) : 0x11); if (bits === 4) bytes[zero >> 1] &= zero & 1 ? 0xf0 : 0x0f; else bytes.fill(0, zero * bits / 8, (zero + 1) * bits / 8); return {table:full('stz2', u32(bits), u32(240), bytes)}; };
  const without = zero => { const sizes = ones(240); sizes.writeUInt32BE(0, zero * 4); return {table:full('stsz', u32(0), u32(240), sizes)}; };
  const placed = (offsets, stsc = chunks([1, 240 / offsets.length, 1]), more = {}) => ({...more, index:[sampleIndex()[0], stsc, at(...offsets)]});
  const length = mp4().length, long = (high, low) => ({index:[...sampleIndex().slice(0, 2), full('co64', u32(1), u32(high), u32(low))]});
  for (const [name, video] of Object.entries({
    'two samples without bytes':{samples:2, table:full('stsz', u32(0), u32(2), Buffer.alloc(8))}, 'an empty first sample':without(0), 'one in the middle':without(100), 'an empty last sample':without(239),
    ...Object.fromEntries([4, 8, 16].flatMap(bits => [0, 101, 239].map(zero => [`an empty ${bits}-bit size at ${zero}`, sized(bits, zero)]))),
    'a chunk past the end':placed([length + 4000]), 'a chunk at the end':placed([length]), 'a last sample one byte past it':placed([length - 239]), 'no place':placed([0]), 'a later chunk past the end':placed([4096, 4100, length]),
    'the first of several':placed([length, 4096, 4100]), 'samples of one size past it':placed([length - 240 * 7 + 1], undefined, {fixed:7}), 'far past it':long(1, 4096), 'a long one past it':long(0, length)
  })) check(mp4({video}), 'mp4', null, name);
  for (const [name, video] of Object.entries({
    'up to the last byte':placed([length - 240]), 'in chunks out of order':placed([length - 80, 4096, 5000]), 'one size, up to the last byte':placed([length - 240 * 7], undefined, {fixed:7}),
    'uneven chunks':placed([4096, length - 200, 5000], chunks([1, 10, 1], [2, 200, 1], [3, 30, 1])), 'a long offset up to the last byte':long(0, length - 240)
  })) { assert.equal(mp4({video}).length - length <= 40, true); check(mp4({video, media:4096 + length - mp4({video}).length}), 'mp4', [1920, 1080], name); }
  // The last of an odd number of 4-bit sizes comes before the unused half.
  for (const [last, expected] of [[0x10, [1920, 1080]], [0x01, null]]) check(mp4({video:{samples:241, table:full('stz2', u32(4), u32(241), Buffer.alloc(120, 0x11), Buffer.from([last]))}}), 'mp4', expected, 'an odd count, ' + last);
  // A trailing index, whose length the range read confirms.
  assert.deepEqual(read(mp4({front:false, media:200000}), 'mp4').size, [1920, 1080]);
  const late = read(mp4({front:false, media:200000, video:placed([300000])}), 'mp4');
  assert.deepEqual([late.size, late.requests.length, late.status], [null, 3, 'tamam']);
  // More sizes than are looked at.
  const many = count => mp4({media:count + 4096, video:{samples:count}});
  assert.deepEqual(read(many(432000), 'mp4').size, [1920, 1080], 'two hours at 60 frames');
  assert.equal(read(many(1048577), 'mp4').size, null, 'more samples than the limit');
});

test('MP4: no chunk may lie in the index or in what comes before it but media', () => {
  const at = offsets => ({index:[sampleIndex()[0], full('stsc', u32(1), u32(1), u32(240 / offsets.length), u32(1)), full('stco', u32(offsets.length), ...offsets.map(u32))]});
  const parts = offsets => { const file = mp4({video:at(offsets)}), end = 16 + file.readUInt32BE(16); return [file.subarray(0, 16), file.subarray(16, end)]; };
  const media = box('mdat', Buffer.alloc(1000)), free = box('free', Buffer.alloc(1000)), index = parts([1])[1].length, two = parts([1, 1])[1].length;
  const long = Buffer.concat([u32(1), Buffer.from('mdat'), u32(0), u32(1016), Buffer.alloc(1000)]);
  // before and after: the boxes around the index. ftyp takes 16 bytes.
  for (const [name, before, after, offsets, good] of [
    ['in a leading index', [], [media], [32]], ['at its start', [], [media], [16]], ['up to its last byte', [], [media], [16 + index - 240]], ['ending one byte past it', [], [media], [16 + index - 239]], ['starting on its last byte', [], [media], [16 + index - 1]], ['on the first byte of the media after it', [], [media], [16 + index + 8], true], ['up to the end of that', [], [media], [16 + index + 1008 - 240], true],
    ['at the header of the media', [], [media], [16 + index]], ['in that header', [], [media], [16 + index + 7]], ['past the end of the media', [], [media, free], [16 + index + 1008 - 239]], ['in the long header after it', [], [long], [16 + index + 15]], ['in long media after it', [], [long], [16 + index + 16], true],
    ['in padding after it', [], [free, media], [16 + index + 8]], ['in media after padding', [], [free, media], [16 + index + 1008 + 8], true], ['in padding after the media', [], [media, free], [16 + index + 1008 + 8]], ['in padding up to the end', [], [media, Buffer.concat([u32(0), free.subarray(4)])], [16 + index + 1008 + 100]],
    ['in media up to the end', [], [free, Buffer.concat([u32(0), media.subarray(4)])], [16 + index + 1008 + 8], true], ['one of two in padding after it', [], [media, free], [16 + two + 8, 16 + two + 1008 + 8]], ['in the second media after it', [], [media, free, media], [16 + index + 2016 + 8], true],
    ['in the file type', [], [media], [8]], ['in padding before it', [free], [media], [100]], ['in media before it', [media], [], [24], true], ['up to the end of that', [media], [], [16 + 1008 - 240], true], ['running into the index', [media], [], [16 + 1008 - 239]],
    ['in the header of the media', [media], [], [23]], ['in a trailing index', [media], [], [16 + 1008 + 32]], ['in long media before it', [long], [], [32], true], ['in its long header', [long], [], [31]], ['in the second media', [media, free, media], [], [16 + 1008 + 1008 + 8], true],
    ['between two media', [media, free, media], [], [16 + 1008 + 100]], ['across two media', [media, media], [], [16 + 1008 - 100]], ['on both sides of the index', [media], [media], [24, 16 + 1008 + two + 8], true], ['one of two in the index', [media], [media], [24, 16 + 1008 + 40]],
    ['the first of two in the index', [], [media], [40, 16 + two + 8]], ['behind many media', Array(20).fill(media), [], [24]]
  ]) { const [ftyp, moov] = parts(offsets); check(Buffer.concat([ftyp, ...before, moov, ...after]), 'mp4', good ? [1920, 1080] : null, name); }
  // What the first read does not reach is only held to the end of the file
  // and to the 8 bytes any box begins with.
  const cut = (type, offset) => Buffer.concat([...parts([offset]), box('free', Buffer.alloc(gap - 8)), u32(1), Buffer.from(type), u32(0), u32(100016), Buffer.alloc(100000)]), open = (type, offset) => Buffer.concat([...parts([offset]), u32(0), Buffer.from(type), Buffer.alloc(100000)]);
  const gap = 65536 - 16 - index - 8, padded = (length, offset, after = Buffer.alloc(0)) => { const [ftyp, moov] = parts([offset]); return Buffer.concat([ftyp, moov, box('free', Buffer.alloc(length)), box('mdat', Buffer.alloc(100000)), after]); };
  for (const [name, file, expected] of [
    ['media past the first read', padded(gap, 65536 + 8), [1920, 1080]], ['its header', padded(gap, 65536 + 7), null], ['its header, cut by the read', padded(gap - 4, 65532 + 7), null], ['media behind a cut header', padded(gap - 4, 65532 + 8), [1920, 1080]],
    ['padding that ends past the read', padded(gap + 5000, 65536 + 100), null], ['media behind that', padded(gap + 5000, 65536 + 5000 + 8), [1920, 1080]], ['media that ends past the read', padded(1000, 90000), [1920, 1080]], ['the box behind it', padded(1000, 16 + index + 1008 + 100008 + 4, free), null],
    ['long padding cut in its header', cut('free', 65528 + 100), null], ['long media cut in its header', cut('mdat', 65528 + 16), [1920, 1080]], ['its last header byte', cut('mdat', 65528 + 15), null], ['the padding before it', cut('mdat', 16 + index + 100), null],
    ['media up to the end, across the end of the read', open('mdat', 65536 - 100), [1920, 1080]], ['padding up to the end, past the read', open('free', 90000), null],
    ['media that states more than the file has', Buffer.concat([...parts([16 + index + 8]), media.subarray(0, 900)]), [1920, 1080]], ['what is missing of it', Buffer.concat([...parts([16 + index + 700]), media.subarray(0, 900)]), null]
  ]) check(file, 'mp4', expected, name);
  // The read ends inside the next header, after its length field or within it.
  for (let seen = 0; seen < 8; seen++) for (const [name, field, starts] of [
    ['a 64-bit length', 1, seen < 4 ? {7:false, 8:true, 16:true} : {7:false, 8:false, 15:false, 16:true}], ['a normal length', 100008, {7:false, 8:true}], ['a length to the end', 0, {7:false, 8:true}],
    ...[2, 7].map(short => ['the impossible length ' + short, short, seen < 4 ? {7:false, 8:true} : {8:false, 16:false}])
  ]) for (const [start, good] of Object.entries(starts)) {
    const next = Buffer.concat([u32(field), Buffer.from('mdat'), ...(field === 1 ? [u32(0), u32(100016)] : []), Buffer.alloc(100000)]);
    check(Buffer.concat([...parts([65536 - seen + +start]), box('free', Buffer.alloc(gap - seen)), next]), 'mp4', good ? [1920, 1080] : null, `${name}, ${seen} bytes seen, from ${start}`);
  }
  // Over the relay nothing past the index is seen, and nothing more is asked for.
  for (const [offset, expected] of [[8, [1920, 1080]], [7, null], [0, null], [-1, null]]) {
    const {size, requests, status} = read(Buffer.concat([...parts([16 + index + offset]), media]), 'mp4', {bare:true});
    assert.deepEqual([size, requests, status], [expected, ['bytes=0-15', 'bytes=16-31', 'bytes=16-' + (15 + index)], 'tamam'], 'relay, ' + offset);
  }
  // The same when the index comes from a later read.
  for (const [offset, expected] of [[24, [1920, 1080]], [32, [1920, 1080]], [23, null], [200024 + 32, null], [200024 - 1, null]]) {
    const {size, requests, status} = read(mp4({front:false, media:200000, video:at([offset])}), 'mp4');
    assert.deepEqual([size, requests.length, status], [expected, 3, 'tamam'], 'trailing, ' + offset);
  }
});

test('MP4: a video track with its own display sizes gives none', () => {
  const side = (type, width, height) => full(type, u32(width * 65536), u32(height * 65536)), sizes = (...boxes) => box('tapt', ...boxes);
  for (const [name, tapt] of Object.entries({
    'another size':sizes(side('clef', 1440, 1080), side('prof', 1440, 1080), side('enof', 1920, 1080)), 'the same size':sizes(side('clef', 1920, 1080)), 'an empty one':sizes()
  })) check(mp4({video:{boxes:[tapt]}}), 'mp4', null, name);
  const sound = plainTrack('soun', 'mp4a');
  assert.deepEqual(read(mp4({more:[box('trak', sound.subarray(8), sizes())]}), 'mp4').size, [1920, 1080], 'one in another track');
});

test('codec records: parameter sets need valid headers', () => {
  const {avcC, hvcC} = RECORDS, small = {width:1280, height:720}, edit = (record, find, ...bytes) => { const copy = Buffer.from(record), at = copy.indexOf(Buffer.from(find, 'hex')); assert.ok(at > 0); copy.set(bytes, at); return copy; };
  const both = (config, record, expected, name) => {
    check(mp4({video:{codec:config === 'avcC' ? 'avc1' : 'hvc1', ...small, record}}), 'mp4', expected, name);
    check(mkv({video:{codec:config === 'avcC' ? 'V_MPEG4/ISO/AVC' : 'V_MPEGH/ISO/HEVC', ...small, record}}), 'mkv', expected, name + ', mkv');
  };
  both('avcC', edit(avcC, '676400', 0x07), null, 'an SPS nothing refers to');
  both('avcC', edit(avcC, '68ebe3', 0x08), null, 'a PPS nothing refers to');
  for (const head of [0x27, 0x47]) both('avcC', edit(avcC, '676400', head), [1280, 720], 'an SPS of another priority');
  for (const [name, find, first] of [['VPS', '40010c', 0x40], ['SPS', '420101', 0x42], ['PPS', '4401c0', 0x44]]) {
    both('hvcC', edit(hvcC, find, first, 0), null, name + ' without a temporal ID');
    both('hvcC', edit(hvcC, find, first, 9), null, name + ' of another layer');
    both('hvcC', edit(hvcC, find, first | 1, 1), null, name + ' of a far layer');
    if (name !== 'PPS') both('hvcC', edit(hvcC, find, first, 2), null, name + ' of a sub-layer');
  }
  for (const codec of ['avc3', 'hev1']) check(mp4({video:{codec}}), 'mp4', [1920, 1080], codec + ', whose stream may hold more of them');
});

test('MKV: a file that ends before its segment or cluster does gives no size', () => {
  const cut = (file, by) => file.subarray(0, file.length - by), open = {cluster:mkvCluster(4096, UNKNOWN)};
  for (const [name, options] of Object.entries({'closed':{}, 'an open segment':{unknown:true}})) {
    check(cut(mkv(options), 100), 'mkv', null, name);
    check(cut(mkv(options), 1), 'mkv', null, name + ', one byte short');
    check(mkv(options), 'mkv', [1920, 1080], name + ', whole');
    assert.equal(read(cut(mkv(options), 100), 'mkv', {blind:true}).size, null, name + ', known from its end');
    // Longer than the read.
    check(cut(mkv({...options, media:300000}), 100), 'mkv', null, name + ', long');
    check(mkv({...options, media:300000}), 'mkv', [1920, 1080], name + ', long and whole');
    assert.deepEqual(read(cut(mkv({...options, media:300000}), 100), 'mkv', {blind:true}).size, [1920, 1080], name + ', of unknown length');
  }
  check(mkv({...open, unknown:true}), 'mkv', [1920, 1080], 'nothing states a length');
  check(cut(mkv({unknown:true, end:[mkvCluster(5000)]}), 5002), 'mkv', null, 'a later cluster cut in its header');
  // The larger second read knows it too.
  const long = read(cut(mkv({before:[group('ec', Buffer.alloc(90000))], media:3000000}), 100), 'mkv');
  assert.deepEqual([long.size, long.requests, long.status], [null, ['head', 'head'], 'tamam']);
  // Through the relay, from the length its range states.
  for (const media of [4096, 300000]) for (const by of [0, 100]) for (const stated of [true, false]) {
    const file = Buffer.from(cut(mkv({media}), by)), s = launch({files:{'1.mkv':file}}), listing = s.film(1, undefined, {container_extension:'mkv'});
    if (!stated) file.noRange = true;
    prepare(s, listing);
    s.settle();
    assert.deepEqual(s.labels([listing]), [by && stated ? unknown : '1080p'], `relay, ${media}, ${by} short, ${stated}`);
    assert.deepEqual(s.log, ['open 1.mkv', 'relay 1.mkv 0-65535']);
  }
});

test('a file in another container than its listing names labels nothing', () => {
  const files = {mp4:mp4(), mkv:mkv()}, family = {mp4:'mp4', m4v:'mp4', mov:'mp4', mkv:'mkv', webm:'mkv', avi:'', ts:''};
  for (const relay of [false, {}]) for (const [ext, own] of Object.entries(family)) for (const [container, file] of Object.entries(files)) {
    const name = `${ext} with ${container}, ${relay ? 'relay' : 'direct'}`, s = launch({relay, files:{['1.' + ext]:file}}), listing = s.film(1, undefined, {container_extension:ext});
    let tracks;
    if (relay) s.A.warmVod(s.A.streamUrl('movie', 1, ext), 0, res => { tracks = res; }, s.A.scanOrigin('movie', listing, listing));
    else s.A.probe(s.A.streamUrl('movie', 1, ext), ext, res => { tracks = res; }, null, s.A.scanOrigin('movie', listing, listing));
    s.settle();
    assert.deepEqual([tracks.status, tracks.container, tracks.audio.length, tracks.subs.length], ['tamam', container, 1, 1], name + ': the tracks are read as before');
    assert.deepEqual(s.labels([listing]), [own === container ? '1080p' : unknown], name);
    for (const other of Object.keys(family)) if (other !== ext) assert.deepEqual(s.labels([s.film(1, undefined, {container_extension:other})]), [unknown], name + ', listed as ' + other);
  }
  // An episode, and a file that has changed since.
  const s = launch({relay:false, files:{'501.mkv':mp4(), '1.mp4':mp4()}});
  s.A.probe(s.A.streamUrl('series', 501, 'mkv'), 'mkv', () => {}, null, s.A.scanOrigin('series', s.show(50), {id:501, ext:'mkv'}));
  scan(s, s.film(1));
  s.settle();
  assert.deepEqual([s.labels([s.show(50)], 'series'), s.labels([s.film(1)])], [[unknown], ['1080p']]);
  const next = launch({relay:false, files:{'1.mp4':mp4()}});
  scan(next, next.film(1));
  next.settle();
  forgetTracks(next);
  next.files['1.mp4'] = mkv();
  scan(next, next.film(1));
  next.settle();
  assert.deepEqual(next.labels([next.film(1)]), [unknown], 'the newer file');
});

test('MP4: a second index the first read shows gives no size', () => {
  const file = mp4(), moov = file.subarray(16, 16 + file.readUInt32BE(16)), front = file.subarray(0, 16 + moov.length), free = length => box('free', Buffer.alloc(length));
  for (const [name, parts] of Object.entries({
    'after the media':[file, moov], 'right after it':[mp4({between:[moov]})], 'after padding':[mp4({between:[free(10), free(0), moov]})], 'another size':[file, mp4({video:{width:1280, height:720}}).subarray(16)],
    'only its header':[file, moov.subarray(0, 8)], 'a fragment':[file, box('moof', Buffer.alloc(16))], 'a damaged box after it':[file, u32(4), Buffer.from('free'), moov], 'too much padding to tell':[mp4({between:Array(200).fill(free(0))})]
  })) check(Buffer.concat(parts), 'mp4', null, name);
  check(mp4({between:[free(10), free(0)]}), 'mp4', [1920, 1080], 'padding');
  check(mp4({front:false, more:[free(9)]}), 'mp4', [1920, 1080], 'nothing after it');
  check(Buffer.concat([front, box('mdat', moov, Buffer.alloc(4096))]), 'mp4', [1920, 1080], 'an index inside the media');
  check(Buffer.concat([front, box('mdat', Buffer.alloc(100000)), moov]), 'mp4', [1920, 1080], 'one the first read does not show');
  // Wherever the read cuts the next header, with a 64-bit length too.
  for (let at = 65536 - 20; at < 65536 + 4; at++) {
    for (const long of [false, true]) assert.deepEqual(read(mp4({between:[free(at - front.length - 8)], media:100000, long}), 'mp4').size, [1920, 1080], 'cut at ' + at);
  }
});

test('MP4: a header dense with small boxes is given up on early, and its tracks still count', () => {
  const free = count => Buffer.concat(Array(count).fill(box('free')));
  check(mp4({more:[free(500)]}), 'mp4', [1920, 1080], 'some padding');
  const {size:found, ...rest} = read(mp4({video:[videoTrack(), ...Array(300).fill(box('trak', free(16), box('mdia', free(16), full('hdlr', u32(0), Buffer.from('meta'), Buffer.alloc(13)))))]}), 'mp4');
  assert.equal(found, null);
  assert.deepEqual([rest.status, rest.audio, rest.subs], ['tamam', ['eng'], ['hin']]);
});

test('MP4: a trailing index is read once, as before', () => {
  const {size, requests} = read(mp4({front:false, media:200000}), 'mp4');
  assert.deepEqual(size, [1920, 1080]);
  assert.equal(requests.length, 3, 'the head, one header and the index');
});

test('MKV: one plain video track inside a complete track list gives its size', () => {
  for (const [name, options] of Object.entries({
    avc:{}, hevc:{video:{codec:'V_MPEGH/ISO/HEVC', width:3840, height:1606}}, av1:{video:{codec:'V_AV1'}}, 'a live segment':{unknown:true},
    'the same display size':{video:{picture:[value('54b0', 1920), value('54ba', 1080), value('54b2', 0)]}}, 'no crop':{video:{picture:[value('54aa', 0), value('54bb', 0)]}},
    'interlaced':{video:{picture:[value('9a', 1)]}}, 'enabled and default':{video:{fields:[value('b9', 1), value('88', 1)]}}, 'padding':{before:[group('ec', Buffer.alloc(400))]}
  })) check(mkv(options), 'mkv', [options.video && options.video.width || 1920, options.video && options.video.height || 1080], name);
});

test('MKV: anything else gives no size and leaves tracks, status and reads alone', () => {
  const picture = (...parts) => ({video:{picture:parts}}), entry = (...parts) => ({video:{fields:parts}});
  for (const [name, options] of Object.entries({
    'no video':{video:[]}, 'two video tracks':{video:[mkvVideo(), mkvVideo()]}, 'cover art as a track':{video:{codec:'V_MJPEG'}}, 'a VFW codec':{video:{codec:'V_MS/VFW/FOURCC'}},
    'a complex track':{video:[mkvVideo(), mkvPlain(9, 3, 'X', 'und')]}, 'no width':{video:{width:null}}, 'no height':{video:{height:null}}, 'two video elements':{video:{pictures:2}}, 'none':{video:{pictures:0}},
    'two widths':picture(value('b0', 1280)), 'two heights':picture(value('ba', 1080)), 'cropped':picture(value('54aa', 140)), 'anamorphic':picture(value('54b0', 2560)), 'another display height':picture(value('54ba', 800)),
    'an aspect ratio only':picture(value('54b0', 16), value('54ba', 9), value('54b2', 3)), 'unknown display units':picture(value('54b2', 4)), 'two display widths':picture(value('54b0', 1920), value('54b0', 1920)),
    'stereoscopic':picture(value('53b8', 1)), 'rotated':picture(group('7670', value('7671', 0))), 'disabled':entry(value('b9', 0)), 'two types':entry(value('83', 1)), 'two codecs':entry(group('86', Buffer.from('V_AV1'))),
    'combined planes':entry(group('e2')), 'encoded':entry(group('6d80', value('5031', 0))), 'no cluster':{cluster:false},
    'an oversized field':picture(group('54b0', Buffer.alloc(9)))
  })) check(mkv(options), 'mkv', null, name);
  // Fields running past their parent, which the track walk clamps.
  const loose = parts => mkv({video:{pictures:0, fields:[Buffer.concat(parts)]}});
  check(loose([Buffer.from('e089', 'hex'), value('b0', 1920), value('ba', 1080)]), 'mkv', null, 'a video element longer than its track');
  check(mkv({video:{pictures:0, fields:[Buffer.from('e0', 'hex'), UNKNOWN, value('b0', 1920), value('ba', 1080)]}}), 'mkv', null, 'a video element of unknown length');
});

test('MKV: track entries that contradict each other or themselves give no size', () => {
  const audio = (...parts) => group('ae', ...parts), sound = [value('83', 2), group('86', Buffer.from('A_AAC'))], picture = group('e0', value('b0', 1280), value('ba', 720));
  const codec = text => ({video:{codec:text}}), named = (...bytes) => codec(Buffer.concat([Buffer.from('V_VP9'), Buffer.from(bytes)]));
  for (const [name, options] of Object.entries({
    'two tracks of one number':{video:[mkvVideo(), mkvPlain(1, 2, 'A_AAC', 'eng')]}, 'a number twice':{video:{fields:[value('d7', 1)]}}, 'number zero':{video:[mkvVideo(), mkvPlain(0, 2, 'A_AAC', 'eng')]},
    'no number':{video:[mkvVideo(), audio(...sound)]}, 'a sound track with a picture':{video:[mkvVideo(), audio(value('d7', 9), ...sound, picture)]}, 'a subtitle track with a picture':{video:[mkvVideo(), group('ae', value('d7', 9), value('83', 17), group('86', Buffer.from('S_TEXT/UTF8')), picture)]},
    'a sound track in a video codec':{video:[mkvVideo(), mkvPlain(9, 2, 'V_VP9', 'eng')]}, 'a video track with sound':{video:{fields:[group('e1', value('9f', 2))]}}, 'an unknown type':{video:[mkvVideo(), mkvPlain(9, 77, 'A_AAC', 'eng')]},
    'no type':{video:[mkvVideo(), audio(value('d7', 9), group('86', Buffer.from('A_AAC')))]}, 'no codec':{video:[mkvVideo(), audio(value('d7', 9), value('83', 2))]},
    'a codec with junk after its end':named(0, 0x6a, 0x75), 'a sound codec with junk after its end':{video:[mkvVideo(), mkvPlain(9, 2, 'A_AAC\0junk', 'eng')]}, 'a codec with control characters':named(7), 'an endless codec':codec('V_VP9' + '\0'.repeat(300))
  })) assert.equal(read(mkv(options), 'mkv').size, null, name);
  assert.deepEqual(read(mkv(named(0, 0)), 'mkv').size, [1920, 1080], 'a codec padded with zeros');
});

test('MKV: the first cluster must fit its segment, and no other track list may follow it', () => {
  const list = group('1654ae6b', mkvVideo({width:1280, height:720})), cues = group('1c53bb6b', Buffer.alloc(200)), tags = group('1254c367', Buffer.alloc(90000));
  for (const [name, options, expected] of [
    ['a cluster past the segment', {cluster:mkvCluster(64, size(5000))}, null], ['one byte past it', {cluster:mkvCluster(64, size(70))}, null], ['a cluster of invalid length', {cluster:Buffer.from('1f43b67500', 'hex')}, null],
    ['a cut cluster header', {cluster:Buffer.from('1f43b675', 'hex')}, null], ['tracks after it', {end:[list]}, null], ['tracks only after a cluster', {before:[mkvCluster()]}, null], ['tracks after cues', {end:[cues, mkvCluster(), list]}, null],
    ['tracks in an open cluster', {cluster:mkvCluster(64, UNKNOWN), end:[list]}, null], ['tracks after it, cut by the read', {cluster:mkvCluster(65000), end:[group('1654ae6b', mkvVideo(), group('ec', Buffer.alloc(9000)))]}, null],
    ['a second segment inside', {end:[group('18538067', Buffer.alloc(20))]}, null], ['junk after it', {end:[Buffer.alloc(20)]}, null],
    ['cues and more clusters', {end:[cues, mkvCluster(), mkvCluster()]}, [1920, 1080]], ['an open cluster', {cluster:mkvCluster(64, UNKNOWN), end:[value('a3', 1), mkvCluster(64, UNKNOWN), cues]}, [1920, 1080]],
    ['a cluster the read cuts', {media:300000}, [1920, 1080]], ['later clusters the read cuts', {end:[mkvCluster(30000), mkvCluster(90000), cues]}, [1920, 1080]], ['tags the read cuts', {end:[tags]}, [1920, 1080]]
  ]) for (const unknown of [false, true]) {
    if (unknown && /past/.test(name)) continue;
    // The app keeps the first 64 KB of a longer reply.
    assert.deepEqual(read(mkv({...options, unknown}), 'mkv').size, expected, name + (unknown ? ', open segment' : ''));
  }
  // Wherever the read ends inside later elements, their cut header included.
  const base = mkv().length;
  for (let media = 65536 - base + 4096 - 24; media < 65536 - base + 4096 + 24; media++) {
    assert.deepEqual(read(mkv({media, end:[mkvCluster(5000)]}), 'mkv').size, [1920, 1080], 'media ' + media);
  }
});

test('MKV: the index of the segment must point to the track list that was read', () => {
  const id = {tracks:'1654ae6b', cues:'1c53bb6b', info:'1549a966'};
  const seek = (name, at) => group('4dbb', group('53ab', Buffer.from(id[name], 'hex')), group('53ac', u32(at)));
  // make: the elements to place, given where the track list is in the segment.
  const place = make => {
    const build = at => mkv(make(at)), whole = build(0), start = whole.indexOf(Buffer.from('18538067', 'hex')) + 12;
    const list = mkv({media:0}), entries = list.subarray(list.indexOf(Buffer.from(id.tracks, 'hex')), list.indexOf(Buffer.from('1f43b675', 'hex')));
    return build(whole.indexOf(entries) - start);
  };
  const head = (...seeks) => group('114d9b74', ...seeks);
  for (const [name, make, expected] of [
    ['the list itself', at => ({before:[head(seek('info', 0), seek('tracks', at), seek('cues', 9000000))]}), true], ['named twice', at => ({before:[head(seek('tracks', at), seek('tracks', at))]}), true],
    ['an index without it', () => ({before:[head(seek('cues', 9000000))]}), true], ['an index after the media', at => ({end:[head(seek('tracks', at))]}), true],
    ['another list past the read', () => ({before:[head(seek('tracks', 9000000))]}), false], ['both', at => ({before:[head(seek('tracks', at), seek('tracks', 9000000))]}), false],
    ['both in two indexes', at => ({before:[head(seek('tracks', at))], after:[head(seek('tracks', 9000000))]}), false], ['one byte off', at => ({before:[head(seek('tracks', at + 1))]}), false],
    ['another list, named after the media', () => ({end:[head(seek('tracks', 9000000))]}), false], ['no place', () => ({before:[head(group('4dbb', group('53ab', Buffer.from(id.tracks, 'hex'))))]}), false],
    ['two places', at => ({before:[head(group('4dbb', group('53ab', Buffer.from(id.tracks, 'hex')), group('53ac', u32(at)), group('53ac', u32(9000000))))]}), false]
  ]) for (const unknown of [false, true]) check(place(at => ({...make(at), unknown})), 'mkv', expected ? [1920, 1080] : null, name + (unknown ? ', open segment' : ''));
});

test('MKV: dense padding is given up on early, whichever level holds it', () => {
  const dense = count => Buffer.alloc(count * 2, Buffer.from('ec80', 'hex'));
  check(mkv({before:[dense(1000)]}), 'mkv', [1920, 1080], 'some padding');
  check(mkv({video:{fields:[dense(1000)]}}), 'mkv', [1920, 1080], 'some padding in a track');
  for (const [name, options] of Object.entries({'before tracks':{before:[dense(20000)]}, 'in a track':{video:{fields:[dense(20000)]}}, 'in the picture':{video:{picture:[dense(20000)]}}, 'between tracks':{video:[mkvVideo(), dense(20000)]}})) {
    check(mkv(options), 'mkv', null, name);
  }
  const whole = mkv(), header = whole.indexOf(Buffer.from('18538067', 'hex'));
  assert.equal(read(Buffer.concat([whole.subarray(0, header), dense(20000), whole.subarray(header)]), 'mkv').size, null, 'before the segment');
});

test('MKV: two track lists, or one cut short by the read, give no size', () => {
  const twice = mkv({after:[group('1654ae6b', mkvVideo({width:1280, height:720}))]});
  assert.equal(read(twice, 'mkv').size, null);
  const whole = mkv({media:0}), at = whole.indexOf(Buffer.from('1f43b675', 'hex'));
  for (let end = whole.indexOf(Buffer.from('1654ae6b', 'hex')) + 4; end <= at; end++) assert.equal(read(whole.subarray(0, end), 'mkv').size, null, 'cut at ' + end);
  assert.deepEqual(read(whole, 'mkv').size, [1920, 1080]);
  // A long header is read again with the larger window, as before.
  const long = read(mkv({before:[group('ec', Buffer.alloc(90000))]}), 'mkv');
  assert.deepEqual([long.size, long.requests], [[1920, 1080], ['head', 'head']]);
});

test('MP4: a header cut anywhere gives no size, whatever the track scan makes of it', () => {
  const whole = mp4(), moov = whole.indexOf(Buffer.from('moov')) - 4;
  const at = whole.indexOf('trak') - 4, track = whole.subarray(at, at + whole.readUInt32BE(at));
  assert.deepEqual(read(whole, 'mp4').size, [1920, 1080]);
  // Damage every length field inside the video track in turn.
  for (let i = 0; i + 8 <= track.length; i++) {
    if (!/^(?:tkhd|mdia|hdlr|minf|stbl|stsd|avc1|avcC|stsz)$/.test(track.toString('latin1', i + 4, i + 8))) continue;
    for (const change of [-1, 1, 4096]) {
      const bad = Buffer.from(whole);
      bad.writeUInt32BE(Math.max(0, track.readUInt32BE(i) + change), at + i);
      assert.equal(read(bad, 'mp4').size, null, track.toString('latin1', i + 4, i + 8) + ' ' + change);
    }
  }
  assert.ok(moov > 0);
});
