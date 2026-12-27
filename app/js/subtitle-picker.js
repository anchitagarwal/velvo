/* SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Picks the downloaded subtitle that fits this very video best. Candidates
 * are downloaded one at a time, compared with the subtitle tracks inside the
 * video by A.subtitleSync and ranked by how well their captions line up with
 * them. This file downloads, stores and shows nothing itself: the player
 * supplies the requests, says when work may go on and applies the answer.
 *
 * Downloads count against the viewer's OpenSubtitles allowance, so there is a
 * limit for each copy (see external-subtitles.js) and for the time one
 * selection may take. Timing evidence comes first: without it a single file
 * is taken as the search ranked it, and nothing is claimed about its timing.
 */
(function (A) {
  'use strict';

  var AUTOMATIC = 3;              // downloads for a copy without being asked
  var REFERENCES = 4;             // built-in tracks compared with at most
  var MIN_CUES = 90, MIN_SPAN = 300; // as subtitle-sync.js requires
  var NEAR = 0.35;                // seconds between two starts of one line
  var AGREE = 0.4;                // between built-in tracks of one video
  var SIMILAR = 0.04;             // scores this close are equally good
  var SELECTION_MS = 90000;       // for one selection, without the time it is held
  var SPEND_MS = 60000;           // after this no further download starts
  var CHECK_MS = 15000;           // for one comparison
  var WAIT_MS = 3000, WAITS = 8;  // while the relay still reads the index

  // ---- timing evidence

  // Sorted caption starts, overlapping lines once.
  function starts(list, rate, shift) {
    var all = list.map(function (cue) { return cue.start * (rate || 1) - (shift || 0); }).filter(isFinite)
      .sort(function (a, b) { return a - b; });
    var last = -Infinity;
    return all.filter(function (time) {
      if (time - last < 0.2) return false;
      last = time;
      return true;
    });
  }

  function signature(list) { return starts(list).map(function (time) { return Math.round(time * 100); }).join(); }

  // The tracks without copies of the same timing. Files with many languages
  // often repeat one, and comparing it again proves nothing.
  function distinct(lists) {
    var seen = {};
    return lists.filter(function (list) {
      var key = signature(list), first = !seen[key];
      seen[key] = true;
      return first;
    });
  }

  function median(list) {
    list.sort(function (a, b) { return a - b; });
    return list[list.length >> 1];
  }

  // Pairs starts of two tracks one to one: for each pair its place in the
  // second track and the gap between them.
  function pair(own, other) {
    var pairs = [], i = 0, j = 0;
    while (i < own.length && j < other.length) {
      var gap = own[i] - other[j];
      if (Math.abs(gap) <= NEAR) pairs.push({at: j, gap: gap});
      if (gap <= NEAR) i++;
      if (gap >= -NEAR) j++;
    }
    return pairs;
  }

  // The share of the shorter track that is paired, and what chance gives.
  function share(pairs, own, other) { return pairs / Math.max(1, Math.min(own.length, other.length)); }
  function chance(other) { return 1 - Math.exp(-2 * NEAR * other.length / Math.max(1, other[other.length - 1] - other[0])); }

  // How well captions fit one built-in track once corrected, from 0 to 1, or
  // null when they do not: lines covered both ways, the weakest section, how
  // little the gap changes between sections and how small it is.
  function fit(own, other) {
    var pairs = pair(own, other), part = share(pairs.length, own, other);
    if (part < 0.45 || part < chance(other) + 0.2) return null;
    var count = Math.max(3, Math.min(10, Math.floor(other.length / 45))), size = other.length / count, sections = [], i;
    for (i = 0; i < count; i++) sections.push([]);
    pairs.forEach(function (p) { sections[Math.min(count - 1, Math.floor(p.at / size))].push(p.gap); });
    var weakest = 1, least = Infinity, most = -Infinity;
    sections.forEach(function (gaps) {
      weakest = Math.min(weakest, gaps.length / size);
      if (gaps.length < 8) return;
      var middle = median(gaps);
      least = Math.min(least, middle);
      most = Math.max(most, middle);
    });
    var change = most - least;
    if (!(change <= AGREE)) return null;
    var residual = median(pairs.map(function (p) { return Math.abs(p.gap); }));
    return 0.45 * 2 * pairs.length / (own.length + other.length) + 0.15 * weakest + 0.2 * (1 - change / AGREE) + 0.2 * (1 - residual / NEAR);
  }

  // The evidence for a match of A.subtitleSync over all references, or null.
  function evidence(cues, references, match) {
    var own = starts(cues, match.rate, match.tenths / 10), fits = [];
    references.forEach(function (list) {
      var value = fit(own, starts(list));
      if (value !== null) fits.push(value);
    });
    if (!fits.length) return null;
    return 0.85 * fits.reduce(function (a, b) { return a + b; }) / fits.length + 0.15 * fits.length / references.length;
  }

  function find(cues, references, duration, cb) {
    var done = false, cancel = null, timer = setTimeout(function () { finish({state: 'slow'}); if (cancel) cancel(); }, CHECK_MS);
    function finish(result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      cb(result);
    }
    cancel = A.subtitleSync.find(cues, references, duration, finish);
    return function () { done = true; clearTimeout(timer); cancel(); };
  }

  // Compares captions with the references. cb({state, tenths, rate, score}),
  // with the last three for 'match' only. Returns a function that cancels it.
  function check(cues, references, duration, cb) {
    return find(cues, references, duration, function (result) {
      var score = result.state === 'match' ? evidence(cues, references, result) : null;
      if (score === null) { cb({state: result.state === 'match' ? 'weak' : result.state}); return; }
      cb({state: 'match', tenths: result.tenths, rate: result.rate || 1, score: score});
    });
  }

  // The built-in tracks a candidate can be judged by, before anything is
  // downloaded: long enough, through the whole video, and not contradicting
  // each other. cb({state, lists}) with state 'ok', 'none', 'sparse' or
  // 'conflict'. Tracks that line up with each other form a group. Another
  // group counts against the largest only if its lines are the same at
  // another time, which A.subtitleSync tells. Returns cancel.
  function prepare(lists, duration, cb) {
    var known = isFinite(duration) && duration > 0, groups = [], cancel = null, stopped = false;
    var usable = distinct(lists).filter(function (list) {
      var times = starts(list), first = times[0], last = times[times.length - 1];
      return times.length >= MIN_CUES && last - first >= MIN_SPAN && !(known && (first > duration * 0.25 || last < duration * 0.75));
    }).sort(function (a, b) { return b.length - a.length; });
    if (!usable.length) { cb({state: lists.length ? 'sparse' : 'none'}); return function () {}; }
    usable.forEach(function (list) {
      var times = starts(list);
      var group = groups.filter(function (g) {
        return share(pair(times, g.times).length, times, g.times) >= Math.max(0.45, chance(g.times) + 0.2);
      })[0];
      if (group) group.lists.push(list); else groups.push({times: times, lists: [list]});
    });
    groups.sort(function (a, b) { return b.lists.length - a.lists.length; });
    var main = groups[0], kept = main.lists.slice(), next = 1;
    function other() {
      if (stopped) return;
      if (next >= groups.length || next >= REFERENCES) { cb({state: 'ok', lists: kept.slice(0, REFERENCES)}); return; }
      var group = groups[next++];
      cancel = find(group.lists[0], [main.lists[0]], duration, function (result) {
        var against = result.state === 'changes' || result.state === 'range' ||
          result.state === 'match' && (Math.abs(result.tenths) > AGREE * 10 || (result.rate || 1) !== 1);
        if (against && group.lists.length === main.lists.length) { cb({state: 'conflict'}); return; }
        if (!against) kept = kept.concat(group.lists);
        other();
      });
    }
    other();
    return function () { stopped = true; if (cancel) cancel(); };
  }

  // ---- ranking

  // The best of the matches, whatever order they were found in. Among those
  // about as good as the very best, one that plays at its own speed and
  // needs less correction wins, then the subtitle already in use, then the
  // better fit, then what the search said about them. order(a, b) compares
  // two rows of the search.
  function best(matches, order) {
    var top = Math.max.apply(null, matches.map(function (m) { return m.result.score; }));
    function converted(m) { return m.result.rate === 1 ? 0 : 1; }
    function moved(m) { var by = Math.abs(m.result.tenths); return by <= 3 ? 0 : by; }
    return matches.filter(function (m) { return m.result.score >= top - SIMILAR; }).sort(function (a, b) {
      return converted(a) - converted(b) || moved(a) - moved(b) || Number(!!a.row) - Number(!!b.row) ||
        Math.round(b.result.score * 100) - Math.round(a.result.score * 100) || order(a.row, b.row);
    })[0] || null;
  }

  // ---- one selection

  /*
   * run(on) works through one selection and calls on.done(outcome) once.
   *   mode            'auto', 'more' when the viewer asked for it, or
   *                   'review' to judge only the baseline, without a request
   *   duration        of the video in seconds
   *   baseline        {cues} of the subtitle in use, compared but not fetched
   *   spent           ids of the files downloaded for this copy so far
   *   known           ids of files at hand for another reason, not fetched
   *                   either and not counted
   *   releases        release names of files at hand whose id is unknown, ''
   *                   for one without a name. Results of that name are left
   *                   out. If one is not found, a download might repeat it:
   *                   nothing is downloaded then unless accepted is true
   *   limit           files that may be downloaded for it altogether
   *   references(cb)  cb(state, lists), 'pending' while they may still come
   *   search(cb)      cb(error, rows)
   *   download(row, cb, gate)  as A.externalSubtitle.download
   *   reserve(row), refund(row), held(), order(a, b)  see external-subtitles.js
   *   live()          false once the selection has lost its reason
   *   ready()         false while playback is not steady; it then waits for
   *                   resume(), and on.wait() is told
   *   keep(match)     the best file so far, so an interruption does not waste
   *                   it. Not called with a baseline, which stays usable.
   *   progress(state, number, of)
   * The requests return a function that cancels them. Outcomes:
   *   {state: 'match', pick, why}   pick is the best of all compared
   *   {state: 'unverified', pick, why}  taken without timing evidence
   *   {state: 'none', why}          and nothing to use
   *   {state: 'unavailable', why}   the viewer asked, but there is no evidence
   *   {state: 'mismatch', why}      a reviewed baseline does not fit
   *   {state: 'repeat', pick}       waits for the viewer, see releases
   * pick is {row, text, cues, result}, or the baseline with row null. why
   * tells why it stopped before trying more, or why there is no evidence.
   */
  function run(on) {
    var stopped = false, held = false, waiting = null, current = null, began = Date.now(), used = 0, deadline = null, waits = 0;
    var references = null, missing = '', rows = [], total = 0, matches = [], judged = {}, leader = null, slow = false, stage = '';
    // The time spent so far. The clock stands still while the selection is
    // held, since nothing is begun then.
    function elapsed() { return used + (held ? 0 : Date.now() - began); }
    function start() {
      began = Date.now();
      deadline = setTimeout(function () {
        abort();
        waiting = null;
        proceed(function () { settle('time'); });
      }, Math.max(0, SELECTION_MS - used));
    }
    function pause() {
      used = elapsed();
      held = true;
      clearTimeout(deadline);
    }

    function abort() {
      var step = current;
      current = null;
      if (step && step.cancel) step.cancel();
    }
    function stop() {
      if (stopped) return;
      stopped = true;
      clearTimeout(deadline);
      abort();
      waiting = references = rows = matches = null;
    }
    // Goes on only while the selection still has a reason and playback runs.
    function proceed(fn) {
      if (stopped) return;
      if (!on.live()) { stop(); return; }
      if (!held && !on.ready()) { pause(); on.wait(); }
      if (held) waiting = fn;
      else fn();
    }
    // One asynchronous step at a time. again is what to do if it is held
    // while it runs; without it the step goes on and its answer waits.
    function step(name, start, fn, again) {
      var mine = current = {again: again};
      stage = name;
      var cancel = start(function () {
        var answer = arguments;
        if (stopped || current !== mine) return;
        current = null;
        proceed(function () { fn.apply(null, answer); });
      });
      if (current === mine) mine.cancel = cancel;
    }
    function finish(outcome) {
      if (stopped) return;
      stop();
      on.done(outcome);
    }

    function look() {
      step('references', on.references, function (state, lists) {
        if (state === 'pending' && waits++ < WAITS) {
          on.progress('waiting');
          step('waiting', function (cb) { var timer = setTimeout(cb, WAIT_MS); return function () { clearTimeout(timer); }; }, look, look);
        } else if (state !== 'ok') without(state);
        else trust(lists);
      });
    }

    function trust(lists) {
      step('prepare', function (cb) { return prepare(lists, on.duration, cb); }, function (result) {
        if (result.state !== 'ok') { without(result.state); return; }
        references = result.lists;
        if (on.baseline) judge(on.baseline.cues, null, null); else search();
      }, function () { trust(lists); });
    }

    // No usable timing evidence.
    function without(why) {
      missing = why;
      if (on.mode === 'more') finish({state: 'unavailable', why: why});
      else if (on.mode === 'review') finish({state: 'unverified', pick: null, why: why});
      else search();
    }

    function search() {
      var left = references ? on.limit - on.spent.length : on.spent.length ? 0 : 1;
      if (left <= 0) { settle('spent'); return; }
      if (on.held()) { settle('limit'); return; }
      step('search', on.search, function (error, found) {
        if (error) { settle(on.held() ? 'limit' : 'error'); return; }
        var releases = on.releases || [];
        rows = found.filter(function (row) {
          return on.spent.indexOf(row.id) < 0 && (on.known || []).indexOf(row.id) < 0 && !(row.release && releases.indexOf(row.release) >= 0);
        }).slice(0, left);
        var unknown = releases.filter(function (name) { return !name || !found.some(function (row) { return row.release === name; }); });
        if (rows.length && unknown.length && !on.accepted) { finish({state: 'repeat', pick: leader}); return; }
        total = rows.length;
        next();
      });
    }

    function next() {
      if (!rows.length) { settle(''); return; }
      if (elapsed() >= SPEND_MS) { settle('time'); return; }
      if (on.held()) { settle('limit'); return; }
      var row = rows.shift();
      if (!on.reserve(row)) { settle('storage'); return; }
      if (references) on.progress('checking', total - rows.length, total);
      step('download', function (cb) { return on.download(row, cb, proceed); }, function (error, text, cues, answer) {
        answer = answer || {};
        if (error) {
          // Nothing was handed out, so the file may be tried another day.
          if (answer.refused && (answer.limited || answer.status !== 406)) {
            on.refund(row);
            settle(answer.limited ? 'limit' : 'key');
          } else if (answer.limited || answer.status === 429) settle('limit');
          // A bad file says nothing about the next one, a failing connection does.
          else if (!answer.status || answer.status >= 500) settle('error');
          else next();
          return;
        }
        if (references) judge(cues, row, text);
        else finish({state: 'unverified', pick: {row: row, text: text, cues: cues, result: null}, why: missing});
      });
    }

    // Compares a candidate, or the baseline without a row.
    function judge(cues, row, text) {
      var timing = signature(cues);
      function judgement(result) {
        judged[timing] = result;
        slow = slow || result.state === 'slow';
        if (result.state === 'match') {
          matches.push({row: row, text: text, cues: cues, result: result});
          var before = leader;
          leader = best(matches, on.order);
          if (leader !== before && !on.baseline) on.keep(leader);
        }
        if (row) { next(); return; }
        if (on.mode !== 'review') search();
        else if (leader || slow) settle('');
        else finish({state: 'mismatch', why: result.state});
      }
      if (judged[timing]) judgement(judged[timing]);
      else step('check', function (cb) { return check(cues, references, on.duration, cb); }, judgement, function () { judge(cues, row, text); });
    }

    function settle(why) {
      if (leader) { finish({state: 'match', pick: leader, why: why}); return; }
      // A comparison without an answer is no verdict on the file.
      if (slow) why = why || 'time';
      if (on.mode === 'review') finish({state: 'unverified', pick: null, why: why});
      else finish({state: 'none', why: why, checked: total - rows.length});
    }

    start();
    if (on.mode === 'auto' && on.spent.length >= on.limit) settle('spent');
    else proceed(look);
    return {
      stage: function () { return stage; },
      cancel: stop,
      // Waits for resume(). A comparison starts over then; a request already
      // sent is not repeated.
      hold: function () {
        if (stopped || held) return;
        pause();
        if (current && current.again) {
          var again = current.again;
          abort();
          waiting = again;
        }
      },
      resume: function () {
        if (stopped || !held) return;
        held = false;
        start();
        var fn = waiting;
        waiting = null;
        if (fn) proceed(fn);
      }
    };
  }

  A.subtitlePicker = {AUTOMATIC: AUTOMATIC, distinct: distinct, prepare: prepare, check: check, best: best, run: run};
}(App));
