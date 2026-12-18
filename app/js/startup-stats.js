/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (A) {
  'use strict';

  function now() {
    return window.performance && typeof window.performance.now === 'function'
      ? window.performance.now() : Date.now();
  }

  A.trackStartup = function (video) {
    var records = window.__velvoStartup = window.__velvoStartup || [];
    var record = { loadstart: null, loadedmetadata: null, playing: null, seeked: null, advancing: null };
    var started = now(), baseline = null, playing = false, seeking = false, detached = false;
    records.push(record);
    if (records.length > 8) records.splice(0, records.length - 8);

    function mark(name) {
      if (record[name] === null) record[name] = Math.max(0, Math.round(now() - started));
    }

    function stopPlaying() {
      playing = false;
      baseline = null;
    }

    var listeners = {
      loadstart: function () {
        mark('loadstart');
        stopPlaying();
        seeking = false;
      },
      loadedmetadata: function () { mark('loadedmetadata'); },
      playing: function () {
        mark('playing');
        playing = true;
        baseline = seeking || video.seeking ? null : video.currentTime;
      },
      seeking: function () {
        seeking = true;
        baseline = null;
      },
      seeked: function () {
        mark('seeked');
        seeking = false;
        baseline = playing ? video.currentTime : null;
      },
      waiting: stopPlaying,
      pause: stopPlaying,
      timeupdate: function () {
        if (!playing || seeking || video.seeking || video.paused || video.readyState < 3 || video.error) {
          baseline = null;
          return;
        }
        var position = video.currentTime;
        if (!isFinite(position)) {
          baseline = null;
          return;
        }
        if (baseline === null || position < baseline) baseline = position;
        // Position can jump on resume. Only measure progress from a fresh
        // baseline established by playing, seeking completion or timeupdate.
        if (position - baseline >= 0.2 - 0.000001) {
          mark('advancing');
          detach();
        }
      }
    };

    function detach() {
      if (detached) return;
      detached = true;
      Object.keys(listeners).forEach(function (name) {
        video.removeEventListener(name, listeners[name], false);
      });
    }

    Object.keys(listeners).forEach(function (name) {
      video.addEventListener(name, listeners[name], false);
    });
    return detach;
  };
}(App));
