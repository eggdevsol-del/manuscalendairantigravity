/* Tattoi Flow: the one state object, every business action, and the selectors screens read from.
   TF.store.get()                 the live state (read only: change it through act)
   TF.store.act(name, payload)    returns { ok: true, undo?, ... } or { ok: false, error }
   TF.store.subscribe(fn)         fn(state, { action }) after every change; returns an unsubscribe function
   TF.now()                       the demo clock, epoch ms
   TF.sel.*                       selectors
   No DOM. Also runs under node for the tests. */
(function (root) {
  'use strict';
  var TF = root.TF = root.TF || {};
  var node = typeof module !== 'undefined' && module.exports;
  var R = TF.rules || require('./rules.js');
  var D = TF.data || require('./data.js');
  var MIN = 60000, HOUR = 3600000, DAY = 86400000;
  var KEY = 'tattoi-flow-v' + D.VERSION;
  var BUSINESS = ['artist', 'clients', 'requests', 'plans', 'sittings', 'payments', 'threads', 'waitlist', 'offers', 'moves', 'supplies', 'visitorId'];
  var PERSONAS = {
    jess:    { id: 'jess', role: 'artist', label: 'Jess', who: 'Artist' },
    visitor: { id: 'visitor', role: 'client', label: 'New visitor', who: 'Client arriving from Instagram' },
    theo:    { id: 'theo', role: 'client', label: 'Theo', who: 'Client with a quote to pay' },
    hana:    { id: 'hana', role: 'client', label: 'Hana', who: 'Client in the chair today' }
  };
  var CLOCKS = [
    { id: 'before', label: '8:40 am, before Hana', day: 0, minutes: 520 },
    { id: 'chair', label: '11:30 am, in the chair', day: 0, minutes: 690 },
    { id: 'over', label: '2:10 pm, sitting over', day: 0, minutes: 850 },
    { id: 'tomorrow', label: 'Tomorrow 9:00 am', day: 1, minutes: 540 }
  ];
  var CHECKLIST = [
    { id: 'book', title: 'Request to paid booking', steps: [['request', 'Send a request as the new visitor'], ['quote', 'Quote it as Jess in one slide'], ['deposit', 'Pay the deposit as the visitor']] },
    { id: 'chair', title: 'Hana in the chair', steps: [['arrive', 'Mark Hana as arrived'], ['finish', 'Slide to finish and request the balance'], ['balance', 'Pay the balance as Hana']] },
    { id: 'fill', title: 'Fill a free day', steps: [['fill', 'Offer the free time to the waitlist or send a last-minute offer']] },
    { id: 'move', title: 'Move a sitting', steps: [['move', 'Pick a free slot and slide to move']] },
    { id: 'split', title: 'Change the deposit split', steps: [['pro', 'Switch to Pro'], ['depositSplit', 'Drag the deposit to a new %']] },
    { id: 'reorder', title: 'Reorder supplies', steps: [['reorder', 'Slide to reorder your usual']] },
    { id: 'forms', title: 'Sign forms', steps: [['forms', 'Sign both forms with one signature as a client']] },
    { id: 'wall', title: 'Switch wallpaper', steps: [['wallpaper', 'Pick another wallpaper in Settings']] }
  ];
  var WALLS = ['midnight', 'ocean', 'sunset', 'forest', 'rose', 'dawn'];

  var st = null, subs = [], jobs = [], actSeq = 0, saveTimer = null, lastMinute = null;

  /* ---------------------------------------------------------------- basics */
  function realNow() { return Date.now(); }
  TF.now = function () { return realNow() + (st ? st.clock.offset : 0); };
  function now() { return TF.now(); }
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function nid(p) { return p + (st.seq++); }
  function find(list, id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return null; }
  function fail(msg, extra) { var r = { ok: false, error: msg }; if (extra) for (var k in extra) r[k] = extra[k]; return r; }
  function C(id) { return find(st.clients, id); }
  function P(id) { return find(st.plans, id); }
  function S(id) { return find(st.sittings, id); }
  function SV(id) { return find(st.artist.services, id); }
  function T(clientId) {
    for (var i = 0; i < st.threads.length; i++) if (st.threads[i].clientId === clientId) return st.threads[i];
    var t = { id: 't-' + clientId, clientId: clientId, messages: [], unreadArtist: 0, unreadClient: 0, blocked: false, reportedAt: null, reportReason: null };
    st.threads.push(t); return t;
  }
  function post(clientId, from, kind, text, extra) {
    var t = T(clientId), m = { id: nid('m'), at: now(), from: from, kind: kind, text: text || '' };
    if (extra) for (var k in extra) m[k] = extra[k];
    t.messages.push(m);
    if (from === 'client') t.unreadArtist++; else if (from === 'artist') t.unreadClient++;
    return m;
  }
  /* notify: whose unread count goes up. The side that caused the pill is recorded as `by` and is never notified of
     its own action. */
  function pill(clientId, text, notify, by) {
    var m = post(clientId, 'system', 'pill', text), t = T(clientId);
    m.by = by || (notify === 'artist' ? 'client' : notify === 'client' ? 'artist' : null);
    if (notify === 'artist') t.unreadArtist++; else if (notify === 'client') t.unreadClient++;
    return m;
  }
  function tick(id) { if (!st.checklist[id]) st.checklist[id] = true; }
  function me() { return st.persona === 'jess' ? null : st.persona === 'visitor' ? (st.visitorId ? C(st.visitorId) : null) : C(st.persona); }
  function role() { return PERSONAS[st.persona].role; }
  function isPersonaClient(id) { return id === 'hana' || id === 'theo' || (st.visitorId && id === st.visitorId); }
  function holds(s) { return s.status === 'pending' || s.status === 'confirmed' || s.status === 'completed'; }
  function sync(s) { s.paymentStatus = D.payStatus(s); return s; }
  function remaining(s) { return Math.max(0, s.priceCents - s.paidCents); }
  function busy() {
    var b = st.sittings.filter(holds).map(function (s) { return { id: s.id, start: s.start, minutes: s.minutes }; });
    st.offers.forEach(function (o) { if (o.status === 'open') b.push({ id: o.id, start: o.start, minutes: o.minutes }); });
    return b;
  }
  function ctx(extra) {
    var c = { hours: st.artist.hours, busy: busy(), now: now(), override: st.artist.override };
    if (extra) for (var k in extra) c[k] = extra[k];
    return c;
  }
  function addPayment(o) {
    o.id = nid('pay'); o.at = now(); o.tier = st.artist.plan;
    var p = D.paymentRecord(o); st.payments.push(p); return p;
  }
  function job(ms, fn) { jobs.push({ at: realNow() + ms, seq: actSeq, fn: fn }); }
  function ensureClient(p) {
    var c = me();
    if (c) return c;
    if (p.clientId && C(p.clientId)) return C(p.clientId);
    var name = String(p.name || '').trim() || 'New visitor';
    c = { id: nid('c'), name: name, first: name.split(' ')[0], email: String(p.email || '').trim(), phone: String(p.phone || '').trim(), hue: 200 + (st.seq * 47) % 140,
      photos: (p.photos || []).slice(), tags: [], notes: [], dob: p.dob || null, createdAt: now(), visitor: true };
    st.clients.push(c); T(c.id);
    if (st.persona === 'visitor') st.visitorId = c.id;
    return c;
  }
  /* which taken time (if any) clashes with a start */
  function clash(start, minutes, excludeId) {
    var end = start + minutes * MIN, b = busy(), skip = excludeId == null ? [] : [].concat(excludeId);
    for (var i = 0; i < b.length; i++) if (skip.indexOf(b[i].id) < 0 && start < b[i].start + b[i].minutes * MIN && end > b[i].start) return b[i];
    return null;
  }
  function checkStart(start, minutes, p, excludeId) {
    if (!(start > 0)) return fail('Pick a time');
    if (start < now()) return fail('That time has already passed');
    if (clash(start, minutes, excludeId)) return fail('That time is taken. Pick another slot');
    var why = R.outOfHours(start, minutes, st.artist.hours, st.artist.override);
    if (why && !p.confirmOutOfHours) return fail(why, { needsConfirm: true });
    return null;
  }
  function makePlan(client, service, starts, o) {
    var pct = R.depositPct(st.artist.plan, o.depositPct == null ? st.artist.depositPct : o.depositPct);
    var price = o.priceCents || service.priceCents, minutes = o.minutes || service.minutes, dep = R.deposit(price, pct), t = now();
    var total = Math.max(o.total || 0, starts.length);
    var plan = { id: nid('p'), clientId: client.id, requestId: o.requestId || null, serviceId: service.id, serviceName: service.name, status: 'pending', sittings: [],
      total: total, priceCents: price, minutes: minutes, depositPct: pct, depositCents: dep * starts.length, createdAt: t, sentAt: t, nudgedAt: null,
      /* the hold runs 48 hours, but never to within a day of the first sitting */
      lapsesAt: Math.max(t + HOUR, Math.min(t + R.QUOTE.holdHours * HOUR, (starts.length ? Math.min.apply(null, starts) : Infinity) - 24 * HOUR)), acceptedAt: null, depositPaymentId: null, photo: o.photo || service.photo, source: o.source || 'quote',
      discountPct: o.discountPct || 0, note: o.note || '', offerId: o.offerId || null };
    starts.forEach(function (start, i) {
      var s = { id: nid('s'), planId: plan.id, clientId: client.id, index: i + 1, total: total, serviceId: service.id, serviceName: service.name, start: start, minutes: minutes,
        priceCents: price, depositCents: dep, paidCents: 0, status: 'pending', paymentStatus: 'pending_deposit', photo: plan.photo, arrivedAt: null, finishedAt: null,
        forms: { signedAt: null, answers: null, flags: [], photoOk: true, nudgedAt: null }, request: null, cash: false, cancel: null, movedFrom: null };
      st.sittings.push(s); plan.sittings.push(s.id);
    });
    st.plans.push(plan);
    return plan;
  }
  function payPlanDeposit(plan, method) {
    var pay = addPayment({ clientId: plan.clientId, planId: plan.id, sittingIds: plan.sittings.slice(), type: 'deposit', baseCents: plan.depositCents, method: method || 'wallet', label: plan.serviceName + ' deposit' });
    plan.status = 'accepted'; plan.acceptedAt = pay.at; plan.depositPaymentId = pay.id;
    plan.sittings.forEach(function (id) { var s = S(id); if (s.status === 'pending') { s.status = 'confirmed'; s.paidCents = s.depositCents; sync(s); } });
    var r = plan.requestId && find(st.requests, plan.requestId); if (r) r.status = 'booked';
    return pay;
  }
  function releasePlan(plan, status) {
    plan.status = status;
    plan.sittings.forEach(function (id) { var s = S(id); if (s.status === 'pending') { s.status = 'cancelled'; s.cancel = { at: now(), mode: 'released', refundCents: 0, reason: '' }; } });
  }
  function lastSignedForms(clientId, exceptId) {
    var best = null;
    st.sittings.forEach(function (s) { if (s.clientId === clientId && s.id !== exceptId && s.forms.signedAt && s.forms.answers && (!best || s.forms.signedAt > best.forms.signedAt)) best = s; });
    return best;
  }
  function refundShare(pay, baseCents) {
    var f = pay.baseCents ? baseCents / pay.baseCents : 0;
    return { fee: Math.round(pay.clientFeeCents * f), artistFee: Math.round(pay.artistFeeCents * f) };
  }
  function addRefund(pay, baseCents, sittingIds, label) {
    var sh = refundShare(pay, baseCents);
    var r = { id: nid('pay'), at: now(), clientId: pay.clientId, planId: pay.planId, sittingIds: sittingIds, type: 'refund', method: pay.method, tier: pay.tier,
      baseCents: -baseCents, clientFeeCents: -sh.fee, clientTotalCents: -(baseCents + sh.fee), artistFeeCents: -sh.artistFee, netCents: -(baseCents - sh.artistFee),
      payoutAt: pay.method === 'cash' ? null : R.payoutDate(now()), refundedAt: null, refundOf: pay.id, label: label || 'Refund' };
    st.payments.push(r); return r;
  }
  var REPLY_CLIENT = ['Sounds good, thanks Jess.', 'Perfect, thank you.', 'Great, see you then.'];
  var REPLY_ARTIST = ['Thanks for the message. I will reply properly between sittings.', 'Got it, thank you.', 'Sounds good.'];
  function scripted(text, from) {
    var t = text.toLowerCase();
    if (from === 'artist') {
      if (/deposit|pay|balance/.test(t)) return 'No worries, I will sort that out now.';
      if (/photo|picture|pic\b/.test(t)) return 'I will send a photo tonight.';
      if (/\?/.test(t)) return 'Yes, that works for me.';
      return REPLY_CLIENT[st.seq % REPLY_CLIENT.length];
    }
    if (/move|resched|another day|change the (day|time)/.test(t)) return 'No worries. Use Ask to move on your booking and pick a time that suits.';
    if (/price|cost|how much|fee/.test(t)) return 'The quote covers everything. The balance is due on the day.';
    if (/red|sore|worried|swollen|itch/.test(t)) return 'A little redness is normal in the first few days. Send me a photo and I will take a look.';
    return REPLY_ARTIST[st.seq % REPLY_ARTIST.length];
  }

  /* ---------------------------------------------------------------- actions */
  var A = {}, UNDO = {};
  function undoable(name) { UNDO[name] = true; }

  A['demo.persona'] = function (p) { if (!PERSONAS[p.persona]) return fail('Unknown persona'); st.persona = p.persona; return { ok: true }; };
  A['demo.clock'] = function (p) {
    var c = find(CLOCKS, p.chip); if (!c) return fail('Unknown time');
    var day = R.addDays(R.fromKey(st.seedDay), c.day);
    st.clock = { offset: R.at(day, c.minutes) - realNow(), chip: c.id };
    var h = S(st.story.hanaSittingId);
    if (h && h.status === 'confirmed') {
      if (c.id === 'before') h.arrivedAt = null;
      else if (!h.arrivedAt && (c.id === 'chair' || c.id === 'over')) h.arrivedAt = h.start + 2 * MIN;
    }
    lastMinute = null; automations();
    return { ok: true };
  };
  A['demo.check'] = function (p) { tick(p.id); return { ok: true }; };
  A['demo.reset'] = function () {
    var wall = st.artist.wallpaper; jobs = [];
    st = D.build(new Date(realNow())); st.clock.offset = R.at(R.fromKey(st.seedDay), 520) - realNow(); st.artist.wallpaper = wall;
    return { ok: true };
  };
  A['ui.set'] = function (p) { st.ui[p.key] = p.value; return { ok: true }; };

  /* ----- requests and quotes */
  A['request.send'] = function (p) {
    var v = R.validateRequest(p, now()); if (!v.ok) return fail(v.hint, { errors: v.errors });
    if (!st.artist.takingBookings) return fail('Jess is not taking requests right now');
    var c = ensureClient(p);
    if (p.phone) c.phone = String(p.phone).trim();
    if (!c.dob) c.dob = p.dob;
    var r = { id: nid('r'), clientId: c.id, createdAt: now(), status: 'new', idea: String(p.idea).trim(), size: p.size || 'Medium', when: p.when || 'Flexible',
      styles: (p.styles && p.styles.length ? p.styles : ['Not sure yet']).slice(), placement: p.placement || '', photos: (p.photos || []).slice(0, 10), planId: null };
    st.requests.push(r);
    (p.photos || []).forEach(function (ph) { if (c.photos.indexOf(ph) < 0) c.photos.push(ph); });
    post(c.id, 'client', 'request', '', { requestId: r.id });
    tick('request');
    return { ok: true, requestId: r.id, clientId: c.id };
  };
  A['quote.send'] = function (p) {
    var r = p.requestId ? find(st.requests, p.requestId) : null, c = C(r ? r.clientId : p.clientId), sv = SV(p.serviceId);
    if (!c) return fail('Choose who this is for'); if (!sv) return fail('Choose a service');
    var starts = (p.starts || []).slice().sort(function (a, b) { return a - b; });
    if (starts.length < 1 || starts.length > 52) return fail('A plan has 1 to 52 sittings');
    var price = p.priceCents || sv.priceCents, minutes = p.minutes || sv.minutes;
    if (!(price >= 5000)) return fail('The price needs to be at least A$50');
    /* a quote already waiting for this request is replaced, so the dates it holds count as free */
    var held = [];
    st.plans.forEach(function (old) { if (old.status === 'pending' && r && old.requestId === r.id) held = held.concat(old.sittings); });
    for (var i = 0; i < starts.length; i++) {
      var bad = checkStart(starts[i], minutes, p, held); if (bad) return bad;
      if (i && starts[i] < starts[i - 1] + minutes * MIN) return fail('Two sittings overlap');
    }
    st.plans.forEach(function (old) { if (old.status === 'pending' && r && old.requestId === r.id) releasePlan(old, 'withdrawn'); });
    var plan = makePlan(c, sv, starts, { priceCents: price, minutes: minutes, depositPct: p.depositPct, requestId: r ? r.id : null, photo: (r && r.photos[0]) || c.photos[0] || sv.photo, note: p.note, total: p.total });
    if (r) { r.status = 'quoted'; r.planId = plan.id; }
    if (p.note) post(c.id, 'artist', 'text', String(p.note));
    post(c.id, 'artist', 'proposal', '', { planId: plan.id });
    T(c.id).unreadArtist = 0;
    tick('quote');
    return { ok: true, planId: plan.id, clientId: c.id };
  }; undoable('quote.send');
  A['quote.withdraw'] = function (p) {
    var plan = P(p.planId); if (!plan || plan.status !== 'pending') return fail('This quote is no longer open');
    releasePlan(plan, 'withdrawn');
    var r = plan.requestId && find(st.requests, plan.requestId); if (r) { r.status = 'new'; r.planId = null; }
    pill(plan.clientId, 'Quote withdrawn');
    return { ok: true };
  }; undoable('quote.withdraw');
  A['quote.nudge'] = function (p) {
    var plan = P(p.planId); if (!plan || plan.status !== 'pending') return fail('This quote is no longer open');
    plan.nudgedAt = now(); pill(plan.clientId, 'Reminder sent. The dates are held until ' + R.fmtDateTime(plan.lapsesAt), 'client');
    return { ok: true };
  };
  A['quote.decline'] = function (p) {
    var plan = P(p.planId); if (!plan || plan.status !== 'pending') return fail('This quote is no longer open');
    releasePlan(plan, 'declined');
    var r = plan.requestId && find(st.requests, plan.requestId); if (r) r.status = 'declined';
    pill(plan.clientId, C(plan.clientId).first + ' declined the quote. The dates are open again', 'artist');
    return { ok: true };
  };

  /* ----- paying */
  A['pay.deposit'] = function (p) {
    var plan = P(p.planId); if (!plan) return fail('We could not find that quote');
    if (plan.status === 'lapsed') return fail('This quote lapsed after 48 hours. Ask Jess for new dates');
    if (plan.status !== 'pending') return fail('This quote is no longer open');
    var pay = payPlanDeposit(plan, p.method);
    pill(plan.clientId, 'Deposit paid, ' + R.money(pay.baseCents), 'artist');
    tick('deposit');
    return { ok: true, paymentId: pay.id, payment: pay, planId: plan.id, sittingId: plan.sittings[0] };
  };
  A['pay.balance'] = function (p) {
    var s = S(p.sittingId); if (!s) return fail('We could not find that sitting');
    if (s.status !== 'confirmed' && s.status !== 'completed') return fail('There is nothing to pay for this sitting');
    var due = remaining(s); if (!due) return fail('This sitting is already paid');
    var pay = addPayment({ clientId: s.clientId, planId: s.planId, sittingIds: [s.id], type: 'balance', baseCents: due, method: p.method || 'wallet', label: s.serviceName + ' balance' });
    s.paidCents = s.priceCents; sync(s);
    if (s.request) { s.request.paidAt = pay.at; if (!s.request.seenAt) s.request.seenAt = pay.at; }
    pill(s.clientId, 'Balance paid, ' + R.money(due), 'artist');
    tick('balance');
    return { ok: true, paymentId: pay.id, payment: pay };
  };
  A['book.now'] = function (p) {
    var sv = SV(p.serviceId); if (!sv || !sv.bookNow) return fail('This service needs a quote first');
    if (!st.artist.takingBookings) return fail('Jess is not taking bookings right now');
    if (!R.slotFits(p.start, R.minutesOf(p.start), sv.minutes, ctx())) return fail('That time has just been taken. Pick another');
    var known = me() || (p.clientId && C(p.clientId)), dob = (known && known.dob) || p.dob || null;
    if (dob && !R.isAdult(dob, now())) return fail('You need to be 18 or over to book a tattoo');
    var c = ensureClient(p);
    if (!c.dob && p.dob) c.dob = p.dob;
    var plan = makePlan(c, sv, [p.start], { source: 'booknow', photo: sv.photo });
    post(c.id, 'client', 'proposal', '', { planId: plan.id });
    var pay = payPlanDeposit(plan, p.method);
    pill(c.id, 'Booked and deposit paid, ' + R.money(pay.baseCents), 'artist');
    return { ok: true, planId: plan.id, sittingId: plan.sittings[0], clientId: c.id, paymentId: pay.id, payment: pay };
  };
  A['payment.refund'] = function (p) {
    var pay = find(st.payments, p.paymentId); if (!pay || pay.type === 'refund') return fail('We could not find that payment');
    if (pay.refundedAt) return fail('This payment was already refunded');
    var r = addRefund(pay, pay.baseCents, pay.sittingIds.slice(), 'Refund'); pay.refundedAt = r.at;
    pay.sittingIds.forEach(function (id) {
      var s = S(id); if (!s) return;
      if (pay.type === 'deposit') {
        s.paidCents = Math.max(0, s.paidCents - s.depositCents);
        if (s.status === 'confirmed' || s.status === 'pending') { s.status = 'cancelled'; s.cancel = { at: r.at, mode: 'refund', refundCents: 0, reason: 'Refunded' }; }
      } else { s.paidCents = Math.max(0, s.paidCents - pay.baseCents); if (s.request) s.request.paidAt = null; s.cash = false; }
      sync(s);
    });
    var plan = pay.planId && P(pay.planId);
    if (plan && pay.type === 'deposit') plan.status = 'refunded';
    pill(pay.clientId, 'Refunded ' + R.money(-r.clientTotalCents) + ', booking fee included', 'client');
    return { ok: true, refundCents: -r.clientTotalCents };
  }; undoable('payment.refund');

  /* ----- forms */
  A['forms.sign'] = function (p) {
    var s = S(p.sittingId); if (!s) return fail('We could not find that sitting');
    var answers = p.answers, photoOk = p.photoOk !== false;
    if (p.nothingChanged) {
      var last = lastSignedForms(s.clientId, s.id); if (!last) return fail('Please answer the five questions first');
      answers = last.forms.answers.slice(); photoOk = last.forms.photoOk;
    } else {
      if (!answers || answers.length !== 5 || answers.some(function (a) { return typeof a !== 'boolean'; })) return fail('Answer all five questions');
      if (!p.consent) return fail('Tick that you have read the 5 points');
      if (!p.signature) return fail('Add your signature');
    }
    s.forms = { signedAt: now(), answers: answers.slice(), flags: R.MEDICAL.filter(function (q, i) { return answers[i]; }), photoOk: photoOk, nudgedAt: s.forms.nudgedAt };
    pill(s.clientId, s.forms.flags.length ? 'Forms signed. ' + R.plural(s.forms.flags.length, 'answer') + ' for Jess to check' : 'Forms signed', 'artist');
    tick('forms');
    return { ok: true, flags: s.forms.flags };
  };
  A['forms.nudge'] = function (p) {
    var s = S(p.sittingId); if (!s || s.forms.signedAt) return fail('The forms are already signed');
    s.forms.nudgedAt = now(); pill(s.clientId, 'Forms reminder sent', 'client');
    if (!isPersonaClient(s.clientId)) job(5000, function () {
      var x = S(p.sittingId); if (!x || x.forms.signedAt || !holds(x)) return false;
      x.forms = { signedAt: now(), answers: [false, false, false, false, false], flags: [], photoOk: true, nudgedAt: x.forms.nudgedAt };
      pill(x.clientId, 'Forms signed', 'artist');
    });
    return { ok: true };
  };

  /* ----- the day of the sitting */
  A['sitting.arrive'] = function (p) {
    var s = S(p.sittingId); if (!s || s.status !== 'confirmed') return fail('This sitting is not confirmed');
    if (!R.sameDay(s.start, now())) return fail('You can mark arrival on the day of the sitting');
    if (s.arrivedAt) return fail('Already marked as arrived');
    s.arrivedAt = now(); tick('arrive');
    return { ok: true };
  }; undoable('sitting.arrive');
  A['sitting.adjust'] = function (p) {
    var s = S(p.sittingId); if (!s || s.status !== 'confirmed') return fail('This sitting can no longer be changed');
    if (p.addMinutes) {
      var add = Math.round(p.addMinutes / 15) * 15, rate = s.priceCents / s.minutes;
      if (s.minutes + add < 30 || s.minutes + add > 720) return fail('A sitting runs from 30 minutes to 12 hours');
      s.priceCents = Math.max(s.paidCents, Math.round((s.priceCents + rate * add) / 100) * 100); s.minutes += add;
    }
    if (p.priceCents != null) {
      if (p.priceCents < s.paidCents) return fail(R.money(s.paidCents) + ' is already paid, so the total cannot go below that');
      s.priceCents = Math.round(p.priceCents);
    }
    sync(s);
    return { ok: true, remainingCents: remaining(s) };
  }; undoable('sitting.adjust');
  A['sitting.cash'] = function (p) {
    var s = S(p.sittingId); if (!s || (s.status !== 'confirmed' && s.status !== 'completed')) return fail('This sitting cannot take a payment');
    var due = remaining(s); if (!due) return fail('This sitting is already paid');
    var pay = addPayment({ clientId: s.clientId, planId: s.planId, sittingIds: [s.id], type: 'balance', baseCents: due, method: 'cash', label: s.serviceName + ' balance, cash' });
    s.paidCents = s.priceCents; s.cash = true; sync(s);
    if (s.request) s.request.paidAt = pay.at;
    pill(s.clientId, 'Balance paid in cash, ' + R.money(due));
    return { ok: true, paymentId: pay.id };
  }; undoable('sitting.cash');
  A['sitting.finish'] = function (p) {
    var s = S(p.sittingId); if (!s || s.status !== 'confirmed') return fail('This sitting is not in progress');
    if (!s.arrivedAt && now() < s.start) return fail('Mark the client as arrived first');
    if (p.amountCents != null) { if (p.amountCents < 0) return fail('The balance cannot be below zero'); s.priceCents = s.paidCents + Math.round(p.amountCents); }
    if (!s.arrivedAt) s.arrivedAt = s.start;
    s.status = 'completed'; s.finishedAt = now(); sync(s);
    var due = remaining(s);
    if (due) {
      s.request = { amountCents: due, sentAt: now(), seenAt: null, paidAt: null };
      post(s.clientId, 'artist', 'payreq', '', { sittingId: s.id });
      job(3000, function () { var x = S(p.sittingId); if (!x || !x.request || x.request.seenAt) return false; x.request.seenAt = now(); });
    } else pill(s.clientId, 'Sitting ' + s.index + ' of ' + s.total + ' finished. Nothing left to pay');
    tick('finish');
    return { ok: true, remainingCents: due };
  }; undoable('sitting.finish');
  A['sitting.seen'] = function (p) {
    var s = S(p.sittingId); if (!s || !s.request || s.request.seenAt) return { ok: true, unchanged: true };
    s.request.seenAt = now(); return { ok: true };
  };
  A['sitting.resend'] = function (p) {
    var s = S(p.sittingId); if (!s || !remaining(s) || s.status !== 'completed') return fail('There is nothing left to collect');
    s.request = { amountCents: remaining(s), sentAt: now(), seenAt: null, paidAt: null }; s.resentAt = now();
    pill(s.clientId, 'Balance link sent again, ' + R.money(remaining(s) + R.clientFee(remaining(s))) + ' with the booking fee', 'client');
    job(3000, function () { var x = S(p.sittingId); if (!x || !x.request || x.request.seenAt) return false; x.request.seenAt = now(); });
    return { ok: true };
  }; undoable('sitting.resend');

  /* ----- moving */
  function doMove(s, start) {
    s.movedFrom = s.start; s.start = start;
    st.moves.forEach(function (m) { if (m.sittingId === s.id && m.status === 'pending') m.status = 'closed'; });
  }
  A['sitting.move'] = function (p) {
    var s = S(p.sittingId); if (!s || (s.status !== 'confirmed' && s.status !== 'pending')) return fail('This sitting can no longer be moved');
    if (p.start === s.start) return fail('That is the time it already has');
    var bad = checkStart(p.start, s.minutes, p, s.id); if (bad) return bad;
    var from = s.start; doMove(s, p.start);
    if (role() === 'client') pill(s.clientId, 'Moved to ' + R.fmtDateTime(p.start), 'artist'); else pill(s.clientId, 'Moved to ' + R.fmtDateTime(p.start), 'client');
    tick('move');
    return { ok: true, from: from, to: p.start };
  }; undoable('sitting.move');
  A['move.ask'] = function (p) {
    var s = S(p.sittingId); if (!s || s.status !== 'confirmed') return fail('This sitting cannot be moved');
    if (!R.canAskToMove(s.start, now(), st.artist.noticeHours)) return fail('Your sitting is less than ' + st.artist.noticeHours + ' hours away, so it can no longer be moved here. Message Jess instead');
    if (!R.slotFits(p.start, R.minutesOf(p.start), s.minutes, ctx({ excludeId: s.id }))) return fail('That time has just been taken. Pick another');
    st.moves.forEach(function (m) { if (m.sittingId === s.id && m.status === 'pending') m.status = 'closed'; });
    var m = { id: nid('mv'), sittingId: s.id, clientId: s.clientId, from: s.start, to: p.start, at: now(), status: 'pending' };
    st.moves.push(m); post(s.clientId, 'client', 'move', '', { moveId: m.id });
    return { ok: true, moveId: m.id };
  };
  A['move.withdraw'] = function (p) {
    var m = find(st.moves, p.moveId); if (!m || m.status !== 'pending') return fail('This request is no longer open');
    if (p.silent) {
      var t = T(m.clientId), had = t.messages.length;
      st.moves = st.moves.filter(function (x) { return x.id !== m.id; });
      t.messages = t.messages.filter(function (x) { return !(x.kind === 'move' && x.moveId === m.id); });
      if (t.messages.length < had && t.unreadArtist > 0) t.unreadArtist--;
    } else { m.status = 'closed'; pill(m.clientId, 'Move request withdrawn', 'artist'); }
    return { ok: true };
  };
  A['move.answer'] = function (p) {
    var m = find(st.moves, p.moveId); if (!m || m.status !== 'pending') return fail('This request is no longer open');
    var s = S(m.sittingId);
    if (p.agree) {
      if (!s || s.status !== 'confirmed') return fail('This sitting can no longer be moved');
      if (m.to < now() || clash(m.to, s.minutes, s.id)) return fail('That time is no longer free. Offer another from the sitting');
      doMove(s, m.to); m.status = 'agreed';
      pill(m.clientId, 'Moved to ' + R.fmtDateTime(m.to), 'client'); tick('move');
    } else { m.status = 'declined'; pill(m.clientId, 'Move declined. The time stays ' + R.fmtDateTime(m.from), 'client'); }
    return { ok: true };
  }; undoable('move.answer');

  /* ----- cancelling */
  function cancelTargets(s, all) {
    if (!all) return [s];
    return P(s.planId).sittings.map(S).filter(function (x) { return (x.status === 'confirmed' || x.status === 'pending') && x.start >= s.start; });
  }
  function cancelPreview(sittingId, all) {
    var s = S(sittingId); if (!s) return null;
    var list = cancelTargets(s, all), plan = P(s.planId), pay = plan && find(st.payments, plan.depositPaymentId), refund = 0, keep = 0;
    list.forEach(function (x) {
      var paid = Math.min(x.paidCents, x.depositCents);
      keep += paid;
      if (pay && paid) refund += paid + refundShare(pay, paid).fee;
    });
    return { count: list.length, refundCents: refund, keepCents: keep, sittings: list };
  }
  A['sitting.cancel'] = function (p) {
    var s = S(p.sittingId); if (!s || (s.status !== 'confirmed' && s.status !== 'pending')) return fail('This sitting can no longer be cancelled');
    var mode = p.mode === 'refund' ? 'refund' : 'keep', pv = cancelPreview(s.id, !!p.all), plan = P(s.planId), pay = find(st.payments, plan.depositPaymentId), freed = [];
    pv.sittings.forEach(function (x) {
      var paid = Math.min(x.paidCents, x.depositCents), refunded = 0;
      if (mode === 'refund' && pay && paid) { var r = addRefund(pay, paid, [x.id], 'Refund, cancelled by Jess'); refunded = -r.clientTotalCents; x.paidCents -= paid; }
      x.status = 'cancelled'; x.cancel = { at: now(), mode: mode, refundCents: refunded, reason: p.reason || '' }; sync(x);
      freed.push({ start: x.start, minutes: x.minutes });
      st.moves.forEach(function (m) { if (m.sittingId === x.id && m.status === 'pending') m.status = 'closed'; });
    });
    var left = plan.sittings.map(S).filter(function (x) { return x.status === 'confirmed' || x.status === 'pending' || x.status === 'completed'; });
    if (!left.length) plan.status = plan.status === 'pending' ? 'withdrawn' : (mode === 'refund' ? 'refunded' : plan.status);
    var what = pv.count > 1 ? R.plural(pv.count, 'sitting') + ' cancelled' : R.fmtDate(s.start) + ' cancelled';
    pill(s.clientId, mode === 'refund' && pv.refundCents ? what + '. ' + R.money(pv.refundCents) + ' refunded, booking fee included'
      : pv.keepCents ? what + '. The ' + R.money(pv.keepCents) + ' deposit is kept under the booking terms' : what, 'client');
    return { ok: true, refundCents: mode === 'refund' ? pv.refundCents : 0, keptCents: mode === 'keep' ? pv.keepCents : 0, freed: freed };
  }; undoable('sitting.cancel');
  A['sitting.noshow'] = function (p) {
    var s = S(p.sittingId); if (!s || s.status !== 'confirmed') return fail('This sitting is not confirmed');
    if (now() < s.start) return fail('You can mark a no-show once the start time has passed');
    s.status = 'no-show'; s.cancel = { at: now(), mode: 'keep', refundCents: 0, reason: 'No-show' };
    pill(s.clientId, 'Marked as a no-show. The ' + R.money(Math.min(s.paidCents, s.depositCents)) + ' deposit is kept', 'client');
    return { ok: true, keptCents: Math.min(s.paidCents, s.depositCents), freed: [{ start: s.start, minutes: s.minutes }] };
  }; undoable('sitting.noshow');

  /* ----- waitlist and offers */
  A['waitlist.join'] = function (p) {
    var c = p.clientId ? C(p.clientId) : me(), sv = SV(p.serviceId || st.artist.services[0].id);
    if (!c) return fail('Send a request first so Jess knows who you are'); if (!sv) return fail('Choose a service');
    var w = st.waitlist.filter(function (x) { return x.clientId === c.id; })[0];
    if (w) { w.serviceId = sv.id; w.note = String(p.note || '').slice(0, 500); if (w.status !== 'offered') w.status = 'waiting'; }
    else { st.waitlist.push({ id: nid('w'), clientId: c.id, serviceId: sv.id, note: String(p.note || '').slice(0, 500), joinedAt: now(), status: 'waiting' }); pill(c.id, c.first + ' wants to hear if an earlier time opens', 'artist'); }
    return { ok: true };
  };
  A['waitlist.leave'] = function (p) {
    var c = p && p.clientId ? C(p.clientId) : me(); if (!c) return fail('Not on the waitlist');
    st.waitlist = st.waitlist.filter(function (x) { return x.clientId !== c.id; });
    return { ok: true };
  };
  function offerEntry(clientId, sv, priceCents, minutes) {
    var pct = R.depositPct(st.artist.plan, st.artist.depositPct);
    return { clientId: clientId, serviceId: sv.id, minutes: minutes || sv.minutes, priceCents: priceCents, depositCents: R.deposit(priceCents, pct) };
  }
  A['offer.waitlist'] = function (p) {
    if (!(p.start >= now())) return fail('That time has already passed');
    var chosen = st.waitlist.filter(function (w) { return w.status === 'waiting' && (!p.entries || p.entries.some(function (e) { return e.waitlistId === w.id; })); });
    if (!chosen.length) return fail('Tick at least one person to offer it to');
    var c0 = ctx(), entries = [], skipped = [];
    chosen.forEach(function (w) {
      var sv = SV(w.serviceId), pe = (p.entries || []).filter(function (e) { return e.waitlistId === w.id; })[0];
      if (!sv || !R.slotFits(p.start, R.minutesOf(p.start), sv.minutes, c0)) { skipped.push(w.clientId); return; }
      var e = offerEntry(w.clientId, sv, (pe && pe.priceCents) || sv.priceCents); e.waitlistId = w.id; entries.push(e);
    });
    if (!entries.length) return fail('None of their services fit in that time');
    var o = { id: nid('o'), kind: 'waitlist', start: p.start, minutes: Math.max.apply(null, entries.map(function (e) { return e.minutes; })), entries: entries,
      status: 'open', sentAt: now(), takenBy: null, discountPct: 0, planId: null };
    st.offers.push(o);
    entries.forEach(function (e) { find(st.waitlist, e.waitlistId).status = 'offered'; post(e.clientId, 'artist', 'offer', '', { offerId: o.id }); });
    tick('fill');
    if (!entries.some(function (e) { return isPersonaClient(e.clientId); })) job(8000, function () { var x = find(st.offers, o.id); if (!x || x.status !== 'open') return false; takeOffer(x, x.entries[0].clientId, 'wallet'); });
    return { ok: true, offerId: o.id, count: entries.length, skipped: skipped };
  }; undoable('offer.waitlist');
  function audience(start) {
    var t = now();
    /* anyone already offered this very time (the waitlist offer, taken back or not) is not sent it a second time */
    var told = {};
    if (start != null) st.offers.forEach(function (o) { if (o.start === start) o.entries.forEach(function (e) { told[e.clientId] = true; }); });
    return st.clients.filter(function (c) {
      if (T(c.id).blocked) return false;
      var hasNext = st.sittings.some(function (s) { return s.clientId === c.id && (s.status === 'confirmed' || s.status === 'pending') && s.start > t; });
      var hasPast = st.sittings.some(function (s) { return s.clientId === c.id && s.status === 'completed'; });
      return hasPast && !hasNext && !told[c.id];
    });
  }
  A['offer.lastminute'] = function (p) {
    var sv = SV(p.serviceId || st.artist.services[0].id); if (!sv) return fail('Choose a service');
    var pct = Math.min(40, Math.max(5, Math.round((p.discountPct == null ? 15 : p.discountPct) / 5) * 5));
    if (!R.slotFits(p.start, R.minutesOf(p.start), sv.minutes, ctx())) return fail('That time is no longer free');
    var aud = audience(p.start); if (!aud.length) return fail('Everyone you have tattooed already has a sitting booked');
    var price = Math.round(sv.priceCents * (100 - pct) / 100);
    var o = { id: nid('o'), kind: 'lastminute', start: p.start, minutes: sv.minutes, entries: aud.map(function (c) { return offerEntry(c.id, sv, price); }),
      status: 'open', sentAt: now(), takenBy: null, discountPct: pct, fullPriceCents: sv.priceCents, planId: null };
    st.offers.push(o);
    o.entries.forEach(function (e) { post(e.clientId, 'artist', 'offer', '', { offerId: o.id }); });
    tick('fill');
    var first = o.entries.filter(function (e) { return !isPersonaClient(e.clientId); })[0];
    if (first) job(10000, function () { var x = find(st.offers, o.id); if (!x || x.status !== 'open') return false; takeOffer(x, first.clientId, 'wallet'); });
    return { ok: true, offerId: o.id, count: aud.length, priceCents: price };
  }; undoable('offer.lastminute');
  function closeOffer(o, status, winner) {
    o.status = status;
    o.entries.forEach(function (e) {
      var w = e.waitlistId && find(st.waitlist, e.waitlistId);
      if (e.clientId === winner) { if (w) st.waitlist = st.waitlist.filter(function (x) { return x.id !== w.id; }); return; }
      if (w && w.status === 'offered') w.status = 'waiting';
      if (status === 'taken') pill(e.clientId, o.kind === 'waitlist' ? 'That time has gone to someone else. You are still on the waitlist' : 'That time has been taken');
    });
  }
  function takeOffer(o, clientId, method) {
    var e = o.entries.filter(function (x) { return x.clientId === clientId; })[0], c = C(clientId), sv = SV(e.serviceId);
    var plan = makePlan(c, sv, [o.start], { priceCents: e.priceCents, minutes: e.minutes, source: o.kind, photo: c.photos[0] || sv.photo, discountPct: o.discountPct, offerId: o.id });
    plan.depositCents = e.depositCents; S(plan.sittings[0]).depositCents = e.depositCents;
    o.takenBy = clientId; o.planId = plan.id; closeOffer(o, 'taken', clientId);
    var pay = payPlanDeposit(plan, method);
    pill(clientId, 'Deposit paid, ' + R.money(pay.baseCents) + '. ' + R.fmtDateTime(o.start) + ' is held', 'artist');
    return { plan: plan, pay: pay };
  }
  A['offer.take'] = function (p) {
    var o = find(st.offers, p.offerId), c = p.clientId ? C(p.clientId) : me();
    if (!o || !c) return fail('We could not find that offer');
    if (o.status === 'taken') return fail('Someone else took this time first. You are still on the waitlist');
    if (o.status !== 'open' || o.start < now()) return fail('This offer has closed');
    if (!o.entries.some(function (e) { return e.clientId === c.id; })) return fail('This offer was not sent to you');
    var r = takeOffer(o, c.id, p.method), e = o.entries.filter(function (x) { return x.clientId === c.id; })[0];
    /* a quote still waiting for the same tattoo is replaced by the earlier time: one deposit, not two */
    st.plans.forEach(function (old) {
      if (old.id === r.plan.id || old.clientId !== c.id || old.status !== 'pending' || old.serviceId !== e.serviceId) return;
      var first = S(old.sittings[0]);
      releasePlan(old, 'withdrawn');
      var rq = old.requestId && find(st.requests, old.requestId); if (rq) { rq.status = 'booked'; rq.planId = r.plan.id; }
      pill(c.id, 'The quote for ' + (first ? R.fmtDate(first.start) : 'the later date') + ' was replaced by ' + R.fmtDate(o.start), null, 'client');
    });
    return { ok: true, planId: r.plan.id, sittingId: r.plan.sittings[0], paymentId: r.pay.id, payment: r.pay };
  };
  /* An earlier time taken by a client who already holds a date for the same tattoo: the sitting moves, the deposit
     carries over and nothing is paid. */
  A['offer.move'] = function (p) {
    var o = find(st.offers, p.offerId), s = S(p.sittingId), c = s && C(s.clientId);
    if (!o || !s || !c) return fail('We could not find that offer');
    if (o.status === 'taken') return fail('Someone else took this time first. You are still on the waitlist');
    if (o.status !== 'open' || o.start < now()) return fail('This offer has closed');
    if (!o.entries.some(function (e) { return e.clientId === c.id; })) return fail('This offer was not sent to you');
    if (s.status !== 'confirmed') return fail('This sitting can no longer be moved');
    if (clash(o.start, s.minutes, [s.id, o.id])) return fail('That time is no longer free');
    o.takenBy = c.id; o.planId = s.planId; closeOffer(o, 'taken', c.id);
    st.waitlist = st.waitlist.filter(function (w) { return w.clientId !== c.id; });
    var from = s.start; doMove(s, o.start);
    pill(c.id, c.first + ' took the earlier time. Moved to ' + R.fmtDateTime(o.start) + ', deposit carried over', 'artist');
    return { ok: true, from: from, to: o.start, sittingId: s.id };
  }; undoable('offer.move');
  A['offer.withdraw'] = function (p) {
    var o = find(st.offers, p.offerId); if (!o || o.status !== 'open') return fail('This offer has closed');
    closeOffer(o, 'withdrawn', null);
    return { ok: true };
  }; undoable('offer.withdraw');

  /* ----- people */
  A['client.add'] = function (p) {
    var name = String(p.name || '').trim().replace(/\s+/g, ' '); if (name.length < 2) return fail('Add their name');
    var c = { id: nid('c'), name: name, first: name.split(' ')[0], email: '', phone: '', hue: (st.seq * 53) % 360, photos: [], tags: [], notes: [], dob: null, createdAt: now(), visitor: false };
    st.clients.push(c); T(c.id);
    return { ok: true, clientId: c.id };
  }; undoable('client.add');
  A['client.tag'] = function (p) {
    var c = C(p.clientId), tag = String(p.tag || '').trim().slice(0, 30); if (!c || !tag) return fail('Add a tag');
    var has = c.tags.indexOf(tag) >= 0, on = p.on == null ? !has : !!p.on;
    if (on && !has) c.tags.push(tag); if (!on && has) c.tags = c.tags.filter(function (t) { return t !== tag; });
    return { ok: true, on: on };
  };
  A['client.note'] = function (p) {
    var c = C(p.clientId), text = String(p.text || '').trim(); if (!c || !text) return fail('Write a note first');
    var n = { id: nid('n'), text: text.slice(0, 500), at: now() }; c.notes.unshift(n);
    return { ok: true, noteId: n.id };
  };
  A['client.noteRemove'] = function (p) {
    var c = C(p.clientId); if (!c) return fail('We could not find that person');
    c.notes = c.notes.filter(function (n) { return n.id !== p.noteId; });
    return { ok: true };
  }; undoable('client.noteRemove');

  /* ----- settings (saved as you touch them) */
  A['settings.plan'] = function (p) {
    if (!R.PLANS[p.plan]) return fail('Unknown plan');
    st.artist.plan = p.plan; st.artist.depositPct = R.depositPct(p.plan, st.artist.depositPct);
    if (p.plan !== 'free') tick('pro');
    return { ok: true };
  }; undoable('settings.plan');
  A['settings.depositPct'] = function (p) {
    if (R.depositLocked(st.artist.plan)) return fail('Fixed at 25% on Free. Choose your own on Pro');
    st.artist.depositPct = R.depositPct(st.artist.plan, p.pct);
    if (st.artist.depositPct !== 25) tick('depositSplit');
    return { ok: true, pct: st.artist.depositPct };
  };
  function q15(m) { return Math.round(m / 15) * 15; }
  A['settings.hours'] = function (p) {
    var h = st.artist.hours[p.day]; if (!h) return fail('Unknown day');
    var n = { on: h.on, type: h.type, start: h.start, end: h.end, breakStart: h.breakStart, breakEnd: h.breakEnd }, x = p.patch || {};
    if (x.type) { n.type = x.type; n.on = x.type !== 'off'; }
    if (x.start != null) n.start = Math.max(360, Math.min(q15(x.start), n.end - 120));
    if (x.end != null) n.end = Math.min(1320, Math.max(q15(x.end), n.start + 120));
    if (x.breakStart !== undefined) { n.breakStart = x.breakStart == null ? null : q15(x.breakStart); n.breakEnd = x.breakEnd == null ? (n.breakStart == null ? null : n.breakStart + 30) : q15(x.breakEnd); }
    if (n.breakStart != null && (n.breakStart <= n.start || n.breakEnd >= n.end)) { n.breakStart = null; n.breakEnd = null; }
    st.artist.hours[p.day] = n;
    return { ok: true, hours: n };
  };
  A['settings.hoursCycle'] = function (p) {
    var h = st.artist.hours[p.day]; if (!h) return fail('Unknown day');
    var next = h.type === 'tattoo' ? 'design' : h.type === 'design' ? 'off' : 'tattoo';
    h.type = next; h.on = next !== 'off';
    return { ok: true, type: next };
  };
  A['settings.hoursCopy'] = function (p) {
    var h = st.artist.hours[p.day]; if (!h) return fail('Unknown day');
    st.artist.hours.forEach(function (x) { if (x !== h && x.on && x.type === 'tattoo') { x.start = h.start; x.end = h.end; x.breakStart = h.breakStart; x.breakEnd = h.breakEnd; } });
    return { ok: true };
  }; undoable('settings.hoursCopy');
  A['settings.service'] = function (p) {
    var sv = SV(p.serviceId), x = p.patch || {}; if (!sv) return fail('Unknown service');
    if (x.name != null && String(x.name).trim()) sv.name = String(x.name).trim().slice(0, 40);
    if (x.minutes != null) sv.minutes = Math.min(720, Math.max(30, Math.round(x.minutes / 30) * 30));
    if (x.priceCents != null) sv.priceCents = Math.min(500000, Math.max(5000, Math.round(x.priceCents / 5000) * 5000));
    if (x.sittings != null) sv.sittings = Math.min(52, Math.max(1, Math.round(x.sittings)));
    if (x.bookNow != null) sv.bookNow = !!x.bookNow;
    return { ok: true, service: sv };
  };
  A['settings.reminder'] = function (p) {
    if (!(p.key in st.artist.reminders)) return fail('Unknown reminder');
    st.artist.reminders[p.key] = p.on == null ? !st.artist.reminders[p.key] : !!p.on;
    return { ok: true, on: st.artist.reminders[p.key] };
  };
  A['settings.wallpaper'] = function (p) {
    if (WALLS.indexOf(p.wallpaper) < 0) return fail('Unknown wallpaper');
    if (st.artist.wallpaper !== p.wallpaper) tick('wallpaper');
    st.artist.wallpaper = p.wallpaper;
    return { ok: true };
  };
  A['settings.booking'] = function (p) {
    if (p.takingBookings != null) st.artist.takingBookings = !!p.takingBookings;
    if (p.linkName != null) {
      var n = String(p.linkName).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 50);
      if (n.length < 3) return fail('Use at least 3 letters or numbers');
      st.artist.linkName = n;
    }
    if (p.bio != null) st.artist.bio = String(p.bio).slice(0, 500);
    return { ok: true, linkName: st.artist.linkName };
  };

  /* ----- supplies */
  function usualLine(productId, optionId) { return st.supplies.usual.filter(function (u) { return u.productId === productId && (!optionId || u.optionId === optionId); })[0]; }
  A['supplies.qty'] = function (p) {
    var u = usualLine(p.productId, p.optionId); if (!u) return fail('That is not in your usual order');
    u.qty = Math.min(12, Math.max(0, Math.round(p.qty)));
    return { ok: true, qty: u.qty };
  };
  A['supplies.add'] = function (p) {
    var pr = find(st.supplies.products, p.productId); if (!pr) return fail('We could not find that product');
    var opt = find(pr.options, p.optionId) || pr.options[0], qty = Math.min(12, Math.max(1, Math.round(p.qty || 1)));
    var u = usualLine(pr.id, opt.id);
    if (u) u.qty = Math.min(12, p.replace ? qty : u.qty + qty); else st.supplies.usual.push({ productId: pr.id, optionId: opt.id, qty: qty });
    return { ok: true };
  }; undoable('supplies.add');
  A['supplies.remove'] = function (p) {
    st.supplies.usual = st.supplies.usual.filter(function (u) { return !(u.productId === p.productId && (!p.optionId || u.optionId === p.optionId)); });
    return { ok: true };
  }; undoable('supplies.remove');
  function supplyLines() {
    return st.supplies.usual.map(function (u) {
      var pr = find(st.supplies.products, u.productId), o = find(pr.options, u.optionId) || pr.options[0];
      return { productId: pr.id, optionId: o.id, name: pr.name, option: o.label, priceCents: o.priceCents, qty: u.qty, product: pr };
    });
  }
  A['supplies.reorder'] = function () {
    var lines = supplyLines().filter(function (l) { return l.qty > 0; }); if (!lines.length) return fail('Your order is empty. Drag a quantity up first');
    var t = R.supplyTotals(lines);
    var o = { id: nid('o'), at: now(), lines: lines.map(function (l) { return { productId: l.productId, optionId: l.optionId, name: l.name, option: l.option, priceCents: l.priceCents, qty: l.qty }; }),
      subtotalCents: t.subtotalCents, shippingCents: t.shippingCents, feeCents: t.feeCents, totalCents: t.totalCents, supplier: st.supplies.supplier.name };
    var prev = st.supplies.orders[0];
    st.supplies.orders.unshift(o); tick('reorder');
    /* a small top-up does not reset the clock: only an order worth most of the last one does */
    if (!prev || !prev.subtotalCents || o.subtotalCents >= prev.subtotalCents * 0.6) st.supplies.lastOrderAt = o.at;
    return { ok: true, orderId: o.id, totalCents: o.totalCents };
  }; undoable('supplies.reorder');

  /* ----- messages */
  A['message.send'] = function (p) {
    var t = p.threadId ? find(st.threads, p.threadId) : (p.clientId ? T(p.clientId) : (me() ? T(me().id) : null)), text = String(p.text || '').trim();
    if (!t) return fail('We could not find that conversation'); if (!text) return fail('Write a message first');
    if (t.blocked) return fail('This conversation is blocked');
    var from = p.from || role(), other = from === 'artist' ? 'client' : 'artist';
    post(t.clientId, from, 'text', text.slice(0, 2000));
    if (from === 'artist') t.unreadArtist = 0; else t.unreadClient = 0;
    if (p.reply !== false) job(2000, function () { var x = find(st.threads, t.id); if (!x || x.blocked) return false; post(x.clientId, other, 'text', scripted(text, from)); });
    return { ok: true };
  };
  A['thread.read'] = function (p) {
    var t = find(st.threads, p.threadId) || (p.clientId && T(p.clientId)); if (!t) return fail('We could not find that conversation');
    var k = (p.side || role()) === 'artist' ? 'unreadArtist' : 'unreadClient';
    if (!t[k]) return { ok: true, unchanged: true };
    t[k] = 0; return { ok: true };
  };
  A['thread.report'] = function (p) {
    var t = find(st.threads, p.threadId); if (!t) return fail('We could not find that conversation'); if (!p.reason) return fail('Choose a reason');
    t.reportedAt = now(); t.reportReason = String(p.reason);
    return { ok: true };
  };
  A['thread.block'] = function (p) {
    var t = find(st.threads, p.threadId); if (!t) return fail('We could not find that conversation');
    t.blocked = p.on == null ? !t.blocked : !!p.on;
    return { ok: true, blocked: t.blocked };
  };

  /* ---------------------------------------------------------------- automations (run by the clock) */
  function automations() {
    var t = now(), changed = false, rem = st.artist.reminders;
    st.plans.forEach(function (plan) {
      if (plan.status !== 'pending' || plan.source !== 'quote') return;
      if (t >= plan.lapsesAt) {
        releasePlan(plan, 'lapsed'); var r = plan.requestId && find(st.requests, plan.requestId); if (r) r.status = 'lapsed';
        post(plan.clientId, 'system', 'pill', 'Quote lapsed. The dates are open again').at = plan.lapsesAt; changed = true;
      } else if (rem.quoteNudge && !plan.nudgedAt && t >= plan.sentAt + R.QUOTE.nudgeHours * HOUR) {
        plan.nudgedAt = plan.sentAt + R.QUOTE.nudgeHours * HOUR;
        post(plan.clientId, 'system', 'pill', 'Reminder sent. The dates are held until ' + R.fmtDateTime(plan.lapsesAt)).at = plan.nudgedAt; changed = true;
      }
    });
    st.sittings.forEach(function (s) {
      if (s.status !== 'confirmed') return;
      if (rem.forms && !s.forms.signedAt && !s.forms.remindedAt && !s.forms.nudgedAt && s.start - t < 24 * HOUR && s.start > t) { s.forms.remindedAt = t; pill(s.clientId, 'Forms reminder sent'); changed = true; }
      if (rem.balanceLink && !s.linkSentAt && R.sameDay(s.start, t) && R.minutesOf(t) >= 480 && remaining(s) > 0) {
        s.linkSentAt = t; pill(s.clientId, 'Balance link sent for today, ' + R.money(remaining(s) + R.clientFee(remaining(s))) + ' with the booking fee').at = Math.min(t, R.at(t, 480)); changed = true;
      }
    });
    st.offers.forEach(function (o) { if (o.status === 'open' && o.start < t) { closeOffer(o, 'expired', null); changed = true; } });
    st.threads.forEach(function (th) { th.messages.sort(function (a, b) { return a.at - b.at; }); });
    return changed;
  }
  function runJobs(all) {
    var t = realNow(), due = jobs.filter(function (j) { return all || j.at <= t; }), changed = false;
    if (!due.length) return false;
    jobs = jobs.filter(function (j) { return due.indexOf(j) < 0; });
    due.forEach(function (j) { if (j.fn() !== false) changed = true; });
    return changed;
  }
  function heartbeat() {
    if (!st) return;
    var changed = runJobs(false);
    var minute = Math.floor(now() / MIN);
    if (minute !== lastMinute) { lastMinute = minute; if (automations()) changed = true; changed = true; }
    if (changed) { save(); emit({ action: 'tick' }); }
  }

  /* ---------------------------------------------------------------- persistence */
  function storage() { try { return root.localStorage || null; } catch (e) { return null; } }
  function save() {
    if (node || store.volatile) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { try { var ls = storage(); if (ls) ls.setItem(KEY, JSON.stringify(st)); } catch (e) { /* storage is optional */ } }, 120);
  }
  function load() {
    try {
      var ls = storage(), raw = ls && ls.getItem(KEY); if (!raw) return null;
      var s = JSON.parse(raw);
      if (!s || s.v !== D.VERSION || s.seedDay !== R.dayKey(new Date(realNow())) || !s.artist || !s.sittings) return null;
      return s;
    } catch (e) { return null; }
  }
  function emit(info) { subs.slice().forEach(function (fn) { try { fn(st, info || {}); } catch (e) { if (root.console) root.console.error(e); } }); }

  /* ---------------------------------------------------------------- public store */
  var store = TF.store = {
    PERSONAS: PERSONAS, CLOCKS: CLOCKS, CHECKLIST: CHECKLIST, WALLS: WALLS, actions: A,
    /** Build or restore the state. o: { fresh: true } ignores anything saved; { today: Date } is for tests. */
    init: function (o) {
      o = o || {}; jobs = []; lastMinute = null;
      st = (!o.fresh && load()) || null;
      if (!st) { st = D.build(o.today || new Date(realNow())); st.clock.offset = R.at(R.fromKey(st.seedDay), 520) - realNow(); }
      automations();
      if (!node && !store._timer) store._timer = setInterval(heartbeat, 500);
      return st;
    },
    get: function () { return st; },
    subscribe: function (fn) { subs.push(fn); return function () { subs = subs.filter(function (x) { return x !== fn; }); }; },
    /** Every change goes through here. */
    act: function (name, payload) {
      var fn = A[name]; if (!fn) return fail('Unknown action: ' + name);
      var snap = null, seq = ++actSeq;
      if (UNDO[name]) { snap = {}; BUSINESS.forEach(function (k) { snap[k] = clone(st[k]); }); snap.seq = st.seq; }
      var res = fn(payload || {}) || { ok: true };
      if (res.ok === false) return res;
      if (snap) {
        var used = false;
        res.undo = function () {
          if (used) return { ok: false, error: 'Already undone' }; used = true;
          BUSINESS.forEach(function (k) { st[k] = snap[k]; });
          jobs = jobs.filter(function (j) { return j.seq < seq; });
          save(); emit({ action: 'undo', of: name });
          return { ok: true };
        };
      }
      if (!res.unchanged) { save(); emit({ action: name, payload: payload, result: res }); }
      return res;
    },
    reset: function () { return store.act('demo.reset'); },
    /** Run every scheduled reply, "seen" and auto-pay now (tests and ?shot). */
    flush: function () { var c = runJobs(true); if (c) { save(); emit({ action: 'tick' }); } return c; },
    heartbeat: heartbeat
  };

  /* ---------------------------------------------------------------- selectors */
  var sel = TF.sel = {};
  sel.client = C; sel.plan = P; sel.sitting = S; sel.service = SV; sel.thread = function (clientId) { return T(clientId); };
  sel.threadById = function (id) { return find(st.threads, id); };
  sel.request = function (id) { return find(st.requests, id); };
  sel.payment = function (id) { return find(st.payments, id); };
  sel.offer = function (id) { return find(st.offers, id); };
  sel.move = function (id) { return find(st.moves, id); };
  sel.product = function (id) { return find(st.supplies.products, id); };
  sel.me = me; sel.role = role; sel.persona = function () { return PERSONAS[st.persona]; };
  sel.isPersonaClient = isPersonaClient;
  sel.ctx = ctx; sel.holds = holds; sel.remaining = remaining;
  sel.today = function () { return R.startOfDay(now()); };

  /** Sittings that hold time on a day (pending, confirmed, completed), in time order. */
  sel.sittingsOn = function (date, includeGone) {
    var a = +R.startOfDay(date), b = a + DAY;
    return st.sittings.filter(function (s) { return s.start >= a && s.start < b && (includeGone || holds(s)); }).sort(function (x, y) { return x.start - y.start; });
  };
  sel.sittingsBetween = function (from, to) {
    return st.sittings.filter(function (s) { return s.start >= from && s.start < to && holds(s); }).sort(function (x, y) { return x.start - y.start; });
  };
  sel.sittingsOf = function (clientId) { return st.sittings.filter(function (s) { return s.clientId === clientId; }).sort(function (x, y) { return x.start - y.start; }); };
  sel.planSittings = function (planId) { var p = P(planId); return p ? p.sittings.map(S) : []; };
  sel.nextSitting = function (clientId) {
    var t = now(), best = null;
    st.sittings.forEach(function (s) { if (s.clientId === clientId && s.status === 'confirmed' && s.start + s.minutes * MIN > t && (!best || s.start < best.start)) best = s; });
    return best;
  };
  /** Money of one sitting. payTotalCents is what the client pays for the rest, booking fee included. */
  sel.sittingMoney = function (s) {
    if (typeof s === 'string') s = S(s);
    var rem = remaining(s), fee = R.clientFee(rem), pay = R.payment(rem, st.artist.plan);
    return { priceCents: s.priceCents, depositCents: s.depositCents, paidCents: s.paidCents, remainingCents: rem, feeCents: fee, payTotalCents: rem + fee,
      artistFeeCents: pay.artistFeeCents, netCents: pay.netCents, paymentStatus: s.paymentStatus, paidProgress: s.priceCents ? Math.min(1, s.paidCents / s.priceCents) : 1 };
  };
  /** Money of a plan: what the client pays today (deposit bundle + fee) and on each day. */
  sel.planMoney = function (planId) {
    var p = typeof planId === 'string' ? P(planId) : planId; if (!p) return null;
    var list = p.sittings.map(S), n = list.length, pay = R.payment(p.depositCents, st.artist.plan), bal = p.priceCents - (n ? Math.round(p.depositCents / n) : 0);
    return { planId: p.id, sittings: n, priceCents: p.priceCents, totalCents: p.priceCents * n, pct: p.depositPct, depositCents: p.depositCents, feeCents: pay.clientFeeCents,
      payTodayCents: pay.clientTotalCents, artistFeeCents: pay.artistFeeCents, receiveCents: pay.netCents, balanceCents: bal, balancePayment: R.payment(bal, st.artist.plan),
      depositPayment: pay, paid: p.status === 'accepted' };
  };
  /** Live money for the Quote sheet before anything is saved. o: { serviceId, sittings, priceCents, depositPct } */
  sel.quotePreview = function (o) {
    var sv = SV(o.serviceId) || st.artist.services[0];
    var q = R.quoteMoney({ priceCents: o.priceCents || sv.priceCents, sittings: o.sittings || (o.starts ? o.starts.length : sv.sittings), plan: st.artist.plan, depositPct: o.depositPct == null ? st.artist.depositPct : o.depositPct });
    q.payTodayCents = q.depositPayment.clientTotalCents; q.feeCents = q.depositPayment.clientFeeCents; q.receiveCents = q.depositPayment.netCents;
    q.locked = R.depositLocked(st.artist.plan); q.service = sv;
    return q;
  };
  /** The chase timeline of a quote: sent, reminder at 24 h, lapses at 48 h. */
  sel.chase = function (planId) {
    var p = P(planId), t = now(); if (!p) return [];
    var nudgeAt = p.sentAt + R.QUOTE.nudgeHours * HOUR, paid = p.status === 'accepted';
    var out = [{ id: 'sent', label: 'Sent', at: p.sentAt, done: true }];
    if (st.artist.reminders.quoteNudge || p.nudgedAt) out.push({ id: 'nudge', label: p.nudgedAt ? 'Reminder sent' : 'Reminder', at: p.nudgedAt || nudgeAt, done: !!p.nudgedAt, skipped: paid && !p.nudgedAt });
    if (paid) out.push({ id: 'paid', label: 'Deposit paid', at: p.acceptedAt, done: true });
    else out.push({ id: 'lapse', label: p.status === 'lapsed' ? 'Lapsed' : p.status === 'pending' ? 'Lapses' : (p.status === 'declined' ? 'Declined' : 'Withdrawn'), at: p.lapsesAt, done: p.status !== 'pending' });
    out.status = p.status; out.dueText = p.status === 'pending' ? (!p.nudgedAt && out[1] && out[1].id === 'nudge' ? 'Reminder goes out ' + R.fmtDayTime(nudgeAt, t).replace(/^(Today|Tomorrow) /, function (x, d) { return d.toLowerCase() + ' at '; }) : 'Held until ' + R.fmtDateTime(p.lapsesAt)) : '';
    return out;
  };
  /** Sent / Seen / Paid for a finished sitting. */
  sel.tracker = function (sittingId) {
    var s = S(sittingId), r = s && s.request;
    if (!s) return null;
    var paid = remaining(s) === 0;
    return { amountCents: r ? r.amountCents : 0, sentAt: r ? r.sentAt : null, seenAt: r ? r.seenAt : null, paidAt: paid ? ((r && r.paidAt) || s.finishedAt) : null,
      step: paid ? 3 : r && r.seenAt ? 2 : r ? 1 : 0, cash: s.cash };
  };
  sel.cancelPreview = cancelPreview;

  /* ----- home */
  function todays() { return sel.sittingsOn(now()).filter(function (s) { return s.status !== 'pending'; }); }
  /** Who is in the chair right now (arrived, not finished), or null. */
  sel.inChair = function () { return todays().filter(function (s) { return s.status === 'confirmed' && s.arrivedAt; })[0] || null; };
  sel.collectToday = function () { return todays().reduce(function (n, s) { return n + remaining(s); }, 0); };
  /** The big figure on Home. kind: 'chair' | 'due' | 'soon' | 'later' | 'free'. */
  sel.whoNext = function () {
    var t = now(), chair = sel.inChair(), collect = sel.collectToday();
    var cap = collect ? R.moneyShort(collect) + ' to collect today' : 'Nothing left to collect today';
    if (chair) {
      var left = Math.round((chair.start + chair.minutes * MIN - t) / MIN), c = C(chair.clientId);
      return { kind: 'chair', sitting: chair, client: c, figure: left > 0 ? R.fmtDuration(left) + ' left' : 'Time is up',
        caption: c.first + ', sitting ' + chair.index + ' of ' + chair.total + '. ' + (remaining(chair) ? R.moneyShort(remaining(chair)) + ' to collect' : 'Paid in full') };
    }
    var next = todays().filter(function (s) { return s.status === 'confirmed' && !s.arrivedAt; })[0];
    if (next) {
      var cl = C(next.clientId), mins = Math.ceil((next.start - t) / MIN);
      if (mins <= 0) return { kind: 'due', sitting: next, client: cl, figure: cl.first + ' is due', caption: 'Booked for ' + R.fmtTime(next.start) + '. ' + cap };
      if (mins <= 90) return { kind: 'soon', sitting: next, client: cl, figure: R.fmtDuration(mins), caption: 'until ' + cl.first + ', ' + R.fmtRange(next.start, next.minutes) + '. ' + cap };
      return { kind: 'later', sitting: next, client: cl, figure: cl.first + ' at ' + R.fmtTime(next.start).replace(/ (am|pm)$/, ''), caption: next.serviceName + ', ' + R.fmtRange(next.start, next.minutes) + '. ' + cap };
    }
    var later = st.sittings.filter(function (s) { return s.status === 'confirmed' && s.start > t; }).sort(function (a, b) { return a.start - b.start; })[0];
    if (!later) return { kind: 'free', sitting: null, client: null, figure: 'Nothing booked', caption: cap };
    var n = R.dayDiff(later.start, t), lc = C(later.clientId);
    return { kind: 'free', sitting: later, client: lc, figure: 'Free until ' + (n === 0 ? R.fmtTime(later.start) : n === 1 ? 'tomorrow' : n < 7 ? R.DOWL[new Date(later.start).getDay()] : R.fmtDate(later.start)),
      caption: 'Next is ' + lc.first + ', ' + R.fmtDayTime(later.start, t) + '. ' + cap };
  };
  /** Money still to come from confirmed sittings, after the plan fee: this week and the 8 after it. One rule for
      Home, Money and the river. */
  function bookedNet(a, b) {
    var sum = 0;
    st.sittings.forEach(function (s) { if (s.status === 'confirmed' && s.start >= a && s.start < b && remaining(s) > 0) sum += R.payment(remaining(s), st.artist.plan).netCents; });
    return sum;
  }
  sel.bookedAhead = function () { var a = +R.weekStart(now()), b = +R.addDays(a, 63); return { cents: bookedNet(a, b), from: a, to: b }; };
  /** The three ring widgets on Home. */
  sel.rings = function () {
    var t = now(), list = todays(), total = 0, done = 0;
    list.forEach(function (s) {
      if (s.status !== 'confirmed' && s.status !== 'completed') return;
      total += s.minutes;
      if (s.status === 'completed') done += s.minutes;
      else if (s.arrivedAt) done += Math.max(0, Math.min(s.minutes, (t - s.start) / MIN));
    });
    var a = +R.startOfDay(t), booked = 0, bookedMin = 0, workMin = 0;
    st.sittings.forEach(function (s) { if (s.status === 'confirmed' && s.start >= t && s.start < a + 56 * DAY) bookedMin += s.minutes; });
    booked = sel.bookedAhead().cents;
    for (var i = 0; i < 56; i++) workMin += R.workMinutes(R.addDays(a, i), st.artist.hours, st.artist.override);
    var needs = sel.needsYou();
    return {
      chair: { doneMinutes: Math.round(done), totalMinutes: total, progress: total ? done / total : 0, label: total ? (Math.round(done / 6) / 10) + ' of ' + (total / 60) + ' h' : 'No sittings', title: 'Chair today' },
      booked: { cents: booked, minutes: bookedMin, progress: workMin ? Math.min(1, bookedMin / workMin) : 0, label: R.moneyShort(booked), title: 'Booked ahead' },
      needs: { count: needs.length, progress: needs.length ? 1 : 0, label: String(needs.length), title: 'Needs you' }
    };
  };
  /** Only what the app could not settle itself. Each item has one action: { label, act, payload } or { label, open, params }. */
  sel.needsYou = function () {
    var t = now(), out = [];
    st.moves.forEach(function (m) {
      if (m.status !== 'pending') return; var c = C(m.clientId);
      out.push({ id: 'move-' + m.id, kind: 'move', clientId: c.id, sittingId: m.sittingId, tone: 'attention', title: c.first + ' asked to move', detail: R.fmtDateTime(m.from) + ' to ' + R.fmtDateTime(m.to),
        action: { label: 'Agree', act: 'move.answer', payload: { moveId: m.id, agree: true } }, second: { label: 'Decline', act: 'move.answer', payload: { moveId: m.id, agree: false } } });
    });
    st.sittings.forEach(function (s) {
      var c = C(s.clientId);
      if (s.status === 'confirmed' && !s.forms.signedAt && s.start > t - s.minutes * MIN && s.start - t < 48 * HOUR)
        out.push({ id: 'forms-' + s.id, kind: 'forms', clientId: c.id, sittingId: s.id, tone: 'waiting', title: c.first + ' has not signed the forms', detail: s.serviceName + ', ' + R.fmtDayTime(s.start, t),
          action: { label: s.forms.nudgedAt && t - s.forms.nudgedAt < HOUR ? 'Nudged' : 'Nudge', act: 'forms.nudge', payload: { sittingId: s.id }, done: !!(s.forms.nudgedAt && t - s.forms.nudgedAt < HOUR) } });
      /* a yes on the medical form stays here until Jess has opened it or the sitting is finished: arriving does not clear it */
      if (s.status === 'confirmed' && s.forms.flags.length && R.sameDay(s.start, t) && !st.ui['flagSeen:' + s.id])
        out.push({ id: 'flag-' + s.id, kind: 'flag', clientId: c.id, sittingId: s.id, tone: 'attention', title: c.first + ' answered yes on the medical form', detail: s.forms.flags[0],
          action: { label: 'Open', open: 'sitting', params: { id: s.id } } });
      if (s.status === 'completed' && remaining(s) > 0 && s.request && s.resentAt && t - s.resentAt < 90000)
        out.push({ id: 'unpaid-' + s.id, kind: 'unpaid', clientId: c.id, sittingId: s.id, tone: 'waiting', title: c.first + ' still owes ' + R.money(remaining(s)), detail: s.serviceName + ', ' + R.fmtDay(s.start, t) + '. Link sent again',
          action: { label: 'Sent just now', act: 'sitting.resend', payload: { sittingId: s.id }, done: true } });
      else if (s.status === 'completed' && remaining(s) > 0 && s.request && t - s.request.sentAt > 20 * HOUR)
        out.push({ id: 'unpaid-' + s.id, kind: 'unpaid', clientId: c.id, sittingId: s.id, tone: 'attention', title: c.first + ' still owes ' + R.money(remaining(s)), detail: s.serviceName + ', ' + R.fmtDay(s.start, t) + (s.request.seenAt ? '. Link seen' : '. Link not opened'),
          action: { label: 'Send again', act: 'sitting.resend', payload: { sittingId: s.id } } });
      if (s.status === 'confirmed' && !s.arrivedAt && t > s.start + 30 * MIN && t < s.start + DAY)
        out.push({ id: 'late-' + s.id, kind: 'late', clientId: c.id, sittingId: s.id, tone: 'attention', title: c.first + ' has not arrived', detail: 'Booked for ' + R.fmtTime(s.start),
          action: { label: 'Open', open: 'sitting', params: { id: s.id } } });
    });
    return out;
  };
  /** Request postcards for Home: new requests and lapsed quotes, newest first. */
  sel.postcards = function () {
    return st.requests.filter(function (r) { return r.status === 'new' || r.status === 'lapsed'; }).sort(function (a, b) { return b.createdAt - a.createdAt; })
      .map(function (r) { return { request: r, client: C(r.clientId), lapsed: r.status === 'lapsed', photo: r.photos[0] || null, service: R.serviceForSize(r.size, st.artist.services) }; });
  };
  sel.requestsOpen = function () { return sel.postcards(); };

  /* ----- calendar */
  sel.freeBlocks = function (date) { return R.freeBlocks(date, ctx()); };
  /** { freeMinutes, worthCents, show, blocks: [{ startMin, endMin, minutes, start, worthCents }] } */
  sel.fillDay = function (date) {
    var c = ctx(), f = R.fillDay(date, c, st.artist.services);
    f.blocks = R.freeBlocks(date, c).map(function (b) { b.worthCents = R.fillWorth(b.minutes, st.artist.services); return b; });
    f.dayKey = R.dayKey(date);
    return f;
  };
  /** One day for the calendar river. */
  sel.day = function (date) {
    var h = R.hoursFor(date, st.artist.hours, st.artist.override), list = sel.sittingsOn(date), booked = 0, cents = 0;
    list.forEach(function (s) { booked += s.minutes; if (s.status !== 'pending') cents += s.priceCents; });
    var work = R.workMinutes(date, st.artist.hours, st.artist.override), raw = st.artist.hours[new Date(date).getDay()];
    return { date: R.startOfDay(date), dayKey: R.dayKey(date), open: !!h, hours: h, type: h ? 'tattoo' : (raw.on ? raw.type : 'off'), sittings: list, bookedMinutes: booked, workMinutes: work,
      progress: work ? Math.min(1, booked / work) : 0, cents: cents, fill: h ? sel.fillDay(date) : null, isToday: R.sameDay(date, now()),
      offers: st.offers.filter(function (o) { return o.status === 'open' && R.sameDay(o.start, date); }) };
  };
  /** Free slots from now. o as in rules.freeSlots, plus { excludeId } when moving a sitting. */
  sel.freeSlots = function (o) { return R.freeSlots(o, ctx(o.excludeId ? { excludeId: o.excludeId } : null)); };
  sel.daySlots = function (date, minutes, step, excludeId) {
    var c = ctx(excludeId ? { excludeId: excludeId } : null); c.now = Math.max(c.now + 60 * MIN, 0);
    return R.daySlots(date, minutes, c, step || 30).map(function (m) { return R.at(date, m); });
  };
  /** The next opening for a service (default: the first service). */
  sel.nextOpening = function (serviceId) {
    var sv = SV(serviceId) || st.artist.services[0], f = R.freeSlots({ minutes: sv.minutes, limit: 1 }, ctx());
    return f[0] || null;
  };
  sel.autoRhythm = function (first, count, minutes, excludeId) { return R.autoRhythm(first, count, minutes, ctx(excludeId ? { excludeId: excludeId } : null)); };
  sel.outOfHours = function (start, minutes) { return R.outOfHours(start, minutes, st.artist.hours, st.artist.override); };
  sel.waitlist = function () {
    return st.waitlist.map(function (w) {
      var sv = SV(w.serviceId) || st.artist.services[0], pct = R.depositPct(st.artist.plan, st.artist.depositPct), dep = R.deposit(sv.priceCents, pct);
      return { entry: w, client: C(w.clientId), service: sv, priceCents: sv.priceCents, depositCents: dep, payTodayCents: dep + R.clientFee(dep), minutes: sv.minutes };
    });
  };
  sel.lastMinuteAudience = audience;
  sel.openOffers = function () { return st.offers.filter(function (o) { return o.status === 'open'; }); };
  /** Offers a client can still take, each with what they would pay today. */
  sel.offersFor = function (clientId) {
    return st.offers.filter(function (o) { return o.status === 'open' && o.entries.some(function (e) { return e.clientId === clientId; }); }).map(function (o) {
      var e = o.entries.filter(function (x) { return x.clientId === clientId; })[0];
      return { offer: o, entry: e, service: SV(e.serviceId), payTodayCents: e.depositCents + R.clientFee(e.depositCents), feeCents: R.clientFee(e.depositCents) };
    });
  };
  sel.offerEntry = function (offerId, clientId) {
    var o = find(st.offers, offerId); if (!o) return null;
    var e = o.entries.filter(function (x) { return x.clientId === clientId; })[0]; if (!e) return null;
    return { offer: o, entry: e, service: SV(e.serviceId), payTodayCents: e.depositCents + R.clientFee(e.depositCents), feeCents: R.clientFee(e.depositCents) };
  };

  /* ----- money */
  function live(p) { return !p.refundedAt || p.type === 'refund'; }
  /** One week of money. weekStart: any time inside the week. */
  sel.weekMoney = function (when) {
    var a = +R.weekStart(when == null ? now() : when), b = +R.addDays(a, 7), t = now();
    var pays = st.payments.filter(function (p) { return p.at >= a && p.at < b; }).sort(function (x, y) { return y.at - x.at; });
    var net = 0, gross = 0, fees = 0, lands = {}, booked = 0, pending = 0;
    pays.forEach(function (p) { net += p.netCents; gross += p.baseCents; fees += p.artistFeeCents; if (p.payoutAt && p.payoutAt > t) lands[p.payoutAt] = (lands[p.payoutAt] || 0) + p.netCents; });
    st.sittings.forEach(function (s) {
      if (s.start < a || s.start >= b) return;
      if (s.status === 'confirmed' && remaining(s) > 0) booked += R.payment(remaining(s), st.artist.plan).netCents;
      if (s.status === 'pending' && s.start + s.minutes * MIN >= t) pending += s.priceCents;
    });
    var keys = Object.keys(lands).map(Number).sort(function (x, y) { return x - y; });
    return { start: a, end: b, offset: Math.round((a - +R.weekStart(t)) / (7 * DAY)), netCents: net, grossCents: gross, artistFeeCents: fees, payments: pays, bookedCents: booked, pendingCents: pending,
      landsAt: keys[0] || null, landsCents: keys[0] ? lands[keys[0]] : 0, isCurrent: t >= a && t < b, isFuture: a > t,
      label: (t >= a && t < b) ? 'This week' : 'Week of ' + R.fmtDate(a).slice(4) };
  };
  /** The money river: 17 weeks, 8 back to 8 ahead. earnedCents is net received, bookedCents is net still to come. */
  sel.river = function () {
    var out = [], w0 = R.weekStart(now());
    for (var i = -8; i <= 8; i++) { var w = sel.weekMoney(+R.addDays(w0, i * 7) + HOUR); out.push({ offset: i, start: w.start, earnedCents: w.netCents, bookedCents: w.bookedCents, pendingCents: w.pendingCents, isCurrent: i === 0, label: w.label }); }
    return out;
  };
  sel.toCollect = function () {
    return st.sittings.filter(function (s) { return s.status === 'completed' && remaining(s) > 0; }).sort(function (a, b) { return a.start - b.start; })
      .map(function (s) { return { sitting: s, client: C(s.clientId), remainingCents: remaining(s), tracker: sel.tracker(s.id) }; });
  };
  sel.moneyFacts = function () {
    var t = now(), ready = 0, next = null, nextCents = 0, month = 0, a = +R.startOfDay(t), ahead = 0;
    st.payments.forEach(function (p) {
      if (p.at > t - 30 * DAY && p.type !== 'refund' && !p.refundedAt) month += p.baseCents;
      if (p.payoutAt && p.payoutAt > t) { ready += p.netCents; if (!next || p.payoutAt < next) next = p.payoutAt; }
    });
    st.payments.forEach(function (p) { if (p.payoutAt === next) nextCents += p.netCents; });
    ahead = sel.bookedAhead().cents;
    var collect = sel.toCollect().reduce(function (n, x) { return n + x.remainingCents; }, 0);
    return { readyCents: ready, nextPayoutAt: next, nextPayoutCents: nextCents, collectCents: collect, bookedAheadCents: ahead, monthTakingsCents: month,
      plan: st.artist.plan, planCosts: R.planCosts(month) };
  };
  sel.recentPayments = function (n) {
    return st.payments.slice().sort(function (a, b) { return b.at - a.at; }).slice(0, n || 12).map(function (p) { return { payment: p, client: C(p.clientId) }; });
  };

  /* ----- people */
  sel.clientSummary = function (clientId) {
    var c = C(clientId); if (!c) return null;
    var t = now(), list = sel.sittingsOf(clientId), spend = 0, next = sel.nextSitting(clientId), last = null, pendingPlan = null;
    st.payments.forEach(function (p) { if (p.clientId === clientId && live(p)) spend += p.baseCents; });
    list.forEach(function (s) { if (s.status === 'completed' && (!last || s.start > last.start)) last = s; });
    st.plans.forEach(function (p) { if (p.clientId === clientId && p.status === 'pending') pendingPlan = p; });
    var ref = next || last, project = null;
    if (ref) {
      var plan = P(ref.planId), ps = plan.sittings.map(S), done = ps.filter(function (s) { return s.status === 'completed'; }).length;
      project = { planId: plan.id, name: plan.serviceName, done: done, total: plan.total, progress: plan.total ? done / plan.total : 0, photo: plan.photo,
        unfinished: done < plan.total && !ps.some(function (s) { return s.status === 'confirmed'; }) };
    }
    return { client: c, spendCents: spend, next: next, last: last, project: project, pendingPlan: pendingPlan, sittings: list, thread: T(clientId),
      waitlist: st.waitlist.filter(function (w) { return w.clientId === clientId; })[0] || null,
      request: st.requests.filter(function (r) { return r.clientId === clientId; }).sort(function (a, b) { return b.createdAt - a.createdAt; })[0] || null,
      untilProgress: next ? Math.max(0, Math.min(1, 1 - (next.start - t) / (56 * DAY))) : 0 };
  };
  /** People in four calm rows. Due back is suggested by the app: healed 6+ weeks ago, or a project left unfinished with no date. */
  sel.people = function () {
    var t = now(), a = +R.startOfDay(t), g = { thisWeek: [], thisMonth: [], later: [], dueBack: [], other: [], bookedCount: 0 };
    st.clients.forEach(function (c) {
      var s = sel.clientSummary(c.id);
      if (s.next) {
        var n = R.dayDiff(s.next.start, t);
        if (n < 56) g.bookedCount++;
        (n < 7 ? g.thisWeek : n < 31 ? g.thisMonth : g.later).push(s);
      } else if (s.project && s.project.unfinished) { s.reason = 'Sleeve unfinished, ' + s.project.done + ' of ' + s.project.total + ' done'; if (!/sleeve/i.test(s.project.name)) s.reason = s.project.name + ' unfinished, ' + s.project.done + ' of ' + s.project.total + ' done'; g.dueBack.push(s); }
      else if (s.last && a - s.last.start >= 84 * DAY - DAY) { s.reason = 'Healed ' + Math.floor((R.dayDiff(a, s.last.start) - 42) / 7) + ' weeks ago'; g.dueBack.push(s); }
      else g.other.push(s);
    });
    ['thisWeek', 'thisMonth', 'later'].forEach(function (k) { g[k].sort(function (x, y) { return x.next.start - y.next.start; }); });
    return g;
  };

  /* ----- supplies */
  sel.orderStatus = function (o) {
    var age = now() - o.at, step = age < 2 * MIN ? 0 : age < DAY ? 1 : age < 3 * DAY ? 2 : 3;
    return { step: step, label: ['Ordered', 'Paid', 'With supplier', 'Delivered'][step], steps: ['Ordered', 'Paid', 'With supplier', 'Delivered'] };
  };
  sel.supplies = function () {
    var lines = supplyLines(), totals = R.supplyTotals(lines), cats = [], by = {};
    st.supplies.products.forEach(function (p) { if (!by[p.category]) { by[p.category] = { name: p.category, products: [] }; cats.push(by[p.category]); } by[p.category].products.push(p); });
    var re = R.reorderDue({ lastOrderAt: st.supplies.lastOrderAt, coverHours: st.supplies.coverHours, sittings: st.sittings.filter(function (s) { return s.status === 'confirmed' || s.status === 'completed'; }), now: now() });
    return { supplier: st.supplies.supplier, lines: lines, totals: totals, categories: cats, reorder: re,
      orders: st.supplies.orders.map(function (o) { return { order: o, status: sel.orderStatus(o) }; }),
      figure: re.days <= 0 ? 'Reorder due today' : 'Reorder due in ' + R.plural(re.days, 'day'), caption: Math.round(re.bookedHours14) + ' chair hours booked in the next 2 weeks' };
  };

  /* ----- messages */
  sel.threads = function (side) {
    side = side || role(); var t = now();
    return st.threads.filter(function (th) { return th.messages.length; }).map(function (th) {
      var last = th.messages[th.messages.length - 1];
      return { thread: th, client: C(th.clientId), last: last, lastText: sel.messageText(last), unread: side === 'artist' ? th.unreadArtist : th.unreadClient, next: sel.nextSitting(th.clientId) };
    }).sort(function (a, b) { return b.last.at - a.last.at; });
  };
  /** A one-line summary of any message, for list rows. */
  sel.messageText = function (m) {
    if (!m) return '';
    if (m.kind === 'text' || m.kind === 'pill') return m.text;
    if (m.kind === 'request') return 'Sent a request';
    if (m.kind === 'proposal') { var p = P(m.planId); return p ? 'Quote, ' + p.serviceName + ', ' + R.moneyShort(p.priceCents * p.sittings.length) : 'Quote'; }
    if (m.kind === 'payreq') { var s = S(m.sittingId); return s ? 'Balance request, ' + R.money(s.request ? s.request.amountCents : remaining(s)) : 'Balance request'; }
    if (m.kind === 'move') { var mv = find(st.moves, m.moveId); return mv ? 'Asked to move to ' + R.fmtDateTime(mv.to) : 'Asked to move'; }
    if (m.kind === 'offer') { var o = find(st.offers, m.offerId); return o ? (o.kind === 'waitlist' ? 'An earlier time opened, ' : 'Last-minute offer, ') + R.fmtDateTime(o.start) : 'Offer'; }
    return m.text || '';
  };
  sel.unreadCount = function (side) {
    side = side || role();
    if (side === 'client') { var c = me(); return c ? T(c.id).unreadClient : 0; }
    return st.threads.reduce(function (n, t) { return n + t.unreadArtist; }, 0);
  };

  /* ----- the client side */
  /** Everything My booking needs for one client. stage: none | sent | quote | lapsed | booked | today | owing | healing | done */
  sel.clientStage = function (clientId) {
    var c = clientId ? C(clientId) : me(), t = now();
    if (!c) return { stage: 'none', client: null, figure: '', caption: '', timeline: 0, action: null, rings: { paid: 0, forms: 0, healing: 0 } };
    var sum = sel.clientSummary(c.id), plan = sum.pendingPlan, next = sum.next, last = sum.last, req = sum.request;
    /* a date that is already held comes before a quote still open beside it */
    var otherQuote = null; if (plan && next) { otherQuote = plan; plan = null; }
    var owing = st.sittings.filter(function (s) { return s.clientId === c.id && s.status === 'completed' && remaining(s) > 0; })[0] || null;
    var active = next ? P(next.planId) : (owing ? P(owing.planId) : (last ? P(last.planId) : null));
    var out = { client: c, plan: plan || active, sitting: next || owing || last, request: req, offers: sel.offersFor(c.id), pendingMove: st.moves.filter(function (m) { return m.clientId === c.id && m.status === 'pending'; })[0] || null };
    var ps = active ? active.sittings.map(S).filter(function (s) { return s.status !== 'cancelled'; }) : [], paid = 0, total = 0;
    ps.forEach(function (s) { paid += s.paidCents; total += s.priceCents; });
    var healing = last ? R.aftercare(last.finishedAt || last.start, t) : null;
    out.rings = { paid: total ? paid / total : 0, paidCents: paid, totalCents: total, forms: next ? (next.forms.signedAt ? 1 : 0) : (last ? 1 : 0), healing: healing && !healing.done ? healing.progress : (healing ? 1 : 0), aftercare: healing };
    if (owing) {
      var om = sel.sittingMoney(owing);
      out.stage = 'owing'; out.sitting = owing; out.figure = R.money(om.payTotalCents); out.caption = 'Balance for today, booking fee included'; out.timeline = 3;
      out.action = { kind: 'payBalance', label: 'Pay balance', sittingId: owing.id };
    } else if (plan) {
      var pm = sel.planMoney(plan);
      out.stage = 'quote'; out.sitting = S(plan.sittings[0]); out.figure = R.money(pm.payTodayCents); out.caption = 'to hold your date, ' + R.fmtDateTime(S(plan.sittings[0]).start); out.timeline = 2;
      out.action = { kind: 'payDeposit', label: 'Pay deposit', planId: plan.id };
    } else if (next) {
      var n = R.dayDiff(next.start, t), nm = sel.sittingMoney(next);
      out.timeline = 3;
      if (n === 0) { out.stage = 'today'; out.figure = 'Today ' + R.fmtTime(next.start); out.caption = next.arrivedAt ? 'You are in the chair. ' + (nm.remainingCents ? R.money(nm.payTotalCents) + ' to pay today' : 'All paid') : 'Sitting ' + next.index + ' of ' + next.total + ' at ' + st.artist.business; }
      else { out.stage = 'booked'; out.figure = n === 1 ? 'Tomorrow' : n + ' days'; out.caption = 'until ' + R.fmtDateTime(next.start) + ', sitting ' + next.index + ' of ' + next.total; }
      out.action = !next.forms.signedAt ? { kind: 'signForms', label: 'Sign forms', sittingId: next.id }
        : (n === 0 && nm.remainingCents ? { kind: 'payBalance', label: 'Pay balance', sittingId: next.id } : (healing && !healing.done ? { kind: 'aftercare', label: "Today's aftercare", sittingId: last.id } : null));
    } else if (last && healing && !healing.done) {
      out.stage = 'healing'; out.figure = 'Day ' + healing.day; out.caption = healing.phase.label + '. ' + healing.phase.tips[0]; out.timeline = 3;
      out.action = { kind: 'aftercare', label: "Today's aftercare", sittingId: last.id };
    } else if (last) { out.stage = 'done'; out.figure = 'Paid'; out.caption = 'All healed. Thank you for sitting with ' + st.artist.first; out.timeline = 3; out.action = null; }
    else if (req && req.status === 'lapsed') { out.stage = 'lapsed'; out.figure = 'Lapsed'; out.caption = 'The quote was held for 48 hours. Message Jess for new dates'; out.timeline = 1; out.action = null; }
    else if (req) { out.stage = 'sent'; out.figure = 'Sent'; out.caption = st.artist.first + ' usually replies within a day'; out.timeline = req.status === 'declined' ? 0 : 1; out.action = null; }
    else { out.stage = 'none'; out.figure = ''; out.caption = ''; out.timeline = 0; out.action = null; }
    if (out.stage === 'today' && remaining(next) === 0 && next.forms.signedAt) { out.paidUp = true; }
    if (otherQuote) out.otherQuote = otherQuote;
    return out;
  };
  /** Whether a client can sign "Nothing changed" for a sitting. */
  sel.formsStatus = function (sittingId) {
    var s = S(sittingId); if (!s) return null;
    var last = lastSignedForms(s.clientId, s.id);
    return { signed: !!s.forms.signedAt, signedAt: s.forms.signedAt, flags: s.forms.flags, canNothingChanged: !!last && !s.forms.signedAt, lastSignedAt: last ? last.forms.signedAt : null };
  };
  /** Can this client ask to move this sitting, and if not, why. */
  sel.moveAsk = function (sittingId) {
    var s = S(sittingId); if (!s) return null;
    var ok = s.status === 'confirmed' && R.canAskToMove(s.start, now(), st.artist.noticeHours);
    return { ok: ok, why: ok ? '' : 'Your sitting is less than ' + st.artist.noticeHours + ' hours away, so it can no longer be moved here. Message ' + st.artist.first + ' instead.',
      slots: ok ? R.freeSlots({ minutes: s.minutes, limit: 7, perDay: 1 }, ctx({ excludeId: s.id })).filter(function (x) { return x.start !== s.start; }).slice(0, 6) : [] };
  };
  /** The public artist page facts. */
  sel.artistPage = function () {
    var priced = st.artist.services.filter(function (s) { return s.priceCents > 0 && s.minutes >= 120; }), from = priced.reduce(function (m, s) { return Math.min(m, s.priceCents); }, Infinity);
    var open = sel.nextOpening(), pct = R.depositPct(st.artist.plan, st.artist.depositPct);
    return { artist: st.artist, fromCents: isFinite(from) ? from : 0, depositPct: pct, nextOpening: open, bookNow: st.artist.services.filter(function (s) { return s.bookNow; }),
      facts: ['From ' + R.moneyShort(isFinite(from) ? from : 0), pct + '% deposit holds your date', open ? 'Next opening ' + R.fmtDate(open.start) : 'Fully booked for now', 'Booking fee 3.4% (min A$5), shown before you pay'] };
  };

  /* ----- demo */
  sel.checklist = function () {
    return CHECKLIST.map(function (f) {
      var steps = f.steps.map(function (s) { return { id: s[0], label: s[1], done: !!st.checklist[s[0]] }; });
      return { id: f.id, title: f.title, steps: steps, done: steps.every(function (s) { return s.done; }), count: steps.filter(function (s) { return s.done; }).length };
    });
  };
  sel.clock = function () { return { chip: st.clock.chip, now: now(), chips: CLOCKS }; };

  if (node) module.exports = TF;
})(typeof window !== 'undefined' ? window : globalThis);
