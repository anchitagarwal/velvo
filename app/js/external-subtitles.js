/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (A) {
  'use strict';
  var API = 'https://api.opensubtitles.com/api/v1';
  var KEY_NAME = 'velvo_opensubtitles_key';
  var MAX_TEXT = 200000;
  var HASH_BLOCK = 65536;
  var QUOTA_NAME = 'velvo_subtitle_quota', CHECKS_NAME = 'velvo_subtitle_checks';
  // Files the picker may download for one copy, all plays together, and the
  // number of copies and accounts whose downloads are remembered.
  var MAX_CHECKS = 10, MAX_CHECKED_COPIES = 300, MAX_CHECKED_ACCOUNTS = 4;
  var HOUR = 3600000;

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
    function finish(err, value) { if (!done) { done = true; cb(err, value, xhr); } }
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

  // ---- download allowance of the API key
  // After the service says none is left, or to slow down, the picker asks for
  // nothing until the time it gave. A search by hand is still sent. What this
  // session has heard counts, whether or not storage took it.
  //
  // Each key entered is saved in one write with a new random code, and a hold
  // names the key it belongs to by that code. A hold that storage kept against
  // our will is therefore not taken for one of a later key after a restart.
  // Earlier versions saved the key as text and the hold without a code.
  var keyVersion = 0; // counts the changes of the key
  var heard;          // {until, id}, null for no hold, undefined before any answer
  function savedKey() {
    var saved = A.store.get(KEY_NAME, ''), record = saved && typeof saved === 'object' ? saved : {key: saved};
    return {key: typeof record.key === 'string' ? record.key : '', id: typeof record.id === 'string' ? record.id : ''};
  }
  function downloadHold() {
    if (heard !== undefined) return heard;
    var hold = A.store.get(QUOTA_NAME, null);
    return hold && (hold.id || '') === savedKey().id ? hold : null;
  }
  function holdDownloads(until) {
    var id = until ? savedKey().id : '';
    heard = until ? (id ? {until: until, id: id} : {until: until}) : null;
    A.store.set(QUOTA_NAME, heard);
  }
  function heldUntil() {
    var hold = downloadHold(), until = hold && hold.until, now = Date.now();
    // A TV clock that was wrong must not block downloads for longer than a day.
    return typeof until === 'number' && until > now && until - now <= 25 * HOUR ? until : 0;
  }

  // The seconds a reply asks to wait, given as such or as a date, or 0. The
  // date is compared with the reply's own when it has one: a TV clock can be off.
  function retryAfter(xhr, now) {
    function header(name) { try { return xhr.getResponseHeader(name) || ''; } catch (e) { return ''; } }
    var value = String(header('Retry-After')).trim(), date;
    if (!value) return 0;
    if (isFinite(value)) return +value;
    date = Date.parse(value);
    return isNaN(date) ? 0 : (date - (Date.parse(header('Date')) || now)) / 1000;
  }

  // What the answer to a download request says about the allowance.
  // refused: nothing was handed out. limited: ask for no further file now.
  // An answer to a request from before the key was changed, even if the same
  // key is back, holds and frees nothing.
  function allowance(xhr, body, version) {
    var status = xhr.status, remaining = null, now = Date.now(), until = 0;
    if (!body) try { body = JSON.parse(xhr.responseText); } catch (e) { /* no details */ }
    if (body && body.remaining != null && isFinite(body.remaining)) remaining = +body.remaining;
    var rate = status === 429;
    // 406 also answers a file that cannot be had while downloads remain.
    var limited = rate || (status === 406 && !(remaining > 0)) || (remaining !== null && remaining <= 0);
    if (rate) {
      var wait = retryAfter(xhr, now);
      until = now + Math.min(HOUR, wait > 0 ? Math.max(5, wait) * 1000 : 60000);
    } else if (limited) {
      var reset = Date.parse((body && body.reset_time_utc) || '');
      until = reset > now ? Math.min(reset, now + 24 * HOUR) : now + HOUR;
    }
    if (version !== keyVersion) { /* another allowance */ }
    else if (limited) holdDownloads(until);
    else if (remaining > 0 && downloadHold()) holdDownloads(0);
    return {status: status, remaining: remaining, limited: limited, refused: limited && status >= 400 || status === 401 || status === 403 || status === 406};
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

  function english(lang) { return /^(en|eng)(-|$)/i.test(lang || ''); }

  // Automatic subtitles belong to the active profile and saved account.
  // Without a saved account or storage they last for this session.
  var session = {};
  function scopedRecord(name, create) {
    var scope = A.accountStoreScope && A.accountStoreScope(create, true);
    if (!scope) {
      if (session.creds !== A.creds || session.profile !== A.profileId) session = {creds: A.creds, profile: A.profileId};
      return session[name] || (session[name] = {scope: null, entries: {}});
    }
    var record = A.store.get(A.pk(name), null);
    return record && record.scope === scope && record.entries && typeof record.entries === 'object' ? record : {scope: scope, entries: {}};
  }
  function automaticLibrary(create) { return scopedRecord('velvo_auto_subtitles', create); }

  // ---- subtitles saved by hand
  // They belong to the active profile and saved account too. In a profile's
  // record a scope of the account stands before the key of the video, see
  // A.accountFiles. Keys without one are from versions that kept no account:
  // those subtitles belong to the account that was saved then. Nothing of
  // another account is shown, changed or removed for that.
  var MANUAL_NAME = 'velvo_external_subtitles';
  function library() {
    var data = A.store.get(A.pk(MANUAL_NAME), null);
    return plainObject(data) ? data : {};
  }
  function accountFiles(create) {
    return A.accountFiles ? A.accountFiles(create) : {scope: A.accountStoreScope ? A.accountStoreScope(create, true) : null, old: false};
  }
  function savedAccount() { return !!A.accountSaved && A.accountSaved(); }
  // Without a scope they last for this session.
  function savedByHand(item) {
    var key = subtitleKey(item), data = library(), files = accountFiles(Object.keys(data).length > 0);
    return (files.scope ? data[files.scope + key] : scopedRecord('manual').entries[key]) || (files.old ? data[key] : undefined);
  }

  // Whether two keys of automaticTarget name the same copy of the same film
  // or episode. A year or IMDb ID known to only one of them, as before and
  // after Details loaded, is no contradiction. Another cut is another copy.
  function sameCopy(a, b) {
    var fixed = [0, 1, 2, 6, 7, 8, 9], loose = [4, 5];
    return fixed.every(function (i) { return a[i] === b[i]; }) && loose.every(function (i) { return !a[i] || !b[i] || a[i] === b[i]; }) &&
      (a[3] === b[3] || !!a[5] && a[5] === b[5]);
  }
  function keyOf(entries, key) {
    if (Object.prototype.hasOwnProperty.call(entries, key)) return key;
    var wanted = JSON.parse(key);
    return Object.keys(entries).filter(function (other) {
      try { return sameCopy(JSON.parse(other), wanted); } catch (e) { return false; }
    })[0] || '';
  }
  // The key for writing keeps what either one knows.
  function moveEntry(entries, key) {
    var old = keyOf(entries, key), entry = old && entries[old], next = JSON.parse(key);
    if (old && old !== key) {
      var before = JSON.parse(old);
      next[4] = next[4] || before[4];
      next[5] = next[5] || before[5];
      delete entries[old];
      entries[JSON.stringify(next)] = entry;
    }
    return JSON.stringify(next);
  }

  function checkedFiles(entry) { return entry && Array.isArray(entry.ids) ? entry.ids : []; }

  // ---- downloads spent, by account
  // An account must be known again after another one was used, or its files
  // would be downloaded twice. Each profile's record holds a random salt and
  // an account is a short code made with it from the server, the username and,
  // for a list, the usual choices of format. That works for the usual
  // addresses only: a server without a path, or its get.php with a username,
  // a password and nothing unknown. Any other part may be a secret, and even a
  // code would let someone test a guess at it, so '' is the name of those.
  function accountName(creds) {
    creds = creds || {};
    var list = creds.type === 'm3u', address = String((list ? creds.url : creds.base) || '').trim(), fields = {}, known = true;
    var parts = (list ? /^(https?):\/\/([^\/?#@:\s]+)(?::(\d+))?\/get\.php\?([^?#;\s]+)$/i : /^(?:(https?):\/\/)?([^\/?#@:\s]+)(?::(\d+))?\/*$/i).exec(address);
    if (!parts) return '';
    if (list) parts[4].split('&').forEach(function (field) {
      var pair = /^(username|password|type|output)=([^=]+)$/i.exec(field), name = pair && pair[1].toLowerCase();
      if (!pair || Object.prototype.hasOwnProperty.call(fields, name) ||
          name === 'type' && !/^m3u(?:_plus)?$/.test(pair[2]) || name === 'output' && !/^(?:ts|mpegts|hls|m3u8|rtmp)$/.test(pair[2])) known = false;
      else fields[name] = pair[2];
    });
    var scheme = (parts[1] || 'http').toLowerCase(), user = String((list ? fields.password && fields.username : creds.user) || '');
    return known && user ? JSON.stringify([list ? 'm3u' : 'xtream', scheme, parts[2].toLowerCase(), parts[3] || (scheme === 'https' ? '443' : '80'), user,
      fields.type || '', fields.output || '']) : '';
  }
  // Those go by a random scope of the saved account, which only a new
  // password outlives, or by their place among those of this session.
  var sessionLists = [];
  function listName(saved) {
    if (saved) return 'list ' + (accountFiles(false).scope || '');
    var creds = A.creds || {}, address = JSON.stringify([creds.type, creds.url, creds.base, creds.user, creds.pass]);
    if (sessionLists.indexOf(address) < 0) sessionLists.push(address);
    return 'list ' + sessionLists.indexOf(address);
  }
  function accountCode(salt, name) {
    var text = salt + name + salt, h = 2166136261;
    for (var i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
    }
    return 'a' + ((h ^ h >>> 15) >>> 0).toString(36);
  }
  function plainObject(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }

  // The active account's part of the active profile's record. Without a saved
  // account it lasts for this session.
  var sessionChecks = {};
  function spending() {
    var saved = !!A.accountSaved && A.accountSaved();
    var record = saved ? A.store.get(A.pk(CHECKS_NAME), null) : sessionChecks[A.profileId];
    if (!plainObject(record) || typeof record.salt !== 'string' || !record.salt || !plainObject(record.accounts)) {
      record = {salt: Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2), accounts: {}};
    }
    var name = accountName(A.creds), code = accountCode(record.salt, name || listName(saved)), account = record.accounts[code];
    if (!plainObject(account) || !plainObject(account.entries)) account = {at: 0, entries: {}};
    if (!name) account.anonymous = true;
    return {saved: saved, record: record, code: code, account: account, entries: account.entries};
  }

  // Drops the oldest members of a record beyond a limit, but not one of them.
  function bound(all, limit, kept) {
    var keys = Object.keys(all);
    if (keys.length > limit) keys.filter(function (key) { return key !== kept; })
      .sort(function (a, b) { return ((all[a] && all[a].at) || 0) - ((all[b] && all[b].at) || 0); })
      .slice(0, keys.length - limit).forEach(function (key) { delete all[key]; });
  }

  // Records a download before it is asked for, so one that was cut short
  // still counts. False when it may not or could not be recorded.
  function changeChecks(item, row, add) {
    var target = automaticTarget(item);
    if (!target || row.automaticKey !== target.key) return false;
    // A saved account outlives this session, so its downloads must as well,
    // and there must be room to keep the winner.
    if (A.accountSaved && A.accountSaved() ? !A.accountStoreScope(true, true) : A.store.get('iptv_creds', null)) return false;
    var spent = spending(), entries = spent.entries, accounts = spent.record.accounts;
    var key = moveEntry(entries, target.key), before = checkedFiles(entries[key]);
    var ids = before.filter(function (id) { return id !== row.id; });
    if (add) {
      if (ids.length !== before.length || ids.length >= MAX_CHECKS) return false;
      ids.push(row.id);
    }
    if (ids.length) entries[key] = {ids: ids, at: Date.now()}; else delete entries[key];
    bound(entries, MAX_CHECKED_COPIES, key);
    spent.account.at = Date.now();
    accounts[spent.code] = spent.account;
    // Lists of earlier sign-ins cannot come back.
    if (spent.saved) Object.keys(accounts).forEach(function (code) {
      if (code !== spent.code && accounts[code] && accounts[code].anonymous) delete accounts[code];
    });
    bound(accounts, MAX_CHECKED_ACCOUNTS, spent.code);
    if (!spent.saved) { sessionChecks[A.profileId] = spent.record; return true; }
    A.store.set(A.pk(CHECKS_NAME), spent.record);
    return (checkedFiles(spending().entries[key]).indexOf(row.id) >= 0) === add;
  }

  // Whether the search says a result covers only a part of the video: one
  // file of several, or only the lines in a foreign language. A disc number
  // counts in the release or file name, but not within the title.
  function partial(attrs, title) {
    var file = attrs.files[0];
    function words(text) { return ' ' + String(text || '').toLowerCase().replace(/['’‘]/g, '').replace(/[\u0000-\u002f\u003a-\u0060\u007b-\u00bf]+/g, ' ').trim() + ' '; }
    function disc(text) { return / cd ?[1-9](?: ?of ?[2-9])? /.test(words(text).replace(words(title), '  ')); }
    return attrs.files.length > 1 || +attrs.nb_cd > 1 || +file.cd_number > 1 || attrs.foreign_parts_only === true ||
      disc(attrs.release) || disc(file.file_name);
  }

  // The order in which files are tried, from what the search says about them.
  function order(a, b) {
    return Number(b.match) - Number(a.match) || b.edition - a.edition || (a.doubt || 0) - (b.doubt || 0) ||
      Number(a.hearingImpaired) - Number(b.hearingImpaired) || b.downloads - a.downloads || a.id - b.id;
  }
  // One row for each file, the first of any repeated ones.
  function distinctRows(rows) {
    var seen = {};
    return rows.filter(function (row) { var first = !seen[row.id]; seen[row.id] = true; return first; });
  }

  function saveEntry(data, key, row, raw) {
    data[key] = { text: raw, language: row.language, release: row.release, id: row.id, added: Date.now() };
    var bytes = 0;
    Object.keys(data).sort(function (a, b) { return data[b].added - data[a].added; }).forEach(function (k) {
      bytes += data[k].text.length;
      if (bytes > 900000 && k !== key) delete data[k];
    });
  }

  function imdbNumber(id) {
    var digits = /^(?:tt)?0*([1-9]\d{0,11})$/i.exec(A.imdbKey(id) || String(id || '').trim());
    return digits ? digits[1] : '';
  }

  function titleKey(title) {
    return String(title || '').toLowerCase().replace(/['’‘]/g, '').replace(/[\s:;.,!?_/"“”()[\]\-–—]+/g, ' ').trim();
  }

  function movieYear(value) {
    var match = /^(?:18|19|20|21)\d\d$/.exec(String(value || ''));
    return match ? +match[0] : 0;
  }

  function movieName(raw) {
    var clean = A.clean(raw);
    var title = A.subtitleRelease.title(clean.title);
    var edition = /\s+[-(]?\s*(?:extended|uzun versiyon|theatrical|director['’]?s (?:cut|edition)|cinema cut|unrated|uncut|unabridged|final cut|ultimate cut|alternate cut|international cut|special edition|collectors? edition|anniversary edition|roadshow)(?:\s+(?:cut|edition|version))?\)?$/i;
    title = title.replace(edition, '');
    var date = /(?:\s*\(\s*((?:18|19|20|21)\d\d)\s*\)|\s+[-–—]\s*((?:18|19|20|21)\d\d))\s*$/.exec(title);
    var year = movieYear(date && (date[1] || date[2])), cleanedYear = movieYear(clean.year);
    if (date) title = title.slice(0, date.index).replace(edition, '');
    return {title:title.trim(), name:titleKey(title), year:year || cleanedYear,
      conflict:clean.yearConflict || !!(cleanedYear && year && cleanedYear !== year)};
  }

  // withYear also gives the year of a series and lets it stand in for an
  // IMDb ID that no record has. It never replaces a rejected identity.
  function automaticTarget(item, parentOnly, withYear) {
    // Continue Watching and My List reopen saved display data. Only scoped
    // evidence from the earlier record can supply the missing identity.
    var history = item.subtitleHistory;
    if (history !== undefined && (!history || !history.scope || !A.accountStoreScope ||
        history.scope !== A.accountStoreScope(false))) return null;
    var favorite = history && history.name ? history : null;
    // My List's display fields can come from Details. Use the earlier
    // verified identity to check the current Details instead.
    var listing = favorite ? {} : item.listing || {}, series = item.kind === 'series';
    if (item.subtitleUnverified || item.detailsConflict || item.subtitleDetailsConflict ||
        item.imdbConflict || item.yearConflict || listing.imdbConflict || listing.yearConflict) return null;
    var ids = [item.subtitleDetailsImdb, listing.versionImdb, listing.imdbId, history && history.imdb];
    var listedId = '';
    if (!series) {
      // Saved display metadata can contain the Details ID. Carry the
      // original listing's ID separately so it remains independent evidence.
      listedId = history ? imdbNumber(history.listedImdb) : imdbNumber(listing.versionImdb) || imdbNumber(listing.imdbId);
      ids.push(listedId, item.versionImdb, item.imdbId);
    }
    ids = ids.map(imdbNumber).filter(Boolean);
    var imdb = ids[0] || '';
    if (ids.some(function (id) { return id !== imdb; })) return null;
    if (series && (listing.seriesPart || !imdb && (!withYear || history !== undefined) ||
        (!parentOnly && (item.season == null || !(+item.season >= 0) || !(+item.epNum > 0))))) return null;
    var savedCut = history && history.cut;
    if (series && history) {
      // Older series history dropped parent cuts. Older favorites are
      // usable if they explicitly named a parent cut.
      if (typeof history.parentCut === 'string') savedCut = history.parentCut;
      else if (!favorite || !savedCut) return null;
    }
    var primary = series ? {title:String(item.title || '').trim(), name:titleKey(item.title)} : movieName(item.title);
    var title = primary.title, name = primary.name;
    var detailsNames = item.subtitleDetailsTitles || [];
    var cuts = [A.subtitleRelease.cut(item, series), A.subtitleRelease.cut(listing, series), savedCut];
    detailsNames.forEach(function (text) { cuts.push(A.subtitleRelease.cut({title:text})); });
    var cut = A.subtitleRelease.agreedCut(cuts);
    if (cut !== null && series && !parentOnly) {
      cut = A.subtitleRelease.agreedCut([cut, A.subtitleRelease.cut({title:item.epTitle})]);
    }
    if (cut === null || !name || /:\/\/|^www\.|\\/i.test(title) ||
        (favorite && (name !== favorite.name || (!series && cut !== favorite.cut)))) return null;
    var years = [];
    if (!series) {
      var names = [primary, movieName(listing.title)].concat(detailsNames.map(movieName));
      // A different title needs independent ID evidence from both sides.
      var matchingIds = listedId && listedId === imdbNumber(item.subtitleDetailsImdb === undefined ? item.imdbId : item.subtitleDetailsImdb);
      if (names.some(function (entry) { return entry.conflict || (entry.name && entry.name !== name && !matchingIds); })) return null;
      years = [item.year, listing.year, history && history.year].concat(names.map(function (entry) { return entry.year; }))
        .map(movieYear).filter(Boolean);
    } else if (withYear) years = [item.year, listing.year].map(movieYear).filter(Boolean);
    var year = years[0] || 0;
    if ((!imdb && !year) || years.some(function (value) { return value !== year; })) return null;
    var key = JSON.stringify([item.kind, String(item.id), item.ext || '', name, year, imdb, cut,
      series ? String(item.seriesId || '') : '', series ? +item.season : 0, series ? +item.epNum : 0]);
    return {key:key, imdb:imdb, title:title, name:name, year:year, cut:cut, listedImdb:listedId};
  }

  // The metadata search uses feature identity and named cuts because it
  // does not read the media file for a fingerprint.
  function automaticMatch(item, target, attrs, file) {
    if (!english(attrs.language)) return false;
    var feature = attrs.feature_details || {}, series = item.kind === 'series';
    var actualId = imdbNumber(series ? feature.parent_imdb_id : feature.imdb_id);
    if (series) {
      if (target.imdb !== actualId || feature.season_number == null ||
          +feature.season_number !== +item.season || +feature.episode_number !== +item.epNum) return false;
    } else {
      if (target.imdb && actualId && target.imdb !== actualId) return false;
      if (target.year && feature.year && target.year !== +feature.year) return false;
      if (!(target.imdb && target.imdb === actualId) &&
          !(target.year && target.year === +feature.year && target.name === movieName(feature.title || feature.movie_name).name)) return false;
    }
    return target.cut === A.subtitleRelease.cut({badges:[attrs.release, file.file_name]});
  }

  A.externalSubtitle = {
    key: function () { return savedKey().key; },
    saveKey: function (key) {
      if (key === savedKey().key) return;
      var id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
      A.store.set(KEY_NAME, {key: key, id: id});
      // The allowance goes with the key. One that storage refused changes nothing.
      if (savedKey().id === id) { keyVersion++; holdDownloads(0); }
    },
    keyVersion: function () { return keyVersion; },
    canMatch: function (item) { return !!automaticTarget(item); },
    // {title, name, year, imdb, cut} if the records of an item agree, or null.
    identity: function (item) { return automaticTarget(item, false, true); },
    movieName: movieName,
    favoriteEvidence: function (item) {
      var source = A.extend({}, item, {kind:item.type});
      var target = automaticTarget(source, true);
      var scope = target && A.accountStoreScope && A.accountStoreScope(true);
      if (!scope) return null;
      return source.kind === 'series' ? {scope:scope, imdb:target.imdb, parentCut:target.cut, name:target.name} :
        {scope:scope, imdb:target.imdb, year:target.year, cut:target.cut, name:target.name, listedImdb:target.listedImdb};
    },
    historyEvidence: function (item) {
      // Episode release evidence belongs to the episode loaded from Details.
      var target = automaticTarget(item, true);
      var scope = target && A.accountStoreScope && A.accountStoreScope(true);
      if (!scope) return null;
      return item.kind === 'series' ? {scope:scope, imdb:target.imdb, parentCut:target.cut} :
        {scope:scope, imdb:target.imdb, year:target.year, cut:target.cut, listedImdb:target.listedImdb};
    },
    get: function (item, englishOnly, automaticSource) {
      var manual = savedByHand(item);
      if (manual && (!englishOnly || english(manual.language))) return manual;
      return this.automatic(automaticSource || item);
    },
    // The subtitle Velvo found by itself for this copy.
    automatic: function (item) {
      var target = automaticTarget(item), entries = target && automaticLibrary(false).entries;
      var key = target && keyOf(entries, target.key);
      return key ? A.extend({}, entries[key], {automatic: true}) : undefined;
    },
    // The files downloaded so far to pick a subtitle for this copy.
    MAX_CHECKS: MAX_CHECKS,
    checked: function (item) {
      var target = automaticTarget(item), entries = target && spending().entries;
      return target ? checkedFiles(entries[keyOf(entries, target.key)]).slice() : [];
    },
    reserve: function (item, row) { return changeChecks(item, row, true); },
    // For a download the service refused, which therefore cost nothing.
    refund: function (item, row) { changeChecks(item, row, false); },
    // When downloads may go on, or 0 if nothing holds them.
    heldUntil: heldUntil,
    order: order,
    save: function (item, row, raw) {
      var files = accountFiles(true), scope = files.scope;
      if (!scope && savedAccount()) return false; // storage refuses it
      var key = subtitleKey(item), data = scope ? library() : scopedRecord('manual').entries;
      if (scope && files.old) delete data[key]; // replaced
      saveEntry(data, (scope || '') + key, row, raw);
      if (scope) A.store.set(A.pk(MANUAL_NAME), data);
      var saved = savedByHand(item);
      return !!(saved && saved.text === raw && saved.language === row.language);
    },
    saveAutomatic: function (item, row, raw) {
      var target = automaticTarget(item);
      if (!target || row.automaticKey !== target.key || !english(row.language)) return false;
      var record = automaticLibrary(true), key = moveEntry(record.entries, target.key);
      saveEntry(record.entries, key, {language:row.language, id:row.id}, raw);
      if (!record.scope) return true;
      A.store.set(A.pk('velvo_auto_subtitles'), record);
      var saved = automaticLibrary(false).entries[key];
      return !!saved && saved.text === raw;
    },
    search: function (item, lang, url, size, cb, automatic) {
      var key = this.key(), version = keyVersion, pending, stopped = false;
      if (!key) { cb('API anahtarı gerekli'); return function () {}; }
      var target = automatic && automaticTarget(item);
      if (automatic && !target) {
        cb(null, []); return function () {};
      }
      var edition = releaseEdition(item.title) || releaseEdition((item.badges || []).join(' '));
      var title = item.title.replace(/\s*[-(]\s*(?:19|20)\d\d\)?\s*$/, '').trim();
      if (edition && item.kind === 'movie') {
        title = title.replace(/\s+[(-]?\s*(?:extended|theatrical|director'?s cut)(?:\s+(?:cut|edition|version))?\)?$/i, '').trim() || title;
      }
      var year = String(item.year || '').match(/^(?:19|20)\d\d$/);
      var titleYear = /(?:^|\D)((?:19|20)\d\d)\)?\s*$/.exec(item.title);
      year = year ? year[0] : titleYear && titleYear[1];
      if (target) { title = target.title; year = target.year; }
      var query = '?languages=' + encodeURIComponent(lang) + '&query=' + encodeURIComponent(title) +
        (item.kind === 'series' ? '&type=episode&season_number=' + item.season + '&episode_number=' + item.epNum :
          '&type=movie' + (year ? '&year=' + year : ''));
      function search(hash) {
        if (stopped) return;
        pending = request(API + '/subtitles' + query + (hash ? '&moviehash=' + hash : ''), key, null, function (err, json, xhr) {
          if (stopped) return;
          if (err) { if (xhr.status === 429) allowance(xhr, null, version); cb(err); return; }
          var rows = (json && Array.isArray(json.data) ? json.data : []).map(function (result) {
            var x = (result && result.attributes) || {}, file = x.files && x.files[0];
            if (!file || !/^[1-9]\d{0,12}$/.test(String(file.file_id)) || (target && (partial(x, target.title) || !automaticMatch(item, target, x, file)))) return null;
            var row = {
              id: +file.file_id, language: String(x.language || lang).slice(0, 16),
              release: String(x.release || file.file_name || '').slice(0, 140),
              match: !automatic && x.moviehash_match === true, hearingImpaired: x.hearing_impaired === true, downloads: +x.download_count || 0
            };
            row.edition = editionScore(edition, row.release);
            if (target) {
              row.automaticKey = target.key;
              // Machine translations are tried last.
              row.doubt = x.machine_translated === true || x.ai_translated === true ? 1 : 0;
            }
            return row;
          }).filter(Boolean);
          // Enough for the picker to skip every file it has had before.
          cb(null, distinctRows(rows.sort(order)).slice(0, target ? 2 * MAX_CHECKS : 10));
        });
      }
      var cancelHash = getHash(automatic ? null : url, size, search);
      return function () { stopped = true; cancelHash(); if (pending) pending(); };
    },
    // cb(error, text, cues, answer): answer is what allowance() makes of the
    // reply. granted means the service handed out the file, whatever became
    // of it afterwards. The file itself is fetched when gate(fetch), if given,
    // calls fetch.
    download: function (row, cb, gate) {
      var fileRequest, stopped = false, version = keyVersion;
      var lookup = request(API + '/download', this.key(), { file_id: row.id, sub_format: 'srt' }, function (err, result, xhr) {
        var answer = allowance(xhr, result, version);
        if (err) { cb(err, null, null, answer); return; }
        answer.granted = true;
        var link = String((result && result.link) || '');
        if (!/^https:\/\/(?:[a-z0-9-]+\.)*opensubtitles\.(?:com|org)\//i.test(link)) { cb('İndirme adresi geçersiz', null, null, answer); return; }
        function fetchFile() {
          if (stopped || fileRequest) return;
          fileRequest = request(link, '', null, function (error, text, file) {
            answer.status = file.status;
            if (error) { cb(error, null, null, answer); return; }
            var cues = A.parseSubtitleFile(text);
            if (!cues.length) { cb('Altyazılar okunamadı', null, null, answer); return; }
            cb(null, text, cues, answer);
          });
        }
        if (gate) gate(fetchFile); else fetchFile();
      });
      return function () { stopped = true; lookup(); if (fileRequest) fileRequest(); };
    }
  };

  // offset, setOffset and preview work as in A.subtitleOverlay. All the text
  // is in memory, so none is ever missing. rate, the last argument of all
  // three, is that of A.shiftedCueTime. The cues themselves never change.
  A.externalSubtitleOverlay = function (video, layer, cues, offset, rate) {
    var latestEnd = [], end = 0, stopped = false;
    cues.forEach(function (cue) { end = Math.max(end, cue.end); latestEnd.push(end); });
    function paint() {
      var time = A.shiftedCueTime(video.currentTime, offset || 0, rate), lo = 0, hi = cues.length, hits = [];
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
    function stop() {
      stopped = true;
      clearInterval(timer);
      video.removeEventListener('seeking', paint);
      video.removeEventListener('seeked', paint);
      layer.textContent = '';
    }
    stop.setOffset = function (seconds, speed) {
      if (stopped) return;
      offset = seconds;
      rate = speed;
      paint();
    };
    stop.preview = function (seconds, onMissing, speed) { stop.setOffset(seconds, speed); };
    return stop;
  };
}(App));
