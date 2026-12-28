/* SPDX-License-Identifier: GPL-3.0-or-later */
// Scene facts: a few cited facts about the paused scene, from an optional
// service the viewer runs on a Mac (companion/scene-facts). This file holds
// the pairing, the consent, a small cache in memory and the panel. The app's
// own service (service/scene-facts.js) talks to the Mac over verified TLS.
// The player owns playback and tells when an answer still counts.
// Whatever the service answers is untrusted: only known templates, ids and
// plain short values are shown, always as text.
(function (A) {
  'use strict';

  var VERSION = 1, STORE = 'velvo_scene_companion', PORT = 8765;
  var TIMEOUT = 22000, CHECK = 8000; // standard press budget and status budget
  var QWEN_WAIT = 37000; // from sending a Qwen picture, including the 35 s bridge wait
  var FRAME_WAIT = 3000; // of that for the picture. The search goes on without it
  var VIDEO_WAIT = 12000; // instead, if the Mac may have to make it from video. The press gets that much longer
  var FRAME_MAX = 96 * 1024, CACHE_MAX = 24, CACHE_FOR = 30 * 60000;
  // An OK this soon after the panel changed was meant for what was there
  // before. It must not give a permission or close an answer.
  var SETTLE = 700;

  var KEEP = 'Görüntü için videoyu bellekte tut';
  var KEEP_NOTE = 'Film ya da bölüm oynarken gelen sıkıştırılmış videonun en çok 24 MiB kadarı bu TV\'nin belleğinde kalır, görüntü ondan hazırlanır. Diske yazılmaz. Sarınca, çıkınca ya da izni kapatınca silinir. Bazı MP4 dosyalarında çalışır. Bazı MKV dosyalarında da çalışır. Sarınca görüntü ancak oynatıcı videoyu baştan okumaya başlarsa geri gelir.';

  // One more permission, for a Mac that decodes what this TV cannot. The number
  // is that of what is asked here. Another one is another question.
  var VIDEO_VERSION = 1;
  var VIDEO = 'HEVC videoyu çözmesi için Mac\'ime gönder';
  var VIDEO_NOTE = 'Bu TV, HEVC ile sıkıştırılmış filmlerden görüntü hazırlayamaz. İzin verirsen sahne bilgisine her basışta, duraklattığın anı çözmeye yetecek sıkıştırılmış video Mac\'ine gider: en çok 8 MiB, 360 kare ve 10 saniye. Ses, altyazı ve adres gönderilmez. Mac ondan tek bir küçük görüntü hazırlayıp TV\'ye geri verir, videoyu saklamaz. Bazı MKV dosyalarında çalışır.';

  var KINDS = {location: 'Mekân', prop: 'Aksesuar', production: 'Yapım'};
  // The one slot, the label, the kind and whether it is about a clue.
  var TEMPLATES = {
    filmed_at: ['place', 'Çekim yeri', 'location'], scene_filmed_at: ['place', 'Bir sahnenin çekim yeri', 'location', true], made_by: ['name', 'Yapan', 'prop', true],
    cinematographer: ['name', 'Görüntü yönetmeni', 'production'], production_designer: ['name', 'Yapım tasarımcısı', 'production'],
    costume_designer: ['name', 'Kostüm tasarımcısı', 'production'], composer: ['name', 'Besteci', 'production'], note: ['text', 'Not', null]
  };
  // Only a note with a time is about this scene. A web page that shares a
  // clue says something about the title, not which scene it means.
  var MATCHES = {scene: 'Bu sahne', related: 'Yapımın geneli', title: 'Yapımın geneli'};
  // A note of the Mac that names what the Mac thinks it sees. Still a guess.
  var MAYBE = 'Belki ilgili';
  var CLUES = {
    bridge: 'Köprü', castle: 'Kale', church: 'Kilise', lighthouse: 'Deniz feneri', harbor: 'Liman', beach: 'Plaj', desert: 'Çöl', forest: 'Orman',
    mountain: 'Dağ', waterfall: 'Şelale', tower: 'Kule', palace: 'Saray', museum: 'Müze', library: 'Kütüphane', station: 'İstasyon', airport: 'Havalimanı',
    hotel: 'Otel', school: 'Okul', market: 'Pazar', train: 'Tren', car: 'Araba', motorcycle: 'Motosiklet', bicycle: 'Bisiklet', boat: 'Tekne', ship: 'Gemi',
    aircraft: 'Uçak', piano: 'Piyano', clock: 'Saat', sword: 'Kılıç', mask: 'Maske', telephone: 'Telefon', statue: 'Heykel'
  };
  // The words that stand for a clue in a subtitle line, as on the Mac. An
  // answer cannot claim a word that was not in the lines it was sent.
  var WORDS = {
    bridge: 'bridge bridges', castle: 'castle castles', church: 'church churches cathedral', lighthouse: 'lighthouse', harbor: 'harbor harbour port',
    beach: 'beach beaches', desert: 'desert', forest: 'forest woods', mountain: 'mountain mountains', waterfall: 'waterfall waterfalls', tower: 'tower',
    palace: 'palace', museum: 'museum', library: 'library', station: 'station', airport: 'airport', hotel: 'hotel', school: 'school', market: 'market',
    train: 'train trains', car: 'car cars', motorcycle: 'motorcycle motorbike', bicycle: 'bicycle bike', boat: 'boat boats', ship: 'ship ships',
    aircraft: 'aircraft airplane plane', piano: 'piano', clock: 'clock', sword: 'sword swords', mask: 'mask masks', telephone: 'telephone phone', statue: 'statue statues'
  };
  var RESEARCH = ['off', 'identity', 'declined', 'done', 'auth', 'limit', 'timeout', 'network', 'response', 'canceled'];
  var PROBLEMS = {
    unconfigured: 'Mac bağlantısı kurulmadı. Ayarlar → Sahne bilgisi bölümünden eşleştir.',
    identity: 'Bu yapımın adı ve yılı kesin değil. Yanlış bilgi göstermemek için arama yapılmadı.',
    offline: 'Mac\'e ulaşılamadı. Açık olduğunu ve aynı ağda olduğunu denetle.',
    timeout: 'Mac zamanında yanıt vermedi.',
    unauthorized: 'Mac bu TV\'yi tanımıyor. Ayarlar → Sahne bilgisi bölümünden yeniden eşleştir.',
    busy: 'Mac şu anda meşgul. Biraz sonra yeniden dene.',
    certificate: 'Mac\'in sertifikası doğrulanamadı, hiçbir şey gönderilmedi. Ayarlar → Sahne bilgisi bölümünden eşleştirmeyi yenile.',
    changed: 'Mac\'teki ayarlar değişti. Yeniden dene, gerekirse izin yeniden sorulur.',
    unsupported: 'Bu TV\'de güvenli bağlantı hizmeti yok.',
    stale: 'Oynatma ya da profil değişti. Kapatıp yeniden aç.',
    failed: 'Mac\'in yanıtı kullanılamadı.'
  };
  // The other way: the picture is recognized on the Mac itself and nothing goes
  // to the web. What became of the picture, and what to say about it.
  var VISION = {
    done: '', declined: '', none: 'Mac görüntüde tanıdığı bir şey bulamadı.', missing: 'Görüntü okunamadı. Yalnızca notlara bakıldı.',
    failed: 'Mac görüntüye bakamadı. Yalnızca notlara bakıldı.', late: 'Mac görüntüye zamanında bakamadı. Yalnızca notlara bakıldı.',
    busy: 'Mac başka bir görüntüyle meşguldü. Yalnızca notlara bakıldı.'
  };
  // The permissions for that, asked in the panel and in the settings.
  var LOCAL = {
    ask: 'Görüntüyü Mac\'inde tanımak için izin gerekiyor',
    about: 'Yapımın adı, yılı, IMDb numarası, bölümü ve duraklattığın an Mac\'ine gider. Mac yalnızca kendi notlarına bakar. Web\'de arama yapılmaz, altyazı satırı gönderilmez.',
    frame: 'Duraklattığım görüntüyü Mac\'ime gönder',
    frameNote: 'Sahne bilgisine her basışta o ana ait en fazla bir küçük görüntü gönderilir. Tekrar izin istenmez. Mac\'te onu tanıyan:',
    stays: 'Mac\'inden çıkmaz ve saklanmaz. Bu TV\'de okunamayabilir.',
    staysUnless: 'Aşağıdaki gösterme izni olmadan Mac\'inden çıkmaz ve saklanmaz. Bu TV\'de okunamayabilir.',
    preview: 'Görüntüyü Mac\'te göster',
    previewNote: 'Mac\'i kullanan kişi görüntüye beş dakika bakabilir. İsterse dosyaya yazıp T3 Code\'a elle ekler. O zaman T3 Code ve oradaki yapay zekâ hizmeti görüntüyü saklayabilir ve ücret alabilir.'
  };
  // With Wikidata there is no search service with a key: the Mac asks it for the
  // title alone and compares the rest itself. A picture stays on the Mac.
  var WIKIDATA = {
    ask: 'Wikidata\'da arama için izin gerekiyor',
    allow: 'Wikidata\'da ara',
    about: 'Yapımın adı, yılı, IMDb numarası, bölümü ve duraklattığın an Mac\'ine gider. Mac, www.wikidata.org adresine bunlardan yalnızca yapımın adını gönderir, sonra bulduğu herkese açık kayıtları ve seçtiği yapımın yerlerini numaralarıyla ister. Yıl ve IMDb numarası gönderilmez, ama bu numaralar aynı adlı yapımlardan hangisinin seçildiğini Wikimedia\'ya belli edebilir. Wikimedia internet adresini ve arama zamanını da görür, bunları kendi kurallarına göre saklayabilir. Altyazı satırı gönderilmez.',
    looking: 'Wikidata\'ya bakılıyor…',
    doubt: 'Wikidata burayı yapımın çekim yeri olarak gösterir, hangi sahne olduğunu belirtmez. Yalnızca Mac\'in görüntü tahminiyle eşleşiyor, tahmin yanlış olabilir.',
    seriesDoubt: 'Wikidata burayı dizinin çekim yeri olarak gösterir, hangi bölüm ya da sahne olduğunu belirtmez. Yalnızca Mac\'in görüntü tahminiyle eşleşiyor, tahmin yanlış olabilir.',
    film: 'Wikidata bilgileri filmin geneli içindir. Hangi sahne ya da sürüm olduğunu belirtmez.',
    series: 'Wikidata bilgileri dizinin geneli içindir. Hangi bölüm ya da sahne olduğunu belirtmez.',
    unseen: 'Mac görüntüye bakamadı, onsuz arandı.', unread: 'Görüntü okunamadı, onsuz arandı.'
  };
  var WIKIDATA_ITEM = /^https:\/\/www\.wikidata\.org\/wiki\/Q[1-9]\d{0,11}$/, WIKIDATA_CLAIM = /^https:\/\/www\.wikidata\.org\/wiki\/Q[1-9]\d{0,11}#P915$/;
  // What is not about this very moment has a view of its own: its name, which
  // takes the place of "Sahne bilgisi", and what it is about.
  var POSSIBLE = ['Olası eşleşmeler', 'Bu ana ait olduğu doğrulanmadı.'];
  var VIEWS = {
    possible: {movie: POSSIBLE, episode: POSSIBLE},
    title: {movie: ['Film bilgileri', 'Filmin geneli içindir, bu an için değil.'], episode: ['Dizi ve bölüm bilgileri', 'Dizinin ya da bölümün geneli içindir, bu an için değil.']}
  };
  // What the Mac saw is shown by itself, also if nothing else was found.
  var SEEN = {head: 'Olası görsel ipucu', guess: 'Mac\'in görüntüden tahmini, bilgi değil:', doubt: 'Yanlış olabilir. Hangi sahne ya da yer olduğunu göstermez.'};
  function frameNote(disclosure) { return A.t(LOCAL.frameNote) + ' ' + disclosure.analysis + '. ' + A.t(disclosure.preview ? LOCAL.staysUnless : LOCAL.stays); }

  // States that asking again does not help.
  var FINAL = ['unconfigured', 'identity', 'unauthorized', 'certificate', 'unsupported', 'stale'];
  // What to say when the web research failed but the Mac answered.
  var FAILURES = {
    auth: 'Arama hizmeti Mac\'teki anahtarı kabul etmedi.', limit: 'Arama sınırına ulaşıldı.', timeout: 'Arama zamanında bitmedi.',
    network: 'Mac arama hizmetine ulaşamadı.', response: 'Arama hizmetinin yanıtı kullanılamadı.', canceled: 'Arama durduruldu.'
  };

  function has(map, key) { return typeof key === 'string' && Object.prototype.hasOwnProperty.call(map, key); }
  var HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
  function text(value, max) { return typeof value === 'string' && !!value.trim() && value.length <= max && !HIDDEN.test(value); }

  // ---------------------------------------------------------------- pairing

  // A private IPv4 address of the home network, with a port or the usual
  // one. Returns 'a.b.c.d:port' or null.
  function parseAddress(value) {
    var m = /^\s*(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::(\d{2,5}))?\s*$/.exec(String(value || ''));
    if (!m) return null;
    var parts = m.slice(1, 5).map(Number), port = m[5] ? +m[5] : PORT;
    if (parts.some(function (part) { return part > 255; }) || port < 1024 || port > 65535) return null;
    if (!(parts[0] === 10 || parts[0] === 192 && parts[1] === 168 || parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)) return null;
    return parts.join('.') + ':' + port;
  }

  // The DNS name the certificate is for, in lower case, or null.
  function parseName(value) {
    value = String(value || '').trim().toLowerCase();
    return value.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value) ? value : null;
  }

  // One public certificate as base64 DER, with or without the lines around
  // it, '' if none was given, or null.
  function parseCa(value) {
    value = String(value || '').replace(/^\s*-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----\s*$/g, '').replace(/\s+/g, '');
    if (!value) return '';
    return value.length >= 300 && value.length <= 8192 && value.length % 4 === 0 && /^MI[A-Za-z0-9+\/]+={0,2}$/.test(value) ? value : null;
  }

  function bound(value) { return typeof value === 'string' && /^[\w.:-]{8,80}$/.test(value); }
  // Three shapes: providers on the web, recognition on the Mac alone, which may
  // offer its owner a look at the picture, or Wikidata, the only name known in
  // its place. None is ever read as another. video: the Mac can decode what this
  // TV keeps, for the last two. Of another version it is as if it could not.
  function withVideo(value, out) { if (value.video === VIDEO_VERSION && out.analysis) out.video = VIDEO_VERSION; return out; }
  function disclosureOf(value) {
    if (value && value.web !== undefined) {
      if (value.web !== 'Wikidata' || value.search !== null || value.local !== undefined || value.preview !== undefined || !text(value.id, 80) || value.analysis !== null && !text(value.analysis, 40)) return null;
      return withVideo(value, {id: value.id, search: null, analysis: value.analysis, web: value.web});
    }
    if (value && value.local !== undefined) {
      if (value.local !== true || value.search !== null || !text(value.id, 80) || !text(value.analysis, 40) || value.preview !== undefined && value.preview !== true) return null;
      var local = {id: value.id, search: null, analysis: value.analysis, local: true};
      if (value.preview) local.preview = true;
      return withVideo(value, local);
    }
    if (!value || !text(value.id, 80) || !text(value.search, 40) || value.analysis !== null && !text(value.analysis, 40)) return null;
    return {id: value.id, search: value.search, analysis: value.analysis};
  }
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

  // The paired Mac. binding is what it says it is and uses, checked at every
  // press. grant is new with every pairing and whenever the binding or the
  // providers change, also if they return to earlier ones. Permissions
  // and answers belong to one grant.
  function companion() {
    var saved = A.store.get(STORE, null);
    if (!saved || parseAddress(saved.address) !== saved.address || !saved.name || parseName(saved.name) !== saved.name || parseCa(saved.ca) !== saved.ca ||
        !/^[a-f0-9]{8,32}$/.test(saved.instance) || !/^[\w-]{43}$/.test(saved.token) || !bound(saved.binding) || !text(saved.grant, 40)) return null;
    return {address: saved.address, name: saved.name, ca: saved.ca, instance: saved.instance, token: saved.token, binding: saved.binding, disclosure: disclosureOf(saved.disclosure), grant: saved.grant};
  }
  function newGrant() { return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12); }
  // The player holds what keeps() permits. It is told of every change.
  function told() { if (A.sceneFacts.onkeep) A.sceneFacts.onkeep(); }
  function saveCompanion(value) { cache = []; A.store.set(STORE, value); told(); }
  // A Mac that no longer knows this TV: the pairing goes, with its answers and
  // what this profile permitted. Other profiles' permissions died with it.
  function forget(mac) {
    saveCompanion(null);
    if (A.prefs.sceneFacts && A.prefs.sceneFacts.grant === mac.grant) { delete A.prefs.sceneFacts; A.savePrefs(); told(); }
  }
  function current(mac) { var now = companion(); return !!now && now.grant === mac.grant; }

  // Consent belongs to a profile, to this pairing and to the very providers
  // it was asked for. keep is for this TV alone and is never sent: whether
  // video may stay in memory while it plays, for a picture that is permitted.
  function consent(mac) {
    var saved = A.prefs.sceneFacts, disclosure = mac && mac.disclosure;
    if (!disclosure || !saved || saved.grant !== mac.grant || saved.id !== disclosure.id || typeof saved.research !== 'boolean') return null;
    // Permission for one way is none for the other.
    if ((saved.local === true) !== (disclosure.local === true) || saved.web !== disclosure.web) return null;
    if (disclosure.local) {
      var sent = saved.frame === true;
      return videoOf(saved, disclosure, {local: true, research: null, frame: sent, dialogue: false, keep: sent && saved.keep === true, preview: sent && !!disclosure.preview && saved.preview === true});
    }
    var frame = saved.research && !!disclosure.analysis && saved.frame === true;
    var choice = {research: saved.research, frame: frame, dialogue: saved.research && !disclosure.web && saved.dialogue === true, keep: frame && saved.keep === true};
    if (disclosure.web) choice.web = disclosure.web;
    return videoOf(saved, disclosure, choice);
  }
  // Permission to send video needs that to keep it, and names its version.
  function videoOf(saved, disclosure, choice) {
    if (disclosure.video) choice.video = choice.keep && saved.video === disclosure.video;
    return choice;
  }
  // False if the Mac is no longer the one the viewer was asked about.
  function saveConsent(mac, choice) {
    if (!mac.disclosure || !current(mac)) return false;
    cache = [];
    if (mac.disclosure.local) A.prefs.sceneFacts = {grant: mac.grant, id: mac.disclosure.id, local: true, research: false, frame: !!choice.frame, dialogue: false,
      keep: !!(choice.frame && choice.keep), preview: !!(choice.frame && mac.disclosure.preview && choice.preview)};
    else if (mac.disclosure.web) A.prefs.sceneFacts = {grant: mac.grant, id: mac.disclosure.id, web: mac.disclosure.web, research: !!choice.research, dialogue: false,
      frame: !!(choice.research && choice.frame), keep: !!(choice.research && choice.frame && choice.keep)};
    else A.prefs.sceneFacts = {grant: mac.grant, id: mac.disclosure.id, research: !!choice.research, frame: !!choice.frame, dialogue: !!choice.dialogue,
      keep: !!(choice.research && choice.frame && choice.keep)};
    if (mac.disclosure.video && A.prefs.sceneFacts.keep && choice.video === true) A.prefs.sceneFacts.video = mac.disclosure.video;
    A.savePrefs();
    told();
    return true;
  }
  // Whether keeping video could give a picture here at all.
  function canKeep(mac) {
    return !!(mac && mac.disclosure && mac.disclosure.analysis && supported() && window.performance &&
      typeof window.performance.now === 'function' && A.relayFrame && A.relayFrame.supported());
  }
  // Null unless this profile permits it now, else what tells this permission
  // from one for another pairing or other providers.
  function keeps() {
    var mac = companion(), choice = canKeep(mac) && consent(mac);
    return choice && choice.keep ? mac.grant + ' ' + mac.disclosure.id + (choice.video ? ' video' + mac.disclosure.video : '') : null;
  }
  // Where video may go to be decoded, as the service needs it, or null if this
  // profile does not permit that now.
  function videoTo() {
    var mac = companion(), choice = canKeep(mac) && consent(mac), address = mac && mac.address.split(':');
    return choice && choice.video ? {host: address[0], port: +address[1], name: mac.name, ca: mac.ca, token: mac.token, binding: mac.binding, video: mac.disclosure.video} : null;
  }

  // ---------------------------------------------------------------- client

  function supported() { return !!(window.webOS && window.webOS.service && window.webOS.service.request); }

  // One request to a Mac through the app's service, the only way there is.
  // done(error, reply) comes once, within limit, and not after the returned
  // function has canceled it.
  function request(action, mac, body, limit, done) {
    var call = null, over = false, address = mac.address.split(':'), timer = null;
    function end() {
      over = true;
      clearTimeout(timer);
      if (call && call.cancel) call.cancel();
    }
    function finish(error, reply) { if (!over) { end(); done(error, reply); } }
    if (!supported()) { done('unsupported'); return function () {}; }
    var parameters = {action: action, host: address[0], port: +address[1], name: mac.name, ca: mac.ca, body: body};
    if (mac.token) parameters.token = mac.token;
    if (action === 'facts') parameters.binding = mac.binding;
    timer = setTimeout(function () { finish('timeout'); }, limit);
    try {
      call = window.webOS.service.request('luna://io.github.ftanborn.velvo.stream', {
        method: 'sceneFacts', parameters: parameters, subscribe: true,
        onSuccess: function (result) {
          var reply = result && result.reply;
          if (!reply || typeof reply !== 'object' || reply.v !== VERSION || !/^[a-f0-9]{8,32}$/.test(reply.instance) || !bound(reply.binding) ||
              reply.disclosure !== null && !disclosureOf(reply.disclosure)) finish('failed'); else finish(null, reply);
        },
        onFailure: function (result) {
          var reason = result && result.reason;
          finish(['offline', 'timeout', 'certificate', 'unauthorized', 'changed', 'busy', 'code'].indexOf(reason) >= 0 ? reason : 'failed');
        }
      });
      if (over && call && call.cancel) call.cancel(); // answered at once
    } catch (e) { finish('failed'); }
    return function () { if (!over) end(); };
  }

  // fields: {address, name, ca, code} as typed. cb(null) once paired, or why
  // not: a field or a client error. Whatever answers after the returned
  // function was called, another pairing or an unpairing is not stored.
  var turn = 0;
  function pair(fields, cb) {
    var mine = ++turn, none = function () {}, code = String(fields.code || '').replace(/\s/g, '');
    var mac = {address: parseAddress(fields.address), name: parseName(fields.name), ca: parseCa(fields.ca)};
    if (!mac.address) { cb('address'); return none; }
    if (!mac.name) { cb('name'); return none; }
    if (mac.ca === null) { cb('ca'); return none; }
    if (!/^\d{8}$/.test(code)) { cb('code'); return none; }
    var cancel = request('pair', mac, {v: VERSION, code: code}, TIMEOUT, function (error, reply) {
      if (mine !== turn) return;
      if (!error && !/^[\w-]{43}$/.test(reply.token)) error = 'failed';
      if (!error) saveCompanion({address: mac.address, name: mac.name, ca: mac.ca, instance: reply.instance, token: reply.token, binding: reply.binding, disclosure: disclosureOf(reply.disclosure), grant: newGrant()});
      cb(error || null);
    });
    return function () { if (mine === turn) turn++; cancel(); };
  }

  // ---------------------------------------------------------------- request

  // The same filter as the Mac has: an address, file, login or token in
  // place of a title, or in a subtitle line, goes nowhere.
  var PRIVATE = /:\/\/|www\.|\\|[?&][\w-]+=|\S@\S|\b\d{1,3}(?:\.\d{1,3}){3}\b|\b[\w-]+\.(?:com|net|org|tv|xyz|io|info|me|co|cc|to|ws|biz|site|online|live|club|app|dev|link|pro|vip|stream|top|eu|us|uk|de|fr|ru|nl|tr)\b|\.(?:mp4|mkv|avi|mov|m4v|wmv|webm|ts|m3u8?|php)\b|[\w-]+:\d{2,5}\/|(?:\b(?:pass(?:word|code)?|pwd|user(?:name)?|login|token|secret|api[ _-]?key|pin)|şifre|parola|kullan[ıi]c[ıi] ad[ıi])\s*[:=]\s*\S|\b(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{16,}|[\w-]{28,}/i;
  // Nor does the login of this playlist, which can be any word at all. So the
  // filter knows the login itself: every value it is made of, short ones and
  // plain words too, as whole words, and longer ones anywhere.
  // In an address any word can be the login, whatever its place and whatever
  // separates it. Only these are none: the name of a standard script, the value
  // of a flag, and the usual name of a parameter.
  var SCRIPT = /\/(?:get|xmltv|player_api|panel_api)\.php(?=$|[?#;\/])/gi, FLAG = /([?&#;])(?:type|output)=(?:m3u8?|m3u_plus|ts|hls|mpegts|live|movie|series|vod)(?=$|[&#;])/gi;
  var KEY = /(^|[^\w=])(?:username|user|password|pass|pwd|token|key|id|url|src|type|output)=/gi;
  function decoded(value) { try { return decodeURIComponent(value.replace(/\+/g, ' ')); } catch (e) { return value; } }
  function fold(value) {
    value = value.toLowerCase();
    if (value.normalize) value = value.normalize('NFKD').toLowerCase();
    return ' ' + value.replace(/[\u0300-\u036f]/g, '').replace(/\u0131/g, 'i').replace(/[\u0000-\/:-`{-\u00bf\u2000-\u206f\u3000-\u303f]+/g, ' ').trim() + ' ';
  }
  function squash(value) { return value.replace(/ /g, ''); }
  // Null if an address cannot be read for certain. Then nothing is safe.
  function secrets() {
    var creds = A.creds || {}, list = [creds.user, creds.pass], out = [];
    // Each part as it is, in every layer of encoding. A login can hold signs.
    function parts(value) {
      var rest = value.replace(/([a-z][a-z0-9+.-]*):\/\/([^\/\\?#&;\s]*)/gi, function (all, scheme, host) {
        var login = host.lastIndexOf('@');
        if (login >= 0) list = list.concat(host.slice(0, login).split(':'));
        list.push(host.slice(login + 1).replace(/:\d+$/, ''), /^https?$/i.test(scheme) ? '' : scheme);
        return '/';
      }).replace(SCRIPT, '/').replace(FLAG, '$1');
      rest.split(/[\/\\?&#;]+/).forEach(function (one) {
        var given = one.slice(one.indexOf('=') + 1);
        list.push(one, given, given.replace(/\.\w{2,4}$/, ''));
      });
      return rest;
    }
    function opened(value) { return value.replace(/(?:%[0-9a-f]{2})+/gi, function (run) { try { return decodeURIComponent(run); } catch (e) { return unescape(run); } }); }
    function address(value) {
      value = String(value || '').replace(/[\t\r\n]/g, '').trim();
      if (!value) return true;
      if (value.length > 4096) return false;
      try { decodeURIComponent(value); } catch (e) { return false; }
      // Its login first, read as browsers do: up to the last @ before the path,
      // the name up to the first colon. The rest is the password, signs and all.
      var top = /^(?:[a-z][a-z0-9+.-]*:[\/\\]{2,})?([^\/\\?#]*)/i.exec(value), at = top[1].lastIndexOf('@'), host = top[1].slice(at + 1), layer;
      if (!/^(?:\[[^\]]*\]|[^:]*)(?::\d*)?$/.test(host)) return false;
      list.push(host.replace(/:\d*$/, ''));
      if (at >= 0) {
        var login = top[1].slice(0, at), colon = login.indexOf(':'), pair = colon < 0 ? [login] : [login, login.slice(0, colon), login.slice(colon + 1)];
        for (layer = 0; layer < 5; layer++) { list = list.concat(pair); pair = pair.map(opened); }
      }
      value = value.slice(top[0].length);
      for (layer = 0; layer < 5; layer++) {
        var rest = parts(value), next = opened(value);
        if (next === value) {
          // Nothing is encoded any more: now every single word as well.
          list = list.concat(rest.replace(KEY, '$1').split(/[^0-9A-Za-z\u00c0-\uffff]+/));
          return true;
        }
        value = next;
      }
      return false; // encoded over and over
    }
    if (!address(creds.base) || !address(creds.url)) return null;
    if (creds.user && creds.pass) list.push(creds.user + ':' + creds.pass);
    list.forEach(function (one) {
      one = String(one || '').trim();
      var plain = decoded(one), forms = [one, plain, decoded(plain)];
      try { forms.push(encodeURIComponent(plain), window.btoa(unescape(encodeURIComponent(plain))).replace(/=+$/, '')); } catch (e) { /* cannot be written so */ }
      forms.forEach(function (form) { form = form.toLowerCase(); if (form && out.indexOf(form) < 0) out.push(form); });
    });
    return out;
  }
  function own(value) {
    var once = decoded(value), forms = [value, once, decoded(once)].map(function (form) { return form.toLowerCase(); });
    var known = secrets();
    return !known || known.some(function (secret) {
      var words = fold(secret), joined = squash(words);
      return forms.some(function (form) {
        var there = fold(form);
        if (joined && (there.indexOf(words) >= 0 || there.indexOf(' ' + joined + ' ') >= 0)) return true;
        if ((!joined || secret.length >= 3 && /[^a-z0-9\u00c0-\uffff]/.test(secret)) && form.indexOf(secret) >= 0) return true;
        return (joined.length >= 8 || joined.length >= 6 && /\d/.test(joined)) && squash(there).indexOf(joined) >= 0;
      });
    });
  }
  function safe(value) { return !PRIVATE.test(value) && !own(value); }
  function safeTitle(value) { return text(value, 120) && safe(value) && /[^\s!-\/:-@\[-`{-~]/.test(value); }
  function safeLines(lines) {
    if (own(lines.join(' '))) return []; // also a login that runs over two of them
    return lines.filter(function (line) { return text(line, 200) && safe(line); }).slice(-2);
  }

  // What is certain about the title being played, or null. item is what the
  // viewer opened and copy the catalog entry that plays, often the same.
  // Both must have an identity of their own and agree on it: one that was
  // rejected is never made up for by the other.
  function identify(item, copy) {
    var X = A.externalSubtitle, series = item.kind === 'series', source = copy || item;
    if (!X || !X.identity) return null;
    var known = X.identity(source), opened = source === item ? known : X.identity(item);
    if (!known || !opened) return null;
    if (known.imdb && opened.imdb ? known.imdb !== opened.imdb : known.name !== opened.name) return null;
    if (known.year && opened.year && known.year !== opened.year) return null;
    var title = String(known.title || '').trim(), cut = known.cut == null ? null : known.cut;
    if (series && !(+item.season >= 0 && +item.epNum > 0) || !known.imdb && !known.year || !safeTitle(title)) return null;
    // Names of editions are words, joined with a bar.
    if (cut && !(text(cut, 60) && safe(cut) && /^[A-Za-z\u00c0-\u024f’'| -]+$/.test(cut))) return null;
    var names = [title.toLowerCase()], others = [];
    (series && !source.subtitleDetailsImdb ? [] : source.subtitleDetailsTitles || []).forEach(function (raw) {
      var name = series ? String(raw || '').trim() : X.movieName(raw).title;
      if (others.length < 2 && safeTitle(name) && names.indexOf(name.toLowerCase()) < 0) { names.push(name.toLowerCase()); others.push(name); }
    });
    var digits = known.imdb ? ('0000000' + known.imdb).slice(-Math.max(7, known.imdb.length)) : '';
    return {kind: series ? 'episode' : 'movie', title: title, altTitles: others, year: known.year || null, imdbId: digits ? 'tt' + digits : null,
      cut: cut, season: series ? +item.season : null, episode: series ? +item.epNum : null};
  }

  // ---------------------------------------------------------------- answer

  // time is the paused moment itself, not its whole second, so that a note
  // which ends at 610 is not about 610.8. clues are the accepted ones, and web
  // tells whether the web was searched. local: the clues are what the Mac itself
  // saw, so they can name a note.
  function readCard(raw, time, clues, web, local) {
    if (!raw || !has(TEMPLATES, raw.template) || !has(KINDS, raw.kind) || !raw.values || !raw.source) return null;
    var spec = TEMPLATES[raw.template], note = raw.template === 'note', mine = raw.origin === 'notes', value = raw.values[spec[0]], about = !!spec[3];
    var clue = raw.clue === null ? null : has(CLUES, raw.clue) ? raw.clue : undefined;
    if (!mine && (raw.origin !== 'web' || !web || note) || clue === undefined || spec[2] && spec[2] !== raw.kind || (about ? !clue : clue && !note)) return null;
    if (!text(value, note ? 240 : 80) || !text(raw.source.title, 160) || !text(raw.source.url, 300)) return null;
    var host = /^https:\/\/((?:[a-z0-9-]+\.)+[a-z]{2,})(?:[\/?#]\S*)?$/i.exec(raw.source.url);
    if (!host) return null;
    var untimed = raw.from === null && raw.to === null;
    if (raw.match === 'scene') { if (!mine || typeof raw.from !== 'number' || typeof raw.to !== 'number' || !(raw.from <= time && time <= raw.to)) return null; }
    else if (raw.match === 'related') { if ((mine ? !local || !clue : !about) || !untimed || !clues.some(function (known) { return known.id === clue; })) return null; }
    else if (raw.match !== 'title' || !untimed || !mine && about) return null;
    return {kind: raw.kind, template: raw.template, value: value.trim(), match: raw.match, clue: clue, web: !mine, source: {title: raw.source.title.trim(), host: host[1].toLowerCase(), url: raw.source.url}};
  }

  // What a Mac that looks at the picture itself says about it, or null if that
  // does not fit whether one was permitted and sent.
  function readVision(raw, sent) {
    var state = raw.vision;
    if (!has(VISION, state) || (state === 'declined') !== !sent.frame || sent.frame && (state === 'missing') !== !sent.picture || (state === 'done') !== raw.clues.length > 0) return null;
    return raw.clues.filter(function (clue) { return clue && has(CLUES, clue.id) && clue.from === 'vision'; }).map(function (clue) { return {id: clue.id, from: 'vision'}; });
  }

  // A place from Wikidata. It is about the whole title, or may have to do with
  // what the Mac saw. It never names a time, and its links lead there only.
  function readPlace(raw, clues) {
    var source = raw.source, place = raw.values && raw.values.place, related = raw.match === 'related';
    if (raw.kind !== 'location' || raw.template !== 'filmed_at' || !text(place, 80) || PRIVATE.test(place) || raw.from !== null || raw.to !== null || !source || source.title !== 'Wikidata' ||
        typeof source.url !== 'string' || !WIKIDATA_CLAIM.test(source.url) || typeof source.place !== 'string' || !WIKIDATA_ITEM.test(source.place)) return null;
    if (related ? !clues.some(function (known) { return known.id === raw.clue; }) : raw.match !== 'title' || raw.clue !== null) return null;
    return {kind: raw.kind, template: raw.template, value: place.trim(), match: raw.match, clue: raw.clue, web: true, wikidata: true, source: {title: source.title, host: source.url.slice(8), url: source.url, place: source.place}};
  }
  function readWikidata(raw, time, sent) {
    var state = raw.research, off = !sent.disclosure.analysis, done = state === 'done', clues = off ? raw.vision === 'off' && !raw.clues.length ? [] : null : readVision(raw, sent);
    if (!clues || !(done || state === 'identity' || state === 'declined' || has(FAILURES, state)) || (state === 'declined') !== !sent.research ||
        raw.cards.some(function (card) { return !card || card.origin !== 'notes' && !(done && card.origin === 'wikidata'); })) return null;
    return {disclosure: sent.disclosure, research: state, vision: raw.vision, clues: clues,
      cards: raw.cards.map(function (card) { return card.origin === 'wikidata' ? readPlace(card, clues) : readCard(card, time, clues, false, true); }).filter(Boolean)};
  }

  // The answer of a Mac that has its own notes and the picture only.
  function readLocal(raw, time, sent) {
    var state = raw.vision, clues = readVision(raw, sent);
    if (raw.research !== 'local' || !clues || raw.cards.some(function (card) { return !card || card.origin !== 'notes'; })) return null;
    return {disclosure: sent.disclosure, research: 'local', vision: state, clues: clues,
      cards: raw.cards.map(function (card) { return readCard(card, time, clues, false, true); }).filter(Boolean)};
  }

  // sent: {disclosure, research, frame, picture, lines} of the request. Null if the
  // reply does not fit it: nothing from the web counts unless this request
  // permitted it and the search is done. The providers are compared before.
  function readAnswer(raw, time, sent) {
    if (!Array.isArray(raw.cards) || raw.cards.length > 6 || !Array.isArray(raw.clues) || raw.clues.length > 3) return null;
    if (sent.disclosure && sent.disclosure.local) return readLocal(raw, time, sent);
    if (sent.disclosure && sent.disclosure.web) return readWikidata(raw, time, sent);
    if (RESEARCH.indexOf(raw.research) < 0) return null;
    var disclosure = sent.disclosure, state = raw.research, searched = state === 'done' || has(FAILURES, state), web = sent.research === true && state === 'done';
    if (!disclosure !== (state === 'off') || searched && sent.research !== true || state === 'declined' && sent.research !== false) return null;
    if (!web && (raw.clues.length || raw.cards.some(function (card) { return !card || card.origin !== 'notes'; }))) return null;
    var words = ' ' + sent.lines.join(' ').toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
    // What was seen needs a picture that was sent, and a word its line.
    var clues = raw.clues.filter(function (clue) {
      return clue && has(CLUES, clue.id) && (clue.from === 'analysis' ? sent.picture && !!disclosure.analysis : clue.from === 'dialogue' &&
        WORDS[clue.id].split(' ').some(function (word) { return words.indexOf(' ' + word + ' ') >= 0; }));
    }).map(function (clue) { return {id: clue.id, from: clue.from}; });
    return {disclosure: disclosure, research: state, clues: clues,
      cards: raw.cards.map(function (card) { return readCard(card, time, clues, web); }).filter(Boolean)};
  }

  // ---------------------------------------------------------------- cache

  // In memory only, for the account and profile that asked.
  var cache = [], cacheCreds = null, cacheProfile = null;
  function scoped() {
    if (cacheCreds !== A.creds || cacheProfile !== A.profileId) { cache = []; cacheCreds = A.creds; cacheProfile = A.profileId; }
    var now = Date.now();
    cache = cache.filter(function (entry) { return now - entry.at < CACHE_FOR; });
    return cache;
  }
  // Only for the very moment that was asked about: a note may end, and
  // another begin, a second later.
  function cached(key) { return scoped().filter(function (entry) { return entry.key === key; })[0] || null; }
  function remember(key, answer, note) {
    scoped().unshift({key: key, at: Date.now(), answer: answer, note: note});
    cache.length = Math.min(cache.length, CACHE_MAX);
  }
  // Tells requests apart without keeping their subtitle lines.
  function digest(value) {
    var a = 0x811c9dc5, b = 0x1000193, i;
    for (i = 0; i < value.length; i++) {
      a = Math.imul(a ^ value.charCodeAt(i), 0x01000193);
      b = Math.imul(b ^ value.charCodeAt(i), 0x5bd1e995);
      b ^= b >>> 13;
    }
    return value.length + ':' + (a >>> 0).toString(16) + ':' + (b >>> 0).toString(16);
  }

  // ---------------------------------------------------------------- picture

  // One small picture of the paused video, or null. Some TVs leave a canvas
  // as it was, or draw black, and still report success. So the canvas starts
  // with a pattern, and the picture counts only if the pattern is gone and
  // what replaced it is opaque, neither black nor flat. A video from
  // another site cannot be read at all, and nothing here tries to change
  // that. valid() tells whether the same source is still paused at the same
  // place, asked before it is drawn, after it is read and once it is encoded.
  // The video is drawn once.
  function frame(video, valid) {
    var W = 320, H = 180, CELL = 4, SIGNS = [[255, 0, 200], [0, 230, 40]], canvas = null, picture = null;
    function sign(x, y) { return SIGNS[(Math.floor(x / CELL) + Math.floor(y / CELL)) % 2]; }
    try {
      if (!valid()) return null;
      canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      var ctx = canvas.getContext('2d'), x, y;
      for (y = 0; y < H; y += CELL) for (x = 0; x < W; x += CELL) {
        ctx.fillStyle = 'rgb(' + sign(x, y).join(',') + ')';
        ctx.fillRect(x, y, CELL, CELL);
      }
      ctx.drawImage(video, 0, 0, W, H);
      var data = ctx.getImageData(0, 0, W, H).data, seen = 0, left = 0, clear = 0, lit = 0, sum = 0, squares = 0;
      for (y = 0; y < H; y += 2) for (x = 0; x < W; x += 2) {
        var i = (y * W + x) * 4, was = sign(x, y), light = (data[i] * 3 + data[i + 1] * 6 + data[i + 2]) / 10;
        seen++;
        if (Math.abs(data[i] - was[0]) + Math.abs(data[i + 1] - was[1]) + Math.abs(data[i + 2] - was[2]) < 24) left++;
        if (data[i + 3] !== 255) clear++;
        if (light > 24) lit++;
        sum += light;
        squares += light * light;
      }
      var mean = sum / seen, spread = Math.sqrt(Math.max(0, squares / seen - mean * mean));
      if (data.length === W * H * 4 && left <= seen * 0.02 && !clear && lit >= seen * 0.05 && spread >= 4 && valid()) {
        picture = usable(canvas.toDataURL('image/jpeg', 0.6));
        if (!valid()) picture = null;
      }
    } catch (e) { picture = null; }
    if (canvas) canvas.width = canvas.height = 0;
    return picture;
  }

  // The same for a picture made from kept video (relay-frame.js), whose bytes
  // are wiped here whatever becomes of them. Null for anything else.
  function frameUrl(picture) {
    var bytes = picture.jpeg, url = null, binary = '', i;
    try {
      if (bytes && bytes.length * 4 / 3 < FRAME_MAX) {
        for (i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
        url = window.btoa(binary);
      }
    } catch (e) { url = null; }
    picture.dispose();
    return usable(url && 'data:image/jpeg;base64,' + url);
  }
  function usable(url) { return typeof url === 'string' && url.length <= FRAME_MAX && /^data:image\/jpeg;base64,\/9j\//.test(url) ? url : null; }

  // ---------------------------------------------------------------- panel

  var ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-7-5.6-7-11a7 7 0 0114 0c0 5.4-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>';

  // Text goes in as text only.
  function part(tag, cls, value) {
    var node = A.h(tag, cls);
    node.textContent = value;
    return node;
  }

  // The focus of the page follows that of the remote, for screen readers.
  // Elements made for the panel or its button only.
  function reachable(node) {
    node.setAttribute('tabindex', '-1');
    node.onfocusx = function () {
      if (document.activeElement === node) return;
      var at = [], up = node.parentNode;
      for (; up; up = up.parentNode) at.push([up, up.scrollTop]);
      node.focus({preventScroll: true});
      // Older TVs scroll all the same, and the remote has its own scrolling.
      at.forEach(function (one) { if (one[0].scrollTop !== one[1]) one[0].scrollTop = one[1]; });
    };
    node.onblurx = function () { if (document.activeElement === node) node.blur(); };
    return node;
  }

  // Opens the panel in host. context: {item, copy, time, duration, dialogue(),
  // frame(done)}, asked for lines or a picture only with that permission.
  // done(picture as a data URL, or null) may come at once, later or never.
  // frame may return a function that cancels.
  // on.live() tells whether the panel still belongs to what is shown. Once it
  // does not, nothing is asked, stored, sent or shown any more, and the panel
  // can only be closed. on.close() is a dismissal by the viewer. The caller
  // closes the panel.
  function open(host, context, on) {
    var F = A.focus, closed = false, stale = false, cancel = null, settled = 0, work = null;
    var up = null; // from a view behind the first one: back to that
    var panel = A.h('div', 'facts-panel nt');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('tabindex', '-1');
    // A press beside the controls must not take the focus from them.
    panel.addEventListener('mousedown', function (e) { e.preventDefault(); }, false);
    var head = A.h('div', 'fp-head', ICON);
    var heading = part('span', 'fp-title', '');
    head.appendChild(heading);
    head.appendChild(part('span', 'fp-time', A.fmtTime(context.time)));
    panel.appendChild(head);
    var status = part('div', 'fp-status', '');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    panel.appendChild(status);
    var scroll = A.h('div', 'vs fp-body'), body = A.h('div', 'vtrack'), foot = A.h('div', 'fp-foot');
    scroll.setAttribute('data-toppad', '10');
    scroll.appendChild(body);
    panel.appendChild(scroll);
    panel.appendChild(foot);

    function stop() { if (cancel) cancel(); cancel = null; }

    // Empties the panel for its next state. title: what it holds then, if that
    // is not about the scene.
    function show(name, message, title) {
      stop();
      up = null;
      heading.textContent = A.t(title || 'Sahne bilgisi');
      panel.setAttribute('aria-label', heading.textContent);
      if (F.cur && panel.contains(F.cur)) F.cur = null;
      panel.setAttribute('data-state', name);
      status.textContent = message;
      body.innerHTML = foot.innerHTML = '';
      body._off = 0;
      body.style.transform = '';
      settled = Date.now() + SETTLE;
    }
    function expire() {
      if (closed || stale) return;
      stale = true;
      show('stale', A.t(PROBLEMS.stale));
      F.set(closeButton());
    }
    function live() {
      if (!closed && !stale && !on.live()) expire();
      return !closed && !stale;
    }
    function ready(fn) { return function () { if (!closed && Date.now() >= settled) fn(); }; }
    function act(fn) { return ready(function () { if (live()) fn(); }); }
    function button(key, label, fn) {
      var node = reachable(A.fc(part('div', 'fp-btn', A.t(label)), key, fn));
      node.setAttribute('role', 'button');
      foot.appendChild(node);
      return node;
    }
    // Always works, also when the rest of the panel no longer counts.
    function closeButton(label) { return button('facts-close', label || 'Kapat', ready(on.close)); }

    function problem(name) {
      show(name, A.t(PROBLEMS[name]));
      if (FINAL.indexOf(name) < 0) button('facts-retry', 'Yeniden dene', act(start));
      F.set(closeButton());
    }

    // Asks before anything leaves the home, or a picture this TV. Lists who
    // gets what.
    function ask(mac) {
      var now = consent(mac) || {}, picks = {frame: !!now.frame, dialogue: !!now.dialogue, keep: !!now.keep, preview: !!now.preview, video: !!now.video}, first = null, under = [];
      var local = mac.disclosure.local, web = mac.disclosure.web, own = local || web; // recognized on the Mac itself
      show('consent', A.t(local ? LOCAL.ask : web ? WIKIDATA.ask : 'Web araması için izin gerekiyor'));
      body.appendChild(part('p', 'fp-text', own ? A.t(local ? LOCAL.about : WIKIDATA.about) : A.t('Yapımın adı, yılı, IMDb numarası ve bölümü Mac\'ine gider. Mac adı, yılı, bölümü ve sahneden tanınan bir sözcüğü şu hizmette arar:') + ' ' + mac.disclosure.search + '.'));
      function toggle(name, label, note) {
        var row = A.h('div', 'fp-toggle'), box = part('span', 'fp-box', ''), words = A.h('span', 'fp-words');
        words.appendChild(part('b', '', label));
        words.appendChild(part('small', '', note));
        row.appendChild(box);
        row.appendChild(words);
        row.setAttribute('role', 'checkbox');
        function draw() {
          row.classList.toggle('on', picks[name]);
          row.setAttribute('aria-checked', String(picks[name]));
          box.innerHTML = picks[name] ? A.icon.check : '';
        }
        reachable(A.fc(row, 'facts-' + name, act(function () {
          picks[name] = !picks[name];
          draw();
          if (name === 'frame' || name === 'keep') under.forEach(function (one) { one(); });
        })));
        draw();
        body.appendChild(row);
        if (!first) first = row;
        return {row: row, draw: draw};
      }
      // Only with what it is for (on, else the picture), and chosen again if that
      // was dropped.
      function dependent(name, label, note, on) {
        var one = toggle(name, A.t(label), A.t(note));
        function below() {
          var there = picks[on || 'frame'];
          if (!there) picks[name] = false;
          one.draw();
          one.row.classList.toggle('hidden', !there);
        }
        under.push(below);
        below();
      }
      if (own) { if (mac.disclosure.analysis) toggle('frame', A.t(LOCAL.frame), frameNote(mac.disclosure)); }
      else toggle('dialogue', A.t('Son altyazı satırlarını da kullan'), A.t('En çok iki satır Mac\'ine gider ve orada kalır. Yalnızca "köprü" gibi tek bir sözcük aranabilir.'));
      if (!own && mac.disclosure.analysis) toggle('frame', A.t('Bu anın küçük bir görüntüsünü de kullan'), A.t('Mac üzerinden şuna gönderilir:') + ' ' + mac.disclosure.analysis + '. ' + A.t('Bu TV\'de okunamayabilir. Saklanmaz.'));
      if (canKeep(mac)) dependent('keep', KEEP, KEEP_NOTE);
      if (canKeep(mac) && mac.disclosure.video) dependent('video', VIDEO, VIDEO_NOTE, 'keep');
      if (mac.disclosure.preview) dependent('preview', LOCAL.preview, LOCAL.previewNote);
      // If the Mac is another by now, nothing is stored and start asks anew.
      button('facts-allow', local ? 'Kaydet ve bak' : 'İzin ver ve ara', act(function () { saveConsent(mac, {research: true, frame: picks.frame, dialogue: picks.dialogue, keep: picks.keep, preview: picks.preview, video: picks.video}); start(); }));
      var notes = button('facts-local', 'Yalnızca Mac notları', act(function () { saveConsent(mac, {research: false}); start(); }));
      F.set(first || notes);
    }

    // The answer in up to three views. The first one, and its count, holds only
    // facts whose time covers this moment. What may have to do with it, and what
    // is about the whole title, is a view of its own under its own name, behind
    // a press. back: the row to return to from there.
    function results(mac, answer, note, back) {
      var scene = answer.cards.filter(function (card) { return card.match === 'scene'; }), failed = has(FAILURES, answer.research), local = answer.research === 'local';
      var web = !!answer.disclosure && answer.disclosure.web, own = local || web;
      show(scene.length ? 'results' : 'none', (scene.length ? A.t('Bu anın sahne bilgileri:') + ' ' + scene.length : A.t('Bu an için sahne bilgisi yok.')) + (failed ? ' ' + A.t(FAILURES[answer.research]) : ''));
      scene.forEach(function (card, i) { addCard(answer, card, i); });
      var seen = answer.clues.filter(function (clue) { return clue.from === 'vision'; }), said = answer.clues.filter(function (clue) { return clue.from !== 'vision'; });
      if (seen.length) {
        var sight = A.h('div', 'fp-seen'), what = part('div', 'fp-label', A.t(SEEN.guess) + ' ');
        sight.appendChild(part('div', 'fp-kind', A.t(SEEN.head)));
        what.appendChild(part('b', 'fp-value', seen.map(function (clue) { return A.t(CLUES[clue.id]); }).join(' · ')));
        sight.appendChild(what);
        sight.appendChild(part('div', 'fp-doubt', A.t(SEEN.doubt)));
        body.appendChild(sight);
        sight.setAttribute('id', 'facts-seen');
      }
      ['possible', 'title'].forEach(function (name) {
        var cards = others(answer, name), words = VIEWS[name][work.kind];
        if (!cards.length) return;
        var row = A.h('div', 'fp-row');
        row.appendChild(part('b', '', A.t(words[0]) + ' · ' + cards.length));
        row.appendChild(part('small', '', A.t(words[1])));
        row.setAttribute('role', 'button');
        row.setAttribute('aria-label', A.t(words[0]) + ', ' + cards.length + '. ' + A.t(words[1]));
        body.appendChild(reachable(A.fc(row, 'facts-' + name, act(function () { aside(mac, answer, note, name); }))));
      });
      // The focus can go to this as well, so that it scrolls into view.
      var more = [];
      if (said.length) {
        var guess = A.h('div', 'fp-guess');
        said.forEach(function (clue) {
          guess.appendChild(part('div', '', A.t(clue.from === 'analysis' ? 'Yapay zekânın görüntü tahmini, bilgi değil:' : 'Altyazıda geçen sözcük:') + ' ' + A.t(CLUES[clue.id])));
        });
        more.push(guess);
      }
      function small(value) { more.push(part('p', 'fp-small', value)); }
      if (local && VISION[answer.vision]) small(A.t(VISION[answer.vision]));
      if (web && answer.vision === 'none') small(A.t(VISION.none));
      if (web && answer.vision !== 'off' && answer.vision !== 'declined' && !settledFor(answer)) small(A.t(answer.vision === 'missing' ? WIKIDATA.unread : WIKIDATA.unseen));
      if (own && note) small(A.t('Görüntü tanıma, yalnızca Mac\'inde:') + ' ' + answer.disclosure.analysis);
      if (!own && note) small(A.t('Görüntü okunamadı, onsuz arandı.'));
      addMore(more);
      if (failed || own && !settledFor(answer) && answer.vision !== 'declined' && answer.vision !== 'off') button('facts-retry', 'Yeniden dene', act(start));
      if (mac.disclosure) button('facts-consent', 'İzinler', act(function () { ask(mac); }));
      var last = closeButton();
      var target = back && F.byKey('facts-' + back) || F.byKey('facts-card-0') || F.byKey('facts-possible') || F.byKey('facts-title') || last;
      // Not a place to go to with the remote, so it is read out along with that.
      if (seen.length) target.setAttribute('aria-describedby', 'facts-seen');
      F.set(target);
    }

    // The cards that are not about this moment for certain. A fact from a web
    // page that shares a clue stays one about the title, whatever a guess says.
    function others(answer, name) {
      var own = answer.research === 'local' || !!answer.disclosure && !!answer.disclosure.web;
      return answer.cards.filter(function (card) { return card.match !== 'scene' && (own && card.match === 'related' ? 'possible' : 'title') === name; });
    }

    // One of the other views. Back leads to the first one.
    function aside(mac, answer, note, name) {
      var cards = others(answer, name), words = VIEWS[name][work.kind], web = !!answer.disclosure && answer.disclosure.web, more = [];
      show(name, cards.length + ' · ' + A.t(words[1]), words[0]);
      up = function () { results(mac, answer, note, name); };
      cards.forEach(function (card, i) { addCard(answer, card, i); });
      if (cards.some(function (card) { return card.wikidata; })) more.push(part('p', 'fp-small', A.t(work.kind === 'episode' ? WIKIDATA.series : WIKIDATA.film)));
      if (!web && answer.disclosure && cards.some(function (card) { return card.web; })) more.push(part('p', 'fp-small', A.t('Web araması:') + ' ' + answer.disclosure.search));
      addMore(more);
      button('facts-back', 'Sahne bilgisine dön', act(up));
      closeButton();
      F.set(F.byKey('facts-card-0'));
    }

    function addCard(answer, card, i) {
      var web = !!answer.disclosure && answer.disclosure.web, own = answer.research === 'local' || web, series = work.kind === 'episode';
      var match = A.t(own && card.match === 'related' ? MAYBE : card.wikidata && series ? 'Dizinin geneli' : MATCHES[card.match]);
      var node = A.h('div', 'fp-card ' + card.match), top = A.h('div', 'fp-top');
      top.appendChild(part('span', 'fp-kind', A.t(KINDS[card.kind])));
      top.appendChild(part('span', 'fp-match', match));
      node.appendChild(top);
      node.appendChild(part('div', 'fp-label', A.t(TEMPLATES[card.template][1]) + (card.clue ? ' · ' + A.t(CLUES[card.clue]) : '')));
      node.appendChild(part('div', 'fp-value', card.value));
      if (card.match === 'related') node.appendChild(part('div', 'fp-doubt', A.t(card.wikidata ? series ? WIKIDATA.seriesDoubt : WIKIDATA.doubt : own ? 'Not hangi sahne olduğunu belirtmiyor. Yalnızca Mac\'in görüntü tahminiyle eşleşiyor, tahmin yanlış olabilir.' :
        card.template === 'made_by' ? 'Kaynak, yapımda kullanılan bir eşyadan söz ediyor. Ekrandaki olduğu bilinmiyor.' :
        'Kaynak hangi sahne olduğunu belirtmiyor. Duraklattığın sahneyle ilgisi bilinmiyor.')));
      node.appendChild(part('div', 'fp-source', A.t('Kaynak:') + ' ' + (card.wikidata ? card.source.host + ' · ' + card.source.place.slice(card.source.place.lastIndexOf('/') + 1) : card.source.title + ' · ' + card.source.host)));
      // For the address in full, which is too long to read on a TV.
      node.setAttribute('title', card.source.url);
      node.setAttribute('role', 'group');
      node.setAttribute('aria-label', Array.prototype.map.call(node.children, function (one) {
        return one === top ? A.t(KINDS[card.kind]) + ', ' + match : one.textContent;
      }).join('. '));
      body.appendChild(reachable(A.fc(node, 'facts-card-' + i)));
    }

    // What belongs to a view as a whole, as one place for the remote.
    function addMore(parts) {
      if (!parts.length) return;
      var more = A.h('div', 'fp-more');
      parts.forEach(function (one) { more.appendChild(one); });
      more.setAttribute('role', 'group');
      more.setAttribute('aria-label', parts.map(function (one) { return one.textContent; }).join('. '));
      body.appendChild(reachable(A.fc(more, 'facts-more')));
    }

    // Whether the Mac looked at the picture. If not, the same press may do
    // better a little later, so that answer is not kept.
    function settledFor(answer) { return answer.vision === 'done' || answer.vision === 'none'; }

    // One request that belongs to this panel. fn(reply) gets the answer of
    // the very installation that is paired, and only while the panel counts.
    function send(action, mac, wanted, limit, fn) {
      var ended = false, end = request(action, mac, wanted, limit, function (error, reply) {
        ended = true;
        cancel = null;
        if (!live()) return;
        // Paired anew or not at all by now. Asking the other one takes a press.
        if (!current(mac)) { problem('changed'); return; }
        // Another installation at the same address has to be paired first.
        if (!error && reply.instance !== mac.instance) error = 'unauthorized';
        if (error === 'unauthorized') forget(mac);
        if (error === 'changed') renew(mac);
        if (error) problem(error); else fn(reply);
      });
      if (!ended) cancel = end;
    }
    // Ends every permission and forgets every answer.
    function renew(mac, reply) {
      if (reply) { mac.binding = reply.binding; mac.disclosure = disclosureOf(reply.disclosure); }
      mac.grant = newGrant();
      saveCompanion(mac);
    }
    function fits(mac, reply) { return reply.binding === mac.binding && same(disclosureOf(reply.disclosure), mac.disclosure); }

    // Each press first asks the Mac who it is and which providers it uses, and
    // tells it nothing. Until that fits, no answer is taken from memory, no
    // line is read, no picture is drawn and no title is sent.
    function start() {
      if (!live()) return;
      if (!supported()) { problem('unsupported'); return; }
      var mac = companion(), until = Date.now() + TIMEOUT;
      if (!mac) { problem('unconfigured'); return; }
      work = work || identify(context.item, context.copy);
      if (!work) { problem('identity'); return; }
      show('loading', A.t('Mac denetleniyor…'));
      body.appendChild(A.h('div', 'spinner fp-spin'));
      F.set(closeButton('Vazgeç'));
      send('status', mac, {v: VERSION}, CHECK, function (reply) {
        if (fits(mac, reply)) { look(mac, until, Array.isArray(reply.scene) && reply.scene.indexOf('past') >= 0); return; }
        renew(mac, reply);
        if (mac.disclosure) ask(mac); else problem('changed');
      });
    }

    // The Mac is the one that is paired and uses what was permitted. past: it
    // takes word that the moment is later than the whole second it is sent as.
    function look(mac, until, past) {
      var choice = consent(mac);
      if (mac.disclosure && !choice) { ask(mac); return; }
      choice = choice || {research: null, frame: false, dialogue: false, keep: false};
      var lines = choice.dialogue ? safeLines(context.dialogue()) : [], duration = Math.floor(context.duration), time = Math.min(Math.floor(context.time), duration);
      // Without that word a Mac shows a note that ends at this second, and only
      // the check of each card below leaves it out.
      past = !!past && context.time > time;
      // The exact time, as a picture can differ within a second.
      var key = digest(JSON.stringify([context.item.kind, String(context.item.id), String((context.copy || context.item).id), work, context.time, duration, A.lang, mac.address, mac.name, mac.instance, mac.grant, choice, lines, past]));
      var known = cached(key);
      if (known) { results(mac, known.answer, known.note); return; }
      status.textContent = A.t(choice.web && choice.research ? WIKIDATA.looking : choice.research ? 'Kaynaklar aranıyor…' : choice.local && choice.frame ? 'Mac görüntüye ve notlarına bakıyor…' : 'Mac notlarına bakılıyor…');
      function go(picture) {
        // Taking the picture took time. What was permitted has to be so still.
        if (!current(mac) || mac.disclosure && !same(consent(mac), choice)) { problem('changed'); return; }
        var wanted = {v: VERSION, language: A.lang === 'tr' ? 'tr' : 'en', work: work, scene: {time: time, duration: duration},
          consent: {disclosure: mac.disclosure ? mac.disclosure.id : null, research: choice.research, frame: choice.frame, dialogue: choice.dialogue}};
        if (past) wanted.scene.past = true;
        if (choice.local) wanted.consent.local = true;
        if (choice.preview) wanted.consent.preview = true;
        if (choice.web) wanted.consent.wikidata = true;
        var had = !!picture, missed = choice.frame && !had;
        if (lines.length) wanted.dialogue = lines;
        if (had) wanted.frame = picture;
        picture = null; // the request has it, nothing else keeps it
        var qwen = had && (choice.local || choice.web && choice.research) && /:qwen3vl-2b-4bit\.[a-f0-9]{12}(?::video1)?$/.test(wanted.consent.disclosure);
        var limit = qwen ? QWEN_WAIT : Math.max(1, Math.min(TIMEOUT, until - Date.now()));
        send('facts', mac, wanted, limit, function (reply) {
          if (!fits(mac, reply)) { renew(mac); problem('changed'); return; }
          var answer = readAnswer(reply, context.time, {disclosure: mac.disclosure, research: choice.research, frame: choice.frame, picture: had, lines: lines});
          if (!answer) { problem('failed'); return; }
          // While the owner may look at the picture, each press sends one.
          var own = choice.local || choice.web, looked = !own || !choice.frame || settledFor(answer);
          if (looked && !choice.preview && !has(FAILURES, answer.research)) remember(key, answer, own ? had : missed);
          results(mac, answer, own ? had : missed);
        });
      }
      if (choice.video) until += VIDEO_WAIT - FRAME_WAIT;
      if (choice.frame) take(go, choice.video ? VIDEO_WAIT : FRAME_WAIT); else go(null);
    }

    // The one picture of a press. fn gets it or null, once, soon, and only
    // while the panel counts. What comes later reaches no one, and neither does
    // a picture that is there before a timer which is late itself.
    function take(fn, wait) {
      var clock = window.performance;
      if (!clock || typeof clock.now !== 'function') { fn(null); return; }
      var over = false, end = null, began = clock.now(), timer = setTimeout(function () { finish(null); }, wait);
      function halt() {
        over = true;
        clearTimeout(timer);
        if (cancel === halt) cancel = null;
        if (end) end();
      }
      function finish(picture) {
        if (over) return;
        halt();
        picture = usable(picture);
        var passed = clock.now() - began;
        if (!(passed >= 0 && passed < wait)) picture = null;
        if (live()) fn(picture);
      }
      cancel = halt;
      end = context.frame(finish);
      if (over && end) end();
    }

    host.appendChild(panel);
    F.modal = panel;
    start();
    return {
      contains: function (el) { return panel.contains(el); },
      expire: expire,
      // A press of Back within the panel. False if there is nothing to go back
      // to, or the panel no longer counts: then it is for the caller to close it.
      back: function () {
        if (closed || stale || !up || !on.live()) return false;
        up();
        return true;
      },
      close: function () {
        if (closed) return;
        closed = true;
        stop();
        if (panel.parentNode) panel.parentNode.removeChild(panel);
        if (F.modal === panel) F.modal = null;
        if (F.cur && panel.contains(F.cur)) F.cur = null;
      }
    };
  }

  A.sceneFacts = {
    ICON: ICON, KEEP: KEEP, KEEP_NOTE: KEEP_NOTE, VIDEO: VIDEO, VIDEO_NOTE: VIDEO_NOTE, LOCAL: LOCAL, WIKIDATA: WIKIDATA, frameNote: frameNote, open: open, frame: frame, frameUrl: frameUrl, reachable: reachable, supported: supported, pair: pair,
    parseAddress: parseAddress, parseName: parseName, parseCa: parseCa,
    companion: companion, consent: consent, saveConsent: saveConsent, canKeep: canKeep, keeps: keeps, videoTo: videoTo,
    // Whether a press could ask about this title at all. Without that no
    // picture is needed.
    certain: function (item, copy) { return !!identify(item, copy); },
    problem: function (name) { return has(PROBLEMS, name) ? PROBLEMS[name] : PROBLEMS.failed; },
    unpair: function () { turn++; saveCompanion(null); }
  };
}(App));
