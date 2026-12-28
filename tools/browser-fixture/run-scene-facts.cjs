#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline check of scene facts in headless Chrome, in English and Turkish at
// 1920x1080: pairing in the settings, permission, loading, cited cards and
// their layout, native keys and pointer, Back, and the picture guard on a real
// canvas. The page reaches no network at all. Its requests to the app's own
// service go to service/scene-facts.js here, and from there over verified TLS
// with a throwaway certificate to the real Mac service on 127.0.0.1, whose
// search and analysis answers are made up.
// Usage: node tools/browser-fixture/run-scene-facts.cjs [screenshot directory]
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {launch} = require('./cdp.cjs');
const {fakeRequest, page, brave, claude} = require('../../tests/scene-facts-fixture.cjs');
const root = '../../companion/scene-facts/';
const {NAME, ADDRESS, CA, LEAF, authority, loopback} = require('../../tests/scene-facts-tls.cjs');
const client = require('../../service/scene-facts.js').create(loopback());
const {createTransport} = require(root + 'transport.js');
const {createServer, createPairing} = require(root + 'server.js');
const {assemble} = require(root + 'cli.js');
const config = require(root + 'config.js');

const OK = 13, UP = 38, DOWN = 40, BACK = 461;
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'velvo-scene-facts'));
const PAGES = [page('Glass Harbor (film) - Wikipedia', 'https://en.wikipedia.org/wiki/Glass_Harbor_(film)',
  'Glass Harbor is a 2031 drama film. The film was shot in Aveiro, Portugal. Cinematography was by Lena Ortqvist. Production design by Marit Solheim-Andersen.',
  'The lighthouse scene of Glass Harbor was filmed at Barra Point, Portugal. The music was composed by Ines Caldeira.')];
const NOTE = {work: {kind: 'movie', title: 'Glass Harbor', year: 2031, duration: 7200}, facts: [{template: 'note', kind: 'prop', from: 590, to: 640, source: {title: 'Harbor location notes', url: 'https://example.org/lamp'},
  values: {text: 'The lamp in this room is a working ship lantern that the art department found in a yard near the harbor.', textTr: 'Bu odadaki lamba, sanat ekibinin limana yakın bir tersanede bulduğu çalışan bir gemi feneri.'}}]};
const helpers = `window.__fx = {
  key: function () { return App.focus.cur && App.focus.cur.getAttribute('data-key'); },
  box: function (key) { var r = document.querySelector('[data-key="' + key + '"]').getBoundingClientRect(); return {x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, left: r.left, right: r.right}; },
  panel: function () { var p = document.querySelector('.facts-panel'); return p && p.getAttribute('data-state'); },
  text: function () { return document.querySelector('.facts-panel').textContent; },
  // Whatever is cut off sideways, or below a part that does not scroll.
  overflow: function () {
    return Array.prototype.filter.call(document.querySelectorAll('.facts-panel *'), function (n) {
      var r = n.getBoundingClientRect();
      return r.width && !n.closest('svg') && (r.left < 1140 || r.right > 1920 || n.classList.contains('fp-btn') && r.bottom > 1080 || n.scrollWidth > n.clientWidth + 1 && n.clientWidth && getComputedStyle(n).display !== 'inline' ||
        n.classList.contains('fp-status') && n.scrollHeight > n.clientHeight);
    }).map(function (n) { return n.className + ':' + n.textContent.slice(0, 40); });
  }
};`;

(async () => {
  fs.mkdirSync(out, {recursive: true});
  process.chdir(path.join(__dirname, '../..'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-facts-')), store = config.open(home), pairing = createPairing();
  let delay = 0;
  const net = fakeRequest(call => call.host === 'api.anthropic.com' ? claude(['lighthouse']) : brave(PAGES));
  fs.writeFileSync(path.join(home, 'cert.pem'), LEAF.cert);
  fs.writeFileSync(path.join(home, 'key.pem'), LEAF.key, {mode: 0o600});
  store.init({host: '127.0.0.1', port: 8765, name: NAME, cert: path.join(home, 'cert.pem'), key: path.join(home, 'key.pem')});
  store.saveSecret('search', 'made-up-key');
  store.saveSecret('analysis', 'made-up-key');
  store.change(all => { all.research.enabled = all.analysis.enabled = true; });
  fs.writeFileSync(path.join(store.notes, 'glass.json'), JSON.stringify(NOTE));
  const {service: quick} = assemble(store, createTransport(net.request));
  const service = {disclosure: quick.disclosure, binding: quick.binding, instance: quick.instance, facts: async (...args) => { await new Promise(resolve => setTimeout(resolve, delay)); return quick.facts(...args); }};
  const server = createServer({host: '127.0.0.1', port: 0, name: NAME, tls: LEAF, store, service, pairing}), {port} = await server.listen();
  const c = await launch();
  // Requests of the page to the app's own service, and what comes back.
  const asked = [], sent = () => asked.filter(one => one.action === 'facts').length, messages = new Map();
  let pumping = true;
  const pump = (async () => {
    while (pumping) {
      const {sent: found, canceled} = await c.evaluate('window.__luna ? {sent: __luna.sent.splice(0), canceled: __luna.canceled.splice(0)} : {sent: [], canceled: []}').catch(() => ({sent: [], canceled: []}));
      found.forEach(one => {
        assert.deepEqual([one.uri, one.method, one.subscribe], ['luna://io.github.ftanborn.velvo.stream', 'sceneFacts', true]);
        asked.push(one.parameters);
        const message = {sender: 'io.github.ftanborn.velvo', isSubscription: true, uniqueToken: String(one.id), payload: one.parameters,
          respond: result => { c.evaluate(`__luna.answer(${one.id}, ${JSON.stringify(result)})`).catch(() => {}); }};
        messages.set(one.id, message);
        client.handle(message);
      });
      canceled.forEach(id => { if (messages.has(id)) client.cancel(messages.get(id)); });
      await c.sleep(30);
    }
  })();
  try {
    const fx = expression => c.evaluate('__fx.' + expression), state = name => c.waitFor(`__fx.panel() === '${name}'`);
    const select = async key => { await c.evaluate(`App.focus.set(document.querySelector('[data-key="${key}"]'))`); await c.key(OK); };
    const shot = name => c.sleep(250).then(() => c.screenshot(path.join(out, name + '.png')));
    const calls = () => c.evaluate('window.__video.calls.join()');
    await c.open('tools/browser-fixture/scene-facts.html'); // only a file page may open another
    await c.waitFor('window.__loaded');
    for (const lang of ['en', 'tr']) {
      await c.evaluate(`location.href = ${JSON.stringify(pathToFileURL(path.resolve('tools/browser-fixture/scene-facts.html')) + '?lang=' + lang + '&queue')}`);
      await c.sleep(300);
      await c.waitFor('window.__loaded');
      await c.evaluate(helpers);

      // Settings: pair with the code of the Mac.
      await select('tab-facts');
      const code = pairing.start(), fill = (key, value) => c.evaluate(`document.querySelector('input[data-key="${key}"]').value = ${JSON.stringify(value)}`);
      const active = () => c.evaluate('document.activeElement.getAttribute("data-key")');
      const said = text => c.waitFor(`document.querySelector('.panel').textContent.indexOf(${JSON.stringify(text)}) >= 0`);
      await fill('facts-address', ADDRESS + ':' + port);
      await fill('facts-name', NAME);
      await fill('facts-code', code);
      // Without the CA, and with another one, the Mac is not verified.
      for (const ca of ['', authority('Another CA').base64]) {
        await fill('facts-ca', ca);
        await select('facts-pair');
        await said(lang === 'en' ? "certificate couldn't be verified" : 'sertifikası doğrulanamadı');
      }
      await fill('facts-ca', CA.base64);
      await c.evaluate(`App.focus.set(document.querySelector('[data-key="facts-pair"]'))`);
      await said(CA.base64.slice(-8));
      assert.equal(await active(), 'facts-pair');
      await shot(lang + '-settings-pair');
      await select('facts-pair');
      await c.waitFor('document.querySelector(\'[data-key="facts-research"]\')');
      const controls = () => c.evaluate(`Array.prototype.map.call(document.querySelectorAll('.panel [role]:not([role="status"])'), function (n) { return [n.getAttribute('data-key'), n.getAttribute('role'), n.getAttribute('aria-checked')].join(' '); })`);
      assert.deepEqual([await active(), await controls()], ['facts-research', ['facts-unpair button ', 'facts-research switch false']]);
      await select('facts-research');
      assert.deepEqual([await active(), await controls()], ['facts-research', ['facts-unpair button ', 'facts-research switch true', 'facts-dialogue switch false', 'facts-frame switch false']]);
      assert.match(await c.evaluate(`document.activeElement.getAttribute('aria-label')`), lang === 'en' ? /^Web research\. .*Brave Search/ : /^Web araması\. .*Brave Search/);
      await select('facts-dialogue');
      assert.deepEqual([await active(), (await controls())[2]], ['facts-dialogue', 'facts-dialogue switch true']);
      await select('facts-dialogue');
      assert.equal((await controls())[2], 'facts-dialogue switch false');
      // Keeping video is offered only below the picture, and ends with it.
      await select('facts-frame');
      assert.deepEqual([await active(), (await controls()).slice(3)], ['facts-frame', ['facts-frame switch true', 'facts-keep switch false']]);
      await select('facts-keep');
      assert.deepEqual([await active(), (await controls())[4]], ['facts-keep', 'facts-keep switch true']);
      assert.match(await c.evaluate(`document.activeElement.getAttribute('aria-label')`), lang === 'en' ? /^Keep video in memory.*24 MiB/ : /^Görüntü için videoyu.*24 MiB/);
      assert.deepEqual(await c.evaluate(`Array.prototype.filter.call(document.querySelectorAll('.panel [role="switch"]'), function (n) {
        return n.querySelector('.lb').getBoundingClientRect().bottom > n.getBoundingClientRect().bottom; }).map(function (n) { return n.getAttribute('data-key'); })`), [], 'a hint runs out of its row');
      await shot(lang + '-settings-keep');
      await select('facts-frame');
      assert.deepEqual((await controls()).slice(3), ['facts-frame switch false']);
      await select('facts-frame');
      assert.equal((await controls())[4], 'facts-keep switch false', 'it has to be allowed again');
      assert.deepEqual(await c.evaluate(`Array.prototype.filter.call(document.querySelectorAll('.panel .setrow'), function (n) {
        return n.querySelector('.lb').getBoundingClientRect().bottom > n.getBoundingClientRect().bottom; }).length`), 0, 'a hint runs out of its row');
      await shot(lang + '-settings-paired');
      await c.evaluate('delete App.prefs.sceneFacts'); // the player asks by itself

      // The controls with the new button fit in one row.
      await c.evaluate('window.__play()');
      await c.waitFor('window.__ready');
      await c.key(UP);
      const row = await c.evaluate(`(function () { var l = document.querySelector('.pctl .lft').getBoundingClientRect(), r = document.querySelector('.pctl .rgt').getBoundingClientRect(); return [l.right, r.left, r.right]; }())`);
      assert.ok(row[0] < row[1] && row[2] <= 1920, 'the controls overlap');
      await shot(lang + '-controls');

      // Permission first, and nothing sent before it.
      const before = sent();
      await select('p-facts');
      await state('consent');
      assert.deepEqual([await active(), await fx('key()')], ['facts-dialogue', 'facts-dialogue']);
      assert.equal(await calls(), 'pause');
      assert.deepEqual(await fx('overflow()'), []);
      await shot(lang + '-consent');
      assert.equal(sent(), before);
      await c.sleep(750);
      await c.key(OK); // the subtitle lines
      await c.key(DOWN);
      await c.key(OK); // the picture
      assert.deepEqual([await fx('key()'), await active()], ['facts-frame', 'facts-frame']);
      // Only now is keeping video offered, unchecked and in full view.
      await c.key(DOWN);
      assert.deepEqual([await fx('key()'), await active(), await c.evaluate('document.activeElement.getAttribute("aria-checked")')], ['facts-keep', 'facts-keep', 'false']);
      await c.sleep(300);
      const place = await c.evaluate('(function () { var r = document.activeElement.getBoundingClientRect(), b = document.querySelector(".fp-body").getBoundingClientRect(); return [r.top >= b.top, r.bottom <= b.bottom]; }())');
      assert.deepEqual([place, await fx('overflow()')], [[true, true], []]);
      await shot(lang + '-consent-keep');
      await c.key(DOWN);
      assert.match(await fx('key()'), /facts-(?:allow|local)/);
      delay = 900;
      await select('facts-allow');
      await state('loading');
      assert.equal(await active(), 'facts-close');
      await shot(lang + '-loading');
      await state('results');
      delay = 0;
      assert.deepEqual(await c.evaluate('[App.prefs.sceneFacts.frame, App.prefs.sceneFacts.keep]'), [true, false]);
      assert.equal(await active(), 'facts-card-0');
      const wide = await fx('box("facts-close")');
      await c.click(1300, 180); // beside the controls
      assert.equal(await active(), 'facts-card-0');
      await c.move(wide.x, wide.y);
      assert.deepEqual([await active(), await fx('key()')], ['facts-close', 'facts-close']);
      await c.move(400, 300); // or it would point at the controls behind
      await c.evaluate('App.focus.set(document.querySelector(\'[data-key="facts-card-0"]\'))');
      assert.equal(await c.evaluate('document.querySelector(".fp-body").scrollTop'), 0);
      // The fixture's video holds no picture: the canvas stays as it was.
      assert.ok(net.calls.every(call => call.host === 'api.search.brave.com'));
      // The scene: the one note with a time, and the way to the rest.
      const text = await fx('text()');
      assert.match(text, lang === 'en' ? /^Scene facts10:00Scene facts for this moment: 1Prop/ : /^Sahne bilgisi10:00Bu anın sahne bilgileri: 1Aksesuar/);
      assert.match(text, lang === 'en' ? /The picture couldn't be read/ : /Görüntü okunamadı/);
      assert.match(text, lang === 'en' ? /working ship lantern/ : /gemi feneri/);
      assert.doesNotMatch(text, /Aveiro|Barra Point|Ortqvist/);
      assert.deepEqual(await fx('overflow()'), []);
      await shot(lang + '-results');
      await c.sleep(750);
      await c.key(DOWN);
      assert.deepEqual([await fx('key()'), await active()], ['facts-title', 'facts-title']);
      await shot(lang + '-results-row');
      await c.key(OK);
      await state('title');
      assert.deepEqual([await fx('key()'), await active(), await fx('overflow()')], ['facts-card-0', 'facts-card-0', []]);
      const general = await fx('text()');
      assert.match(general, lang === 'en' ? /^Movie facts10:00\d · About the whole movie, not this moment\./ : /^Film bilgileri10:00\d · Filmin geneli içindir, bu an için değil\./);
      assert.match(general, /Barra Point, Portugal/);
      assert.match(general, lang === 'en' ? /does not say which scene it means/ : /hangi sahne olduğunu belirtmiyor/);
      assert.doesNotMatch(general, /working ship lantern|gemi feneri/);
      await shot(lang + '-title');
      for (let i = 0; i < 6; i++) await c.key(DOWN);
      await shot(lang + '-title-end');
      assert.match(await fx('key()'), /facts-more/);
      await c.key(DOWN);
      assert.match(await fx('key()'), /facts-(?:back|close)/);

      // Back leads to the scene, by key, and by pointer on its own button.
      await c.key(BACK);
      assert.deepEqual([await fx('panel()'), await active(), await calls()], ['results', 'facts-title', 'pause']);
      for (const key of ['facts-title', 'facts-back']) {
        await c.sleep(750);
        const at = await fx(`box("${key}")`);
        await c.click(at.x, at.y);
      }
      assert.equal(await fx('panel()'), 'results'); // the pointer now points at what is there instead
      await c.move(400, 300);

      // One press of Back returns to the same playback.
      await c.key(BACK);
      assert.deepEqual([await fx('panel()'), await calls(), await fx('key()')], [null, 'pause,play', 'p-facts']);
      assert.equal(await active(), 'p-facts');
      // Again from memory, after the Mac was checked, by pointer, and closed by a
      // press on the video.
      const count = asked.length, facts = sent(), button = await fx('box("p-facts")');
      await c.click(button.x, button.y);
      await state('results');
      assert.deepEqual([asked.length, asked[count].action, asked[count].body, sent()], [count + 1, 'status', {v: 1}, facts]);
      await c.click(400, 400);
      assert.equal(await fx('panel()'), null);
      assert.equal(await calls(), 'pause,play,pause,play');

      // The guard on a real canvas: a drawn picture passes, others do not.
      const guard = await c.evaluate(`(function () {
        function source(paint) { var s = document.createElement('canvas'); s.width = 640; s.height = 360; paint(s.getContext('2d')); return s; }
        function take(paint) { var p = App.sceneFacts.frame(source(paint), function () { return true; }); return p && [p.slice(0, 23), p.length]; }
        return {
          picture: take(function (x) { for (var i = 0; i < 64; i++) { x.fillStyle = 'hsl(' + i * 5 + ',60%,' + (20 + i) + '%)'; x.fillRect(i * 10, 0, 10, 360); } }),
          black: take(function (x) { x.fillStyle = '#000'; x.fillRect(0, 0, 640, 360); }), clear: take(function () {}),
          flat: take(function (x) { x.fillStyle = '#567'; x.fillRect(0, 0, 640, 360); }), video: App.sceneFacts.frame(document.createElement('video'), function () { return true; })
        };
      }())`);
      assert.equal(guard.picture[0], 'data:image/jpeg;base64,');
      assert.deepEqual([guard.black, guard.clear, guard.flat, guard.video], [null, null, null, null]);

      // A seek of the video while the panel is open: closed by Back, not resumed.
      await c.key(UP);
      await select('p-facts');
      await state('results');
      await c.evaluate("(function () { var v = document.querySelector('#video'); window.__video.time = 700; v.dispatchEvent(new Event('seeking')); v.dispatchEvent(new Event('seeked')); }())");
      await state('stale');
      assert.equal(await active(), 'facts-close');
      assert.deepEqual(await fx('overflow()'), []);
      await shot(lang + '-stale');
      await c.sleep(750);
      await c.key(BACK);
      assert.deepEqual([await fx('panel()'), await calls()], [null, 'pause,play,pause,play,pause']);
      await c.evaluate("window.__video.time = 600.5; document.querySelector('#video').play()");

      // Another provider on the Mac, and back again: the memory is not used and
      // the permission is gone.
      const {binding, disclosure} = service;
      for (const change of [{binding: binding + '-2', disclosure: {...disclosure, id: binding + '-2', search: 'Other Search'}}, {binding, disclosure}]) {
        Object.assign(service, change);
        await c.key(UP);
        await select('p-facts');
        await state('consent');
        assert.ok((await fx('text()')).includes(change.disclosure.search));
        await c.key(BACK);
      }
      assert.equal(sent(), facts);

      // Turned off on the Mac: revoked.
      store.revoke('all');
      await c.evaluate('App.sceneFacts.saveConsent(App.sceneFacts.companion(), {research: true})');
      await c.key(UP);
      await select('p-facts');
      await state('unauthorized');
      assert.deepEqual(await c.evaluate('[App.sceneFacts.companion(), App.prefs.sceneFacts || null]'), [null, null]);
      assert.deepEqual(await fx('overflow()'), []);
      await shot(lang + '-unauthorized');
      await c.key(BACK);
    }
    assert.equal(c.externalCount(), 0, 'external requests');
    console.log('Scene facts fixture passed in English and Turkish. Screenshots: ' + out);
  } finally {
    pumping = false;
    await pump;
    await c.close();
    await server.close();
    fs.rmSync(home, {recursive: true, force: true});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
