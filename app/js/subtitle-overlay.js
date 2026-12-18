/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (A) {
  'use strict';

  function decode(bytes) {
    var length = bytes[0] * 256 + bytes[1];
    if (length > bytes.length - 2) throw new Error('Truncated timed text');
    var start = 2, end = 2 + length, text = '', i;
    if (length >= 2 && ((bytes[2] === 254 && bytes[3] === 255) || (bytes[2] === 255 && bytes[3] === 254))) {
      var big = bytes[2] === 254;
      for (i = 4; i + 1 < end; i += 2) {
        text += String.fromCharCode(big ? bytes[i] * 256 + bytes[i + 1] : bytes[i + 1] * 256 + bytes[i]);
      }
    } else {
      if (bytes[2] === 239 && bytes[3] === 187 && bytes[4] === 191) start = 5;
      for (i = start; i < end; i++) text += String.fromCharCode(bytes[i]);
      text = decodeURIComponent(escape(text));
    }
    return text.replace(/\r\n?/g, '\n');
  }

  // At most one request is active. Cache text only, and prefetch a short window
  // so the subtitle reader leaves bandwidth for the native video pipeline.
  A.subtitleOverlay = function (video, layer, url, samples, total, onError, decodeSample, readState) {
    readState = readState || {};
    var cache = readState.cache || (readState.cache = []);
    var request = null, stopped = false, seek = 0;
    var latestEnd = [], longest = 0;
    samples.forEach(function (sample) { longest = Math.max(longest, sample.end); latestEnd.push(longest); });
    decodeSample = decodeSample || decode;
    function stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      video.removeEventListener('seeking', clear);
      video.removeEventListener('seeked', tick);
      video.removeEventListener('waiting', cancelRequest);
      video.removeEventListener('timeupdate', tick);
      if (request) request.abort();
      layer.textContent = '';
    }
    function cancelRequest() {
      seek++;
      if (request) { request.abort(); request = null; }
    }
    function clear() {
      cancelRequest();
      layer.textContent = '';
    }
    function fail() { stop(); onError(); }
    function fetchSample(index) {
      var sample = samples[index], xhr = new XMLHttpRequest(), version = seek;
      var end = sample.offset + sample.size - 1;
      request = xhr;
      function current() { return !stopped && seek === version && request === xhr; }
      function error() {
        if (!current()) return;
        var status = xhr.status;
        if (status === 429 || status === 503 || status === 509) {
          readState.backoff = Math.min((readState.backoff || 1000) * 2, 16000);
          readState.retryAt = Date.now() + readState.backoff;
          cancelRequest();
          return;
        }
        fail();
      }
      try {
        xhr.open('GET', url, true);
        xhr.setRequestHeader('Range', 'bytes=' + sample.offset + '-' + end);
        xhr.responseType = 'arraybuffer';
        xhr.timeout = 7000;
        xhr.onreadystatechange = function () { if (xhr.readyState === 2 && xhr.status !== 206) error(); };
        xhr.onprogress = function (e) { if (e.loaded > sample.size) error(); };
        xhr.onerror = xhr.ontimeout = error;
        xhr.onload = function () {
          if (!current()) return;
          var range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(xhr.getResponseHeader('Content-Range') || '');
          if (xhr.status !== 206 || !range || +range[1] !== sample.offset || +range[2] !== end ||
              +range[3] !== total || !xhr.response || xhr.response.byteLength !== sample.size) { error(); return; }
          try { cache[index] = decodeSample(new Uint8Array(xhr.response), sample); } catch (e) { error(); return; }
          request = null;
          readState.backoff = 0;
          readState.retryAt = 0;
          paint();
        };
        xhr.send();
      } catch (e) { error(); }
    }
    function nextCue(time) {
      var lo = 0, hi = samples.length;
      while (lo < hi) {
        var mid = (lo + hi) >>> 1;
        if (latestEnd[mid] <= time) lo = mid + 1; else hi = mid;
      }
      return lo;
    }
    function paint() {
      var time = video.currentTime;
      var index = nextCue(time);
      var lines = [];
      for (var i = index; !video.seeking && i < samples.length && samples[i].start <= time; i++) {
        if (samples[i].end > time && cache[i]) lines.push(cache[i]);
      }
      var text = lines.join('\n');
      if (layer.textContent !== text) layer.textContent = text;
      return index;
    }
    function tick() {
      if (stopped || (video.classList && video.classList.contains('scrubbing'))) return;
      var index = paint(), time = video.currentTime;
      if (video.seeking || video.readyState < 3 || request || Date.now() < readState.retryAt) return;
      for (var i = index; i < samples.length && samples[i].start <= time + (video.paused ? 0 : 18); i++) {
        if (samples[i].end > time && cache[i] === undefined) { fetchSample(i); return; }
      }
    }

    var timer = setInterval(tick, 160);
    video.addEventListener('seeking', clear);
    video.addEventListener('seeked', tick);
    video.addEventListener('waiting', cancelRequest);
    video.addEventListener('timeupdate', tick);
    return stop;
  };
}(App));
