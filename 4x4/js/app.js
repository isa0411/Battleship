/* ==========================================================================
   Морской бой на четверых — интерфейс, контроллер партии и эффекты
   ========================================================================== */
(function () {
  'use strict';

  const I18n = window.SBI18n;
  const Icons = window.SBIcons;
  function t(key, vars) { return I18n.t(key, vars); }
  function list(key) { return I18n.list(key); }
  function ico(name, cls) { return Icons.icon(name, cls); }
  function playerName(id) { return t('common.player', { n: id }); }

  const app = document.getElementById('app');
  const fxLayer = document.getElementById('fx-layer');
  const toastLayer = document.getElementById('toast-layer');
  const modalRoot = document.getElementById('modal-root');
  const bgCanvas = document.getElementById('sea-canvas');

  const SETTINGS_KEY = 'sb4_settings_v1';
  const STATS_KEY = 'sb4_stats_v1';
  const DEFAULT_SETTINGS = Object.freeze({ sound: true, music: true, vibration: true, speed: 'normal', lang: 'ru' });
  const SPEED_MULT = { fast: 0.6, normal: 1, slow: 1.5 };
  const AVATARS = Icons.AVATARS;
  const CARD_ORDER = [1, 2, 4, 3];
  const GRID = 10;
  // Хореография атаки: плавный зум карты защищающегося и пауза очереди под анимацию выстрела
  const ZOOM_IN_MS = 560;
  const ZOOM_OUT_MS = 440;
  const SHOT_SETTLE_MS = { miss: 900, hit: 1020, sunk: 1400 };

  function loadSettings() {
    const out = Object.assign({}, DEFAULT_SETTINGS);
    try {
      const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        if (typeof raw.sound === 'boolean') out.sound = raw.sound;
        if (typeof raw.music === 'boolean') out.music = raw.music;
        if (typeof raw.vibration === 'boolean') out.vibration = raw.vibration;
        if (SPEED_MULT[raw.speed]) out.speed = raw.speed;
        if (raw.lang === 'ru' || raw.lang === 'en') out.lang = raw.lang;
      }
    } catch (err) { /* повреждённые настройки — берём значения по умолчанию */ }
    return out;
  }

  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings)); } catch (err) { /* приватный режим */ }
  }

  function zeroStat(withWins) {
    return { games: 0, wins: withWins ? 0 : undefined, shots: 0, hits: 0, sunk: 0, bestStreak: 0 };
  }
  function defaultStats() {
    return {
      overall: { games: 0, shots: 0, hits: 0, sunk: 0, bestStreak: 0 },
      players: [0, 1, 2, 3].map(() => ({ games: 0, wins: 0, shots: 0, hits: 0, sunk: 0, bestStreak: 0 }))
    };
  }
  function loadStats() {
    const out = defaultStats();
    try {
      const raw = JSON.parse(localStorage.getItem(STATS_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        ['games', 'shots', 'hits', 'sunk', 'bestStreak'].forEach((k) => {
          const v = Number(raw.overall && raw.overall[k]);
          if (Number.isFinite(v) && v > 0) out.overall[k] = Math.floor(v);
        });
        if (Array.isArray(raw.players)) {
          for (let i = 0; i < 4; i++) {
            const src = raw.players[i];
            if (!src) continue;
            ['games', 'wins', 'shots', 'hits', 'sunk', 'bestStreak'].forEach((k) => {
              const v = Number(src[k]);
              if (Number.isFinite(v) && v > 0) out.players[i][k] = Math.floor(v);
            });
          }
        }
      }
    } catch (err) { /* игнорируем повреждённую статистику */ }
    return out;
  }
  function saveStats() {
    try { localStorage.setItem(STATS_KEY, JSON.stringify(state.stats)); } catch (err) { /* приватный режим */ }
  }

  const state = {
    settings: loadSettings(),
    stats: loadStats(),
    screen: 'menu',
    placements: null,
    placementPlayer: 1,
    placement: null,
    placementBusy: false,
    timer: null,
    handoff: null,
    lot: null,
    game: null,
    battle: null,
    modals: [],
    statsTab: 'overall',
    matchToken: 0,
    finished: false,
    bannerSeq: 0,
    bannerResolve: null,
    frameObserver: null,
    lastLang: null,
    debug: false,
    online: null,
    onlineUi: null,
    onlinePrefill: null
  };

  function sf() { return SPEED_MULT[state.settings.speed] || 1; }
  function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function pct(part, total) { return total > 0 ? Math.round((part / total) * 100) : 0; }
  function coordLabel(r, c) {
    const letters = state.settings.lang === 'ru' ? 'АБВГДЕЖЗИК' : 'ABCDEFGHIJ';
    return letters[c] + (r + 1);
  }
  /* Координатная сетка вокруг поля: буквы сверху, цифры слева */
  function coordsLayersHTML() {
    const letters = state.settings.lang === 'ru' ? 'АБВГДЕЖЗИК' : 'ABCDEFGHIJ';
    let top = '';
    for (let c = 0; c < GRID; c++) top += '<span>' + letters[c] + '</span>';
    let side = '';
    for (let r = 1; r <= GRID; r++) side += '<span>' + r + '</span>';
    return '<div class="bc-top" aria-hidden="true">' + top + '</div>' +
      '<div class="bc-left" aria-hidden="true">' + side + '</div>';
  }
  function boardWrapHTML(boardHtml, extraHtml) {
    return '<div class="board-wrap" data-board-wrap>' + boardHtml + coordsLayersHTML() + (extraHtml || '') + '</div>';
  }
  function shipName(len) { return t('common.ship' + len); }

  function SFX(name) {
    try {
      const fn = window.SBAudio && window.SBAudio[name];
      if (typeof fn === 'function') {
        const args = Array.prototype.slice.call(arguments, 1);
        return fn.apply(window.SBAudio, args);
      }
    } catch (err) { /* звук не должен ломать игру */ }
    return undefined;
  }
  function vibrate(pattern) {
    if (!state.settings.vibration) return;
    try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (err) { /* не поддерживается */ }
  }

  /* ========================================================================
     Таймер с паузами (модальные окна, подглядывание, фон, анимации)
     ======================================================================== */
  class Countdown {
    constructor(durationMs, handlers) {
      this.total = durationMs;
      this.remaining = durationMs;
      this.initialSec = Math.ceil(durationMs / 1000);
      this.handlers = handlers || {};
      this.pauses = new Set();
      this.running = false;
      this.signaled = false;
      this.lastSec = null;
      this.last = 0;
      this.raf = 0;
      this.loop = this.loop.bind(this);
      // Онлайн-режим: часы привязаны к дедлайну сервера и не зависят от локальных пауз
      this.absolute = false;
      this.ignorePauses = false;
      this.deadlinePerf = 0;
      this.releaseAt = 0;
    }
    /* Онлайн: привязать часы к абсолютному дедлайну (в шкале performance.now()) */
    anchorAbs(deadlinePerf, totalMs, releasePerf) {
      const now = performance.now();
      this.absolute = true;
      this.ignorePauses = true;
      this.total = Math.max(1, totalMs);
      this.initialSec = Math.ceil(this.total / 1000);
      this.deadlinePerf = deadlinePerf;
      this.releaseAt = releasePerf && releasePerf > now ? releasePerf : 0;
      this.remaining = Math.max(0, this.deadlinePerf - Math.max(now, this.releaseAt || 0));
      this.lastSec = null;
      this.last = now;
    }
    start() {
      if (this.running) return;
      this.running = true;
      this.last = performance.now();
      this.emit();
      this.raf = requestAnimationFrame(this.loop);
    }
    loop(now) {
      if (!this.running) return;
      const dt = Math.max(0, now - this.last);
      this.last = now;
      const canRun = this.ignorePauses || this.pauses.size === 0;
      if (canRun) {
        if (this.absolute) {
          const ref = Math.max(now, this.releaseAt || 0);
          this.remaining = Math.max(0, this.deadlinePerf - ref);
        } else if (this.remaining > 0) {
          this.remaining = Math.max(0, this.remaining - dt);
        }
        this.emit();
        if (this.remaining <= 0) {
          this.running = false;
          this.raf = 0;
          const cb = this.handlers.onTimeout;
          if (typeof cb === 'function') cb();
          return;
        }
      }
      this.raf = requestAnimationFrame(this.loop);
    }
    pause(reason) { if (this.ignorePauses) return; this.pauses.add(reason); }
    resume(reason) {
      if (this.pauses.delete(reason)) this.last = performance.now();
    }
    stop() {
      this.running = false;
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    refresh() { this.emit(); }
    emit() {
      const sec = Math.max(0, Math.ceil(this.remaining / 1000));
      const frac = this.total > 0 ? this.remaining / this.total : 0;
      if (typeof this.handlers.onTick === 'function') {
        this.handlers.onTick({ remaining: this.remaining, total: this.total, sec, frac });
      }
      if (this.remaining > 0 && !this.signaled && this.remaining <= 3000) {
        this.signaled = true;
        if (typeof this.handlers.onSignal === 'function') this.handlers.onSignal(sec);
      }
      if (sec !== this.lastSec) {
        const prev = this.lastSec;
        this.lastSec = sec;
        if (prev !== null && sec < this.initialSec && sec > 0 && typeof this.handlers.onSecond === 'function') {
          this.handlers.onSecond(sec);
        }
      }
    }
  }

  /* ========================================================================
     Тосты, баннеры, всплывающие подписи
     ======================================================================== */
  function showToast(text, kind, ms) {
    if (!toastLayer) return;
    while (toastLayer.children.length >= 3) toastLayer.removeChild(toastLayer.firstElementChild);
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = text;
    toastLayer.appendChild(el);
    const life = ms || 2500;
    setTimeout(() => {
      if (!el.isConnected) return;
      el.classList.add('out');
      setTimeout(() => { if (el.isConnected) el.remove(); }, 260);
    }, life);
  }

  function bannerLayer() { return document.getElementById('banner-layer'); }

  function cancelBanner(hard) {
    state.bannerSeq += 1;
    if (state.bannerTimer) { clearTimeout(state.bannerTimer); state.bannerTimer = null; }
    const resolver = state.bannerResolve;
    state.bannerResolve = null;
    if (resolver) resolver();
    const layer = bannerLayer();
    if (layer && hard) layer.innerHTML = '';
  }

  function showBanner(opts) {
    const layer = bannerLayer();
    if (!layer) return Promise.resolve();
    cancelBanner(false);
    const seq = state.bannerSeq;
    const wide = opts.wide ? ' wide' : '';
    const kind = opts.kind ? ' kind-' + opts.kind : '';
    layer.innerHTML = '<div class="banner' + kind + wide + '">' +
      (opts.icon ? '<span class="b-icon">' + ico(opts.icon) + '</span>' : '') +
      '<div class="banner-title">' + opts.title + '</div>' +
      (opts.sub ? '<div class="banner-sub">' + opts.sub + '</div>' : '') +
      '</div>';
    const el = layer.firstElementChild;
    const ms = Math.max(280, Math.round((opts.duration || 1400) * sf()));
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (state.bannerSeq !== seq) { resolve(); return; }
        state.bannerResolve = null;
        if (state.bannerTimer) { clearTimeout(state.bannerTimer); state.bannerTimer = null; }
        if (!el.isConnected) { resolve(); return; }
        el.classList.add('hide');
        setTimeout(() => { if (el.isConnected) el.remove(); resolve(); }, 260);
      };
      state.bannerResolve = finish;
      state.bannerTimer = setTimeout(finish, ms);
    });
  }

  /* ========================================================================
     Графические эффекты: ракета, взрыв, всплеск, тряска
     ======================================================================== */
  function clearFx() {
    if (fxLayer) fxLayer.innerHTML = '';
  }

  function floatText(text, x, y, kind, duration) {
    if (!fxLayer) return;
    const el = document.createElement('div');
    el.className = 'fx-float ' + (kind || 'hit');
    el.textContent = text;
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    el.style.setProperty('--dur', Math.round((duration || 1000) * sf()) + 'ms');
    fxLayer.appendChild(el);
    setTimeout(() => { if (el.isConnected) el.remove(); }, Math.round((duration || 1000) * sf()) + 260);
  }

  function fxRocketPoints(from, to) {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dist = Math.hypot(dx, dy) || 1;
    const up = (from.y > to.y ? -1 : 1);
    const cx = (from.x + to.x) / 2;
    const cy = (from.y + to.y) / 2 - Math.max(64, dist * 0.22) * up;
    return { p0: from, c: { x: cx, y: cy }, p1: to };
  }

  function bezierAt(p, tt) {
    const u = 1 - tt;
    return {
      x: u * u * p.p0.x + 2 * u * tt * p.c.x + tt * tt * p.p1.x,
      y: u * u * p.p0.y + 2 * u * tt * p.c.y + tt * tt * p.p1.y
    };
  }
  function bezierAngle(p, tt) {
    const u = 1 - tt;
    const dx = 2 * u * (p.c.x - p.p0.x) + 2 * tt * (p.p1.x - p.c.x);
    const dy = 2 * u * (p.c.y - p.p0.y) + 2 * tt * (p.p1.y - p.c.y);
    return Math.atan2(dy, dx) * 180 / Math.PI;
  }

  function rocketSvg() {
    return '<svg viewBox="0 0 132 48" aria-hidden="true">' +
      '<defs>' +
        '<linearGradient id="rkBody" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6fafb"/><stop offset=".26" stop-color="#bdc9ce"/><stop offset=".56" stop-color="#7f8f97"/><stop offset=".84" stop-color="#4b5a63"/><stop offset="1" stop-color="#27333b"/></linearGradient>' +
        '<linearGradient id="rkNose" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".34" stop-color="#c8d3d7"/><stop offset=".72" stop-color="#77868e"/><stop offset="1" stop-color="#2a363f"/></linearGradient>' +
        '<linearGradient id="rkFin" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2c3841"/><stop offset=".55" stop-color="#95a5ac"/><stop offset="1" stop-color="#55656e"/></linearGradient>' +
        '<linearGradient id="rkFlameO" x1="1" y1="0" x2="0" y2="0"><stop offset="0" stop-color="#fff5c8"/><stop offset=".24" stop-color="#ffc552"/><stop offset=".62" stop-color="#ff7c20"/><stop offset="1" stop-color="rgba(255,60,10,0)"/></linearGradient>' +
        '<linearGradient id="rkFlameI" x1="1" y1="0" x2="0" y2="0"><stop offset="0" stop-color="#ffffff"/><stop offset=".5" stop-color="#ffe78e"/><stop offset="1" stop-color="rgba(255,170,40,0)"/></linearGradient>' +
        '<radialGradient id="rkGlow" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="rgba(255,195,90,.9)"/><stop offset=".55" stop-color="rgba(255,125,35,.34)"/><stop offset="1" stop-color="rgba(255,90,20,0)"/></radialGradient>' +
      '</defs>' +
      '<ellipse cx="24" cy="24" rx="26" ry="13" fill="url(#rkGlow)" opacity=".8"/>' +
      '<g class="rk-flame-o"><path d="M47 24 C39 15.5 27 11.5 2 24 C27 36.5 39 32.5 47 24 Z" fill="url(#rkFlameO)"/></g>' +
      '<g class="rk-flame-i"><path d="M47 24 C41 19 34 17.2 17 24 C34 30.8 41 29 47 24 Z" fill="url(#rkFlameI)"/></g>' +
      '<path d="M53 16.2 L43 4.8 L38.4 6.4 L46 17.2 Z" fill="url(#rkFin)" stroke="#18242c" stroke-width=".6"/>' +
      '<path d="M53 31.8 L43 43.2 L38.4 41.6 L46 30.8 Z" fill="url(#rkFin)" stroke="#18242c" stroke-width=".6"/>' +
      '<path d="M44 18.4 L52.5 16.6 L52.5 31.4 L44 29.6 Z" fill="#36444d" stroke="#131c23" stroke-width=".7"/>' +
      '<path d="M45.4 20 L49.4 19.1 L49.4 28.9 L45.4 28 Z" fill="#0e171d"/>' +
      '<path d="M52 16.4 L96.5 15.4 C100.5 15.4 103.5 17.5 106 19.6 L108.5 21.7 L108.5 26.3 L106 28.4 C103.5 30.5 100.5 32.6 96.5 32.6 L52 31.6 C49.8 31.6 48.5 30 48.5 28 L48.5 20 C48.5 18 49.8 16.4 52 16.4 Z" fill="url(#rkBody)" stroke="#1a2730" stroke-width=".8"/>' +
      '<path d="M68 16.2 L68 32.2 M85.5 15.8 L85.5 32.4" stroke="rgba(16,28,36,.5)" stroke-width=".75"/>' +
      '<path d="M71 16.2 L71 32.2 L76.2 32.3 L76.2 16.1 Z" fill="#d98b2d" opacity=".92"/>' +
      '<path d="M56 18.4 C64 17.6 82 17.2 96 18" stroke="rgba(255,255,255,.58)" stroke-width="1" fill="none" stroke-linecap="round"/>' +
      '<path d="M74 15.5 L67.6 9.8 L64.2 10.5 L69.2 16 Z" fill="url(#rkFin)" stroke="#18242c" stroke-width=".55"/>' +
      '<path d="M74 32.5 L67.6 38.2 L64.2 37.5 L69.2 32 Z" fill="url(#rkFin)" stroke="#18242c" stroke-width=".55"/>' +
      '<path d="M56 16 L52.8 8.7 L56.5 8.2 L61 16 Z" fill="url(#rkFin)" stroke="#18242c" stroke-width=".55"/>' +
      '<path d="M56 32 L52.8 39.3 L56.5 39.8 L61 32 Z" fill="url(#rkFin)" stroke="#18242c" stroke-width=".55"/>' +
      '<path d="M106.5 21.5 C112.5 20.7 120 21.6 130 24 C120 26.4 112.5 27.3 106.5 26.5 Z" fill="url(#rkNose)" stroke="#1a2730" stroke-width=".8"/>' +
      '<path d="M107.5 22.7 C113.5 22.2 120 23 126 24" stroke="rgba(255,255,255,.72)" stroke-width=".8" fill="none" stroke-linecap="round"/>' +
      '<path d="M112.5 23.1 L125.2 24 L112.5 24.9 Z" fill="#16364c" opacity=".85"/>' +
      '<circle cx="124" cy="24" r="1" fill="#d9fbff"/>' +
      '</svg>';
  }

  function flyRocket(from, to, duration, token) {
    return new Promise((resolve) => {
      if (!fxLayer) { resolve(); return; }
      const el = document.createElement('div');
      el.className = 'fx-rocket';
      el.innerHTML = rocketSvg();
      fxLayer.appendChild(el);
      const curve = fxRocketPoints(from, to);
      const frames = [];
      const steps = 14;
      for (let i = 0; i <= steps; i++) {
        const tt = i / steps;
        const pt = bezierAt(curve, tt);
        const ang = bezierAngle(curve, tt);
        const sc = 0.74 + Math.sin(Math.PI * tt) * 0.26;
        frames.push({
          offset: tt,
          opacity: i === 0 ? 0.25 : 1,
          transform: 'translate(' + pt.x.toFixed(1) + 'px,' + pt.y.toFixed(1) + 'px) rotate(' + ang.toFixed(1) + 'deg) scale(' + sc.toFixed(2) + ')'
        });
      }
      let finished = false;
      const timers = [];
      const reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      const emit = (idx, count) => {
        if (finished || !fxLayer || !fxLayer.isConnected) return;
        if (token !== undefined && token !== state.matchToken) return;
        const p = clamp((idx + 0.6) / count, 0.03, 0.93);
        const pt = bezierAt(curve, p);
        const ang = bezierAngle(curve, p) * Math.PI / 180;
        const back = 26 + p * 10;
        const perp = rnd(-5, 5);
        const px = pt.x - Math.cos(ang) * back - Math.sin(ang) * perp;
        const py = pt.y - Math.sin(ang) * back + Math.cos(ang) * perp;
        const life = Math.round(rnd(540, 900) * sf());
        const puff = document.createElement('i');
        if (idx % 3 === 1) {
          // яркая искра у сопла
          const slife = Math.round(rnd(240, 420) * sf());
          const sz = rnd(2.6, 4.8);
          puff.className = 'rk-spark';
          puff.style.cssText = 'left:' + (pt.x - Math.cos(ang) * 24).toFixed(1) + 'px;top:' + (pt.y - Math.sin(ang) * 24).toFixed(1) + 'px;--sz:' + sz.toFixed(1) + 'px;--dx:' + (rnd(-18, 8)).toFixed(1) + 'px;--dy:' + rnd(-12, 16).toFixed(1) + 'px;--rot:0deg;--dur:' + slife + 'ms';
          fxLayer.appendChild(puff);
          setTimeout(() => { if (puff.isConnected) puff.remove(); }, slife + 120);
          return;
        }
        const sz = rnd(10, 19);
        puff.className = 'rk-puff' + (idx > count * 0.55 ? ' late' : '');
        puff.style.cssText = 'left:' + px.toFixed(1) + 'px;top:' + py.toFixed(1) + 'px;--sz:' + sz.toFixed(1) + 'px;--dx:' + rnd(-12, 10).toFixed(1) + 'px;--dy:' + rnd(-14, 8).toFixed(1) + 'px;--rot:' + Math.round(rnd(-150, 150)) + 'deg;--dur:' + life + 'ms';
        fxLayer.appendChild(puff);
        setTimeout(() => { if (puff.isConnected) puff.remove(); }, life + 140);
      };
      const count = reducedMotion ? 0 : (duration > 640 ? 20 : 14);
      for (let i = 0; i < count; i++) {
        timers.push(setTimeout(() => emit(i, count), Math.round(duration * 0.88 * (i / count))));
      }
      const done = () => {
        if (finished) return;
        finished = true;
        timers.forEach((t) => clearTimeout(t));
        if (el.isConnected) el.remove();
        resolve();
      };
      const fallback = setTimeout(done, duration + 240);
      if (typeof el.animate === 'function' && !reducedMotion) {
        const anim = el.animate(frames, { duration: duration, easing: 'linear', fill: 'forwards' });
        anim.finished.then(() => { clearTimeout(fallback); done(); }).catch(() => { clearTimeout(fallback); done(); });
      } else {
        setTimeout(() => { clearTimeout(fallback); done(); }, duration);
      }
    });
  }

  function rnd(min, max) { return min + Math.random() * (max - min); }

  function fxExplosion(pt, cellSize, big) {
    if (!fxLayer) return;
    const el = document.createElement('div');
    el.className = 'fx-explosion' + (big ? ' big' : '');
    el.style.left = pt.x + 'px';
    el.style.top = pt.y + 'px';
    const scale = clamp(cellSize / 27, 0.78, 1.55) * (big ? 1.28 : 1);
    el.style.setProperty('--es', scale.toFixed(2));
    const k = sf();
    const baseDur = Math.round((big ? 940 : 760) * k);
    const rnd1 = (a, b) => rnd(a, b).toFixed(1);
    // Дым — нижний слой: клубы появляются с задержкой и поднимаются вверх за огнём
    let smokeHtml = '';
    const smoke = big ? 12 : 8;
    for (let i = 0; i < smoke; i++) {
      const sx = rnd(-1, 1) * (big ? 32 : 22) + (i % 2 ? 1 : -1) * rnd(2, 10);
      const sy = -rnd(big ? 32 : 22, big ? 92 : 64);
      const sz = Math.round(rnd(big ? 38 : 28, big ? 72 : 50));
      const dur = Math.round(rnd(1100, 1650) * k);
      const delay = Math.round(rnd(70, 170) * k);
      smokeHtml += '<i class="ex-smoke' + (i % 3 === 0 ? ' dark' : '') + '" style="--sz:' + sz + 'px;--sx:' + sx.toFixed(1) + 'px;--sy:' + sy.toFixed(1) + 'px;--dur:' + dur + 'ms;--d:' + delay + 'ms"></i>';
    }
    let html = smokeHtml +
      '<i class="ex-glow" style="--dur:' + Math.round(baseDur * 1.15) + 'ms"></i>' +
      '<i class="ex-shock" style="--dur:' + Math.round(baseDur * 0.62) + 'ms"></i>' +
      '<i class="ex-flash" style="--dur:' + Math.round(baseDur * 0.44) + 'ms"></i>';
    // Огненные шары
    const blobs = big ? 6 : 4;
    for (let i = 0; i < blobs; i++) {
      const ang = (Math.PI * 2 * i) / blobs + rnd(-0.4, 0.4);
      const dist = rnd(9, big ? 32 : 20);
      const bx = Math.cos(ang) * dist;
      const by = Math.sin(ang) * dist * 0.8 - rnd(0, 9);
      const sz = Math.round(rnd(big ? 28 : 20, big ? 50 : 34));
      html += '<i class="ex-blob" style="--sz:' + sz + 'px;--bx:' + bx.toFixed(1) + 'px;--by:' + by.toFixed(1) + 'px;--rot:' + Math.round(rnd(-40, 40)) + 'deg;--dur:' + Math.round(rnd(560, 760) * k) + 'ms"></i>';
    }
    html += '<i class="ex-core" style="--dur:' + Math.round(baseDur * 0.72) + 'ms;--dx:' + rnd1(-3, 3) + 'px;--dy:' + rnd1(-3, 3) + 'px"></i>' +
      '<i class="ex-core ex-core2" style="--dur:' + Math.round(baseDur * 0.8) + 'ms;--dx:' + rnd1(-14, 14) + 'px;--dy:' + rnd1(-14, 6) + 'px"></i>';
    if (big) html += '<i class="ex-core ex-core3" style="--dur:' + Math.round(baseDur * 0.88) + 'ms;--dx:' + rnd1(-20, 20) + 'px;--dy:' + rnd1(-18, 8) + 'px"></i>';
    // Раскалённые искры и угли
    const sparks = big ? 28 : 18;
    for (let i = 0; i < sparks; i++) {
      const ang = (Math.PI * 2 * i) / sparks + rnd(-0.3, 0.3);
      const dist = rnd(28, big ? 116 : 80);
      const dx = Math.cos(ang) * dist;
      const dy = Math.sin(ang) * dist - rnd(2, 22);
      const sz = rnd(2.4, big ? 6.4 : 5);
      const dur = Math.round(rnd(560, 960) * k);
      html += '<i class="ex-spark" style="--sz:' + sz.toFixed(1) + 'px;--dx:' + dx.toFixed(1) + 'px;--dy:' + dy.toFixed(1) + 'px;--dur:' + dur + 'ms"></i>';
    }
    // Металлические обломки
    const frags = big ? 16 : 9;
    for (let i = 0; i < frags; i++) {
      const ang = (Math.PI * 2 * i) / frags + rnd(-0.4, 0.4);
      const dist = rnd(36, big ? 122 : 86);
      const dx = Math.cos(ang) * dist;
      const dy = Math.sin(ang) * dist - rnd(4, 26);
      const w = rnd(4, big ? 10 : 8);
      const h = rnd(2.2, 4.4);
      const dur = Math.round(rnd(680, 1060) * k);
      html += '<i class="ex-frag" style="--w:' + w.toFixed(1) + 'px;--h:' + h.toFixed(1) + 'px;--dx:' + dx.toFixed(1) + 'px;--dy:' + dy.toFixed(1) + 'px;--rot:' + Math.round(rnd(-560, 560)) + 'deg;--dur:' + dur + 'ms"></i>';
    }
    el.innerHTML = html;
    fxLayer.appendChild(el);
    setTimeout(() => { if (el.isConnected) el.remove(); }, Math.round(baseDur * 2.35) + 360);
  }

  function fxSplash(pt, cellSize) {
    if (!fxLayer) return;
    const el = document.createElement('div');
    el.className = 'fx-splash';
    el.style.left = pt.x + 'px';
    el.style.top = pt.y + 'px';
    el.style.setProperty('--ss', clamp(cellSize / 27, 0.76, 1.5).toFixed(2));
    const k = sf();
    const baseDur = Math.round(900 * k);
    let html = '<i class="sp-ring" style="--dur:' + Math.round(baseDur * 1.35) + 'ms;--d:0ms"></i>' +
      '<i class="sp-ring" style="--dur:' + Math.round(baseDur * 1.35) + 'ms;--d:' + Math.round(130 * k) + 'ms"></i>' +
      '<i class="sp-ring" style="--dur:' + Math.round(baseDur * 1.35) + 'ms;--d:' + Math.round(290 * k) + 'ms"></i>' +
      '<i class="sp-foam" style="--dur:' + Math.round(baseDur * 1.25) + 'ms"></i>' +
      '<i class="sp-base" style="--dur:' + Math.round(baseDur * 0.72) + 'ms"></i>' +
      '<i class="sp-mist" style="--dur:' + Math.round(baseDur * 1.05) + 'ms"></i>' +
      // Высокая колонна воды: центральный столб, две боковые струи и корона брызг
      '<i class="sp-column side left" style="--dur:' + Math.round(baseDur * 0.78) + 'ms;--d:' + Math.round(50 * k) + 'ms"></i>' +
      '<i class="sp-column side right" style="--dur:' + Math.round(baseDur * 0.8) + 'ms;--d:' + Math.round(30 * k) + 'ms"></i>' +
      '<i class="sp-column main" style="--dur:' + Math.round(baseDur * 0.86) + 'ms"></i>' +
      '<i class="sp-cap" style="--dur:' + Math.round(baseDur * 0.86) + 'ms"></i>' +
      '<i class="sp-cap c2" style="--dur:' + Math.round(baseDur * 0.8) + 'ms;--d:' + Math.round(50 * k) + 'ms"></i>' +
      '<i class="sp-cap c3" style="--dur:' + Math.round(baseDur * 0.8) + 'ms;--d:' + Math.round(90 * k) + 'ms"></i>';
    const drops = 20;
    for (let i = 0; i < drops; i++) {
      const ang = rnd(-Math.PI * 0.92, -Math.PI * 0.08);
      const dist = rnd(26, 96);
      const dx = Math.cos(ang) * dist;
      const dy = Math.sin(ang) * dist;
      const sz = rnd(3.6, 8.8);
      const dur = Math.round(rnd(660, 960) * k);
      html += '<i class="sp-drop" style="--sz:' + sz.toFixed(1) + 'px;--dx:' + dx.toFixed(1) + 'px;--dy:' + dy.toFixed(1) + 'px;--dur:' + dur + 'ms"></i>';
    }
    for (let i = 0; i < 10; i++) {
      const ang = rnd(-Math.PI * 0.96, -Math.PI * 0.04);
      const dist = rnd(18, 56);
      const dur = Math.round(rnd(440, 680) * k);
      html += '<i class="sp-bead" style="--sz:' + rnd(2, 3.6).toFixed(1) + 'px;--dx:' + (Math.cos(ang) * dist).toFixed(1) + 'px;--dy:' + (Math.sin(ang) * dist).toFixed(1) + 'px;--dur:' + dur + 'ms"></i>';
    }
    el.innerHTML = html;
    fxLayer.appendChild(el);
    setTimeout(() => { if (el.isConnected) el.remove(); }, Math.round(baseDur * 1.95) + 320);
  }

  function screenShake(strong) {
    const el = app.querySelector('.battle-screen');
    if (!el) return;
    const cls = strong ? 'screen-shake-strong' : 'screen-shake-light';
    el.classList.remove('screen-shake-light', 'screen-shake-strong');
    void el.offsetWidth;
    el.classList.add(cls);
    setTimeout(() => { if (el.isConnected) el.classList.remove(cls); }, strong ? 520 : 380);
  }

  /* ========================================================================
     Общие элементы поля: корабли, метки, клетки
     ======================================================================== */
  /* Реалистичные корабли сверху: серый металл, острый нос, палуба, башни, кильватерный след */
  function shipSvg(len) {
    const W = len * 100;
    const P = {
      1: { t: 23, b: 77, sx: 8, bx: 97, bl: 40 },
      2: { t: 21, b: 79, sx: 6, bx: 197, bl: 46 },
      3: { t: 19, b: 81, sx: 5, bx: 297, bl: 52 },
      4: { t: 17, b: 83, sx: 4, bx: 398, bl: 58 }
    }[len];
    const t = P.t, b = P.b, sx = P.sx, bx = P.bx, bl = P.bl, xb = bx - bl, mid = 50;
    const f = (v) => Number(v).toFixed(1);
    const hull = 'M ' + sx + ',' + (t + 9) + ' Q ' + sx + ',' + t + ' ' + (sx + 9) + ',' + t +
      ' L ' + xb + ',' + t + ' Q ' + f(bx - bl * 0.44) + ',' + f(t + 1.5) + ' ' + bx + ',' + mid +
      ' Q ' + f(bx - bl * 0.44) + ',' + f(b - 1.5) + ' ' + xb + ',' + b +
      ' L ' + (sx + 9) + ',' + b + ' Q ' + sx + ',' + b + ' ' + sx + ',' + (b - 9) + ' Z';
    const ids = 'shH' + len, idD = 'shD' + len, idS = 'shS' + len, idT = 'shT' + len;
    const defs = '<defs>' +
      '<linearGradient id="' + ids + '" x1="0" y1="' + t + '" x2="0" y2="' + b + '" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#dde8ee"/><stop offset=".2" stop-color="#a9bbc5"/><stop offset=".46" stop-color="#758c99"/><stop offset=".74" stop-color="#465b69"/><stop offset="1" stop-color="#20313d"/></linearGradient>' +
      '<linearGradient id="' + idD + '" x1="0" y1="' + f(t + (b - t) * 0.1) + '" x2="0" y2="' + f(b - (b - t) * 0.1) + '" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#8d9eaa"/><stop offset=".45" stop-color="#667883"/><stop offset="1" stop-color="#40515c"/></linearGradient>' +
      '<linearGradient id="' + idS + '" x1="0" y1="0" x2="0" y2="100" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#f3f8fb"/><stop offset=".32" stop-color="#c8d6de"/><stop offset=".68" stop-color="#91a5b1"/><stop offset="1" stop-color="#566b78"/></linearGradient>' +
      '<linearGradient id="' + idT + '" x1="0" y1="0" x2="0" y2="100" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#f8fbfd"/><stop offset=".45" stop-color="#bfced6"/><stop offset="1" stop-color="#5e737f"/></linearGradient>' +
    '</defs>';
    const st = 'stroke="rgba(7,18,28,.78)" stroke-width="1"';
    const block = (x, y, w, h, rx, extra) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + rx + '" fill="url(#' + idS + ')" ' + st + '/>' +
      '<rect x="' + f(x + 1.5) + '" y="' + f(y + 1.4) + '" width="' + f(w - 3) + '" height="' + f(Math.max(2, h * 0.24)) + '" rx="' + Math.max(1, rx - 1) + '" fill="rgba(255,255,255,.32)"/>' +
      '<rect x="' + f(x + 1.5) + '" y="' + f(y + h - Math.max(2, h * 0.2) - 1.2) + '" width="' + f(w - 3) + '" height="' + f(Math.max(2, h * 0.2)) + '" rx="1.2" fill="rgba(10,24,36,.3)"/>' + (extra || '');
    const funnel = (x, y, w, h, rx) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + rx + '" fill="#788a95" ' + st + '/>' +
      '<rect x="' + f(x + 1.2) + '" y="' + f(y + 1.2) + '" width="' + f(w - 2.4) + '" height="' + f(h - 2.4) + '" rx="' + Math.max(1, rx - 1) + '" fill="#2c3b46"/>' +
      '<rect x="' + f(x + w * 0.22) + '" y="' + f(y + h * 0.24) + '" width="' + f(w * 0.56) + '" height="' + f(h * 0.52) + '" rx="' + f(rx * 0.6) + '" fill="#111c25"/>';
    const turret = (x, dir, s, n, blen) => {
      const ys = n === 3 ? [-4.4, 0, 4.4] : n === 2 ? [-2.8, 2.8] : [0];
      let bar = '';
      for (const yy of ys) {
        bar += '<rect x="9" y="' + f(yy - 1.25) + '" width="' + blen + '" height="2.5" rx="1.2" fill="url(#' + idT + ')" stroke="rgba(6,16,26,.78)" stroke-width=".55"/>' +
          '<rect x="' + f(9 + blen - 3.4) + '" y="' + f(yy - 1.7) + '" width="4" height="3.4" rx="1" fill="#3a4a55"/>';
      }
      return '<g transform="translate(' + x + ' 50) scale(' + f(dir * s) + ' ' + s + ')">' + bar +
        '<path d="M -11,-8.5 Q -13,0 -11,8.5 L 5,9.5 Q 12,5.5 15,0 Q 12,-5.5 5,-9.5 Z" fill="url(#' + idT + ')" stroke="rgba(6,16,26,.86)" stroke-width=".9"/>' +
        '<path d="M -8,-6.5 L 3,-7.2" stroke="rgba(255,255,255,.55)" stroke-width="1.1" stroke-linecap="round" fill="none"/>' +
        '<circle cx="0" cy="0" r="3.1" fill="rgba(18,32,44,.45)"/></g>';
    };
    const ciws = (x, y) => '<circle cx="' + x + '" cy="' + y + '" r="2.9" fill="#d2dde3" stroke="rgba(7,18,28,.7)" stroke-width=".8"/>' +
      '<rect x="' + f(x + 1.2) + '" y="' + f(y - 0.8) + '" width="7" height="1.6" rx=".8" fill="#93a6b1" stroke="rgba(7,18,28,.55)" stroke-width=".4"/>';
    const helipad = (x, r) => '<circle cx="' + x + '" cy="50" r="' + r + '" fill="rgba(15,36,52,.42)" stroke="rgba(236,246,253,.62)" stroke-width="1.4"/>' +
      '<circle cx="' + x + '" cy="50" r="' + f(r * 0.64) + '" fill="none" stroke="rgba(236,246,253,.36)" stroke-width="1"/>' +
      '<path d="M ' + (x - r * 0.3) + ',43.5 L ' + (x - r * 0.3) + ',56.5 M ' + (x + r * 0.3) + ',43.5 L ' + (x + r * 0.3) + ',56.5 M ' + (x - r * 0.3) + ',50 L ' + (x + r * 0.3) + ',50" stroke="rgba(236,246,253,.68)" stroke-width="1.7" fill="none" stroke-linecap="round"/>';
    const boat = (x, y, w, h) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + f(h / 2) + '" fill="#ff9a3d" stroke="rgba(70,30,5,.6)" stroke-width=".6"/>' +
      '<rect x="' + f(x + w * 0.3) + '" y="' + f(y + h * 0.28) + '" width="' + f(w * 0.42) + '" height="' + f(h * 0.44) + '" rx="1" fill="rgba(255,235,210,.72)"/>';
    const tube = (x, y, w, h) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + f(h / 2) + '" fill="url(#' + idT + ')" stroke="rgba(6,16,26,.75)" stroke-width=".7"/>' +
      '<circle cx="' + f(x + w - h * 0.42) + '" cy="' + f(y + h / 2) + '" r="' + f(h * 0.24) + '" fill="#1b2a35"/>';
    const radar = (x, r) => '<circle cx="' + x + '" cy="50" r="' + r + '" fill="#cfdbe2" stroke="rgba(7,18,28,.75)" stroke-width=".8"/>' +
      '<circle cx="' + x + '" cy="50" r="' + f(r * 0.42) + '" fill="#42545f"/>' +
      '<path d="M ' + x + ',' + f(50 - r * 1.9) + ' L ' + x + ',' + f(50 + r * 1.9) + '" stroke="rgba(12,26,38,.65)" stroke-width="1" stroke-linecap="round"/>';

    // Кильватерный след и носовые буруны
    let art = '<path d="M 1,' + (t + 11) + ' L ' + (sx + 7) + ',' + (t + 5) + ' L ' + (sx + 7) + ',' + (b - 5) + ' L 1,' + (b - 11) + ' Z" fill="rgba(214,242,255,.22)"/>' +
      '<path d="M ' + (sx + 14) + ',' + f(t - 3.4) + ' Q ' + (sx + 42) + ',' + f(t - 4) + ' ' + f(xb - 10) + ',' + f(t + 1) + '" fill="none" stroke="rgba(225,246,255,.4)" stroke-width="2.2" stroke-linecap="round"/>' +
      '<path d="M ' + (sx + 14) + ',' + f(b + 3.4) + ' Q ' + (sx + 42) + ',' + f(b + 4) + ' ' + f(xb - 10) + ',' + f(b - 1) + '" fill="none" stroke="rgba(225,246,255,.3)" stroke-width="2.2" stroke-linecap="round"/>';
    // Тень на воде, корпус, блик по борту
    art += '<path d="' + hull + '" transform="translate(0 2.6)" fill="rgba(2,8,16,.58)"/>' +
      '<path d="' + hull + '" fill="url(#' + ids + ')" stroke="rgba(6,16,26,.9)" stroke-width="1.3"/>' +
      '<path d="M ' + (sx + 9) + ',' + f(t + 1.7) + ' L ' + xb + ',' + f(t + 1.7) + '" stroke="rgba(255,255,255,.65)" stroke-width="1.6" stroke-linecap="round" fill="none"/>' +
      '<path d="M ' + (sx + 9) + ',' + f(b - 1.7) + ' L ' + xb + ',' + f(b - 1.7) + '" stroke="rgba(4,14,24,.6)" stroke-width="2.2" stroke-linecap="round" fill="none"/>' +
      '<path d="M ' + sx + ',' + (t + 12) + ' L ' + sx + ',' + (b - 12) + '" stroke="rgba(255,255,255,.22)" stroke-width="1.2"/>';
    // Палуба (уменьшенная копия корпуса) и швы настила
    art += '<g transform="translate(' + (W / 2) + ' 50) scale(' + (len === 1 ? 0.86 : 0.93) + ' ' + (len === 1 ? 0.72 : 0.78) + ') translate(' + (-W / 2) + ' -50)">' +
      '<path d="' + hull + '" fill="url(#' + idD + ')" stroke="rgba(7,19,29,.62)" stroke-width="1"/></g>';
    let seams = '';
    for (let lx = sx + 16; lx < xb - 4; lx += 17) {
      seams += '<path d="M ' + lx + ',' + (t + 8.5) + ' L ' + lx + ',' + (b - 8.5) + '" stroke="rgba(8,20,30,.2)" stroke-width=".8"/>';
    }
    art += seams;
    // Буруны у форштевня
    art += '<path d="M ' + f(bx - bl * 0.62) + ',' + f(t + 4.4) + ' Q ' + f(bx - bl * 0.32) + ',' + f(t + 7) + ' ' + f(bx - 8) + ',' + (mid - 4) + '" fill="none" stroke="rgba(238,249,255,.55)" stroke-width="1.8" stroke-linecap="round"/>' +
      '<path d="M ' + f(bx - bl * 0.62) + ',' + f(b - 4.4) + ' Q ' + f(bx - bl * 0.32) + ',' + f(b - 7) + ' ' + f(bx - 8) + ',' + (mid + 4) + '" fill="none" stroke="rgba(238,249,255,.38)" stroke-width="1.8" stroke-linecap="round"/>';

    if (len === 1) {
      // Патрульный катер: компактная рубка, одна пушка, спасательная шлюпка
      art += '<circle cx="13" cy="50" r="2.6" fill="#3a4a55"/>' +
        '<rect x="19" y="43" width="8" height="14" rx="2.5" fill="#6d808b" ' + st + '/>' +
        funnel(28, 43, 7, 14, 2) +
        block(38, 35, 26, 30, 6) +
        '<rect x="44" y="39.5" width="14" height="5.5" rx="2.2" fill="rgba(18,40,60,.82)"/>' +
        '<circle cx="51" cy="54" r="3.2" fill="none" stroke="rgba(232,244,252,.8)" stroke-width="1.3"/>' +
        '<circle cx="51" cy="54" r="1.1" fill="#e9f5fc"/>' +
        boat(66, 28.6, 9, 4.4) + boat(66, 67, 9, 4.4) +
        turret(71, 1, 0.6, 1, 17);
    } else if (len === 2) {
      // Ракетный катер: рубка с мостиком, труба, 4 ПКР, кормовая и носовая пушки
      art += helipadLessStern(len);
      art += funnel(77, 39, 12, 22, 3) +
        block(90, 32, 40, 36, 6, '<rect x="97" y="37" width="24" height="5.5" rx="2.2" fill="rgba(18,40,60,.82)"/>') +
        block(106, 38, 22, 24, 4) +
        radar(118, 3.6) +
        boat(84, 28, 9, 4.4) + boat(84, 67.6, 9, 4.4) +
        tube(133, 31, 19, 6) + tube(133, 38.5, 19, 6) + tube(133, 55.5, 19, 6) + tube(133, 63, 19, 6) +
        turret(57, -1, 0.55, 1, 13) +
        turret(166, 1, 0.82, 1, 16);
    } else if (len === 3) {
      // Эсминец/фрегат: вертолётная площадка, ангар, труба, мостик, УВП, носовая пушка
      art += helipad(32, 12) +
        turret(72, -1, 0.8, 1, 18) +
        block(86, 36, 30, 28, 5) +
        block(121, 38, 24, 24, 4, '<rect x="124" y="43" width="18" height="5" rx="2" fill="rgba(18,40,60,.8)"/><rect x="124" y="52" width="18" height="5" rx="2" fill="rgba(18,40,60,.8)"/>') +
        funnel(146, 36, 16, 28, 4) +
        block(170, 30, 50, 40, 6, '<rect x="192" y="37" width="18" height="5.5" rx="2.2" fill="rgba(18,40,60,.82)"/>') +
        block(188, 33, 25, 34, 4) +
        radar(202, 4.2) +
        boat(168, 26.6, 10, 4.6) + boat(168, 68.8, 10, 4.6) +
        // УВП (2×4)
        '<rect x="226" y="33" width="22" height="34" rx="3" fill="rgba(16,34,48,.55)" stroke="rgba(7,18,28,.6)" stroke-width=".7"/>' +
        '<rect x="229" y="36" width="7" height="5.5" rx="1" fill="#22333f"/><rect x="238" y="36" width="7" height="5.5" rx="1" fill="#22333f"/>' +
        '<rect x="229" y="43.5" width="7" height="5.5" rx="1" fill="#22333f"/><rect x="238" y="43.5" width="7" height="5.5" rx="1" fill="#22333f"/>' +
        '<rect x="229" y="51" width="7" height="5.5" rx="1" fill="#22333f"/><rect x="238" y="51" width="7" height="5.5" rx="1" fill="#22333f"/>' +
        '<rect x="229" y="58.5" width="7" height="5.5" rx="1" fill="#22333f"/><rect x="238" y="58.5" width="7" height="5.5" rx="1" fill="#22333f"/>' +
        ciws(166, 28.4) + ciws(166, 71.6) +
        turret(266, 1, 0.86, 1, 17);
    } else {
      // Крейсер/линкор: вертолётная площадка, две кормовые и две носовые башни ГК, две трубы, развитый мостик
      art += helipad(25, 10.5) +
        turret(62, -1, 1.0, 3, 20) +
        turret(96, -1, 1.0, 3, 20) +
        block(113, 34, 31, 32, 5) +
        funnel(147, 36, 14, 28, 4) +
        funnel(172, 34, 20, 32, 5) +
        boat(190, 28.4, 10, 4.8) + boat(190, 66.8, 10, 4.8) +
        block(198, 27, 64, 46, 7, '<rect x="228" y="35" width="26" height="6" rx="2.4" fill="rgba(18,40,60,.84)"/>') +
        block(222, 31, 34, 38, 5) +
        radar(241, 4.6) +
        '<circle cx="210" cy="50" r="3" fill="#cfdbe2" stroke="rgba(7,18,28,.75)" stroke-width=".8"/>' +
        ciws(214, 29.6) + ciws(214, 70.4) +
        // УВП (3×4)
        '<rect x="266" y="30" width="26" height="40" rx="3" fill="rgba(16,34,48,.55)" stroke="rgba(7,18,28,.6)" stroke-width=".7"/>' +
        '<rect x="269" y="33" width="6.5" height="6" rx="1" fill="#22333f"/><rect x="276" y="33" width="6.5" height="6" rx="1" fill="#22333f"/><rect x="283" y="33" width="6.5" height="6" rx="1" fill="#22333f"/>' +
        '<rect x="269" y="42" width="6.5" height="6" rx="1" fill="#22333f"/><rect x="276" y="42" width="6.5" height="6" rx="1" fill="#22333f"/><rect x="283" y="42" width="6.5" height="6" rx="1" fill="#22333f"/>' +
        '<rect x="269" y="51" width="6.5" height="6" rx="1" fill="#22333f"/><rect x="276" y="51" width="6.5" height="6" rx="1" fill="#22333f"/><rect x="283" y="51" width="6.5" height="6" rx="1" fill="#22333f"/>' +
        '<rect x="269" y="60" width="6.5" height="6" rx="1" fill="#22333f"/><rect x="276" y="60" width="6.5" height="6" rx="1" fill="#22333f"/><rect x="283" y="60" width="6.5" height="6" rx="1" fill="#22333f"/>' +
        turret(306, 1, 1.02, 3, 21) +
        turret(340, 1, 1.05, 3, 22);
    }
    // Якорь-клюз на баке
    art += '<circle cx="' + f(bx - 15) + '" cy="50" r="2.2" fill="rgba(232,242,248,.55)" stroke="rgba(8,20,30,.7)" stroke-width=".7"/>';
    return '<svg class="ship-svg" viewBox="0 0 ' + W + ' 100" preserveAspectRatio="none" aria-hidden="true">' + defs + art + '</svg>';
  }
  function helipadLessStern(len) {
    if (len === 2) {
      return '<rect x="12" y="39" width="22" height="22" rx="3" fill="rgba(16,34,48,.5)" stroke="rgba(8,20,30,.65)" stroke-width=".7"/>' +
        '<circle cx="23" cy="50" r="7.5" fill="none" stroke="rgba(236,246,253,.5)" stroke-width="1.2"/>' +
        '<path d="M 20.5,46.5 L 20.5,53.5 M 25.5,46.5 L 25.5,53.5 M 20.5,50 L 25.5,50" stroke="rgba(236,246,253,.55)" stroke-width="1.3" fill="none" stroke-linecap="round"/>';
    }
    return '';
  }
  function miniShipHTML(len) {
    return '<span class="mini-ship" style="--len:' + len + ';--lh:' + (len === 1 ? 19 : 13) + 'px">' + shipSvg(len) + '</span>';
  }

  function shipsHTML(ships, opts) {
    opts = opts || {};
    let html = '';
    for (let s = 0; s < ships.length; s++) {
      const ship = ships[s];
      if (opts.onlySunk && !ship.sunk) continue;
      const dark = ship.sunk || opts.forceDark;
      let r0 = GRID, c0 = GRID;
      for (let i = 0; i < ship.cells.length; i++) {
        if (ship.cells[i].r < r0) r0 = ship.cells[i].r;
        if (ship.cells[i].c < c0) c0 = ship.cells[i].c;
      }
      const w = (ship.orientation === 'h' ? ship.len : 1) * 10;
      const h = (ship.orientation === 'v' ? ship.len : 1) * 10;
      const justSunk = !!ship.sunk && opts.justSunkId === ship.id;
      // Штамп «Потоплен» у краёв поля прижимаем к внутренней стороне, чтобы он не обрезался.
      let stampAlign = '';
      if (justSunk) {
        const x0 = c0 * 10;
        const x1 = (c0 + (ship.orientation === 'h' ? ship.len : 1)) * 10;
        if (x0 < 15) stampAlign = ' stamp-l';
        else if (x1 > 85) stampAlign = ' stamp-r';
      }
      const cls = 'ship ' + ship.orientation + ' len' + ship.len +
        (dark ? ' sunk' : '') + (justSunk ? ' just-sunk' + stampAlign : '');
      let segs = '';
      for (let i = 0; i < ship.len; i++) {
        segs += '<i class="seg' + (ship.hits && ship.hits[i] ? ' hit' : '') + '"></i>';
      }
      const sunkLabel = justSunk ? ' data-sunk-label="' + escHtml(t('battle.sunkBadge')) + '"' : '';
      html += '<div class="' + cls + '"' + sunkLabel + ' style="--len:' + ship.len + ';left:' + (c0 * 10) + '%;top:' + (r0 * 10) + '%;width:' + w + '%;height:' + h + '%">' +
        shipSvg(ship.len) + '<div class="segs">' + segs + '</div></div>';
    }
    return html;
  }

  function marksHTML(player, halo) {
    let html = '';
    const keys = Object.keys(player.shots);
    for (let i = 0; i < keys.length; i++) {
      const parts = keys[i].split(',');
      const r = Number(parts[0]);
      const c = Number(parts[1]);
      const shot = player.shots[keys[i]];
      if (shot.result === 'hit') {
        html += '<i class="mark hit" style="left:' + (c * 10) + '%;top:' + (r * 10) + '%">' + ico('flame', 'flame') + '</i>';
      } else {
        html += '<i class="mark miss" style="left:' + (c * 10) + '%;top:' + (r * 10) + '%"></i>';
      }
    }
    halo.forEach((k) => {
      if (player.shots[k]) return;
      const parts = k.split(',');
      html += '<i class="mark halo" style="left:' + (Number(parts[1]) * 10) + '%;top:' + (Number(parts[0]) * 10) + '%"></i>';
    });
    return html;
  }

  function boardContentHTML(player, mode, opts) {
    opts = opts || {};
    const game = state.game;
    const halo = game ? game.haloSet(player) : new Set();
    let cells = '';
    for (let r = 0; r < GRID; r++) {
      for (let c = 0; c < GRID; c++) {
        const alt = '';
        const k = SBEngine.key(r, c);
        const shot = player.shots[k];
        if (mode === 'target') {
          let cls = 'cell' + alt;
          if (shot) cls += shot.result === 'hit' ? ' hit' : ' miss';
          else if (halo.has(k)) cls += ' halo cannot';
          else cls += ' can-fire';
          cells += '<button type="button" class="' + cls + '" data-r="' + r + '" data-c="' + c + '" aria-label="' + t('battle.coordsLabel') + ' ' + coordLabel(r, c) + '"></button>';
        } else {
          let cls = 'cell' + alt;
          if (shot) cls += shot.result === 'hit' ? ' hit' : ' miss';
          else if (halo.has(k)) cls += ' halo';
          cells += '<span class="' + cls + '"></span>';
        }
      }
    }
    let ships = '';
    if (mode === 'target') {
      ships = shipsHTML(player.ships, { onlySunk: true, justSunkId: opts.justSunkId });
    } else if (mode === 'eliminated') {
      ships = shipsHTML(player.ships, { forceDark: true, justSunkId: opts.justSunkId });
    } else if (mode === 'peek') {
      ships = shipsHTML(player.ships, { justSunkId: opts.justSunkId });
    } else if (mode === 'own') {
      ships = shipsHTML(player.ships, { justSunkId: opts.justSunkId });
    } else {
      ships = shipsHTML(player.ships, { onlySunk: true, justSunkId: opts.justSunkId });
    }
    return '<div class="cells">' + cells + '</div>' +
      '<div class="ships-layer">' + ships + '</div>' +
      '<div class="marks-layer">' + marksHTML(player, halo) + '</div>';
  }

  function placementBoardHTML(pl) {
    let cells = '';
    for (let r = 0; r < GRID; r++) {
      for (let c = 0; c < GRID; c++) {
        cells += '<button type="button" class="cell" data-r="' + r + '" data-c="' + c + '" aria-label="' + coordLabel(r, c) + '"></button>';
      }
    }
    return '<div class="cells">' + cells + '</div>' +
      '<div class="ships-layer">' + shipsHTML(pl.ships, {}) + '</div>' +
      '<div class="ghost-layer"></div>' +
      '<div class="marks-layer"></div>';
  }

  function resizeBoardInFrame(frame) {
    if (!frame) return;
    const wrap = frame.querySelector('.board-wrap');
    const board = wrap ? wrap.querySelector(':scope > .board') : frame.querySelector(':scope > .board');
    if (!board) return;
    const fw = frame.clientWidth;
    const fh = frame.clientHeight;
    if (fw < 12 || fh < 12) return;
    if (!wrap) {
      const size = Math.max(48, Math.floor(Math.min(fw, fh)));
      board.style.width = size + 'px';
      board.style.height = size + 'px';
      return;
    }
    const base = Math.min(fw, fh);
    // Пропорциональный отступ под координаты: на крошечных картах он тоже сжимается,
    // чтобы буквы и цифры оставались читаемыми и не наезжали друг на друга
    const g = Math.round(clamp(base * 0.064, 5, 24));
    const size = Math.max(40, Math.floor(Math.min(fw - g, fh - g)));
    const fs = clamp(Math.round(g * 0.6), 5, 12);
    wrap.style.setProperty('--gut', g + 'px');
    wrap.style.setProperty('--bsize', size + 'px');
    wrap.style.setProperty('--cfs', fs + 'px');
    wrap.style.width = (size + g) + 'px';
    wrap.style.height = (size + g) + 'px';
    board.style.width = size + 'px';
    board.style.height = size + 'px';
  }

  function refreshBoardObservers(root) {
    if (!state.frameObserver) {
      state.frameObserver = new ResizeObserver((entries) => {
        for (let i = 0; i < entries.length; i++) resizeBoardInFrame(entries[i].target);
      });
    }
    state.frameObserver.disconnect();
    const frames = (root || document).querySelectorAll('.board-frame');
    frames.forEach((f) => {
      state.frameObserver.observe(f);
      resizeBoardInFrame(f);
    });
    requestAnimationFrame(() => {
      frames.forEach((f) => { if (f.isConnected) resizeBoardInFrame(f); });
    });
  }

  function resizeAllBoards() {
    document.querySelectorAll('.board-frame').forEach((f) => resizeBoardInFrame(f));
  }

  function updateRotateHint() {
    const a = document.getElementById('rotate-title');
    const b = document.getElementById('rotate-sub');
    if (a) a.textContent = t('common.rotateTitle');
    if (b) b.textContent = t('common.rotateSub');
  }

  /* ========================================================================
     Главное меню
     ======================================================================== */
  function menuHTML() {
    let aside = '';
    for (let i = 0; i < 4; i++) {
      const id = i + 1;
      aside += '<span class="pbadge p' + id + '">' + ico(AVATARS[id]) + '</span>' +
        (i < 3 ? '<span class="link"></span>' : '');
    }
    return '<section class="screen menu-screen">' +
      '<header class="menu-top">' +
        '<div class="brand-chip"><span class="brand-mark">' + ico('anchor') + '</span><span class="brand-name">' + t('menu.title1') + ' ' + t('menu.title2') + '</span><span class="brand-suffix">' + t('online.brandSuffix') + '</span></div>' +
        '<div class="local-chip"><i></i>' + t('menu.localChip') + '</div>' +
      '</header>' +
      '<div class="menu-hero">' +
        '<div class="eyebrow">' + t('menu.eyebrow') + '</div>' +
        '<h1 class="menu-logo"><span>' + t('menu.title1') + '</span><span class="gold">' + t('menu.title2') + '</span></h1>' +
        '<div class="menu-logo-sub">' + t('menu.subtitle') + '</div>' +
        '<p class="menu-tagline">' + t('menu.tagline') + '</p>' +
        '<div class="menu-actions">' +
          '<button type="button" class="btn btn-primary btn-lg btn-play" data-action="menu-play">' +
            '<span class="play-ico">' + ico('play') + '</span>' +
            '<span class="play-text"><strong>' + t('menu.play') + '</strong><small>' + t('menu.playHint') + '</small></span>' +
            '<span class="play-arrow">' + ico('arrowRight') + '</span>' +
          '</button>' +
          '<button type="button" class="btn btn-online" data-action="open-online">' +
            '<span class="online-ico">' + ico('wifi') + '</span>' +
            '<span class="play-text"><strong>' + t('online.menuBtn') + '</strong><small>' + t('online.menuHint') + '</small></span>' +
            '<span class="play-arrow">' + ico('arrowRight') + '</span>' +
          '</button>' +
          '<div class="menu-links">' +
            '<button type="button" class="menu-link" data-action="open-rules">' + ico('book') + '<span>' + t('menu.rules') + '</span></button>' +
            '<button type="button" class="menu-link" data-action="open-stats">' + ico('chart') + '<span>' + t('menu.stats') + '</span></button>' +
            '<button type="button" class="menu-link" data-action="open-settings">' + ico('gear') + '<span>' + t('menu.settings') + '</span></button>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<aside class="menu-aside">' +
        '<div class="aside-card"><div class="aside-row">' + aside + '</div>' +
        '<div class="aside-caption">' + t('menu.fleetLine') + '</div></div>' +
        '<div class="aside-note">1 → 2 → 3 → 4 → 1</div>' +
      '</aside>' +
      '<footer class="menu-foot">' +
        '<span class="foot-ico">' + ico('wave') + '<span>' + t('menu.footer') + '</span></span>' +
        '<span class="foot-right">10×10 · 60 / 10 / 15 ' + (state.settings.lang === 'ru' ? 'сек' : 's') + '</span>' +
      '</footer>' +
    '</section>';
  }

  /* ========================================================================
     Передача устройства
     ======================================================================== */
  function handoffHTML(h) {
    const pid = h.playerId;
    const isPlacement = h.type === 'placement';
    let sub;
    if (isPlacement) sub = t('handoff.placementSub');
    else if (h.first) sub = t('handoff.turnSubFirst', { target: h.targetId });
    else sub = t('handoff.turnSub', { target: h.targetId });

    const callouts = [];
    if (!isPlacement) {
      if (h.targetChanged && h.targetChangedFrom) {
        callouts.push('<div class="callout hint">' + ico('target') + '<span>' + t('handoff.changedNote', { old: h.targetChangedFrom, new: h.targetId }) + '</span></div>');
      }
      if (h.duel) {
        callouts.push('<div class="callout">' + ico('clock') + '<span>' + t('handoff.duelNote') + '</span></div>');
      }
      if (h.round === 1) {
        callouts.push('<div class="callout">' + ico('info') + '<span>' + t('handoff.firstRoundNote') + '</span></div>');
      } else {
        callouts.push('<div class="callout">' + ico('target') + '<span>' + t('handoff.roundNote', { n: h.round, target: h.targetId }) + '</span></div>');
      }
    }
    return '<section class="screen handoff-screen">' +
      '<div class="handoff-panel p' + pid + '">' +
        '<div class="handoff-badge">' + ico(AVATARS[pid]) + '</div>' +
        '<div class="eyebrow centered handoff-eyebrow">' + t(isPlacement ? 'handoff.placementEyebrow' : 'handoff.turnEyebrow') + '</div>' +
        '<h1 class="handoff-title">' + t('handoff.title') + '</h1>' +
        '<div class="handoff-to">' + t('handoff.toPlayer', { n: pid }) + '</div>' +
        '<p class="handoff-sub">' + sub + '</p>' +
        (callouts.length ? '<div class="handoff-callouts">' + callouts.join('') + '</div>' : '') +
        '<button type="button" class="btn btn-primary" data-action="handoff-ready">' + ico('check') + '<span>' + t(isPlacement ? 'handoff.readyPlacement' : 'handoff.readyTurn') + '</span></button>' +
        '<div class="handoff-privacy">' + ico('lock') + '<span>' + t('handoff.privacy') + '</span></div>' +
      '</div>' +
    '</section>';
  }

  /* ========================================================================
     Расстановка флота
     ======================================================================== */
  function placementScreenHTML(pid) {
    return '<section class="screen placement-screen p' + pid + '">' +
      '<header class="placement-top">' +
        '<div class="placement-heading">' +
          '<div class="eyebrow">' + t('placement.eyebrow', { n: pid }) + '</div>' +
          '<h1>' + t('placement.title') + '</h1>' +
        '</div>' +
        '<div class="placement-timer" title="' + t('placement.timerLabel') + '">' +
          '<div class="timer-mini" id="place-timer-mini">' +
            '<svg viewBox="0 0 46 46" aria-hidden="true"><circle class="ring-bg" cx="23" cy="23" r="19"/><circle class="ring-fg" id="place-ring" cx="23" cy="23" r="19" stroke-dasharray="119.38" stroke-dashoffset="0"/></svg>' +
            '<span id="place-timer-num">60</span>' +
          '</div>' +
          '<div class="placement-timer-text"><strong id="place-timer-sec">60 ' + (state.settings.lang === 'ru' ? 'сек' : 's') + '</strong><span>' + t('placement.timerCaption') + '</span></div>' +
        '</div>' +
        '<button type="button" class="icon-btn" data-action="open-pause" aria-label="' + t('pause.title') + '">' + ico('pause') + '</button>' +
      '</header>' +
      '<div class="online-place-bar" id="online-place-bar" hidden></div>' +
      '<div class="placement-layout">' +
        '<div class="placement-board-col">' +
          '<div class="placement-board-frame board-frame" id="placement-board-frame">' +
            boardWrapHTML('<div class="board placement-board" id="placement-board"></div>') +
          '</div>' +
          '<div class="placement-caption">' + ico('info') + '<span>' + t('placement.touchHint') + '</span></div>' +
        '</div>' +
        '<aside class="placement-side">' +
          '<div class="side-head"><span class="side-title">' + ico('ship') + '<span>' + t('placement.fleetTitle') + '</span></span><span class="remain-pill" id="remain-pill"></span></div>' +
          '<p class="placement-hint">' + t('placement.hint') + '</p>' +
          '<div class="fleet-grid" id="fleet-grid"></div>' +
          '<div class="placement-tools">' +
            '<button type="button" class="btn tool-btn" id="place-rotate" data-action="place-rotate"></button>' +
            '<button type="button" class="btn tool-btn" id="place-clear" data-action="place-clear"></button>' +
            '<button type="button" class="btn btn-cyan tool-btn tool-wide" data-action="place-random">' + ico('shuffle') + '<span>' + t('placement.random') + '</span></button>' +
          '</div>' +
          '<button type="button" class="btn btn-primary placement-primary" id="place-ready" data-action="place-ready"></button>' +
        '</aside>' +
      '</div>' +
    '</section>';
  }

  function updatePlacementUI() {
    if (state.screen !== 'placement' || !state.placement) return;
    const pl = state.placement;
    const board = document.getElementById('placement-board');
    if (!board) return;
    board.className = 'board placement-board';
    board.innerHTML = placementBoardHTML(pl);

    const counts = pl.remainingCounts();
    const grid = document.getElementById('fleet-grid');
    if (grid) {
      let g = '';
      [4, 3, 2, 1].forEach((len) => {
        const cnt = counts[len];
        const selected = pl.selectedLen === len && cnt > 0;
        g += '<button type="button" class="fleet-chip' + (selected ? ' selected' : '') + (cnt <= 0 ? ' empty' : '') + '" data-action="select-len" data-len="' + len + '" aria-pressed="' + (selected ? 'true' : 'false') + '">' +
          miniShipHTML(len) +
          '<span class="fc-meta"><span class="fc-name">' + shipName(len) + '</span><span class="fc-count">×' + cnt + '</span></span>' +
          '</button>';
      });
      grid.innerHTML = g;
      const lockedChips = placementLocked();
      grid.querySelectorAll('.fleet-chip').forEach(function (c) { c.disabled = lockedChips; });
    }

    const rot = document.getElementById('place-rotate');
    if (rot) {
      rot.disabled = placementLocked();
      const ori = pl.orientation;
      const bars = '<i></i><i></i><i></i>';
      rot.innerHTML = '<span class="orient-indicator">' +
        '<span class="orient-icon ' + ori + '" title="' + t('placement.' + (ori === 'h' ? 'horizontal' : 'vertical')) + '">' + bars + '</span>' +
        '<span>' + t('placement.rotate') + '</span></span>' +
        '<span class="rotate-key">R</span>';
    }
    const clearBtn = document.getElementById('place-clear');
    if (clearBtn) {
      clearBtn.disabled = pl.ships.length === 0 || placementLocked();
      clearBtn.innerHTML = ico('trash') + '<span>' + t('placement.clear') + '</span>';
    }
    const randomBtn = document.querySelector('.placement-screen [data-action="place-random"]');
    if (randomBtn) randomBtn.disabled = placementLocked();
    const ready = document.getElementById('place-ready');
    const complete = pl.isComplete();
    const online = onlineCtx();
    const onlineReady = !!(online && online.phase === 'placement' && (onlineSnapshotMe().ready || onlinePlacementReady() || state.placementBusy));
    const scr = app.querySelector('.placement-screen');
    if (scr) scr.classList.toggle('is-online-ready', onlineReady);
    if (ready) {
      ready.disabled = !complete || placementLocked();
      ready.classList.toggle('ready-glow', complete && !placementLocked());
      if (online && onlineReady) {
        const oc = onlinePlacementCounts();
        ready.innerHTML = ico('clock') + '<span>' + t('online.waitOthers', { n: oc.ready, m: oc.connected }) + '</span>';
      } else {
        ready.innerHTML = ico('check') + '<span>' + t('placement.ready') + ' · ' + pl.ships.length + '/10</span>';
      }
    }
    if (online && onlineReady) {
      const tn = document.getElementById('place-timer-num');
      if (tn) tn.textContent = '✓';
      const ts = document.getElementById('place-timer-sec');
      if (ts) ts.textContent = t('online.readyWaiting');
      const mini = document.getElementById('place-timer-mini');
      if (mini) mini.classList.remove('warn', 'danger');
      const ring = document.getElementById('place-ring');
      if (ring) ring.setAttribute('stroke-dashoffset', '0');
    }
    const remain = document.getElementById('remain-pill');
    if (remain) {
      const left = pl.remainingTotal();
      remain.className = 'remain-pill' + (left === 0 ? ' done' : '');
      remain.textContent = left > 0 ? t('placement.remaining', { n: left }) : '✓ ' + t('placement.ready');
    }
    if (online) updateOnlinePlaceBar();
    resizeBoardInFrame(document.getElementById('placement-board-frame'));
    hideGhost();
  }

  function hideGhost() {
    const layer = document.querySelector('#placement-board .ghost-layer');
    if (layer) layer.innerHTML = '';
  }

  function updateGhost(r, c) {
    if (state.screen !== 'placement' || !state.placement || placementLocked()) return;
    const pl = state.placement;
    const layer = document.querySelector('#placement-board .ghost-layer');
    if (!layer) return;
    const counts = pl.remainingCounts();
    const len = pl.selectedLen;
    if (!(counts[len] > 0)) { layer.innerHTML = ''; return; }
    const ori = pl.orientation;
    const ok = pl.canPlace(len, ori, r, c);
    let html = '';
    for (let i = 0; i < len; i++) {
      const rr = r + (ori === 'v' ? i : 0);
      const cc = c + (ori === 'h' ? i : 0);
      if (rr < 0 || rr >= GRID || cc < 0 || cc >= GRID) continue;
      html += '<i class="ghost-cell' + (ok ? '' : ' bad') + '" style="left:' + (cc * 10) + '%;top:' + (rr * 10) + '%"></i>';
    }
    layer.innerHTML = html;
  }

  /* ========================================================================
     Жребий
     ======================================================================== */
  function lotHTML() {
    let tokens = '';
    for (let id = 1; id <= 4; id++) {
      tokens += '<div class="lot-token p' + id + '" data-lot="' + id + '">' +
        '<span class="pbadge p' + id + '">' + ico(AVATARS[id]) + '</span>' +
        '<span class="lt-name">' + playerName(id) + '</span>' +
        '<span class="lt-sub">№' + id + '</span>' +
      '</div>';
    }
    return '<section class="screen lot-screen"><div class="lot-panel">' +
      '<div class="eyebrow centered">' + t('lot.eyebrow') + '</div>' +
      '<h1 class="lot-title">' + t('lot.title') + '</h1>' +
      '<p class="lot-sub">' + t('lot.sub') + '</p>' +
      '<div class="lot-track">' + tokens + '</div>' +
      '<div class="lot-result" id="lot-result"><span class="lot-spinning">' + ico('shuffle') + ' ' + t('lot.spinning') + '</span></div>' +
      '<div class="lot-start-wrap"><button type="button" class="btn btn-primary" id="lot-start" data-action="lot-start" disabled>' + ico('target') + '<span>' + t('lot.start') + '</span></button></div>' +
    '</div></section>';
  }

  /* ========================================================================
     Боевой экран
     ======================================================================== */
  const RING_BATTLE = 150.796;
  const RING_PLACE = 119.38;

  function battleCardHTML(id) {
    return '<article class="card p' + id + '" data-card="' + id + '">' +
      '<header class="card-head">' +
        '<span class="pbadge p' + id + '" data-badge></span>' +
        '<div class="pmeta"><div class="pname" data-pname>' + playerName(id) + '</div><div class="psub" data-psub></div></div>' +
        '<span data-tag></span>' +
      '</header>' +
      '<div class="board-frame">' +
        boardWrapHTML('<div class="board" data-board="' + id + '"></div>') +
        '<div class="coord-chip" data-chip><span>' + t('battle.coordsLabel') + '</span><b></b></div>' +
      '</div>' +
      '<div class="card-out-stamp" data-stamp hidden><span>' + t('battle.outTag') + '</span></div>' +
    '</article>';
  }

  function battleScreenHTML() {
    const game = state.game;
    const b = state.battle;
    const cur = game.currentPlayerId;
    const peekId = onlineCtx() ? onlineCtx().you : cur;
    const cards = CARD_ORDER.map((id) => battleCardHTML(id)).join('');
    return '<section class="screen battle-screen p' + cur + '" data-player="' + cur + '">' +
      '<header class="hud">' +
        '<div class="hud-left">' +
          '<span class="pbadge p' + cur + '" id="hud-badge">' + ico(AVATARS[cur]) + '</span>' +
          '<div class="hud-titles"><div class="hud-title" id="hud-title"></div><div class="hud-sub" id="hud-sub"></div></div>' +
        '</div>' +
        '<div class="hud-center">' +
          '<span class="round-pill" id="hud-round"></span>' +
          '<span class="hud-tag" id="hud-tag"></span>' +
          '<div class="timer-wrap" id="battle-timer" title="' + t('battle.timerTitle') + '">' +
            '<svg viewBox="0 0 56 56" aria-hidden="true"><circle class="ring-bg" cx="28" cy="28" r="24"/><circle class="ring-fg" id="battle-ring" cx="28" cy="28" r="24" stroke-dasharray="' + RING_BATTLE + '" stroke-dashoffset="0"/></svg>' +
            '<span class="timer-num" id="battle-timer-num">' + game.shotDuration() + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="hud-right">' +
          '<div class="timeout-pips" id="timeout-pips"><i class="tp"></i><i class="tp"></i><i class="tp"></i></div>' +
          '<button type="button" class="icon-btn" data-action="open-pause" aria-label="' + t('pause.title') + '">' + ico('pause') + '</button>' +
        '</div>' +
      '</header>' +
      '<div class="stage target-p' + game.targetId + '">' + cards + '</div>' +
      '<div class="battle-bar"><div class="bar-inner">' +
        '<div class="bar-status">' +
          '<div class="bar-line1" id="bar-line1"></div>' +
          '<div class="bar-line2" id="bar-line2"></div>' +
        '</div>' +
        '<div class="bar-actions">' +
          '<div class="shot-meter" id="shot-meter"><div class="sm-pips" id="shot-pips"><i class="sm-pip"></i><i class="sm-pip"></i><i class="sm-pip"></i></div><span class="sm-label" id="sm-label"></span></div>' +
          '<button type="button" class="peek-btn" id="peek-btn" aria-label="' + t('battle.peekHint') + '">' + ico('eye') + '<span>' + t('battle.peek') + '</span><span class="hold">' + t('common.hold') + '</span></button>' +
        '</div>' +
      '</div></div>' +
      '<div class="peek-overlay" id="peek-overlay">' +
        '<div class="peek-panel p' + peekId + '">' +
          '<div class="peek-head">' +
            '<span class="pbadge p' + peekId + '">' + ico(AVATARS[peekId]) + '</span>' +
            '<div class="peek-titles"><div class="peek-title">' + t('battle.peekTitle') + '</div><div class="peek-sub">' + t('battle.peekSub') + ' · ' + playerName(peekId) + '</div></div>' +
            '<span class="peek-warn">' + ico('eye') + ' ' + t('battle.peekWarn') + '</span>' +
          '</div>' +
          '<div class="peek-board-frame board-frame" id="peek-board-frame">' +
            boardWrapHTML('<div class="board locked" id="peek-board"></div>') +
          '</div>' +
          '<div class="peek-foot">' + ico('lock') + '<span>' + t('battle.peekHint') + '</span></div>' +
        '</div>' +
      '</div>' +
      '<div class="banner-layer" id="banner-layer"></div>' +
    '</section>';
  }

  function updateHudUI() {
    const game = state.game;
    const b = state.battle;
    if (!game || !b) return;
    const screenEl = app.querySelector('.battle-screen');
    if (!screenEl) return;
    const cur = game.currentPlayerId;
    const curPlayer = game.getPlayer(cur);
    const targetId = game.targetId;

    screenEl.classList.remove('p1', 'p2', 'p3', 'p4');
    screenEl.classList.add('p' + cur);

    const badge = document.getElementById('hud-badge');
    if (badge) {
      badge.className = 'pbadge p' + cur;
      badge.innerHTML = ico(AVATARS[cur]);
    }
    const oc = onlineCtx();
    const onlineNow = oc && state.online.phase !== 'finished' ? oc : null;
    const isMine = !!onlineNow && cur === onlineNow.you;
    const title = document.getElementById('hud-title');
    if (title) {
      if (onlineNow) title.textContent = isMine ? t('online.yourTurn', { n: targetId }) : t('online.notYourTurn', { n: cur });
      else title.textContent = t('battle.yourTurn', { n: cur });
    }
    const sub = document.getElementById('hud-sub');
    if (sub) sub.textContent = t('battle.targetIs', { n: targetId });
    const roundPill = document.getElementById('hud-round');
    if (roundPill) roundPill.textContent = t('battle.round', { n: game.round });
    const tag = document.getElementById('hud-tag');
    if (tag) {
      const round1 = game.round <= 1;
      tag.className = 'hud-tag ' + (round1 ? 'no-bonus' : 'bonus');
      tag.textContent = round1 ? t('common.noBonusShort') : t('common.bonusShort');
    }
    const pipsWrap = document.getElementById('timeout-pips');
    if (pipsWrap) {
      const streak = curPlayer ? (curPlayer.timeoutStreak || 0) : 0;
      pipsWrap.title = t('battle.timeoutPipsTitle', { n: streak });
      let ph = '';
      for (let i = 0; i < 3; i++) ph += '<i class="tp' + (i < streak ? ' on' : '') + '"></i>';
      pipsWrap.innerHTML = ph;
    }

    const line1 = document.getElementById('bar-line1');
    if (line1) {
      const line1Title = onlineNow ? (isMine ? t('online.yourTurn', { n: targetId }) : t('online.notYourTurn', { n: cur })) : t('battle.yourTurn', { n: cur });
      line1.innerHTML = '<i class="status-dot"></i><span>' + line1Title + '</span>' +
        '<span class="sep">·</span><span class="round-mini">' + t('battle.round', { n: game.round }) + '</span>' +
        '<span class="sep">·</span><span class="muted" id="bar-target">' + t('battle.targetIs', { n: targetId }) + '</span>';
    }

    const shots = game.shotsThisTurn;
    const round1 = game.round <= 1;
    const maxed = shots >= 3;
    const canNext = game.canBonusContinue(cur, false);
    let hint = '';
    let hot = false;
    let first = false;
    if (b.busy) {
      hint = t('battle.wait');
    } else if (canNext) {
      hint = t('battle.bonusNext');
      hot = true;
    } else if (round1 && shots > 0) {
      hint = t('battle.firstRoundNoBonus');
    } else if (round1) {
      hint = t('battle.firstRoundNote');
      first = true;
    } else if (maxed) {
      hint = t('battle.bonusMax');
    } else {
      hint = t('battle.bonusNote');
    }
    const line2 = document.getElementById('bar-line2');
    if (line2) {
      line2.className = 'bar-line2' + (hot ? ' hot' : '') + (first ? ' first' : '');
      line2.textContent = hint;
    }

    const pipsEl = document.getElementById('shot-pips');
    if (pipsEl) {
      let ph = '';
      for (let i = 0; i < 3; i++) {
        const fired = i < shots;
        const next = !fired && i === shots && canNext && !b.busy && !state.finished;
        let cls = 'sm-pip';
        if (fired) cls += ' fired';
        else if (next) cls += ' next';
        else cls += ' disabled';
        ph += '<i class="' + cls + '"></i>';
      }
      pipsEl.innerHTML = ph;
    }
    const smLabel = document.getElementById('sm-label');
    if (smLabel) {
      const n = b.busy ? Math.max(1, Math.min(3, shots)) : Math.min(3, shots + 1);
      smLabel.textContent = t('battle.shotOf', { n: n });
    }

    const meter = document.getElementById('shot-meter');
    if (meter) meter.title = t('battle.shotOf', { n: Math.min(3, Math.max(1, shots + (canNext ? 1 : 0))) });

    const view = b.timerView || { sec: game.shotDuration(), frac: 1 };
    paintBattleTimer(view);
  }

  function paintBattleTimer(view) {
    const wrap = document.getElementById('battle-timer');
    if (!wrap) return;
    const sec = Math.max(0, Math.ceil(view.sec));
    const num = document.getElementById('battle-timer-num');
    if (num) num.textContent = sec;
    const ring = document.getElementById('battle-ring');
    if (ring) ring.setAttribute('stroke-dashoffset', String((RING_BATTLE * (1 - clamp(view.frac, 0, 1))).toFixed(2)));
    wrap.classList.toggle('warn', sec <= 5 && sec > 3);
    wrap.classList.toggle('danger', sec <= 3);
  }

  function updateBattleUI() {
    const game = state.game;
    const b = state.battle;
    if (!game || !b) return;
    const cur = game.currentPlayerId;
    const targetId = game.targetId;
    const stage = app.querySelector('.stage');
    if (!stage) return;
    paintBattleStage();

    const octx = onlineCtx();
    const you = octx ? octx.you : 0;
    for (let i = 0; i < CARD_ORDER.length; i++) {
      const id = CARD_ORDER[i];
      const player = game.getPlayer(id);
      const absent = player.eliminatedBy === 'absent';
      const alive = !!player.alive;
      const isShooter = id === cur && alive && !absent;
      const isTarget = id === targetId && alive && !absent;
      const isOut = !alive && !absent;
      const card = stage.querySelector('[data-card="' + id + '"]');
      if (!card) continue;

      let cls = 'card p' + id;
      if (absent) cls += ' is-out is-absent';
      else {
        if (isTarget) cls += ' is-target';
        if (isShooter) cls += ' is-shooter';
        if (isOut) cls += ' is-out';
        if (!isTarget && !isShooter && !isOut) cls += ' is-other';
      }
      if (octx && id === you && !absent) cls += ' is-me';
      card.className = cls;

      const badge = card.querySelector('[data-badge]');
      if (badge) badge.innerHTML = ico(AVATARS[id]);
      const pname = card.querySelector('[data-pname]');
      if (pname) pname.textContent = absent ? t('online.absentTag') : playerName(id);

      const tagHost = card.querySelector('[data-tag]');
      if (tagHost) {
        let tagHtml = '';
        if (absent) tagHtml = '';
        else if (isOut) tagHtml = '<span class="ctag out">' + t('battle.outTag') + '</span>';
        else if (isTarget) tagHtml = '<span class="ctag target">' + t('battle.targetTag') + '</span>';
        else if (octx && id === you) tagHtml = '<span class="ctag you">' + (isShooter ? t('battle.youTag') : t('common.you')) + '</span>';
        else if (isShooter) tagHtml = '<span class="ctag you">' + (octx ? t('online.turnTag') : t('battle.youTag')) + '</span>';
        tagHost.innerHTML = tagHtml;
      }
      const psub = card.querySelector('[data-psub]');
      if (psub) {
        if (absent) psub.textContent = '';
        else if (isOut && game.isEliminatedByTimeout(player)) psub.textContent = t('battle.outTag') + ' · ' + t('battle.sunkOf', { n: game.sunkCount(player) });
        else psub.textContent = t('battle.sunkOf', { n: game.sunkCount(player) });
      }

      const board = card.querySelector('.board');
      if (board) {
        let mode = 'other';
        if (absent) mode = 'other';
        else if (octx && id === you) mode = 'own';
        else if (isOut) mode = 'eliminated';
        else if (isTarget) mode = 'target';
        else if (isShooter) mode = 'own';
        const canAim = isTarget && !b.busy && (!octx || (cur === you && octx.status === 'up'));
        board.className = 'board ' + (canAim ? 'targetable' : 'locked') + (isTarget && b.busy ? ' locked' : '');
        board.innerHTML = boardContentHTML(player, mode, { justSunkId: b.justSunk && b.justSunk.playerId === id ? b.justSunk.shipId : null });
      }
      const chip = card.querySelector('[data-chip] b');
      if (chip) chip.textContent = '';
      const stamp = card.querySelector('[data-stamp]');
      if (stamp) stamp.hidden = !isOut;
    }
    b.justSunk = null;
    updateHudUI();
  }

  function lockBattleUI() {
    const b = state.battle;
    if (!b) return;
    b.busy = true;
    const screenEl = app.querySelector('.battle-screen');
    if (!screenEl) return;
    const targetBoard = screenEl.querySelector('.card.is-target .board');
    if (targetBoard) targetBoard.classList.add('locked');
    const line2 = document.getElementById('bar-line2');
    if (line2) {
      line2.className = 'bar-line2';
      line2.textContent = t('battle.wait');
    }
    const pipsEl = document.getElementById('shot-pips');
    if (pipsEl) {
      pipsEl.querySelectorAll('.sm-pip.next').forEach((p) => {
        p.classList.remove('next');
        p.classList.add('disabled');
      });
    }
  }

  function renderPeekBoard() {
    const game = state.game;
    if (!game) return;
    const board = document.getElementById('peek-board');
    const frame = document.getElementById('peek-board-frame');
    if (!board) return;
    const octx = onlineCtx();
    const shooter = game.getPlayer(octx ? octx.you : game.currentPlayerId);
    if (!shooter) return;
    board.className = 'board locked';
    board.innerHTML = boardContentHTML(shooter, 'peek', {});
    resizeBoardInFrame(frame);
    requestAnimationFrame(() => resizeBoardInFrame(frame));
  }

  /* ========================================================================
     Экран победы
     ======================================================================== */
  function gameStandings(winnerId) {
    const game = state.game;
    const isAbsent = function (id) {
      const p = game.getPlayer(id);
      return !!(p && p.eliminatedBy === 'absent');
    };
    const order = [winnerId];
    for (let i = game.eliminationOrder.length - 1; i >= 0; i--) {
      const id = game.eliminationOrder[i];
      if (!order.includes(id) && !isAbsent(id)) order.push(id);
    }
    for (let id = 1; id <= 4; id++) if (!order.includes(id) && !isAbsent(id)) order.push(id);
    return order;
  }

  function gameoverHTML(winnerId) {
    const game = state.game;
    const octx = onlineCtx();
    const order = gameStandings(winnerId);
    let totalShots = 0, totalHits = 0, totalSunk = 0;
    for (let id = 1; id <= 4; id++) {
      const st = game.getStats(id);
      totalShots += st.shots;
      totalHits += st.hits;
      totalSunk += st.sunk;
    }
    let rows = '';
    order.forEach((id, idx) => {
      const st = game.getStats(id);
      rows += '<tr class="' + (id === winnerId ? 'winner-row' : '') + '">' +
        '<td><span class="ot-place">' + (idx + 1) + '</span></td>' +
        '<td><div class="ot-player"><span class="pbadge p' + id + '">' + ico(AVATARS[id]) + '</span><span>' + playerName(id) + '</span></div></td>' +
        '<td>' + st.shots + '</td><td>' + st.hits + '</td>' +
        '<td>' + (st.shots ? pct(st.hits, st.shots) + '%' : '—') + '</td>' +
        '<td>' + st.sunk + '</td><td><span class="ot-best">' + st.bestStreak + '</span></td>' +
      '</tr>';
    });
    return '<section class="screen gameover-screen">' +
      '<div class="confetti-layer" id="confetti-layer"></div>' +
      '<div class="over-panel">' +
        '<div class="over-crown">' + ico('crown') + '</div>' +
        '<div class="eyebrow centered over-eyebrow">' + t('gameover.eyebrow') + '</div>' +
        '<h1 class="over-title"><span>' + t('gameover.title') + '</span></h1>' +
        '<div class="over-winner"><span class="pbadge p' + winnerId + '">' + ico(AVATARS[winnerId]) + '</span><span>' + t('gameover.winnerLine', { n: winnerId }) + '</span></div>' +
        '<p class="over-sub">' + t('gameover.sub') + '</p>' +
        '<div class="over-stats">' +
          '<div class="over-stat"><div class="os-label">' + t('gameover.shots') + '</div><div class="os-val">' + totalShots + '</div></div>' +
          '<div class="over-stat"><div class="os-label">' + t('gameover.hits') + '</div><div class="os-val">' + totalHits + '</div></div>' +
          '<div class="over-stat winner"><div class="os-label">' + t('gameover.accuracy') + '</div><div class="os-val">' + (totalShots ? pct(totalHits, totalShots) + '%' : '—') + '</div></div>' +
          '<div class="over-stat winner"><div class="os-label">' + t('gameover.sunk') + '</div><div class="os-val">' + totalSunk + '</div></div>' +
        '</div>' +
        '<div class="over-table-wrap"><table class="over-table">' +
          '<thead><tr><th>' + t('gameover.place') + '</th><th>' + t('gameover.player') + '</th><th>' + t('gameover.shots') + '</th><th>' + t('gameover.hits') + '</th><th>' + t('gameover.accuracy') + '</th><th>' + t('gameover.sunk') + '</th><th>' + t('gameover.streak') + '</th></tr></thead>' +
          '<tbody>' + rows + '</tbody>' +
        '</table></div>' +
        '<div class="over-actions">' +
          '<button type="button" class="btn btn-primary btn-lg" data-action="gameover-again">' + ico('play') + '<span>' + t(octx ? 'online.rematch' : 'gameover.again') + '</span></button>' +
          '<button type="button" class="btn btn-lg" data-action="gameover-menu">' + ico('home') + '<span>' + t(octx ? 'online.leaveGame' : 'gameover.menu') + '</span></button>' +
        '</div>' +
        '<div class="over-note">' + ico('info') + '<span>' + (octx ? t('online.gameoverNote', { code: escHtml(octx.code) }) : t('gameover.statLine') + ' · ' + t('gameover.streakNote')) + '</span></div>' +
      '</div>' +
    '</section>';
  }

  /* ========================================================================
     Модальные окна
     ======================================================================== */
  function modalShell(opts) {
    return '<div class="modal-backdrop" data-action="modal-backdrop">' +
      '<div class="modal-panel ' + (opts.cls || '') + '" role="dialog" aria-modal="true" aria-label="' + opts.title + '">' +
        '<div class="modal-head">' +
          (opts.icon ? '<div class="modal-head-icon ' + (opts.iconCls || '') + '">' + ico(opts.icon) + '</div>' : '') +
          '<div class="modal-head-text"><h2 class="modal-title">' + opts.title + '</h2>' + (opts.sub ? '<p class="modal-sub">' + opts.sub + '</p>' : '') + '</div>' +
          (opts.closable === false ? '' : '<button type="button" class="modal-close" data-action="modal-close" aria-label="' + t('modal.close') + '">' + ico('x') + '</button>') +
        '</div>' +
        opts.body +
      '</div>' +
    '</div>';
  }

  function pauseModalHTML() {
    const octx = onlineCtx();
    if (octx) {
      const net = octx.status === 'up' ? '' : '<p class="pause-note online-pause-net">' + ico('wifi') + '<span>' + t(octx.status === 'connecting' ? 'online.connecting' : (SBNet.status === 'error' || SBNet.status === 'closed' ? 'online.offline' : 'online.reconnecting')) + '</span></p>';
      return '<div class="modal-backdrop" data-action="modal-backdrop">' +
        '<div class="modal-panel pause-panel pause-online" role="dialog" aria-modal="true" aria-label="' + t('online.pauseTitle') + '">' +
          '<div class="pause-icon">' + ico('pause') + '</div>' +
          '<h2 class="modal-title">' + t('online.pauseTitle') + '</h2>' +
          '<p class="modal-sub">' + t('online.pauseSub') + '</p>' +
          net +
          '<div class="pause-actions">' +
            '<button type="button" class="btn btn-primary" data-action="pause-resume">' + ico('play') + '<span>' + t('online.pauseResume') + '</span></button>' +
            '<button type="button" class="btn" data-action="open-settings">' + ico('gear') + '<span>' + t('pause.settings') + '</span></button>' +
            '<button type="button" class="btn" data-action="open-stats">' + ico('chart') + '<span>' + t('pause.stats') + '</span></button>' +
            '<button type="button" class="btn btn-danger" data-action="pause-exit">' + ico('home') + '<span>' + t('pause.exit') + '</span></button>' +
          '</div>' +
          '<p class="pause-note">' + t('online.pauseNote') + '</p>' +
        '</div>' +
      '</div>';
    }
    return '<div class="modal-backdrop" data-action="modal-backdrop">' +
      '<div class="modal-panel pause-panel" role="dialog" aria-modal="true" aria-label="' + t('pause.title') + '">' +
        '<div class="pause-icon">' + ico('pause') + '</div>' +
        '<h2 class="modal-title">' + t('pause.title') + '</h2>' +
        '<p class="modal-sub">' + t('pause.sub') + '</p>' +
        '<div class="pause-actions">' +
          '<button type="button" class="btn btn-primary" data-action="pause-resume">' + ico('play') + '<span>' + t('pause.resume') + '</span></button>' +
          '<button type="button" class="btn" data-action="open-settings">' + ico('gear') + '<span>' + t('pause.settings') + '</span></button>' +
          '<button type="button" class="btn" data-action="open-stats">' + ico('chart') + '<span>' + t('pause.stats') + '</span></button>' +
          '<button type="button" class="btn btn-danger" data-action="pause-exit">' + ico('home') + '<span>' + t('pause.exit') + '</span></button>' +
        '</div>' +
        '<p class="pause-note">' + t('pause.exitNote') + '</p>' +
      '</div>' +
    '</div>';
  }

  function confirmExitModalHTML() {
    const octx = onlineCtx();
    if (octx) {
      return '<div class="modal-backdrop" data-action="modal-backdrop">' +
        '<div class="modal-panel small confirm-panel" role="dialog" aria-modal="true" aria-label="' + t('online.exitTitle') + '">' +
          '<div class="pause-icon">' + ico('home') + '</div>' +
          '<h2 class="modal-title">' + t('online.exitTitle') + '</h2>' +
          '<p class="modal-sub">' + t('online.exitSub') + '</p>' +
          '<div class="confirm-actions">' +
            '<button type="button" class="btn" data-action="modal-close">' + t('online.exitNo') + '</button>' +
            '<button type="button" class="btn btn-danger" data-action="confirm-exit-yes">' + t('online.exitYes') + '</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    }
    return '<div class="modal-backdrop" data-action="modal-backdrop">' +
      '<div class="modal-panel small confirm-panel" role="dialog" aria-modal="true" aria-label="' + t('pause.confirmTitle') + '">' +
        '<div class="pause-icon">' + ico('home') + '</div>' +
        '<h2 class="modal-title">' + t('pause.confirmTitle') + '</h2>' +
        '<p class="modal-sub">' + t('pause.confirmSub') + '</p>' +
        '<div class="confirm-actions">' +
          '<button type="button" class="btn" data-action="modal-close">' + t('pause.confirmNo') + '</button>' +
          '<button type="button" class="btn btn-danger" data-action="confirm-exit-yes">' + t('pause.confirmYes') + '</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function confirmResetStatsModalHTML() {
    return '<div class="modal-backdrop" data-action="modal-backdrop">' +
      '<div class="modal-panel small confirm-panel" role="dialog" aria-modal="true" aria-label="' + t('stats.reset') + '">' +
        '<div class="pause-icon">' + ico('trash') + '</div>' +
        '<h2 class="modal-title">' + t('stats.reset') + '</h2>' +
        '<p class="modal-sub">' + t('stats.resetConfirm') + '</p>' +
        '<div class="confirm-actions">' +
          '<button type="button" class="btn" data-action="modal-close">' + t('common.cancel') + '</button>' +
          '<button type="button" class="btn btn-danger" data-action="confirm-reset-stats-yes">' + t('stats.resetYes') + '</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function segButtons(action, items, current) {
    return items.map((it) =>
      '<button type="button" class="' + (it.value === current ? 'active' : '') + '" data-action="' + action + '" data-value="' + it.value + '">' + it.label + '</button>'
    ).join('');
  }

  function settingsModalHTML() {
    const s = state.settings;
    const toggle = (key, labelKey, subKey) =>
      '<div class="setting-row">' +
        '<div class="setting-info"><div class="setting-name">' + t('settings.' + labelKey) + '</div><div class="setting-sub">' + t('settings.' + subKey) + '</div></div>' +
        '<label class="switch"><input type="checkbox" data-setting="' + key + '"' + (s[key] ? ' checked' : '') + ' aria-label="' + t('settings.' + labelKey) + '"><span class="track"></span></label>' +
      '</div>';
    const body =
      toggle('sound', 'sound', 'soundSub') +
      toggle('music', 'music', 'musicSub') +
      toggle('vibration', 'vibration', 'vibrationSub') +
      '<div class="setting-row">' +
        '<div class="setting-info"><div class="setting-name">' + t('settings.speed') + '</div><div class="setting-sub">' + t('settings.speedSub') + '</div></div>' +
        '<div class="segmented">' + segButtons('set-speed', [
          { value: 'fast', label: t('settings.fast') },
          { value: 'normal', label: t('settings.normal') },
          { value: 'slow', label: t('settings.slow') }
        ], s.speed) + '</div>' +
      '</div>' +
      '<div class="setting-row">' +
        '<div class="setting-info"><div class="setting-name">' + t('settings.language') + '</div><div class="setting-sub">' + t('settings.languageSub') + '</div></div>' +
        '<div class="segmented">' + segButtons('set-lang', [
          { value: 'ru', label: t('settings.langRu') },
          { value: 'en', label: t('settings.langEn') }
        ], s.lang) + '</div>' +
      '</div>' +
      '<div class="settings-reset-row"><button type="button" class="btn btn-sm btn-ghost" data-action="reset-settings">' + ico('rotate') + '<span>' + t('settings.reset') + '</span></button></div>' +
      '<p class="modal-note">' + ico('shield') + '<span>' + t('settings.autoSave') + '</span></p>';
    return modalShell({ cls: 'wide', icon: 'gear', title: t('settings.title'), sub: t('settings.sub'), body: body });
  }

  function statsModalHTML() {
    const tab = state.statsTab;
    let tabs = '<button type="button" class="stats-tab' + (tab === 'overall' ? ' active' : '') + '" data-action="stats-tab" data-tab="overall">' + t('stats.overall') + '</button>';
    for (let id = 1; id <= 4; id++) {
      tabs += '<button type="button" class="stats-tab player-tab p' + id + (tab === String(id) ? ' active' : '') + '" data-action="stats-tab" data-tab="' + id + '">' +
        '<i class="tab-dot"></i><span>' + t('stats.playerTab', { n: id }) + '</span></button>';
    }
    let body = '';
    const overall = state.stats.overall;
    if (tab === 'overall') {
      if (overall.games === 0) {
        body += '<div class="stats-empty">' + t('stats.noData') + '</div>';
      } else {
        body += '<div class="stats-grid">' +
          '<div class="stat-card"><div class="stat-label">' + t('stats.games') + '</div><div class="stat-value">' + overall.games + '</div><div class="stat-note">' + t('stats.gamesNote') + '</div></div>' +
          '<div class="stat-card accent"><div class="stat-label">' + t('stats.accuracy') + '</div><div class="stat-value">' + (overall.shots ? pct(overall.hits, overall.shots) + '%' : '—') + '</div><div class="stat-note">' + t('stats.totalShots', { n: overall.shots }) + '</div></div>' +
          '<div class="stat-card"><div class="stat-label">' + t('stats.sunk') + '</div><div class="stat-value">' + overall.sunk + '</div><div class="stat-note">' + t('stats.sunkShort') + '</div></div>' +
          '<div class="stat-card"><div class="stat-label">' + t('stats.streak') + '</div><div class="stat-value">' + overall.bestStreak + '</div><div class="stat-note">' + t('stats.streak') + '</div></div>' +
        '</div>';
        const maxWins = Math.max(1, ...state.stats.players.map((p) => p.wins));
        let rows = '';
        for (let i = 0; i < 4; i++) {
          const id = i + 1;
          const p = state.stats.players[i];
          const w = Math.round((p.wins / maxWins) * 100);
          rows += '<div class="win-row p' + id + '">' +
            '<span class="pbadge p' + id + '">' + ico(AVATARS[id]) + '</span>' +
            '<span class="win-name">' + playerName(id) + '</span>' +
            '<span class="win-bar"><i style="width:' + w + '%"></i></span>' +
            '<span class="win-count">' + p.wins + '</span>' +
          '</div>';
        }
        body += '<div class="wins-block"><div class="wins-title">' + t('stats.winsByPlayer') + '</div>' + rows + '</div>';
      }
    } else {
      const idx = Number(tab) - 1;
      const p = state.stats.players[idx];
      if (!p || p.games === 0) {
        body += '<div class="stats-empty">' + t('stats.noData') + '</div>';
      } else {
        body += '<div class="stats-grid">' +
          '<div class="stat-card player-accent p' + (idx + 1) + '"><div class="stat-label">' + t('stats.games') + '</div><div class="stat-value">' + p.games + '</div><div class="stat-note">' + t('stats.ofGames', { n: p.games, m: Math.max(p.games, state.stats.overall.games) }) + '</div></div>' +
          '<div class="stat-card accent"><div class="stat-label">' + t('stats.wins') + '</div><div class="stat-value">' + p.wins + '</div><div class="stat-note">' + t('stats.winRate') + ' · ' + pct(p.wins, p.games) + '%</div></div>' +
          '<div class="stat-card player-accent p' + (idx + 1) + '"><div class="stat-label">' + t('stats.accuracy') + '</div><div class="stat-value">' + (p.shots ? pct(p.hits, p.shots) + '%' : '—') + '</div><div class="stat-note">' + t('stats.totalShots', { n: p.shots }) + '</div></div>' +
          '<div class="stat-card"><div class="stat-label">' + t('stats.sunk') + '</div><div class="stat-value">' + p.sunk + '</div><div class="stat-note">' + t('stats.sunkShort') + '</div></div>' +
          '<div class="stat-card"><div class="stat-label">' + t('stats.streak') + '</div><div class="stat-value">' + p.bestStreak + '</div><div class="stat-note">' + t('stats.streak') + '</div></div>' +
          '<div class="stat-card"><div class="stat-label">' + t('stats.winRate') + '</div><div class="stat-value">' + pct(p.wins, p.games) + '%</div><div class="stat-note">' + p.wins + ' / ' + p.games + '</div></div>' +
        '</div>';
      }
    }
    body += '<div class="stats-notes"><span>' + t('stats.accuracyNote') + '</span><span>' + t('stats.streakNote') + '</span></div>';
    body += '<div class="stats-footer">' +
      '<button type="button" class="btn btn-sm stats-reset" data-action="open-reset-stats"' + (overall.games === 0 ? ' disabled' : '') + '>' + ico('trash') + '<span>' + t('stats.reset') + '</span></button>' +
    '</div>';
    const inner = '<div class="stats-tabs">' + tabs + '</div>' + body;
    return modalShell({ cls: 'stats-panel', icon: 'chart', title: t('stats.title'), sub: t('stats.sub'), body: inner });
  }

  function rulesModalHTML() {
    const items = list('rules.items').map((x) => '<li>' + x + '</li>').join('');
    const body = '<ol class="rules-list">' + items + '</ol>' +
      '<div class="modal-actions"><button type="button" class="btn btn-primary" data-action="modal-close">' + ico('check') + '<span>' + t('rules.close') + '</span></button></div>';
    return modalShell({ cls: 'rules-panel', icon: 'book', iconCls: 'gold', title: t('rules.title'), sub: t('rules.sub'), body: body });
  }

  function modalMarkup(entry) {
    switch (entry.type) {
      case 'pause': return pauseModalHTML();
      case 'confirm-exit': return confirmExitModalHTML();
      case 'confirm-reset-stats': return confirmResetStatsModalHTML();
      case 'settings': return settingsModalHTML();
      case 'stats': return statsModalHTML();
      case 'rules': return rulesModalHTML();
      case 'online': return onlineModalHTML();
      default: return '';
    }
  }

  /* ========================================================================
     Модальные окна: стек и пауза таймера
     ======================================================================== */
  function syncTimerPauses() {
    const timer = state.timer;
    if (!timer) return;
    if (state.modals.length > 0) timer.pause('modal'); else timer.resume('modal');
    if (document.hidden) timer.pause('hidden'); else timer.resume('hidden');
  }

  function renderModal() {
    const top = state.modals[state.modals.length - 1];
    if (top) {
      modalRoot.innerHTML = modalMarkup(top);
      document.body.classList.add('modal-open');
    } else {
      modalRoot.innerHTML = '';
      document.body.classList.remove('modal-open');
    }
    syncTimerPauses();
    const panel = modalRoot.querySelector('.modal-panel');
    if (panel) panel.scrollTop = 0;
    if (!state.modals.length && state.pendingRelocalize) {
      state.pendingRelocalize = false;
      relocalizeScreen();
    }
  }

  function openModal(type, data) {
    if (type === 'pause' && state.modals.length > 0) return;
    state.modals.push({ type: type, data: data || null });
    renderModal();
    SFX('click');
  }

  function closeModal() {
    if (!state.modals.length) return;
    const top = state.modals[state.modals.length - 1];
    if (top && top.type === 'online') abortOnlineUi();
    state.modals.pop();
    renderModal();
  }

  function closeAllModals() {
    if (!state.modals.length && !modalRoot.innerHTML) return;
    if (state.modals.some(function (m) { return m.type === 'online'; })) abortOnlineUi();
    state.modals = [];
    modalRoot.innerHTML = '';
    document.body.classList.remove('modal-open');
    syncTimerPauses();
    if (state.pendingRelocalize) {
      state.pendingRelocalize = false;
      relocalizeScreen();
    }
  }

  function stopTimer() {
    if (state.timer) {
      state.timer.stop();
      state.timer = null;
    }
  }

  function setScreen(name) {
    state.screen = name;
    document.body.dataset.screen = name;
  }

  /* ========================================================================
     Онлайн-игра: лобби, сетевые события, синхронизация с сервером
     ======================================================================== */
  const FATAL_NET_CODES = ['bad_code', 'not_found', 'room_full', 'in_progress', 'seat_lost'];

  function onlineCtx() { return state.online || null; }

  function onlineSnapshotMe() {
    const o = state.online;
    const fallback = { id: o ? o.you : 0, connected: false, isHost: false, ready: false };
    if (!o || !o.state || !Array.isArray(o.state.players)) return fallback;
    for (let i = 0; i < o.state.players.length; i++) {
      const p = o.state.players[i];
      if (p && p.id === o.you) return p;
    }
    return fallback;
  }

  function onlinePlacementCounts() {
    const o = state.online;
    const st = o && o.state;
    if (!st || !Array.isArray(st.players)) return { ready: 0, connected: 0 };
    let connected = 0;
    for (let i = 0; i < st.players.length; i++) if (st.players[i].connected) connected += 1;
    const ready = st.placement && typeof st.placement.readyCount === 'number' ? st.placement.readyCount : 0;
    return { ready: ready, connected: Math.max(connected, ready) };
  }

  function onlinePlacementReady() {
    const o = state.online;
    return !!(o && o.phase === 'placement' && o.state && o.state.placement && o.state.placement.myReady);
  }

  function placementLocked() {
    return !!(state.placementBusy || onlinePlacementReady());
  }

  function updateOnlinePlaceBar() {
    const el = document.getElementById('online-place-bar');
    if (!el) return;
    const o = state.online;
    const st = o && o.state;
    if (!o || o.phase !== 'placement' || state.screen !== 'placement' || !st || !Array.isArray(st.players)) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    let chips = '';
    let ready = 0;
    let connected = 0;
    for (let i = 0; i < st.players.length; i++) {
      const p = st.players[i];
      if (!p) continue;
      const isYou = p.id === o.you;
      let isReady = !!p.ready;
      if (isYou && state.placementBusy) isReady = true;
      if (p.connected) connected += 1;
      if (isReady) ready += 1;
      let stateCls = 'is-wait';
      let stateTxt = t('online.readyWaiting');
      if (!p.connected && !isReady) { stateCls = 'is-off'; stateTxt = t('online.offlineSeat'); }
      else if (isReady) { stateCls = 'is-ready'; stateTxt = t('online.readyDone'); }
      chips += '<div class="opb-chip p' + p.id + ' ' + stateCls + (isYou ? ' is-you' : '') + '">' +
        '<span class="opb-avatar"><span class="pbadge p' + p.id + '">' + ico(AVATARS[p.id]) + '</span></span>' +
        '<span class="opb-name">' + playerName(p.id) + '</span>' +
        '<span class="opb-state">' + ico(isReady ? 'check' : (p.connected ? 'clock' : 'wifi')) + '<span>' + stateTxt + '</span></span>' +
        (isYou ? '<span class="opb-you">' + t('online.youReadyTag') + '</span>' : '') +
      '</div>';
    }
    el.hidden = false;
    el.innerHTML = '<div class="opb-head">' + ico('users') + '<span>' + t('online.readyTitle') + '</span>' +
      '<span class="opb-count">' + t('online.waitOthers', { n: ready, m: Math.max(connected, ready) }) + '</span></div>' +
      '<div class="opb-chips">' + chips + '</div>';
  }

  function onlineErrKey(code) {
    switch (code) {
      case 'bad_code': return 'online.errBadCode';
      case 'not_found': return 'online.errNotFound';
      case 'room_full': return 'online.errRoomFull';
      case 'in_progress': return 'online.errInProgress';
      case 'seat_lost': return 'online.errSeatLost';
      case 'connect_failed': return 'online.errConnectFailed';
      case 'unavailable': return 'online.errUnavailable';
      case 'not_enough': return 'online.errNotEnough';
      default: return 'online.errServer';
    }
  }

  function escHtml(s) {
    return String(s).replace(/[&<>"']/g, function (ch) {
      return ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;';
    });
  }

  function roomLink(code) {
    return location.origin + location.pathname + '?room=' + encodeURIComponent(code);
  }
  function setRoomInURL(code) {
    try {
      const url = new URL(location.href);
      url.searchParams.set('room', code);
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch (err) { /* ignore */ }
  }
  function clearRoomInURL() {
    try {
      const url = new URL(location.href);
      if (url.searchParams.has('room')) {
        url.searchParams.delete('room');
        history.replaceState(null, '', url.pathname + url.search + url.hash);
      }
    } catch (err) { /* ignore */ }
  }
  function roomFromURL() {
    try {
      const raw = new URLSearchParams(location.search).get('room');
      const digits = raw ? String(raw).replace(/\D/g, '') : '';
      return digits.length === 4 ? digits : '';
    } catch (err) { return ''; }
  }

  /* Собирает теневую копию партии из снимка сервера (только разрешённые данные) */
  function buildShadowGame(gs) {
    if (gs && gs.game && typeof gs.game === 'object') gs = gs.game; // принимаем и снимок комнаты целиком
    const game = new SBEngine.Game();
    game.started = true;
    game.currentPlayerId = gs.currentPlayerId;
    game.targetId = gs.targetId;
    game.round = gs.round || 1;
    game.shotsThisTurn = gs.shotsThisTurn || 0;
    game.eliminationOrder = Array.isArray(gs.eliminationOrder) ? gs.eliminationOrder.slice() : [];
    game.actedThisRound = new Set();
    game.matchStats = (Array.isArray(gs.matchStats) ? gs.matchStats : []).map(function (s) {
      return { shots: s.shots || 0, hits: s.hits || 0, sunk: s.sunk || 0, turnStreak: s.turnStreak || 0, bestStreak: s.bestStreak || 0 };
    });
    while (game.matchStats.length < 4) game.matchStats.push({ shots: 0, hits: 0, sunk: 0, turnStreak: 0, bestStreak: 0 });
    const src = Array.isArray(gs.players) ? gs.players : [];
    for (let i = 0; i < game.players.length; i++) {
      const p = game.players[i];
      let sp = null;
      for (let j = 0; j < src.length; j++) if (src[j] && src[j].id === p.id) { sp = src[j]; break; }
      if (!sp) continue;
      p.alive = !!sp.alive;
      p.shots = {};
      if (sp.shots) {
        const keys = Object.keys(sp.shots);
        for (let k = 0; k < keys.length; k++) {
          const sh = sp.shots[keys[k]];
          p.shots[keys[k]] = { result: sh.result, random: !!sh.random };
        }
      }
      p.timeoutStreak = sp.timeoutStreak || 0;
      p.eliminatedBy = sp.eliminatedBy || null;
      p.eliminatedAt = sp.eliminatedAt || null;
      p.lastTargetId = sp.lastTargetId || null;
      p.ships = (Array.isArray(sp.ships) ? sp.ships : []).map(function (s) {
        return {
          id: s.id, len: s.len, orientation: s.orientation, r: s.r, c: s.c,
          cells: (s.cells || []).map(function (x) { return { r: x.r, c: x.c }; }),
          hits: (s.hits || []).map(Boolean),
          sunk: !!s.sunk
        };
      });
    }
    return game;
  }

  /* --- Буфер обмена --- */
  async function copyText(text, toastKey, vars) {
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch (err) { ok = false; }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.top = '0';
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, ta.value.length);
        ok = document.execCommand('copy');
        ta.remove();
      } catch (err) { ok = false; }
    }
    if (ok) showToast(t(toastKey, vars), 'good', 2000);
    else showToast(t('online.copyFail'), 'error', 2600);
  }

  /* --- Баннер состояния связи --- */
  function updateNetBanner() {
    const el = document.getElementById('net-banner');
    if (!el) return;
    const o = state.online;
    if (!o || o.status === 'up' || o.status === 'connecting') {
      el.hidden = true;
      el.textContent = '';
      el.className = 'net-banner';
      return;
    }
    const st = (window.SBNet && SBNet.status) || '';
    const offline = st === 'error' || st === 'closed' || st === 'idle';
    el.hidden = false;
    el.className = 'net-banner ' + (offline ? 'is-offline' : 'is-reconnect');
    el.innerHTML = ico(offline ? 'info' : 'wifi') + '<span>' + t(offline ? 'online.offline' : 'online.reconnecting') + '</span>';
  }

  function refreshOnlineScreenForStatus() {
    const o = state.online;
    if (!o) return;
    if (state.screen === 'lobby' && o.state) {
      const wrap = document.getElementById('lobby-wrap');
      if (wrap) wrap.innerHTML = lobbyInnerHTML();
    } else if (state.screen === 'battle' && state.battle) {
      state.battle.busy = false;
      updateBattleUI();
    } else if (state.screen === 'placement') {
      updatePlacementUI();
    }
  }

  function onNetStatus(status) {
    const o = state.online;
    if (!o) return;
    if (status === 'reconnecting' || status === 'error' || status === 'closed') {
      o.status = 'down';
      updateNetBanner();
      refreshOnlineScreenForStatus();
    }
  }

  function onNetMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.t) {
      case 'welcome': onWelcome(msg); break;
      case 'state': onNetState(msg); break;
      case 'error': onNetError(msg); break;
      case 'local-error': onNetLocalError(msg); break;
      default: break;
    }
  }

  function onNetError(msg) {
    const code = msg.code || 'server_error';
    const key = onlineErrKey(code);
    const o = state.online;
    if (o) {
      if (FATAL_NET_CODES.indexOf(code) !== -1) {
        const c = o.code;
        try { SBNet.close(); } catch (err) { /* ignore */ }
        try { SBNet.forgetSession(c); } catch (err2) { /* ignore */ }
        goMenu({ intro: false });
        showToast(t(key), 'error', 4200);
        return;
      }
      if (code === 'not_enough') {
        o.rematchPending = false;
        const btn = document.querySelector('[data-action="gameover-again"]');
        if (btn) btn.disabled = false;
      }
      showToast(t(key), 'error', 3200);
      return;
    }
    if (state.onlineUi) {
      state.onlineUi.busy = false;
      state.onlineUi.error = key;
      if (state.modals.some(function (m) { return m.type === 'online'; })) renderModal();
      else if (state.screen === 'menu') { state.modals.push({ type: 'online', data: null }); renderModal(); }
    }
  }

  function onNetLocalError(msg) {
    if (state.online) return; // сессия уже установлена — такой ошибки быть не должно
    const ui = state.onlineUi || { mode: 'join', code: state.onlinePrefill || '', error: null, busy: false, invitedCode: state.onlinePrefill || null };
    ui.busy = false;
    ui.error = onlineErrKey(msg.code || 'connect_failed');
    state.onlineUi = ui;
    if (state.modals.some(function (m) { return m.type === 'online'; })) renderModal();
    else if (state.screen === 'menu') { state.modals.push({ type: 'online', data: null }); renderModal(); }
  }

  function onWelcome(msg) {
    const existing = state.online;
    if (existing && existing.code === String(msg.code) && existing.you === Number(msg.playerId) && !existing.leaving) {
      // Переподключение к той же комнате
      existing.token = msg.token;
      if (Array.isArray(msg.lan)) existing.lan = msg.lan;
      return;
    }
    const code = String(msg.code);
    state.onlinePrefill = null;
    state.online = {
      code: code,
      token: msg.token,
      you: Number(msg.playerId) || 1,
      lan: Array.isArray(msg.lan) ? msg.lan : [],
      phase: null,
      viewPhase: null,
      status: 'connecting',
      everUp: false,
      hostId: 0,
      state: null,
      latest: null,
      inbox: [],
      draining: false,
      appliedSeq: 0,
      game: null,
      placementSent: false,
      gameoverRecorded: false,
      rematchPending: false,
      leaving: false
    };
    state.onlineUi = null;
    if (state.modals.some(function (m) { return m.type === 'online'; })) {
      state.modals = state.modals.filter(function (m) { return m.type !== 'online'; });
      renderModal();
    }
    setRoomInURL(code);
    updateNetBanner();
  }

  function onNetState(msg) {
    const o = state.online;
    const st = msg.state;
    if (!o || !st || typeof st !== 'object') return;
    const entry = {
      state: st,
      event: msg.event && typeof msg.event === 'object' ? msg.event : null,
      now: Number(msg.now) || Date.now(),
      at: performance.now()
    };
    const wasDown = o.status !== 'up';
    o.status = 'up';
    o.you = st.you;
    o.hostId = st.hostId;
    o.phase = st.phase;
    if (!o.state || st.seq >= o.state.seq) o.state = st;
    if (!o.latest || st.seq >= o.latest.state.seq) o.latest = entry;
    updateNetBanner();
    if (wasDown && o.everUp) showToast(t('online.reconnected'), 'good', 1900);
    o.everUp = true;

    if (st.phase === 'lobby') {
      o.inbox.length = 0;
      o.appliedSeq = st.seq;
      renderLobby(o, st);
      return;
    }
    if (st.phase === 'placement') {
      o.inbox.length = 0;
      if (o.viewPhase === 'placement' && state.screen === 'placement' && state.placement) {
        applyOnlinePlacementSnapshot(o, st, entry);
      } else {
        enterOnlinePlacement(o, st, entry);
      }
      return;
    }
    // battle / finished
    if (o.viewPhase === 'lobby' || o.viewPhase === 'placement' || o.viewPhase === null) {
      o.inbox.length = 0;
      hardResync(o, entry);
      return;
    }
    o.phase = st.phase;
    o.inbox.push(entry);
    drainOnlineInbox(o);
  }

  async function drainOnlineInbox(o) {
    if (o.draining) return;
    o.draining = true;
    try {
      while (state.online === o && o.inbox.length) {
        const entry = o.inbox.shift();
        await processOnlineEntry(o, entry);
      }
    } finally {
      if (state.online === o) o.draining = false;
    }
  }

  async function processOnlineEntry(o, entry) {
    if (state.online !== o) return;
    const st = entry.state;
    const ev = entry.event;
    if (st.phase === 'lobby') {
      o.inbox.length = 0;
      o.appliedSeq = st.seq;
      renderLobby(o, st);
      return;
    }
    if (st.phase === 'placement') {
      o.inbox.length = 0;
      if (o.viewPhase === 'placement' && state.screen === 'placement' && state.placement) applyOnlinePlacementSnapshot(o, st, entry);
      else enterOnlinePlacement(o, st, entry);
      return;
    }
    if (!ev) {
      if (o.viewPhase === 'finished' && state.screen === 'gameover' && st.phase === 'finished') return;
      if (o.game && st.seq <= o.appliedSeq && (o.viewPhase === 'battle' || o.viewPhase === 'finished')) return;
      hardResync(o, entry);
      return;
    }
    if (ev.seq <= o.appliedSeq) return; // уже применено
    if (ev.seq === o.appliedSeq + 1 && (o.game || ev.type === 'battleStart')) {
      await applyOnlineEvent(o, ev, entry);
    } else {
      hardResync(o, entry);
    }
  }

  function hardResync(o, entry) {
    const st = entry.state;
    const ev = entry.event;
    // Оставляем в очереди только события новее снимка
    o.inbox = o.inbox.filter(function (e) { return e === entry || (e.event && e.event.seq > st.seq); });
    o.appliedSeq = st.seq;
    o.phase = st.phase;
    if (st.phase === 'battle') {
      const keep = o.viewPhase === 'battle' && state.screen === 'battle' && !!state.battle;
      o.game = buildShadowGame(st);
      state.game = o.game;
      enterOnlineBattle(o, st, entry, ev && ev.type === 'battleStart' ? ev : null, keep);
    } else if (st.phase === 'finished') {
      o.game = buildShadowGame(st);
      state.game = o.game;
      finishOnlineGame(st.winnerId, st, o);
    } else if (st.phase === 'placement') {
      enterOnlinePlacement(o, st, entry);
    } else if (st.phase === 'lobby') {
      renderLobby(o, st);
    }
  }

  function onlineAliveToastToken(o) { return o ? o.code : ''; }

  async function applyOnlineEvent(o, ev, entry) {
    const st = entry.state;
    const token = state.matchToken;
    const still = function () { return state.online === o && token === state.matchToken; };

    if (ev.type === 'battleStart') {
      o.game = buildShadowGame(st);
      state.game = o.game;
      o.appliedSeq = st.seq;
      o.phase = st.phase;
      enterOnlineBattle(o, st, entry, ev, false);
      return;
    }

    if (ev.type === 'duelTimeout') {
      o.game = buildShadowGame(st);
      state.game = o.game;
      o.appliedSeq = st.seq;
      o.phase = st.phase;
      if (state.screen === 'battle' && state.battle) {
        const b = state.battle;
        b.busy = true;
        closePeek(true);
        updateBattleUI();
        const pips = document.getElementById('timeout-pips');
        if (pips) {
          pips.classList.remove('shake');
          void pips.offsetWidth;
          pips.classList.add('shake');
        }
        SFX('eliminate');
        vibrate([130, 60, 160]);
        await wait(Math.round(380 * sf()));
        if (!still()) return;
        await showBanner({ title: t('battle.thirdTimeoutDuel', { n: ev.shooter, winner: ev.winnerId }), icon: 'clock', kind: 'danger', wide: true, duration: 1750 });
        if (!still()) return;
      }
      finishOnlineGame(ev.winnerId || st.winnerId, st, o);
      return;
    }

    if (ev.type === 'shot') {
      const b = state.battle;
      if (state.screen !== 'battle' || !b) { hardResync(o, entry); return; }
      b.busy = true;
      b.shotInfo = { shooter: ev.shooter, target: ev.target, r: ev.r, c: ev.c, timeout: !!ev.random };
      lockBattleUI();

      // Плавный зум только на карте защищающегося — на всех клиентах одинаково.
      const zoomInMs = startDefenderZoom(ev.target);
      if (zoomInMs > 0) await wait(zoomInMs);
      if (!still()) return;
      if (state.screen !== 'battle' || state.battle !== b) return;

      // Геометрия считается уже по увеличенному полю, чтобы ракета попала точно в клетку.
      const fromPt = getShooterOrigin();
      const rect = getTargetCellRect(ev.target, ev.r, ev.c);
      const toPt = rect
        ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
        : { x: window.innerWidth / 2, y: window.innerHeight * 0.42 };
      const cellSize = Math.max(16, (rect && rect.width) || 24);

      // Применяем новый снимок сервера
      o.game = buildShadowGame(st);
      state.game = o.game;
      o.appliedSeq = st.seq;
      o.phase = st.phase;
      SFX('rocket');
      vibrate(14);
      const rocketDur = Math.max(420, Math.round(940 * sf()));
      await flyRocket(fromPt, toPt, rocketDur, token);
      if (!still()) return;
      if (state.screen !== 'battle' || state.battle !== b) return;

      onImpactFx({ result: ev.result }, toPt, cellSize, !!ev.random);
      if (ev.sunkShipId) b.justSunk = { playerId: ev.target, shipId: ev.sunkShipId };
      updateBattleUI();

      // Очередь событий ждёт, пока отыграет анимация выстрела (всплеск / взрыв / пожар).
      const settleMs = shotFxSettleMs(ev.result);
      if (settleMs > 0) {
        await wait(settleMs);
        if (!still()) return;
        if (state.screen !== 'battle' || state.battle !== b) return;
      }

      if (ev.random) {
        const sub = t(ev.result === 'miss' ? 'battle.timeoutShotMiss' : 'battle.timeoutShotHit', { coord: coordLabel(ev.r, ev.c) });
        await showBanner({ title: t('battle.timeout'), sub: sub, icon: 'clock', kind: 'info', duration: 900 });
        if (!still()) return;
      }
      if (ev.result === 'sunk') {
        await showBanner({ title: t('battle.sunkShip'), icon: 'flame', kind: 'danger', duration: 900 });
        if (!still()) return;
      }
      if (ev.targetEliminated) {
        await showBanner({ title: t('battle.playerOut', { n: ev.target }), icon: 'skull', kind: 'danger', duration: 1050 });
        if (!still()) return;
      }
      if (ev.shooterEliminated) {
        SFX('eliminate');
        vibrate([130, 60, 160]);
        b.justSunk = null;
        updateBattleUI();
        await showBanner({ title: t('battle.thirdTimeout', { n: ev.shooter }), icon: 'clock', kind: 'danger', wide: true, duration: 1600 });
        if (!still()) return;
      }

      // Снимаем зум перед возвратом хода или финалом партии.
      const zoomOutMs = stopDefenderZoom();
      if (zoomOutMs > 0) {
        await wait(zoomOutMs);
        if (!still()) return;
        if (state.screen !== 'battle' || state.battle !== b) return;
      }

      if (st.phase === 'finished') {
        finishOnlineGame(st.winnerId || ev.winnerId, st, o);
        return;
      }
      if (ev.retargetedTo && ev.shooter === o.you) {
        await showBanner({
          title: t('battle.targetChanged', { old: ev.target, new: ev.retargetedTo }),
          sub: ev.duel ? t('battle.targetDuelHint') : '',
          icon: 'target', kind: 'info', wide: true, duration: 1500
        });
        if (!still()) return;
      }
      if (ev.advanced && ev.targetChanged && ev.nextPlayerId === o.you) {
        await showBanner({
          title: t('battle.targetChanged', { old: ev.targetChangedFrom, new: ev.targetId }),
          sub: ev.duel ? t('battle.targetDuelHint') : '',
          icon: 'target', kind: 'info', wide: true, duration: 1500
        });
        if (!still()) return;
      }
      b.busy = false;
      b.justSunk = null;
      updateBattleUI();
      armOnlineBattleTimer(st, entry);
      return;
    }

    // skip и прочие служебные события — просто синхронизируемся со снимком
    o.game = buildShadowGame(st);
    state.game = o.game;
    o.appliedSeq = st.seq;
    o.phase = st.phase;
    if (st.phase === 'finished') {
      finishOnlineGame(st.winnerId, st, o);
    } else if (state.screen === 'battle' && state.battle) {
      state.battle.busy = false;
      updateBattleUI();
      armOnlineBattleTimer(st, entry);
    } else {
      hardResync(o, entry);
    }
  }

  /* --- Экран лобби --- */
  function lobbySeatHTML(id, st) {
    const o = state.online;
    let p = null;
    for (let i = 0; i < st.players.length; i++) if (st.players[i] && st.players[i].id === id) { p = st.players[i]; break; }
    if (!p) {
      return '<div class="lobby-seat is-empty">' +
        '<span class="ls-avatar"><span class="pbadge p' + id + ' is-ghost">' + ico(AVATARS[id]) + '</span></span>' +
        '<span class="ls-info"><span class="ls-name">' + t('online.seatEmpty') + '</span><span class="ls-tags"><span class="ls-tag dim">' + ico('clock') + t('online.waiting') + '</span></span></span>' +
      '</div>';
    }
    const isYou = p.id === o.you;
    const tags = [];
    if (isYou) tags.push('<span class="ls-tag you">' + t('online.you') + '</span>');
    if (p.isHost) tags.push('<span class="ls-tag host">' + ico('crown') + t('online.host') + '</span>');
    else tags.push('<span class="ls-tag">' + t('online.guest') + '</span>');
    if (!p.connected) tags.push('<span class="ls-tag off">' + ico('clock') + t('online.offlineSeat') + '</span>');
    return '<div class="lobby-seat p' + id + (isYou ? ' is-you' : '') + (p.connected ? '' : ' is-offline') + (p.isHost ? ' is-host' : '') + '">' +
      '<span class="ls-avatar"><span class="pbadge p' + id + '">' + ico(AVATARS[id]) + '</span></span>' +
      '<span class="ls-info"><span class="ls-name">' + playerName(id) + '</span><span class="ls-tags">' + tags.join('') + '</span></span>' +
      (p.connected ? '<span class="ls-check">' + ico('check') + '</span>' : '') +
    '</div>';
  }

  function lobbyInnerHTML() {
    const o = state.online;
    const st = o.state;
    const code = o.code;
    const link = roomLink(code);
    const players = st.players || [];
    const n = players.length;
    const minPlayers = st.minPlayers || 2;
    const me = onlineSnapshotMe();
    const isHost = !!me.isHost;
    let seats = '';
    for (let id = 1; id <= 4; id++) seats += lobbySeatHTML(id, st);
    const canStart = n >= minPlayers;
    const statusLine = canStart ? t('online.readyToStart', { n: n }) : t('online.waitingPlayers', { n: n });
    let actionBtn;
    if (isHost) {
      actionBtn = '<button type="button" class="btn btn-primary btn-lg lobby-start" data-action="online-start"' + (canStart && o.status === 'up' ? '' : ' disabled') + '>' +
        ico('play') + '<span>' + (canStart ? t('online.start') : t('online.startMin', { n: Math.max(0, minPlayers - n) })) + '</span></button>';
    } else {
      actionBtn = '<button type="button" class="btn btn-lg lobby-start" disabled>' + ico('clock') + '<span>' + t('online.startHostOnly') + '</span></button>';
    }
    const netOff = o.status !== 'up';
    return '<div class="lobby-inner">' +
      '<header class="lobby-top">' +
        '<div class="brand-chip"><span class="brand-mark">' + ico('anchor') + '</span><span class="brand-name">' + t('menu.title1') + ' ' + t('menu.title2') + '</span><span class="brand-suffix">' + t('online.brandSuffix') + '</span></div>' +
        '<div class="online-pill' + (netOff ? ' is-off' : '') + '"><i></i>' + (netOff ? t('online.reconnecting') : 'ONLINE') + '</div>' +
      '</header>' +
      '<div class="lobby-panel">' +
        '<div class="lobby-head">' +
          '<div class="eyebrow">' + t('online.lobbyEyebrow') + '</div>' +
          '<h1 class="lobby-title">' + t('online.lobbyTitle') + '</h1>' +
          '<p class="lobby-sub">' + t('online.modalSub') + '</p>' +
        '</div>' +
        '<div class="lobby-share">' +
          '<div class="share-box code-box">' +
            '<div class="share-label">' + t('online.codeLabel') + '</div>' +
            '<div class="lobby-code" id="lobby-code">' + escHtml(code) + '</div>' +
            '<button type="button" class="btn btn-sm share-copy" data-action="online-copy-code">' + ico('copy') + '<span>' + t('online.copyCode') + '</span></button>' +
          '</div>' +
          '<div class="share-box link-box">' +
            '<div class="share-label">' + t('online.linkLabel') + '</div>' +
            '<div class="lobby-link" id="lobby-link">' + escHtml(link) + '</div>' +
            '<button type="button" class="btn btn-sm share-copy" data-action="online-copy-link">' + ico('link') + '<span>' + t('online.copyLink') + '</span></button>' +
          '</div>' +
        '</div>' +
        '<div class="lobby-seats">' + seats + '</div>' +
        '<div class="lobby-status' + (canStart ? ' is-ready' : '') + '">' + ico(canStart ? 'check' : 'clock') + '<span>' + statusLine + '</span></div>' +
        '<div class="lobby-actions">' + actionBtn +
          '<button type="button" class="btn lobby-leave" data-action="online-leave">' + ico('arrowLeft') + '<span>' + t('online.leave') + '</span></button>' +
        '</div>' +
        '<p class="lobby-hint">' + ico('info') + '<span>' + t('online.linkHint') + '</span></p>' +
      '</div>' +
    '</div>';
  }

  function renderLobby(o, st) {
    if (st) o.state = st;
    o.viewPhase = 'lobby';
    if (state.screen !== 'lobby') {
      stopTimer();
      cancelLotSpin();
      closePeek(true);
      closeAllModals();
      cancelBanner(true);
      clearFx();
      state.lot = null;
      state.handoff = null;
      state.game = null;
      state.battle = null;
      state.placement = null;
      state.placementBusy = false;
      state.placements = null;
      state.finished = false;
      setScreen('lobby');
      app.innerHTML = '<section class="screen lobby-screen"><div class="lobby-wrap" id="lobby-wrap"></div></section>';
      refreshBoardObservers(app);
      if (window.SBBackground) window.SBBackground.resize();
    }
    const wrap = document.getElementById('lobby-wrap');
    if (wrap) wrap.innerHTML = lobbyInnerHTML();
  }

  /* --- Окно «Играть по сети» --- */
  function onlineModalHTML() {
    const ui = state.onlineUi || { mode: 'join', code: '', error: null, busy: false, invitedCode: null };
    const busy = !!ui.busy;
    const avail = !!(window.SBNet && SBNet.available());
    const code = String(ui.code || '').replace(/\D/g, '').slice(0, 4);
    let body = '';
    if (ui.error) body += '<div class="online-error" role="alert">' + ico('info') + '<span>' + t(ui.error) + '</span></div>';
    if (!avail) body += '<div class="online-error soft">' + ico('info') + '<span>' + t('online.serverHint') + '</span></div>';
    body += '<button type="button" class="btn btn-primary btn-lg online-create-btn" data-action="online-create"' + (busy || !avail ? ' disabled' : '') + '>' +
        ico('plus') + '<span>' + t('online.create') + '</span></button>' +
      '<div class="online-create-hint">' + t('online.createHint') + '</div>' +
      '<div class="online-sep"><span>' + t('online.joinTitle') + '</span></div>' +
      (ui.invitedCode && !busy ? '<div class="online-invited">' + ico('link') + '<span>' + t('online.invited', { code: escHtml(ui.invitedCode) }) + '</span></div>' : '') +
      '<form class="online-join" id="online-join-form" autocomplete="off" novalidate>' +
        '<input type="text" class="online-code-input" id="online-code" name="code" inputmode="numeric" pattern="[0-9]*" maxlength="4" placeholder="' + t('online.codePlaceholder') + '" value="' + escHtml(code) + '" aria-label="' + t('online.joinTitle') + '"' + (busy ? ' disabled' : '') + '>' +
        '<button type="button" class="btn btn-cyan online-join-btn" data-action="online-join"' + (busy || !avail ? ' disabled' : '') + '>' + ico('arrowRight') + '<span>' + t('online.join') + '</span></button>' +
      '</form>' +
      (busy ? '<div class="online-busy"><i class="online-spinner"></i><span>' + t('online.connecting') + '</span></div>' : '') +
      '<p class="modal-note">' + ico('shield') + '<span>' + t('online.serverHint') + '</span></p>';
    return modalShell({ cls: 'online-panel', icon: 'wifi', title: t('online.modalTitle'), sub: t('online.modalSub'), body: body });
  }

  function abortOnlineUi() {
    const ui = state.onlineUi;
    if (ui && ui.busy && !state.online && window.SBNet) {
      try { SBNet.close(); } catch (err) { /* ignore */ }
    }
    state.onlineUi = null;
    state.onlinePrefill = null;
  }

  function openOnlineModal() {
    const pre = state.onlinePrefill || '';
    state.onlineUi = { mode: 'join', code: pre, error: null, busy: false, invitedCode: pre || null };
    openModal('online');
  }

  function showOnlineModalError(key) {
    const ui = state.onlineUi || { mode: 'join', code: state.onlinePrefill || '', error: null, busy: false, invitedCode: state.onlinePrefill || null };
    ui.busy = false;
    ui.error = key;
    state.onlineUi = ui;
    if (state.modals.some(function (m) { return m.type === 'online'; })) renderModal();
    else openModal('online');
  }

  function onlineCreate() {
    if (state.onlineUi && state.onlineUi.busy) return;
    if (!window.SBNet || !SBNet.available()) { showOnlineModalError('online.errUnavailable'); return; }
    ensureAudio();
    SFX('click');
    state.onlineUi = { mode: 'create', code: '', error: null, busy: true, invitedCode: null };
    renderModal();
    SBNet.connect({});
  }

  function onlineJoin(raw) {
    const ui = state.onlineUi || { mode: 'join', code: '', error: null, busy: false, invitedCode: null };
    if (ui.busy) return;
    const inp = document.getElementById('online-code');
    const src = raw != null ? raw : (inp ? inp.value : ui.code);
    const code = String(src == null ? '' : src).replace(/\D/g, '').slice(0, 4);
    ui.code = code;
    state.onlineUi = ui;
    if (code.length !== 4) {
      ui.error = 'online.errBadCode';
      ui.busy = false;
      SFX('error');
      renderModal();
      return;
    }
    if (!window.SBNet || !SBNet.available()) { showOnlineModalError('online.errUnavailable'); return; }
    ensureAudio();
    SFX('click');
    const saved = SBNet.getSaved(code);
    ui.mode = 'join';
    ui.error = null;
    ui.busy = true;
    ui.invitedCode = null;
    renderModal();
    SBNet.connect({ code: code, token: saved && saved.token ? saved.token : '' });
  }

  /* Автовход по ссылке ?room=XXXX при загрузке страницы */
  function tryResumeFromUrl(code) {
    if (!window.SBNet) return;
    if (!SBNet.available()) {
      state.onlineUi = { mode: 'join', code: code, error: 'online.errUnavailable', busy: false, invitedCode: code };
      state.modals.push({ type: 'online', data: null });
      renderModal();
      return;
    }
    const saved = SBNet.getSaved(code);
    if (saved && saved.token) {
      state.onlineUi = { mode: 'join', code: code, error: null, busy: true, invitedCode: null };
      SBNet.connect({ code: code, token: saved.token });
    } else {
      state.onlineUi = { mode: 'join', code: code, error: null, busy: false, invitedCode: code };
      state.modals.push({ type: 'online', data: null });
      renderModal();
    }
  }

  function leaveOnlineToMenu(sendLeave) {
    const o = state.online;
    if (o && window.SBNet) {
      const canLeave = o.phase === 'lobby' || o.phase === 'finished';
      if (sendLeave && canLeave) {
        o.leaving = true;
        try { SBNet.send({ t: 'leave' }); } catch (err) { /* ignore */ }
      }
      if (canLeave) {
        try { SBNet.forgetSession(o.code); } catch (err2) { /* ignore */ }
      }
    }
    try { if (window.SBNet) SBNet.close(); } catch (err3) { /* ignore */ }
    goMenu({ intro: true });
  }

  /* --- Онлайн-расстановка --- */
  function armOnlinePlacementTimer(st, entry) {
    const o = state.online;
    if (!o || state.screen !== 'placement' || !state.placement) return;
    if (o.placementSent || (st && st.placement && st.placement.myReady)) {
      o.placementSent = true;
      stopTimer();
      if (state.placementBusy) updatePlacementUI();
      return;
    }
    if (!st || st.phase !== 'placement' || !st.deadline) return;
    const total = Number(st.totalMs) || 60000;
    let timer = state.timer;
    const build = !timer || !timer.absolute;
    if (build) {
      timer = new Countdown(total, {
        onTick: paintPlacementTimer,
        onSignal: function () { SFX('signal'); vibrate([45, 60, 45]); },
        onSecond: function (sec) { if (sec <= 5) SFX('timerTick', sec); },
        onTimeout: onlinePlacementTimeout
      });
      state.timer = timer;
    }
    timer.anchorAbs(entry.at + (Number(st.deadline) - entry.now), total, 0);
    if (build) timer.start();
    syncTimerPauses();
  }

  function sendOnlinePlace() {
    const o = state.online;
    const pl = state.placement;
    if (!o || !pl || !pl.isComplete() || !window.SBNet) return false;
    const ships = pl.ships.map(function (s) { return { len: s.len, orientation: s.orientation, r: s.r, c: s.c }; });
    const ok = SBNet.send({ t: 'place', ships: ships });
    if (ok) o.placementSent = true;
    return ok;
  }

  function onlineSendPlaceNow(keepBusyOnFail) {
    const o = state.online;
    const ok = sendOnlinePlace();
    if (!ok) {
      showToast(t('online.waitServer'), '', 1700);
      if (keepBusyOnFail) return false;
      state.placementBusy = false;
      if (o) o.placementSent = false;
      if (state.screen === 'placement') updatePlacementUI();
      if (o && o.latest && o.phase === 'placement' && o.state) armOnlinePlacementTimer(o.state, o.latest);
    }
    return ok;
  }

  function enterOnlinePlacement(o, st, entry) {
    stopTimer();
    cancelLotSpin();
    closePeek(true);
    closeAllModals();
    cancelBanner(true);
    clearFx();
    state.matchToken += 1;
    state.lot = null;
    state.handoff = null;
    state.battle = null;
    state.game = null;
    state.placements = null;
    state.finished = false;
    state.placementPlayer = o.you;
    state.placement = new SBEngine.Placement();
    state.placementBusy = !!(st.placement && st.placement.myReady);
    o.viewPhase = 'placement';
    o.phase = st.phase;
    o.game = null;
    o.appliedSeq = st.seq;
    o.placementSent = false;
    o.rematchPending = false;
    o.gameoverRecorded = false;
    setScreen('placement');
    app.innerHTML = placementScreenHTML(o.you);
    updatePlacementUI();
    refreshBoardObservers(app);
    armOnlinePlacementTimer(st, entry);
    if (window.SBBackground) window.SBBackground.resize();
  }

  function applyOnlinePlacementSnapshot(o, st, entry) {
    o.appliedSeq = st.seq;
    o.phase = st.phase;
    // Сообщение о готовности могло потеряться при обрыве — повторяем
    if (state.placement && state.placementBusy && state.placement.isComplete() && st.placement && !st.placement.myReady) {
      if (o.status === 'up' && SBNet.isOpen()) sendOnlinePlace();
    }
    if (st.placement && st.placement.myReady) state.placementBusy = true;
    armOnlinePlacementTimer(st, entry);
    updatePlacementUI();
  }

  function onlinePlaceReady() {
    const o = state.online;
    if (state.screen !== 'placement' || placementLocked() || !state.placement) return;
    if (!o || o.phase !== 'placement') return;
    if (!state.placement.isComplete()) return;
    if (o.status !== 'up' || !SBNet.isOpen()) { showToast(t('online.waitServer'), '', 1600); return; }
    state.placementBusy = true;
    stopTimer();
    SFX('ready');
    vibrate(28);
    updatePlacementUI();
    if (onlineSendPlaceNow(false)) showToast(t('online.placedToast'), 'good', 2200);
  }

  function onlinePlacementTimeout() {
    if (state.screen !== 'placement' || placementLocked() || !state.placement) return;
    const o = state.online;
    if (!o || o.phase !== 'placement') return;
    state.placementBusy = true;
    state.placement.autoComplete();
    SFX('random');
    vibrate([30, 40, 30]);
    updatePlacementUI();
    showToast(t('placement.timeoutPlaced'), '', 3000);
    onlineSendPlaceNow(true);
  }

  /* --- Онлайн-бой --- */
  function armOnlineBattleTimer(st, entry) {
    stopTimer();
    const o = state.online;
    if (!o || !st || st.phase !== 'battle' || !st.deadline) return;
    const b = state.battle;
    if (!b || state.screen !== 'battle') return;
    const dur = Number(st.totalMs) || (state.game && state.game.shotDuration() * 1000) || 10000;
    const timer = new Countdown(dur, {
      onTick: function (v) {
        if (state.battle !== b) return;
        const sec = Math.max(0, Math.ceil(v.remaining / 1000));
        b.timerView = { sec: sec, frac: v.remaining / v.total };
        if (state.screen === 'battle') paintBattleTimer(b.timerView);
      },
      onSignal: function () { SFX('signal'); vibrate([45, 60, 45]); },
      onSecond: function (sec) { if (sec <= 5) SFX('timerTick', sec); },
      onTimeout: function () { onlineBattleTimeout(b); }
    });
    state.timer = timer;
    const delta = Number(st.deadline) - entry.now;
    const release = st.clockStart ? (Number(st.clockStart) - entry.now) : 0;
    timer.anchorAbs(entry.at + delta, dur, entry.at + release);
    b.timerView = { sec: Math.max(0, Math.ceil(timer.remaining / 1000)), frac: clamp(timer.remaining / timer.total, 0, 1) };
    paintBattleTimer(b.timerView);
    timer.start();
  }

  function onlineBattleTimeout(b) {
    const o = state.online;
    if (!o || state.online !== o || state.screen !== 'battle' || state.battle !== b) return;
    if (o.phase !== 'battle' || b.busy) return;
    const game = state.game;
    if (!game || game.currentPlayerId !== o.you) return; // время истекло не у нас — решает сервер
    if (o.status !== 'up' || !SBNet.isOpen()) return;
    if (b.timeoutSentAt === o.appliedSeq) return;
    b.timeoutSentAt = o.appliedSeq;
    SBNet.send({ t: 'timeout' });
  }

  function enterOnlineBattle(o, st, entry, battleStartEv, keepScreen) {
    stopTimer();
    cancelLotSpin();
    closePeek(true);
    cancelBanner(true);
    clearFx();
    state.matchToken += 1;
    state.lot = null;
    state.placements = null;
    state.handoff = null;
    state.placement = null;
    state.placementBusy = false;
    state.finished = false;
    o.viewPhase = 'battle';
    o.phase = st.phase;
    if (!state.game) state.game = o.game;
    if (!keepScreen) {
      state.battle = { busy: false, peek: false, justSunk: null, timerView: null };
      setScreen('battle');
      app.innerHTML = battleScreenHTML();
      updateBattleUI();
      refreshBoardObservers(app);
      if (window.SBBackground) window.SBBackground.resize();
    } else {
      if (!state.battle) state.battle = { busy: false, peek: false, justSunk: null, timerView: null };
      state.battle.busy = false;
      state.battle.justSunk = null;
      state.battle.zoomTarget = null;
      updateBattleUI();
    }
    armOnlineBattleTimer(st, entry);
    if (battleStartEv && battleStartEv.type === 'battleStart') {
      SFX('lotWin');
      vibrate([30, 40, 30, 40, 90]);
      showBanner({
        title: t('online.lotTitle'),
        sub: t(battleStartEv.autoPlaced ? 'online.lotSubAuto' : 'online.lotSub', { n: battleStartEv.firstPlayerId }),
        icon: 'crown', kind: 'info', wide: true, duration: 1600
      });
    }
  }

  function finishOnlineGame(winnerId, st, o) {
    if (!o || state.online !== o) return;
    if (state.finished && state.screen === 'gameover') { o.viewPhase = 'finished'; o.phase = 'finished'; return; }
    state.matchToken += 1;
    state.finished = true;
    stopTimer();
    cancelBanner(true);
    closePeek(true);
    clearFx();
    closeAllModals();
    o.viewPhase = 'finished';
    o.phase = 'finished';
    if (st && typeof st.seq === 'number') o.appliedSeq = Math.max(o.appliedSeq, st.seq);
    if (!state.game) state.game = o.game;
    if (!o.gameoverRecorded) {
      o.gameoverRecorded = true;
      const alive = state.game ? state.game.aliveList() : [];
      const w = winnerId || (st && st.winnerId) || (alive[0] && alive[0].id) || 1;
      recordMatch(w);
    }
    const alive2 = state.game ? state.game.aliveList() : [];
    const w2 = winnerId || (st && st.winnerId) || (alive2[0] && alive2[0].id) || 1;
    setScreen('gameover');
    app.innerHTML = gameoverHTML(w2);
    refreshBoardObservers(app);
    spawnConfetti();
    SFX('fanfare');
    vibrate([50, 60, 50, 60, 160]);
  }

  /* ========================================================================
     Переключение экранов
     ======================================================================== */
  function goMenu(opts) {
    opts = opts || {};
    if (state.online) {
      state.online.leaving = true;
      state.online = null;
      clearRoomInURL();
    }
    state.onlineUi = null;
    updateNetBanner();
    state.matchToken += 1;
    stopTimer();
    cancelLotSpin();
    closePeek(true);
    closeAllModals();
    cancelBanner(true);
    clearFx();
    state.lot = null;
    state.handoff = null;
    state.battle = null;
    state.placement = null;
    state.placementBusy = false;
    state.placements = null;
    state.finished = false;
    setScreen('menu');
    app.innerHTML = menuHTML();
    refreshBoardObservers(app);
    updateRotateHint();
    if (opts.intro !== false && window.SBBackground) window.SBBackground.replayIntro(3400);
  }

  function renderHandoff(h) {
    stopTimer();
    cancelLotSpin();
    closePeek(true);
    cancelBanner(true);
    clearFx();
    state.lot = null;
    state.handoff = h;
    setScreen('handoff');
    app.innerHTML = handoffHTML(h);
    refreshBoardObservers(app);
    if (window.SBBackground) window.SBBackground.resize();
  }

  function startNewMatch() {
    state.matchToken += 1;
    stopTimer();
    cancelLotSpin();
    closePeek(true);
    closeAllModals();
    cancelBanner(true);
    clearFx();
    state.placements = {
      1: new SBEngine.Placement(),
      2: new SBEngine.Placement(),
      3: new SBEngine.Placement(),
      4: new SBEngine.Placement()
    };
    state.placement = null;
    state.placementPlayer = 1;
    state.placementBusy = false;
    state.game = null;
    state.battle = null;
    state.lot = null;
    state.finished = false;
    state.statsTab = 'overall';
    renderHandoff({ type: 'placement', playerId: 1 });
  }

  function onHandoffReady() {
    const h = state.handoff;
    if (!h) return;
    SFX('ready');
    vibrate(22);
    if (h.type === 'placement') beginPlacement(h.playerId);
    else startBattleTurn(h);
  }

  /* ========================================================================
     Расстановка: запуск, таймер, готовность
     ======================================================================== */
  function paintPlacementTimer(v) {
    const sec = Math.max(0, Math.ceil(v.sec));
    const num = document.getElementById('place-timer-num');
    if (num) num.textContent = sec;
    const secEl = document.getElementById('place-timer-sec');
    if (secEl) secEl.textContent = sec + (state.settings.lang === 'ru' ? ' сек' : 's');
    const ring = document.getElementById('place-ring');
    if (ring) ring.setAttribute('stroke-dashoffset', String((RING_PLACE * (1 - clamp(v.frac, 0, 1))).toFixed(2)));
    const mini = document.getElementById('place-timer-mini');
    if (mini) {
      mini.classList.toggle('warn', sec <= 10 && sec > 3);
      mini.classList.toggle('danger', sec <= 3);
    }
  }

  function startPlacementTimer() {
    stopTimer();
    const timer = new Countdown(60000, {
      onTick: paintPlacementTimer,
      onSignal: function () {
        SFX('signal');
        vibrate([45, 60, 45]);
      },
      onSecond: function (sec) {
        if (sec <= 5) SFX('timerTick', sec);
      },
      onTimeout: onPlacementTimeout
    });
    state.timer = timer;
    syncTimerPauses();
    timer.start();
  }

  function beginPlacement(pid) {
    state.placementPlayer = pid;
    state.placement = state.placements[pid];
    state.placementBusy = false;
    setScreen('placement');
    app.innerHTML = placementScreenHTML(pid);
    updatePlacementUI();
    refreshBoardObservers(app);
    startPlacementTimer();
    if (window.SBBackground) window.SBBackground.resize();
  }

  function finishPlacement() {
    const pid = state.placementPlayer;
    stopTimer();
    if (pid < 4) renderHandoff({ type: 'placement', playerId: pid + 1 });
    else showLot();
  }

  function onPlacementReadyClick() {
    if (state.screen !== 'placement' || state.placementBusy || !state.placement) return;
    if (!state.placement.isComplete()) return;
    if (onlineCtx()) { onlinePlaceReady(); return; }
    state.placementBusy = true;
    stopTimer();
    SFX('ready');
    vibrate(28);
    updatePlacementUI();
    const token = state.matchToken;
    wait(Math.round(360 * sf())).then(() => {
      if (token !== state.matchToken || state.screen !== 'placement') return;
      finishPlacement();
    });
  }

  function onPlacementTimeout() {
    if (state.screen !== 'placement' || state.placementBusy || !state.placement) return;
    if (onlineCtx()) { onlinePlacementTimeout(); return; }
    state.placementBusy = true;
    const token = state.matchToken;
    state.placement.autoComplete();
    SFX('random');
    vibrate([30, 40, 30]);
    updatePlacementUI();
    showToast(t('placement.timeoutPlaced'), '', 3000);
    wait(Math.round(1050 * sf())).then(() => {
      if (token !== state.matchToken || state.screen !== 'placement') return;
      finishPlacement();
    });
  }

  function placementCellClick(r, c) {
    if (state.screen !== 'placement' || placementLocked() || !state.placement) return;
    const pl = state.placement;
    const existing = pl.shipAt(r, c);
    if (existing) {
      const removed = pl.remove(existing.ship.id);
      if (removed) {
        SFX('click');
        showToast(t('placement.removedToast', { ship: shipName(removed.len) }), '', 1700);
        updatePlacementUI();
      }
      return;
    }
    const ship = pl.placeSelected(r, c);
    if (!ship) {
      SFX('error');
      showToast(t('placement.invalid'), 'error', 1900);
      return;
    }
    SFX('place');
    vibrate(14);
    updatePlacementUI();
  }

  function placementAction(action) {
    if (state.screen !== 'placement' || placementLocked() || !state.placement) return;
    const pl = state.placement;
    if (action === 'select-len') {
      const len = Number(arguments[1]);
      if (pl.selectLen(len)) SFX('click');
      updatePlacementUI();
    } else if (action === 'place-rotate') {
      pl.rotate();
      SFX('rotate');
      updatePlacementUI();
    } else if (action === 'place-random') {
      if (pl.randomize()) {
        SFX('random');
        vibrate(20);
        showToast(t('placement.randomToast'), 'good', 1800);
        updatePlacementUI();
      }
    } else if (action === 'place-clear') {
      if (!pl.ships.length) return;
      pl.reset();
      SFX('click');
      showToast(t('placement.clearToast'), '', 1600);
      updatePlacementUI();
    }
  }

  /* ========================================================================
     Жребий
     ======================================================================== */
  function cancelLotSpin() {
    if (!state.lot) return;
    if (state.lot.raf) cancelAnimationFrame(state.lot.raf);
    if (state.lot.startTimer) clearTimeout(state.lot.startTimer);
    state.lot.raf = 0;
    state.lot.startTimer = 0;
    state.lot.spinning = false;
  }

  function showLot() {
    stopTimer();
    closePeek(true);
    cancelBanner(true);
    clearFx();
    setScreen('lot');
    app.innerHTML = lotHTML();
    refreshBoardObservers(app);
    state.lot = { winnerId: 1 + SBEngine.randomInt(4), spinning: true, raf: 0, startTimer: 0 };
    const lot = state.lot;
    lot.startTimer = setTimeout(() => {
      if (state.screen === 'lot' && state.lot === lot && lot.spinning) spinLot();
    }, 420);
  }

  function spinLot() {
    const lot = state.lot;
    if (!lot) return;
    const tokens = Array.prototype.slice.call(app.querySelectorAll('.lot-token'));
    if (!tokens.length) return;
    const totalDur = Math.max(1400, Math.round(2500 * sf()));
    const startIdx = SBEngine.randomInt(4);
    const desired = lot.winnerId - 1;
    let steps = 26 + SBEngine.randomInt(5);
    steps += (desired - ((startIdx + steps) % 4) + 4) % 4;
    const start = performance.now();
    let lastN = -1;
    const tick = function (now) {
      if (!state.lot || state.lot !== lot || state.screen !== 'lot') return;
      const p = Math.min(1, (now - start) / totalDur);
      const eased = 1 - Math.pow(1 - p, 3);
      const n = Math.min(steps, Math.floor(eased * steps));
      if (n !== lastN) {
        lastN = n;
        const activeId = ((startIdx + n) % 4) + 1;
        for (let i = 0; i < tokens.length; i++) {
          const on = Number(tokens[i].dataset.lot) === activeId && p < 1;
          tokens[i].classList.toggle('active', on);
        }
        SFX('lotTick', p);
      }
      if (p < 1) {
        lot.raf = requestAnimationFrame(tick);
      } else {
        lot.raf = 0;
        finishLotSpin(lot);
      }
    };
    lot.raf = requestAnimationFrame(tick);
  }

  function finishLotSpin(lot) {
    lot.spinning = false;
    lot.raf = 0;
    const tokens = Array.prototype.slice.call(app.querySelectorAll('.lot-token'));
    tokens.forEach((el) => {
      el.classList.remove('active');
      el.classList.toggle('winner', Number(el.dataset.lot) === lot.winnerId);
    });
    const targetId = (lot.winnerId % 4) + 1;
    const resultEl = document.getElementById('lot-result');
    if (resultEl) {
      resultEl.innerHTML = '<div class="lot-result-title">' + ico('crown') + '<span>' + t('lot.result', { n: lot.winnerId }) + '</span></div>' +
        '<div class="lot-result-sub">' + t('lot.firstTarget', { target: targetId }) + '</div>';
    }
    const btn = document.getElementById('lot-start');
    if (btn) btn.disabled = false;
    SFX('lotWin');
    vibrate([30, 40, 30, 40, 90]);
  }

  function startLotBattle() {
    const lot = state.lot;
    if (!lot || lot.spinning || !lot.winnerId || !state.placements) return;
    SFX('click');
    const winnerId = lot.winnerId;
    cancelLotSpin();
    state.lot = null;
    state.game = new SBEngine.Game();
    for (let id = 1; id <= 4; id++) state.game.setFleet(id, state.placements[id].toBattleShips());
    state.game.startBattle(winnerId);
    renderHandoff({
      type: 'turn',
      playerId: winnerId,
      targetId: state.game.targetId,
      round: 1,
      newRound: false,
      targetChanged: false,
      targetChangedFrom: null,
      duel: false,
      first: true
    });
  }

  /* ========================================================================
     Смена языка на лету
     ======================================================================== */
  function relocalizeScreen() {
    updateRotateHint();
    if (state.screen === 'menu') {
      app.innerHTML = menuHTML();
      refreshBoardObservers(app);
    } else if (state.screen === 'lobby' && state.online && state.online.state) {
      const wrap = document.getElementById('lobby-wrap');
      if (wrap) wrap.innerHTML = lobbyInnerHTML();
    } else if (state.screen === 'placement' && state.placement) {
      app.innerHTML = placementScreenHTML(state.placementPlayer);
      updatePlacementUI();
      refreshBoardObservers(app);
      if (state.timer) state.timer.refresh();
    } else if (state.screen === 'battle' && state.game && state.battle) {
      app.innerHTML = battleScreenHTML();
      updateBattleUI();
      refreshBoardObservers(app);
      if (state.timer) state.timer.refresh();
      if (state.battle.peek) renderPeekBoard();
    }
  }

  function applyLanguageChange() {
    if (state.screen === 'battle' && state.battle && state.battle.busy) {
      state.pendingRelocalize = true;
      return;
    }
    state.pendingRelocalize = false;
    relocalizeScreen();
  }

  /* ========================================================================
     Бой: запуск хода и таймер выстрела
     ======================================================================== */
  function startBattleTurn(h) {
    stopTimer();
    cancelLotSpin();
    closePeek(true);
    cancelBanner(true);
    clearFx();
    state.lot = null;
    state.battle = { busy: false, peek: false, justSunk: null, timerView: null };
    setScreen('battle');
    app.innerHTML = battleScreenHTML();
    updateBattleUI();
    refreshBoardObservers(app);
    startBattleTimer();
    if (window.SBBackground) window.SBBackground.resize();
  }

  function startBattleTimer() {
    if (state.screen !== 'battle' || !state.battle || !state.game) return;
    stopTimer();
    const b = state.battle;
    const game = state.game;
    const dur = game.shotDuration() * 1000;
    const timer = new Countdown(dur, {
      onTick: function (v) {
        if (state.battle !== b) return;
        const sec = Math.max(0, Math.ceil(v.remaining / 1000));
        b.timerView = { sec: sec, frac: v.remaining / v.total };
        paintBattleTimer(b.timerView);
      },
      onSignal: function () {
        SFX('signal');
        vibrate([45, 60, 45]);
      },
      onSecond: function (sec) {
        if (sec <= 5) SFX('timerTick', sec);
      },
      onTimeout: handleBattleTimeout
    });
    state.timer = timer;
    b.timerView = { sec: game.shotDuration(), frac: 1 };
    syncTimerPauses();
    if (b.peek) timer.pause('peek');
    updateBattleUI();
    timer.start();
  }

  function handleBattleTimeout() {
    const b = state.battle;
    if (!b || state.screen !== 'battle' || b.busy || state.finished) return;
    if (onlineCtx()) { onlineBattleTimeout(b); return; }
    SFX('timeout');
    vibrate([130, 60, 130]);
    performShot({ r: null, c: null, timeout: true });
  }

  /* --- Подглядывание своего флота --- */
  function openPeek() {
    if (state.screen !== 'battle' || !state.battle || state.battle.peek || state.finished) return;
    if (state.modals.length > 0) return;
    const b = state.battle;
    b.peek = true;
    renderPeekBoard();
    const overlay = document.getElementById('peek-overlay');
    if (overlay) overlay.classList.add('open');
    if (state.timer) state.timer.pause('peek');
  }

  function closePeek(force) {
    const b = state.battle;
    if (!b) return;
    if (!b.peek && !force) return;
    b.peek = false;
    const overlay = document.getElementById('peek-overlay');
    if (overlay) overlay.classList.remove('open');
    if (state.timer) state.timer.resume('peek');
    if (force) {
      const board = document.getElementById('peek-board');
      if (board) board.innerHTML = '';
    }
  }

  /* --- Анимация атаки: плавный зум карты защищающегося --- */
  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function zoomWaitMs(ms) {
    if (prefersReducedMotion()) return 0;
    return Math.max(120, Math.round(ms * sf()));
  }

  /* Сколько ждать, пока отыграет анимация попадания/всплеска/пожара */
  function shotFxSettleMs(result) {
    const base = SHOT_SETTLE_MS[result] || SHOT_SETTLE_MS.hit;
    return Math.round(base * sf());
  }

  /* Единая отрисовка классов сцены: цель, блокировка и зум атакуемой карты */
  function paintBattleStage() {
    const stage = app.querySelector('.stage');
    const game = state.game;
    const b = state.battle;
    if (!stage || !game || !b) return;
    const zoomId = b.zoomTarget || 0;
    stage.className = 'stage target-p' + game.targetId + (b.busy ? ' is-busy' : '') + (zoomId ? ' is-attacking' : '');
    if (zoomId) stage.dataset.zoomTarget = String(zoomId);
    else delete stage.dataset.zoomTarget;
  }

  /* Приблизить карту защищающегося. Возвращает длительность перехода (мс). */
  function startDefenderZoom(targetId) {
    const b = state.battle;
    if (!b) return 0;
    const ms = zoomWaitMs(ZOOM_IN_MS);
    const stage = app.querySelector('.stage');
    if (stage) stage.style.setProperty('--zoom-dur', ms + 'ms');
    b.zoomTarget = targetId;
    paintBattleStage();
    return ms > 0 ? ms + 30 : 0;
  }

  /* Вернуть обзор. Возвращает длительность обратного перехода (мс). */
  function stopDefenderZoom() {
    const b = state.battle;
    if (!b || !b.zoomTarget) return 0;
    const ms = zoomWaitMs(ZOOM_OUT_MS);
    const stage = app.querySelector('.stage');
    if (stage) stage.style.setProperty('--zoom-dur', ms + 'ms');
    b.zoomTarget = null;
    paintBattleStage();
    return ms;
  }

  /* --- Геометрия для ракеты и эффектов --- */
  function getTargetCellRect(targetId, r, c) {
    const card = app.querySelector('[data-card="' + targetId + '"]');
    if (!card) return null;
    const cell = card.querySelector('.cell[data-r="' + r + '"][data-c="' + c + '"]');
    if (cell) {
      const rc = cell.getBoundingClientRect();
      if (rc.width > 0 && rc.height > 0) return rc;
    }
    const board = card.querySelector('.board');
    if (!board) return null;
    const rb = board.getBoundingClientRect();
    if (rb.width <= 0) return null;
    const w = rb.width / GRID;
    const h = rb.height / GRID;
    return { left: rb.left + c * w, top: rb.top + r * h, width: w, height: h, right: rb.left + (c + 1) * w, bottom: rb.top + (r + 1) * h };
  }

  function getShooterOrigin() {
    const badge = app.querySelector('.card.is-shooter [data-badge]') || app.querySelector('.hud-left .pbadge');
    if (badge) {
      const r = badge.getBoundingClientRect();
      if (r.width > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return { x: window.innerWidth / 2, y: window.innerHeight * 0.35 };
  }

  function onImpactFx(result, pt, cellSize, timeout) {
    if (result.result === 'miss') {
      SFX('splash');
      fxSplash(pt, cellSize);
      floatText(t('battle.miss'), pt.x, pt.y, 'miss');
      vibrate(18);
    } else if (result.result === 'sunk') {
      SFX('sunk');
      fxExplosion(pt, cellSize * 1.18, true);
      floatText(t('battle.hit'), pt.x, pt.y - 10, 'hit', 1100);
      vibrate([60, 40, 90, 40, 150]);
      screenShake(true);
    } else {
      SFX('explosion', false);
      fxExplosion(pt, cellSize, false);
      floatText(t('battle.hit'), pt.x, pt.y, 'hit');
      vibrate([35, 25, 55]);
      screenShake(false);
    }
  }

  /* --- Клик по полю цели --- */
  function handleBoardCellClick(r, c) {
    const b = state.battle;
    const game = state.game;
    if (!b || !game || b.busy || state.finished || state.screen !== 'battle') return;
    const octx = onlineCtx();
    if (octx) {
      if (game.currentPlayerId !== octx.you) return;
      if (octx.status !== 'up' || !window.SBNet || !SBNet.isOpen()) { showToast(t('online.waitServer'), '', 1500); return; }
      const targetO = game.targetId;
      const tpO = game.getPlayer(targetO);
      if (!tpO) return;
      const kO = SBEngine.key(r, c);
      if (!game.canShootAt(tpO, r, c)) {
        SFX('error');
        if (tpO.shots[kO]) showToast(t('battle.alreadyShot'), '', 1300);
        else if (game.haloSet(tpO).has(kO)) showToast(t('battle.haloCell'), '', 1500);
        return;
      }
      b.busy = true;
      b.shotInfo = { shooter: octx.you, target: targetO, r: r, c: c, timeout: false };
      lockBattleUI();
      SFX('click');
      vibrate(10);
      if (!SBNet.send({ t: 'shoot', r: r, c: c })) {
        b.busy = false;
        updateBattleUI();
        showToast(t('online.waitServer'), '', 1500);
      }
      return;
    }
    const target = game.targetId;
    const tp = game.getPlayer(target);
    const k = SBEngine.key(r, c);
    if (!game.canShootAt(tp, r, c)) {
      SFX('error');
      if (tp.shots[k]) showToast(t('battle.alreadyShot'), '', 1300);
      else if (game.haloSet(tp).has(k)) showToast(t('battle.haloCell'), '', 1500);
      return;
    }
    performShot({ r: r, c: c, timeout: false });
  }

  /* ========================================================================
     Выстрел: ракета → попадание/всплеск → правила хода
     ======================================================================== */
  async function performShot(opts) {
    const token = state.matchToken;
    const game = state.game;
    const b = state.battle;
    if (!game || !b || b.busy || state.finished || state.screen !== 'battle') return;
    const shooter = game.currentPlayerId;
    const target = game.targetId;
    stopTimer();
    const timeout = !!opts.timeout;
    let r = opts.r;
    let c = opts.c;
    let timeoutStreak = 0;

    if (timeout) {
      timeoutStreak = game.registerTimeout(shooter);
      if (timeoutStreak >= 3 && game.countAlive() === 2) {
        await thirdTimeoutDuel(shooter, token);
        return;
      }
    } else {
      game.resetTimeoutStreak(shooter);
    }

    const tp = game.getPlayer(target);
    if (timeout) {
      const rc = game.randomCellFor(tp);
      if (!rc) { await advanceAfterShot(token); return; }
      r = rc.r;
      c = rc.c;
    } else if (!game.canShootAt(tp, r, c)) {
      startBattleTimer();
      return;
    }

    const result = game.resolveShot(shooter, target, r, c, { random: timeout });
    if (!result) { startBattleTimer(); return; }
    b.busy = true;
    b.shotInfo = { shooter: shooter, target: target, r: r, c: c, timeout: timeout };
    lockBattleUI();

    // Плавно приближаем поле защищающегося; остальные карты остаются на месте.
    const zoomInMs = startDefenderZoom(target);
    if (zoomInMs > 0) await wait(zoomInMs);
    if (token !== state.matchToken || state.screen !== 'battle' || state.battle !== b) return;

    // Геометрия считается уже по увеличенному полю, чтобы ракета попала точно в клетку.
    const rect = getTargetCellRect(target, r, c);
    if (!rect) {
      stopDefenderZoom();
      b.busy = false;
      b.shotInfo = null;
      updateBattleUI();
      startBattleTimer();
      return;
    }
    const fromPt = getShooterOrigin();
    const toPt = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    const cellSize = Math.max(16, rect.width || 24);

    SFX('rocket');
    vibrate(14);

    const rocketDur = Math.max(420, Math.round(940 * sf()));
    await flyRocket(fromPt, toPt, rocketDur, token);
    if (token !== state.matchToken || state.screen !== 'battle' || state.battle !== b) return;

    // Попадание или всплеск
    onImpactFx(result, toPt, cellSize, timeout);

    const oldTarget = target;
    const targetEliminated = !!result.targetEliminated;
    const shooterPlayer = game.getPlayer(shooter);
    let retargeted = null;
    if (targetEliminated && game.countAlive() > 1 && shooterPlayer && shooterPlayer.alive) {
      retargeted = game.retargetAfterElimination(shooter);
    }
    if (result.sunkShipId) b.justSunk = { playerId: target, shipId: result.sunkShipId };
    updateBattleUI();

    // Очередь ходов ждёт, пока отыграет анимация выстрела (всплеск / взрыв / пожар).
    const settleMs = shotFxSettleMs(result.result);
    if (settleMs > 0) {
      await wait(settleMs);
      if (token !== state.matchToken || state.screen !== 'battle' || state.battle !== b) return;
    }

    if (timeout) {
      const sub = t(result.result === 'miss' ? 'battle.timeoutShotMiss' : 'battle.timeoutShotHit', { coord: coordLabel(r, c) });
      await showBanner({ title: t('battle.timeout'), sub: sub, icon: 'clock', kind: 'info', duration: 900 });
      if (token !== state.matchToken) return;
    }
    if (result.result === 'sunk') {
      await showBanner({ title: t('battle.sunkShip'), icon: 'flame', kind: 'danger', duration: 900 });
      if (token !== state.matchToken) return;
    }
    if (targetEliminated) {
      await showBanner({ title: t('battle.playerOut', { n: target }), icon: 'skull', kind: 'danger', duration: 1050 });
      if (token !== state.matchToken) return;
    }

    // Возвращаем обзор до перехода хода / смены экрана.
    const zoomOutMs = stopDefenderZoom();
    if (zoomOutMs > 0) {
      await wait(zoomOutMs);
      if (token !== state.matchToken || state.screen !== 'battle' || state.battle !== b) return;
    }

    const willElimShooter = timeout && timeoutStreak >= 3;
    if (willElimShooter) {
      SFX('eliminate');
      vibrate([130, 60, 160]);
      const elim = game.eliminatePlayer(shooter, 'timeout');
      closePeek(true);
      b.justSunk = null;
      updateBattleUI();
      await showBanner({ title: t('battle.thirdTimeout', { n: shooter }), icon: 'clock', kind: 'danger', wide: true, duration: 1600 });
      if (token !== state.matchToken) return;
      if (elim.winnerId) { finishMatch(elim.winnerId, token); return; }
      await advanceAfterShot(token);
      return;
    }

    if (game.countAlive() <= 1) {
      const alive = game.aliveList();
      const winner = result.winnerId || (alive[0] && alive[0].id) || shooter;
      finishMatch(winner, token);
      return;
    }

    if (targetEliminated && retargeted && game.countAlive() > 1) {
      const sub = game.isDuel() ? t('battle.targetDuelHint') : '';
      await showBanner({
        title: t('battle.targetChanged', { old: oldTarget, new: retargeted }),
        sub: sub,
        icon: 'target',
        kind: 'info',
        wide: true,
        duration: 1500
      });
      if (token !== state.matchToken) return;
    }

    if (game.canBonusContinue(shooter, timeout || result.result === 'miss')) {
      b.busy = false;
      b.justSunk = null;
      startBattleTimer();
      return;
    }

    await advanceAfterShot(token);
  }

  async function thirdTimeoutDuel(shooter, token) {
    const game = state.game;
    const b = state.battle;
    if (!game || !b) return;
    b.busy = true;
    b.shotInfo = { shooter: shooter, timeout: true, duelTimeout: true };
    closePeek(true);
    updateBattleUI();
    const pips = document.getElementById('timeout-pips');
    if (pips) {
      pips.classList.remove('shake');
      void pips.offsetWidth;
      pips.classList.add('shake');
    }
    const opponent = game.nextAliveAfter(shooter);
    await wait(Math.round(380 * sf()));
    if (token !== state.matchToken || state.finished) return;
    SFX('eliminate');
    vibrate([130, 60, 160]);
    const elim = game.eliminatePlayer(shooter, 'timeout');
    if (opponent) game.targetId = opponent.id;
    b.justSunk = null;
    updateBattleUI();
    const winnerId = elim.winnerId || (opponent && opponent.id);
    await showBanner({ title: t('battle.thirdTimeoutDuel', { n: shooter, winner: winnerId }), icon: 'clock', kind: 'danger', wide: true, duration: 1750 });
    if (token !== state.matchToken || state.finished) return;
    finishMatch(winnerId, token);
  }

  async function advanceAfterShot(token) {
    const game = state.game;
    if (!game || token !== state.matchToken || state.finished) return;
    const adv = game.advanceTurn();
    if (token !== state.matchToken) return;
    if (!adv) {
      const alive = game.aliveList();
      if (alive.length) finishMatch(alive[0].id, token);
      return;
    }
    renderHandoff({
      type: 'turn',
      playerId: adv.nextPlayerId,
      targetId: adv.targetId,
      round: adv.round,
      newRound: adv.newRound,
      targetChanged: adv.targetChanged,
      targetChangedFrom: adv.targetChangedFrom,
      duel: adv.duel,
      first: false
    });
  }

  /* ========================================================================
     Конец партии и статистика
     ======================================================================== */
  function recordMatch(winnerId) {
    const game = state.game;
    if (!game) return;
    const stats = state.stats;
    stats.overall.games += 1;
    for (let id = 1; id <= 4; id++) {
      const gp = game.getPlayer(id);
      if (gp && gp.eliminatedBy === 'absent') continue; // пустое место в сетевой комнате — не игрок
      const gs = game.getStats(id);
      const ps = stats.players[id - 1];
      stats.overall.shots += gs.shots;
      stats.overall.hits += gs.hits;
      stats.overall.sunk += gs.sunk;
      if (gs.bestStreak > stats.overall.bestStreak) stats.overall.bestStreak = gs.bestStreak;
      ps.games += 1;
      if (id === winnerId) ps.wins += 1;
      ps.shots += gs.shots;
      ps.hits += gs.hits;
      ps.sunk += gs.sunk;
      if (gs.bestStreak > ps.bestStreak) ps.bestStreak = gs.bestStreak;
    }
    saveStats();
  }

  function spawnConfetti() {
    const layer = document.getElementById('confetti-layer');
    if (!layer) return;
    const colors = Icons.CONFETTI_COLORS;
    let html = '';
    for (let i = 0; i < 64; i++) {
      html += '<i class="confetti" style="left:' + rnd(0, 100).toFixed(1) + '%;' +
        '--w:' + Math.round(rnd(6, 11)) + 'px;--h:' + Math.round(rnd(9, 17)) + 'px;' +
        '--c:' + colors[i % colors.length] + ';' +
        '--dur:' + rnd(3.2, 5.8).toFixed(2) + 's;--delay:' + rnd(-5, 0.6).toFixed(2) + 's;' +
        '--drift:' + Math.round(rnd(-150, 150)) + 'px;--rot:' + Math.round(rnd(-920, 920)) + 'deg;"></i>';
    }
    layer.innerHTML = html;
  }

  function finishMatch(winnerId, token) {
    if (token !== undefined && token !== state.matchToken) return;
    if (state.finished) return;
    state.finished = true;
    stopTimer();
    cancelBanner(true);
    closePeek(true);
    clearFx();
    recordMatch(winnerId);
    setScreen('gameover');
    app.innerHTML = gameoverHTML(winnerId);
    refreshBoardObservers(app);
    spawnConfetti();
    SFX('fanfare');
    vibrate([50, 60, 50, 60, 160]);
  }

  function resetStats() {
    state.stats = defaultStats();
    saveStats();
    state.statsTab = 'overall';
  }

  /* ========================================================================
     Действия пользователя
     ======================================================================== */
  let audioUnlocked = false;
  function ensureAudio() {
    if (audioUnlocked || !window.SBAudio) return;
    audioUnlocked = true;
    try {
      SBAudio.applySettings(state.settings);
      SBAudio.unlock();
    } catch (err) { /* без звука игра тоже работает */ }
  }
  function applyAudioSettings() {
    try { if (window.SBAudio) SBAudio.applySettings(state.settings); } catch (err) { /* ignore */ }
  }
  function closestEl(target, selector) {
    return target && typeof target.closest === 'function' ? target.closest(selector) : null;
  }

  function handleAction(action, el, e) {
    switch (action) {
      case 'menu-play':
        SFX('click');
        startNewMatch();
        break;
      case 'open-rules':
        openModal('rules');
        break;
      case 'open-stats':
        openModal('stats');
        break;
      case 'open-settings':
        openModal('settings');
        break;
      case 'handoff-ready':
        onHandoffReady();
        break;
      case 'select-len':
        placementAction('select-len', el.dataset.len);
        break;
      case 'place-rotate':
      case 'place-random':
      case 'place-clear':
        placementAction(action);
        break;
      case 'place-ready':
        onPlacementReadyClick();
        break;
      case 'lot-start':
        startLotBattle();
        break;
      case 'open-pause':
        if ((state.screen === 'placement' || state.screen === 'battle') && state.modals.length === 0) openModal('pause');
        break;
      case 'pause-resume':
        SFX('click');
        closeAllModals();
        break;
      case 'pause-exit':
        openModal('confirm-exit');
        break;
      case 'confirm-exit-yes':
        SFX('click');
        state.pendingRelocalize = false;
        if (onlineCtx()) { leaveOnlineToMenu(false); break; }
        stopTimer();
        closeAllModals();
        goMenu({ intro: true });
        break;
      case 'open-online':
        SFX('click');
        openOnlineModal();
        break;
      case 'online-create':
        onlineCreate();
        break;
      case 'online-join':
        onlineJoin();
        break;
      case 'online-copy-code': {
        const o = onlineCtx();
        if (o) copyText(o.code, 'online.codeCopied', { code: o.code });
        break;
      }
      case 'online-copy-link': {
        const o = onlineCtx();
        if (o) copyText(roomLink(o.code), 'online.linkCopied');
        break;
      }
      case 'online-start': {
        const o = onlineCtx();
        if (!o || o.phase !== 'lobby' || o.status !== 'up' || !SBNet.isOpen()) break;
        const me = onlineSnapshotMe();
        if (!me.isHost) break;
        if (!o.state || o.state.players.length < (o.state.minPlayers || 2)) break;
        SFX('click');
        SBNet.send({ t: 'start' });
        break;
      }
      case 'online-leave':
        SFX('click');
        leaveOnlineToMenu(true);
        break;
      case 'online-retry':
        if (state.online && window.SBNet) SBNet.reconnectNow();
        break;
      case 'set-speed': {
        const v = el.dataset.value;
        if (SPEED_MULT[v] && state.settings.speed !== v) {
          state.settings.speed = v;
          saveSettings();
          SFX('click');
          renderModal();
        }
        break;
      }
      case 'set-lang': {
        const v = el.dataset.value;
        if ((v === 'ru' || v === 'en') && state.settings.lang !== v) {
          state.settings.lang = v;
          I18n.setLang(v);
          saveSettings();
          updateRotateHint();
          applyLanguageChange();
          renderModal();
          SFX('click');
        }
        break;
      }
      case 'reset-settings': {
        const prevLang = state.settings.lang;
        state.settings = Object.assign({}, DEFAULT_SETTINGS);
        saveSettings();
        I18n.setLang(state.settings.lang);
        applyAudioSettings();
        updateRotateHint();
        if (state.settings.lang !== prevLang) applyLanguageChange();
        renderModal();
        SFX('click');
        break;
      }
      case 'stats-tab':
        state.statsTab = el.dataset.tab || 'overall';
        renderModal();
        SFX('click');
        break;
      case 'open-reset-stats':
        if (state.stats.overall.games > 0) openModal('confirm-reset-stats');
        break;
      case 'confirm-reset-stats-yes':
        resetStats();
        closeModal();
        SFX('click');
        break;
      case 'modal-close':
        SFX('click');
        closeModal();
        break;
      case 'gameover-again': {
        const o = onlineCtx();
        if (o) {
          if (o.rematchPending) break;
          if (o.status !== 'up' || !window.SBNet || !SBNet.isOpen()) { showToast(t('online.waitServer'), '', 1600); break; }
          SFX('click');
          o.rematchPending = true;
          if (el) el.disabled = true;
          if (!SBNet.send({ t: 'rematch' })) {
            o.rematchPending = false;
            if (el) el.disabled = false;
            showToast(t('online.waitServer'), '', 1600);
          }
          break;
        }
        SFX('click');
        closeAllModals();
        startNewMatch();
        break;
      }
      case 'gameover-menu':
        SFX('click');
        state.pendingRelocalize = false;
        if (onlineCtx()) { leaveOnlineToMenu(true); break; }
        closeAllModals();
        goMenu({ intro: true });
        break;
      default:
        break;
    }
  }

  document.addEventListener('click', function (e) {
    ensureAudio();
    // Клик по клетке расстановки
    const placeCell = closestEl(e.target, '#placement-board .cell');
    if (placeCell && state.screen === 'placement' && state.modals.length === 0) {
      e.preventDefault();
      placementCellClick(Number(placeCell.dataset.r), Number(placeCell.dataset.c));
      return;
    }
    // Клик по клетке цели
    const targetCell = closestEl(e.target, '.card.is-target .cell');
    if (targetCell && state.screen === 'battle' && state.modals.length === 0) {
      e.preventDefault();
      handleBoardCellClick(Number(targetCell.dataset.r), Number(targetCell.dataset.c));
      return;
    }
    const actionEl = closestEl(e.target, '[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'modal-backdrop') {
      if (e.target === actionEl) closeModal();
      return;
    }
    handleAction(action, actionEl, e);
  });

  document.addEventListener('change', function (e) {
    const input = closestEl(e.target, 'input[data-setting]');
    if (!input) return;
    const key = input.dataset.setting;
    if (key !== 'sound' && key !== 'music' && key !== 'vibration') return;
    state.settings[key] = !!input.checked;
    saveSettings();
    applyAudioSettings();
    if (key === 'sound' && input.checked) {
      audioUnlocked = true;
      SFX('click');
    }
    if (key === 'vibration' && input.checked) vibrate(30);
    else vibrate(18);
  });

  /* --- Удержание «Мой флот», подсказки координат и призрак корабля --- */
  document.addEventListener('pointerdown', function (e) {
    ensureAudio();
    const peekBtn = closestEl(e.target, '#peek-btn');
    if (peekBtn) {
      e.preventDefault();
      openPeek();
    }
  }, { passive: false });

  function releasePeek() { closePeek(false); }
  window.addEventListener('pointerup', releasePeek);
  window.addEventListener('pointercancel', releasePeek);
  window.addEventListener('blur', releasePeek);

  document.addEventListener('contextmenu', function (e) {
    if (closestEl(e.target, '#peek-btn') || closestEl(e.target, '#peek-overlay')) e.preventDefault();
  });

  document.addEventListener('pointermove', function (e) {
    if (state.screen === 'placement' && state.placement && !placementLocked() && state.modals.length === 0) {
      const cell = closestEl(e.target, '#placement-board .cell');
      if (cell) updateGhost(Number(cell.dataset.r), Number(cell.dataset.c));
      else hideGhost();
    }
    if (state.screen === 'battle' && state.battle) {
      const chip = app.querySelector('.card.is-target [data-chip] b');
      if (!chip) return;
      const cell = closestEl(e.target, '.card.is-target .cell');
      chip.textContent = cell ? coordLabel(Number(cell.dataset.r), Number(cell.dataset.c)) : '';
    }
  }, { passive: true });

  /* --- Онлайн: ввод кода и отправка формы --- */
  document.addEventListener('input', function (e) {
    const inp = closestEl(e.target, '#online-code');
    if (!inp) return;
    const digits = String(inp.value || '').replace(/\D/g, '').slice(0, 4);
    if (inp.value !== digits) inp.value = digits;
    if (state.onlineUi) {
      state.onlineUi.code = digits;
      if (state.onlineUi.error) {
        state.onlineUi.error = null;
        const errEl = modalRoot.querySelector('.online-error[role="alert"]');
        if (errEl) errEl.remove();
      }
    }
  });

  document.addEventListener('submit', function (e) {
    const form = closestEl(e.target, '#online-join-form');
    if (!form) return;
    e.preventDefault();
    ensureAudio();
    onlineJoin();
  });

  /* --- Клавиатура --- */
  document.addEventListener('keydown', function (e) {
    ensureAudio();
    if (e.key === 'Escape') {
      if (state.modals.length) {
        e.preventDefault();
        closeModal();
      } else if (state.screen === 'placement' || state.screen === 'battle') {
        e.preventDefault();
        openModal('pause');
      }
      return;
    }
    const active = document.activeElement;
    if (active && active.id === 'peek-btn' && (e.key === ' ' || e.key === 'Enter')) {
      e.preventDefault();
      openPeek();
      return;
    }
    if (state.modals.length) return;
    if (state.screen !== 'placement' || placementLocked()) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'r' || e.key === 'R' || e.key === 'к' || e.key === 'К') {
      e.preventDefault();
      placementAction('place-rotate');
    }
  });

  document.addEventListener('keyup', function (e) {
    if (e.key === ' ' || e.key === 'Enter') {
      const active = document.activeElement;
      if ((active && active.id === 'peek-btn') || (state.battle && state.battle.peek)) closePeek(false);
    }
  });

  /* --- Фон вкладки и размеры --- */
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      closePeek(false);
      if (state.timer) state.timer.pause('hidden');
    } else if (state.timer) {
      state.timer.resume('hidden');
    }
    SFX('suspendForHidden', document.hidden);
  });

  window.addEventListener('resize', function () {
    resizeAllBoards();
  });

  /* ========================================================================
     Запуск
     ======================================================================== */
  function boot() {
    I18n.setLang(state.settings.lang);
    applyAudioSettings();
    updateRotateHint();
    if (window.SBBackground && bgCanvas) window.SBBackground.init(bgCanvas);
    if (window.SBNet) SBNet.init({ onMessage: onNetMessage, onStatus: onNetStatus });
    const room = roomFromURL();
    if (room) state.onlinePrefill = room;
    goMenu({ intro: false });
    if (room) tryResumeFromUrl(room);
  }

  window.SBApp = {
    get state() { return state; },
    get game() { return state.game; },
    get placement() { return state.placement; },
    get timer() { return state.timer; },
    startNewMatch: startNewMatch,
    goMenu: goMenu,
    openModal: openModal
  };

  boot();
})();
