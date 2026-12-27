/* SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Compares when people speak with when downloaded captions appear, for videos
 * without built-in subtitles to compare with. Three parts:
 *
 *   estimate  one fixed shift from several separate windows of playback, or
 *             a reason to offer none
 *   find      gathers those windows while the video simply plays
 *   fallback  lets find answer for the built-in subtitle comparison, and
 *             drops the answer once anything about playback has changed
 *
 * This is switched off: A.speechSync.proof has to be true throughout and a
 * source installed first, and nothing in the app does either. See
 * docs/speech-sync.md. It never touches the panel, the captions or storage.
 */
(function (A) {
  'use strict';

  var LIMIT = 1200;                 // tenths, the range of the timing panel
  var GRID = 0.1, SEARCH = 1500;    // steps: looks 150 s each way
  var LAGS = 2 * SEARCH + 1, APART = 20;
  var MIN_CUES = 90, MIN_COVER = 0.75;
  var MAX_CUES = 20000, MAX_CUE = 60, MAX_TIME = 43200; // seconds: no line is longer, no film is
  var PLAN = {windows: 8, length: 40, period: 75, tries: 14, wait: 1500, open: 10};
  var LEAST = 0.12, MOST = 0.85;    // share of a window that is speech
  var PEAK = 0.4, MARGIN = 0.12, SUPPORT = 0.2;
  var NEAR = 0.7, AGREE = 0.35, MIN_PAIRS = 16;
  var MIN_SPAN = 400;               // seconds between the first and last window
  var DRIFT = 0.0004;               // a 23.976 to 24 frame conversion is 0.001
  var SLICE_MS = 8, PAUSE_MS = 8;

  function median(list) {
    var sorted = list.slice().sort(function (a, b) { return a - b; }), n = sorted.length;
    return n % 2 ? sorted[n >> 1] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  }
  function range(list) { return Math.max.apply(null, list) - Math.min.apply(null, list); }

  // The share of speech in a window; only a middling share can be compared.
  function speechShare(window) {
    var sum = 0;
    for (var i = 0; i < window.active.length; i++) sum += window.active[i];
    return window.active.length ? sum / window.active.length : 0;
  }
  function usable(window) {
    var share = speechShare(window);
    return share >= LEAST && share <= MOST;
  }

  // These limits also bound the work for a damaged file: cues that span
  // hours would otherwise be painted over each other.
  function validCues(cues) {
    return cues.filter(function (cue) { return isFinite(cue.start) && cue.start >= 0 && cue.end > cue.start && cue.end - cue.start <= MAX_CUE && cue.end <= MAX_TIME; })
      .sort(function (a, b) { return a.start - b.start; });
  }
  // Problems that listening cannot solve, or null.
  function cueProblem(own, duration) {
    if (own.length < MIN_CUES) return 'sparse';
    if (own.length > MAX_CUES) return 'weak';
    // Captions that stop early or start late are another file's, or cut.
    if (duration > 0 && isFinite(duration) && (own[own.length - 1].end < duration * MIN_COVER || own[0].start > duration * (1 - MIN_COVER))) return 'partial';
    return null;
  }

  // Compares captions with windows of {start, step, active}, all in seconds of
  // the video's own clock. step() does a little work; result is then set to
  // {shift} (seconds, caption start minus speech start) or {reason}.
  function comparison(cues, windows, duration) {
    var job = {result: null, detail: {}}, own = validCues(cues), mask = null, sums = null;
    var scores = [], index = 0, lag = 0, current = null;
    // Windows have to be separate evidence: one that shares any time with
    // another adds nothing, and hearing it again must not count twice.
    var heardTo = -Infinity;
    windows = windows.filter(usable).sort(function (a, b) { return a.start - b.start; }).filter(function (window) {
      if (!(window.start >= heardTo)) return false;
      heardTo = window.start + window.active.length * window.step;
      return true;
    });

    function finish(reason, shift) {
      job.result = reason ? {reason: reason} : {shift: shift};
      mask = sums = scores = current = null;
    }

    function begin() {
      var problem = cueProblem(own, duration), i, j;
      if (problem) { finish(problem); return; }
      if (windows.length < 6) { finish('little-speech'); return; }
      var last = 0;
      own.forEach(function (cue) { last = Math.max(last, cue.end); });
      mask = new Uint8Array(Math.ceil(last / GRID) + 1);
      for (i = j = 0; i < own.length; i++) {
        var stop = Math.round(own[i].end / GRID); // sorted, so no cell is painted twice
        for (j = Math.max(j, Math.round(own[i].start / GRID)); j < stop; j++) mask[j] = 1;
      }
      sums = new Uint32Array(mask.length + 1);
      for (i = 0; i < mask.length; i++) sums[i + 1] = sums[i] + mask[i];
    }

    // One window at 0.1 s: its deviations from the mean, and where it starts.
    function prepare(window) {
      var n = Math.floor(window.active.length * window.step / GRID), values = new Float32Array(n), counts = new Uint16Array(n), mean = 0, i;
      for (i = 0; i < window.active.length; i++) {
        var at = Math.floor((i + 0.5) * window.step / GRID);
        if (at < n) { values[at] += window.active[i]; counts[at]++; }
      }
      for (i = 0; i < n; i++) { values[i] /= counts[i] || 1; mean += values[i] / n; }
      var power = 0;
      for (i = 0; i < n; i++) { values[i] -= mean; power += values[i] * values[i]; }
      return {values: values, n: n, power: power, from: Math.round(window.start / GRID), out: new Float32Array(LAGS)};
    }
    function covered(index) { return sums[Math.max(0, Math.min(mask.length, index))]; }

    // How alike speech and captions are at 200 more shifts.
    function correlate() {
      if (!current) { current = prepare(windows[index]); lag = 0; }
      for (var stop = Math.min(LAGS, lag + 200); lag < stop; lag++) {
        var at = current.from + lag - SEARCH, on = covered(at + current.n) - covered(at), sum = 0;
        if (on < current.n * 0.05 || on > current.n * 0.95) continue;
        for (var i = Math.max(0, -at), end = Math.min(current.n, mask.length - at); i < end; i++) if (mask[at + i]) sum += current.values[i];
        current.out[lag] = sum / Math.sqrt(current.power * on * (1 - on / current.n) + 1e-9);
      }
      if (lag < LAGS) return;
      scores.push(current.out);
      current = null;
      index++;
    }

    // The best shift for some of the windows, and how far it stands out.
    function peak(list) {
      var total = new Float32Array(LAGS), best = 0, second = -1, i;
      list.forEach(function (score) { for (i = 0; i < LAGS; i++) total[i] += score[i] / list.length; });
      for (i = 1; i < LAGS; i++) if (total[i] > total[best]) best = i;
      for (i = 0; i < LAGS; i++) if (Math.abs(i - best) > APART && total[i] > second) second = total[i];
      return {at: best, value: total[best], margin: total[best] - second};
    }

    // Where speech resumes after a pause, matched to the nearest caption start.
    function gaps(window, shift) {
      var out = [], quiet = Math.ceil(0.4 / window.step), silent = 0, seen = 0;
      for (var i = 0; i < window.active.length; i++) {
        if (!window.active[i]) { silent++; continue; }
        if (silent >= quiet) {
          var time = window.start + i * window.step + shift, lo = 0, hi = own.length;
          seen++;
          while (lo < hi) { var mid = (lo + hi) >>> 1; if (own[mid].start < time) lo = mid + 1; else hi = mid; }
          var after = lo < own.length ? own[lo].start - time : 9, before = lo ? own[lo - 1].start - time : -9;
          var gap = after < -before ? after : before;
          if (Math.abs(gap) <= NEAR) out.push(gap);
        }
        silent = 0;
      }
      out.seen = seen;
      return out;
    }

    function decide() {
      var all = peak(scores), n = scores.length, detail = job.detail, i;
      detail.peak = all.value;
      detail.margin = all.margin;
      function part(test) { return peak(scores.filter(function (score, k) { return test(k); })); }
      function apart(a, b) { return Math.abs(a.at - b.at) * GRID; }
      var early = part(function (k) { return k < n / 2; }), late = part(function (k) { return k >= n / 2; });
      if (all.value < PEAK || all.margin < MARGIN) {
        // Two clear answers at different places: another cut or speed.
        finish(early.value >= PEAK + 0.15 && late.value >= PEAK + 0.15 && early.margin >= MARGIN && late.margin >= MARGIN && apart(early, late) > AGREE ?
          'changes' : 'weak');
        return;
      }
      // Halves that share no sound have to reach the same answer alone.
      var odd = part(function (k) { return k % 2; }), even = part(function (k) { return k % 2 === 0; });
      if (apart(early, late) > 0.6) { finish('changes'); return; }
      if (apart(odd, even) > 0.6 || apart(odd, all) > 0.6 || apart(early, all) > 0.6) { finish('weak'); return; }
      // One window may be unclear. None may clearly prefer a nearby shift,
      // which is how a scene added or removed between windows shows.
      var unclear = 0, against = [];
      scores.forEach(function (score) {
        var here = -1, near = -1, where = 0;
        for (i = Math.max(0, all.at - 200); i <= Math.min(LAGS - 1, all.at + 200); i++) {
          if (Math.abs(i - all.at) <= 5) here = Math.max(here, score[i]);
          else if (Math.abs(i - all.at) >= 8 && score[i] > near) { near = score[i]; where = i; }
        }
        if (here < SUPPORT) unclear++;
        if (near > here + 0.12) against.push(where);
      });
      if (against.length || unclear > 1) {
        // Windows that object alike point to another cut, one to noise.
        finish(against.some(function (a, k) { return against.some(function (b, m) { return m > k && Math.abs(a - b) <= 5; }); }) ? 'changes' : 'weak');
        return;
      }

      // Caption starts give the exact value: captions stay up after the
      // last word, which would pull a comparison of whole lines late.
      var shift = (all.at - SEARCH) * GRID, rough = [], found = [], seen = 0, own2 = [];
      windows.forEach(function (window) { rough = rough.concat(gaps(window, shift)); });
      if (rough.length < MIN_PAIRS) { finish('weak'); return; }
      shift += median(rough);
      windows.forEach(function (window) {
        var list = gaps(window, shift);
        seen += list.seen;
        found = found.concat(list);
        if (list.length >= 3) own2.push([window.start, median(list)]);
      });
      if (found.length < MIN_PAIRS || found.length < seen * 0.5 || own2.length < Math.max(5, n * 0.6)) { finish('weak'); return; }
      var fix = median(found), spread = median(found.map(function (gap) { return Math.abs(gap - fix); }));
      detail.pairs = found.length;
      detail.spread = spread;
      if (spread > 0.2) { finish('weak'); return; }
      shift += fix;
      // A slow drift: the slope most pairs of windows agree on.
      var slopes = [];
      own2.forEach(function (a, k) { own2.slice(k + 1).forEach(function (b) { slopes.push((b[1] - a[1]) / (b[0] - a[0])); }); });
      var span = own2[own2.length - 1][0] - own2[0][0];
      detail.span = span;
      detail.drift = median(slopes);
      if (span < MIN_SPAN) { finish('little-speech'); return; }
      if (Math.abs(detail.drift) > DRIFT || range(own2.map(function (item) { return item[1]; })) > 2 * NEAR * 0.8) { finish('changes'); return; }
      // The windows must lie within what the captions cover.
      var from = windows[0].start + shift, to = windows[n - 1].start + shift;
      if (from < own[0].start - 60 || to > own[own.length - 1].end) { finish('partial'); return; }
      if (Math.abs(Math.round(shift * 10)) > LIMIT) { finish('range'); return; }
      finish(null, shift);
    }

    job.step = function () {
      if (job.result) return;
      if (!mask) begin();
      else if (index < windows.length) correlate();
      else decide();
    };
    return job;
  }

  function estimate(cues, windows, duration) {
    var job = comparison(cues, windows, duration);
    while (!job.result) job.step();
    job.result.detail = job.detail;
    return job.result;
  }

  // ---- results

  // state is 'match', with tenths for the unshifted captions whatever is
  // applied now (positive shows them earlier), or 'no-match' with a reason.
  function matched(shift) {
    return {state: 'match', tenths: Math.round(shift * 10) || 0, source: 'speech'};
  }
  function unmatched(reason) { return {state: 'no-match', source: 'speech', reason: reason}; }

  var NOTES = {
    match: ['Önizleme konuşma zamanlarına göre. Dinleyerek kontrol et, sonra OK ile uygula.', 'Preview based on when people speak. Check it by listening, then press OK to keep it.'],
    paused: ['Dinlemek için videoyu oynat ve yeniden dene.', 'Play the video, then try again.'],
    interrupted: ['Dinleme yarıda kaldı. Videoyu kesintisiz oynatıp yeniden dene.', 'Listening was interrupted. Let the video play and try again.'],
    'audio-selection': ['Bu videonun hangi sesinin çaldığı kesin değil. Elle ayarla.', 'It is unclear which audio track is playing. Adjust by hand.'],
    unsupported: ['Bu videonun sesi konuşma karşılaştırmasına uygun değil. Elle ayarla.', 'The audio of this video cannot be compared. Adjust by hand.'],
    busy: ['TV şu an meşgul. Biraz sonra yeniden dene veya elle ayarla.', 'The TV is busy. Try again later or adjust by hand.'],
    'little-speech': ['Karşılaştırmaya yetecek konuşma duyulmadı. Konuşmalı bir bölümde yeniden dene.', 'Not enough dialogue was heard. Try again during a scene with dialogue.'],
    sparse: ['Karşılaştırmak için çok az altyazı var. Elle ayarla.', 'There are too few captions to compare. Adjust by hand.'],
    partial: ['Bu altyazı videonun yalnızca bir bölümünü kapsıyor. Başka bir altyazı dene.', 'These captions cover only part of the video. Try another subtitle.'],
    changes: ['Fark video boyunca değişiyor: başka bir kurgu veya hız olabilir. Başka bir altyazı dene.', 'The difference changes during the video, so it may be another cut or speed. Try another subtitle.'],
    range: ['Fark 120 saniyeden büyük. Başka bir altyazı dene.', 'The difference is over 120 seconds. Try another subtitle.'],
    weak: ['Konuşmayla net bir eşleşme bulunamadı. Elle ayarla.', 'No clear match with the dialogue. Adjust by hand.']
  };
  // What to tell the viewer about a result whose source is 'speech'.
  function note(result) {
    return (NOTES[result.state === 'match' ? 'match' : result.reason] || NOTES.weak)[A.lang === 'tr' ? 0 : 1];
  }

  // ---- gathering

  // Compares captions with speech while the video plays on. context: video,
  // the playing element; container, 'mp4' or 'mkv'; source, which hands over
  // the frames of its sole audio track; and plan, for tests. Calls cb(result)
  // once, never before returning. Returns a function that cancels it, after
  // which cb is never called. It never plays, pauses, seeks or requests
  // anything, and a pause simply adds no evidence. Without every proof (see
  // below) it offers nothing, also when one is withdrawn on the way.
  function find(cues, context, cb) {
    var video = context.video, plan = {}, over = false, name;
    for (name in PLAN) plan[name] = context.plan && context.plan[name] || PLAN[name];
    var config = null, feed = null, decoders = {}, heard = [], good = [], tries = 0;
    var from = null, seenAt = 0, seenWall = 0, job = null, stall = null;
    var timer = setTimeout(begin, 0), poll = null, deadline = null, opening = null;
    var EVENTS = ['seeking', 'emptied', 'ended', 'error', 'ratechange'];

    function stop() {
      if (over) return;
      over = true;
      clearTimeout(timer);
      clearTimeout(deadline);
      clearTimeout(opening);
      clearInterval(poll);
      EVENTS.forEach(function (event) { video.removeEventListener(event, interrupted, false); });
      video.removeEventListener('waiting', strained, false);
      Object.keys(decoders).forEach(function (id) { decoders[id].close(); });
      close(feed);
      decoders = heard = good = feed = job = config = null;
    }
    function finish(result) {
      if (over) return;
      stop();
      cb(result);
    }
    function give(reason) { finish(unmatched(reason)); }
    function interrupted() { give('interrupted'); }
    // Playback comes first: give up the window being gathered.
    function strained() {
      if (feed) try { feed.skip('load'); } catch (e) { give('unsupported'); }
    }
    // A source that fails while it closes is closed all the same.
    function close(source) {
      if (source) try { source.stop(); } catch (e) { /* nothing is left to do */ }
    }

    function begin() {
      if (!proven() || !context.source || !A.speechActivity) { give('unsupported'); return; }
      var problem = cueProblem(validCues(cues), video.duration);
      if (problem) { give(problem); return; }
      if (video.seeking || video.ended || video.error || video.playbackRate !== undefined && video.playbackRate !== 1) { give('interrupted'); return; }
      if (video.paused || !(video.readyState >= 3)) { give('paused'); return; }
      EVENTS.forEach(function (event) { video.addEventListener(event, interrupted, false); });
      video.addEventListener('waiting', strained, false);
      from = seenAt = video.currentTime;
      seenWall = Date.now();
      poll = setInterval(watch, 250);
      deadline = setTimeout(decide, plan.wait * 1000);
      var opened = null, on = {
        onStart: function (value) {
          if (over || config) return;
          if (value.container !== context.container || !A.speechActivity.supported(value)) { give('unsupported'); return; }
          config = value;
          clearTimeout(opening);
        },
        onBatch: batch,
        onDrop: function (id) { forget(id); },
        onEnd: function (reason) { if (!job) give(reason === 'load' ? 'busy' : reason === 'stopped' ? 'interrupted' : 'unsupported'); }
      };
      // Says whether it could open, and soon after what it found. Neither a
      // refusal nor silence may keep the viewer waiting.
      opening = setTimeout(function () { if (!config) give('unsupported'); }, plan.open * 1000);
      try { opened = context.source(on, {window: plan.length, period: plan.period}); } catch (e) { give('unsupported'); return; }
      if (over) { close(opened); return; } // it may end while opening
      if (!opened || typeof opened.stop !== 'function' || typeof opened.skip !== 'function') { close(opened); give('unsupported'); return; }
      feed = opened;
    }

    // Only a clock that runs on by itself proves anything. A jump without an
    // event, or time that passes faster than real time, is not playback.
    function watch() {
      if (!proven()) { give('unsupported'); return; }
      var now = video.currentTime, wall = Date.now(), moved = now - seenAt, passed = (wall - seenWall) / 1000;
      if (!isFinite(now) || moved < -0.05 || moved > passed + 1.5) { interrupted(); return; }
      seenAt = now;
      seenWall = wall;
      collect();
    }

    function forget(id) {
      if (over || !decoders[id]) return;
      decoders[id].close();
      delete decoders[id];
    }

    function batch(part) {
      if (over || !config || job) { part.release(); return; }
      var decoder = decoders[part.window];
      if (!decoder) {
        if (stall && stall.window === part.window) { part.release(); return; }
        decoder = decoders[part.window] = A.speechActivity.decode(config, {
          done: function (result) {
            if (over) return;
            delete decoders[part.window];
            heard.push(result);
            collect();
          },
          fail: function (reason) {
            if (over) return;
            delete decoders[part.window];
            stall = {window: part.window};
            if (reason === 'busy') give('busy'); else give('unsupported');
          }
        });
      }
      decoder.add(part.units, part.release);
      if (part.last) decoder.end();
    }

    // Windows count once playback has run through all of them.
    function collect() {
      if (over || job) return;
      heard = heard.filter(function (window) {
        var end = window.start + window.active.length * window.step;
        if (window.start < from) return false;
        if (end > seenAt) return true;
        tries++;
        if (window.state === 'ok' && usable(window)) good.push(window);
        return false;
      });
      // Judged once: looking again after each window would invite chance.
      if (good.length >= plan.windows || tries >= plan.tries) decide();
    }

    function decide() {
      if (over || job) return;
      job = comparison(cues, good, video.duration);
      close(feed);
      feed = null;
      (function slice() {
        var until = Date.now() + SLICE_MS;
        do job.step(); while (!job.result && Date.now() < until);
        if (!job.result) { timer = setTimeout(slice, PAUSE_MS); return; }
        if (!proven()) give('unsupported');
        else finish(job.result.reason ? unmatched(job.result.reason) : matched(job.result.shift));
      }());
    }

    return stop;
  }

  // ---- the fallback

  // Answers of the built-in comparison that mean there is nothing to compare
  // with. All others stand as they are: not read yet, not readable, unclear,
  // conflicting, partial, changing and out of range.
  var ABSENT = {'no-tracks': true, 'no-times': true, missing: true};

  // What was measured on the TV. Each must be true before the fallback runs:
  // the native player's sole audio track is the file's sole audio track, a
  // frame's time is the player's clock, and speech is told apart in films.
  var proof = {selection: false, clock: false, speech: false};
  function proven() { return proof.selection === true && proof.clock === true && proof.speech === true; }
  function enabled() { return proven() && !!A.speechSync.source; }

  // The one audio track that must be playing, or null. A TV with several
  // tracks, or none marked as enabled, leaves the choice unknown.
  function soleAudio(player) {
    var tracks = player.v.audioTracks, probe = player.probe;
    if (!tracks || tracks.length !== 1 || !tracks[0] || tracks[0].enabled !== true) return null;
    if (!probe || probe.status !== 'tamam' || !probe.audio || probe.audio.length !== 1) return null;
    return tracks[0];
  }

  // Everything an answer depends on; player is the player's own state. Once
  // one of GONE changes, nobody is waiting for the answer any more. The rest
  // changes what is being listened to while the panel may stay open.
  // certain() is whether the request began with exactly one audio track whose
  // list reports changes, and still has it. One that arrives later never makes
  // up for that: nobody watched what happened to it. The viewer can ask again.
  // A track can be switched off and on again between two looks at it. Only the
  // events of its list tell, so without them the choice stays unproven. Any of
  // them ends the evidence and calls stirred(), until release().
  var GONE = ['timing', 'stopOverlay', 'externalCues', 'subSel', 'subRequest', 'loadRequest', 'item', 'sourceItem', 'qi', 'v', 'owner', 'leaving', 'suspended'];
  var HEARD = ['url', 'probe', 'usingRelay', 'closeRelay', 'relayUrl', 'recovery', 'startingMedia'];
  var TRACK_EVENTS = ['change', 'addtrack', 'removetrack'];
  function snapshot(player, cues, owned, stirred) {
    var video = player.v, before = {}, media = video && video.mediaId, src = video && video.src, account = A.creds, profile = A.profileId;
    var track = video ? soleAudio(player) : null, trackId = track && track.id, list = track && video.audioTracks, heard = false, touched = false;
    GONE.concat(HEARD).forEach(function (name) { before[name] = player[name]; });
    function same(name) { return player[name] === before[name]; }
    function kept() { return video.audioTracks === list && soleAudio(player) === track && track.id === trackId; }
    function certain() { return heard && kept(); }
    function attach() {
      if (typeof list.addEventListener !== 'function' || typeof list.removeEventListener !== 'function') return;
      heard = true;
      try { TRACK_EVENTS.forEach(function (event) { list.addEventListener(event, told, false); }); } catch (e) { release(); }
    }
    function release() {
      if (!heard) return;
      heard = false;
      TRACK_EVENTS.forEach(function (event) {
        try { list.removeEventListener(event, told, false); } catch (e) { /* the others still have to go */ }
      });
    }
    // Events come a little after the fact: the arrival of the track itself may
    // be told once it is already listened to. It is no change. Had the track
    // left before, that would have been told first.
    function told(event) {
      if (!heard) return;
      if (!(event && event.type === 'addtrack' && event.track === track)) touched = true;
      stirred();
    }
    // null while nothing changed, else 'gone' or 'moved'.
    function changed() {
      if (!owned() || A.creds !== account || A.profileId !== profile || player.externalCues !== cues || !player.timing || !GONE.every(same)) return 'gone';
      return HEARD.every(same) && video.mediaId === media && video.src === src && !touched && (!track || kept()) ? null : 'moved';
    }
    if (track) attach();
    return {certain: certain, changed: changed, release: release};
  }

  // Wraps the player's comparison with built-in subtitles, embedded(cues, cb)
  // which returns a function that cancels it, as one operation with the same
  // shape. While this is switched off embedded is simply called, and if it is
  // switched off on the way the built-in answer stands. Switched on, every
  // answer, also a built-in one, is given only while all it depends on is
  // unchanged.
  // player is the player's state and owned() whether it is still its owner's.
  // At most one answer, and none after a cancel or once the panel, captions,
  // video, episode, account or profile it was for are gone.
  function fallback(embedded, player, owned) {
    return function (cues, cb) {
      if (!enabled()) return embedded(cues, cb);
      var absent = null, answered = false, over = false, cancel = null, first, before = snapshot(player, cues, owned, check);
      var poll = setInterval(check, 200);
      function stop() {
        if (over) return;
        over = true;
        clearInterval(poll);
        before.release();
        if (cancel) try { cancel(); } catch (e) { /* it is dropped either way */ }
        cancel = null;
      }
      function answer(result) {
        if (over) return;
        over = true;
        clearInterval(poll);
        before.release();
        cancel = null;
        cb(result);
      }
      function listen() {
        var video = player.v;
        // Playback that is still being opened, resumed, restored or moved.
        if (player.resumeAttempt || player.restartAttempt || player.advanceCheck || player.recovery || player.startingMedia ||
            player.scrub && player.scrub.pending()) return 'interrupted';
        if (!before.certain()) return 'audio-selection';
        if (!player.usingRelay) return 'unsupported';
        var running = find(cues, {video: video, container: player.probe.container, source: A.speechSync.source, plan: A.speechSync.plan}, function (result) {
          cancel = null;
          if (check()) answer(result);
        });
        cancel = running;
        return null;
      }
      // Whether an answer is still wanted and about the same playback. Being
      // switched off matters only once the built-in answer is there to stand.
      function check() {
        var how = 'gone'; // also when the player can no longer be read
        if (!over) try { how = before.changed() || (absent && !enabled() ? 'off' : null); } catch (e) { /* gone */ }
        if (how === 'gone') stop();
        else if (how) {
          var running = cancel;
          cancel = null;
          if (running) try { running(); } catch (e) { /* it is dropped either way */ }
          answer(how === 'off' ? absent : unmatched('interrupted'));
        }
        return !how;
      }
      try {
        first = embedded(cues, function (result) {
          if (answered) return;
          answered = true;
          cancel = null;
          if (!check()) return;
          if (!enabled() || !result || ABSENT[result.state] !== true) { answer(result); return; }
          absent = result;
          var problem = listen();
          if (problem) answer(unmatched(problem));
        });
      } catch (e) { stop(); throw e; }
      if (!over && !answered) cancel = first; // the answer may have come at once
      return stop;
    };
  }

  A.speechSync = {find: find, fallback: fallback, estimate: estimate, note: note, enabled: enabled, proof: proof, source: null, plan: null};
}(App));
