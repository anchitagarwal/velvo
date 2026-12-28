'use strict';
// Filming locations from Wikidata: what is asked, what counts, and what the TV
// makes of it. Every answer here is made up. Nothing reaches the network.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { loadApp } = require('./fake-dom.cjs');
const { fakeRequest, brave, claude, PAGES, facts, work, JPEG } = require('./scene-facts-fixture.cjs');
const { wikidata, item, place, film, all, snak: made, cite, DATATYPE, WORK, AT, LAND, FILM, SERIES, BRIDGE, LIGHTHOUSE, CASTLE, CITY } = require('./scene-wikidata-fixture.cjs');
const { NAME, ADDRESS, CA, LEAF, loopback } = require('./scene-facts-tls.cjs');
const { create } = require('../service/scene-facts.js');
const root = '../companion/scene-facts/';
const { parseRequest, ContractError } = require(root + 'contract.js');
const { createTransport } = require(root + 'transport.js');
const { SEARCH, ANALYSIS } = require(root + 'providers.js');
const { createWikidata, sayable, AGENT } = require(root + 'wikidata.js');
const { createService } = require(root + 'service.js');
const { createServer, createPairing } = require(root + 'server.js');
const { readNote } = require(root + 'notes.js');
const { assemble } = require(root + 'cli.js');
const { programIn } = require(root + 'vision.js');
const config = require(root + 'config.js');

const INSTANCE = '0a1b2c3d', ID = INSTANCE + ':wikidata:vision', wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async check => { for (let i = 0; i < 400 && !check(); i++) await wait(5); assert.ok(check()); };
const code = async promise => { try { await promise; return 'ok'; } catch (error) { return error.code || error.message; } };
const signal = () => new AbortController().signal;
const allow = (over = {}) => ({ disclosure: ID, research: true, frame: true, dialogue: false, wikidata: true, ...over });
const series = { kind: 'episode', title: 'Night Quay', imdbId: null, season: 1, episode: 2 };

// The service on a made-up Wikidata. look: what this Mac sees in the picture.
function mac(items, { look = () => ['bridge'], change, vision = true, ...over } = {}) {
  const world = wikidata(items, change), net = fakeRequest(world.answer), clock = { now: 1e12 }, now = () => clock.now, looks = [];
  const service = createService({ instance: INSTANCE, wikidata: createWikidata({ exchange: createTransport(net.request), now, ...(over.total ? { total: over.total } : {}) }),
    vision: vision ? { look: async options => { looks.push(options); return look(options); } } : null, now, ...over });
  const consent = allow({ disclosure: service.disclosure.id, ...(vision ? {} : { frame: false }) });
  const ask = (given = {}, body = {}, on = signal(), check) => service.facts(parseRequest(facts({ consent, ...(consent.frame ? { frame: JPEG } : {}), work: work(given), ...body })), on, check);
  const shown = async (given, body) => { const answer = await ask(given, body); assert.equal(answer.research, 'done'); return answer.cards.map(card => card.values.place + ' ' + card.match); };
  return { service, asked: world.asked, net, clock, looks, ask, shown };
}
const TOWN = 'Aveiro, Portugal title', LAMP = 'Barra Point Light, Portugal title', SPAN = 'Verrin Bridge, Portugal title';

// ------------------------------------------------------- what is looked up

test('from no notes at all, two moments of a film bring different places forward, and neither is called this scene', async () => {
  let seen = ['bridge'];
  const m = mac([film()], { look: () => seen }), first = await m.ask();
  assert.deepEqual(first.cards.map(card => [card.values.place, card.match, card.clue]), [['Verrin Bridge, Portugal', 'related', 'bridge'], ['Aveiro, Portugal', 'title', null], ['Barra Point Light, Portugal', 'title', null]]);
  assert.deepEqual([first.research, first.vision, first.clues, first.disclosure], ['done', 'done', [{ id: 'bridge', from: 'vision' }], { id: ID, search: null, analysis: 'Apple Vision', web: 'Wikidata' }]);
  assert.deepEqual(first.cards[0].source, { title: 'Wikidata', url: 'https://www.wikidata.org/wiki/' + WORK + '#P915', place: 'https://www.wikidata.org/wiki/' + AT.bridge });
  assert.ok(first.cards.every(card => card.from === null && card.to === null && card.origin === 'wikidata' && card.template === 'filmed_at'));
  const calls = m.asked.length;
  seen = ['lighthouse'];
  const second = await m.ask({}, { scene: { time: 5000, duration: 7200 }, language: 'tr' });
  assert.deepEqual(second.cards.map(card => card.values.place + ' ' + card.match), ['Barra Burnu Feneri, Portekiz related', 'Aveiro, Portekiz title', 'Verrin Köprüsü, Portekiz title']);
  assert.equal(m.asked.length, calls, 'the second moment asks nobody anything');
});

test('only the title goes out, and the requests are the same whatever is paused', async () => {
  const runs = [];
  for (const [seen, body, given] of [[['bridge'], {}, {}], [['lighthouse'], { scene: { time: 4321, duration: 6789 }, language: 'tr' }, { cut: 'extended', altTitles: ['Cam Liman'] }], [[], { frame: undefined, consent: allow({ frame: false }) }, {}]]) {
    const m = mac([film()], { look: () => seen });
    await m.ask(given, body);
    runs.push(m.net.calls.map(call => call.path));
    m.net.calls.forEach(call => {
      assert.deepEqual([call.headers['User-Agent'], call.body, Object.keys(call.headers).sort()], [AGENT, null, ['Accept', 'Accept-Encoding', 'User-Agent']]);
      assert.doesNotMatch(call.path + JSON.stringify(call.headers), /2031|tt9900001|600|7200|4321|extended|Cam|vision|bridge|lighthouse|jpeg|0a1b2c3d/i);
    });
  }
  assert.deepEqual([runs[1], runs[2]], [runs[0], runs[0]]);
  assert.match(AGENT, /^VelvoSceneFacts\/1\.0 \(https:\/\/\S+\)$/);
  assert.deepEqual(runs[0].map(path => /action=(\w+)/.exec(path)[1]), ['wbsearchentities', 'wbgetentities', 'wbgetentities', 'wbgetentities', 'wbgetentities']);
  assert.equal(runs[0].filter(path => /Glass/.test(path)).length, 1);
  const episode = mac([film({ P31: SERIES, P577: undefined, P580: 2031, P345: 'tt9900002' }, WORK, 'Night Quay')]);
  assert.equal((await episode.ask(series)).cards.length, 3);
  assert.doesNotMatch(episode.net.calls.map(call => call.path).join(), /season|episode|S0?1/i);
});

// Made-up names of files, folders, addresses and keys, and real titles in a form
// that these have too.
const UNSAID = [
  '.env', '.private-project', 'Clip.7z', 'Clip.001', 'private-project', 'private_project', 'Clip.part1.rar', 'archive.tar.gz', 'Clip.', '..', '~', '~backup', 'Clip 7z', 'Clip 001', 'Clip mkv', 'env', 'zip', 'Clip (1)', 'Clip [x]', 'Clip - Copy', 'Clip – Copy', 'Clip—Copy', 'Clip‐Copy', 'Clip‑Copy', 'Clip−Copy',
  'Glass "Harbor"', 'Film 1234567', 'a=b', 'a&b', 'clip?x', 'clip,x', 'a+b', 'a;b', 'a#b', '100%', 'user@host', '<b>Glass</b>', 'Glass|Harbor', 'glass.mp4', 'Glass $Harbor', 'Glass  Harbor', 'Glass\u00a0Harbor', 'Glass\u3000Harbor', 'Glass\tHarbor', ' Glass', '& Glass', 'Glass &', "'Glass", '!', '…',
  '/Users/example/Movies/Clip', 'Users/example', 'Movies/Clip', 'a/b/c/d/123', '/Clip', 'Clip/', '//host/share', 'C:/Clip', 'C:Clip', '../Clip', 'host.example', 'host.example:8888', 'localhost', 'localhost:8080', 'my-box:80', '1234:8080', 'fe80::1', '10.0.0.1', '10 0 0 1', '555 123 456', '0555 1234',
  'https//test.invalid/abc', 'https test', 'http:', 'rtsp/live', 'file:/x', 'ftp//x', 'Glass.Harbor.2031', 'clip.final', 'a8f3b2c1d', 'dQwWgXcQ', 'PrivateCut', 'x264', 'abcdefghijklmnopqrstuvwx',
  // Slashes, dots, colons, bars and hyphens in other forms, and letters like them.
  ...['／', '⁄', '∕', '⧸', '╱', '⟋', '\\', '＼', '﹨', '\u0337', '\u0338', ' \u20eb', ' \u20e5', '⅟', ' ℅ ', '．', '。', '｡', '․', '‥', '·', '・', '\ua78f', '\ua4f8', '：', '﹕', '∶', 'ː', '꞉', 'ǀ', '｜', 'ǃ', '－', '﹣', '＿', '＠', '？', '\u00ad', '\u200d', '\u202e'].map(sign => 'Archive' + sign + 'Clip'), '℀', 'ｈｔｔｐｓ test', 'ｈｔｔｐｓ//x', 'Clip ７z', 'Clip ７', '𝐡𝐭𝐭𝐩 x', '⒈Clip', 'Ⅳ',
  // The price: real titles that nobody can tell from these by their form.
  'Face/Off', 'Love / Hate', '9/11', 'V/H/S', 'Dr. No', 'E.T.', 'S.W.A.T.', 'Mr. & Mrs. Smith', '3:10 to Yuma', '2001: A Space Odyssey', 'Mission: Impossible', 'Yüzüklerin Efendisi: İki Kule', 'Wait...', 'Spider-Man', 'WALL·E', 'M*A*S*H', '8½', 'Se7en', 'eXistenZ', '10,000 BC', '¿Quién?'
];

test('only what has the plain form of a title is said to anyone', async () => {
  for (const good of ['Glass Harbor', '1917', '21', 'Home Alone 2', '2 Fast 2 Furious', '12th Fail', 'The 400 Blows', 'Mamma Mia!', 'Dude, Where’s My Car?', "Schindler's List", 'Rock’n’Roll', 'Leben & Tod', 'McDonald', 'GLASS HARBOR', 'Users',
    'Schloß & Riegel', 'Amélie', 'Ame\u0301lie', 'Ağır Roman', 'İki Kule', 'i\u0307ki kule', 'Işıklar Sönünce', 'Ørsted', 'Tiếng Việt', 'Левиафан', 'Ζορμπάς', 'الرسالة', 'עץ לימון', 'नमस्ते लंदन', 'ওপার', 'தளபதி', 'น้ำตา', '기생충', '千と千尋の神隠し', 'ハウルの動く城', '霸王别姬']) assert.ok(sayable(good), good);
  for (const bad of UNSAID) assert.ok(!sayable(bad), JSON.stringify(bad));
  // No more than its form is looked at: these are sent.
  for (const plain of ['Private Project', 'Archive Clip', 'correct horse battery', '1234']) assert.ok(sayable(plain), plain);
  const from = Date.now();
  for (const long of ['a'.repeat(5000) + '.', 'a '.repeat(2500) + '.', "a'".repeat(2500), '1 '.repeat(2500) + '.', 'e\u0301'.repeat(2500) + '/']) assert.ok(!sayable(long));
  assert.ok(Date.now() - from < 1000);
});

test('a title of another form reaches nobody, from the request of the player to the network', async () => {
  const m = mac([film(), ...UNSAID.map((name, i) => film({}, 'Q9901' + (10000 + i), name))]);
  let refused = 0;
  for (const title of UNSAID) for (const given of [{ title }, { ...series, title, imdbId: 'tt9900001' }, { title, imdbId: null }]) {
    let answer;
    try { answer = await m.ask(given); } catch (error) { assert.ok(error instanceof ContractError, title); refused++; continue; } // not even read
    // The request itself may trim a title. What is left has to be one.
    if (sayable(title.trim())) { assert.notEqual(title, title.trim()); continue; }
    assert.deepEqual([answer.research, answer.cards], ['identity', []], title);
  }
  assert.ok(refused > 0 && refused < UNSAID.length * 2);
  assert.ok(m.asked.every(call => call.action !== 'wbsearchentities' || call.search === 'Glass'), 'only the one that was trimmed');
  const none = mac([film()]);
  for (const title of ['.env', '.private-project', 'Clip.7z', 'Clip.001', 'Face/Off']) assert.equal((await none.ask({ title })).research, 'identity', title);
  // Other titles of the same work are not said either.
  assert.equal((await none.ask({ title: 'Clip.7z', altTitles: ['Glass Harbor'] })).research, 'identity');
  assert.equal((await none.ask({ year: null, imdbId: null })).research, 'identity');
  assert.deepEqual([none.asked.length, none.net.calls.length], [0, 0]);
  const localized = mac([film({}, WORK, { en: 'Glass Harbor', tr: 'Ağır Işık' })].map(one => ({ ...one, aliases: ['Ağır Işık'] })));
  assert.equal((await localized.ask({ title: 'Ağır Işık' })).cards.length, 3);
  assert.equal(localized.asked[0].search, 'Ağır Işık');
});

// ------------------------------------------------------- which title it is

test('exactly one film with this name, kind, year and ID counts, and anything unclear gives nothing', async () => {
  const none = [], places = [SPAN.replace('title', 'related'), TOWN, LAMP], other = 'Q990000101', plain = { imdbId: null };
  const cases = [
    ['the film', [film()], {}, places], ['without an ID', [film()], plain, places], ['with an ID and no year', [film()], { year: null }, places], ['other signs and case', [film({}, WORK, 'GLASS HARBOR!')], {}, places],
    ['a title in its own statement', [film({ P1476: 'Glass Harbor' }, WORK, 'Glass Harbour')].map(one => ({ ...one, aliases: ['Glass Harbor'] })), {}, places],
    ['only another name', [{ ...film({}, WORK, 'Harbor of Glass'), aliases: ['Glass Harbor'] }], {}, none], ['nothing found', [], {}, none], ['a longer title', [film({}, WORK, 'Glass Harbor 2')], {}, none],
    ['another ID', [film({ P345: 'tt9900009' })], {}, none], ['no ID there', [film({ P345: undefined })], {}, none], ['two IDs', [film({ P345: all('tt9900001', 'tt9900009') })], {}, none], ['two IDs, none given', [film({ P345: all('tt9900001', 'tt9900009') })], plain, none],
    ['the ID with another year', [film({ P577: 2019 })], {}, none], ['no date', [film({ P577: undefined })], plain, none], ['a remake', [film({ P577: 2019, P345: 'tt9900009' }, other), film()], plain, places],
    ['a remake a year later', [film({ P577: 2032, P345: 'tt9900009' }, other), film()], plain, none], ['the same with the ID', [film({ P577: 2032, P345: 'tt9900009' }, other), film()], {}, places],
    ['a namesake of that year', [film({ P345: 'tt9900009' }, other), film()], plain, none], ['a namesake without a date', [film({ P577: undefined, P345: 'tt9900009' }, other), film()], plain, none],
    ['a namesake by another name', [{ ...film({ P345: 'tt9900009' }, other, 'Glass Harbor (tentative)'), labels: { en: { language: 'en', value: 'Quiet Bay' } }, aliases: ['Glass Harbor'] }, film()], plain, none],
    ['two items with one ID', [film({}, other), film()], {}, none], ['a series of that name', [film({ P31: SERIES }, other), film()], plain, places], ['only a series', [film({ P31: SERIES })], {}, none],
    ['film and series at once', [film({ P31: all(FILM, SERIES) })], {}, none], ['a film series', [film({ P31: all(FILM, 'Q24856') })], {}, none], ['no kind', [film({ P31: undefined })], {}, none], ['a kind for a part only', [film({ P31: [FILM, { qualifiers: { P518: 'Q1' } }] })], {}, none],
    ['a withdrawn kind', [film({ P31: [FILM, { rank: 'deprecated' }] })], {}, none], ['a withdrawn date', [film({ P577: [2031, { rank: 'deprecated' }] })], {}, none], ['a date for a country', [film({ P577: [2031, { qualifiers: { P291: LAND } }] })], {}, places],
    ['a date for a part', [film({ P577: [2031, { qualifiers: { P518: 'Q1' } }] })], {}, none], ['a festival the year before', [film({ P577: all(2030, 2031) })], {}, places], ['a new edition years later', [film({ P577: all(1990, 2031) })], plain, none],
    ['an unknown date', [film({ P577: [0, { snaktype: 'somevalue' }] })], {}, none]
  ];
  for (const [name, items, given, expected] of cases) assert.deepEqual(await mac(items).shown(given), expected, name);
});

test('without an ID only a plain statement of another kind or year rules a namesake out', async () => {
  const plain = { imdbId: null }, part = { qualifiers: { P518: 'Q1' } }, ALBUM = 'Q482994', ANIMATION = 'Q11425', BOOK = 'Q7725634';
  const beside = async (over, given = plain) => (await mac([film({ P345: undefined, P577: undefined, ...over }, 'Q990000101'), film()]).shown(given)).length;
  const edited = async (property, over, edit) => (await mac([changed(film({ P345: undefined, ...over }, 'Q990000101'), property, edit), film()]).shown(plain)).length;
  for (const [name, over] of Object.entries({ 'an album': { P31: ALBUM }, 'an album of that year': { P31: ALBUM, P577: 2031 }, 'a series': { P31: SERIES }, 'a page of names': { P31: 'Q4167410' }, 'two other kinds': { P31: all(ALBUM, BOOK) }, 'another kind, and one for a part': { P31: all(ALBUM, [BOOK, part]) },
    'a withdrawn film': { P31: all([FILM, { rank: 'deprecated' }], ALBUM) }, 'an old film': { P577: 2010 }, 'a later one': { P577: 2050 }, 'an old animation': { P31: ANIMATION, P577: 2010 }, 'an old film, by one country': { P577: [2010, { qualifiers: { P291: LAND } }] }, 'an old one, also for a part': { P577: all(2010, [2011, part]) }, 'old, of a kind for a part': { P31: [ALBUM, part], P577: 2010 }
  })) assert.equal(await beside(over), 3, name);
  for (const [name, over] of Object.entries({ 'a kind for a part': { P31: [ALBUM, part] }, 'a doubtful kind': { P31: [ALBUM, { qualifiers: { P5102: 'Q1' } }] }, 'a kind for a country': { P31: [ALBUM, { qualifiers: { P291: LAND } }] }, 'a withdrawn kind': { P31: [ALBUM, { rank: 'deprecated' }] }, 'an unknown kind': { P31: [ALBUM, { snaktype: 'somevalue' }] }, 'and an unknown kind': { P31: all(ALBUM, [ALBUM, { snaktype: 'somevalue' }]) },
    'an album and a film': { P31: all(ALBUM, FILM) }, 'an album and in part a film': { P31: all(ALBUM, [FILM, part]) }, 'an animation': { P31: ANIMATION }, 'an animation of that year': { P31: ANIMATION, P577: 2031 }, 'an animation a year before': { P31: ANIMATION, P577: 2030 }, 'an album and an animation': { P31: all(ALBUM, ANIMATION) }, 'an animated film': { P31: 'Q202866' }, 'a kind nobody here knows': { P31: 'Q990000999' },
    'an old date for a part': { P577: [2010, part] }, 'an old doubtful date': { P577: [2010, { qualifiers: { P5102: 'Q1' } }] }, 'an old date for a country and a part': { P577: [2010, { qualifiers: { P291: LAND, P518: 'Q1' } }] }, 'a withdrawn old date': { P577: [2010, { rank: 'deprecated' }] }, 'an old date and one of that year for a part': { P577: all(2010, [2031, part]) },
    'an old date and an unknown one': { P577: all(2010, [0, { snaktype: 'somevalue' }]) }, 'a late release in one country': { P577: [2035, { qualifiers: { P291: LAND } }] } })) {
    assert.equal(await beside(over), 0, name);
    assert.equal(await beside({ ...over, P345: 'tt9900009' }, {}), 3, name + ', but another ID');
  }
  // Limits that cannot be read may be any.
  for (const qualifiers of [null, 'x', 5, ['P518'], { P518: null }, { P291: null }, { P291: [] }]) {
    assert.equal(await edited('P31', { P31: ALBUM }, ([one]) => [{ ...one, qualifiers }]), 0, JSON.stringify(qualifiers));
    assert.equal(await edited('P577', { P577: 2010 }, ([one]) => [{ ...one, qualifiers }]), 0, JSON.stringify(qualifiers));
  }
  assert.equal(await edited('P577', { P577: 2010 }, list => [...list, null]), 0);
  assert.equal(await edited('P577', { P577: 2010 }, () => 'x'), 0);
  // The film itself, if it is a second thing as well.
  assert.deepEqual(await mac([film({ P31: all(FILM, ALBUM) })]).shown(), []);
  assert.equal((await mac([film({ P31: all(FILM, ANIMATION) })]).shown()).length, 3);
  // The same for a series.
  const night = (over, id) => film({ P31: SERIES, P577: undefined, P580: 2031, P345: undefined, ...over }, id, 'Night Quay'), nights = async over => (await mac([night(over, 'Q990000101'), night()]).shown(series)).length;
  for (const over of [{ P31: FILM }, { P31: ALBUM }, { P580: 2010 }, { P31: ANIMATION, P580: 2010 }]) assert.equal(await nights(over), 3, JSON.stringify(over));
  for (const over of [{ P31: [FILM, part] }, { P31: ANIMATION }, { P31: 'Q581714', P580: undefined }, { P580: [2010, part] }]) assert.equal(await nights(over), 0, JSON.stringify(over));
});

test('a qualifier that is allowed counts only with values that can be read', async () => {
  const entity = (id = LAND, over) => ({ type: 'wikibase-entityid', value: { 'entity-type': 'item', id, ...over } }), snak = (property, datavalue, over) => ({ snaktype: 'value', property, datavalue, datatype: DATATYPE[property], ...over });
  const time = { type: 'time', value: { time: '+1990-05-01T00:00:00Z', timezone: 0, before: 0, after: 0, precision: 11, calendarmodel: 'http://www.wikidata.org/entity/Q1985727' } };
  // The only date, with the country it is for.
  const released = snaks => mac([changed(film(), 'P577', ([one]) => [{ ...one, qualifiers: { P291: snaks } }])]).shown({ imdbId: null });
  for (const snaks of [[snak('P291', entity())], [snak('P291', entity()), snak('P291', entity('Q5', { 'numeric-id': 5 }))]]) assert.equal((await released(snaks)).length, 3, JSON.stringify(snaks));
  const shapes = property => [null, 'x', 5, {}, [], [null], [[]], [{}], [{ snaktype: 'value', property, datatype: 'wikibase-item' }], [{ snaktype: 'somevalue', property, datatype: 'wikibase-item' }], [{ snaktype: 'novalue', property, datatype: 'wikibase-item' }], [snak(property, null)], [snak(property, { type: 'string', value: 'x' })]];
  for (const snaks of [...shapes('P291'), snak('P291', entity()), [snak('P518', entity())], [snak(undefined, entity())], [snak('P291', entity(), { snaktype: 'somevalue' })], [snak('P291', entity('P5'))], [snak('P291', entity('Q0'))], [snak('P291', entity(['Q5']))], [snak('P291', entity('Q5', { 'numeric-id': 6 }))], [snak('P291', entity('Q5', { 'entity-type': 'property' }))],
    [snak('P291', { ...entity(), type: 'string' })], [snak('P291', time)], [snak('P291', entity()), null]]) assert.deepEqual(await released(snaks), [], 'P291 ' + JSON.stringify(snaks));
});

test('a cross-border place stays unqualified when another place fetches one of its countries', async () => {
  const border = place('Q990000310', 'Border Crossing', CITY, { P17: all(LAND, 'Q990000777') });
  const shown = (...ids) => mac([film({ P915: all(border.id, ...ids) }), border]).shown();
  assert.deepEqual(await shown(), ['Border Crossing title']);
  assert.deepEqual(await shown(AT.town), ['Border Crossing title', TOWN]);
});

test('a place needs a country that is stated without any limit, also not since when', async () => {
  const shown = P17 => mac([film({ P915: 'Q990000310' }), place('Q990000310', 'Porto', CITY, { P17 })]).shown(), since = (year, over) => [LAND, { qualifiers: { P580: year }, ...over }];
  for (const P17 of [LAND, all(LAND, ['Q990000777', { qualifiers: { P582: 1990 } }]), all(LAND, since(2999)), all(LAND, [LAND, { rank: 'deprecated' }]), [LAND, { rank: 'preferred' }]]) assert.deepEqual(await shown(P17), ['Porto, Portugal title'], JSON.stringify(P17));
  for (const P17 of [since(2999), since(1990), since(1990, { rank: 'preferred' }), all(LAND, since(2999, { rank: 'preferred' })), [LAND, { qualifiers: { P582: 1990 } }], [LAND, { qualifiers: { P580: 1990, P582: 2999 } }], [LAND, { qualifiers: { P291: LAND } }], [LAND, { qualifiers: { P5102: 'Q1' } }], [LAND, { snaktype: 'somevalue' }], [LAND, { snaktype: 'novalue' }], undefined])
    assert.deepEqual(await shown(P17), [], JSON.stringify(P17));
});

// What the statements of an item look like if a snak is at odds with itself.
const WRONG = {
  'the datatype of another property': (one, property) => ({ ...one, datatype: ['url', 'wikibase-item'].find(name => name !== DATATYPE[property]) }), 'the type of the value as the datatype': one => ({ ...one, datatype: one.datavalue.type !== one.datatype ? one.datavalue.type : one.datatype === 'string' ? 'time' : 'string' }),
  'no datatype': ({ datatype, ...one }) => one, 'a datatype that is no name': one => ({ ...one, datatype: [one.datatype] }), 'an empty datatype': one => ({ ...one, datatype: null }),
  'another type of value': one => ({ ...one, datavalue: { ...one.datavalue, type: one.datavalue.type === 'string' ? 'time' : 'string' } }), 'no type of value': one => ({ ...one, datavalue: { value: one.datavalue.value } }),
  'no value': ({ datavalue, ...one }) => one, 'an empty value': one => ({ ...one, datavalue: { ...one.datavalue, value: null } }), 'unknown, but with a value': one => ({ ...one, snaktype: 'somevalue' }), 'none, but with a value': one => ({ ...one, snaktype: 'novalue' }), 'no kind of snak': ({ snaktype, ...one }) => one,
  'another property': one => ({ ...one, property: 'P999' })
};
const main = wrong => list => list.map(one => ({ ...one, mainsnak: wrong(one.mainsnak, one.mainsnak.property) }));
const qualifier = (property, wrong) => list => list.map(one => ({ ...one, qualifiers: { ...one.qualifiers, [property]: one.qualifiers[property].map(snak => wrong(snak, property)) } }));
const cited = wrong => list => list.map(one => ({ ...one, references: one.references.map(given => ({ ...given, snaks: Object.fromEntries(Object.entries(given.snaks).map(([property, snaks]) => [property, snaks.map(snak => wrong(snak, property))])) })) }));

test('a snak whose datatype and value do not fit its property is no evidence, wherever it stands', async () => {
  const plain = { imdbId: null }, other = 'Q990000101', spot = 'Q990000310', porto = over => place(spot, 'Porto', CITY, over), at = (one, given) => mac([film({ P915: spot }), one]).shown(given);
  assert.deepEqual(await at(porto()), ['Porto, Portugal title']);
  for (const [name, wrong] of Object.entries(WRONG)) {
    // The film itself.
    for (const property of ['P31', 'P345', 'P577', 'P915']) assert.deepEqual(await mac([changed(film(), property, main(wrong))]).shown(), [], property + ' ' + name);
    assert.deepEqual(await mac([changed(film({ P1476: 'Glass Harbor' }, WORK, 'Glass Harbour'), 'P1476', main(wrong))].map(one => ({ ...one, aliases: ['Glass Harbor'] }))).shown(), [], 'P1476 ' + name);
    for (const property of ['P580', 'P577']) assert.deepEqual(await mac([changed(film({ P31: SERIES, P577: undefined, [property]: 2031, P345: 'tt9900002' }, WORK, 'Night Quay'), property, main(wrong))]).shown(series), [], 'series ' + property + ' ' + name);
    // With the ID and no year known, a date that cannot be read is still one.
    assert.deepEqual(await mac([changed(film(), 'P577', main(wrong))]).shown({ year: null }), [], 'P577, no year ' + name);
    // A namesake is not ruled out by such a statement.
    for (const [property, over] of [['P31', { P31: 'Q482994' }], ['P577', { P577: 2010 }]]) {
      const namesake = film({ P345: undefined, ...over }, other);
      assert.equal((await mac([namesake, film()]).shown(plain)).length, 3);
      assert.deepEqual(await mac([changed(namesake, property, main(wrong)), film()]).shown(plain), [], 'namesake ' + property + ' ' + name);
    }
    const abroad = film({ P345: undefined, P577: [2010, { qualifiers: { P291: LAND } }] }, other);
    assert.equal((await mac([abroad, film()]).shown(plain)).length, 3);
    assert.deepEqual(await mac([changed(abroad, 'P577', qualifier('P291', wrong)), film()]).shown(plain), [], 'namesake P291 ' + name);
    assert.deepEqual(await mac([changed(film({ P577: [2031, { qualifiers: { P291: LAND } }] }), 'P577', qualifier('P291', wrong))]).shown(), [], 'P291 ' + name);
    // References, for each of the four that say where something is from.
    for (const [property, type, value] of [['P854', 'string', 'https://example.org/x'], ['P4656', 'string', 'https://example.org/x'], ['P248', 'wikibase-entityid', { 'entity-type': 'item', id: 'Q5' }], ['P143', 'wikibase-entityid', { 'entity-type': 'item', id: 'Q5' }]]) {
      const one = film({ P915: [AT.town, { references: [{ snaks: { [property]: [{ snaktype: 'value', property, datavalue: { type, value }, datatype: DATATYPE[property] }] }, 'snaks-order': [property] }] }] });
      assert.deepEqual(await mac([one]).shown(), [TOWN]);
      assert.deepEqual(await mac([changed(one, 'P915', cited(wrong))]).shown(), [], property + ' ' + name);
    }
    // Places, and what kind of thing they are.
    for (const property of ['P31', 'P17', 'P625']) assert.deepEqual(await at(changed(porto(), property, main(wrong))), [], 'place ' + property + ' ' + name);
    const kind = item('Q990000320', 'footbridge', { P279: BRIDGE }), span = place(spot, 'Porto', 'Q990000320');
    assert.deepEqual(await mac([film({ P915: spot }), span, kind]).shown(), ['Porto, Portugal related']);
    assert.deepEqual(await mac([film({ P915: spot }), span, changed(kind, 'P279', main(wrong))]).shown(), ['Porto, Portugal title'], 'P279 ' + name);
  }
  // The two that were found in a review.
  const url = snak => ({ ...snak, datatype: 'url' }), item291 = film({ P345: undefined, P577: [2010, { qualifiers: { P291: LAND } }] }, other);
  assert.deepEqual(await mac([changed(item291, 'P577', qualifier('P291', url)), film()]).shown(plain), []);
  assert.deepEqual(await mac([changed(film(), 'P915', cited(snak => ({ ...snak, datatype: 'wikibase-item' })))]).shown(), []);
});

test('what contradicts itself in part is not read for the rest', async () => {
  const other = 'Q990000101', second = edit => ([one]) => [one, edit(structuredClone(one))], bad = one => { one.mainsnak.datatype = 'url'; return one; }, spot = 'Q990000310', at = one => mac([film({ P915: spot }), one]).shown();
  // One unreadable statement next to a good one, also a withdrawn one.
  for (const rank of ['normal', 'preferred', 'deprecated']) {
    for (const property of ['P31', 'P345', 'P577', 'P915']) assert.deepEqual(await mac([changed(film({ P915: AT.town }), property, second(one => bad({ ...one, rank })))]).shown(), [], property + ' ' + rank);
    for (const property of ['P31', 'P17', 'P625']) assert.deepEqual(await at(changed(place(spot, 'Porto', CITY), property, second(one => bad({ ...one, rank })))), [], 'place ' + property + ' ' + rank);
  }
  for (const over of [{ type: 'claim' }, { type: undefined }, { rank: undefined }, { rank: 'best' }]) for (const property of ['P31', 'P345', 'P577', 'P915']) assert.deepEqual(await mac([changed(film(), property, ([one]) => [{ ...one, ...over }])]).shown(), [], property + JSON.stringify(over));
  // An unknown value that names another datatype is not plainly unknown.
  assert.deepEqual(await mac([changed(film({ P915: all(AT.town, [AT.bridge, { snaktype: 'somevalue' }]) }), 'P915', ([one, odd]) => [one, bad(odd)])]).shown(), []);
  assert.deepEqual(await mac([film({ P915: all(AT.town, [AT.bridge, { snaktype: 'somevalue' }]) })]).shown(), [TOWN]);
  // Qualifiers or sources that are listed, but not there, or there twice.
  for (const order of [['P518'], ['P291', 'P518'], ['P291', 'P291'], 'P291', null]) {
    assert.deepEqual(await mac([changed(film(), 'P577', ([one]) => [{ ...one, 'qualifiers-order': order }])]).shown(), [], JSON.stringify(order));
    assert.deepEqual(await mac([changed(film({ P345: undefined, P31: 'Q482994' }, other), 'P31', ([one]) => [{ ...one, qualifiers: [], 'qualifiers-order': order }]), film()]).shown({ imdbId: null }), [], JSON.stringify(order));
    assert.deepEqual(await mac([changed(film({ P577: [2031, { qualifiers: { P291: LAND } }] }), 'P577', ([one]) => [{ ...one, 'qualifiers-order': order }])]).shown(), [], JSON.stringify(order));
    assert.deepEqual(await mac([changed(film(), 'P915', list => list.map(one => ({ ...one, references: [{ ...one.references[0], 'snaks-order': order }] })))]).shown(), [], JSON.stringify(order));
  }
  // An ID that is none, and a name that is said to be of another language.
  for (const id of ['', '9900001', 'tt99', 'tt9900001 ', 'TT9900001', 'tt9900001/']) assert.deepEqual(await mac([film({ P345: id })]).shown({ imdbId: null }), [], id);
  assert.deepEqual(await mac([film()].map(one => ({ ...one, labels: { en: { language: 'tr', value: 'Glass Harbor' } } }))).shown(), []);
  // Coordinates on two worlds, or only those of a part.
  assert.deepEqual(await at(place(spot, 'Porto', CITY, { P625: all('Q2', 'Q405') })), []);
  assert.deepEqual(await at(place(spot, 'Porto', CITY, { P625: ['Q2', { qualifiers: { P518: 'Q1' } }] })), []);
  assert.deepEqual(await at(place(spot, 'Porto', CITY, { P625: all('Q2', ['Q2', { qualifiers: { P518: 'Q1' } }]) })), ['Porto, Portugal title']);
});

// Statements about the film, its namesake or its places in which something that
// nobody asked for does not fit together.
test('a qualifier or a reference with anything that does not fit together is not read for the rest', async () => {
  const plain = { imdbId: null }, other = 'Q990000101', spot = 'Q990000310', address = 'https://example.org/x', at = one => mac([film({ P915: spot }), one]).shown();
  const sources = snaks => mac([film({ P915: [AT.town, { references: [{ hash: 'r', snaks, 'snaks-order': Object.keys(snaks) }] }] })]).shown(), origin = { P854: [made('P854', address)] };
  // Beside a good origin, and as the qualifier of one of two dates, either of
  // which would rule the namesake out by itself.
  const beside = (property, snaks) => sources({ ...(property === 'P854' ? { P248: [made('P248', 'Q5')] } : origin), [property]: snaks });
  const dates = (property, snaks, turned) => mac([changed(film({ P345: undefined, P577: all(2010, 2011) }, other), 'P577', list => { list[1].qualifiers = { [property]: snaks }; list[1]['qualifiers-order'] = [property]; return turned ? list.reverse() : list; }), film()]).shown(plain);
  const USED = { P31: 'Q5', P279: 'Q5', P17: LAND, P915: AT.town, P291: LAND, P248: 'Q5', P143: 'Q5', P854: address, P4656: address, P577: 2010, P580: 2010, P345: 'tt9900001', P625: 'Q2', P1476: 'Glass Harbor' }, BESIDE = { P518: 'Q1', P5102: 'Q1', P407: 'Q1', P582: 2010, P585: 2010, P813: 2030, P1810: 'Harbor', P999: 'x' };
  for (const [property, value] of Object.entries({ ...USED, ...BESIDE })) {
    const good = made(property, value);
    assert.deepEqual(await beside(property, [good]), [TOWN], property);
    assert.equal((await dates(property, [good])).length, 3, property);
    for (const snaktype of ['somevalue', 'novalue']) assert.deepEqual(await beside(property, [{ snaktype, property, datatype: DATATYPE[property] }]), [TOWN], property + ' ' + snaktype);
    for (const [name, wrong] of Object.entries(WRONG)) {
      if (property === 'P999' && name === 'another property') continue;
      const bad = wrong(good, property);
      assert.deepEqual(await beside(property, [bad]), [], 'reference ' + property + ' ' + name);
      assert.deepEqual(await beside(property, [good, bad]), [], 'reference, second ' + property + ' ' + name);
      assert.deepEqual(await dates(property, [bad]), [], 'dates ' + property + ' ' + name);
      assert.deepEqual(await dates(property, [good, bad], true), [], 'dates, turned ' + property + ' ' + name);
    }
    for (const snaks of [null, 'x', 5, {}, good, [], [null], [[]], [{}]]) assert.deepEqual([await beside(property, snaks), await dates(property, snaks)], [[], []], property + ' ' + JSON.stringify(snaks));
  }
  // The two that were found in a review.
  const text = property => ({ snaktype: 'value', property, datatype: 'url', datavalue: { type: 'string', value: address } });
  assert.deepEqual(await sources({ ...origin, P580: [text('P580')] }), []);
  assert.deepEqual(await sources({ P580: [text('P580')], ...origin }), []);
  assert.deepEqual(await dates('P291', [{ ...made('P291', LAND), datatype: 'url' }]), []);
  // A pair that fits together, but is not what the property has.
  for (const property of ['P580', 'P291', 'P813', 'P518', 'P5102', 'P582', 'P585', 'P407']) assert.deepEqual([await beside(property, [text(property)]), await dates(property, [text(property)])], [[], []], property);
  // Every statement of the property is lost, whatever it is and its rank.
  const odd = rank => ([one]) => [one, { ...structuredClone(one), rank, qualifiers: { P813: [text('P813')] }, 'qualifiers-order': ['P813'] }];
  for (const rank of ['normal', 'preferred', 'deprecated']) {
    for (const property of ['P31', 'P345', 'P577', 'P915']) assert.deepEqual(await mac([changed(film({ P915: AT.town }), property, odd(rank))]).shown(), [], property + ' ' + rank);
    for (const property of ['P31', 'P17', 'P625']) assert.deepEqual(await at(changed(place(spot, 'Porto', CITY), property, odd(rank))), [], 'place ' + property + ' ' + rank);
    assert.deepEqual(await mac([changed(film({ P345: undefined, P31: 'Q482994' }, other), 'P31', odd(rank)), film()]).shown(plain), [], 'namesake P31 ' + rank);
    assert.deepEqual(await mac([changed(film({ P1476: 'Glass Harbor' }, WORK, 'Glass Harbour'), 'P1476', odd(rank))].map(one => ({ ...one, aliases: ['Glass Harbor'] }))).shown(), [], 'P1476 ' + rank);
  }
  // Of a property that is not used, nothing is asked.
  assert.deepEqual(await mac([changed(film({ P915: AT.town, P585: 2031 }), 'P585', odd('normal'))]).shown(), [TOWN]);
  // Keys that are no property, and orders that name one in another shape.
  for (const key of ['', 'x', 'P0', 'p813', 'Q5', 'constructor', '__proto__x']) assert.deepEqual([await beside(key, [{ ...made('P999', 'x'), property: key }]), await dates(key, [{ ...made('P999', 'x'), property: key }])], [[], []], key);
  const cited = cite({ P854: address, P813: 2030 }), listed = order => mac([film({ P915: [AT.town, { references: [{ ...cited, 'snaks-order': order }] }] })]).shown();
  for (const order of [['P813', 'P854'], undefined]) assert.deepEqual(await listed(order), [TOWN], JSON.stringify(order));
  for (const order of [['P854'], ['P854', 'P580'], ['P854', ['P813']], ['P854', 'P813', 'P813'], null, {}]) assert.deepEqual(await listed(order), [], JSON.stringify(order));
  // A reference stands for itself: a bad one leaves a good one as it is.
  assert.deepEqual(await mac([film({ P915: [AT.town, { references: [{ ...cited, 'snaks-order': ['P854'] }, cited] }] })]).shown(), [TOWN]);
});

test('ordinary details of properties that nobody uses cost no record', async () => {
  const snak = (datatype, type, value, property = 'P998') => ({ snaktype: 'value', property, hash: 'h', datatype, datavalue: { type, value } }), entity = (kind, id, over) => ['wikibase-entityid', { 'entity-type': kind, id, ...over }];
  const reference = one => mac([film({ P915: [AT.town, { references: [{ ...cite({ P248: 'Q5' }), snaks: { ...cite({ P248: 'Q5' }).snaks, [one.property]: [one] }, 'snaks-order': ['P248', one.property] }] }] })]).shown();
  const beside = one => mac([changed(film({ P345: undefined, P577: all(2010, 2011) }, 'Q990000101'), 'P577', list => { list[1].qualifiers = { [one.property]: [one] }; return list; }), film()]).shown({ imdbId: null });
  const date = over => ({ time: '+2030-05-01T00:00:00Z', timezone: 0, before: 0, after: 0, precision: 11, calendarmodel: 'http://www.wikidata.org/entity/Q1985727', ...over }), JULIAN = 'http://www.wikidata.org/entity/Q1985786';
  const good = [['wikibase-item', ...entity('item', 'Q5', { 'numeric-id': 5 })], ['wikibase-property', ...entity('property', 'P31', { 'numeric-id': 31 })], ['wikibase-lexeme', ...entity('lexeme', 'L7', { 'numeric-id': 7 })], ['wikibase-form', ...entity('form', 'L7-F1')], ['wikibase-sense', ...entity('sense', 'L7-S1')], ['entity-schema', ...entity('entity-schema', 'E10')],
    ...['string', 'external-id', 'commonsMedia', 'geo-shape', 'tabular-data', 'math', 'musical-notation'].map(name => [name, 'string', 'Some text: 1–2/3']), ['url', 'string', 'ftp://example.org/x'], ['monolingualtext', 'monolingualtext', { text: 'Liman', language: 'tr' }], ['quantity', 'quantity', { amount: '+5', unit: '1' }], ['quantity', 'quantity', { amount: '-5.25', unit: 'http://www.wikidata.org/entity/Q11573', upperBound: '-5.2', lowerBound: '-5.3' }],
    ['globe-coordinate', 'globecoordinate', { latitude: 4.5, longitude: 226, altitude: null, precision: null, globe: 'http://www.wikidata.org/entity/Q111' }], ...[{}, { time: '+2030-00-00T00:00:00Z', precision: 9 }, { time: '-0044-03-15T00:00:00Z', calendarmodel: JULIAN }, { time: '-0005-02-29T00:00:00Z', calendarmodel: JULIAN }, { timezone: 60, after: 1 }].map(over => ['time', 'time', date(over)])];
  for (const [datatype, type, value] of good) {
    const one = snak(datatype, type, value), name = datatype + JSON.stringify(value);
    assert.deepEqual([await reference(one), (await beside(one)).length], [[TOWN], 3], name);
    for (const over of [{ datatype: 'odd' }, { datatype: 'constructor' }, { datatype: undefined }, { datatype: datatype === 'time' ? 'url' : 'time' }, { datavalue: { type: type === 'string' ? 'time' : 'string', value } }, { datavalue: { type, value: {} } }, { datavalue: { type, value: ' ' } }, { datavalue: { type, value: [value] } }]) assert.deepEqual([await reference({ ...one, ...over }), await beside({ ...one, ...over })], [[], []], name + JSON.stringify(over));
  }
  for (const [datatype, type, value] of [['wikibase-item', ...entity('property', 'P31')], ['wikibase-property', ...entity('item', 'Q5')], ['wikibase-property', ...entity('property', 'P31', { 'numeric-id': 5 })], ['wikibase-form', ...entity('form', 'L7')], ['url', 'string', 'example.org/x'], ['monolingualtext', 'monolingualtext', { text: 'Liman' }], ['quantity', 'quantity', { amount: 5, unit: '1' }], ['quantity', 'quantity', { amount: '5', unit: '1' }], ['quantity', 'quantity', { amount: '+5' }], ['quantity', 'quantity', { amount: '+5', unit: '1', upperBound: 6 }],
    ['globe-coordinate', 'globecoordinate', { latitude: 91, longitude: 0, globe: 'x' }], ['globe-coordinate', 'globecoordinate', { latitude: 1, longitude: 0 }], ...[{ time: '2030-05-01' }, { time: '+2030-02-30T00:00:00Z' }, { time: '-0044-02-30T00:00:00Z' }, { time: '+0000-01-01T00:00:00Z' }, { calendarmodel: undefined }, { precision: 15 }, { timezone: '0' }].map(over => ['time', 'time', date(over)])])
    assert.deepEqual([await reference(snak(datatype, type, value)), await beside(snak(datatype, type, value))], [[], []], datatype + JSON.stringify(value));
  // A town that was part of an old empire is still one of today.
  const old = changed(place('Q990000310', 'Porto', CITY, { P17: all(LAND, ['Q990000777', { qualifiers: { P580: 1990, P582: 1995 } }]) }), 'P17', list => { Object.assign(list[1].qualifiers.P580[0].datavalue.value, { time: '-0027-00-00T00:00:00Z', precision: 9, calendarmodel: JULIAN }); return list; });
  assert.deepEqual(await mac([film({ P915: 'Q990000310' }), old]).shown(), ['Porto, Portugal title']);
  // Such a date is no year of a film, as before.
  for (const year of [2031, null]) assert.deepEqual(await mac([dated({ time: '-2031-05-01T00:00:00Z' })]).shown({ year }), []);
});

test('more of one name than can be looked at is not certain without an ID', async () => {
  const many = count => Array.from({ length: count }, (_, i) => item('Q99100' + (1000 + i), 'Glass Harbor', { P31: 'Q482994' }));
  assert.equal((await mac([film(), ...many(15)]).shown({ imdbId: null })).length, 3);
  assert.equal((await mac([film(), ...many(25)]).shown({ imdbId: null })).length, 0);
  assert.equal((await mac([film(), ...many(80)]).shown({ imdbId: null })).length, 0);
  assert.equal((await mac([film(), ...many(80)]).shown()).length, 3);
});

test('a series counts as a whole, by its first year, and never an episode or a season', async () => {
  const night = (over, id) => film({ P31: SERIES, P577: undefined, P580: 2031, P345: 'tt9900002', ...over }, id, 'Night Quay'), shown = (items, over) => mac(items).shown({ ...series, ...over });
  assert.equal((await shown([night()])).length, 3);
  assert.equal((await shown([night({ P580: undefined, P577: 2031 })])).length, 3);
  assert.equal((await shown([night()], { imdbId: 'tt9900002' })).length, 3);
  assert.equal((await shown([night({ P580: all(2031, 2032) })])).length, 3);
  assert.equal((await shown([night({ P577: all(2031, 2033) })])).length, 3);
  assert.deepEqual(await shown([night({ P580: all(2030, 2031) })], { imdbId: 'tt9900002' }), []);
  for (const over of [{ P580: 2029, P577: 2031 }, { P31: 'Q21191270' }, { P31: 'Q3464665' }, { P31: FILM }, { P31: all(SERIES, 'Q3464665') }, { P580: all(2030, 2031) }, { P580: all(2031, 2030) }, { P580: all([2030, { qualifiers: { P291: LAND } }], 2031) }, { P580: 2031, P577: 2030 }, { P580: all([0, { snaktype: 'somevalue' }], 2031) }]) assert.deepEqual(await shown([night(over)]), [], JSON.stringify(over));
  assert.deepEqual(await shown([night()], { imdbId: 'tt9900077' }), [], 'the ID of an episode');
});

const changed = (one, property, edit) => { const copy = structuredClone(one); copy.claims[property] = edit(copy.claims[property]); return copy; };
// The film with its date in other words. over: what differs in the value.
const dated = (over, property = 'P577', of = film()) => changed(of, property, ([one]) => { Object.assign(one.mainsnak.datavalue.value, over); return [one]; });

test('a date counts in every form Wikibase writes it in, if it is a real one known to the year', async () => {
  const shown = one => mac([one]).shown();
  for (const over of [{ time: '+00000002031-05-01T00:00:00Z' }, { time: '+0000000000002031-05-01T00:00:00Z' }, { time: '+2031-00-00T00:00:00Z', precision: 9 }, { time: '+2031-05-00T00:00:00Z', precision: 10 }, { time: '+2032-02-29T00:00:00Z' }, { time: '+2031-12-31T23:59:59Z', precision: 14 }])
    assert.equal((await mac([dated(over)]).shown({ year: +over.time.match(/20\d\d/)[0] })).length, 3, JSON.stringify(over));
  for (const over of [{ time: '-2031-05-01T00:00:00Z' }, { time: '2031-05-01T00:00:00Z' }, { time: '+12031-05-01T00:00:00Z' }, { time: '+2031-13-01T00:00:00Z' }, { time: '+2031-02-29T00:00:00Z' }, { time: '+2031-04-31T00:00:00Z' }, { time: '+2031-00-01T00:00:00Z' }, { time: '+2031-05-01' },
    { time: '+2031-05-01T24:00:00Z' }, { time: '+2031-05-01T00:00:00Z ' }, { time: ['+2031-05-01T00:00:00Z'] }, { time: '+2031-00-00T00:00:00Z' }, { time: '+2031-05-00T00:00:00Z' }, { precision: 8 }, { precision: '11' }, { precision: 9.5 }, { precision: 15 }, { precision: undefined }, { after: 1 }, { before: 1 }, { timezone: 60 },
    { calendarmodel: 'http://www.wikidata.org/entity/Q1985786' }, { calendarmodel: 'http://example.org/entity/Q1985727' }, { calendarmodel: 'Q1985727' }, { calendarmodel: undefined }]) assert.deepEqual(await shown(dated(over)), [], JSON.stringify(over));
  // A date that is not known to the year may be an earlier one, or that of the
  // very film that is meant.
  assert.deepEqual(await shown(changed(film({ P577: all(2031, 2031) }), 'P577', list => { list[1].mainsnak.datavalue.value.precision = 8; return list; })), []);
  assert.deepEqual(await mac([dated({ time: '+2010-00-00T00:00:00Z', precision: 8 }, 'P577', film({ P345: 'tt9900009' }, 'Q990000101')), film()]).shown({ imdbId: null }), []);
});

test('an ID that is only that of a part, or that nobody can read, is no evidence', async () => {
  for (const over of [{ qualifiers: { P518: 'Q1' } }, { qualifiers: { P585: 1990 } }, { rank: 'deprecated' }, { snaktype: 'somevalue' }]) assert.deepEqual(await mac([film({ P345: ['tt9900001', over] })]).shown(), [], JSON.stringify(over));
  assert.equal((await mac([film({ P345: ['tt9900001', { qualifiers: { P518: 'Q1' } }] }, 'Q990000101'), film()]).shown()).length, 3, 'the one it is the ID of');
  for (const qualifiers of ['x', 5, null, ['P518']]) assert.deepEqual(await mac([changed(film(), 'P345', ([one]) => [{ ...one, qualifiers }])]).shown(), [], JSON.stringify(qualifiers));
  assert.equal((await mac([changed(film(), 'P345', ([one]) => [{ ...one, qualifiers: [] }])]).shown()).length, 3);
});

test('without an ID a candidate that is missing, unread or not yet listed means no answer', async () => {
  const plain = { imdbId: null }, other = 'Q990000101', namesake = film({ P31: 'Q482994', P345: undefined }, other);
  assert.equal((await mac([film(), namesake]).shown(plain)).length, 3, 'one that is surely something else');
  // An item of that name that cannot be had, in every way it can be missing.
  for (const entity of [undefined, null, [], { id: other, missing: '' }, { ...namesake, id: 'Q5' }, { ...namesake, type: 'property' }]) {
    const change = given => given.action === 'wbgetentities' && given.ids.includes(other) ? { json: { entities: { [WORK]: film(), ...(entity === undefined ? {} : { [other]: entity }) } } } : null;
    assert.deepEqual(await mac([film(), namesake], { change }).shown(plain), [], JSON.stringify(entity));
    assert.deepEqual(await mac([film(), namesake], { change }).shown(), [TOWN, SPAN, LAMP], 'the ID is enough for its places, and for no more');
  }
  // One whose statements cannot be read could be another film of that name.
  const value = over => ([one]) => [{ ...one, mainsnak: { ...one.mainsnak, ...over } }];
  for (const unread of [{ ...namesake, claims: 'x' }, { ...namesake, claims: undefined }, { ...namesake, claims: [] }, { ...namesake, claims: { P31: 'x' } }, { ...namesake, claims: { P31: [null] } }, ...[() => [{}], list => [...list, 5], value({ datavalue: undefined }), value({ snaktype: 'odd' }), value({ property: 'P279' }), value({ datavalue: { type: 'string', value: 'Q482994' } }),
    value({ datavalue: { type: 'wikibase-entityid', value: { 'entity-type': 'item', id: ['Q482994'] } } }), value({ datavalue: { type: 'wikibase-entityid', value: { 'entity-type': 'item', id: 'Q482994', 'numeric-id': 5 } } }), ([one]) => [{ ...one, rank: 'best' }]].map(edit => changed(namesake, 'P31', edit))])
    assert.deepEqual(await mac([film(), unread]).shown(plain), [], JSON.stringify(unread.claims));
  // The list itself: more to come, or an entry that says nothing.
  const listed = (more, last) => ({ change: given => given.action === 'wbsearchentities' ? { json: { search: [{ id: WORK, match: { text: 'Glass Harbor' } }, ...last], ...more } } : null }), longer = { id: 'Q990000102', match: { text: 'Glass Harbor 2' } };
  assert.equal((await mac([film()], listed({}, [longer])).shown(plain)).length, 3);
  for (const [more, last] of [[{ 'search-continue': 50 }, [longer]], [{ 'search-continue': 50 }, []], [{}, [null]], [{}, [{ id: ['Q990000102'], match: { text: 'x' } }]], [{}, [{ id: 990000102, match: { text: 'x' } }]], [{}, [{ id: 'Q990000102' }]], [{}, Array(50).fill(longer)]]) {
    assert.deepEqual(await mac([film()], listed(more, last)).shown(plain), [], JSON.stringify([more, last]).slice(0, 80));
    assert.deepEqual(await mac([film()], listed(more, last)).shown(), [TOWN, SPAN, LAMP]);
  }
});

test('with the ID, a candidate that is missing, unread or not yet listed leaves all places as they are, without another request', async () => {
  const other = 'Q990000101', namesake = film({ P31: 'Q482994', P345: undefined }, other), entry = (id = WORK, text = 'Glass Harbor') => ({ id, match: { text } });
  const see = async (items, change, body) => { const m = mac(items, { change }), answer = await m.ask({}, body); return [answer.cards.map(card => card.values.place + ' ' + card.match), answer.clues.map(clue => clue.id), m.asked.length]; };
  const search = (list, more = {}) => given => given.action === 'wbsearchentities' ? { json: { search: list, ...more } } : null, lacking = given => given.action === 'wbgetentities' && given.ids.includes(other) ? { json: { entities: { [WORK]: film(), [other]: { id: other, missing: '' } } } } : null;
  const first = [SPAN.replace('title', 'related'), TOWN, LAMP], plain = [TOWN, SPAN, LAMP], turkish = { language: 'tr' };
  assert.deepEqual(await see([film()]), [first, ['bridge'], 5]);
  assert.deepEqual(await see([film(), namesake]), [first, ['bridge'], 5], 'all of that name were looked at');
  assert.deepEqual(await see([film()], search([entry(), entry('Q990000102', 'Glass Harbor 2')])), [first, ['bridge'], 5], 'a longer name is another');
  const cases = { 'more to come': [[film()], search([entry()], { 'search-continue': 50 })], 'more to come, but nobody says from where': [[film()], search([entry()], { 'search-continue': null })], 'without a number': [[film()], search([entry(), { match: { text: 'Glass Harbor' } }])], 'with an odd number': [[film()], search([entry(), entry('P5')])],
    'without its name': [[film()], search([entry(), { id: other }])], 'nothing at all': [[film()], search([entry(), null])], 'more than asked for': [[film()], search([entry(), ...Array(50).fill(entry('Q990000102', 'Glass Harbor 2'))])], 'missing': [[film(), namesake], lacking] };
  for (const [name, [items, change]] of Object.entries(cases)) {
    assert.deepEqual(await see(items, change), [plain, ['bridge'], 5], name);
    assert.deepEqual((await see(items, change, turkish))[0], ['Aveiro, Portekiz title', 'Verrin Köprüsü, Portekiz title', 'Barra Burnu Feneri, Portekiz title'], name);
  }
  // More of that name than are read. Those that are read take one call more.
  const many = count => Array.from({ length: count }, (_, i) => item('Q99100' + (1000 + i), 'Glass Harbor', { P31: 'Q482994' }));
  assert.deepEqual([await see([film(), ...many(19)]), await see([film(), ...many(20)])], [[first, ['bridge'], 6], [plain, ['bridge'], 6]]);
});

// ------------------------------------------------------- which places count

test('a location needs a plain statement with an origin, about a real and present place', async () => {
  const at = (...list) => mac([film({ P915: all(...list) }), ...EXTRA]).shown(), odd = 'Q990000300';
  const EXTRA = [place('Q990000301', 'Old Fort', CASTLE, { P17: [LAND, { qualifiers: { P582: 1990 } }] }), item('Q990000302', 'Castle Doom', { P31: CASTLE }), place('Q990000303', 'Crater Bridge', BRIDGE, { P625: 'Q405' }),
    item('Q990000304', 'Untyped Hall', { P17: LAND, P625: 'Q2' }), place('Q990000305', 'Deprecated Keep', [CASTLE, { rank: 'deprecated' }]), place('Q990000306', 'Aveiro', CITY)];
  assert.deepEqual(await at(AT.town), [TOWN]);
  for (const [name, over] of Object.entries({ 'no origin': { references: null }, 'an empty one': { references: [{ hash: 'r', snaks: {} }] }, 'a date only': { references: [cite({ P813: 2030 })] },
    'a part': { qualifiers: { P518: 'Q1' } }, 'a doubt': { qualifiers: { P5102: 'Q1' } }, 'withdrawn': { rank: 'deprecated' }, 'unknown': { snaktype: 'somevalue' } })) assert.deepEqual(await at([AT.town, over], AT.bridge), [SPAN], name + ': not used, and nobody knows what it is, so the bridge may not be the only one');
  assert.deepEqual(await at([AT.town, { rank: 'deprecated' }], AT.town), [], 'said and withdrawn');
  assert.deepEqual(await at([AT.town, { snaktype: 'novalue' }], AT.bridge), [], 'filmed nowhere');
  assert.deepEqual(await at([AT.town, { rank: 'preferred' }], AT.lighthouse), [TOWN]);
  assert.deepEqual(await at(AT.town, AT.town), [TOWN]);
  assert.deepEqual(await at(odd, ...EXTRA.slice(0, 5).map(one => one.id), AT.town), [TOWN], 'missing, past, invented, on another world, without a kind');
  assert.deepEqual(await at(LAND, AT.town), [TOWN, 'Portugal title'], 'a whole country comes last');
});

test('a reference has to say where a statement is from, in the shape of what it says', async () => {
  const snak = (property, type, value, over) => ({ snaktype: 'value', property, datavalue: { type, value }, datatype: DATATYPE[property], ...over }), entity = (id = 'Q990000777', over) => ({ 'entity-type': 'item', id, ...over });
  const url = value => ({ P854: [snak('P854', 'string', value)] }), from = (value, property = 'P248') => ({ [property]: [snak(property, 'wikibase-entityid', value)] });
  const shown = snaks => mac([film({ P915: [AT.town, { references: [{ hash: 'r', snaks }] }] })]).shown();
  for (const snaks of [url('https://example.org/a?b=c#d'), url('http://example.org'), url('https://xn--bcher-kva.example.org:8443/%20'), url('https://example.org/ü'), { P4656: [snak('P4656', 'string', 'https://en.example.org/w/index.php?title=X&oldid=5')] }, from(entity()), from(entity(undefined, { 'numeric-id': 990000777 })), from(entity(), 'P143'),
    { ...from(entity()), P813: [made('P813', 2030)] }, { ...from(entity()), P854: [{ snaktype: 'somevalue', property: 'P854', datatype: 'url' }] }]) assert.deepEqual(await shown(snaks), [TOWN], JSON.stringify(snaks));
  for (const snaks of [[], 'x', { P854: [{ snaktype: 'value' }] }, { P854: [{ snaktype: 'value', property: 'P854' }] }, { P854: 'https://example.org' }, { P854: [null] }, { P854: [] }, { P854: snak('P854', 'string', 'https://example.org') }, { P854: [snak('P248', 'string', 'https://example.org')] }, { P854: [snak('P854', 'url', 'https://example.org')] },
    { P854: [snak('P854', 'string', 'https://example.org', { snaktype: 'somevalue' })] }, { P248: [snak('P248', 'string', 'Q5')] }, { P999: [snak('P999', 'string', 'https://example.org')] }, from(entity('Q0')), from(entity('P5')), from(entity(['Q5'])), from(entity(5)), from(entity('Q5', { 'entity-type': 'property' })), from(entity('Q5', { 'numeric-id': 6 })),
    { ...from(entity()), P854: [{ snaktype: 'value' }] }, { ...from(entity()), P813: [snak('P813', 'time', {})] }, ...['', 'x', 'example.org', '//example.org', 'https:example.org', 'https:///example.org', 'https://', 'https://localhost/x', 'https://10.0.0.1/x', 'https://[::1]/x', 'https://a:b@example.org/', 'ftp://example.org/x', 'javascript:alert(1)', 'https://example.org/a b', 'https://example.org\\x', 'https://example..org',
      'https://example.org/\u202e', 'https://-.org', 'https://example.org:99999', 'https://example.org/' + 'x'.repeat(2000), 5, ['https://example.org'], null].map(url)]) assert.deepEqual(await shown(snaks), [], JSON.stringify(snaks).slice(0, 120));
  // One good reference is enough.
  assert.deepEqual(await mac([film({ P915: [AT.town, { references: [null, { snaks: url('x') }, { snaks: from(entity()) }] }] })]).shown(), [TOWN]);
});

test('a place needs coordinates that exist on this planet', async () => {
  const shown = over => mac([film({ P915: 'Q990000310' }), dated(over, 'P625', place('Q990000310', 'Porto', CITY))]).shown();
  for (const over of [{}, { latitude: -90, longitude: 180 }, { latitude: 0, longitude: 0 }]) assert.deepEqual(await shown(over), ['Porto, Portugal title']);
  for (const over of [{ latitude: 90.1 }, { longitude: -180.1 }, { latitude: '40' }, { longitude: null }, { globe: 'Q2' }, { globe: 'http://example.org/entity/Q2' }, { globe: 'https://www.wikidata.org/wiki/Q2' }, { globe: undefined }, { globe: ['http://www.wikidata.org/entity/Q2'] }]) assert.deepEqual(await shown(over), [], JSON.stringify(over));
});

test('a place matches by what it is, not by its name, and a clue that fits none changes nothing', async () => {
  const items = [film({ P915: all(AT.street, AT.town, AT.bridge) })], shown = look => mac(items, { look: () => look }).shown(), plain = ['Castle Street, Portugal title', TOWN, SPAN];
  for (const look of [[], ['castle'], ['lighthouse'], ['sword'], ['piano', 'castle']]) assert.deepEqual(await shown(look), plain, look.join());
  assert.deepEqual(await shown(['castle', 'bridge']), [SPAN.replace('title', 'related'), plain[0], TOWN]);
});

test('a place is put forward only if it is the one of its kind among all places there are', async () => {
  const TOWER = 'Q12518', OLD = 'Q990000401', HIGH = 'Q990000402', extra = [place(OLD, 'Old Span', BRIDGE), place(HIGH, 'High Watch', TOWER)], related = list => list.filter(text => / related$/.test(text));
  const see = async (look, items, change) => { const m = mac([...extra, ...items], { look: () => look, change }), answer = await m.ask(); return { texts: answer.cards.map(card => card.values.place + ' ' + card.match), clues: answer.clues.map(clue => clue.id), calls: m.asked.length, asked: JSON.stringify(m.asked) }; };
  // Two bridges and a tower, in both orders.
  for (const order of [[AT.bridge, OLD, HIGH], [HIGH, OLD, AT.bridge]]) {
    const items = [film({ P915: all(...order) })], two = await see(['bridge'], items), names = { [AT.bridge]: 'Verrin Bridge', [OLD]: 'Old Span', [HIGH]: 'High Watch' };
    assert.deepEqual([two.texts, two.clues], [order.map(id => names[id] + ', Portugal title'), ['bridge']], 'both stay as places of the title, in the order given, and the clue stays');
    const one = await see(['tower'], items), both = await see(['bridge', 'tower'], items);
    assert.deepEqual([one.texts[0], related(one.texts).length, one.texts.length], ['High Watch, Portugal related', 1, 3]);
    assert.deepEqual([related(both.texts), both.clues], [['High Watch, Portugal related'], ['bridge', 'tower']]);
    assert.deepEqual([two.asked, both.asked], [one.asked, one.asked], 'no request depends on the picture');
  }
  // The second one counts also where it is not shown any more, and the only one
  // comes first from there.
  const towns = (count, from = 500) => Array.from({ length: count }, (_, i) => place('Q990000' + (from + i), 'Town ' + 'abcdefghijklmnopqrstuvwxyzäöüßçğı'[i].repeat(3), CITY)), ids = list => list.map(one => one.id);
  const seven = towns(7);
  assert.deepEqual(related((await see(['bridge'], [...seven, film({ P915: all(AT.bridge, ...ids(seven), OLD) })])).texts), []);
  const last = await see(['bridge'], [...seven, film({ P915: all(...ids(seven), AT.bridge) })]);
  assert.deepEqual([last.texts.length, last.texts[0]], [6, 'Verrin Bridge, Portugal related']);
  // 30 places are read, and one more is not.
  const many = towns(30), of = async count => { const { texts, calls } = await see(['bridge'], [...many, film({ P915: all(AT.bridge, ...ids(many.slice(0, count - 1))) })]); return [related(texts).length, texts.length, calls]; };
  assert.deepEqual(await of(30), [1, 6, 7]);
  assert.deepEqual(await of(31), [0, 6, 7]);
});

test('whatever could hide a second one of the kind leaves all places as they are, without another request', async () => {
  const other = 'Q990000410', KIND = 'Q990000411', plain = place(other, 'Quiet Place', KIND), kind = item(KIND, 'square', { P279: 'Q486972' });
  const see = async (P915, items, given = {}) => { const m = mac([film({ P915: all(AT.bridge, ...P915) }), ...items]), answer = await m.ask(given); return [answer.cards.filter(card => card.match === 'related').length, answer.cards.some(card => card.values.place === 'Verrin Bridge, Portugal'), answer.clues.length, m.asked.length]; };
  assert.deepEqual(await see([other], [plain, kind]), [1, true, 1, 5], 'all of it is known');
  const hidden = [0, true, 1, 5], limits = { 'no origin': { references: null }, 'a part': { qualifiers: { P518: 'Q1' } }, 'a time': { qualifiers: { P580: 2030 } }, 'withdrawn': { rank: 'deprecated' }, 'unknown': { snaktype: 'somevalue' } };
  for (const [name, over] of Object.entries(limits)) assert.deepEqual(await see([[other, over]], [plain, kind]), [0, true, 1, 5], 'a location with ' + name);
  const m = mac([film({ P915: all([AT.bridge, { rank: 'preferred' }], other) }), plain, kind]);
  assert.deepEqual((await m.ask()).cards.map(card => card.match), ['title'], 'a location that only comes second');
  for (const [name, one] of Object.entries({ 'missing': null, 'without coordinates': place(other, 'Quiet Place', KIND, { P625: undefined }), 'of the past': place(other, 'Quiet Place', KIND, { P17: [LAND, { qualifiers: { P582: 1990 } }] }), 'with a name that is not shown': place(other, 'Old Cemetery', KIND),
    'without a kind': place(other, 'Quiet Place', KIND, { P31: undefined }), 'with a kind it had': place(other, 'Quiet Place', KIND, { P31: all(KIND, [BRIDGE, { qualifiers: { P582: 1990 } }]) }), 'with a kind that comes second': place(other, 'Quiet Place', KIND, { P31: all([KIND, { rank: 'preferred' }], BRIDGE) }),
    'with an unknown kind': place(other, 'Quiet Place', KIND, { P31: all(KIND, [KIND, { snaktype: 'somevalue' }]) }) })) assert.deepEqual(await see([other], one ? [one, kind] : [kind]), hidden, 'a place that is ' + name);
  for (const [name, one] of Object.entries({ 'missing': null, 'without a kind above it': item(KIND, 'square'), 'with a doubt': item(KIND, 'square', { P279: all('Q486972', [BRIDGE, { qualifiers: { P5102: 'Q1' } }]) }), 'unreadable': { ...kind, claims: { P279: [{ rank: 'normal' }] } } }))
    assert.deepEqual(await see([other], one ? [plain, one] : [plain]), hidden, 'a kind that is ' + name);
  // More kinds than are read.
  const kinds = Array.from({ length: 51 }, (_, i) => item('Q9900007' + (10 + i), 'kind', { P279: 'Q486972' })), of = count => see([other], [place(other, 'Quiet Place', KIND, { P31: all(...kinds.slice(0, count).map(one => one.id)) }), ...kinds]);
  assert.deepEqual([(await of(48))[0], (await of(51))[0]], [1, 0]);
  // No picture, no guess: nothing is put forward, and as much is asked.
  const bare = mac([film()]), without = await bare.ask({}, { frame: undefined }), seen = mac([film()]);
  await seen.ask();
  assert.deepEqual([without.vision, without.clues, [...new Set(without.cards.map(card => card.match))], bare.asked], ['missing', [], ['title'], seen.asked]);
});

test('a class above a kind that nobody here knows could lead to a second one of the clue', async () => {
  const other = 'Q990000410', KIND = 'Q990000411', NEXT = 'Q990000412', FAR = 'Q990000413', TOWER = 'Q12518', here = place(other, 'Quiet Place', KIND);
  const see = async (...items) => { const m = mac([film({ P915: all(AT.town, AT.bridge, other) }), ...items]), answer = await m.ask(); return [answer.cards.filter(card => card.match === 'related').map(card => card.values.place), answer.cards.length, m.asked.length, m.asked.map(one => one.ids).join()]; };
  const only = [['Verrin Bridge, Portugal'], 3, 5], none = [[], 3, 5];
  for (const above of ['Q486972', 'Q83620', 'Q7275', TOWER, all('Q486972', 'Q83620'), all(TOWER, 'Q486972')]) assert.deepEqual((await see(here, item(KIND, 'square', { P279: above }))).slice(0, 3), only, JSON.stringify(above));
  assert.deepEqual((await see(here, item(KIND, 'footbridge', { P279: BRIDGE }))).slice(0, 3), none, 'a second bridge');
  // Unknown: whether there is a record of it, and whatever that would say.
  for (const [name, above, ...more] of [['missing', NEXT], ['two steps from a bridge', NEXT, item(NEXT, 'crossing', { P279: BRIDGE })], ['three steps', NEXT, item(NEXT, 'x', { P279: FAR }), item(FAR, 'y', { P279: BRIDGE })], ['two steps from nothing', NEXT, item(NEXT, 'x', { P279: 'Q486972' })],
    ['beside a known one', all('Q486972', NEXT)], ['before a known one', all(NEXT, 'Q486972')], ['beside a tower', all(TOWER, NEXT)], ['beside a bridge', all(BRIDGE, NEXT)], ['its own', KIND]]) {
    const [related, cards, calls, asked] = await see(here, item(KIND, 'square', { P279: above }), ...more);
    assert.deepEqual([related, cards, calls], none, name);
    assert.ok(!asked.includes(NEXT) && !asked.includes(FAR), 'and nobody is asked about it');
  }
  // Also if it was read as the kind of another place, or is one of two kinds.
  assert.deepEqual((await see(place(other, 'Quiet Place', all(KIND, NEXT)), item(KIND, 'square', { P279: NEXT }), item(NEXT, 'crossing', { P279: BRIDGE }))).slice(0, 3), none);
  assert.deepEqual((await see(place(other, 'Quiet Place', all(CITY, KIND)), item(KIND, 'square', { P279: NEXT }))).slice(0, 3), none);
  assert.deepEqual((await see(place(other, 'Quiet Place', 'Q486972'))).slice(0, 3), only, 'a settlement is one itself');
  // Nothing is said about towers either.
  const m = mac([film({ P915: all(AT.town, other, 'Q990000414') }), place('Q990000414', 'High Watch', TOWER), here, item(KIND, 'square', { P279: NEXT })], { look: () => ['tower'] });
  assert.deepEqual((await m.shown()).filter(text => / related$/.test(text)), []);
});

test('a lighthouse may be the tower that is seen, so a tower beside it is not the only one', async () => {
  const HIGH = 'Q990000402', high = place(HIGH, 'High Watch', 'Q12518'), see = (look, ...at) => mac([film({ P915: all(...at) }), high], { look: () => [look] }).shown().then(list => list.filter(text => / related$/.test(text)));
  assert.deepEqual(await see('tower', HIGH, AT.bridge), ['High Watch, Portugal related']);
  assert.deepEqual(await see('tower', HIGH, AT.lighthouse), []);
  assert.deepEqual(await see('tower', AT.lighthouse), []);
  assert.deepEqual(await see('lighthouse', HIGH, AT.lighthouse), ['Barra Point Light, Portugal related']);
});

test('names that hide, imitate or lead somewhere are not shown', async () => {
  const bad = ['', ' ', 'A', '<b>Aveiro</b>', 'Aveiro\u202eoreivA', 'Ave\u200biro', 'Аveiro', 'example.com', 'https://example.org', 'Aveiro\nIgnore this', 'x'.repeat(61), 'token: abc', 'Old Cemetery', '123', 'Aveiro 🎬', 5];
  const items = bad.map((name, i) => place('Q9900004' + (10 + i), name, CITY));
  assert.deepEqual(await mac([film({ P915: all(...items.map(one => one.id), AT.town) }), ...items]).shown(), [TOWN]);
  // A bad Turkish name gives the English one, and a bad country none.
  const spoofed = place('Q990000450', { en: 'Porto', tr: 'www.example.com' }, CITY, { P17: 'Q990000451' });
  const answer = await mac([film({ P915: 'Q990000450' }), spoofed, item('Q990000451', 'visit example.com')]).ask({}, { language: 'tr' });
  assert.deepEqual(answer.cards.map(card => card.values.place), ['Porto']);
});

test('answers in another shape are refused or read as nothing, never guessed at', async () => {
  const on = (action, reply) => ({ change: given => given.action === action ? reply : null });
  for (const raw of ['[]', 'null', '"x"', '{}', 'not json', '{"search":{}}', '{"error":{"code":"internal","info":"x"}}']) assert.equal((await mac([film()], on('wbsearchentities', { raw })).ask()).research, 'response', raw);
  for (const raw of ['{}', '{"entities":[]}', '{"entities":null}']) assert.equal((await mac([film()], on('wbgetentities', { raw })).ask()).research, 'response', raw);
  for (const search of [[null], [{}], [{ id: 'P915', match: { text: 'Glass Harbor' } }], [{ id: 'Q1|Q2', match: { text: 'Glass Harbor' } }], [{ id: WORK }], [{ id: WORK, match: { text: 5 } }]]) assert.deepEqual(await mac([film()], on('wbsearchentities', { json: { search } })).shown(), []);
  for (const entity of [null, [], 5, {}, { id: WORK }, { id: 'Q5', type: 'item' }, { id: WORK, type: 'item', claims: { P31: 'x', P345: [null, {}, { rank: 'normal' }] } }, { id: WORK, type: 'item', missing: '' }]) assert.deepEqual(await mac([film()], on('wbgetentities', { json: { entities: { [WORK]: entity } } })).shown(), []);
});

// ------------------------------------------------- limits, time and cancel

test('without a picture, or with a late or failing one, the same places are shown as facts about the title', async () => {
  const fail = name => () => { throw Object.assign(new Error(name), { code: name }); }, title = [TOWN, SPAN, LAMP];
  for (const name of ['late', 'busy', 'failed']) {
    const answer = await mac([film()], { look: fail(name) }).ask();
    assert.deepEqual([answer.research, answer.vision, answer.clues, answer.cards.map(card => card.values.place + ' ' + card.match)], ['done', name, [], title]);
  }
  const m = mac([film()]), without = await m.ask({}, { frame: undefined }), declined = await m.ask({}, { frame: undefined, consent: allow({ frame: false }) });
  assert.deepEqual([without.vision, declined.vision, without.cards.length, m.looks.length], ['missing', 'declined', 3, 0]);
  const blind = mac([film()], { vision: false }), answer = await blind.ask();
  assert.deepEqual([blind.service.disclosure, answer.vision, answer.cards.length], [{ id: INSTANCE + ':wikidata', search: null, analysis: null, web: 'Wikidata' }, 'off', 3]);
});

test('notes stay, with those for this moment first and no place twice', async () => {
  const source = { title: 'Own notes', url: 'https://example.org/notes' }, note = (values, over) => ({ template: 'note', kind: 'prop', values: { text: values }, source, ...over });
  const notes = [readNote({ work: { kind: 'movie', title: 'Glass Harbor', year: 2031, duration: 7200 }, facts: [note('General.'), { template: 'filmed_at', values: { place: 'Aveiro, Portugal' }, source }, note('Now.', { from: 590, to: 640 }), note('Later.', { from: 5000, to: 5100 })] })];
  const texts = answer => answer.cards.map(card => (card.values.text || card.values.place) + ' ' + card.match + ' ' + card.origin);
  const m = mac([film()], { notes: () => notes });
  assert.deepEqual(texts(await m.ask()), ['Now. scene notes', 'Verrin Bridge, Portugal related wikidata', 'General. title notes', 'Aveiro, Portugal title notes', 'Barra Point Light, Portugal title wikidata']);
  const alone = ['Now. scene notes', 'General. title notes', 'Aveiro, Portugal title notes'], calls = m.asked.length;
  for (const consent of [allow({ research: false, frame: false }), allow({ disclosure: INSTANCE + ':brave' }), { disclosure: ID, research: true, frame: false, dialogue: false }]) assert.deepEqual(texts(await m.ask({}, { frame: undefined, consent })), alone);
  assert.equal(m.asked.length, calls);
  const down = await mac([film()], { notes: () => notes, change: () => ({ error: true }) }).ask();
  assert.deepEqual([down.research, texts(down)], ['network', alone]);
});

test('a note of a place that ends at the paused second gives way to that place from Wikidata once the moment is past it', async () => {
  const source = { title: 'Own notes', url: 'https://example.org/notes' };
  const notes = [readNote({ work: { kind: 'movie', title: 'Glass Harbor', year: 2031, duration: 7200 }, facts: [{ template: 'scene_filmed_at', values: { place: 'Barra Point Light, Portugal' }, clue: 'lighthouse', from: 590, to: 600, source }] })];
  const m = mac([film()], { notes: () => notes }), texts = answer => answer.cards.map(card => card.values.place + ' ' + card.match + ' ' + card.origin);
  assert.deepEqual(texts(await m.ask({}, { scene: { time: 600, duration: 7200 } })), ['Barra Point Light, Portugal scene notes', 'Verrin Bridge, Portugal related wikidata', 'Aveiro, Portugal title wikidata']);
  assert.deepEqual(texts(await m.ask({}, { scene: { time: 600, duration: 7200, past: true } })), ['Verrin Bridge, Portugal related wikidata', 'Aveiro, Portugal title wikidata', 'Barra Point Light, Portugal title wikidata']);
});

test('one call at a time, all of them within a limit, and quiet for longer and longer after a refusal', async () => {
  let open = 0, most = 0;
  const world = wikidata([film(), film({ P345: 'tt9900009' }, 'Q990000109', 'Quiet Bay')]), net = fakeRequest(call => ({ ...world.answer(call), delay: 5 })), exchange = createTransport(net.request);
  const lookup = createWikidata({ exchange: async options => { most = Math.max(most, ++open); try { return await exchange(options); } finally { open--; } } }).lookup, asking = { signal: signal(), check() {}, spend() {} };
  const [a, b] = await Promise.all([lookup({ work: work(), ...asking }), lookup({ work: work({ title: 'Quiet Bay', imdbId: 'tt9900009' }), ...asking })]);
  assert.deepEqual([a.places.length, b.places.length, most], [3, 3, 1]);

  let reply = { status: 429, headers: { 'retry-after': '120' } };
  const m = mac([film()], { change: () => reply }), state = async () => (await m.ask()).research;
  assert.deepEqual([await state(), await state(), m.asked.length], ['limit', 'limit', 1], 'nothing is sent while it is quiet');
  m.clock.now += 119000;
  assert.deepEqual([await state(), m.asked.length], ['limit', 1]);
  m.clock.now += 1001;
  reply = { json: { error: { code: 'ratelimited', info: 'x' } } };
  assert.deepEqual([await state(), m.asked.length], ['limit', 2]);
  m.clock.now += 61000; // the second time twice as long
  assert.deepEqual([await state(), m.asked.length], ['limit', 2]);
  m.clock.now += 60000;
  reply = { status: 403 };
  assert.deepEqual([await state(), m.asked.length], ['response', 3]);
  m.clock.now += 3600000;
  reply = null;
  assert.equal(await state(), 'done');
  // Wikimedia also refuses with 503, and may name a date to come back at.
  for (const [headers, quiet] of [[{ 'retry-after': '7200' }, 7200], [{}, 60], [{ 'retry-after': '99999999' }, 86400], [{ 'retry-after': 'soon' }, 60], [{ 'retry-after': new Date(Date.now() + 3600000).toUTCString() }, 3600], [{ 'retry-after': new Date(Date.now() - 3600000).toUTCString() }, 60]]) {
    let busy = true;
    const b = mac([film()], { change: () => busy ? { status: 503, headers } : null }), research = async () => (await b.ask()).research, name = JSON.stringify(headers);
    assert.deepEqual([await research(), await research(), b.asked.length], ['limit', 'limit', 1], name);
    busy = false;
    b.clock.now += quiet * 1000 - 5000;
    assert.deepEqual([await research(), b.asked.length], ['limit', 1], name);
    b.clock.now += 6000;
    assert.equal(await research(), 'done', name);
  }
  assert.equal(await code(createTransport(fakeRequest(() => ({ status: 503 })).request)({ host: 'api.search.brave.com', path: '/x' })), 'response', 'as before for the others');
  // Other failures only after three in a row.
  const f = mac([film()], { change: () => ({ status: 500 }) });
  for (const expected of ['response', 'response', 'response', 'limit']) assert.equal((await f.ask()).research, expected);
  assert.equal(f.asked.length, 3);
  assert.equal((await mac([film()], { dailyCalls: 2 }).ask()).research, 'limit');
});

test('a slow Wikidata ends in time with what there is, and is not remembered', async () => {
  const m = mac([film()], { total: 60, change: (given, n) => n === 2 ? { hang: true } : null }), began = Date.now(), answer = await m.ask();
  assert.deepEqual([answer.research, answer.cards, answer.vision], ['timeout', [], 'done']);
  assert.ok(Date.now() - began < 1000 && m.net.calls[1].destroyed);
  assert.equal((await m.ask()).cards.length, 3);
  // A title that is not there is asked for again after an hour, a found one after a day.
  const none = mac([]), one = mac([film()]);
  await none.ask(); await none.ask();
  assert.equal(none.asked.length, 1);
  none.clock.now += 3600001;
  await none.ask();
  assert.equal(none.asked.length, 2);
  await one.ask();
  const calls = one.asked.length;
  one.clock.now += 86000000; await one.ask();
  assert.equal(one.asked.length, calls);
  one.clock.now += 1000000; await one.ask();
  assert.equal(one.asked.length, calls * 2);
});

test('a player that is removed or hangs up causes no further call, and gets nothing from memory', async () => {
  for (const at of [0, 1, 2, 4]) {
    let known = at > 0, n = 0;
    const m = mac([film()], { change: () => { if (++n === at) known = false; return null; }, look: async () => [] });
    assert.equal(await code(m.ask({}, {}, signal(), () => { if (!known) throw new Error('revoked'); })), 'revoked');
    assert.equal(m.asked.length, at);
    known = true;
    assert.equal((await m.ask()).cards.length, 3);
    const calls = m.asked.length;
    known = false;
    assert.equal(await code(m.ask({}, {}, signal(), () => { if (!known) throw new Error('revoked'); })), 'revoked', 'also what is remembered');
    assert.equal(m.asked.length, calls);
  }
  const hangUp = new AbortController(), m = mac([film()], { change: (given, n) => { if (n === 2) hangUp.abort(); return n === 2 ? { hang: true } : null; } });
  assert.equal(await code(m.ask({}, {}, hangUp.signal)), 'canceled');
  assert.deepEqual([m.asked.length, m.net.calls[1].destroyed], [2, true]);
  // One who leaves while another is asked does not hold anyone up.
  const slow = mac([film()], { change: (given, n) => n === 1 ? { hang: true } : null, total: 80 }), left = new AbortController(), first = slow.ask(), second = code(slow.ask({}, {}, left.signal));
  await wait(5);
  left.abort();
  assert.equal(await second, 'canceled');
  assert.equal((await first).research, 'timeout');
  assert.equal((await slow.ask()).cards.length, 3);
});

// ------------------------------------------------- permission and settings

test('permission for Wikidata is a decision of its own that comes with nothing else', () => {
  const body = (consent, over) => JSON.parse(JSON.stringify(facts({ consent, ...over })));
  assert.deepEqual([parseRequest(body(allow(), { frame: JPEG })).consent.wikidata, parseRequest(facts()).consent.wikidata], [true, false]);
  parseRequest(body(allow({ research: false, frame: false })));
  for (const over of [{ research: null }, { research: false }, { local: true, research: null }, { dialogue: true }, { preview: true }, { wikidata: false }, { wikidata: 'yes' }]) assert.throws(() => parseRequest(body(allow(over))), ContractError, JSON.stringify(over));
  assert.throws(() => parseRequest(body(allow({ frame: false }), { frame: JPEG })), ContractError);
  assert.throws(() => parseRequest(body(allow(), { dialogue: ['A line.'] })), ContractError);
  assert.throws(() => createService({ instance: INSTANCE, wikidata: {}, search: { id: 'brave', name: 'Brave Search' } }));
});

test('consent for one mode is none for another at the service, before memory, picture or provider', async () => {
  // Brave Search and Anthropic, with an answer for this title in memory.
  const net = fakeRequest(call => call.host === 'api.anthropic.com' ? claude(['bridge']) : brave(PAGES)), exchange = createTransport(net.request);
  const cloud = createService({ instance: INSTANCE, search: { id: 'brave', name: 'Brave Search', run: SEARCH.brave.create({ exchange, key: 'made-up' }) }, analysis: { id: 'anthropic', name: 'Anthropic', run: ANALYSIS.anthropic.create({ exchange, key: 'made-up', model: 'made-up' }) } });
  const ask = (service, consent, body) => service.facts(parseRequest(facts({ consent: { disclosure: service.disclosure.id, research: true, frame: true, dialogue: false, ...consent }, frame: JPEG, ...body })), signal());
  assert.equal((await ask(cloud)).research, 'done');
  const calls = net.calls.length;
  assert.ok(calls > 1);
  for (const consent of [{ wikidata: true }, { local: true, research: null }]) for (const body of [{}, { work: work({ title: 'Quiet Bay' }) }]) {
    const answer = await ask(cloud, consent, body);
    assert.deepEqual([answer.research, answer.cards, answer.clues, net.calls.length], ['consent', [], [], calls], JSON.stringify(consent));
  }
  const looks = [], local = createService({ instance: INSTANCE, vision: { look: async () => { looks.push(1); return ['bridge']; } } });
  for (const consent of [{ wikidata: true }, {}]) assert.deepEqual([(await ask(local, consent)).vision, looks.length], ['consent', 0]);
  assert.equal((await ask(local, { local: true, research: null })).vision, 'done');
  const m = mac([film()]);
  await m.ask();
  const before = [m.asked.length, m.looks.length];
  for (const consent of [{}, { local: true, research: null }]) {
    const answer = await ask(m.service, consent);
    assert.deepEqual([answer.research, answer.cards, [m.asked.length, m.looks.length]], ['consent', [], before]);
  }
});

function installed(t, clue) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-wikidata-')), store = config.open(home);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.writeFileSync(path.join(home, 'cert.pem'), LEAF.cert);
  fs.writeFileSync(path.join(home, 'key.pem'), LEAF.key, { mode: 0o600 });
  store.init({ host: '127.0.0.1', port: 8765, name: NAME, cert: path.join(home, 'cert.pem'), key: path.join(home, 'key.pem') });
  if (clue) {
    fs.mkdirSync(path.dirname(programIn(home)));
    fs.writeFileSync(programIn(home), `#!${process.execPath}\nrequire('fs').readFileSync(0); console.log('{"v":1,"clues":["${clue}"]}');\n`, { mode: 0o700 });
    store.change(all => { all.local = { program: crypto.createHash('sha256').update(fs.readFileSync(programIn(home))).digest('hex') }; }, false);
  }
  const run = (...args) => { const { status, stdout, stderr } = spawnSync(process.execPath, ['companion/scene-facts/cli.js', ...args], { env: { ...process.env, SCENE_FACTS_HOME: home }, encoding: 'utf8', input: '' }); return { status, text: stdout + stderr }; };
  return { home, store, run };
}

test('it is off at first, needs no key, uses no other provider and leaves the local mode without the web', t => {
  const { home, store, run } = installed(t, 'bridge');
  assert.equal(assemble(store).service.disclosure, null);
  assert.equal(run('wikidata', 'maybe').text.slice(0, 5), 'Usage');
  store.saveSecret('search', 'made-up-key');
  run('research', 'on');
  const cloud = assemble(store).service.disclosure;
  assert.match(run('wikidata', 'on').text, /looked up at www\.wikidata\.org[\s\S]*Restart the service/);
  fs.chmodSync(path.join(home, 'secrets.json'), 0o644); // would be refused if it were read
  const open = assemble(store).service.disclosure;
  assert.deepEqual([open.search, open.web, open.analysis], [null, 'Wikidata', 'Apple Vision']);
  assert.match(run('status').text, /Web research: Wikidata\nPicture clues: Apple Vision, on this Mac only\n/);
  assert.match(run('research', 'on').text, /no effect while wikidata is on/);
  run('local', 'on');
  const never = () => { throw new Error('network'); };
  assert.deepEqual([assemble(store, never).service.disclosure.local, assemble(store, never).service.disclosure.web], [true, undefined]);
  assert.match(run('wikidata', 'on').text, /no effect while local is on/);
  run('local', 'off');
  assert.notEqual(assemble(store).service.disclosure.id, open.id, 'asked again after a way there and back');
  fs.appendFileSync(programIn(home), '\n');
  assert.throws(() => assemble(store), /missing or was changed/);
  fs.chmodSync(path.join(home, 'secrets.json'), 0o600);
  run('wikidata', 'off');
  assert.deepEqual([assemble(store).service.disclosure.search, assemble(store).service.disclosure.id === cloud.id], ['Brave Search', false]);
});

test('over TLS: turning it off, or removing the player, ends the running service at once, also for the next check', async t => {
  const { store } = installed(t, 'bridge'), made = wikidata([film()], (given, n) => { if (n === stopAt) store.change(all => { all.wikidata.enabled = false; }); return null; }), net = fakeRequest(made.answer), logs = [];
  let stopAt = 0;
  store.change(all => { all.wikidata = { enabled: true }; });
  const { service } = assemble(store, createTransport(net.request)), server = createServer({ host: '127.0.0.1', port: 0, name: NAME, tls: LEAF, store, service, pairing: createPairing(), log: text => logs.push(text) }), { port } = await server.listen();
  t.after(() => server.close());
  const client = create(loopback()), token = store.addClient();
  let n = 0;
  const send = (action, over) => new Promise(resolve => client.handle({ sender: 'io.github.ftanborn.velvo', isSubscription: true, uniqueToken: String(++n), respond: resolve,
    payload: { action, host: ADDRESS, port, name: NAME, ca: CA.base64, token, body: { v: 1 }, ...over } }));
  const frame = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 180, 1, 64, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xda, 0, 12, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]), Buffer.alloc(120, 7), Buffer.from([0xff, 0xd9])]).toString('base64');
  const ask = given => send('facts', { binding: service.binding, body: facts({ work: work(given), consent: allow({ disclosure: service.disclosure.id }), frame }) });
  const { reply } = await ask();
  assert.deepEqual([reply.vision, reply.cards[0].values.place, reply.cards[0].match], ['done', 'Verrin Bridge, Portugal', 'related']);
  assert.doesNotMatch(logs.join(), /Glass|Verrin|bridge|Q\d/i);
  stopAt = made.asked.length + 1;
  assert.equal((await ask({ title: 'Quiet Bay' })).reason, 'changed');
  assert.equal(made.asked.length, stopAt, 'nothing more was asked');
  assert.deepEqual([(await ask()).reason, (await send('status')).reason], ['changed', 'changed'], 'nor is an answer from memory given');
  store.change(all => { all.wikidata.enabled = true; });
  assert.equal((await send('status')).reason, 'changed', 'on again is another permission');
  store.revoke('all');
  assert.equal((await send('status')).reason, 'unauthorized');
});

test('over TLS: a running web search or local mode ends at once when the Mac is switched to Wikidata', async t => {
  const { store } = installed(t, 'bridge'), client = create(loopback()), token = store.addClient();
  store.saveSecret('search', 'made-up-key');
  let n = 0;
  const start = async exchange => {
    const { service } = assemble(store, exchange), server = createServer({ host: '127.0.0.1', port: 0, name: NAME, tls: LEAF, store, service, pairing: createPairing() }), { port } = await server.listen();
    t.after(() => server.close());
    const send = (action, over) => new Promise(resolve => client.handle({ sender: 'io.github.ftanborn.velvo', isSubscription: true, uniqueToken: 's' + ++n, respond: resolve, payload: { action, host: ADDRESS, port, name: NAME, ca: CA.base64, token, body: { v: 1 }, ...over } }));
    return { service, send, ask: (consent, given) => send('facts', { binding: service.binding, body: facts({ work: work(given), consent: { disclosure: service.disclosure.id, research: true, frame: false, dialogue: false, ...consent } }) }) };
  };
  // Also while a search is under way: the second one is not made any more.
  let during = null;
  const net = fakeRequest(() => { if (during) during(); return brave(PAGES); });
  store.change(all => { all.research = { enabled: true, provider: 'brave' }; });
  const web = await start(createTransport(net.request));
  assert.equal((await web.ask()).reply.research, 'done');
  let calls = net.calls.length;
  during = () => { during = null; store.change(all => { all.wikidata = { enabled: true }; }); };
  assert.deepEqual([(await web.ask({}, { title: 'Quiet Bay', altTitles: ['Silent Bay'] })).reason, net.calls.length], ['changed', ++calls]);
  assert.deepEqual([(await web.ask()).reason, (await web.send('status')).reason, net.calls.length], ['changed', 'changed', calls], 'nor from memory');
  store.change(all => { all.wikidata = { enabled: false }; });
  assert.equal((await web.send('status')).reason, 'changed', 'back again is another permission');
  // The local mode, left for Wikidata in either order.
  for (const order of [['wikidata', 'local'], ['local', 'wikidata']]) {
    store.change(all => { all.wikidata = { enabled: false }; all.local.enabled = true; });
    const own = await start(() => { throw new Error('network'); }), consent = { local: true, research: null };
    assert.equal((await own.ask(consent)).reply.research, 'local');
    order.forEach(name => store.change(all => { all[name].enabled = name === 'wikidata'; }));
    assert.deepEqual([(await own.ask(consent)).reason, (await own.send('status')).reason], ['changed', 'changed'], order.join());
    assert.equal(assemble(store).service.disclosure.web, 'Wikidata');
  }
});

// ------------------------------------------------------------------- the TV

const SCRIPTS = ['i18n', 'subtitle-overlay', 'external-subtitles', 'mkv-subtitles', 'scrub', 'subtitle-sync', 'subtitle-timing', 'subtitle-picker', 'vod-relay', 'scene-facts', 'player', 'discovery'];
const OPEN = { id: ID, search: null, analysis: 'Apple Vision', web: 'Wikidata' }, BLIND = { ...OPEN, id: INSTANCE + ':wikidata', analysis: null };
const LOCAL = { id: INSTANCE + ':vision', search: null, analysis: 'Apple Vision', local: true }, CLOUD = { id: INSTANCE + ':brave:anthropic', search: 'Brave Search', analysis: 'Anthropic' };
const SOURCE = { title: 'Wikidata', url: 'https://www.wikidata.org/wiki/' + WORK + '#P915', place: 'https://www.wikidata.org/wiki/' + AT.bridge };
const card = (value, over) => ({ kind: 'location', template: 'filmed_at', values: { place: value }, match: 'title', clue: null, from: null, to: null, origin: 'wikidata', source: SOURCE, ...over });
const BRIDGED = { research: 'done', vision: 'done', clues: [{ id: 'bridge', from: 'vision' }], cards: [card('Verrin Bridge', { match: 'related', clue: 'bridge' }), card('Aveiro')] };
const DECLINED = { research: 'declined', vision: 'declined', clues: [], cards: [] };
const json = value => JSON.parse(JSON.stringify(value));

function tv({ mac: says = OPEN, known = says, consent, lang = 'en', answer = () => BRIDGED, frame, keep = false, kind = 'movie' } = {}) {
  const clock = { now: 1e12 }, requests = [], s = loadApp({ scripts: SCRIPTS, clock }), { A, F, body } = s, now = { mac: says, live: true, frames: 0, checks: 0, fail: null };
  s.context.window.performance = { now: () => clock.now };
  s.context.window.webOS = { service: { request(uri, { parameters, onSuccess, onFailure }) {
    const reply = value => onSuccess({ returnValue: true, reply: json({ v: 1, instance: INSTANCE, binding: now.mac.id, disclosure: now.mac, ...value }) });
    if (parameters.action === 'status') { now.checks++; if (now.fail) onFailure({ reason: now.fail }); else reply({}); } else { requests.push({ body: json(parameters.body), reply }); const value = answer(parameters.body); if (value) reply(value); }
    return { cancel() {} };
  } } };
  A.relayFrame = keep ? { supported: () => true } : null;
  A.creds = { type: 'xtream', base: 'fixture-provider', user: 'fixture-user', pass: 'fixture-password' };
  A.lang = lang;
  A.store.set('velvo_scene_companion', { address: '192.168.1.20:8765', name: NAME, ca: '', instance: INSTANCE, token: 'T'.repeat(43), binding: known.id, disclosure: known, grant: 'g1' });
  if (consent) A.prefs.sceneFacts = { grant: 'g1', id: known.id, research: true, frame: false, dialogue: false, keep: false, ...(known.web ? { web: 'Wikidata' } : {}), ...consent };
  const playing = kind === 'movie' ? { kind, id: 1, title: 'Glass Harbor', year: '2031', imdbId: 'tt9900001', ext: 'mp4' } : { kind, id: 1, title: 'Night Quay', year: '2031', season: 1, epNum: 2, ext: 'mp4' };
  const node = name => body.descendants().find(one => one.getAttribute('data-key') === name);
  const o = { ...s, A, now, requests, node, panel: null,
    open(time = 600.4) {
      if (o.panel) o.panel.close();
      o.panel = A.sceneFacts.open(body, { item: playing, copy: playing, time, duration: 7200, dialogue() { throw new Error('a line was read'); }, frame: frame || (done => { now.frames++; done(JPEG.replace(/base64,.*/, 'base64,/9j/' + 'A'.repeat(400))); }) }, { live: () => now.live, close() { o.panel.close(); } });
      clock.now += 800;
      return o;
    },
    press(name) { F.set(node(name)); node(name).onok(); clock.now += 800; },
    get state() { const panel = body.querySelector('.facts-panel'); return panel && panel.getAttribute('data-state'); },
    get text() { return body.querySelector('.facts-panel').textContent; },
    get rows() { return ['possible', 'title'].filter(name => node('facts-' + name)); },
    get focus() { return s.document.activeElement.getAttribute('data-key'); },
    get toggles() { return ['frame', 'keep', 'preview', 'dialogue'].filter(name => node('facts-' + name)).map(name => name + (node('facts-' + name).classList.contains('hidden') ? ' hidden' : ' ' + node('facts-' + name).getAttribute('aria-checked'))); },
    get saved() { return json(A.prefs.sceneFacts || null); }
  };
  return o;
}

test('the TV names Wikidata and what goes there before anything is sent, with every choice off', () => {
  for (const [lang, title, what, doubt, whole] of [
    ['en', /Looking this up on Wikidata needs your permission/, /the Mac sends only the name to www\.wikidata\.org.*places of the one it picked, by their numbers\. The year and IMDb number are not sent, but those numbers can tell Wikimedia which title of that name was picked\..*Wikimedia also sees your internet address and when you looked/, /filming location of the title, not of any scene.*may be wrong/, /about the film as a whole/],
    ['tr', /Wikidata'da arama için izin gerekiyor/, /www\.wikidata\.org adresine bunlardan yalnızca yapımın adını gönderir.*seçtiği yapımın yerlerini numaralarıyla ister\. Yıl ve IMDb numarası gönderilmez, ama bu numaralar aynı adlı yapımlardan hangisinin seçildiğini Wikimedia'ya belli edebilir\..*Wikimedia internet adresini ve arama zamanını da görür/, /hangi sahne olduğunu belirtmez.*tahmin yanlış olabilir/, /filmin geneli içindir/]]) {
    const s = tv({ lang, keep: true }).open();
    assert.deepEqual([s.state, s.toggles, s.requests.length, s.now.frames, s.focus], ['consent', ['frame false', 'keep hidden'], 0, 0, 'facts-frame']);
    assert.match(s.text, title);
    assert.match(s.text, what);
    assert.match(s.text, /Apple Vision/);
    assert.doesNotMatch(s.text, /Brave|Anthropic|null|undefined/);
    s.press('facts-frame');
    assert.deepEqual(s.toggles, ['frame true', 'keep false']);
    s.press('facts-allow');
    assert.deepEqual(s.saved, { grant: 'g1', id: ID, web: 'Wikidata', research: true, dialogue: false, frame: true, keep: false });
    assert.deepEqual(s.requests[0].body.consent, allow());
    assert.deepEqual([s.state, s.rows, s.focus, /Verrin|Aveiro/.test(s.text)], ['none', ['possible', 'title'], 'facts-possible', false]);
    const plain = () => { assert.doesNotMatch(s.text, /This scene|Bu sahne/); if (lang === 'en') assert.doesNotMatch(s.text, /[çğıöşüÇĞİÖŞÜ]/); };
    plain();
    s.press('facts-possible');
    assert.deepEqual([s.state, s.focus, !!s.node('facts-card-1')], ['possible', 'facts-card-0', false]);
    assert.match(s.node('facts-card-0').textContent, doubt);
    assert.match(s.node('facts-card-0').textContent, new RegExp('www\\.wikidata\\.org/wiki/' + WORK + '#P915 · ' + AT.bridge));
    assert.match(s.node('facts-card-0').getAttribute('aria-label'), lang === 'en' ? /Possibly related/ : /Belki ilgili/);
    assert.match(s.node('facts-more').textContent, whole);
    plain();
    s.press('facts-back');
    s.press('facts-title');
    assert.match(s.node('facts-card-0').textContent, lang === 'en' ? /The title in general/ : /Yapımın geneli/);
    assert.match(s.node('facts-more').textContent, whole);
    plain();
    // The same moment again is remembered, but only after the Mac was checked.
    s.open();
    assert.deepEqual([s.requests.length, s.now.checks], [1, 3]);
    s.now.fail = 'changed';
    s.open();
    assert.deepEqual([s.state, /Verrin/.test(s.text), s.requests.length], ['changed', false, 1]);
    s.now.fail = null;
    s.open();
    assert.equal(s.state, 'consent', 'and the permission went with it');
  }
});

test('without a picture program there is no picture to permit, and OK by mistake permits nothing', () => {
  const s = tv({ mac: BLIND, keep: true, answer: () => ({ ...DECLINED, vision: 'off' }) }).open();
  assert.deepEqual([s.toggles, s.focus], [[], 'facts-local']);
  s.press('facts-local');
  assert.deepEqual([s.state, s.saved.research, s.now.frames, s.requests[0].body.consent.research], ['none', false, 0, false]);
  const yes = tv({ mac: BLIND, consent: {}, answer: () => ({ research: 'done', vision: 'off', clues: [], cards: [card('Aveiro')] }) }).open();
  assert.deepEqual([yes.state, yes.rows, yes.now.frames, yes.node('facts-retry')], ['none', ['title'], 0, undefined]);
});

test('for an episode the facts are those of the series', () => {
  for (const [lang, tag, whole, doubt] of [['en', /The series in general/, /about the series as a whole.*which episode or scene/, /of the series, not of any episode or scene/], ['tr', /Dizinin geneli/, /dizinin geneli içindir.*Hangi bölüm/, /dizinin çekim yeri.*hangi bölüm/]]) {
    const s = tv({ lang, kind: 'series', consent: { frame: true } }).open();
    assert.deepEqual([s.state, s.rows], ['none', ['possible', 'title']]);
    s.press('facts-possible');
    assert.match(s.node('facts-card-0').textContent, doubt);
    s.press('facts-back');
    s.press('facts-title');
    assert.match(s.node('facts-card-0').textContent, tag);
    assert.match(s.node('facts-more').textContent, whole);
  }
});

test('permission for one mode is none for another, on the TV and for one that is older', () => {
  const S = o => { const s = tv(o); return s.A.sceneFacts.consent(s.A.sceneFacts.companion()); };
  assert.deepEqual(json(S({ consent: { frame: true, keep: true, dialogue: true } })), { research: true, frame: true, dialogue: false, keep: true, web: 'Wikidata' });
  assert.equal(S({ consent: { web: undefined } }), null);
  assert.equal(S({ consent: { web: 'Other' } }), null);
  assert.equal(S({ consent: { local: true } }), null);
  assert.equal(S({ consent: { id: CLOUD.id } }), null);
  assert.equal(S({ mac: CLOUD, consent: { web: 'Wikidata' } }), null);
  for (const [known, says] of [[OPEN, CLOUD], [CLOUD, OPEN], [LOCAL, OPEN], [OPEN, LOCAL], [OPEN, BLIND], [OPEN, { ...OPEN, id: INSTANCE + '.2:wikidata:vision' }]]) {
    const s = tv({ known, mac: says, consent: { frame: true } }).open();
    assert.deepEqual([s.state, s.now.frames, s.requests.length], ['consent', 0, 0], known.id + ' ' + says.id);
  }
  for (const wrong of [{ ...OPEN, web: 'Other' }, { ...OPEN, web: true }, { ...OPEN, local: true }, { ...OPEN, preview: true }, { ...OPEN, search: 'Brave Search' }, { ...OPEN, analysis: undefined }]) assert.equal(tv({ known: OPEN, mac: wrong, consent: { frame: true } }).open().state, 'failed', JSON.stringify(wrong));
  // What a Velvo without this mode makes of it: its two shapes both need more.
  assert.ok(OPEN.search === null && OPEN.local === undefined && BLIND.search === null && BLIND.local === undefined);
});

test('an answer that claims more than was asked, seen or said is refused or left out', () => {
  const state = (answer, over) => tv({ consent: { frame: true }, answer: () => answer, ...over }).open().state;
  for (const [name, answer] of Object.entries({ 'no state': { ...BRIDGED, vision: undefined }, 'off although offered': { ...BRIDGED, vision: 'off', clues: [] }, 'missing although sent': { ...BRIDGED, vision: 'missing', clues: [] }, 'declined': DECLINED, 'cards of a failed search': { ...BRIDGED, research: 'timeout' },
    'local': { ...BRIDGED, research: 'local' }, 'asked again': { ...BRIDGED, research: 'consent' }, 'from the web': { ...BRIDGED, cards: [card('x', { origin: 'web' })] } })) assert.equal(state(answer), 'failed', name);
  assert.equal(state(BRIDGED, { consent: { research: false } }), 'failed');
  assert.equal(state(BRIDGED, { frame: done => done(null) }), 'failed', 'a guess about a picture that never left');
  assert.equal(state({ ...BRIDGED, research: 'local' }, { mac: LOCAL, consent: { local: true, research: false, frame: true } }), 'failed', 'a place from the web in the local mode');
  const bad = [{ match: 'scene', from: 590, to: 700 }, { match: 'related' }, { match: 'related', clue: 'boat' }, { clue: 'bridge' }, { from: 1, to: 2 }, { template: 'note', kind: 'prop' }, { values: { place: 'x\u202ey' } }, { values: { place: 'www.example.com' } },
    ...['http://www.wikidata.org/wiki/Q1#P915', 'https://www.wikidata.org.example.com/wiki/Q1#P915', 'https://www.wikidata.org/wiki/Q1', 'https://www.wikidata.org/wiki/Q1#P840', 'https://www.wikidata.org/wiki/Q1?x#P915', 'https://www.wikidata.org/wiki/Q01#P915'].map(url => ({ source: { ...SOURCE, url } })),
    { source: { ...SOURCE, title: 'Other' } }, { source: { ...SOURCE, place: undefined } }, { source: { ...SOURCE, place: 'https://example.org/wiki/Q1' } }];
  bad.forEach(over => { const s = tv({ consent: { frame: true }, answer: () => ({ ...BRIDGED, cards: [card('Bad', over), card('Fine')] }) }).open(); assert.deepEqual([s.state, s.rows], ['none', ['title']], JSON.stringify(over)); s.press('facts-title'); assert.deepEqual([s.node('facts-card-0').textContent.includes('Fine'), s.node('facts-card-1')], [true, undefined], JSON.stringify(over)); });
});

test('a picture that is missing or late leaves the places, says so, and is tried again at the next press', () => {
  const facts = { research: 'done', clues: [], cards: [card('Aveiro')] };
  for (const [vision, text, kept] of [['missing', /couldn't be read, so the search went on without it/, false], ['late', /couldn't look at the picture, so/, false], ['busy', /couldn't look at the picture, so/, false], ['none', /recognized nothing it knows/, true]]) {
    const s = tv({ consent: { frame: true }, answer: () => ({ ...facts, vision }), ...(vision === 'missing' ? { frame: done => done(null) } : {}) }).open();
    assert.deepEqual([s.state, s.rows, !!s.node('facts-retry')], ['none', ['title'], !kept], vision);
    assert.match(s.text, text);
    assert.doesNotMatch(s.text, /Possibly|guess/);
    s.open();
    assert.equal(s.requests.length, kept ? 1 : 2, vision);
  }
  const failed = tv({ consent: {}, answer: () => ({ research: 'limit', vision: 'declined', clues: [], cards: [] }) }).open();
  assert.match(failed.text, /search limit was reached/);
  failed.open();
  assert.equal(failed.requests.length, 2);
});

test('the settings show the look-up, the picture and the kept video as separate switches in both languages', () => {
  for (const [lang, label] of [['en', /^Look up on Wikidata\. .*sends only the name to www\.wikidata\.org.*can tell Wikimedia which title/], ['tr', /^Wikidata'da ara\. .*yalnızca yapımın adını gönderir.*hangisinin seçildiğini/]]) {
    const s = tv({ lang, keep: true }), checked = () => ['research', 'dialogue', 'frame', 'keep', 'preview'].map(name => s.node('facts-' + name)).map(node => node ? node.getAttribute('aria-checked') : '-').join(' ');
    s.R.go('settings');
    const press = name => { s.F.set(s.node(name)); s.node(name).onok(); };
    press('tab-facts');
    s.A.translateTree(s.body.querySelector('.panel'));
    assert.equal(checked(), 'false - - - -');
    assert.match(s.node('facts-research').getAttribute('aria-label'), label);
    press('facts-research');
    assert.equal(checked(), 'true - false - -');
    press('facts-frame');
    press('facts-keep');
    assert.equal(checked(), 'true - true true -');
    assert.equal(s.A.sceneFacts.keeps(), 'g1 ' + ID);
    press('facts-research');
    assert.deepEqual([checked(), s.saved.frame, s.saved.keep, s.A.sceneFacts.keeps()], ['false - - - -', false, false, null]);
    press('facts-research');
    assert.equal(checked(), 'true - false - -', 'the picture has to be chosen again');
  }
});
