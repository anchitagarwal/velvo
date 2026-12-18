/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (A) {
  'use strict';

  function now() {
    return window.performance && typeof window.performance.now === 'function'
      ? window.performance.now() : Date.now();
  }

  A.startupNow = now;

  A.trackStartup = function (video, activation) {
    var records = window.__velvoStartup = window.__velvoStartup || [];
    var started = now();
    activation = typeof activation === 'number' && isFinite(activation) && activation <= started ? activation : started;
    var frameCallbacks = typeof video.requestVideoFrameCallback === 'function' && typeof video.cancelVideoFrameCallback === 'function';
    var record = {
      loadstart: null, loadedmetadata: null, playing: null, seeked: null, advancing: null,
      activationToAttach: Math.max(0, Math.round(started - activation)),
      activationToAdvancing: null, activationToFirstFrame: null, activationToMovingFrames: null,
      activationToSmoothFrames: null, activationToSmoothClock: null,
      startupFrameStalls: 0, startupFrameStallMs: 0, startupClockStalls: 0, startupClockStallMs: 0,
      frameCallbacks: frameCallbacks ? 1 : 0, timedOut: 0
    };
    var baseline = null, legacyDone = false, playing = false, seeking = false, metadata = false, detached = false;
    var frameHandle = null, target = 0, timeout;
    var frames = state('Frame', 'activationToSmoothFrames'), clock = state('Clock', 'activationToSmoothClock');
    records.push(record);
    if (records.length > 8) records.splice(0, records.length - 8);

    function state(kind, milestone) {
      return { stallCount: 'startup' + kind + 'Stalls', stallMs: 'startup' + kind + 'StallMs',
        milestone: milestone, targetReached: false, moving: false, stallStart: null,
        previous: null, runStart: null, complete: false };
    }

    function markLegacy(name) {
      if (!legacyDone && record[name] === null) record[name] = Math.max(0, Math.round(now() - started));
    }

    function markActivation(name, stamp) {
      if (record[name] === null) record[name] = Math.max(0, Math.round(stamp - activation));
    }

    function resetRun(observation) {
      observation.previous = null;
      observation.runStart = null;
    }

    function beginStall(observation, stamp) {
      if (!observation.complete && observation.moving && observation.stallStart === null) {
        observation.stallStart = stamp;
        record[observation.stallCount]++;
      }
    }

    function endStall(observation, stamp) {
      if (observation.stallStart === null) return;
      record[observation.stallMs] += Math.max(0, Math.round(stamp - observation.stallStart));
      observation.stallStart = null;
    }

    function stopPlaying(stalled) {
      playing = false;
      baseline = null;
      var stamp = now();
      [frames, clock].forEach(function (observation) {
        if (stalled) beginStall(observation, stamp);
        else endStall(observation, stamp);
        resetRun(observation);
      });
    }

    function usable(observation, position) {
      if (!metadata || seeking || video.seeking || video.readyState < 2 || video.error || !isFinite(position)) return false;
      // Ignore opening frames before the resume seek. A native decoder may
      // report its first frame late, after playback has passed the target.
      if (!observation.targetReached) {
        if (position < target - 2) return false;
        observation.targetReached = true;
      }
      return true;
    }

    function observe(observation, position, presented, stamp) {
      if (observation.complete) return;
      if (!usable(observation, position)) { resetRun(observation); return; }
      if (observation === frames) markActivation('activationToFirstFrame', stamp);
      if (!playing || video.paused || video.readyState < 3) { resetRun(observation); return; }
      var sample = { position: position, presented: presented, stamp: stamp };
      var previous = observation.previous;
      if (!previous) { observation.previous = sample; return; }
      var elapsed = stamp - previous.stamp, advance = position - previous.position;
      if (advance < -0.000001 || advance > Math.max(1, elapsed / 1000 * 3)) {
        resetRun(observation);
        observation.previous = sample;
        return;
      }
      if (advance <= 0.000001 || presented != null && previous.presented != null && presented <= previous.presented) return;

      // Detect stalls in frame delivery or clock advancement even without a
      // corresponding waiting event.
      if (elapsed > 850) {
        beginStall(observation, previous.stamp);
        observation.runStart = null;
      }
      endStall(observation, stamp);
      observation.moving = true;
      if (observation === frames) markActivation('activationToMovingFrames', stamp);
      if (!observation.runStart) observation.runStart = elapsed > 850 ? sample : previous;
      observation.previous = sample;
      if (stamp - observation.runStart.stamp >= 2000 && position - observation.runStart.position >= 1.75) {
        observation.complete = true;
        markActivation(observation.milestone, stamp);
      }
    }

    function maybeFinish() {
      if (detached || !legacyDone) return;
      if (clock.complete && (frames.complete || !frameCallbacks)) { detach(); return; }
      // Leave a single pending callback until the overall deadline if the
      // clock is healthy but the native decoder hasn't reported moving frames.
      if (clock.complete) video.removeEventListener('timeupdate', listeners.timeupdate, false);
    }

    function nextFrame() {
      if (detached || !frameCallbacks || frames.complete) return;
      try {
        frameHandle = video.requestVideoFrameCallback(function (timestamp, info) {
          frameHandle = null;
          if (detached) return;
          if (info && typeof info.mediaTime === 'number') {
            observe(frames, info.mediaTime, typeof info.presentedFrames === 'number' ? info.presentedFrames : null, now());
          }
          maybeFinish();
          nextFrame();
        });
      } catch (err) {
        frameCallbacks = false;
        record.frameCallbacks = 0;
        resetRun(frames);
        maybeFinish();
      }
    }

    var listeners = {
      loadstart: function () {
        markLegacy('loadstart');
        stopPlaying(true);
        seeking = false;
        metadata = false;
      },
      loadedmetadata: function () {
        markLegacy('loadedmetadata');
        metadata = true;
      },
      playing: function () {
        markLegacy('playing');
        playing = true;
        baseline = seeking || video.seeking ? null : video.currentTime;
      },
      seeking: function () {
        seeking = true;
        baseline = null;
        [frames, clock].forEach(resetRun);
      },
      seeked: function () {
        markLegacy('seeked');
        seeking = false;
        baseline = playing ? video.currentTime : null;
        [frames, clock].forEach(resetRun);
      },
      waiting: function () { stopPlaying(true); },
      pause: function () { stopPlaying(false); },
      timeupdate: function () {
        var position = video.currentTime, stamp = now();
        if (!legacyDone) {
          if (!playing || seeking || video.seeking || video.paused || video.readyState < 3 || video.error) baseline = null;
          else if (isFinite(position)) {
            if (baseline === null || position < baseline) baseline = position;
            if (position - baseline >= 0.2 - 0.000001) {
              markLegacy('advancing');
              markActivation('activationToAdvancing', stamp);
              legacyDone = true;
            }
          } else baseline = null;
        }
        observe(clock, position, null, stamp);
        maybeFinish();
      }
    };

    function detach() {
      if (detached) return;
      detached = true;
      clearTimeout(timeout);
      var stamp = now();
      endStall(frames, stamp);
      endStall(clock, stamp);
      if (frameHandle !== null) {
        try { video.cancelVideoFrameCallback(frameHandle); } catch (err) { /* Already canceled. */ }
        frameHandle = null;
      }
      Object.keys(listeners).forEach(function (name) {
        video.removeEventListener(name, listeners[name], false);
      });
    }

    detach.setResumeTarget = function (position) {
      if (detached) return;
      var next = +position;
      if (!isFinite(next) || next < 0) next = 0;
      if (target === next) return;
      target = next;
      [frames, clock].forEach(function (observation) {
        observation.targetReached = false;
        resetRun(observation);
      });
    };

    Object.keys(listeners).forEach(function (name) {
      video.addEventListener(name, listeners[name], false);
    });
    timeout = setTimeout(function () { record.timedOut = 1; detach(); }, 45000);
    nextFrame();
    return detach;
  };
}(App));
