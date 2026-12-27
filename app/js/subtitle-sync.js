/* SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Finds the fixed shift between downloaded captions and the subtitle tracks
 * inside the same video, or one standard speed conversion with a shift. It
 * compares only when captions start, so the languages may differ. It reads no
 * text, sound or network and changes nothing: the timing panel previews the
 * answer.
 *
 * Every pair of caption starts within SEARCH seconds votes for its
 * difference. A real shift collects most votes in one place, for the whole
 * track and again in each of several separate windows, and no scene may fit
 * clearly better at another one. Anything less clear is refused.
 *
 * Only when no fixed shift fits anywhere, the captions are tried at the six
 * conversions between 23.976, 24 and 25 frames per second. A sample of them
 * screens the rates against every track. One rate must stand out, and the
 * captions at that rate must then pass everything a fixed shift must, stay
 * in step from beginning to end and agree with all tracks.
 */
(function (A) {
  'use strict';

  var round = Math.round;
  var LIMIT = 120;            // seconds, the range of the timing panel
  var SEARCH = 300;           // looks further, to recognise a larger shift
  var BIN = 0.05, HALF = 5;   // votes are counted over 11 bins, 0.55 s
  var BINS = Math.round(2 * SEARCH / BIN) + 1;
  var APART = 14;             // bins, 0.7 s: where a second answer begins
  var TOLERANCE = 0.35;       // between two starts of the same line
  var SPREAD = 0.4;           // between windows, and between tracks
  var MIN_CUES = 90, MIN_SPAN = 300;
  var MIN_COVER = 0.85;       // of either track inside the other
  var BLOCK = 30, EDGE = 15;  // captions checked together in one place
  var HOLE = 15;              // captions in a row the other track lacks
  var RIVAL = 7, SURE = 1.4;  // what another shift must gain, see rivals()
  var MAX_PAIRS = 2000000, MAX_TRACKS = 32;
  var FILM = 24000 / 1001;
  // rate multiplies the caption times: 25 / 24 for captions made for 25
  // frames per second on a video with 24.
  var RATES = [[FILM, 25], [24, 25], [25, FILM], [25, 24], [FILM, 24], [24, FILM]].map(function (pair) {
    return {rate: pair[0] / pair[1], from: name(pair[0]), to: name(pair[1])};
  });
  var TRIED = [1].concat(RATES.map(function (entry) { return entry.rate; }));
  var SAMPLES = 9, SAMPLE = 24; // places and captions in each, for screening
  var EVIDENT = 0.06, RUNNER = 0.45; // see screening()
  var NEAREST = 0.001;        // between two rates
  var WIDE = 0.6;             // tolerance for measuring drift
  var DRIFT = 0.3, WANDER = 0.3; // seconds, over the video and in any place
  var SCARCE = 0.75, GAIN = 4; // see elsewhere()
  var MAX_RATE_WORK = 60000000;
  var SLICE_MS = 8, SLICE_WORK = 40000, PAUSE_MS = 4;

  function name(fps) { return fps === FILM ? '23.976' : String(fps); }

  // Sorted caption starts, one per 0.2 s: overlapping lines count once.
  function starts(list) {
    var all = [], sorted = true;
    for (var i = 0; i < list.length; i++) {
      var s = list[i].start;
      if (!isFinite(s) || !(list[i].end > s)) continue;
      if (all.length && s < all[all.length - 1]) sorted = false;
      all.push(s);
    }
    if (!sorted) all.sort(function (a, b) { return a - b; });
    return apart(all, 1);
  }

  // Sorted times at a rate, without those less than 0.2 s after another.
  function apart(times, rate) {
    var out = [];
    for (var i = 0; i < times.length; i++) {
      var time = times[i] * rate;
      if (!out.length || time - out[out.length - 1] >= 0.2) out.push(time);
    }
    return out;
  }

  // The first index whose value is at least the given one.
  function from(list, value) {
    var lo = 0, hi = list.length;
    while (lo < hi) {
      var mid = (lo + hi) >>> 1;
      if (list[mid] < value) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  // The votes around each bin.
  function crowds(votes) {
    var sums = new Float64Array(BINS), sum = 0, i;
    for (i = 0; i < HALF; i++) sum += votes[i];
    for (i = 0; i < BINS; i++) {
      if (i + HALF < BINS) sum += votes[i + HALF];
      if (i - HALF - 1 >= 0) sum -= votes[i - HALF - 1];
      sums[i] = sum;
    }
    return sums;
  }

  // Adds the votes of one caption, looking from an index of the reference.
  // Returns the index it stopped at.
  function ballot(votes, time, other, index) {
    while (index < other.length && other[index] <= time + SEARCH) {
      votes[round((time - other[index++] + SEARCH) / BIN)]++;
    }
    return index;
  }

  // The most voted shift, or null unless it stands alone: enough votes for
  // the number of captions, far above the usual count, and ratio times as
  // far above it as the best shift elsewhere.
  function peak(votes, captions, ratio) {
    var sums = crowds(votes), best = 0, i;
    for (i = 1; i < BINS; i++) if (sums[i] > sums[best]) best = i;
    var count = 0, total = 0, squares = 0, second = 0;
    for (i = 0; i < BINS; i++) {
      if (Math.abs(i - best) < APART) continue;
      count++;
      total += sums[i];
      squares += sums[i] * sums[i];
      if (sums[i] > second) second = sums[i];
    }
    var mean = total / count, deviation = Math.sqrt(Math.max(0, squares / count - mean * mean));
    var above = sums[best] - mean;
    if (sums[best] < Math.max(8, captions * 0.3) || above < 5 * deviation || above < ratio * (second - mean)) return null;
    // The median vote around the peak.
    var lo = Math.max(0, best - 8), hi = Math.min(BINS - 1, best + 8), near = 0, seen = 0;
    for (i = lo; i <= hi; i++) near += votes[i];
    for (i = lo; i <= hi; i++) {
      seen += votes[i];
      if (seen * 2 >= near) break;
    }
    return i * BIN - SEARCH;
  }

  // Whether the votes near a shift form two separate groups, such as from a
  // reference that shows every line twice. One group, however wide, does not
  // dip in the middle.
  function divided(votes, shift) {
    var middle = Math.round((shift + SEARCH) / BIN), sums = [], best = 0, i, j;
    for (i = middle - APART - 2; i <= middle + APART + 2; i++) {
      var sum = 0;
      for (j = i - 2; j <= i + 2; j++) sum += votes[j] || 0;
      if (sum > sums[best]) best = sums.length;
      sums.push(sum);
    }
    for (var way = -1; way <= 1; way += 2) {
      var least = sums[best];
      for (i = best + way; i >= 0 && i < sums.length; i += way) {
        least = Math.min(least, sums[i]);
        if (Math.abs(i - best) >= 6 && sums[i] >= sums[best] / 2 && least <= sums[i] / 2) return true;
      }
    }
    return false;
  }

  function median(list) {
    list.sort(function (a, b) { return a - b; });
    return list[list.length >> 1];
  }

  // Pairs each caption with at most one of the reference at this shift.
  function pair(own, other, shift, tolerance) {
    var hits = new Uint8Array(own.length), gaps = [], times = [], i = 0, j = 0;
    while (i < own.length && j < other.length) {
      var gap = own[i] - other[j] - shift;
      if (Math.abs(gap) <= (tolerance || TOLERANCE)) { hits[i] = 1; gaps.push(gap); times.push(own[i]); i++; j++; }
      else if (gap < 0) i++;
      else j++;
    }
    return {hits: hits, gaps: gaps, times: times};
  }

  // Whether other lacks a stretch of the captions in own at this shift, at
  // the start, in the middle or at the end: HOLE in a row without any, or
  // most of BLOCK. Only captions count, so time without any in both tracks,
  // however long, is no gap.
  function lacks(own, other, shift) {
    var at = 0, i;
    for (i = 0; i <= other.length; i++) {
      var until = i < other.length ? from(own, other[i] + shift - TOLERANCE) : own.length;
      if (until - at >= HOLE) return true;
      if (i < other.length) at = from(own, other[i] + shift + TOLERANCE);
    }
    for (at = 0; ; at = Math.min(at + 5, own.length - BLOCK)) {
      if (from(other, own[at + BLOCK - 1] - shift + TOLERANCE) - from(other, own[at] - shift - TOLERANCE) < BLOCK / 3) return true;
      if (at === own.length - BLOCK) return false;
    }
  }

  // Whether the matches are missing somewhere, although both tracks have
  // captions there.
  function weakStretch(own, other, shift, hits, chance) {
    var sums = [0], i;
    for (i = 0; i < hits.length; i++) sums.push(sums[i] + hits[i]);
    function count(at, size) {
      var a = own[at] - shift - TOLERANCE, b = own[at + size - 1] - shift + TOLERANCE;
      return {hits: sums[at + size] - sums[at], other: from(other, b) - from(other, a)};
    }
    for (var at = 0; ; at = Math.min(at + 5, own.length - BLOCK)) {
      var part = count(at, BLOCK), most = Math.min(BLOCK, part.other);
      if (part.hits < Math.min(most * 0.35, Math.max(most * 0.2, chance * BLOCK * 1.3))) return true;
      if (at === own.length - BLOCK) break;
    }
    // A change near either end leaves few captions to notice it by, so there
    // this shift must also do at least as well as any other.
    var bin = Math.round((shift + SEARCH) / BIN);
    function better(at, size, margin) {
      if (count(at, size).other < size / 2) return false;
      var votes = new Uint16Array(BINS), here = 0, elsewhere = 0;
      for (var i = at; i < at + size; i++) ballot(votes, own[i], other, from(other, own[i] - SEARCH));
      var sums = crowds(votes);
      for (i = 0; i < BINS; i++) {
        var away = Math.abs(i - bin);
        if (away <= 8) here = Math.max(here, sums[i]);
        else if (away >= APART) elsewhere = Math.max(elsewhere, sums[i]);
      }
      return elsewhere > here + margin;
    }
    return better(0, BLOCK, 0) || better(own.length - BLOCK, BLOCK, 0) ||
      better(0, EDGE, 2) || better(own.length - EDGE, EDGE, 2);
  }

  // Looks for a scene of any length that fits another shift better, such as
  // one that was moved. For each other shift a score follows the captions:
  // up by one where only that shift has a match, down by one, but not below
  // zero, where only the main shift has one. It is brought up to date only
  // when a caption votes for it, so nothing scans all shifts for each scene.
  // step() takes one caption and returns its work, or 0 at the end, when
  // found() tells whether any score went beyond chance.
  function rivals(own, other, shift, hits) {
    var width = 2 * HALF, bins = BINS + width;
    var scores = new Uint32Array(bins), seen = new Uint32Array(bins), last = new Uint32Array(bins);
    var next = 0, low = 0, matched = 0, votes = 0, best = 0;
    var main = Math.round(SEARCH / BIN) + HALF, below = main - APART, above = main + APART;
    return {
      step: function () {
        if (next === own.length) return 0;
        var time = own[next] - shift, hit = hits[next++], before = matched, index;
        matched += hit;
        while (low < other.length && other[low] < time - SEARCH) low++;
        for (index = low; index < other.length && other[index] <= time + SEARCH; index++) {
          var bin = round((time - other[index] + SEARCH) / BIN);
          if (!hit) votes++;
          for (var i = bin; i <= bin + width; i++) {
            if (last[i] === next) continue; // once per caption
            last[i] = next;
            var score = scores[i] - (before - seen[i]);
            score = (score > 0 ? score : 0) + 1 - hit;
            scores[i] = score;
            seen[i] = matched;
            if (score > best && (i <= below || i >= above)) best = score;
          }
        }
        return (index - low) * 4 + 1;
      },
      // By chance the best score of all shifts reaches about log(places to
      // start) / log(odds of a step down): lower for a clean match, higher
      // for a noisy one.
      found: function () {
        var up = votes * (width + 1) / (own.length * BINS), missed = own.length - matched;
        var down = matched / own.length * (1 - Math.min(1, up * own.length / Math.max(1, missed)));
        return best >= Math.max(RIVAL, SURE * Math.log(BINS * own.length) / Math.log(Math.max(1.5, down / up)));
      }
    };
  }

  // A second look for a moved scene, only for captions at another rate.
  // rivals() allows for chance over the whole video, which hides a scene of
  // BLOCK captions between noisy translations. Here each place where matches
  // are scarcer than usual (share is the usual part) counts its votes: some
  // other shift must not have GAIN more than the matches at this one.
  // step() and found() work as in rivals().
  function elsewhere(own, other, shift, hits, share) {
    var middle = round(SEARCH / BIN), at = 0, done = false, better = false;
    return {
      step: function () {
        if (done) return 0;
        var first = own[at] - shift, last = own[at + BLOCK - 1] - shift, here = 0, i;
        for (i = at; i < at + BLOCK; i++) here += hits[i];
        var most = Math.min(BLOCK, from(other, last + TOLERANCE) - from(other, first - TOLERANCE)), work = BLOCK;
        if (here < share * most * SCARCE) {
          var votes = new Uint16Array(BINS), low = from(other, first - SEARCH);
          for (i = at; i < at + BLOCK; i++) {
            while (low < other.length && other[low] < own[i] - shift - SEARCH) low++;
            work += ballot(votes, own[i] - shift, other, low) - low;
          }
          var sums = crowds(votes);
          for (i = 0; i < BINS; i++) if (sums[i] >= here + GAIN && Math.abs(i - middle) >= APART) better = true;
          work += BINS * 2;
        }
        done = better || at === own.length - BLOCK;
        at = Math.min(at + 5, own.length - BLOCK);
        return work;
      },
      found: function () { return better; }
    };
  }

  // Whether captions at another rate stay in step with the reference: no
  // drift left from beginning to end, as another speed would leave, no place
  // that wanders off, and none typically within a scene either. That last one
  // tells a speed from a fixed one whose delay grows with every small cut.
  function steady(own, other, shift) {
    var match = pair(own, other, shift, WIDE), gaps = match.gaps, times = match.times, n = gaps.length, slopes = [], i;
    function slope(from, to) {
      var time = 0, gap = 0, both = 0, square = 0, i;
      for (i = from; i < to; i++) { time += times[i] / (to - from); gap += gaps[i] / (to - from); }
      for (i = from; i < to; i++) {
        both += (times[i] - time) * (gaps[i] - gap);
        square += (times[i] - time) * (times[i] - time);
      }
      return both / square;
    }
    if (n < MIN_CUES || Math.abs(slope(0, n)) * (times[n - 1] - times[0]) > DRIFT) return false;
    for (i = 0; ; i = Math.min(i + EDGE, n - BLOCK)) {
      if (Math.abs(median(gaps.slice(i, i + BLOCK))) > WANDER) return false;
      if (i === n - BLOCK) break;
    }
    for (i = 0; i + BLOCK <= n; i += EDGE) slopes.push(slope(i, i + BLOCK));
    return Math.abs(median(slopes)) < NEAREST / 2;
  }

  // Which rate fits one reference, from captions in SAMPLES places and in
  // small steps like comparison(). A rate counts by its most voted shift,
  // less what the captions reach at any rate by chance. result is {rate}:
  // null when none does better than that, also for an unrelated track, and 0
  // when a second one comes too close, though it might fail in the end.
  function screening(own, list) {
    var job = {result: null}, other = null, picked = [], votes = null, crests = [], next = 0, low = 0;

    function begin() {
      other = starts(list);
      for (var i = 0, last = -1; i < SAMPLES; i++) {
        var at = Math.round(i * (own.length - SAMPLE) / (SAMPLES - 1));
        for (var j = Math.max(at, last + 1); j < at + SAMPLE; j++) picked.push(own[last = j]);
      }
      return list.length + own.length;
    }

    function count() {
      var sums = crowds(votes), most = 0;
      for (var i = 0; i < BINS; i++) if (sums[i] > most) most = sums[i];
      crests.push(most);
      votes = null;
      return BINS * 2;
    }

    function decide() {
      var best = crests.indexOf(Math.max.apply(null, crests)), chance = median(crests.slice());
      var clear = crests[best] - chance, rate = TRIED[best];
      if (clear < Math.max(8, EVIDENT * picked.length * Math.min(1, other.length / own.length))) rate = null;
      var span = Math.min(own[own.length - 1] - own[0], (other[other.length - 1] - other[0]) / TRIED[best]);
      for (var i = 0; rate && i < crests.length; i++) {
        if (i === best) continue;
        // Two close rates part slowly, so for a while captions match at both.
        var parted = Math.abs(TRIED[i] - TRIED[best]) * span;
        var limit = Math.max(RUNNER, Math.min(0.85, 0.75 / parted + 0.2));
        if (parted < 1 || crests[i] - chance > clear * limit) rate = 0;
      }
      job.result = {rate: rate};
      other = null;
      return 0;
    }

    job.step = function () {
      if (job.result) return 0;
      if (!other) return begin();
      if (crests.length === TRIED.length) return decide();
      if (!votes) { votes = new Uint16Array(BINS); next = low = 0; }
      if (next === picked.length) return count();
      var time = picked[next++] * TRIED[crests.length];
      while (low < other.length && other[low] < time - SEARCH) low++;
      return ballot(votes, time, other, low) - low + 10;
    };
    return job;
  }

  // Compares the captions with one reference in small steps. step() does a
  // bounded amount of work and returns it, or 0 once result is set: {state}
  // and, when one shift stands out for the whole track, shift in seconds.
  // short tells that the captions themselves lack lines of the reference.
  // places are the shifts that stood out in single windows, if any.
  // converted asks for more proof, for captions at another rate.
  function comparison(own, list, duration, converted) {
    var job = {result: null}, other = null, windows = [], total, next = 0, low = 0, count, size, look = 0;
    var overall = null, found = [], scenes = null, answer; // scenes: checks still to run

    function finish(state, shift, short) {
      job.result = {state: state, shift: shift, short: !!short, places: found.filter(function (place) { return place !== null; })};
      windows = total = other = scenes = null;
      return 0;
    }

    function begin() {
      other = starts(list);
      if (other.length < MIN_CUES || other[other.length - 1] - other[0] < MIN_SPAN) return finish('sparse');
      var pairs = 0, a = 0, b = 0;
      for (var i = 0; i < own.length; i++) {
        while (a < other.length && other[a] < own[i] - SEARCH) a++;
        while (b < other.length && other[b] <= own[i] + SEARCH) b++;
        pairs += b - a;
      }
      if (pairs > MAX_PAIRS) return finish('weak'); // too dense for dialogue
      count = Math.max(3, Math.min(10, Math.floor(own.length / 45)));
      size = own.length / count;
      total = new Float64Array(BINS);
      for (i = 0; i < count; i++) windows.push(new Uint16Array(BINS));
      return list.length + own.length + other.length;
    }

    function vote() {
      var time = own[next], votes = windows[Math.min(count - 1, Math.floor(next / size))];
      while (low < other.length && other[low] < time - SEARCH) low++;
      next++;
      return ballot(votes, time, other, low) - low + 10;
    }

    function inspect() {
      if (look < count) {
        var captions = Math.floor((look + 1) * size) - Math.floor(look * size);
        for (var i = 0; i < BINS; i++) total[i] += windows[look][i];
        found.push(peak(windows[look], captions, 1.5));
      } else overall = peak(total, Math.min(own.length, other.length), 2);
      look++;
      return BINS * 3;
    }

    function decide() {
      var answers = found.filter(function (shift) { return shift !== null; });
      var least = Math.min.apply(null, answers), most = Math.max.apply(null, answers);
      if (answers.length > 1 && most - least > SPREAD) return finish('changes');
      if (overall === null || divided(total, overall)) return finish('weak');
      if (answers.length && Math.max(Math.abs(least - overall), Math.abs(most - overall)) > TOLERANCE) return finish('changes');
      var start = Math.max(own[0] - overall, other[0]);
      var end = Math.min(own[own.length - 1] - overall, other[other.length - 1]);
      // A shift cannot restore missing lines, nor vouch for a part of the
      // video that one of the two tracks does not cover.
      if (end - start < MIN_COVER * (other[other.length - 1] - other[0]) || lacks(other, own, -overall)) return finish('partial', overall, true);
      if (end - start < MIN_COVER * (own[own.length - 1] - own[0]) || lacks(own, other, overall) ||
          duration > 0 && isFinite(duration) && (start > duration * 0.25 || end < duration * 0.75)) return finish('partial', overall);
      if (found[0] === null || found[count - 1] === null || answers.length < 3 || answers.length < count * 0.8) return finish('weak', overall);
      var match = pair(own, other, overall);
      if (!match.gaps.length) return finish('weak', overall);
      var shift = overall + median(match.gaps);
      match = pair(own, other, shift);
      var share = match.gaps.length / Math.min(own.length, other.length);
      var chance = 1 - Math.exp(-2 * TOLERANCE * other.length / (other[other.length - 1] - other[0]));
      if (share < 0.45 || share < chance + 0.25) return finish('weak', overall);
      if (weakStretch(own, other, shift, match.hits, chance)) return finish('changes', shift);
      if (converted && !steady(own, other, shift)) return finish('changes', shift);
      answer = shift;
      scenes = [rivals(own, other, shift, match.hits)];
      if (converted) scenes.push(elsewhere(own, other, shift, match.hits, share));
      windows = total = null;
      return BINS;
    }

    function search() {
      var work = scenes[0].step();
      if (work) return work;
      if (scenes.shift().found()) return finish('changes', answer);
      if (scenes.length) return 1;
      return finish(Math.abs(Math.round(answer * 10)) > LIMIT * 10 ? 'range' : 'match', answer);
    }

    job.step = function () {
      if (job.result) return 0;
      if (!other) return begin();
      if (next < own.length) return vote();
      if (look <= count) return inspect();
      return scenes ? search() : decide();
    };
    return job;
  }

  // One answer from all references. They must not contradict each other.
  function combine(results) {
    var clear = results.filter(function (r) { return r.shift !== undefined; }).map(function (r) { return r.shift; });
    var matches = results.filter(function (r) { return r.state === 'match'; });
    function any(state) { return results.some(function (r) { return r.state === state; }); }
    if (clear.length && Math.max.apply(null, clear) - Math.min.apply(null, clear) > SPREAD) return {state: 'conflict'};
    if (matches.length) {
      if (any('changes')) return {state: 'conflict'};
      // A reference with the same lines missing does not make them complete.
      if (results.some(function (r) { return r.short; })) return {state: 'partial'};
      return {state: 'match', tenths: Math.round(median(matches.map(function (r) { return r.shift; })) * 10) || 0};
    }
    return {state: ['changes', 'partial', 'range', 'weak', 'sparse'].filter(any)[0] || 'none'};
  }

  // Compares captions with the tracks, each a list of {start, end} in
  // seconds, over a video of this duration (0 when unknown). Calls
  // cb({state, tenths, rate}) once, never before returning. tenths is the
  // panel's offset for the unshifted captions, whatever is applied now:
  // positive shows them earlier. It is set for 'match' only. rate, one of
  // rates, is set only when the captions need a conversion first: a line is
  // then due at its own time * rate - tenths / 10. The other states are
  // 'none' (nothing to compare with), 'sparse', 'weak', 'changes' (another
  // cut or speed), 'partial', 'range' and 'conflict'. They tell why no fixed
  // shift was found, also when a conversion was then tried in vain.
  // The work runs in short slices. Returns a function that cancels it.
  function find(cues, tracks, duration, cb) {
    var own = null, results = [], current = null, index = 0;
    // After no fixed shift was found: that answer, the rate each track
    // prefers, the one they share and the work spent on it.
    var fixed = null, prefer = null, rate = 0, spent = 0;
    var timer = setTimeout(slice, 0);
    // Longer tracks first, in case there are too many to compare.
    tracks = tracks.filter(function (list) { return list && list.length; })
      .sort(function (a, b) { return b.length - a.length; });
    var all = tracks.length <= MAX_TRACKS;
    tracks = tracks.slice(0, MAX_TRACKS);

    function finish(result) {
      timer = null;
      tracks = current = own = null;
      cb(result);
    }

    // Whether nothing in a track speaks against the shared rate and the
    // shift of the clear results. A track that prefers the rate must fit it,
    // and no place in any other may point elsewhere.
    function agrees(result, i) {
      if (result.state === 'match' || result.state === 'partial') return true;
      if (prefer[i]) return false;
      return result.places.every(function (place) {
        return results.every(function (r) { return r.shift === undefined || Math.abs(r.shift - place) <= SPREAD; });
      });
    }

    // The next comparison, or null when the answer is known. Fixed shifts
    // come first. Then every track screens the rates. Those with an opinion
    // must share it, and all of them compare the captions at that rate, also
    // one whose own cut hid its opinion. Whatever is left open or contradicts
    // another track ends the search.
    function advance() {
      if (index < tracks.length) {
        var list = tracks[index++];
        return !fixed ? comparison(own, list, duration) : rate ? comparison(own, list, duration, true) : screening(own, list);
      }
      if (!fixed) {
        fixed = combine(results);
        if (fixed.state === 'match' || !all || results.some(function (r) { return r.shift !== undefined; })) return null;
        tracks = tracks.filter(function (list, i) { return results[i].state !== 'sparse'; });
      } else if (!rate) {
        prefer = results.map(function (r) { return r.rate; });
        var rates = prefer.filter(function (value) { return value !== null; });
        rate = rates[0];
        if (!rate || rate === 1 || rates.some(function (value) { return value !== rate; })) return null;
        own = apart(own, rate);
      } else {
        var answer = combine(results);
        if (answer.state === 'match' && results.every(agrees)) fixed = {state: 'match', tenths: answer.tenths, rate: rate};
        return null;
      }
      results = [];
      index = 0;
      return tracks.length ? advance() : null;
    }

    function slice() {
      var until = Date.now() + SLICE_MS, work = 0;
      if (!tracks.length) { finish({state: 'none'}); return; }
      if (!own) {
        own = starts(cues);
        if (own.length < MIN_CUES || own[own.length - 1] - own[0] < MIN_SPAN) { finish({state: 'sparse'}); return; }
      }
      while (work < SLICE_WORK && Date.now() < until) {
        if (!current && !(current = advance())) { finish(fixed); return; }
        var done = current.step();
        work += done;
        if (fixed && (spent += done) > MAX_RATE_WORK) { finish(fixed); return; }
        if (current.result) { results.push(current.result); current = null; }
      }
      timer = setTimeout(slice, PAUSE_MS);
    }

    return function () {
      if (timer === null) return;
      clearTimeout(timer);
      timer = tracks = current = own = null;
    };
  }

  A.subtitleSync = {find: find, rates: RATES};
}(App));
