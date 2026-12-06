/* =========================================================================
   Motion layer — small and cheap by design (see the performance contract at
   the top of styles.css). Everything here moves by transform/opacity only.
   ========================================================================= */
(function () {
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce) return;

  /* 0. (Removed in round KS1, as on the 12-month site.) The aurora halo is switched off (styles.css LAYER 9: .halo
        display none), so its gate is gone too: it created a WebGL context 600 ms after load to look for a real GPU - the
        first context of a browser session took 107 ms of main thread on a laptop GPU (a long task after load) - and then
        ran a 75-frame probe, all for a layer that never shows. Bringing the halo back means bringing that gate back with
        it (keysite_work/backup_pre_port_2026-12-01/static/fx.js has it). */

  /* 1. A light that follows the cursor around the console's rim. The glow sits
        BEHIND the opaque console inside a 1px-padded frame, so only the rim
        shows it; moving it is a compositor transform, never a repaint. */
  var frame = document.getElementById('frame');
  var glow = frame && frame.querySelector('.frame__glow');
  if (frame && glow && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    var x = 0, y = 0, raf = 0, rect = null;
    var apply = function () { raf = 0; glow.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)'; };
    var measure = function () { rect = frame.getBoundingClientRect(); };
    frame.addEventListener('pointerenter', function () { measure(); frame.classList.add('lit'); });
    frame.addEventListener('pointermove', function (e) {
      if (!rect) measure();
      x = e.clientX - rect.left; y = e.clientY - rect.top;
      if (!raf) raf = requestAnimationFrame(apply);
    }, { passive: true });
    frame.addEventListener('pointerleave', function () { frame.classList.remove('lit'); });
    window.addEventListener('scroll', function () { rect = null; }, { passive: true });
    window.addEventListener('resize', function () { rect = null; });
  }

  /* 1b. Magnetic primary button: leans up to 6px (whole pixels) toward a nearby cursor. The pointer position is only stored on
         each move; the button is measured at most once per frame, inside that frame's rAF (a 120 Hz mouse used to
         force a layout read per event), and not at all while a modal covers the page (html.modal-open from app.js,
         html.gp-lock from guide.js): there is nothing to lean toward then. */
  var cta = document.getElementById('submitBtn');
  if (cta && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    var mraf = 0, mx = 0, my = 0, px = 0, py = 0;
    var root = document.documentElement.classList;
    var lean = function () {
      mraf = 0;
      if (root.contains('modal-open') || root.contains('gp-lock') || !cta.offsetParent) return;
      var r = cta.getBoundingClientRect();
      var dx = px - (r.left - mx + r.width / 2), dy = py - (r.top - my + r.height / 2);   // from the resting centre
      var near = Math.abs(dx) < r.width / 2 + 60 && Math.abs(dy) < r.height / 2 + 50;
      // whole pixels: text on a layer left at a fractional offset renders soft (the .25s transform transition of .btn
      // still glides between the steps, so the lean feels the same)
      var nx = near ? Math.round(Math.max(-6, Math.min(6, dx * 0.08))) : 0;
      var ny = near ? Math.round(Math.max(-4, Math.min(4, dy * 0.12))) : 0;
      if (nx === mx && ny === my) return;
      mx = nx; my = ny;
      cta.style.setProperty('--mx', mx + 'px'); cta.style.setProperty('--my', my + 'px');
    };
    document.addEventListener('pointermove', function (e) {
      px = e.clientX; py = e.clientY;
      if (!mraf && !root.contains('modal-open') && !root.contains('gp-lock')) mraf = requestAnimationFrame(lean);
    }, { passive: true });
  }

  /* 2. Click ripple on every button, from the exact press point. */
  document.addEventListener('pointerdown', function (e) {
    var b = e.target.closest && e.target.closest('.btn, .chip-btn');
    if (!b || b.disabled || e.button > 0) return;
    var r = b.getBoundingClientRect();
    var s = document.createElement('span');
    s.className = 'ripple';
    s.style.left = (e.clientX - r.left) + 'px';
    s.style.top = (e.clientY - r.top) + 'px';
    s.style.setProperty('--rs', (Math.hypot(r.width, r.height) / 8).toFixed(1));
    b.appendChild(s);
    var kill = function () { if (s.parentNode) s.parentNode.removeChild(s); };
    s.addEventListener('animationend', kill);
    setTimeout(kill, 900);
  }, { passive: true });

  /* 2b. The animated symbols (and the globe) rest while they are off-screen: .is-off pauses their parts
         (styles.css). A hidden tab already pauses them; IntersectionObserver costs nothing per frame. */
  if ('IntersectionObserver' in window) {
    /* A dialog's pause and resume (app.js bgPause, tools.js, guide.js: Web Animations API pause() / play()) take an
       animation's play state over from the stylesheet for good - in every engine - so .is-off alone no longer stopped
       one that a dialog had held (it kept turning off-screen after the first dialog). The observer therefore also tells
       the animations themselves: paused off-screen, played back in view - but not under a dialog, whose own resume
       plays what it held; once a dialog has closed and resumed, every watched symbol is set as the observer last saw it. */
    var covered = function () { var c = document.documentElement.classList; return !!document.querySelector('dialog[open]') || c.contains('modal-open') || c.contains('gp-lock'); };
    var sync = function (el, off) {
      if (!el.getAnimations || (!off && covered())) return;
      el.getAnimations({ subtree: true }).forEach(function (a) {
        try { if (off) { if (a.playState === 'running') a.pause(); } else if (a.playState === 'paused') a.play(); } catch (x) { /* ignore */ }
      });
    };
    var io = new IntersectionObserver(function (es) {
      es.forEach(function (e) { var off = !e.isIntersecting; e.target.classList.toggle('is-off', off); sync(e.target, off); });
    }, { rootMargin: '40px' });
    /* keysite: the order cards build their Queue / Processing symbols again whenever an order changes, so a symbol that
       left the page is let go of (unobserved) on the next watch - the observer never holds cards that are gone */
    var held = [];
    var one = function (el) {
      if (el._io) return;
      el._io = 1; io.observe(el); held.push(el);
      if (held.length > 40) held = held.filter(function (h) { if (h.isConnected) return true; io.unobserve(h); return false; });
    };
    var watch = function () { document.querySelectorAll('.sym, .globe').forEach(one); };
    watch();
    // the guide window's title symbol is cloned from #symTpl later: pick it up when a dialog opens
    document.addEventListener('click', function () { setTimeout(watch, 600); }, { passive: true });
    // symbols a script builds at any time (the cards' and Bulk's: app.js symMake), watched from the start
    window.symWatch = function (el) { if (el && el.nodeType === 1) one(el); };
    // a dialog closed ('close' does not bubble: caught on its way down): after the page's resume (a frame + a task)
    var resync = function (n) {
      if (document.querySelector('dialog[open]')) return;                   // another one: its own close comes here
      if (covered()) { if (n < 8) setTimeout(function () { resync(n + 1); }, 150); return; }
      document.querySelectorAll('.sym, .globe').forEach(function (el) { if (el._io) sync(el, el.classList.contains('is-off')); });
    };
    document.addEventListener('close', function () { setTimeout(function () { resync(0); }, 200); }, true);
  }

  /* 3. Optional licensed globe: set data-globe="globe.webm" on #langBtn (a
        transparent, licensed clip in static/) and it replaces the vector globe.
        Opt-in by attribute, so no request is made when there is no file. */
  var lb = document.getElementById('langBtn');
  var src = lb && lb.getAttribute('data-globe');
  if (src && /^[\w.-]+\.(webm|mp4)$/.test(src)) {
    var v = document.createElement('video');
    v.src = src; v.muted = true; v.loop = true; v.autoplay = true; v.playsInline = true;
    v.setAttribute('aria-hidden', 'true');
    lb.querySelector('.globe').appendChild(v); lb.classList.add('has-media');
  }
})();

/* 4. Smooth 60fps crystalline snowflake engine (toggled live via CHRISTMAS_MODE) */
(function () {
  var canvas = document.getElementById('snowCanvas');
  if (!canvas || typeof canvas.getContext !== 'function') return;
  var ctx = canvas.getContext('2d');
  if (!ctx) return;

  function buildCrystalSprite(variant, isLight) {
    var s = 64, c = document.createElement('canvas');
    c.width = s; c.height = s;
    var g = c.getContext('2d');
    if (!g) return c;
    var mid = s / 2;
    g.translate(mid, mid);
    g.lineCap = 'round';
    g.lineJoin = 'round';

    if (variant === 3) {
      var rg = g.createRadialGradient(0, 0, 0, 0, 0, 10);
      if (isLight) {
        rg.addColorStop(0, 'rgba(14,116,228,0.96)');
        rg.addColorStop(0.45, 'rgba(56,189,248,0.78)');
        rg.addColorStop(0.85, 'rgba(125,211,252,0.28)');
        rg.addColorStop(1, 'rgba(125,211,252,0)');
      } else {
        rg.addColorStop(0, 'rgba(125,211,252,0.98)');
        rg.addColorStop(0.45, 'rgba(56,189,248,0.72)');
        rg.addColorStop(0.85, 'rgba(14,165,233,0.22)');
        rg.addColorStop(1, 'rgba(14,165,233,0)');
      }
      g.fillStyle = rg;
      g.beginPath(); g.arc(0, 0, 10, 0, Math.PI * 2); g.fill();
      return c;
    }

    function traceArms() {
      var armLen = 23;
      for (var a = 0; a < 6; a++) {
        g.save();
        g.rotate((a * Math.PI) / 3);
        g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -armLen); g.stroke();

        var b1Y = -armLen * 0.42, b1Len = variant === 2 ? 6.5 : 5.5;
        g.beginPath();
        g.moveTo(-b1Len * 0.72, b1Y - b1Len * 0.72);
        g.lineTo(0, b1Y);
        g.lineTo(b1Len * 0.72, b1Y - b1Len * 0.72);
        g.stroke();

        var b2Y = -armLen * 0.73, b2Len = variant === 0 ? 5.2 : 4.2;
        g.beginPath();
        g.moveTo(-b2Len * 0.72, b2Y - b2Len * 0.72);
        g.lineTo(0, b2Y);
        g.lineTo(b2Len * 0.72, b2Y - b2Len * 0.72);
        g.stroke();

        if (variant === 1) {
          g.beginPath();
          g.moveTo(-2.6, -armLen + 2.6); g.lineTo(0, -armLen); g.lineTo(2.6, -armLen + 2.6);
          g.stroke();
        }
        g.restore();
      }
    }

    if (isLight) {
      g.shadowColor = 'rgba(37,99,235,0.52)';
      g.shadowBlur = 3.5;
      g.strokeStyle = 'rgba(14,116,228,0.96)';
      g.lineWidth = variant === 1 ? 2.15 : 2.35;
      traceArms();
    } else {
      g.shadowColor = 'rgba(56,189,248,0.72)';
      g.shadowBlur = 4.5;
      g.strokeStyle = 'rgba(103,212,255,0.96)';
      g.lineWidth = variant === 1 ? 2.05 : 2.25;
      traceArms();
    }

    g.fillStyle = isLight ? 'rgba(96,165,250,0.98)' : 'rgba(186,230,253,0.98)';
    g.beginPath(); g.arc(0, 0, 2.2, 0, Math.PI * 2); g.fill();
    return c;
  }

  var darkSprites = [0, 1, 2, 3].map(function (v) { return buildCrystalSprite(v, false); });
  var lightSprites = [0, 1, 2, 3].map(function (v) { return buildCrystalSprite(v, true); });

  var active = false, rafId = 0, flakes = [], lastTs = 0, w = 0, h = 0, dpr = 1;

  function makeFlake(staggerTop, index) {
    var depth = 0.2 + Math.random() * 0.8;
    var isSpeck = Math.random() < 0.36;
    var variant = isSpeck ? 3 : Math.floor(Math.random() * 3);
    var viewH = h || window.innerHeight || 800;
    // Always spawn strictly above the top edge so snowfall flows down cleanly on reload
    var startY = staggerTop
      ? (index % 4 === 0 ? -8 - Math.random() * 40 : -48 - Math.random() * Math.min(viewH * 0.75, 460))
      : -16 - Math.random() * 52;
    return {
      x: Math.random() * (w || window.innerWidth),
      y: startY,
      size: isSpeck ? 3.5 + depth * 4.5 : 8.5 + depth * 12.5,
      vy: 18 + depth * 34,
      vx: (Math.random() - 0.5) * 9 * depth,
      amp: 7 + depth * 15,
      freq: 0.4 + Math.random() * 0.65,
      phase: Math.random() * Math.PI * 2,
      rot: Math.random() * Math.PI * 2,
      vrot: isSpeck ? 0 : (Math.random() < 0.5 ? -1 : 1) * (0.28 + Math.random() * 0.65),
      alpha: isSpeck ? 0.38 + depth * 0.48 : 0.5 + depth * 0.44,
      variant: variant
    };
  }

  function resize() {
    w = window.innerWidth || document.documentElement.clientWidth;
    h = window.innerHeight || document.documentElement.clientHeight;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    var want = Math.min(72, Math.max(30, Math.round((w * h) / 24000)));
    while (flakes.length < want) flakes.push(makeFlake(true, flakes.length));
    if (flakes.length > want) flakes.length = want;
  }

  function tick(now) {
    if (!active) { rafId = 0; return; }
    if (!document.hidden) {
      var dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      var sec = now / 1000;
      var isLight = document.documentElement.dataset.theme === 'light';
      var sprites = isLight ? lightSprites : darkSprites;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      for (var i = 0; i < flakes.length; i++) {
        var f = flakes[i];
        f.y += f.vy * dt;
        f.x += (f.vx + Math.sin(sec * f.freq + f.phase) * f.amp) * dt;
        f.rot += f.vrot * dt;
        if (f.y > h + 24) { flakes[i] = makeFlake(false); continue; }
        if (f.x < -24) f.x = w + 20;
        else if (f.x > w + 24) f.x = -20;

        var edgeFade = 1;
        if (f.y < 28) edgeFade = Math.max(0, (f.y + 18) / 46);
        else if (f.y > h - 44) edgeFade = Math.max(0, (h + 16 - f.y) / 60);

        ctx.globalAlpha = f.alpha * edgeFade;
        var sp = sprites[f.variant];
        if (f.rot !== 0) {
          ctx.save();
          ctx.translate(f.x, f.y);
          ctx.rotate(f.rot);
          ctx.drawImage(sp, -f.size / 2, -f.size / 2, f.size, f.size);
          ctx.restore();
        } else {
          ctx.drawImage(sp, f.x - f.size / 2, f.y - f.size / 2, f.size, f.size);
        }
      }
      ctx.globalAlpha = 1;
    } else {
      lastTs = now;
    }
    rafId = requestAnimationFrame(tick);
  }

  window.addEventListener('resize', function () { if (active) resize(); }, { passive: true });
  document.addEventListener('visibilitychange', function () { lastTs = performance.now(); });

  window.setChristmasMode = function (on) {
    var next = !!on;
    document.documentElement.classList.toggle('is-xmas', next);
    if (next === active) return;
    active = next;
    canvas.classList.toggle('is-on', active);
    if (active) {
      flakes = [];
      resize();
      lastTs = performance.now();
      if (!rafId) rafId = requestAnimationFrame(tick);
    } else {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      ctx.globalAlpha = 1;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  };
  if (document.documentElement.dataset.xmas === '1') window.setChristmasMode(true);
})();
