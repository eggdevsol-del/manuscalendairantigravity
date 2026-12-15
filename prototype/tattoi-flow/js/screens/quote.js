/* Tattoi Flow: Quote sheet.
   Opens already priced and dated; the artist only confirms. The draft lives in ctx.local, nothing is saved
   until the slide bar sends it through TF.store.act('quote.send').
   Open with TF.sheets.open('quote', { requestId } or { clientId }, plus optional { day, start, serviceId }).
   With neither a request nor a client (a calendar free slot) the sheet first asks who it is for. */
(function () {
  'use strict';
  var TF = window.TF, ui = TF.ui, h = ui.h, R = TF.rules, sel = TF.sel;
  var MIN = 60000, DAY = 86400000, STRIP_DAYS = 56;
  var DOW_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function range(start, minutes) { return R.fmtTime(start) + ' to ' + R.fmtTime(start + minutes * MIN); }
  function many(n, one, more) { return n + ' ' + (n === 1 ? one : more); }

  /* ---------------------------------------------------------------- time helpers
     Every check runs against the diary with one change: when this request already has a quote waiting, the
     dates that quote is holding count as free, because sending the new one takes the old one back. */
  function heldIds(L) {
    var r = L.requestId ? sel.request(L.requestId) : null, old = r && r.planId ? sel.plan(r.planId) : null;
    return old && old.status === 'pending' ? old.sittings.slice() : [];
  }
  function qctx(L) {
    var c = sel.ctx(), skip = heldIds(L);
    if (skip.length) c.busy = c.busy.filter(function (b) { return skip.indexOf(b.id) < 0; });
    return c;
  }
  function overlap(busy, start, minutes) {
    var end = start + minutes * MIN;
    for (var i = 0; i < busy.length; i++) if (start < busy[i].start + busy[i].minutes * MIN && end > busy[i].start) return busy[i];
    return null;
  }
  function clashAt(L, start, minutes) { return overlap(qctx(L).busy, start, minutes); }
  function fits(L, start, minutes) { return R.slotFits(start, R.minutesOf(start), minutes, qctx(L)); }
  function usable(L, start, minutes) { return start > TF.now() && !clashAt(L, start, minutes); }
  /** Free start times (ms) on one day, at least an hour from now. */
  function daySlots(L, date, minutes) {
    var c = qctx(L); c.now = c.now + 60 * MIN;
    return R.daySlots(date, minutes, c, 30).map(function (m) { return +R.at(date, m); });
  }
  function clashWords(b) {
    var s = sel.sitting(b.id), c = s ? sel.client(s.clientId) : null;
    return 'Taken: ' + (c ? c.first : 'an open offer') + ', ' + range(b.start, b.minutes);
  }
  /** "Thu 14 Nov", with the year once a plan runs far enough ahead for the date to be mistaken for this year's. */
  function needsYear(starts) { var lim = +R.addDays(TF.now(), 335); return starts.some(function (s) { return s > lim; }); }
  function fmtDateY(s, withYear) {
    var d = new Date(s);
    return R.fmtDate(s) + (withYear && d.getFullYear() !== new Date(TF.now()).getFullYear() ? ' ' + d.getFullYear() : '');
  }
  /** The out-of-hours reason with its date in front: "Wed 30 Dec ends 1 h 30 m after you close at 6:00 pm". */
  function whyLine(start, why) {
    var day = R.fmtDate(start);
    if (/^(Ends|Starts)/.test(why)) return day + ' ' + why.charAt(0).toLowerCase() + why.slice(1);
    if (/^You /.test(why)) return day + ', y' + why.slice(1);
    return day + why.replace(/^\S+/, '');
  }

  /* ---------------------------------------------------------------- the draft */
  function setService(L, id) {
    var sv = sel.service(id), a = TF.store.get().artist;
    L.serviceId = sv.id; L.count = sv.sittings; L.price = sv.priceCents; L.pct = a.depositPct; L.rhythm = 'auto'; L.rhythmOpen = false;
  }
  function lastService(clientId) {
    var list = clientId ? sel.sittingsOf(clientId).slice().sort(function (a, b) { return b.start - a.start; }) : [];
    return list.length && sel.service(list[0].serviceId) ? list[0].serviceId : null;
  }
  function init(L, p) {
    var st = TF.store.get(), req = p.requestId ? sel.request(p.requestId) : null, cid = req ? req.clientId : (p.clientId || null);
    if (cid && !sel.client(cid)) cid = null;
    if (!req && cid) {
      var mine = st.requests.filter(function (r) { return r.clientId === cid; }).sort(function (a, b) { return b.createdAt - a.createdAt; });
      req = mine.filter(function (r) { return r.status === 'new' || r.status === 'lapsed'; })[0]
        /* or the request whose quote is still waiting, so a second quote replaces the first instead of sitting beside it */
        || mine.filter(function (r) { var pl = r.status === 'quoted' && r.planId ? sel.plan(r.planId) : null; return pl && pl.status === 'pending'; })[0] || null;
    }
    L.ready = true; L.requestId = req ? req.id : null; L.clientId = cid;
    L.day = p.day || (p.start ? R.dayKey(+p.start) : null);
    var old = req && req.planId ? sel.plan(req.planId) : null;
    var given = p.serviceId && sel.service(p.serviceId) ? p.serviceId : null;
    setService(L, given || (old && sel.service(old.serviceId) ? old.serviceId : null) || (req ? R.serviceForSize(req.size, st.artist.services).id : null) || lastService(cid) || st.artist.services[0].id);
    if (old && !given) { L.price = old.priceCents; L.count = clamp(old.sittings.length || 1, 1, 52); L.pct = old.depositPct; }
    var minutes = sel.service(L.serviceId).minutes;
    L.first = null; L.manual = false; L.oldDate = null; L.oldStart = null; L.otherOpen = false; L.otherDay = null; L.manualOpen = false; L.manualMin = null;
    var was = old ? old.sittings.map(function (id) { return sel.sitting(id); }).filter(Boolean).sort(function (a, b) { return a.start - b.start; })[0] : null;
    if (was) L.oldStart = was.start;
    if (p.start && usable(L, +p.start, minutes)) {
      if (fits(L, +p.start, minutes)) L.first = +p.start;
      else if (sel.outOfHours(+p.start, minutes)) { L.first = +p.start; L.manual = true; }
    } else if (was && !p.day && (req.status === 'lapsed' || old.status === 'pending')) {
      /* a re-quote starts from the date already offered: still held by the waiting quote, or free again after a lapse */
      if (fits(L, was.start, minutes)) { L.first = was.start; L.oldDate = 'free'; }
      else if (was.start > TF.now() && old.status === 'pending' && sel.outOfHours(was.start, minutes) && !clashAt(L, was.start, minutes)) { L.first = was.start; L.manual = true; L.oldDate = 'free'; }
      else L.oldDate = 'gone';
    }
  }
  /** The three suggested starts (the asked-for day first when there is one). */
  function suggestions(L, minutes) {
    var out = [], note = null, now = TF.now();
    if (L.day) {
      var d = R.fromKey(L.day), last = -1e15;
      daySlots(L, d, minutes).forEach(function (s) {
        if (s > now && out.length < 3 && s - last >= Math.min(minutes, 120) * MIN) { out.push(s); last = s; }
      });
      if (!out.length) note = 'Nothing of ' + R.fmtDuration(minutes) + ' fits on ' + R.fmtDate(d) + '. These are the next free times';
    }
    if (out.length < 3) {
      R.freeSlots({ minutes: minutes, limit: 6, perDay: 1 }, qctx(L)).forEach(function (f) {
        if (out.length < 3 && out.indexOf(+f.start) < 0 && !out.some(function (s) { return R.sameDay(s, f.start); })) out.push(+f.start);
      });
      out.sort(function (a, b) { return a - b; });
    }
    return { list: out, note: note };
  }
  /** The dates of every sitting.
      Best fit tries weekly on the same weekday and start time for the whole plan, then every two weeks, then every
      four. Only when none of those is clear are single dates moved, and a moved date stays on the same weekday, at
      least a week after the sitting before it. A date that cannot be placed at all is reported in `stuck`.
      Returns { starts, rhythm, adjusted: [indexes moved], stuck: [indexes still taken], sameTime }. */
  function planStarts(L, minutes) {
    if (!L.first) return { starts: [], rhythm: null, adjusted: [], shifted: [], stuck: [], sameTime: true };
    if (L.count === 1) return { starts: [L.first], rhythm: null, adjusted: [], shifted: [], stuck: [], sameTime: true };
    var base = qctx(L), firstMin = R.minutesOf(L.first);
    function okAt(start, taken) {
      if (start <= base.now) return false;
      var busy = base.busy.concat(taken);
      if (L.manual) return !overlap(busy, start, minutes);          /* an out-of-hours plan only has to stay clear of other bookings */
      return R.slotFits(start, R.minutesOf(start), minutes, { hours: base.hours, override: base.override, now: base.now, busy: busy });
    }
    function hold(start, i) { return { id: '_q' + i, start: start, minutes: minutes }; }
    function clear(starts) {
      for (var i = 1, taken = [hold(starts[0], 0)]; i < starts.length; i++) { if (!okAt(starts[i], taken)) return false; taken.push(hold(starts[i], i)); }
      return true;
    }
    var kinds = L.rhythm === 'auto' ? ['weekly', 'fortnightly', 'monthly'] : [L.rhythm];
    for (var k = 0; k < kinds.length; k++) {
      var tryStarts = R.rhythmStarts(L.first, L.count, kinds[k]).map(Number);
      if (clear(tryStarts)) return { starts: tryStarts, rhythm: kinds[k], adjusted: [], shifted: [], stuck: [], sameTime: true };
    }
    /* no rhythm is clear all the way: keep the first choice and step sitting by sitting, each one a gap after the
       one before; a taken date tries another time that day, then the same weekday a week later */
    var gap = R.RHYTHMS[kinds[0]] || 7, starts = [L.first], took = [hold(L.first, 0)], adjusted = [], shifted = [], stuck = [], sameTime = true;
    for (var i = 1; i < L.count; i++) {
      var day = R.addDays(R.startOfDay(starts[i - 1]), gap), want = +R.at(day, firstMin), found = null;
      for (var w = 0; w < 26 && found == null; w++, day = R.addDays(day, 7)) {
        var same = +R.at(day, firstMin);
        if (okAt(same, took)) found = same;
        else if (!L.manual) {
          var best = null;
          R.daySlots(day, minutes, { hours: base.hours, override: base.override, now: base.now, busy: base.busy.concat(took) }, 30).forEach(function (m) {
            if (best == null || Math.abs(m - firstMin) < Math.abs(best - firstMin)) best = m;
          });
          if (best != null) found = +R.at(day, best);
        }
      }
      if (found == null) { found = want; stuck.push(i); }
      else if (found !== want) { adjusted.push(i); if (!R.sameDay(found, want)) shifted.push(i); }
      if (R.minutesOf(found) !== firstMin) sameTime = false;
      starts.push(found); took.push(hold(found, i));
    }
    return { starts: starts, rhythm: kinds[0], adjusted: adjusted, shifted: shifted, stuck: stuck, sameTime: sameTime };
  }
  /** Everything the sheet draws, worked out from the draft and the live state. */
  function draft(L) {
    var st = TF.store.get(), sv = sel.service(L.serviceId) || st.artist.services[0];
    if (sv.id !== L.serviceId) setService(L, sv.id);
    var minutes = sv.minutes, req = L.requestId ? sel.request(L.requestId) : null, client = L.clientId ? sel.client(L.clientId) : null;
    var sugg = suggestions(L, minutes);
    if (!L.first || (L.manual ? !usable(L, L.first, minutes) : !fits(L, L.first, minutes))) { L.first = sugg.list[0] || null; L.manual = false; }
    L.pct = R.depositPct(st.artist.plan, L.pct);
    var plan = planStarts(L, minutes), outs = [];
    plan.starts.forEach(function (s) { var w = sel.outOfHours(s, minutes); if (w) outs.push({ start: s, why: w }); });
    var why = outs.length ? whyLine(outs[0].start, outs[0].why) + (outs.length > 1 ? '. The same goes for ' + (outs.length === plan.starts.length ? 'every sitting' : many(outs.length - 1, 'more sitting', 'more sittings')) : '') : null;
    var old = req && req.planId ? sel.plan(req.planId) : null;
    return { L: L, st: st, sv: sv, minutes: minutes, req: req, client: client, sugg: sugg, plan: plan, why: why, old: old,
      lapsed: !!req && req.status === 'lapsed', replaces: !!old && old.status === 'pending',
      q: sel.quotePreview({ serviceId: sv.id, sittings: L.count, priceCents: L.price, depositPct: L.pct }) };
  }

  /* ---------------------------------------------------------------- the proposal, as the client will see it
     Drawn by TF.parts.proposalPreview (js/core/parts.js), the same part the thread uses. */

  function preview(d, live) {
    var L = d.L;
    return TF.parts.proposalPreview({ name: d.client ? d.client.first : 'Your client', serviceName: d.sv.name, minutes: d.minutes, starts: d.plan.starts, sittings: L.count,
      money: d.q, depositPct: L.pct, side: 'artist', live: !!live, key: 'quote', stuck: d.plan.stuck });
  }
  function receive(d) {
    var q = d.q, plan = d.st.artist.plan, fee = q.depositPayment.artistFeeCents;
    return [h('div.quote-receive-line', null, 'You receive ', h('b.tf-num', null, R.money(q.receiveCents)), ' of the deposit'),
      h('div.tf-cap', null, fee > 0 ? R.money(fee) + ' Tattoi fee, 2% on Free. ' + R.money(q.balanceCents) + ' still to come ' + (L1(d) ? 'on the day' : 'on each day')
        : 'No Tattoi fee on ' + (plan === 'studio' ? 'Studio' : 'Pro') + '. ' + R.money(q.balanceCents) + ' still to come ' + (L1(d) ? 'on the day' : 'on each day'))];
  }
  function L1(d) { return d.L.count === 1; }

  /* ---------------------------------------------------------------- top: the request, or who it is for */
  function focusSoon(el, selector) {
    requestAnimationFrame(function () { var n = el.isConnected ? el.querySelector(selector) : null; if (n) { try { n.focus({ preventScroll: true }); } catch (err) { n.focus(); } } });
  }
  function requestBlock(d, ctx, el) {
    var L = d.L, c = d.client, r = d.req, now = TF.now(), kids = [];
    var photos = r ? r.photos : c.photos.slice(0, 4);
    if (photos.length) {
      kids.push(h('div.tf-hscroll.quote-photos' + (photos.length === 1 ? '.is-one' : ''), { 'data-keep-scroll': 'q-photos', role: 'group', 'aria-label': r ? 'Photos sent with the request' : 'Photos of ' + c.first },
        photos.map(function (id) { return ui.photo(id, { ratio: photos.length === 1 ? '16 / 9' : '4 / 5', radius: 18 }); })));
    }
    var sub = r ? 'Asked ' + R.fmtAgo(r.createdAt, now) : 'No request to answer. This goes straight to ' + c.first;
    kids.push(h('div.quote-who', null, ui.avatar(c, { size: 44 }), h('div.tf-grow', null, h('div.quote-who-name', null, c.name), h('div.tf-cap', null, sub)),
      L.free ? h('button.quote-link.quote-change', { 'data-key': 'q-change', 'aria-label': 'Change who this is for', onclick: function () {
        L.clientId = null; L.requestId = null; L.ideaOpen = false; ctx.rerender(); el.scrollTop = 0; focusSoon(el, '.quote-cards button, .quote-person');
      } }, 'Change') : null));
    if (r) {
      var long = r.idea.length > 120;
      kids.push(h('p.quote-idea' + (long && !L.ideaOpen ? '.tf-clamp' : ''), { style: { '--lines': 3 } }, r.idea));
      if (long) kids.push(h('button.quote-link', { 'data-key': 'q-idea', 'aria-expanded': L.ideaOpen ? 'true' : 'false', onclick: function () { L.ideaOpen = !L.ideaOpen; ctx.rerender(); } }, L.ideaOpen ? 'Show less' : 'Read it all'));
      kids.push(h('div.tf-wrap.quote-facts', null, [r.size, r.when, r.placement].concat(r.styles || []).filter(Boolean).map(function (t) { return ui.chip(t, { fact: true }); })));
    } else if (c.tags && c.tags.length) {
      kids.push(h('div.tf-wrap.quote-facts', null, c.tags.map(function (t) { return ui.chip(t, { fact: true }); })));
    }
    var same = L.oldStart && L.first === L.oldStart, was = L.oldStart ? R.fmtDate(L.oldStart) : '';
    if (d.lapsed) {
      kids.push(h('div.tf-card.tf-card--tight.quote-note', null, ui.status('attention', 'The last quote lapsed after 48 hours'),
        h('p.tf-cap', null, same ? 'Same date as the quote you sent: ' + was + ' is still free. Price and deposit are as you sent them.'
          : L.oldDate === 'gone' ? was + ' has since been taken, so the next free time is picked. Price and deposit are as you sent them.'
            : 'Price and deposit are as you sent them.')));
    } else if (d.replaces) {
      kids.push(h('div.tf-card.tf-card--tight.quote-note', null, ui.status('waiting', 'A quote is already waiting for the deposit'),
        h('p.tf-cap', null, 'Sent ' + R.fmtAgo(d.old.sentAt, now) + '. ' + (same ? 'Same date as the quote you sent, so change only what you need. Sending this one takes that one back.'
          : 'Sending this one takes that one back' + (was ? ' and frees ' + was + '.' : ' and frees its dates.')))));
    }
    return h('section.quote-req', { 'aria-label': r ? 'The request' : 'Who this is for' }, kids);
  }
  function whoBlock(d, ctx, params, el) {
    var cards = sel.postcards(), now = TF.now(), taken = {};
    cards.forEach(function (p) { taken[p.client.id] = 1; });
    function choose(patch) {
      var p = {}; for (var k in params) if (k !== 'requestId' && k !== 'clientId') p[k] = params[k];
      for (var j in patch) p[j] = patch[j];
      var keepStart = d.L.first, keepManual = d.L.manual, keepDay = d.L.day;
      init(d.L, p);
      if (keepStart) { d.L.first = keepStart; d.L.manual = keepManual; d.L.day = keepDay; d.L.oldDate = null; }   /* the day and time already chosen stay put */
      ctx.rerender(); focusSoon(el, '[data-key="q-change"]');
    }
    var people = d.st.clients.filter(function (c) { return !taken[c.id]; }).sort(function (a, b) { return a.first < b.first ? -1 : 1; });
    return h('section.quote-req', { 'aria-label': 'Who this is for' },
      h('h3.tf-over', null, 'Who is it for'),
      cards.length ? h('div.tf-hscroll.quote-cards', { 'data-keep-scroll': 'q-cards' }, cards.map(function (p) {
        return ui.postcard({ photo: p.photo, hue: p.client.hue, name: p.client.first, sub: p.lapsed ? 'Lapsed, re-quote' : p.request.size + ', ' + p.request.when.toLowerCase(), mini: true, lapsed: p.lapsed,
          tag: p.lapsed ? 'Lapsed' : R.fmtAgo(p.request.createdAt, now), key: 'q-card:' + p.request.id, onClick: function () { choose({ requestId: p.request.id }); } });
      })) : null,
      h('p.tf-cap', null, cards.length ? 'Or someone you already know' : 'No requests are waiting. Pick someone you already know'),
      h('div.tf-hscroll.quote-people', { 'data-keep-scroll': 'q-people' }, people.map(function (c) {
        return h('button.quote-person', { 'data-key': 'q-person:' + c.id, 'aria-label': 'Quote for ' + c.name, onclick: function () { choose({ clientId: c.id }); } },
          ui.avatar(c, { size: 48 }), h('span.tf-clip', null, c.first));
      })));
  }

  /* ---------------------------------------------------------------- "Other day": the strip of free days */
  function manualCheck(d, dayDate, min) {
    var start = +R.at(dayDate, min), b;
    if (start <= TF.now()) return { ok: false, tone: 'attention', text: 'That time has already passed' };
    b = clashAt(d.L, start, d.minutes);
    if (b) return { ok: false, tone: 'attention', text: clashWords(b) + '. Pick another time' };
    var why = sel.outOfHours(start, d.minutes);
    if (why) return { ok: true, out: true, start: start, tone: 'waiting', text: why + '. You can still send it' };
    if (!fits(d.L, start, d.minutes)) return { ok: true, out: true, start: start, tone: 'waiting', text: 'Runs into your break. You can still send it' };
    return { ok: true, start: start, tone: 'paid', text: 'Inside your hours, ' + range(start, d.minutes) };
  }
  function otherPanel(d, ctx) {
    var L = d.L, a = d.st.artist, today = R.startOfDay(TF.now()), now = TF.now();
    if (!L.otherDay) L.otherDay = R.dayKey(L.first || now);
    var strip = h('div.quote-days', { 'data-keep-scroll': 'q-days', role: 'group', 'aria-label': 'Days with free time' }), picked = null, lastMonth = -1;
    for (var i = 0; i < STRIP_DAYS; i++) {
      (function (date) {
        var key = R.dayKey(date), slots = daySlots(L, date, d.minutes).filter(function (s) { return s > now; }), on = key === L.otherDay;
        var open = !!R.hoursFor(date, a.hours, a.override), full = open && !slots.length;
        if (on) picked = { date: date, slots: slots, open: open };
        if (date.getMonth() !== lastMonth) { strip.appendChild(h('span.quote-month', { 'aria-hidden': 'true' }, MON[date.getMonth()])); lastMonth = date.getMonth(); }
        strip.appendChild(h('button.quote-day' + (slots.length ? '' : full ? '.is-full' : '.is-closed'), { 'aria-pressed': on ? 'true' : 'false', 'data-key': 'q-day:' + key,
          'aria-label': R.fmtDate(date) + ', ' + (slots.length ? many(slots.length, 'free time', 'free times') : full ? 'full' : 'closed'),
          onclick: function () { L.otherDay = key; L.manualOpen = false; L.manualMin = null; ctx.rerender(); } },
          h('small', null, DOW[date.getDay()]), h('b', null, date.getDate()), full ? h('em', { 'aria-hidden': 'true' }, 'Full') : h('i', { 'aria-hidden': 'true' })));
      })(new Date(+R.addDays(today, i)));
    }
    if (!picked) { L.otherDay = R.dayKey(now); picked = { date: new Date(+today), slots: [], open: false }; }
    var headline = picked.slots.length ? many(picked.slots.length, 'free time', 'free times') + ' for ' + R.fmtDuration(d.minutes)
      : picked.open ? 'Full. No gap of ' + R.fmtDuration(d.minutes) + ' left in your hours' : 'Closed';
    if (L.stripDay !== L.otherDay) { L.stripDay = L.otherDay; reveal(strip, true); }
    var kids = [strip, h('div.quote-other-head', null, h('b', null, R.fmtDateLong(picked.date)), h('span.tf-cap', null, headline))];
    function choose(start, manual) { L.first = start; L.manual = manual; L.otherOpen = false; L.manualOpen = false; L.manualMin = null; L.focusSlot = true; ctx.rerender(); }
    if (picked.slots.length) {
      kids.push(h('div.tf-chips', { role: 'group', 'aria-label': 'Free times on ' + R.fmtDate(picked.date) }, picked.slots.map(function (s) {
        return ui.chip(R.fmtTime(s), { on: s === L.first, key: 'q-time:' + s, onClick: function () { choose(s, false); } });
      })));
    }
    if (!L.manualOpen && picked.slots.length) {
      kids.push(h('button.quote-link', { 'data-key': 'q-manual', 'aria-expanded': 'false', onclick: function () { L.manualOpen = true; L.scrollOther = true; ctx.rerender(); } }, 'Set another time'));
    } else {
      /* the bar only chooses a time; the button under it puts that time on the quote, and always says which */
      var hrs = R.hoursFor(picked.date, a.hours, a.override);
      if (L.manualMin == null) L.manualMin = L.manual && L.first && R.dayKey(L.first) === L.otherDay ? R.minutesOf(L.first) : hrs ? clamp(hrs.end - d.minutes + 120, 360, 1320) : 600;
      var line = h('div.quote-manual-line', { role: 'status' }), useHost = h('div.quote-manual-use');
      var say = function (min) {
        var m = manualCheck(d, picked.date, min), chosen = m.ok && m.start === L.first, btn = useHost.firstChild;
        ui.clear(line); line.appendChild(ui.status(chosen ? 'paid' : m.tone, chosen ? 'This is the time on the quote' : m.text));
        if (!m.ok || chosen) { if (btn && btn === document.activeElement) bar.focus(); ui.clear(useHost); return m; }
        var label = 'Use ' + R.fmtTime(min) + ' on ' + R.fmtDate(picked.date);
        if (!btn) useHost.appendChild(ui.button(label, { small: true, kind: 'white', key: 'q-manual-use', onClick: function () { var now2 = manualCheck(d, picked.date, L.manualMin); if (now2.ok) choose(now2.start, !!now2.out); else say(L.manualMin); } }));
        else btn.lastChild.nodeValue = label;
        return m;
      };
      var bar = ui.fillBar({ value: L.manualMin, min: 360, max: 1320, step: 30, slim: true, label: 'Start', key: 'q-manual-bar', format: function (v) { return R.fmtTime(v); },
        onInput: function (v) { L.manualMin = v; say(v); }, onChange: function (v) { L.manualMin = v; say(v); } });
      say(L.manualMin);
      kids.push(bar, line, useHost);
    }
    return h('div.tf-card.tf-card--tight.quote-other', { id: 'quote-other' }, kids);
  }

  /** Bring the chosen item of a sideways strip into view once the sheet has settled. */
  function reveal(strip, centre) {
    requestAnimationFrame(function () {
      var on = strip.querySelector('[aria-pressed="true"]'); if (!on || !strip.isConnected) return;
      var a = on.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft, pad = 20;
      if (centre) strip.scrollLeft = a - (strip.clientWidth - on.offsetWidth) / 2;
      else if (a - pad < strip.scrollLeft) strip.scrollLeft = a - pad;
      else if (a + on.offsetWidth + pad > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = a + on.offsetWidth + pad - strip.clientWidth;
    });
  }
  /** Scroll the sheet so `section` starts just under the title and `panel` ends clear of the send bar. */
  function bringIn(el, section, panel) {
    requestAnimationFrame(function () {
      if (!el.isConnected || !section.isConnected) return;
      var box = el.getBoundingClientRect(), foot = el.querySelector('.quote-foot'), room = el.clientHeight - (foot ? foot.offsetHeight : 0);
      var top = el.scrollTop + section.getBoundingClientRect().top - box.top - 22;
      var panelTop = el.scrollTop + panel.getBoundingClientRect().top - box.top - 22, panelEnd = el.scrollTop + panel.getBoundingClientRect().bottom - box.top + 10;
      if (panelEnd - top > room) top = Math.min(panelTop, panelEnd - room);
      top = Math.max(0, top);
      if (ui.reduced() || !el.scrollTo) el.scrollTop = top; else el.scrollTo({ top: top, behavior: 'smooth' });
    });
  }

  /* ---------------------------------------------------------------- small controls of this sheet */
  function sec(label) { return h('section.quote-sec', { 'aria-label': label }, h('h3.tf-over', null, label), [].slice.call(arguments, 1)); }
  /** Sittings stepper: 44 px buttons that stay focusable at either end (aria-disabled, not disabled). */
  function stepper(o) {
    function btn(dir, icon, word) {
      var to = o.value + dir, off = to < o.min || to > o.max;
      return h('button' + (off ? '.is-off' : ''), { 'aria-label': word + ' sittings', 'aria-disabled': off ? 'true' : null, 'data-key': 'q-count:' + (dir < 0 ? 'less' : 'more'),
        onclick: function () { if (!off) o.onChange(to); } }, ui.icon(icon, 18));
    }
    return h('div.tf-stepper.quote-stepper', { role: 'group', 'aria-label': 'Sittings' }, btn(-1, 'minus', 'Fewer'), h('output', { 'aria-live': 'polite' }, String(o.value)), btn(1, 'plus', 'More'));
  }
  /** The deposit on Free: a true quarter of the bar, read-only, still in the tab order. */
  function lockedDeposit(pct) {
    var bar = ui.fillBar({ value: pct, min: 0, max: 100, label: 'Deposit', hideLabel: true, disabled: true, disabledText: pct + '%, fixed on Free', key: 'q-dep' });
    bar.setAttribute('tabindex', '0'); bar.setAttribute('aria-readonly', 'true');
    return bar;
  }

  /** How long the dates wait: 48 hours, but never to within a day of the first sitting. */
  function heldText(d) {
    var t = TF.now(), first = Math.min.apply(null, d.plan.starts), until = Math.max(t + 3600000, Math.min(t + 48 * 3600000, first - 24 * 3600000));
    return until >= t + 48 * 3600000 ? 'Dates are held for 48 hours' + (d.st.artist.reminders.quoteNudge ? ', reminder after 24' : '') : 'Dates are held until ' + R.fmtDayTime(until, t).replace(/^To/, 'to');
  }

  /* ---------------------------------------------------------------- the sheet */
  var opener = null;                                   /* the control that opened the sheet (its data-key, or its words), for handing focus back */

  function render(el, params, ctx) {
    var L = ctx.local;
    if (L.sent && L.nodes) { L.nodes.forEach(function (n) { el.appendChild(n); }); return; }   /* hold the "Sent" state still while the sheet leaves */
    if (!L.ready) {
      var act = document.activeElement;
      opener = act && act.getAttribute && act !== document.body && !(act.closest && act.closest('.tf-sheet')) ? { key: act.getAttribute('data-key'), tag: act.tagName, text: (act.getAttribute('aria-label') || act.textContent || '').trim() } : null;
      init(L, params); L.free = !L.clientId;
    }
    var d = draft(L), now = TF.now(), c = d.client, first = c ? c.first : null;
    var title = !c ? 'New quote' : d.lapsed ? 'Re-quote for ' + first : d.req ? 'Quote for ' + first : 'Book in ' + first;
    /* on the very first draw the sheet handle does not exist yet, so the title is set a beat later */
    try { ctx.setTitle(title); } catch (err) { Promise.resolve().then(function () { try { ctx.setTitle(title); } catch (e2) { /* sheet already closed */ } }); }

    el.appendChild(c ? requestBlock(d, ctx, el) : whoBlock(d, ctx, params, el));

    /* the live proposal, and the one line that stands in for it by the slide while it is scrolled away */
    var host = h('div.quote-prev-host'), receiveEl = h('div.quote-receive'), usualText = h('span.tf-cap.tf-grow'), depCap = h('p.tf-cap'), priceBar = null;
    var backBtn = ui.button('', { small: true, icon: 'undo', key: 'q-price-back', onClick: function () { L.price = d.sv.priceCents; if (priceBar) priceBar.setValue(L.price / 100); paint(false); } });
    var usual = h('div.tf-line.quote-usual', null, usualText, backBtn);
    var footPay = h('div.quote-foot-pay', { 'aria-hidden': 'true' });
    function paint(live) {
      d.q = sel.quotePreview({ serviceId: d.sv.id, sittings: L.count, priceCents: L.price, depositPct: L.pct });
      ui.clear(host); host.appendChild(preview(d, live));
      ui.clear(receiveEl); receive(d).forEach(function (n) { receiveEl.appendChild(n); });
      usualText.textContent = L.price === d.sv.priceCents ? 'Your usual price for a ' + d.sv.name.toLowerCase() : 'Your usual is ' + R.moneyShort(d.sv.priceCents) + (L.count > 1 ? ' a sitting' : '');
      backBtn.hidden = L.price === d.sv.priceCents; backBtn.lastChild.textContent = 'Back to ' + R.moneyShort(d.sv.priceCents);
      depCap.textContent = d.q.locked ? 'Choose your own on Pro, anywhere from 10% to 50%' : L.pct + '% of each sitting. Drag to change, 10% to 50%';
      ui.clear(footPay); footPay.appendChild(h('span', null, (first || 'Your client') + ' pays ', h('b.tf-num', null, R.money(d.q.payTodayCents)), ' to book'));
    }
    paint(false);
    el.appendChild(h('section.quote-sec', { 'aria-label': 'What the client will see' }, h('h3.tf-over', null, 'What ' + (first || 'your client') + ' will see'), host));

    /* service */
    el.appendChild(sec('Service', (function () {
      var n = ui.chips({ scroll: true, key: 'q-sv', label: 'Service', value: d.sv.id, options: d.st.artist.services.map(function (s) {
        return { value: s.id, label: s.name, sub: (s.sittings > 1 ? s.sittings + ' \u00d7 ' : '') + R.fmtDuration(s.minutes) + ', ' + R.moneyShort(s.priceCents) };
      }), onChange: function (v) { setService(L, v); L.manualMin = null; ctx.rerender(); } });
      n.classList.add('quote-bleed'); n.setAttribute('data-keep-scroll', 'q-sv'); reveal(n, false); return n;
    })()));

    /* when: three chips in date order; a time chosen under Other day takes the place of the furthest one */
    var list = d.sugg.list.slice();
    if (L.first && list.indexOf(L.first) < 0) { if (list.length >= 3) list.pop(); list.push(L.first); list.sort(function (a, b) { return a - b; }); }
    var when = h('div.quote-slots', { role: 'group', 'aria-label': 'Suggested times' }, list.map(function (s) {
      return ui.chip(R.fmtDay(s, now), { sub: R.fmtTime(s), on: s === L.first, key: 'q-slot:' + s, onClick: function () { L.first = s; L.manual = false; L.otherOpen = false; ctx.rerender(); } });
    }));
    var other = h('button.tf-chip.quote-other-chip' + (L.otherOpen ? '.is-open' : ''), { 'data-key': 'q-other', 'aria-expanded': L.otherOpen ? 'true' : 'false', 'aria-controls': L.otherOpen ? 'quote-other' : null,
      onclick: function () { L.otherOpen = !L.otherOpen; if (L.otherOpen) { L.otherDay = R.dayKey(L.first || now); L.stripDay = null; L.manualOpen = false; L.manualMin = null; L.scrollOther = true; } ctx.rerender(); } },
      ui.icon('calendar', 16), 'Other day', ui.icon('down', 16));
    var panel = L.otherOpen ? otherPanel(d, ctx) : null;
    var whenSec = sec(L.count > 1 ? 'First sitting' : 'When', list.length ? when : null, other,
      !list.length ? h('p.tf-cap', null, 'No free time of ' + R.fmtDuration(d.minutes) + ' in the next ten weeks. Try Other day') : null,
      d.sugg.note && !L.otherOpen ? h('p.tf-cap', null, d.sugg.note) : null,
      panel);
    el.appendChild(whenSec);
    if (panel && L.scrollOther) bringIn(el, whenSec, panel);
    L.scrollOther = false;
    if (L.focusSlot) { L.focusSlot = false; focusSoon(el, '.quote-slots [aria-pressed="true"]'); }

    /* sittings and rhythm */
    if (d.sv.sittings > 1) {
      var p = d.plan, words, days = DOW_LONG[new Date(L.first || now).getDay()];
      if (L.count === 1) words = 'One sitting, so no rhythm to keep';
      else if (!L.first) words = 'Pick the first sitting and the rest follow';
      else {
        var label = R.RHYTHM_LABEL[p.rhythm], timeOnly = p.adjusted.length - p.shifted.length, bits = [];
        words = (p.shifted.length ? 'Mostly ' + label.toLowerCase() : label) + ', ' + days + 's' + (p.sameTime ? ' at ' + R.fmtTime(L.first) : ', times vary');
        if (L.rhythm === 'auto' && p.rhythm !== 'weekly') words += '. Weekly was not free';
        if (p.shifted.length) bits.push(many(p.shifted.length, 'date', 'dates') + ' moved to the next free ' + days);
        if (timeOnly) bits.push(timeOnly + (timeOnly === 1 ? ' starts' : ' start') + ' at a different time');
        if (bits.length) words += '. ' + bits.join(', ');
        if (p.stuck.length) words += '. ' + R.fmtDate(p.starts[p.stuck[0]]) + ' is taken';
      }
      el.appendChild(sec('Sittings',
        h('div.quote-row', null, h('div.tf-grow', null, h('div.quote-row-title', null, many(L.count, 'sitting', 'sittings')), h('div.tf-cap', null, words)),
          stepper({ value: L.count, min: 1, max: 52, onChange: function (v) { L.count = v; ctx.rerender(); } })),
        L.count > 1 ? h('button.quote-link', { 'data-key': 'q-rhythm', 'aria-expanded': L.rhythmOpen ? 'true' : 'false', onclick: function () { L.rhythmOpen = !L.rhythmOpen; ctx.rerender(); } }, L.rhythmOpen ? 'Hide rhythm' : 'Change rhythm') : null,
        L.count > 1 && L.rhythmOpen ? ui.chips({ key: 'q-rh', label: 'Rhythm', value: L.rhythm, options: [{ value: 'auto', label: 'Best fit' }, { value: 'weekly', label: R.RHYTHM_LABEL.weekly },
          { value: 'fortnightly', label: R.RHYTHM_LABEL.fortnightly }, { value: 'monthly', label: R.RHYTHM_LABEL.monthly }], onChange: function (v) { L.rhythm = v; ctx.rerender(); } }) : null));
    }

    /* price and deposit */
    var top = Math.max(2000, Math.ceil(d.sv.priceCents * 2 / 50000) * 500);
    el.appendChild(sec(L.count > 1 ? 'Price per sitting' : 'Price',
      priceBar = ui.fillBar({ value: L.price / 100, min: 50, max: top, step: 50, steps: true, label: 'Price', hideLabel: true, key: 'q-price', ticks: [{ value: d.sv.priceCents / 100 }],
        format: function (v) { return R.moneyShort(v * 100); },
        onInput: function (v) { L.price = v * 100; paint(true); }, onChange: function (v) { L.price = v * 100; paint(true); } }),
      usual));
    el.appendChild(sec('Deposit',
      d.q.locked ? lockedDeposit(d.q.pct)
        : ui.fillBar({ value: L.pct, min: 10, max: 50, step: 5, label: 'Deposit', hideLabel: true, key: 'q-dep', format: function (v) { return v + '%'; },
          onInput: function (v) { L.pct = v; paint(true); }, onChange: function (v) { L.pct = v; paint(true); } }),
      depCap, receiveEl));

    /* send */
    var stuckAt = d.plan.stuck.length ? d.plan.starts[d.plan.stuck[0]] : null;
    var can = !!c && d.plan.starts.length > 0 && stuckAt == null;
    var slide = ui.slideBar({ key: 'q-send', disabled: !can, doneLabel: 'Sent to ' + (first || 'your client'),
      label: !c ? 'Slide to send' : d.why ? 'Slide to send anyway' : d.lapsed ? 'Slide to re-quote ' + first : 'Slide to send to ' + first,
      hint: !c ? 'Choose who this is for first' : stuckAt != null ? R.fmtDate(stuckAt) + ' is taken. Change the rhythm or the first sitting' : !can ? 'Pick a time first'
        : heldText(d),
      onConfirm: function () {
        var now2 = draft(L);
        if (now2.plan.stuck.length || !now2.plan.starts.length) return { ok: false, error: now2.plan.stuck.length ? R.fmtDate(now2.plan.starts[now2.plan.stuck[0]]) + ' is taken. Pick another time' : 'Pick a time first' };
        var payload = { serviceId: now2.sv.id, starts: now2.plan.starts.slice(), priceCents: L.price, depositPct: L.pct, total: L.count, confirmOutOfHours: true };
        if (L.requestId) payload.requestId = L.requestId; else payload.clientId = L.clientId;
        L.nodes = [].slice.call(el.childNodes); L.sent = true;
        /* a waiting quote for this request is replaced by the store, which counts its dates as free */
        var res = TF.store.act('quote.send', payload);
        if (!res || res.ok === false) { L.sent = false; L.nodes = null; return res; }
        return res;
      },
      /* the tick is held a moment, the sheet leaves, and only then does the Undo pill come up on the screen behind */
      after: function (res) {
        var quick = ui.reduced();
        setTimeout(function () {
          ctx.close(res && res.planId ? { planId: res.planId } : null);
          setTimeout(function () { if (res && res.undo) ui.undoPill('Quote sent to ' + (first || 'your client'), res.undo, { undone: 'Quote taken back' }); }, quick ? 0 : 400);
        }, quick ? 0 : 120);
      } });
    el.appendChild(h('div.tf-sheet-foot.quote-foot', null,
      d.why && can ? h('div.quote-why', { role: 'status' }, ui.status('waiting', d.why)) : null, c ? footPay : null, slide));

    /* show the stand-in pay line only while the proposal card is out of sight */
    L.syncPay = function () {
      if (!host.isConnected) return;
      var box = el.getBoundingClientRect(), r = host.getBoundingClientRect(), foot = el.querySelector('.quote-foot');
      var floor = foot ? foot.getBoundingClientRect().top : box.bottom, fig = host.querySelector('.tf-prop-fig'), f = fig ? fig.getBoundingClientRect() : r;
      footPay.classList.toggle('is-on', f.bottom < box.top + 30 || f.top > floor - 10);
    };
    if (!L.scrollBound) { L.scrollBound = true; el.addEventListener('scroll', function () { if (L.syncPay) L.syncPay(); }, { passive: true }); }
    L.syncPay(); requestAnimationFrame(L.syncPay);
  }

  /** Hand focus back to whatever opened the sheet once the screen behind has redrawn; failing that, its first control. */
  function onClose() {
    var from = opener; opener = null;
    setTimeout(function () {
      var act = document.activeElement, app = document.getElementById('app');
      if (!app || ui.sheet.top() || (act && act !== document.body && act.isConnected && !(act.closest && act.closest('.tf-sheet-layer')))) return;
      var all = from ? app.querySelectorAll(from.key ? '[data-key]' : from.tag) : [], to = null;
      for (var i = 0; i < all.length && !to; i++) {
        if (all[i].disabled) continue;
        if (from.key ? all[i].getAttribute('data-key') === from.key : (all[i].getAttribute('aria-label') || all[i].textContent || '').trim() === from.text) to = all[i];
      }
      if (!to) to = app.querySelector('.tf-screen button:not([disabled]), .tf-screen [tabindex="0"]');
      if (to) { try { to.focus({ preventScroll: true }); } catch (err) { to.focus(); } }
    }, 80);
  }

  TF.sheets.register('quote', { title: 'Quote', tall: true, render: render, onClose: onClose });
})();
