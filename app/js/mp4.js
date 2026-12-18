/* SPDX-License-Identifier: GPL-3.0-or-later
 * Bounded ISO BMFF track discovery. Media stays on the native video pipeline.
 */
(function (A) {
  'use strict';
  var MAX_MOOV = 16 * 1024 * 1024, MAX_BOXES = 128;
  function uint(b, p) { return b[p] * 16777216 + b[p + 1] * 65536 + b[p + 2] * 256 + b[p + 3]; }
  function str(b, p, n) {
    var s = '';
    for (var i = p; i < p + n && b[i]; i++) s += String.fromCharCode(b[i]);
    try { return decodeURIComponent(escape(s)); } catch (e) { return s; }
  }
  function header(b, p, end) {
    if (p + 8 > end) throw new Error('Eksik MP4 kutusu');
    var size = uint(b, p), head = 8;
    if (size === 1) {
      if (p + 16 > end) throw new Error('Eksik MP4 kutusu');
      size = uint(b, p + 8) * 4294967296 + uint(b, p + 12); head = 16;
    }
    if (size && (size < head || size > 9007199254740991)) throw new Error('Geçersiz MP4 kutusu');
    return { type: str(b, p + 4, 4), size: size, head: head, start: p + head };
  }
  function boxes(b, start, end) {
    var out = [];
    while (start < end) {
      var h = header(b, start, end);
      h.end = h.size ? start + h.size : end;
      if (h.end > end || out.length >= 4096) throw new Error('Eksik MP4 verisi');
      out.push(h); start = h.end;
    }
    return out;
  }
  function child(b, parent, type) {
    var list = boxes(b, parent.start, parent.end);
    for (var i = 0; i < list.length; i++) if (list[i].type === type) return list[i];
    return null;
  }
  function need(box, bytes) {
    if (!box || box.start + bytes > box.end) throw new Error('Eksik MP4 kanal bilgisi');
    return box.start;
  }
  function timescale(b, box) {
    var version = b[need(box, 1)];
    if (version > 1) throw new Error('Invalid media timescale');
    var scale = uint(b, need(box, version ? 24 : 16) + (version ? 20 : 12));
    if (!scale) throw new Error('Invalid media timescale');
    return scale;
  }

  function table(b, parent, type, stride) {
    var box = child(b, parent, type);
    var start = need(box, 8), count = uint(b, start + 4);
    if (count > 20000) throw new Error('Too many subtitle table entries');
    need(box, 8 + count * stride);
    return { start: start + 8, count: count };
  }

  function sampleIndex(b, moov, track, stbl, mdhd, total) {
    var scale = timescale(b, mdhd), shift = 0, lower = 0, upper = Infinity;
    var edts = child(b, track, 'edts'), edit = edts && child(b, edts, 'elst');
    if (edit) {
      var p = need(edit, 8), version = b[p], count = uint(b, p + 4);
      var width = version === 1 ? 20 : 12;
      if (version > 1 || count > 2 || !count) return null;
      need(edit, 8 + count * width);
      var movieScale = timescale(b, child(b, moov, 'mvhd'));
      var movieTime = 0, found = false;
      for (var i = 0; i < count; i++) {
        var at = p + 8 + i * width;
        var duration = version ? uint(b, at) * 4294967296 + uint(b, at + 4) : uint(b, at);
        var media = version ? (uint(b, at + 8) | 0) * 4294967296 + uint(b, at + 12) : uint(b, at + 4) | 0;
        if (uint(b, at + width - 4) !== 65536) return null;
        if (media === -1 && !found) { movieTime += duration / movieScale; continue; }
        if (media < 0 || found || duration > 9007199254740991 || media > 9007199254740991) return null;
        found = true;
        lower = movieTime; upper = lower + duration / movieScale;
        shift = lower - media / scale;
      }
      if (!found) return null;
    }
    // Composition offsets and compact sample sizes require a different index.
    if (child(b, stbl, 'ctts')) return null;
    var sizes = child(b, stbl, 'stsz'), sz = need(sizes, 12);
    var fixed = uint(b, sz + 4), samples = uint(b, sz + 8);
    if (!samples || samples > 20000) return null;
    if (!fixed) need(sizes, 12 + samples * 4);
    var timing = table(b, stbl, 'stts', 8), mapping = table(b, stbl, 'stsc', 12);
    var wide = !!child(b, stbl, 'co64'), stride = wide ? 8 : 4;
    var offsets = table(b, stbl, wide ? 'co64' : 'stco', stride);
    if (!timing.count || !mapping.count || !offsets.count || uint(b, mapping.start) !== 1) return null;

    var cues = [], sample = 0, time = 0, run = 0, left = uint(b, timing.start), map = 0;
    for (var chunk = 1; chunk <= offsets.count; chunk++) {
      var next = mapping.start + (map + 1) * 12;
      if (map + 1 < mapping.count && uint(b, next) === chunk) map++;
      var row = mapping.start + map * 12;
      var perChunk = uint(b, row + 4);
      if (!perChunk || perChunk > samples - sample || uint(b, row + 8) !== 1) return null;
      var o = offsets.start + (chunk - 1) * stride;
      var offset = wide ? uint(b, o) * 4294967296 + uint(b, o + 4) : uint(b, o);
      for (var j = 0; j < perChunk; j++, sample++) {
        if (!left) {
          if (++run >= timing.count) return null;
          left = uint(b, timing.start + run * 8);
          if (!left) return null;
        }
        var size = fixed || uint(b, sz + 12 + sample * 4);
        var delta = uint(b, timing.start + run * 8 + 4);
        if (size > 65536 || offset + size > total) return null;
        var start = Math.max(lower, time / scale + shift);
        time += delta; left--;
        var end = Math.min(upper, time / scale + shift);
        if (size > 2 && end > start) cues.push({ start: start, end: end, offset: offset, size: size });
        offset += size;
      }
    }
    return sample === samples && !left && run === timing.count - 1 && map === mapping.count - 1 ? cues : null;
  }

  function parse(b, total) {
    var moov = boxes(b, 0, b.length)[0], audio = [], subs = [];
    var tracks = boxes(b, moov.start, moov.end);
    tracks.forEach(function (t) {
      if (t.type !== 'trak') return;
      var mdia = child(b, t, 'mdia');
      if (!mdia) throw new Error('Eksik MP4 kanal bilgisi');
      var hd = child(b, mdia, 'hdlr'), handler = str(b, need(hd, 12) + 8, 4);
      // QuickTime chapter tracks use handler=text, codec=text; they are not subtitles.
      if (handler !== 'soun' && handler !== 'sbtl' && handler !== 'subt' && handler !== 'text') return;
      var minf = child(b, mdia, 'minf'); need(minf, 0);
      var stbl = child(b, minf, 'stbl'); need(stbl, 0);
      var sd = child(b, stbl, 'stsd'), p = need(sd, 16);
      if (uint(b, p + 4) < 1) throw new Error('Eksik MP4 codec bilgisi');
      var entries = boxes(b, p + 8, sd.end), codec = entries[0].type;
      if (handler === 'text' && codec !== 'tx3g' && codec !== 'wvtt' && codec !== 'stpp') return;
      var mdhd = child(b, mdia, 'mdhd'), d = need(mdhd, 1), version = b[d];
      if (version > 1) throw new Error('Bilinmeyen MP4 sürümü');
      var lp = need(mdhd, version ? 34 : 22) + (version ? 32 : 20);
      var l = b[lp] * 256 + b[lp + 1];
      var lang = l ? String.fromCharCode(96 + ((l >> 10) & 31), 96 + ((l >> 5) & 31), 96 + (l & 31)) : 'und';
      var name = str(b, hd.start + 24, hd.end - hd.start - 24);
      var udta = child(b, t, 'udta'), title = udta && child(b, udta, 'name');
      if (title) name = str(b, title.start, title.end - title.start);
      var list = handler === 'soun' ? audio : subs;
      var info = { lang: lang, name: name, codec: codec, type: handler === 'soun' ? 'ses' : 'altyazı', def: false, forced: false };
      if (list === subs && codec === 'tx3g' && entries.length === 1) {
        try { info.samples = sampleIndex(b, moov, t, stbl, mdhd, total); } catch (e) { /* Use native selection when the index cannot be read. */ }
      }
      list.push(info);
    });
    return { status: 'tamam', container: 'mp4', totalBytes: total, audio: audio, subs: subs };
  }

  // Only opt in when the sniffed bytes identify a bounded, front-loaded moov.
  A.frontMoov = function (b) {
    try {
      for (var pos = 0, i = 0; i < MAX_BOXES && pos + 8 <= b.length; i++) {
        var h = header(b, pos, b.length);
        if (!h.size || h.type === 'mdat' || h.type === 'moof') break;
        if (h.type === 'moov') return h.size <= MAX_MOOV ? {offset:pos, size:h.size} : null;
        pos += h.size;
      }
    } catch (e) { /* The regular reader handles split headers. */ }
    return null;
  };

  A.probeMP4 = function (url, cb, prefix, fileSize) {
    var complete = false, count = 0, total = fileSize || null, pending;
    function finish(res) { if (!complete) { complete = true; cb(res); } }
    function fail(msg) { finish({ status: 'hata', audio: [], subs: [], msg: msg }); }
    function read(start, length, callback) {
      if (++count > MAX_BOXES) { fail('Çok fazla MP4 kutusu'); return; }
      var xhr = pending = new XMLHttpRequest(), done = false;
      function error(msg) { if (!done && !complete) { done = true; xhr.abort(); fail(msg); } }
      xhr.open('GET', url, true);
      xhr.setRequestHeader('Range', 'bytes=' + start + '-' + (start + length - 1));
      xhr.responseType = 'arraybuffer';
      // A local index can still be arriving from the provider. The relay
      // handles stalled upstream reads and hands the same transfer to playback.
      xhr.timeout = /^http:\/\/127\.0\.0\.1:/.test(url) ? 60000 : 20000;
      xhr.onprogress = function (e) { if (e.loaded > length) error('Sunucu byte aralığını desteklemiyor'); };
      xhr.onerror = function () { error('Bağlantı hatası'); };
      xhr.ontimeout = function () { error('Zaman aşımı'); };
      xhr.onload = function () {
        if (done || complete) return;
        var m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(xhr.getResponseHeader('Content-Range') || '');
        var b = new Uint8Array(xhr.response || []);
        if (xhr.status !== 206 || !m || +m[1] !== start || +m[2] !== start + b.length - 1 ||
            b.length !== Math.min(length, +m[3] - start) || +m[3] > 9007199254740991 ||
            (total !== null && total !== +m[3])) { error('Sunucu byte aralığını desteklemiyor'); return; }
        total = +m[3]; done = true;
        try { callback(b); } catch (e) { fail(e.message); }
      };
      try { xhr.send(); } catch (e) { error('Bağlantı hatası'); }
    }
    // Walk adjacent headers in the bytes already fetched for container detection.
    // A range response still verifies the file length before we index samples.
    function scan(offset, depth) {
      if (depth >= MAX_BOXES) { fail('Çok fazla MP4 kutusu'); return; }
      function inspect(b) {
        var h = header(b, 0, b.length);
        if (offset === 0 && h.type !== 'ftyp') { finish({ status: 'yok', audio: [], subs: [] }); return; }
        var size = h.size || (total && total - offset);
        if (!size || (total && offset + size > total)) { fail('Eksik MP4 verisi'); return; }
        if (h.type === 'moov') {
          if (size > MAX_MOOV) { fail('MP4 kanal bilgisi çok büyük'); return; }
          if (total && b.length >= size) finish(parse(b.subarray(0, size), total));
          else read(offset, size, function (data) { finish(parse(data, total)); });
        } else if (h.type === 'moof') {
          fail('Parçalı MP4 kanal bilgisi desteklenmiyor');
        } else if (total && offset + size >= total) {
          fail('MP4 kanal bilgisi bulunamadı');
        } else {
          scan(offset + size, depth + 1);
        }
      }
      if (prefix && offset + 16 <= prefix.length) inspect(prefix.subarray(offset));
      else read(offset, Math.min(16, total === null ? 16 : total - offset), inspect);
    }
    try { scan(0, 0); } catch (e) { fail(e.message); }
    return function () { complete = true; if (pending) pending.abort(); };
  };
}(App));
