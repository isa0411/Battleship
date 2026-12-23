/* Морской бой на четверых — синтезированный звук и музыка на Web Audio API */
(function () {
  let ctx = null;
  let master = null;
  let sfxBus = null;
  let musicBus = null;
  let musicSend = null;
  let delayNode = null;
  let noiseBuffer = null;
  let started = false;
  let musicTimer = null;
  let musicNext = 0;
  let musicStep = 0;
  const cfg = { sound: true, music: true };
  const LOOP = 32;
  const STEP = 0.34;

  function ensure() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
    } catch (err) {
      ctx = null;
      return null;
    }
    master = ctx.createGain();
    master.gain.value = 0.92;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 22;
    comp.ratio.value = 5;
    comp.attack.value = 0.004;
    comp.release.value = 0.22;
    master.connect(comp);
    comp.connect(ctx.destination);

    sfxBus = ctx.createGain();
    sfxBus.gain.value = cfg.sound ? 0.9 : 0;
    sfxBus.connect(master);

    musicBus = ctx.createGain();
    musicBus.gain.value = 0.62;
    musicBus.connect(master);

    delayNode = ctx.createDelay(1.2);
    delayNode.delayTime.value = 0.46;
    const fb = ctx.createGain();
    fb.gain.value = 0.3;
    const wet = ctx.createGain();
    wet.gain.value = 0.34;
    musicSend = ctx.createGain();
    musicSend.gain.value = 0.5;
    musicSend.connect(delayNode);
    delayNode.connect(fb);
    fb.connect(delayNode);
    delayNode.connect(wet);
    wet.connect(musicBus);

    // 2 секунды белого шума для всех эффектов
    noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return ctx;
  }

  function now() { return ctx ? ctx.currentTime : 0; }

  function applyGains() {
    if (!ctx) return;
    const t = now();
    sfxBus.gain.setTargetAtTime(cfg.sound ? 0.9 : 0, t, 0.03);
    musicBus.gain.setTargetAtTime(cfg.music ? 0.62 : 0, t, 0.12);
  }

  function unlock() {
    if (!ensure()) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    if (!started) {
      started = true;
      musicNext = ctx.currentTime + 0.12;
      musicStep = 0;
      startMusic();
    }
  }

  function startMusic() {
    if (musicTimer) return;
    musicTimer = setInterval(scheduleMusic, 260);
    scheduleMusic();
  }

  const N = {
    D2: 73.42, A2: 110.0, Bb2: 116.54, D3: 146.83, E3: 164.81, F3: 174.61, G3: 196.0, A3: 220.0, Bb3: 233.08,
    C4: 261.63, D4: 293.66, E4: 329.63, F4: 349.23, G4: 392.0, A4: 440.0, Bb4: 466.16, C5: 523.25, D5: 587.33, E5: 659.25, F5: 698.46, A5: 880.0
  };

  const ARP_A = ['D4', 'A4', 'F4', 'A4', 'C5', 'A4', 'F4', 'D4', 'E4', 'G4', 'Bb4', 'G4', 'A4', 'E4', 'C4', 'D4'];
  const ARP_B = ['D4', 'A4', 'F4', 'C5', 'D5', 'A4', 'F4', 'D4', 'G4', 'Bb4', 'D5', 'Bb4', 'A4', 'F4', 'E4', 'D4'];
  const BASS_A = { 0: 'D2', 6: 'D2', 8: 'A2', 12: 'D2', 14: 'D2' };
  const BASS_B = { 0: 'D2', 6: 'Bb2', 8: 'A2', 12: 'D2', 14: 'A2' };

  function scheduleMusic() {
    if (!ctx || !started) return;
    const t = now();
    if (!cfg.music) { musicNext = Math.max(musicNext, t + 0.1); return; }
    if (musicNext < t - 0.25) musicNext = t + 0.08;
    while (musicNext < t + 0.85) {
      scheduleMusicStep(musicStep, musicNext);
      musicNext += STEP;
      musicStep = (musicStep + 1) % LOOP;
    }
  }

  function scheduleMusicStep(step, when) {
    const sectionB = step >= 16;
    const s = step % 16;
    const arp = sectionB ? ARP_B : ARP_A;
    const bass = sectionB ? BASS_B : BASS_A;

    // Мягкие аккорды-пэды в начале каждой половины
    if (s === 0) {
      const chord = sectionB ? [N.Bb2, N.F3, N.D4, N.F4] : [N.D3, N.A3, N.F4, N.A4];
      chord.forEach((f, i) => {
        schedulePad(f, when, STEP * 16, i === 0 ? 0.055 : 0.032, i === 2 ? 'sine' : 'triangle');
      });
    }
    // Бас
    if (bass[s] !== undefined) {
      tone({ freq: N[bass[s]], type: 'triangle', dur: 0.46, gain: 0.17, attack: 0.02, when: when - now(), bus: musicBus, lowpass: 280 });
      tone({ freq: N[bass[s]] / 2, type: 'sine', dur: 0.5, gain: 0.12, attack: 0.02, when: when - now(), bus: musicBus });
    }
    // Арпеджио с эхом
    if (arp[s]) {
      const f = N[arp[s]];
      const dest = s % 2 === 0 ? musicSend : musicBus;
      tone({ freq: f, type: 'triangle', dur: 0.26, gain: s % 4 === 0 ? 0.052 : 0.035, attack: 0.006, when: when - now(), bus: dest, lowpass: 2400 });
    }
    // Редкий сонар
    if (step === 7 || step === 25) {
      tone({ freq: 980, to: 760, type: 'sine', dur: 1.25, gain: 0.038, attack: 0.01, when: when - now(), bus: musicSend });
    }
    // Дыхание волн
    if (s === 4 || s === 12) {
      noise({ dur: 2.2, gain: 0.016, type: 'bandpass', freq: 520, freqTo: 280, Q: 0.7, attack: 0.7, when: when - now(), bus: musicBus });
    }
  }

  function schedulePad(freq, when, dur, gain, type) {
    if (!ctx) return;
    const t = Math.max(when, now() + 0.01);
    const osc = ctx.createOscillator();
    const o2 = ctx.createOscillator();
    const g = ctx.createGain();
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 720;
    f.Q.value = 0.5;
    osc.type = type || 'triangle';
    osc.frequency.value = freq;
    o2.type = 'sine';
    o2.frequency.value = freq * 1.003;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 1.1);
    g.gain.setValueAtTime(gain, t + Math.max(1.2, dur - 1.4));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 1.1);
    osc.connect(g); o2.connect(g); g.connect(f); f.connect(musicBus);
    osc.start(t); o2.start(t);
    osc.stop(t + dur + 1.2); o2.stop(t + dur + 1.2);
  }

  /* --- Базовые генераторы --- */
  function tone(o) {
    if (!ctx) return;
    const t0 = now() + Math.max(0, o.when || 0) + 0.001;
    const dur = o.dur || 0.15;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(Math.max(20, o.freq), t0);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), t0 + dur);
    const peak = o.gain === undefined ? 0.15 : o.gain;
    const attack = o.attack === undefined ? 0.005 : o.attack;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + Math.min(attack, dur * 0.6));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    let node = osc;
    if (o.lowpass) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = o.lowpass;
      node.connect(f);
      node = f;
    }
    node.connect(g);
    const dest = typeof o.bus === 'string' ? (o.bus === 'music' ? musicBus : sfxBus) : (o.bus || sfxBus);
    if (o.pan !== undefined && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, o.pan));
      g.connect(p); p.connect(dest);
    } else {
      g.connect(dest);
    }
    osc.start(t0);
    osc.stop(t0 + dur + 0.04);
  }

  function noise(o) {
    if (!ctx || !noiseBuffer) return;
    const t0 = now() + Math.max(0, o.when || 0) + 0.001;
    const dur = o.dur || 0.2;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = o.type || 'bandpass';
    f.frequency.setValueAtTime(o.freq || 1000, t0);
    if (o.freqTo) f.frequency.exponentialRampToValueAtTime(Math.max(30, o.freqTo), t0 + dur);
    f.Q.value = o.Q === undefined ? 0.8 : o.Q;
    const g = ctx.createGain();
    const peak = o.gain === undefined ? 0.2 : o.gain;
    const attack = o.attack === undefined ? 0.005 : o.attack;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + Math.min(attack, dur * 0.5));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f); f.connect(g);
    g.connect(o.bus || sfxBus);
    const maxOffset = Math.max(0, noiseBuffer.duration - dur - 0.1);
    src.start(t0, Math.random() * maxOffset);
    src.stop(t0 + dur + 0.05);
  }

  /* --- Эффекты интерфейса --- */
  function click() {
    if (!ctx) return;
    tone({ freq: 380, to: 300, type: 'triangle', dur: 0.045, gain: 0.045, attack: 0.002 });
  }

  function error() {
    if (!ctx) return;
    tone({ freq: 170, to: 120, type: 'square', dur: 0.13, gain: 0.055, lowpass: 700 });
  }

  function place() {
    if (!ctx) return;
    tone({ freq: 150, to: 85, type: 'sine', dur: 0.13, gain: 0.18 });
    tone({ freq: 520, to: 700, type: 'triangle', dur: 0.06, gain: 0.05 });
  }

  function rotate() {
    if (!ctx) return;
    tone({ freq: 420, to: 600, type: 'triangle', dur: 0.07, gain: 0.065 });
  }

  function random() {
    if (!ctx) return;
    [440, 554, 659, 880].forEach((f, i) => tone({ freq: f, type: 'triangle', dur: 0.12, gain: 0.06, when: i * 0.055 }));
  }

  function ready() {
    if (!ctx) return;
    tone({ freq: 392, type: 'triangle', dur: 0.18, gain: 0.1 });
    tone({ freq: 587.33, type: 'triangle', dur: 0.28, gain: 0.1, when: 0.1 });
  }

  function lotTick(progress) {
    if (!ctx) return;
    const p = progress === undefined ? 0.3 : progress;
    tone({ freq: 760 + p * 240, to: 560 + p * 240, type: 'square', dur: 0.035, gain: 0.045, lowpass: 1600 });
  }

  function lotWin() {
    if (!ctx) return;
    [293.66, 369.99, 440, 587.33, 739.99].forEach((f, i) => {
      tone({ freq: f, type: 'triangle', dur: 0.7, gain: 0.095, attack: 0.01, when: i * 0.045 });
      tone({ freq: f * 2, type: 'sine', dur: 0.4, gain: 0.03, when: i * 0.045 });
    });
    noise({ dur: 0.9, gain: 0.04, type: 'highpass', freq: 4200, attack: 0.02 });
  }

  /* --- Бой --- */
  function rocket() {
    if (!ctx) return;
    // Стартовый хлопок и шипение
    noise({ dur: 0.15, gain: 0.1, type: 'highpass', freq: 2600, attack: 0.004 });
    // Рёв разгоняющегося двигателя (whoosh)
    noise({ dur: 0.64, gain: 0.13, type: 'bandpass', freq: 300, freqTo: 2400, Q: 1.3, attack: 0.09 });
    // Свист ракеты (whistle) — тон скользит вверх
    tone({ freq: 640, to: 1980, type: 'sine', dur: 0.5, gain: 0.07, attack: 0.07 });
    tone({ freq: 1280, to: 3960, type: 'triangle', dur: 0.42, gain: 0.022, attack: 0.09 });
    // Низкий рокот
    tone({ freq: 84, to: 176, type: 'sawtooth', dur: 0.58, gain: 0.06, attack: 0.1, lowpass: 620 });
    // Удаляющийся шлейф (хвост звука)
    noise({ dur: 0.48, gain: 0.06, type: 'bandpass', freq: 1100, freqTo: 320, Q: 0.9, when: 0.34, attack: 0.06 });
  }

  function explosion(big) {
    if (!ctx) return;
    const k = big ? 1.25 : 1;
    tone({ freq: 135, to: 32, type: 'sine', dur: 0.72 * k, gain: 0.55, attack: 0.004 });
    tone({ freq: 72, to: 26, type: 'triangle', dur: 0.9 * k, gain: 0.3, attack: 0.01, lowpass: 220 });
    noise({ dur: 0.55 * k, gain: 0.42, type: 'lowpass', freq: 2400, freqTo: 180, Q: 0.7, attack: 0.004 });
    noise({ dur: 0.16, gain: 0.24, type: 'bandpass', freq: 1500, freqTo: 500, Q: 0.8 });
    if (big) {
      noise({ dur: 0.45, gain: 0.2, type: 'lowpass', freq: 900, freqTo: 120, when: 0.14 });
      tone({ freq: 58, to: 24, type: 'sine', dur: 1.1, gain: 0.34, when: 0.08 });
    }
  }

  function splash() {
    if (!ctx) return;
    noise({ dur: 0.3, gain: 0.22, type: 'bandpass', freq: 1900, freqTo: 480, Q: 0.9, attack: 0.006 });
    noise({ dur: 0.14, gain: 0.1, type: 'highpass', freq: 3200 });
    tone({ freq: 330, to: 95, type: 'sine', dur: 0.24, gain: 0.07, attack: 0.004 });
  }

  function signal() {
    if (!ctx) return;
    [0, 0.17, 0.34].forEach((w) => {
      tone({ freq: 990, to: 780, type: 'sine', dur: 0.13, gain: 0.17, attack: 0.006, when: w });
      tone({ freq: 1980, type: 'sine', dur: 0.05, gain: 0.03, when: w });
    });
  }

  function timerTick(sec) {
    if (!ctx) return;
    const base = sec <= 1 ? 1040 : 860;
    tone({ freq: base, type: 'triangle', dur: 0.075, gain: 0.09, attack: 0.004 });
  }

  function timeout() {
    if (!ctx) return;
    tone({ freq: 190, to: 95, type: 'sawtooth', dur: 0.34, gain: 0.11, lowpass: 900 });
    tone({ freq: 190, to: 95, type: 'sawtooth', dur: 0.34, gain: 0.11, lowpass: 900, when: 0.4 });
    tone({ freq: 70, to: 40, type: 'sine', dur: 0.6, gain: 0.2, when: 0.4 });
  }

  function sunk() {
    if (!ctx) return;
    explosion(true);
    tone({ freq: 73.42, to: 49, type: 'sawtooth', dur: 0.95, gain: 0.12, attack: 0.06, when: 0.16, lowpass: 320 });
    tone({ freq: 110, to: 73.42, type: 'triangle', dur: 0.7, gain: 0.09, attack: 0.08, when: 0.2, lowpass: 500 });
  }

  function eliminate() {
    if (!ctx) return;
    [392, 329.63, 261.63, 196].forEach((f, i) => {
      tone({ freq: f, to: f * 0.94, type: 'triangle', dur: 0.26, gain: 0.12, when: i * 0.15, lowpass: 1200 });
    });
    tone({ freq: 65, to: 38, type: 'sine', dur: 0.8, gain: 0.25, when: 0.42 });
  }

  function fanfare() {
    if (!ctx) return;
    const seq = [293.66, 369.99, 440, 587.33, 739.99, 880];
    seq.forEach((f, i) => {
      tone({ freq: f, type: 'triangle', dur: 0.55, gain: 0.115, attack: 0.012, when: i * 0.085 });
      tone({ freq: f * 0.5, type: 'sawtooth', dur: 0.45, gain: 0.045, when: i * 0.085, lowpass: 800 });
    });
    [293.66, 440, 587.33, 880].forEach((f) => tone({ freq: f, type: 'triangle', dur: 1.9, gain: 0.055, attack: 0.08, when: 0.62 }));
    noise({ dur: 1.5, gain: 0.05, type: 'highpass', freq: 5200, attack: 0.04, when: 0.55 });
    tone({ freq: 73.42, to: 73.42, type: 'sine', dur: 1.5, gain: 0.13, when: 0.62 });
  }

  function applySettings(next) {
    if (!next) return;
    if (next.sound !== undefined) cfg.sound = !!next.sound;
    if (next.music !== undefined) cfg.music = !!next.music;
    if (ctx) applyGains();
    if (cfg.music && started) {
      if (!musicTimer) startMusic();
      if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    }
  }

  function suspendForHidden(hidden) {
    if (!ctx) return;
    if (hidden) {
      if (ctx.state === 'running') ctx.suspend().catch(() => {});
    } else if (started) {
      ctx.resume().catch(() => {});
    }
  }

  window.SBAudio = {
    unlock, applySettings, click, error, place, rotate, random, ready, lotTick, lotWin,
    rocket, explosion, splash, signal, timerTick, timeout, sunk, eliminate, fanfare,
    suspendForHidden,
    get state() { return ctx ? ctx.state : 'none'; }
  };
})();
