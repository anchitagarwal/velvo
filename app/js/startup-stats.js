/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (A) {
  'use strict';

  function now() {
    return window.performance && typeof window.performance.now === 'function'
      ? window.performance.now() : Date.now();
  }

  A.startupNow = now;

  // A cold C3 resume outlasted the former 45 s window: its clock was sampled
  // advancing 61-68 s after Play, with the onset unknown. Video and relay
  // evidence share one 90 s limit from activation. Every field below is a
  // bounded number; null means that milestone was not observed within it.
  var LIMIT = 90000;
  // After the smooth-clock milestone, keep watching the clock this long for
  // the first stall and its recovery. Legacy stall totals exclude it.
  var FOLLOW = 15000;
  var RELAY = { request: 'relayRequest', ready: 'relayReady', indexDemand: 'relayIndexDemand',
    indexFillStart: 'relayIndexFillStart', indexFilled: 'relayIndexFilled',
    resumeDemand: 'relayResumeDemand', resumeAccepted: 'relayResumeAccepted', preparedHit: 'relayPreparedHit',
    preparedEnd: 'relayPreparedEnd', preparedStall: 'relayPreparedStall', indexServeStart: 'relayIndexServeStart',
    indexServed: 'relayIndexServed', refillDemand: 'relayRefillDemand', refillStart: 'relayRefillStart',
    refillFirstByte: 'relayRefillFirstByte' };
  // Service delivery summaries, one per phase: the record field and the
  // only values kept, each a safe non-negative integer measured on the
  // service clock (counts, bytes, milliseconds or 0/1 flags). An omitted
  // value was not observed. Keep in step with DELIVERY in service/index.js.
  var DELIVERY = {
    index: ['relayIndexDelivery', ['reads', 'browserReads', 'fullHit', 'durationMs', 'bytes', 'cacheBytes', 'upstreamBytes',
      'requests', 'waitMs', 'maxWaitMs', 'responseWaitMs', 'drainMs', 'gapMs', 'maxGapMs']],
    refill: ['relayRefill', ['crossed', 'gapMs', 'startMs', 'responseMs', 'firstByteMs', 'windowMs', 'bytes', 'requests',
      'waitMs', 'maxWaitMs', 'responseWaitMs', 'drainMs', 'waiting', 'draining', 'complete', 'failed', 'canceled', 'windowElapsed']]
  };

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
      frameCallbacks: frameCallbacks ? 1 : 0, timedOut: 0,
      activationToMetadata: null, activationToSeekStart: null, activationToSeekEnd: null,
      activationToPostSeekReady: null, activationToPostSeekPlaying: null, activationToMovingClock: null,
      activationToFirstClockStall: null, activationToFirstClockStallEnd: null,
      relayRequest: null, relayReady: null, relayIndexDemand: null, relayIndexFillStart: null, relayIndexFilled: null,
      relayResumeDemand: null, relayResumeAccepted: null, relayPreparedHit: null, relayPreparedEnd: null, relayPreparedStall: null,
      relayFirstRequest: null, relayRetryRequest: null, relayFirstFailure: null, relayAttempts: 0, relayTimeouts: 0,
      relayClaimed: 0, activationToSourceAttach: null, sourceRelay: null,
      relayIndexServeStart: null, relayIndexServed: null, relayRefillDemand: null, relayRefillStart: null,
      relayRefillFirstByte: null, relayIndexDelivery: null, relayRefill: null
    };
    var baseline = null, legacyDone = false, playing = false, seeking = false, metadata = false, detached = false;
    var frameHandle = null, target = 0, timeout, seekStarted = false, seekEnded = false;
    var frames = state('Frame', 'activationToSmoothFrames'), clock = state('Clock', 'activationToSmoothClock');
    // The follow-up clock observation starts at the smooth-clock milestone.
    // firstStallOpen pairs the first clock stall with its own recovery only.
    var follow = null, followTimer = null, firstStallOpen = false;
    records.push(record);
    if (records.length > 8) records.splice(0, records.length - 8);

    // Relay milestones are stamped on receipt with the same clock. A claimed
    // browsing relay may report negative times from before Play.
    function relayElapsed(stamp) {
      if (typeof stamp !== 'number' || !isFinite(stamp)) return null;
      var elapsed = Math.round(stamp - activation);
      return elapsed > LIMIT || elapsed < -LIMIT || now() - activation > LIMIT ? null : elapsed;
    }
    Object.defineProperty(record, 'mark', { enumerable: false, value: function (name, stamp) {
      var field = RELAY.hasOwnProperty(name) ? RELAY[name] : null;
      if (!field || record[field] !== null) return;
      var elapsed = relayElapsed(stamp);
      if (elapsed !== null) record[field] = elapsed;
    } });
    // Every relay subscription opened or claimed for this playback, whether
    // or not it succeeds: the first and any retried request, the first
    // timeout or failure, and the counts of attempts and timeouts.
    Object.defineProperty(record, 'attempt', { enumerable: false, value: function (name, stamp) {
      var elapsed = relayElapsed(stamp);
      if (elapsed === null) return;
      if (name === 'attempt') {
        record.relayAttempts = Math.min(record.relayAttempts + 1, 9);
        if (record.relayFirstRequest === null) record.relayFirstRequest = elapsed;
        else if (record.relayRetryRequest === null) record.relayRetryRequest = elapsed;
      } else if (name === 'timeout' || name === 'failure') {
        if (name === 'timeout') record.relayTimeouts = Math.min(record.relayTimeouts + 1, 9);
        if (record.relayFirstFailure === null) record.relayFirstFailure = elapsed;
      } else if (name === 'claim') record.relayClaimed = 1;
    } });
    Object.defineProperty(record, 'delivery', { enumerable: false, value: function (phase, values) {
      var entry = DELIVERY.hasOwnProperty(phase) ? DELIVERY[phase] : null;
      if (!entry || record[entry[0]] !== null || !values || typeof values !== 'object' || now() - activation > LIMIT) return;
      var kept = {};
      entry[1].forEach(function (name) {
        var value = values[name];
        if (typeof value === 'number' && isFinite(value) && value >= 0 && value <= 9007199254740991 && Math.floor(value) === value) kept[name] = value;
      });
      record[entry[0]] = kept;
    } });

    function expired() {
      if (detached) return true;
      if (now() - activation <= LIMIT) return false;
      // A late timer must not let observations past the limit through.
      record.timedOut = 1;
      detach();
      return true;
    }

    function state(kind, milestone) {
      return { stallCount: kind && 'startup' + kind + 'Stalls', stallMs: kind && 'startup' + kind + 'StallMs',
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

    // An inferred gap stall without a media-time shortfall (callback delay)
    // still counts toward the legacy totals but not as the first clock stall.
    function beginStall(observation, stamp, shortfall) {
      if (!observation.complete && observation.moving && observation.stallStart === null) {
        observation.stallStart = stamp;
        if (observation.stallCount) record[observation.stallCount]++;
        if (observation !== frames && shortfall !== false && record.activationToFirstClockStall === null) {
          markActivation('activationToFirstClockStall', stamp);
          firstStallOpen = true;
        }
      }
    }

    // Only resumed clock advancement ends the first stall. A pause, reload,
    // detach or the follow-up limit closes it unobserved.
    function endStall(observation, stamp, resumed) {
      if (observation.stallStart === null) return;
      if (observation.stallMs) record[observation.stallMs] += Math.max(0, Math.round(stamp - observation.stallStart));
      if (observation !== frames && firstStallOpen) {
        firstStallOpen = false;
        if (resumed) markActivation('activationToFirstClockStallEnd', stamp);
      }
      observation.stallStart = null;
    }

    function observations() {
      return follow ? [frames, clock, follow] : [frames, clock];
    }

    function startFollow(sample) {
      follow = state(null, null);
      follow.targetReached = true;
      follow.moving = true;
      follow.previous = sample;
      follow.until = sample.stamp + FOLLOW;
      followTimer = setTimeout(endFollow, FOLLOW);
    }

    // A late follow-up timer must not admit any callback past its window.
    function late() {
      if (expired()) return true;
      if (follow && !follow.complete && now() >= follow.until) endFollow();
      return detached;
    }

    function endFollow() {
      if (followTimer !== null) clearTimeout(followTimer);
      followTimer = null;
      if (detached || !follow || follow.complete) return;
      endStall(follow, now(), false);
      follow.complete = true;
      maybeFinish();
    }

    function stopPlaying(stalled) {
      playing = false;
      baseline = null;
      var stamp = now();
      observations().forEach(function (observation) {
        if (stalled) beginStall(observation, stamp);
        else endStall(observation, stamp, false);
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
      // corresponding waiting event. For the first clock stall only, a late
      // callback whose media advance kept pace with wall time is not a stall.
      if (elapsed > 850) {
        var rate = video.playbackRate > 0 ? video.playbackRate : 1;
        beginStall(observation, previous.stamp, elapsed - advance * 1000 / rate > 850);
        observation.runStart = null;
      }
      endStall(observation, stamp, true);
      observation.moving = true;
      markActivation(observation === frames ? 'activationToMovingFrames' : 'activationToMovingClock', stamp);
      if (!observation.runStart) observation.runStart = elapsed > 850 ? sample : previous;
      observation.previous = sample;
      if (observation.milestone && stamp - observation.runStart.stamp >= 2000 &&
          position - observation.runStart.position >= 1.75) {
        observation.complete = true;
        markActivation(observation.milestone, stamp);
        if (observation === clock) startFollow(sample);
      }
    }

    function maybeFinish() {
      var clockDone = clock.complete && follow && follow.complete;
      if (detached || !legacyDone || !clockDone) return;
      if (frames.complete || !frameCallbacks) { detach(); return; }
      // Leave a single pending callback until the overall deadline if the
      // clock is healthy but the native decoder hasn't reported moving frames.
      video.removeEventListener('timeupdate', listeners.timeupdate, false);
    }

    function nextFrame() {
      if (detached || !frameCallbacks || frames.complete) return;
      try {
        frameHandle = video.requestVideoFrameCallback(function (timestamp, info) {
          frameHandle = null;
          if (late()) return;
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
        // A reload closes any stall unobserved, like a pause, and starts none.
        stopPlaying(false);
        seeking = false;
        metadata = false;
      },
      loadedmetadata: function () {
        markLegacy('loadedmetadata');
        markActivation('activationToMetadata', now());
        metadata = true;
      },
      canplay: function () {
        if (seekEnded) markActivation('activationToPostSeekReady', now());
      },
      playing: function () {
        markLegacy('playing');
        if (seekEnded) markActivation('activationToPostSeekPlaying', now());
        playing = true;
        baseline = seeking || video.seeking ? null : video.currentTime;
      },
      seeking: function () {
        if (!seekStarted) markActivation('activationToSeekStart', now());
        seekStarted = true;
        seeking = true;
        baseline = null;
        observations().forEach(resetRun);
      },
      seeked: function () {
        markLegacy('seeked');
        if (seekStarted && !seekEnded) {
          seekEnded = true;
          markActivation('activationToSeekEnd', now());
          // Native playback may already be ready when the seek completes.
          if (video.readyState >= 3) markActivation('activationToPostSeekReady', now());
        }
        seeking = false;
        baseline = playing ? video.currentTime : null;
        observations().forEach(resetRun);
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
        if (follow && !follow.complete) observe(follow, position, null, stamp);
        maybeFinish();
      }
    };

    function detach() {
      if (detached) return;
      detached = true;
      clearTimeout(timeout);
      if (followTimer !== null) clearTimeout(followTimer);
      followTimer = null;
      // A late timer or detach never counts stall time past the limit.
      var stamp = Math.min(now(), activation + LIMIT);
      observations().forEach(function (observation) { endStall(observation, stamp, false); });
      if (frameHandle !== null) {
        try { video.cancelVideoFrameCallback(frameHandle); } catch (err) { /* Already canceled. */ }
        frameHandle = null;
      }
      Object.keys(listeners).forEach(function (name) {
        video.removeEventListener(name, listeners[name], false);
      });
    }

    // The player attached its source: the relay (1) or the direct URL (0).
    detach.sourceAttached = function (relay) {
      if (late() || record.activationToSourceAttach !== null) return;
      markActivation('activationToSourceAttach', now());
      record.sourceRelay = relay ? 1 : 0;
    };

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
      var handler = listeners[name];
      listeners[name] = function () { if (!late()) handler(); };
      video.addEventListener(name, listeners[name], false);
    });
    timeout = setTimeout(function () { record.timedOut = 1; detach(); }, Math.max(0, activation + LIMIT - started));
    nextFrame();
    return detach;
  };
}(App));
