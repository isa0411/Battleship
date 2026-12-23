/* Морской бой на четверых — живой ночной фон: море, волны, прожекторы, пролёт камеры */
(function () {
  let canvas = null;
  let ctx = null;
  let W = 0;
  let H = 0;
  let DPR = 1;
  let raf = 0;
  let startedAt = 0;
  let introStart = 0;
  let introDur = 4200;
  let cloudSprite = null;
  let lastW = 0;
  const reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const TAU = Math.PI * 2;

  function frac(x) { return x - Math.floor(x); }
  function rnd(i) { return frac(Math.sin(i * 127.1 + 311.7) * 43758.5453123); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function easeOutCubic(x) { return 1 - Math.pow(1 - x, 3); }

  const stars = [];
  for (let i = 0; i < 170; i++) {
    stars.push({
      x: rnd(i + 1),
      y: rnd(i + 1001) * 0.9,
      r: 0.45 + rnd(i + 2001) * 1.35,
      a: 0.25 + rnd(i + 3001) * 0.7,
      ph: rnd(i + 4001) * TAU,
      sp: 0.5 + rnd(i + 5001) * 1.8,
      tint: rnd(i + 6001) > 0.82
    });
  }

  const glints = [];
  for (let i = 0; i < 26; i++) {
    glints.push({
      k: i / 26,
      w: 0.45 + rnd(i + 71) * 0.85,
      ph: rnd(i + 171) * TAU,
      sp: 0.7 + rnd(i + 271) * 1.3
    });
  }

  // Искристые блики и «чешуйки» по всей глади моря
  const sparkles = [];
  for (let i = 0; i < 84; i++) {
    sparkles.push({
      x: rnd(i + 901),
      k: 0.04 + rnd(i + 1901) * 0.92,
      w: 0.5 + rnd(i + 2901) * 1.1,
      ph: rnd(i + 3901) * TAU,
      sp: 0.9 + rnd(i + 4901) * 1.9,
      drift: (rnd(i + 5901) - 0.5) * 0.014
    });
  }

  const clouds = [
    { x: 0.12, y: 0.20, s: 1.05, a: 0.50, sp: 0.55 },
    { x: 0.62, y: 0.13, s: 1.35, a: 0.42, sp: 0.36 },
    { x: 0.86, y: 0.25, s: 0.9, a: 0.46, sp: 0.48 },
    { x: 0.35, y: 0.34, s: 0.72, a: 0.32, sp: 0.70 },
    { x: 1.12, y: 0.08, s: 1.15, a: 0.36, sp: 0.30 }
  ];

  const foams = [];
  for (let layer = 0; layer < 6; layer++) {
    const arr = [];
    for (let i = 0; i < 9; i++) {
      const seed = layer * 31 + i * 7 + 3;
      arr.push({ x: rnd(seed), w: 0.018 + rnd(seed + 1) * 0.055, a: 0.35 + rnd(seed + 2) * 0.65, ph: rnd(seed + 3) * TAU, sp: 0.3 + rnd(seed + 4) * 0.55 });
    }
    foams.push(arr);
  }

  function resize() {
    if (!canvas) return;
    W = window.innerWidth;
    H = window.innerHeight;
    DPR = Math.min(window.devicePixelRatio || 1, W < 760 ? 1.6 : 1.45);
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    lastW = W;
    if (!ctx) ctx = canvas.getContext('2d');
    buildCloudSprite();
  }

  function buildCloudSprite() {
    if (!ctx) return;
    const c = document.createElement('canvas');
    c.width = 512; c.height = 180;
    const g = c.getContext('2d');
    const blobs = [
      [96, 104, 86, 48, 0.20], [182, 86, 100, 58, 0.24], [276, 100, 108, 52, 0.22],
      [366, 88, 86, 44, 0.18], [440, 112, 64, 34, 0.14], [232, 125, 140, 42, 0.14]
    ];
    for (const b of blobs) {
      const grad = g.createRadialGradient(b[0], b[1], 0, b[0], b[1], Math.max(b[2], b[3]));
      grad.addColorStop(0, 'rgba(150, 196, 235, ' + b[4] + ')');
      grad.addColorStop(0.45, 'rgba(110, 160, 205, ' + b[4] * 0.62 + ')');
      grad.addColorStop(1, 'rgba(80, 130, 180, 0)');
      g.save();
      g.translate(b[0], b[1]);
      g.scale(1, b[3] / b[2]);
      g.translate(-b[0], -b[1]);
      g.fillStyle = grad;
      g.beginPath();
      g.arc(b[0], b[1], b[2], 0, TAU);
      g.fill();
      g.restore();
    }
    cloudSprite = c;
  }

  function shipMetrics() {
    const L = clamp(W * 0.235, 155, 370);
    const h = L * 0.08;
    return { sx: W * 0.575, sy: H * 0.47 + 3, L, h };
  }

  function drawBeam(ox, oy, angle, length, width, color, alpha) {
    ctx.save();
    ctx.translate(ox, oy);
    ctx.rotate(angle);
    const grad = ctx.createLinearGradient(0, 0, length, 0);
    grad.addColorStop(0, 'rgba(' + color + ',' + alpha * 1.05 + ')');
    grad.addColorStop(0.25, 'rgba(' + color + ',' + alpha * 0.7 + ')');
    grad.addColorStop(0.7, 'rgba(' + color + ',' + alpha * 0.26 + ')');
    grad.addColorStop(1, 'rgba(' + color + ',0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, -1.6);
    ctx.lineTo(length, -width / 2);
    ctx.quadraticCurveTo(length * 1.015, 0, length, width / 2);
    ctx.lineTo(0, 1.6);
    ctx.closePath();
    ctx.fill();
    // яркое ядро луча
    const core = ctx.createLinearGradient(0, 0, length * 0.85, 0);
    core.addColorStop(0, 'rgba(235,250,255,' + alpha * 0.9 + ')');
    core.addColorStop(0.5, 'rgba(' + color + ',' + alpha * 0.3 + ')');
    core.addColorStop(1, 'rgba(' + color + ',0)');
    ctx.strokeStyle = core;
    ctx.lineWidth = Math.max(1, width * 0.025);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(length * 0.86, 0);
    ctx.stroke();
    ctx.restore();
  }

  function drawSky(t, hz) {
    const sky = ctx.createLinearGradient(0, -H * 0.2, 0, hz + 6);
    sky.addColorStop(0, '#010812');
    sky.addColorStop(0.34, '#05182d');
    sky.addColorStop(0.68, '#0a2c49');
    sky.addColorStop(0.9, '#113e5c');
    sky.addColorStop(1, '#1a5273');
    ctx.fillStyle = sky;
    ctx.fillRect(-W * 0.3, -H * 0.3, W * 1.6, hz + H * 0.3 + 8);

    // Звёзды
    for (const s of stars) {
      const x = s.x * W;
      const y = s.y * hz;
      const tw = 0.62 + 0.38 * Math.sin(t * s.sp + s.ph);
      const a = s.a * tw;
      ctx.fillStyle = s.tint ? 'rgba(255,232,190,' + a + ')' : 'rgba(205,235,255,' + a + ')';
      if (s.r > 1.25) {
        ctx.beginPath();
        ctx.arc(x, y, s.r * 0.58, 0, TAU);
        ctx.fill();
        ctx.fillStyle = 'rgba(200,235,255,' + a * 0.13 + ')';
        ctx.beginPath();
        ctx.arc(x, y, s.r * 2.6, 0, TAU);
        ctx.fill();
      } else {
        ctx.fillRect(x, y, s.r, s.r);
      }
    }
  }

  function drawMoon(t, hz) {
    const mx = W * 0.765;
    const my = hz * 0.36;
    const mr = Math.max(22, Math.min(W, H) * 0.05);

    const halo = ctx.createRadialGradient(mx, my, mr * 0.5, mx, my, mr * 7.5);
    halo.addColorStop(0, 'rgba(170,220,255,0.24)');
    halo.addColorStop(0.28, 'rgba(110,180,235,0.10)');
    halo.addColorStop(0.62, 'rgba(70,140,210,0.035)');
    halo.addColorStop(1, 'rgba(40,100,180,0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(mx, my, mr * 7.5, 0, TAU);
    ctx.fill();

    // тонкие облачные полосы у луны
    ctx.save();
    ctx.globalAlpha = 0.18;
    ctx.fillStyle = '#7fb2d8';
    ctx.beginPath();
    ctx.ellipse(mx - mr * 1.3, my + mr * 0.35, mr * 2.8, mr * 0.22, -0.08, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(mx + mr * 0.7, my - mr * 0.5, mr * 1.9, mr * 0.14, 0.06, 0, TAU);
    ctx.fill();
    ctx.restore();

    const disc = ctx.createRadialGradient(mx - mr * 0.32, my - mr * 0.35, mr * 0.15, mx, my, mr);
    disc.addColorStop(0, '#ffffff');
    disc.addColorStop(0.5, '#eef5ee');
    disc.addColorStop(0.86, '#c3d6dc');
    disc.addColorStop(1, '#9cb9c9');
    ctx.fillStyle = disc;
    ctx.beginPath();
    ctx.arc(mx, my, mr, 0, TAU);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.arc(mx, my, mr, 0, TAU);
    ctx.clip();
    ctx.fillStyle = 'rgba(120,150,170,0.20)';
    const craters = [[-0.32, -0.26, 0.22], [0.22, -0.38, 0.14], [0.36, 0.12, 0.2], [-0.12, 0.34, 0.17], [-0.5, 0.18, 0.11], [0.06, -0.05, 0.09]];
    for (const c of craters) {
      ctx.beginPath();
      ctx.arc(mx + c[0] * mr, my + c[1] * mr, c[2] * mr, 0, TAU);
      ctx.fill();
    }
    // лёгкая тень справа снизу
    const shade = ctx.createLinearGradient(mx - mr, my - mr, mx + mr, my + mr);
    shade.addColorStop(0.45, 'rgba(5,20,40,0)');
    shade.addColorStop(1, 'rgba(5,20,40,0.34)');
    ctx.fillStyle = shade;
    ctx.fillRect(mx - mr, my - mr, mr * 2, mr * 2);
    ctx.restore();

    if (!reduced) {
      ctx.save();
      ctx.globalAlpha = 0.12 + 0.05 * Math.sin(t * 0.7);
      ctx.strokeStyle = '#d8efff';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(mx, my, mr * 1.65, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawClouds(t, hz) {
    if (!cloudSprite) return;
    const baseW = clamp(W * 0.44, 280, 620);
    for (const c of clouds) {
      const travel = W + baseW * c.s * 1.4;
      const x = ((c.x * travel + t * c.sp * (W * 0.006 + 2) * 2) % travel) - baseW * c.s * 1.1;
      const y = hz * c.y - 42;
      const w = baseW * c.s;
      const h = w * (180 / 512);
      ctx.save();
      ctx.globalAlpha = c.a * (0.86 + 0.14 * Math.sin(t * 0.15 + c.x * 9));
      ctx.drawImage(cloudSprite, x, y, w, h);
      ctx.restore();
    }
  }

  function waveY(x, yBase, amp, wavelength, speed, phase, t) {
    return yBase + Math.sin((x / wavelength) * TAU + t * speed + phase) * amp +
      Math.sin((x / (wavelength * 0.47)) * TAU - t * speed * 0.72 + phase * 1.37) * amp * 0.32;
  }

  function drawSea(t, hz) {
    const seaBottom = H * 1.3;
    const sea = ctx.createLinearGradient(0, hz, 0, H * 1.05);
    sea.addColorStop(0, '#15496a');
    sea.addColorStop(0.18, '#0e3758');
    sea.addColorStop(0.55, '#082541');
    sea.addColorStop(1, '#03111f');
    ctx.fillStyle = sea;
    ctx.fillRect(-W * 0.3, hz, W * 1.6, seaBottom - hz);

    // тёпло-холодная дымка на горизонте
    if (!reduced || true) {
      const haze = ctx.createLinearGradient(0, hz - 40, 0, hz + 30);
      haze.addColorStop(0, 'rgba(70,160,205,0)');
      haze.addColorStop(0.55, 'rgba(95,190,225,0.28)');
      haze.addColorStop(1, 'rgba(20,70,105,0)');
      ctx.fillStyle = haze;
      ctx.fillRect(-W * 0.3, hz - 42, W * 1.6, 76);
    }

    const layers = 11;
    const span = seaBottom - hz;
    const depth = H - hz;
    const step = W < 700 ? 11 : 12;
    for (let i = 0; i < layers; i++) {
      const p = i / (layers - 1);
      const yBase = hz + depth * Math.pow(p, 1.52) * 0.96 + 2;
      const amp = (1.1 + p * 21) * (0.55 + Math.min(1.2, H / 900));
      const wavelength = 48 + p * 265;
      const speed = (0.35 + p * 0.72) * (i % 2 === 0 ? 1 : -0.82);
      const phase = i * 1.73 + 0.4;
      const colTop = [
        Math.round(lerp(24, 7, p)), Math.round(lerp(86, 32, Math.pow(p, 0.8))), Math.round(lerp(122, 56, Math.pow(p, 0.8)))
      ];
      const colBot = [
        Math.round(lerp(13, 2, p)), Math.round(lerp(55, 14, p)), Math.round(lerp(86, 28, p))
      ];

      ctx.beginPath();
      ctx.moveTo(-W * 0.25, seaBottom + 30);
      ctx.lineTo(-W * 0.25, waveY(-W * 0.25, yBase, amp, wavelength, speed, phase, t));
      for (let x = -W * 0.25; x <= W * 1.25; x += step) {
        ctx.lineTo(x, waveY(x, yBase, amp, wavelength, speed, phase, t));
      }
      ctx.lineTo(W * 1.25, seaBottom + 30);
      ctx.closePath();
      const g = ctx.createLinearGradient(0, yBase - amp, 0, yBase + span * 0.42 + 40);
      g.addColorStop(0, 'rgb(' + colTop[0] + ',' + colTop[1] + ',' + colTop[2] + ')');
      g.addColorStop(1, 'rgb(' + colBot[0] + ',' + colBot[1] + ',' + colBot[2] + ')');
      ctx.fillStyle = g;
      ctx.fill();
      // Блик на гребне
      ctx.strokeStyle = 'rgba(165,230,255,' + (0.075 + p * 0.105) + ')';
      ctx.lineWidth = 0.9 + p * 1.1;
      ctx.beginPath();
      for (let x = -W * 0.25; x <= W * 1.25; x += step * 1.4) {
        const y = waveY(x, yBase, amp, wavelength, speed, phase, t);
        if (x === -W * 0.25) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      // Мягкий отсвет под гребнем
      if (p > 0.25) {
        ctx.strokeStyle = 'rgba(120,205,245,' + (0.03 + p * 0.045) + ')';
        ctx.lineWidth = 1.4 + p * 2.2;
        ctx.beginPath();
        for (let x = -W * 0.25; x <= W * 1.25; x += step * 1.6) {
          const y = waveY(x, yBase + 3 + p * 2.5, amp, wavelength, speed, phase, t);
          if (x === -W * 0.25) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // Пена на передних волнах
      if (i >= 5 && !reduced) {
        const foamSet = foams[i - 5];
        for (const f of foamSet) {
          const fx = ((f.x * W + t * f.sp * 26 * (0.4 + p)) % (W + 120)) - 60;
          const fy = waveY(fx, yBase, amp, wavelength, speed, phase, t) - amp * 0.25;
          const fw = f.w * W * (0.6 + p * 0.7);
          ctx.save();
          ctx.globalAlpha = (0.065 + 0.155 * p) * f.a;
          ctx.fillStyle = '#d4f0ff';
          ctx.beginPath();
          ctx.ellipse(fx, fy, fw, 1.2 + p * 2.2, -0.07 + 0.05 * Math.sin(t * 0.5 + f.ph), 0, TAU);
          ctx.fill();
          ctx.restore();
        }
      }
    }

    // Искры и блики по всей поверхности воды
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const seaSpan = (H - hz) * 0.98;
    for (const sp of sparkles) {
      const y = hz + 6 + seaSpan * Math.pow(sp.k, 1.3);
      const tw = Math.max(0, Math.sin(t * sp.sp + sp.ph));
      const a = tw * tw * (0.16 + sp.k * 0.42);
      if (a < 0.025) continue;
      const x = (((sp.x + sp.drift * t + Math.sin(t * 0.21 + sp.ph) * 0.008) % 1) + 1) % 1 * W;
      const w = (5 + sp.k * 18) * sp.w;
      ctx.fillStyle = 'rgba(196,234,255,' + a + ')';
      ctx.beginPath();
      ctx.ellipse(x, y, w, 0.8 + sp.k * 1.7, 0, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    // Лунная дорожка
    const mx = W * 0.765;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const g of glints) {
      const y = hz + 5 + depth * Math.pow(g.k, 1.38) * 0.82;
      const wobble = Math.sin(t * g.sp + g.ph) * (4 + g.k * 16);
      const w = (8 + g.k * 26) * g.w;
      const pulse = 0.5 + 0.5 * Math.sin(t * g.sp * 1.5 + g.ph);
      const a = (0.06 + 0.22 * pulse) * (1 - g.k * 0.6);
      ctx.fillStyle = 'rgba(200,232,255,' + a + ')';
      ctx.beginPath();
      ctx.ellipse(mx + wobble, y, w, 1.2 + g.k * 2.8, 0, 0, TAU);
      ctx.fill();
      // яркое ядро блика
      ctx.fillStyle = 'rgba(244,251,255,' + (a * 1.15) + ')';
      ctx.beginPath();
      ctx.ellipse(mx + wobble + w * 0.16, y, w * 0.42, 0.7 + g.k * 1.2, 0, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawBeams(t, hz, ship) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const lh = clamp(H * 0.075, 34, 70);
    const lx = Math.max(36, W * 0.115);
    const ly = hz - lh - 7;
    // Маяк слева
    drawBeam(lx, ly, -1.12 + Math.sin(t * 0.27) * 0.42, H * 0.72, H * 0.2, '150,220,255', 0.15);
    // Прожекторы корабля
    const by = ship.sy - ship.h * 2.35;
    drawBeam(ship.sx - ship.L * 0.09, by, -1.38 + Math.sin(t * 0.35 + 0.8) * 0.34, H * 0.85, H * 0.22, '175,228,255', 0.115);
    drawBeam(ship.sx + ship.L * 0.12, by, -1.83 + Math.sin(t * 0.3 + 2.2) * 0.33, H * 0.78, H * 0.19, '255,238,196', 0.085);
    // Дальний прожектор справа
    drawBeam(W * 0.965, hz - 6, -1.72 + Math.sin(t * 0.22 + 4.1) * 0.38, H * 0.58, H * 0.16, '140,215,255', 0.08);
    ctx.restore();
  }

  function drawLighthouseAndIsland(t, hz) {
    const lx = Math.max(36, W * 0.115);
    const lh = clamp(H * 0.075, 34, 70);
    const base = hz + 4;
    ctx.save();
    ctx.fillStyle = '#03101c';
    // Остров
    ctx.beginPath();
    ctx.moveTo(-W * 0.05, base + 10);
    ctx.quadraticCurveTo(W * 0.015, hz - 14, W * 0.06, hz - 8);
    ctx.quadraticCurveTo(W * 0.1, hz - 20, W * 0.15, hz - 5);
    ctx.quadraticCurveTo(W * 0.2, hz - 12, W * 0.27, base + 10);
    ctx.closePath();
    ctx.fill();
    // Башня маяка
    const tw = lh * 0.22;
    ctx.beginPath();
    ctx.moveTo(lx - tw * 0.55, base);
    ctx.lineTo(lx - tw * 0.34, base - lh);
    ctx.lineTo(lx + tw * 0.34, base - lh);
    ctx.lineTo(lx + tw * 0.55, base);
    ctx.closePath();
    ctx.fill();
    // Галерея и фонарь
    ctx.fillRect(lx - tw * 0.56, base - lh - 2, tw * 1.12, 4);
    ctx.fillRect(lx - tw * 0.27, base - lh - 10, tw * 0.54, 9);
    ctx.beginPath();
    ctx.moveTo(lx - tw * 0.38, base - lh - 10);
    ctx.lineTo(lx, base - lh - 19);
    ctx.lineTo(lx + tw * 0.38, base - lh - 10);
    ctx.closePath();
    ctx.fill();
    // Тёплый огонёк
    const lglow = ctx.createRadialGradient(lx, base - lh - 5.5, 0, lx, base - lh - 5.5, 18);
    lglow.addColorStop(0, 'rgba(255,226,150,0.95)');
    lglow.addColorStop(0.25, 'rgba(255,205,110,0.45)');
    lglow.addColorStop(1, 'rgba(255,190,90,0)');
    ctx.fillStyle = lglow;
    ctx.beginPath();
    ctx.arc(lx, base - lh - 5.5, 18, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  function drawShip(t, hz, ship) {
    const L = ship.L;
    const h = ship.h;
    const bob = reduced ? 0 : Math.sin(t * 0.55) * 1.6;
    const tilt = reduced ? 0 : Math.sin(t * 0.42 + 1.2) * 0.007;
    ctx.save();
    ctx.translate(ship.sx, ship.sy + bob);
    ctx.rotate(tilt);
    ctx.fillStyle = '#020d18';
    // Корпус
    ctx.beginPath();
    ctx.moveTo(-L * 0.5, 0);
    ctx.lineTo(-L * 0.455, -h * 1.0);
    ctx.lineTo(-L * 0.39, -h * 1.25);
    ctx.lineTo(L * 0.4, -h * 1.25);
    ctx.lineTo(L * 0.47, -h * 0.82);
    ctx.lineTo(L * 0.5, 0);
    ctx.closePath();
    ctx.fill();
    // Надстройка
    ctx.fillRect(-L * 0.16, -h * 2.2, L * 0.34, h * 1.1);
    ctx.fillRect(-L * 0.07, -h * 2.95, L * 0.16, h * 0.9);
    ctx.fillRect(-L * 0.26, -h * 1.55, L * 0.1, h * 0.45);
    ctx.fillRect(L * 0.2, -h * 1.55, L * 0.09, h * 0.45);
    // Труба
    ctx.fillRect(L * 0.055, -h * 2.6, L * 0.05, h * 0.75);
    // Мачта и реи
    ctx.fillRect(-L * 0.008, -h * 4.5, 2.2, h * 1.7);
    ctx.fillRect(-L * 0.06, -h * 3.95, L * 0.12, 2);
    ctx.fillRect(-L * 0.035, -h * 3.45, L * 0.075, 1.6);
    // Башни ГК
    const turrets = [-0.37, -0.29, 0.29, 0.365];
    for (const fx of turrets) {
      ctx.beginPath();
      ctx.arc(L * fx, -h * 1.2, h * 0.4, 0, TAU);
      ctx.fill();
      ctx.fillRect(L * fx - 1.3, -h * 1.86, 2.6, h * 0.7);
    }
    // Огни
    ctx.fillStyle = 'rgba(255,205,120,0.9)';
    ctx.beginPath();
    ctx.arc(-L * 0.02, -h * 3.7, 1.4, 0, TAU);
    ctx.arc(L * 0.08, -h * 2.8, 1.2, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(130,220,255,0.65)';
    ctx.fillRect(L * 0.44, -h * 0.7, 2, 2);
    ctx.restore();
  }

  function draw(t) {
    if (!ctx) return;
    const introP = reduced ? 1 : clamp((t - introStart) / introDur, 0, 1);
    const e = easeOutCubic(introP);
    const zoom = reduced ? 1 : lerp(1.33, 1.0, e) + Math.sin(t * 0.11) * 0.007;
    const panX = reduced ? 0 : (1 - e) * -0.04 + Math.sin(t * 0.06) * 0.007;
    const panY = reduced ? 0 : (1 - e) * 0.055 + Math.sin(t * 0.085) * 0.003;

    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.fillStyle = '#020b15';
    ctx.fillRect(0, 0, W, H);

    const hz = H * 0.47;
    const ship = shipMetrics();
    ctx.save();
    ctx.translate(W * 0.5 + panX * W, H * 0.6 + panY * H);
    ctx.scale(zoom, zoom);
    ctx.translate(-W * 0.5, -H * 0.6);

    drawSky(t, hz);
    drawMoon(t, hz);
    drawClouds(t, hz);
    drawBeams(t, hz, ship);
    drawSea(t, hz);
    drawLighthouseAndIsland(t, hz);
    drawShip(t, hz, ship);

    ctx.restore();

    // Мягкая дымка у нижнего края
    const bottom = ctx.createLinearGradient(0, H * 0.78, 0, H);
    bottom.addColorStop(0, 'rgba(1,8,16,0)');
    bottom.addColorStop(1, 'rgba(1,8,16,0.62)');
    ctx.fillStyle = bottom;
    ctx.fillRect(0, H * 0.78, W, H * 0.22);
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (!ctx || !W || !H) return;
    if (document.hidden) return;
    const t = ((now - startedAt) / 1000) * (reduced ? 0.25 : 1);
    draw(t);
  }

  function init(el) {
    canvas = el;
    resize();
    window.addEventListener('resize', resize);
    startedAt = performance.now() - 300;
    introStart = performance.now();
    introDur = 4300;
    if (!raf) raf = requestAnimationFrame(frame);
  }

  function replayIntro(duration) {
    if (reduced) return;
    introStart = performance.now();
    introDur = duration || 3200;
  }

  window.SBBackground = { init, replayIntro, resize };
})();
