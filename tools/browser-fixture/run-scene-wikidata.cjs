#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline check of scene facts from Wikidata in headless Chrome, in English and
// Turkish at 1920x1080, from no notes at all: the permissions in the settings
// and the panel, two paused moments with different guesses, a wrong and a
// missing one, an episode, an answer that never comes, Back, STOP, pointer, and
// turning it off on the Mac. Everything goes through service/scene-facts.js and
// verified TLS to the real Mac service on 127.0.0.1. Wikidata is made up
// (tests/scene-wikidata-fixture.cjs), and a stand-in looks at the picture.
// Usage: node tools/browser-fixture/run-scene-wikidata.cjs [screenshot directory]
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {launch} = require('./cdp.cjs');
const {fakeRequest} = require('../../tests/scene-facts-fixture.cjs');
const {wikidata, film, SERIES} = require('../../tests/scene-wikidata-fixture.cjs');
const {NAME, ADDRESS, CA, LEAF, loopback} = require('../../tests/scene-facts-tls.cjs');
const root = '../../companion/scene-facts/';
const client = require('../../service/scene-facts.js').create(loopback());
const {createTransport} = require(root + 'transport.js');
const {createServer, createPairing} = require(root + 'server.js');
const {assemble} = require(root + 'cli.js');
const {programIn} = require(root + 'vision.js');
const config = require(root + 'config.js');

const OK = 13, UP = 38, DOWN = 40, BACK = 461, STOP = 413, DELAY = 60;
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'velvo-scene-wikidata'));
const helpers = `window.__fx = {
  key: function () { return App.focus.cur && App.focus.cur.getAttribute('data-key'); },
  active: function () { return document.activeElement.getAttribute('data-key'); },
  box: function (key) { var r = document.querySelector('[data-key="' + key + '"]').getBoundingClientRect(); return {x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2}; },
  panel: function () { var p = document.querySelector('.facts-panel'); return p && p.getAttribute('data-state'); },
  text: function () { return document.querySelector('.facts-panel').textContent; },
  cards: function () { return Array.prototype.map.call(document.querySelectorAll('.fp-card'), function (n) { return n.querySelector('.fp-value').textContent + ' ' + n.querySelector('.fp-match').textContent; }); },
  toggles: function () { return Array.prototype.filter.call(document.querySelectorAll('.facts-panel [role="checkbox"]'), function (n) { return n.getBoundingClientRect().height; }).map(function (n) { return n.getAttribute('data-key') + ' ' + n.getAttribute('aria-checked'); }); },
  switches: function () { return Array.prototype.map.call(document.querySelectorAll('.panel [role="switch"]'), function (n) { return n.getAttribute('data-key') + ' ' + n.getAttribute('aria-checked'); }); },
  seen: function () { var r = document.activeElement.getBoundingClientRect(), b = document.querySelector('.fp-body').getBoundingClientRect(); return r.top >= b.top - 1 && r.bottom <= b.bottom + 1; },
  cut: function () { return Array.prototype.filter.call(document.querySelectorAll('.panel .setrow'), function (n) { return n.querySelector('.lb').getBoundingClientRect().bottom > n.getBoundingClientRect().bottom; }).map(function (n) { return n.getAttribute('data-key'); }); },
  // Whether the words before the choices are in view, and not under them.
  told: function () { var t = document.querySelector('.facts-panel .fp-text').getBoundingClientRect(), b = document.querySelector('.fp-body').getBoundingClientRect(), n = document.querySelector('[data-key="facts-frame"]').getBoundingClientRect(); return t.top >= b.top - 1 && t.bottom <= b.bottom + 1 && t.bottom <= n.top + 1 && n.bottom <= b.bottom + 1; },
  apart: function () { var last = 0; return Array.prototype.every.call(document.querySelectorAll('.panel .setrow'), function (n) { var r = n.getBoundingClientRect(), ok = r.top >= last - 1; last = r.bottom; return ok; }); },
  overflow: function () {
    return Array.prototype.filter.call(document.querySelectorAll('.facts-panel *'), function (n) {
      var r = n.getBoundingClientRect();
      return r.width && !n.closest('svg') && (r.left < 1140 || r.right > 1920 || n.classList.contains('fp-btn') && r.bottom > 1080 || n.scrollWidth > n.clientWidth + 1 && n.clientWidth && getComputedStyle(n).display !== 'inline' ||
        n.classList.contains('fp-status') && n.scrollHeight > n.clientHeight);
    }).map(function (n) { return n.className + ':' + n.textContent.slice(0, 40); });
  }
};
// The fixture's video holds no picture, so one is drawn in its place. blank
// stands for a TV that leaves the canvas as it was.
(function () {
  var draw = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (from, x, y, w, h) {
    if (from.tagName !== 'VIDEO') return draw.apply(this, arguments);
    if (window.__blank) return;
    this.fillStyle = 'rgb(237,237,232)'; this.fillRect(x, y, w, h); this.fillStyle = '#234'; this.fillRect(x + 40, y + 60, w - 120, 40);
  };
}());`;

(async () => {
  fs.mkdirSync(out, {recursive: true});
  process.chdir(path.join(__dirname, '../..'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-wikidata-')), store = config.open(home), pairing = createPairing(), logs = [], guess = path.join(home, 'guess'), took = [];
  fs.writeFileSync(path.join(home, 'cert.pem'), LEAF.cert);
  fs.writeFileSync(path.join(home, 'key.pem'), LEAF.key, {mode: 0o600});
  store.init({host: '127.0.0.1', port: 8765, name: NAME, cert: path.join(home, 'cert.pem'), key: path.join(home, 'key.pem')});
  fs.mkdirSync(path.dirname(programIn(home)));
  fs.writeFileSync(programIn(home), `#!${process.execPath}\nconst fs = require('fs'); if (fs.readFileSync(0).length < 1000) process.exit(1); console.log('{"v":1,"clues":' + fs.readFileSync(${JSON.stringify(guess)}, 'utf8') + '}');\n`, {mode: 0o700});
  store.change(all => { all.local = {program: crypto.createHash('sha256').update(fs.readFileSync(programIn(home))).digest('hex')}; all.wikidata = {enabled: true}; });
  const see = (...clues) => fs.writeFileSync(guess, JSON.stringify(clues));
  const c = await launch(), asked = [], facts = () => asked.filter(one => one.action === 'facts'), messages = new Map();
  let pumping = true, server = null;
  const pump = (async () => {
    while (pumping) {
      const {sent, canceled} = await c.evaluate('window.__luna ? {sent: __luna.sent.splice(0), canceled: __luna.canceled.splice(0)} : {sent: [], canceled: []}').catch(() => ({sent: [], canceled: []}));
      sent.forEach(one => {
        asked.push(one.parameters);
        const message = {sender: 'io.github.ftanborn.velvo', isSubscription: true, uniqueToken: String(one.id), payload: one.parameters, respond: result => { c.evaluate(`__luna.answer(${one.id}, ${JSON.stringify(result)})`).catch(() => {}); }};
        messages.set(one.id, message);
        client.handle(message);
      });
      canceled.forEach(id => { if (messages.has(id)) client.cancel(messages.get(id)); });
      await c.sleep(20);
    }
  })();
  try {
    const fx = expression => c.evaluate('__fx.' + expression), state = name => c.waitFor(`__fx.panel() === '${name}'`);
    const select = async key => { await c.evaluate(`App.focus.set(document.querySelector('[data-key="${key}"]'))`); await c.key(OK); };
    const point = async key => { await c.evaluate(`App.focus.set(document.querySelector('[data-key="${key}"]'))`); await c.sleep(350); const at = await fx(`box("${key}")`); await c.click(at.x, at.y); await c.move(2, 2); };
    const shot = name => c.sleep(250).then(() => c.screenshot(path.join(out, name + '.png')));
    const video = () => c.evaluate('({calls: __video.calls.splice(0).join(), time: __video.time, paused: __video.paused})');
    await c.open('tools/browser-fixture/scene-facts.html');
    for (const lang of ['en', 'tr']) {
      const en = lang === 'en', maybe = en ? 'Possibly related' : 'Belki ilgili', whole = en ? 'The title in general' : 'Yapımın geneli';
      const NAMES = en ? {bridge: 'Verrin Bridge, Portugal', lighthouse: 'Barra Point Light, Portugal', town: 'Aveiro, Portugal'} : {bridge: 'Verrin Köprüsü, Portekiz', lighthouse: 'Barra Burnu Feneri, Portekiz', town: 'Aveiro, Portekiz'};
      let hang = false;
      const world = wikidata([film(), film({P31: SERIES, P577: undefined, P580: 2031, P345: 'tt9900002'}, 'Q990000109', 'Night Quay')]), net = fakeRequest(call => hang ? {hang: true} : {...world.answer(call), delay: DELAY});
      const {service, count} = assemble(store, createTransport(net.request));
      assert.equal(count, 0, 'there are no notes');
      server = createServer({host: '127.0.0.1', port: 0, name: NAME, tls: LEAF, store, service, pairing, log: text => logs.push(text)});
      const {port} = await server.listen(), before = facts().length;
      const load = async query => { await c.evaluate(`location.href = ${JSON.stringify(pathToFileURL(path.resolve('tools/browser-fixture/scene-facts.html')) + '?lang=' + lang + query)}`); await c.sleep(300); await c.waitFor('window.__loaded'); await c.evaluate(helpers); };
      const play = async () => { await c.evaluate('window.__play()'); await c.waitFor('window.__ready'); await c.key(UP); };
      // A press at a moment, and what it shows.
      const press = async (time, ...clues) => {
        see(...clues);
        if (time !== null) await c.evaluate(`window.__video.time = ${time}`);
        if (await fx('key()') === null || await fx('key()') !== 'p-facts') await c.key(UP);
        const from = Date.now();
        await select('p-facts');
        await state('none'); // no place here has a time, so none is a fact of the scene
        took.push(Date.now() - from);
        return behind();
      };
      // What the views behind the first one hold. Ends in the first one.
      const behind = async () => {
        const all = [], first = await fx('cards()');
        assert.deepEqual([first, await fx('overflow()')], [[], []]);
        for (const view of ['possible', 'title']) {
          if (!await c.evaluate(`!!document.querySelector('[data-key="facts-${view}"]')`)) continue;
          await c.sleep(750);
          await select('facts-' + view);
          await state(view);
          assert.deepEqual([await fx('active()'), await fx('overflow()')], ['facts-card-0', []]);
          all.push(...await fx('cards()'));
          await c.key(BACK);
          assert.deepEqual([await fx('panel()'), await fx('active()')], ['none', 'facts-' + view]);
        }
        return all;
      };
      await load('');

      // Settings: only the look-up at first, off. The rest comes with it, off too.
      await select('tab-facts');
      for (const [key, value] of [['facts-address', ADDRESS + ':' + port], ['facts-name', NAME], ['facts-ca', CA.base64], ['facts-code', pairing.start()]]) await c.evaluate(`document.querySelector('input[data-key="${key}"]').value = ${JSON.stringify(value)}`);
      await select('facts-pair');
      await c.waitFor('document.querySelector(\'[data-key="facts-research"]\')');
      assert.deepEqual([await fx('active()'), await fx('switches()')], ['facts-research', ['facts-research false']]);
      await point('facts-research');
      assert.deepEqual(await fx('switches()'), ['facts-research true', 'facts-frame false']);
      await select('facts-frame');
      assert.deepEqual([await fx('switches()'), await fx('cut()'), await fx('apart()')], [['facts-research true', 'facts-frame true', 'facts-keep false'], [], true]);
      const told = en ? /can tell Wikimedia which title of that name was picked/ : /hangisinin seçildiğini Wikimedia'ya belli edebilir/;
      assert.match(await c.evaluate('document.querySelector(\'[data-key="facts-research"]\').textContent'), told);
      await shot(lang + '-settings');
      await select('facts-research');
      assert.deepEqual(await fx('switches()'), ['facts-research false']);
      await c.evaluate('delete App.prefs.sceneFacts');

      // The panel names Wikidata and asks. Back leaves without a trace.
      await play();
      await select('p-facts');
      await state('consent');
      assert.deepEqual([await fx('active()'), await fx('toggles()'), await fx('overflow()'), await fx('told()')], ['facts-frame', ['facts-frame false'], [], true]);
      assert.match(await fx('text()'), told);
      assert.match(await fx('text()'), en ? /only the name to www\.wikidata\.org/ : /www\.wikidata\.org adresine bunlardan yalnızca yapımın adını/);
      await shot(lang + '-consent');
      await c.key(BACK);
      assert.equal(await fx('panel()'), null);
      assert.deepEqual([await video(), facts().length, net.calls.length], [{calls: 'pause,play', time: 600.5, paused: false}, before, 0]);

      // Permitted, and Wikidata does not answer: Back ends that at once.
      await select('p-facts');
      await state('consent');
      await c.sleep(750);
      await c.key(OK);
      await c.key(DOWN);
      await c.sleep(300);
      assert.deepEqual([await fx('toggles()'), await fx('active()'), await fx('seen()'), await fx('overflow()')], [['facts-frame true', 'facts-keep false'], 'facts-keep', true, []]);
      await shot(lang + '-consent-all');
      see('bridge');
      hang = true;
      await point('facts-allow');
      for (let i = 0; i < 100 && !net.calls.length; i++) await c.sleep(20);
      assert.equal(await fx('panel()'), 'loading');
      await c.key(BACK);
      for (let i = 0; i < 100 && !net.calls[0].destroyed; i++) await c.sleep(20);
      assert.deepEqual([net.calls.length, net.calls[0].destroyed, await fx('panel()'), (await video()).calls], [1, true, null, 'pause,play']);
      hang = false;

      // Two moments, from no notes: another place comes first each time.
      assert.deepEqual(await press(700.5, 'bridge'), [`${NAMES.bridge} ${maybe}`, `${NAMES.town} ${whole}`, `${NAMES.lighthouse} ${whole}`]);
      const sent = facts().at(-1).body;
      assert.deepEqual(sent.consent, {disclosure: service.disclosure.id, research: true, frame: true, dialogue: false, wikidata: true});
      assert.match(sent.frame, /^data:image\/jpeg;base64,/);
      assert.equal(sent.dialogue, undefined);
      await shot(lang + '-scene');
      await c.sleep(750);
      await select('facts-possible');
      assert.match(await fx('text()'), en ? /not of any scene\. It only matches what the Mac guessed.*may be wrong/ : /hangi sahne olduğunu belirtmez\. Yalnızca Mac'in görüntü tahminiyle.*yanlış olabilir/);
      assert.doesNotMatch(await fx('text()'), /This scene|Bu sahne/);
      await shot(lang + '-bridge');
      await c.key(BACK);
      await c.sleep(750);
      await select('facts-title');
      for (const key of ['facts-card-1', 'facts-more']) { await c.key(DOWN); await c.sleep(300); assert.deepEqual([await fx('active()'), await fx('seen()')], [key, true]); }
      await shot(lang + '-more');
      await c.key(BACK);
      await c.key(BACK);
      const calls = net.calls.length;
      assert.deepEqual(await press(5000.5, 'lighthouse'), [`${NAMES.lighthouse} ${maybe}`, `${NAMES.town} ${whole}`, `${NAMES.bridge} ${whole}`]);
      await shot(lang + '-lighthouse');
      await c.key(BACK);
      // A guess that fits nothing, none at all, and no picture: no connection.
      const plain = [`${NAMES.town} ${whole}`, `${NAMES.bridge} ${whole}`, `${NAMES.lighthouse} ${whole}`];
      assert.deepEqual(await press(5100.5, 'castle'), plain);
      await c.key(BACK);
      assert.deepEqual(await press(5200.5), plain);
      await c.key(BACK);
      await c.evaluate('window.__blank = true');
      assert.deepEqual(await press(5300.5, 'bridge'), plain);
      assert.match(await fx('text()'), en ? /couldn't be read, so the search went on without it/ : /Görüntü okunamadı, onsuz arandı/);
      assert.equal(facts().at(-1).body.frame, undefined);
      await shot(lang + '-no-picture');
      await c.key(BACK);
      await c.evaluate('window.__blank = false');
      assert.equal(net.calls.length, calls, 'one title is looked up once');
      const {calls: played, time} = await video();
      assert.deepEqual([played, time], ['pause,play,pause,play,pause,play,pause,play,pause,play', 5300.5], 'no seek, and it goes on each time');

      // Turned off on the Mac: neither memory nor the running service answers.
      assert.deepEqual(await press(5000.5, 'lighthouse').then(cards => cards.length), 3);
      await c.key(BACK);
      store.change(all => { all.wikidata.enabled = false; });
      await select('p-facts');
      await state('changed');
      assert.doesNotMatch(await fx('text()'), /Barra/);
      await shot(lang + '-off');
      store.change(all => { all.wikidata.enabled = true; });
      // STOP leaves the player from here.
      await c.key(STOP);
      await c.sleep(300);
      assert.equal(await c.evaluate("App.router.top().name === 'player'"), false);
      await server.close();

      // An episode: what is said is about the series.
      const again = assemble(store, createTransport(net.request));
      server = createServer({host: '127.0.0.1', port, name: NAME, tls: LEAF, store, service: again.service, pairing, log: text => logs.push(text)});
      await server.listen();
      await load('&series');
      await select('tab-facts');
      await c.waitFor('document.querySelector(\'[data-key="facts-unpair"], [data-key="facts-pair"]\')');
      if (await c.evaluate('!!document.querySelector(\'[data-key="facts-pair"]\')')) {
        for (const [key, value] of [['facts-address', ADDRESS + ':' + port], ['facts-name', NAME], ['facts-ca', CA.base64], ['facts-code', pairing.start()]]) await c.evaluate(`document.querySelector('input[data-key="${key}"]').value = ${JSON.stringify(value)}`);
        await select('facts-pair');
        await c.waitFor('document.querySelector(\'[data-key="facts-research"]\')');
      }
      await play();
      see('bridge');
      await select('p-facts');
      await state('consent');
      await c.sleep(750);
      await c.key(OK);
      await point('facts-allow');
      await state('none');
      assert.deepEqual(await behind(), [`${NAMES.bridge} ${maybe}`, ...[NAMES.town, NAMES.lighthouse].map(name => name + (en ? ' The series in general' : ' Dizinin geneli'))]);
      await c.sleep(750);
      await select('facts-title');
      assert.match(await fx('text()'), en ? /^Series and episode facts.*which episode or scene/ : /^Dizi ve bölüm bilgileri.*Hangi bölüm ya da sahne/);
      assert.deepEqual(await fx('overflow()'), []);
      await shot(lang + '-episode');
      await c.key(BACK);
      await c.key(BACK);
      assert.ok(net.calls.every(call => !/2031|season|episode|bridge|lighthouse|600|5000/i.test(call.path)));
      await server.close();
      server = null;
      store.revoke('all');
    }
    assert.equal(c.externalCount(), 0, 'external requests');
    assert.doesNotMatch(logs.join(), /Harbor|Quay|bridge|Verrin|Q\d/i);
    took.sort((a, b) => a - b);
    console.log(`Facts from Wikidata passed in English and Turkish. A press took ${took[took.length >> 1]} ms in the middle and ${took[took.length - 1]} ms at most (${took.length} presses, ${DELAY} ms per made-up call). Screenshots: ${out}`);
  } finally {
    pumping = false;
    await pump;
    await c.close();
    if (server) await server.close();
    fs.rmSync(home, {recursive: true, force: true});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
