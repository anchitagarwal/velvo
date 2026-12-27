/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (A) {
  'use strict';

  // The native decoder samples frames while paused. The original position
  // remains the resume point until the viewer confirms the destination.
  A.createScrubber = function (v, panel, update) {
    var target = null, key, start, last, advanced, previewAt, resume;
    var timer, origin, left;
    var asked, retried; // the last preview request of this hold
    var attempted = false; // whether this scrub asked for any preview
    var frame = panel.querySelector('.frame-time');
    var label = panel.querySelector('.destination');

    function reset() {
      clearTimeout(timer);
      key = target = null;
      origin = asked = null;
      v.classList.remove('scrubbing');
      v.style.left = '';
      panel.classList.add('hidden');
      frame.textContent = '';
    }

    function finish(cancel) {
      if (target === null) return;
      var to = cancel ? origin : target, play = !cancel || resume;
      reset();
      update(to);
      if (!v.error && isFinite(v.duration)) {
        if (Math.abs(v.currentTime - to) > 0.1) v.currentTime = to;
        if (play) v.play();
      }
    }

    function sample(now, force) {
      // Never stack preview requests or issue one per key repeat. A target the
      // decoder missed or ignored gets one more request per hold.
      var again = target === asked;
      if (!v.seeking && (force || now - previewAt >= 1500) && Math.abs(v.currentTime - target) > 0.1 && !(again && retried)) {
        previewAt = now;
        asked = target;
        retried = again;
        attempted = true; // also if the request is ignored or refused
        v.currentTime = target;
      }
      frame.textContent = v.seeking ? '…' : A.fmtTime(v.currentTime);
    }

    function step(direction, code) {
      if (v.error || !isFinite(v.duration) || !(v.duration > 0)) return;
      var now = Date.now();
      var held = code && code === key && now - last < 750;
      key = code;
      last = now;
      if (!held) { start = now; asked = null; }
      var elapsed = now - start;
      var size = elapsed >= 8000 ? 300 : elapsed >= 5000 ? 120 : elapsed >= 2500 ? 60 : elapsed >= 1000 ? 30 : 10;
      if (held && (elapsed < 400 || now - advanced < 260)) return;
      clearTimeout(timer);
      advanced = now;
      if (target === null) {
        origin = target = v.currentTime;
        resume = !v.paused;
        attempted = false;
        v.pause();
        v.classList.add('scrubbing');
        previewAt = -Infinity;
      }
      var from = target;
      target = Math.max(0, Math.min(v.duration - 3, from + direction * size));
      update(target);
      left = Math.round(Math.max(70, Math.min(1530, 70 + 1780 * target / v.duration - 160)));
      v.style.left = panel.style.left = left + 'px';
      panel.classList.remove('hidden');
      label.textContent = A.fmtTime(target) + '   ' + (direction > 0 ? '+' : '−') +
        (size < 60 ? size + 's' : size / 60 + 'm');
      if (held) sample(now);
      // Settle the preview on the exact target even when keyup is missing.
      timer = setTimeout(settle, 350);
    }

    function settle() {
      if (target === null || v.error) return;
      if (v.seeking) { timer = setTimeout(settle, 250); return; }
      sample(Date.now(), true);
    }

    return {
      step: step,
      pending: function () { return target !== null; },
      origin: function () { return origin; },
      destination: function () { return target; },
      previewAttempted: function () { return attempted; },
      ready: function () { if (target !== null) frame.textContent = A.fmtTime(v.currentTime); },
      release: function (code) {
        if (!key || key !== code) return;
        key = null;
        clearTimeout(timer);
        timer = setTimeout(settle, 180);
      },
      finish: function () { finish(false); },
      cancel: function () { finish(true); },
      reset: reset
    };
  };
}(App));
