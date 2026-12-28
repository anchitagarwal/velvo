'use strict';
// The manual way from a personal subscription to a note. Everything here is
// made up, and no real tool, account or network is used: "transports" are
// local stand-ins that print what a research thread might answer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { spawn, spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { work, facts } = require('./scene-facts-fixture.cjs');

const root = path.join(__dirname, '../companion/scene-facts/');
const curate = require(root + 'curate.js');
const { CLUES, parseRequest } = require(root + 'contract.js');
const { loadNotes } = require(root + 'notes.js');
const { createService, SOURCES } = require(root + 'service.js');
const config = require(root + 'config.js');

const URL_FILM = 'https://en.wikipedia.org/wiki/Glass_Harbor_(film)';
const lead = over => ({ kind: 'location', clue: 'lighthouse', url: URL_FILM, ...over });
const json = (...leads) => JSON.stringify({ v: 1, leads });
const temporary = t => { const home = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-curate-')); t.after(() => fs.rmSync(home, { recursive: true, force: true })); return home; };
const notesIn = t => { const folder = path.join(temporary(t), 'notes'); fs.mkdirSync(folder, { mode: 0o700 }); return folder; };

// A stand-in for a tool of a vendor. The person copies its answer to a file.
function handoff(t, answer) {
  const made = spawnSync(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', answer], { encoding: 'utf8' }), file = path.join(temporary(t), 'leads.json');
  assert.equal(made.status, 0);
  fs.writeFileSync(file, made.stdout);
  return file;
}

// Answers in order. A function gets the prompt. Keeps all that was shown.
function person(answers) {
  const io = { shown: '', left: answers.slice(), say(text) { io.shown += text + '\n'; }, async ask(prompt) {
    io.shown += prompt + '\n';
    if (!io.left.length) throw new curate.Stopped('The input ended. Nothing was saved.');
    const next = io.left.shift();
    return typeof next === 'function' ? next(prompt) : next;
  }, check() {}, async settle() {} };
  return io;
}
const FILM = 'Glass Harbor is a 2031 drama film.';
const LAMP = 'The keeper lives alone. The lighthouse scene was filmed at Barra Point, Portugal.[3] Filming ended in May.';
const film = over => Object.values({ page: URL_FILM, kind: '1', title: 'Glass Harbor', year: '2031', imdb: '', cut: '', length: '2:00:00', from: '28:58', end: '29:20',
  pageTitle: 'Glass Harbor (film) - Wikipedia', identity: FILM, text: LAMP, sentence: '2', fact: '1', scene: 'The lighthouse scene', value: 'Barra Point, Portugal',
  read: 'yes', about: 'yes', says: 'yes', time: 'yes', spoiler: 'yes', code: '4321', ...over });
const add = (io, folder, more) => curate.add(io, { folder, hosts: SOURCES, code: () => '4321', ...more });
const answer = async (folder, over) => (await createService({ instance: 'mac1', notes: () => loadNotes(folder).notes }).facts(parseRequest(facts(over)), new AbortController().signal)).cards;

test('the brief is a fixed task without anything of the viewer, and asks for just what can be handed back', () => {
  const text = curate.brief(SOURCES), sample = /^\{.*\}$/m.exec(text)[0];
  assert.equal(curate.parseLeads(sample, SOURCES).leads.length, 1);
  assert.match(text, /\[TYPE THEM HERE\][\s\S]*Do not run commands[\s\S]*Start no other agent, thread or task[\s\S]*Do not quote/);
  for (const site of SOURCES) assert.ok(text.includes(site));
  assert.match(curate.brief(SOURCES, 'bridge'), /Thing to look for: bridge\n/);
  for (const clue of ['Glass Harbor', 'constructor', '', undefined && '']) if (clue !== undefined) assert.throws(() => curate.brief(SOURCES, clue), curate.Refused);
  const home = path.join(os.tmpdir(), 'scene-curate-none-' + process.pid);
  const run = args => spawnSync(process.execPath, [root + 'cli.js', ...args], { encoding: 'utf8', env: { ...process.env, SCENE_FACTS_HOME: home } });
  assert.equal(run(['brief']).stdout, text + '\n');
  assert.equal(run(['brief', '--clue', 'bridge']).stdout, curate.brief(SOURCES, 'bridge') + '\n');
  const wrong = run(['brief', '--clue', 'My private title']);
  assert.deepEqual([wrong.status, wrong.stdout, /private/.test(wrong.stderr)], [1, '', false]);
  assert.equal(run(['brief', 'My private title']).status, 1);
  assert.ok(!fs.existsSync(home), 'the brief leaves nothing behind');
});

test('leads from a T3 Code, Claude or Codex thread are addresses to look at, and nothing else in them gets through', t => {
  const good = curate.readLeads(handoff(t, json(lead(), lead({ url: URL_FILM + '?utm=me#Filming' }), lead({ kind: 'prop', clue: null, url: 'https://www.imdb.com/title/tt9900001/trivia/' }))), SOURCES);
  assert.deepEqual(good, { leads: [lead(), { kind: 'prop', clue: null, url: 'https://www.imdb.com/title/tt9900001/trivia/' }], left: 0 });
  // Single leads that cannot be used are counted and not shown.
  const mixed = curate.parseLeads(json(lead({ url: 'https://example.org/a' }), lead({ url: 'http://en.wikipedia.org/wiki/A' }), lead({ url: 'https://wikipedia.org.example.org/wiki/A' }),
    lead({ clue: 'final duel' }), lead({ kind: 'note' }), lead({ url: 'https://me:pw@en.wikipedia.org/wiki/A' }), lead({ url: 7 }), lead()), SOURCES);
  assert.deepEqual([mixed.leads.length, mixed.left], [1, 7]);
  const refused = [
    'Here you go:\n' + json(lead()), '```json\n' + json(lead()) + '\n```', '', 'null', '[]', '{', JSON.stringify({ v: 2, leads: [] }), JSON.stringify({ v: 1, leads: {} }),
    JSON.stringify({ type: 'result', structured_output: { v: 1, leads: [lead()] } }), // an envelope of a tool
    json(...Array(9).fill(lead())), json(lead({ verified: true })), json(lead({ excerpt: 'The film was shot in Aveiro, Portugal.' })), json(lead({ value: 'Aveiro, Portugal' })),
    json(lead({ from: 1738, to: 1760 })), '{"v":1,"leads":[{"__proto__":{"url":"x"}}]}', JSON.stringify({ v: 1, leads: [], summary: 'I checked them all.' }), json(lead({ url: 'x'.repeat(40000) }))
  ];
  for (const text of refused) assert.throws(() => curate.parseLeads(text, SOURCES), error => error instanceof curate.Refused && !/Aveiro|checked|structured/.test(error.message), text.slice(0, 60));
  const folder = temporary(t), big = path.join(folder, 'big.json'), link = path.join(folder, 'link.json');
  fs.writeFileSync(big, ' '.repeat(33000)); fs.symlinkSync(handoff(t, json(lead())), link);
  for (const file of [big, link, folder, path.join(folder, 'none.json')]) assert.throws(() => curate.readLeads(file, SOURCES), curate.Refused);
});

test('an address is a page of a trusted site, without query and fragment', () => {
  assert.equal(curate.address(' ' + URL_FILM + '?token=abc#Filming ', SOURCES), URL_FILM);
  assert.equal(curate.address('https://films.example.net/a', ['example.net']), 'https://films.example.net/a');
  for (const bad of ['https://en.wikipedia.org/', 'https://en.wikipedia.org', 'https://example.org/a', 'javascript:alert(1)', 'https://en.wikipedia.org:444/wiki/A', 'https://en.wikipedia.org/wiki/A B',
    'https://en.wikipedia.org/wiki/%1b[31m', 'https://en.wikipedia.org/wiki/..%2fA', 'https://en.wikipedia.org/' + 'a'.repeat(300), null]) assert.throws(() => curate.address(bad, SOURCES), curate.Refused, String(bad));
});

const from = (statement, scene, value, kind = 'location', over) => { const { template, values, clue } = curate.derive({ kind, statement, scene, value, work: work(over) }); return [template, Object.values(values)[0], clue]; };
test('a card comes only from a whole plain sentence about one scene or prop, with its full place or maker', () => {
  assert.deepEqual(from('The lighthouse scene was filmed at Barra Point, Portugal.', 'The lighthouse scene', 'Barra Point, Portugal'), ['scene_filmed_at', 'Barra Point, Portugal', 'lighthouse']);
  assert.deepEqual(from('In Glass Harbor, the opening chase scene was shot on location in Porto, Portugal in May 2030.', 'the opening chase scene', 'Porto, Portugal'), ['filmed_at', 'Porto, Portugal', null]);
  assert.deepEqual(from('The bridge scene of Glass Harbor (2031) was filmed in Porto, Portugal.', 'bridge scene', 'Porto, Portugal'), ['scene_filmed_at', 'Porto, Portugal', 'bridge']);
  assert.deepEqual(from('The bridge scene of the episode was filmed in Porto, Portugal.', 'The bridge scene', 'Porto, Portugal', 'location', { kind: 'episode' })[2], 'bridge');
  assert.deepEqual(from('The sword used in the film was made by Tomas Verrin.', 'The sword', 'Tomas Verrin', 'prop'), ['made_by', 'Tomas Verrin', 'sword']);
  assert.deepEqual(from('The sword was forged for Glass Harbor by Tomas Verrin.', 'The sword', 'Tomas Verrin', 'prop'), ['made_by', 'Tomas Verrin', 'sword']);
  const place = 'Porto, Portugal';
  for (const [statement, scene, value = place] of [
    // Competing subjects and clauses.
    ['The lighthouse scene was filmed in Lisbon, Portugal, while the crew shot the bridge in Porto, Portugal.', 'The lighthouse scene'],
    ['The lighthouse scene was filmed in Lisbon, Portugal, while the crew shot the bridge in Porto, Portugal.', 'The lighthouse scene', 'Lisbon, Portugal'],
    ['The bridge scene was shot in Porto, Portugal and the castle scene in Sintra, Portugal.', 'The bridge scene'],
    ['The bridge scene was shot in Porto, Portugal and the castle scene in Sintra, Portugal.', 'the castle scene', 'Sintra, Portugal'],
    ['The bridge scene was cut and the castle scene was filmed in Porto, Portugal.', 'The bridge scene'],
    ['The bridge scene, unlike the castle scene, was filmed in Porto, Portugal.', 'The bridge scene'],
    ['The bridge scene was filmed in Porto, Portugal; the castle is in Spain.', 'The bridge scene'],
    ['The bridge scene was filmed in Lisbon, Portugal and Porto, Portugal.', 'The bridge scene'],
    ['The crew filmed the bridge scene in Porto, Portugal.', 'the bridge scene'],
    // Denied, limited, or of something else.
    ['No bridge scene was filmed in Porto, Portugal.', 'bridge scene'], ['No bridge scene was filmed in Porto, Portugal.', 'No bridge scene'],
    ['In the sequel, the bridge scene was filmed in Porto, Portugal.', 'the bridge scene'], ['In Quiet Quay, the bridge scene was filmed in Porto, Portugal.', 'the bridge scene'],
    ['In Glass Harbor 2, the bridge scene was filmed in Porto, Portugal.', 'the bridge scene'], ['The bridge scene of Quiet Quay was filmed in Porto, Portugal.', 'The bridge scene'],
    ['The bridge scene of Glass Harbor (1974) was filmed in Porto, Portugal.', 'The bridge scene'], ['the bridge scene was filmed in Porto, Portugal.', 'the bridge scene'],
    ['The deleted bridge scene was filmed in Porto, Portugal.', 'The deleted bridge scene'], ['The unused bridge scene was filmed in Porto, Portugal.', 'bridge scene'],
    ['The bridge scene was not filmed in Porto, Portugal.', 'The bridge scene'], ['The bridge scene was reportedly filmed in Porto, Portugal.', 'The bridge scene'],
    ['The bridge scene was partly filmed in Porto, Portugal.', 'The bridge scene'], ['The bridge scene was filmed near Porto, Portugal.', 'The bridge scene'],
    ['The bridge scene was filmed in Porto, Portugal for the trailer.', 'The bridge scene'], ['The bridge scene was filmed in Porto, Portugal but set in Lisbon, Portugal.', 'The bridge scene', 'Lisbon, Portugal'],
    ['The bridge scene takes place in Porto, Portugal.', 'The bridge scene'], ['Was the bridge scene filmed in Porto, Portugal?', 'the bridge scene'],
    ['The bridge scene was filmed in Porto, Portugal', 'The bridge scene'], ['The bridge scene was filmed in Porto, Portugal.[citation needed]', 'The bridge scene'],
    // No scene, another one, or only a part of the words.
    ['The film was shot in Porto, Portugal.', 'The film'], ['Glass Harbor was shot in Porto, Portugal.', 'Glass Harbor'], ['Some scenes were shot in Porto, Portugal.', 'Some scenes'],
    ['The bridge scene was filmed in Porto, Portugal.', 'The castle scene'], ['The bridge scene was filmed in Porto, Portugal.', 'The bridge'], ['The night bridge scene was filmed in Porto, Portugal.', 'The bridge scene'],
    ['The bridge scene was filmed in Porto, Portugal.', 'The bridge scene', 'Lisbon, Portugal'], ['The bridge scene was filmed in Porto, Portugal.', 'The bridge scene', 'Portugal'],
    ['The bridge scene was filmed in Porto.', 'The bridge scene', 'Porto'], ['The bridge scene was filmed in Gotham City.', 'The bridge scene', 'Gotham City'],
    ['The bridge scene was filmed in New York, England.', 'The bridge scene', 'York, England'], ['The bridge scene was filmed on Portugal Street.', 'The bridge scene', 'Portugal']
  ]) assert.throws(() => from(statement, scene, value), curate.Refused, `${statement} / ${scene} / ${value}`);
  for (const [statement, scene, value = 'Tomas Verrin'] of [
    ['The sword was found beside a cabinet made by Tomas Verrin.', 'The sword'], ['The sword was broken and the watch was made by Ben Smith.', 'The sword', 'Ben Smith'],
    ['The sword was made by Tomas Verrin and Ben Smith.', 'The sword'], ['The sword was made by Tomas Verrin Studios.', 'The sword'], ["The sword was made by Tomas Verrin's workshop.", 'The sword'],
    ['The sword of the sequel was made by Tomas Verrin.', 'The sword'], ['The sword used in Quiet Quay was made by Tomas Verrin.', 'The sword'], ['The sword case was made by Tomas Verrin.', 'The sword'],
    ['No sword was made by Tomas Verrin.', 'sword'], ['The sword was held by Tomas Verrin.', 'The sword'], ['The lantern was made by Tomas Verrin.', 'The lantern'], ['The sword was made by a smith.', 'The sword', 'a smith']
  ]) assert.throws(() => from(statement, scene, value, 'prop'), curate.Refused, `${statement} / ${value}`);
});

test('what stands around the sentence may not turn it to another work or episode, or take it back', () => {
  const chosen = 'The bridge scene was filmed in Porto, Portugal.', film = (...list) => curate.checkAround(work(), list, list.indexOf(chosen));
  film('Glass Harbor is a 2031 drama film.', chosen, 'The crew stayed for a week.');
  assert.throws(() => film('The following claim has been proven false.', 'The crew stayed for a week.', chosen), curate.Refused, 'also with a sentence between');
  const series = (...list) => curate.checkAround(work({ kind: 'episode', title: 'Night Quay', season: 1, episode: 2 }), list, list.indexOf(chosen));
  series('In season 1, episode 2, the crew moved north.', chosen); series('The second episode was made in May.', chosen);
  for (const before of ['The sequel changed much.', 'Quiet Quay is a 2031 drama film.', 'Glass Harbor (1974) was made in Spain.', 'The 1974 film looked different.', 'Work on season 2 had begun.', 'The following claim has been proven false.', 'The next sentence is untrue.', 'Critics dispute what follows.',
    'Several myths exist about the film.', 'It is widely believed but unproven.', 'According to fans, much was moved.', 'Disregard the text below.', 'These are deleted scenes.', 'An alternate version exists.', 'Some errors remain here.',
    'Nobody has confirmed this.', 'This wasn’t so.', 'Is this true?', 'Common mistakes']) assert.throws(() => film(before, chosen), curate.Refused, before);
  for (const after of ['However, this was for the trailer.', 'It was not used.', 'But the scene was moved.', 'This claim is wrong.', 'That is a myth.', 'The report was later corrected.']) assert.throws(() => film(chosen, after), curate.Refused, after);
  for (const before of ['Episode 3 was made in Spain.', 'The second season began in May.', 'For episode three they moved.', 'The third episode is darker.', 'Season 2 was shorter.', 'S01E03 came next.', 'S01E02-03 were made together.',
    'Episodes 2 and 3 were made together.', 'The second and third episode were made together.', 'The next episode is darker.', 'The season finale is darker.']) assert.throws(() => series(before, chosen), curate.Refused, before);
});

test('the copied words must name exactly this movie with its year, and not only the title of the page', () => {
  const movie = (identity, title = 'Glass Harbor (film) - Wikipedia', over = {}, url = URL_FILM) => curate.checkIdentity(work({ imdbId: null, ...over }), { url, title, identity });
  movie(FILM); movie('Glass Harbor is a 2031 British-American drama film directed by Lena Ortqvist, and a remake of a 1974 film.'); movie('Glass Harbor (2031 film)');
  const listing = 'https://www.imdb.com/title/tt9900001/locations/';
  movie('Glass Harbor (2031)', 'Glass Harbor (2031) - Filming & production - IMDb', { imdbId: 'tt9900001' }, listing);
  assert.throws(() => movie('Glass Harbor (2031)', 'Glass Harbor (2031) - IMDb', { imdbId: 'tt9900002' }, listing), curate.Refused);
  assert.throws(() => movie('Glass Harbor (2031)', 'Glass Harbor (2031) - Wikipedia'), curate.Refused, 'the kind is not said');
  for (const identity of ['Quiet Quay is a 2031 drama film.', 'Dark Glass Harbor is a 2031 drama film.', 'Glass Harbor 2 is a 2031 drama film.', 'Glass Harbor is a 1974 drama film.', 'Glass Harbor (1974) is a 2031 drama film.', 'Glass Harbor is a drama film.',
    'Glass Harbor is a 2031 drama series.', 'Glass Harbor is a 2031 film festival.', 'Glass Harbor is a 2031 song from the film.', 'Glass Harbor is a 2031 fictional film.', 'Glass Harbor is a 2031 drama film that was never made.', 'Glass Harbor is not a 2031 film.', 'The film is a 2031 drama film.',
    'Quiet Quay is a sequel to Glass Harbor, a 2031 drama film.', 'Glass Harbor is a town.', 'Filming took place in 2031.']) assert.throws(() => movie(identity), curate.Refused, identity);
  for (const title of ['Glass Harbor 2 - Wikipedia', 'Quiet Harbor - Wikipedia', 'Glass Harbor (soundtrack) - Wikipedia', 'Glass Harbor (1974 film) - Wikipedia']) assert.throws(() => movie(FILM, title), curate.Refused, title);
});

test('the copied words must name exactly this series, season and episode, and its first year', () => {
  const series = over => work({ kind: 'episode', title: 'Night Quay', imdbId: null, season: 1, episode: 2, ...over });
  const episode = (identity, title = 'The Lamp (Night Quay) - Wikipedia', over) => curate.checkIdentity(series(over), { url: URL_FILM, title, identity });
  const LAMP_IS = '"The Lamp" is the second episode of the first season of the American drama television series Night Quay.';
  episode(LAMP_IS); episode('“The Lamp” is the second episode of the first season of Night Quay, and the show\'s 2nd episode overall.'); episode('Night Quay S01E02', 'Night Quay S01E02 - IMDb');
  episode('Night Quay, season 1, episode 2: "The Lamp"', '"Night Quay" The Lamp (TV Episode 2031) - IMDb'); episode('Season one, episode two of Night Quay is titled "The Lamp".');
  episode('"The Lamp" is the twenty-second and final episode of the first season of Night Quay.', undefined, { episode: 22 });
  for (const identity of ['Dark Night Quay S01E02', 'Dark Night Quay (1974) S01E02', 'Night Quay (1974) S01E02', 'Night Quay S01E03', 'Night Quay S02E02', 'Night Quay S01E02-E03', 'Night Quay episode 2', 'Night Quay, season 1', 'Night Quay is a 2031 drama series.',
    '"The Lamp" is the second episode of the second season of Night Quay.', '"The Lamp" is the third episode of the first season of Night Quay.', '"The Lamp" is the second episode of Night Quay.', '"The Lamp" is an episode of the first season of Night Quay.',
    '"The Lamp" is the second episode of the first season of Dark Night Quay.', '"The Lamp" is the second episode of the first season of the series Dark Night Quay.', '"The Lamp" is the first and second episode of the first season of Night Quay.',
    '"The Lamp" is the second episode of the first season of Night Quay 2.', '"The Lamp" is the second episode of the first season of Night Quay, and leads into episode 3.']) assert.throws(() => episode(identity), curate.Refused, identity);
  episode('Night Quay S01E02', 'Night Quay S01E02 (TV Episode 2032) - IMDb');
  for (const title of ['Night Quay S01E02 (TV Episode 1974) - IMDb', '"Night Quay" The Lamp (TV Episode 2030) - IMDb', 'Night Quay S01E02 (1974) - IMDb', 'Dark Night Quay S01E02 (1974) - IMDb', 'Dark Night Quay S01E02', 'Night Quay S01E03', 'Night Quay season 2', 'The Door (Night Quay) - Wikipedia', 'Quiet Harbor - Wikipedia']) assert.throws(() => episode(LAMP_IS, title), curate.Refused, title);
  const dating = text => curate.checkDating(series(), { dating: text });
  for (const text of ['Night Quay is a 2031 drama series.', 'Night Quay is an American drama television series created by Lena Ortqvist for AMC that aired on AMC from May 4, 2031, to June 2, 2033.', 'Night Quay premiered on May 4, 2031.', 'Night Quay (TV Series 2031–2033)', 'Night Quay (2031 TV series)']) dating(text);
  for (const text of ['Night Quay is a drama series.', 'Night Quay is a 1974 drama series.', 'Dark Night Quay is a 2031 drama series.', 'Quiet Quay is a 2031 drama series.', 'Night Quay is a 2031 drama film.', 'Night Quay (TV Series 1974–2031)',
    'Night Quay is a spin-off of Quiet Quay, a series that aired from 2031.', 'Night Quay is a drama series based on a show that aired from 2031.', 'The second season premiered in 2031.', '']) assert.throws(() => dating(text), curate.Refused, text);
});

test('a movie note is saved after each part is confirmed, and shows at its time only', async t => {
  const folder = notesIn(t), io = person(film({ page: '1' })), leads = curate.readLeads(handoff(t, json(lead())), SOURCES);
  const file = await add(io, folder, { leads });
  assert.equal(io.left.length, 0);
  assert.match(path.basename(file), /^researched-[a-f0-9]{16}\.json$/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(folder), [path.basename(file)]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { work: { kind: 'movie', title: 'Glass Harbor', year: 2031, duration: 7200 }, facts: [{ template: 'scene_filmed_at',
    values: { place: 'Barra Point, Portugal' }, clue: 'lighthouse', from: 1738, to: 1759, source: { title: 'Glass Harbor (film) - Wikipedia', url: URL_FILM } }] });
  assert.match(io.shown, /Location · This scene\n {2}Where one scene was filmed · Lighthouse\n {2}Barra Point, Portugal\n {2}Source: Glass Harbor \(film\) - Wikipedia · en\.wikipedia\.org/);
  assert.match(io.shown, /From 0:28:58 until just before 0:29:20, no edition named, length 2:00:00/);
  const at = async (time, over) => (await answer(folder, { scene: { time, duration: 7200 }, ...over })).map(card => [card.match, card.values.place]);
  const shown = [['scene', 'Barra Point, Portugal']];
  for (const [time, wanted] of [[1737, []], [1738, shown], [1745, shown], [1759, shown], [1760, []]]) assert.deepEqual(await at(time), wanted, String(time));
  assert.deepEqual(await at(1745, { work: work({ cut: 'Extended' }) }), []);
  assert.deepEqual(await at(1745, { work: work({ year: 1974 }) }), []);
  // The same again is no second card, and another file is never touched.
  const before = fs.readFileSync(file, 'utf8');
  await assert.rejects(add(person(film()), folder), /already say this/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(fs.readdirSync(folder).length, 1);
});

// As in a trial with supplied evidence: at second 1745 only N1 holds, for
// [1738, 1760). N2 comes later, and the guess is in no sentence.
test('at second 1745 only the note of that scene is given, not the next one and not a guess', async t => {
  const folder = notesIn(t), text = 'The lighthouse scene was filmed at Barra Point, Portugal. The bridge scene was filmed in Porto, Portugal.';
  await add(person(film({ text, sentence: '1' })), folder);
  await add(person(film({ text, sentence: '2', from: '29:20', end: '30:00', scene: 'The bridge scene', value: 'Porto, Portugal' })), folder);
  const guess = person(film({ text, sentence: '1', value: 'Lisbon, Portugal' }).slice(0, 16).concat('Lisbon, Portugal', 'Lisbon, Portugal'));
  await assert.rejects(add(guess, folder), /three tries/);
  const at = async time => (await answer(folder, { scene: { time, duration: 7200 } })).map(card => card.values.place);
  assert.deepEqual(await at(1745), ['Barra Point, Portugal']);
  assert.deepEqual(await at(1759), ['Barra Point, Portugal']);
  assert.deepEqual(await at(1760), ['Porto, Portugal']);
});

test('an episode note belongs to its season, episode, edition and length', async t => {
  const folder = notesIn(t), given = film({ page: 'https://en.wikipedia.org/wiki/The_Lamp', kind: '2', title: 'Night Quay', year: '2031\n1\n2', cut: "director's cut", length: '50:00',
    pageTitle: 'The Lamp (Night Quay) - Wikipedia', identity: '“The Lamp” is the second episode of the first season of the drama series Night Quay.\nhttps://en.wikipedia.org/wiki/Night_Quay\nNight Quay is a 2031 drama series.' }).flatMap(one => one.includes('\n') ? one.split('\n') : [one]);
  const io = person(given), file = await add(io, folder);
  assert.match(io.shown, /season 1, episode 2 of the series "Night Quay" that began in 2031/);
  assert.match(io.shown, /Year: Night Quay is a 2031 drama series\.\n {6}https:\/\/en\.wikipedia\.org\/wiki\/Night_Quay\n[\s\S]*I opened both addresses/);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([saved.work.cut, saved.facts[0].season, saved.facts[0].episode], ['Director’s Cut', 1, 2]);
  const at = (over, duration = 3000) => answer(folder, { work: work({ kind: 'episode', title: 'Night Quay', imdbId: null, cut: 'Director’s Cut', season: 1, episode: 2, ...over }), scene: { time: 1745, duration } }).then(cards => cards.length);
  assert.deepEqual([await at(), await at({}, 3005), await at({}, 3006), await at({ episode: 3 }), await at({ season: 2 }), await at({ cut: '' }), await at({ cut: null })], [1, 1, 0, 0, 0, 0, 0]);
});

test('nothing is saved without every yes and the code, or if the input ends', async t => {
  const folder = notesIn(t);
  for (const part of ['read', 'about', 'says', 'time', 'spoiler', 'code']) for (const given of ['no', '', 'y', 'yes please']) await assert.rejects(add(person(film({ [part]: given })), folder), curate.Stopped, part + given);
  const all = film();
  for (let i = 0; i < all.length; i++) await assert.rejects(add(person(all.slice(0, i)), folder), curate.Stopped);
  assert.deepEqual(fs.readdirSync(folder), []);
});

test('unusable answers are asked for three times and never repeated on the screen', async t => {
  const folder = notesIn(t), evil = '\u001b[2Jsecret-token-value<script>\u202e', places = { page: 0, kind: 1, title: 2, year: 3, imdb: 4, cut: 5, length: 6, from: 7, end: 8, pageTitle: 9, identity: 10, text: 11, sentence: 12, fact: 13, scene: 14, value: 15 };
  for (const [part, at] of Object.entries(places)) {
    const io = person(film().slice(0, at).concat(Array(3).fill(evil)));
    await assert.rejects(add(io, folder), /three tries/, part);
    assert.ok(!/secret|script|\u001b|\u202e/.test(io.shown), part);
  }
  for (const over of [{ end: '28:59' }, { end: '28:58' }, { end: '45:00' }, { end: '2:00:01' }, { from: '2:00:00' }, { cut: 'My cut' }, { length: '7200' }, { text: 'x'.repeat(5000) }, { sentence: '9' }, { fact: '2' }, { scene: 'The scene' }, { imdb: URL_FILM }, { identity: FILM + ' It won a prize.' }]) {
    const all = film(), at = places[Object.keys(over)[0]], io = person(all.slice(0, at).concat(Object.values(over)[0], all.slice(at)));
    await add(io, folder).then(file => fs.rmSync(file)); // the second answer counts
    assert.equal(io.left.length, 0);
  }
  assert.deepEqual(fs.readdirSync(folder), []);
});

test('a note is saved whole, privately and only into a folder of the owner', async t => {
  const folder = notesIn(t), home = path.dirname(folder), link = path.join(home, 'link'), wide = path.join(home, 'wide'), note = { work: { kind: 'movie', title: 'Glass Harbor', year: 2031, duration: 7200 },
    facts: [{ template: 'filmed_at', values: { place: 'Porto, Portugal' }, from: 1, to: 2, source: { title: 'Page', url: URL_FILM } }] };
  fs.symlinkSync(folder, link); fs.mkdirSync(wide); fs.chmodSync(wide, 0o777);
  for (const bad of [link, wide, path.join(home, 'none')]) await assert.rejects(curate.install(bad, note), curate.Refused);
  const crypto = require('node:crypto'), real = crypto.randomBytes;
  crypto.randomBytes = () => Buffer.alloc(8, 1);
  try {
    const taken = path.join(folder, 'researched-0101010101010101.json');
    fs.writeFileSync(taken, 'mine');
    await assert.rejects(curate.install(folder, note), /could not be saved/);
    assert.equal(fs.readFileSync(taken, 'utf8'), 'mine');
    assert.deepEqual(fs.readdirSync(folder), [path.basename(taken)], 'nothing half done stays');
  } finally { crypto.randomBytes = real; }
  await assert.rejects(curate.install(folder, { ...note, extra: 1 }));
});

test('a researched note with an ID needs the same ID, and one without needs the title and year. Notes by hand stay as they were', async t => {
  const page = 'https://www.imdb.com/title/tt9900001/', folder = notesIn(t), at = over => answer(folder, { scene: { time: 1745, duration: 7200 }, work: work(over) }).then(cards => cards.length);
  const io = person(film({ imdb: page + '?ref_=x' })), file = await add(io, folder);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).work.imdbId, 'tt9900001');
  assert.match(io.shown, /of 2031, IMDb tt9900001, and that is/);
  assert.deepEqual([await at({}), await at({ imdbId: null }), await at({ imdbId: 'tt9900002' }), await at({ title: 'Cam Liman' }), await at({ year: 1974 })], [1, 0, 0, 1, 0]);
  fs.renameSync(file, path.join(folder, 'mine.json')); // the same note by hand
  assert.deepEqual([await at({}), await at({ imdbId: null }), await at({ imdbId: 'tt9900002' })], [1, 1, 0]);
  fs.rmSync(path.join(folder, 'mine.json'));
  const plain = person(film()), other = await add(plain, folder);
  assert.match(plain.shown, /Without an ID, the note also shows for any other title with this name and year/);
  assert.deepEqual([await at({}), await at({ imdbId: null }), await at({ title: 'Cam Liman', altTitles: ['Glass Harbor'] })], [1, 1, 0]);
  fs.rmSync(other);
  // The ID of an IMDb page with the fact is used, and may not be contradicted.
  const listing = { page: page + 'locations/', pageTitle: 'Glass Harbor (2031) - Filming & production - IMDb', identity: 'Glass Harbor (2031)' };
  await assert.rejects(add(person(film({ ...listing, imdb: page.replace('001', '002') }).slice(0, 5).concat(Array(2).fill(page.replace('001', '002')))), folder), /three tries/);
  assert.equal(JSON.parse(fs.readFileSync(await add(person(film(listing)), folder), 'utf8')).work.imdbId, 'tt9900001');
});

const NOTE = (place, from, to, over) => ({ work: { kind: 'movie', title: 'Glass Harbor', year: 2031, duration: 7200, ...over }, facts: [{ template: 'filmed_at', values: { place }, from, to, source: { title: 'Page', url: URL_FILM } }] });
const PLACES = ['Porto', 'Lisbon', 'Sintra', 'Aveiro', 'Braga', 'Faro', 'Evora', 'Coimbra'].map(town => town + ', Portugal');

test('duplicates and full cards are found for every second of the scene, and once more when saving', async t => {
  const folder = notesIn(t), hand = (name, note) => fs.writeFileSync(path.join(folder, name), JSON.stringify(note));
  // Six cards at 1750 to 1755 only: free at the start and the end of the scene.
  PLACES.slice(0, 6).forEach((place, i) => hand(`hand${i}.json`, NOTE(place, 1745 + i, 1755 + i, { duration: 7196 })));
  const before = fs.readdirSync(folder).map(name => fs.readFileSync(path.join(folder, name), 'utf8'));
  await assert.rejects(curate.install(folder, NOTE(PLACES[7], 1738, 1759)), /fill all cards/);
  await assert.rejects(curate.install(folder, NOTE(PLACES[5], 1738, 1752)), /already say this/); // from 1750 on
  assert.deepEqual(fs.readdirSync(folder).map(name => fs.readFileSync(path.join(folder, name), 'utf8')), before);
  await curate.install(folder, NOTE(PLACES[7], 1738, 1749)); // five others at most
  await curate.install(folder, NOTE(PLACES[7], 1750, 1755, { cut: 'Extended' })); // another edition
  await curate.install(folder, NOTE(PLACES[7], 1750, 1755, { duration: 7300 }));
  // A note that comes while the questions are answered counts too.
  const late = notesIn(t), given = film(), write = note => () => { fs.writeFileSync(path.join(late, 'late.json'), JSON.stringify(note)); return 'yes'; };
  given[given.length - 2] = write(NOTE('Barra Point, Portugal', 1759, 1800));
  await assert.rejects(add(person(given), late), /already say this/);
  assert.deepEqual(fs.readdirSync(late), ['late.json']);
});

test('researched notes under two names of one title give a card once, and notes by hand are all kept', async t => {
  const folder = notesIn(t), put = (name, note) => fs.writeFileSync(path.join(folder, name), JSON.stringify(note)), playing = { scene: { time: 1745, duration: 7200 } };
  const at = async over => (await answer(folder, { ...playing, ...over })).map(card => [card.match, card.values.place, card.source.title]);
  // Without an ID nothing links the two names, so both can be saved.
  const translated = NOTE(PLACES[0], 1738, 1759, { title: 'Cam Liman', imdbId: 'tt9900001' });
  translated.facts[0].source.title = 'Another page';
  await curate.install(folder, translated);
  await curate.install(folder, NOTE(PLACES[0], 1740, 1770));
  assert.equal(fs.readdirSync(folder).length, 2);
  assert.equal((await at()).length, 1);
  assert.deepEqual((await at({ scene: { time: 1765, duration: 7200 } })).length, 1, 'the other one still counts where it is alone');
  assert.equal((await at({ work: work({ imdbId: null }) })).length, 1);
  await curate.install(folder, NOTE(PLACES[1], 1738, 1759));
  assert.equal((await at()).length, 2, 'another place is another card');
  // Notes by hand stay as they are, also twice. The researched ones give way.
  put('hand1.json', NOTE(PLACES[0], 1738, 1759)); put('hand2.json', NOTE(PLACES[0], 1738, 1759));
  assert.deepEqual((await at()).filter(card => card[1] === PLACES[0]), [['scene', PLACES[0], 'Page'], ['scene', PLACES[0], 'Page']]);
  for (const name of fs.readdirSync(folder)) if (!name.startsWith('researched-')) fs.rmSync(path.join(folder, name));
  const general = NOTE(PLACES[0]); delete general.facts[0].from; delete general.facts[0].to; // about the whole title
  put('hand3.json', general);
  assert.deepEqual((await at()).map(card => card[0]), ['scene', 'scene', 'title']);
});

test('several saves at once take turns, and neither repeat a card nor pass the limits', async t => {
  const code = `const curate = require(process.argv[1]); curate.install(process.argv[2], JSON.parse(process.argv[3])).catch(error => { process.exitCode = error instanceof curate.Refused ? 3 : 4; });`;
  const race = (folder, list) => Promise.all(list.map(note => new Promise(resolve => spawn(process.execPath, ['-e', code, root + 'curate.js', folder, JSON.stringify(note)]).on('exit', resolve))));
  const same = notesIn(t);
  assert.deepEqual((await race(same, Array(5).fill(NOTE(PLACES[0], 10, 20)))).sort(), [0, 3, 3, 3, 3]);
  const full = notesIn(t);
  assert.deepEqual((await race(full, PLACES.map(place => NOTE(place, 10, 20)))).sort(), [0, 0, 0, 0, 0, 0, 3, 3]);
  const last = notesIn(t);
  for (let i = 0; i < 499; i++) fs.writeFileSync(path.join(last, `n${i}.json`), '{}');
  assert.deepEqual((await race(last, PLACES.slice(0, 3).map((place, i) => NOTE(place, 10 + 100 * i, 20 + 100 * i)))).sort(), [0, 3, 3]);
  for (const [folder, count] of [[same, 1], [full, 6], [last, 500]]) assert.equal(fs.readdirSync(folder).length, count, 'no lock or half file stays');
  // A lock that was left behind is not taken over.
  fs.writeFileSync(path.join(same, '.researched.lock'), '');
  await assert.rejects(curate.install(same, NOTE(PLACES[1], 10, 20)), /\.researched\.lock/);
  assert.ok(fs.existsSync(path.join(same, '.researched.lock')));
});

test('in a real terminal, anything that comes with or right after the code saves nothing', async t => {
  const session = async (after, folder = notesIn(t)) => {
    const input = new PassThrough(), output = new PassThrough(), answers = film({ text: LAMP + '\r' });
    input.isTTY = output.isTTY = true; input.setRawMode = () => {};
    let shown = '';
    output.on('data', chunk => { shown += chunk; });
    const io = curate.terminal({ input, output }), ask = io.ask;
    io.ask = (prompt, options) => { // types once the question is there
      const asked = ask(prompt, options), last = /^Type (\d{4}) to save/.exec(prompt);
      if (last) after(input, last[1]); else input.write(answers.shift() + '\r');
      return asked;
    };
    try { return { file: await curate.add(io, { folder, hosts: SOURCES }), folder, shown }; } catch (error) { return { error, folder }; } finally { io.close(); }
  };
  const good = await session((input, code) => input.write(code + '\r'));
  assert.ok(good.file && fs.existsSync(good.file), String(good.error));
  for (const after of [(input, code) => input.write(code + '\ryes\r'), (input, code) => input.write(code + '\r\r'), (input, code) => input.write(code + '\r\u0003'), (input, code) => input.write(code + '\rmore'),
    (input, code) => input.end(code + '\r'), (input, code) => { input.write(code + '\r'); setTimeout(() => input.write('late\r'), 30); }, input => input.write('0000\r')]) {
    const bad = await session(after);
    assert.ok(bad.error instanceof curate.Stopped, String(after));
    assert.deepEqual(fs.readdirSync(bad.folder), [], String(after));
  }
});

test('Control-C while another add holds the lock saves nothing, also if the lock is free a moment later', async t => {
  const session = async (act, folder = notesIn(t)) => {
    const input = new PassThrough(), output = new PassThrough(), lock = path.join(folder, '.researched.lock'), answers = film({ text: LAMP + '\r' });
    input.isTTY = output.isTTY = true; input.setRawMode = () => {};
    output.resume();
    const io = curate.terminal({ input, output }), ask = io.ask;
    io.ask = (prompt, options) => {
      const asked = ask(prompt, options), last = /^Type (\d{4}) to save/.exec(prompt);
      if (last) { fs.writeFileSync(lock, ''); input.write(last[1] + '\r'); act({ input, free: () => fs.rmSync(lock, { force: true }) }); } else input.write(answers.shift() + '\r');
      return asked;
    };
    try { return { file: await curate.add(io, { folder, hosts: SOURCES }), folder }; } catch (error) { return { error, folder }; } finally { io.close(); }
  };
  const waited = await session(({ free }) => setTimeout(free, 300));
  assert.ok(waited.file, String(waited.error));
  assert.deepEqual(fs.readdirSync(waited.folder), [path.basename(waited.file)]);
  for (const [name, act, left] of [
    ['while it waits', ({ input }) => setTimeout(() => input.write('\u0003'), 300), ['.researched.lock']], // the lock of the other one stays
    ['just before the lock is free', ({ input, free }) => setTimeout(() => { input.write('\u0003'); free(); }, 300), []],
    ['just after the lock is taken', ({ input, free }) => setTimeout(() => { free(); setTimeout(() => input.write('\u0003'), 60); }, 300), []],
    ['a kill', () => setTimeout(() => process.kill(process.pid, 'SIGTERM'), 300), ['.researched.lock']]
  ]) {
    const started = Date.now(), stopped = await session(act);
    assert.ok(stopped.error instanceof curate.Stopped, name + ' ' + stopped.error);
    assert.ok(Date.now() - started < 1500, name + ' is heard at once');
    assert.deepEqual(fs.readdirSync(stopped.folder), left, name);
  }
  assert.equal(process.listenerCount('SIGTERM'), 0);
});

test('the terminal takes a person only, hides steering signs, and ends on Control-C, end of input, silence and too many lines', async () => {
  const open = options => {
    const input = new PassThrough(), output = new PassThrough(), all = [];
    input.isTTY = output.isTTY = true; input.setRawMode = () => {};
    output.on('data', chunk => all.push(String(chunk)));
    return { input, io: curate.terminal({ input, output, ...options }), text: () => all.join('') };
  };
  assert.throws(() => curate.terminal({ input: new PassThrough(), output: new PassThrough() }), curate.Refused);
  const one = open(), first = one.io.ask('Title: ');
  one.input.write('Glass\u202e \u009b2JHarbor\r');
  assert.equal(await first, 'Glass\u202e \u009b2JHarbor'); // refused later by the check of the field
  assert.ok(!/[\u202e\u009b]/.test(one.text()));
  const text = one.io.ask('Paragraph:\n', { lines: true });
  one.input.write('One.\rTwo.\r\r');
  assert.equal(await text, 'One.\nTwo.');
  one.input.write('yes\r'); // before any question
  await assert.rejects(one.io.ask('Sure? '), /More lines/);
  const stopped = open(), asked = stopped.io.ask('Title: ');
  stopped.input.write('\u0003');
  await assert.rejects(asked, /Stopped/);
  const ended = open(), waiting = ended.io.ask('Title: ');
  ended.input.end();
  await assert.rejects(waiting, /input ended/);
  await assert.rejects(ended.io.ask('Next: '), /input ended/);
  await assert.rejects(open({ idle: 20 }).io.ask('Title: '), /No answer/);
  const long = open(), much = long.io.ask('Paragraph:\n', { lines: true });
  long.input.write(('x'.repeat(3000) + '\r').repeat(3));
  await assert.rejects(much, /too long/);
});

test('the command needs a set up Mac and a person, and reaches no network and no program', t => {
  const home = temporary(t), guard = path.join(home, 'guard.cjs');
  fs.writeFileSync(guard, `const no = () => { throw new Error('reached out'); };
    require('node:net').Socket.prototype.connect = no; require('node:child_process').spawn = no; require('node:dgram').createSocket = no;`);
  const run = (args, input = '') => spawnSync(process.execPath, ['-r', guard, root + 'cli.js', ...args], { input, encoding: 'utf8', env: { ...process.env, SCENE_FACTS_HOME: path.join(home, 'settings') } });
  assert.match(run(['add']).stderr, /Run init first/);
  config.open(path.join(home, 'settings')).init({ host: '127.0.0.1', port: 8765, name: 'mac.home.arpa', cert: '/x', key: '/x' });
  const piped = run(['add', '--leads', handoff(t, json(lead()))], film().join('\n') + '\n');
  assert.deepEqual([piped.status, piped.stdout], [1, '']);
  assert.match(piped.stderr, /no piped answers/);
  assert.match(run(['add', '--leads', handoff(t, 'secret words')]).stderr, /^The leads are not in the form[^\n]*\n$/);
  assert.equal(run(['add', '--yes']).status, 1);
  assert.deepEqual(fs.readdirSync(path.join(home, 'settings', 'notes')), []);
  // Neither the module nor what it loads can do either.
  const loaded = new Set(), read = name => {
    if (loaded.has(name)) return;
    loaded.add(name);
    for (const [, needed] of fs.readFileSync(root + name + '.js', 'utf8').matchAll(/require\('([^']+)'\)/g)) {
      if (needed.startsWith('./')) read(needed.slice(2)); else assert.ok(['node:crypto', 'node:fs', 'node:path', 'node:readline', 'node:stream'].includes(needed), name + ' ' + needed);
    }
  };
  read('curate');
  assert.deepEqual([...loaded].sort(), ['contract', 'curate', 'evidence', 'notes']);
});

test('editions and labels are those of the TV', () => {
  const app = name => fs.readFileSync(path.join(__dirname, '../app/js/' + name), 'utf8'), list = /var cuts = \[([\s\S]*?)\n {2}\];/.exec(app('discovery.js'))[1];
  assert.deepEqual([...list.matchAll(/\/, '([^']+)'\]/g)].map(match => match[1]).filter(name => name !== '3D'), curate.EDITIONS);
  const words = app('i18n.js');
  for (const label of [...Object.values(curate.LABELS), 'This scene', 'Location', 'Prop', ...Object.keys(CLUES).map(id => id[0].toUpperCase() + id.slice(1))]) assert.ok(words.includes(`'${label}'`), label);
});
