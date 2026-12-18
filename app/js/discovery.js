/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (A) {
  'use strict';

  var definitions = [
    ['Action', 'action', 'aksiyon'], ['Adventure', 'adventure', 'macera'],
    ['Animation', 'animation', 'animated', 'animasyon', 'cizgi film'],
    ['Comedy', 'comedy', 'komedi'], ['Crime', 'crime', 'suc', 'polisiye'],
    ['Documentary', 'documentary', 'documentaries', 'belgesel'], ['Drama', 'drama', 'dram'],
    ['Family', 'family', 'aile'], ['Fantasy', 'fantasy', 'fantastik'], ['History', 'history', 'historical', 'tarih', 'tarihi'],
    ['Horror', 'horror', 'korku'], ['Kids', 'kids', 'children', 'cocuk'], ['Music', 'music', 'musical', 'muzik', 'muzikal'],
    ['Mystery', 'mystery', 'gizem'], ['News', 'news', 'haber'], ['Reality', 'reality', 'reality tv'],
    ['Romance', 'romance', 'romantic', 'romantik'], ['Science Fiction', 'science fiction', 'sci fi', 'scifi', 'bilim kurgu', 'bilimkurgu'],
    ['Soap', 'soap', 'soap opera', 'pembe dizi'], ['Sports', 'sport', 'sports', 'spor'], ['Talk Show', 'talk show', 'talk'],
    ['Thriller', 'thriller', 'gerilim'], ['War', 'war', 'savas'], ['Western', 'western', 'vahsi bati']
  ];
  var states = {}, account;

  function words(text) {
    return A.norm(text || '').replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function classify(text) {
    var padded = ' ' + words(text) + ' ';
    return definitions.filter(function (definition) {
      return definition.slice(1).some(function (alias) { return padded.indexOf(' ' + alias + ' ') >= 0; });
    }).map(function (definition) { return definition[0]; });
  }

  function itemCats(item) {
    return item.categoryIds && item.categoryIds.length ? item.categoryIds : item.cat == null ? [] : [item.cat];
  }

  function titleIdentity(item) {
    var title = String(item.title || ''), suffix = /\s+[-–—]\s*((?:18|19|20|21)\d\d)$/.exec(title);
    if (suffix && suffix[1] === String(item.year)) title = title.slice(0, suffix.index);
    return A.norm(title).replace(/[\s.,:;!?"'’“”()–—-]+/g, ' ').trim() + '|' + (item.year || '');
  }

  function imdbIdentity(item) {
    var match = /^(?:https?:\/\/(?:www\.)?imdb\.com\/title\/)?(tt\d{7,12})\/?(?:[?#][^\s]*)?$/i.exec(String(item.imdbId || '').trim());
    return match ? match[1].toLowerCase() : '';
  }

  function sameTitle(a, b) {
    var aid = imdbIdentity(a), bid = imdbIdentity(b);
    if (aid && bid) return aid === bid;
    return !!(a.title && b.title && titleIdentity(a) === titleIdentity(b));
  }

  function year(item) {
    return /^(?:18|19|20|21)\d\d$/.test(item.year) ? +item.year : 0;
  }

  function rating(item) {
    var value = +(item.playlistRating == null ? item.rating : item.playlistRating);
    return value > 0 && value <= 10 ? value : 0;
  }

  function orderSeries(items) {
    return items.map(function (item, index) { return {item:item, index:index, year:year(item), rating:rating(item), added:+item.added || 0}; })
      .sort(function (a, b) { return b.year - a.year || b.rating - a.rating || b.added - a.added || a.index - b.index; })
      .map(function (entry) { return entry.item; });
  }

  function recentOrder(a, b) {
    var dateA = a.releaseDate && a.releaseDate.slice(0, 4) === a.year ? a.releaseDate : '', dateB = b.releaseDate && b.releaseDate.slice(0, 4) === b.year ? b.releaseDate : '';
    return year(b) - year(a) || (dateA < dateB ? 1 : dateA > dateB ? -1 : 0) || (+b.added || 0) - (+a.added || 0);
  }

  function latestItems(items) {
    var latest = [];
    items.forEach(function (item) {
      if (!year(item) || !(A.img ? A.img(item.poster) || A.img(item.backdrop) : item.poster || item.backdrop)) return;
      if (latest.length >= 5 && recentOrder(item, latest[4]) >= 0) return;
      var duplicate = -1;
      latest.some(function (current, i) { if (sameTitle(current, item)) { duplicate = i; return true; } return false; });
      if (duplicate >= 0) {
        if (recentOrder(item, latest[duplicate]) >= 0) return;
        latest.splice(duplicate, 1);
      }
      latest.push(item);
      latest.sort(recentOrder);
      if (latest.length > 5) latest.pop();
    });
    return latest;
  }

  function order(type, items) {
    return type === 'movie' && A.movieRatings ? A.movieRatings.orderHome(items) : orderSeries(items);
  }

  function pickYears(items) {
    var groups = Object.create(null);
    items.forEach(function (item) {
      var y = year(item);
      (groups[y] || (groups[y] = [])).push(item);
    });
    return Object.keys(groups).sort(function (a, b) { return +b - +a; }).map(function (y) { return groups[y]; });
  }

  function distinctPicks(type, groups) {
    var picks = [];
    // Earlier release years cannot overtake a newer year's titles. Rank
    // only as many complete year groups as needed to fill the row.
    groups.some(function (items) {
      return order(type, items).some(function (item) {
        if (!picks.some(function (current) { return sameTitle(current, item); })) picks.push(item);
        return picks.length >= 30;
      });
    });
    return picks;
  }

  function revision(type) {
    return type === 'movie' && A.movieRatings && A.movieRatings.rankingRevision ? A.movieRatings.rankingRevision() : '';
  }

  function rankCatalog(type, state, base) {
    var sources = state.rankingSources;
    var ranked = {items:base.items, latest:base.latest, trending:base.trending,
      picks:distinctPicks(type, sources.picks), genres:definitions.map(function (definition) {
        var name = definition[0], items = sources.genres[name];
        return items.length ? {name:name, items:order(type, items)} : null;
      }).filter(Boolean)};
    state.rankingRevision = revision(type);
    return ranked;
  }

  function build(type, list, categories, state) {
    var items = [], byId = Object.create(null), names = Object.create(null), categoryGenres = Object.create(null), trendingIds = Object.create(null);
    var genreLists = Object.create(null), genreMemo = Object.create(null), latestYear = new Date().getFullYear();
    var cachedGenres = A.cachedMediaGenres ? A.cachedMediaGenres(type) : {};
    definitions.forEach(function (definition) { genreLists[definition[0]] = []; });
    categories.forEach(function (category) {
      names[category.id] = category.name;
      categoryGenres[category.id] = classify(category.name);
      if (/(?:^| )(?:trend|trending)(?: |$)/.test(words(category.name))) trendingIds[category.id] = true;
    });

    list.forEach(function (item) {
      var key = item.id == null ? '' : String(item.id), duplicate = key && byId[key];
      if (duplicate) {
        var combined = itemCats(duplicate).slice();
        itemCats(item).forEach(function (id) { if (combined.indexOf(id) < 0) combined.push(id); });
        duplicate.categoryIds = combined;
        if (item.genre && duplicate.genre !== item.genre) duplicate.genre = [duplicate.genre, item.genre].filter(Boolean).join(' / ');
        if (!duplicate.poster) duplicate.poster = item.poster;
        if (!duplicate.backdrop) duplicate.backdrop = item.backdrop;
        return;
      }
      if (key) byId[key] = item;
      item.catName = names[item.cat] || item.catName || '';
      item.searchName = A.norm(item.title);
      if (key && cachedGenres[key] && item.genre !== cachedGenres[key]) item.genre = [item.genre, cachedGenres[key]].filter(Boolean).join(' / ');
      items.push(item);
    });

    // Future-dated records remain searchable by title but don't qualify
    // for discovery rows or release-year rankings.
    var eligible = items.filter(function (item) { return year(item) <= latestYear; });
    eligible.forEach(function (item) {
      var genres = Object.create(null), raw = item.genre || '';
      if (raw) {
        var explicit = genreMemo[raw] || (genreMemo[raw] = classify(raw));
        explicit.forEach(function (genre) { genres[genre] = true; });
      }
      itemCats(item).forEach(function (id) {
        (categoryGenres[id] || []).forEach(function (genre) { genres[genre] = true; });
      });
      Object.keys(genres).forEach(function (genre) { genreLists[genre].push(item); });
    });

    var trending = Object.keys(trendingIds).length ? eligible.filter(function (item) {
      return itemCats(item).some(function (id) { return trendingIds[id]; });
    }) : [];
    state.rankingSources = {picks:pickYears(trending.length ? trending : eligible), genres:genreLists};
    var catalog = rankCatalog(type, state, {items:items, latest:latestItems(eligible), trending:trending.length > 0});
    if (type !== 'movie') state.rankingSources = null;
    return catalog;
  }

  function clear() { states = {}; account = A.creds; }

  A.discovery = {
    clear:clear,
    load:function (type, cb) {
      if (type !== 'movie' && type !== 'series') { cb('Invalid catalog type'); return; }
      if (account !== A.creds) clear();
      var state = states[type];
      if (state) {
        if (state.catalog) {
          if (state.rankingSources && state.rankingRevision !== revision(type)) state.catalog = rankCatalog(type, state, state.catalog);
          cb(null, state.catalog);
        }
        else state.waiters.push(cb);
        return;
      }
      state = states[type] = {waiters:[cb], catalog:null};
      function current() { return account === A.creds && states[type] === state; }
      function done(err, catalog) {
        var waiters = state.waiters;
        state.waiters = [];
        if (!current()) { err = 'Hesap değişti'; catalog = null; }
        else if (err) delete states[type];
        else state.catalog = catalog;
        waiters.forEach(function (fn) { fn(err, catalog); });
      }
      A.loadCats(type, function (err, categories) {
        if (!current() || err) { done(err || 'Hesap değişti'); return; }
        A.loadList(type, null, function (error, list) {
          if (!current() || error) { done(error || 'Hesap değişti'); return; }
          A.dropCache(type === 'movie' ? 'get_vod_streams' : 'get_series', true);
          done(null, build(type, list || [], categories || A.cats[type] || [], state));
        });
      });
    },
    matchGenres:function (catalog, query) {
      var q = words(query).replace(/\b(?:movies?|films?|series|tv shows?|shows?|diziler?|filmler?)\b/g, '').replace(/\s+/g, ' ').trim();
      if (q.length < 2) return [];
      return (catalog && catalog.genres || []).filter(function (genre) {
        var def = definitions.filter(function (ent) { return ent[0] === genre.name; })[0];
        return def && def.slice(1).some(function (alias) { return (' ' + alias).indexOf(' ' + q) >= 0; });
      });
    }
  };
}(App));
