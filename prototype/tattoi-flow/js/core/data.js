/* Tattoi Flow: the sample world, generated relative to today so the demo never goes stale.
   TF.data.build(today) returns a complete, internally consistent state (see CONTRACT.md for the shape).
   No DOM. Also runs under node for the tests. */
(function (root) {
  'use strict';
  var TF = root.TF = root.TF || {};
  var R = TF.rules || (typeof require !== 'undefined' ? require('./rules.js') : null);
  var MIN = 60000, HOUR = 3600000, DAY = 86400000;

  /* ---------------------------------------------------------------- the 30 photos, each looked at.
     kind: 'tattoo' (healed or fresh work on skin), 'process' (being tattooed), 'flash' (drawn sheets).
     use: where it works best. pos: object-position that keeps the tattoo in a cropped box. */
  var PHOTOS = {
    'callum-1': { w: 793, h: 1000, kind: 'tattoo', shows: 'Black and grey tree of life with runes on a shoulder, studio behind', use: ['portfolio', 'postcard', 'sitting'], pos: '50% 40%' },
    'callum-2': { w: 666, h: 1000, kind: 'tattoo', shows: 'Forearm sleeve reaching out of teal water', use: ['sitting', 'postcard'], pos: '50% 62%' },
    'callum-3': { w: 666, h: 1000, kind: 'tattoo', shows: 'Grey floral sleeve on a man in an orange shirt', use: ['placement', 'postcard'], pos: '30% 45%' },
    'hana-1':   { w: 750, h: 1000, kind: 'tattoo', shows: 'Geometric line-work artichoke on a forearm over timber decking', use: ['sitting', 'portfolio', 'hero'], pos: '50% 62%' },
    'hana-2':   { w: 750, h: 1000, kind: 'tattoo', shows: 'Bold eye with barbed wire on the back of a hand', use: ['reference', 'sitting'], pos: '60% 50%' },
    'hana-3':   { w: 750, h: 1000, kind: 'tattoo', shows: 'Fine-line arrow down a forearm over timber decking', use: ['portfolio', 'sitting'], pos: '50% 70%' },
    'hana-4':   { w: 750, h: 1000, kind: 'process', shows: 'Gloved hands tattooing a dotwork mandala', use: ['process', 'sitting'], pos: '40% 35%' },
    'ines-1':   { w: 714, h: 1000, kind: 'tattoo', shows: 'Full blackwork back and arms in a mirror', use: ['postcard', 'sitting'], pos: '50% 55%' },
    'ines-2':   { w: 1000, h: 800, kind: 'tattoo', shows: 'Black and white blackwork back, jumper pulled overhead', use: ['portfolio', 'sitting'], pos: '55% 60%' },
    'ines-3':   { w: 1000, h: 666, kind: 'tattoo', shows: 'Full sleeve on an outstretched arm against a pale wall', use: ['sitting', 'placement'], pos: '40% 50%' },
    'kenji-1':  { w: 1000, h: 657, kind: 'tattoo', shows: 'Full back piece and sleeves, arms spread, dark background', use: ['sitting'], pos: '45% 45%' },
    'kenji-2':  { w: 1000, h: 666, kind: 'tattoo', shows: 'Red and black Japanese sleeve, close up', use: ['reference', 'sitting'], pos: '30% 50%' },
    'kenji-3':  { w: 1000, h: 666, kind: 'tattoo', shows: 'Traditional banner and flames on an upper arm in warm light', use: ['sitting', 'postcard'], pos: '65% 50%' },
    'kenji-4':  { w: 1000, h: 649, kind: 'tattoo', shows: 'Traditional sleeve, arms crossed, dark background', use: ['sitting'], pos: '65% 50%' },
    'rory-1':   { w: 666, h: 1000, kind: 'tattoo', shows: 'Black and white fine-line peony on a forearm', use: ['hero', 'portfolio', 'postcard'], pos: '55% 40%' },
    'rory-2':   { w: 800, h: 1000, kind: 'tattoo', shows: 'Dotwork mandala on the back of a neck, hands on head', use: ['sitting', 'reference'], pos: '45% 70%' },
    'rory-3':   { w: 730, h: 1000, kind: 'tattoo', shows: 'Fine-line flowers on a thigh, yellow dress', use: ['portfolio', 'sitting'], pos: '60% 78%' },
    'rory-4':   { w: 666, h: 1000, kind: 'tattoo', shows: 'Dark botanical blackwork sleeve', use: ['portfolio', 'sitting'], pos: '50% 45%' },
    'rory-5':   { w: 666, h: 1000, kind: 'tattoo', shows: 'Tiny fine-line pair of figures on an upper arm', use: ['reference', 'sitting'], pos: '50% 55%' },
    'rory-6':   { w: 750, h: 1000, kind: 'tattoo', shows: 'Small script and a wreath on a raised arm, pale wall', use: ['placement', 'reference'], pos: '40% 55%' },
    'rory-7':   { w: 1000, h: 999, kind: 'tattoo', shows: 'Fine script on the inside of an upper arm', use: ['portfolio', 'reference', 'sitting'], pos: '50% 50%' },
    'sofia-1':  { w: 666, h: 1000, kind: 'tattoo', shows: 'Tiger sleeve beside a tie-dye shirt and a teal wall', use: ['sitting'], pos: '62% 55%' },
    'sofia-2':  { w: 667, h: 1000, kind: 'tattoo', shows: 'Forearm piece, hand holding a rose in a garden', use: ['sitting', 'placement'], pos: '45% 70%' },
    'sofia-3':  { w: 1000, h: 687, kind: 'tattoo', shows: 'Biomechanical forearm among pink flowers', use: ['sitting'], pos: '70% 50%' },
    'sofia-4':  { w: 1000, h: 562, kind: 'tattoo', shows: 'Colour rose on an ankle', use: ['placement', 'reference'], pos: '45% 45%' },
    'sofia-5':  { w: 666, h: 1000, kind: 'tattoo', shows: 'Tiny fine-line figures on an arm, red nails, blue sky', use: ['postcard', 'reference'], pos: '45% 45%' },
    'theo-1':   { w: 1000, h: 1000, kind: 'tattoo', shows: 'Traditional colour pieces on arms and legs', use: ['reference'], pos: '50% 50%' },
    'theo-2':   { w: 666, h: 1000, kind: 'tattoo', shows: 'Traditional colour arm folded across a torso', use: ['reference', 'postcard'], pos: '45% 30%' },
    'theo-3':   { w: 800, h: 1000, kind: 'tattoo', shows: 'Botanical branch across the back of a hand, dark and moody', use: ['postcard', 'sitting', 'portfolio'], pos: '50% 60%' },
    'theo-4':   { w: 1000, h: 666, kind: 'flash', shows: 'Flash sheets laid out on a table', use: ['flash', 'service'], pos: '50% 60%' }
  };
  Object.keys(PHOTOS).forEach(function (k) { PHOTOS[k].id = k; PHOTOS[k].src = 'img/' + k + '.jpg'; });

  var D = {
    PHOTOS: PHOTOS,
    HERO: 'rory-1',
    PROCESS: 'hana-4',
    FLASH: 'theo-4',
    PORTFOLIO: ['rory-1', 'hana-1', 'rory-4', 'rory-3', 'hana-3', 'callum-1', 'theo-3', 'rory-7', 'ines-2'],
    /* the request sheet's built-in sample picker */
    SAMPLE_PICKER: ['sofia-5', 'rory-6', 'rory-7', 'theo-3', 'hana-2', 'theo-2', 'sofia-4', 'theo-4', 'rory-5', 'kenji-2', 'callum-3', 'theo-1'],
    photo: function (id) { return PHOTOS[id] || null; },
    src: function (id) { return PHOTOS[id] ? PHOTOS[id].src : ''; }
  };

  function hours() {
    var out = [];
    for (var i = 0; i < 7; i++) {
      var on = i >= 2;
      out.push({ on: on, type: on ? 'tattoo' : 'off', start: 600, end: 1080, breakStart: 780, breakEnd: 810 });
    }
    return out;
  }
  function services() {
    return [
      { id: 'flash', name: 'Flash piece', sittings: 1, minutes: 120, priceCents: 40000, bookNow: true, photo: 'theo-4', desc: 'A design from my flash sheets, palm-sized, done in one go.' },
      { id: 'day', name: 'Day session', sittings: 1, minutes: 240, priceCents: 80000, bookNow: false, photo: 'hana-1', desc: 'One custom piece, drawn for you, up to a hand span.' },
      { id: 'half', name: 'Half sleeve', sittings: 4, minutes: 240, priceCents: 80000, bookNow: false, photo: 'rory-4', desc: 'Shoulder to elbow or elbow to wrist, over four sittings.' },
      { id: 'full', name: 'Full sleeve', sittings: 8, minutes: 300, priceCents: 100000, bookNow: false, photo: 'ines-3', desc: 'A whole arm, planned together, over eight sittings.' },
      { id: 'touch', name: 'Touch-up', sittings: 1, minutes: 60, priceCents: 15000, bookNow: false, photo: 'rory-7', desc: 'A tidy-up of healed work.' }
    ];
  }

  /** One ledger row. Fees follow rules.js exactly. */
  D.paymentRecord = function (o) {
    var p = R.payment(o.baseCents, o.tier || 'free', o.method);
    return {
      id: o.id, at: o.at, clientId: o.clientId, planId: o.planId || null, sittingIds: o.sittingIds || [],
      type: o.type, method: o.method || 'wallet', tier: o.tier || 'free',
      baseCents: p.baseCents, clientFeeCents: p.clientFeeCents, clientTotalCents: p.clientTotalCents,
      artistFeeCents: p.artistFeeCents, netCents: p.netCents,
      payoutAt: o.method === 'cash' ? null : R.payoutDate(o.at), refundedAt: null, label: o.label || ''
    };
  };
  /** Derived payment status of a sitting. */
  D.payStatus = function (s) {
    if (s.paidCents >= s.priceCents) return 'fully_paid';
    return s.depositCents > 0 && s.paidCents >= s.depositCents ? 'deposit_paid' : (s.paidCents > 0 ? 'deposit_paid' : 'pending_deposit');
  };

  D.build = function (today) {
    today = R.startOfDay(today || new Date());
    var hrs = hours(), svcs = services();
    var svc = {}; svcs.forEach(function (s) { svc[s.id] = s; });
    var override = (today.getDay() === 0 || today.getDay() === 1) ? R.dayKey(today) : null;
    var NOW = R.at(today, 520);                                // the sample world is written as of 8:40 am today

    /* working days, counted from today: wd(0) is today, wd(1) the next working day, wd(-1) the last one */
    var fwd = [today], back = [], d = today;
    while (fwd.length < 60) { d = R.addDays(d, 1); if (d.getDay() >= 2) fwd.push(d); }
    d = today;
    while (back.length < 80) { d = R.addDays(d, -1); if (d.getDay() >= 2) back.push(d); }
    function wd(n) { return n >= 0 ? fwd[n] : back[-n - 1]; }

    var clients = [], plans = [], sittings = [], payments = [], requests = [], threads = [], seq = 0;
    function id(p) { return p + (++seq); }
    function client(cid, name, hue, photos, extra) {
      var c = { id: cid, name: name, first: name.split(' ')[0], email: name.toLowerCase().replace(/[^a-z ]/g, '').replace(' ', '.') + '@example.com',
        phone: '', hue: hue, photos: photos || [], tags: [], notes: [], dob: null, createdAt: NOW - 200 * DAY, visitor: false };
      if (extra) for (var k in extra) c[k] = extra[k];
      clients.push(c); threads.push({ id: 't-' + cid, clientId: cid, messages: [], unreadArtist: 0, unreadClient: 0, blocked: false, reportedAt: null, reportReason: null });
      return c;
    }
    function thread(cid) { for (var i = 0; i < threads.length; i++) if (threads[i].clientId === cid) return threads[i]; }
    function msg(cid, at, from, kind, text, extra) {
      var m = { id: id('m'), at: at, from: from, kind: kind, text: text || '' };
      if (extra) for (var k in extra) m[k] = extra[k];
      thread(cid).messages.push(m); return m;
    }

    client('hana', 'Hana Sato', 172, ['hana-1', 'hana-3', 'hana-4'], { phone: '0412 555 014', dob: '1994-06-02', tags: ['Latex allergy'],
      notes: [{ id: 'n1', text: 'Nitrile gloves only. Likes a short break at the two hour mark.', at: NOW - 7 * DAY }] });
    client('kenji', 'Kenji Mori', 18, ['kenji-3', 'kenji-2', 'kenji-1'], { dob: '1989-11-20' });
    client('theo', 'Theo Marsh', 262, ['theo-3', 'theo-2', 'theo-1'], { dob: '1997-02-11' });
    client('rory', 'Rory Bennett', 330, ['rory-1', 'rory-6'], { dob: '1999-08-30' });
    client('sofia', 'Sofia Russo', 205, ['sofia-5', 'sofia-4'], { dob: '2001-04-17' });
    client('callum', 'Callum Reid', 28, ['callum-1', 'callum-3', 'callum-2'], { dob: '1991-01-05' });
    client('ines', 'Ines Duarte', 290, ['ines-1', 'ines-2'], { dob: '1993-09-09' });
    client('mia', 'Mia Chen', 150, ['ines-3', 'rory-2'], { tags: ['Prefers quiet'] });
    client('jack', 'Jack Thompson', 215, ['callum-2', 'sofia-1']);
    client('priya', 'Priya Nair', 345, ['rory-4', 'rory-2'], { tags: ['Sensitive skin'] });
    client('liam', "Liam O'Connor", 120, ['kenji-1', 'sofia-2']);
    client('zoe', 'Zoe Williams', 48, ['rory-3', 'sofia-4']);
    client('noah', 'Noah Tran', 190, ['theo-3', 'hana-2']);
    client('ava', 'Ava Rossi', 310, ['rory-7', 'rory-6']);
    client('ben', 'Ben Hughes', 240, ['hana-3', 'kenji-4'], { tags: ['Faints'] });
    client('olivia', 'Olivia Park', 5, ['rory-5']);
    client('ethan', 'Ethan Cole', 95, ['sofia-3', 'sofia-2']);
    client('grace', 'Grace Kim', 75, ['kenji-4']);
    client('lucy', 'Lucy Ford', 135, ['hana-2']);
    client('sam', 'Sam Okafor', 225, ['sofia-2']);

    var planCount = {};
    /** Book a plan: n = [working-day offsets], startMin, opts { status, depositDaysBefore, total, cancelFrom } */
    function book(cid, sid, offsets, startMin, o) {
      o = o || {};
      var s = svc[sid], c = clients.filter(function (x) { return x.id === cid; })[0];
      var k = planCount[cid] = (planCount[cid] || 0) + 1;
      var photo = o.photo || c.photos[(k - 1) % c.photos.length];
      var total = o.total || offsets.length, price = o.priceCents || s.priceCents, dep = R.deposit(price, 25);
      var pending = o.status === 'pending';
      var first = R.at(wd(offsets[0]), startMin);
      var sentAt = o.sentAt || Math.min(first - (o.leadDays || 12) * DAY, NOW - 2 * DAY) + ((seq * 37) % 300) * MIN;
      var plan = { id: id('p'), clientId: cid, requestId: o.requestId || null, serviceId: sid, serviceName: s.name, status: pending ? 'pending' : 'accepted',
        sittings: [], total: total, priceCents: price, minutes: s.minutes, depositPct: 25, depositCents: dep * offsets.length, createdAt: sentAt, sentAt: sentAt,
        nudgedAt: null, lapsesAt: sentAt + R.QUOTE.holdHours * HOUR, acceptedAt: null, depositPaymentId: null, photo: photo, source: o.source || 'quote', discountPct: 0, note: o.note || '' };
      offsets.forEach(function (n, i) {
        var start = R.at(wd(n), startMin), past = start + s.minutes * MIN <= NOW && !pending;
        var st = { id: id('s'), planId: plan.id, clientId: cid, index: (o.firstIndex || 1) + i, total: total, serviceId: sid, serviceName: s.name,
          start: start, minutes: s.minutes, priceCents: price, depositCents: dep, paidCents: pending ? 0 : dep, status: pending ? 'pending' : (past ? 'completed' : 'confirmed'),
          paymentStatus: 'pending_deposit', photo: photo, arrivedAt: past ? start - 4 * MIN : null, finishedAt: past ? start + s.minutes * MIN : null,
          forms: { signedAt: pending ? null : Math.min(sentAt + 30 * HOUR, start - 2 * HOUR), answers: pending ? null : [false, false, false, false, false], flags: [], photoOk: true, nudgedAt: null },
          request: null, cash: false, cancel: null, movedFrom: null };
        if (o.cancelFrom && i + 1 >= o.cancelFrom) { st.status = 'cancelled'; st.arrivedAt = st.finishedAt = null; st.cancel = { at: start - 9 * DAY, mode: 'keep', refundCents: 0, reason: o.cancelReason || 'Client could not make it' }; }
        sittings.push(st); plan.sittings.push(st.id);
      });
      plans.push(plan);
      if (!pending) {
        var paidAt = Math.min(sentAt + (3 + (seq % 20)) * HOUR, NOW - (o.depositAgoMin || 600) * MIN);
        if (o.depositAt) paidAt = o.depositAt;
        if (plan.sentAt > paidAt - 2 * HOUR) { plan.sentAt = plan.createdAt = paidAt - 2 * HOUR; plan.lapsesAt = plan.sentAt + R.QUOTE.holdHours * HOUR; sentAt = plan.sentAt; }
        plan.sittings.forEach(function (sidd) {
          var st = sittings.filter(function (x) { return x.id === sidd; })[0];
          st.forms.signedAt = Math.min(paidAt + 25 * MIN, st.start - HOUR);
          if (st.index > 1 && st.start - NOW > 3 * DAY) st.forms = { signedAt: null, answers: null, flags: [], photoOk: true, nudgedAt: null };
        });
        var pay = D.paymentRecord({ id: id('pay'), at: paidAt, clientId: cid, planId: plan.id, sittingIds: plan.sittings.slice(), type: 'deposit', baseCents: plan.depositCents, method: seq % 3 ? 'wallet' : 'card', label: s.name + ' deposit' });
        payments.push(pay); plan.depositPaymentId = pay.id; plan.acceptedAt = paidAt;
        plan.sittings.forEach(function (sidd) {
          var st = sittings.filter(function (x) { return x.id === sidd; })[0];
          if (st.status === 'completed' && !o.unpaid) {
            var bal = st.priceCents - st.depositCents, at = st.finishedAt + (2 + (seq % 9)) * MIN;
            payments.push(D.paymentRecord({ id: id('pay'), at: at, clientId: cid, planId: plan.id, sittingIds: [st.id], type: 'balance', baseCents: bal, method: 'wallet', label: s.name + ' balance' }));
            st.paidCents = st.priceCents; st.request = { amountCents: bal, sentAt: st.finishedAt, seenAt: st.finishedAt + MIN, paidAt: at };
          }
          st.paymentStatus = D.payStatus(st);
        });
        if (!o.quiet) {
          msg(cid, sentAt, 'artist', 'proposal', '', { planId: plan.id });
          msg(cid, paidAt, 'system', 'pill', 'Deposit paid, ' + R.money(pay.baseCents));
        }
      }
      return plan;
    }

    /* ------------------------------------------------ past eight weeks: done and paid */
    book('grace', 'day', [-70], 600); book('olivia', 'flash', [-63], 810);
    book('jack', 'flash', [-40], 600); book('ethan', 'half', [-39, -34, -29, -24], 600, { cancelFrom: 3, cancelReason: 'Moved away for work' });
    book('zoe', 'day', [-38], 600); book('noah', 'flash', [-37], 900);
    book('jack', 'flash', [-33], 600); book('liam', 'day', [-32], 600); book('ava', 'flash', [-31], 810);
    book('mia', 'full', [-29, -19, -9, 1, 11, 21, 31, 41], 600, { leadDays: 16 });
    book('ben', 'flash', [-28], 600); book('ava', 'touch', [-27], 660); book('zoe', 'flash', [-26], 810);
    book('noah', 'day', [-25], 600); book('kenji', 'flash', [-23], 810, { photo: 'kenji-2' }); book('ava', 'day', [-22], 600);
    book('jack', 'day', [-18], 600); book('liam', 'flash', [-17], 810); book('ben', 'day', [-16], 600);
    book('zoe', 'touch', [-15], 600); book('noah', 'flash', [-14], 600); book('ava', 'flash', [-13], 810); book('jack', 'flash', [-11], 600);
    book('liam', 'day', [-8], 600); book('ben', 'flash', [-7], 810);
    book('priya', 'half', [-6, -1, 4, 9], 600);
    var hanaPlan = book('hana', 'half', [-5, 0, 5, 10], 600, { requestId: 'r-hana', quiet: true, sentAt: NOW - 13 * DAY, depositAt: NOW - 12 * DAY + 3 * HOUR });
    book('zoe', 'flash', [-4], 810); book('noah', 'day', [-3], 600);
    var avaTouch = book('ava', 'touch', [-2], 900, { unpaid: true });

    /* ------------------------------------------------ today and the next ten weeks */
    var kenjiPlan = book('kenji', 'flash', [0], 900, { requestId: 'r-kenji', quiet: true, sentAt: NOW - 3 * DAY, depositAt: NOW - DAY - 14 * HOUR });
    book('zoe', 'touch', [1], 960, { depositAgoMin: 30 * 60 });
    var fillPlan = book('ava', 'touch', [2], 600, { depositAgoMin: 50 * 60 });
    book('jack', 'day', [3], 600); book('liam', 'flash', [3], 900, { depositAgoMin: 20 * 60 });
    book('noah', 'flash', [6], 900, { depositAgoMin: 26 * 60 }); book('ben', 'day', [7], 600);
    book('zoe', 'flash', [8], 900); book('jack', 'flash', [12], 600); book('liam', 'day', [13], 600); book('ava', 'flash', [16], 810);
    book('noah', 'day', [18], 600); book('zoe', 'day', [22], 600); book('lucy', 'day', [27], 600); book('priya', 'touch', [29], 600);
    book('ava', 'touch', [33], 660); book('sam', 'flash', [36], 810); book('noah', 'flash', [44], 600); book('ben', 'touch', [47], 900);

    /* ------------------------------------------------ pending quotes: Theo (to pay) and Ines (older, nudge due) */
    var theoSent = NOW - 15 * HOUR - 20 * MIN, inesSent = NOW - 23 * HOUR - 30 * MIN;
    var theoPlan = book('theo', 'day', [6], 600, { status: 'pending', requestId: 'r-theo', sentAt: theoSent, photo: 'theo-3' });
    var inesPlan = book('ines', 'day', [8], 600, { status: 'pending', requestId: 'r-ines', sentAt: inesSent, photo: 'ines-1' });

    /* ------------------------------------------------ fix-ups for the people in today's story */
    function sit(pl, i) { var sidd = pl.sittings[i]; return sittings.filter(function (x) { return x.id === sidd; })[0]; }
    var hanaToday = sit(hanaPlan, 1), kenjiToday = sit(kenjiPlan, 0);
    kenjiToday.forms = { signedAt: null, answers: null, flags: [], photoOk: true, nudgedAt: null };
    hanaToday.forms.answers = [false, false, false, false, true]; hanaToday.forms.flags = ['Allergies to latex, metals or soaps'];
    sit(hanaPlan, 0).forms = { signedAt: hanaToday.forms.signedAt, answers: [false, false, false, false, true], flags: ['Allergies to latex, metals or soaps'], photoOk: true, nudgedAt: null };
    var avaS = sit(avaTouch, 0);
    avaS.request = { amountCents: avaS.priceCents - avaS.depositCents, sentAt: avaS.finishedAt, seenAt: avaS.finishedAt + 40 * MIN, paidAt: null };

    /* ------------------------------------------------ requests */
    function request(rid, cid, at, status, o) {
      var r = { id: rid, clientId: cid, createdAt: at, status: status, idea: o.idea, size: o.size, when: o.when, styles: o.styles || ['Not sure yet'],
        placement: o.placement || '', photos: o.photos || [], planId: o.planId || null };
      requests.push(r); return r;
    }
    request('r-hana', 'hana', NOW - 16 * DAY, 'booked', { idea: 'A botanical half sleeve, native flowers wrapping from the elbow down. Line work first, soft shading later.', size: 'Half sleeve', when: 'Within a month', styles: ['Fine line', 'Botanical'], placement: 'Forearm', photos: ['hana-1', 'hana-3'], planId: hanaPlan.id });
    request('r-kenji', 'kenji', NOW - 4 * DAY, 'booked', { idea: 'The swallow from your latest flash sheet, on my upper arm.', size: 'Small', when: 'As soon as possible', styles: ['Traditional'], placement: 'Upper arm', photos: ['theo-4', 'kenji-3'], planId: kenjiPlan.id });
    request('r-theo', 'theo', NOW - 20 * HOUR, 'quoted', { idea: 'A wattle branch across the back of my hand, fine and a bit moody. One day if we can.', size: 'Large', when: 'Within a month', styles: ['Fine line', 'Botanical'], placement: 'Hand', photos: ['theo-3', 'theo-2'], planId: theoPlan.id });
    request('r-ines', 'ines', NOW - 2 * DAY, 'quoted', { idea: 'Start of a blackwork back piece. Bold shapes down the spine, room to grow later.', size: 'Large', when: '1-3 months', styles: ['Blackwork', 'Geometric'], placement: 'Back', photos: ['ines-1', 'ines-2'], planId: inesPlan.id });
    request('r-rory', 'rory', NOW - 2 * HOUR, 'new', { idea: 'A fine-line peony on my inner forearm, about the size of my palm. Something like your peony piece.', size: 'Medium', when: 'Within a month', styles: ['Fine line', 'Botanical'], placement: 'Forearm', photos: ['rory-1', 'rory-6'] });
    request('r-sofia', 'sofia', NOW - 12 * HOUR - 25 * MIN, 'new', { idea: 'Two tiny figures holding a string, for me and my sister. Really small and simple.', size: 'Tiny', when: 'As soon as possible', styles: ['Minimalist', 'Fine line'], placement: 'Upper arm', photos: ['sofia-5', 'sofia-4'] });
    request('r-callum', 'callum', NOW - 2 * DAY - 3 * HOUR, 'new', { idea: 'A blackwork half sleeve built around a tree of life, shoulder to elbow. Happy to take it slow.', size: 'Half sleeve', when: '1-3 months', styles: ['Blackwork', 'Dotwork'], placement: 'Shoulder', photos: ['callum-1', 'callum-3', 'callum-2'] });
    theoPlan.requestId = 'r-theo'; inesPlan.requestId = 'r-ines';
    ['hana', 'kenji', 'theo', 'ines', 'rory', 'sofia', 'callum'].forEach(function (cid) {
      var c = clients.filter(function (x) { return x.id === cid; })[0], r = requests.filter(function (x) { return x.clientId === cid; })[0];
      c.createdAt = r.createdAt;
    });

    /* ------------------------------------------------ threads */
    var hp = payments.filter(function (p) { return p.id === hanaPlan.depositPaymentId; })[0];
    var h0 = sit(hanaPlan, 0);
    msg('hana', NOW - 16 * DAY, 'client', 'request', '', { requestId: 'r-hana' });
    msg('hana', NOW - 16 * DAY + 2 * HOUR, 'artist', 'text', 'Love this, Hana. Four sittings should do it. I have put some dates together.');
    msg('hana', hanaPlan.sentAt, 'artist', 'proposal', '', { planId: hanaPlan.id });
    msg('hana', hp.at, 'system', 'pill', 'Deposit paid, ' + R.money(hp.baseCents));
    msg('hana', hp.at + 20 * MIN, 'system', 'pill', 'Forms signed');
    msg('hana', h0.finishedAt, 'artist', 'payreq', '', { sittingId: h0.id });
    msg('hana', h0.request.paidAt, 'system', 'pill', 'Balance paid, ' + R.money(h0.priceCents - h0.depositCents));
    msg('hana', h0.finishedAt + 5 * HOUR, 'client', 'text', 'Healing really well. Thank you, I love the line work.');
    msg('hana', NOW - 15 * HOUR, 'artist', 'text', 'See you tomorrow at 10. Eat a good breakfast.');
    msg('hana', NOW - 14 * HOUR - 30 * MIN, 'client', 'text', 'Will do. See you then.');

    var kp = payments.filter(function (p) { return p.id === kenjiPlan.depositPaymentId; })[0];
    msg('kenji', NOW - 4 * DAY, 'client', 'request', '', { requestId: 'r-kenji' });
    msg('kenji', kenjiPlan.sentAt, 'artist', 'proposal', '', { planId: kenjiPlan.id });
    msg('kenji', kp.at, 'system', 'pill', 'Deposit paid, ' + R.money(kp.baseCents));
    msg('kenji', kp.at + 10 * MIN, 'client', 'text', 'Locked in. Can I bring a mate along?');
    msg('kenji', kp.at + 50 * MIN, 'artist', 'text', 'One friend is fine. Please sign the forms before you come in.');

    msg('theo', NOW - 20 * HOUR, 'client', 'request', '', { requestId: 'r-theo' });
    msg('theo', NOW - 19 * HOUR, 'client', 'text', 'Hands are a tricky spot, I know. Keen to hear what you think.');
    msg('theo', theoSent - 6 * MIN, 'artist', 'text', 'Hands hold fine lines well if we keep it open. One day session will do it.');
    msg('theo', theoSent, 'artist', 'proposal', '', { planId: theoPlan.id });
    thread('theo').unreadClient = 2;

    msg('ines', NOW - 2 * DAY, 'client', 'request', '', { requestId: 'r-ines' });
    msg('ines', inesSent - 10 * MIN, 'artist', 'text', 'We can start with the spine in one day session and build from there.');
    msg('ines', inesSent, 'artist', 'proposal', '', { planId: inesPlan.id });

    msg('rory', NOW - 2 * HOUR, 'client', 'request', '', { requestId: 'r-rory' }); thread('rory').unreadArtist = 1;
    msg('sofia', NOW - 12 * HOUR - 25 * MIN, 'client', 'request', '', { requestId: 'r-sofia' });
    msg('sofia', NOW - 12 * HOUR - 20 * MIN, 'client', 'text', 'Flying out on the 28th so the sooner the better.'); thread('sofia').unreadArtist = 2;
    msg('callum', NOW - 2 * DAY - 3 * HOUR, 'client', 'request', '', { requestId: 'r-callum' }); thread('callum').unreadArtist = 1;

    msg('ava', avaS.finishedAt, 'artist', 'payreq', '', { sittingId: avaS.id });
    msg('ava', avaS.finishedAt + 3 * HOUR, 'client', 'text', 'Sorry, payday is Thursday. Will sort it then.');
    thread('ava').unreadArtist = 1;
    msg('mia', NOW - 3 * DAY, 'client', 'text', 'Could we add a few more leaves around the elbow next time?');
    msg('mia', NOW - 3 * DAY + 2 * HOUR, 'artist', 'text', 'Yes, plenty of room. I will sketch it before your sitting.');
    msg('priya', NOW - 20 * HOUR, 'artist', 'text', 'Great sitting today. Keep the wrap on until tonight.');
    msg('priya', NOW - 19 * HOUR, 'client', 'text', 'Will do, thanks Jess.');
    threads.forEach(function (t) { t.messages.sort(function (a, b) { return a.at - b.at; }); });

    /* ------------------------------------------------ waitlist: three people who want in sooner */
    var waitlist = [
      { id: 'w1', clientId: 'olivia', serviceId: 'flash', note: 'Any weekday works', joinedAt: NOW - 9 * DAY, status: 'waiting' },
      { id: 'w2', clientId: 'ethan', serviceId: 'day', note: 'Back in Brisbane, keen to pick the sleeve up again', joinedAt: NOW - 6 * DAY, status: 'waiting' },
      { id: 'w3', clientId: 'ben', serviceId: 'flash', note: 'Afternoons are best', joinedAt: NOW - 2 * DAY, status: 'waiting' }
    ];

    /* ------------------------------------------------ supplies */
    var products = [
      { id: 'ink-dynamic', name: 'Dynamic Black', category: 'Ink', shape: 'bottle', tint: 'ink', options: [{ id: '240', label: '240 ml', priceCents: 3800 }, { id: '30', label: '30 ml', priceCents: 1200 }] },
      { id: 'ink-lining', name: 'Lining Black', category: 'Ink', shape: 'bottle', tint: 'ink', options: [{ id: '120', label: '120 ml', priceCents: 5200 }, { id: '30', label: '30 ml', priceCents: 1900 }] },
      { id: 'ink-grey', name: 'Grey Wash Set', category: 'Ink', shape: 'bottle', tint: 'grey', options: [{ id: 'set4', label: '4 x 30 ml', priceCents: 6400 }] },
      { id: 'ndl-3rl', name: 'Round Liner 3RL', category: 'Needles', shape: 'box', tint: 'accent', options: [{ id: '20', label: 'Box of 20', priceCents: 4200 }] },
      { id: 'ndl-5rl', name: 'Round Liner 5RL', category: 'Needles', shape: 'box', tint: 'accent', options: [{ id: '20', label: 'Box of 20', priceCents: 4200 }] },
      { id: 'ndl-9cm', name: 'Curved Magnum 9CM', category: 'Needles', shape: 'box', tint: 'grey', options: [{ id: '20', label: 'Box of 20', priceCents: 4600 }] },
      { id: 'aft-film', name: 'Second Skin Film', category: 'Aftercare', shape: 'roll', tint: 'pale', options: [{ id: '10m', label: '10 m roll', priceCents: 5500 }, { id: '5m', label: '5 m roll', priceCents: 3200 }] },
      { id: 'aft-balm', name: 'Tattoo Balm', category: 'Aftercare', shape: 'tub', tint: 'pale', options: [{ id: '50', label: '50 g tub', priceCents: 1600 }, { id: '12', label: 'Box of 12', priceCents: 15000 }] },
      { id: 'aft-soap', name: 'Green Soap', category: 'Aftercare', shape: 'bottle', tint: 'green', options: [{ id: '500', label: '500 ml', priceCents: 2400 }] },
      { id: 'std-gloves', name: 'Nitrile Gloves', category: 'Studio', shape: 'box', tint: 'blue', options: [{ id: 'm', label: 'Medium, box of 100', priceCents: 2200 }, { id: 's', label: 'Small, box of 100', priceCents: 2200 }, { id: 'l', label: 'Large, box of 100', priceCents: 2200 }] },
      { id: 'std-caps', name: 'Ink Caps', category: 'Studio', shape: 'tub', tint: 'pale', options: [{ id: '200', label: 'Bag of 200', priceCents: 900 }] },
      { id: 'std-barrier', name: 'Barrier Film', category: 'Studio', shape: 'roll', tint: 'accent', options: [{ id: 'roll', label: '1,200 sheet roll', priceCents: 2800 }] }
    ];
    var usual = [
      { productId: 'ink-dynamic', optionId: '240', qty: 1 }, { productId: 'ndl-3rl', optionId: '20', qty: 2 },
      { productId: 'ndl-5rl', optionId: '20', qty: 1 }, { productId: 'std-gloves', optionId: 'm', qty: 2 }
    ];
    function lines(list) {
      return list.map(function (u) {
        var p = products.filter(function (x) { return x.id === u.productId; })[0], o = p.options.filter(function (x) { return x.id === u.optionId; })[0];
        return { productId: p.id, optionId: o.id, name: p.name, option: o.label, priceCents: o.priceCents, qty: u.qty };
      });
    }
    function order(oid, at, list) {
      var l = lines(list), t = R.supplyTotals(l);
      return { id: oid, at: at, lines: l, subtotalCents: t.subtotalCents, shippingCents: t.shippingCents, feeCents: t.feeCents, totalCents: t.totalCents, supplier: 'Northside Tattoo Supply' };
    }
    var lastOrderAt = NOW - 20 * DAY - 2 * HOUR;
    var orders = [
      order('o3', lastOrderAt, usual),
      order('o2', NOW - 48 * DAY, usual.concat([{ productId: 'aft-film', optionId: '10m', qty: 1 }])),
      order('o1', NOW - 79 * DAY, [{ productId: 'ink-dynamic', optionId: '240', qty: 1 }, { productId: 'ndl-3rl', optionId: '20', qty: 1 }, { productId: 'aft-balm', optionId: '12', qty: 1 }])
    ];
    /* the usual order covers the chair hours that run out about four days from now */
    var held = sittings.filter(function (s) { return s.status === 'confirmed' || s.status === 'completed'; }).sort(function (a, b) { return a.start - b.start; });
    var cover = 0;
    for (var i = 0; i < held.length; i++) {
      if (held[i].start < lastOrderAt) continue;
      cover += held[i].minutes / 60;
      if (R.dayDiff(held[i].start, NOW) >= 4) break;
    }

    return {
      v: D.VERSION, seedDay: R.dayKey(today), persona: 'jess',
      clock: { offset: 0, chip: 'before' },
      artist: { id: 'jess', name: 'Jess Hartley', first: 'Jess', business: 'Hartley Ink', handle: 'jesshartley', city: 'Brisbane', hue: 268,
        bio: 'Fine-line botanical and blackwork. By appointment in West End.', address: '12 Vulture Street, West End QLD 4101',
        plan: 'free', depositPct: 25, takingBookings: true, linkName: 'jesshartley', wallpaper: 'midnight', noticeHours: 72, override: override,
        hours: hrs, services: svcs, portfolio: D.PORTFOLIO.slice(), hero: D.HERO,
        reminders: { balanceLink: true, forms: true, quoteNudge: true, aftercare: true } },
      clients: clients, requests: requests, plans: plans, sittings: sittings, payments: payments, threads: threads,
      waitlist: waitlist, offers: [], moves: [],
      supplies: { supplier: { id: 'northside', name: 'Northside Tattoo Supply', city: 'Brisbane' }, products: products, usual: usual, orders: orders, coverHours: cover, lastOrderAt: lastOrderAt },
      checklist: {}, ui: {}, visitorId: null, seq: seq + 1000,
      story: { hanaSittingId: hanaToday.id, kenjiSittingId: kenjiToday.id, theoPlanId: theoPlan.id, inesPlanId: inesPlan.id, fillDayKey: R.dayKey(wd(2)), fillSittingId: fillPlan.sittings[0] }
    };
  };
  D.VERSION = 3;

  if (typeof module !== 'undefined' && module.exports) module.exports = D;
  TF.data = D;
})(typeof window !== 'undefined' ? window : globalThis);
