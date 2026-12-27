/* SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Turns short runs of AAC frames into a rough "someone is speaking" timeline,
 * on the device and in memory. Decoded sound is reduced to three small
 * numbers per frame (level, voicing, pitch) as soon as it arrives and is
 * then released. Nothing is stored, sent or played.
 *
 * Level alone is not speech: music, effects and rain are loud too. A frame
 * counts only where the sound is voiced, its pitch moves the way a voice does
 * and it stands out from its surroundings. Even so this is a hint. Whether it
 * means anything is decided by comparing it with the captions
 * (speech-sync.js). Accuracy on real films is unmeasured.
 */
(function (A) {
  'use strict';

  var RATE = 48000, SIZE = 1024, STEP = SIZE / RATE;
  var DOWN = 4, HOP = SIZE / DOWN;          // analysed at 12 kHz
  var SPAN = 512;                           // samples compared for pitch, 43 ms
  var SHORT = 30, LONG = 160;               // pitch periods: 400 to 75 Hz
  var VOICED = 0.55, QUIET = -55, RANGE = 9; // decibels
  // At most FEED frames every FEED_MS: eight times as fast as they play.
  var FEED = 15, FEED_MS = 40, MAX_QUEUE = 45;
  var MAX_COST = 8;                         // milliseconds a frame may take on average

  function percentile(list, share) {
    var sorted = Array.prototype.slice.call(list).sort(function (a, b) { return a - b; });
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
  }

  // Reduces frames of 1,024 stereo samples. finish() gives {state, active}:
  // state is 'ok', 'silent' or 'steady' (no voice-like changes) and active
  // has a 1 for each frame that sounds like speech.
  function analyser() {
    var past = new Float32Array(SPAN + LONG), level = [], voice = [], pitch = [];
    var low = 0, slow = 0;

    function push(left, right) {
      var i, j, sum = 0, keep = past.length - HOP;
      for (i = 0; i < keep; i++) past[i] = past[i + HOP];
      for (i = 0; i < HOP; i++) {
        var x = 0;
        for (j = 0; j < DOWN; j++) x += left[i * DOWN + j] + right[i * DOWN + j];
        x /= 2 * DOWN;                      // the centre, where dialogue is mixed
        slow += 0.09 * (x - slow);          // removes rumble below about 180 Hz
        low += 0.75 * (x - slow - low);     // and most hiss
        past[keep + i] = low;
        sum += low * low;
      }
      level.push(Math.max(-90, 10 * Math.log(sum / HOP + 1e-12) / Math.LN10));
      // The strongest repetition: near 1 for a held vowel or note.
      var best = 0, at = 0, base = 0, moving = 0;
      for (i = LONG; i < past.length; i += 2) base += past[i] * past[i];
      if (base > 1e-7) {
        for (var lag = SHORT; lag <= LONG; lag++) {
          var cross = 0;
          moving = 0;
          for (i = LONG; i < past.length; i += 2) { var y = past[i - lag]; cross += past[i] * y; moving += y * y; }
          var r = cross / Math.sqrt(base * moving + 1e-12);
          if (r > best) { best = r; at = lag; }
        }
      }
      voice.push(best);
      pitch.push(at);
    }

    function finish() {
      var n = level.length, active = new Uint8Array(n), core = new Uint8Array(n), i, j;
      if (!n) return {state: 'silent', active: active};
      var floor = percentile(level, 0.1), top = percentile(level, 0.95);
      if (top < QUIET) return {state: 'silent', active: active};
      if (top - floor < RANGE) return {state: 'steady', active: active};
      var bar = Math.max(QUIET, floor + (top - floor) * 0.45), count = 0;
      for (i = 0; i < n; i++) if (voice[i] >= VOICED && level[i] >= bar) core[i] = 1;
      // A held note keeps one pitch far longer than a spoken vowel does.
      for (i = 0; i < n; i = j) {
        for (j = i + 1; j < n && core[i] && core[j] && Math.abs(pitch[j] - pitch[j - 1]) <= 1 && Math.abs(pitch[j] - pitch[i]) <= 2;) j++;
        if (j - i >= 14) while (i < j) core[i++] = 0;
      }
      // Syllables: voiced frames close together, with changes in level.
      for (i = 0; i < n; i++) {
        var near = 0, high = -90, dip = 0;
        for (j = Math.max(0, i - 7); j <= Math.min(n - 1, i + 7); j++) {
          near += core[j];
          high = Math.max(high, level[j]);
          dip = Math.min(dip, level[j] - high);
        }
        if (near >= 4 && dip <= -4) active[i] = 1;
      }
      // Trim to where the level really rises and falls, with a little room
      // for the consonants around the first and last vowel.
      for (i = 0; i < n; i++) if (active[i] && level[i] < bar - 6) active[i] = 0;
      close(active, 12);
      open(active, 7);
      for (i = 0; i < n; i++) count += active[i];
      return {state: count ? 'ok' : 'steady', active: active};
    }

    // Fills gaps of fewer than size frames, then drops shorter runs.
    function close(list, size) { runs(list, 0, size); }
    function open(list, size) { runs(list, 1, size); }
    function runs(list, value, size) {
      for (var i = 0, j; i < list.length; i = j) {
        for (j = i + 1; j < list.length && list[j] === list[i];) j++;
        if (list[i] === value && j - i < size && (value || i && j < list.length)) for (var k = i; k < j; k++) list[k] = 1 - value;
      }
    }

    return {push: push, finish: finish, size: function () { return level.length; }};
  }

  // Only what decoded correctly on the C3. AC-3 and E-AC-3 claimed support
  // there and then failed, so a browser's own answer is never enough.
  function supported(config) {
    return !!(config && config.codec === 'mp4a.40.2' && config.sampleRate === RATE && config.channels === 2 && config.description &&
      window.AudioDecoder && window.EncodedAudioChunk);
  }

  // Decodes one window of consecutive frames, a few at a time so playback and
  // the remote stay responsive. on.done(result) or on.fail(reason) runs at
  // most once: 'decoder', 'mismatch' (not one frame out at its own time for
  // each frame in) or 'busy' (this device is too slow). Returns {add, end,
  // close}. add(units, release) takes {time, data} items and calls release
  // when it no longer needs them.
  function decode(config, on) {
    var left = new Float32Array(SIZE), right = new Float32Array(SIZE), reduce = analyser();
    var decoder = null, queue = [], sent = 0, first = null, cost = 0, timer = null, ending = false, over = false;

    function close() {
      if (over) return;
      over = true;
      clearTimeout(timer);
      if (decoder && decoder.state !== 'closed') try { decoder.close(); } catch (e) { /* already closed */ }
      queue.forEach(function (entry) { if (entry.release) entry.release(); });
      decoder = queue = left = right = reduce = null;
    }
    function fail(reason) {
      if (over) return;
      close();
      on.fail(reason);
    }
    function output(sound) {
      try {
        if (over) return;
        var began = Date.now();
        var expected = (first + reduce.size() * STEP) * 1e6;
        if (sound.sampleRate !== RATE || sound.numberOfChannels !== 2 || sound.numberOfFrames !== SIZE ||
            Math.abs(sound.timestamp - expected) > 2000) { fail('mismatch'); return; }
        sound.copyTo(left, {planeIndex: 0, format: 'f32-planar'});
        sound.copyTo(right, {planeIndex: 1, format: 'f32-planar'});
        reduce.push(left, right);
        cost += Date.now() - began;
        if (cost > 500 + reduce.size() * MAX_COST) fail('busy');
      } catch (e) { fail('decoder'); } finally { sound.close(); }
    }
    function finish() {
      decoder.flush().then(function () {
        if (over) return;
        if (!sent || reduce.size() !== sent) { fail('mismatch'); return; }
        var result = reduce.finish(), start = first, spent = cost;
        close();
        on.done({start: start, step: STEP, active: result.active, state: result.state, cost: spent});
      }).then(null, function () { fail('decoder'); });
    }
    function pump() {
      timer = null;
      try {
        for (var fed = 0; queue.length && fed < FEED && decoder.decodeQueueSize < MAX_QUEUE;) {
          var entry = queue[0];
          if (entry.at < entry.units.length) {
            var unit = entry.units[entry.at++];
            if (first === null) first = unit.time;
            decoder.decode(new window.EncodedAudioChunk({type: 'key', timestamp: Math.round(unit.time * 1e6),
              duration: Math.round(STEP * 1e6), data: unit.data}));
            sent++;
            fed++;
          } else {
            queue.shift();
            if (entry.release) entry.release();
          }
        }
      } catch (e) { fail('decoder'); return; }
      if (queue.length) timer = setTimeout(pump, FEED_MS);
      else if (ending) finish();
    }

    try {
      decoder = new window.AudioDecoder({output: output, error: function () { fail('decoder'); }});
      decoder.configure({codec: config.codec, sampleRate: config.sampleRate, numberOfChannels: config.channels, description: config.description});
    } catch (e) { setTimeout(function () { fail('decoder'); }, 0); }
    return {
      add: function (units, release) {
        if (over || ending) { if (release) release(); return; }
        queue.push({units: units, at: 0, release: release});
        if (timer === null) timer = setTimeout(pump, 0);
      },
      end: function () {
        if (over || ending) return;
        ending = true;
        if (timer === null) timer = setTimeout(pump, 0);
      },
      close: close
    };
  }

  A.speechActivity = {STEP: STEP, analyser: analyser, supported: supported, decode: decode};
}(App));
