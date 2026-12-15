/* =========================================================================
   Gemini AI Pro — redeem console. Vanilla JS, no build step, no libraries.
   Talks only to this site's own API (/api/v1/...).
   Anything that carries user or server data is built with createElement +
   textContent (never HTML strings); our own constant SVG icons are the only
   markup parsed here.
   ========================================================================= */
'use strict';
const API_BASE = '/api/gemini-portal';

/* ----------------------------- tiny helpers ----------------------------- */
const $  = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const ss = {   // sessionStorage, guarded (private mode / blocked storage)
  get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch {} },
};
const ls = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  del: (k) => { try { localStorage.removeItem(k); } catch {} },
};
/* Strict per-link browser storage namespace: a branded /service-activation-gemini-com-YH-... link NEVER writes
   to or reads from global gem_key / gem_track, preventing any code sharing across links on the same browser. */
const LINK_SCOPE = (() => {
  const p = String(location.pathname || '').replace(/\/+$/, '');
  let m = /^\/service-activation-gemini-com-(.+)$/i.exec(p);
  if (!m) m = /^\/service-activation-gemini-com\/([^/]+)$/i.exec(p);
  if (!m) return '';
  try {
    const clean = decodeURIComponent(m[1]).replace(/\s+/g, '').replace(/[‐-―−]/g, '-').replace(/[\u200b-\u200d\u2060\ufeff]/g, '');
    return /^[A-Za-z0-9_.-]{4,120}$/.test(clean) ? clean.toLowerCase() : '';
  } catch { return ''; }
})();
const KEY_LS = LINK_SCOPE ? ('gem_link_key_' + LINK_SCOPE) : 'gem_key';
const KEY_SS = LINK_SCOPE ? ('gem_link_ss_' + LINK_SCOPE) : 'gem_key';
const TRACK_SS = LINK_SCOPE ? ('gem_track_link_' + LINK_SCOPE) : 'gem_track';
const BATCH_SS = LINK_SCOPE ? ('gem_batch_link_' + LINK_SCOPE) : 'gem_batch';
const today = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
/* haptics only after the visitor has touched the page (a #cdk= link checks the key on load; Chrome logs an error otherwise) */
const buzz = (p) => {
  try {
    if (!navigator.vibrate || reduceMotion() || (navigator.userActivation && !navigator.userActivation.hasBeenActive)) return;
    navigator.vibrate(p);
  } catch {}
};
/* original buzz sound (Web Audio sawtooth+square lowpass pulses) for Check / validation feedback; suppressed on Submit & activate */
let feelAudio = null, feltAt = 0, suppressFeelSound = false;
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
function feelTick() {
  const lab = mk('label', { hidden: '', 'aria-hidden': 'true' });
  const box = mk('input', { type: 'checkbox', switch: '', tabindex: '-1' });
  lab.append(box); document.head.append(lab); lab.click(); lab.remove();
}
function feelSound() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  if (!feelAudio) feelAudio = new AC({ latencyHint: 'interactive' });
  const ac = feelAudio;
  if (ac.state === 'suspended') ac.resume().catch(() => {});
  const t0 = ac.currentTime + 0.01, end = t0 + 0.3, peak = 0.14;
  const hum = ac.createOscillator(), rattle = ac.createOscillator(), mix = ac.createGain(), tone = ac.createBiquadFilter(), env = ac.createGain();
  hum.type = 'sawtooth'; hum.frequency.value = 165;
  rattle.type = 'square'; rattle.frequency.value = 82.5;
  mix.gain.value = 0.5;
  tone.type = 'lowpass'; tone.frequency.value = 900;
  env.gain.setValueAtTime(0.0001, t0);
  [[0, 0.11], [0.16, 0.27]].forEach(([a, b]) => {
    env.gain.setValueAtTime(0.0001, t0 + a);
    env.gain.exponentialRampToValueAtTime(peak, t0 + a + 0.012);
    env.gain.setValueAtTime(peak, t0 + b - 0.03);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + b);
  });
  hum.connect(tone); rattle.connect(mix); mix.connect(tone); tone.connect(env); env.connect(ac.destination);
  hum.start(t0); rattle.start(t0); hum.stop(end); rattle.stop(end);
  hum.onended = () => { try { env.disconnect(); } catch {} };
}
function feel() {
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
  const now = Date.now();
  if (now - feltAt < 250) return;
  feltAt = now;
  if (!reduceMotion()) {
    try { if (navigator.vibrate) navigator.vibrate([110, 50, 110]); } catch {}
    try { if (isIOS) feelTick(); } catch {}
  }
  if (!suppressFeelSound) { try { feelSound(); } catch {} }
}
/* progress bars carry their value in data-p; set via CSSOM (the CSP allows no inline style attributes) */
const hydrate = (root) => $$('[data-p]', root).forEach(el => { el.style.transform = `scaleX(${Number(el.dataset.p) || 0})`; });
const smooth = () => (reduceMotion() ? 'auto' : 'smooth');
/* bring el into view by scrolling the WINDOW only (scrollIntoView can also slide a clipped container such as the
   console frame sideways); nothing moves when it is already in view */
function revealY(el, block = 'center') {
  if (!el || !el.getBoundingClientRect) return;
  const r = el.getBoundingClientRect(), vh = window.innerHeight || document.documentElement.clientHeight, m = 12;
  if (r.top >= m && r.bottom <= vh - m) return;
  const y = block === 'start' ? r.top - m : r.top - Math.max(m, (vh - r.height) / 2);
  window.scrollTo({ top: Math.max(0, window.scrollY + y), behavior: smooth() });
}

/* DOM builder: mk('div', {class, text, data:{...}, on:{click}}, ...children) */
function mk(tag, props, ...kids) {
  const e = document.createElement(tag);
  if (props) for (const k in props) {
    const v = props[k];
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'data') { for (const d in v) if (v[d] != null) e.dataset[d] = v[d]; }
    else if (k === 'on') { for (const ev in v) e.addEventListener(ev, v[ev]); }
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false && c !== '') e.append(c);
  return e;
}
/* our own constant SVG markup -> a fresh node (parsed once, cloned after; never user data) */
const SVG_CACHE = new Map();
function svg(markup) {
  let n = SVG_CACHE.get(markup);
  if (!n) { const tp = document.createElement('template'); tp.innerHTML = markup.trim(); n = tp.content.firstElementChild; SVG_CACHE.set(markup, n); }
  return n.cloneNode(true);
}
const useIcon = (id) => svg(`<svg aria-hidden="true"><use href="#${id}"/></svg>`);

/* ------------------------------- API ------------------------------------ */
class ApiError extends Error {
  constructor(code, status, m, data) { super(code); this.code = code; this.status = status; this.m = m || null; this.data = data || null; }
}
const NET_CODES = { unavailable: 1, timeout: 1, not_found: 1, forbidden: 1 };
const apiUrl = (path) => (API_BASE ? API_BASE + path : String(path).replace(/^\//, ''));   // relative: works under any base path

/* soft: the header's queue poll (once a second) - one lost answer is a blip, not an outage: only a second miss in a row
   turns the page to "Service issue" (any other call still does at once) */
let softMiss = 0;
const failSoft = (soft) => { if (!soft || ++softMiss >= 2) health.fail(); };
async function req(path, opts = {}, bg = false, soft = false) {
  const headers = { 'Content-Type': 'application/json' };
  if (bg) headers['X-Req'] = 'bg';
  let res;
  try { res = await fetch(apiUrl(path), { headers, cache: 'no-store', credentials: 'same-origin', ...opts }); }
  catch { failSoft(soft); throw new ApiError('network', 0); }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    let code = (data && typeof data.error === 'string') ? data.error : (res.status >= 500 ? 'unavailable' : 'bad_request');
    if (NET_CODES[code]) code = code === 'timeout' ? 'timeout' : 'unavailable';
    // (the server's own "unavailable" - the owner's maintenance switch - is never a blip: at once, soft or not)
    if (code === 'unavailable' || code === 'timeout') failSoft(soft && !(data && data.error === 'unavailable'));
    throw new ApiError(code, res.status, data && data.msg, data);
  }
  softMiss = 0;                                          // any answer: the next soft miss is a first one again
  health.ok();
  return data || {};
}
const GET  = (p, bg) => req(p, {}, bg);
const POST = (p, body, bg) => req(p, { method: 'POST', body: JSON.stringify(body) }, bg);

const api = {
  status: (bg)                  => GET('/api/v1/status', bg),
  statusLive: ()                => req('/api/v1/status', {}, true, true),   // the header queue's once-a-second poll (soft)
  key:    (key, bg)             => POST('/api/v1/key', { key }, bg),
  submit: (key, payload)        => POST('/api/v1/orders', { key, ...payload }),
  order:  (id, bg)              => GET('/api/v1/orders/' + encodeURIComponent(id), bg),
  list:   (key, q, page, size, bg) => POST('/api/v1/orders/list', { key, q, page, size }, bg),
  orders: (ids, bg)             => POST('/api/v1/orders/status', { ids }, bg),
  cancel: (id, key)             => POST('/api/v1/cancel', { id, key }),   // CX: a WAITING order, with its own key
};
/* The JSON call handed to the Bulk/Merge module: never throws, always {status, data}.
   status 0 = the request never got an answer (network). opts.bg -> X-Req: bg. Our own /api/v1 only. */
async function apiCall(method, path, body, opts) {
  const m = String(method || 'GET').toUpperCase(), bg = !!(opts && opts.bg);
  if (!/^\/?api\/v1\//.test(String(path || '')) || !['GET', 'POST'].includes(m)) return { status: 0, data: { error: 'bad_request' } };
  // while the outage state shows (no answer from the service, or the owner's maintenance switch) a CD-key action of
  // the Bulk / Merge tabs is not sent at all: it gets the reply the server would give. The page looks again by
  // itself (health.probe); background reads still go out.
  if (health.bad && !bg && m === 'POST') { health.probe(); return { status: 503, data: { error: 'unavailable' } }; }
  const headers = { 'Content-Type': 'application/json' };
  if (bg) headers['X-Req'] = 'bg';
  let res;
  try {
    res = await fetch(apiUrl(path), { method: m, headers, cache: 'no-store', credentials: 'same-origin',
      body: m === 'GET' || body == null ? undefined : JSON.stringify(body), signal: opts && opts.signal });
  } catch { health.fail(); return { status: 0, data: { error: 'network' } }; }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  const ours = !!data && typeof data === 'object';       // our server's own JSON (a gateway's HTML page is not)
  if (res.ok) health.ok();
  // the same rule as req(): no answer from the service (owner maintenance answers every route 503 unavailable).
  // opts.keep502: our own 502 {error:"unavailable"} is a definite answer of that call (a merge's pre-check could not
  // ask the service - nothing merged), not the page's outage (audit X2 LOW-6)
  else if (data && (data.error === 'unavailable' || data.error === 'timeout') && !(opts && opts.keep502 && res.status === 502 && ours)) health.fail();
  if (!data || typeof data !== 'object') data = res.ok ? {} : { error: res.status >= 500 ? 'unavailable' : 'bad_request' };
  return { status: res.status, data, ours };
}

/* --------------------------- app-wide state ----------------------------- */
const state = {
  key: '',                    // the verified CDK (its orders fill the live panel)
  card: null,                 // normalized key info
  status: { maintenance: false, orders_paused: false, pause_reason: null, pause_resume_at: null, pause_remaining_seconds: null, maintenance_reason: null, accepting: true, notice: null, notice_id: null, cost: 1 },
  lang: 'en',
  submitting: false,
  retryOf: '',                // order id whose account the form was refilled from ("Try again")
};

const STATUS = {
  queued:      { k: 'st_queued',      tone: 'q' },
  running:     { k: 'st_running',     tone: 'run' },
  subscribing: { k: 'st_subscribing', tone: 'run' },
  waiting:     { k: 'st_waiting',     tone: 'q' },
  verify:      { k: 'st_verify',      tone: 'warn' },
  link_ready:  { k: 'st_link_ready',  tone: 'ok' },
  activated:   { k: 'st_activated',   tone: 'ok' },
  failed:      { k: 'st_failed',      tone: 'err' },
  sub_failed:  { k: 'st_sub_failed',  tone: 'err' },
  bad_login:   { k: 'st_bad_login',   tone: 'err' },
  cancelled:   { k: 'st_cancelled',   tone: 'cancel' },
  unknown:     { k: 'st_unknown',     tone: 'warn' },      // KS2: the service's status of it cannot be read now
  _load:       { k: 'st_checking',    tone: 'q' },      // a tracked order we have not heard about yet
};
const TERMINAL = new Set(['link_ready', 'activated', 'failed', 'sub_failed', 'cancelled', 'bad_login', 'verify']);
/* an order the page still follows quickly (KS2 audit X2 LOW-1): not finished, and not "unknown" - the service's status
   of it cannot be read; such an order is looked at slowly (Other orders: every 60 s, for 10 minutes) */
const isOpen = (x) => !!x && !TERMINAL.has(x.state) && x.state !== 'unknown';
const RUNNING = new Set(['running', 'subscribing', 'waiting']);
const KIND = { full: 'svc_full' };     // the site sells full activation only (no result links for customers)
const LIVE_SIZE = 10;
const GEMINI_URL = 'https://gemini.google.com/';
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const isDone = (x) => x.state === 'activated' || (x.state === 'link_ready' && x.kind === 'link');
/* the key as the PAGE shows it (KS2, as tools.js): the part after "G3M-" (the same for every key), its first 4 +
   "…" + its last 4, as typed (keys are never upper-cased); any other shape -> first 4 + "…" + last 4. For display only:
   the server's own hint is another form (srvHint below) and comparisons use hintIs */
const hintOf = (key) => {
  const k = String(key || '').replace(/\s+/g, ''), b = /^(?:G3M|YH)-/i.test(k) && k.length > 12 ? k.replace(/^(?:G3M|YH)-/i, '') : k;
  return b ? b.slice(0, 4) + '…' + b.slice(-4) : '';
};
const cleanHint = (h) => String(h || '').replace(/[^A-Za-z0-9….\-]/g, '').slice(0, 24);
/* the SERVER's hint (key_hint): the whole key's first 4 + "…" + last 4 ("G3M-…IJKL"), case kept. hintOf above is what
   the page shows (it tells keys apart better); a hint that came from the server is compared in the server's form. A
   stored hint may be in either form (server rows, the page's own entries, an older tab's session), so both count. */
const srvHint = (key) => { const k = String(key || '').replace(/\s+/g, ''); return k ? k.slice(0, 4) + '…' + k.slice(-4) : ''; };
const hintIs = (h, key) => { const c = cleanHint(h); return !!c && !!key && (c === srvHint(key) || c === hintOf(key)); };

/* ------------------------------- i18n ----------------------------------- */
function t(key, vars) {
  const e = window.I18N && window.I18N.S[key];
  let s = e ? (e[state.lang] || e.en || key) : key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));
  return s;
}
function translateTree(root = document) {
  root.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.getAttribute('data-i18n')); });
  root.querySelectorAll('[data-i18n-html]').forEach(el => { el.innerHTML = t(el.getAttribute('data-i18n-html')); });   // our own strings only
  root.querySelectorAll('[data-i18n-ph]').forEach(el => { el.placeholder = t(el.getAttribute('data-i18n-ph')); });
  // accessible names: data-i18n-attr="aria-label:key; title:key"
  root.querySelectorAll('[data-i18n-attr]').forEach(el => {
    el.getAttribute('data-i18n-attr').split(';').forEach(pair => {
      const i = pair.indexOf(':'), a = pair.slice(0, i).trim(), k = pair.slice(i + 1).trim();
      if (i > 0 && /^(aria-label|title)$/.test(a) && k) el.setAttribute(a, t(k));
    });
  });
}

/* message codes from our API -> translation keys */
const MSG = {
  key_ok: 'srv_key_ok', no_credit: 'k_no_credit', key_missing: 'k_invalid_sub', key_disabled: 'k_disabled', key_frozen: 'k_frozen',
  task_missing: 'k_not_found', n_tasks: 'srv_n_tasks', login_failed: 'srv_login_failed',
  twofa_bad: 'srv_2fa_bad', acct_disabled: 'srv_acct_disabled', has_sub: 'srv_has_sub', payment: 'srv_payment',
  family: 'srv_family', region: 'srv_region', needs_verify: 'k_needs_verify', rejected: 'srv_rejected', temp: 'srv_temp',
  notice: 'srv_other', maintenance: 'maint_text', orders_paused: 'pause_text', rate_limited: 'e_rate', service_closed: 'k_service_closed', bad_format: 'k_bad_format',
  not_cancellable: 'k_cannot_cancel', activated: 'st_activated', link_ready: 'st_link_ready', done: 'st_done',
  queued: 'st_queued', running: 'st_running', signing_in: 'step_logging_in', waiting_device: 'q_waiting',
  busy: 'e_busy', blocked: 'e_blocked', bad_key: 'k_bad_key', bad_request: 'e_invalid',
  /* bulk redeem, key check, safer submit (contract v1 section 6; KS2: the old transfer's codes are gone with it) */
  in_progress: 'c_in_progress', uncertain: 'c_uncertain', unavailable: 'c_unavailable', not_sent: 'c_not_sent_row',
  not_received: 'c_not_received', too_many_parts: 'c_too_many_parts', twofa_code: 'c_twofa_code', dup_email: 'c_dup_email',
  batch_running: 'c_batch_running', bad_rows: 'c_bad_rows', too_many_keys: 'c_too_many_keys',
  duplicate: 'c_duplicate', missing: 'c_missing', disabled: 'c_disabled',
  /* KS2 (the second activation service): backup codes and its own failure reasons (Merge's codes: tools.js) */
  backup_bad: 'k_bad_backup', twofa_off: 'srv_twofa_off', backup_off: 'srv_backup_off', captcha: 'srv_captcha',
  login_denied: 'srv_login_denied', dup_account: 'c_dup_account', key_merged: 'k_key_merged',
  /* 4 Dec: the rest of the service's own reasons (the ones its own page shows), and "the key is still updating" */
  pw_change: 'srv_pw_change', kyc: 'srv_kyc', backup_only: 'srv_backup_only', passkey: 'srv_passkey',
  screen_lock: 'srv_screen_lock', recent_done: 'srv_recent_done', key_settling: 'k_settling',
  /* CX (4 Dec): the service's new reasons (its own page's words), and a customer's own cancel */
  need_backup: 'srv_need_backup', need_totp: 'srv_need_totp', twofa_unavail: 'srv_twofa_unavail',
  supervised: 'srv_supervised', pay_risk: 'srv_pay_risk', cancel_ok: 'k_cancelled_refunded',
  /* anything the server cannot put into one of our codes (the provider's own words never reach the page) */
  other: 'srv_other',
};
/* what to do next, per failure code (shown under the failure note of a card) */
const NEXT = {
  login_failed:  { k: 'nx_login', href: 'https://accounts.google.com/', l: 'nx_l_signin' },
  twofa_bad:     { k: 'nx_2fa', href: 'https://myaccount.google.com/two-step-verification/authenticator', l: 'nx_l_2fa' },
  payment:       { k: 'nx_payment', href: 'https://pay.google.com/gp/w/home/settings', l: 'nx_l_pay' },
  family:        { k: 'nx_family', href: 'https://families.google.com/', l: 'nx_l_family' },
  has_sub:       { k: 'nx_has_sub' },
  region:        { k: 'nx_region' },
  rejected:      { k: 'nx_rejected' },
  temp:          { k: 'nx_temp' },
  acct_disabled: { k: 'nx_acct_disabled' },
  needs_verify:  { k: 'nx_verify', href: 'https://accounts.google.com/', l: 'nx_l_signin' },
  twofa_off:     { k: 'nx_twofa_off', href: 'https://myaccount.google.com/signinoptions/two-step-verification', l: 'nx_l_2sv' },
  backup_off:    { k: 'nx_backup_off', href: 'https://myaccount.google.com/two-step-verification/backup-codes', l: 'nx_l_codes' },
  captcha:       { k: 'nx_captcha', href: 'https://accounts.google.com/', l: 'nx_l_signin' },
  login_denied:  { k: 'nx_login_denied' },
  backup_bad:    { k: 'nx_backup_bad', href: 'https://myaccount.google.com/two-step-verification/backup-codes', l: 'nx_l_codes' },
  _:             { k: 'nx_generic' },
};
const OTHER_ACCOUNT = new Set(['has_sub', 'acct_disabled', 'rejected', 'supervised', 'pay_risk']);   // retrying the same account can't work
/* A message from our API is {code, vars?} and nothing else. Only codes we know are shown, in our own words: 'other'
   (whatever the server could not put into one of our codes) and anything unknown give the call site's fallback - so
   no raw code, no free text and never "undefined" can reach the page, whatever a server sends. */
function msgText(m, fallback = '') {
  if (!m || typeof m !== 'object' || typeof m.code !== 'string' || m.code === 'other' || !MSG[m.code]) return fallback;
  return t(MSG[m.code], m.vars);
}
function errText(e, fallbackKey = 'k_try_again') {
  if (!(e instanceof ApiError)) return t(fallbackKey);
  switch (e.code) {
    case 'network':     return t('e_network');
    case 'unavailable': return t('e_unavailable');
    case 'timeout':     return t('e_timeout');
    case 'rate_limited': return t('e_rate');
    default:            return MSG[e.code] ? t(MSG[e.code], e.m && e.m.vars) : msgText(e.m, t(fallbackKey));
  }
}
/* a progress step {k, s}: our name for k; a step we have no name for (the server sends k:'step') reads "Working on it" */
function stepLabel(s) {
  const k = 'step_' + String((s && s.k) || 'step');
  return t(window.I18N && window.I18N.S[k] ? k : 'step_step');
}

function applyLang(code) {
  const L = window.I18N.LANGS.find(x => x.code === code) || window.I18N.LANGS.find(x => x.code === 'en');
  state.lang = L.code;
  ls.set('gem_lang', L.code);
  const root = document.documentElement;
  root.setAttribute('lang', L.code); root.setAttribute('dir', 'ltr');   // same layout in every language; RTL text handled in CSS
  root.classList.toggle('rtl-text', L.dir === 'rtl');
  $('#langCode').textContent = L.code.toUpperCase();
  clearMarks();                                          // a red field never stays behind in the old language
  translateTree(document);
  if (faCodes) setFaMode(true);                          // the codes label keeps the key label's height in this language
  document.title = t('doc_title');
  $$('#langMenu button').forEach(b => { const on = b.dataset.code === L.code; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
  if (state.card) renderBalance(false);
  if (hist.lbl) $('#histPageLbl').textContent = t('k_page', hist.lbl);   // (the empty line carries data-i18n)
  check2fa();
  updateEstimate();
  rerenderTasks();
  renderPend(pendView);
  applyStatus();
  positionInk();
  if (window.GuideTheatre) window.GuideTheatre.relang();
  if (window.KeyTools && tools.mounted.size) { try { window.KeyTools.relang(); } catch (e) { toolsCrash(e); } }
}
function initI18n() {
  if (!window.I18N) return;
  const menu = $('#langMenu'), wrap = $('#lang'), btn = $('#langBtn');
  // (KS2, agent E) a real menu for the keyboard too: the items are reached with the arrows (tabindex -1: Tab leaves the
  // menu), the current language is the checked radio item
  menu.replaceChildren(...window.I18N.LANGS.map(L =>
    mk('button', { type: 'button', role: 'menuitemradio', tabindex: '-1', 'aria-checked': 'false', data: { code: L.code } }, mk('span', { class: 'fi fi-' + L.cc }), mk('span', { text: L.label }))));
  btn.setAttribute('aria-controls', 'langMenu');
  const saved = ls.get('gem_lang');
  const codes = window.I18N.LANGS.map(L => L.code);
  const nav = (navigator.language || 'en').slice(0, 2).toLowerCase();
  applyLang((saved && codes.includes(saved)) ? saved : (codes.includes(nav) ? nav : 'en'));
  const items = () => [...menu.querySelectorAll('button[data-code]')];
  const current = () => { const it = items(); return it.find(b => b.classList.contains('on')) || it[0]; };
  const open = (focusTo) => { wrap.classList.add('open'); btn.setAttribute('aria-expanded', 'true'); if (focusTo) focusTo.focus(); };
  const close = () => { wrap.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); };
  // Enter / Space on the button come as a click with detail 0: the menu opens on the current language
  btn.addEventListener('click', e => {
    e.stopPropagation();
    if (wrap.classList.contains('open')) close(); else open(e.detail === 0 && document.activeElement === btn ? current() : null);
  });
  btn.addEventListener('keydown', e => {                 // ArrowDown: open on the current language; ArrowUp: on the last
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const it = items();
    open(e.key === 'ArrowUp' ? it[it.length - 1] : current());
  });
  menu.addEventListener('keydown', e => {
    const it = items(), i = it.indexOf(document.activeElement);
    if (e.key === 'Tab') { close(); return; }            // focus goes on as usual; the menu does not stay open behind it
    const to = e.key === 'ArrowDown' ? (i + 1) % it.length : e.key === 'ArrowUp' ? (i - 1 + it.length) % it.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? it.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    it[to].focus();
  });
  menu.addEventListener('click', e => {
    const b = e.target.closest('button[data-code]');
    if (!b) return;
    const back = menu.contains(document.activeElement);  // chosen from the keyboard: focus back on the button (never lost)
    applyLang(b.dataset.code); close();
    if (back) btn.focus();
  });
  document.addEventListener('click', e => { if (!wrap.contains(e.target)) close(); });
  document.addEventListener('keydown', e => {          // Esc closes; focus inside the menu goes back to its button (not lost)
    if (e.key !== 'Escape') return;
    const inside = wrap.contains(document.activeElement) && document.activeElement !== btn;
    close();
    if (inside) btn.focus();
  });
}

/* ------------------------------- toasts --------------------------------- */
const ICONS = {
  ok:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 6L9 17l-5-5"/></svg>',
  err:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M15 9l-6 6M9 9l6 6"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>',
};
/* One policy for every corner popup (the 12-month site's CONTRACT 13.2; tools.js calls this through opts.toast):
   - one visitor action (a press, a key, a paste, a drop) shows at most ONE toast: a later toast of the same action takes
     the earlier one's place (its words, a fresh countdown), so a notice followed by an error shows the error, never both
     (and a later notice never hides that action's error);
   - the same words are never twice on screen: a repeat restarts the visible one's countdown;
   - at most 3 on screen (the oldest leaves first).
   Toasts are for errors, blocked actions and corrections the visitor did not ask for. A result the page already shows
   where the visitor looks (a checked key's balance, a sent order's card, a "Copied" button, a cancelled card, a tab)
   gets none.
   subNode (optional): what the small line shows instead of the plain sub; every rule above still reads sub, its words. */
let toastAct = 0;                                        // the visitor action a toast answers (counted before any handler runs)
['pointerdown', 'keydown', 'paste', 'drop'].forEach(ev => addEventListener(ev, () => { toastAct++; }, { capture: true, passive: true }));
function toastLeave(el) {
  if (el.classList.contains('out')) return;
  clearTimeout(el._tm);
  el.classList.add('out');
  setTimeout(() => el.remove(), 300);
}
function toast(kind, title, sub = '', subNode = null) {
  if (!ICONS[kind]) kind = 'info';
  title = String(title ?? ''); sub = String(sub ?? '');
  if (sub === title) sub = '';
  const box = $('#toasts');
  if (!box || !(title || sub)) return;
  const sig = kind + '|' + title + '|' + sub, life = kind === 'err' ? 6000 : 4200;
  const shown = [...box.children].filter(x => !x.classList.contains('out'));
  const same = shown.find(x => x.dataset.sig === sig), mine = shown.find(x => x._act === toastAct);
  if (mine && mine !== same && kind === 'info' && mine.classList.contains('err')) return;   // a notice never hides this action's error
  let el = mine || same;
  if (el && same && same !== el) toastLeave(same);
  const bar = mk('i', { class: 'toast__life' });
  bar.style.animationDuration = life + 'ms';
  if (!el || el.dataset.sig !== sig) {                   // new words: a new toast, or this action's next one in its place
    const p = mk('p', null, mk('span', { class: 'ti', text: title }));
    if (sub) p.append(mk('br'), subNode ? mk('small', { class: 'toast__q' }, subNode) : mk('small', { text: sub }));
    if (!el) el = mk('div');
    el.className = 'toast ' + kind;
    el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
    el.dataset.sig = sig;
    el.replaceChildren(svg(ICONS[kind]), p, bar);
    if (!el.isConnected) { box.appendChild(el); shown.push(el); while (shown.length > 3) toastLeave(shown.shift()); }
  } else el.lastElementChild.replaceWith(bar);           // the same words again: only the countdown starts over
  el._act = toastAct;
  if (kind === 'err' && Date.now() - feltAt > 600) buzz([30, 40, 30]);   // a shaken box already buzzed for this error
  clearTimeout(el._tm);
  el._tm = setTimeout(() => toastLeave(el), life);
}
/* ------------------- the Queue / Processing symbols ---------------------
   (art: index.html sprite; motion: styles.css; the 12-month site's SYMBOLS_R3) Beside every queue / processing state:
   the Live tasks counts, the order cards (queued: Queue; running: Processing), Bulk's In progress tile. A count of 0
   rests: .is-rest = the still pose, a little dimmer, no animation at all. One that would start moving while a dialog
   covers the page waits for it to close: the dialog pauses (bgPause, tools.js, guide.js) hold only what ran when they
   opened. */
const symWait = new Set();
let symTimer = 0;
function symLater() {   // the dialog closed: the frame after, with the page's own resume (another dialog open: wait for it)
  clearTimeout(symTimer); symTimer = 0;
  if (!symWait.size) return;
  const dlg = document.querySelector('dialog[open]');
  if (dlg) {
    if (!dlg._symWait) {
      dlg._symWait = 1;
      dlg.addEventListener('close', () => { dlg._symWait = 0; requestAnimationFrame(() => setTimeout(symLater, 0)); }, { once: true });
    }
    symTimer = setTimeout(symLater, 1500);              // a dialog that closed without its event (no <dialog> support) is seen too
    return;
  }
  symWait.forEach(el => el.classList.remove('is-rest'));
  symWait.clear();
}
function symRest(el, rest) {
  if (!el) return;
  if (rest) { symWait.delete(el); el.classList.add('is-rest'); return; }
  if (!el.classList.contains('is-rest') || symWait.has(el)) return;
  if (!document.querySelector('dialog[open]')) { el.classList.remove('is-rest'); return; }
  symWait.add(el);
  if (!symTimer) symLater();
}
/* a fresh copy of a symbol from #symTpl ('hg' Queue, 'lc' Processing), resting until symRest says otherwise; watch:
   fx.js pauses it while off-screen (a toast is always in view: no observer for it) */
function symMake(kind, watch) {
  const tpl = $('#symTpl'), src = tpl && tpl.content && tpl.content.querySelector('.sym--' + kind);
  if (!src) return null;
  const el = document.importNode(src, true);
  el.classList.add('is-rest');
  if (watch && typeof window.symWatch === 'function') window.symWatch(el);
  else el._io = 1;
  return el;
}
/* a moving symbol for a card's queued / running row: built moving (a card is rebuilt only when its order changes, so the
   symbol starts with the card), still while a dialog covers the page (symRest waits for its close) */
function symLive(kind) {
  const el = symMake(kind, true);
  if (el) symRest(el, false);
  return el;
}
/* ---------------------------- form validation ----------------------------
   One rule per field (the server's own rules, so a form that passes here is never refused for its shape). A failed
   action marks ONLY the first wrong field: red border (.is-bad), aria-invalid, one short line that says what is wrong
   (aria-describedby; in the field's label, or for the 2FA key on its reserved line under the box), one toast - and
   sends nothing. A marked field is checked again on every change and clears the moment it is right, however it
   changed (typing, paste, a fill by the page); a tab or language switch, New key and every reset clear all marks.
   The listeners are bound once (initMarks): repeated clicks never stack them. */
const EMAIL_RE = /^[^\s@]{1,128}@[^\s@]{1,125}\.[^\s@]{2,}$/;
const goodEmail = (e) => e.length <= 254 && EMAIL_RE.test(e) && !/[:|,;]/.test(e);
const keyRule = (v) => { const k = normKey(v); return !k ? 'k_enter_cdk' : (isKey(k) ? '' : 'k_bad_key'); };
const DUMMY_BACKUP_CODES = new Set(['12341234', '12344321', '11223344', '44332211', '00001111', '11112222']);
function isDummyBackupCode(c) {
  if (!/^\d{8}$/.test(c)) return false;
  if ('0123456789'.includes(c) || '9876543210'.includes(c)) return true;
  if (/^(\d)\1{7}$/.test(c)) return true;
  return DUMMY_BACKUP_CODES.has(c);
}
function badBackupReason(v, otherSelector) {
  const c = cleanCode(v);
  if (!c) return 'k_need_codes';
  if (!/^\d{8}$/.test(c)) return 'k_bad_code';
  if (isDummyBackupCode(c)) return 'k_dummy_backup';
  if (otherSelector && c === cleanCode($(otherSelector).value)) return 'k_bad_backup';
  return '';
}

const FIELD_RULE = {
  cdk: keyRule,
  histCdk: keyRule,
  acEmail: (v) => { const e = v.trim(); return !e ? 'k_need_email' : (goodEmail(e) ? '' : 'k_bad_email'); },
  acPass: (v) => (!v.trim() ? 'k_need_pass' : (v.includes('----') && v.includes('@') ? 'k_bad_pass' : '')),
  // the backup codes: strict 8 real digits each (no 6-digit OTP or sample codes), and two distinct codes
  acCode1: (v) => badBackupReason(v),
  acCode2: (v) => badBackupReason(v, '#acCode1'),
};
/* the 2FA field's boxes: their mark is said on the field's reserved tip line, not in the label */
const FA_IDS = new Set(['acCode1', 'acCode2']);
const marks = new Map();                               // field id -> { key, vars } it shows
const fieldWhy = (inp) => (FIELD_RULE[inp.id] ? FIELD_RULE[inp.id](inp.value) : '');
function errLine(inp) {                                // the field's own line for what is wrong (made once, re-made after a relabel)
  const lab = $(`label[for="${inp.id}"]`);
  if (!lab) return null;
  let e = lab.querySelector(':scope > .f-err');
  if (!e) { e = mk('em', { class: 'f-err', id: inp.id + 'Err', 'aria-hidden': 'true' }); e.hidden = true; lab.append(e); }
  return e;
}
function showMark(inp, key, vars) {
  marks.set(inp.id, { key, vars });
  inp.classList.add('is-bad');
  inp.setAttribute('aria-invalid', 'true');
  if (FA_IDS.has(inp.id)) { inp.setAttribute('aria-describedby', 'tip2fa'); check2fa(); return; }
  const e = errLine(inp); if (!e) return;
  e.textContent = t(key, vars); e.hidden = false;
  e.parentNode.querySelectorAll(':scope > em:not(.f-err)').forEach(h => { h.hidden = true; });   // the light hint makes room
  inp.setAttribute('aria-describedby', e.id);
}
function clearMark(inp) {
  if (!inp || (!marks.has(inp.id) && !inp.classList.contains('is-bad'))) return;
  marks.delete(inp.id);
  inp.classList.remove('is-bad');
  inp.removeAttribute('aria-invalid'); inp.removeAttribute('aria-describedby');
  if (FA_IDS.has(inp.id)) { check2fa(); return; }
  const lab = $(`label[for="${inp.id}"]`);
  if (!lab) return;
  const e = lab.querySelector(':scope > .f-err'); if (e) { e.hidden = true; e.textContent = ''; }
  lab.querySelectorAll(':scope > em:not(.f-err)').forEach(h => { h.hidden = false; });
}
function clearMarks(ids) { [...(ids || marks.keys())].forEach(id => clearMark($('#' + id))); }
/* a marked field changed: clear it once it is right, else say what is wrong now (no toast, no shake while typing) */
function recheck(inp) {
  const m = marks.get(inp.id); if (!m) return;
  const why = fieldWhy(inp);
  if (!why) clearMark(inp);
  else if (why !== m.key) showMark(inp, why);
}
/* the shake of a repeated attempt on a field that is already red: one compositor animation (never a class toggle
   with a forced reflow). A fresh mark gets the stylesheet's own one-off shake (.input.is-bad), so the two never run
   on the same element at once (two transform animations would both fall back to the main thread). */
function shake(inp) {
  if (reduceMotion() || typeof inp.animate !== 'function') return;
  if (inp.getAnimations && inp.getAnimations().some(a => a.playState === 'running')) return;   // one at a time
  inp.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-4px)' }, { transform: 'translateX(4px)' },
    { transform: 'translateX(-3px)' }, { transform: 'translateX(2px)' }, { transform: 'translateX(0)' }], { duration: 380, easing: 'ease-out' });
}
/* an action found inp wrong: mark it - only it - bring it into view without a jump, say it once */
function markBad(inp, key, { vars, title, sub } = {}) {
  if (!inp) return;
  const scope = inp.closest('.panel') || document;
  [...marks.keys()].forEach(id => { const o = $('#' + id); if (o && o !== inp && scope.contains(o)) clearMark(o); });
  const again = inp.classList.contains('is-bad');
  showMark(inp, key, vars);
  if (again) shake(inp);
  feel();                                                // the box shakes: so does the device (vibration / haptic + buzz sound)
  inp.focus({ preventScroll: true });
  revealY(inp);
  toast('err', title || t(key, vars), sub || '');
}
/* the first wrong field of a list -> marked, true; all right -> false */
function firstBad(list) {
  for (const inp of list) { const why = fieldWhy(inp); if (why) { markBad(inp, why); return true; } }
  return false;
}
/* the page writes a field: listeners run as for typing (a marked field clears when the new value is right) */
function setVal(inp, v) { inp.value = v; inp.dispatchEvent(new Event('input')); }
function initMarks() {
  Object.keys(FIELD_RULE).forEach(id => {
    const el = $('#' + id);
    if (!el) return;
    el.addEventListener('input', () => {
      if (FA_IDS.has(id) && isDummyBackupCode(cleanCode(el.value))) {
        showMark(el, 'k_dummy_backup');
        return;
      }
      recheck(el);
    });
    if (FA_IDS.has(id)) {
      el.addEventListener('blur', () => {
        if (!cleanCode(el.value)) return;
        const why = fieldWhy(el);
        if (why) showMark(el, why);
      });
    }
  });
}
/* restart a one-off CSS effect class without forcing a layout: off now, on again two frames later (one frame lets the
   style system see it off), then off once it has played */
const twoFrames = (f) => requestAnimationFrame(() => requestAnimationFrame(f));
function replay(el, cls, ms) {
  if (!el) return;
  const k = '_fx_' + cls;
  clearTimeout(el[k]);
  el.classList.remove(cls);
  twoFrames(() => { el.classList.add(cls); el[k] = setTimeout(() => el.classList.remove(cls), ms); });
}
const glow = (el) => replay(el, 'is-glow', 1700);
const spinHTML = (label = '') => `<span class="spin"></span>${label ? `<span>${String(label).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))}</span>` : ''}`;
/* calls that overlap on one button (Enter pressed while a check runs, a page pressed while a page loads) share its
   spinner: the label kept is the one from before the first, and it comes back when the last ends - never a spinner
   left behind on a button that works again */
async function withBusy(btn, label, fn) {
  if (!btn._busy) btn._idle = btn.innerHTML.replace(/<span class="ripple"[^>]*><\/span>/g, '');
  btn._busy = (btn._busy || 0) + 1;
  btn.innerHTML = spinHTML(label); btn.disabled = true;
  try { return await fn(); } finally {
    if (--btn._busy <= 0) { btn._busy = 0; btn.innerHTML = btn._idle; btn.disabled = false; translateTree(btn); }
  }
}

/* ------------------------------- modal ---------------------------------- */
/* While a modal is open the page's endless animations stop (on a slow phone they take the frames of the modal's
   own animation) and carry on after it. Paused through the Web Animations API: ~1 ms. A stylesheet rule such as
   `html.modal-open * { animation-play-state: paused }` restyles the WHOLE page on open and again on close (measured
   40-75 ms with a 4x CPU throttle). guide.js does the same for the video theatre (html.gp-lock). */
const bgHeld = [];
function bgPause() {
  document.documentElement.classList.add('modal-open');   // a marker for scripts (fx.js); no CSS "html.modal-open *" rules
  if (bgHeld.length || typeof document.getAnimations !== 'function') return;
  for (const a of document.getAnimations()) {
    const el = a.effect && a.effect.target;
    if (a.playState !== 'running' || !el || (el.closest && el.closest('dialog, .toasts'))) continue;
    const tm = a.effect.getTiming ? a.effect.getTiming() : null;
    if (!tm || tm.iterations !== Infinity) continue;   // one-offs (entrances, ripples) just finish
    a.pause(); bgHeld.push(a);
  }
}
function bgResume() {   // one frame after the close: CSSAnimation.play() forces a style update, and sharing the close's
  // task made the page's restyle 5x dearer (87 vs 17 ms, 4x throttle)
  requestAnimationFrame(() => setTimeout(() => {
    const other = document.querySelector('dialog[open]');
    if (other) { other.addEventListener('close', bgResume, { once: true }); return; }   // e.g. "Watch" opened the guide theatre
    document.documentElement.classList.remove('modal-open');
    bgHeld.splice(0).forEach(a => { try { if (a.playState === 'paused') a.play(); } catch { /* ignore */ } });
  }, 0));
}
let modalResolve = null;
/* body: a DOM node (anything with data); html: only for our own static templates */
function openModal({ title, html = '', body = null, actions = [{ label: t('m_ok'), kind: 'primary', value: true }], wide = false, check = null }) {
  const dlg = $('#modal');
  if (dlg.open) closeModal(undefined);
  $('#modalTitle').textContent = title;
  const mb = $('#modalBody');
  if (body) mb.replaceChildren(body);
  else { mb.innerHTML = html; translateTree(mb); }          // template content is never reached by the page-wide pass
  dlg.classList.toggle('modal--wide', wide);
  const foot = $('#modalFoot');
  const left = check ? mk('label', { class: 'check' }, mk('input', { type: 'checkbox', id: 'modalCheck' }), mk('span', { text: check })) : mk('span');
  const acts = mk('div', { class: 'modal__actions' }, actions.map(a =>
    mk('button', { type: 'button', class: 'btn btn--' + (a.kind || 'ghost'), on: { click: () => closeModal(a.value) }, text: a.label })));
  foot.replaceChildren(left, acts);
  bgPause();
  if (typeof dlg.showModal === 'function') dlg.showModal();
  else {
    dlg.setAttribute('open', ''); dlg.classList.add('is-fallback');
    if (!$('.modal-shade')) { const sh = mk('div', { class: 'modal-shade' }); sh.addEventListener('click', () => closeModal(undefined)); document.body.appendChild(sh); }
  }
  const primary = $('.btn--primary, .btn--danger', foot); if (primary) primary.focus();
  return new Promise(res => { modalResolve = res; });
}
function closeModal(value) {
  const dlg = $('#modal');
  const checked = !!($('#modalCheck') && $('#modalCheck').checked);
  if (dlg.open || dlg.hasAttribute('open')) { if (typeof dlg.close === 'function') dlg.close(); else dlg.removeAttribute('open'); bgResume(); }
  const sh = $('.modal-shade'); if (sh) sh.remove();
  if (modalResolve) { const r = modalResolve; modalResolve = null; r({ value, checked }); }
}
function initModal() {
  const dlg = $('#modal');
  $('#modalClose').addEventListener('click', () => closeModal(undefined));
  dlg.addEventListener('cancel', e => { e.preventDefault(); closeModal(undefined); });   // Esc
  dlg.addEventListener('click', e => { if (e.target === dlg) closeModal(undefined); });  // backdrop
}
const modalText = (text) => mk('p', { class: 'modal__text', text });
const confirmBox = (title, text, okLabel, kind = 'danger') =>
  openModal({ title, body: modalText(text), actions: [{ label: t('m_back'), kind: 'ghost', value: false }, { label: okLabel, kind, value: true }] })
    .then(r => r.value === true);

/* ======================================================================= */
/*  BOOT                                                                    */
/* ======================================================================= */
document.addEventListener('DOMContentLoaded', () => {
  $('#year').textContent = new Date().getFullYear();
  initModal();
  initI18n();
  initTheme();
  initTabs();
  initMarks();
  initRedeem();
  initCardGuard();
  initLive();
  initTrack();
  initHistory();
  $('#guideBtn').addEventListener('click', () => showGuide());
  $('#guideMore').addEventListener('click', () => showGuide());
  $('#clearData').addEventListener('click', clearSavedData);
  initGuide();
  ['pointerdown', 'keydown'].forEach(ev => addEventListener(ev, () => { touched = true; }, { once: true, capture: true, passive: true }));
  loadStatus(false).then(() => { maybeAutoModals(); statusLoop(); });
  document.addEventListener('visibilitychange', () => {   // a hidden tab never looks; back in view it looks at once
    if (document.hidden) { clearTimeout(health.timer); health.timer = 0; clearTimeout(statusTimer); statusTimer = 0; }
    else if (health.bad) { health.wait = 0; health.probe(); }
    else statusLoop(0);
  });
  // the queue numbers in words (phones show only the two numbers; every width can ask)
  $('#hq').addEventListener('click', explainQueue);
  // Client link path token (/service-activation-gemini-com-YH-...) persists strictly inside its own link bucket;
  // base portal (/service-activation-gemini-com) never restores any YH-... client link token from shared storage.
  if (!LINK_SCOPE) {
    if (/^YH-/i.test(normKey(ls.get('gem_key') || ''))) ls.del('gem_key');
    if (/^YH-/i.test(normKey(ss.get('gem_key') || ''))) ss.set('gem_key', null);
  }
  const pathTok = takePathToken();
  const deep = pathTok || (!LINK_SCOPE ? takeDeepLink() : '');
  const saved = LINK_SCOPE ? '' : normKey(ls.get(KEY_LS) || ss.get(KEY_SS));
  if (deep) {
    ss.set(KEY_SS, deep);
    if (LINK_SCOPE || !/^YH-/i.test(deep)) ls.set(KEY_LS, deep);
    setVal($('#cdk'), deep);
    verifyCard();
  }
  else if (saved && isKey(saved)) { setVal($('#cdk'), saved); verifyCard({ quiet: true, restoring: true }); }
  else if (saved) { ss.set(KEY_SS, null); ls.del(KEY_LS); }   // a key saved before the shape rule: never sent
  addEventListener('hashchange', () => { if (!LINK_SCOPE) { const k = takeDeepLink(); if (k) putKey(k); } });
  syncLive();
});
let touched = false;                                     // the visitor has pressed or typed something on this page

/* ------------------------------ health pill -----------------------------
   bad = the outage state: the API did not answer, or answered "unavailable" (the owner's maintenance switch makes
   every customer route do that). The red "Service issue" pill and banner show, every CD-key action says so instead
   of sending (outageStop), and the page looks again by itself: 3 s, then a little longer each time, at most 12 s
   apart, one look at a time, none while the tab is hidden - so it recovers within ~15 s, with no reload. */
const health = {
  bad: false, timer: 0, wait: 0, busy: false, last: 0,
  fail() { if (!this.bad) { this.bad = true; this.wait = 0; applyStatus(); this.soon(); healthTold(); } },
  ok() { if (this.bad) { this.bad = false; clearTimeout(this.timer); this.timer = 0; applyStatus(); healthTold(); healthBack(); } },
  soon() {
    clearTimeout(this.timer); this.timer = 0;
    if (!this.bad || document.hidden) return;
    this.wait = Math.min(12000, this.wait ? Math.round(this.wait * 1.6) : 3000);
    this.timer = setTimeout(() => { this.timer = 0; this.probe(); }, this.wait);
  },
  probe() {                                              // look now (a click on a blocked action also asks for this)
    if (!this.bad || this.busy || document.hidden) return;
    if (Date.now() - this.last < 2500) { if (!this.timer) this.soon(); return; }   // just looked: the next look stays booked
    this.busy = true; this.last = Date.now();
    clearTimeout(this.timer); this.timer = 0;
    loadStatus(true).finally(() => { this.busy = false; if (this.bad) this.soon(); });
  },
};
/* Bulk / Merge (tools.js) mirror the state: opts.down() and this event */
function healthTold() { try { document.dispatchEvent(new CustomEvent('gem:health', { detail: { down: health.bad } })); } catch {} }
/* the service answers again: everything that waited picks up at once (nothing the visitor typed was touched) */
function healthBack() {
  if (state.key) { live.fails = 0; pollLiveSoon(300); refreshBalance(); }
  else if (recheckKey) { recheckKey = false; const k = normKey($('#cdk').value); if (isKey(k)) verifyCard({ quiet: true }); }
  trk.fails = 0; pollTrackSoon(800);
  if (pend && !pend.busy && pendView === 'checking') { pend.errs = 0; pendLater(1500); }
}
let recheckKey = false;                                  // a key check the outage stopped: done again once it is over
/* a CD-key action while the outage state shows: say so, send nothing, look again now */
function outageStop() {
  if (!health.bad) return false;
  toast('err', t('status_issue'), t('e_unavailable'));
  health.probe();
  return true;
}

/* ======================================================================= */
/*  THEME — a two-faced coin turns while the outgoing theme collapses into  */
/*  the button like an iris, a light ring leading it.                       */
/* ======================================================================= */
function currentTheme() { return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'; }
function applyTheme(v) {
  ls.set('gem_theme', v);
  document.documentElement.setAttribute('data-theme', v);
  const m = $('meta[name="theme-color"]'); if (m) m.content = v === 'light' ? '#f4f5f9' : '#05060a';
}
const FACE = { sun: 'i-sun', moon: 'i-moon' };
const setFace = (el) => el.replaceChildren(useIcon(currentTheme() === 'dark' ? FACE.sun : FACE.moon));   // shows what a click will GET you
function initTheme() {
  const btn = $('#themeToggle'), coin = $('#ttc');
  setFace($('#ttf')); setFace($('#ttb'));
  let busy = false;
  btn.addEventListener('click', () => {
    if (busy) return;                                   // clicks during the 620ms turn are dropped
    const next = currentTheme() === 'light' ? 'dark' : 'light';
    if (reduceMotion()) { applyTheme(next); setFace($('#ttf')); setFace($('#ttb')); return; }
    busy = true;
    const r = btn.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const reach = Math.ceil(Math.hypot(Math.max(cx, innerWidth - cx), Math.max(cy, innerHeight - cy))) + 8;
    const old = getComputedStyle(document.body).backgroundColor;   // read BEFORE the flip
    const veil = mk('div', { id: 'tvl', 'data-anim': true });
    veil.style.background = old;
    veil.style.clipPath = veil.style.webkitClipPath = `circle(${reach}px at ${cx}px ${cy}px)`;
    const ring = mk('div', { id: 'tvr', 'data-anim': true });
    ring.style.left = (cx - 16) + 'px'; ring.style.top = (cy - 16) + 'px';
    document.body.append(veil, ring);
    document.documentElement.classList.add('tswap');   // new palette lands in one frame, under the veil
    applyTheme(next);
    setFace($('#ttb'));                                 // back face only: the turn reveals the change
    btn.classList.add('flip');
    requestAnimationFrame(() => requestAnimationFrame(() => {   // two frames: commit the start state
      veil.classList.add('go'); ring.classList.add('go');
      veil.style.clipPath = veil.style.webkitClipPath = `circle(0px at ${cx}px ${cy}px)`;
    }));
    let done = false;
    const cleanup = () => {
      if (done) return; done = true;
      veil.remove(); ring.remove();
      document.documentElement.classList.remove('tswap');
      setFace($('#ttf'));                               // faces now match: drop the rotation invisibly
      coin.style.transition = 'none'; btn.classList.remove('flip'); void coin.offsetWidth; coin.style.transition = '';
      busy = false;
    };
    veil.addEventListener('transitionend', cleanup);
    setTimeout(cleanup, 1100);                          // transitionend may never fire (background tab)
  });
}

/* ======================================================================= */
/*  GLASS SWITCH — one glass pill slides under the active segment. Shared   */
/*  by the main tabs and every other 2-4 way switch (tools.js uses it too): */
/*    <div class="gsw"><span class="gsw__ink"></span>                        */
/*      <button class="gsw__b" aria-pressed="true">…</button> …</div>        */
/*  The active segment is .on, [aria-pressed=true] or [aria-selected=true]. */
/*  Call GlassSwitch.sync(el) after changing it; size changes are watched.  */
/*  Motion is transform + width only.                                       */
/* ======================================================================= */
const GlassSwitch = (() => {
  const known = new WeakSet();
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(es => es.forEach(e => place(e.target, true))) : null;
  const activeOf = (el) => el.querySelector(':scope > .gsw__b.on, :scope > .gsw__b[aria-pressed="true"], :scope > .gsw__b[aria-selected="true"]')
    || el.querySelector(':scope > button[aria-pressed="true"], :scope > [role="tab"][aria-selected="true"]');
  function place(el, instant) {
    let ink = el.querySelector(':scope > .gsw__ink');
    if (!ink) { ink = mk('span', { class: 'gsw__ink', 'aria-hidden': 'true' }); el.prepend(ink); }
    const on = activeOf(el);
    ink.classList.toggle('is-off', !on);
    if (!on || !on.offsetWidth) return;
    if (instant) ink.classList.add('is-instant');
    ink.style.width = on.offsetWidth + 'px';
    ink.style.transform = `translateX(${on.offsetLeft}px)`;
    if (instant) { void ink.offsetWidth; ink.classList.remove('is-instant'); }
  }
  function sync(el) {
    if (!el || !el.classList) return;
    const first = !known.has(el);
    if (first) { known.add(el); if (ro) ro.observe(el); }
    place(el, first);                                    // the first placement never glides in from the left
  }
  return { sync };
})();
window.GlassSwitch = GlassSwitch;

/* ======================================================================= */
/*  TABS — Redeem | Bulk | Merge keys | History                             */
/* ======================================================================= */
const TOOL_TABS = new Set(['bulk', 'merge']);
function positionInk() { const t = $('#tabs'); if (t) GlassSwitch.sync(t); }
function showTab(name) {
  $$('.tab').forEach(x => { const on = x.dataset.tab === name; x.classList.toggle('on', on); x.setAttribute('aria-selected', on); x.tabIndex = on ? 0 : -1; });
  positionInk();                                         // measured while only the tab bar changed: no page-wide forced layout
  clearMarks();                                          // a red field never waits behind another tab
  $$('.panel').forEach(p => p.classList.toggle('on', p.dataset.panel === name));
  if (TOOL_TABS.has(name)) openTools(name);
}
function initTabs() {
  const tabs = $$('.tab');
  tabs.forEach(tab => tab.addEventListener('click', () => showTab(tab.dataset.tab)));
  $('#tabs').addEventListener('keydown', e => {          // WAI-ARIA tabs: arrows / Home / End
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const i = tabs.findIndex(x => x.classList.contains('on'));
    let n = i;
    if (e.key === 'Home') n = 0; else if (e.key === 'End') n = tabs.length - 1;
    else n = (i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;   // the layout never mirrors
    e.preventDefault(); tabs[n].click(); tabs[n].focus();   // as a click: the History tab fills in the checked key too
  });
  // the tools start downloading on intent, so the tab opens at once
  tabs.filter(x => TOOL_TABS.has(x.dataset.tab)).forEach(x => {
    const warm = () => { loadTools().catch(() => {}); };
    x.addEventListener('pointerenter', warm, { once: true, passive: true });
    x.addEventListener('touchstart', warm, { once: true, passive: true });
    x.addEventListener('focus', warm, { once: true });
  });
  positionInk();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(positionInk);
  let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(positionInk, 100); });   // (ResizeObserver also covers it)
}
/* the console's top into view after a tab switch from further down (the perk tiles, "Use Bulk", "View all", a key handed
   over). WebKit drops a smooth window scroll when the new tab's content changes height meanwhile (Bulk mounting, History
   loading: measured 1.7-2.5k px short of it on the 12-month site), so: from more than a screen away it jumps; a short
   way it glides, and if that glide has not arrived after 450 ms the rest is done at once. */
const toTop = () => {
  const a = $('#app'), top = a.getBoundingClientRect().top;
  if (top >= 0) return;
  const jump = () => { const t = a.getBoundingClientRect().top; if (t < 0) window.scrollTo({ top: Math.max(0, scrollY + t - 12), behavior: 'auto' }); };
  if (top < -innerHeight || reduceMotion()) { jump(); return; }
  revealY(a, 'start');
  setTimeout(jump, 450);
};
/* a tool tab grows by ~800 px when the tools mount: once they have, the console is checked again (WebKit) */
const toTopAfterTools = () => { loadTools().then(() => requestAnimationFrame(toTop)).catch(() => {}); };

/* ---------------- Bulk + Merge: tools-i18n.js, tools.css, tools.js load on first use ---------------- */
const tools = { mounted: new Set() };
let toolsLoading = null;
function loadTools() {
  if (window.KeyTools && typeof window.KeyTools.mount === 'function') return Promise.resolve();
  if (toolsLoading) return toolsLoading;
  const a = $('#toolsAssets');
  if (!a) return Promise.reject(new Error('tools assets missing'));
  toolsLoading = new Promise((resolve, reject) => {
    const css = mk('link', { rel: 'stylesheet', href: a.dataset.css });
    const dict = document.createElement('script'), js = document.createElement('script');
    dict.src = a.dataset.dict; js.src = a.dataset.js;
    dict.async = false; js.async = false;               // the dictionary runs first, then the module
    let n = 0, over = false;
    const fail = () => {
      if (over) return; over = true; clearTimeout(tmo);
      toolsLoading = null; css.remove(); dict.remove(); js.remove();
      reject(new Error('tools failed to load'));
    };
    const done = () => {
      if (over || ++n < 3) return;
      if (!(window.KeyTools && typeof window.KeyTools.mount === 'function')) return fail();
      over = true; clearTimeout(tmo); resolve();
    };
    const tmo = setTimeout(fail, 25000);
    [css, dict, js].forEach(el => { el.addEventListener('load', done); el.addEventListener('error', fail); });
    document.head.append(css, dict, js);
  });
  return toolsLoading;
}
function toolsOpts(mode) {
  return {
    mode,
    t,
    lang: () => state.lang,
    toast: (kind, title, sub) => toast(kind, title, sub),
    api: apiCall,
    track: (orders) => toolsTrack(orders),
    getKey: () => state.key || '',
    useKey: (key) => useKey(key),
    openGuide: (chapter) => openGuide(Number(chapter) || 0),
    /* added for contract 14 / 15 (nothing above changed) */
    isKey: (k) => isKey(normKey(k)),                    // the real key shape ("G3M-" + letters / digits, KS2)
    keysChanged: (keys) => {                            // a merge used up keys: the Redeem tab's key may be one of them
      if (state.key && Array.isArray(keys) && keys.some(k => normKey(k) === state.key)) refreshBalance();
    },
    down: () => health.bad,                             // the outage state shows (also: document event 'gem:health')
    outage: () => outageStop(),                         // true = blocked: the page said why and looks again
    /* added for the 12-month look (round KS1; nothing above changed) */
    feel: () => feel(),                                 // a box shook: vibration / iOS haptic + the buzz sound (see feel())
    sym: (kind) => symMake(kind, true),                 // a Queue ('hg') / Processing ('lc') symbol, resting, watched off-screen
    symRest: (el, rest) => symRest(el, rest),           // rest = its count is 0 (still pose); else it moves (after any dialog)
  };
}
function toolsWait(panel) {
  panel.replaceChildren(mk('div', { class: 'tools-wait', role: 'status' },
    mk('span', { class: 'spin' }), mk('span', { 'data-i18n': 'tools_loading', text: t('tools_loading') })));
}
function toolsFail(panel, mode) {
  panel.replaceChildren(mk('div', { class: 'tools-fail', role: 'alert' }, svg(I.warn),
    mk('p', { 'data-i18n': 'tools_fail', text: t('tools_fail') }),
    mk('button', { type: 'button', class: 'btn btn--quiet btn--sm', 'data-i18n': 'k_retry', text: t('k_retry'), on: { click: () => openTools(mode) } })));
}
function toolsCrash(e) { try { console.warn('tools:', e && e.message); } catch {} }
async function openTools(mode) {
  const panel = $('#' + mode + 'Panel');
  if (!panel) return;
  if (tools.mounted.has(mode)) { try { window.KeyTools.show(mode); } catch (e) { toolsCrash(e); } return; }
  if (!panel.querySelector('.tools-wait')) toolsWait(panel);
  try { await loadTools(); }
  catch { if (!tools.mounted.has(mode)) toolsFail(panel, mode); return; }
  if (tools.mounted.has(mode)) return;                  // a second click raced us
  try {
    panel.replaceChildren();                            // the module gets an empty panel
    window.KeyTools.mount(panel, toolsOpts(mode));
    tools.mounted.add(mode);
    if (panel.classList.contains('on')) window.KeyTools.show(mode);
  } catch (e) { toolsCrash(e); toolsFail(panel, mode); }
}
function toolsTrack(orders) {
  if (!Array.isArray(orders)) return;
  const list = orders.slice(0, 200).filter(o => o && ID_RE.test(String(o.id || '')));
  if (!list.length) return;
  trackAdd(list.map(o => ({ id: String(o.id), hint: o.hint, email: o.email })));
  if (state.key && list.some(o => hintIs(o.hint, state.key))) { live.forceList = true; pollLiveSoon(1200); }
}
/* put a key into the Redeem tab and check it ("Use this key" in Bulk / Merge: real-shaped keys only) */
function useKey(key) {
  const k = normKey(key);
  if (!isKey(k)) return false;
  putKey(k);
  return true;
}
/* ...and a #cdk= link: its value goes in as it is, and a wrong one is marked (never sent) */
function putKey(k) {
  showTab('redeem');
  const cdk = $('#cdk');
  if (state.key && state.key !== k) unbindKey();
  setVal(cdk, k);
  verifyCard();
  toTop();
}

/* ======================================================================= */
/*  SERVICE STATUS, NOTICE, GUIDE                                           */
/* ======================================================================= */
/* live: the header queue's poll - it touches the page only when something changed (only the queue changed: only the
   pill is updated), so a quiet poll costs one small request and no DOM work */
let statusSig = '', queueSig = '';
let statusClockOffsetSec = 0, statusFetchedAtMs = 0, countdownTimer = 0, lastZeroProbeAt = 0, wasServiceBlocked = false;

function formatCountdown(sec) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const pad = n => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function getPauseRemainingSec(s = state.status) {
  if (!s) return null;
  if (typeof s.pause_resume_at === 'number' && Number.isFinite(s.pause_resume_at)) {
    const srvNow = (Date.now() / 1000) + statusClockOffsetSec;
    return Math.max(0, Math.ceil(s.pause_resume_at - srvNow));
  }
  if (typeof s.pause_remaining_seconds === 'number' && Number.isFinite(s.pause_remaining_seconds) && statusFetchedAtMs) {
    const elapsed = (Date.now() - statusFetchedAtMs) / 1000;
    return Math.max(0, Math.ceil(s.pause_remaining_seconds - elapsed));
  }
  return null;
}

function buildPausedBannerText(s = state.status) {
  if (!s) return '';
  const rem = getPauseRemainingSec(s);
  if (s.maintenance) {
    const base = s.maintenance_reason || t('maint_text');
    return rem !== null && rem > 0
      ? `${base} · ${t('maint_resumes_in', { t: formatCountdown(rem) })}`
      : base;
  }
  if (s.orders_paused) {
    const timerTxt = rem === null ? '' : (rem > 0 ? t('pause_resumes_in', { t: formatCountdown(rem) }) : t('pause_checking'));
    const reasonTxt = s.pause_reason || t('pause_text');
    return timerTxt ? `${timerTxt} — ${reasonTxt}` : reasonTxt;
  }
  return '';
}

function emitStatusEvent() {
  try {
    document.dispatchEvent(new CustomEvent('gem:status', {
      detail: { status: state.status, remaining: getPauseRemainingSec(state.status) }
    }));
  } catch {}
}

async function loadStatus(bg, live) {
  try {
    const s = live ? await api.statusLive() : await api.status(bg);
    liveMiss = 0;
    if (typeof s.server_time === 'number' && Number.isFinite(s.server_time)) {
      statusClockOffsetSec = s.server_time - (Date.now() / 1000);
    }
    statusFetchedAtMs = Date.now();
    const prevBlocked = wasServiceBlocked;
    state.status = {
      ...state.status,
      ...s,
      orders_paused: Boolean(s.orders_paused),
      maintenance: Boolean(s.maintenance),
    };
    state.statusRead = true;
    const nowBlocked = !health.bad && (state.status.maintenance || state.status.orders_paused || state.status.accepting === false);
    wasServiceBlocked = nowBlocked;

    const { queue, server_time: _st, pause_remaining_seconds: _prs, ...rest } = state.status;
    const sig = JSON.stringify(rest) + '|' + health.bad, qs = JSON.stringify(queue);
    if (prevBlocked && !nowBlocked && !health.bad && live) {
      toast('ok', t('status_ok'), t('pause_recovered'));
    }
    if (live && sig === statusSig) {
      if (qs !== queueSig) { queueSig = qs; renderQueue(); }
      return;
    }
    statusSig = sig; queueSig = qs;
  } catch (e) {
    if (live) liveMiss = Math.min(liveMiss + 1, 4); /* the health pill already reflects outages */
    if (e && e.data && typeof e.data.christmas === 'boolean') state.status.christmas = e.data.christmas;
  }
  applyStatus();
  updateEstimate();
}
/* owner, 3 Dec: the header's Queue / Processing counts are LIVE, exactly like the 12-month site - read again every
   second while the tab is shown (one shared server reading serves every visitor; a quiet second costs one small
   request and no DOM work). A refused or lost read waits a little longer before the next (2 s, 4 s, ... at most 10 s,
   the 12-month backoff); while the server has no numbers at all, every 5 s (or 2 s during pause/maintenance for quick auto-recovery). */
const LIVE_MS = 1000, PAUSE_MS = 2000, IDLE_MS = 5000;
let statusTimer = 0, liveMiss = 0;
const statusPace = () => {
  if (liveMiss) return Math.min(10000, LIVE_MS * 2 ** liveMiss);
  if (state.statusRead && !state.status.queue) {
    return (state.status.orders_paused || state.status.maintenance || state.status.accepting === false) ? PAUSE_MS : IDLE_MS;
  }
  return LIVE_MS;
};
function statusLoop(ms) {
  clearTimeout(statusTimer); statusTimer = 0;
  if (document.hidden) return;
  statusTimer = setTimeout(() => {
    statusTimer = 0;
    if (document.hidden) return;
    if (health.bad) { statusLoop(); return; }            // health.probe looks meanwhile; back to the pace once it is over
    loadStatus(true, true).finally(() => { if (!statusTimer) statusLoop(); });
  }, ms === undefined ? statusPace() : ms);
}
/* a queue number exactly as the service gives it, grouped the page language's way in latin digits ("1,623", "1 623",
   "1.623"): this line is often 1,000+ long, so the 12-month "999+" cap (its line never got there) would hide the real
   figure (H, 3 Dec); only a figure past 99,999 (a glitch, not a queue) is capped, so the header keeps its width */
const numFmt = new Map();
const count = (n) => {
  n = Math.max(0, Math.floor(Number(n) || 0));
  let f = numFmt.get(state.lang);
  if (!f) {
    try { f = new Intl.NumberFormat(state.lang + '-u-nu-latn', { maximumFractionDigits: 0 }); } catch { f = { format: String }; }
    numFmt.set(state.lang, f);
  }
  return n > 99999 ? f.format(99999) + '+' : f.format(n);
};
const qNum = (n) => n !== null && n !== undefined && n !== '' && Number.isFinite(Number(n));
/* status.queue.waiting = orders waiting in line for activation right now (the line as our newest waiting order sees
   it); null (or no queue, or the outage state): no pill and the header exactly as without it (owner, 1 Dec).
   The dock is right-aligned, so the pill coming, going or growing a digit moves the status box beside it: that move is
   made a glide (FLIP - the box keeps its old place by a transform, which then runs to none on the compositor), so
   nothing jumps; phones hang the number under the status box (absolute: nothing moves). Only a change calls this
   (loadStatus compares the reply first). */
function glideX(el, mutate) {
  const x0 = el.getBoundingClientRect().left;
  mutate();
  const dx = Math.round(x0 - el.getBoundingClientRect().left);
  if (!dx || typeof el.animate !== 'function') return;
  el.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }],
    { duration: reduceMotion() ? 1 : 320, easing: 'cubic-bezier(.2, .8, .2, 1)' });
}
/* KS2 (owner 2 Dec): "Queue N · Processing M" - status.queue.processing is the second part (the 12-month pill's
   Processing, loading-circle symbol); null -> Queue only; waiting null -> no pill at all (as before) */
function renderQueue() {
  const q = state.status.queue, pill = $('#queuePill'), hq = $('#hq'), pp = $('#qProcP');
  if (!pill) return;
  const show = !health.bad && !!q && typeof q === 'object' && qNum(q.waiting);
  const proc = show && qNum(q.processing);
  const w = show ? count(q.waiting) : '', p = proc ? count(q.processing) : '';
  if (show) {                                            // words in the page's language (a switch re-runs this)
    pill.setAttribute('aria-label', t('hq_queue') + ' ' + w + (proc ? ' · ' + t('hq_proc') + ' ' + p : ''));
    pill.title = t('q_expl_w', { n: w }) + (proc ? ' ' + t('q_expl_p', { n: p }) : '');
  }
  if (show !== !pill.hidden || (show && ($('#qWait').textContent !== w || proc === pp.hidden || (proc && $('#qProc').textContent !== p)))) {
    glideX($('#statusDot'), () => {
      pill.hidden = !show;
      hq.classList.toggle('has-q', show);
      if (show) { $('#qWait').textContent = w; pp.hidden = !proc; if (proc) $('#qProc').textContent = p; }
    });
  }
  symRest($('.sym--hg', pill), !show || w === '0');      // a count of 0 (or no pill): its symbol rests
  symRest($('.sym--lc', pill), !proc || p === '0');
}
/* a tap / click on the status box or the numbers: what they are, in words, each with its symbol (one toast; a second
   press restarts it): orders waiting in line for activation right now, and orders being activated */
function explainQueue() {
  const q = state.status.queue;
  if (!q || !qNum(q.waiting) || !$('#hq').classList.contains('has-q')) return;
  const w = count(q.waiting), tw = t('q_expl_w', { n: w });
  const proc = qNum(q.processing), p = proc ? count(q.processing) : '', tp = proc ? t('q_expl_p', { n: p }) : '';
  // the symbol and its words are parted by a space (not a margin), so Arabic - read right to left - keeps the gap too
  const s = symMake('hg'); symRest(s, w === '0');
  const lines = [mk('span', { class: 'tqx' }, s, ' ' + tw)];
  if (proc) { const s2 = symMake('lc'); symRest(s2, p === '0'); lines.push(mk('br'), mk('span', { class: 'tqx' }, s2, ' ' + tp)); }
  toast('info', t('a_queue'), proc ? tw + ' ' + tp : tw, lines);
}
function renderStatusCountdown() {
  const s = state.status;
  if (health.bad || (!s.orders_paused && !(s.maintenance && s.pause_resume_at != null))) {
    clearInterval(countdownTimer); countdownTimer = 0;
    return;
  }
  const rem = getPauseRemainingSec(s);
  if (s.orders_paused && !s.maintenance) {
    const lbl = rem !== null && rem > 0 ? t('status_paused_time', { t: formatCountdown(rem) }) : t('status_paused');
    [$('#statusDot > span[data-i18n]') || $('#statusDot > span'), $('#footStatus')].forEach(el => {
      if (el) el.textContent = lbl;
    });
  }
  const txt = buildPausedBannerText(s);
  if (txt) {
    $('#announceText').textContent = txt;
    const sub = $('#submitBtn');
    if (sub) sub.title = txt;
  }
  emitStatusEvent();
  if (rem === 0 && !document.hidden && Date.now() - lastZeroProbeAt >= 3500) {
    lastZeroProbeAt = Date.now();
    loadStatus(true, true);
  }
}

function syncStatusCountdown() {
  const s = state.status;
  const needTick = !health.bad && (s.orders_paused || (s.maintenance && s.pause_resume_at != null));
  if (!needTick) {
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = 0; }
    return;
  }
  if (!countdownTimer) {
    countdownTimer = setInterval(renderStatusCountdown, 1000);
  }
}

function applyStatus() {
  const s = state.status;
  let key = 'status_ok', cls = '';
  if (health.bad) { key = 'status_issue'; cls = 'is-down'; }
  else if (s.maintenance) { key = 'status_down'; cls = 'is-warn'; }
  else if (s.orders_paused) { key = 'status_paused'; cls = 'is-warn'; }
  // the pill and every [data-health] element (e.g. the footer status's animated symbol: CSS ".is-down > .sym--ops")
  [$('#statusDot'), $('#footStatus'), ...$$('[data-health]')].forEach(el => {
    if (!el) return;
    el.classList.toggle('is-down', cls === 'is-down'); el.classList.toggle('is-warn', cls === 'is-warn');
  });
  // the words only (a direct child span: the symbol beside them is never touched)
  const rem = getPauseRemainingSec(s);
  [$('#statusDot > span[data-i18n]') || $('#statusDot > span'), $('#footStatus')].forEach(el => {
    if (el) {
      el.setAttribute('data-i18n', key);
      el.textContent = (key === 'status_paused' && rem !== null && rem > 0)
        ? t('status_paused_time', { t: formatCountdown(rem) })
        : t(key);
    }
  });

  let text = '';
  if (health.bad) text = t('e_unavailable');
  else if (s.maintenance || s.orders_paused) text = buildPausedBannerText(s);
  else if (s.notice) text = msgText(s.notice, t('srv_other'));
  $('#announceText').textContent = text;
  const banner = $('#announce');
  banner.classList.toggle('show', !!text);
  banner.classList.toggle('is-bad', health.bad);

  const sub = $('#submitBtn');
  sub.classList.toggle('is-blocked', health.bad || s.maintenance || s.orders_paused || s.accepting === false);
  sub.title = health.bad
    ? t('e_unavailable')
    : (s.maintenance || s.orders_paused)
      ? buildPausedBannerText(s)
      : (s.accepting === false ? t('k_service_closed') : '');
  if (health.bad) sub.setAttribute('aria-disabled', 'true'); else sub.removeAttribute('aria-disabled');
  ['#verifyBtn', '#histBtn', '#sendAgain'].forEach(q => { const b = $(q); if (b) outBlock(b); });
  $$('.task [data-retry]').forEach(outBlock);
  renderQueue();
  syncStatusCountdown();
  emitStatusEvent();
  if (typeof s.christmas === 'boolean') {
    document.documentElement.dataset.xmas = s.christmas ? '1' : '0';
    if (typeof window.setChristmasMode === 'function') window.setChristmasMode(s.christmas);
  }
}
/* the outage state: every CD-key action looks disabled - aria-disabled, so a click still says why instead of nothing
   happening (outageStop). Card buttons are re-made by polls, so taskCard calls this for its own too. */
function outBlock(b) {
  b.classList.toggle('is-blocked', health.bad);
  if (health.bad) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled');
}
const perAccount = () => Number(state.status.cost) || 1;

async function maybeAutoModals() {
  const s = state.status;
  if (s.notice && s.notice_id && !health.bad) {   // operator notice: once per day per notice
    const sig = today() + '|' + s.notice_id;
    if (ls.get('gem_announce') !== sig) {
      await openModal({
        title: t('m_announce'),
        body: modalText(msgText(s.notice, t('srv_other'))),
        actions: [{ label: t('m_got_it'), kind: 'primary', value: true }],
      });
      ls.set('gem_announce', sig);
    }
  }
  if (ls.get('gem_guide') !== today()) autoGuide();
}
/* First visit of the day: the video guide's theatre opens by itself with its poster (no autoplay, no video bytes until
   a click) - once the page's entrance is over and the main thread is idle, and only if the visitor has not started
   doing something meanwhile (it never pops up under a typing hand). */
function autoGuide() {
  const go = () => {
    if (touched || document.hidden || document.querySelector('dialog[open]')) return;
    ls.set('gem_guide', today());
    openGuide(0, null, { auto: true });
  };
  const idle = window.requestIdleCallback ? () => requestIdleCallback(go, { timeout: 1500 }) : go;
  setTimeout(idle, Math.max(300, 1900 - performance.now()));
}
async function showGuide() {
  const r = await openModal({
    title: t('guide_modal_title'), wide: true, html: $('#guideTpl').innerHTML,
    actions: [{ label: '▶  ' + t('th_watch_full'), kind: 'ghost', value: 'watch' }, { label: t('m_got_it'), kind: 'primary', value: true }],
  });
  if (r.value === 'watch') openGuide(0);
}

/* ---------------- Gmail guide: guide.js + guide.css load on first use ---------------- */
let guideLoading = null;
function loadGuide() {
  if (window.GuideTheatre) return Promise.resolve();
  if (guideLoading) return guideLoading;
  const a = $('#guideAssets');
  if (!a) return Promise.reject(new Error('guide assets missing'));
  guideLoading = new Promise((resolve, reject) => {
    const css = document.createElement('link'), js = document.createElement('script');
    css.rel = 'stylesheet'; css.href = a.dataset.css;
    js.src = a.dataset.js; js.async = true;
    let n = 0;
    const done = () => { if (++n === 2) resolve(); };
    const fail = () => { guideLoading = null; css.remove(); js.remove(); reject(new Error('guide failed to load')); };
    css.onload = done; js.onload = done; css.onerror = fail; js.onerror = fail;
    document.head.append(css, js);
  });
  return guideLoading;
}
/* opts.auto: opened by the page itself (poster only, no autoplay). The guide is English only (owner): nothing in it
   is translated here. */
async function openGuide(chapter = 0, from = null, opts = {}) {
  try { await loadGuide(); } catch { if (!opts.auto) toast('err', t('e_network')); return; }
  if (opts.auto && (touched || document.querySelector('dialog[open]'))) return;   // the visitor got there first
  window.GuideTheatre.open({
    ...opts, chapter, from, t, translate: translateTree, reduce: reduceMotion,
    onStart: () => {   // "Start activation": straight to the first empty field
      showTab('redeem');
      const el = state.key ? $('#acEmail') : $('#cdk');
      revealY(el);
      el.focus({ preventScroll: true });
      glow(el);
    },
  });
}
/* Every [data-guide] button opens the guide at its step (data-guide = 0-based chapter; data-guide-t="key" starts at
   the step's key moment). Delegated, so buttons inside translated text (the checklist, the full guide) work too.
   guide.js + guide.css load on the first sign of intent - and once the page is idle after its entrance, so even a
   first tap opens at once (guide.js then builds the theatre and decodes the first poster; no video bytes). Inserting
   guide.css restyles the page for ~5-10 ms with a 4x CPU throttle (measured), hence idle, not at load. */
function initGuide() {
  const evs = ['pointerover', 'pointerdown', 'focusin', 'touchstart'];
  const intent = (e) => { if (e.target instanceof Element && e.target.closest('[data-guide]')) warm(); };
  const warm = () => { loadGuide().then(() => evs.forEach(ev => document.removeEventListener(ev, intent)), () => {}); };
  document.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('[data-guide]') : null;
    if (!b || b.disabled) return;
    e.preventDefault();
    if (b.closest('#modal')) closeModal(undefined);   // a guide button inside the text guide: the video takes over
    openGuide(Number(b.dataset.guide) || 0, b);
  });
  evs.forEach(ev => document.addEventListener(ev, intent, { passive: true }));
  const c = navigator.connection;
  if (c && (c.saveData || /(^|-)2g$/.test(c.effectiveType || ''))) return;   // Save-Data / 2G: on intent only
  const idle = window.requestIdleCallback ? (f) => requestIdleCallback(f, { timeout: 4000 }) : (f) => setTimeout(f, 1500);
  setTimeout(() => idle(warm), 2500);
}

/* ======================================================================= */
/*  REDEEM — key, account and submit on one screen                          */
/* ======================================================================= */
/* A CD key as the server wants it (KS2): as typed - never upper-cased (the activation service's keys may tell the
   cases apart) - with no whitespace anywhere; the dashes a chat app or a word processor puts in place of "-" count as
   "-" and invisible zero-width characters picked up with a copy are dropped (as tools.js does). Nothing else is
   changed, so a look-alike or full-width letter can never pass for a real key (the server refuses those too). */
const normKey = (s) => String(s ?? '').replace(/\s+/g, '').replace(/[‐-―−]/g, '-').replace(/[​-‍⁠﻿]/g, '');
/* the shape of a real key: "G3M-" then letters, digits and dashes (the customer's own key - the service's keys all
   start so). Checked before ANY request that carries a key; the server checks again and decides (400 bad_key is
   shown the same way). */
const KEY_SHAPE = /^(?:G3M|YH)-[A-Z0-9_]{1,}(?:-[A-Z0-9_]{1,}){0,20}$/i;   // Partner G3M-... keys and YouuHost YH-... client keys
const isKey = (k) => k.length <= 120 && KEY_SHAPE.test(k);
/* "#cdk=KEY" (exactly one value) -> the key as typed there (normalised; its shape is checked when it is used), '' otherwise */
function hashKey(hash) {
  let all;
  try { all = new URLSearchParams(String(hash || '').replace(/^#/, '')).getAll('cdk'); } catch { return ''; }
  if (all.length !== 1) return '';
  const k = normKey(all[0]);
  return /^[A-Za-z0-9_-]{4,120}$/.test(k) ? k : '';
}
/* client token encoded in the URL path (/service-activation-gemini-com-YH-... or /service-activation-gemini-com/YH-...) */
function takePathToken() {
  const p = String(location.pathname || '');
  let m = /^\/service-activation-gemini-com-(.+?)\/?$/.exec(p);
  if (!m) m = /^\/service-activation-gemini-com\/([^/]+)\/?$/.exec(p);
  if (!m) return '';
  try {
    const k = normKey(decodeURIComponent(m[1]));
    return /^[A-Za-z0-9_-]{4,120}$/.test(k) ? k : '';
  } catch { return ''; }
}
/* a key handed over in this page's address (#cdk=...): read it, then take it out of the address bar at once */
function takeDeepLink() {
  const hash = location.hash || '';
  if (!/[#&]cdk=/.test(hash)) return '';
  const k = hashKey(hash);
  try { history.replaceState(null, '', location.pathname + location.search); } catch {}
  return k;
}
/* this page's own link (#cdk=... or /service-activation-gemini-com-...) pasted into a key field -> just the key */
const samePage = (p) => String(p || '/').replace(/index\.html$/, '');
function keyFromLink(text) {
  const s = String(text || '').trim();
  if (!/^https?:\/\//i.test(s)) return '';
  let u; try { u = new URL(s); } catch { return ''; }
  if (u.username || u.password) return '';
  const pm = /^\/service-activation-gemini-com-(.+?)\/?$/i.exec(u.pathname) || /^\/service-activation-gemini-com\/([^/]+)\/?$/i.exec(u.pathname);
  if (pm) {
    try {
      const pk = normKey(decodeURIComponent(pm[1]));
      if (/^[A-Za-z0-9_-]{4,120}$/.test(pk)) return pk;
    } catch {}
  }
  if (!s.includes('#')) return '';
  if (u.origin !== location.origin || samePage(u.pathname) !== samePage(location.pathname)) return '';
  return hashKey(u.hash);
}
/* the text of a paste event ("text/plain" first: every engine has it; "text" is the old alias) */
const pasted = (e) => { try { const d = e.clipboardData || window.clipboardData; return (d && (d.getData('text/plain') || d.getData('text'))) || ''; } catch { return ''; } };
function initRedeem() {
  const cdk = $('#cdk'), hc = $('#histCdk');
  $('#verifyBtn').addEventListener('click', () => verifyCard());
  // (a held Enter repeats: one check per press, not one per repeat)
  cdk.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) verifyCard(); } });
  cdk.addEventListener('paste', (e) => {
    let text = '';
    text = pasted(e);
    const fromLink = keyFromLink(text);
    if (fromLink) {                                      // our own redeem link: keep only the key (before maxlength can cut it)
      e.preventDefault();
      setVal(cdk, fromLink);
      if (fromLink !== state.key) verifyCard();
      return;
    }
    setTimeout(() => {
      const k = normKey(cdk.value);
      if (k !== cdk.value) setVal(cdk, k);
      if (isKey(k) && k !== state.key) verifyCard();    // a whole real-shaped key pasted: check it at once
    }, 0);
  });
  cdk.addEventListener('input', () => { if (state.key && normKey(cdk.value) !== state.key) unbindKey(); });
  hc.addEventListener('paste', (e) => {
    let text = '';
    text = pasted(e);
    const k = keyFromLink(text);
    if (k) { e.preventDefault(); setVal(hc, k); return; }
    setTimeout(() => { const v = normKey(hc.value); if (v !== hc.value) setVal(hc, v); }, 0);
  });

  ['acEmail', 'acPass', 'acCode1', 'acCode2'].forEach(id => {
    const el = $('#' + id);
    if (el) el.addEventListener('input', () => { updateEstimate(); syncFlow(); });
  });
  initCodes();
  $$('.reveal-btn[data-reveal]').forEach(b => b.addEventListener('click', () => {
    const inp = $('#' + b.dataset.reveal);
    inp.type = inp.type === 'password' ? 'text' : 'password';
    b.classList.toggle('on', inp.type === 'text');
    b.setAttribute('aria-pressed', String(inp.type === 'text'));
  }));
  // (Bulk's panel grows by ~800 px when the tools mount: once they have, the console is checked again - the WebKit case)
  $('#toBulk').addEventListener('click', () => { showTab('bulk'); $('#tab-bulk').focus({ preventScroll: true }); toTop(); toTopAfterTools(); });
  $('#toBulk').addEventListener('pointerenter', () => { loadTools().catch(() => {}); }, { once: true, passive: true });
  // the perk tiles "Many at once" -> Bulk and "On any device" -> History: as a press of that tab (History fills in the
  // checked key), the tab focused, the console brought into view (on phones the tiles come last). Bulk's files start
  // loading on the first sign of intent, as for the tab. (The first tile is a [data-guide] button: initGuide.)
  $$('.perk[data-go]').forEach(b => {
    const tab = $('#tab-' + b.dataset.go);
    if (!tab) return;
    b.addEventListener('click', () => { tab.click(); tab.focus({ preventScroll: true }); toTop(); if (TOOL_TABS.has(tab.dataset.tab)) toTopAfterTools(); });
    if (TOOL_TABS.has(tab.dataset.tab)) ['pointerenter', 'touchstart', 'focus'].forEach(ev => b.addEventListener(ev, () => { loadTools().catch(() => {}); }, { once: true, passive: true }));
  });
  $('#redeemForm').addEventListener('submit', e => { e.preventDefault(); submitTasks(); });
}

function normCard(r) {
  return {
    known: !!r.exists, active: r.active !== false, frozen: !!r.frozen,
    freezeReason: r.freeze_reason || null, timer: r.timer || null,
    remaining: String(r.credits ?? '0'), total: String(r.total ?? '0'),
    remU: Number(r.left || 0), totU: Number(r.cap || 0),
  };
}
function formatLinkHHMM(totalSec) {
  const s = Math.max(0, Math.floor(Number(totalSec) || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  return String(hrs).padStart(2, '0') + ':' + String(mins).padStart(2, '0');
}
let linkTimerTick = 0;
let expiryRecheckSent = false;
function stopLinkTimer() {
  if (linkTimerTick) { clearInterval(linkTimerTick); linkTimerTick = 0; }
}
function renderLinkTimer() {
  const pill = $('#linkTimerPill');
  if (!pill) return;
  const tm = state.card && state.card.timer;
  if (!tm || (!tm.enabled && !state.card.frozen)) {
    pill.hidden = true;
    stopLinkTimer();
    return;
  }
  const updateDisplay = () => {
    const cur = state.card && state.card.timer;
    if (!cur || (!cur.enabled && !(state.card && state.card.frozen))) {
      pill.hidden = true; stopLinkTimer(); return;
    }
    const frozen = !!(cur.frozen || (state.card && state.card.frozen));
    const paused = !!(cur.paused && !frozen);
    let remSec = cur.remaining_seconds == null ? 0 : Number(cur.remaining_seconds);
    if (cur.enabled && !paused && !frozen && cur.sync_at) {
      const passed = Math.max(0, Math.floor((Date.now() - Number(cur.sync_at)) / 1000));
      remSec = Math.max(0, remSec - passed);
    }
    pill.hidden = false;
    pill.classList.toggle('is-frozen', frozen);
    pill.classList.toggle('is-paused', paused);
    const lblEl = $('#linkTimerLabel'), valEl = $('#linkTimerValue');
    if (lblEl) {
      const k = frozen ? 'timer_frozen' : paused ? 'timer_paused' : 'timer_valid';
      lblEl.setAttribute('data-i18n', k);
      lblEl.textContent = t(k);
    }
    if (valEl) {
      valEl.textContent = cur.enabled ? formatLinkHHMM(remSec) : (frozen ? 'FROZEN' : '--:--');
    }
    if (cur.enabled && remSec <= 0 && !paused && !frozen && !expiryRecheckSent && state.key) {
      expiryRecheckSent = true;
      verifyCard({ quiet: true });
    }
  };
  expiryRecheckSent = false;
  updateDisplay();
  stopLinkTimer();
  if (tm.enabled && !tm.paused && !tm.frozen && !(state.card && state.card.frozen)) {
    linkTimerTick = setInterval(() => { if (!document.hidden) updateDisplay(); }, 1000);
  }
}
const DEFAULT_PHS = { acEmail: 'example@gmail.com', acPass: '••••••••', acCode1: '12345678', acCode2: '87654321' };
function syncFreezeLock() {
  const isFrozen = !!(state.card && state.card.frozen);
  const form = $('#redeemForm');
  if (form) form.classList.toggle('is-frozen', isFrozen);
  CRED_IDS.forEach(id => {
    const el = $('#' + id);
    if (!el) return;
    el.disabled = isFrozen;
    el.readOnly = isFrozen;
    if (isFrozen) {
      el.value = '';
      el.placeholder = t('k_frozen_input');
    } else if (DEFAULT_PHS[id]) {
      el.placeholder = DEFAULT_PHS[id];
    }
  });
  $$('#redeemForm .reveal-btn[data-reveal]').forEach(b => { b.disabled = isFrozen; });
  const sub = $('#submitBtn');
  if (sub) {
    sub.disabled = isFrozen || state.submitting;
    if (isFrozen) sub.title = t('k_frozen_sub');
  }
}
function unbindKey() {
  state.key = ''; state.card = null;
  state.retryOf = '';                                    // "Try again" belongs to an order of the key that was checked
  ss.set(KEY_SS, null);
  ls.del(KEY_LS);
  $('.keyrow').classList.remove('verified');
  $('#balanceWrap').hidden = true;
  syncFreezeLock();
  renderLinkTimer();
  stopLive();
  $('#taskList').replaceChildren();
  liveCache.clear();
  live.total = 0; live.lastList = 0; live.failAt = 0; live.refund = false;
  syncLive();
  updateEstimate();
  pollTrackSoon(800);                                    // this key's tracked orders now show under "Other orders"
}

/* returns true when the key exists and can be used to submit */
async function verifyCard({ quiet = false, restoring = false } = {}) {
  const input = $('#cdk'), key = normKey(input.value);
  if (key !== input.value) setVal(input, key);
  const why = keyRule(key);
  if (why) {                                             // empty or not a key's shape: nothing is sent
    if (restoring) { setVal(input, ''); ss.set(KEY_SS, null); ls.del(KEY_LS); } else markBad(input, why);
    return false;
  }
  const isBrandedLinkKey = /^YH-/i.test(key);
  if (health.bad && !isBrandedLinkKey) { recheckKey = true; if (!restoring) outageStop(); return false; }
  return withBusy($('#verifyBtn'), '', async () => {
    try {
      const r = await api.key(key);
      const c = normCard(r);
      if (!c.known) {
        unbindKey();
        if (restoring) { setVal(input, ''); return false; }
        // a key this site merged into a new key: that, in its own words (not "not valid / not found")
        if (r.msg && r.msg.code === 'key_merged') markBad(input, 'k_key_merged');
        else markBad(input, 'k_invalid', { sub: msgText(r.msg, t('k_invalid_sub')) });
        return false;
      }
      const changed = state.key !== key;
      const prev = state.card;
      state.key = key; state.card = c;
      recheckKey = false;
      clearMark(input);
      ss.set(KEY_SS, key);
      if (LINK_SCOPE || !/^YH-/i.test(key)) ls.set(KEY_LS, key);
      else ls.del('gem_key');
      $('.keyrow').classList.add('verified');
      renderBalance(!prev || changed);
      syncFreezeLock();
      renderLinkTimer();
      updateEstimate();
      if (changed) { $('#taskList').replaceChildren(); liveCache.clear(); live.lastList = 0; live.failAt = 0; live.refund = false; }
      startLive();
      rerenderTasks();                                   // "Try again" depends on this key's credit
      if (c.frozen) { if (!restoring) toast('err', t('k_frozen'), t('k_frozen_sub')); return false; }
      if (!c.active) { if (!restoring) toast('err', t('k_disabled')); return false; }
      if (c.remU <= 0) { if (!quiet) toast('info', t('k_no_credit'), t('k_no_credit_sub')); return true; }
      if (!quiet) buzz(18);                              // no toast: the balance box under the key shows the result
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'bad_key') {   // the server's own shape check: the same message as ours
        if (restoring) { setVal(input, ''); ss.set(KEY_SS, null); ls.del(KEY_LS); } else markBad(input, 'k_bad_key');
        return false;
      }
      if (e instanceof ApiError && e.code === 'key_merged') {   // (audit X1) merged into a new key here: as an unknown key
        unbindKey();
        if (restoring) { setVal(input, ''); return false; }
        markBad(input, 'k_key_merged');
        return false;
      }
      if (health.bad) recheckKey = true;                 // no answer: checked again by itself once the service is back
      if (!restoring) toast('err', t('k_verify_fail'), errText(e));
      return false;
    }
  });
}

/* credits count up the first time a key is shown */
function countUp(el, to) {
  const target = Number(to);
  if (!isFinite(target) || reduceMotion() || target <= 0) { el.textContent = to; return; }
  const dec = String(to).includes('.') ? 1 : 0, t0 = performance.now(), dur = 700;
  const step = (now) => {
    const p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 3);
    el.textContent = (target * e).toFixed(dec);
    if (p < 1) requestAnimationFrame(step); else el.textContent = to;
  };
  requestAnimationFrame(step);
}
function renderBalance(animate) {
  const c = state.card; if (!c) return;
  const status = c.frozen
    ? ['bad', t('k_frozen')]
    : !c.active
      ? ['bad', t('k_disabled')]
      : (c.remU <= 0 ? ['warn', t('k_no_credit')] : ['good', t('k_active')]);
  const left = mk('b', { id: 'credLeft', text: c.remaining });
  $('#balance').replaceChildren(
    mk('span', { class: 'good' }, t('k_remaining') + ' ', left),
    mk('span', null, t('k_total') + ' ', mk('b', { text: c.total })));
  if (animate) countUp(left, c.remaining);
  const lbl = $('#quotaLabel'); lbl.textContent = status[1]; lbl.className = 'balance__lbl is-' + status[0];
  const wrap = $('#balanceWrap'), bar = $('#quotaBar');
  const first = wrap.hidden;
  wrap.hidden = false;
  wrap.className = 'balance is-' + status[0];
  const pct = c.totU > 0 ? Math.max(c.remU > 0 ? .03 : 0, Math.min(1, c.remU / c.totU)) : 0;
  const fill = () => { bar.style.transform = `scaleX(${pct})`; };
  if (first) { bar.style.transform = 'scaleX(0)'; twoFrames(fill); }   // it grows from zero (no forced layout)
  else requestAnimationFrame(fill);
}

const clean2fa = (v) => String(v || '').replace(/[\s-]+/g, '').replace(/=+$/, '');
/* a 6-digit one-time code is the most common mistake; Google's key is 32 letters/digits.
   Once a real key is pasted, the tip shows the 6-digit code Google asks for to finish adding the
   authenticator - computed here in the browser (RFC 6238, WebCrypto); the key never leaves the page. */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32bytes(s) {
  let bits = 0, val = 0;
  const out = [];
  for (const c of s) {
    const i = B32.indexOf(c);
    if (i < 0) return null;
    val = ((val << 5) | i) & 0xfff; bits += 5;
    if (bits >= 8) { bits -= 8; out.push((val >>> bits) & 255); }
  }
  return new Uint8Array(out);
}
async function totpNow(key) {
  const raw = b32bytes(key);
  if (!raw || raw.length < 10 || !(window.crypto && crypto.subtle)) return null;
  const k = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const now = Date.now() / 1000, ctr = Math.floor(now / 30);
  const msg = new DataView(new ArrayBuffer(8));
  msg.setUint32(0, Math.floor(ctr / 4294967296)); msg.setUint32(4, ctr >>> 0);
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', k, msg.buffer));
  const o = h[h.length - 1] & 15;
  const n = (((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6;
  return { code: String(n).padStart(6, '0'), left: 30 - Math.floor(now % 30) };
}
let totpKey = '', totpTimer = 0;
async function renderTotp() {
  const key = totpKey, tip = $('#tip2fa');
  if (!key || document.hidden) return;
  let r = null;
  try { r = await totpNow(key); } catch { r = null; }
  if (key !== totpKey) return;                      // the field changed meanwhile
  if (!r) { tip.classList.remove('is-ok'); tip.textContent = ''; return; }
  const parts = t('f_2fa_ok_code', { code: '\u0001', s: '\u0002' }).split(/(\u0001|\u0002)/);
  tip.replaceChildren(...parts.filter(Boolean).map(p =>
    p === '\u0001' ? mk('b', { class: 'totp', text: r.code.slice(0, 3) + ' ' + r.code.slice(3) })
      : p === '\u0002' ? mk('span', { class: 'totp-s', text: String(r.left) }) : p));
}
function check2fa() {
  return checkCodes();
}
/* ---- backup codes only ---- */
let faCodes = true;
const asciiDigits = (v) => String(v || '').replace(/\p{Nd}/gu, (ch) => {
  const cp = ch.codePointAt(0);
  if (cp < 128) return ch;
  let st = cp;
  while (st > 0 && /\p{Nd}/u.test(String.fromCodePoint(st - 1))) st--;
  return String((cp - st) % 10);
});
const cleanCode = (v) => asciiDigits(v).replace(/[\s\u2010-\u2015\u2212\u200b-\u200d\u2060\ufeff-]+/g, '');
const codeVals = () => [cleanCode($('#acCode1').value), cleanCode($('#acCode2').value)];
function checkCodes() {
  const tip = $('#tip2fa');
  totpKey = '';
  if (totpTimer) { clearInterval(totpTimer); totpTimer = 0; }
  const id = ['acCode1', 'acCode2'].find(x => marks.has(x)), m = id && marks.get(id);
  tip.classList.remove('is-warn', 'is-ok');
  tip.classList.toggle('is-bad', !!m);
  tip.textContent = m ? t(m.key, m.vars) : '';
  return true;
}
function setFaMode(_on, { focus = false } = {}) {
  faCodes = true;
  const lab = $('#faLabel'), field = $('#faField');
  if (field) field.classList.add('is-codes');
  if ($('#faCodes')) $('#faCodes').hidden = false;
  if (lab) {
    lab.htmlFor = 'acCode1';
    const [w, e] = lab.querySelectorAll(':scope > span, :scope > em');
    if (w) { w.setAttribute('data-i18n', 'f_codes'); w.textContent = t('f_codes'); }
    if (e) { e.setAttribute('data-i18n', 'f_codes_hint'); e.textContent = t('f_codes_hint'); }
  }
  checkCodes(); updateEstimate(); syncFlow();
  if (focus) {
    const ids = ['acCode1', 'acCode2'];
    const f = $('#' + (ids.find(x => !$('#' + x).value.trim()) || ids[0]));
    if (f) { f.focus({ preventScroll: true }); revealY(f); }
  }
}
function splitCodes(text) {
  const s = asciiDigits(text).trim();
  if (!s || /[^\d\s,;\/|.\-–—]/.test(s)) return null;
  const d = s.replace(/\D/g, '');
  if (d.length === 16) return [d.slice(0, 8), d.slice(8)];
  if (d.length === 8) return [d];
  return null;
}
function initCodes() {
  faCodes = true;
  const c1 = $('#acCode1'), c2 = $('#acCode2');
  [c1, c2].forEach((box, i) => box.addEventListener('paste', (e) => {
    const text = pasted(e);
    const got = splitCodes(text);
    if (!got) return;
    e.preventDefault();
    if (got.length === 2) {
      setVal(c1, got[0]); setVal(c2, got[1]);
      c2.focus({ preventScroll: true });
    } else {
      setVal(box, got[0]);
      if (i === 0 && !c2.value.trim()) c2.focus({ preventScroll: true });
    }
  }));
  c1.addEventListener('input', () => { if (marks.has('acCode2')) recheck(c2); });
}
function accountCount() {
  const second = codeVals().every(Boolean);
  return ($('#acEmail').value.trim() && $('#acPass').value && second) ? 1 : 0;
}
function fmtQ(q) { return Number.isInteger(q) ? String(q) : q.toFixed(1); }
function updateEstimate() {
  const n = accountCount();
  const est = $('#estimate');
  if (!n) { est.hidden = true; return; }
  const cost = n * perAccount();
  const over = state.card && cost > Number(state.card.remaining || 0);
  est.hidden = false;
  est.classList.toggle('is-over', !!over);
  est.textContent = t(over ? 'est_over' : 'est_cost', { n, q: fmtQ(cost), r: state.card ? state.card.remaining : '' });
}
function setBusy() {
  const active = [...liveCache.values()].some(isOpen);
  const checking = !!pend && (pendView === 'checking' || pendView === 'sending');
  $('#frame').classList.toggle('busy', state.submitting || active || checking);
}
function resetReveal() { $$('.reveal-btn[data-reveal]').forEach(b => { $('#' + b.dataset.reveal).type = 'password'; b.classList.remove('on'); b.setAttribute('aria-pressed', 'false'); }); }
/* credentials never linger: wipe them once the order is safely placed (only if the form still holds that account) */
function clearCreds(email) {
  const f = $('#acEmail');
  if (email && f.value.trim().toLowerCase() !== String(email).toLowerCase()) return;
  CRED_IDS.forEach(id => { const el = $('#' + id); if (el) el.value = ''; });
  clearMarks(CRED_IDS);
  check2fa(); resetReveal(); updateEstimate(); syncFlow();
}
const CRED_IDS = ['acEmail', 'acPass', 'acCode1', 'acCode2'];

/* the order body for the form's one account; its method and codes ride on the body too (contract KS2 section 3: the
   body as before "plus optional method / codes") */
function withAcct(base, acct) {
  const p = { ...base, accounts: [acct] };
  delete p.method; delete p.codes;
  if (acct.method) { p.method = acct.method; p.codes = acct.codes; }
  return p;
}
async function submitTasks() {
  if (state.submitting) return;
  if (outageStop()) return;
  const cdk = $('#cdk'), s = state.status;
  if (s.maintenance) { toast('err', t('status_down'), buildPausedBannerText(s) || t('maint_text')); loadStatus(true, true); return; }
  if (s.orders_paused) { toast('err', t('k_orders_paused'), buildPausedBannerText(s) || t('pause_text')); loadStatus(true, true); return; }
  if (s.accepting === false) { toast('err', t('k_service_closed')); return; }
  const email = $('#acEmail'), pass = $('#acPass');
  // Submit & activate stays silent on validation errors (while Check button plays the original buzz sound)
  suppressFeelSound = true;
  try {
    // only the first wrong field is marked; nothing is sent (backup codes: 8 digits each, two different ones)
    if (firstBad([cdk, email, pass, $('#acCode1'), $('#acCode2')])) return;
  } finally {
    suppressFeelSound = false;
  }
  const acct = { email: email.value.trim(), password: pass.value, method: 'backup', codes: codeVals() };
  if (pend && pend.email.toLowerCase() === acct.email.toLowerCase()) {   // never a second send while we look for the first
    if (pendView === 'missing' && !pend.busy) {
      // not found twice: Submit is the same as "Send again" (it counts as one), with the account as the form has it now
      if (pend.key === normKey(cdk.value)) { pend.payload = withAcct(pend.payload, acct); sendAgain(); return; }
      clearTimeout(pend.timer); pend = null; renderPend('');   // another key: a new order, sent the normal way below
    } else {
      toast('info', t('c_wait_check'));
      replay($('#submitNote'), 'is-nudge', 600);
      return;
    }
  }

  const btn = $('#submitBtn');
  state.submitting = true; setBusy();
  suppressFeelSound = true;
  try {
    await withBusy(btn, t('k_submitting'), async () => {
      if (!state.card || normKey(cdk.value) !== state.key) { if (!(await verifyCard({ quiet: true }))) return; }
      if (state.card.frozen) { syncFreezeLock(); toast('err', t('k_frozen'), t('k_frozen_sub')); return; }
      if (!state.card.active) { toast('err', t('k_disabled')); return; }
      if (state.card.remU <= 0) {
        // 4 Dec (owner: "it said used up, later the same key worked"): the page's copy of the balance can be behind -
        // a failed order's credit comes back minutes later. Never "used up" from memory: look again first; with a
        // refund still due the server decides (it asks the service and answers "still updating", never "used up")
        await refreshBalance();
        if (!state.card || state.key !== normKey(cdk.value)) return;
        if (state.card.remU <= 0 && !refundDue()) { noCreditModal(); return; }
      }
      const payload = withAcct({}, acct);
      if (state.retryOf) payload.retry_of = state.retryOf;
      await sendOrder(state.key, payload, snapshotBase());
    });
  } finally {
    suppressFeelSound = false;
    state.submitting = false; setBusy();
    updateEstimate();
  }
}

/* a reply that never arrived may still have placed the order: these errors mean "we can't tell" */
const lostReply = (e) => e instanceof ApiError && (e.status === 0 || e.code === 'timeout' || (e.status >= 500 && e.status !== 503));
/* this account is the one whose lost reply we are looking for (the server holds it for ~2 min after that send) */
const pendFor = (key, email) => !!pend && pend.key === key && pend.email.toLowerCase() === String(email || '').toLowerCase();
/* one send of the single form. Returns 'ok' | 'fail' | 'busy' | 'uncertain' | 'held' (refused in_progress, no order
   named, while we are still looking for this account's lost reply: nothing was sent) */
async function sendOrder(key, payload, base, busyTry = 0) {
  const email = payload.accounts[0].email;
  let r;
  try { r = await api.submit(key, payload); }
  catch (e) {
    if (e.code === 'key_frozen') { syncFreezeLock(); refreshBalance(); toast('err', t('k_frozen'), t('k_frozen_sub')); return 'fail'; }
    if (e.code === 'no_credit') { noCreditModal(); return 'fail'; }
    if (e.code === 'key_settling') { keySettling(); return 'fail'; }
    if (e.code === 'in_progress' || e.code === 'dup_account') {
      const id = e.data && e.data.order;
      // looking for a lost reply's order, a resend that names this account's order IS that order (audit X2 LOW-7)
      if (id && pendFor(key, email) && ID_RE.test(String(id))) { pendFoundId(key, email, String(id)); return 'found'; }
      if (e.code === 'dup_account') { dupAccount(key, email, id); return 'fail'; }
      if (!id && pendFor(key, email)) return 'held';
      inProgress(key, email, id); return 'busy';
    }
    if (e.code === 'key_merged') { if (key === state.key) unbindKey(); markBad($('#cdk'), 'k_key_merged'); return 'fail'; }   // merged meanwhile
    // 503 busy: the server's account guard was busy and NOTHING was sent - one more try after the wait it names
    if (e.code === 'busy' && e.status === 503) {
      if (!busyTry) {                                   // one quiet retry (the button keeps its spinner): a toast only if it fails too
        await new Promise(res => setTimeout(res, Math.min(5, Math.max(1, Number(e.data && e.data.retry) || 2)) * 1000));
        if (health.bad) { toast('err', t('c_not_sent_t'), t('e_unavailable')); return 'fail'; }   // the outage began meanwhile
        return sendOrder(key, payload, base, 1);
      }
      toast('err', t('c_not_sent_t'), t('c_not_sent')); return 'fail';
    }
    if (e.code === 'orders_paused' || e.code === 'maintenance') {
      const ed = e.data || {};
      const isMaint = e.code === 'maintenance';
      state.status = {
        ...state.status,
        maintenance: isMaint,
        orders_paused: !isMaint,
        accepting: false,
        pause_reason: !isMaint ? (ed.reason || state.status.pause_reason) : null,
        maintenance_reason: isMaint ? (ed.reason || state.status.maintenance_reason) : null,
        pause_resume_at: ed.resume_at != null ? Number(ed.resume_at) : state.status.pause_resume_at,
        pause_remaining_seconds: ed.remaining_seconds != null ? Number(ed.remaining_seconds) : state.status.pause_remaining_seconds,
      };
      statusFetchedAtMs = Date.now();
      wasServiceBlocked = true;
      applyStatus();
      loadStatus(true, true);
      toast('err', t(isMaint ? 'status_down' : 'k_orders_paused'), buildPausedBannerText(state.status));
      return 'fail';
    }
    if (e.code === 'unavailable' && e.status === 503) { toast('err', t('c_not_sent_t'), t('c_not_sent')); return 'fail'; }
    if (e.status === 0 && navigator.onLine === false) { toast('err', t('c_not_sent_t'), t('e_network')); return 'fail'; }   // offline: it never left
    if (lostReply(e)) { beginUncertain(key, payload, Date.now() / 1000, base); return 'uncertain'; }
    if (e.code === 'bad_key') { markBad($('#cdk'), 'k_bad_key'); return 'fail'; }
    if (e.code === 'backup_bad' && faCodes) { markBad($('#acCode1'), 'k_bad_backup'); return 'fail'; }   // the server's own codes rule
    toast('err', t('k_submit_fail'), errText(e)); return 'fail';
  }
  if (r && r.uncertain) { beginUncertain(key, payload, Number(r.since) || Date.now() / 1000, base); return 'uncertain'; }
  const created = r.created || [], rejected = r.rejected || [];
  if (!created.length) {
    const first = rejected[0];
    const code = first && first.msg && first.msg.code;
    if (code === 'no_credit') { noCreditModal(); return 'fail'; }
    if (code === 'key_settling') { keySettling(); return 'fail'; }
    // sent, but the provider's answer does not mention this account: it may exist - look for it, never a blind resend
    if (code === 'uncertain') { beginUncertain(key, payload, Date.now() / 1000, base); return 'uncertain'; }
    if (code === 'in_progress' || code === 'dup_account') {
      const id = first.order || (first.msg.vars && first.msg.vars.order);
      if (id && pendFor(key, email) && ID_RE.test(String(id))) { pendFoundId(key, email, String(id)); return 'found'; }
      if (code === 'dup_account') { dupAccount(key, email, id); return 'fail'; }
      if (!id && pendFor(key, email)) return 'held';
      inProgress(key, email, id); return 'busy';
    }
    if ((code === 'twofa_code' || code === 'twofa_bad' || code === 'backup_bad') && email === $('#acEmail').value.trim()) {
      markBad($('#acCode1'), 'k_bad_backup'); return 'fail';
    }
    toast('err', t('k_nothing'), msgText(first && first.msg, t('k_check_format')));
    return 'fail';
  }
  if (key === state.key) created.forEach(x => upsertLive({ id: x.id, email: x.email, state: 'queued', queue: 0, steps: [], _fresh: true }, true));
  trackAdd(created.map(x => ({ id: x.id, hint: hintOf(key), email: x.email })));
  syncLive();
  buzz(25);                                              // no toast: its card appears in Live tasks (brought into view below)
  if (rejected.length) {
    const why = rejected.map(f => `${f.line ? '#' + f.line + ' ' : ''}${f.email || ''} ${msgText(f.msg, '')}`.trim());
    toast('info', t('k_skipped', { n: rejected.length }), why.slice(0, 3).join(' · '));
  }
  clearCreds(email);
  state.retryOf = '';
  refreshBalance();
  live.forceList = true; pollLiveSoon(500);
  const panel = $('#trackResults'), rect = panel.getBoundingClientRect();
  if (rect.top > innerHeight - 80 || rect.bottom < 0) revealY(panel, 'start');
  return 'ok';
}
/* the server refused a second order for an account that already has one running: show that one */
function inProgress(key, email, id) {
  const known = !!id && ID_RE.test(String(id));       // the server names the order only to the key it belongs to
  toast('info', t('c_in_progress_t'), t(known ? 'c_in_progress' : 'c_in_progress_noid'));
  if (key === state.key) { live.forceList = true; pollLiveSoon(400); }
  if (!known) return;
  id = String(id);
  if (!liveCache.has(id)) trackAdd([{ id, hint: key === state.key ? hintOf(key) : '', email }]);
  pollTrackSoon(300);
  setTimeout(() => focusOrder(id), 60);
}
/* KS2 (audit X1): this Google account already has a FINISHED order on this key - the service would only hand that
   order back (no new activation, no use). Say so in our words and show that order's card (followed like any order of
   this tab; it lands in Live tasks or Other orders). order: the order object or its id (only ours: ID_RE). */
function dupAccount(key, email, order) {
  toast('err', t('c_dup_account_t'), t('c_dup_account'));
  const obj = order && typeof order === 'object' && ID_RE.test(String(order.id || '')) ? order : null;
  const id = obj ? String(obj.id) : (ID_RE.test(String(order || '')) ? String(order) : '');
  if (!id) return;
  trackAdd([{ id, hint: hintOf(key), email: (obj && obj.email) || email }], obj || undefined);
  if (key === state.key) { live.forceList = true; pollLiveSoon(400); }
  pollTrackSoon(300);
  setTimeout(() => focusOrder(id), 80);
}
/* scroll to an order card and light it up once */
function focusOrder(id) {
  const sel = `[data-id="${CSS.escape(id)}"]`;
  let card = $('#taskList ' + sel) || $('#trackList ' + sel);
  if (!card && trk.items.has(id)) {                      // beyond "Show more": open the list far enough
    const list = othersList();
    const i = list.findIndex(e => e.id === id);
    if (i >= trk.shown) { trk.shown = i + 1; renderOthers(); card = $('#trackList ' + sel); }
  }
  if (!card) return false;
  revealY(card);
  replay(card, 'is-flash', 2600);
  return true;
}

/* ---- a lost reply: look for the order before anything is sent again ----
   The account stays in memory only (this object + the form) and is never stored. Checks at ~8 s and ~25 s
   after the reply. Found -> clear the form and show the card. Two misses -> "Send again" (at most twice).
   An account held for "Send again" is dropped from memory after 10 minutes. The server itself holds an account
   for ~2 minutes after a lost reply: "Send again" inside that window is refused in_progress (nothing sent), and we
   look once more when the hold has ended before offering it again. */
const PEND_AT = [8000, 25000], PEND_TTL = 10 * 60 * 1000, PEND_HOLD = 125000;
let pend = null, pendView = '';
function snapshotBase() {           // the key's orders we already know, so an old order is never mistaken for the new one
  const ids = new Set(liveCache.keys());
  let max = '';
  if (live.lastList) liveCache.forEach(x => { if (x.created && x.created > max) max = x.created; });
  return { ids, max };
}
function beginUncertain(key, payload, since, base) {
  const email = payload.accounts[0].email;
  const again = pend && pend.key === key && pend.email.toLowerCase() === email.toLowerCase();
  if (pend) clearTimeout(pend.timer);
  pend = { key, email, payload, since, sends: again ? pend.sends + 1 : 1, misses: 0, seen0: null, errs: 0,
           ids: again ? pend.ids : base.ids, max: again ? pend.max : base.max, timer: 0, busy: false, t0: Date.now() };
  renderPend('checking');                                // (the note under the button says it: no toast as well)
  if (key === state.key) { live.forceList = true; pollLiveSoon(PEND_AT[0]); }
  pendLater(PEND_AT[0]);
  setBusy();
}
function pendLater(ms) { if (!pend) return; clearTimeout(pend.timer); pend.timer = setTimeout(pendCheck, ms); }
async function pendCheck() {
  const p = pend; if (!p) return;
  let r;
  try { r = await api.list(p.key, p.email, 1, 20, true); }
  catch (e) {                                           // can't tell: look again (more slowly each time), never a miss
    if (pend === p) { p.errs++; pendLater(Math.min(60000, (e.code === 'rate_limited' || e.code === 'busy' ? 12000 : 9000) * 1.5 ** (p.errs - 1))); }
    return;
  }
  if (pend !== p) return;
  p.errs = 0;
  const mine = (r.items || []).filter(x => String(x.email || '').toLowerCase() === p.email.toLowerCase());
  const hit = mine.find(x => !p.ids.has(x.id) &&
    (!TERMINAL.has(x.state) || (p.max && x.created && x.created >= p.max) || (p.seen0 && !p.seen0.has(x.id))));
  if (hit) { pendFound(hit); return; }
  p.misses++;
  if (!p.seen0) p.seen0 = new Set(mine.map(x => x.id));
  if (p.misses < 2) { pendLater(PEND_AT[1] - PEND_AT[0]); return; }
  renderPend(p.sends < 3 ? 'missing' : 'gave_up');
  if (p.sends >= 3) pend = null;
  else p.timer = setTimeout(() => { if (pend === p && !p.busy) { pend = null; renderPend('gave_up'); setBusy(); } }, PEND_TTL);
  setBusy();
}
function pendFound(x) {
  const p = pend; if (!p) return;
  clearTimeout(p.timer); pend = null;
  renderPend('');
  clearCreds(p.email);
  const real = x.state !== '_load';
  if (p.key === state.key && real) { upsertLive(x, true); syncLive(); }
  trackAdd([{ id: x.id, hint: hintOf(p.key), email: x.email || p.email }], real ? x : undefined);
  if (p.key === state.key) { live.forceList = true; pollLiveSoon(400); }
  state.retryOf = '';
  buzz(25);                                              // no toast: its card appears (brought into view and lit below)
  refreshBalance();
  setBusy();
  setTimeout(() => focusOrder(x.id), 60);
}
/* the order of a lost reply named by the server itself (a resend's in_progress / dup_account): found */
function pendFoundId(key, email, id) {
  const known = liveCache.get(id) || (trk.items.get(id) && trk.items.get(id).o);
  pendFound(known || { id, email, state: '_load', queue: 0, steps: [] });
}
async function sendAgain() {
  const p = pend; if (!p || p.busy) return;
  if (outageStop()) return;
  p.busy = true; renderPend('sending');
  const res = await sendOrder(p.key, p.payload, { ids: p.ids, max: p.max });
  if (res === 'found') { setBusy(); return; }            // (pendFound settled it)
  if (pend === p) {                                      // not uncertain again: this attempt is settled
    p.busy = false;
    if (res === 'fail') renderPend('missing');
    else if (res === 'held') pendHeld(p);
    else { clearTimeout(p.timer); pend = null; renderPend(''); }
  }
  setBusy();
}
/* "Send again" was refused because the server still holds the account after the lost reply (nothing was sent, it
   does not count): keep looking, and look once more right after the hold ends - one more miss offers it again */
function pendHeld(p) {
  clearTimeout(p.timer);
  p.misses = 1;
  renderPend('checking');                                // (the note under the button says it: no toast as well)
  if (p.key === state.key) { live.forceList = true; pollLiveSoon(1500); }
  pendLater(Math.max(10000, p.t0 + PEND_HOLD - Date.now()));
}
function renderPend(kind) {
  pendView = kind || '';
  const box = $('#submitNote'), info = $('#submitInfo');
  if (!box) return;
  if (!kind) { box.hidden = true; box.replaceChildren(); info.classList.remove('has-note'); return; }
  box.hidden = false; info.classList.add('has-note');
  box.className = 'submit-note' + (kind === 'missing' || kind === 'gave_up' ? ' is-warn' : '');
  if (kind === 'checking' || kind === 'sending') {
    box.replaceChildren(mk('span', { class: 'spin' }), mk('span', { class: 'submit-note__t', text: t(kind === 'sending' ? 'c_sending_again' : 'c_uncertain') }));
  } else if (kind === 'missing') {
    const again = mk('button', { type: 'button', class: 'linkish', id: 'sendAgain', on: { click: sendAgain }, text: t('c_send_again') });
    outBlock(again);
    box.replaceChildren(svg(I.warn), mk('span', { class: 'submit-note__t', text: t('c_missing_q') }), again);
  } else {
    box.replaceChildren(svg(I.warn), mk('span', { class: 'submit-note__t', text: t('c_gave_up') }),
      mk('button', { type: 'button', class: 'linkish', on: { click: () => renderPend('') }, text: t('m_close') }));
  }
}

async function noCreditModal() {
  const r = await openModal({
    title: t('k_no_credit'),
    body: modalText(t('k_no_credit_sub')),
    actions: [{ label: t('m_close'), kind: 'ghost', value: false }, { label: t('m_new_key'), kind: 'primary', value: true }],
  });
  if (r.value) { const c = $('#cdk'); c.value = ''; clearMark(c); unbindKey(); c.focus(); }
}

/* 4 Dec: an order of this key ended failed (or cancelled) and its credit has not come back yet - the service books that
   refund minutes after the failure, so "no credit" may only be for now */
function refundDue() {
  return [...liveCache.values()].some(x => (x.state === 'failed' || x.state === 'cancelled') && !Number(x.refunded));
}
/* the server's answer "the key is still updating": nothing was sent or charged. The balance is looked at again until
   the credit is back (pollLive), then the button works as usual */
function keySettling() {
  live.failAt = Date.now();
  toast('info', t('c_not_sent_t'), t('k_settling'));
  refreshBalance();
}
async function refreshBalance() {
  const key = state.key;
  if (!key) return;
  try {
    const r = await api.key(key, true);
    const c = normCard(r);
    if (c.known) {
      const before = state.card && state.card.remU;
      const wasFrozen = !!(state.card && state.card.frozen);
      state.card = c;
      renderBalance(false);
      syncFreezeLock();
      renderLinkTimer();
      updateEstimate();
      if (before !== c.remU || wasFrozen !== c.frozen) rerenderTasks();
    }
    else if (key === state.key) keyGone(r.msg && r.msg.code === 'key_merged' ? 'key_merged' : 'key_missing');
  } catch (e) {
    if (e instanceof ApiError && (e.code === 'key_merged' || e.code === 'key_missing') && key === state.key) keyGone(e.code);
  }
}
/* KS2 (audit X2 MED-2): the checked key stopped working while the page showed it - merged into a new key here, or no
   longer known: it is let go (its balance and live orders leave; polling stops) and the key box says why. Said on
   the box and once in a toast - never a focus jump or a shake from a background look. */
function keyGone(code) {
  if (!state.key) return;
  unbindKey();
  const k = code === 'key_merged' ? 'k_key_merged' : 'k_invalid';
  showMark($('#cdk'), k);
  toast('err', t(k), code === 'key_merged' ? '' : t('k_invalid_sub'));
}

/* "Try again" on a failed card: back to the form with the email filled in; password + 2FA must be typed again */
function retryOrder(b) {
  if (outageStop()) return;
  const other = b.dataset.other === '1';
  showTab('redeem');                                     // (clears every mark: a fresh start for this account)
  const email = $('#acEmail'), pass = $('#acPass');
  email.value = other ? '' : (b.dataset.email || '');
  ['acPass', 'acCode1', 'acCode2'].forEach(id => { const el = $('#' + id); if (el) el.value = ''; });
  resetReveal(); check2fa(); updateEstimate(); syncFlow();
  state.retryOf = ID_RE.test(b.dataset.retry || '') ? b.dataset.retry : '';
  const target = (other || !email.value) ? email : pass;
  revealY(target);
  target.focus({ preventScroll: true });
  glow(target);
  toast('info', t(other ? 'k_retry_other_tip' : 'k_retry_tip_codes'));
}

/* ======================================================================= */
/*  LIVE ORDERS — the checked key's latest orders                           */
/* ======================================================================= */
const liveCache = new Map();     // id -> last order object
const live = { timer: null, fails: 0, n: 0, total: 0, lastList: 0, forceList: true, failAt: 0, refund: false };
function initLive() {
  $('#viewAll').addEventListener('click', () => { showTab('history'); setVal($('#histCdk'), state.key); hist.page = 1; loadHistory(); toTop(); });
  $('#newRedeem').addEventListener('click', resetForm);
  bindCardActions($('#taskList'), () => { live.forceList = true; pollLiveSoon(300); }, () => state.key);
  document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(live.timer); else if (state.key) pollLiveSoon(0); });
}
function startLive() { live.fails = 0; live.forceList = true; pollLiveSoon(0); }
function stopLive() { clearTimeout(live.timer); live.timer = null; }
function pollLiveSoon(ms) { clearTimeout(live.timer); if (!state.key || document.hidden) return; live.timer = setTimeout(pollLive, ms); }
/* Owner 4 Dec: an open order's card follows the activation service within ~2 s, without a reload. Every LIVE_EVERY ms
   (from the start of the last poll) while an order is open, 20 s when none is:
   - one order open -> that order, read live
   - several open -> ONE call for all of them (never one per order: the service limits calls per key)
   - nothing open, or every 30 s -> one list call (sized to cover them) */
const LIVE_EVERY = 2000;
async function pollLive() {
  const key = state.key; if (!key) return;
  const began = Date.now();
  let ended = false;
  const running = [...liveCache.values()].filter(isOpen);
  const needList = live.forceList || !running.length || Date.now() - live.lastList > 30000;
  try {
    if (needList) {
      const size = Math.min(50, Math.max(LIVE_SIZE, running.length));
      const r = await api.list(key, '', 1, size, !live.forceList);
      if (key !== state.key) return;                    // key changed meanwhile
      live.lastList = Date.now(); live.forceList = false; live.total = r.total || 0;
      const list = r.items || [];
      const ids = new Set(list.map(x => x.id));
      const box = $('#taskList');
      $$('.task', box).forEach(el => { if (!ids.has(el.dataset.id) && !el.classList.contains('fresh')) { el.remove(); liveCache.delete(el.dataset.id); } });
      list.slice().reverse().forEach(x => { if (upsertLive(x, true)) ended = true; });
      $$('.task.fresh', box).forEach(el => { if (ids.has(el.dataset.id)) el.classList.remove('fresh'); });
      // DOM order = newest first; touch the DOM only when wrong (moving a node replays its entrance)
      const want = [...$$('.task.fresh', box).map(el => el.dataset.id), ...list.map(x => x.id)];
      if (want.join('|') !== $$('.task', box).map(el => el.dataset.id).join('|')) {
        want.forEach(id => { const el = box.querySelector(`[data-id="${CSS.escape(id)}"]`); if (el) { el.style.animation = 'none'; box.appendChild(el); } });
      }
    } else if (running.length === 1) {
      const x = await api.order(running[0].id, true).catch(e => { if (e.code === 'rate_limited' || e.code === 'busy') throw e; return null; });
      if (key !== state.key) return;
      if (x && upsertLive(x)) ended = true;
    } else {
      const r = await api.orders(running.slice(0, 200).map(x => x.id), true);
      if (key !== state.key) return;
      (Array.isArray(r.orders) ? r.orders : []).forEach(x => { if (x && typeof x.id === 'string' && liveCache.has(x.id) && upsertLive(x)) ended = true; });
    }
    live.fails = 0;
  } catch (e) {
    if (e instanceof ApiError && (e.code === 'key_merged' || e.code === 'key_missing') && key === state.key) { keyGone(e.code); return; }
    live.fails++;
  }
  syncLive();
  // (about every 32 s / 160 s, as before). 4 Dec: and while a failed order's credit is due back (the service books it
  // minutes late) every 20 s / 10 s for up to 10 minutes, and at once when an order's card shows its refund
  const refundWait = !!state.card && state.card.remU <= 0 && Date.now() - (live.failAt || 0) < 600000;
  if (ended || live.refund || (++live.n % (running.length ? 16 : 8) === 0) || (refundWait && (!running.length || live.n % 5 === 0))) {
    live.refund = false;
    refreshBalance();
  }
  if (ended) live.forceList = true;                     // pick up anything else that changed with it
  const active = [...liveCache.values()].some(isOpen);
  pollLiveSoon(live.fails ? Math.min(60000, 4000 * 2 ** live.fails)
    : Math.max(300, (active ? LIVE_EVERY : 20000) - (Date.now() - began)));
}
const mainCtx = () => ({ hint: hintOf(state.key), retry: true, key: state.key });   // key: Cancel works (CX)
/* insert/update one order card; returns true when it just reached a final state */
function upsertLive(task, top = false) {
  const prev = liveCache.get(task.id);
  liveCache.set(task.id, task);
  const te = trk.items.get(task.id);
  if (te && !task._fresh) { te.o = task; if (te.st !== task.state) { te.st = task.state; trackSave(); } }
  const box = $('#taskList');
  const el = box.querySelector(`[data-id="${CSS.escape(task.id)}"]`);
  const ctx = mainCtx();
  if (!el) {
    const node = taskCard(task, ctx);
    if (task._fresh) node.classList.add('fresh');
    if (top) box.prepend(node); else box.append(node);
    hydrate(node);
  } else refreshCard(el, task, ctx);
  const endedNow = prev && !TERMINAL.has(prev.state) && TERMINAL.has(task.state);
  if (endedNow && (task.state === 'failed' || task.state === 'cancelled')) live.failAt = Date.now();   // a refund is due
  if (prev && !Number(prev.refunded) && Number(task.refunded)) live.refund = true;                 // ...and it came
  if (endedNow && isDone(task)) {
    cheer();
    const node = box.querySelector(`[data-id="${CSS.escape(task.id)}"]`);
    if (node) { node.classList.add('just-done'); setTimeout(() => node.classList.remove('just-done'), 2600); }
  }
  return !!endedNow;
}
/* A poll rebuilds a card whenever its order changes. Never while a pointer is pressed on it: pointerdown and
   pointerup would land on different nodes and the browser would drop the click (Try again, Copy details).
   That swap waits for the release. A focused button keeps the focus across a swap (keyboard users stay put).
   Returns the card that is in the page afterwards. */
let pressedCard = null;
const CARD_FOCUS = ['[data-retry]', '[data-details]', '.btn--gem', 'summary', '.next-step a'];
function releaseCard() {
  const c = pressedCard; pressedCard = null;
  if (c && c._next) setTimeout(() => { const n = c._next; c._next = null; if (n && c.isConnected) replaceCard(c, n); }, 0);   // after the click
}
function initCardGuard() {
  addEventListener('pointerdown', e => { releaseCard(); pressedCard = e.target instanceof Element ? e.target.closest('.task') : null; }, true);
  addEventListener('pointerup', releaseCard, true);
  addEventListener('pointercancel', releaseCard, true);
  addEventListener('blur', releaseCard);
}
function replaceCard(el, fresh) {
  if (el === pressedCard) { el._next = fresh; return el; }
  el._next = null;
  fresh.style.animation = 'none';                      // no entrance replay on every poll
  const det = el.querySelector('details.steps'), nd = fresh.querySelector('details.steps');
  if (det && nd && det.open) nd.open = true;            // keep the steps list open if the user opened it
  ['fresh', 'just-done', 'is-flash'].forEach(c => { if (el.classList.contains(c)) fresh.classList.add(c); });
  // the same state again (a language switch, a balance change): the success box and its seal do not play their
  // entrance again - only a real change (e.g. just activated) does
  const stateOf = (c) => String(c.dataset.core || '').split('|')[0];
  if (stateOf(el) && stateOf(el) === stateOf(fresh)) fresh.classList.add('is-settled');
  // the progress bar animates from its old value, not from zero
  const oldBar = el.querySelector('.prog__bar i'), newBar = fresh.querySelector('.prog__bar i');
  if (oldBar && newBar) newBar.style.transform = oldBar.style.transform;
  const a = document.activeElement, keep = a && a !== el && el.contains(a) ? CARD_FOCUS.find(k => a.matches(k)) : null;
  el.replaceWith(fresh);
  if (keep) { const f = fresh.querySelector(keep); if (f) f.focus({ preventScroll: true }); }
  if (newBar) requestAnimationFrame(() => hydrate(fresh)); else hydrate(fresh);
  return fresh;
}
function rerenderTasks() {
  const ctx = mainCtx();
  liveCache.forEach(task => {
    const el = $(`#taskList [data-id="${CSS.escape(task.id)}"]`);
    if (el) replaceCard(el, taskCard(task, ctx));
  });
  renderOthers(true);
  if (hist.items.size) {
    const hc = histCtx();
    $$('#histList .task').forEach(el => { const x = hist.items.get(el.dataset.id); if (x) replaceCard(el, taskCard(x, hc)); });
  }
}
/* the 3-step strip: 1 check key -> 2 enter account -> 3 track activation */
function syncFlow() {
  const hasTasks = !!$('#taskList .task');
  const step = !state.key ? 1 : (hasTasks && !accountCount() ? 3 : 2);
  const allDone = ![...liveCache.values()].some(isOpen);
  $$('#flow .flow__s').forEach(li => {
    const n = Number(li.dataset.s);
    li.classList.toggle('is-done', n < step || (n === 3 && hasTasks && step === 3 && allDone));
    li.classList.toggle('is-now', n === step);
  });
}
function syncLive() {
  const has = !!$('#taskList .task');
  $('#liveEmpty').hidden = has;
  $('#liveActions').hidden = !has;
  renderOthers();
  const active = [...liveCache.values()].some(isOpen) || othersList().some(e => isOpen({ state: entryState(e) }) && e.st !== 'gone');
  $('#trackResults').classList.toggle('running', active);
  // this page's own open orders: in queue vs being processed (each count with its symbol; a count of 0 rests)
  const states = [...[...liveCache.values()].map(x => x.state), ...othersList().filter(e => e.st !== 'gone').map(entryState)];
  const q = states.filter(s => s === 'queued').length, p = states.filter(s => RUNNING.has(s)).length;
  $('#liveCounts').hidden = !(q + p);
  $('#lcQueue').textContent = q;
  $('#lcProc').textContent = p;
  symRest($('#liveCounts .sym--hg'), !q);
  symRest($('#liveCounts .sym--lc'), !p);
  const cnt = $('#liveCount');
  cnt.hidden = !state.key || !live.total;
  cnt.textContent = live.total;
  const emptyKey = state.key ? 'live_empty_key' : 'live_empty';
  const emptyEl = $('#liveEmptyText');
  emptyEl.setAttribute('data-i18n', emptyKey);           // so a language switch re-translates the RIGHT sentence
  emptyEl.textContent = t(emptyKey);
  $('#viewAll').hidden = !(state.key && live.total > LIVE_SIZE);
  if (!trk.timer && !trk.busy) pollTrackSoon(TRACK_EVERY);   // an open order that just left the key's own list keeps refreshing
  setBusy();
  syncFlow();
}
function resetForm() {
  ['cdk', ...CRED_IDS].forEach(id => { $('#' + id).value = ''; });
  clearMarks();
  check2fa(); resetReveal();
  state.retryOf = '';
  unbindKey();
  showTab('redeem');
  $('#cdk').focus({ preventScroll: true });
  revealY($('#app'), 'start');
}
let lastCheer = 0;
function cheer() {                                       // one burst at a time, even when a batch finishes together
  if (Date.now() - lastCheer < 8000) return;
  lastCheer = Date.now();
  celebrate(); buzz([20, 60, 40]);
}

/* ======================================================================= */
/*  OTHER ORDERS — orders handed over by Bulk, and orders sent from this    */
/*  tab on other keys. Kept per tab as [{id, hint, email, st}] (never a key */
/*  or a password); refreshed in one call while any is still open.          */
/* ======================================================================= */
const TRACK_MAX = 200, TRACK_EVERY = 2000;           // owner 4 Dec: open orders follow the service every 2 s
const trk = { items: new Map(), timer: 0, busy: false, fails: 0, shown: 6, rot: 0, legacy: false };
function initTrack() {
  let arr = [];
  try { arr = JSON.parse(ss.get(TRACK_SS) || '[]'); } catch { arr = []; }
  if (Array.isArray(arr)) for (const e of arr.slice(0, TRACK_MAX)) {
    if (!e || !ID_RE.test(String(e.id || ''))) continue;
    trk.items.set(String(e.id), { id: String(e.id), hint: cleanHint(e.hint), email: String(e.email || '').slice(0, 254),
      st: (STATUS[e.st] || e.st === 'gone') && e.st !== '_load' ? e.st : '', o: null, miss: 0 });
  }
  // an order of another key: cancelled only with a key this page holds for its hint (cancelKey)
  bindCardActions($('#trackList'), () => pollTrackSoon(400), (b) => {
    const e = trk.items.get(b.dataset.cancel);
    return e ? cancelKey(e.hint) : '';
  });
  $('#clearDone').addEventListener('click', () => {
    for (const [id, e] of trk.items) { const s = entryState(e); if (TERMINAL.has(s) || s === 'gone') trk.items.delete(id); }
    trk.shown = 6; trackSave(); syncLive();
  });
  $('#othersMore').addEventListener('click', () => { trk.shown += 10; renderOthers(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { clearTimeout(trk.timer); trk.timer = 0; } else pollTrackSoon(600); });
  renderOthers();
  pollTrackSoon(1500);
}
const entryState = (e) => (e.o ? e.o.state : (e.st || '_load'));
function trackSave() {
  ss.set(TRACK_SS, trk.items.size
    ? JSON.stringify([...trk.items.values()].map(e => ({ id: e.id, hint: e.hint, email: e.email, st: e.o ? e.o.state : (e.st || '') })))
    : null);
}
/* list: [{id, hint, email}] (newest first); obj: an order object already known for one of them */
function trackAdd(list, obj) {
  const fresh = [];
  for (const o of list || []) {
    const id = String((o && o.id) || '');
    if (!ID_RE.test(id)) continue;
    const old = trk.items.get(id);
    if (old) {
      if (!old.hint && o.hint) old.hint = cleanHint(o.hint);
      if (!old.email && o.email) old.email = String(o.email).slice(0, 254);
      if (obj && obj.id === id) old.o = obj;
      continue;
    }
    if (fresh.some(f => f[0] === id)) continue;
    fresh.push([id, { id, hint: cleanHint(o.hint), email: String(o.email || '').slice(0, 254), st: '', o: obj && obj.id === id ? obj : null, miss: 0 }]);
  }
  if (fresh.length) {
    trk.items = new Map([...fresh, ...trk.items]);
    if (trk.items.size > TRACK_MAX) {                    // forget finished ones first, then the oldest
      const all = [...trk.items.values()];
      const drop = new Set();
      for (let i = all.length - 1; i >= 0 && all.length - drop.size > TRACK_MAX; i--) if (TERMINAL.has(entryState(all[i]))) drop.add(all[i].id);
      for (let i = all.length - 1; i >= 0 && all.length - drop.size > TRACK_MAX; i--) drop.add(all[i].id);
      drop.forEach(id => trk.items.delete(id));
    }
  }
  trackSave();
  syncLive();
  pollTrackSoon(1200);
}
/* the "Other orders" group: tracked orders that are not already shown above */
const othersList = () => [...trk.items.values()].filter(e => !liveCache.has(e.id));
const othersCtx = (e) => ({ hint: e.hint, retry: !!(state.key && hintIs(e.hint, state.key)), key: cancelKey(e.hint) });
function cardObj(e) {
  if (e.o) return { ...e.o, email: e.o.email || e.email, _hint: e.hint };
  const st = e.st && e.st !== '_load' ? e.st : '_load';
  return { id: e.id, email: e.email, state: st, queue: 0, steps: [], _hint: e.hint };
}
function renderOthers(force = false) {
  const wrap = $('#others'), box = $('#trackList');
  if (!wrap) return;
  const list = othersList();
  wrap.hidden = !list.length;
  $('#othersCount').textContent = list.length;
  const shown = list.slice(0, Math.max(6, trk.shown));
  const want = new Set(shown.map(e => e.id));
  [...box.children].forEach(el => { if (!want.has(el.dataset.id)) el.remove(); });
  shown.forEach((e, i) => {
    const x = cardObj(e), ctx = othersCtx(e);
    let el = box.querySelector(`[data-id="${CSS.escape(e.id)}"]`);
    if (!el) { el = taskCard(x, ctx); hydrate(el); }
    else el = force ? replaceCard(el, taskCard(x, ctx)) : refreshCard(el, x, ctx);
    if (box.children[i] !== el) { if (el.parentNode) el.style.animation = 'none'; box.insertBefore(el, box.children[i] || null); }
  });
  const more = list.length - shown.length;
  const mb = $('#othersMore');
  mb.hidden = more <= 0;
  if (more > 0) mb.textContent = t('live_more', { n: Math.min(10, more) });
  $('#clearDone').hidden = !list.some(e => TERMINAL.has(entryState(e)) || e.st === 'gone');
}
const UNKNOWN_EVERY = 60000, UNKNOWN_FOR = 10 * 60000;
const trackDue = () => [...trk.items.values()].filter(e => {
  if (liveCache.has(e.id) || e.st === 'gone' || (e.o && TERMINAL.has(e.o.state))) return false;
  if (!e.o || e.o.state !== 'unknown') return true;
  const n = Date.now();
  return n - (e.unkSince || n) < UNKNOWN_FOR && n - (e.unkAsked || 0) >= UNKNOWN_EVERY;
});
function pollTrackSoon(ms) {
  clearTimeout(trk.timer); trk.timer = 0;
  if (document.hidden || !trackDue().length) return;
  trk.timer = setTimeout(pollTrack, ms);
}
async function pollTrack() {
  trk.timer = 0;
  if (trk.busy) return;
  trk.busy = true;
  try { await pollTrackOnce(); } finally { trk.busy = false; }
}
async function pollTrackOnce() {
  let due = trackDue().map(e => e.id);
  if (!due.length) return;
  if (due.length > 200) { const off = trk.rot % due.length; due = [...due.slice(off), ...due.slice(0, off)].slice(0, 200); trk.rot += 200; }
  let wait = TRACK_EVERY;
  if (trk.legacy) {                                      // an older server without /orders/status: a few single reads
    const off = trk.rot % due.length, pick = [...due.slice(off), ...due.slice(0, off)].slice(0, 3);
    trk.rot += 3;
    const res = await Promise.all(pick.map(id => apiCall('GET', '/api/v1/orders/' + encodeURIComponent(id), null, { bg: true })));
    const got = res.filter(r => r.status === 200 && r.data && typeof r.data.id === 'string').map(r => r.data);
    applyTrack(got, pick.filter((id, i) => res[i].status === 404));
    if (res.some(r => r.status === 429 || r.status === 503)) wait = 30000;
  } else {
    const r = await apiCall('POST', '/api/v1/orders/status', { ids: due }, { bg: true });
    if (r.status === 200 && Array.isArray(r.data.orders)) {
      trk.fails = 0;
      const got = new Set(r.data.orders.map(o => o && o.id));
      applyTrack(r.data.orders, r.data.partial ? [] : due.filter(id => !got.has(id)));   // partial: the rest just wasn't read this time
    }
    else if (r.status === 404 && r.data.error === 'not_found') { trk.legacy = true; wait = 800; }
    else {
      trk.fails++;
      wait = r.status === 429 ? Math.max(15, Number(r.data.retry) || 30) * 1000 : Math.min(60000, 9000 * 2 ** trk.fails);
    }
  }
  trackSave();
  syncLive();
  if (trk.timer) return;                                 // someone asked for an earlier refresh meanwhile
  // (only "unknown" orders left: the next one is due a minute after its last look)
  if (!trackDue().length && [...trk.items.values()].some(e => e.o && e.o.state === 'unknown' && Date.now() - (e.unkSince || 0) < UNKNOWN_FOR)) {
    clearTimeout(trk.timer); trk.timer = setTimeout(pollTrack, UNKNOWN_EVERY + 500); return;
  }
  pollTrackSoon(wait);
}
/* orders: fresh order objects; missing: ids the server says it does not know */
function applyTrack(orders, missing) {
  for (const o of orders || []) {
    if (!o || typeof o.id !== 'string') continue;
    const e = trk.items.get(o.id); if (!e) continue;
    const prev = e.o;
    e.o = o; e.st = o.state; e.miss = 0;
    if (o.state === 'unknown') { e.unkSince = e.unkSince || Date.now(); e.unkAsked = Date.now(); } else e.unkSince = e.unkAsked = 0;
    if (prev && !TERMINAL.has(prev.state) && TERMINAL.has(o.state) && isDone(o) && !liveCache.has(o.id)) {
      cheer();
      setTimeout(() => {
        const node = $(`#trackList [data-id="${CSS.escape(o.id)}"]`);
        if (node) { node.classList.add('just-done'); setTimeout(() => node.classList.remove('just-done'), 2600); }
      }, 30);
    }
  }
  for (const id of missing || []) {                      // never heard of: stop asking after a few rounds
    const e = trk.items.get(id);
    if (e && !e.o && ++e.miss >= 5) e.st = 'gone';
  }
}

/* ------------------------------ order card ------------------------------ */
const mkey = (m) => m ? (m.code || '') + ':' + JSON.stringify(m.vars || '') + ':' + (m.text || '') : '';
/* KS2 (audit X2 LOW-4): an order time from the server ("YYYY-MM-DD HH:MM:SS" on the server's zone, status.tz minutes
   east of UTC, +480 when it does not say) in the visitor's own time, same form. For DISPLAY only - every comparison
   (the lost-reply search, the newest order) keeps the server's own strings. Anything else is shown as it came. */
function localTime(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(v || '').trim());
  if (!m) return String(v || '');
  const tz = Number.isFinite(Number(state.status.tz)) && state.status.tz !== null && state.status.tz !== '' ? Number(state.status.tz) : 480;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) - tz * 60000);
  if (isNaN(d)) return String(v);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
/* what a card shows, minus its "updated" time (a poll that only moves that time patches the text, no rebuild) */
function coreSig(x, ctx) {
  return [x.state, x.queue, x.queue_total, x.eta_min_minutes, x.eta_max_minutes, mkey(x.note), mkey(x.msg), x.charged, x.refunded, x.cancellable, x._fresh ? 1 : 0,
    x._hint || '', canRetry(x, ctx) ? 1 : 0, ctx && ctx.key ? 1 : 0, (x.steps || []).map(s => s.k + ':' + s.s).join(',')].join('|');
}
/* bring a card in the page up to date; returns the card that is in the page afterwards */
function refreshCard(el, x, ctx) {
  const core = coreSig(x, ctx), sig = core + '|' + (x.updated || '');
  if (el.dataset.sig === sig) return el;
  const upd = el.dataset.core === core && x.updated ? el.querySelector('[data-upd]') : null;
  if (upd) { upd.textContent = t('k_updated') + ' ' + localTime(x.updated); el.dataset.sig = sig; return el; }
  return replaceCard(el, taskCard(x, ctx));
}
function progressOf(steps) {
  if (!steps || !steps.length) return null;
  let done = 0, active = -1;
  steps.forEach((s, i) => { if (s.s === 'done') done++; else if (s.s === 'active' && active === -1) active = i; });
  const pct = Math.min(100, Math.round((done + (active >= 0 ? .5 : 0)) / steps.length * 100));
  const cur = active >= 0 ? active : Math.max(0, done - 1);
  return { pct, idx: cur + 1, total: steps.length, label: stepLabel(steps[cur] || {}) };
}
const I = {
  mail: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M22 7l-10 6L2 7"/></svg>',
  clock: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/></svg>',
  x: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M15 9l-6 6M9 9l6 6"/></svg>',
  warn: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 9v4m0 4h.01M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L14.7 3.9a2 2 0 00-3.4 0z"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>',
  done: '<svg class="seal" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M7.5 12.5l3 3 6-6.5"/></svg>',
  next: '<svg class="nx-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h13M13 6l6 6-6 6"/></svg>',
  ext: '<svg class="ext-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/></svg>',
  retry: '<svg class="rt-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.5"/><path d="M20 3.5v5h-5"/><path d="M20 12a8 8 0 0 1-13.7 5.6L4 15.5"/><path d="M4 20.5v-5h5"/></svg>',
};
const failCode = (x) => (x.msg && x.msg.code) || (x.state === 'bad_login' ? 'login_failed' : '');
/* "Try again" only where it can work: the order's own key is the checked one, it has credit, nothing was kept */
function canRetry(x, ctx) {
  const c = state.card, st = STATUS[x.state];
  if (!ctx || !ctx.retry || !c || !c.active || c.remU <= 0 || !st || !x.id) return false;
  if (!(st.tone === 'err' || x.state === 'verify' || x.state === 'cancelled')) return false;   // (cancelled: by the service, refunded)
  return (Number(x.charged) || 0) - (Number(x.refunded) || 0) <= 0;
}
function failNote(note, x) {
  const code = failCode(x);
  // a known code without a fix of its own: no line; 'other' (and anything unknown) gets the general next step
  const nx = NEXT[code] || (code && code !== 'other' && MSG[code] ? null : NEXT._);
  const txt = mk('div', { class: 'note-row__t' }, mk('span', { text: note }));
  if (nx) txt.append(mk('p', { class: 'next-step' }, svg(I.next), mk('span', { text: t(nx.k) }),
    nx.href ? mk('a', { href: nx.href, target: '_blank', rel: 'noopener noreferrer', text: t(nx.l) }) : null));
  return mk('div', { class: 'note-row is-err' }, svg(I.x), txt);
}
const lastQueue = new Map();                              // order id -> its last known place in the queue
function formatEtaText(x) {
  if (!x) return '';
  const mn = x.eta_min_minutes != null && Number.isFinite(Number(x.eta_min_minutes)) ? Math.max(0, Math.round(Number(x.eta_min_minutes))) : null;
  const mx = x.eta_max_minutes != null && Number.isFinite(Number(x.eta_max_minutes)) ? Math.max(0, Math.round(Number(x.eta_max_minutes))) : null;
  if (mn != null && mx != null) {
    if (mn === mx) return t('eta_single', { n: count(mn) });
    return t('eta_range', { min: count(Math.min(mn, mx)), max: count(Math.max(mn, mx)) });
  }
  if (mn != null) return t('eta_single', { n: count(mn) });
  if (mx != null) return t('eta_single', { n: count(mx) });
  return '';
}
function taskCard(x, ctx = {}) {
  const st = STATUS[x.state] || { k: '', tone: 'cancel' };
  const label = st.k ? t(st.k) : msgText(x.label, t('st_unknown'));
  const tone = st.tone;
  const sub = [x.id ? '#' + String(x.id).slice(0, 6) : '', x._hint || (KIND[x.kind] ? t(KIND[x.kind]) : ''), x.created ? localTime(x.created) : ''].filter(Boolean).join(' · ');
  const steps = Array.isArray(x.steps) ? x.steps : [];
  const prog = progressOf(steps);
  // 4 Dec: while it is being activated the service's own page says "do not sign in manually" - the same here (the
  // guide's own line), in the slot under the progress bar
  const activeMsg = msgText(x.note, '') || (RUNNING.has(x.state) ? t('gd_r7') : '');
  const etaTxt = (x.state === 'queued' || RUNNING.has(x.state)) ? formatEtaText(x) : '';
  const body = [];                                       // no result link is ever shown to customers (owner, 22 Nov)

  if (x.state === 'queued') {
    // queue = the order's place in the whole line (1 = next); none for a moment right after sending or while the line
    // is re-counted: the last known place stays (audit X2 LOW-9), and with none yet the card just says "In queue" (q_in:
    // q_ahead's own first words; the 12-month card's step name). Every waiting order carries the waiting_device note,
    // so that note says nothing about the place (H, 3 Dec).
    let q = Number(x.queue || 0);
    if (q > 0) lastQueue.set(x.id, q);
    else q = lastQueue.get(x.id) || 0;
    const qtxt = x._fresh ? t('q_submitted') : (q > 0 ? t('q_ahead', { n: count(q - 1) }) : t('q_in'));
    // queued: the Queue symbol (hourglass) runs beside the words; running: the Processing symbol (loading circle)
    body.push(mk('div', { class: 'note-row is-q' }, symLive('hg') || svg(I.clock), mk('span', { text: qtxt }), mk('span', { class: 'mono note-tag', text: etaTxt || t('q_autostart') })));
  } else if (x.state === '_load') {
    body.push(mk('div', { class: 'note-row is-q' }, mk('span', { class: 'spin' }), mk('span', { text: t('k_checking') })));
  } else if (RUNNING.has(x.state) && prog) {
    body.push(mk('div', { class: 'prog' },
      mk('div', { class: 'prog__row' },
        mk('span', { class: 'prog__now' }, symLive('lc'),
          mk('span', { class: 'prog__step' }, mk('b', { class: 'mono', text: `${prog.idx}/${prog.total}` }), ' ' + prog.label)),
        mk('span', { class: 'mono', text: etaTxt ? `${etaTxt} · ${prog.pct}%` : prog.pct + '%' })),
      mk('div', { class: 'prog__bar' }, mk('i', { data: { p: String(prog.pct / 100) } })),
      activeMsg ? mk('div', { class: 'prog__msg', text: activeMsg }) : null));
  } else if (RUNNING.has(x.state)) {
    body.push(mk('div', { class: 'note-row is-run' }, symLive('lc') || mk('span', { class: 'spin' }), mk('span', { text: activeMsg || label }), etaTxt ? mk('span', { class: 'mono note-tag', text: etaTxt }) : null));
  } else if (x.state === 'activated') {
    body.push(mk('div', { class: 'result-ok' }, svg(I.done), mk('span', { text: t('k_active_now') })));
  }
  let note = tone === 'err' && x.msg && x.msg.code === 'backup_bad' ? t('srv_backup_bad') : msgText(x.msg, tone === 'err' ? t('k_failed_generic') : '');
  if (note && (note === t('st_done') || note === label)) note = '';     // a "done" echo adds nothing
  if (note && !(RUNNING.has(x.state) && prog && note === activeMsg)) {
    if (tone === 'err') body.push(failNote(note, x));
    else if (tone === 'cancel' || tone === 'warn') body.push(mk('div', { class: 'note-row is-warn' }, svg(I.warn), mk('span', { text: note })));
    else if (x.state !== 'queued' && x.state !== '_load') body.push(mk('div', { class: 'note-row' }, mk('span', { text: note })));
  } else if (x.state === 'unknown') {
    body.push(mk('div', { class: 'note-row is-warn' }, svg(I.warn), mk('span', { text: t('k_unknown_note') })));
  } else if (x.state === 'cancelled') {
    // (W LOW-4) "refunded its credit" only when the order's credit really came back
    body.push(mk('div', { class: 'note-row is-warn' }, svg(I.warn), mk('span', { text: t(Number(x.refunded) > 0 ? 'k_cancelled_refunded' : 'k_cancelled_note') })));
  } else if (tone === 'warn' && !note) {
    body.push(mk('div', { class: 'note-row is-warn' }, svg(I.warn), mk('span', { text: t('k_needs_verify') })));
  }
  if (steps.length) {
    body.push(mk('details', { class: 'steps' }, mk('summary', { text: t('k_steps') }), mk('ol', null, steps.map(s => {
      const cls = ['done', 'active', 'failed', 'cancelled'].includes(s.s) ? s.s : 'pending';
      return mk('li', { class: cls }, mk('span', { class: 'dot' }, cls === 'done' ? svg(I.check) : null), mk('span', { text: stepLabel(s) }));
    }))));
  }

  const meta = [];
  if (x.updated) meta.push(mk('span', { data: { upd: '1' } }, t('k_updated') + ' ' + localTime(x.updated)));
  if (x.charged) meta.push(mk('span', null, t('k_charged') + ' ', mk('b', { class: 'is-warn', text: String(x.charged) })));
  if (x.refunded) meta.push(mk('span', null, t('k_refunded') + ' ', mk('b', { class: 'is-good', text: String(x.refunded) })));
  const acts = [];
  if (x.state === 'activated') {
    acts.push(mk('a', { class: 'btn btn--ghost btn--sm btn--gem', href: GEMINI_URL, target: '_blank', rel: 'noopener noreferrer' },
      mk('span', { text: t('k_open_gemini') }), svg(I.ext)));
  }
  if (canRetry(x, ctx)) {
    const other = OTHER_ACCOUNT.has(failCode(x));
    acts.push(mk('button', { class: 'btn btn--ghost btn--sm btn--retry', type: 'button', data: { retry: x.id, email: other ? '' : (x.email || ''), other: other ? '1' : '' } },
      svg(I.retry), mk('span', { text: t(other ? 'k_retry_other' : 'k_retry') })));
  }
  if (tone === 'err' || x.state === 'verify') {
    acts.push(mk('button', { class: 'btn btn--ghost btn--sm', type: 'button', data: { details: x.id, hint: ctx.hint || x._hint || '' }, text: t('k_copy_details') }));
  }
  // CX (4 Dec): the service cancels an order still WAITING (its use is back at once, the account can be sent again) -
  // only with that order's own key, so only where this page holds it (ctx.key)
  if (x.cancellable && x.state === 'queued' && ctx.key) {
    acts.push(mk('button', { class: 'btn btn--ghost btn--sm btn--danger-ghost', type: 'button', data: { cancel: x.id, email: x.email || '' }, text: t('k_cancel') }));
  }
  acts.forEach(b => { if (b.dataset.retry || b.dataset.cancel) outBlock(b); });   // the outage state: they say why instead
  if (meta.length || acts.length) body.push(mk('div', { class: 'task__foot' }, mk('div', { class: 'task-meta mono' }, meta), acts.length ? mk('div', { class: 'task__acts' }, acts) : null));

  const head = mk('header', { class: 'task__head' },
    mk('div', { class: 'task__who' },
      mk('span', { class: 'task__email', title: x.email || '' }, svg(I.mail), mk('span', { text: x.email || x.id || '' })),
      sub ? mk('span', { class: 'task__sub mono', text: sub }) : null),
    mk('span', { class: 'badge ' + tone, text: label }));
  const core = coreSig(x, ctx);
  return mk('article', { class: 'task tone-' + tone, data: { id: x.id, core, sig: core + '|' + (x.updated || '') } },
    head, body.length ? mk('div', { class: 'task__body' }, body) : null);
}
/* one delegated listener per list: cancel, try again, copy details. keyFor(button): the key of that order as this list
   holds it (the service cancels only with the order's own key) */
function bindCardActions(box, afterCancel, keyFor) {
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-cancel], button[data-retry], button[data-details]');
    if (!b || !box.contains(b) || b.disabled) return;
    if (b.hasAttribute('data-cancel')) cancelOrder(b, afterCancel, keyFor ? keyFor(b) : '');
    else if (b.hasAttribute('data-retry')) retryOrder(b);
    else if (b.hasAttribute('data-details')) copyDetails(b);
  });
}
/* CX: the one key this page holds with that hint (the Redeem key, the History key, the bulk redeem's keys - memory
   only); '' when none, or two keys share the hint (no guessing: the server would refuse the wrong one anyway) */
function cancelKey(h) {
  if (!h) return '';
  let more = [];
  try { more = (window.KeyTools && window.KeyTools.keys && window.KeyTools.keys()) || []; } catch { more = []; }
  const hit = [...new Set([state.key, hist.key, ...more].filter(Boolean))].filter(k => hintIs(h, k));
  return hit.length === 1 ? hit[0] : '';
}
/* CX: cancel a waiting order - asked first (it gives up its place in the queue); its card then reads Cancelled with
   its use refunded, and the key's balance shows the use back */
async function cancelOrder(btn, after, key) {
  if (outageStop()) return;
  if (!key) { toast('err', t('k_cancel_fail'), t('k_not_found')); return; }
  const ok = await confirmBox(t('k_cancel_title'), t('k_cancel_confirm', { e: btn.dataset.email || '' }), t('k_cancel'));
  if (!ok) return;
  const id = btn.dataset.cancel;
  if (!btn.isConnected) btn = $(`[data-cancel="${CSS.escape(id)}"]`) || btn;   // a poll rebuilt the card meanwhile
  const old = [...btn.childNodes];
  btn.disabled = true; btn.replaceChildren(t('k_cancelling'));
  try {
    await api.cancel(id, key);
    refreshBalance();
  } catch (e) {
    toast('err', t('k_cancel_fail'), errText(e));
    if (btn.isConnected) { btn.replaceChildren(...old); btn.disabled = false; }
  }
  after && after();                                     // its card shows where the order is now
}
function findOrder(id) {
  return liveCache.get(id) || (trk.items.get(id) && trk.items.get(id).o) || hist.items.get(id) || null;
}
/* "Order #id · status (code) · key ABCD…WXYZ · time" — never the full key, the password or the 2FA key */
function copyDetails(b) {
  const x = findOrder(b.dataset.details) || { id: b.dataset.details, state: '' };
  const code = (x.msg && x.msg.code) || '';
  const text = [t('cd_order') + ' #' + x.id, [x.state, code].filter(Boolean).join(' · '), b.dataset.hint ? t('cd_key') + ' ' + b.dataset.hint : '', localTime(x.updated || x.created || '')]
    .filter(Boolean).join(' · ');
  copyWithFeedback(b, text);
}
async function copyWithFeedback(btn, text) {
  const ok = await copy(text);
  if (!ok) { showText(t('k_copy_details'), text); return; }
  // a poll may have rebuilt the card while the copy ran (the press released a waiting swap): say it on the live button
  if (!btn.isConnected && btn.dataset.details) btn = $(`[data-details="${CSS.escape(btn.dataset.details)}"]`) || btn;
  if (btn.dataset.busy) return;
  btn.dataset.busy = '1';
  const old = [...btn.childNodes];
  btn.replaceChildren('✓ ' + t('k_copied_short')); btn.classList.add('is-copied'); buzz(12);
  setTimeout(() => { btn.replaceChildren(...old); btn.classList.remove('is-copied'); delete btn.dataset.busy; }, 1600);
}
function showText(title, text) {      // copy blocked (some in-app browsers): show it to select by hand
  const box = mk('textarea', { class: 'copy-box', readonly: true, spellcheck: 'false', dir: 'ltr' });
  box.value = text;
  openModal({ title, body: box, actions: [{ label: t('m_close'), kind: 'primary', value: true }] });
  setTimeout(() => { try { box.focus(); box.select(); } catch {} }, 60);
}

/* ======================================================================= */
/*  HISTORY — every order of a key: search, page size, try again            */
/* ======================================================================= */
const hist = { key: '', q: '', page: 1, size: 20, total: 0, items: new Map(), lbl: null };
const histCtx = () => ({ hint: hintOf(hist.key), retry: !!(state.key && hist.key && hist.key === state.key), key: hist.key });
function initHistory() {
  $('#histBtn').addEventListener('click', () => { hist.page = 1; loadHistory(); });
  $('#histCdk').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.repeat) { hist.page = 1; loadHistory(); } });
  const keep = { keep: true };
  let tm; $('#histSearch').addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(() => { hist.page = 1; loadHistory(keep); }, 400); });
  $('#histSize').addEventListener('change', () => { hist.size = Number($('#histSize').value) || 20; hist.page = 1; loadHistory(keep); });
  $('#histPrev').addEventListener('click', () => { if (hist.page > 1) { hist.page--; loadHistory(keep); } });
  $('#histNext').addEventListener('click', () => { if (hist.page * hist.size < hist.total) { hist.page++; loadHistory(keep); } });
  bindCardActions($('#histList'), () => loadHistory(keep), () => hist.key);   // the key whose list is shown
  $('.tab[data-tab="history"]').addEventListener('click', () => {
    if (state.key && !$('#histCdk').value.trim()) { setVal($('#histCdk'), state.key); hist.page = 1; if (!health.bad) loadHistory(); }
  });
}
/* keep: the filter, page size and pager work on the list that is shown (its key), never on a half-typed key box */
async function loadHistory({ keep = false } = {}) {
  const input = $('#histCdk');
  if (outageStop()) return;
  if (!keep || !hist.key) {
    const key = normKey(input.value);
    if (key !== input.value) setVal(input, key);
    const why = keyRule(key);
    if (why) { markBad(input, why); return; }            // nothing is sent
    hist.key = key;
  }
  hist.q = $('#histSearch').value.trim();
  const list = $('#histList');
  $('#histWrap').hidden = false;
  list.replaceChildren(mk('div', { class: 'skeleton skeleton--lg' }));
  try {
    const r = await withBusy($('#histBtn'), '', () => api.list(hist.key, hist.q, hist.page, hist.size));
    const items = r.items || [];
    hist.total = r.total ?? items.length;
    const pages = Math.max(1, Math.ceil(hist.total / hist.size));
    if (hist.page > pages) { hist.page = pages; return loadHistory({ keep: true }); }
    hist.items = new Map(items.map(x => [x.id, x]));
    const ctx = histCtx();
    const none = hist.q ? 'k_no_match' : 'k_no_orders';  // (data-i18n: a language switch re-words it)
    list.replaceChildren(...(items.length ? items.map(x => taskCard(x, ctx)) : [mk('div', { class: 'empty', 'data-i18n': none, text: t(none) })]));
    hydrate(list);
    hist.lbl = { p: hist.page, n: hist.total, of: pages };
    $('#histPageLbl').textContent = t('k_page', hist.lbl);
    $('#histPrev').disabled = hist.page <= 1;
    $('#histNext').disabled = hist.page >= pages;
  } catch (e) {
    hist.items = new Map();
    list.replaceChildren(mk('div', { class: 'empty', text: errText(e, 'k_try_again') }));
    if (e instanceof ApiError && e.code === 'bad_key') { hist.key = ''; $('#histWrap').hidden = true; markBad(input, 'k_bad_key'); }
  }
}

/* ======================================================================= */
/*  CLEAR SAVED DATA — this tab's key, tracked orders and batch (prefs stay) */
/* ======================================================================= */
async function clearSavedData() {
  const ok = await confirmBox(t('clear_title'), t('clear_text'), t('clear_ok'));
  if (!ok) return;
  [KEY_LS, KEY_SS, TRACK_SS, BATCH_SS].forEach(k => { ss.set(k, null); ls.del(k); });
  location.reload();
}

/* ======================================================================= */
/*  CONFETTI (one-shot, only on a live success) + clipboard/download        */
/* ======================================================================= */
/* The canvas is drawn at the screen's own density (its device-px ratio, zoom included, up to 3x) over its own box (the
   viewport without a classic scrollbar), so the pieces are crisp on every screen; the motion is counted in 60 Hz frames
   of real time, so a 120 Hz screen shows the same burst (not one twice as fast); a burst during a burst joins it (one
   loop); between bursts the canvas is out of the page (hidden, no bitmap, no layer). (The 12-month site's confetti.) */
const CONF_COLORS = ['#7aa2ff', '#a58bff', '#ff8fc7', '#5ef2c0', '#ffffff', '#ffd27a'];
const conf = { parts: [], raf: 0, last: 0, ctx: null, d: 1, w: 0, h: 0 };
function celebrate() {
  if (reduceMotion()) return;
  const canvas = $('#confetti');
  if (!canvas || typeof canvas.getContext !== 'function') return;
  canvas.hidden = false;
  requestAnimationFrame(() => {                          // its size is read in the frame that lays it out anyway
    if (!conf.ctx) {
      conf.d = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
      conf.w = canvas.clientWidth || innerWidth; conf.h = canvas.clientHeight || innerHeight;
      canvas.width = Math.round(conf.w * conf.d); canvas.height = Math.round(conf.h * conf.d);
      conf.ctx = canvas.getContext('2d');
      if (!conf.ctx) { canvas.hidden = true; return; }
    }
    for (let i = 0; i < 140; i++) conf.parts.push({
      x: conf.w * (i % 2 ? .3 : .7), y: conf.h * .35,
      vx: (Math.random() - .5) * 14, vy: Math.random() * -14 - 4,
      g: .28 + Math.random() * .2, s: 4 + Math.random() * 5,
      c: CONF_COLORS[Math.floor(Math.random() * CONF_COLORS.length)], r: Math.random() * Math.PI, vr: (Math.random() - .5) * .3, life: 1,
    });
    if (!conf.raf) { conf.last = 0; conf.raf = requestAnimationFrame(confTick); }
  });
}
function confTick(now) {
  const canvas = $('#confetti'), ctx = conf.ctx, d = conf.d;
  const k = conf.last ? Math.min(3, (now - conf.last) / (1000 / 60)) : 1;   // elapsed, in 60 Hz frames (a stall jumps at most 3)
  conf.last = now;
  const damp = Math.pow(.992, k);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  let n = 0;
  for (const p of conf.parts) {
    p.vy += p.g * k; p.vx *= damp; p.x += p.vx * k; p.y += p.vy * k; p.r += p.vr * k; p.life -= .009 * k;
    if (p.life <= 0 || p.y > conf.h + 20) continue;
    conf.parts[n++] = p;
    const c = Math.cos(p.r) * d, s = Math.sin(p.r) * d;   // one matrix: rotate, then scale to device px
    ctx.globalAlpha = p.life;
    ctx.fillStyle = p.c;
    ctx.setTransform(c, s, -s, c, p.x * d, p.y * d);
    ctx.fillRect(-p.s / 2, -p.s / 2, p.s, p.s * .6);
  }
  conf.parts.length = n;
  if (n) { conf.raf = requestAnimationFrame(confTick); return; }
  conf.raf = 0; conf.ctx = null;
  canvas.width = canvas.height = 0; canvas.hidden = true;
}
function copyLegacy(text) {
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', '');
  ta.className = 'offscreen-copy';                     // 16px, fixed, invisible (no iOS zoom)
  document.body.appendChild(ta);
  ta.focus(); ta.select(); try { ta.setSelectionRange(0, text.length); } catch {}
  let ok = false; try { ok = document.execCommand('copy'); } catch {}
  ta.remove();
  return ok;
}
function copy(text) {   // resolves true when the text reached the clipboard
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(() => true, () => copyLegacy(text));
  return Promise.resolve(copyLegacy(text));
}
