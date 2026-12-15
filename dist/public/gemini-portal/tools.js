/* =========================================================================
   Key tools - bulk redeem, key checker and Merge into a new key (KS2).
   Loaded on first use together with tools-i18n.js and tools.css.
   Interface (contract features_v1 section 8):
     window.KeyTools.mount(el, opts)   el: an empty tab panel; idempotent per el
     window.KeyTools.show(mode)        'bulk' | 'merge' became visible
     window.KeyTools.relang()          the language changed
   Rules kept here:
   - strict CSP: no inline styles or handlers; every value reaches the DOM
     through textContent / createElement (no HTML injection);
   - passwords, 2FA keys and backup codes live only in the Accounts box and,
     for rows that come back unsent, in an in-memory Map for at most 10
     minutes. They are never written to storage, URLs, logs or exports;
   - CD keys are never stored; sessionStorage 'gem_batch' keeps batch id,
     row, key hint, email and order id only.
   ========================================================================= */
(function () {
  'use strict';
  if (window.KeyTools) return;

  /* ------------------------------ constants ------------------------------ */
  /* The CD key's shape (KS2: the activation service's keys): "G3M-" then letters, digits and dashes - as app.js
     KEY_SHAPE. Every key is normalised first (normKey: trimmed, no whitespace anywhere, NEVER upper-cased: the keys
     may tell the cases apart) and must have this shape before ANY request carries it (keys/check, keys/merge,
     orders/batch), so a key that cannot be real costs no request. The server checks the full format again and
     answers 400 bad_key, which is shown the same way. */
  var KEY_SHAPE = /^(?:G3M|YH)-[A-Z0-9_]{1,}(?:-[A-Z0-9_]{1,}){0,20}$/i;
  function keyOk(k) { return k.length <= 120 && KEY_SHAPE.test(k); }
  var EMAIL_RE = /^[^\s@]{1,128}@[^\s@]{1,125}\.[^\s@]{2,}$/;
  var TOTP_RE = /^[A-Za-z2-7]{16,64}$/;   // an authenticator key is base32 (A-Z, 2-7, any case): the server refuses others
  var MAX_ROWS = 200, MAX_BATCH_KEYS = 200, MAX_MERGE = 100, MAX_CHECK = 200, CHUNK = 10;   // KS2: keys/merge takes 2-100, a batch 200 keys
  var CHECK_CHUNK = 100;                // keys per POST /api/v1/keys/check (KS2: the server asks the service about 100 in ONE call)
  var FILE_MAX = 256 * 1024;
  var CRED_TTL = 10 * 60 * 1000;        // credentials of unsent rows, memory only
  var KEY_TTL = 5 * 60 * 1000;          // a key check is reused this long for the preview
  var BATCH_TTL = 2 * 3600 * 1000;      // the server keeps a batch 2 h
  var IDEM_TTL = 14 * 60 * 1000;        // the server honours a client id 15 min
  var SS_BATCH = (function () {
    var p = String(location.pathname || '').replace(/\/+$/, '');
    var m = /^\/service-activation-gemini-com-(.+)$/i.exec(p) || /^\/service-activation-gemini-com\/([^/]+)$/i.exec(p);
    return m ? ('gem_batch_link_' + m[1].toLowerCase()) : 'gem_batch';
  })();
  /* live order states (POST /api/v1/orders/status). Bulk orders are full activations: they are done
     when 'activated'. 'link_ready' only ends a link-only order; on a full activation it is a step on
     the way, so it keeps being followed. No result link is ever read or shown. */
  var LIVE_BAD = { failed: 1, sub_failed: 1, bad_login: 1, cancelled: 1, verify: 1 };
  function liveOk(L) { return !!L && (L.state === 'activated' || (L.state === 'link_ready' && L.kind === 'link')); }
  function liveEnded(L) { return !!L && (liveOk(L) || !!LIVE_BAD[L.state] || L.state === 'unknown'); }   // (unknown: Live tasks looks again slowly)
  var PLURAL = { en: ['one', 'other'], ru: ['one', 'few', 'many', 'other'], ar: ['zero', 'one', 'two', 'few', 'many', 'other'] };

  /* ------------------------------ context -------------------------------- */
  var CTX = null;   // the latest opts: every mount shares app.js's helpers

  function T(k, v) {
    try { var s = CTX && CTX.t ? CTX.t(k, v) : k; return s == null ? k : String(s); } catch (e) { return k; }
  }
  function LANG() {
    try { return (CTX && CTX.lang && CTX.lang()) || document.documentElement.lang || 'en'; } catch (e) { return 'en'; }
  }
  /* plural strings hold their forms separated by "¦" in CLDR order (en: one|other,
     ru: one|few|many|other, ar: zero|one|two|few|many|other); vi/zh/id have one form */
  var pluralRules = {};                 // one Intl.PluralRules per language (building one per string cost ~0.3 ms at 4x CPU)
  function pickForm(s, n) {
    if (s.indexOf('¦') < 0) return s;
    var forms = s.split('¦'), lang = LANG(), cats = PLURAL[lang];
    if (!cats) return forms[forms.length - 1].trim();
    var cat = 'other';
    try { cat = (pluralRules[lang] || (pluralRules[lang] = new Intl.PluralRules(lang))).select(Number(n)); } catch (e) { /* old engine */ }
    var i = cats.indexOf(cat);
    return forms[i >= 0 && i < forms.length ? i : forms.length - 1].trim();
  }
  function TP(k, n, v) {
    var vars = { n: fmtN(n) };
    if (v) for (var x in v) vars[x] = v[x];
    return pickForm(T(k, vars), n);
  }
  /* a translated template as DOM: {name} placeholders become isolated spans
     (hints, emails, numbers keep their own direction inside Arabic text) */
  function tmpl(k, parts, n) {
    var raw = T(k);
    if (n != null) raw = pickForm(raw, n);
    var frag = document.createDocumentFragment();
    raw.split(/(\{\w+\})/).forEach(function (seg) {
      var m = /^\{(\w+)\}$/.exec(seg);
      if (!m) { if (seg) frag.appendChild(document.createTextNode(seg)); return; }
      var v = parts && parts[m[1]];
      if (v == null) return;
      if (v.nodeType) frag.appendChild(v);
      else frag.appendChild(h('bdi', { class: 'kt-v', text: String(v) }));
    });
    return frag;
  }
  function toast(kind, title, sub) { try { if (CTX && CTX.toast) CTX.toast(kind, title, sub || ''); } catch (e) { /* ignore */ } }

  /* app.js JSON fetch -> {status, data}. Thrown errors are folded into the same shape;
     status 0 means the request may not have reached the server. */
  function call(method, path, body, bg, extra) {
    var p, o = bg ? { bg: true } : {};
    if (extra) for (var x in extra) o[x] = extra[x];
    try { p = Promise.resolve(CTX.api(method, path, body == null ? null : body, o)); }
    catch (e) { p = Promise.reject(e); }
    return p.then(function (r) {
      if (!r || typeof r !== 'object') return { status: 0, data: { error: 'network' } };
      if (typeof r.status === 'number') return { status: r.status, data: r.data && typeof r.data === 'object' ? r.data : {}, ours: !!r.ours };
      return { status: 200, data: r };
    }, function (e) {
      if (e && typeof e.status === 'number' && e.status > 0) {
        var d = { error: e.code || 'bad_request' };
        if (e.data && typeof e.data === 'object') for (var x in e.data) d[x] = e.data[x];
        return { status: e.status, data: d };
      }
      return { status: 0, data: { error: 'network' } };
    });
  }

  /* ------------------------------ small utils ----------------------------- */
  var now = function () { return Date.now(); };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var num = function (v) { var x = Number(v); return isFinite(x) ? x : 0; };
  function fmtN(n) {
    var x = Number(n);
    if (!isFinite(x)) return String(n == null ? '' : n);
    return Number.isInteger(x) ? String(x) : String(Math.round(x * 10) / 10);
  }
  /* the key as the page shows it (KS2 - as app.js hintOf): the part after "G3M-" (the same for every key), its
     first 4 + "…" + its last 4, as typed; any other shape first 4 … last 4. Display only - this module never compares
     a hint (merge results are matched by their index; app.js compares the server's form with hintIs). */
  function hintOf(key) {
    var k = String(key || '').replace(/\s+/g, ''), b = /^(?:G3M|YH)-/i.test(k) && k.length > 12 ? k.replace(/^(?:G3M|YH)-/i, '') : k;
    return b ? b.slice(0, 4) + '…' + b.slice(-4) : '';
  }
  /* a key line: whitespace removed anywhere, a pasted page link (#cdk=KEY) reduced to the key, as typed (KS2: never
     upper-cased - the keys may tell the cases apart; key boxes are no longer upper-cased while typing either). The
     dashes a chat app or a word processor puts in place of "-" (U+2010-2015, U+2212) count as "-", and invisible
     zero-width characters picked up with a copy are dropped. A key with any other non-ASCII character is left as
     typed so it fails the shape (the server refuses those too). */
  function normKey(s) {
    var v = String(s || '').trim().replace(/[‐-―−]/g, '-').replace(/[​-‍⁠]/g, '');
    var m = /[#&?]cdk=([A-Za-z0-9-]{6,120})/i.exec(v);
    if (m) v = m[1];
    else {
      var pm = /\/service-activation-gemini-com[-/]([A-Za-z0-9-]{4,120})/i.exec(v);
      if (pm) v = pm[1];
    }
    return v.replace(/\s+/g, '');
  }
  function uid() {
    try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (e) { /* not a secure context */ }
    var b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return Array.prototype.map.call(b, function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
  }
  function fmtWait(s) {
    s = Math.max(1, Math.ceil(num(s)));
    return s < 90 ? T('kt_sec', { n: s }) : T('kt_min', { n: Math.ceil(s / 60) });
  }
  function stamp() {
    var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }
  function clock(ts) {
    var d = new Date(ts), p = function (n) { return (n < 10 ? '0' : '') + n; };
    return p(d.getHours()) + ':' + p(d.getMinutes());
  }
  var ss = {
    get: function (k) { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch (e) { return null; } },
    set: function (k, v) { try { if (v == null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* blocked */ } },
  };
  var HAS_PICKER = (function () {
    try {
      if (!window.FileReader) return false;
      if (/(Android (1\.|2\.[01]))|(Windows Phone (OS 7|8\.0))|XBLWP|ZuneWP|w(eb)?OSBrowser|webOS|Kindle\/(1\.0|2\.[05]|3\.0)/.test(navigator.userAgent)) return false;
      var i = document.createElement('input');
      i.type = 'file';
      return i.type === 'file' && !i.disabled;
    } catch (e) { return false; }
  })();

  /* CSV: UTF-8 BOM, CRLF, every cell quoted; a cell that a spreadsheet could run
     as a formula (= + - @, TAB, CR) gets a leading apostrophe */
  var FORMULA = /^\s*[=+\-@]|^[\t\r\n]/;
  function csvCell(v) {
    var s = v == null ? '' : String(v);
    if (FORMULA.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function csvText(rows) { return rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n') + '\r\n'; }

  var reduceMotion = function () { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
  /* Vertical-only reveal. element.scrollIntoView would also slide any clipping ancestor sideways
     (the page's console frame clips a wider overflow), so the window is scrolled by hand instead. */
  function revealY(el, pad) {
    try {
      var r = el.getBoundingClientRect(), vh = window.innerHeight || document.documentElement.clientHeight;
      pad = pad == null ? 16 : pad;
      var dy = 0;
      if (r.bottom > vh - pad) dy = Math.min(r.bottom - vh + pad, r.top - pad);   // bring the bottom in, never push the top out
      else if (r.top < pad) dy = r.top - pad;
      if (Math.abs(dy) > 1) window.scrollBy({ top: dy, left: 0, behavior: reduceMotion() ? 'auto' : 'smooth' });
    } catch (e) { /* old engine */ }
  }
  function focusQuiet(el) { try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) { /* ignore */ } } }

  function copyLegacy(text) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.className = 'offscreen-copy';
    document.body.appendChild(ta); focusQuiet(ta); ta.select();
    try { ta.setSelectionRange(0, text.length); } catch (e) { /* old engine */ }
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return copyLegacy(text); });
    }
    return Promise.resolve(copyLegacy(text));
  }
  function download(name, text, type) {
    try {
      var url = URL.createObjectURL(new Blob([text], { type: type || 'text/plain;charset=utf-8' }));
      var a = document.createElement('a');
      a.href = url; a.download = name; a.rel = 'noopener';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      return true;
    } catch (e) { return false; }
  }

  /* ------------------------------ DOM helpers ----------------------------- */
  function h(tag, a, kids) {
    var el = document.createElement(tag);
    if (a) {
      for (var k in a) {
        var v = a[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'kt') el.setAttribute('data-kt', v);
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : String(v));
      }
    }
    if (kids != null) add(el, kids);
    return el;
  }
  function add(el, kids) {
    (Array.isArray(kids) ? kids : [kids]).forEach(function (c) {
      if (c == null || c === false) return;
      el.appendChild(c.nodeType ? c : document.createTextNode(String(c)));
    });
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  /* Text and attributes are written only when they change. Rewriting a button's label with the same
     words still replaces its text node, and Safari then drops a click whose press began on that node. */
  function setText(el, v) { v = v == null ? '' : String(v); if (el.textContent !== v) el.textContent = v; }
  function setAttr(el, a, v) { v = String(v); if (el.getAttribute(a) !== v) el.setAttribute(a, v); }
  /* static texts carry their key; relang() and the first paint translate them */
  function translate(root) {
    var q = function (s) { return root.querySelectorAll(s); };
    Array.prototype.forEach.call(q('[data-kt]'), function (el) { setText(el, T(el.getAttribute('data-kt'))); });
    Array.prototype.forEach.call(q('[data-kt-ph]'), function (el) { setAttr(el, 'placeholder', T(el.getAttribute('data-kt-ph'))); });
    Array.prototype.forEach.call(q('[data-kt-aria]'), function (el) { setAttr(el, 'aria-label', T(el.getAttribute('data-kt-aria'))); });
    Array.prototype.forEach.call(q('[data-kt-title]'), function (el) { setAttr(el, 'title', T(el.getAttribute('data-kt-title'))); });
  }

  var ICON = {
    key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L20 3M16.5 6.5l3 3M14.3 8.7l2 2"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c.9-3.9 3.9-6 7.5-6s6.6 2.1 7.5 6"/>',
    upload: '<path d="M12 15V4M7.5 8.5L12 4l4.5 4.5"/><path d="M4 15v3.5A1.5 1.5 0 005.5 20h13a1.5 1.5 0 001.5-1.5V15"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    check: '<path d="M20 6L9 17l-5-5"/>',
    alert: '<path d="M12 9v4m0 4h.01M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L14.7 3.9a2 2 0 00-3.4 0z"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2.2"/><path d="M5 15V6.2A2.2 2.2 0 017.2 4H16"/>',
    download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5"/><path d="M4 20h16"/>',
    refresh: '<path d="M20 11.5A8 8 0 106 18.3M20 4.5v7h-7"/>',
    send: '<path d="M21 3L10.5 13.5M21 3l-6.5 18-4-7.5L3 9.5z"/>',
    merge: '<path d="M4 6h5.5l4.5 6h6M4 18h5.5l4.5-6"/><path d="M17 9l3 3-3 3"/>',
    shield: '<path d="M12 2.5l7.5 3.2v5.8c0 4.6-3.2 8.2-7.5 10-4.3-1.8-7.5-5.4-7.5-10V5.7z"/><path d="M8.7 12l2.3 2.3 4.3-4.6"/>',
    play: '<path class="kt-fill" d="M8 5.5v13a1 1 0 001.5.86l10.4-6.5a1 1 0 000-1.72L9.5 4.64A1 1 0 008 5.5z"/>',
    lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.2"/><path d="M8 10.5V7.5a4 4 0 018 0v3"/>',
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 010 11H11"/><path d="M3 21L21 3"/>',
    hold: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    stack: '<path d="M12 3l9 4.8-9 4.8-9-4.8z"/><path d="M3 12.2l9 4.8 9-4.8M3 16.6l9 4.8 9-4.8"/>',
    ext: '<path d="M14 5h5v5"/><path d="M10 14L19 5"/><path d="M19 13v5.5a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 015 18.5v-11A1.5 1.5 0 016.5 6H12"/>',
  };
  function ico(name, cls) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('focusable', 'false');
    s.setAttribute('class', 'kt-ico' + (cls ? ' ' + cls : ''));
    s.innerHTML = ICON[name] || '';          // static markup only
    return s;
  }
  function seal() {   // the success seal from styles.css (.seal draws itself)
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'seal kt-seal');
    s.innerHTML = '<circle cx="12" cy="12" r="10"/><path d="M7.5 12.5l3 3 6-6.5"/>';
    return s;
  }
  function spinner() { return h('span', { class: 'spin kt-spin', 'aria-hidden': 'true' }); }
  /* a button whose label sits in its own span, so icons and ripples survive relabelling */
  function btn(cls, labelKey, icon, onClick, iconAfter) {
    var lab = h('span', { class: 'kt-bl', kt: labelKey || null });
    var b = h('button', { type: 'button', class: cls, onclick: onClick }, iconAfter ? [lab, icon ? ico(icon) : null] : [icon ? ico(icon) : null, lab]);
    b._lab = lab;
    return b;
  }
  function label(b, text) { if (b._lab.hasAttribute('data-kt')) b._lab.removeAttribute('data-kt'); setText(b._lab, text); }
  /* busy: spinner + text; the width is pinned so nothing moves under the pointer. A disabled button
     loses keyboard focus, so focus comes back to it afterwards unless the visitor has moved on.
     The width comes from a ResizeObserver (read after the frame's own layout), so the press itself forces no
     layout of the page; a button it has not measured yet is measured at once, as before. */
  var widthRO = typeof ResizeObserver === 'function' ? new ResizeObserver(function (list) {
    list.forEach(function (e) {                    // the layout width (a press's scale is not in it); layout is clean here
      var s = e.borderBoxSize && (e.borderBoxSize[0] || e.borderBoxSize);
      e.target._w = s && s.inlineSize ? s.inlineSize : e.target.getBoundingClientRect().width;
    });
  }) : null;
  function watchWidth(b) { if (widthRO) widthRO.observe(b); return b; }
  function busy(b, on, text) {
    if (on) {
      if (b._busy) return;
      b._busy = { w: b.style.minWidth, focus: document.activeElement === b };
      b.style.minWidth = Math.ceil(b._w || b.getBoundingClientRect().width) + 'px';
      b.classList.add('is-busy'); b.disabled = true;
      b._spin = spinner(); b.insertBefore(b._spin, b.firstChild);
      if (text) { b._old = b._lab.textContent; b._lab.textContent = text; }
    } else {
      if (!b._busy) return;
      var refocus = b._busy.focus;
      b.style.minWidth = b._busy.w || ''; b._busy = null;
      b.classList.remove('is-busy'); b.disabled = false;
      if (b._spin) { b._spin.remove(); b._spin = null; }
      if (b._old != null) { b._lab.textContent = b._old; b._old = null; }
      var ae = document.activeElement;
      // (no layout read to ask whether it is shown: focus() on a button that is not rendered does nothing)
      if (refocus && (!ae || ae === document.body) && b.isConnected) focusQuiet(b);
    }
  }
  /* a labelled copy button that worked says so itself - a tick + "Copied" for a moment - instead of a corner popup
     (12-month CONTRACT 13.2). It keeps at least its width, so nothing next to it moves. */
  function flashCopied(b) {
    if (!b || b._copied) return;
    var old = Array.prototype.slice.call(b.childNodes);
    b._copied = true;
    b.style.minWidth = b.getBoundingClientRect().width + 'px';
    clear(b);
    b.appendChild(ico('check'));
    b.appendChild(h('span', { class: 'kt-bl', text: T('kt_copied') }));
    b.classList.add('is-copied');
    setTimeout(function () {
      clear(b);
      old.forEach(function (n) { b.appendChild(n); });
      translate(b);                                 // a language switch meanwhile: the label follows it
      b.classList.remove('is-copied'); b.style.minWidth = ''; b._copied = false;
    }, 1600);
  }
  /* The glass switch (one component with the page's tabs): .gsw > .gsw__ink + .gsw__b[aria-pressed].
     app.js's window.GlassSwitch places the pill (transform + width only) and watches size changes;
     the fallback below does the same placement if the page ever loads without it. */
  function glassSwitch(cls, ariaKey, buttons, onPick) {
    var el = h('div', { class: 'gsw ' + cls, role: 'group', 'data-kt-aria': ariaKey }, h('span', { class: 'gsw__ink', 'aria-hidden': 'true' }));
    buttons.forEach(function (b) { el.appendChild(b); });
    // arrows / Home / End move the choice, like the page's tabs (the layout never mirrors)
    el.addEventListener('keydown', function (e) {
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(e.key) < 0) return;
      var list = Array.prototype.filter.call(el.querySelectorAll('.gsw__b'), function (b) { return !b.hidden && !b.disabled; });
      if (!list.length) return;
      var i = list.indexOf(document.activeElement);
      if (i < 0) i = list.findIndex(function (b) { return b.getAttribute('aria-pressed') === 'true'; });
      var n = e.key === 'Home' ? 0 : (e.key === 'End' ? list.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + list.length) % list.length);
      e.preventDefault();
      focusQuiet(list[n]);                 // the filter switch keeps its own choice in view (setFilter)
      if (onPick) onPick(list[n]);
    });
    return el;
  }
  function syncSwitch(el) {
    if (!el) return;
    try { if (window.GlassSwitch && typeof window.GlassSwitch.sync === 'function') { window.GlassSwitch.sync(el); return; } } catch (e) { /* fall through */ }
    var ink = el.querySelector('.gsw__ink'), on = el.querySelector('.gsw__b[aria-pressed="true"]:not([hidden])');
    if (!ink) return;
    ink.classList.toggle('is-off', !on);
    if (!on || !on.offsetWidth) return;
    var first = !el._ktSw;
    el._ktSw = true;
    if (first) ink.classList.add('is-instant');
    ink.style.width = on.offsetWidth + 'px';
    ink.style.transform = 'translateX(' + on.offsetLeft + 'px)';
    if (first) { void ink.offsetWidth; ink.classList.remove('is-instant'); }
  }
  function chip(tone, text, extra) { return h('span', { class: 'badge ' + tone + ' kt-chip' + (extra ? ' ' + extra : ''), text: text }); }
  function fidOf(b, id) { b.setAttribute('data-fid', id); return b; }
  var visible = function (el) { return !document.hidden && el.getClientRects().length > 0; };

  /* ------------------------------ the outage state (item 15) -------------- */
  /* app.js turns the page's outage state on when our server does not answer or answers 503 "unavailable" - the
     owner's maintenance switch answers every customer route that way: the red "Service issue" pill (#statusDot
     .is-down) and the red banner. While it is on, every CD-key action here says so instead of sending and looks
     blocked; nothing typed is touched. The class is watched, so the tools recover by themselves when it goes. */
  function outage() {
    try { if (CTX && typeof CTX.down === 'function') return !!CTX.down(); } catch (e) { /* fall back to the pill */ }
    var p = document.getElementById('statusDot'); return !!(p && p.classList.contains('is-down'));
  }
  var healthSubs = [], healthWas = null;
  function onHealth(fn) {
    healthSubs.push(fn);
    if (healthWas !== null) return;
    healthWas = outage();
    var tell = function () {
      var down = outage();
      if (down === healthWas) return;
      healthWas = down;
      healthSubs.forEach(function (f) { try { f(down); } catch (e) { /* keep the page alive */ } });
    };
    document.addEventListener('gem:health', tell);        // app.js says so when the state flips...
    var p = document.getElementById('statusDot');           // ...and the pill's class shows it too
    if (p && typeof MutationObserver === 'function') new MutationObserver(tell).observe(p, { attributes: true, attributeFilter: ['class'] });
  }
  /* a CD-key action while the outage shows: the page's own words (app.js also looks again at once), nothing is sent */
  function sayOutage() {
    try { if (CTX && typeof CTX.outage === 'function' && CTX.outage()) return; } catch (e) { /* fall through */ }
    toast('err', T('status_issue'), T('e_unavailable'));
  }
  /* our server's own 503 "unavailable" (maintenance, or nothing could be sent): a real answer - nothing ran */
  function srvDown(r) { return r.status === 503 && !!r.data && r.data.error === 'unavailable'; }
  /* blocked: still clickable (a click says why), never a dead button */
  function block(b, on) { b.classList.toggle('is-blocked', !!on); if (on) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled'); }

  /* ------------------------------ one invalid field (item 1e) -------------- */
  /* A press with an empty or wrong box marks ONLY the first invalid field: the red ring + one short shake (none
     under reduced motion), its title in red, aria-invalid + aria-describedby -> the inline message, focus without
     a scroll jump (the window glides vertically only when the field is out of view) and the same words in a
     toast. Nothing is sent. The mark leaves the moment that field is valid by any route (typing, paste, import,
     Clear, a programmatic fill, a fresh check) and on a tab, sub-mode or language switch. f = {box, ctl, lab}. */
  function markBad(f, msgEl) {
    // one shake per press, never a loop: a fresh mark gets the stylesheet's shake (.kt-ed.is-bad); a box that is
    // already red shakes again by one compositor animation (no class toggle + forced reflow to restart the CSS one)
    if (f.box.classList.contains('is-bad')) shakeAgain(f.box);
    f.box.classList.add('is-bad');
    try { if (CTX && CTX.feel) CTX.feel(); } catch (e) { /* ignore */ }   // the box shakes: the device buzzes too (app.js feel, when it has one)
    if (f.lab) f.lab.classList.add('is-bad');
    f.ctl.setAttribute('aria-invalid', 'true');
    if (msgEl && msgEl.id) f.ctl.setAttribute('aria-describedby', msgEl.id);
    focusQuiet(f.ctl);
    revealY(f.box, 24);
  }
  function unmark(f) {
    if (!f) return;
    f.box.classList.remove('is-bad');
    if (f.lab) f.lab.classList.remove('is-bad');
    f.ctl.removeAttribute('aria-invalid');
    f.ctl.removeAttribute('aria-describedby');
  }
  /* the kt-shake keyframes of tools.css (same steps, same 0.4 s, ease per step); skipped while one still runs (two
     transform animations on one box would both fall back to the main thread) and under reduced motion */
  function shakeAgain(el) {
    if (reduceMotion() || typeof el.animate !== 'function') return;
    try {
      if (el.getAnimations && el.getAnimations().some(function (a) { return a.playState === 'running'; })) return;
      el.animate([{ transform: 'none', easing: 'ease' }, { transform: 'translateX(-4px)', offset: 0.2, easing: 'ease' },
        { transform: 'translateX(4px)', offset: 0.4, easing: 'ease' }, { transform: 'translateX(-4px)', offset: 0.6, easing: 'ease' },
        { transform: 'translateX(4px)', offset: 0.8, easing: 'ease' }, { transform: 'none' }], { duration: 400 });
    } catch (e) { /* old engine: the red ring still shows */ }
  }
  var msgSeq = 0;
  function msgId(p) { return 'kt-' + p + '-' + (++msgSeq); }
  /* {k, n?, v?} -> words */
  function say(m) { return !m ? '' : (m.n != null ? TP(m.k, m.n, m.v) : T(m.k, m.v)); }

  /* ------------------------------ message codes --------------------------- */
  /* contract codes (section 6) and the row codes the provider texts map to */
  var CODE = {
    in_progress: 'kt_c_in_progress', uncertain: 'kt_n_uncertain', unavailable: 'kt_c_unavailable',
    /* KS2: backup codes, the second service's own failure reasons (the page's words, i18n.js), Merge into a new key */
    backup_bad: 'kt_p_backup_bad', twofa_off: 'srv_twofa_off', backup_off: 'srv_backup_off', captcha: 'srv_captcha',
    login_denied: 'srv_login_denied', key_busy: 'kt_mg_c_busy', key_locked: 'kt_mg_c_locked', merge_bad: 'kt_mg_c_bad',
    merge_unsure: 'kt_mg_unsure', dup_account: 'c_dup_account', key_merged: 'k_key_merged',   // (audit X1)
    /* 4 Dec: the service's other reasons (its own page shows them) and "the key is still updating" (i18n.js) */
    pw_change: 'srv_pw_change', kyc: 'srv_kyc', backup_only: 'srv_backup_only', passkey: 'srv_passkey',
    screen_lock: 'srv_screen_lock', recent_done: 'srv_recent_done', key_settling: 'k_settling',
    /* CX (4 Dec): the service's new reasons (i18n.js, the page's words) */
    need_backup: 'srv_need_backup', need_totp: 'srv_need_totp', twofa_unavail: 'srv_twofa_unavail',
    supervised: 'srv_supervised', pay_risk: 'srv_pay_risk', not_cancellable: 'k_cannot_cancel',
    not_sent: 'kt_n_not_sent', not_received: 'kt_n_not_received', too_many_parts: 'kt_p_4parts',
    twofa_code: 'kt_p_2fa_code', twofa_bad: 'kt_c_twofa_bad', dup_email: 'kt_c_dup_email', no_credit: 'kt_c_no_credit',
    key_disabled: 'kt_c_key_disabled', key_missing: 'kt_c_key_missing', batch_running: 'kt_e_batch_running',
    bad_rows: 'kt_e_bad_rows', too_many_keys: 'kt_e_too_many_keys', duplicate: 'kt_tr_f_dup',
    missing: 'kt_tr_f_missing', disabled: 'kt_tr_f_disabled',
    maintenance: 'kt_c_maintenance', orders_paused: 'kt_c_orders_paused', service_closed: 'kt_c_service_closed',
    login_failed: 'kt_c_login_failed', acct_disabled: 'kt_c_acct_disabled', has_sub: 'kt_c_has_sub', payment: 'kt_c_payment',
    family: 'kt_c_family', region: 'kt_c_region', needs_verify: 'kt_c_needs_verify', rejected: 'kt_c_rejected', temp: 'kt_c_temp',
    bad_format: 'kt_c_bad_format', rate_limited: 'kt_c_rate', busy: 'kt_c_busy', blocked: 'kt_c_blocked', bad_key: 'kt_p_key_bad',
    bad_request: 'kt_c_generic', timeout: 'kt_c_unavailable', network: 'kt_c_network', user_cancel: 'kt_c_user_cancel',
    acc_parts: 'kt_p_parts', acc_email: 'kt_p_email', acc_pass: 'kt_p_pass', acc_pass_long: 'kt_p_pass_long', key_bad: 'kt_p_key_bad',
    other: 'kt_c_generic',   // provider words we do not show (contract 14: the server sends {code:'other'})
  };
  /* a code -> its line; an unknown code never shows itself: the caller's own neutral line instead */
  function codeText(c, fallback) {
    var k = CODE[c];
    return k ? T(k) : T(fallback || 'kt_c_generic');
  }
  /* an order's failure note from orders/status: {code, vars?} only. 'other' (or a code we do not know) gives ''
     and the caller says it in the state's own words ("Activation failed"). */
  function liveNote(m) {
    if (!m || typeof m !== 'object' || m.code === 'other') return '';
    if (m.code === 'backup_bad') return T('srv_backup_bad');   // an order failed at sign-in: Google refused the codes
    if (m.code && CODE[m.code]) return T(CODE[m.code]);
    return '';
  }

  /* ------------------------------ modal ---------------------------------- */
  /* While the dialog is open the page's endless animations stop (on a slow phone they take the frames of the
     dialog's own animation) and carry on after it - through the Web Animations API (~1 ms), never a stylesheet
     rule such as `html.modal-open *`, which restyles the whole page on open and close (guide_perf R2, measured
     40-75 ms at 4x CPU). html.modal-open is a marker for scripts only. app.js's own modal does the same. */
  var bgHeld = [];
  function bgPause() {
    document.documentElement.classList.add('modal-open');
    if (bgHeld.length || typeof document.getAnimations !== 'function') return;
    document.getAnimations().forEach(function (a) {
      var el = a.effect && a.effect.target;
      if (a.playState !== 'running' || !el || (el.closest && el.closest('dialog, .toasts'))) return;
      var tm = a.effect.getTiming ? a.effect.getTiming() : null;
      if (!tm || tm.iterations !== Infinity) return;      // one-offs (entrances, ripples) just finish
      try { a.pause(); bgHeld.push(a); } catch (e) { /* ignore */ }
    });
  }
  function bgResume() {   // one frame after the close (play() forces a style update; not in the close's own task)
    requestAnimationFrame(function () {
      setTimeout(function () {
        var other = document.querySelector('dialog[open]');
        if (other) { other.addEventListener('close', bgResume, { once: true }); return; }
        document.documentElement.classList.remove('modal-open');
        bgHeld.splice(0).forEach(function (a) { try { if (a.playState === 'paused') a.play(); } catch (e) { /* ignore */ } });
      }, 0);
    });
  }
  var dlg = null, dlgResolve = null, dlgReturn = null;
  function ensureDialog() {
    if (dlg) return dlg;
    dlg = h('dialog', { class: 'modal kt-modal', 'aria-labelledby': 'ktModalTitle' });
    add(dlg, [
      h('div', { class: 'modal__head' }, [h('h3', { id: 'ktModalTitle' }),
        h('button', { class: 'modal__x', type: 'button', 'data-kt-aria': 'kt_close', onclick: function () { closeDialog(undefined); } }, ico('x'))]),
      h('div', { class: 'modal__body', id: 'ktModalBody' }),
      h('div', { class: 'modal__foot', id: 'ktModalFoot' }),
    ]);
    dlg.addEventListener('cancel', function (e) { e.preventDefault(); closeDialog(undefined); });
    dlg.addEventListener('click', function (e) { if (e.target === dlg) closeDialog(undefined); });
    document.body.appendChild(dlg);
    return dlg;
  }
  function dialog(o) {
    var d = ensureDialog();
    if (d.open || d.hasAttribute('open')) closeDialog(undefined);
    dlgReturn = document.activeElement;
    d.className = 'modal kt-modal' + (o.tone ? ' kt-modal--' + o.tone : '') + (o.wide ? ' modal--wide' : '');
    d.querySelector('#ktModalTitle').textContent = o.title;
    clear(d.querySelector('#ktModalBody')).appendChild(o.body);
    var acts = h('div', { class: 'modal__actions' });
    o.actions.forEach(function (a) {
      var b = h('button', { type: 'button', class: 'btn btn--' + (a.kind || 'ghost'), 'data-v': a.focus ? 'focus' : null,
        onclick: function () { closeDialog(a.value); } }, a.icon ? [ico(a.icon), h('span', { text: a.label })] : [h('span', { text: a.label })]);
      acts.appendChild(b);
    });
    clear(d.querySelector('#ktModalFoot')).appendChild(h('span'));
    d.querySelector('#ktModalFoot').appendChild(acts);
    translate(d);
    bgPause();
    if (typeof d.showModal === 'function') {
      try { d.showModal(); } catch (e) { d.setAttribute('open', ''); }
    } else {
      d.setAttribute('open', ''); d.classList.add('is-fallback');
      if (!document.querySelector('.kt-shade')) {
        var sh = h('div', { class: 'modal-shade kt-shade', onclick: function () { closeDialog(undefined); } });
        document.body.appendChild(sh);
      }
    }
    var f = acts.querySelector('[data-v="focus"]') || acts.querySelector('.btn--primary, .btn--danger') || acts.querySelector('.btn');
    if (f) f.focus();
    return new Promise(function (res) { dlgResolve = res; });
  }
  function closeDialog(v) {
    var d = dlg;
    if (!d) return;
    if (d.open || d.hasAttribute('open')) {
      if (typeof d.close === 'function') { try { d.close(); } catch (e) { d.removeAttribute('open'); } } else d.removeAttribute('open');
      bgResume();
    }
    var sh = document.querySelector('.kt-shade'); if (sh) sh.remove();
    var r = dlgResolve; dlgResolve = null;
    if (dlgReturn && dlgReturn.focus && document.contains(dlgReturn)) { try { dlgReturn.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
    dlgReturn = null;
    if (r) r(v);
  }
  /* CSV export: a copy-able text view (in-app browsers ignore downloads) + Download */
  function exportDialog(title, rows, fileBase) {
    var text = csvText(rows);
    var box = h('textarea', { class: 'kt-exp', readonly: 'true', spellcheck: 'false', wrap: 'off', dir: 'ltr', 'aria-label': title });
    box.value = text;
    box.addEventListener('focus', function () { try { box.select(); } catch (e) { /* old engine */ } });   // one tap selects it all
    var body = h('div', null, [h('p', { class: 'modal__text', kt: 'kt_exp_note' }), box]);
    dialog({ title: title, body: body, wide: true, actions: [
      { label: T('kt_exp_dl'), kind: 'ghost', value: 'dl', icon: 'download' },
      { label: T('kt_exp_copy'), kind: 'primary', value: 'copy', icon: 'copy' },
    ] }).then(function (v) {
      if (v === 'dl') {
        if (!download(fileBase + '-' + stamp() + '.csv', '\uFEFF' + text, 'text/csv;charset=utf-8')) toast('err', T('kt_dl_fail'));
      } else if (v === 'copy') {
        copyText(text).then(function (ok) { toast(ok ? 'ok' : 'err', ok ? T('kt_copied') : T('kt_copy_fail')); });
      }
    });
  }

  /* ------------------------------ key checks ------------------------------ */
  /* POST /api/v1/keys/check takes 10 keys; the server may stop early (next) and ask
     the page to wait (retry) so single customers keep priority. */
  var keyCache = new Map();   // NORMALISED KEY -> {exists, active, credits, total, hint, open, at, bad?}
  function fresh(k) { var x = keyCache.get(k); return x && now() - x.at < KEY_TTL ? x : null; }
  function countdown(sec, hooks) {
    var left = Math.max(1, Math.ceil(sec));
    return new Promise(function (res) {
      var tick = function () {
        if (hooks.alive && !hooks.alive()) { res(false); return; }
        if (hooks.onWait) hooks.onWait(left);
        if (left <= 0) { if (hooks.onWait) hooks.onWait(0); res(true); return; }
        left--; setTimeout(tick, 1000);
      };
      tick();
    });
  }
  function checkKeys(keys, hooks) {
    hooks = hooks || {};
    var queue = keys.slice(), done = 0, busyN = 0, netN = 0, rateN = 0, idle = 0;
    var alive = function () { return !hooks.alive || hooks.alive(); };
    var step = function () {
      if (!alive()) return Promise.resolve({ stopped: 'cancel', done: done });
      if (!queue.length) return Promise.resolve({ stopped: null, done: done });
      var chunk = queue.slice(0, CHECK_CHUNK);
      return call('POST', '/api/v1/keys/check', { keys: chunk }).then(function (r) {
        if (!alive()) return { stopped: 'cancel', done: done };
        var d = r.data || {};
        if (r.status >= 200 && r.status < 300 && Array.isArray(d.items)) {
          busyN = netN = 0;
          if (!d.items.length && ++idle > 5) return { stopped: 'busy', retry: num(d.retry) || 10, done: done };
          if (d.items.length) idle = 0;
          var seen = {};
          d.items.forEach(function (it) {
            var i = Number(it && it.i), k = chunk[i];
            if (k == null || seen[i]) return;
            seen[i] = 1;
            keyCache.set(k, { exists: !!it.exists, active: it.active !== false, credits: num(it.credits), total: num(it.total), hint: hintOf(k), open: !!it.open,
              category: String(it.category || ''), latestTask: it.latest_task || null,
              merged: it.state === 'key_merged' || !!(it.msg && it.msg.code === 'key_merged'), at: now() });
          });
          var answered = Object.keys(seen).length;
          var nx = d.next == null ? null : Number(d.next);
          if (nx == null || !isFinite(nx) || nx <= 0 || nx >= chunk.length) {
            // everything answered (or a malformed next): drop the answered keys, keep any the server skipped
            var rest = chunk.filter(function (k, i) { return !seen[i]; });
            queue.splice(0, chunk.length);
            if (nx != null && rest.length) Array.prototype.unshift.apply(queue, rest);
            nx = rest.length && d.next != null ? 0 : null;
          } else {
            queue.splice(0, nx);           // chunk[next..] stays at the front
          }
          done += answered;
          if (hooks.onChunk) hooks.onChunk(done);
          var wait = num(d.retry);
          if (nx != null && queue.length) {
            if (wait > 90) return { stopped: 'paused', retry: wait, done: done };
            return (wait > 0 ? countdown(wait, hooks) : sleep(250)).then(step);
          }
          return step();
        }
        var code = String(d.error || (r.status === 0 ? 'network' : 'bad_request'));
        if (r.status === 400 && code === 'bad_key' && d.i != null && chunk[Number(d.i)] != null) {
          var bad = chunk[Number(d.i)];
          keyCache.set(bad, { exists: false, active: false, credits: 0, total: 0, hint: hintOf(bad), at: now(), bad: true });
          queue.splice(queue.indexOf(bad), 1); done++;
          if (hooks.onChunk) hooks.onChunk(done);
          return step();
        }
        if (code === 'busy') {
          if (++busyN > 3) return { stopped: 'busy', retry: num(d.retry) || 10, done: done };
          return countdown(Math.min(30, num(d.retry) || 3), hooks).then(step);
        }
        // our own 503 "unavailable" (the owner's maintenance switch, or no provider) or the gateway's: stop at once,
        // nothing is asked again in a loop; the page's outage state tells the rest
        if (r.status === 503) return { stopped: 'unavailable', done: done };
        if (r.status === 0) {
          if (++netN > 2) return { stopped: 'network', done: done };
          return sleep(1500 * netN).then(step);
        }
        if (r.status === 429) {
          var w = num(d.retry) || 60;
          if (code === 'rate_limited' && w <= 90 && ++rateN <= 2) return countdown(w, hooks).then(step);
          return { stopped: code === 'blocked' ? 'blocked' : 'rate_limited', retry: w, done: done };
        }
        return { stopped: (r.status >= 500 || r.status === 404 || r.status === 405) ? 'unavailable' : 'error', code: code, done: done };
      });
    };
    return step();
  }
  function stopText(res) {
    switch (res && res.stopped) {
      case 'paused': case 'rate_limited': return T('kt_chk_rate', { t: fmtWait(res.retry) });
      case 'blocked': return T('kt_c_blocked');
      case 'busy': return T('kt_c_busy');
      case 'network': return T('kt_c_network');
      case 'unavailable': return T('kt_c_unavailable');
      default: return T('kt_c_generic');
    }
  }

  /* ------------------------------ parsers --------------------------------- */
  function parseKeyLines(text) {
    var rows = [], row = 0;
    String(text || '').split('\n').forEach(function (raw) {
      if (!raw.trim()) return;
      row++;
      var key = normKey(raw), x = keyCache.get(key);
      // the shape, or the server's own 400 bad_key for this key (its full format): never sent again
      var err = keyOk(key) && !(x && x.bad) ? '' : 'key_bad';
      // a short line that is not a key is shown as typed ("BAD!", not "BAD!…BAD!")
      rows.push({ row: row, key: key, hint: err && key.length <= 8 ? key : hintOf(key), err: err });
    });
    return rows;
  }
  /* email----password----2FA key; TAB or | also work. "----" is tried before "---"
     (a four-dash line also contains "---"); ":" is never a separator (passwords use it).
     KS2: instead of the 2FA key, two 8-digit backup codes - in the third part, apart by a space, a comma, a slash ...
     ("email----password----12345678 87654321", Google's own "1234 5678" groups too), or as a third and a fourth part
     ("email----password----12345678----87654321"). A third part of digits only is always read as backup codes (a
     2FA key has letters), so one box can mix both kinds of line. */
  function splitAccount(line) {
    if (line.indexOf('----') >= 0) return line.split('----');
    if (line.indexOf('\t') >= 0) return line.split('\t');
    if (line.indexOf('|') >= 0) return line.split('|');
    if (line.indexOf('---') >= 0) return line.split('---');
    return [line];
  }
  /* any script's decimal digits -> ASCII 0-9 (audit X2 LOW-5; as app.js asciiDigits and the server): Unicode puts every
     set of decimal digits as a whole 0..9 run, so a digit's value is its distance from the start of its run */
  function asciiDigits(v) {
    return String(v == null ? '' : v).replace(/\p{Nd}/gu, function (ch) {
      var cp = ch.codePointAt(0);
      if (cp < 128) return ch;
      var st = cp;
      while (st > 0 && /\p{Nd}/u.test(String.fromCodePoint(st - 1))) st--;
      return String((cp - st) % 10);
    });
  }
  var DUMMY_BACKUP_CODES = new Set(['12341234', '12344321', '11223344', '44332211', '00001111', '11112222']);
  var isDummyBackupCode = function (c) {
    if (!/^\d{8}$/.test(c)) return false;
    if ('0123456789'.indexOf(c) !== -1 || '9876543210'.indexOf(c) !== -1) return true;
    if (/^(\d)\1{7}$/.test(c)) return true;
    return DUMMY_BACKUP_CODES.has(c);
  };
  var CODE8 = function (v) {
    var c = asciiDigits(v).replace(/[\s-]+/g, '');
    return /^\d{8}$/.test(c) && !isDummyBackupCode(c);
  };
  var DIGITS_ONLY = /^[\d\s,;\/.\-]+$/;   // (tested on asciiDigits of the part)
  /* codesUI: the Bulk switch "Use backup codes instead" is on (a lone 6-digit code then reads as a backup-code
     problem, not as "a one-time code instead of the key") */
  function parseAccLines(text, codesUI) {
    var out = [], seen = new Map(), row = 0;
    String(text || '').split('\n').forEach(function (raw) {
      var line = raw.trim();
      if (!line) return;
      row++;
      var parts = splitAccount(line);
      while (parts.length > 3 && !parts[parts.length - 1].trim()) parts.pop();   // a trailing separator
      // two backup codes as a third and a fourth part: one third part
      if (parts.length === 4 && CODE8(parts[2]) && CODE8(parts[3])) parts = [parts[0], parts[1], parts[2] + ' ' + parts[3]];
      var r = { row: row, email: '', password: '', totp: '', codes: null, err: '', ref: 0 };
      if (parts.length < 3) {
        r.err = 'acc_parts';
        if (EMAIL_RE.test(parts[0].trim())) r.email = parts[0].trim();
      } else if (parts.length > 3) {
        r.err = 'too_many_parts';
        if (EMAIL_RE.test(parts[0].trim())) r.email = parts[0].trim();
      } else {
        r.email = parts[0].trim();
        r.password = parts[1].trim();       // Google passwords never start or end with a space
        var third = asciiDigits(parts[2]).trim(), digits = third.replace(/\D/g, '');
        if (third && DIGITS_ONLY.test(third) && digits.length === 16) {
          // backup codes only: 16 digits = two codes of 8; they must differ
          r.codes = [digits.slice(0, 8), digits.slice(8)];
        }
        if (!EMAIL_RE.test(r.email)) { r.err = 'acc_email'; r.email = ''; }
        else if (!r.password) r.err = 'acc_pass';
        else if (r.password.length > 200) r.err = 'acc_pass_long';
        else if (!r.codes || r.codes[0] === r.codes[1] || isDummyBackupCode(r.codes[0]) || isDummyBackupCode(r.codes[1])) {
          r.err = 'backup_bad';
          r.codes = null;
        }
      }
      if (r.email) {
        var low = r.email.toLowerCase();
        if (seen.has(low)) { if (!r.err) { r.err = 'dup_email'; r.ref = seen.get(low); } }
        else seen.set(low, row);
      }
      out.push(r);
    });
    return out;
  }
  function issueText(code, ref) {
    if (code === 'dup_email' && ref) return T('kt_p_dup', { r: ref });
    return codeText(code);
  }

  /* ------------------------------ editor ---------------------------------- */
  /* A textarea with a row-number gutter: every non-empty line gets its row number
     (row 3 in Keys pairs with row 3 in Accounts) and rows with a problem are marked. */
  var edSeq = 0;
  function Editor(o) {
    var id = 'kt-ed-' + (++edSeq) + '-' + Math.random().toString(36).slice(2, 7);
    var ta = h('textarea', {
      id: id, class: 'kt-ed__ta', wrap: 'off', dir: 'ltr', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off',
      autocorrect: 'off', 'data-lpignore': 'true', 'data-1p-ignore': 'true', 'data-bwignore': 'true', 'data-form-type': 'other',
      name: 'kt' + Math.random().toString(36).slice(2, 10), rows: String(o.rows || 7), 'data-kt-ph': o.ph,
    });
    var nums = h('div', { class: 'kt-ed__nums' });
    var gut = h('div', { class: 'kt-ed__gut', 'aria-hidden': 'true' }, nums);
    var cnt = h('b', { text: '0' });
    var counter = h('span', { class: 'kt-count', 'aria-hidden': 'true' }, [cnt, h('span', { text: ' / ' + o.max })]);
    var lab = h('label', { for: id, class: 'kt-ed-label' }, [h('span', { kt: o.label }), o.hint ? h('em', { kt: o.hint }) : null]);
    var head = h('div', { class: 'kt-ed-head' }, [lab, counter]);
    var file = null, imp = null;
    if (o.importable && HAS_PICKER) {
      file = h('input', { type: 'file', accept: '.txt,.csv,text/plain', class: 'kt-file', tabindex: '-1', 'aria-hidden': 'true' });
      imp = h('button', { type: 'button', class: 'kt-link', onclick: function () { file.click(); } }, [ico('upload'), h('span', { kt: 'kt_import' })]);
      file.addEventListener('change', function () {
        var f = file.files && file.files[0];
        if (!f) return;
        file.value = '';
        if (f.size > FILE_MAX) { toast('err', T('kt_file_big')); return; }
        var rd = new FileReader();
        rd.onload = function () {           // the lines show up in the box and its counter: no popup (CONTRACT 13.2)
          var txt = String(rd.result || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\s+$/, '');
          var cur = ta.value.replace(/\s+$/, '');
          api.set(cur ? cur + '\n' + txt : txt);
        };
        rd.onerror = function () { toast('err', T('kt_file_fail')); };
        rd.readAsText(f);
      });
    }
    var clr = h('button', { type: 'button', class: 'kt-link', onclick: function () { api.set(''); focusQuiet(ta); } }, [ico('x'), h('span', { kt: 'kt_clear' })]);
    var foot = h('div', { class: 'kt-ed-foot' }, [imp, clr, file, o.extra || null]);
    var box = h('div', { class: 'kt-ed' }, [gut, ta]);
    var root = h('div', { class: 'kt-box' + (o.cls ? ' ' + o.cls : '') }, [head, box, foot, o.below || null]);

    var raf = 0, lastY = -1;
    // the numbers follow the box's scroll on the device-pixel grid: a fractional offset (DPR 1.25 / 1.5, zoom) would
    // draw them between pixels, i.e. soft
    var sync = function () {
      var y = ta.scrollTop, d = window.devicePixelRatio || 1;
      if (y === lastY) return;
      lastY = y;
      nums.style.transform = 'translate3d(0,' + (-Math.round(y * d) / d) + 'px,0)';
    };
    ta.addEventListener('scroll', sync, { passive: true });
    // lines never wrap (row n = line n): leaving the box shows the start of every line again, not where the caret was
    ta.addEventListener('blur', function () { if (ta.scrollLeft) ta.scrollLeft = 0; if (o.onBlur) o.onBlur(); });
    ta.addEventListener('input', function (e) {
      if (o.onRaw) o.onRaw(e);                     // before the frame: a paste of many keys is laid out one per line
      if (raf) return;
      raf = requestAnimationFrame(function () { raf = 0; o.onInput(); });
    });
    var api = {
      root: root, ta: ta, lab: lab,
      field: { box: box, ctl: ta, lab: lab },   // what an invalid mark (item 1e) touches
      value: function () { return ta.value; },
      set: function (v) { ta.value = v; o.onInput(); },
      /* marks: Map row -> 'bad' | 'warn' | 'ok'. The number nodes are reused and written only where they change:
         a keystroke in a 200-row box costs a few text writes, not 200 new elements. */
      gutter: function (marks) {
        var lines = ta.value.split('\n'), n = Math.min(lines.length, 1200), row = 0, kids = nums.children;
        for (var i = 0; i < n; i++) {
          var s = kids[i], t = '', c = '';
          if (!s) { s = document.createElement('i'); nums.appendChild(s); }
          if (lines[i].trim()) {
            row++;
            t = String(row);
            var m = marks && marks.get(row);
            if (m) c = 'is-' + m;
          }
          if (s.textContent !== t) s.textContent = t;
          if (s.className !== c) s.className = c;
        }
        while (kids.length > n) nums.removeChild(nums.lastChild);
        sync();
      },
      count: function (n, over) { cnt.textContent = String(n); counter.classList.toggle('is-over', !!over); },
    };
    return api;
  }

  /* ======================================================================= */
  /*  BULK: many accounts on one key or many keys, plus the key checker       */
  /* ======================================================================= */
  function Bulk(el, opts) {
    var S = {
      sub: 'redeem', cost: 1, maint: false, closed: false, statusAt: 0, statusBusy: false,
      keys: [], accs: [], srv: new Map(), plan: null, lastMsg: '', issuesOpen: false, bad: null, codesUI: true,
      checking: false, checkTok: 0, checkNote: null,
      sending: false, cid: null, cidSig: '', cidAt: 0, rcid: null, rcidSig: '', rcidAt: 0,
      batch: null, creds: new Map(), credsTimer: 0, tracked: new Set(),
      pollT: 0, pollFails: 0, liveT: 0, liveFails: 0, liveOff: false, liveOn: false,
      chk: { keys: [], issues: [], dupes: 0, over: 0, filter: 'all', search: '', running: false, tok: 0, done: 0, total: 0, wait: 0, stopped: null, ran: false, bad: null, lines: 0 },
    };

    /* ---------- skeleton ---------- */
    var segRedeem = h('button', { type: 'button', class: 'gsw__b kt-sw__b', 'data-sub': 'redeem', 'aria-pressed': 'true', onclick: function () { setSub('redeem'); } }, [ico('stack'), h('span', { kt: 'kt_sub_redeem' })]);
    var segCheck = h('button', { type: 'button', class: 'gsw__b kt-sw__b', 'data-sub': 'check', 'aria-pressed': 'false', onclick: function () { setSub('check'); } }, [ico('key'), h('span', { kt: 'kt_sub_check' })]);
    var sw = glassSwitch('kt-sw', 'kt_a_mode', [segRedeem, segCheck], function (b) { setSub(b.getAttribute('data-sub')); });
    var heading = h('h2', { class: 'kt-h' });
    var lead = h('p', { class: 'kt-lead' });
    var maint = h('div', { class: 'kt-banner', role: 'status', hidden: true }, [ico('alert'), h('span')]);

    var edKeys = Editor({ label: 'kt_keys_label', hint: 'kt_one_per_line', max: MAX_ROWS, ph: 'kt_keys_ph', importable: true, cls: 'kt-box--keys', rows: 7, keys: true, onInput: onKeysInput });
    var getCodesLink = h('a', { class: 'kt-link kt-link--guide', href: 'https://myaccount.google.com/two-step-verification/backup-codes', target: '_blank', rel: 'noopener noreferrer' }, [ico('ext'), h('span', { kt: 'f_get_codes' })]);
    var edAcc = Editor({ label: 'kt_acc_label', hint: 'kt_acc_fmt_b', max: MAX_ROWS, ph: 'kt_acc_ph_b', importable: true, cls: 'kt-box--acc', rows: 7, onInput: onAccInput, extra: getCodesLink });

    // the status line keeps its two parts (mode + counts, then the message): the message is the inline text an
    // invalid box points to (aria-describedby), so it is never rebuilt, only rewritten
    var stTop = h('div', { class: 'kt-status__top', hidden: true });
    var stMsg = h('p', { class: 'kt-status__msg', id: msgId('bulk') }, h('span'));
    var status = h('div', { class: 'kt-status', 'aria-live': 'polite' }, [stTop, stMsg]);
    var issues = h('div', { class: 'kt-issues', hidden: true });
    var est = h('p', { class: 'kt-est mono', hidden: true });
    var fine = h('p', { class: 'kt-fine' }, [ico('shield'), h('span', { kt: 'kt_fine' })]);
    var bCheck = watchWidth(btn('btn btn--quiet kt-btn-check', 'kt_btn_check', 'refresh', function () { runCheck(); }));
    var bSend = watchWidth(btn('btn btn--primary btn--lg kt-btn-send', null, 'arrow', function () { submit(); }, true));
    bSend.querySelector('.kt-ico').classList.add('arrow');
    var actions = h('div', { class: 'kt-actions' }, [h('div', { class: 'kt-actions__info' }, [est, fine]), h('div', { class: 'kt-actions__btns' }, [bCheck, bSend])]);
    var preview = h('section', { class: 'kt-preview', hidden: true });
    var form = h('div', { class: 'kt-form' }, [h('div', { class: 'kt-grid' }, [edKeys.root, edAcc.root]), status, issues, actions, preview]);
    var results = h('section', { class: 'kt-results', hidden: true });
    var subRedeem = h('div', { class: 'kt-sub', 'data-sub': 'redeem' }, [form, results]);

    var edChk = Editor({ label: 'kt_chk_label', hint: 'kt_one_per_line', max: MAX_CHECK, ph: 'kt_keys_ph', importable: true, cls: 'kt-box--chk', rows: 6, keys: true, onInput: onChkInput });
    var chkInfo = h('p', { class: 'kt-est mono', id: msgId('chk'), 'aria-live': 'polite' });
    var chkFine = h('p', { class: 'kt-fine' }, [ico('info'), h('span', { kt: 'kt_chk_free' })]);
    var bChk = watchWidth(btn('btn btn--primary kt-btn-chk', null, 'refresh', function () { runChecker(); }));
    var chkIssues = h('div', { class: 'kt-issues', hidden: true });
    // the checker's output keeps its parts: the filter switch is never rebuilt, so its pill glides
    var FILTERS = ['all', 'avail', 'refunded', 'active', 'used', 'missing', 'disabled'];
    var chkTiles = h('div', { class: 'kt-tiles kt-tiles--3' });
    var chkProg = h('div', { class: 'kt-prog', 'aria-hidden': 'true', hidden: true }, h('i'));
    var fBtns = FILTERS.map(function (f) {
      return h('button', { type: 'button', class: 'gsw__b kt-fchip', 'data-f': f, 'aria-pressed': String(f === 'all'), onclick: function () { setFilter(f); } }, [
        h('span', { kt: f === 'all' ? 'kt_f_all' : 'kt_fl_' + f }), h('b', { class: 'mono', text: '0' })]);
    });
    var chkFilters = glassSwitch('kt-filters', 'kt_a_filter', fBtns, function (b) { setFilter(b.getAttribute('data-f')); });
    var chkSearch = h('input', { type: 'search', class: 'input input--sm kt-chk-search', 'data-kt-ph': 'kt_chk_filter_ph', autocomplete: 'off', spellcheck: 'false', oninput: function () { S.chk.search = chkSearch.value.trim().toLowerCase(); paintChecker(); } });
    var chkCopy = btn('btn btn--ghost btn--sm', 'kt_copy_keys', 'copy', function () { copyShown(); });
    var chkExp = btn('btn btn--ghost btn--sm', 'kt_export', 'download', function () { exportChecker(); });
    var chkList = h('div', { class: 'kt-klist', role: 'list' });
    var chkOut = h('section', { class: 'kt-chk-out', hidden: true }, [
      chkTiles, chkProg,
      h('div', { class: 'kt-chk-bar' }, [chkFilters, h('div', { class: 'kt-chk-acts' }, [chkSearch, chkCopy, chkExp])]),
      chkList,
    ]);
    var subCheck = h('div', { class: 'kt-sub', 'data-sub': 'check', hidden: true }, [
      edChk.root, chkIssues,
      h('div', { class: 'kt-actions' }, [h('div', { class: 'kt-actions__info' }, [chkInfo, chkFine]), h('div', { class: 'kt-actions__btns' }, [bChk])]),
      chkOut,
    ]);

    var root = h('div', { class: 'kt kt--bulk' }, [
      h('div', { class: 'kt-top' }, [h('div', { class: 'kt-top__text' }, [heading, lead]), sw]),
      maint, subRedeem, subCheck,
    ]);
    el.appendChild(root);

    /* ---------- sub-mode (the glass switch) ---------- */
    function setSub(s) {
      if (s !== 'check') s = 'redeem';
      var changed = S.sub !== s;
      S.sub = s;
      if (changed) clearMarks();
      segRedeem.setAttribute('aria-pressed', String(s === 'redeem'));
      segCheck.setAttribute('aria-pressed', String(s === 'check'));
      subRedeem.hidden = s !== 'redeem';
      subCheck.hidden = s !== 'check';
      syncSwitch(sw);
      paintLead();
      if (s === 'redeem') liveSoon(300);
      else if (changed) { syncSwitch(chkFilters); fitActions(); }
    }
    function paintLead() {
      setText(heading, T(S.sub === 'check' ? 'kt_chk_h' : 'kt_bulk_h'));
      setText(lead, T(S.sub === 'check' ? 'kt_chk_lead' : (S.batch ? 'kt_res_lead' : 'kt_bulk_lead')));
    }

    /* ---------- service status (cost per account, maintenance) ---------- */
    function fmtPauseTime(sec) {
      sec = Math.max(0, Math.floor(Number(sec) || 0));
      var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
      var pad = function (n) { return n < 10 ? '0' + n : String(n); };
      return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
    }
    function loadStatus(force) {
      if (S.statusBusy || (!force && now() - S.statusAt < 60000)) return;
      S.statusBusy = true;
      call('GET', '/api/v1/status', null, true).then(function (r) {
        S.statusBusy = false;
        if (r.status !== 200) return;
        var d = r.data || {};
        S.statusAt = now();
        S.cost = num(d.cost) > 0 ? num(d.cost) : 1;
        S.maint = !!d.maintenance;
        S.paused = !!d.orders_paused;
        S.pauseRem = d.pause_remaining_seconds != null ? num(d.pause_remaining_seconds) : null;
        S.closed = d.accepting === false && !S.maint && !S.paused;
        paintMaint(); recompute();
      });
    }
    /* the banner: our outage first (red, like the page's own banner), then maintenance / paused countdown / closed */
    function paintMaint() {
      var down = outage();
      maint.hidden = !(down || S.maint || S.paused || S.closed);
      maint.classList.toggle('is-bad', down);
      var msg = '';
      if (down) msg = T('kt_s_down');
      else if (S.maint) msg = T('kt_s_maint');
      else if (S.paused) msg = (S.pauseRem != null && S.pauseRem > 0) ? T('kt_s_paused', { t: fmtPauseTime(S.pauseRem) }) : T('kt_s_paused_wait');
      else if (S.closed) msg = T('kt_s_closed');
      setText(maint.lastChild, msg);
    }

    /* ---------- one invalid box at a time (item 1e) ---------- */
    function clearMarks() {
      if (S.bad) { unmark(S.bad.f === 'k' ? edKeys.field : edAcc.field); S.bad = null; S.lastMsg = ''; }
      if (S.chk.bad) { unmark(edChk.field); S.chk.bad = null; }
    }
    function firstIssue(box) {
      var list = S.plan ? S.plan.issues : [];
      for (var i = 0; i < list.length; i++) if (list[i].box === box) return list[i];
      return null;
    }
    function issueLine(it) {
      return (it.box === 'k' ? T('kt_box_keys') + ' · ' : (it.box === 'a' ? T('kt_box_acc') + ' · ' : '')) + T('kt_p_row', { r: it.row }) + ' — ' + issueText(it.code, it.ref);
    }
    /* the Keys box: what was typed first; with full=true also what the check found (unusable keys, too few credits) */
    function keysBad(p, full) {
      if (!S.keys.length) return { k: 'kt_s_need_keys' };
      if (S.keys.length > MAX_ROWS) return { k: 'kt_p_keyrows_over', n: S.keys.length };
      var it = firstIssue('k');
      if (it) return { k: 'kt_s_fix', sub: issueLine(it) };
      var g = p.glob.filter(function (x) { return x.k === 'kt_p_keys_over'; })[0];
      if (g) return { k: g.k, n: g.n };
      if (!full) return null;
      if (p.keyBad) return { k: 'kt_s_keybad' };
      if (p.shortBy > 0) return { k: 'kt_s_short', n: p.shortBy };
      return null;
    }
    function accsBad() {
      if (!S.accs.length) return { k: 'kt_s_need_acc' };
      if (S.accs.length > MAX_ROWS) return { k: 'kt_p_rows_over', n: S.accs.length };
      var it = firstIssue('a');
      if (it) return { k: S.srv.size ? 'kt_e_bad_rows' : 'kt_s_fix', sub: issueLine(it) };
      return null;
    }
    function setBad(f, m) {
      if (S.bad && S.bad.f !== f) unmark(S.bad.f === 'k' ? edKeys.field : edAcc.field);   // only ever one
      S.bad = { f: f, m: m };
      S.lastMsg = '';
      paintForm();
      markBad(f === 'k' ? edKeys.field : edAcc.field, stMsg);
      toast('err', say(m), m.sub || '');
    }

    /* ---------- input -> parse -> plan ---------- */
    function onKeysInput() { S.keys = parseKeyLines(edKeys.value()); recompute(); }
    function onAccInput() { S.srv.clear(); S.accs = parseAccLines(edAcc.value(), S.codesUI); recompute(); }
    function setCodesUI(_on) {
      S.codesUI = true;
      var em = edAcc.lab.querySelector('em');
      if (em) em.setAttribute('data-kt', 'kt_acc_fmt_b');
      edAcc.ta.setAttribute('data-kt-ph', 'kt_acc_ph_b');
      translate(edAcc.root);
      onAccInput();
    }

    function capOf(k) {
      if (!k.info) return null;
      return k.info.exists && k.info.active && !k.info.bad ? Math.floor(k.info.credits / S.cost + 1e-9) : 0;
    }
    function keyState(k) {
      if (!k.info) return 'unchecked';
      if (k.info.merged) return 'merged';
      if (k.info.bad || !k.info.exists) return 'missing';
      if (!k.info.active) return 'disabled';
      return '';
    }
    function computePlan() {
      var keys = S.keys, accs = S.accs, cost = S.cost;
      var iss = [], glob = [];
      keys.forEach(function (k) { if (k.err) iss.push({ box: 'k', row: k.row, code: k.err }); });
      accs.forEach(function (a) { var c = S.srv.get(a.row) || a.err; if (c) iss.push({ box: 'a', row: a.row, code: c, ref: a.ref }); });
      if (accs.length > MAX_ROWS) glob.push({ k: 'kt_p_rows_over', n: accs.length });
      if (keys.length > MAX_ROWS) glob.push({ k: 'kt_p_keyrows_over', n: keys.length });
      var mode = keys.length > 0 && keys.length === accs.length ? 'pair' : 'fill';
      var uniq = [], seen = {};
      keys.forEach(function (k) { if (!k.err && !seen[k.key]) { seen[k.key] = 1; uniq.push(k.key); } });
      var ks = uniq.map(function (key) { return { key: key, hint: hintOf(key), info: fresh(key), rows: 0, state: '', short: 0 }; });
      var kmap = new Map(ks.map(function (k) { return [k.key, k]; }));
      var rows = accs.slice(0, MAX_ROWS).map(function (a) {
        return { row: a.row, email: a.email, acc: a, key: '', hint: '', st: (S.srv.get(a.row) || a.err) ? 'invalid' : '' };
      });
      if (mode === 'pair') {
        rows.forEach(function (r, i) {
          var k = keys[i];
          if (!k || k.err) { if (!r.st) r.st = 'keybad'; return; }
          r.key = k.key; r.hint = k.hint;
          kmap.get(k.key).rows++;
        });
        ks.forEach(function (k) {
          var bad = keyState(k), cap = capOf(k);
          if (bad) k.state = bad;
          else if (!k.rows) k.state = 'unused';
          else if (cap >= k.rows) k.state = 'ok';
          else { k.state = cap === 0 ? 'empty' : 'short'; k.short = (k.rows - cap) * cost; }
        });
        rows.forEach(function (r) {
          if (r.st || !r.key) return;
          var k = kmap.get(r.key);
          r.st = k.state === 'ok' ? 'ready' : k.state;
        });
      } else {
        var ki = 0, left = null;
        var advance = function () {
          while (ki < ks.length) {
            var cap = capOf(ks[ki]);
            if (cap === null) return 'unknown';
            if (left === null) left = cap;
            if (left > 0) return 'ok';
            ki++; left = null;
          }
          return 'none';
        };
        rows.forEach(function (r) {
          var a = advance();
          if (a === 'unknown') { if (!r.st) r.st = 'unchecked'; return; }
          if (a === 'none') { if (!r.st) r.st = 'nokey'; return; }
          var k = ks[ki];
          r.key = k.key; r.hint = k.hint; k.rows++; left--;
          if (!r.st) r.st = 'ready';
          if (left === 0) { ki++; left = null; }
        });
        ks.forEach(function (k) {
          var bad = keyState(k);
          k.state = bad || (capOf(k) === 0 ? 'empty' : (k.rows ? 'ok' : 'unused'));
        });
      }
      var distinct = {};
      rows.forEach(function (r) { if (r.key) distinct[r.key] = 1; });
      var nDistinct = Object.keys(distinct).length;
      if (nDistinct > MAX_BATCH_KEYS) glob.push({ k: 'kt_p_keys_over', n: nDistinct });
      var nokey = rows.filter(function (r) { return r.st === 'nokey'; }).length;
      var unchecked = rows.some(function (r) { return r.st === 'unchecked'; });
      var shortBy = nokey * cost;
      ks.forEach(function (k) { if (k.state === 'short' || (mode === 'pair' && k.state === 'empty' && k.rows)) shortBy += k.short || k.rows * cost; });
      var keyBad = rows.some(function (r) { return r.st === 'missing' || r.st === 'merged' || r.st === 'disabled' || r.st === 'keybad'; });
      var ready = rows.length > 0 && accs.length <= MAX_ROWS && !iss.length && !glob.length && rows.every(function (r) { return r.st === 'ready'; });
      return { mode: mode, rows: rows, keys: ks, issues: iss, glob: glob, nokey: nokey, unchecked: unchecked, shortBy: shortBy,
        keyBad: keyBad, ready: ready, credits: rows.length * cost, nKeys: nDistinct || uniq.length, uniq: uniq };
    }
    function message(p) {
      if (outage()) return { k: 'kt_s_down', tone: 'bad' };
      if (S.maint) return { k: 'kt_s_maint', tone: 'warn' };
      if (S.paused) return { k: 'kt_s_paused_wait', tone: 'warn' };
      if (S.closed) return { k: 'kt_s_closed', tone: 'warn' };
      if (S.bad) return { k: S.bad.m.k, n: S.bad.m.n, tone: 'bad' };   // the marked box says what is wrong with it
      if (!S.keys.length && !S.accs.length) return { k: 'kt_s_empty', tone: '' };
      if (!S.keys.length) return { k: 'kt_s_need_keys', tone: '' };
      if (!S.accs.length) return { k: 'kt_s_need_acc', tone: '' };
      if (p.glob.length) return { k: p.glob[0].k, n: p.glob[0].n, tone: 'bad' };
      if (S.srv.size) return { k: 'kt_e_bad_rows', tone: 'bad' };
      if (p.issues.length) return { k: 'kt_s_fix', tone: 'bad' };
      if (p.unchecked) return { k: 'kt_s_check', tone: 'info' };
      if (p.keyBad) return { k: 'kt_s_keybad', tone: 'bad' };
      if (p.shortBy > 0) return { k: 'kt_s_short', n: p.shortBy, tone: 'warn' };
      if (p.ready) return { k: 'kt_s_ready', tone: 'ok' };
      return { k: 'kt_s_check', tone: 'info' };
    }
    function recompute() {
      S.plan = computePlan();
      paintForm();
    }

    /* ---------- painting: form ---------- */
    function paintForm() {
      var p = S.plan;
      if (!p) return;
      edKeys.count(S.keys.length, S.keys.length > MAX_ROWS);
      edAcc.count(S.accs.length, S.accs.length > MAX_ROWS);
      var km = new Map(), am = new Map();
      S.keys.forEach(function (k) {
        if (k.err) { km.set(k.row, 'bad'); return; }
        var info = fresh(k.key);
        if (!info) return;
        km.set(k.row, info.bad || !info.exists || !info.active ? 'bad' : 'ok');
      });
      if (p.mode === 'pair') p.keys.forEach(function (k) {
        if (k.state === 'short' || k.state === 'empty') S.keys.forEach(function (x) { if (x.key === k.key && !x.err) km.set(x.row, 'warn'); });
      });
      p.rows.forEach(function (r) {
        if (r.st === 'invalid') am.set(r.row, 'bad');
        else if (r.st === 'ready') am.set(r.row, 'ok');
        else if (r.st !== 'unchecked') am.set(r.row, 'warn');
      });
      edKeys.gutter(km); edAcc.gutter(am);

      // the marked box: still wrong -> its message follows what is wrong now; valid by any route -> unmarked
      if (S.bad) {
        var still = S.bad.f === 'k' ? keysBad(p, true) : accsBad();
        if (!still) { unmark(S.bad.f === 'k' ? edKeys.field : edAcc.field); S.bad = null; }
        else S.bad.m = still;
      }

      // status line: mode + counts + what to do next
      var m = message(p);
      var sig = [m.k, m.n, m.tone, p.mode, S.accs.length, S.keys.length, p.uniq.length, LANG()].join('|');
      if (sig !== S.lastMsg) {
        S.lastMsg = sig;
        var both = S.keys.length && S.accs.length;
        // two stable rows (mode + counts, then the message in a reserved 2-line area): the buttons
        // below never jump when the message changes, e.g. right after a key check
        status.className = 'kt-status' + (m.tone ? ' is-' + m.tone : '') + (both ? ' has-mode' : '');
        stTop.hidden = !both;
        clear(stTop);
        if (both) {
          add(stTop, [
            h('span', { class: 'kt-mode', title: T(p.mode === 'pair' ? 'kt_mode_pair_tip' : 'kt_mode_fill_tip') }, [
              ico(p.mode === 'pair' ? 'merge' : 'stack'), h('span', { text: T(p.mode === 'pair' ? 'kt_mode_pair' : 'kt_mode_fill') })]),
            h('span', { class: 'kt-status__n', text: TP('kt_n_accounts', S.accs.length) + ' · ' + TP('kt_n_keys', p.uniq.length) })]);
        }
        setText(stMsg.firstChild, say(m));
      }
      paintIssues(issues, p.issues, S.issuesOpen, function () { S.issuesOpen = !S.issuesOpen; paintForm(); });

      // estimate + buttons. The buttons are never disabled for what the boxes hold: a press says what is
      // missing (one marked box), so nothing ever looks like a dead button. Only a running send disables them.
      var n = p.rows.length, down = outage();
      est.hidden = !n;
      est.textContent = n ? TP('kt_est', p.credits) : '';
      est.classList.toggle('is-over', p.shortBy > 0);
      label(bSend, n ? TP('kt_btn_redeem', n) : T('kt_btn_redeem0'));
      block(bSend, down || S.maint || S.paused || S.closed);
      block(bCheck, down);
      bCheck.classList.toggle('kt-cta', !!p.unchecked && !p.issues.length && !down);
      paintPreview();
    }
    function paintIssues(box, list, open, toggle) {
      // rebuilt only when what it says changes (its "Show all" button must not be replaced under a click)
      var sig = LANG() + '|' + (open ? 1 : 0) + '|' + list.map(function (it) { return it.box + it.row + ':' + it.code + ':' + (it.ref || ''); }).join(',');
      if (box._sig === sig) return;
      box._sig = sig;
      clear(box);
      box.hidden = !list.length;
      if (!list.length) return;
      var lim = open ? list.length : 4;
      add(box, h('p', { class: 'kt-issues__h' }, [ico('alert'), h('span', { text: TP('kt_issues_title', list.length) })]));
      var ul = h('ul', { class: 'kt-issues__list' });
      list.slice(0, lim).forEach(function (it) {
        var where = it.box === 'k' ? T('kt_box_keys') : (it.box === 'a' ? T('kt_box_acc') : '');
        add(ul, h('li', null, [
          h('span', { class: 'kt-issue__at' }, [where ? h('span', { text: where + ' · ' }) : null, h('span', { text: T('kt_p_row', { r: it.row }) })]),
          h('span', { class: 'kt-issue__msg', text: issueText(it.code, it.ref) }),
        ]));
      });
      box.appendChild(ul);
      if (list.length > 4) add(box, h('button', { type: 'button', class: 'kt-link kt-issues__more', onclick: toggle, text: open ? T('kt_issues_less') : T('kt_issues_more', { n: list.length }) }));
    }

    var KSTATE = {
      ok: ['ok', 'kt_k_ok'], short: ['warn', 'kt_k_short'], empty: ['warn', 'kt_k_empty'], missing: ['err', 'kt_k_missing'], merged: ['err', 'kt_k_merged'],
      disabled: ['err', 'kt_k_disabled'], unused: ['q', 'kt_k_unused'], unchecked: ['q', 'kt_k_unchecked'],
    };
    var RSTATE = {
      ready: ['ok', 'kt_r_ready'], invalid: ['err', 'kt_r_invalid'], unchecked: ['q', 'kt_r_unchecked'], nokey: ['warn', 'kt_r_nokey'],
      missing: ['err', 'kt_r_key_missing'], merged: ['err', 'kt_r_key_merged'], disabled: ['err', 'kt_r_key_disabled'], short: ['warn', 'kt_r_key_short'],
      empty: ['warn', 'kt_r_key_empty'], keybad: ['err', 'kt_r_keybad'], unused: ['q', 'kt_r_unchecked'],
    };
    /* The preview keeps its parts: the heading, the key chips (at most 20, rewritten when they change) and a table
       whose rows are reused while their content is the same. Typing in a 200-row box changes one or two rows, so a
       keystroke re-renders those, not 200 (at 4x CPU a full rebuild was a long task on every key). */
    var pvTip = h('p', { class: 'kt-sec__tip' });
    var pvHead = h('div', { class: 'kt-sec' }, [h('h4', { kt: 'kt_prev_title' }), pvTip]);
    var pvChips = h('div', { class: 'kt-kchips' });
    var pvBody = h('div', { class: 'kt-tbody' });
    var pvTbl = h('div', { class: 'kt-tbl kt-tbl--prev', role: 'table', 'data-kt-aria': 'kt_prev_title' }, [
      h('div', { class: 'kt-tr kt-th', role: 'row' }, [
        h('span', { role: 'columnheader', kt: 'kt_col_row' }), h('span', { role: 'columnheader', kt: 'kt_col_email' }),
        h('span', { role: 'columnheader', kt: 'kt_col_key' }), h('span', { role: 'columnheader', kt: 'kt_col_status' })]),
      pvBody]);
    var pvRows = new Map(), pvLang = '';       // row signature -> its element; the language the static parts show
    function pvRow(r) {
      var st = RSTATE[r.st] || RSTATE.unchecked;
      return h('div', { class: 'kt-tr', role: 'row' }, [
        h('span', { class: 'kt-td-row mono', role: 'cell', text: String(r.row) }),
        h('bdi', { class: 'kt-td-email', role: 'cell', dir: 'ltr', text: r.email || '—', title: r.email || null }),
        h('bdi', { class: 'kt-td-key mono', role: 'cell', dir: 'ltr', text: r.hint || '—' }),
        h('span', { class: 'kt-td-st', role: 'cell' }, chip(st[0], T(st[1]))),
      ]);
    }
    function paintPreview() {
      var p = S.plan;
      var any = p.keys.some(function (k) { return !!k.info; });
      preview.hidden = !any || !p.rows.length && !p.keys.length;
      if (preview.hidden) {
        if (preview.firstChild) { clear(preview); clear(pvBody); pvRows.clear(); pvChips._sig = ''; }
        return;
      }
      var lang = LANG();
      if (!preview.firstChild) { add(preview, [pvHead, pvChips, pvTbl]); pvLang = ''; }
      if (pvLang !== lang) { pvLang = lang; translate(preview); }
      setText(pvTip, T(p.mode === 'pair' ? 'kt_mode_pair_tip' : 'kt_mode_fill_tip'));
      var csig = lang + '|' + p.keys.map(function (k) {
        return [k.hint, k.state, k.short, k.info && k.info.exists && !k.info.bad ? k.info.credits : '-', k.rows].join(':');
      }).join(',');
      if (pvChips._sig !== csig) {
        pvChips._sig = csig;
        clear(pvChips);
        p.keys.forEach(function (k) {
          var st = KSTATE[k.state] || KSTATE.unchecked;
          var stText = k.state === 'short' ? T('kt_k_short', { n: fmtN(k.short) }) : T(st[1]);
          var meta = [];
          if (k.info && k.info.exists && !k.info.bad) meta.push(TP('kt_n_credits', k.info.credits));
          if (k.rows) meta.push(TP('kt_n_rows', k.rows));
          add(pvChips, h('div', { class: 'kt-kchip is-' + st[0] }, [
            h('i', { class: 'kt-dot', 'aria-hidden': 'true' }),
            h('bdi', { class: 'kt-kchip__key mono', dir: 'ltr', text: k.hint }),
            meta.length ? h('span', { class: 'kt-kchip__meta', text: meta.join(' · ') }) : null,
            h('span', { class: 'kt-kchip__st', text: stText }),
          ]));
        });
      }
      pvTbl.hidden = !p.rows.length;
      var want = [], next = new Map();
      p.rows.forEach(function (r) {
        var sig = [r.row, r.email || '', r.hint || '', r.st, lang].join('|');   // the row number is in it: never shared
        var el = pvRows.get(sig) || pvRow(r);
        next.set(sig, el);
        want.push(el);
      });
      pvRows = next;
      for (var i = 0; i < want.length; i++) {
        var cur = pvBody.children[i];
        if (cur !== want[i]) pvBody.insertBefore(want[i], cur || null);
      }
      while (pvBody.children.length > want.length) pvBody.removeChild(pvBody.lastElementChild);
    }

    /* ---------- key check for the preview ---------- */
    function keysNeeded(p) {
      if (!S.accs.length) return p.keys.filter(function (k) { return !k.info; }).slice(0, MAX_BATCH_KEYS).map(function (k) { return k.key; });
      if (p.mode === 'pair') return p.keys.filter(function (k) { return !k.info && k.rows; }).map(function (k) { return k.key; });
      var out = [], started = false;
      for (var i = 0; i < p.keys.length && out.length < CHUNK; i++) {
        if (!p.keys[i].info) { started = true; out.push(p.keys[i].key); } else if (started) break;
      }
      return out;
    }
    function runCheck() {
      if (S.checking) return;
      if (outage()) { sayOutage(); return; }
      var p = computePlan();
      // nothing checkable: the Keys box is marked (wrong lines alongside good ones are skipped, never sent)
      if (!p.uniq.length) { setBad('k', keysBad(p, false) || { k: 'kt_s_need_keys' }); return; }
      var need = keysNeeded(p);
      if (!need.length) {   // everything fresh: re-check these keys so the preview reflects now
        need = (S.accs.length ? p.keys.filter(function (k) { return k.rows; }) : p.keys).slice(0, MAX_BATCH_KEYS).map(function (k) { return k.key; });
        need.forEach(function (k) { keyCache.delete(k); });
      }
      if (!need.length) { toast('info', T('kt_s_need_keys')); return; }
      var tok = ++S.checkTok, tried = {};
      S.checking = true;
      busy(bCheck, true, T('kt_btn_checking'));
      var loop = function () {
        need.forEach(function (k) { tried[k] = 1; });
        return checkKeys(need, {
          alive: function () { return tok === S.checkTok; },
          onChunk: function () { onKeysInput(); },   // re-read the box: a key the server refused (bad_key) is now a wrong line
          onWait: function (s) { if (tok === S.checkTok) label(bCheck, s > 0 ? T('kt_wait_s', { t: fmtWait(s) }) : T('kt_btn_checking')); },
        }).then(function (res) {
          if (tok !== S.checkTok) return null;
          if (res.stopped) return res;
          var p2 = computePlan();
          // fill mode: keep going down the list until every account has a key (never ask twice for one key)
          var more = keysNeeded(p2).filter(function (k) { return !tried[k]; });
          if (more.length && p2.unchecked) { need = more; return loop(); }
          return res;
        });
      };
      loop().then(function (res) {
        if (tok !== S.checkTok) return;
        S.checking = false;
        busy(bCheck, false);
        label(bCheck, T('kt_btn_check')); bCheck._lab.setAttribute('data-kt', 'kt_btn_check');
        onKeysInput();
        if (res && res.stopped && res.stopped !== 'cancel') toast('err', T('kt_chk_fail'), stopText(res));
        else if (S.plan.ready && !S.batch) {
          var prevTop = preview.getBoundingClientRect().top;
          if (prevTop > innerHeight - 120) revealY(preview);
        }
      });
    }

    /* ---------- submit ---------- */
    function confirmMany(p) {
      var dl = h('dl', { class: 'kt-sumlist' }, [
        h('dt', { kt: 'kt_cf_accounts' }), h('dd', { class: 'mono', text: String(p.rows.length) }),
        h('dt', { kt: 'kt_cf_keys' }), h('dd', { class: 'mono', text: String(p.nKeys) }),
        h('dt', { kt: 'kt_cf_credits' }), h('dd', { class: 'mono', text: fmtN(p.credits) }),
      ]);
      var body = h('div', { class: 'kt-cf' }, [dl, h('p', { class: 'modal__text', kt: 'kt_cf_body' })]);
      return dialog({ title: TP('kt_cf_title', p.rows.length), body: body, actions: [
        { label: T('kt_back'), kind: 'ghost', value: false },
        { label: TP('kt_btn_redeem', p.rows.length), kind: 'primary', value: true, focus: true },
      ] }).then(function (v) { return v === true; });
    }
    function sigOf(rows) { return rows.map(function (r) { return r.key + '|' + r.email.toLowerCase(); }).join('\n'); }
    function rowsOf(p) { return p.rows.map(function (r) { return { row: r.row, key: r.key, email: r.email, password: r.acc.password, totp: r.acc.totp, codes: r.acc.codes }; }); }
    /* one row as sent: the 2FA key, or method "backup" + the two codes (KS2) */
    function wire(r) {
      var o = { key: r.key, email: r.email, password: r.password };
      if (r.codes) { o.method = 'backup'; o.codes = r.codes.slice(0, 2); } else o.totp = r.totp;
      return o;
    }
    function submit() {
      var p = S.plan;
      if (S.sending || !p) return;
      if (outage()) { sayOutage(); return; }
      if (S.maint || S.paused || S.closed) { toast('err', T(S.maint ? 'kt_s_maint' : S.paused ? 'kt_s_paused_wait' : 'kt_s_closed')); return; }
      // the first thing that is wrong, in reading order: the Keys box, the Accounts box, the check, what it found
      var bad = keysBad(p, false), f = 'k';
      if (!bad) { bad = accsBad(); f = 'a'; }
      if (!bad && p.unchecked) { toast('info', T('kt_s_check')); focusQuiet(bCheck); return; }
      if (!bad) { bad = keysBad(p, true); f = 'k'; }
      if (bad) { setBad(f, bad); return; }
      if (!p.ready) { toast('info', T('kt_s_check')); focusQuiet(bCheck); return; }
      var go = p.rows.length > 20 ? confirmMany(p) : Promise.resolve(true);
      go.then(function (ok) {
        if (!ok || S.sending || S.batch) return;
        var cur = S.plan;                              // what the boxes hold now (the dialog may have taken a while)
        if (!cur || !cur.ready) return;
        var rows = rowsOf(cur);
        var sig = sigOf(rows);
        if (!S.cid || S.cidSig !== sig || now() - S.cidAt > IDEM_TTL) { S.cid = uid(); S.cidSig = sig; S.cidAt = now(); }
        sendRows(rows, S.cid, null);
      });
    }
    /* POST /api/v1/orders/batch. A lost reply (no answer, a gateway error page) is retried with the SAME client
       id: the server answers with the existing batch, so nothing is ever sent twice. A 409 in_progress means that
       same client id is being accepted by another request this very moment (a double press): its answer is ours. */
    function postBatch(rows, cid) {
      var payload = { client_batch: cid, rows: rows.map(wire) };
      var tries = 0, holds = 0;
      var attempt = function () {
        return call('POST', '/api/v1/orders/batch', payload).then(function (r) {
          var d = r.data || {};
          // a 2xx whose body did not arrive whole (app.js hands over {}) DID run: asked again with the same id.
          // No popup while it retries: the busy button says it is sending (CONTRACT 13.2)
          if ((lostReply(r) || (r.status >= 200 && r.status < 300 && !d.batch)) && ++tries <= 3) {
            return sleep(1200 * tries).then(function () { return upAgain(15000); }).then(attempt);
          }
          if (r.status === 409 && d.error === 'in_progress' && ++holds <= 3) {
            return sleep(Math.min(15, Math.max(2, num(d.retry) || 5)) * 1000).then(attempt);
          }
          payload = null;
          if (tries && r.status === 503) r.unsure = true;   // asked again after a lost answer: no word on the first
          return r;
        });
      };
      return attempt();
    }
    function sendRows(rows, cid, resend) {
      S.sending = true;
      var b = resend ? resend.btn : bSend;
      busy(b, true, T('kt_btn_sending'));
      if (!resend) bCheck.disabled = true;
      return postBatch(rows, cid).then(function (r) {
        S.sending = false;
        busy(b, false);
        if (!resend) bCheck.disabled = false;
        if (S.repaint) { S.repaint = false; paintResults(true); }
        var d = r.data || {};
        if (r.status >= 200 && r.status < 300 && d.batch) {
          if (resend) { S.rcid = null; onResent(String(d.batch), rows); } else onAccepted(String(d.batch), rows);
          return;
        }
        var code = String(d.error || (r.status === 0 ? 'network' : 'bad_request'));
        // a lost reply keeps its client id, so pressing again cannot create a second batch; a real refusal
        // (4xx, our own 503 busy / unavailable) started nothing, so the next press is a new batch
        var lost = r.unsure || lostReply(r) || (r.status === 409 && code === 'in_progress') || (r.status >= 200 && r.status < 300);
        if (!lost) { if (resend) S.rcid = null; else S.cid = null; }
        if (lost) {
          toast('err', T('kt_e_title_net'), T(code === 'in_progress' ? 'kt_e_batch_hold' : 'kt_e_network'));
          return;
        }
        if (r.status === 400 && code === 'bad_rows' && Array.isArray(d.rows)) {
          if (resend) { toast('err', T('kt_e_bad_rows')); return; }
          d.rows.forEach(function (x) { var src = rows[Number(x.line) - 1]; if (src) S.srv.set(src.row, String(x.code || 'bad_format')); });
          S.issuesOpen = true;
          recompute();
          toast('err', T('kt_e_bad_rows'));
          revealY(issues);
          return;
        }
        var title = T('kt_e_title');
        if (code === 'rate_limited') toast('err', title, T('kt_e_rate', { t: fmtWait(d.retry || 60) }));
        else if (code === 'batch_running') toast('err', title, T('kt_e_batch_running'));
        else if (code === 'too_many_keys') toast('err', title, T('kt_e_too_many_keys'));
        else if (code === 'busy') toast('err', title, T('kt_e_busy'));
        else if (code === 'orders_paused' || code === 'maintenance' || code === 'service_closed') { toast('err', title, codeText(code)); loadStatus(true); }
        else if (code === 'unavailable' || r.status >= 500) toast('err', title, T('kt_e_unavailable'));
        else toast('err', title, codeText(code, 'kt_e_generic'));
      });
    }
    function armCreds() {
      clearTimeout(S.credsTimer);
      S.credsTimer = setTimeout(function () { S.creds.clear(); paintResults(); }, CRED_TTL);
    }
    function onAccepted(id, rows) {
      // credentials stay in memory only, and only so unsent rows can be sent again (10 min max)
      S.creds.clear();
      rows.forEach(function (r) { S.creds.set(r.row, { key: r.key, email: r.email, password: r.password, totp: r.totp, codes: r.codes, at: now() }); });
      armCreds();
      // the Accounts box is emptied at once: credentials never linger on screen
      edAcc.ta.value = ''; S.accs = []; S.srv.clear(); S.cid = null;
      rows.forEach(function (r) { keyCache.delete(r.key); });
      S.batch = {
        at: now(), gone: false, restored: false,
        parts: [{ id: id, map: rows.map(function (r) { return r.row; }), done: false }],
        rows: rows.map(function (r) { return { row: r.row, hint: hintOf(r.key), email: r.email, state: 'queued', id: '', code: '', tries: 0, part: id, live: null }; }),
      };
      S.liveOff = false; S.liveFails = 0;
      save(); recompute(); showResults();             // the results table is the confirmation: no popup (CONTRACT 13.2)
      pollSoon(800);
    }
    function onResent(id, rows) {
      var b = S.batch;
      if (!b) return;
      b.parts.push({ id: id, map: rows.map(function (r) { return r.row; }), done: false });
      rows.forEach(function (r) {
        var x = byRow(r.row);
        if (x) { x.state = 'queued'; x.code = ''; x.part = id; x.tries = (x.tries || 0) + 1; }
      });
      save(); paintResults();                         // the rows turn "Queued" again in place: no popup (CONTRACT 13.2)
      pollSoon(800);
    }
    function byRow(n) { var b = S.batch; if (!b) return null; for (var i = 0; i < b.rows.length; i++) if (b.rows[i].row === n) return b.rows[i]; return null; }
    function save() {
      var b = S.batch;
      if (!b) { ss.set(SS_BATCH, null); return; }
      ss.set(SS_BATCH, {
        v: 1, at: b.at, gone: b.gone,
        parts: b.parts.map(function (p) { return { id: p.id, map: p.map, done: p.done }; }),
        rows: b.rows.map(function (r) { return { row: r.row, hint: r.hint, email: r.email, id: r.id, state: r.state, code: r.code, tries: r.tries, part: r.part }; }),
      });
    }
    function restore() {
      var s = ss.get(SS_BATCH);
      if (!s || s.v !== 1 || !Array.isArray(s.parts) || !s.parts.length || !Array.isArray(s.rows) || now() - num(s.at) > BATCH_TTL) {
        if (s) ss.set(SS_BATCH, null);
        return;
      }
      S.batch = {
        at: num(s.at), gone: !!s.gone, restored: true,
        parts: s.parts.map(function (p) { return { id: String(p.id), map: (p.map || []).map(Number), done: !!p.done }; }),
        rows: s.rows.map(function (r) {
          return { row: num(r.row), hint: String(r.hint || ''), email: String(r.email || ''), id: String(r.id || ''), state: String(r.state || 'queued'),
            code: String(r.code || ''), tries: num(r.tries), part: String(r.part || ''), live: null };
        }),
      };
      var ids = [];
      S.batch.rows.forEach(function (r) { if (r.id && !S.tracked.has(r.id)) { S.tracked.add(r.id); ids.push({ id: r.id, hint: r.hint, email: r.email }); } });
      if (ids.length) track(ids);   // the Live panel follows them again (track is idempotent per id)
      showResults();
      pollSoon(300);
      liveSoon(1500);
    }
    function track(list) { try { if (CTX.track && list.length) CTX.track(list); } catch (e) { /* ignore */ } }

    /* ---------- batch progress: GET /api/v1/orders/batch/{id} every 2 s ---------- */
    function pollSoon(ms) { clearTimeout(S.pollT); S.pollT = setTimeout(pollBatch, ms); }
    function pollBatch() {
      var b = S.batch;
      if (!b) return;
      if (document.hidden) return;                    // visibilitychange resumes it
      var parts = b.parts.filter(function (p) { return !p.done; });
      if (!parts.length) return;
      var failed = false;
      var seq = Promise.resolve();
      parts.forEach(function (p) {
        seq = seq.then(function () {
          if (S.batch !== b) return;
          return call('GET', '/api/v1/orders/batch/' + encodeURIComponent(p.id), null, true).then(function (r) {
            if (S.batch !== b) return;
            if (r.status === 200 && r.data && Array.isArray(r.data.rows)) mergePart(p, r.data);
            else if (r.status === 404) { p.done = true; b.gone = true; }
            else failed = true;
          });
        });
      });
      seq.then(function () {
        if (S.batch !== b) return;
        save(); paintResults();
        if (b.parts.some(function (p) { return !p.done; })) {
          S.pollFails = failed ? S.pollFails + 1 : 0;
          pollSoon(failed ? Math.min(15000, 2000 * Math.pow(2, S.pollFails)) : 2000);
        } else onBatchDone();
        liveSoon(S.liveOn ? 4000 : 1200);
      });
    }
    function mergePart(p, d) {
      var fresh = [];
      d.rows.forEach(function (sr) {
        var orig = p.map[Number(sr.line) - 1];
        if (orig == null) return;
        var r = byRow(orig);
        if (!r || (r.part && r.part !== p.id)) return;      // a later resend owns this row
        r.state = String(sr.state || r.state);
        if (sr.id) r.id = String(sr.id);
        r.code = sr.code ? String(sr.code) : '';
        // a created or refused row can never be sent again: its password and 2FA key leave memory now
        if (r.state === 'created' || r.state === 'rejected') S.creds.delete(orig);
        if (r.state === 'created' && r.id && !S.tracked.has(r.id)) { S.tracked.add(r.id); fresh.push({ id: r.id, hint: r.hint, email: r.email }); }
        // refused dup_account: the account's earlier (finished) order on this key - shown in Live tasks like the
        // Redeem tab does (audit X1); the row itself stays "Refused" with its words
        if (r.state === 'rejected' && r.code === 'dup_account' && r.id && !S.tracked.has(r.id)) { S.tracked.add(r.id); fresh.push({ id: r.id, hint: r.hint, email: r.email }); }
      });
      if (d.state === 'done') p.done = true;
      if (Array.isArray(d.keys)) p.keys = d.keys;
      if (fresh.length) track(fresh);
    }
    function onBatchDone() {
      var b = S.batch;
      if (!b || b.finished) return;
      b.finished = true;
      // keep only what "Send again" can still use
      S.creds.forEach(function (c, row) {
        var r = byRow(row);
        if (!r || (r.state !== 'not_sent' && r.state !== 'not_received')) S.creds.delete(row);
      });
      if (!S.creds.size) clearTimeout(S.credsTimer);
      var c = counts();
      // the results' tiles say it where the visitor looks; a popup only when the Bulk tab is not on screen (CONTRACT 13.2)
      if (!visible(results)) toast(c.created ? 'ok' : 'info', T('kt_t_done'), [c.created ? TP('kt_n_created', c.created) : '', c.refused ? TP('kt_n_refused', c.refused) : '', c.notsent ? TP('kt_n_notsent', c.notsent) : ''].filter(Boolean).join(' · '));
      paintResults();
    }

    /* ---------- live state of the created orders: POST /api/v1/orders/status ---------- */
    function liveSoon(ms) { clearTimeout(S.liveT); if (!S.liveOff) S.liveT = setTimeout(pollLive, ms); }
    function pollLive() {
      var b = S.batch;
      if (!b || S.liveOff) return;
      var open = b.rows.filter(function (r) { return r.id && r.state === 'created' && !liveEnded(r.live); });   // (a refused row's id is an earlier order)
      if (!open.length) return;
      if (!visible(el)) { liveSoon(8000); return; }
      call('POST', '/api/v1/orders/status', { ids: open.map(function (r) { return r.id; }).slice(0, 200) }, true).then(function (r) {
        if (S.batch !== b) return;
        if (r.status === 200 && r.data && Array.isArray(r.data.orders)) {
          S.liveFails = 0; S.liveOn = true;
          var byId = {};
          b.rows.forEach(function (x) { if (x.id) byId[x.id] = x; });
          r.data.orders.forEach(function (o) {
            var x = o && byId[o.id];
            if (x) x.live = { state: String(o.state || ''), kind: String(o.kind || ''), msg: o.msg || null, refunded: num(o.refunded), charged: num(o.charged) };
          });
          paintResults();
        } else if (r.status === 404 || r.status === 405) { S.liveOff = true; paintResults(); return; }
        else S.liveFails++;
        liveSoon(S.liveFails ? Math.min(60000, 10000 * Math.pow(2, S.liveFails)) : 2000);   // owner 4 Dec: every 2 s
      });
    }

    /* ---------- painting: results ---------- */
    function showResults() {
      form.hidden = true; results.hidden = false;
      paintLead(); paintResults(true);
    }
    function counts() {
      var c = { total: 0, activated: 0, running: 0, failed: 0, refunded: 0, created: 0, refused: 0, notsent: 0, pending: 0 };
      var b = S.batch;
      if (!b) return c;
      b.rows.forEach(function (r) {
        c.total++;
        if (r.state === 'created') {
          c.created++;
          var L = r.live;
          if (liveOk(L)) c.activated++;
          else if (L && LIVE_BAD[L.state]) { c.failed++; if (L.refunded > 0) c.refunded++; }
          else if (L && L.state === 'unknown') c.unknown = (c.unknown || 0) + 1;   // not "running" (audit X2 LOW-1)
          else c.running++;
        } else if (r.state === 'rejected') c.refused++;
        else if (r.state === 'not_sent' || r.state === 'not_received') c.notsent++;
        else c.pending++;
      });
      return c;
    }
    var BSTATE = {
      queued: ['q', 'kt_st_queued'], sending: ['run', 'kt_st_sending'], created: ['run', 'kt_st_created'], rejected: ['err', 'kt_st_rejected'],
      uncertain: ['warn', 'kt_st_uncertain'], not_sent: ['warn', 'kt_st_not_sent'], not_received: ['warn', 'kt_st_not_received'],
    };
    var LSTATE = {
      activated: ['ok', 'kt_st_activated'], link_ready: ['run', 'kt_st_offer'], failed: ['err', 'kt_st_failed'], sub_failed: ['err', 'kt_st_failed'],
      bad_login: ['err', 'kt_st_failed'], cancelled: ['cancel', 'kt_st_cancelled'], verify: ['warn', 'kt_st_verify'], unknown: ['warn', 'st_unknown'],
      queued: ['q', 'kt_st_in_queue'], running: ['run', 'kt_st_running'], subscribing: ['run', 'kt_st_running'], waiting: ['run', 'kt_st_running'],
    };
    function rowView(r) {
      var L = r.state === 'created' ? r.live : null;
      var st = liveOk(L) ? LSTATE.activated : ((L && LSTATE[L.state]) || BSTATE[r.state] || ['q', 'kt_st_queued']);
      var note = '';
      if (r.state === 'rejected') note = codeText(r.code, 'kt_c_rejected');
      else if (r.state === 'uncertain') note = T('kt_n_uncertain');
      else if (r.state === 'not_sent') note = T('kt_n_not_sent');
      else if (r.state === 'not_received') note = T('kt_n_not_received');
      else if (L && L.state === 'unknown') note = T('k_unknown_note');
      else if (L && L.state === 'cancelled') note = liveNote(L.msg) || T(L.refunded > 0 ? 'k_cancelled_refunded' : 'k_cancelled_note');   // by the service; "refunded" only when it was
      else if (L && LIVE_BAD[L.state]) {
        note = liveNote(L.msg) || T(L.state === 'verify' ? 'kt_c_needs_verify' : 'kt_c_failed');
        if (L.refunded > 0) note += ' ' + T('kt_note_refunded');
      }
      return { tone: st[0], label: T(st[1]), note: note, sending: r.state === 'sending' };
    }
    function resendable() {
      var b = S.batch;
      if (!b) return [];
      return b.rows.filter(function (r) {
        var c = S.creds.get(r.row);
        return (r.state === 'not_sent' || r.state === 'not_received') && c && now() - c.at < CRED_TTL && (r.tries || 0) < 2;
      });
    }
    function resultsSig() {
      var b = S.batch;
      return [LANG(), S.liveOn ? 1 : 0, S.creds.size, b.gone ? 1 : 0, b.parts.map(function (p) { return p.done ? 1 : 0; }).join(''),
        b.rows.map(function (r) { return [r.state, r.id, r.code, r.tries, r.live ? r.live.state + ':' + r.live.refunded + ':' + mkey(r.live.msg) : ''].join(','); }).join(';')].join('|');
    }
    var mkey = function (m) { return m && typeof m === 'object' ? String(m.code || '') : ''; };
    /* the results keep their header, its buttons and the resend button: a live update never replaces a
       button under the pointer (a click whose press and release land on different elements is lost) */
    var resIcon = h('span', { class: 'kt-res-ico' });
    var resTitle = h('span');
    var resMeta = h('p', { class: 'kt-res-meta' });
    var bExp = fidOf(btn('btn btn--ghost btn--sm', 'kt_export', 'download', function () { exportResults(); }), 'exp');
    var bNew = fidOf(btn('btn btn--ghost btn--sm', 'kt_new_batch', 'refresh', function () { newBatch(); }), 'new');
    var resBody = h('div', { class: 'kt-res-body' });
    var bResend = watchWidth(fidOf(btn('btn btn--primary kt-btn-resend', null, 'send', function () { resend(bResend); }), 'resend'));
    var resFoot = h('div', { class: 'kt-res-foot', hidden: true }, [bResend]);
    /* the summary tiles are made once per view (the batch's own figures / the live outcome), then only their numbers
       and words change: the running tile carries the page's Processing symbol and the waiting one its Queue symbol
       (app.js CTX.sym, when it has them; they rest while the count is 0), which so keep turning through every live
       update instead of starting over */
    var TILES = {
      live: [['ok', 'kt_sum_activated'], ['run', 'kt_sum_running', 'lc'], ['err', 'kt_sum_failed'], ['q', 'kt_sum_refunded']],
      batch: [['run', 'kt_sum_created'], ['err', 'kt_sum_refused'], ['warn', 'kt_sum_notsent'], ['q', 'kt_sum_pending', 'hg']],
    };
    var resTiles = { live: h('div', { class: 'kt-tiles kt-tiles--4', hidden: true }), batch: h('div', { class: 'kt-tiles kt-tiles--4', hidden: true }) };
    function paintTiles(view, nums) {
      var box = resTiles[view];
      if (!box.firstChild) {
        TILES[view].forEach(function (t) {
          var num = h('b', { class: 'mono' }), word = h('span');
          var sym = null;
          try { sym = t[2] && CTX && typeof CTX.sym === 'function' ? CTX.sym(t[2]) : null; } catch (e) { sym = null; }
          var tile = h('div', { class: 'kt-tile is-' + t[0] }, [num, sym ? h('div', { class: 'kt-tile__l' }, [sym, word]) : word]);
          tile._num = num; tile._word = word; tile._sym = sym;
          box.appendChild(tile);
        });
      }
      Array.prototype.forEach.call(box.children, function (tile, i) {
        setText(tile._num, String(nums[i]));
        setText(tile._word, T(TILES[view][i][1]));
        if (tile._sym) { try { if (CTX.symRest) CTX.symRest(tile._sym, !nums[i]); } catch (e) { /* ignore */ } }
      });
      resTiles.live.hidden = view !== 'live';
      resTiles.batch.hidden = view !== 'batch';
    }
    add(results, [
      h('div', { class: 'kt-res-head' }, [
        h('div', { class: 'kt-res-title' }, [h('h3', null, [resIcon, resTitle]), resMeta]),
        h('div', { class: 'kt-res-acts' }, [bExp, bNew]),
      ]),
      resTiles.live, resTiles.batch, resBody, resFoot,
    ]);
    function paintResults(force) {
      var b = S.batch;
      if (!b || results.hidden) return;
      if (S.sending) { S.repaint = true; return; }         // the resend button is busy: repaint when it is done
      var sig = resultsSig();
      if (!force && sig === S.resSig) return;              // nothing changed: keep the screen still
      S.resSig = sig;
      var c = counts();
      var running = b.parts.some(function (p) { return !p.done; });
      if (resIcon._run !== running) {                      // swap the spinner / seal only when the state flips
        resIcon._run = running;
        clear(resIcon).appendChild(running ? spinner() : seal());
      }
      setText(resTitle, running ? T('kt_res_running') : T('kt_res_done'));
      setText(resMeta, TP('kt_n_accounts', c.total) + ' · ' + T('kt_res_started', { t: clock(b.at) }));
      clear(resBody);
      var out = resBody;                                   // everything below is rebuilt (no buttons in it)

      // summary: live outcome when the Live data is available, otherwise what the batch knows
      if (S.liveOn) paintTiles('live', [c.activated, c.running + c.pending, c.failed + c.refused, c.refunded]);
      else paintTiles('batch', [c.created, c.refused, c.notsent, c.pending]);
      var bar = h('div', { class: 'kt-bar', 'aria-hidden': 'true' });
      [['ok', c.activated], ['run', c.running + c.pending], ['err', c.failed + c.refused], ['warn', c.notsent]].forEach(function (s) {
        if (!s[1]) return;
        var seg = h('i', { class: 'is-' + s[0] });
        seg.style.flexGrow = String(s[1]);
        bar.appendChild(seg);
      });
      out.appendChild(bar);
      var line = [];
      if (c.activated) line.push(TP('kt_n_activated', c.activated));
      if (c.running + c.pending) line.push(TP('kt_n_running', c.running + c.pending));
      if (c.failed) line.push(TP('kt_n_failed', c.failed));
      if (c.refunded) line.push(TP('kt_n_refunded', c.refunded));
      if (c.refused) line.push(TP('kt_n_refused', c.refused));
      if (c.notsent) line.push(TP('kt_n_notsent', c.notsent));
      out.appendChild(h('p', { class: 'kt-sumline', role: 'status', text: line.join(' · ') }));

      // notes
      var unsent = b.rows.filter(function (r) { return r.state === 'not_sent' || r.state === 'not_received'; });
      var can = resendable();
      var notes = [];
      if (b.gone) notes.push(['warn', T('kt_expired')]);
      if (unsent.length && !can.length) {
        var maxed = unsent.some(function (r) { return (r.tries || 0) >= 2; });
        notes.push(['warn', T(b.restored && !S.creds.size ? 'kt_resend_gone' : (maxed ? 'kt_resend_max' : 'kt_resend_expired'))]);
      } else if (can.length) notes.push(['info', T('kt_creds_note')]);
      if (!S.liveOn && c.created) notes.push(['info', T('kt_tracking')]);
      notes.forEach(function (n) {
        out.appendChild(h('div', { class: 'note-row kt-note is-' + n[0] }, [ico(n[0] === 'warn' ? 'alert' : 'info'), h('span', { text: n[1] })]));
      });

      // rows
      var tbl = h('div', { class: 'kt-tbl kt-tbl--res', role: 'table', 'data-kt-aria': 'kt_a_results' });
      add(tbl, h('div', { class: 'kt-tr kt-th', role: 'row' }, [
        h('span', { role: 'columnheader', kt: 'kt_col_row' }), h('span', { role: 'columnheader', kt: 'kt_col_email' }),
        h('span', { role: 'columnheader', kt: 'kt_col_key' }), h('span', { role: 'columnheader', kt: 'kt_col_status' })]));
      var body = h('div', { class: 'kt-tbody' });
      b.rows.forEach(function (r) {
        var v = rowView(r);
        add(body, h('div', { class: 'kt-tr' + (v.note ? ' has-note' : ''), role: 'row' }, [
          h('span', { class: 'kt-td-row mono', role: 'cell', text: String(r.row) }),
          h('span', { class: 'kt-td-email', role: 'cell' }, [
            h('bdi', { dir: 'ltr', text: r.email, title: r.email }),
            r.id ? h('small', { class: 'mono kt-oid', text: '#' + r.id.slice(0, 8) }) : null]),
          h('span', { class: 'kt-td-key mono', role: 'cell' }, [h('bdi', { dir: 'ltr', text: r.hint }),
            r.id ? h('small', { class: 'kt-oid kt-oid--k', dir: 'ltr', text: ' · #' + r.id.slice(0, 8) }) : null]),
          h('span', { class: 'kt-td-st', role: 'cell' }, [v.sending ? spinner() : null, chip(v.tone, v.label)]),
          v.note ? h('span', { class: 'kt-td-note', role: 'cell', text: v.note }) : null,
        ]));
      });
      tbl.appendChild(body);
      out.appendChild(tbl);
      translate(tbl);

      var showResend = can.length > 0 && !running;
      if (!showResend && resFoot.contains(document.activeElement)) { try { bNew.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
      resFoot.hidden = !showResend;
      if (showResend) label(bResend, TP('kt_resend_n', can.length));
      block(bResend, outage());
      translate(bExp.parentNode);
    }
    function resend(b) {
      if (S.sending) return;
      if (outage()) { sayOutage(); return; }
      var list = resendable();
      if (!list.length) { paintResults(); return; }
      var rows = list.map(function (r) { var c = S.creds.get(r.row); return { row: r.row, key: c.key, email: c.email, password: c.password, totp: c.totp, codes: c.codes }; });
      // a new batch for these rows; a press after a lost reply reuses its id (the server returns that batch)
      var sig = sigOf(rows);
      if (!S.rcid || S.rcidSig !== sig || now() - S.rcidAt > IDEM_TTL) { S.rcid = uid(); S.rcidSig = sig; S.rcidAt = now(); }
      sendRows(rows, S.rcid, { btn: b });
    }
    function exportResults() {
      var b = S.batch;
      if (!b) return;
      var rows = [[T('kt_csv_row'), T('kt_csv_key'), T('kt_csv_email'), T('kt_csv_status'), T('kt_csv_order'), T('kt_csv_note')]];
      b.rows.forEach(function (r) {
        var v = rowView(r);
        rows.push([r.row, r.hint, r.email, v.label, r.id || '', v.note]);   // never a result link
      });
      exportDialog(T('kt_exp_title'), rows, 'bulk-results');
    }
    function newBatch() {
      var go = S.creds.size && resendable().length ? dialog({ title: T('kt_new_title'), body: h('p', { class: 'modal__text', kt: 'kt_new_body' }), actions: [
        { label: T('kt_back'), kind: 'ghost', value: false, focus: true }, { label: T('kt_new_batch'), kind: 'primary', value: true }] }) : Promise.resolve(true);
      go.then(function (ok) {
        if (!ok) return;
        clearMarks();
        clearTimeout(S.pollT); clearTimeout(S.liveT); clearTimeout(S.credsTimer);
        S.creds.clear(); S.batch = null; S.rcid = null; S.liveOn = false; S.liveOff = false; S.resSig = ''; save();
        results.hidden = true; clear(resBody); resFoot.hidden = true; form.hidden = false;   // the header and its buttons stay built
        paintLead(); recompute();
        try { edAcc.ta.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
      });
    }

    /* ---------- the key checker ---------- */
    function onChkInput() {
      var rows = parseKeyLines(edChk.value()), seen = {}, list = [], iss = [], dupes = 0;
      rows.forEach(function (k) {
        if (k.err) { iss.push({ box: '', row: k.row, code: k.err }); return; }
        if (seen[k.key]) { dupes++; return; }
        seen[k.key] = 1; list.push(k.key);
      });
      var C = S.chk;
      C.keys = list; C.issues = iss; C.dupes = dupes; C.lines = rows.length;
      var m = new Map();
      rows.forEach(function (k) {
        if (k.err) m.set(k.row, 'bad');
        else { var x = keyCache.get(k.key); if (x) m.set(k.row, x.bad || !x.exists || !x.active ? 'bad' : (x.credits >= S.cost - 1e-9 ? 'ok' : 'warn')); }
      });
      edChk.gutter(m);
      edChk.count(list.length, list.length > MAX_CHECK);
      if (C.bad) {                                   // the marked box: valid by any route -> unmarked
        var still = chkBad();
        if (!still) { unmark(edChk.field); C.bad = null; } else C.bad = still;
      }
      paintChkControls();
    }
    /* the checker's box: empty, or not one line that could be a key (wrong lines next to good ones are skipped) */
    function chkBad() {
      var C = S.chk;
      if (!C.lines) return { k: 'kt_chk_s_empty' };
      if (!C.keys.length) return { k: 'kt_s_fix', sub: C.issues[0] ? issueLine(C.issues[0]) : '' };
      return null;
    }
    function paintChkControls() {
      var C = S.chk, n = Math.min(C.keys.length, MAX_CHECK);
      var bits = [];
      if (C.bad && !C.running) bits.push(say(C.bad));
      else {
        if (C.running) bits.push(C.wait > 0 ? T('kt_wait_s', { t: fmtWait(C.wait) }) : T('kt_chk_progress', { d: C.done, n: C.total }));
        else if (C.stopped) bits.push(T('kt_chk_partial', { d: C.done, n: C.total }));
        if (C.dupes) bits.push(TP('kt_chk_dupes', C.dupes));
        if (C.keys.length > MAX_CHECK) bits.push(T('kt_chk_over', { n: C.keys.length }));
      }
      setText(chkInfo, bits.join(' · '));
      chkInfo.hidden = !bits.length;
      chkInfo.classList.toggle('is-bad', !!C.bad && !C.running);
      if (!C.running) label(bChk, n ? TP('kt_btn_check_n', n) : T('kt_btn_check0'));
      block(bChk, outage());
      paintIssues(chkIssues, C.issues, C.issuesOpen, function () { C.issuesOpen = !C.issuesOpen; paintChkControls(); });
    }
    function runChecker() {
      var C = S.chk;
      if (C.running) return;
      if (outage()) { sayOutage(); return; }
      var bad = chkBad();
      if (bad) {
        C.bad = bad;
        paintChkControls();
        markBad(edChk.field, chkInfo);
        toast('err', say(bad), bad.sub || '');
        return;
      }
      var list = C.keys.slice(0, MAX_CHECK);
      if (!list.length) return;
      // a re-check always asks again (balances change); results fill in chunk by chunk
      list.forEach(function (k) { keyCache.delete(k); });
      chkRows.clear();
      var tok = ++C.tok;
      C.running = true; C.ran = true; C.done = 0; C.total = list.length; C.wait = 0; C.stopped = null; C.list = list; C.filter = C.filter || 'all';
      busy(bChk, true, T('kt_chk_progress', { d: 0, n: list.length }));
      paintChkControls(); paintChecker();
      checkKeys(list, {
        alive: function () { return tok === C.tok; },
        onChunk: function (d) { C.done = Math.min(d, C.total); C.wait = 0; label(bChk, T('kt_chk_progress', { d: C.done, n: C.total })); paintChkControls(); paintChecker(); onChkInput(); },
        onWait: function (s) { C.wait = s; label(bChk, s > 0 ? T('kt_wait_s', { t: fmtWait(s) }) : T('kt_chk_progress', { d: C.done, n: C.total })); paintChkControls(); },
      }).then(function (res) {
        if (tok !== C.tok) return;
        C.running = false; C.wait = 0;
        busy(bChk, false);
        C.stopped = res.stopped && res.stopped !== 'cancel' ? res : null;
        if (C.stopped) toast('err', T('kt_chk_fail'), stopText(res));
        paintChkControls(); paintChecker(); onChkInput();
      });
    }
    function classify(x) {
      if (!x) return 'pending';
      if (x.bad || !x.exists || x.category === 'invalid') return 'missing';
      if (!x.active || x.category === 'disabled') return 'disabled';
      if (x.category === 'active' || x.open) return 'active';
      if (x.category === 'refunded') return 'refunded';
      if (x.category === 'used') return 'used';
      if (x.category === 'available') return 'avail';
      return x.credits >= S.cost - 1e-9 ? 'avail' : 'used';
    }
    var CSTATE = {
      avail: ['ok', 'kt_f_avail'],
      refunded: ['ok', 'kt_f_refunded'],
      active: ['run', 'kt_f_active'],
      used: ['warn', 'kt_f_used'],
      missing: ['err', 'kt_f_missing'],
      disabled: ['err', 'kt_f_disabled'],
      pending: ['q', 'kt_f_pending'],
    };
    function setFilter(f) {
      if (FILTERS.indexOf(f) < 0) f = 'all';
      S.chk.filter = f;
      paintChecker();
      var b = chkFilters.querySelector('.gsw__b[data-f="' + f + '"]');
      if (b && chkFilters.scrollWidth > chkFilters.clientWidth + 1) {   // a narrow phone scrolls the switch: keep the choice in view
        var l = b.offsetLeft - 8, r = b.offsetLeft + b.offsetWidth + 8;
        if (l < chkFilters.scrollLeft) chkFilters.scrollLeft = l;
        else if (r > chkFilters.scrollLeft + chkFilters.clientWidth) chkFilters.scrollLeft = r - chkFilters.clientWidth;
      }
    }
    /* a fade at the switch's edge while more segments are out of view (narrow phones) */
    function filterEdges() {
      var over = chkFilters.scrollWidth > chkFilters.clientWidth + 1;
      chkFilters.classList.toggle('is-scroll', over);
      chkFilters.classList.toggle('is-end', !over || chkFilters.scrollLeft + chkFilters.clientWidth >= chkFilters.scrollWidth - 2);
    }
    chkFilters.addEventListener('scroll', filterEdges, { passive: true });
    if (typeof ResizeObserver === 'function') new ResizeObserver(filterEdges).observe(chkFilters);
    function chkItems() {
      var C = S.chk, out = [];
      // a key the server refused for its format (400 bad_key) is a line to fix (it is listed with the other wrong
      // lines above the results, in the same words), never a result row or a "checked" key
      (C.list || []).forEach(function (k) {
        var x = keyCache.get(k);
        if (x && x.bad) return;
        out.push({ i: out.length + 1, key: k, hint: hintOf(k), x: x, cls: classify(x) });
      });
      return out;
    }
    function copyShown() {
      var keys = (S.chk.shown || []).map(function (it) { return it.key; });
      if (!keys.length) return;
      copyText(keys.join('\n')).then(function (ok) { if (ok) flashCopied(chkCopy); else toast('err', T('kt_copy_fail')); });   // the button says Copied (13.2)
    }
    function exportChecker() {
      if (S.chk.running) return;
      var rows = [['#', T('kt_csv_key'), T('kt_csv_status'), T('kt_csv_credits'), T('kt_csv_total')]];
      chkItems().forEach(function (it) { rows.push([it.i, it.hint, T(CSTATE[it.cls][1]), it.x && it.x.exists && !it.x.bad ? fmtN(it.x.credits) : '', it.x && it.x.exists && !it.x.bad ? fmtN(it.x.total) : '']); });
      exportDialog(T('kt_exp_title_keys'), rows, 'key-check');
    }
    function paintChecker() {
      var C = S.chk;
      if (!C.ran || !C.list) { chkOut.hidden = true; return; }
      var wasHidden = chkOut.hidden;
      chkOut.hidden = false;
      var items = chkItems();
      var n = { all: items.length, avail: 0, refunded: 0, active: 0, used: 0, missing: 0, disabled: 0, pending: 0 }, credits = 0;
      items.forEach(function (it) { n[it.cls]++; if (it.x && it.x.exists && !it.x.bad && it.x.active) credits += it.x.credits; });
      var checked = items.length - n.pending;
      clear(chkTiles);
      add(chkTiles, [
        h('div', { class: 'kt-tile' }, [h('b', { class: 'mono', text: checked + (n.pending ? ' / ' + items.length : '') }), h('span', { kt: 'kt_tile_checked' })]),
        h('div', { class: 'kt-tile is-ok' }, [h('b', { class: 'mono', text: String(n.avail + n.refunded) }), h('span', { kt: 'kt_tile_valid' })]),
        h('div', { class: 'kt-tile is-run' }, [h('b', { class: 'mono', text: fmtN(credits) }), h('span', { kt: 'kt_tile_credits' })]),
      ]);
      chkProg.hidden = !C.running;
      chkProg.firstChild.style.transform = 'scaleX(' + (C.total ? C.done / C.total : 0) + ')';
      // filters: a segment shows when it has keys (All always); the chosen one never hides
      if (C.filter !== 'all' && !n[C.filter] && !C.running) C.filter = 'all';
      fBtns.forEach(function (b) {
        var f = b.getAttribute('data-f');
        var hide = f !== 'all' && !n[f] && C.filter !== f;
        if (b.hidden !== hide) b.hidden = hide;
        setAttr(b, 'aria-pressed', C.filter === f);
        setText(b.lastChild, n[f]);
      });
      syncSwitch(chkFilters);
      filterEdges();
      if (wasHidden) requestAnimationFrame(function () { syncSwitch(chkFilters); filterEdges(); });
      var q = C.search || '';
      var shown = items.filter(function (it) {
        if (C.filter !== 'all' && it.cls !== C.filter) return false;
        if (q && it.key.toLowerCase().indexOf(q) < 0 && it.hint.toLowerCase().indexOf(q) < 0) return false;
        return true;
      });
      C.shown = shown;
      chkCopy.disabled = !shown.length;
      chkExp.disabled = C.running;
      // rows are reused while their key's state is unchanged: the copy / "Use this key" buttons stay put
      // while a long check is still filling in the rest of the list
      var want = shown.map(function (it) {
        var x = it.x;
        var lt = x && x.latestTask;
        var ltSig = lt ? [lt.status, lt.queue_position, lt.eta_min_minutes, lt.eta_max_minutes].join(':') : '';
        var sig = [it.i, it.cls, x ? x.credits + '/' + x.total + (x.merged ? 'm' : '') + ':' + ltSig : '', LANG()].join('|');
        var c = chkRows.get(it.key);
        if (!c || c.sig !== sig) { c = { sig: sig, el: kRow(it) }; chkRows.set(it.key, c); }
        return c.el;
      });
      if (!want.length) want = [chkEmpty];
      for (var i = 0; i < want.length; i++) {
        var cur = chkList.children[i];
        if (cur !== want[i]) chkList.insertBefore(want[i], cur || null);
      }
      while (chkList.children.length > want.length) chkList.removeChild(chkList.lastElementChild);
      translate(chkTiles); translate(chkFilters.parentNode); translate(chkEmpty);
      fitActions();
    }
    /* the 'Use this key' column is as wide as its button in this language (every row is its own grid, so the
       width is set once on the list and rows without the button keep exactly the same columns) */
    function fitActions() {
      var u = chkList.querySelector('.kt-use');
      if (!u || !u.offsetWidth) return;
      var w = Math.max(128, Math.ceil(u.getBoundingClientRect().width));
      if (chkList._actW !== w) { chkList._actW = w; chkList.style.setProperty('--kt-act', w + 'px'); }
    }
    var chkRows = new Map();                       // key -> { sig, el }
    var chkEmpty = h('p', { class: 'kt-empty', kt: 'kt_chk_none' });
    function kRow(it) {
      var st = CSTATE[it.cls];
      var x = it.x;
      var credits = x && x.exists && !x.bad ? fmtN(x.credits) + ' / ' + fmtN(x.total) : '—';
      var cp = h('button', { type: 'button', class: 'kt-icon-btn', 'data-kt-aria': 'kt_copy_key', 'data-kt-title': 'kt_copy_key', onclick: function () {
        copyText(it.key).then(function (ok) {
          if (!ok) { toast('err', T('kt_copy_fail')); return; }
          cp.classList.add('is-copied'); setTimeout(function () { cp.classList.remove('is-copied'); }, 1400);
        });
      } }, [ico('copy'), ico('check', 'kt-ico--done')]);
      var canUse = (it.cls === 'avail' || it.cls === 'refunded' || (it.cls === 'active' && x && x.credits > 0));
      var use = canUse ? btn('btn btn--quiet btn--sm kt-use', 'kt_use_key', 'arrow', function () { try { if (CTX.useKey) CTX.useKey(it.key); } catch (e) { /* ignore */ } }, true) : null;
      var lt = x && x.latestTask;
      var metaBits = [];
      if (lt && lt.queue_position) metaBits.push(T('kt_chk_queue', { p: lt.queue_position + (lt.queue_total ? '/' + lt.queue_total : '') }));
      if (lt && (lt.eta_min_minutes != null || lt.eta_max_minutes != null)) {
        var mn = lt.eta_min_minutes != null ? Number(lt.eta_min_minutes) : Number(lt.eta_max_minutes);
        var mx = lt.eta_max_minutes != null ? Number(lt.eta_max_minutes) : mn;
        metaBits.push(mn === mx ? T('kt_eta_single', { n: mn }) : T('kt_eta_range', { min: Math.min(mn, mx), max: Math.max(mn, mx) }));
      }
      var row = h('div', { class: 'kt-krow is-' + st[0], role: 'listitem' }, [
        h('span', { class: 'kt-krow__n mono', text: String(it.i) }),
        h('span', { class: 'kt-krow__key' }, [h('bdi', { class: 'mono', dir: 'ltr', text: it.hint }), cp]),
        h('span', { class: 'kt-krow__st' }, [
          chip(st[0], x && x.bad ? T('kt_tr_f_bad') : (x && x.merged ? T('kt_k_merged') : T(st[1]))),
          metaBits.length ? h('small', { class: 'kt-krow__eta mono', text: metaBits.join(' · ') }) : null,
        ]),
        h('span', { class: 'kt-krow__cr mono', dir: 'ltr' }, [h('b', { text: credits }), x && x.exists && !x.bad ? h('small', { kt: 'kt_credits_word' }) : null]),
        h('span', { class: 'kt-krow__act' }, use),
      ]);
      translate(row);
      return row;
    }

    /* ---------- lifecycle ---------- */
    document.addEventListener('visibilitychange', function () {
      if (document.hidden || !S.batch) return;
      if (S.batch.parts.some(function (p) { return !p.done; })) pollSoon(0);
      liveSoon(500);
    });
    function relang() {
      clearMarks();
      translate(root);
      paintLead(); paintMaint();
      S.lastMsg = '';
      recompute();
      if (!S.checking) { label(bCheck, T('kt_btn_check')); bCheck._lab.setAttribute('data-kt', 'kt_btn_check'); }
      paintResults();
      paintChkControls(); paintChecker();
      syncSwitch(sw); syncSwitch(chkFilters);
    }
    /* the page's outage state flipped: repaint every control; back up -> carry on at once (no reload) */
    onHealth(function (down) {
      paintMaint(); S.lastMsg = ''; recompute(); paintChkControls(); paintResults(true);
      if (down) return;
      loadStatus(true);
      if (S.batch) { if (S.batch.parts.some(function (p) { return !p.done; })) { S.pollFails = 0; pollSoon(0); } S.liveFails = 0; liveSoon(300); }
    });
    document.addEventListener('gem:status', function (e) {
      var d = (e && e.detail && e.detail.status) || null;
      if (!d) return;
      var rem = e.detail.remaining;
      var changed = (S.maint !== !!d.maintenance) || (S.paused !== !!d.orders_paused) || (S.closed !== (d.accepting === false && !d.maintenance && !d.orders_paused));
      S.maint = !!d.maintenance;
      S.paused = !!d.orders_paused;
      S.pauseRem = rem != null ? rem : (d.pause_remaining_seconds != null ? num(d.pause_remaining_seconds) : null);
      S.closed = d.accepting === false && !S.maint && !S.paused;
      paintMaint();
      if (changed) { S.lastMsg = ''; recompute(); }
    });
    function onShow() {
      clearMarks();                     // back on the tab: no red box left from before
      S.lastMsg = ''; recompute(); paintChkControls();
      loadStatus(false);
      // the panel was display:none until now: place the pills on the real sizes
      syncSwitch(sw); syncSwitch(chkFilters);
      requestAnimationFrame(function () { syncSwitch(sw); syncSwitch(chkFilters); fitActions(); });
      if (S.batch) { if (S.batch.parts.some(function (p) { return !p.done; })) pollSoon(0); liveSoon(300); }
    }
    translate(root);
    restore();
    paintLead();
    recompute();
    paintChkControls();
    syncSwitch(sw);
    loadStatus(true);
    // CX: the keys in the editor (memory only) - the page's Cancel finds a tracked order's key by its hint
    function keys() { return S.keys.filter(function (k) { return k && !k.err && k.key; }).map(function (k) { return k.key; }); }
    return { mode: 'bulk', el: el, relang: relang, onShow: onShow, keys: keys };
  }

  /* ======================================================================= */
  /*  MERGE: 2-100 keys into ONE new key (KS2 - replaces Transfer balance)    */
  /* ======================================================================= */
  /* The activation service merges keys itself: every key merged stops working and ONE new key comes back, holding all
     their credits; every key's order history moves to it. It cannot be undone and the service has no way to ask
     for the same merge twice, so: one press = one POST /api/v1/keys/merge with a client_merge id; the server keeps the
     reply under that id, and a retry of the same request (a lost reply, a cut body, "still running") sends the SAME
     id, which returns the stored reply - never a second merge. */

  /* A reply that may be lost after the server got the request: no answer at all, or a gateway / server error page
     (500, 502, 504). A 503 is a real answer that started nothing: our own "busy" or "unavailable" (the owner's
     maintenance switch answers before any work) or the gateway's own refusal. 502 "merge_unsure" is our server's own
     answer too (it could not tell whether the service merged): never asked again by itself. */
  function lostReply(r) {
    return r.status === 0 || (r.status >= 500 && r.status !== 503 && !(r.data && r.data.error === 'merge_unsure'));
  }
  /* Before a lost answer is asked again: one lost answer turns the page's outage state on (app.js health.fail), and
     while it is on, app.js answers a CD-key POST itself (503 unavailable, nothing sent). So the retry first waits - up
     to `ms` - for the page to reach the server again (its own probe clears the state within seconds). A 503 that still
     comes back to such a retry says nothing about the first request (it may have done the work): the caller keeps its
     id and says "no result yet" (r.unsure). */
  function upAgain(ms) {
    var end = now() + ms;
    return new Promise(function (res) { (function tick() { if (!outage() || now() > end) res(); else setTimeout(tick, 400); })(); });
  }

  /* Many keys pasted at once (KS1 5.1): from a chat or a sheet they come separated by spaces, commas, semicolons,
     "|" or tabs. A line that holds several keys becomes one key per line, so every key has its own row number (the
     gutter, the counter and the row messages all count the same rows). A line that is ONE key with stray spaces or
     look-alike dashes inside stays one key (normKey cleans it, as before); a piece that is no key keeps a line of its
     own, so it shows as a wrong row instead of silently disappearing. */
  function splitKeys(line) {
    var t = line.trim();
    if (!t || !/[\s,;|]/.test(t)) return [line];
    var out = [], buf = '';
    var flush = function () { if (buf) { out.push(buf); buf = ''; } };
    t.split(/[,;|]+/).forEach(function (seg) {
      seg = seg.trim();
      if (!seg) return;
      // KS2: the key shape takes groups of any length, so two whole keys apart by a space also read as one long key
      // once the space is gone: whole keys apart by spaces are split first, a key with a stray space inside joined after
      var toks = seg.split(/\s+/);
      if (toks.length > 1 && toks.every(function (tok) { return keyOk(normKey(tok)); })) { flush(); toks.forEach(function (tok) { out.push(tok); }); return; }
      if (keyOk(normKey(seg))) { flush(); out.push(seg); return; }
      toks.forEach(function (tok) {
        if (!tok) return;
        if (buf && keyOk(normKey(buf + tok))) { out.push(normKey(buf + tok)); buf = ''; return; }   // a key cut by a space
        if (keyOk(normKey(tok))) { flush(); out.push(tok); return; }
        buf += (buf ? ' ' : '') + tok;
      });
      flush();
    });
    flush();
    return out.length ? out : [line];
  }
  /* the box's text with every many-keys line laid out one key per line -> {text, caret} (caret: where the end of the
     caret's line went), or null when nothing changes */
  function splitMany(text, caret) {
    var lines = String(text || '').split('\n'), out = [], changed = false, len = 0, at = -1;
    var cl = caret == null ? -1 : String(text).slice(0, caret).split('\n').length - 1;
    lines.forEach(function (ln, i) {
      var parts = splitKeys(ln);
      if (parts.length > 1) changed = true;
      parts.forEach(function (p) { out.push(p); len += p.length + 1; });
      if (i === cl) at = len - 1;
    });
    if (!changed) return null;
    var s = out.join('\n');
    return { text: s, caret: at < 0 ? s.length : Math.min(at, s.length) };
  }

  /* KS2 (audit X2 MED-1): a merge whose answer has not been seen keeps its client_merge in this browser for 24 h (the
     server keeps that answer as long), under hashes of its keys - never the keys themselves. After a reload or in a new
     tab, Merge with those keys in the box asks for that answer (the new key) with the same id and the same keys in the
     same order; it is dropped once an answer is definite (the result shown, or a real refusal). */
  var MG_LS = 'gem_merge', MG_TTL = 24 * 3600 * 1000, MG_MAX = 50;
  function mgAll() {
    var o = {}, out = {}, n = now();
    try { o = JSON.parse(localStorage.getItem(MG_LS) || '{}') || {}; } catch (e) { o = {}; }
    for (var k in o) { var e = o[k]; if (e && typeof e.cid === 'string' && Array.isArray(e.order) && n - num(e.at) < MG_TTL) out[k] = e; }
    return out;
  }
  function mgSave(o) {
    try { if (Object.keys(o).length) localStorage.setItem(MG_LS, JSON.stringify(o)); else localStorage.removeItem(MG_LS); } catch (e) { /* blocked */ }
  }
  function sha(txt) {
    try {
      if (!(window.crypto && crypto.subtle && window.TextEncoder)) return Promise.resolve('');
      return crypto.subtle.digest('SHA-256', new TextEncoder().encode(txt)).then(function (b) {
        return Array.prototype.map.call(new Uint8Array(b), function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
      }, function () { return ''; });
    } catch (e) { return Promise.resolve(''); }
  }
  function keyHashes(keys) { return Promise.all(keys.map(function (k) { return sha('merge-key\n' + k); })); }
  /* store (before the send): -> its id ('' when this browser cannot keep it) */
  function mgKeep(keys, cid) {
    return keyHashes(keys).then(function (hs) {
      if (hs.some(function (x) { return !x; })) return '';
      var id = hs.slice().sort().join('').slice(0, 64), all = mgAll();
      all[id] = { cid: cid, at: now(), order: hs };
      var ids = Object.keys(all);
      if (ids.length > MG_MAX) ids.sort(function (a, b) { return all[a].at - all[b].at; }).slice(0, ids.length - MG_MAX).forEach(function (x) { delete all[x]; });
      mgSave(all);
      return id;
    }, function () { return ''; });
  }
  function mgDrop(id) { if (!id) return; var all = mgAll(); if (all[id]) { delete all[id]; mgSave(all); } }
  /* the keys in the box -> {id, cid, keys} of a kept merge made of (some of) them, in its own order, or null */
  function mgFind(keys) {
    var all = mgAll(), ids = Object.keys(all);
    if (!ids.length || keys.length < 2) return Promise.resolve(null);
    return keyHashes(keys).then(function (hs) {
      var byHash = {};
      hs.forEach(function (x, i) { if (x) byHash[x] = keys[i]; });
      for (var i = 0; i < ids.length; i++) {
        var e = all[ids[i]];
        if (e.order.length >= 2 && e.order.every(function (x) { return byHash[x] != null; })) {
          return { id: ids[i], cid: e.cid, keys: e.order.map(function (x) { return byHash[x]; }) };
        }
      }
      return null;
    }, function () { return null; });
  }

  function Merge(el, opts) {
    var R = {
      rows: [], checked: '', checking: false, tok: 0, sending: false,
      cid: null, cidSig: '', cidAt: 0,          // one client_merge per list of keys, reused by a retry of the same request
      mgId: '', resume: null, resumeTok: 0,     // MED-1: this merge's kept entry; a kept merge the box's keys make up
      rej: new Map(),                           // key -> what the server refused it for at the last press (key_busy ...)
      result: null, bad: null,                  // bad: the marked box {m} (item 1e)
    };

    // "Add the key from Redeem": the Redeem tab's checked key as the first line
    var useCur = h('button', { type: 'button', class: 'kt-link kt-usecur kt-link--guide', hidden: true, onclick: function () {
      var k = currentKey();
      if (!k || R.sending) return;
      var v = edSrc.ta.value.replace(/^\s+/, '');
      edSrc.set(k + (v ? '\n' + v : ''));
      focusQuiet(edSrc.ta);
    } }, [ico('key'), h('span', { kt: 'kt_mg_use_current' })]);
    var edSrc = Editor({ label: 'kt_mg_keys', hint: 'kt_mg_keys_hint', max: MAX_MERGE, ph: 'kt_keys_ph', importable: false, cls: 'kt-box--src', rows: 5, keys: true, onInput: onInput,
      extra: useCur,
      onRaw: function (e) {                        // a paste / drop / fill of many keys: one per line at once
        var v = edSrc.ta.value, grew = v.length - srcLen > 1;
        srcLen = v.length;
        if (grew || (e && /^insertFrom(Paste|Drop)|^insertReplacementText/.test(e.inputType || ''))) splitBox();
      },
      onBlur: function () { if (splitBox()) onInput(); } });   // typed separators: laid out when the box is left
    var srcLen = 0;
    function splitBox() {
      var ta = edSrc.ta, focused = document.activeElement === ta;
      var r = splitMany(ta.value, focused ? ta.selectionStart : null);
      if (!r) return false;
      ta.value = r.text; srcLen = r.text.length;
      if (focused) { try { ta.setSelectionRange(r.caret, r.caret); } catch (e) { /* old engine */ } }
      return true;
    }
    var rules = h('ul', { class: 'kt-rules', 'data-kt-aria': 'kt_mg_rules' }, [
      h('li', null, [ico('stack'), h('span', { kt: 'kt_mg_w1' })]),
      h('li', { class: 'is-bad' }, [ico('undo'), h('span', { kt: 'kt_mg_w2' })]),
      h('li', null, [ico('hold'), h('span', { kt: 'kt_mg_w3' })]),
    ]);
    var stMsg = h('p', { class: 'kt-status__msg', id: msgId('mg') }, h('span'));
    var status = h('div', { class: 'kt-status kt-status--tr', 'aria-live': 'polite' }, stMsg);
    var issues = h('div', { class: 'kt-issues', hidden: true });
    var est = h('p', { class: 'kt-est mono is-empty', text: ' ' });
    var bCheck = watchWidth(fidOf(btn('btn btn--quiet', 'kt_mg_check', 'refresh', function () { runCheck(); }), 'check'));
    var bMerge = watchWidth(fidOf(btn('btn btn--primary btn--lg kt-btn-move', 'kt_mg_btn0', 'merge', function () { merge(); }), 'merge'));
    var actions = h('div', { class: 'kt-actions' }, [h('div', { class: 'kt-actions__info' }, [est]), h('div', { class: 'kt-actions__btns' }, [bCheck, bMerge])]);
    var preview = h('section', { class: 'kt-flow-wrap', hidden: true });
    var form = h('div', { class: 'kt-form' }, [edSrc.root, rules, status, issues, actions, preview]);
    var result = h('section', { class: 'kt-tr-result', hidden: true, 'aria-live': 'polite' });
    var downBox = h('div', { class: 'kt-banner is-bad', role: 'status', hidden: true }, [ico('alert'), h('span')]);
    var root = h('div', { class: 'kt kt--merge' }, [
      h('div', { class: 'kt-top' }, [h('div', { class: 'kt-top__text' }, [h('h2', { class: 'kt-h', kt: 'kt_mg_h' }), h('p', { class: 'kt-lead', kt: 'kt_mg_lead' })])]),
      downBox, form, result,
    ]);
    el.appendChild(root);

    function currentKey() { try { return normKey(CTX.getKey ? CTX.getKey() || '' : ''); } catch (e) { return ''; } }
    function parse() {
      var rows = parseKeyLines(edSrc.value()), seen = {};
      rows.forEach(function (r) {
        if (r.err) { r.flag = 'bad'; return; }
        var u = r.key.toUpperCase();
        if (seen[u]) { r.flag = 'dup'; r.ref = seen[u]; return; }
        seen[u] = r.row;
      });
      R.rows = rows;
      return rows;
    }
    function rowOf(key, fallback) {
      for (var i = 0; i < R.rows.length; i++) if (R.rows[i].key === key) return R.rows[i].row;
      return fallback;
    }
    function sig() { return R.rows.map(function (r) { return r.key; }).join(','); }
    /* the state of every key: from the input itself (bad / dup), the server's refusal at the last press, or a fresh
       balance check. A key with 0 credits can be merged (the service allows it): it is "ok" with +0. */
    function keyState(r) {
      if (r.flag) return r.flag;
      var rej = R.rej.get(r.key);
      if (rej) return rej === 'key_busy' ? 'busy' : (rej === 'key_missing' ? 'missing' : (rej === 'key_merged' ? 'merged' : (rej === 'key_disabled' ? 'disabled' : (rej === 'key_locked' ? 'locked' : 'refused'))));
      var x = fresh(r.key);   // (open: the check says the key has an order still queued or running - the merge would refuse it)
      return !x ? 'unchecked' : (x.bad ? 'bad' : (x.merged ? 'merged' : (!x.exists ? 'missing' : (!x.active ? 'disabled' : (x.open ? 'busy' : 'ok')))));
    }
    function build() {
      var src = R.rows.map(function (r) {
        var st = keyState(r), x = st === 'ok' ? fresh(r.key) : null;
        return { row: r.row, key: r.key, hint: r.hint, st: st, credits: x ? x.credits : 0, ref: r.ref };
      });
      var ok = src.filter(function (s) { return s.st === 'ok'; });
      var total = ok.reduce(function (a, s) { return a + s.credits; }, 0);
      var checked = R.checked === sig() && !src.some(function (s) { return s.st === 'unchecked'; });
      return { src: src, ok: ok, total: total, checked: checked };
    }
    function onInput() {
      parse();
      paint();
      lookResume();
    }
    /* is there a kept merge (its answer never seen) made of keys in the box? (asked after typing settles) */
    var resumeT = 0;
    function lookResume() {
      clearTimeout(resumeT);
      resumeT = setTimeout(function () {
        var keys = usableKeys(), sg = keys.join(','), tok = ++R.resumeTok;
        mgFind(keys).then(function (f) {
          if (tok !== R.resumeTok) return;
          var had = !!R.resume;
          R.resume = f ? { sig: sg, id: f.id, cid: f.cid, keys: f.keys } : null;
          if (had || R.resume) paint();
        });
      }, 200);
    }
    function usableKeys() {
      var out = [];
      R.rows.forEach(function (r) { if (!r.flag && out.indexOf(r.key) < 0) out.push(r.key); });
      return out;
    }
    var FLAG = {
      bad: ['err', 'kt_tr_f_bad'], dup: ['err', 'kt_tr_f_dup'], missing: ['err', 'kt_tr_f_missing'], disabled: ['err', 'kt_tr_f_disabled'],
      busy: ['err', 'kt_mg_f_busy'], locked: ['err', 'kt_mg_f_locked'], refused: ['err', 'kt_mg_f_refused'], merged: ['err', 'kt_mg_f_merged'],
      unchecked: ['q', 'kt_k_unchecked'], ok: ['ok', 'kt_tr_f_ok'],
    };
    var SKIP = { bad: 1, dup: 1, missing: 1, merged: 1, disabled: 1, busy: 1, locked: 1, refused: 1 };
    var TYPO = { bad: 1, dup: 1 };                 // wrong as typed (never sent)

    /* ---------- one invalid box (item 1e) ---------- */
    function skipLine(s) { return T('kt_p_row', { r: s.row }) + ' — ' + (s.st === 'dup' ? T('kt_tr_p_dup', { r: s.ref }) : T(FLAG[s.st][1])); }
    /* what is wrong with the keys box: as typed; with full=true also what the check / the last press found */
    function srcBad(v, full) {
      var n = R.rows.length;
      if (!n) return { k: 'kt_mg_e_need' };
      if (n > MAX_MERGE) return { k: 'kt_mg_e_over' };
      var usable = v.src.filter(function (s) { return !TYPO[s.st]; });
      if (!usable.length) {
        var first = v.src.filter(function (s) { return TYPO[s.st]; })[0];
        return { k: 'kt_mg_e_fix', sub: first ? skipLine(first) : '' };
      }
      if (usable.length < 2) return { k: 'kt_mg_e_need2' };
      if (full && v.checked && v.ok.length < 2) return { k: 'kt_mg_e_few' };
      return null;
    }
    function setBad(m) {
      R.bad = { m: m };
      paint();
      markBad(edSrc.field, stMsg);
      toast('err', say(m), m.sub || '');
    }
    function clearMarks() { if (R.bad) { unmark(edSrc.field); R.bad = null; } }

    function paint() {
      var v = build();
      var n = R.rows.length;
      if (R.bad) {                                     // valid by any route -> unmarked; still wrong -> its words now
        var still = srcBad(v, true) || (R.bad.m.k === 'kt_mg_e_rejected' && v.src.some(function (s) { return s.st === 'busy' || s.st === 'locked' || s.st === 'refused'; }) ? R.bad.m : null);
        if (!still) { unmark(edSrc.field); R.bad = null; } else R.bad.m = still;
      }
      edSrc.count(n, n > MAX_MERGE);
      var m = new Map();
      v.src.forEach(function (s) {
        var mk = s.st === 'ok' ? 'ok' : (s.st === 'unchecked' ? '' : 'bad');
        if (mk) m.set(s.row, mk);
      });
      edSrc.gutter(m);
      var cur = currentKey(), down = outage();
      useCur.hidden = !cur || R.sending || R.rows.some(function (r) { return r.key === cur; });
      downBox.hidden = !down;
      setText(downBox.lastChild, down ? T('kt_s_down') : '');
      // nothing can be edited while a merge is on its way: the result must describe what was sent
      edSrc.ta.readOnly = R.sending;
      root.classList.toggle('is-sending', R.sending);

      // every key that will not be merged, with its reason: input problems first known, the check's after
      paintSkips(v.src.filter(function (s) { return SKIP[s.st]; }));

      // the status line: what is going on, the marked box's problem, or what to do next (typing never turns it red -
      // only a press on a wrong box does)
      var nUse = v.src.filter(function (s) { return !TYPO[s.st]; }).length;
      var msg, tone = '';
      if (R.sending) { msg = T('kt_mg_s_merging'); tone = 'info'; }
      else if (R.checking) { msg = T('kt_btn_checking'); tone = 'info'; }
      else if (down) { msg = T('kt_s_down'); tone = 'bad'; }
      else if (R.resume && R.resume.sig === usableKeys().join(',')) { msg = T('kt_mg_s_resume'); tone = 'info'; }
      else if (R.bad) { msg = say(R.bad.m); tone = 'bad'; }
      else if (!n) msg = T('kt_mg_s_empty');
      else if (n > MAX_MERGE) { msg = T('kt_mg_e_over'); tone = 'warn'; }
      else if (nUse < 2) { msg = T('kt_mg_e_need2'); tone = 'info'; }
      else if (!v.checked) { msg = T('kt_mg_s_check'); tone = 'info'; }
      else if (v.ok.length < 2) { msg = T('kt_mg_e_few'); tone = 'warn'; }
      else { msg = T('kt_mg_s_ready'); tone = 'ok'; }
      setAttr(status, 'class', 'kt-status kt-status--tr' + (tone ? ' is-' + tone : ''));
      setText(stMsg.firstChild, msg);

      var showEst = v.checked && v.ok.length >= 2;
      // before the check: how many keys will be looked at (the rows refused as typed are not counted: they are listed)
      var showN = !showEst && nUse > 0 && n <= MAX_MERGE && !v.checked;
      est.classList.toggle('is-empty', !showEst && !showN);   // keeps its line: the buttons beside it never move
      setText(est, showEst ? TP('kt_mg_total', v.total) : (showN ? TP('kt_mg_count', nUse) : ' '));
      // never disabled for what the box holds (a press says what is missing); only while the other one works
      if (!bMerge._busy) bMerge.disabled = R.checking;
      if (!bCheck._busy) bCheck.disabled = R.sending;
      block(bMerge, down); block(bCheck, down);
      bCheck.classList.toggle('kt-cta', !v.checked && nUse >= 2 && !R.sending && !down);
      paintPreview(v);
    }
    /* every key that will not be merged, with its row and reason. A long list (a paste of 100 keys) shows its first 5
       and "Show all"; it is rebuilt only when what it says changes (its button must not be replaced under a click) */
    var skipsOpen = false;
    function paintSkips(list) {
      var sg = LANG() + '|' + (skipsOpen ? 1 : 0) + '|' + list.map(function (s) { return s.row + ':' + s.st + ':' + (s.ref || ''); }).join(',');
      if (issues._sig === sg) return;
      issues._sig = sg;
      clear(issues);
      issues.hidden = !list.length;
      if (!list.length) { skipsOpen = false; return; }
      issues.classList.add('kt-issues--warn');           // skipped keys do not block the others
      add(issues, h('p', { class: 'kt-issues__h' }, [ico('alert'), h('span', { text: TP('kt_mg_skip_title', list.length) })]));
      var ul = h('ul', { class: 'kt-issues__list' });
      list.slice(0, skipsOpen ? list.length : 5).forEach(function (s) {
        add(ul, h('li', null, [h('span', { class: 'kt-issue__at', text: T('kt_p_row', { r: s.row }) }),
          h('span', { class: 'kt-issue__msg', text: s.st === 'dup' ? T('kt_tr_p_dup', { r: s.ref }) : T(FLAG[s.st][1]) })]));
      });
      issues.appendChild(ul);
      if (list.length > 5) {
        add(issues, h('button', { type: 'button', class: 'kt-link kt-issues__more', text: skipsOpen ? T('kt_issues_less') : T('kt_issues_more', { n: list.length }),
          onclick: function () { skipsOpen = !skipsOpen; paint(); } }));
      }
    }
    /* the keys (left) -> the ONE new key with every credit (right) */
    function paintPreview(v) {
      var shown = v.src.filter(function (s) { return !TYPO[s.st]; });
      var hide = !shown.some(function (s) { return s.st !== 'unchecked'; });
      // rebuilt only when what it shows changes: a keystroke elsewhere in a 100-key box keeps the cards as they are
      var sg = hide ? '' : [LANG(), v.checked ? 1 : 0, v.total, shown.map(function (s) { return s.hint + ':' + s.st + ':' + s.credits; }).join(',')].join('|');
      if (preview._sig === sg && preview.hidden === hide) return;
      preview._sig = sg;
      preview.hidden = hide;
      clear(preview);
      if (preview.hidden) return;
      preview.classList.toggle('is-stale', !v.checked);
      add(preview, h('div', { class: 'kt-sec' }, [h('h4', { kt: 'kt_prev_title' }), !v.checked ? h('p', { class: 'kt-sec__tip', kt: 'kt_mg_s_check' }) : null]));
      // many keys: the column keeps the height of about six cards and scrolls inside itself (the new key stays in view)
      var many = shown.length > 6;
      var srcBox = h('div', { class: 'kt-flow__src' + (many ? ' is-many' : ''), tabindex: many ? '0' : null,
        role: many ? 'group' : null, 'data-kt-aria': many ? 'kt_tr_flow_from' : null });
      shown.forEach(function (s) {
        var f = FLAG[s.st] || FLAG.unchecked;
        add(srcBox, h('div', { class: 'kt-fcard is-' + f[0] }, [
          h('bdi', { class: 'kt-fcard__key mono', dir: 'ltr', text: s.hint }),
          s.st === 'ok' ? h('b', { class: 'kt-fcard__amt mono', dir: 'ltr', text: '+' + fmtN(s.credits) }) : chip(f[0], T(f[1])),
        ]));
      });
      var ready = v.checked && v.ok.length >= 2;
      var dst = h('div', { class: 'kt-fcard kt-fcard--dst is-' + (ready ? 'ok' : 'q') }, [
        h('span', { class: 'kt-fcard__lbl', kt: 'kt_mg_flow_to' }),
        ready ? h('div', { class: 'kt-fcard__bal' }, [
          h('span', { class: 'kt-bal-after' }, [h('small', { kt: 'kt_mg_credits' }), h('b', { class: 'mono', text: fmtN(v.total) })]),
        ]) : chip('q', T(v.checked ? 'kt_mg_e_few' : 'kt_k_unchecked')),
      ]);
      add(preview, h('div', { class: 'kt-flow' }, [
        h('div', { class: 'kt-flow__col' }, [h('span', { class: 'kt-flow__lbl' }, [h('span', { kt: 'kt_tr_flow_from' }),
          shown.length > 1 ? h('b', { class: 'kt-flow__n mono', dir: 'ltr', text: fmtN(shown.length) }) : null]), srcBox]),
        h('div', { class: 'kt-flow__arrow', 'aria-hidden': 'true' }, [ico('arrow', 'kt-fa-h'), ico('down', 'kt-fa-v'), ready && v.total ? h('span', { class: 'mono', dir: 'ltr', text: '+' + fmtN(v.total) }) : null]),
        h('div', { class: 'kt-flow__col' }, [dst]),
      ]));
      translate(preview);
    }
    function runCheck() {
      if (R.checking || R.sending) return;
      if (outage()) { sayOutage(); return; }
      splitBox();                                            // keys typed with commas / spaces: one per line first
      parse();
      var bad = srcBad(build(), false);
      if (bad) { setBad(bad); return; }
      var keys = [];
      R.rows.forEach(function (r) { if (!r.flag && keys.indexOf(r.key) < 0) keys.push(r.key); });
      keys.forEach(function (k) { keyCache.delete(k); });     // balances: always fresh before a merge
      R.rej.clear();                                         // a fresh look: the last press's refusals are re-asked
      var tok = ++R.tok, s = sig(), got = 0;
      // a long list says how far it is ("Checking 30 of 100…"); a short one just "Checking…"
      var word = function () { return keys.length > CHECK_CHUNK ? T('kt_chk_progress', { d: got, n: keys.length }) : T('kt_btn_checking'); };
      R.checking = true;
      busy(bCheck, true, word());
      paint();                                               // the Merge button waits for the fresh balances
      checkKeys(keys, {
        alive: function () { return tok === R.tok; },
        onChunk: function (d) { got = Math.min(d, keys.length); if (tok === R.tok) label(bCheck, word()); },
        onWait: function (sec) { label(bCheck, sec > 0 ? T('kt_wait_s', { t: fmtWait(sec) }) : word()); },
      }).then(function (res) {
        if (tok !== R.tok) return;
        R.checking = false;
        busy(bCheck, false);
        label(bCheck, T('kt_mg_check')); bCheck._lab.setAttribute('data-kt', 'kt_mg_check');
        if (res.stopped && res.stopped !== 'cancel') { toast('err', T('kt_chk_fail'), stopText(res)); paint(); return; }
        R.checked = s;
        armExpiry();
        onInput();                                           // re-read: a key the server refused is a wrong line now
        var fb = srcBad(build(), true);                      // fewer than two keys can be merged: mark the box
        // (not when these keys are a kept merge whose answer never showed: the status line says to press Merge)
        if (fb && !(R.resume && R.resume.sig === usableKeys().join(','))) setBad(fb);
      });
    }
    /* A balance check is trusted for KEY_TTL. When it runs out, repaint: the status asks for a new check, instead of a
       preview that looks ready but no longer says what the keys hold. */
    var expT = 0;
    function armExpiry() {
      clearTimeout(expT);
      expT = setTimeout(function () { if (!R.sending && !R.checking) paint(); }, KEY_TTL + 250);
    }
    /* the check ran out (or no longer matches the box) by the time Merge was pressed: say so, never a silent click */
    function stale() { paint(); toast('info', T('kt_mg_s_check')); focusQuiet(bCheck); }
    function merge() {
      if (R.sending || R.checking) return;
      if (outage()) { sayOutage(); return; }
      if (splitBox()) R.checked = '';                        // the box changed shape: its keys must be checked again
      parse();
      if (R.resume && R.resume.sig === usableKeys().join(',')) {   // MED-1: its answer never showed - ask for it again
        clearMarks();
        R.cid = R.resume.cid; R.cidSig = R.resume.keys.join(','); R.cidAt = now(); R.mgId = R.resume.id;
        send(R.resume.keys, R.resume.cid);
        return;
      }
      var v = build();
      var bad = srcBad(v, false);
      if (bad) { setBad(bad); return; }                      // wrong as typed: marked, nothing is checked or sent
      if (!v.checked) { stale(); return; }                   // the balances must be fresh first
      bad = srcBad(v, true);
      if (bad) { setBad(bad); return; }
      var list = h('ul', { class: 'kt-cf-list' + (v.ok.length > 8 ? ' is-many' : ''), tabindex: v.ok.length > 8 ? '0' : null });
      v.ok.forEach(function (s, i) {
        add(list, h('li', null, [h('span', { class: 'kt-cf-k' }, [h('bdi', { class: 'mono', dir: 'ltr', text: s.hint })]),
          h('b', { class: 'mono', dir: 'ltr', text: '+' + fmtN(s.credits) })]));
      });
      var body = h('div', { class: 'kt-cf kt-cf--move' }, [
        h('div', { class: 'kt-cf-flow' }, [list, ico('down', 'kt-cf-arrow'),
          h('div', { class: 'kt-cf-to' }, [h('span', { kt: 'kt_mg_flow_to' }), h('span', { class: 'mono', dir: 'ltr', text: TP('kt_n_credits', v.total) })])]),
        h('p', { class: 'kt-cf-warn' }, [ico('undo'), h('span', { kt: 'kt_mg_cf_warn' })]),
        h('p', { class: 'modal__text', kt: 'kt_mg_cf_save' }),
      ]);
      dialog({ title: TP('kt_mg_cf_title', v.ok.length), body: body, tone: 'danger', actions: [
        { label: T('kt_back'), kind: 'ghost', value: false, focus: true },
        { label: TP('kt_mg_btn', v.ok.length), kind: 'danger', value: true, icon: 'merge' },
      ] }).then(function (ok) {
        if (ok !== true || R.sending) return;
        var v2 = build();
        if (!v2.checked || v2.ok.length < 2) { stale(); return; }   // went stale while the dialog was open
        var keys = v2.ok.map(function (s) { return s.key; });
        var s2 = keys.join(',');
        if (!R.cid || R.cidSig !== s2 || now() - R.cidAt > MG_TTL) { R.cid = uid(); R.cidSig = s2; R.cidAt = now(); }
        var cid = R.cid;
        // kept in this browser BEFORE it is sent (a reload during the merge still finds its answer)
        mgKeep(keys, cid).then(function (id) { R.mgId = id; send(keys, cid); });
      });
    }
    /* POST /api/v1/keys/merge. A lost reply (no answer, a gateway error), a cut 2xx body and "this merge is still
       running" (409 in_progress) are asked again with the SAME client_merge; the id is kept afterwards too (and after
       merge_unsure), so pressing Merge again for the same keys asks for that merge's reply instead of a new merge.
       A real refusal (nothing merged) drops it: the next press is a new merge. */
    function send(keys, cid) {
      if (R.sending) return;
      R.sending = true;
      busy(bMerge, true, T('kt_mg_merging'));
      paint();
      var body = { keys: keys, client_merge: cid };
      var lostN = 0, holdN = 0;
      // (our own 502 {error:"unavailable"}: the pre-check could not ask the service - nothing merged: a definite answer,
      // not a lost one, and not the page's outage either - audit X2 LOW-6. A gateway's 502 page stays a lost reply.)
      var mgLost = function (r) { return lostReply(r) && !(r.status === 502 && r.ours && r.data && r.data.error === 'unavailable'); };
      var attempt = function () {
        return call('POST', '/api/v1/keys/merge', body, false, { keep502: true }).then(function (r) {
          var d = r.data || {};
          // a 2xx whose body did not arrive whole (app.js hands over {}) DID run: asked again with the same id, which
          // gives the stored reply. No popup while it retries: the status line says it is merging (CONTRACT 13.2)
          var cut = r.status >= 200 && r.status < 300 && !(typeof d.key === 'string' && d.key);
          if ((mgLost(r) || cut) && ++lostN <= 3) return sleep(1500 * lostN).then(function () { return upAgain(15000); }).then(attempt);
          if (r.status === 409 && d.error === 'in_progress' && ++holdN <= 3) {
            return sleep(Math.min(15, Math.max(2, num(d.retry) || 5)) * 1000).then(attempt);
          }
          if (lostN && r.status === 503) r.unsure = true;   // asked again after a lost answer: no word on the first
          return r;
        });
      };
      attempt().then(function (r) {
        R.sending = false;
        busy(bMerge, false);
        var d = r.data || {};
        if (r.status >= 200 && r.status < 300 && typeof d.key === 'string' && d.key) {
          R.cid = null; mgDrop(R.mgId); R.mgId = ''; R.resume = null;   // the answer is seen: nothing more to keep
          keys.forEach(function (k) { keyCache.delete(k); });
          showResult(keys, d);
          return;
        }
        var code = String(d.error || (r.status === 0 ? 'network' : 'bad_request'));
        if (code === 'merge_unsure') { showUnsure(keys); return; }   // the id is kept: the same press shows the same answer
        var lost = r.unsure || mgLost(r) || (r.status === 409 && code === 'in_progress') || (r.status >= 200 && r.status < 300);
        if (lost) {
          toast('err', T('kt_tr_e_title_lost'), T(code === 'in_progress' ? 'kt_mg_e_in_progress' : 'kt_mg_e_lost'));
          paint();
          lookResume();                                      // (kept: Merge asks for this answer again, here or after a reload)
          return;
        }
        R.cid = null; mgDrop(R.mgId); R.mgId = ''; R.resume = null;   // a refusal: nothing was merged, the next press is a new merge
        var title = T('kt_mg_e_title'), msg;
        if (code === 'rejected' && Array.isArray(d.results)) {
          // the server's look at every key found some that cannot be merged: those rows are marked, nothing was merged
          var n = 0;
          d.results.forEach(function (x) {
            var k = keys[Number(x && x.i)], st = String((x && x.state) || '');
            if (k == null || !st || st === 'ok' || st === 'merged') return;
            R.rej.set(k, st); n++;
            if (st === 'key_missing') keyCache.set(k, { exists: false, active: false, credits: 0, total: 0, hint: hintOf(k), at: now() });
          });
          if (n) { onInput(); setBad({ k: 'kt_mg_e_rejected', n: n }); toast('err', title, TP('kt_mg_e_rejected', n)); return; }
          msg = T('kt_mg_c_bad');
        } else if (code === 'key_busy') msg = T('kt_mg_c_busy');
        else if (code === 'key_locked') msg = T('kt_mg_c_locked');
        else if (code === 'merge_bad') msg = T('kt_mg_c_bad');
        else if (code === 'rate_limited') msg = T('kt_mg_e_rate', { t: fmtWait(d.retry || 60) });
        else if (code === 'blocked') msg = T('kt_c_blocked');
        else if (code === 'busy') msg = T('kt_mg_e_busy');
        else if (code === 'bad_key') {
          var bk = d.i == null ? null : keys[Number(d.i)];
          if (bk) {
            keyCache.set(bk, { exists: false, active: false, credits: 0, total: 0, hint: hintOf(bk), at: now(), bad: true });
            msg = T('kt_tr_e_src_bad', { r: rowOf(bk, Number(d.i) + 1) });
          } else msg = T('kt_p_key_bad');
        } else if (code === 'maintenance') msg = T('kt_mg_c_maint');
        else if (code === 'unavailable') msg = T('kt_mg_e_unavailable');   // our 503 (outage / maintenance) or our 502 (the service could not be asked) - nothing merged
        else if (code === 'bad_request') msg = T('kt_e_generic');
        else msg = T('kt_mg_c_bad');
        toast('err', title, msg);
        onInput();                    // re-read: a key the server refused (bad_key) is a wrong line now
      });
    }
    function showResult(keys, d) {
      R.result = { ok: true, key: String(d.key), credits: num(d.credits), merged: num(d.merged) || keys.length,
        rows: keys.map(function (k, i) { return { key: k, row: rowOf(k, i + 1), hint: hintOf(k) }; }) };
      edSrc.ta.value = ''; R.rows = []; R.checked = ''; R.rej.clear();   // the old keys stop working: they leave the box
      form.hidden = true; result.hidden = false;
      paintResult();
      // Optional page hook: these keys are gone (e.g. the key shown on the Redeem tab)
      try { if (typeof CTX.keysChanged === 'function') CTX.keysChanged(keys); } catch (e) { /* ignore */ }
      var hd = result.querySelector('.kt-trr-title h3');
      if (hd) focusQuiet(hd);
      revealY(result.querySelector('.kt-trr-head') || result);
    }
    function showUnsure(keys) {
      R.result = { ok: false, keys: keys.slice(), rows: keys.map(function (k, i) { return { key: k, row: rowOf(k, i + 1), hint: hintOf(k) }; }) };
      form.hidden = true; result.hidden = false;
      paintResult();
      var hd = result.querySelector('.kt-trr-title h3');
      if (hd) focusQuiet(hd);
      revealY(result.querySelector('.kt-trr-head') || result);
    }
    function paintResult() {
      var res = R.result;
      if (!res) return;
      clear(result);
      if (res.ok) {
        result.appendChild(h('div', { class: 'kt-trr-head is-ok' }, [
          seal(),
          h('div', { class: 'kt-trr-title' }, [h('h3', { tabindex: '-1', kt: 'kt_mg_done' }), h('p', { text: TP('kt_mg_done_sub', res.rows.length) })]),
          h('div', { class: 'kt-trr-bal' }, [h('small', { kt: 'kt_mg_credits' }), h('b', { class: 'mono', text: fmtN(res.credits) })]),
        ]));
        // the NEW key in full: shown once, here - Copy, and the words that say why it matters
        var bCopy = fidOf(btn('btn btn--primary kt-nk-copy', 'kt_copy_key', 'copy', function () {
          copyText(res.key).then(function (ok) { if (ok) flashCopied(bCopy); else toast('err', T('kt_copy_fail')); });
        }), 'copy');
        result.appendChild(h('div', { class: 'kt-nk' }, [
          h('span', { class: 'kt-nk__lbl', kt: 'kt_mg_new' }),
          h('div', { class: 'kt-nk__row' }, [h('output', { class: 'kt-nk__key mono', dir: 'ltr', tabindex: '0', text: res.key }), bCopy]),
          h('p', { class: 'kt-cf-warn kt-nk__warn' }, [ico('alert'), h('span', { kt: 'kt_mg_save' })]),
        ]));
      } else {
        result.appendChild(h('div', { class: 'kt-trr-head is-warn' }, [
          ico('alert', 'kt-trr-ico'),
          h('div', { class: 'kt-trr-title' }, [h('h3', { tabindex: '-1', kt: 'kt_mg_unsure_t' }), h('p', { kt: 'kt_mg_unsure' })]),
        ]));
      }
      var list = h('div', { class: 'kt-trr-list' + (res.rows.length > 1 ? ' has-n' : ''), role: 'list' });
      res.rows.forEach(function (r) {
        add(list, h('div', { class: 'kt-trr-row is-' + (res.ok ? 'ok' : 'warn'), role: 'listitem' }, [
          r.row ? h('span', { class: 'kt-trr-n mono', 'aria-label': T('kt_p_row', { r: r.row }), text: String(r.row) }) : null,
          h('bdi', { class: 'mono kt-trr-key', dir: 'ltr', text: r.hint }),
          chip(res.ok ? 'ok' : 'warn', T(res.ok ? 'kt_mg_r_merged' : 'kt_mg_r_unsure')),
        ]));
      });
      result.appendChild(list);
      var acts = h('div', { class: 'kt-res-foot' });
      if (res.ok) {
        acts.appendChild(fidOf(btn('btn btn--quiet', 'kt_use_key', 'arrow', function () { try { if (CTX.useKey) CTX.useKey(res.key); } catch (e) { /* ignore */ } }, true), 'use'));
        acts.appendChild(fidOf(btn('btn btn--ghost', 'kt_mg_new_btn', 'refresh', function () { if (!R.sending) backToForm(''); }), 'new'));
      } else {
        // for support: the keys as they were sent (they may no longer work)
        var bKeys = fidOf(btn('btn btn--quiet', 'kt_copy_keys', 'copy', function () {
          copyText(res.keys.join('\n')).then(function (ok) { if (ok) flashCopied(bKeys); else toast('err', T('kt_copy_fail')); });
        }), 'copykeys');
        acts.appendChild(bKeys);
        acts.appendChild(fidOf(btn('btn btn--ghost', 'kt_back', null, function () { if (!R.sending) backToForm(res.keys.join('\n')); }), 'back'));
      }
      result.appendChild(acts);
      translate(result);
    }
    function backToForm(text) {
      clearMarks();
      R.result = null; R.checked = ''; R.rej.clear(); result.hidden = true; clear(result); form.hidden = false;
      edSrc.set(text);
      focusQuiet(edSrc.ta);
    }
    /* the tab became visible: no red box left from before */
    function prefill() { clearMarks(); parse(); paint(); }
    function relang() { clearMarks(); translate(root); paint(); paintResult(); }
    /* the page's outage state flipped: every control follows it at once (blocked look, its words), no reload */
    onHealth(function () { paint(); });
    translate(root);
    prefill();
    return { mode: 'merge', el: el, relang: relang, onShow: prefill };
  }

  /* ------------------------------ public API ------------------------------ */
  var mounted = [];
  function mount(el, opts) {
    if (!el || !opts) return;
    CTX = opts;
    for (var i = 0; i < mounted.length; i++) {
      if (mounted[i].el === el) { return; }   // idempotent per element
    }
    var mode = opts.mode === 'merge' ? 'merge' : 'bulk';
    mounted.push(mode === 'merge' ? Merge(el, opts) : Bulk(el, opts));
  }
  function show(mode) {
    mounted.forEach(function (m) { if (!mode || m.mode === mode) { try { m.onShow(); } catch (e) { /* keep the page alive */ } } });
  }
  function relang() {
    mounted.forEach(function (m) { try { m.relang(); } catch (e) { /* keep the page alive */ } });
    if (dlg && (dlg.open || dlg.hasAttribute('open'))) translate(dlg);
  }
  function keys() {
    var out = [];
    mounted.forEach(function (m) { if (m.keys) { try { out = out.concat(m.keys()); } catch (e) { /* keep the page alive */ } } });
    return out;
  }
  window.KeyTools = { mount: mount, show: show, relang: relang, keys: keys };
})();
