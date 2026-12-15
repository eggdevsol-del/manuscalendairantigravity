/* Tattoi Flow: Home. The whole business on one calm lock screen.
   Date line, messages and the avatar (the only door to Settings); one big thin "who's next" figure; three ring
   widgets; the Now card (TF.parts.nowCard, owned by the Sitting author); request postcards; then six frosted groups
   that open in place, one at a time. Which group is open lives in ctx.local, so a re-render never collapses it. */
(function () {
  'use strict';
  var TF = window.TF, ui = TF.ui, h = ui.h, R = TF.rules, sel = TF.sel;
  var MIN = 60000;
  var MINI_PX = 20 / 60;            // the calendar miniature: 20 px an hour (the real one is 40)
  var kept = {};                    // nodes with photos are kept between re-renders, so a tick never blanks a picture

  function keep(key, sig, build) {
    var k = kept[key];
    if (k && k.sig === sig) return k.node;
    var node = build(); kept[key] = { sig: sig, node: node };
    return node;
  }
  /** Keep "1 h 20 m", "3:00 pm" and "A$900" together when a line wraps. */
  function nb(text) {
    return String(text).replace(/(\d) (h|m|min|am|pm)\b/g, '$1 $2').replace(/\b(h) ?(\d)/g, '$1 $2').replace(/(\d h) (\d)/g, '$1 $2');
  }
  function lower(s) { s = String(s || ''); return s.charAt(0).toLowerCase() + s.slice(1); }
  function upper(s) { s = String(s || ''); return s.charAt(0).toUpperCase() + s.slice(1); }
  function reduced() { return typeof ui.reduced === 'function' ? ui.reduced() : false; }
  function say(res, good, money) {
    if (res && res.ok === false) ui.toast(res.error, { tone: 'attention' });
    else if (res && res.undo) ui.undoPill(good, res.undo, money ? { ms: 8000 } : null);
    else ui.toast(good, { tone: 'paid' });
  }

  /* ---------------------------------------------------------------- top line and the figure */
  function topLine(now, st) {
    var unread = sel.unreadCount('artist'), d = new Date(now);
    return h('header.home-top', null,
      h('p.home-date', { 'aria-label': R.fmtDateLong(now) }, h('b', null, R.DOWL[d.getDay()].slice(0, 3)), ' ' + d.getDate() + ' ' + R.MON[d.getMonth()]),
      h('div.home-top-side', null,
        ui.iconButton('message', 'Messages', { glass: true, badge: unread || null, key: 'home-messages', onClick: function () { TF.router.go('messages'); } }),
        h('button.home-me', { 'data-key': 'home-me', 'aria-label': 'Settings for ' + st.artist.name, onclick: function () { TF.router.go('settings'); } }, ui.avatar(st.artist, { size: 40 }))));
  }
  /** A two-sentence caption sits on two lines instead of breaking mid-sentence. */
  function capLines(text) {
    text = String(text).replace(/, (Today|Tomorrow|Yesterday)\b/g, function (m, d) { return ', ' + d.toLowerCase(); });
    var parts = text.split(/\. (?=[A-Z])/);
    if (parts.length < 2 || text.length < 40) return nb(text);
    return parts.map(function (p, i) { return h('span.home-cap-line', null, nb(p) + (i < parts.length - 1 ? '.' : '')); });
  }
  function figure(L) {
    var who = sel.whoNext(), text = who.figure, fresh = L.figure != null && L.figure !== text;
    L.figure = text;
    var fig = h('h1.tf-figure.home-figure', null, nb(text));
    /* always one line: the figure steps down in size until it fits, so the screen never jumps between states */
    function fit() {
      if (!fig.isConnected) return;
      var size = 64; fig.style.fontSize = size + 'px';
      while (size > 38 && fig.scrollWidth > fig.clientWidth + 1) { size -= 2; fig.style.fontSize = size + 'px'; }
    }
    requestAnimationFrame(fit);
    return h('div.home-head' + (fresh ? '.is-fresh' : ''), null, fig,
      h('p.tf-figure-cap.home-cap', null, capLines(who.caption)));
  }

  /* ---------------------------------------------------------------- ring widgets */
  function widget(o) {
    return h('button.tf-card.home-widget', { 'data-key': 'home-ring:' + o.id, 'aria-label': o.title + ', ' + o.value + '. ' + o.does, onclick: o.onClick },
      ui.ring({ value: o.progress, size: 56, stroke: 5, tone: o.tone, key: 'home-ring:' + o.id, child: ui.icon(o.icon, 22), ariaLabel: o.title }),
      h('span.home-widget-title', null, o.title), h('span.home-widget-value.tf-num', null, nb(o.value)));
  }
  function widgets(openGroup) {
    var r = sel.rings(), n = r.needs.count;
    return h('div.home-widgets', { role: 'group', 'aria-label': 'Today at a glance' },
      widget({ id: 'chair', icon: 'chair', title: 'Chair today', value: r.chair.label, progress: r.chair.progress, does: 'Open the calendar', onClick: function () { TF.router.go('calendar'); } }),
      widget({ id: 'booked', icon: 'money', title: '8 weeks ahead', value: r.booked.label, progress: r.booked.progress, does: 'Booked ahead. Open money', onClick: function () { TF.router.go('money'); } }),
      widget({ id: 'needs', icon: n ? 'bell' : 'check', title: 'Needs you', value: n ? R.plural(n, 'thing') : 'All clear', progress: 1, tone: n ? 'attention' : 'paid', does: 'Show the list', onClick: function () { openGroup('needs', true); } }));
  }

  /* ---------------------------------------------------------------- request postcards */
  function postcards(now) {
    var list = sel.postcards();
    if (!list.length) return null;
    var fresh = list.filter(function (p) { return !p.lapsed; }).length, lapsed = list.length - fresh;
    var trail = [fresh ? fresh + ' new' : null, lapsed ? lapsed + ' lapsed' : null].filter(Boolean).join(', ');
    var row = h('div.tf-hscroll.home-cards', { 'data-keep-scroll': 'home-requests', role: 'list' }, list.map(function (p) {
      var r = p.request, c = p.client, ago = upper(R.fmtAgo(r.createdAt, now)), sub = r.size + ', ' + lower(r.when);
      var node = keep('pc:' + r.id, [r.status, ago, p.photo, c.first, sub].join('|'), function () {
        return ui.postcard({ photo: p.photo, hue: c.hue, name: c.first, sub: sub, idea: p.photo ? null : r.idea, lapsed: p.lapsed, key: 'home-pc:' + r.id,
          tag: p.lapsed ? 'Lapsed, re-quote' : 'New', tagRight: p.lapsed ? null : ago,
          label: (p.lapsed ? 'Lapsed quote for ' : 'Request from ') + c.name + ', ' + r.size + ', ' + lower(r.when) + '. ' + (p.lapsed ? 'Quote again' : 'Open the quote'),
          onClick: function () { TF.sheets.open('quote', { requestId: r.id }); } });
      });
      return h('div.home-card-cell', { role: 'listitem' }, node);
    }));
    return h('section.home-section', { 'aria-label': 'Requests' },
      h('div.tf-section-head', null, h('h2.tf-over', null, 'Requests'), h('span', null, trail)), row);
  }

  /* ---------------------------------------------------------------- groups */
  function groupNode(L, id, o, toggle) {
    var open = L.open === id, bodyId = 'home-group-' + id;
    var head = h('button.home-group-head', { 'data-key': 'home-group:' + id, 'aria-expanded': open ? 'true' : 'false', 'aria-controls': bodyId, onclick: function () { toggle(id); } },
      h('span.home-group-ico', { 'aria-hidden': 'true' }, ui.icon(o.icon, 20)),
      h('span.home-group-main', null, h('span.home-group-title', null, o.title), h('span.home-group-sum.tf-clip', null, o.tone && !o.count ? h('i.tf-dot.tf-dot--' + o.tone, { 'aria-hidden': 'true' }) : null, o.summary)),
      o.count ? h('span.home-group-count', null, o.tone ? h('i.tf-dot.tf-dot--' + o.tone) : null, String(o.count)) : null,
      h('span.home-group-chev', { 'aria-hidden': 'true' }, ui.icon('down', 18)));
    var foot = o.route ? h('div.home-group-foot', null, h('span.tf-cap.tf-grow', null, o.footnote || ''),
      ui.button('Open', { small: true, key: 'home-open:' + id, label: 'Open ' + o.title, onClick: function () { TF.router.go(o.route); } })) : null;
    var wrap = h('div.home-group-wrap', { id: bodyId, role: 'region', 'aria-label': o.title }, h('div.home-group-clip', null, h('div.home-group-body', null, o.body, foot)));
    if (!open) wrap.inert = true;
    return h('section.tf-card.home-group' + (open ? '.is-open' : ''), { 'data-group': id }, head, wrap);
  }

  function needShort(it) {
    var c = sel.client(it.clientId), who = c ? c.first : 'Someone', own = who + (/s$/i.test(who) ? '\u2019' : '\u2019s'), s = it.sittingId ? sel.sitting(it.sittingId) : null;
    return it.kind === 'flag' ? own + ' medical form' : it.kind === 'forms' ? own + ' forms' : it.kind === 'move' ? who + ' asked to move'
      : it.kind === 'unpaid' ? who + ' owes ' + (s ? R.money(sel.remaining(s)) : 'a balance') : it.kind === 'late' ? who + ' has not arrived' : it.title;
  }
  /* Needs you: only what the app could not settle itself, each with its one action */
  function needsBody(list) {
    if (!list.length) return h('p.home-line', null, ui.status('paid', 'Nothing needs you. Reminders, links and chasing are taken care of.'));
    return h('div.home-needs', null, list.map(function (it) {
      var c = sel.client(it.clientId) || { first: 'them' };
      function run(a) {
        if (a.open) { if (it.kind === 'flag') TF.store.act('ui.set', { key: 'flagSeen:' + it.sittingId, value: true }); TF.sheets.open(a.open, a.params); return; }
        var good = it.kind === 'forms' ? 'Forms reminder sent to ' + c.first
          : it.kind === 'unpaid' ? 'Payment link sent to ' + c.first + ' again'
            : it.kind === 'move' ? (a.payload && a.payload.agree ? 'Moved. ' + c.first + ' has been told' : 'Declined. ' + c.first + ' keeps the first time') : 'Done';
        say(TF.store.act(a.act, a.payload), good, it.kind === 'unpaid');
      }
      function btn(a, n) { return ui.button(a.label, { small: true, disabled: !!a.done, key: 'home-need:' + it.id + ':' + n, label: a.label + ': ' + it.title, onClick: function () { run(a); } }); }
      return h('div.home-need', null,
        h('i.tf-dot.tf-dot--' + (it.tone || 'waiting'), { 'aria-hidden': 'true' }),
        h('div.home-need-main', null, h('span.home-need-title', null, nb(it.title)), h('span.home-need-detail', null, nb(it.detail))),
        h('div.home-need-acts', null, btn(it.action, 0), it.second ? btn(it.second, 1) : null));
    }));
  }

  /* Calendar: the next three days, a miniature of the real calendar (photos sized to their length) */
  function openCalendar(dayKey, isToday) {
    TF.router.go('calendar');
    if (isToday) return;
    var tries = 0;
    (function find() {
      var n = document.querySelector('.tf-screen--calendar:not(.is-leaving) [data-day="' + dayKey + '"]');
      if (n) { try { n.scrollIntoView({ block: 'start' }); } catch (e) { /* the calendar stays at today */ } }
      else if (++tries < 12) setTimeout(find, 50);
    })();
  }
  function miniDays(now) {
    var a = R.startOfDay(now), days = [0, 1, 2].map(function (i) { return sel.day(R.addDays(a, i)); }), lo = null, hi = null;
    days.forEach(function (d) {
      if (d.hours) { lo = lo == null ? d.hours.start : Math.min(lo, d.hours.start); hi = hi == null ? d.hours.end : Math.max(hi, d.hours.end); }
      d.sittings.forEach(function (s) { var m = R.minutesOf(s.start); lo = lo == null ? m : Math.min(lo, m); hi = hi == null ? m + s.minutes : Math.max(hi, m + s.minutes); });
    });
    if (lo == null) { lo = 600; hi = 1080; }
    return { days: days, lo: Math.floor(lo / 60) * 60, hi: Math.ceil(hi / 60) * 60 };
  }
  function miniSig(m) {
    return m.lo + '-' + m.hi + '|' + m.days.map(function (d) {
      return d.dayKey + (d.open ? 'o' : d.type) + d.cents + ':' + d.sittings.map(function (s) { return [s.id, s.start, s.minutes, s.status, s.paymentStatus, s.photo].join(','); }).join(';') +
        ':' + (d.fill ? d.fill.blocks.map(function (b) { return b.startMin + '+' + b.minutes; }).join(',') : '');
    }).join('|');
  }
  function miniCalendar(now) {
    var m = miniDays(now), height = Math.round((m.hi - m.lo) * MINI_PX);
    var node = keep('mini', miniSig(m), function () {
      return h('div.home-mini', { style: { '--mini-h': height + 'px' } }, m.days.map(function (d) {
        var date = d.date, dow = R.fmtDate(date).split(' ')[0], track = h('span.home-mini-track' + (d.open ? '' : '.is-closed'));
        var free = 0;
        if (!d.open) track.appendChild(h('span.home-mini-off', null, d.type === 'design' ? 'Design day' : 'Day off'));
        d.sittings.forEach(function (s) {
          var c = sel.client(s.clientId), top = Math.round((R.minutesOf(s.start) - m.lo) * MINI_PX), ht = Math.max(18, Math.round(s.minutes * MINI_PX) - 2);
          track.appendChild(h('span.home-mini-block' + (ht < 34 ? '.is-short' : '') + (s.status === 'pending' ? '.is-pending' : '') + (s.status === 'completed' ? '.is-done' : ''), { style: { top: top + 'px', height: ht + 'px' } },
            ui.img(s.photo, { alt: '' }), h('span.home-mini-name.tf-clip', null, c ? c.first : '')));
        });
        if (d.fill) d.fill.blocks.forEach(function (b) {
          free += b.minutes;
          if (b.minutes < 120) return;
          track.appendChild(h('span.home-mini-free', { style: { top: Math.round((b.startMin - m.lo) * MINI_PX) + 'px', height: (Math.round(b.minutes * MINI_PX) - 2) + 'px' } }, h('span', null, nb(R.fmtDuration(b.minutes)) + ' free')));
        });
        if (d.isToday) track.appendChild(h('i.home-mini-now'));
        var n = d.sittings.length, words = !d.open ? (d.type === 'design' ? 'design day' : 'day off') : n ? R.plural(n, 'sitting') + (d.cents ? ', ' + R.moneyShort(d.cents) : '') : 'nothing booked';
        return h('button.home-mini-day' + (d.isToday ? '.is-today' : ''), { 'data-key': 'home-mini:' + d.dayKey, 'data-day': d.dayKey,
          'aria-label': R.fmtDateLong(date) + ', ' + words + (d.open && free ? ', ' + R.fmtDuration(free) + ' free' : '') + '. Open in the calendar',
          onclick: function () { openCalendar(d.dayKey, R.sameDay(d.date, TF.now())); } },
          h('span.home-mini-head', null, h('b', null, d.isToday ? 'Today' : dow), d.isToday ? null : ' ' + date.getDate()),
          track,
          h('span.home-mini-sum.tf-num', null, d.cents ? R.moneyShort(d.cents) : d.open ? (n ? 'Waiting' : 'Open') : ' '));
      }));
    });
    /* the now line moves with the clock without rebuilding the photos */
    var line = node.querySelector('.home-mini-now'), mins = R.minutesOf(now);
    if (line) { line.style.top = Math.round((Math.max(m.lo, Math.min(m.hi, mins)) - m.lo) * MINI_PX) + 'px'; line.hidden = mins < m.lo || mins > m.hi; }
    return { node: node, days: m.days };
  }

  function messagesBody(threads, now) {
    if (!threads.length) return h('p.home-line', null, 'No conversations yet. They start when a request arrives.');
    return h('div.home-rows', null, threads.map(function (x) {
      var c = x.client, mine = x.last.from === 'artist', text = (mine ? 'You: ' : '') + x.lastText;
      return h('button.home-row', { 'data-key': 'home-thread:' + c.id, 'aria-label': c.name + (x.unread ? ', ' + x.unread + ' unread' : '') + '. ' + text, onclick: function () { TF.router.go('thread-' + c.id); } },
        ui.avatar(c, { size: 40 }),
        h('span.home-row-main', null, h('span.home-row-title.tf-clip', null, c.name), h('span.home-row-sub.tf-clip', null, text)),
        h('span.home-row-trail', null, x.unread ? h('i.tf-dot.tf-dot--attention') : null, upper(R.fmtAgo(x.last.at, now).replace(/ ago$/, ''))));
    }));
  }

  function moneyBody(week, facts, collect, now) {
    function line(tone, label, value, sub) {
      return h('div.home-money', null, h('span.home-money-label', null, h('i.tf-dot' + (tone ? '.tf-dot--' + tone : '')), label),
        h('span.home-money-side', null, h('b.tf-num', null, value), sub ? h('span.tf-cap', null, sub) : null));
    }
    return h('div.home-moneys', null,
      line('accent', 'Received this week', ui.money(week.netCents, { key: 'home-week' }), 'so far, after fees'),
      line('paid', 'Pays out', facts.nextPayoutAt ? ui.money(facts.nextPayoutCents, { key: 'home-lands' }) : 'Nothing waiting', facts.nextPayoutAt ? R.fmtDay(facts.nextPayoutAt, now) + ', with last week' : null),
      line(collect.length ? 'waiting' : 'paid', 'Still to collect', collect.length ? ui.money(facts.collectCents, { key: 'home-collect' }) : 'All paid', collect.length ? 'from ' + (collect.length === 1 ? collect[0].client.first : R.plural(collect.length, 'client')) : null));
  }

  function peopleBody(due) {
    if (!due.length) return h('p.home-line', null, ui.status('paid', 'No one is due back yet.'));
    var rows = due.slice(0, 3).map(function (s) {
      var c = s.client;
      return h('button.home-row', { 'data-key': 'home-due:' + c.id, 'aria-label': c.name + ', ' + s.reason + '. Open their card', onclick: function () { TF.sheets.open('client-card', { id: c.id }); } },
        ui.avatar(c, { size: 44, ring: { value: s.project ? s.project.progress : 0, label: s.reason }, key: 'home-due:' + c.id }),
        h('span.home-row-main', null, h('span.home-row-title.tf-clip', null, c.name), h('span.home-row-sub.tf-clip', null, s.reason)),
        h('span.home-row-trail', null, ui.icon('forward', 18)));
    });
    return h('div.home-rows', null, rows);
  }

  function groups(L, now, toggle) {
    var needs = sel.needsYou(), today = sel.day(now), threads = sel.threads('artist'), unread = sel.unreadCount('artist');
    var week = sel.weekMoney(), facts = sel.moneyFacts(), collect = sel.toCollect(), people = sel.people(), sup = sel.supplies();
    var mini = miniCalendar(now), live = today.sittings.filter(function (s) { return s.status !== 'cancelled' && s.status !== 'no-show'; }).length;
    var top = threads.slice().sort(function (a, b) { return (b.unread ? 1 : 0) - (a.unread ? 1 : 0); }).slice(0, 3);
    var first = threads[0], due = people.dueBack, last = mini.days[mini.days.length - 1];
    var days = sup.reorder ? sup.reorder.days : null;
    var list = [
      ['needs', { icon: 'bell', title: 'Needs you', count: needs.length || null, tone: needs.length ? 'attention' : null,
        summary: needs.length ? needs.map(needShort).join(', ') : 'All clear',
        body: needsBody(needs) }],
      ['calendar', { icon: 'calendar', title: 'Calendar', route: 'calendar',
        summary: live ? R.plural(live, 'sitting') + ' today' + (today.cents ? ', ' + R.moneyShort(today.cents) : '') : today.open ? 'Nothing booked today' : 'Not a working day',
        footnote: 'Today to ' + R.fmtDate(last.date), body: mini.node }],
      ['messages', { icon: 'message', title: 'Messages', route: 'messages', count: unread || null, tone: unread ? 'attention' : null,
        summary: unread ? R.plural(unread, 'new message') : first ? first.client.first + ': ' + first.lastText : 'No conversations yet',
        footnote: R.plural(threads.length, 'conversation'), body: messagesBody(top, now) }],
      ['money', { icon: 'money', title: 'Money', route: 'money',
        summary: facts.nextPayoutAt ? R.money(facts.nextPayoutCents) + ' pays out ' + R.fmtDate(facts.nextPayoutAt) : R.money(week.netCents) + ' received this week',
        footnote: R.moneyShort(facts.bookedAheadCents) + ' booked in the next 8 weeks', body: moneyBody(week, facts, collect, now) }],
      ['people', { icon: 'people', title: 'People', route: 'people',
        summary: due.length ? due.length + ' due back' : 'No one is due back',
        footnote: due.length > 3 ? 'And ' + (due.length - 3) + ' more due back' : R.plural(people.bookedCount, 'client') + ' booked ahead', body: peopleBody(due) }],
      ['supplies', { icon: 'box', title: 'Supplies', route: 'supplies', tone: days != null && days <= 0 ? 'attention' : days != null && days <= 4 ? 'waiting' : null,
        summary: sup.figure, footnote: 'With ' + sup.supplier.name,
        body: h('p.home-line', null, nb(sup.figure) + '. Your usual order is ' + R.money(sup.totals.totalCents) + ', and there are ' + lower(sup.caption) + '.') }]
    ];
    return h('div.home-groups' + (L.open ? '.has-open' : ''), null, list.map(function (g) { return groupNode(L, g[0], g[1], toggle); }));
  }

  /* ---------------------------------------------------------------- the screen */
  TF.screens.register('home', {
    roles: ['artist'],
    render: function (el, params, ctx) {
      var L = ctx.local, st = TF.store.get(), now = TF.now();

      /* open or close a group in place: classes only, so the spring runs and nothing is rebuilt */
      function toggle(id, force) {
        var next = force ? id : (L.open === id ? null : id), box = el.querySelector('.home-groups');
        L.open = next;
        if (!box) return;
        box.classList.toggle('has-open', !!next);
        [].forEach.call(box.children, function (g) {
          var on = g.getAttribute('data-group') === next, wrap = g.querySelector('.home-group-wrap');
          g.classList.toggle('is-open', on);
          g.querySelector('.home-group-head').setAttribute('aria-expanded', on ? 'true' : 'false');
          wrap.inert = !on;
        });
        if (!next) return;
        var target = box.querySelector('[data-group="' + next + '"]');
        clearTimeout(L.scrollTimer);
        L.scrollTimer = setTimeout(function () {
          if (!target.isConnected) return;
          var a = el.getBoundingClientRect(), b = target.getBoundingClientRect(), pad = 16;
          var over = b.bottom + pad - a.bottom, room = b.top - a.top - pad;
          var by = over > 0 ? Math.min(over, room) : (b.top < a.top + pad ? b.top - a.top - pad : 0);
          if (by) el.scrollBy({ top: by, behavior: reduced() ? 'auto' : 'smooth' });
        }, reduced() ? 30 : 400);
      }

      el.appendChild(topLine(now, st));
      el.appendChild(figure(L));
      el.appendChild(widgets(toggle));
      (TF.parts && typeof TF.parts.nowCards === 'function' ? TF.parts.nowCards() : []).forEach(function (card) { el.appendChild(card); });
      var cards = postcards(now);
      if (cards) el.appendChild(cards);
      el.appendChild(groups(L, now, toggle));
    },
    onLeave: function (el, ctx) { if (ctx && ctx.local) clearTimeout(ctx.local.scrollTimer); }
  });
})();
