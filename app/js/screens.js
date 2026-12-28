/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Velvo — ekranlar: ana sayfa, detay, filmler/diziler, canlı TV, listem, arama, ayarlar, giriş.
 */
(function (A) {
  'use strict';

  var R = A.router, F = A.focus, h = A.h, esc = A.esc;

  // ---------------------------------------------------------------- kart ve satır yapıcıları

  function metaLine(it) {
    return [it.year, it.rating ? '★ ' + it.rating : ''].filter(function (x) { return x; }).join('  ·  ');
  }

  function ratingLabels(value, compact) {
    return ['IMDb ' + (value.imdb ? value.imdb + (compact ? '' : '/10') : '—'),
      (compact ? 'RT ' : 'Rotten Tomatoes ') + (value.rt || '—')];
  }

  function cardRatings(card, item) {
    if (item.type !== 'movie' || !A.movieRatings.enabled()) return;
    card.setAttribute('data-movie-ratings', '');
    card.movieForRatings = item;
    card.appendChild(h('div', 'tile-ratings nt'));
  }

  var movieRatingTimer;
  A.loadVisibleMovieRatings = function () {
    clearTimeout(movieRatingTimer);
    var entry = R.top();
    if (!entry || !/^(home|movies|movie-categories|movie-genres|search|mylist|detail)$/.test(entry.name) || F.modal || !A.movieRatings.enabled()) return;
    var screen = entry.el, nextRetry = 0;
    function visible(card) {
      if (!A.alive(entry) || entry.el !== screen || F.modal || !screen.contains(card) || !card.offsetParent) return false;
      var bounds = card.getBoundingClientRect();
      var viewport = A.parentWith(card, 'vs');
      var clip = viewport ? viewport.getBoundingClientRect() : {left:0, right:1920, top:0, bottom:1080};
      return bounds.bottom > Math.max(0, clip.top) && bounds.top < Math.min(1080, clip.bottom) &&
        bounds.right > Math.max(entry.rail ? 150 : 0, clip.left) && bounds.left < Math.min(1920, clip.right);
    }
    A.$$('[data-movie-ratings]', screen).forEach(function (card) {
      if (!visible(card) || card.movieRatingsLoading || card.movieRatingsRetries > 1) return;
      if (card.movieRatingsRetryAt > Date.now()) {
        if (!nextRetry || card.movieRatingsRetryAt < nextRetry) nextRetry = card.movieRatingsRetryAt;
        return;
      }
      card.movieRatingsLoading = true;
      var started = A.movieRatings.loadHome(card.movieForRatings, function (value, retryAt, deferred) {
        card.movieRatingsLoading = false;
        if (A.alive(entry) && entry.el === screen && screen.contains(card)) {
          if (retryAt) {
            card.movieRatingsRetryAt = retryAt;
            card.movieRatingsRetries = (card.movieRatingsRetries || 0) + 1;
          } else if (!deferred) {
            card.removeAttribute('data-movie-ratings');
            var line = A.$('.tile-ratings', card);
            line.textContent = value ? ratingLabels(value, true).join(' · ') : 'Ratings unavailable';
            line.setAttribute('aria-label', value ? ratingLabels(value, false).join(' · ') : line.textContent);
            if (value && card.classList.contains('pc')) A.$('.pm', card).textContent = card.movieForRatings.year || '';
          }
        }
        // Even a request from an old screen frees a slot for visible cards.
        A.lazy();
      }, function () { return visible(card); });
      if (!started) card.movieRatingsLoading = false;
    });
    if (nextRetry) movieRatingTimer = setTimeout(function () {
      if (A.alive(entry) && entry.el === screen) A.lazy();
    }, Math.max(0, nextRetry - Date.now()));
  };

  // One browsing probe at a time. Switching screens cancels the transfer.
  var previewTimer, stopPreview, previewToken = 0;
  A.cancelTrackPreview = function () {
    previewToken++;
    clearTimeout(previewTimer);
    // Let the incoming player subscribe to the same scan during this render.
    if (stopPreview) setTimeout(stopPreview, 0);
    stopPreview = null;
  };

  // Whose tracks a scan reads, so the frame size in the same header can
  // label that copy: see A.scanOrigin.
  function scanOrigin(kind, item, source) {
    return A.scanOrigin ? A.scanOrigin(kind, item, source) : null;
  }

  function previewTracks(url, ext, render, origin) {
    A.cancelTrackPreview();
    var token = previewToken;
    stopPreview = A.probe(url, ext, function (result) {
      if (token === previewToken) render(result);
    }, null, origin);
  }

  function canWarmPlayback(ext) {
    return A.warmVod && /^(mp4|mkv)$/i.test(ext) && window.webOS && window.webOS.service;
  }

  function preparePlayback(url, ext, seconds, render, prepared, origin) {
    var resumeAt = isFinite(seconds) && +seconds > 30 ? +seconds : 0;
    if (prepared && prepared.url === url && prepared.ext === String(ext || '').toLowerCase() &&
        prepared.resumeAt === resumeAt && prepared.attach(render)) return prepared;
    if (!url) {
      if (prepared) prepared.cancel();
      if (render) render({status:'hata'});
      return;
    }
    if (!canWarmPlayback(ext)) {
      if (render) previewTracks(url, ext, render, origin);
      return;
    }
    A.cancelTrackPreview();
    var token = previewToken, completed = false, result, listener;
    function deliver() {
      if (token !== previewToken || !completed || !listener) return;
      var callback = listener;
      listener = null;
      if (result) callback(result);
      else previewTracks(url, ext, callback, origin);
    }
    var job = {
      url:url, ext:String(ext || '').toLowerCase(), resumeAt:resumeAt,
      attach:function (callback) {
        if (token !== previewToken || !callback) return false;
        listener = callback;
        deliver();
        return true;
      },
      cancel:function () { if (token === previewToken) A.cancelTrackPreview(); }
    };
    try {
      stopPreview = A.warmVod(url, resumeAt, function (tracks) {
        if (token !== previewToken || completed) return;
        completed = true;
        result = tracks;
        deliver();
      }, origin);
    } catch (e) { completed = true; }
    if (render) job.attach(render);
    return job;
  }

  // series: the show of an episode card, kind 'series'.
  function trackCard(card, kind, item, prefix, series) {
    var badge = h('span', 'track-availability hidden nt');
    (A.$('.im', card) || card).appendChild(badge);
    function show(result, label) {
      if (!result || result.status !== 'tamam') return;
      badge.textContent = (label ? label + ' · ' : '') + A.t(result.subs.length ? 'CC' : 'Altyazı yok');
      badge.classList.remove('hidden');
    }
    function check(media, label) {
      if (!card.offsetParent || F.cur !== card) return;
      var url = A.streamUrl(kind === 'show' ? 'series' : kind, media.id, media.ext);
      if (url) previewTracks(url, media.ext, function (result) { show(result, label); },
        kind === 'movie' ? scanOrigin('movie', item, media) : scanOrigin('series', kind === 'show' ? item : series, media));
    }
    if (kind !== 'show') {
      var url = A.streamUrl(kind, item.id, item.ext);
      if (url) show(A.peekProbe(url), prefix);
    }
    card.onfocusx = function () {
      clearTimeout(previewTimer);
      if (!badge.classList.contains('hidden')) return;
      previewTimer = setTimeout(function () {
        if (F.cur !== card || !card.offsetParent) return;
        if (kind !== 'show') { check(item, prefix); return; }
        var current = R.top();
        A.api({ action: 'get_series_info', series_id: item.id }, function (err, info) {
          if (err || !A.alive(current) || F.cur !== card) return;
          var ep = A.seriesQueue(info)[0];
          if (ep) check(ep, 'S' + ep.season + 'E' + ep.num);
        });
      }, 550);
    };
  }

  function posterCard(it, key, small) {
    var plat = (it.badges || []).filter(function (b) { return /Netflix|Disney|Prime|Apple|HBO|IMAX/.test(b); })[0];
    var src = A.img(it.poster, small ? 'w185' : 'w185');
    var e = h('div', 'pc' + (small ? ' sm' : ''),
      '<div class="im"' + (src ? ' data-bg="' + esc(src) + '"' : '') + '>' +
      (src ? '' : '<div class="ni nt">' + esc(it.title) + '</div>') +
      (it.rank ? '<span class="rank">' + esc(it.rank) + '</span>' : '') +
      (plat ? '<span class="plat">' + esc(plat) + '</span>' : '') + '</div>' +
      '<div class="pt nt">' + esc(it.title) + '</div><div class="pm">' + esc(metaLine(it)) + '</div>');
    if (it.type === 'movie' || it.type === 'series') trackCard(e, it.type === 'movie' ? 'movie' : 'show', it);
    cardRatings(e, it);
    return A.fc(e, key, function () { A.openItem(it); });
  }

  function favoriteCard(item, small) {
    var favorite = A.extend({}, item, {subtitleHistory: item.subtitleFavorite || null});
    return posterCard(favorite, 'fav-' + item.type + item.id, small);
  }

  function removeFromContinue(key) {
    if (!A.progress.hideFromContinue(key)) {
      A.toast('Could not update Continue Watching');
      return false;
    }
    A.toast('Removed from Continue Watching');
    return true;
  }

  function addRemoveButton(buttons, key) {
    if (!A.progress.continueList().some(function (item) { return item.key === key; })) return;
    var remove = btn('', 'Remove from Continue Watching', 'd-remove-cw', function () {
      if (!removeFromContinue(key)) return;
      buttons.removeChild(remove);
      F.set(F.byKey('d-play'));
    }, 'remove-cw nt');
    buttons.classList.add('with-remove');
    buttons.appendChild(remove);
  }

  // The heart saves the original movie or series, never an episode or an
  // alternate copy. favChanged lets Home update My List and the carousel.
  function landscapeCard(c, key, favChanged) {
    var src = A.img(c.backdrop, 'w300') || A.img(c.poster, 'w300');
    var pct = c.dur ? Math.round(c.t / c.dur * 100) : 0;
    var sub = c.type === 'series'
      ? c.season + '. Sezon · ' + c.epNum + '. Bölüm' + (c.t < 5 ? ' · sıradaki' : '')
      : 'Kalan ' + A.fmtDuration(c.dur - c.t);
    var e = h('div', 'lc',
      '<div class="im"' + (src ? ' data-bg="' + esc(src) + '"' : '') + '><span class="play">' + A.icon.play + '</span>' +
      (pct > 0 ? '<span class="bar"><i style="width:' + pct + '%"></i></span>' : '') + '</div>' +
      '<div class="pt nt">' + esc(c.title) + '</div><div class="pm">' + esc(sub) + '</div>');
    cardRatings(e, c);
    var remove = A.fc(h('span', 'cw-remove nt', '×  Remove'), key + '-remove', function () {
      if (!removeFromContinue(c.key)) return;
      var row = A.parentWith(e, 'row'), track = e.parentNode;
      var pos = Array.prototype.indexOf.call(track.children, e);
      var remaining = A.progress.continueList();
      if (remaining.length) {
        var next = rowEl('Kaldığın yerden devam et', remaining.map(function (item) {
          return landscapeCard(item, 'cw-' + item.key, favChanged);
        }), 'lrow');
        row.parentNode.replaceChild(next, row);
        F.set(A.$$('.lc', next)[Math.min(pos, remaining.length - 1)]);
      } else {
        row.parentNode.removeChild(row);
        var fallback = F.byKey('hero-play') || A.$('.rows .fc');
        if (fallback) F.set(fallback); else F.first();
      }
      A.lazy();
    });
    remove.setAttribute('aria-label', 'Remove from Continue Watching');
    var saved = A.extend({}, c, {subtitleHistory: c.subtitleHistory || null});
    var heart = A.fc(h('span', 'cw-fav'), key + '-fav', function () {
      var on = A.fav.toggle(saved);
      showSaved(on);
      A.toast(on ? 'Listeme eklendi' : 'Listemden çıkarıldı');
      if (favChanged) favChanged(saved, on);
    });
    function showSaved(on) {
      heart.innerHTML = on ? A.icon.heartFill : A.icon.heart;
      heart.classList.toggle('on', on);
      heart.setAttribute('aria-label', on ? 'Remove from My List' : 'Add to My List');
    }
    showSaved(A.fav.has(saved.type, saved.id));
    var actions = h('span', 'cw-actions');
    actions.appendChild(remove);
    actions.appendChild(heart);
    A.$('.im', e).appendChild(actions);
    // While either action has focus, the card keeps its actions visible and
    // its focused size, so the pointer stays over the same action.
    function open() { e.classList.add('actions-open'); }
    function close() { e.classList.remove('actions-open'); }
    remove.onfocusx = heart.onfocusx = open;
    remove.onblurx = heart.onblurx = close;
    e.onnav = function (direction) {
      if (direction !== 'up') return false;
      F.set(remove);
      return true;
    };
    remove.onnav = function (direction) {
      if (direction === 'up') return false;
      if (direction === 'right') { F.set(heart); return true; }
      F.set(e);
      if (direction !== 'down') F.move(direction);
      return true;
    };
    heart.onnav = function (direction) {
      if (direction === 'up') return false;
      if (direction === 'left') { F.set(remove); return true; }
      F.set(e);
      if (direction !== 'down') F.move(direction);
      return true;
    };
    e.onfocusx = function () {
      // The carousel heart may have changed this title since the row was built.
      showSaved(A.fav.has(saved.type, saved.id));
      clearTimeout(previewTimer);
      previewTimer = setTimeout(function () {
        if (F.cur !== e || !e.offsetParent) return;
        var series = c.type === 'series';
        var source = series ? c : movieResumeSource(c, movieResumeAt(c));
        var url = A.streamUrl(series ? 'series' : 'movie', series ? c.epId : source.id, source.ext);
        if (url) preparePlayback(url, source.ext, c.t, null, null, scanOrigin(series ? 'series' : 'movie', c, series ? {id:c.epId, ext:c.ext} : source));
      }, 650);
    };
    e.onblurx = A.cancelTrackPreview;
    return A.fc(e, key, function () {
      var item = A.extend({}, c, {subtitleHistory: c.subtitleHistory || null});
      if (c.type === 'series') A.playSeries(item, c.epId);
      else A.playMovie(item, true);
    });
  }

  // keepText: başlık sağlayıcının kategori adıysa çevrilmez
  function rowEl(title, cards, cls, keepText) {
    var row = h('div', 'row mem' + (cls ? ' ' + cls : ''));
    row.appendChild(h('h3', 't-row' + (keepText ? ' nt' : ''), esc(title)));
    var hs = h('div', 'hs');
    var track = h('div', 'track');
    cards.forEach(function (c) { track.appendChild(c); });
    hs.appendChild(track);
    row.appendChild(hs);
    return row;
  }

  function loadingEl(text) {
    return h('div', 'loading', '<div class="spinner"></div>' + esc(text || 'Yükleniyor…'));
  }

  // ---------------------------------------------------------------- açma / oynatma

  A.openItem = function (it) {
    if (it.type === 'live') { A.playLive(it); return; }
    R.go('detail', { type: it.type, id: it.id, item: it });
  };

  // pickedCopy: the viewer chose this copy from a version menu, so playback
  // uses it rather than a remembered alternate. detailsConflict marks
  // contradictory Details for that playback only and is never stored.
  // detailsImdb is the one valid IMDb ID Details named under any alias,
  // already normalized; it joins only the chosen copy's recovery identity.
  // m.listing and s.listing: see listingOf.
  A.playMovie = function (m, resume, pickedCopy, detailsConflict, detailsImdb) {
    var activation = A.startupNow ? A.startupNow() : null;
    var item = { kind: 'movie', id: m.id, ext: m.ext, title: m.title, year: m.year, imdbId: m.imdbId, badges: m.badges, sub: [m.year, A.fmtDuration(m.durSec)].filter(Boolean).join(' · '),
      poster: m.poster, backdrop: m.backdrop, resume: resume, listing: m.listing || listingOf(m, m.id) };
    if (detailsConflict) item.subtitleDetailsConflict = true;
    if (m.subtitleDetailsImdb != null) item.subtitleDetailsImdb = m.subtitleDetailsImdb;
    if (m.subtitleDetailsTitles) item.subtitleDetailsTitles = m.subtitleDetailsTitles;
    if (m.subtitleHistory !== undefined) item.subtitleHistory = m.subtitleHistory;
    if (pickedCopy) item.pickedCopy = true;
    if (pickedCopy && detailsConflict) item.detailsConflict = true;
    // The listing's grouping-only IMDb ID, so recovery reads the chosen copy
    // as its version group did, or else the ID Details named for an ID-less
    // listing. Unless Details conflict, the two are the same. Never stored.
    var recoveryImdb = m.versionImdb || (detailsConflict ? '' : detailsImdb);
    if (pickedCopy && recoveryImdb) item.versionImdb = recoveryImdb;
    R.go('player', { activation: activation, item: item });
  };

  // Keep the catalog listing's evidence for decoded sizes and automatic
  // subtitles. Details may show other metadata.
  // It is never stored or sent as it is.
  function listingOf(item, id) {
    var listing = { id: id, title: item.title, year: item.year, ext: item.ext, imdbId: item.imdbId, versionImdb: item.versionImdb,
      yearConflict: item.yearConflict, imdbConflict: item.imdbConflict };
    var cut = A.subtitleRelease && A.subtitleRelease.cut(item, true);
    if (cut) listing.subtitleCut = cut;
    if (item.seriesPart) listing.seriesPart = true;
    return listing;
  }

  A.playLive = function (ch, list) {
    list = list || [ch];
    var li = 0;
    for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(ch.id)) li = i;
    R.go('player', { item: { kind: 'live', id: ch.id, title: ch.title, sub: ch.catName || '' }, list: list, li: li });
  };

  function epTitle(t) {
    var m = /S\d+\s*E\d+\s*-\s*(.*)$/i.exec(t || '');
    return m ? m[1] : (t || '');
  }

  // Bölümleri sezon sırasına göre düzleştir
  A.seriesQueue = function (info) {
    var eps = (info && info.episodes) || {}, q = [];
    Object.keys(eps).sort(function (a, b) { return +a - +b; }).forEach(function (s) {
      (eps[s] || []).slice().sort(function (a, b) { return (+a.episode_num) - (+b.episode_num); }).forEach(function (e) {
        var i = e.info || {};
        q.push({ id: e.id, ext: e.container_extension, season: +s, num: +e.episode_num, title: epTitle(e.title),
          img: i.movie_image, plot: i.plot, dur: i.duration, durSec: +i.duration_secs || 0, res: i.video && i.video.width });
      });
    });
    return q;
  };

  A.playSeries = function (s, epId, fromStart, info) {
    var activation = A.startupNow ? A.startupNow() : null;
    function go(info) {
      var q = A.seriesQueue(info);
      if (!q.length) { A.toast('Bu dizide bölüm bulunamadı'); return; }
      var qi = 0;
      if (epId != null) for (var i = 0; i < q.length; i++) if (String(q[i].id) === String(epId)) qi = i;
      var ep = q[qi];
      var listing = s.listing || listingOf(s, s.id), found = {};
      var conflict = A.movieRatings && A.movieRatings.detailsConflict && A.movieRatings.detailsConflict(listing, info, found);
      R.go('player', {
        activation: activation,
        item: { kind: 'series', id: ep.id, ext: ep.ext, title: s.title, sub: ep.season + '. Sezon · ' + ep.num + '. Bölüm · ' + ep.title,
          seriesId: s.id, listing: listing, subtitleDetailsImdb: found.imdb, subtitleDetailsConflict: conflict,
          subtitleHistory: s.subtitleHistory, subtitleDetailsTitles: [(info.info || {}).name],
          season: ep.season, epNum: ep.num, epTitle: ep.title, poster: s.poster, backdrop: s.backdrop, resume: !fromStart },
        queue: q, qi: qi
      });
    }
    if (info) { go(info); return; }
    A.toast('Bölümler yükleniyor…');
    var account = A.creds, profile = A.profileId;
    A.api({ action: 'get_series_info', series_id: s.id }, function (err, inf) {
      if (A.creds !== account || A.profileId !== profile) return;
      if (err) { A.toast('Dizi bilgisi alınamadı'); return; }
      go(inf);
    });
  };

  // ---------------------------------------------------------------- sol menü

  // Velvo işareti: V + iki altyazı satırı (kaynak: velvo/logo/velvo-mark.svg)
  var LOGO_MARK = '<svg width="50" height="64" viewBox="104 80 304 390"><path d="M150 112 L256 300 L362 112" fill="none" stroke="#e6005c" ' +
    'stroke-width="64" stroke-linecap="round" stroke-linejoin="round"/><rect x="136" y="356" width="240" height="30" rx="15" fill="#fff"/>' +
    '<rect x="186" y="408" width="140" height="30" rx="15" fill="#fff" fill-opacity=".55"/></svg>';

  function buildRail() {
    var rail = A.$('#rail');
    rail.innerHTML = '<div class="logo">' + LOGO_MARK + '</div>';
    var me = A.profiles.current();
    var pe = h('div', 'ri rprof', '<span class="rav">' + A.avatar(me, 40) + '</span><span class="nt">' + esc(me ? me.name : 'Profil') + '</span>');
    pe.setAttribute('data-go', 'profiles');
    A.fc(pe, 'rail-profiles', function () { R.root('profiles'); });
    rail.appendChild(pe);
    [['search', 'search', 'Ara'], ['home', 'home', 'Ana sayfa'], ['movies', 'film', 'Filmler'], ['series', 'series', 'Diziler'],
      ['live', 'live', 'Canlı TV'], ['mylist', 'heart', 'Listem'], ['settings', 'settings', 'Ayarlar']].forEach(function (r) {
      var e = h('div', 'ri', A.icon[r[1]] + '<span>' + r[2] + '</span>');
      e.setAttribute('data-go', r[0]);
      A.fc(e, 'rail-' + r[0], function () {
        if ((r[0] === 'movies' || r[0] === 'series') && A.discovery && A.discovery.activate) A.discovery.activate(r[0] === 'movies' ? 'movie' : 'series');
        R.root(r[0]);
      });
      rail.appendChild(e);
    });
  }
  A.refreshRail = buildRail;

  // ---------------------------------------------------------------- ekran klavyesi (arama ve profil adı)

  function buildKeyboard(keys, type) {
    var letters = A.lang === 'tr' ? 'abcçdefgğhıijklmnoöprsştuüvyz' : 'abcdefghijklmnopqrstuvwxyz';
    (letters + '0123456789').split('').forEach(function (ch) {
      keys.appendChild(A.fc(h('span', 'key', ch), 'k-' + ch, function () { type(ch); }));
    });
    var actions = h('div', 'key-actions');
    actions.appendChild(A.fc(h('span', 'key w3', A.t('Boşluk')), 'k-sp', function () { type(' '); }));
    actions.appendChild(A.fc(h('span', 'key w2', A.t('Sil')), 'k-del', function () { type('del'); }));
    actions.appendChild(A.fc(h('span', 'key w2', A.t('Temizle')), 'k-clr', function () { type('clr'); }));
    keys.appendChild(actions);
    A.$('.key', keys).setAttribute('data-autofocus', '1');
  }

  // ---------------------------------------------------------------- profiller

  function enterProfile(id) {
    A.useProfile(id);
    buildRail();
    R.root('home');
  }

  A.screens.profiles = {
    render: function (el, p, entry) {
      entry.state = entry.state || { edit: false };
      var list = A.profiles.list();
      el.innerHTML = '<div style="position:absolute; left:0; top:200px; width:1920px; text-align:center;">' +
        '<h1 class="t-xl ttl"></h1><div class="tiles" style="margin-top:90px; white-space:nowrap"></div>' +
        '<div class="pbtns" style="margin-top:90px"></div></div>';
      A.$('.ttl', el).textContent = entry.state.edit ? 'Profilleri yönet' : 'Kim izliyor?';
      var tiles = A.$('.tiles', el);
      list.forEach(function (pr) {
        var t = h('div', 'ptile', A.avatar(pr, 200) + '<div class="nm nt">' + esc(pr.name) + '</div>' + (entry.state.edit ? '<div class="ed">Düzenle</div>' : ''));
        A.fc(t, 'pt-' + pr.id, function () {
          if (entry.state.edit) R.go('profileEdit', { id: pr.id });
          else enterProfile(pr.id);
        });
        if (pr.id === A.profileId) t.setAttribute('data-autofocus', '1');
        tiles.appendChild(t);
      });
      if (list.length < 6) {
        tiles.appendChild(A.fc(h('div', 'ptile', '<span class="add">+</span><div class="nm">Profil ekle</div>'), 'pt-add', function () { R.go('profileEdit', {}); }));
      }
      var b = btn('', entry.state.edit ? 'Bitti' : 'Profilleri yönet', 'pt-manage', function () {
        entry.state.edit = !entry.state.edit;
        entry.focusKey = 'pt-manage';
        R.stack[R.stack.length - 1] = entry;
        A.screens.profiles.render(el, p, entry);
        F.set(F.byKey('pt-manage'));
      });
      A.$('.pbtns', el).appendChild(b);
    }
  };

  A.screens.profileEdit = {
    render: function (el, p, entry) {
      var cur = p.id ? A.profiles.get(p.id) : null;
      entry.state = entry.state || { name: cur ? cur.name : '', color: cur ? cur.color : A.profiles.list().length % A.PROFILE_COLORS.length };
      var st = entry.state;
      el.innerHTML = '<div class="kbdpanel" style="left:0"><h2 class="t-l" style="margin:0 0 26px">' + (cur ? 'Profili düzenle' : 'Yeni profil') + '</h2>' +
        '<div class="sfield nt"></div><div class="keys"></div></div>' +
        '<div style="position:absolute; left:820px; top:120px; width:1000px;">' +
        '<div class="prev"></div>' +
        '<div class="ph2" style="margin:50px 0 18px">Renk</div><div class="colors"></div>' +
        '<div class="ebtns" style="margin-top:70px"></div><div class="msg muted" style="margin-top:24px; font-size:26px"></div></div>';
      var field = A.$('.sfield', el), prev = A.$('.prev', el), colors = A.$('.colors', el), msg = A.$('.msg', el);
      function draw() {
        field.innerHTML = (st.name ? esc(st.name) : '<span class="ph">' + A.t('Ad yaz') + '</span>') + '<span class="cur"></span>';
        prev.innerHTML = A.avatar({ name: st.name || '?', color: st.color }, 220) + '<span style="display:inline-block; vertical-align:middle; margin-left:40px; font-size:56px; font-weight:800" class="' + (st.name ? 'nt' : '') + '">' + esc(st.name || 'Yeni profil') + '</span>';
        A.$$('.cdot', colors).forEach(function (d) { d.classList.toggle('on', +d.getAttribute('data-c') === st.color); });
      }
      buildKeyboard(A.$('.keys', el), function (ch) {
        if (ch === 'del') st.name = st.name.slice(0, -1);
        else if (ch === 'clr') st.name = '';
        else if (st.name.length < 14) st.name += st.name ? ch : A.lang === 'tr' && ch === 'i' ? 'İ' : ch.toUpperCase();
        draw();
      });
      A.PROFILE_COLORS.forEach(function (c, i) {
        var d = h('span', 'cdot');
        d.style.background = c;
        d.setAttribute('data-c', i);
        A.fc(d, 'c-' + i, function () { st.color = i; draw(); });
        colors.appendChild(d);
      });
      var btns = A.$('.ebtns', el);
      btns.appendChild(btn(A.icon.check, 'Kaydet', 'pe-save', function () {
        var name = st.name.trim();
        if (!name) { msg.textContent = 'Profil için bir ad yaz.'; return; }
        if (cur) A.profiles.update(cur.id, name, st.color);
        else A.profiles.add(name, st.color);
        buildRail();
        A.toast(cur ? 'Profil güncellendi' : name + ' profili oluşturuldu');
        R.back();
      }, 'acc'));
      if (cur && A.profiles.list().length > 1) {
        btns.appendChild(btn('', 'Profili sil', 'pe-del', function () {
          sheet(cur.name + ' silinsin mi? İzleme geçmişi ve listesi de silinir.', [
            ['Evet, sil', function () {
              A.profiles.remove(cur.id);
              if (A.profileId === cur.id) A.useProfile(A.profiles.list()[0].id);
              buildRail();
              A.toast('Profil silindi');
              R.back();
            }],
            ['Vazgeç', null]
          ]);
        }));
      }
      draw();
    },
    onKey: function (k) {
      if ((k === A.KEY.BACK || k === A.KEY.ESC) && sheetClose) { sheetClose(); return true; }
      return false;
    }
  };

  // ---------------------------------------------------------------- ana sayfa

  var HOME_ROWS = [
    { type: 'series', re: /netflix dizi/i },
    { type: 'movie', re: /vizyon/i },
    { type: 'series', re: /^yerli diziler$/i },
    { type: 'movie', re: /netflix film/i },
    { type: 'series', re: /disney\+? dizi/i },
    { type: 'movie', re: /imdb top/i, keepOrder: true },
    { type: 'series', re: /hbo/i },
    { type: 'movie', re: /marvel/i, keepOrder: true }
  ];

  function keepOrderFor(name) { return /imdb|marvel|seri film/i.test(name); }

  // Sağlayıcı kategorilerinden varsayılan raf listesi
  A.defaultHomeRows = function () {
    var conf = [];
    HOME_ROWS.forEach(function (rc) {
      var cats = A.cats[rc.type] || [];
      for (var i = 0; i < cats.length; i++) if (rc.re.test(cats[i].name)) { conf.push({ type: rc.type, id: cats[i].id }); break; }
    });
    if (!conf.length) { // tanınmayan sağlayıcı: ilk kategoriler
      (A.cats.series || []).slice(0, 3).forEach(function (c) { conf.push({ type: 'series', id: c.id }); });
      (A.cats.movie || []).slice(0, 3).forEach(function (c) { conf.push({ type: 'movie', id: c.id }); });
    }
    return conf;
  };

  // Ana sayfa rafları: Ayarlar'dan seçildiyse o liste, yoksa varsayılan (kategoriler yüklü olmalı)
  A.homeRows = function () {
    var list = A.prefs.homeRows ? A.prefs.homeRows : A.defaultHomeRows(), out = [];
    list.forEach(function (r) {
      var c = (A.cats[r.type] || []).filter(function (x) { return String(x.id) === String(r.id); })[0];
      if (c) out.push({ type: r.type, cat: c, keepOrder: keepOrderFor(c.name) });
    });
    return out;
  };

  A.screens.home = {
    rail: true,
    render: function (el, p, entry, restore) {
      el.innerHTML =
        '<div class="bgimg"></div><div class="scrim-l"></div><div class="scrim-b"></div>' +
        '<div class="vs" style="left:150px; top:0; width:1770px; height:1080px;" data-toppad="96"><div class="vtrack" style="padding-left:40px">' +
        '<div class="hero-space"><div class="hero-info"></div></div><div class="rows"></div>' +
        '</div></div>';
      var rows = A.$('.rows', el), heroBox = A.$('.hero-info', el), bg = A.$('.bgimg', el);
      entry.waitFocus = true;
      var hero = { items: [], i: 0, buttonKey: 'hero-play' };

      function showHero(i) {
        var it = hero.items[i];
        if (!it) return;
        hero.i = i;
        var src = A.img(it.backdrop, 'w1280');
        bg.style.opacity = 0;
        clearTimeout(hero.bgTimer);
        hero.bgTimer = setTimeout(function () {
          if (!A.alive(entry)) return;
          bg.style.backgroundImage = src ? 'url("' + src + '")' : '';
          bg.style.opacity = 1;
        }, 250);
        var fav = A.fav.has(it.type, it.id);
        heroBox.innerHTML =
          '<div class="badges"><span class="badge acc nt">' + esc(it.catName || '') + '</span><span class="badge">' + (it.type === 'series' ? 'Dizi' : 'Film') + '</span></div>' +
          '<h1 class="t-hero clamp2 nt" style="margin-top:20px">' + esc(it.title) + '</h1>' +
          '<div class="meta nt" style="margin:22px 0 18px">' + [it.year, it.genre, it.rating ? '★ ' + it.rating : ''].filter(Boolean).map(esc).join('<span class="sep"></span>') + '</div>' +
          '<p class="plot clamp2 nt" style="width:960px">' + esc(it.plot || '') + '</p>' +
          '<div class="hbtns"></div>';
        var btns = A.$('.hbtns', heroBox);
        var bPlay = A.fc(h('span', 'btn', A.icon.play + 'İzle'), 'hero-play', function () {
          var pr = A.progress.get('s' + it.id);
          if (it.type === 'series') A.playSeries(it, pr ? pr.epId : null);
          else A.playMovie(it, true);
        });
        var bInfo = A.fc(h('span', 'btn', A.icon.info + 'Detaylar'), 'hero-info', function () { A.openItem(it); });
        var bFav = hero.fav = A.fc(h('span', 'btn round' + (fav ? ' on' : ''), fav ? A.icon.heartFill : A.icon.heart), 'hero-fav', function () {
          var on = A.fav.toggle(A.extend({}, it, {listing: listingOf(it, it.id)}));
          bFav.innerHTML = on ? A.icon.heartFill : A.icon.heart;
          bFav.classList.toggle('on', on);
          A.toast(on ? 'Listeme eklendi' : 'Listemden çıkarıldı');
        });
        var dots = A.fc(h('div', 'dots'), 'hero-dots');
        dots.setAttribute('data-top', '1');
        dots.setAttribute('aria-label', 'Carousel pages ' + (i + 1) + ' / ' + hero.items.length);
        hero.items.forEach(function (item, j) {
          var dot = h('i', j === i ? 'on' : '');
          dot.addEventListener('click', function (e) {
            e.stopPropagation();
            F.set(dots);
            if (j !== hero.i) showHero(j);
          });
          dots.appendChild(dot);
        });
        var buttons = [bPlay, bInfo, bFav];
        buttons.forEach(function (b, index) {
          b.setAttribute('data-top', '1');
          btns.appendChild(b);
          b.onfocusx = function () { hero.buttonKey = b.getAttribute('data-key'); };
          b.onnav = function (dir) {
            if (dir === 'down') { F.set(dots); return true; }
            if (dir === 'right') {
              if (buttons[index + 1]) F.set(buttons[index + 1]);
              return true;
            }
            if (dir === 'left' && index > 0) { F.set(buttons[index - 1]); return true; }
            return false;
          };
        });
        dots.onnav = function (dir) {
          if (dir === 'left' || dir === 'right') {
            if (hero.items.length > 1) {
              var step = dir === 'left' ? -1 : 1;
              showHero((hero.i + step + hero.items.length) % hero.items.length);
            }
            return true;
          }
          if (dir === 'up') { F.set(F.byKey(hero.buttonKey)); return true; }
          return false;
        };
        heroBox.appendChild(dots);
        var focusedKey = F.cur && F.cur.getAttribute('data-key');
        if (focusedKey && focusedKey.indexOf('hero-') === 0) F.set(F.byKey(focusedKey), { noScroll: true });
      }

      function favCard(f) { return favoriteCard(f, false); }

      // Update My List in place after a Continue Watching heart changes it.
      // Existing cards are reused so the row keeps its remembered tile.
      function syncMyList() {
        var favs = A.fav.list().slice(0, 30), row = A.$('.fav-row', rows);
        if (!favs.length) {
          if (row) rows.removeChild(row);
          return;
        }
        if (!row) {
          var cwRow = A.$('.lrow', rows);
          row = rowEl('Listem', [], 'fav-row');
          rows.insertBefore(row, cwRow ? cwRow.nextSibling : rows.firstChild);
        }
        var track = A.$('.track', row), existing = {};
        for (var j = track.children.length - 1; j >= 0; j--) {
          existing[track.children[j].getAttribute('data-key')] = track.children[j];
          track.removeChild(track.children[j]);
        }
        favs.forEach(function (f) { track.appendChild(existing['fav-' + f.type + f.id] || favCard(f)); });
        // A scrolled row that lost cards could leave every remaining card
        // off screen. Limit the offset to the content, measured from the
        // track origin so a running transition makes no difference.
        var off = track._off || 0, last = track.children[track.children.length - 1];
        if (off < 0 && last) {
          var extent = last.getBoundingClientRect().right - track.getBoundingClientRect().left;
          var limit = Math.min(0, 1860 - track.parentNode.getBoundingClientRect().left - extent);
          if (off < limit) {
            track._off = limit;
            track.style.transform = 'translateX(' + limit + 'px)';
          }
        }
        A.lazy();
      }

      function favChanged(item, on) {
        syncMyList();
        var shown = hero.items[hero.i];
        if (shown && hero.fav && shown.type === item.type && String(shown.id) === String(item.id)) {
          hero.fav.innerHTML = on ? A.icon.heartFill : A.icon.heart;
          hero.fav.classList.toggle('on', on);
        }
      }

      // Kaldığın yerden devam et + Listem
      var cw = A.progress.continueList();
      if (cw.length) rows.appendChild(rowEl('Kaldığın yerden devam et', cw.map(function (c) { return landscapeCard(c, 'cw-' + c.key, favChanged); }), 'lrow'));
      var favs = A.fav.list();
      if (favs.length) rows.appendChild(rowEl('Listem', favs.slice(0, 30).map(favCard), 'fav-row'));

      var focusGiven = false;
      function giveFocus() {
        if (focusGiven || !A.alive(entry)) return;
        focusGiven = true;
        A.restoreFocus(entry, restore);
      }
      if (!restore) setTimeout(giveFocus, 2500); // içerik gecikirse yine de odak ver

      A.loadCats('series', function () {
        A.loadCats('movie', function (err) {
          if (!A.alive(entry)) return;
          var conf = A.homeRows();
          var holders = conf.map(function () { var d = h('div'); rows.appendChild(d); return d; });
          var next = 0;
          (function loadNext() {
            if (next >= conf.length || !A.alive(entry)) {
              // vitrine uygun (arka plan görselli) içerik yoksa boşluğu kapat; rafları yukarı al
              if (!hero.items.length) { A.$('.hero-space', el).classList.add('empty-hero'); bg.style.backgroundImage = ''; }
              giveFocus();
              return;
            }
            var rc = conf[next], holder = holders[next++];
            A.loadList(rc.type, rc.cat.id, function (err2, list) {
              if (!A.alive(entry)) return;
              if (!err2 && list && list.length) {
                if (rc.type === 'movie') list = A.movieRatings.orderHome(list);
                else if (!rc.keepOrder) list = list.slice().sort(function (a, b) { return b.added - a.added; });
                list = list.slice(0, 30);
                list.forEach(function (it) { it.catName = rc.cat.name; });
                holder.appendChild(rowEl(rc.cat.name, list.map(function (it) { return posterCard(it, rc.type + '-' + rc.cat.id + '-' + it.id, false); }), null, true));
                if (rc.type === 'series' && !hero.items.length) {
                  var pool = list.filter(function (s) { return s.backdrop; }).slice(0, 15);
                  for (var j = pool.length - 1; j > 0; j--) { var r = Math.floor(Math.random() * (j + 1)), tmp = pool[j]; pool[j] = pool[r]; pool[r] = tmp; }
                  hero.items = pool.slice(0, 5);
                  showHero(0);
                  if (!focusGiven && !restore) { focusGiven = true; F.set(F.byKey('hero-play')); }
                }
                A.lazy();
              }
              if (next === 1 && !restore && !hero.items.length) giveFocus();
              loadNext();
            });
          })();
        });
      });

      clearInterval(A.screens.home.timer);
      A.screens.home.timer = setInterval(function () {
        if (!A.alive(entry) || hero.items.length < 2) return;
        var k = F.cur && F.cur.getAttribute('data-key');
        if (k && k.indexOf('hero-') === 0) return; // kullanıcı vitrindeyken değiştirme
        if (A.$('.vtrack', el)._off) return;      // aşağı kaydırılmışken değiştirme
        showHero((hero.i + 1) % hero.items.length);
      }, 10000);
    },
    onKey: function (k) {
      if ((k === A.KEY.BACK || k === A.KEY.ESC) && F.cur && (F.cur.classList.contains('cw-remove') || F.cur.classList.contains('cw-fav'))) {
        F.set(A.parentWith(F.cur, 'lc'));
        return true;
      }
      return false;
    },
    leave: function () { clearInterval(A.screens.home.timer); }
  };

  // ---------------------------------------------------------------- detay

  function btn(icon, text, key, onok, cls) {
    return A.fc(h('span', 'btn' + (cls ? ' ' + cls : ''), icon + (text ? esc(text) : '')), key, onok);
  }

  function favBtn(it) {
    var on = A.fav.has(it.type, it.id);
    var b = btn(on ? A.icon.heartFill : A.icon.heart, '', 'd-fav', null, 'round' + (on ? ' on' : ''));
    b.onok = function () {
      var now = A.fav.toggle(it);
      b.innerHTML = now ? A.icon.heartFill : A.icon.heart;
      b.classList.toggle('on', now);
      A.toast(now ? 'Listeme eklendi' : 'Listemden çıkarıldı');
    };
    return b;
  }

  function trailerBtn(id) {
    return btn(A.icon.trailer, 'Fragman', 'd-trailer', function () {
      A.luna('luna://com.webos.applicationManager/launch', { id: 'youtube.leanback.v4', params: { contentTarget: 'v=' + id } }, function (err) {
        if (err) A.toast('YouTube açılamadı');
      });
    });
  }

  // Translate new text before measuring it. The i18n observer would do the
  // same later; it skips text nodes this has already translated.
  function translate(root) {
    if (A.translateTree && root) A.translateTree(root);
  }

  function addLangBadges(box, url, ext, seconds, episodeLabel, prepared, changed, origin) {
    box.innerHTML = '<span class="badge line">Ses ve altyazı okunuyor…</span>';
    preparePlayback(url, ext, seconds, function (pr) {
      if (!box.offsetParent) return;
      if (pr.status !== 'tamam') {
        box.innerHTML = '<span class="badge line">Altyazı durumu doğrulanamadı</span>';
        translate(box);
        if (changed) changed();
        return;
      }
      var badges = A.langBadges(pr);
      if (!pr.subs.length) badges.push({ text: 'Gömülü altyazı yok' });
      else if (!badges.some(function (b) { return b.text.indexOf('altyazı') >= 0; })) badges.push({ text: 'Gömülü altyazı var' });
      box.innerHTML = (episodeLabel ? '<span class="badge line">' + esc(episodeLabel) + '</span>' : '') +
        badges.map(function (b) { return '<span class="badge' + (b.tr ? ' ok' : '') + '">' + esc(b.text) + '</span>'; }).join('');
      translate(box);
      if (changed) changed();
    }, prepared, origin);
  }

  function movieResumeAt(saved) {
    var seconds = saved && +saved.t, duration = saved && +saved.dur;
    return isFinite(seconds) && isFinite(duration) && seconds > 30 && seconds < duration * 0.95 ? seconds : 0;
  }

  function movieResumeSource(item, resumeAt, pickedCopy) {
    return resumeAt && !pickedCopy && A.resumeMovieSource ? A.resumeMovieSource(item) : item;
  }

  A.screens.detail = {
    render: function (el, p, entry, restore) {
      entry.waitFocus = true;
      el.innerHTML = '<div class="bgimg"></div><div class="scrim-l"></div><div class="scrim-b"></div>' +
        '<div class="vs" style="left:0; top:0; width:1920px; height:1080px;" data-toppad="70"><div class="vtrack"><div class="dbody"></div></div></div>';
      el.appendChild(loadingEl());
      var body = A.$('.dbody', el), bg = A.$('.bgimg', el);
      var base = p.item || {}, moviePreparation = null;
      if (base.backdrop) bg.style.backgroundImage = 'url("' + A.img(base.backdrop, 'w1280') + '")';

      function done() {
        var l = A.$('.loading', el);
        if (l) l.parentNode.removeChild(l);
        // Translate now rather than after focus: longer English labels can
        // wrap onto more lines and move the actions after they were revealed.
        translate(body);
        A.restoreFocus(entry, restore);
        if (!F.cur || !F.cur.offsetParent) F.set(F.byKey('d-play'));
        A.lazy();
      }

      if (p.type === 'movie') {
        // Start the same relay preparation while the provider loads movie
        // details. The badge renderer attaches to it once metadata agrees.
        if (p.id != null && (base.id == null || String(base.id) === String(p.id))) {
          var earlyResume = movieResumeAt(A.progress.get('m' + p.id));
          var earlySource = movieResumeSource({id:p.id, ext:base.ext, year:base.year, imdbId:base.imdbId}, earlyResume, p.pickedCopy);
          if (canWarmPlayback(earlySource.ext)) {
            var earlyUrl = A.streamUrl('movie', earlySource.id, earlySource.ext);
            if (earlyUrl) moviePreparation = preparePlayback(earlyUrl, earlySource.ext, earlyResume, null, null, scanOrigin('movie', listingOf(base, p.id), earlySource));
          }
        }
        A.api({ action: 'get_vod_info', vod_id: p.id }, function (err, d) {
          if (!A.alive(entry) || entry.el !== el) return;
          if (err || !d || !d.info) {
            if (moviePreparation) moviePreparation.cancel();
            body.innerHTML = '<div class="empty" style="padding:200px 110px">Bilgi alınamadı: ' + esc(err || '') + '</div>'; done(); return;
          }
          renderMovie(d);
          done();
        });
      } else {
        A.api({ action: 'get_series_info', series_id: p.id }, function (err, d) {
          if (!A.alive(entry)) return;
          if (err || !d) { body.innerHTML = '<div class="empty" style="padding:200px 110px">Bilgi alınamadı: ' + esc(err || '') + '</div>'; done(); return; }
          renderSeries(d);
          done();
        });
      }

      // Late badge or rating text can make the header taller and move the
      // rows below it. Keep the focused control in view when that happens.
      function keepFocusVisible() {
        if (A.alive(entry) && entry.el === el && F.cur && body.contains(F.cur) && F.cur.offsetParent) F.reveal(F.cur);
      }

      // Actions bring the whole header back into view, not just their row.
      function anchorActions(btns) {
        for (var j = 0; j < btns.children.length; j++) btns.children[j].setAttribute('data-top', '1');
      }

      function metaHtml(parts) {
        return parts.filter(Boolean).map(function (part) {
          return part.nt ? '<span class="nt">' + esc(part.nt) + '</span>' : esc(part);
        }).join('<span class="sep"></span>');
      }

      // The header stays in normal flow, so rows below it start after its
      // real height. Its minimum height preserves the usual layout.
      function head(title, metaParts, badges, plot, extra) {
        return '<div style="position:absolute; left:110px; top:64px; font-size:26px; color:#c9cdd4">' + A.icon.back + ' ' + (base.catName ? '<span class="nt">' + esc(base.catName) + '</span>' : esc(p.type === 'movie' ? 'Filmler' : 'Diziler')) + '</div>' +
          '<div class="dhead' + (p.type === 'movie' ? '' : ' series') + '">' +
          '<h1 class="t-hero clamp2 nt">' + esc(title) + '</h1>' +
          '<div class="meta" style="margin:22px 0 18px">' + metaHtml(metaParts) + '</div>' +
          '<div class="badges">' + badges.map(function (b) { return '<span class="badge' + (b === 'Netflix' || b === 'Marvel' ? ' acc' : '') + '">' + esc(b) + '</span>'; }).join('') + '<span class="langbox"></span></div>' +
          '<p class="plot clamp3 nt" style="margin-top:8px">' + esc(plot || '') + '</p>' + (extra || '') +
          '<div class="dbtns" style="margin-top:30px"></div></div>';
      }

      function renderMovie(d) {
        var i = d.info, md = d.movie_data || {};
        // Check conflicting IDs and years before the Details display
        // collapses them. Recovery still uses this check only for a picked copy.
        var found = {imdb:''};
        var conflict = A.movieRatings.detailsConflict && A.movieRatings.detailsConflict(base, d, found);
        var c = A.clean(md.name || i.name || base.title);
        var ratingItem = A.movieRatings.fromDetails(base, d);
        var it = A.extend({}, base, { type: 'movie', id: p.id, title: c.title || base.title, year: ratingItem.year || base.year,
          imdbId: ratingItem.imdbId, listing: listingOf(base, p.id),
          subtitleDetailsImdb: found.detailsImdb, subtitleDetailsTitles: [i.name, md.name],
          ext: md.container_extension || base.ext, poster: i.cover_big || i.movie_image || base.poster, backdrop: (i.backdrop_path || [])[0] || base.backdrop,
          durSec: +i.duration_secs || 0, rating: c.rating || (i.rating ? (+i.rating).toFixed(1) : base.rating), badges: c.badges.length ? c.badges : (base.badges || []) });
        if (it.backdrop) bg.style.backgroundImage = 'url("' + A.img(it.backdrop, 'w1280') + '")';
        var badges = it.badges.slice();
        var res = A.resBadge(i.video && i.video.width);
        if (res) badges.push(res);
        var extra = '<div class="kv">' +
          (i.cast ? '<div><b>Oyuncular</b><span class="clamp2 nt">' + esc(i.cast) + '</span></div>' : '') +
          (i.director ? '<div><b>Yönetmen</b><span class="nt">' + esc(i.director) + '</span></div>' : '') + '</div>';
        var metaParts = [it.year, A.fmtDuration(it.durSec || i.duration), i.genre ? { nt: i.genre } : ''];
        var providerRating = it.rating ? '★ ' + it.rating : '';
        body.innerHTML = head(it.title, metaParts.concat(providerRating), badges, i.plot || i.description, extra) +
          '<div class="similar dlower"></div>';
        var meta = A.$('.meta', body);
        if (A.movieRatings.enabled()) {
          var retries = 0;
          function active() { return A.alive(entry) && entry.el === el && body.contains(meta); }
          function loadRatings() {
            if (!active()) return;
            var started = A.movieRatings.loadHome(ratingItem, function (value, retryAt, deferred) {
              A.lazy();
              if (!active()) return;
              if (retryAt || deferred) {
                if (deferred || retries++ === 0) setTimeout(loadRatings, deferred ? 60 : Math.max(0, retryAt - Date.now()));
                return;
              }
              var ratings = value ? ratingLabels(value, false) : [providerRating, 'Ratings unavailable'];
              meta.innerHTML = metaHtml(metaParts.concat(ratings));
              translate(meta);
              keepFocusVisible();
            }, active, true);
            if (!started) setTimeout(loadRatings, 300);
          }
          loadRatings();
        }
        var pr = A.progress.get('m' + it.id);
        var btns = A.$('.dbtns', body);
        var resumeAt = movieResumeAt(pr), resumable = resumeAt > 30;
        btns.appendChild(btn(A.icon.play, resumable ? 'Devam et · ' + A.fmtTime(pr.t) : 'İzle', 'd-play', function () { A.playMovie(it, true, p.pickedCopy, conflict, found.imdb); }, 'acc'));
        // The saved place stays until the player sees the new start advance.
        if (resumable) btns.appendChild(btn(A.icon.replay, 'Baştan izle', 'd-restart', function () { A.playMovie(it, false, p.pickedCopy, conflict, found.imdb); }));
        if (i.youtube_trailer) btns.appendChild(trailerBtn(i.youtube_trailer));
        btns.appendChild(favBtn(A.extend({}, it, {subtitleDetailsConflict: conflict})));
        addRemoveButton(btns, 'm' + it.id);
        anchorActions(btns);
        var source = movieResumeSource(it, resumeAt, p.pickedCopy);
        addLangBadges(A.$('.langbox', body), A.streamUrl('movie', source.id, source.ext), source.ext, resumeAt, null, moviePreparation, keepFocusVisible, scanOrigin('movie', it, source));
        // benzer içerikler: aynı kategoriden
        var catId = md.category_id || base.cat;
        if (catId) {
          A.loadList('movie', catId, function (err, list) {
            if (err || !A.alive(entry) || !list) return;
            var sim = list.filter(function (x) { return String(x.id) !== String(it.id); }).sort(function (a, b) { return b.added - a.added; }).slice(0, 20);
            if (!sim.length) return;
            sim.forEach(function (x) { x.catName = base.catName; });
            A.$('.similar', body).appendChild(rowEl('Benzer içerikler', sim.map(function (x) { return posterCard(x, 'sim-' + x.id, true); })));
            A.lazy();
          });
        }
      }

      function renderSeries(d) {
        var info = d.info || {}, q = A.seriesQueue(d);
        var c = A.clean(info.name || base.title);
        var s = A.extend({}, base, { type: 'series', id: p.id, title: c.title || base.title, listing: listingOf(base, p.id), poster: info.cover || base.poster,
          backdrop: (info.backdrop_path || [])[0] || base.backdrop, year: String(info.releaseDate || base.year || '').slice(0, 4),
          rating: info.rating && +info.rating ? (+info.rating).toFixed(1) : base.rating, badges: c.badges.length ? c.badges : (base.badges || []) });
        if (s.backdrop) bg.style.backgroundImage = 'url("' + A.img(s.backdrop, 'w1280') + '")';
        var seasons = [];
        q.forEach(function (e) { if (seasons.indexOf(e.season) < 0) seasons.push(e.season); });
        var badges = s.badges.slice();
        var res = q[0] && A.resBadge(q[0].res);
        if (res) badges.push(res);
        var extra = info.cast ? '<p class="muted clamp2" style="font-size:24px; margin:10px 0 0">Oyuncular: <span class="nt">' + esc(info.cast) + '</span></p>' : '';
        body.innerHTML = head(s.title, [s.year, seasons.length + ' sezon', info.genre ? { nt: info.genre } : '', s.rating ? '★ ' + s.rating : ''], badges, info.plot, extra) +
          '<div class="eparea dlower"></div>';
        var pr = A.progress.get('s' + s.id);
        var cont = null;
        if (pr) for (var k = 0; k < q.length; k++) if (String(q[k].id) === String(pr.epId)) cont = q[k];
        var first = q[0];
        var btns = A.$('.dbtns', body);
        if (cont) {
          btns.appendChild(btn(A.icon.play, 'Devam et · ' + cont.season + '. Sezon ' + cont.num + '. Bölüm', 'd-play', function () { A.playSeries(s, cont.id, false, d); }, 'acc'));
          btns.appendChild(btn(A.icon.replay, 'Baştan izle', 'd-restart', function () { A.playSeries(s, first.id, true, d); }));
        } else if (first) {
          btns.appendChild(btn(A.icon.play, 'İzle · ' + first.season + '. Sezon ' + first.num + '. Bölüm', 'd-play', function () { A.playSeries(s, first.id, false, d); }, 'acc'));
        }
        if (info.youtube_trailer) btns.appendChild(trailerBtn(info.youtube_trailer));
        var found = {};
        var conflict = A.movieRatings && A.movieRatings.detailsConflict && A.movieRatings.detailsConflict(s.listing, d, found);
        btns.appendChild(favBtn(A.extend({}, s, {subtitleDetailsImdb: found.imdb, subtitleDetailsConflict: conflict,
          subtitleDetailsTitles: [info.name]})));
        addRemoveButton(btns, 's' + s.id);
        anchorActions(btns);
        var target = cont || first;
        if (target) addLangBadges(A.$('.langbox', body), A.streamUrl('series', target.id, target.ext), target.ext, cont && pr.t, 'S' + target.season + 'E' + target.num, null, keepFocusVisible, scanOrigin('series', s, target));

        // sezon sekmeleri + bölümler
        var area = A.$('.eparea', body);
        var seg = h('div', 'seg mem');
        var epHolder = h('div', 'row mem', '');
        epHolder.style.marginTop = '24px';
        epHolder.style.height = '220px';
        area.appendChild(seg);
        area.appendChild(epHolder);
        var curSeason = target ? target.season : seasons[0], segTimer = null;

        function showSeason(sn) {
          curSeason = sn;
          A.$$('span', seg).forEach(function (x) { x.classList.toggle('on', +x.getAttribute('data-s') === sn); });
          var eps = q.filter(function (e) { return e.season === sn; });
          var hs = h('div', 'hs'), track = h('div', 'track');
          eps.forEach(function (e) {
            var ep = A.progress.get('e' + e.id);
            var pct = ep && ep.dur ? Math.round(ep.t / ep.dur * 100) : 0;
            // bölüm görseli yoksa dizinin yatay görseli
            var img = A.img(e.img, 'w185') || A.img(s.backdrop, 'w300');
            var card = h('div', 'ep',
              '<div class="im"' + (img ? ' data-bg="' + esc(img) + '"' : '') + '></div><div class="tx">' +
              '<div class="tt nt">' + e.num + '. ' + esc(e.title) + '</div><div class="du">' + esc(A.fmtDuration(e.durSec || e.dur)) + '</div>' +
              '<div class="pl clamp2 nt">' + esc(e.plot || '') + '</div></div>' +
              (pct >= 95 ? '<span class="done">' + A.icon.check + '</span>' : '') +
              (pct > 0 && pct < 95 ? '<span class="bar"><i style="width:' + pct + '%"></i></span>' : ''));
            trackCard(card, 'series', e, undefined, s);
            A.fc(card, 'ep-' + e.id, function () { A.playSeries(s, e.id, false, d); });
            track.appendChild(card);
          });
          hs.appendChild(track);
          epHolder.innerHTML = '';
          epHolder.appendChild(hs);
          A.lazy();
        }
        seasons.forEach(function (sn) {
          var sp = h('span', '', sn === 0 ? 'Özel' : 'Sezon ' + sn);
          sp.setAttribute('data-s', sn);
          A.fc(sp, 'season-' + sn, function () { showSeason(sn); });
          // A late season change must not replace episodes that have focus.
          sp.onfocusx = function () { clearTimeout(segTimer); segTimer = setTimeout(function () { if (sn !== curSeason && !epHolder.contains(F.cur)) showSeason(sn); }, 300); };
          // Down from a tab whose season is still pending shows it first.
          sp.onnav = function (dir) {
            if (dir === 'down' && sn !== curSeason) { clearTimeout(segTimer); showSeason(sn); }
            return false;
          };
          seg.appendChild(sp);
        });
        showSeason(curSeason);
      }
    }
  };

  // ---------------------------------------------------------------- filmler / diziler / canlı TV

  // Logosu olmayan kanal için kısa etiket: "TRT 1 HD" → TRT, "Big Buck Bunny" → BB
  function chInitials(t) {
    var w = String(t || '').replace(/^[A-Z]{2,3}\s*[:|]\s*/, '').replace(/[^0-9A-Za-zÇĞİÖŞÜçğıöşü]+/g, ' ').split(' ').filter(function (x, i) { return x && (i === 0 || !/^(of|the|and|ve|ile|de|da|la|le|el|a|an)$/.test(x)); });
    if (!w.length) return '•';
    if (w[0].length <= 4 && w[0] === w[0].toUpperCase()) return w[0];
    return (w[0].charAt(0) + (w[1] ? w[1].charAt(0) : '')).toUpperCase();
  }

  function browse(type, railKey) {
    return {
      rail: true, railKey: railKey,
      render: function (el, p, entry, restore) {
        entry.waitFocus = true;
        entry.state = entry.state || {};
        el.innerHTML = '<div class="side"><h2 class="t-l">' + { movie: 'Filmler', series: 'Diziler', live: 'Canlı TV' }[type] + '</h2>' +
          '<div class="vs" style="left:0; top:150px; width:440px; height:930px;" data-toppad="20"><div class="vtrack cats nt"></div></div></div>' +
          '<div class="vs" style="left:580px; top:0; width:1340px; height:1080px;" data-toppad="60"><div class="vtrack" style="padding-left:20px"><div class="gtitle t-l nt" style="margin:60px 0 30px"></div><div class="grid"></div></div></div>';
        var catsBox = A.$('.cats', el), grid = A.$('.grid', el), gtitle = A.$('.gtitle', el);
        var timer = null, shown = null;
        var restoreGrid = restore && entry.focusKey && entry.focusKey.charAt(0) === 'g';

        function focusCategory(c) { F.set(F.byKey('cat-' + (c && c.id)) || F.byKey('rail-' + railKey)); }

        function showCat(c) {
          if (!A.alive(entry) || entry.el !== el || shown === c.id) return;
          shown = c.id;
          entry.state.cat = c.id;
          A.$$('.cat', catsBox).forEach(function (x) { x.classList.toggle('on', x.getAttribute('data-id') === String(c.id)); });
          gtitle.textContent = c.name;
          grid.innerHTML = '<div class="empty">Yükleniyor…</div>';
          A.$('.vtrack', grid.parentNode.parentNode)._off = 0;
          grid.parentNode.style.transform = 'translateY(0)';
          A.loadList(type, c.id, function (err, list) {
            if (!A.alive(entry) || entry.el !== el || shown !== c.id) return;
            grid.innerHTML = '';
            if (err) {
              grid.innerHTML = '<div class="empty">Yüklenemedi: ' + esc(err) + '</div>';
              if (restoreGrid) { restoreGrid = false; focusCategory(c); }
              return;
            }
            if (type !== 'live') list = list.slice().sort(function (a, b) { return b.added - a.added; });
            var total = list.length;
            list = list.slice(0, type === 'live' ? 400 : 240);
            list.forEach(function (it, i) {
              it.catName = c.name;
              if (type === 'live') {
                var logo = A.img(it.poster, 'w92') ? '<span class="lg" data-bg="' + esc(it.poster) + '"></span>' : '<span class="lg ini nt">' + esc(chInitials(it.title)) + '</span>';
                var row = h('div', 'chrow', logo + '<span class="nm nt">' + esc(it.title) + '</span>');
                row.style.width = '1240px';
                A.fc(row, 'g' + it.id, function () { A.playLive(it, list); });
                grid.appendChild(row);
              } else {
                grid.appendChild(posterCard(it, 'g' + it.id, true));
              }
            });
            if (!list.length) grid.innerHTML = '<div class="empty">Bu kategoride içerik yok.</div>';
            if (total > list.length) grid.appendChild(h('div', 'empty', 'İlk ' + list.length + ' / ' + total + ' gösteriliyor · tamamı için Ara'));
            A.lazy();
            if (restoreGrid) {
              restoreGrid = false;
              var e = F.byKey(entry.focusKey);
              if (e) F.set(e); else focusCategory(c);
            }
          });
        }

        A.loadCats(type, function (err, cats) {
          if (!A.alive(entry) || entry.el !== el) return;
          if (err) { catsBox.innerHTML = '<div class="empty" style="padding:30px">Kategoriler alınamadı</div>'; focusCategory(); return; }
          cats.forEach(function (c) {
            var e = h('div', 'cat', esc(c.name));
            e.setAttribute('data-id', c.id);
            A.fc(e, 'cat-' + c.id, function () { showCat(c); F.move('right'); });
            e.onfocusx = function () { clearTimeout(timer); timer = setTimeout(function () { showCat(c); }, 350); };
            catsBox.appendChild(e);
          });
          var start = cats.filter(function (c) { return String(c.id) === String(entry.state.cat); })[0] || cats[0];
          var waitForGrid = restoreGrid && start;
          if (start) showCat(start);
          if (waitForGrid) return; // restore after the grid is populated, even from a synchronous cache hit
          focusCategory(start);
        });
      }
    };
  }
  A.screens['movie-categories'] = browse('movie', 'movies');
  A.screens['series-categories'] = browse('series', 'series');
  A.screens.live = browse('live', 'live');

  // ---------------------------------------------------------------- Movies and series discovery

  var genreColors = {
    Action:'#9d3745', Adventure:'#276d67', Animation:'#69529b', Comedy:'#9c531e', Crime:'#485675',
    Documentary:'#315e70', Drama:'#694760', Family:'#407043', Fantasy:'#584a89', History:'#80572c',
    Horror:'#713147', Kids:'#287088', Music:'#893f79', Mystery:'#424d82', News:'#416778',
    Reality:'#83543c', Romance:'#a2485f', 'Science Fiction':'#3c5b96', Soap:'#894b75',
    'Talk Show':'#846337', Thriller:'#65514d', Sports:'#3c735b', War:'#52623d', Western:'#92572f'
  };

  A.discoveryUI = {
    genreCard: function (type, genre, key, compact) {
      var poster = '';
      (genre.items || []).some(function (item) { poster = A.img(item.poster, 'w342'); return !!poster; });
      var tile = h('div', 'genre-tile' + (compact ? ' compact' : ''),
        '<div class="genre-copy"><div class="genre-name nt">' + esc(genre.name) + '</div>' +
        (compact ? '<div class="genre-type">' + (type === 'movie' ? 'Filmler' : 'Diziler') + '</div>' : '') + '</div>' +
        '<div class="genre-art' + (poster ? '' : ' no-art') + '"' + (poster ? ' data-bg="' + esc(poster) + '"' : '') + '>' +
        (poster ? '' : A.icon[type === 'movie' ? 'film' : 'series']) + '</div>');
      tile.style.backgroundColor = genreColors[genre.name] || '#465d77';
      return A.fc(tile, key, function () { F.set(tile); R.go(type + '-genres', { genre: genre.name }); });
    }
  };

  function discoveryArtwork(art, item, detail, type) {
    detail = detail || {};
    var backdrop = A.img(detail.backdrop, 'w1280') || A.img(item && item.backdrop, 'w1280');
    var poster = A.img(item && item.poster, 'w500');
    var image = h('img', 'discovery-image');
    var fallback = h('div', 'discovery-art-fallback', A.icon[type === 'movie' ? 'film' : 'series']);
    art.appendChild(fallback);
    function noImage() {
      art.classList.add('art-empty');
      image.style.display = 'none';
    }
    image.setAttribute('alt', '');
    var usePoster = !backdrop;
    art.classList.toggle('portrait', usePoster);
    image.onerror = function () {
      if (!usePoster && poster) {
        usePoster = true;
        art.classList.add('portrait');
        image.setAttribute('src', poster);
      } else noImage();
    };
    if (backdrop || poster) {
      art.appendChild(image);
      image.setAttribute('src', backdrop || poster);
    } else noImage();
  }

  function discoveryLanding(type, railKey) {
    return {
      rail: true, railKey: railKey, rowNavigation: true,
      render: function (el, p, entry, restore) {
        entry.waitFocus = true;
        entry.state = entry.state || {};
        var state = entry.state;
        var featureInfo = state.featureInfo || (state.featureInfo = Object.create(null));
        var requested = Object.create(null), detailTimer, focusTimer;
        var items = [], current = 0, catalogReady = false, loadingTouched = false;
        var trace = A.discovery.trace ? A.discovery.trace(type, {restored:restore && state.catalogSnapshot ? 1 : 0}) : null;
        el.innerHTML = '<div class="vs discovery-vs" data-toppad="70"><div class="vtrack discovery-track">' +
          '<div class="discovery-feature"></div><div class="rows"></div></div></div>';
        var feature = A.$('.discovery-feature', el), rows = A.$('.rows', el);

        function alive() { return A.alive(entry) && entry.el === el; }

        function requestFeatureInfo(item) {
          clearTimeout(detailTimer);
          if (type !== 'movie' || !item || (item.backdrop && item.plot) || requested[item.id] || featureInfo[item.id]) return;
          detailTimer = setTimeout(function () {
            if (!alive() || items[current] !== item || !F.cur || !feature.contains(F.cur) || F.cur.getAttribute('data-key') === 'hero-categories') return;
            requested[item.id] = true;
            A.api({ action: 'get_vod_info', vod_id: item.id }, function (err, data) {
              if (err || !data || !data.info || !alive()) return;
              var info = data.info;
              featureInfo[item.id] = { backdrop: Array.isArray(info.backdrop_path) ? info.backdrop_path[0] : info.backdrop_path,
                plot: info.plot || info.description, genre: info.genre };
              if (items[current] === item) showFeature(current);
            });
          }, 500);
        }

        function showFeature(index, status, preferDetails) {
          clearTimeout(detailTimer);
          var item = items[index];
          current = index;
          var focusedKey = F.cur && feature.contains(F.cur) ? F.cur.getAttribute('data-key') : null;
          if (preferDetails && item) focusedKey = 'hero-info';
          if (item) state.heroId = item.id;
          var extra = item && featureInfo[item.id] || {};
          var genre = item && (extra.genre || item.genre);
          if (Array.isArray(genre)) genre = genre.join(', ');
          var meta = item ? [item.year, item.rating ? '★ ' + item.rating : '', genre].filter(Boolean).map(esc).join('<span class="sep"></span>') : '';
          var plot = item && (extra.plot || item.plot);
          feature.innerHTML = '<div class="discovery-art"></div><div class="discovery-copy">' +
            '<h2 class="discovery-latest">' + (type === 'movie' ? 'En yeni filmler' : 'En yeni diziler') + '</h2>' +
            '<h1 class="discovery-title clamp2' + (item ? ' nt' : ' discovery-status') + '">' + esc(item ? item.title : status || 'Yükleniyor…') + '</h1>' +
            (item ? '<div class="meta discovery-meta nt">' + meta + '</div>' + (plot ? '<p class="discovery-plot clamp2 nt">' + esc(plot) + '</p>' : '') : '') +
            '<div class="discovery-actions"></div></div>';
          discoveryArtwork(A.$('.discovery-art', feature), item, extra, type);
          var copy = A.$('.discovery-copy', feature), actions = A.$('.discovery-actions', copy), buttons = [];
          if (item) buttons.push(A.fc(h('span', 'btn discovery-detail', A.icon.info + 'Detaylar'), 'hero-info', function () { A.openItem(item); }));
          buttons.push(A.fc(h('span', 'btn discovery-categories', 'Kategoriler'), 'hero-categories', function () { R.go(type + '-categories'); }));
          var dots;
          if (item) {
            dots = A.fc(h('div', 'dots'), 'hero-dots');
            dots.setAttribute('data-top', '1');
            dots.setAttribute('aria-label', 'Carousel pages ' + (index + 1) + ' / ' + items.length);
            items.forEach(function (it, j) {
              var dot = h('i', j === index ? 'on' : '');
              dot.addEventListener('click', function (e) {
                e.stopPropagation();
                F.set(dots);
                if (j !== current) showFeature(j);
              });
              dots.appendChild(dot);
            });
            dots.onfocusx = function () { requestFeatureInfo(item); };
            dots.onnav = function (dir) {
              if (dir === 'left' || dir === 'right') {
                if (items.length > 1) showFeature((current + (dir === 'left' ? -1 : 1) + items.length) % items.length);
                return true;
              }
              if (dir === 'up') { F.set(F.byKey(state.buttonKey) || buttons[0]); return true; }
              return false;
            };
            copy.appendChild(dots);
          }
          buttons.forEach(function (button, j) {
            button.setAttribute('data-top', '1');
            actions.appendChild(button);
            button.onfocusx = function () {
              state.buttonKey = button.getAttribute('data-key');
              if (state.buttonKey === 'hero-info') requestFeatureInfo(item); else clearTimeout(detailTimer);
            };
            button.onblurx = function () { if (!catalogReady) loadingTouched = true; };
            button.onnav = function (dir) {
              if (!catalogReady) loadingTouched = true;
              if (dir === 'down' && dots) { F.set(dots); return true; }
              if (dir === 'right') { if (buttons[j + 1]) F.set(buttons[j + 1]); return true; }
              if (dir === 'left' && j > 0) { F.set(buttons[j - 1]); return true; }
              return false;
            };
          });
          buttons[0].setAttribute('data-autofocus', '1');
          if (focusedKey) F.set(F.byKey(focusedKey) || buttons[0], { noScroll: true });
        }

        showFeature(0);
        if (!restore) focusTimer = setTimeout(function () { if (alive()) A.restoreFocus(entry, false); }, 0);
        entry.discoveryCleanup = function () { clearTimeout(detailTimer); clearTimeout(focusTimer); if (trace) trace.close(); };
        // Genre tiles read as one wrapped list: Right on the last tile of a
        // row starts the next genre row at its first tile, not at the tile
        // remembered for that row. The final row keeps focus on its last tile.
        function continueToNextGenreRow(dir) {
          if (dir !== 'right') return false;
          var next = A.parentWith(this, 'row');
          next = next && next.nextElementSibling;
          if (next && next.classList.contains('genre-row')) F.set(A.$('.track > .fc', next) || this);
          return true;
        }

        function showCatalog(err, catalog, timing) {
          if (!alive()) return;
          if (trace) trace.catalog(timing);
          clearTimeout(focusTimer);
          var preferDetails = !restore && !loadingTouched && F.cur && feature.contains(F.cur);
          catalogReady = true;
          if (err || !catalog) {
            showFeature(0, 'İçerik yüklenemedi');
          } else {
            state.catalogSnapshot = catalog;
            items = (catalog.latest || []).slice(0, 5);
            var savedIndex = 0;
            items.some(function (item, i) { if (String(item.id) === String(state.heroId)) { savedIndex = i; return true; } return false; });
            showFeature(savedIndex, 'Bu kategoride içerik yok.', preferDetails);
            var picks = (catalog.picks || []).slice(0, 30);
            if (picks.length) rows.appendChild(rowEl(catalog.trending ? (type === 'movie' ? 'Trend filmler' : 'Trend diziler') : 'Son çıkanlardan seçkiler',
              picks.map(function (item) { return posterCard(item, 'pick-' + item.id, true); }), 'discovery-picks'));
            var genres = catalog.genres || [];
            for (var i = 0; i < genres.length; i += 4) {
              var genreCards = genres.slice(i, i + 4).map(function (genre) {
                return A.discoveryUI.genreCard(type, genre, 'genre-' + genre.name, false);
              });
              genreCards[genreCards.length - 1].onnav = continueToNextGenreRow;
              rows.appendChild(rowEl(i ? '' : 'Türe göre göz at', genreCards, 'genre-row' + (i ? ' genre-next' : '')));
            }
          }
          if (!F.cur || !F.cur.offsetParent) A.restoreFocus(entry, restore);
          A.lazy();
          if (trace && !err && catalog) trace.rows();
        }
        if (restore && state.catalogSnapshot) showCatalog(null, state.catalogSnapshot);
        else A.discovery.load(type, showCatalog);
      },
      leave: function (entry) { if (entry.discoveryCleanup) entry.discoveryCleanup(); }
    };
  }

  // ---- Version menu for grouped movie copies in genre results
  // The menu sits in an overlay outside the scrolling page, so nothing clips
  // it. It opens below the poster, or above when there is more room there,
  // and always stays on screen. Longer lists scroll inside the menu.
  var VERSION_ROW = 64, VERSION_HEAD = 84, VERSION_PAD = 14, VERSION_WIDTH = 470, VERSION_GAP = 6, VERSION_SCALE = 1.07;

  // Where the poster will be once any running scroll animation finishes,
  // at the size it keeps while its menu is open.
  function versionAnchor(card) {
    var im = A.$('.im', card) || card, r = im.getBoundingClientRect(), dx = 0, dy = 0;
    var vs = A.parentWith(card, 'vs'), vt = vs && vs.firstElementChild;
    if (vt) dy = (vt._off || 0) - (vt.getBoundingClientRect().top - vs.getBoundingClientRect().top - (vt.offsetTop || 0));
    var hs = A.parentWith(card, 'hs'), track = hs && hs.firstElementChild;
    if (track) dx = (track._off || 0) - (track.getBoundingClientRect().left - hs.getBoundingClientRect().left - (track.offsetLeft || 0));
    var width = (im.offsetWidth || r.width || 0) * VERSION_SCALE, height = (im.offsetHeight || r.height || 0) * VERSION_SCALE;
    var cx = (r.left + r.right) / 2 + (dx || 0), cy = (r.top + r.bottom) / 2 + (dy || 0);
    return {left:cx - width / 2, top:cy - height / 2, bottom:cy + height / 2};
  }

  function placeVersions(panel, list, card, count) {
    var anchor = versionAnchor(card), minTop = 40, maxBottom = 1040, chrome = VERSION_HEAD + VERSION_PAD * 2;
    var below = maxBottom - anchor.bottom - VERSION_GAP, above = anchor.top - VERSION_GAP - minTop;
    var downward = chrome + count * VERSION_ROW <= below || below >= above;
    var rows = Math.max(1, Math.min(count, Math.floor(((downward ? below : above) - chrome) / VERSION_ROW)));
    var height = chrome + rows * VERSION_ROW;
    var top = downward ? anchor.bottom + VERSION_GAP : anchor.top - VERSION_GAP - height;
    top = Math.max(minTop, Math.min(top, maxBottom - height));
    var left = Math.max(150, Math.min(anchor.left, 1920 - 48 - VERSION_WIDTH));
    list.style.height = rows * VERSION_ROW + 'px';
    panel.style.left = Math.round(left) + 'px';
    panel.style.top = Math.round(top) + 'px';
    panel.classList.toggle('above', !downward);
    panel.classList.toggle('scrolls', rows < count);
  }

  function keepVersionVisible(list, option) {
    var view = list.clientHeight || 0, top = option.offsetTop || 0, scroll = list.scrollTop || 0;
    if (!view) return;
    if (top < scroll) list.scrollTop = top;
    else if (top + VERSION_ROW > scroll + view) list.scrollTop = top + VERSION_ROW - view;
    list.classList.toggle('more-above', list.scrollTop > 0);
    list.classList.toggle('more-below', list.scrollTop + view < (list.scrollHeight || 0) - 1);
  }

  // The copy to highlight in a version menu. A copy that advanced most
  // recently in this session, for this account and profile, last worked.
  // Without that, a stored verified alternate for a copy in the group is
  // marked as verified, when all such records agree. Series read only their
  // own session evidence, never movie alternates.
  function versionMark(copies, type) {
    var recent = null, order = 0, worked = type === 'series' ? A.seriesWorkedOrder : A.movieWorkedOrder;
    if (worked) copies.forEach(function (copy) {
      var value = worked(copy);
      if (value > order) { order = value; recent = copy.id; }
    });
    if (recent != null) return {id:recent, recent:true};
    var found = null, conflict = false;
    if (type === 'series' || !A.verifiedMovieSourceId) return null;
    copies.forEach(function (copy) {
      var id = A.verifiedMovieSourceId(copy);
      if (id == null || !copies.some(function (other) { return String(other.id) === String(id); })) return;
      if (found != null && String(found) !== String(id)) conflict = true;
      found = id;
    });
    return found == null || conflict ? null : {id:found, recent:false};
  }

  // The version menu of grouped results, shared by genre pages and Search.
  // decorate(card, result) adds the version count to a card with several
  // copies, and OK or a click opens the menu anchored to it. Choosing a
  // copy opens that exact copy's Details. state keeps the choice per card
  // (versionChoice) and the card whose menu opened Details (versionMenu),
  // so Back can reopen it.
  function versionPicker(type, el, state) {
    var movies = type === 'movie', menu = null;

    function decorate(card, result) {
      card.versionGroup = result;
      card.classList.add('has-versions');
      card.setAttribute('aria-haspopup', 'listbox');
      A.$('.im', card).appendChild(h('span', 'versions-chip nt', esc(result.copies.length + ' versions ▾')));
      card.onok = function () { open(card); };
      return card;
    }

    function close(focusCard) {
      if (!menu) return false;
      var shown = menu;
      menu = null;
      if (shown.overlay.parentNode) shown.overlay.parentNode.removeChild(shown.overlay);
      shown.card.classList.remove('versions-open');
      F.modal = null;
      state.versionMenu = null;
      if (focusCard && el.contains(shown.card)) F.set(shown.card);
      A.lazy();
      return true;
    }

    // A chosen movie copy plays as chosen. A chosen series listing opens
    // its own ordinary Details, episodes and saved progress.
    function choose(key, copy) {
      (state.versionChoice || (state.versionChoice = {}))[key] = copy.id;
      state.versionMenu = key;
      if (movies) R.go('detail', { type: 'movie', id: copy.id, item: copy, pickedCopy: true });
      else R.go('detail', { type: 'series', id: copy.id, item: copy });
    }

    function open(card) {
      close(false);
      var group = card.versionGroup, key = card.getAttribute('data-key');
      var options = A.discovery.versionOptions(group.copies, versionMark(group.copies, type), type);
      var overlay = h('div', 'version-ov'), panel = h('div', 'version-menu'), list = h('div', 'version-list');
      panel.setAttribute('role', 'listbox');
      panel.setAttribute('aria-label', options.length + ' versions of ' + group.item.title);
      panel.appendChild(h('div', 'version-head', '<div class="version-title nt">' + esc(group.item.title) + '</div>' +
        '<div class="version-count nt">' + esc(options.length + ' versions') + '</div>'));
      var buttons = options.map(function (option, i) {
        // The copy number stays visible when a long label is cut short.
        var name = option.copy ? option.label.slice(0, -option.copy.length) : option.label;
        var button = A.fc(h('div', 'version-opt' + (option.detail ? ' detailed' : '') + (option.tag ? ' last' : '') + (option.prerelease ? ' camera' : ''),
          '<span class="version-label nt"><span class="version-name">' + esc(name) + '</span>' +
          (option.copy ? '<span class="version-copy">' + esc(option.copy) + '</span>' : '') + '</span>' +
          (option.detail ? '<span class="version-detail nt">' + esc(option.detail) + '</span>' : '') +
          (option.tag ? '<span class="version-tag nt">' + esc(option.tag) + '</span>' : '')),
          'version-' + option.item.id, function () { choose(key, option.item); });
        button.setAttribute('role', 'option');
        button.onnav = function (dir) {
          var next = dir === 'up' ? buttons[i - 1] : dir === 'down' ? buttons[i + 1] : null;
          if (next) F.set(next);
          return true;
        };
        button.onfocusx = function () { keepVersionVisible(list, button); };
        list.appendChild(button);
        return button;
      });
      panel.appendChild(list);
      overlay.appendChild(panel);
      // Pointer: a click outside the menu dismisses it.
      overlay.addEventListener('click', function (e) { if (e.target === overlay) close(true); }, false);
      el.appendChild(overlay);
      card.classList.add('versions-open');
      placeVersions(panel, list, card, buttons.length);
      menu = {overlay:overlay, card:card};
      state.versionMenu = key;
      F.modal = panel;
      var chosen = (state.versionChoice || {})[key], target = buttons[0];
      options.forEach(function (option, i) { if (chosen != null && String(option.item.id) === String(chosen)) target = buttons[i]; });
      F.set(target);
    }

    return {decorate:decorate, open:open, close:close, card:function () { return menu ? menu.card : null; }};
  }

  function discoveryGenre(type, railKey) {
    return {
      rail: true, railKey: railKey, rowNavigation: true,
      render: function (el, p, entry, restore) {
        entry.waitFocus = true;
        entry.state = entry.state || {};
        var state = entry.state;
        el.innerHTML = '<div class="vs discovery-vs" data-toppad="60"><div class="vtrack discovery-track genre-results">' +
          '<div class="genre-results-head"><h2>' + (type === 'movie' ? 'Filmler' : 'Diziler') + '</h2><h1 class="t-xl nt">' + esc(p.genre) + '</h1></div>' +
          '<div class="rows"></div><div class="genre-status">Yükleniyor…</div></div></div>';
        var rows = A.$('.rows', el), status = A.$('.genre-status', el), vtrack = A.$('.vtrack', el), items = [], shown = 0, moreRow;
        function alive() { return A.alive(entry) && entry.el === el; }

        // One card per film or show. Its first copy keeps the ranked
        // position and artwork; OK on a card with copies opens the menu.
        var picker = versionPicker(type, el, state);
        function resultCard(result) {
          var card = posterCard(result.item, 'genre-item-' + result.item.id, true);
          return result.copies.length > 1 ? picker.decorate(card, result) : card;
        }
        entry.closeVersions = function () { return picker.close(true); };

        // Return to the same scroll position, without animating, then to
        // the open menu and chosen version if Details was opened from it.
        function restoreView() {
          var offset = state.scrollOff, kept = typeof offset === 'number' && isFinite(offset) && offset < 0;
          if (kept) {
            var transition = vtrack.style.transition;
            vtrack.style.transition = 'none';
            vtrack._off = offset;
            vtrack.style.transform = 'translateY(' + offset + 'px)';
            vtrack.getBoundingClientRect();
            vtrack.style.transition = transition || '';
          }
          // The saved position already showed the focused card.
          var card = state.versionMenu && F.byKey(state.versionMenu);
          if (card && card.versionGroup) {
            F.set(card, { noScroll: kept });
            picker.open(card);
            return;
          }
          state.versionMenu = null;
          card = F.byKey(entry.focusKey);
          if (card) F.set(card, { noScroll: kept });
        }

        function appendPage(limit) {
          if (moreRow) { rows.removeChild(moreRow); moreRow = null; }
          var first;
          for (var i = shown; i < limit; i += 8) {
            var cards = items.slice(i, Math.min(i + 8, limit)).map(resultCard);
            if (!first) first = cards[0];
            rows.appendChild(rowEl('', cards, 'discovery-result-row'));
          }
          shown = state.shown = limit;
          if (shown < items.length) {
            var more = A.fc(h('span', 'btn', 'Daha fazla göster'), 'genre-more', function () {
              var next = appendPage(Math.min(shown + 48, items.length));
              if (next) F.set(next);
              A.lazy();
            });
            moreRow = rowEl('', [more], 'discovery-more-row');
            rows.appendChild(moreRow);
          }
          return first;
        }
        function showItems(err, snapshot) {
          if (!alive()) return;
          if (!snapshot || !snapshot.length) {
            status.textContent = err ? 'İçerik yüklenemedi' : 'Tür bulunamadı';
            F.set(F.byKey('rail-' + railKey));
            return;
          }
          status.classList.add('hidden');
          items = state.genreSnapshot = snapshot;
          appendPage(Math.min(state.shown || 48, items.length));
          if (restore) restoreView();
          if (!F.cur || !F.cur.offsetParent) A.restoreFocus(entry, restore);
          A.lazy();
          if (trace) trace.rows();
        }
        var trace = A.discovery.trace ? A.discovery.trace(type, {genre:1, restored:restore && state.genreSnapshot ? 1 : 0}) : null;
        entry.genreTrace = trace;
        if (restore && state.genreSnapshot) showItems(null, state.genreSnapshot);
        else A.discovery.load(type, function (err, catalog, timing) {
          // The catalog arrived; grouping is timed on its own, before render.
          if (trace && alive()) trace.catalog(timing);
          var genre = !err && catalog && (catalog.genres || []).filter(function (group) { return group.name === p.genre; })[0];
          // Group the ranked list before pagination so every page holds
          // whole films or shows and each keeps its best-ranked position.
          // Copies come from every eligible listing of this type already loaded.
          var results = genre && genre.items, grouping = {};
          if (results) results = A.discovery.genreVersions ? A.discovery.genreVersions(catalog, results, type, grouping) :
            results.map(function (item) { return {item:item, copies:[item]}; });
          if (trace && alive() && results) {
            trace.grouped({versionIndexMs:grouping.indexMs, groupMs:grouping.groupMs, genreEntries:genre.items.length, cards:results.length});
          }
          showItems(err, results);
        });
      },
      onKey: function (k, e, entry) {
        return (k === A.KEY.BACK || k === A.KEY.ESC) && !!entry.closeVersions && entry.closeVersions();
      },
      leave: function (entry) {
        var vtrack = entry.el && A.$('.vtrack', entry.el);
        if (vtrack && entry.state) entry.state.scrollOff = vtrack._off || 0;
        if (entry.genreTrace) entry.genreTrace.close();
      }
    };
  }

  A.screens.movies = discoveryLanding('movie', 'movies');
  A.screens.series = discoveryLanding('series', 'series');
  A.screens['movie-genres'] = discoveryGenre('movie', 'movies');
  A.screens['series-genres'] = discoveryGenre('series', 'series');

  // ---------------------------------------------------------------- listem

  A.screens.mylist = {
    rail: true,
    render: function (el) {
      var favs = A.fav.list();
      el.innerHTML = '<div class="vs" style="left:150px; top:0; width:1770px; height:1080px;" data-toppad="60"><div class="vtrack" style="padding-left:40px">' +
        '<h1 class="t-l" style="margin:60px 0 30px">Listem</h1><div class="grid"></div></div></div>';
      var grid = A.$('.grid', el);
      if (!favs.length) grid.innerHTML = '<div class="empty">Listen boş. Bir film ya da dizinin detayında kalp düğmesine basarak ekleyebilirsin.</div>';
      favs.forEach(function (f) { grid.appendChild(favoriteCard(f, true)); });
    }
  };

  // ---------------------------------------------------------------- arama

  var searchIndex = null;
  A.clearSearchIndex = function () { searchIndex = null; };
  function loadIndex(cb) {
    if (!searchIndex || searchIndex.account !== A.creds) searchIndex = {account:A.creds, movie:null, series:null, live:null, pending:false, waiters:[]};
    var state = searchIndex;
    if (state.movie && state.series && state.live) { cb(state, false, false); return; }
    state.waiters.push(cb);
    if (state.pending) { cb(state, false, true); return; }
    state.pending = true;
    var types = ['movie', 'series', 'live'], i = 0;
    function progress() { state.waiters.slice().forEach(function (f) { f(state, false, true); }); }
    progress();
    (function next() {
      if (state !== searchIndex || state.account !== A.creds) return;
      if (i >= types.length) {
        var waiters = state.waiters;
        state.pending = false;
        state.waiters = [];
        var failed = !(state.movie && state.series && state.live);
        waiters.forEach(function (f) { f(state, failed, false); });
        return;
      }
      var t = types[i++];
      if (state[t]) { next(); return; }
      if (t !== 'live') {
        A.discovery.load(t, function (err, catalog) {
          if (!err && state === searchIndex && state.account === A.creds) { state[t] = catalog; progress(); }
          next();
        });
        return;
      }
      A.loadCats('live', function (err, categories) {
        if (state !== searchIndex || state.account !== A.creds) return;
        if (err) { next(); return; }
        var names = Object.create(null);
        (categories || A.cats.live || []).forEach(function (c) { names[c.id] = c.name; });
        A.loadList('live', null, function (error, list) {
          if (state !== searchIndex || state.account !== A.creds) return;
          if (!error && list) {
            list.forEach(function (it) { it.catName = names[it.cat] || ''; it.searchName = A.norm(it.title); });
            state.live = list;
            A.dropCache('get_live_streams', true);
            progress();
          }
          next();
        });
      });
    })();
  }

  // Where a title matches the query: 0 at its start, 1 at the start of a
  // later word, 2 inside a word, -1 nowhere.
  function searchRank(item, q) {
    var n = item.searchName || A.norm(item.title), p = n.indexOf(q);
    return p < 0 ? -1 : p === 0 ? 0 : n.charAt(p - 1) === ' ' ? 1 : 2;
  }

  function searchIn(list, q) {
    var starts = [], words = [], contains = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i], rank = searchRank(item, q);
      if (rank < 0) continue;
      if (rank === 0) starts.push(item);
      else if (rank === 1) { if (words.length < 30) words.push(item); }
      else if (contains.length < 30) contains.push(item);
      if (starts.length >= 30) break;
    }
    return starts.concat(words, contains).slice(0, 30);
  }

  // Movie hits as whole films, grouped before the 30-result limit with the
  // index genre pages use, in the same relevance and catalog order. The
  // last grouping's timings and card count, numbers only, stay in
  // window.__velvoSearchGrouping for diagnosis.
  function searchMovies(catalog, q) {
    if (!A.discovery.searchVersions) return searchIn(catalog.items, q).map(function (item) { return {item:item, copies:[item]}; });
    var timing = {}, results = A.discovery.searchVersions(catalog, 'movie', function (item) { return searchRank(item, q); }, 30, timing);
    if (typeof window !== 'undefined') window.__velvoSearchGrouping = {versionIndexMs:timing.indexMs == null ? null : Math.round(timing.indexMs * 10) / 10,
      groupMs:Math.round(timing.groupMs * 10) / 10, cards:results.length};
    return results;
  }

  A.screens.search = {
    rail: true,
    render: function (el, p, entry, restore) {
      entry.state = entry.state || { q: '' };
      var state = entry.state;
      // Details opened from a version menu leaves that menu's card to restore.
      var restoreResults = restore !== false && (/^r-/.test(entry.focusKey || '') || !!state.versionMenu) && state.q.trim().length >= 2;
      if (restoreResults) entry.waitFocus = true;
      else state.versionMenu = null;
      el.innerHTML = '<div class="kbdpanel"><div class="sfield">' +
        '<div class="search-display"></div><input class="search-native hidden nt" type="text" maxlength="160" autocomplete="off">' +
        '</div><div class="search-voice"></div><div class="keys"></div>' +
        '<div class="dim" style="margin-top:22px; font-size:24px;">Film, dizi ve kanal adlarını veya türleri ara.</div></div>' +
        '<div class="vs" style="left:840px; top:0; width:1080px; height:1080px;" data-toppad="40"><div class="vtrack" style="padding-left:20px"><div class="results" style="padding-top:64px"></div></div></div>';
      var field = A.$('.search-display', el), input = A.$('.search-native', el);
      var keys = A.$('.keys', el), results = A.$('.results', el), timer = null, composing = false;
      var editing = false, picker = versionPicker('movie', el, state);
      entry.closeVersions = function () { return picker.close(true); };
      input.placeholder = A.t('Ara');
      input.setAttribute('aria-label', A.t('Ara'));

      function drawField() {
        field.innerHTML = (entry.state.q ? '<span class="nt">' + esc(entry.state.q) + '</span>' : '<span class="ph">' + A.t('Ara') + '</span>') + '<span class="cur"></span>';
      }
      function updateQuery(query) {
        query = query.slice(0, 160);
        if (query === entry.state.q) return;
        entry.state.q = query;
        state.versionMenu = null;
        if (input.value !== query) input.value = query;
        drawField();
        clearTimeout(timer);
        timer = setTimeout(refresh, 250);
      }
      function type(ch) {
        if (editing) input.blur();
        updateQuery(ch === 'del' ? entry.state.q.slice(0, -1) : ch === 'clr' ? '' : entry.state.q + ch);
      }
      function readInput() {
        // webOS can commit dictation after reporting the keyboard closed.
        if (!composing && A.alive(entry) && entry.el === el) updateQuery(input.value);
      }
      var voice = A.fc(h('button', 'search-voice-button', A.t('Sesle ara')), 'search-voice', function () {
        if (!editing) {
          input.value = entry.state.q;
          editing = true;
          input.classList.remove('hidden');
          field.classList.add('hidden');
        }
        input.focus();
        input.select();
      });
      voice.type = 'button';
      var voiceBar = A.$('.search-voice', el);
      voiceBar.appendChild(voice);
      voiceBar.appendChild(h('span', 'search-voice-hint', A.t('TV klavyesi açılınca mikrofon düğmesini basılı tut.')));
      input.addEventListener('input', readInput);
      input.addEventListener('change', readInput);
      input.addEventListener('compositionstart', function () { composing = true; });
      input.addEventListener('compositionend', function () { composing = false; readInput(); });
      input.addEventListener('blur', function () {
        composing = false;
        readInput();
        editing = false;
        input.classList.add('hidden');
        field.classList.remove('hidden');
      });
      input.addEventListener('keydown', function (e) {
        if (e.keyCode === A.KEY.ENTER && !composing) {
          e.preventDefault(); e.stopPropagation(); input.blur();
          clearTimeout(timer);
          refresh();
        }
      });
      // Where the focused result sits on screen, kept when Details opens.
      // Rows may come back in another order once every catalog has loaded,
      // so the card's own position is kept rather than the scroll offsets.
      // Back draws the query as it stands, so a pending refresh is dropped.
      entry.saveView = function () {
        clearTimeout(timer);
        var card = picker.card() || (F.cur && el.contains(F.cur) && /^r-/.test(F.cur.getAttribute('data-key') || '') ? F.cur : null);
        var vtrack = A.$('.vtrack', el), track = card && A.parentWith(card, 'track');
        state.view = card && track ? {key:card.getAttribute('data-key'),
          top:distance(vtrack, A.parentWith(card, 'row') || card, 'top') + (vtrack._off || 0),
          left:distance(track, card, 'left') + (track._off || 0)} : null;
      };
      // Distance from a track's own origin, whatever its scroll or animation.
      function distance(track, node, side) {
        return node.getBoundingClientRect()[side] - track.getBoundingClientRect()[side];
      }
      function placeAt(track, offset, axis) {
        offset = Math.min(0, offset);
        var transition = track.style.transition;
        track.style.transition = 'none';
        track._off = offset;
        track.style.transform = (axis === 'y' ? 'translateY(' : 'translateX(') + offset + 'px)';
        track.getBoundingClientRect();
        track.style.transition = transition || '';
      }
      // The card a version menu opened Details from, or, if results now
      // have another card first, the card holding the chosen copy.
      function menuCard(key) {
        var card = F.byKey(key), chosen = (state.versionChoice || {})[key];
        if (card && card.versionGroup) return card;
        if (chosen == null) return null;
        card = A.$$('.pc.has-versions', results).filter(function (c) {
          return c.versionGroup.copies.some(function (copy) { return String(copy.id) === String(chosen); });
        })[0] || null;
        if (card) state.versionChoice[card.getAttribute('data-key')] = chosen;
        return card;
      }
      // Back from Details: the same card at the same place on screen, and
      // its version menu on the chosen copy when Details came from it.
      function restoreView() {
        var key = state.versionMenu, card = key ? menuCard(key) : null, view = state.view;
        state.versionMenu = null;
        if (!card) card = F.byKey(entry.focusKey);
        var kept = !!(card && view && (view.key === key || view.key === card.getAttribute('data-key')));
        var track = kept && A.parentWith(card, 'track'), vtrack = A.$('.vtrack', el);
        kept = !!track;
        if (kept) {
          placeAt(vtrack, view.top - distance(vtrack, A.parentWith(card, 'row') || card, 'top'), 'y');
          placeAt(track, view.left - distance(track, card, 'left'), 'x');
        }
        if (card && card.versionGroup && key) {
          F.set(card, { noScroll: kept });
          picker.open(card);
        } else if (kept) F.set(card, { noScroll: true });
        else A.restoreFocus(entry, true);
      }

      // Results for a new query start at the top. They replace every card, so
      // an open version menu closes and focus on a card or in that menu moves
      // to the keyboard. A view still waiting to be restored is out of date.
      function refresh() {
        if (!A.alive(entry) || entry.el !== el) return;
        restoreResults = entry.waitFocus = false;
        var closed = picker.close(false);
        if (!F.cur || results.contains(F.cur) || closed && !el.contains(F.cur)) F.first();
        placeAt(A.$('.vtrack', el), 0, 'y');
        run();
      }

      var querySerial = 0;
      function run() {
        var serial = ++querySerial;
        var q = A.norm(entry.state.q.trim());
        if (q.length < 2) { results.innerHTML = '<div class="empty">En az 2 harf yaz.</div>'; return; }
        results.innerHTML = '';
        var drawn = {}, any = false, genreRow = null, loading = null;
        loadIndex(function (ix, failed, pending) {
          if (!A.alive(entry) || entry.el !== el || querySerial !== serial || A.norm(entry.state.q.trim()) !== q) return;
          var genreCards = [];
          ['movie','series'].forEach(function (type) {
            if (!ix[type] || drawn[type]) return;
            A.discovery.matchGenres(ix[type], q).forEach(function (genre) {
              genreCards.push(A.discoveryUI.genreCard(type, genre, 'r-genre-' + type + '-' + genre.name, true));
            });
          });
          if (genreCards.length) {
            any = true;
            if (!genreRow) {
              genreRow = rowEl('Türler', genreCards, 'genre-search-row');
              A.$('.hs', genreRow).setAttribute('data-lpad', '0');
              results.appendChild(genreRow);
            } else {
              var track = A.$('.track', genreRow);
              genreCards.forEach(function (card) { track.appendChild(card); });
            }
          }
          [['series','Diziler'], ['movie','Filmler'], ['live','Canlı TV']].forEach(function (g) {
            var type = g[0];
            if (!ix[type] || drawn[type]) return;
            drawn[type] = true;
            var movies = type === 'movie';
            var matches = movies ? searchMovies(ix.movie, q) : searchIn(type === 'live' ? ix.live : ix[type].items, q);
            if (!matches.length) return;
            any = true;
            var row = rowEl(g[1] + ' · ' + matches.length, matches.map(function (it) {
              if (movies) {
                var card = posterCard(it.item, 'r-movie' + it.item.id, true);
                return it.copies.length > 1 ? picker.decorate(card, it) : card;
              }
              if (it.type === 'live') {
                var c = h('div', 'pc sm', '<div class="im" style="background-size:contain; background-color:#1b1d23"' + (A.img(it.poster, 'w185') ? ' data-bg="' + esc(it.poster) + '"' : '') + '></div><div class="pt nt">' + esc(it.title) + '</div><div class="pm nt">' + esc(it.catName) + '</div>');
                return A.fc(c, 'r-' + it.type + it.id, function () { A.playLive(it); });
              }
              return posterCard(it, 'r-' + it.type + it.id, true);
            }));
            row.style.height = '410px';
            A.$('.hs', row).setAttribute('data-lpad', '0');
            results.appendChild(row);
          });
          if (!any && pending && !loading) { loading = h('div', 'empty', 'Arşiv hazırlanıyor… (ilk aramada birkaç saniye sürer)'); results.appendChild(loading); }
          if (loading && (any || !pending)) { results.removeChild(loading); loading = null; }
          if (!pending && !any && !failed) results.innerHTML = '<div class="empty">"' + esc(entry.state.q) + '" için sonuç yok.</div>';
          if (!pending && failed) results.appendChild(h('div', 'empty', 'Bazı sonuçlar yüklenemedi.'));
          if (restoreResults && (!pending || F.byKey(state.versionMenu || entry.focusKey))) { restoreResults = false; entry.waitFocus = false; restoreView(); }
          A.lazy();
        });
      }

      buildKeyboard(keys, type);
      drawField();
      if (entry.state.q) run(); else results.innerHTML = '<div class="empty">Kumandayla harfleri seçip OK\'a bas.</div>';
      A.$('.key', keys).setAttribute('data-autofocus', '1');
      loadIndex(function () { }); // arşivi arka planda hazırla
    },
    onKey: function (k, e, entry) {
      // Back and Escape close an open version menu first.
      if ((k === A.KEY.BACK || k === A.KEY.ESC) && entry.closeVersions && entry.closeVersions()) return true;
      // kumandadaki geri tuşu harf siler, alan boşsa ekrandan çıkar
      if ((k === A.KEY.BACK || k === A.KEY.BACKSPACE) && entry.state.q && F.cur && A.parentWith(F.cur, 'kbdpanel')) {
        F.byKey('k-del').onok();
        return true;
      }
      return false;
    },
    leave: function (entry) {
      if (entry.saveView) entry.saveView();
    }
  };

  // ---------------------------------------------------------------- ayarlar

  // Ses/altyazı tercih seçenekleri: TV dili, İngilizce, Orijinal/Kapalı (+ şu an seçili olan)
  function langOpts(cur, codes) {
    var out = [], seen = {};
    codes.concat([cur]).forEach(function (c) {
      if (!c || seen[c]) return;
      seen[c] = 1;
      out.push([c, c === 'en-hi' ? 'Önce İngilizce, sonra Hintçe' : c === 'orig' ? 'Orijinal' : c === 'off' ? 'Kapalı' : A.langName(c)]);
    });
    return out;
  }

  function segRow(label, hint, opts, get, set, key, ntFrom) {
    var row = h('div', 'setrow', '<div class="lb"><div>' + esc(label) + '</div>' + (hint ? '<small>' + esc(hint) + '</small>' : '') + '</div><div class="ctl"><div class="seg"></div></div>');
    var seg = A.$('.seg', row);
    function draw() {
      seg.innerHTML = opts.map(function (o, i) {
        var cls = (o[0] === get() ? 'on' : '') + (ntFrom != null && i >= ntFrom ? ' nt' : '');
        return '<span' + (cls.trim() ? ' class="' + cls.trim() + '"' : '') + '>' + esc(o[1]) + '</span>';
      }).join('');
    }
    function shift(d) {
      var idx = 0;
      for (var i = 0; i < opts.length; i++) if (opts[i][0] === get()) idx = i;
      idx = (idx + d + opts.length) % opts.length;
      set(opts[idx][0]);
      draw();
    }
    draw();
    A.fc(row, key, function () { shift(1); }, { onnav: function (d) { if (d === 'left' || d === 'right') { shift(d === 'left' ? -1 : 1); return true; } return false; } });
    return row;
  }
  function toggleRow(label, hint, get, set, key) {
    var row = h('div', 'setrow', '<div class="lb"><div>' + esc(label) + '</div>' + (hint ? '<small>' + esc(hint) + '</small>' : '') + '</div><div class="ctl"><span class="toggle"><i></i></span></div>');
    var t = A.$('.toggle', row);
    function draw() { t.classList.toggle('on', !!get()); }
    draw();
    A.fc(row, key, function () { set(!get()); draw(); });
    return row;
  }

  // Ekranın ortasında açılan seçenek penceresi (Geri ile kapanır)
  var sheetClose = null;
  function sheet(title, actions) {
    var root = R.top().el, prev = F.cur;
    var ov = h('div', 'sheet-ov'), box = h('div', 'sheet');
    box.appendChild(h('div', 'ph2', esc(title)));
    function close() {
      if (ov.parentNode) ov.parentNode.removeChild(ov);
      F.modal = null;
      sheetClose = null;
      if (prev && prev.parentNode) F.set(prev);
    }
    actions.forEach(function (a, i) {
      box.appendChild(A.fc(h('div', 'opt', esc(a[0])), 'sh' + i, function () { close(); if (a[1]) a[1](); }));
    });
    ov.appendChild(box);
    root.appendChild(ov);
    sheetClose = close;
    F.modal = box;
    F.set(A.$('.fc', box));
  }

  A.screens.settings = {
    rail: true,
    onKey: function (k) {
      if ((k === A.KEY.BACK || k === A.KEY.ESC) && sheetClose) { sheetClose(); return true; }
      return false;
    },
    leave: function (entry) { if (entry.stopPairing) entry.stopPairing(); },
    render: function (el, p, entry) {
      entry.state = entry.state || { tab: 'lang' };
      el.innerHTML = '<div class="side"><h2 class="t-l">Ayarlar</h2><div class="menu" style="padding-top:10px"></div></div>' +
        '<div class="vs" style="left:640px; top:0; width:1240px; height:1080px;" data-toppad="150"><div class="vtrack" style="padding:60px 40px 80px 0">' +
        '<h2 class="t-l ttl" style="margin:0 0 30px 30px"></h2><div class="panel"></div></div></div>';
      var menu = A.$('.menu', el), panel = A.$('.panel', el), ttl = A.$('.ttl', el), vt = A.$('.vs .vtrack', el);
      var tabs = [['profile', 'Profil'], ['lang', 'Dil ve altyazı'], ['subs', 'Altyazı görünümü'], ['home', 'Ana sayfa'],
        ['ratings', 'Film puanları']].concat(A.sceneFacts ? [['facts', 'Sahne bilgisi']] : [], [['account', 'IPTV hesabı'], ['about', 'Hakkında']]);

      // Pairing with the Mac that finds scene facts, for this TV, and what
      // may go to the cloud from there, for this profile. A pairing that is
      // left before it is done stores nothing.
      var pairing = null;
      function stopPairing() { if (pairing) pairing(); pairing = null; }
      entry.stopPairing = stopPairing;
      function drawFacts(focusKey) {
        var S = A.sceneFacts, mac = S.companion(), disclosure = mac && mac.disclosure;
        stopPairing();
        panel.innerHTML = '';
        panel.appendChild(h('p', 'empty', 'Duraklatılan film ya da bölüm için birkaç kaynaklı bilgi gösterir. Kendi Mac\'inde çalışan ayrı bir hizmet gerekir. Kurulum: companion/scene-facts/README.md'));
        if (!S.supported()) { panel.appendChild(h('p', 'empty', S.problem('unsupported'))); return; }
        panel.appendChild(h('p', 'empty', 'Bağlantı şifrelidir ve yalnızca Mac geçerli bir sertifika gösterirse kurulur. Sertifika yoksa bu özellik kullanılamaz.'));
        var form = h('div', 'ratings-form'), status = h('p', 'dim nt');
        status.setAttribute('role', 'status');
        status.textContent = mac ? A.t('Eşleştirilen Mac:') + ' ' + mac.name + ' · ' + mac.address : A.t('Mac eşleştirilmedi');
        form.appendChild(status);
        function field(label, key, length) {
          var input = h('input', 'sub-api-input');
          input.type = 'text';
          input.setAttribute('inputmode', key === 'facts-code' ? 'numeric' : key === 'facts-address' ? 'decimal' : 'text');
          input.setAttribute('autocapitalize', 'off');
          input.setAttribute('spellcheck', 'false');
          input.setAttribute('autocomplete', 'off');
          input.setAttribute('maxlength', length);
          input.setAttribute('aria-label', A.t(label));
          form.appendChild(h('label', '', esc(label)));
          form.appendChild(A.fc(input, key));
          return input;
        }
        // The focus of the page follows the remote, as screen readers need. Not
        // on the text fields: there it would open the keyboard before OK.
        function action(node) { node.setAttribute('role', 'button'); return S.reachable(node); }
        if (mac) {
          form.appendChild(action(btn('', 'Eşleştirmeyi kaldır', 'facts-unpair', function () { S.unpair(); drawFacts('facts-address'); })));
        } else {
          var address = field('Mac adresi', 'facts-address', '21'), name = field('Sertifikadaki ad', 'facts-name', '253');
          var ca = field('Kendi CA sertifikan (base64), genel sertifikada boş', 'facts-ca', '8192'), read = h('p', 'dim nt'), code = field('Mac\'te görünen 8 haneli kod', 'facts-code', '9');
          // For comparing a long value with what the Mac printed. The value
          // can also be set by developer tools, which announces nothing, so
          // it is read again on the way to the button.
          var describe = function () {
            var value = S.parseCa(ca.value);
            read.textContent = value === '' ? '' : value === null ? A.t('Bu, tek bir CA sertifikası değil.') : A.t('Karakter:') + ' ' + value.length + ' · ' + A.t('Son 8:') + ' ' + value.slice(-8);
          };
          form.insertBefore(read, ca.nextSibling);
          ca.addEventListener('input', describe, false);
          ca.addEventListener('blur', describe, false);
          var go = action(btn('', 'Eşleştir', 'facts-pair', function () {
            if (pairing) return;
            describe();
            status.textContent = A.t('Eşleştiriliyor…');
            var answered = false, cancel = S.pair({address: address.value, name: name.value, ca: ca.value, code: code.value}, function (error) {
              answered = true;
              pairing = null;
              if (!A.alive(entry) || !panel.contains(form)) return;
              if (!error) { A.toast('Eşleştirildi'); drawFacts('facts-research'); return; }
              status.textContent = A.t({address: 'Ev ağındaki bir adres yaz, ör. 192.168.1.20', name: 'Sertifikadaki adı yaz, ör. mac.home.arpa', ca: 'Bu, tek bir CA sertifikası değil.',
                code: 'Kod yanlış ya da süresi dolmuş.', certificate: 'Mac\'in sertifikası doğrulanamadı. Adı, CA\'yı ve süresini denetle.'}[error] || S.problem(error));
            });
            if (!answered) pairing = cancel;
          }, 'acc')), focus = go.onfocusx;
          go.onfocusx = function () { describe(); focus(); };
          form.appendChild(go);
        }
        panel.appendChild(form);
        if (mac && !disclosure) panel.appendChild(h('p', 'empty', 'Web araması Mac\'te kapalı. Yalnızca Mac notları kullanılır.'));
        if (disclosure) {
          var now = function () { return S.consent(mac) || {research: false, frame: false, dialogue: false, keep: false}; };
          var allow = function (name, key) {
            return function (on) {
              var next = now();
              next[name] = on;
              if (!S.saveConsent(mac, next)) { drawFacts('facts-research'); return; }
              if (name === 'research' || name === 'frame' && (S.canKeep(mac) || disclosure.preview) || name === 'keep' && disclosure.video) drawFacts(key); // others depend on it
            };
          };
          var permission = function (label, hint, name, key) {
            var save = allow(name, key), row = toggleRow(label, hint, function () { return now()[name]; }, function (on) { save(on); mark(); }, key);
            function mark() { row.setAttribute('aria-checked', String(!!now()[name])); }
            row.classList.add('tall');
            row.setAttribute('role', 'switch');
            row.setAttribute('aria-label', A.t(label) + '. ' + hint);
            mark();
            S.reachable(row);
            panel.appendChild(row);
          };
          panel.appendChild(h('div', 'ph2', 'Bu profil için izinler'));
          if (disclosure.local) {
            panel.appendChild(h('p', 'empty', S.LOCAL.about));
            permission(S.LOCAL.frame, S.frameNote(disclosure), 'frame', 'facts-frame');
            if (now().frame && S.canKeep(mac)) permission(S.KEEP, A.t(S.KEEP_NOTE), 'keep', 'facts-keep');
            if (now().keep && S.canKeep(mac) && disclosure.video) permission(S.VIDEO, A.t(S.VIDEO_NOTE), 'video', 'facts-video');
            if (now().frame && disclosure.preview) permission(S.LOCAL.preview, A.t(S.LOCAL.previewNote), 'preview', 'facts-preview');
          } else if (disclosure.web) permission(S.WIKIDATA.allow, A.t(S.WIKIDATA.about), 'research', 'facts-research');
          else permission('Web araması', A.t('Yapımın adı, yılı, IMDb numarası ve bölümü Mac\'ine gider. Mac adı, yılı, bölümü ve sahneden tanınan bir sözcüğü şu hizmette arar:') + ' ' + disclosure.search,
            'research', 'facts-research');
          if (disclosure.web) {
            if (now().research && disclosure.analysis) permission(S.LOCAL.frame, S.frameNote(disclosure), 'frame', 'facts-frame');
            if (now().frame && S.canKeep(mac)) permission(S.KEEP, A.t(S.KEEP_NOTE), 'keep', 'facts-keep');
            if (now().keep && S.canKeep(mac) && disclosure.video) permission(S.VIDEO, A.t(S.VIDEO_NOTE), 'video', 'facts-video');
          } else if (now().research) {
            permission('Altyazı satırları', A.t('En çok iki satır Mac\'ine gider ve orada kalır. Yalnızca "köprü" gibi tek bir sözcük aranabilir.'), 'dialogue', 'facts-dialogue');
            if (disclosure.analysis) permission('Sahne görüntüsü', A.t('Mac üzerinden şuna gönderilir:') + ' ' + disclosure.analysis + '. ' + A.t('Bu TV\'de okunamayabilir. Saklanmaz.'),
              'frame', 'facts-frame');
            if (now().frame && S.canKeep(mac)) permission(S.KEEP, A.t(S.KEEP_NOTE), 'keep', 'facts-keep');
          }
        }
        if (focusKey) F.set(F.byKey(focusKey) || F.byKey('facts-frame') || F.byKey('facts-unpair') || F.byKey('facts-address'));
      }

      function saveRows(rows) {
        A.prefs.homeRows = rows.map(function (r) { return { type: r.type, id: r.cat.id }; });
        A.savePrefs();
      }

      function drawHomeRows(focusKey) {
        panel.innerHTML = '';
        panel.appendChild(h('div', 'empty', 'Ana sayfada hangi kategorilerin hangi sırayla görüneceğini seç. Bir rafın üzerinde OK\'a basınca taşıyabilir ya da kaldırabilirsin.'));
        var rows = A.homeRows();
        panel.appendChild(h('div', 'ph2', 'Ana sayfada · ' + rows.length + ' raf'));
        rows.forEach(function (r, i) {
          var row = h('div', 'setrow', '<div class="lb"><div class="nt">' + (i + 1) + '. ' + esc(r.cat.name) + '</div><small>' + (r.type === 'series' ? 'Dizi' : 'Film') + '</small></div><div class="ctl dim" style="font-size:23px; padding-top:20px">OK: düzenle</div>');
          var key = 'hr-' + r.type + r.cat.id;
          A.fc(row, key, function () {
            function move(d) {
              var j = i + d;
              if (j < 0 || j >= rows.length) return;
              var t = rows[i]; rows[i] = rows[j]; rows[j] = t;
              saveRows(rows);
              drawHomeRows(key);
            }
            sheet(r.cat.name, [
              ['Yukarı taşı', function () { move(-1); }],
              ['Aşağı taşı', function () { move(1); }],
              ['Ana sayfadan kaldır', function () { rows.splice(i, 1); saveRows(rows); A.toast(r.cat.name + ' kaldırıldı'); drawHomeRows(); }],
              ['Vazgeç', null]
            ]);
          });
          panel.appendChild(row);
        });
        var reset = h('div', '', '');
        reset.style.margin = '20px 0 10px 30px';
        reset.appendChild(btn(A.icon.replay, 'Varsayılana dön', 'hr-reset', function () {
          delete A.prefs.homeRows;
          A.savePrefs();
          A.toast('Varsayılan raflar geri yüklendi');
          drawHomeRows('hr-reset');
        }));
        panel.appendChild(reset);
        panel.appendChild(h('div', 'ph2', 'Eklenebilir kategoriler'));
        ['series', 'movie'].forEach(function (type) {
          (A.cats[type] || []).forEach(function (c) {
            if (rows.some(function (r) { return r.type === type && String(r.cat.id) === String(c.id); })) return;
            var row = h('div', 'setrow', '<div class="lb"><div class="nt">＋ ' + esc(c.name) + '</div><small>' + (type === 'series' ? 'Dizi' : 'Film') + '</small></div>');
            A.fc(row, 'ha-' + type + c.id, function () {
              rows.push({ type: type, cat: c });
              saveRows(rows);
              A.toast(c.name + ' ana sayfaya eklendi');
              drawHomeRows('hr-' + type + c.id);
            });
            panel.appendChild(row);
          });
        });
        var f = focusKey && F.byKey(focusKey);
        if (f) F.set(f);
      }

      function show(tab) {
        stopPairing();
        entry.state.tab = tab;
        A.$$('.cat', menu).forEach(function (x) { x.classList.toggle('on', x.getAttribute('data-t') === tab); });
        panel.innerHTML = '';
        vt._off = 0;
        vt.style.transform = 'translateY(0)';
        if (tab === 'home') {
          ttl.textContent = 'Ana sayfa rafları';
          panel.innerHTML = '<div class="empty">Kategoriler yükleniyor…</div>';
          A.loadCats('series', function () {
            A.loadCats('movie', function () {
              if (A.alive(entry) && entry.state.tab === 'home') drawHomeRows();
            });
          });
        } else if (tab === 'lang') {
          ttl.textContent = 'Dil ve altyazı';
          panel.appendChild(segRow('Uygulama dili', 'Menülerin dili', A.UI_LANGS, function () { return A.prefs.uiLang || 'auto'; }, function (v) {
            A.prefs.uiLang = v;
            A.savePrefs();
            A.applyLang();
            A.refreshRail();
            // metinler ekrana çizilirken çevrildiği için ekranı yeniden çiz
            setTimeout(function () { R.root('settings'); F.set(F.byKey('set-uilang')); }, 0);
          }, 'set-uilang', 1));
          panel.appendChild(segRow('Tercih edilen ses', 'Film açılınca bu dil varsa otomatik seçilir', langOpts(A.prefs.audio, [A.homeLang, 'orig', 'en', 'en-hi']),
            function () { return A.prefs.audio; }, function (v) { A.prefs.audio = v; A.savePrefs(); }, 'set-audio'));
          panel.appendChild(segRow('Tercih edilen altyazı', 'Önce dosyanın içinde aranır', langOpts(A.prefs.sub, [A.homeLang, 'en', 'off']),
            function () { return A.prefs.sub; }, function (v) { A.prefs.sub = v; A.savePrefs(); }, 'set-sub'));
          panel.appendChild(toggleRow('İngilizce altyazıları otomatik bul', 'İngilizce tercih edildiğinde, ses İngilizce olsa bile altyazı açılır. Gerekirse oynatma başladıktan sonra OpenSubtitles kullanılır.',
            function () { return A.prefs.autoEnglishSubtitles; }, function (v) { A.prefs.autoEnglishSubtitles = v; A.savePrefs(); }, 'set-auto-en-subs'));
          panel.appendChild(toggleRow('Ses altyazı dilindeyse altyazıyı kapat', 'Dublajlı izlerken altyazı açılmaz',
            function () { return A.prefs.subOffWithTrAudio; }, function (v) { A.prefs.subOffWithTrAudio = v; A.savePrefs(); }, 'set-subofftr'));
          panel.appendChild(h('div', 'empty', 'İzlerken Ses ve Altyazı düğmeleriyle dili her zaman değiştirebilirsin. Sarı tuş sesi, mavi tuş altyazıyı hızlıca değiştirir. Bir dizide yaptığın seçim sonraki bölümlerde de uygulanır.'));
        } else if (tab === 'subs') {
          ttl.textContent = 'Altyazı görünümü';
          var prevBox = h('div', 'subprev', '<div class="txt">Bu akşam partiye kimler geliyor, biliyor musun?</div>');
          var drawPrev = function () {
            var pr = A.prefs, t = A.$('.txt', prevBox);
            var size = { 1: 26, 2: 34, 3: 42, 4: 52 }[pr.subSize] || 34;
            var col = '#ffffff';
            A.SUB_COLORS.forEach(function (c) { if (c[0] === pr.subColor) col = c[2]; });
            t.style.fontSize = size + 'px';
            t.style.color = col;
            t.style.bottom = (30 + (pr.subPos || 0) * 14) + 'px';
          };
          var setP = function (k) { return function (v) { A.prefs[k] = v; A.savePrefs(); drawPrev(); }; };
          var getP = function (k) { return function () { return A.prefs[k]; }; };
          panel.appendChild(segRow('Boyut', '', A.SUB_SIZES, getP('subSize'), setP('subSize'), 'sub-size'));
          panel.appendChild(segRow('Yazı rengi', '', A.SUB_COLORS, getP('subColor'), setP('subColor'), 'sub-color'));
          panel.appendChild(segRow('Konum', '', A.SUB_POS, getP('subPos'), setP('subPos'), 'sub-pos'));
          panel.appendChild(prevBox);
          panel.appendChild(h('div', 'empty', 'Önizleme yaklaşıktır. Ayarlar altyazı açıldığında uygulanır. İzlerken Altyazı düğmesinin penceresinden de boyutu, rengi ve konumu anında değiştirebilirsin.'));
          drawPrev();
        } else if (tab === 'profile') {
          var me = A.profiles.current();
          ttl.textContent = 'Profil';
          panel.appendChild(h('div', '', '<div style="margin:10px 0 40px 30px">' + A.avatar(me, 160) + '<span style="display:inline-block; vertical-align:middle; margin-left:36px; font-size:52px; font-weight:800" class="nt">' + esc(me.name) + '</span></div>'));
          var pb = h('div', '', '');
          pb.style.marginLeft = '30px';
          pb.appendChild(btn('', 'Profili düzenle', 'set-pedit', function () { R.go('profileEdit', { id: me.id }); }));
          pb.appendChild(btn('', 'Profil değiştir', 'set-pswitch', function () { R.root('profiles'); }));
          panel.appendChild(pb);
          panel.appendChild(h('div', 'empty', 'İzleme geçmişi, Listem, dil ve altyazı ayarları ile ana sayfa düzeni her profile özeldir.'));
        } else if (tab === 'ratings') {
          ttl.textContent = 'Film puanları';
          panel.appendChild(h('p', 'empty', 'IMDb ve Rotten Tomatoes puanları için omdbapi.com adresinden bir API anahtarı al. Anahtar TV\'de saklanır ve film eşleştirmeleri için yalnızca OMDb\'ye gönderilir.'));
          var form = h('div', 'ratings-form');
          var field = h('input', 'sub-api-input');
          field.type = 'password';
          field.autocomplete = 'off';
          field.setAttribute('aria-label', 'OMDb API key');
          var status = h('p', 'dim');
          function showStatus() {
            status.textContent = A.t(A.movieRatings.enabled() ? 'OMDb anahtarı kayıtlı' : 'OMDb anahtarı eklenmedi');
          }
          showStatus();
          form.appendChild(status);
          form.appendChild(A.fc(field, 'ratings-key'));
          form.appendChild(btn('', 'Kaydet', 'ratings-save', function () {
            var value = field.value.trim();
            if (!value || !A.movieRatings.saveKey(value)) { A.toast('Geçerli bir API anahtarı girin'); return; }
            field.value = '';
            showStatus();
          }, 'acc'));
          form.appendChild(btn('', 'Anahtarı kaldır', 'ratings-remove', function () {
            A.movieRatings.saveKey('');
            field.value = '';
            showStatus();
          }));
          panel.appendChild(form);
        } else if (tab === 'facts') {
          ttl.textContent = 'Sahne bilgisi';
          drawFacts();
        } else if (tab === 'account') {
          ttl.textContent = 'IPTV hesabı';
          var mask = new Array(Math.min(12, (A.creds.pass || '').length) + 1).join('•');
          var info = h('div', 'kv', A.isM3U()
            ? '<div><b>Tür</b><span>M3U listesi</span></div><div><b>Liste adresi</b><span class="nt">' + esc(A.creds.url) + '</span></div>'
            : '<div><b>Tür</b><span>Xtream</span></div><div><b>Sunucu</b><span class="nt">' + esc(A.creds.base) + '</span></div>' +
              '<div><b>Kullanıcı adı</b><span class="nt">' + esc(A.creds.user) + '</span></div>' +
              '<div><b>Şifre</b><span>' + mask + '</span></div>' +
              '<div class="subinfo"><b>Abonelik</b><span class="dim">Bilgi alınıyor…</span></div>');
          info.style.marginLeft = '30px';
          panel.appendChild(info);
          if (!A.isM3U()) A.api({}, function (err, d) {
            var box = A.$('.subinfo', info);
            if (!box) return;
            if (err || !d || !d.user_info) { box.innerHTML = '<b>Abonelik</b><span class="dim">Bilgi alınamadı</span>'; return; }
            var u = d.user_info, rows = '';
            var active = String(u.status).toLowerCase() === 'active';
            rows += '<div><b>Durum</b><span style="color:' + (active ? '#7ae8cf' : '#ff8fb7') + '">' + (active ? 'Aktif' : esc(u.status || '?')) + (String(u.is_trial) === '1' ? ' · deneme' : '') + '</span></div>';
            if (u.exp_date && +u.exp_date) {
              var ex = new Date(+u.exp_date * 1000), days = Math.ceil((ex.getTime() - Date.now()) / 86400000);
              var pad = function (n) { return (n < 10 ? '0' : '') + n; };
              rows += '<div><b>Bitiş tarihi</b><span>' + pad(ex.getDate()) + '.' + pad(ex.getMonth() + 1) + '.' + ex.getFullYear() + ' · ' + (days >= 0 ? days + ' gün kaldı' : 'süresi doldu') + '</span></div>';
            } else {
              rows += '<div><b>Bitiş tarihi</b><span>Süresiz</span></div>';
            }
            if (u.max_connections) rows += '<div><b>Bağlantı</b><span>' + esc(u.active_cons || 0) + ' / ' + esc(u.max_connections) + ' cihaz kullanımda</span></div>';
            box.outerHTML = rows;
          });
          var acts = h('div', '', '');
          acts.style.margin = '40px 0 0 30px';
          acts.appendChild(btn('', 'Hesap bilgilerini düzenle', 'set-edit', function () { R.go('login', { edit: true }); }));
          acts.appendChild(btn('', 'Hesaptan çık', 'set-logout', function () {
            sheet('IPTV hesabından çıkılsın mı?', [
              ['Evet, çık', function () {
                if (A.resumeAccountChanged) A.resumeAccountChanged(A.creds, null);
                A.store.set('iptv_creds', null); A.creds = null; A.clearCache(); R.root('login');
              }],
              ['Vazgeç', null]
            ]);
          }));
          panel.appendChild(acts);
          panel.appendChild(h('div', 'empty', 'Hesap bilgileri bu TV\'deki tüm profillerde ortak kullanılır.'));
        } else {
          ttl.textContent = 'Hakkında';
          panel.appendChild(h('div', 'kv', '<div><b>Uygulama</b><span>Velvo · sürüm 1.0</span></div>' +
            '<div><b>Not</b><span>Bu uygulama içerik sağlamaz; kendi IPTV hesabınla çalışır.</span></div>' +
            '<div><b>Kaynak kodu</b><span class="nt">github.com/FTanBorn/velvo</span></div>' +
            '<div><b>Lisans</b><span class="nt">GPL-3.0</span></div>' +
            '<div><b></b><span>Ücretsiz ve açık kaynaklıdır. Hiçbir kişisel veri toplanmaz; hesap bilgileri yalnızca bu TV\'de saklanır.</span></div>'));
        }
      }
      tabs.forEach(function (t) {
        var e = h('div', 'cat', esc(t[1]));
        e.setAttribute('data-t', t[0]);
        A.fc(e, 'tab-' + t[0], function () { show(t[0]); F.move('right'); });
        e.onfocusx = function () { if (entry.state.tab !== t[0]) show(t[0]); };
        menu.appendChild(e);
      });
      show(entry.state.tab);
      A.$('[data-t="' + entry.state.tab + '"]', menu).setAttribute('data-autofocus', '1');
    }
  };

  // ---------------------------------------------------------------- giriş

  A.screens.login = {
    render: function (el, p, entry) {
      var c = A.store.get('iptv_creds', null) || {};
      var edit = !!(p && p.edit);
      entry.state = entry.state || { mode: c.type === 'm3u' ? 'm3u' : 'xtream' };
      var mode = entry.state.mode;
      el.innerHTML = '<div class="login"><div class="login-logo" style="margin-bottom:30px">' + LOGO_MARK + '</div>' +
        '<h1 class="t-l">' + (edit ? 'IPTV hesabını düzenle' : 'IPTV hesabını bağla') + '</h1>' +
        '<div class="modes" style="margin:22px 0 6px"></div>' +
        (mode === 'm3u'
          ? '<p class="muted" style="margin:14px 0 10px">Sağlayıcının verdiği M3U liste adresi.</p>' +
            '<label>Liste adresi (M3U)</label><input id="l-m3u" type="text" placeholder="http://ornek.com/liste.m3u">'
          : '<p class="muted" style="margin:14px 0 10px">Sağlayıcının verdiği sunucu adresi, kullanıcı adı ve şifre.</p>' +
            '<label>Sunucu adresi</label><input id="l-url" type="text" placeholder="http://sunucu:8080">' +
            '<label>Kullanıcı adı</label><input id="l-user" type="text">' +
            '<label>Şifre</label><input id="l-pass" type="password">') +
        '<div style="margin-top:36px" class="lbtn"></div><div class="msg"></div></div>';
      var msg = A.$('.msg', el), modes = A.$('.modes', el);

      // Xtream / M3U seçimi
      var seg = h('div', 'seg');
      [['xtream', 'Xtream (sunucu + kullanıcı)'], ['m3u', 'M3U listesi']].forEach(function (m) {
        var sp = h('span', m[0] === mode ? 'on' : '', esc(m[1]));
        A.fc(sp, 'l-mode-' + m[0], function () {
          if (entry.state.mode === m[0]) return;
          entry.state.mode = m[0];
          entry.focusKey = 'l-mode-' + m[0];
          A.screens.login.render(el, p, entry);
          F.set(F.byKey('l-mode-' + m[0]));
        });
        seg.appendChild(sp);
      });
      modes.appendChild(seg);

      var inputs = A.$$('input', el);
      inputs.forEach(function (i) { A.fc(i, i.id); });
      if (mode === 'm3u') {
        if (c.type === 'm3u' && c.url) A.$('#l-m3u', el).value = c.url;
      } else if (c.type !== 'm3u') {
        if (c.base) A.$('#l-url', el).value = c.base;
        if (c.user) A.$('#l-user', el).value = c.user;
        if (edit && c.pass) A.$('#l-pass', el).value = c.pass;
      }

      var b = btn(A.icon.play, edit ? 'Test et ve kaydet' : 'Bağlan', 'l-go', function () {
        var cr;
        if (mode === 'm3u') {
          cr = { type: 'm3u', url: A.$('#l-m3u', el).value.trim() };
          if (!cr.url) { msg.textContent = 'Liste adresini yaz.'; return; }
        } else {
          cr = { type: 'xtream', base: A.$('#l-url', el).value.trim().replace(/\/+$/, ''), user: A.$('#l-user', el).value.trim(), pass: A.$('#l-pass', el).value };
          if (!cr.base || !cr.user || !cr.pass) { msg.textContent = 'Üç alanı da doldur.'; return; }
        }
        msg.textContent = 'Bağlanıyor…';
        var old = A.creds;
        A.creds = cr;
        A.clearCache();
        A.api({}, function (err, d) {
          var ok = !err && d && d.user_info && String(d.user_info.auth) === '1';
          if (!ok) {
            A.creds = old; // eski hesap çalışmaya devam etsin
            A.clearCache();
            msg.textContent = err ? 'Bağlanamadı: ' + err : mode === 'm3u' ? 'Listede oynatılabilir bir kayıt bulunamadı.' : 'Kullanıcı adı veya şifre hatalı.';
            return;
          }
          if (A.resumeAccountChanged) A.resumeAccountChanged(old, cr);
          A.store.set('iptv_creds', cr);
          if (edit) { A.toast('Hesap bilgileri kaydedildi'); R.back(); }
          else R.root(A.profiles.list().length > 1 ? 'profiles' : 'home');
        });
      }, 'acc');
      A.$('.lbtn', el).appendChild(b);
      if (!entry.focusKey || entry.focusKey.indexOf('l-mode') !== 0) {
        var first = mode === 'm3u' ? A.$('#l-m3u', el) : (!edit && c.base && c.user ? A.$('#l-pass', el) : A.$('#l-url', el));
        first.setAttribute('data-autofocus', '1');
      }
    }
  };

  // ---------------------------------------------------------------- başlangıç

  buildRail();
  if (!A.creds || !(A.creds.base || A.creds.url)) R.root('login');
  else R.root(A.profiles.list().length > 1 ? 'profiles' : 'home');
  A.log('başladı · ' + navigator.userAgent.slice(0, 90));
}(App));
