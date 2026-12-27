#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline check of picking an English subtitle, in headless Chrome with the
// real matcher and real timers: the pick after playback starts, the notes and
// rows in the Subtitles list at 1920x1080 in English and Turkish, the
// suggested timing, Check more by remote and pointer, and the offer after Off.
// Search results and files are synthetic and the network is blocked.
// Usage: node tools/browser-fixture/run-subtitle-picker.cjs [screenshot directory]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {launch} = require('./cdp.cjs');

const OK = 13, UP = 38, BACK = 461;
const page = 'tools/browser-fixture/subtitle-picker.html';
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'velvo-subtitle-picker'));
const helpers = `window.__fx = {
  node: function (key) { return document.querySelector('[data-key="' + key + '"]'); },
  box: function (n) { var r = n.getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, height: r.height}; },
  state: function () {
    var text = function (key) { var n = __fx.node(key); return n && n.textContent; }, note = document.querySelector('.pick-note'), size = document.querySelector('.st-out');
    return {key: App.focus.cur && App.focus.cur.getAttribute('data-key'), list: !!document.querySelector('.ppop:not(.hidden)'), controls: !document.querySelector('.posd.bottom.off'),
      note: note && note.textContent, use: text('sub-check-use'), fix: text('sub-check-timing'), more: text('sub-check'), panel: !!document.querySelector('.subtime'), out: size && size.textContent,
      caption: document.querySelector('.vsub-overlay').textContent, log: window.__service.log.filter(function (x) { return x !== 'file'; }).join(), most: window.__service.most, calls: window.__video.calls.join()};
  },
  // Everything in the open list that is cut off, off screen or overlaps the row below it.
  misplaced: function () {
    var rows = Array.prototype.filter.call(document.querySelectorAll('.ppop .opt, .ppop .ph2'), function (n) { return n.offsetHeight; });
    return rows.filter(function (n, i) {
      var r = n.getBoundingClientRect(), next = rows[i + 1] && rows[i + 1].getBoundingClientRect(), small = n.querySelector('.sm');
      var words = document.createRange(); words.selectNodeContents(n);
      if (small) words.setEndBefore(small);
      return r.left < 0 || r.right > 1920 || n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth || (next && next.top < r.bottom - 1) ||
        (small && words.getBoundingClientRect().right > small.getBoundingClientRect().left - 8);
    }).map(function (n) { return n.textContent; });
  }
};`;

(async () => {
  process.chdir(path.join(__dirname, '../..'));
  fs.mkdirSync(out, {recursive: true});
  const c = await launch();
  const state = () => c.evaluate('__fx.state()');
  const click = async key => {
    await c.evaluate(`App.focus.set(__fx.node(${JSON.stringify(key)}))`); // scrolls it into view
    await c.sleep(350);
    const r = await c.evaluate(`__fx.box(__fx.node(${JSON.stringify(key)}))`);
    assert.ok(r.top >= 0 && r.bottom <= 1080, key + ' can be reached');
    await c.click(r.x, r.y);
  };
  const forward = from => c.evaluate(`window.__forward(${from})`);
  const settled = () => c.waitFor(`!/(?:Checking|denetleniyor|Waiting|bekleniyor)/.test(__fx.state().note || '') && window.__service.open === 0`, 60000);
  const list = async () => { if ((await state()).list) return; if (!(await state()).controls) await c.key(UP); await click('p-sub'); await c.sleep(300); };
  const open = async (lang, extra = '') => {
    await c.open(page);
    await c.evaluate(`location.href = ${JSON.stringify(pathToFileURL(path.resolve(page)) + '?lang=' + lang + extra)}`);
    await c.sleep(300);
    await c.waitFor('window.__ready');
    await c.evaluate(helpers);
  };
  const shot = async name => { assert.deepEqual(await c.evaluate('__fx.misplaced()'), [], name); await c.screenshot(path.join(out, name + '.png')); };
  // Downloaded one after another, compared, and then quiet.
  const downloads = async count => {
    await c.waitFor(`window.__service.log.filter(function (x) { return x === 'file'; }).length === ${count}`, 60000);
    for (let last = '', same = 0; same < 8;) { await c.sleep(150); const now = JSON.stringify(await state()); same = now === last ? same + 1 : 0; last = now; }
  };
  try {
    for (const lang of ['en', 'tr']) {
      const say = (en, tr) => lang === 'tr' ? tr : en;
      await open(lang);
      await c.sleep(300);
      assert.equal((await state()).log, '', 'nothing before playback moves');
      await forward(200); await downloads(3);
      let now = await state();
      assert.deepEqual([now.log, now.most, now.calls], ['search,download 1,download 2,download 3', 1, '']);
      await list();
      now = await state();
      assert.match(now.note, say(/needs a timing change/, /ayarlanmalı/));
      assert.match(now.fix, say(/5\.0 s earlier/, /5,0 sn erken/));
      await c.evaluate(`App.focus.set(__fx.node('sub-check-timing'))`); await c.sleep(350);
      await shot('suggested-' + lang);
      // Remote: the suggestion opens as a preview. Back drops it.
      await c.key(OK); await c.sleep(400);
      now = await state();
      assert.ok(now.panel); assert.match(now.out, /^5[.,]0/); assert.equal(now.log.split(',').length, 4);
      await c.screenshot(path.join(out, 'preview-' + lang + '.png'));
      await c.key(BACK); await c.sleep(400);
      assert.equal((await state()).panel, false);
      await list();
      // Remote: up to Check more, which works in the open list.
      for (let i = 0; i < 12 && (await state()).key !== 'sub-check'; i++) await c.key(UP);
      assert.equal((await state()).key, 'sub-check');
      assert.match((await state()).more, say(/Up to 7 downloads/, /En çok 7 indirme/));
      await shot('more-' + lang);
      await c.evaluate('window.__latency = 700');
      await c.key(OK);
      now = await state();
      assert.deepEqual([now.key, now.log.split(',').length], ['sub-check', 4]);
      assert.match(now.more, say(/Stop checking/, /Denetimi durdur/));
      await forward(300); await c.sleep(1000);
      assert.match((await state()).note, /\(1\/2\)/);
      await shot('checking-' + lang);
      await c.evaluate('window.__latency = 40');
      await settled(); await downloads(5);
      now = await state();
      assert.match(now.note, say(/^Timing matches the built-in/, /^Zamanlaması gömülü/));
      assert.deepEqual([now.fix, now.most, now.calls], [null, 1, '']);
      await c.evaluate('window.__forward(1000)'); await c.waitFor(`(function () { for (var t = 1000; t < 1040; t += 0.25) { window.__video.time = t; if (/Aligned file/.test(document.querySelector('.vsub-overlay').textContent)) return true; } return false; }())`).catch(() => {});
      await shot('matched-' + lang);

      // None fits, Off by hand, and a further one is only offered.
      await open(lang, '&bad');
      await forward(200); await downloads(3);
      await list();
      assert.match((await state()).note, say(/None of the subtitles checked/, /hiçbiri bu videoya/));
      await shot('none-' + lang);
      await click('ps-1'); await list(); await click('sub-check');
      await forward(300); await downloads(4);
      now = await state();
      assert.match(now.use, say(/Use the better match/, /Daha iyi eşleşeni kullan/));
      assert.equal(now.caption, '');
      await shot('offer-' + lang);
      await click('sub-check-use'); await c.sleep(300);
      await list();
      now = await state();
      assert.equal(now.use, null);
      assert.match(now.note, say(/^Timing matches/, /^Zamanlaması gömülü/));

      // Nothing to compare with: one file, and no claim about its timing.
      await open(lang, '&none');
      await forward(200); await downloads(1);
      await list();
      now = await state();
      assert.match(now.note, say(/not checked/, /denetlenemedi/));
      assert.deepEqual([now.more, now.fix, now.log], [null, null, 'search,download 1']);
      await shot('unchecked-' + lang);

      // Every text of the list fits.
      const source = fs.readFileSync('app/js/i18n.js', 'utf8'), from = source.indexOf('// İngilizce altyazı seçimi');
      const texts = [...source.slice(from, source.indexOf("'CANLI'", from)).matchAll(/^ {6}(?:'((?:[^'\\]|\\.)*)'|"([^"]*)"):/gm)].map(m => m[1] || m[2]);
      assert.ok(texts.length > 20);
      for (const text of texts) {
        await c.evaluate(`document.querySelector('.pick-note').textContent = App.t(${JSON.stringify(text)})`);
        assert.deepEqual(await c.evaluate('__fx.misplaced()'), [], text);
      }
    }
    assert.equal(c.externalCount(), 0);
    assert.equal(await c.evaluate('window.__fixtureBlocked.requests'), 0);
    console.log('Subtitle picker checks passed with no requests. Screenshots: ' + out);
  } finally {
    await c.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
