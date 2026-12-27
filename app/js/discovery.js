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

  // A language's long names count anywhere in a label, its short codes only
  // alone or before a word such as audio.
  resumeLanguages.forEach(function (language) {
    var longNames = [words(language[1])].concat(language.slice(2).filter(function (alias) { return alias.length > 3; }));
    var shortNames = [language[0]].concat(language.slice(2).filter(function (alias) { return alias.length <= 3; }));
    language.pattern = new RegExp('(?:^| )(?:' + longNames.join('|') + ')(?: |$)|^(?:' + shortNames.join('|') + ')(?: (?:audio|dubbed|dub|movies?|films?))?$');
  });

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
        if (language.pattern.test(text)) known[language[0]] = true;
      });
    });
    return {known:known, multiple:multiple};
  }

  // Every single word that alone names an audio language, as the bit of its
  // place in the list above, or several unnamed ones. Any other single word
  // names none, so only longer labels need the patterns.
  var MULTI_AUDIO = 1 << resumeLanguages.length, audioWords = Object.create(null);
  audioWords.multi = audioWords.dual = MULTI_AUDIO;
  resumeLanguages.forEach(function (language, i) {
    language.forEach(function (alias) { audioWords[words(alias)] = 1 << i; });
  });

  function audioLabel(text) {
    var word = text.trim().toLowerCase();
    if (!/[^a-z0-9]/.test(word)) return audioWords[word] || 0;
    var hints = resumeLanguageHints({badges:[text]}), found = hints.multiple ? MULTI_AUDIO : 0;
    resumeLanguages.forEach(function (language, i) { if (hints.known[language[0]]) found |= 1 << i; });
    return found;
  }

  function audioField(value) {
    if (!value) return 0;
    if (Array.isArray(value)) return value.reduce(function (found, text) { return found | (typeof text === 'string' ? audioField(text) : 0); }, 0);
    if (typeof value !== 'string') return 0;
    if (audioWords[value]) return audioWords[value];
    if (/:\/\/|^\s*\/|\\|[?=]/.test(value)) return 0;
    for (var labels = value.slice(0, 80).split(/[,;|\/+&]/), found = 0, i = 0; i < labels.length; i++) found |= audioLabel(labels[i]);
    return found;
  }

  // The audio languages a record names in explicit audio language fields, by
  // their names above, with 'Multi audio' for several unnamed ones, or null.
  // Subtitle and general language fields, paths and addresses are not read,
  // and the provider's own text is never kept. Every listing of a catalog
  // is read, so blank fields and plain names or codes stay cheap.
  A.audioLanguages = function (raw) {
    var found = audioField(raw.audio_language) | audioField(raw.audioLanguage) | audioField(raw.audio_languages) | audioField(raw.audioLanguages);
    if (!found) return null;
    for (var names = [], i = 0; i < resumeLanguages.length; i++) if (found & 1 << i) names.push(resumeLanguages[i][1]);
    if (found & MULTI_AUDIO) names.push('Multi audio');
    return names;
  };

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
    // Every cached Details of this type, read once: their genres and any
    // categories they name join the listing's own on the first build. They
    // are kept apart from the listing's genres so later Details replace
    // them, omissions included.
    var details = Object.create(null);
    (A.mediaDetailsEvidence ? A.mediaDetailsEvidence(type, true) : []).forEach(function (entry) { details[entry.id] = entry; });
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
        mergeQualityEvidence(duplicate, item);
        if (partCats && !duplicate.seriesPart && (inPartCat(item) || seriesPartLabels(item))) duplicate.seriesPart = true;
        return;
      }
      if (key) byId[key] = item;
      if (inPartCat(item)) item.seriesPart = true;
      item.catName = names[item.cat] || item.catName || '';
      item.searchName = A.norm(item.title);
      // The catalog position keeps genre rows in catalog order when Details
      // add a record to them later.
      item.listIndex = items.length;
      items.push(item);
    });
    // extra holds, by ID, the genres Details named this session or, for
    // records without session Details, remembered from earlier launches.
    // listingGenre holds the listing's own genre text of records whose
    // shown genre also carries Details text.
    var context = {type:type, categoryGenres:categoryGenres, items:items, byId:byId, latestYear:latestYear,
      extra:null, listingGenre:Object.create(null)};
    // Genres learned from Details this session, then remembered genres of
    // records whose Details were not read this session.
    var extra = Object.create(null), memory = genreMemory(false), memoryChanged = false, created = false;
    Object.keys(details).forEach(function (id) {
      var item = byId[id];
      if (!item) return;
      extra[id] = detailGenres(details[id], categoryGenres);
      if (!memory && !created) { memory = genreMemory(true); created = true; }
      if (rememberGenres(memory, type, item, extra[id])) memoryChanged = true;
    });
    if (memory) recalledGenres(memory, type, byId, extra);
    if (memoryChanged) saveGenreMemory(memory);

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
      var learned = item.id != null && extra[String(item.id)];
      if (learned) learned.forEach(function (genre) { genres[genre] = true; });
      Object.keys(genres).forEach(function (genre) { genreLists[genre].push(item); });
    });
    // The shown genre adds the Details text once the listing's own rows,
    // duplicates included, have been read.
    Object.keys(details).forEach(function (id) { if (byId[id]) showDetailGenre(context, byId[id], details[id]); });
    context.extra = extra;

    var trending = Object.keys(trendingIds).length ? eligible.filter(function (item) {
      return itemCats(item).some(function (id) { return trendingIds[id]; });
    }) : [];
    state.rankingSources = {picks:pickYears(trending.length ? trending : eligible), genres:genreLists};
    state.genreContext = context;
    return rankCatalog(type, state, {items:items, latest:latestItems(eligible), trending:trending.length > 0});
  }

  // ---- Genres from Details that arrive after the first build
  // Details read anywhere in the app (a Details page, the Home carousel,
  // ratings enrichment) are marked by the API cache. The next fresh load
  // of the catalog replaces each such record's earlier Details or
  // remembered genres with what the new Details name: genres gained join
  // their rows in catalog order, genres no longer named leave them unless
  // the listing's own genre or categories still name them. Only the rows
  // that changed are ranked again. Nothing is fetched and the list is not
  // converted or built again.

  function detailGenres(entry, categoryGenres) {
    var genres = Object.create(null);
    classify(entry.genre || '').forEach(function (genre) { genres[genre] = true; });
    (entry.categories || []).forEach(function (id) {
      (categoryGenres[id] || []).forEach(function (genre) { genres[genre] = true; });
    });
    return Object.keys(genres);
  }

  function listingGenreText(context, item) {
    var id = String(item.id);
    return Object.prototype.hasOwnProperty.call(context.listingGenre, id) ? context.listingGenre[id] : item.genre || '';
  }

  // The shown genre: the listing's own text, then the Details text.
  function showDetailGenre(context, item, entry) {
    var listing = listingGenreText(context, item);
    context.listingGenre[String(item.id)] = listing;
    item.genre = entry.genre && listing !== entry.genre ? [listing, entry.genre].filter(Boolean).join(' / ') : listing;
  }

  // Genres the listing itself names through its genre text and categories.
  function listingGenres(context, item) {
    var genres = Object.create(null);
    classify(listingGenreText(context, item)).forEach(function (genre) { genres[genre] = true; });
    itemCats(item).forEach(function (id) {
      (context.categoryGenres[id] || []).forEach(function (genre) { genres[genre] = true; });
    });
    return genres;
  }

  // Position of item in a genre list kept in catalog order: index is where
  // it is or would be inserted, found tells whether it is there.
  function memberAt(list, item) {
    var low = 0, high = list.length, at = item.listIndex;
    while (low < high) {
      var mid = (low + high) >> 1;
      if (list[mid].listIndex < at) low = mid + 1; else high = mid;
    }
    return {index:low, found:list[low] === item};
  }

  function insertMember(list, item) {
    var place = memberAt(list, item);
    if (place.found) return false;
    list.splice(place.index, 0, item);
    return true;
  }

  function removeMember(list, item) {
    var place = memberAt(list, item);
    if (!place.found) return false;
    list.splice(place.index, 1);
    return true;
  }

  // Genre names whose rows gained or lost a record, or [] when none did.
  function refreshDetails(type, state) {
    var context = state.genreContext, sources = state.rankingSources;
    var entries = A.mediaDetailsEvidence ? A.mediaDetailsEvidence(type, false) : [];
    if (!entries.length || !context || !context.extra || !sources) return [];
    var changed = Object.create(null), memory, memoryChanged = false;
    entries.forEach(function (entry) {
      var item = context.byId[entry.id];
      if (!item) return;
      var genres = detailGenres(entry, context.categoryGenres), old = context.extra[entry.id] || [];
      showDetailGenre(context, item, entry);
      context.extra[entry.id] = genres;
      if (memory === undefined) memory = genreMemory(true);
      if (rememberGenres(memory, type, item, genres)) memoryChanged = true;
      if (year(item) > context.latestYear || typeof item.listIndex !== 'number') return;
      var own = listingGenres(context, item), named = Object.create(null);
      genres.forEach(function (genre) {
        named[genre] = true;
        if (sources.genres[genre] && insertMember(sources.genres[genre], item)) changed[genre] = true;
      });
      old.forEach(function (genre) {
        if (!named[genre] && !own[genre] && sources.genres[genre] && removeMember(sources.genres[genre], item)) changed[genre] = true;
      });
    });
    if (memoryChanged) saveGenreMemory(memory);
    return Object.keys(changed);
  }

  // A cached catalog with only the named genre rows ranked again. The
  // other rows keep their order, which the same score revision produced.
  function rerankGenres(type, state, base, names) {
    var sources = state.rankingSources, started = now(), entries = 0, dirty = Object.create(null), rows = Object.create(null);
    var snapshot = type === 'movie' && A.movieRatings && A.movieRatings.rankingSnapshot ? A.movieRatings.rankingSnapshot() : null;
    names.forEach(function (name) { dirty[name] = true; });
    (base.genres || []).forEach(function (row) { rows[row.name] = row; });
    var catalog = {items:base.items, latest:base.latest, trending:base.trending, picks:base.picks, genres:definitions.map(function (definition) {
      var name = definition[0], items = sources.genres[name];
      if (!dirty[name]) return rows[name] || null;
      entries += items.length;
      return items.length ? {name:name, items:order(type, items, snapshot)} : null;
    }).filter(Boolean)};
    state.rankMs = now() - started;
    state.rankedEntries = entries;
    return catalog;
  }

  // ---- Genres remembered across launches
  // Genres that Details named for a record, kept for the saved Xtream
  // account only and bounded to the most recent records. Each entry holds a
  // hash of the record's exact cleaned title (trimmed only), year and IMDb
  // ID, and applies only while the same ID still lists that identity: a
  // changed letter, accent, case or punctuation mark is another identity.
  // Records without a title and a year or IMDb ID are never remembered.
  // M3U lists keep nothing. Provider metadata is kept for the account, not
  // per profile. Records of earlier versions, which hashed looser titles,
  // are discarded.
  var GENRE_MEMORY = 'velvo_genre_evidence', GENRE_MEMORY_LIMIT = 800, GENRE_MEMORY_VERSION = 3;
  var genreNames = Object.create(null);
  definitions.forEach(function (definition) { genreNames[definition[0]] = true; });

  function hashText(text) {
    var a = 2166136261, b = 5381;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      a ^= c;
      a = (a + (a << 1) + (a << 4) + (a << 7) + (a << 8) + (a << 24)) >>> 0;
      b = ((b << 5) + b + c) >>> 0;
    }
    return a.toString(36) + '.' + b.toString(36);
  }

  function genreIdentity(item) {
    var title = typeof item.title === 'string' ? item.title.trim() : '';
    var y = year(item), imdb = versionImdb(item) || '';
    return title && (y || imdb) && !item.yearConflict && !item.imdbConflict ? hashText(title + '|' + (y || '') + '|' + imdb) : '';
  }

  function genreMemory(create) {
    var scope = A.store && A.accountStoreScope ? A.accountStoreScope(create) : null;
    if (!scope) return null;
    var record = A.store.get(GENRE_MEMORY, null);
    if (!record || record.v !== GENRE_MEMORY_VERSION || record.scope !== scope || !record.entries || typeof record.entries !== 'object' || Array.isArray(record.entries)) {
      record = create ? {v:GENRE_MEMORY_VERSION, scope:scope, entries:{}} : null;
    }
    return record;
  }

  function saveGenreMemory(record) {
    var keys = Object.keys(record.entries);
    keys.slice(0, Math.max(0, keys.length - GENRE_MEMORY_LIMIT)).forEach(function (key) { delete record.entries[key]; });
    A.store.set(GENRE_MEMORY, record);
  }

  // Records what fresh Details say. Details without any genre remove an
  // earlier entry rather than keep a stale one. True when it changed.
  function rememberGenres(record, type, item, genres) {
    if (!record || item.id == null) return false;
    var key = (type === 'movie' ? 'm' : 's') + item.id, identity = genreIdentity(item), old = record.entries[key];
    var text = genres.slice().sort().join('|');
    if (!identity || !text) {
      if (!old) return false;
      delete record.entries[key];
      return true;
    }
    if (old && old[0] === identity && old[1] === text) return false;
    // Re-adding moves the entry to the newest end.
    delete record.entries[key];
    record.entries[key] = [identity, text];
    return true;
  }

  // Adds remembered genres to extra for records not read this session.
  function recalledGenres(record, type, byId, extra) {
    var prefix = type === 'movie' ? 'm' : 's';
    Object.keys(record.entries).forEach(function (key) {
      if (key.charAt(0) !== prefix) return;
      var id = key.slice(1), item = byId[id], entry = record.entries[key];
      if (!item || extra[id] || !Array.isArray(entry) || typeof entry[0] !== 'string' || typeof entry[1] !== 'string' ||
          entry[0] !== genreIdentity(item)) return;
      var genres = entry[1].split('|').filter(function (name) { return genreNames[name] === true; });
      if (genres.length) extra[id] = genres;
    });
  }

  A.forgetGenreEvidence = function () {
    if (A.store) A.store.set(GENRE_MEMORY, null);
  };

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

  // Every repeated row's quality claims stay with the kept listing for
  // version labels, as distinct values: its resolution field values, and
  // the quality tags of its title and badges when those differ from the
  // first row's. Listings without repeated rows never get here.
  function mergeQualityEvidence(kept, row) {
    if (row.resolution) {
      var values = kept.resolution ? kept.resolution.split(',') : [];
      row.resolution.split(',').forEach(function (value) { if (values.indexOf(value) < 0) values.push(value); });
      kept.resolution = values.join(',');
    }
    var badges = Array.isArray(row.badges) ? row.badges : [];
    if (row.title === kept.title && badges.join('|') === (Array.isArray(kept.badges) ? kept.badges : []).join('|')) return;
    var texts = badges.concat([releaseTags(row.title || '').tags]).map(function (text) { return ' ' + tagWords(text) + ' '; });
    qualities.forEach(function (entry) {
      var named = entry[2].some(function (term) { return texts.some(function (text) { return text.indexOf(' ' + term + ' ') >= 0; }); });
      var claims = kept.qualityClaims || [];
      if (named && claims.indexOf(entry[0]) < 0) kept.qualityClaims = claims.concat([entry[0]]);
    });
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

  // Search hits as whole films or shows, grouped before the limit with the
  // same cached index as genre results. rank(item) gives a listing's match
  // tier: 0 best, then 1 and 2, or -1 for no match. Like ungrouped search,
  // tiers come in order and each keeps catalog order. A film sits in the best
  // tier any copy reached, at its first copy there, which is also its card;
  // every eligible copy joins, matched or not. As before grouping, the scan
  // stops once limit films hold the first tier, and a later tier takes no
  // film after limit have entered it. That loses nothing: a film leaves a
  // tier only for a better one, which is shown ahead of it and so leaves
  // one fewer place for that tier. timing as for genreVersions.
  function searchVersions(catalog, type, rank, limit, timing) {
    var started = now(), name = type === 'series' ? 'series' : 'movie', built = versionCache[name];
    var byId = versionIndex(catalog, type), items = catalog && catalog.items || [];
    if (timing) timing.indexMs = built === versionCache[name] ? null : now() - started;
    var tiers = [[], [], []], found = Object.create(null);
    for (var i = 0; i < items.length; i++) {
      var item = items[i], tier = rank(item);
      if (tier !== 0 && tier !== 1 && tier !== 2) continue;
      var group = item && item.id != null ? byId[String(item.id)] : null, hit = group ? found[group.key] : null;
      if (hit && hit.tier <= tier) continue;
      if (tier > 0 && tiers[tier].length >= limit) continue;
      if (hit) hit.moved = true;
      var entry = {item:item, group:group, tier:tier};
      tiers[tier].push(entry);
      if (group) found[group.key] = entry;
      if (tiers[0].length >= limit) break;
    }
    var results = [];
    tiers.forEach(function (list) {
      list.forEach(function (entry) {
        if (!entry.moved && results.length < limit) results.push({item:entry.item, copies:entry.group ? entry.group.copies.slice() : [entry.item]});
      });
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

  // ---- Quality evidence for version labels
  // A conventional tier from frame width and height, read from either side
  // so cropped or anamorphic frames keep theirs: 1920×800 and 1440×1080 are
  // both 1080p, 3840×1600 is 4K. Any other size, such as 2560×1440 or
  // 7680×4320, is shown as measured rather than rounded to a tier it is
  // not. A width alone is read against the widths only. Nonsense sizes
  // give ''.
  function measuredQuality(width, height) {
    width = Math.round(+width || 0);
    height = Math.round(+height || 0);
    if (!(width >= 160 && width <= 16384) || height && !(height >= 90 && height <= 16384)) return '';
    function tier(minWidth, maxWidth, minHeight, maxHeight) {
      return width >= minWidth && width <= maxWidth && (!height || height <= maxHeight) ||
        !!height && height >= minHeight && height <= maxHeight && width <= maxWidth;
    }
    if (tier(3800, 4100, 2100, 2200)) return '4K';
    if (tier(1900, 2050, 1060, 1100)) return '1080p';
    if (tier(1260, 1300, 700, 740)) return '720p';
    if (width < 1260 && (!height || height < 700)) return 'SD';
    return height ? width + '×' + height : '';
  }

  var sizeLabel = /^(\d+)×(\d+)$/;

  // Sort weight of a quality: its tier's, or for a measured size the gap
  // between the tiers it falls in.
  function qualityScore(name) {
    var size = sizeLabel.exec(name || '');
    if (!size) {
      var entry = qualities.filter(function (quality) { return quality[0] === name; })[0];
      return entry ? entry[1] : 0;
    }
    var pixels = +size[1] * +size[2];
    return pixels > 4100 * 2200 ? 5.5 : pixels > 2050 * 1100 ? 4.5 : pixels > 1300 * 740 ? 3.5 : 2.5;
  }

  // Resolution or quality values kept by A.qualityEvidence, as claims:
  // named qualities are explicit, frame sizes and line counts are
  // measurements, which say nothing about scanning.
  var lineTiers = {2160:'4K', 1080:'1080p', 720:'720p', 576:'SD', 480:'SD'};
  function listedQualities(value) {
    var listed = {explicit:[], measured:[]};
    (typeof value === 'string' && value ? value.split(',') : []).forEach(function (text) {
      var size = /^(\d{3,5})x(\d{1,5})$/.exec(text);
      if (size) listed.measured.push(measuredQuality(size[1], size[2]));
      else if (/^\d+$/.test(text)) listed.measured.push(lineTiers[text] || '');
      else listed.explicit.push(/^(?:4K|1080p|1080i|720p|HD|SD)$/.test(text) ? text : text === '2160p' ? '4K' :
        /^(?:576|480|360)[pi]$/.test(text) ? 'SD' : '');
    });
    return listed;
  }

  // The claims of several records, or parts of one, together. frame: their
  // probed video sizes count too.
  function recordClaims(records, frame) {
    var claims = {explicit:[], measured:[]};
    records.forEach(function (record) {
      if (!record || typeof record !== 'object' || Array.isArray(record) || !A.qualityEvidence) return;
      var listed = listedQualities(A.qualityEvidence(record, frame));
      claims.explicit = claims.explicit.concat(listed.explicit);
      claims.measured = claims.measured.concat(listed.measured);
    });
    return claims;
  }

  // HD covers 720p and 1080p. A measured size agrees only with itself. A
  // measured 1080-line frame says nothing about scanning, so it agrees with
  // 1080i; between explicit claims (scan) 1080p and 1080i conflict.
  function compatibleQuality(a, b, scan) {
    return a === b || (a === 'HD' ? /^(?:720p|1080[pi])$/.test(b) : b === 'HD' ? /^(?:720p|1080[pi])$/.test(a) :
      !scan && /^1080[pi]$/.test(a) && /^1080[pi]$/.test(b));
  }

  // The most specific tier all claims allow, '' with none, or null when two
  // claims conflict, as a 4K tag on a copy Details measure at 1280 wide.
  // scan: the claims are all explicit, so their scan types must match.
  function agreedQuality(claims, scan) {
    var result = '';
    for (var i = 0; i < claims.length; i++) {
      var claim = claims[i];
      if (!claim) continue;
      if (!result) result = claim;
      else if (!compatibleQuality(result, claim, scan)) return null;
      else if (result === 'HD' || result === '1080p' && claim === '1080i') result = claim;
    }
    return result;
  }

  // The quality explicit claims and measured sizes of one copy or episode
  // agree on, '' with none or null on a conflict. Explicit claims first, so
  // a measured frame never changes or settles their scan.
  function claimedQuality(explicit, measured) {
    var named = agreedQuality(explicit, true), size = agreedQuality(measured);
    return named === null || size === null ? null : agreedQuality([named, size]);
  }

  // Scan types claims name, 1080p and 1080i. Two of them conflict.
  function namedScans(claims) {
    return ['1080p', '1080i'].filter(function (name) { return claims.indexOf(name) >= 0; });
  }

  // The container movie_data in a movie's cached Details names, exactly as
  // stated, or ''. Playback opens that one, else the listing's, and never
  // one info names. An unfamiliar one still counts: it is another file.
  function detailsContainer(data) {
    var part = data && data.movie_data;
    return part && typeof part === 'object' && part.container_extension ? String(part.container_extension) : '';
  }

  // The container playback opens for a stated extension: MP4 when none is
  // stated, as in A.streamUrl, and '', which matches nothing, for one that
  // is not known. For comparing files only, never for a label.
  function openedContainer(ext) { return resumeContainer({ext:ext || 'mp4'}); }

  // The film or show a decoded size belongs to, read the same way when
  // playback notes the size and when a menu uses it. item is a listing, or
  // what playback knows of one. title (without release tags), year and imdb
  // are '' when unknown. Details already in the session cache fill in a
  // missing year or IMDb ID and name a movie's container (ext, see
  // detailsContainer); nothing is requested. conflict: the listing
  // contradicts itself. years and imdbs are every value the listing and
  // Details state, so a later contradiction between them shows. key and
  // imdbKey are the hashes kept across launches; key is '' without both a
  // title and a year, or when the listing and Details contradict themselves
  // or each other.
  A.sizeIdentity = function (item, type) {
    var imdb = versionImdb(item), identity = resumeIdentity({title:releaseTags(item.title).title, year:item.year});
    var data = A.cachedMediaDetails ? A.cachedMediaDetails(type, item.id) : null;
    var found = {title:identity ? identity.title : '', year:'', imdb:'', ext:type === 'movie' ? detailsContainer(data).toLowerCase() : '',
      conflict:!!(item.yearConflict || item.imdbConflict) || imdb === null || !identity, years:[], imdbs:[]};
    function add(list, value) { if (value && list.indexOf(value) < 0) list.push(value); }
    add(found.years, identity && identity.year);
    add(found.imdbs, A.imdbKey(item.versionImdb));
    add(found.imdbs, A.imdbKey(item.imdbId));
    (data ? A.mediaDetailsParts(type, data) : []).forEach(function (part) {
      A.imdbEvidence(part).ids.forEach(function (id) { add(found.imdbs, id); });
      A.itemYears({title:'', year:''}, part).forEach(function (stated) { add(found.years, stated); });
    });
    found.year = found.years[0] || '';
    found.imdb = found.imdbs[0] || '';
    var clash = found.conflict || found.years.length > 1 || found.imdbs.length > 1;
    found.key = !clash && found.title && found.year ? hashText(found.title + '|' + found.year) : '';
    found.imdbKey = found.imdb ? hashText(found.imdb) : '';
    return found;
  };

  function sameStored(size, identity) {
    return !!identity.key && size.key === identity.key && (!size.imdb || !identity.imdbKey || size.imdb === identity.imdbKey);
  }

  // What episodes say about a show: cached series Details by episode ID,
  // with a size the TV itself decoded this session deciding that episode's
  // frame size, never its scan. A size stored on an earlier launch is one
  // more claim. Either counts only while Details, when cached, still list
  // the episode in the same container, as does the size a scan read in the
  // episode's header (scanned, see copyQuality), one more claim too. Rows
  // repeating an episode ID must agree. Returns
  // the distinct qualities of the episodes, their explicit claims, whether
  // rows of one episode conflict and whether every row Details list has a
  // valid ID (a finite number or a non-blank string, trimmed) and a
  // quality. Without Details the episodes the TV played are only samples.
  function episodeQualities(item, stored, scanned) {
    var episodes = Object.create(null), rows = 0, unmeasured = false, data = A.cachedMediaDetails ? A.cachedMediaDetails('series', item.id) : null;
    var seasons = data && data.episodes && typeof data.episodes === 'object' ? data.episodes : {};
    function entry(id) { return episodes[id] || (episodes[id] = {explicit:[], measured:[], unknown:false, exts:[]}); }
    Object.keys(seasons).forEach(function (season) {
      (Array.isArray(seasons[season]) ? seasons[season] : []).forEach(function (episode) {
        rows++;
        var id = !episode ? '' : typeof episode.id === 'number' ? isFinite(episode.id) ? String(episode.id) : '' :
          typeof episode.id === 'string' ? episode.id.trim() : '';
        if (!id) { unmeasured = true; return; }
        var claims = recordClaims([episode, episode.info], true), known = entry(id);
        if (!claims.explicit.concat(claims.measured).some(Boolean)) known.unknown = true;
        known.explicit = known.explicit.concat(claims.explicit);
        known.measured = known.measured.concat(claims.measured);
        known.exts.push(openedContainer(episode.container_extension));
      });
    });
    var containers = rows ? Object.create(null) : null;
    if (rows) Object.keys(episodes).forEach(function (id) { containers[id] = episodes[id].exts; });
    var kept = stored && stored.series[String(item.id)], identity = kept && A.sizeIdentity(item, 'series');
    if (kept) Object.keys(kept).forEach(function (id) {
      var size = kept[id], tier = sameStored(size, identity) ? measuredQuality(size.width, size.height) : '';
      if (!tier || rows && !(episodes[id] && episodes[id].exts.every(function (ext) { return ext === size.ext; }))) return;
      var known = entry(id);
      known.measured.push(tier);
      known.unknown = false;
    });
    // Details that list no episode at all leave a header's episode out too.
    var listed = data && data.episodes && typeof data.episodes === 'object' && Object.keys(seasons).every(function (season) { return Array.isArray(seasons[season]); });
    var headers = scanned && A.seriesScannedVideo(item, containers || (listed ? Object.create(null) : null));
    if (headers) Object.keys(headers).forEach(function (id) {
      var tier = measuredQuality(headers[id].width, headers[id].height), known = tier && entry(id);
      if (!known) return;
      known.measured.push(tier);
      known.unknown = false;
    });
    var native = A.seriesWorkedVideo ? A.seriesWorkedVideo(item, containers) : null;
    if (native) Object.keys(native).forEach(function (id) {
      var tier = native[id] && measuredQuality(native[id].width, native[id].height);
      if (!tier) return;
      var known = entry(id);
      known.explicit = tier === '1080p' ? namedScans(known.explicit) : [];
      known.measured = [tier];
      known.unknown = false;
    });
    var found = {list:[], explicit:[], conflict:false, complete:false};
    Object.keys(episodes).forEach(function (id) {
      var known = episodes[id], quality = claimedQuality(known.explicit, known.measured);
      if (known.unknown) unmeasured = true;
      if (quality === null) found.conflict = true;
      else if (quality && found.list.indexOf(quality) < 0) found.list.push(quality);
      found.explicit = found.explicit.concat(known.explicit);
    });
    found.complete = rows > 0 && !unmeasured;
    return found;
  }

  // Quality tags of the listing: badges and release tags trailing the
  // title of its first row, and those of its repeated rows.
  function taggedQualities(item, has) {
    var found = qualities.filter(function (entry) { return entry[2].some(has); }).map(function (entry) { return entry[0]; });
    return found.concat(item.qualityClaims || []);
  }

  // The quality of one copy and whether it rests on sampled episodes.
  // Every explicit tag (badges and release tags trailing the title of any
  // row of the listing, never other title words), every value of the
  // listing's and cached Details' resolution and quality fields and every
  // measured frame size must agree, or the quality stays unknown. Explicit
  // claims must also agree on scanning: 1080i and 1080p together are
  // unknown, while a 1080i claim on a measured 1920×1080 frame stays 1080i.
  // For a movie, the size the TV decoded once this copy's clock advanced in
  // this session decides the frame size, never the scan type: with explicit
  // 1080i and 1080p claims a decoded 1080-line frame stays unknown. Decoded
  // sizes count only while the listing keeps the same identity and
  // container. One stored on an earlier launch is just one more measured
  // claim, since an old size cannot tell a wrong tag from a replaced file. A show's episodes
  // are samples: unless every episode Details list has a quality they never
  // narrow or replace the listing's own claim, only contradict it, and alone
  // they are shown as sampled. Episodes that agree only as HD show as HD;
  // 1080i with measured 1080-line frames stays 1080i, as for one copy. A
  // frame size series Details give for the show is such a sample too. A
  // category names the quality only when nothing else does, and only when
  // the record's categories name one. scanned: also count the frame size a
  // track scan of this session read in the header of this exact copy, or of
  // episodes, as one more measured claim like a stored size.
  function copyQuality(item, type, has, stored, scanned) {
    var series = type === 'series', unknown = {quality:'', sampled:false}, quality, own;
    var data = A.cachedMediaDetails ? A.cachedMediaDetails(type, item.id) : null;
    var parts = data && A.mediaDetailsParts ? A.mediaDetailsParts(type, data) : [];
    var listed = listedQualities(item.resolution), stated = recordClaims(parts, !series);
    var claimed = taggedQualities(item, has).concat(listed.explicit, stated.explicit), measured = listed.measured.concat(stated.measured);
    if (!series) {
      var native = A.movieWorkedVideo ? A.movieWorkedVideo(item) : null;
      var decoded = native ? measuredQuality(native.width, native.height) : '';
      if (decoded && decoded !== '1080p') return {quality:decoded, sampled:false};
      if (decoded) {
        var scans = namedScans(claimed);
        return scans.length > 1 ? unknown : {quality:scans[0] || decoded, sampled:false};
      }
      var kept = stored && stored.movies[String(item.id)];
      if (kept && kept.ext === openedContainer(detailsContainer(data) || item.ext) && sameStored(kept, A.sizeIdentity(item, 'movie'))) {
        measured.push(measuredQuality(kept.width, kept.height));
      }
      var header = scanned && A.movieScannedVideo(item);
      if (header) measured.push(measuredQuality(header.width, header.height));
    }
    own = claimedQuality(claimed, measured);
    if (series) {
      var episodes = episodeQualities(item, stored, scanned), found = episodes.list;
      recordClaims(parts.map(function (part) { return {video:part.video}; }), true).measured.forEach(function (sample) {
        if (sample && found.indexOf(sample) < 0) found.push(sample);
      });
      if (own === null || episodes.conflict || namedScans(claimed.concat(episodes.explicit)).length > 1 || found.some(function (name, i) {
        return own && !compatibleQuality(own, name) || found.slice(i + 1).some(function (other) { return !compatibleQuality(name, other); });
      })) return unknown;
      var lines = found.every(function (name) { return /^1080[pi]$/.test(name); });
      var shared = lines ? agreedQuality(found) : found.length > 1 ? 'HD' : found[0];
      if (episodes.complete) quality = agreedQuality([own, shared]);
      // A show known only by 1080 lines takes a scan from episodes as a sample.
      else if (shared && (!own || own === '1080p' && shared === '1080i')) return {quality:shared, sampled:true};
      else quality = own;
    } else quality = own;
    if (quality === null) return unknown;
    if (!quality) {
      var named = Object.create(null);
      categoryNames(item, type).forEach(function (name) {
        var text = ' ' + tagWords(name) + ' ';
        qualities.forEach(function (entry) {
          if (entry[2].some(function (term) { return text.indexOf(' ' + term + ' ') >= 0; })) named[entry[0]] = true;
        });
      });
      var names = Object.keys(named);
      if (names.length === 1) quality = names[0];
    }
    return {quality:quality, sampled:false};
  }

  // Names of every category the record is filed under, or its first
  // category's name when the categories are not loaded.
  function categoryNames(item, type) {
    var list = A.cats && A.cats[type === 'series' ? 'series' : 'movie'], ids = itemCats(item);
    if (!list || !ids.length) return [item.catName || ''];
    var names = [];
    ids.forEach(function (id) {
      for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) { names.push(list[i].name); return; }
    });
    return names.length ? names : [item.catName || ''];
  }

  // Labels read explicit tags: provider badges and release tags trailing the
  // title, never other words of the title. See copyQuality for the quality.
  function versionTraits(item, type, stored) {
    var badges = Array.isArray(item.badges) ? item.badges : [], tags = releaseTags(item.title).tags;
    var explicit = badges.concat([tags]).map(function (text) { return ' ' + tagWords(text) + ' '; });
    function has(term) { return explicit.some(function (text) { return text.indexOf(' ' + term + ' ') >= 0; }); }
    function tier(list, within) { return list.filter(function (entry) { return entry[entry.length - 1].some(within); }); }
    // A size from a header alone changes the label, never the order.
    var ranked = copyQuality(item, type, has, stored), scan = type === 'series' ? A.seriesScannedVideo : A.movieScannedVideo;
    var found = scan && scan(item) ? copyQuality(item, type, has, stored, true) : ranked;
    var rip = tier(prerelease, has).pop();
    var hints = taggedLanguageHints(item, tags);
    var language = languageLabel(hints);
    var cutText = tagWords(badges.concat([tags]).join(' ')), cut = cuts.filter(function (entry) { return entry[0].test(cutText); })[0];
    var source = sources.filter(function (entry) { return entry[1].some(has); })[0];
    var ext = resumeContainer(item);
    return {
      quality:found.quality, sampled:!!found.quality && found.sampled, score:qualityScore(ranked.quality), rip:rip ? rip[0] : '', ripRank:rip ? rip[1] : 0,
      hdr:has('dolby vision') || has('dovi') ? 'Dolby Vision' : has('hdr') || has('hdr10') ? 'HDR' : '',
      language:language, audio:language,
      cut:cut ? cut[1] : '', source:source ? source[0] : '', ext:ext ? ext.toUpperCase() : ''
    };
  }

  // What tells a movie copy of unknown quality apart, all from data already
  // loaded: the container playback would open (see detailsContainer), the
  // audio languages it is tagged with or else
  // that its explicit fields or the cached tracks of this exact source
  // name (never subtitles), and a bitrate cached Details state with a
  // unit. A bare number may be any unit, so it is not shown, and no bitrate
  // suggests a quality.
  function describeUnknown(trait, item) {
    var data = A.cachedMediaDetails ? A.cachedMediaDetails('movie', item.id) : null;
    var parts = data ? A.mediaDetailsParts('movie', data) : [], names = (item.audioNames || []).slice(), rates = [];
    var ext = detailsContainer(data) || item.ext;
    parts.forEach(function (part) {
      names = names.concat(A.audioLanguages(part) || []);
      [part.bitrate, part.bit_rate, part.video_bitrate].forEach(function (value) {
        var match = typeof value === 'string' && /^(\d{1,6}(?:\.\d{1,3})?)\s*([kKmM])(?:bps|bits?\/s|b\/s)$/.exec(value.trim());
        var rate = match ? +match[1] * (/m/i.test(match[2]) ? 1000 : 1) : 0;
        if (rate >= 100 && rate <= 200000 && rates.indexOf(rate) < 0) rates.push(rate);
      });
    });
    trait.ext = resumeContainer({ext:ext}).toUpperCase();
    trait.bitrate = rates.length !== 1 ? '' : rates[0] < 1000 ? Math.round(rates[0]) + ' kbps' : Math.round(rates[0] / 100) / 10 + ' Mbps';
    if (trait.audio) return;
    var probe = A.peekProbe && A.streamUrl ? A.peekProbe(A.streamUrl('movie', item.id, ext)) : null;
    (probe && Array.isArray(probe.audio) ? probe.audio : []).forEach(function (track) { if (track && track.lang) names.push(String(track.lang)); });
    if (names.length) trait.audio = languageLabel(resumeLanguageHints({badges:names}));
  }

  function languageLabel(hints) {
    var names = resumeLanguages.filter(function (language) { return hints.known[language[0]]; }).map(function (language) { return language[1]; });
    return names.length > 1 ? names.slice(0, 2).join(' / ') : hints.multiple ? 'Multi-audio' : names[0] || '';
  }

  // Short labels for the version menu: quality first, then only the details
  // that differ between copies. Identical copies stay individually numbered.
  // mark is {id, recent}: the copy that last advanced this session (recent),
  // or a stored verified alternate whose time is unknown. type 'series'
  // reads show listings; anything else reads movie copies.
  // Among several movie copies, one of unknown quality leads with what tells
  // it apart (describeUnknown), numbered whenever that is the same for
  // several, and detail says that its quality is unknown. copy is the
  // number that ends the label, or ''.
  function versionOptions(copies, mark, type) {
    copies = copies || [];
    // Decoded sizes of earlier launches, read from storage once per menu.
    var stored = A.decodedSizes ? A.decodedSizes() : null;
    var traits = copies.map(function (item) { return versionTraits(item, type === 'series' ? 'series' : 'movie', stored); });
    function varies(name) {
      return traits.some(function (trait) { return trait[name] !== traits[0][name]; });
    }
    var described = traits.map(function (trait, i) {
      if (type === 'series' || copies.length < 2 || trait.quality || trait.rip) return false;
      describeUnknown(trait, copies[i]);
      return true;
    });
    var show = {audio:varies('audio'), language:varies('language'), cut:varies('cut'), source:varies('source')};
    var parts = traits.map(function (trait, i) {
      if (described[i]) return [trait.ext, trait.hdr, show.audio && trait.audio, show.cut && trait.cut, show.source && trait.source].filter(Boolean);
      var list = trait.rip ? [trait.rip] : [trait.quality ? trait.quality + (trait.sampled ? ' (sampled)' : '') : 'Quality unknown'];
      if (!trait.rip && trait.hdr) list.push(trait.hdr);
      if (show.language && trait.language) list.push(trait.language);
      if (show.cut && trait.cut) list.push(trait.cut);
      if (show.source && trait.source && !trait.rip) list.push(trait.source);
      return list;
    });
    // Add the container only where it separates copies with the same label.
    var exts = Object.create(null);
    parts.forEach(function (list, i) {
      if (described[i]) return;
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
      var copy = counts[text] > 1 && (described[index] || seen[text] > 1) ? 'Copy ' + seen[text] : '', unknown = described[index];
      var detail = unknown ? [text || copy ? 'Quality unknown' : '', trait.bitrate].filter(Boolean).join(' · ') : '';
      return {item:item, label:[text, copy].filter(Boolean).join(' · ') || 'Quality unknown', copy:copy, detail:detail,
        tag:marked ? (mark.recent ? 'Last worked' : 'Verified') : '', marked:marked ? 1 : 0,
        rip:trait.ripRank, score:trait.score, hdr:trait.hdr ? 1 : 0, index:index};
    });
    options.sort(function (a, b) {
      return b.marked - a.marked || a.rip - b.rip || b.score - a.score || b.hdr - a.hdr || a.index - b.index;
    });
    return options.map(function (option) { return {item:option.item, label:option.label, copy:option.copy, detail:option.detail, tag:option.tag, prerelease:option.rip > 0}; });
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
      rankMs:null, rankedEntries:null, rerankMs:null, genreUpdates:null, genreEntries:null, versionIndexMs:null, groupMs:null, cards:null,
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
        ['listings', 'rankedEntries', 'genreUpdates', 'genreEntries', 'cards'].forEach(function (name) {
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
    searchVersions:searchVersions,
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
          var updated = refreshDetails(type, state);
          var reranked = state.rankingSources && state.rankingRevision !== revision(type);
          if (reranked) state.catalog = rankCatalog(type, state, state.catalog);
          else if (updated.length) state.catalog = rerankGenres(type, state, state.catalog, updated);
          var ranked = reranked || updated.length > 0;
          cb(null, state.catalog, {cachedLoad:1, rerankMs:ranked ? state.rankMs : null, rankedEntries:ranked ? state.rankedEntries : null,
            genreUpdates:updated.length});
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

  A.subtitleRelease = {
    title: function (title) {
      var name = releaseTags(title).title, tokens = titleTokens(name), i = 0;
      while (i < tokens.length - 1 && tokens[i].bracket && tagKind(tokens[i].text.slice(1, -1))) i++;
      return i ? name.slice(tokens[i].start) : name;
    },
    cut: function (item, parentOnly) {
      // For unattended downloads also treat unbracketed cut names as a
      // possible edition. It is safer to skip an ambiguous release.
      return item.subtitleCut || pickedEdition(item, [item.title, parentOnly ? '' : item.epTitle]);
    },
    agreedCut: function (values) {
      var named = values.filter(Boolean), cut = named[0] || '';
      if (typeof cut !== 'string' || named.some(function (value) { return value !== cut; })) return null;
      var parts = cut.split('|');
      if (cut && parts.some(function (part) {
        return !cuts.some(function (entry) { return entry[1] === part; });
      })) return null;
      if (parts.indexOf('Theatrical') >= 0 && parts.some(function (part) {
        return /^(?:Extended|Director’s Cut|Unrated|Uncut|Unabridged|Uncensored|Final Cut|Ultimate Cut|Alternate Cut)$/.test(part);
      })) return null;
      return cut;
    }
  };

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
        var subtitleCut = A.subtitleRelease.cut(item);
        if (subtitleCut) copy.subtitleCut = subtitleCut;
        var listingImdb = A.imdbKey(item.imdbId), versionImdb = A.imdbKey(item.versionImdb);
        if (item.imdbConflict || item.yearConflict || (listingImdb && versionImdb && listingImdb !== versionImdb)) copy.subtitleDetailsConflict = true;
        if (listingImdb || versionImdb) copy.subtitleDetailsImdb = versionImdb || listingImdb;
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
