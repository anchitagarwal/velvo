// Synthetic downloads for the picker tests, shaped like the results measured
// for one long film: a good file and its copy with identical timing at 25 fps
// speed, one of them far off, a file whose scenes moved, one that drifts, a
// partial one. Nothing here comes from a real subtitle.
const {script, render, ms} = require('./subtitle-sync-fixture.cjs');

const FILM = 10263, PAL = 24000 / 25025;
const LINES = script(1);
const map = (cues, fn) => cues.map(c => ({start:ms(fn(c.start)), end:ms(fn(c.end))}));
const move = (cues, by) => map(cues, t => t + by).filter(c => c.start >= 0);
// Captions timed for a faster copy, which rate PAL brings back.
const fast = (cues, by = 0) => map(cues, t => (t + by) / PAL).filter(c => c.start >= 0);
const references = (count = 4) => [11, 12, 13, 14].slice(0, count).map((seed, i) => render(LINES, seed, {jitter:0.08 + i * 0.03}));

const good = render(LINES, 21, {jitter:0.05, merge:0.03, split:0.02, drop:0.01});
const fair = render(LINES, 22, {jitter:0.17, merge:0.2, split:0.1, drop:0.16});
const scenes = map(LINES, t => t + (t < 3000 ? 0 : t < 6500 ? 4 : -3));
const drifting = map(LINES, t => t + 0.2 + 1.6 * t / FILM);
const partial = LINES.filter(c => c.end <= 6336);
const unrelated = script(900);

const time = s => { const n = Math.round(s * 1000), pad = (v, w = 2) => String(v).padStart(w, '0');
  return pad(Math.floor(n / 3600000)) + ':' + pad(Math.floor(n / 60000) % 60) + ':' + pad(Math.floor(n / 1000) % 60) + ',' + pad(n % 1000, 3); };
const srt = (cues, name = 'line') => cues.map((c, i) => `${i + 1}\n${time(c.start)} --> ${time(c.end)}\n${name} ${i}`).join('\n\n');

module.exports = {FILM, PAL, LINES, references, move, fast, good, fair, scenes, drifting, partial, unrelated, srt, render, script};

// ---- the real player, provider and picker against a synthetic service

const {Node, loadApp} = require('./fake-dom.cjs');
const SCRIPTS = ['i18n', 'subtitle-overlay', 'external-subtitles', 'mkv-subtitles', 'scrub', 'subtitle-sync', 'subtitle-timing', 'subtitle-picker', 'vod-relay', 'player', 'discovery'];
const ACCOUNT = Object.freeze({type:'xtream', base:'fixture-provider', user:'fixture-user', pass:'fixture-password'});
const RELAY = 'http://127.0.0.1:5/' + 'a'.repeat(48);
for (const name of ['load', 'removeAttribute', 'play', 'pause']) if (!Node.prototype[name]) Node.prototype[name] = function () {};

// files: {id, cues or text, release, downloads, sdh, attributes, reply: {status, body}, file: {status}}.
// storage is a Map that survives a relaunch. verdict(cues) replaces the
// matcher by an answer after answerMs. service.log lists every request.
function player({files = [], subs, storage = new Map(), item = {}, probe = {}, relay = null, times = null, prefs = {}, verdict = null, answerMs = 200,
  key = 'fixture-key', duration = FILM, creds = ACCOUNT, queue, quota = {}, before = null, latency = 50} = {}) {
  const clock = {now:1.8e12}, luna = [], media = [];
  const service = {log:[], open:0, most:0, files, quota, auto:true, waiting:[], times};
  let s;
  class XHR {
    open(method, url) { this.url = String(url); }
    setRequestHeader(name, value) { (this.headers || (this.headers = {}))[name] = value; }
    getResponseHeader(name) { return this.answer && this.answer.headers && this.answer.headers[name] || null; }
    overrideMimeType() {}
    send(body) {
      const api = /^https:\/\/api\.opensubtitles\.com\/api\/v1\/(subtitles|download)/.exec(this.url), file = /^https:\/\/dl\.opensubtitles\.com\/(\d+)$/.exec(this.url);
      if (/\/subtitle-times$/.test(this.url)) {
        service.log.push('times');
        this.answer = {status:200, text:JSON.stringify(typeof service.times === 'function' ? service.times() : service.times || {status:'missing'})};
      } else if (api && api[1] === 'subtitles') {
        service.log.push('search');
        this.answer = service.searchReply || {status:200, text:JSON.stringify({data:service.files.map(f => ({attributes:{language:'en', release:f.release || '', download_count:f.downloads || 0, hearing_impaired:!!f.sdh,
          feature_details:item.kind === 'series' ? {parent_imdb_id:1234567, season_number:item.season, episode_number:item.epNum} : {title:'Fixture', year:2020}, files:[{file_id:f.id}], ...f.attributes}}))})};
      } else if (api) {
        const wanted = service.files.find(f => f.id === JSON.parse(body).file_id);
        service.log.push('download ' + wanted.id);
        const body2 = {link:'https://dl.opensubtitles.com/' + wanted.id, ...service.quota};
        if (typeof service.quota.remaining === 'number') body2.remaining = --service.quota.remaining;
        this.answer = wanted.reply ? {status:wanted.reply.status, text:JSON.stringify(wanted.reply.body || {}), headers:wanted.reply.headers} : {status:200, text:JSON.stringify(body2)};
      } else if (file) {
        const wanted = service.files.find(f => f.id === +file[1]);
        service.log.push('file ' + wanted.id);
        this.answer = {status:200, text:wanted.text || srt(wanted.cues || LINES, 'file ' + wanted.id), ...wanted.file};
      } else { media.push(this.url); return; }
      if (api || file) { service.open++; service.most = Math.max(service.most, service.open); }
      this.counted = !!(api || file);
      const answer = () => {
        if (this.done) return;
        this.done = true;
        if (this.counted) service.open--;
        this.status = this.answer.status;
        if (!this.status) { this.onerror(); return; }
        this.responseText = this.answer.text || '';
        this.onload();
      };
      if (service.auto) s.context.setTimeout(answer, latency); else service.waiting.push(answer);
    }
    abort() { if (!this.done) { this.done = true; if (this.counted) service.open--; service.log.push('abort'); } }
  }
  const localStorage = {getItem:k => storage.has(k) ? storage.get(k) : null, setItem:(k, v) => {
    if (service.full && service.full(k, v)) throw new Error('full');
    storage.set(k, v);
  }, removeItem:k => storage.delete(k)};
  s = loadApp({scripts:SCRIPTS, clock, globals:{XMLHttpRequest:XHR, Uint8Array, localStorage}});
  const {A, R, F, body} = s, toasts = [];
  A.creds = creds;
  if (!storage.has('iptv_creds')) A.store.set('iptv_creds', creds);
  Object.assign(A.prefs, {sub:'en', autoEnglishSubtitles:true}, prefs);
  if (key) A.externalSubtitle.saveKey(key);
  const toast = A.toast;
  A.toast = text => { toasts.push(text); toast.call(A, text); };
  const checks = [];
  if (verdict) A.subtitleSync.find = (cues, lists, length, cb) => {
    checks.push(cues);
    const id = s.context.setTimeout(() => cb(verdict(cues, lists)), answerMs);
    return () => { checks.canceled = (checks.canceled || 0) + 1; s.context.clearTimeout(id); };
  };
  A.luna = (uri, params, cb) => { luna.push(uri.split('/').pop()); if (!cb) return; if (o.hold) o.held.push(cb); else cb(null); };
  const built = subs || references().map((samples, i) => ({lang:['tur', 'hin', 'ara', 'fra'][i], type:'altyazı', codec:'tx3g', samples:samples.map((c, n) => ({...c, offset:1000 + n * 20, size:20}))}));
  A.probe = (url, ext, cb) => { if (probe) cb({status:'tamam', container:'mp4', audio:[], subs:built, totalBytes:90000, ...probe}); return () => {}; };
  A.openVodRelay = (url, container, onReady) => { onReady(relay); return () => {}; };
  const full = {kind:'movie', id:1, title:'Fixture', year:'2020', ext:'mp4', ...(item.kind === 'series' ? {seriesId:5, imdbId:'tt1234567', subtitleDetailsImdb:'tt1234567'} : {}), ...item};
  if (before) before(A, full);
  A.screens.before = {render(el) { el.appendChild(A.fc(A.h('div'), 'before-1', () => {})); }};
  R.go('before');
  R.go('player', {item:full, queue});
  const seeks = [], calls = [];
  let video, layer, position = 0;
  function bind() {
    video = body.querySelector('#video'); layer = body.querySelector('.vsub-overlay'); position = 0;
    Object.defineProperty(video, 'currentTime', {get:() => position, set(value) { seeks.push(value); position = value; }});
    video.play = () => { calls.push('play'); video.paused = false; };
    video.pause = () => { calls.push('pause'); video.paused = true; };
    Object.assign(video, {duration, readyState:4, paused:false, mediaId:'m1', audioTracks:[]});
  }
  bind();
  const o = {...s, service, storage, clock, luna, media, toasts, get video() { return video; }, get layer() { return layer; }, seeks, calls, checks, item:full, held:[], hold:false,
    at(value) { position = value; video.dispatch('timeupdate'); },
    // Verified forward motion from a position.
    forward(from = position) { o.at(from); o.at(from + 0.2); o.at(from + 0.5); o.at(from + 1); },
    ready() { video.dispatch('loadedmetadata'); video.dispatch('playing'); s.wait(200); },
    // Plays the title again in the same launch.
    again(played = full) { R.go('player', {item:played}); bind(); o.ready(); },
    node:name => body.descendants().find(n => n.getAttribute('data-key') === name),
    text:name => { const n = o.node(name); return n && n.textContent; },
    get note() { const n = body.querySelector('.pick-note'); return n && n.textContent; },
    get panel() { return body.querySelector('.subtime'); },
    get out() { return body.querySelector('.st-out').textContent; },
    get list() { const n = body.querySelector('.ppop'); return !!n && !n.classList.contains('hidden'); },
    get caption() { return layer.textContent; },
    // Which file is on screen, by the text of its captions.
    get shown() { o.at(5000.1); s.wait(100); for (let t = 5000; t < 5400; t += 0.5) { position = t; s.wait(100); const m = /(.+) \d+$/.exec(layer.textContent.split('\n')[0]); if (m) return m[1]; } return null; },
    key:() => s.key(),
    menu() { if (!o.list) { if (!s.key() || !/^p-/.test(s.key())) s.press('UP'); F.set(o.node('p-sub')); o.node('p-sub').onok(); } },
    ok(name) { const node = o.node(name); if (!node) throw new Error('no ' + name); F.set(node); node.onok(); },
    get downloads() { return service.log.filter(line => /^download/.test(line)).map(line => +line.slice(9)); },
    get searches() { return service.log.filter(line => line === 'search').length; },
    get saved() { const entry = A.externalSubtitle.automatic(full); return entry && entry.id; }
  };
  o.ready();
  return o;
}

Object.assign(module.exports, {RELAY, ACCOUNT, player});
