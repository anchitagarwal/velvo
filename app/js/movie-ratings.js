/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (A) {
  'use strict';

  var KEY = 'velvo_omdb_key', CACHE = 'velvo_movie_ratings';
  var apiKey = A.store.get(KEY, '');
  var cache = A.store.get(CACHE, {}) || {};
  var inflight = Object.create(null), outstanding = 0, blockedUntil = 0, generation = 0;
  var catalogAccount, catalog = Object.create(null), metadataPending = false, catalogRevision = 0;
  var day = 86400000;

  function normalize(s) {
    s = String(s || '').toLowerCase();
    if (s.normalize) s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    return s.replace(/[\s.,:;!?'"’“”()&–—-]+/g, '');
  }

  function imdbId(value) {
    var id = /^(?:https?:\/\/(?:www\.)?imdb\.com\/title\/)?(tt\d{7,12})(?:\/?(?:[?#][^\s]*)?)?$/i.exec(String(value || '').trim());
    return id ? id[1].toLowerCase() : '';
  }

  function releaseYear(value) {
    var year = /^(?:18|19|20|21)\d\d(?=$|[-/])/.exec(String(value || '').trim());
    return year ? year[0] : '';
  }

  function titleKey(title, year) {
    return title && year && normalize(title) ? year + ':' + normalize(title) : '';
  }

  function lookup(item) {
    var id = imdbId(item.imdbId);
    var year = /^(?:18|19|20|21)\d\d$/.test(item.year) ? String(item.year) : '';
    var title = String(item.title || '').trim();
    var suffix = /(?:\s+[-–—]\s*|\s*\()((?:18|19|20|21)\d\d)\)?$/.exec(title);
    if (!year && suffix) year = suffix[1];
    if (suffix && year === suffix[1]) title = title.slice(0, suffix.index).trim();
    return {key:id || titleKey(title, year), id:id, title:title, year:year};
  }

  function matchesMovie(result, query) {
    return !!(result && result.Response === 'True' && result.Type === 'movie' && (query.id ? imdbId(result.imdbID) === query.id :
      String(result.Year) === query.year && exactTitle(result.Title) === exactTitle(query.title)));
  }

  function scores(result, query) {
    if (!matchesMovie(result, query)) return null;
    var rt = '', imdb = imdbScore(result.imdbRating);
    (Array.isArray(result.Ratings) ? result.Ratings : []).forEach(function (r) {
      if (r && r.Source === 'Rotten Tomatoes' && /^(?:100|[0-9]{1,2})%$/.test(r.Value)) rt = r.Value;
      if (r && !imdb && r.Source === 'Internet Movie Database' && /\/10$/.test(r.Value)) imdb = imdbScore(r.Value.slice(0, -3));
    });
    return imdb || rt ? {imdb:imdb, rt:rt} : null;
  }

  function imdbScore(value) {
    return /^(?:10(?:\.0)?|[0-9](?:\.\d)?)$/.test(value) ? (+value).toFixed(1) : '';
  }

  function request(query, key, cb) {
    var xhr = new XMLHttpRequest();
    var params = query.id ? 'i=' + query.id : (query.search ? 's=' : 't=') + encodeURIComponent(query.title) + '&y=' + query.year;
    xhr.open('GET', 'https://www.omdbapi.com/?type=movie&r=json&' + params + '&apikey=' + encodeURIComponent(key), true);
    xhr.timeout = 6000;
    xhr.onerror = xhr.ontimeout = function () { cb(null, 0); };
    xhr.onload = function () {
      var result = null;
      try { result = JSON.parse(xhr.responseText); } catch (e) { /* Ignore invalid data. */ }
      cb(result, xhr.status);
    };
    xhr.send();
  }

  function remember(key, value, result, query) {
    cache[key] = {scores:value, until:Date.now() + day * (value ? 7 : 1)};
    if (query && !query.id) cache[key].title = exactTitle(query.title);
    if (result && query && matchesMovie(result, query)) {
      cache[key].matched = true;
      cache[key].matchedTitle = exactTitle(result.Title);
      cache[key].matchedYear = String(result.Year || '');
      // A verified title/year match also establishes its IMDb ID. An ID
      // lookup can populate the canonical title/year cache used by Home.
      var id = imdbId(result.imdbID), title = titleKey(result.Title, releaseYear(result.Year));
      if (id) cache[id] = cache[key];
      if (title && query && String(result.Year) === query.year && exactTitle(result.Title) === exactTitle(query.title)) {
        cache[title] = {scores:value, until:cache[key].until, matched:true, title:exactTitle(query.title)};
      }
    }
    var keys = Object.keys(cache);
    if (keys.length > 400) {
      keys.sort(function (a, b) { return cache[a].until - cache[b].until; });
      keys.slice(0, keys.length - 400).forEach(function (k) { delete cache[k]; });
    }
    A.store.set(CACHE, cache);
  }

  function savedScore(query, now) {
    var saved = cache[query.key];
    if (saved && !query.id && query.title && saved.title && saved.title !== exactTitle(query.title)) return null;
    return saved && saved.until > (now || Date.now()) ? saved : null;
  }

  function retryTime(result, status) {
    var error = result && result.Error || '', delay;
    if (status === 401 || status === 429 || /limit reached|invalid api key/i.test(error)) delay = 15 * 60000;
    else if (status === 200 && (result && result.Response === 'True' || /not found|incorrect imdb id|too many results/i.test(error))) return 0;
    else delay = 30000;
    blockedUntil = Math.max(blockedUntil, Date.now() + delay);
    return blockedUntil;
  }

  function exactTitle(value) {
    return String(value || '').toLowerCase().replace(/[’‘]/g, "'").replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();
  }

  function stripReleaseTags(title) {
    // Only explicit, trailing release annotations are stripped. Keep
    // numbered parts, subtitles and arbitrary words in the movie title.
    var tag = '(?:4k(?: uhd)?|2160p|1080p|720p|uhd|hdr|hd|blu[- ]?ray|web[- ]?dl|remastered|extended (?:edition|version|cut)|director[’\']?s cut)';
    var suffix = new RegExp('(?:\\s*[\\[(]' + tag + '[\\])]\\s*|\\s+(?:[-–—|]\\s*)' + tag + '|\\s+(?:4k(?: uhd)?|2160p|1080p|720p))$', 'i');
    var previous;
    do {
      previous = title;
      title = title.replace(suffix, '').trim();
    } while (title !== previous);
    return title;
  }

  function titleWords(title) {
    var value = exactTitle(stripReleaseTags(String(title || '')));
    if (value.normalize) value = value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    return value.replace(/'/g, '').replace(/&/g, ' and ').replace(/[.,:;!?"“”()\[\]–—-]+/g, ' ').split(/\s+/).filter(Boolean);
  }

  function numberWords(words) {
    return words.filter(function (word) {
      return /\d/.test(word) || /^(?=[ivxlcdm]+$)m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/.test(word) ||
        /^(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)$/.test(word);
    }).join(' ');
  }

  function meaningful(word) {
    return word.length >= 4 && !/^(?:the|and|with|from|this|that|into|your|their|about|before|after|over|under|movie|film|part|chapter|episode|edition|version)$/.test(word) && !/\d/.test(word);
  }

  function oneTypo(a, b) {
    if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
    var i = 0;
    while (i < a.length && i < b.length && a.charAt(i) === b.charAt(i)) i++;
    if (a.length < b.length) return a.slice(i) === b.slice(i + 1);
    if (a.length > b.length) return a.slice(i + 1) === b.slice(i);
    return a.slice(i + 1) === b.slice(i + 1) || a.charAt(i) === b.charAt(i + 1) && a.charAt(i + 1) === b.charAt(i) && a.slice(i + 2) === b.slice(i + 2);
  }

  function titleRank(candidate, requested) {
    if (exactTitle(candidate) === exactTitle(requested)) return 4;
    var a = titleWords(candidate), b = titleWords(requested);
    if (!a.length || !b.length || numberWords(a) !== numberWords(b) || a.length !== b.length) return 0;
    if (a.join(' ') === b.join(' ')) return a.join('').length >= 4 ? 3 : 0;
    var changed = -1, shared = 0, i;
    for (i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        if (changed !== -1) return 0;
        changed = i;
      } else if (meaningful(a[i])) shared++;
    }
    if (changed < 0 || shared < 2) return 0;
    if (oneTypo(a[changed], b[changed])) return 2;
    // Alternate title wording is safe only within a long title with the
    // same opening and ending, and at most one substantial changed word.
    if (a.length >= 6 && shared >= 3 && changed >= 2 && changed < a.length - 1 && meaningful(a[changed]) && meaningful(b[changed])) return 1;
    return 0;
  }

  function distinctivePrefix(title) {
    var stripped = stripReleaseTags(title), words = stripped.split(/\s+/);
    if (stripped !== title) return titleWords(stripped).join('').length >= 4 ? stripped : '';
    if (words.length < 4) return '';
    // Retain the distinctive opening of the full title. Matching still
    // uses the entire title and year and requires a complete result page.
    var prefixWords = words.slice(0, Math.min(4, words.length - 1));
    while (prefixWords.length && !titleWords(prefixWords[prefixWords.length - 1]).some(meaningful)) prefixWords.pop();
    var prefix = prefixWords.join(' ');
    return titleWords(prefix).filter(meaningful).length >= 2 ? prefix : '';
  }

  function searchMatch(result, query) {
    var matches = Object.create(null), list = result && result.Search, invalid = false, best = 0;
    // A partial page or a tie cannot establish a unique candidate.
    if (!result || result.Response !== 'True') return {match:null, complete:!result || !/too many results/i.test(result.Error || '')};
    if (!Array.isArray(list) || +result.totalResults !== list.length) return {match:null, complete:false};
    list.forEach(function (movie) {
      if (movie && movie.Type === 'movie' && String(movie.Year) === query.year) {
        var rank = titleRank(movie.Title, query.title), id = imdbId(movie.imdbID);
        if (!rank || rank < best) return;
        if (rank > best) { matches = Object.create(null); best = rank; invalid = false; }
        if (id) matches[id] = {id:id, title:movie.Title};
        else invalid = true;
      }
    });
    var ids = Object.keys(matches);
    return {match:!invalid && ids.length === 1 ? matches[ids[0]] : null, complete:!best};
  }

  var searchPending = false, searchIds = Object.create(null), prefixSearch = Object.create(null);
  function search(item, cb, active, priority) {
    var query = lookup(item), legacyKey = 'search:' + query.year + ':' + exactTitle(query.title);
    var key = 'search:v2:' + query.year + ':' + exactTitle(query.title), version = generation;
    if (!query.key || query.id) { cb(null); return true; }
    var saved = savedScore({key:key});
    if (saved) { cb(saved.scores); return true; }
    var legacy = savedScore({key:legacyKey});
    if (legacy && legacy.scores) { cb(legacy.scores); return true; }
    function readId(match) {
      return A.movieRatings.load({imdbId:match.id, title:match.title, year:query.year}, function (value, retryAt) {
        if (version === generation && !retryAt) {
          var record = savedScore({key:match.id, id:match.id});
          if (record && (record.matchedYear && record.matchedYear !== query.year || record.matchedTitle && !titleRank(record.matchedTitle, query.title))) value = null;
          remember(key, value);
          if (value) remember(query.key, value, null, query);
          delete prefixSearch[key];
        }
        cb(value, retryAt);
      }, priority);
    }
    if (searchIds[key]) return readId(searchIds[key]);
    if (blockedUntil > Date.now()) { cb(null, blockedUntil); return true; }
    if (searchPending || outstanding >= (priority ? 3 : 2)) return false;
    searchPending = true;
    outstanding++;
    var prefix = prefixSearch[key] && distinctivePrefix(query.title);
    var searchQuery = {title:prefix || query.title, year:query.year, search:true};
    var finished = false;
    function finish(result, status) {
      if (finished) return;
      finished = true;
      searchPending = false;
      outstanding--;
      if (version !== generation) { cb(null, 0, true); return; }
      var retryAt = retryTime(result, status);
      if (retryAt) { cb(null, retryAt); return; }
      var response = searchMatch(result, query), match = response.match;
      if (!match) {
        if (!prefix && response.complete && distinctivePrefix(query.title)) {
          prefixSearch[key] = true;
          if (Object.keys(prefixSearch).length > 400) delete prefixSearch[Object.keys(prefixSearch)[0]];
          cb(null, 0, true);
          return;
        }
        delete prefixSearch[key];
        remember(key, null);
        cb(null);
        return;
      }
      searchIds[key] = match;
      if (Object.keys(searchIds).length > 400) delete searchIds[Object.keys(searchIds)[0]];
      if (!active() || !readId(match)) cb(null, 0, true);
    }
    try { request(searchQuery, apiKey, finish); } catch (e) { finish(null, 0); }
    return true;
  }

  function catalogKey(item) {
    if (catalogAccount !== A.creds) {
      catalogAccount = A.creds;
      catalog = Object.create(null);
      catalogRevision++;
    }
    return item.id == null ? '' : String(item.id) + '|' + item.title + '|' + item.year;
  }

  function catalogItem(item, now) {
    var saved = catalog[catalogKey(item)];
    return saved && saved.until > (now || Date.now()) ? saved.item : null;
  }

  // The year, score and date added that order a listing on Home and in
  // discovery rows, read from the scores available at now.
  function rankKey(item, now) {
    var q = lookup(item), saved = apiKey && savedScore(q, now);
    var resolved = apiKey && !q.id && catalogItem(item, now);
    if (resolved && (imdbId(resolved.imdbId) || !(saved && saved.scores))) saved = savedScore(lookup(resolved), now);
    var scores = saved && saved.until > now && saved.scores;
    var rating = +(scores && scores.imdb);
    if (!(rating > 0 && rating <= 10)) rating = +(item.playlistRating == null ? item.rating : item.playlistRating);
    return {item:item, year:+q.year || 0, rating:rating > 0 && rating <= 10 ? rating : 0, added:+item.added || 0};
  }

  function canEnrich(item) {
    return !!(A.creds && item.id != null && !imdbId(item.imdbId) && !(A.isM3U && A.isM3U()));
  }

  function fromDetails(item, data) {
    var info = data.info || {}, movie = data.movie_data || {};
    var names = [info.original_title, info.original_name, info.o_name, info.name, movie.name, item.title];
    var name = names.filter(function (value) { return typeof value === 'string' && value.trim() && !/^(?:n\/?a|null|undefined|0)$/i.test(value.trim()); })[0];
    var cleaned = A.clean(name);
    var id = [info.imdb_id, info.imdb, info.imdbId, movie.imdb_id, movie.imdb, movie.imdbId, item.imdbId].map(imdbId).filter(Boolean)[0] || '';
    var year = [info.releasedate, info.release_date, info.releaseDate, info.year, movie.year, cleaned.year, item.year].map(releaseYear).filter(Boolean)[0] || '';
    var target = {title:cleaned.title || item.title, year:year, imdbId:id};
    var key = catalogKey(item);
    if (key) {
      var before = catalog[key] && lookup(catalog[key].item);
      var after = lookup(target);
      if (after.key !== (before ? before.key : lookup(item).key)) catalogRevision++;
      catalog[key] = {item:lookup(target).key ? target : item, until:Date.now() + day};
      var keys = Object.keys(catalog);
      if (keys.length > 400) delete catalog[keys[0]];
    }
    return target;
  }

  // True when Details or the chosen listing name two valid IMDb IDs or two
  // years anywhere, read before fromDetails keeps only the first of each.
  // Every name is also scanned for explicit parenthesized years, which
  // A.clean reads only at the end, so "Film (2019) [1080p]" still names
  // 2019. IDs are read with A.imdbKey, as version grouping reads them, so
  // placeholders such as tt0000000 name no film, and the listing's own
  // grouping ID (versionImdb) counts. Recovery for a copy chosen from a
  // version menu and automatic subtitle matching use this check. When found
  // is an object, found.imdb reports the combined ID and found.detailsImdb
  // reports the Details-only ID. Each is '' when missing or conflicting.
  function detailsConflict(item, data, found) {
    var info = data && data.info || {}, movie = data && data.movie_data || {};
    var ids = Object.create(null), years = Object.create(null), conflict = !!(item.yearConflict || item.imdbConflict);
    function addId(value) {
      var id = A.imdbKey(value);
      if (id) ids[id] = true;
    }
    [info.imdb_id, info.imdb, info.imdbId, info.imdbID, movie.imdb_id, movie.imdb, movie.imdbId, movie.imdbID].forEach(addId);
    var detailsIds = Object.keys(ids);
    if (found && typeof found === 'object') found.detailsImdb = detailsIds.length === 1 ? detailsIds[0] : '';
    [item.imdbId, item.versionImdb].forEach(addId);
    function add(cleaned, raw) {
      if (cleaned.yearConflict) conflict = true;
      A.itemYears(cleaned, raw).forEach(function (year) { years[year] = true; });
    }
    [info, movie].forEach(function (source) {
      add({title:'', year:''}, source);
      [source.original_title, source.original_name, source.o_name, source.name, source.title].forEach(function (name) {
        if (typeof name !== 'string' || !name.trim()) return;
        add(A.clean(name), {});
        var pattern = /\(\s*((?:18|19|20|21)\d\d)\s*\)/g, match;
        while ((match = pattern.exec(name))) years[match[1]] = true;
      });
    });
    add({title:String(item.title || ''), year:''}, {year:item.year, releaseDate:item.releaseDate});
    var named = Object.keys(ids);
    if (found && typeof found === 'object') found.imdb = named.length === 1 ? named[0] : '';
    return conflict || named.length > 1 || Object.keys(years).length > 1;
  }

  A.movieRatings = {
    detailsConflict: detailsConflict,
    enabled: function () { return !!apiKey; },
    // A small fingerprint of scores that can affect ranking. Expired hits,
    // key removal and provider IMDb-ID discoveries also change the snapshot.
    // Pass the time a ranking snapshot read its scores at, so a score that
    // expires while that ranking runs changes the next revision.
    rankingRevision: function (at) {
      if (!apiKey) return 'disabled';
      var now = typeof at === 'number' ? at : Date.now();
      return String(catalogRevision) + '|' + Object.keys(cache).filter(function (key) {
        var record = cache[key];
        return record && record.until > now && record.scores && +record.scores.imdb > 0;
      }).map(function (key) {
        var record = cache[key];
        return key + ':' + record.scores.imdb + ':' + (record.title || '');
      }).join('|');
    },
    fromDetails: fromDetails,
    // Snapshot the available scores once per row. Network responses update
    // badges without moving a card while the viewer is navigating. Rows
    // ranked with one snapshot (from rankingSnapshot) read every score at the
    // same time, and a listing that appears in several rows has its score
    // read only once. The order is the same as ranking each row on its own.
    orderHome: function (items, snapshot) {
      var now = snapshot ? snapshot.now : Date.now(), keys = snapshot && snapshot.keys;
      return items.map(function (item, index) {
        var id = keys && item.id != null ? String(item.id) : '', key = id ? keys[id] : null;
        // Only the same record reuses a key: another record with this ID is
        // read on its own.
        if (!key || key.item !== item) {
          key = rankKey(item, now);
          if (id) keys[id] = key;
        }
        return { item: item, index: index, year: key.year, rating: key.rating, added: key.added };
      }).sort(function (a, b) {
        return b.year - a.year || b.rating - a.rating || b.added - a.added || a.index - b.index;
      }).map(function (row) { return row.item; });
    },
    rankingSnapshot: function () {
      return {now: Date.now(), keys: Object.create(null)};
    },
    saveKey: function (key) {
      if (key && !/^[a-zA-Z0-9_-]{4,100}$/.test(key)) return false;
      apiKey = key;
      generation++;
      A.store.set(KEY, key);
      blockedUntil = 0;
      searchIds = Object.create(null);
      prefixSearch = Object.create(null);
      cache = {};
      A.store.set(CACHE, cache);
      return true;
    },
    // Home can try the provider's own detail metadata after a miss. Only
    // one such request runs at once and a removed card never starts OMDb.
    loadHome: function (item, cb, active, priority) {
      var query = lookup(item), saved = savedScore(query), resolved = catalogItem(item);
      if (query.id) return this.load(item, cb, priority);
      if (resolved && imdbId(resolved.imdbId)) return this.load(resolved, cb, priority);
      if (!apiKey || saved && (saved.scores || saved.matched)) return this.load(item, cb, priority);
      var enrich = !resolved && !priority && canEnrich(item);
      if (enrich && (!query.key || saved)) {
        if (blockedUntil > Date.now()) { cb(null, blockedUntil); return true; }
        if (metadataPending) return false;
        metadataPending = true;
        var account = A.creds, version = generation;
        var done = false;
        function received(err, data) {
          if (done) return;
          done = true;
          metadataPending = false;
          if (account !== A.creds || version !== generation) { cb(null, 0, true); return; }
          if (err || !data || !data.info) { cb(null, Date.now() + 30000); return; }
          fromDetails(item, data);
          cb(null, 0, true);
        }
        try { A.api({action:'get_vod_info', vod_id:item.id}, received); } catch (e) { received(true); }
        return true;
      }
      var target = resolved || item, targetQuery = lookup(target), targetSaved = savedScore(targetQuery);
      if (targetSaved && targetSaved.matched) return this.load(target, cb, priority);
      if (targetSaved && !targetSaved.scores && !targetQuery.id) return search(target, cb, active, priority);
      return this.load(target, function (value, retryAt) {
        cb(value, retryAt, !value && !retryAt && (enrich || targetQuery.key && !targetQuery.id));
      }, priority);
    },
    load: function (item, cb, priority) {
      var query = lookup(item), key = apiKey, version = generation;
      var saved = savedScore(query);
      if (!key || !query.key) { cb(null); return true; }
      if (saved) { cb(saved.scores); return true; }
      var token = version + ':' + query.key;
      if (inflight[token]) { inflight[token].push(cb); return true; }
      if (blockedUntil > Date.now()) { cb(null, blockedUntil); return true; }
      if (outstanding >= (priority ? 3 : 2)) return false;
      inflight[token] = [cb];
      outstanding++;
      function finish(result, status) {
        var callbacks = inflight[token];
        if (!callbacks) return;
        delete inflight[token];
        outstanding--;
        var value = null, retryAt = 0;
        if (version === generation) {
          retryAt = retryTime(result, status);
          if (!retryAt) {
            value = result && scores(result, query);
            remember(query.key, value, result, query);
          }
        }
        callbacks.forEach(function (fn) { fn(value, retryAt); });
      }
      try { request(query, key, finish); } catch (e) { finish(null, 0); }
      return true;
    }
  };
}(App));
