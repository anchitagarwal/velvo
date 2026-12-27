/* SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * The subtitle timing panel of the player. Offsets are whole tenths of a
 * second, added to the cue lookup time: positive shows captions earlier
 * (right, ahead of the movie), negative later (left, behind it). Automatic
 * sync can add a speed conversion, a rate of A.subtitleSync.rates. A timing
 * is both, {tenths, rate}, with rate 1 for no conversion. The panel only
 * previews a timing. The player applies, keeps or discards it.
 */
(function (A) {
  'use strict';

  var LIMIT = 1200, CENTER = 50; // tenths of a second
  var HOLD_GAP = 750, HOLD_THROTTLE = 125;

  function clamp(tenths) { return Math.max(-LIMIT, Math.min(LIMIT, Math.round(tenths))) || 0; }

  // The slider position in percent. The middle half covers ±5 s:
  // 0, 25, 50, 75 and 100% are −120, −5, 0, +5 and +120 s.
  function toPosition(tenths) {
    var size = Math.abs(tenths);
    var part = size <= CENTER ? size / CENTER * 25 : 25 + (size - CENTER) / (LIMIT - CENTER) * 25;
    return 50 + (tenths < 0 ? -part : part);
  }

  function fromPosition(percent) {
    var from = Math.max(0, Math.min(100, percent)) - 50, part = Math.abs(from);
    var size = part <= 25 ? part / 25 * CENTER : CENTER + (part - 25) / 25 * (LIMIT - CENTER);
    return clamp(from < 0 ? -size : size);
  }

  // Seconds as typed, without a sign, in tenths. null for anything
  // incomplete, invalid or over the limit.
  function parse(text) {
    text = String(text).replace(/^\s+|\s+$/g, '').replace(',', '.');
    if (!/^(?:\d+(?:\.\d)?|\.\d)$/.test(text)) return null;
    var tenths = Math.round(Number(text) * 10);
    return tenths <= LIMIT ? tenths : null;
  }

  function seconds(tenths) {
    var text = (Math.abs(tenths) / 10).toFixed(1);
    return A.lang === 'tr' ? text.replace('.', ',') : text;
  }

  // "Speed 23.976 → 25 fps", or '' without a conversion.
  function speed(rate) {
    var entry = (A.subtitleSync ? A.subtitleSync.rates : []).filter(function (r) { return r.rate === rate; })[0];
    var text = entry ? entry.from + ' → ' + entry.to : '';
    return text && A.t('Hız') + ' ' + (A.lang === 'tr' ? text.replace('.', ',') : text) + ' fps';
  }

  // "12.5 s later", "0.3 s earlier" or "In sync". With a conversion, zero is
  // "no shift", as the captions do move.
  function offset(tenths, rate) {
    if (!tenths) return A.t(speed(rate) ? 'kaydırma yok' : 'Eşzamanlı');
    return A.t(seconds(tenths).replace('.', ',') + (tenths < 0 ? ' sn geç' : ' sn erken'));
  }

  function describe(tenths, rate) {
    var conversion = speed(rate);
    return (conversion && conversion + ' · ') + offset(tenths, rate);
  }

  // The movie frame with its captions behind it (left) or ahead (right).
  function illustration(ahead) {
    return '<svg viewBox="0 0 50 38" fill="none" stroke-width="2.1" stroke-linejoin="round" aria-hidden="true">' +
      '<rect x="' + (ahead ? 3 : 16) + '" y="3" width="30" height="22" rx="4" stroke="#cdd2de"/>' +
      '<path transform="translate(' + (ahead ? 15 : 28) + ' 9)" d="M0 0L8 5 0 10Z" stroke="none" fill="white"/>' +
      '<g transform="translate(' + (ahead ? 20 : 1) + ' 19)"><rect x="0" y="0" width="29" height="16" rx="3" fill="#d80758" stroke="#ff8ab9"/>' +
      '<path d="M5 6h8m2 0h9M5 10h4m2 0h12" stroke="white"/></g></svg>';
  }

  var CC = '<svg class="cc" viewBox="0 0 28 22" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="1" y="2" width="26" height="18" rx="4"/><path d="M12 9a3 3 0 1 0 0 4m10-4a3 3 0 1 0 0 4"/></svg>';
  var RESET = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 8a7 7 0 1 1 1 7M4 2v6h6"/></svg>';

  // What automatic sync answered when it has nothing to preview.
  var NOTES = {
    'no-tracks': 'Bu videoda karşılaştırılacak gömülü altyazı yok. Elle ayarla.',
    unread: 'Bu videonun altyazı kanalları okunamadı. Elle ayarla.',
    pending: 'Videonun altyazı kanalları hâlâ okunuyor. Birazdan yeniden dene.',
    'no-times': 'Gömülü altyazı var ama zamanlaması okunamıyor. Elle ayarla.',
    missing: 'Gömülü altyazı zamanlaması yüklenmedi. Elle ayarla veya bir gömülü altyazıyı açıp buna geri dön.',
    sparse: 'Karşılaştırmak için çok az altyazı var. Elle ayarla.',
    weak: 'Net bir eşleşme bulunamadı. Elle ayarla veya başka bir altyazı dene.',
    changes: 'Fark video boyunca değişiyor: başka bir kurgu veya hız olabilir. Başka bir altyazı dene.',
    partial: 'Altyazılardan biri videonun yalnızca bir bölümünü kapsıyor. Elle ayarla veya başka bir altyazı dene.',
    range: 'Fark 120 saniyeden büyük. Başka bir altyazı dene.',
    conflict: 'Gömülü altyazıların zamanlaması birbiriyle çelişiyor. Elle ayarla.'
  };
  // For this long after an answer moved the focus to the slider, OK does
  // nothing there, so a second press of the OK that asked keeps nothing.
  var SETTLE = 700;

  // Opens the panel in host with a timing. on.preview(timing) runs at once
  // for every change, on.keep(timing, synced) for OK, where synced means the
  // timing is what automatic sync suggested, and on.cancel() for Back. The
  // player closes the panel itself in all cases.
  // on.sync(cb), when given, offers automatic sync. It calls cb({state,
  // tenths, rate}) once, with a timing for the original captions if state is
  // 'match', rate only for a conversion, and returns a function that cancels
  // it. on.undo(), when given, takes back a kept automatic sync at once and
  // returns the timing before.
  // The controls change the offset alone, so a conversion can be tuned by
  // hand. Reset, Undo and another automatic sync replace both.
  function open(host, timing, on) {
    var F = A.focus, closed = false, value = timing.tenths, rate = timing.rate;
    var direction = value > 0 ? 1 : -1; // for typed seconds, also at zero
    var hold = null, dragging = false, lastTop = null;
    // Text entry, from focusing the field until it is accepted, replaced or
    // dismissed: the value and direction to go back to, and whether the
    // text is unusable. Unusable text outlives the field's focus, and
    // nothing can be kept until it is corrected, replaced or dismissed.
    var entry = null;
    // The last entry accepted by leaving the field. If the Back that closed
    // the TV keyboard arrives after that, it still dismisses the entry.
    var ended = null;
    var canceled = false; // ignore text the keyboard commits late
    // Automatic sync: the running comparison, what it said and whether the
    // value is its suggestion. Any manual change ends the first two. Reset and
    // a change to another value end the third, until dismissing typed text
    // restores it.
    var job = null, note = '', synced = false, settled = 0, missing = false;

    var panel = A.h('div', 'subtime nt',
      '<div class="st-row">' + CC + '<span class="st-title">' + A.esc(A.t('Altyazı zamanlaması')) + '</span><span class="st-tools"></span></div>' +
      '<div class="st-dial"><div class="st-end">' + illustration(false) + '<span>' + A.esc(A.t('Geride')) + '</span></div>' +
      '<div class="st-track"><div class="st-line"><i class="st-fill"></i><b class="st-thumb"></b></div></div>' +
      '<div class="st-end">' + illustration(true) + '<span>' + A.esc(A.t('İleride')) + '</span></div></div>' +
      '<div class="st-foot"><span class="st-hint"></span>' +
      '<span class="st-actions"></span><span class="st-now" aria-live="polite"><span class="st-rate"></span><span class="st-out"></span></span></div>');
    var tools = A.$('.st-tools', panel), track = A.$('.st-track', panel), line = A.$('.st-line', panel);
    var fill = A.$('.st-fill', panel), thumb = A.$('.st-thumb', panel), out = A.$('.st-out', panel);
    var conversion = A.$('.st-rate', panel);
    var actions = A.$('.st-actions', panel);

    var box = A.h('span', 'st-box'), input = A.h('input', 'st-input');
    input.type = 'text';
    input.setAttribute('inputmode', 'decimal');
    input.setAttribute('maxlength', '6');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('aria-label', A.t('Saniye'));
    box.appendChild(input);
    box.appendChild(A.h('span', 'st-unit', A.esc(A.t('sn'))));
    tools.appendChild(A.fc(box, 'timing-field', edit));
    var choice = A.h('span', 'st-choice');
    var later = A.fc(A.h('span', 'st-dir', A.esc(A.t('Geç'))), 'timing-later', function () { choose(-1); });
    var earlier = A.fc(A.h('span', 'st-dir', A.esc(A.t('Erken'))), 'timing-earlier', function () { choose(1); });
    choice.appendChild(later);
    choice.appendChild(earlier);
    tools.appendChild(choice);
    var reset = A.fc(A.h('span', 'st-reset', RESET + A.esc(A.t('Sıfırla'))), 'timing-reset', function () { set(0, 1); synced = false; F.set(track); });
    tools.appendChild(reset);
    var auto = null, undo = on.undo;
    if (on.sync) {
      auto = A.fc(A.h('span', 'st-auto'), 'timing-auto', function () { if (undo) takeBack(); else sync(); });
      auto.setAttribute('role', 'button');
      tools.appendChild(auto);
    }
    var keep = A.fc(A.h('span', 'st-action', '<b>OK</b>' + A.esc(A.t('Uygula'))), 'timing-keep', accept);
    var cancel = A.fc(A.h('span', 'st-action', '<b>' + A.esc(A.t('Geri')) + '</b>' + A.esc(A.t('Vazgeç'))), 'timing-cancel', function () { on.cancel(); });
    actions.appendChild(keep);
    actions.appendChild(cancel);
    [later, earlier, reset, keep, cancel].forEach(function (button) { button.setAttribute('role', 'button'); });
    ['120', '5', '0', '5', '120'].forEach(function (text, i) {
      var mark = A.h('span', 'st-mark', text === '0' ? text : text + ' ' + A.esc(A.t('sn')));
      mark.style.left = 40 + i * 350 - 70 + 'px'; // centred on the 1400 px line
      track.appendChild(mark);
    });
    // No onok: a click on the bar only moves the thumb. OK is a key here.
    A.fc(track, 'timing-slider');
    track.setAttribute('role', 'slider');
    track.setAttribute('aria-label', A.t('Altyazı zamanlaması'));
    track.setAttribute('aria-valuemin', String(-LIMIT / 10));
    track.setAttribute('aria-valuemax', String(LIMIT / 10));
    track.onblurx = function () { hold = null; };
    box.onblurx = leave;
    var hint = A.$('.st-hint', panel);
    hint.setAttribute('aria-live', 'polite');
    var top = [box, later, earlier, reset].concat(auto || []), bottom = [keep, cancel];

    // Draws the value. The field keeps its text while it is being edited.
    function render() {
      var at = toPosition(value);
      thumb.style.left = at + '%';
      fill.style.left = Math.min(50, at) + '%';
      fill.style.width = Math.abs(at - 50) + '%';
      later.classList.toggle('on', direction < 0);
      earlier.classList.toggle('on', direction > 0);
      later.setAttribute('aria-pressed', String(direction < 0));
      earlier.setAttribute('aria-pressed', String(direction > 0));
      if (!entry) input.value = seconds(value);
      var invalid = !!(entry && entry.invalid);
      out.classList.toggle('bad', invalid);
      box.classList.toggle('bad', invalid);
      input.setAttribute('aria-invalid', String(invalid));
      out.textContent = invalid ? A.t('0–120 sn arası, en çok bir ondalık') : offset(value, rate);
      conversion.textContent = speed(rate);
      track.setAttribute('aria-valuenow', String(value / 10));
      track.setAttribute('aria-valuetext', describe(value, rate));
    }

    function explain(lacks) {
      missing = lacks;
      var text = note ? A.t(note) : missing ? A.t('Henüz yüklenmedi · Uygula ile yüklenir') : '← → \u00a0' + A.t('Bas: 0,1 sn · Basılı tut: hızlan');
      if (hint.textContent !== text) hint.textContent = text;
      hint.classList.toggle('note', !!note);
    }

    // ---- automatic sync

    function drawAuto() {
      if (!auto) return;
      auto.textContent = A.t(undo ? 'Eşitlemeyi geri al' : 'Otomatik eşitle');
      auto.classList.toggle('busy', !!job);
      auto.setAttribute('aria-disabled', String(!!job));
    }

    function say(text) { note = text; explain(missing); }

    // The viewer took over, or the panel closes.
    function endSync() {
      var running = job;
      job = null;
      if (running && running.cancel) running.cancel();
      if (running) drawAuto();
      if (note && !closed) say('');
    }

    function sync() {
      if (job || closed) return;
      leave();
      endSync();
      var mine = job = {cancel: null};
      say('Zamanlama karşılaştırılıyor…');
      drawAuto();
      var cancel = on.sync(function (result) {
        if (closed || job !== mine) return;
        job = null;
        drawAuto();
        // No answer leaves the preview, the field and its text alone.
        if (result.state !== 'match') { say(NOTES[result.state] || NOTES.weak); return; }
        var to = result.rate || 1, same = result.tenths === value && to === rate;
        set(result.tenths, to);
        synced = true;
        say(same ? 'Gömülü altyazılarla zaten uyumlu.' : to === 1 ? 'Önizleme hazır. Konuşmayla karşılaştır, sonra OK ile uygula.' :
          'Hız düzeltmeli önizleme hazır. Başta, ortada ve sonda konuşmayla karşılaştır, sonra OK ile uygula.');
        if (F.cur === auto) { F.set(track); settled = Date.now() + SETTLE; }
      });
      if (job === mine) mine.cancel = cancel;
    }

    function takeBack() {
      var before = undo();
      undo = null;
      set(before.tenths, before.rate);
      drawAuto();
      say('Otomatik eşitleme geri alındı.');
    }

    // Without a rate the current one stays.
    function change(tenths, to) {
      tenths = clamp(tenths);
      if (tenths) direction = tenths < 0 ? -1 : 1;
      if (tenths === value && (to || rate) === rate) return;
      value = tenths;
      rate = to || rate;
      synced = false;
      on.preview({tenths: value, rate: rate});
    }

    // A value from any control but the field. It replaces typed text.
    function set(tenths, to) {
      endSync();
      leave();
      entry = null;
      canceled = true;
      change(tenths, to);
      render();
    }

    // With unusable text this only picks the side for its correction.
    function choose(to) {
      endSync();
      leave();
      direction = to;
      if (!entry) change(Math.abs(value) * to);
      render();
    }

    function accept() {
      if (!entry || !entry.invalid) { on.keep({tenths: value, rate: rate}, synced); return; }
      F.set(box);
      render();
    }

    // ---- text entry

    function typing() { return document.activeElement === input; }

    function edit() {
      F.set(box);
      if (!typing()) input.focus();
      if (!entry) begin();
      if (input.select) input.select();
    }

    function begin() {
      if (closed) return;
      endSync();
      entry = {value: value, direction: direction, synced: synced, invalid: false};
      ended = null;
      canceled = false;
      F.set(box);
    }

    function read() {
      if (closed) return;
      var late = !entry && !typing();
      if (!entry) {
        // Dictation and composed text can arrive after the keyboard closed.
        if (canceled) { render(); return; }
        entry = ended || {value: value, direction: direction, synced: synced};
      }
      endSync();
      var tenths = parse(input.value);
      entry.invalid = tenths == null;
      if (tenths != null) change(tenths * direction);
      if (late && entry.invalid) F.set(box);
      else if (!entry.invalid && !typing()) entry = null;
      render();
    }

    // Leaves the field. A usable value is already the preview; unusable
    // text stays with its message.
    function leave() {
      if (entry && !entry.invalid) entry = null;
      if (typing()) A.closeKeyboard();
      ended = null;
      render();
    }

    function restore(from) {
      entry = ended = null;
      canceled = true;
      A.closeKeyboard();
      change(from.value);
      direction = from.direction;
      synced = from.synced;
      render();
      F.set(box);
    }

    // The Back that closed the TV keyboard.
    function dismissText() {
      if (entry || ended) restore(entry || ended);
      else A.closeKeyboard();
    }

    input.addEventListener('focus', function () { if (!entry) begin(); }, false);
    input.addEventListener('input', read, false);
    input.addEventListener('blur', function () {
      // The keyboard closed by itself or focus went elsewhere.
      if (closed || !entry || entry.invalid) return;
      ended = entry;
      entry = null;
      render();
      if (F.cur === box) { var last = ended; F.set(track); ended = last; }
    }, false);

    // ---- slider

    // A tap moves 0.1 s. Holding moves 1 s steps after 750 ms and 5 s steps
    // after 2.2 s. Release, a gap, the other direction or losing focus
    // starts over.
    function step(sign) {
      var now = Date.now();
      if (!hold || hold.sign !== sign || now - hold.last >= HOLD_GAP) hold = {sign: sign, start: now, moved: now, last: now};
      else {
        hold.last = now;
        if (now - hold.moved < HOLD_THROTTLE) return;
        hold.moved = now;
      }
      var held = now - hold.start;
      set(value + sign * (held < 750 ? 1 : held < 2200 ? 10 : 50));
    }

    function point(e) {
      var r = line.getBoundingClientRect();
      if (!(r.width > 0)) return;
      set(fromPosition((e.clientX - r.left) / r.width * 100));
    }

    function drop() { dragging = false; }

    function drag(e) {
      if (!dragging) return;
      if (e.which === 0 || e.buttons === 0) { drop(); return; } // released elsewhere
      point(e);
    }

    track.addEventListener('mousedown', function (e) {
      if (closed || e.button) return;
      if (e.preventDefault) e.preventDefault();
      leave();
      F.set(track);
      hold = null;
      dragging = true;
      point(e);
    }, false);
    document.addEventListener('mousemove', drag, false);
    document.addEventListener('mouseup', drop, false);

    // ---- keys

    function move(dir) {
      var cur = F.cur, row = top.indexOf(cur) >= 0 ? top : bottom.indexOf(cur) >= 0 ? bottom : null;
      if (cur === track) {
        if (dir === 'left' || dir === 'right') step(dir === 'left' ? -1 : 1);
        else F.set(dir === 'up' ? lastTop || box : keep);
        return;
      }
      if (!row) { F.set(track); return; }
      if (row === top) lastTop = cur;
      if (dir === 'left' || dir === 'right') {
        var next = row[row.indexOf(cur) + (dir === 'left' ? -1 : 1)];
        if (next) F.set(next);
        if (next && row === top) lastTop = next;
      } else if (dir === (row === top ? 'down' : 'up')) F.set(track);
    }

    // Returns true when the key was used, or 'native' to leave it to the
    // text field. No key gets past the panel.
    function key(k) {
      var K = A.KEY, dir = {37: 'left', 38: 'up', 39: 'right', 40: 'down'}[k];
      if (k === K.BACK || k === K.ESC) {
        if (A.closingPress) dismissText();
        else if (entry) restore(entry);
        else on.cancel();
        return true;
      }
      if (k === K.ENTER) {
        if (A.keyHeld) return true;
        if (typing()) {
          if (entry && entry.invalid) { render(); return true; }
          leave();
          F.set(track);
          return true;
        }
        if (A.closingPress) { ended = null; A.closeKeyboard(); return true; }
        if (F.cur === track || !F.cur) { if (Date.now() >= settled) accept(); }
        else if (F.cur.onok) F.cur.onok();
        return true;
      }
      ended = null;
      if (typing()) {
        if (dir !== 'up' && dir !== 'down') return 'native';
        leave();
        F.set(dir === 'down' ? track : box);
        return true;
      }
      if (dir) move(dir);
      return true;
    }

    host.appendChild(panel);
    F.modal = panel;
    explain(false);
    render();
    drawAuto();
    F.set(track);

    return {
      key: key,
      // Whether the text field has the keyboard.
      typing: typing,
      dismissText: dismissText,
      release: function () { hold = null; },
      // Whether the previewed caption has text that is read only after Keep.
      missing: explain,
      // Whether the pointer may focus or press a control now.
      allows: function (el, type) {
        if (closed || dragging || !panel.contains(el)) return false;
        if (type === 'hover') return !typing();
        if (el !== F.cur) {
          if (el !== box) leave();
          F.set(el);
        }
        return true;
      },
      close: function () {
        if (closed) return;
        closed = true;
        endSync();
        entry = ended = hold = null;
        dragging = false;
        document.removeEventListener('mousemove', drag, false);
        document.removeEventListener('mouseup', drop, false);
        A.closeKeyboard();
        if (panel.parentNode) panel.parentNode.removeChild(panel);
        if (F.modal === panel) F.modal = null;
        if (F.cur && panel.contains(F.cur)) F.cur = null;
      }
    };
  }

  A.subtitleTiming = {LIMIT: LIMIT, NOTES: NOTES, open: open, parse: parse, speed: speed, offset: offset, describe: describe, toPosition: toPosition, fromPosition: fromPosition};
}(App));
