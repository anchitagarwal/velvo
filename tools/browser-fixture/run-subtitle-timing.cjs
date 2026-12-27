#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Offline check of subtitle timing and layered Back in the player, in
// headless Chrome: the layout at 1920x1080 in English and Turkish, native
// focus and blur of the text field, dragging, unusable text, the order of
// TV keyboard and key events, hidden controls under the pointer, and automatic
// sync with its messages, speed conversion and Undo. Also held OK, FF and RW
// with native key repeats. The video clock is simulated and the network is blocked.
// Usage: node tools/browser-fixture/run-subtitle-timing.cjs [screenshot directory]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {launch} = require('./cdp.cjs');

const OK = 13, LEFT = 37, UP = 38, RIGHT = 39, DOWN = 40, BACK = 461, ESC = 27, FF = 417, RW = 412;
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'velvo-subtitle-timing'));
const helpers = `window.__fx = {
  key: function () { return App.focus.cur && App.focus.cur.getAttribute('data-key'); },
  node: function (key) { return document.querySelector('[data-key="' + key + '"]'); },
  box: function (selector) {
    var r = document.querySelector(selector).getBoundingClientRect();
    return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, width: r.width};
  },
  state: function () {
    var out = document.querySelector('.st-out'), input = document.querySelector('.st-input');
    return {route: App.router.top().name, panel: !!document.querySelector('.subtime'), key: __fx.key(),
      out: out && out.textContent, field: input && input.value, typing: !!input && document.activeElement === input,
      list: !!document.querySelector('.ppop:not(.hidden)'), controls: !document.querySelector('.posd.bottom.off') && !!document.querySelector('.posd.bottom'),
      caption: (document.querySelector('.vsub-overlay') || {}).textContent, calls: window.__video.calls.join()};
  },
  overflow: function () {
    return Array.prototype.filter.call(document.querySelectorAll('.subtime *'), function (n) {
      var r = n.getBoundingClientRect();
      return r.width && !(n.closest && n.closest('svg')) && (r.left < 60 || r.right > 1860 || r.bottom > 1080);
    }).map(function (n) { return n.className; });
  }
};`;

(async () => {
  fs.mkdirSync(out, {recursive: true});
  const c = await launch();
  const state = () => c.evaluate('__fx.state()');
  const box = selector => c.evaluate(`__fx.box(${JSON.stringify(selector)})`);
  const at = key => box(`[data-key="${key}"]`);
  const click = async key => { const r = await at(key); await c.click(r.x, r.y); };
  const type = text => c.evaluate(`(function () { var i = document.querySelector('.st-input'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', {bubbles: true})); }())`);
  const show = async () => { if (!(await state()).controls) await c.key(UP); };
  const open = async (lang, extra = '') => {
    await c.open('tools/browser-fixture/subtitle-timing.html');
    if (lang || extra) {
      const url = pathToFileURL(path.resolve('tools/browser-fixture/subtitle-timing.html')) + '?lang=' + (lang || 'en') + extra;
      await c.evaluate(`location.href = ${JSON.stringify(url)}`);
      await c.sleep(300);
    }
    await c.waitFor('window.__ready && document.querySelector(".vsub-overlay").textContent');
    await c.evaluate(helpers);
  };
  process.chdir(path.join(__dirname, '../..'));
  try {
    for (const lang of ['', 'tr']) {
      await open(lang);
      const rest = await box('.vsub-overlay');
      await show(); await click('p-sub');
      await c.evaluate('App.focus.set(__fx.node("sub-timing"))');
      await c.sleep(350);
      await c.screenshot(path.join(out, 'menu' + lang + '.png'));
      await c.key(OK); await c.sleep(350);
      const line = await box('.st-line'), panel = await box('.subtime'), lifted = await box('.vsub-overlay');
      assert.ok(lifted.bottom < panel.top + 40 && lifted.top > 0, 'captions sit above the panel');
      assert.ok((await box('.st-row')).top > lifted.bottom);
      assert.deepEqual(await c.evaluate('__fx.overflow()'), [], 'everything fits');
      for (const [i, mark] of (await c.evaluate(`Array.prototype.map.call(document.querySelectorAll('.st-mark'), function (m) { var r = m.getBoundingClientRect(); return (r.left + r.right) / 2; })`)).entries()) {
        assert.ok(Math.abs(mark - (line.left + line.width * i / 4)) < 1, 'mark ' + i);
      }
      // A press, a drag past the end and a release beside the bar.
      await c.click(line.left + line.width / 4, line.y);
      assert.match((await state()).out, /^5[.,]0 /);
      assert.match((await state()).caption, /second 195/);
      await c.screenshot(path.join(out, 'later' + lang + '.png'));
      const thumb = await box('.st-thumb');
      assert.ok(Math.abs(thumb.x - (line.left + line.width / 4)) < 2);
      await click('timing-field');
      assert.equal((await state()).typing, true);
      await type('12.55');
      await c.sleep(100);
      assert.match((await state()).caption, /second 195/);
      await c.screenshot(path.join(out, 'invalid' + lang + '.png'));
      assert.deepEqual(await c.evaluate('__fx.overflow()'), []);
      assert.ok(await c.evaluate(`document.querySelector('.st-hint').offsetHeight < 60`), 'the hint stays on one line');
      assert.ok((await box('.st-hint')).right < (await box('.st-actions')).left);
      // Keep refuses unusable text, by pointer with native blur and by remote.
      await click('timing-keep');
      let refused = await state();
      assert.deepEqual([refused.panel, refused.typing, refused.field, refused.key], [true, false, '12.55', 'timing-field']);
      await c.move(5, 5); await c.key(DOWN); await c.key(OK);
      refused = await state();
      assert.deepEqual([refused.panel, refused.field, refused.key], [true, '12.55', 'timing-field']);
      assert.match(refused.caption, /second 195/);
      // The note for text that loads after Keep fits beside the longest message.
      await c.evaluate(`window.__hint = document.querySelector('.st-hint').textContent; document.querySelector('.st-hint').textContent = App.t('Henüz yüklenmedi · Uygula ile yüklenir')`);
      assert.deepEqual(await c.evaluate('__fx.overflow()'), []);
      assert.ok((await box('.st-hint')).right < (await box('.st-actions')).left);
      await c.screenshot(path.join(out, 'not-loaded' + lang + '.png'));
      await c.evaluate(`document.querySelector('.st-hint').textContent = window.__hint`);
      const gaps = await c.evaluate(`(function () {
        var r = function (n) { return n.getBoundingClientRect(); }, text = function (n) { var g = document.createRange(); g.selectNodeContents(n); return g.getBoundingClientRect(); };
        var ends = document.querySelectorAll('.st-end span'), marks = document.querySelectorAll('.st-mark');
        return [text(marks[0]).left - r(ends[0]).right, r(ends[1]).left - text(marks[4]).right];
      }())`);
      assert.ok(Math.min(...gaps) >= 12, 'the end labels stand clear: ' + gaps);
      await c.key(BACK);
      let now = await state();
      assert.deepEqual([now.panel, now.typing, now.field.replace(',', '.'), now.key], [true, false, '5.0', 'timing-field']);
      await c.key(BACK);
      now = await state();
      assert.deepEqual([now.panel, now.list, now.key], [false, true, 'sub-timing']);
      assert.match(now.caption, /second 200/);
      assert.equal((await box('.vsub-overlay')).bottom, rest.bottom, 'captions return');
    }

    await open();
    await show(); await click('p-sub'); await click('sub-timing');
    // Remote only: field, typing with real keys, OK accepts, OK keeps.
    for (const [code, key] of [[UP, 'timing-field'], [RIGHT, 'timing-later'], [RIGHT, 'timing-earlier']]) {
      await c.key(code); assert.equal((await state()).key, key);
    }
    await c.key(OK); await c.key(LEFT); await c.key(LEFT); await c.key(OK);
    let now = await state();
    assert.equal(now.typing, true);
    await type('3');
    assert.equal((await state()).out, '3.0 s earlier');
    await c.key(OK);
    now = await state();
    assert.deepEqual([now.panel, now.typing, now.key, now.field], [true, false, 'timing-slider', '3.0']);
    await c.screenshot(path.join(out, 'earlier.png'));
    // The TV keyboard closes: core blurs the field natively, then Back arrives.
    await click('timing-field');
    await c.evaluate(`document.dispatchEvent(new CustomEvent('keyboardStateChange', {detail: {visibility: true}}))`);
    await type('9');
    await c.evaluate(`document.dispatchEvent(new CustomEvent('keyboardStateChange', {detail: {visibility: false}}))`);
    await c.key(BACK);
    now = await state();
    assert.deepEqual([now.panel, now.typing, now.out], [true, false, '3.0 s earlier']);
    // Each further press is a layer of its own, however fast.
    const keyboard = open => c.evaluate(`document.dispatchEvent(new CustomEvent('keyboardStateChange', {detail: {visibility: ${open}}}))`);
    await click('timing-field'); await keyboard(true); await type('12'); await keyboard(false);
    await c.key(BACK); now = await state(); assert.deepEqual([now.panel, now.out], [true, '3.0 s earlier']);
    await c.key(BACK); now = await state(); assert.deepEqual([now.panel, now.list, now.key], [false, true, 'sub-timing']);
    await click('sub-online'); await click('sub-online-input'); await keyboard(true);
    await c.key(BACK); await keyboard(false);
    assert.equal(await c.evaluate(`!!__fx.node('sub-online-input') && document.activeElement === document.body`), true);
    await c.key(BACK); now = await state(); assert.deepEqual([now.list, await c.evaluate(`!!__fx.node('sub-timing')`)], [true, true]);
    await click('sub-timing');
    await click('timing-slider'); assert.equal((await state()).out, 'In sync'); assert.equal((await state()).panel, true);
    // Out of the way: a pointer resting on a control takes the focus.
    await c.move(5, 5); await c.key(RIGHT); await c.key(OK);
    now = await state();
    assert.deepEqual([now.panel, now.list, now.controls, now.key], [false, false, true, 'p-sub']);
    // Off explains itself in the list.
    await click('p-sub'); await click('ps-1'); await click('p-sub');
    await c.evaluate('App.focus.set(__fx.node("sub-timing"))');
    await c.sleep(350);
    const note = await box('.opt-note'), list = await box('.ppop');
    assert.ok(note.bottom < list.bottom && note.right < list.right, 'the reason fits');
    await c.screenshot(path.join(out, 'off.png'));
    await c.key(BACK);
    // Hidden controls let the pointer through to the video.
    const sub = await at('p-sub');
    await c.move(5, 5); await c.key(BACK);
    assert.equal((await state()).controls, false);
    await c.move(sub.x, sub.y); await c.move(sub.x + 10, sub.y);
    now = await state();
    assert.deepEqual([now.controls, now.key, now.calls], [false, null, '']);
    await c.click(sub.x, sub.y);
    now = await state();
    assert.deepEqual([now.list, now.calls, now.controls], [false, 'pause', true]);
    await c.key(ESC);
    assert.deepEqual([(await state()).controls, (await state()).calls], [false, 'pause']);
    await c.key(ESC);
    assert.equal(await c.evaluate('App.router.top().name'), 'before');

    // Held keys, with real repeats and timers.
    const preview = () => c.evaluate(`(function () { var p = document.querySelector('.scrub-panel'); return p.classList.contains('hidden') ? null : p.querySelector('.destination').textContent.split('   ')[1]; }())`);
    for (const flagged of [true, false]) {
      await open(); await c.move(5, 5);
      if ((await state()).controls) await c.key(BACK);
      await c.hold(OK, 600, {flagged});
      now = await state();
      assert.deepEqual([now.controls, now.key, now.calls], [true, 'p-play', ''], 'opens the controls only');
      await c.hold(OK, 600, {flagged});
      assert.equal((await state()).calls, 'pause');
      await c.evaluate('window.__video.calls = []; App.focus.set(__fx.node("p-fwd"))');
      await c.hold(OK, 600, {flagged}); await c.sleep(400);
      assert.equal(await preview(), '+10s');
      assert.equal((await state()).calls, 'pause,seek');
      await c.hold(OK, 600, {flagged});
      assert.deepEqual([await preview(), (await state()).calls], [null, 'pause,seek,play'], 'confirmed once');
      for (const [code, label] of [[FF, '+5m'], [RW, '−5m']]) {
        await c.evaluate('window.__video.time = 3000');
        await c.hold(code, 8600, {flagged});
        assert.equal(await preview(), label);
        await c.key(BACK);
        assert.deepEqual([await preview(), await c.evaluate('window.__video.time'), (await state()).route], [null, 3000, 'player']);
      }
    }

    // Automatic sync against synthetic built-in tracks, with real timers.
    const hint = () => c.evaluate(`document.querySelector('.st-hint').textContent`);
    const fits = async label => {
      assert.deepEqual(await c.evaluate('__fx.overflow()'), [], label);
      const note = await c.evaluate(`(function () { var n = document.querySelector('.st-hint'); return [n.scrollHeight, n.clientHeight, n.scrollWidth, n.clientWidth]; }())`);
      assert.ok(note[0] <= note[1] && note[2] <= note[3], label + ' is not cut off: ' + note);
      assert.ok((await box('.st-hint')).right < (await box('.st-actions')).left, label);
      assert.ok((await box('.st-title')).right <= (await box('.st-box')).left, label);
      const row = await c.evaluate(`[document.querySelector('.st-title').scrollWidth, document.querySelector('.st-title').clientWidth, document.querySelector('.st-title').offsetHeight]`);
      assert.ok(row[0] <= row[1] && row[2] < 70, 'the title stays on one line: ' + row);
    };
    for (const lang of ['en', 'tr']) {
      const [before, preview, undone] = lang === 'tr' ? ['Otomatik eşitle', /^Önizleme hazır/, /geri alındı/] : ['Sync automatically', /^Preview ready/, /undone/];
      await open(lang, '&sync');
      await show(); await click('p-sub'); await click('sub-timing');
      assert.equal(await c.evaluate(`__fx.node('timing-auto').textContent`), before);
      await fits('panel');
      // The longest texts, all of them, beside the longest value.
      const count = await c.evaluate(`(function () { window.__notes = App.subtitleTiming.NOTES; return Object.keys(window.__notes).length; }())`);
      assert.ok(count >= 10);
      await c.evaluate(`window.__plain = document.querySelector('.st-hint').textContent; document.querySelector('.st-hint').classList.add('note')`);
      for (let i = 0; i < count; i++) {
        await c.evaluate(`document.querySelector('.st-hint').textContent = App.t(window.__notes[Object.keys(window.__notes)[${i}]]); document.querySelector('.st-out').textContent = App.subtitleTiming.describe(-1199)`);
        await fits('note ' + i + ' ' + lang);
        if (!i) await c.screenshot(path.join(out, 'sync-note-' + lang + '.png'));
      }
      await c.evaluate(`document.querySelector('.st-hint').classList.remove('note'); document.querySelector('.st-hint').textContent = window.__plain`);
      await click('timing-auto');
      for (let i = 0; i < 50 && !preview.test(await hint()); i++) await c.sleep(100);
      assert.match(await hint(), preview);
      let synced = await state();
      assert.match(synced.out, /^5[.,]0 s(?: earlier|n erken)$/);
      assert.equal(synced.key, 'timing-slider');
      await fits('preview');
      await c.screenshot(path.join(out, 'sync-preview-' + lang + '.png'));
      await c.sleep(750); await c.key(OK);
      synced = await state();
      assert.deepEqual([synced.panel, synced.calls], [false, '']);
      await show(); await click('p-sub'); await click('sub-timing');
      await fits('undo');
      await c.screenshot(path.join(out, 'sync-undo-' + lang + '.png'));
      await click('timing-auto');
      assert.match(await hint(), undone);
      assert.match((await state()).out, /^(?:In sync|Eşzamanlı)$/);
      await c.key(BACK);
    }
    // A speed conversion: named beside the shift, right early, midway and late.
    const speed = () => c.evaluate(`document.querySelector('.st-rate').textContent`);
    // The line on screen and when it is due, in the video.
    const inStep = async label => {
      for (const time of [205, 2800, 5500]) {
        await c.evaluate(`window.__video.time = ${time}`);
        let said = null;
        for (let i = 0; i < 20 && !said; i++) { await c.sleep(130); said = /second (\d+)/.exec((await state()).caption); if (!said) await c.evaluate('window.__video.time += 0.5'); }
        assert.ok(said, label + ': a line near ' + time);
        const start = said[1] * 24000 / 25025 - 0.2, now = await c.evaluate('window.__video.time');
        assert.ok(now >= start && now < start + 9, `${label}: ${said[1]} at ${now}`);
        // It appears at its converted time and not before.
        await c.evaluate(`window.__video.time = ${start - 0.05}`); await c.sleep(130);
        assert.doesNotMatch((await state()).caption, new RegExp('second ' + said[1] + '$'), label);
        await c.evaluate(`window.__video.time = ${start + 0.05}`); await c.sleep(130);
        assert.match((await state()).caption, new RegExp('second ' + said[1] + '$'), label);
      }
    };
    for (const lang of ['en', 'tr']) {
      const [name, value, preview, none] = lang === 'tr' ? ['Hız 23,976 → 25 fps', '0,2 sn erken', /^Hız düzeltmeli önizleme/, 'Eşzamanlı'] : ['Speed 23.976 → 25 fps', '0.2 s earlier', /^Preview ready with a speed/, 'In sync'];
      await open(lang, '&sync&speed');
      await show(); await click('p-sub'); await click('sub-timing'); await click('timing-auto');
      for (let i = 0; i < 50 && !preview.test(await hint()); i++) await c.sleep(100);
      assert.match(await hint(), preview);
      assert.deepEqual([await speed(), (await state()).out], [name, value]);
      await inStep('preview');
      await fits('speed preview');
      await c.screenshot(path.join(out, 'speed-preview-' + lang + '.png'));
      // The longest note and value beside the speed.
      await c.evaluate(`window.__note = document.querySelector('.st-hint').textContent; document.querySelector('.st-hint').textContent = App.t(window.App.subtitleTiming.NOTES.missing); document.querySelector('.st-out').textContent = App.subtitleTiming.offset(-1199, 1)`);
      await fits('speed, longest texts');
      const now = await box('.st-now'), act = await box('.st-actions'), rate = await box('.st-rate'), foot = await box('.st-foot');
      assert.ok(now.left >= act.right - 1 && rate.top >= foot.top - 4 && now.bottom <= foot.bottom + 4, JSON.stringify([now, act, rate, foot]));
      await c.evaluate(`document.querySelector('.st-hint').textContent = window.__note`);
      // Tuned by a tap, the speed stays. Back drops both.
      await c.move(5, 5); await c.evaluate(`App.focus.set(__fx.node('timing-slider'))`); await c.key(RIGHT);
      assert.equal(await speed(), name);
      await c.key(BACK); await click('sub-timing');
      assert.deepEqual([await speed(), (await state()).out], ['', none]);
      await click('timing-auto');
      for (let i = 0; i < 50 && !preview.test(await hint()); i++) await c.sleep(100);
      await c.sleep(750); await c.move(5, 5); await c.key(OK);
      assert.equal((await state()).panel, false);
      await c.sleep(350);
      const toast = await box('#toast');
      assert.ok(toast.left > 0 && toast.right < 1920);
      await c.screenshot(path.join(out, 'speed-kept-' + lang + '.png'));
      await inStep('kept');
      await show(); await click('p-sub');
      await c.evaluate('App.focus.set(__fx.node("sub-timing"))'); await c.sleep(350);
      const row = await at('sub-timing'), noteBox = await box('.opt-note'), sm = await box('[data-key="sub-timing"] .sm');
      assert.ok(noteBox.top >= row.top && noteBox.bottom <= row.bottom && sm.right <= row.right, 'the speed fits in the list');
      await c.screenshot(path.join(out, 'speed-menu-' + lang + '.png'));
      await click('sub-timing');
      assert.equal(await speed(), name);
      await click('timing-auto');
      assert.deepEqual([await speed(), (await state()).out, (await state()).calls], ['', none, '']);
      await c.key(BACK);
    }
    // No built-in subtitles, and labels without timing, are told apart.
    for (const [extra, text] of [['&sync&none', /no built-in subtitles/], ['&sync&labels', /timing cannot be read/]]) {
      await open('en', extra);
      await show(); await click('p-sub'); await click('sub-timing'); await click('timing-auto');
      await c.sleep(200);
      assert.match(await hint(), text);
      assert.equal((await state()).out, 'In sync');
    }
    assert.equal(c.externalCount(), 0);
    assert.equal(await c.evaluate('window.__fixtureBlocked.requests'), 0);
    console.log('Subtitle timing checks passed with no requests. Screenshots: ' + out);
  } finally {
    await c.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
