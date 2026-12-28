// SPDX-License-Identifier: GPL-3.0-or-later
// Where a film or series was shot, from Wikidata (CC0), without a key. The one
// thing about the viewer that leaves this Mac is the title. Everything else is
// asked by the public numbers that Wikidata answered with, and compared here.
// Those numbers can still tell Wikimedia which title of that name was picked.
// The requests are the same whatever scene is paused: nothing about it is known
// here. In doubt about the title, a statement or a name, there is no answer.
// https://www.mediawiki.org/wiki/Wikibase/API
'use strict';

const {LIMITS, HIDDEN, PRIVATE} = require('./contract');
const {fold} = require('./evidence');
const {ProviderError} = require('./transport');

const HOST = 'www.wikidata.org', PAGE = 'https://www.wikidata.org/wiki/';
// Wikimedia asks every client for a name and a contact. It is the same for all.
const AGENT = 'VelvoSceneFacts/1.0 (https://github.com/FTanBorn/velvo/issues)';
// Always the same ones, so the language of the viewer is not told.
const LANGUAGES = 'en|mul|tr';
const TOTAL = 8000, CALL = 4000, BYTES = 16 * 1024 * 1024, BATCH = 10, FOUND = 50, CANDIDATES = 20, PLACES = 30, MOST_TYPES = 50;
const MINUTE = 40, QUIET = 60000, QUIET_MAX = 3600000, DAY = 86400000, NOTHING_FOR = 3600000, CACHED = 100;

const ITEM = /^Q[1-9]\d{0,11}$/, isItem = value => typeof value === 'string' && ITEM.test(value);
const RANKS = ['normal', 'preferred', 'deprecated'], GREGORIAN = 'http://www.wikidata.org/entity/Q1985727', JULIAN = 'http://www.wikidata.org/entity/Q1985786', EARTH = 'http://www.wikidata.org/entity/Q2';
// What the title must be an instance of (P31), and what it must not be as well.
const FILM = ['Q11424', 'Q24869', 'Q24862', 'Q506240', 'Q93204'], SERIES = ['Q5398426', 'Q1259759'];
// What is surely neither. A kind that is in none of these lists, such as
// animation, may well be a film or a series, and is no reason to rule one out.
const OTHER = [
  'Q21191270', 'Q3464665', 'Q24856', 'Q7889', // episode, season, film series, video game
  'Q482994', 'Q7366', 'Q134556', 'Q105543609', 'Q215380', // album, song, single, musical work, musical group
  'Q7725634', 'Q47461344', 'Q571', 'Q8261', 'Q25379', // literary work, written work, book, novel, play
  'Q3305213', 'Q5', 'Q4167410' // painting, human, disambiguation page
];
// What a place is an instance of, or of a direct subclass (P279) of it, by the
// clue that the picture program can name.
const TYPES = {
  Q12280: 'bridge', Q23413: 'castle', Q39715: 'lighthouse', Q44782: 'harbor', Q283202: 'harbor', Q40080: 'beach', Q8514: 'desert', Q4421: 'forest', Q8502: 'mountain',
  Q34038: 'waterfall', Q12518: 'tower', Q33506: 'museum', Q7075: 'library', Q1248784: 'airport', Q179700: 'statue'
};
// Classes of which it is known that nothing above them is one of those kinds: a
// human settlement, a thoroughfare and a state. Any other class above a place
// that is not in TYPES may lead to one, over steps that nobody here has read.
const APART = ['Q486972', 'Q83620', 'Q7275'];
// Kinds that are also of another kind: a lighthouse is a tower as well.
const ALSO = {lighthouse: 'tower'};
const COUNTRY = ['Q6256', 'Q3624078'];
// A statement counts only with a reference that says where it is from: stated
// in, reference URL, imported from a Wikimedia project, or its address.
const ORIGINS = ['P248', 'P854', 'P143', 'P4656'];

// ------------------------------------------------------------- statements

const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);
const listOf = value => Array.isArray(value) ? value : [];
const unique = list => [...new Set(list)];

// What is read of the value of each datatype, or null if it has another shape.
function readItem(value) {
  return plain(value) && value['entity-type'] === 'item' && isItem(value.id) && [undefined, +value.id.slice(1)].includes(value['numeric-id']) ? value.id : null;
}
// The address of a public website. It is only looked at here, never opened.
function readUrl(value) {
  if (typeof value !== 'string' || value.length > 2000 || HIDDEN.test(value) || !/^https?:\/\/[^\s\\/?#][^\s\\<>"]*$/i.test(value)) return null;
  let url;
  try { url = new URL(value); } catch (_) { return null; }
  return !url.username && !url.password && url.hostname.length <= 253 && /^(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(url.hostname) ? value : null;
}
// A real date in either calendar, however exact, also one before our era. The
// year may have leading zeros, and a month or day that is not known is 00.
// https://www.mediawiki.org/wiki/Wikibase/DataModel/JSON#time
function dateIn(value) {
  if (!plain(value) || ![GREGORIAN, JULIAN].includes(value.calendarmodel) || !Number.isInteger(value.precision) || value.precision < 0 || value.precision > 14 ||
      [value.timezone, value.before, value.after].some(part => part !== undefined && !Number.isInteger(part))) return null;
  const match = typeof value.time === 'string' && /^([+-])(\d{4,16})-(\d\d)-(\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\dZ$/.exec(value.time);
  if (!match) return null;
  // Leap years come back every 400 years, or every 4 in the Julian calendar.
  // Which ones they were before our era is not settled, so any may be one.
  const era = match[1] === '+', [year, month, day] = match.slice(2).map(Number), gregorian = value.calendarmodel === GREGORIAN, like = era ? 2000 + year % (gregorian ? 400 : 4) : 2000;
  if (!year || month > 12 || day > (month ? new Date(Date.UTC(like, month, 0)).getUTCDate() : 0) || value.precision > 9 && !month || value.precision > 10 && !day) return null;
  return {era, year, gregorian, precision: value.precision};
}
// One of our era, without the parts that Wikibase does not use yet.
function readTime(value) {
  const date = dateIn(value);
  return date && date.era && ![value.timezone, value.before, value.after].some(Boolean) ? date : null;
}
const readPoint = value => plain(value) && Number.isFinite(value.latitude) && Math.abs(value.latitude) <= 90 && Number.isFinite(value.longitude) && Math.abs(value.longitude) <= 180 && typeof value.globe === 'string' ? {globe: value.globe} : null;
const readText = value => plain(value) && typeof value.language === 'string' && value.language && typeof value.text === 'string' && value.text ? value.text : null;
const readImdb = value => typeof value === 'string' && /^(?:tt|nm|co|ch|ev|ni)\d{7,12}(?:\/\d{4}(?:-\d)?)?$/.test(value) ? value : null;

// Every datatype of Wikidata, with the type of value that goes with it and what
// such a value has to look like at least, whatever property it is of.
// https://www.wikidata.org/wiki/Help:Data_type
// https://www.mediawiki.org/wiki/Wikibase/DataModel/JSON
const isText = value => typeof value === 'string' && value.trim() !== '', isAmount = value => typeof value === 'string' && /^[+-]\d+(?:\.\d+)?$/.test(value), within = (value, most) => Number.isFinite(value) && Math.abs(value) <= most;
const entity = (kind, form) => ['wikibase-entityid', value => plain(value) && value['entity-type'] === kind && typeof value.id === 'string' && form.test(value.id) && [undefined, +value.id.slice(1)].includes(value['numeric-id'])];
const string = ['string', isText];
const DATATYPES = {
  'wikibase-item': entity('item', ITEM), 'wikibase-property': entity('property', /^P[1-9]\d{0,11}$/), 'wikibase-lexeme': entity('lexeme', /^L[1-9]\d{0,11}$/), 'wikibase-form': entity('form', /^L[1-9]\d{0,11}-F[1-9]\d{0,5}$/),
  'wikibase-sense': entity('sense', /^L[1-9]\d{0,11}-S[1-9]\d{0,5}$/), 'entity-schema': entity('entity-schema', /^E[1-9]\d{0,11}$/),
  string, 'external-id': string, commonsMedia: string, 'geo-shape': string, 'tabular-data': string, math: string, 'musical-notation': string, url: ['string', value => typeof value === 'string' && /^[a-z][a-z0-9+.-]*:\S+$/i.test(value)],
  time: ['time', value => dateIn(value) !== null], monolingualtext: ['monolingualtext', value => plain(value) && isText(value.language) && isText(value.text)],
  // On other planets the longitude goes up to 360.
  'globe-coordinate': ['globecoordinate', value => plain(value) && within(value.latitude, 90) && within(value.longitude, 360) && isText(value.globe)],
  quantity: ['quantity', value => plain(value) && isAmount(value.amount) && isText(value.unit) && [value.upperBound, value.lowerBound].every(bound => bound === undefined || isAmount(bound))]
};
// Every property that is used, with the datatype it has on Wikidata and what
// reads its value, which may ask for more than the datatype does.
const itemType = ['wikibase-item', readItem], urlType = ['url', readUrl], timeType = ['time', readTime];
const PROPERTIES = {
  P31: itemType, P279: itemType, P17: itemType, P915: itemType, P291: itemType, P248: itemType, P143: itemType, P854: urlType, P4656: urlType, P577: timeType, P580: timeType,
  P345: ['external-id', readImdb], P625: ['globe-coordinate', readPoint], P1476: ['monolingualtext', readText]
};
// Properties that often stand beside them and are not used: part, nature and
// circumstances of a statement, its end and time, the day a source was read or
// archived, its archived address, language, and the name it gives. Only their
// datatype is known here.
const BESIDE = {P518: 'wikibase-item', P5102: 'wikibase-item', P1480: 'wikibase-item', P407: 'wikibase-item', P582: 'time', P585: 'time', P813: 'time', P2960: 'time', P1065: 'url', P1810: 'string'};
const datatypeOf = property => Object.hasOwn(PROPERTIES, property) ? PROPERTIES[property][0] : Object.hasOwn(BESIDE, property) ? BESIDE[property] : null;

// Whether a snak fits together: the property it stands under, the datatype, the
// type of the value and the value, or none if it says "unknown" or "none". A
// property that is not listed above may have any datatype of Wikidata, and is
// held to that one. A datatype that is not listed cannot be checked, so it does
// not fit. What else a snak has, such as its hash, is not looked at.
function fits(snak, property) {
  if (!plain(snak) || snak.property !== property || typeof snak.datatype !== 'string' || !Object.hasOwn(DATATYPES, snak.datatype) || ![null, snak.datatype].includes(datatypeOf(property))) return false;
  if (['somevalue', 'novalue'].includes(snak.snaktype)) return snak.datavalue === undefined;
  const [type, like] = DATATYPES[snak.datatype];
  return snak.snaktype === 'value' && plain(snak.datavalue) && snak.datavalue.type === type && like(snak.datavalue.value);
}
// Wikibase lists the properties of qualifiers and references once more, in
// order. If the two differ, something is missing.
const ordered = (snaks, order) => order === undefined || Array.isArray(order) && order.length === Object.keys(snaks).length && order.every((property, i) => typeof property === 'string' && Object.hasOwn(snaks, property) && order.indexOf(property) === i);
// Whether all the qualifiers of a statement, or all of a reference, fit
// together, also those that nobody here asks for: if one does not, the rest may
// not be what was said either.
function sound(snaks, order) {
  if (Array.isArray(snaks)) return !snaks.length && ordered({}, order); // how PHP writes none
  return plain(snaks) && ordered(snaks, order) && Object.entries(snaks).every(([property, list]) => /^P[1-9]\d{0,11}$/.test(property) && Array.isArray(list) && list.length > 0 && list.every(snak => fits(snak, property)));
}
// What a snak says about a property that is used, or null if it gives no value
// or one that does not fit it.
const valueIn = (snak, property) => fits(snak, property) && snak.snaktype === 'value' ? PROPERTIES[property][1](snak.datavalue.value) : null;
// Whether a snak can be read, also one that says "unknown" or "none".
const readable = (snak, property) => fits(snak, property) && (snak.snaktype !== 'value' || valueIn(snak, property) !== null);

// Whether anything stated about a property, or all of it, cannot be read, or has
// a qualifier that does not fit together, whatever that one is about.
function broken({claims}, property) {
  if (Array.isArray(claims) && !claims.length) return false; // how PHP writes none
  if (!plain(claims)) return true;
  const given = claims[property];
  return given !== undefined && !(Array.isArray(given) && given.every(one => plain(one) && one.type === 'statement' && RANKS.includes(one.rank) &&
    readable(one.mainsnak, property) && sound(one.qualifiers === undefined ? {} : one.qualifiers, one['qualifiers-order'])));
}
// The statements of an item about one property. If one of them cannot be read,
// none counts, as it might be the one that contradicts the others.
const stated = (item, property) => broken(item, property) || !plain(item.claims) ? [] : listOf(item.claims[property]);
const statements = (item, property) => stated(item, property).filter(one => one.rank !== 'deprecated');
const best = list => { const first = list.filter(one => one.rank === 'preferred'); return first.length ? first : list; };
// A qualifier limits what is said, such as to one part, a time or a doubt. Only
// the country of a release (P291) does not where it is asked for, if it is named.
// No date is weighed here: a start (P580) may as well be yet to come. Every
// statement here comes from stated(), so its qualifiers fit together.
const unlimited = ({qualifiers = {}}, but = []) => Object.entries(qualifiers).every(([property, snaks]) => but.includes(property) && snaks.every(snak => valueIn(snak, property) !== null));
const valueOf = one => valueIn(one.mainsnak, one.mainsnak.property);

// A reference counts only as a whole: one with anything that does not fit
// together, or an origin that cannot be read, is none. It stands for itself, so
// another one of the same statement may still count.
function origin(reference) {
  if (!plain(reference) || !sound(reference.snaks, reference['snaks-order'])) return false;
  const given = ORIGINS.flatMap(property => (reference.snaks[property] || []).map(snak => [snak, property]));
  return given.every(one => readable(...one)) && given.some(one => valueIn(...one) !== null);
}
const sourced = one => listOf(one.references).some(origin);

const valuesOf = list => unique(list.map(valueOf).filter(value => value !== null));
// The statements about a property that are used where a limit rules one out.
const usedOf = (item, property) => best(statements(item, property)).filter(one => unlimited(one) && valueOf(one) !== null);
// Whether those are all there is. A statement that is left out for any reason,
// also a withdrawn one, may name something that nobody here has looked at.
const entire = (item, property, used) => !broken(item, property) && used.length === stated(item, property).length;
// The Gregorian year of a date that is at least as exact as that.
function yearOf(one) {
  const at = valueOf(one);
  return at && at.gregorian && at.precision >= 9 && at.year >= 1000 && at.year <= 9999 ? at.year : null;
}
const yearsOf = list => list.map(yearOf).filter(Boolean);
const label = (item, language) => { const one = plain(item.labels) ? item.labels[language] : null; return plain(one) && one.language === language && typeof one.value === 'string' ? one.value : null; };

// ---------------------------------------------------------------- the title

// Only what has the plain form of a title is said to anyone outside. A playlist
// can put a file, an address or a key in its place, so this lists what may be in
// a title, not what may not: words of letters, whole numbers, single spaces, an
// apostrophe within a word, "&" between spaces, and a comma, "!" or "?" at the
// end of a word. Real titles with anything else are lost: "Face/Off", "Dr. No",
// "Mission: Impossible", "Spider-Man", "WALL·E", "8½", "Se7en".
// This is a rule about form. A folder called "Private Project" or a password of
// plain letters looks like a title to it, and is sent.
const SCRIPTS = ['Latin', 'Greek', 'Cyrillic', 'Armenian', 'Georgian', 'Hebrew', 'Arabic', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Thai', 'Lao', 'Khmer', 'Myanmar', 'Ethiopic',
  'Hangul', 'Han', 'Hiragana', 'Katakana'].map(name => `\\p{Script=${name}}`).join('');
// Letters of these scripts, without the few that look like "|", "!" or a dot.
// The long vowel sign of Japanese belongs to two scripts. Marks go on a letter:
// those of the scripts, common accents, and the vowel signs of Arabic.
const LETTER = `(?![\\u01c0-\\u01c3\\ua78f])(?=\\p{L})[${SCRIPTS}\\u30fc]`, MARK = `(?=\\p{M})[${SCRIPTS}\\u0300-\\u030c\\u0323-\\u0331\\u064b-\\u0655\\u0670]`;
const LETTERS = `(?:${LETTER}(?:${MARK})*)+`, WORD = `${LETTERS}(?:['’]${LETTERS}){0,2}`, NUMBER = '(?:0|[1-9][0-9]{0,3}|[1-9][0-9]{0,2}(?:st|nd|rd|th))';
const TITLE = new RegExp(`^(?:${WORD}|${NUMBER})(?:,|[!?]{1,3})?(?: (?:& )?(?:${WORD}|${NUMBER})(?:,|[!?]{1,3})?)*$`, 'u');
// Of that form, but more like a phone number, an address without its dots, a key
// or the name of a file: many digits, three numbers, small and capital letters
// mixed within a word, a very long one, or a word that only machines use.
const ODD = [/(?:[0-9][^0-9]*){6}/, /(?:[0-9]+[^0-9]+){2}[0-9]/, /(?<!(?<!\p{L})Ma?c)(?<=\p{Ll}\p{M}*)\p{Lu}/u, /\p{Script=Latin}{21}/u,
  /(?<!\p{L})(?:https?|ftps?|rtsps?|rtmps?|www|localhost|mov|mkv|avi|wmv|webm|flv|srt|iso|zip|rar|exe|php|html?|json|env)(?!\p{L})/iu];
// Both as it is sent and in the form that some would read it in, in which "．" is
// a dot, "⁄" is in "½", and the letters of "ｈｔｔｐ" are ordinary ones.
function sayable(title) {
  return !HIDDEN.test(title) && [title.normalize('NFC'), title.normalize('NFKC')].every(form => TITLE.test(form) && !PRIVATE.test(form) && !ODD.some(odd => odd.test(form)));
}

// 'match': surely this very film or series. 'rival': one that cannot be told
// from it, that contradicts itself about it, or that cannot be read well enough
// to say. null: something else, which only a plain statement can prove.
function judge(item, work) {
  const typed = statements(item, 'P31'), all = valuesOf(typed), certain = valuesOf(typed.filter(one => unlimited(one)));
  const mine = work.kind === 'movie' ? FILM : SERIES, foreign = OTHER.concat(work.kind === 'movie' ? SERIES : FILM);
  const given = statements(item, 'P345'), ids = valuesOf(given);
  // An ID that is only that of a part does not make this the title with that ID.
  // Without one, every kind that is stated has to be another, and one of them
  // without a limit.
  if (work.imdbId ? !broken(item, 'P345') && !valuesOf(given.filter(one => unlimited(one))).includes(work.imdbId) : !broken(item, 'P31') && certain.length && typed.every(one => foreign.includes(valueOf(one)))) return null;
  if (['P31', 'P345', 'P577', 'P580'].some(property => broken(item, property))) return 'rival';
  const dated = (work.kind === 'episode' ? statements(item, 'P580') : []).concat(statements(item, 'P577'));
  // Release dates name the country they are for. One that is not known to the
  // year could be any, also an earlier one.
  const near = yearsOf(dated), years = yearsOf(dated.filter(one => unlimited(one, ['P291']))), known = near.length === dated.length, first = Math.min(...near);
  // It is of another year if no date is near and one says so without a limit. A
  // release in one country proves that only if it was before: elsewhere it may
  // have been shown earlier.
  if (!work.imdbId && known && !near.some(year => Math.abs(year - work.year) <= 1) && dated.some(one => unlimited(one) || yearOf(one) < work.year && unlimited(one, ['P291']))) return null;
  const names = LANGUAGES.split('|').map(language => label(item, language)).concat(statements(item, 'P1476').filter(one => unlimited(one)).map(valueOf));
  const agrees = names.some(name => typeof name === 'string' && fold(name) === fold(work.title)) && certain.some(type => mine.includes(type)) && !all.some(type => foreign.includes(type)) && ids.length <= 1 &&
    // Shown at a festival one year and in cinemas the next. A later year is that
    // of another edition. A series counts by its very first year only.
    (!work.year || known && years.includes(work.year) && work.year - first <= (work.kind === 'movie' ? 1 : 0));
  return agrees ? 'match' : 'rival';
}

// ---------------------------------------------------------------- the places

// Letters of one script, so that no name can pass for another one, and nothing
// that a place of filming would give away about the story.
const GRIM = /\b(?:cemeter|graveyard|churchyard|crematori|mausoleum|tomb|morgue|mortuary|execution|mezar|kabristan)/i;
function nameOf(item, language) {
  const name = label(item, language), text = typeof name === 'string' ? name.trim() : '';
  return text && text.length <= 60 && !HIDDEN.test(text) && !PRIVATE.test(text) && !GRIM.test(text) && /^[\p{Script=Latin}\p{M}\p{N} '’.,()&\/–-]+$/u.test(text) && /\p{L}{2}/u.test(text) ? text : null;
}
const namesOf = item => { const en = nameOf(item, 'en') || nameOf(item, 'mul'); return en && {en, tr: nameOf(item, 'tr') || en}; };

// The places that the item gives, each by a plain statement with an origin.
const located = item => usedOf(item, 'P915').filter(sourced);
function placesOf(item) {
  const given = statements(item, 'P915'), wrong = valuesOf(stated(item, 'P915').filter(one => one.rank === 'deprecated'));
  if (given.some(one => one.mainsnak.snaktype === 'novalue')) return []; // says that there is none
  return valuesOf(located(item)).filter(id => !wrong.includes(id)).slice(0, PLACES);
}

// A real place: it has a type, a country without any limit, so not one of the
// past or the future, and coordinates that are all on this planet.
function readPlace(item) {
  const names = namesOf(item), typed = usedOf(item, 'P31'), [types, countries] = [typed, usedOf(item, 'P17')].map(valuesOf);
  const points = statements(item, 'P625'), there = points.some(one => unlimited(one)) && points.every(one => (valueOf(one) || {}).globe === EARTH);
  return names && types.length && countries.length && there ? {id: item.id, names, types, countries, typed: entire(item, 'P31', typed)} : null;
}

// exchange: see transport.js. lookup({work, signal, check, spend}) gives {item,
// places: [{id, names: {en, tr}, clues, broad}], whole}, with item null if the
// title is not certain. whole: all items of that name, all places of the title
// and all their kinds are known, so that a place can be the only one of its
// kind. check() throws once the player may no longer ask, and spend() once the
// calls of this day are used up. Both come before every call.
function createWikidata({exchange, now = Date.now, total = TOTAL}) {
  const cache = new Map();
  let tail = Promise.resolve(), quiet = 0, strikes = 0, recent = [];

  // Wikimedia asks for one request at a time, also with several players.
  async function turn(signal) {
    const before = tail;
    let free, leave;
    tail = new Promise(resolve => { free = resolve; });
    const left = new Promise((_, reject) => { leave = () => reject(new ProviderError('canceled')); signal.addEventListener('abort', leave); });
    try { await Promise.race([before, left]); } catch (error) { before.then(free); throw error; } finally { signal.removeEventListener('abort', leave); }
    return free;
  }

  // Nothing is ever asked again by itself. After a refusal, or three failures
  // in a row, nobody asks for a while, each time twice as long.
  function trouble(error) {
    strikes++;
    const refused = error.code === 'limit' || error.code === 'auth' || error.retry, times = refused ? strikes - 1 : strikes - 3;
    if (times >= 0) quiet = Math.max(quiet, now() + Math.max(Math.min(QUIET * 2 ** Math.min(times, 10), QUIET_MAX), Math.min((error.retry || 0) * 1000, DAY)));
    return error.code === 'auth' ? new ProviderError('response') : error;
  }

  async function call(parameters, {signal, check, spend}) {
    const free = await turn(signal), allowed = () => { check(); if (signal.aborted) throw new ProviderError('canceled'); };
    try {
      allowed();
      recent = recent.filter(at => now() - at < 60000);
      if (now() < quiet || recent.length >= MINUTE) throw new ProviderError('limit');
      spend();
      recent.push(now());
      let reply;
      try {
        reply = await exchange({host: HOST, path: '/w/api.php?' + new URLSearchParams({...parameters, format: 'json'}), headers: {'User-Agent': AGENT}, signal, timeout: CALL, maxBytes: BYTES});
        if (!plain(reply)) throw new ProviderError('response');
        if (reply.error) throw new ProviderError(['ratelimited', 'maxlag'].includes(reply.error.code) ? 'limit' : 'response');
      } catch (error) { throw error.code === 'canceled' ? error : trouble(error); }
      strikes = 0;
      allowed();
      return reply;
    } finally { free(); }
  }

  // The items with these numbers that exist, under their own number.
  async function items(ids, props, asking) {
    const out = new Map();
    for (let at = 0; at < ids.length; at += BATCH) {
      const reply = await call({action: 'wbgetentities', ids: ids.slice(at, at + BATCH).join('|'), props, languages: LANGUAGES}, asking);
      if (!plain(reply.entities)) throw new ProviderError('response');
      ids.slice(at, at + BATCH).forEach(id => { const item = Object.hasOwn(reply.entities, id) ? reply.entities[id] : null; if (plain(item) && item.type === 'item' && item.id === id && !('missing' in item)) out.set(id, item); });
    }
    return out;
  }

  // The item, or null, and whether every item of that name was looked at.
  async function identify(work, asking) {
    const reply = await call({action: 'wbsearchentities', search: work.title, language: 'en', type: 'item', limit: String(FOUND), props: ''}, asking);
    if (!Array.isArray(reply.search)) throw new ProviderError('response');
    const listed = reply.search.slice(0, FOUND), usable = listed.filter(one => plain(one) && isItem(one.id) && plain(one.match) && typeof one.match.text === 'string');
    const ids = unique(usable.filter(one => fold(one.match.text) === fold(work.title)).map(one => one.id));
    // Every one of that name has to be known, to be sure of one: none may be
    // left to list, unreadable, or missing among the items. Without an ID there
    // is no answer otherwise. With one, its places are those of the title only.
    const listing = ids.length <= CANDIDATES && !('search-continue' in reply) && usable.length === reply.search.length, none = {item: null, all: false};
    if (!work.imdbId && !listing) return none;
    const read = await items(ids.slice(0, CANDIDATES), 'labels|claims', asking), all = listing && read.size === ids.length;
    if (!work.imdbId && !all) return none;
    const found = [...read.values()].map(item => [item, judge(item, work)]).filter(one => one[1]);
    return found.length === 1 && found[0][1] === 'match' ? {item: found[0][0], all} : none;
  }

  async function find(work, asking) {
    const {item, all} = await identify(work, asking);
    if (!item) return {item: null, places: [], whole: false};
    const ids = placesOf(item), read = [...(await items(ids, 'labels|claims', asking)).values()].map(readPlace).filter(Boolean);
    const countries = await items(unique(read.flatMap(place => place.countries.length === 1 && place.countries[0] !== place.id ? place.countries : [])).slice(0, PLACES), 'labels', asking);
    // "Suspension bridge" is a subclass of bridge.
    const types = unique(read.flatMap(place => place.types)).filter(type => !Object.hasOwn(TYPES, type)), kinds = await items(types.slice(0, MOST_TYPES), 'claims', asking), clue = type => Object.hasOwn(TYPES, type) ? [TYPES[type]] : [];
    const above = type => kinds.has(type) ? usedOf(kinds.get(type), 'P279') : [], cluesOf = type => clue(type).concat(valuesOf(above(type)).flatMap(clue));
    // Nothing may be left out on the way here: no item of that name, no
    // statement, no place beyond the limit, no record that is missing or not
    // used, and no class of which nobody here knows where it leads. One known
    // class above a kind does not make up for another. Told from what was read
    // anyway: no class is ever asked for because of this.
    const settled = type => Object.hasOwn(TYPES, type) || APART.includes(type), known = type => settled(type) || above(type).length > 0 && entire(kinds.get(type), 'P279', above(type)) && valuesOf(above(type)).every(settled);
    const given = located(item), whole = all && entire(item, 'P915', given) && ids.length === valuesOf(given).length && read.length === ids.length && read.every(place => place.typed) && types.every(known);
    return {item: item.id, whole, places: read.map(({id, names, types, countries: listed}) => {
      const first = listed.length === 1 ? listed[0] : null;
      const country = first !== id && countries.has(first) ? namesOf(countries.get(first)) : null, full = language => country && names[language].length + country[language].length + 2 <= LIMITS.value ? names[language] + ', ' + country[language] : names[language];
      return {id, names: {en: full('en'), tr: full('tr')}, clues: unique(types.flatMap(cluesOf)), broad: id === first || types.some(type => COUNTRY.includes(type))};
    })};
  }

  return {
    // Whether it can reach the web. Only a stand-in says that it cannot.
    live: exchange.live !== false,
    async lookup({work, signal, check, spend}) {
      check();
      if (signal.aborted) throw new ProviderError('canceled');
      if (!sayable(work.title) || !work.year && !work.imdbId) throw new ProviderError('identity');
      const key = JSON.stringify([work.kind, work.title, work.year, work.imdbId]), known = cache.get(key), age = known ? now() - known.at : -1;
      if (age >= 0 && age < (known.found.item ? DAY : NOTHING_FOR)) return known.found;
      cache.delete(key);
      const halt = new AbortController(), stop = () => halt.abort();
      let late = false;
      const timer = setTimeout(() => { late = true; stop(); }, total);
      signal.addEventListener('abort', stop);
      try {
        const found = await find(work, {signal: halt.signal, check, spend});
        cache.set(key, {at: now(), found});
        if (cache.size > CACHED) cache.delete(cache.keys().next().value);
        return found;
      } catch (error) { throw late && !signal.aborted && error.code === 'canceled' ? new ProviderError('timeout') : error; }
      finally { clearTimeout(timer); signal.removeEventListener('abort', stop); }
    }
  };
}

// The places as cards. The only place of a kind that the picture was found to
// show may have to do with the scene. No statement says so, and the card does
// not either. With two bridges, or if there may be another one that is not known
// here, nothing tells which, so none is put forward. This goes by all places,
// before any limit on what is shown, and never by their order.
function cardsOf({item, places, whole}, seen, language) {
  const only = id => { const fit = places.filter(place => place.clues.some(clue => clue === id || ALSO[clue] === id)); return whole === true && fit.length === 1 && fit[0].clues.includes(id) ? fit[0] : null; };
  const cards = places.map(place => {
    const clue = seen.find(id => only(id) === place) || null;
    return {order: clue ? seen.indexOf(clue) : place.broad ? 99 : 98, card: {kind: 'location', template: 'filmed_at', values: {place: place.names[language]}, match: clue ? 'related' : 'title', clue, from: null, to: null,
      origin: 'wikidata', source: {title: 'Wikidata', url: PAGE + item + '#P915', place: PAGE + place.id}}};
  });
  return cards.sort((a, b) => a.order - b.order).map(one => one.card);
}

module.exports = {createWikidata, cardsOf, judge, placesOf, sayable, AGENT, TYPES};
