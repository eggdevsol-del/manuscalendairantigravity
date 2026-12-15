/* Tattoi Flow: the component kit. Every builder returns a DOM node. Markup and classes are in CONTRACT.md. */
(function () {
  'use strict';
  var TF = window.TF = window.TF || {};
  var R = TF.rules;
  var ui = TF.ui = {};
  var SVGNS = 'http://www.w3.org/2000/svg';
  var memo = {};                       // last value per key, so rings, bars and figures animate across re-renders
  var busy = 0, idle = [];

  ui.reduced = function () { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); };
  /** True while a finger or mouse is dragging a kit control. The router waits for it before re-rendering. */
  ui.isBusy = function () { return busy > 0; };
  ui.onIdle = function (fn) { if (!busy) fn(); else idle.push(fn); };
  function hold() { busy++; }
  function release() { busy = Math.max(0, busy - 1); if (!busy) { var l = idle; idle = []; l.forEach(function (f) { f(); }); } }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }

  /* ---------------------------------------------------------------- h(): the element helper
     h('button.tf-btn.tf-btn--primary', { onclick: fn, 'aria-label': 'Send' }, 'Send', icon)
     attrs: class, text, style (object or string), dataset (object), on<event> functions, ref(el), anything else
     becomes an attribute (true = empty attribute, false/null = left out). Children: nodes, strings, numbers,
     arrays, null. */
  function add(el, kid) {
    if (kid == null || kid === false || kid === true) return;
    if (Array.isArray(kid)) { kid.forEach(function (k) { add(el, k); }); return; }
    el.appendChild(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  function h(sel, attrs) {
    var parts = String(sel).split('.'), tagId = parts[0].split('#');
    var el = document.createElement(tagId[0] || 'div'), i = 2;
    if (tagId[1]) el.id = tagId[1];
    if (parts.length > 1) el.className = parts.slice(1).join(' ');
    if (attrs != null && typeof attrs === 'object' && !attrs.nodeType && !Array.isArray(attrs)) {
      for (var k in attrs) {
        var v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = (el.className ? el.className + ' ' : '') + v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'style') { if (typeof v === 'string') el.style.cssText = v; else for (var s in v) { if (s.indexOf('--') === 0) el.style.setProperty(s, v[s]); else el.style[s] = v[s]; } }
        else if (k === 'dataset') { for (var d in v) el.dataset[d] = v[d]; }
        else if (k === 'ref') v(el);
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === 'value' || k === 'checked' || k === 'disabled') { el[k] = v; if (v === true) el.setAttribute(k, ''); }
        else el.setAttribute(k, v === true ? '' : v);
      }
    } else i = 1;
    for (; i < arguments.length; i++) add(el, arguments[i]);
    if (el.tagName === 'BUTTON' && !el.getAttribute('type')) el.type = 'button';
    return el;
  }
  ui.h = h;
  ui.clear = function (el) { while (el.firstChild) el.removeChild(el.firstChild); return el; };

  /* ---------------------------------------------------------------- icons: one stroke set, 24 box, 1.75 stroke, round caps */
  var C85 = 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z';
  var ICONS = {
    back: 'M15 5l-7 7 7 7', forward: 'M9 5l7 7-7 7', down: 'M5 9l7 7 7-7', up: 'M5 15l7-7 7 7',
    close: 'M6 6l12 12|M18 6L6 18', plus: 'M12 5v14|M5 12h14', minus: 'M5 12h14', check: 'M5 12.5l4.5 4.5L19 7.5',
    message: 'M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4A2.5 2.5 0 0 1 4 13.5z',
    calendar: 'M5 6.5h14a1.5 1.5 0 0 1 1.5 1.5v10.5A1.5 1.5 0 0 1 19 20H5a1.5 1.5 0 0 1-1.5-1.5V8A1.5 1.5 0 0 1 5 6.5z|M8 4v4|M16 4v4|M3.5 11h17',
    money: C85 + '|M14.8 9.2c-.5-.9-1.5-1.4-2.8-1.4-1.6 0-2.8.8-2.8 2.1 0 3 5.8 1.3 5.8 4.3 0 1.3-1.3 2.1-3 2.1-1.4 0-2.5-.6-3-1.6|M12 6v1.8|M12 16.3V18',
    people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z|M2.5 20c.4-3.4 3-5.5 6.5-5.5s6.1 2.1 6.5 5.5|M16 4.3a3.5 3.5 0 0 1 0 6.4|M18 14.8c2 .7 3.2 2.5 3.5 5.2',
    user: 'M12 11.5a4 4 0 1 0 0-8 4 4 0 0 0 0 8z|M4.5 20.5c.5-3.6 3.5-6 7.5-6s7 2.4 7.5 6',
    box: 'M3.5 8L12 3.5 20.5 8v8L12 20.5 3.5 16z|M3.5 8l8.5 4.5L20.5 8|M12 12.5v8',
    settings: 'M4 7h9|M17 7h3|M4 12h3|M11 12h9|M4 17h11|M19 17h1|M15 5v4|M9 10v4|M17 15v4',
    clock: C85 + '|M12 7.5V12l3 2', bell: 'M6 16.5V11a6 6 0 1 1 12 0v5.5l1.5 2h-15z|M10 20.5a2 2 0 0 0 4 0',
    image: 'M5 4.5h14A1.5 1.5 0 0 1 20.5 6v12a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18V6A1.5 1.5 0 0 1 5 4.5z|M3.5 16l4.5-4.5 4 4 3-3 5.5 5.5|M15 9.5h.01',
    camera: 'M4.5 8h3l1.5-2.5h6L16.5 8h3A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-8A1.5 1.5 0 0 1 4.5 8z|M12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
    send: 'M4 12l16-7.5-6 16-3-6.5z|M11 14l9-9.5', search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z|M15.5 15.5L20 20',
    info: C85 + '|M12 11v5.5|M12 7.6v.2', more: 'M6 12h.01|M12 12h.01|M18 12h.01',
    edit: 'M4 20l1-4.5L16.5 4a2.1 2.1 0 0 1 3 3L8 18.5z|M14.5 6l3 3', move: 'M4 8h13l-3-3|M20 16H7l3 3',
    undo: 'M8 5L4 9l4 4|M4 9h10a6 6 0 0 1 0 12h-3', refund: 'M4 9h11a5 5 0 0 1 0 10H9|M8 5L4 9l4 4',
    link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1|M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
    copy: 'M9 8.5h9A1.5 1.5 0 0 1 19.5 10v9a1.5 1.5 0 0 1-1.5 1.5H9A1.5 1.5 0 0 1 7.5 19v-9A1.5 1.5 0 0 1 9 8.5z|M5 15.5A1.5 1.5 0 0 1 4.5 14V5A1.5 1.5 0 0 1 6 3.5h9A1.5 1.5 0 0 1 16.5 5',
    pin: 'M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z|M12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
    phone: 'M8 3.5h8A1.5 1.5 0 0 1 17.5 5v14a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 19V5A1.5 1.5 0 0 1 8 3.5z|M11 17.5h2',
    shield: 'M12 3.5l7 2.5v5.5c0 4.3-2.8 7.6-7 9-4.2-1.4-7-4.7-7-9V6z|M9 12l2.2 2.2L15 10.5', flag: 'M5.5 21V4|M5.5 5h11l-2 4 2 4h-11',
    block: C85 + '|M6 6l12 12', trash: 'M4.5 7h15|M9.5 7V4.5h5V7|M6.5 7l1 13h9l1-13',
    wallet: 'M4.5 7.5h14A1.5 1.5 0 0 1 20 9v9a1.5 1.5 0 0 1-1.5 1.5H5.5A1.5 1.5 0 0 1 4 18V6.5A1.5 1.5 0 0 1 5.5 5H17|M20 11.5h-4.5a2 2 0 0 0 0 4H20',
    card: 'M4.5 5.5h15A1.5 1.5 0 0 1 21 7v10a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17V7a1.5 1.5 0 0 1 1.5-1.5z|M3 10h18|M7 14.5h4',
    cash: 'M3.5 7h17v10h-17z|M12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z|M6.5 10h.01|M17.5 14h.01',
    lock: 'M6.5 11h11A1.5 1.5 0 0 1 19 12.5v6A1.5 1.5 0 0 1 17.5 20h-11A1.5 1.5 0 0 1 5 18.5v-6A1.5 1.5 0 0 1 6.5 11z|M8 11V8a4 4 0 0 1 8 0v3',
    'arrow-right': 'M5 12h14|M13 6l6 6-6 6', 'arrow-up': 'M12 19V5|M6 11l6-6 6 6',
    leaf: 'M5 19c0-9 5-14 14.5-14.5C19 14 14 19 5 19z|M5 19l8-8', drop: 'M12 3.5s6 6.2 6 10.5a6 6 0 0 1-12 0c0-4.3 6-10.5 6-10.5z',
    alert: 'M12 4l9 15.5H3z|M12 10v4.5|M12 17.3v.2', sign: 'M3.5 17c3-5 5-8 6.5-8s0 5 1.5 5 2.5-3 4-3 1.5 2 5 2|M3.5 20.5h17',
    tag: 'M4 4h7.5l8.5 8.5-7.5 7.5L4 11.5z|M8.5 8.5h.01',
    note: 'M6 3.5h9l4 4V19a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 19V5A1.5 1.5 0 0 1 6 3.5z|M8.5 11h7|M8.5 15h7|M14.5 3.5v4.5h4.5',
    eye: 'M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z|M12 14.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6z',
    home: 'M4 11l8-7 8 7|M6 9.5V20h12V9.5|M10 20v-5.5h4V20', star: 'M12 3.5l2.2 5.6 5.8.4-4.5 3.8 1.5 5.7L12 15.9 7 19l1.5-5.7L4 9.5l5.8-.4z',
    truck: 'M3 6.5h10.5v10H3z|M13.5 10h4l3.5 3.5v3h-7.5|M7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z|M17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
    hourglass: 'M7 3.5h10|M7 20.5h10|M8 3.5c0 5 8 5.5 8 8.5s-8 3.5-8 8.5|M16 3.5c0 5-8 5.5-8 8.5s8 3.5 8 8.5',
    chair: 'M7 4.5h10v8H7z|M5 12.5h14v3H5z|M7 15.5v5|M17 15.5v5',
    sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z|M12 3v2|M12 19v2|M3 12h2|M19 12h2|M5.6 5.6L7 7|M17 17l1.4 1.4|M5.6 18.4L7 17|M17 7l1.4-1.4',
    out: 'M14 4.5H6A1.5 1.5 0 0 0 4.5 6v12A1.5 1.5 0 0 0 6 19.5h8|M10 12h10|M16.5 8.5L20 12l-3.5 3.5'
  };
  ui.ICONS = Object.keys(ICONS);
  function svg(tag, attrs) { var e = document.createElementNS(SVGNS, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); return e; }
  /** icon('check', 22): decorative (aria-hidden). Put the words on the button. */
  ui.icon = function (name, size) {
    var s = svg('svg', { viewBox: '0 0 24 24', width: size || 22, height: size || 22, fill: 'none', stroke: 'currentColor', 'stroke-width': name === 'more' ? 2.6 : 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', 'class': 'tf-icon tf-icon--' + name });
    (ICONS[name] || ICONS.info).split('|').forEach(function (d) { s.appendChild(svg('path', { d: d })); });
    return s;
  };

  /* ---------------------------------------------------------------- number roll and money */
  /** Tween a number in an element. format(n) makes the text. Respects reduced motion. */
  ui.numberRoll = function (el, to, format, from, ms) {
    format = format || String;
    if (from == null) from = el._tfValue == null ? to : el._tfValue;
    el._tfValue = to;
    if (el._tfRaf) cancelAnimationFrame(el._tfRaf);
    if (from === to || ui.reduced() || !window.requestAnimationFrame) { el.textContent = format(to); return el; }
    var t0 = null, dur = ms || 480;
    el.textContent = format(from);
    function step(t) {
      if (t0 == null) t0 = t;
      var k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      el.textContent = format(Math.round(from + (to - from) * e));
      if (k < 1) el._tfRaf = requestAnimationFrame(step); else el.textContent = format(to);
    }
    el._tfRaf = requestAnimationFrame(step);
    return el;
  };
  /** A money figure. o: { key (rolls from the last value drawn with this key), short (A$800 not A$800.00), class } */
  ui.money = function (cents, o) {
    o = o || {};
    var fmt = o.short ? R.moneyShort : R.money, el = h('span.tf-num', { 'class': o['class'] });
    var from = o.key && memo['m:' + o.key] != null ? memo['m:' + o.key] : cents;
    if (o.key) memo['m:' + o.key] = cents;
    ui.numberRoll(el, cents, function (n) { return n === cents ? fmt(n) : (o.short ? R.moneyShort(Math.round(n / 100) * 100) : R.money(n)); }, from);
    el.setMoney = function (c) { cents = c; if (o.key) memo['m:' + o.key] = c; ui.numberRoll(el, c, function (n) { return n === c ? fmt(n) : (o.short ? R.moneyShort(Math.round(n / 100) * 100) : R.money(n)); }); };
    return el;
  };
  /** The one big thin figure of a screen with its one-line caption. text may be a string or a node (ui.money). */
  ui.figure = function (text, caption, o) {
    o = o || {};
    return h('div.tf-figure-wrap', null, h(o.tag || 'h1.tf-figure' + (o.small ? '.tf-figure--sm' : ''), null, text), caption ? h('p.tf-figure-cap', null, caption) : null);
  };

  /* ---------------------------------------------------------------- avatar orb and rings */
  function initials(name) { var p = String(name || '?').trim().split(/\s+/); return (p[0][0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase(); }
  /** ring({ value: 0-1, size, stroke, label, sub, second (thin inner arc 0-1), tone: 'paid'|'waiting'|'attention'|'white',
            child (node in the middle), key (animates from the last value drawn with this key), ariaLabel }) */
  ui.ring = function (o) {
    var size = o.size || 64, sw = o.stroke || Math.max(4, Math.round(size * 0.085)), r = (size - sw) / 2, c = 2 * Math.PI * r, v = clamp(o.value || 0, 0, 1);
    var el = h('div.tf-ring' + (o.tone ? '.tf-ring--' + o.tone : ''), { style: { '--size': size + 'px' }, role: 'img', 'aria-label': o.ariaLabel || ((o.title ? o.title + ', ' : '') + (o.label || Math.round(v * 100) + '%')) });
    var s = svg('svg', { viewBox: '0 0 ' + size + ' ' + size });
    s.appendChild(svg('circle', { 'class': 'tf-ring-track', cx: size / 2, cy: size / 2, r: r, 'stroke-width': sw }));
    var prev = o.key && memo['r:' + o.key] != null ? memo['r:' + o.key] : (o.key ? 0 : v);
    var val = svg('circle', { 'class': 'tf-ring-value', cx: size / 2, cy: size / 2, r: r, 'stroke-width': sw, 'stroke-dasharray': c, 'stroke-dashoffset': c * (1 - prev) });
    s.appendChild(val);
    if (v === 0 && prev === 0) val.style.opacity = 0;
    var sec = null;
    if (o.second != null) {
      var r2 = r - sw / 2 - 3.5, c2 = 2 * Math.PI * r2, p2 = o.key && memo['r2:' + o.key] != null ? memo['r2:' + o.key] : 0;
      sec = svg('circle', { 'class': 'tf-ring-second', cx: size / 2, cy: size / 2, r: r2, 'stroke-width': 2, 'stroke-dasharray': c2, 'stroke-dashoffset': c2 * (1 - p2) });
      s.appendChild(sec); sec._c = c2;
    }
    el.appendChild(s);
    el.appendChild(h('div.tf-ring-in', null, o.child || [o.label != null ? h('span.tf-ring-label' + (String(o.label).length > 6 ? '.tf-ring-label--long' : ''), null, o.label) : null, o.sub ? h('span.tf-ring-sub', null, o.sub) : null]));
    el.setValue = function (nv, n2) {
      nv = clamp(nv, 0, 1); val.style.opacity = nv === 0 ? 0 : 1; val.setAttribute('stroke-dashoffset', c * (1 - nv)); if (o.key) memo['r:' + o.key] = nv;
      if (sec && n2 != null) { sec.setAttribute('stroke-dashoffset', sec._c * (1 - clamp(n2, 0, 1))); if (o.key) memo['r2:' + o.key] = n2; }
    };
    if (prev !== v || (sec && o.second)) requestAnimationFrame(function () { requestAnimationFrame(function () { el.setValue(v, o.second); }); });
    else if (o.key) memo['r:' + o.key] = v;
    return el;
  };
  /** avatar(person, { size, ring: 0-1 or { value, second, tone }, key }): a coloured-gradient initial orb.
      person: anything with { name, hue } (a client or the artist). */
  ui.avatar = function (who, o) {
    o = o || {}; who = who || { name: '?', hue: 260 };
    var size = o.size || 44;
    var orb = h('span.tf-avatar', { style: { '--size': (o.ring != null ? size - 14 : size) + 'px', '--hue': who.hue == null ? 260 : who.hue }, 'aria-hidden': o.ring != null ? 'true' : null, role: o.ring != null ? null : 'img', 'aria-label': o.ring != null ? null : who.name }, initials(who.name));
    if (o.ring == null) return orb;
    var rg = typeof o.ring === 'object' ? o.ring : { value: o.ring };
    return ui.ring({ value: rg.value, second: rg.second, tone: rg.tone, size: size, stroke: 3.5, child: orb, key: o.key || (who.id ? 'av:' + who.id + ':' + size : null), ariaLabel: who.name + (rg.label ? ', ' + rg.label : '') });
  };

  /* ---------------------------------------------------------------- split bar */
  /** splitBar({ parts: [{ value, tone: 'accent'|'paid'|'white'|'dim'|'hatch', label, amount (text) }], legend: true, height, key }) */
  ui.splitBar = function (o) {
    var total = o.parts.reduce(function (n, p) { return n + Math.max(0, p.value); }, 0) || 1;
    var bar = h('div.tf-split-bar', { style: { '--h': (o.height || 14) + 'px' } }), el = h('div.tf-split', { role: 'img', 'aria-label': o.parts.map(function (p) { return (p.label || '') + ' ' + (p.amount || ''); }).join(', ') }, bar);
    var prev = o.key ? memo['s:' + o.key] : null, widths = o.parts.map(function (p) { return Math.max(0, p.value) / total * 100; });
    var nodes = o.parts.map(function (p, i) {
      var n = h('div.tf-split-part.tf-split-part--' + (p.tone || 'dim'), { style: { width: 'calc(' + (prev && prev[i] != null ? prev[i] : widths[i]) + '% - ' + (i < o.parts.length - 1 ? 2 : 0) + 'px)' } });
      if (!p.value && !(prev && prev[i])) n.style.display = 'none';
      bar.appendChild(n); return n;
    });
    function set(w) { nodes.forEach(function (n, i) { n.style.display = w[i] ? '' : 'none'; n.style.width = 'calc(' + w[i] + '% - ' + (i < nodes.length - 1 ? 2 : 0) + 'px)'; }); }
    if (prev && prev.join() !== widths.join()) requestAnimationFrame(function () { requestAnimationFrame(function () { set(widths); }); });
    if (o.key) memo['s:' + o.key] = widths;
    if (o.legend !== false && o.parts.some(function (p) { return p.label; })) {
      el.appendChild(h('div.tf-split-legend', null, o.parts.filter(function (p) { return p.label && (p.value > 0 || p.always); }).map(function (p) {
        return h('span', null, h('i.tf-split-key.tf-split-part--' + (p.tone || 'dim')), p.label, p.amount ? h('b', null, p.amount) : null);
      })));
    }
    el.setParts = function (vals) { var t = vals.reduce(function (n, x) { return n + Math.max(0, x); }, 0) || 1; set(vals.map(function (x) { return Math.max(0, x) / t * 100; })); };
    return el;
  };

  /* ---------------------------------------------------------------- touch fill bar: the slider is the bar
     fillBar({ value, min, max, step, label (aria-label and the left text), format(v) -> right text, onInput(v) while
               dragging, onChange(v) on release, disabled, disabledText, slim, split (hatched remainder),
               ticks: [{ value, label }], key })
     Mouse, touch and keyboard (arrows, Page Up/Down, Home, End). Returns the element with .value and .setValue(v). */
  ui.fillBar = function (o) {
    var min = o.min == null ? 0 : o.min, max = o.max == null ? 100 : o.max, step = o.step || 1, value = clamp(o.value == null ? min : o.value, min, max);
    var fmt = o.format || String;
    var el = h('div.tf-fill' + (o.slim ? '.tf-fill--slim' : '') + (o.split ? '.tf-fill--split' : ''), { role: 'slider', tabindex: o.disabled ? -1 : 0, 'aria-label': o.label || 'Amount', 'aria-valuemin': min, 'aria-valuemax': max, 'aria-disabled': o.disabled ? 'true' : null, 'data-key': o.key || null });
    if (o.split) el.appendChild(h('div.tf-fill-rest'));
    var bar = h('div.tf-fill-bar'); el.appendChild(bar);
    (o.ticks || []).forEach(function (t) { el.appendChild(h('i.tf-fill-tick', { style: { left: ((t.value - min) / (max - min) * 100) + '%' }, 'data-label': t.label || '' })); });
    var a1 = h('span'), b1 = h('span.tf-fill-val'), a2 = h('span'), b2 = h('span.tf-fill-val');
    el.appendChild(h('div.tf-fill-text', { 'aria-hidden': 'true' }, a1, b1));
    el.appendChild(h('div.tf-fill-text.tf-fill-text--on', { 'aria-hidden': 'true' }, a2, b2));
    function paint() {
      var p = (value - min) / (max - min || 1) * 100, right = o.disabled && o.disabledText ? o.disabledText : fmt(value);
      el.style.setProperty('--p', p + '%'); el.setAttribute('aria-valuenow', value); el.setAttribute('aria-valuetext', fmt(value));
      a1.textContent = a2.textContent = o.label && !o.hideLabel ? o.label : ''; b1.textContent = b2.textContent = right;
      if (o.disabled) { b1.insertBefore(ui.icon('lock', 16), b1.firstChild); b2.insertBefore(ui.icon('lock', 16), b2.firstChild); }
      if (less) { less.disabled = value <= min; more.disabled = value >= max; }
    }
    function set(v, fire) {
      v = clamp(Math.round((v - min) / step) * step + min, min, max);
      v = Math.round(v * 1000) / 1000;
      if (v === value) return false;
      value = v; el.value = v; paint(); if (fire && o.onInput) o.onInput(v);
      return true;
    }
    var less = null, more = null, out = el;
    function later() { if (o.onChange) { clearTimeout(el._kt); el._kt = setTimeout(function () { o.onChange(value); }, 350); } }
    if (o.steps && !o.disabled) {
      /* 44 px minus and plus at the ends: one step a tap, for fine control */
      less = h('button.tf-fill-step', { 'aria-label': 'Less ' + (o.label || ''), 'data-key': o.key ? o.key + ':less' : null, onclick: function () { if (set(value - step, true)) later(); } }, ui.icon('minus', 18));
      more = h('button.tf-fill-step', { 'aria-label': 'More ' + (o.label || ''), 'data-key': o.key ? o.key + ':more' : null, onclick: function () { if (set(value + step, true)) later(); } }, ui.icon('plus', 18));
      out = h('div.tf-fill-wrap', null, less, el, more);
      out.setValue = function (v) { set(v, false); };
      Object.defineProperty(out, 'value', { get: function () { return value; } });
    }
    el.value = value; el.setValue = function (v) { set(v, false); }; paint();
    if (o.disabled) return el;
    /* The value follows a sideways drag of more than 8 px that starts on the bar, by the distance dragged.
       A plain tap does nothing, so a stray touch while scrolling never changes a price. */
    var dragging = false, startV = value, moved = false, sx = 0, sy = 0;
    el.addEventListener('pointerdown', function (e) {
      if (e.button) return;
      dragging = true; moved = false; startV = value; sx = e.clientX; sy = e.clientY; hold(); el.classList.add('is-dragging');
      try { el.setPointerCapture(e.pointerId); } catch (x) { /* older engines */ }
    });
    el.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      if (!moved && Math.abs(e.clientX - sx) <= 8) return;
      if (!moved && Math.abs(e.clientY - sy) > Math.abs(e.clientX - sx)) return;
      moved = true;
      set(startV + (e.clientX - sx) / (el.getBoundingClientRect().width || 1) * (max - min), true);
    });
    function end() {
      if (!dragging) return;
      dragging = false; el.classList.remove('is-dragging');
      var changed = value !== startV;
      release();
      if (changed && o.onChange) o.onChange(value);
    }
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    el.addEventListener('keydown', function (e) {
      var d = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step, PageUp: step * 5, PageDown: -step * 5 }[e.key], v = null;
      if (d) v = value + d; else if (e.key === 'Home') v = min; else if (e.key === 'End') v = max; else return;
      e.preventDefault();
      if (set(v, true)) later();
    });
    return out;
  };

  /* ---------------------------------------------------------------- slide to confirm
     slideBar({ label: 'Slide to send', doneLabel: 'Sent', onConfirm() -> result, undo: 'Quote sent to Theo' (shows
                the 5 second Undo pill when the result has .undo), toast, danger, disabled, hint, key })
     onConfirm may return a store result. { ok: false, error } resets the bar and shows the error.
     Drag the thumb to the end, or focus it and press Enter or Space. A plain tap only nudges it. */
  ui.slideBar = function (o) {
    var thumb = h('button.tf-slide-thumb', { 'aria-label': (o.ariaLabel || o.label) + '. Press Enter to confirm', 'data-key': o.key || null, disabled: o.disabled ? true : null }, ui.icon('arrow-right', 22));
    var labelEl = slideLabel(o.label), labelTimer = null;
    var el = h('div.tf-slide' + (o.danger ? '.tf-slide--danger' : ''), { 'aria-disabled': o.disabled ? 'true' : null },
      h('div.tf-slide-fill'), h('div.tf-slide-label', { 'aria-hidden': 'true' }, labelEl), thumb,
      h('div.tf-slide-done', { 'aria-hidden': 'true' }, tick(), o.doneLabel || 'Done'));
    var wrap = o.hint ? h('div.tf-slide-wrap', null, el, h('p.tf-slide-hint', null, o.hint)) : el;
    var x = 0, max = 0, dragging = false, sx = 0, done = false, moved = false, lastX = 0, lastT = 0, speed = 0;
    function paint() { el.style.setProperty('--x', x + 'px'); el.style.setProperty('--k', max ? x / max : 0); }
    function reset() { x = 0; paint(); }
    function confirm() {
      if (done || o.disabled) return;
      done = true; max = max || (el.clientWidth - 56); x = max; paint(); el.classList.add('is-done');
      var res;
      try { res = o.onConfirm ? o.onConfirm() : null; } catch (err) { res = { ok: false, error: 'Something went wrong. Try again' }; if (window.console) console.error(err); }
      if (res && res.ok === false) {
        done = false; el.classList.remove('is-done'); reset(); el.classList.add('is-shake'); setTimeout(function () { el.classList.remove('is-shake'); }, 400);
        if (res.error && !res.quiet) ui.toast(res.error, { tone: 'attention' });
        return;
      }
      if (o.undo && res && res.undo) ui.undoPill(typeof o.undo === 'function' ? o.undo(res) : o.undo, res.undo, { ms: 8000 });
      else if (o.toast) ui.toast(typeof o.toast === 'function' ? o.toast(res) : o.toast);
      if (o.after) setTimeout(function () { o.after(res); }, ui.reduced() ? 0 : 520);
    }
    thumb.addEventListener('pointerdown', function (e) {
      if (e.button || done || o.disabled) return;
      dragging = true; moved = false; sx = e.clientX - x; max = el.clientWidth - 56; lastX = e.clientX; lastT = Date.now(); speed = 0; hold(); el.classList.add('is-dragging');
      try { thumb.setPointerCapture(e.pointerId); } catch (err) { /* older engines */ }
    });
    thumb.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var nx = clamp(e.clientX - sx, 0, max), now = Date.now(); if (Math.abs(nx - x) > 2) moved = true; x = nx; paint();
      if (now > lastT) { speed = (e.clientX - lastX) / (now - lastT); lastX = e.clientX; lastT = now; }
    });
    /* Three quarters of the way, or a quick flick to the right, confirms. A shorter slide says so; a tap only nudges. */
    function end() {
      if (!dragging) return;
      dragging = false; el.classList.remove('is-dragging'); release();
      var fling = Date.now() - lastT < 120 && speed > 0.6 && x >= max * 0.3;
      if (max && (x >= max * 0.75 || fling)) { confirm(); return; }
      var short = moved && x > 12;
      reset();
      el.classList.remove('is-nudge'); void el.offsetWidth; el.classList.add('is-nudge'); setTimeout(function () { el.classList.remove('is-nudge'); }, 560);
      if (short) {
        labelEl.textContent = 'Slide all the way across'; el.classList.add('is-short');
        clearTimeout(labelTimer); labelTimer = setTimeout(function () { el.classList.remove('is-short'); var fresh = slideLabel(o.label); labelEl.parentNode.replaceChild(fresh, labelEl); labelEl = fresh; }, 1500);
      }
    }
    thumb.addEventListener('pointerup', end); thumb.addEventListener('pointercancel', end);
    thumb.addEventListener('click', function (e) { e.preventDefault(); });
    thumb.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); confirm(); } });
    wrap.confirm = confirm; wrap.reset = function () { done = false; el.classList.remove('is-done'); reset(); };
    return wrap;
  };
  /** "Slide to" is quiet, what happens is bright: 'Slide to move to Thu 14 Jan' */
  function slideLabel(text) {
    var m = /^(Slide to )(.+)$/.exec(String(text));
    return m ? h('span', null, h('em', null, m[1]), m[2]) : h('span', null, text);
  }
  function tick() { var s = svg('svg', { viewBox: '0 0 24 24', width: 24, height: 24, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }); s.appendChild(svg('path', { d: 'M5 12.5l4.5 4.5L19 7.5' })); return s; }

  /* ---------------------------------------------------------------- small controls */
  /** button('Send', { kind: 'primary'|'white'|'quiet', big, small, block, icon, onClick, disabled, label (aria) }) */
  ui.button = function (label, o) {
    o = o || {};
    return h('button.tf-btn' + (o.kind ? '.tf-btn--' + o.kind : '') + (o.big ? '.tf-btn--big' : '') + (o.small ? '.tf-btn--small' : '') + (o.block ? '.tf-btn--block' : ''),
      { onclick: o.onClick, disabled: o.disabled ? true : null, 'aria-label': o.label || null, 'data-key': o.key || null }, o.icon ? ui.icon(o.icon, o.small ? 18 : 20) : null, label);
  };
  /** iconButton('message', 'Messages', { onClick, glass, badge: 3 }) */
  ui.iconButton = function (icon, label, o) {
    o = o || {};
    return h('button.tf-iconbtn' + (o.glass ? '.tf-iconbtn--glass' : ''), { 'aria-label': label + (o.badge ? ', ' + o.badge + ' new' : ''), onclick: o.onClick, 'data-key': o.key || null },
      typeof icon === 'string' ? ui.icon(icon, o.size || 22) : icon, o.badge ? h('span.tf-badge', { 'aria-hidden': 'true' }, o.badge) : null);
  };
  /** chip('Medium', { on, onClick, icon, sub (second line), fact (a quiet, non-interactive fact chip), disabled }) */
  ui.chip = function (label, o) {
    o = o || {};
    if (o.fact || !o.onClick) return h('span.tf-chip' + (o.fact === false ? '' : '.tf-chip--fact') + (o.on ? '.is-on' : ''), null, o.icon ? ui.icon(o.icon, 16) : null, o.tone ? h('i.tf-dot.tf-dot--' + o.tone) : null, label);
    return h('button.tf-chip' + (o.sub ? '.tf-chip--two' : ''), { 'aria-pressed': o.on ? 'true' : 'false', onclick: o.onClick, disabled: o.disabled ? true : null, 'data-key': o.key || null },
      o.icon ? ui.icon(o.icon, 16) : null, o.sub ? h('span', null, label) : label, o.sub ? h('small', null, o.sub) : null);
  };
  /** chips({ options: ['A', { value, label, sub, disabled }], value (or values with multi), multi, onChange(v), scroll, label, key })
      A pressed-button group. Updates itself, then calls onChange with the value (or the array). */
  ui.chips = function (o) {
    var el = h('div.tf-chips' + (o.scroll ? '.tf-chips--scroll' : ''), { role: 'group', 'aria-label': o.label || null });
    var sel = o.multi ? (o.values || []).slice() : o.value;
    var btns = o.options.map(function (op, i) {
      if (typeof op !== 'object') op = { value: op, label: String(op) };
      var b = ui.chip(op.label, { on: o.multi ? sel.indexOf(op.value) >= 0 : sel === op.value, sub: op.sub, icon: op.icon, disabled: op.disabled, key: o.key ? o.key + ':' + i : null, onClick: function () {
        if (o.multi) { var k = sel.indexOf(op.value); if (k >= 0) sel.splice(k, 1); else sel.push(op.value); if (o.normalise) sel = o.normalise(sel, op.value); }
        else { if (sel === op.value && !o.allowNone) return; sel = sel === op.value ? null : op.value; }
        paint(); if (o.onChange) o.onChange(o.multi ? sel.slice() : sel);
      } });
      b._v = op.value; el.appendChild(b); return b;
    });
    function paint() { btns.forEach(function (b) { b.setAttribute('aria-pressed', (o.multi ? sel.indexOf(b._v) >= 0 : sel === b._v) ? 'true' : 'false'); }); }
    return el;
  };
  /** toggle({ checked, label (aria), onChange(bool), key }): an iOS switch. Flips itself, then calls onChange. */
  ui.toggle = function (o) {
    var b = h('button.tf-switch', { role: 'switch', 'aria-checked': o.checked ? 'true' : 'false', 'aria-label': o.label, 'data-key': o.key || null, disabled: o.disabled ? true : null, onclick: function () {
      var on = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', on ? 'true' : 'false'); if (o.onChange) o.onChange(on);
    } });
    return b;
  };
  /** check({ checked, label (aria), onChange(bool), key }): a tick box. */
  ui.check = function (o) {
    var b = h('button.tf-check', { role: 'checkbox', 'aria-checked': o.checked ? 'true' : 'false', 'aria-label': o.label, 'data-key': o.key || null, onclick: function () {
      var on = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', on ? 'true' : 'false'); if (o.onChange) o.onChange(on);
    } }, h('span.tf-check-box', { 'aria-hidden': 'true' }, ui.icon('check', 18)));
    return b;
  };
  /** stepper({ value, min, max, step, label (aria), format(v), onChange(v), key }) */
  ui.stepper = function (o) {
    var v = o.value, min = o.min == null ? 1 : o.min, max = o.max == null ? 52 : o.max, step = o.step || 1, fmt = o.format || String;
    var out = h('output', { 'aria-live': 'polite' }, fmt(v));
    var less = h('button', { 'aria-label': 'Fewer ' + (o.label || ''), 'data-key': o.key ? o.key + ':less' : null, onclick: function () { go(-step); } }, ui.icon('minus', 18));
    var more = h('button', { 'aria-label': 'More ' + (o.label || ''), 'data-key': o.key ? o.key + ':more' : null, onclick: function () { go(step); } }, ui.icon('plus', 18));
    function paint() { out.textContent = fmt(v); less.disabled = v <= min; more.disabled = v >= max; }
    function go(d) { var n = clamp(v + d, min, max); if (n === v) return; v = n; paint(); if (o.onChange) o.onChange(v); }
    paint();
    return h('div.tf-stepper', { role: 'group', 'aria-label': o.label || null }, less, out, more);
  };
  /** status('paid'|'waiting'|'attention'|null, 'Deposit paid'): a dot with its words. */
  ui.status = function (tone, text) { return h('span.tf-status-line', null, h('i.tf-dot' + (tone ? '.tf-dot--' + tone : '')), text); };
  /** row({ lead (node), title, sub, trail (node or text), onClick, chevron, label }) */
  ui.row = function (o) {
    var kids = [o.lead || null, h('span.tf-row-main', null, h('span.tf-row-title', null, o.title), o.sub ? h('span.tf-row-sub', null, o.sub) : null),
      (o.trail || o.chevron) ? h('span.tf-row-trail', null, o.trail || null, o.chevron ? ui.icon('forward', 18) : null) : null];
    return o.onClick ? h('button.tf-row', { onclick: o.onClick, 'aria-label': o.label || null, 'data-key': o.key || null }, kids) : h('div.tf-row', null, kids);
  };
  /** kv('Booking fee', 'A$6.80', { total }): one money line. */
  ui.kv = function (label, value, o) { return h('div.tf-kv' + (o && o.total ? '.tf-kv--total' : ''), null, h('span', null, label), h('span', null, value)); };
  /** steps({ labels: ['Send your idea', ...], current: 1 }): the dot timeline. Dots before current are done. */
  /* One tracker everywhere: 20 px nodes, a tick when done, a halo on the current step only.
     o: { labels, current (index of the step being waited on; labels.length = all done), subs: [caption under each label],
          fresh (index that has just been reached: it pops once), label (aria) } */
  ui.steps = function (o) {
    var subs = o.subs || [];
    return h('ol.tf-steps' + (o.current >= o.labels.length ? '.is-complete' : ''), { style: 'list-style:none;margin:0;padding:0', 'aria-label': o.label || 'Progress' }, o.labels.map(function (l, i) {
      var done = i < o.current;
      return h('li.tf-step' + (done ? '.is-done' : i === o.current ? '.is-current' : '') + (o.fresh === i ? '.is-fresh' : ''), { 'aria-current': i === o.current ? 'step' : null },
        h('i', { 'aria-hidden': 'true' }, done ? ui.icon('check', 13) : null), h('span', null, l), subs[i] ? h('small', null, subs[i]) : null, h('span.tf-sr', null, done ? ', done' : i === o.current ? ', now' : ', to come'));
    }));
  };
  /** topBar({ title, back: true | fn, left: [nodes], right: [nodes], align: 'left' }) */
  ui.topBar = function (o) {
    o = o || {};
    var back = o.back ? ui.iconButton('back', 'Back', { glass: true, onClick: typeof o.back === 'function' ? o.back : function () { TF.router.back(); }, key: 'back' }) : null;
    return h('header.tf-topbar' + (o.align === 'left' ? '.tf-topbar--left' : ''), null, h('div.tf-topbar-side', null, back, o.left || null),
      o.title ? h('h2.tf-topbar-title.tf-clip', null, o.title) : h('span.tf-grow'), h('div.tf-topbar-side', { style: 'justify-content:flex-end' }, o.right || null));
  };
  ui.card = function (attrs) { return h.apply(null, ['div.tf-card'].concat([].slice.call(arguments))); };
  /** field({ label, hint, counter (text on the right of the label), tone: 'good'|'bad' }, control) */
  ui.field = function (o, control) {
    return h('label.tf-field', null, h('span.tf-label', null, h('span', null, o.label), o.counter ? h('span', { 'class': o.tone ? 'tf-hint--' + o.tone : null }, o.counter) : null), control,
      o.hint ? h('span.tf-hint' + (o.tone ? '.tf-hint--' + o.tone : ''), null, o.hint) : null);
  };
  /** input({ key (required to keep focus across re-renders), value, placeholder, type, inputmode, onInput(value), ... }) */
  ui.input = function (o) {
    var a = { 'data-key': o.key, value: o.value == null ? '' : o.value, placeholder: o.placeholder, type: o.type || 'text', inputmode: o.inputmode, maxlength: o.maxlength, autocomplete: o.autocomplete || 'off', 'aria-label': o.label,
      autocapitalize: o.autocapitalize, enterkeyhint: o.enterkeyhint, oninput: function (e) { if (o.onInput) o.onInput(e.target.value, e.target); }, onkeydown: function (e) { if (e.key === 'Enter' && o.onEnter) { e.preventDefault(); o.onEnter(e.target.value, e.target); } } };
    return o.multiline ? h('textarea.tf-textarea', (a.rows = o.rows || 3, delete a.type, a)) : h('input.tf-input', a);
  };
  /** notif({ title, body, time, app, enter }): an iOS-style notification card for previews. */
  ui.notif = function (o) {
    return h('div.tf-notif' + (o.enter ? '.is-in' : ''), null, h('span.tf-notif-icon', { 'aria-hidden': 'true' }, 'T'),
      h('div.tf-notif-main', null, h('div.tf-notif-head', null, h('span.tf-clip', null, o.title), h('time', null, o.time || 'now')), h('div.tf-notif-body', null, o.body)));
  };
  /** copyButton('Copy link', text): writes to the clipboard inside the click, shows "Copied". */
  ui.copyButton = function (label, text, o) {
    var b = ui.button(label, { small: !(o && o.big), icon: 'copy', key: o && o.key, onClick: function () {
      function done() { b.lastChild.textContent = 'Copied'; setTimeout(function () { if (b.isConnected) b.lastChild.textContent = label; }, 1800); }
      try { navigator.clipboard.writeText(typeof text === 'function' ? text() : text).then(done, done); } catch (e) { done(); }
    } });
    return b;
  };

  /* ---------------------------------------------------------------- photos */
  /** photo('hana-1', { ratio: '4 / 5', tint, eager, alt, class, radius }): a fixed-aspect box so nothing jumps. */
  ui.photo = function (id, o) {
    o = o || {};
    var p = TF.data.photo(id);
    var box = h('div.tf-photo' + (o.tint ? '.tf-photo--tint' : ''), { 'class': o['class'] || null, style: { '--ratio': o.ratio || (p ? p.w + ' / ' + p.h : '4 / 5'), borderRadius: o.radius != null ? o.radius + 'px' : null } });
    if (p) box.appendChild(ui.img(id, o));
    return box;
  };
  ui.img = function (id, o) {
    var p = TF.data.photo(id); o = o || {};
    return h('img', { src: p ? p.src : '', alt: o.alt == null ? (p ? p.shows : '') : o.alt, loading: o.eager ? 'eager' : 'lazy', decoding: 'async', draggable: 'false', style: { objectPosition: p ? p.pos : '50% 50%' } });
  };
  /** postcard({ photo, hue (when there is no photo), name, sub, tag, tagRight, mini, wide, lapsed, onClick, label, key }) */
  ui.postcard = function (o) {
    var kids = [o.photo ? ui.img(o.photo, { alt: '' }) : h('span.tf-postcard-empty', { style: { '--hue': o.hue == null ? 260 : o.hue } }, o.idea ? h('span.tf-postcard-idea', null, o.idea) : null),
      (o.tag || o.tagRight) ? h('span.tf-postcard-stamp', null, o.tag ? h('span.tf-postcard-tag', null, o.tag) : h('span'), o.tagRight ? h('span.tf-postcard-tag', null, o.tagRight) : null) : null,
      h('span.tf-postcard-cap', null, h('span.tf-postcard-name.tf-clip', { style: 'display:block' }, o.name), o.sub ? h('span.tf-postcard-sub', { style: 'display:block' }, o.sub) : null)];
    var cls = '.tf-postcard' + (o.mini ? '.tf-postcard--mini' : '') + (o.wide ? '.tf-postcard--wide' : '') + (o.lapsed ? '.is-lapsed' : '');
    return o.onClick ? h('button' + cls, { onclick: o.onClick, 'aria-label': o.label || (o.name + (o.sub ? ', ' + o.sub : '')), 'data-key': o.key || null }, kids) : h('div' + cls, null, kids);
  };
  /** sittingBlock({ sitting, client, height, onClick, sub, key }): the tattoo photo sized to the sitting, frosted
      caption (name, "2 of 4", time) and a money dot with its words for screen readers. */
  ui.sittingBlock = function (o) {
    var s = o.sitting, c = o.client || TF.sel.client(s.clientId);
    var due = s.status === 'completed' && s.paymentStatus !== 'fully_paid';
    var tone = s.status === 'pending' || due ? 'waiting' : 'paid';
    var words = s.status === 'pending' ? 'Awaiting deposit' : s.paymentStatus === 'fully_paid' ? 'Paid in full' : due ? 'Balance due' : 'Deposit paid';
    var brief = s.status === 'pending' ? 'Awaiting' : s.paymentStatus === 'fully_paid' ? 'Paid' : due ? 'Due' : 'Dep.';
    var sub = o.sub || ((s.total > 1 ? s.index + ' of ' + s.total + ', ' : '') + R.fmtTime(s.start));
    var kids = [ui.img(s.photo, { alt: '' }), h('span.tf-block-cap', null, h('span.tf-grow', null, h('span.tf-block-name.tf-clip', { style: 'display:block' }, c.first), h('span.tf-block-sub.tf-clip', { style: 'display:block' }, sub)),
      h('span.tf-block-pay', { 'aria-hidden': 'true' }, h('i.tf-dot.tf-dot--' + tone), h('span.tf-block-words', null, words), h('span.tf-block-brief', null, brief)))];
    var cls = '.tf-block' + (s.status === 'pending' ? '.is-pending' : '') + (s.status === 'completed' ? '.is-done' : '');
    var style = { '--h': (o.height || Math.max(54, Math.round(s.minutes / 60 * 40))) + 'px' };
    return o.onClick ? h('button' + cls, { style: style, onclick: o.onClick, 'data-key': o.key || 'block:' + s.id, 'aria-label': c.name + ', ' + s.serviceName + ', ' + R.fmtDateTime(s.start) + ', ' + words }, kids) : h('div' + cls, { style: style }, kids);
  };

  /* ---------------------------------------------------------------- toast and the Undo pill */
  var toastTimer = null;
  function toastLayer() { return document.getElementById('toasts'); }
  function dropToast() {
    clearTimeout(toastTimer);
    var l = toastLayer(); if (!l) return;
    document.body.classList.remove('has-toast');
    [].slice.call(l.children).forEach(function (t) { t.classList.add('is-out'); setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 300); });
  }
  /** toast('Saved', { ms, tone: 'paid'|'attention', icon }) */
  ui.toast = function (text, o) {
    o = o || {}; dropToast();
    var l = toastLayer(); if (!l) return null;
    var t = h('div.tf-toast', { role: 'status' }, o.tone ? h('i.tf-dot.tf-dot--' + o.tone) : (o.icon ? ui.icon(o.icon, 18) : null), h('span', null, text));
    l.appendChild(t); document.body.classList.add('has-toast'); toastTimer = setTimeout(dropToast, o.ms || 2800);
    return t;
  };
  /** undoPill('Quote sent to Theo', undoFn, { ms: 5000, undone: 'Quote taken back' }): the 5 second Undo. */
  ui.undoPill = function (text, undoFn, o) {
    o = o || {}; dropToast();
    var l = toastLayer(); if (!l) return null;
    var ms = o.ms || 5000;
    var ring = svg('svg', { viewBox: '0 0 18 18', width: 18, height: 18, 'aria-hidden': 'true' }); ring.appendChild(svg('circle', { cx: 9, cy: 9, r: 7 }));
    var btn = h('button.tf-toast-undo', { style: { '--undo-ms': ms + 'ms' }, onclick: function () {
      dropToast(); var r = undoFn && undoFn();
      ui.toast(r && r.ok === false ? r.error : (o.undone || 'Undone'));
    } }, ring, 'Undo');
    var t = h('div.tf-toast.tf-toast--undo', { role: 'status' }, h('i.tf-dot.tf-dot--paid'), h('span', null, text), btn);
    /* the countdown waits while a finger rests on the pill */
    var left = ms, since = Date.now();
    function pause() { if (!t.classList.contains('is-held')) { t.classList.add('is-held'); left = Math.max(600, left - (Date.now() - since)); clearTimeout(toastTimer); } }
    function resume() { if (t.classList.contains('is-held')) { t.classList.remove('is-held'); since = Date.now(); clearTimeout(toastTimer); toastTimer = setTimeout(dropToast, left); } }
    t.addEventListener('pointerdown', pause); t.addEventListener('pointerup', resume); t.addEventListener('pointercancel', resume); t.addEventListener('pointerleave', resume);
    l.appendChild(t); document.body.classList.add('has-toast'); toastTimer = setTimeout(dropToast, ms);
    return t;
  };

  /* ---------------------------------------------------------------- sheet: spring, grabber, drag to close, focus trap
     ui.sheet.open({ title, tall, bare (no title row), label (aria), className, render(body, handle), onClose(result) })
       -> handle { el, body, close(result), setTitle(text), rerender() }
     Closes by dragging the head down, tapping the scrim, Escape or the close button. Focus is trapped and returned. */
  var stack = [];
  var FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
  ui.sheet = {
    stack: stack,
    top: function () { return stack[stack.length - 1] || null; },
    open: function (o) {
      var root = document.getElementById('sheets'), last = document.activeElement, closed = false;
      var body = h('div.tf-sheet-body'), titleEl = h('h2.tf-sheet-title', { id: 'sheet-title-' + Date.now() }, o.title || '');
      var closeBtn = ui.iconButton('close', 'Close', { onClick: function () { handle.close(); } }); closeBtn.classList.add('tf-sheet-close');
      var head = h('div.tf-sheet-head' + (o.bare || !o.title ? '.tf-sheet-head--bare' : ''), null, h('span.tf-grabber', { 'aria-hidden': 'true' }), o.bare || !o.title ? null : titleEl, closeBtn);
      var sheet = h('div.tf-sheet' + (o.tall ? '.tf-sheet--tall' : ''), { role: 'dialog', 'aria-modal': 'true', tabindex: '-1', 'class': o.className || null }, head, body);
      if (o.title && !o.bare) sheet.setAttribute('aria-labelledby', titleEl.id); else sheet.setAttribute('aria-label', o.label || o.title || 'Sheet');
      var scrim = h('div.tf-scrim', { onclick: function () { handle.close(); } });
      var layer = h('div.tf-sheet-layer', null, scrim, sheet);
      var handle = { el: sheet, layer: layer, body: body, name: o.name || null, params: o.params || null,
        setTitle: function (t) { titleEl.textContent = t; },
        rerender: function () { if (o.render) { var y = body.scrollTop; ui.clear(body); o.render(body, handle); body.scrollTop = y; } },
        close: function (result) {
          if (closed) return; closed = true;
          var i = stack.indexOf(handle); if (i >= 0) stack.splice(i, 1);
          layer.classList.remove('is-open'); layer.style.pointerEvents = 'none';
          setTimeout(function () { if (layer.parentNode) layer.parentNode.removeChild(layer); }, ui.reduced() ? 0 : 380);
          if (last && last.isConnected && last.focus) { try { last.focus({ preventScroll: true }); } catch (e) { /* gone */ } }
          if (o.onClose) o.onClose(result);
        } };
      root.appendChild(layer); stack.push(handle);
      if (o.render) o.render(body, handle);
      void sheet.offsetHeight; layer.classList.add('is-open');
      setTimeout(function () { if (!closed && !sheet.contains(document.activeElement)) { try { sheet.focus({ preventScroll: true }); } catch (e) { sheet.focus(); } } }, 30);
      sheet.addEventListener('keydown', function (e) {
        if (e.key !== 'Tab') return;
        var f = [].slice.call(sheet.querySelectorAll(FOCUSABLE)).filter(function (n) { return n.offsetParent !== null; });
        if (!f.length) { e.preventDefault(); return; }
        var first = f[0], lastEl = f[f.length - 1], act = document.activeElement;
        if (e.shiftKey && (act === first || act === sheet)) { e.preventDefault(); lastEl.focus(); }
        else if (!e.shiftKey && act === lastEl) { e.preventDefault(); first.focus(); }
      });
      /* drag the head down to close */
      var sy = 0, dy = 0, drag = false, t0 = 0;
      head.addEventListener('pointerdown', function (e) {
        if (e.button || (e.target.closest && e.target.closest('button'))) return;
        drag = true; sy = e.clientY; dy = 0; t0 = Date.now(); hold(); layer.classList.add('is-dragging');
        try { head.setPointerCapture(e.pointerId); } catch (err) { /* older engines */ }
      });
      head.addEventListener('pointermove', function (e) { if (!drag) return; dy = Math.max(0, e.clientY - sy); sheet.style.setProperty('--drag', dy + 'px'); scrim.style.opacity = Math.max(.2, 1 - dy / 500); });
      function end() {
        if (!drag) return; drag = false; layer.classList.remove('is-dragging'); release(); scrim.style.opacity = '';
        var v = dy / Math.max(1, Date.now() - t0);
        if (dy > 110 || (dy > 30 && v > 0.55)) { sheet.style.removeProperty('--drag'); handle.close(); } else sheet.style.setProperty('--drag', '0px');
      }
      head.addEventListener('pointerup', end); head.addEventListener('pointercancel', end);
      return handle;
    },
    closeAll: function () { stack.slice().reverse().forEach(function (s) { s.close(); }); }
  };
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && stack.length) { e.preventDefault(); stack[stack.length - 1].close(); }
  });
  /* keep keyboard focus inside the top sheet */
  document.addEventListener('focusin', function (e) {
    var top = stack[stack.length - 1];
    if (top && !top.layer.contains(e.target) && !(e.target.closest && e.target.closest('.tf-toasts, .tf-demo'))) { try { top.el.focus({ preventScroll: true }); } catch (err) { /* ignore */ } }
  });
  /* a form never submits */
  document.addEventListener('submit', function (e) { e.preventDefault(); });

  /** A titled glass card used by screens that are not built yet and by simple notices. */
  ui.notice = function (title, text, kids) { return h('div.tf-card', null, h('div.tf-stack', null, h('h2.tf-h', null, title), text ? h('p.tf-sub', null, text) : null, kids || null)); };
})();
