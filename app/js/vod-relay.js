/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (A) {
  'use strict';

  function byteCount(value) {
    return typeof value === 'number' && isFinite(value) && value >= 0 && value <= 9007199254740991 && Math.floor(value) === value;
  }

  function indexDiagnostics(result) {
    var out = {};
    if (typeof result.partialCacheHit === 'boolean') out.partialCacheHit = result.partialCacheHit ? 1 : 0;
    if (byteCount(result.indexTotalBytes)) out.indexTotalBytes = result.indexTotalBytes;
    if (byteCount(result.indexInitialBytes) && byteCount(result.indexTotalBytes) && result.indexInitialBytes <= result.indexTotalBytes) {
      out.indexInitialBytes = result.indexInitialBytes;
    }
    if (byteCount(result.mediaTotalBytes)) out.mediaTotalBytes = result.mediaTotalBytes;
    return out;
  }

  var MILESTONES = ['indexDemand', 'indexFillStart', 'indexFilled', 'resumeDemand', 'resumeAccepted', 'preparedEnd', 'preparedStall',
    'indexServeStart', 'indexServed', 'refillDemand', 'refillStart', 'refillFirstByte'];
  // Subscription attempts are reported whether or not they succeed, unlike
  // request and ready, which belong to the successful subscription only.
  var ATTEMPTS = {attempt: true, timeout: true, failure: true, claim: true};

  function startupStamp() {
    return A.startupNow ? A.startupNow() : null;
  }

  function currentStartup() {
    var entry = A.router && A.router.top && A.router.top();
    var records = window.__velvoStartup;
    if (entry && entry.name === 'player' && Array.isArray(records)) return records[records.length - 1];
    return null;
  }

  function open(url, container, onReady, fastStart, warmSeconds, onInvalidResume, onMilestone, keepFrames) {
    if (!window.webOS || !window.webOS.service || (container !== 'mkv' && container !== 'mp4')) {
      onReady(null);
      return;
    }
    // Stamp this subscription's request now. It is reported only with its
    // own ready result, so a timed-out or replaced attempt never contributes.
    var request, canceled = false, ready = false, requested = startupStamp();
    var parameters = {url: url, container: container, userAgent: navigator.userAgent, fastStart: !!fastStart, warmSeconds: warmSeconds};
    if (keepFrames === true || keepFrames === 'hevc') parameters.frames = true;
    if (keepFrames === 'hevc') parameters.hevc = true;
    var deadline = setTimeout(function () { fail(null, true); }, 6000);
    if (onMilestone) onMilestone('attempt', requested);
    function close() {
      canceled = true;
      clearTimeout(deadline);
      if (request) request.cancel();
    }
    function fail(result, timedOut) {
      if (canceled || ready) return;
      var reason = result && result.reason;
      A.log('VOD relay skipped' + (reason && /^(?:[A-Z_]{3,20}|upstream HTTP \d{3}|invalid range|no redirect|unavailable)$/.test(reason) ? ': ' + reason : ''));
      if (onMilestone) onMilestone(timedOut === true ? 'timeout' : 'failure', startupStamp());
      close();
      if (timedOut === true) onReady(null, false, undefined, undefined, undefined, 'timeout');
      else onReady(null);
    }
    request = window.webOS.service.request('luna://io.github.ftanborn.velvo.stream', {
      method: 'open',
      parameters: parameters,
      subscribe: true,
      onSuccess: function (result) {
        if (canceled) return;
        if (result.event === 'buffered') {
          A.log('VOD prepared buffer used');
          if (ready && onMilestone) onMilestone('preparedHit', startupStamp());
          return;
        }
        if (result.event === 'startup') {
          if (ready && onMilestone && MILESTONES.indexOf(result.milestone) >= 0) onMilestone(result.milestone, startupStamp());
          return;
        }
        if (result.event === 'delivery') {
          if (ready && onMilestone && (result.phase === 'index' || result.phase === 'refill')) onMilestone('delivery:' + result.phase, startupStamp(), result);
          return;
        }
        if (result.event === 'resumed') {
          A.log('VOD relay refreshed the media URL and continued');
          return;
        }
        if (result.event === 'invalidResume') {
          if (ready && onInvalidResume && typeof result.resumeAt === 'number' && isFinite(result.resumeAt)) {
            onInvalidResume(result.resumeAt);
          }
          return;
        }
        if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}$/.test(result.url || '')) { fail(); return; }
        if (ready) return;
        ready = true;
        clearTimeout(deadline);
        if (onMilestone) {
          onMilestone('request', requested);
          onMilestone('ready', startupStamp());
        }
        onReady(result.url, !!result.cacheHit, result.container, result.frontIndexed, indexDiagnostics(result));
      },
      onFailure: fail
    });
    return close;
  }

  // Caption times of the built-in subtitle tracks, from the MKV index the
  // relay already holds. The relay never asks the provider for it. Calls
  // cb(status, lists) once: lists is empty unless status is 'ok', and
  // otherwise maps track numbers to {start, end} in seconds. Returns cancel.
  var TIMES_LIMIT = 1048576;
  function timeLists(result) {
    var lists = {};
    if (!result || !Array.isArray(result.tracks) || result.tracks.length > 32) return null;
    for (var i = 0; i < result.tracks.length; i++) {
      var track = result.tracks[i], times = track && track.times, list = [];
      if (!track || !byteCount(track.track) || !track.track || !Array.isArray(times) || !times.length || times.length % 2) return null;
      for (var j = 0; j < times.length; j += 2) {
        if (!byteCount(times[j]) || !byteCount(times[j + 1]) || times[j + 1] <= times[j]) return null;
        list.push({start: times[j] / 1000, end: times[j + 1] / 1000});
      }
      lists[track.track] = list;
    }
    return lists;
  }
  A.readRelaySubtitleTimes = function (source, cb) {
    var xhr = new XMLHttpRequest(), done = false;
    function finish(status, lists) {
      if (done) return;
      done = true;
      cb(status, lists || {});
    }
    function fail() { finish('missing'); }
    try {
      xhr.open('GET', source + '/subtitle-times', true);
      xhr.timeout = 5000;
      xhr.onprogress = function (e) { if (e.loaded > TIMES_LIMIT) { fail(); xhr.abort(); } };
      xhr.onerror = xhr.ontimeout = fail;
      xhr.onload = function () {
        if (done) return;
        var result = null, text = xhr.status === 200 ? xhr.responseText : '';
        if (text.length <= TIMES_LIMIT) try { result = JSON.parse(text); } catch (e) { /* not an answer */ }
        var lists = result && result.status === 'ok' ? timeLists(result) : null;
        if (lists) finish('ok', lists);
        else finish(result && /^(?:pending|no-tracks|no-times)$/.test(result.status) ? result.status : 'missing');
      };
      xhr.send();
    } catch (e) { fail(); }
    return function () { if (!done) { done = true; xhr.abort(); } };
  };

  // One short-lived preparation can be transferred from browsing to playback.
  // Canceling the old screen must never close the player's subscription.
  var warm;
  function resumeTarget(time) { return isFinite(time) && Number(time) > 30 ? Number(time) : 0; }
  // origin: the listing the scan is for, see A.scanOrigin.
  A.warmVod = function (url, seconds, callback, origin) {
    if (warm) warm.stop();
    var job = warm = {}, scan = A.startScan ? A.startScan(origin) : null, timer, cancelScan, closeRelay, consumer, invalidResume, local, hit, kind, frontIndexed, diagnostics, failure, handedOff;
    // Browsing milestones keep their original stamps until a matching
    // playback claim. The list is bounded, and only that claim receives them.
    var milestones = [], milestoneSink;
    function close() {
      if (warm === job) warm = null;
      clearTimeout(timer);
      if (cancelScan) cancelScan();
      if (closeRelay) closeRelay();
      job.closed = true;
    }
    function deliver(tracks) {
      if (job.closed) return;
      if (consumer) {
        if (handedOff) return;
        handedOff = true;
        consumer(local, hit, kind, frontIndexed, diagnostics, failure);
      } else {
        if (!local) close();
        callback(tracks);
      }
    }
    job.url = url;
    job.resumeAt = resumeTarget(seconds);
    job.stop = close;
    job.claim = function (cb, invalid, sink) {
      warm = null;
      clearTimeout(timer);
      consumer = cb;
      invalidResume = invalid;
      milestoneSink = sink;
      if (sink) {
        milestones.forEach(function (entry) { sink(entry[0], entry[1], entry[2]); });
        sink('claim', startupStamp());
      }
      milestones = [];
      // The native client can follow the metadata transfer already in flight.
      // A regular MP4 relay has no shared index buffer, so let the player
      // start its own metadata scan once playback has acquired the file.
      if (kind === 'mp4' && frontIndexed === false && cancelScan) {
        cancelScan();
        cancelScan = null;
      }
      if (local) deliver(null);
      return close;
    };
    timer = setTimeout(close, 60000);
    closeRelay = open(url, 'mp4', function (source, reused, container, front, metrics, reason) {
      if (job.closed) return;
      local = source;
      hit = reused;
      kind = container;
      frontIndexed = front;
      diagnostics = metrics;
      failure = reason;
      if (!source || consumer) { deliver(null); return; }
      cancelScan = A.readRelayTracks(source, kind, function (tracks) {
        if (job.closed) return;
        if (tracks.status === 'tamam') {
          tracks.frontIndex = tracks.container === 'mp4' && frontIndexed !== false;
          A.rememberProbe(url, tracks, scan);
          deliver(tracks);
        } else {
          if (A.noteScan) A.noteScan(tracks, scan);
          deliver(null);
        }
      });
    }, true, seconds, function (time) {
      if (!job.closed && invalidResume) invalidResume(time);
    }, function (name, stamp, values) {
      if (job.closed) return;
      if (consumer) { if (milestoneSink) milestoneSink(name, stamp, values); }
      else if (milestones.length < 16) milestones.push([name, stamp, values]);
    });
    return function () { if (warm === job) close(); };
  };

  // keepFrames: true only for a viewer who opted in to video being kept in
  // memory for A.relayFrame (docs/relay-frame.md). The service then begins
  // before the player can read. A relay prepared while browsing never has that
  // wish, so there keeping starts with arm(). 'hevc': the same for one who also
  // lets the Mac decode that (docs/relay-frame.md).
  A.openVodRelay = function (url, container, onReady, fastStart, resumeAt, onInvalidResume, keepFrames) {
    var record = currentStartup(), claimed = !!(warm && warm.url === url && warm.resumeAt === resumeTarget(resumeAt));
    var close, canceled = false, retried = false, account = A.creds, profile = A.profileId;
    // A relay opened for an account or profile that is no longer active is
    // closed, never retried and reported to no one.
    function stop() { canceled = true; if (close) close(); }
    function milestone(name, stamp, values) {
      if (canceled || !record || currentStartup() !== record) return;
      var method = ATTEMPTS[name] === true ? 'attempt' : name === 'delivery:index' || name === 'delivery:refill' ? 'delivery' : 'mark';
      if (typeof record[method] !== 'function') return;
      if (method === 'delivery') record.delivery(name.slice(9), values);
      else record[method](name, stamp);
    }
    function ready(source, hit, kind, front, diagnostics, failure) {
      if (canceled) return;
      if (A.creds !== account || A.profileId !== profile) { stop(); return; }
      // After a service wake-up timeout, give a saved MP4 resume one fresh
      // subscription before falling back to the ordinary native stream.
      if (!source && failure === 'timeout' && container === 'mp4' && resumeTarget(resumeAt) && !retried) {
        retried = true;
        claimed = false;
        if (close) close();
        A.log('VOD relay opening timed out; retrying');
        close = open(url, container, ready, fastStart, resumeAt, onInvalidResume, milestone, keepFrames);
        return;
      }
      // The browsing warm-up has no playback record until claimed. Attach
      // the sanitized snapshot only to the current consumer's startup.
      if (record && currentStartup() === record && source && kind === 'mp4') {
        var metrics = diagnostics || {};
        metrics.cacheHit = hit ? 1 : 0;
        metrics.warmClaim = claimed ? 1 : 0;
        if (typeof front === 'boolean') metrics.frontIndexed = front ? 1 : 0;
        record.mp4Relay = metrics;
      }
      if (!source) onReady(source);
      else onReady(source, hit, kind, front);
    }
    if (claimed) close = warm.claim(ready, onInvalidResume, milestone);
    else {
      if (warm) warm.stop();
      close = open(url, container, ready, fastStart, resumeAt || undefined, onInvalidResume, milestone, keepFrames);
    }
    return stop;
  };
}(App));
