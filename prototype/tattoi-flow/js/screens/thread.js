/* Tattoi Flow: Messages list and Thread, for the artist and the client (mirrored).
   The thread keeps its composer alive across store changes (onState patches the header and the stream in place),
   so typed text, focus and the scroll position survive a reply arriving. */
(function () {
  'use strict';
  var TF = window.TF, ui = TF.ui, h = ui.h, R = TF.rules, sel = TF.sel;

  /* ---------------------------------------------------------------- small helpers */
  function act(name, payload) { return TF.store.act(name, payload); }
  function state() { return TF.store.get(); }
  function role() { return sel.role(); }
  function other(side) { return side === 'artist' ? 'client' : 'artist'; }
  function artistPerson() { var a = state().artist; return { id: 'artist', name: a.name, first: a.first, hue: a.hue }; }

  /* A photo rides inside the message text as an invisible tail, because message.send only carries text.
     Every other screen still reads a clean line ("Attached an image"). */
  var MARK = '⁣', ZW = '​', PHOTO_WORDS = 'Attached an image';
  function photoIds() { return Object.keys(TF.data.PHOTOS).sort(); }
  function encodePhoto(id) { var i = photoIds().indexOf(id); return i < 0 ? '' : MARK + new Array(i + 2).join(ZW); }
  function splitPhoto(text) {
    text = String(text || '');
    var m = /⁣(​+)$/.exec(text);
    if (!m) return { text: text, photo: null };
    var body = text.slice(0, m.index);
    return { text: body === PHOTO_WORDS ? '' : body, photo: photoIds()[m[1].length - 1] || null };
  }
  function clean(text) { return String(text || '').replace(/[⁣​]/g, ''); }

  function listTime(at) {
    var now = TF.now(), d = R.dayDiff(at, now);
    return d === 0 ? R.fmtTime(at) : d === -1 ? 'Yesterday' : R.fmtDate(at);
  }
  function sittingWords(s) { return s.total > 1 ? 'sitting ' + s.index + ' of ' + s.total : s.serviceName; }
  function shortSitting(s) { return s.total > 1 ? s.index + ' of ' + s.total : s.serviceName; }
  function lower(t) { return t.charAt(0).toLowerCase() + t.slice(1); }
  function relative(day) { return /^(Today|Tomorrow|Yesterday)$/.test(day); }
  /** "Today 10:00 am" or "Sat 19 Dec, 10:00 am": the comma only follows a written date. */
  function dayTime(at, now) { var day = R.fmtDay(at, now); return day + (relative(day) ? ' ' : ', ') + R.fmtTime(at); }
  function byKey(root, key) {
    var list = root.querySelectorAll('[data-key]');
    for (var i = 0; i < list.length; i++) if (list[i].getAttribute('data-key') === key) return list[i];
    return null;
  }
  function focusOn(node) { if (!node) return false; try { node.focus({ preventScroll: true }); } catch (e) { node.focus(); } return document.activeElement === node; }

  /** System lines read the same for both people, so a few are reworded for the person looking at them. */
  function pillText(text, side) {
    var t = clean(text), m;
    if ((m = /^Payment link sent again, A\$([\d,]+(?:\.\d\d)?)/.exec(t))) {
      var cents = Math.round(parseFloat(m[1].replace(/,/g, '')) * 100);
      return 'Balance link sent again, ' + R.money(cents + R.clientFee(cents)) + ' with the booking fee';
    }
    if (side === 'artist' && (m = /(?:could not move it\. Your time stays|^Move declined\. The time stays) (.+)$/.exec(t))) return 'You kept ' + m[1];
    if (side === 'client') {
      if (/^\S+ wants to hear if an earlier time opens$/.test(t)) return 'You asked to hear if an earlier time opens';
      if ((m = /^\S+ declined the quote\. (.+)$/.exec(t))) return 'You declined the quote. ' + m[1];
      if ((m = /^\S+ took the earlier time\. (.+)$/.exec(t))) return 'You took the earlier time. ' + m[1];
      if ((m = /^The quote for (.+)$/.exec(t))) return 'Your quote for ' + m[1];
      if ((m = /^Move declined\. The time stays (.+)$/.exec(t))) return 'Jess could not move it. Your time stays ' + m[1];
    }
    return t;
  }

  /** A balance request that is still waiting to be paid, if there is one. */
  function owing(sum) {
    var list = (sum.sittings || []).filter(function (s) {
      if (s.status !== 'completed') return false;
      var tr = sel.tracker(s.id);
      return tr && tr.step >= 1 && tr.step < 3 && sel.sittingMoney(s).remainingCents > 0;
    });
    return list[list.length - 1] || null;
  }
  function openOffer(sum, clientId) {
    var msgs = (sum.thread && sum.thread.messages) || [];
    for (var i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].kind !== 'offer') continue;
      var o = sel.offer(msgs[i].offerId);
      if (o && o.status === 'open' && sel.offerEntry(o.id, clientId)) return o;
    }
    return null;
  }

  /** The pinned line under a name. The most pressing thing wins: money owed, an open offer, the next sitting, then quotes.
      A dot is only shown when the words name the state; a sitting line carries the calendar icon. */
  function pinned(clientId, forClient) {
    var sum = sel.clientSummary(clientId), now = TF.now();
    if (!sum) return { tone: null, text: 'No sitting booked', next: null };
    var out, due = owing(sum), offer = !due && openOffer(sum, clientId);
    if (due) {
      var money = sel.sittingMoney(due);
      out = { tone: 'waiting', sitting: due, text: 'Balance due, ' + R.money(forClient ? money.payTotalCents : money.remainingCents) };
    } else if (offer) {
      out = { tone: 'waiting', text: 'Offer open, ' + dayTime(offer.start, now) };
    } else if (sum.next) {
      var s = sum.next, arrived = !!s.arrivedAt && !s.finishedAt;
      out = { icon: 'calendar', sitting: s, text: (arrived ? 'In the chair now, ' : dayTime(s.start, now) + ', ') + shortSitting(s) };
    } else if (sum.pendingPlan) out = { tone: 'waiting', text: forClient ? 'Quote ready, deposit not paid yet' : 'Quote sent, deposit not paid yet' };
    else if (sum.request && sum.request.status === 'new') out = { tone: 'attention', text: forClient ? 'Request sent, quote on its way' : 'New request, not quoted yet' };
    else if (sum.request && sum.request.status === 'lapsed') out = { tone: 'attention', text: 'The quote lapsed' };
    else out = { tone: null, text: 'No sitting booked' };
    out.next = sum.next || null;
    return out;
  }

  /* ================================================================ MESSAGES LIST */
  function rowLine(item, side) {
    var m = item.last, text = m.kind === 'pill' ? pillText(item.lastText, side) : clean(item.lastText);
    if (m.kind === 'text' && m.from === side) return 'You: ' + text;
    if (m.kind === 'request' && side === 'client') return 'You sent a request';
    return text;
  }
  /** The line of a search result: the message that matched, with the matched words marked. */
  function hitLine(hit) {
    var text = hit.text, at = text.toLowerCase().indexOf(hit.q), start = 0;
    if (at > 46) { start = text.lastIndexOf(' ', at - 22) + 1; if (start <= 0 || at - start > 40) start = at - 22; }
    return [(hit.mine ? 'You: ' : '') + (start ? '…' : '') + text.slice(start, at), h('mark', null, text.slice(at, at + hit.q.length)), text.slice(at + hit.q.length)];
  }
  function messageRow(item, side, who, route, hit) {
    var next = item.next, unread = item.unread, line = hit ? hitLine(hit) : rowLine(item, side);
    return h('button.msgs-row' + (unread ? '.is-unread' : ''), {
      onclick: function () { TF.router.go(route); }, 'data-key': 'row:' + item.thread.id,
      'aria-label': who.name + (unread ? ', ' + R.plural(unread, 'new message') : '') + ', ' + (hit ? 'matching message: ' + hit.text : rowLine(item, side))
    },
      ui.avatar(who, { size: 48 }),
      h('span.msgs-main', null,
        h('span.msgs-top', null, h('span.msgs-name.tf-clip', null, who.name), h('time.msgs-time', null, listTime(hit ? hit.at : item.last.at))),
        h('span.msgs-mid', null, h('span.msgs-last', null, line),
          unread ? h('span.msgs-unread', { 'aria-hidden': 'true' }, unread) : null),
        next ? h('span.msgs-next', null, ui.icon('calendar', 14), h('span.tf-clip', null, dayTime(next.start, TF.now()) + ', ' + sittingWords(next)))
          : (item.thread.blocked ? h('span.msgs-next', null, ui.icon('block', 14), h('span', null, 'Blocked')) : null)));
  }

  TF.screens.register('messages', {
    roles: ['artist', 'client'],
    render: function (el, params, ctx) {
      var side = role(), L = ctx.local, me = sel.me();
      el.appendChild(ui.topBar({ back: true }));

      if (side === 'client' && !me) {
        el.appendChild(ui.figure('No messages', 'Send ' + state().artist.first + ' your idea and the conversation starts here.'));
        el.appendChild(h('div', null, ui.button('See ' + state().artist.first + '’s page', { kind: 'primary', onClick: function () { TF.router.go('artist-page'); } })));
        return;
      }

      var items = side === 'artist' ? sel.threads('artist') : sel.threads('client').filter(function (i) { return i.client && i.client.id === me.id; });
      var unread = items.reduce(function (n, i) { return n + i.unread; }, 0);
      var waiting = items.filter(function (i) { return i.unread; }).map(function (i) { return side === 'artist' ? i.client.first : state().artist.first; });
      var cap;
      if (side === 'artist') {
        cap = !unread ? R.plural(items.length, 'conversation') + ', nothing waiting on you'
          : 'From ' + (waiting.length <= 2 ? waiting.join(' and ') : waiting.slice(0, 2).join(', ') + ' and ' + (waiting.length - 2) + ' more');
      } else cap = unread ? 'From ' + state().artist.first : 'Your conversation with ' + state().artist.first;
      el.appendChild(ui.figure(unread ? unread + ' unread' : 'All read', cap));

      var list = h('div.tf-card.tf-card--flush.msgs-list');
      function drawList() {
        ui.clear(list);
        var q = (L.q || '').trim().toLowerCase();
        var hits = {};
        function shownText(m) { return m.kind === 'pill' ? pillText(m.text, side) : clean(sel.messageText(m)); }
        var shown = items.filter(function (i) {
          if (!q) return true;
          var who = side === 'artist' ? i.client.name : state().artist.name;
          if (who.toLowerCase().indexOf(q) >= 0) return true;
          for (var k = i.thread.messages.length - 1; k >= 0; k--) {
            var m = i.thread.messages[k], text = shownText(m);
            if (text.toLowerCase().indexOf(q) >= 0) { hits[i.thread.id] = { text: text, q: q, at: m.at, mine: m.kind === 'text' && m.from === side }; return true; }
          }
          return false;
        });
        if (!shown.length) {
          list.appendChild(h('p.msgs-empty', null, q ? 'No one matches “' + (L.q || '').trim() + '”. Try a name or a word from a message.' : 'No conversations yet.'));
          return;
        }
        shown.forEach(function (i) {
          list.appendChild(messageRow(i, side, side === 'artist' ? i.client : artistPerson(), 'thread-' + i.client.id, hits[i.thread.id] || null));
        });
      }
      if (side === 'artist') {
        var input = ui.input({ key: 'msgs-search', value: L.q || '', placeholder: 'Search names and messages', label: 'Search conversations', enterkeyhint: 'search',
          onInput: function (v) { L.q = v; clear.hidden = !v; drawList(); } });
        var clear = h('button.msgs-search-clear', { 'aria-label': 'Clear search', hidden: !L.q, onclick: function () { L.q = ''; input.value = ''; clear.hidden = true; drawList(); input.focus(); } }, ui.icon('close', 16));
        el.appendChild(h('div.msgs-search', null, h('span.msgs-search-icon', { 'aria-hidden': 'true' }, ui.icon('search', 18)), input, clear));
      }
      drawList();
      el.appendChild(list);
    }
  });

  /* ================================================================ THREAD: the cards in the stream */
  function over(text) { return h('div.tf-over', null, text); }
  function fineLine(text) { return h('p.thread-fine', null, text); }

  function sittingDots(planId, closed) {
    var list = sel.planSittings(planId) || [];
    if (!list.length) return null;
    return h('ul.thread-sits' + (list.length > 1 ? '.thread-sits--grid' : ''), { 'aria-label': 'Sittings' }, list.map(function (s) {
      var gone = closed || s.status === 'cancelled' || s.status === 'no-show';
      var cls = gone ? '.is-gone' : s.status === 'completed' ? '.is-done' : s.status === 'confirmed' ? '.is-held' : '';
      var word = closed ? 'not booked' : s.status === 'completed' ? 'done' : s.status === 'confirmed' ? 'held' : s.status === 'no-show' ? 'no-show' : s.status === 'cancelled' ? 'cancelled' : 'not held yet';
      return h('li.thread-sit' + cls, null, h('i', { 'aria-hidden': 'true' }),
        h('span', null, h('b' + (gone ? '.tf-strike' : ''), null, R.fmtDate(s.start)),
          h('small' + (gone ? '.tf-strike' : ''), null, R.fmtTime(s.start) + (list.length > 1 ? '' : ', ' + R.fmtDuration(s.minutes))),
          h('span.thread-vh', null, ', ' + word)));
    }));
  }

  /** The chase timeline: three columns whose dots, labels, days and times sit on shared rows. */
  function chaseLine(planId) {
    var steps = sel.chase(planId), now = TF.now();
    if (!steps.length) return null;
    var firstOpen = -1, due = '';
    steps.forEach(function (s, i) { if (!s.done && !s.skipped && firstOpen < 0) firstOpen = i; });
    if (steps.status === 'pending') {
      var nudge = steps.filter(function (s) { return s.id === 'nudge' && !s.done && !s.skipped; })[0], lapse = steps[steps.length - 1];
      var day = nudge ? R.fmtDay(nudge.at, now) : '';
      due = nudge ? 'Reminder goes out ' + (relative(day) ? lower(day) : 'on ' + day) + ' at ' + R.fmtTime(nudge.at) : 'Held until ' + R.fmtDateTime(lapse.at);
    }
    return h('div.thread-chase-wrap', null,
      h('ol.thread-chase', { 'aria-label': 'What happens with this quote', style: { '--n': steps.length } }, steps.map(function (s, i) {
        var nudged = s.id === 'nudge' && s.done, d = R.fmtDay(s.at, now), next = steps[i + 1], over = steps.status !== 'pending';
        var missed = over && !s.done && !s.skipped;   /* the quote ended before this step happened */
        if (missed) s = { id: s.id, label: s.label, at: s.at, skipped: true };
        var cls = (s.done ? '.is-done' : i === firstOpen && !over ? '.is-next' : '') + (s.skipped ? '.is-skipped' : '') + (next && (next.done || over) ? '.is-lit' : '')
          + (s.id === 'paid' ? '.is-paid' : '') + (s.id === 'lapse' && steps.status === 'lapsed' ? '.is-lapsed' : '');
        return h('li' + cls, null, h('i', { 'aria-hidden': 'true' }),
          h('span', null, s.id === 'nudge' ? 'Reminder' : s.label),
          h('small', null, missed ? 'Not sent' : s.skipped ? 'Not needed' : nudged ? 'Sent ' + (relative(d) ? lower(d) : d) : d),
          h('small', null, s.skipped ? '' : R.fmtTime(s.at)));
      })),
      due ? h('p.thread-fine', null, due) : null);
  }

  var PLAN_STATUS = {
    pending: ['waiting', 'Waiting for the deposit'], accepted: ['paid', 'Deposit paid, date held'], lapsed: ['attention', 'Lapsed, the date was released'],
    declined: ['attention', 'Declined'], withdrawn: [null, 'Withdrawn'], refunded: [null, 'Refunded']
  };

  function proposalCard(m, V) {
    var p = sel.plan(m.planId);
    if (!p) return null;
    var pm = sel.planMoney(p.id), st = PLAN_STATUS[p.status] || [null, p.status], count = (p.sittings || []).length || 1;
    var bookNow = p.source === 'booknow', title = bookNow ? 'Booked online' : p.source === 'waitlist' ? 'Earlier time' : p.source === 'lastminute' ? 'Last-minute offer' : 'Quote';
    var deposit = pm.depositCents, balance = Math.max(0, pm.totalCents - deposit);
    var closed = p.status !== 'pending' && p.status !== 'accepted', latest = V.lastPlanId === p.id, artist = state().artist.first;
    var kids = [
      h('div.tf-line.tf-line--between.tf-line--top', null,
        h('div', null, over(title), h('h3.thread-card-title', null, p.serviceName)),
        h('div.thread-card-price', null, h('span.tf-num', null, R.moneyShort(pm.totalCents)), count > 1 ? h('small', null, R.plural(count, 'sitting')) : null)),
      ui.status(st[0], st[1]),
      sittingDots(p.id, closed),
      ui.splitBar({ key: 'thr-split:' + p.id, parts: [
        { value: deposit, tone: closed ? 'dim' : p.status === 'accepted' ? 'paid' : 'accent', label: p.status === 'accepted' ? 'Deposit paid' : 'Deposit ' + pm.pct + '%', amount: R.money(deposit) },
        { value: balance, tone: 'hatch', label: 'On the day', amount: R.money(balance) }] })
    ];
    /* an open quote is the same drawing the artist saw in the Quote sheet; status, chase and buttons go beneath */
    var shared = p.status === 'pending' && TF.parts.proposalPreview ? TF.parts.proposalPreview({ planId: p.id, side: V.side, title: title, name: V.client.first, key: 'thr-prop:' + p.id }) : null;
    if (shared) kids = [ui.status(st[0], st[1])];
    else if (p.status === 'pending') {
      kids.push(h('p.thread-pays', null, (V.side === 'client' ? 'You pay ' : V.client.first + ' pays '), h('b.tf-num', null, R.money(pm.payTodayCents)), ' today',
        h('small', null, 'Includes the ' + R.money(pm.feeCents) + ' booking fee')));
    }
    if (!bookNow && V.side === 'artist' && (p.status === 'pending' || p.status === 'lapsed')) kids.push(chaseLine(p.id));
    if (!bookNow && V.side === 'artist' && p.status === 'accepted' && p.sentAt && p.acceptedAt) kids.push(fineLine(R.sameDay(p.sentAt, p.acceptedAt) ? 'Sent and paid ' + R.fmtDate(p.sentAt) : 'Sent ' + R.fmtDate(p.sentAt) + ', paid ' + R.fmtDate(p.acceptedAt)));
    if (V.side === 'client' && p.status === 'pending') {
      kids.push(fineLine('Pay by ' + R.fmtDateTime(p.lapsesAt) + ' to keep ' + (sel.planSittings(p.id).length > 1 ? 'these dates' : 'this date')));
      kids.push(ui.button('Pay ' + R.money(pm.payTodayCents), { kind: 'white', block: true, icon: 'wallet', key: 'thr-pay:' + p.id,
        onClick: function () { TF.sheets.open('pay', { kind: 'deposit', planId: p.id }); } }));
    }
    if (V.side === 'artist' && p.status === 'pending' && !V.thread.blocked) {
      kids.push(h('div.thread-card-actions', null,
        ui.button(p.nudgedAt ? 'Reminder sent' : 'Remind now', { small: true, icon: 'bell', disabled: !!p.nudgedAt, key: 'thr-nudge:' + p.id, onClick: function () {
          var r = act('quote.nudge', { planId: p.id }); ui.toast(r.ok ? 'Reminder sent to ' + V.client.first : r.error);
        } }),
        ui.button('Withdraw', { small: true, kind: 'quiet', key: 'thr-withdraw:' + p.id, onClick: function () {
          var r = act('quote.withdraw', { planId: p.id });
          if (r.ok) ui.undoPill('Quote withdrawn', r.undo); else ui.toast(r.error);
        } })));
    }
    if (p.status === 'lapsed' && latest && !V.pending && !V.thread.blocked) {
      if (V.side === 'artist') {
        kids.push(ui.button('Quote again', { small: true, kind: 'primary', key: 'thr-requote:' + p.id, onClick: function () {
          TF.sheets.open('quote', p.requestId ? { requestId: p.requestId } : { clientId: p.clientId });
        } }));
      } else {
        var asked = V.thread.messages.some(function (x) { return x.kind === 'text' && x.from === 'client' && x.at >= p.lapsesAt && clean(x.text) === ASK_AGAIN; });
        if (asked) kids.push(fineLine('You asked ' + artist + ' for a new quote. It will arrive here.'));
        else kids.push(ui.button('Ask ' + artist + ' for a new quote', { kind: 'white', block: true, key: 'thr-askquote:' + p.id, onClick: function () { send(V, ASK_AGAIN, null); } }));
      }
    }
    if (shared) { shared.classList.add('thread-card', 'thread-card--quote'); kids.forEach(function (k) { if (k) shared.appendChild(k); }); return shared; }
    return h('div.tf-card.thread-card' + (closed ? '.thread-card--closed' : ''), null, h('div.tf-stack', null, kids));
  }
  var ASK_AGAIN = 'The quote lapsed before I could pay. Could I have a new one, please?';

  function payreqCard(m, V) {
    var s = sel.sitting(m.sittingId);
    if (!s) return null;
    var tr = sel.tracker(s.id) || { step: 0, amountCents: 0 }, money = sel.sittingMoney(s), paid = tr.step >= 3;
    var amount = paid ? (tr.amountCents || (s.priceCents - s.depositCents)) : (money.remainingCents || tr.amountCents);
    var kids = [
      h('div.tf-line.tf-line--between.tf-line--top', null,
        h('div', null, over('Balance request'), h('h3.thread-card-title', null, s.serviceName + (s.total > 1 ? ', ' + s.index + ' of ' + s.total : ''))),
        h('div.thread-card-price', null, h('span.tf-num', null, R.money(amount)), h('small', null, R.fmtDate(s.start)))),
      ui.steps({ labels: ['Sent', 'Seen', tr.cash ? 'Paid in cash' : 'Paid'], current: tr.step, label: 'Balance request progress' })
    ];
    if (paid) kids.push(ui.status('paid', tr.cash ? 'Paid in cash, nothing more to do' : 'Paid in full'));
    else if (V.side === 'client') {
      kids.push(h('p.thread-pays', null, 'You pay ', h('b.tf-num', null, R.money(money.payTotalCents)),
        h('small', null, 'Includes the ' + R.money(money.feeCents) + ' booking fee')));
      kids.push(ui.button('Pay ' + R.money(money.payTotalCents), { kind: 'white', block: true, icon: 'wallet', key: 'thr-bal:' + s.id,
        onClick: function () { TF.sheets.open('pay', { kind: 'balance', sittingId: s.id }); } }));
    } else {
      kids.push(ui.status('waiting', tr.step >= 2 ? V.client.first + ' has seen it' : 'Waiting for ' + V.client.first + ' to open it'));
      if (!V.thread.blocked) kids.push(h('div.thread-card-actions', null, ui.button('Send the link again', { small: true, icon: 'link', key: 'thr-resend:' + s.id, onClick: function () {
        var r = act('sitting.resend', { sittingId: s.id }); ui.toast(r.ok ? 'Balance link sent to ' + V.client.first + ' again' : r.error);
      } })));
    }
    return h('div.tf-card.thread-card', null, h('div.tf-stack', null, kids));
  }

  function moveCard(m, V) {
    var mv = sel.move(m.moveId);
    if (!mv) return null;
    var s = sel.sitting(mv.sittingId), first = V.client.first, artist = state().artist.first, kept = mv.status !== 'pending' && mv.status !== 'agreed';
    var st = mv.status === 'pending' ? ['waiting', V.side === 'artist' ? first + ' is waiting for your answer' : 'Waiting for ' + artist + ' to answer']
      : mv.status === 'agreed' ? ['paid', 'Agreed, the sitting has moved']
        : mv.status === 'declined' ? ['attention', V.side === 'artist' ? 'Declined, the time stays as it was' : artist + ' could not move it, your time stays']
          : [null, 'Replaced by a newer request'];
    var kids = [
      over(V.side === 'artist' ? first + ' asked to move' : 'You asked to move'),
      h('div.thread-move', null,
        h('span.thread-move-from', null, h('small', null, kept ? 'Stays' : 'From'), h(kept ? 'b' : 'span.tf-strike', null, R.fmtDate(mv.from)), h(kept ? 'b' : 'span.tf-strike', null, R.fmtTime(mv.from))),
        h('span.thread-move-arrow', { 'aria-hidden': 'true' }, ui.icon('arrow-right', 18)),
        h('span.thread-move-to', null, h('small', null, kept ? 'Asked for' : 'To'), h(kept ? 'span.tf-strike' : 'b', null, R.fmtDate(mv.to)), h(kept ? 'span.tf-strike' : 'b', null, R.fmtTime(mv.to)))),
      s ? fineLine(s.serviceName + (s.total > 1 ? ', sitting ' + s.index + ' of ' + s.total : '') + ', ' + R.fmtDuration(s.minutes)) : null,
      ui.status(st[0], st[1])
    ];
    if (V.side === 'artist' && mv.status === 'pending') {
      kids.push(h('div.thread-card-actions.thread-card-actions--fill', null,
        ui.button('Agree', { kind: 'primary', key: 'thr-agree:' + mv.id, label: 'Agree to move to ' + R.fmtDateTime(mv.to), onClick: function () {
          var r = act('move.answer', { moveId: mv.id, agree: true });
          if (r.ok) ui.undoPill('Moved to ' + R.fmtDateTime(mv.to), r.undo); else ui.toast(r.error);
        } }),
        ui.button('Decline', { key: 'thr-decline:' + mv.id, label: 'Decline the move', onClick: function () {
          var r = act('move.answer', { moveId: mv.id, agree: false });
          if (r.ok) ui.undoPill('Declined, ' + first + ' has been told', r.undo); else ui.toast(r.error);
        } })));
    }
    return h('div.tf-card.thread-card', null, h('div.tf-stack', null, kids));
  }

  function offerCard(m, V) {
    var o = sel.offer(m.offerId);
    if (!o) return null;
    var e = sel.offerEntry(o.id, V.client.id), entry = e ? e.entry : null, mine = o.takenBy === V.client.id;
    var st = o.status === 'open' ? ['waiting', V.side === 'artist' ? 'Offered to ' + o.entries.length + ', first deposit wins' : 'Open, the first deposit takes it']
      : o.status === 'taken' ? (mine ? ['paid', 'Taken, deposit paid'] : [null, V.side === 'artist' ? 'Taken by someone else' : 'Someone else took this time'])
        : o.status === 'withdrawn' ? [null, 'Withdrawn'] : [null, 'This time has passed'];
    var kids = [
      over(o.kind === 'waitlist' ? 'An earlier time opened' : 'Last-minute offer' + (o.discountPct ? ', ' + o.discountPct + '% off' : '')),
      h('h3.thread-card-title', null, R.fmtDateTime(o.start)),
      entry ? fineLine((e.service ? e.service.name + ', ' : '') + R.fmtDuration(entry.minutes) + ', ' + R.moneyShort(entry.priceCents)
        + (o.fullPriceCents && o.fullPriceCents > entry.priceCents ? ' instead of ' + R.moneyShort(o.fullPriceCents) : '')) : null,
      ui.status(st[0], st[1])
    ];
    if (V.side === 'client' && o.status === 'open' && e) {
      kids.push(ui.button('Take it, pay ' + R.money(e.payTodayCents), { kind: 'white', block: true, icon: 'wallet', key: 'thr-offer:' + o.id,
        onClick: function () { TF.sheets.open('pay', { kind: 'offer', offerId: o.id }); } }));
      kids.push(fineLine(R.money(entry.depositCents) + ' deposit plus the ' + R.money(e.feeCents) + ' booking fee'));
    }
    return h('div.tf-card.thread-card', null, h('div.tf-stack', null, kids));
  }

  var REQ_STATUS = { 'new': 'New', quoted: 'Quoted', booked: 'Booked', lapsed: 'Lapsed', declined: 'Declined' };
  function requestCard(m, V) {
    var r = sel.request(m.requestId);
    if (!r) return null;
    var photos = r.photos || [], canQuote = V.side === 'artist' && (r.status === 'new' || (r.status === 'lapsed' && !V.lastPlanId)) && !V.thread.blocked;
    function quote() { TF.sheets.open('quote', { requestId: r.id }); }
    var facts = [r.placement].concat(r.styles || []).filter(function (x) { return x && x !== 'Not sure yet'; });
    var card = ui.postcard({ photo: photos[0] || null, hue: V.client.hue, wide: true, name: V.side === 'artist' ? V.client.first + '’s idea' : 'Your idea',
      sub: [r.size, r.when ? lower(r.when) : null].filter(Boolean).join(', '), tag: REQ_STATUS[r.status] || null, tagRight: photos.length > 1 ? photos.length + ' photos' : null,
      lapsed: r.status === 'lapsed', onClick: canQuote ? quote : null, label: canQuote ? 'Quote ' + V.client.first + '’s request' : null, key: 'thr-req:' + r.id });
    return h('div.tf-card.tf-card--flush.thread-card.thread-req', null, card,
      h('div.thread-req-body', null,
        h('p.thread-req-idea', null, r.idea),
        facts.length ? h('div.tf-wrap.thread-req-facts', null, facts.map(function (f) { return ui.chip(f, { fact: true }); })) : null,
        canQuote ? ui.button(r.status === 'lapsed' ? 'Quote again' : 'Quote this', { kind: 'primary', block: true, key: 'thr-quote:' + r.id, onClick: quote }) : null));
  }

  function pillNode(m, V) {
    var t = pillText(m.text, V.side);
    var tone = /\b(reminder|link sent)\b/i.test(t) ? null
      : /could not|you kept|cancel|refund|no-show|lapsed|declin|withdrawn|gone to someone|been taken/i.test(t) ? 'attention'
        : /\b(deposit paid|balance paid|paid in (full|cash)|forms signed|booked|nothing left to pay|is held)\b/i.test(t) ? 'paid' : null;
    return h('div.thread-pill', null, tone ? h('i.tf-dot.tf-dot--' + tone) : null, h('span', null, t));
  }

  function openPhoto(id) {
    var p = TF.data.photo(id);
    ui.sheet.open({ title: 'Photo', label: 'Photo', render: function (body) {
      body.appendChild(ui.photo(id, { eager: true, radius: 20 }));
      if (p && p.shows) body.appendChild(h('p.tf-sub', null, p.shows));
    } });
  }
  function textNode(m, V) {
    var parts = splitPhoto(m.text), mine = m.from === V.side, kids = [];
    if (parts.photo) {
      var p = TF.data.photo(parts.photo);
      kids.push(h('button.thread-shot', { 'data-key': 'thr-shot:' + m.id, 'aria-label': 'Open photo: ' + (p ? p.shows : 'photo'), onclick: function () { openPhoto(parts.photo); } },
        ui.photo(parts.photo, { ratio: p && p.w > p.h ? '4 / 3' : '4 / 5', radius: 18 })));
    }
    if (parts.text) kids.push(h('div.thread-bubble', null, parts.text));
    return h('div.thread-msg' + (mine ? '.is-mine' : '.is-theirs'), null, kids);
  }

  function messageNode(m, V) {
    if (m.kind === 'pill') return pillNode(m, V);
    if (m.kind === 'text') return textNode(m, V);
    var card = m.kind === 'proposal' ? proposalCard(m, V) : m.kind === 'payreq' ? payreqCard(m, V) : m.kind === 'move' ? moveCard(m, V)
      : m.kind === 'offer' ? offerCard(m, V) : m.kind === 'request' ? requestCard(m, V) : null;
    if (!card) return null;
    return h('div.thread-msg.thread-msg--card' + (m.from === V.side ? '.is-mine' : '.is-theirs'), null, card);
  }

  /* ================================================================ THREAD: header, stream, composer */
  function whoIsIt(params) { return role() === 'artist' ? sel.client(params.id) : sel.me(); }
  function view(ctx) {
    var c = whoIsIt(ctx.params);
    if (!c) return null;
    var t = sel.thread(c.id), side = role();
    var by = (state().ui || {})['blockedBy:' + t.id] || null;
    var lastPlanId = null, pending = false;
    t.messages.forEach(function (m) { if (m.kind === 'proposal' && sel.plan(m.planId)) { lastPlanId = m.planId; if (sel.plan(m.planId).status === 'pending') pending = true; } });
    return { side: side, client: c, thread: t, local: ctx.local, blockedByMe: t.blocked && (!by || by === side), otherPerson: side === 'artist' ? c : artistPerson(),
      lastPlanId: lastPlanId, pending: pending };
  }

  function quoteParams(V) {
    var sum = sel.clientSummary(V.client.id), r = sum && sum.request;
    return r && (r.status === 'new' || r.status === 'lapsed') ? { requestId: r.id } : { clientId: V.client.id };
  }

  function drawHead(V) {
    var L = V.local, head = L.nodes.head, who = V.otherPerson, pin = pinned(V.client.id, V.side === 'client');
    var sig = [V.side, who.name, who.hue, pin.text, pin.tone, pin.icon, pin.sitting ? pin.sitting.id : '', V.thread.blocked ? 1 : 0].join('~');
    if (sig === L.headSig) return;
    L.headSig = sig;
    ui.clear(head);
    var right = [];
    if (V.side === 'artist' && !V.thread.blocked) {
      var quote = ui.button('Quote', { kind: 'primary', small: true, key: 'thr-quote-top', label: 'Quote ' + V.client.first,
        onClick: function () { TF.sheets.open('quote', quoteParams(V)); } });
      quote.classList.add('thread-quote');
      right.push(quote);
    }
    /* the same info button is kept across redraws, so a closing sheet can hand the focus back to it */
    if (!L.infoBtn) L.infoBtn = ui.iconButton('info', 'About this conversation: report or block', { glass: true, key: 'thr-info', onClick: function () { TF.sheets.open('thread-info', { clientId: L.clientId }); } });
    right.push(L.infoBtn);
    head.appendChild(ui.topBar({ back: true, right: right }));
    head.appendChild(h('button.thread-who', { 'data-key': 'thr-who', 'aria-label': who.name + ', ' + pin.text, onclick: function () {
      if (V.side === 'client') TF.router.go('my-booking');
      else if (pin.sitting) TF.sheets.open('sitting', { id: pin.sitting.id });
      else TF.sheets.open('client-card', { id: V.client.id });
    } },
      ui.avatar(who, { size: 40 }),
      h('span.thread-who-main', null, h('span.thread-who-name.tf-clip', null, who.name),
        h('span.thread-who-pin', null, pin.tone ? h('i.tf-dot.tf-dot--' + pin.tone) : pin.icon ? ui.icon(pin.icon, 14) : null, h('span', null, pin.text))),
      h('span.thread-who-go', { 'aria-hidden': 'true' }, ui.icon('forward', 18))));
  }

  function typingNode(V) {
    return h('div.thread-msg.is-theirs.is-new', { role: 'status', 'aria-label': V.otherPerson.first + ' is typing' }, h('div.thread-bubble.thread-typing', null, h('i'), h('i'), h('i')));
  }

  function drawStream(V, toBottom, wasBottom) {
    var L = V.local, stream = L.nodes.stream, msgs = V.thread.messages, now = TF.now();
    var first = !L.seen, seen = L.seen || {};
    var atBottom = wasBottom, top = stream.scrollTop;
    if (L.awaitFrom != null && msgs.some(function (m, i) { return i >= L.awaitFrom && m.from === other(V.side); })) stopTyping(L);
    ui.clear(stream);
    stream.appendChild(h('div.thread-start', null, V.side === 'artist' ? 'Your conversation with ' + V.client.first : 'Your conversation with ' + state().artist.first + ' at ' + state().artist.business));
    var lastDay = null, grew = false;
    msgs.forEach(function (m, i) {
      var day = R.dayKey(m.at);
      if (day !== lastDay) { lastDay = day; stream.appendChild(h('div.thread-day', null, R.fmtDay(m.at, now))); }
      var node = messageNode(m, V);
      if (!node) return;
      if (!first && !seen[m.id]) { node.classList.add('is-new'); grew = true; }
      seen[m.id] = true;
      stream.appendChild(node);
      var next = msgs[i + 1];
      if (m.kind === 'text' && (!next || next.kind !== 'text' || next.from !== m.from || next.at - m.at > 10 * 60000 || R.dayKey(next.at) !== day)) {
        stream.appendChild(h('div.thread-time' + (m.from === V.side ? '.is-mine' : ''), null, R.fmtTime(m.at)));
      }
    });
    if (!msgs.length) stream.appendChild(h('div.thread-pill', null, h('span', null, 'Nothing here yet. Say hello.')));
    if (L.typing && !V.thread.blocked) stream.appendChild(typingNode(V));
    L.seen = seen;
    if (first || toBottom || grew || atBottom) { stream.scrollTop = stream.scrollHeight; L.pinned = true; } else stream.scrollTop = top;
  }

  function stopTyping(L) { L.typing = false; L.awaitFrom = null; clearTimeout(L.typeOn); clearTimeout(L.typeOff); }

  function quickReplies(V) {
    var sum = sel.clientSummary(V.client.id), now = TF.now(), next = sum && sum.next, today = next && R.sameDay(next.start, now);
    if (V.side === 'artist') {
      if (today) return ['Running 10 minutes late', 'See you soon', 'Eat well before you come in'];
      if (sum && sum.pendingPlan) return ['The quote holds your date for 48 hours', 'Any questions about the quote?', 'Thanks, got it'];
      if (sum && sum.request && sum.request.status === 'new') return ['Thanks, I will quote this today', 'Can you send a photo of the spot?', 'How big are you thinking?'];
      return ['Thanks, got it', 'Can you send a photo of how it is healing?', 'I will reply after this sitting'];
    }
    if (today) return ['On my way', 'Running a few minutes late', 'What should I bring?'];
    if (sum && sum.pendingPlan) return ['Thanks Jess', 'How much is the balance on the day?', 'Is the date flexible?'];
    if (next) return ['Thanks Jess', 'What should I bring?', 'Can I move my time?'];
    if (sum && sum.last) return ['Healing well, thank you', 'It is a bit red, is that normal?', 'Can I book the next one?'];
    return ['Thanks Jess', 'How much would it cost?', 'When is your next opening?'];
  }

  /* the store keeps 2,000 characters of a message; the invisible photo tail must always fit inside them */
  var MAX_TEXT = 2000, MAX_TYPED = Math.min(1980, MAX_TEXT - photoIds().length - 1);
  function send(V, text, photo) {
    var L = V.local, body = String(text || '').trim();
    if (!body && !photo) return false;
    if (photo) { var tail = encodePhoto(photo); body = (body || PHOTO_WORDS).slice(0, MAX_TEXT - tail.length) + tail; }
    var r = act('message.send', { threadId: V.thread.id, text: body });
    if (!r.ok) { ui.toast(r.error); return false; }
    stopTyping(L);
    L.awaitFrom = sel.thread(V.client.id).messages.length;
    L.toBottom = true;
    L.typeOn = setTimeout(function () { L.typing = true; if (L.redraw) L.redraw(true); }, 550);
    L.typeOff = setTimeout(function () { stopTyping(L); if (L.redraw) L.redraw(false); }, 4200);
    return true;
  }

  function openPicker(V, done) {
    ui.sheet.open({ title: 'Add a photo', label: 'Add a photo', render: function (body, handle) {
      body.appendChild(h('p.tf-sub', null, 'Sample photos stand in for your camera roll in this demo.'));
      body.appendChild(h('div.thread-picker', null, TF.data.SAMPLE_PICKER.map(function (id) {
        var p = TF.data.photo(id);
        return h('button.thread-pick', { 'aria-label': 'Attach: ' + (p ? p.shows : id), onclick: function () { handle.close(); done(id); } }, ui.photo(id, { ratio: '1 / 1', radius: 14, alt: '' }));
      })));
    } });
  }

  function drawFoot(V) {
    var L = V.local, foot = L.nodes.foot;
    var sig = [V.thread.blocked ? (V.blockedByMe ? 'mine' : 'theirs') : 'open', V.side, quickReplies(V).join('|')].join('~');
    if (sig === L.footSig) return;
    L.footSig = sig;
    ui.clear(foot);
    if (V.thread.blocked) {
      var name = V.otherPerson.first;
      foot.appendChild(h('div.tf-card.tf-card--tight.thread-blocked', { role: 'status' },
        h('span.thread-blocked-icon', { 'aria-hidden': 'true' }, ui.icon('block', 20)),
        h('div.tf-grow', null,
          h('p.thread-blocked-title', null, V.blockedByMe ? 'You blocked ' + name : name + ' has paused this conversation'),
          h('p.tf-sub', null, V.blockedByMe ? 'Neither of you can send messages. Bookings and payments stay as they are.'
            : 'You cannot send messages here for now. ' + unaffected(V))),
        V.blockedByMe ? ui.button('Unblock', { small: true, key: 'thr-unblock', label: 'Unblock ' + name, onClick: function () { L.focusNext = 'thr-input'; setBlocked(V, false); } }) : null));
      return;
    }
    var chips = h('div.thread-quick', { 'data-keep-scroll': 'thr-quick', role: 'group', 'aria-label': 'Quick replies' }, quickReplies(V).map(function (q) {
      return ui.chip(q, { onClick: function () { var v = view({ params: L.params, local: L }); if (v) send(v, q, null); }, key: 'thr-q:' + q });
    }));
    chips.querySelectorAll('button').forEach(function (b) { b.removeAttribute('aria-pressed'); });
    var tray = h('div.thread-tray', { hidden: true });
    var sendBtn = h('button.thread-send', { 'aria-label': 'Send message', 'data-key': 'thr-send', disabled: true }, ui.icon('arrow-up', 20));
    var input = h('textarea.thread-input', { rows: 1, 'data-key': 'thr-input', placeholder: 'Message ' + V.otherPerson.first, 'aria-label': 'Message ' + V.otherPerson.first, maxlength: MAX_TYPED, enterkeyhint: 'send', autocomplete: 'off' });
    input.value = L.draft || '';
    function sync() {
      input.style.height = 'auto'; input.style.height = Math.min(108, input.scrollHeight) + 'px';
      /* keep the line being typed whole when the draft is taller than the field */
      if (input.selectionEnd >= input.value.length) input.scrollTop = input.scrollHeight;
      sendBtn.disabled = !(input.value.trim() || L.attach);
      ui.clear(tray); tray.hidden = !L.attach;
      if (L.attach) {
        tray.appendChild(h('div.thread-tray-item', null, ui.photo(L.attach, { ratio: '1 / 1', radius: 12, alt: '' }),
          h('button.thread-tray-x', { 'aria-label': 'Remove the photo', onclick: function () { L.attach = null; sync(); input.focus(); } }, ui.icon('close', 14))));
        tray.appendChild(h('span.tf-sub', null, 'Ready to send. Add a note if you like.'));
      }
    }
    function go() {
      var v = view({ params: L.params, local: L });
      if (!v) return;
      if (send(v, input.value, L.attach)) { L.draft = ''; L.attach = null; input.value = ''; sync(); }
      input.focus();
    }
    input.addEventListener('input', function () { L.draft = input.value; sync(); });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); go(); } });
    sendBtn.addEventListener('click', go);
    var attach = h('button.thread-attach', { 'aria-label': 'Add a photo', 'data-key': 'thr-attach', onclick: function () {
      openPicker(V, function (id) { L.attach = id; sync(); setTimeout(function () { input.focus(); }, 60); });
    } }, ui.icon('image', 22));
    foot.appendChild(chips);
    foot.appendChild(tray);
    foot.appendChild(h('div.thread-compose', null, attach, h('div.thread-field', null, input, sendBtn)));
    sync();
  }

  function unaffected(V) { return V.side === 'artist' ? V.otherPerson.first + '’s bookings and payments are not affected.' : 'Your booking and payments are not affected.'; }
  function setBlocked(V, on) {
    act('ui.set', { key: 'blockedBy:' + V.thread.id, value: on ? V.side : null });
    var r = act('thread.block', { threadId: V.thread.id, on: on });
    if (!r.ok) { ui.toast(r.error); return; }
    if (!on) ui.toast(V.otherPerson.first + ' is unblocked');   /* blocking is confirmed by the card that appears, a toast would cover it */
  }

  function markRead(V, el) {
    var n = V.side === 'artist' ? V.thread.unreadArtist : V.thread.unreadClient;
    if (!n) return;
    var id = V.thread.id;
    setTimeout(function () { if (el.isConnected && !el.classList.contains('is-leaving')) act('thread.read', { threadId: id }); }, 0);
  }

  function reset(L) { stopTyping(L); if (L.observer) { L.observer.disconnect(); L.observer = null; } L.nodes = null; L.seen = null; L.footSig = null; L.headSig = null; L.infoBtn = null; }

  /** After a redraw the node that had the focus is gone. Put the focus back on its replacement (same data-key),
      or, for someone using the keyboard, on the nearest sensible thing. */
  function refocus(el, L, key) {
    var node = key ? byKey(el, key) : null, want = L.focusNext;
    L.focusNext = null;
    if (want && L.kbd && focusOn(byKey(el, want))) return;
    if (node && !node.disabled && focusOn(node)) return;
    if (!L.kbd) return;
    var card = node && node.closest ? node.closest('.thread-card') : null, near = card ? card.querySelector('button:not(:disabled)') : null;
    if (near && focusOn(near)) return;
    focusOn(L.nodes.stream);
  }

  function update(el, ctx, toBottom) {
    var L = ctx.local, V = view(ctx);
    if (!V || !L.nodes || V.client.id !== L.clientId) { reset(L); ui.clear(el); build(el, ctx); return; }
    var stream = L.nodes.stream, act = document.activeElement, inside = !!act && act !== el && el.contains(act) && act !== stream;
    var key = inside ? act.getAttribute('data-key') : null;
    var wasBottom = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 140;
    toBottom = toBottom || L.toBottom; L.toBottom = false;
    drawHead(V);
    drawFoot(V);                       /* the composer first: its height decides how tall the stream is */
    drawStream(V, toBottom, wasBottom);
    if (inside && !el.contains(document.activeElement)) refocus(el, L, key);
    markRead(V, el);
  }

  function build(el, ctx) {
    var L = ctx.local, V = view(ctx);
    L.params = ctx.params;
    if (!V) {
      el.classList.remove('thread-live');
      el.appendChild(ui.topBar({ back: true }));
      el.appendChild(ui.notice('No conversation here', role() === 'artist' ? 'This person is not in your client list any more.' : 'Send ' + state().artist.first + ' your idea and the conversation starts here.',
        ui.button(role() === 'artist' ? 'All messages' : 'See ' + state().artist.first + '’s page', { kind: 'primary', onClick: function () { TF.router.go(role() === 'artist' ? 'messages' : 'artist-page'); } })));
      return;
    }
    el.classList.add('thread-live');
    L.clientId = V.client.id;
    L.nodes = { head: h('div.thread-head'), stream: h('div.thread-stream', { role: 'log', 'aria-label': 'Messages', tabindex: '0' }), foot: h('div.thread-foot') };
    el.appendChild(L.nodes.head); el.appendChild(L.nodes.stream); el.appendChild(L.nodes.foot);
    L.redraw = function (toBottom) { if (el.isConnected) update(el, ctx, toBottom); };
    if (!el._threadKeys) {
      el._threadKeys = true;
      el.addEventListener('keydown', function () { ctx.local.kbd = true; }, true);
      el.addEventListener('pointerdown', function () { ctx.local.kbd = false; }, true);
    }
    update(el, ctx, true);
    /* stay pinned to the newest message while photos settle, the composer grows or the keyboard opens */
    var stream = L.nodes.stream;
    L.pinned = true;
    stream.addEventListener('scroll', function () { L.pinned = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 60; }, { passive: true });
    function pin() { if (stream.isConnected && L.pinned) stream.scrollTop = stream.scrollHeight; }
    if (window.ResizeObserver) { L.observer = new ResizeObserver(pin); L.observer.observe(stream); }
    [60, 300].forEach(function (ms) { setTimeout(pin, ms); });
  }

  TF.screens.register('thread', {
    roles: ['artist', 'client'],
    render: function (el, params, ctx) { reset(ctx.local); build(el, ctx); },
    onState: function (st, el, ctx) { update(el, ctx, false); },
    onLeave: function (el, ctx) { stopTyping(ctx.local); ctx.local.redraw = null; if (ctx.local.observer) { ctx.local.observer.disconnect(); ctx.local.observer = null; } }
  });

  /* ================================================================ INFO SHEET: report and block */
  var REASONS = ['Spam', 'Rude or abusive', 'Asked to pay outside Tattoi', 'Unwanted photos', 'Something else'];

  TF.sheets.register('thread-info', {
    bare: true, label: 'About this conversation',
    render: function (el, params, ctx) {
      var side = role(), c = side === 'artist' ? sel.client(params.clientId) : sel.me(), L = ctx.local;
      if (!c) { el.appendChild(h('p.tf-sub', null, 'This conversation is no longer here.')); return; }
      var t = sel.thread(c.id), who = side === 'artist' ? c : artistPerson(), a = state().artist;
      var V = { side: side, client: c, thread: t, otherPerson: who };
      var by = (state().ui || {})['blockedBy:' + t.id] || null, mineBlock = t.blocked && (!by || by === side);
      var pin = pinned(c.id, side === 'client');
      var mine = (state().ui || {})['report:' + t.id + ':' + side] || null;
      if (!mine && t.reportedAt && (state().ui || {})['reportedBy:' + t.id] === side) mine = { reason: t.reportReason, at: t.reportedAt };
      function focusSoon(key) { L.focusKey = key; clearTimeout(L.focusTimer); L.focusTimer = setTimeout(function () { L.focusKey = null; }, 600); }

      el.appendChild(h('div.thread-info-head', null, ui.avatar(who, { size: 64 }),
        h('h2.tf-title', null, who.name),
        h('p.tf-sub', null, side === 'artist' ? pin.text : a.business + ', ' + a.city)));

      el.appendChild(h('div.tf-card.tf-card--flush.thread-info-rows', null, side === 'artist'
        ? [ui.row({ lead: h('span.thread-info-icon', null, ui.icon('user', 20)), title: 'Client card', sub: 'Spend, tags and notes', chevron: true, key: 'ti-card', onClick: function () { ctx.close(); TF.sheets.open('client-card', { id: c.id }); } }),
          pin.next ? ui.row({ lead: h('span.thread-info-icon', null, ui.icon('calendar', 20)), title: 'Next sitting', sub: dayTime(pin.next.start, TF.now()), chevron: true, key: 'ti-sit', onClick: function () { ctx.close(); TF.sheets.open('sitting', { id: pin.next.id }); } }) : null]
        : [ui.row({ lead: h('span.thread-info-icon', null, ui.icon('home', 20)), title: 'My booking', sub: pin.text, chevron: true, key: 'ti-book', onClick: function () { ctx.close(); TF.router.go('my-booking'); } }),
          ui.row({ lead: h('span.thread-info-icon', null, ui.icon('user', 20)), title: a.first + '’s page', sub: '@' + String(a.handle || '').replace(/^@/, ''), chevron: true, key: 'ti-page', onClick: function () { ctx.close(); TF.router.go('artist-page'); } })]));

      /* report */
      var report = h('div.tf-card.thread-info-card');
      if (mine) {
        report.appendChild(h('div.tf-stack.tf-stack--tight.thread-info-done', { role: 'status', tabindex: '-1', 'data-key': 'ti-reported' },
          h('h3.thread-info-h', null, 'Reported'),
          ui.status('paid', 'Thanks. We review reports within 24 hours'),
          h('p.tf-sub', null, 'Reason: ' + lower(mine.reason || 'not given') + ', sent ' + R.fmtAgo(mine.at, TF.now()) + '. ' + who.first + ' is not told.')));
      } else if (!L.reporting) {
        report.appendChild(h('div.tf-line.tf-line--between', null,
          h('div.tf-grow', null, h('h3.thread-info-h', null, 'Report ' + who.first), h('p.tf-sub', null, 'Tell us if something is wrong. ' + who.first + ' is not told.')),
          ui.button('Report', { small: true, icon: 'shield', key: 'ti-report', onClick: function () { L.reporting = true; focusSoon('ti-reasons:0'); ctx.rerender(); } })));
      } else {
        var sendBtn = ui.button('Send report', { kind: 'primary', disabled: !L.reason, key: 'ti-send', onClick: function () {
          var reason = L.reason;
          focusSoon('ti-reported');
          act('ui.set', { key: 'reportedBy:' + t.id, value: side });
          act('ui.set', { key: 'report:' + t.id + ':' + side, value: { reason: reason, at: +TF.now() } });
          var r = act('thread.report', { threadId: t.id, reason: reason });
          if (!r.ok) { act('ui.set', { key: 'report:' + t.id + ':' + side, value: null }); ui.toast(r.error); } else { L.reporting = false; L.reason = null; ctx.rerender(); }
        } });
        report.appendChild(h('div.tf-stack', null,
          h('div', null, h('h3.thread-info-h', null, 'What is wrong?'), h('p.tf-sub', null, 'Pick the closest reason. ' + who.first + ' is not told.')),
          ui.chips({ options: REASONS, value: L.reason || null, label: 'Reason for the report', key: 'ti-reasons', onChange: function (v) { L.reason = v; sendBtn.disabled = !v; } }),
          h('div.thread-card-actions.thread-card-actions--fill', null,
            ui.button('Not now', { kind: 'quiet', key: 'ti-cancel', onClick: function () { L.reporting = false; L.reason = null; focusSoon('ti-report'); ctx.rerender(); } }),
            sendBtn)));
      }
      el.appendChild(report);

      /* block */
      var block = h('div.tf-card.thread-info-card');
      if (t.blocked && !mineBlock) {
        block.appendChild(h('div.tf-stack.tf-stack--tight', null, h('h3.thread-info-h', null, 'Conversation paused'),
          h('p.tf-sub', null, who.first + ' has paused this conversation. ' + unaffected(V))));
      } else {
        block.appendChild(h('div.tf-line.tf-line--between', null,
          h('div.tf-grow', null, h('h3.thread-info-h', null, t.blocked ? who.first + ' is blocked' : 'Block ' + who.first),
            h('p.tf-sub', null, t.blocked ? 'Neither of you can send messages here. Unblock to pick the conversation back up.'
              : 'Stops messages both ways. Bookings and payments already made stay as they are.')),
          ui.button(t.blocked ? 'Unblock' : 'Block', { small: true, icon: t.blocked ? null : 'block', kind: t.blocked ? 'primary' : null, key: 'ti-block', label: (t.blocked ? 'Unblock ' : 'Block ') + who.first,
            onClick: function () { focusSoon('ti-block'); setBlocked(V, !t.blocked); } })));
      }
      el.appendChild(block);
      if (L.focusKey && el.isConnected) focusOn(byKey(el, L.focusKey));
    }
  });
})();
