#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline check of the local picture clues in headless Chrome, in English and
// Turkish at 1920x1080: the permissions in the panel and the settings, by keys
// and by pointer, one press with a picture drawn on the video, its guess, the
// tentative note, and the picture held for the owner of the Mac. Everything goes
// through service/scene-facts.js and verified TLS to the real Mac service on
// 127.0.0.1. What looks at the picture is a stand-in, or with --vision the real
// program, built for this run (a Mac with Apple's command line tools).
// Usage: node tools/browser-fixture/run-scene-local.cjs [--vision] [screenshot directory]
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {launch} = require('./cdp.cjs');
const {NAME, ADDRESS, CA, LEAF, loopback} = require('../../tests/scene-facts-tls.cjs');
const root = '../../companion/scene-facts/';
const client = require('../../service/scene-facts.js').create(loopback());
const {createServer, createPairing} = require(root + 'server.js');
const {assemble} = require(root + 'cli.js');
const {build, programIn, createVision} = require(root + 'vision.js');
const config = require(root + 'config.js');

const OK = 13, UP = 38, DOWN = 40, BACK = 461, real = process.argv.includes('--vision');
const out = path.resolve(process.argv.slice(2).filter(arg => arg !== '--vision')[0] || path.join(os.tmpdir(), 'velvo-scene-local'));
const source = {title: 'Harbor location notes', url: 'https://example.org/notes'};
const NOTE = {work: {kind: 'movie', title: 'Glass Harbor', year: 2031, duration: 7200}, facts: [
  {template: 'note', kind: 'prop', clue: 'aircraft', source, values: {text: 'The airplane in this film was a retired mail carrier that the crew repainted twice.', textTr: 'Bu filmdeki uçak, ekibin iki kez yeniden boyadığı emekli bir posta uçağıydı.'}},
  {template: 'note', kind: 'prop', clue: 'aircraft', from: 5000, to: 5100, source, values: {text: 'SPOILER from a later scene.', textTr: 'SPOILER from a later scene.'}}]};
const helpers = `window.__fx = {
  key: function () { return App.focus.cur && App.focus.cur.getAttribute('data-key'); },
  active: function () { return document.activeElement.getAttribute('data-key'); },
  box: function (key) { var r = document.querySelector('[data-key="' + key + '"]').getBoundingClientRect(); return {x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2}; },
  panel: function () { var p = document.querySelector('.facts-panel'); return p && p.getAttribute('data-state'); },
  text: function () { return document.querySelector('.facts-panel').textContent; },
  toggles: function () { return Array.prototype.filter.call(document.querySelectorAll('.facts-panel [role="checkbox"]'), function (n) { return n.getBoundingClientRect().height; }).map(function (n) { return n.getAttribute('data-key') + ' ' + n.getAttribute('aria-checked'); }); },
  switches: function () { return Array.prototype.map.call(document.querySelectorAll('.panel [role="switch"]'), function (n) { return n.getAttribute('data-key') + ' ' + n.getAttribute('aria-checked'); }); },
  seen: function () { var r = document.activeElement.getBoundingClientRect(), b = document.querySelector('.fp-body').getBoundingClientRect(); return r.top >= b.top - 1 && r.bottom <= b.bottom + 1; },
  cut: function () { return Array.prototype.filter.call(document.querySelectorAll('.panel .setrow'), function (n) { return n.querySelector('.lb').getBoundingClientRect().bottom > n.getBoundingClientRect().bottom; }).map(function (n) { return n.getAttribute('data-key'); }); },
  overflow: function () {
    return Array.prototype.filter.call(document.querySelectorAll('.facts-panel *'), function (n) {
      var r = n.getBoundingClientRect();
      return r.width && !n.closest('svg') && (r.left < 1140 || r.right > 1920 || n.classList.contains('fp-btn') && r.bottom > 1080 || n.scrollWidth > n.clientWidth + 1 && n.clientWidth && getComputedStyle(n).display !== 'inline' ||
        n.classList.contains('fp-status') && n.scrollHeight > n.clientHeight);
    }).map(function (n) { return n.className + ':' + n.textContent.slice(0, 40); });
  }
};
// The fixture's video holds no picture, so one is drawn in its place.
(function () {
  var draw = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (from, x, y, w, h) {
    if (from.tagName !== 'VIDEO') return draw.apply(this, arguments);
    this.fillStyle = 'rgb(237,237,232)'; this.fillRect(x, y, w, h); this.fillStyle = '#000';
    this.font = '140px "Apple Color Emoji", sans-serif'; this.textAlign = 'center'; this.textBaseline = 'middle'; this.fillText('\\u2708\\ufe0f', w / 2, h / 2);
  };
}());`;

(async () => {
  fs.mkdirSync(out, {recursive: true});
  process.chdir(path.join(__dirname, '../..'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-local-')), store = config.open(home), pairing = createPairing(), screen = [], logs = [];
  fs.writeFileSync(path.join(home, 'cert.pem'), LEAF.cert);
  fs.writeFileSync(path.join(home, 'key.pem'), LEAF.key, {mode: 0o600});
  store.init({host: '127.0.0.1', port: 8765, name: NAME, cert: path.join(home, 'cert.pem'), key: path.join(home, 'key.pem')});
  fs.writeFileSync(path.join(store.notes, 'glass.json'), JSON.stringify(NOTE));
  let program;
  if (real) program = await build(home); else {
    fs.mkdirSync(path.dirname(programIn(home)), {recursive: true});
    fs.writeFileSync(programIn(home), `#!${process.execPath}\nconst size = require('fs').readFileSync(0).length; if (size < 1000) process.exit(1); console.log('{"v":1,"clues":["aircraft"]}');\n`, {mode: 0o700});
    program = crypto.createHash('sha256').update(fs.readFileSync(programIn(home))).digest('hex');
  }
  store.change(all => { all.local = {enabled: true, preview: true, program}; });
  const {service, still} = assemble(store, null, text => screen.push(text), () => [200, 60]);
  const server = createServer({host: '127.0.0.1', port: 0, name: NAME, tls: LEAF, store, service, pairing, log: text => logs.push(text)}), {port} = await server.listen();
  const c = await launch(), asked = [], facts = () => asked.filter(one => one.action === 'facts'), messages = new Map();
  let pumping = true;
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
      await c.sleep(30);
    }
  })();
  try {
    const fx = expression => c.evaluate('__fx.' + expression), state = name => c.waitFor(`__fx.panel() === '${name}'`);
    const select = async key => { await c.evaluate(`App.focus.set(document.querySelector('[data-key="${key}"]'))`); await c.key(OK); };
    const point = async key => { await c.evaluate(`App.focus.set(document.querySelector('[data-key="${key}"]'))`); await c.sleep(350); const at = await fx(`box("${key}")`); await c.click(at.x, at.y); await c.move(2, 2); }; // away again, or a row that scrolls under it takes the focus
    const shot = name => c.sleep(250).then(() => c.screenshot(path.join(out, name + '.png')));
    await c.open('tools/browser-fixture/scene-facts.html');
    await c.waitFor('window.__loaded');
    if (real) {
      // Both ways in which Velvo makes a JPEG: from the canvas (toDataURL, 0.6)
      // and from kept video (toBlob, 0.8). The program takes each of them whole,
      // and none that was cut in half and given an end.
      const vision = createVision({file: programIn(home), sha: program}), made = await c.evaluate(`(async function () {
        var out = [], sizes = [[320, 180], [320, 134], [240, 180], [101, 180], [319, 177]];
        for (var i = 0; i < 20; i++) {
          var s = document.createElement('canvas'), x = s.getContext('2d'), size = sizes[i % 5], kind = Math.floor(i / 5), seed = i + 1;
          s.width = size[0]; s.height = size[1];
          for (var a = 0; a < size[0]; a += 4) for (var b = 0; b < size[1]; b += 4) {
            seed = seed * 16807 % 2147483647;
            x.fillStyle = kind === 0 ? 'hsl(' + (a + b) + ',60%,' + (20 + a / 8) + '%)' : kind === 1 ? 'hsl(' + seed % 360 + ',80%,' + seed % 100 + '%)' : kind === 2 ? 'rgb(' + [a % 256, a % 256, a % 256] + ')' : a < b ? '#111' : '#eee';
            x.fillRect(a, b, 4, 4);
          }
          var blob = await new Promise(function (done) { s.toBlob(done, 'image/jpeg', 0.8); }), bytes = new Uint8Array(await blob.arrayBuffer()), text = '';
          bytes.forEach(function (one) { text += String.fromCharCode(one); });
          out.push(s.toDataURL('image/jpeg', 0.6).split(',')[1], btoa(text));
        }
        return out;
      }())`);
      for (const [i, frame] of made.entries()) {
        const bytes = Buffer.from(frame, 'base64');
        if (bytes.length > 72 * 1024) continue; // Velvo would not send it
        await vision.look({frame});
        await vision.still({frame});
        const half = Buffer.concat([bytes.subarray(0, bytes.length >> 1), Buffer.from([0xff, 0xd9])]).toString('base64');
        for (const task of ['look', 'still']) await assert.rejects(vision[task]({frame: half}), {code: 'failed'}, i + ' ' + task);
      }
      console.log('Whole pictures from Chrome taken, and halves refused: ' + made.filter(frame => frame.length * 3 / 4 <= 72 * 1024).length);
    }
    for (const lang of ['en', 'tr']) {
      const en = lang === 'en';
      await c.evaluate(`location.href = ${JSON.stringify(pathToFileURL(path.resolve('tools/browser-fixture/scene-facts.html')) + '?lang=' + lang)}`);
      await c.sleep(300);
      await c.waitFor('window.__loaded');
      await c.evaluate(helpers);
      await select('tab-facts');
      for (const [key, value] of [['facts-address', ADDRESS + ':' + port], ['facts-name', NAME], ['facts-ca', CA.base64], ['facts-code', pairing.start()]]) await c.evaluate(`document.querySelector('input[data-key="${key}"]').value = ${JSON.stringify(value)}`);
      await select('facts-pair');
      await c.waitFor('document.querySelector(\'[data-key="facts-frame"]\')');

      // Settings: all off, and the two that need the picture come with it.
      assert.deepEqual([await fx('active()'), await fx('switches()')], ['facts-frame', ['facts-frame false']]);
      await point('facts-frame');
      assert.deepEqual(await fx('switches()'), ['facts-frame true', 'facts-keep false', 'facts-preview false']);
      assert.deepEqual(await fx('cut()'), [], 'a hint runs out of its row');
      await shot(lang + '-settings');
      await select('facts-preview');
      assert.deepEqual([await fx('active()'), await fx('switches()')], ['facts-preview', ['facts-frame true', 'facts-keep false', 'facts-preview true']]);
      await select('facts-frame');
      assert.deepEqual(await fx('switches()'), ['facts-frame false']);
      assert.ok(await c.evaluate(`document.querySelector('.panel').textContent.indexOf(${JSON.stringify(en ? 'Nothing is searched on the web' : 'Web\'de arama yapılmaz')}) >= 0`));
      await c.evaluate('delete App.prefs.sceneFacts');

      // The panel asks, and nothing is sent before.
      const before = facts().length;
      await c.evaluate('window.__play()');
      await c.waitFor('window.__ready');
      await c.key(UP);
      await select('p-facts');
      await state('consent');
      assert.deepEqual([await fx('active()'), await fx('toggles()'), await fx('overflow()')], ['facts-frame', ['facts-frame false'], []]);
      await shot(lang + '-consent');
      await c.sleep(750);
      await c.key(OK);
      assert.deepEqual(await fx('toggles()'), ['facts-frame true', 'facts-keep false', 'facts-preview false']);
      for (const key of ['facts-keep', 'facts-preview']) {
        await c.key(DOWN);
        await c.sleep(300);
        assert.deepEqual([await fx('key()'), await fx('active()'), await fx('seen()'), await fx('overflow()')], [key, key, true, []]);
      }
      await shot(lang + '-consent-all');
      await c.key(DOWN);
      assert.match(await fx('key()'), /facts-(?:allow|local)/);
      assert.equal(facts().length, before);

      // One press: the picture goes to the Mac, and a guess and a note come back.
      await point('facts-allow');
      await state('none');
      const sent = facts().at(-1);
      assert.deepEqual([facts().length, sent.body.consent], [before + 1, {disclosure: service.disclosure.id, research: null, frame: true, dialogue: false, local: true}]);
      assert.match(sent.body.frame, /^data:image\/jpeg;base64,/);
      assert.equal(sent.body.dialogue, undefined);
      let text = await fx('text()');
      assert.match(text, en ? /No scene facts for this moment\./ : /Bu an için sahne bilgisi yok\./);
      assert.doesNotMatch(text, /mail carrier|posta uçağı/, 'a guess makes nothing a fact of the scene');
      assert.deepEqual([await fx('active()'), await fx('overflow()')], ['facts-possible', []]);
      assert.match(text, /Apple Vision/);
      assert.match(text, en ? /Your Mac's guess from the picture, not a fact: Aircraft/ : /Mac'in görüntüden tahmini, bilgi değil: Uçak/);
      await shot(lang + '-scene');
      await c.sleep(750);
      await c.key(OK);
      await state('possible');
      text = await fx('text()');
      assert.match(text, en ? /^Possible matches10:001 · Not confirmed for this moment\./ : /^Olası eşleşmeler10:001 · Bu ana ait olduğu doğrulanmadı\./);
      assert.match(text, en ? /Possibly related.*retired mail carrier/ : /Belki ilgili.*emekli bir posta uçağıydı/);
      assert.doesNotMatch(text, /SPOILER/);
      assert.deepEqual([await fx('active()'), await fx('overflow()')], ['facts-card-0', []]);
      await shot(lang + '-results');
      assert.doesNotMatch(screen.join(''), /A picture is waiting/);
      await c.key(BACK);
      assert.deepEqual([await fx('panel()'), await fx('active()')], ['none', 'facts-possible']);
      await c.key(BACK);
      assert.equal(await fx('panel()'), null);
      // The next press does not ask, and this moment comes from memory.
      await select('p-facts');
      await state('none');
      assert.equal(facts().length, before + 1);
      // Now with the picture shown on the Mac.
      await c.sleep(750); // an OK sooner than that does not count
      await select('facts-consent');
      await state('consent');
      await c.sleep(750);
      await point('facts-preview');
      await select('facts-allow');
      await state('none');
      assert.equal(facts().at(-1).body.consent.preview, true);
      assert.match(screen.splice(0).join(''), /A picture is waiting for five minutes/);
      if (real) {
        await still.line('view');
        assert.match(screen.join(''), /\u2580[\s\S]*Type \d{4} to write/);
        await still.line(/Type (\d{4})/.exec(screen.join(''))[1]);
        assert.ok(still.file.startsWith(home + path.sep), 'only in the settings folder of this run');
        assert.equal(fs.readFileSync(still.file).readUInt16BE(0), 0xffd8);
      }
      await still.line('discard');
      assert.deepEqual([still.file, fs.readdirSync(home).filter(name => /^still/.test(name))], [null, []]);
      screen.length = 0;
      await c.key(BACK);
      store.revoke('all');
    }
    assert.equal(c.externalCount(), 0, 'external requests');
    assert.doesNotMatch(logs.join(), /aircraft|Harbor/i);
    console.log(`Local picture clues passed in English and Turkish with ${real ? 'the real program' : 'a stand-in for the program'}. Screenshots: ${out}`);
  } finally {
    pumping = false;
    await pump;
    still.stop();
    await c.close();
    await server.close();
    fs.rmSync(home, {recursive: true, force: true});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
