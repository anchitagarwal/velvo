// SPDX-License-Identifier: GPL-3.0-or-later
// Answers one validated request: notes of this Mac first, then, only with
// the viewer's consent to these very providers, a bounded search. Or, in the
// local mode, the notes in the order of what this Mac sees in the picture. Or,
// with Wikidata, the notes and filming locations from there in that order.
'use strict';

const {VERSION, LIMITS, CLUES} = require('./contract');
const {cardsFrom, fold} = require('./evidence');
const {cardsAt} = require('./notes');
const {ProviderError} = require('./transport');
const {cardsOf} = require('./wikidata');
const {APPLE} = require('./vision');

const SOURCES = ['wikipedia.org', 'britannica.com', 'imdb.com', 'afi.com', 'bfi.org.uk', 'loc.gov', 'theasc.com', 'movie-locations.com', 'atlasofwonders.com'];
const DAY = 86400000, TOTAL = 16000, SEARCHES = 2, CACHED = 100, EMPTY_FOR = 600000;

// search and analysis: {id, name, run} or null. notes(): the notes to use.
// vision: see vision.js, for the local mode, which has neither of the two. Or
// see vlm.js, another one that looks at the picture on this Mac. Its name and id
// are part of what a viewer permits, and none ever stands in for the other. The
// very one that openInstalled() gave can be used like Apple Vision, but without
// a preview and only if current() can tell. Any other is for checks.
// still: see still.js, or null. wikidata: see wikidata.js, or null. It takes
// neither of the two either, and vision only if the picture is to be looked at.
// video: see video.js, or null. Only for a picture that this Mac looks at itself.
// current(): whether the settings are still those of this service, or null if
// it cannot tell.
function createService({instance, revision = 0, search = null, analysis = null, vision = null, still = null, video = null, wikidata = null, current = null, notes = () => [], sources = SOURCES, dailyCalls = 200, now = Date.now}) {
  const cache = new Map(); // query -> {at, records}
  let day = 0, calls = 0;
  if ((vision || wikidata) && (search || analysis)) throw new Error('This mode uses no other provider.');
  // offline: this one is for checks on this Mac alone. It gets no way out, and
  // server.js gives it none in. vlm.js is not even loaded for Apple Vision.
  const analyzer = vision && (vision.analyzer || APPLE), other = !!analyzer && analyzer.id !== APPLE.id, installed = other && require('./vlm').isInstalled(vision);
  const offline = !!vision && vision.offline === true && !installed;
  if (other && (still || !offline && !installed)) throw new Error('This picture analyzer has no preview and works offline only.');
  if (installed && typeof current !== 'function') throw new Error('This picture analyzer needs to know whether the settings are still the same.');
  if (offline && wikidata && wikidata.live !== false) throw new Error('This picture analyzer cannot be used with a connection to the web.');
  if (video && !vision) throw new Error('Video is only decoded for a picture that this Mac looks at.');
  // Video is one more thing to permit, so it is part of what a permission names.
  const moving = video ? {suffix: ':video' + video.version, field: {video: video.version}} : {suffix: '', field: {}};
  const local = vision && !wikidata && {id: instance + (revision ? '.' + revision : '') + ':' + analyzer.id + (still ? ':preview' : '') + moving.suffix, search: null, analysis: analyzer.name, local: true, ...(still ? {preview: true} : {}), ...moving.field};
  // Neither a search nor local, so that a player that does not know this shape
  // cannot take it for one of them.
  const open = wikidata && {id: instance + (revision ? '.' + revision : '') + ':wikidata' + (vision ? ':' + analyzer.id : '') + moving.suffix, search: null, analysis: vision ? analyzer.name : null, web: 'Wikidata', ...moving.field};
  const disclosure = open ? open : local ? local : search ? {id: [instance + (revision ? '.' + revision : ''), search.id].concat(analysis ? analysis.id : []).join(':'), search: search.name, analysis: analysis ? analysis.name : null} : null;
  // Names this installation with its present providers. A player checks it
  // before each use and has to name it with each request for facts.
  const binding = disclosure ? disclosure.id : instance + (revision ? '.' + revision : '') + ':off';
  // Whether the viewer agreed to these very providers, or this very Mac, in the
  // mode it is in. Consent for another mode never counts, even if it names this
  // one, so nothing is remembered, looked at or asked for it.
  const granted = consent => !!disclosure && consent.disclosure === disclosure.id && !!consent.wikidata === !!open && !!consent.local === !!local;

  function spend() {
    const today = Math.floor(now() / DAY);
    if (today !== day) { day = today; calls = 0; }
    if (calls >= dailyCalls) throw new ProviderError('limit');
    calls++;
  }

  // check() throws once the player may no longer ask. It comes before every
  // call to a provider, and again before what a call brought is used or kept.
  async function records(query, left, signal, check) {
    const known = cache.get(query);
    if (known && now() - known.at < (known.records.length ? DAY : EMPTY_FOR)) { cache.delete(query); cache.set(query, known); return known.records; }
    cache.delete(query);
    check();
    spend();
    const found = await search.run({query, signal, timeout: Math.min(8000, left())});
    check();
    cache.set(query, {at: now(), records: found});
    if (cache.size > CACHED) cache.delete(cache.keys().next().value);
    return found;
  }

  // Up to three clues. The words of the lines are matched here and the lines
  // go no further. The picture goes to the analysis, if there is one.
  async function cluesFor(request, left, signal, check) {
    const clues = [], add = (id, from) => { if (clues.length < LIMITS.clues && !clues.some(clue => clue.id === id)) clues.push({id, from}); };
    if (analysis && request.frame) {
      check();
      try {
        spend();
        (await analysis.run({frame: request.frame, signal, timeout: Math.min(7000, left())})).forEach(id => add(id, 'analysis'));
      } catch (error) { if (signal.aborted) throw error; } // the title can still be searched
      check();
    }
    const words = fold(request.dialogue.join(' ')).split(' ');
    Object.keys(CLUES).forEach(id => { if (CLUES[id].some(word => words.includes(word))) add(id, 'dialogue'); });
    return clues;
  }

  function queries(work, clues) {
    const about = name => `"${name.replace(/"/g, ' ').trim()}"` + (work.year ? ' ' + work.year : '') + (work.kind === 'movie' ? ' film' : ' TV series');
    const list = [about(work.title) + ' filming locations'];
    if (clues.length) list.push(about(work.title) + ' ' + CLUES[clues[0].id][0] + ' scene filming location');
    else if (work.kind === 'episode') list.push(about(work.title) + ` season ${work.season} episode ${work.episode} filming locations`);
    return list.concat(work.altTitles.map(name => about(name) + ' filming locations'));
  }

  async function research(request, signal, check) {
    const started = now(), left = () => Math.max(1, TOTAL - (now() - started));
    const clues = await cluesFor(request, left, signal, check), ids = clues.map(clue => clue.id), found = [];
    let cards = [], failure = null, made = 0;
    for (const query of queries(request.work, clues)) {
      if (made >= SEARCHES || left() < 500) break;
      made++;
      try { found.push(...await records(query, left, signal, check)); }
      catch (error) { check(); if (signal.aborted) throw error; failure = error.code || 'response'; break; }
      cards = cardsFrom(found, request.work, ids, sources);
    }
    // Clues belong to a finished search only.
    return failure && !cards.length ? {cards, clues: [], state: failure} : {cards, clues, state: 'done'};
  }

  // Asks this Mac what the picture shows. Returns the ids, or as a word what
  // went wrong, which never keeps the rest of an answer back.
  const killVision = () => { if (vision && typeof vision.close === 'function') vision.close().catch(() => {}); };
  const dropOwned = owner => { if (vision && typeof vision.invalidateIfOwned === 'function') vision.invalidateIfOwned(owner).catch(() => {}); };
  async function see(frame, signal, check, owner) {
    check();
    let ids;
    try { ids = await vision.look({frame, signal, check, owner}); }
    catch (error) {
      try { check(); } catch (err) { dropOwned(owner); throw err; }
      if (signal.aborted || !['late', 'busy', 'failed'].includes(error.code)) { dropOwned(owner); throw error; }
      return error.code;
    }
    try {
      check();
      if (signal.aborted) throw new Error('canceled');
    } catch (error) { dropOwned(owner); throw error; }
    return ids;
  }

  // Wikidata is asked by the title alone, while the picture is looked at here.
  // Only afterwards the two are put together. Without a picture, or a guess, the
  // same places are facts about the title in general.
  async function discover(request, signal, check, owner) {
    const {work, scene, consent, frame, language} = request;
    const reply = (state, vision, ids = [], cards = []) => {
      const own = cardsAt(notes(), work, scene, language, ids), said = new Set(own.map(card => fold(card.values.place || ''))), rank = {scene: 0, related: 1, title: 2};
      return {v: VERSION, instance, binding, cards: own.concat(cards.filter(card => !said.has(fold(card.values.place)))).sort((a, b) => rank[a.match] - rank[b.match]).slice(0, LIMITS.cards),
        clues: ids.map(id => ({id, from: 'vision'})), research: state, vision, disclosure};
    };
    const without = !vision ? 'off' : !consent.frame ? 'declined' : !frame ? 'missing' : null;
    if (!granted(consent)) return reply('consent', without || 'declined');
    if (!consent.research) return reply('declined', without);
    // Whichever of the two may not go on any more ends the other as well, and
    // late cancellation after look() kills only if this request still owns the worker.
    const halt = new AbortController(), stop = () => { halt.abort(); dropOwned(owner); }, fatal = error => { stop(); throw error; };
    if (signal.aborted) stop(); else signal.addEventListener('abort', stop);
    try {
      const [found, seen] = await Promise.all([
        wikidata.lookup({work, signal: halt.signal, check, spend}).catch(error => error instanceof ProviderError && error.code !== 'canceled' ? error.code : fatal(error)),
        without ? without : see(frame, halt.signal, check, owner).catch(fatal)
      ]);
      try {
        check();
        if (signal.aborted) throw new Error('canceled');
      } catch (error) { dropOwned(owner); throw error; }
      const ids = Array.isArray(seen) ? seen : [], state = Array.isArray(seen) ? ids.length ? 'done' : 'none' : seen;
      return typeof found === 'string' ? reply(found, state, ids) : reply('done', state, ids, cardsOf(found, ids, language));
    } finally { signal.removeEventListener('abort', stop); }
  }

  // What the picture shows is a guess. It orders the notes that belong here
  // anyway, and any trouble with it leaves them as they are.
  async function look(request, signal, check, turn, owner) {
    const {work, scene, consent, frame} = request;
    const reply = (state, ids = []) => ({v: VERSION, instance, binding, cards: cardsAt(notes(), work, scene, request.language, ids).slice(0, LIMITS.cards),
      clues: ids.map(id => ({id, from: 'vision'})), research: 'local', vision: state, disclosure});
    if (!granted(consent)) return reply('consent');
    if (!consent.frame) return reply('declined');
    if (!frame) return reply('missing');
    const ids = await see(frame, signal, check, owner);
    if (typeof ids === 'string') return reply(ids);
    if (still && consent.preview) still.offer(turn, frame, signal, check);
    return reply(ids.length ? 'done' : 'none', ids);
  }

  // A press has come in, before anything of it is read. Returns its turn.
  const arrive = () => still ? still.arrive() : 0;

  async function facts(request, signal, check = () => {}, turn = arrive(), owner = Symbol()) {
    if (wikidata) return discover(request, signal, check, owner);
    if (vision) return look(request, signal, check, turn, owner);
    const own = cardsAt(notes(), request.work, request.scene, request.language), {work, consent} = request;
    const reply = (state, cards = [], clues = []) => ({v: VERSION, instance, binding, cards: own.concat(cards).slice(0, LIMITS.cards), clues, research: state, disclosure});
    if (!search) return reply('off');
    if (!work.year && !work.imdbId) return reply('identity');
    if (consent.research === null || !granted(consent)) return reply('consent');
    if (!consent.research) return reply('declined');
    const result = await research(request, signal, check);
    return reply(result.state, result.cards, result.clues);
  }

  // One small picture from the video of a paused moment, for the player to use in
  // its next request like any other. Nothing of either is kept here, and no
  // title or time comes with it.
  async function frame(bytes, signal, check = () => {}) {
    check();
    const made = await video.decode({bytes, signal, check});
    check();
    return {v: VERSION, instance, binding, still: {width: made.width, height: made.height, stamp: made.stamp, jpeg: made.jpeg.toString('base64')}};
  }

  const close = () => vision && typeof vision.close === 'function' ? vision.close() : Promise.resolve();
  const invalidate = vision && typeof vision.close === 'function' ? killVision : null;
  const invalidateIfOwned = vision && typeof vision.invalidateIfOwned === 'function' ? dropOwned : null;

  return {facts, frame: video ? frame : null, arrive, disclosure, instance, binding, current, offline, invalidate, invalidateIfOwned, close};
}

module.exports = {createService, SOURCES};
