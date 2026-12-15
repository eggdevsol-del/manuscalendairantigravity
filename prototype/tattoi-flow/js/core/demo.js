/* Tattoi Flow: the demo panel (a testing aid that sits outside the phone) and the hidden #kit gallery. */
(function () {
  'use strict';
  var TF = window.TF, ui = TF.ui, h = ui.h, R = TF.rules;
  var NEW = [
    'Clients follow their booking from a personal link. No password.',
    'A phone number is optional.',
    'Fixed-price services can be booked on the spot, without a quote.',
    'A quote holds its dates for 48 hours and nudges the client at 24.',
    'One free slot can be offered to the whole waitlist. The first deposit wins.',
    'Clients ask to move by picking from free times.',
    'A Sent, Seen, Paid tracker for the balance.',
    'Adjust the balance or mark it paid in cash at the finish.',
    'One signature covers both forms. Later sittings just say nothing changed.',
    'Settings save as you touch them.'
  ];
  var resetArmed = false, resetTimer = null, sheet = null;

  function build() {
    var st = TF.store.get(), clock = TF.sel.clock(), fill = R.fmtDate(R.fromKey(st.story.fillDayKey));
    var root = h('div.tf-stack', { style: 'gap:16px', 'data-keep': 'demo' });
    root.appendChild(h('div.tf-demo-head', null, h('b', null, 'Tattoi Flow'), h('span', null, 'Demo controls')));

    root.appendChild(h('section', null, h('h2', null, 'Who you are'),
      h('div.tf-demo-who', { role: 'group', 'aria-label': 'Who you are' }, Object.keys(TF.store.PERSONAS).map(function (k) {
        var p = TF.store.PERSONAS[k];
        return h('button', { 'aria-pressed': st.persona === k ? 'true' : 'false', 'data-key': 'persona:' + k, onclick: function () { TF.store.act('demo.persona', { persona: k }); if (sheet) sheet.close(); } }, p.label, h('small', null, p.who));
      }))));

    root.appendChild(h('section', null, h('h2', null, 'Time of day'),
      h('div.tf-demo-clock', { role: 'group', 'aria-label': 'Time of day' }, clock.chips.map(function (c) {
        return h('button.tf-chip', { 'aria-pressed': clock.chip === c.id ? 'true' : 'false', 'data-key': 'clock:' + c.id, onclick: function () { TF.store.act('demo.clock', { chip: c.id }); } }, ui.icon('clock', 16), c.label);
      })),
      h('p.tf-demo-note', { style: 'margin-top:8px' }, 'The demo clock reads ' + R.fmtDateTime(clock.now) + ' and keeps ticking.')));

    var flows = TF.sel.checklist(), done = flows.filter(function (f) { return f.done; }).length;
    root.appendChild(h('section', null, h('h2', null, 'Try this, ' + done + ' of ' + flows.length + ' done'),
      flows.map(function (f) {
        return h('div.tf-demo-flow', null,
          h('div.tf-demo-flow-title', null, h('span.tf-demo-tick' + (f.done ? '.is-done' : ''), { 'aria-hidden': 'true' }, ui.icon('check', 13)), h('span', null, f.id === 'fill' ? 'Fill ' + fill : f.title), h('span.tf-sr', null, f.done ? 'done' : 'not done yet')),
          h('ul.tf-demo-steps', null, f.steps.map(function (s) { return h('li' + (s.done ? '.is-done' : ''), null, s.label); })));
      })));

    root.appendChild(h('section', null, h('h2', null, 'What is new here'),
      h('p.tf-demo-note', { style: 'margin-bottom:6px' }, 'Proposed in this prototype, not in the current app:'),
      h('ul.tf-demo-new', null, NEW.map(function (t) { return h('li', null, t); }))));

    root.appendChild(h('section', null, h('h2', null, 'Start again'),
      ui.button(resetArmed ? 'Tap again to reset' : 'Reset all sample data', { block: true, icon: 'undo', key: 'reset', kind: resetArmed ? 'primary' : null, onClick: function () {
        if (!resetArmed) { resetArmed = true; clearTimeout(resetTimer); resetTimer = setTimeout(function () { resetArmed = false; draw(); }, 3500); draw(); return; }
        resetArmed = false; clearTimeout(resetTimer); TF.store.reset(); if (sheet) sheet.close(); ui.toast('Sample data reset', { tone: 'paid' });
      } }),
      h('p.tf-demo-note', { style: 'margin-top:8px' }, 'Everything here is sample data. No real payment is ever taken.')));
    return root;
  }
  function fill(el) {
    var act = document.activeElement, key = act && el.contains(act) ? act.getAttribute('data-key') : null, y = el.firstChild ? el.firstChild.scrollTop : 0;
    ui.clear(el); el.appendChild(build()); el.firstChild.scrollTop = y;
    if (key) { var n = el.querySelector('[data-key="' + key + '"]'); if (n) n.focus({ preventScroll: true }); }
  }
  function draw() {
    var panel = document.getElementById('demo');
    if (panel) fill(panel);
    if (sheet && sheet.body.isConnected) fill(sheet.body.firstChild);
  }
  TF.demo = {
    mount: function () {
      draw(); TF.store.subscribe(draw);
      var pill = document.getElementById('demo-pill');
      if (pill) pill.addEventListener('click', function () { TF.demo.open(); });
    },
    /** Open the panel as a sheet (the "Demo" pill on a narrow screen). */
    open: function () {
      var panel = document.getElementById('demo');
      if (sheet || (panel && getComputedStyle(panel).display !== 'none')) return;   // on a wide window the panel is already beside the phone
      sheet = ui.sheet.open({ title: 'Demo', tall: true, label: 'Demo controls', render: function (body) { var box = h('div.tf-demo'); body.appendChild(box); fill(box); }, onClose: function () { sheet = null; } });
    }
  };

  /* ---------------------------------------------------------------- #kit: every component, for reviewers */
  function section(title) { var kids = [].slice.call(arguments, 1); return h('section.tf-kit-section', null, h('h3.tf-over', null, title), kids); }
  TF.screens.register('kit', {
    render: function (el, params, ctx) {
      var st = ctx.state, L = ctx.local, hana = TF.sel.client('hana'), sit = TF.sel.sitting(st.story.hanaSittingId), q = TF.sel.quotePreview({ serviceId: 'day' });
      if (L.pct == null) { L.pct = 25; L.price = 80000; L.qty = 2; L.said = 'Nothing confirmed yet'; L.size = 'Medium'; L.styles = ['Not sure yet']; L.on = true; L.n = 4; L.text = ''; L.tick = false; }
      el.appendChild(ui.topBar({ title: 'Kit', back: true, right: [ui.iconButton('message', 'Messages', { glass: true, badge: 3 })] }));
      el.appendChild(ui.figure(ui.money(q.payTodayCents + (L.pct - 25) * 800, { key: 'kit-fig' }), 'The one big thin figure, with its caption'));

      el.appendChild(section('Wallpaper', ui.chips({ label: 'Wallpaper', value: st.artist.wallpaper, key: 'wall', options: TF.store.WALLS.map(function (w) { return { value: w, label: w.charAt(0).toUpperCase() + w.slice(1) }; }),
        onChange: function (w) { TF.store.act('settings.wallpaper', { wallpaper: w }); } })));

      var out = h('p.tf-sub', { 'data-out': 'slide' }, L.said);
      el.appendChild(section('Slide to confirm',
        ui.card(h('div.tf-stack', null, out,
          ui.slideBar({ label: 'Slide to send to Theo', doneLabel: 'Sent', key: 'slide-a', onConfirm: function () { L.said = 'Confirmed at ' + R.fmtTime(TF.now()); out.textContent = L.said; return { ok: true, undo: function () { L.said = 'Undone'; ctx.rerender(); return { ok: true }; } }; }, undo: 'Quote sent to Theo', after: function () { ctx.rerender(); } }),
          ui.slideBar({ label: 'Slide to cancel and refund A$206.80', doneLabel: 'Refunded', danger: true, key: 'slide-b', onConfirm: function () { return { ok: false, error: 'That time is taken. Pick another slot' }; } }),
          ui.slideBar({ label: 'Slide to reorder', disabled: true, hint: 'Your order is empty. Drag a quantity up first' })))));

      var pv = h('span.tf-num', null, R.money(R.deposit(L.price, L.pct) + R.clientFee(R.deposit(L.price, L.pct))));
      function live() { var d = R.deposit(L.price, L.pct); pv.textContent = R.money(d + R.clientFee(d)); }
      el.appendChild(section('Touch fill bars',
        ui.card(h('div.tf-stack', null,
          ui.fillBar({ label: 'Deposit', value: L.pct, min: 10, max: 50, step: 5, key: 'fill-pct', split: true, format: function (v) { return v + '%'; }, onInput: function (v) { L.pct = v; live(); }, onChange: function () { ctx.rerender(); } }),
          ui.fillBar({ label: 'Price', value: L.price, min: 20000, max: 200000, step: 5000, key: 'fill-price', format: R.moneyShort, ticks: [{ value: 80000, label: 'usual' }], onInput: function (v) { L.price = v; live(); }, onChange: function () { ctx.rerender(); } }),
          ui.fillBar({ label: 'Deposit', value: 25, min: 10, max: 50, step: 5, disabled: true, disabledText: '25%, fixed on Free', slim: true }),
          h('div.tf-kv', null, h('span', null, 'Client pays today'), pv)))));

      el.appendChild(section('Rings',
        ui.card(h('div.tf-line.tf-line--between', null,
          ui.ring({ value: 0.25, size: 76, label: '1.5 of 6 h', sub: 'Chair', key: 'kit-r1', title: 'Chair today' }),
          ui.ring({ value: L.pct / 50, size: 76, label: L.pct + '%', sub: 'Deposit', key: 'kit-r2', tone: 'paid' }),
          ui.ring({ value: 1, size: 76, label: '3', sub: 'Needs you', key: 'kit-r3', tone: 'attention' }),
          ui.avatar(hana, { size: 64, ring: { value: 0.25, second: 0.8, label: '1 of 4 done' } })))));

      el.appendChild(section('Split bar',
        ui.card(ui.splitBar({ key: 'kit-split', parts: [{ value: 20000, tone: 'paid', label: 'Paid', amount: 'A$200' }, { value: R.deposit(L.price, L.pct), tone: 'accent', label: 'Paying now', amount: R.moneyShort(R.deposit(L.price, L.pct)) }, { value: 40000, tone: 'hatch', label: 'On the day', amount: 'A$400' }] }))));

      el.appendChild(section('Avatar orbs, status and chips',
        ui.card(h('div.tf-stack', null,
          h('div.tf-line', null, st.clients.slice(0, 6).map(function (c) { return ui.avatar(c, { size: 44 }); })),
          h('div.tf-wrap', null, ui.status('paid', 'Deposit paid'), ui.status('waiting', 'Waiting for forms'), ui.status('attention', 'Not arrived')),
          h('div.tf-wrap', null, ui.chip('Half sleeve', { fact: true }), ui.chip('Within a month', { fact: true }), ui.chip('Latex allergy', { fact: true, tone: 'attention' })),
          ui.chips({ label: 'Size', value: L.size, key: 'size', options: R.SIZES.slice(0, 4), onChange: function (v) { L.size = v; } }),
          ui.chips({ label: 'Slots', value: 'a', key: 'slot', options: [{ value: 'a', label: 'Thu 17 Dec', sub: '10:00 am' }, { value: 'b', label: 'Fri 18 Dec', sub: '1:30 pm' }, { value: 'c', label: 'Other day' }] })))));

      el.appendChild(section('Buttons and controls',
        ui.card(h('div.tf-stack', null,
          ui.button('Pay A$206.80', { kind: 'white', big: true, icon: 'wallet', onClick: function () { ui.toast('Demo: no real payment is taken'); } }),
          h('div.tf-wrap', null, ui.button('Message', { icon: 'message', onClick: function () { ui.toast('Message sent', { tone: 'paid' }); } }), ui.button('Move', { icon: 'move', onClick: function () { ui.undoPill('Moved to Thu 17 Dec, 10:00 am', function () { return { ok: true }; }); } }), ui.button('More', { kind: 'quiet' }), ui.button('Nudge', { small: true, kind: 'primary' })),
          h('div.tf-line.tf-line--between', null, h('span', null, 'Clients can book this without a quote'), ui.toggle({ checked: L.on, label: 'Clients can book this without a quote', key: 'tog', onChange: function (v) { L.on = v; } })),
          h('div.tf-line.tf-line--between', null, h('span', null, 'Sittings'), ui.stepper({ value: L.n, min: 1, max: 52, label: 'sittings', key: 'step', onChange: function (v) { L.n = v; } })),
          h('div.tf-line', null, ui.check({ checked: L.tick, label: 'I accept the booking terms', key: 'chk', onChange: function (v) { L.tick = v; } }), h('span', null, 'I accept the booking terms')),
          ui.field({ label: 'Your idea', counter: L.text.length + ' of 10', tone: L.text.length >= 10 ? 'good' : null }, ui.input({ key: 'idea', multiline: true, value: L.text, placeholder: 'Describe your idea in a sentence', onInput: function (v) { L.text = v; } })),
          ui.copyButton('Copy link', 'tattoi.app/jesshartley')))));

      el.appendChild(section('Rows and money lines',
        ui.card(ui.row({ lead: ui.avatar(hana), title: 'Hana Sato', sub: 'Half sleeve, sitting 2 of 4', trail: 'A$600', chevron: true, onClick: function () { TF.sheets.open('sitting', { id: sit.id }); } }),
          ui.row({ lead: ui.avatar(TF.sel.client('kenji')), title: 'Kenji Mori', sub: 'Forms not signed', trail: ui.button('Nudge', { small: true }) }),
          ui.kv('Deposit', 'A$200.00'), ui.kv('Booking fee, 3.4% (min A$5)', 'A$6.80'), ui.kv('Total today', 'A$206.80', { total: true }))));

      el.appendChild(section('Timeline and notification',
        ui.card(ui.steps({ labels: ['Send your idea', 'Jess quotes', 'Pay the deposit', 'Date held'], current: 2 })),
        ui.notif({ title: 'Hartley Ink', body: 'Your balance of A$620.40 is ready to pay for today.', time: '8:00 am' })));

      el.appendChild(section('Postcards', h('div.tf-hscroll', { 'data-keep-scroll': 'kit-cards' },
        TF.sel.postcards().map(function (p) { return ui.postcard({ photo: p.photo, name: p.client.first, sub: p.request.size + ', ' + p.request.when.toLowerCase(), tag: R.fmtAgo(p.request.createdAt, TF.now()), onClick: function () { TF.sheets.open('quote', { requestId: p.request.id }); } }); })
          .concat([ui.postcard({ photo: 'ines-1', name: 'Ines', sub: 'Lapsed, re-quote', lapsed: true, tag: 'Lapsed' }), ui.postcard({ hue: 200, name: 'Sam', sub: 'Small, flexible', mini: true })]))));

      el.appendChild(section('Sitting blocks (40 px an hour)',
        ui.sittingBlock({ sitting: sit, onClick: function () { TF.sheets.open('sitting', { id: sit.id }); } }),
        ui.sittingBlock({ sitting: TF.sel.sitting(st.story.kenjiSittingId) }),
        ui.sittingBlock({ sitting: TF.sel.planSittings(st.story.theoPlanId)[0] }),
        h('button.tf-free', { style: { '--h': '90px' }, onclick: function () { TF.sheets.open('fill-day', { day: st.story.fillDayKey }); } }, h('span', null, h('b', null, 'A$900 open'), ', 4 h 30 m free'), h('span.tf-chip.is-on', null, 'Fill'))));

      el.appendChild(section('Photo', ui.photo('rory-1', { ratio: '16 / 10', tint: true })));

      el.appendChild(section('Sheets and toasts',
        h('div.tf-wrap', null,
          ui.button('Open a sheet', { key: 'open-sheet', onClick: function () {
            ui.sheet.open({ title: 'A sheet', render: function (body, hd) {
              body.appendChild(h('p.tf-sub', null, 'It rises with a spring. Drag the top down, tap outside, press Escape or use the close button.'));
              body.appendChild(ui.card(ui.kv('Deposit', 'A$200.00'), ui.kv('Booking fee', 'A$6.80'), ui.kv('Total today', 'A$206.80', { total: true })));
              body.appendChild(ui.button('Open another on top', { block: true, onClick: function () { ui.sheet.open({ title: 'Second sheet', render: function (b) { b.appendChild(h('p.tf-sub', null, 'Sheets stack. Escape closes the top one.')); } }); } }));
              body.appendChild(ui.slideBar({ label: 'Slide to close', doneLabel: 'Done', onConfirm: function () { return { ok: true }; }, after: function () { hd.close(); } }));
            } });
          } }),
          ui.button('Toast', { onClick: function () { ui.toast('Saved', { tone: 'paid' }); } }),
          ui.button('Undo pill', { onClick: function () { ui.undoPill('Quote sent to Theo', function () { return { ok: true }; }, { undone: 'Quote taken back' }); } }))));

      el.appendChild(section('Icons', ui.card(h('div.tf-kit-icons', null, ui.ICONS.map(function (n) { return h('span', { title: n }, ui.icon(n, 22)); })))));
    }
  });
})();
