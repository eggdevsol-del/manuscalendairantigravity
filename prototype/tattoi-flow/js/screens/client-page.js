/* Tattoi Flow: the client's artist page, the one request sheet, Pick a time and the work viewer.
   Screen: artist-page. Sheets: request { photo?, size? }, pick-time { serviceId }, work { index }.
   Everything typed lives in a per-persona draft (kept while the sheet is closed, dropped once sent). */
(function () {
  'use strict';
  var TF = window.TF, ui = TF.ui, h = ui.h, R = TF.rules, sel = TF.sel;
  var UPLOAD_MS = 1100, MAX_PHOTOS = 10;

  /* ------------------------------------------------------------------ small helpers */
  function artist() { return TF.store.get().artist; }
  function stepLabels() { return ['Send your idea', artist().first + ' quotes', 'Pay the deposit', 'Date held']; }
  function over(text) { return h('h2.tf-over.cp-over', null, text); }
  function hoursText(min) { return R.fmtDuration(min); }
  function possessive(name) { return name + "'s"; }
  /** The size chip that leads to a service, so a "by quote" row can open the request ready-filled. */
  function sizeFor(sv) {
    var svcs = artist().services;
    for (var i = 0; i < R.SIZES.length; i++) if (R.serviceForSize(R.SIZES[i], svcs) === sv && R.SIZES[i] !== 'Tiny' && R.SIZES[i] !== 'Small') return R.SIZES[i];
    return null;
  }
  function openRequest(params) {
    if (TF.sheets.isOpen('request')) return;
    TF.sheets.open('request', params || {});
  }

  /* ------------------------------------------------------------------ the draft */
  var drafts = {};
  function blank() {
    return { idea: '', photos: [], size: 'Medium', when: 'Flexible', styles: ['Not sure yet'], placement: '', name: '', email: '', d: '', m: '', y: '',
      remind: false, phone: '', terms: false, picker: false };
  }
  function draft() { var p = TF.store.get().persona; return drafts[p] || (drafts[p] = blank()); }
  function dropDraft() { delete drafts[TF.store.get().persona]; }
  TF.store.subscribe(function (state, info) { if (info && info.action === 'demo.reset') drafts = {}; });
  function addPhoto(d, id, instant) {
    if (!id || !TF.data.photo(id) || d.photos.length >= MAX_PHOTOS) return false;
    for (var i = 0; i < d.photos.length; i++) if (d.photos[i].id === id) return false;
    d.photos.push({ id: id, at: instant ? 0 : Date.now() });
    return true;
  }
  function uploading(d) { var t = Date.now(); return d.photos.some(function (p) { return t - p.at < UPLOAD_MS; }); }
  function dobState(d) {
    var full = d.d.length >= 1 && d.m.length >= 1 && d.y.length === 4, any = d.d || d.m || d.y;
    var age = full ? R.age({ d: +d.d, m: +d.m, y: +d.y }, TF.now()) : null;
    if (!full) return { tone: null, text: any ? 'Day, month and year' : 'Tattooing is for adults, so we have to ask', ok: false };
    if (age == null) return { tone: 'bad', text: 'That date does not look right', ok: false, block: 'Check your date of birth' };
    if (age < 18) return { tone: 'bad', text: 'You need to be 18 or over to book a tattoo. Come back when you are.', ok: false, block: 'You need to be 18 or over to book a tattoo' };
    return { tone: 'good', text: '18 or over, thank you', ok: true };
  }

  function dobText(d) { function z(v, n) { v = String(v || ''); while (v.length < n) v = '0' + v; return v; } return z(d.y, 4) + '-' + z(d.m, 2) + '-' + z(d.d, 2); }
  function dobFocus(d) { return !d.d || d.d.length < 2 ? 'cp-d' : !d.m || d.m.length < 2 ? 'cp-m' : 'cp-y'; }
  /** The three date-of-birth boxes. Typing moves on by itself; Backspace in an empty box steps back. */
  function dobField(d, root, sync) {
    var hint = h('span.tf-hint', { 'aria-live': 'polite' });
    function box(part, ph, max, label, nextKey, prevKey) {
      return h('input.tf-input.cp-dob-box', { 'data-key': 'cp-' + part, value: d[part], placeholder: ph, inputmode: 'numeric', maxlength: max, autocomplete: 'off', 'aria-label': label, size: max,
        oninput: function (e) {
          var v = e.target.value.replace(/\D/g, '').slice(0, max);
          if (part === 'd' && v.length === 1 && +v > 3) v = '0' + v;
          if (part === 'm' && v.length === 1 && +v > 1) v = '0' + v;
          e.target.value = v; d[part] = v; sync();
          if (v.length === max && nextKey) { var n = root.querySelector('[data-key="' + nextKey + '"]'); if (n) { n.focus(); n.select(); } }
        },
        onkeydown: function (e) {
          if (e.key === 'Backspace' && !e.target.value && prevKey) { var p = root.querySelector('[data-key="' + prevKey + '"]'); if (p) { e.preventDefault(); p.focus(); } }
        } });
    }
    var node = h('div.tf-field', { role: 'group', 'aria-label': 'Date of birth' },
      h('span.tf-label', null, h('span', null, 'Date of birth')),
      h('div.cp-dob', null, box('d', 'DD', 2, 'Day of birth', 'cp-m', null), box('m', 'MM', 2, 'Month of birth', 'cp-y', 'cp-d'), box('y', 'YYYY', 4, 'Year of birth', null, 'cp-m')),
      hint);
    return { node: node, paint: function () { var ds = dobState(d); hint.textContent = ds.text; hint.className = 'tf-hint' + (ds.tone ? ' tf-hint--' + ds.tone : ''); } };
  }
  /** The terms tick. The whole sentence toggles it; the two links open their own sheets. */
  function termsRow(d, sync) {
    var box = ui.check({ checked: d.terms, label: 'I am 18 or over and agree to the booking terms and privacy policy', key: 'cp-terms', onChange: function (on) { d.terms = on; sync(); } });
    return h('div.cp-terms', null, box,
      h('p', { onclick: function (e) { if (e.target.closest && e.target.closest('.cp-link')) return; box.click(); } }, 'I am 18 or over and agree to the ',
        h('button.cp-link', { 'data-key': 'cp-terms-link', onclick: function () { openInfo('terms'); } }, 'booking terms'), ' and ',
        h('button.cp-link', { 'data-key': 'cp-privacy-link', onclick: function () { openInfo('privacy'); } }, 'privacy policy'), '.'));
  }
  var WORDS = { idea: 'your idea', photos: 'photos', name: 'name', email: 'email', dob: 'date of birth', phone: 'mobile', terms: 'terms' };
  /** Name and email, asked once and kept in the draft. A field that is left wrong says so underneath, in place. */
  function whoFields(d, sync, emailNote) {
    d.seen = d.seen || {};
    var nameHint = h('span.tf-hint.tf-hint--bad', { hidden: true }), mailHint = h('span.tf-hint');
    var nameIn = ui.input({ key: 'cp-name', value: d.name, placeholder: 'First and last name', autocomplete: 'name', autocapitalize: 'words', label: 'Name', maxlength: 60, onInput: function (v) { d.name = v; sync(); } });
    var mailIn = ui.input({ key: 'cp-email', type: 'email', inputmode: 'email', value: d.email, placeholder: 'you@example.com', autocomplete: 'email', autocapitalize: 'none', label: 'Email', maxlength: 80, onInput: function (v) { d.email = v; sync(); } });
    nameIn.addEventListener('blur', function () { d.seen.name = true; paint(); });
    mailIn.addEventListener('blur', function () { d.seen.email = true; paint(); });
    function paint() {
      var badName = d.seen.name && d.name.trim().length < 2, badMail = d.seen.email && !R.validEmail(d.email);
      nameHint.hidden = !badName; nameHint.textContent = badName ? 'Add your first and last name' : '';
      nameIn.classList.toggle('is-bad', !!badName); mailIn.classList.toggle('is-bad', !!badMail);
      mailHint.textContent = badMail ? (d.email.trim() ? 'That email does not look right' : 'Add your email') : emailNote;
      mailHint.className = 'tf-hint' + (badMail ? ' tf-hint--bad' : '');
    }
    paint();
    return { name: h('label.tf-field', null, h('span.tf-label', null, h('span', null, 'Name')), nameIn, nameHint),
      email: h('label.tf-field', null, h('span.tf-label', null, h('span', null, 'Email')), mailIn, mailHint), paint: paint,
      ok: function () { return d.name.trim().length >= 2 && R.validEmail(d.email); } };
  }
  function nudge(hint, root, focusKey) {
    hint.classList.remove('is-nudge'); void hint.offsetWidth; hint.classList.add('is-nudge');
    var t = focusKey && root.querySelector('[data-key="' + focusKey + '"]');
    if (t) { t.focus({ preventScroll: true }); if (t.scrollIntoView) t.scrollIntoView({ block: 'center', behavior: ui.reduced() ? 'auto' : 'smooth' }); }
  }
  function digits(v) { return String(v || '').replace(/\D/g, '').length; }
  /** Start times offered for a book-now service on one day: hourly, without the odd half-hour start that only
      exists because the break ends on the half hour and sits 30 minutes from the next one. */
  function freeTimes(date, sv) {
    var all = sel.daySlots(date, sv.minutes, 60), c = sel.ctx(), hrs = R.hoursFor(date, c.hours, c.override), base = hrs ? hrs.start % 60 : 0;
    return all.filter(function (ms, i) {
      var off = R.minutesOf(ms) % 60 !== base, nxt = all[i + 1];
      return !(off && nxt != null && nxt - ms < 60 * 60000);
    });
  }
  function nextFree(sv) {
    var today = R.startOfDay(TF.now());
    for (var i = 0; i < 14; i++) { var s = freeTimes(R.addDays(today, i), sv); if (s.length) return { start: s[0] }; }
    return null;
  }
  function nowrap(text) { return h('span.cp-nb', null, text); }

  /* ================================================================== the artist page */
  TF.screens.register('artist-page', {
    roles: ['client'],
    render: function (el, params, ctx) {
      var page = sel.artistPage(), a = page.artist, me = sel.me(), open = !!a.takingBookings;
      var stage = me ? sel.clientStage(me.id) : null;

      /* hero: a work photo that melts into the wallpaper */
      el.appendChild(h('div.cp-hero', { 'aria-hidden': 'true' }, ui.img(a.hero, { eager: true, alt: '' }), h('i.cp-hero-veil')));
      el.appendChild(h('div.cp-top', null,
        me ? ui.button('My booking', { small: true, icon: 'back', key: 'cp-back', onClick: function () { TF.router.go('my-booking'); } }) : null));

      el.appendChild(h('header.cp-head', null,
        ui.avatar(a, { size: 68 }),
        h('h1.cp-name', null, a.name),
        h('p.cp-handle', null, '@' + a.handle, h('i.cp-sep', { 'aria-hidden': 'true' }), a.city),
        h('p.cp-bio', null, a.bio)));

      if (!open) {
        el.appendChild(h('div.tf-card.cp-closed', { role: 'status' },
          ui.status('waiting', 'Bookings are paused'),
          h('p.tf-sub', null, a.first + ' is not taking new requests right now. Have a look around and check back soon.'),
          me ? h('div', null, ui.button('Message ' + a.first, { small: true, icon: 'message', key: 'cp-msg', onClick: function () { TF.router.go('thread-' + me.id); } })) : null));
      }

      /* Good to know: the four answers before anyone types */
      var openAt = page.nextOpening;
      function fact(icon, title, sub) {
        return h('li.cp-fact', null, h('span.cp-fact-icon', { 'aria-hidden': 'true' }, ui.icon(icon, 20)),
          h('span.cp-fact-main', null, h('span.cp-fact-title', null, title), h('span.cp-fact-sub', null, sub)));
      }
      el.appendChild(h('section.tf-card.cp-know', { 'aria-label': 'Good to know' },
        over('Good to know'),
        h('ul.cp-facts', null,
          fact('money', 'From ' + R.moneyShort(page.fromCents), 'A fixed price before you pay anything'),
          fact('lock', open ? page.depositPct + '% deposit holds your date' : page.depositPct + '% deposit when you book', 'The rest is paid on the day, with its booking fee'),
          !open ? fact('calendar', 'Not taking bookings right now', 'Check back soon')
            : fact('calendar', openAt ? 'Next opening ' + R.fmtDate(openAt.start) : 'Fully booked for now', openAt ? R.fmtTime(openAt.start) + ', straight from ' + possessive(a.first) + ' calendar' : 'Send your idea and ' + a.first + ' will find a date'),
          fact('card', 'Booking fee 3.4% (min A$5) on each payment', 'Always shown before you pay'))));

      /* the four-dot timeline */
      el.appendChild(h('section.tf-card.cp-how', { 'aria-label': 'How booking works' },
        over('How it works'),
        ui.steps({ labels: stepLabels(), current: stage && stage.stage !== 'none' ? stage.timeline : open ? 0 : -1, label: 'How booking works' })));

      /* selected work */
      var work = a.portfolio || [];
      if (work.length) {
        el.appendChild(h('section.cp-section', { 'aria-label': 'Selected work' },
          over('Selected work'),
          h('div.tf-hscroll.cp-work', { 'data-keep-scroll': 'cp-work' }, work.map(function (id, i) {
            var p = TF.data.photo(id);
            return h('button.cp-work-item', { 'aria-label': 'Open photo: ' + (p ? p.shows : 'tattoo'), 'data-key': 'cp-work:' + i, onclick: function () { TF.sheets.open('work', { index: i }); } },
              ui.img(id, { alt: '', eager: i < 3 }));
          }))));
      }

      /* services: book-now cards first, then the price guide */
      var bookNow = page.bookNow, byQuote = a.services.filter(function (s) { return !s.bookNow; });
      var svc = h('section.cp-section', { 'aria-label': 'Services' }, over(bookNow.length && open ? 'Book without waiting' : 'Price guide'));
      bookNow.forEach(function (sv) {
        var q = sel.quotePreview({ serviceId: sv.id }), next = open ? nextFree(sv) : null;
        var kids = [
          h('span.cp-svc-photo', { 'aria-hidden': 'true' }, ui.img(sv.photo || TF.data.FLASH, { alt: '' })),
          h('span.cp-svc-main', null,
            h('span.cp-svc-name', null, sv.name),
            h('span.cp-svc-line', null, nowrap(hoursText(sv.minutes) + ','), ' ', nowrap(R.moneyShort(sv.priceCents) + ' fixed')),
            open && next ? h('span.cp-pill', null, 'Book now') : open ? h('span.cp-svc-go', { 'aria-hidden': 'true' }, ui.icon('forward', 18)) : null,
            h('span.cp-svc-sub', null, !open ? 'Bookings are paused' : next ? ['Next free ', nowrap(R.fmtDate(next.start) + ','), ' ', nowrap(R.fmtTime(next.start))] : 'Send your idea for a date'))];
        svc.appendChild(open && next
          ? h('button.tf-card.cp-svc', { 'data-key': 'cp-svc:' + sv.id, 'aria-label': 'Book now: ' + sv.name + ', ' + hoursText(sv.minutes) + ', ' + R.moneyShort(sv.priceCents) + ', ' + R.moneyShort(q.depositCents) + ' deposit',
            onclick: function () { TF.sheets.open('pick-time', { serviceId: sv.id }); } }, kids)
          : open
            ? h('button.tf-card.cp-svc', { 'data-key': 'cp-svc:' + sv.id, 'aria-label': 'Request a ' + sv.name + ', no free times in the next two weeks', onclick: function () { openRequest(); } }, kids)
            : h('div.tf-card.cp-svc', null, kids));
      });
      if (byQuote.length) {
        svc.appendChild(h('div.tf-card.cp-guide', null,
          bookNow.length ? h('h3.cp-guide-title', null, 'Quoted to your idea') : null,
          byQuote.map(function (sv) {
            var size = sizeFor(sv);
            /* the whole price first, then how it breaks down and what holds it */
            var multi = sv.sittings > 1, gq = multi ? sel.quotePreview({ serviceId: sv.id }) : null;
            var sub = multi ? sv.sittings + ' sittings of ' + hoursText(sv.minutes) + ', ' + R.moneyShort(sv.priceCents) + ' each. ' + R.moneyShort(gq.depositTotalCents) + ' deposit holds all ' + sv.sittings : hoursText(sv.minutes);
            var trail = multi ? 'about ' + R.moneyShort(sv.priceCents * sv.sittings) : R.moneyShort(sv.priceCents);
            return ui.row({ title: sv.name, sub: sub, trail: trail, chevron: open, key: 'cp-guide:' + sv.id, label: 'Request a ' + sv.name + ', ' + sub + ', ' + trail,
              onClick: open ? function () { openRequest(size ? { size: size } : {}); } : null });
          })));
      }
      el.appendChild(svc);

      el.appendChild(h('p.cp-where', null, ui.icon('pin', 18), h('span', null, a.business + ', ' + a.address)));

      /* sticky request button */
      var cta = ui.button(open ? (me ? 'Request another tattoo' : 'Request a tattoo') : 'Bookings are paused',
        { kind: 'primary', big: true, disabled: !open, key: 'cp-request', onClick: function () { openRequest(); } });
      el.appendChild(h('div.cp-cta', null, cta));
    }
  });

  /* ================================================================== the work viewer */
  TF.sheets.register('work', {
    bare: true, tall: true, label: 'Selected work',
    render: function (el, params, ctx) {
      var a = artist(), list = a.portfolio || [], L = ctx.local;
      if (L.index == null) L.index = Math.max(0, Math.min(list.length - 1, +params.index || 0));
      var count = h('span.cp-view-count', { 'aria-live': 'polite' }), cap = h('p.cp-view-cap');
      var prev = ui.iconButton('back', 'Previous photo', { glass: true, key: 'cp-view-prev', onClick: function () { go(L.index - 1, true); } });
      var next = ui.iconButton('forward', 'Next photo', { glass: true, key: 'cp-view-next', onClick: function () { go(L.index + 1, true); } });
      var rail = h('div.cp-view-rail', { tabindex: '0', role: 'group', 'aria-label': 'Photos, swipe or use the arrow keys',
        onkeydown: function (e) { if (e.key === 'ArrowRight') { e.preventDefault(); go(L.index + 1, true); } else if (e.key === 'ArrowLeft') { e.preventDefault(); go(L.index - 1, true); } },
        onscroll: function () { var w = rail.clientWidth; if (!w) return; var i = Math.round(rail.scrollLeft / w); if (i !== L.index && i >= 0 && i < list.length) { L.index = i; paint(); } } },
        list.map(function (id, i) {
          var p = TF.data.photo(id);
          return h('div.cp-view-slide', null, h('img', { src: p.src, alt: p.shows, width: p.w, height: p.h, decoding: 'async', loading: Math.abs(i - L.index) < 2 ? 'eager' : 'lazy', draggable: 'false' }));
        }));
      function paint() {
        var p = TF.data.photo(list[L.index]);
        count.textContent = (L.index + 1) + ' of ' + list.length;
        cap.textContent = p ? p.shows : '';
        prev.disabled = L.index <= 0; next.disabled = L.index >= list.length - 1;
      }
      function go(i, smooth) {
        i = Math.max(0, Math.min(list.length - 1, i)); L.index = i; paint();
        var x = i * rail.clientWidth;
        if (smooth && !ui.reduced() && rail.scrollTo) rail.scrollTo({ left: x, behavior: 'smooth' }); else rail.scrollLeft = x;
      }
      el.appendChild(h('div.cp-view-head', null, h('span.tf-over', null, possessive(a.first) + ' work'), count));
      el.appendChild(rail);
      el.appendChild(h('div.cp-view-foot', null,
        h('div.cp-view-nav', null, prev, cap, next),
        a.takingBookings
          ? ui.button('I want something like this', { kind: 'primary', big: true, key: 'cp-view-want', onClick: function () { var id = list[L.index]; ctx.close(); openRequest({ photo: id }); } })
          : h('p.cp-view-closed', null, ui.status('waiting', 'Bookings are paused for now'))));
      paint();
      /* the rail has no width until it is laid out */
      var place = function () { if (rail.isConnected) rail.scrollLeft = L.index * rail.clientWidth; };
      place(); if (window.requestAnimationFrame) requestAnimationFrame(place);
    }
  });

  /* ================================================================== the request sheet */
  var INFO = {
    terms: { title: 'Booking terms', lines: [
      'Sending a request is free and does not book anything. Your date is only held once you pay the deposit.',
      'The deposit is part of the price, not an extra. It is non-refundable unless the artist cancels, in which case you get everything back, booking fee included.',
      'A booking fee of 3.4% (minimum A$5.00) is added to each payment and shown before you pay.',
      'You can ask to move a sitting up to 72 hours before it starts.',
      'You must be 18 or over to be tattooed, and you will sign a consent form before your sitting.'] },
    privacy: { title: 'Privacy', lines: [
      'Your name, email and date of birth go to the artist you are contacting and to nobody else.',
      'Your photos are only used to quote and plan your tattoo.',
      'If you add a mobile number it is used for reminders about your own booking only.',
      'You can ask for your details to be removed at any time by replying to any Tattoi email.'] }
  };
  function openInfo(which) {
    var info = INFO[which];
    ui.sheet.open({ title: info.title, label: info.title, render: function (body, handle) {
      body.appendChild(h('ul.cp-info', null, info.lines.map(function (t) { return h('li', null, t); })));
      body.appendChild(ui.button('Done', { block: true, onClick: function () { handle.close(); } }));
    } });
  }

  function renderSent(el, ctx) {
    var a = artist(), s = ctx.local.sent, req = sel.request(s.requestId), c = req ? sel.client(req.clientId) : sel.me();
    var pct = sel.artistPage().depositPct;
    var small = (el.clientWidth || 400) < 372;
    if (small) el.classList.add('cp-sent--small');
    if (!s.top) { s.top = true; setTimeout(function () { if (el.isConnected) el.scrollTop = 0; }, 0); }
    el.appendChild(h('div.cp-sent-top', null,
      ui.ring({ value: 1, size: small ? 48 : 64, tone: 'paid', key: 'cp-sent:' + s.requestId, child: h('span.cp-sent-tick', { 'aria-hidden': 'true' }), ariaLabel: 'Request sent' }),
      h('h1.tf-figure', null, 'Sent'),
      h('p.tf-figure-cap', null, a.first + ' usually replies within a day')));
    if (req && c) {
      el.appendChild(h('div.cp-sent-card', null,
        ui.postcard({ photo: req.photos[0] || null, hue: c.hue, name: c.first, sub: req.size + ', ' + req.when.charAt(0).toLowerCase() + req.when.slice(1), tag: 'New', mini: true }),
        h('div.cp-sent-words', null,
          h('span.tf-over', null, 'What ' + a.first + ' sees'),
          h('p.tf-clamp', { style: { '--lines': 4 } }, req.idea))));
    }
    el.appendChild(h('div.tf-card.cp-sent-steps', null,
      ui.steps({ labels: stepLabels(), current: 1, label: 'Where your request is up to' }),
      h('p.tf-sub', null, a.first + ' is looking at your idea. When the quote arrives you get a price and dates, and a ' + pct + '% deposit holds them.')));
    el.appendChild(h('p.cp-sent-link', null, h('span.cp-fact-icon', { 'aria-hidden': 'true' }, ui.icon('link', 20)),
      h('span', null, s.known ? 'You can follow this in My booking, the same place as before.'
        : ['We have emailed you a link to follow this', s.email ? [' at ', h('strong', null, s.email)] : null, '. No password needed.'])));
    el.appendChild(h('div.tf-sheet-foot', null, ui.button('Follow my request', { kind: 'primary', big: true, key: 'cp-follow', onClick: function () { ctx.close(); } })));
  }
  /* once a request is sent, closing its sheet any way at all lands on My booking */
  var sentOpen = false;

  TF.sheets.register('request', {
    title: 'Request a tattoo', tall: true,
    render: function (el, params, ctx) {
      var L = ctx.local, a = artist(), me = sel.me();
      el.classList.remove('cp-sent--small');
      if (L.sent) { if (L.drawn) ctx.setTitle('Request sent'); renderSent(el, ctx); return; }
      L.drawn = true;
      if (!a.takingBookings) {
        el.appendChild(h('div.tf-card.cp-closed', { role: 'status' }, ui.status('waiting', 'Bookings are paused'),
          h('p.tf-sub', null, a.first + ' is not taking new requests right now. Check back soon.')));
        el.appendChild(ui.button('Back to ' + possessive(a.first) + ' page', { block: true, onClick: function () { ctx.close(); } }));
        return;
      }
      var d = draft();
      if (!L.init) {
        L.init = true;
        if (params.photo) addPhoto(d, params.photo);
        if (params.size && R.SIZES.indexOf(params.size) >= 0) d.size = params.size;
      }
      var known = !!me, needDob = !known || !R.isAdult(me.dob, TF.now());
      var refs = {};

      /* ---- your idea */
      var counter = h('span.cp-counter', { 'aria-live': 'polite' });
      el.appendChild(h('label.tf-field', null,
        h('span.tf-label', null, h('span', null, 'Your idea'), counter),
        ui.input({ key: 'cp-idea', multiline: true, rows: 3, value: d.idea, maxlength: 600, placeholder: 'What you would like, in a sentence or two', label: 'Your idea',
          onInput: function (v) { d.idea = v; sync(); } })));

      /* ---- photos */
      var strip = h('div.cp-photos', { 'data-keep-scroll': 'cp-photos' });
      var full = d.photos.length >= MAX_PHOTOS;
      var shut = full && !d.picker;
      strip.appendChild(h('button.cp-add', { 'aria-expanded': d.picker ? 'true' : 'false', 'aria-label': d.picker ? 'Close the photo picker' : full ? 'You have added 10 photos, the most you can send' : 'Add photos',
        'data-key': 'cp-add', disabled: shut ? true : null, onclick: function () { d.picker = !d.picker; ctx.rerender(); } },
        ui.icon(d.picker ? 'up' : 'plus', 22), h('span', null, d.picker ? 'Done' : full ? '10 of 10' : 'Add')));
      var now = Date.now();
      d.photos.forEach(function (p, i) {
        var info = TF.data.photo(p.id), gone = now - p.at, up = gone < UPLOAD_MS;
        strip.appendChild(h('div.cp-thumb' + (up ? '.is-uploading' : ''), { 'data-photo': p.id },
          ui.img(p.id, { alt: info ? info.shows : '', eager: true }),
          i === 0 ? h('span.cp-thumb-first', null, 'First') : null,
          up && !ui.reduced() ? h('span.cp-up', { 'aria-hidden': 'true', style: { '--gone': (-gone) + 'ms' } }, upRing()) : null,
          up ? h('span.tf-sr', { role: 'status' }, 'Uploading') : null,
          h('button.cp-thumb-x', { 'aria-label': 'Remove photo: ' + (info ? info.shows : ''), 'data-key': 'cp-x:' + p.id, onclick: function () {
            d.photos = d.photos.filter(function (x) { return x.id !== p.id; }); ctx.rerender();
          } }, ui.icon('close', 14))));
      });
      var photoBox = h('div.cp-group', null,
        h('div.tf-label', null, h('span', null, 'Photos'), h('span', null, d.photos.length ? d.photos.length + ' of ' + MAX_PHOTOS : 'Optional, up to ' + MAX_PHOTOS)),
        strip,
        d.photos.length || d.picker ? null : h('p.tf-hint', null, 'Inspiration, or where on your body it goes.'));
      if (d.picker) {
        photoBox.appendChild(h('div.cp-picker', { role: 'group', 'aria-label': 'Sample photos' },
          h('p.tf-hint', null, full ? 'That is 10 photos, the most you can send. Tap one to take it out.' : 'Sample photos stand in for your camera roll in this demo. Tap to add.'),
          h('div.cp-picker-grid', null, TF.data.SAMPLE_PICKER.map(function (id) {
            var info = TF.data.photo(id), on = d.photos.some(function (x) { return x.id === id; });
            return h('button.cp-pick', { 'aria-pressed': on ? 'true' : 'false', 'aria-label': (on ? 'Remove: ' : 'Add: ') + info.shows, 'data-key': 'cp-pick:' + id, disabled: !on && full ? true : null,
              onclick: function () {
                if (on) d.photos = d.photos.filter(function (x) { return x.id !== id; });
                else if (addPhoto(d, id)) setTimeout(function () { if (L.refresh) L.refresh(); }, UPLOAD_MS + 60);
                ctx.rerender();
              } }, ui.img(id, { alt: '' }), on ? h('span.cp-pick-tick', { 'aria-hidden': 'true' }, ui.icon('check', 16)) : null);
          }))));
      }
      el.appendChild(photoBox);

      /* ---- size, when, style, placement: all preselected */
      var sizeNote = h('p.tf-hint');
      function paintSize() {
        var sv = R.serviceForSize(d.size, a.services);
        sizeNote.textContent = 'Usually a ' + sv.name.toLowerCase() + ': ' + (sv.sittings > 1 ? sv.sittings + ' sittings of ' : '') + hoursText(sv.minutes) + ', from ' + R.moneyShort(sv.priceCents) + (sv.sittings > 1 ? ' each' : '') + '. ' + a.first + ' confirms the price.';
      }
      function group(label, side, control, extra) {
        return h('div.cp-group', null, h('div.tf-label', null, h('span', null, label), side ? h('span', null, side) : null), control, extra || null);
      }
      el.appendChild(group('Size', null, ui.chips({ options: R.SIZES, value: d.size, label: 'Size', key: 'cp-size', onChange: function (v) { d.size = v; paintSize(); } }), sizeNote));
      paintSize();
      el.appendChild(group('When', null, ui.chips({ options: R.WHEN, value: d.when, label: 'When', key: 'cp-when', onChange: function (v) { d.when = v; } })));
      /* style and placement are optional: each is one row that opens in place */
      function fold(id, label, summary, control) {
        var on = d.fold === id, sum = h('span.cp-fold-sum', null, summary);
        var head = h('button.cp-fold-head', { 'data-key': 'cp-fold:' + id, 'aria-expanded': on ? 'true' : 'false', onclick: function () { d.fold = on ? null : id; ctx.rerender(); } },
          h('span.tf-label', null, h('span', null, label)), sum, h('span.cp-fold-chev', { 'aria-hidden': 'true' }, ui.icon(on ? 'up' : 'down', 18)));
        return { node: h('div.cp-fold' + (on ? '.is-open' : ''), null, head, on ? control : null), sum: sum };
      }
      function styleText() { return d.styles.join(', ').replace(/^Not sure yet$/, 'Not sure yet'); }
      var fStyle = fold('style', 'Style', styleText(), ui.chips({ options: R.STYLES, values: d.styles, multi: true, label: 'Style, pick any', key: 'cp-style',
        normalise: function (list, tapped) {
          if (tapped === 'Not sure yet') return ['Not sure yet'];
          list = list.filter(function (x) { return x !== 'Not sure yet'; });
          return list.length ? list : ['Not sure yet'];
        },
        onChange: function (v) { d.styles = v; fStyle.sum.textContent = styleText(); } }));
      var fPlace = fold('place', 'Placement', d.placement || 'Add, if you know', ui.chips({ options: R.PLACEMENTS, value: d.placement || null, allowNone: true, label: 'Placement, optional', key: 'cp-place', onChange: function (v) { d.placement = v || ''; fPlace.sum.textContent = d.placement || 'Add, if you know'; } }));
      el.appendChild(h('div.cp-folds', null, fStyle.node, fPlace.node));

      /* ---- your details */
      var dob = dobField(d, el, function () { sync(); }), dobNode = dob.node;
      var phoneHint = h('span.tf-hint', { 'aria-live': 'polite' });
      if (known) {
        el.appendChild(h('div.cp-group', null,
          h('div.tf-label', null, h('span', null, 'Your details')),
          h('div.cp-known', null, ui.avatar(me, { size: 40 }), h('span.tf-grow', null, h('span.cp-known-name', null, me.name), me.email ? h('span.tf-sub.cp-known-mail', null, me.email) : null),
            h('span.tf-sub', null, 'Sending as you')),
          needDob ? dobNode : null));
      } else {
        el.appendChild(h('h3.tf-h.cp-details-title', null, 'Your details'));
        var who = whoFields(d, sync, 'Your link to follow this request goes here'); refs.who = who;
        el.appendChild(who.name); el.appendChild(who.email);
        el.appendChild(dobNode);
        el.appendChild(h('div.cp-remind', null,
          h('div.tf-line.tf-line--between', null,
            h('span.tf-grow', null, h('span.cp-remind-title', null, 'Text me reminders'), h('span.tf-sub.cp-remind-sub', null, 'Optional. Your sitting, forms and aftercare')),
            ui.toggle({ checked: d.remind, label: 'Text me reminders', key: 'cp-remind', onChange: function (on) { d.remind = on; if (!on) d.phoneAsked = false; ctx.rerender(); if (on) { var p = el.querySelector('[data-key="cp-phone"]'); if (p) p.focus(); } } })),
          d.remind ? ui.input({ key: 'cp-phone', type: 'tel', inputmode: 'tel', value: d.phone, placeholder: 'Mobile, for example 0412 345 678', autocomplete: 'tel', label: 'Mobile number', maxlength: 20,
            onInput: function (v, t) { var c = v.replace(/[^\d+ ]/g, '').replace(/(?!^)\+/g, ''); if (c !== v && t) t.value = c; d.phone = c; sync(); } }) : null,
          d.remind ? phoneHint : null));
        el.appendChild(termsRow(d, function () { sync(); }));
      }

      /* ---- send */
      var hint = h('button.cp-send-hint', { 'aria-live': 'polite', 'data-key': 'cp-hint', onclick: function () { var c = check(); if (!c.ok) nudge(hint, el, c.focus); } }), hintDot = h('i.tf-dot'), hintText = h('span');
      hint.appendChild(hintDot); hint.appendChild(hintText);
      var send = ui.button('Send to ' + a.first, { kind: 'primary', big: true, icon: 'send', key: 'cp-send', onClick: function () {
        var c = check();
        if (!c.ok) { if (c.phone) { d.phoneAsked = true; sync(); } nudge(hint, el, c.focus); return; }
        var res = TF.store.act('request.send', payload());
        if (!res.ok) { ui.toast(res.error, { tone: 'attention' }); return; }
        sentOpen = true;
        L.sent = { requestId: res.requestId, email: known ? '' : d.email.trim(), known: known };
        dropDraft();
      } });
      el.appendChild(h('div.tf-sheet-foot.cp-send', null, hint, send));

      function payload() {
        var p = { idea: d.idea, size: d.size, when: d.when, styles: d.styles.slice(), placement: d.placement, photos: d.photos.map(function (x) { return x.id; }) };
        if (known) { p.name = me.name; p.email = R.validEmail(me.email) ? me.email : me.id + '@tattoi.example'; p.terms = true; p.dob = needDob ? dobText(d) : me.dob; }
        else { p.name = d.name; p.email = d.email; p.terms = d.terms; p.dob = dobText(d); if (d.remind && d.phone.trim()) p.phone = d.phone.trim(); }
        return p;
      }
      var FOCUS = { idea: 'cp-idea', photos: 'cp-add', name: 'cp-name', email: 'cp-email', dob: 'cp-d', phone: 'cp-phone', terms: 'cp-terms' };
      function check() {
        var v = R.validateRequest(payload(), TF.now()), ds = dobState(d), order = ['idea', 'photos', 'name', 'email', 'dob', 'phone', 'terms'];
        if (!known && d.remind && digits(d.phone) < 8) v.errors.phone = 'Add your mobile or switch reminders off';
        var left = order.filter(function (k) { return v.errors[k]; });
        for (var i = 0; i < order.length; i++) {
          var k = order[i];
          if (!v.errors[k]) continue;
          var text = v.errors[k], focus = FOCUS[k];
          if (k === 'dob' && ds.block) text = ds.block;
          if (k === 'dob') focus = dobFocus(d);
          if (k === 'email' && d.email.trim()) text = 'That email does not look right';
          if (left.length > 1) text = left.length + ' things left: ' + left.map(function (x) { return WORDS[x]; }).join(', ');
          return { ok: false, hint: text, focus: focus, phone: k === 'phone', under: k === 'dob' && ds.tone === 'bad' && left.length === 1 };
        }
        if (uploading(d)) return { ok: false, hint: 'Your photos are still uploading', focus: null, busy: true };
        return { ok: true };
      }
      function sync() {
        var n = d.idea.trim().length, good = n >= 10;
        counter.textContent = good ? 'Enough to go on' : 'At least 10 characters';
        counter.className = 'cp-counter' + (good ? ' tf-hint--good' : '');
        if (needDob) dob.paint();
        if (refs.who) refs.who.paint();
        if (!known && d.remind) {
          var pn = digits(d.phone), short = pn < 8 && (pn > 0 || d.phoneAsked);
          phoneHint.textContent = pn >= 8 ? 'We will text this number' : short ? 'Add your mobile or switch this off' : 'Australian mobile, digits only';
          phoneHint.className = 'tf-hint' + (pn >= 8 ? ' tf-hint--good' : '');
        }
        var c = check();
        send.setAttribute('aria-disabled', c.ok ? 'false' : 'true');
        hintDot.className = 'tf-dot ' + (c.ok ? 'tf-dot--paid' : c.under ? 'tf-dot--attention' : 'tf-dot--waiting');
        hintText.textContent = c.ok ? 'Ready to send. No payment now.' : c.hint;
      }
      L.refresh = function () {
        if (!el.isConnected || L.sent) return;
        [].forEach.call(el.querySelectorAll('.cp-thumb.is-uploading'), function (t) {
          var p = d.photos.filter(function (x) { return x.id === t.getAttribute('data-photo'); })[0];
          if (!p || Date.now() - p.at >= UPLOAD_MS) { t.classList.remove('is-uploading'); var u = t.querySelector('.cp-up'); if (u) u.remove(); var s = t.querySelector('.tf-sr'); if (s) s.remove(); }
        });
        sync();
      };
      if (uploading(d)) setTimeout(function () { if (L.refresh) L.refresh(); }, UPLOAD_MS + 60);
      sync();
    },
    /* an unsent draft is kept for next time; a sent request always leads to My booking */
    onClose: function () { if (sentOpen) { sentOpen = false; if (sel.me()) TF.router.go('my-booking'); } }
  });
  function upRing() {
    var NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 36 36');
    [['cp-up-track', null], ['cp-up-value', '1']].forEach(function (x) {
      var c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', 18); c.setAttribute('cy', 18); c.setAttribute('r', 14); c.setAttribute('class', x[0]); c.setAttribute('pathLength', '100');
      s.appendChild(c);
    });
    return s;
  }

  /* ================================================================== pick a time (book now) */
  TF.sheets.register('pick-time', {
    title: 'Pick a time',
    tall: true,
    render: function (el, params, ctx) {
      var L = ctx.local, a = artist(), sv = sel.service(params.serviceId) || a.services.filter(function (s) { return s.bookNow; })[0];
      if (!sv || !sv.bookNow || !a.takingBookings) {
        el.appendChild(h('div.tf-card.cp-closed', { role: 'status' }, ui.status('waiting', !a.takingBookings ? 'Bookings are paused' : 'This one needs a quote first'),
          h('p.tf-sub', null, !a.takingBookings ? a.first + ' is not taking bookings right now. Check back soon.' : 'Send ' + a.first + ' your idea and you will get a price and dates back.')));
        el.appendChild(a.takingBookings
          ? ui.button('Request a tattoo', { kind: 'primary', block: true, onClick: function () { ctx.close(); openRequest(); } })
          : ui.button('Back to ' + possessive(a.first) + ' page', { block: true, onClick: function () { ctx.close(); } }));
        return;
      }
      var today = R.startOfDay(TF.now()), days = [], firstOpen = null;
      for (var i = 0; i < 14; i++) {
        var date = R.addDays(today, i), slots = freeTimes(date, sv), info = sel.day(date);
        var day = { date: date, key: R.dayKey(date), slots: slots, open: info.open, i: i };
        days.push(day); if (!firstOpen && slots.length) firstOpen = day;
      }
      var cur = days.filter(function (x) { return x.key === L.day && x.slots.length; })[0] || firstOpen;
      if (cur) { L.day = cur.key; if (cur.slots.indexOf(L.start) < 0) L.start = cur.slots[0]; } else { L.day = null; L.start = null; }
      var q = sel.quotePreview({ serviceId: sv.id });

      /* the service, restated */
      el.appendChild(h('div.cp-pt-svc', null,
        h('span.cp-svc-photo', { 'aria-hidden': 'true' }, ui.img(sv.photo || TF.data.FLASH, { alt: '' })),
        h('span.cp-svc-main', null, h('span.cp-svc-name', null, sv.name), h('span.cp-svc-line', null, hoursText(sv.minutes) + ' with ' + a.first + ', ' + R.moneyShort(sv.priceCents) + ' fixed price'))));

      if (!cur) {
        el.appendChild(h('div.tf-card.cp-closed', { role: 'status' }, ui.status('waiting', 'No free times in the next two weeks'),
          h('p.tf-sub', null, 'Send ' + a.first + ' your idea instead and you will get the next dates that fit.')));
        el.appendChild(ui.button('Request a tattoo', { kind: 'primary', block: true, onClick: function () { ctx.close(); openRequest({ size: sizeFor(sv) || 'Medium' }); } }));
        return;
      }

      /* the chosen time is the one big figure */
      el.appendChild(h('div.cp-pt-figure', { 'aria-live': 'polite' },
        h('h1.tf-figure.tf-figure--sm', null, R.fmtDate(L.start)),
        h('p.tf-figure-cap', null, R.fmtTime(L.start) + ' to ' + R.fmtTime(L.start + sv.minutes * 60000) + (cur.i === 0 ? ', today' : cur.i === 1 ? ', tomorrow' : ''))));

      /* fourteen days, a dot for each free time */
      var WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      el.appendChild(h('div.cp-group', null,
        h('div.tf-label', null, h('span', null, 'Next 14 days'), h('span.cp-legend', null, h('i.cp-daydot'), 'a free time')),
        h('div.cp-days', { 'data-keep-scroll': 'cp-days', role: 'group', 'aria-label': 'Day' }, days.map(function (x) {
          var n = x.slots.length, on = x.key === L.day, dd = new Date(x.date);
          return h('button.cp-day' + (n ? '' : '.is-none'), { 'aria-pressed': on ? 'true' : 'false', disabled: n ? null : true, 'data-key': 'cp-day:' + x.key,
            'aria-label': R.fmtDate(x.date) + ', ' + (n ? R.plural(n, 'free time') : x.open ? 'full' : 'closed'),
            onclick: function () { if (L.day === x.key) return; L.day = x.key; L.start = x.slots[0]; ctx.rerender(); } },
            h('span.cp-day-wd', null, x.i === 0 ? 'Today' : WD[dd.getDay()]),
            h('span.cp-day-num', null, dd.getDate()),
            n ? h('span.cp-day-dots', { 'aria-hidden': 'true' }, x.slots.slice(0, 6).map(function () { return h('i.cp-daydot'); }))
              : h('span.cp-day-none', null, x.open ? 'Full' : 'Closed'));
        }))));

      el.appendChild(h('div.cp-group', null,
        h('div.tf-label', null, h('span', null, 'Start time'), h('span', null, R.plural(cur.slots.length, 'free time'))),
        ui.chips({ options: cur.slots.map(function (ms) { return { value: ms, label: R.fmtTime(ms) }; }), value: L.start, label: 'Start time', key: 'cp-time',
          onChange: function (v) { L.start = v; ctx.rerender(); } })));

      el.appendChild(h('div.tf-card.cp-pt-money', null,
        ui.kv('Deposit today, ' + q.pct + '%', R.money(q.depositCents)),
        ui.kv('Booking fee, 3.4% (min A$5)', R.money(q.feeCents)),
        ui.kv('You pay today', R.money(q.payTodayCents), { total: true }),
        h('p.tf-cap', null, R.money(q.priceCents - q.depositCents) + ' + ' + R.money(R.clientFee(q.priceCents - q.depositCents)) + ' booking fee is left to pay on the day.')));

      /* first-timers: the 18-or-over rule and the terms come before any money */
      var me = sel.me(), need = !me || !R.isAdult(me.dob, TF.now()), d = draft(), dob = null;
      var hint = h('button.cp-send-hint', { 'aria-live': 'polite', 'data-key': 'cp-hint', onclick: function () { var c = check(); if (!c.ok) nudge(hint, el, c.focus); } }), hintDot = h('i.tf-dot'), hintText = h('span');
      hint.appendChild(hintDot); hint.appendChild(hintText);
      var who = null;
      function check() {
        if (!need) return { ok: true };
        var ds = dobState(d), left = [];
        if (who && d.name.trim().length < 2) left.push({ w: 'name', hint: 'Add your name', focus: 'cp-name' });
        if (who && !R.validEmail(d.email)) left.push({ w: 'email', hint: d.email.trim() ? 'That email does not look right' : 'Add your email', focus: 'cp-email' });
        if (!ds.ok) left.push({ w: 'date of birth', hint: ds.block || 'Add your date of birth', focus: dobFocus(d), under: ds.tone === 'bad' });
        if (!d.terms) left.push({ w: 'terms', hint: 'Tick the terms to carry on', focus: 'cp-terms' });
        if (!left.length) return { ok: true };
        return { ok: false, hint: left.length > 1 ? left.length + ' things left: ' + left.map(function (x) { return x.w; }).join(', ') : left[0].hint, focus: left[0].focus, under: left.length === 1 && left[0].under };
      }
      function sync() {
        if (!need) return;
        dob.paint(); if (who) who.paint();
        var c = check();
        hold.setAttribute('aria-disabled', c.ok ? 'false' : 'true');
        hintDot.className = 'tf-dot ' + (c.ok ? 'tf-dot--paid' : c.under ? 'tf-dot--attention' : 'tf-dot--waiting');
        hintText.textContent = c.ok ? 'Nothing is charged until the next step.' : c.hint;
      }
      if (need) {
        dob = dobField(d, el, sync);
        el.appendChild(h('h3.tf-h.cp-details-title', null, 'Before you book'));
        if (!me) { who = whoFields(d, sync, 'Your booking link goes here. No password needed'); el.appendChild(who.name); el.appendChild(who.email); }
        el.appendChild(dob.node);
        el.appendChild(termsRow(d, sync));
      }
      var hold = ui.button('Continue to pay ' + R.money(q.payTodayCents), { kind: 'primary', big: true, key: 'cp-hold', label: 'Continue to pay ' + R.money(q.payTodayCents) + ' for ' + R.fmtDate(L.start) + ', ' + R.fmtTime(L.start), onClick: function () {
        var c = check();
        if (!c.ok) { nudge(hint, el, c.focus); return; }
        var start = L.start, pay = { kind: 'booknow', serviceId: sv.id, start: start, onClose: function () {
          var now = sel.me();
          var booked = now && sel.sittingsOf(now.id).some(function (s) { return s.start === start && s.status !== 'cancelled'; });
          if (booked) { if (need) dropDraft(); ctx.close(); TF.router.go('my-booking'); }
        } };
        if (need) { pay.dob = dobText(d); pay.terms = true; }
        if (who) { pay.name = d.name.trim(); pay.email = d.email.trim(); }
        TF.sheets.open('pay', pay);
      } });
      el.appendChild(h('div.tf-sheet-foot.cp-send', null, need ? hint : null, hold));
      sync();

      /* bring the chosen day into view the first time */
      if (!L.placed) {
        L.placed = true;
        var rail = el.querySelector('.cp-days'), btn = el.querySelector('.cp-day[aria-pressed="true"]');
        var place = function () { if (rail && btn && rail.isConnected) rail.scrollLeft = Math.max(0, btn.offsetLeft - 20); };
        place(); if (window.requestAnimationFrame) requestAnimationFrame(place);
      }
    }
  });
})();
