#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline check of the Series genre version menu in headless Chrome. It runs
// the real app scripts against synthetic data with the network and media
// blocked and drives them with remote keys and the pointer: a non-first
// listing's Details, episodes, playback queue and resume, My List, Continue
// Watching, Back, and the second page.
// Usage: node tools/browser-fixture/run-series-versions.cjs [screenshot directory]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {launch} = require('./cdp.cjs');

const OK = 13, LEFT = 37, UP = 38, RIGHT = 39, DOWN = 40, BACK = 461, ESC = 27;
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'velvo-series-versions'));
const helpers = `window.__fx = {
  key: function () { return App.focus.cur && App.focus.cur.getAttribute('data-key'); },
  route: function () { var t = App.router.top(); return {name: t.name, type: t.params.type || '', id: t.params.id, picked: 'pickedCopy' in t.params}; },
  rect: function (el) { var r = el.getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom}; },
  card: function (key) { var c = document.querySelector('.genre-results [data-key="' + key + '"]'); return c && __fx.rect(c.querySelector('.im')); },
  offset: function () { var t = document.querySelector('.genre-results'); return t ? t._off || 0 : null; },
  cards: function () {
    return Array.prototype.map.call(document.querySelectorAll('.genre-results .pc'), function (c) {
      var chip = c.querySelector('.versions-chip');
      return {key: c.getAttribute('data-key'), chip: chip ? chip.textContent : ''};
    });
  },
  episodes: function () {
    return Array.prototype.map.call(document.querySelectorAll('.eparea .ep'), function (e) { return e.getAttribute('data-key'); });
  },
  player: function () {
    var t = App.router.top(), it = t.params.item || {};
    return {name: t.name, kind: it.kind, id: String(it.id), seriesId: it.seriesId, resume: it.resume, picked: 'pickedCopy' in it,
      queue: (t.params.queue || []).map(function (e) { return String(e.id); }), qi: t.params.qi};
  },
  // Advance the clock of the player's video element as a playing decoder
  // would. Nothing is loaded; the real player code sees the time move.
  advance: function () {
    var v = document.getElementById('video'), clock = {t: 0};
    ['readyState', 'paused', 'seeking', 'error', 'currentTime'].forEach(function (name) {
      Object.defineProperty(v, name, {configurable: true, get: function () {
        return {readyState: 4, paused: false, seeking: false, error: null, currentTime: clock.t}[name];
      }});
    });
    v.dispatchEvent(new Event('timeupdate'));
    clock.t = 0.5;
    v.dispatchEvent(new Event('timeupdate'));
  },
  menu: function () {
    var ov = document.querySelector('.version-ov');
    if (!ov) return null;
    var card = document.querySelector('.pc.versions-open'), list = ov.querySelector('.version-list');
    return {panel: __fx.rect(ov.querySelector('.version-menu')), card: card && __fx.rect(card.querySelector('.im')),
      cardKey: card && card.getAttribute('data-key'), focus: __fx.key(), offset: __fx.offset(), listScroll: list.scrollTop,
      options: Array.prototype.map.call(ov.querySelectorAll('.version-opt'), function (o) {
        var tag = o.querySelector('.version-tag');
        return {key: o.getAttribute('data-key'), label: o.querySelector('.version-label').textContent, tag: tag ? tag.textContent : '', rect: __fx.rect(o)};
      })};
  }
};`;

function inside(rect) {
  assert.ok(rect.left >= 0 && rect.top >= 0 && rect.right <= 1920 && rect.bottom <= 1080, 'menu outside the screen: ' + JSON.stringify(rect));
}
function anchored(menu) {
  inside(menu.panel);
  const {panel, card} = menu;
  assert.ok(panel.top >= card.bottom || panel.bottom <= card.top, 'menu covers its poster');
  assert.ok(Math.min(Math.abs(panel.top - card.bottom), Math.abs(card.top - panel.bottom)) <= 30, 'menu is not next to its poster');
  assert.ok(Math.abs(panel.left - card.left) <= 2 || panel.right >= 1920 - 60, 'menu is not aligned with its poster');
}
const center = rect => [Math.round((rect.left + rect.right) / 2), Math.round((rect.top + rect.bottom) / 2)];
const same = (a, b) => ['left', 'top', 'right', 'bottom'].every(side => Math.abs(a[side] - b[side]) <= 1);

// The first Back hides the player's controls, the next one leaves.
async function leavePlayer(b) {
  assert.equal(await b.evaluate("!!document.querySelector('.posd.bottom:not(.off)')"), true);
  await b.key(BACK);
  assert.equal(await b.evaluate("__fx.route().name === 'player' && !!document.querySelector('.posd.bottom.off')"), true);
  await b.key(BACK);
  await b.waitFor("__fx.route().name === 'detail' && !!App.focus.byKey('d-play')");
}

async function main() {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  const steps = [];
  const step = name => steps.push(name);
  const infoCalls = () => b.evaluate('window.__seriesInfo.slice()');
  try {
    await b.open(path.join(__dirname, 'series-versions.html'));
    await b.waitFor('window.App && App.router && App.router.top() && true');
    assert.equal(await b.evaluate('!!window.__fixtureStorageFailed'), false);
    assert.equal(await b.evaluate("localStorage.getItem('sahne_active')"), '"p1"');
    assert.equal(await b.realStorageCount(), 0, 'the fixture wrote to real storage');
    step('storage is an in-memory copy of the seed; the origin\'s real storage stays empty');
    await b.evaluate(helpers);
    await b.evaluate("App.router.root('series')");
    await b.waitFor("!!App.focus.byKey('genre-Action')");
    await b.evaluate("App.focus.set(App.focus.byKey('genre-Action'))");
    await b.key(OK);
    await b.waitFor("__fx.route().name === 'series-genres' && __fx.cards().length > 0");
    await b.sleep(400);

    const cards = await b.evaluate('__fx.cards()');
    const chip = key => (cards.find(card => card.key === key) || {}).chip;
    assert.equal(cards.length, 48);
    assert.equal(chip('genre-item-801'), '3 versions ▾');
    for (const key of ['genre-item-802', 'genre-item-803']) assert.equal(chip(key), undefined);
    for (const key of ['genre-item-804', 'genre-item-805', 'genre-item-807', 'genre-item-808']) assert.equal(chip(key), '', key);
    step('48 whole shows on the first page; three listings share one card, including one filed outside the genre; ' +
      'season, episode and reboot listings stay single');

    // Remote: open the menu, choose the third listing.
    await b.evaluate("App.focus.set(App.focus.byKey('genre-item-801'))");
    await b.sleep(700);
    await b.screenshot(path.join(out, 'results.png'));
    const beforeMenu = (await infoCalls()).length;
    await b.key(OK);
    await b.sleep(350);
    const remote = await b.evaluate('__fx.menu()');
    assert.deepEqual(remote.options.map(option => option.label), ['4K · HDR', '1080p · Hindi', '720p']);
    // A movie alternate stored under 801 is never read for series.
    assert.deepEqual(remote.options.map(option => option.tag), ['', '', '']);
    assert.equal(remote.focus, 'version-802');
    assert.equal(remote.cardKey, 'genre-item-801');
    anchored(remote);
    await b.screenshot(path.join(out, 'menu-remote.png'));
    await b.key(UP);
    assert.equal(await b.evaluate('__fx.key()'), 'version-802');
    await b.key(DOWN);
    await b.key(LEFT);
    await b.key(RIGHT);
    assert.equal(await b.evaluate('__fx.key()'), 'version-801');
    await b.key(DOWN);
    assert.equal(await b.evaluate('__fx.key()'), 'version-803');
    await b.sleep(700);
    assert.equal((await infoCalls()).length, beforeMenu, 'the menu looked up a listing');
    step('remote opens the anchored menu with no lookups and no movie marks; Up and Down move; Left and Right stay');

    await b.key(OK);
    await b.waitFor("__fx.route().name === 'detail' && !!App.focus.byKey('d-play') && __fx.episodes().length > 0");
    assert.deepEqual(await b.evaluate('__fx.route()'), {name: 'detail', type: 'series', id: 803, picked: false});
    assert.deepEqual(await b.evaluate('__fx.episodes()'), ['ep-8031', 'ep-8032']);
    assert.match(await b.evaluate("App.focus.byKey('d-play').textContent"), /2/);
    await b.screenshot(path.join(out, 'details-series.png'));
    step('the chosen 720p listing opens its own Details, episodes and Continue position');

    // My List saves this listing only.
    await b.evaluate("App.focus.set(App.focus.byKey('d-fav'))");
    await b.key(OK);
    assert.deepEqual(await b.evaluate("[App.fav.has('series', 803), App.fav.has('series', 801), App.fav.has('movie', 803)]"), [true, false, false]);
    step('the heart saves the chosen listing as a series under its own ID');

    // Resume plays its saved episode in its own queue.
    await b.evaluate("App.focus.set(App.focus.byKey('d-play'))");
    await b.key(OK);
    await b.waitFor("__fx.route().name === 'player'");
    assert.deepEqual(await b.evaluate('__fx.player()'),
      {name: 'player', kind: 'series', id: '8032', seriesId: 803, resume: true, picked: false, queue: ['8031', '8032'], qi: 1});
    await b.sleep(300);
    await leavePlayer(b);
    const progress = await b.evaluate("App.progress.continueList().map(function (c) { return [c.key, String(c.epId), c.t]; })");
    assert.deepEqual(progress, [['s803', '8032', 600]]);
    step('Resume opens the saved episode of this listing with its own queue; Back returns; Continue Watching keeps s803 at 10:00');

    // An episode from the start whose clock advances marks this listing.
    await b.evaluate("App.focus.set(App.focus.byKey('ep-8031'))");
    await b.key(OK);
    await b.waitFor("__fx.route().name === 'player'");
    assert.deepEqual(await b.evaluate('__fx.player()'),
      {name: 'player', kind: 'series', id: '8031', seriesId: 803, resume: true, picked: false, queue: ['8031', '8032'], qi: 0});
    assert.equal(await b.evaluate('App.seriesWorkedOrder({id: 803})'), 0);
    await b.evaluate('__fx.advance()');
    assert.ok(await b.evaluate('App.seriesWorkedOrder({id: 803})') > 0);
    assert.equal(await b.evaluate('App.movieWorkedOrder({id: 803}) + App.movieWorkedOrder({id: 8031}) + App.seriesWorkedOrder({id: 8031})'), 0);
    await leavePlayer(b);
    step('an episode whose clock advances marks its listing for this session only');

    await b.key(BACK);
    await b.waitFor("__fx.route().name === 'series-genres' && !!__fx.menu()");
    await b.sleep(400);
    const back = await b.evaluate('__fx.menu()');
    assert.equal(back.focus, 'version-803');
    assert.deepEqual(back.options.map(option => [option.key, option.tag]),
      [['version-803', 'Last worked'], ['version-802', ''], ['version-801', '']]);
    assert.equal(back.offset, remote.offset);
    assert.ok(same(back.panel, remote.panel), 'menu moved after Details');
    await b.screenshot(path.join(out, 'menu-last-worked.png'));
    step('Back restores scroll, menu, anchor and choice; the listing that played is first as Last worked');
    await b.key(BACK);
    assert.equal(await b.evaluate('__fx.menu()'), null);
    assert.equal(await b.evaluate('__fx.key()'), 'genre-item-801');
    step('Back dismisses to the poster');

    // A single listing opens Details directly.
    await b.evaluate("App.focus.set(App.focus.byKey('genre-item-804'))");
    await b.key(OK);
    await b.waitFor("__fx.route().name === 'detail'");
    assert.deepEqual(await b.evaluate('__fx.route()'), {name: 'detail', type: 'series', id: 804, picked: false});
    await b.key(BACK);
    await b.waitFor("__fx.route().name === 'series-genres'");
    assert.equal(await b.evaluate('__fx.key()'), 'genre-item-804');
    step('a season listing opens its own Details directly and returns to its card');

    // Pointer and wheel on the second page.
    await b.evaluate("App.focus.set(App.focus.byKey('genre-item-801'))");
    await b.sleep(300);
    for (let i = 0; i < 12 && await b.evaluate('__fx.key()') !== 'genre-more'; i++) await b.wheel(960, 540, 120);
    assert.equal(await b.evaluate('__fx.key()'), 'genre-more');
    await b.sleep(300);
    await b.click(...center(await b.evaluate("__fx.rect(App.focus.byKey('genre-more'))")));
    await b.waitFor('__fx.cards().length === 67');
    const all = await b.evaluate('__fx.cards()');
    const chipAll = key => (all.find(card => card.key === key) || {}).chip;
    assert.equal(chipAll('genre-item-806'), '');
    assert.equal(chipAll('genre-item-851'), '3 versions ▾');
    for (const key of ['genre-item-852', 'genre-item-853']) assert.equal(chipAll(key), undefined);
    for (let i = 0; i < 6; i++) {
      const rect = await b.evaluate("__fx.card('genre-item-851')");
      if (rect && rect.top >= 0 && rect.bottom <= 1040) break;
      await b.wheel(960, 540, 120);
    }
    await b.sleep(400);
    const lowland = await b.evaluate("__fx.card('genre-item-851')");
    await b.move(...center(lowland));
    assert.equal(await b.evaluate('__fx.key()'), 'genre-item-851');
    const beforePointer = (await infoCalls()).length;
    await b.click(...center(lowland));
    await b.sleep(350);
    const pointer = await b.evaluate('__fx.menu()');
    assert.deepEqual(pointer.options.map(option => option.label), ['1080p', '720p', 'SD']);
    anchored(pointer);
    await b.screenshot(path.join(out, 'menu-pointer.png'));
    const target = pointer.options.find(option => option.key === 'version-852');
    await b.move(...center(target.rect));
    assert.equal(await b.evaluate('__fx.key()'), 'version-852');
    assert.equal((await infoCalls()).length, beforePointer, 'the menu looked up a listing');
    await b.click(...center(target.rect));
    await b.waitFor("__fx.route().name === 'detail' && __fx.episodes().length > 0");
    assert.deepEqual(await b.evaluate('__fx.route()'), {name: 'detail', type: 'series', id: 852, picked: false});
    assert.deepEqual(await b.evaluate('__fx.episodes()'), ['ep-8521', 'ep-8522']);
    step('pointer and wheel reach the second page; a hovered listing opens its own Details and episodes');
    await b.key(ESC);
    await b.waitFor("__fx.route().name === 'series-genres' && !!__fx.menu()");
    await b.sleep(400);
    const returned = await b.evaluate('__fx.menu()');
    assert.equal(returned.focus, 'version-852');
    assert.equal(returned.offset, pointer.offset);
    assert.equal(await b.evaluate('__fx.cards().length'), 67);
    anchored(returned);
    const outsideX = returned.panel.right < 1700 ? 1850 : 200, outsideY = returned.panel.top > 200 ? 100 : 1000;
    await b.click(outsideX, outsideY);
    assert.equal(await b.evaluate('__fx.menu()'), null);
    assert.equal(await b.evaluate('__fx.key()'), 'genre-item-851');
    step('Escape restores the second page, scroll, menu and choice; a click outside dismisses it to its poster');

    // Grouped listings were looked up only when their Details opened (803,
    // 852) or as the focused card's existing track preview (801, which kept
    // focus longer than the preview delay). Other lookups are cards the
    // pointer and wheel focused on the way.
    const looked = Array.from(new Set(await infoCalls())).sort((x, y) => x - y);
    assert.deepEqual(looked.filter(id => [801, 802, 803, 851, 852, 853].includes(id)), [801, 803, 852]);
    step('no per-version lookups: grouped listings were looked up only for their Details or as the focused card');

    assert.equal(b.externalCount(), 0, 'network requests left the page');
    assert.equal(await b.realStorageCount(), 0, 'the fixture wrote to real storage');
    const blocked = await b.evaluate('window.__fixtureBlocked.requests');
    const media = await b.evaluate('window.__fixtureBlocked.media');
    const served = await b.evaluate('window.__fixtureServed.slice()');
    console.log(JSON.stringify({result: 'pass', steps, externalRequests: b.externalCount(), blockedInPage: blocked, mediaSourcesHeld: media,
      servedActions: Array.from(new Set(served)), seriesLookups: looked.length, screenshots: out}, null, 2));
  } finally {
    await b.close();
  }
}

main().catch(error => {
  console.error('FAIL: ' + (error && error.stack || error));
  process.exit(1);
});
