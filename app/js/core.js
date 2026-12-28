/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Velvo — çekirdek: yardımcılar, Xtream API, kayıtlı veriler, odak motoru, yönlendirici.
 * Sadece ES5 (webOS 3.x / Chrome 38): let/const, ok fonksiyon, template string,
 * Object.assign, Array.find, String.includes/startsWith, Element.closest YOK.
 */
var App = (function () {
  'use strict';

  var A = {};

  // ---------------------------------------------------------------- yardımcılar

  A.$ = function (sel, root) { return (root || document).querySelector(sel); };
  A.$$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  A.h = function (tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  };

  A.esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  };

  A.extend = function (dst) {
    for (var i = 1; i < arguments.length; i++) {
      var src = arguments[i];
      if (!src) continue;
      for (var k in src) if (src.hasOwnProperty(k)) dst[k] = src[k];
    }
    return dst;
  };

  A.parentWith = function (el, cls, stop) {
    while (el && el !== stop && el !== document.body) {
      if (el.classList && el.classList.contains(cls)) return el;
      el = el.parentNode;
    }
    return null;
  };

  var logs = [];
  A.log = function (msg) {
    logs.push(new Date().toISOString().slice(11, 19) + ' ' + msg);
    if (logs.length > 400) logs.shift();
    if (window.console) console.log('[sahne] ' + msg);
  };
  window.__sahneLogs = logs;
  window.onerror = function (msg, src, line) {
    var file = /(?:^|\/)((?:core|screens|player|i18n|external-subtitles|mkv-subtitles|movie-ratings|mp4|relay-frame|scene-facts|scrub|startup-stats|subtitle-overlay|subtitle-sync|subtitle-timing|vod-relay|webOSTV)\.js)(?:[?#]|$)/.exec(String(src || ''));
    A.log('HATA @' + (file ? file[1] : 'script') + ':' + (typeof line === 'number' && isFinite(line) ? line : 0));
  };

  A.fmtTime = function (sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (s < 10 ? '0' : '') + s;
  };

  A.fmtDuration = function (secOrHms) {
    var sec = secOrHms;
    if (typeof secOrHms === 'string') {
      var p = secOrHms.split(':');
      sec = p.length === 3 ? (+p[0]) * 3600 + (+p[1]) * 60 + (+p[2]) : +secOrHms;
    }
    sec = Math.round(sec || 0);
    if (!sec) return '';
    var h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
    return h ? h + ' sa ' + m + ' dk' : m + ' dk';
  };

  var toastTimer = null;
  A.toast = function (text) {
    var t = A.$('#toast');
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2600);
  };

  // ---------------------------------------------------------------- ikonlar

  A.icon = {
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
    film: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/></svg>',
    series: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 3l4 4 4-4"/></svg>',
    live: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="2"/><path d="M7.8 16.2a6 6 0 010-8.4M16.2 7.8a6 6 0 010 8.4M5 19a10 10 0 010-14M19 5a10 10 0 010 14"/></svg>',
    heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 20s-7-4.4-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.6-7 10-7 10z"/></svg>',
    heartFill: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 20s-7-4.4-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.6-7 10-7 10z"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15l13-7.5z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>',
    replay: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 108-8H8"/><path d="M8 1L5 4l3 3"/></svg>',
    trailer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9l5 3-5 3z" fill="currentColor"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>'
  };

  // ---------------------------------------------------------------- başlık temizleme

  var PLATFORMS = { NF: 'Netflix', DSNP: 'Disney+', AMZN: 'Prime Video', 'TV+': 'Apple TV+', HBO: 'HBO Max', HMAX: 'HBO Max' };

  // "#001 | Esaretin Bedeli (1994)" / "Örümcek Adam | 2021 | 8.6 | IMAX" -> başlık, yıl, puan, rozetler
  A.clean = function (name) {
    var out = { title: String(name || ''), year: '', rating: '', badges: [], rank: '' };
    var s = out.title;
    var m = /^#0*(\d+)\s*\|\s*(.*)$/.exec(s);
    if (m) { out.rank = '#' + m[1]; s = m[2]; }
    var parts = s.split('|').map(function (p) { return p.trim(); }).filter(function (p) { return p; });
    var title = parts[0] || '';
    for (var i = 1; i < parts.length; i++) {
      var p = parts[i];
      if (/^(19|20)\d\d$/.test(p)) {
        if (out.year && out.year !== p) out.yearConflict = true;
        out.year = p;
      }
      else if (/^\d+(\.\d+)?$/.test(p)) out.rating = p;
      else if (PLATFORMS[p]) out.badges.push(PLATFORMS[p]);
      else if (/^extended version$/i.test(p)) out.badges.push('Uzun versiyon');
      else out.badges.push(p);
    }
    m = /\s*\((\d{4})\)\s*$/.exec(title);
    if (m) {
      // Keep the first year, but note a contradiction for version grouping.
      if (out.year && out.year !== m[1]) out.yearConflict = true;
      out.year = out.year || m[1];
      title = title.slice(0, m.index);
    }
    out.title = title.trim();
    return out;
  };

  A.catName = function (n) { return String(n || '').replace(/^[A-Z]{2}\s*[^\w\s]\s*/, '').trim(); };

  // TMDB görsellerini istenen boyutta ister; bozuk/boş adresleri eler
  A.img = function (url, size) {
    if (!url || !/\.(jpe?g|png|webp)(\?|$)/i.test(url)) return '';
    if (/image\.tmdb\.org\/t\/p\//.test(url)) return url.replace(/\/t\/p\/[^\/]+\//, '/t/p/' + size + '/');
    return url;
  };

  A.resBadge = function (w) {
    w = +w || 0;
    return w >= 3800 ? '4K' : w >= 1900 ? '1080p' : w >= 1260 ? '720p' : w ? 'SD' : '';
  };

  // Türkçe büyük/küçük harf ve aksan duyarsız arama anahtarı
  A.norm = function (s) {
    return String(s || '').replace(/İ/g, 'i').replace(/I/g, 'ı').toLowerCase()
      .replace(/[çğıöşüâîû]/g, function (c) { return { 'ç': 'c', 'ğ': 'g', 'ı': 'i', 'ö': 'o', 'ş': 's', 'ü': 'u', 'â': 'a', 'î': 'i', 'û': 'u' }[c]; });
  };

  // ---------------------------------------------------------------- kayıtlı veriler

  A.store = {
    get: function (k, def) {
      try { var v = localStorage.getItem(k); return v == null ? def : JSON.parse(v); } catch (e) { return def; }
    },
    set: function (k, v) {
      try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { A.log('kayıt hatası: ' + k); }
    }
  };

  // ---- profiller: her profilin kendi tercihleri, izleme geçmişi ve listesi var
  A.PROFILE_COLORS = ['#e6005c', '#1fc7a6', '#f5a623', '#3d7cff', '#8b5cf6', '#ff6b4a'];
  A.profiles = {
    list: function () { return A.store.get('sahne_profiles', []); },
    save: function (l) { A.store.set('sahne_profiles', l); },
    get: function (id) { return this.list().filter(function (p) { return p.id === id; })[0] || null; },
    current: function () { return this.get(A.profileId) || this.list()[0]; },
    add: function (name, color) {
      var l = this.list(), id = 'p' + Date.now().toString(36);
      if (A.clearResumeProfile) A.clearResumeProfile(id);
      l.push({ id: id, name: name, color: color });
      this.save(l);
      return id;
    },
    update: function (id, name, color) {
      var l = this.list();
      l.forEach(function (p) { if (p.id === id) { p.name = name; p.color = color; } });
      this.save(l);
    },
    remove: function (id) {
      this.save(this.list().filter(function (p) { return p.id !== id; }));
      if (A.clearResumeProfile) A.clearResumeProfile(id);
      ['sahne_prefs_', 'sahne_progress_', 'sahne_fav_', 'sahne_trackmem_', 'velvo_external_subtitles_', 'velvo_auto_subtitles_', 'velvo_subtitle_checks_'].forEach(function (k) { try { localStorage.removeItem(k + id); } catch (e) { /* yoksay */ } });
    }
  };

  // Profillerden önceki sürümün verilerini ilk profile taşı
  (function migrate() {
    if (A.store.get('sahne_profiles', null)) return;
    A.store.set('sahne_profiles', [{ id: 'p1', name: 'Profil 1', color: 0 }]);
    ['sahne_prefs', 'sahne_progress', 'sahne_fav'].forEach(function (k) {
      try {
        var v = localStorage.getItem(k);
        if (v != null) { localStorage.setItem(k + '_p1', v); localStorage.removeItem(k); }
      } catch (e) { /* yoksay */ }
    });
    A.store.set('sahne_active', 'p1');
  }());

  // Profile özel anahtar: 'sahne_fav' -> 'sahne_fav_p1'
  A.pk = function (base) { return base + '_' + A.profileId; };

  // TV'nin dili (ör. 'tr', 'de'); ses ve altyazı tercihinin varsayılanı
  A.homeLang = String(navigator.language || 'en').toLowerCase().split('-')[0] || 'en';
  var PREF_DEFAULTS = { uiLang: 'auto', audio: A.homeLang, sub: A.homeLang, autoEnglishSubtitles: true, subOffWithTrAudio: true, subSize: 2, subColor: 2, subBg: 'none', subPos: 0 };
  A.useProfile = function (id) {
    if (!A.profiles.get(id)) id = (A.profiles.list()[0] || {}).id;
    if (id !== A.profileId && A.forgetScans) A.forgetScans();
    A.profileId = id;
    A.store.set('sahne_active', id);
    A.prefs = A.extend({}, PREF_DEFAULTS, A.store.get(A.pk('sahne_prefs'), {}));
    if (A.applyLang) A.applyLang();
  };
  A.savePrefs = function () { A.store.set(A.pk('sahne_prefs'), A.prefs); };
  A.useProfile(A.store.get('sahne_active', 'p1'));

  // İzleme ilerlemesi: 'm<id>' film, 'e<id>' bölüm, 's<id>' dizinin son izlenen bölümü
  A.progress = {
    all: function () { return A.store.get(A.pk('sahne_progress'), {}); },
    get: function (key) { return this.all()[key] || null; },
    put: function (key, val) {
      var all = this.all();
      if (val) all[key] = A.extend({}, all[key], val, { updated: Date.now() });
      else delete all[key];
      // en eski kayıtları buda
      var keys = Object.keys(all);
      if (keys.length > 400) {
        keys.sort(function (a, b) { return all[a].updated - all[b].updated; });
        keys.slice(0, keys.length - 400).forEach(function (k) { delete all[k]; });
      }
      A.store.set(A.pk('sahne_progress'), all);
    },
    hideFromContinue: function (key) {
      var all = this.all();
      if (!all[key] || !/^[ms]/.test(key)) return false;
      all[key].hidden = true;
      A.store.set(A.pk('sahne_progress'), all);
      var saved = this.get(key);
      return !!(saved && saved.hidden);
    },
    continueList: function () {
      var all = this.all(), out = [];
      Object.keys(all).forEach(function (k) {
        var v = all[k];
        if (k.charAt(0) === 'm' && !v.hidden && v.dur && v.t / v.dur < 0.95 && v.t > 30) out.push(A.extend({ key: k }, v));
        if (k.charAt(0) === 's' && !v.hidden) out.push(A.extend({ key: k }, v));
      });
      out.sort(function (a, b) { return b.updated - a.updated; });
      return out.slice(0, 20);
    }
  };

  A.fav = {
    list: function () { return A.store.get(A.pk('sahne_fav'), []); },
    has: function (type, id) { return this.list().some(function (f) { return f.type === type && String(f.id) === String(id); }); },
    // Listeye ekler ya da çıkarır; eklendiyse true döner
    toggle: function (item) {
      var l = this.list(), idx = -1;
      for (var i = 0; i < l.length; i++) if (l[i].type === item.type && String(l[i].id) === String(item.id)) idx = i;
      if (idx >= 0) l.splice(idx, 1);
      else {
        var saved = { type: item.type, id: item.id, title: item.title, poster: item.poster, year: item.year, rating: item.rating, badges: item.badges || [] };
        var evidence = A.externalSubtitle && A.externalSubtitle.favoriteEvidence && A.externalSubtitle.favoriteEvidence(item);
        if (evidence) saved.subtitleFavorite = evidence;
        l.unshift(saved);
      }
      A.store.set(A.pk('sahne_fav'), l);
      return idx < 0;
    }
  };

  A.avatar = function (p, size) {
    p = p || { name: '?', color: 0 };
    var col = A.PROFILE_COLORS[p.color % A.PROFILE_COLORS.length];
    var ch = String(p.name || '?').charAt(0), letter = ch === 'i' ? 'İ' : ch === 'ı' ? 'I' : ch.toUpperCase();
    return '<span class="av" style="width:' + size + 'px; height:' + size + 'px; line-height:' + size + 'px; font-size:' + Math.round(size * 0.45) + 'px; background:' + col + '">' + A.esc(letter) + '</span>';
  };

  // ---------------------------------------------------------------- Xtream API

  A.creds = A.store.get('iptv_creds', null);
  var cache = {}, inflight = {}, cacheEpoch = 0;
  // IDs whose Details arrived since discovery last read them, per type.
  var detailsDirty = {movie: Object.create(null), series: Object.create(null)};

  // The parts of a Details reply that carry record metadata: movie info
  // and movie_data, series info. Only objects count.
  function detailsParts(type, data) {
    return (data ? type === 'movie' ? [data.info, data.movie_data] : [data.info] : []).filter(function (part) {
      return part && typeof part === 'object' && !Array.isArray(part);
    });
  }
  A.mediaDetailsParts = detailsParts;

  function noteDetails(params, data) {
    var type = params.action === 'get_vod_info' ? 'movie' : params.action === 'get_series_info' ? 'series' : '';
    var id = type === 'movie' ? params.vod_id : params.series_id;
    if (type && id != null && detailsParts(type, data).length) detailsDirty[type][String(id)] = true;
  }

  // ---------------------------------------------------------------- M3U listesi
  // Liste bir kez indirilip ayrıştırılır; yanıtlar Xtream API biçiminde üretilir, böylece
  // ekranlar iki kaynağı ayırt etmeden çalışır. Kimlik: { type: 'm3u', url: '...' }

  var M3U = { data: null, waiting: null };
  var EP_RE = /^(.*?)[\s\-–:._|]*S(\d{1,2})\s*[.\-_]?\s*E(\d{1,3})(?![0-9])[\s\-–:._|]*(.*)$/i;

  function parseAttrs(s) {
    var o = {}, re = /([\w-]+)="([^"]*)"/g, m;
    while ((m = re.exec(s))) o[m[1].toLowerCase()] = m[2];
    return o;
  }

  function classify(name, url) {
    var u = url.split('?')[0].toLowerCase();
    var ext = (/\.([a-z0-9]{2,4})$/.exec(u) || [])[1] || '';
    var file = /^(mkv|mp4|avi|mov|m4v|wmv|webm)$/.test(ext);
    if (/\/series\//.test(u) || (file && EP_RE.test(name))) return { type: 'series', ext: ext };
    if (/\/movie\//.test(u) || file) return { type: 'movie', ext: ext };
    return { type: 'live', ext: ext };
  }

  function parseM3U(text) {
    var lines = text.split(/\r?\n/), out = [], cur = null;
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i].trim();
      if (!l) continue;
      if (l.indexOf('#EXTINF') === 0) {
        // adı ayıran virgül: tırnak içindeki virgüller (group-title="A, B") sayılmaz
        var inQ = false, idx = -1;
        for (var k = 0; k < l.length; k++) {
          var ch = l.charAt(k);
          if (ch === '"') inQ = !inQ;
          else if (ch === ',' && !inQ) { idx = k; break; }
        }
        var attrs = parseAttrs(idx >= 0 ? l.slice(0, idx) : l);
        // tvg-backdrop ve tvg-plot standart dışı, isteğe bağlı Velvo alanları (yatay görsel ve özet)
        cur = { name: (idx >= 0 ? l.slice(idx + 1).trim() : '') || attrs['tvg-name'] || '', logo: attrs['tvg-logo'] || '', group: attrs['group-title'] || '',
          backdrop: attrs['tvg-backdrop'] || '', plot: attrs['tvg-plot'] || '', genre: attrs['tvg-genre'] || '' };
      } else if (l.indexOf('#EXTGRP:') === 0) {
        if (cur && !cur.group) cur.group = l.slice(8).trim();
      } else if (l.charAt(0) !== '#') {
        var e = cur || { name: decodeURIComponent(l.split('?')[0].split('/').pop() || l), logo: '', group: '', backdrop: '', plot: '' };
        var c = classify(e.name, l);
        e.url = l;
        e.type = c.type;
        e.ext = c.ext;
        e.id = out.length;
        out.push(e);
        cur = null;
      }
    }
    return out;
  }

  // Ayrıştırılmış listeden Xtream biçimli kategori/öğe listeleri kur
  function buildM3U(entries) {
    var D = { byId: {}, cats: { live: [], movie: [], series: [] }, live: [], movie: [], series: [], seriesInfo: {}, count: entries.length };
    var catIds = { live: {}, movie: {}, series: {} }, seriesByKey = {};
    function catOf(type, group) {
      var g = group || 'Diğer';
      if (catIds[type][g] == null) {
        catIds[type][g] = type.charAt(0) + D.cats[type].length;
        D.cats[type].push({ category_id: catIds[type][g], category_name: g });
      }
      return catIds[type][g];
    }
    entries.forEach(function (e) {
      D.byId[e.id] = e;
      var cat = catOf(e.type, e.group), order = entries.length - e.id; // liste sırası korunsun
      if (e.type === 'live') {
        D.live.push({ stream_id: e.id, name: e.name, stream_icon: e.logo, category_id: cat });
      } else if (e.type === 'movie') {
        D.movie.push({ stream_id: e.id, name: e.name, stream_icon: e.logo, category_id: cat, container_extension: e.ext, added: order,
          backdrop_path: e.backdrop ? [e.backdrop] : [], plot: e.plot, genre: e.genre });
      } else {
        var m = EP_RE.exec(e.name) || [e.name, e.name, '1', String(e.id), ''];
        var sname = (m[1] || e.name).trim(), season = +m[2], num = +m[3];
        var key = 's' + A.norm(sname + '|' + cat).replace(/[^a-z0-9]+/g, '-');
        if (!seriesByKey[key]) {
          seriesByKey[key] = { series_id: key, name: sname, cover: e.logo, category_id: cat, last_modified: order, backdrop_path: e.backdrop ? [e.backdrop] : [], plot: e.plot, genre: e.genre };
          D.series.push(seriesByKey[key]);
          D.seriesInfo[key] = { info: { name: sname, cover: e.logo, backdrop_path: e.backdrop ? [e.backdrop] : [], plot: e.plot, genre: e.genre }, episodes: {} };
        }
        var eps = D.seriesInfo[key].episodes;
        (eps[season] = eps[season] || []).push({ id: e.id, episode_num: num, title: 'S' + season + 'E' + num + ' - ' + (m[4] || 'Bölüm ' + num), container_extension: e.ext, info: {} });
      }
    });
    return D;
  }

  function loadM3U(cb) {
    if (M3U.data) { cb(null, M3U.data); return; }
    if (M3U.waiting) { M3U.waiting.push(cb); return; }
    M3U.waiting = [cb];
    var url = A.creds.url, xhr = new XMLHttpRequest(), state = M3U, account = A.creds;
    function done(err, data) {
      var w = state.waiting;
      if (!w) return;
      state.waiting = null;
      if (state !== M3U || account !== A.creds) { err = 'Hesap değişti'; data = null; }
      if (!err) state.data = data;
      w.forEach(function (f) { f(err, data); });
    }
    xhr.open('GET', url, true);
    xhr.timeout = 120000;
    xhr.onload = function () {
      if (state !== M3U || account !== A.creds) { done('Hesap değişti'); return; }
      if ((xhr.status < 200 || xhr.status >= 300) && xhr.status !== 0) { done('HTTP ' + xhr.status); return; }
      var text = xhr.responseText || '';
      if (text.indexOf('#EXT') < 0 && !/^https?:\/\//m.test(text)) { done('Bu adres bir M3U listesi değil'); return; }
      var entries = parseM3U(text);
      A.log('m3u: ' + entries.length + ' kayıt');
      done(null, buildM3U(entries));
    };
    xhr.onerror = function () { done('Bağlantı hatası'); };
    xhr.ontimeout = function () { done('Zaman aşımı'); };
    xhr.send();
  }

  function m3uApi(params, cb) {
    loadM3U(function (err, D) {
      if (err) { cb(err); return; }
      var c = params.category_id;
      var byCat = function (list) { return c == null ? list : list.filter(function (x) { return String(x.category_id) === String(c); }); };
      var e;
      switch (params.action) {
        case undefined: cb(null, { user_info: { auth: D.count ? 1 : 0, status: 'Active' } }); return;
        case 'get_live_categories': cb(null, D.cats.live); return;
        case 'get_vod_categories': cb(null, D.cats.movie); return;
        case 'get_series_categories': cb(null, D.cats.series); return;
        case 'get_live_streams': cb(null, byCat(D.live)); return;
        case 'get_vod_streams': cb(null, byCat(D.movie)); return;
        case 'get_series': cb(null, byCat(D.series)); return;
        case 'get_vod_info':
          e = D.byId[params.vod_id];
          cb(e ? null : 'Bulunamadı', e && { info: { name: e.name, cover_big: e.logo, backdrop_path: e.backdrop ? [e.backdrop] : [], plot: e.plot, genre: e.genre }, movie_data: { stream_id: e.id, name: e.name, container_extension: e.ext, category_id: D.movie.filter(function (x) { return x.stream_id === e.id; })[0].category_id } });
          return;
        case 'get_series_info': cb(D.seriesInfo[params.series_id] ? null : 'Bulunamadı', D.seriesInfo[params.series_id]); return;
        default: cb('Desteklenmeyen işlem');
      }
    });
  }
  A.isM3U = function () { return !!(A.creds && A.creds.type === 'm3u'); };

  A.api = function (params, cb) {
    if (A.isM3U()) { m3uApi(params, cb); return; }
    var q = 'username=' + encodeURIComponent(A.creds.user) + '&password=' + encodeURIComponent(A.creds.pass);
    var key = '';
    for (var k in params) {
      if (params.hasOwnProperty(k)) {
        q += '&' + k + '=' + encodeURIComponent(params[k]);
        key += k + '=' + params[k] + ';';
      }
    }
    if (key && cache[key]) { cb(null, cache[key]); return; }
    if (key && inflight[key]) { inflight[key].push(cb); return; }
    var waiters = [cb], epoch = cacheEpoch, account = A.creds, finished = false;
    if (key) inflight[key] = waiters;
    var xhr = new XMLHttpRequest();
    var done = function (err, data) {
      if (finished) return;
      finished = true;
      if (key && inflight[key] === waiters) delete inflight[key];
      if (epoch !== cacheEpoch || account !== A.creds) { err = 'Hesap değişti'; data = null; }
      if (!err && key) { cache[key] = data; noteDetails(params, data); }
      waiters.forEach(function (f) { f(err, data); });
    };
    xhr.open('GET', A.creds.base + '/player_api.php?' + q, true);
    xhr.timeout = 60000;
    xhr.onload = function () {
      if (epoch !== cacheEpoch || account !== A.creds) { done('Hesap değişti'); return; }
      if (xhr.status < 200 || xhr.status >= 300) { done('HTTP ' + xhr.status); return; }
      var data;
      try { data = JSON.parse(xhr.responseText); } catch (e) { done('Sunucu yanıtı okunamadı'); return; }
      done(null, data);
    };
    xhr.onerror = function () { done('Bağlantı hatası'); };
    xhr.ontimeout = function () { done('Zaman aşımı'); };
    xhr.send();
  };
  // Hesap değişince tüm sağlayıcı verisini unut
  A.clearCache = function () {
    cacheEpoch++;
    cache = {}; inflight = {}; M3U = {data:null, waiting:null}; A.cats = { movie: null, series: null, live: null };
    detailsDirty = {movie: Object.create(null), series: Object.create(null)};
    if (A.discovery) A.discovery.clear();
    if (A.clearSearchIndex) A.clearSearchIndex();
  };
  A.dropCache = function (action, fullOnly) {
    if (fullOnly) { delete cache['action=' + action + ';']; return; }
    for (var k in cache) if (cache.hasOwnProperty(k) && k.indexOf('action=' + action) === 0) delete cache[k];
  };

  A.streamUrl = function (kind, id, ext) {
    if (A.isM3U()) { var e = M3U.data && M3U.data.byId[id]; return e ? e.url : ''; }
    return A.creds.base + '/' + kind + '/' + encodeURIComponent(A.creds.user) + '/' +
      encodeURIComponent(A.creds.pass) + '/' + id + '.' + (ext || 'mp4');
  };

  // Kategoriler (bir kez yüklenir)
  A.cats = { movie: null, series: null, live: null };
  A.loadCats = function (type, cb) {
    if (A.cats[type]) { cb(null, A.cats[type]); return; }
    var action = { movie: 'get_vod_categories', series: 'get_series_categories', live: 'get_live_categories' }[type];
    A.api({ action: action }, function (err, list) {
      if (err) { cb(err); return; }
      A.cats[type] = (list || []).map(function (c) { return { id: c.category_id, name: A.catName(c.category_name) }; });
      cb(null, A.cats[type]);
    });
  };

  // Ham listeleri ortak öğe biçimine çevir
  // Every valid year a record states, in the order itemYear trusts them:
  // the title, the year field, release dates and a formatted title suffix.
  function yearSources(cleaned, raw) {
    var suffix = /\s+[-–—]\s*((?:18|19|20|21)\d\d)$/.exec(cleaned.title);
    return [cleaned.year, raw.year, raw.release_date, raw.releasedate, raw.releaseDate, suffix && suffix[1]].map(function (value) {
      var match = /^(?:18|19|20|21)\d\d(?=$|[-/])/.exec(String(value || '').trim());
      return match ? match[0] : '';
    }).filter(Boolean);
  }

  function itemYear(cleaned, raw) {
    return yearSources(cleaned, raw)[0] || '';
  }

  // True when a record names two different years anywhere itemYear looks,
  // or twice in its title. Only matching of copies reads this; the displayed
  // year and ranking keep using itemYear.
  function itemYearConflict(cleaned, raw) {
    if (cleaned.yearConflict) return true;
    var years = yearSources(cleaned, raw);
    return years.some(function (value) { return value !== years[0]; });
  }
  A.itemYearConflict = itemYearConflict;
  A.itemYears = yearSources;

  // True when a series listing has an explicit season or episode field, so
  // it names one part of a show rather than the show. Runtime fields such
  // as episode_run_time and the list position num are not such fields.
  function seriesPartFields(raw) {
    return ['season', 'season_number', 'season_num', 'season_no', 'season_id', 'seasonNumber', 'seasonNum', 'seasonNo', 'seasonId',
      'episode', 'episode_num', 'episode_number', 'episode_no', 'episode_id', 'episodeNum', 'episodeNumber', 'episodeNo',
      'episodeId', 'ep_num', 'epNum'].some(function (key) {
      var value = raw[key];
      return typeof value === 'number' ? isFinite(value) :
        typeof value === 'string' && /^\s*(?:(?:s|season|e|ep|episode)[\s._-]?)?\d+\s*$/i.test(value);
    });
  }

  // A valid IMDb title ID, normalized from an ID or a title URL. Zero,
  // placeholder IDs such as tt0000000 and malformed values give ''.
  function imdbKey(value) {
    var match = /^(?:https?:\/\/(?:www\.|m\.)?imdb\.com\/title\/)?(tt\d{7,12})\/?(?:[?#][^\s]*)?$/i.exec(String(value == null ? '' : value).trim());
    return match && !/^tt0+$/i.test(match[1]) ? match[1].toLowerCase() : '';
  }
  A.imdbKey = imdbKey;

  // Version evidence from every IMDb field of one record, read with
  // imdbKey: every valid ID (ids), the first in field order (id), and
  // whether another field states a different one. Placeholders and malformed values are
  // ignored. Only version grouping and chosen-copy recovery read this; the
  // item's imdbId keeps its usual source.
  function itemImdbEvidence(raw) {
    var ids = [];
    [raw.imdb_id, raw.imdb, raw.imdbId, raw.imdbID].forEach(function (value) {
      var id = imdbKey(value);
      if (id && ids.indexOf(id) < 0) ids.push(id);
    });
    return {id:ids[0] || '', conflict:ids.length > 1, ids:ids};
  }
  A.imdbEvidence = itemImdbEvidence;

  // Grouping-only fields: the first valid IMDb ID as versionImdb, and
  // imdbConflict when the record names two.
  function addImdbEvidence(item, raw) {
    var evidence = itemImdbEvidence(raw);
    if (evidence.id) item.versionImdb = evidence.id;
    if (evidence.conflict) item.imdbConflict = true;
  }

  function itemReleaseDate(raw) {
    return [raw.release_date, raw.releasedate, raw.releaseDate].map(function (value) {
      var match = /^((?:18|19|20|21)\d\d)[-/](\d{1,2})[-/](\d{1,2})(?:$|[T ])/.exec(String(value || '').trim());
      if (!match || +match[2] < 1 || +match[2] > 12 || +match[3] < 1 || +match[3] > 31) return '';
      return match[1] + '-' + ('0' + match[2]).slice(-2) + '-' + ('0' + match[3]).slice(-2);
    }).filter(Boolean)[0] || '';
  }

  // Genre names as text from the fields providers use: a string, a list,
  // or objects naming the genre by name, title or genre, as in
  // [{id: 878, name: 'Science Fiction'}]. Numeric IDs alone name nothing.
  function genreText(raw) {
    var genres = raw.genres, name = raw.genre_name, list = raw.genre_names;
    if (genres == null && name == null && list == null && raw.genreName == null && raw.genreNames == null) {
      return typeof raw.genre === 'string' ? raw.genre.trim() : raw.genre == null ? '' : genreTextAll(raw);
    }
    return genreTextAll(raw);
  }
  function genreTextAll(raw) {
    var names = [];
    function collect(value, depth) {
      if (typeof value === 'string' && value.trim()) names.push(value.trim());
      else if (Array.isArray(value) && depth < 2) value.forEach(function (entry) { collect(entry, depth + 1); });
      else if (value && typeof value === 'object' && depth < 2) collect(value.name || value.title || value.genre, depth + 1);
    }
    [raw.genre, raw.genres, raw.genre_name, raw.genre_names, raw.genreName, raw.genreNames].forEach(function (value) { collect(value, 0); });
    return names.join(' / ');
  }

  function detailsPrefix(type) {
    return type === 'movie' ? 'action=get_vod_info;vod_id=' : 'action=get_series_info;series_id=';
  }

  // Details already in this session's cache, or null. Never requests them.
  // Details already in this session's cache with any usable part (see
  // detailsParts), or series Details with an episode list, else null.
  A.cachedMediaDetails = function (type, id) {
    if (id == null || (type !== 'movie' && type !== 'series')) return null;
    var data = cache[detailsPrefix(type) + id + ';'];
    var episodes = type === 'series' && data && data.episodes && typeof data.episodes === 'object';
    return detailsParts(type, data).length || episodes ? data : null;
  };

  // Genre evidence from cached Details: [{id, genre, categories}]. all
  // reads every cached Details of the type, otherwise only those that
  // arrived since the last call. Either way the arrivals are marked read.
  // categories are the provider categories Details name for the record.
  // Movie Details may name genres and categories in info, movie_data or
  // both; every distinct one counts.
  A.mediaDetailsEvidence = function (type, all) {
    if (type !== 'movie' && type !== 'series') return [];
    var prefix = detailsPrefix(type), dirty = detailsDirty[type], out = [];
    detailsDirty[type] = Object.create(null);
    var ids = all ? Object.keys(cache).filter(function (key) {
      return key.indexOf(prefix) === 0 && key.charAt(key.length - 1) === ';';
    }).map(function (key) { return key.slice(prefix.length, -1); }) : Object.keys(dirty);
    ids.forEach(function (id) {
      var parts = detailsParts(type, cache[prefix + id + ';']);
      if (!parts.length) return;
      var genres = [], categories = [];
      parts.forEach(function (part) {
        var text = genreText(part);
        if (text && genres.indexOf(text) < 0) genres.push(text);
        categoryIds(part).forEach(function (category) {
          if (categories.indexOf(String(category)) < 0) categories.push(String(category));
        });
      });
      out.push({id: id, genre: genres.join(' / '), categories: categories});
    });
    return out;
  };

  function firstBackdrop(raw) {
    var paths = Array.isArray(raw.backdrop_path) ? raw.backdrop_path : [raw.backdrop_path];
    return paths.concat([raw.backdrop]).filter(function (value) { return typeof value === 'string' && value.trim(); })[0] || '';
  }

  function categoryIds(raw) {
    var ids = Array.isArray(raw.category_id) ? raw.category_id.slice() : [raw.category_id];
    var more = raw.category_ids;
    if (typeof more === 'string') more = more.split(',');
    if (Array.isArray(more)) ids = ids.concat(more);
    // String IDs are trimmed, so '1, 2' names category '2'; numeric IDs
    // stay as they are.
    var seen = Object.create(null);
    return ids.map(function (id) { return typeof id === 'string' ? id.trim() : id; }).filter(function (id) {
      if (id == null || (typeof id !== 'string' && typeof id !== 'number') || id === '' || seen[String(id)]) return false;
      seen[String(id)] = true;
      return true;
    });
  }

  // Resolutions or qualities a listing, Details or episode record itself
  // states, for version labels: frame sizes such as 1920x1080, line counts
  // such as 1080 in a resolution field, or whole values naming 2160p, 1080p,
  // 1080i, 720p, 576p, 480p, 360p, 4K, UHD, FHD, HD or SD. With frame, a
  // probed video object's width and height count too, the height as 0 when
  // absent; a stated zero is invalid. The record then describes one file,
  // so its file name counts as well (see fileQualities). Every distinct valid value is kept,
  // comma separated, so version labels can tell when they disagree.
  // Anything else gives ''.
  var QUALITY_NAMES = {'4k': '4K', uhd: '4K', 'ultra hd': '4K', '4k uhd': '4K', 'uhd 4k': '4K', '2160p': '4K', fhd: '1080p', fullhd: '1080p',
    'full hd': '1080p', '1080p': '1080p', '1080i': '1080i', '720p': '720p', hd: 'HD', sd: 'SD', '576p': 'SD', '576i': 'SD',
    '480p': 'SD', '480i': 'SD', '360p': 'SD', '360i': 'SD'};
  function frameSize(width, height) {
    function side(value) { return typeof value === 'number' || typeof value === 'string' ? String(value).trim() : value == null ? '' : 'x'; }
    width = side(width);
    height = side(height);
    if (!/^\d{3,5}$/.test(width) || +width < 160 || +width > 16384 || height && (!/^\d{2,5}$/.test(height) || +height < 90 || +height > 16384)) return '';
    return +width + 'x' + +height;
  }
  // Qualities a file name or label states with technical release tokens:
  // line counts with their scan, frame sizes and 4K (not in "4K remaster").
  // A token counts only after a title word, and only right after a year,
  // episode number or another technical token, right before one, or last, so
  // title words such as "The 1080p Affair" do not. Tokens next to each other
  // count together, so "1080p.720p" gives both and conflicts. A label made of
  // nothing but technical tokens, such as "1080p WEB-DL" or "4K HDR", needs
  // no title; UHD there is 4K unless it names a UHD Blu-ray source.
  // Directories never count and addresses are not read. Only the canonical
  // names found are returned.
  var RELEASE_TOKEN = new RegExp('^(?:blu|ray|bluray|bdrip|brrip|bdremux|remux|web|dl|webdl|webrip|hdtv|dvdrip|uhd|hdr|hdr10|hdr10plus|dovi|dv|sdr|' +
    'x26[45]|h26[45]|hevc|avc|av1|vp9|xvid|divx|(?:8|10|12)bit|aac|ac3|eac3|ddp|dts|truehd|flac|s\\d{1,2}e\\d{1,4})$');
  var QUALITY_TOKEN = /^(?:(?:2160|1080|720|576|480|360)p|(?:1080|576|480)i|4k)$/;
  function fileQualities(value, file) {
    if (typeof value !== 'string' || value.length > 300 || /:\/\/|^\/\/|[?=#]|%[0-9a-f]{2}/i.test(value) || !file && /[\\\/]/.test(value)) return [];
    var tokens = value.split(/[\\\/]/).pop().replace(/\.(?:mp4|mkv|m4v|mov|avi|wmv|webm|mpg|mpeg|ts)$/i, '').toLowerCase().replace(/×/g, 'x')
      .split(/[^a-z0-9\u0080-\uffff]+/).filter(Boolean);
    var named = tokens.map(function (token, i) {
      var size = /^(\d{3,5})x(\d{3,5})$/.exec(token);
      if (size) return frameSize(size[1], size[2]);
      return QUALITY_TOKEN.test(token) && !(token === '4k' && /^(?:remaster|restor|scan|transfer)/.test(tokens[i + 1] || '')) ? QUALITY_NAMES[token] : '';
    });
    if (!file && tokens.every(function (token, i) { return named[i] || RELEASE_TOKEN.test(token); })) {
      return named.map(function (quality, i) { return tokens[i] === 'uhd' && !/^blu/.test(tokens[i + 1] || '') ? '4K' : quality; });
    }
    return named.map(function (quality, i) {
      if (!quality) return '';
      var first = i, last = i;
      while (named[first - 1]) first--;
      while (named[last + 1]) last++;
      if (!last) return '';
      var before = tokens[first - 1], after = tokens[last + 1];
      return !after || RELEASE_TOKEN.test(after) || RELEASE_TOKEN.test(before) || first > 1 && /^(?:19|20)\d\d$/.test(before) ? quality : '';
    });
  }
  function itemResolution(raw, frame) {
    var video = frame && raw.video && typeof raw.video === 'object' && !Array.isArray(raw.video) ? raw.video : null;
    if (!video && raw.resolution == null && raw.video_resolution == null && raw.quality == null && raw.video_quality == null &&
        raw.label == null && (!frame || raw.filename == null && raw.file_name == null)) return '';
    var values = [raw.resolution, raw.video_resolution, raw.quality, raw.video_quality], found = [];
    function add(result) { if (result && found.indexOf(result) < 0) found.push(result); }
    for (var i = 0; i < values.length; i++) {
      if (typeof values[i] !== 'string' && typeof values[i] !== 'number') continue;
      var text = String(values[i]).trim().toLowerCase(), size = /^(\d{3,5})\s*[x×]\s*(\d{3,5})$/.exec(text);
      if (size) add(frameSize(size[1], size[2]));
      else if (i < 2 && /^(?:2160|1080|720|576|480)$/.test(text)) add(text);
      else if (Object.prototype.hasOwnProperty.call(QUALITY_NAMES, text)) add(QUALITY_NAMES[text]);
    }
    var label = typeof raw.label === 'string' ? raw.label.trim().toLowerCase() : '';
    if (Object.prototype.hasOwnProperty.call(QUALITY_NAMES, label)) add(QUALITY_NAMES[label]);
    else if (label) fileQualities(raw.label).forEach(add);
    if (frame) fileQualities(raw.filename, true).concat(fileQualities(raw.file_name, true)).forEach(add);
    if (video) add(frameSize(video.width, video.height));
    return found.join(',');
  }
  A.qualityEvidence = itemResolution;

  function itemRating(cleaned, raw) {
    var titleRating = +cleaned.rating, providerRating = +raw.rating, rating = '', playlistRating = 0;
    if (titleRating > 0 && titleRating <= 10) {
      rating = cleaned.rating;
      playlistRating = titleRating;
    } else if (providerRating > 0 && providerRating <= 10) {
      rating = providerRating.toFixed(1);
      playlistRating = providerRating;
    }
    return {rating:rating, playlistRating:playlistRating};
  }

  A.toItem = {
    movie: function (m) {
      var c = A.clean(m.name), scores = itemRating(c, m), cats = categoryIds(m);
      var item = { type: 'movie', id: m.stream_id, title: c.title, year: itemYear(c, m), releaseDate: itemReleaseDate(m),
        imdbId: m.imdb_id || m.imdb, rating: scores.rating, playlistRating: scores.playlistRating,
        badges: c.badges, rank: c.rank, poster: m.stream_icon || m.cover, backdrop: firstBackdrop(m), plot: m.plot || m.description || '',
        genre: genreText(m), ext: m.container_extension, added: +m.added || 0, cat: cats[0], categoryIds: cats };
      // The displayed year keeps its usual source. Version grouping alone
      // reads this flag and keeps a record with contradictory years apart.
      if (itemYearConflict(c, m)) item.yearConflict = true;
      addImdbEvidence(item, m);
      var resolution = itemResolution(m, true), audio = A.audioLanguages && A.audioLanguages(m);
      if (resolution) item.resolution = resolution;
      if (audio) item.audioNames = audio;
      return item;
    },
    series: function (s) {
      var c = A.clean(s.name), scores = itemRating(c, s), cats = categoryIds(s);
      var item = { type: 'series', id: s.series_id, title: c.title, year: itemYear(c, s), releaseDate: itemReleaseDate(s),
        imdbId: s.imdb_id || s.imdb, rating: scores.rating, playlistRating: scores.playlistRating, badges: c.badges, poster: s.cover,
        backdrop: firstBackdrop(s), plot: s.plot || s.description || '', genre: genreText(s), added: +s.last_modified || +s.added || 0, cat: cats[0], categoryIds: cats };
      // Version grouping alone reads these flags: contradictory years, and a
      // listing that states its own season or episode number.
      if (itemYearConflict(c, s)) item.yearConflict = true;
      addImdbEvidence(item, s);
      var resolution = itemResolution(s);
      if (resolution) item.resolution = resolution;
      if (seriesPartFields(s)) item.seriesPart = true;
      return item;
    },
    live: function (ch) {
      return { type: 'live', id: ch.stream_id, title: String(ch.name || '').replace(/^[A-Z]{2}:\s*/, ''), poster: ch.stream_icon, cat: ch.category_id };
    }
  };

  function clock() {
    return window.performance && typeof window.performance.now === 'function' ? window.performance.now() : Date.now();
  }

  // The third callback argument times the provider fetch, including its
  // parse or a cached reply, and the conversion separately in milliseconds.
  A.loadList = function (type, catId, cb) {
    var action = { movie: 'get_vod_streams', series: 'get_series', live: 'get_live_streams' }[type];
    var params = { action: action }, started = clock();
    if (catId != null) params.category_id = catId;
    A.api(params, function (err, list) {
      if (err) { cb(err); return; }
      var fetched = clock(), items = (list || []).map(A.toItem[type]);
      cb(null, items, { fetchMs: fetched - started, mapMs: clock() - fetched });
    });
  };

  // ---------------------------------------------------------------- webOS sistem servisi

  var bridges = [];
  // Sistem servisi çağrısı. LG'nin belgelenmiş yolu webOSTV.js'teki webOS.service.request;
  // kütüphane yoksa (geliştirme ortamı) doğrudan PalmServiceBridge kullanılır.
  A.luna = function (uri, params, cb) {
    var method = uri.split('/').pop(), service = uri.slice(0, uri.length - method.length - 1);
    var knownMethods = ['launch', 'setSubtitleEnable', 'selectTrack', 'setSubtitleFontSize', 'setSubtitleColor', 'setSubtitlePosition'];
    var logMethod = knownMethods.indexOf(method) >= 0 ? method : 'service';
    function result(r) {
      A.log('luna ' + logMethod + ' -> ' + (r && r.returnValue ? 'tamam' : 'hata'));
      if (cb) cb(r && r.returnValue ? null : ((r && r.errorText) || 'hata'), r || {});
    }
    if (window.webOS && webOS.service && webOS.service.request) {
      webOS.service.request(service, { method: method, parameters: params, onSuccess: result, onFailure: result });
      return;
    }
    if (typeof PalmServiceBridge === 'undefined') { if (cb) cb('Sistem servisi yok'); return; }
    var b = new PalmServiceBridge();
    bridges.push(b);
    b.onservicecallback = function (msg) {
      var i = bridges.indexOf(b);
      if (i >= 0) bridges.splice(i, 1);
      var r;
      try { r = JSON.parse(msg); } catch (e) { r = { returnValue: false, errorText: 'yanıt okunamadı' }; }
      A.log('luna ' + logMethod + ' -> ' + (r.returnValue ? 'tamam' : 'hata'));
      if (cb) cb(r.returnValue ? null : (r.errorText || 'hata'), r);
    };
    b.call(uri, JSON.stringify(params));
  };

  // ---------------------------------------------------------------- tembel görsel yükleme

  var lazyTimer = null;
  A.lazy = function () {
    clearTimeout(lazyTimer);
    lazyTimer = setTimeout(function () {
      A.$$('[data-bg]').forEach(function (e) {
        var r = e.getBoundingClientRect();
        if (r.right > -300 && r.left < 2220 && r.bottom > -300 && r.top < 1380) {
          e.style.backgroundImage = 'url("' + e.getAttribute('data-bg') + '")';
          e.removeAttribute('data-bg');
        }
      });
      if (A.loadVisibleMovieRatings) A.loadVisibleMovieRatings();
    }, 60);
  };

  // ---------------------------------------------------------------- odak motoru (uzamsal gezinme)

  var F = A.focus = { cur: null, modal: null };

  F.root = function () {
    if (F.modal) return F.modal;
    var s = A.router.top();
    return s ? s.el : document.body;
  };

  F.all = function () {
    var root = F.root(), list = A.$$('.fc', root);
    // sol menü ana ekranların parçası
    if (!F.modal && A.router.top() && A.router.top().rail) list = A.$$('.fc', A.$('#rail')).concat(list);
    return list.filter(function (e) { return e.offsetParent !== null; });
  };

  F.set = function (el, opts) {
    if (!el) return;
    opts = opts || {};
    if (F.cur && F.cur !== el) {
      if (A.parentWith(el, 'rail-zone') && !A.parentWith(F.cur, 'rail-zone')) {
        F.beforeRail = F.cur;
      }
      F.cur.classList.remove('focus');
      if (F.cur.onblurx) F.cur.onblurx();
    }
    F.cur = el;
    el.classList.add('focus');
    var inRail = !!A.parentWith(el, 'rail-zone');
    A.$('#rail').classList.toggle('open', inRail);
    if (!opts.noScroll) F.reveal(el);
    if (el.onfocusx) el.onfocusx();
    A.lazy();
  };

  F.first = function () {
    var list = F.all();
    var pref = A.$$('[data-autofocus]', F.root()).filter(function (e) { return e.offsetParent !== null; })[0];
    F.set(pref || list.filter(function (e) { return !A.parentWith(e, 'rail-zone'); })[0] || list[0]);
  };

  F.byKey = function (key) {
    if (!key) return null;
    return F.all().filter(function (e) { return e.getAttribute('data-key') === key; })[0] || null;
  };

  F.move = function (dir) {
    var cur = F.cur;
    if (!cur || cur.offsetParent === null || !F.root().contains(cur) && !A.parentWith(cur, 'rail-zone')) { F.first(); return; }
    if (cur.onnav && cur.onnav(dir) === true) return;
    // The expanded sidebar overlaps the first column. Its animated width
    // should have no bearing on which tile receives focus on return.
    if (A.parentWith(cur, 'rail-zone')) {
      if (dir === 'right') {
        var previous = F.beforeRail;
        if (previous && (!F.root().contains(previous) || !previous.offsetParent)) {
          previous = F.byKey(previous.getAttribute('data-key'));
        }
        if (previous) F.set(previous); else F.first();
      } else if (dir === 'up' || dir === 'down') {
        var sibling = dir === 'up' ? cur.previousElementSibling : cur.nextElementSibling;
        if (sibling && sibling.classList.contains('fc') && sibling.offsetParent) F.set(sibling);
      }
      return;
    }
    var top = A.router.top(), screen = top && A.screens[top.name];
    var catalogRail = screen && /^(movies|series)$/.test(screen.railKey) ? 'rail-' + screen.railKey : null;
    if (top && (top.name === 'home' || screen && screen.rowNavigation) && !F.modal) {
      var activeRail = top.name === 'home' ? 'rail-home' : catalogRail;
      // Follow the actual row order even when scrolling, when the hero
      // changes height, or when a category is still loading.
      if (dir === 'up' || dir === 'down') {
        var homeRows = A.$$('.rows .row', top.el);
        var currentRow = A.parentWith(cur, 'row');
        var index = currentRow ? homeRows.indexOf(currentRow) : -1;
        var targetRow = homeRows[index + (dir === 'down' ? 1 : -1)];
        if (targetRow) {
          var last = targetRow._last;
          F.set(last && targetRow.contains(last) && last.offsetParent ? last : A.$('.track > .fc', targetRow));
        } else if (index === 0 && dir === 'up') F.set(F.byKey('hero-dots') || F.byKey('hero-play') || F.byKey('hero-info') || F.byKey('hero-categories'));
        return;
      }
      if (cur.parentNode.classList.contains('track')) {
        var adjacent = dir === 'left' ? cur.previousElementSibling : cur.nextElementSibling;
        if (adjacent) F.set(adjacent);
        else if (dir === 'left') F.set(F.byKey(activeRail));
        return;
      }
      if (dir === 'left' && (cur.getAttribute('data-key') === 'hero-play' || top.name !== 'home' && A.parentWith(cur, 'discovery-actions'))) {
        F.set(F.byKey(activeRail));
        return;
      }
    }
    if (dir === 'left' && catalogRail && !F.modal && A.parentWith(cur, 'cats')) {
      F.set(F.byKey(catalogRail));
      return;
    }
    var r = cur.getBoundingClientRect();
    var cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
    var best = null, bestScore = Infinity;
    F.all().forEach(function (e) {
      if (e === cur) return;
      if (dir !== 'left' && A.parentWith(e, 'rail-zone')) return;
      var q = e.getBoundingClientRect();
      if (!q.width && !q.height) return;
      var ex = (q.left + q.right) / 2, ey = (q.top + q.bottom) / 2, primary, secondary;
      if (dir === 'right' || dir === 'left') {
        if (dir === 'right' ? q.left < r.right - 6 : q.right > r.left + 6) return;
        primary = dir === 'right' ? q.left - r.right : r.left - q.right;
        // aynı satırdakileri güçlü şekilde tercih et
        var overlap = Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top);
        secondary = overlap > 0 ? 0 : Math.abs(ey - cy);
        var score = Math.max(primary, 0) + secondary * 6;
      } else {
        if (dir === 'down' ? q.top < r.bottom - 6 : q.bottom > r.top + 6) return;
        primary = dir === 'down' ? q.top - r.bottom : r.top - q.bottom;
        secondary = Math.abs(ex - cx);
        // aynı "satır grubundaki" son odaklanan öğeye dön
        score = Math.max(primary, 0) * 1.4 + secondary;
      }
      if (score < bestScore) { bestScore = score; best = e; }
    });
    if (best) {
      if (dir === 'left' && catalogRail && !F.modal && A.parentWith(best, 'rail-zone')) best = F.byKey(catalogRail) || best;
      // satıra geri dönerken o satırda en son seçilen öğeye git
      var row = A.parentWith(best, 'mem');
      if ((dir === 'up' || dir === 'down') && row && row !== A.parentWith(cur, 'mem') && row._last && row.contains(row._last) && row._last.offsetParent) best = row._last;
      F.set(best);
    }
  };

  // Odaklanan öğeyi görünür yap: yatay (.hs > .track) ve dikey (.vs > .vtrack) kaydırma
  F.reveal = function (el) {
    var row = A.parentWith(el, 'mem');
    if (row) row._last = A.parentWith(el, 'lc') || el;
    var hs = A.parentWith(el, 'hs');
    if (hs) {
      var track = hs.firstElementChild, off = track._off || 0;
      // Continue Watching actions are hidden until their card has focus and
      // report an empty rectangle at that moment. Scroll by the card instead.
      var hr = hs.getBoundingClientRect(), er = (A.parentWith(el, 'lc') || el).getBoundingClientRect();
      var lpad = +(hs.getAttribute('data-lpad') || 0);
      // Measure from the track origin, even halfway through a transition.
      var dx = hr.left - track.getBoundingClientRect().left + off;
      if (er.right + dx > 1860) off -= er.right + dx - 1860;
      else if (er.left + dx < hr.left + lpad) off += hr.left + lpad - er.left - dx;
      if (off > 0) off = 0;
      track._off = off;
      track.style.transform = 'translateX(' + off + 'px)';
    }
    var vs = A.parentWith(el, 'vs');
    if (vs) {
      var vt = vs.firstElementChild, voff = vt._off || 0;
      var target = el.hasAttribute('data-top') ? null : (A.parentWith(el, 'row') || el);
      var vr = vs.getBoundingClientRect(), botPad = 40;
      if (!target) {
        // Show the top of the page, unless a tall header would push this
        // top-anchored control below the visible area.
        var below = el.getBoundingClientRect().bottom + vr.top - vt.getBoundingClientRect().top - (vr.bottom - botPad);
        voff = below > 0 ? -below : 0;
      } else {
        var tr = target.getBoundingClientRect();
        var topPad = +(vs.getAttribute('data-toppad') || 40);
        var dy = vr.top - vt.getBoundingClientRect().top + voff;
        if (tr.top + dy < vr.top + topPad) voff += vr.top + topPad - tr.top - dy;
        else if (tr.bottom + dy > vr.bottom - botPad) voff -= tr.bottom + dy - (vr.bottom - botPad);
        if (voff > 0) voff = 0;
      }
      vt._off = voff;
      vt.style.transform = 'translateY(' + voff + 'px)';
    }
  };

  // ---------------------------------------------------------------- yönlendirici

  var R = A.router = { stack: [] };
  A.screens = {};

  R.top = function () { return R.stack[R.stack.length - 1]; };

  function mount(entry, restore) {
    if (A.cancelTrackPreview) A.cancelTrackPreview();
    var host = A.$('#screens');
    host.innerHTML = '';
    var def = A.screens[entry.name];
    entry.rail = !!def.rail;
    entry.el = A.h('div', 'screen');
    host.appendChild(entry.el);
    A.$('#rail').classList.toggle('hidden', !entry.rail);
    A.$$('#rail .ri').forEach(function (r) { r.classList.toggle('on', r.getAttribute('data-go') === (def.railKey || entry.name)); });
    if (F.cur) F.cur.classList.remove('focus');
    F.cur = null;
    F.beforeRail = null;
    F.modal = null;
    entry.waitFocus = false;
    def.render(entry.el, entry.params || {}, entry, restore);
    // Asenkron içerik bekleyen ekranlar (waitFocus) odağı yükleme bitince kendileri verir
    if (!F.cur && !entry.waitFocus) A.restoreFocus(entry, restore);
    A.lazy();
  }

  // Geri dönüldüğünde önceki odaklı öğeye, yoksa ilk öğeye odaklan
  A.restoreFocus = function (entry, restore) {
    if (!A.alive(entry)) return;
    var again = restore !== false && F.byKey(entry.focusKey);
    if (again) F.set(again); else if (!F.cur || !F.cur.offsetParent) F.first();
  };

  R.go = function (name, params) {
    var top = R.top();
    if (top) {
      top.focusKey = F.cur && F.cur.getAttribute('data-key');
      if (A.screens[top.name].leave) A.screens[top.name].leave(top);
    }
    var entry = { name: name, params: params || {} };
    R.stack.push(entry);
    mount(entry, false);
  };

  // Ana menüden geçişlerde yığını sıfırla
  R.root = function (name, params) {
    var top = R.top();
    if (top && A.screens[top.name].leave) A.screens[top.name].leave(top);
    R.stack = [{ name: name, params: params || {} }];
    mount(R.stack[0], false);
  };

  R.back = function () {
    var top = R.top();
    if (top && A.screens[top.name].onBack && A.screens[top.name].onBack(top) === true) return;
    if (R.stack.length <= 1) {
      if (top && top.name !== 'home' && top.name !== 'login') { R.root('home'); return; }
      if (window.webOS && webOS.platformBack) webOS.platformBack(); else window.close();
      return;
    }
    if (A.screens[top.name].leave) A.screens[top.name].leave(top);
    R.stack.pop();
    mount(R.top(), true);
  };

  // Ekran hâlâ açık mı? (asenkron yüklemelerden sonra kontrol için)
  A.alive = function (entry) { return R.top() === entry; };

  // ---------------------------------------------------------------- kumanda

  var KEY = A.KEY = {
    LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, ENTER: 13, BACK: 461, ESC: 27, BACKSPACE: 8,
    PLAY: 415, PAUSE: 19, PLAYPAUSE: 10252, STOP: 413, FF: 417, RW: 412,
    RED: 403, GREEN: 404, YELLOW: 405, BLUE: 406, CH_UP: 33, CH_DOWN: 34
  };
  // The press of Back or OK that closes the TV keyboard can reach the page
  // before the keyboard reports closing, just after it, or not at all. The
  // keyboard can also keep the keydown and pass on only the release.
  // closedAt is when the keyboard closed by itself. Any release, other key or
  // pointer press clears it. Until closerUntil, a close event belongs to a
  // press the page already saw, so closerSeen: no keydown is still to come.
  // A.closingPress tells the screen whether the current Back or OK belongs to
  // the keyboard.
  var LATE_PRESS = 400, LATE_RELEASE = 3000; // a held key is released later
  var keyboardOpen = false, closedAt = 0, closerUntil = 0, closerSeen = false, clickedAway = false;
  function editing() { return !!document.activeElement && document.activeElement.tagName === 'INPUT'; }
  function blurInput() { if (editing()) document.activeElement.blur(); }
  // A pointer press beside the field closes the keyboard without a key.
  function pointerClosed() { return clickedAway && !editing(); }
  document.addEventListener('keyboardStateChange', function (e) {
    var wasOpen = keyboardOpen, now = Date.now();
    keyboardOpen = !!(e.detail && e.detail.visibility);
    if (keyboardOpen) {
      if (!wasOpen) { closedAt = closerUntil = 0; clickedAway = false; }
      return;
    }
    if (wasOpen) {
      closedAt = pointerClosed() ? 0 : now;
      closerSeen = now < closerUntil;
    }
    blurInput();
  }, false);
  // Lets the keyboard go when the page ends an entry or removes its field.
  // Its own close event may follow or be missing. Neither matters then.
  A.closeKeyboard = function () {
    keyboardOpen = false;
    closedAt = 0;
    blurInput();
  };
  document.addEventListener('mousedown', function (e) {
    closedAt = 0;
    if (keyboardOpen) clickedAway = !(e.target && e.target.tagName === 'INPUT');
  }, true);

  function handleKey(k, e) {
    var top = R.top();
    var def = top && A.screens[top.name];
    var handled = def && def.onKey && def.onKey(k, e, top);
    if (handled === true) { e.preventDefault(); return; }
    if (handled === 'native') return; // left to the text field being edited
    if (k === KEY.BACK || k === KEY.ESC) { e.preventDefault(); R.back(); return; }
    var dir = { 37: 'left', 38: 'up', 39: 'right', 40: 'down' }[k];
    if (dir) { e.preventDefault(); F.move(dir); return; }
    if (k === KEY.ENTER) {
      var c = F.cur;
      if (c && c.tagName === 'INPUT') { c.focus(); return; }
      if (c && c.onok) { e.preventDefault(); c.onok(); }
    }
  }

  // One physical press can send many keydowns, not always marked as repeats.
  // A keydown for the same key within HOLD_GAP of the last one, with no
  // keyup between them, belongs to the same press. A.keyHeld tells the
  // screen whether the current keydown is such a repeat.
  var HOLD_GAP = 750, presses = Object.create(null);
  A.keyHeld = A.closingPress = false;
  document.addEventListener('keydown', function (e) {
    var k = e.keyCode, now = Date.now(), press = presses[k];
    var top = R.top(), def = top && A.screens[top.name];
    var closes = k === KEY.BACK || k === KEY.ESC || k === KEY.ENTER;
    A.keyHeld = !!e.repeat || !!press && now - press.at < HOLD_GAP;
    if (!A.keyHeld || !press) {
      press = presses[k] = {once: false, closing: closes &&
        (keyboardOpen ? !pointerClosed() : !!closedAt && !closerSeen && now - closedAt < LATE_PRESS)};
      // The keyboard may have kept the first keydown of its press to itself.
      if (press.closing) A.keyHeld = false;
      closedAt = 0;
    }
    press.at = now;
    A.closingPress = press.closing;
    if (press.closing && keyboardOpen) closerUntil = now + HOLD_GAP;
    if (k === KEY.BACK || k === KEY.ESC) {
      // On a screen with layers, a press of Back dismisses one of them. Its
      // repeats do nothing, even after that press has left the screen.
      if (def && def.backOnce) press.once = true;
      if (A.keyHeld && press.once) { e.preventDefault(); return; }
    }
    if (!keyboardOpen || def && def.keysWithKeyboard && def.keysWithKeyboard(k)) handleKey(k, e);
  }, false);
  document.addEventListener('keyup', function (e) {
    var k = e.keyCode, now = Date.now(), press = presses[k], back = k === KEY.BACK || k === KEY.ESC;
    // A release whose keydown the page never saw, from the open or just
    // closed keyboard. Back dismissed the text entry, which only the screen
    // can undo. OK may have typed a character or closed the keyboard.
    var kept = (back || k === KEY.ENTER) && (!press || now - press.at >= HOLD_GAP) &&
      (keyboardOpen ? !pointerClosed() : !!closedAt && now - closedAt < LATE_RELEASE);
    var top = R.top(), def = top && A.screens[top.name];
    delete presses[k];
    closedAt = 0;
    if (!kept) return;
    if (keyboardOpen) closerUntil = now + LATE_PRESS;
    if (back && def && def.onKeyboardBack) def.onKeyboardBack();
  }, false);

  // Magic Remote tekerleği: yukarı/aşağı yön tuşu gibi davranır
  var wheelAt = 0;
  document.addEventListener('onwheel' in document ? 'wheel' : 'mousewheel', function (e) {
    if (keyboardOpen) return;
    var dy = e.deltaY != null ? e.deltaY : -(e.wheelDelta || 0), now = Date.now();
    e.preventDefault();
    if (!dy || now - wheelAt < 150) return;
    wheelAt = now;
    A.keyHeld = A.closingPress = false;
    handleKey(dy > 0 ? KEY.DOWN : KEY.UP, e);
  }, false);

  // A screen can keep the pointer from controls that are hidden or beneath an
  // open layer.
  function pointerAllowed(el, type) {
    var top = R.top(), def = top && A.screens[top.name];
    return !(def && def.onPointer && def.onPointer(el, type) === false);
  }

  // Magic Remote imleci: üzerine gelince odakla, tıklayınca seç
  document.addEventListener('mouseover', function (e) {
    var el = e.target;
    while (el && el !== document.body && !(el.classList && el.classList.contains('fc'))) el = el.parentNode;
    if (el && el !== document.body && el !== F.cur && pointerAllowed(el, 'hover')) F.set(el, { noScroll: true });
  }, false);
  document.addEventListener('click', function (e) {
    var el = e.target;
    while (el && el !== document.body && !(el.classList && el.classList.contains('fc'))) el = el.parentNode;
    if (el && el !== document.body && el.onok && pointerAllowed(el, 'click')) el.onok();
  }, false);

  // Odaklanabilir öğe kısayolu
  A.fc = function (el, key, onok, extra) {
    el.classList.add('fc');
    if (key) el.setAttribute('data-key', key);
    if (onok) el.onok = onok;
    if (extra) A.extend(el, extra);
    return el;
  };

  return A;
}());
