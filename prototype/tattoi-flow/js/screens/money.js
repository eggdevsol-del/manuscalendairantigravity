/* Tattoi Flow: Money.
   The week figure, the money river (8 weeks earned, 8 weeks booked), the fact row, what is still to collect,
   recent payments with their detail sheet (split bar and slide to refund) and the plan card.
   Also exports TF.parts.planCard(o) for Settings: o = { title: false to leave out the heading, key: prefix }. */
(function () {
  'use strict';
  var TF = window.TF, ui = TF.ui, h = ui.h, R = TF.rules;
  var NS = 'http://www.w3.org/2000/svg', DAY = 86400000, uid = 0;

  function sv(tag, attrs) {
    var e = document.createElementNS(NS, tag), k, i;
    for (k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]);
    for (i = 2; i < arguments.length; i++) if (arguments[i]) e.appendChild(arguments[i]);
    return e;
  }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function f1(n) { return Math.round(n * 10) / 10; }
  /** "Today 10:00 am" or "Thu 14 Jan, 10:00 am" */
  function dayTime(d, now) { var day = R.fmtDay(d, now); return day + (/^To/.test(day) ? ' ' : ', ') + R.fmtTime(new Date(d)); }
  function planLabel(id) { return (R.PLANS[id] || R.PLANS.free).label; }
  function feeText(id) { var p = R.PLANS[id] || R.PLANS.free; return Math.round(p.feeRate * 1000) / 10 + '%'; }
  /** "2% plan fee" or "no plan fee" */
  function planFee(id) { return (R.PLANS[id] || R.PLANS.free).feeRate ? feeText(id) + ' plan fee' : 'no plan fee'; }
  /** A confirmed sitting whose end time has passed but which has not been finished yet. */
  function overdue(s, now) { return s.status === 'confirmed' && s.start + s.minutes * 60000 < now; }
  /** Net money still to come from confirmed sittings that start in [a, b): the same rule as the week list. */
  function bookedNet(a, b) {
    var st = TF.store.get(), sum = 0;
    st.sittings.forEach(function (s) {
      if (s.start < a || s.start >= b || s.status !== 'confirmed') return;
      var left = TF.sel.remaining(s);
      if (left > 0) sum += R.payment(left, st.artist.plan).netCents;
    });
    return sum;
  }
  /** Draw a screen or sheet again by hand (for onState), keeping its scroll and the focused control. */
  function redraw(el, draw) {
    var top = el.scrollTop, act = document.activeElement, key = act && el.contains(act) && act.getAttribute ? act.getAttribute('data-key') : null;
    ui.clear(el); draw(); el.scrollTop = top;
    if (key) { var n = el.querySelector('[data-key="' + String(key).replace(/"/g, '') + '"]'); if (n && n.focus) { try { n.focus({ preventScroll: true }); } catch (e) { /* not focusable */ } } }
  }
  /** A slide bar drawn already confirmed: fill across, tick showing, nothing left to drag. */
  function tickedSlide(o) {
    var w = ui.slideBar(o), s = w.classList.contains('tf-slide') ? w : w.querySelector('.tf-slide'), t = s && s.querySelector('.tf-slide-thumb');
    if (s) { s.classList.add('is-done'); s.style.setProperty('--k', 1); s.style.setProperty('--x', '999px'); }
    if (t) t.disabled = true;
    return w;
  }
  /* coming back from a thread opened with Message: return to where the artist was */
  var cameFrom = '', ret = { to: null, top: 0 };
  window.addEventListener('hashchange', function (e) { cameFrom = String(e.oldURL || '').split('#')[1] || ''; });

  /* ================================================================== the money river
     One band whose thickness is the week's money. Left of the today line it is solid (earned, net); right of it
     hatched (booked, still to come). The chosen week is drawn in the accent. Drag, tap or use the arrow keys. */
  function curve(pts) {
    var d = '', i, p0, p1, p2, p3;
    for (i = 0; i < pts.length - 1; i++) {
      p0 = pts[i - 1] || pts[i]; p1 = pts[i]; p2 = pts[i + 1]; p3 = pts[i + 2] || p2;
      d += 'C' + f1(p1[0] + (p2[0] - p0[0]) / 6) + ' ' + f1(p1[1] + (p2[1] - p0[1]) / 6) + ' ' +
        f1(p2[0] - (p3[0] - p1[0]) / 6) + ' ' + f1(p2[1] - (p3[1] - p1[1]) / 6) + ' ' + f1(p2[0]) + ' ' + f1(p2[1]);
    }
    return d;
  }
  function weekTotal(w) { return Math.max(0, w.earnedCents) + Math.max(0, w.bookedCents); }
  function weekSpoken(w) {
    var bits = [w.label];
    if (w.offset <= 0) bits.push(R.money(w.earnedCents) + ' earned');
    if (w.offset >= 0) bits.push(R.money(w.bookedCents) + ' booked');
    return bits.join(', ');
  }

  function river(o) {
    var weeks = o.weeks, n = weeks.length, first = weeks[0].offset, cur = clamp(o.offset, first, weeks[n - 1].offset);
    var H = 182, MID = 78, AXIS = 154, PAD = 10, id = 'mr' + (++uid), cw = 0, moving = [], drag = false, touch = null, lastW = 0;
    var wrap = h('div.money-river', { role: 'slider', tabindex: '0', 'data-key': 'river', 'aria-label': 'Week on the money river',
      'aria-orientation': 'horizontal', 'aria-valuemin': first, 'aria-valuemax': weeks[n - 1].offset });

    function place() {
      var x = (cur - first) * cw;
      moving.forEach(function (m) { m.style.transform = 'translateX(' + f1(x) + 'px)'; });
      wrap.setAttribute('aria-valuenow', cur);
      wrap.setAttribute('aria-valuetext', weekSpoken(weeks[cur - first]));
    }
    function draw(animate) {
      var W = Math.round(wrap.clientWidth) || 400, i, w, t, x, cy;
      lastW = W; cw = (W - PAD * 2) / n; moving = [];
      ui.clear(wrap);
      var vmax = Math.max.apply(null, weeks.map(weekTotal)) || 1, top = [], bot = [], sheenB = [];
      for (i = -1; i <= n; i++) {
        w = weeks[clamp(i, 0, n - 1)];
        t = 7 + 90 * weekTotal(w) / vmax; if (i < 0 || i >= n) t = 7 + (t - 7) * 0.8;
        x = PAD + (i + 0.5) * cw; cy = MID + 5.5 * Math.sin(i * 0.72 + 0.5);
        top.push([x, cy - t * 0.54]); bot.push([x, cy + t * 0.46]); sheenB.push([x, cy - t * 0.54 + Math.max(2.5, t * 0.34)]);
      }
      var p = function (a) { return f1(a[0]) + ' ' + f1(a[1]); };
      var topD = 'M' + p(top[0]) + curve(top), botD = 'M' + p(bot[0]) + curve(bot);
      var band = topD + 'L' + p(bot[bot.length - 1]) + curve(bot.slice().reverse()) + 'Z';
      var sheen = topD + 'L' + p(sheenB[sheenB.length - 1]) + curve(sheenB.slice().reverse()) + 'Z';
      /* today sits on the centre of the current week, so the line, the week tick and the thumb share one x */
      var tx = f1(PAD + (-first + 0.5) * cw);

      var svg = sv('svg', { 'class': 'money-river-svg', viewBox: '0 0 ' + W + ' ' + H, width: W, height: H, 'aria-hidden': 'true', focusable: 'false' });
      var hatch = function (pid, cls) {
        var pt = sv('pattern', { id: pid, patternUnits: 'userSpaceOnUse', width: 8, height: 8, patternTransform: 'rotate(-45)' },
          sv('rect', { 'class': cls + '-base', width: 8, height: 8 }), sv('rect', { 'class': cls + '-line', width: 3, height: 8 }));
        if (!ui.reduced()) pt.appendChild(sv('animateTransform', { attributeName: 'patternTransform', type: 'translate', additive: 'sum', from: '0 0', to: '8 0', dur: '3.2s', repeatCount: 'indefinite' }));
        return pt;
      };
      var selRect = sv('rect', { 'class': 'money-river-move', x: PAD + 1.5, y: 0, width: f1(cw - 3), height: H });
      var selBox = sv('rect', { 'class': 'money-river-selbox money-river-move', x: PAD + 1.5, y: 0, width: f1(cw - 3), height: H });
      var defs = sv('defs', null,
        sv('linearGradient', { id: id + 'g', x1: 0, y1: 0, x2: 0, y2: 1 }, sv('stop', { offset: '0', 'class': 'money-river-g1' }), sv('stop', { offset: '1', 'class': 'money-river-g2' })),
        sv('filter', { id: id + 'b', x: '-10%', y: '-60%', width: '120%', height: '220%' }, sv('feGaussianBlur', { stdDeviation: 11 })),
        hatch(id + 'h', 'money-river-hatch'), hatch(id + 'hs', 'money-river-hatchsel'),
        sv('clipPath', { id: id + 'p' }, sv('rect', { x: -50, y: 0, width: tx + 50, height: H })),
        sv('clipPath', { id: id + 'f' }, sv('rect', { x: tx, y: 0, width: W - tx + 50, height: H })),
        sv('clipPath', { id: id + 's' }, selRect),
        sv('clipPath', { id: id + 'd' }, sv('path', { d: band })));
      svg.appendChild(defs);
      moving.push(selRect, selBox);

      var col = sv('rect', { 'class': 'money-river-col money-river-move', x: PAD + 1.5, y: 20, width: f1(cw - 3), height: AXIS - 20 + 8, rx: 9 });
      svg.appendChild(col); moving.push(col);

      /* the today line, under the band so the chosen week sits clean on top of it */
      var today = sv('g', { 'class': 'money-river-today' }, sv('line', { x1: tx, y1: 19, x2: tx, y2: AXIS - 6 }));
      var tl = sv('text', { x: tx, y: 12, 'text-anchor': 'middle' }); tl.textContent = 'Today'; today.appendChild(tl);
      svg.appendChild(today);

      var u = function (s) { return 'url(#' + id + s + ')'; };
      var flow = sv('g', { 'class': 'money-river-flow' + (animate ? ' is-in' : '') },
        sv('path', { d: band, 'class': 'money-river-glow', filter: u('b') }),
        sv('g', { 'clip-path': u('p') }, sv('path', { d: band, fill: u('g') }), sv('path', { d: sheen, 'class': 'money-river-sheen' }), sv('path', { d: topD, 'class': 'money-river-rim' })),
        sv('g', { 'clip-path': u('f') }, sv('path', { d: band, fill: u('h') }), sv('path', { d: topD, 'class': 'money-river-edge' }), sv('path', { d: botD, 'class': 'money-river-edge' })),
        sv('g', { 'clip-path': u('s') },
          sv('g', { 'clip-path': u('p') }, sv('path', { d: band, 'class': 'money-river-sel' })),
          sv('g', { 'clip-path': u('f') }, sv('path', { d: band, 'class': 'money-river-selbase' }), sv('path', { d: band, fill: u('hs') })),
          sv('path', { d: band, 'class': 'money-river-selrim' })),
        sv('g', { 'clip-path': u('d') }, selBox));
      svg.appendChild(flow);

      /* week ticks and month names */
      var axis = sv('g', { 'class': 'money-river-axis' }), lastMonth = null, lastLabelX = -99;
      for (i = 0; i < n; i++) {
        x = PAD + (i + 0.5) * cw;
        axis.appendChild(sv('circle', { cx: f1(x), cy: AXIS, r: 1.6, 'class': i > -first ? 'is-ahead' : null }));
        var mon = R.fmtDate(R.addDays(weeks[i].start, 3)).split(' ')[2];
        if (mon !== lastMonth) {
          var lx = Math.max(PAD + i * cw + 3, 12, lastLabelX + 34);
          if (lx < W - 26) { var tEl = sv('text', { x: f1(lx), y: AXIS + 21 }); tEl.textContent = mon; axis.appendChild(tEl); lastLabelX = lx; }
          lastMonth = mon;
        }
      }
      svg.appendChild(axis);

      var thumb = sv('g', { 'class': 'money-river-move' }, sv('circle', { 'class': 'money-river-thumb-ring', cx: f1(PAD + cw / 2), cy: AXIS, r: 9 }), sv('circle', { 'class': 'money-river-thumb', cx: f1(PAD + cw / 2), cy: AXIS, r: 6 }));
      svg.appendChild(thumb); moving.push(thumb);

      wrap.appendChild(svg);
      place();
    }

    function select(off, quiet) {
      off = clamp(off, first, weeks[n - 1].offset);
      if (off === cur) return;
      cur = off; place();
      if (!quiet && o.onSelect) o.onSelect(cur);
    }
    function pick(clientX) {
      var r = wrap.getBoundingClientRect(); if (!r.width) return;
      select(first + clamp(Math.floor((clientX - r.left - PAD) / (r.width - PAD * 2) * n), 0, n - 1));
    }
    function start(e) {
      drag = true; wrap.classList.add('is-scrubbing');
      try { wrap.setPointerCapture(e.pointerId); } catch (x) { /* older engines */ }
    }
    function stop() { touch = null; if (!drag) return; drag = false; wrap.classList.remove('is-scrubbing'); }
    wrap.addEventListener('pointerdown', function (e) {
      if (e.button) return;
      /* a finger may be starting a page scroll: wait until it is clearly a sideways drag, or a tap */
      if (e.pointerType === 'touch') { touch = { id: e.pointerId, x: e.clientX, y: e.clientY }; return; }
      start(e); pick(e.clientX);
    });
    wrap.addEventListener('pointermove', function (e) {
      if (touch && e.pointerId === touch.id && !drag) {
        var dx = Math.abs(e.clientX - touch.x), dy = Math.abs(e.clientY - touch.y);
        if (dx > 8 && dx > dy) start(e); else if (dy > 8) touch = null;
      }
      if (drag) pick(e.clientX);
    });
    wrap.addEventListener('pointerup', function (e) {
      if (touch && e.pointerId === touch.id && !drag && Math.abs(e.clientX - touch.x) < 8 && Math.abs(e.clientY - touch.y) < 8) pick(e.clientX);
      stop();
    });
    wrap.addEventListener('pointercancel', stop);
    wrap.addEventListener('keydown', function (e) {
      var d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 4, PageDown: -4 }[e.key];
      if (d) select(cur + d); else if (e.key === 'Home') select(first); else if (e.key === 'End') select(weeks[n - 1].offset); else return;
      e.preventDefault();
    });

    draw(o.animate);
    if (window.ResizeObserver) new ResizeObserver(function () { var w = Math.round(wrap.clientWidth); if (w && w !== lastW) draw(false); }).observe(wrap);
    wrap.select = function (off) { select(off, true); };
    return wrap;
  }

  /* ================================================================== rows */
  function payState(p, now) {
    if (p.type === 'refund') return { tone: 'attention', text: 'Sent back' };
    if (p.refundedAt) return { tone: 'attention', text: 'Refunded' };
    if (p.method === 'cash') return { tone: 'paid', text: 'Cash' };
    if (p.payoutAt && p.payoutAt > now) return { tone: 'waiting', text: 'Lands ' + R.fmtDate(p.payoutAt), node: [h('span.money-w', null, 'Lands '), R.fmtDate(p.payoutAt)] };
    return { tone: 'paid', text: 'Paid out' };
  }
  function payName(p) { return p.label || (p.type === 'deposit' ? 'Deposit' : p.type === 'refund' ? 'Refund' : 'Balance'); }
  function amount(text, tone, sub, struck) {
    return h('span.money-amt', null, h('b.tf-num' + (struck ? '.tf-strike' : ''), null, text), h('span.money-amt-sub', null, tone ? h('i.tf-dot.tf-dot--' + tone) : null, h('span', null, sub)));
  }
  function payRow(p, now) {
    var c = TF.sel.client(p.clientId) || { name: 'Client', hue: 260 }, s = payState(p, now);
    return ui.row({
      lead: ui.avatar(c, { size: 40 }), title: c.name, sub: payName(p),
      trail: amount(R.money(p.netCents), s.tone, s.node || s.text, !!p.refundedAt),
      key: 'pay:' + p.id, label: c.name + ', ' + payName(p) + ', ' + R.money(p.netCents) + ' to you, ' + s.text,
      onClick: function () { TF.sheets.open('payment', { id: p.id }); }
    });
  }
  /** Payment rows under small day lines ("Yesterday", "Fri 11 Dec"). */
  function payList(pays, now) {
    var out = [], last = null;
    pays.forEach(function (p) {
      var k = R.dayKey(p.at);
      if (k !== last) { out.push(h('p.money-day', null, R.fmtDay(p.at, now))); last = k; }
      out.push(payRow(p, now));
    });
    return h('div.money-list', null, out);
  }
  function sittingRow(s, now) {
    var c = TF.sel.client(s.clientId) || { name: 'Client', hue: 260 }, pending = s.status === 'pending', left = TF.sel.remaining(s);
    var what = s.serviceName + (s.total > 1 ? ', ' + s.index + ' of ' + s.total : ''), late = overdue(s, now);
    var day = R.fmtDay(s.start, now), time = R.fmtTime(new Date(s.start));
    var when = late ? 'Ready to finish' : pending ? day : day === 'Today' ? day + ' ' + time : [day, h('span.money-w', null, (day === 'Tomorrow' ? ' ' : ', ') + time)];
    return ui.row({
      lead: ui.avatar(c, { size: 44 }),
      title: c.name, sub: pending ? 'Quote not paid yet' : what,
      trail: amount(R.money(pending ? s.priceCents : left), pending || late ? 'waiting' : null, when),
      key: 'sit:' + s.id, label: c.name + ', ' + (pending ? 'quote not paid yet, ' : '') + what + ', ' + dayTime(s.start, now) + (late ? ', ready to finish' : ''),
      onClick: function () { TF.sheets.open('sitting', { id: s.id }); }
    });
  }
  function section(title, trail, body, attrs) {
    return h('section.money-section', attrs || null, h('div.tf-section-head.money-section-head', null, h('h2.tf-over', null, title), trail ? h('span.tf-num', null, trail) : null), body);
  }
  function showAll(label, key, fn) { return h('div.money-more', null, ui.button(label, { kind: 'quiet', small: true, key: key, onClick: fn })); }

  /* ================================================================== the screen */
  var moneyScreen = {
    roles: ['artist'],
    /* a store change redraws the screen, except while a slide is showing its tick */
    onState: function (state, el, ctx) { if (!ctx.local.hold) redraw(el, function () { moneyScreen.render(el, ctx.params, ctx); }); },
    render: function (el, params, ctx) {
      var L = ctx.local, now = TF.now(), st = TF.store.get(), plan = st.artist.plan;
      var weeks = TF.sel.river(), facts = TF.sel.moneyFacts(), first = weeks[0].offset;
      /* booked money by the list's rule: a confirmed sitting counts until it is finished, cancelled or a no-show */
      weeks.forEach(function (w) { w.bookedCents = w.offset >= 0 ? bookedNet(w.start, +R.addDays(w.start, 7)) : 0; });
      var aheadCents = weeks.reduce(function (sum, w) { return sum + w.bookedCents; }, 0), aheadEnd = R.addDays(weeks[weeks.length - 1].start, 6);
      if (L.week == null) L.week = 0;
      L.week = clamp(L.week, first, weeks[weeks.length - 1].offset);

      function info(off) {
        var w = TF.sel.weekMoney(weeks[off - first].start + R.HOUR), bookedCents = weeks[off - first].bookedCents;
        var coming = off < 0 ? [] : TF.sel.sittingsBetween(w.start, w.end).filter(function (s) {
          return (s.status === 'confirmed' && TF.sel.remaining(s) > 0) || (s.status === 'pending' && s.start + s.minutes * 60000 >= now);
        });
        var booked = coming.filter(function (s) { return s.status === 'confirmed'; }).length, quoted = coming.length - booked;
        var o = { off: off, w: w, coming: coming, booked: booked, quoted: quoted, bookedCents: bookedCents };
        if (off > 0) {
          o.over = w.label; o.cents = bookedCents;
          o.cap = booked ? (quoted ? R.plural(booked, 'sitting') + ' booked, ' + quoted + ' more on a quote' : 'Booked. ' + R.plural(booked, 'sitting') + ' still to come')
            : (quoted ? 'Nothing confirmed yet. ' + R.plural(quoted, 'sitting') + ' on a quote' : 'Nothing booked yet');
        } else if (off === 0) {
          o.over = 'Received this week, after fees'; o.cents = w.netCents;
          o.cap = facts.nextPayoutAt ? R.money(facts.nextPayoutCents) + ' pays out ' + R.fmtDate(facts.nextPayoutAt) + (facts.nextPayoutCents > w.netCents ? ', with last week' : '')
            : (bookedCents ? R.money(bookedCents) + ' still to come this week' : 'Nothing has come in yet');
        } else {
          o.over = w.label; o.cents = w.netCents;
          o.cap = !w.payments.length ? 'No payments that week'
            : w.landsAt ? R.money(w.landsCents) + ' pays out ' + R.fmtDate(w.landsAt)
            : 'Earned from ' + R.plural(w.payments.length, 'payment') + '. Paid out';
        }
        return o;
      }

      /* the list that follows the river */
      function weekSection(i) {
        var w = i.w, card = h('div.tf-card.money-card'), title, trail = null, key = 'all:' + i.off, open = L.open === key, limit = 4;
        function sittings() {
          var list = open ? i.coming : i.coming.slice(0, limit);
          card.appendChild(h('div.money-list', null, list.map(function (s) { return sittingRow(s, now); })));
          if (i.coming.length > limit) card.appendChild(showAll(open ? 'Show fewer' : 'Show all ' + i.coming.length, key, function () { L.open = open ? null : key; update(); }));
          if (i.bookedCents) card.appendChild(h('p.money-note', null, R.money(i.bookedCents) + ' to you ' + (R.PLANS[plan].feeRate ? 'after the ' + feeText(plan) + ' plan fee' : 'with no plan fee on ' + planLabel(plan))));
        }
        if (i.off < 0) {
          title = 'Paid in, ' + w.label.charAt(0).toLowerCase() + w.label.slice(1);
          trail = w.payments.length ? R.plural(w.payments.length, 'payment') : null;
          if (!w.payments.length) card.appendChild(h('p.tf-sub', null, 'Nothing came in that week.'));
          else {
            card.appendChild(payList(open ? w.payments : w.payments.slice(0, limit), now));
            if (w.payments.length > limit) card.appendChild(showAll(open ? 'Show fewer' : 'Show all ' + w.payments.length, key, function () { L.open = open ? null : key; update(); }));
            if (w.artistFeeCents > 0) card.appendChild(h('p.money-note', null, R.money(w.netCents) + ' to you after ' + R.money(w.artistFeeCents) + ' in plan fees'));
          }
        } else {
          title = i.off === 0 ? 'Still to come this week' : w.label;
          trail = [i.booked ? i.booked + ' booked' : null, i.quoted ? i.quoted + ' on a quote' : null].filter(Boolean).join(', ') || null;
          if (i.coming.length) sittings();
          else card.appendChild(h('div.money-empty', null,
            h('p.tf-sub', null, i.off === 0 ? 'Nothing else is booked this week.' : 'Nothing is booked for this week yet.'),
            ui.button('Open calendar', { small: true, icon: 'calendar', key: 'open-cal', onClick: function () { TF.router.go('calendar'); } })));
        }
        return section(title, trail, card);
      }

      var first0 = info(L.week);
      var over = h('p.tf-over', null, first0.over);
      var fig = ui.money(first0.cents, { short: true, key: 'money-figure' });
      var figure = h('h1.tf-figure.money-figure', null, fig);
      var cap = h('p.tf-figure-cap', null, first0.cap);
      var back = ui.button('This week', { small: true, key: 'this-week', onClick: function () { L.week = 0; L.open = null; riv.select(0); update(); riv.focus({ preventScroll: true }); } });
      var weekBox = h('div.money-week');

      function update() {
        var i = info(L.week);
        over.textContent = i.over; cap.textContent = i.cap;
        fig.setMoney(i.cents);
        figure.classList.toggle('is-long', R.moneyShort(i.cents).length > 9);
        back.hidden = L.week === 0;
        ui.clear(weekBox); weekBox.appendChild(weekSection(i));
      }

      var riv = river({ weeks: weeks, offset: L.week, animate: !L.drawn, onSelect: function (off) { L.week = off; L.open = null; update(); } });
      L.drawn = true;

      el.appendChild(ui.topBar({ back: true, title: 'Money', align: 'left' }));
      el.appendChild(h('div.money-head', null, over, figure, cap));
      el.appendChild(riv);
      el.appendChild(h('div.money-legend', null,
        h('span.money-key', null, h('i.money-key-solid'), 'Earned'),
        h('span.money-key', null, h('i.money-key-hatch'), 'Booked'),
        h('span.tf-grow'), back));

      /* fact row */
      var collect = TF.sel.toCollect();
      var fact = function (label, value, sub) { return h('div.money-fact', null, h('span.money-fact-label', null, label), h('b.money-fact-value.tf-num', null, value), h('span.money-fact-sub', null, sub)); };
      el.appendChild(h('div.tf-card.money-facts', { role: 'group', 'aria-label': 'Money at a glance' },
        fact('Ready to pay out', ui.money(facts.readyCents, { short: true, key: 'money-ready' }), facts.nextPayoutAt ? [h('i.tf-dot.tf-dot--paid'), R.fmtDate(facts.nextPayoutAt)] : 'Nothing waiting'),
        fact('Still to collect', ui.money(facts.collectCents, { short: true, key: 'money-collect' }), collect.length ? [h('i.tf-dot.tf-dot--waiting'), R.plural(collect.length, 'client')] : [h('i.tf-dot.tf-dot--paid'), 'All paid']),
        fact('Booked ahead', ui.money(aheadCents, { short: true, key: 'money-ahead' }), [h('i.money-key-hatch'), 'to ' + R.fmtDate(aheadEnd).slice(4)])));

      el.appendChild(weekBox);
      update();

      /* still to collect */
      var cc = h('div.tf-card.money-card');
      if (!collect.length) cc.appendChild(ui.status('paid', 'Nothing to collect. Every finished sitting is paid.'));
      collect.forEach(function (x) {
        var s = x.sitting, c = x.client, t = x.tracker || {};
        var seen = t.seenAt ? R.fmtDay(t.seenAt, now) : '';
        if (/^(Today|Yesterday|Tomorrow)$/.test(seen)) seen = seen.toLowerCase();
        var state = t.step >= 2 ? 'Seen ' + seen + ', not paid'
          : t.step === 1 ? 'Link sent ' + R.fmtAgo(t.sentAt, now) + ', not opened' : 'No link sent yet';
        cc.appendChild(h('div.money-owed', null,
          ui.row({ lead: ui.avatar(c, { size: 40 }), title: c.name, sub: s.serviceName + ' · ' + R.fmtDay(s.start, now),
            trail: amount(R.money(x.remainingCents), 'waiting', 'Owing'), key: 'owed:' + s.id, label: c.name + ' owes ' + R.money(x.remainingCents) + '. Open the sitting',
            onClick: function () { TF.sheets.open('sitting', { id: s.id }); } }),
          h('p.money-owed-state', null, ui.icon(t.step >= 2 ? 'eye' : 'link', 16), state),
          L.cash === s.id ? h('div.money-cash', null,
            h('p.money-pay-note', null, 'Cash goes straight to you, with no fees. This closes ' + c.first + '\u2019s balance.'),
            ui.slideBar({ label: 'Slide to mark as cash', ariaLabel: 'Slide to mark ' + R.money(x.remainingCents) + ' from ' + c.first + ' as paid in cash', doneLabel: 'Marked as cash', key: 'cashslide:' + s.id,
              onConfirm: function () { L.hold = true; var res = TF.store.act('sitting.cash', { sittingId: s.id }); if (res.ok === false) L.hold = false; return res; },
              undo: function () { return R.money(x.remainingCents) + ' cash from ' + c.first; },
              after: function () { L.hold = false; L.cash = null; if (el.isConnected) ctx.rerender(); } }),
            h('div.money-more', null, ui.button('Not now', { kind: 'quiet', small: true, key: 'cash-cancel:' + s.id, onClick: function () { L.cash = null; ctx.rerender(); } })))
          : h('div.money-acts', null,
            ui.button('Message', { small: true, key: 'msg:' + s.id, label: 'Message ' + c.first, onClick: function () { ret = { to: 'thread-' + c.id, top: el.scrollTop }; TF.router.go('thread-' + c.id); } }),
            ui.button('Mark cash', { small: true, key: 'cash:' + s.id, label: 'Mark ' + R.money(x.remainingCents) + ' from ' + c.first + ' as paid in cash', onClick: function () { L.cash = s.id; L.cashFocus = true; ctx.rerender(); } }),
            ui.button('Resend link', { small: true, key: 'resend:' + s.id, label: 'Send the payment link to ' + c.first + ' again', onClick: function () {
              var res = TF.store.act('sitting.resend', { sittingId: s.id });
              ui.toast(res.ok === false ? res.error : 'Payment link sent to ' + c.first + ' again', { tone: res.ok === false ? 'attention' : 'paid' });
            } }))));
      });
      el.appendChild(section('Still to collect', collect.length ? R.money(facts.collectCents) : null, cc));

      /* recent payments */
      var n = L.more ? 30 : 6, recent = TF.sel.recentPayments(n).map(function (x) { return x.payment; }), rc = h('div.tf-card.money-card');
      if (!recent.length) rc.appendChild(h('p.tf-sub', null, 'No payments yet. The first deposit shows up here.'));
      else rc.appendChild(payList(recent, now));
      if (st.payments.length > 6) rc.appendChild(showAll(L.more ? 'Show fewer' : 'Show more', 'more-pay', function () { L.more = !L.more; ctx.rerender(); }));
      el.appendChild(section('Recent payments', null, rc));

      el.appendChild(section('Your plan', planLabel(plan) + ', ' + planFee(plan), TF.parts.planCard({ title: false, key: 'money-plan' })));

      if (L.cashFocus) { L.cashFocus = false; var cs = el.querySelector('[data-key^="cashslide:"]'); if (cs) { try { cs.focus({ preventScroll: true }); } catch (e) { /* older engines */ } } }
      /* back from a thread opened here: land where the artist left off */
      if (!L.seen) { L.seen = true; if (ret.to && ret.to === cameFrom) el.scrollTop = ret.top; ret = { to: null, top: 0 }; }
    }
  };
  TF.screens.register('money', moneyScreen);

  /* ================================================================== payment detail sheet */
  var paymentSheet = {
    title: function (params) {
      var p = TF.sel.payment(params.id), c = p && TF.sel.client(p.clientId);
      return c ? c.name : 'Payment';
    },
    render: function (el, params, ctx) {
      /* after the slide to refund the sheet holds the payment as it was, slide ticked, until it closes */
      var L = ctx.local, held = !!(L.done && L.snap), p = held ? L.snap : TF.sel.payment(params.id), now = TF.now();
      el.classList.add('money-pay-body');
      if (!p) {
        el.appendChild(h('p.tf-sub', null, 'This payment is no longer on your account.'));
        el.appendChild(ui.button('Close', { block: true, key: 'close', onClick: function () { ctx.close(); } }));
        return;
      }
      var c = TF.sel.client(p.clientId) || { name: 'Client', first: 'the client', hue: 260 }, s = payState(p, now), isRefund = p.type === 'refund', cash = p.method === 'cash';
      var tier = p.tier || 'free', rate = R.PLANS[tier] ? feeText(tier) : '2%';
      /* refund rows are stored negative: the money off the payout keeps its minus, the fees handed back are plain amounts */
      var total = Math.abs(p.clientTotalCents), fee = Math.abs(p.clientFeeCents), afee = Math.abs(p.artistFeeCents), net = p.netCents, minus = isRefund ? '' : '-';

      el.appendChild(h('div.money-pay-head', null,
        h('p.tf-sub', null, payName(p) + ' · ' + R.fmtDateTime(p.at)),
        h('p.tf-over', null, isRefund ? 'Came off your payout' : 'You received'),
        h('p.tf-figure.tf-figure--sm.money-pay-figure' + (p.refundedAt ? '.tf-strike' : ''), null, ui.money(net, { key: 'payfig:' + p.id })),
        h('p.money-pay-state', null, h('i.tf-dot.tf-dot--' + s.tone),
          isRefund ? 'Refunded to ' + c.first + ' on ' + R.fmtDate(p.at)
          : p.refundedAt ? 'Refunded on ' + R.fmtDate(p.refundedAt)
          : cash ? 'Paid in cash, straight to you'
          : p.payoutAt > now ? 'Lands in your bank ' + R.fmtDate(p.payoutAt) : 'Paid out ' + R.fmtDate(p.payoutAt))));

      /* where the client's money went */
      el.appendChild(h('div.tf-card.money-pay-card', null,
        ui.splitBar({ key: 'paysplit:' + p.id, height: 18, parts: [
          { value: Math.abs(net), tone: 'accent', label: isRefund ? 'From you' : 'You received', amount: R.money(net) },
          { value: afee, tone: 'white', label: 'Plan fee', amount: R.money(afee) },
          { value: fee, tone: 'hatch', label: 'Booking fee', amount: R.money(fee) }] }),
        h('div.money-pay-lines', null,
          ui.kv(isRefund ? c.first + ' got back' : c.first + ' paid', R.money(total)),
          ui.kv(isRefund ? 'Booking fee, handed back by Tattoi' : cash ? 'Booking fee, none on cash' : 'Booking fee' + (fee === 500 ? ' A$5 min' : ' 3.4%') + ', paid by ' + c.first, (fee ? minus : '') + R.money(fee)),
          ui.kv(isRefund ? 'Plan fee, handed back to you' : cash ? 'Plan fee, none on cash' : 'Plan fee, ' + rate + ' on ' + planLabel(tier), (afee ? minus : '') + R.money(afee)),
          ui.kv(isRefund ? 'Came off your payout' : 'You received', R.money(net), { total: true }))));

      /* what it was for */
      var sits = (p.sittingIds || []).map(function (id) { return TF.sel.sitting(id); }).filter(Boolean);
      var facts = h('div.tf-card.money-card', null,
        ui.row({ lead: h('span.money-ico', null, ui.icon(cash ? 'cash' : p.method === 'card' ? 'card' : 'wallet', 20)), title: cash ? 'Cash' : p.method === 'card' ? 'Card' : 'Wallet', sub: 'How ' + c.first + ' paid' }));
      if (sits.length) {
        var f = sits[0];
        facts.appendChild(ui.row({
          lead: f.photo ? ui.photo(f.photo, { ratio: '1 / 1', radius: 12, 'class': 'money-thumb' }) : h('span.money-ico', null, ui.icon('calendar', 20)),
          title: sits.length > 1 ? f.serviceName + ', ' + sits.length + ' sittings' : f.serviceName + (f.total > 1 ? ', ' + f.index + ' of ' + f.total : ''),
          sub: (sits.length > 1 ? 'First on ' : '') + dayTime(f.start, now), chevron: true, key: 'pay-sitting',
          label: 'Open the sitting on ' + dayTime(f.start, now), onClick: function () { TF.sheets.open('sitting', { id: f.id }); }
        }));
      }
      el.appendChild(facts);

      /* refund */
      var partial = held ? 0 : TF.store.get().payments.filter(function (x) { return x.refundOf === p.id; }).reduce(function (sum, x) { return sum - x.clientTotalCents; }, 0);
      if (isRefund) {
        if (TF.sel.payment(p.refundOf)) el.appendChild(ui.button('See the first payment', { block: true, key: 'orig', onClick: function () { TF.sheets.open('payment', { id: p.refundOf }); } }));
      } else if (p.refundedAt) {
        el.appendChild(h('p.money-pay-note', null, R.money(p.clientTotalCents) + ' went back to ' + c.first + ', booking fee included.'));
      } else if (partial > 0) {
        el.appendChild(h('p.money-pay-note', null, R.money(partial) + ' of this already went back to ' + c.first + ' when a sitting was cancelled. Cancel the other sittings to refund the rest.'));
      } else if (cash) {
        el.appendChild(h('p.money-pay-note', null, 'Cash never touches Tattoi, so there is nothing to refund here.'));
      } else if (!L.refund) {
        el.appendChild(ui.button('Refund ' + R.money(p.clientTotalCents), { block: true, icon: 'refund', key: 'refund', onClick: function () { L.refund = true; L.reveal = true; ctx.rerender(); } }));
      } else {
        var open = sits.filter(function (x) { return x.status === 'confirmed' || x.status === 'pending'; }).length;
        var why = held && L.why ? L.why : c.first + ' gets back all ' + R.money(p.clientTotalCents) + ', booking fee included. ' +
          (p.type === 'deposit' && open ? 'It cancels ' + (open > 1 ? 'the ' + open + ' sittings it holds' : 'the sitting it holds') + ' and frees the time. ' : '') +
          (p.payoutAt > now ? R.money(p.netCents) + ' comes off your payout on ' + R.fmtDate(p.payoutAt) + '.' : R.money(p.netCents) + ' comes off your next payout.');
        var foot = h('div.money-refund', null, h('p.money-pay-note', null, why),
          (held ? tickedSlide : ui.slideBar)({ label: 'Slide to refund ' + R.money(p.clientTotalCents), doneLabel: 'Refunded', danger: true, key: 'refund',
            onConfirm: function () { L.snap = JSON.parse(JSON.stringify(p)); L.why = why; L.done = true; var res = TF.store.act('payment.refund', { paymentId: p.id }); if (res.ok === false) L.done = false; return res; },
            undo: function (res) { return R.money(res.refundCents || p.clientTotalCents) + ' refunded to ' + c.first; },
            after: function () { ctx.close(); } }),
          h('div.money-more', held ? { style: { visibility: 'hidden' } } : null, ui.button('Keep the payment', { kind: 'quiet', small: true, key: 'refund-cancel', disabled: held, onClick: function () { L.refund = false; ctx.rerender(); } })));
        el.appendChild(foot);
        if (L.reveal) { L.reveal = false; setTimeout(function () { if (foot.isConnected) el.scrollTo ? el.scrollTo({ top: el.scrollHeight, behavior: ui.reduced() ? 'auto' : 'smooth' }) : (el.scrollTop = el.scrollHeight); }, 30); }
      }
    }
  };
  TF.sheets.register('payment', paymentSheet);

  /* ================================================================== the plan card (also used by Settings)
     Drag the monthly takings; the three lines recalculate as you drag, the cheapest is marked, and the A$4,950
     point where Pro pays for itself is ticked on the bar. Tap a plan, then the button, to switch everywhere. */
  var planUI = { takings: null, base: null, touched: false, pick: null };
  var PLAN_MAX = 2000000, PLAN_STEP = 5000;
  var PLAN_LINES = {
    free: '2% of each payment, deposit fixed at 25%',
    pro: 'No plan fee, you set your own deposit',
    studio: 'No plan fee, for up to 10 artists'
  };
  TF.store.subscribe(function (state, info) { if (info && info.action === 'demo.reset') planUI = { takings: null, base: null, touched: false, pick: null }; });
  TF.parts = TF.parts || {};
  TF.parts.planCard = function (o) {
    o = o || {};
    var st = TF.store.get(), current = st.artist.plan, facts = TF.sel.moneyFacts(), key = o.key || 'plan';
    /* the bar opens on the real takings and follows them (a refund, a new payment) until the artist drags it */
    var month = clamp(facts.monthTakingsCents, 0, PLAN_MAX);
    if (planUI.base !== month || planUI.takings == null) { planUI.base = month; if (!planUI.touched || planUI.takings == null) planUI.takings = month; }
    var ids = ['free', 'pro', 'studio'], rows = {}, takings = planUI.takings;
    var card = h('div.tf-card.money-plan');

    if (o.title !== false) card.appendChild(h('div.tf-line.tf-line--between', null, h('h2.tf-h', null, 'Your plan'), ui.chip(planLabel(current) + ', ' + planFee(current), { fact: true })));
    card.appendChild(h('p.tf-sub', null, 'You took ' + R.money(facts.monthTakingsCents) + ' in the last 30 days. Drag to see what each plan costs you.'));

    /* the bar and the sentence speak in whole dollars; the costs are worked out on the exact figure */
    var whole = function (v) { return R.moneyShort(Math.round(v / 100) * 100); };
    var moved = function (v) { planUI.touched = true; planUI.takings = takings = v; paint(); };
    var bar = ui.fillBar({ value: takings, min: 0, max: PLAN_MAX, step: PLAN_STEP, label: 'Takings a month', hideLabel: true, key: key + '-takings',
      format: whole, ticks: [{ value: R.CROSSOVER_CENTS, label: '' }], onInput: moved, onChange: moved });
    var cross = R.CROSSOVER_CENTS / PLAN_MAX * 100;
    card.appendChild(h('div.money-plan-bar', null, bar,
      h('p.money-plan-cross', { style: { '--at': cross + '%' } }, h('i', { 'aria-hidden': 'true' }), h('span', null, R.moneyShort(R.CROSSOVER_CENTS) + ', where Pro pays for itself'))));

    function choose(id, focus) { planUI.pick = id; paint(); if (focus) rows[id].el.focus(); }
    var list = h('div.money-plan-rows', { role: 'radiogroup', 'aria-label': 'Plans' });
    ids.forEach(function (id, n) {
      var r = rows[id] = {};
      r.cost = h('b.money-plan-cost.tf-num');
      r.per = h('span.money-plan-per');
      r.fill = h('i');
      r.el = h('button.money-plan-row', { role: 'radio', 'data-key': key + '-row-' + id, onclick: function () { choose(id); },
        onkeydown: function (e) {
          var d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
          if (!d) return;
          e.preventDefault(); choose(ids[(n + d + ids.length) % ids.length], true);
        } },
        h('span.money-plan-radio', { 'aria-hidden': 'true' }, ui.icon('check', 14)),
        h('span.money-plan-main', null,
          h('span.money-plan-name', null, h('b', null, planLabel(id)), id === current ? h('span.money-plan-tag', null, 'Your plan') : null, (r.least = h('span.money-plan-least', { hidden: true }, 'Costs least'))),
          h('span.money-plan-sub', null, PLAN_LINES[id]),
          h('span.money-plan-meter', { 'aria-hidden': 'true' }, r.fill)),
        h('span.money-plan-price', null, r.cost, r.per));
      list.appendChild(r.el);
    });
    card.appendChild(list);

    var line = h('p.money-plan-line', { 'aria-live': 'polite' });
    var action = h('div.money-plan-action');
    card.appendChild(line); card.appendChild(action);

    var shown = null;
    function paint() {
      var costs = R.planCosts(takings), cheapest = costs.cheapest, pick = planUI.pick || current;
      var top = Math.max(costs.free, costs.pro, costs.studio) || 1;
      ids.forEach(function (id) {
        var r = rows[id], on = id === pick, best = id === cheapest;
        r.cost.textContent = id === 'free' ? R.money(costs.free) : R.moneyShort(costs[id]);
        r.fill.style.width = Math.max(costs[id] ? 3 : 0, costs[id] / top * 100) + '%';
        r.el.classList.toggle('is-cheapest', best);
        r.el.classList.toggle('is-on', id === current);
        r.el.classList.toggle('is-pick', on && id !== current);
        r.el.setAttribute('aria-checked', on ? 'true' : 'false');
        r.el.setAttribute('tabindex', on ? '0' : '-1');
        r.el.setAttribute('aria-label', planLabel(id) + ', ' + (R.PLANS[id].monthlyCents ? R.moneyShort(R.PLANS[id].monthlyCents) + ' a month, ' : '') + PLAN_LINES[id] + ', ' + R.money(costs[id]) + ' a month at these takings' + (best ? ', costs least' : '') + (id === current ? ', your plan' : ''));
        r.per.textContent = 'a month'; r.least.hidden = !best;
      });
      var t = whole(takings);
      var versus = function (other) {
        var d = costs[pick] - costs[other];
        return d === 0 ? 'the same as ' + planLabel(other) : R.money(Math.abs(d)) + (d > 0 ? ' more than ' : ' less than ') + planLabel(other);
      };
      line.textContent = pick !== cheapest && pick !== current
          ? 'At ' + t + ' a month, ' + planLabel(pick) + ' costs ' + versus(current) + ' and ' + versus(ids.filter(function (x) { return x !== pick && x !== current; })[0]) + '.'
        : takings === 0 ? 'With nothing coming in, Free costs nothing.'
        : costs.free === costs.pro ? 'At ' + t + ' a month, Free and Pro cost the same. Above it, Pro wins.'
        : cheapest === 'pro' ? 'At ' + t + ' a month, Pro costs ' + R.money(costs.free - costs.pro) + ' less than Free.'
        : 'At ' + t + ' a month, Free costs ' + R.money(costs.pro - costs.free) + ' less than Pro.';
      var want = pick === current ? 'none:' + (current === cheapest) : pick;
      if (want !== shown) {
        shown = want; ui.clear(action);
        if (pick === current) {
          action.appendChild(ui.status('paid', 'You are on ' + planLabel(current) + (current === cheapest ? ', the plan that costs least here.' : '.')));
          action.appendChild(h('p.money-plan-hint', null, current === cheapest ? 'Tap another plan to see what switching would change.' : planLabel(cheapest) + ' would cost less at these takings. Tap it to compare.'));
        } else {
          action.appendChild(ui.button('Switch to ' + planLabel(pick), { kind: 'primary', big: true, key: key + '-switch', onClick: function () {
            var res = TF.store.act('settings.plan', { plan: pick });
            if (res.ok === false) { ui.toast(res.error, { tone: 'attention' }); return; }
            planUI.pick = null;
            var said = pick === 'free' ? 'You are on Free. Plan fee 2%, deposit fixed at 25%' : 'You are on ' + planLabel(pick) + '. No plan fee from now on';
            if (res.undo) ui.undoPill(said, function () { planUI.pick = null; return res.undo(); }, { undone: 'Back on ' + planLabel(current) });
            else ui.toast(said, { tone: 'paid' });
          } }));
          action.appendChild(h('p.money-plan-hint', null, pick === 'free' ? 'No monthly cost. 2% comes off each payment and the deposit goes back to 25%.'
            : pick === 'pro' ? 'A$99 a month. Every payment reaches you whole and you choose your own deposit.'
            : 'A$499 a month for up to 10 artists. Every payment reaches you whole.'));
        }
      }
    }
    paint();
    return card;
  };
})();
