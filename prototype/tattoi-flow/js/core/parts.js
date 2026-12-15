/* Tattoi Flow: shared parts used by more than one screen (TF.parts).
   TF.parts.proposalPreview(o) -> node. One drawing of a quote for the Quote sheet and the thread.
     o = { planId, side, title }                a saved plan, read from the store
     o = { name, serviceName, minutes, starts[ms], sittings, money (sel.quotePreview), depositPct, side,
           title ('Quote'), live (true while a control is being dragged), key, stuck[indexes] }   a draft
   side 'client' words it "You pay today"; anything else uses the client's first name.
   The Now card (TF.parts.nowCard) is added by js/screens/sitting.js. */
(function () {
  'use strict';
  var TF = window.TF, ui = TF.ui, h = ui.h, R = TF.rules, sel = TF.sel, MIN = 60000;
  TF.parts = TF.parts || {};
  function range(start, minutes) { return R.fmtTime(start) + ' to ' + R.fmtTime(start + minutes * MIN); }
  function many(n, one, more) { return n + ' ' + (n === 1 ? one : more); }
  /* years show only once a plan runs more than 11 months ahead */
  function needsYear(starts) { var lim = +R.addDays(TF.now(), 335); return starts.some(function (s) { return s > lim; }); }
  function fmtDateY(s, withYear) {
    var d = new Date(s);
    return R.fmtDate(s) + (withYear && d.getFullYear() !== new Date(TF.now()).getFullYear() ? ' ' + d.getFullYear() : '');
  }
  function rolled(cents, key, live) {
    if (live) ui.money(cents, { key: key });           /* moves the remembered value so nothing rolls mid-drag */
    return ui.money(cents, { key: key });
  }
  function proposalPreview(o) {
    o = o || {};
    var m, starts, n, minutes, name = o.name, service = o.serviceName, title = o.title || 'Quote', key = o.key || 'prop';
    if (o.planId) {
      var p = sel.plan(o.planId), pm = p ? sel.planMoney(p.id) : null; if (!p) return null;
      var c = sel.client(p.clientId), list = sel.planSittings(p.id).slice().sort(function (a, b) { return a.start - b.start; });
      starts = list.map(function (s) { return s.start; }); n = starts.length || 1; minutes = p.minutes; service = p.serviceName; name = name || (c ? c.first : 'Client');
      key = o.key || 'prop:' + p.id;
      m = { total: pm.totalCents, each: pm.priceCents, deposit: pm.depositCents, fee: pm.feeCents, pay: pm.payTodayCents, pct: pm.pct, onDay: pm.balanceCents };
    } else {
      var q = o.money; starts = o.starts || []; n = o.sittings || starts.length || 1; minutes = o.minutes;
      m = { total: q.totalCents, each: q.priceCents, deposit: q.depositTotalCents, fee: q.feeCents, pay: q.payTodayCents, pct: q.pct, onDay: q.balanceCents };
    }
    var year = needsYear(starts), stuck = o.stuck || [];
    var shown = starts.length > 4 ? starts.slice(0, 3) : starts, rest = starts.length - shown.length, hiddenStuck = stuck.filter(function (i) { return i >= shown.length; });
    var dates = h('ol.tf-prop-dates', { 'aria-label': 'Sitting dates' }, shown.map(function (s, i) {
      var bad = stuck.indexOf(i) >= 0;
      return h('li' + (bad ? '.is-taken' : ''), null, h('i', { 'aria-hidden': 'true' }), h('b', null, fmtDateY(s, year)), h('span', null, bad ? 'Taken' : range(s, minutes)));
    }), rest > 0 ? h('li.tf-prop-more' + (hiddenStuck.length ? '.is-taken' : ''), null, h('i', { 'aria-hidden': 'true' }),
      h('span', null, 'and ' + rest + ' more, the last on ' + fmtDateY(starts[starts.length - 1], year) + (hiddenStuck.length ? '. ' + fmtDateY(starts[hiddenStuck[0]], year) + ' is taken' : ''))) : null,
      !starts.length ? h('li.tf-prop-more', null, h('i', { 'aria-hidden': 'true' }), h('span', null, 'No date chosen yet')) : null);
    var fig = rolled(m.pay, key + '-pay', o.live), long = R.money(m.pay).length > 9;
    return h('div.tf-card.tf-card--strong.tf-prop', null,
      h('div.tf-prop-head', null,
        h('div.tf-grow', null, h('div.tf-over', null, title), h('div.tf-prop-title', { role: 'heading', 'aria-level': '4' }, service),
          h('div.tf-cap', null, many(n, 'sitting', 'sittings') + ', ' + R.fmtDuration(minutes) + (n > 1 ? ' each' : ''))),
        h('div.tf-prop-total', null, h('span.tf-num', null, R.moneyShort(m.total)), n > 1 ? h('small', null, R.moneyShort(m.each) + ' each') : null)),
      dates,
      ui.splitBar({ key: key + '-split', height: 14, parts: [
        { value: m.deposit, tone: 'accent', label: 'Deposit ' + m.pct + '%', amount: R.money(m.deposit) },
        { value: m.total - m.deposit, tone: 'hatch', label: n > 1 ? 'On the days' : 'On the day', amount: R.money(m.total - m.deposit) }] }),
      h('div.tf-prop-pay', null,
        h('div.tf-prop-pay-cap', null, o.side === 'client' ? 'You pay today' : (name || 'Client') + ' pays this to book'),
        h('div.tf-prop-fig' + (long ? '.is-long' : ''), null, fig),
        h('div.tf-cap', null, 'Includes the ' + R.money(m.fee) + ' booking fee' + (n > 1 ? '. Then ' + R.money(m.onDay) + ' on each sitting day' : ''))));
  }
  TF.parts.proposalPreview = proposalPreview;
})();
