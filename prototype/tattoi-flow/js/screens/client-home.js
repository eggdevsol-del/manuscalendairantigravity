/* Tattoi Flow: the client's My booking home, the Forms sheet and Aftercare.
   Screen: my-booking. Sheets: forms { sittingId }, aftercare { sittingId }.
   Everything is drawn from TF.sel.clientStage(); drafts (open group, chosen slot, answers, signature strokes)
   live in ctx.local, never in the DOM. */
(function () {
  'use strict';
  var TF = window.TF, ui = TF.ui, h = ui.h, R = TF.rules, sel = TF.sel;
  var SVGNS = 'http://www.w3.org/2000/svg';

  /* ------------------------------------------------------------------ small helpers */
  function state() { return TF.store.get(); }
  function artist() { return state().artist; }
  function amount(c) { return c % 100 === 0 ? R.moneyShort(c) : R.money(c); }
  function svg(tag, attrs) { var n = document.createElementNS(SVGNS, tag); for (var k in attrs) n.setAttribute(k, attrs[k]); return n; }
  function over(text) { return h('h2.tf-over', null, text); }
  function stepLabels() { return ['Send your idea', artist().first + ' quotes', 'Pay the deposit', 'Date held']; }
  function openThread() { TF.router.go('thread'); }
  function uiFlag(key) { return (state().ui || {})[key]; }
  function upcoming(c) {
    var t = TF.now();
    return sel.sittingsOf(c.id).filter(function (s) { return s.status === 'confirmed' && s.start + s.minutes * 60000 > t; }).sort(function (a, b) { return a.start - b.start; });
  }
  function waitEntry(c) { return state().waitlist.filter(function (w) { return w.clientId === c.id; })[0] || null; }
  function lastSigned(clientId, exceptId) {
    var best = null;
    sel.sittingsOf(clientId).forEach(function (s) { if (s.id !== exceptId && s.forms && s.forms.signedAt && s.forms.answers && (!best || s.forms.signedAt > best.forms.signedAt)) best = s; });
    return best;
  }
  /** After a sheet closes over a re-rendered screen, put focus back on the control that leads to it. */
  function refocus(keys) {
    function go() {
      var act = document.activeElement;
      if (TF.sheets.top()) return;                    // another sheet took over (Pay from the forms sheet)
      if (act && act !== document.body && act.isConnected && !(act.closest && act.closest('.tf-sheet'))) return;
      for (var i = 0; i < keys.length; i++) { var n = document.querySelector('.tf-screen [data-key="' + keys[i] + '"]'); if (n) { n.focus({ preventScroll: true }); return; } }
    }
    setTimeout(go, 80); setTimeout(go, 520);
  }
  function focusKey(root, keys) {
    setTimeout(function () {
      var act = document.activeElement;
      if (act && act !== document.body && act.isConnected) return;
      for (var i = 0; i < keys.length; i++) { var n = root.querySelector('[data-key="' + keys[i] + '"]'); if (n && !n.disabled) { n.focus({ preventScroll: true }); return; } }
    }, 30);
  }
  /** Bring a group fully on screen after it opens or grows. */
  function reveal(id) {
    setTimeout(function () { var g = document.querySelector('.tf-screen [data-group="' + id + '"]'); if (g && g.scrollIntoView) g.scrollIntoView({ block: 'nearest', behavior: ui.reduced() ? 'auto' : 'smooth' }); }, 60);
  }
  /** System lines the client caused themselves (paying, signing, joining the list): never "unread", never in the artist's voice. */
  function byMe(m, c) {
    if (m.from === 'client') return true;
    if (m.from !== 'system') return false;
    if (m.by) return m.by === 'client';
    var t = String(m.text || '');
    return t.indexOf(c.first + ' ') === 0 || t === uiFlag('mb-own-pill') || /^(Forms signed|Deposit paid|Balance paid|Booked and deposit paid|Move request withdrawn)/.test(t);
  }
  function myText(m, c) {
    var t = sel.messageText(m);
    if (m.from === 'system') {
      if (t.indexOf(c.first + ' wants to hear') === 0) return 'You asked to hear about earlier times';
      if (t.indexOf(c.first + ' declined') === 0) return 'You declined the quote';
      return t;
    }
    if (m.kind === 'move') return t.replace(/^Asked/, 'You asked');
    if (m.kind === 'request') return 'You sent your idea';
    return 'You: ' + t;
  }
  /** Unread for the client: only what the artist (or the app on her behalf) sent. */
  function unreadFor(c) {
    var t = sel.thread(c.id), n = t ? t.unreadClient : 0, count = 0;
    if (!n) return 0;
    for (var i = t.messages.length - 1; i >= 0 && count < n; i--) { if (byMe(t.messages[i], c)) break; count++; }
    return count;
  }
  /** clientStage, preferring a date that is already held over a quote that is still open beside it. */
  function view() {
    var v = quoteView(sel.clientStage());
    if (!v.client) return v;
    /* on a sitting day, once it is finished and paid, the rest of that day is about looking after it */
    var t0 = TF.now(), doneToday = sel.sittingsOf(v.client.id).filter(function (s) { return s.status === 'completed' && R.sameDay(s.start, t0) && !sel.remaining(s); }).pop();
    if (doneToday && v.rings && v.rings.aftercare && !v.rings.aftercare.done) {
      var nxt = upcoming(v.client)[0];
      v.action = { kind: 'aftercare', label: "Today's aftercare", sittingId: doneToday.id };
      v.doneToday = doneToday; v.stage = 'healing'; v.figure = 'Paid';
      v.caption = (doneToday.total > 1 ? 'Sitting ' + doneToday.index + ' of ' + doneToday.total + ' is done' : 'Your sitting is done') + (nxt ? '. Next is ' + R.fmtDate(nxt.start) : '. Healing starts today');
    }
    return v;
  }
  function quoteView(v) {
    if (!v.client || v.stage !== 'quote') return v;
    var next = upcoming(v.client)[0];
    if (!next) return v;
    var t = TF.now(), n = R.dayDiff(next.start, t), nm = sel.sittingMoney(next), hc = v.rings.aftercare, a = artist();
    v.otherQuote = v.plan; v.plan = sel.plan(next.planId); v.sitting = next; v.timeline = 3;
    if (n === 0) { v.stage = 'today'; v.figure = 'Today ' + R.fmtTime(next.start); v.caption = next.arrivedAt ? 'You are in the chair. ' + (nm.remainingCents ? R.money(nm.payTotalCents) + ' to pay today' : 'All paid') : 'Sitting ' + next.index + ' of ' + next.total + ' at ' + a.business; }
    else { v.stage = 'booked'; v.figure = n === 1 ? 'Tomorrow' : n + ' days'; v.caption = 'until ' + R.fmtDateTime(next.start) + ', sitting ' + next.index + ' of ' + next.total; }
    var last = sel.clientSummary(v.client.id).last;
    v.action = !next.forms.signedAt ? { kind: 'signForms', label: 'Sign forms', sittingId: next.id }
      : (n === 0 && nm.remainingCents ? { kind: 'payBalance', label: 'Pay balance', sittingId: next.id } : (hc && !hc.done && last ? { kind: 'aftercare', label: "Today's aftercare", sittingId: last.id } : null));
    return v;
  }
  /** A quote made redundant by a held date of the same tattoo (an earlier time was taken instead). */
  function replaced(v) { var q = v.otherQuote; return !!(q && v.plan && q.serviceId === v.plan.serviceId && (v.plan.source === 'waitlist' || v.plan.source === 'lastminute')); }
  /** Take back a move request. `silent` is the Undo straight after asking: it leaves no trace in the thread. */
  function withdrawMove(moveId, silent) { return TF.store.act('move.withdraw', { moveId: moveId, silent: !!silent }); }
  /** The sitting an earlier-time offer would move: the client's next held sitting of the same tattoo after it. */
  function offerMoves(of, c) {
    var o = of.offer, e = of.entry;
    return upcoming(c).filter(function (s) { return s.serviceId === e.serviceId && s.start > o.start && s.minutes <= e.minutes; })[0] || null;
  }
  function takeAsMove(of, s) { return TF.store.act('offer.move', { offerId: of.offer.id, sittingId: s.id }); }
  function wellIcon(name) { return h('span.mb-ico', { 'aria-hidden': 'true' }, ui.icon(name, 20)); }

  /* ================================================================== MY BOOKING */
  /** The one sentence under the four dots. */
  function sentence(v) {
    var a = artist(), s = v.sitting;
    switch (v.stage) {
      case 'sent':
        return v.request && v.request.status === 'declined' ? a.first + ' could not take this one on. You are welcome to send another idea.'
          : a.first + ' is reading your idea. The quote arrives by email and shows up here.';
      case 'quote': return a.first + ' has quoted. Pay the deposit to hold ' + R.fmtDateTime(s.start) + (v.plan && v.plan.lapsesAt ? '. Pay by ' + R.fmtDayTime(v.plan.lapsesAt, TF.now()).replace(/^To/, 'to') + ' to keep it' : '') + '.';
      case 'lapsed': return 'The quote was held for you and has run out. Ask ' + a.first + ' for new dates.';
      case 'booked': return 'Your date is held. Nothing more to pay until the day.';
      case 'today': return s && s.arrivedAt ? 'You are in the chair. The balance is paid when ' + a.first + ' finishes.' : 'Your date is held. The balance is paid today.';
      case 'owing': return 'Sitting done. Pay the balance and you are finished for today.';
      case 'healing': return 'All paid. Your tattoo is healing.';
      case 'done': return 'All paid and all healed.';
    }
    return '';
  }

  /** Once the dates are held, a plan of several sittings is tracked sitting by sitting instead of by the booking steps. */
  function planSteps(v) {
    var p = v.plan; if (!p || p.status !== 'accepted') return null;
    var list = sel.planSittings(p.id).filter(function (s) { return s.status !== 'cancelled' && s.status !== 'no-show'; }).sort(function (a, b) { return a.start - b.start; });
    if (list.length < 2) return null;
    var t = TF.now(), cur = 0; while (cur < list.length && list[cur].status === 'completed') cur++;
    var from = Math.max(0, Math.min(cur - 1, list.length - 4)), shown = list.slice(from, from + 4);
    return ui.steps({ label: 'Your sittings', current: cur - from,
      labels: shown.map(function (s) { return 'Sitting ' + s.index; }),
      subs: shown.map(function (s) { return s.status === 'completed' ? 'Done' : R.sameDay(s.start, t) ? 'Today' : R.fmtDate(s.start); }) });
  }
  /** What the Next card says and does. */
  function nextCard(v) {
    var a = artist(), act = v.action, s = v.sitting, m;
    if (act && act.kind === 'payDeposit') {
      m = sel.planMoney(act.planId);
      return { tone: 'waiting', title: 'Pay the deposit', text: amount(m.depositCents) + ' deposit plus ' + R.money(m.feeCents) + ' booking fee. The rest is paid on the day, with its booking fee.',
        label: 'Pay deposit ' + R.money(m.payTodayCents), key: 'mb-next-pay', go: function () { TF.sheets.open('pay', { kind: 'deposit', planId: act.planId }); } };
    }
    if (act && act.kind === 'signForms') {
      var later = sel.formsStatus(act.sittingId).canNothingChanged;
      return { tone: 'waiting', title: 'Sign your forms', text: later ? 'Your answers from last time are saved. If nothing has changed it is one tap.' : 'Five quick questions and one signature for both forms. About a minute.',
        label: 'Sign forms', key: 'mb-next-forms', go: function () { TF.sheets.open('forms', { sittingId: act.sittingId }); } };
    }
    if (act && act.kind === 'payBalance') {
      m = sel.sittingMoney(act.sittingId);
      return { tone: v.stage === 'owing' ? 'attention' : 'waiting', title: 'Pay the balance', text: amount(m.remainingCents) + ' balance plus ' + R.money(m.feeCents) + ' booking fee.' + (v.stage === 'owing' ? '' : ' Pay now or after your sitting.'),
        label: 'Pay balance ' + R.money(m.payTotalCents), key: 'mb-next-pay', go: function () { TF.sheets.open('pay', { kind: 'balance', sittingId: act.sittingId }); } };
    }
    if (act && act.kind === 'aftercare') {
      var hc = v.rings.aftercare;
      return { tone: 'paid', title: 'Day ' + hc.day + ', ' + hc.phase.label.toLowerCase(), text: hc.phase.tips[0], label: "Today's aftercare", key: 'mb-next-care',
        go: function () { TF.sheets.open('aftercare', { sittingId: act.sittingId }); } };
    }
    if (v.stage === 'sent' && v.request && v.request.status === 'declined')
      return { tone: null, title: 'Send another idea', text: 'A different size, placement or time might suit ' + a.first + ' better.', label: 'Open ' + a.first + "'s page", key: 'mb-next-page', go: function () { TF.router.go('artist-page'); } };
    if (v.stage === 'sent')
      return { tone: 'paid', title: 'Nothing to do yet', text: 'We have emailed you a link to this page. Add anything you forgot in a message.', label: 'Message ' + a.first, key: 'mb-next-msg', quiet: true, go: openThread };
    if (v.stage === 'lapsed')
      return { tone: 'attention', title: 'Ask for new dates', text: 'Your idea and photos are still with ' + a.first + '.', label: 'Message ' + a.first, key: 'mb-next-msg', go: openThread };
    if (v.stage === 'done')
      return { tone: 'paid', title: 'Thinking about the next one', text: 'Your details are saved, so a new request takes a few seconds.', label: 'Request another tattoo', key: 'mb-next-page', go: function () { TF.router.go('artist-page'); } };
    return { tone: 'paid', title: 'You are all set', text: s ? 'See you ' + R.fmtDateTime(s.start) + ' at ' + a.business + '. Forms signed' + (sel.remaining(s) ? ', balance paid on the day.' : ' and everything paid.') : 'Nothing needs you right now.',
      label: 'Message ' + a.first, key: 'mb-next-msg', quiet: true, go: openThread };
  }

  /* ----- groups */
  function group(L, id, o) {
    var open = L.open === id, dim = L.open && !open;
    var head = h('button.mb-group-head', { 'aria-expanded': open ? 'true' : 'false', 'data-key': 'mb-group:' + id, onclick: function () {
      L.open = open ? null : id; L.fresh = open ? null : id; L.rerender(); if (!open) reveal(id);
    } }, wellIcon(o.icon), h('span.mb-group-main', null, h('span.mb-group-title', null, o.title, o.dot ? h('i.tf-dot.tf-dot--' + o.dot) : null), h('span.mb-group-sub' + (open ? '' : '.tf-clip'), null, o.sub)),
      h('span.mb-group-chev', { 'aria-hidden': 'true' }, ui.icon('down', 18)));
    var el = h('section.tf-card.tf-card--flush.mb-group' + (open ? '.is-open' : '') + (dim ? '.is-dim' : ''), { 'data-group': id }, head);
    if (open) el.appendChild(h('div.mb-group-body' + (L.fresh === id ? '.is-fresh' : ''), null, o.body()));
    return el;
  }

  function sittingMoneyText(s) {
    var m = sel.sittingMoney(s);
    if (s.status === 'cancelled') return 'Cancelled';
    if (s.status === 'no-show') return 'Missed';
    if (m.remainingCents === 0) return amount(m.priceCents) + ' paid';
    if (s.status === 'completed') return amount(m.remainingCents) + ' to pay';
    if (s.status === 'pending') return amount(m.depositCents) + ' deposit, ' + amount(m.priceCents - m.depositCents) + ' on the day';
    return amount(m.paidCents) + ' paid, ' + amount(m.remainingCents) + ' on the day';
  }

  function tattooBody(v, L) {
    var a = artist(), plan = v.plan, req = v.request, out = [];
    if (!plan) {
      /* only the request so far */
      if (req.photos && req.photos.length) out.push(h('div.tf-hscroll.mb-photos', { 'data-keep-scroll': 'mb-photos' }, req.photos.map(function (id) { return ui.photo(id, { ratio: '1 / 1', radius: 16, 'class': 'mb-photo' }); })));
      out.push(h('p.mb-idea', null, req.idea));
      out.push(h('div.tf-wrap', null, [req.size, req.when, req.placement].concat(req.styles || []).filter(function (x) { return x && x !== 'Not sure yet'; }).map(function (x) { return ui.chip(x, { fact: true }); })));
      out.push(h('p.tf-cap', null, 'Sent ' + R.fmtAgo(req.createdAt, TF.now()) + '. ' + a.first + ' will reply with a price and a date.'));
      return out;
    }
    var sits = sel.planSittings(plan.id), pm = sel.planMoney(plan.id), paid = 0, total = 0;
    var feeLeft = 0;                                    // what is still to pay on the days carries a booking fee each time
    sits.forEach(function (s) { if (s.status !== 'cancelled') { paid += s.paidCents; total += s.priceCents; var due = plan.status === 'pending' ? s.priceCents - s.depositCents : s.priceCents - s.paidCents; if (due > 0) feeLeft += R.clientFee(due); } });
    if (plan.photo) out.push(ui.photo(plan.photo, { ratio: '16 / 9', radius: 16 }));
    out.push(h('div.tf-line.tf-line--between.tf-line--top', null,
      h('div.tf-grow', null, h('div.mb-strong', null, plan.serviceName), h('div.tf-sub', null, R.plural(sits.length, 'sitting') + ', ' + R.fmtDuration(plan.minutes) + (sits.length > 1 ? ' each' : ''))),
      h('div.mb-total', null, h('div.mb-strong.tf-num', null, amount(total)), h('div.tf-sub', null, 'in total'))));
    out.push(ui.splitBar({ key: 'mb-split:' + plan.id, height: 10, legend: true, parts: plan.status === 'pending'
      ? [{ value: pm.depositCents, tone: 'accent', label: 'Deposit now', amount: amount(pm.depositCents) }, { value: total - pm.depositCents, tone: 'hatch', label: 'On the day', amount: amount(total - pm.depositCents) + ' + ' + R.money(feeLeft) + ' booking fee' }]
      : [{ value: paid, tone: 'paid', label: 'Paid', amount: amount(paid) }, { value: total - paid, tone: 'hatch', label: 'Still to pay', amount: total - paid ? R.money(total - paid + feeLeft) + ', booking fee included' : amount(0) }] }));
    /* sitting dots with dates and money */
    var nextId = v.sitting && v.sitting.id;
    out.push(h('ol.mb-sits', { 'aria-label': 'Sittings' }, sits.map(function (s) {
      var m = sel.sittingMoney(s), gone = s.status === 'cancelled' || s.status === 'no-show';
      var cls = gone ? '.is-gone' : (s.status === 'completed' && m.remainingCents === 0) ? '.is-done' : s.id === nextId ? '.is-next' : '';
      return h('li.mb-sit' + cls, null, h('i.mb-sit-dot', { 'aria-hidden': 'true' }),
        h('div.mb-sit-main', null, h('div.mb-sit-when', null, R.fmtDateTime(s.start)),
          h('div.tf-sub', null, (sits.length > 1 ? 'Sitting ' + s.index + ' of ' + s.total + '. ' : '') + sittingMoneyText(s))),
        s.id === nextId && !gone ? h('span.mb-sit-tag', null, s.status === 'pending' ? 'Not held yet' : s.status === 'completed' ? 'Done' : R.sameDay(s.start, TF.now()) ? 'Today' : 'Next') : null);
    })));
    if (v.otherQuote && replaced(v)) out.push(h('p.tf-cap', null, 'Your earlier quote for ' + R.fmtDate(sel.planSittings(v.otherQuote.id)[0].start) + ' is not needed now. It runs out by itself, with nothing to pay.'));
    out.push(h('div.mb-place', null, wellIcon('pin'), h('div.tf-grow', null, h('div.mb-strong', null, a.business), h('div.tf-sub', null, a.address))));
    if (plan.status !== 'pending' && upcoming(v.client).length) {
      var key = 'cal:' + plan.id, added = uiFlag(key) !== false;
      out.push(added
        ? h('div.mb-added', { role: 'status' }, h('span.mb-tick', { 'aria-hidden': 'true' }, ui.icon('check', 14)), h('span.tf-grow', null, 'In your calendar, with a reminder the day before'),
            ui.button('Remove', { kind: 'quiet', small: true, key: 'mb-cal-remove', onClick: function () { TF.store.act('ui.set', { key: key, value: false }); } }))
        : ui.button('Add to calendar', { icon: 'calendar', block: true, key: 'mb-cal-add', onClick: function () { TF.store.act('ui.set', { key: key, value: true }); ui.toast(R.plural(upcoming(v.client).length, 'sitting') + ' added to your calendar'); } }));
    }
    return out;
  }

  function messagesBody(v) {
    var a = artist(), t = sel.thread(v.client.id), msgs = t ? t.messages.slice(-3) : [];
    var list = msgs.map(function (m) {
      var mine = byMe(m, v.client), who = mine ? 'You' : m.from === 'artist' ? a.first : 'Tattoi';
      return h('div.mb-msg' + (m.from === 'client' ? '.is-mine' : m.from === 'system' ? '.is-system' : ''), null, h('span.mb-msg-who', null, who + ', ' + R.fmtAgo(m.at, TF.now())), h('span.mb-msg-text', null, mine ? myText(m, v.client).replace(/^You: /, '') : sel.messageText(m)));
    });
    if (!list.length) list = [h('p.tf-sub', null, 'No messages yet. Ask ' + a.first + ' anything about your tattoo.')];
    return [h('div.mb-msgs', null, list), ui.button('Open conversation', { icon: 'message', block: true, key: 'mb-open-thread', onClick: openThread })];
  }

  function moveBody(v, L) {
    var a = artist(), ups = upcoming(v.client), out = [];
    var pend = v.pendingMove;
    if (pend) {
      var ps = sel.sitting(pend.sittingId);
      out.push(h('div.mb-pending', null, h('div', { role: 'status' }, ui.status('waiting', 'Waiting for ' + a.first + ' to agree')),
        h('dl.mb-move-rows', null, h('div', null, h('dt', null, 'Was'), h('dd.tf-strike', null, R.fmtDateTime(pend.from))), h('div', null, h('dt', null, 'Asked for'), h('dd.mb-strong', null, R.fmtDateTime(pend.to)))),
        h('p.tf-cap', null, (ps && ps.total > 1 ? 'Sitting ' + ps.index + ' of ' + ps.total + '. ' : '') + 'Your current time stays yours until ' + a.first + ' says yes.'),
        ui.button('Withdraw request', { kind: 'quiet', small: true, key: 'mb-move-withdraw', onClick: function () {
          var r = withdrawMove(pend.id, false);
          if (r.ok) { ui.toast('Move request withdrawn'); focusKey(document, ['mb-group:move']); } else ui.toast(r.error, { tone: 'attention' });
        } })));
      return out;
    }
    if (!L.moveSit || !ups.some(function (s) { return s.id === L.moveSit; })) L.moveSit = ups[0].id;
    if (ups.length > 1) out.push(h('div.mb-slots', null, ui.chips({ label: 'Which sitting', key: 'mb-move-sit', value: L.moveSit, options: ups.map(function (s) { return { value: s.id, label: 'Sitting ' + s.index, sub: R.fmtDate(s.start) }; }),
      onChange: function (id) { L.moveSit = id; L.moveTo = null; L.rerender(); } })));
    var s = sel.sitting(L.moveSit), ask = sel.moveAsk(s.id);
    /* one free time a day so six chips cover six days; never the time it already has */
    if (ask.ok) {
      ask.slots = sel.freeSlots({ minutes: s.minutes, limit: 7, perDay: 1, excludeId: s.id }).filter(function (x) { return x.start !== s.start; }).slice(0, 6);
      if (ask.slots.length > 3 && ask.slots.length % 3) ask.slots = ask.slots.slice(0, ask.slots.length - ask.slots.length % 3);
    }
    out.push(h('p.tf-sub', null, 'Now: ', h('span.mb-strong', null, R.fmtDateTime(s.start)), ', ' + R.fmtDuration(s.minutes)));
    if (!ask.ok) {
      out.push(h('div.mb-why', null, wellIcon('lock'), h('p.tf-grow', null, ask.why)));
      out.push(ui.button('Message ' + a.first, { icon: 'message', block: true, key: 'mb-move-msg', onClick: openThread }));
      return out;
    }
    if (!ask.slots.length) { out.push(h('p.tf-sub', null, a.first + ' has no other free times of this length yet. Send a message and she will find one.')); out.push(ui.button('Message ' + a.first, { icon: 'message', block: true, key: 'mb-move-msg', onClick: openThread })); return out; }
    if (L.moveTo && !ask.slots.some(function (x) { return x.start === L.moveTo; })) L.moveTo = null;
    out.push(h('p.tf-cap', null, a.first + "'s next free times of the same length"));
    out.push(h('div.mb-slots', null, ui.chips({ label: 'Free times', key: 'mb-move-slot', value: L.moveTo, options: ask.slots.map(function (x) { return { value: x.start, label: R.fmtDate(x.start), sub: R.fmtTime(x.start) }; }),
      onChange: function (start) { L.moveTo = start; L.rerender(); } })));
    var to = L.moveTo;
    out.push(ui.slideBar({ label: to ? 'Ask for ' + R.fmtDateTime(to) : 'Pick a time above', ariaLabel: to ? 'Slide to ask for ' + R.fmtDateTime(to) : 'Pick a time above', doneLabel: 'Asked', disabled: !to, key: 'mb-move-ask',
      undo: 'Asked ' + a.first + ' for ' + (to ? R.fmtDate(to) : ''),
      onConfirm: function () {
        var r = TF.store.act('move.ask', { sittingId: s.id, start: to });
        if (!r.ok) return r;
        L.moveTo = null; focusKey(document, ['mb-move-withdraw']);
        if (!r.undo) r.undo = function () { L.moveTo = to; return withdrawMove(r.moveId, true); };
        return r;
      } }));
    out.push(h('p.tf-cap', null, a.first + ' agrees with one tap. Moving is free with ' + a.noticeHours + ' hours of notice.'));
    return out;
  }

  var noteTimer = null;
  function waitBody(v, L) {
    var a = artist(), w = waitEntry(v.client), on = !!w, svId = (v.plan && v.plan.serviceId) || (v.sitting && v.sitting.serviceId), heldNow = upcoming(v.client).length > 0, out = [];
    out.push(h('div.tf-line.tf-line--between', null, h('div.tf-grow', null, h('div.mb-strong', null, 'Tell me if an earlier time opens'), h('div.tf-sub', null, heldNow ? 'Your booking stays as it is unless you take one.' : 'Your quote stays exactly as it is.')),
      ui.toggle({ checked: on, label: 'Tell me if an earlier time opens', key: 'mb-wait', onChange: function (next) {
        var r = next ? TF.store.act('waitlist.join', { serviceId: svId, note: L.note || '' }) : TF.store.act('waitlist.leave', {});
        if (!r.ok) ui.toast(r.error, { tone: 'attention' }); else if (next) reveal('wait'); else ui.toast('Taken off the earlier-time list');
      } })));
    if (on) {
      if (L.note == null) L.note = w.note || '';
      var saved = h('span.mb-saved' + (L.noteSaved ? '.is-on' : ''), { 'aria-live': 'polite' }, ui.icon('check', 14), 'Saved');
      out.push(ui.field({ label: 'A note for ' + a.first + ' (optional)' }, ui.input({ key: 'mb-wait-note', value: L.note, placeholder: 'Mornings suit me best', maxlength: 120, label: 'A note for ' + a.first, onInput: function (val) {
        L.note = val; L.noteSaved = false; saved.classList.remove('is-on'); clearTimeout(noteTimer);
        noteTimer = setTimeout(function () { if (!waitEntry(v.client)) return; L.noteSaved = true; TF.store.act('waitlist.join', { serviceId: svId, note: L.note }); }, 700);
      } })));
      out.push(h('div.tf-line.tf-line--between', null, ui.status('paid', v.offers.length ? 'A time has opened for you' : 'On the list since ' + R.fmtDate(w.joinedAt)), saved));
      out.push(h('p.tf-cap', null, heldNow ? 'If a time opens, everyone waiting hears at once and the first to take it gets it. Moving to it costs nothing more.' : 'If a time opens, everyone waiting hears at once. The first to pay the deposit gets it.'));
    }
    return out;
  }

  function offerCard(of, v) {
    var o = of.offer, e = of.entry, a = artist(), cur = v.sitting && v.sitting.status === 'confirmed' ? v.sitting : null, mv = offerMoves(of, v.client);
    var head = h('div.tf-line.tf-line--between', null, ui.status('waiting', o.kind === 'lastminute' ? 'Last-minute time' : 'An earlier time opened'), h('span.tf-cap', null, mv ? 'First to take it' : 'Open until someone pays'));
    if (mv) {
      /* a date is already held for this tattoo: the offer moves it, and the deposit carries over */
      var dep = Math.min(mv.paidCents, mv.depositCents);
      return h('section.tf-card.tf-card--strong.mb-offer', { 'aria-label': 'An earlier time has opened' }, head,
        h('h3.mb-offer-title', null, h('span.mb-offer-lead', null, 'Move your ' + R.fmtDate(mv.start) + ' sitting to'), h('span.mb-offer-when', null, R.fmtDateTime(o.start))),
        h('p.tf-sub', null, 'Same tattoo, same price' + (mv.total > 1 ? ', sitting ' + mv.index + ' of ' + mv.total : '') + '. ' + (dep ? 'Your ' + amount(dep) + ' deposit carries over.' : 'Nothing changes in what you pay.')),
        ui.button('Take it, nothing more to pay', { kind: v.action ? 'white' : 'primary', big: true, key: 'mb-offer-take:' + o.id, onClick: function () {
          var was = R.fmtDate(mv.start), r = takeAsMove(of, mv);
          if (!r.ok) { ui.toast(r.error, { tone: 'attention' }); return; }
          if (r.undo) ui.undoPill('Moved to ' + R.fmtDateTime(o.start), r.undo, { undone: 'Back to ' + was }); else ui.toast('Moved to ' + R.fmtDateTime(o.start), { tone: 'paid' });
          focusKey(document, ['mb-next-forms', 'mb-next-pay', 'mb-next-care', 'mb-next-msg']);
        } }),
        h('p.tf-cap.mb-centre', null, 'Your ' + R.fmtDateTime(mv.start) + ' time goes back to ' + a.first + '.'));
    }
    return h('section.tf-card.tf-card--strong.mb-offer', { 'aria-label': 'An earlier time has opened' }, head,
      h('div.mb-offer-when', null, R.fmtDateTime(o.start)),
      h('p.tf-sub', null, (of.service ? of.service.name + ', ' : '') + R.fmtDuration(e.minutes) + ', ' + amount(e.priceCents) + (o.discountPct ? ' (' + o.discountPct + '% off)' : '') + '. Deposit ' + amount(e.depositCents) + ' plus ' + R.money(of.feeCents) + ' booking fee.'),
      ui.button('Take it, pay ' + R.money(of.payTodayCents), { kind: v.action ? 'white' : 'primary', big: true, key: 'mb-offer-take:' + o.id, onClick: function () { TF.sheets.open('pay', { kind: 'offer', offerId: o.id }); } }),
      cur ? h('p.tf-cap.mb-centre', null, 'This is a separate booking. Your ' + R.fmtDate(cur.start) + ' sitting stays as it is.')
        : (v.plan && v.plan.status === 'pending' ? h('p.tf-cap.mb-centre', null, 'This replaces your quote for ' + R.fmtDate(sel.planSittings(v.plan.id)[0].start) + '. You pay one deposit, not two.') : null));
  }

  function ringTile(o) {
    var kids = [ui.ring({ value: o.value, size: 68, tone: o.tone, key: o.key, child: o.child, label: o.label, title: o.title }), h('span.mb-ring-title', null, o.title), h('span.mb-ring-sub', null, o.sub)];
    var said = o.subText || o.sub;
    return o.onClick ? h('button.tf-card.tf-card--tight.mb-ring', { onclick: o.onClick, 'data-key': o.key, 'aria-label': o.title + ', ' + said }, kids) : h('div.tf-card.tf-card--tight.mb-ring.is-idle', null, kids);
  }

  function openGroup(ctx, el, id) {
    var L = ctx.local; L.open = id; L.fresh = id; ctx.rerender();
    setTimeout(function () { var g = el.querySelector('[data-group="' + id + '"]'); if (g && g.scrollIntoView) g.scrollIntoView({ block: 'nearest', behavior: ui.reduced() ? 'auto' : 'smooth' }); }, 60);
  }

  TF.screens.register('my-booking', {
    roles: ['client'],
    render: function (el, params, ctx) {
      var L = ctx.local, v = view(), a = artist();
      L.rerender = ctx.rerender;
      if (!v.client || v.stage === 'none') {
        el.appendChild(ui.figure('Hello', 'Send ' + a.first + ' your idea and this page will follow it from quote to healed.'));
        el.appendChild(ui.button('Open ' + a.first + "'s page", { kind: 'primary', big: true, key: 'mb-next-page', onClick: function () { TF.router.go('artist-page'); } }));
        return;
      }
      var unread = unreadFor(v.client);
      /* top: the artist orb is the way back to her page */
      el.appendChild(h('header.mb-top', null,
        h('button.mb-orb', { 'aria-label': a.name + ', open her page', 'data-key': 'mb-orb', onclick: function () { TF.router.go('artist-page'); } }, ui.avatar(a, { size: 44 }),
          h('span.mb-orb-text', null, h('span.mb-orb-name', null, a.first), h('span.mb-orb-sub', null, a.business))),
        ui.iconButton('message', 'Messages', { glass: true, badge: unread || null, key: 'mb-messages', onClick: openThread })));

      /* the one big figure */
      var caption = String(v.caption).replace(', sitting 1 of 1', '').replace(/^Sitting 1 of 1 at /, 'At ');
      var fig = ui.figure(v.figure, caption, { small: String(v.figure).length > 10 });
      el.appendChild(h('div.mb-figure', null, fig));

      /* four dots and one sentence */
      el.appendChild(h('div.mb-timeline', null, planSteps(v) || ui.steps({ labels: stepLabels(), current: v.timeline, label: 'Where your booking is up to' }), h('p.mb-sentence', null, v.doneToday ? 'Sitting done and paid. Three things to do for it today are below.' : sentence(v))));

      /* three rings */
      var rg = v.rings, hc = rg.aftercare, hasPlan = !!v.plan, held = hasPlan && v.plan.status !== 'pending';
      var soon = upcoming(v.client)[0] || null;
      var formsSit = v.action && v.action.kind === 'signForms' ? sel.sitting(v.action.sittingId) : (soon || (held ? v.sitting : null));
      var formsDone = !!(formsSit && formsSit.forms && formsSit.forms.signedAt);
      var careSit = hc ? sel.clientSummary(v.client.id).last : null;
      el.appendChild(h('div.mb-rings', null,
        ringTile({ key: 'mb-ring-paid', title: 'Paid', value: rg.paid, tone: 'paid', label: Math.round(rg.paid * 100) + '%',
          sub: hasPlan ? [h('span', null, amount(rg.paidCents)), h('span', null, 'of ' + amount(held ? rg.totalCents : sel.planMoney(v.plan.id).totalCents))] : 'Nothing yet', subText: hasPlan ? amount(rg.paidCents) + ' of ' + amount(held ? rg.totalCents : sel.planMoney(v.plan.id).totalCents) : null, onClick: function () { openGroup(ctx, el, 'tattoo'); } }),
        ringTile({ key: 'mb-ring-forms', title: 'Forms', value: formsDone ? 1 : 0, tone: 'paid', child: h('span.mb-ring-glyph', { 'aria-hidden': 'true' }, ui.icon(formsDone ? 'check' : 'edit', 22)),
          sub: !formsSit ? 'After the deposit' : (formsDone ? 'Signed' : 'To sign') + (formsSit.total > 1 ? ' for ' + R.fmtDate(formsSit.start).replace(/^\w+ /, '') : ''), onClick: formsSit ? function () { TF.sheets.open('forms', { sittingId: formsSit.id }); } : null }),
        ringTile({ key: 'mb-ring-heal', title: 'Healing', value: hc ? rg.healing : 0, label: hc ? (hc.done ? 'Done' : 'Day ' + hc.day) : null, child: hc ? null : h('span.mb-ring-glyph', { 'aria-hidden': 'true' }, ui.icon('leaf', 22)),
          sub: hc ? (hc.done ? 'All 42 days' : hc.phase.label) : 'After your sitting', onClick: careSit ? function () { TF.sheets.open('aftercare', { sittingId: careSit.id }); } : null })));

      /* the single Next card */
      var nx = nextCard(v);
      el.appendChild(h('section.tf-card.tf-card--strong.mb-next', { 'aria-label': 'Next' },
        over('Next'),
        h('h3.mb-next-title', null, nx.title), h('p.mb-next-text', null, nx.text),
        ui.button(nx.label, { kind: nx.quiet ? null : 'primary', big: true, key: nx.key, onClick: nx.go })));

      /* a second, different quote waiting beside a held date */
      if (v.otherQuote && !replaced(v)) {
        var oq = v.otherQuote, om = sel.planMoney(oq.id), os = sel.planSittings(oq.id)[0];
        el.appendChild(h('section.tf-card.mb-offer', { 'aria-label': 'Another quote' }, ui.status('waiting', a.first + ' has also quoted'),
          h('div.mb-offer-when', null, oq.serviceName + (os ? ', ' + R.fmtDate(os.start) : '')),
          h('p.tf-sub', null, amount(om.depositCents) + ' deposit plus ' + R.money(om.feeCents) + ' booking fee holds it.'),
          ui.button('Pay deposit ' + R.money(om.payTodayCents), { kind: 'white', big: true, key: 'mb-other-pay', onClick: function () { TF.sheets.open('pay', { kind: 'deposit', planId: oq.id }); } })));
      }

      /* an earlier time, when one has opened */
      v.offers.forEach(function (of) { el.appendChild(offerCard(of, v)); });

      /* groups */
      var ups = upcoming(v.client), t = sel.thread(v.client.id), w = waitEntry(v.client), lastMsg = null;
      /* the preview is the last thing said to the client or by them, not the app's echo of their own taps */
      if (t && t.messages.length) lastMsg = t.messages[t.messages.length - 1];        // the latest thing in the thread, whoever caused it
      var groups = h('div.mb-groups' + (L.open ? '.has-open' : ''));
      groups.appendChild(group(L, 'tattoo', { icon: 'image', title: 'My tattoo',
        sub: hasPlan ? v.plan.serviceName + (v.sitting ? ', ' + (v.sitting.total > 1 ? 'sitting ' + v.sitting.index + ' of ' + v.sitting.total + ', ' : '') + R.fmtDate(v.sitting.start) : '') : (v.request ? v.request.size + ', ' + String(v.request.when).toLowerCase() : ''),
        body: function () { return tattooBody(v, L); } }));
      groups.appendChild(group(L, 'messages', { icon: 'message', title: 'Messages', dot: unread ? 'attention' : null,
        sub: lastMsg ? (lastMsg.from === 'artist' ? sel.messageText(lastMsg) : myText(lastMsg, v.client)) : 'Ask ' + a.first + ' anything', body: function () { return messagesBody(v); } }));
      if (ups.length || v.pendingMove) groups.appendChild(group(L, 'move', { icon: 'calendar', title: 'Ask to move', dot: v.pendingMove ? 'waiting' : null,
        sub: v.pendingMove ? 'Waiting for ' + a.first + ', ' + R.fmtDate(v.pendingMove.to) : 'Pick one of ' + a.first + "'s free times", body: function () { return moveBody(v, L); } }));
      if (hasPlan && (ups.length || v.plan.status === 'pending' || w)) groups.appendChild(group(L, 'wait', { icon: 'hourglass', title: 'Earlier time', dot: w ? 'paid' : null,
        sub: w ? 'On. You will hear first if one opens' : 'Tell me if an earlier time opens', body: function () { return waitBody(v, L); } }));
      el.appendChild(groups);
      L.fresh = null;

      el.appendChild(h('p.mb-foot', null, ui.icon('link', 14), 'This page is your personal link. No password needed.'));
    }
  });

  /* ================================================================== FORMS */
  function formsSitting(params) {
    var s = params && params.sittingId ? sel.sitting(params.sittingId) : null;
    if (!s) { var v = view(); s = v.action && v.action.sittingId ? sel.sitting(v.action.sittingId) : v.sitting; }
    return s || null;
  }
  function formsSig(s) { return s ? s.id + ':' + (s.forms.signedAt || 0) + ':' + s.status : 'none'; }
  function sitLine(s, mid) { return (s.total > 1 ? (mid ? 'sitting ' : 'Sitting ') + s.index + ' of ' + s.total + ', ' : '') + R.fmtDateTime(s.start); }

  /** The signature pad: strokes are kept as 0-1 points in `L.strokes` so the pad survives a re-render and a resize. */
  function signaturePad(L, name, onChange) {
    var canvas = h('canvas.mb-pad-canvas', { tabindex: '0', role: 'img', 'aria-label': 'Signature pad. Draw your signature with a finger or mouse, or press Enter to sign with your name', 'data-key': 'mb-sign-pad' });
    var hintEl = h('span.mb-pad-hint', { 'aria-hidden': 'true' }, 'Sign here');
    var clear = ui.button('Clear', { kind: 'quiet', small: true, key: 'mb-sign-clear', onClick: function () { L.strokes = []; L.typed = false; paint(); onChange(); } });
    var typed = ui.button('Use my name', { kind: 'quiet', small: true, key: 'mb-sign-name', onClick: function () { L.strokes = []; L.typed = true; paint(); onChange(); } });
    var box = h('div.mb-pad', null, canvas, hintEl, h('i.mb-pad-line', { 'aria-hidden': 'true' }), h('span.mb-pad-x', { 'aria-hidden': 'true' }, ui.icon('close', 14)), h('span.mb-pad-typed', null, 'Signed by name'));
    var wrap = h('div.mb-sign', null, h('div.tf-line.tf-line--between', null, h('span.mb-strong', null, 'Your signature'), h('span.tf-line.mb-sign-tools', null, typed, clear)), box,
      h('p.tf-cap', null, 'One signature signs both forms: tattoo consent, and medical history and release.'));
    var g = null, w = 0, hgt = 0, cur = null;
    function fit() {
      var r = canvas.getBoundingClientRect(), dpr = Math.min(3, window.devicePixelRatio || 1);
      if (!r.width) return false;
      w = r.width; hgt = r.height; canvas.width = Math.round(w * dpr); canvas.height = Math.round(hgt * dpr);
      g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); return true;
    }
    function drawStroke(pts) {
      if (!pts.length) return;
      g.beginPath();
      if (pts.length === 1) { g.arc(pts[0][0] * w, pts[0][1] * hgt, 1.3, 0, Math.PI * 2); g.fill(); return; }
      g.moveTo(pts[0][0] * w, pts[0][1] * hgt);
      for (var i = 1; i < pts.length - 1; i++) { var mx = (pts[i][0] + pts[i + 1][0]) / 2 * w, my = (pts[i][1] + pts[i + 1][1]) / 2 * hgt; g.quadraticCurveTo(pts[i][0] * w, pts[i][1] * hgt, mx, my); }
      g.lineTo(pts[pts.length - 1][0] * w, pts[pts.length - 1][1] * hgt); g.stroke();
    }
    function paint() {
      if (!g && !fit()) return;
      g.clearRect(0, 0, w, hgt); g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.lineWidth = 2.4; g.lineCap = 'round'; g.lineJoin = 'round';
      if (L.typed) {
        /* the system face in a light italic: the same on every platform, never a novelty script */
        var size = 34, face = 'px -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
        g.font = 'italic 300 ' + size + face;
        while (size > 18 && g.measureText(name).width > w - 72) { size -= 2; g.font = 'italic 300 ' + size + face; }
        g.textBaseline = 'alphabetic'; g.fillText(name, 46, hgt * 0.7 - 8);
      }
      (L.strokes || []).forEach(drawStroke);
      var has = hasInk(L);
      box.classList.toggle('has-ink', has); box.classList.toggle('is-typed', !!L.typed); clear.disabled = !has;
    }
    function point(e) { var r = canvas.getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))]; }
    canvas.addEventListener('pointerdown', function (e) {
      if (e.button != null && e.button > 0) return;
      e.preventDefault(); if (!g) fit();
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* older browsers */ }
      if (L.typed) { L.typed = false; L.strokes = []; }
      cur = [point(e)]; L.strokes = L.strokes || []; L.strokes.push(cur); L.drawing = true; paint();
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!cur) return; e.preventDefault();
      var list = e.getCoalescedEvents ? e.getCoalescedEvents() : null; if (!list || !list.length) list = [e];
      list.forEach(function (ev) { var p = point(ev), q = cur[cur.length - 1]; if (Math.abs(p[0] - q[0]) * w + Math.abs(p[1] - q[1]) * hgt >= 1.5) cur.push(p); });
      paint();
    });
    function end() { if (!cur) return; cur = null; L.drawing = false; paint(); onChange(); if (L.stale && L.rebuild) { L.stale = false; L.rebuild(); } }
    canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('touchstart', function (e) { e.preventDefault(); }, { passive: false });
    canvas.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); L.strokes = []; L.typed = true; paint(); onChange(); } else if (e.key === 'Backspace' || e.key === 'Delete') { L.strokes = []; L.typed = false; paint(); onChange(); } });
    function first() { if (canvas.isConnected && fit()) paint(); else if (canvas.isConnected) setTimeout(first, 60); }
    if (window.requestAnimationFrame) requestAnimationFrame(first); setTimeout(first, 80);
    wrap.focusPad = function () { canvas.focus(); };
    return wrap;
  }
  function hasInk(L) {
    if (L.typed) return true;
    var n = 0; (L.strokes || []).forEach(function (s) { n += s.length; });
    return n >= 6;
  }

  function answerList(answers) {
    return h('ul.mb-answers', null, R.MEDICAL.map(function (q, i) {
      return h('li' + (answers[i] ? '.is-yes' : ''), null, h('span.tf-grow', null, q), h('span.mb-answer', null, answers[i] ? h('i.tf-dot.tf-dot--waiting') : null, answers[i] ? 'Yes' : 'No'));
    }));
  }

  function formsRender(el, params, ctx) {
    var L = ctx.local, s = formsSitting(params), a = artist();
    L.rebuild = function () { var y = el.scrollTop; ui.clear(el); formsRender(el, params, ctx); el.scrollTop = y; };
    L.sig = formsSig(s);
    if (!s) { el.appendChild(h('p.tf-sub', null, 'There are no forms to sign yet. They open once your date is held.')); el.appendChild(ui.button('Close', { block: true, key: 'mb-forms-close', onClick: function () { ctx.close(); } })); return; }
    var fs = sel.formsStatus(s.id), c = sel.client(s.clientId);

    /* signed: either just now, or opened again later */
    if (fs.signed) {
      var f = s.forms, just = !!L.justSigned;
      el.appendChild(h('div.mb-done' + (just ? '.is-fresh' : ''), { role: 'status' }, ui.ring({ value: 1, size: 96, tone: 'paid', key: just ? 'mb-forms-ring' : null, child: h('span.mb-done-tick', { 'aria-hidden': 'true' }, ui.icon('check', 40)) }),
        h('h3.tf-title', null, just ? 'Signed just now' : 'Forms signed'), h('p.tf-sub.mb-centre', null, 'Both forms are signed for ' + sitLine(s, true) + '. ' + a.first + ' can see them now.')));
      if (f.flags && f.flags.length) el.appendChild(h('div.mb-why', null, wellIcon('alert'), h('p.tf-grow', null, a.first + ' will check ' + R.plural(f.flags.length, 'answer') + ' with you before starting. Nothing else to do.')));
      el.appendChild(h('div.tf-card', null, over('Your answers'), answerList(f.answers || []),
        h('div.mb-answers-foot', null, h('span.tf-grow', null, 'Sharing photos of your tattoo'), h('span.mb-answer', null, f.photoOk ? 'OK' : 'Please do not'))));
      el.appendChild(h('p.tf-cap.mb-centre', null, 'Signed ' + R.fmtDateTime(f.signedAt) + '. If something changes before your sitting, message ' + a.first + '.'));
      el.appendChild(h('div.tf-sheet-foot.mb-sheet-foot', null, ui.button('Done', { kind: 'primary', big: true, key: 'mb-forms-done', onClick: function () { ctx.close(); } })));
      if (just) focusKey(el, ['mb-forms-done']);   // the first change after opening re-renders through here, later ones through onState
      return;
    }
    if (s.status === 'pending') {
      el.appendChild(h('div.mb-why', null, wellIcon('lock'), h('p.tf-grow', null, 'Forms open once the deposit is paid and your date is held.')));
      el.appendChild(ui.button('Pay deposit', { kind: 'primary', big: true, key: 'mb-forms-pay', onClick: function () { ctx.close(); TF.sheets.open('pay', { kind: 'deposit', planId: s.planId }); } }));
      return;
    }

    var last = fs.canNothingChanged ? lastSigned(s.clientId, s.id) : null;
    if (L.mode == null) L.mode = last ? 'same' : 'first';
    if (!L.answers) L.answers = L.mode === 'first' ? [null, null, null, null, null] : last.forms.answers.slice();
    if (L.photoOk == null) L.photoOk = last ? last.forms.photoOk === true : false;   // publishing photos is opt-in
    if (!L.strokes) L.strokes = [];

    /* later sittings: nothing changed */
    if (L.mode === 'same') {
      el.appendChild(h('div.mb-forms-intro', null, h('h3.tf-title', null, 'Anything changed since ' + R.fmtDate(last.forms.signedAt) + '?'), h('p.tf-sub', null, sitLine(s) + '. These are the answers you signed last time.')));
      el.appendChild(h('div.tf-card', null, answerList(last.forms.answers), h('div.mb-answers-foot', null, h('span.tf-grow', null, 'Sharing photos of your tattoo'), h('span.mb-answer', null, last.forms.photoOk ? 'OK' : 'Please do not'))));
      el.appendChild(h('p.tf-cap.mb-centre', null, 'Signing again confirms the same answers and the same consent, with your saved signature.'));
      el.appendChild(h('div.tf-sheet-foot.mb-sheet-foot', null, h('div.tf-stack.tf-stack--tight', null,
        ui.button('Nothing changed, sign', { kind: 'primary', big: true, key: 'mb-forms-same', onClick: function () {
          L.justSigned = true; var r = TF.store.act('forms.sign', { sittingId: s.id, nothingChanged: true });
          if (!r.ok) { L.justSigned = false; ui.toast(r.error, { tone: 'attention' }); }
        } }),
        ui.button('Something changed', { kind: 'quiet', block: true, key: 'mb-forms-changed', onClick: function () { L.mode = 'changed'; L.rebuild(); el.scrollTop = 0; focusKey(el, ['mb-forms-unchanged']); } }))));
      return;
    }

    /* the full form */
    var refs = {}, total = 7;
    function count() { return L.answers.filter(function (x) { return x != null; }).length + (L.consent ? 1 : 0) + (hasInk(L) ? 1 : 0); }
    function missing() {
      var left = L.answers.filter(function (x) { return x == null; }).length;
      if (left) return { text: left === 5 ? 'Answer the five questions' : R.plural(left, 'question') + ' left to answer', at: refs['q' + L.answers.indexOf(null)] };
      if (!L.consent) return { text: 'Tick that you have read the 5 points', at: refs.consent };
      if (!hasInk(L)) return { text: 'Add your signature', at: refs.sign };
      return null;
    }
    function sync() {
      var n = count(), miss = missing();
      refs.ring.setValue(n / total); refs.ringLabel.textContent = n + ' of ' + total;
      refs.btn.classList.toggle('is-waiting', !!miss); refs.btn.setAttribute('aria-disabled', miss ? 'true' : 'false');
      refs.hint.textContent = miss ? miss.text : 'Ready. This signs both forms for ' + R.fmtDate(s.start) + '.';
      refs.hint.className = 'tf-hint mb-centre' + (miss ? (L.tried ? ' tf-hint--bad' : '') : ' tf-hint--good');
    }
    var ringLabel = h('span.mb-prog-label', null, '');
    refs.ringLabel = ringLabel;
    refs.ring = ui.ring({ value: count() / total, size: 52, tone: 'paid', key: 'mb-forms-prog:' + s.id, child: h('span.mb-ring-glyph', { 'aria-hidden': 'true' }, ui.icon('edit', 18)) });
    el.appendChild(h('div.mb-forms-intro.tf-line', null, refs.ring, h('div.tf-grow', null, h('div.mb-strong', null, L.mode === 'changed' ? 'Update what changed' : 'About a minute'), h('div.tf-sub', null, sitLine(s) + '. ', ringLabel))));

    if (L.mode === 'changed') el.appendChild(h('div.mb-back-row', null, ui.button('Nothing changed after all', { kind: 'quiet', small: true, icon: 'back', key: 'mb-forms-unchanged', onClick: function () {
      L.mode = 'same'; L.answers = null; L.consent = false; L.consentOpen = false; L.strokes = []; L.typed = false; L.tried = false; L.photoOk = null; L.rebuild(); el.scrollTop = 0; focusKey(el, ['mb-forms-same']);
    } })));

    /* five medical questions */
    var qs = h('div.tf-card.mb-qs', null, over('Do any of these apply to you?'),
      ui.button('None of these apply', { block: true, icon: 'check', key: 'mb-q-none', onClick: function () {
        L.answers = R.MEDICAL.map(function () { return false; }); L.rebuild();
        var c = el.querySelector('.mb-consent'); if (c && c.scrollIntoView) c.scrollIntoView({ block: 'start', behavior: ui.reduced() ? 'auto' : 'smooth' });
        focusKey(el, ['mb-consent-read']);
      } }));
    R.MEDICAL.forEach(function (q, i) {
      var note = h('p.mb-q-note', { 'aria-live': 'polite' });
      function paintNote() { note.textContent = L.answers[i] === true ? a.first + ' will see this and check with you before starting.' : ''; note.classList.toggle('is-on', L.answers[i] === true); }
      function pill(val, text) {
        var b = h('button.mb-yn', { 'aria-pressed': L.answers[i] === val ? 'true' : 'false', 'aria-label': q + ': ' + text, 'data-key': 'mb-q:' + i + ':' + (val ? 'yes' : 'no'), onclick: function () {
          L.answers[i] = val; no.setAttribute('aria-pressed', val === false ? 'true' : 'false'); yes.setAttribute('aria-pressed', val === true ? 'true' : 'false'); row.classList.add('is-answered'); paintNote(); sync();
        } }, text);
        return b;
      }
      var no = pill(false, 'No'), yes = pill(true, 'Yes');
      var row = h('div.mb-q' + (L.answers[i] != null ? '.is-answered' : ''), null, h('div.tf-line.tf-line--between', null, h('span.mb-q-text.tf-grow', null, q), h('span.mb-yn-pair', { role: 'group', 'aria-label': q }, no, yes)), note);
      refs['q' + i] = row; paintNote(); qs.appendChild(row);
    });
    el.appendChild(qs);

    /* consent: collapsed, with one tick */
    var points = h('ol.mb-points', { id: 'mb-points', hidden: L.consentOpen ? null : true }, R.CONSENT.map(function (p) { return h('li', null, p); }));
    var reveal = h('button.mb-reveal', { 'aria-expanded': L.consentOpen ? 'true' : 'false', 'aria-controls': 'mb-points', 'data-key': 'mb-consent-read', onclick: function () {
      L.consentOpen = !L.consentOpen; points.hidden = !L.consentOpen; reveal.setAttribute('aria-expanded', L.consentOpen ? 'true' : 'false'); revealText.textContent = L.consentOpen ? 'Hide the 5 points' : 'Read the 5 points';
    } }), revealText = h('span', null, L.consentOpen ? 'Hide the 5 points' : 'Read the 5 points');
    reveal.appendChild(revealText); reveal.appendChild(h('span.mb-group-chev', { 'aria-hidden': 'true' }, ui.icon('down', 18)));
    var consent = h('div.tf-card.mb-consent', null, over('Consent'), reveal, points,
      h('div.tf-line.mb-consent-tick', null, ui.check({ checked: !!L.consent, label: 'I have read the 5 points and agree', key: 'mb-consent', onChange: function (on) { L.consent = on; sync(); } }),
        h('span.tf-grow', { onclick: function () { consent.querySelector('.tf-check').click(); } }, 'I have read the 5 points and agree')));
    refs.consent = consent; el.appendChild(consent);

    /* photo sharing */
    el.appendChild(h('div.tf-card.mb-share', null, h('div.tf-line.tf-line--between', null, h('div.tf-grow', null, h('div.mb-strong', null, 'OK to share photos of my tattoo'), h('div.tf-sub', null, 'On ' + a.first + "'s page and socials. Your name is never shown.")),
      ui.toggle({ checked: L.photoOk, label: 'OK to share photos of my tattoo', key: 'mb-photo-ok', onChange: function (on) { L.photoOk = on; } }))));

    /* one signature */
    var pad = signaturePad(L, c ? c.name : 'Signed', sync);
    refs.sign = pad; el.appendChild(h('div.tf-card', null, pad));

    refs.hint = h('p.tf-hint.mb-centre', { 'aria-live': 'polite' });
    refs.btn = ui.button('Sign both forms', { kind: 'primary', big: true, key: 'mb-forms-sign', onClick: function () {
      var miss = missing();
      if (miss) {
        if (miss.at) { miss.at.scrollIntoView({ block: 'center', behavior: ui.reduced() ? 'auto' : 'smooth' }); miss.at.classList.remove('is-nudge'); void miss.at.offsetWidth; miss.at.classList.add('is-nudge'); }
        L.tried = true; sync(); return;
      }
      L.justSigned = true;
      var r = TF.store.act('forms.sign', { sittingId: s.id, answers: L.answers.slice(), consent: true, signature: true, photoOk: !!L.photoOk });
      if (!r.ok) { L.justSigned = false; ui.toast(r.error, { tone: 'attention' }); } else el.scrollTop = 0;
    } });
    el.appendChild(h('div.tf-sheet-foot.mb-sheet-foot', null, h('div.tf-stack.tf-stack--tight', null, refs.btn, refs.hint)));
    sync();
  }

  TF.sheets.register('forms', {
    title: function (params) { var s = formsSitting(params); return s && s.forms && s.forms.signedAt ? 'Your forms' : 'Before your sitting'; },
    tall: true,
    render: formsRender,
    onClose: function () { refocus(['mb-next-forms', 'mb-ring-forms', 'mb-next-care', 'mb-next-pay', 'mb-next-msg']); },
    onState: function (st, el, ctx) {
      var L = ctx.local, s = formsSitting(ctx.params);
      if (L.sig === formsSig(s)) return;               // nothing about these forms changed: leave the pad alone
      if (L.drawing) { L.stale = true; return; }
      if (ctx.setTitle) ctx.setTitle(s && s.forms.signedAt ? 'Your forms' : 'Before your sitting');
      ui.clear(el); formsRender(el, ctx.params, ctx); el.scrollTop = 0;
    }
  });

  /* ================================================================== AFTERCARE */
  /** The 42-day ring: five phase arcs, filled up to today, with a marker on today. */
  function careRing(care, started) {
    var size = 232, sw = 12, r = (size - sw) / 2 - 4, cx = size / 2, cy = size / 2, gap = 3.2, total = R.AFTERCARE_DAYS;
    function pt(deg) { var t = (deg - 90) * Math.PI / 180; return [cx + r * Math.cos(t), cy + r * Math.sin(t)]; }
    function arc(a0, a1) { var p = pt(a0), q = pt(a1); return 'M' + p[0].toFixed(2) + ' ' + p[1].toFixed(2) + 'A' + r + ' ' + r + ' 0 ' + (a1 - a0 > 180 ? 1 : 0) + ' 1 ' + q[0].toFixed(2) + ' ' + q[1].toFixed(2); }
    var s = svg('svg', { viewBox: '0 0 ' + size + ' ' + size, width: size, height: size, 'aria-hidden': 'true' });
    var day = started ? (care.done ? total : care.day) : 0;
    R.AFTERCARE.forEach(function (ph, i) {
      var a0 = (ph.from - 1) / total * 360 + gap / 2, a1 = ph.to / total * 360 - gap / 2;
      s.appendChild(svg('path', { d: arc(a0, a1), 'class': 'mb-care-track' + (started && i === care.index && !care.done ? ' is-now' : ''), 'stroke-width': sw }));
      var f = Math.max(0, Math.min(1, (day - (ph.from - 1)) / (ph.to - ph.from + 1)));
      /* a sliver shorter than the marker would only show as a stub beside it */
      if ((a1 - a0) * f > 12 || f >= 1) s.appendChild(svg('path', { d: arc(a0, a0 + (a1 - a0) * f), 'class': 'mb-care-fill', 'stroke-width': sw }));
    });
    if (started && !care.done) {
      var ph = care.phase, b0 = (ph.from - 1) / total * 360 + gap / 2, b1 = ph.to / total * 360 - gap / 2, f = (day - (ph.from - 1)) / (ph.to - ph.from + 1), m = pt(b0 + (b1 - b0) * f);
      s.appendChild(svg('circle', { cx: m[0].toFixed(2), cy: m[1].toFixed(2), r: 9, 'class': 'mb-care-mark' }));
    }
    return h('div.mb-care-ring', { role: 'img', 'aria-label': started ? (care.done ? 'All 42 days done' : 'Day ' + care.day + ' of 42, ' + care.phase.label) : 'Aftercare has not started' }, s,
      h('div.mb-care-in', null, h('span.mb-care-day', null, started ? (care.done ? 'Healed' : 'Day ' + care.day) : '42 days'), h('span.mb-care-of', null, started ? (care.done ? '42 days done' : 'of 42, ' + care.phase.label.toLowerCase()) : 'starts at your sitting')));
  }

  var WORRY = ['All good', 'A bit red', 'Worried'];
  function careRender(el, params, ctx) {
    var L = ctx.local, a = artist(), v = view(), s = params && params.sittingId ? sel.sitting(params.sittingId) : null;
    if (!s && v.client) s = sel.clientSummary(v.client.id).last || v.sitting;
    var started = !!(s && s.status === 'completed'), care = started ? R.aftercare(s.finishedAt || s.start, TF.now()) : R.aftercare(TF.now(), TF.now());
    var today = started ? care.index : 0;
    if (L.phase == null) L.phase = today;
    var ph = R.AFTERCARE[L.phase], isToday = started && !care.done && L.phase === today;

    el.appendChild(h('div.mb-care-top', null, careRing(care, started),
      h('p.tf-sub.mb-centre', null, started ? (s.serviceName + (s.total > 1 ? ', sitting ' + s.index + ' of ' + s.total : '') + ', ' + R.fmtDate(s.finishedAt || s.start)) : 'Your aftercare starts the day ' + a.first + ' finishes. Here is what to expect.')));

    /* the five phases */
    el.appendChild(h('div.mb-phases', { role: 'group', 'aria-label': 'The five phases' }, R.AFTERCARE.map(function (p, i) {
      var past = started && (care.done || i < today);
      return h('button.mb-phase' + (past ? '.is-past' : '') + (started && !care.done && i === today ? '.is-today' : ''), { 'aria-pressed': i === L.phase ? 'true' : 'false', 'data-key': 'mb-phase:' + i, 'aria-label': p.label + ', day ' + p.from + ' to ' + p.to + (started && !care.done && i === today ? ', today' : ''),
        onclick: function () { L.phase = i; L.rebuild(); } }, h('i', { 'aria-hidden': 'true' }), h('span.mb-phase-name', null, p.label), h('span.mb-phase-days', null, p.from + '-' + p.to));
    })));

    /* three plain instructions */
    el.appendChild(h('div.tf-card.mb-tips', null,
      h('div.tf-line.tf-line--between', null, over(isToday ? 'Today, day ' + care.day : 'Day ' + ph.from + ' to ' + ph.to), !isToday && started && !care.done ? ui.button('Back to today', { kind: 'quiet', small: true, key: 'mb-phase-today', onClick: function () { L.phase = today; L.rebuild(); } }) : null),
      h('h3.mb-tips-title', null, ph.label),
      h('ol.mb-tips-list', null, ph.tips.map(function (t, i) { return h('li', null, h('span.mb-tip-n', { 'aria-hidden': 'true' }, String(i + 1)), h('span.tf-grow', null, t)); }))));

    /* the daily check-in */
    if (started && !care.done) {
      var key = 'checkin:' + s.id + ':' + care.day, sentKey = 'checkin-sent:' + s.id + ':' + care.day, val = uiFlag(key) || null, card = h('div.tf-card.mb-check', null, over('How is it today?'));
      card.appendChild(ui.chips({ label: 'How is it today', key: 'mb-checkin', value: val, options: WORRY, onChange: function (x) { if (x === 'Worried' && L.worry == null) L.worry = 'Day ' + care.day + ' and I am a bit worried about how it is healing. Could you take a look?'; TF.store.act('ui.set', { key: key, value: x }); } }));
      if (val === 'All good') card.appendChild(h('div', { role: 'status' }, ui.status('paid', 'Noted for day ' + care.day + '. See you tomorrow.')));
      else if (val === 'A bit red') {
        card.appendChild(h('div', { role: 'status' }, ui.status('waiting', 'Noted for day ' + care.day)));
        card.appendChild(h('p.tf-sub', null, care.day <= 7 ? 'Some redness and warmth is normal in the first week.' : 'A little pink can linger while it settles.', ' If it spreads, feels hot or weeps, tell ' + a.first + '.'));
        card.appendChild(ui.button('Message ' + a.first, { icon: 'message', small: true, key: 'mb-check-msg', onClick: function () { ctx.close(); openThread(); } }));
      } else if (val === 'Worried') {
        if (uiFlag(sentKey)) {
          card.appendChild(h('div', { role: 'status' }, ui.status('paid', 'Sent to ' + a.first + '. She usually replies within a day.')));
          card.appendChild(h('p.tf-sub', null, 'If it is hot, swollen or you feel unwell, see a doctor today.'));
          card.appendChild(ui.button('Open conversation', { icon: 'message', small: true, key: 'mb-check-open', onClick: function () { ctx.close(); openThread(); } }));
        } else {
          if (L.worry == null) L.worry = 'Day ' + care.day + ' and I am a bit worried about how it is healing. Could you take a look?';
          card.appendChild(ui.field({ label: 'Message to ' + a.first, hint: 'If it is hot, swollen or you feel unwell, see a doctor today.' }, ui.input({ key: 'mb-worry', multiline: true, rows: 3, value: L.worry, maxlength: 400, label: 'Message to ' + a.first, onInput: function (x) { L.worry = x; send.disabled = !x.trim(); } })));
          var send = ui.button('Send to ' + a.first, { kind: 'primary', block: true, icon: 'send', key: 'mb-worry-send', disabled: !L.worry.trim(), onClick: function () {
            var text = L.worry.trim(); if (!text) return;
            var r = TF.store.act('message.send', { clientId: s.clientId, text: text });
            if (!r.ok) { ui.toast(r.error, { tone: 'attention' }); return; }
            L.worry = null; TF.store.act('ui.set', { key: sentKey, value: true }); focusKey(el, ['mb-check-open']);
          } });
          card.appendChild(send);
        }
      }
      el.appendChild(card);
    } else if (started) {
      el.appendChild(h('div.mb-why', null, wellIcon('sun'), h('p.tf-grow', null, 'All 42 days are done. Sunscreen keeps the lines crisp, and ' + a.first + ' would love a healed photo.')));
      el.appendChild(ui.button('Message ' + a.first, { icon: 'message', block: true, key: 'mb-check-msg', onClick: function () { ctx.close(); openThread(); } }));
    }
  }

  TF.sheets.register('aftercare', {
    title: 'Aftercare',
    tall: true,
    onClose: function () { refocus(['mb-next-care', 'mb-ring-heal']); },
    render: function (el, params, ctx) {
      var L = ctx.local;
      L.rebuild = function () { var y = el.scrollTop; ui.clear(el); careRender(el, params, ctx); el.scrollTop = y; var n = el.querySelector('[data-key="mb-phase:' + L.phase + '"]'); if (n) n.focus({ preventScroll: true }); };
      careRender(el, params, ctx);
    }
  });
})();
