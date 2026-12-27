#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline check of grouped Movies results in Search, in headless Chrome. It
// runs the real app scripts against synthetic data with the network blocked
// and drives them with remote keys, the pointer and simulated dictation,
// including a cold search whose Series arrive late, returns from Details and
// queries that change while a card or menu is focused.
// Usage: node tools/browser-fixture/run-search-versions.cjs [screenshot directory]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {launch} = require('./cdp.cjs');

const OK = 13, LEFT = 37, UP = 38, RIGHT = 39, DOWN = 40, BACK = 461, ESC = 27;
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'velvo-search-versions'));
const helpers = `window.__fx = {
  key: function () { return App.focus.cur && App.focus.cur.getAttribute('data-key'); },
  route: function () { var t = App.router.top(); return {name: t.name, id: t.params.id, picked: !!t.params.pickedCopy}; },
  query: function () { return App.router.top().state.q; },
  rect: function (el) { var r = el.getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom}; },
  node: function (key) { return document.querySelector('.results [data-key="' + key + '"]'); },
  card: function (key) { var c = __fx.node(key); return c && __fx.rect(c.querySelector('.im')); },
  offsets: function (key) {
    var c = __fx.node(key), track = c && c.parentNode, vtrack = document.querySelector('.screen .vtrack');
    return {x: track ? track._off || 0 : null, y: vtrack ? vtrack._off || 0 : null};
  },
  rows: function () {
    return Array.prototype.map.call(document.querySelectorAll('.results .row'), function (row) {
      var cards = Array.prototype.map.call(row.querySelectorAll('.track > .fc'), function (c) {
        var chip = c.querySelector('.versions-chip');
        return c.getAttribute('data-key') + (chip ? ' ' + chip.textContent : '');
      });
      var kind = /^r-(movie|series|live|genre)/.exec(cards[0] || '');
      return {kind: kind ? kind[1] : '', title: row.querySelector('.t-row').textContent, cards: cards};
    });
  },
  movies: function () { return __fx.rows().filter(function (row) { return row.kind === 'movie'; })[0]; },
  menu: function () {
    var ov = document.querySelector('.version-ov');
    if (!ov) return null;
    var card = document.querySelector('.pc.versions-open'), list = ov.querySelector('.version-list');
    return {panel: __fx.rect(ov.querySelector('.version-menu')), card: card && __fx.rect(card.querySelector('.im')),
      cardKey: card && card.getAttribute('data-key'), focus: __fx.key(), modal: App.focus.modal === ov.querySelector('.version-menu'),
      listScroll: list.scrollTop,
      options: Array.prototype.map.call(ov.querySelectorAll('.version-opt'), function (o) {
        return {key: o.getAttribute('data-key'), label: o.querySelector('.version-label').textContent, rect: __fx.rect(o)};
      })};
  },
  dictate: function (text) {
    var input = document.querySelector('.search-native');
    input.value = text;
    input.dispatchEvent(new Event('input'));
  },
  press: function (code) {
    document.dispatchEvent(new KeyboardEvent('keydown', {keyCode: code, bubbles: true, cancelable: true}));
  },
  live: function () { var c = App.focus.cur; return !!c && document.body.contains(c) && c.offsetParent !== null; }
};`;

function inside(rect) {
  assert.ok(rect.left >= 0 && rect.top >= 0 && rect.right <= 1920 && rect.bottom <= 1080, 'outside the screen: ' + JSON.stringify(rect));
}
function anchored(menu) {
  inside(menu.panel);
  inside(menu.card);
  const {panel, card} = menu;
  assert.ok(panel.top >= card.bottom || panel.bottom <= card.top, 'menu covers its poster');
  assert.ok(Math.min(Math.abs(panel.top - card.bottom), Math.abs(card.top - panel.bottom)) <= 30, 'menu is not next to its poster');
  assert.ok(Math.abs(panel.left - card.left) <= 2 || panel.right >= 1920 - 60, 'menu is not aligned with its poster');
}
const center = rect => [Math.round((rect.left + rect.right) / 2), Math.round((rect.top + rect.bottom) / 2)];
const same = (a, b) => ['left', 'top', 'right', 'bottom'].every(side => Math.abs(a[side] - b[side]) <= 1);

async function main() {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  const steps = [];
  const step = name => steps.push(name);
  try {
    await b.open(path.join(__dirname, 'search-versions.html'));
    await b.waitFor('window.App && App.router && App.router.top() && true');
    assert.equal(await b.evaluate('!!window.__fixtureStorageFailed'), false);
    assert.equal(await b.realStorageCount(), 0, 'the fixture wrote to real storage');
    step('storage is an in-memory copy of the seed; the origin\'s real storage stays empty');
    await b.evaluate(helpers);

    // Cold search: Movies load, Series are held back. Home loads its own
    // rows first; wait for them so only the Search catalog is held.
    await b.waitFor("window.__fixtureServed.indexOf('get_series') >= 0");
    await b.sleep(1200);
    const servedAtHome = await b.evaluate('window.__fixtureServed.length');
    await b.evaluate("window.__fixtureHoldSeries = 7000; App.router.root('search')");
    await b.waitFor("window.__fixtureServed.indexOf('get_vod_streams') >= 0 && !!App.focus.byKey('k-f')");
    await b.sleep(100);
    for (const ch of 'fixture') await b.click(...center(await b.evaluate(`__fx.rect(App.focus.byKey('k-${ch}'))`)));
    await b.waitFor('__fx.rows().length > 0');
    // Park the pointer on an empty area, as a hidden Magic Remote cursor
    // would be: a pointer resting on a key takes focus when the menu closes.
    await b.move(1900, 1070);
    await b.sleep(300);
    let rows = await b.evaluate('__fx.rows()');
    assert.deepEqual(rows.map(row => row.kind), ['movie'], 'Series arrived before the cold search');
    assert.ok((await b.evaluate(`window.__fixtureServed.slice(${servedAtHome})`)).includes('get_series'), 'Search reused a series catalog');
    const expected = ['r-movie1', 'r-movie2', 'r-movie3', 'r-movie4', 'r-movie5', 'r-movie6', 'r-movie901 4 versions ▾', 'r-movie905',
      'r-movie911 6 versions ▾', 'r-movie921', 'r-movie922', 'r-movie931', 'r-movie932'];
    for (let i = 0; i < 17; i++) expected.push('r-movie' + (1001 + i));
    assert.deepEqual(rows[0].cards, expected);
    assert.match(rows[0].title, /· 30$/);
    const firstGrouping = await b.evaluate('window.__velvoSearchGrouping');
    assert.equal(typeof firstGrouping.versionIndexMs, 'number');
    assert.equal(firstGrouping.cards, 30);
    step('30 whole films: copies grouped before the limit (17 singles fit, not 15), a remake, conflicting IDs and future ' +
      'records separate, a copy filed elsewhere and a non-matching localized copy joined');

    // Remote: along the row to the Harbor card, which scrolls the row.
    await b.evaluate("App.focus.set(App.focus.byKey('r-movie1'))");
    for (let i = 0; i < 8; i++) await b.key(RIGHT);
    assert.equal(await b.evaluate('__fx.key()'), 'r-movie911');
    await b.sleep(400);
    assert.ok((await b.evaluate("__fx.offsets('r-movie911')")).x < 0, 'the row did not scroll');
    await b.screenshot(path.join(out, 'results-cold.png'));
    await b.key(OK);
    await b.sleep(350);
    const opened = await b.evaluate('__fx.menu()');
    assert.deepEqual((await b.evaluate('__fx.rows()')).map(row => row.kind), ['movie'], 'Series arrived before the menu opened');
    assert.equal(opened.cardKey, 'r-movie911');
    assert.equal(opened.modal, true);
    assert.equal(opened.options.length, 6);
    assert.deepEqual(opened.options.map(option => option.key).sort(),
      ['version-911', 'version-912', 'version-913', 'version-914', 'version-915', 'version-916']);
    assert.equal(opened.focus, opened.options[0].key);
    anchored(opened);
    await b.screenshot(path.join(out, 'menu-cold.png'));
    await b.key(UP);
    assert.equal(await b.evaluate('__fx.key()'), opened.options[0].key);
    await b.key(DOWN);
    await b.key(LEFT);
    await b.key(RIGHT);
    assert.equal(await b.evaluate('__fx.key()'), opened.options[1].key);
    step('remote opens the anchored menu with every copy; Up and Down move; Left and Right stay');

    // Series and Live arrive while the menu is open.
    await b.waitFor('__fx.rows().length === 3', 12000);
    await b.sleep(200);
    rows = await b.evaluate('__fx.rows()');
    assert.deepEqual(rows.map(row => row.kind), ['movie', 'series', 'live']);
    assert.deepEqual(rows[1].cards, ['r-series801', 'r-series802']);
    assert.deepEqual(rows[2].cards, ['r-live701']);
    const during = await b.evaluate('__fx.menu()');
    assert.equal(during.focus, opened.options[1].key);
    assert.ok(same(during.panel, opened.panel), 'late rows moved the menu');
    step('late Series and Live rows append below without moving or closing the menu; Series listings stay ungrouped');

    for (let i = 0; i < 6 && await b.evaluate('__fx.key()') !== 'version-916'; i++) await b.key(DOWN);
    assert.equal(await b.evaluate('__fx.key()'), 'version-916');
    const chosen = await b.evaluate('__fx.menu()');
    const chosenOffsets = await b.evaluate("__fx.offsets('r-movie911')");
    await b.key(OK);
    await b.waitFor("__fx.route().name === 'detail' && !!App.focus.byKey('d-play')");
    assert.deepEqual(await b.evaluate('__fx.route()'), {name: 'detail', id: 916, picked: true});
    await b.screenshot(path.join(out, 'details-picked.png'));
    await b.key(BACK);
    await b.waitFor("__fx.route().name === 'search' && !!__fx.menu()");
    await b.sleep(400);
    rows = await b.evaluate('__fx.rows()');
    assert.deepEqual(rows.map(row => row.kind), ['series', 'movie', 'live'], 'warm results should lead with Series');
    const back = await b.evaluate('__fx.menu()');
    assert.equal(back.focus, 'version-916');
    assert.equal(back.cardKey, 'r-movie911');
    assert.ok(same(back.card, chosen.card), 'poster moved after Details: ' + JSON.stringify([back.card, chosen.card]));
    assert.ok(same(back.panel, chosen.panel), 'menu moved after Details');
    const backOffsets = await b.evaluate("__fx.offsets('r-movie911')");
    assert.ok(Math.abs(backOffsets.x - chosenOffsets.x) <= 1, 'the row scroll changed: ' + JSON.stringify([backOffsets, chosenOffsets]));
    assert.ok(backOffsets.y < chosenOffsets.y, 'the page did not scroll to the lower Movies row');
    assert.equal(await b.evaluate('__fx.query()'), 'fixture');
    assert.match(await b.evaluate("document.querySelector('.search-display').textContent"), /fixture/);
    await b.screenshot(path.join(out, 'menu-restored.png'));
    step('the exact copy opens in Details; Back restores the query, poster on screen on both axes, menu and choice, ' +
      'although the rows came back in another order');

    await b.key(BACK);
    assert.equal(await b.evaluate('__fx.menu()'), null);
    assert.equal(await b.evaluate('__fx.key()'), 'r-movie911');
    assert.equal(await b.evaluate('__fx.query()'), 'fixture');
    await b.key(OK);
    await b.sleep(150);
    assert.equal(await b.evaluate('__fx.key()'), 'version-916');
    await b.key(ESC);
    assert.equal(await b.evaluate('__fx.menu()'), null);
    assert.equal(await b.evaluate('__fx.key()'), 'r-movie911');
    assert.equal(await b.evaluate("__fx.route().name"), 'search');
    assert.equal(await b.evaluate('__fx.query()'), 'fixture');
    step('Back and Escape dismiss the menu to its poster without deleting letters or leaving; reopening keeps the choice');

    // Pointer: open by click, hover, click outside, choose.
    const harbor = await b.evaluate("__fx.card('r-movie911')");
    await b.click(...center(harbor));
    await b.sleep(300);
    let pointer = await b.evaluate('__fx.menu()');
    assert.equal(pointer.cardKey, 'r-movie911');
    const target = pointer.options.find(option => option.key === 'version-912');
    await b.move(...center(target.rect));
    assert.equal(await b.evaluate('__fx.key()'), 'version-912');
    const outsideX = pointer.panel.right < 1700 ? 1850 : 200, outsideY = pointer.panel.top > 200 ? 100 : 1000;
    await b.click(outsideX, outsideY);
    assert.equal(await b.evaluate('__fx.menu()'), null);
    assert.equal(await b.evaluate('__fx.key()'), 'r-movie911');
    await b.click(...center(harbor));
    await b.sleep(300);
    pointer = await b.evaluate('__fx.menu()');
    await b.click(...center(pointer.options.find(option => option.key === 'version-912').rect));
    await b.waitFor("__fx.route().name === 'detail'");
    assert.deepEqual(await b.evaluate('__fx.route()'), {name: 'detail', id: 912, picked: true});
    await b.key(ESC);
    await b.waitFor("__fx.route().name === 'search' && !!__fx.menu()");
    await b.sleep(300);
    const pointerBack = await b.evaluate('__fx.menu()');
    assert.equal(pointerBack.focus, 'version-912');
    assert.ok(same(pointerBack.card, harbor), 'poster moved after a pointer choice');
    await b.key(BACK);
    step('pointer opens the menu, hovering focuses a version, a click outside dismisses it, a click chooses; Escape restores it');

    // A single copy opens Details directly.
    await b.key(LEFT);
    assert.equal(await b.evaluate('__fx.key()'), 'r-movie905');
    await b.sleep(300);
    const single = await b.evaluate("__fx.card('r-movie905')");
    await b.key(OK);
    await b.waitFor("__fx.route().name === 'detail'");
    assert.deepEqual(await b.evaluate('__fx.route()'), {name: 'detail', id: 905, picked: false});
    await b.key(BACK);
    await b.waitFor("__fx.route().name === 'search' && __fx.key() === 'r-movie905'");
    await b.sleep(300);
    assert.equal(await b.evaluate('__fx.menu()'), null);
    assert.ok(same(await b.evaluate("__fx.card('r-movie905')"), single), 'single card moved after Details');
    step('a single copy opens its Details directly and Back returns to the same card on screen');

    // Dictation: the card that ranks first for its query leads, at its
    // best-matching copy, and the index is reused.
    await b.evaluate("App.focus.set(App.focus.byKey('search-voice'))");
    await b.key(OK);
    await b.evaluate("__fx.dictate('harbor'); document.querySelector('.search-native').blur()");
    await b.waitFor("__fx.query() === 'harbor' && !!__fx.movies() && __fx.movies().cards[0] === 'r-movie960'");
    assert.deepEqual((await b.evaluate('__fx.movies()')).cards, ['r-movie960', 'r-movie915 6 versions ▾', 'r-movie961']);
    assert.deepEqual((await b.evaluate('__fx.rows()')).map(row => row.kind), ['movie']);
    assert.equal((await b.evaluate('window.__velvoSearchGrouping')).versionIndexMs, null);
    // The page was scrolled to the lower Movies row for the last query.
    inside(await b.evaluate("__fx.card('r-movie960')"));
    assert.equal((await b.evaluate("__fx.offsets('r-movie960')")).y, 0);
    await b.screenshot(path.join(out, 'results-new-query.png'));
    step('relevance is kept: a title-start hit, then the Harbor card at its own title-start copy, then an inside-word hit; ' +
      'the version index is reused; the new row is on screen although the page was scrolled down before');

    // A stale menu closes when dictation brings new results.
    await b.evaluate("App.focus.set(App.focus.byKey('r-movie915'))");
    await b.key(OK);
    await b.sleep(200);
    assert.equal((await b.evaluate('__fx.menu()')).cardKey, 'r-movie915');
    await b.evaluate("__fx.dictate('fixture')");
    assert.ok(await b.evaluate('__fx.menu()'), 'the menu closed before the debounce');
    await b.waitFor("!__fx.menu() && __fx.query() === 'fixture' && !!__fx.movies()");
    assert.equal(await b.evaluate('App.focus.modal'), null);
    assert.match(await b.evaluate('__fx.key()'), /^k-/);
    await b.evaluate("document.querySelector('.search-native').blur()");
    assert.equal((await b.evaluate('__fx.movies()')).cards.length, 30);
    await b.key(BACK);
    assert.equal(await b.evaluate('__fx.query()'), 'fixtur');
    step('dictation after the debounce replaces a stale menu with new results and returns focus to the keyboard, where Back deletes a letter');

    // A version chosen within the debounce of late dictation. Each group of
    // presses runs in one task, so the old refresh is certainly still due.
    const chooseLate = query => `__fx.dictate('${query}'); __fx.press(${OK}); __fx.route()`;
    for (const [from, to, wait] of [['fixture', 'fixture ha', 400], ['fixture ha', 'fixture h', 0]]) {
      await b.evaluate(`__fx.dictate('${from}')`);
      await b.waitFor(`__fx.query() === '${from}' && !!__fx.movies() && !!__fx.node('r-movie911')`);
      await b.sleep(350);
      await b.evaluate("App.focus.set(App.focus.byKey('r-movie911'))");
      await b.key(OK);
      await b.waitFor('!!__fx.menu()');
      await b.evaluate("App.focus.set(App.focus.byKey('version-914'))");
      if (wait) {
        assert.deepEqual(await b.evaluate(chooseLate(to)), {name: 'detail', id: 914, picked: true});
        await b.sleep(wait);
        await b.key(BACK);
      } else {
        await b.evaluate(`${chooseLate(to)}; __fx.press(${BACK})`);
        await b.sleep(400);
      }
      await b.waitFor("__fx.route().name === 'search' && !!__fx.menu()");
      await b.sleep(300);
      const late = await b.evaluate('__fx.menu()');
      assert.equal(late.focus, 'version-914');
      assert.equal(late.modal, true);
      assert.equal(late.cardKey, 'r-movie911');
      anchored(late);
      assert.equal(await b.evaluate('__fx.query()'), to);
      assert.equal(await b.evaluate('__fx.live()'), true);
      await b.key(BACK);
      assert.equal(await b.evaluate('__fx.menu()'), null);
      assert.equal(await b.evaluate('__fx.key()'), 'r-movie911');
    }
    step('a version chosen just after late dictation keeps its menu, choice and the new query, whether Back comes after or before the debounce');

    // Dictation replaces the row that holds the focused card.
    for (const [query, card] of [['nomatch', null], ['harbor', 'r-movie960']]) {
      await b.evaluate("__fx.dictate('fixture')");
      await b.waitFor("__fx.query() === 'fixture' && __fx.rows().length === 3");
      await b.sleep(350);
      // Down to the third row, which scrolls the page, then up to Movies.
      await b.evaluate("App.focus.set(App.focus.byKey('r-live701')); App.focus.set(App.focus.byKey('r-movie911'))");
      await b.sleep(300);
      assert.ok((await b.evaluate("__fx.offsets('r-movie911')")).y < 0, 'the page did not scroll');
      await b.evaluate(`__fx.dictate('${query}')`);
      await b.waitFor("!__fx.node('r-movie911')");
      if (card) inside(await b.evaluate(`__fx.card('${card}')`));
      else inside(await b.evaluate("__fx.rect(document.querySelector('.results .empty'))"));
      assert.equal(await b.evaluate('__fx.live()'), true);
      assert.match(await b.evaluate('__fx.key()'), /^k-/);
      await b.key(OK);
      assert.equal(await b.evaluate('__fx.route().name'), 'search');
      assert.equal(await b.evaluate('__fx.menu()'), null);
      assert.equal(await b.evaluate('__fx.live()'), true);
    }
    step('dictation while a card is focused moves focus to the keyboard and shows the new row or message; OK opens nothing removed');

    assert.equal(b.externalCount(), 0, 'network requests left the page');
    assert.equal(await b.realStorageCount(), 0, 'the fixture wrote to real storage');
    const blocked = await b.evaluate('window.__fixtureBlocked.requests');
    const served = await b.evaluate('window.__fixtureServed.slice()');
    console.log(JSON.stringify({result: 'pass', steps, externalRequests: b.externalCount(), blockedInPage: blocked,
      servedActions: Array.from(new Set(served)), screenshots: out}, null, 2));
  } finally {
    await b.close();
  }
}

main().catch(error => {
  console.error('FAIL: ' + (error && error.stack || error));
  process.exit(1);
});
