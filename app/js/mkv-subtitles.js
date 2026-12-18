/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (A) {
  'use strict';

  var CUES = 0x1C53BB6B;
  var INDEX_LIMIT = 2 * 1024 * 1024;
  var BLOCK_WINDOW = 4096;
  var MAX_OFFSET = 9007199254740991;

  function vint(bytes, pos, limit, isId) {
    if (pos >= limit) return null;
    var first = bytes[pos], marker = 128, width = 1;
    while (marker && !(first & marker)) { marker >>= 1; width++; }
    if (!marker || pos + width > limit || (isId && width > 4)) return null;
    var value = isId ? first : first & (marker - 1);
    var unknown = !isId && value === marker - 1;
    for (var i = 1; i < width; i++) {
      value = value * 256 + bytes[pos + i];
      unknown = unknown && bytes[pos + i] === 255;
    }
    return { value: value, width: width, unknown: unknown };
  }

  function header(bytes, pos, limit) {
    var id = vint(bytes, pos, limit, true);
    var size = id && vint(bytes, pos + id.width, limit, false);
    if (!size || size.unknown || size.value > MAX_OFFSET) return null;
    var start = pos + id.width + size.width;
    return { id: id.value, start: start, end: start + size.value };
  }

  function walk(bytes, start, end, visit) {
    while (start < end) {
      var element = header(bytes, start, end);
      if (!element || element.end > end) throw new Error('Invalid MKV element');
      visit(element);
      start = element.end;
    }
  }

  function uint(bytes, element) {
    if (element.end - element.start > 7) return NaN;
    var value = 0;
    for (var i = element.start; i < element.end; i++) value = value * 256 + bytes[i];
    return value <= MAX_OFFSET ? value : NaN;
  }

  A.supportsMkvText = function (codec) { return /^S_TEXT\/(?:UTF8|ASS|SSA)$/.test(codec); };

  A.readMkvTextIndex = function (bytes, info, total) {
    var cues = header(bytes, 0, bytes.length), frames = [];
    if (!cues || cues.id !== CUES || cues.end > bytes.length) throw new Error('Invalid MKV cue index');
    walk(bytes, cues.start, cues.end, function (point) {
      if (point.id !== 0xBB) return;
      var time, positions = [];
      walk(bytes, point.start, point.end, function (field) {
        if (field.id === 0xB3) time = uint(bytes, field);
        else if (field.id === 0xB7) positions.push(field);
      });
      positions.forEach(function (position) {
        var track, cluster, relative, duration;
        walk(bytes, position.start, position.end, function (field) {
          if (field.id === 0xF7) track = uint(bytes, field);
          else if (field.id === 0xF1) cluster = uint(bytes, field);
          else if (field.id === 0xF0) relative = uint(bytes, field);
          else if (field.id === 0xB2) duration = uint(bytes, field);
        });
        if (track !== info.track) return;
        // With an index that omits subtitle positions or durations, defer to webOS.
        if (!isFinite(time) || !isFinite(cluster) || !isFinite(relative) || !(duration > 0)) {
          throw new Error('Incomplete MKV subtitle cue');
        }
        // The cluster ID is four bytes and its size field takes one to eight
        // bytes. Start after the shortest header and validate the candidate.
        var offset = info.segmentStart + cluster + relative + 5;
        if (!(offset > 0 && offset < total) || frames.length >= 16000) throw new Error('Invalid MKV cue offset');
        var start = time * info.secondsPerTick, end = (time + duration) * info.secondsPerTick;
        if (!isFinite(end) || !(end > start)) throw new Error('Invalid MKV cue timing');
        frames.push({ start: start, end: end, offset: offset, size: Math.min(BLOCK_WINDOW, total - offset), track: track, duration: duration });
      });
    });
    frames.sort(function (a, b) { return a.start - b.start || a.offset - b.offset; });
    return frames.filter(function (frame, i) {
      return !i || frames[i - 1].offset !== frame.offset || frames[i - 1].start !== frame.start;
    });
  };

  function readCandidate(bytes, skip, sample) {
    var group = header(bytes, skip, bytes.length);
    if (!group || group.id !== 0xA0 || group.end > bytes.length) return null;
    var block, duration;
    try {
      walk(bytes, group.start, group.end, function (field) {
        if (field.id === 0xA1) block = field;
        else if (field.id === 0x9B) duration = uint(bytes, field);
      });
    } catch (e) { return null; }
    if (!block || duration !== sample.duration) return null;
    var track = vint(bytes, block.start, block.end, false);
    if (!track || track.value !== sample.track) return null;
    var flags = block.start + track.width + 2;
    if (flags >= block.end || (bytes[flags] & 6)) return null;
    return bytes.subarray(flags + 1, block.end);
  }

  A.decodeMkvTextBlock = function (bytes, sample, codec) {
    var payload = null;
    for (var skip = 0; skip <= 7 && skip < bytes.length; skip++) {
      var candidate = readCandidate(bytes, skip, sample);
      if (!candidate) continue;
      if (payload) throw new Error('Ambiguous MKV subtitle block');
      payload = candidate;
    }
    if (!payload) throw new Error('MKV subtitle block could not be verified');
    var text = '';
    for (var i = 0; i < payload.length; i++) text += String.fromCharCode(payload[i]);
    text = decodeURIComponent(escape(text));
    if (codec !== 'S_TEXT/UTF8') {
      // ASS/SSA blocks carry eight comma-separated fields before dialogue text.
      var separator = -1;
      for (i = 0; i < 8; i++) {
        separator = text.indexOf(',', separator + 1);
        if (separator < 0) throw new Error('Invalid ASS subtitle block');
      }
      text = text.slice(separator + 1).replace(/\{[^}]*\}/g, '').replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' ');
    }
    return text.replace(/<\/?(?:i|b|u|font|s)\b[^>]*>/gi, '').replace(/\r\n?/g, '\n').trim();
  };

  A.loadMkvTextIndex = function (url, info, cb) {
    var pending, stopped = false;
    function finish(error, result) {
      if (stopped) return;
      stopped = true;
      cb(error, result);
    }
    function read(start, length, expectedTotal, next) {
      var xhr = pending = new XMLHttpRequest(), last = start + length - 1, done = false;
      function fail() {
        if (done || stopped) return;
        done = true;
        xhr.abort();
        finish('Could not read MKV subtitle index');
      }
      try {
        xhr.open('GET', url, true);
        xhr.setRequestHeader('Range', 'bytes=' + start + '-' + last);
        xhr.responseType = 'arraybuffer';
        xhr.timeout = 7000;
        xhr.onreadystatechange = function () { if (xhr.readyState === 2 && xhr.status !== 206) fail(); };
        xhr.onprogress = function (event) { if (event.loaded > length) fail(); };
        xhr.onerror = xhr.ontimeout = fail;
        xhr.onload = function () {
          if (done || stopped) return;
          var range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(xhr.getResponseHeader('Content-Range') || '');
          var total = range && +range[3], limit = Math.min(last, total - 1);
          if (xhr.status !== 206 || !range || +range[1] !== start || +range[2] !== limit ||
              total > MAX_OFFSET || (expectedTotal && expectedTotal !== total) ||
              !xhr.response || xhr.response.byteLength !== limit - start + 1) { fail(); return; }
          done = true;
          next(new Uint8Array(xhr.response), total);
        };
        xhr.send();
      } catch (e) { fail(); }
    }
    read(info.cuesOffset, 16, null, function (prefix, total) {
      var cue = header(prefix, 0, prefix.length);
      if (!cue || cue.id !== CUES || cue.end > INDEX_LIMIT || info.cuesOffset + cue.end > total) {
        finish('Unsupported MKV subtitle cue index');
        return;
      }
      read(info.cuesOffset, cue.end, total, function (data) {
        var samples;
        try { samples = A.readMkvTextIndex(data, info, total); } catch (e) { finish(e.message); return; }
        if (!samples.length) { finish('No indexed MKV subtitle cues'); return; }
        finish(null, { samples: samples, total: total });
      });
    });
    return function () { stopped = true; if (pending) pending.abort(); };
  };
}(App));
