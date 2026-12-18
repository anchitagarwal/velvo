/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (A) {
  'use strict';
  var API = 'https://api.opensubtitles.com/api/v1';
  var KEY_NAME = 'velvo_opensubtitles_key';
  var MAX_TEXT = 200000;
  var HASH_BLOCK = 65536;

  function timestamp(value) {
    var fields = value.replace(',', '.').split(':');
    var seconds = 0;
    for (var i = 0; i < fields.length; i++) seconds = seconds * 60 + Number(fields[i]);
    return seconds;
  }

  A.parseSubtitleFile = function (raw) {
    if (typeof raw !== 'string' || raw.length > MAX_TEXT) return [];
    var cues = [];
    raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/).forEach(function (block) {
      var lines = block.split('\n');
      var arrow = /^\s*((?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{3})(?:\s|$)/;
      if (/^(?:WEBVTT|NOTE(?:\s|$)|STYLE\b|REGION\b)/.test(lines[0])) return;
      var index = arrow.test(lines[0]) ? 0 : 1;
      var match = arrow.exec(lines[index] || '');
      if (!match) return;
      var start = timestamp(match[1]), end = timestamp(match[2]);
      var entities = {amp:'&', lt:'<', gt:'>', nbsp:' ', quot:'"', apos:"'"};
      var text = lines.slice(index + 1).join('\n').replace(/<\/?(?:i|b|u|font|c|v|lang|ruby|rt)\b[^>]*>/gi, '')
        .replace(/&(?:amp|lt|gt|nbsp|quot|apos);/g, function (entity) { return entities[entity.slice(1, -1)]; }).trim();
      if (text && start < end && cues.length < 10000) cues.push({ start: start, end: end, text: text });
    });
    return cues.sort(function (a, b) { return a.start - b.start; });
  };

  A.openSubtitleHash = function (size, first, last) {
    var low = size >>> 0, high = Math.floor(size / 4294967296) >>> 0;
    function word(b, i) {
      return (b[i] | b[i + 1] << 8 | b[i + 2] << 16 | b[i + 3] << 24) >>> 0;
    }
    [first, last].forEach(function (bytes) {
      for (var i = 0; i < bytes.length; i += 8) {
        var sum = low + word(bytes, i);
        high = (high + word(bytes, i + 4) + (sum >= 4294967296 ? 1 : 0)) >>> 0;
        low = sum >>> 0;
      }
    });
    function hex(n) { return ('00000000' + n.toString(16)).slice(-8); }
    return hex(high) + hex(low);
  };

  function getHash(url, size, cb) {
    if (!url || size < 2 * HASH_BLOCK || !size) { cb(''); return function () {}; }
    var pending, stopped = false;
    function read(start, done) {
      if (stopped) return;
      var xhr = pending = new XMLHttpRequest(), end = start + HASH_BLOCK - 1;
      var handled = false;
      function finish(bytes) {
        if (handled || stopped) return;
        handled = true;
        if (!bytes) xhr.abort();
        done(bytes);
      }
      try {
        xhr.open('GET', url, true);
        xhr.setRequestHeader('Range', 'bytes=' + start + '-' + end);
        xhr.responseType = 'arraybuffer';
        xhr.timeout = 5000;
        xhr.onreadystatechange = function () { if (xhr.readyState === 2 && xhr.status !== 206) finish(null); };
        xhr.onprogress = function (event) { if (event.loaded > HASH_BLOCK) finish(null); };
        xhr.onerror = xhr.ontimeout = function () { finish(null); };
        xhr.onload = function () {
          var range = xhr.getResponseHeader('Content-Range');
          var valid = xhr.status === 206 && range === 'bytes ' + start + '-' + end + '/' + size &&
            xhr.response && xhr.response.byteLength === HASH_BLOCK;
          finish(valid ? new Uint8Array(xhr.response) : null);
        };
        xhr.send();
      } catch (e) { finish(null); }
    }
    read(0, function (first) {
      if (!first) { cb(''); return; }
      read(size - HASH_BLOCK, function (last) { cb(last ? A.openSubtitleHash(size, first, last) : ''); });
    });
    return function () { stopped = true; if (pending) pending.abort(); };
  }

  function request(url, key, body, cb) {
    var xhr = new XMLHttpRequest(), done = false;
    function finish(err, value) { if (!done) { done = true; cb(err, value); } }
    function fail() { finish(xhr.status ? 'HTTP ' + xhr.status : 'Bağlantı hatası'); }
    try {
      xhr.open(body ? 'POST' : 'GET', url, true);
      xhr.timeout = 12000;
      if (key) {
        xhr.setRequestHeader('Api-Key', key);
        xhr.setRequestHeader('Accept', 'application/json');
      }
      if (body) xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.onprogress = function (event) {
        if (event.loaded > (key ? 1500000 : MAX_TEXT)) { finish('Yanıt çok büyük'); xhr.abort(); }
      };
      xhr.onload = function () {
        if (xhr.status < 200 || xhr.status >= 300) { fail(); return; }
        if (!key) { finish(null, xhr.responseText); return; }
        var payload;
        try { payload = JSON.parse(xhr.responseText); } catch (e) { finish('Yanıt okunamadı'); return; }
        finish(null, payload);
      };
      xhr.onerror = xhr.ontimeout = fail;
      xhr.send(body ? JSON.stringify(body) : null);
    } catch (e) { fail(); }
    return function () { done = true; xhr.abort(); };
  }

  function releaseEdition(name) {
    var words = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ');
    if (/\b(?:extended|uzun versiyon)\b/.test(words)) return 'extended';
    if (/\btheatrical\b/.test(words)) return 'theatrical';
    if (/\bdirector s? cut\b|\bdirectors cut\b/.test(words)) return 'director';
    return '';
  }

  function editionScore(wanted, release) {
    var edition = releaseEdition(release);
    if (!wanted || !edition) return 0;
    return wanted === edition ? 1 : -1;
  }

  function subtitleKey(item) {
    return JSON.stringify([item.kind, String(item.id), item.ext || '', item.title, item.season || 0, item.epNum || 0]);
  }
  function library() { return A.store.get(A.pk('velvo_external_subtitles'), {}); }

  A.externalSubtitle = {
    key: function () { return A.store.get(KEY_NAME, ''); },
    saveKey: function (key) { A.store.set(KEY_NAME, key); },
    get: function (item) { return library()[subtitleKey(item)]; },
    save: function (item, row, raw) {
      var key = subtitleKey(item), data = library();
      data[key] = { text: raw, language: row.language, release: row.release, added: Date.now() };
      var bytes = 0;
      Object.keys(data).sort(function (a, b) { return data[b].added - data[a].added; }).forEach(function (k) {
        bytes += data[k].text.length;
        if (bytes > 900000 && k !== key) delete data[k];
      });
      A.store.set(A.pk('velvo_external_subtitles'), data);
      var saved = library()[key];
      return !!(saved && saved.text === raw && saved.language === row.language);
    },
    search: function (item, lang, url, size, cb) {
      var key = this.key(), pending, stopped = false;
      if (!key) { cb('API anahtarı gerekli'); return function () {}; }
      var edition = releaseEdition(item.title) || releaseEdition((item.badges || []).join(' '));
      var title = item.title.replace(/\s*[-(]\s*(?:19|20)\d\d\)?\s*$/, '').trim();
      if (edition && item.kind === 'movie') {
        title = title.replace(/\s+[(-]?\s*(?:extended|theatrical|director'?s cut)(?:\s+(?:cut|edition|version))?\)?$/i, '').trim() || title;
      }
      var year = String(item.year || '').match(/^(?:19|20)\d\d$/);
      var titleYear = /(?:^|\D)((?:19|20)\d\d)\)?\s*$/.exec(item.title);
      year = year ? year[0] : titleYear && titleYear[1];
      var query = '?languages=' + encodeURIComponent(lang) + '&query=' + encodeURIComponent(title) +
        (item.kind === 'series' ? '&type=episode&season_number=' + item.season + '&episode_number=' + item.epNum :
          '&type=movie' + (year ? '&year=' + year : ''));
      function search(hash) {
        if (stopped) return;
        pending = request(API + '/subtitles' + query + (hash ? '&moviehash=' + hash : ''), key, null, function (err, json) {
          if (stopped) return;
          if (err) { cb(err); return; }
          var rows = (Array.isArray(json.data) ? json.data : []).map(function (result) {
            var x = result.attributes || {}, file = x.files && x.files[0];
            return file && /^[1-9]\d{0,12}$/.test(String(file.file_id)) ? {
              id: +file.file_id, language: String(x.language || lang).slice(0, 16),
              release: String(x.release || file.file_name || '').slice(0, 140),
              match: x.moviehash_match === true, hearingImpaired: x.hearing_impaired === true, downloads: +x.download_count || 0
            } : null;
          }).filter(Boolean);
          rows.sort(function (a, b) {
            return Number(b.match) - Number(a.match) ||
              editionScore(edition, b.release) - editionScore(edition, a.release) ||
              Number(a.hearingImpaired) - Number(b.hearingImpaired) ||
              b.downloads - a.downloads || a.id - b.id;
          });
          cb(null, rows.slice(0, 10));
        });
      }
      var cancelHash = getHash(url, size, search);
      return function () { stopped = true; cancelHash(); if (pending) pending(); };
    },
    download: function (row, cb) {
      var fileRequest;
      var lookup = request(API + '/download', this.key(), { file_id: row.id, sub_format: 'srt' }, function (err, result) {
        if (err) { cb(err); return; }
        var link = String(result.link || '');
        if (!/^https:\/\/(?:[a-z0-9-]+\.)*opensubtitles\.(?:com|org)\//i.test(link)) { cb('İndirme adresi geçersiz'); return; }
        fileRequest = request(link, '', null, function (error, text) {
          if (error) { cb(error); return; }
          var cues = A.parseSubtitleFile(text);
          if (!cues.length) { cb('Altyazılar okunamadı'); return; }
          cb(null, text, cues);
        });
      });
      return function () { lookup(); if (fileRequest) fileRequest(); };
    }
  };

  A.externalSubtitleOverlay = function (video, layer, cues) {
    var latestEnd = [], end = 0;
    cues.forEach(function (cue) { end = Math.max(end, cue.end); latestEnd.push(end); });
    function paint() {
      var time = video.currentTime, lo = 0, hi = cues.length, hits = [];
      while (lo < hi) {
        var mid = (lo + hi) >>> 1;
        if (cues[mid].start <= time) lo = mid + 1; else hi = mid;
      }
      for (var i = lo - 1; !video.seeking && i >= 0 && latestEnd[i] > time; i--) {
        if (cues[i].end > time) hits.push(cues[i].text);
      }
      var text = hits.reverse().join('\n');
      if (layer.textContent !== text) layer.textContent = text;
    }
    var timer = setInterval(paint, 100);
    video.addEventListener('seeking', paint);
    video.addEventListener('seeked', paint);
    paint();
    return function () {
      clearInterval(timer);
      video.removeEventListener('seeking', paint);
      video.removeEventListener('seeked', paint);
      layer.textContent = '';
    };
  };
}(App));
