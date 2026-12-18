/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (A) {
  'use strict';

  function open(url, container, onReady, fastStart, warmSeconds) {
    if (!window.webOS || !window.webOS.service || (container !== 'mkv' && container !== 'mp4')) {
      onReady(null);
      return;
    }
    var request, canceled = false, ready = false;
    var deadline = setTimeout(fail, 6000);
    function close() {
      canceled = true;
      clearTimeout(deadline);
      if (request) request.cancel();
    }
    function fail(result) {
      if (canceled || ready) return;
      var reason = result && result.reason;
      A.log('VOD relay skipped' + (reason && /^(?:[A-Z_]{3,20}|upstream HTTP \d{3}|invalid range|no redirect|unavailable)$/.test(reason) ? ': ' + reason : ''));
      close();
      onReady(null);
    }
    request = window.webOS.service.request('luna://io.github.ftanborn.velvo.stream', {
      method: 'open',
      parameters: {url: url, container: container, userAgent: navigator.userAgent, fastStart: !!fastStart, warmSeconds: warmSeconds},
      subscribe: true,
      onSuccess: function (result) {
        if (canceled) return;
        if (result.event === 'buffered') {
          A.log('VOD prepared buffer used');
          return;
        }
        if (result.event === 'resumed') {
          A.log('VOD relay refreshed the media URL and continued');
          return;
        }
        if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}$/.test(result.url || '')) { fail(); return; }
        if (ready) return;
        ready = true;
        clearTimeout(deadline);
        onReady(result.url, !!result.cacheHit, result.container, result.frontIndexed);
      },
      onFailure: fail
    });
    return close;
  }

  // One short-lived preparation can be transferred from browsing to playback.
  // Canceling the old screen must never close the player's subscription.
  var warm;
  A.warmVod = function (url, seconds, callback) {
    if (warm) warm.stop();
    var job = warm = {}, timer, cancelScan, closeRelay, consumer, local, hit, kind, frontIndexed, handedOff;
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
        consumer(local, hit, kind, frontIndexed);
      } else {
        if (!local) close();
        callback(tracks);
      }
    }
    job.url = url;
    job.stop = close;
    job.claim = function (cb) {
      warm = null;
      clearTimeout(timer);
      consumer = cb;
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
    closeRelay = open(url, 'mp4', function (source, reused, container, front) {
      if (job.closed) return;
      local = source;
      hit = reused;
      kind = container;
      frontIndexed = front;
      if (!source || consumer) { deliver(null); return; }
      cancelScan = A.readRelayTracks(source, kind, function (tracks) {
        if (job.closed) return;
        if (tracks.status === 'tamam') {
          tracks.frontIndex = tracks.container === 'mp4' && frontIndexed !== false;
          A.rememberProbe(url, tracks);
          deliver(tracks);
        } else deliver(null);
      });
    }, true, seconds);
    return function () { if (warm === job) close(); };
  };

  A.openVodRelay = function (url, container, onReady, fastStart, resumeAt) {
    if (warm && warm.url === url) return warm.claim(onReady);
    if (warm) warm.stop();
    return open(url, container, onReady, fastStart, resumeAt || undefined);
  };
}(App));
