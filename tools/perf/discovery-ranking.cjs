#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline timing of the Movies landing catalog with the real app scripts
// (core, movie-ratings, discovery) against a deterministic synthetic catalog.
// Nothing leaves the machine: provider replies are local and OMDb is never
// called. Prints medians in milliseconds and entry counts only. There are
// no thresholds, so timing noise can never fail a check.
// Usage: node tools/perf/discovery-ranking.cjs [--ref <git revision>] [listings=12000] [runs=9]
// With --ref, the app scripts are read from that revision, e.g. HEAD, so
// the same harness measures a change before and after.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {execFileSync} = require('node:child_process');
const {performance} = require('node:perf_hooks');

const root = path.join(__dirname, '..', '..');
const GENRES = ['Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary', 'Drama', 'Family', 'Fantasy', 'History',
  'Horror', 'Music', 'Mystery', 'Romance', 'Science Fiction', 'Thriller', 'War', 'Western'];

// Deterministic pseudo-random numbers, so every run sees the same catalog.
function rng(seed) {
  return function () { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
}

// About a fifth of the listings are further copies of an earlier film, and
// most films carry two to five overlapping genres.
function synthetic(count) {
  const random = rng(20261218), categories = [{category_id:'t', category_name:'Trending Movies'}], streams = [];
  GENRES.forEach((name, i) => categories.push({category_id:String(i + 1), category_name:name + ' Movies'}));
  for (let i = 0; i < 12; i++) categories.push({category_id:'x' + i, category_name:'Collection ' + i});
  const films = Math.round(count * 0.8);
  for (let id = 1; id <= count; id++) {
    const film = id <= films ? id : 1 + Math.floor(random() * films), r = rng(film * 7919);
    const year = 1980 + Math.floor(r() * 47), primary = Math.floor(r() * GENRES.length);
    const genres = [GENRES[primary]];
    for (let extra = 1 + Math.floor(r() * 4); extra > 0; extra--) {
      const next = GENRES[(primary + 1 + Math.floor(r() * (GENRES.length - 1))) % GENRES.length];
      if (genres.indexOf(next) < 0) genres.push(next);
    }
    const cats = [String(primary + 1)];
    if (random() < 0.3) cats.push('x' + Math.floor(random() * 12));
    if (random() < 0.02) cats.push('t');
    const tag = id > films ? [' 1080p', ' 720p', ' 4K', ' HDCAM'][Math.floor(random() * 4)] : '';
    streams.push({stream_id:id, name:'Synthetic Film ' + film + tag + ' (' + year + ')', year:String(year),
      rating:(1 + r() * 9).toFixed(2), added:String(1600000000 + id * 37), category_id:cats[0], category_ids:cats,
      genre:random() < 0.85 ? genres.join(', ') : '', container_extension:random() < 0.7 ? 'mp4' : 'mkv',
      stream_icon:'https://example.invalid/p/' + id + '.jpg', imdb_id:r() < 0.4 ? 'tt' + String(1000000 + film) : ''});
  }
  return {categories, streams};
}

function source(file, ref) {
  const name = 'app/js/' + file + '.js';
  return ref ? execFileSync('git', ['show', ref + ':' + name], {cwd:root, encoding:'utf8'}) : fs.readFileSync(path.join(root, name), 'utf8');
}

// cachedScores seeds a full OMDb cache (400 fresh IMDb scores) and a key.
function setup(data, cachedScores, ref) {
  const values = new Map();
  if (cachedScores) {
    const cache = {}, until = Date.now() + 86400000;
    data.streams.filter(s => s.imdb_id).slice(0, 400).forEach((s, i) => {
      cache[s.imdb_id] = {scores:{imdb:(5 + (i % 50) / 10).toFixed(1), rt:''}, until, matched:true};
    });
    values.set('velvo_omdb_key', JSON.stringify('offline-key'));
    values.set('velvo_movie_ratings', JSON.stringify(cache));
  }
  const context = vm.createContext({window:{performance}, navigator:{}, document:{addEventListener() {}},
    XMLHttpRequest: function () { throw new Error('offline'); }, setTimeout, clearTimeout,
    localStorage:{getItem:k => values.get(k), setItem:(k, v) => values.set(k, v)}});
  ['core', 'movie-ratings', 'discovery'].forEach(file => vm.runInContext(source(file, ref), context, {filename:file + '.js'}));
  const App = context.App;
  App.creds = {type:'xtream', base:'https://example.invalid', user:'u', pass:'p'};
  // Provider replies arrive already parsed; the app still converts them.
  App.api = (params, cb) => cb(null, params.action === 'get_vod_categories' ? data.categories : data.streams);
  let rankMs = 0, rankCalls = 0, rankEntries = 0;
  const orderHome = App.movieRatings.orderHome;
  App.movieRatings.orderHome = function (items) {
    const t = performance.now(), result = orderHome.apply(this, arguments);
    rankMs += performance.now() - t; rankCalls++; rankEntries += items.length;
    return result;
  };
  App.rankStats = () => { const out = {rankMs, rankCalls, rankEntries}; rankMs = rankCalls = rankEntries = 0; return out; };
  return App;
}

function median(list) { const s = list.slice().sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; }
function round(ms) { return Math.round(ms * 10) / 10; }

function measure(label, data, cachedScores, ref, runs) {
  const rows = {loadMs:[], orderHomeMs:[], rerankMs:[], cachedMs:[], groupMs:[]};
  let summary = null, timing = null, order = null;
  for (let run = 0; run < runs; run++) {
    const App = setup(data, cachedScores, ref);
    let catalog;
    let t = performance.now();
    App.discovery.load('movie', (err, result, info) => { if (err) throw new Error(String(err)); catalog = result; timing = info || null; });
    rows.loadMs.push(performance.now() - t);
    const stats = App.rankStats();
    rows.orderHomeMs.push(stats.rankMs);
    summary = {rankCalls:stats.rankCalls, rankedEntries:stats.rankEntries, picks:catalog.picks.length, genres:catalog.genres.length};
    // Every row's order, to compare revisions.
    order = catalog.picks.map(i => i.id).concat(...catalog.genres.map(g => [g.name].concat(g.items.map(i => i.id)))).join(',');
    t = performance.now();
    App.discovery.load('movie', () => {});
    rows.cachedMs.push(performance.now() - t);
    // New scores change the ranking revision, so the next visit ranks again.
    if (cachedScores) {
      App.movieRatings.fromDetails(catalog.items[0], {info:{imdb_id:'tt0999999', name:'Renamed', releasedate:'2001-01-01'}});
      App.rankStats();
      t = performance.now();
      App.discovery.load('movie', () => {});
      rows.rerankMs.push(performance.now() - t);
    }
    const drama = catalog.genres.find(g => g.name === 'Drama');
    t = performance.now();
    App.discovery.genreVersions(catalog, drama.items, 'movie');
    rows.groupMs.push(performance.now() - t);
  }
  const out = {case:label, ref:ref || 'working tree', listings:data.streams.length, runs};
  Object.assign(out, summary);
  Object.keys(rows).forEach(name => { if (rows[name].length) out[name] = round(median(rows[name])); });
  if (timing) out.appTiming = Object.fromEntries(Object.entries(timing).map(([k, v]) => [k, typeof v === 'number' ? round(v) : v]));
  out.orderDigest = require('node:crypto').createHash('sha256').update(order).digest('hex').slice(0, 16);
  console.log(JSON.stringify(out));
}

if (require.main === module) {
  const args = process.argv.slice(2), at = args.indexOf('--ref'), ref = at >= 0 ? args.splice(at, 2)[1] : null;
  const listings = Math.max(100, +args[0] || 12000), runs = Math.max(1, +args[1] || 9);
  const data = synthetic(listings);
  measure('no-omdb-key', data, false, ref, runs);
  measure('omdb-cache', data, true, ref, runs);
} else module.exports = {synthetic, setup};
