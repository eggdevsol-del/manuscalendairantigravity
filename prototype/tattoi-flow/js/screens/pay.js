/* Tattoi Flow: the Pay sheet. One sheet for every payment in the prototype.
   TF.sheets.open('pay', { kind: 'deposit', planId })      a quote's deposit (all sittings in one bundle)
                         { kind: 'balance', sittingId }    the rest of one sitting
                         { kind: 'booknow', serviceId, start }   a book-now service: books and pays in one go
                         { kind: 'offer', offerId }        an earlier time or last-minute offer, first payer wins
   Closes with { paid: true, ... } or { declined: true }; otherwise with nothing.
   Also exports TF.parts.payLines(o): the split bar with its plain money rows.
     o = { key, parts: [{ value, tone, label, amount, now: true (the part being paid) }],
           rows: [{ label, value (text), total: true }] }  ->  node with .fill() (the paying part turns to paid).
   Parts worth nothing are left out, so the bar always ends on a rounded segment. */
(function () {
  'use strict';
  var TF = window.TF, ui = TF.ui, h = ui.h, R = TF.rules, sel = TF.sel;
  var FEE_LABEL = 'Booking fee, 3.4% (min A$5)';
  var TEST_CARD = '4242424242424242';
  var CONFIRM_MS = 1250;

  /* ------------------------------------------------------------------ small helpers */
  function act(name, payload) { return TF.store.act(name, payload); }
  function artist() { return TF.store.get().artist; }
  function digits(v) { return String(v || '').replace(/\D/g, ''); }
  function groupCard(v) { return digits(v).slice(0, 16).replace(/(\d{4})(?=\d)/g, '$1 '); }
  function groupExp(v) { var d = digits(v).slice(0, 4); return d.length > 2 ? d.slice(0, 2) + '/' + d.slice(2) : d; }
  /** An expiry that is always three years ahead of the demo clock, so the test card never goes stale. */
  function testExpiry() { var d = new Date(TF.now()); return ('0' + (d.getMonth() + 1)).slice(-2) + '/' + String(d.getFullYear() + 3).slice(-2); }
  function expiryOk(v) {
    var m = /^(\d{2})\/(\d{2})$/.exec(v || ''); if (!m) return false;
    var mm = +m[1], yy = 2000 + +m[2], d = new Date(TF.now());
    return mm >= 1 && mm <= 12 && (yy > d.getFullYear() || (yy === d.getFullYear() && mm >= d.getMonth() + 1));
  }
  function cardState(c) {
    var n = digits(c.number);
    if (!n && !c.exp && !c.cvc) return { ok: false, hint: 'Tap "Use test card" to fill these in.' };
    if (n.length && TEST_CARD.indexOf(n) !== 0) return { ok: false, bad: true, hint: 'Test card only. Please do not type a real one.' };
    if (n !== TEST_CARD) return { ok: false, hint: 'The test card is 4242 4242 4242 4242.' };
    if (!expiryOk(c.exp)) return { ok: false, hint: 'Add a future expiry, like ' + testExpiry() + '.' };
    if (digits(c.cvc).length !== 3) return { ok: false, hint: 'Add any three digits as the code.' };
    return { ok: true, hint: 'Test card ready.' };
  }
  function methodWord(m) { return m === 'card' ? 'by card' : m === 'cash' ? 'in cash' : 'with wallet'; }
  /** "8 Dec": a date without its weekday, for the one-line summary of several sittings. */
  function shortDate(d) { return R.fmtDate(d).replace(/^\S+\s/, ''); }
  /** "8 to 29 Dec" inside one month, "29 Dec to 12 Jan" across two. */
  function dateSpan(a, b) {
    var x = new Date(a), y = new Date(b), same = x.getMonth() === y.getMonth() && x.getFullYear() === y.getFullYear();
    return (same ? String(x.getDate()) : shortDate(a)) + ' to ' + shortDate(b);
  }
  /** "Paid today, with wallet" on the day itself, "Paid Tue 8 Dec, by card" afterwards. */
  function paidLabel(pay) { return (R.sameDay(pay.at, TF.now()) ? 'Paid today, ' : 'Paid ' + R.fmtDate(pay.at) + ', ') + methodWord(pay.method); }
  function focusNode(n) { if (n && n.focus) { try { n.focus({ preventScroll: true }); } catch (e) { n.focus(); } } }

  /* ------------------------------------------------------------------ TF.parts.payLines */
  function payLines(o) {
    var parts = (o.parts || []).filter(function (p) { return p.value > 0; });
    var split = ui.splitBar({ key: o.key, height: o.height || 16, parts: parts });
    var el = h('div.pay-lines', null, split,
      h('div.pay-rows', null, (o.rows || []).map(function (r) {
        var row = ui.kv(r.label, r.value, { total: r.total }); if (r.key) row.setAttribute('data-row', r.key); return row;
      })));
    var nowIndex = -1; parts.forEach(function (p, i) { if (p.now) nowIndex = i; });
    var nodes = split.querySelectorAll('.tf-split-part'), keys = split.querySelectorAll('.tf-split-legend > span');
    if (nowIndex >= 0 && nodes[nowIndex]) nodes[nowIndex].classList.add('pay-now-part');
    /** The part being paid fills with the paid colour, left to right; its legend swatch and word follow. */
    el.fill = function (ms) {
      var n = nodes[nowIndex], k = keys[nowIndex]; if (!n) return;
      ms = ms || 1000;
      n.style.setProperty('--pay-fill-ms', ms + 'ms');
      void n.offsetWidth; n.classList.add('is-filling');
      if (!k) return;
      var sw = k.querySelector('.tf-split-key'), word = k.childNodes[1];
      if (sw) { sw.style.transition = 'background-color ' + ms + 'ms linear'; sw.style.background = 'var(--paid)'; }
      if (word && word.nodeType === 3) { word.nodeValue = 'Paying'; setTimeout(function () { word.nodeValue = 'Paid'; }, ms); }
    };
    el.split = split;
    return el;
  }
  TF.parts = TF.parts || {};
  if (typeof TF.parts.payLines !== 'function') TF.parts.payLines = payLines;

  /* ------------------------------------------------------------------ the model: everything the sheet shows
     state 'due' (can pay) | 'paid' (done, show the next step) | 'gone' (cannot be paid any more, says why) */
  function gone(base, title, text, button, tone) {
    base.state = 'gone'; base.gone = { title: title, text: text, button: button || null, tone: tone || 'attention' };
    return base;
  }
  function messageButton(clientId, ctx) {
    var a = artist();
    return { label: 'Message ' + a.first, icon: 'message', run: function () { ctx.close(); TF.router.go('thread-' + clientId); } };
  }
  function closeButton(label, ctx) { return { label: label, run: function () { ctx.close(); } }; }

  function formsNext(s, ctx) {
    if (!s || s.forms.signedAt || s.status !== 'confirmed') return null;
    return { title: 'Sign your forms', sub: '1 minute, one signature for both', icon: 'edit',
      run: function () { leaveThen(ctx, { paid: true, sittingId: s.id }, function () { TF.sheets.open('forms', { sittingId: s.id }); }); } };
  }
  /** Close this sheet, let the screen underneath settle (it may change route), then open the next thing. */
  function leaveThen(ctx, result, fn) {
    ctx.close(result);
    setTimeout(fn, 140);
  }

  /** What is paid on a sitting day is never shown without its booking fee. */
  function withFee(cents) { return cents ? R.money(cents) + ' + ' + R.money(R.clientFee(cents)) + ' booking fee' : R.money(0); }
  function feesOn(list) { return list.reduce(function (t, c) { return t + (c ? R.clientFee(c) : 0); }, 0); }
  function laterAmount(cents, each) { var fee = feesOn(each); return cents ? R.money(cents) + ' + ' + R.money(fee) + (each.length > 1 ? ' in booking fees' : ' booking fee') : R.money(0); }
  function planDots(list, nowIds, mode) {
    return list.filter(function (s) { return s.status !== 'cancelled' || nowIds.indexOf(s.id) >= 0; }).map(function (s) {
      var rem = sel.remaining(s), isNow = nowIds.indexOf(s.id) >= 0, note, state;
      if (mode === 'deposit') {
        state = 'now'; note = R.money(s.depositCents) + ' today, ' + withFee(s.priceCents - s.depositCents) + ' on the day';
      } else if (mode === 'held') {
        state = 'done'; note = rem ? withFee(rem) + ' on the day' : 'Paid in full';
      } else if (isNow) {
        state = mode === 'settled' ? 'done' : 'now'; note = mode === 'settled' ? 'Paid in full' : R.money(rem) + ' now';
      } else if (!rem) { state = 'done'; note = s.cash ? 'Paid in cash' : 'Paid in full'; }
      else { state = 'later'; note = withFee(rem) + ' on the day'; }
      return { id: s.id, index: s.index, total: s.total, start: s.start, minutes: s.minutes, state: state, note: note };
    });
  }

  function planModel(m, plan, ctx, L) {
    var a = artist(), pm = sel.planMoney(plan.id), list = sel.planSittings ? sel.planSittings(plan.id) : plan.sittings.map(sel.sitting);
    list = (list || []).filter(Boolean).sort(function (x, y) { return x.start - y.start; });
    var n = list.length || 1, first = list[0], many = n > 1, balance = Math.max(0, pm.totalCents - pm.depositCents);
    var offerWord = plan.source === 'waitlist' ? 'earlier time' : plan.source === 'lastminute' ? 'last-minute offer' : null;
    m.clientId = plan.clientId; m.planId = plan.id;
    m.who = a; m.headTitle = a.name;
    m.headSub = plan.serviceName + (many ? ', ' + n + ' sittings' : ', ' + R.fmtDuration(plan.minutes)) + (offerWord ? ', ' + offerWord : '');
    m.where = a.business + ', ' + a.address;

    if (plan.status === 'accepted') {
      var pay = sel.payment(plan.depositPaymentId), open = list.filter(function (s) { return s.status === 'confirmed'; });
      var left = list.reduce(function (t, s) { return t + (s.status === 'cancelled' ? 0 : sel.remaining(s)); }, 0);
      var paidSoFar = list.reduce(function (t, s) { return t + (s.status === 'cancelled' ? 0 : s.paidCents); }, 0);
      m.state = 'paid';
      m.figure = many ? 'Dates held' : 'Date held';
      m.caption = first ? (many ? 'First sitting ' : '') + R.fmtDateTime((open[0] || first).start) : '';
      var lefts = list.map(function (s) { return s.status === 'cancelled' ? 0 : sel.remaining(s); }).filter(Boolean), leftFee = feesOn(lefts);
      m.parts = [{ value: paidSoFar, tone: 'paid', label: 'Paid', amount: R.money(paidSoFar) }, { value: left, tone: 'hatch', label: many ? 'On the days' : 'On the day', amount: laterAmount(left, lefts) }];
      m.rows = [{ label: pay ? paidLabel(pay) : 'Deposit paid', value: R.money(pay ? pay.clientTotalCents : pm.payTodayCents), key: 'paid' }];
      if (left) m.rows.push({ label: (lefts.length > 1 ? 'Left to pay over ' + lefts.length + ' sitting days, booking fees included' : 'Left to pay on the day, booking fee included'), value: R.money(left + leftFee), key: 'left' });
      m.dots = planDots(list, [], 'held');
      m.next = formsNext(open[0], ctx);
      m.receipt = receiptLine(plan.clientId);
      return m;
    }
    if (plan.status === 'lapsed') return gone(m, 'This quote lapsed', (many ? 'The dates were' : 'Your date was') + ' held for 48 hours and then released. Nothing was charged. Ask ' + a.first + ' for new dates.', messageButton(plan.clientId, ctx), 'waiting');
    if (plan.status === 'declined') return gone(m, 'You declined this quote', 'The dates are open again and nothing was charged. Message ' + a.first + ' if you change your mind.', messageButton(plan.clientId, ctx), 'waiting');
    if (plan.status === 'withdrawn') return gone(m, a.first + ' took this quote back', 'Nothing was charged. Message ' + a.first + ' to sort out new dates.', messageButton(plan.clientId, ctx), 'waiting');
    if (plan.status !== 'pending') return gone(m, 'This booking was refunded', 'Your payment went back to you in full, booking fee included.', closeButton('Close', ctx), 'waiting');

    m.state = 'due';
    m.baseCents = pm.depositCents; m.feeCents = pm.feeCents; m.totalCents = pm.payTodayCents;
    m.caption = many ? 'today, to hold all ' + n + ' dates' : 'today, to hold ' + R.fmtDateTime(first.start);
    m.parts = [
      { value: 0, tone: 'paid', label: 'Paid so far', amount: R.money(0) },
      { value: pm.depositCents, tone: 'accent', label: 'Paying now', amount: R.money(pm.depositCents), now: true },
      { value: balance, tone: 'hatch', label: many ? 'On the days' : 'On the day', amount: laterAmount(balance, list.map(function (s) { return s.priceCents - s.depositCents; })) }];
    m.rows = [
      { label: 'Deposit, ' + pm.pct + '% of ' + R.moneyShort(pm.totalCents), value: R.money(pm.depositCents), key: 'amount' },
      { label: FEE_LABEL, value: R.money(pm.feeCents), key: 'fee' },
      { label: 'Total today', value: R.money(pm.payTodayCents), total: true, key: 'total' }];
    m.dots = planDots(list, list.map(function (s) { return s.id; }), 'deposit');
    m.terms = 'The deposit comes off your price and is only refunded if ' + a.first + ' cancels.';
    m.payLabel = 'Pay ' + R.money(m.totalCents);
    m.sig = [plan.lapsesAt];
    m.pay = function (method) { return act('pay.deposit', { planId: plan.id, method: method }); };
    if (plan.source === 'quote' || !plan.source) {
      m.decline = { ask: 'Decline this quote?', text: a.first + ' will be told and ' + (many ? 'the ' + n + ' dates open' : R.fmtDate(first.start) + ' opens') + ' up for someone else.', yes: 'Decline quote', no: 'Keep it',
        run: function () { return act('quote.decline', { planId: plan.id }); }, done: 'Quote declined. ' + a.first + ' has been told' };
    }
    return m;
  }
  function receiptLine(clientId) {
    var c = sel.client(clientId);
    return c && c.email ? 'Receipt sent to ' + c.email : 'Your receipt is in your messages';
  }

  function balanceModel(m, s, ctx) {
    var a = artist(), sm = sel.sittingMoney(s), list = (sel.planSittings ? sel.planSittings(s.planId) : [s]) || [s];
    list = list.filter(Boolean).sort(function (x, y) { return x.start - y.start; }); if (!list.length) list = [s];
    var today = R.sameDay(s.start, TF.now()), later = list.filter(function (x) { return x.id !== s.id && x.status === 'confirmed' && sel.remaining(x) > 0; }).length;
    m.clientId = s.clientId; m.sittingId = s.id;
    m.who = a; m.headTitle = a.name; m.headSub = s.serviceName + (s.total > 1 ? ', sitting ' + s.index + ' of ' + s.total : ', ' + R.fmtDate(s.start));
    m.where = a.business + ', ' + a.address;
    if (s.status === 'cancelled' || s.status === 'no-show') return gone(m, 'This sitting is no longer booked', 'There is nothing to pay. Message ' + a.first + ' if that looks wrong.', messageButton(s.clientId, ctx), 'waiting');
    if (!sm.remainingCents) {
      var pays = TF.store.get().payments.filter(function (p) { return p.type === 'balance' && p.sittingIds.indexOf(s.id) >= 0 && !p.refundedAt; }), pay = pays[pays.length - 1];
      m.state = 'paid';
      m.figure = 'Paid in full';
      m.caption = s.cash ? 'Settled in cash with ' + a.first : 'Thank you. ' + a.first + ' has been told';
      m.parts = [{ value: s.priceCents, tone: 'paid', label: 'Paid', amount: R.money(s.priceCents) }];
      m.rows = pay ? [{ label: paidLabel(pay), value: R.money(pay.clientTotalCents), key: 'paid' }] : [{ label: s.cash ? 'Paid in cash' : 'Paid', value: R.money(s.priceCents), key: 'paid' }];
      if (later) m.rows.push({ label: R.plural(later, 'later sitting') + ', on ' + (later > 1 ? 'their days' : 'its day') + ', booking ' + (later > 1 ? 'fees' : 'fee') + ' included', value: R.money(list.reduce(function (t, x) { var rem = x.id !== s.id && x.status === 'confirmed' ? sel.remaining(x) : 0; return t + rem + (rem ? R.clientFee(rem) : 0); }, 0)), key: 'left' });
      m.dots = planDots(list, [s.id], 'settled');
      if (s.status === 'completed') {
        m.next = { title: "Today's aftercare", sub: 'Three things to do for a fresh tattoo', icon: 'leaf',
          run: function () { leaveThen(ctx, { paid: true, sittingId: s.id }, function () { TF.sheets.open('aftercare', { sittingId: s.id }); }); } };
      } else m.next = formsNext(s, ctx);
      m.receipt = s.cash ? null : receiptLine(s.clientId);
      return m;
    }
    if (s.status !== 'confirmed' && s.status !== 'completed') return gone(m, 'Nothing to pay yet', 'The deposit comes first. It holds your date.', closeButton('Close', ctx), 'waiting');
    m.state = 'due';
    m.baseCents = sm.remainingCents; m.feeCents = sm.feeCents; m.totalCents = sm.payTotalCents;
    m.caption = 'the balance for ' + (today ? 'today' : R.fmtDate(s.start));
    m.parts = [
      { value: sm.paidCents, tone: 'paid', label: 'Paid so far', amount: R.money(sm.paidCents) },
      { value: sm.remainingCents, tone: 'accent', label: 'Paying now', amount: R.money(sm.remainingCents), now: true },
      { value: 0, tone: 'hatch', label: 'On the day', amount: R.money(0) }];
    m.rows = [
      { label: s.total > 1 ? 'Balance, sitting ' + s.index + ' of ' + s.total : 'Balance', value: R.money(sm.remainingCents), key: 'amount' },
      { label: FEE_LABEL, value: R.money(sm.feeCents), key: 'fee' },
      { label: 'Total', value: R.money(sm.payTotalCents), total: true, key: 'total' }];
    m.dots = planDots(list, [s.id], 'balance');
    m.terms = 'This pays for ' + (today ? "today's sitting" : 'this sitting') + ' in full' + (later ? '; each later sitting is paid on its day.' : '.');
    m.payLabel = 'Pay ' + R.money(m.totalCents);
    m.pay = function (method) { return act('pay.balance', { sittingId: s.id, method: method }); };
    return m;
  }

  function bookNowModel(m, params, ctx, L) {
    var a = artist(), sv = sel.service(params.serviceId), start = +params.start;
    m.who = a; m.headTitle = a.name; m.where = a.business + ', ' + a.address;
    if (!sv || !start) return gone(m, 'We could not find that time', 'Pick a time again. Nothing was charged.', closeButton('Pick another time', ctx));
    m.headSub = sv.name + ', ' + R.fmtDuration(sv.minutes);
    if (!sv.bookNow) return gone(m, 'This one needs a quote first', a.first + ' prices ' + sv.name.toLowerCase() + ' work to your idea. Send a request instead.', closeButton('Close', ctx), 'waiting');
    if (!a.takingBookings) return gone(m, a.first + ' is not taking bookings right now', 'Nothing was charged. You can still send a message.', closeButton('Close', ctx), 'waiting');
    if (!R.slotFits(start, R.minutesOf(start), sv.minutes, sel.ctx())) {
      return gone(m, 'That time has just been taken', R.fmtDateTime(start) + ' went to someone else a moment ago. Nothing was charged.', closeButton('Pick another time', ctx));
    }
    var q = sel.quotePreview({ serviceId: sv.id, sittings: 1 }), balance = q.priceCents - q.depositCents, me = sel.me();
    m.state = 'due';
    m.baseCents = q.depositCents; m.feeCents = q.feeCents; m.totalCents = q.payTodayCents;
    m.caption = 'today, to hold ' + R.fmtDateTime(start);
    m.parts = [
      { value: 0, tone: 'paid', label: 'Paid so far', amount: R.money(0) },
      { value: q.depositCents, tone: 'accent', label: 'Paying now', amount: R.money(q.depositCents), now: true },
      { value: balance, tone: 'hatch', label: 'On the day', amount: withFee(balance) }];
    m.rows = [
      { label: 'Deposit, ' + q.pct + '% of ' + R.moneyShort(q.priceCents), value: R.money(q.depositCents), key: 'amount' },
      { label: FEE_LABEL, value: R.money(q.feeCents), key: 'fee' },
      { label: 'Total today', value: R.money(q.payTodayCents), total: true, key: 'total' }];
    m.dots = [{ id: 'new', index: 1, total: 1, start: start, minutes: sv.minutes, state: 'now', note: R.money(q.depositCents) + ' today, ' + withFee(balance) + ' on the day' }];
    m.terms = 'The deposit comes off your price and is only refunded if ' + a.first + ' cancels.';
    m.payLabel = 'Pay ' + R.money(m.totalCents);
    var given = String(params.name || '').trim().length >= 2 && R.validEmail(params.email);      // asked once, on the time sheet
    m.needsDetails = !me && !given;
    m.pay = function (method) {
      var p = { serviceId: sv.id, start: start, method: method }; if (params.dob) p.dob = params.dob; if (params.terms) p.terms = true;
      if (!me) { p.name = String(given ? params.name : L.name || '').trim(); p.email = String(given ? params.email : L.email || '').trim(); }
      return act('book.now', p);
    };
    return m;
  }

  function offerModel(m, params, ctx) {
    var a = artist(), me = sel.me(), o = sel.offer(params.offerId);
    m.who = a; m.headTitle = a.name; m.headSub = 'An earlier time'; m.where = a.business + ', ' + a.address;
    if (!o) return gone(m, 'We could not find that offer', 'Nothing was charged.', closeButton('Close', ctx));
    var oe = me ? sel.offerEntry(o.id, me.id) : null;
    if (!oe) return gone(m, 'This offer was not sent to you', 'Nothing was charged.', closeButton('Close', ctx), 'waiting');
    var e = oe.entry, lastMinute = o.kind === 'lastminute', balance = Math.max(0, e.priceCents - e.depositCents), pct = e.priceCents ? Math.round(e.depositCents / e.priceCents * 100) : 25;
    m.clientId = me.id;
    m.headSub = oe.service.name + ', ' + R.fmtDuration(e.minutes) + (lastMinute ? ', ' + (o.discountPct || 0) + '% off' : ', earlier time');
    if (o.status === 'taken') {
      return gone(m, 'Someone else took this time first', lastMinute ? 'Nothing was charged. ' + a.first + ' will send the next one your way.' : 'You are still on the waitlist and nothing was charged.', closeButton('Close', ctx), 'waiting');
    }
    if (o.status !== 'open' || o.start < TF.now()) return gone(m, 'This offer has closed', 'Nothing was charged.' + (lastMinute ? '' : ' You are still on the waitlist.'), closeButton('Close', ctx), 'waiting');
    m.state = 'due';
    m.baseCents = e.depositCents; m.feeCents = oe.feeCents; m.totalCents = oe.payTodayCents;
    m.caption = 'today, to take ' + R.fmtDateTime(o.start) + (o.entries.length > 1 ? '. The first deposit of ' + o.entries.length + ' takes it' : '');
    m.parts = [
      { value: 0, tone: 'paid', label: 'Paid so far', amount: R.money(0) },
      { value: e.depositCents, tone: 'accent', label: 'Paying now', amount: R.money(e.depositCents), now: true },
      { value: balance, tone: 'hatch', label: 'On the day', amount: withFee(balance) }];
    m.rows = [
      { label: 'Deposit, ' + pct + '% of ' + R.moneyShort(e.priceCents), value: R.money(e.depositCents), key: 'amount' },
      { label: FEE_LABEL, value: R.money(oe.feeCents), key: 'fee' },
      { label: 'Total today', value: R.money(oe.payTodayCents), total: true, key: 'total' }];
    m.dots = [{ id: 'new', index: 1, total: 1, start: o.start, minutes: e.minutes, state: 'now', note: R.money(e.depositCents) + ' today, ' + withFee(balance) + ' on the day' }];
    m.terms = 'The deposit comes off your price and is only refunded if ' + a.first + ' cancels.';
    m.payLabel = 'Pay ' + R.money(m.totalCents);
    m.pay = function (method) { return act('offer.take', { offerId: o.id, clientId: me.id, method: method }); };
    return m;
  }

  function model(params, ctx) {
    var L = ctx.local, kind = params.kind || (params.planId ? 'deposit' : params.sittingId ? 'balance' : params.offerId ? 'offer' : params.serviceId ? 'booknow' : 'deposit');
    var m = { kind: kind, state: 'gone', who: artist(), headTitle: artist().name, headSub: '', rows: [], parts: [], dots: null };
    if (kind === 'balance') {
      var s = sel.sitting(params.sittingId);
      return s ? balanceModel(m, s, ctx) : gone(m, 'We could not find that sitting', 'Nothing was charged.', closeButton('Close', ctx));
    }
    /* book-now and offers become a plan the moment they are paid: from then on show that plan */
    var madePlan = L.done && L.done.planId ? sel.plan(L.done.planId) : null;
    if (!madePlan && kind === 'offer') { var o = sel.offer(params.offerId), me = sel.me(); if (o && o.status === 'taken' && me && o.takenBy === me.id && o.planId) madePlan = sel.plan(o.planId); }
    if (madePlan) return planModel(m, madePlan, ctx, L);
    if (kind === 'booknow') return bookNowModel(m, params, ctx, L);
    if (kind === 'offer') return offerModel(m, params, ctx);
    var plan = sel.plan(params.planId);
    return plan ? planModel(m, plan, ctx, L) : gone(m, 'We could not find that quote', 'Nothing was charged.', closeButton('Close', ctx));
  }

  /* ------------------------------------------------------------------ drawing */
  function header(m) {
    return h('div.pay-head', null,
      ui.avatar(m.who, { size: 44 }),
      h('div.pay-head-text', null, h('h2.pay-head-title', null, m.headTitle), m.headSub ? h('p.pay-head-sub', null, m.headSub) : null));
  }

  function dotsBlock(m, ctx) {
    var L = ctx.local, list = m.dots, open = !!L.dotsOpen;
    if (!list || !list.length) return null;
    var one = list.length === 1, first = list[0];
    var summary = one ? R.fmtDate(first.start) + ', ' + R.fmtRange(first.start, first.minutes)
      : list.length + ' sittings, ' + dateSpan(first.start, list[list.length - 1].start);
    var track = one ? h('span.pay-dots.pay-dots--one', { 'aria-hidden': 'true' }, ui.icon('calendar', 18))
      : h('span.pay-dots', { 'aria-hidden': 'true' }, list.slice(0, 12).map(function (d) { return h('i.pay-dot.is-' + d.state); }));
    var btn = h('button.pay-sits-toggle', { 'aria-expanded': open ? 'true' : 'false', 'data-key': 'pay-dots',
      'aria-label': summary + '. ' + (open ? 'Hide the detail' : 'Show the detail'),
      onclick: function () { L.dotsOpen = !L.dotsOpen; ctx.rerender(); } },
      track, h('span.pay-sits-sum', null, summary), h('span.pay-sits-chev' + (open ? '.is-open' : ''), null, ui.icon('down', 18)));
    var kids = [btn];
    if (open) {
      if (one) kids.push(h('p.pay-sit-one', null, first.note));
      else kids.push(h('ol.pay-sits-list', null, list.map(function (d) {
        return h('li.pay-sit', null, h('i.pay-dot.is-' + d.state, { 'aria-hidden': 'true' }),
          h('div.pay-sit-text', null,
            h('span.pay-sit-when', null, (d.total > 1 ? d.index + ' of ' + d.total + ', ' : '') + R.fmtDate(d.start) + ', ' + R.fmtRange(d.start, d.minutes)),
            h('span.pay-sit-note', null, d.note)));
      })));
      if (m.where) kids.push(h('p.pay-where', null, ui.icon('pin', 16), h('span', null, m.where)));
    }
    return h('div.pay-sits' + (open ? '.is-open' : ''), null, kids);
  }

  /* On the "Decline this quote?" step, Escape and a tap outside mean "Keep it": they step back, they do not close the sheet. */
  var asking = null;
  function keepIt(e) {
    if (!asking || !asking.local.declining || !TF.sheets.isOpen('pay')) { asking = null; return false; }
    e.preventDefault(); e.stopPropagation();
    asking.local.declining = false; asking.local.focusKey = 'pay-decline'; var c = asking; asking = null; c.rerender();
    return true;
  }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && asking) keepIt(e); }, true);
  document.addEventListener('click', function (e) { if (asking && e.target && e.target.classList && e.target.classList.contains('tf-scrim')) keepIt(e); }, true);

  /** The white wallet button that turns into a closing ring. */
  function goButton(label, icon, key, aria, onClick, disabled) {
    var C = 2 * Math.PI * 25;
    var ring = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    ring.setAttribute('viewBox', '0 0 56 56'); ring.setAttribute('class', 'pay-go-ring'); ring.setAttribute('aria-hidden', 'true');
    ring.innerHTML = '<circle class="pay-go-track" cx="28" cy="28" r="25"/><circle class="pay-go-arc" cx="28" cy="28" r="25" stroke-dasharray="' + C.toFixed(2) + '" stroke-dashoffset="' + C.toFixed(2) + '" transform="rotate(-90 28 28)"/><path class="pay-go-tick" d="M19 28.8l6.2 6.2L37.5 22" pathLength="1"/>';
    var btn = h('button.pay-go-btn', { 'data-key': key, 'aria-label': aria, disabled: disabled ? true : null, onclick: onClick },
      h('span.pay-go-label', null, ui.icon(icon, 22), h('span', null, label)));
    return h('div.pay-go', null, btn, ring);
  }

  function drawDue(root, m, ctx) {
    var L = ctx.local, confirmingLocked = L.phase === 'confirming';
    root.appendChild(header(m));

    /* the one big figure: rolls up from the amount to the total the first time, and whenever it changes */
    var total = h('span.tf-num', null), from = L.shownCents == null ? m.baseCents : L.shownCents;
    ui.numberRoll(total, m.totalCents, R.money, from, L.shownCents == null ? 700 : 480); L.shownCents = m.totalCents;
    root.appendChild(h('div.pay-figure-wrap', null,
      h('h1.tf-figure.pay-figure' + (R.money(m.totalCents).length > 9 ? '.pay-figure--long' : ''), { 'aria-label': R.money(m.totalCents) + ' ' + m.caption }, total),
      h('p.tf-figure-cap', null, m.caption)));

    var lines = payLines({ key: 'pay:' + m.kind + ':' + (m.planId || m.sittingId || 'x'), parts: m.parts, rows: m.rows });
    L.lines = lines;
    root.appendChild(lines);

    var extra = dotsBlock(m, ctx);
    if (extra) root.appendChild(extra);
    if (m.terms) root.appendChild(h('p.pay-terms', null, m.terms));

    /* a visitor booking a flash piece has no record yet: two fields, asked once */
    var detailsOk = true, detailsHint = null;
    function checkDetails() {
      if (!m.needsDetails) return true;
      var nameOk = String(L.name || '').trim().length >= 2, mailOk = R.validEmail(L.email);
      detailsHint = !nameOk ? 'Add your name so ' + artist().first + ' knows who is coming.' : !mailOk ? 'Add your email. Your booking link goes there, no password needed.' : null;
      return nameOk && mailOk;
    }
    detailsOk = checkDetails();
    var hintEl = h('p.tf-hint.pay-hint', { role: 'status' }, detailsHint || '');
    if (m.needsDetails) {
      root.appendChild(h('div.pay-details', null,
        ui.field({ label: 'Your name' }, ui.input({ key: 'pay-name', value: L.name || '', placeholder: 'First and last name', autocomplete: 'name', autocapitalize: 'words', label: 'Your name', onInput: function (v) { L.name = v; refresh(); } })),
        ui.field({ label: 'Email' }, ui.input({ key: 'pay-email', value: L.email || '', placeholder: 'you@example.com', type: 'email', inputmode: 'email', autocomplete: 'email', autocapitalize: 'none', label: 'Email', onInput: function (v) { L.email = v; refresh(); } }))));
    }

    if (L.error) root.appendChild(h('p.pay-error', { role: 'alert' }, h('i.tf-dot.tf-dot--attention'), h('span', null, L.error)));

    var actions = h('div.pay-actions');
    root.appendChild(actions);

    var wallet = goButton(m.payLabel + ' with wallet', 'wallet', 'pay-wallet', m.payLabel + ' with wallet', function () { start('wallet', wallet); }, !detailsOk);
    var cardGo = null, cardHint = null;
    function enterPays() { if (cardGo && checkDetails() && cardState(L.card).ok) start('card', cardGo); else refresh(); }
    function refresh() {
      var ok = checkDetails();
      wallet.firstChild.disabled = !ok;
      hintEl.textContent = detailsHint || '';
      hintEl.hidden = !detailsHint;
      if (cardGo) { var cs = cardState(L.card); cardGo.firstChild.disabled = !(ok && cs.ok); cardHint.textContent = cs.hint; cardHint.className = 'tf-hint pay-card-hint' + (cs.bad ? ' tf-hint--bad' : cs.ok ? ' tf-hint--good' : ''); }
    }

    if (L.declining && m.decline) {
      actions.appendChild(h('div.tf-card.pay-decline', { role: 'group', 'aria-label': m.decline.ask },
        h('h3.pay-decline-title', null, m.decline.ask), h('p.tf-sub', null, m.decline.text),
        h('div.pay-decline-btns', null,
          ui.button(m.decline.no, { kind: 'white', key: 'pay-keep', onClick: function () { L.declining = false; L.focusKey = 'pay-decline'; ctx.rerender(); } }),
          ui.button(m.decline.yes, { key: 'pay-decline-yes', onClick: function () {
            var res = m.decline.run();
            if (res && res.ok) { ui.toast(m.decline.done); ctx.close({ declined: true }); }
            else { L.declining = false; L.error = (res && res.error) || 'That did not go through. Try again'; L.focusKey = 'pay-wallet'; ctx.rerender(); }
          } }))));
      return;
    }

    actions.appendChild(wallet);
    hintEl.hidden = !detailsHint;
    actions.appendChild(hintEl);

    L.card = L.card || { open: false, number: '', exp: '', cvc: '' };
    if (L.card.open) root.classList.add('has-card');
    var quiet = h('div.pay-quiet', null,
      ui.button(L.card.open ? 'Hide card' : 'Pay by card', { kind: 'quiet', icon: 'card', key: 'pay-card-toggle', onClick: function () { L.card.open = !L.card.open; L.cardFocus = L.card.open; ctx.rerender(); } }),
      m.decline ? ui.button('Decline quote', { kind: 'quiet', key: 'pay-decline', onClick: function () { L.declining = true; L.focusKey = 'pay-keep'; asking = ctx; ctx.rerender(); } }) : null);
    quiet.firstChild.setAttribute('aria-expanded', L.card.open ? 'true' : 'false');
    actions.appendChild(quiet);

    if (L.card.open) {
      var num = ui.input({ key: 'pay-card-number', value: L.card.number, placeholder: '4242 4242 4242 4242', inputmode: 'numeric', maxlength: 19, autocomplete: 'off', label: 'Card number, test card only', enterkeyhint: 'done', onEnter: enterPays,
        onInput: function (v, node) { L.card.number = groupCard(v); if (node.value !== L.card.number) node.value = L.card.number; refresh(); } });
      var exp = ui.input({ key: 'pay-card-exp', value: L.card.exp, placeholder: 'MM/YY', inputmode: 'numeric', maxlength: 5, autocomplete: 'off', label: 'Expiry, month and year', enterkeyhint: 'done', onEnter: enterPays,
        onInput: function (v, node) { L.card.exp = groupExp(v); if (node.value !== L.card.exp) node.value = L.card.exp; refresh(); } });
      var cvc = ui.input({ key: 'pay-card-cvc', value: L.card.cvc, placeholder: 'CVC', inputmode: 'numeric', maxlength: 3, autocomplete: 'off', label: 'Security code, three digits', enterkeyhint: 'done', onEnter: enterPays,
        onInput: function (v, node) { L.card.cvc = digits(v).slice(0, 3); if (node.value !== L.card.cvc) node.value = L.card.cvc; refresh(); } });
      cardHint = h('p.tf-hint.pay-card-hint', { role: 'status' }, '');
      cardGo = goButton(m.payLabel + ' by card', 'card', 'pay-card-go', m.payLabel + ' by card', function () { start('card', cardGo); }, true);
      cardGo.classList.add('pay-go--card');
      actions.appendChild(h('div.tf-card.pay-card', null,
        h('div.pay-card-top', null, h('span.tf-over', null, 'Card'),
          ui.chip('Use test card', { icon: 'card', key: 'pay-test-card', onClick: function () {
            L.card.number = groupCard(TEST_CARD); L.card.exp = testExpiry(); L.card.cvc = '123';
            num.value = L.card.number; exp.value = L.card.exp; cvc.value = L.card.cvc; refresh();
            try { cardGo.firstChild.focus({ preventScroll: true }); } catch (e) { /* older engines */ }
          } })),
        h('div.pay-card-fields', null,
          h('label.pay-card-f.pay-card-f--num', null, h('span.tf-sr', null, 'Card number, test card only'), num),
          h('label.pay-card-f', null, h('span.tf-sr', null, 'Expiry'), exp),
          h('label.pay-card-f', null, h('span.tf-sr', null, 'Security code'), cvc)),
        cardHint, cardGo));
      refresh();
      if (L.cardFocus) { L.cardFocus = false; setTimeout(function () { var sc = root.parentNode; if (!sc) return; try { sc.scrollTo({ top: sc.scrollHeight, behavior: ui.reduced() ? 'auto' : 'smooth' }); } catch (e) { sc.scrollTop = sc.scrollHeight; } }, 40); }
    }
    actions.appendChild(h('p.pay-demo', null, ui.icon('lock', 14), h('span', null, 'Demo: no real payment is taken')));

    if (confirmingLocked) root.classList.add('is-confirming');

    /* tap -> the paying part of the bar fills, the button closes into a ring, then the money moves */
    function start(method, go) {
      if (L.phase === 'confirming') return;
      if (m.needsDetails && !checkDetails()) { refresh(); return; }
      if (method === 'card' && !cardState(L.card).ok) { refresh(); return; }
      L.phase = 'confirming'; L.error = null; L.method = method;
      var fast = ui.reduced(), ms = fast ? 200 : CONFIRM_MS;
      root.classList.add('is-confirming'); root.setAttribute('aria-busy', 'true');
      go.classList.add('is-confirming');
      go.firstChild.setAttribute('aria-label', 'Paying ' + R.money(m.totalCents));
      lines.fill(fast ? 1 : ms - 250);
      L.timer = setTimeout(function () {
        L.timer = null;
        /* the sheet was closed while the ring was still closing: nothing is paid */
        if (!root.isConnected || !root.closest('.tf-sheet-layer.is-open')) { L.phase = null; return; }
        var res = m.pay(method);
        if (!res || !res.ok) {
          L.phase = null; L.error = (res && res.error) || 'That did not go through. Nothing was charged';
          ctx.rerender();
          return;
        }
        L.done = res; L.justPaid = true; L.dotsOpen = false;
        go.classList.add('is-done');
        setTimeout(function () {
          L.phase = null;
          /* remember where the closed ring sits, so the paid state can carry it to its new place */
          var ring = go.querySelector('.pay-go-ring'), body = root.parentNode;
          L.ringFrom = ring && root.isConnected && !fast ? ring.getBoundingClientRect() : null;
          if (body) body.scrollTop = 0;
          ctx.rerender();
        }, fast ? 0 : 520);
      }, ms);
    }
  }

  function drawPaid(root, m, ctx) {
    var L = ctx.local, fresh = !!L.justPaid; L.justPaid = false;
    root.classList.add('is-paid'); if (fresh) root.classList.add('is-fresh');
    root.appendChild(header(m));
    var tickRing = h('span.pay-done-ring', { role: 'img', 'aria-label': 'Paid' });
    tickRing.innerHTML = '<svg viewBox="0 0 56 56" width="56" height="56" fill="none" aria-hidden="true"><circle cx="28" cy="28" r="25"/><path d="M19 28.8l6.2 6.2L37.5 22"/></svg>';
    root.appendChild(h('div.pay-done', null, tickRing,
      h('div.pay-figure-wrap', { role: 'status' }, h('h1.tf-figure.tf-figure--sm.pay-done-figure', null, m.figure), m.caption ? h('p.tf-figure-cap', null, m.caption) : null)));
    root.appendChild(payLines({ key: 'pay-paid:' + m.kind + ':' + (m.planId || m.sittingId || 'x'), parts: m.parts, rows: m.rows }));
    var extra = dotsBlock(m, ctx);
    if (extra) root.appendChild(extra);

    if (fresh && L.ringFrom) L.ringTo = tickRing;
    var actions = h('div.pay-actions');
    if (m.next) {
      actions.appendChild(h('button.tf-card.pay-next', { 'data-key': 'pay-next', onclick: m.next.run, 'aria-label': 'Next: ' + m.next.title + '. ' + m.next.sub },
        h('span.pay-next-icon', { 'aria-hidden': 'true' }, ui.icon(m.next.icon || 'forward', 22)),
        h('span.pay-next-text', null, h('span.tf-over', null, 'Next'), h('span.pay-next-title', null, m.next.title), h('span.pay-next-sub', null, m.next.sub)),
        h('span.pay-next-chev', { 'aria-hidden': 'true' }, ui.icon('forward', 20))));
    }
    actions.appendChild(ui.button(m.next ? 'Later' : 'Done', { kind: m.next ? 'quiet' : 'white', big: !m.next, block: true, key: 'pay-done', onClick: function () { ctx.close({ paid: true, planId: m.planId, sittingId: m.sittingId }); } }));
    if (m.receipt) actions.appendChild(h('p.pay-demo', null, h('span', null, m.receipt)));
    root.appendChild(actions);
    if (fresh) setTimeout(function () { if (root.isConnected) focusNode(root.querySelector('[data-key="pay-next"], [data-key="pay-done"]')); }, 60);
  }

  function drawGone(root, m, ctx) {
    var g = m.gone;
    root.classList.add('is-gone');
    root.appendChild(header(m));
    root.appendChild(h('div.pay-gone', { role: 'status' },
      h('span.pay-gone-mark.is-' + g.tone, { 'aria-hidden': 'true' }, ui.icon(g.tone === 'attention' ? 'alert' : 'hourglass', 26)),
      h('h1.pay-gone-title', null, g.title), h('p.pay-gone-text', null, g.text)));
    var actions = h('div.pay-actions');
    if (g.button) actions.appendChild(ui.button(g.button.label, { kind: 'white', big: true, block: true, icon: g.button.icon, key: 'pay-gone-go', onClick: g.button.run }));
    root.appendChild(actions);
  }

  function signature(m, L) {
    return JSON.stringify([m.kind, m.state, m.totalCents, m.baseCents, m.feeCents, m.figure, m.caption, m.headSub, m.gone && m.gone.title, m.next && m.next.title,
      (m.rows || []).map(function (r) { return r.label + r.value; }), (m.dots || []).map(function (d) { return d.start + d.state + d.note; }),
      !!L.dotsOpen, !!L.declining, L.error || '', L.card ? L.card.open : false, m.needsDetails, m.sig || null]);
  }

  function draw(el, params, ctx) {
    var L = ctx.local, m = model(params, ctx);
    var root = h('div.pay.pay--' + m.kind);
    L.sig = signature(m, L); L.root = root;
    if (m.state === 'due') drawDue(root, m, ctx);
    else if (m.state === 'paid') drawPaid(root, m, ctx);
    else drawGone(root, m, ctx);
    el.appendChild(root);
    watchScroll(el);
    /* the ring that closed on the button travels to its place beside the result */
    if (L.ringTo && L.ringFrom) {
      var ring = L.ringTo, a = L.ringFrom, b = ring.getBoundingClientRect();
      ring.style.transition = 'none'; ring.style.transform = 'translate(' + (a.left - b.left) + 'px,' + (a.top - b.top) + 'px)';
      void ring.offsetWidth;
      ring.style.transition = 'transform 420ms cubic-bezier(.3, .7, .2, 1) 60ms'; ring.style.transform = '';
    }
    L.ringTo = L.ringFrom = null;
    /* a redraw that swaps the buttons says where the keyboard goes next */
    if (L.focusKey) { focusNode(root.querySelector('[data-key="' + L.focusKey + '"]')); L.focusKey = null; }
    /* a fresh result is read from the top (after whoever redrew us has put the old scroll back) */
    if (root.classList.contains('is-fresh')) setTimeout(function () { if (root.isConnected) el.scrollTop = 0; }, 0);
  }
  /** The sheet body knows when it is scrolled, so its top edge can fade under the Close button. */
  function watchScroll(el) {
    if (!el.__payScroll) { el.__payScroll = true; el.addEventListener('scroll', function () { el.classList.toggle('is-scrolled', el.scrollTop > 2); }, { passive: true }); }
    el.classList.toggle('is-scrolled', el.scrollTop > 2);
  }
  /** When the button that opened the sheet is gone (it was "Pay deposit" and the deposit is paid), hand the
      keyboard to the screen's new next step, or to its heading. */
  function focusAfterClose() {
    setTimeout(function () {
      var a = document.activeElement;
      /* focus still inside the sheet that is sliding away does not count: that layer is about to be removed */
      if (a && a !== document.body && a.isConnected && !(a.closest && a.closest('.tf-sheet-layer:not(.is-open)'))) return;
      if (TF.sheets.top()) return;
      var app = document.getElementById('app'); if (!app) return;
      var n = app.querySelector('[data-key^="mb-next"]:not([disabled])') || app.querySelector('h1, h2');
      if (!n) return;
      if (/^H\d$/.test(n.tagName) && !n.hasAttribute('tabindex')) n.setAttribute('tabindex', '-1');
      focusNode(n);
    }, 80);
  }
  function keepFocus(el) {
    var a = document.activeElement; if (!a || !el.contains(a) || !a.getAttribute) return null;
    var s = { key: a.getAttribute('data-key') };
    if (s.key && a.tagName === 'INPUT') { try { s.sel = [a.selectionStart, a.selectionEnd]; } catch (e) { s.sel = null; } }
    return s;
  }
  function giveFocus(el, s) {
    if (!s || !s.key) return;
    var n = el.querySelector('[data-key="' + s.key + '"]');
    if (n && n.focus) { try { n.focus({ preventScroll: true }); if (s.sel && n.setSelectionRange) n.setSelectionRange(s.sel[0], s.sel[1]); } catch (e) { /* not selectable */ } }
  }

  TF.sheets.register('pay', {
    bare: true,
    label: 'Pay',
    onClose: function () { focusAfterClose(); },
    render: function (el, params, ctx) {
      var L = ctx.local;
      /* never redraw under the closing ring: put the same nodes back */
      if (L.phase === 'confirming' && L.root) { el.appendChild(L.root); return; }
      draw(el, params, ctx);
    },
    onState: function (state, el, ctx) {
      var L = ctx.local;
      if (L.phase === 'confirming') return;
      var m = model(ctx.params, ctx);
      if (L.root && L.root.isConnected && signature(m, L) === L.sig) return;
      var y = el.scrollTop, f = L.focusKey ? null : keepFocus(el);
      ui.clear(el); draw(el, ctx.params, ctx);
      el.scrollTop = y; giveFocus(el, f); watchScroll(el);
    }
  });
})();
