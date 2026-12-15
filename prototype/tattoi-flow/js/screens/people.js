/* Tattoi Flow: People. Clients as orbs with rings in four calm rows, search, the client card sheet
   ('client-card', { id }) and Add someone ('person-add', { name? }). */
(function () {
  'use strict';
  var TF = window.TF, ui = TF.ui, h = ui.h, R = TF.rules, sel = TF.sel;

  var GROUPS = [
    { key: 'thisWeek', title: 'This week' }, { key: 'thisMonth', title: 'This month' }, { key: 'later', title: 'Later' },
    { key: 'dueBack', title: 'Due back', note: 'Suggested for you' }, { key: 'other', title: 'Not booked yet' }
  ];

  function projectText(s) {
    if (!s.project) return '';
    return s.project.total > 1 ? s.project.name + ', ' + s.project.done + ' of ' + s.project.total + ' sittings done' : s.project.name + (s.project.done ? ', done' : '');
  }
  function dueText(s) {
    if (s.project && s.project.unfinished) return s.project.done + ' of ' + s.project.total + ' done';
    return s.reason || 'Due back';
  }
  function otherText(s) {
    if (s.pendingPlan) return 'Quote sent';
    if (s.request && s.request.status === 'new') return 'New request';
    if (s.waitlist) return 'On the waitlist';
    return 'Not booked';
  }
  function subText(s, group, now) {
    if (s.next) return group === 'thisWeek' ? [h('span', null, R.fmtDay(s.next.start, now)), h('span', null, R.fmtTime(s.next.start))] : R.fmtDate(s.next.start);
    return group === 'dueBack' ? dueText(s) : otherText(s);
  }
  function openCard(id) { TF.sheets.open('client-card', { id: id }); }
  /** "Today 1:30 pm", "Wed 3 Feb, 1:30 pm": a comma after every dated day, whatever the year. */
  function dayTime(d, now) { var day = R.fmtDay(d, now); return day + (/\s/.test(day) ? ', ' : ' ') + R.fmtTime(d); }
  function norm(t) { return String(t || '').trim().replace(/\s+/g, ' ').toLowerCase(); }
  var justAdded = null;   /* the person added a moment ago: their row scrolls back to show them */

  function orb(s, group, now) {
    var c = s.client, sub = subText(s, group, now);
    var said = c.name + (s.project ? ', ' + projectText(s) : '') + (s.next ? ', next sitting ' + dayTime(s.next.start, now) : ', ' + (group === 'dueBack' ? dueText(s) : otherText(s)));
    return h('button.people-orb', { 'data-key': 'person:' + c.id, 'aria-label': said, onclick: function () { openCard(c.id); } },
      ui.avatar(c, { size: 78, ring: { value: s.project ? s.project.progress : 0 }, key: 'people:' + c.id }),
      h('span.people-orb-name', null, c.first),
      h('span.people-orb-sub', null, sub));
  }

  /* ---------------------------------------------------------------- the screen */
  TF.screens.register('people', {
    roles: ['artist'],
    render: function (el, params, ctx) {
      var L = ctx.local, g = sel.people(), now = TF.now();
      if (params.q && L.q == null) L.q = String(params.q);

      el.appendChild(ui.topBar({ title: 'People', back: true, align: 'left',
        right: [ui.iconButton('plus', 'Add someone', { glass: true, key: 'people-add', onClick: function () { TF.sheets.open('person-add', {}); } })] }));
      /* newest first, so someone just added is the first orb of their row */
      g.other = g.other.slice().sort(function (a, b) { return (b.client.createdAt || 0) - (a.client.createdAt || 0); });
      el.appendChild(ui.figure(String(g.bookedCount), (g.bookedCount === 1 ? 'client' : 'clients') + ' booked in the next 8 weeks'));

      var list = h('div.people-list');
      var qInput = ui.input({ key: 'people-q', value: L.q || '', placeholder: 'Search people', label: 'Search people', enterkeyhint: 'search',
        onInput: function (v) { L.q = v; draw(); } });
      function clearSearch() { L.q = ''; qInput.value = ''; draw(); try { qInput.focus({ preventScroll: true }); } catch (e) { qInput.focus(); } }
      var qClear = ui.iconButton('close', 'Clear search', { size: 18, key: 'people-q-clear', onClick: clearSearch });
      qInput.addEventListener('keydown', function (e) { if (e.key === 'Escape' && L.q) { e.preventDefault(); e.stopPropagation(); clearSearch(); } });
      var search = h('div.people-search', null, h('span.people-search-icon', { 'aria-hidden': 'true' }, ui.icon('search', 20)), qInput, qClear);
      el.appendChild(search);
      el.appendChild(list);

      function draw() {
        ui.clear(list);
        var q = String(L.q || '').trim().toLowerCase();
        qClear.hidden = !L.q; search.classList.toggle('has-text', !!L.q);
        if (!q) {
          GROUPS.forEach(function (G) {
            var people = g[G.key]; if (!people.length) return;
            list.appendChild(h('section.people-group', { 'aria-label': G.title },
              h('div.tf-section-head', null, h('h2.tf-over', null, G.title), h('span', null, G.note || String(people.length))),
              h('div.tf-hscroll.people-row', { 'data-keep-scroll': 'people-' + G.key }, people.map(function (s) { return orb(s, G.key, now); }))));
            if (justAdded && people.some(function (s) { return s.client.id === justAdded; })) showAdded(list.lastChild.lastChild);
          });
          return;
        }
        var found = [];
        GROUPS.forEach(function (G) { g[G.key].forEach(function (s) { if (s.client.name.toLowerCase().indexOf(q) >= 0 || s.client.tags.join(' ').toLowerCase().indexOf(q) >= 0) found.push([s, G.key]); }); });
        if (found.length) {
          list.appendChild(h('section.people-group', { 'aria-label': 'Search results' },
            h('div.tf-section-head', null, h('h2.tf-over', null, R.plural(found.length, 'person', 'people') + ' found')),
            h('div.people-grid', null, found.map(function (f) { return orb(f[0], f[1], now); }))));
        } else {
          var name = String(L.q).trim().replace(/\s+/g, ' ');
          list.appendChild(h('div.tf-card.people-none', null,
            h('p.tf-h', null, 'No one called “' + name + '”'),
            h('p.tf-sub', null, 'Add them with just a name and book them in from their card.'),
            ui.button('Add ' + name.split(' ')[0], { kind: 'primary', icon: 'plus', key: 'people-add-q', onClick: function () { addPerson(name, function () { L.q = ''; }); } })));
        }
      }
      draw();
    }
  });

  /** Add a person by name and open their card: the card with their name on it is the confirmation. */
  function addPerson(name, done) {
    var same = norm(name), had = same ? TF.store.get().clients.filter(function (c) { return norm(c.name) === same; })[0] : null;
    if (had) {
      if (done) done();
      openCard(had.id);
      ui.toast(had.name + ' is already in your people');
      return { ok: true, clientId: had.id, existing: true };
    }
    var res = TF.store.act('client.add', { name: name });
    if (res.ok === false) return res;
    justAdded = res.clientId;
    if (done) done();
    openCard(res.clientId);
    return res;
  }
  /* after the router has put the row's scroll back, bring it to the start where the new orb sits */
  function showAdded(row) {
    var go = function () { if (row.isConnected) row.scrollLeft = 0; };
    setTimeout(go, 0); setTimeout(function () { go(); justAdded = null; }, 700);
  }

  /* ---------------------------------------------------------------- Add someone: a name is enough */
  TF.sheets.register('person-add', {
    title: 'Add someone',
    render: function (el, params, ctx) {
      var L = ctx.local;
      if (L.name == null) L.name = params.name || '';
      var hint = h('p.tf-hint', { role: 'status' }, 'A name is enough. Tags, notes and a booking come next, on their card.');
      function go() {
        var res = addPerson(L.name);
        if (res.ok === false) { hint.textContent = res.error; hint.className = 'tf-hint tf-hint--bad'; return; }
        ctx.close();
      }
      var input = ui.input({ key: 'person-name', value: L.name, placeholder: 'First and last name', label: 'Name', autocapitalize: 'words', enterkeyhint: 'done', maxlength: 60,
        onInput: function (v) { L.name = v; }, onEnter: go });
      el.appendChild(ui.field({ label: 'Name' }, input));
      el.appendChild(hint);
      el.appendChild(ui.button('Add to your people', { kind: 'primary', big: true, key: 'person-add-go', onClick: go }));
      if (!L.focused) { L.focused = true; setTimeout(function () { if (input.isConnected) { try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); } } }, 360); }
    }
  });

  /* ---------------------------------------------------------------- client card */
  TF.sheets.register('client-card', {
    title: function (p) { var c = sel.client(p.id); return c ? c.name : 'Client'; },
    render: function (el, params, ctx) {
      var s = sel.clientSummary(params.id), L = ctx.local, now = TF.now();
      if (!s) { setTimeout(function () { ctx.close(); }, 0); return; }
      var c = s.client, pr = s.project;

      /* who they are */
      var contact = [c.email, c.phone].filter(Boolean).join(', ');
      el.appendChild(h('div.people-card-head', null,
        ui.avatar(c, { size: 84, ring: { value: pr ? pr.progress : 0, label: pr ? projectText(s) : null }, key: 'card:' + c.id }),
        h('div.tf-grow', null,
          h('p.people-card-line', null, pr ? projectText(s) : s.pendingPlan ? 'Quote sent, waiting for the deposit' : 'Nothing booked yet'),
          h('p.tf-cap', null, contact || 'No contact details yet. They add them when they pay.'))));

      /* spend and the project ring */
      el.appendChild(h('div.tf-card.people-card-facts', null,
        h('div.tf-grow', null, h('p.tf-figure.tf-figure--sm', null, ui.money(s.spendCents, { key: 'spend:' + c.id, short: true })),
          h('p.tf-cap', null, s.spendCents ? 'spent with you' : 'nothing spent yet')),
        pr ? h('div.people-card-ring', null, ui.ring({ value: pr.progress, size: 76, label: pr.done + ' of ' + pr.total, sub: pr.total === 1 ? 'sitting' : 'sittings', key: 'card-pr:' + c.id, title: pr.name })) : null));

      /* next sitting, or why there is none */
      el.appendChild(nextRow(s, now, ctx));

      /* tags */
      var custom = c.tags.filter(function (t) { return R.TAGS.indexOf(t) < 0; });
      var tagWrap = h('div.tf-wrap', { role: 'group', 'aria-label': 'Tags' }, R.TAGS.concat(custom).map(function (t) {
        var own = R.TAGS.indexOf(t) < 0;
        return ui.chip(t, { on: c.tags.indexOf(t) >= 0, key: 'tag:' + t, onClick: function () {
          var res = TF.store.act('client.tag', { clientId: c.id, tag: t });
          /* a tag you typed yourself is gone once it is off, so it gets an Undo */
          if (own && res.ok !== false && !res.on) ui.undoPill('Tag removed', function () { return TF.store.act('client.tag', { clientId: c.id, tag: t, on: true }); }, { undone: 'Tag is back' });
        } });
      }));
      var tagBox = h('div.tf-stack.tf-stack--tight', null,
        h('div.people-card-sechead', null, h('h3.tf-over', null, 'Tags'), h('span.tf-cap', null, 'Shown at the chair')), tagWrap);
      if (L.addTag) {
        var saveTag = function () {
          /* the same tag in another case is the same tag: turn the one that exists on */
          var typed = String(L.tag || '').trim().replace(/\s+/g, ' ');
          var had = R.TAGS.concat(c.tags).filter(function (t) { return norm(t) === norm(typed); })[0];
          var already = !!had && c.tags.indexOf(had) >= 0;
          var res = TF.store.act('client.tag', { clientId: c.id, tag: had || typed, on: true });
          if (res.ok === false) { ui.toast(res.error, { tone: 'attention' }); return; }
          if (already) ui.toast('“' + had + '” is already on');
          closeTag();
        };
        var closeTag = function () {
          L.addTag = false; L.tag = ''; ctx.rerender();
          setTimeout(function () { var chip = el.querySelector('[data-key="tag-add"]'); if (chip) { try { chip.focus({ preventScroll: true }); } catch (e) { chip.focus(); } } }, 30);
        };
        var tagInput = ui.input({ key: 'tag-input', value: L.tag || '', placeholder: 'For example, Left-handed', label: 'Your own tag', maxlength: 30, enterkeyhint: 'done',
          onInput: function (v) { L.tag = v; }, onEnter: saveTag });
        tagInput.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeTag(); } });
        tagBox.appendChild(h('div.people-card-inline', null, tagInput, ui.button('Add', { key: 'tag-save', onClick: saveTag }),
          ui.iconButton('close', 'Close without adding a tag', { size: 18, key: 'tag-close', onClick: closeTag })));
        if (L.focusTag) { L.focusTag = false; setTimeout(function () { if (tagInput.isConnected) tagInput.focus(); }, 30); }
      } else {
        tagWrap.appendChild(ui.chip('Your own', { icon: 'plus', key: 'tag-add', onClick: function () { L.addTag = true; L.focusTag = true; ctx.rerender(); } }));
      }
      el.appendChild(tagBox);

      /* notes */
      var saveNote = function () {
        var res = TF.store.act('client.note', { clientId: c.id, text: L.note || '' });
        if (res.ok === false) { ui.toast(res.error, { tone: 'attention' }); return; }
        L.note = ''; ctx.rerender();
      };
      var notes = h('div.tf-stack.tf-stack--tight', null,
        h('div.people-card-sechead', null, h('h3.tf-over', null, 'Notes'), h('span.tf-cap', null, 'The latest shows on their sitting')),
        h('div.people-card-inline', null,
          ui.input({ key: 'note-input', value: L.note || '', placeholder: 'Add a note', label: 'Add a note', maxlength: 500, enterkeyhint: 'done', onInput: function (v) { L.note = v; }, onEnter: saveNote }),
          ui.button('Add', { key: 'note-save', label: 'Add this note', onClick: saveNote })));
      if (c.notes.length) {
        notes.appendChild(h('ul.people-notes', null, c.notes.map(function (n) {
          return h('li.people-note', null,
            h('div.tf-grow', null, h('p.people-note-text', null, n.text), h('p.tf-cap', null, R.fmtDay(n.at, now))),
            ui.iconButton('trash', 'Remove this note', { size: 18, key: 'note-x:' + n.id, onClick: function () {
              var res = TF.store.act('client.noteRemove', { clientId: c.id, noteId: n.id });
              if (res.ok !== false) ui.undoPill('Note removed', res.undo, { undone: 'Note is back' });
            } }));
        })));
      }
      el.appendChild(notes);

      /* the two things you do with a person */
      el.appendChild(h('div.tf-sheet-foot.people-card-foot', null,
        ui.button('Message', { big: true, icon: 'message', key: 'card-message', onClick: function () { TF.sheets.closeAll(); TF.router.go('thread-' + c.id); } }),
        ui.button(s.pendingPlan ? (s.pendingPlan.requestId ? 'Edit quote' : 'See quote') : 'Book in', { kind: 'primary', big: true, icon: 'calendar', key: 'card-book', onClick: function () { openQuote(s, ctx); } })));
    }
  });

  /** Book in opens a fresh quote. Someone with a quote already waiting gets that quote, never a second one. */
  function openQuote(s, ctx) {
    var p = s.pendingPlan;
    if (p && !p.requestId) { TF.sheets.closeAll(); TF.router.go('thread-' + s.client.id); return; }
    ctx.close();
    TF.sheets.open('quote', p ? { requestId: p.requestId } : { clientId: s.client.id });
  }

  function nextRow(s, now, ctx) {
    var next = s.next;
    if (next) {
      var m = sel.sittingMoney(next);
      var bits = [next.serviceName + (next.total > 1 ? ', sitting ' + next.index + ' of ' + next.total : '')];
      if (next.status === 'pending') bits.push('Waiting for the deposit');
      else bits.push(m.remainingCents > 0 ? R.money(m.remainingCents) + ' to collect' : 'Paid in full');
      return h('button.tf-card.tf-card--tight.people-card-next', { 'data-key': 'card-next', onclick: function () { TF.sheets.open('sitting', { id: next.id }); } },
        h('span.people-card-next-icon', { 'aria-hidden': 'true' }, ui.icon('calendar', 20)),
        h('span.tf-grow', null, h('span.tf-cap', { style: 'display:block' }, 'Next sitting'),
          h('span.people-card-next-when', null, dayTime(next.start, now)),
          h('span.tf-sub', { style: 'display:block' }, bits.join('. '))),
        h('span.people-card-next-chev', { 'aria-hidden': 'true' }, ui.icon('forward', 18)));
    }
    var tone = null, title, sub;
    if (s.pendingPlan) {
      var pm = sel.planMoney(s.pendingPlan.id);
      return h('button.tf-card.tf-card--tight.people-card-next', { 'data-key': 'card-quote', onclick: function () { openQuote(s, ctx); } },
        h('span.people-card-next-icon', { 'aria-hidden': 'true' }, ui.icon('calendar', 20)),
        h('span.tf-grow', null, h('span.people-card-next-when', null, ui.status('waiting', 'Quote sent')),
          h('span.tf-sub', { style: 'display:block' }, 'Waiting for the ' + R.money(pm.depositCents) + ' deposit. The date is held once it is paid.')),
        h('span.people-card-next-chev', { 'aria-hidden': 'true' }, ui.icon('forward', 18)));
    } else if (s.project && s.project.unfinished) {
      tone = 'attention'; title = 'Due back'; sub = s.project.name + ' is unfinished, ' + s.project.done + ' of ' + s.project.total + ' sittings done and no date set.';
    } else if (s.last) {
      title = 'Nothing booked'; sub = 'Last sitting ' + R.fmtDate(s.last.start) + ', ' + s.last.serviceName + '.';
    } else if (s.request && s.request.status === 'new') {
      tone = 'waiting'; title = 'New request'; sub = 'Asked ' + R.fmtAgo(s.request.createdAt, now) + '. Book in sends them a quote.';
    } else if (s.waitlist) {
      title = 'On the waitlist'; sub = 'Wants an earlier time. Book in offers them a date.';
    } else { title = 'Nothing booked'; sub = 'Book in sends them a quote with a date already picked.'; }
    return h('div.tf-card.tf-card--tight.people-card-next.people-card-next--plain', null,
      h('span.people-card-next-icon', { 'aria-hidden': 'true' }, ui.icon('calendar', 20)),
      h('span.tf-grow', null, h('span.people-card-next-when', null, tone ? ui.status(tone, title) : title), h('span.tf-sub', { style: 'display:block' }, sub)));
  }
})();
