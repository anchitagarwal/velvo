// SPDX-License-Identifier: GPL-3.0-or-later
// Turns search records into cards. A card is a template with one name or
// place copied from a retrieved sentence and the address of that record. The
// record must be about this very title, the sentence must be one of a few
// plain forms from its first word to its full stop, and what it says must be tied to the title in that sentence or
// by an unbroken run of sentences before it. A place must be in a real country
// or region. Anything else, or anything in doubt, gives no card. Whether the
// source is right cannot be told here.
'use strict';

const {CLUES, TEMPLATES, LIMITS, HIDDEN, sourceUrl} = require('./contract');

const fold = value => String(value).normalize('NFKD').replace(/\p{M}/gu, '').replace(/ı/g, 'i').toLowerCase()
  .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');

const ENTITIES = {amp: '&', quot: '"', apos: "'", nbsp: ' ', '#39': "'", '#x27': "'", '#34': '"'};
// Plain text of a snippet, or '' if it holds any markup but emphasis.
function clean(value) {
  if (typeof value !== 'string' || value.length > 4000) return '';
  const text = value.replace(/<\/?(?:strong|b|em|i)>/gi, '');
  if (/[<>]/.test(text)) return '';
  const plain = text.replace(/&(amp|quot|apos|nbsp|#39|#x27|#34);/gi, (_, name) => ENTITIES[name.toLowerCase()]).replace(/\s+/g, ' ').trim();
  return HIDDEN.test(plain) || /[<>]/.test(plain) ? '' : plain;
}

// The words a page about a title may add to its name. Any other word, such
// as "soundtrack", "novel" or "2", makes it a page about something else.
const DESCRIPTORS = new Set(('a an the of for in on and where was were is film films movie movies tv television series miniseries show ' +
  'filming filmed shooting shot location locations production making behind scenes scene trivia cast crew full credits guide page ' +
  'wikipedia vikipedi imdb com org').split(' '));
const KIND = {film: 'movie', movie: 'movie', series: 'episode', miniseries: 'episode', sitcom: 'episode', show: 'episode'};
const NOUNS = '(film|movie|series|miniseries|sitcom|show)(?!\\s+(?:series|trilogy|franchise))\\b';
const NUMBERS = 'one two three four five six seven eight nine ten'.split(' ');
const ORDINALS = 'first second third fourth fifth sixth seventh eighth ninth tenth'.split(' ');
const number = word => /^\d+$/.test(word) ? +word : (NUMBERS.indexOf(word) + 1 || ORDINALS.indexOf(word) + 1);

// Folded text without its mentions of the current season and episode, and
// whether it names both. null if it names another, or one this cannot read.
function episodeText(text, work) {
  let wrong = false;
  const named = new Set(), same = (value, part) => { if (number(value) !== work[part]) wrong = true; named.add(part); return ' '; };
  const rest = text.replace(/\bs0*(\d+) ?e0*(\d+)\b/g, (_, s, e) => { same(s, 'season'); return same(e, 'episode'); })
    .replace(/\bseason (\w+)\b/g, (_, n) => same(n, 'season')).replace(/\b(\w+) season\b/g, (_, n) => same(n, 'season'))
    .replace(/\bepisode (\w+)\b/g, (_, n) => same(n, 'episode')).replace(/\b(\w+) episode\b/g, (_, n) => same(n, 'episode'));
  return wrong || /\b(?:seasons?|episodes?|pilot)\b/.test(rest) ? null : {text: rest.replace(/\s+/g, ' ').trim(), bound: named.size === 2};
}

// "2031 drama film": the years a text gives, each with the kind of work.
const yearsStated = text => [...text.matchAll(new RegExp(`\\b((?:18|19|20|21)\\d\\d)\\s+(?:[\\p{L}-]+\\s+){0,4}?${NOUNS}`, 'giu'))]
  .map(match => ({year: +match[1], kind: KIND[match[2].toLowerCase()]}));
// "is a Portuguese drama series": what a text says its subject is.
const kindsStated = text => [...text.matchAll(new RegExp(`\\b(?:is|was)\\s+(?:an?|the)\\s+(?:[\\p{L}\\p{N}'’,-]+\\s+){0,8}?${NOUNS}`, 'giu'))].map(match => KIND[match[1].toLowerCase()]);

// Whether a record is about this title: its page name is the title and
// nothing else, it is a film or a series as this one is, and the year or
// IMDb ID agrees. Returns null, or whether the page is about this episode.
function aboutWork(record, work) {
  const text = record.snippets.join(' '), ids = (record.url + ' ' + record.title + ' ' + text).match(/\btt\d{7,12}\b/g) || [];
  const byId = !!work.imdbId && /\/title\/(tt\d+)/.test(record.url) && ids.includes(work.imdbId);
  if (work.imdbId ? ids.some(id => id !== work.imdbId) : new Set(ids).size > 1) return null;
  let page = fold(record.title), bound = false;
  if (work.kind === 'episode') {
    const read = episodeText(page, work);
    if (!read) return null;
    page = read.text;
    bound = read.bound;
  }
  const dated = yearsStated(text), stated = dated.filter(one => one.kind === work.kind).map(one => one.year), kinds = kindsStated(text);
  if (kinds.some(kind => kind !== work.kind) || dated.some(one => one.kind !== work.kind && one.year === work.year)) return null;
  if (work.year && stated.length && !stated.includes(work.year)) return null;
  const said = kinds.length || stated.length || (work.kind === 'movie' ? /\bthe (?:film|movie)\b/i : /\bthe (?:series|miniseries|show)\b/i).test(text);
  const site = new Set(fold(record.host).split(' ')), tokens = page.split(' ');
  const matches = [work.title, ...work.altTitles].some(name => {
    const wanted = fold(name).split(' ');
    for (let at = 0; at + wanted.length <= tokens.length; at++) {
      if (!wanted.every((word, i) => tokens[at + i] === word)) continue;
      if (at && /^(?:the|an?)$/.test(tokens[at - 1])) continue; // "The Harbor" is not "Harbor"
      const rest = tokens.slice(0, at).concat(tokens.slice(at + wanted.length)), years = [];
      const known = rest.every(word => {
        if (/^(?:18|19|20|21)\d\d$/.test(word)) { years.push(+word); return true; }
        return DESCRIPTORS.has(word) || site.has(word);
      });
      const named = rest.map(word => KIND[word.replace(/^(film|movie)s$/, '$1')]).filter(Boolean);
      if (!named.length && rest.some(word => word === 'tv' || word === 'television')) named.push('episode');
      if (!known || named.some(kind => kind !== work.kind) || !(byId || said || named.length)) continue;
      const agree = !work.year || (work.kind === 'movie' ? years.every(year => year === work.year) :
        !years.length || Math.min(...years) === work.year);
      if (agree && (byId || work.year && (years.includes(work.year) || stated.includes(work.year)))) return true;
    }
    return false;
  });
  return matches ? {bound} : null;
}

// Doubt, plot and other works end a sentence's use.
const HEDGE = /\b(?:not|never|no longer|cannot|rumou?r\w*|reportedly|allegedly|supposedly|planned|originally|initially|intended|proposed|instead|false\w*|myth|hoax|fake|claim\w*|speculat\w+|might|may have|could|would|unlike|cancel\w*|abandoned|except|fiction\w*|fictitious|imagin\w*|virtual\w*|digital\w*|simulat\w*|recreat\w*|animat\w*|cgi|computer\w*|engine|games?)\b|n['’]t\b/i;
const PLOT = /\b(?:die[sd]?|deaths?|dead|dying|kill\w*|murder\w*|suicide|funeral|graves?|betray\w*|twist|ending|finale|climax\w*|final|last|reveal\w*|secret\w*|culprit|villain|ghost|pregnan\w*|spoiler\w*|turns out|sacrific\w*|surviv\w*)\b/i;
const OTHER = /\b(?:sequels?|prequels?|spin[- ]?offs?|remakes?|reboots?|original|another|trilogy|franchise|previous|earlier|later|novels?|video games?|stage|season|episode|pilot)\b/i;

const WORD = "(?:(?:St|Mt|Ft)\\.\\s)?\\p{Lu}[\\p{L}\\p{M}'’-]*";
const PHRASE = `${WORD}(?:\\s(?:(?:of|de|del|della|di|da|du|la|le|las|los|the|upon|sur|von|van)\\s){0,2}${WORD}){0,5}`;
const PLACE = `(?<value>(?:the\\s)?${PHRASE}(?:,\\s(?:the\\s)?${PHRASE}){0,3})`;
const NAME = `(?<value>${WORD}(?:\\s\\p{Lu}\\.)?(?:\\s(?:(?:de|del|van|von|da|la)\\s){0,2}${WORD}){1,3})`;
// "partly", "near" or "began in" say less than a card would.
const FILMED = '(?:filmed|shot)\\s(?:entirely\\s)?(?:on\\slocation\\s)?(?:in|at|on)\\s';
// Capitalised words before a region that are no place.
const NO_PLACE = new Set(('january february march april may june july august september october november december spring summer autumn fall winter ' +
  'monday tuesday wednesday thursday friday saturday sunday english french german spanish italian turkish portuguese japanese korean chinese mandarin ' +
  'hindi arabic russian imax technicolor panavision cinemascope dolby hd uhd black white color colour digital super part real secret sequence order').split(' '));

// Where a place must be: real countries and some of their parts, by name. A
// town or landmark counts only with one of these after it.
const names = list => new Set(list.split(',').map(name => name.trim()));
const COUNTRIES = names(`afghanistan,albania,algeria,andorra,angola,antigua and barbuda,argentina,armenia,australia,austria,azerbaijan,bahamas,bahrain,bangladesh,
  barbados,belarus,belgium,belize,benin,bhutan,bolivia,bosnia and herzegovina,botswana,brazil,brunei,bulgaria,burkina faso,burundi,cambodia,cameroon,canada,
  cape verde,central african republic,chad,chile,china,colombia,comoros,costa rica,croatia,cuba,cyprus,czech republic,czechia,democratic republic of the congo,
  denmark,djibouti,dominica,dominican republic,east timor,ecuador,egypt,el salvador,equatorial guinea,eritrea,estonia,eswatini,ethiopia,fiji,finland,france,
  gabon,gambia,georgia,germany,ghana,greece,greenland,grenada,guatemala,guinea,guinea bissau,guyana,haiti,honduras,hong kong,hungary,iceland,india,indonesia,
  iran,iraq,ireland,israel,italy,ivory coast,jamaica,japan,jordan,kazakhstan,kenya,kiribati,kosovo,kuwait,kyrgyzstan,laos,latvia,lebanon,lesotho,liberia,
  libya,liechtenstein,lithuania,luxembourg,macau,madagascar,malawi,malaysia,maldives,mali,malta,marshall islands,mauritania,mauritius,mexico,micronesia,
  moldova,monaco,mongolia,montenegro,morocco,mozambique,myanmar,namibia,nauru,nepal,netherlands,new zealand,nicaragua,niger,nigeria,north korea,
  north macedonia,norway,oman,pakistan,palau,palestine,panama,papua new guinea,paraguay,peru,philippines,poland,portugal,puerto rico,qatar,
  republic of ireland,republic of the congo,romania,russia,rwanda,saint kitts and nevis,saint lucia,samoa,san marino,saudi arabia,senegal,serbia,seychelles,
  sierra leone,singapore,slovakia,slovenia,solomon islands,somalia,south africa,south korea,south sudan,spain,sri lanka,sudan,suriname,sweden,switzerland,
  syria,taiwan,tajikistan,tanzania,thailand,togo,tonga,trinidad and tobago,tunisia,turkey,turkiye,turkmenistan,tuvalu,uganda,ukraine,united arab emirates,
  united kingdom,uk,united states,united states of america,us,usa,uruguay,uzbekistan,vanuatu,vatican city,venezuela,vietnam,yemen,zambia,zimbabwe`);
const PARTS = names(`england,scotland,wales,northern ireland,alabama,alaska,arizona,arkansas,california,colorado,connecticut,delaware,florida,georgia,hawaii,idaho,
  illinois,indiana,iowa,kansas,kentucky,louisiana,maine,maryland,massachusetts,michigan,minnesota,mississippi,missouri,montana,nebraska,nevada,new hampshire,
  new jersey,new mexico,new york,north carolina,north dakota,ohio,oklahoma,oregon,pennsylvania,rhode island,south carolina,south dakota,tennessee,texas,utah,
  vermont,virginia,washington,west virginia,wisconsin,wyoming,alberta,british columbia,manitoba,new brunswick,newfoundland and labrador,nova scotia,ontario,
  prince edward island,quebec,saskatchewan,new south wales,queensland,south australia,tasmania,victoria,western australia`);

// "Portugal", "Aveiro, Portugal" or "Savannah, Georgia, United States" as it
// can be shown, or null.
function realPlace(value) {
  const parts = value.split(',').map(part => part.trim()), known = parts.map(part => fold(part).replace(/^the /, '')), last = known[known.length - 1];
  if (COUNTRIES.has(known[0]) && !(PARTS.has(known[0]) && known.length > 1)) return known.length === 1 ? value : null; // "Portugal, Spain"
  if (!COUNTRIES.has(last) && !PARTS.has(last)) return null;
  if (known.length > 3 || known.length === 3 && !PARTS.has(known[1])) return null;
  return known.length > 1 && known[0].split(' ').every(word => NO_PLACE.has(word)) ? null : value;
}

// Titles that are also how a sentence speaks of anything at all.
const VAGUE = /^(?:it|this|that|these|those|they|them|he|him|she|her|we|us|you|i|who|what|which|one|the (?:film|movie|picture|series|miniseries|show|production|episode))$/;
const re = source => new RegExp(source, 'u');

// Every form is a whole sentence that says that something was filmed, built or
// credited, and nothing else. Whatever more a sentence says could limit it to a
// trailer, another country or another season, so then it gives no card at all.
// What it is about is caught as own (the title), any ("the film") or part
// ("the episode"), or not at all if the sentence does not say.
function patterns(work) {
  const own = [work.title, ...work.altTitles].filter(name => !VAGUE.test(fold(name))).map(escape).join('|') || '(?!)';
  const nouns = work.kind === 'movie' ? 'film|movie|picture' : 'series|miniseries|show';
  const dated = `(?:\\s\\(\\d{4}(?:\\s(?:TV\\s|television\\s)?(?:${nouns}))?\\))?`;
  const subject = `(?:(?<own>(?:${own})${dated})|(?<any>(?:The|This|the|this)\\s(?:\\d{4}\\s)?(?:${nouns}))|(?<part>(?:The|This|the|this)\\sepisode))`;
  const clue = '(?<clue>' + Object.values(CLUES).flat().join('|') + ')', of = `(?:\\s(?:for|of|in)\\s${subject})?`;
  const whole = what => re(`^${what}\\.$`), credit = what => whole(`${what}\\s${NAME}`);
  const list = one => `${one}(?:(?:,|,?\\sand)\\s${one})*`;
  const crew = `(?:,?\\s(?:and\\s)?(?:${list('(?:co-)?(?:directed|written|produced|created)')}\\sby|starring)\\s${list(NAME.replace('?<value>', '?:'))})*`;
  const adjectives = '(?<words>(?:(?!(?:about|of|on|for|to|in|by|from|with|behind)\\s)[\\p{L}\\p{N}’-]+,?\\s){0,7}?)';
  const forms = [
    ['filmed_at', whole(`${subject}\\swas\\s${FILMED}${PLACE}`)],
    ['filmed_at', whole(`(?:Principal photography|Filming|Shooting)${of}\\s(?:took place|was done)\\s(?:entirely\\s)?(?:on\\slocation\\s)?(?:in|at|on)\\s${PLACE}`)],
    ['scene_filmed_at', whole(`(?:The\\s)?${clue}\\s(?:scenes?|sequences?)${of}\\s(?:was|were)\\s${FILMED}${PLACE}`)],
    ['made_by', credit(`The\\s${clue}\\s(?:prop\\s)?used\\sin\\s${subject}\\swas\\s(?:built|made|created|constructed)\\sby`)],
    ['made_by', credit(`The\\s${clue}\\s(?:prop\\s)?was\\s(?:built|made|created|constructed)\\sfor\\s${subject}\\sby`)],
    ['cinematographer', credit(`(?:The\\s)?[Cc]inematography${of}(?:\\s(?:was|is))?\\sby`)],
    ['cinematographer', credit(`The\\scinematographer${of}\\s(?:was|is)`)],
    ['cinematographer', credit(`${subject}\\swas\\s(?:shot|filmed|photographed)\\sby\\scinematographer`)],
    ['production_designer', credit(`(?:The\\s)?[Pp]roduction\\sdesign${of}(?:\\s(?:was|is))?\\sby`)],
    ['production_designer', credit(`The\\sproduction\\sdesigner${of}\\s(?:was|is)`)],
    ['costume_designer', credit(`(?:The\\s)?[Cc]ostume\\sdesign${of}(?:\\s(?:was|is))?\\sby`)],
    ['costume_designer', credit(`(?:The\\s)?[Cc]ostumes${of}\\swere\\sdesigned\\sby`)],
    ['costume_designer', credit(`The\\scostume\\sdesigner${of}\\s(?:was|is)`)],
    ['composer', credit(`(?:The\\s)?(?:[Mm]usic|[Ss]core)${of}\\swas\\scomposed\\sby`)]
  ];
  return {
    forms,
    // "Glass Harbor is a 2031 drama film directed by …": what the text is about.
    // A film trailer or a film score is something else.
    work: whole(`(?:${own})${dated}\\s(?:is|was)\\san?\\s${adjectives}(?:${nouns})(?<tail>${crew}|\\s(?:set|about)\\s[^\\p{Lu}]*)`),
    // "“The Lamp” is the second episode of the first season of Night Quay."
    episodes: [
      re(`^["“][^"“”]{1,80}["”]\\s(?:is|was)\\sthe\\s(?<episode>\\w+)\\sepisode\\s(?:of|in)\\sthe\\s(?<season>\\w+)\\sseason\\sof\\s(?:the\\s${adjectives}(?:${nouns})\\s)?["“]?(?:${own})["”]?\\.$`),
      re(`^[Ss]eason\\s(?<season>\\w+),?\\s[Ee]pisode\\s(?<episode>\\w+)\\sof\\s["“]?(?:${own})["”]?\\sis\\s(?:titled|called)\\s["“][^"“”]{1,80}["”]\\.$`)
    ]
  };
}

// "a Dark Tide film" names something else. "a South Korean film" does not.
const TWO_NAMES = /(?:^|\s)(?!(?:South|North|New|Hong|Sri|Saudi|Costa|Puerto|Latin)\s)\p{Lu}\S*\s+\p{Lu}/u;
const otherYear = (sentence, work) => !!work.year && [...sentence.matchAll(/\((\d{4})\b/g)].some(year => +year[1] !== work.year);

// What a sentence makes the subject of those after it: 'work', 'episode' (this
// very one) or null.
function defines(sentence, known, work) {
  if (HEDGE.test(sentence) || otherYear(sentence, work)) return null;
  if (work.kind === 'episode') for (const form of known.episodes) {
    const match = form.exec(sentence);
    if (match) return number(match.groups.season.toLowerCase()) === work.season && number(match.groups.episode.toLowerCase()) === work.episode && !TWO_NAMES.test(match.groups.words || '') ? 'episode' : null;
  }
  const match = known.work.exec(sentence);
  return match && !TWO_NAMES.test(match.groups.words) && !OTHER.test(match.groups.words + match.groups.tail) && !re(NOUNS).test(match.groups.tail) ? 'work' : null;
}

function sentences(text) {
  const out = [];
  text.split(/(?<=[.!?…])\s+(?=["“(]?\p{Lu})/u).forEach(part => {
    if (out.length && /\b(?:St|Mt|Ft|Dr|Mr|Mrs|Ms|Jr|Sr|\p{Lu})\.$/u.test(out[out.length - 1])) out[out.length - 1] += ' ' + part;
    else out.push(part);
  });
  return out;
}

// level: what the sentences before made the subject. Returns the card or null,
// and the subject for the sentence after.
function readSentence(sentence, level, record, work, clues, known, bound) {
  if (sentence.length > 400 || /\.\.\.|…/.test(sentence)) return {card: null, level: null};
  let form = null, match = null;
  for (form of known.forms) { match = form[1].exec(sentence); if (match) break; }
  if (!match) return {card: null, level: defines(sentence, known, work)};
  const {own, any, part} = match.groups, template = form[0], none = {card: null, level: null};
  // What the claim is about comes first: what the sentence names, or else what
  // the sentences before were about. "The episode" is this one only after a
  // sentence that says which it is.
  const scope = part ? level === 'episode' ? level : null : own || any ? !own && !level ? null : 'work' : level;
  if (!scope || HEDGE.test(sentence) || otherYear(sentence, work)) return none;
  // A claim about this episode needs a page about it. One about the series is
  // used only for where it was filmed, and on the page of an episode only if
  // the sentence names the series.
  if (work.kind === 'episode' ? scope === 'episode' ? !bound : template !== 'filmed_at' || bound && !own && !any : part) return {card: null, level: scope};
  return {card: cardFrom(sentence, match, template, record, work, clues), level: scope};
}

function cardFrom(sentence, match, template, record, work, clues) {
  const spec = TEMPLATES[template], place = spec.slots[0] === 'place', said = match.groups.value.replace(/\s+/g, ' ');
  // The title itself may hold a word such as "Last" or "Ghost".
  const around = [work.title, ...work.altTitles].reduce((text, name) => text.replace(new RegExp(escape(name), 'g'), ' '), match.groups.part ? sentence.replace(match.groups.part, ' ') : sentence);
  if (PLOT.test(around) || OTHER.test(work.kind === 'episode' ? (episodeText(fold(around), work) || {text: 'episode'}).text : around)) return null;
  const value = place ? realPlace(said) : said;
  if (!value || value.length > LIMITS.value) return null;
  const clue = spec.clue ? Object.keys(CLUES).find(id => CLUES[id].includes(match.groups.clue)) : null;
  // No page tells when its scene comes. With a clue the viewer has seen it is
  // a fact about the title that shares this clue, and no more than that.
  // Without one it could give away something still to come.
  if (spec.clue && !clues.includes(clue)) return null;
  return {kind: spec.kind, template, values: {[spec.slots[0]]: value}, match: clue ? 'related' : 'title', clue, from: null, to: null,
    origin: 'web', source: {title: record.title, url: record.url}};
}

// raw: [{title, url, snippets}] of a search provider. hosts: the sites
// trusted as sources.
function cardsFrom(raw, work, clues, hosts) {
  const known = patterns(work), cards = [], byTemplate = {};
  raw.forEach(entry => {
    const source = sourceUrl(entry.url, hosts), title = clean(entry.title).slice(0, LIMITS.sourceTitle);
    const record = source && title && {title, url: source.url, host: source.host, snippets: entry.snippets.map(clean).filter(Boolean)};
    const about = record && aboutWork(record, work);
    if (!about) return;
    // "The film" in a text that also dates another one could be either.
    record.snippets.filter(text => !work.year || yearsStated(text).every(one => one.year === work.year)).forEach(text => {
      let level = null; // each snippet starts anew: what came before is cut off
      sentences(text).forEach(sentence => {
        const read = readSentence(sentence, level, record, work, clues, known, about.bound), card = read.card;
        level = read.level;
        if (!card) return;
        const value = fold(Object.values(card.values)[0]), seen = byTemplate[card.template] || (byTemplate[card.template] = new Set());
        if (!seen.has(value)) { seen.add(value); cards.push(card); }
      });
    });
  });
  // Sources that name different people for one job contradict each other.
  const kept = cards.filter(card => !(TEMPLATES[card.template].single && byTemplate[card.template].size > 1));
  const rank = card => (card.match === 'related' ? 0 : 10) + ['location', 'prop', 'production'].indexOf(card.kind);
  return kept.map((card, i) => [card, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([card]) => card);
}

module.exports = {cardsFrom, aboutWork, clean, fold, escape, sentences, realPlace, DESCRIPTORS, HEDGE, FILMED, NAME, PLACE};
