/* SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * One small JPEG of the paused picture, decoded from compressed video that
 * native playback already received through Velvo's own relay. Nothing is read
 * from the screen or the video element and nothing is requested from the
 * provider. When the right bytes are missing or anything is uncertain there
 * is no picture, never a nearby one.
 *
 * The player is the only caller, for scene facts, and it owns consent: arm()
 * may only be called for a viewer who agreed to video being kept in memory on
 * the TV, which is off unless allowed. Sending a picture anywhere is a
 * separate question, which this file knows nothing about. See
 * docs/relay-frame.md.
 *
 *   session = A.relayFrame.arm(source, isCurrent, onEnd, before)     or null
 *   cancel = session.capture(seconds, stillPausedAtTarget, done)
 *   session.stop()
 *
 * isCurrent has to cover the relay, the account and profile, the title, copy
 * and tracks and the load, and be false for good once any of them changed.
 * remote, if given, says where a picture that this TV cannot decode may be made
 * from the kept video, or null if nowhere. It is asked for each one, and it is
 * the caller's permission for that. The video goes there from the service. It
 * never comes here, and only the finished JPEG comes back.
 * done gets one answer, a picture or null, unless the question was canceled
 * or is out of date by then. It is never called before capture returned.
 * onEnd, if given, is told once if the service keeps nothing (any more):
 * 'reset' after the origin broke off, when arming again makes sense, or null.
 * It is not told of stop() or of a guard that no longer holds.
 *
 * before, if given, is the session this one follows, under one permission that
 * went on without a gap. It is stopped here at once. The service hears of that
 * only after it answered the new one, whatever order messages arrive in. Until
 * a subscription is canceled with no other after it, the service may keep the
 * index it put together, and nothing else (service/frame-session.js).
 *
 * A finished picture is handed over only after the service said that its arm
 * and question still count. What the service has to tell may arrive late, so
 * silence from it proves nothing.
 *
 * window.__velvoFrames holds what became of the last few sessions, for a look
 * at it on a TV: fixed words and counts, no address, title, time or picture.
 * Nothing reads it, stores it or sends it.
 */
(function (A) {
  'use strict';

  var SOURCE = /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}$/;
  var ARM_MS = 4000, REPLY_MS = 3000, CONFIRM_MS = 1000, CAPTURE_MS = 8000;
  var STILL_MS = 9500, REMOTE_MS = 11000;   // from a Mac, which the service gives 9 s
  var MAX_UNITS = 360, MAX_BYTES = 8388608, MAX_PART = 262144, MAX_CONFIG = 4096;
  var MAX_WIDTH = 4096, MAX_HEIGHT = 2304;
  var MAX_QUEUE = 8, FEED_MS = 4;           // chunks inside the decoder, and how soon to look again
  // What a receiver takes: the shape is kept, and both the bytes and the
  // same as a data URL have to fit. Larger is no picture, never a worse one.
  var WIDTH = 320, HEIGHT = 180, QUALITY = 0.8, MAX_JPEG = 71680, MAX_URL = 98304, URL_HEAD = 'data:image/jpeg;base64,'.length;

  function whole(value, most) {
    return typeof value === 'number' && value >= 0 && value <= most && Math.floor(value) === value;
  }

  // Every session: {state, reason, proof, pictures, misses, work, offered}.
  // state is asked, armed, refused, silent, ended or stopped, reason why the
  // service refused or ended it, proof what the service says of the origin's
  // answers (proofOf in service/vod-relay.js), and misses how often there was
  // no picture, by reason. work is what the service says of keeping the video
  // of a Matroska file, as of the arm or of its end (summary() in
  // service/frame-capture.js): where it ended (stage) and, for 'load', which
  // limit, and counts and milliseconds. offered is how often the video of an
  // HEVC picture began to leave for the Mac, whatever became of it there.
  // pictures counts those the service confirmed, not what the panel showed.
  var RECORDS = 8, REASONS = 24, WORD = /^[a-z][a-z-]{0,23}$/;
  var PROOF = ['basis', 'tag', 'index', 'resource', 'answer'];
  var WORK = ['ageMs', 'calls', 'limited', 'slow', 'stepped', 'waited', 'deferred', 'setups', 'maxPending', 'kept', 'cpuMs', 'maxMs', 'setupMs', 'maxLagMs', 'lastMs', 'lastSteps', 'windowMs', 'extraMs'];
  var STAGE = /^(?:setup|follow|look)$/, LIMIT = /^(?:steps|time|budget|lag|pending|behind)$/;
  function word(value) { return typeof value === 'string' && WORD.test(value) ? value : null; }
  function one(value, kind) { return typeof value === 'string' && kind.test(value) ? value : null; }
  function workOf(value) {
    if (!value || typeof value !== 'object') return null;
    var out = {stage: one(value.stage, STAGE), limit: one(value.limit, LIMIT)};
    WORK.forEach(function (name) { out[name] = whole(value[name], 1e9) ? value[name] : null; });
    return out;
  }
  function record(quiet) {
    var entry = {state: 'asked', reason: null, proof: null, pictures: 0, misses: {}, work: null, offered: 0};
    if (quiet) return entry;
    var list = window.__velvoFrames = Array.isArray(window.__velvoFrames) ? window.__velvoFrames : [];
    list.push(entry);
    if (list.length > RECORDS) list.splice(0, list.length - RECORDS);
    return entry;
  }
  function noteState(entry, state, result) {
    entry.state = state;
    if (!result) return;
    entry.reason = word(result.reason);
    entry.work = workOf(result.work);
    if (!result.proof || typeof result.proof !== 'object') return;
    entry.proof = {};
    PROOF.forEach(function (name) { entry.proof[name] = word(result.proof[name]); });
  }
  function noteMiss(entry, reason) {
    var name = word(reason) || 'unknown', known = Object.prototype.hasOwnProperty.call(entry.misses, name);
    if (known || Object.keys(entry.misses).length < REASONS) entry.misses[name] = (known ? entry.misses[name] : 0) + 1;
  }

  // Milliseconds of a clock that no one can set, or NaN without one.
  function now() {
    var clock = window.performance;
    return clock && typeof clock.now === 'function' ? clock.now() : NaN;
  }

  // One message to the service. done(result) comes once, with null for a
  // failure or silence, and refused(reply), if given, right before that for a
  // failure. Returns cancel. The request object is held here: the webOS
  // library keeps only one of those made in the same millisecond, and a
  // collected one never answers.
  function ask(method, parameters, wait, subscribe, done, refused) {
    var request = null, over = false, timer = setTimeout(function () { finish(null); }, wait);
    function close() {
      over = true;
      clearTimeout(timer);
      if (request) request.cancel();
      request = null;
    }
    function finish(result) {
      if (over) return;
      if (subscribe && result) { clearTimeout(timer); done(result); return; }
      close();
      done(result);
    }
    try {
      request = window.webOS.service.request('luna://io.github.ftanborn.velvo.stream', {
        method: method, parameters: parameters, subscribe: subscribe, onSuccess: finish,
        onFailure: function (reply) { if (!over && refused) refused(reply); finish(null); }
      });
      if (over && request) request.cancel();
    } catch (e) { setTimeout(function () { finish(null); }, 0); }
    return close;
  }

  function bytesOf(text, most) {
    if (typeof text !== 'string' || text.length > Math.ceil(most / 3) * 4) return null;
    var raw;
    try { raw = window.atob(text); } catch (e) { return null; }
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  // The first reply describes the whole answer. Null unless all of it fits.
  function plan(reply) {
    var sizes = reply.sizes, stamps = reply.stamps, total = 0, ends = [], config = bytesOf(reply.description, MAX_CONFIG);
    if (!config || !/^avc1\.[0-9a-f]{6}$/i.test(reply.codec || '') || !Array.isArray(sizes) || !Array.isArray(stamps) ||
        !sizes.length || sizes.length > MAX_UNITS || stamps.length !== sizes.length ||
        !whole(reply.width, MAX_WIDTH) || !whole(reply.height, MAX_HEIGHT) || reply.width < 16 || reply.height < 16 ||
        !whole(reply.bytes, MAX_BYTES) || !whole(reply.partBytes, MAX_PART) || !reply.partBytes ||
        reply.parts !== Math.ceil(reply.bytes / reply.partBytes) || typeof reply.seconds !== 'number' || !isFinite(reply.seconds)) return null;
    for (var i = 0; i < sizes.length; i++) {
      if (!whole(sizes[i], MAX_BYTES) || !sizes[i] || typeof stamps[i] !== 'number' || Math.floor(stamps[i]) !== stamps[i]) return null;
      total += sizes[i];
      ends.push(total);
    }
    var order = stamps.slice().sort(function (a, b) { return a - b; });
    for (i = 1; i < order.length; i++) if (order[i] === order[i - 1]) return null;
    if (total !== reply.bytes || order.indexOf(reply.target) < 0) return null;
    return {codec: reply.codec, config: config, width: reply.width, height: reply.height, ends: ends, stamps: stamps, order: order,
      target: reply.target, seconds: reply.seconds, bytes: total, parts: reply.parts, partBytes: reply.partBytes};
  }

  // Decodes in the order given, from the first picture through the wanted
  // one, and keeps that one only. Every picture has to come out, in the order
  // it is shown. done(frame or null) comes once, unless stop() came first.
  // The receiver closes the frame.
  function decoding(job, done) {
    var data = new Uint8Array(job.bytes), received = 0, next = 0, seen = 0, kept = null, over = false, timer = null, decoder = null, flushing = false;
    function stop() {
      if (over) return;
      over = true;
      clearTimeout(timer);
      data = null;
      if (kept) kept.close();
      kept = null;
      if (decoder && decoder.state !== 'closed') try { decoder.close(); } catch (e) { /* gone */ }
      decoder = null;
    }
    function finish(good) {
      if (over) return;
      var frame = good ? kept : null;
      if (good) kept = null;
      stop();
      done(frame);
    }
    function output(frame) {
      // One that arrives after the end has no other owner.
      if (over || frame.timestamp !== job.order[seen]) { frame.close(); finish(false); return; }
      seen++;
      if (frame.timestamp !== job.target) { frame.close(); return; }
      kept = frame;
      if (frame.displayWidth !== job.width || frame.displayHeight !== job.height) finish(false);
    }
    function feed() {
      timer = null;
      if (over) return;
      try {
        while (next < job.ends.length && job.ends[next] <= received && decoder.decodeQueueSize < MAX_QUEUE) {
          decoder.decode(new window.EncodedVideoChunk({type: next ? 'delta' : 'key', timestamp: job.stamps[next],
            data: data.subarray(next ? job.ends[next - 1] : 0, job.ends[next])}));
          if (over) return;
          next++;
        }
        if (next === job.ends.length) {
          if (flushing) return;
          flushing = true;
          data = null;                      // each chunk had a copy of its own
          decoder.flush().then(function () { finish(!!kept && seen === job.order.length); }, function () { finish(false); });
        } else if (job.ends[next] <= received) timer = setTimeout(feed, FEED_MS);
      } catch (e) { finish(false); }
    }
    return {
      start: function () {
        try {
          decoder = new window.VideoDecoder({output: output, error: function () { finish(false); }});
          decoder.configure({codec: job.codec, description: job.config, codedWidth: job.width, codedHeight: job.height});
        } catch (e) { finish(false); }
      },
      push: function (bytes) {
        if (over) return;
        data.set(bytes, received);
        received += bytes.length;
        if (!timer) feed();
      },
      stop: stop
    };
  }

  function fits(size) { return size > 4 && size <= MAX_JPEG && URL_HEAD + Math.ceil(size / 3) * 4 <= MAX_URL; }

  // Draws a frame small, closes it and gives its JPEG to done, or null.
  // Returns stop, after which nothing comes.
  function encoding(frame, done) {
    var over = false, canvas = null, width, height;
    function finish(jpeg) {
      if (over) return;
      stop();
      done(jpeg, width, height);
    }
    function stop() {
      over = true;
      if (canvas) canvas.width = canvas.height = 0;
      canvas = null;
    }
    try {
      var scale = Math.min(1, WIDTH / frame.displayWidth, HEIGHT / frame.displayHeight);
      width = Math.max(1, Math.round(frame.displayWidth * scale));
      height = Math.max(1, Math.round(frame.displayHeight * scale));
      canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(frame, 0, 0, width, height);
      frame.close();
      frame = null;
      canvas.toBlob(function (blob) {
        if (over) return;
        if (!blob || blob.type !== 'image/jpeg' || !fits(blob.size)) { finish(null); return; }
        var reader = new window.FileReader();
        reader.onerror = function () { finish(null); };
        reader.onload = function () {
          var jpeg = new Uint8Array(reader.result), n = jpeg.length;
          var good = !over && fits(n) && jpeg[0] === 255 && jpeg[1] === 216 && jpeg[n - 2] === 255 && jpeg[n - 1] === 217;
          if (!good) jpeg.fill(0);           // no one gets it
          finish(good ? jpeg : null);
        };
        reader.readAsArrayBuffer(blob);
      }, 'image/jpeg', QUALITY);
    } catch (e) {
      if (frame) frame.close();
      setTimeout(function () { finish(null); }, 0);
    }
    return stop;
  }

  // The bytes belong to whoever got the picture, and to no one else.
  // dispose() wipes them. Stopping the session does not.
  function picture(jpeg, width, height, seconds) {
    var out = {jpeg: jpeg, width: width, height: height, ptsSeconds: seconds, dispose: function () {
      if (out.jpeg) out.jpeg.fill(0);
      out.jpeg = null;
    }};
    return out;
  }

  function able() {
    return !!(window.webOS && window.webOS.service && window.VideoDecoder && window.EncodedVideoChunk && window.FileReader &&
      window.HTMLCanvasElement && window.HTMLCanvasElement.prototype.toBlob);
  }

  // Asks the service to keep the video that playback receives from here on.
  // Returns at once: playback never waits for the answer. Null when this can
  // not work here or is out of date already. quiet: only to let go of what the
  // service keeps, so no record of it.
  function arm(source, isCurrent, onEnd, before, quiet, remote) {
    var cancelBefore = before ? before.pass() : null;
    function letGo() {
      var cancel = cancelBefore;
      cancelBefore = null;
      if (cancel) cancel();
    }
    if (!SOURCE.test(source || '') || typeof isCurrent !== 'function' || !able()) { letGo(); return null; }
    var account = A.creds, profile = A.profileId;
    var stopped = false;                    // by the caller, or out of date
    var closed = false;                     // the service keeps nothing for it (any more)
    var elsewhere = false;                  // the pictures are for remote to make
    var token = null, ids = 0, active = null, cancelArm = null, log = null;

    function holds(guard) { try { return !!guard(); } catch (e) { return false; } }
    function current() {
      if (!stopped && (A.creds !== account || A.profileId !== profile || !holds(isCurrent))) stop();
      return !stopped;
    }
    function stop() {
      if (stopped) return;
      if (log && !closed) log.state = 'stopped';
      stopped = closed = true;
      if (active) active.end();
      letGo();
      if (cancelArm) cancelArm();
      token = null;
    }
    // Stops, but leaves it to the one who follows when the service hears of it.
    function pass() {
      var own = cancelArm, earlier = cancelBefore;
      cancelArm = cancelBefore = null;
      stop();
      return function () {
        if (earlier) earlier();
        if (own) own();
      };
    }

    function place() { try { return typeof remote === 'function' && remote() || null; } catch (e) { return null; } }
    var wanted = {relay: source};
    if (!current()) return null;
    if (place()) wanted.hevc = true;
    log = record(quiet === true);
    cancelArm = ask('frames', wanted, ARM_MS, true, function (result) {
      letGo();
      if (closed) return;
      if (result && result.event === 'armed' && !token && /^[a-f0-9]{32}$/.test(result.arm || '')) {
        token = result.arm;
        elsewhere = result.remote === true;
        noteState(log, 'armed', result);
        if (active) active.go();
        return;
      }
      if (result) { log.state = 'ended'; log.reason = word(result.reason); log.work = workOf(result.work) || log.work; }
      else if (log.state === 'asked') log.state = 'silent';
      closed = true;
      token = null;
      if (active) active.fail();
      // Canceled last: with no other session after it, that ends it all.
      try {
        if (typeof onEnd === 'function' && current()) onEnd(result && result.event === 'end' && result.reason === 'reset' ? 'reset' : null);
      } finally { if (cancelArm) cancelArm(); }
    }, function (reply) { noteState(log, 'refused', reply); });
    if (closed && cancelArm) cancelArm();

    // A question works until it has a picture the service confirmed, which is
    // handed over at once, or until it fails, which queues a null. It stays the
    // active one until then, so that whatever ends the arm or replaces the
    // question also reaches a picture that waits for its confirmation.
    function capture(seconds, stillPausedAtTarget, done) {
      var id = ++ids, over = false, closing = null, silent = false, outcome = null, asked = false, collecting = false, timer = null;
      var cancelAsk = null, decoder = null, stopEncoding = null, job = null, made = null;
      if (active) active.fail();            // the newest question counts, the one before gets null

      // Lets go of all work, whatever state it is in.
      function clean() {
        over = true;
        clearTimeout(timer);
        if (cancelAsk) cancelAsk();
        if (decoder) decoder.stop();
        if (stopEncoding) stopEncoding();
        // The service still holds video for this answer.
        if (collecting && token) ask('frame', {arm: token, id: id, drop: true}, REPLY_MS, false, function () {});
        if (made) made.dispose();
        cancelAsk = decoder = stopEncoding = job = made = null;
        collecting = false;
      }
      function wipe() { if (outcome) outcome.dispose(); outcome = null; }
      // Closed without an answer: canceled, stopped or out of date.
      function end() {
        if (!over) clean();
        silent = true;
        clearTimeout(closing);
        wipe();
        if (active === self) active = null;
      }
      // Both guards are the caller's and may do anything, stop() included.
      function valid() {
        if (!silent && current() && holds(stillPausedAtTarget) && !silent) return true;
        end();
        return false;
      }
      function working() { return !over && valid() && !over; }
      // Asked again here, since anything may have happened by now. The picture
      // has to be of this arm and still the newest question. If not, one that
      // still holds gets null.
      function deliver() {
        if (!valid()) return;
        if (closed || active !== self) wipe();
        var result = outcome;
        outcome = null;
        silent = true;                      // answered: cancel has nothing left to do
        if (active === self) active = null;
        if (result) log.pictures++;
        done(result);
      }
      function fail() {
        if (over) { wipe(); return; }
        clean();
        closing = setTimeout(deliver, 0);
      }

      // The picture is ready. The service has the last word on it, and a yes
      // hands it over at once: nothing is queued after that. The yes holds for
      // the moment it was given. If the service has to take it back while it is
      // on its way, nobody here can know, so it may not take long. A timer alone
      // would not do: after the page stood still, a late reply may come first.
      function confirm(result) {
        var asked = now();
        made = result;
        cancelAsk = ask('frame', {arm: token, id: id, confirm: true}, CONFIRM_MS, false, function (reply) {
          cancelAsk = null;
          if (!working()) return;
          var took = now() - asked;
          if (!(took >= 0 && took <= CONFIRM_MS)) reply = null; // as if none had come
          if (!reply || reply.status !== 'confirmed' || reply.id !== id) { noteMiss(log, reply ? 'unconfirmed' : 'silent'); fail(); return; }
          outcome = made;
          made = null;
          clean();
          deliver();
        });
      }

      function collect(parameters, part) {
        parameters.arm = token;
        parameters.id = id;
        collecting = true;                  // from here on the service may hold an answer
        cancelAsk = ask('frame', parameters, REPLY_MS, false, function (reply) {
          cancelAsk = null;
          if (!working()) return;
          if (reply && reply.status === 'miss') collecting = false;
          if (!reply || reply.status !== 'hit' || reply.id !== id || reply.part !== part) { noteMiss(log, reply ? reply.reason : 'silent'); fail(); return; }
          if (!part) job = plan(reply);
          var bytes = job && bytesOf(reply.data, job.partBytes);
          if (!bytes || bytes.length !== Math.min(job.partBytes, job.bytes - part * job.partBytes)) { fail(); return; }
          if (part === job.parts - 1) collecting = false;
          if (!part) {
            var wanted = job;
            decoder = decoding(wanted, function (frame) {
              if (!frame) { noteMiss(log, 'decoder'); fail(); return; }
              if (!working()) { frame.close(); return; }
              stopEncoding = encoding(frame, function (jpeg, width, height) {
                if (!jpeg) { noteMiss(log, 'jpeg'); fail(); return; }
                var result = picture(jpeg, width, height, wanted.seconds);
                if (working()) confirm(result); else result.dispose();
              });
            });
            decoder.start();
          }
          if (over) return;
          decoder.push(bytes);
          if (!over && part < job.parts - 1) collect({part: part + 1}, part + 1);
        });
      }
      // The same picture, made by the Mac. The service checks who that is and
      // that it is of this very moment.
      function fromElsewhere() {
        var to = place(), parameters = {arm: token, id: id, seconds: seconds}, reason = 'silent', end = null, got = false;
        if (!to) { noteMiss(log, 'unpermitted'); fail(); return; }
        ['host', 'port', 'name', 'ca', 'token', 'binding', 'video'].forEach(function (key) { parameters[key] = to[key]; });
        end = ask('sceneStill', parameters, STILL_MS, true, function (reply) {
          got = true;
          cancelAsk = null;
          if (end) end();
          if (reply && reply.still) log.offered++;
          if (!working()) return;
          var still = reply && reply.still, jpeg = still && bytesOf(still.jpeg, MAX_JPEG), n = jpeg ? jpeg.length : 0;
          if (!jpeg || !fits(n) || jpeg[0] !== 255 || jpeg[1] !== 216 || jpeg[n - 2] !== 255 || jpeg[n - 1] !== 217 || !whole(still.width, WIDTH) || !whole(still.height, HEIGHT) ||
              !still.width || !still.height || typeof still.seconds !== 'number' || !(still.seconds >= 0 && still.seconds <= seconds)) { noteMiss(log, reply ? 'jpeg' : reason); fail(); return; }
          confirm(picture(jpeg, still.width, still.height, still.seconds));
        }, function (reply) {
          reason = reply && reply.reason;
          if (reply && reply.offered === true) log.offered++;
        });
        if (got) end(); else if (!over) cancelAsk = end;
      }
      function go() {
        if (asked || !working()) return;
        asked = true;
        if (elsewhere) { fromElsewhere(); return; }
        collect({seconds: seconds}, 0);
      }

      var self = active = {go: go, fail: fail, end: end};
      if (typeof done !== 'function' || typeof stillPausedAtTarget !== 'function') { end(); return function () {}; }
      timer = setTimeout(fail, elsewhere ? REMOTE_MS : CAPTURE_MS);
      if (!valid()) return end;
      if (closed || typeof seconds !== 'number' || !isFinite(seconds) || seconds < 0) fail();
      else if (token) go();
      return end;
    }

    return {capture: capture, stop: stop, pass: pass};
  }

  A.relayFrame = {arm: arm, supported: able};
}(App));
