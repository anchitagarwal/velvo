#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline seek preview timing with the real scrub.js and a real <video> in
// headless Chrome, up to Chrome's report of the target frame, not just `seeked`. ffmpeg makes a
// clip whose frames carry their own number, checked against the mediaTime that
// requestVideoFrameCallback reports. A target frame that is never reported is
// "unknown". A report is not proof of a picture on a display. Keys are simulated
// calls, not remote events. This is desktop Chrome, never a TV measurement. Everything is deleted at the end.
// Usage: node tests/scrub-frames.cjs [--runs 5] [--candidates held80,seeked] [--ref HEAD]
// Needs ffmpeg with libx264 and Google Chrome (or CHROME=<path>).
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {spawn, execFileSync} = require('node:child_process');
const {source, candidate} = require('./scrub-fixture.cjs');

const FPS = 24, BITS = 15, SECONDS = 1200, READY_MS = 30000, TRIAL_MS = 30000;
const arg = (name, fallback) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : fallback; };
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// `hold` is ms of key repeat (0 is an 80 ms tap); `then` runs `gap` ms later.
const SCENARIOS = {
  'tap':{hold:0},
  'hold FF 3 s':{hold:3000},
  'hold RW 3 s':{hold:3000, code:37},
  'FF 3 s, then RW 1.2 s':{hold:3000, then:'reverse', gap:0},
  'hold FF, tap after 120 ms':{hold:3000, then:'tap', gap:120},
  'hold FF, OK after 120 ms':{hold:3000, then:'finish', gap:120},
  'hold FF, Back after 120 ms':{hold:3000, then:'cancel', gap:120}
};

function makeClip(file) {
  // Keyframes are ten seconds apart and trials start 8 s after one, so most
  // seeks decode about 200 frames to reach their target.
  const boxes = Array.from({length:BITS}, (_, bit) =>
    `drawbox=x=${bit * 40}:y=0:w=40:h=40:color=white:t=fill:enable='mod(floor(n/${2 ** bit}),2)'`);
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=black:s=1280x720:r=${FPS}:d=${SECONDS}`,
    '-vf', ['drawbox=y=80:w=1280:h=640:color=gray:t=fill', 'noise=alls=12:allf=t', ...boxes].join(','),
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30', '-pix_fmt', 'yuv420p', '-g', String(FPS * 10), '-sc_threshold', '0',
    '-movflags', '+faststart', file], {stdio:['ignore', 'ignore', 'inherit']});
}

// Runs in the page. Times are ms on the page clock.
async function trial(code, {hold, code:key = 39, then, gap}, {BITS}) {
  const video = document.querySelector('video'), panel = document.querySelector('#panel');
  const proto = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
  const sleepUntil = at => new Promise(done => setTimeout(done, Math.max(0, at - performance.now())));
  const once = name => new Promise(done => video.addEventListener(name, done, {once:true}));
  const canvas = document.createElement('canvas'), draw = canvas.getContext('2d', {willReadFrequently:true});
  canvas.width = BITS; canvas.height = 1;
  const seeks = [], frames = [], App = {fmtTime:String};
  delete video.currentTime;
  video.pause();
  const home = once('seeked');
  video.currentTime = 608.02;
  await home;
  await video.play();                                   // a viewer seeks during playback
  await sleepUntil(performance.now() + 400);
  new Function('App', code)(App);
  Object.defineProperty(video, 'currentTime', {configurable:true, get() { return proto.get.call(video); }, set(to) {
    let covered = false;                               // buffered as the seek is sent
    for (let i = 0; i < video.buffered.length; i++) if (video.buffered.start(i) <= to && to < video.buffered.end(i)) covered = true;
    seeks.push({at:performance.now(), to, covered, replaces:video.seeking, seeked:null});
    proto.set.call(video, to);
  }});
  const scrub = App.createScrubber(video, panel, () => {});
  const onseeked = () => {
    const seek = seeks[seeks.length - 1];
    if (seek && seek.seeked === null) seek.seeked = performance.now();
    scrub.ready();
  };
  video.addEventListener('seeked', onseeked);
  let watch = video.requestVideoFrameCallback(function seen(now, meta) {
    const at = performance.now();                       // before the pixel check
    draw.drawImage(video, 0, 0, BITS * 40, 40, 0, 0, BITS, 1);
    const pixels = draw.getImageData(0, 0, BITS, 1).data;
    let number = 0;
    for (let bit = 0; bit < BITS; bit++) if (pixels[bit * 4] > 127) number += 2 ** bit;
    frames.push({at, mediaTime:meta.mediaTime, number});
    watch = video.requestVideoFrameCallback(seen);
  });

  const direction = code => code === 39 ? 1 : -1;
  const press = async (code, ms) => {
    const start = performance.now();
    scrub.step(direction(code), code);
    for (let t = 500; t <= ms; t += 100) { await sleepUntil(start + t); scrub.step(direction(code), code); }
    await sleepUntil(start + (ms || 80));
    if (then !== 'reverse' || code !== key) scrub.release(code);
    return performance.now();
  };
  const pressed = performance.now(), origin = proto.get.call(video);
  let last = await press(key, hold), wanted;
  if (then) {
    await sleepUntil(last + gap);
    if (then === 'tap') last = await press(key, 0);
    else if (then === 'reverse') { scrub.release(key); last = await press(key === 39 ? 37 : 39, 1200); }
    else { last = performance.now(); wanted = then === 'cancel' ? scrub.origin() : scrub.destination(); scrub[then](); }
  }
  if (wanted === undefined) wanted = scrub.destination();
  await sleepUntil(performance.now() + 1500);
  scrub.reset();
  video.cancelVideoFrameCallback(watch);
  video.removeEventListener('seeked', onseeked);
  return {pressed, last, origin, wanted, cancelled:then === 'cancel', seeks, frames};
}

// Turns one trial's record into timings; null is unknown. The final timings
// exist only if the last request was for the place the viewer should end on,
// so an earlier preview never stands in for a destination nobody asked for.
function analyze({pressed, last, origin, wanted, cancelled, seeks, frames}, fps = FPS) {
  // Only a frame after its own seek, within one frame of the target, whose
  // number agrees with mediaTime. Previews are ten seconds or more apart.
  const checked = frames.filter(f => f.number === Math.round(f.mediaTime * fps));
  const timing = (index, from) => {
    const seek = seeks[index], since = at => at === null || at === undefined ? null : at - from;
    if (!seek) return {seek:null, seeked:null, frame:null};
    const until = index + 1 < seeks.length ? seeks[index + 1].at : Infinity;
    const hit = checked.find(f => f.at >= seek.at && f.at < until && Math.abs(f.mediaTime - seek.to) <= 1 / fps + 0.001);
    return {seek:since(seek.at), seeked:since(seek.seeked), frame:since(hit && hit.at)};
  };
  const final = seeks.length - 1, near = (a, b) => Math.abs(a - b) <= 0.1;
  const onTarget = final >= 0 && near(seeks[final].to, wanted) && (!cancelled || near(wanted, origin));
  return {seeks:seeks.length, replaced:seeks.filter(s => s.replaces).length, covered:seeks.filter(s => s.covered).length,
    badNumbers:frames.length - checked.length, onTarget, first:timing(0, pressed), final:timing(onTarget ? final : -1, last)};
}

// DevTools over a private pipe, so no port is opened.
function openChrome(profile) {
  const child = spawn(CHROME, ['--headless=new', '--remote-debugging-pipe', '--user-data-dir=' + profile, '--no-first-run',
    '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions',
    '--disable-default-apps', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--allow-file-access-from-files',
    '--host-resolver-rules=MAP * ~NOTFOUND', '--window-size=1280,720', 'about:blank'], {stdio:['ignore', 'ignore', 'ignore', 'pipe', 'pipe']});
  const waiting = new Map();
  let id = 0, text = '', gone = null;
  const fail = error => { gone = error; waiting.forEach(({reject}) => reject(error)); waiting.clear(); };
  const closed = new Promise(done => child.on('close', done));
  child.on('error', fail);
  child.on('exit', () => fail(new Error('Chrome exited')));
  child.stdio[3].on('error', fail);
  child.stdio[4].setEncoding('utf8').on('data', data => {
    const parts = (text += data).split('\0');
    text = parts.pop();
    for (const part of parts) {
      const message = JSON.parse(part), call = waiting.get(message.id);
      if (!call) continue;
      waiting.delete(message.id);
      if (message.error) call.reject(new Error(message.error.message)); else call.resolve(message.result);
    }
  });
  return {
    send(method, params = {}, sessionId) {
      return new Promise((resolve, reject) => {
        if (gone) return reject(gone);
        waiting.set(++id, {resolve, reject});
        child.stdio[3].write(JSON.stringify({id, method, params, sessionId}) + '\0');
      });
    },
    kill() { child.kill('SIGKILL'); },
    async close() {
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      this.send('Browser.close').catch(() => {});
      await closed;
      clearTimeout(timer);
    }
  };
}

// Rejects after ms, so a page that never gets ready cannot hang the run.
function within(ms, what, promise) {
  let timer;
  return Promise.race([promise, new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(what + ' took over ' + ms / 1000 + ' s')), ms);
  })]).finally(() => clearTimeout(timer));
}

// Opens the page in a blank tab and probes until this very document has a
// playable clip. A probe can only lose its context while the blank document is
// being replaced, so that error alone is retried. The caller sets the limit.
const REPLACED = /context was destroyed|cannot find (default execution )?context|target navigated/i;
async function openPage(chrome, url) {
  const {targetId} = await chrome.send('Target.createTarget', {url:'about:blank'});
  const {sessionId} = await chrome.send('Target.attachToTarget', {targetId, flatten:true});
  const {errorText} = await chrome.send('Page.navigate', {url}, sessionId);
  if (errorText) throw new Error('The page did not open: ' + errorText);
  const evaluate = async expression => {
    const {result, exceptionDetails} = await chrome.send('Runtime.evaluate', {expression, awaitPromise:true, returnByValue:true}, sessionId);
    if (exceptionDetails) throw new Error((exceptionDetails.exception || {}).description || exceptionDetails.text);
    return result.value;
  };
  const probe = `(() => { const v = document.URL === ${JSON.stringify(url)} && document.querySelector('video');
    return !v ? 'waiting' : v.error ? 'refused' : v.readyState >= 3 ? 'ready' : 'waiting'; })()`;
  for (;;) {
    const state = await evaluate(probe).catch(error => { if (REPLACED.test(error.message)) return 'waiting'; throw error; });
    if (state === 'ready') return evaluate;
    if (state === 'refused') throw new Error('Chrome refused the clip');
    await new Promise(done => setTimeout(done, 50));
  }
}

const median = sorted => (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
const spread = values => {
  const known = values.filter(x => x !== null).sort((a, b) => a - b);
  if (!known.length) return 'unknown';
  const text = Math.round(median(known)) + ' [' + Math.round(known[0]) + '–' + Math.round(known[known.length - 1]) + ']';
  return known.length === values.length ? text : text + ', ' + (values.length - known.length) + ' unknown';
};

async function main() {
  const runs = Number(arg('--runs', 5)), names = arg('--candidates', 'held80,seeked').split(',').filter(Boolean);
  const variants = {baseline:source(arg('--ref', 'HEAD')), 'working copy':source()};
  if (variants.baseline === variants['working copy']) delete variants['working copy'];
  names.forEach(name => { variants[name] = candidate(name); });
  if (!fs.existsSync(CHROME)) throw new Error('Chrome not found. Set CHROME=<path>.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velvo-frames-'));
  let chrome = null;
  process.on('SIGINT', () => { if (chrome) chrome.kill(); });   // the finally below still cleans up
  const clean = () => fs.rmSync(dir, {recursive:true, force:true, maxRetries:5, retryDelay:200});
  try {
    const clip = path.join(dir, 'clip.mp4'), page = path.join(dir, 'page.html');
    makeClip(clip);
    fs.writeFileSync(page, '<!doctype html><video src="clip.mp4" muted preload="auto" width="1280"></video>' +
      '<div id="panel"><span class="frame-time"></span><span class="destination"></span></div>');
    chrome = openChrome(path.join(dir, 'profile'));
    const evaluate = await within(READY_MS, 'Opening the clip in Chrome', openPage(chrome, pathToFileURL(page).href));
    const results = {};
    for (let run = 0; run < runs; run++) {
      for (const [name, scenario] of Object.entries(SCENARIOS)) {
        // Rotate the order, so no variant always runs first.
        const order = Object.keys(variants);
        order.push(...order.splice(0, run % order.length));
        for (const variant of order) {
          const result = await within(TRIAL_MS, name + ' | ' + variant,
            evaluate(`(${trial})(${JSON.stringify(variants[variant])}, ${JSON.stringify(scenario)}, ${JSON.stringify({BITS})})`));
          (results[name + ' | ' + variant] = results[name + ' | ' + variant] || []).push(analyze(result));
        }
      }
    }
    const rows = {}, all = Object.values(results).flat();
    Object.keys(SCENARIOS).forEach(name => Object.keys(variants).forEach(variant => {
      const list = results[name + ' | ' + variant], pick = (part, key) => spread(list.map(r => r[part][key]));
      rows[name + ' | ' + variant] = {'first seek':pick('first', 'seek'), 'first seeked':pick('first', 'seeked'), 'first frame':pick('first', 'frame'),
        'final seek':pick('final', 'seek'), 'final seeked':pick('final', 'seeked'), 'final frame':pick('final', 'frame'),
        seeks:[...new Set(list.map(r => r.seeks))].join('/'), replaced:[...new Set(list.map(r => r.replaced))].join('/'),
        'buffered at seek':list.reduce((sum, r) => sum + r.covered, 0) + ' of ' + list.reduce((sum, r) => sum + r.seeks, 0)};
    }));
    console.log('Desktop Chrome, ms, median [range] of ' + runs + '. First from the press, final from the last release, OK or Back.');
    console.table(rows);
    console.log('Trials ' + all.length + ', final target never requested ' + all.filter(r => !r.onTarget).length +
      ', frames whose number disagreed with mediaTime ' + all.reduce((sum, r) => sum + r.badNumbers, 0) + '.');
  } finally {
    if (chrome) await chrome.close();
    clean();
  }
}

module.exports = {analyze, spread, openPage};
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
