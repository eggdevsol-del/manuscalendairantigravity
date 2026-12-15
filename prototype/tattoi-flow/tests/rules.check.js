/* Run with: node tests/rules.check.js
   Covers js/core/rules.js, then checks the sample world (data.js) and the store actions keep money consistent. */
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const R = require(path.join(__dirname, '../js/core/rules.js'));

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; }
  catch (e) { failed++; console.error('FAIL  ' + name + '\n      ' + String(e.message).split('\n').join('\n      ')); }
}
const eq = assert.equal, deq = assert.deepEqual;

/* A fixed Tuesday so the tests do not depend on the day they run. */
const TUE = new Date(2026, 0, 13);                        // Tue 13 Jan 2026
const at = (d, h, m) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m || 0).getTime();
const day = { on: true, type: 'tattoo', start: 600, end: 1080, breakStart: 780, breakEnd: 810 };
const off = { on: false, type: 'off', start: 600, end: 1080, breakStart: 780, breakEnd: 810 };
const HOURS = [off, off, day, day, day, day, day];        // Tue-Sat 10:00 am-6:00 pm, break 1:00-1:30
const SERVICES = [
  { id: 'flash', name: 'Flash piece', sittings: 1, minutes: 120, priceCents: 40000 },
  { id: 'day', name: 'Day session', sittings: 1, minutes: 240, priceCents: 80000 },
  { id: 'half', name: 'Half sleeve', sittings: 4, minutes: 240, priceCents: 80000 },
  { id: 'full', name: 'Full sleeve', sittings: 8, minutes: 300, priceCents: 100000 },
  { id: 'touch', name: 'Touch-up', sittings: 1, minutes: 60, priceCents: 15000 }
];
const ctx = (busy, now, extra) => Object.assign({ hours: HOURS, busy: busy || [], now: now == null ? at(TUE, 8, 40) : now }, extra || {});

/* ---------------------------------------------------------------- fees */
test('client fee is 3.4% with a A$5 minimum', () => {
  eq(R.clientFee(20000), 680); eq(R.clientFee(60000), 2040); eq(R.clientFee(10000), 500);
  eq(R.clientFee(14705), 500); eq(R.clientFee(14706), 500); eq(R.clientFee(14750), 502); eq(R.clientFee(0), 0);
  eq(R.clientFee(80000), 2720);
});
test('artist fee is 2% on Free and nothing on Pro and Studio', () => {
  eq(R.artistFee(20000, 'free'), 400); eq(R.artistFee(60000, 'free'), 1200);
  eq(R.artistFee(20000, 'pro'), 0); eq(R.artistFee(20000, 'studio'), 0);
});
test('worked example: A$800 sitting on Free', () => {
  const q = R.quoteMoney({ priceCents: 80000, sittings: 1, plan: 'free' });
  eq(q.pct, 25); eq(q.depositCents, 20000); eq(q.balanceCents, 60000);
  deq(q.depositPayment, { baseCents: 20000, clientFeeCents: 680, clientTotalCents: 20680, artistFeeCents: 400, netCents: 19600 });
  deq(q.balancePayment, { baseCents: 60000, clientFeeCents: 2040, clientTotalCents: 62040, artistFeeCents: 1200, netCents: 58800 });
});
test('worked example: A$100 payment carries the A$5 minimum', () => {
  deq(R.payment(10000, 'free'), { baseCents: 10000, clientFeeCents: 500, clientTotalCents: 10500, artistFeeCents: 200, netCents: 9800 });
});
test('on Pro the artist keeps the whole payment', () => {
  const p = R.payment(20000, 'pro'); eq(p.artistFeeCents, 0); eq(p.netCents, 20000); eq(p.clientTotalCents, 20680);
});
test('cash carries no fees', () => {
  deq(R.payment(60000, 'free', 'cash'), { baseCents: 60000, clientFeeCents: 0, clientTotalCents: 60000, artistFeeCents: 0, netCents: 60000 });
});

/* ---------------------------------------------------------------- deposits and plans */
test('deposit % is fixed at 25 on Free and 10-50 in fives on Pro and Studio', () => {
  eq(R.depositPct('free', 40), 25); eq(R.depositPct('free'), 25);
  eq(R.depositPct('pro'), 25); eq(R.depositPct('pro', 40), 40); eq(R.depositPct('pro', 5), 10);
  eq(R.depositPct('pro', 95), 50); eq(R.depositPct('studio', 32), 30); eq(R.depositPct('pro', 33), 35);
  eq(R.depositLocked('free'), true); eq(R.depositLocked('pro'), false);
});
test('a multi-sitting plan bundles every deposit into one payment', () => {
  const q = R.quoteMoney({ priceCents: 80000, sittings: 4, plan: 'free' });
  eq(q.depositTotalCents, 80000); eq(q.totalCents, 320000);
  eq(q.depositPayment.clientFeeCents, 2720); eq(q.depositPayment.clientTotalCents, 82720);
  eq(q.depositPayment.netCents, 78400); eq(q.balancePayment.clientTotalCents, 62040);
});
test('deposit on Pro at 40%', () => {
  const q = R.quoteMoney({ priceCents: 80000, sittings: 1, plan: 'pro', depositPct: 40 });
  eq(q.depositCents, 32000); eq(q.depositPayment.clientTotalCents, 33088); eq(q.balanceCents, 48000);
});
test('plan costs and the A$4,950 crossover', () => {
  eq(R.CROSSOVER_CENTS, 495000);
  let c = R.planCosts(495000); eq(c.free, 9900); eq(c.pro, 9900); eq(c.cheapest, 'free');
  c = R.planCosts(495100); eq(c.free, 9902); eq(c.cheapest, 'pro');
  c = R.planCosts(300000); eq(c.free, 6000); eq(c.cheapest, 'free'); eq(c.savingCents, 3900);
  c = R.planCosts(800000); eq(c.free, 16000); eq(c.cheapest, 'pro'); eq(c.savingCents, 6100); eq(c.studio, 49900);
});

/* ---------------------------------------------------------------- formatting */
test('money text', () => {
  eq(R.money(123450), 'A$1,234.50'); eq(R.money(20680), 'A$206.80'); eq(R.money(500), 'A$5.00');
  eq(R.money(0), 'A$0.00'); eq(R.money(-20680), '-A$206.80'); eq(R.money(100000000), 'A$1,000,000.00');
  eq(R.moneyShort(80000), 'A$800'); eq(R.moneyShort(20680), 'A$206.80'); eq(R.moneyShort(495000), 'A$4,950');
});
test('dates and times', () => {
  const d = new Date(2026, 0, 14, 10, 0);
  eq(R.fmtDate(d), 'Wed 14 Jan'); eq(R.fmtTime(d), '10:00 am'); eq(R.fmtDateTime(d), 'Wed 14 Jan, 10:00 am');
  eq(R.fmtTime(new Date(2026, 0, 14, 0, 5)), '12:05 am'); eq(R.fmtTime(new Date(2026, 0, 14, 12, 0)), '12:00 pm');
  eq(R.fmtTime(1080), '6:00 pm'); eq(R.fmtRange(d, 240), '10:00 am to 2:00 pm');
  eq(R.fmtDay(d, d), 'Today'); eq(R.fmtDay(R.addDays(d, 1), d), 'Tomorrow'); eq(R.fmtDay(R.addDays(d, 2), d), 'Fri 16 Jan');
  eq(R.fmtDayTime(d, d), 'Today 10:00 am'); eq(R.dayKey(d), '2026-01-14'); eq(+R.fromKey('2026-01-14'), +R.startOfDay(d));
  eq(R.weekStart(d).getDay(), 1); eq(R.fmtDate(R.weekStart(d)), 'Mon 12 Jan');
});
test('durations and relative time', () => {
  eq(R.fmtDuration(40), '40 m'); eq(R.fmtDuration(240), '4 h'); eq(R.fmtDuration(130), '2 h 10 m');
  const now = at(TUE, 9, 20);
  eq(R.fmtIn(at(TUE, 10, 0), now), 'in 40 m'); eq(R.fmtIn(at(R.addDays(TUE, 12), 10), now), 'in 12 days');
  eq(R.fmtIn(at(R.addDays(TUE, 1), 10), now), 'tomorrow');
  eq(R.fmtAgo(now - 2 * R.HOUR, now), '2 h ago'); eq(R.fmtAgo(now - 30000, now), 'just now');
  eq(R.fmtAgo(now - 12 * R.MIN, now), '12 m ago'); eq(R.fmtAgo(now - 26 * R.HOUR, now), 'yesterday');
  eq(R.plural(1, 'sitting'), '1 sitting'); eq(R.plural(3, 'sitting'), '3 sittings');
});

/* ---------------------------------------------------------------- free time */
test('closed days have no hours; an override day borrows a working day', () => {
  const sun = new Date(2026, 0, 11);
  eq(R.hoursFor(sun, HOURS), null); eq(R.hoursFor(TUE, HOURS).start, 600);
  eq(R.hoursFor(sun, HOURS, R.dayKey(sun)).start, 600); eq(R.workMinutes(TUE, HOURS), 450); eq(R.workMinutes(sun, HOURS), 0);
});
test('free blocks split around sittings and the break', () => {
  const busy = [{ id: 'a', start: at(TUE, 10), minutes: 60 }];
  const b = R.freeBlocks(TUE, ctx(busy));
  deq(b.map(x => [x.startMin, x.endMin]), [[660, 780], [810, 1080]]);
  eq(R.freeMinutes(TUE, ctx(busy)), 390);
  deq(R.freeBlocks(new Date(2026, 0, 12), ctx()), []);                       // Monday, closed
});
test('free blocks on today start from now, rounded up to the half hour', () => {
  const b = R.freeBlocks(TUE, ctx([], at(TUE, 14, 10)));
  deq(b.map(x => [x.startMin, x.endMin]), [[870, 1080]]);
  deq(R.freeBlocks(R.addDays(TUE, -1), ctx([], at(TUE, 14, 10))), []);
});
test('a slot must sit in hours, clear of sittings, and never in the past', () => {
  const busy = [{ id: 'a', start: at(TUE, 10), minutes: 240 }, { id: 'b', start: at(TUE, 15), minutes: 120 }];
  eq(R.slotFits(TUE, 600, 120, ctx(busy)), false);       // taken
  eq(R.slotFits(TUE, 840, 60, ctx(busy)), true);         // 2:00-3:00 pm
  eq(R.slotFits(TUE, 840, 120, ctx(busy)), false);       // runs into the 3:00 pm sitting
  eq(R.slotFits(TUE, 1020, 60, ctx(busy)), true);        // 5:00-6:00 pm
  eq(R.slotFits(TUE, 1020, 120, ctx(busy)), false);      // past closing
  eq(R.slotFits(TUE, 540, 60, ctx(busy)), false);        // before opening
  eq(R.slotFits(TUE, 1020, 60, ctx(busy, at(TUE, 17, 30))), false);  // already started
  eq(R.slotFits(TUE, 600, 240, ctx(busy, null, { excludeId: 'a' })), true);
});
test('the break: short sittings stay on one side, long ones may run through it', () => {
  eq(R.slotFits(TUE, 720, 120, ctx()), false);           // 12:00-2:00 pm, 2 h fits before the break so may not cross it
  eq(R.slotFits(TUE, 660, 120, ctx()), true);            // 11:00 am-1:00 pm
  eq(R.slotFits(TUE, 810, 120, ctx()), true);            // 1:30-3:30 pm
  eq(R.slotFits(TUE, 600, 240, ctx()), true);            // 4 h cannot fit before the break, so it may run through
  eq(R.slotFits(TUE, 600, 195, ctx()), false);           // would end inside the break
  eq(R.slotFits(TUE, 600, 300, ctx()), true);            // 5 h
});
test('free-slot finder: three next slots, one per day, honouring everything', () => {
  const busy = [{ id: 'a', start: at(TUE, 10), minutes: 240 }, { id: 'b', start: at(TUE, 15), minutes: 120 }];
  const s = R.freeSlots({ minutes: 240, limit: 3 }, ctx(busy));
  deq(s.map(x => R.fmtDateTime(x.start)), ['Wed 14 Jan, 10:00 am', 'Thu 15 Jan, 10:00 am', 'Fri 16 Jan, 10:00 am']);
  const t = R.freeSlots({ minutes: 60, limit: 2 }, ctx(busy));
  deq(t.map(x => R.fmtDateTime(x.start)), ['Tue 13 Jan, 2:00 pm', 'Wed 14 Jan, 10:00 am']);
});
test('free-slot finder skips closed days and gives notice from now', () => {
  const sat = new Date(2026, 0, 17);
  const s = R.freeSlots({ minutes: 120, limit: 2 }, ctx([], at(sat, 17, 0)));
  deq(s.map(x => R.fmtDateTime(x.start)), ['Tue 20 Jan, 10:00 am', 'Wed 21 Jan, 10:00 am']);
  const t = R.freeSlots({ minutes: 60, limit: 1 }, ctx([], at(TUE, 10, 10)));
  eq(R.fmtDateTime(t[0].start), 'Tue 13 Jan, 11:30 am');                    // an hour of notice, on the half hour
  const u = R.freeSlots({ minutes: 60, limit: 4, perDay: 3 }, ctx([], at(TUE, 8, 0)));
  deq(u.map(x => R.fmtTime(x.start)), ['10:00 am', '11:00 am', '12:00 pm', '10:00 am']);
});
test('every slot the finder returns passes slotFits', () => {
  const busy = [{ id: 'a', start: at(TUE, 11), minutes: 90 }, { id: 'b', start: at(R.addDays(TUE, 1), 13, 30), minutes: 240 }];
  [60, 120, 240, 300].forEach(m => {
    R.freeSlots({ minutes: m, limit: 12, perDay: 4 }, ctx(busy)).forEach(x => {
      assert.ok(x.start >= at(TUE, 9, 40)); assert.ok(R.slotFits(x.start, R.minutesOf(x.start), m, ctx(busy)));
    });
  });
});

/* ---------------------------------------------------------------- rhythm */
test('auto rhythm: weekly when every week is free', () => {
  const r = R.autoRhythm(at(R.addDays(TUE, 1), 10), 4, 240, ctx());
  eq(r.rhythm, 'weekly'); deq(r.adjusted, []);
  deq(r.starts.map(R.fmtDateTime), ['Wed 14 Jan, 10:00 am', 'Wed 21 Jan, 10:00 am', 'Wed 28 Jan, 10:00 am', 'Wed 4 Feb, 10:00 am']);
});
test('auto rhythm: falls back to fortnightly, then monthly', () => {
  const first = at(R.addDays(TUE, 1), 10);
  let busy = [{ id: 'x', start: at(R.addDays(TUE, 8), 10), minutes: 240 }];
  let r = R.autoRhythm(first, 3, 240, ctx(busy)); eq(r.rhythm, 'fortnightly');
  deq(r.starts.map(R.fmtDate), ['Wed 14 Jan', 'Wed 28 Jan', 'Wed 11 Feb']);
  busy = busy.concat([{ id: 'y', start: at(R.addDays(TUE, 15), 12), minutes: 120 }]);
  r = R.autoRhythm(first, 3, 240, ctx(busy)); eq(r.rhythm, 'monthly');
  deq(r.starts.map(R.fmtDate), ['Wed 14 Jan', 'Wed 11 Feb', 'Wed 11 Mar']);
});
test('auto rhythm: when nothing is fully free, clashing dates move to the next free slot', () => {
  const first = at(R.addDays(TUE, 1), 10);
  const busy = [7, 14, 28].map((n, i) => ({ id: 'b' + i, start: at(R.addDays(TUE, 1 + n), 10), minutes: 240 }));
  const r = R.autoRhythm(first, 3, 240, ctx(busy));
  eq(r.rhythm, 'weekly'); deq(r.adjusted, [1, 2]);
  deq(r.starts.map(R.fmtDateTime), ['Wed 14 Jan, 10:00 am', 'Wed 21 Jan, 2:00 pm', 'Wed 28 Jan, 2:00 pm']);
  eq(R.checkStarts(r.starts, 240, ctx(busy)).length, 0);
});
test('rhythm keeps the weekday and start time, and holds the count to 1-52', () => {
  const st = R.rhythmStarts(at(TUE, 13, 30), 3, 'fortnightly');
  deq(st.map(R.fmtDateTime), ['Tue 13 Jan, 1:30 pm', 'Tue 27 Jan, 1:30 pm', 'Tue 10 Feb, 1:30 pm']);
  eq(R.autoRhythm(at(R.addDays(TUE, 1), 10), 99, 60, ctx()).starts.length, 52);
  eq(R.autoRhythm(at(R.addDays(TUE, 1), 10), 0, 60, ctx()).starts.length, 1);
});
test('out-of-hours description', () => {
  eq(R.outOfHours(at(TUE, 16), 240, HOURS), 'Ends 2 h after you close at 6:00 pm');
  eq(R.outOfHours(at(TUE, 9), 120, HOURS), 'Starts 1 h before you open at 10:00 am');
  eq(R.outOfHours(at(new Date(2026, 0, 12), 10), 120, HOURS), 'You are closed on Mondays');
  eq(R.outOfHours(at(TUE, 10), 240, HOURS), null);
  eq(R.outOfHours(at(TUE, 17, 30), 60, HOURS), 'Ends 30 m after you close at 6:00 pm');
});

/* ---------------------------------------------------------------- fill this day */
test('fill-day worth: free minutes x hourly rate of the first priced service, to the nearest A$50', () => {
  eq(R.hourlyRate(SERVICES), 20000);
  eq(R.fillWorth(300, SERVICES), 100000); eq(R.fillWorth(390, SERVICES), 130000); eq(R.fillWorth(195, SERVICES), 65000);
  eq(R.fillWorth(100, SERVICES), 35000);
  const busy = [{ id: 'a', start: at(TUE, 10), minutes: 60 }];
  deq(R.fillDay(TUE, ctx(busy), SERVICES), { freeMinutes: 390, worthCents: 130000, show: true });
  const full = [{ id: 'a', start: at(TUE, 10), minutes: 180 }, { id: 'b', start: at(TUE, 13, 30), minutes: 180 }];
  eq(R.fillDay(TUE, ctx(full), SERVICES).show, false);                       // 90 minutes free
  eq(R.fillDay(new Date(2026, 0, 12), ctx(), SERVICES).show, false);         // closed
});

/* ---------------------------------------------------------------- people */
test('age check', () => {
  const now = new Date(2026, 0, 13);
  eq(R.age({ d: 13, m: 1, y: 2008 }, now), 18); eq(R.isAdult({ d: 13, m: 1, y: 2008 }, now), true);
  eq(R.age({ d: 14, m: 1, y: 2008 }, now), 17); eq(R.isAdult({ d: 14, m: 1, y: 2008 }, now), false);
  eq(R.age('1994-06-02', now), 31); eq(R.age({ d: 31, m: 2, y: 2000 }, now), null); eq(R.age({ d: 1, m: 1, y: 2030 }, now), null);
  eq(R.isAdult(null, now), false);
});
test('request rules', () => {
  const now = new Date(2026, 0, 13);
  const good = { idea: 'A small fern on my wrist', name: 'Sam', email: 'sam@example.com', dob: '1996-03-04', terms: true, photos: [] };
  eq(R.validateRequest(good, now).ok, true);
  eq(R.validateRequest(Object.assign({}, good, { idea: 'A fern' }), now).hint, 'Add 4 more characters to your idea');
  eq(R.validateRequest(Object.assign({}, good, { dob: '2010-03-04' }), now).hint, 'You need to be 18 or over to book a tattoo');
  eq(R.validateRequest(Object.assign({}, good, { terms: false }), now).hint, 'Tick the terms to send');
  eq(R.validateRequest(Object.assign({}, good, { photos: new Array(11).fill('x') }), now).ok, false);
  eq(R.validateRequest(Object.assign({}, good, { email: 'sam@' }), now).ok, false);
});
test('a requested size picks a service', () => {
  eq(R.serviceForSize('Half sleeve', SERVICES).id, 'half'); eq(R.serviceForSize('Full sleeve', SERVICES).id, 'full');
  eq(R.serviceForSize('Large', SERVICES).id, 'day'); eq(R.serviceForSize('Medium', SERVICES).id, 'flash'); eq(R.serviceForSize('Tiny', SERVICES).id, 'flash');
});

/* ---------------------------------------------------------------- aftercare, moving, payouts, supplies */
test('aftercare: 42 days in 5 phases', () => {
  const done = at(TUE, 14);
  const ph = n => R.aftercare(done, at(R.addDays(TUE, n - 1), 9));
  eq(ph(1).phase.label, 'Fresh'); eq(ph(1).day, 1); eq(ph(3).phase.label, 'Fresh'); eq(ph(4).phase.label, 'Settling');
  eq(ph(7).phase.label, 'Settling'); eq(ph(8).phase.label, 'Peeling'); eq(ph(14).phase.label, 'Peeling');
  eq(ph(15).phase.label, 'Healing'); eq(ph(28).phase.label, 'Healing'); eq(ph(29).phase.label, 'Healed');
  eq(ph(42).done, false); eq(ph(43).done, true); eq(ph(43).day, 42); eq(ph(21).progress, 0.5);
  eq(R.AFTERCARE.every(p => p.tips.length === 3), true);
});
test('a client can ask to move only with 72 hours of notice', () => {
  const now = at(TUE, 9);
  eq(R.canAskToMove(at(R.addDays(TUE, 3), 9), now), true); eq(R.canAskToMove(at(R.addDays(TUE, 3), 8, 59), now), false);
});
test('payouts land on the first Thursday at least two days later', () => {
  eq(R.fmtDateTime(R.payoutDate(at(TUE, 14))), 'Thu 15 Jan, 9:00 am');
  eq(R.fmtDate(R.payoutDate(at(R.addDays(TUE, 1), 14))), 'Thu 22 Jan');
  eq(R.fmtDate(R.payoutDate(at(R.addDays(TUE, 4), 14))), 'Thu 22 Jan');
});
test('supply totals: A$15 shipping, free over A$250, 3.4% fee with a A$5 minimum on top', () => {
  let t = R.supplyTotals([{ priceCents: 4200, qty: 2 }, { priceCents: 3600, qty: 1 }]);
  deq([t.subtotalCents, t.shippingCents, t.feeCents, t.totalCents], [12000, 1500, 500, 14000]);
  t = R.supplyTotals([{ priceCents: 5000, qty: 5 }]);
  deq([t.subtotalCents, t.shippingCents, t.feeCents, t.totalCents, t.toFreeShippingCents], [25000, 0, 850, 25850, 0]);
  t = R.supplyTotals([]); eq(t.totalCents, 0);
});
test('reorder-due estimate walks the chair hours', () => {
  const now = at(TUE, 9), last = at(R.addDays(TUE, -20), 9);
  const sittings = [-14, -7, -1].map(n => ({ start: at(R.addDays(TUE, n), 10), minutes: 240 }))
    .concat([0, 1, 2, 3, 4].map(n => ({ start: at(R.addDays(TUE, n), 10), minutes: 240 })));
  const r = R.reorderDue({ lastOrderAt: last, coverHours: 30, sittings, now });
  eq(r.usedHours, 12); eq(r.bookedHours14, 20); eq(r.days, 4); eq(R.fmtDate(r.dueAt), 'Sat 17 Jan');
});

/* ---------------------------------------------------------------- the sample world and the store */
const TF = require(path.join(__dirname, '../js/core/store.js'));
const sel = TF.sel, store = TF.store;
const act = (n, p) => store.act(n, p);
const okAct = (n, p) => { const r = act(n, p); assert.ok(r.ok, n + ': ' + r.error); return r; };
const sumBy = (l, f) => l.reduce((n, x) => n + f(x), 0);
function ledgerHolds(st) {
  st.payments.forEach(p => {
    if (p.type === 'refund') { assert.ok(p.baseCents < 0 && p.clientTotalCents === p.baseCents + p.clientFeeCents && p.netCents === p.baseCents - p.artistFeeCents); return; }
    const x = R.payment(p.baseCents, p.tier, p.method);
    deq([p.clientFeeCents, p.clientTotalCents, p.artistFeeCents, p.netCents], [x.clientFeeCents, x.clientTotalCents, x.artistFeeCents, x.netCents], 'payment ' + p.id);
  });
  st.sittings.forEach(s => {
    let paid = 0;
    st.payments.forEach(p => {
      if (p.sittingIds.indexOf(s.id) < 0) return;
      if (p.type === 'deposit') paid += s.depositCents;
      else if (p.type === 'balance') paid += p.baseCents;
      else if (p.type === 'refund') paid += p.sittingIds.length === 1 ? p.baseCents : -s.depositCents;
    });
    st.payments.forEach(p => { if (p.type === 'balance' && p.refundedAt && p.sittingIds.indexOf(s.id) >= 0) paid += 0; });
    eq(s.paidCents, paid, 'sitting ' + s.id + ' paid ' + s.paidCents + ' vs ledger ' + paid);
    eq(s.paymentStatus, s.paidCents >= s.priceCents ? 'fully_paid' : s.paidCents > 0 ? 'deposit_paid' : 'pending_deposit');
    assert.ok(s.paidCents <= s.priceCents);
  });
  st.plans.forEach(pl => {
    const list = pl.sittings.map(sel.sitting);
    eq(pl.depositCents, sumBy(list, s => s.depositCents), 'plan deposit ' + pl.id);
    if (pl.status === 'accepted') { const pay = sel.payment(pl.depositPaymentId); eq(pay.baseCents, pl.depositCents); }
    if (pl.status === 'pending') assert.ok(list.every(s => s.status === 'pending'));
  });
  const held = st.sittings.filter(sel.holds).sort((a, b) => a.start - b.start);
  for (let i = 1; i < held.length; i++) assert.ok(held[i].start >= held[i - 1].start + held[i - 1].minutes * 60000, 'overlap ' + held[i].id);
}
[new Date(), new Date(2026, 0, 13), new Date(2026, 0, 11), new Date(2026, 0, 12), new Date(2026, 0, 17), new Date(2026, 1, 26)].forEach((today, n) => {
  const tag = ' [' + R.fmtDate(today) + ']';
  const fresh = () => store.init({ fresh: true, today });
  test('sample world is consistent' + tag, () => {
    const st = fresh(); ledgerHolds(st);
    const h = sel.sitting(st.story.hanaSittingId), k = sel.sitting(st.story.kenjiSittingId);
    eq(R.fmtDayTime(h.start, TF.now()), 'Today 10:00 am'); eq(h.index, 2); eq(h.total, 4); eq(sel.remaining(h), 60000); assert.ok(h.forms.signedAt);
    eq(R.fmtTime(k.start), '3:00 pm'); eq(k.forms.signedAt, null); eq(sel.client('hana').tags[0], 'Latex allergy');
    eq(sel.sittingMoney(h).payTotalCents, 62040);
    eq(sel.postcards().length, 3); eq(st.waitlist.length, 3);
    eq(sel.planMoney(st.story.theoPlanId).payTodayCents, 20680); eq(sel.planMoney(st.story.theoPlanId).receiveCents, 19600);
    const f = sel.fillDay(R.fromKey(st.story.fillDayKey)); assert.ok(f.show && f.freeMinutes >= 300, 'fill day has 5+ free hours');
    eq(f.worthCents, R.fillWorth(f.freeMinutes, st.artist.services));
    const w = sel.whoNext(); eq(w.figure, '1 h 20 m'); eq(w.caption.indexOf('until Hana'), 0); eq(w.caption.includes('A$900 to collect today'), true);
    eq(sel.rings().needs.count, sel.needsYou().length); assert.ok(sel.needsYou().some(x => x.kind === 'forms' && x.clientId === 'kenji'));
    assert.ok(sel.needsYou().some(x => x.kind === 'unpaid' && x.clientId === 'ava'));
    const river = sel.river(); eq(river.length, 17); assert.ok(river.slice(0, 8).every(x => x.earnedCents > 0)); assert.ok(river.slice(9, 13).some(x => x.bookedCents > 0));
    eq(sumBy(river, x => x.earnedCents), sumBy(st.payments.filter(p => p.at >= river[0].start && p.at < river[16].start + 7 * R.DAY), p => p.netCents));
    const facts = sel.moneyFacts(); assert.ok(facts.readyCents > 0); eq(facts.collectCents, 11250); assert.ok(facts.bookedAheadCents > 500000);
    const ppl = sel.people(); assert.ok(ppl.thisWeek.length >= 4 && ppl.dueBack.length >= 2 && ppl.later.length + ppl.thisMonth.length >= 2);
    assert.ok(ppl.dueBack.some(x => x.client.id === 'ethan' && /unfinished/.test(x.reason)));
    const sup = sel.supplies(); assert.ok(sup.reorder.days >= 4 && sup.reorder.days <= 6, 'reorder in ' + sup.reorder.days); eq(sup.lines.length, 4); eq(sup.totals.subtotalCents, 20800);
    eq(st.supplies.products.length, 12); eq(st.supplies.orders.length, 3);
    eq(sel.artistPage().facts[0], 'From A$400'); assert.ok(sel.nextOpening());
    eq(sel.clientStage('theo').figure, 'A$206.80'); eq(sel.clientStage('hana').figure, 'Today 10:00 am'); eq(sel.clientStage('rory').stage, 'sent');
    Object.keys(TF.data.PHOTOS).forEach(k2 => assert.ok(require('node:fs').existsSync(path.join(__dirname, '..', TF.data.PHOTOS[k2].src))));
    st.sittings.concat(st.plans).forEach(x => assert.ok(TF.data.PHOTOS[x.photo], 'photo ' + x.photo));
  });
  if (n > 2) return;
  test('visitor request -> quote in one go -> deposit paid' + tag, () => {
    const st = fresh();
    okAct('demo.persona', { persona: 'visitor' }); eq(sel.me(), null);
    eq(act('request.send', { idea: 'short', name: 'Sam Lee', email: 'sam@example.com', dob: '1995-05-05', terms: true }).ok, false);
    eq(act('request.send', { idea: 'A fern on my wrist', name: 'Sam Lee', email: 'sam@example.com', dob: '2012-05-05', terms: true }).error, 'You need to be 18 or over to book a tattoo');
    const r = okAct('request.send', { idea: 'A fern on my wrist, fine line', name: 'Sam Lee', email: 'sam@example.com', dob: '1995-05-05', terms: true, size: 'Large', photos: ['rory-6'] });
    eq(sel.me().name, 'Sam Lee'); eq(sel.postcards()[0].request.id, r.requestId); eq(sel.postcards().length, 4); eq(sel.clientStage().stage, 'sent');
    okAct('demo.persona', { persona: 'jess' });
    const pc = sel.postcards()[0], slots = sel.freeSlots({ minutes: pc.service.minutes, limit: 3 });
    eq(pc.service.id, 'day'); eq(slots.length, 3);
    eq(act('quote.send', { requestId: r.requestId, serviceId: 'day', starts: [sel.sitting(st.story.hanaSittingId).start] }).ok, false);
    const late = R.at(slots[0].start, 16 * 60), lr = act('quote.send', { requestId: r.requestId, serviceId: 'day', starts: [late] });
    eq(lr.ok, false); eq(lr.needsConfirm, true); eq(lr.error, 'Ends 2 h after you close at 6:00 pm');
    const q = okAct('quote.send', { requestId: r.requestId, serviceId: 'day', starts: [slots[0].start] });
    eq(sel.postcards().length, 3); eq(sel.plan(q.planId).status, 'pending'); eq(sel.chase(q.planId).length, 3);
    eq(sel.freeSlots({ minutes: 240, limit: 1 })[0].start !== slots[0].start, true);
    q.undo(); eq(sel.postcards().length, 4); eq(sel.plan(q.planId), null);
    const q2 = okAct('quote.send', { requestId: r.requestId, serviceId: 'day', starts: [slots[0].start] });
    okAct('demo.persona', { persona: 'visitor' }); eq(sel.clientStage().figure, 'A$206.80');
    const pay = okAct('pay.deposit', { planId: q2.planId, method: 'wallet' });
    deq([pay.payment.baseCents, pay.payment.clientFeeCents, pay.payment.clientTotalCents, pay.payment.artistFeeCents, pay.payment.netCents], [20000, 680, 20680, 400, 19600]);
    eq(sel.sitting(pay.sittingId).status, 'confirmed'); eq(sel.clientStage().action.kind, 'signForms'); eq(act('pay.deposit', { planId: q2.planId }).ok, false);
    eq(act('forms.sign', { sittingId: pay.sittingId, answers: [false, false, null, false, false], consent: true, signature: true }).ok, false);
    okAct('forms.sign', { sittingId: pay.sittingId, answers: [false, true, false, false, false], consent: true, signature: true, photoOk: false });
    deq(sel.sitting(pay.sittingId).forms.flags, ['Blood thinners or other medication that affects bleeding']);
    ['request', 'quote', 'deposit', 'forms'].forEach(k => assert.ok(st.checklist[k]));
    eq(sel.checklist()[0].done, true); ledgerHolds(store.get());
  });
  test('Hana: arrive, finish, seen, pay the balance; cash; adjust' + tag, () => {
    const st = fresh(), id = st.story.hanaSittingId;
    eq(act('sitting.finish', { sittingId: id }).ok, false);
    okAct('demo.clock', { chip: 'before' });
    const a = okAct('sitting.arrive', { sittingId: id }); eq(sel.whoNext().kind, 'chair'); a.undo(); eq(sel.sitting(id).arrivedAt, null);
    okAct('demo.clock', { chip: 'chair' }); assert.ok(sel.sitting(id).arrivedAt); eq(sel.whoNext().figure, '2 h 30 m left');
    eq(Math.round(sel.rings().chair.doneMinutes), 90);
    okAct('demo.clock', { chip: 'over' }); eq(sel.whoNext().figure, 'Time is up');
    const f = okAct('sitting.finish', { sittingId: id }); eq(f.remainingCents, 60000); eq(sel.tracker(id).step, 1);
    store.flush(); eq(sel.tracker(id).step, 2); eq(sel.whoNext().figure, '50 m'); eq(sel.whoNext().caption.indexOf('until Kenji'), 0);
    okAct('demo.persona', { persona: 'hana' }); eq(sel.clientStage().figure, 'A$620.40'); eq(sel.clientStage().action.kind, 'payBalance');
    const p = okAct('pay.balance', { sittingId: id }); deq([p.payment.clientTotalCents, p.payment.netCents], [62040, 58800]);
    eq(sel.tracker(id).step, 3); eq(sel.sitting(id).paymentStatus, 'fully_paid'); eq(act('pay.balance', { sittingId: id }).ok, false);
    assert.ok(sel.clientStage().stage === 'booked' || sel.clientStage().stage === 'healing'); ledgerHolds(store.get());
    const st2 = fresh(), k = st2.story.kenjiSittingId;
    okAct('demo.clock', { chip: 'over' });
    eq(act('sitting.adjust', { sittingId: k, priceCents: 5000 }).ok, false);
    const adj = okAct('sitting.adjust', { sittingId: k, addMinutes: 60 }); eq(sel.sitting(k).priceCents, 60000); eq(sel.sitting(k).minutes, 180); eq(adj.remainingCents, 50000);
    adj.undo(); eq(sel.sitting(k).priceCents, 40000);
    okAct('sitting.adjust', { sittingId: k, priceCents: 45000 });
    const c = okAct('sitting.cash', { sittingId: k }); eq(sel.payment(c.paymentId).netCents, 35000); eq(sel.payment(c.paymentId).clientFeeCents, 0);
    eq(sel.sitting(k).paymentStatus, 'fully_paid'); ledgerHolds(store.get());
  });
  test('move, ask to move, cancel with refund, cancel keeping the deposit, no-show' + tag, () => {
    let st = fresh(); const id = st.story.hanaSittingId, plan = sel.plan(sel.sitting(id).planId), third = sel.sitting(plan.sittings[2]);
    const slots = sel.freeSlots({ minutes: 240, limit: 6, perDay: 2, excludeId: third.id });
    const old = third.start, mv = okAct('sitting.move', { sittingId: third.id, start: slots[1].start });
    eq(sel.sitting(third.id).start, slots[1].start); eq(sel.sitting(third.id).movedFrom, old);
    mv.undo(); eq(sel.sitting(third.id).start, old);
    eq(act('sitting.move', { sittingId: third.id, start: sel.sitting(st.story.kenjiSittingId).start }).ok, false);
    okAct('demo.persona', { persona: 'hana' });
    eq(sel.moveAsk(id).ok, false); eq(act('move.ask', { sittingId: id, start: slots[0].start }).ok, false);
    const ask = sel.moveAsk(third.id); eq(ask.ok, true); assert.ok(ask.slots.length >= 3);
    const m = okAct('move.ask', { sittingId: third.id, start: ask.slots[2].start });
    okAct('demo.persona', { persona: 'jess' }); assert.ok(sel.needsYou().some(x => x.kind === 'move'));
    okAct('move.answer', { moveId: m.moveId, agree: true }); eq(sel.sitting(third.id).start, ask.slots[2].start); eq(sel.move(m.moveId).status, 'agreed');
    const pv = sel.cancelPreview(third.id, true); eq(pv.count, 2); eq(pv.refundCents, 2 * (20000 + 680)); eq(pv.keepCents, 40000);
    const c = okAct('sitting.cancel', { sittingId: third.id, mode: 'refund', all: true, reason: 'Jess is away' }); eq(c.refundCents, 41360); eq(c.freed.length, 2);
    eq(sel.sitting(third.id).status, 'cancelled'); eq(sel.sitting(third.id).paidCents, 0); ledgerHolds(store.get());
    c.undo(); eq(sel.sitting(third.id).status, 'confirmed'); ledgerHolds(store.get());
    const keep = okAct('sitting.cancel', { sittingId: third.id, mode: 'keep' }); eq(keep.keptCents, 20000); eq(sel.sitting(third.id).paidCents, 20000); ledgerHolds(store.get());
    st = fresh();
    okAct('demo.persona', { persona: 'theo' }); okAct('pay.deposit', { planId: st.story.theoPlanId });
    const ts = sel.plan(st.story.theoPlanId).sittings[0]; eq(sel.cancelPreview(ts).refundCents, 20680);
    const before = sel.weekMoney().netCents;
    eq(okAct('sitting.cancel', { sittingId: ts, mode: 'refund' }).refundCents, 20680); eq(sel.plan(st.story.theoPlanId).status, 'refunded');
    eq(sel.weekMoney().netCents, before - 19600); ledgerHolds(store.get());
    eq(act('sitting.noshow', { sittingId: st.story.kenjiSittingId }).ok, false);
    okAct('demo.clock', { chip: 'tomorrow' });
    const ns = okAct('sitting.noshow', { sittingId: st.story.kenjiSittingId }); eq(ns.keptCents, 10000); eq(sel.sitting(st.story.kenjiSittingId).status, 'no-show');
    ns.undo(); eq(sel.sitting(st.story.kenjiSittingId).status, 'confirmed');
  });
  test('quotes chase themselves: reminder at 24 h, lapse at 48 h' + tag, () => {
    const st = fresh(), ines = st.story.inesPlanId;
    eq(sel.plan(ines).nudgedAt, null); eq(sel.chase(ines)[1].done, false);
    okAct('demo.clock', { chip: 'chair' }); assert.ok(sel.plan(ines).nudgedAt); eq(sel.plan(ines).status, 'pending');
    okAct('demo.clock', { chip: 'tomorrow' }); eq(sel.plan(ines).status, 'pending'); assert.ok(sel.plan(st.story.theoPlanId).nudgedAt);
    st.clock.offset += 2 * R.HOUR; store.heartbeat();
    eq(sel.plan(ines).status, 'lapsed'); assert.ok(sel.postcards().some(p => p.lapsed && p.client.id === 'ines'));
    eq(sel.planSittings(ines)[0].status, 'cancelled'); eq(act('pay.deposit', { planId: ines }).ok, false);
    okAct('demo.persona', { persona: 'theo' }); okAct('quote.decline', { planId: st.story.theoPlanId }); eq(sel.plan(st.story.theoPlanId).status, 'declined');
  });
  test('fill a day: waitlist offer, first deposit wins; last-minute offer' + tag, () => {
    let st = fresh(); const day = R.fromKey(st.story.fillDayKey), f = sel.fillDay(day), block = f.blocks[f.blocks.length - 1];
    assert.ok(block.minutes >= 240);
    const o = okAct('offer.waitlist', { start: block.start }); eq(o.count, 3); eq(sel.openOffers().length, 1);
    eq(sel.fillDay(day).freeMinutes, f.freeMinutes - 240);
    eq(sel.offersFor('olivia')[0].payTodayCents, 10500);
    okAct('demo.persona', { persona: 'jess' });
    const t = okAct('offer.take', { offerId: o.offerId, clientId: 'ethan' }); eq(t.payment.clientTotalCents, 20680);
    eq(sel.offer(o.offerId).status, 'taken'); eq(act('offer.take', { offerId: o.offerId, clientId: 'olivia' }).error, 'Someone else took this time first. You are still on the waitlist');
    eq(st.waitlist.length, 2); assert.ok(store.get().waitlist.every(w => w.status === 'waiting')); eq(sel.sitting(t.sittingId).start, block.start); ledgerHolds(store.get());
    st = fresh();
    const o2 = okAct('offer.waitlist', { start: block.start, entries: [{ waitlistId: 'w1' }, { waitlistId: 'w3' }] }); eq(o2.count, 2);
    store.flush(); eq(sel.offer(o2.offerId).status, 'taken'); eq(sel.offer(o2.offerId).takenBy, 'olivia'); eq(store.get().waitlist.length, 2);
    st = fresh();
    const u = okAct('offer.waitlist', { start: block.start }); u.undo(); eq(sel.openOffers().length, 0); eq(store.flush(), false);
    const lm = okAct('offer.lastminute', { start: block.start, serviceId: 'flash', discountPct: 15 }); eq(lm.priceCents, 34000); assert.ok(lm.count >= 3);
    store.flush(); const off = sel.offer(lm.offerId); eq(off.status, 'taken'); eq(sel.plan(off.planId).depositCents, 8500); ledgerHolds(store.get());
  });
  test('settings change everything at once: plan, deposit %, hours, services' + tag, () => {
    const st = fresh();
    eq(act('settings.depositPct', { pct: 40 }).ok, false); eq(sel.quotePreview({ serviceId: 'day' }).receiveCents, 19600); eq(sel.quotePreview({ serviceId: 'day' }).locked, true);
    okAct('settings.plan', { plan: 'pro' }); eq(sel.quotePreview({ serviceId: 'day' }).receiveCents, 20000);
    eq(okAct('settings.depositPct', { pct: 40 }).pct, 40); const q = sel.quotePreview({ serviceId: 'day' }); eq(q.depositCents, 32000); eq(q.payTodayCents, 33088);
    eq(sel.artistPage().facts[1], '40% deposit holds your date');
    okAct('demo.clock', { chip: 'over' }); okAct('sitting.finish', { sittingId: st.story.hanaSittingId });
    const p = okAct('pay.balance', { sittingId: st.story.hanaSittingId }); eq(p.payment.artistFeeCents, 0); eq(p.payment.netCents, 60000); eq(p.payment.tier, 'pro');
    okAct('settings.plan', { plan: 'free' }); eq(st.artist.depositPct, 25); ledgerHolds(store.get());
    const open = sel.nextOpening('flash').start;
    okAct('settings.hours', { day: new Date(open).getDay(), patch: { start: 12 * 60 } }); assert.ok(sel.nextOpening('flash').start !== open);
    okAct('settings.hoursCycle', { day: 2 }); eq(st.artist.hours[2].type, 'design'); okAct('settings.hoursCycle', { day: 2 }); eq(st.artist.hours[2].on, false);
    okAct('settings.service', { serviceId: 'flash', patch: { priceCents: 45000, minutes: 150, bookNow: false } }); eq(sel.service('flash').priceCents, 45000);
    eq(act('book.now', { serviceId: 'flash', start: sel.nextOpening('flash').start }).ok, false);
    okAct('settings.reminder', { key: 'quoteNudge', on: false }); eq(sel.chase(st.story.theoPlanId).length, 2);
    okAct('settings.wallpaper', { wallpaper: 'ocean' }); eq(act('settings.wallpaper', { wallpaper: 'black' }).ok, false);
    eq(okAct('settings.booking', { linkName: 'Hartley Ink!' }).linkName, 'hartleyink');
  });
  test('book now, supplies, people, messages' + tag, () => {
    const st = fresh();
    okAct('demo.persona', { persona: 'visitor' });
    const slot = sel.nextOpening('flash'), b = okAct('book.now', { serviceId: 'flash', start: slot.start, name: 'Dee Walsh', email: 'dee@example.com' });
    eq(b.payment.clientTotalCents, 10500); eq(sel.me().name, 'Dee Walsh'); eq(sel.sitting(b.sittingId).status, 'confirmed'); eq(act('book.now', { serviceId: 'flash', start: slot.start }).ok, false);
    eq(act('book.now', { serviceId: 'day', start: sel.nextOpening('day').start }).ok, false);
    okAct('waitlist.join', { serviceId: 'flash', note: 'Earlier please' }); eq(st.waitlist.length, 4); okAct('waitlist.leave'); eq(store.get().waitlist.length, 3);
    okAct('demo.persona', { persona: 'jess' });
    okAct('supplies.qty', { productId: 'ndl-3rl', optionId: '20', qty: 3 }); let s = sel.supplies(); eq(s.totals.subtotalCents, 25000); eq(s.totals.shippingCents, 0); eq(s.totals.feeCents, 850);
    okAct('supplies.add', { productId: 'aft-balm', optionId: '50', qty: 2 });
    const ro = okAct('supplies.reorder'); eq(ro.totalCents, 28200 + R.clientFee(28200)); eq(sel.supplies().orders[0].status.label, 'Ordered'); assert.ok(sel.supplies().reorder.days > 6);
    ro.undo(); eq(sel.supplies().orders.length, 3);
    const c = okAct('client.add', { name: '  Tess   Nguyen ' }); eq(sel.client(c.clientId).name, 'Tess Nguyen'); eq(act('client.add', { name: ' ' }).ok, false);
    okAct('client.tag', { clientId: 'kenji', tag: 'Faints' }); deq(sel.client('kenji').tags, ['Faints']); okAct('client.tag', { clientId: 'kenji', tag: 'Faints' }); deq(sel.client('kenji').tags, []);
    okAct('client.note', { clientId: 'kenji', text: 'Bringing a friend' }); eq(sel.client('kenji').notes[0].text, 'Bringing a friend');
    const th = sel.thread('hana'), n = th.messages.length;
    okAct('message.send', { threadId: th.id, text: 'Can you send a photo of how it is healing?' }); eq(th.unreadClient, 1);
    store.flush(); eq(sel.thread('hana').messages.length, n + 2); eq(sel.thread('hana').messages[n + 1].text, 'I will send a photo tonight.'); eq(sel.thread('hana').unreadArtist, 1);
    okAct('thread.read', { threadId: th.id }); eq(sel.thread('hana').unreadArtist, 0); eq(act('thread.read', { threadId: th.id }).unchanged, true);
    okAct('thread.block', { threadId: th.id, on: true }); eq(act('message.send', { threadId: th.id, text: 'Hello' }).ok, false);
    okAct('forms.nudge', { sittingId: st.story.kenjiSittingId }); store.flush(); assert.ok(sel.sitting(st.story.kenjiSittingId).forms.signedAt);
    const dep = sel.payment(sel.plan(sel.sitting(st.story.kenjiSittingId).planId).depositPaymentId);
    const rf = okAct('payment.refund', { paymentId: dep.id }); eq(rf.refundCents, 10500); eq(sel.sitting(st.story.kenjiSittingId).status, 'cancelled'); ledgerHolds(store.get());
    okAct('demo.reset'); eq(store.get().clients.length, 20); eq(store.get().artist.wallpaper, 'midnight');
  });
});

console.log((failed ? 'FAILED' : 'ok') + ': ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
