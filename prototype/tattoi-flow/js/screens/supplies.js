/* Tattoi Flow: Supplies. The reorder shelf: when the usual runs out, the usual order with quantity fill bars,
   free delivery progress, every cost up front, one slide to reorder, then shelves to browse and past orders.
   Also the product sheet ('product', { id, optionId? }). */
(function () {
  'use strict';
  var TF = window.TF, ui = TF.ui, h = ui.h, R = TF.rules, sel = TF.sel;
  var MAX_QTY = 10, DAY = 24 * 60 * 60 * 1000;

  /* ---------------------------------------------------------------- product art: four tidy shapes on glass */
  var SHAPES = {
    bottle: '<rect class="c" x="25" y="7" width="14" height="9" rx="2.5"/><rect class="b" x="28" y="15.5" width="8" height="8"/>' +
      '<path class="b" d="M19 30a8 8 0 0 1 8-8h10a8 8 0 0 1 8 8v20a6 6 0 0 1-6 6H25a6 6 0 0 1-6-6z"/>' +
      '<rect class="l" x="19" y="33" width="26" height="14"/><path class="m" d="M24 38h11M24 42h6"/><path class="s" d="M23 27.5v2.5"/>',
    box: '<rect class="b" x="13" y="24" width="38" height="30" rx="3.5"/><rect class="c" x="10" y="15" width="44" height="10" rx="3"/>' +
      '<rect class="l" x="13" y="32" width="38" height="13"/><path class="m" d="M19 36.5h13M19 40.5h7"/><path class="s" d="M15.5 20h8"/>',
    tub: '<path class="b" d="M14 28h36l-2.4 21.6a5 5 0 0 1-5 4.4H21.4a5 5 0 0 1-5-4.4z"/><rect class="c" x="11" y="18" width="42" height="11" rx="4"/>' +
      '<path class="l" d="M14.8 35h34.4l-1.1 10H15.9z"/><path class="m" d="M21 38.5h12M21 42h7"/><path class="s" d="M16.5 23.5h8"/>',
    roll: '<path class="b" d="M30 13h24a2 2 0 0 1 2 2v6H30z"/><circle class="b" cx="30" cy="34" r="21"/><circle class="l" cx="30" cy="34" r="13.5"/>' +
      '<circle class="c" cx="30" cy="34" r="6.5"/><path class="s" d="M14.5 27a17 17 0 0 1 6-8.5"/>'
  };
  /** A product drawn as a simple shape. Decorative: the name is always beside it. */
  function art(product, size) {
    /* the near-black ink tint is for ink bottles; a box, tub or roll given it is drawn in nitrile blue instead */
    var tint = product.tint || 'ink'; if (tint === 'ink' && product.shape !== 'bottle') tint = 'blue';
    var el = h('span.supplies-art.supplies-art--' + tint, { 'aria-hidden': 'true', style: { '--art-size': (size || 56) + 'px' } });
    el.innerHTML = '<svg viewBox="0 0 64 64" focusable="false">' + (SHAPES[product.shape] || SHAPES.box) + '</svg>';
    return el;
  }

  /* ---------------------------------------------------------------- small helpers */
  function count(lines) { return lines.reduce(function (n, l) { return n + l.qty; }, 0); }
  function itemsText(lines) { return R.plural(count(lines), 'item'); }
  function fromPrice(p) {
    var min = p.options.reduce(function (n, o) { return Math.min(n, o.priceCents); }, Infinity);
    return (p.options.length > 1 ? 'from ' : '') + R.money(min);
  }
  function usualLines(productId) { return sel.supplies().lines.filter(function (l) { return l.productId === productId; }); }
  function deliveryText(t) {
    if (!t.subtotalCents) return 'Free delivery over ' + R.moneyShort(R.SHIPPING.freeOverCents);
    return t.toFreeShippingCents > 0 ? R.moneyShort(t.toFreeShippingCents) + ' more for free delivery' : 'Free delivery on this order';
  }
  /* after the redraw that follows a store change, so the scroll is not put back */
  function toTop(screen) {
    var go = function () { try { screen.scrollTo({ top: 0, behavior: ui.reduced() ? 'auto' : 'smooth' }); } catch (e) { screen.scrollTop = 0; } };
    if (window.requestAnimationFrame) requestAnimationFrame(function () { requestAnimationFrame(go); }); else setTimeout(go, 40);
  }
  function orderedDay(at) { var d = R.fmtDay(at, TF.now()); return /^(Today|Yesterday)$/.test(d) ? d.toLowerCase() : d; }
  function arrives(order) { return R.fmtDate(order.at + 3 * DAY); }

  /* a line dragged to 0 is skipped for one order only: what it was before is remembered here and put back */
  function lineKey(l) { return l.productId + ':' + l.optionId; }
  function skipMap() { var m = TF.store.get().ui.supSkip || {}, out = {}; Object.keys(m).forEach(function (k) { out[k] = m[k]; }); return out; }
  function setQty(l, v) {
    var m = skipMap(), k = lineKey(l), had = m[k];
    if (v === 0 && l.qty > 0) m[k] = l.qty; else if (v > 0) delete m[k];
    if (m[k] !== had) TF.store.act('ui.set', { key: 'supSkip', value: m });
    return TF.store.act('supplies.qty', { productId: l.productId, optionId: l.optionId, qty: v });
  }
  /** Place the usual order, then bring every skipped line back to its quantity. One Undo takes all of it back. */
  function reorder() {
    var before = skipMap(), skipped = sel.supplies().lines.filter(function (l) { return !l.qty; });
    var older = TF.store.get().supplies.orders.slice();
    var res = TF.store.act('supplies.reorder');
    if (res.ok === false) return res;
    skipped.forEach(function (l) {
      var qty = before[lineKey(l)];
      if (!qty) older.some(function (o) { return o.lines.some(function (x) { if (x.productId === l.productId && x.optionId === l.optionId) qty = x.qty; return !!qty; }); });
      TF.store.act('supplies.qty', { productId: l.productId, optionId: l.optionId, qty: qty || 1 });
    });
    if (Object.keys(before).length) TF.store.act('ui.set', { key: 'supSkip', value: {} });
    var undo = res.undo;
    res.undo = function () {
      var r = undo();
      if (r && r.ok !== false && Object.keys(before).length) TF.store.act('ui.set', { key: 'supSkip', value: before });
      return r;
    };
    res.restored = skipped.length;
    return res;
  }
  /** Where the usual came from, said only when it is true. */
  function usualCaption(s) {
    var mine = s.lines.filter(function (l) { return l.qty > 0; });
    function same(order) {
      return order.lines.length === mine.length && order.lines.every(function (x) {
        return mine.some(function (l) { return l.productId === x.productId && l.optionId === x.optionId && l.qty === x.qty; });
      });
    }
    if (!s.orders.length || !mine.length) return 'At today’s prices';
    if (same(s.orders[0].order)) return 'From your last order, at today’s prices';
    var match = s.orders.filter(function (o) { return same(o.order); })[0];
    return match ? 'Same as your ' + R.fmtDate(match.order.at) + ' order, at today’s prices' : 'Changed since your last order, at today’s prices';
  }

  /* ---------------------------------------------------------------- the screen */
  TF.screens.register('supplies', {
    roles: ['artist'],
    render: function (el, params, ctx) {
      var s = sel.supplies(), L = ctx.local, now = TF.now();
      var newest = s.orders[0] || null, inFlight = newest && newest.status.step < 3 ? newest : null;

      el.appendChild(ui.topBar({ title: 'Supplies', back: true, align: 'left' }));

      /* the one big thin figure */
      var days = s.reorder.days;
      el.appendChild(h('div.tf-figure-wrap.supplies-figure', null,
        h('h1.tf-figure', null, h('span.supplies-figure-lead', null, days <= 0 ? 'Reorder due' : 'Reorder due in'), ' ', days <= 0 ? 'today' : R.plural(days, 'day')),
        h('p.tf-figure-cap', null, s.caption)));

      if (inFlight) el.appendChild(flightCard(inFlight, s));
      el.appendChild(usualCard(s, L, ctx, inFlight, el));

      /* shelves */
      el.appendChild(h('div.tf-section-head.supplies-section-head', null, h('h2.tf-over', null, 'Shelves'), h('span', null, s.supplier.name + ', ' + s.supplier.city)));
      s.categories.forEach(function (cat) {
        el.appendChild(h('section.supplies-shelf', { 'aria-label': cat.name },
          h('h3.supplies-cat', null, cat.name),
          h('div.tf-hscroll.supplies-shelf-row', { 'data-keep-scroll': 'shelf-' + cat.name }, cat.products.map(function (p) { return shelfTile(p, s); }))));
      });

      /* orders, newest first: one may still be on its way */
      if (s.orders.length) el.appendChild(ordersCard(s, L, ctx, el, now));
    }
  });

  /* an order that has not arrived yet: one plain status line and the four steps */
  function flightCard(o, s) {
    var st = o.status, order = o.order;
    return h('div.tf-card.tf-card--strong.supplies-flight', { role: 'status' },
      h('div.tf-line.tf-line--top', null,
        h('span.supplies-flight-icon', { 'aria-hidden': 'true' }, ui.icon(st.step >= 2 ? 'truck' : 'check', 20)),
        h('div.tf-grow', null,
          h('h2.tf-h', null, (st.step >= 2 ? 'With ' : 'Ordered, with ') + order.supplier),
          h('p.tf-sub', null, itemsText(order.lines) + ', ' + R.money(order.totalCents) + '. Arrives about ' + arrives(order)))),
      ui.steps({ labels: st.steps, current: st.step, label: 'Order progress' }));
  }

  function usualCard(s, L, ctx, inFlight, screen) {
    var card = h('div.tf-card.supplies-usual');
    card.appendChild(h('div.supplies-usual-head', null, h('h2.tf-h', null, 'Your usual'),
      h('span.tf-cap', null, s.lines.length ? usualCaption(s) : s.supplier.name)));

    if (!s.lines.length) {
      card.appendChild(h('p.tf-sub', null, 'Nothing in your usual yet. Pick what you use from the shelves below and it stays here, ready to reorder.'));
      return card;
    }

    /* draft quantities so every figure follows the finger; the store hears on release */
    var draft = s.lines.map(function (l) { return l.qty; });
    function totals() { return R.supplyTotals(s.lines.map(function (l, i) { return { priceCents: l.priceCents, qty: draft[i] }; })); }
    var t0 = totals();

    var lineMoney = [], rows = [];
    var list = h('div.supplies-lines');
    s.lines.forEach(function (l, i) {
      var key = l.productId + ':' + l.optionId;
      var money = ui.money(l.priceCents * l.qty, { key: 'sup-line:' + key }); lineMoney.push(money);
      var bar = ui.fillBar({ value: l.qty, min: 0, max: MAX_QTY, step: 1, slim: true, label: 'Quantity', hideLabel: true, key: 'sup-qty:' + key,
        format: function (v) { return v ? '× ' + v : 'Skip this time'; },
        onInput: function (v) { draft[i] = v; paint(); },
        onChange: function (v) { setQty(l, v); } });
      bar.setAttribute('aria-label', l.name + ', ' + l.option + ', quantity');
      var row = h('div.supplies-line' + (l.qty ? '' : '.is-skipped'), null,
        h('button.supplies-line-open', { 'aria-label': l.name + ', ' + l.option + '. Open product', 'data-key': 'sup-open:' + key,
          onclick: function () { TF.sheets.open('product', { id: l.productId, optionId: l.optionId }); } }, art(l.product, 52)),
        h('div.supplies-line-main', null,
          h('div.supplies-line-top', null, h('span.supplies-line-name', null, l.name, h('span.supplies-line-opt', null, l.option)), h('span.supplies-line-total', null, money)),
          bar));
      rows.push(row); list.appendChild(row);
    });
    card.appendChild(list);

    /* free delivery progress */
    var dText = h('span', null, deliveryText(t0)), dFill = h('i', { style: { width: (t0.freeShippingProgress * 100) + '%' } });
    function dash() { return h('span.supplies-dash', { 'aria-label': 'Nothing yet' }, '–'); }
    var dIcon = h('span.supplies-delivery-icon', { 'aria-hidden': 'true' }, ui.icon('truck', 18));
    var delivery = h('div.supplies-delivery' + (t0.subtotalCents && t0.toFreeShippingCents <= 0 ? '.is-free' : '') + (t0.subtotalCents ? '' : '.is-empty'), { role: 'img', 'aria-label': deliveryText(t0) },
      h('div.supplies-delivery-text', null, dIcon, dText), h('div.supplies-delivery-track', null, dFill));
    card.appendChild(delivery);

    /* every cost, up front */
    var mSub = ui.money(t0.subtotalCents, { key: 'sup-sub' }), mFee = ui.money(t0.feeCents, { key: 'sup-fee' }), mTotal = ui.money(t0.totalCents, { key: 'sup-total' });
    var mShip = ui.money(t0.shippingCents, { key: 'sup-ship' }), shipFree = h('span.supplies-free', null, 'Free');
    var shipDash = dash(), feeDash = dash();
    var shipCell = h('span', null, mShip, shipFree, shipDash), feeCell = h('span', null, mFee, feeDash);
    var costs = h('div.supplies-costs', null,
      ui.kv('Products', mSub), ui.kv('Shipping', shipCell), ui.kv('Platform fee, 3.4% (min A$5)', feeCell), ui.kv('Total', mTotal, { total: true }));
    card.appendChild(costs);
    /* an empty order has no shipping and no fee to show: a dash, not "A$0.00" beside "min A$5" */
    function shipState(t) {
      var empty = !t.subtotalCents, free = t.shippingCents === 0 && !empty;
      mShip.hidden = free || empty; shipFree.hidden = !free; shipDash.hidden = !empty;
      mFee.hidden = empty; feeDash.hidden = !empty;
    }
    shipState(t0);

    /* the slide, or the calm state right after ordering */
    var foot = h('div.supplies-usual-foot'), slideLabel = null;
    function slideText(t) { return t.subtotalCents ? 'Slide to reorder, ' + R.money(t.totalCents) : 'Nothing to reorder'; }
    if (inFlight && !L.again) {
      foot.appendChild(h('div.supplies-ordered', null,
        h('div.tf-grow', null, ui.status('paid', 'Ordered ' + orderedDay(inFlight.order.at)),
          h('p.tf-cap', null, 'Arrives about ' + arrives(inFlight.order))),
        ui.button('Order again', { small: true, key: 'sup-again', onClick: function () { L.again = true; ctx.rerender(); } })));
    } else {
      var slide = ui.slideBar({ label: slideText(t0), doneLabel: 'Ordered', key: 'sup-slide', disabled: !t0.subtotalCents,
        hint: t0.subtotalCents ? 'From ' + s.supplier.name + ', about 3 days' : 'Drag a quantity up first',
        onConfirm: function () {
          var t = totals();
          if (!t.subtotalCents) return { ok: false, error: 'Your order is empty. Drag a quantity up first' };
          /* let the tick land before the screen redraws around the new order */
          setTimeout(function () {
            var res = reorder();
            if (res.ok === false) { ui.toast(res.error, { tone: 'attention' }); ctx.rerender(); return; }
            L.again = false;
            ui.undoPill(res.restored ? 'Ordered. Skipped lines are back in your usual' : 'Ordered, with ' + s.supplier.name, res.undo, { undone: 'Order taken back' });
            toTop(screen);
          }, ui.reduced() ? 0 : 620);
          return { ok: true };
        } });
      slideLabel = slide.querySelector('.tf-slide-label span');
      foot.appendChild(slide);
    }
    card.appendChild(foot);

    function paint() {
      var t = totals();
      s.lines.forEach(function (l, i) { lineMoney[i].setMoney(l.priceCents * draft[i]); rows[i].classList.toggle('is-skipped', !draft[i]); });
      mSub.setMoney(t.subtotalCents); mFee.setMoney(t.feeCents); mTotal.setMoney(t.totalCents); if (t.shippingCents) mShip.setMoney(t.shippingCents);
      shipState(t);
      dText.textContent = deliveryText(t); delivery.setAttribute('aria-label', deliveryText(t));
      dFill.style.width = (t.freeShippingProgress * 100) + '%';
      delivery.classList.toggle('is-empty', !t.subtotalCents);
      delivery.classList.toggle('is-free', t.subtotalCents > 0 && t.toFreeShippingCents <= 0);
      if (slideLabel) slideLabel.textContent = slideText(t);
    }
    return card;
  }

  function shelfTile(p, s) {
    var mine = s.lines.filter(function (l) { return l.productId === p.id; });
    var qty = count(mine);
    return h('button.supplies-tile', { 'data-key': 'sup-tile:' + p.id, 'aria-label': p.name + ', ' + fromPrice(p) + (mine.length ? ', in your usual' : ''),
      onclick: function () { TF.sheets.open('product', { id: p.id }); } },
      h('span.supplies-tile-art', null, art(p, 72), mine.length ? h('span.supplies-tile-badge', null, ui.icon('check', 13), qty ? 'Usual × ' + qty : 'Usual') : null),
      h('span.supplies-tile-name', null, p.name),
      h('span.supplies-tile-price', null, fromPrice(p)));
  }

  function ordersCard(s, L, ctx, screen, now) {
    var card = h('div.tf-card.supplies-orders', null, h('h2.tf-h', null, 'Orders'));
    s.orders.forEach(function (o) {
      var order = o.order, open = L.openOrder === order.id, tone = o.status.step >= 3 ? 'paid' : 'waiting';
      var row = h('button.supplies-order-row', { 'aria-expanded': open ? 'true' : 'false', 'data-key': 'sup-order:' + order.id,
        onclick: function () { L.openOrder = open ? null : order.id; ctx.rerender(); } },
        h('span.tf-row-main', null, h('span.tf-row-title', null, R.fmtDay(order.at, now)),
          h('span.tf-row-sub', null, itemsText(order.lines) + ', ' + R.money(order.totalCents))),
        h('span.supplies-order-status', null, ui.status(tone, o.status.label)),
        h('span.supplies-order-chev', { 'aria-hidden': 'true' }, ui.icon('down', 18)));
      var item = h('div.supplies-order' + (open ? '.is-open' : ''), null, row);
      if (open) {
        item.appendChild(h('div.supplies-order-detail', null,
          h('p.tf-cap', null, o.status.step >= 3 ? 'Delivered ' + R.fmtDate(order.at + 3 * DAY) + ' by ' + order.supplier : o.status.label + '. Arrives about ' + arrives(order)),
          order.lines.map(function (l) {
            var p = sel.product(l.productId);
            return h('div.supplies-order-line', null, p ? art(p, 36) : null,
              h('span.tf-grow', null, h('span.supplies-order-line-name', null, l.qty + ' × ' + l.name), h('span.tf-cap', { style: 'display:block' }, l.option)),
              h('span.tf-num', null, R.money(l.priceCents * l.qty)));
          }),
          h('div.supplies-order-costs', null,
            ui.kv('Shipping', order.shippingCents ? R.money(order.shippingCents) : 'Free'),
            ui.kv('Platform fee, 3.4% (min A$5)', R.money(order.feeCents)),
            ui.kv('Total paid', R.money(order.totalCents), { total: true })),
          ui.button('Make this my usual', { block: true, icon: 'refund', key: 'sup-same:' + order.id, onClick: function () {
            var undo = sameAgain(order);
            L.openOrder = null; L.again = true;
            if (undo) ui.undoPill('Usual set from ' + R.fmtDate(order.at), undo, { undone: 'Your usual is back as it was' });
            else ui.toast('Your usual already matches this order');
            toTop(screen);
          } })));
      }
      card.appendChild(item);
    });
    return card;
  }

  /** Make the usual order match a past order. Returns one undo for the whole change, or null when nothing changed. */
  function sameAgain(order) {
    var now = sel.supplies().lines, first = null;
    function keep(res) { if (res && res.undo && !first) first = res.undo; }
    var same = now.length === order.lines.length && order.lines.every(function (l) {
      return now.some(function (n) { return n.productId === l.productId && n.optionId === l.optionId && n.qty === l.qty; });
    });
    if (same) return null;
    now.forEach(function (n) {
      if (!order.lines.some(function (l) { return l.productId === n.productId && l.optionId === n.optionId; })) keep(TF.store.act('supplies.remove', { productId: n.productId, optionId: n.optionId }));
    });
    order.lines.forEach(function (l) { keep(TF.store.act('supplies.add', { productId: l.productId, optionId: l.optionId, qty: l.qty, replace: true })); });
    return first;
  }

  /* ---------------------------------------------------------------- product sheet */
  TF.sheets.register('product', {
    title: function (p) { var pr = sel.product(p.id); return pr ? pr.name : 'Product'; },
    render: function (el, params, ctx) {
      var p = sel.product(params.id), L = ctx.local;
      if (!p) { el.appendChild(h('p.tf-sub', null, 'That product is no longer on the shelf.')); return; }
      var s = sel.supplies(), mine = usualLines(p.id);
      if (!L.optionId) L.optionId = params.optionId || (mine[0] ? mine[0].optionId : p.options[0].id);
      var opt = p.options.filter(function (o) { return o.id === L.optionId; })[0] || p.options[0];
      var line = mine.filter(function (l) { return l.optionId === opt.id; })[0] || null;
      if (L.qtyFor !== opt.id) { L.qty = Math.min(MAX_QTY, line && line.qty ? line.qty : 1); L.qtyFor = opt.id; }

      el.appendChild(h('div.supplies-product-hero', null, art(p, 132),
        h('p.tf-sub', null, p.category + ', from ' + s.supplier.name)));

      if (p.options.length > 1) {
        el.appendChild(h('div.tf-stack.tf-stack--tight', null, h('h3.tf-over', null, 'Size'),
          ui.chips({ label: 'Size', key: 'prod-opt', value: opt.id, options: p.options.map(function (o) { return { value: o.id, label: o.label, sub: R.money(o.priceCents) }; }),
            onChange: function (v) { L.optionId = v; ctx.rerender(); } })));
      } else {
        el.appendChild(h('div.tf-wrap', null, ui.chip(opt.label, { fact: true }), ui.chip(R.money(opt.priceCents) + ' each', { fact: true })));
      }

      var total = ui.money(opt.priceCents * L.qty, { key: 'prod-total:' + p.id });
      var bar = ui.fillBar({ value: L.qty, min: 1, max: MAX_QTY, step: 1, label: 'Quantity', hideLabel: true, key: 'prod-qty', format: function (v) { return '× ' + v; },
        onInput: function (v) { L.qty = v; total.setMoney(opt.priceCents * v); },
        onChange: function (v) { L.qty = v; } });
      el.appendChild(h('div.tf-stack.tf-stack--tight.supplies-product-qty', null, h('h3.tf-over', null, 'Quantity'), bar, h('div.tf-kv.supplies-product-total', null, h('span', null, 'Total'), total)));

      el.appendChild(h('p.tf-cap.supplies-product-note', null, line
        ? 'In your usual now: ' + (line.qty ? line.qty + ' × ' + line.option : line.option + ', skipped this time') + '.'
        : mine.length ? 'Your usual has the ' + mine[0].option + ' size. This adds the ' + opt.label + ' beside it.'
        : 'It joins your usual order, so reordering stays one slide.'));

      var foot = h('div.tf-sheet-foot.supplies-product-foot');
      foot.appendChild(ui.button(line ? 'Update your usual' : 'Add to usual', { kind: 'primary', big: true, key: 'prod-add', onClick: function () {
        var res = TF.store.act('supplies.add', { productId: p.id, optionId: opt.id, qty: L.qty, replace: true });
        if (res.ok === false) { ui.toast(res.error, { tone: 'attention' }); return; }
        ctx.close();
        ui.undoPill(line ? p.name + ' updated in your usual' : p.name + ' added to your usual', res.undo, { undone: 'Your usual is back as it was' });
      } }));
      if (line) foot.appendChild(ui.button('Remove from usual', { kind: 'quiet', block: true, key: 'prod-remove', onClick: function () {
        var res = TF.store.act('supplies.remove', { productId: p.id, optionId: opt.id });
        if (res.ok === false) { ui.toast(res.error, { tone: 'attention' }); return; }
        ctx.close();
        ui.undoPill(p.name + ' removed from your usual', res.undo, { undone: p.name + ' is back in your usual' });
      } }));
      el.appendChild(foot);
    }
  });
})();
