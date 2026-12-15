/* Tattoi Flow: Settings (behind the avatar). Every card is a control beside a live preview. Nothing has a Save
   button: each touch goes straight to the store and a quiet "Saved" tick shows at the top right.
   The screen is built once and patched in place on every state change (onState), so previews animate and focus,
   carets and drags are never lost. */
(function () {
  'use strict';
  var TF = window.TF, ui = TF.ui, h = ui.h, R = TF.rules;

  var ORDER = [1, 2, 3, 4, 5, 6, 0];                       // Monday first
  var DSHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var DLONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var TYPE = { tattoo: 'Tattoo', design: 'Design', off: 'Off' };
  var T0 = 360, T1 = 1320, TRACK = 192;                    // the hours tracks run 6:00 am to 10:00 pm
  var WALL_NAMES = { midnight: 'Midnight', ocean: 'Ocean', sunset: 'Sunset', forest: 'Forest', rose: 'Rose', dawn: 'Dawn' };

  function art() { return TF.store.get().artist; }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function wall() { return h('div.tf-wall', { 'aria-hidden': 'true' }, h('i.tf-glow.g1'), h('i.tf-glow.g2'), h('div.tf-wall-scrim')); }
  function head(title, sub) { return h('div.st-head', null, h('h2.tf-h', null, title), sub ? h('p.tf-sub', null, sub) : null); }
  function card(id) { return h('section.tf-card.st-card', { id: 'st-' + id }); }

  /* ---------------------------------------------------------------- saving */
  function saved(L) {
    var n = L.savedEl; if (!n) return;
    n.classList.remove('is-on'); void n.offsetWidth; n.classList.add('is-on');
    n.lastChild.textContent = 'Saved';
    clearTimeout(L.savedT); L.savedT = setTimeout(function () { n.classList.remove('is-on'); }, 1700);
  }
  function act(L, name, payload) {
    var r = TF.store.act(name, payload);
    if (r && r.ok) saved(L); else if (r && r.error) ui.toast(r.error, { tone: 'attention' });
    return r || { ok: false };
  }
  /** Rebuild a small part and put keyboard focus back on the control with the same key. */
  function redraw(box, fn) {
    var a = document.activeElement, key = a && box.contains(a) && a.getAttribute ? a.getAttribute('data-key') : null;
    ui.clear(box); fn(box);
    if (key) { var n = box.querySelector('[data-key="' + key + '"]'); if (n && !n.disabled) { try { n.focus({ preventScroll: true }); } catch (e) { /* gone */ } } }
  }

  /** Money text: rolls to the new figure, or lands at once while a finger is dragging. A repeat of the same figure leaves a running roll alone. */
  function setMoney(node, cents, roll, from) {
    if (roll) { if (node._tfValue !== cents || from != null) ui.numberRoll(node, cents, R.money, from == null ? undefined : from); return; }
    if (node._tfRaf) cancelAnimationFrame(node._tfRaf);
    node._tfValue = cents; node.textContent = R.money(cents);
  }

  /* ================================================================ 1. Booking page */
  function bookingCard(L) {
    var a = art(), el = card('booking'), draft = { link: null, bio: null }, tLink = null, tBio = null;
    var pgName = h('div.st-pg-name'), pgHandle = h('div.st-pg-handle'), pgBio = h('div.st-pg-bio'), pgPause = h('div.st-pg-pause', null, h('i'), h('span', null, 'Bookings are paused')), pgFacts = h('div.st-pg-facts'),
      pgCta = h('div.st-pg-cta'), pgUrlText = h('span'), statusEl = h('p.tf-sub.st-book-status'), hint = h('span.tf-hint');
    var phone = h('div.st-phone', { 'aria-hidden': 'true' }, wall(),
      h('div.st-pg', null,
        h('div.st-pg-hero', null, ui.img(a.hero, { alt: '', eager: true })),
        h('div.st-pg-body', null, ui.avatar(a, { size: 34 }), pgName, pgHandle, pgBio, pgPause, pgFacts)),
      pgCta, h('div.st-pg-url', null, ui.icon('lock', 9), pgUrlText));

    var toggle = ui.toggle({ checked: a.takingBookings, label: 'Taking bookings', key: 'st-taking', onChange: function (on) { act(L, 'settings.booking', { takingBookings: on }); } });
    function commitLink() {
      clearTimeout(tLink);
      if (draft.link == null) return;
      var v = draft.link; draft.link = null;
      if (v.length >= 3 && v !== art().linkName) act(L, 'settings.booking', { linkName: v }); else paint();
    }
    function commitBio() {
      clearTimeout(tBio);
      if (draft.bio == null) return;
      var v = draft.bio; draft.bio = null;
      if (v !== art().bio) act(L, 'settings.booking', { bio: v });
    }
    var linkInput = ui.input({ key: 'st-link', value: a.linkName, maxlength: 30, label: 'Link name', autocapitalize: 'none', onInput: function (v, node) {
      var clean = v.toLowerCase().replace(/[^a-z0-9-]/g, '');
      if (clean !== v) {
        var at = node.selectionStart == null ? v.length : node.selectionStart, pos = v.slice(0, at).toLowerCase().replace(/[^a-z0-9-]/g, '').length;
        node.value = clean;
        try { node.setSelectionRange(pos, pos); } catch (e) { /* not a text field */ }
      }
      draft.link = clean; paint(); clearTimeout(tLink);
      if (clean.length >= 3) tLink = setTimeout(commitLink, 650);
    }, onEnter: commitLink });
    linkInput.addEventListener('blur', function () { commitLink(); linkInput.value = art().linkName; paint(); });
    var bioInput = ui.input({ key: 'st-bio', value: a.bio, multiline: true, rows: 2, maxlength: 90, label: 'One line about you', onInput: function (v) {
      draft.bio = v; paint(); clearTimeout(tBio); tBio = setTimeout(commitBio, 650);
    } });
    bioInput.addEventListener('blur', commitBio);

    function paint() {
      var s = art(), link = draft.link != null ? draft.link : s.linkName, page = TF.sel.artistPage(), on = s.takingBookings;
      pgName.textContent = s.name;
      pgHandle.textContent = '@' + s.handle + ', ' + s.city;
      pgBio.textContent = draft.bio != null ? draft.bio : s.bio;
      ui.clear(pgFacts);
      var facts = ['From ' + R.moneyShort(page.fromCents), page.depositPct + '% deposit holds it', page.nextOpening ? 'Next opening ' + R.fmtDate(page.nextOpening.start) : 'Fully booked for now', 'Fee 3.4%, min A$5'];
      facts.forEach(function (f) { pgFacts.appendChild(h('div', null, h('i'), h('span', null, f))); });
      pgCta.textContent = on ? 'Request a tattoo' : 'Bookings are paused';
      phone.classList.toggle('is-closed', !on);
      pgUrlText.textContent = 'tattoi.app/' + (link || '');
      statusEl.textContent = on ? 'Clients can send requests and book your flash.' : 'Your page stays up. Requests are paused.';
      var bad = draft.link != null && link.length < 3;
      hint.className = 'tf-hint' + (bad ? ' tf-hint--bad' : '');
      hint.textContent = bad ? 'Use at least 3 letters or numbers' : 'Letters, numbers and hyphens';
    }

    el.appendChild(head('Booking page', 'What a new client sees when they tap your link.'));
    el.appendChild(h('div.st-book', null, phone,
      h('div.st-book-side', null,
        h('div.tf-line.tf-line--between', null, h('span.st-lab', null, 'Taking bookings'), toggle),
        statusEl,
        ui.button('View as a visitor', { small: true, key: 'st-visit', onClick: function () { TF.store.act('demo.persona', { persona: 'visitor' }); } }),
        ui.copyButton('Copy link', function () { return 'https://tattoi.app/' + art().linkName; }, { key: 'st-copy' }))));
    el.appendChild(h('div.tf-field', null, h('span.tf-label', null, h('span', null, 'Your link')),
      h('div.st-link', null, h('span.st-link-pre', { 'aria-hidden': 'true' }, 'tattoi.app/'), linkInput), hint));
    el.appendChild(h('div.tf-field', null, h('span.tf-label', null, h('span', null, 'One line about you')), bioInput));

    L.syncs.push(function () {
      var s = art();
      toggle.setAttribute('aria-checked', s.takingBookings ? 'true' : 'false');
      if (document.activeElement !== linkInput) linkInput.value = s.linkName;
      if (document.activeElement !== bioInput) bioInput.value = s.bio;
      paint();
    });
    paint();
    return el;
  }

  /* ================================================================ 2. Hours */
  function breakInside(x) { return x.breakStart != null && x.breakStart > x.start && x.breakEnd < x.end; }
  function workMin(x) { return x.on && x.type === 'tattoo' ? x.end - x.start - (breakInside(x) ? x.breakEnd - x.breakStart : 0) : 0; }
  function shortHours(m) { var hh = Math.floor(m / 60), mm = m % 60; return hh + ' h' + (mm ? ' ' + mm : ''); }

  function hoursCard(L) {
    var el = card('hours'), draft = null, cols = {}, cells = [];
    var todayDow = new Date(TF.now()).getDay();
    if (L.day == null) L.day = art().hours[todayDow].on ? todayDow : (ORDER.filter(function (d) { return art().hours[d].on; })[0] || 2);

    function hoursNow() {
      var hs = art().hours.map(function (x) { return { on: x.on, type: x.type, start: x.start, end: x.end, breakStart: x.breakStart, breakEnd: x.breakEnd }; });
      if (draft) { hs[draft.day].start = draft.start; hs[draft.day].end = draft.end; }
      return hs;
    }
    function y(min) { return (min - T0) / (T1 - T0) * TRACK; }

    /* preview: next opening and next week's strip */
    var nextEl = h('div.st-next-when'), nextSub = h('div.tf-cap');
    var week = h('div.st-week', { role: 'img', 'aria-label': 'Next week at a glance' });
    for (var i = 0; i < 7; i++) {
      var c = { el: h('div.st-wk'), dow: h('span.st-wk-dow'), num: h('b'), fill: h('i'), lab: h('span.st-wk-lab') };
      c.el.appendChild(c.dow); c.el.appendChild(c.num); c.el.appendChild(h('span.st-wk-bar', null, c.fill)); c.el.appendChild(c.lab);
      cells.push(c); week.appendChild(c.el);
    }
    function paintPreview(hs) {
      var sv = art().services[0], ctx = TF.sel.ctx(); ctx.hours = hs;
      var f = R.freeSlots({ minutes: sv.minutes, limit: 1 }, ctx)[0];
      nextEl.textContent = f ? R.fmtDate(f.start) + ', ' + R.fmtTime(f.start) : 'Nothing open';
      nextSub.textContent = f ? 'for a ' + sv.name.toLowerCase() + ', ' + R.fmtDuration(sv.minutes) : 'Open a day to take bookings';
      var mon = R.addDays(R.weekStart(TF.now()), 7);
      cells.forEach(function (c, k) {
        var date = new Date(R.addDays(mon, k)), x = hs[date.getDay()], work = workMin(x), booked = 0;
        TF.sel.sittingsOn(date).forEach(function (s) { booked += s.minutes; });
        c.dow.textContent = DSHORT[date.getDay()]; c.num.textContent = date.getDate();
        c.el.className = 'st-wk' + (work ? '' : ' is-off') + (date.getDay() === L.day ? ' is-sel' : '');
        c.fill.style.width = work ? Math.min(100, booked / work * 100) + '%' : '0%';
        c.lab.textContent = work ? shortHours(work) : (x.on && x.type === 'design' ? 'Design' : 'Off');
      });
    }

    /* the selected day's line */
    var readDay = h('b'), readText = h('span'), brkLabel = h('span.st-lab'), lostEl = h('p.tf-cap.st-brk-lost', { role: 'status' });
    if (!L.lost) L.lost = {};
    var brkToggle = ui.toggle({ checked: false, label: 'Break', key: 'st-break', onChange: function (on) {
      var x = art().hours[L.day], mid = Math.round((x.start + x.end) / 2 / 15) * 15;
      var bs = 780 > x.start && 810 < x.end ? 780 : mid - 15;
      delete L.lost[L.day];
      act(L, 'settings.hours', { day: L.day, patch: on ? { breakStart: bs, breakEnd: bs + 30 } : { breakStart: null } });
    } });
    var brkRow = h('div.tf-line.tf-line--between.st-brk-row', null, brkLabel, brkToggle);
    var copyBtn = ui.button('Copy', { small: true, icon: 'copy', key: 'st-copyhours', onClick: function () {
      var d = L.day, r = act(L, 'settings.hoursCopy', { day: d });
      if (r.ok && r.undo) ui.undoPill(DLONG[d] + '’s hours copied to your working days', r.undo, { undone: 'Hours put back' });
    } });
    function paintRead(hs) {
      var x = hs[L.day], work = x.on && x.type === 'tattoo';
      readDay.textContent = DLONG[L.day];
      readText.textContent = !x.on ? 'Off. No bookings.' : (x.type === 'design' ? 'Design day, no bookings. ' : '') + R.fmtTime(x.start) + ' to ' + R.fmtTime(x.end) + (work ? ', ' + R.fmtDuration(workMin(x)) : '');
      brkRow.style.display = x.on ? '' : 'none';
      var has = breakInside(x);
      brkLabel.textContent = has ? 'Break, ' + R.fmtTime(x.breakStart) + ' to ' + R.fmtTime(x.breakEnd) : 'Break';
      brkToggle.setAttribute('aria-checked', has ? 'true' : 'false');
      var lost = x.on && !has ? L.lost[L.day] : null;
      lostEl.style.display = lost ? '' : 'none';
      lostEl.textContent = lost ? 'Your ' + R.fmtTime(lost.s) + ' break no longer fits these hours. It comes back when they do.' : '';
      copyBtn.disabled = !work;
      copyBtn.lastChild.textContent = 'Copy ' + DSHORT[L.day] + ' to all working days';
    }

    function paint() {
      var hs = hoursNow();
      ORDER.forEach(function (d) {
        var c = cols[d], x = hs[d], type = x.on ? x.type : 'off';
        c.el.setAttribute('data-type', type);
        c.el.classList.toggle('is-sel', d === L.day);
        c.bar.style.top = y(x.start) + 'px'; c.bar.style.height = (y(x.end) - y(x.start)) + 'px';
        if (breakInside(x)) { c.brk.style.display = ''; c.brk.style.top = (y(x.breakStart) - y(x.start)) + 'px'; c.brk.style.height = Math.max(3, y(x.breakEnd) - y(x.breakStart)) + 'px'; }
        else c.brk.style.display = 'none';
        var bt = y(x.start), bh = y(x.end) - bt, inner = Math.max(6, Math.min(14, bh / 2 - 5));
        var outT = 44 - inner, outB = Math.min(outT, TRACK - bt - bh + 8), inB = Math.max(6, Math.min(44 - outB, bh / 2 - 5));
        c.top.style.top = -outT + 'px'; c.top.style.height = '44px'; c.top.style.setProperty('--out', outT + 'px');
        c.bot.style.bottom = -outB + 'px'; c.bot.style.height = (outB + inB) + 'px'; c.bot.style.setProperty('--out', outB + 'px');
        c.top.setAttribute('aria-valuenow', x.start); c.top.setAttribute('aria-valuetext', R.fmtTime(x.start));
        c.bot.setAttribute('aria-valuenow', x.end); c.bot.setAttribute('aria-valuetext', R.fmtTime(x.end));
        c.top.tabIndex = c.bot.tabIndex = type === 'off' ? -1 : 0;
        c.type.textContent = TYPE[type];
        c.name.setAttribute('aria-label', DLONG[d] + ', ' + (type === 'tattoo' ? 'tattooing' : type === 'design' ? 'design day' : 'off') + '. Tap to change');
      });
      paintRead(hs); paintPreview(hs);
    }
    function select(d) { if (L.day !== d) { L.day = d; paint(); } }

    /** The store drops a break that no longer sits inside the hours. Remember it, say so, and put it back when it fits again. */
    function setHours(d, patches) {
      var b = art().hours[d], had = breakInside(b) ? { s: b.breakStart, e: b.breakEnd } : null, r = null;
      patches.forEach(function (p, i) { r = i < patches.length - 1 ? TF.store.act('settings.hours', { day: d, patch: p }) : act(L, 'settings.hours', { day: d, patch: p }); });
      var x = art().hours[d];
      if (had && x.breakStart == null) L.lost[d] = had;
      var lost = L.lost[d];
      if (lost && x.breakStart == null && lost.s > x.start && lost.e < x.end) { TF.store.act('settings.hours', { day: d, patch: { breakStart: lost.s, breakEnd: lost.e } }); delete L.lost[d]; }
      return r;
    }
    function commit(d, mode, base) {
      var dd = draft; draft = null;
      if (!dd || (dd.start === base.start && dd.end === base.end)) { paint(); return; }
      if (mode === 'move') {
        var first = dd.start > base.start ? { end: dd.end } : { start: dd.start }, second = dd.start > base.start ? { start: dd.start } : { end: dd.end };
        setHours(d, [first, second]);
      } else setHours(d, [mode === 'start' ? { start: dd.start } : { end: dd.end }]);
      paint();
    }
    function drag(node, d, mode) {
      var on = false, sy = 0, base = null;
      node.addEventListener('pointerdown', function (e) {
        if (e.button) return;
        var x = art().hours[d]; if (!x.on) return;
        e.stopPropagation(); e.preventDefault();
        if (node.focus && mode !== 'move') node.focus({ preventScroll: true });
        on = true; sy = e.clientY; base = { start: x.start, end: x.end }; L.dragging = true; cols[d].el.classList.add('is-dragging');
        try { node.setPointerCapture(e.pointerId); } catch (err) { /* older engines */ }
        L.day = d; paint();
      });
      node.addEventListener('pointermove', function (e) {
        if (!on) return;
        var dm = Math.round((e.clientY - sy) / TRACK * (T1 - T0) / 15) * 15, s = base.start, en = base.end;
        if (mode === 'start') s = clamp(base.start + dm, T0, base.end - 120);
        else if (mode === 'end') en = clamp(base.end + dm, base.start + 120, T1);
        else { dm = clamp(dm, T0 - base.start, T1 - base.end); s = base.start + dm; en = base.end + dm; }
        if (!draft || draft.start !== s || draft.end !== en) { draft = { day: d, start: s, end: en }; paint(); }
      });
      function end() {
        if (!on) return;
        on = false; cols[d].el.classList.remove('is-dragging'); L.dragging = false;
        commit(d, mode, base);
        if (L.dirty) { L.dirty = false; L.run(); }
      }
      node.addEventListener('pointerup', end); node.addEventListener('pointercancel', end);
    }
    function keys(node, d, which) {
      node.addEventListener('keydown', function (e) {
        var step = { ArrowUp: -15, ArrowLeft: -15, ArrowDown: 15, ArrowRight: 15, PageUp: -60, PageDown: 60 }[e.key];
        if (!step) return;
        e.preventDefault();
        var x = art().hours[d], p = {}; p[which] = x[which] + step;
        L.day = d; setHours(d, [p]); paint();
      });
      node.addEventListener('focus', function () { select(d); });
    }

    var axis = h('div.st-axis', { 'aria-hidden': 'true' }, [360, 600, 840, 1080, 1320].map(function (m) {
      return h('span', { style: { top: y(m) + 'px' } }, R.fmtTime(m).replace(':00', ''));
    }));
    var days = h('div.st-days');
    ORDER.forEach(function (d) {
      var c = {};
      c.top = h('div.st-day-h.st-day-h--top', { role: 'slider', 'aria-orientation': 'vertical', 'aria-label': DLONG[d] + ' opens at', 'aria-valuemin': T0, 'aria-valuemax': T1, 'data-key': 'st-h' + d + 'a' }, h('i'));
      c.bot = h('div.st-day-h.st-day-h--bot', { role: 'slider', 'aria-orientation': 'vertical', 'aria-label': DLONG[d] + ' closes at', 'aria-valuemin': T0, 'aria-valuemax': T1, 'data-key': 'st-h' + d + 'b' }, h('i'));
      c.brk = h('i.st-day-brk');
      c.bar = h('div.st-day-bar', null, c.brk, c.top, c.bot);
      c.type = h('small');
      c.name = h('button.st-day-name', { 'data-key': 'st-d' + d, onfocus: function () { select(d); }, onclick: function () { L.day = d; act(L, 'settings.hoursCycle', { day: d }); paint(); } }, h('b', null, DSHORT[d]), c.type);
      c.el = h('div.st-day', null, h('div.st-day-track', { onpointerdown: function () { select(d); } }, c.bar), c.name);
      drag(c.top, d, 'start'); drag(c.bot, d, 'end'); drag(c.bar, d, 'move');
      keys(c.top, d, 'start'); keys(c.bot, d, 'end');
      cols[d] = c; days.appendChild(c.el);
    });

    el.appendChild(head('Hours', 'Drag the top or bottom of a bar. Tap a day to change what it is for.'));
    el.appendChild(h('div.st-next', null, h('div', null, h('div.tf-over', null, 'Next opening'), nextEl, nextSub)));
    el.appendChild(h('div.st-hours-grid', null, axis, days));
    el.appendChild(h('div.st-read', null, h('p.st-read-line', null, readDay, readText), brkRow, lostEl, copyBtn));
    L.syncs.push(function () { if (!draft) paint(); });
    paint();
    return el;
  }

  /* ================================================================ 3. Services */
  function servicesCard(L) {
    var el = card('services'), body = h('div.st-svc'), sig = '', own = false;
    if (!L.svc || !TF.sel.service(L.svc)) L.svc = art().services[0].id;
    var chips = ui.chips({ options: art().services.map(function (s) { return { value: s.id, label: s.name }; }), value: L.svc, scroll: true, label: 'Service', key: 'st-svc',
      onChange: function (v) { L.svc = v; draw(); } });
    chips.setAttribute('data-keep-scroll', 'st-svc');

    function build(box) {
      var sv = TF.sel.service(L.svc), d = { minutes: sv.minutes, priceCents: sv.priceCents, sittings: sv.sittings };
      var cName = h('b'), cMeta = h('span.tf-cap'), cPrice = h('span.st-svc-price'), cAll = h('span.tf-cap'), cPill = h('span.st-svc-pill');
      var kDep = h('span'), vDep = h('span'), vFee = h('span'), vPay = h('span'), vGet = h('span'), priceLab = h('div.st-bar-lab', { 'aria-hidden': 'true' }), priceBar = null;
      var last = L.svcLast && L.svcLast.id === sv.id ? L.svcLast : null;
      function paint() {
        var q = TF.sel.quotePreview({ serviceId: sv.id, sittings: d.sittings, priceCents: d.priceCents }), roll = !box.querySelector('.tf-fill.is-dragging');
        cName.textContent = sv.name;
        cMeta.textContent = d.sittings > 1 ? d.sittings + ' sittings of ' + R.fmtDuration(d.minutes) : R.fmtDuration(d.minutes) + ', one sitting';
        cPrice.textContent = R.moneyShort(d.priceCents) + (d.sittings > 1 ? ' a sitting' : '');
        cAll.textContent = d.sittings > 1 ? R.moneyShort(q.totalCents) + ' in all' : '';
        cAll.style.display = d.sittings > 1 ? '' : 'none';
        cPill.textContent = sv.bookNow ? 'Book now' : 'By quote';
        cPill.classList.toggle('is-on', !!sv.bookNow);
        kDep.textContent = 'Deposit, ' + q.pct + '%' + (d.sittings > 1 ? ' of all ' + d.sittings : '');
        priceLab.textContent = d.sittings > 1 ? 'Price a sitting' : 'Price';
        if (priceBar) priceBar.setAttribute('aria-label', priceLab.textContent);
        setMoney(vDep, q.depositTotalCents, roll, last && last.dep); setMoney(vFee, q.feeCents, roll, last && last.fee);
        setMoney(vPay, q.payTodayCents, roll, last && last.pay); setMoney(vGet, q.receiveCents, roll, last && last.get);
        last = null;
        L.svcLast = { id: sv.id, dep: q.depositTotalCents, fee: q.feeCents, pay: q.payTodayCents, get: q.receiveCents };
      }
      /** One of this card's own edits: save it, keep the same controls on screen and let the figures roll. */
      function save(patch) {
        own = true;
        var r = act(L, 'settings.service', { serviceId: sv.id, patch: patch });
        own = false;
        sv = TF.sel.service(L.svc) || sv; sig = signature(); paint();
        return r;
      }
      var price = d.priceCents / 100, priceMax = price >= 2000 || (L.priceWide === sv.id && price >= 1500) ? 5000 : 2000, lenMax = d.minutes > 480 ? 720 : 480;
      L.priceWide = priceMax === 5000 ? sv.id : null;
      box.appendChild(h('div.st-svc-prev', null,
        h('div.st-svc-client', null, ui.photo(sv.photo, { ratio: '1 / 1', radius: 14 }),
          h('div.st-svc-text', null, h('div.tf-over', null, 'Clients see'), cName, cMeta, h('div.st-svc-line', null, cPrice, cPill), cAll)),
        h('div.st-svc-maths', null, h('div.tf-over', null, 'A quote for this'),
          h('div.tf-kv', null, kDep, vDep), h('div.tf-kv', null, h('span', null, 'Booking fee'), vFee),
          h('div.tf-kv.tf-kv--total', null, h('span', null, 'Client pays today'), vPay), h('div.tf-kv', null, h('span', null, 'You receive'), vGet))));
      box.appendChild(h('div.st-bar-lab', { 'aria-hidden': 'true' }, 'Length'));
      box.appendChild(ui.fillBar({ value: d.minutes, min: 30, max: lenMax, step: 30, label: 'Length', hideLabel: true, key: 'st-len', format: R.fmtDuration,
        onInput: function (v) { d.minutes = v; paint(); }, onChange: function (v) { save({ minutes: v }); } }));
      box.appendChild(priceLab);
      priceBar = ui.fillBar({ value: price, min: 50, max: priceMax, step: 50, label: 'Price', hideLabel: true, key: 'st-price', format: function (v) { return R.moneyShort(v * 100); },
        onInput: function (v) { d.priceCents = v * 100; paint(); },
        onChange: function (v) {
          save({ priceCents: v * 100 });
          /* the bar grows to A$5,000 once it is full, and comes back when the price drops well under A$2,000 */
          if ((priceMax === 2000 && v >= 2000) || (priceMax === 5000 && v < 1500)) { if (v < 1500) L.priceWide = null; draw(); }
        } });
      box.appendChild(priceBar);
      box.appendChild(h('div.tf-line.tf-line--between.st-ctl', null, h('span.st-lab', null, 'Sittings'),
        ui.stepper({ value: d.sittings, min: 1, max: 52, label: 'sittings', key: 'st-sit', onChange: function (v) { d.sittings = v; save({ sittings: v }); } })));
      box.appendChild(h('div.tf-line.tf-line--between.st-ctl', null,
        h('span.tf-grow', null, h('span.st-lab', null, 'Clients can book this without a quote'), h('span.tf-cap.st-block', null, 'They pick a free time and pay the deposit.')),
        ui.toggle({ checked: sv.bookNow, label: 'Clients can book this without a quote', key: 'st-booknow', onChange: function (on) { save({ bookNow: on }); } })));
      paint();
    }
    function signature() { var s = art(); return L.svc + JSON.stringify(TF.sel.service(L.svc)) + s.plan + s.depositPct; }
    function draw() { sig = signature(); redraw(body, build); }

    el.appendChild(head('Services', 'What you offer, how long it takes and what it costs.'));
    el.appendChild(chips); el.appendChild(body);
    L.syncs.push(function () { if (!TF.sel.service(L.svc)) L.svc = art().services[0].id; if (!own && signature() !== sig) draw(); });
    draw();
    return el;
  }

  /* ================================================================ 4. Deposit */
  function depositCard(L) {
    var el = card('deposit'), drag = null, pct = 25, live = null;
    var fig = h('div.st-pay-fig.tf-num'), kFee = h('span'), kDep = h('span'), vDep = h('span'), vFee = h('span'), vDay = h('span'), vGet = h('span');
    var legA = h('b'), legB = h('b'), note = h('div.st-dep-note');
    var grip = h('i.st-dep-grip');
    var bar = h('div.st-dep', { role: 'slider', tabindex: 0, 'aria-label': 'Deposit', 'aria-valuemin': R.DEPOSIT.min, 'aria-valuemax': R.DEPOSIT.max, 'data-key': 'st-dep' },
      h('div.st-dep-rest'), h('div.st-dep-on'), grip, h('i.st-dep-tick', { style: { left: R.DEPOSIT.min + '%' } }), h('i.st-dep-tick', { style: { left: R.DEPOSIT.max + '%' } }));
    function locked() { return R.depositLocked(art().plan); }
    function paint(roll) {
      roll = roll === true && !drag;
      var s = art(), p = live != null ? live : R.depositPct(s.plan, s.depositPct), q = R.quoteMoney({ priceCents: 80000, sittings: 1, plan: s.plan, depositPct: p });
      pct = p;
      bar.style.setProperty('--p', p + '%');
      bar.setAttribute('aria-valuenow', p); bar.setAttribute('aria-valuetext', p + '% deposit, ' + (100 - p) + '% on the day');
      legA.textContent = p + '%'; legB.textContent = (100 - p) + '%';
      var fee = q.depositPayment.clientFeeCents;
      setMoney(fig, q.depositPayment.clientTotalCents, roll);
      kDep.textContent = 'Deposit, ' + p + '%'; setMoney(vDep, q.depositCents, roll); setMoney(vFee, fee, roll);
      kFee.textContent = fee === 500 && q.depositCents * 0.034 < 500 ? 'Booking fee, A$5 minimum' : 'Booking fee, 3.4%';
      setMoney(vDay, q.balanceCents, roll); setMoney(vGet, q.depositPayment.netCents, roll);
    }
    function paintLock() {
      var lk = locked();
      bar.classList.toggle('is-locked', lk); scale.classList.toggle('is-locked', lk); bar.setAttribute('aria-disabled', lk ? 'true' : 'false');
      ui.clear(grip); if (lk) grip.appendChild(ui.icon('lock', 15));
      ui.clear(note);
      if (lk) { note.appendChild(h('span.tf-sub', null, 'Fixed at 25% on Free.')); note.appendChild(ui.button('Choose your own on Pro', { small: true, key: 'st-dep-pro', onClick: function () { L.jump('plan'); } })); }
      else note.appendChild(h('span.tf-sub', null, 'Drag the bar itself. 10% to 50%, in steps of 5.'));
    }
    function refuse() { bar.classList.remove('is-shake'); void bar.offsetWidth; bar.classList.add('is-shake'); note.classList.remove('is-flash'); void note.offsetWidth; note.classList.add('is-flash'); }
    function fromX(x) { var r = bar.getBoundingClientRect(); return clamp(Math.round((x - r.left) / r.width * 100 / R.DEPOSIT.step) * R.DEPOSIT.step, R.DEPOSIT.min, R.DEPOSIT.max); }
    function setLive(p) { if (p !== pct) { live = p; paint(); } }
    bar.addEventListener('pointerdown', function (e) {
      if (e.button) return;
      if (locked()) { refuse(); return; }
      drag = { x: e.clientX, moved: e.pointerType === 'mouse', from: pct }; L.dragging = true; bar.classList.add('is-dragging');
      try { bar.setPointerCapture(e.pointerId); } catch (err) { /* older engines */ }
      if (drag.moved) setLive(fromX(e.clientX));
    });
    bar.addEventListener('pointermove', function (e) {
      if (!drag) return;
      if (!drag.moved && Math.abs(e.clientX - drag.x) < 6) return;
      drag.moved = true; setLive(fromX(e.clientX));
    });
    function end(e) {
      if (!drag) return;
      if (!drag.moved && e.type === 'pointerup') setLive(fromX(e.clientX));
      var from = drag.from; drag = null; L.dragging = false; bar.classList.remove('is-dragging');
      if (live != null && live !== from) act(L, 'settings.depositPct', { pct: live });
      live = null; paint();
      if (L.dirty) { L.dirty = false; L.run(); }
    }
    bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end);
    bar.addEventListener('keydown', function (e) {
      var st = R.DEPOSIT.step, d = { ArrowRight: st, ArrowUp: st, ArrowLeft: -st, ArrowDown: -st }[e.key], v = null;
      if (d) v = pct + d; else if (e.key === 'Home') v = R.DEPOSIT.min; else if (e.key === 'End') v = R.DEPOSIT.max; else return;
      e.preventDefault();
      if (locked()) { refuse(); return; }
      v = clamp(v, R.DEPOSIT.min, R.DEPOSIT.max);
      if (v !== pct) { act(L, 'settings.depositPct', { pct: v }); paint(true); }
    });

    el.appendChild(head('Deposit', 'How much of the price holds the date.'));
    el.appendChild(h('div.st-pay', { 'aria-live': 'off' },
      h('div.st-pay-top', null, h('div.tf-over', null, 'Your client pays today'), fig, h('div.tf-cap', null, 'to hold an A$800 sitting')),
      h('div.st-pay-rows', null, h('div.tf-kv', null, kDep, vDep), h('div.tf-kv', null, kFee, vFee),
        h('div.tf-kv', null, h('span', null, 'Left for the day'), vDay), h('div.tf-kv.tf-kv--total', null, h('span', null, 'You receive today'), vGet))));
    el.appendChild(h('div.st-dep-leg', { 'aria-hidden': 'true' }, h('span', null, h('i.st-key.st-key--on'), 'Deposit ', legA), h('span', null, 'On the day ', legB, h('i.st-key.st-key--rest'))));
    var scale = h('div.st-dep-scale', { 'aria-hidden': 'true' }, h('span', { style: { left: R.DEPOSIT.min + '%' } }, R.DEPOSIT.min + '%'), h('span', { style: { left: R.DEPOSIT.max + '%' } }, R.DEPOSIT.max + '%'));
    el.appendChild(h('div.st-dep-wrap', null, bar, scale)); el.appendChild(note);
    L.syncs.push(function () { if (!drag) { paint(true); paintLock(); } });
    paint(); paintLock();
    return el;
  }

  /* ================================================================ 5. Reminders: the lock screen */
  function reminderList() {
    var st = TF.store.get(), a = st.artist, bal = R.payment(60000, a.plan).clientTotalCents, dep = R.payment(20000, a.plan).clientTotalCents, at = '10:00 am';
    try {
      var hs = TF.sel.sitting(st.story.hanaSittingId), m = hs && TF.sel.sittingMoney(hs);
      if (m && m.remainingCents > 0) { bal = m.payTotalCents; at = R.fmtTime(hs.start); }
      var pm = st.story.theoPlanId && TF.sel.planMoney(st.story.theoPlanId);
      if (pm && pm.payTodayCents) dep = pm.payTodayCents;
    } catch (e) { /* the sample figures above stand in */ }
    return [
      { key: 'balanceLink', title: 'Balance link', sub: '8:00 am on the morning of each sitting', time: '8:00', stamp: 'Morning of', when: 'The morning of the sitting',
        head: 'Balance ready', body: R.money(bal) + ' is ready to pay before your ' + at + ' sitting.' },
      { key: 'forms', title: 'Forms reminder', sub: 'The day before, if the forms are not signed', time: '9:00', stamp: 'Day before', when: 'The day before',
        head: 'Forms to sign', body: 'Tomorrow’s forms are not signed yet. It takes a minute.' },
      { key: 'quoteNudge', title: 'Quote nudge', sub: '24 hours after you send a quote', time: '3:10', stamp: 'After 24 h', when: 'A day after your quote',
        head: 'Quote held', body: 'Pay ' + R.money(dep) + ' by tomorrow to keep your date.' },
      { key: 'aftercare', title: 'Aftercare check-ins', sub: 'Through the six weeks of healing', time: '9:30', stamp: 'Day 3', when: 'Day 3 of healing',
        head: 'Healing check-in', body: 'Keep it clean and lightly moisturised. All good?' }
    ];
  }
  function remindersCard(L) {
    var el = card('reminders'), list = reminderList(), nodes = {}, toggles = {}, shown = null, tFocus = null, tSwap = null;
    var date = h('div.st-lock-date.st-lock-swap'), time = h('div.st-lock-time.st-lock-swap'), empty = h('div.st-lock-empty', null, ui.icon('bell', 20), h('span', null, 'No reminders on. You chase by hand.'));
    var stack = h('div.st-lock-stack'), count = h('p.tf-sub.st-rem-count', { role: 'status' });
    var lock = h('div.st-lock', { role: 'img', 'aria-label': 'Preview of your client’s lock screen' }, wall(), h('i.st-lock-island'), h('div.st-lock-padlock', null, ui.icon('lock', 14)), date, time, empty, stack, h('i.st-lock-home'));

    list.forEach(function (r) {
      var bodyEl = h('div.st-n-body'), n = h('div.st-n', null, h('div.st-n-clip', null, h('div.st-n-card', null,
        h('span.tf-notif-icon.st-n-icon', null, 'T'),
        h('div.st-n-main', null, h('div.st-n-head', null, h('span.tf-clip', null, r.head), h('time', null, r.stamp)), bodyEl))));
      bodyEl.textContent = r.body;
      nodes[r.key] = { el: n, body: bodyEl }; stack.appendChild(n);
    });

    function clock(r) {
      var key = r ? r.key : '';
      if (shown === key) return;
      var first = shown === null; shown = key;
      function put() { if (r) { date.textContent = r.when; time.textContent = r.time; } else rest(); }
      clearTimeout(tSwap);
      if (first || ui.reduced()) { lock.classList.remove('is-swap'); put(); return; }
      lock.classList.add('is-swap');
      tSwap = setTimeout(function () { put(); lock.classList.remove('is-swap'); }, 190);
    }
    /** At rest the lock screen is simply now: today's date and the time on the demo clock. */
    function rest() {
      var d = R.fmtDateLong(TF.now()), t = R.fmtTime(TF.now()).replace(/\s*[ap]m$/i, '');
      if (date.textContent !== d) date.textContent = d;
      if (time.textContent !== t) time.textContent = t;
    }
    function focus(key, on) {
      clearTimeout(tFocus);
      list.forEach(function (r) { nodes[r.key].el.classList.toggle('is-focus', on && r.key === key); nodes[r.key].el.classList.remove('is-new'); });
      var r = list.filter(function (x) { return x.key === key; })[0];
      if (on) {
        void nodes[key].el.offsetWidth; nodes[key].el.classList.add('is-new');
        lock.classList.add('has-focus'); clock(r);
        tFocus = setTimeout(function () { lock.classList.remove('has-focus'); nodes[key].el.classList.remove('is-focus'); clock(null); }, 2200);
      } else { lock.classList.remove('has-focus'); clock(null); }
    }
    function paint() {
      var rem = art().reminders, fresh = reminderList(), n = 0;
      fresh.forEach(function (r) {
        var on = !!rem[r.key]; if (on) n++;
        nodes[r.key].el.classList.toggle('is-on', on);
        if (nodes[r.key].body.textContent !== r.body) nodes[r.key].body.textContent = r.body;
        toggles[r.key].setAttribute('aria-checked', on ? 'true' : 'false');
      });
      list = fresh;
      if (shown === '' && !lock.classList.contains('is-swap')) rest();
      lock.classList.toggle('is-empty', n === 0);
      count.textContent = n === 0 ? 'All off. Nothing is sent for you.' : n + ' of ' + list.length + ' on. Tattoi sends these so you never have to chase.';
    }

    el.appendChild(head('Reminders', 'Flip a switch and watch your client’s lock screen.'));
    el.appendChild(lock);
    var rows = h('div.st-rem-rows');
    list.forEach(function (r) {
      var t = toggles[r.key] = ui.toggle({ checked: false, label: r.title, key: 'st-rem-' + r.key, onChange: function (on) { act(L, 'settings.reminder', { key: r.key, on: on }); paint(); focus(r.key, on); } });
      rows.appendChild(h('div.st-rem-row', { onclick: function (e) { if (e.target !== t) t.click(); } },
        h('span.tf-grow', null, h('span.st-lab', null, r.title), h('span.tf-cap.st-block', null, r.sub)), t));
    });
    el.appendChild(rows); el.appendChild(count);
    L.syncs.push(paint);
    var tTick = setInterval(function () { if (shown === '' && !lock.classList.contains('is-swap')) rest(); }, 15000);
    L.cleanups.push(function () { clearTimeout(tFocus); clearTimeout(tSwap); clearInterval(tTick); });
    clock(null); paint();
    return el;
  }

  /* ================================================================ 6. Wallpaper */
  function wallpaperCard(L) {
    var el = card('wallpaper'), btns = {}, grid = h('div.st-walls', { role: 'group', 'aria-label': 'Wallpaper' });
    TF.store.WALLS.forEach(function (w) {
      var b = btns[w] = h('button.st-wall', { 'data-wall': w, 'data-key': 'st-wall-' + w, 'aria-pressed': 'false', onclick: function () { if (art().wallpaper !== w) act(L, 'settings.wallpaper', { wallpaper: w }); } },
        h('span.st-wall-screen', null, wall(), h('span.st-wall-time', { 'aria-hidden': 'true' }, '9:41'), h('span.st-wall-glass', { 'aria-hidden': 'true' }, h('i'), h('b')), h('span.st-wall-slide', { 'aria-hidden': 'true' }, h('i')),
          h('span.st-wall-tick', { 'aria-hidden': 'true' }, ui.icon('check', 14))),
        h('span.st-wall-name', null, WALL_NAMES[w] || w));
      grid.appendChild(b);
    });
    function paint() { var cur = art().wallpaper; TF.store.WALLS.forEach(function (w) { btns[w].setAttribute('aria-pressed', w === cur ? 'true' : 'false'); }); }
    el.appendChild(head('Wallpaper', 'Tap one. The whole app changes at once.'));
    el.appendChild(grid);
    L.syncs.push(paint); paint();
    return el;
  }

  /* ================================================================ 7. Your plan */
  function ownPlan(L, box) {
    var s = art(), facts = null;
    try { facts = TF.sel.moneyFacts(); } catch (e) { facts = null; }
    if (L.takings == null) L.takings = clamp(Math.round(((facts && facts.monthTakingsCents) || 400000) / 25000) * 250, 0, 12000);
    var rows = {}, cap = h('p.tf-sub');
    var defs = [['free', 'Free', '2% of each payment'], ['pro', 'Pro', 'A$99 a month, no fee'], ['studio', 'Studio', 'A$499 a month, up to 10 artists']];
    function paint() {
      var c = R.planCosts(L.takings * 100);
      defs.forEach(function (d) { rows[d[0]].cost.textContent = R.money(c[d[0]]); rows[d[0]].el.classList.toggle('is-best', c.cheapest === d[0]); rows[d[0]].best.style.display = c.cheapest === d[0] ? '' : 'none'; });
      cap.textContent = c.cheapest === 'free' ? 'Free costs less until you take ' + R.moneyShort(c.crossoverCents) + ' a month.' : 'Pro saves you ' + R.money(c.savingCents) + ' a month at this level.';
    }
    box.appendChild(head('Your plan', 'You are on ' + R.PLANS[s.plan].label + '. Drag your monthly takings to compare.'));
    box.appendChild(ui.fillBar({ value: L.takings, min: 0, max: 12000, step: 250, label: 'Takings a month', key: 'st-takings', format: function (v) { return R.moneyShort(v * 100); },
      ticks: [{ value: R.CROSSOVER_CENTS / 100, label: R.moneyShort(R.CROSSOVER_CENTS) }], onInput: function (v) { L.takings = v; paint(); } }));
    var list = h('div.st-plans');
    defs.forEach(function (d) {
      var r = rows[d[0]] = { cost: h('b.tf-num'), best: h('span.st-plan-best', null, 'Costs least') };
      var trail = s.plan === d[0] ? ui.status('paid', 'Your plan') : ui.button('Switch', { small: true, key: 'st-plan-' + d[0], label: 'Switch to ' + d[1], onClick: function () {
        var was = R.PLANS[art().plan].label, res = act(L, 'settings.plan', { plan: d[0] });
        if (res.ok && res.undo) ui.undoPill('You are on ' + d[1], res.undo, { undone: 'Back on ' + was });
      } });
      r.el = h('div.st-plan' + (s.plan === d[0] ? '.is-current' : ''), null, h('div.tf-grow', null, h('div.st-plan-name', null, h('span', null, d[1]), r.best), h('div.tf-cap', null, d[2])),
        h('div.st-plan-cost', null, r.cost, h('span.tf-cap', null, 'a month')), trail);
      list.appendChild(r.el);
    });
    box.appendChild(list); box.appendChild(cap);
    paint();
  }
  function planCard(L) {
    var holder = h('div.st-plan-holder', { id: 'st-plan' }), sig = '';
    function signature() { var f = null; try { f = TF.sel.moneyFacts(); } catch (e) { f = null; } return art().plan + ':' + (f ? f.monthTakingsCents : ''); }
    function build(box) {
      var made = null;
      if (TF.parts && typeof TF.parts.planCard === 'function') { try { made = TF.parts.planCard({ key: 'settings-plan' }); } catch (e) { made = null; } }
      if (made && made.nodeType) box.appendChild(made);
      else { var own = h('section.tf-card.st-card'); ownPlan(L, own); box.appendChild(own); }
    }
    function draw() { sig = signature(); redraw(holder, build); }
    L.syncs.push(function () { if (signature() !== sig) draw(); });
    draw();
    return holder;
  }

  /* ================================================================ 8. Account, Privacy, Terms, Sign out */
  var INFO = {
    account: { title: 'Account', icon: 'user' }, privacy: { title: 'Privacy', icon: 'shield' }, terms: { title: 'Terms', icon: 'note' }, signout: { title: 'Sign out', icon: 'out' }
  };
  function lastCard() {
    var el = h('section.tf-card.st-card.st-last', { id: 'st-more' });
    ['account', 'privacy', 'terms', 'signout'].forEach(function (k) {
      el.appendChild(ui.row({ lead: h('span.st-last-icon', null, ui.icon(INFO[k].icon, 20)), title: INFO[k].title, chevron: true, key: 'st-info-' + k, onClick: function () { TF.sheets.open('settings-info', { tab: k }); } }));
    });
    return el;
  }
  function para(title, text) { return h('div.tf-stack.tf-stack--tight', null, h('h3.st-info-h', null, title), h('p.tf-sub', null, text)); }
  TF.sheets.register('settings-info', {
    title: function (p) { return (INFO[p && p.tab] || INFO.account).title; },
    render: function (el, params, ctx) {
      var a = art(), tab = INFO[params && params.tab] ? params.tab : 'account';
      if (tab === 'account') {
        el.appendChild(h('div.tf-line', null, ui.avatar(a, { size: 56 }), h('div.tf-grow', null, h('div.tf-h', null, a.name), h('div.tf-sub', null, a.business + ', ' + a.city))));
        el.appendChild(ui.card(ui.kv('Handle', '@' + a.handle), ui.kv('Booking link', 'tattoi.app/' + a.linkName), ui.kv('Studio', a.address), ui.kv('Plan', R.PLANS[a.plan].label),
          ui.kv('Deposit', R.depositPct(a.plan, a.depositPct) + '%')));
        el.appendChild(h('p.tf-sub', null, 'Clients reach you through your booking link. They never need a password.'));
      } else if (tab === 'privacy') {
        el.appendChild(para('What clients share', 'A name, an email, a date of birth to confirm they are 18 or over, and their idea. A phone number only if they ask for text reminders.'));
        el.appendChild(para('Health answers', 'The five medical answers on the forms are shown to you for the sitting they belong to, and nowhere else.'));
        el.appendChild(para('Photos', 'Reference photos stay between you and your client. Healed work is shared only when they switch on photo sharing.'));
        el.appendChild(para('Payments', 'Card details go to the payment provider. Tattoi never sees or stores them.'));
      } else if (tab === 'terms') {
        el.appendChild(para('Deposits', 'A deposit holds the date and comes off the price. It is not refundable, unless you cancel, in which case the client gets back everything they paid, booking fee included.'));
        el.appendChild(para('Fees', 'Clients pay a booking fee of 3.4% (minimum A$5.00) on each payment, shown before they pay. On Free you pay 2% of each payment you receive. Pro and Studio have no fee.'));
        el.appendChild(para('Quotes', 'A quote holds its dates for 48 hours. After that the dates are released and you can quote again.'));
        el.appendChild(para('Who can book', 'Clients must be 18 or over and accept the booking terms before sending a request.'));
      } else {
        el.appendChild(h('p', null, 'Signing out takes you to your public booking page, the way a new visitor sees it.'));
        el.appendChild(h('p.tf-sub', null, 'Your sample data stays as it is. Come back as Jess from the Demo controls.'));
        el.appendChild(ui.button('Sign out', { kind: 'primary', big: true, key: 'st-signout', onClick: function () { ctx.close(); TF.store.act('demo.persona', { persona: 'visitor' }); } }));
        el.appendChild(ui.button('Stay signed in', { kind: 'quiet', block: true, onClick: function () { ctx.close(); } }));
      }
    }
  });

  /* ================================================================ the screen */
  TF.screens.register('settings', {
    roles: ['artist'],
    render: function (el, params, ctx) {
      var L = ctx.local;
      L.syncs = []; L.cleanups = []; L.dragging = false; L.dirty = false;
      L.run = function () { L.syncs.forEach(function (f) { f(); }); };
      L.jump = function (id) {
        var n = el.querySelector('#st-' + id); if (!n) return;
        var top = n.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 64;
        if (el.scrollTo && !ui.reduced()) el.scrollTo({ top: top, behavior: 'smooth' }); else el.scrollTop = top;
      };
      L.savedEl = h('div.st-saved', { role: 'status' }, ui.icon('check', 16), h('span'));
      el.appendChild(h('div.st-saved-anchor', null, L.savedEl));
      el.appendChild(ui.topBar({ back: true, align: 'left' }));
      el.appendChild(ui.figure('Settings', 'Everything saves as you touch it.', { small: true }));
      el.appendChild(h('div.tf-hscroll.st-jump', { 'data-keep-scroll': 'st-jump', role: 'group', 'aria-label': 'Jump to' },
        [['booking', 'Booking page'], ['hours', 'Hours'], ['services', 'Services'], ['deposit', 'Deposit'], ['reminders', 'Reminders'], ['wallpaper', 'Wallpaper'], ['plan', 'Your plan']].map(function (j) {
          var c = ui.chip(j[1], { key: 'st-jump-' + j[0], onClick: function () { L.jump(j[0]); } }); c.removeAttribute('aria-pressed'); return c;
        })));
      el.appendChild(bookingCard(L));
      el.appendChild(hoursCard(L));
      el.appendChild(servicesCard(L));
      el.appendChild(depositCard(L));
      el.appendChild(remindersCard(L));
      el.appendChild(wallpaperCard(L));
      el.appendChild(planCard(L));
      el.appendChild(lastCard());
      if (params && params.id) setTimeout(function () { L.jump(params.id); }, 60);
    },
    onState: function (state, el, ctx) {
      var L = ctx.local;
      if (!L.syncs) return;
      if (L.dragging) { L.dirty = true; return; }
      L.run();
    },
    onLeave: function (el, ctx) { clearTimeout(ctx.local.savedT); (ctx.local.cleanups || []).forEach(function (f) { f(); }); }
  });
})();
