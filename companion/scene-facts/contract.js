// SPDX-License-Identifier: GPL-3.0-or-later
// The v1 contract between a player and the scene facts service: what a
// request may hold, and the only words and templates an answer is made of.
// See README.md in this folder. Everything here treats its input as untrusted.
'use strict';

const VERSION = 1;
// The fields of scene beyond time and duration that this service takes. A
// player sends one only to a service whose status lists it, as an older one
// refuses the whole request.
const SCENE = ['past'];
const LIMITS = {
  body: 160 * 1024, title: 120, altTitles: 2, dialogue: 2, dialogueText: 200, frame: 96 * 1024,
  cards: 6, clues: 3, value: 80, note: 240, sourceTitle: 160, url: 300
};

// Things a picture or a line may show. Only these ids leave the analysis, and
// only these words join a search. The player has a label for every id.
const CLUES = {
  bridge: ['bridge', 'bridges'], castle: ['castle', 'castles'], church: ['church', 'churches', 'cathedral'],
  lighthouse: ['lighthouse'], harbor: ['harbor', 'harbour', 'port'], beach: ['beach', 'beaches'], desert: ['desert'],
  forest: ['forest', 'woods'], mountain: ['mountain', 'mountains'], waterfall: ['waterfall', 'waterfalls'], tower: ['tower'],
  palace: ['palace'], museum: ['museum'], library: ['library'], station: ['station'], airport: ['airport'], hotel: ['hotel'],
  school: ['school'], market: ['market'], train: ['train', 'trains'], car: ['car', 'cars'], motorcycle: ['motorcycle', 'motorbike'],
  bicycle: ['bicycle', 'bike'], boat: ['boat', 'boats'], ship: ['ship', 'ships'], aircraft: ['aircraft', 'airplane', 'plane'],
  piano: ['piano'], clock: ['clock'], sword: ['sword', 'swords'], mask: ['mask', 'masks'], telephone: ['telephone', 'phone'],
  statue: ['statue', 'statues']
};

// Each template names its kind and slots. The player words them itself, in
// its own language, so no sentence from a source or a model is ever shown.
// A note is the one free text, written by the owner of the Mac.
const TEMPLATES = {
  filmed_at: {kind: 'location', slots: ['place']},
  scene_filmed_at: {kind: 'location', slots: ['place'], clue: true},
  made_by: {kind: 'prop', slots: ['name'], clue: true},
  cinematographer: {kind: 'production', slots: ['name'], single: true},
  production_designer: {kind: 'production', slots: ['name'], single: true},
  costume_designer: {kind: 'production', slots: ['name'], single: true},
  composer: {kind: 'production', slots: ['name'], single: true},
  note: {kind: null, slots: ['text']}
};
const KINDS = ['location', 'prop', 'production'];

class ContractError extends Error {}
const fail = () => { throw new ContractError('Invalid request'); };
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : fail();
function only(value, keys) {
  object(value);
  if (Object.keys(value).some(key => !keys.includes(key))) fail();
  return value;
}
const flag = value => typeof value === 'boolean' ? value : fail();
const whole = (value, min, max) => Number.isInteger(value) && value >= min && value <= max ? value : fail();
const orNull = (value, check) => value == null ? null : check(value);

const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
// A playlist without names can put an address, file or token where a title
// belongs. Nothing like that goes on to a search.
// Nor may a subtitle line hold one. The player has the same pattern.
const PRIVATE = /:\/\/|www\.|\\|[?&][\w-]+=|\S@\S|\b\d{1,3}(?:\.\d{1,3}){3}\b|\b[\w-]+\.(?:com|net|org|tv|xyz|io|info|me|co|cc|to|ws|biz|site|online|live|club|app|dev|link|pro|vip|stream|top|eu|us|uk|de|fr|ru|nl|tr)\b|\.(?:mp4|mkv|avi|mov|m4v|wmv|webm|ts|m3u8?|php)\b|[\w-]+:\d{2,5}\/|(?:\b(?:pass(?:word|code)?|pwd|user(?:name)?|login|token|secret|api[ _-]?key|pin)|şifre|parola|kullan[ıi]c[ıi] ad[ıi])\s*[:=]\s*\S|\b(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{16,}|[\w-]{28,}/i;
function plain(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || HIDDEN.test(value)) fail();
  return value.trim();
}
function title(value) {
  value = plain(value, LIMITS.title);
  if (PRIVATE.test(value) || !/[\p{L}\p{N}]/u.test(value)) fail();
  return value;
}
// Names of editions are words, joined with a bar.
function edition(value) {
  value = plain(value, 60);
  if (PRIVATE.test(value) || !/^[\p{L}’'| -]+$/u.test(value)) fail();
  return value;
}
function line(value) {
  value = plain(value, LIMITS.dialogueText);
  if (PRIVATE.test(value)) fail();
  return value;
}

function jpeg(value) {
  if (typeof value !== 'string' || value.length > LIMITS.frame) fail();
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  const bytes = match ? Buffer.from(match[1], 'base64') : fail();
  if (bytes.length < 100 || bytes.readUInt16BE(0) !== 0xffd8 || bytes[2] !== 0xff || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) fail();
  return match[1];
}

function parseRequest(raw) {
  const body = only(raw, ['v', 'language', 'work', 'scene', 'consent', 'dialogue', 'frame']);
  if (body.v !== VERSION) fail();
  const work = only(body.work, ['kind', 'title', 'altTitles', 'year', 'imdbId', 'cut', 'season', 'episode']);
  const scene = only(body.scene, ['time', 'duration'].concat(SCENE));
  const consent = only(body.consent, ['disclosure', 'research', 'frame', 'dialogue', 'local', 'preview', 'wikidata']);
  const episode = work.kind === 'episode' || (work.kind === 'movie' ? false : fail());
  const alternatives = work.altTitles === undefined ? [] : work.altTitles;
  if (!Array.isArray(alternatives) || alternatives.length > LIMITS.altTitles) fail();
  const duration = whole(scene.duration, 1, 86400);
  const out = {
    language: ['en', 'tr'].includes(body.language) ? body.language : fail(),
    work: {
      kind: work.kind, title: title(work.title), altTitles: alternatives.map(title),
      year: orNull(work.year, value => whole(value, 1870, 2199)),
      imdbId: orNull(work.imdbId, value => typeof value === 'string' && /^tt\d{7,12}$/.test(value) ? value : fail()),
      // null: the edition is not known. '': none is named.
      cut: work.cut == null ? null : work.cut === '' ? '' : edition(work.cut),
      season: episode ? whole(work.season, 0, 999) : orNull(work.season, fail),
      episode: episode ? whole(work.episode, 1, 9999) : orNull(work.episode, fail)
    },
    // time is in whole seconds, rounded down. past: the paused moment is later
    // than that, so a note that ends at time does not reach it.
    scene: {time: whole(scene.time, 0, duration), duration, past: scene.past === undefined ? false : scene.past === true || fail()},
    consent: {
      disclosure: orNull(consent.disclosure, value => plain(value, 80)),
      research: orNull(consent.research, flag), frame: flag(consent.frame), dialogue: flag(consent.dialogue),
      local: consent.local === undefined ? false : consent.local === true || fail(), preview: consent.preview === undefined ? false : consent.preview === true || fail(),
      wikidata: consent.wikidata === undefined ? false : consent.wikidata === true || fail()
    },
    dialogue: [], frame: null
  };
  // Consent for this Mac alone never comes with any for the web, and only it
  // can let the owner of the Mac look at the picture.
  if (out.consent.local && (out.consent.research !== null || out.consent.dialogue) || out.consent.preview && !(out.consent.local && out.consent.frame)) fail();
  // Consent for Wikidata is a decision about that alone. A picture goes no
  // further than this Mac then, and no line is asked for.
  if (out.consent.wikidata && (out.consent.local || out.consent.dialogue || out.consent.research === null || out.consent.frame && !out.consent.research)) fail();
  // What was not permitted is refused, not ignored: the player has a fault.
  if (body.dialogue !== undefined) {
    if (!out.consent.research || !out.consent.dialogue || !Array.isArray(body.dialogue) || body.dialogue.length > LIMITS.dialogue) fail();
    out.dialogue = body.dialogue.map(line);
  }
  if (body.frame !== undefined) {
    if (!out.consent.research && !out.consent.local || !out.consent.frame) fail();
    out.frame = jpeg(body.frame);
  }
  return out;
}

// An address a card may cite. Returned as it was found, or null.
function sourceUrl(value, hosts) {
  if (typeof value !== 'string' || value.length > LIMITS.url || HIDDEN.test(value) || /\s/.test(value)) return null;
  let url;
  try { url = new URL(value); } catch (_) { return null; }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(host)) return null;
  if (hosts && !hosts.some(known => host === known || host.endsWith('.' + known))) return null;
  return {url: value, host};
}

module.exports = {VERSION, SCENE, LIMITS, CLUES, TEMPLATES, KINDS, HIDDEN, PRIVATE, ContractError, parseRequest, sourceUrl, plain, title, only, whole};
