/* Tattoi Flow: business rules. Pure functions, no DOM. Runs in the browser (TF.rules) and under node.
   All money is integer cents (AUD). All times are local: a "start" is epoch milliseconds, a time of day is
   minutes after midnight. */
(function (root) {
  'use strict';
  var R = {};

  /* ------------------------------------------------------------------ constants */
  R.FEE_RATE = 0.034;            // client booking fee, added on top, per transaction
  R.FEE_MIN = 500;               // A$5.00 minimum
  R.PLANS = {
    free:   { id: 'free',   label: 'Free',   monthlyCents: 0,     feeRate: 0.02, depositFixed: 25,  artists: 1 },
    pro:    { id: 'pro',    label: 'Pro',    monthlyCents: 9900,  feeRate: 0,    depositFixed: null, artists: 1 },
    studio: { id: 'studio', label: 'Studio', monthlyCents: 49900, feeRate: 0,    depositFixed: null, artists: 10 }
  };
  R.CROSSOVER_CENTS = 495000;    // Pro pays for itself above A$4,950 a month of takings
  R.DEPOSIT = { min: 10, max: 50, step: 5, def: 25 };
  R.QUOTE = { nudgeHours: 24, holdHours: 48 };
  R.MOVE_NOTICE_HOURS = 72;
  R.SIZES = ['Tiny', 'Small', 'Medium', 'Large', 'Half sleeve', 'Full sleeve'];
  R.WHEN = ['As soon as possible', 'Within a month', '1-3 months', 'Flexible'];
  R.STYLES = ['Not sure yet', 'Fine line', 'Botanical', 'Blackwork', 'Dotwork', 'Geometric', 'Script', 'Minimalist', 'Traditional', 'Japanese', 'Realism'];
  R.PLACEMENTS = ['Forearm', 'Upper arm', 'Shoulder', 'Hand', 'Chest', 'Back', 'Ribs', 'Thigh', 'Calf', 'Ankle', 'Neck'];
  R.TAGS = ['Latex allergy', 'Blood thinners', 'Faints', 'Sensitive skin', 'Prefers quiet'];
  R.MEDICAL = [
    'A heart condition, epilepsy or diabetes',
    'Blood thinners or other medication that affects bleeding',
    'A communicable disease',
    'Pregnant or nursing',
    'Allergies to latex, metals or soaps'
  ];
  R.CONSENT = [
    'I am 18 or over and this is my own decision.',
    'I am not under the influence of alcohol or drugs.',
    'I understand a tattoo is permanent and healing varies from person to person.',
    'I will follow the aftercare I am given.',
    'I understand the deposit holds my date and is non-refundable under the booking terms.'
  ];
  R.AFTERCARE_DAYS = 42;
  R.AFTERCARE = [
    { label: 'Fresh',    from: 1,  to: 3,  tips: ['Keep the wrap on for the time Jess gave you.', 'Wash gently with clean hands twice a day.', 'Pat dry. A thin layer of balm, nothing more.'] },
    { label: 'Settling', from: 4,  to: 7,  tips: ['Keep washing twice a day.', 'A thin layer of balm when it feels tight.', 'No pools, baths or direct sun.'] },
    { label: 'Peeling',  from: 8,  to: 14, tips: ['It will flake. Do not pick or scratch.', 'Switch to a plain, unscented moisturiser.', 'Loose clothing over it helps.'] },
    { label: 'Healing',  from: 15, to: 28, tips: ['Moisturise once a day.', 'Sunscreen whenever it is uncovered.', 'A slightly shiny look is normal and fades.'] },
    { label: 'Healed',   from: 29, to: 42, tips: ['Sunscreen keeps the lines crisp.', 'Send Jess a healed photo.', 'Book a touch-up if any line looks light.'] }
  ];

  /* ------------------------------------------------------------------ fees */
  /** Client booking fee on an amount: 3.4%, minimum A$5.00. Zero for a zero amount. */
  R.clientFee = function (cents) {
    if (!(cents > 0)) return 0;
    return Math.max(R.FEE_MIN, Math.round(cents * R.FEE_RATE));
  };
  /** Artist fee on a payment received: 2% on Free, nothing on Pro and Studio. */
  R.artistFee = function (cents, plan) {
    var p = R.PLANS[plan] || R.PLANS.free;
    return cents > 0 ? Math.round(cents * p.feeRate) : 0;
  };
  /** Everything about one card payment of `cents`. method 'cash' carries no fees (it never touches Tattoi). */
  R.payment = function (cents, plan, method) {
    var cash = method === 'cash';
    var fee = cash ? 0 : R.clientFee(cents), af = cash ? 0 : R.artistFee(cents, plan);
    return { baseCents: cents, clientFeeCents: fee, clientTotalCents: cents + fee, artistFeeCents: af, netCents: cents - af };
  };

  /* ------------------------------------------------------------------ deposits */
  /** The deposit % actually used: fixed 25 on Free; 10-50 in steps of 5 (default 25) on Pro and Studio. */
  R.depositPct = function (plan, chosen) {
    var p = R.PLANS[plan] || R.PLANS.free;
    if (p.depositFixed != null) return p.depositFixed;
    var c = chosen == null ? R.DEPOSIT.def : chosen;
    c = Math.round(c / R.DEPOSIT.step) * R.DEPOSIT.step;
    return Math.min(R.DEPOSIT.max, Math.max(R.DEPOSIT.min, c));
  };
  R.depositLocked = function (plan) { return (R.PLANS[plan] || R.PLANS.free).depositFixed != null; };
  /** Deposit for one sitting: price x deposit %. */
  R.deposit = function (priceCents, pct) { return Math.round(priceCents * pct / 100); };
  /** Full money picture of a quote: `sittings` sittings at `priceCents` each. All deposits are one bundled
      payment; each balance is paid on its day. */
  R.quoteMoney = function (o) {
    var n = Math.max(1, o.sittings || 1), pct = R.depositPct(o.plan, o.depositPct);
    var dep = R.deposit(o.priceCents, pct), bal = o.priceCents - dep;
    return {
      pct: pct, sittings: n, priceCents: o.priceCents, depositCents: dep, balanceCents: bal,
      totalCents: o.priceCents * n, depositTotalCents: dep * n,
      depositPayment: R.payment(dep * n, o.plan), balancePayment: R.payment(bal, o.plan)
    };
  };

  /* ------------------------------------------------------------------ plans */
  /** Monthly cost of each plan for a month of takings, the cheapest plan and the crossover. */
  R.planCosts = function (takingsCents) {
    var free = Math.round(takingsCents * R.PLANS.free.feeRate), pro = R.PLANS.pro.monthlyCents, studio = R.PLANS.studio.monthlyCents;
    var cheapest = free <= pro ? 'free' : 'pro';
    return { free: free, pro: pro, studio: studio, cheapest: cheapest, crossoverCents: R.CROSSOVER_CENTS, savingCents: Math.abs(free - pro) };
  };

  /* ------------------------------------------------------------------ money text */
  function group(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  /** "A$1,234.50". Always two decimals. */
  R.money = function (cents) {
    cents = Math.round(cents || 0);
    var a = Math.abs(cents), s = 'A$' + group(Math.floor(a / 100)) + '.' + ('0' + (a % 100)).slice(-2);
    return cents < 0 ? '-' + s : s;
  };
  /** For big figures and chips: "A$1,234" when whole dollars, otherwise "A$1,234.50". */
  R.moneyShort = function (cents) {
    cents = Math.round(cents || 0);
    return cents % 100 === 0 ? (cents < 0 ? '-' : '') + 'A$' + group(Math.abs(cents) / 100) : R.money(cents);
  };

  /* ------------------------------------------------------------------ dates */
  var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var DOWL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MONL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  R.DOW = DOW; R.DOWL = DOWL; R.MON = MON; R.MONL = MONL;
  var MIN = 60000, DAY = 86400000;
  R.MIN = MIN; R.HOUR = 3600000; R.DAY = DAY;
  function D(x) { return x instanceof Date ? x : new Date(x); }
  R.startOfDay = function (d) { d = D(d); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
  R.addDays = function (d, n) { d = D(d); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()); };
  /** "2026-01-14" in local time. */
  R.dayKey = function (d) { d = D(d); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); };
  R.fromKey = function (k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); };
  /** Epoch ms of `minutes` after midnight on the day of `d`. */
  R.at = function (d, minutes) { d = D(d); return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, minutes).getTime(); };
  R.minutesOf = function (d) { d = D(d); return d.getHours() * 60 + d.getMinutes(); };
  R.sameDay = function (a, b) { return R.dayKey(a) === R.dayKey(b); };
  R.dayDiff = function (a, b) { return Math.round((R.startOfDay(a) - R.startOfDay(b)) / DAY); };
  /** Monday 00:00 of the week containing d. */
  R.weekStart = function (d) { d = R.startOfDay(d); return R.addDays(d, -((d.getDay() + 6) % 7)); };
  /** "Thu 14 Jan" */
  R.fmtDate = function (d) { d = D(d); return DOW[d.getDay()] + ' ' + d.getDate() + ' ' + MON[d.getMonth()]; };
  /** "Thursday 14 January" */
  R.fmtDateLong = function (d) { d = D(d); return DOWL[d.getDay()] + ' ' + d.getDate() + ' ' + MONL[d.getMonth()]; };
  /** "Today", "Tomorrow", "Yesterday" or "Thu 14 Jan" */
  R.fmtDay = function (d, now) {
    var n = R.dayDiff(d, now);
    return n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n === -1 ? 'Yesterday' : R.fmtDate(d);
  };
  /** "10:00 am" from a Date/ms, or from minutes after midnight when given a number below 1441. */
  R.fmtTime = function (d) {
    var m = (typeof d === 'number' && d <= 1440) ? d : R.minutesOf(d);
    var h = Math.floor(m / 60) % 24, mm = m % 60;
    return ((h + 11) % 12 + 1) + ':' + ('0' + mm).slice(-2) + (h < 12 ? ' am' : ' pm');
  };
  /** "Thu 14 Jan, 10:00 am" */
  R.fmtDateTime = function (d) { return R.fmtDate(d) + ', ' + R.fmtTime(D(d)); };
  /** "Today 10:00 am" / "Thu 14 Jan, 10:00 am" */
  R.fmtDayTime = function (d, now) { var day = R.fmtDay(d, now); return day + (/^(Today|Tomorrow|Yesterday)$/.test(day) ? ' ' : ', ') + R.fmtTime(D(d)); };
  /** "10:00 am to 2:00 pm" */
  R.fmtRange = function (start, minutes) { return R.fmtTime(D(start)) + ' to ' + R.fmtTime(new Date(+D(start) + minutes * MIN)); };
  /** "40 m", "4 h", "2 h 10 m" */
  R.fmtDuration = function (minutes) {
    minutes = Math.max(0, Math.round(minutes));
    if (minutes < 60) return minutes + ' m';
    var h = Math.floor(minutes / 60), m = minutes % 60;
    return m ? h + ' h ' + m + ' m' : h + ' h';
  };
  /** "just now", "12 m ago", "2 h ago", "yesterday", "3 days ago", then the date. */
  R.fmtAgo = function (then, now) {
    var ms = +D(now) - +D(then), m = Math.floor(ms / MIN);
    if (m < 1) return 'just now';
    if (m < 60) return m + ' m ago';
    if (m < 24 * 60) return Math.floor(m / 60) + ' h ago';
    var d = R.dayDiff(now, then);
    if (d <= 1) return 'yesterday';
    if (d < 14) return d + ' days ago';
    return R.fmtDate(then);
  };
  /** "in 40 m", "in 2 h 10 m", "tomorrow", "in 12 days". */
  R.fmtIn = function (then, now) {
    var m = Math.ceil((+D(then) - +D(now)) / MIN);
    if (m <= 0) return 'now';
    if (m < 24 * 60 && R.sameDay(then, now)) return 'in ' + R.fmtDuration(m);
    var d = R.dayDiff(then, now);
    return d === 1 ? 'tomorrow' : 'in ' + d + ' days';
  };
  R.plural = function (n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); };

  /* ------------------------------------------------------------------ working hours and free time
     hours: array of 7 (index 0 = Sunday): { on, type: 'tattoo'|'design'|'off', start, end, breakStart, breakEnd }
     busy:  array of { id, start (ms), minutes }  (sittings that hold time, and open offers)
     ctx:   { hours, busy, now (ms), override (dayKey treated as a working day even if the weekday is off),
              excludeId (ignore this busy item, used when moving a sitting) } */
  /** The working hours of a date, or null when closed. Design days are not bookable. */
  R.hoursFor = function (date, hours, override) {
    var d = D(date), h = hours[d.getDay()];
    if (h && h.on && h.type === 'tattoo') return h;
    if (override && override === R.dayKey(d)) {
      for (var i = 2; i < 9; i++) { var t = hours[i % 7]; if (t && t.on && t.type === 'tattoo') return t; }
    }
    return null;
  };
  function busyOn(date, ctx) {
    var a = +R.startOfDay(date), b = a + DAY, out = [];
    (ctx.busy || []).forEach(function (s) {
      if (ctx.excludeId && s.id === ctx.excludeId) return;
      var e = s.start + s.minutes * MIN;
      if (s.start < b && e > a) out.push({ s: Math.max(0, Math.round((s.start - a) / MIN)), e: Math.min(1440, Math.round((e - a) / MIN)) });
    });
    return out.sort(function (x, y) { return x.s - y.s; });
  }
  function hasBreak(h) { return h.breakStart != null && h.breakEnd > h.breakStart; }
  /** True when a sitting of `minutes` can start at `startMin` on `date`.
      Inside working hours, clear of other sittings, never in the past. The break: a sitting that fits before
      the break must sit wholly on one side of it; a longer one may run through it (the break is taken inside
      the sitting) but may not start or end inside it. */
  R.slotFits = function (date, startMin, minutes, ctx) {
    var h = R.hoursFor(date, ctx.hours, ctx.override);
    if (!h) return false;
    var end = startMin + minutes;
    if (startMin < h.start || end > h.end) return false;
    if (ctx.now != null && R.at(date, startMin) < ctx.now) return false;
    if (hasBreak(h)) {
      var overlaps = startMin < h.breakEnd && end > h.breakStart;
      if (overlaps) {
        if (minutes <= h.breakStart - h.start) return false;
        if ((startMin > h.breakStart && startMin < h.breakEnd) || (end > h.breakStart && end < h.breakEnd)) return false;
      }
    }
    var b = busyOn(date, ctx);
    for (var i = 0; i < b.length; i++) if (startMin < b[i].e && end > b[i].s) return false;
    return true;
  };
  /** Free stretches of a day, split by sittings and by the break, cut at "now" on today.
      Returns [{ startMin, endMin, minutes, start (ms) }]. Empty on a closed day. */
  R.freeBlocks = function (date, ctx) {
    var h = R.hoursFor(date, ctx.hours, ctx.override);
    if (!h) return [];
    var cuts = busyOn(date, ctx);
    if (hasBreak(h)) cuts.push({ s: h.breakStart, e: h.breakEnd });
    cuts.sort(function (x, y) { return x.s - y.s; });
    var from = h.start;
    if (ctx.now != null && R.sameDay(date, ctx.now)) from = Math.max(from, Math.ceil(R.minutesOf(ctx.now) / 30) * 30);
    else if (ctx.now != null && +R.startOfDay(date) < +R.startOfDay(ctx.now)) return [];
    var out = [], cur = from;
    function push(a, b) { if (b - a >= 30) out.push({ startMin: a, endMin: b, minutes: b - a, start: R.at(date, a) }); }
    cuts.forEach(function (c) { if (c.s > cur) push(cur, Math.min(c.s, h.end)); cur = Math.max(cur, c.e); });
    if (cur < h.end) push(cur, h.end);
    return out;
  };
  /** Total free minutes of a day (sum of freeBlocks). */
  R.freeMinutes = function (date, ctx) { return R.freeBlocks(date, ctx).reduce(function (n, b) { return n + b.minutes; }, 0); };
  /** Working minutes of a day (hours minus break), 0 when closed. */
  R.workMinutes = function (date, hours, override) {
    var h = R.hoursFor(date, hours, override);
    return h ? (h.end - h.start) - (hasBreak(h) ? h.breakEnd - h.breakStart : 0) : 0;
  };
  /** Start times (minutes after midnight) on one day where a sitting of `minutes` fits, in `step` steps. */
  R.daySlots = function (date, minutes, ctx, step) {
    var h = R.hoursFor(date, ctx.hours, ctx.override), out = [];
    if (!h) return out;
    step = step || 30;
    var seen = {};
    function tryAt(m) { if (!seen[m] && R.slotFits(date, m, minutes, ctx)) { seen[m] = 1; out.push(m); } }
    for (var m = h.start; m + minutes <= h.end; m += step) tryAt(m);
    if (hasBreak(h)) tryAt(h.breakEnd);
    return out.sort(function (a, b) { return a - b; });
  };
  /** The free-slot finder. Looks forward from ctx.now (never in the past; `leadMinutes` of notice, default 60).
      o: { minutes, days (how far to look, default 70), step (default 30), perDay (default 1), limit (default 3),
           from (ms, optional later starting point) }
      Returns [{ start (ms), minutes, dayKey }] in time order. */
  R.freeSlots = function (o, ctx) {
    var now = ctx.now != null ? ctx.now : Date.now();
    var lead = o.leadMinutes == null ? 60 : o.leadMinutes;
    var earliest = Math.max(now + lead * MIN, o.from || 0);
    var c = { hours: ctx.hours, busy: ctx.busy, override: ctx.override, excludeId: ctx.excludeId, now: earliest };
    var out = [], limit = o.limit || 3, perDay = o.perDay || 1, days = o.days || 70;
    var day = R.startOfDay(earliest);
    for (var i = 0; i < days && out.length < limit; i++, day = R.addDays(day, 1)) {
      var slots = R.daySlots(day, o.minutes, c, o.step || 30), n = 0, last = -9999;
      for (var j = 0; j < slots.length && n < perDay && out.length < limit; j++) {
        if (perDay > 1 && o.spread !== false && slots[j] - last < Math.min(o.minutes, 120) && n > 0) continue;
        out.push({ start: R.at(day, slots[j]), minutes: o.minutes, dayKey: R.dayKey(day) }); n++; last = slots[j];
      }
    }
    return out;
  };

  /* ------------------------------------------------------------------ rhythm for multi-sitting plans */
  R.RHYTHMS = { weekly: 7, fortnightly: 14, monthly: 28 };
  R.RHYTHM_LABEL = { weekly: 'Weekly', fortnightly: 'Every two weeks', monthly: 'Every four weeks' };
  /** Start times for `count` sittings from `first`, same weekday and start time, `kind` apart. */
  R.rhythmStarts = function (first, count, kind) {
    var gap = R.RHYTHMS[kind] || 7, out = [];
    for (var i = 0; i < count; i++) out.push(+R.addDays(first, gap * i));
    return out;
  };
  /** Indexes of `starts` that do not fit (closed, taken or past). Later sittings of the same plan count as taken. */
  R.checkStarts = function (starts, minutes, ctx) {
    var bad = [];
    starts.forEach(function (s, i) {
      var others = starts.filter(function (x, j) { return j !== i; }).map(function (x) { return { id: '_plan', start: x, minutes: minutes }; });
      var c = { hours: ctx.hours, override: ctx.override, now: ctx.now, excludeId: ctx.excludeId, busy: (ctx.busy || []).concat(others) };
      if (!R.slotFits(s, R.minutesOf(s), minutes, c)) bad.push(i);
    });
    return bad;
  };
  /** Automatic rhythm: weekly if every date is free, else fortnightly, else monthly. If none is fully free,
      weekly with each clashing date pushed to the next free slot (reported in `adjusted`).
      Returns { rhythm, starts, adjusted: [indexes] }. Count is held to 1-52. */
  R.autoRhythm = function (first, count, minutes, ctx) {
    count = Math.min(52, Math.max(1, count));
    var kinds = ['weekly', 'fortnightly', 'monthly'];
    for (var k = 0; k < kinds.length; k++) {
      var st = R.rhythmStarts(first, count, kinds[k]);
      if (!R.checkStarts(st, minutes, ctx).length) return { rhythm: kinds[k], starts: st, adjusted: [] };
      if (count === 1) break;
    }
    var starts = R.rhythmStarts(first, count, 'weekly'), adjusted = [], taken = [];
    for (var i = 0; i < count; i++) {
      var c = { hours: ctx.hours, override: ctx.override, now: ctx.now, excludeId: ctx.excludeId, busy: (ctx.busy || []).concat(taken) };
      var prev = i ? starts[i - 1] : 0;
      if (starts[i] <= prev || !R.slotFits(starts[i], R.minutesOf(starts[i]), minutes, c)) {
        var f = R.freeSlots({ minutes: minutes, limit: 1, from: Math.max(starts[i], prev + DAY), leadMinutes: 0, days: 120 }, c);
        if (f.length) { starts[i] = f[0].start; adjusted.push(i); }
      }
      taken.push({ id: '_plan' + i, start: starts[i], minutes: minutes });
    }
    return { rhythm: 'weekly', starts: starts, adjusted: adjusted };
  };

  /** Plain words for a manually chosen time outside working hours, or null when it is inside them.
      e.g. "Ends 2 h after you close at 6:00 pm". */
  R.outOfHours = function (start, minutes, hours, override) {
    var h = R.hoursFor(start, hours, override), d = D(start);
    if (!h) {
      var x = hours[d.getDay()];
      return x && x.on && x.type === 'design' ? DOWL[d.getDay()] + ' is a design day for you' : 'You are closed on ' + DOWL[d.getDay()] + 's';
    }
    var s = R.minutesOf(d), e = s + minutes;
    if (s < h.start) return 'Starts ' + R.fmtDuration(h.start - s) + ' before you open at ' + R.fmtTime(h.start);
    if (e > h.end) return 'Ends ' + R.fmtDuration(e - h.end) + ' after you close at ' + R.fmtTime(h.end);
    return null;
  };

  /* ------------------------------------------------------------------ fill this day */
  /** Hourly rate (cents) of the first priced service. */
  R.hourlyRate = function (services) {
    for (var i = 0; i < services.length; i++) if (services[i].priceCents > 0 && services[i].minutes > 0) return services[i].priceCents / (services[i].minutes / 60);
    return 0;
  };
  /** What free time is worth: free minutes x hourly rate of the first priced service, rounded to A$50. */
  R.fillWorth = function (freeMinutes, services) {
    return Math.round((freeMinutes / 60) * R.hourlyRate(services) / 5000) * 5000;
  };
  /** { freeMinutes, worthCents, show } for a day. Shown for working days with 120+ free minutes. */
  R.fillDay = function (date, ctx, services) {
    var free = R.freeMinutes(date, ctx);
    return { freeMinutes: free, worthCents: R.fillWorth(free, services), show: !!R.hoursFor(date, ctx.hours, ctx.override) && free >= 120 };
  };

  /* ------------------------------------------------------------------ people */
  /** Age in whole years. dob: { d, m, y } or 'YYYY-MM-DD'. Null when the date is not real. */
  R.age = function (dob, now) {
    if (typeof dob === 'string') { var p = dob.split('-'); dob = { y: +p[0], m: +p[1], d: +p[2] }; }
    if (!dob || !dob.y || !dob.m || !dob.d) return null;
    var t = new Date(dob.y, dob.m - 1, dob.d);
    if (t.getFullYear() !== +dob.y || t.getMonth() !== dob.m - 1 || t.getDate() !== +dob.d || dob.y < 1900) return null;
    var n = D(now), a = n.getFullYear() - dob.y;
    if (n.getMonth() + 1 < dob.m || (n.getMonth() + 1 === +dob.m && n.getDate() < dob.d)) a--;
    return a < 0 ? null : a;
  };
  R.isAdult = function (dob, now) { var a = R.age(dob, now); return a != null && a >= 18; };
  R.validEmail = function (e) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(e || '').trim()); };
  /** Request rules: idea 10+ characters, 18 or over, terms accepted, up to 10 photos, a name and an email.
      Returns { ok, errors: { field: message }, hint } where hint is the first thing still missing. */
  R.validateRequest = function (r, now) {
    var e = {}, idea = String(r.idea || '').trim();
    if (idea.length < 10) e.idea = idea.length ? 'Add ' + R.plural(10 - idea.length, 'more character') + ' to your idea' : 'Describe your idea in a sentence';
    if ((r.photos || []).length > 10) e.photos = 'Up to 10 photos';
    if (!String(r.name || '').trim()) e.name = 'Add your name';
    if (!R.validEmail(r.email)) e.email = 'Add an email so we can send your link';
    var age = R.age(r.dob, now);
    if (age == null) e.dob = 'Add your date of birth';
    else if (age < 18) e.dob = 'You need to be 18 or over to book a tattoo';
    if (!r.terms) e.terms = 'Tick the terms to send';
    var order = ['idea', 'photos', 'name', 'email', 'dob', 'terms'], hint = null;
    for (var i = 0; i < order.length; i++) if (e[order[i]]) { hint = e[order[i]]; break; }
    return { ok: !hint, errors: e, hint: hint };
  };
  /** The service that best matches a requested size. */
  R.serviceForSize = function (size, services) {
    function by(test) { for (var i = 0; i < services.length; i++) if (test(services[i])) return services[i]; return null; }
    var s = null;
    if (size === 'Full sleeve') s = by(function (x) { return /full sleeve/i.test(x.name); });
    else if (size === 'Half sleeve') s = by(function (x) { return /half sleeve/i.test(x.name); });
    else if (size === 'Large') s = by(function (x) { return x.sittings === 1 && x.minutes >= 240; });
    else if (size === 'Tiny' || size === 'Small' || size === 'Medium') s = by(function (x) { return x.sittings === 1 && x.minutes >= 120 && x.minutes < 240; });
    return s || services[0];
  };

  /* ------------------------------------------------------------------ aftercare */
  /** Where a client is in the 42 days after a sitting. Day 1 is the day of the sitting.
      Returns { day, totalDays, progress (0-1), done, index, phase: { label, from, to, tips } }. */
  R.aftercare = function (completedAt, now) {
    var day = Math.max(1, R.dayDiff(now, completedAt) + 1), done = day > R.AFTERCARE_DAYS, idx = R.AFTERCARE.length - 1;
    for (var i = 0; i < R.AFTERCARE.length; i++) if (day >= R.AFTERCARE[i].from && day <= R.AFTERCARE[i].to) { idx = i; break; }
    return { day: Math.min(day, R.AFTERCARE_DAYS), totalDays: R.AFTERCARE_DAYS, progress: Math.min(1, day / R.AFTERCARE_DAYS), done: done, index: idx, phase: R.AFTERCARE[idx] };
  };

  /* ------------------------------------------------------------------ moving, payouts, supplies */
  /** A client may ask to move only with 72 h or more of notice. */
  R.canAskToMove = function (start, now, noticeHours) {
    return start - now >= (noticeHours == null ? R.MOVE_NOTICE_HOURS : noticeHours) * R.HOUR;
  };
  /** When a card payment lands in the artist's bank: the first Thursday at least 2 days after it, 9:00 am. */
  R.payoutDate = function (paidAt) {
    var d = R.addDays(R.startOfDay(paidAt), 2);
    while (d.getDay() !== 4) d = R.addDays(d, 1);
    return R.at(d, 540);
  };
  R.SHIPPING = { cents: 1500, freeOverCents: 25000 };
  /** Supply order totals: products, shipping (A$15, free over A$250), platform fee 3.4% (min A$5) on top. */
  R.supplyTotals = function (lines) {
    var sub = lines.reduce(function (n, l) { return n + l.priceCents * l.qty; }, 0);
    var ship = sub === 0 || sub >= R.SHIPPING.freeOverCents ? 0 : R.SHIPPING.cents;
    var fee = sub ? R.clientFee(sub + ship) : 0;
    return { subtotalCents: sub, shippingCents: ship, feeCents: fee, totalCents: sub + ship + fee,
      toFreeShippingCents: Math.max(0, R.SHIPPING.freeOverCents - sub), freeShippingProgress: Math.min(1, sub / R.SHIPPING.freeOverCents) };
  };
  /** Reorder-due estimate. The usual order covers `coverHours` of chair time. Walks the sittings since the last
      order (done and booked) until that is used up. o: { lastOrderAt, coverHours, sittings: [{start, minutes}], now }
      Returns { dueAt (ms), days (from now, never below 0), usedHours, bookedHours14 }. */
  R.reorderDue = function (o) {
    var list = o.sittings.filter(function (s) { return s.start >= o.lastOrderAt; }).sort(function (a, b) { return a.start - b.start; });
    var used = 0, total = 0, dueAt = null, b14 = 0;
    list.forEach(function (s) {
      var h = s.minutes / 60;
      if (s.start < o.now) used += h;
      if (s.start >= o.now && s.start < o.now + 14 * DAY) b14 += h;
      total += h;
      if (dueAt == null && total >= o.coverHours) dueAt = s.start;
    });
    if (dueAt == null) {
      var perDay = total > 0 ? total / Math.max(1, (list[list.length - 1].start - o.lastOrderAt) / DAY) : 3;
      dueAt = (list.length ? list[list.length - 1].start : o.now) + ((o.coverHours - total) / perDay) * DAY;
    }
    return { dueAt: dueAt, days: Math.max(0, R.dayDiff(dueAt, o.now)), usedHours: used, bookedHours14: b14 };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = R;
  root.TF = root.TF || {};
  root.TF.rules = R;
})(typeof window !== 'undefined' ? window : globalThis);
