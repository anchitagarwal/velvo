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

  // Resume substitution is more conservative than deduplication on a shelf:
  // preserve title word boundaries, script and accents and require a year
  // unless both records carry the same valid external identity.
  function resumeIdentity(item) {
    var cleaned = A.clean(item.title);
    var title = String(cleaned.title || '').trim();
    var year = /^(?:18|19|20|21)\d\d$/.test(item.year) ? String(item.year) : '';
    if (/^(?:18|19|20|21)\d\d$/.test(cleaned.year)) {
      if (year && year !== cleaned.year) return null;
      year = cleaned.year;
    }
    var suffix = /(?:\s+[-–—]\s*|\s*\()((?:18|19|20|21)\d\d)\)?$/.exec(title);
    if (suffix) {
      if (year && year !== suffix[1]) return null;
      year = suffix[1];
      title = title.slice(0, suffix.index);
    }
    title = title.toLowerCase().replace(/[’‘]/g, "'").replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();
    if (title.normalize) title = title.normalize('NFC');
    return {title:title, year:year, id:imdbIdentity(item)};
  }

  function resumeLabels(item, includeCategory) {
    var labels = [item.title || ''].concat(Array.isArray(item.badges) ? item.badges : []);
    if (includeCategory) labels.push(item.catName || '');
    return A.norm(labels.join(' ')).replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ');
  }

  function resumeSupplement(item) {
    return /\b(?:trailers?|teasers?|bonus|extras?|special features|making of|featurettes?|deleted scenes|behind the scenes|previews?|promos?|clips?)\b/.test(resumeLabels(item, true));
  }

  function resumeEdition(item) {
    var label = resumeLabels(item, false);
    return [
      /\b(?:extended(?: edition| version| cut)?|uzun versiyon)\b/,
      /\bdirectors?\s*(?:cut|edition)\b/,
      /\b(?:theatrical(?: cut| version| edition)?|cinema cut)\b/,
      /\b(?:unrated|uncut|unabridged|sansursuz)\b/,
      /\b(?:final cut|ultimate cut|alternate cut|international cut)\b/,
      /\b(?:special edition|collectors? edition|anniversary edition|roadshow)\b/
    ].map(function (pattern) { return pattern.test(label) ? 1 : 0; }).join('');
  }

  var resumeLanguages = [
    ['en', 'English', 'eng', 'ingilizce'], ['hi', 'Hindi', 'hin', 'hintce'],
    ['tr', 'Turkish', 'tur', 'turkce'], ['de', 'German', 'deu', 'ger', 'almanca'],
    ['fr', 'French', 'fra', 'fre', 'fransizca'], ['es', 'Spanish', 'spa', 'ispanyolca'],
    ['it', 'Italian', 'ita', 'italyanca'], ['ru', 'Russian', 'rus', 'rusca'],
    ['ar', 'Arabic', 'ara', 'arapca'], ['ja', 'Japanese', 'jpn', 'japonca'],
    ['ko', 'Korean', 'kor', 'korece'], ['zh', 'Chinese', 'zho', 'chi', 'cince'],
    ['pt', 'Portuguese', 'por', 'portekizce'], ['nl', 'Dutch', 'nld', 'dut'],
    ['ur', 'Urdu', 'urd', 'urduca'], ['ta', 'Tamil', 'tam'], ['te', 'Telugu', 'tel'],
    ['ml', 'Malayalam', 'mal'], ['kn', 'Kannada', 'kan']
  ];

  function resumeLanguageHints(item) {
    var labels = (Array.isArray(item.badges) ? item.badges.slice() : []).concat([
      item.language || '', item.audioLanguage || '', item.audio_language || '', item.audioLanguages || '', item.languages || '', item.catName || ''
    ]);
    var known = Object.create(null), multiple = false;
    labels.forEach(function (label) {
      var text = words(Array.isArray(label) ? label.join(' ') : label);
      if (!text || /\b(?:subtitles?|subbed|subs?|altyazi|sdh|captions?)\b/.test(text)) return;
      if (/\b(?:multi(?: audio| language)?|dual(?: audio)?|multiple languages|cok dilli)\b/.test(text)) multiple = true;
      resumeLanguages.forEach(function (language) {
        var longName = words(language[1]);
        var longAliases = language.slice(2).filter(function (alias) { return alias.length > 3; });
        var shortAliases = [language[0]].concat(language.slice(2).filter(function (alias) { return alias.length <= 3; }));
        if ([longName].concat(longAliases).some(function (name) { return (' ' + text + ' ').indexOf(' ' + name + ' ') >= 0; }) ||
            shortAliases.some(function (alias) {
              return text === alias || new RegExp('^' + alias + ' (?:audio|dubbed|dub|movies?|films?)$').test(text);
            })) known[language[0]] = true;
      });
    });
    return {known:known, multiple:multiple};
  }

  function resumeContainer(item) {
    var ext = String(item.ext || '').toLowerCase();
    return /^(?:mp4|mkv|m4v|mov|avi|wmv|webm|mpg|mpeg|ts|m3u8)$/.test(ext) ? ext : '';
  }

  function resumeResolution(item) {
    var label = (Array.isArray(item.badges) ? item.badges : []).filter(function (badge) {
      return /^(?:4k|uhd|fhd|hd|sd|2160p|1080p|720p)$/i.test(badge);
    })[0];
    return label || (typeof item.resolution === 'string' && /^\d{3,4}(?:x\d{3,4}|p)$/i.test(item.resolution) ? item.resolution : '');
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

  function order(type, items, snapshot) {
    return type === 'movie' && A.movieRatings ? A.movieRatings.orderHome(items, snapshot) : orderSeries(items);
  }

  function pickYears(items) {
    var groups = Object.create(null);
    items.forEach(function (item) {
      var y = year(item);
      (groups[y] || (groups[y] = [])).push(item);
    });
    return Object.keys(groups).sort(function (a, b) { return +b - +a; }).map(function (y) { return groups[y]; });
  }

  function distinctPicks(type, groups, snapshot) {
    var picks = [];
    // Earlier release years cannot overtake a newer year's titles. Rank
    // only as many complete year groups as needed to fill the row.
    groups.some(function (items) {
      rankCount.entries += items.length;
      return order(type, items, snapshot).some(function (item) {
        if (!picks.some(function (current) { return sameTitle(current, item); })) picks.push(item);
        return picks.length >= 30;
      });
    });
    return picks;
  }

  function revision(type, at) {
    return type === 'movie' && A.movieRatings && A.movieRatings.rankingRevision ? A.movieRatings.rankingRevision(at) : '';
  }

  function now() {
    return window.performance && typeof window.performance.now === 'function' ? window.performance.now() : Date.now();
  }

  // Entries ranked by the latest rankCatalog, for its timing only.
  var rankCount = {entries:0};

  // Every row of one catalog is ranked from a single score snapshot, so a
  // listing in several genres has its score read once.
  function rankCatalog(type, state, base) {
    var sources = state.rankingSources, started = now();
    var snapshot = type === 'movie' && A.movieRatings && A.movieRatings.rankingSnapshot ? A.movieRatings.rankingSnapshot() : null;
    rankCount.entries = 0;
    var catalog = {items:base.items, latest:base.latest, trending:base.trending,
      picks:distinctPicks(type, sources.picks, snapshot), genres:definitions.map(function (definition) {
        var name = definition[0], items = sources.genres[name];
        rankCount.entries += items.length;
        return items.length ? {name:name, items:order(type, items, snapshot)} : null;
      }).filter(Boolean)};
    // The revision of the scores as the snapshot read them, not as they are
    // once ranking ends.
    state.rankingRevision = revision(type, snapshot ? snapshot.now : undefined);
    state.rankMs = now() - started;
    state.rankedEntries = rankCount.entries;
    return catalog;
  }

  function build(type, list, categories, state) {
    var items = [], byId = Object.create(null), names = Object.create(null), categoryGenres = Object.create(null), trendingIds = Object.create(null);
    var genreLists = Object.create(null), genreMemo = Object.create(null), latestYear = new Date().getFullYear();
    var cachedGenres = A.cachedMediaGenres ? A.cachedMediaGenres(type) : {};
    // Series categories that name a season or episode, so a listing filed
    // under any of them, first or secondary, stays out of version groups.
    var partCats = type === 'series' ? Object.create(null) : null, anyPartCat = false, evidence = Object.create(null);
    definitions.forEach(function (definition) { genreLists[definition[0]] = []; });
    categories.forEach(function (category) {
      names[category.id] = category.name;
      categoryGenres[category.id] = classify(category.name);
      if (/(?:^| )(?:trend|trending)(?: |$)/.test(words(category.name))) trendingIds[category.id] = true;
      if (partCats && seriesPartLabel(category.name)) partCats[category.id] = anyPartCat = true;
    });
    function inPartCat(item) { return anyPartCat && itemCats(item).some(function (id) { return partCats[id]; }); }

    list.forEach(function (item) {
      var key = item.id == null ? '' : String(item.id), duplicate = key && byId[key];
      if (duplicate) {
        var combined = itemCats(duplicate).slice();
        itemCats(item).forEach(function (id) { if (combined.indexOf(id) < 0) combined.push(id); });
        duplicate.categoryIds = combined;
        if (item.genre && duplicate.genre !== item.genre) duplicate.genre = [duplicate.genre, item.genre].filter(Boolean).join(' / ');
        if (!duplicate.poster) duplicate.poster = item.poster;
        if (!duplicate.backdrop) duplicate.backdrop = item.backdrop;
        mergeVersionEvidence(duplicate, item, evidence[key] || (evidence[key] = {imdb:versionImdb(duplicate) || '', year:year(duplicate)}));
        if (partCats && !duplicate.seriesPart && (inPartCat(item) || seriesPartLabels(item))) duplicate.seriesPart = true;
        return;
      }
      if (key) byId[key] = item;
      if (inPartCat(item)) item.seriesPart = true;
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

  // The IMDb ID version grouping trusts: the record's first valid ID from
  // any IMDb field (versionImdb, set when the listing loads) or else its
  // displayed imdbId, both read with A.imdbKey so placeholders and
  // malformed values name no film. null when the two name different films.
  function versionImdb(item) {
    var own = A.imdbKey(item.versionImdb), shown = A.imdbKey(item.imdbId);
    return own && shown && own !== shown ? null : own || shown;
  }

  // A repeated catalog row for one listing keeps only the first row's
  // displayed fields. Version grouping still needs what later rows state:
  // the first valid IMDb ID of any row is kept as versionImdb even when the
  // first row had none, and another valid ID or year, or a conflict within
  // a row, marks the kept listing as conflicting. seen holds the first ID
  // and year stated by any row of the listing. Displayed fields and ranking
  // are unchanged.
  function mergeVersionEvidence(kept, row, seen) {
    var id = versionImdb(row), y = year(row);
    if (row.imdbConflict || id === null || id && seen.imdb && id !== seen.imdb) kept.imdbConflict = true;
    if (row.yearConflict || y && seen.year && y !== seen.year) kept.yearConflict = true;
    if (id && !seen.imdb) seen.imdb = kept.versionImdb = id;
    seen.year = seen.year || y;
  }

  // ---- Movie versions in genre results
  // Copies of one film share a card. A valid IMDb ID is trusted unless its
  // copies disagree on the release year. Otherwise the exact cleaned title
  // and year must agree, and must not point at more than one IMDb film.
  // Remakes, records with contradictory years and extras stay separate.

  // Release tags that may trail a title, by kind: s marks an unambiguous
  // technical tag, w a word that is a tag only beside one, b a word read as
  // a tag only inside brackets. Codec names that are also ordinary words,
  // such as Opus or Atmos, are weak.
  var releaseTagKinds = (function () {
    var kinds = Object.create(null);
    function add(kind, list) { list.split(',').forEach(function (tag) { kinds[tag] = kind; }); }
    add('s', '2160p,1080p,1080i,720p,576p,480p,4k,uhd,fhd,hdr10,hdr10plus,dolby vision,dovi,web dl,webdl,webrip,web rip,bluray,blu ray,' +
      'bdrip,brrip,bdremux,remux,hdcam,camrip,cam rip,hqcam,hdts,hd ts,telesync,hdtc,hd tc,telecine,hdtv,dvdrip,' +
      'x264,x265,h264,h265,x 264,x 265,h 264,h 265,hevc,avc,av1,vp9,xvid,divx,8bit,10bit,12bit,' +
      'aac,ac3,eac3,e ac3,ddp,dts,dts hd,truehd,flac,lpcm,mp3');
    add('w', 'hd,sd,full hd,hdr,cam,3d,imax,dvd,dual audio,multi audio,atmos,opus,dd,2 0,5 1,7 1');
    add('b', 'extended,extended edition,extended version,extended cut,uzun versiyon,directors cut,director cut,directors edition,' +
      'director edition,theatrical,theatrical cut,theatrical version,theatrical edition,cinema cut,unrated,uncut,unabridged,' +
      'sansursuz,final cut,ultimate cut,alternate cut,international cut,special edition,collectors edition,collector edition,' +
      'anniversary edition,roadshow,roadshow edition,remastered,dubbed,dub,multi,dual');
    resumeLanguages.forEach(function (language) { kinds[words(language[1])] = 'b'; });
    return kinds;
  }());

  function tagWords(text) {
    return A.norm(text || '').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  }

  // s when the text is release tags with at least one technical tag, w or b
  // when it holds only weaker tags, '' when any word is not a tag.
  function tagKind(text) {
    var list = tagWords(text).split(' '), kind = '';
    if (!list[0]) return '';
    for (var i = 0; i < list.length;) {
      var found = '';
      for (var n = Math.min(3, list.length - i); n > 0 && !found; n--) {
        found = releaseTagKinds[list.slice(i, i + n).join(' ')] || '';
        if (found) i += n;
      }
      // Audio with its channels, as in AAC2.0 or DDP5.1.
      if (!found && /^(?:aac|ddp|dd)[257]$/.test(list[i])) {
        found = 's';
        i += /^[01]$/.test(list[i + 1] || '') ? 2 : 1;
      }
      if (!found) return '';
      kind = kind === 's' || found === 's' ? 's' : kind === 'w' || found === 'w' ? 'w' : 'b';
    }
    return kind;
  }

  // Splits conservative trailing release tags from a title, as in
  // "Title 1080p CAM", "Title 1080p Director's Cut" or "Title (2022) [4K]".
  // A run counts only when its leftmost tag is technical or bracketed, so a
  // weaker tag such as a cut or language counts only after such an anchor,
  // and words such as "Cam", "Part 2" or "The Final Cut" stay in the title.
  // Some title must remain: Latin letters or digits, or for other scripts
  // any text before a bracketed anchor, as in "同じ映画 [1080p]".
  function titleTokens(title) {
    var tokens = [], pattern = /\[[^\[\]]*\]|\([^()]*\)|[^\s\[\]()]+/g, match;
    while ((match = pattern.exec(title))) tokens.push({text:match[0], start:match.index, bracket:/^[\[(]/.test(match[0])});
    return tokens;
  }

  // The title left before a tag starting at index, or '' when none remains.
  function titleBefore(title, index, bracket, from) {
    var rest = title.slice(from || 0, index).replace(/[\s\-–—_.,:;|]+$/, '');
    return /[a-z0-9]/i.test(A.norm(rest)) || bracket && /[^\s\-–—_.,:;|!?'"’‘“”()\[\]]/.test(rest) ? rest : '';
  }

  function releaseTags(title) {
    title = String(title || '');
    var tokens = titleTokens(title);
    var units = [], i = tokens.length - 1;
    while (i >= 0) {
      var token = tokens[i], bracket = /^[\[(]/.test(token.text);
      var kind = tagKind(bracket ? token.text.slice(1, -1) : token.text), size = 1;
      if (!kind && !bracket && i > 0 && !/^[\[(]/.test(tokens[i - 1].text)) {
        kind = tagKind(tokens[i - 1].text + ' ' + token.text);
        size = 2;
      }
      if (!kind) break;
      units.push({start:tokens[i - size + 1].start, bracket:bracket, strong:bracket || kind === 's'});
      i -= size;
    }
    for (;;) {
      while (units.length && !units[units.length - 1].strong) units.pop();
      if (!units.length) return {title:title, tags:''};
      var anchor = units[units.length - 1], rest = titleBefore(title, anchor.start, anchor.bracket);
      if (rest) return {title:rest, tags:title.slice(anchor.start).trim()};
      units.pop();
    }
  }

  // Release metadata a chosen copy must keep, for its recovery only. The
  // strict releaseTags needs every trailing word to be a known tag, so one
  // unfamiliar codec or noise word would hide a cut or language after it.
  // Here everything from the first technical tag or bracket that leaves a
  // title before it counts, unknown words included. Words after a delimiter
  // such as " - " before that anchor, and known tags directly before it, as
  // in "Title Uncut 1080p", count too unless every copy of the film has them
  // in its title (shared), as in "The Final Cut 1080p". Tag-only brackets
  // leading the title count as well. Returns one text per bracket or
  // delimited run, so a subtitle note does not hide an audio language.
  function releaseEvidence(title, shared) {
    title = String(title || '');
    // Titles are short; a runaway name is read only as far as 64 tokens.
    var tokens = titleTokens(title).slice(0, 64), segments = [], hard = -1, delimiter = -1, k, lead;
    function delimits(token) { return !token.bracket && /^[|\-–—]+$/.test(token.text); }
    function technical(i) {
      var token = tokens[i], next = tokens[i + 1];
      if (token.bracket || delimits(token)) return false;
      var kind = tagKind(token.text);
      return kind === 's' || !kind && !!next && !next.bracket && tagKind(token.text + ' ' + next.text) === 's';
    }
    for (lead = 0; lead < tokens.length && tokens[lead].bracket && tagKind(tokens[lead].text.slice(1, -1)); lead++) {
      segments.push(tokens[lead].text.slice(1, -1));
    }
    var from = lead < tokens.length ? tokens[lead].start : title.length;
    function titled(i, bracket) { return !!titleBefore(title, tokens[i].start, bracket, from); }
    for (k = lead + 1; k < tokens.length && hard < 0; k++) {
      if (!titled(k, tokens[k].bracket)) continue;
      if (tokens[k].bracket || technical(k)) hard = k;
      else if (delimiter < 0 && delimits(tokens[k])) delimiter = k;
    }
    var end = hard < 0 ? tokens.length : hard, start = end;
    if (delimiter >= 0) start = delimiter;
    else if (hard > 0) {
      // Known tags directly before the anchor, one or two tokens at a time.
      for (k = hard - 1; k > lead && !tokens[k].bracket && !delimits(tokens[k]);) {
        var size = tagKind(tokens[k].text) ? 1 : !tokens[k - 1].bracket && tagKind(tokens[k - 1].text + ' ' + tokens[k].text) ? 2 : 0;
        if (!size || !titled(k - size + 1, false)) break;
        k -= size;
        start = k + 1;
      }
    }
    function collect(first, last, check) {
      var run = [];
      function flush() {
        var text = run.join(' ');
        run = [];
        if (tagWords(text) && !(check && shared && shared(text))) segments.push(text);
      }
      for (var i = first; i < last; i++) {
        if (tokens[i].bracket) { flush(); segments.push(tokens[i].text.slice(1, -1)); }
        else if (delimits(tokens[i])) flush();
        else run.push(tokens[i].text);
      }
      flush();
    }
    collect(start, end, true);
    if (hard >= 0) collect(hard, tokens.length, false);
    return segments;
  }

  // Whether every title in a version group holds the words of text, as in
  // a title such as "The Final Cut" rather than a release tag.
  function sharedTitle(copies) {
    var titles = (copies || []).map(function (copy) { return ' ' + tagWords(releaseTags(copy.title).title) + ' '; });
    return function (text) {
      var needle = ' ' + tagWords(text) + ' ';
      return titles.length > 0 && titles.every(function (title) { return title.indexOf(needle) >= 0; });
    };
  }

  // Season and episode markers. A series listing that names one part of a
  // show, by a structured field, its title, a badge or its category, never
  // joins another listing, even one with the same show ID. Episode numbers
  // as in S01E02, 1x02 or E05; season numbers as in S01; and words such as
  // Season, Episode, Sezon or Bölüm in any form.
  // Codes may be compact or separated, as in S01, S 01, S.01, S-01,
  // S01EP02 or S01E01E02, but a possessive such as "Ocean's 8" is no season.
  // Words may run into their number, as in Season1 or Episode1. Resolutions,
  // codecs and runtimes such as 4K, 1080p, x265 or 1920x1080 are not parts.
  var seriesPartCodes = /(?:^|[^a-z0-9'’])(?:s[\s._-]?\d{1,3}(?:[\s._-]*ep?[\s._-]?\d{1,4})*|ep?\d{1,4}(?:[\s._-]*ep?\d{1,4})*|\d{1,2}x\d{1,3})(?![a-z0-9])/i;
  var seriesPartWords = /\b(?:(?:seasons?|episodes?|temporadas?|saisons?|episodios?|capitulos?)\d*|eps?\s?\d+|series \d+|sezon\w*|bolum\w*|staffel\w*)\b/;

  function seriesPartLabel(label) {
    label = String(label || '');
    return seriesPartCodes.test(label) || seriesPartWords.test(A.norm(label).replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' '));
  }

  // A listing's own flag, title or badges.
  function seriesPartLabels(item) {
    return !!item.seriesPart || [item.title || ''].concat(Array.isArray(item.badges) ? item.badges : []).some(seriesPartLabel);
  }

  function seriesPart(item) {
    return seriesPartLabels(item) || seriesPartLabel(item.catName);
  }

  // series: a show listing, which also needs a year to match anything, so a
  // reboot or an undated listing never joins another show.
  function versionIdentity(item, series) {
    if (!item || item.yearConflict || item.imdbConflict || resumeSupplement(item) || series && seriesPart(item)) return null;
    var id = versionImdb(item);
    if (id === null) return null;
    var identity = resumeIdentity({title:releaseTags(item.title).title, year:item.year});
    if (!identity || series && !identity.year) return null;
    return {id:id, year:identity.year, title:identity.title && identity.year ? identity.title + '|' + identity.year : ''};
  }

  // type 'series' groups show listings with the stricter series rules;
  // anything else groups movies.
  function groupVersions(items, type) {
    items = items || [];
    var series = type === 'series';
    var identities = items.map(function (item) { return versionIdentity(item, series); }), byId = Object.create(null), titled = Object.create(null);
    identities.forEach(function (identity) {
      if (!identity || !identity.id) return;
      var entry = byId[identity.id] || (byId[identity.id] = {years:Object.create(null), count:0});
      if (identity.year && !entry.years[identity.year]) { entry.years[identity.year] = true; entry.count++; }
    });
    var keys = identities.map(function (identity, index) {
      if (!identity || !identity.id) return null;
      var entry = byId[identity.id];
      if (entry.count > 1 && !identity.year) return 's' + index;
      var key = 'i' + identity.id + (entry.count > 1 ? '|' + identity.year : '');
      if (identity.title) {
        var known = titled[identity.title] || (titled[identity.title] = {keys:Object.create(null), count:0, key:key});
        if (!known.keys[key]) { known.keys[key] = true; known.count++; }
      }
      return key;
    });
    var groups = [], byKey = Object.create(null);
    items.forEach(function (item, index) {
      var key = keys[index], identity = identities[index];
      if (key == null) {
        var known = identity && identity.title ? titled[identity.title] : null;
        key = !identity || !identity.title ? 's' + index : !known ? 't' + identity.title : known.count === 1 ? known.key : 's' + index;
      }
      var group = byKey[key];
      if (group) group.copies.push(item);
      else groups.push(byKey[key] = {item:item, copies:[item]});
    });
    return groups;
  }

  // Copies are matched across every eligible listing of one type already
  // loaded, so a copy filed outside the genre still joins its card and an
  // outside record can still make a title ambiguous. Each type keeps its own
  // index, built lazily once per loaded list, so movie and series IDs never
  // mix and opening one type never rebuilds the other.
  var versionCache = Object.create(null);

  function versionIndex(catalog, type) {
    type = type === 'series' ? 'series' : 'movie';
    var items = catalog && catalog.items || [], cached = versionCache[type];
    if (cached && cached.items === items) return cached.byId;
    var latest = new Date().getFullYear(), byId = Object.create(null);
    groupVersions(items.filter(function (item) {
      return item && item.id != null && (item.type == null || item.type === type) && year(item) <= latest;
    }), type).forEach(function (group, n) {
      if (group.copies.length < 2) return;
      group.key = n;
      group.copies.forEach(function (copy) { byId[String(copy.id)] = group; });
    });
    versionCache[type] = {items:items, byId:byId};
    return byId;
  }

  // One result per film or show in the ranked genre order. Each keeps its
  // first ranked record as the card, and lists every eligible copy.
  // timing, when given, receives indexMs (null when the index was reused)
  // and groupMs, the whole grouping including any index build.
  function genreVersions(catalog, ranked, type, timing) {
    var started = now(), built = versionCache[type === 'series' ? 'series' : 'movie'];
    var byId = versionIndex(catalog, type), seen = Object.create(null), results = [];
    if (timing) timing.indexMs = built === versionCache[type === 'series' ? 'series' : 'movie'] ? null : now() - started;
    (ranked || []).forEach(function (item) {
      var group = item && item.id != null ? byId[String(item.id)] : null;
      if (!group) { results.push({item:item, copies:[item]}); return; }
      if (seen[group.key]) return;
      seen[group.key] = true;
      results.push({item:item, copies:group.copies.slice()});
    });
    if (timing) timing.groupMs = now() - started;
    return results;
  }

  var qualities = [
    ['4K', 5, ['4k', 'uhd', '2160p']], ['1080p', 4, ['1080p', 'fhd', 'full hd']], ['1080i', 4, ['1080i']],
    ['720p', 3, ['720p']], ['HD', 2, ['hd']], ['SD', 1, ['sd', '576p', '480p', '360p']]
  ];
  // Recordings made before a home release, worst last. A bare "TS" may name
  // a telesync or a transport stream, so only explicit tags count.
  var prerelease = [
    ['Telecine', 1, ['telecine', 'hdtc', 'hd tc']], ['Telesync', 2, ['telesync', 'hdts', 'hd ts']],
    ['CAM Rip', 3, ['cam', 'camrip', 'cam rip', 'hdcam', 'hqcam']]
  ];
  var sources = [
    ['Remux', ['remux', 'bdremux']], ['Blu-ray', ['bluray', 'blu ray', 'bdrip', 'brrip']],
    ['WEB', ['web dl', 'webdl', 'webrip', 'web rip']], ['HDTV', ['hdtv']], ['DVD', ['dvd', 'dvdrip']]
  ];
  var cuts = [
    [/\b(?:extended(?: edition| version| cut)?|uzun versiyon)\b/, 'Extended'], [/\bdirectors?\s*(?:cut|edition)\b/, 'Director’s Cut'],
    [/\btheatrical(?: cut| version| edition)?\b/, 'Theatrical'], [/\bcinema cut\b/, 'Cinema Cut'], [/\bunrated\b/, 'Unrated'],
    [/\buncut\b/, 'Uncut'], [/\bunabridged\b/, 'Unabridged'], [/\bsansursuz\b/, 'Uncensored'], [/\bfinal cut\b/, 'Final Cut'],
    [/\bultimate cut\b/, 'Ultimate Cut'], [/\balternate cut\b/, 'Alternate Cut'], [/\binternational cut\b/, 'International Cut'],
    [/\bspecial edition\b/, 'Special Edition'], [/\bcollectors? edition\b/, 'Collector’s Edition'],
    [/\banniversary edition\b/, 'Anniversary Edition'], [/\broadshow\b/, 'Roadshow'], [/\bremastered\b/, 'Remastered'],
    [/\bimax\b/, 'IMAX'], [/\b3d\b/, '3D']
  ];

  // Language hints from badges, language fields and the category, plus
  // release tags trailing the title, as in "Title 1080p Hindi". tags may be
  // one text or a list, such as releaseEvidence gives.
  function taggedLanguageHints(item, tags) {
    if (tags == null) tags = releaseTags(item.title).tags;
    var badges = Array.isArray(item.badges) ? item.badges : [];
    return resumeLanguageHints(tags && tags.length ? {badges:badges.concat(tags), language:item.language, audioLanguage:item.audioLanguage,
      audio_language:item.audio_language, audioLanguages:item.audioLanguages, languages:item.languages, catName:item.catName} : item);
  }

  // Labels read explicit tags: provider badges and release tags trailing the
  // title, never other words of the title. A category names the quality only
  // when nothing else does and it names a single one.
  function versionTraits(item) {
    var badges = Array.isArray(item.badges) ? item.badges : [], tags = releaseTags(item.title).tags;
    var explicit = badges.concat([tags]).map(function (text) { return ' ' + tagWords(text) + ' '; });
    var category = ' ' + tagWords(item.catName) + ' ';
    function has(term) { return explicit.some(function (text) { return text.indexOf(' ' + term + ' ') >= 0; }); }
    function tier(list, within) { return list.filter(function (entry) { return entry[entry.length - 1].some(within); }); }
    var quality = tier(qualities, has)[0];
    var size = /^(\d{3,4})x\d{3,4}$/.exec(typeof item.resolution === 'string' ? item.resolution : '');
    if (!quality && size && A.resBadge) {
      var measured = A.resBadge(+size[1]);
      quality = qualities.filter(function (entry) { return entry[0] === measured; })[0];
    }
    if (!quality) {
      var named = tier(qualities, function (term) { return category.indexOf(' ' + term + ' ') >= 0; });
      if (named.length === 1) quality = named[0];
    }
    var rip = tier(prerelease, has).pop();
    var hints = taggedLanguageHints(item, tags);
    var names = resumeLanguages.filter(function (language) { return hints.known[language[0]]; }).map(function (language) { return language[1]; });
    var cutText = tagWords(badges.concat([tags]).join(' ')), cut = cuts.filter(function (entry) { return entry[0].test(cutText); })[0];
    var source = sources.filter(function (entry) { return entry[1].some(has); })[0];
    var ext = resumeContainer(item);
    return {
      quality:quality ? quality[0] : '', score:quality ? quality[1] : 0, rip:rip ? rip[0] : '', ripRank:rip ? rip[1] : 0,
      hdr:has('dolby vision') || has('dovi') ? 'Dolby Vision' : has('hdr') || has('hdr10') ? 'HDR' : '',
      language:names.length > 1 ? names.slice(0, 2).join(' / ') : hints.multiple ? 'Multi-audio' : names[0] || '',
      cut:cut ? cut[1] : '', source:source ? source[0] : '', ext:ext ? ext.toUpperCase() : ''
    };
  }

  // Short labels for the version menu: quality first, then only the details
  // that differ between copies. Identical copies stay individually numbered.
  // mark is {id, recent}: the copy that last advanced this session (recent),
  // or a stored verified alternate whose time is unknown.
  function versionOptions(copies, mark) {
    copies = copies || [];
    var traits = copies.map(versionTraits);
    function varies(name) {
      return traits.some(function (trait) { return trait[name] !== traits[0][name]; });
    }
    var show = {language:varies('language'), cut:varies('cut'), source:varies('source')};
    var parts = traits.map(function (trait) {
      var list = trait.rip ? [trait.rip] : [trait.quality || 'Quality unknown'];
      if (!trait.rip && trait.hdr) list.push(trait.hdr);
      if (show.language && trait.language) list.push(trait.language);
      if (show.cut && trait.cut) list.push(trait.cut);
      if (show.source && trait.source && !trait.rip) list.push(trait.source);
      return list;
    });
    // Add the container only where it separates copies with the same label.
    var exts = Object.create(null);
    parts.forEach(function (list, i) {
      var text = list.join(' · '), known = exts[text];
      exts[text] = known == null || known === traits[i].ext ? traits[i].ext : false;
    });
    parts.forEach(function (list, i) { if (exts[list.join(' · ')] === false && traits[i].ext) list.push(traits[i].ext); });
    var counts = Object.create(null), seen = Object.create(null);
    parts.forEach(function (list) { var text = list.join(' · '); counts[text] = (counts[text] || 0) + 1; });
    var markId = mark && mark.id != null ? String(mark.id) : null;
    var options = copies.map(function (item, index) {
      var text = parts[index].join(' · '), trait = traits[index], marked = markId != null && String(item.id) === markId;
      seen[text] = (seen[text] || 0) + 1;
      return {item:item, label:counts[text] > 1 && seen[text] > 1 ? text + ' · Copy ' + seen[text] : text,
        tag:marked ? (mark.recent ? 'Last worked' : 'Verified') : '', marked:marked ? 1 : 0,
        rip:trait.ripRank, score:trait.score, hdr:trait.hdr ? 1 : 0, index:index};
    });
    options.sort(function (a, b) {
      return b.marked - a.marked || a.rip - b.rip || b.score - a.score || b.hdr - a.hdr || a.index - b.index;
    });
    return options.map(function (option) { return {item:option.item, label:option.label, tag:option.tag, prerelease:option.rip > 0}; });
  }

  function clear() { states = {}; account = A.creds; versionCache = Object.create(null); }

  // ---- Timings of the Movies and Series pages
  // window.__velvoDiscovery keeps the last eight records, each made only of
  // bounded numbers: milliseconds from activation, durations, counts and 0/1
  // flags. null means not observed within LIMIT. Nothing names a title, a
  // category or an account. Activation is the sidebar OK or click (sidebar
  // 1), otherwise the page's own render (a genre page or a return).
  // Paint opportunity is the first task after the next animation frame once
  // the rows are in the page: the browser had a chance to render them, but
  // nothing here proves a frame was shown. Input is the first remote key or
  // click once the rows are in the page. activationToFirstInput includes
  // the time the viewer took to press it. firstInputDelay is the wait from
  // the event's own timestamp until the page began handling it, which is
  // the actual delay caused by busy work; firstInputHandlerMs is how long
  // the page's handlers took, until the bubbling window listener or, for a
  // handler that stops propagation (the carousel dots), the first task after
  // the event. Earlier inputs are only counted, with their longest delay.
  // Only numbers are kept between events, never an event or an element.
  var TRACE_LIMIT = 60000, TRACE_KEEP = 8, traceInput = null, activeTrace = null, sidebarActivation = null;

  function rounded(value) {
    return typeof value === 'number' && isFinite(value) && value >= 0 && value <= TRACE_LIMIT ? Math.round(value) : null;
  }

  // The delay of an input from its event timestamp, when that timestamp is
  // on the same clock as now(); otherwise unknown.
  function inputDelay(event, handled) {
    var stamp = event ? event.timeStamp : null;
    return typeof stamp === 'number' && stamp > 0 && stamp <= handled + 1 && handled - stamp < 10000 ? Math.max(0, handled - stamp) : null;
  }

  function trace(type, fields) {
    var started = now(), activation = started, sidebar = sidebarActivation;
    sidebarActivation = null;
    if (sidebar && sidebar.type === type && started - sidebar.at < 2000) activation = sidebar.at;
    else sidebar = null;
    var record = {movie:type === 'movie' ? 1 : 0, genre:0, sidebar:sidebar ? 1 : 0, activationInputDelay:sidebar ? rounded(sidebar.delay) : null,
      activationToRender:rounded(started - activation), restored:0, coldLoad:0, joinedLoad:0, cachedLoad:0,
      activationToCatalog:null, categoriesMs:null, listFetchMs:null, listMapMs:null, listings:null, buildMs:null,
      rankMs:null, rankedEntries:null, rerankMs:null, genreEntries:null, versionIndexMs:null, groupMs:null, cards:null,
      activationToRows:null, rowsRenderMs:null, activationToPaintOpportunity:null,
      inputsBeforeRows:0, maxInputDelayBeforeRows:null, activationToFirstInput:null, firstInputDelay:null,
      firstInputHandlerMs:null, firstInputToPaintOpportunity:null, timedOut:0};
    if (fields && fields.genre === 1) record.genre = 1;
    if (fields && fields.restored === 1) record.restored = 1;
    var list = window.__velvoDiscovery = Array.isArray(window.__velvoDiscovery) ? window.__velvoDiscovery : [];
    list.push(record);
    if (list.length > TRACE_KEEP) list.splice(0, list.length - TRACE_KEEP);
    var rowsAt = null, closed = false, pendingInput = null, inputSeen = false, renderFrom = started;
    function elapsed() { return now() - activation; }
    function open() {
      if (closed) return false;
      if (elapsed() <= TRACE_LIMIT) return true;
      record.timedOut = 1;
      api.close();
      return false;
    }
    function later(fn) {
      if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(function () { setTimeout(fn, 0); });
      else setTimeout(fn, 0);
    }
    var api = {
      // Load timings from A.discovery.load, copied by allowlist. Genre
      // results call this when the catalog arrives, then grouped() after
      // grouping it.
      catalog:function (timing) {
        if (!open()) return;
        if (record.activationToCatalog === null) record.activationToCatalog = rounded(elapsed());
        ['coldLoad', 'joinedLoad', 'cachedLoad'].forEach(function (name) { if (timing && timing[name] === 1) record[name] = 1; });
        ['categoriesMs', 'listFetchMs', 'listMapMs', 'buildMs', 'rankMs', 'rerankMs', 'versionIndexMs', 'groupMs'].forEach(function (name) {
          if (timing && timing[name] != null) record[name] = rounded(timing[name]);
        });
        ['listings', 'rankedEntries', 'genreEntries', 'cards'].forEach(function (name) {
          var value = timing && timing[name];
          if (typeof value === 'number' && isFinite(value) && value >= 0) record[name] = Math.min(Math.round(value), 9999999);
        });
        renderFrom = now();
      },
      // Genre grouping timings. The rows render after this, so rowsRenderMs
      // leaves grouping out.
      grouped:function (timing) {
        api.catalog(timing);
      },
      // The rows are in the page. rowsRenderMs runs from the catalog (or the
      // grouping), or from the render for a page shown from saved results.
      // Their paint opportunity counts while this page stays active, even
      // after a quick first input.
      rows:function () {
        if (!open() || rowsAt !== null) return;
        rowsAt = now();
        record.activationToRows = rounded(rowsAt - activation);
        record.rowsRenderMs = rounded(rowsAt - renderFrom);
        later(function () { if (open()) record.activationToPaintOpportunity = rounded(elapsed()); });
      },
      // True when this input is the first one after the rows. delay is
      // the input's wait from its own timestamp, or null when unknown.
      inputStart:function (handled, delay) {
        if (!open() || inputSeen) return false;
        if (rowsAt === null) {
          record.inputsBeforeRows = Math.min(record.inputsBeforeRows + 1, 999);
          if (delay !== null && (record.maxInputDelayBeforeRows === null || delay > record.maxInputDelayBeforeRows)) record.maxInputDelayBeforeRows = rounded(delay);
          return false;
        }
        pendingInput = handled;
        inputSeen = true;
        record.activationToFirstInput = rounded(handled - activation);
        record.firstInputDelay = rounded(delay);
        return true;
      },
      // Called once after the page's handlers for that input, even when
      // they left the page and closed this record. Later inputs are ignored.
      inputEnd:function () {
        if (pendingInput === null) return;
        var begun = pendingInput;
        record.firstInputHandlerMs = rounded(now() - begun);
        pendingInput = null;
        // Measured even when this input left the page.
        later(function () {
          if (now() - activation <= TRACE_LIMIT) record.firstInputToPaintOpportunity = rounded(now() - begun);
        });
      },
      // The page was left or replaced: stops further observations, except
      // the handling and paint opportunity of an input already begun.
      close:function () {
        closed = true;
        if (activeTrace === api) activeTrace = null;
      }
    };
    if (activeTrace) activeTrace.close();
    activeTrace = api;
    return api;
  }

  // One listener pair for remote keys and pointer clicks: capture on window
  // runs before the page's own handlers and bubbling on window after them.
  // A handler that stops propagation never reaches the bubbling listener, so
  // the first task after the event, or the next input, ends it instead. That
  // task ends only its own trace's input, never a later page's.
  var inputTrace = null;
  function inputEnd() {
    var handled = inputTrace;
    inputTrace = null;
    if (handled) handled.inputEnd();
  }
  if (window.addEventListener) ['keydown', 'click'].forEach(function (name) {
    window.addEventListener(name, function (event) {
      inputEnd();
      var handled = now(), delay = inputDelay(event, handled);
      traceInput = {handled:handled, delay:delay};
      if (activeTrace && activeTrace.inputStart(handled, delay)) {
        var own = inputTrace = activeTrace;
        setTimeout(function () { if (inputTrace === own) inputEnd(); }, 0);
      }
    }, true);
    window.addEventListener(name, inputEnd, false);
  });

  A.discovery = {
    clear:clear,
    // The sidebar calls this just before opening Movies or Series.
    activate:function (type) {
      var at = now(), input = traceInput && at - traceInput.handled < 1000 ? traceInput : null;
      sidebarActivation = {type:type, at:at, delay:input ? input.delay : null};
    },
    trace:trace,
    groupVersions:groupVersions,
    genreVersions:genreVersions,
    versionOptions:versionOptions,
    // The third callback argument, timing, describes how this catalog was
    // obtained, for diagnostics only: a cold load, joining a load already in
    // progress or the cached catalog, with durations in milliseconds and
    // counts. A cached catalog ranked again for new scores reports rerankMs.
    load:function (type, cb) {
      if (type !== 'movie' && type !== 'series') { cb('Invalid catalog type'); return; }
      if (account !== A.creds) clear();
      var state = states[type];
      if (state) {
        if (state.catalog) {
          var reranked = state.rankingSources && state.rankingRevision !== revision(type);
          if (reranked) state.catalog = rankCatalog(type, state, state.catalog);
          cb(null, state.catalog, {cachedLoad:1, rerankMs:reranked ? state.rankMs : null, rankedEntries:reranked ? state.rankedEntries : null});
        }
        else state.waiters.push(cb);
        return;
      }
      state = states[type] = {waiters:[cb], catalog:null};
      var timing = {coldLoad:1, categoriesMs:null, listFetchMs:null, listMapMs:null, listings:null, buildMs:null, rankMs:null, rankedEntries:null};
      function current() { return account === A.creds && states[type] === state; }
      function done(err, catalog) {
        var waiters = state.waiters;
        state.waiters = [];
        if (!current()) { err = 'Hesap değişti'; catalog = null; }
        else if (err) delete states[type];
        else state.catalog = catalog;
        waiters.forEach(function (fn, i) {
          var copy = {};
          Object.keys(timing).forEach(function (name) { copy[name] = timing[name]; });
          if (i) { copy.coldLoad = 0; copy.joinedLoad = 1; }
          fn(err, catalog, copy);
        });
      }
      var started = now();
      A.loadCats(type, function (err, categories) {
        if (!current() || err) { done(err || 'Hesap değişti'); return; }
        timing.categoriesMs = now() - started;
        A.loadList(type, null, function (error, list, listTiming) {
          if (!current() || error) { done(error || 'Hesap değişti'); return; }
          A.dropCache(type === 'movie' ? 'get_vod_streams' : 'get_series', true);
          if (listTiming) { timing.listFetchMs = listTiming.fetchMs; timing.listMapMs = listTiming.mapMs; }
          var building = now(), catalog = build(type, list || [], categories || A.cats[type] || [], state);
          timing.listings = (list || []).length;
          timing.rankMs = state.rankMs;
          timing.rankedEntries = state.rankedEntries;
          timing.buildMs = now() - building - state.rankMs;
          done(null, catalog);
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

  // Copies of a film chosen from a version menu, for recovery only. They
  // come from that film's confidently matched group, and each must still
  // match the chosen copy's own identity: group membership alone is never
  // enough, and nothing outside the group is offered. When newer Details
  // metadata names another film or year than any record in the group,
  // nothing is. Returns the chosen catalog record and its matches, or null.
  function pickedCandidates(catalog, original) {
    var group = versionIndex(catalog, 'movie')[String(original.id)];
    if (!group) return null;
    var record = group.copies.filter(function (copy) { return String(copy.id) === String(original.id); })[0];
    var mine = versionIdentity(original), recorded = record && versionIdentity(record);
    if (!mine || !recorded) return null;
    function conflicts(a, b) { return !!(a.id && b.id && a.id !== b.id || a.year && b.year && a.year !== b.year); }
    function sameFilm(a, b) { return !conflicts(a, b) && !!(a.id && a.id === b.id || a.title && a.title === b.title); }
    if (group.copies.some(function (copy) { var other = versionIdentity(copy); return !other || conflicts(mine, other); })) return null;
    if (!sameFilm(mine, recorded)) return null;
    return {record:record, shared:sharedTitle(group.copies), matches:group.copies.map(function (item) {
      var other = versionIdentity(item);
      return other && sameFilm(mine, other) ? {item:item, year:other.year, sameId:!!mine.id && mine.id === other.id} : null;
    }).filter(Boolean)};
  }

  // Every known cut a record names, each kept distinct (Uncut is not
  // Unrated, Final is not Ultimate), read only from badges, the category
  // and release evidence in the title (releaseEvidence), never from words
  // of the shared title.
  function pickedEdition(item, evidence) {
    var badges = Array.isArray(item.badges) ? item.badges : [];
    var text = ' ' + tagWords(badges.concat(evidence, [item.catName || '']).join(' ')) + ' ';
    return cuts.filter(function (entry) { return entry[0].test(text); }).map(function (entry) { return entry[1]; }).join('|');
  }

  // The cut and language a chosen copy must keep. The catalog record the
  // viewer chose holds them even when Details is generic. Details may narrow
  // them but never widen or contradict them: conflicting cuts or languages
  // give null, and languages named by both are intersected, never joined.
  // evidence(item) gives an item's release evidence.
  function pickedExpectations(original, record, evidence) {
    var editions = [pickedEdition(record, evidence(record)), pickedEdition(original, evidence(original))].filter(Boolean);
    if (editions.length > 1 && editions[0] !== editions[1]) return null;
    var known = taggedLanguageHints(record, evidence(record)).known, details = taggedLanguageHints(original, evidence(original)).known;
    var ours = Object.keys(known), theirs = Object.keys(details), languages = Object.create(null);
    if (ours.length && theirs.length) {
      ours.forEach(function (code) { if (details[code]) languages[code] = true; });
      if (!Object.keys(languages).length) return null;
    } else {
      (ours.length ? ours : theirs).forEach(function (code) { languages[code] = true; });
    }
    return {edition:editions[0] || '', languages:languages};
  }

  A.findResumeCopies = function (original, excludedIds, cb) {
    if (!original || original.id == null) { cb(null, []); return; }
    var picked = !!original.pickedCopy;
    // Details for a chosen copy named contradictory IDs or years: offer none.
    if (picked && original.detailsConflict) { cb(null, []); return; }
    // A chosen copy reads its identity with release tags set aside, as its
    // version group did, so "Title (2022) [4K]" still names 2022.
    var identity = picked ? versionIdentity(original) : resumeIdentity(original);
    if (!identity || !identity.id && !(identity.title && identity.year) || resumeSupplement(original)) { cb(null, []); return; }
    var excluded = Object.create(null), currentAccount = A.creds, currentProfile = A.profileId;
    excluded[String(original.id)] = true;
    (Array.isArray(excludedIds) ? excludedIds : []).forEach(function (id) { excluded[String(id)] = true; });
    // A chosen copy also reads release evidence in its title, set below
    // once its group is known.
    var evidence;
    function hintsFor(item) { return picked ? taggedLanguageHints(item, evidence(item)) : resumeLanguageHints(item); }
    var expectedLanguages, hasExpectedLanguage, edition;
    // The audio preference widens an unknown language. Ordinary resume also
    // adds it to a known one; a chosen copy keeps its explicit language.
    function expect(languages, widen) {
      expectedLanguages = languages;
      if (widen || !Object.keys(languages).length) {
        String(A.prefs && A.prefs.audio || '').toLowerCase().split('-').forEach(function (code) {
          if (resumeLanguages.some(function (language) { return language[0] === code; })) expectedLanguages[code] = true;
        });
      }
      hasExpectedLanguage = Object.keys(expectedLanguages).length > 0;
    }
    if (!picked) {
      expect(resumeLanguageHints(original).known, true);
      edition = resumeEdition(original);
    }

    A.discovery.load('movie', function (err, catalog) {
      if (err || currentAccount !== A.creds || currentProfile !== A.profileId || !catalog) {
        cb('Could not load resume alternatives', []);
        return;
      }
      var matches = [];
      function accept(item, index, matchedYear, sameId) {
        var container = resumeContainer(item);
        if (!container || resumeSupplement(item) || (picked ? pickedEdition(item, evidence(item)) : resumeEdition(item)) !== edition) return;
        var hints = hintsFor(item);
        var languageCodes = Object.keys(hints.known);
        // A chosen copy needs a shared named language even from a dual or
        // multi-audio copy; ordinary resume still accepts those.
        if (hasExpectedLanguage && languageCodes.length && (picked || !hints.multiple) &&
            !languageCodes.some(function (code) { return expectedLanguages[code]; })) return;
        excluded[String(item.id)] = true;
        var copy = {id:item.id, ext:container, title:item.title, year:matchedYear, imdbId:imdbIdentity(item),
          badges:Array.isArray(item.badges) ? item.badges.slice() : []};
        var resolution = resumeResolution(item);
        if (resolution) copy.resolution = resolution;
        var languageLabel = resumeLanguages.filter(function (language) { return hints.known[language[0]]; })
          .map(function (language) { return language[1]; }).join(' / ');
        if (languageLabel) copy.language = languageLabel;
        var duration = +(item.durSec || item.durationSec);
        if (duration > 0 && isFinite(duration)) copy.durationSec = duration;
        matches.push({copy:copy, priority:container === 'mp4' ? 2 : container === 'mkv' ? 1 : 0,
          sameId:sameId ? 1 : 0, added:+item.added || 0, index:index});
      }
      if (picked) {
        var chosen = pickedCandidates(catalog, original);
        evidence = function (item) { return releaseEvidence(item.title, chosen.shared); };
        var expected = chosen && pickedExpectations(original, chosen.record, evidence);
        if (!expected) { cb(null, []); return; }
        edition = expected.edition;
        expect(expected.languages, false);
        chosen.matches.forEach(function (match, index) {
          var item = match.item;
          if (item.id == null || excluded[String(item.id)]) return;
          if (identity.year && year(item) && +identity.year !== year(item)) return;
          accept(item, index, match.year, match.sameId);
        });
      } else {
        (catalog.items || []).forEach(function (item, index) {
          if (item.id == null || excluded[String(item.id)]) return;
          if (identity.year && year(item) && +identity.year !== year(item)) return;
          var external = imdbIdentity(item);
          if (identity.id && external && identity.id !== external) return;
          var other = resumeIdentity(item);
          if (!other || identity.year && other.year && identity.year !== other.year) return;
          var sameId = !!identity.id && identity.id === other.id;
          var sameName = !!identity.title && !!identity.year && identity.title === other.title && identity.year === other.year;
          if (!sameId && !sameName) return;
          accept(item, index, other.year, sameId);
        });
      }
      matches.sort(function (a, b) {
        return b.priority - a.priority || b.sameId - a.sameId || b.added - a.added || a.index - b.index;
      });
      cb(null, matches.slice(0, 3).map(function (match) { return match.copy; }));
    });
  };
}(App));
