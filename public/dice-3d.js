/* 首尔之夜 1979 —— 3D 物理感六面体投骰组件 & 迷你 CRT 联动渲染器
 * 纯 DOM/SVG + CSS 3D Transform，自包含样式，零外部依赖。
 * 暴露 window.SeoulDice3D（亦兼容 CommonJS 以便 Node 单元测试）
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(root);
  else root.SeoulDice3D = factory(root);
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this), function (root) {
  'use strict';

  const STYLE_ID = 'seoul-dice3d-styles';

  // 兜底战斗结果表（与 engine-data.js 中 SeoulData.CRT 保持完全一致）
  const FALLBACK_CRT = {
    '1:2': ['DR', 'EX', '/', 'AE', 'AE', 'AE'],
    '1:1': ['D1', 'DR', 'EX', '/', '/', 'AE'],
    '2:1': ['D1R', 'D1', 'DR', 'DR', 'EX', '/'],
    '3:1': ['DE', 'D1R', 'D1', 'DR', 'DR', 'EX'],
    'barrage': ['/', '/', '/', '/', 'DR', 'D1'],
  };

  const CRT_META = {
    DE:  { label: 'DE',  desc: '守方全灭',   tone: 'win' },
    D1R: { label: 'D1R', desc: '守方损1且退', tone: 'win' },
    D1:  { label: 'D1',  desc: '守方损1',     tone: 'win' },
    DR:  { label: 'DR',  desc: '守方撤退',   tone: 'adv' },
    EX:  { label: 'EX',  desc: '双方各损1',   tone: 'exchange' },
    AE:  { label: 'AE',  desc: '攻方损1',     tone: 'backfire' },
    '-': { label: '-',   desc: '无战果',     tone: 'neutral' },
  };

  // 各面正对屏幕(+Z)时立方体所需旋转角 (rotateX, rotateY)
  const FACE_ROT = {
    1: { x: 0,   y: 0 },
    2: { x: 0,   y: -90 },
    3: { x: -90, y: 0 },
    4: { x: 90,  y: 0 },
    5: { x: 0,   y: 90 },
    6: { x: 0,   y: 180 },
  };

  // 经典象牙白军棋骰子：1 点与 4 点为暗红凹点，其余为深军蓝凹点
  const PIPS = {
    1: [[30, 30, 6.8, true]],
    2: [[17.5, 17.5, 4.9, false], [42.5, 42.5, 4.9, false]],
    3: [[16.5, 16.5, 4.7, false], [30, 30, 4.7, false], [43.5, 43.5, 4.7, false]],
    4: [[17.5, 17.5, 4.9, true], [42.5, 17.5, 4.9, true], [17.5, 42.5, 4.9, true], [42.5, 42.5, 4.9, true]],
    5: [[16.5, 16.5, 4.6, false], [43.5, 16.5, 4.6, false], [30, 30, 4.9, false], [16.5, 43.5, 4.6, false], [43.5, 43.5, 4.6, false]],
    6: [[17.5, 14.5, 4.4, false], [17.5, 30, 4.4, false], [17.5, 45.5, 4.4, false], [42.5, 14.5, 4.4, false], [42.5, 30, 4.4, false], [42.5, 45.5, 4.4, false]],
  };

  const crtTimers = typeof WeakMap !== 'undefined' ? new WeakMap() : null;

  function prefersReducedMotion() {
    try {
      return !!(root && root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_) {
      return false;
    }
  }

  function getSfx() {
    return (root && root.SeoulSfx) ? root.SeoulSfx : null;
  }

  function clampFace(v) {
    const n = Number(v);
    if (n >= 1 && n <= 6) return Math.round(n);
    return 6;
  }

  function clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  }

  function normalizeResultCode(raw) {
    if (!raw || raw === '/' || raw === '-' || raw === '—') return '-';
    const k = String(raw).trim().toUpperCase();
    return CRT_META[k] ? k : '-';
  }

  function getCrtRow(col) {
    const table = (root && root.SeoulData && root.SeoulData.CRT) ? root.SeoulData.CRT : FALLBACK_CRT;
    if (!col) return null;
    const key = String(col).trim();
    if (table[key]) return { col: key, row: table[key] };
    if (FALLBACK_CRT[key]) return { col: key, row: FALLBACK_CRT[key] };
    return null;
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function ensureStyles() {
    if (typeof document === 'undefined' || !document.head) return;
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = [
      ':root { --sd3d-size: 60px; }',
      '@media (max-width: 760px) { :root { --sd3d-size: 50px; } }',
      '.sd3d-wrap { display: inline-flex; flex-direction: column; align-items: center; gap: 6px; user-select: none; -webkit-user-select: none; }',
      '.sd3d-stage { position: relative; width: calc(var(--sd3d-size) + 18px); height: calc(var(--sd3d-size) + 16px); display: grid; place-items: center; perspective: 460px; cursor: default; touch-action: none; border-radius: 10px; outline: none; }',
      '.sd3d-stage.is-interactive { cursor: grab; }',
      '.sd3d-stage.is-interactive:active, .sd3d-stage.is-charging { cursor: grabbing; }',
      '.sd3d-stage:focus-visible { box-shadow: 0 0 0 3px #5e92b7; }',
      '.sd3d-shadow { position: absolute; bottom: 2px; left: 50%; width: calc(var(--sd3d-size) * 0.86); height: 12px; transform: translateX(-50%) scale(1); border-radius: 50%; background: radial-gradient(ellipse at center, rgba(24, 38, 50, 0.38) 0%, rgba(24, 38, 50, 0.14) 55%, rgba(24, 38, 50, 0) 78%); pointer-events: none; transition: transform 0.18s ease, opacity 0.18s ease; }',
      '.sd3d-stage.is-throwing .sd3d-shadow { transform: translateX(-50%) scale(0.68); opacity: 0.45; }',
      '.sd3d-stage.is-charging .sd3d-shadow { transform: translateX(-50%) scale(1.06); opacity: 0.9; }',
      '.sd3d-stage.is-landed .sd3d-shadow { transform: translateX(-50%) scale(1.12); opacity: 0.95; }',
      '.sd3d-pivot { width: var(--sd3d-size); height: var(--sd3d-size); position: relative; transform-style: preserve-3d; will-change: transform; }',
      '.sd3d-stage.is-idle .sd3d-pivot { animation: sd3dIdleFloat 2.4s ease-in-out infinite; }',
      '.sd3d-stage.is-charging .sd3d-pivot { animation: sd3dChargeShake 0.085s linear infinite; }',
      '.sd3d-stage.is-landed .sd3d-pivot { animation: sd3dLandBounce 0.36s cubic-bezier(0.22, 1.35, 0.42, 1) 1; }',
      '.sd3d-cube { width: 100%; height: 100%; position: relative; transform-style: preserve-3d; will-change: transform; }',
      '.sd3d-core { position: absolute; inset: 3px; background: #cfc2a6; border-radius: 7px; pointer-events: none; }',
      '.sd3d-core-x { transform: rotateX(90deg); }',
      '.sd3d-core-y { transform: rotateY(90deg); }',
      '.sd3d-face { position: absolute; inset: 0; border-radius: 10px; backface-visibility: hidden; -webkit-backface-visibility: hidden; overflow: hidden; box-shadow: inset 0 0 0 1px rgba(105, 92, 68, 0.48), inset 0 2px 3px rgba(255, 255, 255, 0.75), inset 0 -2px 4px rgba(120, 102, 74, 0.28); background: linear-gradient(145deg, #fffef9 0%, #f4ecda 58%, #e2d6bc 100%); }',
      '.sd3d-face svg { display: block; width: 100%; height: 100%; }',
      '.sd3d-face-1 { transform: rotateY(0deg) translateZ(calc(var(--sd3d-size) / 2)); }',
      '.sd3d-face-6 { transform: rotateY(180deg) translateZ(calc(var(--sd3d-size) / 2)); }',
      '.sd3d-face-2 { transform: rotateY(90deg) translateZ(calc(var(--sd3d-size) / 2)); }',
      '.sd3d-face-5 { transform: rotateY(-90deg) translateZ(calc(var(--sd3d-size) / 2)); }',
      '.sd3d-face-3 { transform: rotateX(90deg) translateZ(calc(var(--sd3d-size) / 2)); }',
      '.sd3d-face-4 { transform: rotateX(-90deg) translateZ(calc(var(--sd3d-size) / 2)); }',
      '.sd3d-charge-bar { width: calc(var(--sd3d-size) + 12px); height: 6px; border-radius: 999px; background: #dbe3e7; border: 1px solid #bcc9d0; overflow: hidden; opacity: 0.72; transition: opacity 0.15s ease, border-color 0.15s ease; }',
      '.sd3d-charge-bar.is-active { opacity: 1; border-color: #8c6b27; }',
      '.sd3d-charge-bar.is-hidden { display: none; }',
      '.sd3d-charge-fill { width: 0%; height: 100%; border-radius: inherit; background: linear-gradient(90deg, #3a6484 0%, #c9993c 62%, #b53a36 100%); transition: width 0.04s linear; }',
      '.sd3d-charge-hint { font-size: 9px; line-height: 1.1; color: #677780; letter-spacing: 0.02em; white-space: nowrap; }',
      '@keyframes sd3dIdleFloat { 0%, 100% { transform: translateY(0px) rotateZ(-1.6deg); } 50% { transform: translateY(-3px) rotateZ(1.6deg); } }',
      '@keyframes sd3dChargeShake { 0% { transform: translate3d(calc(var(--sd3d-amp, 1.5px) * -1), calc(var(--sd3d-amp, 1.5px) * 0.6), 0) scale(0.97); } 33% { transform: translate3d(var(--sd3d-amp, 1.5px), calc(var(--sd3d-amp, 1.5px) * -0.7), 0) scale(0.96); } 66% { transform: translate3d(calc(var(--sd3d-amp, 1.5px) * -0.8), calc(var(--sd3d-amp, 1.5px) * -0.6), 0) scale(0.97); } 100% { transform: translate3d(var(--sd3d-amp, 1.5px), calc(var(--sd3d-amp, 1.5px) * 0.7), 0) scale(0.96); } }',
      '@keyframes sd3dLandBounce { 0% { transform: translateY(-4px) scale(1.08); } 45% { transform: translateY(2px) scale(0.94); } 78% { transform: translateY(-1px) scale(1.02); } 100% { transform: translateY(0) scale(1); } }',
      /* 迷你 CRT 战斗结果表联动组件 */
      '.sd3d-crt { margin-top: 8px; padding: 7px 8px; border-radius: 6px; background: #f3f6f7; border: 1px solid #cdd8dd; color: #243642; font-size: 11px; }',
      '.sd3d-crt-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 5px; font-size: 10px; line-height: 1.3; }',
      '.sd3d-crt-col { font-weight: 700; color: #263c50; letter-spacing: 0.03em; white-space: nowrap; }',
      '.sd3d-crt-status { color: #5b6d77; font-weight: 600; text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.sd3d-crt[data-state="hit"] .sd3d-crt-status { color: #8c3a23; font-weight: 700; }',
      '.sd3d-crt-grid { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 4px; }',
      '.sd3d-crt-cell { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 4px 2px 5px; border-radius: 4px; border: 1px solid #d4dde1; background: #ffffff; transition: transform 0.12s ease, border-color 0.12s ease, background-color 0.12s ease, box-shadow 0.12s ease; }',
      '.sd3d-crt-die { font-size: 9px; font-weight: 700; line-height: 1; color: #6e7e88; margin-bottom: 3px; font-variant-numeric: tabular-nums; }',
      '.sd3d-crt-val { font-size: 11px; font-weight: 800; line-height: 1.1; letter-spacing: 0.02em; }',
      '.sd3d-crt-cell[data-tone="win"] .sd3d-crt-val { color: #2f6b3e; }',
      '.sd3d-crt-cell[data-tone="adv"] .sd3d-crt-val { color: #275878; }',
      '.sd3d-crt-cell[data-tone="exchange"] .sd3d-crt-val { color: #9a5d17; }',
      '.sd3d-crt-cell[data-tone="backfire"] .sd3d-crt-val { color: #a33238; }',
      '.sd3d-crt-cell[data-tone="neutral"] .sd3d-crt-val { color: #87949b; font-weight: 600; }',
      '.sd3d-crt-cell.is-scan { border-color: #d4a644; background: #fff9e6; transform: translateY(-1px); box-shadow: 0 2px 6px rgba(176, 132, 34, 0.22); }',
      '.sd3d-crt-cell.is-scan .sd3d-crt-die { color: #8c6313; }',
      '.sd3d-crt-cell.is-hit { transform: translateY(-1px) scale(1.04); z-index: 1; animation: sd3dCrtPulse 0.72s ease-out 2; }',
      '.sd3d-crt-cell.is-hit .sd3d-crt-die { color: inherit; opacity: 0.9; }',
      '.sd3d-crt-cell.is-hit[data-tone="win"] { border-color: #2f7d44; background: #e3f5e8; color: #1d572c; box-shadow: 0 0 0 2px rgba(47, 125, 68, 0.28); }',
      '.sd3d-crt-cell.is-hit[data-tone="adv"] { border-color: #2d6c96; background: #e3f1fa; color: #1d4e70; box-shadow: 0 0 0 2px rgba(45, 108, 150, 0.28); }',
      '.sd3d-crt-cell.is-hit[data-tone="exchange"] { border-color: #c27c1d; background: #fdf0d8; color: #7e4b0c; box-shadow: 0 0 0 2px rgba(194, 124, 29, 0.30); }',
      '.sd3d-crt-cell.is-hit[data-tone="backfire"] { border-color: #b5343c; background: #fde6e8; color: #8b2027; box-shadow: 0 0 0 2px rgba(181, 52, 60, 0.30); }',
      '.sd3d-crt-cell.is-hit[data-tone="neutral"] { border-color: #6b7d87; background: #e8eef1; color: #3c4f5a; box-shadow: 0 0 0 2px rgba(107, 125, 135, 0.24); }',
      '@keyframes sd3dCrtPulse { 0% { box-shadow: 0 0 0 0 rgba(212, 166, 68, 0.58); } 70% { box-shadow: 0 0 0 6px rgba(212, 166, 68, 0); } 100% { box-shadow: 0 0 0 2px rgba(212, 166, 68, 0.25); } }',
      '@media (prefers-reduced-motion: reduce) { .sd3d-stage.is-idle .sd3d-pivot, .sd3d-stage.is-charging .sd3d-pivot, .sd3d-stage.is-landed .sd3d-pivot, .sd3d-crt-cell.is-hit { animation: none !important; } .sd3d-shadow, .sd3d-crt-cell, .sd3d-charge-fill { transition: none !important; } }',
    ].join('\n');
    document.head.appendChild(style);
  }

  function buildFaceSvg(face) {
    const pips = PIPS[face] || PIPS[6];
    let svg = '<svg viewBox="0 0 60 60" aria-hidden="true">';
    svg += '<rect x="2.5" y="2.5" width="55" height="55" rx="9" fill="none" stroke="rgba(255,255,255,0.72)" stroke-width="1.3"/>';
    for (let i = 0; i < pips.length; i++) {
      const p = pips[i];
      const cx = p[0], cy = p[1], r = p[2], isRed = p[3];
      const fill = isRed ? '#b13135' : '#203445';
      const rim = isRed ? '#7c1d20' : '#101d28';
      // 柔和雕刻凹槽外圈 + 主凹点 + 底部微反光
      svg += '<circle cx="' + cx + '" cy="' + (cy + 0.7) + '" r="' + (r + 0.55) + '" fill="rgba(255,255,255,0.68)"/>';
      svg += '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="' + fill + '" stroke="' + rim + '" stroke-width="0.65"/>';
      svg += '<circle cx="' + (cx - r * 0.22) + '" cy="' + (cy - r * 0.24) + '" r="' + (r * 0.28) + '" fill="rgba(255,255,255,0.22)"/>';
    }
    return svg + '</svg>';
  }

  function nextAngleForward(cur, targetMod, minSpins) {
    // 计算大于等于 cur + minSpins*360 且与 targetMod 同余的平滑目标角度
    const base = cur + minSpins * 360;
    const modTarget = ((targetMod % 360) + 360) % 360;
    const modBase = ((base % 360) + 360) % 360;
    let delta = modTarget - modBase;
    if (delta < 0) delta += 360;
    return base + delta;
  }

  function easeOutQuart(t) {
    const inv = 1 - t;
    return 1 - inv * inv * inv * inv;
  }

  /**
   * 挂载 3D 骰子控制器到指定容器
   * @param {HTMLElement} containerEl
   * @param {Object} [opts]
   */
  function mount(containerEl, opts) {
    if (!containerEl) throw new Error('SeoulDice3D.mount requires a containerEl');
    ensureStyles();

    // 重复挂载同一容器时先彻底销毁旧实例，避免定时器与监听泄漏
    if (containerEl._seoulDice3D && typeof containerEl._seoulDice3D.destroy === 'function') {
      containerEl._seoulDice3D.destroy();
    }

    const cfg = Object.assign({
      initialFace: 6,
      size: null,
      interactive: true,
      triggerEl: null,
      chargeMaxMs: 950,
      chargeDelayMs: 140,
      showChargeBar: true,
      onChargeStart: null,
      onChargeChange: null,
      onThrow: null,
      onLanded: null,
    }, opts || {});

    const wrap = document.createElement('div');
    wrap.className = 'sd3d-wrap';
    if (cfg.size && Number(cfg.size) > 0) {
      wrap.style.setProperty('--sd3d-size', Number(cfg.size) + 'px');
    }

    const stage = document.createElement('div');
    stage.className = 'sd3d-stage is-idle';
    stage.setAttribute('data-state', 'idle');
    stage.setAttribute('data-face', String(clampFace(cfg.initialFace)));

    const shadow = document.createElement('div');
    shadow.className = 'sd3d-shadow';
    shadow.setAttribute('aria-hidden', 'true');

    const pivot = document.createElement('div');
    pivot.className = 'sd3d-pivot';

    const cube = document.createElement('div');
    cube.className = 'sd3d-cube';
    cube.innerHTML =
      '<div class="sd3d-core"></div>'
      + '<div class="sd3d-core sd3d-core-x"></div>'
      + '<div class="sd3d-core sd3d-core-y"></div>'
      + [1, 2, 3, 4, 5, 6].map(function (f) {
          return '<div class="sd3d-face sd3d-face-' + f + '" data-face="' + f + '">' + buildFaceSvg(f) + '</div>';
        }).join('');

    pivot.appendChild(cube);
    stage.appendChild(shadow);
    stage.appendChild(pivot);
    wrap.appendChild(stage);

    const chargeBar = document.createElement('div');
    chargeBar.className = 'sd3d-charge-bar' + (cfg.showChargeBar ? '' : ' is-hidden');
    chargeBar.setAttribute('aria-hidden', 'true');
    const chargeFill = document.createElement('div');
    chargeFill.className = 'sd3d-charge-fill';
    chargeBar.appendChild(chargeFill);
    wrap.appendChild(chargeBar);

    containerEl.innerHTML = '';
    containerEl.appendChild(wrap);

    // 内部状态
    let destroyed = false;
    let state = 'idle'; // idle | charging | throwing | landing | landed
    let currentFace = clampFace(cfg.initialFace);
    let interactive = !!cfg.interactive;
    let rotX = FACE_ROT[currentFace].x;
    let rotY = FACE_ROT[currentFace].y;
    let lastPower = 0.35;

    // 定时器/动画句柄管理（统一取消，杜绝泄漏）
    let spinRaf = 0;
    let landRaf = 0;
    let landFallbackTimer = 0;
    let landResolve = null;
    let chargeDelayTimer = 0;
    let chargeRaf = 0;
    let chargeStartAt = 0;
    let chargingActive = false;
    let chargePower = 0;
    let suppressClickUntil = 0;
    let activeKeyCharge = false;
    let globalUpBound = false;

    const boundTriggers = new Map();

    function applyCubeTransform(x, y, liftY) {
      rotX = x;
      rotY = y;
      const ly = liftY || 0;
      cube.style.transform = (ly ? 'translateY(' + ly.toFixed(2) + 'px) ' : '')
        + 'rotateX(' + x.toFixed(2) + 'deg) rotateY(' + y.toFixed(2) + 'deg)';
    }

    function setStageState(nextState, faceOpt) {
      state = nextState;
      if (faceOpt != null) currentFace = clampFace(faceOpt);
      stage.classList.remove('is-idle', 'is-charging', 'is-throwing', 'is-landing', 'is-landed');
      stage.classList.add('is-' + nextState);
      stage.setAttribute('data-state', nextState);
      stage.setAttribute('data-face', String(currentFace));
      updateChargeBarVisibility();
    }

    function updateChargeBarVisibility() {
      const shouldShow = cfg.showChargeBar && (interactive || state === 'charging');
      chargeBar.classList.toggle('is-hidden', !shouldShow);
      chargeBar.classList.toggle('is-active', state === 'charging');
      if (state !== 'charging') {
        chargeFill.style.width = '0%';
        stage.style.removeProperty('--sd3d-amp');
      }
    }

    function updateInteractiveAttrs() {
      stage.classList.toggle('is-interactive', interactive);
      if (interactive) {
        stage.setAttribute('role', 'button');
        stage.setAttribute('tabindex', '0');
        stage.setAttribute('aria-label', '点击或按住蓄力投掷骰子');
      } else {
        stage.removeAttribute('role');
        stage.removeAttribute('tabindex');
        stage.removeAttribute('aria-label');
      }
      updateChargeBarVisibility();
    }

    function cancelSpin() {
      if (spinRaf) { cancelAnimationFrame(spinRaf); spinRaf = 0; }
    }

    function cancelLand(resolveValue) {
      if (landRaf) { cancelAnimationFrame(landRaf); landRaf = 0; }
      if (landFallbackTimer) { clearTimeout(landFallbackTimer); landFallbackTimer = 0; }
      if (landResolve) {
        const fn = landResolve;
        landResolve = null;
        fn(resolveValue != null ? resolveValue : currentFace);
      }
    }

    function unbindGlobalPointerUp() {
      if (!globalUpBound || typeof window === 'undefined') return;
      globalUpBound = false;
      window.removeEventListener('pointerup', onGlobalPointerUp, true);
      window.removeEventListener('pointercancel', onGlobalPointerCancel, true);
    }

    function cancelCharge(restoreIdle) {
      if (chargeDelayTimer) { clearTimeout(chargeDelayTimer); chargeDelayTimer = 0; }
      if (chargeRaf) { cancelAnimationFrame(chargeRaf); chargeRaf = 0; }
      unbindGlobalPointerUp();
      const wasCharging = chargingActive;
      chargingActive = false;
      activeKeyCharge = false;
      chargePower = 0;
      chargeFill.style.width = '0%';
      stage.style.removeProperty('--sd3d-amp');
      if (restoreIdle && wasCharging && state === 'charging') {
        setStageState('idle', currentFace);
      }
    }

    function cancelAllTimers() {
      cancelSpin();
      cancelLand(currentFace);
      cancelCharge(false);
    }

    function canTriggerThrow() {
      return !destroyed && interactive && (state === 'idle' || state === 'charging' || state === 'landed');
    }

    function emitThrow(power, source) {
      if (!canTriggerThrow()) return;
      const p = clamp01(typeof power === 'number' ? power : 0.35);
      lastPower = p;
      cancelCharge(false);
      if (typeof cfg.onThrow === 'function') {
        cfg.onThrow({ power: p, source: source || 'click' });
      }
    }

    function beginCharging() {
      if (!canTriggerThrow()) return;
      chargingActive = true;
      chargeStartAt = performance.now();
      chargePower = 0.08;
      setStageState('charging', currentFace);
      if (typeof cfg.onChargeStart === 'function') {
        try { cfg.onChargeStart(); } catch (_) {}
      }
      const sfx = getSfx();
      if (sfx && typeof sfx.diceCharge === 'function') sfx.diceCharge(0.15);

      const step = function (now) {
        if (destroyed || !chargingActive) return;
        const elapsed = Math.max(0, now - chargeStartAt);
        const ratio = clamp01(elapsed / Math.max(200, cfg.chargeMaxMs));
        // 缓升并在满格轻微脉动
        chargePower = ratio;
        chargeFill.style.width = Math.round(ratio * 100) + '%';
        const amp = (1.1 + ratio * 2.4).toFixed(2) + 'px';
        stage.style.setProperty('--sd3d-amp', amp);
        if (typeof cfg.onChargeChange === 'function') {
          try { cfg.onChargeChange(ratio); } catch (_) {}
        }
        const audio = getSfx();
        if (audio && typeof audio.diceCharge === 'function') {
          audio.diceCharge(ratio);
        }
        chargeRaf = requestAnimationFrame(step);
      };
      chargeRaf = requestAnimationFrame(step);
    }

    function onGlobalPointerUp() {
      unbindGlobalPointerUp();
      if (chargeDelayTimer) {
        clearTimeout(chargeDelayTimer);
        chargeDelayTimer = 0;
      }
      if (chargingActive) {
        const finalPower = Math.max(0.28, chargePower);
        suppressClickUntil = Date.now() + 360;
        emitThrow(finalPower, 'charge');
      }
    }

    function onGlobalPointerCancel() {
      cancelCharge(true);
    }

    function attachTriggerEvents(el, isNativeButton) {
      if (!el || boundTriggers.has(el)) return;

      const onPointerDown = function (e) {
        if (destroyed || !canTriggerThrow()) return;
        if (e.button != null && e.button !== 0) return;
        if (el.disabled) return;
        cancelCharge(false);
        if (typeof window !== 'undefined' && !globalUpBound) {
          globalUpBound = true;
          window.addEventListener('pointerup', onGlobalPointerUp, true);
          window.addEventListener('pointercancel', onGlobalPointerCancel, true);
        }
        chargeDelayTimer = setTimeout(function () {
          chargeDelayTimer = 0;
          beginCharging();
        }, Math.max(60, cfg.chargeDelayMs));
      };

      const onClick = function (e) {
        if (destroyed) return;
        if (el.disabled) return;
        // 若刚通过长按蓄力松手触发过，跳过随后紧跟的原生 click 避免双触发
        if (Date.now() < suppressClickUntil) {
          suppressClickUntil = 0;
          if (e && typeof e.preventDefault === 'function') e.preventDefault();
          return;
        }
        if (!canTriggerThrow()) return;
        cancelCharge(false);
        emitThrow(0.35, 'click');
      };

      const onKeyDown = function (e) {
        if (destroyed || !canTriggerThrow() || el.disabled) return;
        if (e.key === 'Enter') {
          if (!isNativeButton) {
            e.preventDefault();
            suppressClickUntil = Date.now() + 260;
            emitThrow(0.4, 'keyboard');
          }
          return;
        }
        if (e.key === ' ' || e.code === 'Space') {
          if (e.repeat) {
            e.preventDefault();
            return;
          }
          e.preventDefault();
          activeKeyCharge = true;
          cancelCharge(false);
          activeKeyCharge = true;
          chargeDelayTimer = setTimeout(function () {
            chargeDelayTimer = 0;
            if (activeKeyCharge) beginCharging();
          }, Math.max(80, cfg.chargeDelayMs));
        }
      };

      const onKeyUp = function (e) {
        if (destroyed) return;
        if (e.key === ' ' || e.code === 'Space') {
          if (!activeKeyCharge) return;
          e.preventDefault();
          activeKeyCharge = false;
          if (chargeDelayTimer) {
            clearTimeout(chargeDelayTimer);
            chargeDelayTimer = 0;
          }
          const power = chargingActive ? Math.max(0.28, chargePower) : 0.4;
          suppressClickUntil = Date.now() + 360;
          emitThrow(power, 'keyboard');
        }
      };

      const onBlur = function () {
        if (activeKeyCharge || chargingActive || chargeDelayTimer) {
          cancelCharge(true);
        }
      };

      el.addEventListener('pointerdown', onPointerDown);
      el.addEventListener('click', onClick);
      el.addEventListener('keydown', onKeyDown);
      el.addEventListener('keyup', onKeyUp);
      el.addEventListener('blur', onBlur);

      boundTriggers.set(el, function cleanup() {
        el.removeEventListener('pointerdown', onPointerDown);
        el.removeEventListener('click', onClick);
        el.removeEventListener('keydown', onKeyDown);
        el.removeEventListener('keyup', onKeyUp);
        el.removeEventListener('blur', onBlur);
      });
    }

    function detachTrigger(el) {
      const fn = boundTriggers.get(el);
      if (fn) {
        fn();
        boundTriggers.delete(el);
      }
    }

    function detachExternalTriggers() {
      boundTriggers.forEach(function (cleanup, el) {
        if (el !== stage) {
          cleanup();
          boundTriggers.delete(el);
        }
      });
    }

    // ---- 公开控制方法 ----

    function setIdle(face) {
      if (destroyed) return;
      cancelAllTimers();
      const target = face != null ? clampFace(face) : currentFace;
      const rot = FACE_ROT[target];
      applyCubeTransform(rot.x, rot.y, 0);
      setStageState('idle', target);
    }

    function setInteractive(flag) {
      if (destroyed) return;
      interactive = !!flag;
      if (!interactive && state === 'charging') {
        cancelCharge(true);
      }
      updateInteractiveAttrs();
    }

    function bindTrigger(el) {
      if (destroyed) return;
      detachExternalTriggers();
      if (el && el !== stage) {
        const tag = el.tagName ? el.tagName.toUpperCase() : '';
        attachTriggerEvents(el, tag === 'BUTTON');
      }
    }

    function startThrow(throwOpts) {
      if (destroyed) return;
      cancelAllTimers();
      const p = clamp01(throwOpts && typeof throwOpts.power === 'number' ? throwOpts.power : lastPower);
      lastPower = p;
      setStageState('throwing', currentFace);

      if (!throwOpts || !throwOpts.silent) {
        const sfx = getSfx();
        if (sfx && typeof sfx.diceRoll === 'function') sfx.diceRoll();
      }

      if (prefersReducedMotion()) {
        // 减弱动画模式：仅轻微倾斜等待落定
        applyCubeTransform(rotX + 35, rotY + 45, -3);
        return;
      }

      const speedX = 560 + p * 420; // deg/s
      const speedY = 720 + p * 480; // deg/s
      let lastTs = performance.now();

      const tick = function (now) {
        if (destroyed || state !== 'throwing') return;
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
        lastTs = now;
        const nextX = rotX + speedX * dt;
        const nextY = rotY + speedY * dt;
        const bob = -7 + Math.sin(now * 0.018) * 3.5;
        applyCubeTransform(nextX, nextY, bob);
        spinRaf = requestAnimationFrame(tick);
      };
      spinRaf = requestAnimationFrame(tick);
    }

    function landOn(value, landOpts) {
      const lOpts = landOpts || {};
      const faceSrc = (lOpts.meta && lOpts.meta.inspired && lOpts.meta.rawV != null) ? lOpts.meta.rawV : value;
      const targetFace = clampFace(faceSrc);
      if (destroyed) return Promise.resolve(targetFace);

      cancelSpin();
      cancelCharge(false);
      cancelLand(targetFace);

      const reduced = prefersReducedMotion();
      const duration = reduced
        ? Math.min(110, lOpts.duration != null ? Number(lOpts.duration) : 90)
        : Math.max(120, lOpts.duration != null ? Number(lOpts.duration) : Math.round(520 + lastPower * 220));

      const targetRot = FACE_ROT[targetFace];
      const startX = rotX;
      const startY = rotY;
      const extraSpinsX = reduced ? 0 : (1 + Math.round(lastPower));
      const extraSpinsY = reduced ? 0 : (2 + Math.round(lastPower));
      const endX = reduced ? targetRot.x : nextAngleForward(startX, targetRot.x, extraSpinsX);
      const endY = reduced ? targetRot.y : nextAngleForward(startY, targetRot.y, extraSpinsY);

      setStageState('landing', targetFace);

      return new Promise(function (resolve) {
        landResolve = resolve;
        const startTime = performance.now();
        let finished = false;

        const finish = function () {
          if (finished || destroyed) return;
          finished = true;
          if (landRaf) { cancelAnimationFrame(landRaf); landRaf = 0; }
          if (landFallbackTimer) { clearTimeout(landFallbackTimer); landFallbackTimer = 0; }

          // 归一化角度，避免多次投掷后累计超大角度
          applyCubeTransform(targetRot.x, targetRot.y, 0);
          setStageState('landed', targetFace);

          if (!lOpts.silent) {
            const sfx = getSfx();
            if (sfx && typeof sfx.diceLand === 'function') sfx.diceLand();
          }

          if (typeof lOpts.onLanded === 'function') {
            try { lOpts.onLanded(targetFace, lOpts.meta); } catch (_) {}
          }
          if (typeof cfg.onLanded === 'function') {
            try { cfg.onLanded(targetFace, lOpts.meta); } catch (_) {}
          }

          const res = landResolve;
          landResolve = null;
          if (res) res(targetFace);
        };

        // 兜底定时器：确保后台标签页或未调度 rAF 时依然准时落定，永不卡死
        landFallbackTimer = setTimeout(finish, duration + 60);

        if (reduced) {
          applyCubeTransform(targetRot.x, targetRot.y, 0);
          return;
        }

        const tick = function (now) {
          if (finished || destroyed) return;
          const t = clamp01((now - startTime) / duration);
          const eased = easeOutQuart(t);
          const curX = startX + (endX - startX) * eased;
          const curY = startY + (endY - startY) * eased;
          // 抛物线坠落曲线：前段微腾空，后段干脆落桌
          const lift = t < 0.85 ? -Math.sin((t / 0.85) * Math.PI) * (9 + lastPower * 6) : 0;
          applyCubeTransform(curX, curY, lift);
          if (t >= 1) {
            finish();
          } else {
            landRaf = requestAnimationFrame(tick);
          }
        };
        landRaf = requestAnimationFrame(tick);
      });
    }

    function getState() {
      return {
        state: state,
        face: currentFace,
        power: state === 'charging' ? chargePower : lastPower,
        interactive: interactive,
      };
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAllTimers();
      boundTriggers.forEach(function (cleanup) { cleanup(); });
      boundTriggers.clear();
      if (containerEl._seoulDice3D === api) {
        delete containerEl._seoulDice3D;
      }
    }

    // 初始化面朝向与交互监听
    applyCubeTransform(rotX, rotY, 0);
    updateInteractiveAttrs();
    attachTriggerEvents(stage, false);
    if (cfg.triggerEl && cfg.triggerEl !== stage) {
      bindTrigger(cfg.triggerEl);
    }

    const api = {
      setIdle: setIdle,
      setInteractive: setInteractive,
      bindTrigger: bindTrigger,
      startThrow: startThrow,
      landOn: landOn,
      getState: getState,
      destroy: destroy,
    };

    containerEl._seoulDice3D = api;
    return api;
  }

  // ================= 迷你战斗结果表（CRT）联动渲染器 =================

  function stopMiniCRT(containerEl) {
    if (!containerEl || !crtTimers) return;
    const rec = crtTimers.get(containerEl);
    if (rec && rec.timer) {
      clearInterval(rec.timer);
      rec.timer = 0;
    }
    crtTimers.delete(containerEl);
  }

  /**
   * 渲染并联动迷你 CRT 条
   * @param {HTMLElement} containerEl
   * @param {Object} opts { col, highlightDie, rolling, atk, def }
   */
  function renderMiniCRT(containerEl, opts) {
    if (!containerEl) return null;
    ensureStyles();

    const o = opts || {};
    const found = getCrtRow(o.col);
    if (!found) {
      stopMiniCRT(containerEl);
      containerEl.innerHTML = '';
      return null;
    }

    const col = found.col;
    const row = found.row;
    const isRolling = !!o.rolling;
    const dieNum = (o.highlightDie >= 1 && o.highlightDie <= 6) ? Math.round(Number(o.highlightDie)) : null;

    // 构建或复用 DOM 结构（同列增量更新，零闪烁）
    let rootEl = containerEl.querySelector('.sd3d-crt');
    if (!rootEl || rootEl.getAttribute('data-col') !== col) {
      const colLabel = col === 'barrage'
        ? '金浦野炮表'
        : ('战斗表 · ' + col + (o.atk != null && o.def != null ? ' (' + o.atk + ':' + o.def + ')' : ''));

      let html = '<div class="sd3d-crt" data-col="' + escHtml(col) + '" data-state="idle">';
      html += '<div class="sd3d-crt-head">';
      html += '<span class="sd3d-crt-col">' + escHtml(colLabel) + '</span>';
      html += '<span class="sd3d-crt-status"></span>';
      html += '</div>';
      html += '<div class="sd3d-crt-grid" role="list" aria-label="战斗结果表">';
      for (let i = 0; i < 6; i++) {
        const die = i + 1;
        const code = normalizeResultCode(row[i]);
        const meta = CRT_META[code] || CRT_META['-'];
        html += '<div class="sd3d-crt-cell" role="listitem" data-die="' + die + '" data-result="' + escHtml(meta.label) + '" data-tone="' + meta.tone + '" title="' + die + '点：' + escHtml(meta.label + ' ' + meta.desc) + '">';
        html += '<span class="sd3d-crt-die">' + die + '</span>';
        html += '<span class="sd3d-crt-val">' + escHtml(meta.label) + '</span>';
        html += '</div>';
      }
      html += '</div></div>';
      containerEl.innerHTML = html;
      rootEl = containerEl.querySelector('.sd3d-crt');
    } else if (col !== 'barrage') {
      const colSpan = rootEl.querySelector('.sd3d-crt-col');
      if (colSpan) colSpan.textContent = '战斗表 · ' + col + (o.atk != null && o.def != null ? ' (' + o.atk + ':' + o.def + ')' : '');
    }

    const cells = rootEl.querySelectorAll('.sd3d-crt-cell');
    const statusEl = rootEl.querySelector('.sd3d-crt-status');

    function applyHighlight(mode, activeDie) {
      for (let i = 0; i < cells.length; i++) {
        const c = cells[i];
        const d = Number(c.getAttribute('data-die'));
        c.classList.toggle('is-scan', mode === 'rolling' && d === activeDie);
        c.classList.toggle('is-hit', mode === 'hit' && d === activeDie);
      }
      rootEl.setAttribute('data-state', mode);
      if (mode === 'hit' && activeDie >= 1 && activeDie <= 6) {
        const code = normalizeResultCode(row[activeDie - 1]);
        const meta = CRT_META[code] || CRT_META['-'];
        rootEl.setAttribute('data-hit-die', String(activeDie));
        rootEl.setAttribute('data-hit-result', meta.label);
        if (o.inspired && o.rawDie != null) {
          rootEl.setAttribute('data-inspired', '1');
          rootEl.setAttribute('data-raw-die', String(o.rawDie));
          if (statusEl) {
            statusEl.textContent = '原骰 ' + o.rawDie + ' -1 → ' + activeDie + ' 点 · ' + meta.label + '（' + meta.desc + '）';
            statusEl.title = statusEl.textContent;
          }
        } else {
          rootEl.removeAttribute('data-inspired');
          rootEl.removeAttribute('data-raw-die');
          if (statusEl) {
            statusEl.textContent = '命中 ' + activeDie + ' 点 · ' + meta.label + '（' + meta.desc + '）';
            statusEl.title = statusEl.textContent;
          }
        }
      } else {
        rootEl.removeAttribute('data-hit-die');
        rootEl.removeAttribute('data-hit-result');
        rootEl.removeAttribute('data-inspired');
        rootEl.removeAttribute('data-raw-die');
        if (statusEl) {
          statusEl.textContent = mode === 'rolling' ? '骰子翻滚判定中…' : '1–6 点对应战果';
          statusEl.title = statusEl.textContent;
        }
      }
    }

    stopMiniCRT(containerEl);

    if (isRolling) {
      let cursor = dieNum || 1;
      applyHighlight('rolling', cursor);
      if (dieNum == null && crtTimers) {
        const intervalMs = prefersReducedMotion() ? 180 : 85;
        const timer = setInterval(function () {
          if (!containerEl.isConnected) {
            stopMiniCRT(containerEl);
            return;
          }
          cursor = (cursor % 6) + 1;
          applyHighlight('rolling', cursor);
        }, intervalMs);
        crtTimers.set(containerEl, { timer: timer });
      }
    } else if (dieNum != null) {
      applyHighlight('hit', dieNum);
    } else {
      applyHighlight('idle', null);
    }

    return rootEl;
  }

  return {
    CRT_META: CRT_META,
    FACE_ROT: FACE_ROT,
    mount: mount,
    renderMiniCRT: renderMiniCRT,
    stopMiniCRT: stopMiniCRT,
    ensureStyles: ensureStyles,
  };
});
