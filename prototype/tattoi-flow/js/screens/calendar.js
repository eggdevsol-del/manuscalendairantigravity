/* Tattoi Flow: the Calendar (an endless river of days), its pick mode, and the Fill this day sheet.

   Calendar            #calendar. Opens at today, loads eight more weeks whenever you near either end.
   Pick mode (sheet)   TF.sheets.open('calendar-pick', { minutes | serviceId | sittingId, excludeId?, clientId?,
                         title?, onPick(start, result)?, onClose(result)? })   result = { start, dayKey, minutes }
                       Stacks over the sheet that asked (Quote, Move) and hands the slot back. Also TF.parts.pickSlot(o).
   Pick mode (route)   TF.router.go('calendar', { pick: { same fields, returnTo?: 'home' } }). A route change closes
                       sheets, so on a tap the calendar goes to returnTo and then calls onPick, or reopens Move
                       (sittingId) or Quote (requestId / clientId) with the start set.
   Fill this day       TF.sheets.open('fill-day', { day: 'YYYY-MM-DD', start? }) */
(function () {
  'use strict';
  var TF = window.TF, ui = TF.ui, h = ui.h, R = TF.rules, sel = TF.sel;
  var PX = 40 / 60;                       // 40 px an hour
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var CHUNK = 8 * 7;                      // days loaded at a time

  function act(name, payload) { return TF.store.act(name, payload); }
  function sittingBlock(o) { return (TF.parts && TF.parts.sittingBlock ? TF.parts.sittingBlock : ui.sittingBlock)(o); }
  function mins(ms) { return R.minutesOf(ms); }
  function lower(s) { s = String(s || ''); return s.charAt(0).toLowerCase() + s.slice(1); }
  function dur(m) { return R.fmtDuration(m).replace(/ /g, '\u00a0'); }
  /** "3:00 to 5:00 pm": the am or pm is said once when both ends share it. */
  function shortRange(start, minutes) {
    var a = R.fmtTime(start), b = R.fmtTime(+start + minutes * 60000), ma = a.slice(-3), mb = b.slice(-3);
    return (ma === mb ? a.slice(0, -3) : a) + ' to ' + b;
  }
  /** Past this day an empty working day is a thin row: ten weeks out, or the week after the last booked sitting. */
  function horizon() {
    var t = TF.now(), far = +R.addDays(R.weekStart(t), 10 * 7);
    TF.store.get().sittings.forEach(function (s) { if ((s.status === 'confirmed' || s.status === 'pending') && s.start > far) far = +R.addDays(R.weekStart(s.start), 7); });
    return far;
  }
  /** The shared photo block, fitted for the river: the time range, a caption that leaves the photo showing on
      short blocks, and the status in words beside the dot on tall ones. */
  function calBlock(o) {
    var s = o.sitting, b = sittingBlock(o), px = o.height || Math.max(54, Math.round(s.minutes * PX));
    var sub = b.querySelector('.tf-block-sub');
    if (sub && !o.sub) sub.textContent = (s.total > 1 ? s.index + ' of ' + s.total + ', ' : '') + shortRange(s.start, s.minutes);
    if (px < 90) b.classList.add('cal-block--short');
    if (px < 120) b.classList.add('is-brief');             // the dot always has a word beside it: a short one on short blocks
    return b;
  }
  function words(n) { return ['no one', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'][n] || String(n); }

  /* ================================================================ one day */

  /** What a pick request means: how long, for whom, which sitting to ignore. */
  function normPick(p) {
    if (!p) return null;
    var sit = (p.sittingId || p.excludeId) ? sel.sitting(p.sittingId || p.excludeId) : null;
    var sv = p.serviceId ? sel.service(p.serviceId) : null;
    var req = p.requestId ? sel.request(p.requestId) : null;
    var client = sel.client(p.clientId || (sit && sit.clientId) || (req && req.clientId));
    return { minutes: +p.minutes || (sit && sit.minutes) || (sv && sv.minutes) || 120, excludeId: p.excludeId || p.sittingId || null,
      who: client ? client.first : null, moving: !!sit, current: sit ? sit.start : null, raw: p };
  }

  function dayInfo(date, pick) {
    var d = sel.day(date), today = +R.startOfDay(TF.now());
    d.past = +d.date < today;
    d.slots = pick && !d.past ? sel.daySlots(date, pick.minutes, 30, pick.excludeId) : null;
    if (d.slots && pick.moving) d.slots = d.slots.filter(function (t) { return t !== pick.current; });   // where it already is is not a move
    d.far = !pick && +d.date >= horizon();
    return d;
  }
  /** Everything a day draws from, as one string: a day is rebuilt only when this changes. */
  function daySig(d) {
    return JSON.stringify([d.isToday, d.past, d.far, d.open, d.type, d.workMinutes,
      d.sittings.map(function (s) { var c = sel.client(s.clientId); return [s.id, s.start, s.minutes, s.status, s.paymentStatus, s.photo, s.index, s.total, c && c.first]; }),
      d.fill ? d.fill.blocks.map(function (b) { return [b.startMin, b.endMin]; }) : 0,
      d.offers.map(function (o) { return [o.id, o.start, o.minutes, o.entries.length, o.kind]; }), d.slots]);
  }

  /** The day's pieces in time order: sittings, open offers, free blocks, short gaps, the break. */
  function segments(d) {
    var segs = [], blocks = d.fill ? d.fill.blocks : [];
    d.sittings.forEach(function (s) { segs.push({ kind: 'sit', s: mins(s.start), e: mins(s.start) + s.minutes, sitting: s }); });
    d.offers.forEach(function (o) { segs.push({ kind: 'offer', s: mins(o.start), e: mins(o.start) + o.minutes, offer: o }); });
    if (!segs.length && d.fill && d.fill.show) {
      segs.push({ kind: 'free', whole: true, s: blocks[0].startMin, e: blocks[blocks.length - 1].endMin, minutes: d.fill.freeMinutes, worth: d.fill.worthCents, start: blocks[0].start });
      return segs;
    }
    blocks.forEach(function (b) { segs.push({ kind: b.minutes >= 120 ? 'free' : 'gap', s: b.startMin, e: b.endMin, minutes: b.minutes, worth: b.worthCents, start: b.start }); });
    var hr = d.hours;
    if (hr && hr.breakStart != null && hr.breakEnd > hr.breakStart) {
      var before = segs.some(function (x) { return x.e <= hr.breakStart; }), after = segs.some(function (x) { return x.s >= hr.breakEnd; });
      var through = segs.some(function (x) { return x.s < hr.breakEnd && x.e > hr.breakStart; });
      if (before && after && !through) segs.push({ kind: 'break', s: hr.breakStart, e: hr.breakEnd });
    }
    return segs.sort(function (a, b) { return a.s - b.s || (a.kind === 'sit' ? -1 : 1); });
  }

  function openFill(d, start) { TF.sheets.open('fill-day', { day: d.dayKey, start: start }); }

  function freeNode(d, g) {
    var range = R.fmtTime(g.s) + ' to ' + R.fmtTime(g.e), px = g.whole ? 68 : Math.round(g.minutes * PX);
    return h('button.tf-free.cal-free' + (g.whole ? '.cal-free--whole' : ''), { style: { '--h': px + 'px' }, 'data-s': g.s, 'data-e': g.e, 'data-key': 'free:' + d.dayKey + ':' + g.s,
      'aria-label': 'Fill ' + R.fmtDate(d.date) + ', ' + range + '. ' + R.moneyShort(g.worth) + ' open, ' + R.fmtDuration(g.minutes) + ' free',
      onclick: function () { openFill(d, g.start); } },
      h('span.cal-free-text', null, h('span.cal-free-main', null, h('b', null, R.moneyShort(g.worth) + ' open'), ', ' + R.fmtDuration(g.minutes) + ' free'),
        px >= 64 ? h('span.cal-free-sub', null, range) : null),
      h('span.tf-chip.is-on', null, 'Fill'));
  }
  function offerNode(d, g) {
    var o = g.offer, n = o.entries.length;
    return h('button.tf-free.cal-free.cal-offer', { style: { '--h': Math.max(64, Math.round(o.minutes * PX)) + 'px' }, 'data-s': g.s, 'data-e': g.e, 'data-key': 'offer:' + o.id,
      'aria-label': 'Offered to ' + n + ', ' + R.fmtDateTime(o.start) + '. Waiting for the first deposit',
      onclick: function () { openFill(d, o.start); } },
      h('span.cal-free-text', null, h('span.cal-free-main', null, h('i.tf-dot.tf-dot--waiting'), h('span', null, h('b', null, 'Offered to ' + n), o.discountPct ? ', ' + o.discountPct + '% off' : '')),
        h('span.cal-free-sub', null, R.fmtTime(o.start) + ', first to pay gets it')),
      h('span.tf-chip', null, 'View offer'));
  }
  /** A gap under two hours: an hour or more opens Fill for that time, less is only a note. */
  function gapNode(d, g) {
    var at = { 'data-s': g.s, 'data-e': g.e, style: { height: Math.max(26, Math.round(g.minutes * PX)) + 'px' } };
    if (g.minutes < 60 || d.past || !g.worth) return h('div.cal-gap', at, dur(g.minutes) + ' free');
    at['data-key'] = 'gap:' + d.dayKey + ':' + g.s;
    at['aria-label'] = 'Fill ' + R.fmtDate(d.date) + ', ' + R.fmtTime(g.s) + ' to ' + R.fmtTime(g.e) + '. ' + R.fmtDuration(g.minutes) + ' free, ' + R.moneyShort(g.worth);
    at.onclick = function () { openFill(d, g.start); };
    return h('button.cal-gap.cal-gap--fill', at, h('span', null, dur(g.minutes) + ' free, ', h('b.tf-num', null, R.moneyShort(g.worth))), ui.icon('forward', 14));
  }
  function slotsNode(d, list, pick, onPick) {
    if (list.length > 8) list = list.filter(function (t, i) { return i === 0 || mins(t) % 60 === 0; });
    return h('div.cal-slots', { role: 'group', 'aria-label': 'Free times on ' + R.fmtDate(d.date), 'data-s': mins(list[0]), 'data-e': mins(list[list.length - 1]) + pick.minutes },
      list.map(function (t) {
        return h('button.cal-slot', { 'data-key': 'slot:' + t, 'data-start': t, 'aria-label': R.fmtDate(t) + ', ' + R.fmtRange(t, pick.minutes),
          onclick: function (e) { e.currentTarget.classList.add('is-picked'); onPick(t); } }, R.fmtTime(t));
      }));
  }

  function buildDay(d, o) {
    var pick = o.pick, date = d.date, first = date.getDate() === 1;
    var month = first ? h('h2.cal-month', null, MONTHS[date.getMonth()], h('span', null, ' ' + date.getFullYear())) : null;
    var cls = (d.isToday ? '.is-today' : '') + (d.past ? '.is-past' : '') + (date.getDay() === 1 ? '.is-monday' : '');
    var dow = R.fmtDate(date).split(' ')[0], rest = date.getDate() + ' ' + MONTHS[date.getMonth()].slice(0, 3);
    var name = h('span.cal-day-name', null, h('b', null, d.isToday ? 'Today' : dow), ' ' + (d.isToday ? dow + ' ' : '') + rest);

    /* thin rows: closed days, past days with nothing on, and (when picking) days with no room */
    var hasSlots = d.slots && d.slots.length;
    var thin = pick ? !hasSlots && !d.isToday
      : (!d.sittings.length && !d.offers.length && !d.isToday && (!d.open || d.past || !(d.fill && d.fill.blocks.length)));
    if (!thin && !pick && d.far && d.open && !d.sittings.length && !d.offers.length) {
      var free = d.fill.freeMinutes, b0 = d.fill.blocks[0];
      return h('section.cal-day.is-thin' + cls, { 'data-day': d.dayKey, 'aria-label': R.fmtDateLong(date) + ', open' }, month,
        h('button.cal-thin.cal-thin--open', { 'data-key': 'far:' + d.dayKey, 'aria-label': R.fmtDateLong(date) + ', open, ' + R.fmtDuration(free) + ' free. Fill this day',
          onclick: function () { openFill(d, b0.start); } }, name, h('span.cal-thin-why', null, 'Open, ' + dur(free), ui.icon('forward', 14))));
    }
    if (thin) {
      var why = !d.open ? (d.type === 'design' ? 'Design day' : 'Day off') : pick ? (d.sittings.length ? 'No room for ' + R.fmtDuration(pick.minutes) : 'Nothing free') : d.past ? 'Nothing booked' : 'Full';
      return h('section.cal-day.is-thin' + cls, { 'data-day': d.dayKey, 'aria-label': R.fmtDateLong(date) + ', ' + why }, month, h('div.cal-thin', null, name, h('span.cal-thin-why', null, why)));
    }

    var ring = d.workMinutes ? ui.ring({ value: d.progress, size: 26, stroke: 3.5, key: 'cal:' + d.dayKey,
      ariaLabel: R.fmtDuration(d.bookedMinutes) + ' booked of ' + R.fmtDuration(d.workMinutes) }) : h('span.cal-ring-none', { 'aria-hidden': 'true' });
    var sum = d.cents ? h('span.cal-day-sum.tf-num', null, R.moneyShort(d.cents)) : (d.sittings.length ? h('span.cal-day-sum', null, 'Waiting for a deposit') : null);
    var head = h('header.cal-day-head', null, ring, h('h3.cal-day-title', null, name), sum);
    var body = h('div.cal-day-body');

    if (pick) {
      /* sittings stay as quiet landmarks; the free times glow between them */
      var items = d.sittings.map(function (s) { return { t: s.start, sitting: s }; }), group = null;
      (d.slots || []).forEach(function (t) {
        var cut = d.sittings.some(function (s) { return s.id !== pick.excludeId && group && s.start > group.list[group.list.length - 1] && s.start <= t; });
        if (!group || cut) { group = { t: t, list: [] }; items.push(group); }
        group.list.push(t);
      });
      items.sort(function (a, b) { return a.t - b.t || (a.sitting ? -1 : 1); }).forEach(function (it) {
        if (it.sitting) {
          var s = it.sitting, moving = s.id === pick.excludeId;
          var b = calBlock({ sitting: s, height: Math.max(54, Math.round(s.minutes * PX * .6)), sub: moving ? 'Moving this one, ' + R.fmtTime(s.start) : null });
          b.classList.add('cal-landmark'); if (moving) b.classList.add('is-moving');
          b.setAttribute('data-s', mins(s.start)); b.setAttribute('data-e', mins(s.start) + s.minutes);
          body.appendChild(b);
        } else body.appendChild(slotsNode(d, it.list, pick, o.onPick));
      });
      if (!hasSlots) body.appendChild(h('p.cal-quiet', null, 'Nothing free for the rest of today'));
    } else {
      var segs = segments(d);
      segs.forEach(function (g) {
        if (g.kind === 'sit') {
          var b = calBlock({ sitting: g.sitting, onClick: function () { TF.sheets.open('sitting', { id: g.sitting.id }); } });
          b.setAttribute('data-s', g.s); b.setAttribute('data-e', g.e); body.appendChild(b);
        } else if (g.kind === 'free') body.appendChild(freeNode(d, g));
        else if (g.kind === 'offer') body.appendChild(offerNode(d, g));
        else if (g.kind === 'gap') body.appendChild(gapNode(d, g));
        else body.appendChild(h('div.cal-break', { 'data-s': g.s, 'data-e': g.e }, h('span', null, 'Break')));
      });
      if (!segs.length) body.appendChild(h('p.cal-quiet', null, d.open ? 'Nothing left to fill today' : 'Not a working day'));
    }
    return h('section.cal-day' + cls, { 'data-day': d.dayKey, 'aria-label': R.fmtDateLong(date) }, month, head, body);
  }

  /** The now-line: across today's body at the right height for the time. */
  function placeNow(dayEl) {
    var body = dayEl && dayEl.querySelector('.cal-day-body'); if (!body) return;
    var line = body.querySelector('.cal-now');
    if (!line) { line = h('div.cal-now', { 'aria-hidden': 'true' }, h('i'), h('span')); body.appendChild(line); }
    var m = mins(TF.now()), y = null, kids = body.querySelectorAll('[data-s]'), last = null;
    /* before the first sitting the line gets a lane of its own, so its time never sits on a photo */
    var early = kids.length && m < +kids[0].getAttribute('data-s');
    body.style.paddingTop = early ? '24px' : '';
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i], s = +k.getAttribute('data-s'), e = +k.getAttribute('data-e'); last = k;
      if (m < s) { y = i === 0 ? 11 : k.offsetTop - 3; break; }
      if (m <= e) { y = k.offsetTop + (e > s ? (m - s) / (e - s) : 0) * k.offsetHeight; break; }
    }
    if (y == null) y = last ? last.offsetTop + last.offsetHeight + 3 : 2;
    line.style.transform = 'translate3d(0,' + Math.round(y) + 'px,0)';
    line.lastChild.textContent = R.fmtTime(TF.now());
    line.classList.toggle('is-low', y > body.offsetHeight - 14);
  }

  /* ================================================================ the river */

  /** mountRiver(scroller, { pick, onPick(start), onMonth(date), headHeight() }) -> { el, float, start(), patch(), destroy() } */
  function mountRiver(scroller, o) {
    var river = h('div.cal-river' + (o.pick ? '.is-pick' : ''));
    var days = [], byKey = {}, raf = 0, monthKey = null, dead = false;
    var todayBtn = h('button.cal-today', { 'aria-label': 'Back to today', onclick: function () { toToday(true); } }, ui.icon('arrow-up', 18), 'Today');
    var float = h('div.cal-float', null, todayBtn);

    function make(date) {
      var d = dayInfo(date, o.pick), rec = { key: d.dayKey, date: d.date, sig: daySig(d), el: buildDay(d, o) };
      byKey[rec.key] = rec; return rec;
    }
    function top(el) { return el.offsetTop + river.offsetTop; }
    function headH() { return o.headHeight ? o.headHeight() : 0; }
    function fullH() { return o.fullHeight ? o.fullHeight() : headH(); }
    function todayY() { var t = todayRec(); return t ? Math.max(0, top(t.el) - fullH() - 6) : 0; }
    function todayRec() { return byKey[R.dayKey(TF.now())]; }

    function extend(dir, count) {
      var frag = document.createDocumentFragment(), list = [], i, base;
      if (dir > 0) { base = days[days.length - 1].date; for (i = 1; i <= count; i++) list.push(make(R.addDays(base, i))); }
      else { base = days[0].date; for (i = count; i >= 1; i--) list.push(make(R.addDays(base, -i))); }
      list.forEach(function (r) { frag.appendChild(r.el); });
      if (dir > 0) { river.appendChild(frag); days = days.concat(list); }
      else {
        var before = river.offsetHeight;
        river.insertBefore(frag, river.firstChild); days = list.concat(days);
        scroller.scrollTop += river.offsetHeight - before;       // hold the view still while the past arrives
      }
    }
    /** The day under the sticky header. */
    function topDay() {
      var y = scroller.scrollTop + headH() + 8, lo = 0, hi = days.length - 1;
      while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (top(days[mid].el) <= y) lo = mid; else hi = mid - 1; }
      return days[lo];
    }
    function sync() {
      raf = 0; if (dead || !days.length) return;
      /* the big month shows while the view rests on today; scrolling away folds it into the bar */
      if (o.onCompact && todayRec()) o.onCompact(Math.abs(scroller.scrollTop - todayY()) > 40);
      if (!o.pick && scroller.scrollTop < 1000) extend(-1, CHUNK);
      if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 1400) extend(1, CHUNK);
      var td = topDay(), mk = td.date.getFullYear() + '-' + td.date.getMonth();
      if (mk !== monthKey) { monthKey = mk; if (o.onMonth) o.onMonth(td.date); }
      var t = todayRec(), where = 0;
      if (t) { var y = top(t.el) - scroller.scrollTop; where = y + t.el.offsetHeight < headH() + 20 ? -1 : y > scroller.clientHeight - 60 ? 1 : 0; }
      float.classList.toggle('is-on', where !== 0); float.classList.toggle('is-below', where > 0);
      todayBtn.tabIndex = where ? 0 : -1;
    }
    function onScroll() { if (!raf) raf = requestAnimationFrame(sync); }
    function toToday(smooth) {
      var t = todayRec(); if (!t) return;
      var y = todayY();
      if (smooth && !ui.reduced() && scroller.scrollTo) scroller.scrollTo({ top: y, behavior: 'smooth' }); else scroller.scrollTop = y;
    }

    return {
      el: river, float: float,
      /** Fill the first weeks and land on today. Call once the river is in the document. */
      start: function () {
        var today = R.startOfDay(TF.now()), from = o.pick ? today : R.addDays(R.weekStart(today), -8 * 7), n = o.pick ? 12 * 7 : (8 + 12) * 7 + 7, frag = document.createDocumentFragment();
        for (var i = 0; i < n; i++) { var r = make(R.addDays(from, i)); days.push(r); frag.appendChild(r.el); }
        river.appendChild(frag);
        placeNow(todayRec() && todayRec().el);
        toToday(false);
        scroller.addEventListener('scroll', onScroll, { passive: true });
        sync();
      },
      /** After a store change: rebuild only the days that changed, without moving what is on screen. */
      patch: function () {
        if (dead) return;
        var anchor = topDay(), before = anchor ? top(anchor.el) : 0;
        days.forEach(function (rec) {
          var d = dayInfo(rec.date, o.pick), sig = daySig(d);
          if (sig === rec.sig) return;
          var el = buildDay(d, o); river.replaceChild(el, rec.el); rec.el = el; rec.sig = sig;
        });
        if (anchor) { var diff = top(anchor.el) - before; if (diff) scroller.scrollTop += diff; }
        var olds = river.querySelectorAll('.cal-now'), t = todayRec();
        for (var i = 0; i < olds.length; i++) if (!t || !t.el.contains(olds[i])) olds[i].parentNode.removeChild(olds[i]);
        placeNow(t && t.el);
        monthKey = null; sync();
      },
      destroy: function () { dead = true; scroller.removeEventListener('scroll', onScroll); if (raf) cancelAnimationFrame(raf); }
    };
  }

  function monthCaption(date) {
    var a = new Date(date.getFullYear(), date.getMonth(), 1), b = new Date(date.getFullYear(), date.getMonth() + 1, 1);
    var list = sel.sittingsBetween(+a, +b), cents = 0, n = 0, waiting = 0;
    list.forEach(function (s) { if (s.status === 'pending') waiting++; else { cents += s.priceCents; n++; } });
    var parts = [String(date.getFullYear())];
    if (n) parts.push(R.moneyShort(cents) + ' across ' + R.plural(n, 'sitting'));
    if (waiting) parts.push(waiting + '\u00a0waiting on a\u00a0deposit'.replace(/ /g, '\u00a0'));
    if (!n && !waiting) parts.push(+b <= TF.now() ? 'nothing booked' : 'nothing booked yet');
    return parts.join(', ');
  }
  function pickCaption(pick) {
    return R.fmtDuration(pick.minutes) + (pick.who ? ' for ' + pick.who : '') + '. Tap a glowing time';
  }

  /* ================================================================ the Calendar screen */

  /* Where a route pick was asked from: the screen before a hash change, or the calendar itself. */
  var cameFrom = null;
  window.addEventListener('hashchange', function (e) {
    var old = String(e.oldURL || '').split('#')[1] || '';
    cameFrom = old.replace(/[^a-zA-Z0-9-]/g, '') || null;
    setTimeout(function () { cameFrom = null; }, 0);
  });
  /** Leave pick mode on the calendar route, then hand the slot (or the cancel) to whoever asked. */
  function finishRoutePick(pick, origin, start) {
    var raw = pick.raw, res = start ? { start: start, dayKey: R.dayKey(start), minutes: pick.minutes } : null;
    var to = raw.returnTo || origin || 'calendar';
    if (to === 'calendar') TF.router.go('calendar'); else TF.router.go(to, null, { replace: true });
    if (!res) { if (typeof raw.onCancel === 'function') raw.onCancel(); return; }
    if (typeof raw.onPick === 'function') { raw.onPick(start, res); return; }
    if (raw.sittingId || raw.excludeId) { TF.sheets.open('move', { id: raw.sittingId || raw.excludeId, start: start }); return; }
    if (raw.requestId || raw.clientId) { TF.sheets.open('quote', { requestId: raw.requestId, clientId: raw.clientId, serviceId: raw.serviceId, day: res.dayKey, start: start }); return; }
    ui.toast(R.fmtDateTime(start) + ' is free');
  }

  TF.screens.register('calendar', {
    roles: ['artist'],
    render: function (el, params, ctx) {
      var pick = normPick(params.pick), L = ctx.local;
      if (L.river) L.river.destroy();
      if (pick) { L.origin = L.origin || cameFrom || 'calendar'; if (TF.sheets.top() || ui.sheet.top()) TF.sheets.closeAll(); }
      var now0 = new Date(TF.now());
      var month = h('h1.tf-figure.cal-head-month', null, MONTHS[now0.getMonth()]), cap = h('p.tf-figure-cap.cal-head-cap', null, pick ? pickCaption(pick) : monthCaption(now0));
      var small = h('span.cal-head-small', { 'aria-hidden': 'true' }, MONTHS[now0.getMonth()]);
      var inner = h('div.cal-head-in', null,
        h('div.cal-head-bar', null, ui.iconButton(pick ? 'close' : 'back', pick ? 'Cancel' : 'Back', { glass: true, key: 'back', onClick: function () { if (pick) finishRoutePick(pick, L.origin, null); else TF.router.back(); } }),
          small),
        h('div.cal-head-big', null, pick ? h('p.cal-head-mode', null, raw(pick).title || raw(pick).label || (pick.moving ? 'Pick a new time' : 'Pick a time')) : null,
          month, cap));
      var head = h('header.cal-head.cal-head--screen', null, inner), full = 0;
      L.river = mountRiver(el, {
        pick: pick,
        onPick: function (start) { setTimeout(function () { finishRoutePick(pick, L.origin, start); }, ui.reduced() ? 0 : 180); },
        headHeight: function () { return head.classList.contains('is-compact') ? head.offsetHeight : (full || inner.offsetHeight); },
        fullHeight: function () { if (!full || !head.classList.contains('is-compact')) full = Math.max(full, inner.offsetHeight); return full; },
        onCompact: function (on) { head.classList.toggle('is-compact', on); },
        onMonth: function (date) { month.textContent = small.textContent = MONTHS[date.getMonth()]; L.monthDate = date; cap.textContent = pick ? pickCaption(pick) : monthCaption(date); }
      });
      el.classList.toggle('is-pick', !!pick);
      el.appendChild(head); el.appendChild(L.river.el); el.appendChild(L.river.float);
      L.cap = cap; L.pick = pick;
      L.river.start();
    },
    onState: function (state, el, ctx) {
      var L = ctx.local; if (!L.river) return;
      L.river.patch();
      if (L.monthDate && !L.pick) L.cap.textContent = monthCaption(L.monthDate);
    },
    onLeave: function (el, ctx) { if (ctx.local.river) ctx.local.river.destroy(); }
  });
  function raw(pick) { return pick.raw || {}; }

  /* ================================================================ pick mode as a sheet (stacks over Quote and Move) */

  TF.sheets.register('calendar-pick', {
    title: function (p) { return p.title || (p.sittingId || p.excludeId ? 'Move to' : 'Pick a time'); },
    tall: true,
    render: function (el, params, ctx) {
      var pick = normPick(params), L = ctx.local;
      if (L.river) L.river.destroy();
      if (params._openerKey === undefined) { var ae = document.activeElement; params._openerKey = (ae && ae.getAttribute && ae.getAttribute('data-key')) || null; }
      var month = h('h3.tf-figure.tf-figure--sm.cal-head-month'), cap = h('p.tf-figure-cap.cal-head-cap', null, pickCaption(pick));
      var head = h('header.cal-head.cal-head--sheet', null, month, cap);
      L.river = mountRiver(el, {
        pick: pick,
        onPick: function (start) {
          var res = { start: start, dayKey: R.dayKey(start), minutes: pick.minutes };
          setTimeout(function () { if (typeof params.onPick === 'function') params.onPick(start, res); ctx.close(res); }, ui.reduced() ? 0 : 180);
        },
        headHeight: function () { return head.offsetHeight; },
        onMonth: function (date) { month.textContent = MONTHS[date.getMonth()] + ' ' + date.getFullYear(); }
      });
      el.classList.add('cal-pick-body');
      el.appendChild(head); el.appendChild(L.river.el); el.appendChild(L.river.float);
      L.river.start();
    },
    onState: function (state, el, ctx) { if (ctx.local.river) ctx.local.river.patch(); },
    /* The result goes to params.onClose and params.onPick. The sheet underneath re-renders with the new time, so
       the button that opened the picker is a new node: hand focus back to it by its key. */
    onClose: function (result, params) {
      var key = params && params._openerKey; if (!key) return;
      setTimeout(function () {
        var ae = document.activeElement; if (ae && ae !== document.body && ae.isConnected && !ae.closest('.tf-sheet-layer:not(.is-open)')) return;
        var sheets = document.querySelectorAll('.tf-sheet-layer.is-open .tf-sheet'), scope = sheets.length ? sheets[sheets.length - 1] : document;
        var list = scope.querySelectorAll('[data-key]');
        for (var i = 0; i < list.length; i++) if (list[i].getAttribute('data-key') === key) { try { list[i].focus({ preventScroll: true }); } catch (e) { list[i].focus(); } return; }
      }, 80);
    }
  });
  TF.parts = TF.parts || {};
  /** pickSlot({ minutes | serviceId | sittingId, clientId?, title?, onPick(start, result) }): the calendar in pick mode, as a sheet. */
  TF.parts.pickSlot = function (o) { return TF.sheets.open('calendar-pick', o || {}); };

  /* ================================================================ Fill this day */

  function fillDate(p) {
    var st = TF.store.get(), key = (p && (p.day || p.dayKey)) || (p && p.start ? R.dayKey(p.start) : null) || st.story.fillDayKey || st.seedDay;
    return R.fromKey(String(key));
  }
  function lastMinutePrice(sv, pct) { return Math.round(sv.priceCents * (100 - pct) / 100); }
  /** After an offer goes out its card is gone: put keyboard focus on "Take it back" instead of losing it. */
  function focusOfferBack() {
    var ae = document.activeElement; if (ae && ae !== document.body && ae.isConnected && !ae.classList.contains('tf-sheet')) return;
    var btn = document.querySelector('.fill-body [data-key="offer-back"]');
    if (btn) { try { btn.focus({ preventScroll: true }); } catch (e) { btn.focus(); } }
  }
  function depositOf(cents) { var a = TF.store.get().artist; return R.deposit(cents, R.depositPct(a.plan, a.depositPct)); }
  function faces(clients, max) {
    var show = clients.slice(0, max || 6), more = clients.length - show.length;
    return h('div.fill-faces', { 'aria-hidden': 'true' }, show.map(function (c, i) { var a = ui.avatar(c, { size: 26 }); a.style.zIndex = show.length - i; return a; }), more > 0 ? h('span.fill-faces-more', null, '+' + more) : null);
  }
  function cardHead(title, sub, trail) {
    return h('div.fill-head', null, h('div.tf-grow', null, h('h3.tf-h', null, title), sub ? h('p.tf-sub.fill-head-sub', null, sub) : null), trail || null);
  }

  /** "Olivia paid first": the block is hers, the others are released. */
  function takenCard(o) {
    var plan = sel.plan(o.planId), sit = plan && sel.sitting(plan.sittings[0]), winner = sel.client(o.takenBy);
    if (!sit || !winner || sit.status === 'cancelled') return null;
    var others = o.entries.filter(function (e) { return e.clientId !== o.takenBy; }).map(function (e) { return sel.client(e.clientId).first; });
    var rest = o.kind === 'waitlist'
      ? (others.length ? others.join(' and ') + (others.length === 1 ? ' stays' : ' stay') + ' on the waitlist.' : '')
      : 'Everyone else has been told it is gone.';
    return h('div.tf-card.fill-card.fill-taken', null,
      cardHead(winner.first + ' paid first', R.money(sit.depositCents) + ' deposit is in. ' + rest, ui.status('paid', 'Filled')),
      sittingBlock({ sitting: sit, height: Math.max(72, Math.round(sit.minutes * PX * .6)), onClick: function () { TF.sheets.open('sitting', { id: sit.id }); } }));
  }
  /** An offer that is out and waiting for its first deposit. */
  function openCard(o) {
    var people = o.entries.map(function (e) { return sel.client(e.clientId); });
    var line = o.kind === 'waitlist' ? 'Each has their own price to pay. The first deposit gets the time and the others stay on the waitlist.'
      : o.discountPct + '% off for whoever books first. It closes at ' + R.fmtTime(o.start) + ' on the day.';
    return h('div.tf-card.fill-card.fill-open', null,
      cardHead('Offered to ' + o.entries.length, R.fmtDateTime(o.start) + ', ' + dur(o.minutes), ui.status('waiting', 'Waiting')),
      h('div.tf-line.tf-line--between', null, faces(people, 7),
        ui.button('Take it back', { small: true, key: 'offer-back', onClick: function () {
          var res = act('offer.withdraw', { offerId: o.id });
          if (res.ok) ui.undoPill('Offer taken back', res.undo); else ui.toast(res.error, { tone: 'attention' });
        } })),
      h('p.tf-sub.fill-note', null, line));
  }

  /** One rule for the whole sheet: a service fits the chosen free time only if it ends inside it. */
  function fitsBlock(minutes, block) { return minutes <= block.minutes; }

  /** -> { node, usable }. With no one to tick it is one quiet line, drawn after the other cards. */
  function waitlistCard(ctx, block, date) {
    var L = ctx.local, list = sel.waitlist(), start = block.start, st = TF.store.get(), t = TF.now();
    if (!list.length) return null;
    L.off = L.off || {}; L.prices = L.prices || {};
    var longest = Math.max.apply(null, list.map(function (w) { return t - w.entry.joinedAt; })) || 1;
    var rows = list.map(function (w) {
      var id = w.entry.id, why = null;
      var held = st.sittings.filter(function (s) { return s.clientId === w.client.id && (s.status === 'confirmed' || s.status === 'pending') && s.start + s.minutes * 60000 > t; });
      var sooner = held.filter(function (s) { return s.start < start; }).sort(function (x, y) { return x.start - y.start; })[0];
      if (w.entry.status !== 'waiting') why = 'Already has an offer waiting';
      else if (held.some(function (s) { return R.sameDay(s.start, date); })) why = 'Already booked this day';
      else if (sooner) why = 'Already booked sooner, ' + R.fmtDate(sooner.start);
      else if (!fitsBlock(w.minutes, block)) why = w.service.name + ' needs ' + dur(w.minutes) + ', too long for this gap';
      var fits = !why, tooLong = !fits && why.indexOf('too long') > 0;
      return { w: w, id: id, why: why, fits: fits, tooLong: tooLong, price: L.prices[id] || w.priceCents, on: fits && !L.off[id] };
    });
    if (!rows.some(function (r) { return r.fits; })) {
      var allLong = rows.every(function (r) { return r.tooLong; });
      return { usable: false, node: h('p.fill-none', null, ui.icon('clock', 16),
        h('span', null, 'No one on your waitlist ' + (allLong ? 'fits ' + dur(block.minutes) : 'can take this time') + '.')) };
    }
    var chosen = rows.filter(function (r) { return r.on; });
    var card = h('div.tf-card.fill-card.fill-wait');
    card.appendChild(cardHead('Offer to your waitlist', 'Everyone at once. The first to pay the deposit gets ' + R.fmtTime(start) + '.'));
    var listEl = h('div.fill-people');
    rows.forEach(function (r) {
      var w = r.w, c = w.client, waited = t - w.entry.joinedAt;
      var depText = h('span.fill-person-line', null, depositLine(r.price));
      var priceBtn = r.fits ? h('button.tf-chip.fill-price' + (L.editing === r.id ? '.is-open' : ''), { 'data-key': 'wl-price:' + r.id, 'aria-expanded': L.editing === r.id ? 'true' : 'false',
        'aria-label': 'Estimate for ' + c.first + ', ' + R.moneyShort(r.price) + '. Change', onclick: function () { L.editing = L.editing === r.id ? null : r.id; ctx.rerender(); } }, R.moneyShort(r.price)) : null;
      var sub = r.fits ? [h('span.fill-person-line', null, w.service.name + ', ' + dur(w.minutes)), depText] : h('span.fill-person-line', null, r.why);
      listEl.appendChild(h('div.fill-person' + (r.fits ? '' : '.is-out'), null,
        ui.avatar(c, { size: 48, ring: { value: Math.max(.12, waited / longest), label: 'on the waitlist since ' + R.fmtDate(w.entry.joinedAt) }, key: 'wl:' + r.id }),
        h('div.fill-person-main', null, h('span.fill-person-name', null, c.name), h('span.fill-person-sub', null, sub)),
        priceBtn,
        r.fits ? ui.check({ checked: r.on, label: 'Offer it to ' + c.first, key: 'wl-check:' + r.id, onChange: function (v) { L.off[r.id] = !v; ctx.rerender(); } }) : null));
      if (r.fits && L.editing === r.id) {
        var lo = Math.max(5000, Math.round(w.priceCents * .5 / 5000) * 5000), hi = Math.round(w.priceCents * 1.5 / 5000) * 5000;
        listEl.appendChild(h('div.fill-person-edit', null, ui.fillBar({ value: r.price, min: lo, max: hi, step: 5000, slim: true, label: c.first + '’s estimate', format: R.moneyShort, key: 'wl-bar:' + r.id,
          onInput: function (v) { L.prices[r.id] = v; priceBtn.textContent = R.moneyShort(v); depText.textContent = depositLine(v); },
          onChange: function (v) { L.prices[r.id] = v; ctx.rerender(); } })));
      }
    });
    card.appendChild(listEl);
    var n = chosen.length;
    card.appendChild(ui.slideBar({ label: n ? 'Slide to offer to ' + n : 'Tick someone to offer it', doneLabel: 'Offered', disabled: !n, key: 'slide-waitlist',
      hint: n ? 'They get a link to pay the deposit. No one is charged until they take it.' : null,
      undo: function (res) { return 'Offered to ' + res.count + ' on your waitlist'; }, after: focusOfferBack,
      onConfirm: function () { return act('offer.waitlist', { start: start, entries: chosen.map(function (r) { return { waitlistId: r.id, priceCents: r.price }; }) }); } }));
    return { usable: true, node: card };
  }
  function depositLine(price) { return 'Deposit ' + R.moneyShort(depositOf(price)); }

  function requestsCard(start, date, dayKey, block) {
    var cards = sel.postcards().slice(0, 3);
    if (!cards.length) return null;
    return h('div.tf-card.fill-card.fill-requests', null,
      cardHead('Quote a request for this day', 'Opens the quote with ' + R.fmtDate(date) + ' already chosen.'),
      h('div.tf-hscroll.fill-postcards', { 'data-keep-scroll': 'fill-requests' }, cards.map(function (pc) {
        var fitsHere = pc.service && block && pc.service.minutes <= block.minutes;
        return ui.postcard({ photo: pc.photo, hue: pc.client.hue, name: pc.client.first, sub: (pc.request.size || 'Tattoo') + ', ' + lower(pc.request.when || 'flexible'), mini: true, lapsed: pc.lapsed,
          tag: pc.lapsed ? 'Lapsed' : null, key: 'fill-req:' + pc.request.id, label: 'Quote ' + pc.client.first + ' for ' + R.fmtDate(date),
          onClick: function () { TF.sheets.open('quote', { requestId: pc.request.id, day: dayKey, start: fitsHere ? start : undefined }); } });
      })));
  }

  function lastMinuteCard(ctx, block, date) {
    var L = ctx.local, st = TF.store.get(), start = block.start, people = sel.lastMinuteAudience(block.start);
    var options = st.artist.services.filter(function (sv) { return sv.priceCents > 0 && !(sv.sittings > 1) && fitsBlock(sv.minutes, block); });
    if (!people.length || !options.length) return null;
    var sv = options.filter(function (x) { return x.id === L.serviceId; })[0];
    if (!sv) { sv = options.slice().sort(function (a, b) { return (a.sittings > 1) - (b.sittings > 1) || b.minutes - a.minutes; })[0]; L.serviceId = sv.id; }
    if (L.pct == null) L.pct = 15;
    var n = people.length;

    var notifBody = h('span'), priceNow = h('span.tf-num'), dep = h('span.tf-num'), saveText = h('span.tf-num');
    function paint(pct) {
      var price = lastMinutePrice(sv, pct);
      notifBody.textContent = R.fmtDate(start) + ' at ' + R.fmtTime(start) + ' just opened. ' + sv.name + ', ' + R.moneyShort(price) + ' instead of ' + R.moneyShort(sv.priceCents) + '. First to book gets it.';
      priceNow.textContent = R.money(price); dep.textContent = R.money(depositOf(price)); saveText.textContent = R.money(sv.priceCents - price);
    }
    paint(L.pct);
    var card = h('div.tf-card.fill-card.fill-last');
    card.appendChild(cardHead('Last-minute offer', 'A lower price for this time only, sent to clients with nothing booked.'));
    if (options.length > 1) card.appendChild(ui.chips({ label: 'What to offer', key: 'lm-service', value: sv.id,
      options: options.map(function (x) { return { value: x.id, label: x.name, sub: dur(x.minutes) }; }),
      onChange: function (v) { L.serviceId = v; ctx.rerender(); } }));
    card.appendChild(h('p.tf-over', null, 'Discount'));
    card.appendChild(ui.fillBar({ value: L.pct, min: 5, max: 40, step: 5, steps: true, label: 'Discount', hideLabel: true, format: function (v) { return v + '% off'; }, key: 'lm-pct',
      onInput: function (v) { L.pct = v; paint(v); }, onChange: function (v) { L.pct = v; paint(v); } }));
    card.appendChild(h('div.fill-lock', { 'data-wall': st.artist.wallpaper, 'aria-label': 'What they will see' },
      h('div.tf-wall', { 'aria-hidden': 'true' }, h('i.tf-glow.g1'), h('i.tf-glow.g2'), h('div.tf-wall-scrim')),
      h('span.fill-lock-over', null, 'On their lock screen'),
      ui.notif({ title: st.artist.business, body: notifBody, time: 'now' })));
    card.appendChild(h('div.fill-lines', null,
      ui.kv('They pay', h('span', null, h('span.tf-strike.tf-dim', null, R.money(sv.priceCents)), ' ', priceNow)),
      ui.kv('You give up', saveText),
      ui.kv('Deposit to hold it', dep)));
    card.appendChild(h('div.tf-line.fill-audience', null, faces(people, 6), h('span.tf-sub', null, 'Goes to ' + R.plural(n, 'past client') + ' with nothing booked')));
    card.appendChild(ui.slideBar({ label: 'Slide to send to ' + n, doneLabel: 'Sent', key: 'slide-lastminute',
      undo: function (res) { return 'Last-minute offer sent to ' + res.count; }, after: focusOfferBack,
      onConfirm: function () { return act('offer.lastminute', { start: start, serviceId: sv.id, discountPct: L.pct }); } }));
    return card;
  }

  TF.sheets.register('fill-day', {
    title: function (p) { return 'Fill ' + R.fmtDate(fillDate(p)); },
    tall: true,
    render: function (el, params, ctx) {
      var L = ctx.local, st = TF.store.get(), date = fillDate(params), d = sel.day(date);
      var fill = d.fill || { freeMinutes: 0, worthCents: 0, blocks: [] };
      var blocks = fill.blocks.filter(function (b) { return b.minutes >= 60; });
      var past = +R.addDays(d.date, 1) <= TF.now();
      var open = d.offers, taken = st.offers.filter(function (o) { return o.status === 'taken' && R.sameDay(o.start, date); });
      el.classList.add('fill-body');

      /* Which free time we are filling: the one chosen (tapped, or picked on the chip), else the longest. The
         choice itself is never overwritten: while an offer is out its block is gone, and Undo brings it back. */
      if (L.start == null && params.start != null) L.start = +params.start;
      var block = blocks.filter(function (b) { return L.start != null && L.start >= b.start && L.start < +R.at(date, b.endMin); })[0];
      if (!block && blocks.length) block = blocks.slice().sort(function (a, b) { return b.minutes - a.minutes; })[0];

      var usable = !past && block, wait = usable && !open.length ? waitlistCard(ctx, block, date) : null;
      /* the best way to fill it opens ready to go; the others wait as one line each, so there is one slide on screen */
      var waysList = [];
      if (wait && wait.usable) waysList.push({ id: 'wait', title: 'Offer to your waitlist', node: wait.node });
      if (usable) waysList.push({ id: 'req', title: 'Quote a request for this day', node: requestsCard(block.start, date, d.dayKey, block) });
      if (usable && !open.length) waysList.push({ id: 'last', title: 'Send a last-minute offer', node: lastMinuteCard(ctx, block, date) });
      waysList = waysList.filter(function (w) { return w.node; });
      var way = waysList.filter(function (w) { return w.id === L.way; })[0] || waysList[0];
      var cards = waysList.map(function (w) {
        if (w === way) return w.node;
        return h('button.tf-card.fill-way', { 'data-key': 'fill-way:' + w.id, 'aria-expanded': 'false', onclick: function () { L.way = w.id; ctx.rerender(); } }, h('span.tf-grow', null, 'Or: ' + w.title.charAt(0).toLowerCase() + w.title.slice(1)), ui.icon('down', 18));
      });

      var free = fill.freeMinutes, ways = cards.length;
      var caption = past ? 'This day has been and gone.'
        : !d.open ? 'Not a working day.'
        : !free ? (taken.length ? 'Nothing left to fill. Nicely done.' : open.length ? 'The free time is on offer.' : 'Nothing left to fill on this day.')
        : dur(free) + ' free' + (open.length ? ', with one offer out.' : !blocks.length ? ', too short to offer.'
          : ways ? '. ' + ['', 'One way', 'Two ways', 'Three ways'][ways] + ' to fill it.' : '.');
      el.appendChild(ui.figure(free ? [ui.money(fill.worthCents, { key: 'fill-worth:' + d.dayKey, short: true }), h('span.fill-figure-unit', null, ' open')] : (past || !d.open ? 'Closed' : 'Full'), caption));

      taken.forEach(function (o) { var c = takenCard(o); if (c) el.appendChild(c); });
      open.forEach(function (o) { el.appendChild(openCard(o)); });
      if (!usable) return;

      if (blocks.length > 1) {
        el.appendChild(h('div.fill-which', null, h('span.tf-over', null, 'Which time'),
          ui.chips({ label: 'Which time', key: 'fill-block', value: block.start,
            options: blocks.map(function (b) { return { value: b.start, label: R.fmtTime(b.start), sub: dur(b.minutes) + ', ' + R.moneyShort(b.worthCents) }; }),
            onChange: function (v) { L.start = v; L.serviceId = null; L.editing = null; ctx.rerender(); } })));
      } else if (!open.length) el.appendChild(h('p.fill-range', null, ui.icon('clock', 16),
        (taken.length ? 'Still free: ' : '') + R.fmtTime(block.startMin) + ' to ' + R.fmtTime(block.endMin)));

      cards.forEach(function (c) { el.appendChild(c); });
      if (wait && !wait.usable) el.appendChild(wait.node);
      if (!cards.length && !wait) el.appendChild(ui.notice('No one to offer it to yet', 'Your waitlist is empty and there are no open requests. Clients can ask to hear about earlier times from their booking.'));
      else if (open.length) el.appendChild(h('p.tf-sub.fill-note', null, 'Take the offer back to send a different one.'));
    }
  });
})();
