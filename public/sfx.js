/* 首尔之夜 1979 —— 兵棋合成音效模块（纯 Web Audio API，零外部资源）
 * 暴露 window.SeoulSfx（亦兼容 CommonJS 以便 Node 单元测试）
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(root);
  else root.SeoulSfx = factory(root);
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this), function (root) {
  'use strict';

  const STORAGE_KEY = 'seoul-night-sfx-muted';

  let ctx = null;
  let masterGain = null;
  let compressor = null;
  let noiseBuf = null;
  let muted = loadMuted();
  let lastChargeAt = 0;
  let unlockBound = false;
  const listeners = new Set();

  function getAudioCtor() {
    if (!root) return null;
    return root.AudioContext || root.webkitAudioContext || null;
  }

  function loadMuted() {
    try {
      if (!root || !root.localStorage) return false;
      const v = root.localStorage.getItem(STORAGE_KEY);
      return v === '1' || v === 'true';
    } catch (_) {
      return false;
    }
  }

  function saveMuted(val) {
    try {
      if (root && root.localStorage) {
        root.localStorage.setItem(STORAGE_KEY, val ? '1' : '0');
      }
    } catch (_) {
      // 隐私模式或存储受限时忽略
    }
  }

  function notifyMuteChange() {
    listeners.forEach(function (fn) {
      try { fn(muted); } catch (_) {}
    });
  }

  function ensureContext() {
    if (muted) return null;
    const Ctor = getAudioCtor();
    if (!Ctor) return null;
    if (ctx && ctx.state === 'closed') {
      ctx = null;
      masterGain = null;
      compressor = null;
      noiseBuf = null;
    }
    if (!ctx) {
      try {
        ctx = new Ctor();
        masterGain = ctx.createGain();
        masterGain.gain.value = 0.92;
        if (typeof ctx.createDynamicsCompressor === 'function') {
          compressor = ctx.createDynamicsCompressor();
          compressor.threshold.value = -10;
          compressor.knee.value = 12;
          compressor.ratio.value = 4;
          compressor.attack.value = 0.003;
          compressor.release.value = 0.12;
          masterGain.connect(compressor);
          compressor.connect(ctx.destination);
        } else {
          compressor = null;
          masterGain.connect(ctx.destination);
        }
      } catch (_) {
        ctx = null;
        masterGain = null;
        compressor = null;
        return null;
      }
    }
    return ctx;
  }

  function ensureNoiseBuffer(audioCtx) {
    if (noiseBuf && noiseBuf.sampleRate === audioCtx.sampleRate) return noiseBuf;
    try {
      const length = Math.floor(audioCtx.sampleRate * 0.8);
      const buf = audioCtx.createBuffer(1, length, audioCtx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      noiseBuf = buf;
      return noiseBuf;
    } catch (_) {
      return null;
    }
  }

  function clamp(n, min, max) {
    return n < min ? min : (n > max ? max : n);
  }

  function playTone(audioCtx, opts) {
    const start = Math.max(audioCtx.currentTime, opts.start || audioCtx.currentTime);
    const dur = Math.max(0.015, opts.dur || 0.06);
    const attack = Math.min(dur * 0.4, Math.max(0.001, opts.attack != null ? opts.attack : 0.004));
    const peak = Math.max(0.0005, opts.gain != null ? opts.gain : 0.16);

    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.type = opts.type || 'sine';

    const f0 = Math.max(20, opts.freqStart || 440);
    const f1 = Math.max(20, opts.freqEnd != null ? opts.freqEnd : f0);
    osc.frequency.setValueAtTime(f0, start);
    if (f1 !== f0) {
      osc.frequency.exponentialRampToValueAtTime(f1, start + dur);
    }

    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(peak, start + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    if (opts.filterFreq && typeof audioCtx.createBiquadFilter === 'function') {
      const flt = audioCtx.createBiquadFilter();
      flt.type = opts.filterType || 'lowpass';
      flt.frequency.setValueAtTime(opts.filterFreq, start);
      if (opts.filterQ) flt.Q.setValueAtTime(opts.filterQ, start);
      osc.connect(flt);
      flt.connect(g);
    } else {
      osc.connect(g);
    }
    g.connect(masterGain);

    osc.start(start);
    osc.stop(start + dur + 0.02);
  }

  function playNoise(audioCtx, opts) {
    const buf = ensureNoiseBuffer(audioCtx);
    if (!buf || typeof audioCtx.createBufferSource !== 'function') return;
    const start = Math.max(audioCtx.currentTime, opts.start || audioCtx.currentTime);
    const dur = Math.max(0.015, opts.dur || 0.05);
    const attack = Math.min(dur * 0.35, Math.max(0.001, opts.attack != null ? opts.attack : 0.003));
    const peak = Math.max(0.0005, opts.gain != null ? opts.gain : 0.18);

    const src = audioCtx.createBufferSource();
    src.buffer = buf;

    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(peak, start + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    if (typeof audioCtx.createBiquadFilter === 'function') {
      const flt = audioCtx.createBiquadFilter();
      flt.type = opts.filterType || 'bandpass';
      const f0 = Math.max(40, opts.freq || 1200);
      flt.frequency.setValueAtTime(f0, start);
      if (opts.freqEnd && opts.freqEnd !== f0) {
        flt.frequency.exponentialRampToValueAtTime(Math.max(40, opts.freqEnd), start + dur);
      }
      flt.Q.setValueAtTime(opts.q != null ? opts.q : 1.4, start);
      src.connect(flt);
      flt.connect(g);
    } else {
      src.connect(g);
    }
    g.connect(masterGain);

    const maxOffset = Math.max(0, buf.duration - dur - 0.02);
    const offset = maxOffset > 0 ? Math.random() * maxOffset : 0;
    src.start(start, offset, dur + 0.02);
  }

  function runSafe(fn) {
    if (muted) return false;
    const audioCtx = ensureContext();
    if (!audioCtx || !masterGain) return false;
    const invoke = function () {
      if (muted || ctx !== audioCtx || !masterGain) return;
      if (audioCtx.state && audioCtx.state !== 'running') return;
      try {
        fn(audioCtx, audioCtx.currentTime);
      } catch (_) {}
    };
    if (audioCtx.state === 'running' || !audioCtx.state) {
      invoke();
      return true;
    }
    if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
      const queuedAt = Date.now();
      try {
        const p = audioCtx.resume();
        if (p && typeof p.then === 'function') {
          p.then(function () {
            // 丢弃自动播放受限期间积压的过期音效，防止首次点击瞬间同时爆音
            if (Date.now() - queuedAt > 350) return;
            invoke();
          }).catch(function () {});
          return true;
        }
      } catch (_) {}
    }
    return false;
  }

  // ---- 具体军用兵棋音效（响亮清晰、防破音） ----

  /** 棋子拿起轻响：清晰纸板/木片离盘感 */
  function pick() {
    return runSafe(function (c, t) {
      playNoise(c, { start: t, dur: 0.055, filterType: 'bandpass', freq: 2050, q: 1.8, gain: 0.42 });
      playTone(c, { start: t, dur: 0.068, type: 'triangle', freqStart: 460, freqEnd: 780, gain: 0.34 });
    });
  }

  /** 棋子落盘脆响：硬纸板/木质棋子落到地图板的扎实脆响 */
  function place() {
    return runSafe(function (c, t) {
      playNoise(c, { start: t, dur: 0.075, filterType: 'bandpass', freq: 1150, q: 1.2, gain: 0.65 });
      playNoise(c, { start: t, dur: 0.032, filterType: 'highpass', freq: 2400, q: 0.8, gain: 0.28 });
      playTone(c, { start: t, dur: 0.115, type: 'triangle', freqStart: 260, freqEnd: 92, gain: 0.58 });
    });
  }

  /** 按住蓄力轻震声（自动节流，level: 0..1） */
  function diceCharge(level) {
    const nowMs = Date.now();
    if (nowMs - lastChargeAt < 65) return false;
    lastChargeAt = nowMs;
    const lv = clamp(typeof level === 'number' && !isNaN(level) ? level : 0.4, 0, 1);
    return runSafe(function (c, t) {
      playTone(c, {
        start: t,
        dur: 0.068,
        type: 'triangle',
        freqStart: 150 + lv * 140,
        freqEnd: 115 + lv * 110,
        gain: 0.28 + lv * 0.20,
      });
      playNoise(c, {
        start: t,
        dur: 0.042,
        filterType: 'bandpass',
        freq: 1100 + lv * 1200,
        q: 1.8,
        gain: 0.22 + lv * 0.16,
      });
    });
  }

  /** 骰子连续翻滚弹跳声 */
  function diceRoll() {
    return runSafe(function (c, t) {
      const taps = [
        { dt: 0.000, f: 2150, tf: 560, g: 0.56 },
        { dt: 0.068, f: 1750, tf: 470, g: 0.50 },
        { dt: 0.138, f: 2420, tf: 620, g: 0.52 },
        { dt: 0.214, f: 1960, tf: 500, g: 0.46 },
        { dt: 0.298, f: 2300, tf: 580, g: 0.40 },
        { dt: 0.388, f: 2050, tf: 510, g: 0.34 },
      ];
      for (let i = 0; i < taps.length; i++) {
        const tap = taps[i];
        const jitter = (Math.random() - 0.5) * 0.012;
        const at = t + Math.max(0, tap.dt + jitter);
        playNoise(c, { start: at, dur: 0.042, filterType: 'bandpass', freq: tap.f, q: 1.9, gain: tap.g });
        playTone(c, { start: at, dur: 0.048, type: 'triangle', freqStart: tap.tf, freqEnd: tap.tf * 0.58, gain: tap.g * 0.68 });
      }
    });
  }

  /** 骰子落定脆响（主落桌 + 二次清晰回弹） */
  function diceLand() {
    return runSafe(function (c, t) {
      // 主落地
      playNoise(c, { start: t, dur: 0.058, filterType: 'bandpass', freq: 2050, q: 1.7, gain: 0.68 });
      playTone(c, { start: t, dur: 0.095, type: 'triangle', freqStart: 290, freqEnd: 115, gain: 0.60 });
      // 二次微弹
      playNoise(c, { start: t + 0.072, dur: 0.042, filterType: 'bandpass', freq: 2450, q: 2.0, gain: 0.44 });
      playTone(c, { start: t + 0.072, dur: 0.058, type: 'triangle', freqStart: 380, freqEnd: 195, gain: 0.36 });
      // 稳定停靠轻触
      playNoise(c, { start: t + 0.132, dur: 0.028, filterType: 'bandpass', freq: 2700, q: 2.2, gain: 0.24 });
    });
  }

  /** 炮击发射 + 呼啸 + 落点低沉爆炸 */
  function cannon() {
    return runSafe(function (c, t) {
      // 发射炮口音
      playTone(c, { start: t, dur: 0.26, type: 'sine', freqStart: 150, freqEnd: 40, gain: 0.76, attack: 0.005 });
      playNoise(c, { start: t, dur: 0.18, filterType: 'lowpass', freq: 820, q: 0.8, gain: 0.60 });
      // 弹道呼啸
      playNoise(c, { start: t + 0.11, dur: 0.18, filterType: 'bandpass', freq: 1120, freqEnd: 360, q: 3.0, gain: 0.28, attack: 0.02 });
      // 落点爆炸
      const hitAt = t + 0.25;
      playTone(c, { start: hitAt, dur: 0.48, type: 'sine', freqStart: 96, freqEnd: 28, gain: 0.80, attack: 0.006 });
      playNoise(c, { start: hitAt, dur: 0.52, filterType: 'lowpass', freq: 620, freqEnd: 160, q: 0.9, gain: 0.72, attack: 0.008 });
    });
  }

  /** 交火命中/击杀音效 */
  function combatHit() {
    return runSafe(function (c, t) {
      // 紧促战术短双响
      playNoise(c, { start: t, dur: 0.068, filterType: 'bandpass', freq: 1480, q: 1.3, gain: 0.64 });
      playTone(c, { start: t, dur: 0.105, type: 'triangle', freqStart: 220, freqEnd: 78, gain: 0.56 });
      playNoise(c, { start: t + 0.088, dur: 0.075, filterType: 'bandpass', freq: 1280, q: 1.2, gain: 0.60 });
      playTone(c, { start: t + 0.088, dur: 0.125, type: 'triangle', freqStart: 185, freqEnd: 65, gain: 0.55 });
      // 干练确认泛音
      playTone(c, { start: t + 0.165, dur: 0.22, type: 'triangle', freqStart: 587.3, freqEnd: 587.3, gain: 0.34, filterFreq: 2200 });
      playTone(c, { start: t + 0.165, dur: 0.25, type: 'sine', freqStart: 880, freqEnd: 880, gain: 0.28 });
    });
  }

  /** 反杀/失利低沉提示 */
  function combatBackfire() {
    return runSafe(function (c, t) {
      playNoise(c, { start: t, dur: 0.085, filterType: 'lowpass', freq: 720, q: 1.0, gain: 0.45 });
      playTone(c, { start: t, dur: 0.16, type: 'sawtooth', freqStart: 300, freqEnd: 235, gain: 0.36, filterFreq: 1050 });
      playTone(c, { start: t + 0.145, dur: 0.26, type: 'sawtooth', freqStart: 220, freqEnd: 145, gain: 0.42, filterFreq: 860 });
      playTone(c, { start: t + 0.145, dur: 0.28, type: 'sine', freqStart: 112, freqEnd: 76, gain: 0.45 });
    });
  }

  /** 目标城市易手短促电报/军号提示 */
  function capture() {
    return runSafe(function (c, t) {
      const notes = [
        { dt: 0.00, f: 392.00, dur: 0.11, g: 0.44 }, // G4
        { dt: 0.10, f: 523.25, dur: 0.11, g: 0.48 }, // C5
        { dt: 0.20, f: 659.25, dur: 0.14, g: 0.50 }, // E5
        { dt: 0.33, f: 783.99, dur: 0.28, g: 0.52 }, // G5
      ];
      for (let i = 0; i < notes.length; i++) {
        const n = notes[i];
        playTone(c, { start: t + n.dt, dur: n.dur, type: 'triangle', freqStart: n.f, freqEnd: n.f, gain: n.g, filterFreq: 2600 });
        playTone(c, { start: t + n.dt, dur: n.dur * 0.9, type: 'sine', freqStart: n.f * 2, freqEnd: n.f * 2, gain: n.g * 0.32 });
      }
    });
  }

  /** 回合切换/竞价揭晓复古电报滴答声 */
  function telegraph() {
    return runSafe(function (c, t) {
      const seq = [
        { dt: 0.000, dur: 0.062 },
        { dt: 0.088, dur: 0.062 },
        { dt: 0.176, dur: 0.145 },
        { dt: 0.350, dur: 0.068 },
      ];
      for (let i = 0; i < seq.length; i++) {
        const seg = seq[i];
        playTone(c, { start: t + seg.dt, dur: seg.dur, type: 'sine', freqStart: 860, freqEnd: 860, gain: 0.38, attack: 0.004 });
        playNoise(c, { start: t + seg.dt, dur: 0.020, filterType: 'bandpass', freq: 2600, q: 2.2, gain: 0.20 });
      }
    });
  }

  /** 清脆 UI 点击音 */
  function click() {
    return runSafe(function (c, t) {
      playTone(c, { start: t, dur: 0.052, type: 'triangle', freqStart: 1260, freqEnd: 840, gain: 0.38, attack: 0.002 });
      playNoise(c, { start: t, dur: 0.026, filterType: 'bandpass', freq: 2350, q: 1.8, gain: 0.22 });
    });
  }

  /** 清晰取消/退回音 */
  function cancel() {
    return runSafe(function (c, t) {
      playTone(c, { start: t, dur: 0.085, type: 'triangle', freqStart: 480, freqEnd: 290, gain: 0.38, attack: 0.003 });
      playTone(c, { start: t + 0.07, dur: 0.095, type: 'sine', freqStart: 320, freqEnd: 220, gain: 0.30, attack: 0.003 });
    });
  }

  const METHODS = {
    pick: pick,
    place: place,
    diceCharge: diceCharge,
    diceRoll: diceRoll,
    diceLand: diceLand,
    cannon: cannon,
    combatHit: combatHit,
    combatBackfire: combatBackfire,
    capture: capture,
    telegraph: telegraph,
    click: click,
    cancel: cancel,
  };

  function play(name, arg) {
    const fn = METHODS[name];
    if (typeof fn !== 'function') return false;
    return fn(arg);
  }

  function unlock() {
    if (muted) return false;
    const audioCtx = ensureContext();
    if (!audioCtx) return false;
    if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
      try {
        const p = audioCtx.resume();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      } catch (_) {}
    }
    return true;
  }

  function isMuted() {
    return muted;
  }

  function setMuted(val) {
    const next = !!val;
    if (next !== muted) {
      muted = next;
      saveMuted(muted);
      notifyMuteChange();
    } else {
      saveMuted(muted);
    }
    return muted;
  }

  function toggleMute() {
    const next = setMuted(!muted);
    if (!next) telegraph();
    return next;
  }

  function onMuteChange(fn) {
    if (typeof fn !== 'function') return function () {};
    listeners.add(fn);
    return function () { listeners.delete(fn); };
  }

  function destroy() {
    listeners.clear();
    if (ctx && typeof ctx.close === 'function') {
      try {
        const p = ctx.close();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      } catch (_) {}
    }
    ctx = null;
    masterGain = null;
    compressor = null;
    noiseBuf = null;
  }

  function bindAutoUnlock() {
    if (unlockBound || typeof document === 'undefined' || !document.addEventListener) return;
    unlockBound = true;
    const detach = function () {
      document.removeEventListener('pointerdown', onGesture, true);
      document.removeEventListener('click', onGesture, true);
      document.removeEventListener('touchend', onGesture, true);
      document.removeEventListener('keydown', onGesture, true);
    };
    const onGesture = function () {
      if (muted) return;
      const audioCtx = ensureContext();
      if (!audioCtx) return;
      if (audioCtx.state === 'running') {
        detach();
        return;
      }
      if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
        try {
          const p = audioCtx.resume();
          if (p && typeof p.then === 'function') {
            p.then(function () { if (ctx && ctx.state === 'running') detach(); }).catch(function () {});
          }
        } catch (_) {}
      }
    };
    document.addEventListener('pointerdown', onGesture, { capture: true, passive: true });
    document.addEventListener('click', onGesture, { capture: true, passive: true });
    document.addEventListener('touchend', onGesture, { capture: true, passive: true });
    document.addEventListener('keydown', onGesture, { capture: true, passive: true });
  }

  bindAutoUnlock();

  return {
    STORAGE_KEY: STORAGE_KEY,
    isMuted: isMuted,
    setMuted: setMuted,
    toggleMute: toggleMute,
    onMuteChange: onMuteChange,
    unlock: unlock,
    play: play,
    pick: pick,
    place: place,
    diceCharge: diceCharge,
    diceRoll: diceRoll,
    diceLand: diceLand,
    cannon: cannon,
    combatHit: combatHit,
    combatBackfire: combatBackfire,
    capture: capture,
    telegraph: telegraph,
    click: click,
    cancel: cancel,
    destroy: destroy,
  };
});
