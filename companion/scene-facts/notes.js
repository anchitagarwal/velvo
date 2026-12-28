// SPDX-License-Identifier: GPL-3.0-or-later
// Facts the owner of this Mac wrote down, one JSON file per title. They need
// no network. Each must name its source. A fact with a time is used only for
// the same edition and length, and only from that time to its end, both
// included. A moment that the player says is past the end's second is not.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {CLUES, TEMPLATES, KINDS, LIMITS, only, plain, title, whole, sourceUrl} = require('./contract');
const {fold} = require('./evidence');

const bad = () => { throw new Error('Invalid note'); };

function readNote(raw) {
  only(raw, ['work', 'facts']);
  const work = only(raw.work, ['kind', 'title', 'altTitles', 'year', 'imdbId', 'cut', 'duration']);
  if (!['movie', 'episode'].includes(work.kind) || !Array.isArray(raw.facts) || raw.facts.length > 500) bad();
  return {
    work: {kind: work.kind, names: [title(work.title), ...(work.altTitles || []).map(title)].map(fold), year: work.year == null ? null : whole(work.year, 1870, 2199),
      imdbId: work.imdbId == null ? null : /^tt\d{7,12}$/.test(work.imdbId) ? work.imdbId : bad(),
      cut: work.cut == null ? '' : plain(work.cut, 60), duration: work.duration == null ? null : whole(work.duration, 1, 86400)},
    facts: raw.facts.map(fact => {
      only(fact, ['kind', 'template', 'values', 'clue', 'season', 'episode', 'from', 'to', 'source']);
      const spec = Object.hasOwn(TEMPLATES, fact.template) ? TEMPLATES[fact.template] : bad(), values = only(fact.values, spec.slots.concat(spec.kind ? [] : ['textTr']));
      const kind = spec.kind || (KINDS.includes(fact.kind) ? fact.kind : bad());
      const source = only(fact.source, ['title', 'url']), address = sourceUrl(source.url) || bad(), out = {};
      Object.keys(values).forEach(slot => { out[slot] = plain(values[slot], spec.kind ? LIMITS.value : LIMITS.note); });
      if (spec.slots.some(slot => !out[slot])) bad();
      // A clue belongs to a fact about one thing, or to free text.
      if (fact.clue == null ? spec.clue : !Object.hasOwn(CLUES, fact.clue) || spec.kind && !spec.clue) bad();
      if (work.kind === 'movie' ? fact.season != null || fact.episode != null : (fact.season == null) !== (fact.episode == null)) bad();
      const from = fact.from == null ? null : whole(fact.from, 0, 86400), to = fact.to == null ? null : whole(fact.to, 0, 86400);
      if ((from === null) !== (to === null) || from !== null && (to <= from || work.kind === 'episode' && fact.episode == null)) bad();
      return {kind, template: fact.template, values: out, clue: fact.clue || null, season: fact.season == null ? null : whole(fact.season, 0, 999),
        episode: fact.episode == null ? null : whole(fact.episode, 1, 9999), from, to, source: {title: plain(source.title, LIMITS.sourceTitle), url: address.url}};
    })
  };
}

// Reads every note. A file with a fault is left out and counted. Those saved
// by "add" (curate.js) are marked: see cardsAt.
function loadNotes(folder) {
  const notes = [];
  let invalid = 0, names = [];
  try { names = fs.readdirSync(folder).filter(name => /^[^.].*\.json$/.test(name)).sort().slice(0, 500); } catch (_) { /* none yet */ }
  names.forEach(name => {
    try {
      const file = path.join(folder, name);
      if (fs.statSync(file).size > 256 * 1024) bad();
      notes.push({...readNote(JSON.parse(fs.readFileSync(file, 'utf8'))), exact: name.startsWith('researched-')});
    } catch (_) { invalid++; }
  });
  return {notes, invalid};
}

// seen: ids a picture was found to show, if any. They reorder what is shown
// here anyway and never add to it. A fact without a time that names such a
// thing may be about this scene, and is marked so, but only where the edition,
// the length and, for a series, the very episode are known to be the same.
function cardsAt(notes, work, scene, language, seen = []) {
  const names = [work.title, ...work.altTitles].map(fold), cards = [];
  notes.forEach(note => {
    const mine = note.work;
    if (mine.kind !== work.kind || mine.imdbId && work.imdbId && mine.imdbId !== work.imdbId || mine.year && work.year && mine.year !== work.year) return;
    // A researched note with an ID needs that ID from the player, and one
    // without needs the player's own title, not an alternative one.
    if (note.exact && (mine.imdbId ? mine.imdbId !== work.imdbId : !mine.names.includes(names[0]))) return;
    const byId = mine.imdbId && mine.imdbId === work.imdbId;
    if (!byId && !(mine.year && mine.year === work.year && mine.names.some(name => names.includes(name)))) return;
    note.facts.forEach(fact => {
      if (fact.episode !== null && (fact.season !== work.season || fact.episode !== work.episode)) return;
      const timed = fact.from !== null;
      if (timed && (work.cut !== mine.cut || !mine.duration || Math.abs(mine.duration - scene.duration) > 5 || scene.time < fact.from || (scene.past ? scene.time >= fact.to : scene.time > fact.to))) return;
      const values = {...fact.values};
      if (values.textTr) { if (language === 'tr') values.text = values.textTr; delete values.textTr; }
      const maybe = seen.includes(fact.clue) && work.cut === mine.cut && !!mine.duration && Math.abs(mine.duration - scene.duration) <= 5 && (work.kind === 'movie' || fact.episode !== null);
      cards.push({exact: !!note.exact, card: {kind: fact.kind, template: fact.template, values, match: timed ? 'scene' : maybe ? 'related' : 'title', clue: fact.clue, from: fact.from, to: fact.to, origin: 'notes', source: {...fact.source}}});
    });
  });
  const rank = ({card}) => card.match === 'scene' ? (seen.includes(card.clue) ? 0 : 1) : card.match === 'related' ? 2 : 3;
  cards.sort((a, b) => rank(a) - rank(b));
  // Researched notes under two names of one title can meet here for the first
  // time. One that says what another card says already is left out, never one
  // the owner wrote.
  const said = ({card}) => [card.match === 'scene', card.kind, fold(card.values.place || card.values.name || card.values.text)].join('|');
  const known = new Set(cards.filter(one => !one.exact).map(said));
  return cards.filter(one => !one.exact || !known.has(said(one)) && known.add(said(one))).map(one => one.card);
}

module.exports = {readNote, loadNotes, cardsAt};
