/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Velvo — dosya içi kanal okuma (MKV), dil tercihleri ve oynatıcı ekranı.
 */
(function (A) {
  'use strict';

  // ---------------------------------------------------------------- dil adları

  var LANGS = {
    tr: 'Türkçe', tur: 'Türkçe', en: 'İngilizce', eng: 'İngilizce', ar: 'Arapça', ara: 'Arapça', ur: 'Urduca', urd: 'Urduca',
    es: 'İspanyolca', spa: 'İspanyolca', de: 'Almanca', ger: 'Almanca', deu: 'Almanca',
    fr: 'Fransızca', fre: 'Fransızca', fra: 'Fransızca', ru: 'Rusça', rus: 'Rusça',
    it: 'İtalyanca', ita: 'İtalyanca', ja: 'Japonca', jpn: 'Japonca', ko: 'Korece', kor: 'Korece',
    pt: 'Portekizce', por: 'Portekizce', nl: 'Felemenkçe', dut: 'Felemenkçe', nld: 'Felemenkçe',
    pl: 'Lehçe', pol: 'Lehçe', hi: 'Hintçe', hin: 'Hintçe', zh: 'Çince', chi: 'Çince', zho: 'Çince',
    vi: 'Vietnamca', vie: 'Vietnamca', sv: 'İsveççe', swe: 'İsveççe', el: 'Yunanca', gre: 'Yunanca', ell: 'Yunanca', he: 'İbranice', heb: 'İbranice', fa: 'Farsça', per: 'Farsça', fas: 'Farsça'
  };
  var ISO3 = { tur: 'tr', eng: 'en', ara: 'ar', urd: 'ur', spa: 'es', ger: 'de', deu: 'de', fre: 'fr', fra: 'fr', rus: 'ru', ita: 'it',
    jpn: 'ja', kor: 'ko', por: 'pt', dut: 'nl', nld: 'nl', pol: 'pl', hin: 'hi', chi: 'zh', zho: 'zh',
    vie: 'vi', swe: 'sv', gre: 'el', ell: 'el', heb: 'he', per: 'fa', fas: 'fa' };
  function normLang(code) {
    var c = String(code || '').toLowerCase().split('-')[0];
    return ISO3[c] || c;
  }

  A.langName = function (code) {
    var c = String(code || '').toLowerCase().split('-')[0];
    return LANGS[c] || (c && c !== 'und' ? c.toUpperCase() : 'Bilinmeyen dil');
  };
  function langIs(code, group) { return normLang(code) === normLang(group); }
  function isSdh(t) { return /sdh|hearing|cc\b|işitme/i.test(t.name || ''); }
  A.trackLabel = function (t) {
    var label = A.langName(t.lang);
    if (isSdh(t)) label += ' · işitme engelliler için';
    else if (t.forced) label += ' · zorunlu';
    return label;
  };

  // ---------------------------------------------------------------- MKV başlığı okuma

  var MKV = {
    SEGMENT: 0x18538067, TRACKS: 0x1654AE6B, CLUSTER: 0x1F43B675, TRACK_ENTRY: 0xAE,
    TRACK_TYPE: 0x83, CODEC_ID: 0x86, LANGUAGE: 0x22B59C, LANGUAGE_IETF: 0x22B59D, NAME: 0x536E,
    FLAG_DEFAULT: 0x88, FLAG_FORCED: 0x55AA, TRACK_NUMBER: 0xD7,
    INFO: 0x1549A966, TIMESTAMP_SCALE: 0x2AD7B1, SEEK_HEAD: 0x114D9B74,
    SEEK: 0x4DBB, SEEK_ID: 0x53AB, SEEK_POSITION: 0x53AC, CUES: 0x1C53BB6B,
    ENCODINGS: 0x6D80, TRACK_SCALE: 0x23314F, TRACK_OFFSET: 0x537F,
    EBML: 0x1A45DFA3, VOID: 0xEC, VIDEO: 0xE0, AUDIO: 0xE1, FLAG_ENABLED: 0xB9, TRACK_OPERATION: 0xE2,
    PIXEL_WIDTH: 0xB0, PIXEL_HEIGHT: 0xBA, DISPLAY_WIDTH: 0x54B0, DISPLAY_HEIGHT: 0x54BA, DISPLAY_UNIT: 0x54B2, PROJECTION: 0x7670, CODEC_PRIVATE: 0x63A2
  };
  var TRACK_TYPES = { 1: 'video', 2: 'ses', 17: 'altyazı' };

  function readVint(b, pos, keepMarker) {
    var first = b[pos], len = 1, mask = 0x80;
    while (len <= 8 && !(first & mask)) { len++; mask >>= 1; }
    if (len > 8 || pos + len > b.length) return null;
    var value = keepMarker ? first : (first & (mask - 1));
    var allOnes = (value === mask - 1);
    for (var i = 1; i < len; i++) {
      value = value * 256 + b[pos + i];
      if (b[pos + i] !== 0xFF) allOnes = false;
    }
    return { value: value, len: len, unknown: !keepMarker && allOnes };
  }
  function readStr(b, start, end) {
    var s = '';
    for (var i = start; i < end && b[i] !== 0; i++) s += String.fromCharCode(b[i]);
    try { return decodeURIComponent(escape(s)); } catch (e) { return s; }
  }
  function readUint(b, start, end) {
    var v = 0;
    for (var i = start; i < end; i++) v = v * 256 + b[i];
    return v;
  }
  function walk(b, start, end, cb) {
    var pos = start;
    while (pos < end) {
      var id = readVint(b, pos, true);
      if (!id) return;
      var size = readVint(b, pos + id.len, false);
      if (!size) return;
      var dataStart = pos + id.len + size.len;
      var dataEnd = size.unknown ? end : Math.min(end, dataStart + size.value);
      if (dataStart > end || dataEnd <= pos || !isFinite(dataEnd)) return;
      if (cb(id.value, dataStart, dataEnd, pos) === false) return;
      pos = dataEnd;
    }
  }

  // ---- The frame size, for version labels
  // Read only from a complete header that leaves no doubt. Everything here
  // throws on what is missing, repeated or malformed, and the caller then
  // goes without a size. Unlike walk, nothing is cut to fit. work.left
  // bounds the elements looked at in all.
  function sure(ok) { if (!ok) throw new Error('Unclear MKV picture'); }
  // One element header. end is Infinity for an unknown size.
  function elementAt(b, pos, end, work) {
    sure(work.left-- > 0);
    var id = readVint(b, pos, true), size = id && readVint(b, pos + id.len, false);
    sure(size && id.len <= 4);
    var start = pos + id.len + size.len;
    sure(start <= end);
    return { id: id.value, start: start, end: size.unknown ? Infinity : start + size.value };
  }
  function eachIn(b, parent, work, cb) {
    for (var pos = parent.start; pos < parent.end;) {
      var el = elementAt(b, pos, parent.end, work);
      sure(el.end <= parent.end);
      cb(el);
      pos = el.end;
    }
  }
  // The named fields of an element by ID, none of which may repeat.
  function fieldsOf(b, parent, ids, work) {
    var out = {};
    eachIn(b, parent, work, function (el) {
      if (ids.indexOf(el.id) < 0) return;
      sure(!out[el.id]);
      out[el.id] = el;
    });
    return out;
  }
  function numberIn(b, field, fallback) {
    if (!field && fallback !== undefined) return fallback;
    sure(field && field.end > field.start && field.end - field.start <= 8);
    return readUint(b, field.start, field.end);
  }
  // A codec ID in plain characters, which may be padded with zeros only.
  function codecIn(b, field) {
    var text = '', ended = false;
    sure(field && field.end - field.start <= 64);
    for (var i = field.start; i < field.end; i++) {
      if (!b[i]) { ended = true; continue; }
      sure(!ended && b[i] > 32 && b[i] < 127);
      text += String.fromCharCode(b[i]);
    }
    return text;
  }

  var VIDEO_CODECS = /^V_(?:MPEG4\/ISO\/(?:AVC|SP|ASP|AP)|MPEGH\/ISO\/HEVC|MPEG[12]|AV1|VP[89])$/;
  var RECORD_TYPES = {'V_MPEG4/ISO/AVC': 'avcC', 'V_MPEGH/ISO/HEVC': 'hvcC'}; // kept in CodecPrivate as in an MP4
  var PLAIN_TYPES = [1, 2, 16, 17, 18, 32, 33]; // every track type but the combined one
  var ENTRY_FIELDS = [MKV.TRACK_NUMBER, MKV.TRACK_TYPE, MKV.CODEC_ID, MKV.CODEC_PRIVATE, MKV.VIDEO, MKV.AUDIO, MKV.FLAG_ENABLED, MKV.ENCODINGS, MKV.TRACK_OPERATION];
  var UNCROPPED = [0x54AA, 0x54BB, 0x54CC, 0x54DD, 0x53B8, 0x53B9, MKV.DISPLAY_UNIT]; // crops, stereo modes and display unit
  var PICTURE_FIELDS = [MKV.PIXEL_WIDTH, MKV.PIXEL_HEIGHT, MKV.DISPLAY_WIDTH, MKV.DISPLAY_HEIGHT, MKV.PROJECTION].concat(UNCROPPED);

  // Whether the bytes read end inside the element header at pos.
  function cutHeader(b, pos) {
    var id = readVint(b, pos, true);
    if (!id) return b[pos] !== 0;
    return id.value !== MKV.TRACKS && !readVint(b, pos + id.len, false) && b[pos + id.len] !== 0;
  }

  // The segment's one track list, which must come whole before the first
  // cluster. That cluster must fit the segment, and nothing read after it
  // may be another list, nor may an index of the segment name one elsewhere.
  // The bytes read may end anywhere after the cluster's header, unless the
  // file ends there. total: its length, when known.
  function trackList(b, work, total) {
    var pos = 0, end, el, tracks = null, clustered = false, base, place, indexes = [];
    do {
      el = elementAt(b, pos, b.length, work);
      sure(el.id === MKV.SEGMENT || (el.id === MKV.EBML || el.id === MKV.VOID) && el.end <= b.length);
      pos = el.end;
    } while (el.id !== MKV.SEGMENT);
    end = el.end;
    sure(end === Infinity || end >= b.length && !(end > total));
    if (end === Infinity && total) end = total;
    base = el.start;
    for (pos = base; pos < b.length; pos = el.end) {
      if (clustered && b.length < end && cutHeader(b, pos)) break;
      el = elementAt(b, pos, b.length, work);
      sure(el.id !== MKV.EBML && el.id !== MKV.SEGMENT);
      if (el.id === MKV.TRACKS) { sure(!tracks); tracks = el; place = pos - base; }
      if (el.id === MKV.SEEK_HEAD) indexes.push(el);
      if (el.id === MKV.CLUSTER) {
        sure(tracks);
        clustered = true;
        // Its blocks are walked to find what follows it.
        if (el.end === Infinity) { el.end = el.start; continue; }
      }
      sure(el.end <= end && el.end !== Infinity && (clustered || el.end <= b.length));
    }
    sure(clustered);
    indexes.forEach(function (index) {
      eachIn(b, index, work, function (entry) {
        if (entry.id !== MKV.SEEK) return;
        var seek = fieldsOf(b, entry, [MKV.SEEK_ID, MKV.SEEK_POSITION], work);
        sure(numberIn(b, seek[MKV.SEEK_ID]) !== MKV.TRACKS || numberIn(b, seek[MKV.SEEK_POSITION]) === place);
      });
    });
    return tracks;
  }

  // The size of the file's only video track: enabled, in a known video
  // codec and shown as stored, without cropping, another display size,
  // rotation or stereo. Cover art tracks (V_MJPEG) and combined or encoded
  // ones give none, and neither does a list whose tracks share a number or
  // contradict their own type, or an AVC or HEVC record of another size.
  function videoSize(b, total) {
    var work = { left: 4096 }, numbers = {}, video = null, record, recordType;
    eachIn(b, trackList(b, work, total), work, function (entry) {
      if (entry.id !== MKV.TRACK_ENTRY) return;
      var track = fieldsOf(b, entry, ENTRY_FIELDS, work), codec = codecIn(b, track[MKV.CODEC_ID]);
      var type = numberIn(b, track[MKV.TRACK_TYPE]), number = numberIn(b, track[MKV.TRACK_NUMBER]);
      sure(number && !numbers[number] && PLAIN_TYPES.indexOf(type) >= 0);
      sure((type === 1) === !!track[MKV.VIDEO] && (type === 1) === /^V_/.test(codec) && (type === 2 || !track[MKV.AUDIO]));
      numbers[number] = true;
      if (type !== 1) return;
      sure(!video && VIDEO_CODECS.test(codec) && numberIn(b, track[MKV.FLAG_ENABLED], 1) === 1 && !track[MKV.ENCODINGS] && !track[MKV.TRACK_OPERATION]);
      video = track[MKV.VIDEO];
      record = track[MKV.CODEC_PRIVATE];
      recordType = RECORD_TYPES[codec];
    });
    sure(video);
    var picture = fieldsOf(b, video, PICTURE_FIELDS, work);
    var width = numberIn(b, picture[MKV.PIXEL_WIDTH]), height = numberIn(b, picture[MKV.PIXEL_HEIGHT]);
    sure(!picture[MKV.PROJECTION] && UNCROPPED.every(function (id) { return numberIn(b, picture[id], 0) === 0; }) &&
      numberIn(b, picture[MKV.DISPLAY_WIDTH], width) === width && numberIn(b, picture[MKV.DISPLAY_HEIGHT], height) === height);
    if (record && recordType) A.checkCodecSize(recordType, b, record.start, record.end, width, height);
    return { width: width, height: height };
  }

  function parseTracks(b, total) {
    var tracks = null, mkv = null, video = null;
    walk(b, 0, b.length, function (id, s, e) {
      if (id !== MKV.SEGMENT) return true;
      mkv = { segmentStart: s, cuesOffset: null, secondsPerTick: 0.001 };
      walk(b, s, e, function (cid, cs, ce, offset) {
        if (cid === MKV.CLUSTER) return false;
        if (cid === MKV.INFO) {
          walk(b, cs, ce, function (id, start, end) {
            if (id === MKV.TIMESTAMP_SCALE) mkv.secondsPerTick = readUint(b, start, end) / 1e9;
          });
        } else if (cid === MKV.SEEK_HEAD) {
          walk(b, cs, ce, function (id, start, end) {
            if (id !== MKV.SEEK) return;
            var seekId, seekPosition;
            walk(b, start, end, function (field, fs, fe) {
              if (field === MKV.SEEK_ID) seekId = readUint(b, fs, fe);
              else if (field === MKV.SEEK_POSITION) seekPosition = readUint(b, fs, fe);
            });
            if (seekId === MKV.CUES && seekPosition >= 0 &&
                s + seekPosition < 9007199254740991) mkv.cuesOffset = s + seekPosition;
          });
        } else if (cid === MKV.CUES) {
          mkv.cuesOffset = offset;
        }
        if (cid !== MKV.TRACKS) return true;
        tracks = [];
        walk(b, cs, ce, function (tid, ts, te) {
          if (tid !== MKV.TRACK_ENTRY) return true;
          var t = { lang: 'eng', name: '', codec: '', type: '?', def: true, forced: false };
          walk(b, ts, te, function (fid, fs, fe) {
            if (fid === MKV.TRACK_TYPE) t.type = TRACK_TYPES[readUint(b, fs, fe)] || String(readUint(b, fs, fe));
            else if (fid === MKV.CODEC_ID) t.codec = readStr(b, fs, fe);
            else if (fid === MKV.LANGUAGE) t.lang = readStr(b, fs, fe);
            else if (fid === MKV.LANGUAGE_IETF) t.lang = readStr(b, fs, fe);
            else if (fid === MKV.NAME) t.name = readStr(b, fs, fe);
            else if (fid === MKV.FLAG_DEFAULT) t.def = readUint(b, fs, fe) === 1;
            else if (fid === MKV.FLAG_FORCED) t.forced = readUint(b, fs, fe) === 1;
            else if (fid === MKV.TRACK_NUMBER) t.number = readUint(b, fs, fe);
            else if (fid === MKV.ENCODINGS || fid === MKV.TRACK_SCALE || fid === MKV.TRACK_OFFSET) t.nativeOnly = true;
            return true;
          });
          tracks.push(t);
          return true;
        });
        return true;
      });
      return false;
    });
    if (!tracks) return null;
    try { video = videoSize(b, total); } catch (e) { /* The size is optional; the tracks stand. */ }
    return { tracks: tracks, mkv: mkv, video: video };
  }

  // Dosyanın başını düz GET ile okuyup yeterince gelince keser (Range başlığı sunucuda sorun çıkarıyor)
  // Calls cb(error, bytes, total, length). length: that of the file as the
  // server's range or the end of the whole file confirms it too, for the
  // frame size only. total stays what decides further reads.
  function fetchHead(url, maxBytes, cb, local) {
    var xhr = new XMLHttpRequest(), done = false, total;
    function fileLength(text, ended) {
      if (xhr.status !== 206) return ended ? text.length : total;
      try {
        var range = /^bytes 0-(\d+)\/(\d+)$/.exec(xhr.getResponseHeader('Content-Range') || '');
        return range && +range[1] < +range[2] && text.length <= +range[2] ? +range[2] : undefined;
      } catch (e) { return undefined; }
    }
    function finish(err, text, length) {
      if (done) return;
      done = true;
      if (err) { cb(err); return; }
      var n = Math.min(text.length, maxBytes), bytes = new Uint8Array(n);
      for (var i = 0; i < n; i++) bytes[i] = text.charCodeAt(i) & 0xFF;
      cb(null, bytes, total, length);
    }
    xhr.open('GET', url, true);
    if (local) xhr.setRequestHeader('Range', 'bytes=0-' + (maxBytes - 1));
    xhr.overrideMimeType('text/plain; charset=x-user-defined');
    xhr.timeout = 45000;
    xhr.onprogress = function (e) {
      if (xhr.status === 200 && e.lengthComputable && e.total >= e.loaded && e.total <= 9007199254740991) total = e.total;
      if (!done && xhr.responseText.length >= maxBytes) { var t = xhr.responseText, length = fileLength(t); xhr.abort(); finish(null, t, length); }
    };
    xhr.onload = function () {
      if (xhr.status !== 200 && xhr.status !== 206 && xhr.status !== 0) finish('HTTP ' + xhr.status);
      else finish(null, xhr.responseText, fileLength(xhr.responseText, true));
    };
    xhr.onerror = function () { finish('Bağlantı hatası'); };
    xhr.ontimeout = function () { finish('Zaman aşımı'); };
    xhr.send();
    return xhr;
  }

  var probeCache = Object.create(null);
  // A scan hands the frame size its bytes show, or that they show none,
  // over once, to the listing it was started for (see A.startScan). The
  // cached result keeps none, so an address alone never labels another
  // listing, profile or account. Results that read nothing change nothing.
  // Bytes of another container than the listing names are not surely its
  // own file, so they show no size either.
  var FAMILIES = {mp4: 'mp4', m4v: 'mp4', mov: 'mp4', mkv: 'mkv', webm: 'mkv'};
  A.noteScan = function (res, scan) {
    if (!('video' in res)) return;
    noteScanned(scan, scan && FAMILIES[scan.origin.ext] === res.container ? res.video : null);
    delete res.video;
  };
  A.rememberProbe = function (url, res, scan) {
    A.noteScan(res, scan);
    if (Object.keys(probeCache).length >= 32) probeCache = Object.create(null);
    probeCache[url] = res;
  };
  A.peekProbe = function (url) { return probeCache[url]; };
  // { status: 'tamam' | 'hata' | 'yok', audio: [...], subs: [...] }
  var pendingProbes = Object.create(null);
  // origin: the listing a new scan is for. One that joins a pending scan
  // leaves that scan's own origin in place.
  A.probe = function (url, ext, cb, onContainer, origin) {
    var listener = { done: cb };
    var job = pendingProbes[url];
    if (!job) {
      job = pendingProbes[url] = { listeners: [listener], prepare: onContainer, scan: A.startScan(origin) };
      job.abort = probeFile(url, function (res) {
        if (pendingProbes[url] !== job) return;
        delete pendingProbes[url];
        job.listeners.forEach(function (entry) { entry.done(res); });
      }, job, ext);
    } else {
      job.listeners.push(listener);
      if (onContainer && !job.prepare) {
        job.prepare = onContainer;
        if (job.adopt) job.adopt();
      }
    }
    return function () {
      if (pendingProbes[url] !== job) return;
      var i = job.listeners.indexOf(listener);
      if (i >= 0) job.listeners.splice(i, 1);
      if (!job.listeners.length) {
        delete pendingProbes[url];
        job.abort();
      }
    };
  };

  A.readRelayTracks = function (source, kind, cb) {
    if (kind === 'mkv') return probeFile(source, cb, {local: true}, kind);
    return A.probeMP4(source, cb);
  };

  function probeFile(url, cb, job, ext) {
    var cached = probeCache[url], attempted = false;
    var canceled = false, cancelRequest;
    function head(size, callback) {
      cancelRequest = function () { xhr.abort(); };
      var xhr = fetchHead(url, size, callback, job.local);
    }
    function result(res) {
      if (canceled) return;
      if (!job.local) {
        if (res.status === 'tamam') A.rememberProbe(url, res, job.scan);
        else A.noteScan(res, job.scan);
      }
      cb(res);
    }
    // A filename is only a hint. The service verifies the container in the
    // actual response before handing that stream to the native player.
    function prepare(scan) {
      if (attempted || !job.prepare) return false;
      attempted = true;
      return job.prepare('mp4', scan);
    }
    function inspect(err, b, total, length) {
      if (canceled) return;
      if (err) { result({ status: 'hata', audio: [], subs: [], msg: err }); return; }
      if (b.length >= 4 && b[0] === 0x1A && b[1] === 0x45 && b[2] === 0xDF && b[3] === 0xA3) {
        var readTracks = function (error, bytes, _, end) {
          if (canceled) return;
          var match = !error && parseTracks(bytes, end);
          var res = match
            ? { status: 'tamam', container: 'mkv', mkv: match.mkv, video: match.video, audio: match.tracks.filter(function (t) { return t.type === 'ses'; }),
                subs: match.tracks.filter(function (t) { return t.type === 'altyazı'; }) }
            : { status: 'hata', audio: [], subs: [], msg: error || 'kanal listesi bulunamadı' };
          if (!match && !error) res.video = null;
          result(res);
        };
        // A cluster after Tracks confirms the header is complete. Otherwise
        // retry with the larger window for cover art or long track lists.
        var complete = false;
        walk(b, 0, b.length, function (id, start, end) {
          if (id === MKV.SEGMENT) walk(b, start, end, function (child) {
            if (child === MKV.CLUSTER) { complete = true; return false; }
          });
        });
        if (complete || b.length < 65536) readTracks(null, b, total, length);
        else head(1572864, readTracks);
      } else if (b.length >= 8 && readStr(b, 4, 8) === 'ftyp') {
        var scan = function (source, reused) {
          if (canceled) return;
          if (reused && probeCache[url]) { result(probeCache[url]); return; }
          cancelRequest = A.probeMP4(source || url, function (res) {
            if (source && source !== url && res.status === 'hata') {
              // The relay this scan read is still playing: its one upstream
              // connection is in use, so no parallel provider scan.
              if (P && P.usingRelay && P.relayUrl === source) {
                var known = probeCache[url];
                if (known) { A.noteScan(res, job.scan); result(known); }
                else result(res);
                return;
              }
              A.noteScan(res, job.scan); scan();
            }
            else { res.frontIndex = !!moov; result(res); }
          }, b, total);
        };
        var moov = A.frontMoov && A.frontMoov(b);
        if (moov && moov.size > b.length - moov.offset) {
          job.adopt = function () {
            if (cancelRequest) cancelRequest();
            if (!prepare(scan)) scan();
          };
          if (job.prepare) { job.adopt(); return; }
        }
        scan();
      } else {
        var none = { status: 'yok', audio: [], subs: [] };
        if (b.length) none.video = null;
        result(none);
      }
    }
    function discover() {
      if (canceled) return;
      if (cached) result(cached);
      else head(65536, inspect);
    }
    function readLocal(source, reused, kind, frontIndexed) {
      if (canceled) return;
      if (!source || source === url) { if (probeCache[url]) result(probeCache[url]); else discover(); return; }
      cancelRequest = A.readRelayTracks(source, kind, function (res) {
        if (res.status !== 'tamam') {
          if (P && P.usingRelay && P.relayUrl === source) {
            var known = cached || probeCache[url];
            if (known) { A.noteScan(res, job.scan); result(known); }
            else result(res);
            return;
          }
          A.noteScan(res, job.scan); discover(); return;
        }
        res.frontIndex = res.container === 'mp4' && frontIndexed !== false;
        result(res);
      });
    }
    var likelyFront = cached ? cached.frontIndex || cached.container === 'mkv' : /^(mp4|mkv)$/i.test(ext);
    if (!likelyFront || !prepare(readLocal)) discover();
    return function () { canceled = true; if (cancelRequest) cancelRequest(); };
  }

  // Detay sayfası rozetleri: "Türkçe ses", "İngilizce altyazı" ...
  // Detay rozetleri: tüm ses dilleri; altyazı çoksa yalnızca tercih edilenler + "N altyazı dili" özeti
  A.langBadges = function (pr) {
    var out = [], seen = {}, subs = [];
    function mine(lang) { return langIs(lang, A.prefs.audio) || (A.prefs.audio === 'en-hi' && langIs(lang, 'hi')) || langIs(lang, A.prefs.sub); }
    pr.audio.forEach(function (t) {
      var name = A.langName(t.lang);
      if (seen['a' + name]) return;
      seen['a' + name] = 1;
      out.push({ text: name + ' ses', tr: mine(t.lang) });
    });
    pr.subs.forEach(function (t) {
      var name = A.langName(t.lang);
      if (t.forced || seen['s' + name]) return;
      seen['s' + name] = 1;
      subs.push({ text: name + ' altyazı', tr: mine(t.lang) });
    });
    if (subs.length > 4) {
      out = out.concat(subs.filter(function (b) { return b.tr; }));
      out.push({ text: subs.length + ' altyazı dili' });
    } else {
      out = out.concat(subs);
    }
    out.sort(function (a, b) { return (b.tr ? 1 : 0) - (a.tr ? 1 : 0); });
    return out;
  };

  // ---------------------------------------------------------------- oynatıcı ekranı

  var P = {};

  function pickAudio(list, pref) {
    if (pref === 'en-hi') {
      var english = pickAudio(list, 'en');
      return english >= 0 ? english : pickAudio(list, 'hi');
    }
    var i;
    if (pref === 'orig') {
      for (i = 0; i < list.length; i++) if (!langIs(list[i].lang, 'tr')) return i;
      return -1;
    }
    for (i = 0; i < list.length; i++) if (langIs(list[i].lang, pref)) return i;
    return -1;
  }
  function pickSub(list, pref) {
    var best = -1;
    for (var i = 0; i < list.length; i++) {
      if (!langIs(list[i].lang, pref)) continue;
      if (!list[i].forced && !isSdh(list[i])) return i;
      if (best < 0) best = i;
    }
    return best;
  }

  function audioCount() { return P.v.audioTracks ? P.v.audioTracks.length : 0; }
  function activeAudio() {
    var at = P.v.audioTracks;
    if (at) for (var i = 0; i < at.length; i++) if (at[i].enabled) return i;
    return 0;
  }
  // Ses kanalı listesi: dosyadan okunan adlar, yoksa TV'nin verdiği dil kodları
  function audioList() {
    var n = audioCount(), out = [];
    var f = P.probe && P.probe.audio.length === n ? P.probe.audio : null;
    for (var i = 0; i < n; i++) {
      var t = f ? f[i] : { lang: P.v.audioTracks[i].language, name: P.v.audioTracks[i].label };
      out.push({ i: i, lang: t.lang, label: A.langName(t.lang), codec: f ? f[i].codec : '' });
    }
    return out;
  }

  function selectAudio(idx) {
    var at = P.v.audioTracks;
    if (!at) return;
    for (var i = 0; i < at.length; i++) at[i].enabled = (i === idx);
    A.log('ses kanalı: ' + idx);
    checkFrames();
  }

  // Gömülü altyazı LG medya servisiyle açılır (HTML5 textTracks bunları göstermiyor)
  function cancelSubtitleIndex() {
    if (P.cancelSubtitleIndex) P.cancelSubtitleIndex();
    P.cancelSubtitleIndex = null;
  }

  function stopSubOverlay() {
    cancelSubtitleIndex();
    if (!P.stopOverlay) return;
    // A timing preview belongs to the captions on screen.
    if (P.timing) closePop();
    P.stopOverlay();
    P.stopOverlay = null;
  }

  // ---- subtitle timing
  // P.subOffset is the offset kept for the selected track of this source, in
  // tenths of a second, and P.subRate its speed conversion, 1 without one (see
  // subtitle-timing.js). They are set and dropped together and live in memory
  // only: a restart in place and a reconnect of the same track keep them.
  // Another track or download, Off and every load start at zero and 1.
  // P.timingChosen goes with them: the viewer kept a timing for this track,
  // whichever, also zero or one taken back with Undo since.
  function offsetFor(track) {
    if (P.offsetTrack !== track) {
      P.offsetTrack = track;
      P.subOffset = 0;
      P.subRate = 1;
      P.syncUndo = null;
      P.timingChosen = false;
    }
    return P.subOffset / 10;
  }

  function keptTiming() { return {tenths: P.subOffset, rate: P.subRate}; }
  function keepTiming(timing) {
    P.subOffset = timing.tenths;
    P.subRate = timing.rate;
  }

  // Only captions Velvo draws can move: 'ready', else why not.
  function timingState() {
    if (P.subSel === -1) return 'off';
    if (P.stopOverlay && P.stopOverlay.setOffset) return 'ready';
    return P.recovery ? 'reconnecting' : 'native';
  }

  // The caption times of the subtitle tracks inside this very copy. MP4
  // tracks and MKV tracks used before have their times in memory. For other
  // MKV tracks the relay reads them from the index it holds, once. None of
  // this opens a connection to the provider. cb(state, lists) with state 'ok'
  // or why there are none, 'pending' while they may still come. It may answer
  // before it returns a function that cancels it.
  function builtInTimes(cb) {
    var probe = P.probe, stopped = false, read = null;
    var tracks = probe ? probe.subs.filter(function (track) { return !track.forced; }) : [];
    function compare(status, lists) {
      if (stopped || P.probe !== probe) return;
      if (status === 'ok') probe.relayTimes = lists;
      var loadable = false;
      var times = tracks.map(function (track) {
        loadable = loadable || !!(probe.mkv && probe.mkv.cuesOffset !== null && track.number && !track.nativeOnly && A.supportsMkvText(track.codec));
        return track.samples || track.mkvIndex && track.mkvIndex.samples || track.number && lists[track.number];
      }).filter(function (list) { return list && list.length; });
      if (!times.length) cb(status === 'pending' ? 'pending' : status === 'missing' && loadable ? 'missing' : 'no-times', []);
      else cb('ok', A.subtitlePicker ? A.subtitlePicker.distinct(times) : times);
    }
    if (!probe) cb('pending', []);
    else if (probe.status !== 'tamam') cb('unread', []);
    else if (!probe.subs.length) cb('no-tracks', []);
    else if (probe.relayTimes) compare('ok', probe.relayTimes);
    else if (probe.container === 'mkv' && P.usingRelay && P.relayUrl && A.readRelaySubtitleTimes &&
        tracks.some(function (track) { return !track.mkvIndex; })) read = A.readRelaySubtitleTimes(P.relayUrl, compare);
    else compare('missing', {});
    return function () { stopped = true; if (read) read(); };
  }

  // Compares the downloaded captions on screen with those tracks, only when
  // asked. cb gets a result of A.subtitleSync.find or the reason there is
  // nothing to compare with. Returns a function that cancels it.
  function syncTiming(cues, cb) {
    var cancel = null, stopped = false;
    var timer = setTimeout(function () {
      var read = builtInTimes(function (state, lists) {
        if (stopped) return;
        if (state !== 'ok') cb({state: state});
        else cancel = A.subtitleSync.find(cues, lists, P.v.duration, cb);
      });
      cancel = cancel || read; // an answer may come before it returns
    }, 0);
    return function () {
      stopped = true;
      clearTimeout(timer);
      if (cancel) cancel();
    };
  }

  // suggested, when given, is an answer of automatic sync the picker already
  // has. The panel previews it as if the viewer had just asked for it.
  function openTiming(suggested) {
    if (P.suspended || P.timing || timingState() !== 'ready') return;
    var overlay = P.stopOverlay;
    function live() { return owned() && P.stopOverlay === overlay; }
    closePop(true);
    P.popOpen = 'timing';
    P.popAnchor = P.bSub;
    clearTimeout(P.osdTimer);
    // Hides the other controls and lifts the captions above the panel.
    P.el.classList.add('timing');
    var external = P.subSel === EXTERNAL_SUBTITLE && !!A.subtitleSync, cues = P.externalCues;
    P.timing = A.subtitleTiming.open(P.el, keptTiming(), {
      sync: external ? function (cb) {
        var known = suggested;
        suggested = null;
        if (known) {
          var timer = setTimeout(function () { if (live() && P.externalCues === cues) cb(known); }, 0);
          return function () { clearTimeout(timer); };
        }
        return syncTiming(cues, function (result) { if (live() && P.externalCues === cues) cb(result); });
      } : null,
      undo: external && P.syncUndo ? function () {
        if (live() && P.syncUndo) {
          keepTiming(P.syncUndo);
          P.syncUndo = null;
          overlay.setOffset(P.subOffset / 10, P.subRate);
        }
        return keptTiming();
      } : null,
      // Text not read yet waits for Keep: only a kept offset moves the reads.
      preview: function (timing) {
        if (live()) overlay.preview(timing.tenths / 10, function (missing) { if (P.timing) P.timing.missing(missing); }, timing.rate);
      },
      keep: function (timing, synced) {
        if (live()) {
          // Undo takes back the last change if automatic sync made it.
          if (timing.tenths !== P.subOffset || timing.rate !== P.subRate) P.syncUndo = synced ? keptTiming() : null;
          keepTiming(timing);
          P.timingChosen = true;
          A.toast(A.t('Altyazı zamanlaması') + ': ' + A.subtitleTiming.describe(timing.tenths, timing.rate));
        }
        closePop();
      },
      cancel: function () {
        closePop();
        openPop('sub');
        A.focus.set(A.focus.byKey('sub-timing'));
      }
    });
    var ask = suggested && A.focus.byKey('timing-auto');
    if (ask) { A.focus.set(ask); ask.onok(); }
  }

  // Ends the panel. Captions and reads go on at the kept offset. Whatever
  // was not kept is dropped.
  function endTiming() {
    var timing = P.timing;
    if (!timing) return;
    P.timing = null;
    timing.close();
    P.el.classList.remove('timing');
    if (P.stopOverlay && P.stopOverlay.setOffset) P.stopOverlay.setOffset(P.subOffset / 10, P.subRate);
  }

  var EXTERNAL_SUBTITLE = -2;

  function useSavedSubtitle(saved, cb, cues) {
    // Choosing the file already on screen again keeps its timing.
    if (!cues && P.subSel === EXTERNAL_SUBTITLE && P.externalText === saved.text) cues = P.externalCues;
    selectSub(EXTERNAL_SUBTITLE, function (err) {
      if (!err) { P.externalLanguage = saved.language; P.externalText = saved.text; P.externalId = saved.id; P.externalAutomatic = !!saved.automatic; }
      cb(err);
    }, false, cues || A.parseSubtitleFile(saved.text));
  }

  function selectSub(idx, cb, nativeOnly, cues, canApply, quiet) {
    cancelSubtitleIndex();
    var v = P.v, id = v.mediaId, token = P.subRequest = (P.subRequest || 0) + 1;
    function current() { return owned() && P.v === v && v.mediaId === id && P.subRequest === token; }
    function canSelect() { return current() && (!canApply || canApply()); }
    function done(err) {
      if (!canSelect()) return;
      if (err) { if (!quiet) A.toast('Altyazı seçilemedi'); if (cb) cb(err); return; }
      P.subSel = idx;
      offsetFor(idx === EXTERNAL_SUBTITLE ? P.externalCues : idx);
      applySubStyle();
      if (cb) cb(null);
    }
    if (!id) { done('mediaId yok'); return; }
    if (idx === EXTERNAL_SUBTITLE) {
      var external = !cues && !P.externalCues && A.externalSubtitle.get(P.sourceItem || P.item, false, P.subtitleSource);
      cues = cues || P.externalCues || (external && A.parseSubtitleFile(external.text));
      if (!cues || !cues.length) { done('Altyazılar okunamadı'); return; }
      A.luna('luna://com.webos.media/setSubtitleEnable', { mediaId: id, enable: false }, function (err) {
        if (!current()) return;
        if (canApply && !canApply()) {
          if (!err && P.subSel >= 0 && !P.stopOverlay) selectSub(P.subSel, null, true);
          return;
        }
        if (err) { done(err); return; }
        stopSubOverlay();
        if (P.externalCues !== cues) P.externalText = P.externalId = null;
        P.externalCues = cues;
        P.stopOverlay = A.externalSubtitleOverlay(v, P.overlay, cues, offsetFor(cues), P.subRate);
        done(null);
      });
      return;
    }
    var track = P.probe && P.probe.subs[idx];
    var mkv = P.probe && P.probe.mkv;
    var mkvText = !nativeOnly && P.overlay && mkv && track && track.number && !track.nativeOnly &&
      mkv.cuesOffset !== null && mkv.secondsPerTick > 0 && A.supportsMkvText(track.codec);
    if (mkvText && !track.mkvIndex) {
      var info = { track: track.number, segmentStart: mkv.segmentStart, cuesOffset: mkv.cuesOffset, secondsPerTick: mkv.secondsPerTick };
      P.cancelSubtitleIndex = A.loadMkvTextIndex(P.url, info, function (err, index) {
        if (!canSelect()) return;
        P.cancelSubtitleIndex = null;
        if (!err) track.mkvIndex = index;
        selectSub(idx, cb, !!err, null, canApply, quiet);
      });
      return;
    }
    var samples = mkvText ? track.mkvIndex.samples : track && track.samples;
    var total = mkvText ? track.mkvIndex.total : P.probe && P.probe.totalBytes;
    var decode = mkvText ? function (bytes, sample) { return A.decodeMkvTextBlock(bytes, sample, track.codec); } : null;
    if (!nativeOnly && P.overlay && samples && samples.length) {
      A.luna('luna://com.webos.media/setSubtitleEnable', { mediaId: id, enable: false }, function (err) {
        if (!canSelect()) return;
        if (err) { selectSub(idx, cb, true, null, canApply, quiet); return; }
        stopSubOverlay();
        var reads = P.subtitleReads || (P.subtitleReads = []);
        var readState = reads[idx] || (reads[idx] = {});
        P.stopOverlay = A.subtitleOverlay(v, P.overlay, P.url, samples, total, function () {
          if (!current()) return;
          stopSubOverlay();
          A.toast('Özel altyazı okunamadı; TV altyazısına geçiliyor');
          selectSub(idx, function (error) {
            if (error) P.subSel = -1;
            labels();
          }, true);
        }, decode, readState, offsetFor(idx));
        done(null);
      });
      return;
    }
    A.luna('luna://com.webos.media/setSubtitleEnable', { mediaId: id, enable: idx >= 0 }, function (err) {
      if (!canSelect()) return;
      if (err) { done(err); return; }
      if (idx < 0) { stopSubOverlay(); done(null); return; }
      A.luna('luna://com.webos.media/selectTrack', { mediaId: id, type: 'text', index: idx }, function (error) {
        if (!canSelect()) return;
        if (!error) stopSubOverlay();
        done(error);
      });
    });
  }

  // ---- altyazı görünümü (LG medya servisi; gömülü altyazıyı TV kendisi çizer)
  A.SUB_SIZES = [[1, 'Küçük'], [2, 'Normal'], [3, 'Büyük'], [4, 'Çok büyük']];
  A.SUB_COLORS = [[2, 'Beyaz', '#ffffff'], [0, 'Sarı', '#ffe14d'], [3, 'Yeşil', '#5cf08c'], [4, 'Mavi', '#66b3ff'], [5, 'Gri', '#c8c8c8']];
  A.SUB_BGS = [['none', 'Yok'], ['half', 'Yarı saydam'], ['box', 'Siyah kutu']];
  A.SUB_POS = [[-2, 'Daha aşağı'], [0, 'Normal'], [2, 'Biraz yukarı'], [4, 'Yukarı']];
  function nameOf(list, v) { for (var i = 0; i < list.length; i++) if (list[i][0] === v) return list[i][1]; return String(v); }
  function stepIn(list, v, d) {
    var i = 0;
    for (var j = 0; j < list.length; j++) if (list[j][0] === v) i = j;
    return list[Math.max(0, Math.min(list.length - 1, i + d))][0];
  }

  function applySubStyle() {
    var id = P.v.mediaId, pr = A.prefs, m = 'luna://com.webos.media/';
    if (!id || P.subSel === -1) return;
    if (P.stopOverlay) {
      P.overlay.style.fontSize = ({ 1: 28, 2: 34, 3: 42, 4: 52 }[pr.subSize] || 28) + 'px';
      var color = A.SUB_COLORS.filter(function (c) { return c[0] === pr.subColor; })[0];
      P.overlay.style.color = color ? color[2] : '#fff';
      P.overlay.style.bottom = (7 + (pr.subPos || 0)) + '%';
      return;
    }
    A.luna(m + 'setSubtitleFontSize', { mediaId: id, fontSize: pr.subSize });
    A.luna(m + 'setSubtitleColor', { mediaId: id, color: pr.subColor });
    A.luna(m + 'setSubtitlePosition', { mediaId: id, position: pr.subPos });
    // Not: setSubtitleBackground* ve setSubtitleSync webOS 3.x'te kabul edilip yok sayılıyor (TV'de denendi)
  }

  // ---- dizi başına seçim hafızası: bir bölümde seçilen ses/altyazı sonraki bölümlerde de uygulanır
  function trackMem() { return A.store.get(A.pk('sahne_trackmem'), {}); }

  // Whether the account and profile that started playback are still active.
  // Playback belongs to them: afterwards its events, timers and late
  // replies are ignored, and it saves, credits and forgets nothing.
  function owned() { return !P.owner || P.owner.creds === A.creds && P.owner.profile === A.profileId; }

  function rememberTracks(audioIdx) {
    var it = P.item;
    if (!it || !owned() || it.kind !== 'series' || !it.seriesId) return;
    var auds = audioList(), a = auds[audioIdx != null ? audioIdx : activeAudio()];
    var subs = P.probe ? P.probe.subs : [], s = P.subSel >= 0 ? subs[P.subSel] : null;
    var mem = trackMem(), previous = mem[it.seriesId];
    mem[it.seriesId] = { audio: a ? normLang(a.lang) : null, sub: s ? normLang(s.lang) : 'off', sdh: s ? isSdh(s) : false, forced: s ? !!s.forced : false, t: Date.now() };
    if (P.subSel === EXTERNAL_SUBTITLE || (P.autoSubtitle && audioIdx != null)) {
      // An episode-specific download or an audio-only change must not set a series subtitle preference.
      mem[it.seriesId].sub = previous ? previous.sub : null;
      mem[it.seriesId].sdh = previous ? previous.sdh : false;
      mem[it.seriesId].forced = previous ? previous.forced : false;
    }
    var keys = Object.keys(mem);
    if (keys.length > 200) { // en eski kayıtları buda
      keys.sort(function (x, y) { return mem[x].t - mem[y].t; });
      keys.slice(0, keys.length - 200).forEach(function (k) { delete mem[k]; });
    }
    A.store.set(A.pk('sahne_trackmem'), mem);
    A.log('seçim hatırlandı: ' + JSON.stringify(mem[it.seriesId]));
  }

  // Hafızadaki altyazıya en çok benzeyeni bul: aynı dil, mümkünse aynı türde (işitme engelli / zorunlu)
  function pickSubLike(list, mem) {
    var best = -1;
    for (var i = 0; i < list.length; i++) {
      if (!langIs(list[i].lang, mem.sub)) continue;
      if (isSdh(list[i]) === !!mem.sdh && !!list[i].forced === !!mem.forced) return i;
      if (best < 0) best = i;
    }
    return best;
  }

  function applyPrefs() {
    if (P.applied || !P.probe || P.v.readyState < 1 || !P.v.mediaId) return;
    P.applied = true;
    var msg = [], auds = audioList(), subs = P.probe.subs;
    var mem = P.item.kind === 'series' ? trackMem()[P.item.seriesId] : null;
    var fromMem = false;

    var ai = -1;
    if (mem && mem.audio) { ai = pickAudio(auds, mem.audio); if (ai >= 0) fromMem = true; }
    if (ai < 0) ai = pickAudio(auds, A.prefs.audio);
    if (ai >= 0 && ai !== activeAudio()) selectAudio(ai);
    var cur = auds[ai >= 0 ? ai : activeAudio()];
    if (cur && auds.length > 1) msg.push(cur.label + ' ses');

    function autoSub(index, remembered) {
      selectSub(index, function (err) {
        if (err) return;
        labels();
        A.toast((remembered ? 'Son seçimin: ' : '') + A.langName(subs[index].lang) + ' altyazı');
      });
    }
    var memSub = mem && mem.sub && (mem.sub === 'off' ? -2 : pickSubLike(subs, mem));
    if (P.manualSubtitle) return;
    if (mem && memSub === -2) {
      fromMem = true; // bu dizide altyazıyı kapatmıştın
    } else if (mem && typeof memSub === 'number' && memSub >= 0) {
      fromMem = true;
      if (P.autoSubtitle && langIs(subs[memSub].lang, 'en')) {
        P.autoSubtitle.embedded = memSub;
        P.autoSubtitle.remembered = true;
      } else autoSub(memSub, true);
    } else if (P.autoSubtitle) {
      // Keep the remembered language even when this episode lacks the track.
      if (!mem || !mem.sub || langIs(mem.sub, 'en')) {
        var english = pickSub(subs, 'en');
        if (english >= 0) P.autoSubtitle.embedded = english;
        else if (A.externalSubtitle) {
          var saved = A.externalSubtitle.get(P.sourceItem, true, P.subtitleSource);
          var cues = saved && A.parseSubtitleFile(saved.text);
          if (cues && cues.length) {
            // One Velvo found is checked again on the TV, without a request to
            // the search. A choice by hand is not questioned.
            if (saved.automatic) P.autoSubtitle.saved = saved.text;
            useSavedSubtitle(saved, labels, cues);
          } else P.autoSubtitle.eligible = P.probe.status === 'tamam' && !P.subtitleSource.subtitleUnverified &&
            (!A.externalSubtitle.canMatch || A.externalSubtitle.canMatch(P.subtitleSource));
        }
      }
    } else if (A.prefs.sub !== 'off' && subs.length) {
      var sameLang = cur && langIs(cur.lang, A.prefs.sub);
      if (!(A.prefs.subOffWithTrAudio && sameLang)) {
        var si = pickSub(subs, A.prefs.sub);
        if (si >= 0) autoSub(si, false);
        else applySavedSubtitle();
      }
    } else if (A.prefs.sub !== 'off') {
      applySavedSubtitle();
    }
    function applySavedSubtitle() {
      if (!A.externalSubtitle || P.item.kind === 'live') return;
      var saved = A.externalSubtitle.get(P.sourceItem || P.item, false, P.subtitleSource);
      if (saved && langIs(saved.language, A.prefs.sub)) useSavedSubtitle(saved, labels);
    }
    if (memSub === -2 && !msg.length) msg.push('altyazı kapalı');
    if (msg.length) A.toast((fromMem ? 'Son seçimin: ' : '') + msg.join(' · '));
  }

  // ---- ilerleme kaydı
  // Keep alternate source IDs apart from the original watch-history record.
  // The opaque scope changes only with the saved account.
  var sourceAccount, sourceProfile, movieSources = {}, workedCopies = {}, workedSeries = {}, scannedSizes = {}, workedOrder = 0, scopeUnavailable = false;
  var RESUME_SCOPE = 'velvo_resume_account_scope', RESUME_SOURCES = 'velvo_resume_sources_';
  var DECODED_SIZES = 'velvo_decoded_sizes_', DECODED_VERSION = 1, DECODED_LIMIT = 200, SCANNED_LIMIT = 200;

  function sameResumeAccount(a, b) {
    if (!a || !b) return false;
    if (a.type === 'm3u' || b.type === 'm3u') return a.type === b.type && a.url === b.url;
    return !!a.base && a.base === b.base && a.user === b.user && a.pass === b.pass;
  }

  // The scope is a random token. A.resumeAccountChanged puts it into the
  // account that is saved next, so one write replaces both and no launch can
  // pair an account with the scope of another one. An account saved by an
  // earlier version has none in it and keeps using RESUME_SCOPE, which no
  // other account reads.
  function newToken() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + '-' + Math.random().toString(36).slice(2);
  }
  function token(value) { return typeof value === 'string' && /^[a-z0-9-]{10,80}$/.test(value) ? value : null; }

  function newResumeScope() {
    var scope = newToken();
    A.store.set(RESUME_SCOPE, scope);
    scopeUnavailable = A.store.get(RESUME_SCOPE, null) !== scope;
    return scopeUnavailable ? null : scope;
  }

  function scopeOf(saved, create) {
    if (saved.scope !== undefined) return token(saved.scope);
    return (!scopeUnavailable && token(A.store.get(RESUME_SCOPE, null))) || (create ? newResumeScope() : null);
  }

  // A list address up to its query and the query without the value of its
  // password, or null unless there is exactly one username and one password.
  function listAddress(url) {
    var parts = /^(https?:\/\/[^\/?#@\s]+\/[^?#\s]*)\?([^?#;\s]+)$/i.exec(String(url || '')), counts = {username: 0, password: 0}, password = '', clear = true;
    if (!parts) return null;
    var rest = parts[2].split('&').map(function (field) {
      var at = field.indexOf('='), name = (at < 0 ? field : field.slice(0, at)).toLowerCase();
      if (!/^[a-z0-9_.-]+$/.test(name)) clear = false;
      if (!Object.prototype.hasOwnProperty.call(counts, name)) return field;
      counts[name]++;
      if (at < 0 || at === field.length - 1) clear = false;
      if (name === 'username') return field;
      password = field.slice(at + 1);
      return field.slice(0, at + 1);
    });
    return clear && counts.username === 1 && counts.password === 1 ? {rest: parts[1] + '?' + rest.join('&'), password: password} : null;
  }

  // Whether two different accounts are one after a new password: nothing else
  // differs, and it is clear which part is the password.
  function onlyPasswordChanged(a, b) {
    if (!a || !b) return false;
    if (a.type === 'm3u' || b.type === 'm3u') {
      var from = a.type === b.type && listAddress(a.url), to = from && listAddress(b.url);
      return !!to && from.rest === to.rest && from.password !== to.password;
    }
    return !!a.base && a.base === b.base && !!a.user && a.user === b.user && !!a.pass && !!b.pass && a.pass !== b.pass;
  }

  // Called before next, or null after signing out, is saved as the account.
  // Gives next its scope and must therefore see the very object that is saved.
  // Only a new password takes the subtitles saved by hand along: files is the
  // scope they are kept under, unless it is the current one, and oldFiles
  // says that those of versions without scopes are this account's.
  A.resumeAccountChanged = function (old, next) {
    var saved = A.store && A.store.get('iptv_creds', null), files;
    if (A.store && next) {
      ['scope', 'files', 'oldFiles'].forEach(function (name) { delete next[name]; });
      if (sameResumeAccount(saved, next)) {
        ['scope', 'files', 'oldFiles'].forEach(function (name) { if (saved[name] !== undefined) next[name] = saved[name]; });
      } else {
        next.scope = newToken();
        if (onlyPasswordChanged(saved, next)) {
          files = token(saved.files) || scopeOf(saved, true);
          if (files) next.files = files;
          if (saved.scope === undefined || saved.oldFiles === true) next.oldFiles = true;
        }
      }
    }
    if (sameResumeAccount(old, next)) return;
    if (A.forgetGenreEvidence) A.forgetGenreEvidence();
    movieSources = {};
    workedCopies = {};
    workedSeries = {};
    scannedSizes = {};
  };

  A.clearResumeProfile = function (id) {
    if (sourceProfile === id) { movieSources = {}; workedCopies = {}; workedSeries = {}; scannedSizes = {}; }
    if (!A.store) return;
    A.store.set(RESUME_SOURCES + id, null);
    A.store.set(DECODED_SIZES + id, null);
  };

  // A switch of profiles ends what scans of the last one may still label,
  // also when that one is back before anything was looked up.
  A.forgetScans = function () { scannedSizes = {}; };

  function scopedMovieSources() {
    if (sourceAccount !== A.creds || sourceProfile !== A.profileId) {
      sourceAccount = A.creds;
      sourceProfile = A.profileId;
      movieSources = {};
      workedCopies = {};
      workedSeries = {};
      scannedSizes = {};
    }
    return movieSources;
  }

  // The account saved on the TV if it is the active one, or null.
  function savedAccount() {
    var saved = A.store && A.creds ? A.store.get('iptv_creds', null) : null;
    return sameResumeAccount(A.creds, saved) ? saved : null;
  }
  A.accountSaved = function () { return !!savedAccount(); };

  // The token that ties data kept across launches to the saved Xtream
  // account, or null for M3U lists, an unsaved account or unavailable
  // storage. A new account gets a new token. With lists, a saved M3U list has
  // one too, for data that names the film and not only its place in the list.
  A.accountStoreScope = function (create, lists) {
    var saved = A.creds && (A.creds.type !== 'm3u' || lists) ? savedAccount() : null;
    return saved ? scopeOf(saved, create) : null;
  };

  // Where the subtitles saved by hand and the download counts of the active
  // account are: {scope, old}. old is true if those saved before there were
  // scopes are its own.
  A.accountFiles = function (create) {
    var saved = savedAccount();
    if (!saved) return {scope: null, old: false};
    return {scope: token(saved.files) || scopeOf(saved, create), old: saved.scope === undefined || saved.oldFiles === true};
  };

  // Playback evidence is kept per profile within the account scope.
  function storedMovieSources(create) {
    var scope = A.profileId ? A.accountStoreScope(create) : null;
    if (!scope) return null;
    var record = A.store.get(RESUME_SOURCES + A.profileId, null);
    if (!record || record.scope !== scope || !record.entries || typeof record.entries !== 'object' || Array.isArray(record.entries)) {
      return create ? {scope: scope, entries: {}} : null;
    }
    return record;
  }

  function sourceId(id) {
    return /^(?:0|[1-9]\d{0,15})$/.test(String(id)) && +id <= 9007199254740991 ? +id : null;
  }

  function sourceExt(ext) { return typeof ext === 'string' && /^(?:mp4|mkv|m4v|mov|avi|wmv|webm|mpg|mpeg|ts|m3u8)$/.test(ext); }
  function sourceYear(item) { return /^(?:18|19|20|21)\d\d$/.test(item.year) ? +item.year : 0; }
  function sourceImdb(item) { return typeof item.imdbId === 'string' && /^tt\d{7,12}$/i.test(item.imdbId) ? item.imdbId.toLowerCase() : ''; }

  function sourceIdentityMatches(item, saved) {
    var year = sourceYear(item), imdbId = sourceImdb(item);
    return (!saved.year || !year || saved.year === year) && (!saved.imdbId || !imdbId || saved.imdbId === imdbId);
  }

  // The remembered alternate for a movie without changing it: null when
  // nothing valid is recorded, otherwise its source and whether it still
  // agrees with the movie's year and IMDb ID.
  function lookupMovieSource(item) {
    var key = 'm' + item.id, session = scopedMovieSources();
    if (Object.prototype.hasOwnProperty.call(session, key)) {
      var selected = session[key];
      return selected ? {source:selected.source, matches:sourceIdentityMatches(item, selected)} : null;
    }
    var record = storedMovieSources(false), saved = record && record.entries[key];
    if (!saved || sourceId(item.id) === null || typeof saved.id !== 'number' || sourceId(saved.id) === null ||
        saved.id === +item.id || !sourceExt(saved.ext) ||
        (saved.year != null && (typeof saved.year !== 'number' || sourceYear(saved) !== saved.year)) ||
        (saved.imdbId != null && (typeof saved.imdbId !== 'string' || !sourceImdb(saved)))) return null;
    return {source:{kind:'movie', id:saved.id, ext:saved.ext, title:item.title, year:item.year, imdbId:item.imdbId, badges:[], subtitleUnverified:true},
      matches:sourceIdentityMatches(item, saved)};
  }

  A.resumeMovieSource = function (item) {
    var found = lookupMovieSource(item);
    if (found && !found.matches) { forgetMovieSource(item); return item; }
    return found && found.source || item;
  };

  // Read-only: the alternate this account and profile verified for a movie,
  // or null. Version menus mark it when no newer evidence exists.
  A.verifiedMovieSourceId = function (item) {
    if (!item || item.id == null) return null;
    var found = lookupMovieSource(item);
    return found && found.matches && found.source && String(found.source.id) !== String(item.id) ? found.source.id : null;
  };

  function validSize(width, height) {
    return Math.floor(width) === width && Math.floor(height) === height && width >= 160 && height >= 90 && width <= 16384 && height <= 16384;
  }

  // The frame size the TV reports for the playing source, or null.
  function decodedSize(v) {
    var width = +(v && v.videoWidth) || 0, height = +(v && v.videoHeight) || 0;
    return validSize(width, height) ? {width:width, height:height} : null;
  }

  // ---- Decoded frame sizes kept across launches
  // The size the TV decoded for one exact movie source or series episode
  // once its clock advanced, per profile within the account scope. An entry
  // is [width, height, container, hash of title and year, hash of the IMDb
  // ID or '']. Nothing else is stored: no play order, text or address.
  // Sources without a full identity, container and numeric ID are skipped.
  function decodedRecord(create) {
    var scope = A.profileId ? A.accountStoreScope(create) : null;
    if (!scope) return null;
    var record = A.store.get(DECODED_SIZES + A.profileId, null);
    if (!record || record.v !== DECODED_VERSION || record.scope !== scope || !record.entries || typeof record.entries !== 'object' ||
        Array.isArray(record.entries)) return create ? {v:DECODED_VERSION, scope:scope, entries:{}} : null;
    return record;
  }

  // The catalog listing a played source came from, as far as it is known.
  function playedListing(item, source) {
    return item.kind === 'series' ? item.listing || {id:item.seriesId, title:item.title} : source.listing || source;
  }

  function sizeIdentity(item, type) {
    return A.sizeIdentity ? A.sizeIdentity(item, type) : {title:'', year:'', imdb:'', ext:'', conflict:false, years:[], imdbs:[], key:'', imdbKey:''};
  }

  // The container playback opens for a stated extension: MP4 when none is
  // stated, as in A.streamUrl, and '', which matches nothing, for one that
  // is not known.
  function container(ext) {
    ext = String(ext || 'mp4').toLowerCase();
    return sourceExt(ext) ? ext : '';
  }

  // The size the TV decoded this session with the source it belongs to.
  function sessionSize(item, source, size) {
    return {width:size.width, height:size.height, from:sizeIdentity(playedListing(item, source), item.kind), ext:container(source.ext)};
  }

  // Whether that source is still the one a listing names: nothing both of
  // them state may differ, and neither the listing nor its cached Details
  // may contradict it or each other in a way playback did not already know.
  // What either leaves out is no difference, except that a movie listing
  // must open the same container now: the one movie_data in cached Details
  // names, else its own, else MP4. An item with an ID alone has none to
  // compare.
  // named: the listing must also have a title of its own to compare. now:
  // its identity, when already read.
  function sameListing(size, item, type, named, now) {
    now = now || sizeIdentity(item, type);
    var from = size.from, ext = type === 'movie' ? now.ext || item.ext || item.title != null && 'mp4' : '';
    return !(now.conflict && !from.conflict) && !(named && !now.title) && !['title', 'year', 'imdb'].some(function (name) {
      return now[name] && from[name] && now[name] !== from[name];
    }) && !['years', 'imdbs'].some(function (name) {
      return from[name].length ? now[name].some(function (value) { return from[name].indexOf(value) < 0; }) : now[name].length > 1;
    }) && (!ext || !!size.ext && container(ext) === size.ext);
  }

  function decodedKey(item, source) {
    if (item.kind === 'movie') return sourceId(source.id) === null ? '' : 'm' + sourceId(source.id);
    if (item.kind !== 'series' || sourceId(item.seriesId) === null || sourceId(item.id) === null) return '';
    return 'e' + sourceId(item.seriesId) + '.' + sourceId(item.id);
  }

  function rememberDecoded(item, source, size) {
    var key = decodedKey(item, source), record = key && size.ext && size.from.key && !item.detailsConflict ? decodedRecord(true) : null;
    if (!record) return;
    var entry = [size.width, size.height, size.ext, size.from.key, size.from.imdbKey], old = record.entries[key];
    // Playback that knows no IMDb ID keeps the one known for the same source.
    if (!entry[4] && Array.isArray(old) && old[2] === entry[2] && old[3] === entry[3] && typeof old[4] === 'string') entry[4] = old[4];
    if (JSON.stringify(old) === JSON.stringify(entry)) return;
    delete record.entries[key];
    record.entries[key] = entry;
    var keys = Object.keys(record.entries);
    keys.slice(0, Math.max(0, keys.length - DECODED_LIMIT)).forEach(function (old) { delete record.entries[old]; });
    A.store.set(DECODED_SIZES + A.profileId, record);
  }

  function forgetDecoded(item, source) {
    var record = decodedRecord(false), key = decodedKey(item, source);
    if (!record || !key || !Object.prototype.hasOwnProperty.call(record.entries, key)) return;
    delete record.entries[key];
    A.store.set(DECODED_SIZES + A.profileId, record);
  }

  // The stored sizes for one version menu, read once from storage so a
  // switched account, removed profile or damaged record gives nothing.
  // Returns lookups by movie ID and by series ID; each entry is
  // {width, height, ext, key, imdb}, to be used only when the listing still
  // has that container and identity.
  A.decodedSizes = function () {
    var record = decodedRecord(false), movies = Object.create(null), series = Object.create(null);
    if (!record) return null;
    Object.keys(record.entries).slice(-DECODED_LIMIT).forEach(function (key) {
      var entry = record.entries[key], match = /^(?:m(\d{1,16})|e(\d{1,16})\.(\d{1,16}))$/.exec(key);
      if (!match || !Array.isArray(entry) || entry.length !== 5 || typeof entry[0] !== 'number' || typeof entry[1] !== 'number' ||
          !validSize(entry[0], entry[1]) || !sourceExt(entry[2]) || typeof entry[3] !== 'string' || !entry[3] || typeof entry[4] !== 'string') return;
      var size = {width:entry[0], height:entry[1], ext:entry[2], key:entry[3], imdb:entry[4]};
      if (match[1]) movies[match[1]] = size;
      else (series[match[2]] || (series[match[2]] = Object.create(null)))[match[3]] = size;
    });
    return {movies:movies, series:series};
  };

  // Session evidence: the order in which copies advanced at the requested
  // position for this account and profile, and the frame size the TV
  // decoded for that exact copy. Only sizes are also kept across launches.
  function noteMovieWorked(source) {
    if (!source || source.id == null) return;
    scopedMovieSources();
    var old = workedCopies['m' + source.id];
    workedCopies['m' + source.id] = {order:++workedOrder, video:old && old.video || null};
  }

  A.movieWorkedOrder = function (item) {
    if (!item || item.id == null) return 0;
    scopedMovieSources();
    var entry = workedCopies['m' + item.id];
    return entry ? entry.order : 0;
  };

  // The decoded frame size of a movie copy that advanced in this session,
  // or null, also when item now names another source under the same ID.
  // Version labels read it on demand.
  A.movieWorkedVideo = function (item) {
    if (!item || item.id == null) return null;
    scopedMovieSources();
    var entry = workedCopies['m' + item.id];
    return entry && entry.video && sameListing(entry.video, item, 'movie') ? {width:entry.video.width, height:entry.video.height} : null;
  };

  // ---- Frame sizes from file headers
  // The size a track scan found in the header it read anyway, for one exact
  // movie source or series episode of this session, account and profile. It
  // is weaker evidence than a decoded size: one more claim for version
  // labels, never stored, and it marks and verifies nothing.

  // Whose scan this is, taken when it starts: the listing's identity and
  // container, and the account and profile through the current record. null,
  // so the scan changes nothing, for live channels and without a title to
  // match. known: the film whose identity an alternate borrows. When either
  // contradicts itself or its cached Details, the scan is not sure whose it
  // is: it labels nothing, but still shows that earlier evidence is old.
  function clearIdentity(from) { return !from.conflict && from.years.length <= 1 && from.imdbs.length <= 1; }
  function scanFor(item, source, known) {
    try {
      var series = item.kind === 'series', id = series ? item.id : source.id;
      if (!series && item.kind !== 'movie' || id == null || series && item.seriesId == null) return null;
      var origin = sessionSize(item, source, {});
      if (!origin.from.title || !origin.ext) return null;
      scopedMovieSources();
      origin.scope = scannedSizes;
      origin.series = series ? String(item.seriesId) : null;
      origin.id = String(id);
      origin.sure = clearIdentity(origin.from) && (!known || clearIdentity(sizeIdentity(known, item.kind)));
      return origin;
    } catch (e) { return null; } // never in the way of playback
  }

  // The same for a screen: kind 'movie' with a listing or saved movie and
  // the source its address names, the movie itself or its remembered
  // alternate, or kind 'series' with the show and one of its episodes.
  A.scanOrigin = function (kind, item, source) {
    var listing = item.listing || item;
    if (kind === 'series') return scanFor({kind:kind, id:source.id, seriesId:item.id, listing:listing}, source);
    var own = String(source.id) === String(item.id);
    return scanFor({kind:kind}, {id:source.id, ext:source.ext, listing:own ? listing : alternateListing(source, item, listing)},
      own || source.listing ? null : listing);
  };

  // An alternate's listing: its own when known, else what is known of the
  // film it stands in for.
  function alternateListing(source, item, known) {
    return source.listing || {id:source.id, title:known.title || item.title, year:known.year || item.year,
      imdbId:known.imdbId || item.imdbId, versionImdb:known.versionImdb};
  }

  // A scan about to read, for whoever it is for. Scans of one source count
  // in the order they start, however late they answer.
  var scanOrder = 0, forgottenOrder = 0;
  A.startScan = function (origin) { return origin ? {origin:origin, order:++scanOrder} : null; };

  // The newest scan decides, also when it cannot tell the size: that takes
  // back what an earlier one found and is kept, without a size, so a still
  // older answer changes nothing. forgottenOrder does the same for entries
  // dropped at the limit.
  function noteScanned(scan, size) {
    scopedMovieSources();
    var origin = scan && scan.origin;
    if (!origin || origin.scope !== scannedSizes) return;
    var key = origin.series === null ? 'm' + origin.id : 'e' + origin.series + '/' + origin.id, old = scannedSizes[key];
    if (scan.order < (old ? old.order : forgottenOrder)) return;
    var found = !!size && origin.sure && validSize(size.width, size.height);
    delete scannedSizes[key];
    scannedSizes[key] = {order:scan.order, width:found ? size.width : 0, height:found ? size.height : 0, from:origin.from, ext:origin.ext, series:origin.series, id:origin.id};
    var keys = Object.keys(scannedSizes);
    keys.slice(0, Math.max(0, keys.length - SCANNED_LIMIT)).forEach(function (dropped) {
      forgottenOrder = Math.max(forgottenOrder, scannedSizes[dropped].order);
      delete scannedSizes[dropped];
    });
  }

  A.movieScannedVideo = function (item) {
    if (!item || item.id == null) return null;
    scopedMovieSources();
    var size = scannedSizes['m' + item.id];
    return size && size.width && sameListing(size, item, 'movie', true) ? {width:size.width, height:size.height} : null;
  };

  // By episode ID, or null. See A.seriesWorkedVideo for containers.
  A.seriesScannedVideo = function (item, containers) {
    if (!item || item.id == null) return null;
    scopedMovieSources();
    var prefix = 'e' + item.id + '/', sizes = {};
    Object.keys(scannedSizes).forEach(function (key) {
      var size = scannedSizes[key];
      if (size.width && key.indexOf(prefix) === 0 && size.series === String(item.id)) sizes[size.id] = size;
    });
    return episodeSizes(sizes, item, containers, true);
  };

  // The same session evidence for series listings, kept apart from movies:
  // an episode whose clock advanced marks the series listing it was played
  // from. Nothing is inferred from clicks or other episodes.
  function noteWorked(item, source) {
    if (item.kind === 'movie') noteMovieWorked(source || item);
    else if (item.kind === 'series' && item.seriesId != null) {
      scopedMovieSources();
      var old = workedSeries['s' + item.seriesId];
      workedSeries['s' + item.seriesId] = {order:++workedOrder, episodes:old && old.episodes || {}};
    }
  }

  // The decoded size of the exact copy or episode that advanced. It never
  // changes the order above, so it marks nothing as last worked.
  function noteDecoded(item, source, size) {
    source = source || item;
    if (source.id == null) return;
    scopedMovieSources();
    size = sessionSize(item, source, size);
    if (item.kind === 'movie') {
      var copy = workedCopies['m' + source.id] || (workedCopies['m' + source.id] = {order:0, video:null});
      copy.video = size;
    } else if (item.kind === 'series' && item.seriesId != null) {
      var show = workedSeries['s' + item.seriesId] || (workedSeries['s' + item.seriesId] = {order:0, episodes:{}});
      delete show.episodes[String(item.id)];
      show.episodes[String(item.id)] = size;
      var keys = Object.keys(show.episodes);
      keys.slice(0, Math.max(0, keys.length - 60)).forEach(function (key) { delete show.episodes[key]; });
    } else return;
    rememberDecoded(item, source, size);
  }

  // Called once playback is verified and, while the element has not yet
  // reported a size, again from later readings of advancing playback.
  function readDecoded(v) {
    var size = decodedSize(v);
    P.sizeWanted = !size && P.item.kind !== 'live';
    if (size) noteDecoded(P.item, P.sourceItem, size);
  }

  A.seriesWorkedOrder = function (item) {
    if (!item || item.id == null) return 0;
    scopedMovieSources();
    var entry = workedSeries['s' + item.id];
    return entry ? entry.order : 0;
  };

  // Decoded sizes of episodes of a series listing that advanced in this
  // session, by episode ID, or null. They are samples of the listing.
  // containers, when given, are the containers the rows of each episode ID
  // in Details open: other episodes and other files are left out.
  A.seriesWorkedVideo = function (item, containers) {
    if (!item || item.id == null) return null;
    scopedMovieSources();
    var entry = workedSeries['s' + item.id];
    return entry ? episodeSizes(entry.episodes, item, containers) : null;
  };

  function episodeSizes(sizes, item, containers, named) {
    var out = null, ids = Object.keys(sizes), now = ids.length ? sizeIdentity(item, 'series') : null;
    ids.forEach(function (id) {
      var size = sizes[id], exts = containers ? containers[id] : [];
      if (!sameListing(size, item, 'series', named, now) || !exts || exts.some(function (ext) { return !ext || ext !== size.ext; })) return;
      (out || (out = {}))[id] = {width:size.width, height:size.height};
    });
    return out;
  }

  function rememberMovieSource(item, source, subtitleSource) {
    var key = 'm' + item.id, year = sourceYear(item), imdbId = sourceImdb(item);
    scopedMovieSources()[key] = {source:source, year:year, imdbId:imdbId, subtitleSource:subtitleSource};
    var id = sourceId(source.id);
    if (sourceId(item.id) === null || id === null || id === +item.id || !sourceExt(source.ext)) return;
    var record = storedMovieSources(true);
    if (!record) return;
    var entry = {id:id, ext:source.ext};
    if (year) entry.year = year;
    if (imdbId) entry.imdbId = imdbId;
    delete record.entries[key];
    record.entries[key] = entry;
    var keys = Object.keys(record.entries);
    keys.slice(0, Math.max(0, keys.length - 100)).forEach(function (old) { delete record.entries[old]; });
    A.store.set(RESUME_SOURCES + A.profileId, record);
  }

  function forgetMovieSource(item) {
    var key = 'm' + item.id;
    // A failed storage write must not resurrect this source in the session.
    scopedMovieSources()[key] = null;
    var record = storedMovieSources(false);
    if (!record || !Object.prototype.hasOwnProperty.call(record.entries, key)) return;
    delete record.entries[key];
    A.store.set(RESUME_SOURCES + A.profileId, record);
  }

  function saveProgress(final) {
    var it = P.item, v = P.v;
    // A pending resume, start or restart keeps the saved place until the
    // clock shows playback where the viewer asked for it.
    if (!it || !owned() || it.kind === 'live' || P.recovery || P.resumeAttempt || P.restartAttempt || P.advanceCheck || !v.duration || !isFinite(v.duration)) return;
    if (P.scrub && P.scrub.pending() && !final) return;
    var t = place(v), dur = v.duration, finished = t / dur > 0.95;
    var subtitleHistory = A.externalSubtitle && A.externalSubtitle.historyEvidence ? A.externalSubtitle.historyEvidence(it) : null;
    if (it.kind === 'movie') {
      A.progress.put('m' + it.id, { type: 'movie', hidden: false, id: it.id, title: it.title, year: it.year, imdbId: it.imdbId, badges: it.badges, poster: it.poster, backdrop: it.backdrop, ext: it.ext, t: finished ? 0 : t, dur: dur, subtitleHistory: subtitleHistory });
    } else {
      A.progress.put('e' + it.id, { t: finished ? dur : t, dur: dur });
      var next = P.queue && P.queue[P.qi + 1];
      if (finished && next) {
        A.progress.put('s' + it.seriesId, { type: 'series', id: it.seriesId, epId: next.id, season: next.season, epNum: next.num, epTitle: next.title, ext: next.ext, title: it.title, poster: it.poster, backdrop: it.backdrop, t: 0, dur: 0, hidden: false, subtitleHistory: subtitleHistory });
      } else {
        A.progress.put('s' + it.seriesId, { type: 'series', id: it.seriesId, epId: it.id, season: it.season, epNum: it.epNum, epTitle: it.epTitle, ext: it.ext, title: it.title, poster: it.poster, backdrop: it.backdrop, t: t, dur: dur, hidden: finished && !next, subtitleHistory: subtitleHistory });
      }
    }
  }

  // ---- kontroller (üst bilgi + alt düğme çubuğu)

  var IC = {
    rew: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 108-8H9"/><path d="M11 1L8 4l3 3"/><text x="12" y="15.5" font-size="7" text-anchor="middle" fill="currentColor" stroke="none" font-weight="700">10</text></svg>',
    fwd: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 11-8-8h3"/><path d="M13 1l3 3-3 3"/><text x="12" y="15.5" font-size="7" text-anchor="middle" fill="currentColor" stroke="none" font-weight="700">10</text></svg>',
    lang: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.9 3.1C2.5 2.3 3.4 1.9 4.4 1.9C6 1.9 7.1 2.8 7.1 4.2C7.1 5.7 6 6.6 4.5 6.6H3.7M4.5 6.6C6.4 6.6 7.7 7.7 7.7 9.4C7.7 11.2 6.4 12.3 4.5 12.3C3.1 12.3 2 11.8 1.3 10.8M6.4 6.2C7.6 7.9 9.4 8.4 11.6 7.7M11.6 1.9V13.2M9.4 1.9H13.8"/><path d="M13.4 22.1L17.9 11.3L22.4 22.1M15 18.6H20.8"/></svg>',
    cc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10.5 10.5a2 2 0 100 3M17 10.5a2 2 0 100 3" stroke-linecap="round"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M5 5v14l10-7z"/><rect x="16" y="5" width="3" height="14" rx="1"/></svg>',
    restart: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="3" height="14" rx="1"/><path d="M19 5v14L9 12z"/></svg>'
  };

  function osdVisible() { return !P.bottom.classList.contains('off'); }

  function osd(show) {
    clearTimeout(P.osdTimer);
    P.top.classList.toggle('off', !show);
    P.bottom.classList.toggle('off', !show);
    if (show) { armHide(); return; }
    closePop(true);
    if (A.focus.cur) A.focus.cur.classList.remove('focus');
    A.focus.cur = null;
  }

  // Oynarken 5 sn dokunulmazsa kontrolleri gizle (duraklatılmışken ve liste açıkken gizleme)
  function armHide() {
    clearTimeout(P.osdTimer);
    if (!P.v.paused && !P.popOpen) P.osdTimer = setTimeout(function () { osd(false); }, 5000);
  }

  function showControls(key) {
    var wasVisible = osdVisible();
    osd(true);
    if (!wasVisible || !A.focus.cur) A.focus.set(A.focus.byKey(key || 'p-play'));
  }

  function updateBar(t) {
    if (P.item.kind === 'live') return;
    var v = P.v, dur = v.duration || 0;
    t = t == null ? v.currentTime : t;
    var pct = dur ? Math.min(100, t / dur * 100) : 0;
    P.fill.style.width = pct + '%';
    P.knob.style.left = pct + '%';
    P.tCur.textContent = A.fmtTime(t);
    P.tDur.textContent = dur ? '-' + A.fmtTime(dur - t) : '';
  }

  function releaseKey(e) {
    if (P.scrub) P.scrub.release(e.keyCode);
    if (P.timing) P.timing.release();
  }

  function abandonInvalidResume() {
    if (!owned()) return;
    P.spin.classList.add('hidden');
    if (P.item.kind === 'movie' && A.findResumeCopies && P.el) {
      offerResumeCopies();
      return;
    }
    A.router.back();
    A.toast('This copy has missing video here. Your place is saved.');
  }

  var LAST_SECOND = 1 + 1e-6;

  // P.scrubReturn guards the saved place after Back cancels a preview: the TV
  // may return late or not at all, and the clock then runs on elsewhere. It
  // is set until the outcome is certain. Meanwhile origin is what is saved,
  // and target is where the TV was last sent: origin, or a destination
  // confirmed since. last is the latest known clock, at first the one this
  // seek leaves. A clock found at target counts as `arrived` only if playing
  // on from last does not explain it: a missed rewind gets there too. Steady
  // readings form one stretch from start. Once it moves after arriving, the
  // seek has worked: `returned`, and the clock is saved again. Five seconds
  // settle the matter, or half a minute of a stretch elsewhere: that is then
  // being watched. A jump or another seek starts a new stretch.
  // A restart and new media end the guard at once. acceptEnd(v) is for the
  // ended handler alone: see below.
  // Returns true if the picture is already where this scrub ends, so that no
  // seek, and no seeked, will follow.
  function guardSeek(confirmed) {
    var v = P.v, before = P.scrubReturn, attempt = !before && P.resumeAttempt, to = P.scrub.destination(), now = v.currentTime;
    if (confirmed) {
      // With an earlier place to protect, a new one has to play first, even
      // if the picture already seems to be there.
      if (!before) return;
    } else {
      // Nothing was asked of the TV and nothing needs to be: any earlier
      // guard goes on as it was.
      if (P.scrub.previewAttempted && !P.scrub.previewAttempted() && !v.seeking && Math.abs(now - P.scrub.origin()) <= 0.1) return;
      if (!before && P.restartAttempt && P.restartAttempt.target != null) return; // has a check of its own
    }
    var origin = attempt ? attempt.target : place(v), target = confirmed ? to : attempt ? origin : place(v, true);
    // Where the clock is if this seek fails: at the target itself if nothing
    // has moved it. Close targets need closer proof, but within a second of
    // the target it makes no difference whether the seek works.
    var left = Math.abs(now - target) > 0.1 || !before && !v.seeking ? now : confirmed ? P.scrub.origin() : to;
    var distance = Math.abs(left - target), same = distance <= 1;
    var back = P.scrubReturn = {origin: origin, target: target, near: same ? 2 : Math.min(2, distance / 4),
      start: null, last: left, seen: 0, active: 0, runFrom: null, low: null, ahead: 0, arrived: same, returned: false,
      acceptEnd: function (video) { return acceptEnd(back, video); }};
    var landed = !v.seeking && Math.abs(now - (confirmed ? to : P.scrub.origin())) <= 0.1;
    back.due = !confirmed && !landed; // Back's own seek still owes its seeked
    return landed;
  }

  // Whether saving time would count as finished although origin does not.
  function finishesOnly(v, time, origin) { return time / v.duration > 0.95 && !(origin / v.duration > 0.95); }

  // Whether playing on from the last reading explains this one, give or take
  // a second.
  function explains(back, time) {
    return back.last != null && time >= back.last - 1 && time - back.last <= restartActive(back) - back.seen + 1;
  }

  // How far this reading has got ahead of playback since the stretch's
  // slowest point: a leap shows, also after standing still.
  function ahead(back, time) { return time - restartActive(back) - back.low; }

  // Whether it also belongs to the stretch: that second is for all of it, and
  // over two seconds unseen are no longer steady.
  function continues(back, time) {
    return back.start != null && explains(back, time) && time - back.last <= 2 && ahead(back, time) <= 1;
  }

  // What there was to play from the target to the end, and how far the clock
  // may get ahead on the way: less in the last second, as a leap over most of
  // it would pass otherwise.
  function endLeft(back, v) { return v.duration - Math.min(back.start, back.target); }
  function endJitter(left) { return left <= LAST_SECOND ? Math.max(left / 4, Math.min(left / 2, 0.05)) : 0.25; }

  // Whether v ended because it played there from the target, and if so ends
  // the guard. The last reading may be missing or come once it has stopped,
  // so the end itself counts as one. A quarter second of jitter is allowed,
  // as any more might be a leap over the rest. In the last second no reading
  // may show enough motion before the end. If the target was there, the end
  // can show it instead, but most of what was left must have been played: all
  // but a quarter, or a frame of 0.05 s, and never less than half.
  // With nothing left, nothing can be shown.
  function acceptEnd(back, v) {
    if (P.scrubReturn !== back || P.v !== v || !v.ended || v.error || v.seeking || P.recovery || P.scrub && P.scrub.pending()) return false;
    var time = v.currentTime, left = endLeft(back, v), jitter = endJitter(left);
    if (!(Math.abs(time - v.duration) <= 1) || !back.arrived || !continues(back, time)) return false;
    if (left <= LAST_SECOND) {
      var played = Math.min(time - back.start, restartActive(back));
      if (!(played > 0 && played >= left - jitter - 1e-6)) return false;
    } else if (!back.returned) return false;
    if (Math.max(back.ahead, ahead(back, time)) > jitter + 1e-6) return false;
    P.scrubReturn = null;
    return true;
  }

  // The place to save or, with reload, to open again. Until settled, playback
  // near the end does not finish anything.
  function place(v, reload) {
    var back = P.scrubReturn, pending = P.scrub && P.scrub.pending(), time = pending ? P.scrub.origin() : v.currentTime;
    if (!back || back.returned && (pending || !v.seeking) && continues(back, time) && (reload || !finishesOnly(v, time, back.origin))) return time;
    return reload ? back.target : back.origin;
  }

  // landed: a seek has ended here, or none was needed. That can start a stretch before
  // there is enough data to play on, but only playing time counts in it.
  function checkReturn(v, landed) {
    var back = P.scrubReturn, time = v.currentTime, playable = restartPlayable(v);
    if (!back) return;
    if (v.seeking) { breakReturn(true); return; }
    if (!isFinite(time) || !playable && (!landed || v.error || P.recovery || P.scrub && P.scrub.pending())) { breakReturn(); return; }
    if (!continues(back, time)) {
      // Past the target by no more than has been played since.
      back.arrived = Math.abs(time - back.target) <= back.near && time - back.target <= restartActive(back) - back.seen + 1 &&
        (back.arrived || !explains(back, time));
      back.returned = false;
      back.start = back.low = time;
      back.active = back.ahead = 0;
      back.runFrom = null;
    }
    if (playable) restartRun(back);
    back.last = time;
    back.seen = restartActive(back);
    back.ahead = Math.max(back.ahead, ahead(back, time));
    back.low = Math.min(back.low, time - back.seen);
    var watched = Math.min(time - back.start, back.seen);
    if (back.arrived && watched >= 0.25) back.returned = true;
    if (watched >= (back.arrived ? 5 : 30)) P.scrubReturn = null;
  }

  // Time paused, buffering or seeking explains no progress, and a new seek
  // also ends the stretch.
  function breakReturn(sought) {
    var back = P.scrubReturn;
    if (!back) return;
    restartSuspend(back);
    if (!sought) return;
    if (back.start != null) back.due = false; // a seek of its own
    back.start = null;
    back.returned = false;
  }

  function runReturn(v) { if (P.scrubReturn && restartPlayable(v)) restartRun(P.scrubReturn); }

  // In the last second playing may bring the only reading of the target.
  function playReturn(v) {
    if (P.scrubReturn && v.duration - P.scrubReturn.target <= LAST_SECOND && restartPlayable(v)) checkReturn(v);
    runReturn(v);
  }

  // seeked ends what was seen before it, except in the last second: there the
  // one Back's own seek owes may come once playback goes on from the target.
  // It has to fit that playback, and come before the end.
  function seekedReturn(v) {
    var back = P.scrubReturn, time = v.currentTime;
    if (!back) return;
    var late = back.due && back.arrived && continues(back, time) && time >= back.last && time < v.duration && restartPlayable(v) &&
      endLeft(back, v) <= LAST_SECOND && ahead(back, time) <= endJitter(endLeft(back, v)) + 1e-6;
    back.due = false;
    if (!late) breakReturn(true);
    checkReturn(v, true);
  }

  function finishScrub(cancel) {
    var attempt = P.resumeAttempt;
    if (attempt && !cancel && Math.abs(P.scrub.destination() - attempt.target) > 0.1) {
      attempt.target = P.scrub.destination();
      attempt.original = null;
      attempt.invalid = false;
    }
    if (attempt) {
      attempt.observed = null;
      attempt.startedAt = Date.now();
    }
    var restart = P.restartAttempt;
    if (restart) {
      // A destination confirmed during a restart or a hold becomes the place
      // to verify, from the position this seek leaves.
      if (!cancel && (restart.target == null || Math.abs(P.scrub.destination() - restart.target) > 0.1)) {
        restart.target = P.scrub.destination();
        restart.from = isFinite(P.v.currentTime) ? P.v.currentTime : null;
        restartBegin(restart, P.v);
      }
      restart.observed = null;
    }
    if (P.advanceCheck) P.advanceCheck.observed = null;
    if (attempt && attempt.invalid) {
      P.scrub.reset();
      abandonInvalidResume();
      return;
    }
    var landed = guardSeek(!cancel);
    try {
      if (cancel) P.scrub.cancel(); else P.scrub.finish();
    } catch (e) {
      // Refused: the picture stays paused where it is, and the place guarded.
      if (!cancel && !P.scrubReturn) throw e;
      updateBar();
      labels();
    }
    if (landed) checkReturn(P.v, true);
    runReturn(P.v);
  }

  function seekBy(d, code) {
    if (!P.scrub || P.suspended || P.recovery || P.item.kind === 'live') return;
    pauseAutoSubtitle();
    if (!osdVisible()) showControls('p-seek');
    armHide();
    P.scrub.step(d < 0 ? -1 : 1, code);
    // Looking for another place cancels the next-episode countdown.
    if (P.scrub.pending()) clearNextEpisode();
  }

  function requestPlay() {
    if (P.suspended) return;
    if (!P.v.error) {
      if (P.recovery) P.recovery.active = true;
      P.v.play();
      return;
    }
    if (P.item.kind !== 'live' && !P.retryTimer) {
      P.retryCount = 0;
      recoverVideo(P.v);
    }
  }

  function requestPause() {
    clearTimeout(P.retryTimer);
    P.retryTimer = null;
    if (P.recovery && P.recovery.active) {
      endRecoveryFeedback();
      P.pauseIcon.classList.remove('hidden');
      showControls('p-play');
    }
    P.v.pause();
  }

  function togglePlay() {
    if (P.suspended) return;
    if (P.scrub && P.scrub.pending()) { finishScrub(false); return; }
    if (P.v.paused || P.v.error) requestPlay(); else requestPause();
    labels();
    armHide();
  }

  // While a seek preview is open, or the return from a cancelled one is not
  // resolved (P.scrubReturn, owned by the scrub history), the position is not
  // where the viewer is watching, so reaching the end completes nothing.
  function seekUnresolved() {
    return !!P.scrubReturn || !!(P.scrub && P.scrub.pending());
  }

  function clearNextEpisode() {
    clearTimeout(P.nextTimer);
    P.nextTimer = null;
  }

  // True once two samples show the clock moving forward near attempt.target
  // within the time since attempt.startedAt. A seek, a pause, a reconnect,
  // a pending preview or a stale position resets the first sample.
  function clockAdvanced(attempt, v) {
    var time = v.currentTime, elapsed = (Date.now() - attempt.startedAt) / 1000;
    if (!isFinite(time) || v.paused || v.seeking || v.error || v.readyState < 3 || P.recovery || (P.scrub && P.scrub.pending()) ||
        time < attempt.target - 2 || time > attempt.target + Math.max(10, elapsed + 3)) {
      attempt.observed = null;
      return false;
    }
    if (attempt.observed == null || time < attempt.observed) { attempt.observed = time; return false; }
    return time - attempt.observed >= 0.25;
  }

  // A restart is verified by evidence; time alone never does it. A seek can
  // read back zero, and even report seeked, while the old clock goes on.
  // 1. Landing: the seek must be seen to arrive, at a position less than
  //    half as far from the target as from, the position before the seek
  //    (restartNear). A restart from exactly the target needs none.
  // 2. Movement: each later position is judged as a step from the last one.
  //    Playback must have been able to make it in the active time since,
  //    plus up to two seconds the clock is behind, for one reported late or
  //    in steps, plus a small tolerance.
  // 3. At from or later the position may be the old clock's. Being behind
  //    is no excuse there. Once a position other than the target was seen,
  //    the clock goes on from there: reaching from takes as much active time
  //    since. Once it stood still for longer than a start normally takes
  //    (half a second), or the old clock was seen (doubt), nothing there
  //    counts before the clock was seen moving (by a tenth of a second, short
  //    of from, and faster than standing still).
  // Two credible timeupdates 0.25 seconds apart then verify the restart. A
  // reading in between that does not fit, also one at an event, voids the
  // first: attempt.observed.
  // Active time counts only while playback can advance (restartPlayable):
  // it stops at pause, waiting, seeking, a refused or rejected play and any
  // unusable reading, and starts again at playing, seeked or the next usable
  // reading. After such an interruption the first position short of from is
  // where the clock goes on from, not movement. What was left over before
  // the position it goes on from (unread, null while there is none) counts
  // only short of from. The sample does not count what the clock moved
  // without the time to play it. Readings may arrive together, though: time
  // played without an interruption before them (spare) pays for movement less
  // than half way to from (caughtUp), as a landing is. Closer to from it does
  // not, let alone for reaching it.
  // A hold (target null), left when the seek is refused, needs only the
  // forward movement of playback where it is.
  function restartActive(attempt) {
    return attempt.active + (attempt.runFrom != null ? (Date.now() - attempt.runFrom) / 1000 : 0);
  }

  // Stops the clock and nothing else: the seek history's guard uses it too,
  // with fields of its own.
  function restartSuspend(attempt) {
    if (attempt.runFrom == null) return;
    attempt.active += (Date.now() - attempt.runFrom) / 1000;
    attempt.runFrom = null;
  }

  // An interruption of a pending restart: its clock stops, the next position
  // is a new start and the healthy seconds are broken.
  function restartInterrupt(attempt) {
    attempt.playedAt = attempt.low = null;
    attempt.spare = attempt.caughtUp = 0;
    restartSuspend(attempt);
    attempt.unread = attempt.active + attempt.behind;
  }

  function restartRun(attempt) {
    if (attempt.runFrom == null) attempt.runFrom = Date.now();
  }

  // Whether the element can advance: playing, not seeking, ready, no error,
  // reconnect or scrub preview.
  function restartPlayable(v) {
    return !v.paused && !v.seeking && !v.error && v.readyState >= 3 && !P.recovery && !(P.scrub && P.scrub.pending());
  }

  // Active time and healthy seconds also need a known position. A reading or
  // an event without all of this suspends both (restartInterrupt).
  function restartUsable(v) {
    return isFinite(v.currentTime) && restartPlayable(v);
  }

  // Evidence from nothing, at a press, a reload or a confirmed scrub. Active
  // time runs only if playback can advance now.
  function restartBegin(attempt, v) {
    attempt.reset = attempt.from === attempt.target;
    attempt.last = attempt.target;
    attempt.behind = attempt.still = 0;
    attempt.doubt = false;
    attempt.observed = attempt.playedFrom = attempt.playedAt = null;
    restartStart(attempt, v);
  }

  // Active time from zero, from the last position on.
  function restartStart(attempt, v) {
    attempt.active = attempt.spare = attempt.caughtUp = 0;
    attempt.low = attempt.last;
    attempt.unread = null;
    attempt.runFrom = restartUsable(v) ? Date.now() : null;
    if (attempt.runFrom == null) restartInterrupt(attempt);
  }

  // How far from the target the seek started. Infinite when no old clock is
  // known: from exactly the target, or media still loading at the press.
  function restartDistance(attempt) {
    return attempt.from == null || attempt.from === attempt.target ? Infinity : Math.abs(attempt.from - attempt.target);
  }

  // Whether the position is one the seek can have landed at. The first
  // timestamp may lie a little past the target.
  function restartNear(attempt, time) {
    var half = restartDistance(attempt) / 2;
    return time >= attempt.target - 2 && Math.abs(time - attempt.target) < half &&
      time <= attempt.target + restartActive(attempt) + Math.min(0.25, half);
  }

  function restartLand(attempt, time) {
    attempt.reset = true;
    attempt.last = attempt.low = time;
  }

  // Judges the position reported now. Returns whether it is credible as
  // playback from the target. A position that is not, or that lies before the
  // first sample, voids that sample. One that fits but cannot be played from
  // does not: buffering is no contradiction.
  function restartRead(attempt, v) {
    var time = v.currentTime, playable = restartPlayable(v);
    if (!isFinite(time) || v.seeking || v.error || P.recovery || (P.scrub && P.scrub.pending())) { attempt.observed = null; return false; }
    if (time < attempt.observed) attempt.observed = null;
    if (attempt.target == null) return true;
    // low is unknown from an interruption to the first position after it.
    var near = restartNear(attempt, time), elapsed = restartActive(attempt), resumed = attempt.low == null;
    if (!attempt.reset) {
      if (!near) return false;
      restartLand(attempt, time);
      elapsed = 0;
    }
    var moved = Math.max(0, time - attempt.last), distance = restartDistance(attempt);
    // The first timestamp may only show after the landing did: landed short
    // of half way, plus half way, is still short of from. Once the clock was
    // seen standing there, less will do.
    var ahead = Math.min(0.25, distance / (attempt.still > 0 ? 4 : 2));
    var old = attempt.from > attempt.target && time >= attempt.from - Math.min(0.25, distance / 4);
    // Reaching from, counted from the position the clock goes on from.
    var crossing = old && attempt.unread != null && attempt.last < attempt.from && time >= attempt.from;
    // Below a quarter of normal speed the clock stands still, whatever tiny
    // ticks it makes. Slow but steady playback does not.
    var standing = moved * 4 < elapsed;
    // Close to from after an interruption, the time before it was no movement.
    var idle = resumed && old && time < attempt.from ? attempt.unread - attempt.behind : elapsed - moved;
    if (attempt.still + idle > 0.5) attempt.doubt = true;
    attempt.low = resumed ? time : Math.min(standing ? attempt.last : attempt.low, time);
    var seen = attempt.last - attempt.low >= 0.1;
    var lag = crossing ? attempt.behind - attempt.unread : attempt.behind;
    if (old) lag = Math.min(0, lag);
    if (old && attempt.doubt) ahead = Math.min(ahead, 0.05);
    // Two reports at the same time show no playback between them.
    if (crossing) ahead = Math.min(ahead, 0.05, Math.max(0, elapsed + lag));
    var credible = time >= attempt.target - 2 && moved <= Math.max(0, elapsed + ahead + lag);
    // A position the element cannot play from proves no movement. The time
    // it took to get there still counts at the next usable reading.
    if (credible && !playable && !standing) return false;
    // Only the target was seen so far: all the time before is left over.
    if (attempt.unread == null) attempt.spare = Math.max(0, attempt.behind);
    if (!credible || time - attempt.target >= distance / 2) attempt.spare = attempt.caughtUp = 0;
    // The sample moves along with all the clock did not play, from the first
    // position other than the target on: verifying takes 0.25 seconds of real
    // playback.
    if (attempt.observed != null) {
      var late = attempt.unread == null ? 0 : Math.max(0, attempt.behind - attempt.unread);
      var unplayed = resumed ? moved : Math.max(0, moved - elapsed - late);
      var paid = Math.min(unplayed, attempt.spare);
      attempt.observed += unplayed;
      attempt.spare -= paid;
      attempt.caughtUp += paid;
    }
    attempt.active = 0;
    if (attempt.runFrom != null) attempt.runFrom = Date.now();
    if (!credible && near) restartLand(attempt, time);
    else attempt.behind = Math.min(2, attempt.behind + elapsed - (credible ? moved : 0));
    if (resumed) {
      attempt.behind = Math.max(0, attempt.behind);
      attempt.unread = attempt.behind;
      // Somewhere else than before, short of from: whatever stood still or
      // was doubtful before is over.
      if ((credible || near) && !old && moved >= 0.1) { attempt.doubt = false; attempt.still = elapsed = 0; }
    } else if (attempt.unread == null && (credible || near) && time !== attempt.target) {
      attempt.unread = attempt.behind;
      if (credible && time - attempt.target < distance / 2) attempt.spare = Math.max(0, attempt.behind);
    }
    if (!credible && near) return true;
    if (!credible) {
      attempt.observed = null;
      if (old) { attempt.doubt = true; attempt.low = attempt.last; }
      else if (resumed) attempt.low = null;
      return false;
    }
    attempt.still = Math.max(0, attempt.still + elapsed - moved * 4);
    if (playable || time < attempt.last) attempt.last = time;
    if (!old || seen || !attempt.doubt) return true;
    attempt.observed = null;
    attempt.low = attempt.last;
    return false;
  }

  function restartVerified(attempt, v) {
    var time = v.currentTime, usable = restartUsable(v);
    if (usable) restartRun(attempt);
    var credible = restartRead(attempt, v);
    if (!usable) restartInterrupt(attempt);
    if (!usable || !credible) { attempt.observed = null; return false; }
    if (attempt.observed == null) { attempt.observed = time; attempt.caughtUp = 0; return false; }
    return time - attempt.observed + attempt.caughtUp >= 0.25;
  }

  // While a restart is pending the position may jump between the old place
  // and the target, so only thirty seconds played without a break renew the
  // automatic reconnects. Each reading adds what the clock moved, at most the
  // time that passed plus up to two seconds it is behind (lag), as clocks
  // reported in steps are. An interruption (playedAt null), a step back, a
  // jump further than playback can have come or over two seconds of standing
  // still (stood) starts again from nothing. Only as much movement makes up
  // for standing still, not a tiny tick. Whichever event reports the position
  // that completes them renews at once.
  function restartHealthy(attempt, time) {
    var now = Date.now(), passed = (now - attempt.playedAt) / 1000, moved = time - attempt.playedFrom;
    attempt.stood = Math.max(0, attempt.stood + passed - moved * 4);
    if (P.retryHealthySince == null || attempt.playedAt == null || moved < 0 || moved > passed + attempt.lag + 0.25 || attempt.stood > 2) {
      P.retryHealthySince = time;
      attempt.lag = attempt.stood = 0;
    } else {
      P.retryHealthySince += Math.max(0, moved - passed - attempt.lag);
      attempt.lag = Math.min(2, Math.max(0, attempt.lag + passed - moved));
    }
    attempt.playedFrom = time;
    attempt.playedAt = now;
    if (time - P.retryHealthySince >= 30) P.retryCount = 0;
  }

  // Play from beginning: the current movie or episode restarts in place on
  // the same native source, keeping the queue and the chosen tracks.
  // Nothing is saved for it: from the moment it is pressed the stored
  // movie, episode and series progress stays exactly as it was, through
  // periodic saves, exit, ended, failed seeks or plays and reconnects,
  // until the restart is verified. A seek the element refuses keeps any
  // pending resume or earlier restart as it was; otherwise it leaves a
  // hold, so playback that goes on where it was saves again only once it
  // is seen to move. A pending resume is abandoned without saving, and a
  // remembered alternate is neither verified nor forgotten, unless the
  // restart took over an unverified plain start, which forgets it once
  // verified. A copy that had not yet shown forward playback is credited
  // only by verified playback. Returns false when nothing was restarted.
  function restartFromBeginning() {
    var it = P.item, v = P.v;
    if (!it || it.kind === 'live' || P.suspended || P.leaving) return false;
    cancelAutoSubtitle();
    var reloading = P.startingMedia || !!v.error || !!P.retryTimer || !!(P.recovery && !P.recovery.metadata) ||
      !isFinite(v.duration) || !(v.duration > 0);
    var prior = P.restartAttempt, from = isFinite(v.currentTime) ? v.currentTime : null;
    var award = !!P.advanceCheck || !!(prior && prior.award);
    var forget = !!(P.advanceCheck || prior || {}).forget;
    // Pressed during the next-episode countdown: stay on this episode even
    // if the seek fails.
    clearNextEpisode();
    // The guard is in place before the seek is tried.
    if (!prior && !P.resumeAttempt) {
      P.restartAttempt = {target:null, from:null, reset:true, observed:null, award:award, forget:forget};
      P.advanceCheck = null;
    }
    if (!reloading) {
      try { v.currentTime = 0; } catch (e) {
        A.toast('Could not play from the beginning. Your place is saved.');
        return false;
      }
    }
    if (P.scrub) P.scrub.reset();
    // Pressed again before an earlier restart was verified: the stricter of
    // the two starting positions is the origin. Of two positive ones the one
    // nearer zero, so the tolerance never widens and a reading left at the
    // smaller one never counts as going back; a zero start never erases a
    // positive one, either way round.
    // Media that is reloading has no position of its own yet.
    if (reloading) from = null;
    if (prior && prior.target === 0 && prior.from != null) {
      from = from == null ? prior.from : from > 0 && prior.from > 0 ? Math.min(from, prior.from) : Math.max(from, prior.from);
    }
    var attempt = P.restartAttempt = {target:0, from:from, award:award, forget:forget};
    restartBegin(attempt, v);
    if (!reloading) restartRead(attempt, v);
    // The relay only reports a broken saved position while a resume is
    // pending, so clearing it also ignores that report. Startup timing then
    // measures the beginning instead of the abandoned target.
    if (P.resumeAttempt && P.stopStats && P.stopStats.setResumeTarget) P.stopStats.setResumeTarget(0);
    P.resumeAttempt = null;
    P.scrubReturn = null;
    P.resumeDone = true;
    P.advanceCheck = null;
    P.retryHealthySince = null;
    if (P.recovery) P.recovery.position = 0;
    closePop(true);
    P.pauseIcon.classList.add('hidden');
    if (v.error) requestPlay();
    // A reconnect whose play was refused or paused waits for this press.
    else if (!reloading || P.recovery && !P.retryTimer && !P.startingMedia && v.paused) {
      // A refused or rejected play stops active time even without a pause
      // event.
      var playFailed = false, failed = function () {
        playFailed = true;
        if (P.restartAttempt === attempt) {
          attempt.observed = null;
          restartInterrupt(attempt);
        }
        if (!owned() || P.restartAttempt !== attempt || P.v !== v || !v.paused || v.error || P.leaving) return;
        P.pauseIcon.classList.remove('hidden');
        showControls('p-restart');
        labels();
      };
      var result = null;
      try { result = v.play(); } catch (e) { failed(); }
      if (result && result.catch) result.catch(failed);
      if (!playFailed) restartStart(attempt, v);
    }
    labels();
    armHide();
    return true;
  }

  // Düğme yazıları: seçili ses ve altyazı, oynat/duraklat ikonu
  function labels() {
    if (!P.bPlay) return;
    P.bPlay.innerHTML = P.v.paused ? A.icon.play : A.icon.pause;
    if (P.bAudio) {
      var auds = audioList(), a = auds[activeAudio()];
      P.bAudio.innerHTML = IC.lang + '<span>' + A.esc(a ? a.label : 'Ses') + '</span>';
    }
    if (P.bSub) {
      var subs = P.probe ? P.probe.subs : [];
      var s = P.subSel >= 0 && subs[P.subSel];
      P.bSub.innerHTML = IC.cc + '<span>' + A.esc(s ? A.langName(s.lang) + ' altyazı' : P.subSel === EXTERNAL_SUBTITLE ? 'İndirilen altyazı' : 'Altyazı kapalı') + '</span>';
    }
    if (P.bNext) P.bNext.classList.toggle('hidden', !(P.queue && P.queue[P.qi + 1]));
  }

  // ---- düğmenin üstünde açılan liste (ses / altyazı)
  function opt(parent, on, label, small, onok, key, literalSmall) {
    var detail = small ? '<span class="sm' + (literalSmall ? ' nt' : '') + '">' +
      A.esc(literalSmall ? small : A.t(small)) + '</span>' : '';
    var e = A.h('div', 'opt' + (on ? ' on' : ''), '<span class="ck">' + (on ? A.icon.check : '') + '</span>' +
      A.esc(A.t(label)) + detail);
    A.fc(e, key, onok);
    parent.appendChild(e);
    return e;
  }

  function cancelOnlineSubtitle() {
    if (P.cancelOnlineSubtitle) P.cancelOnlineSubtitle();
    P.cancelOnlineSubtitle = null;
  }

  // Ends the automatic start of a built-in track.
  function cancelEmbeddedStart() {
    var state = P.autoSubtitle;
    if (!state) return;
    state.observed = null;
    var job = state.job;
    state.job = null;
    if (job) cancelSubtitleIndex();
  }

  function cancelAutoSubtitle() {
    cancelEmbeddedStart();
    cancelPick();
  }

  // For a pause, a stall or a new start after one. What has been downloaded
  // is not wasted: picking goes on once playback moves forward again.
  function holdPick() {
    var job = P.pickJob;
    if (P.autoSubtitle) P.autoSubtitle.observed = null;
    if (!job) return;
    job.held = true;
    job.observed = null;
    if (job.run) job.run.hold();
  }

  // For a seek, which also ends a search that has spent nothing yet.
  function pauseAutoSubtitle() {
    cancelEmbeddedStart();
    var job = P.pickJob;
    if (job && job.mode === 'auto' && job.run && job.run.stage() === 'search') cancelPick();
    else holdPick();
  }

  function autoEnglishEnabled() {
    return A.prefs && A.prefs.autoEnglishSubtitles && langIs(A.prefs.sub, 'en');
  }

  function manualSubtitleChoice() {
    P.manualSubtitle = true;
    cancelAutoSubtitle();
  }

  // Whether the clock has moved forward since the first call, by time
  // updates of a playing video. state.observed holds the first position.
  function movedForward(state, v) {
    var time = v.currentTime;
    if (P.resumeAttempt || P.restartAttempt || P.advanceCheck || !restartPlayable(v) || v.ended || !isFinite(time)) { state.observed = null; return false; }
    if (state.observed == null || time < state.observed) { state.observed = time; return false; }
    return time - state.observed >= 0.25;
  }

  function maybeAutoSubtitle(v) {
    var state = P.autoSubtitle;
    if (!state || state.tried || P.manualSubtitle || P.resumeAttempt || P.restartAttempt || P.advanceCheck) return;
    if (state.saved ? P.subSel !== EXTERNAL_SUBTITLE || P.externalText !== state.saved :
        P.subSel !== -1 || (!state.eligible && state.embedded == null)) return;
    if (!movedForward(state, v)) return;
    state.tried = true;
    if (state.embedded == null) { startPick(state.saved ? 'review' : 'auto'); return; }
    var job = state.job = {}, item = P.sourceItem, request = P.loadRequest, mediaId = v.mediaId;
    function current() {
      return owned() && P.autoSubtitle === state && state.job === job && P.loadRequest === request &&
        P.v === v && v.mediaId === mediaId && P.sourceItem === item && !P.manualSubtitle && !P.leaving && !P.suspended &&
        !v.error && !v.ended && !v.seeking && !P.recovery && !(P.scrub && P.scrub.pending()) &&
        (!P.entry || A.alive(P.entry)) && autoEnglishEnabled();
    }
    if (!current()) { cancelEmbeddedStart(); return; }
    selectSub(state.embedded, function (err) {
      state.job = null;
      if (err) return;
      labels();
      A.toast((state.remembered ? 'Son seçimin: ' : '') + A.langName(P.probe.subs[state.embedded].lang) + ' altyazı');
    }, false, null, current);
  }

  // ---- picking an English subtitle (see subtitle-picker.js)
  // P.pickJob is the selection under way: 'auto' and 'review' start by
  // themselves, 'more' when the viewer asks. P.pick is what the subtitle list
  // says about it: {state, why, number, of, result, text, offer}. result
  // belongs to the captions with that text. offer waits for the viewer.
  function cancelPick() {
    var job = P.pickJob;
    if (!job) return;
    P.pickJob = null;
    if (job.run) job.run.cancel();
    setPick(job.before);
  }

  function setPick(pick) {
    P.pick = pick || null;
    refreshPick();
  }

  // Whether a selection still has its reason: the same playback, account and
  // key, and nothing chosen by hand since.
  function pickLive(job) {
    var v = job.v;
    return owned() && P.pickJob === job && P.loadRequest === job.request && P.v === v && v.mediaId === job.mediaId &&
      P.sourceItem === job.item && !P.leaving && !P.suspended && !v.error && !v.ended && !P.recovery &&
      (!P.entry || A.alive(P.entry)) && A.externalSubtitle.key() === job.key && A.externalSubtitle.keyVersion() === job.keyVersion &&
      (job.mode === 'more' || !P.manualSubtitle && autoEnglishEnabled());
  }
  function pickReady(job) { return !job.held && !job.v.paused && !job.v.seeking && !(P.scrub && P.scrub.pending()); }

  function resumePick(v) {
    var job = P.pickJob;
    if (!job || !job.held) return;
    if (!pickLive(job)) { cancelPick(); return; }
    if (!movedForward(job, v)) return;
    job.held = false;
    if (job.pick) applyPick(job); else job.run.resume();
  }

  // The English files at hand, saved or on screen: their ids, and the release
  // names of those saved before ids were. A saved one without an id counts
  // even if another has the same text, as the service can list a file twice.
  function filesAtHand(source) {
    var provider = A.externalSubtitle, ids = [], releases = [];
    var files = [provider.get(P.sourceItem || P.item, true, source), provider.automatic(source)].filter(Boolean);
    // The one on screen is mostly one of these, so without an id it is news
    // only if its text is.
    if (P.subSel === EXTERNAL_SUBTITLE && langIs(P.externalLanguage, 'en') &&
        (P.externalId || !files.some(function (file) { return file.text === P.externalText; }))) files.push({id: P.externalId});
    files.forEach(function (file) {
      if (file.id) ids.push(file.id);
      else releases.push(String(file.release || '').trim() ? file.release : '');
    });
    return {ids: ids, releases: releases};
  }

  // Whether the viewer has been told that a download may repeat such a file.
  function mayRepeat() { return !!P.pick && P.pick.state === 'repeat' && filesAtHand(P.subtitleSource).releases.length > 0; }

  // accepted: the viewer knows that a file at hand may be downloaded again.
  function startPick(mode, accepted) {
    cancelPick();
    var provider = A.externalSubtitle, source = P.subtitleSource, v = P.v, key = provider.key(), baseline = null;
    if (!A.subtitlePicker || mode !== 'review' && !key) return;
    if (mode !== 'auto') {
      if (P.subSel === EXTERNAL_SUBTITLE && langIs(P.externalLanguage, 'en')) baseline = {cues: P.externalCues, text: P.externalText};
      else {
        var saved = provider.get(P.sourceItem || P.item, true, source);
        if (saved) baseline = {cues: A.parseSubtitleFile(saved.text), text: saved.text};
      }
    }
    var spent = provider.checked(source);
    // Files at hand need no download to be compared. Without being asked, a
    // selection starts only when there are none.
    var known = mode === 'more' ? filesAtHand(source) : {ids: [], releases: []};
    // The others start on verified playback. One the viewer asks for waits for it.
    var job = P.pickJob = {mode: mode, v: v, mediaId: v.mediaId, request: P.loadRequest, item: P.sourceItem, key: key, keyVersion: provider.keyVersion(), source: source, before: P.pick, held: mode === 'more'};
    job.run = A.subtitlePicker.run({
      mode: mode, duration: v.duration, baseline: baseline, spent: spent, known: known.ids, releases: known.releases, accepted: accepted,
      limit: mode === 'more' ? provider.MAX_CHECKS : A.subtitlePicker.AUTOMATIC,
      references: builtInTimes,
      // The search gets the title only. Playback keeps its provider connection.
      search: function (cb) { return provider.search(source, 'en', null, 0, cb, true); },
      download: function (row, cb, gate) { return provider.download(row, cb, gate); },
      reserve: function (row) { return provider.reserve(source, row); },
      refund: function (row) { provider.refund(source, row); },
      held: provider.heldUntil, order: provider.order,
      live: function () { return pickLive(job); },
      ready: function () { return pickReady(job); },
      wait: function () { job.held = true; job.observed = null; },
      keep: function (match) { if (mayReplace(job)) provider.saveAutomatic(source, match.row, match.text); },
      progress: function (state, number, of) {
        if (mode !== 'review') setPick({state: state, number: number, of: of});
      },
      done: function (outcome) { if (pickLive(job)) finishPick(job, outcome); }
    });
  }

  // Whether an answer may take effect by itself. A subtitle, or Off, chosen
  // by hand stays until the viewer takes the offer, and so does one saved by
  // hand, one with a kept timing and an open timing preview.
  function mayReplace(job) {
    if (P.manualSubtitle || P.timing || !(P.subSel === -1 || P.subSel === EXTERNAL_SUBTITLE && P.externalAutomatic && !P.timingChosen)) return false;
    var saved = job.mode === 'more' && A.externalSubtitle.get(P.sourceItem || P.item, true, job.source);
    return !saved || !!saved.automatic;
  }

  function finishPick(job, outcome) {
    var pick = outcome.pick;
    if (pick && pick.row) {
      job.pick = pick;
      job.outcome = outcome;
      applyPick(job);
      return;
    }
    P.pickJob = null;
    if (outcome.state === 'repeat') setPick({state: 'repeat', result: pick && pick.result, text: pick && pick.text});
    else if (pick) setPick({state: job.mode === 'more' ? 'kept' : 'match', result: pick.result, text: pick.text || P.externalText, why: outcome.why});
    else setPick({state: outcome.state, why: outcome.why, text: job.mode === 'review' ? P.externalText : null});
    if (job.mode === 'more' || outcome.state === 'none' && outcome.checked) announcePick(job, pickNote());
    else if (pick) announceSuggestion(job);
  }

  function offerPick(job) {
    P.pickJob = null;
    setPick({state: 'offer', offer: job.pick, source: job.source, why: job.outcome.why});
    announcePick(job, 'Daha iyi eşleşen bir altyazı bulundu. Altyazı menüsünden seçebilirsin.');
  }

  function applyPick(job) {
    var pick = job.pick, provider = A.externalSubtitle;
    // Asked again when the TV has answered: the viewer may have opened or
    // kept a timing meanwhile.
    function current() {
      if (!pickLive(job)) return false;
      if (!pickReady(job)) { job.held = true; job.observed = null; return false; }
      if (!mayReplace(job)) { offerPick(job); return false; }
      return true;
    }
    if (!current()) return;
    selectSub(EXTERNAL_SUBTITLE, function (err) {
      if (!pickLive(job)) return;
      P.pickJob = null;
      if (err) { setPick({state: 'none', why: 'select'}); return; }
      P.externalLanguage = pick.row.language;
      P.externalText = pick.text;
      P.externalId = pick.row.id;
      P.externalAutomatic = true;
      provider.saveAutomatic(job.source, pick.row, pick.text);
      labels();
      setPick({state: job.outcome.state, result: pick.result, text: pick.text, why: job.outcome.why});
      if (job.mode === 'more') announcePick(job, pickNote());
      else announceSuggestion(job);
    }, false, pick.cues, current, true);
  }

  // The list says it when it is open.
  function announcePick(job, text) { if (P.popOpen !== 'sub' && text) A.toast(A.t(text)); }
  function announceSuggestion(job) {
    if (needsTiming(suggestedTiming())) announcePick(job, 'Zamanlama önerisi hazır. Altyazı menüsünden deneyebilirsin.');
  }

  function useOffer() {
    var pick = P.pick && P.pick.offer, source = P.pick && P.pick.source;
    if (!pick) return;
    manualSubtitleChoice();
    selectSub(EXTERNAL_SUBTITLE, function (err) {
      if (err) return;
      P.externalLanguage = pick.row.language;
      P.externalText = pick.text;
      P.externalId = pick.row.id;
      P.externalAutomatic = true;
      A.externalSubtitle.saveAutomatic(source, pick.row, pick.text);
      setPick({state: 'match', result: pick.result, text: pick.text});
      closePop(); labels();
      announceSuggestion();
    }, false, pick.cues);
  }

  // Whether the captions on screen have a timing of the viewer's choice.
  function timingKept() { return !!(P.subOffset || P.syncUndo || P.subRate && P.subRate !== 1); }
  // A correction one would notice.
  function needsTiming(fix) { return !!fix && (fix.rate !== 1 || Math.abs(fix.tenths) > 3); }

  // The correction the captions on screen need, until one is kept.
  function suggestedTiming() {
    var pick = P.pick, result = pick && pick.result;
    if (!result || !A.subtitleTiming || P.subSel !== EXTERNAL_SUBTITLE || P.externalText !== pick.text ||
        timingState() !== 'ready' || timingKept() || !result.tenths && result.rate === 1) return null;
    return {state: 'match', tenths: result.tenths, rate: result.rate};
  }

  var PICK_WHY = {
    limit: 'OpenSubtitles indirme sınırına ulaşıldı. Daha sonra yeniden dene.',
    time: 'Denetim süresi doldu. Yeniden deneyebilirsin.',
    error: "OpenSubtitles'a ulaşılamadı.",
    key: 'OpenSubtitles anahtarı kabul edilmedi.',
    storage: 'TV depolaması kullanılamıyor; indirme yapılmadı.',
    spent: 'Bu video için otomatik indirmeler kullanıldı.',
    select: 'Altyazı seçilemedi'
  };
  // What the list says about the selection, or '' for nothing.
  function pickNote() {
    var pick = P.pick, result = pick && pick.result;
    if (!pick) return '';
    if (pick.state === 'repeat') return !mayRepeat() ? '' : 'Kayıtlı altyazının numarası bilinmiyor; bu yüzden aynı dosya yeniden indirilebilir.';
    if (pick.text && (P.subSel !== EXTERNAL_SUBTITLE || P.externalText !== pick.text)) {
      return pick.state === 'kept' ? PICK_WHY[pick.why] || 'Kayıtlı altyazı hâlâ en iyi eşleşme.' : '';
    }
    if (pick.state === 'waiting') return 'Gömülü altyazı zamanlaması bekleniyor…';
    if (pick.state === 'checking') return pick.number ? 'Altyazı zamanlaması denetleniyor… (' + pick.number + '/' + pick.of + ')' : 'Altyazı zamanlaması denetleniyor…';
    if (pick.state === 'match') {
      if (needsTiming(suggestedTiming())) return 'Gömülü altyazılarla eşleşiyor, ama zamanlaması ayarlanmalı.';
      // Another timing kept by hand is the viewer's to judge.
      return Math.abs(result.tenths - (P.subOffset || 0)) <= 3 && result.rate === (P.subRate || 1) ? 'Zamanlaması gömülü altyazılarla eşleşiyor.' : '';
    }
    if (pick.state === 'offer') return 'Daha iyi eşleşen bir altyazı bulundu.';
    if (pick.state === 'mismatch') return 'Bu altyazı gömülü altyazıların zamanlamasıyla eşleşmedi.';
    if (pick.state === 'none') return PICK_WHY[pick.why] || 'Denetlenen altyazıların hiçbiri bu videoya uymadı.';
    if (pick.state === 'kept') return PICK_WHY[pick.why] || 'Şu anki altyazı hâlâ en iyi eşleşme.';
    if (pick.why === 'time') return PICK_WHY.time;
    if (pick.why === 'pending') return 'Zamanlama denetlenemedi: gömülü altyazı zamanlaması henüz yüklenmedi.';
    if (pick.why === 'conflict') return 'Zamanlama denetlenemedi: gömülü altyazılar birbiriyle çelişiyor.';
    return 'Zamanlama denetlenemedi: karşılaştırılacak gömülü altyazı zamanlaması yok.';
  }

  // Downloads the viewer may still ask for, 0 when there is nothing to
  // compare with or this copy cannot be matched safely.
  function checksLeft() {
    var provider = A.externalSubtitle, probe = P.probe, source = P.subtitleSource;
    if (!A.subtitlePicker || !source || !langIs(A.prefs.sub, 'en') || !provider.key() || !provider.canMatch(source)) return 0;
    if (!probe || probe.status !== 'tamam' || !probe.subs.some(function (track) { return !track.forced; })) return 0;
    return provider.MAX_CHECKS - provider.checked(source).length;
  }

  function checkMore() {
    if (P.resumeAttempt || P.restartAttempt || P.advanceCheck || !restartPlayable(P.v) || P.v.ended) {
      A.toast('Altyazılar video oynarken denetlenebilir.');
      return;
    }
    startPick('more', mayRepeat());
    if (P.pickJob && P.pick === P.pickJob.before) setPick({state: 'checking'});
  }

  // The rows of the picker in the subtitle list.
  function pickRows(box) {
    var note = pickNote(), fix = suggestedTiming(), asked = P.pickJob && P.pickJob.mode === 'more', left = checksLeft();
    P.pickNote = note ? box.appendChild(A.h('div', 'opt dim pick-note', A.esc(A.t(note)))) : null;
    if (P.pick && P.pick.offer) opt(box, false, 'Daha iyi eşleşeni kullan', '', useOffer, 'sub-check-use');
    if (fix) {
      // A panel that knows speeds describes them as well.
      var about = fix.rate === 1 || A.subtitleTiming.speed ? A.subtitleTiming.describe(fix.tenths, fix.rate) : A.t('Hız düzeltmesi');
      opt(box, false, 'Zamanlama önerisini dene', about, function () {
        var now = suggestedTiming();
        if (now) openTiming(now);
      }, 'sub-check-timing', true);
    }
    if (asked) opt(box, false, 'Denetimi durdur', '', function () { cancelPick(); refreshPick(); }, 'sub-check');
    else if (left > 0 && !P.pickJob) opt(box, false, mayRepeat() ? 'Yine de denetle' : 'Daha fazla denetle', 'En çok ' + left + ' indirme', checkMore, 'sub-check');
  }

  // Draws the open list again where the focus stays, or only the note while
  // a check goes on.
  function refreshPick() {
    if (P.popOpen !== 'sub') return;
    var running = P.pick && P.pick.state === 'checking' && P.pick.number > 1;
    if (running && P.pickNote) { P.pickNote.textContent = A.t(pickNote()); return; }
    var key = A.focus.cur && A.focus.cur.getAttribute('data-key');
    openPop('sub');
    var again = A.focus.byKey(key) || A.focus.byKey('sub-check') || A.focus.byKey('sub-check-use') || A.focus.byKey('sub-online');
    if (again) A.focus.set(again);
  }

  function onlineSubtitles(configure, choose) {
    manualSubtitleChoice();
    var provider = A.externalSubtitle, item = P.sourceItem || P.item, request = P.loadRequest;
    var preferred = normLang(A.prefs.sub);
    var lang = /^[a-z]{2}$/.test(preferred) ? preferred : 'en';
    var generation = P.onlineGeneration = (P.onlineGeneration || 0) + 1;
    cancelOnlineSubtitle();
    function current() {
      return owned() && P.loadRequest === request && P.onlineGeneration === generation && P.popOpen === 'online';
    }
    function render(text, fill) {
      openPop('online', function (box) {
        if (text) box.appendChild(A.h('div', 'opt dim', A.esc(A.t(text))));
        if (fill) fill(box);
        opt(box, false, 'Geri', '', function () { cancelOnlineSubtitle(); openPop('sub'); }, 'sub-online-back');
      });
    }
    function fail(err, failedRow) {
      if (!current()) return;
      render('OpenSubtitles: ' + A.t(err), function (box) {
        opt(box, false, 'Yeniden dene', '', function () { if (failedRow) useResult(failedRow); else onlineSubtitles(false, choose); }, 'sub-online-retry');
        if (P.onlineResults) opt(box, false, 'Başka sonuç seç', '', function () { showResults(P.onlineResults.rows); }, 'sub-online-alternatives');
        opt(box, false, 'OpenSubtitles anahtarı', '', function () { onlineSubtitles(true, choose); }, 'sub-online-key');
      });
    }
    function useResult(row) {
      cancelOnlineSubtitle();
      render('Altyazı indiriliyor…');
      P.cancelOnlineSubtitle = provider.download(row, function (err, text, cues) {
        if (!current()) return;
        if (err) { fail(err, row); return; }
        selectSub(EXTERNAL_SUBTITLE, function (selectError) {
          if (!current()) return;
          if (selectError) { showResults(P.onlineResults.rows); return; }
          P.externalLanguage = row.language;
          P.externalText = text;
          P.externalId = row.id;
          P.externalAutomatic = false;
          var saved = provider.save(item, row, text);
          closePop(); labels();
          A.toast(saved ? 'Altyazı indirildi ve kaydedildi' : 'Altyazı açıldı, ancak kaydedilemedi');
        }, false, cues, current);
      });
    }
    function showResults(rows) {
      cancelOnlineSubtitle();
      render(rows.length ? 'Sürüme uygun altyazıyı seçin.' : 'Eşleşen altyazı bulunamadı', function (box) {
        rows.forEach(function (row, i) {
          var label = A.t(A.langName(row.language)) + (row.match ? ' · ' + A.t('Tam dosya eşleşmesi') : '');
          opt(box, false, label, row.release, function () { useResult(row); }, 'sub-online-result-' + i, true);
        });
        opt(box, false, 'OpenSubtitles anahtarı', '', function () { onlineSubtitles(true, choose); }, 'sub-online-key');
      });
    }
    if (configure || !provider.key()) {
      render('OpenSubtitles API anahtarını girin.', function (box) {
        var field = A.h('input', 'sub-api-input');
        field.type = 'password'; field.autocomplete = 'off';
        field.setAttribute('aria-label', 'OpenSubtitles API key');
        box.appendChild(A.fc(field, 'sub-online-input'));
        opt(box, false, 'Kaydet ve ara', '', function () {
          var key = field.value.trim();
          if (!/^[a-zA-Z0-9_-]{8,100}$/.test(key)) { A.toast('Geçerli bir API anahtarı girin'); return; }
          provider.saveKey(key);
          field.value = '';
          P.onlineResults = null;
          onlineSubtitles(false, choose);
        }, 'sub-online-save');
      });
      return;
    }
    if (choose && P.onlineResults && P.onlineResults.item === item && P.onlineResults.language === lang) {
      showResults(P.onlineResults.rows);
      return;
    }
    P.onlineResults = null;
    render('Altyazı aranıyor…');
    P.cancelOnlineSubtitle = provider.search(item, lang, P.url, P.probe && P.probe.totalBytes, function (err, rows) {
      if (!current()) return;
      if (err) { fail(err); return; }
      P.onlineResults = { item: item, language: lang, rows: rows };
      if (!choose && rows.length) useResult(rows[0]);
      else showResults(rows);
    });
  }

  function openPop(kind, renderOnline) {
    if (P.suspended) return;
    if (P.scrub && P.scrub.pending()) {
      finishScrub(true);
      if (P.leaving || P.suspended) return;
    }
    if (P.popOpen === 'online') A.closeKeyboard(); // its key field goes away
    var p = P.pop, anchor = kind === 'audio' ? P.bAudio : P.bSub;
    // içerik uzunsa pencere içinde kaydırılır (odak motoru .vs içini kaydırır)
    p.innerHTML = '<div class="vs pv" data-toppad="20"><div class="vtrack"></div></div>';
    var box = A.$('.vtrack', p);
    box.appendChild(A.h('div', 'ph2', A.t(kind === 'audio' ? 'Ses' : 'Altyazı')));
    if (kind === 'audio') {
      var auds = audioList(), act = activeAudio();
      if (!auds.length) box.appendChild(A.h('div', 'opt dim', 'Ses bilgisi yok'));
      auds.forEach(function (a) {
        var codec = /AC3|EAC3/i.test(a.codec) ? 'Dolby' : '';
        opt(box, a.i === act, a.label, codec, function () {
          selectAudio(a.i);
          rememberTracks(a.i);
          closePop();
          setTimeout(labels, 200);
          A.toast(a.label + ' ses');
        }, 'pa' + a.i);
      });
    } else if (kind === 'online') {
      renderOnline(box);
    } else {
      var subs = P.probe ? P.probe.subs : [];
      var downloaded = A.externalSubtitle.get(P.sourceItem || P.item, false, P.subtitleSource);
      opt(box, P.subSel === -1, 'Kapalı', '', function () {
        manualSubtitleChoice();
        selectSub(-1, function (err) { if (err) return; rememberTracks(); closePop(); labels(); A.toast('Altyazı kapalı'); });
      }, 'ps-1');
      subs.forEach(function (s, i) {
        opt(box, P.subSel === i, A.trackLabel(s), '', function () {
          manualSubtitleChoice();
          selectSub(i, function (err) { if (err) return; rememberTracks(); closePop(); labels(); A.toast(A.langName(s.lang) + ' altyazı açıldı'); });
        }, 'ps' + i);
      });
      if (!subs.length) {
        box.appendChild(A.h('div', 'opt dim', !P.probe ? 'Altyazılar okunuyor…' : P.probe.status === 'yok' ? 'Bu dosya türünde altyazı okunamıyor' : P.probe.status === 'hata' ? 'Altyazılar okunamadı' : 'Bu içerikte altyazı yok'));
      }
      if (downloaded) {
        var savedEnglish = !langIs(downloaded.language, 'en') && A.externalSubtitle.get(P.sourceItem || P.item, true, P.subtitleSource);
        if (savedEnglish) {
          opt(box, P.subSel === EXTERNAL_SUBTITLE && langIs(P.externalLanguage, 'en'), 'İndirilen altyazı', A.langName(savedEnglish.language), function () {
            manualSubtitleChoice();
            useSavedSubtitle(savedEnglish, function (err) { if (!err) { closePop(); labels(); } });
          }, 'sub-saved-en');
        }
        // One Velvo found does not replace one saved by hand.
        var found = !downloaded.automatic && langIs(downloaded.language, 'en') && A.externalSubtitle.automatic(P.subtitleSource);
        if (found && found.text !== downloaded.text) {
          opt(box, P.subSel === EXTERNAL_SUBTITLE && P.externalAutomatic, 'Velvo\'nun bulduğu altyazı', A.langName(found.language), function () {
            manualSubtitleChoice();
            useSavedSubtitle(found, function (err) { if (!err) { closePop(); labels(); } });
          }, 'sub-saved-found');
        } else found = null;
        opt(box, P.subSel === EXTERNAL_SUBTITLE && (found ? !P.externalAutomatic : !savedEnglish || !langIs(P.externalLanguage, 'en')), 'İndirilen altyazı', A.langName(downloaded.language), function () {
          manualSubtitleChoice();
          useSavedSubtitle(downloaded, function (err) { if (!err) { closePop(); labels(); } });
        }, 'sub-saved');
      }
      var hasOnlineSelection = !!downloaded || P.subSel === EXTERNAL_SUBTITLE;
      opt(box, false, hasOnlineSelection ? 'Başka sonuç seç' : 'İnternette altyazı bul', '', function () {
        onlineSubtitles(false, hasOnlineSelection);
      }, 'sub-online');
      if (P.item.kind !== 'live') pickRows(box);
      if (subs.length || downloaded || P.subSel === EXTERNAL_SUBTITLE) {
        box.appendChild(A.h('div', 'ph2', 'Ayarlar · ◀ ▶ ile değiştir'));
        adjRow(box, 'Boyut', function () { return nameOf(A.SUB_SIZES, A.prefs.subSize); }, function (d) {
          A.prefs.subSize = stepIn(A.SUB_SIZES, A.prefs.subSize, d); A.savePrefs(); applySubStyle();
        }, 'pb');
        adjRow(box, 'Renk', function () { return nameOf(A.SUB_COLORS, A.prefs.subColor); }, function (d) {
          A.prefs.subColor = stepIn(A.SUB_COLORS, A.prefs.subColor, d); A.savePrefs(); applySubStyle();
        }, 'pr');
        adjRow(box, 'Konum', function () { return nameOf(A.SUB_POS, A.prefs.subPos); }, function (d) {
          A.prefs.subPos = stepIn(A.SUB_POS, A.prefs.subPos, d); A.savePrefs(); applySubStyle();
        }, 'pp');
      }
      if (P.item.kind !== 'live' && A.subtitleTiming) timingRow(box);
    }
    p.classList.remove('hidden');
    A.$('.pv', p).style.height = Math.min(box.offsetHeight, 800) + 'px';
    // listeyi düğmenin sağ kenarına hizala
    var ar = anchor.getBoundingClientRect(), w = 600;
    p.style.left = Math.max(40, Math.min(1920 - w - 40, ar.right - w)) + 'px';
    P.popOpen = kind;
    P.popAnchor = anchor;
    A.focus.modal = p;
    clearTimeout(P.osdTimer);
    A.focus.set(A.$('.opt.on', p) || A.$('.fc', p));
  }

  // Subtitles → Subtitle timing, with the reason when it cannot be used.
  function timingRow(box) {
    var state = timingState(), ready = state === 'ready';
    var reason = {off: 'Önce bir altyazı seç.', native: 'Bu altyazıyı TV çiziyor; Velvo zamanlamasını değiştiremez.',
      reconnecting: 'Bağlantı yenilenince ayarlanabilir.'}[state];
    var row = opt(box, false, 'Altyazı zamanlaması', ready ? A.subtitleTiming.offset(P.subOffset, P.subRate) : 'Kullanılamıyor', function () {
      if (timingState() === 'ready') { openTiming(); return; }
      // Drawn again in case the reason has changed since.
      if (timingState() !== state) { openPop('sub'); A.focus.set(A.focus.byKey('sub-timing')); return; }
      A.toast(A.t(reason));
      if (state === 'off') A.focus.set(A.focus.byKey('ps0') || A.focus.byKey('sub-saved') || A.focus.byKey('sub-online'));
    }, 'sub-timing', ready);
    var note = ready ? A.subtitleTiming.speed(P.subRate) : A.t(reason);
    if (!note) return;
    row.classList.add(ready ? 'noted' : 'unavailable');
    row.appendChild(A.h('div', 'opt-note' + (ready ? ' nt' : ''), A.esc(note)));
  }

  // ◀ ▶ ile değer değiştiren satır (listede kalır, kapanmaz)
  function adjRow(parent, label, valueFn, change, key) {
    var e = A.h('div', 'opt adj', '<span class="ck"></span>' + A.esc(label) + '<span class="sm"></span>');
    var val = A.$('.sm', e);
    function draw() { val.innerHTML = '◀&nbsp;&nbsp;' + A.esc(A.t(valueFn())) + '&nbsp;&nbsp;▶'; }
    draw();
    A.fc(e, key, function () { change(1); draw(); }, {
      onnav: function (d) {
        if (d === 'left' || d === 'right') { change(d === 'left' ? -1 : 1); draw(); return true; }
        return false;
      }
    });
    parent.appendChild(e);
  }

  // ---- scene facts
  // P.facts is the open panel (A.sceneFacts) with the playback it belongs to
  // and whether that goes on afterwards. The press that opens it takes the
  // time and pauses. It seeks, saves and retries nothing itself.

  function factsReady(v) {
    return !P.startingMedia && !P.recovery && !P.retryTimer && !P.resumeAttempt && !P.restartAttempt && !(P.scrub && P.scrub.pending()) &&
      !v.error && !v.seeking && v.readyState >= 2 && v.duration > 0 && isFinite(v.duration) && isFinite(v.currentTime) &&
      !(P.scrubReturn && Math.abs(v.currentTime - place(v)) > 1);
  }

  // Whether the panel is still with what was paused, paused or not: the same
  // viewer, stream and place, on this screen.
  function factsHeld(f) {
    var v = f.v;
    return P.facts === f && owned() && A.creds === f.creds && A.profileId === f.profile && P.v === v && P.loadRequest === f.request && P.url === f.url &&
      v.mediaId === f.mediaId && !P.leaving && !P.suspended && !P.recovery && A.router.top() === P.entry &&
      !v.seeking && !v.error && Math.abs(v.currentTime - f.time) <= 0.5;
  }

  // Whether the panel still belongs to what was paused: held, and still
  // paused. Playback that the TV started while it is held is paused again
  // here, whenever that is noticed, before or without its event, so that the
  // panel stays with its scene and its dismissal restores what was before.
  // Once it does not belong, it never does again, and nothing is paused or
  // played for it.
  function factsLive(f) {
    var v = f.v;
    if (!f.stale && factsHeld(f) && !v.paused && !v.ended) v.pause();
    if (!f.stale && !(factsHeld(f) && v.paused)) f.stale = true;
    return !f.stale;
  }

  // Called on what a video reports while the panel is open.
  function checkFacts(v, moved) {
    var f = P.facts;
    if (!f || f.v !== v) return;
    if (moved) f.stale = true;
    if (!factsLive(f) && f.panel) f.panel.expire();
  }

  function openFacts() {
    var v = P.v;
    if (P.facts || P.suspended || P.leaving || !owned()) return;
    if (!factsReady(v)) { A.toast('Sahne henüz hazır değil. Biraz sonra dene.'); return; }
    clearNextEpisode();
    closePop(true);
    var f = P.facts = {v: v, request: P.loadRequest, url: P.url, mediaId: v.mediaId, creds: A.creds, profile: A.profileId,
      time: v.currentTime, resume: !v.paused && !v.ended, stale: false, panel: null};
    P.popOpen = 'facts';
    P.popAnchor = P.bFacts;
    clearTimeout(P.osdTimer);
    // Hides the other controls and makes room for the panel.
    P.el.classList.add('facts');
    if (!v.paused) requestPause();
    // The one moment that is asked about from here on, as it is remembered and
    // sent. A picture is of exactly this moment or there is none, although the
    // panel stands for smaller steps of a paused clock.
    f.time = v.currentTime;
    f.audio = audioState(v);
    function exact() {
      return factsLive(f) && v.readyState >= 2 && v.currentTime === f.time && audioState(v) === f.audio;
    }
    f.panel = A.sceneFacts.open(P.el, {
      item: P.item, copy: P.subtitleSource, time: f.time, duration: v.duration,
      dialogue: function () { return factsLive(f) ? recentLines(f.time) : []; },
      frame: function (done) {
        if (P.frames) return askFrames(f.time, exact, done);
        // Nothing is kept for this playback: one try to read the video itself.
        done(A.sceneFacts.frame(v, exact));
      }
    }, {live: function () { return factsLive(f); }, close: closeFacts});
  }

  // ---- kept video for the picture of the scene facts
  // P.frames is the session (relay-frame.js) in which the service keeps video
  // that this very playback receives, with all it belongs to. There is one only
  // with the viewer's permission for that (A.sceneFacts.keeps), from a relay
  // whose file can give pictures (P.framesRelay), and it starts over with
  // no video after each seek. Playback never waits for any of it.
  var FRAMES_RESETS = 20; // new sessions after broken connections, for one relay

  // The permission in force, or null if there is none or the title is one the
  // scene facts could not ask about.
  function framesAllowed() {
    var S = A.sceneFacts, allowed = P.item && P.item.kind !== 'live' && S && S.keeps ? S.keeps() : null;
    return allowed && S.certain(P.item, P.subtitleSource) ? allowed : null;
  }

  // What the TV says about its sound tracks, to be compared. Not activeAudio,
  // which takes none enabled for the first one. The same for a film without
  // sound and a TV that lists no tracks.
  function audioState(v) {
    var tracks = v.audioTracks, out = [];
    for (var i = 0; tracks && i < tracks.length; i++) out.push([!!tracks[i].enabled, tracks[i].id]);
    return JSON.stringify(out);
  }

  // All but the permission, which is slower to read. Once false it stays so.
  function framesHeld(kept) {
    var v = kept.v;
    if (!kept.over && !(P.frames === kept && owned() && A.creds === kept.creds && A.profileId === kept.profile && P.v === v && P.loadRequest === kept.request &&
        P.item === kept.item && P.sourceItem === kept.source && P.url === kept.url && P.usingRelay && P.relayUrl === kept.relay &&
        !P.leaving && !P.suspended && !P.recovery && !v.error)) kept.over = true;
    return !kept.over;
  }
  function sameMedium(kept) {
    return (kept.mediaId == null || kept.v.mediaId === kept.mediaId) && (kept.audio == null || audioState(kept.v) === kept.audio);
  }
  // The number of the medium and the sound tracks are known once it is loaded.
  // From then on any change counts, whether or not the TV announces it.
  function knowMedium(kept) {
    if (P.startingMedia || !(kept.v.readyState >= 1)) return;
    if (kept.mediaId == null && kept.v.mediaId) kept.mediaId = kept.v.mediaId;
    if (kept.audio == null) kept.audio = audioState(kept.v);
  }
  function framesCurrent(kept) {
    if (framesHeld(kept) && !(sameMedium(kept) && A.sceneFacts.keeps() === kept.allowed)) kept.over = true;
    return !kept.over;
  }

  function stopFrames() {
    var kept = P.frames;
    if (!kept) return;
    P.frames = null;
    kept.over = true;
    if (kept.session) kept.session.stop();
    if (kept.miss) kept.miss();
  }

  // Ends what there is and starts anew where that is permitted and possible.
  // While the same permission goes on for the same playback, the new session
  // follows the one there was (before, in relay-frame.js).
  function startFrames() {
    var last = P.frames, before = null;
    if (last && last.session && last.v === P.v && last.request === P.loadRequest && last.relay === P.relayUrl && last.creds === A.creds &&
        last.profile === A.profileId && last.allowed === framesAllowed()) {
      before = last.session;
      last.session = null;
    }
    stopFrames();
    try { beginFrames(before); } finally { if (before) before.stop(); }
  }
  function beginFrames(before) {
    if (!P.framesRelay || !P.usingRelay || P.leaving || P.suspended || P.recovery || P.v.error || !owned()) return;
    var allowed = framesAllowed();
    if (!allowed) return;
    var kept = P.frames = {v: P.v, request: P.loadRequest, item: P.item, source: P.sourceItem, url: P.url, relay: P.relayUrl, creds: A.creds, profile: A.profileId,
      allowed: allowed, mediaId: null, audio: null, seek: null, over: false, session: null, miss: null};
    knowMedium(kept);
    try {
      kept.session = A.relayFrame.arm(P.relayUrl, function () { return framesCurrent(kept); }, function (reason) {
        if (P.frames !== kept) return;
        // Another refusal would be the same for this relay.
        if (reason !== 'reset' || ++P.framesResets > FRAMES_RESETS) P.framesRelay = false;
        startFrames();
      }, before, false, A.sceneFacts.videoTo);
    } catch (e) { /* playback goes on without */ }
    if (!kept.session) stopFrames();
  }

  // The relay is there and the player does not know its address yet. asked:
  // the service was told at the opening to keep video. If that is not
  // permitted any more, it is taken over and ended.
  function openFrames(kind, asked) {
    P.framesRelay = kind === 'mp4' || kind === 'mkv';
    P.framesResets = 0;
    startFrames();
    if (!asked || P.frames) return;
    try {
      var unwanted = A.relayFrame.arm(P.relayUrl, function () { return true; }, null, null, true);
      if (unwanted) unwanted.stop();
    } catch (e) { /* the service lets go by itself after 15 s */ }
  }

  // Asked whenever something may have changed without being announced.
  function checkFrames(thorough) {
    var kept = P.frames;
    if (!kept) return;
    // Ends for good if what it belonged to is gone, else starts over.
    if (!framesHeld(kept) || !sameMedium(kept) || thorough === true && A.sceneFacts.keeps() !== kept.allowed) {
      var seek = kept.seek;
      startFrames();
      kept = P.frames;
      if (!kept) return;
      kept.seek = seek;
    }
    knowMedium(kept);
  }

  // A seek of Velvo's own is about to be made: the new session is there first.
  function framesTo(time) {
    if (!P.frames) return;
    startFrames();
    if (P.frames) P.frames.seek = time;
  }
  function framesSeeking(v) {
    var kept = P.frames;
    if (P.v !== v) return;
    if (kept && kept.seek != null && Math.abs(v.currentTime - kept.seek) < 0.5) { kept.seek = null; return; }
    startFrames();
  }

  // The permission may have changed, in the panel or the settings.
  if (A.sceneFacts) A.sceneFacts.onkeep = function () {
    if (P.frames) checkFrames(true); else startFrames();
  };

  // The picture of the moment `at`, for the open panel, while exact() holds.
  // done(data URL or null) comes once, unless the returned function was called
  // before. The session says nothing when it or a guard ends, so that is
  // noticed here, and the search does not have to wait.
  function askFrames(at, exact, done) {
    var kept = P.frames, over = false, cancel = null, later = null;
    function close() {
      over = true;
      clearTimeout(later);
      if (kept.miss === miss) kept.miss = null;
      if (cancel) cancel();
    }
    function miss() { if (!over && !later) later = setTimeout(function () { close(); done(null); }, 0); }
    function still() {
      var good = !over && exact() && framesCurrent(kept);
      if (!good) miss();
      return good;
    }
    kept.miss = miss;
    knowMedium(kept);
    if (still()) try {
      cancel = kept.session.capture(at, still, function (picture) {
        var good = !!picture && still(), url = null;
        if (good) url = A.sceneFacts.frameUrl(picture); else if (picture) picture.dispose(); // its bytes are gone either way
        if (over) return;
        if (url && !still()) url = null; // turning it into text took time too
        close();
        done(url);
      });
      if (over && cancel) cancel();
    } catch (e) { miss(); }
    return close;
  }

  // The last two captions up to a time, as Velvo draws them with the timing
  // in use, from text already in memory. None from a track the TV draws.
  function recentLines(time) {
    if (timingState() !== 'ready') return [];
    var cues = P.externalCues, due = A.shiftedCueTime(time, P.subOffset / 10, P.subRate);
    if (P.subSel !== EXTERNAL_SUBTITLE) {
      var track = P.probe && P.probe.subs[P.subSel], reads = P.subtitleReads && P.subtitleReads[P.subSel];
      var samples = track && (track.mkvIndex ? track.mkvIndex.samples : track.samples);
      cues = samples && reads && reads.cache ? samples.map(function (sample, i) { return {start: sample.start, end: sample.end, text: reads.cache[i]}; }) : [];
    }
    return (cues || []).filter(function (cue) { return cue.start <= due && cue.end > due - 8 && cue.text; })
      .sort(function (a, b) { return a.start - b.start; })
      .map(function (cue) {
        return String(cue.text).replace(/<[^>]*>|\{\\[^}]*\}/g, '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g, ' ').trim().slice(0, 200).trim();
      }).filter(Boolean).slice(-2);
  }

  // The viewer dismisses the panel. Playback goes on only if it did before
  // and nothing about it has changed.
  function closeFacts() {
    var f = P.facts, v = P.v, live = f && factsLive(f);
    closePop();
    if (live && f.resume && !v.ended) requestPlay();
  }

  function endFacts() {
    var f = P.facts;
    if (!f) return;
    P.facts = null;
    if (f.panel) f.panel.close();
    P.el.classList.remove('facts');
  }

  function closePop(silent) {
    if (!P.popOpen) return;
    endTiming();
    endFacts();
    if (P.popOpen === 'online') A.closeKeyboard();
    cancelOnlineSubtitle();
    P.pop.classList.add('hidden');
    P.popOpen = null;
    A.focus.modal = null;
    if (!silent && P.popAnchor && osdVisible()) A.focus.set(P.popAnchor);
    armHide();
  }

  // Dismisses only the open list. A result of the online search goes back
  // to the subtitle list first.
  function closeList() {
    if (P.popOpen === 'online') { cancelOnlineSubtitle(); openPop('sub'); }
    else if (P.facts) closeFacts();
    else closePop();
  }

  // A press that reaches the video itself. While a layer is open it never
  // plays or pauses: it closes a list and leaves the timing panel alone.
  function videoClick() {
    if (P.timing) return;
    if (P.popOpen) { closeList(); return; }
    togglePlay();
  }

  // ---- oynatma
  function endRecoveryFeedback() {
    clearTimeout(P.retryIndicator);
    P.retryIndicator = null;
    if (P.recovery) P.recovery.active = false;
    P.spin.classList.remove('reconnecting');
    P.spin.classList.add('hidden');
  }

  function clearPlaybackRetry() {
    if (P.recovery) endRecoveryFeedback();
    clearTimeout(P.retryTimer);
    P.retryTimer = null;
    P.recovery = null;
    P.retryCount = 0;
    P.retryHealthySince = null;
    if (P.scrub) P.scrub.reset();
  }

  function closeVodRelay() {
    P.framesRelay = false;
    stopFrames();
    if (P.closeRelay) P.closeRelay();
    P.closeRelay = null;
    P.relayUrl = null;
    P.usingRelay = false;
  }

  function releasePlayback() {
    cancelAutoSubtitle();
    P.loadRequest = (P.loadRequest || 0) + 1;
    P.subRequest = (P.subRequest || 0) + 1;
    if (P.stopStats) P.stopStats();
    P.stopStats = null;
    P.readTracks = null;
    if (P.cancelProbe) P.cancelProbe();
    P.cancelProbe = null;
    cancelOnlineSubtitle();
    stopSubOverlay();
    clearPlaybackRetry();
    clearTimeout(P.osdTimer);
    try { P.v.pause(); P.v.removeAttribute('src'); P.v.load(); } catch (e) { /* yoksay */ }
    closeVodRelay();
  }

  function closeResumeSheet() {
    if (!P.resumeSheet) return;
    if (P.resumeSheet.parentNode) P.resumeSheet.parentNode.removeChild(P.resumeSheet);
    P.resumeSheet = null;
    A.focus.modal = null;
    A.focus.cur = null;
  }

  function offerResumeCopies(reason) {
    var original = P.item, source = P.sourceItem || original;
    var account = A.creds, profile = A.profileId;
    // A copy chosen from a version menu may fail by itself. Forget its
    // verified alternate only when that alternate is what failed.
    var remembered = original.pickedCopy ? lookupMovieSource(original) : null;
    if (!original.pickedCopy || remembered && remembered.source && String(remembered.source.id) === String(source.id)) {
      forgetMovieSource(original);
    }
    scopedMovieSources();
    delete workedCopies['m' + source.id];
    forgetDecoded(original, source);
    if (!P.failedCopies) P.failedCopies = [original.id];
    if (P.failedCopies.map(String).indexOf(String(source.id)) < 0) P.failedCopies.push(source.id);
    P.suspended = true;
    closePop(true);
    releasePlayback();
    P.spin.classList.add('hidden');
    var request = P.loadRequest;
    function current() {
      return P.suspended && !P.leaving && P.loadRequest === request && account === A.creds && profile === A.profileId;
    }
    function render(candidates, loading) {
      closeResumeSheet();
      var overlay = A.h('div', 'sheet-ov'), box = A.h('div', 'sheet resume-copy-sheet');
      box.appendChild(A.h('div', 'ph2 nt', 'Resume another copy'));
      box.appendChild(A.h('p', 'resume-copy-message nt', reason === 'runtime' ?
        'This copy has a different runtime. Your place is saved.' : reason === 'unavailable' ?
          'This copy could not be opened. Your place is saved.' : 'This copy has missing video here. Your place is saved.'));
      box.appendChild(A.h('p', 'resume-copy-message nt', loading ? 'Checking for matching movies…' :
        candidates.length ? 'Other copies may have different cuts, audio or subtitles.' : 'No matching copy was found.'));
      var first;
      candidates.forEach(function (candidate, i) {
        var distinctions = [String(candidate.ext || '').toUpperCase(), candidate.resolution, candidate.language]
          .concat(candidate.badges || []).filter(function (label, index, labels) { return label && labels.indexOf(label) === index; }).slice(0, 4);
        var label = 'Resume copy ' + (i + 1) + (distinctions.length ? ' · ' + distinctions.join(' · ') : '');
        var button = A.fc(A.h('div', 'opt nt', A.esc(label)), 'resume-copy-' + i, function () {
          if (!current()) return;
          load(original, A.startupNow ? A.startupNow() : null, candidate);
        });
        box.appendChild(button);
        if (!first) first = button;
      });
      var cancel = A.fc(A.h('div', 'opt nt', 'Cancel'), 'resume-copy-cancel', function () { if (current()) A.router.back(); });
      box.appendChild(cancel);
      overlay.appendChild(box);
      P.el.appendChild(overlay);
      P.resumeSheet = overlay;
      A.focus.modal = box;
      A.focus.set(first || cancel);
    }
    render([], true);
    A.findResumeCopies(original, P.failedCopies.slice(), function (err, candidates) {
      if (current()) render(err ? [] : (candidates || []).slice(0, 3), false);
    });
  }

  function recoverVideo(v) {
    stopFrames();
    if (P.retryTimer || !owned()) return;
    cancelAutoSubtitle();
    if (P.resumeAttempt && P.resumeAttempt.invalid) { abandonInvalidResume(); return; }
    if (!P.recovery) {
      saveProgress(false);
      P.recovery = {
        position: P.resumeAttempt ? P.resumeAttempt.target : P.restartAttempt && P.restartAttempt.target != null ? P.restartAttempt.target :
          place(v, true) || 0,
        audio: activeAudio(),
        subtitle: P.subSel,
        restoreTracks: P.applied
      };
    }
    stopSubOverlay();
    P.subRequest = (P.subRequest || 0) + 1;
    if (P.scrub) P.scrub.reset();
    if (P.scrubReturn) { // what was seen belongs to the old stream
      breakReturn(true);
      P.scrubReturn.last = null;
      P.scrubReturn.arrived = false;
      P.scrubReturn.target = P.recovery.position;
    }
    P.retryHealthySince = null;
    if (P.retryCount >= 2) {
      if (P.resumeAttempt && P.item.kind === 'movie' && (P.sourceItem !== P.item || P.item.pickedCopy) && A.findResumeCopies) {
        offerResumeCopies('unavailable');
        return;
      }
      endRecoveryFeedback();
      P.pauseIcon.classList.remove('hidden');
      showControls('p-play');
      A.toast('Bağlantı kesildi. Devam etmek için Oynat tuşuna basın.');
      return;
    }

    var recovery = P.recovery;
    var loadRequest = P.loadRequest;
    P.retryCount = (P.retryCount || 0) + 1;
    recovery.active = true;
    P.pauseIcon.classList.add('hidden');
    P.spin.classList.add('reconnecting');
    clearTimeout(P.retryIndicator);
    P.retryIndicator = null;
    if (P.retryCount === 1) {
      P.retryIndicator = setTimeout(function () {
        P.retryIndicator = null;
        if (P.recovery === recovery && recovery.active) P.spin.classList.remove('hidden');
      }, 700);
    } else {
      P.spin.classList.remove('hidden');
      A.toast('Bağlantı kesildi. Yeniden bağlanılıyor…');
    }
    P.retryTimer = setTimeout(function () {
      if (P.v !== v || P.loadRequest !== loadRequest || P.recovery !== recovery) return;
      P.retryTimer = null;
      if (!owned()) return;
      recovery.metadata = false;
      if (P.usingRelay) {
        v.src = P.url;
        closeVodRelay();
        A.log('VOD relay could not continue, using direct playback');
      }
      v.load();
      function failed() {
        if (owned() && P.recovery === recovery && recovery.active && P.v === v && !P.retryTimer && v.paused && !v.error) {
          endRecoveryFeedback();
          showControls('p-play');
        }
      }
      var result = null;
      try { result = v.play(); } catch (e) { failed(); }
      if (result && result.catch) result.catch(failed);
    }, P.retryCount === 1 ? 0 : 2500);
  }

  function finishVideoRecovery(v) {
    var recovery = P.recovery;
    if (!recovery || !recovery.metadata || v.seeking || !v.mediaId || v.readyState < 3 || v.error) return;
    endRecoveryFeedback();
    P.recovery = null;
    P.retryHealthySince = v.currentTime;
    if (!recovery.restoreTracks) return;
    if (recovery.audio < audioCount() && recovery.audio !== activeAudio()) selectAudio(recovery.audio);
    // Repaint cached cues immediately, then let native playback settle before
    // opening another connection to the provider.
    var reads = P.subtitleReads && P.subtitleReads[recovery.subtitle];
    if (reads) reads.retryAt = Math.max(reads.retryAt || 0, Date.now() + 1000);
    selectSub(recovery.subtitle, function (err) { if (err) P.subSel = -1; labels(); });
  }

  function load(item, activation, alternate) {
    if (P.facts) closePop(true);
    stopFrames();
    closeResumeSheet();
    P.suspended = false;
    if (!alternate) P.failedCopies = null;
    cancelAutoSubtitle();
    cancelOnlineSubtitle();
    P.readTracks = null;
    if (P.cancelProbe) P.cancelProbe();
    P.externalCues = null;
    P.externalLanguage = null;
    P.externalText = null;
    P.externalId = null;
    P.externalAutomatic = false;
    P.pick = null;
    P.onlineResults = null;
    clearPlaybackRetry();
    stopSubOverlay();
    P.item = item;
    P.subtitleReads = null;
    P.applied = false;
    P.probe = null;
    P.subSel = -1;
    P.subRequest = (P.subRequest || 0) + 1;
    P.offsetTrack = null;
    P.subOffset = 0;
    P.subRate = 1;
    P.syncUndo = null;
    P.timingChosen = false;
    P.leaving = false;
    P.startingMedia = true;
    P.resumeDone = false;
    P.restartAttempt = null;
    P.scrubReturn = null;
    clearNextEpisode();
    var saved = item.kind !== 'live' && item.resume && A.progress && A.progress.get((item.kind === 'movie' ? 'm' : 'e') + item.id);
    var resumeAt = saved && isFinite(saved.t) && isFinite(saved.dur) && saved.t > 30 && saved.t < saved.dur * 0.95 ? Number(saved.t) : 0;
    P.resumeAttempt = resumeAt ? { target: resumeAt, original: resumeAt, savedDuration: Number(saved.dur) } : null;
    // A copy chosen from a version menu plays as chosen, even from the
    // start. The intent lasts for this route only and leaves any remembered
    // alternate in place. A plain start forgets it, but like the saved place
    // only once the clock advances, so an interrupted start loses neither.
    P.advanceCheck = item.kind !== 'live' && !resumeAt ? {observed:null, forget:item.kind === 'movie' && !item.pickedCopy} : null;
    P.sizeWanted = false;
    P.owner = {creds:A.creds, profile:A.profileId};
    var source = item.kind === 'movie' && resumeAt ? alternate || (item.pickedCopy ? item : A.resumeMovieSource(item)) : item;
    P.sourceItem = source === item ? item : {kind:'movie', id:source.id, ext:source.ext, title:item.title, year:source.year || item.year, imdbId:source.imdbId || item.imdbId, badges:source.badges};
    var session = source !== item && !alternate && scopedMovieSources()['m' + item.id];
    var actual = session && session.subtitleSource || source;
    P.subtitleSource = source === item ? item : {
      kind:'movie', id:actual.id, ext:actual.ext, title:actual.title, year:actual.year, imdbId:actual.imdbId,
      badges:actual.badges, subtitleCut:actual.subtitleCut, subtitleDetailsImdb:actual.subtitleDetailsImdb,
      subtitleUnverified:actual.subtitleUnverified || actual.subtitleDetailsConflict || item.subtitleDetailsConflict || item.detailsConflict ||
        (A.externalSubtitle && A.externalSubtitle.canMatch && !A.externalSubtitle.canMatch(item))
    };
    if (!alternate) P.manualSubtitle = false;
    P.autoSubtitle = (item.kind === 'movie' || item.kind === 'series') && autoEnglishEnabled() ?
      { observed: null } : null;
    if (source !== item) P.sourceItem.listing = alternateListing(source, item, alternate || item.listing || item);
    P.title.textContent = item.title;
    P.sub.innerHTML = A.esc(item.sub || '') + (item.kind === 'live' ? '<span class="plive">CANLI</span>' : '');
    P.spin.classList.remove('hidden');
    var url = item.kind === 'live' ? A.streamUrl('live', item.id, 'm3u8')
      : A.streamUrl(item.kind === 'series' ? 'series' : 'movie', source.id, source.ext);
    P.url = url;
    var request = P.loadRequest = (P.loadRequest || 0) + 1;
    var logKind = ['movie', 'series', 'live'].indexOf(item.kind) >= 0 ? item.kind : 'media';
    var logExt = String(item.ext || 'm3u8').toLowerCase();
    if (['mp4', 'mkv', 'm3u8', 'ts', 'avi', 'mov', 'm4v', 'wmv', 'webm', 'mpg', 'mpeg'].indexOf(logExt) < 0) logExt = 'unknown';
    A.log('oynat: ' + logKind + ' [' + logExt + ']');
    // Release the previous native stream before opening metadata connections.
    if (P.stopStats) P.stopStats();
    P.v.pause(); P.v.removeAttribute('src'); P.v.load();
    closeVodRelay();
    P.stopStats = A.trackStartup && item.kind !== 'live' ? A.trackStartup(P.v, activation) : null;
    // Whether a late reply still belongs to this load and its account and
    // profile. When they changed before any media was attached, the probe
    // and the relay it was waiting for are closed for good.
    function current() {
      if (P.loadRequest !== request) return false;
      if (owned()) return true;
      if (P.startingMedia) {
        if (P.cancelProbe) P.cancelProbe();
        P.cancelProbe = null;
        closeVodRelay();
      }
      return false;
    }
    var keeping = false; // whether the relay was asked to keep video from its opening on
    function startVideo(relayUrl, hit, kind) {
      if (!current()) return;
      P.usingRelay = !!relayUrl;
      P.relayUrl = relayUrl || null;
      if (P.stopStats && P.stopStats.sourceAttached) P.stopStats.sourceAttached(!!relayUrl);
      if (relayUrl) A.log('VOD relay active');
      if (relayUrl) openFrames(kind, keeping);
      P.v.src = relayUrl || url;
      P.startingMedia = false;
      P.v.load();
      P.v.play();
    }
    function invalidResume(time) {
      var attempt = P.resumeAttempt;
      if (!current() || P.leaving || !attempt || time !== attempt.original) return;
      attempt.invalid = true;
      // A preview still belongs to the saved position until the viewer
      // confirms a different destination. Give that action precedence.
      if (!P.scrub || !P.scrub.pending()) abandonInvalidResume();
    }
    function openRelay(container, onReady, fastStart) {
      // HEVC is of use only to the Mac, and only with a permission of its own.
      keeping = (container === 'mp4' || container === 'mkv') && !!framesAllowed() && (container === 'mkv' && A.sceneFacts.videoTo() ? 'hevc' : true);
      var close = A.openVodRelay(url, container, onReady, fastStart, resumeAt, invalidResume, keeping);
      if (request === P.loadRequest) P.closeRelay = close;
      else if (close) close();
    }
    updateBar(0);
    labels();
    showControls('p-play');
    if (item.kind !== 'live') {
      // For front-loaded MP4s the native decoder already reads the entire
      // track index. Ask the relay for those same bytes once metadata loads.
      if (P.stopStats && P.stopStats.setResumeTarget) P.stopStats.setResumeTarget(resumeAt);
      var started = false;
      var prepare = function (container, scan) {
        if (!A.openVodRelay || !current()) return false;
        openRelay(container, function (localUrl, hit, kind, frontIndexed) {
          if (!current()) return;
          if (localUrl) A.log(hit ? 'MP4 index reused' : kind === 'mkv' ? 'MKV initial stream reused' : frontIndexed === false ? 'MP4 regular relay' : 'MP4 initial stream reused');
          started = true;
          P.readTracks = function () {
            if (!localUrl) scan();
            else if (hit && A.peekProbe(url) && A.peekProbe(url).frontIndex) scan(null, true);
            else scan(P.usingRelay ? localUrl : url, false, kind, frontIndexed);
          };
          startVideo(localUrl, hit, kind);
        }, true);
        return true;
      };
      P.cancelProbe = A.probe(url, source.ext, function (res) {
        if (!current()) return;
        P.probe = res;
        if (started) {
          if (!P.recovery) applyPrefs();
        } else if (A.openVodRelay && res.container) {
          openRelay(res.container, startVideo);
        } else startVideo();
        labels();
      }, prepare, scanFor(item, P.sourceItem, source === item || source.listing ? null : item.listing || item));
    } else {
      P.probe = { status: 'yok', audio: [], subs: [] };
      startVideo();
    }
  }

  function playQueue(i) {
    if (!owned()) return;
    var activation = A.startupNow ? A.startupNow() : null;
    saveProgress(true);
    var ep = P.queue[i], base = P.item;
    P.qi = i;
    closePop(true);
    load({ kind: 'series', id: ep.id, ext: ep.ext, title: base.title, sub: ep.season + '. Sezon · ' + ep.num + '. Bölüm · ' + ep.title,
      seriesId: base.seriesId, listing: base.listing, subtitleDetailsImdb:base.subtitleDetailsImdb, subtitleDetailsConflict:base.subtitleDetailsConflict,
      subtitleHistory: base.subtitleHistory, subtitleDetailsTitles: base.subtitleDetailsTitles,
      season: ep.season, epNum: ep.num, epTitle: ep.title, poster: base.poster, backdrop: base.backdrop, resume: true }, activation);
  }

  function zap(d) {
    if (!P.list || !P.list.length) return;
    P.li = (P.li + d + P.list.length) % P.list.length;
    var ch = P.list[P.li];
    load({ kind: 'live', id: ch.id, title: ch.title, sub: P.item.sub ? P.item.sub.replace(/ ·.*$/, '') : '' });
  }

  function bindVideo(v) {
    function active() { return owned() && P.v === v && !P.leaving && !P.suspended && !P.startingMedia; }

    // Apart from the handlers below, which it does not affect. A seek counts
    // even if it ends where it began.
    v.addEventListener('seeking', function () { checkFacts(v, true); }, false);
    ['seeked', 'play', 'playing', 'timeupdate', 'emptied', 'loadstart', 'loadedmetadata', 'durationchange'].forEach(function (name) {
      v.addEventListener(name, function () { checkFacts(v); }, false);
    });
    v.addEventListener('seeking', function () { framesSeeking(v); }, false);
    ['loadedmetadata', 'timeupdate', 'error'].forEach(function (name) {
      v.addEventListener(name, function () { if (P.v === v) checkFrames(); }, false);
    });

    v.addEventListener('loadedmetadata', function () {
      if (!active()) return;
      var attempt = P.resumeAttempt;
      if (attempt && P.item.kind === 'movie' && P.sourceItem && P.sourceItem !== P.item &&
          (!isFinite(v.duration) || v.duration <= 0 || attempt.target >= v.duration * 0.95 ||
          Math.abs(v.duration - attempt.savedDuration) > Math.max(120, attempt.savedDuration * 0.03))) {
        offerResumeCopies('runtime');
        return;
      }
      if (P.readTracks) {
        var read = P.readTracks;
        P.readTracks = null;
        read();
      }
      var it = P.item;
      var recovery = P.recovery;
      if (recovery) {
        recovery.metadata = true;
        if (recovery.position > 0 && isFinite(v.duration)) {
          v.currentTime = Math.min(recovery.position, Math.max(0, v.duration - 0.25));
        }
      }
      if ((!recovery || !recovery.position) && !P.resumeDone && it.resume && it.kind !== 'live') {
        P.resumeDone = true;
        if (P.resumeAttempt) {
          framesTo(P.resumeAttempt.target);
          v.currentTime = P.resumeAttempt.target;
        }
      }
      if (P.resumeAttempt) {
        P.resumeAttempt.observed = null;
        P.resumeAttempt.startedAt = Date.now();
      }
      // Freshly loaded media starts anew. Its first position can be a landing
      // like any other, but metadata may also come with the old position.
      if (P.restartAttempt) {
        var restart = P.restartAttempt;
        restartBegin(restart, v);
        if (restart.target != null && restartNear(restart, v.currentTime)) restartLand(restart, v.currentTime);
        restartInterrupt(restart);
      }
      updateBar();
      if (!recovery) applyPrefs();
      labels();
    }, false);
    function playbackReady() {
      if (!active() || P.retryTimer || v.error || v.paused || v.readyState < 3) return;
      finishVideoRecovery(v);
      if (!P.recovery) {
        P.spin.classList.add('hidden'); P.pauseIcon.classList.add('hidden');
        applyPrefs(); labels(); armHide();
      }
    }
    v.addEventListener('playing', function () {
      playbackReady();
      // A pending restart's active time runs again once playback does.
      if (active() && P.restartAttempt) {
        restartRead(P.restartAttempt, v);
        if (restartUsable(v)) {
          restartRun(P.restartAttempt);
          // A jump seen only here breaks the healthy seconds as well.
          if (P.retryCount) restartHealthy(P.restartAttempt, v.currentTime);
        } else restartInterrupt(P.restartAttempt);
      }
      if (active()) playReturn(v);
      if (active()) holdPick();
    }, false);
    v.addEventListener('seeked', function () {
      if (!active()) return;
      if (P.scrub) P.scrub.ready();
      seekedReturn(v);
      if (P.restartAttempt && !P.recovery) {
        P.restartAttempt.playedAt = null; // a seek is no healthy playback
        if (restartUsable(v)) restartRun(P.restartAttempt);
        restartRead(P.restartAttempt, v);
        if (!restartUsable(v)) restartInterrupt(P.restartAttempt);
      }
      if (v.paused && !P.recovery) P.spin.classList.add('hidden');
      if (P.recovery) playbackReady();
    }, false);
    v.addEventListener('waiting', function () {
      if (!active()) return;
      holdPick();
      breakReturn();
      if (P.restartAttempt) {
        restartRead(P.restartAttempt, v);
        restartInterrupt(P.restartAttempt);
      }
      if (!P.recovery || !P.recovery.active) P.spin.classList.remove('hidden');
    }, false);
    v.addEventListener('pause', function () {
      if (!active()) return;
      holdPick();
      breakReturn();
      if (P.resumeAttempt) P.resumeAttempt.observed = null;
      if (P.restartAttempt) {
        P.restartAttempt.observed = null;
        restartRead(P.restartAttempt, v);
        restartInterrupt(P.restartAttempt);
      }
      if (P.recovery && P.recovery.active) return;
      if (!v.ended) P.pauseIcon.classList.remove('hidden');
      labels();
      if (!osdVisible()) showControls('p-play'); else armHide();
    }, false);
    v.addEventListener('play', function () {
      if (!active()) return;
      holdPick(); // the pause before it may not have been announced
      // Playback was asked for, not resumed: playing or a usable reading
      // tells when it is.
      if (P.restartAttempt) {
        P.restartAttempt.observed = null;
        restartRead(P.restartAttempt, v);
        restartInterrupt(P.restartAttempt);
      }
      P.pauseIcon.classList.add('hidden'); labels();
    }, false);
    v.addEventListener('seeking', function () {
      if (!active()) return;
      pauseAutoSubtitle();
      breakReturn(true);
      // A seek is not playback. Advancement needs two samples after it.
      if (P.resumeAttempt) P.resumeAttempt.observed = null;
      if (P.restartAttempt) {
        P.restartAttempt.observed = null;
        restartInterrupt(P.restartAttempt);
      }
      if (P.advanceCheck) P.advanceCheck.observed = null;
      P.retryHealthySince = null;
    }, false);
    v.addEventListener('timeupdate', function () {
      if (!active()) return;
      if (!P.scrub || !P.scrub.pending()) updateBar();
      if (P.recovery && P.recovery.metadata) playbackReady();
      checkReturn(v);
      var attempt = P.resumeAttempt;
      // A seek to the saved time can emit playing and seeked before the
      // decoder has a usable frame. Confirm forward clock movement instead.
      if (attempt && attempt.startedAt != null && clockAdvanced(attempt, v)) {
        P.resumeAttempt = null;
        noteWorked(P.item, P.sourceItem);
        readDecoded(v);
        if (P.item.kind === 'movie' && P.sourceItem && P.sourceItem !== P.item) {
          rememberMovieSource(P.item, P.sourceItem, P.subtitleSource);
        }
      }
      // A restart or hold lets saving resume only once verified (see
      // restartVerified). It remembers no alternate, and credits the copy
      // only when it took over a pending first-playback check. The decoded
      // size belongs to the source either way.
      var restart = P.restartAttempt;
      if (restart && restartVerified(restart, v)) {
        P.restartAttempt = null;
        if (restart.award) noteWorked(P.item, P.sourceItem);
        if (restart.forget) forgetMovieSource(P.item);
        readDecoded(v);
      }
      // A movie or episode started from the beginning counts as working once
      // its clock moves forward, not on play or playing alone.
      var check = P.advanceCheck;
      if (check && !P.resumeAttempt) {
        var now = v.currentTime;
        if (!isFinite(now) || v.paused || v.seeking || v.error || v.readyState < 3 || P.recovery || (P.scrub && P.scrub.pending())) {
          check.observed = null;
        } else if (check.observed == null || now < check.observed) check.observed = now;
        else if (now - check.observed >= 0.25) {
          P.advanceCheck = null;
          noteWorked(P.item, P.sourceItem);
          if (check.forget) forgetMovieSource(P.item);
          readDecoded(v);
        }
      }
      // Some media reports its size only after the clock has advanced.
      if (P.sizeWanted && !P.resumeAttempt && !P.restartAttempt && !P.advanceCheck && restartPlayable(v)) readDecoded(v);
      maybeAutoSubtitle(v);
      resumePick(v);
      if (v.paused || v.seeking || v.error || P.recovery || !P.retryCount) return;
      if (restart) {
        if (restartUsable(v)) restartHealthy(restart, v.currentTime);
        return;
      }
      if (P.retryHealthySince == null) P.retryHealthySince = v.currentTime;
      if (v.currentTime - P.retryHealthySince >= 30) P.retryCount = 0;
    }, false);
    v.addEventListener('error', function () {
      if (!active()) return;
      cancelAutoSubtitle();
      if (P.facts) closePop(); // reconnecting plays on, with controls
      P.spin.classList.add('hidden');
      var code = v.error ? v.error.code : '?';
      A.log('video hatası: ' + code);
      if (P.item.kind === 'live' && !A.isM3U() && /\.m3u8$/.test(P.url)) {
        P.url = A.streamUrl('live', P.item.id, 'ts');
        v.src = P.url; v.load(); v.play();
        return;
      }
      if (P.resumeAttempt && P.item.kind === 'movie' && (P.sourceItem !== P.item || P.item.pickedCopy) && !P.usingRelay &&
          (code === 3 || code === 4) && A.findResumeCopies) {
        offerResumeCopies('unavailable');
        return;
      }
      if (P.item.kind !== 'live' && (code === 2 || P.usingRelay && (code === 3 || code === 4))) { recoverVideo(v); return; }
      if (P.recovery) endRecoveryFeedback();
      A.toast('Video açılamadı (hata ' + code + ')');
    }, false);
    v.addEventListener('ended', function () {
      // It ends no pending restart, but shows where the clock is. One left
      // over from before the restart interrupts nothing: playback goes on
      // and is not announced again.
      if (active() && P.restartAttempt) {
        var restart = P.restartAttempt, running = restart.runFrom != null && v.ended === false && restartUsable(v);
        restartRead(restart, v);
        if (!running) restartInterrupt(restart);
        else if (P.retryCount) restartHealthy(restart, v.currentTime);
      }
      // Playback that was never verified ends nothing, and neither does an
      // event from before a restart that plays on by now. The end reached
      // by a preview is not the viewer's.
      if (!active() || P.item.kind !== 'live' && (v.ended === false || P.scrub && P.scrub.pending()) || P.resumeAttempt || P.restartAttempt || P.advanceCheck) return;
      // Neither is one before its return is resolved, unless the return's
      // owner recognizes this end (and clears the guard). Asked last, before
      // anything is saved, and never while reconnecting.
      if (P.item.kind !== 'live') {
        if (P.scrubReturn && P.recovery) return;
        if (P.scrubReturn && (!P.scrubReturn.acceptEnd || !P.scrubReturn.acceptEnd(v))) return;
      }
      cancelAutoSubtitle();
      saveProgress(true);
      // A late end behind the open scene facts neither moves on nor leaves.
      if (P.facts) { P.facts.resume = false; return; }
      var next = P.queue && P.queue[P.qi + 1];
      if (next) {
        A.toast('Sıradaki bölüm başlıyor: ' + next.season + '. Sezon ' + next.num + '. Bölüm');
        // Play from beginning, a seek preview or leaving cancels this, even
        // when the same stream is still loaded when it fires.
        clearNextEpisode();
        var request = P.loadRequest, timer = P.nextTimer = setTimeout(function () {
          if (P.nextTimer !== timer) return;
          P.nextTimer = null;
          if (active() && !seekUnresolved() && P.loadRequest === request && A.router.top() && A.router.top().name === 'player') playQueue(P.qi + 1);
        }, 2500);
      } else {
        A.router.back();
      }
    }, false);
  }

  function pbtn(key, cls, html, onok) {
    return A.fc(A.h('span', 'pbtn' + (cls ? ' ' + cls : ''), html), key, onok);
  }

  A.screens.player = {
    render: function (el, params, entry) {
      var live = params.item.kind === 'live';
      el.id = 'player';
      el.innerHTML =
        '<video id="video"></video>' +
        '<div class="vsub-overlay nt" aria-hidden="true"></div>' +
        '<div class="pspin spinner"></div>' +
        '<div class="ppause hidden">' + A.icon.pause + '</div>' +
        (live ? '' : '<div class="scrub-panel nt hidden"><span class="frame-time"></span><span class="destination"></span><span class="seek-help">OK  Play   ·   Back  Cancel</span></div>') +
        '<div class="posd top"><div class="ptitle nt"></div><div class="psub"></div></div>' +
        '<div class="posd bottom">' +
        (live ? '' : '<div class="pseek"><div class="ptimes"><span class="c">0:00</span><span class="r"></span></div><div class="pbar"><i></i><b></b></div></div>') +
        '<div class="pctl"><span class="lft"></span><span class="rgt"></span></div></div>' +
        '<div class="ppop hidden"></div>';
      P.v = A.$('#video', el);
      P.el = el;
      P.entry = entry;
      P.overlay = A.$('.vsub-overlay', el);
      P.top = A.$('.posd.top', el);
      P.bottom = A.$('.posd.bottom', el);
      P.title = A.$('.ptitle', el);
      P.sub = A.$('.psub', el);
      P.spin = A.$('.pspin', el);
      P.pauseIcon = A.$('.ppause', el);
      P.pop = A.$('.ppop', el);
      P.popOpen = null;
      P.queue = params.queue || null;
      P.qi = params.qi || 0;
      P.list = params.list || null;
      P.li = params.li || 0;

      // İlerleme çubuğu: üzerindeyken ◀ ▶ sarar
      var seek = A.$('.pseek', el);
      P.scrub = null;
      if (seek) {
        P.scrub = A.createScrubber(P.v, A.$('.scrub-panel', el), updateBar);
        document.addEventListener('keyup', releaseKey, false);
        P.fill = A.$('.pbar i', el);
        P.knob = A.$('.pbar b', el);
        P.tCur = A.$('.ptimes .c', el);
        P.tDur = A.$('.ptimes .r', el);
        A.fc(seek, 'p-seek', togglePlay, {
          onnav: function (d) {
            if (d === 'left' || d === 'right') { seekBy(d === 'left' ? -10 : 10); return true; }
            return d === 'up';
          }
        });
      } else {
        P.fill = P.knob = P.tCur = P.tDur = A.h('span');
      }

      var lft = A.$('.pctl .lft', el), rgt = A.$('.pctl .rgt', el);
      P.bRestart = null;
      if (!live) {
        // Remote OK and pointer clicks both reach onok.
        P.bRestart = pbtn('p-restart', 'ic restart', IC.restart, restartFromBeginning);
        P.bRestart.setAttribute('aria-label', 'Play from beginning');
        lft.appendChild(P.bRestart);
        lft.appendChild(pbtn('p-rew', 'ic', IC.rew, function () { seekBy(-10); }));
      }
      P.bPlay = pbtn('p-play', 'ic big', A.icon.pause, togglePlay);
      lft.appendChild(P.bPlay);
      if (!live) lft.appendChild(pbtn('p-fwd', 'ic', IC.fwd, function () { seekBy(10); }));
      P.bAudio = pbtn('p-audio', '', IC.lang + '<span>Ses</span>', function () { openPop('audio'); });
      rgt.appendChild(P.bAudio);
      P.bSub = null;
      P.bNext = null;
      P.bFacts = null;
      P.facts = null;
      if (!live && A.sceneFacts && A.sceneFacts.supported()) {
        P.bFacts = A.sceneFacts.reachable(pbtn('p-facts', '', A.sceneFacts.ICON + '<span>Sahne bilgisi</span>', openFacts));
        P.bFacts.setAttribute('role', 'button');
        rgt.appendChild(P.bFacts);
      }
      if (!live) {
        P.bSub = pbtn('p-sub', '', IC.cc + '<span>Altyazı</span>', function () { openPop('sub'); });
        rgt.appendChild(P.bSub);
      }
      if (P.queue) {
        P.bNext = pbtn('p-next', '', IC.next + '<span>Sonraki bölüm</span>', function () { if (P.queue[P.qi + 1]) playQueue(P.qi + 1); });
        rgt.appendChild(P.bNext);
      }

      P.v.addEventListener('click', videoClick, false); // Magic Remote imleciyle tıklama
      bindVideo(P.v);
      clearInterval(P.saveTimer);
      P.saveTimer = setInterval(function () { saveProgress(false); checkFrames(true); }, 10000);
      entry.waitFocus = true;
      load(params.item, params.activation);
    },

    // Every press of Back dismisses one layer: text entry, the timing panel,
    // scene facts, a list, then the controls. Only a new press with none open leaves.
    backOnce: true,

    // Keys that count while the TV keyboard is open: all in the timing panel,
    // Back in the online search and STOP anywhere.
    keysWithKeyboard: function (k) {
      return !!P.timing || k === A.KEY.STOP || P.popOpen === 'online' && (k === A.KEY.BACK || k === A.KEY.ESC);
    },

    // The TV keyboard closed on a Back it kept to itself. That press ends the
    // text entry and nothing else.
    onKeyboardBack: function () {
      if (P.timing) P.timing.dismissText();
      else if (P.popOpen === 'online') A.closeKeyboard();
    },

    // Hidden controls are only transparent, and an open layer covers the
    // rest. The pointer reaches neither.
    onPointer: function (el, type) {
      if (P.suspended) return !P.resumeSheet || P.resumeSheet.contains(el);
      if (P.timing) return P.timing.allows(el, type);
      if (P.facts) return !!P.facts.panel && P.facts.panel.contains(el);
      if (!P.top.contains(el) && !P.bottom.contains(el)) return true;
      if (!osdVisible()) return false;
      if (!P.popOpen) return true;
      if (type === 'click') closeList();
      return false;
    },

    onKey: function (k) {
      var K = A.KEY, live = P.item.kind === 'live';
      if (k === K.STOP) { A.router.back(); return true; } // from any layer
      // One press toggles, chooses or confirms once, also when the press began
      // before the player or list it now meets. Only stepping keys repeat.
      if (A.keyHeld && (k === K.ENTER || k === K.PLAYPAUSE || k === K.YELLOW || k === K.BLUE)) return true;
      if (P.timing) {
        if (k === K.PLAY) { requestPlay(); return true; }
        if (k === K.PAUSE) { requestPause(); return true; }
        if (k === K.PLAYPAUSE) { togglePlay(); return true; }
        return P.timing.key(k);
      }
      if (P.suspended) {
        if (k === K.BACK || k === K.ESC) { A.router.back(); return true; }
        return k !== K.ENTER && k !== K.UP && k !== K.DOWN && k !== K.LEFT && k !== K.RIGHT;
      }
      if (P.facts) {
        if (k === K.PLAY || k === K.PLAYPAUSE) P.facts.resume = true;
        if (k === K.PAUSE) { P.facts.resume = false; if (!P.v.paused) requestPause(); return true; }
        // From the facts about the title Back leads to those of the scene first.
        if ((k === K.BACK || k === K.ESC) && P.facts.panel && P.facts.panel.back()) return true;
        if (k === K.BACK || k === K.ESC || k === K.PLAY || k === K.PLAYPAUSE) { closeFacts(); return true; }
        return k !== K.ENTER && k !== K.UP && k !== K.DOWN && k !== K.LEFT && k !== K.RIGHT;
      }
      if (P.popOpen) {
        // The press that closes the keyboard of the online search does no more.
        if (P.popOpen === 'online' && A.closingPress && (k === K.BACK || k === K.ESC || k === K.ENTER)) {
          A.closeKeyboard();
          return true;
        }
        if (k === K.BACK || k === K.ESC) { closeList(); return true; }
        return false; // listede gezinme ve seçim odak motorunda
      }
      var focus = A.focus.cur && A.focus.cur.getAttribute('data-key');
      if (!live) {
        var pending = P.scrub && P.scrub.pending();
        if (pending && (k === K.BACK || k === K.ESC)) { finishScrub(true); return true; }
        if (pending && k === K.ENTER) { finishScrub(false); return true; }
        var bar = pending || !osdVisible() || focus === 'p-seek';
        if (k === K.RW || (bar && k === K.LEFT) || (k === K.ENTER && focus === 'p-rew')) {
          seekBy(-10, k); return true;
        }
        if (k === K.FF || (bar && k === K.RIGHT) || (k === K.ENTER && focus === 'p-fwd')) {
          seekBy(10, k); return true;
        }
        if (pending) return true;
      }
      // her durumda çalışan medya tuşları
      if (k === K.PLAY) { requestPlay(); return true; }
      if (k === K.PAUSE) { requestPause(); return true; }
      if (k === K.PLAYPAUSE) { togglePlay(); return true; }
      if (k === K.RW || k === K.FF) return true;
      if (live && k === K.CH_UP) { zap(-1); return true; }
      if (live && k === K.CH_DOWN) { zap(1); return true; }
      if (k === K.YELLOW) {
        var n = audioCount();
        if (n > 1) { var a = (activeAudio() + 1) % n; selectAudio(a); rememberTracks(a); setTimeout(labels, 200); A.toast(audioList()[a].label + ' ses'); }
        return true;
      }
      if (k === K.BLUE) {
        var subs = P.probe ? P.probe.subs : [];
        if (subs.length || P.autoSubtitle) {
          manualSubtitleChoice();
          var s = P.subSel + 1 < subs.length ? P.subSel + 1 : -1;
          selectSub(s, function (err) {
            if (err) return;
            rememberTracks(); labels();
            A.toast(s < 0 ? 'Altyazı kapalı' : A.langName(subs[s].lang) + ' altyazı');
          });
        }
        return true;
      }
      if (!osdVisible()) {
        if (k === K.BACK || k === K.ESC) return false; // oynatıcıdan çık
        if (live && k === K.UP) { zap(-1); return true; }
        if (live && k === K.DOWN) { zap(1); return true; }
        showControls('p-play'); // ilk basış sadece kontrolleri açar
        return true;
      }
      if (k === K.BACK || k === K.ESC) { osd(false); return true; } // playback goes on, or stays paused
      armHide();
      return false; // kontroller açıkken yön tuşları ve OK odak motorunda
    },

    leave: function () {
      P.leaving = true;
      closePop(true);
      clearNextEpisode();
      document.removeEventListener('keyup', releaseKey, false);
      saveProgress(true);
      clearInterval(P.saveTimer);
      closeResumeSheet();
      if (!P.suspended) releasePlayback();
      P.suspended = false;
    }
  };

  // Hata ayıklama
  window.__sahneDiag = function () {
    if (!P.v) return 'oynatıcı yok';
    return JSON.stringify({ t: Math.round(P.v.currentTime), dur: Math.round(P.v.duration || 0), audio: audioCount(), active: activeAudio(), subSel: P.subSel,
      probe: P.probe && { status: P.probe.status, audio: P.probe.audio.length, subs: P.probe.subs.length }, applied: P.applied, osd: osdVisible(), pop: P.popOpen,
      focus: A.focus.cur && A.focus.cur.getAttribute('data-key') });
  };
}(App));
