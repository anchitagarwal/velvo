// SPDX-License-Identifier: GPL-3.0-or-later
// Answers one validated request: notes of this Mac first, then, only with
// the viewer's consent to these very providers, a bounded search.
'use strict';

const {VERSION, LIMITS, CLUES} = require('./contract');
const {cardsFrom, fold} = require('./evidence');
const {cardsAt} = require('./notes');
const {ProviderError} = require('./transport');

const SOURCES = ['wikipedia.org', 'britannica.com', 'imdb.com', 'afi.com', 'bfi.org.uk', 'loc.gov', 'theasc.com', 'movie-locations.com', 'atlasofwonders.com'];
const DAY = 86400000, TOTAL = 16000, SEARCHES = 2, CACHED = 100, EMPTY_FOR = 600000;

// search and analysis: {id, name, run} or null. notes(): the notes to use.
function createService({instance, revision = 0, search = null, analysis = null, notes = () => [], sources = SOURCES, dailyCalls = 200, now = Date.now}) {
  const cache = new Map(); // query -> {at, records}
  let day = 0, calls = 0;
  const disclosure = search ? {id: [instance + (revision ? '.' + revision : ''), search.id].concat(analysis ? analysis.id : []).join(':'), search: search.name, analysis: analysis ? analysis.name : null} : null;
  // Names this installation with its present providers. A player checks it
  // before each use and has to name it with each request for facts.
  const binding = disclosure ? disclosure.id : instance + (revision ? '.' + revision : '') + ':off';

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

  async function facts(request, signal, check = () => {}) {
    const own = cardsAt(notes(), request.work, request.scene, request.language), {work, consent} = request;
    const reply = (state, cards = [], clues = []) => ({v: VERSION, instance, binding, cards: own.concat(cards).slice(0, LIMITS.cards), clues, research: state, disclosure});
    if (!search) return reply('off');
    if (!work.year && !work.imdbId) return reply('identity');
    // Consent given for other providers, or another Mac, does not count.
    if (consent.research !== null && consent.disclosure !== disclosure.id || consent.research === null) return reply('consent');
    if (!consent.research) return reply('declined');
    const result = await research(request, signal, check);
    return reply(result.state, result.cards, result.clues);
  }

  return {facts, disclosure, instance, binding};
}

module.exports = {createService, SOURCES};
