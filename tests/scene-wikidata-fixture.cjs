'use strict';
// A made-up Wikidata for the scene facts tests: www.wikidata.org/w/api.php with
// the two actions that are used, in the shape that Wikibase answers in. None of
// the films, series and places exist, and their numbers are far beyond the real
// ones. Only the numbers of classes such as "bridge" are those of Wikidata.
const assert = require('node:assert/strict');

const FILM = 'Q11424', SERIES = 'Q5398426', BRIDGE = 'Q12280', LIGHTHOUSE = 'Q39715', CASTLE = 'Q23413', CITY = 'Q515', STREET = 'Q79007', COUNTRY = 'Q6256';
const LAND = 'Q990000001', SUSPENSION = 'Q990000002';

let last = 0;
// The datatype that each property has on Wikidata. Every snak names it, also one
// without a value and those of qualifiers and references. It is not the type of
// the value: an address and an ID are both of the type "string".
const DATATYPE = { P31: 'wikibase-item', P279: 'wikibase-item', P17: 'wikibase-item', P915: 'wikibase-item', P291: 'wikibase-item', P518: 'wikibase-item', P5102: 'wikibase-item', P248: 'wikibase-item', P143: 'wikibase-item',
  P345: 'external-id', P577: 'time', P580: 'time', P582: 'time', P585: 'time', P813: 'time', P1810: 'string', P407: 'wikibase-item', P625: 'globe-coordinate', P1476: 'monolingualtext', P854: 'url', P4656: 'url', P999: 'string' };
// A snak that says "unknown" (somevalue) or "none" (novalue).
const without = (snaktype, property) => ({ snaktype, property, hash: 'h' + ++last, datatype: DATATYPE[property] });
const VALUES = {
  item: id => ['wikibase-entityid', { 'entity-type': 'item', 'numeric-id': +id.slice(1), id }], text: value => ['string', value], title: value => ['monolingualtext', { text: value, language: 'en' }],
  year: value => ['time', { time: `+${value}-05-01T00:00:00Z`, timezone: 0, before: 0, after: 0, precision: 11, calendarmodel: 'http://www.wikidata.org/entity/Q1985727' }],
  point: (globe = 'Q2') => ['globecoordinate', { latitude: 40.6, longitude: -8.7, altitude: null, precision: 0.001, globe: 'http://www.wikidata.org/entity/' + globe }]
};
const KIND = { 'wikibase-item': 'item', 'external-id': 'text', string: 'text', url: 'text', time: 'year', 'globe-coordinate': 'point', monolingualtext: 'title' };
// One with a value, in the datatype and the type of value that the property has.
function snak(property, given) {
  assert.ok(Object.hasOwn(DATATYPE, property), property + ' has no datatype here');
  const [type, value] = VALUES[KIND[DATATYPE[property]]](given);
  return { snaktype: 'value', property, hash: 'h' + ++last, datavalue: { value, type }, datatype: DATATYPE[property] };
}
// Snaks by property, as qualifiers and references have them: {P518: 'Q1'}.
const snaks = given => Object.fromEntries(Object.entries(given).map(([property, value]) => [property, [snak(property, value)]]));
// A reference, most often with the day it was read (P813) as well.
const cite = given => ({ hash: 'r' + ++last, snaks: snaks(given), 'snaks-order': Object.keys(given) });
const REFERENCE = [cite({ P854: 'https://example.org/made-up', P813: 2030 })];
// One statement. over: {rank, qualifiers: {P518: 'Q1', P580: 1990}, references,
// snaktype}.
function say(property, value, over = {}) {
  const qualifiers = snaks(over.qualifiers || {}), main = over.snaktype ? without(over.snaktype, property) : snak(property, value);
  return { mainsnak: main, type: 'statement', id: 'Q0$' + ++last, rank: over.rank || 'normal', ...(over.qualifiers ? { qualifiers, 'qualifiers-order': Object.keys(qualifiers) } : {}),
    ...(over.references === null ? {} : { references: over.references || REFERENCE }) };
}
// claims: {P31: value, or [value, over], or a list of such pairs in {all: []},
// or undefined for none}.
function item(id, labels, claims = {}, aliases = []) {
  const named = typeof labels === 'string' ? { en: labels } : labels, stated = {};
  Object.entries(claims).filter(([, given]) => given !== undefined).forEach(([property, given]) => {
    const list = given && given.all ? given.all : [given];
    stated[property] = list.map(one => Array.isArray(one) ? say(property, ...one) : say(property, one));
  });
  return { type: 'item', id, labels: Object.fromEntries(Object.entries(named).map(([language, value]) => [language, { language, value }])), aliases, claims: Object.keys(stated).length ? stated : [] };
}
const all = (...list) => ({ all: list });
const place = (id, labels, type, over = {}) => item(id, labels, { P31: type, P17: LAND, P625: 'Q2', ...over });

const WORK = 'Q990000100', AT = { bridge: 'Q990000201', lighthouse: 'Q990000202', town: 'Q990000203', street: 'Q990000204' };
const film = (over = {}, id = WORK, labels = 'Glass Harbor') => item(id, labels, { P31: FILM, P577: 2031, P345: 'tt9900001', P915: all(AT.town, AT.bridge, AT.lighthouse), ...over });
const PLACED = [
  item(LAND, { en: 'Portugal', tr: 'Portekiz' }, { P31: COUNTRY, P17: LAND, P625: 'Q2' }), item(SUSPENSION, 'suspension bridge', { P279: BRIDGE }), item(CITY, 'city', { P279: 'Q486972' }), item(STREET, 'street', { P279: 'Q83620' }), item(COUNTRY, 'country', { P279: 'Q7275' }),
  place(AT.bridge, { en: 'Verrin Bridge', tr: 'Verrin Köprüsü' }, SUSPENSION), place(AT.lighthouse, { mul: 'Barra Point Light', tr: 'Barra Burnu Feneri' }, LIGHTHOUSE), place(AT.town, 'Aveiro', CITY),
  place(AT.street, 'Castle Street', STREET)
];

// Answers as the API does, and refuses anything that it should not be asked.
// items: what exists. Returns {answer, asked: [the parameters of each call]}.
function wikidata(items, change = () => null) {
  const known = new Map([...PLACED, ...items].map(one => [one.id, one])), asked = [];
  function answer(call) {
    const url = new URL('https://' + call.host + call.path), given = Object.fromEntries(url.searchParams);
    assert.deepEqual([call.host, call.port, url.pathname, call.method, call.body], ['www.wikidata.org', 443, '/w/api.php', 'GET', null]);
    asked.push(given);
    const other = change(given, asked.length);
    if (other) return other;
    if (given.action === 'wbsearchentities') {
      assert.deepEqual(Object.keys(given).sort(), ['action', 'format', 'language', 'limit', 'props', 'search', 'type']);
      const start = given.search.toLowerCase(), found = [];
      items.forEach(one => {
        const names = Object.entries(one.labels).map(([language, name]) => ['label', language, name.value]).concat(one.aliases.map(name => ['alias', 'en', name])), hit = names.find(name => name[2].toLowerCase().startsWith(start));
        if (hit) found.push({ id: one.id, title: one.id, pageid: 1, display: { label: { value: hit[2], language: hit[1] } }, repository: 'wikidata', url: '//www.wikidata.org/wiki/' + one.id, concepturi: 'http://www.wikidata.org/entity/' + one.id, label: hit[2], match: { type: hit[0], language: hit[1], text: hit[2] } });
      });
      return { json: { searchinfo: { search: given.search }, search: found.slice(0, +given.limit), ...(found.length > +given.limit ? { 'search-continue': +given.limit } : {}), success: 1 }, gzip: true };
    }
    assert.equal(given.action, 'wbgetentities');
    assert.deepEqual(Object.keys(given).sort(), ['action', 'format', 'ids', 'languages', 'props']);
    const ids = given.ids.split('|');
    assert.ok(ids.length <= 10 && ids.every(id => /^Q\d+$/.test(id)));
    return { json: { entities: Object.fromEntries(ids.map(id => {
      const one = known.get(id);
      return [id, !one ? { id, missing: '' } : { type: 'item', id, ...Object.fromEntries(given.props.split('|').map(name => [name, one[name]])) }];
    })), success: 1 }, gzip: true };
  }
  return { answer, asked };
}

module.exports = { wikidata, item, place, film, all, say, snak, cite, DATATYPE, WORK, AT, LAND, PLACED, FILM, SERIES, BRIDGE, LIGHTHOUSE, CASTLE, CITY, SUSPENSION };
