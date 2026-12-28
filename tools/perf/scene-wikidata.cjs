#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// What the Wikidata mode of scene facts makes of made-up titles: how many get a
// place, how many moments get a possible connection, how many of those are wrong,
// and how long it takes with a made-up delay per call. The titles were written
// for this, so the shares say how the rules behave and nothing about real films.
// Usage: node tools/perf/scene-wikidata.cjs [delay per call in ms]
'use strict';
const {fakeRequest, facts, work, JPEG} = require('../../tests/scene-facts-fixture.cjs');
const {wikidata, item, place, film, all, AT, LAND, SERIES, CASTLE, BRIDGE, CITY} = require('../../tests/scene-wikidata-fixture.cjs');
const root = '../../companion/scene-facts/';
const {parseRequest} = require(root + 'contract.js');
const {createTransport} = require(root + 'transport.js');
const {createWikidata} = require(root + 'wikidata.js');
const {createService} = require(root + 'service.js');

const delay = Math.max(0, process.argv[2] === undefined ? 150 : +process.argv[2]);
const KEEP = 'Q990000501', OLD = 'Q990000502', id = n => 'Q99000060' + n, bare = {references: null};
const more = [place(KEEP, 'Morn Castle', CASTLE), place(OLD, 'Old Span', BRIDGE)];
// name: [items, what the player says, the moments as [guess, where it was shot]].
// A place that no item has is null.
const TITLES = {
  'landmarks with origins': [[film()], {}, [['bridge', AT.bridge], ['lighthouse', AT.lighthouse], [null, AT.bridge], ['castle', AT.town], ['lighthouse', AT.bridge]]],
  'two bridges': [[film({P915: all(AT.bridge, OLD)})], {}, [['bridge', AT.bridge], ['boat', AT.bridge]]],
  'only towns': [[film({P915: all(AT.town)})], {}, [['bridge', AT.town], [null, AT.town]]],
  'only a country': [[film({P915: LAND})], {}, [['forest', null]]],
  'half without an origin': [[film({P915: all([AT.bridge, bare], KEEP)})], {}, [['bridge', AT.bridge], ['castle', KEEP]]],
  'all without an origin': [[film({P915: all([AT.bridge, bare], [KEEP, bare])})], {}, [['castle', KEEP]]],
  'a scene limited to a part': [[film({P915: [KEEP, {qualifiers: {P518: 'Q1'}}]})], {}, [['castle', KEEP]]],
  'no locations': [[film({P915: undefined})], {}, [['bridge', null]]],
  'not on Wikidata': [[], {}, [['bridge', null]]],
  'no ID, one film': [[film()], {imdbId: null}, [['bridge', AT.bridge]]],
  'a series': [[film({P31: SERIES, P577: undefined, P580: 2031, P345: 'tt9900002', P915: all(KEEP, AT.town)}, undefined, 'Night Quay')], {kind: 'episode', title: 'Night Quay', imdbId: null, season: 1, episode: 2}, [['castle', KEEP], ['castle', AT.town]]]
};
// None of these may give any place, as it would be that of another title.
const OTHERS = {
  'a remake, no ID': [[film({P577: 2019, P345: 'tt9900009'}, id(1))], {imdbId: null}], 'a remake by ID': [[film({P345: 'tt9900009'}, id(1))], {}], 'two of one year': [[film({P345: 'tt9900008'}, id(1)), film({P345: 'tt9900009'}, id(2))], {imdbId: null}],
  'a series for a film': [[film({P31: SERIES}, id(1))], {}], 'one episode': [[film({P31: 'Q21191270', P345: undefined}, id(1), 'Night Quay')], {kind: 'episode', title: 'Night Quay', imdbId: null, season: 1, episode: 2}],
  'a book': [[film({P31: 'Q7725634'}, id(1))], {}], 'a sequel': [[film({P345: 'tt9900009'}, id(1), 'Glass Harbor 2')], {}], 'an item at odds': [[film({P345: all('tt9900001', 'tt9900009')})], {}]
};

function service(items, look) {
  const world = wikidata([...more, ...items]), net = fakeRequest(call => ({...world.answer(call), delay}));
  return {asked: world.asked, ...createService({instance: '0a1b2c3d', wikidata: createWikidata({exchange: createTransport(net.request)}), vision: {look: async () => look()}})};
}
async function ask(made, given) {
  const from = performance.now(), consent = {disclosure: made.disclosure.id, research: true, frame: true, dialogue: false, wikidata: true};
  const answer = await made.facts(parseRequest(facts({consent, frame: JPEG, work: work(given)})), new AbortController().signal);
  if (answer.research !== 'done') throw new Error('Unexpected state ' + answer.research);
  return {ids: answer.cards.map(card => [card.source.place.split('/').pop(), card.match]), took: performance.now() - from};
}
const middle = list => list.slice().sort((a, b) => a - b)[list.length >> 1].toFixed(0);

(async () => {
  let titles = 0, moments = 0, offered = 0, right = 0, wrong = 0, missed = 0, misplaced = 0;
  const first = [], again = [], calls = [];
  for (const [name, [items, given, scenes]] of Object.entries(TITLES)) {
    let guess = null, some = false;
    const made = service(items, () => guess ? [guess] : []);
    for (const [i, [clue, truth]] of scenes.entries()) {
      guess = clue;
      const {ids, took} = await ask(made, given), related = ids.filter(one => one[1] === 'related').map(one => one[0]);
      if (i) again.push(took); else { calls.push(made.asked.length); first.push(took); some = ids.length > 0; }
      moments++;
      if (related.length) offered++;
      right += related.filter(one => one === truth).length;
      wrong += related.filter(one => one !== truth).length;
      if (truth && !related.includes(truth)) missed++;
    }
    if (some) titles++;
    console.log(`${name.padEnd(28)} ${some ? 'places' : 'nothing'}`);
  }
  for (const [, [items, given]] of Object.entries(OTHERS)) misplaced += (await ask(service(items, () => ['bridge']), given)).ids.length;
  console.log(`\nTitles with a place: ${titles} of ${Object.keys(TITLES).length}. Places of another title, in ${Object.keys(OTHERS).length} look-alikes: ${misplaced}.`);
  console.log(`Moments with a possible connection: ${offered} of ${moments}. Places offered: ${right} right, ${wrong} wrong. Moments whose place was not offered: ${missed}.`);
  console.log(`First look at a title: middle ${middle(first)} ms, longest ${Math.max(...first).toFixed(0)} ms, at ${delay} ms for each of up to ${Math.max(...calls)} calls. Same title again: middle ${middle(again)} ms.`);
  console.log('Made up from end to end, on this machine. No measure of Wikidata, of real films, of Apple Vision or of the TV.');
})().catch(error => { console.error(error); process.exitCode = 1; });
