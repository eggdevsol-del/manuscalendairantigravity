/* Tattoi Flow: screen and sheet registries, hash routing, re-rendering, the ?shot debug entry and boot.
   See CONTRACT.md for how a screen and a sheet register and re-render. */
(function () {
  'use strict';
  var TF = window.TF = window.TF || {};
  var ui = TF.ui, h = ui.h, R = TF.rules;
  var screens = {}, sheets = {}, open = [];            // open: registered sheets currently showing
  var current = null;                                  // { name, params, el, def, local, hash }
  var history = [], memParams = {}, scrollMem = {}, pending = false, shotMode = false, booted = false;

  TF.screens = {
    /** register('home', { roles: ['artist'], render(el, params, ctx), onState?(state, el, ctx), onLeave?(el, ctx) }) */
    register: function (name, def) { def.name = name; def.roles = def.roles || ['artist', 'client']; screens[name] = def; if (booted) schedule(); },
    get: function (name) { return screens[name]; }, all: function () { return Object.keys(screens); }
  };
  TF.sheets = {
    /** register('quote', { title: string | fn(params), tall, bare, render(el, params, ctx), onState?(state, el, ctx), onClose?(result, params) }) */
    register: function (name, def) { def.name = name; sheets[name] = def; },
    get: function (name) { return sheets[name]; }, all: function () { return Object.keys(sheets); },
    /** open('quote', { requestId }) from anywhere. Returns { close(result), rerender(), params, local }. */
    open: function (name, params) {
      var def = sheets[name]; params = params || {};
      if (!def) { if (window.console) console.error('No sheet called ' + name); return null; }
      var entry = { name: name, def: def, params: params, local: {}, handle: null };
      var ctx = sheetCtx(entry);
      entry.handle = ui.sheet.open({ name: name, params: params, title: typeof def.title === 'function' ? def.title(params) : def.title, tall: def.tall, bare: def.bare, label: def.label || name,
        className: 'tf-sheet--' + name, render: function (body) { def.render(body, params, ctx); },
        onClose: function (result) { open = open.filter(function (e) { return e !== entry; }); if (def.onClose) def.onClose(result, params); if (params.onClose) params.onClose(result); } });
      open.push(entry); entry.drawn = true;
      return ctx;
    },
    /** close() the top sheet, or close('quote') a named one. */
    close: function (name, result) {
      var e = name ? open.filter(function (x) { return x.name === name; }).pop() : open[open.length - 1];
      if (e) e.handle.close(result); else if (!name && ui.sheet.top()) ui.sheet.top().close(result);
    },
    closeAll: function () { ui.sheet.closeAll(); open = []; },
    isOpen: function (name) { return open.some(function (e) { return e.name === name; }); },
    top: function () { var e = open[open.length - 1]; return e ? e.name : null; }
  };
  function sheetCtx(entry) {
    return { name: entry.name, params: entry.params, local: entry.local, state: TF.store.get(),
      close: function (result) { entry.handle.close(result); },
      setTitle: function (t) { entry.handle.setTitle(t); },
      rerender: function () { renderSheet(entry); } };
  }

  /* ---------------------------------------------------------------- routes */
  function defaultRoute() { return TF.sel.role() === 'artist' ? 'home' : (TF.sel.me() ? 'my-booking' : 'artist-page'); }
  /** '#thread-hana' -> { name: 'thread', params: { id: 'hana' } }. The longest registered name wins. */
  function parse(hash) {
    var raw = String(hash || '').replace(/^#/, '').replace(/[^a-zA-Z0-9-]/g, '');
    if (!raw) return null;
    var parts = raw.split('-');
    for (var n = parts.length; n > 0; n--) {
      var name = parts.slice(0, n).join('-'), rest = parts.slice(n).join('-');
      if (screens[name]) return { name: name, params: rest ? { id: rest } : {}, hash: raw };
      if (sheets[name]) return { name: defaultRoute(), params: {}, hash: raw, sheet: name, sheetParams: rest ? { id: rest } : {} };
    }
    return null;
  }
  var router = TF.router = {
    /** go('thread-hana') or go('calendar', { pick: {...} }). Extra params are kept in memory for that route. */
    go: function (route, params, o) {
      route = String(route).replace(/^#/, '');
      if (params) memParams[route] = params; else delete memParams[route];
      if (location.hash === '#' + route) { show(true); return; }
      if (o && o.replace) { try { window.history.replaceState(null, '', '#' + route); } catch (e) { location.hash = route; return; } show(true); }
      else location.hash = route;
    },
    /** Back to the previous screen, or to this persona's home when there is none. */
    back: function () {
      if (TF.sheets.top() || ui.sheet.top()) { TF.sheets.close(); return; }
      if (history.length > 1) window.history.back(); else router.go(defaultRoute(), null, { replace: true });
    },
    home: function () { router.go(defaultRoute()); },
    current: function () { return current ? { name: current.name, params: current.params } : null; },
    defaultRoute: defaultRoute,
    /** Draw again now (screens normally just let the store do it). */
    refresh: function () { schedule(); },
    isShot: function () { return shotMode; }
  };

  function screenCtx(c) {
    return { name: c.name, params: c.params, local: c.local, state: TF.store.get(), rerender: function () { renderScreen(false); } };
  }
  function keep(el) {
    var act = document.activeElement, s = { top: el.scrollTop, sub: [], key: null };
    [].forEach.call(el.querySelectorAll('[data-keep-scroll]'), function (n) { s.sub.push([n.getAttribute('data-keep-scroll'), n.scrollLeft, n.scrollTop]); });
    if (act && el.contains(act) && act.getAttribute) {
      s.key = act.getAttribute('data-key');
      if (s.key && (act.tagName === 'INPUT' || act.tagName === 'TEXTAREA')) { try { s.sel = [act.selectionStart, act.selectionEnd]; } catch (e) { s.sel = null; } }
    }
    return s;
  }
  function restore(el, s) {
    el.scrollTop = s.top;
    s.sub.forEach(function (x) { var n = el.querySelector('[data-keep-scroll="' + x[0] + '"]'); if (n) { n.scrollLeft = x[1]; n.scrollTop = x[2]; } });
    if (s.key) {
      var n = el.querySelector('[data-key="' + String(s.key).replace(/"/g, '') + '"]');
      if (n && n.focus) { try { n.focus({ preventScroll: true }); if (s.sel && n.setSelectionRange) n.setSelectionRange(s.sel[0], s.sel[1]); } catch (e) { /* not selectable */ } }
    }
  }
  function renderScreen(fresh) {
    if (!current) return;
    var c = current, ctx = screenCtx(c);
    if (!fresh && c.def.onState) { c.def.onState(TF.store.get(), c.el, ctx); return; }
    var s = fresh ? null : keep(c.el);
    ui.clear(c.el);
    c.def.render(c.el, c.params, ctx);
    if (s) restore(c.el, s);
  }
  function renderSheet(entry) {
    var body = entry.handle.body, ctx = sheetCtx(entry);
    if (!body.isConnected) return;
    if (entry.def.onState && entry.drawn) { entry.def.onState(TF.store.get(), body, ctx); return; }
    var s = keep(body);
    ui.clear(body); entry.def.render(body, entry.params, ctx); restore(body, s);
    if (typeof entry.def.title === 'function') entry.handle.setTitle(entry.def.title(entry.params));
  }
  function show(force) {
    if (!TF.store.get()) return;
    var r = parse(location.hash);
    if (!r || screens[r.name].roles.indexOf(TF.sel.role()) < 0) {
      var d = defaultRoute();
      if (!screens[d]) return;
      try { window.history.replaceState(null, '', '#' + d); } catch (e) { /* file:// in some engines */ }
      r = { name: d, params: {}, hash: d };
    }
    var params = {}, extra = memParams[r.hash] || {}, k;
    for (k in r.params) params[k] = r.params[k];
    for (k in extra) params[k] = extra[k];
    if (current && current.hash === r.hash && !force) { renderScreen(false); return; }
    var back = history.length > 1 && history[history.length - 2] === r.hash;
    if (back) history.pop(); else if (history[history.length - 1] !== r.hash) history.push(r.hash);
    var app = document.getElementById('app'), old = current;
    if (old) scrollMem[old.hash] = old.el.scrollTop;
    var el = h('section.tf-screen.tf-screen--' + r.name, { 'data-screen': r.name, 'aria-label': r.name });
    current = { name: r.name, params: params, el: el, def: screens[r.name], local: {}, hash: r.hash };
    if (old) {
      if (old.def.onLeave) old.def.onLeave(old.el, screenCtx(old));
      if (shotMode || ui.reduced()) app.removeChild(old.el);
      else { old.el.classList.add('is-leaving'); if (back) old.el.classList.add('is-back'); old.el.setAttribute('aria-hidden', 'true'); setTimeout(function () { if (old.el.parentNode) old.el.parentNode.removeChild(old.el); }, 330); }
      if (!shotMode) { el.classList.add('is-entering'); if (back) el.classList.add('is-back'); setTimeout(function () { el.classList.remove('is-entering', 'is-back'); }, 460); }
    }
    /* the Demo pill hides while the screen is scrolled, so it never covers content, and is back at the top */
    var lastY = 0;
    el.addEventListener('scroll', function () {
      var y = el.scrollTop, d = y - lastY;
      document.body.classList.toggle('is-scrolled', y > 20);
      lastY = y;
    }, { passive: true });
    document.body.classList.remove('is-scrolled');
    app.appendChild(el);
    renderScreen(true);
    /* coming back, a screen opens where it was left (screens that place their own scroll keep theirs) */
    if (back && scrollMem[r.hash] > 0 && r.name !== 'calendar' && el.scrollTop === 0) { el.scrollTop = scrollMem[r.hash]; lastY = el.scrollTop; if (lastY > 20) document.body.classList.add('is-scrolled'); }
    if (r.sheet && !TF.sheets.isOpen(r.sheet)) TF.sheets.open(r.sheet, r.sheetParams);
  }
  function chrome() {
    var st = TF.store.get();
    if (document.body.getAttribute('data-wall') !== st.artist.wallpaper) document.body.setAttribute('data-wall', st.artist.wallpaper);
    document.body.setAttribute('data-persona', st.persona);
    var t = document.getElementById('status-time'); if (t) t.textContent = R.fmtTime(TF.now()).replace(/ (am|pm)$/, '');
  }
  function schedule() {
    if (pending) return; pending = true;
    var run = function () { ui.onIdle(function () { pending = false; chrome(); renderScreen(false); open.slice().forEach(function (e) { renderSheet(e); e.drawn = true; }); }); };
    if (window.requestAnimationFrame && !document.hidden) requestAnimationFrame(run); else setTimeout(run, 16);
  }

  /* ---------------------------------------------------------------- ?shot=<route>&sheet=<name>&persona=<p>&clock=<chip>&params=k:v,k:v&wall=<w>&scene=<s>
     For local testing only. Starts from fresh sample data and saves nothing. */
  var SCENES = {
    arrived: function (st) { TF.store.act('demo.clock', { chip: 'chair' }); },
    finished: function (st) { TF.store.act('demo.clock', { chip: 'over' }); TF.store.act('sitting.finish', { sittingId: st.story.hanaSittingId }); TF.store.flush(); },
    paid: function (st) { SCENES.finished(st); TF.store.act('pay.balance', { sittingId: st.story.hanaSittingId }); },
    requested: function (st) { TF.store.act('demo.persona', { persona: 'visitor' }); TF.store.act('request.send', { name: 'Sam Lee', email: 'sam@example.com', dob: '1996-03-04', terms: true, idea: 'A small fern wrapping my wrist, fine line.', size: 'Small', when: 'Within a month', photos: ['rory-6', 'rory-7'], placement: 'Forearm' }); },
    quoted: function (st) { SCENES.requested(st); var pc = TF.sel.postcards()[0], slot = TF.sel.freeSlots({ minutes: pc.service.minutes, limit: 1 })[0]; TF.store.act('quote.send', { requestId: pc.request.id, serviceId: pc.service.id, starts: [slot.start] }); },
    booked: function (st) { SCENES.quoted(st); TF.store.act('pay.deposit', { planId: TF.sel.clientStage().plan.id }); },
    theopaid: function (st) { TF.store.act('pay.deposit', { planId: st.story.theoPlanId }); },
    offered: function (st) { var f = TF.sel.fillDay(R.fromKey(st.story.fillDayKey)); TF.store.act('offer.waitlist', { start: f.blocks[f.blocks.length - 1].start }); },
    filled: function (st) { SCENES.offered(st); TF.store.flush(); },
    moveasked: function (st) { var s = TF.sel.planSittings(TF.sel.sitting(st.story.hanaSittingId).planId)[2]; TF.store.act('move.ask', { sittingId: s.id, start: TF.sel.moveAsk(s.id).slots[1].start }); },
    pro: function () { TF.store.act('settings.plan', { plan: 'pro' }); },
    lapsed: function (st) { TF.store.act('demo.clock', { chip: 'tomorrow' }); st.clock.offset += Math.max(0, TF.sel.plan(st.story.theoPlanId).lapsesAt - TF.now()) + 3600000; TF.store.heartbeat(); },
    ordered: function () { TF.store.act('supplies.reorder'); }
  };
  function token(v, st) {
    var map = { $hana: st.story.hanaSittingId, $kenji: st.story.kenjiSittingId, $theoPlan: st.story.theoPlanId, $inesPlan: st.story.inesPlanId, $fillDay: st.story.fillDayKey, $fillSitting: st.story.fillSittingId, $today: st.seedDay };
    if (map[v] != null) return map[v];
    if (v === 'true') return true; if (v === 'false') return false;
    return /^-?\d+(\.\d+)?$/.test(v) ? +v : v;
  }
  function query() {
    var q = {}; String(location.search || '').replace(/^\?/, '').split('&').forEach(function (p) { if (!p) return; var i = p.indexOf('='); q[decodeURIComponent(i < 0 ? p : p.slice(0, i))] = i < 0 ? '' : decodeURIComponent(p.slice(i + 1).replace(/\+/g, ' ')); });
    return q;
  }
  function parseParams(s, st) { var o = {}; String(s || '').split(',').forEach(function (kv) { if (!kv) return; var i = kv.indexOf(':'); if (i > 0) o[kv.slice(0, i)] = token(kv.slice(i + 1), st); }); return o; }

  function fitPhone() {
    var s = Math.min(1, (window.innerHeight - 28) / 884, window.innerWidth >= 760 ? (window.innerWidth - 380) / 420 : 1);
    document.documentElement.style.setProperty('--phone-scale', window.innerWidth >= 760 ? Math.max(.5, s).toFixed(3) : '1');
  }

  TF.boot = function () {
    if (booted) return; booted = true;
    var q = query(), shot = q.shot != null || q.sheet != null || q.scene != null;
    shotMode = shot;
    if (shot) { TF.store.volatile = true; document.body.classList.add('tf-shot'); }
    if (shot && +q.w > 0) { document.body.classList.add('tf-shot-w'); document.body.style.setProperty('--shot-w', (+q.w) + 'px'); }
    var st = TF.store.init({ fresh: shot || q.fresh != null });
    if (shot) {
      if (q.persona) TF.store.act('demo.persona', { persona: q.persona });
      if (q.clock) TF.store.act('demo.clock', { chip: q.clock });
      if (q.plan) TF.store.act('settings.plan', { plan: q.plan });
      if (q.scene) q.scene.split(',').forEach(function (s) { if (SCENES[s]) SCENES[s](TF.store.get()); });
      if (q.persona && q.scene) TF.store.act('demo.persona', { persona: q.persona });
      if (q.wall) TF.store.act('settings.wallpaper', { wallpaper: q.wall });
      st = TF.store.get();
      var route = q.shot || (location.hash ? location.hash.slice(1) : defaultRoute());
      if (q.params && !q.sheet) memParams[route] = parseParams(q.params, st);
      try { window.history.replaceState(null, '', location.pathname + location.search + '#' + route); } catch (e) { location.hash = route; }
    }
    fitPhone(); window.addEventListener('resize', fitPhone);
    chrome();
    TF.store.subscribe(function (state, info) {
      if (info.action === 'demo.persona' || info.action === 'demo.reset') { TF.sheets.closeAll(); history = []; memParams = {}; scrollMem = {}; chrome(); router.go(defaultRoute(), null, { replace: true }); return; }
      schedule();
    });
    window.addEventListener('hashchange', function () { TF.sheets.closeAll(); show(); });
    if (TF.demo && TF.demo.mount) TF.demo.mount();
    show(true);
    if (shot && q.sheet) TF.sheets.open(q.sheet, parseParams(q.params, st));
    if (shot && q.demo != null && TF.demo) TF.demo.open();
  };
  router.SCENES = Object.keys(SCENES);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { TF.boot(); }); else setTimeout(function () { TF.boot(); }, 0);
})();
