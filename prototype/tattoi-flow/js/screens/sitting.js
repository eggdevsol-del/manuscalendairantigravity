/* Tattoi Flow: the Sitting sheet, the Now card, Move and More (cancel, refund, no-show).
   Sheets: 'sitting' { id }, 'move' { id, start? }, 'sitting-more' { id, mode? 'refund'|'keep'|'noshow' }.
   Shared part: TF.parts.nowCard({ sittingId?, header? }) -> node or null (used by Home; with no sittingId it picks
   whoever is in the chair, then who is next today, then today's finished sitting). */
(function () {
  'use strict';
  var TF = window.TF, ui = TF.ui, h = ui.h, R = TF.rules, sel = TF.sel;
  var MIN = 60000, DAY = 86400000;
  var cardUi = {};          // per sitting: which panel of the Now card is open ('adjust' | 'cash' | null)
  var lastPhase = {};       // per sitting: the phase drawn last, so a change can animate in once
  var lastStep = {};        // per sitting: the tracker step drawn last
  var STEMS = [/allerg|latex/i, /blood|haemo|hemo|thinn/i, /faint|dizz/i, /sensitiv|skin|eczema|psoria|keloid/i, /medic/i, /epilep|seizure/i, /diabet/i, /heart|pacemaker/i, /pregnan|breastfeed/i];
  var REASONS = ['Unwell', 'Studio closed', 'Client asked', 'Double booked'];

  /* ---------------------------------------------------------------- reading one sitting */
  function act(name, payload) { return TF.store.act(name, payload); }
  function nb(text) { return String(text).replace(/ /g, '\u00a0'); }
  function lower(text) { return text.charAt(0).toLowerCase() + text.slice(1); }
  function possessive(name) { return name + (/s$/i.test(name) ? '’' : '’s'); }
  function depositOf(s) { return Math.min(s.paidCents, s.depositCents); }
  function balancePayment(s) {
    var list = TF.store.get().payments.filter(function (p) { return p.type === 'balance' && !p.refundedAt && p.sittingIds && p.sittingIds.indexOf(s.id) >= 0; });
    return list[list.length - 1] || null;
  }
  function slotIsFree(start, minutes) {
    var end = start + minutes * MIN;
    return !sel.sittingsOn(start).some(function (x) { return x.start < end && x.start + x.minutes * MIN > start; }) &&
      !sel.openOffers().some(function (o) { return o.start < end && o.start + o.minutes * MIN > start; });
  }
  /** Everything the sheet and the card need to know about a sitting, in one place. */
  function read(s) {
    var t = TF.now(), c = sel.client(s.clientId), m = sel.sittingMoney(s), end = s.start + s.minutes * MIN, today = R.sameDay(s.start, t), phase;
    if (s.status === 'pending') phase = 'pending';
    else if (s.status === 'cancelled') phase = 'cancelled';
    else if (s.status === 'no-show') phase = 'noshow';
    else if (s.status === 'completed') phase = m.remainingCents ? 'owing' : 'paid';
    else if (s.arrivedAt) phase = 'chair';
    else if (t >= s.start) phase = today ? 'due' : 'missed';
    else phase = today ? 'today' : 'ahead';
    return { s: s, c: c, m: m, t: t, end: end, today: today, phase: phase, plan: sel.plan(s.planId) };
  }
  function range(start, minutes) { return nb(R.fmtTime(start)) + ' to ' + nb(R.fmtTime(start + minutes * MIN)); }   // a time never breaks before its am or pm
  function dateLine(s, t) { return R.fmtDay(s.start, t) + ', ' + range(s.start, s.minutes); }
  function sittingLine(s) { return s.total > 1 ? s.serviceName + ', ' + nb('sitting ' + s.index + ' of ' + s.total) : s.serviceName; }
  function goneText(i) {
    var s = i.s, x = s.cancel || {};
    if (i.phase === 'noshow') return depositOf(s) ? 'You kept the ' + R.moneyShort(depositOf(s)) + ' deposit.' : 'Nothing had been paid.';
    if (x.mode === 'refund' && x.refundCents) return R.money(x.refundCents) + ' went back to ' + i.c.first + ', booking fee included.';
    if (depositOf(s)) return 'You kept the ' + R.moneyShort(depositOf(s)) + ' deposit.';
    return 'Nothing had been paid.';
  }
  function fillTime(start) {
    TF.sheets.closeAll();
    TF.sheets.open('fill-day', { day: R.dayKey(start), start: start });
  }
  function fillButton(start, minutes, key) {
    var worth = R.fillWorth(minutes, TF.store.get().artist.services);
    return ui.button(worth ? 'Fill this time, worth ' + R.moneyShort(worth) : 'Fill this time', { kind: 'primary', big: true, key: key, onClick: function () { fillTime(start); } });
  }

  /* ---------------------------------------------------------------- the Now card */
  function chairNumbers(s, t) {
    var total = s.minutes * MIN, left = Math.round((s.start + total - t) / MIN), inMin = Math.max(0, Math.round((t - s.arrivedAt) / MIN));
    return { p: Math.max(.02, Math.min(1, (t - s.start) / total)), inText: R.fmtDuration(inMin) + ' in the chair',
      leftText: left > 0 ? 'Ends ' + R.fmtTime(s.start + total) : left > -1 ? 'Time is up' : R.fmtDuration(-left) + ' over', over: left <= 0 };
  }
  function paintChair(node, s, t) {
    var n = chairNumbers(s, t);
    node.querySelector('.sit-prog-bar').style.width = (n.p * 100) + '%';
    node.querySelector('.sit-prog-in').textContent = n.inText;
    node.querySelector('.sit-prog-left').textContent = n.leftText;
    node.classList.toggle('is-over', n.over);
    node.setAttribute('aria-valuenow', Math.round(n.p * 100));
    node.setAttribute('aria-valuetext', n.inText + ', ' + n.leftText);
  }
  /* one quiet ticker keeps every visible "in the chair" bar honest between store changes */
  var ticker = null;
  function tick() {
    var nodes = document.querySelectorAll('.sit-prog[data-sit]');
    if (!nodes.length) { clearInterval(ticker); ticker = null; return; }
    [].forEach.call(nodes, function (n) { var s = sel.sitting(n.getAttribute('data-sit')); if (s && s.arrivedAt) paintChair(n, s, TF.now()); });
  }
  function chairBar(s, t) {
    var node = h('div.sit-prog', { 'data-sit': s.id, role: 'progressbar', 'aria-label': 'Time in the chair', 'aria-valuemin': 0, 'aria-valuemax': 100 },
      h('div.sit-prog-text', null, h('span.sit-prog-in'), h('span.sit-prog-left')), h('div.sit-prog-track', null, h('div.sit-prog-bar')));
    paintChair(node, s, t);
    if (!ticker) ticker = setInterval(tick, 1000);
    return node;
  }

  function tracker(i) {
    var s = i.s, tr = sel.tracker(s.id), prev = lastStep[s.id], fresh = prev != null && tr.step > prev;
    lastStep[s.id] = tr.step;
    function stamp(at) { return R.sameDay(at, i.t) ? R.fmtTime(at) : R.fmtDate(at); }
    function sub(n, at, waiting) { return tr.step >= n && at ? stamp(at) : waiting; }
    return ui.steps({ labels: ['Sent', 'Seen', tr.cash ? 'Paid in cash' : 'Paid'], current: tr.step, fresh: fresh ? tr.step - 1 : null,
      subs: [sub(1, tr.sentAt, 'Not sent'), sub(2, tr.seenAt, tr.step >= 3 ? '' : 'Not yet'), sub(3, tr.paidAt, 'Waiting')],
      label: 'Balance request: ' + ['not sent', 'sent', 'seen', tr.cash ? 'paid in cash' : 'paid'][tr.step] });
  }
  /** The one thing to know at the chair: allergy and medical tags, yes answers on the form, then the latest note. */
  function chairLine(i) {
    var c = i.c, s = i.s, tags = (c.tags || []).filter(function (x) { return STEMS.some(function (re) { return re.test(x); }); });
    var text = tags.join(' '), flags = (s.forms && s.forms.flags ? s.forms.flags : []).filter(function (f) { return !STEMS.some(function (re) { return re.test(f) && re.test(text); }); });
    if (!tags.length && !flags.length) return null;
    var note = c.notes && c.notes.length ? c.notes.slice().sort(function (a, b) { return b.at - a.at; })[0] : null;
    var parts = tags.concat(flags.map(function (f) { return 'Form: yes to ' + lower(f); }));
    if (note) parts.push(note.text.replace(/\.$/, ''));
    return h('button.sit-chairline', { 'data-key': 'sit-chairline:' + s.id, 'aria-label': 'Know before you start: ' + parts.join('. ') + '. Open ' + possessive(c.first) + ' sitting',
      onclick: function () { TF.store.act('ui.set', { key: 'flagSeen:' + s.id, value: true }); TF.sheets.open('sitting', { id: s.id }); } },
      h('i.tf-dot.tf-dot--attention', { 'aria-hidden': 'true' }), h('span', null, parts.join('. ')));
  }

  /* a panel that has just opened is brought fully into view, so nobody has to go looking for it */
  function showPanel(id) {
    requestAnimationFrame(function () {
      var list = document.querySelectorAll('.sit-now[data-sitting="' + id + '"] .sit-panel'), panel = null;
      [].forEach.call(list, function (n) { if (!panel || n.closest('.tf-sheet')) panel = n; });
      if (panel) panel.scrollIntoView({ block: 'nearest', behavior: ui.reduced() ? 'auto' : 'smooth' });
    });
  }
  function panelChip(s, id, label, icon, refresh) {
    var st = cardUi[s.id] || (cardUi[s.id] = {}), on = st.panel === id;
    var b = ui.chip(label, { on: on, icon: icon, key: 'sit-' + id + ':' + s.id, onClick: function () { st.panel = on ? null : id; refresh(); if (!on) showPanel(s.id); } });
    b.classList.add('sit-panel-chip');
    b.setAttribute('aria-expanded', on ? 'true' : 'false');
    return b;
  }
  function cashPanel(i) {
    var s = i.s, due = i.m.remainingCents;
    return h('div.sit-panel', null,
      h('p.tf-sub', null, i.c.first + ' pays you ' + R.money(due) + ' by hand. No booking fee and no plan fee on cash.'),
      ui.slideBar({ label: 'Slide to record ' + R.moneyShort(due) + ' in cash', doneLabel: 'Recorded', key: 'sit-cash-slide:' + s.id,
        undo: R.moneyShort(due) + ' cash recorded',
        onConfirm: function () { var r = act('sitting.cash', { sittingId: s.id }); if (r.ok) (cardUi[s.id] || {}).panel = null; return r; } }));
  }
  function adjustPanel(i) {
    var s = i.s, step = 5000, min = Math.ceil(Math.max(s.paidCents, step) / step) * step;
    var max = Math.max(200000, Math.ceil(s.priceCents * 1.5 / 50000) * 50000);
    var collect = h('span.tf-num', null, R.money(i.m.remainingCents)), pays = h('span.tf-num', null, R.money(i.m.payTotalCents));
    var bar = ui.fillBar({ value: Math.min(max, Math.max(min, s.priceCents)), min: min, max: max, step: step, steps: true, label: 'Total', format: R.moneyShort, key: 'sit-total:' + s.id,
      onInput: function (v) { var rem = Math.max(0, v - s.paidCents); collect.textContent = R.money(rem); pays.textContent = R.money(rem + (rem ? R.clientFee(rem) : 0)); },
      onChange: function (v) {
        var r = act('sitting.adjust', { sittingId: s.id, priceCents: v });
        if (r.ok && r.undo) ui.undoPill('Total is now ' + R.moneyShort(v), r.undo); else if (!r.ok) ui.toast(r.error, { tone: 'attention' });
      } });
    return h('div.sit-panel', null,
      h('div.tf-line.tf-line--between', null,
        h('span.tf-grow', null, h('span.sit-panel-title', null, 'Add an hour, ' + R.moneyShort(Math.round(s.priceCents / s.minutes * 60 / 100) * 100)), h('span.tf-cap', { style: 'display:block' }, 'Booked for ' + R.fmtDuration(s.minutes) + ', to ' + R.fmtTime(s.start + s.minutes * MIN))),
        ui.button('Add', { small: true, icon: 'plus', kind: i.t > s.start + s.minutes * MIN ? 'primary' : null, label: 'Add an hour', key: 'sit-hour:' + s.id, onClick: function () {
          var r = act('sitting.adjust', { sittingId: s.id, addMinutes: 60 });
          if (r.ok && r.undo) ui.undoPill('Hour added, ' + R.moneyShort(r.remainingCents) + ' due', r.undo); else if (!r.ok) ui.toast(r.error, { tone: 'attention' });
        } })),
      bar,
      h('div.sit-panel-lines', null, ui.kv('To collect', collect), ui.kv(i.c.first + ' pays, with the booking fee', pays)));
  }

  function cardBody(i, o, refresh) {
    var s = i.s, c = i.c, m = i.m, t = i.t, st = cardUi[s.id] || (cardUi[s.id] = {}), kids = [], over, tone = null;
    function open(mode) { TF.sheets.open('sitting-more', { id: s.id, mode: mode }); }
    if (i.phase === 'pending') {
      var plan = i.plan, pm = plan && sel.planMoney(plan.id), nudged = plan && plan.nudgedAt && t - plan.nudgedAt < 3600000;
      over = 'Waiting for the deposit'; tone = 'waiting';
      kids.push(h('p.sit-now-title', null, c.first + ' has not paid yet'));
      if (pm && plan.status === 'pending') {
        kids.push(h('p.tf-sub', null, R.money(pm.payTodayCents) + ' holds ' + (pm.sittings > 1 ? 'all ' + pm.sittings + ' dates' : 'the date') + '. The quote lapses ' + R.fmtDayTime(plan.lapsesAt, t).replace(/^To/, 'to') + '.'));
        kids.push(nudged ? ui.status('paid', 'Reminder sent ' + R.fmtAgo(plan.nudgedAt, t))
          : ui.button('Send ' + c.first + ' a reminder', { block: true, icon: 'bell', key: 'sit-qnudge:' + s.id, onClick: function () { var r = act('quote.nudge', { planId: plan.id }); ui.toast(r.ok ? 'Reminder sent to ' + c.first : r.error, { tone: r.ok ? 'paid' : 'attention' }); } }));
      }
    } else if (i.phase === 'ahead') {
      over = 'Coming up';
      var days = R.dayDiff(s.start, t), art = TF.store.get().artist;
      kids.push(h('p.sit-now-title', null, days === 1 ? 'Tomorrow at ' + R.fmtTime(s.start) : 'In ' + days + ' days'));
      kids.push(h('p.tf-sub', null, m.remainingCents && art.reminders.balanceLink
        ? c.first + ' gets the ' + R.moneyShort(m.remainingCents) + ' balance link at 8:00 am that morning. Arrived and Finish show here on the day.'
        : 'Arrived and Finish show here on the day.'));
    } else if (i.phase === 'missed') {
      var kept = depositOf(s), ago = R.dayDiff(s.start, t);
      over = 'Missed'; tone = 'attention';
      kids.push(h('p.sit-now-title', null, c.first + ' was due ' + (ago === -1 ? 'yesterday' : 'on ' + R.fmtDate(s.start)) + ' at ' + nb(R.fmtTime(s.start))));
      kids.push(h('p.tf-sub', null, c.first + ' was never marked as arrived. Record the no-show' + (kept ? ' and the deposit stays with you' : '') + ', or give the sitting a new time.'));
      kids.push(ui.button(kept ? h('span', null, 'No-show, keep the ' + nb(R.moneyShort(kept)), h('span.sit-roomy', null, ' deposit')) : 'Mark as a no-show', { kind: 'primary', big: true, key: 'sit-noshow:' + s.id, label: kept ? 'No-show, keep the ' + R.moneyShort(kept) + ' deposit' : null, onClick: function () { open('noshow'); } }));
      kids.push(ui.button('Move it instead', { kind: 'quiet', block: true, icon: 'move', key: 'sit-missed-move:' + s.id, onClick: function () { TF.sheets.open('move', { id: s.id }); } }));
    } else if (i.phase === 'today' || i.phase === 'due') {
      var late = i.phase === 'due';
      over = late ? 'Due now' : 'Next up, ' + R.fmtTime(s.start); tone = late ? 'attention' : null;
      /* the big figure above already counts down: this line says what it cannot (forms, and the money) */
      var signed = !!s.forms.signedAt;
      kids.push(h('p.sit-now-title', null, late ? c.first + ' was due at ' + nb(R.fmtTime(s.start)) : (signed ? 'Forms signed' : 'Forms not signed yet') + '. ' + (m.remainingCents ? nb(R.moneyShort(m.remainingCents)) + ' to collect' : 'Paid in full')));
      kids.push(ui.button(late ? c.first + ' has arrived' : 'Arrived', { kind: 'primary', big: true, icon: 'check', key: 'sit-arrive:' + s.id, onClick: function () {
        var r = act('sitting.arrive', { sittingId: s.id });
        if (r.ok && r.undo) ui.undoPill(c.first + ' is in the chair', r.undo, { undone: 'Arrival taken back' }); else if (!r.ok) ui.toast(r.error, { tone: 'attention' });
      } }));
      if (late) {
        kids.push(h('div.sit-now-chips', null,
          ui.button('No-show', { small: true, key: 'sit-noshow:' + s.id, onClick: function () { open('noshow'); } }),
          h('span.tf-cap', null, depositOf(s) ? 'You would keep the ' + R.moneyShort(depositOf(s)) + ' deposit' : 'Nothing has been paid')));
      }
    } else if (i.phase === 'chair') {
      over = 'In the chair'; tone = 'accent';
      kids.push(chairBar(s, t));
      /* with the cash panel open there is one slide on the card, not two that look alike */
      if (st.panel === 'cash' && m.remainingCents) kids.push(h('button.sit-instead', { 'data-key': 'sit-instead:' + s.id, onclick: function () { st.panel = null; refresh(); } }, ui.icon('link', 18), h('span', null, 'Request by link instead'), ui.icon('forward', 16)));
      else kids.push(ui.slideBar({ label: m.remainingCents ? 'Slide to finish, request ' + R.moneyShort(m.remainingCents) : 'Slide to finish', doneLabel: m.remainingCents ? 'Requested' : 'Finished',
        key: 'sit-finish:' + s.id, ariaLabel: m.remainingCents ? 'Finish the sitting and request ' + R.money(m.remainingCents) + ' from ' + c.first : 'Finish the sitting',
        undo: m.remainingCents ? R.money(m.payTotalCents) + ' requested' : 'Finished, all paid',
        onConfirm: function () { var r = act('sitting.finish', { sittingId: s.id }); if (r.ok) st.panel = null; return r; } }));
      var chips = [panelChip(s, 'adjust', 'Adjust', 'edit', refresh)];
      if (m.remainingCents) chips.push(panelChip(s, 'cash', 'Paid in cash', 'cash', refresh));
      else chips.push(ui.status('paid', s.cash ? 'Paid in cash' : 'Paid in full'));
      kids.push(h('div.sit-now-chips.sit-now-chips--pair', null, chips));
      if (st.panel === 'adjust') kids.push(adjustPanel(i));
      else if (st.panel === 'cash' && m.remainingCents) kids.push(cashPanel(i));
    } else if (i.phase === 'owing') {
      over = 'Balance requested'; tone = 'waiting';
      kids.push(tracker(i));
      kids.push(h('p.tf-sub', null, c.first + ' pays ' + R.money(m.payTotalCents) + ' with the booking fee. You receive ' + R.money(m.netCents) + '.'));
      var sent = s.request && t - s.request.sentAt < 60000;
      kids.push(h('div.sit-now-chips.sit-now-chips--pair', null, panelChip(s, 'cash', 'Paid in cash', 'cash', refresh),
        sent ? ui.status('paid', 'Link sent ' + R.fmtTime(s.request.sentAt))
          : ui.button('Send again', { small: true, icon: 'send', key: 'sit-resend:' + s.id, onClick: function () { var r = act('sitting.resend', { sittingId: s.id }); if (r.ok && r.undo) ui.undoPill('Payment link sent to ' + c.first + ' again', r.undo, { ms: 8000 }); else ui.toast(r.ok ? 'Payment link sent to ' + c.first + ' again' : r.error, { tone: r.ok ? 'paid' : 'attention' }); } })));
      if (st.panel === 'cash') kids.push(cashPanel(i));
    } else if (i.phase === 'paid') {
      over = 'Paid'; tone = 'paid';
      var pay = balancePayment(s);
      if (s.request) kids.push(tracker(i));
      kids.push(h('p.tf-sub', null, s.cash ? R.money(pay ? pay.baseCents : m.priceCents - s.depositCents) + ' taken in cash. No fees.'
        : pay ? 'You receive ' + R.money(pay.netCents) + (pay.payoutAt ? '. It lands ' + R.fmtDay(pay.payoutAt, t).replace(/^To/, 'to') : '') + '.'
          : R.moneyShort(m.priceCents) + ' paid in full.'));
    } else {
      over = i.phase === 'noshow' ? 'No-show' : 'Cancelled'; tone = 'attention';
      var x = s.cancel || {}, when = x.at ? (i.phase === 'noshow' ? 'Marked ' : 'Cancelled ') + lower(R.fmtDayTime(x.at, t)) + (x.reason && i.phase !== 'noshow' ? '. Reason: ' + lower(x.reason) : '') + '.' : null;
      if (i.end > t && slotIsFree(s.start, s.minutes)) {
        kids.push(h('p.sit-now-title', null, 'This time is open again'));
        kids.push(h('p.tf-sub', null, dateLine(s, t) + '.' + (when ? ' ' + when : '')));
        kids.push(fillButton(s.start, s.minutes, 'sit-fill:' + s.id));
      } else {
        kids.push(h('p.sit-now-title', null, i.end > t ? 'The time has been filled' : 'Nothing more to do'));
        if (when) kids.push(h('p.tf-sub', null, when));
      }
    }
    return { over: over, tone: tone, kids: kids };
  }

  var thumbs = {};         // photo nodes are kept, so a re-render never shows an empty box
  function thumb(s) {
    var k = s.id + ':' + s.photo;
    return thumbs[k] || (thumbs[k] = h('span.sit-now-thumb', null, ui.img(s.photo, { alt: '', eager: true })));
  }
  /** The Now card. o: { sittingId, header (photo, name and a way into the Sitting sheet: for Home) } */
  function nowCard(o) {
    if (typeof o === 'string') o = { sittingId: o };
    o = o || {};
    var s = o.sittingId ? sel.sitting(o.sittingId) : pickSitting();
    if (!s) return null;
    if (o.header == null) o.header = true;
    var i = read(s), refresh = o.rerender || function () { TF.router.refresh(); };
    var body = cardBody(i, o, refresh), fresh = lastPhase[s.id] != null && lastPhase[s.id] !== i.phase;
    lastPhase[s.id] = i.phase;
    var head = null;
    if (o.header) {
      head = h('button.sit-now-head', { 'data-key': 'sit-open:' + s.id, 'aria-label': 'Open ' + possessive(i.c.first) + ' sitting', onclick: function () { TF.sheets.open('sitting', { id: s.id }); } },
        thumb(s),
        h('span.tf-grow', null, h('span.sit-now-name.tf-clip', { style: 'display:block' }, i.c.name), h('span.tf-cap.tf-clip', { style: 'display:block' }, (s.total > 1 ? 'Sitting ' + s.index + ' of ' + s.total + ', ' : s.serviceName + ', ') + R.fmtRange(s.start, s.minutes))),
        ui.icon('forward', 18));
    }
    var know = o.header && (i.phase === 'today' || i.phase === 'due' || i.phase === 'chair') ? chairLine(i) : null;
    return h('section.tf-card.sit-now.sit-now--' + i.phase + (fresh ? '.is-fresh' : ''), { 'aria-label': 'Now: ' + i.c.first + ', ' + body.over, 'data-sitting': s.id },
      head, know, h('div.sit-now-over', null, h('i.tf-dot' + (body.tone ? '.tf-dot--' + body.tone : '')), h('span.tf-over', null, body.over)), body.kids);
  }
  /** Who the Now card is about when nobody says: in the chair, then next today, then today's finished sitting. */
  function pickSitting() {
    var t = TF.now(), chair = sel.inChair();
    if (chair) return chair;
    var list = sel.sittingsOn(t).filter(function (s) { return s.status === 'confirmed' || s.status === 'completed'; });
    var next = list.filter(function (s) { return s.status === 'confirmed'; })[0];
    var done = list.filter(function (s) { return s.status === 'completed'; });
    var owing = done.filter(function (s) { return sel.remaining(s) > 0; }).pop();
    var last = done[done.length - 1];
    if (owing) return owing;
    /* just finished and paid: keep the filled tracker on show for half an hour before moving on */
    if (last && last.finishedAt && t - last.finishedAt < 30 * MIN) return last;
    return next || last || null;
  }
  /** Home: the card for now, and whoever is next today so Arrived is never a screen away.
      A sitting that is finished and paid shrinks to one line once someone else is due. */
  function nowCards() {
    var t = TF.now(), s = pickSitting(), out = [];
    if (!s) return out;
    var next = sel.sittingsOn(t).filter(function (x) { return x.status === 'confirmed' && !x.arrivedAt && x.id !== s.id; })[0] || null;
    if (s.status === 'completed' && next) {
      var c = sel.client(s.clientId), pay = balancePayment(s), rem = sel.remaining(s);
      if (!rem) {
        var text = s.cash ? c.first + ' paid ' + R.moneyShort(pay ? pay.baseCents : s.priceCents - s.depositCents) + ' in cash'
          : pay ? c.first + ' paid ' + R.money(pay.clientTotalCents) + (pay.payoutAt ? ', lands ' + R.fmtDate(pay.payoutAt) : '') : c.first + ' is paid in full';
        out.push(h('button.tf-card.sit-paidline', { 'data-key': 'sit-paidline:' + s.id, 'aria-label': text + '. Open ' + possessive(c.first) + ' sitting', onclick: function () { TF.sheets.open('sitting', { id: s.id }); } },
          h('i.tf-dot.tf-dot--paid', { 'aria-hidden': 'true' }), h('span.tf-grow', null, text), ui.icon('forward', 16)));
      } else out.push(nowCard({ sittingId: s.id, header: true }));
      out.push(nowCard({ sittingId: next.id, header: true }));
      return out;
    }
    out.push(nowCard({ sittingId: s.id, header: true }));
    return out;
  }
  /* Escape closes an open Adjust or cash panel before it closes anything else */
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    var open = Object.keys(cardUi).filter(function (id) { return cardUi[id].panel && document.querySelector('.sit-now[data-sitting="' + id + '"] .sit-panel'); });
    if (!open.length) return;
    e.preventDefault(); e.stopPropagation();
    open.forEach(function (id) { cardUi[id].panel = null; });
    TF.router.refresh();
  }, true);
  TF.parts = TF.parts || {};
  if (!TF.parts.nowCard) TF.parts.nowCard = nowCard;
  TF.parts.nowCards = nowCards;

  /* ---------------------------------------------------------------- the Sitting sheet */
  function readiness(i) {
    var s = i.s, c = i.c, t = i.t, cells = [];
    function cell(tone, label, value, extra) { return h('div.sit-ready-cell', null, h('span.sit-ready-label', null, h('i.tf-dot' + (tone ? '.tf-dot--' + tone : '.tf-dot--ring')), label), h('span.sit-ready-value', null, value), typeof extra === 'string' ? h('span.tf-cap', null, extra) : extra || null); }
    if (s.cancel && s.cancel.mode === 'refund' && s.cancel.refundCents) cells.push(cell(null, 'Deposit', 'Refunded'));
    else cells.push(s.paidCents >= s.depositCents && s.paidCents > 0 ? (s.depositCents ? cell('paid', 'Deposit', R.moneyShort(depositOf(s)) + ' paid') : cell('paid', 'Payment', 'Paid in full'))
      : cell('waiting', 'Deposit', 'Not paid yet'));
    if (s.forms.signedAt) cells.push(s.forms.flags.length ? cell('waiting', 'Forms', 'Signed, ' + s.forms.flags.length + ' to check') : cell('paid', 'Forms', 'Signed'));
    else {
      var nudged = s.forms.nudgedAt && t - s.forms.nudgedAt < 3600000;
      cells.push(cell('waiting', 'Forms', nudged ? 'Reminder sent' : 'Not signed'));
    }
    if (s.status === 'completed') cells.push(cell('paid', 'Finished', R.fmtTime(s.finishedAt || i.end)));
    else if (s.arrivedAt) cells.push(cell('paid', 'Arrived', R.fmtTime(s.arrivedAt)));
    else if (i.phase === 'cancelled' || i.phase === 'noshow') cells.push(cell(null, 'Arrived', i.phase === 'noshow' ? 'No-show' : 'Cancelled'));
    else cells.push(cell(i.phase === 'missed' ? 'attention' : null, 'Arrived', i.phase === 'missed' ? 'Did not arrive' : i.phase === 'due' || i.today ? 'Not yet' : 'On the day'));
    return h('div.sit-ready', { role: 'group', 'aria-label': 'Ready for the sitting' }, cells);
  }
  function alertLine(i) {
    var c = i.c, s = i.s, tags = (c.tags || []).slice(), note = c.notes && c.notes.length ? c.notes.slice().sort(function (a, b) { return b.at - a.at; })[0] : null;
    var flags = s.forms && s.forms.flags ? s.forms.flags : [];
    if (!tags.length && !note && !flags.length) return null;
    var lines = [], text = tags.join(' ');
    /* a form answer a tag already covers is not said twice: this is the line read at the chair, so nothing here is cut to one line */
    var extra = flags.filter(function (f) { return !STEMS.some(function (re) { return re.test(f) && re.test(text); }); });
    if (tags.length) lines.push(h('span.sit-alert-tags', null, tags.join(', ')));
    extra.forEach(function (f) { lines.push(h('span.sit-alert-note.tf-clamp', { style: { '--lines': 2 } }, 'Form: yes to ' + f.charAt(0).toLowerCase() + f.slice(1))); });
    if (note) lines.push(h('span.sit-alert-note.tf-clamp', { style: { '--lines': 2 } }, note.text));
    var strong = flags.length || tags.some(function (x) { return STEMS.some(function (re) { return re.test(x); }); });
    return h('button.sit-alert' + (strong ? '.sit-alert--strong' : ''), { 'data-key': 'sit-alert', 'aria-label': 'Tags and notes for ' + c.first + ': ' + tags.concat(flags).concat(note ? [note.text] : []).join('. ') + '. Open ' + possessive(c.first) + ' card',
      onclick: function () { TF.sheets.open('client-card', { id: c.id }); } },
      h('span.sit-alert-icon', { 'aria-hidden': 'true' }, ui.icon(strong ? 'alert' : 'note', 20)), h('span.sit-alert-main', null, lines), ui.icon('forward', 16));
  }
  function balance(i) {
    var s = i.s, m = i.m, c = i.c, fig, cap;
    if (i.phase === 'cancelled' || i.phase === 'noshow') return ui.figure(i.phase === 'noshow' ? 'No-show' : 'Cancelled', goneText(i), { small: true });
    if (i.phase === 'pending') { fig = ui.money(m.priceCents, { key: 'sit-fig:' + s.id, short: true }); cap = 'for this sitting. Nothing is paid yet'; }
    else if (!m.remainingCents) { fig = 'Paid'; cap = R.moneyShort(m.priceCents) + ' in full' + (s.cash ? ', the balance in cash' : ''); }
    else {
      fig = ui.money(m.remainingCents, { key: 'sit-fig:' + s.id, short: true });
      cap = i.phase === 'owing' ? 'requested from ' + c.first + (s.request ? (R.sameDay(s.request.sentAt, i.t) ? ' at ' + R.fmtTime(s.request.sentAt) : ' on ' + R.fmtDate(s.request.sentAt)) : '') : i.phase === 'missed' ? 'was due on ' + R.fmtDate(s.start) : 'to collect ' + (i.today ? 'today' : 'on ' + R.fmtDate(s.start));
    }
    var parts = [{ value: m.paidCents, tone: 'paid', label: 'Paid', amount: R.moneyShort(m.paidCents) },
      { value: m.remainingCents, tone: 'hatch', label: i.phase === 'pending' ? 'Still to pay' : i.phase === 'owing' ? 'Requested' : i.phase === 'missed' ? 'Not collected' : i.today ? 'To pay today' : 'To pay on the day', amount: R.moneyShort(m.remainingCents) }];
    return h('div.sit-balance', null, ui.figure(fig, cap), ui.splitBar({ parts: parts, key: 'sit-split:' + s.id, height: 12 }));
  }
  function actions(i) {
    var s = i.s, c = i.c, list = [];
    function big(icon, label, key, fn, aria) { return h('button.sit-act', { 'data-key': key, 'aria-label': aria || null, onclick: fn }, ui.icon(icon, 22), h('span', null, label)); }
    list.push(big('message', 'Message', 'sit-msg', function () { TF.router.go('thread-' + c.id); }));
    var canMove = (s.status === 'confirmed' || s.status === 'pending') && !s.arrivedAt;
    if (canMove) list.push(big('move', 'Move', 'sit-move', function () { TF.sheets.open('move', { id: s.id }); }));
    if (s.status === 'confirmed' && !s.forms.signedAt && !(s.forms.nudgedAt && i.t - s.forms.nudgedAt < 3600000)) list.push(big('bell', 'Nudge', 'sit-nudge:' + s.id, function () {
      var r = act('forms.nudge', { sittingId: s.id }); ui.toast(r.ok ? 'Forms reminder sent to ' + c.first : r.error, { tone: r.ok ? 'paid' : 'attention' });
    }, 'Nudge ' + c.first + ' to sign the forms'));
    if (s.status === 'confirmed' || s.status === 'pending') list.push(big('more', 'More', 'sit-more', function () { TF.sheets.open('sitting-more', { id: s.id }); }));
    else list.push(big('user', possessive(c.first) + ' card', 'sit-card', function () { TF.sheets.open('client-card', { id: c.id }); }));
    return h('div.sit-acts', { role: 'group', 'aria-label': 'More to do' }, list);
  }
  function missing(el, ctx) {
    el.appendChild(ui.notice('This sitting is no longer here', 'It may have been undone or reset.', ui.button('Close', { block: true, key: 'sit-close', onClick: function () { ctx.close(); } })));
  }

  TF.sheets.register('sitting', {
    bare: true, label: 'Sitting',
    render: function (el, params, ctx) {
      var s = sel.sitting(params.id);
      if (!s) { missing(el, ctx); return; }
      var i = read(s), c = i.c, t = i.t, L = ctx.local;
      if (!L.watching) {                                  // once the photo scrolls away the grabber gets a backing
        L.watching = true;
        el.addEventListener('scroll', function () { var sh = el.closest('.tf-sheet'); if (sh) sh.classList.toggle('sit-scrolled', el.scrollTop > 120); }, { passive: true });
      }
      var done = sel.planSittings(s.planId).filter(function (x) { return x.status === 'completed'; }).length;
      /* the photo node is kept across re-renders so it never flashes */
      if (!L.hero || L.heroPhoto !== s.photo) { L.hero = h('div.sit-hero-photo', null, ui.img(s.photo, { eager: true })); L.heroPhoto = s.photo; }
      var orb = h('button.sit-hero-orb', { 'data-key': 'sit-orb', 'aria-label': c.name + ', ' + done + ' of ' + s.total + ' sittings done. Open ' + possessive(c.first) + ' card', onclick: function () { TF.sheets.open('client-card', { id: c.id }); } },
        ui.avatar(c, { size: 64, ring: { value: s.total ? done / s.total : 0, label: done + ' of ' + s.total + ' done' }, key: 'sit-orb:' + s.id }));
      el.appendChild(h('header.sit-hero', null, L.hero, h('div.sit-hero-shade', { 'aria-hidden': 'true' }),
        h('div.sit-hero-text', null, orb, h('div.tf-grow', null,
          h('h2.sit-hero-name', null, c.name), h('p.sit-hero-line', null, sittingLine(s)), h('p.sit-hero-line.sit-hero-when', null, dateLine(s, t))))));
      var alert = alertLine(i); if (alert) el.appendChild(alert);
      el.appendChild(readiness(i));
      el.appendChild(balance(i));
      el.appendChild(nowCard({ sittingId: s.id, header: false }));
      el.appendChild(actions(i));
    }
  });

  /* ---------------------------------------------------------------- Move */
  function monthStrip(s, L, ctx) {
    var t = TF.now(), first = R.weekStart ? R.weekStart(t) : R.startOfDay(t), cells = [], names = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
    /* weeks run Monday to Sunday whatever weekStart returns */
    var d0 = new Date(+first); while (d0.getDay() !== 1) d0 = new Date(+R.addDays(d0, -1));
    var month = null;
    for (var n = 0; n < 42; n++) {
      var day = R.addDays(d0, n), key = R.dayKey(day), past = +R.startOfDay(day) < +R.startOfDay(t);
      var slots = past ? [] : sel.daySlots(day, s.minutes, 30, s.id).filter(function (x) { return x !== s.start; });
      var dd = new Date(+day), label = dd.getDate(), m = dd.getMonth(), on = L.otherDay === key;
      var showMonth = month !== m && (n === 0 || dd.getDate() === 1); if (showMonth) month = m;
      cells.push(h('button.sit-day' + (slots.length ? '.has-free' : '') + (R.sameDay(day, t) ? '.is-today' : ''), {
        disabled: slots.length ? null : true, 'aria-pressed': on ? 'true' : 'false', 'data-key': 'mv-day:' + key,
        'aria-label': R.fmtDateLong(day) + (slots.length ? ', ' + R.plural(slots.length, 'free time') : ', no free time'),
        onclick: (function (k) { return function () { L.otherDay = k; ctx.rerender(); }; })(key) },
        showMonth ? h('small', null, R.fmtDate(day).split(' ')[2]) : null, h('span', null, label), h('i', { 'aria-hidden': 'true' })));
    }
    return h('div.sit-month', null, h('div.sit-month-head', { 'aria-hidden': 'true' }, names.map(function (x) { return h('span', null, x); })), h('div.sit-month-grid', null, cells));
  }

  TF.sheets.register('move', {
    title: function (p) { var s = sel.sitting(p.id), c = s && sel.client(s.clientId); return c ? 'Move ' + possessive(c.first) + ' sitting' : 'Move'; },
    render: function (el, params, ctx) {
      var s = sel.sitting(params.id), L = ctx.local;
      if (!s) { missing(el, ctx); return; }
      var i = read(s), c = i.c, t = i.t;
      if (L.moved) {
        el.appendChild(h('div.sit-result', { role: 'status' }, h('span.sit-result-tick', { 'aria-hidden': 'true' }, ui.icon('check', 30)),
          h('h3.tf-title', null, 'Moved'), h('p.sit-was', null, h('span.tf-strike', null, R.fmtDateTime(L.moved.from)), h('span.sit-was-new', null, ui.icon('arrow-right', 18), R.fmtDateTime(L.moved.to))),
          h('p.tf-sub', null, 'Payments stay as they are.')));
        return;
      }
      if (s.status !== 'confirmed' && s.status !== 'pending') {
        el.appendChild(ui.notice('This sitting can no longer be moved', 'It is ' + (s.status === 'completed' ? 'finished' : 'cancelled') + '.', ui.button('Close', { block: true, key: 'mv-close', onClick: function () { ctx.close(); } })));
        return;
      }
      /* proposed: the first free time after the booked one that is at least a day away. Earlier times sit behind their own row */
      var slots = sel.freeSlots({ minutes: s.minutes, limit: 7, perDay: 2, excludeId: s.id, from: s.start }).filter(function (x) { return x.start > s.start; }).slice(0, 6);
      var earlier = sel.freeSlots({ minutes: s.minutes, limit: 6, perDay: 2, excludeId: s.id }).filter(function (x) { return x.start < s.start; }).slice(0, 4);
      var fair = slots.filter(function (x) { return x.start >= t + DAY; })[0];
      if (L.start === undefined) L.start = params.start && params.start !== s.start ? params.start : (fair ? fair.start : null);
      if (L.picked == null && params.start && !slots.concat(earlier).some(function (x) { return x.start === params.start; })) L.picked = params.start;
      var start = L.start, why = start ? sel.outOfHours(start, s.minutes) : null;

      el.appendChild(h('div.sit-was', { 'aria-label': 'From ' + R.fmtDateTime(s.start) + (start ? ' to ' + R.fmtDateTime(start) : '') },
        h('span.tf-strike', null, R.fmtDate(s.start) + ', ' + range(s.start, s.minutes)),
        start ? h('span.sit-was-new', null, ui.icon('arrow-right', 18), h('span', null, R.fmtDate(start) + ', ' + range(start, s.minutes))) : null));

      function pick(v) { L.start = v; ctx.rerender(); }
      function timeChip(v, key) { return ui.chip(R.fmtTime(v), { on: start === v, key: key, onClick: function () { pick(v); } }); }
      var groups = [], byDay = {};
      slots.forEach(function (x) { (byDay[x.dayKey] || (byDay[x.dayKey] = (groups.push({ key: x.dayKey, list: [] }), groups[groups.length - 1]))).list.push(x.start); });
      var listEl = h('div.sit-slots', { role: 'group', 'aria-label': 'Free times of ' + R.fmtDuration(s.minutes) });
      /* a time picked on the calendar joins its own day, in time order; a day not listed yet takes its place by date */
      if (L.picked) {
        var pk = R.dayKey(L.picked), home = byDay[pk];
        if (home) { home.list.push(L.picked); home.list.sort(function (a, b) { return a - b; }); }
        else {
          var at = 0; while (at < groups.length && groups[at].list[0] < L.picked) at++;
          groups.splice(at, 0, { key: pk, list: [L.picked], pick: true });
        }
      }
      groups.forEach(function (g) {
        listEl.appendChild(h('div.sit-slot-day', null, h('span.sit-slot-label', null, R.fmtDay(g.list[0], t), g.pick ? h('small', null, 'Your pick') : null), h('div.tf-wrap', null, g.list.map(function (v) { return timeChip(v, 'mv-slot:' + v); }))));
      });
      if (!slots.length && !L.picked) listEl.appendChild(h('p.tf-sub', null, 'No free time of ' + R.fmtDuration(s.minutes) + ' after this one in the next ten weeks. Look at another day below.'));
      var earlyKids = null;
      if (earlier.length) {
        var eOpen = !!L.earlier || earlier.some(function (x) { return x.start === start; });
        var eChip = ui.chip('Earlier', { on: eOpen, icon: 'undo', key: 'mv-earlier', onClick: function () { L.earlier = !eOpen; if (eOpen && earlier.some(function (x) { return x.start === L.start; })) L.start = null; ctx.rerender(); } });
        eChip.setAttribute('aria-expanded', eOpen ? 'true' : 'false');
        earlyKids = [h('div.tf-line.tf-line--between.sit-other', null, eChip, h('span.tf-cap', null, R.plural(earlier.length, 'free time') + ' before ' + R.fmtDate(s.start)))];
        if (eOpen) {
          var eDays = [], eBy = {};
          earlier.forEach(function (x) { (eBy[x.dayKey] || (eBy[x.dayKey] = (eDays.push({ list: [] }), eDays[eDays.length - 1]))).list.push(x.start); });
          earlyKids.push(h('div.sit-slots', { role: 'group', 'aria-label': 'Earlier free times' }, eDays.map(function (g) {
            return h('div.sit-slot-day', null, h('span.sit-slot-label', null, R.fmtDay(g.list[0], t)), h('div.tf-wrap', null, g.list.map(function (v) { return timeChip(v, 'mv-early:' + v); })));
          })));
        }
      }

      /* Other day: the calendar in pick mode, stacked over this sheet. It hands the slot straight back.
         (If the calendar is not loaded, a compact month of days with room opens here instead.) */
      var hasCal = !!TF.sheets.get('calendar-pick');
      var other = ui.chip('Other day', { on: !hasCal && !!L.other, icon: 'calendar', key: 'mv-other', onClick: function () {
        if (hasCal) {
          TF.sheets.open('calendar-pick', { sittingId: s.id, excludeId: s.id, minutes: s.minutes, clientId: c.id, title: 'Move ' + c.first + ' to',
            onPick: function (v) { if (!v || v === s.start) return; L.start = v; L.picked = slots.some(function (x) { return x.start === v; }) ? false : v; ctx.rerender(); } });
          return;
        }
        L.other = !L.other; if (L.other && !L.otherDay && start) L.otherDay = R.dayKey(start); ctx.rerender();
      } });
      if (hasCal) other.removeAttribute('aria-pressed'); else other.setAttribute('aria-expanded', L.other ? 'true' : 'false');
      var otherKids = [h('div.tf-line.tf-line--between.sit-other', null, other, h('span.tf-cap', null, hasCal ? 'Pick from your calendar' : 'Days with a dot have room'))];
      if (L.other) {
        otherKids.push(monthStrip(s, L, ctx));
        if (L.otherDay) {
          var dayDate = R.fromKey(L.otherDay), times = sel.daySlots(dayDate, s.minutes, 30, s.id).filter(function (x) { return x !== s.start; });
          otherKids.push(h('div.sit-slot-day', null, h('span.sit-slot-label', null, R.fmtDay(dayDate, t)),
            times.length ? h('div.tf-chips.tf-chips--scroll', { 'data-keep-scroll': 'mv-times', role: 'group', 'aria-label': 'Times on ' + R.fmtDateLong(dayDate) }, times.map(function (v) { return timeChip(v, 'mv-time:' + v); }))
              : h('p.tf-sub', null, 'Nothing of ' + R.fmtDuration(s.minutes) + ' fits on this day.')));
        }
      }
      el.appendChild(h('div.tf-card', null, h('div.tf-stack', null, h('p.tf-over', null, 'Next free, ' + R.fmtDuration(s.minutes) + ' each'), listEl, earlyKids, otherKids)));

      var label = !start ? 'Pick a time first' : (why ? 'Slide to move anyway' : 'Slide to move to ' + nb(R.fmtDateTime(start)));
      var warn = !why ? null : /^(Starts|Ends) /.test(why) ? R.fmtDate(start) + ', ' + nb(R.fmtTime(start)) + ' ' + lower(why) + '.' : why + '.';
      el.appendChild(h('div.tf-sheet-foot', null,
        why ? h('p.sit-warn', { role: 'note' }, h('i.tf-dot.tf-dot--waiting'), h('span', null, warn)) : null,
        ui.slideBar({ label: label, doneLabel: 'Moved', disabled: !start, key: 'mv-slide', ariaLabel: start ? 'Move to ' + R.fmtDateTime(start) : 'Pick a time first',
          hint: start ? c.first + ' is told in your thread. Payments stay as they are.' : null,
          undo: function () { return 'Moved to ' + (R.sameDay(start, L.moved ? L.moved.from : s.start) ? R.fmtTime(start) : R.fmtDate(start)); },
          onConfirm: function () {
            var from = s.start, r = act('sitting.move', { sittingId: s.id, start: start, confirmOutOfHours: !!why });
            if (r.ok) { L.moved = { from: from, to: start }; setTimeout(function () { ctx.close({ moved: true }); }, ui.reduced() ? 600 : 1300); }
            return r;
          } })));
    }
  });

  /* ---------------------------------------------------------------- More: cancel, refund, no-show */
  TF.sheets.register('sitting-more', {
    title: function (p) {
      var s = sel.sitting(p.id);
      if (!s || s.status === 'confirmed' || s.status === 'pending') return 'Cancel or change';
      return s.status === 'no-show' ? 'No-show' : s.status === 'completed' ? 'Finished' : p.cancelled > 1 ? R.plural(p.cancelled, 'sitting') + ' cancelled' : 'Cancelled';
    },
    render: function (el, params, ctx) {
      var s = sel.sitting(params.id), L = ctx.local;
      if (!s) { missing(el, ctx); return; }
      var i = read(s), c = i.c, t = i.t;
      var live = s.status === 'confirmed' || s.status === 'pending';
      if (L.done && live) { L.done = null; params.cancelled = 0; }   // undone: back to the choices

      if (L.done || !live) {
        var d = L.done || { kind: s.status === 'no-show' ? 'noshow' : s.status === 'cancelled' ? 'cancel' : 'finished', freed: [{ start: s.start, minutes: s.minutes }], count: 1, text: goneText(i) };
        if (d.kind === 'finished') { el.appendChild(ui.notice('This sitting is finished', 'There is nothing to cancel.', ui.button('Close', { block: true, key: 'more-close', onClick: function () { ctx.close(); } }))); return; }
        var open = d.freed.filter(function (f) { return f.start + f.minutes * MIN > t && slotIsFree(f.start, f.minutes); });
        el.appendChild(h('div.sit-result', { role: 'status' }, h('span.sit-result-tick', { 'aria-hidden': 'true' }, ui.icon('check', 30)),
          h('p.sit-result-text', null, d.text), h('p.tf-sub', null, c.first + ' has been told in your thread.')));
        if (open.length) {
          el.appendChild(h('div.tf-card', null, h('div.tf-stack', null,
            h('p.tf-over', null, open.length > 1 ? R.plural(open.length, 'time') + ' open again' : 'Open again'),
            h('p.sit-now-title', null, R.fmtDay(open[0].start, t) + ', ' + range(open[0].start, open[0].minutes)),
            open.length > 1 ? h('p.tf-sub', null, 'Then ' + open.slice(1, 4).map(function (f) { return R.fmtDate(f.start); }).join(', ') + (open.length > 4 ? ' and ' + (open.length - 4) + ' more' : '') + '.') : null,
            fillButton(open[0].start, open[0].minutes, 'more-fill'))));
        }
        el.appendChild(ui.button('Close', { block: true, key: 'more-done', onClick: function () { ctx.close(); } }));
        if (L.done) el.appendChild(h('div.sit-result-room', { 'aria-hidden': 'true' }));   // Close stays clear of the Undo pill
        return;
      }

      var canNoShow = s.status === 'confirmed' && t >= s.start;
      var pvAll = sel.cancelPreview(s.id, true), multi = pvAll && pvAll.count > 1;
      /* nothing is chosen for her: what happens to the deposit is Jess's call (a mode asked for by name still opens chosen) */
      if (L.mode === undefined) L.mode = params.mode === 'noshow' && canNoShow ? 'noshow' : (params.mode === 'keep' || params.mode === 'refund' ? params.mode : null);
      if (L.mode === 'noshow' && !canNoShow) L.mode = null;
      var all = !!L.all && multi && L.mode !== 'noshow', pv = sel.cancelPreview(s.id, all), paid = pv.keepCents > 0;
      if (!paid && L.mode === 'keep') L.mode = null;
      if (!paid && !canNoShow) L.mode = 'refund';                     // nothing paid: there is only one thing it can mean
      /* what the deposit was worth to her after the plan fee, from the payment itself */
      var depPay = i.plan && i.plan.depositPaymentId ? sel.payment(i.plan.depositPaymentId) : null;
      var netKeep = depPay && depPay.baseCents ? Math.round(depPay.netCents * pv.keepCents / depPay.baseCents) : pv.keepCents;
      var n = pv.count, what = n > 1 ? 'all ' + n + ' sittings' : 'this sitting';

      function choice(id, title, sub, o) {
        o = o || {};
        var on = L.mode === id && !o.go;
        if (!o.go) radioIds.push(id);
        return h('button.sit-choice' + (o.go ? '.sit-choice--go' : ''), { role: o.go ? null : 'radio', 'aria-checked': o.go ? null : (on ? 'true' : 'false'), tabindex: o.go || on || (L.mode == null && radioIds.length === 1) ? null : '-1', 'data-key': 'more-' + id,
          onclick: o.go || function () { L.mode = id; ctx.rerender(); } },
          h('span.sit-choice-main', null, h('span.sit-choice-title', null, title), h('span.sit-choice-sub', null, sub)),
          o.go ? ui.icon('forward', 18) : h('i.sit-choice-mark', { 'aria-hidden': 'true' }, on ? ui.icon('check', 14) : null));
      }
      var choices = [], radioIds = [], goMove = null;
      if (canNoShow) choices.push(choice('noshow', 'No-show', (depositOf(s) ? 'You keep the ' + R.moneyShort(depositOf(s)) + ' deposit. ' : 'Nothing has been paid. ') + 'The time opens up again.'));
      if (paid) {
        choices.push(choice('refund', 'Cancel and refund ' + R.money(pv.refundCents), c.first + ' gets the ' + R.moneyShort(pv.keepCents) + (n > 1 ? ' in deposits' : ' deposit') + ' and the ' + R.money(pv.refundCents - pv.keepCents) + ' booking fee back. ' + R.money(netKeep) + ' comes back out of your payout. Tattoi returns its fees.'));
        choices.push(choice('keep', 'Cancel, keep the ' + R.moneyShort(pv.keepCents) + (n > 1 ? ' deposits' : ' deposit'), 'You keep ' + R.money(netKeep) + '. Deposits are non-refundable under the booking terms, so nothing goes back.'));
      } else choices.push(choice('refund', 'Cancel ' + what, 'Nothing has been paid, so there is nothing to refund.' + (s.status === 'pending' && i.plan && i.plan.sittings.length === n ? ' The quote is taken back.' : '')));
      if (!s.arrivedAt) goMove = (choice('move', 'Move it instead', 'Pick another free time. Payments stay as they are.', { go: function () { ctx.close(); TF.sheets.open('move', { id: s.id }); } }));
      if (L.mode != null && radioIds.indexOf(L.mode) < 0) L.mode = null;

      el.appendChild(h('div.sit-more-head', null, ui.avatar(c, { size: 40 }), h('div.tf-grow', null, h('p.sit-panel-title', null, c.name), h('p.tf-cap', null, sittingLine(s)), h('p.tf-cap', null, dateLine(s, t)))));
      /* arrow keys walk the choices, as a radio group should; the choice in force is the one Tab stop */
      var radios = h('div.sit-choices', { role: 'radiogroup', 'aria-label': 'What should happen', onkeydown: function (e) {
        var step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
        if (!step || radioIds.length < 2) return;
        e.preventDefault();
        var next = radioIds[(Math.max(0, radioIds.indexOf(L.mode)) + (L.mode == null ? 0 : step) + radioIds.length) % radioIds.length];
        L.mode = next; ctx.rerender();
        var b = el.querySelector('[data-key="more-' + next + '"]'); if (b) b.focus();
      } }, choices);
      el.appendChild(h('div.sit-choices', null, radios, goMove));

      var reasons = null;
      if (L.mode !== 'noshow') {
        if (multi) {
          el.appendChild(h('div.tf-card.tf-card--tight', null, h('div.tf-line.tf-line--between', null,
            h('span.tf-grow', null, h('span.sit-panel-title', null, 'All remaining sittings'), h('span.tf-cap', { style: 'display:block' }, 'Cancels ' + pvAll.count + ' sittings of this ' + s.serviceName.toLowerCase() + ', from ' + R.fmtDate(s.start))),
            ui.toggle({ checked: all, label: 'Cancel all ' + pvAll.count + ' remaining sittings', key: 'more-all', onChange: function (on) { L.all = on; ctx.rerender(); } }))));
        }
        if (L.mode) reasons = h('div.sit-reasons', null, h('p.tf-cap', null, 'A reason for your records, if you like'),
          ui.chips({ options: REASONS, value: L.reason || null, allowNone: true, scroll: true, label: 'Reason, optional', key: 'more-reason', onChange: function (v) { L.reason = v; } }));
      }

      var mode = L.mode, label, doneLabel, undoText, payload;
      if (!mode) { label = paid ? 'Choose what happens to the deposit' : 'Choose what happens'; doneLabel = ''; undoText = ''; }
      else if (mode === 'noshow') { label = 'Slide to mark as a no-show'; doneLabel = 'Marked'; undoText = depositOf(s) ? 'No-show, ' + R.moneyShort(depositOf(s)) + ' kept' : 'No-show recorded'; }
      else if (mode === 'refund' && paid) { label = 'Slide to refund ' + nb(R.money(pv.refundCents)) + ' and cancel'; doneLabel = 'Refunded'; undoText = 'Refunded ' + R.money(pv.refundCents); }
      else if (mode === 'keep') { label = 'Slide to cancel and keep ' + nb(R.moneyShort(pv.keepCents)); doneLabel = 'Cancelled'; undoText = 'Cancelled, ' + R.moneyShort(pv.keepCents) + ' kept'; }
      else { label = 'Slide to cancel ' + what; doneLabel = 'Cancelled'; undoText = n > 1 ? R.plural(n, 'sitting') + ' cancelled' : 'Sitting cancelled'; }
      el.appendChild(h('div.tf-sheet-foot', null, ui.slideBar({ label: label, doneLabel: doneLabel, danger: true, disabled: !mode, key: 'more-slide', undo: undoText,
        hint: mode ? c.first + ' is told. You can fill the time straight after.' : null,
        onConfirm: function () {
          var r = mode === 'noshow' ? act('sitting.noshow', { sittingId: s.id }) : act('sitting.cancel', { sittingId: s.id, mode: mode === 'keep' ? 'keep' : 'refund', reason: L.reason || '', all: all });
          if (r.ok) {
            L.done = { kind: mode === 'noshow' ? 'noshow' : 'cancel', freed: r.freed || [], count: mode === 'noshow' ? 1 : n,
              text: mode === 'noshow' ? (r.keptCents ? 'You keep the ' + R.moneyShort(r.keptCents) + ' deposit.' : 'Nothing had been paid.')
                : r.refundCents ? R.money(r.refundCents) + ' goes back to ' + c.first + ', booking fee included.'
                  : r.keptCents ? 'You keep the ' + R.moneyShort(r.keptCents) + ' deposit.' : 'Nothing had been paid.' };
            params.cancelled = L.done.count;
          }
          return r;
        } }), reasons));
    }
  });
})();
