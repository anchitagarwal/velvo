#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline check of the Movies genre version menu in headless Chrome. It runs
// the real app scripts against synthetic data with the network blocked and
// drives them with remote keys and the pointer, including returns from
// Details. Usage: node tools/browser-fixture/run-genre-versions.cjs [screenshot directory]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {launch} = require('./cdp.cjs');

const OK = 13, LEFT = 37, UP = 38, RIGHT = 39, DOWN = 40, BACK = 461, ESC = 27;
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'velvo-genre-versions'));
const helpers = `window.__fx = {
  key: function () { return App.focus.cur && App.focus.cur.getAttribute('data-key'); },
  route: function () { var t = App.router.top(); return {name: t.name, id: t.params.id, picked: !!t.params.pickedCopy}; },
  rect: function (el) { var r = el.getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom}; },
  card: function (key) { var c = document.querySelector('.genre-results [data-key="' + key + '"]'); return c && __fx.rect(c.querySelector('.im')); },
  offset: function () { var t = document.querySelector('.genre-results'); return t ? t._off || 0 : null; },
  cards: function () {
    return Array.prototype.map.call(document.querySelectorAll('.genre-results .pc'), function (c) {
      var chip = c.querySelector('.versions-chip');
      return {key: c.getAttribute('data-key'), chip: chip ? chip.textContent : ''};
    });
  },
  menu: function () {
    var ov = document.querySelector('.version-ov');
    if (!ov) return null;
    var card = document.querySelector('.pc.versions-open'), list = ov.querySelector('.version-list');
    return {panel: __fx.rect(ov.querySelector('.version-menu')), card: card && __fx.rect(card.querySelector('.im')),
      cardKey: card && card.getAttribute('data-key'), focus: __fx.key(), offset: __fx.offset(), listScroll: list.scrollTop,
      options: Array.prototype.map.call(ov.querySelectorAll('.version-opt'), function (o) {
        var tag = o.querySelector('.version-tag'), detail = o.querySelector('.version-detail'), copy = o.querySelector('.version-copy');
        return {key: o.getAttribute('data-key'), label: o.querySelector('.version-label').textContent, detail: detail ? detail.textContent : '',
          detailRect: detail && __fx.rect(detail), copyRect: copy && __fx.rect(copy), tagRect: tag && __fx.rect(tag), tag: tag ? tag.textContent : '', rect: __fx.rect(o)};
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

async function main() {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  const steps = [];
  const step = name => steps.push(name);
  try {
    await b.open(path.join(__dirname, 'genre-versions.html'));
    await b.waitFor('window.App && App.router && App.router.top() && true');
    assert.equal(await b.evaluate('!!window.__fixtureStorageFailed'), false);
    assert.equal(await b.evaluate("localStorage.getItem('sahne_active')"), '"p1"');
    assert.equal(await b.realStorageCount(), 0, 'the fixture wrote to real storage');
    step('storage is an in-memory copy of the seed; the origin\'s real storage stays empty');
    await b.evaluate(helpers);
    await b.evaluate("App.router.root('movies')");
    await b.waitFor("!!App.focus.byKey('genre-Action')");
    await b.evaluate("App.focus.set(App.focus.byKey('genre-Action'))");
    await b.key(OK);
    await b.waitFor("__fx.route().name === 'movie-genres' && __fx.cards().length > 0");
    await b.sleep(400);

    const cards = await b.evaluate('__fx.cards()');
    const chip = key => (cards.find(card => card.key === key) || {}).chip;
    assert.equal(cards.length, 48);
    assert.equal(chip('genre-item-901'), '4 versions ▾');
    assert.equal(chip('genre-item-911'), '4 versions ▾');
    assert.equal(chip('genre-item-941'), '2 versions ▾');
    for (const key of ['genre-item-902', 'genre-item-903', 'genre-item-904', 'genre-item-912', 'genre-item-913', 'genre-item-914',
      'genre-item-942']) assert.equal(chip(key), undefined);
    for (const key of ['genre-item-921', 'genre-item-922', 'genre-item-923']) assert.equal(chip(key), '');
    step('48 whole films on the first page, grouped copies counted, including a copy filed outside the genre and bracketed tags; ' +
      'remake and conflicting IDs separate');

    // Remote: open, move, choose, return from Details, dismiss.
    await b.evaluate("App.focus.set(App.focus.byKey('genre-item-901'))");
    await b.sleep(400);
    await b.screenshot(path.join(out, 'results.png'));
    await b.key(OK);
    await b.sleep(350);
    const remote = await b.evaluate('__fx.menu()');
    // The seeded profile verified the 720p copy as the alternate for 901 in
    // an earlier run. Nothing advanced in this session, so it is marked as
    // verified rather than as the last copy that worked.
    assert.deepEqual(remote.options.map(option => option.label), ['720p', '4K · HDR', '1080p · Hindi', 'CAM Rip']);
    assert.deepEqual(remote.options.map(option => option.tag), ['Verified', '', '', '']);
    assert.equal(remote.focus, 'version-904');
    assert.equal(remote.cardKey, 'genre-item-901');
    anchored(remote);
    await b.screenshot(path.join(out, 'menu-remote.png'));
    await b.key(UP);
    assert.equal(await b.evaluate('__fx.key()'), 'version-904');
    await b.key(DOWN);
    await b.key(DOWN);
    await b.key(LEFT);
    await b.key(RIGHT);
    assert.equal(await b.evaluate('__fx.key()'), 'version-901');
    await b.key(DOWN);
    await b.key(DOWN);
    assert.equal(await b.evaluate('__fx.key()'), 'version-903');
    await b.key(UP);
    assert.equal(await b.evaluate('__fx.key()'), 'version-901');
    step('remote opens the anchored menu with the verified copy first; Up and Down move; Left and Right stay');
    // Choosing 901 explicitly must scan 901 itself, not its remembered 904.
    const sources = JSON.stringify(await b.evaluate("localStorage.getItem('velvo_resume_sources_p1')"));
    await b.evaluate("(function () { var probe = App.probe; window.__probes = []; App.probe = function (url) { " +
      "window.__probes.push(String(url).split('/').pop()); return probe.apply(this, arguments); }; }())");
    await b.key(OK);
    await b.waitFor("__fx.route().name === 'detail' && !!App.focus.byKey('d-play')");
    assert.deepEqual(await b.evaluate('__fx.route()'), {name: 'detail', id: 901, picked: true});
    await b.waitFor('window.__probes.length > 0');
    assert.deepEqual(await b.evaluate('window.__probes.slice()'), ['901.mp4']);
    assert.match(await b.evaluate("App.focus.byKey('d-play').textContent"), /10:00/);
    await b.screenshot(path.join(out, 'details-picked.png'));
    step('the chosen copy resumes and scans itself in Details, ahead of its remembered alternate');
    await b.key(BACK);
    await b.waitFor("__fx.route().name === 'movie-genres' && !!__fx.menu()");
    await b.sleep(400);
    const back = await b.evaluate('__fx.menu()');
    assert.equal(back.focus, 'version-901');
    assert.equal(back.offset, remote.offset);
    assert.ok(same(back.panel, remote.panel), 'menu moved after Details');
    step('Details opens the chosen copy; Back restores scroll, menu, anchor and choice');
    await b.key(BACK);
    assert.equal(await b.evaluate('__fx.menu()'), null);
    assert.equal(await b.evaluate('__fx.key()'), 'genre-item-901');
    await b.key(OK);
    await b.sleep(150);
    assert.equal(await b.evaluate('__fx.key()'), 'version-901');
    await b.key(BACK);
    step('Back dismisses to the poster; reopening keeps the choice');

    // A single copy opens Details directly.
    await b.evaluate("App.focus.set(App.focus.byKey('genre-item-921'))");
    await b.key(OK);
    await b.waitFor("__fx.route().name === 'detail'");
    assert.deepEqual(await b.evaluate('__fx.route()'), {name: 'detail', id: 921, picked: false});
    await b.key(BACK);
    await b.waitFor("__fx.route().name === 'movie-genres'");
    assert.equal(await b.evaluate('__fx.key()'), 'genre-item-921');
    step('single copies open Details directly and return to their card');

    // Pointer and wheel: Show More, a long list lower down, return, click outside.
    await b.evaluate("App.focus.set(App.focus.byKey('genre-item-901'))");
    await b.sleep(300);
    for (let i = 0; i < 12 && await b.evaluate('__fx.key()') !== 'genre-more'; i++) await b.wheel(960, 540, 120);
    assert.equal(await b.evaluate('__fx.key()'), 'genre-more');
    await b.sleep(300);
    await b.click(...center(await b.evaluate("__fx.rect(App.focus.byKey('genre-more'))")));
    await b.waitFor('__fx.cards().length === 68');
    assert.equal(await b.evaluate("__fx.cards().filter(function (c) { return c.key === 'genre-item-905'; })[0].chip"), '');
    for (let i = 0; i < 6; i++) {
      const rect = await b.evaluate("__fx.card('genre-item-931')");
      if (rect && rect.top >= 0 && rect.bottom <= 1040) break;
      await b.wheel(960, 540, 120);
    }
    await b.sleep(400);
    const lowland = await b.evaluate("__fx.card('genre-item-931')");
    await b.move(...center(lowland));
    assert.equal(await b.evaluate('__fx.key()'), 'genre-item-931');
    await b.click(...center(lowland));
    await b.sleep(350);
    const pointer = await b.evaluate('__fx.menu()');
    assert.equal(pointer.options.length, 9);
    assert.equal(pointer.options.at(-2).label, 'Telesync');
    assert.equal(pointer.options.at(-1).label, 'CAM Rip');
    assert.equal(pointer.options[0].label, '4K');
    anchored(pointer);
    await b.screenshot(path.join(out, 'menu-pointer.png'));
    const visible = pointer.options.filter(option => option.rect.bottom <= pointer.panel.bottom && option.rect.top >= pointer.panel.top);
    const target = visible[Math.min(2, visible.length - 1)];
    await b.move(...center(target.rect));
    assert.equal(await b.evaluate('__fx.key()'), target.key);
    step('pointer and wheel reach later pages; hovering focuses a version');
    // The wheel works like Down beside the menu. Over the list, focus follows
    // the row under the pointer as the list scrolls, like the rest of the app.
    // A wheel event does not move the pointer, so move it first.
    const besideX = pointer.panel.left > 400 ? pointer.panel.left - 120 : pointer.panel.right + 120;
    const besideY = Math.round((pointer.panel.top + pointer.panel.bottom) / 2);
    await b.move(besideX, besideY);
    for (let i = 0; i < 9; i++) await b.wheel(besideX, besideY, 120);
    const scrolled = await b.evaluate('__fx.menu()');
    assert.equal(scrolled.focus, pointer.options.at(-1).key);
    const shows = (menu, key) => {
      const rect = menu.options.find(option => option.key === key).rect;
      return rect.bottom <= menu.panel.bottom && rect.top >= menu.panel.top;
    };
    assert.ok(shows(scrolled, scrolled.focus), 'focused version scrolled out of view');
    assert.ok(scrolled.listScroll > 0);
    await b.screenshot(path.join(out, 'menu-scrolled.png'));
    await b.move(...center(pointer.panel));
    for (let i = 0; i < 9; i++) await b.wheel(...center(pointer.panel), -120);
    const wheeled = await b.evaluate('__fx.menu()');
    assert.ok(shows(wheeled, wheeled.focus), 'wheel over the list hid the focused version');
    step('the wheel moves through a long list, which scrolls to keep the focused version visible');
    await b.move(...center(target.rect));
    const hovered = await b.evaluate('__fx.key()');
    const chosen = await b.evaluate(`__fx.menu().options.find(function (o) { return o.key === ${JSON.stringify(hovered)}; })`);
    await b.click(...center(chosen.rect));
    await b.waitFor("__fx.route().name === 'detail'");
    assert.deepEqual(await b.evaluate('__fx.route()'), {name: 'detail', id: +hovered.replace('version-', ''), picked: true});
    await b.key(ESC);
    await b.waitFor("__fx.route().name === 'movie-genres' && !!__fx.menu()");
    await b.sleep(400);
    const returned = await b.evaluate('__fx.menu()');
    assert.equal(returned.focus, hovered);
    assert.equal(returned.offset, scrolled.offset);
    assert.equal(await b.evaluate('__fx.cards().length'), 68);
    anchored(returned);
    step('a pointer choice opens Details; Escape restores the second page, scroll and choice');
    const outsideX = returned.panel.right < 1700 ? 1850 : 200, outsideY = returned.panel.top > 200 ? 100 : 1000;
    await b.click(outsideX, outsideY);
    assert.equal(await b.evaluate('__fx.menu()'), null);
    assert.equal(await b.evaluate('__fx.key()'), 'genre-item-931');
    step('a click outside dismisses the menu to its poster');

    // Without the menu intent, Details still uses the verified alternate,
    // and the explicit choices above left that record unchanged.
    await b.evaluate("window.__probes = []; App.discovery.load('movie', function (err, catalog) { " +
      "App.openItem(catalog.items.filter(function (item) { return item.id === 901; })[0]); })");
    await b.waitFor("__fx.route().name === 'detail' && window.__probes.length > 0");
    assert.deepEqual(await b.evaluate('__fx.route()'), {name: 'detail', id: 901, picked: false});
    assert.deepEqual(await b.evaluate('window.__probes.slice()'), ['904.mp4']);
    assert.equal(JSON.stringify(await b.evaluate("localStorage.getItem('velvo_resume_sources_p1')")), sources);
    await b.key(BACK);
    await b.waitFor("__fx.route().name === 'movie-genres'");
    step('Details opened normally still uses the verified alternate, which stays stored');

    // Science Fiction stopped at 2021 on the C3 because a newer film had an
    // empty listing genre and only Details named it.
    const openGenre = async name => {
      await b.evaluate("App.router.root('movies')");
      await b.waitFor(`!!App.focus.byKey(${JSON.stringify('genre-' + name)})`);
      await b.evaluate(`App.focus.set(App.focus.byKey(${JSON.stringify('genre-' + name)}))`);
      await b.key(OK);
      await b.waitFor("__fx.route().name === 'movie-genres' && __fx.cards().length > 0");
      await b.sleep(300);
      return (await b.evaluate('__fx.cards()')).map(card => card.key);
    };
    assert.deepEqual(await openGenre('Science Fiction'), ['genre-item-951']);
    await b.evaluate("App.discovery.load('movie', function (err, catalog) { " +
      "App.openItem(catalog.items.filter(function (item) { return item.id === 952; })[0]); })");
    await b.waitFor("__fx.route().name === 'detail' && __fx.route().id === 952 && !!App.focus.byKey('d-play')");
    await b.key(BACK);
    await b.waitFor("__fx.route().name === 'movie-genres' && __fx.cards().length > 0");
    assert.deepEqual((await b.evaluate('__fx.cards()')).map(card => card.key), ['genre-item-951']);
    step('Science Fiction first shows only the category-tagged 2021 film; Back from Details keeps that snapshot');
    await b.key(BACK);
    await b.waitFor("__fx.route().name === 'movies' && !!App.focus.byKey('genre-Science Fiction')");
    // The landing page returns from its own snapshot without loading.
    assert.equal((await b.evaluate('window.__velvoDiscovery[window.__velvoDiscovery.length - 1]')).restored, 1);
    await b.evaluate("App.focus.set(App.focus.byKey('genre-Science Fiction'))");
    await b.key(OK);
    await b.waitFor("__fx.route().name === 'movie-genres' && __fx.cards().length > 1");
    assert.deepEqual((await b.evaluate('__fx.cards()')).map(card => card.key), ['genre-item-952', 'genre-item-951']);
    const fresh = await b.evaluate('window.__velvoDiscovery[window.__velvoDiscovery.length - 1]');
    assert.equal(fresh.genre, 1);
    assert.equal(fresh.cachedLoad, 1);
    assert.equal(fresh.genreUpdates, 1, 'only Science Fiction gained the film; its category already files it under Drama');
    assert.equal(fresh.buildMs, null, 'no rebuild');
    assert.equal(typeof fresh.rerankMs, 'number');
    const remembered = JSON.parse(await b.evaluate("localStorage.getItem('velvo_genre_evidence')"));
    assert.deepEqual(Object.keys(remembered.entries).filter(key => key === 'm952'), ['m952']);
    step('the next fresh visit lists the 2024 film first from its Details, without a rebuild, and remembers it for this account');

    // Quality from cached Details: the untagged Lowland copy is unknown
    // until its Details are read anywhere in the app.
    const lowlandLabels = async () => {
      await openGenre('Action');
      await b.evaluate("App.focus.byKey('genre-more').onok()");
      await b.waitFor("!!App.focus.byKey('genre-item-931')");
      await b.evaluate("App.focus.set(App.focus.byKey('genre-item-931'))");
      await b.key(OK);
      await b.waitFor('!!__fx.menu()');
      const menu = await b.evaluate('__fx.menu()');
      await b.key(BACK);
      return Object.fromEntries(menu.options.map(option => [option.key, option.detail || option.label]));
    };
    const before = await lowlandLabels();
    assert.equal(before['version-936'], 'Quality unknown');
    const servedBefore = await b.evaluate('window.__fixtureServed.length');
    await b.evaluate("App.api({action: 'get_vod_info', vod_id: 936}, function () {})");
    await b.waitFor(`window.__fixtureServed.length > ${servedBefore}`);
    const after = await lowlandLabels();
    assert.match(after['version-936'], /^1080p\b/);
    assert.ok(!Object.values(after).includes('Quality unknown'), JSON.stringify(after));
    for (const key of Object.keys(before)) if (key !== 'version-936') assert.equal(after[key], before[key]);
    step('an untagged copy shows the quality its cached Details measure; tagged copies keep their labels');

    // Quality from an earlier launch: the untagged Harbor copy plays until
    // its clock advances, then the session evidence is dropped, leaving
    // only the stored size.
    const harborCopy = async () => {
      await openGenre('Action');
      await b.evaluate("App.focus.set(App.focus.byKey('genre-item-911'))");
      await b.key(OK);
      await b.waitFor('!!__fx.menu()');
      const menu = await b.evaluate('__fx.menu()');
      await b.key(BACK);
      return menu.options.find(option => option.key === 'version-911');
    };
    // Nothing loads; the real player code sees the element's clock move.
    const playing = (time, width = 1280) => b.evaluate(`(function () {
      var v = document.getElementById('video'), now = {readyState: 4, paused: false, seeking: false, error: null, duration: 5400,
        videoWidth: ${width}, videoHeight: ${width && 534}, currentTime: ${time}};
      Object.keys(now).forEach(function (name) {
        Object.defineProperty(v, name, {configurable: true, get: function () { return now[name]; }, set: function () {}});
      });
      v.dispatchEvent(new Event('timeupdate'));
    }())`);
    const playerReady = "__fx.route().name === 'player' && !!document.getElementById('video').src";
    const unread = await harborCopy();
    assert.deepEqual([unread.label, unread.detail], ['MKV', 'Quality unknown']);
    await b.evaluate("App.discovery.load('movie', function (err, catalog) { " +
      "App.playMovie(catalog.items.filter(function (item) { return item.id === 911; })[0], false, true); })");
    await b.waitFor(playerReady);
    await playing(0);
    await playing(0.5);
    await b.evaluate('App.router.back()');
    const sizes = JSON.parse(await b.evaluate("localStorage.getItem('velvo_decoded_sizes_p1')"));
    assert.deepEqual(Object.keys(sizes.entries), ['m911']);
    assert.equal((await harborCopy()).tag, 'Last worked');
    await b.evaluate("App.profileId = 'p2'; App.movieWorkedOrder({id: 911}); App.profileId = 'p1'; undefined");
    const kept = await harborCopy();
    assert.match(kept.label, /^720p/);
    assert.equal(kept.tag, '');
    step('a size decoded by verified playback still labels its copy without session evidence, and marks nothing');

    // Start over from Details, left before the clock advances.
    await b.evaluate("App.discovery.load('movie', function (err, catalog) { " +
      "App.openItem(catalog.items.filter(function (item) { return item.id === 901; })[0]); })");
    await b.waitFor("__fx.route().name === 'detail' && !!App.focus.byKey('d-restart')");
    await b.evaluate("App.focus.set(App.focus.byKey('d-restart'))");
    await b.key(OK);
    await b.waitFor(playerReady);
    await playing(0);
    await b.evaluate('App.router.back()');
    await b.waitFor("__fx.route().name === 'detail' && !!App.focus.byKey('d-play')");
    assert.match(await b.evaluate("App.focus.byKey('d-play').textContent"), /10:00/);
    assert.equal(JSON.stringify(await b.evaluate("localStorage.getItem('velvo_resume_sources_p1')")), sources);
    step('Start over left before the clock advances keeps the saved place and the verified alternate');

    // Six copies without any quality: each tells what is known of it.
    const hollow = async () => {
      await openGenre('Horror');
      await b.evaluate("App.focus.set(App.focus.byKey('genre-item-961'))");
      const requests = await b.evaluate('window.__fixtureServed.length + window.__fixtureBlocked.requests');
      await b.key(OK);
      await b.waitFor('!!__fx.menu()');
      await b.sleep(200);
      const menu = await b.evaluate('__fx.menu()');
      assert.equal(await b.evaluate('window.__fixtureServed.length + window.__fixtureBlocked.requests'), requests, 'the menu requested something');
      return menu;
    };
    const sparseLabels = {961: 'MP4 · Copy 1', 962: 'MKV · English / Hindi · Copy 1', 963: 'MP4 · Copy 2', 964: 'MP4 · Copy 3',
      965: 'MKV · English / Hindi · Copy 2', 966: 'MP4 · Copy 4'};
    const checkSparse = (menu, order) => {
      assert.deepEqual(menu.options.map(option => option.key), order.map(id => 'version-' + id));
      for (const option of menu.options) {
        assert.equal(option.label, sparseLabels[option.key.slice(8)]);
        assert.equal(option.detail, 'Quality unknown');
        assert.equal(Math.round(option.rect.bottom - option.rect.top), 64);
        for (const part of [option.copyRect, option.detailRect]) {
          assert.ok(part.left >= option.rect.left && part.right <= (option.tagRect ? option.tagRect.left : option.rect.right) &&
            part.top >= option.rect.top && part.bottom <= option.rect.bottom, 'hidden text in ' + option.label);
        }
        assert.ok(option.copyRect.bottom <= option.detailRect.top + 1, 'lines overlap');
      }
      anchored(menu);
    };
    checkSparse(await hollow(), [961, 962, 963, 964, 965, 966]);
    await b.screenshot(path.join(out, 'menu-sparse.png'));
    await b.key(DOWN);
    assert.equal(await b.evaluate('__fx.key()'), 'version-962');
    await b.key(BACK);
    // Details state bitrates without a unit: nothing is shown or guessed.
    const beforeHollow = await b.evaluate('window.__fixtureServed.length');
    await b.evaluate("[961, 962, 963, 964, 965, 966].forEach(function (id) { App.api({action: 'get_vod_info', vod_id: id}, function () {}); })");
    await b.waitFor(`window.__fixtureServed.length >= ${beforeHollow + 6}`);
    await b.sleep(100);
    // Copy 965 played at an unreported size: it leads as last worked.
    await b.evaluate("App.playMovie({id: 965, title: 'Fixture Hollow', year: '2016', ext: 'mkv'}, false, true)");
    await b.waitFor(playerReady);
    await playing(0, 0);
    await playing(0.5, 0);
    await b.evaluate('App.router.back()');
    const worked = await hollow();
    checkSparse(worked, [965, 961, 962, 963, 964, 966]);
    assert.equal(worked.options[0].tag, 'Last worked');
    assert.equal(worked.focus, 'version-965');
    await b.screenshot(path.join(out, 'menu-sparse-worked.png'));
    await b.key(BACK);
    step('six copies without quality show container, audio and a visible copy number over “Quality unknown”, also as Last worked, with no requests');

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
