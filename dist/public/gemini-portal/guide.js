/* =========================================================================
   Gmail guide - loaded on demand (openGuide() in app.js).
   A step-wise video player in the theatre <dialog>: five short screen
   recordings (one per step), the caption line under the video, WebVTT for
   the native fullscreen player (iPhone), and the written steps when a
   step has no video or its video cannot play.

   Owner (23 Nov): the video guide is ENGLISH ONLY - videos, captions, step
   titles and player labels - whatever language the rest of the site is in.
   So nothing here goes through app.js t(), and relang() changes nothing.

   Data: guide/steps.json (written by build_guide.py from the video
   pipeline's cues.json). Steps without a video are not in it and get no
   chip. #guideAssets[data-media] (stamped by server.py) maps each guide/
   file name to a content version, so URLs carry ?v= and can be cached for
   a year; without it the plain names are used.

   API (unchanged for app.js): GuideTheatre.open(o), .relang(), .isOpen(), .close()
     o.step  1-5 (or o.chapter 0-4, or the opener's data-guide-step)
     o.time  start at this second, or 'key' = the step's key moment (or the opener's data-guide-t;
             o.t is accepted too when it is not app.js's translate function)
     o.auto  true = opened by the site itself: poster only, no autoplay, no video bytes
     o.from  the button that opened it (the theatre grows out of it)   o.reduce / o.onStart as before
   Strict CSP: no inline styles - only classes, attributes and CSSOM transforms.

   SMOOTHNESS (measured with a 4x CPU throttle, guide_perf):
   - the dialog is built once, while the page is idle, with the first poster decoded; opening only fills in
     text and shows it
   - open and close are ONE Web Animation each on the dialog (transform + opacity) plus one on ::backdrop
     (opacity): both run on the compositor. Never add a CSS animation of opacity/transform to .gp itself -
     two animations of one property on one element make Chrome run both on the main thread.
   - one layout per open: the opener is measured before anything is written, the dialog once after
   - the <video> is not touched (src, preload, track) until the open animation has finished, or the
     visitor presses play; until it shows a frame, the step's poster <img> (decoded ahead) stands in
   - the page's endless animations are paused through the Web Animations API, not a stylesheet rule:
     a rule that matches every element restyles the whole page on open and on close
   ========================================================================= */
(function () {
  'use strict';
  if (window.GuideTheatre) return;

  /* ------------------------------------------------------------- strings */
  const STR = {
    th_title: 'Prepare your Gmail',
    th_close: 'Close',
    th_play: 'Play',
    th_pause: 'Pause',
    th_replay: 'Replay',
    th_next: 'Next step',
    th_open: 'Open this page in Google',
    th_start: 'Start activation',
    th_steps: 'Steps',
    gp_step: 'Step {n}',
    gp_fs: 'Full screen',
    gp_fs_exit: 'Exit full screen',
    gp_seek: 'Video position',
    gp_of: '{a} of {b}',
    gp_fail: 'This video can’t play here — follow the written steps above.',
    gp_text: 'Follow the steps above.',
    ch1: 'Add an authenticator',
    ch2: 'Turn on 2-Step Verification',
    ch3: 'Close the payments profile',
    ch4: 'Check Google Family',
  };
  /* the written steps when there is no step list at all (steps.json missing) or a step has no video yet;
     a step whose video fails shows its own caption lines instead */
  const TEXT_STEPS = {
    1: [
      'Open your Google Account from the profile picture and go to Security and sign-in.',
      'Open 2-Step Verification, scroll down and choose Authenticator.',
      'Press “Set up authenticator”, then “Can’t scan it?”.',
      'Google shows a 32-character key. Copy it — this is the 2FA key our form needs.',
      'Paste it into the 2FA key field on our site: the 6-digit code Google asks for appears right below it.',
      'Back in Google, press Next, type that code and press Verify. The authenticator is set up.',
    ],
    2: [
      'On the 2-Step Verification page, press “Turn on 2-Step Verification”.',
      'If Google offers to add a phone number, press “Skip” — it isn’t needed.',
      '2-Step Verification is on. Keep the 32-character key — it goes into our form.',
    ],
    3: [
      'Open payments.google.com and go to Settings.',
      'Scroll down to “Payments profile status” and press “Close payments profile”.',
      'Verify that it’s you: sign in with your password in the window that opens.',
      'Choose a reason, then press “Close payments profile”.',
      'Done when Google shows “Add a payment method”.',
    ],
    4: [
      'Open myaccount.google.com/family/details.',
      'See “Get started”? You’re not in a family group — nothing to do.',
      'In a group? Press “Leave family group” and confirm. Family manager? Delete the group instead.',
    ],
  };
  const DEFAULT_URL = {
    1: 'https://myaccount.google.com/two-step-verification/authenticator',
    2: 'https://myaccount.google.com/signinoptions/twosv',
    3: 'https://payments.google.com/gp/w/u/0/home/settings',
    4: 'https://myaccount.google.com/family/details',
  };
  function T(key, vars) {
    let s = STR[key];
    if (s == null) { const S = window.I18N && window.I18N.S; s = (S && S[key] && S[key].en) || key; }
    if (vars) s = s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] != null ? vars[k] : ''));
    return s;
  }

  /* --------------------------------------------------------------- media */
  const NAME_OK = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
  const URL_OK = /^https:\/\/([a-z0-9-]+\.)*google\.com(\/[^\s"'<>]*)?$/i;
  let VER = {};
  (function readVersions() {
    const a = document.getElementById('guideAssets');
    const raw = a && a.getAttribute('data-media');
    if (!raw) return;
    try {
      const m = JSON.parse(raw);
      if (m && typeof m === 'object') {
        for (const k of Object.keys(m)) if (NAME_OK.test(k) && /^[A-Za-z0-9_-]{1,40}$/.test(String(m[k]))) VER[k] = String(m[k]);
      }
    } catch (e) { VER = {}; }
  })();
  const asset = (name) => '/gemini-portal/guide/' + name + (VER[name] ? '?v=' + VER[name] : '');

  function cleanSteps(m) {
    const out = {};
    if (!m || !Array.isArray(m.steps)) return out;
    for (const s of m.steps) {
      const n = Number(s && s.n);
      if (!(n >= 1 && n <= 4) || out[n]) continue;
      const src = {};
      ['720', '1080'].forEach((q) => { if (s.src && NAME_OK.test(s.src[q] || '')) src[q] = s.src[q]; });
      if (!src['720'] && !src['1080']) continue;
      const cues = (Array.isArray(s.cues) ? s.cues : [])
        .filter((c) => c && isFinite(c.s) && isFinite(c.e) && typeof c.en === 'string' && c.en)
        .map((c) => ({ s: +c.s, e: +c.e, en: c.en }))
        .sort((a, b) => a.s - b.s);
      out[n] = {
        n, src, cues,
        dur: Math.max(0, +s.dur || 0),
        key: Math.max(0, +s.key || 0),
        vtt: s.vtt && NAME_OK.test(s.vtt.en || '') ? s.vtt.en : '',
        url: typeof s.url === 'string' && URL_OK.test(s.url) ? s.url : (DEFAULT_URL[n] || ''),
        poster: NAME_OK.test(s.poster || '') ? s.poster : '',
      };
    }
    return out;
  }
  let manifest = null;   // Promise<steps map | null>
  function loadManifest() {
    if (!manifest) {
      manifest = fetch(asset('steps.json'), { cache: VER['steps.json'] ? 'default' : 'no-cache', credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : null))
        .then((m) => { const s = cleanSteps(m); return Object.keys(s).length ? s : null; })
        .catch(() => null);
      manifest.then((s) => { if (!s) manifest = null; });   // nothing usable: ask again next time
    }
    return manifest;
  }
  loadManifest();   // guide.js is fetched on intent (hover/focus) or when the page is idle, so the list is here before the click

  const lowData = () => { const c = navigator.connection || {}; return !!(c.saveData || /(^|-)2g$/.test(c.effectiveType || '')); };
  function wantsSmall() {   // 720p on phones, low-DPR screens and Save-Data / 2G; 1080p otherwise
    if (lowData()) return true;
    if ((window.devicePixelRatio || 1) < 1.5) return true;
    const mm = (q) => !!(window.matchMedia && window.matchMedia(q).matches);
    return mm('(max-width: 760px)') || mm('(max-height: 500px)') || (mm('(pointer: coarse)') && Math.min(screen.width, screen.height) < 820);
  }
  const pickSrc = (st, alt) => {
    const want = wantsSmall() ? '720' : '1080', other = want === '720' ? '1080' : '720';
    const first = st.src[want] ? want : other;
    const q = alt ? (first === want ? other : want) : first;
    return st.src[q] ? { q, name: st.src[q] } : null;
  };

  /* ------------------------------------------------------------- timing */
  const idle = (fn, ms) => (window.requestIdleCallback ? window.requestIdleCallback(() => fn(), { timeout: ms }) : setTimeout(fn, 200));
  const afterFrame = (fn) => requestAnimationFrame(() => setTimeout(fn, 0));   // runs once the next frame is on screen
  const mql = (q) => (window.matchMedia ? window.matchMedia(q) : null);
  const MQ_REDUCE = mql('(prefers-reduced-motion: reduce)'), MQ_ROW = mql('(max-width: 640px)');
  let opt = {};
  const reduced = () => {
    try { if (opt.reduce) return !!opt.reduce(); } catch (e) { /* fall through */ }
    return !!(MQ_REDUCE && MQ_REDUCE.matches);
  };
  // Web Animations on ::backdrop (Chrome 84, Safari 14.1, Firefox 75); without it the backdrop simply appears
  const PSEUDO = typeof KeyframeEffect === 'function' && 'pseudoElement' in KeyframeEffect.prototype;

  /* --------------------------------------------------------------- icons */
  const svg = (d, fill) => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${fill
    ? `<path d="${d}" fill="currentColor"/>`
    : `<path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`}</svg>`;
  const ICON = {
    play: svg('M8 5.6v12.8a1 1 0 0 0 1.53.85l10.1-6.4a1 1 0 0 0 0-1.7L9.53 4.75A1 1 0 0 0 8 5.6z', true),
    pause: svg('M7 5h3.2v14H7zM13.8 5H17v14h-3.2z', true),
    replay: svg('M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v4h4'),
    fs: svg('M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'),
    fsx: svg('M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5'),
    x: svg('M6 6l12 12M18 6L6 18'),
    ext: svg('M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5'),
    arrow: svg('M5 12h14M13 6l6 6-6 6'),
    check: svg('M5 12.5l4.5 4.5L19 7.5'),
  };

  const SHELL = `
    <div class="gp__head">
      <span class="gp__badge" aria-hidden="true">${ICON.play}</span>
      <div class="gp__titles"><h3 id="gpTitle" data-k="th_title"></h3><p class="gp__sub"></p></div>
      <button type="button" class="gp__x" data-act="close" data-ka="th_close">${ICON.x}</button>
    </div>
    <div class="gp__chips" role="group" data-ka="th_steps">${[1, 2, 3, 4].map((n) =>
      `<button type="button" class="gp-chip" data-step="${n}" title="${STR['ch' + n]}" hidden><b class="gp-chip__n"><span>${n}</span>${ICON.check}</b><span class="gp-chip__t" data-k="ch${n}"></span></button>`).join('')}</div>
    <div class="gp__body">
      <div class="gp__wrap">
        <div class="gp__stage is-paused">
          <video class="gp-video" playsinline webkit-playsinline muted preload="none" disablepictureinpicture disableremoteplayback controlslist="nodownload noplaybackrate noremoteplayback"></video>
          <img class="gp-poster is-off" alt="" decoding="async">
          <div class="gp-slide" hidden><div class="gp-slide__in">
            <div class="gp-slide__head"><b class="gp-slide__n"></b><span class="gp-slide__t"></span></div>
            <ol class="gp-steps"></ol>
          </div></div>
          <span class="gp-spin" aria-hidden="true"></span>
          <button type="button" class="gp-big" data-act="play" data-ka="th_play">${ICON.play}</button>
          <div class="gp-end" hidden>
            <button type="button" class="gp-btn gp-btn--ghost" data-act="replay">${ICON.replay}<span data-k="th_replay"></span></button>
            <button type="button" class="gp-btn gp-btn--primary gp-end__next" data-act="next"><span class="gp-end__l"><span class="gp-end__k"></span><small class="gp-end__t"></small></span>${ICON.arrow}</button>
          </div>
          <div class="gp-bar">
            <button type="button" class="gp-ic gp-ic--play" data-act="play" data-ka="th_play">${ICON.play}${ICON.pause}</button>
            <button type="button" class="gp-ic" data-act="replay" data-ka="th_replay">${ICON.replay}</button>
            <div class="gp-seek" role="slider" tabindex="0" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0" data-ka="gp_seek">
              <span class="gp-seek__rail"><i class="gp-seek__fill"></i></span>
              <span class="gp-seek__knob"><i></i></span>
            </div>
            <span class="gp-time" aria-hidden="true"><span class="gp-time__a">0:00</span> / <span class="gp-time__b">0:00</span></span>
            <button type="button" class="gp-ic gp-ic--fs" data-act="fs" data-ka="gp_fs">${ICON.fs}${ICON.fsx}</button>
          </div>
        </div>
        <div class="gp__cap"><p class="gp-cap"></p></div>
      </div>
      <div class="gp__acts">
        <a class="gp-open" target="_blank" rel="noopener noreferrer" href="https://myaccount.google.com/">${ICON.ext}<span data-k="th_open"></span></a>
        <button type="button" class="gp-btn gp-btn--primary gp-start" data-act="start"><span data-k="th_start"></span>${ICON.arrow}</button>
      </div>
    </div>`;

  /* --------------------------------------------------------------- state */
  let dlg, stage, wrap, video, poster, slide, capEl, subEl, chipsBox, chips, textList, openA, endBox, endNext, endKey, endTitle,
    seek, fill, knob, timeA, timeB, playIc, fsBtn;
  let steps = null;         // n -> step (from steps.json), null = none / failed
  let cur = 0;              // the step on screen
  let mode = 'video';       // 'video' | 'text'
  let wantPlay = false;     // the visitor (or open()) asked for playback
  let pendingT = null;      // seek once metadata is in
  let triedAlt = false;     // the other rendition was tried after an error
  let capIdx = -2, lastSec = -1, raf = 0, idleTimer = 0, lastPointer = 'mouse', resumeOnShow = false, dragging = false;
  let track = null;         // <track> with the step's English WebVTT (drawn only by the native iPhone player)
  let vidOf = 0;            // the step whose video is in <video> (0 = none)
  let want = null;          // {n, t, play, auto, pick}: the step on screen whose video is not in <video> yet
  let hold = false;         // the open animation runs: the video waits for it
  let opening = null, closing = null, bdAnim = null;   // the dialog's open / close animation, the backdrop's
  let live = false;         // between open() and the end of the close
  const held = [];          // the page's animations paused while the theatre is open
  const primed = {};        // poster file -> Image, fetched and decoded ahead
  const done = new Set();
  const memo = { n: 0, t: 0 };   // where the visitor left a step when the theatre was closed

  const avail = () => (steps ? Object.keys(steps).map(Number).sort((a, b) => a - b) : []);
  const stepTitle = (n) => T('ch' + n);
  const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const dur = () => {
    const d = video && video.duration, st = steps && steps[cur];
    return vidOf && vidOf === cur && isFinite(d) && d > 0 ? d : (st ? st.dur : 0);
  };
  const nowT = () => (want ? want.t : pendingT != null ? pendingT : (video && video.currentTime) || 0);   // the time on screen
  const isOpen = () => !!(dlg && (dlg.open || dlg.hasAttribute('open')));
  const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;
  const flag = (c, on) => stage.classList.toggle(c, !!on);

  function labels() {
    dlg.querySelectorAll('[data-k]').forEach((el) => { el.textContent = T(el.getAttribute('data-k')); });
    dlg.querySelectorAll('[data-ka]').forEach((el) => { el.setAttribute('aria-label', T(el.getAttribute('data-ka'))); });
    setPlayLabel(); setFsLabel(); seekAria(true);
  }

  /* --------------------------------------------------------------- UI */
  function setPlayLabel() {
    if (!video) return;
    playIc.setAttribute('aria-label', T(want || video.paused ? 'th_play' : 'th_pause'));
  }
  function setFsLabel() { if (fsBtn) fsBtn.setAttribute('aria-label', T(fsEl() ? 'gp_fs_exit' : 'gp_fs')); }
  function seekAria(force) {
    if (!seek) return;
    const t = !video ? 0 : nowT(), d = dur();
    const sec = Math.floor(t);
    if (!force && sec === lastSec) return;
    lastSec = sec;
    timeA.textContent = fmt(t);
    timeB.textContent = fmt(d);
    seek.setAttribute('aria-valuemax', String(Math.round(d)));
    seek.setAttribute('aria-valuenow', String(sec));
    seek.setAttribute('aria-valuetext', T('gp_of', { a: fmt(t), b: fmt(d) }));
  }
  function paintProgress(t) {
    const d = dur(), p = d ? Math.max(0, Math.min(1, t / d)) : 0;
    fill.style.transform = 'scaleX(' + p.toFixed(4) + ')';
    knob.style.transform = 'translateX(' + (p * 100).toFixed(3) + '%)';
  }
  function cueIndex(t) {
    const cues = steps && steps[cur] ? steps[cur].cues : [];
    if (!cues.length) return -1;
    let i = 0;
    for (let k = 0; k < cues.length; k++) if (cues[k].s <= t + 0.12) i = k; else break;
    return i;   // before the first cue its line is already up; in a gap the last line stays
  }
  function showCap(force, at) {   // writes only when the line changes (the caption box is a fixed-size, contained box)
    if (mode !== 'video') return;
    const i = cueIndex(at != null ? at : nowT());
    if (i === capIdx && !force) return;
    capIdx = i;
    const s = i >= 0 ? steps[cur].cues[i].en : '';
    if (capEl.textContent !== s) capEl.textContent = s;
    capEl.classList.toggle('is-long', s.length > 78);
  }
  /* the step's poster stands in for the picture until the video shows a frame */
  function showPoster(st) {
    const src = st && st.poster ? asset(st.poster) : '';
    if (!src) { poster.hidden = true; return; }
    if (poster.getAttribute('src') !== src) poster.src = src;
    poster.hidden = false;
    poster.classList.remove('is-off');
  }
  function posterOff() { if (mode === 'video') poster.classList.add('is-off'); }
  function primeImg(name) {   // fetch + decode a poster ahead, so showing it later costs nothing
    if (!name || primed[name]) return;
    const im = new Image();
    im.decoding = 'async';
    im.src = asset(name);
    primed[name] = im;
    if (im.decode) im.decode().catch(() => {});
  }

  /* While playing, the progress bar is a compositor animation (no main-thread work per frame - on a 4x throttled
     CPU per-frame style writes cost ~5 ms a frame); it is re-synced on timeupdate, and the caption line changes on
     a timer set to the next cue boundary. Browsers without element.animate get a rAF loop. */
  let anims = [], runT0 = 0, runAt = 0, capTimer = 0;
  function stopRun() {
    if (anims.length) { anims.forEach((a) => a.cancel()); anims = []; }
    clearTimeout(capTimer); capTimer = 0;
    cancelAnimationFrame(raf); raf = 0;
  }
  function schedCap() {
    clearTimeout(capTimer); capTimer = 0;
    showCap(false);
    const st = steps && steps[cur];
    if (!st || video.paused || video.ended) return;
    const t = video.currentTime || 0, nx = st.cues.find((c) => c.s - 0.12 > t + 0.01);
    if (nx) capTimer = setTimeout(schedCap, Math.max(40, ((nx.s - 0.12 - t) * 1000) / (video.playbackRate || 1) + 15));
  }
  function tick() {   // fallback only
    raf = 0;
    if (!isOpen() || document.hidden || video.paused || video.ended) return;
    if (!dragging) paintProgress(video.currentTime || 0);
    raf = requestAnimationFrame(tick);
  }
  function startRun() {
    stopRun();
    if (mode !== 'video' || want || dragging || video.paused || video.ended || !isOpen()) return;
    const d = dur(), t = video.currentTime || 0, rate = video.playbackRate || 1;
    paintProgress(t);
    schedCap();
    if (!d || t >= d) return;
    if (typeof fill.animate !== 'function') { raf = requestAnimationFrame(tick); return; }
    const p = t / d, o = { duration: ((d - t) * 1000) / rate, easing: 'linear', fill: 'forwards' };
    anims = [
      fill.animate([{ transform: 'scaleX(' + p.toFixed(4) + ')' }, { transform: 'scaleX(1)' }], o),
      knob.animate([{ transform: 'translateX(' + (p * 100).toFixed(3) + '%)' }, { transform: 'translateX(100%)' }], o),
    ];
    runT0 = t; runAt = performance.now();
  }
  function onTime() {
    seekAria(false);
    if (video.paused) { sync(); return; }
    if (Math.abs((video.currentTime || 0) - stallT) >= 0.05) armStall();
    showCap(false);
    if (anims.length) {   // drifted (a stall, a slow decoder)? start the animation again from the real time
      const want2 = runT0 + ((performance.now() - runAt) / 1000) * (video.playbackRate || 1);
      if (Math.abs(want2 - (video.currentTime || 0)) > 0.25) startRun();
    }
  }
  function sync() {   // one repaint for paused / seeked / step changes
    paintProgress(nowT());
    showCap(true);
    seekAria(true);
  }

  function showIdle(on) {   // the controls fade after 2.6 s of playback without a pointer move - never while loading
    clearTimeout(idleTimer);
    flag('is-idle', false);
    if (on && !want && !video.paused && !video.ended) idleTimer = setTimeout(() => { if (!video.paused && !dragging && !stage.classList.contains('is-wait')) flag('is-idle', true); }, 2600);
  }
  /* A video that "plays" but never moves (a silent decoder failure in some in-app browsers, or no data for 20 s)
     gets the same fallback as an error, instead of a spinner for ever; any progress re-arms it. */
  let stallTimer = 0, stallT = -1;
  function armStall() {
    clearTimeout(stallTimer);
    stallT = video.currentTime || 0;
    stallTimer = setTimeout(() => {
      if (mode === 'video' && !want && wantPlay && !video.paused && !video.ended && !document.hidden && Math.abs((video.currentTime || 0) - stallT) < 0.05) fail();
    }, 20000);
  }
  function clearStall() { clearTimeout(stallTimer); stallTimer = 0; }

  // the chips on offer: the steps with a video; with no step list at all (it failed), every step's written version
  const chipSet = () => (steps ? avail() : (mode === 'text' ? [1, 2, 3, 4] : []));
  function setChips() {   // writes only - the row is scrolled by chipIntoView, where the layout is fresh anyway
    const a = chipSet();
    chips.forEach((b) => {
      const n = Number(b.dataset.step);
      b.hidden = !a.includes(n);
      b.classList.toggle('is-on', n === cur);
      b.classList.toggle('is-done', done.has(n));
      if (n === cur) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
    });
  }
  function chipIntoView(smooth) {   // phones only (wide screens share the row, it never scrolls); the row only, never the page
    if (!MQ_ROW || !MQ_ROW.matches) return;
    const on = chips.find((b) => b.classList.contains('is-on') && !b.hidden);
    if (!on || chipsBox.scrollWidth <= chipsBox.clientWidth + 1) return;
    const l = on.offsetLeft - chipsBox.offsetLeft, r = l + on.offsetWidth;
    if (l < chipsBox.scrollLeft || r > chipsBox.scrollLeft + chipsBox.clientWidth) {
      const left = Math.max(0, l - 12);
      if (smooth && !reduced()) chipsBox.scrollTo({ left, behavior: 'smooth' }); else chipsBox.scrollLeft = left;
    }
  }
  function chipSoon() { if (isOpen() && !hold && MQ_ROW && MQ_ROW.matches) requestAnimationFrame(() => { if (isOpen()) chipIntoView(true); }); }
  function nextStep() { return chipSet().find((n) => n > cur) || 0; }
  function setHead() {
    subEl.textContent = cur ? T('gp_step', { n: cur }) + ' · ' + stepTitle(cur) : '';
    const url = (steps && steps[cur] && steps[cur].url) || DEFAULT_URL[cur] || '';
    if (url) openA.href = url;
    openA.classList.toggle('is-off', !url);   // kept in the row (no shift), just not shown
    if (url) openA.removeAttribute('aria-hidden'); else openA.setAttribute('aria-hidden', 'true');
    openA.tabIndex = url ? 0 : -1;
    const nx = nextStep();
    endNext.dataset.act = nx ? 'next' : 'start';
    endKey.textContent = T(nx ? 'th_next' : 'th_start');
    endTitle.textContent = nx ? stepTitle(nx) : '';
    endTitle.hidden = !nx;
  }

  /* ------------------------------------------------------------- track */
  function setTrack() {
    if (track) { track.remove(); track = null; }
    const st = steps && steps[cur];
    if (!st || !st.vtt || mode !== 'video') return;
    track = document.createElement('track');
    track.kind = 'subtitles';
    track.srclang = 'en';
    track.label = 'English';
    track.src = asset(st.vtt);
    video.appendChild(track);
    trackMode(!!video.webkitDisplayingFullscreen);
  }
  function trackMode(native) {   // our own caption line sits under the video; the track is drawn only by the native (iPhone) player
    if (!track || !track.track) return;
    try { track.track.mode = native ? 'showing' : 'disabled'; } catch (e) { /* ignore */ }
  }

  /* -------------------------------------------------------------- steps */
  function teardown(swap) {   // swap: a new src follows at once - its load algorithm resets the element, no load() here
    stopRun();
    clearStall();
    wantPlay = false;
    pendingT = null;
    vidOf = 0;
    if (track) { track.remove(); track = null; }
    if (video.getAttribute('src')) {
      video.pause();
      if (!swap) { video.removeAttribute('src'); try { video.load(); } catch (e) { /* ignore */ } }
    }
  }
  function goStep(n, o) {
    o = o || {};
    const st = steps && steps[n];
    const pick = st ? pickSrc(st, false) : null;
    const same = !!(st && !want && vidOf === n && mode === 'video' && video.getAttribute('src') === asset(pick.name));
    cur = n;
    capIdx = -2; lastSec = -1;
    endBox.hidden = true;
    flag('is-ended', false);
    if (!st) { want = null; showText(n, steps ? 'none' : 'fail'); setHead(); setChips(); chipSoon(); return; }
    mode = 'video';
    slide.hidden = true; video.hidden = false;
    flag('is-fail', false); flag('is-card', false);
    setHead(); setChips(); chipSoon();
    let t = o.t === 'key' ? st.key : Number(o.t) || 0;
    t = Math.max(0, Math.min(t, (st.dur || 1e9) - 0.5));
    const play = !!o.play;
    if (same) {   // already loaded (e.g. "Watch how" on the step that is on screen): just seek
      seekTo(t, true);
      if (play) doPlay();
      else { flag('is-wait', false); doPause(); }
      setPlayLabel();
      showIdle(false);
      return;
    }
    /* a new step: what the visitor sees changes now - poster (decoded ahead), caption, times, chips - and the
       <video> is switched after the next frame (or once the open animation has finished), so neither waits for it */
    stopRun(); clearStall();
    wantPlay = false;
    want = { n, t, play, auto: !!o.auto, pick };
    showPoster(st);
    paintProgress(t);
    showCap(true, t);
    seekAria(true);
    flag('is-paused', !play); flag('is-playing', false); flag('is-wait', false); flag('is-idle', false);
    setPlayLabel();
    clearTimeout(idleTimer);
    if (!hold) afterFrame(attach);
  }
  function attach() {   // the step on screen gets its video
    const w = want;
    if (!w) return;
    want = null;
    const st = steps && steps[w.n];
    if (!st || !isOpen() || closing || cur !== w.n || mode !== 'video') return;
    teardown(true);
    triedAlt = false;
    if (st.poster) video.poster = asset(st.poster); else video.removeAttribute('poster');
    video.setAttribute('aria-label', T('gp_step', { n: w.n }) + ' · ' + stepTitle(w.n));
    video.preload = w.play || w.t ? 'auto' : (w.auto ? 'none' : 'metadata');
    video.dataset.q = w.pick.q;
    video.src = asset(w.pick.name);
    vidOf = w.n;
    setTrack();
    pendingT = w.t > 0 ? w.t : null;
    if (w.play) doPlay();
    else { flag('is-wait', false); flag('is-paused', true); }
    setPlayLabel();
  }
  function showText(n, why) {   // why: 'fail' (the video cannot play: its poster stays behind) | 'none' (no video for it)
    mode = 'text';
    teardown();
    video.hidden = true;
    flag('is-fail', true); flag('is-paused', false); flag('is-playing', false); flag('is-wait', false);
    const st = steps && steps[n];
    const withPoster = !!(st && st.poster && why === 'fail');
    poster.hidden = !withPoster;
    poster.classList.remove('is-off');
    flag('is-card', !withPoster);
    if (withPoster && poster.getAttribute('src') !== asset(st.poster)) poster.src = asset(st.poster);
    slide.querySelector('.gp-slide__n').textContent = String(n);
    slide.querySelector('.gp-slide__t').textContent = stepTitle(n);
    textList.textContent = '';
    const lines = st && st.cues.length ? st.cues.map((c) => c.en) : (TEXT_STEPS[n] || []);
    lines.forEach((s) => { const li = document.createElement('li'); li.textContent = s; textList.appendChild(li); });
    slide.hidden = false;
    slide.scrollTop = 0;
    capEl.textContent = T(why === 'fail' ? 'gp_fail' : 'gp_text');
    capEl.classList.remove('is-long');
  }
  function fail() {   // this rendition cannot play: try the other one once, then the written steps
    if (mode !== 'video' || want || !video.getAttribute('src')) return;
    const st = steps && steps[cur];
    if (!st) return;
    if (!triedAlt) {
      const alt = pickSrc(st, true);
      triedAlt = true;
      if (alt && alt.q !== video.dataset.q) {
        const t = video.currentTime || pendingT || 0, play = wantPlay;
        video.dataset.q = alt.q;
        video.src = asset(alt.name);
        setTrack();
        pendingT = t > 0 ? t : null;
        if (play) doPlay();
        return;
      }
    }
    showText(cur, 'fail');
  }

  let playSeq = 0;
  function doPlay() {
    if (mode !== 'video') return;
    if (want) { want.play = true; attach(); return; }   // pressed before the video was switched in: it comes now
    wantPlay = true;
    if (video.ended || (dur() && video.currentTime >= dur() - 0.05)) video.currentTime = 0;
    endBox.hidden = true; flag('is-ended', false);
    if (video.preload !== 'auto') video.preload = 'auto';
    if (video.readyState < 3) flag('is-wait', true);
    const seq = ++playSeq;
    const p = video.play();
    if (p && p.catch) p.catch((e) => {
      // AbortError: a new src or a pause came first; NotSupportedError: the 'error' handler takes over
      if (seq !== playSeq || (e && (e.name === 'AbortError' || e.name === 'NotSupportedError'))) return;
      wantPlay = false; flag('is-wait', false); flag('is-paused', true); setPlayLabel();   // refused: the play button stays
    });
  }
  function doPause() {
    wantPlay = false;
    if (want) { want.play = false; flag('is-paused', true); setPlayLabel(); return; }
    video.pause();
  }
  const toggle = () => (want ? (want.play ? doPause() : doPlay()) : video.paused || video.ended ? doPlay() : doPause());
  function seekTo(t, final) {
    const d = dur();
    t = Math.max(0, Math.min(d ? d - 0.04 : 0, t));
    if (want) want.t = t;
    else if (video.readyState >= 1) {
      if (!final && typeof video.fastSeek === 'function' && dragging) video.fastSeek(t); else video.currentTime = t;
    } else pendingT = t;
    paintProgress(t);
    if (video.ended || !endBox.hidden) { endBox.hidden = true; flag('is-ended', false); }
    showCap(!!final, t);
    if (final) seekAria(true);
  }

  /* ---------------------------------------------------------- fullscreen */
  function canFs() {
    return !!((wrap.requestFullscreen && document.fullscreenEnabled) || (wrap.webkitRequestFullscreen && document.webkitFullscreenEnabled)
      || typeof video.webkitEnterFullscreen === 'function');
  }
  function toggleFs() {
    if (fsEl()) {
      const x = document.exitFullscreen || document.webkitExitFullscreen;
      if (x) { const p = x.call(document); if (p && p.catch) p.catch(() => {}); }
      return;
    }
    if (wrap.requestFullscreen && document.fullscreenEnabled) {   // the picture + the caption line
      const p = wrap.requestFullscreen({ navigationUI: 'hide' });
      if (p && p.catch) p.catch(() => {});
    } else if (wrap.webkitRequestFullscreen && document.webkitFullscreenEnabled) {
      wrap.webkitRequestFullscreen();
    } else if (typeof video.webkitEnterFullscreen === 'function' && mode === 'video') {   // iPhone: the native player + the VTT
      if (want) attach();   // the native player needs the video itself
      trackMode(true);
      try { video.webkitEnterFullscreen(); } catch (e) {
        video.addEventListener('loadedmetadata', () => { try { video.webkitEnterFullscreen(); } catch (e2) { /* ignore */ } }, { once: true });
        doPlay();
      }
    }
  }
  function onFsChange() {
    wrap.classList.toggle('is-fs', fsEl() === wrap);
    setFsLabel();
    showIdle(true);
  }

  /* ------------------------------------------------- the page behind it */
  /* The page's endless animations stop while the theatre is open (they would take the video's frames on a slow
     phone) and carry on when it closes. Through the Web Animations API this costs ~1 ms; the stylesheet rule it
     replaces (animation-play-state on every element) restyled the whole page: ~40-75 ms with a 4x throttle. */
  function pausePage() {
    document.documentElement.classList.add('gp-lock');   // a marker only (no rule may use it as "html.gp-lock *")
    if (held.length || typeof document.getAnimations !== 'function') return;
    const toasts = document.querySelector('.toasts');
    try {
      for (const a of document.getAnimations()) {
        if (a.playState !== 'running') continue;
        const el = a.effect && a.effect.target;
        if (!el || el === dlg || dlg.contains(el) || (toasts && toasts.contains(el))) continue;
        const tm = a.effect.getTiming ? a.effect.getTiming() : null;
        if (!tm || tm.iterations !== Infinity) continue;   // a one-off (an entrance, a ripple) just finishes
        a.pause();
        held.push(a);
      }
    } catch (e) { /* ignore */ }
  }
  function resumePage() {
    document.documentElement.classList.remove('gp-lock');
    const h = held.splice(0);
    for (const a of h) { try { if (a.playState === 'paused') a.play(); } catch (e) { /* ignore */ } }
  }

  /* ---------------------------------------------------------------- build */
  function build() {
    dlg = document.createElement('dialog');
    dlg.className = 'th gp';
    dlg.id = 'theatre';
    dlg.lang = 'en';
    dlg.tabIndex = -1;   // focus lands on the dialog itself: no focus ring on a control after a tap; Tab reaches them all
    dlg.setAttribute('aria-labelledby', 'gpTitle');
    dlg.innerHTML = SHELL;
    // the title's symbol: the page's animated Prepare symbol (index.html <template id="symTpl">, styles.css layer 7),
    // cloned - never written as markup here. A page without it keeps the play badge.
    const symTpl = document.getElementById('symTpl');
    const sym = symTpl && symTpl.content ? symTpl.content.querySelector('.sym--prep') : null;
    if (sym) {
      const s = sym.cloneNode(true), badge = dlg.querySelector('.gp__badge');
      s.classList.add('sym--lg');
      badge.textContent = '';
      badge.appendChild(s);
      badge.classList.add('has-sym');
    }
    document.body.appendChild(dlg);
    const q = (s) => dlg.querySelector(s);
    stage = q('.gp__stage'); wrap = q('.gp__wrap'); video = q('.gp-video'); poster = q('.gp-poster'); slide = q('.gp-slide');
    capEl = q('.gp-cap'); subEl = q('.gp__sub'); chipsBox = q('.gp__chips'); chips = [...dlg.querySelectorAll('.gp-chip')];
    textList = q('.gp-steps'); openA = q('.gp-open'); endBox = q('.gp-end'); endNext = q('.gp-end__next'); endKey = q('.gp-end__k');
    endTitle = q('.gp-end__t'); seek = q('.gp-seek'); fill = q('.gp-seek__fill'); knob = q('.gp-seek__knob');
    timeA = q('.gp-time__a'); timeB = q('.gp-time__b'); playIc = q('.gp-ic--play'); fsBtn = q('.gp-ic--fs');
    video.muted = true; video.defaultMuted = true;   // the recordings are silent: muted playback is never blocked
    if (!canFs()) fsBtn.hidden = true;
    labels();

    // while a step's video is not switched in yet (want), the element may still hold the previous one: its events are not ours
    const onV = (type, fn) => video.addEventListener(type, (e) => { if (!want) fn(e); });
    onV('play', () => { flag('is-paused', false); flag('is-playing', true); setPlayLabel(); showIdle(true); armStall(); });
    onV('playing', () => { flag('is-wait', false); posterOff(); startRun(); showIdle(true); });
    onV('pause', () => { stopRun(); clearStall(); flag('is-paused', !video.ended); flag('is-playing', false); flag('is-wait', false); flag('is-idle', false); setPlayLabel(); sync(); });
    onV('waiting', () => { stopRun(); paintProgress(video.currentTime || 0); if (wantPlay) flag('is-wait', true); });
    onV('canplay', () => { if (!wantPlay || !video.paused) flag('is-wait', false); });
    onV('seeking', () => { if (anims.length) { stopRun(); paintProgress(video.currentTime || 0); } });
    onV('seeked', () => { if (video.readyState >= 2) posterOff(); if (video.paused) sync(); else startRun(); });
    onV('ratechange', () => { if (!video.paused) startRun(); });
    onV('timeupdate', onTime);
    onV('loadedmetadata', () => {
      if (pendingT != null) { const t = pendingT; pendingT = null; try { video.currentTime = t; } catch (e) { /* ignore */ } }
      seekAria(true);
    });
    onV('ended', () => {
      wantPlay = false;
      done.add(cur);
      setChips();
      flag('is-ended', true); flag('is-paused', false); flag('is-playing', false); flag('is-idle', false);
      paintProgress(dur());
      setHead();
      endBox.hidden = false;
      if (dlg.contains(document.activeElement)) endNext.focus({ preventScroll: true });
    });
    onV('error', fail);
    video.addEventListener('webkitbeginfullscreen', () => trackMode(true));
    video.addEventListener('webkitendfullscreen', () => trackMode(false));
    poster.addEventListener('error', () => { poster.hidden = true; flag('is-card', true); });
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);

    dlg.addEventListener('click', (e) => {
      if (closing) return;
      if (e.target === dlg) { close(); return; }   // the backdrop
      const chip = e.target.closest('.gp-chip');
      if (chip) { goStep(Number(chip.dataset.step), { play: true }); return; }
      const b = e.target.closest('[data-act]');
      if (b) {
        const act = b.dataset.act;
        if (act === 'close') close();
        else if (act === 'play') toggle();
        else if (act === 'replay') { seekTo(0, true); doPlay(); }
        else if (act === 'next') { const nx = nextStep(); if (nx) goStep(nx, { play: true }); }
        else if (act === 'start') close(opt.onStart);   // the field is focused once the page is no longer inert
        else if (act === 'fs') toggleFs();
        return;
      }
      if (mode === 'video' && (e.target === video || e.target === stage)) {   // the picture itself
        if (lastPointer === 'mouse') toggle();
        else if (want || video.paused || video.ended) { if (!want || !want.play) doPlay(); }
        else if (stage.classList.contains('is-idle')) showIdle(true);
        else { clearTimeout(idleTimer); flag('is-idle', true); }
      }
    });
    stage.addEventListener('dblclick', (e) => { if (lastPointer === 'mouse' && (e.target === video || e.target === stage)) toggleFs(); });
    stage.addEventListener('pointerdown', (e) => { lastPointer = e.pointerType || 'mouse'; if (lastPointer === 'mouse') showIdle(true); }, { passive: true });
    stage.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') showIdle(true); }, { passive: true });
    stage.addEventListener('focusin', () => showIdle(true));

    /* scrub: pointer drag + keyboard on the slider */
    let rect = null, wasPlaying = false, pendingX = null, seekRaf = 0;
    const tAt = (x) => { const p = rect.width ? (x - rect.left) / rect.width : 0; return Math.max(0, Math.min(1, p)) * dur(); };
    seek.addEventListener('pointerdown', (e) => {
      if (closing || mode !== 'video' || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      rect = seek.getBoundingClientRect();   // measured once per drag; the moves only write
      dragging = true; wasPlaying = want ? want.play : !video.paused && !video.ended;
      flag('is-drag', true);
      try { seek.setPointerCapture(e.pointerId); } catch (e2) { /* ignore */ }
      if (wasPlaying) { if (want) want.play = false; else video.pause(); }
      seekTo(tAt(e.clientX), false);
      seek.focus({ preventScroll: true });
    });
    seek.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      pendingX = e.clientX;
      if (!seekRaf) seekRaf = requestAnimationFrame(() => { seekRaf = 0; if (pendingX != null && dragging) seekTo(tAt(pendingX), false); });
    });
    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      flag('is-drag', false);
      seekTo(tAt(e.clientX), true);
      if (wasPlaying) doPlay();
      showIdle(true);
    };
    seek.addEventListener('pointerup', endDrag);
    seek.addEventListener('pointercancel', endDrag);
    seek.addEventListener('keydown', (e) => {
      if (mode !== 'video') return;
      const t = nowT(), d = dur();
      const to = { ArrowRight: t + 5, ArrowUp: t + 5, ArrowLeft: t - 5, ArrowDown: t - 5, PageUp: t + 10, PageDown: t - 10, Home: 0, End: d }[e.key];
      if (to === undefined) return;
      e.preventDefault(); e.stopPropagation();
      seekTo(to, true);
    });

    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });   // Esc
    dlg.addEventListener('close', () => { if (live && !isOpen()) { quiet(); finishClose(); } });   // closed by the browser itself
    dlg.addEventListener('keydown', (e) => {
      if (closing || mode !== 'video' || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.target.closest('a, input, textarea, .gp-seek')) return;
      const onBtn = !!e.target.closest('button');
      if ((e.key === ' ' && !onBtn) || (e.key === 'Enter' && e.target === dlg) || e.key === 'k' || e.key === 'K') { e.preventDefault(); toggle(); }
      else if (e.key === 'ArrowRight' && !e.target.closest('.gp__chips')) { e.preventDefault(); seekTo(nowT() + 5, true); }
      else if (e.key === 'ArrowLeft' && !e.target.closest('.gp__chips')) { e.preventDefault(); seekTo(nowT() - 5, true); }
      else if ((e.key === 'f' || e.key === 'F') && !fsBtn.hidden) { e.preventDefault(); toggleFs(); }
    });
    document.addEventListener('visibilitychange', () => {
      if (!isOpen() || mode !== 'video' || want) return;
      if (document.hidden && !video.paused) { resumeOnShow = true; doPause(); }
      else if (!document.hidden && resumeOnShow) { resumeOnShow = false; doPlay(); }
    });
  }
  /* built while the page is idle (guide.js comes on intent or idle), with the first step's poster decoded */
  function prebuild() {
    if (!dlg) build();
    loadManifest().then((s) => {
      if (s && !steps) steps = s;
      if (!steps || live) return;
      const st = steps[avail()[0]];
      if (st && st.poster && !lowData() && !poster.getAttribute('src')) {
        poster.src = asset(st.poster);
        if (poster.decode) poster.decode().catch(() => {});
      }
      idle(warmLayout, 1500);
    });
  }
  /* One invisible layout of the theatre while the page is idle: the first real open then finds its fonts instantiated
     and its text shaped (measured with a 4x throttle: the very first layout of the dialog 30-100 ms, a warm one ~6 ms).
     The open attribute is set directly - show() would run the dialog focusing steps and take the visitor's focus - and
     removed in the same task, so nothing can see it; .is-warm keeps it hidden, unfocusable and out of the a11y tree. */
  function warmLayout() {
    if (!dlg || live || isOpen()) return;
    const st = steps && steps[avail()[0]];
    if (st) { cur = st.n; setHead(); setChips(); capIdx = -2; mode = 'video'; showCap(true, 0); }
    dlg.classList.add('is-warm');
    dlg.setAttribute('open', '');
    try { dlg.getBoundingClientRect(); } finally { dlg.removeAttribute('open'); dlg.classList.remove('is-warm'); }
  }
  idle(prebuild, 2000);

  /* ------------------------------------------------------------ open / close */
  function fadeBackdrop(show, ms) {
    if (bdAnim) { bdAnim.cancel(); bdAnim = null; }
    if (!PSEUDO || !dlg.animate || !dlg.open) return;
    try {
      bdAnim = dlg.animate({ opacity: show ? [0, 1] : [1, 0] }, { duration: ms, easing: 'linear', fill: show ? 'none' : 'forwards', pseudoElement: '::backdrop' });
    } catch (e) { bdAnim = null; }
  }
  function animateIn(fromBox) {
    const ready = () => { hold = false; opening = null; afterOpen(); };
    if (!dlg.animate || reduced()) { chipIntoView(false); ready(); return; }
    const b = dlg.getBoundingClientRect();   // the open's one layout: every write is made by now
    chipIntoView(false);                    // reads that same layout, then only scrolls the chip row
    let kf, ms;
    if (fromBox && fromBox.width && b.width) {   // the theatre grows out of the button that opened it
      const s = Math.max(.12, Math.min(1, fromBox.width / b.width));
      const dx = (fromBox.left + fromBox.width / 2) - (b.left + b.width / 2), dy = (fromBox.top + fromBox.height / 2) - (b.top + b.height / 2);
      kf = [
        { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${s.toFixed(3)})`, opacity: 0 },
        { opacity: 1, offset: .4 },
        { transform: 'none', opacity: 1 },
      ];
      ms = 380;
    } else {
      kf = [{ transform: 'translateY(16px) scale(.96)', opacity: 0 }, { transform: 'none', opacity: 1 }];
      ms = 280;
    }
    const a = opening = dlg.animate(kf, { duration: ms, easing: 'cubic-bezier(.2, .9, .25, 1)' });
    fadeBackdrop(true, Math.min(ms, 260));
    const fin = () => { if (opening === a) ready(); };
    a.onfinish = () => setTimeout(fin, 0);   // finish events fire inside a frame: the video work gets a task of its own
    setTimeout(fin, ms + 150);   // no frames (a hidden tab): the video must not wait for ever
  }
  function afterOpen() {
    if (!isOpen() || closing) return;
    if (want) attach();
    idle(() => avail().forEach((k) => primeImg(steps[k].poster)), 1500);   // the other chips' posters, for an instant switch
  }
  function quiet() {   // everything stops; the picture stays as it is
    if (mode === 'video' && cur) { memo.n = cur; memo.t = video.ended ? 0 : nowT(); }
    want = null; hold = false;
    stopRun(); clearStall(); clearTimeout(idleTimer);
    resumeOnShow = false; wantPlay = false;
    if (video.getAttribute('src') && !video.paused) video.pause();
  }
  let afterClose = null;
  function close(then) {
    if (typeof then === 'function') afterClose = then;
    if (!dlg || closing || !isOpen()) return;
    const inFs = !!fsEl();
    if (inFs) { const x = document.exitFullscreen || document.webkitExitFullscreen; try { const p = x && x.call(document); if (p && p.catch) p.catch(() => {}); } catch (e) { /* ignore */ } }
    quiet();
    let a = null;
    if (!inFs && dlg.animate && dlg.open && !reduced()) {
      if (opening) {   // closed while still growing: shrink back the same way
        a = opening; opening = null;
        a.effect.updateTiming({ fill: 'both' });
        a.reverse();
        if (bdAnim) { bdAnim.effect.updateTiming({ fill: 'both' }); bdAnim.reverse(); }
      } else {
        a = dlg.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(10px) scale(.97)' }],
          { duration: 180, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' });
        fadeBackdrop(false, 180);
      }
    }
    if (opening) { opening.cancel(); opening = null; }
    if (!a) { finishClose(); return; }
    closing = a;
    const fin = () => { if (closing === a) finishClose(); };
    a.onfinish = () => setTimeout(fin, 0);   // the page's restyle (no longer inert) in its own task, not inside a frame
    setTimeout(fin, 500);
  }
  function finishClose() {
    const a = closing;
    closing = null; live = false; hold = false; want = null;
    if (dlg.open || dlg.hasAttribute('open')) {
      if (typeof dlg.close === 'function' && dlg.open) dlg.close(); else dlg.removeAttribute('open');
    }
    if (a) a.cancel();
    if (opening) { opening.cancel(); opening = null; }
    if (bdAnim) { bdAnim.cancel(); bdAnim = null; }
    const sh = document.querySelector('.gp-shade');
    if (sh) sh.remove();
    document.documentElement.classList.remove('gp-lock');
    /* one job per frame: this one restyles the page (it is no longer inert), the next resumes its animations
       (CSSAnimation.play() forces a style update, so it must not share this task), the one after lets the video go */
    afterFrame(() => {
      if (isOpen()) return;
      resumePage();
      afterFrame(() => { if (!isOpen()) teardown(); });
    });
    const then = afterClose;
    afterClose = null;
    if (then) then();
  }

  window.GuideTheatre = {
    open(o) {
      if (closing) finishClose();   // reopened during the close animation
      opt = o || {};
      if (!dlg) build();
      const from = opt.from && opt.from.dataset ? opt.from : null;
      let n = Number(opt.step);
      if (!(n >= 1 && n <= 4)) n = (from && Number(from.dataset.guideStep)) || ((Number(opt.chapter) || 0) + 1);
      n = Math.max(1, Math.min(4, Math.round(n) || 1));
      // start time: o.time, or o.t when it is not app.js's translate function, or the opener's data-guide-t
      const okT = (v) => v === 'key' || (v !== '' && v != null && typeof v !== 'function' && isFinite(Number(v)));
      let t = okT(opt.time) ? opt.time : okT(opt.t) ? opt.t : (from && okT(from.dataset.guideT) ? from.dataset.guideT : null);
      const auto = !!opt.auto;
      const wasOpen = isOpen();
      // measured before anything is written, while the page's layout is clean: costs nothing
      const fromBox = !wasOpen && from && from.getBoundingClientRect && dlg.animate && !reduced() ? from.getBoundingClientRect() : null;
      if (t == null && memo.n === n && memo.t > 1) t = memo.t;   // reopened on the same step: carry on where it was
      memo.n = 0;
      const asked = opt.step != null || !!(from && from.dataset.guideStep) || !!Number(opt.chapter);
      const go = () => {
        const a = avail();
        if (steps && !steps[n] && a.length && !asked) n = a[0];   // a plain "watch the guide": the first step that has a video
        goStep(n, { t, play: !auto, auto });
      };
      if (!wasOpen) {
        live = true;
        hold = true;
        pausePage();
        if (steps) go();
        else {   // the step list is still on its way: the frame, the chip row and a spinner
          want = null; cur = n; mode = 'video';
          slide.hidden = true; video.hidden = false; poster.classList.add('is-off');
          flag('is-fail', false); flag('is-card', false); flag('is-paused', false); flag('is-wait', true);
          capEl.textContent = '';
          setHead(); setChips();
        }
        if (typeof dlg.showModal === 'function') dlg.showModal();
        else {
          dlg.setAttribute('open', ''); dlg.classList.add('is-fallback');
          if (!document.querySelector('.gp-shade')) {
            const sh = document.createElement('div'); sh.className = 'gp-shade'; sh.addEventListener('click', close); document.body.appendChild(sh);
          }
        }
        dlg.focus({ preventScroll: true });   // showModal() put it on the close button
        animateIn(fromBox);
      } else if (steps) go();
      if (!steps) {
        loadManifest().then((s) => {
          steps = s;
          if (!isOpen() || closing) return;
          flag('is-wait', false);
          go();
          if (!dlg.contains(document.activeElement) || document.activeElement === dlg.querySelector('.gp__x')) dlg.focus({ preventScroll: true });
        });
      }
    },
    relang() { /* English only (owner, 23 Nov): nothing follows the site's language */ },
    isOpen,
    close,
  };
})();
