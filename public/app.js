/* 首尔之夜 1979 · 网页版 —— 前端交互（零遮挡右侧停靠台 / 自由行动阶段 / 自动合攻 / 3D投骰+CRT / 拖拽动效） */
(function () {
  'use strict';
  const D = SeoulData, EN = SeoulEngine;
  const $ = id => document.getElementById(id);

  const S = {
    room: null, token: null, side: null, name: '',
    isSpectator: false,
    state: null, conn: false,
    selUnit: null, legal: {}, selAttackTargets: [], selBombardTargets: [],
    activateSel: new Set(),
    mode: null,               // null | 'bombard'
    logCount: 0, logHeadSig: '', pollV: null,
    inspectHex: null, phaseKey: null,
    auxTab: 'obj',
    toastTimer: null,
    lastPendingId: null,
    seatLocked: { gov: false, reb: false },
    actionLock: false,
    inflightCount: 0,
    switchingSide: false,
    suppressClickUntil: 0,
    // 近期事件流 & 对手轨迹
    seenEventId: null,
    lastEnemyHex: null,
    telegraphTimer: null,
    telegraphLeaveTimer: null,
    bidRevealTimer: null,
    fxTimers: new Set(),
    // 交互式 3D 投骰状态
    seenRollId: null,
    diceCtrl: null,
    diceFallbackBound: false,
    dice: {
      rolling: false,
      localPendingId: null,
      rollStartAt: 0,
      activeResult: null,
      lastSummary: null,
      landedPendingId: null,
      hideTimer: null,
      lastCrtKey: '',
      inspirePendingId: null,
      inspireChecked: false,
    },
  };
  const LS_KEY = 'seoul-night-1979-identity';
  const HOME_PORT_KEY = 'seoul-night-1979-home-port';
  const REDUCE_MOTION = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  (function captureHomePort() {
    try {
      const hp = new URLSearchParams(location.search).get('homePort');
      if (hp && /^\d{1,5}$/.test(hp) && Number(hp) >= 1 && Number(hp) <= 65535) {
        sessionStorage.setItem(HOME_PORT_KEY, hp);
      }
    } catch (_) { }
  })();
  function getHomePort() {
    try {
      const hp = sessionStorage.getItem(HOME_PORT_KEY);
      if (hp && /^\d{1,5}$/.test(hp)) return Number(hp);
    } catch (_) { }
    return 7788;
  }

  // ================= 音效封装 =================
  function sfx(name, arg) {
    const mod = window.SeoulSfx;
    if (!mod) return;
    try {
      if (typeof mod[name] === 'function') mod[name](arg);
      else if (typeof mod.play === 'function') mod.play(name, arg);
    } catch (_) { }
  }
  function wireMute() {
    const btn = $('btnMute');
    if (!btn) return;
    const sync = muted => {
      btn.setAttribute('aria-pressed', String(!!muted));
      btn.textContent = muted ? '🔇 静音' : '🔊 音效';
      btn.title = muted ? '已静音，点击开启音效' : '音效已开启，点击静音';
    };
    const mod = window.SeoulSfx;
    sync(mod && typeof mod.isMuted === 'function' ? mod.isMuted() : false);
    if (mod && typeof mod.onMuteChange === 'function') mod.onMuteChange(sync);
    btn.onclick = () => {
      if (!window.SeoulSfx) return;
      sync(window.SeoulSfx.toggleMute());
    };
  }

  // ================= 工具 =================
  function sideName(s) { return s === 'gov' ? '政府军' : s === 'reb' ? '反叛军' : '观战'; }
  function unitsAtS(hex, side) { return S.state ? S.state.units.filter(u => u.loc === hex && (!side || u.side === side)) : []; }
  function unitById(id) { return S.state ? S.state.units.find(u => u.id === id) : null; }
  function enemyOf(s) { return s === 'gov' ? 'reb' : 'gov'; }
  function isFixed(u) { return !!(u && (u.generals || []).some(x => x.fixed)); }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
  function findUnitEl(unitId) {
    if (!unitId) return null;
    const dyn = $('layerDyn');
    if (!dyn) return null;
    const safe = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
      ? CSS.escape(String(unitId))
      : String(unitId).replace(/["\\]/g, '\\$&');
    return dyn.querySelector('[data-unit="' + safe + '"]');
  }
  function clearTransientSelections() {
    S.selUnit = null;
    S.legal = {};
    S.selAttackTargets = [];
    S.selBombardTargets = [];
    S.activateSel.clear();
    S.mode = null;
  }
  function linkifyHexes(escapedText) {
    return escapedText.replace(/\b([A-I][1-7])\b/g, (m, code) =>
      D.HEXES[code] ? '<button type="button" class="log-hex" data-jump-hex="' + code + '" title="点击定位到 ' + code + '">' + code + '</button>' : m
    );
  }
  function shadow() {
    if (!S.state) return null;
    if (EN.Game && typeof EN.Game.restore === 'function') return EN.Game.restore(S.state);
    return Object.assign(Object.create(EN.Game.prototype), S.state);
  }
  function toast(msg, bad) {
    const t = $('diceToast');
    if (!t) return;
    t.innerHTML = '<div class="dt"' + (bad ? ' style="color:#ffd0c7"' : '') + '>' + esc(msg) + '</div>';
    t.classList.remove('hidden');
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
  }
  function copyText(text, label) {
    if (!text) return;
    const done = () => { sfx('click'); toast(label + '已复制：' + text); };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done, () => toast(text));
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;pointer-events:none';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (_) { toast(text); }
    ta.remove();
  }

  /** 新投骰/待定决策/竞价亮牌出现时，确保一体化指挥与骰盘位于侧栏可视顶部 */
  function syncRightDock(scrollToTop) {
    if (!scrollToTop) return;
    const sb = $('sidebar');
    if (sb && sb.scrollTop > 0) sb.scrollTop = 0;
  }
  function scrollLogToBottom() {
    const el = $('log');
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        el.scrollTop = el.scrollHeight;
        requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
      });
    }
  }
  function setAuxTab(tab) {
    S.auxTab = tab;
    document.querySelectorAll('.aux-tab[data-tab]').forEach(btn => {
      btn.setAttribute('aria-selected', String(btn.dataset.tab === tab));
    });
    document.querySelectorAll('.aux-pane[data-pane]').forEach(pane => {
      pane.classList.toggle('hidden', pane.dataset.pane !== tab);
    });
    if (tab === 'log') scrollLogToBottom();
  }
  function wireAuxTabs() {
    document.querySelectorAll('.aux-tab[data-tab]').forEach(btn => {
      btn.onclick = () => { sfx('click'); setAuxTab(btn.dataset.tab); };
    });
    const logEl = $('log');
    if (logEl && typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => {
        if (S.auxTab === 'log' && S.logCount > 0) scrollLogToBottom();
      });
      ro.observe(logEl);
    }
  }

  // ================= 网络与轮询（防竞态） =================
  const API_BASE = (location.pathname.match(/^\/x\/\d{6}\//) || [''])[0];
  async function api(op, body) {
    const res = await fetch(API_BASE + 'api/' + op, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '请求失败');
    return data;
  }
  const NO_DUP_ACTIONS = new Set(['roll', 'ready', 'commitAttacks', 'endAction', 'activate', 'resolve', 'resign', 'bombard', 'bid', 'rebindGeneral', 'setOptions']);
  let actionQueue = Promise.resolve();
  const inflightNoDup = new Set();
  function send(action, opts) {
    if (!S.token || !S.side) return Promise.resolve(false);
    const reqToken = S.token;
    const type = action && action.type;
    const isNoDup = !(opts && opts.noLock) && NO_DUP_ACTIONS.has(type);
    if (isNoDup && inflightNoDup.has(type)) return Promise.resolve(false);
    if (isNoDup) inflightNoDup.add(type);
    const run = () => {
      if (!S.token || S.token !== reqToken) {
        if (isNoDup) inflightNoDup.delete(type);
        return Promise.resolve(false);
      }
      S.inflightCount++;
      S.actionLock = S.inflightCount > 0;
      return api('action', { token: reqToken, action: action })
        .then(() => {
          S.inflightCount = Math.max(0, S.inflightCount - 1);
          S.actionLock = S.inflightCount > 0;
          if (isNoDup) inflightNoDup.delete(type);
          if (S.token === reqToken) pollNow();
          return true;
        })
        .catch(e => {
          S.inflightCount = Math.max(0, S.inflightCount - 1);
          S.actionLock = S.inflightCount > 0;
          if (isNoDup) inflightNoDup.delete(type);
          if (S.token === reqToken) { sfx('cancel'); toast(e.message, true); pollNow(); }
          return false;
        });
    };
    if (opts && opts.noLock) return run();
    const p = actionQueue.then(run, run);
    actionQueue = p.then(() => {}, () => {});
    return p;
  }

  const POLL_MS = 1500;
  let pollTimer = null, pollSeq = 0, pollAbort = null;
  function stopPoll() {
    clearTimeout(pollTimer); pollTimer = null;
    pollSeq++;
    if (pollAbort) { try { pollAbort.abort(); } catch (_) { } pollAbort = null; }
  }
  function pollNow() {
    if (!S.token) return;
    stopPoll();
    poll(pollSeq);
  }
  async function poll(seq) {
    if (seq !== pollSeq || !S.token) return;
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    pollAbort = ctl;
    try {
      const r = await fetch(
        API_BASE + 'api/state?token=' + encodeURIComponent(S.token) + '&v=' + encodeURIComponent(S.pollV || ''),
        { cache: 'no-store', signal: ctl ? ctl.signal : undefined }
      );
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      if (seq !== pollSeq) return;
      if (d && d.exists === false) {
        const wasPlayer = S.side === 'gov' || S.side === 'reb';
        clearIdentity();
        showLobby(wasPlayer ? '你的座位已在另一台设备上被接管，或对局已被清空，请重新选择阵营' : '身份已失效，请重新选择阵营或观战');
        return;
      }
      if (!d || typeof d !== 'object') throw new Error('无效状态响应');
      S.conn = true;
      if (!d.unchanged && d.state) { S.pollV = d.version; onState(d.state); }
      else updateConn();
    } catch (e) {
      if (seq !== pollSeq || (e && e.name === 'AbortError')) return;
      S.conn = false; updateConn();
    } finally {
      if (pollAbort === ctl) pollAbort = null;
    }
    if (seq === pollSeq) pollTimer = setTimeout(() => poll(seq), document.hidden ? POLL_MS * 3 : POLL_MS);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.token) pollNow(); });
  window.addEventListener('online', () => { if (S.token) pollNow(); });

  function onState(st) {
    const firstLoad = S.seenRollId === null;
    const prevPhase = S.state ? S.state.phase : null;
    const wasResetToLobby = !!(prevPhase && prevPhase !== 'lobby' && st.phase === 'lobby');
    S.state = st;
    S.side = st.youSide || null;
    S.isSpectator = !S.side;

    if (wasResetToLobby) {
      resetDiceUI();
      clearFxLayer();
      clearTransientSelections();
      S.lastEnemyHex = null;
      S.lastPendingId = null;
      const ob = $('overBox');
      if (ob) delete ob.dataset.done;
    }

    const latestRoll = st.lastRoll || (st.dice && st.dice.length ? st.dice[st.dice.length - 1] : null);
    const latestRollId = latestRoll ? (latestRoll.id != null ? latestRoll.id : st.dice.length) : (st.rollSeq || 0);
    let incomingRoll = null;
    if (firstLoad) {
      S.seenRollId = latestRollId;
    } else if (latestRoll && latestRollId > S.seenRollId) {
      S.seenRollId = latestRollId;
      incomingRoll = latestRoll;
    } else if (latestRollId < S.seenRollId) {
      S.seenRollId = latestRollId;
      resetDiceUI();
    }

    const evSeq = Number(st.eventSeq || 0);
    let newEvents = [];
    if (S.seenEventId === null) {
      S.seenEventId = evSeq;
    } else if (evSeq < S.seenEventId) {
      S.seenEventId = evSeq;
      clearFxLayer();
      S.lastEnemyHex = null;
    } else if (evSeq > S.seenEventId) {
      const list = Array.isArray(st.recentEvents) ? st.recentEvents : [];
      newEvents = list.filter(ev => ev && ev.id > S.seenEventId);
      S.seenEventId = evSeq;
    }

    const enteringRoom = !document.body.classList.contains('in-room');
    document.body.classList.add('in-room');
    $('lobbyOverlay').classList.add('hidden');
    $('btnLobby').classList.remove('hidden');
    $('btnReset').classList.toggle('hidden', !S.side);
    if (enteringRoom) setAuxTab('log');

    render();
    if (incomingRoll) onNewRollResult(incomingRoll);
    if (newEvents.length) consumeEvents(newEvents);
  }

  function connect() {
    stopPoll();
    S.pollV = null;
    poll(pollSeq);
  }
  function saveIdentity() {
    try { localStorage.setItem(LS_KEY, JSON.stringify({ token: S.token, side: S.side || 'spectator', name: S.name })); } catch (_) { }
  }
  function clearIdentity() { try { localStorage.removeItem(LS_KEY); } catch (_) { } }

  let seatTimer = null;
  function applySeatButtons() {
    $('seatGov').disabled = !!S.seatLocked.gov;
    $('seatReb').disabled = !!S.seatLocked.reb;
  }
  function refreshSeats() {
    return fetch(API_BASE + 'api/status', { cache: 'no-store' }).then(r => r.json()).then(d => {
      for (const s of ['gov', 'reb']) {
        const p = d.players && d.players[s], key = s === 'gov' ? 'Gov' : 'Reb';
        S.seatLocked[s] = !!(p && p.online);
        $('seat' + key + 'Info').textContent = (s === 'gov' ? '张泰玩' : '全斗焕') + ' · ' + (!p ? '空位' : p.online ? p.name + ' 在线' : p.name + ' 离线，可接管');
      }
      applySeatButtons();
      const ip = d.primary || (d.addresses || [])[0];
      S.net = { publicIP: d.publicIP || null, lan: ip || null, port: d.port || Number(location.port) || 7788, relay: d.relay || null };
      $('lanHint').textContent = d.phase === 'lobby' ? '' : '当前对局进行到第 ' + d.turn + ' 回合，入座或观战即可继续。';
      renderPair();
    }).catch(() => { });
  }

  // ---------- 联机配对 ----------
  const IS_LOCAL = ['localhost', '127.0.0.1', '::1', '[::1]'].indexOf(location.hostname) >= 0;
  function myCode() {
    const n = S.net || {};
    if (!n.lan) return '';
    return (n.publicIP ? n.publicIP + '-' : '') + n.lan + (n.port && n.port !== 7788 ? ':' + n.port : '');
  }
  function renderPair() {
    $('pairHost').classList.toggle('hidden', !IS_LOCAL);
    $('pairGuest').classList.toggle('hidden', IS_LOCAL);
    $('pairWhere').textContent = IS_LOCAL ? '本机对局' : '同学的对局';
    const n = S.net || {};
    if (IS_LOCAL) {
      $('myCode').textContent = myCode() || '未检测到内网地址';
      $('myIps').textContent = '公网 ' + (n.publicIP || '查询中/失败') + ' · 内网 ' + (n.lan || '—') + ' · 端口 ' + (n.port || 7788);
      const rel = n.relay || {};
      $('relayRow').classList.toggle('hidden', !rel.on);
      $('relayCode').textContent = rel.on ? rel.code : '';
      $('relayNote').textContent = rel.on ? '同学和你连的不是同一个 WiFi 时，让他输入这个 6 位房间码（走公网中转，稍慢但稳）。' : '公网中转未连接，跨网联机暂不可用。';
    } else {
      $('guestInfo').textContent = '你正在连接 ' + location.host + ' 上的对局（对方公网 ' + (n.publicIP || '未知') + '）。';
    }
  }
  function pairMsg(text, cls) { const el = $('pairMsg'); el.textContent = text; el.className = 'hint ' + (cls || ''); }
  function validIPv4(ip) {
    const parts = ip.split('.');
    return parts.length === 4 && parts.every(p => /^\d{1,3}$/.test(p) && Number(p) <= 255);
  }
  function parsePeer(s) {
    const text = String(s || '').trim();
    const ips = (text.match(/\d{1,3}(?:\.\d{1,3}){3}/g) || []).filter(validIPv4);
    if (!ips.length) return null;
    const portMatch = text.match(/:(\d{1,5})(?:\/|\s|$)/);
    let port = portMatch ? Number(portMatch[1]) : ((S.net && S.net.port) || 7788);
    if (port < 1 || port > 65535) return null;
    return { publicIP: ips.length > 1 ? ips[0] : null, lan: ips[ips.length - 1], port: port };
  }
  async function pairWith() {
    const raw = $('peerCode').value.trim();
    const digitsOnly = raw.replace(/[\s-]+/g, '');
    const myPort = (S.net && S.net.port) || Number(location.port) || 7788;
    const hpQuery = myPort !== 7788 ? '?homePort=' + myPort : '';
    if (/^\d{6}$/.test(digitsOnly) && !raw.includes('.')) {
      const rel = (S.net && S.net.relay) || {};
      if (!rel.base) { pairMsg('本机没有启用公网中转，只能用配对码（需要同一网络）。', 'bad'); return; }
      if (rel.code === digitsOnly) { pairMsg('这是你自己的房间码，把它发给同学就行。', 'bad'); return; }
      pairMsg('正在通过公网中转加入房间 ' + digitsOnly + ' …');
      $('btnPair').disabled = true;
      location.href = rel.base.replace(/\/+$/, '') + '/x/' + digitsOnly + '/' + hpQuery;
      return;
    }
    const peer = parsePeer(raw);
    if (!peer) { pairMsg('没认出配对码，格式是「公网IP-内网IP」，也可以只填对方内网IP，或跨网 6 位房间码。', 'bad'); return; }
    const mine = S.net || {};
    if (mine.lan && peer.lan === mine.lan && peer.port === myPort) {
      pairMsg('这是你自己的配对码，把它发给同学就行。', 'bad'); return;
    }
    const pubDiff = peer.publicIP && mine.publicIP && peer.publicIP !== mine.publicIP;
    const base = 'http://' + peer.lan + ':' + peer.port;
    pairMsg('正在连接 ' + base + ' …' + (pubDiff ? '（公网IP不同：' + peer.publicIP + ' / ' + mine.publicIP + '，校园网多出口时属正常）' : ''));
    $('btnPair').disabled = true;
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 5000);
      const d = await fetch(base + '/api/status', { signal: ctl.signal, cache: 'no-store' }).then(r => r.json());
      clearTimeout(t);
      if (!d || !d.players) throw new Error('不是首尔之夜');
      pairMsg('配对成功（内网直连）' + (pubDiff ? '，公网IP不同但内网相通' : '，公网IP一致') + '，正在进入同学的对局…', 'good');
      location.href = base + '/' + hpQuery;
    } catch (_) {
      pairMsg('连不上 ' + base + '。' + (pubDiff ? '你们的公网IP不同（' + peer.publicIP + ' / ' + mine.publicIP + '），多半不在同一个网络，IP 配对码用不了——互发 6 位「跨网房间码」即可：把他界面上那个 6 位数字发给你输入，或把你自己的发给他。' : '')
        + '若确实在同一网络，请确认：同学电脑上首尔之夜正在运行（任务管理器里能看到 SeoulNight1979.exe）；两台电脑连的是同一个 WiFi / 路由器；同学电脑防火墙已允许（安装版会自动放行）。', 'bad');
    } finally { $('btnPair').disabled = false; }
  }
  function wirePair() {
    $('btnPair').onclick = pairWith;
    $('peerCode').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) pairWith(); });
    $('btnCopyCode').onclick = () => copyText(myCode(), '配对码');
    $('btnCopyRelay').onclick = () => copyText((S.net && S.net.relay && S.net.relay.code) || '', '房间码');
    $('btnBackHome').onclick = () => { location.href = 'http://localhost:' + getHomePort() + '/'; };
  }

  // ================= 动效层 & 电报横幅 & 竞价揭晓 =================
  function clearFxLayer() {
    S.fxTimers.forEach(t => clearTimeout(t));
    S.fxTimers.clear();
    const fx = $('layerFx');
    if (fx) fx.innerHTML = '';
    hideTelegraph();
    hideBidReveal();
  }
  function spawnFx(svgHtml, ttlMs) {
    const fx = $('layerFx');
    if (!fx) return null;
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.innerHTML = svgHtml;
    fx.appendChild(g);
    const t = setTimeout(() => {
      S.fxTimers.delete(t);
      if (g.parentNode) g.parentNode.removeChild(g);
    }, ttlMs);
    S.fxTimers.add(t);
    return g;
  }
  function hideTelegraph() {
    clearTimeout(S.telegraphTimer); clearTimeout(S.telegraphLeaveTimer);
    const el = $('telegraphBanner');
    if (el) { el.classList.add('hidden'); el.classList.remove('leaving'); }
  }
  function showTelegraph(tag, text) {
    const el = $('telegraphBanner');
    if (!el) return;
    clearTimeout(S.telegraphTimer); clearTimeout(S.telegraphLeaveTimer);
    el.classList.remove('leaving', 'hidden');
    el.innerHTML = '<span class="telegraph-tag">' + esc(tag) + '</span><span class="telegraph-msg">' + esc(text) + '</span>';
    sfx('telegraph');
    S.telegraphTimer = setTimeout(() => {
      el.classList.add('leaving');
      S.telegraphLeaveTimer = setTimeout(() => { el.classList.add('hidden'); el.classList.remove('leaving'); }, 340);
    }, 2600);
  }
  function hideBidReveal() {
    clearTimeout(S.bidRevealTimer);
    const el = $('bidRevealCard');
    if (el) el.classList.add('hidden');
    syncRightDock(false);
  }
  function showBidReveal(ev) {
    const el = $('bidRevealCard');
    if (!el) return;
    clearTimeout(S.bidRevealTimer);
    const tie = ev.gov === ev.reb;
    const bonus = ev.diff >= 3 ? '差值 ' + ev.diff + ' · 先手无视敌控区＋弱攻视作正常'
      : ev.diff >= 2 ? '差值 ' + ev.diff + ' · 先手无视敌控区'
      : tie ? '点数相同 · 反叛军自动先手' : '差值 ' + ev.diff + ' · 常规先手';
    el.innerHTML =
      '<div class="bid-reveal-head"><span>⚡ 第 ' + esc(ev.turn) + ' 回合 · 暗扣竞价揭晓</span>'
      + '<button type="button" class="bid-reveal-close" id="btnCloseBidReveal" aria-label="关闭竞价揭晓">×</button></div>'
      + '<div class="bid-reveal-grid">'
      + '<div class="bid-card gov' + (ev.winner === 'gov' ? ' winner' : '') + '"><div class="bid-card-side">政府军</div><div class="bid-card-num">' + esc(ev.gov) + '</div></div>'
      + '<div class="bid-vs">VS</div>'
      + '<div class="bid-card reb' + (ev.winner === 'reb' ? ' winner' : '') + '"><div class="bid-card-side">反叛军</div><div class="bid-card-num">' + esc(ev.reb) + '</div></div>'
      + '</div>'
      + '<div class="bid-reveal-foot">' + esc(sideName(ev.winner)) + ' 获得先手（' + esc(bonus) + '）</div>';
    el.classList.remove('hidden');
    syncRightDock(true);
    sfx('telegraph');
    const c = $('btnCloseBidReveal');
    if (c) c.onclick = hideBidReveal;
    S.bidRevealTimer = setTimeout(hideBidReveal, 4200);
  }

  function animateUnitSlide(unitId, pathHexes, side) {
    const pts = (pathHexes || []).map(h => hexCenter(h)).filter(Boolean);
    if (pts.length < 2) return;
    const isMine = !!(S.side && side === S.side);
    const polyPts = pts.map(p => p.x.toFixed(1) + ',' + p.y.toFixed(1)).join(' ');
    const cls = isMine ? 'mine' : (side === 'gov' ? 'gov' : 'reb');
    const ttl = isMine ? 2200 : 4800;
    const end = pts[pts.length - 1];
    spawnFx(
      '<polyline class="fx-trail ' + cls + '" points="' + polyPts + '"/>'
      + '<circle cx="' + end.x.toFixed(1) + '" cy="' + end.y.toFixed(1) + '" r="10" fill="' + (side === 'gov' ? '#c45965' : '#6ea35a') + '" opacity=".75" class="fx-trail ' + cls + '"/>',
      ttl
    );
    if (REDUCE_MOTION()) return;
    const u = unitById(unitId);
    const realEl = findUnitEl(unitId);
    if (!u || !realEl) return;
    const ghostG = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    ghostG.innerHTML = unitCounter(u, pts[0].x, pts[0].y + 7, 1, false, false, null, false, true);
    const inner = ghostG.firstElementChild;
    const fx = $('layerFx');
    if (!fx || !inner) return;
    fx.appendChild(ghostG);
    realEl.style.opacity = '0';
    const dur = Math.min(420, 170 + (pts.length - 1) * 110);
    const t0 = performance.now();
    function step(now) {
      const ratio = Math.max(0, Math.min(1, (now - t0) / dur));
      const ease = 1 - Math.pow(1 - ratio, 2);
      const segF = ease * (pts.length - 1);
      const idx = Math.max(0, Math.min(pts.length - 2, Math.floor(segF)));
      const localT = segF - idx;
      const x = pts[idx].x + (pts[idx + 1].x - pts[idx].x) * localT;
      const y = pts[idx].y + (pts[idx + 1].y - pts[idx].y) * localT;
      inner.setAttribute('transform', 'translate(' + x.toFixed(1) + ',' + (y + 7).toFixed(1) + ') scale(' + COUNTER_SCALE + ')');
      if (ratio < 1) requestAnimationFrame(step);
      else {
        if (ghostG.parentNode) ghostG.parentNode.removeChild(ghostG);
        const targetNow = findUnitEl(unitId);
        if (targetNow) targetNow.style.opacity = '';
        realEl.style.opacity = '';
      }
    }
    requestAnimationFrame(step);
  }

  function playCaptureFx(hex, side, name) {
    const c = hexCenter(hex);
    if (!c) return;
    const fill = side === 'gov' ? '#9e4b57' : '#4a6e3e';
    const flag = '<g class="fx-float-badge">'
      + '<rect x="' + (c.x - 56) + '" y="' + (c.y - 44) + '" width="112" height="24" rx="12" fill="' + fill + '" stroke="#ffe8a6" stroke-width="1.6"/>'
      + '<text x="' + c.x + '" y="' + (c.y - 28) + '" text-anchor="middle" font-size="12" font-weight="800" fill="#fff7e0">⚑ 占领 ' + esc(name || hex) + '</text></g>';
    spawnFx(
      '<polygon class="fx-cap-ring ' + esc(side) + '" points="' + MAP.points(hex, .92) + '"/>' + flag,
      1950
    );
    sfx('capture');
  }

  function playResultBadge(hex, text, tone) {
    const c = hexCenter(hex);
    if (!c) return;
    const colors = {
      win: ['#9c2c28', '#ffdf9e'],
      backfire: ['#5c2b42', '#ffd1d9'],
      exchange: ['#7a521f', '#ffebb3'],
      neutral: ['#394c59', '#e6eff5'],
    }[tone || 'neutral'];
    const label = text === '/' ? '无事' : text;
    const pw = Math.max(54, label.length * 11 + 24);
    spawnFx(
      '<g class="fx-float-badge">'
      + '<rect x="' + (c.x - pw / 2) + '" y="' + (c.y - 34) + '" width="' + pw + '" height="26" rx="13" fill="' + colors[0] + '" stroke="' + colors[1] + '" stroke-width="1.8"/>'
      + '<text x="' + c.x + '" y="' + (c.y - 17) + '" text-anchor="middle" font-size="13.5" font-weight="800" fill="#ffffff">' + esc(label) + '</text></g>',
      1950
    );
  }

  function shakeHexUnits(hex) {
    if (REDUCE_MOTION()) return;
    for (const u of unitsAtS(hex)) {
      const el = findUnitEl(u.id);
      if (el) {
        el.classList.remove('fx-shake');
        void el.offsetWidth;
        el.classList.add('fx-shake');
      }
    }
  }

  function playBarrageFx(ev) {
    const a = ev.from && hexCenter(ev.from), b = ev.to && hexCenter(ev.to);
    if (b) {
      let svg = '<circle class="fx-blast-ring" cx="' + b.x + '" cy="' + b.y + '" r="46"/>'
        + '<circle class="fx-blast-ring" cx="' + b.x + '" cy="' + b.y + '" r="28"/>';
      if (a) {
        const mx = (a.x + b.x) / 2, my = Math.min(a.y, b.y) - 90;
        svg = '<path class="fx-barrage-arc" d="M' + a.x.toFixed(1) + ',' + a.y.toFixed(1) + ' Q' + mx.toFixed(1) + ',' + my.toFixed(1) + ' ' + b.x.toFixed(1) + ',' + b.y.toFixed(1) + '"/>' + svg;
      }
      spawnFx(svg, 1550);
      shakeHexUnits(ev.to);
      playResultBadge(ev.to, '炮击 ' + (ev.result === '/' ? '无事' : ev.result), ev.result === '/' ? 'neutral' : 'win');
    }
    sfx('cannon');
  }

  function playCombatFx(ev) {
    if (ev.to && hexCenter(ev.to)) {
      const c = hexCenter(ev.to);
      spawnFx('<circle class="fx-blast-ring" cx="' + c.x + '" cy="' + c.y + '" r="42"/>', 1100);
      shakeHexUnits(ev.to);
      const tone = ev.result === 'AE' ? 'backfire' : ev.result === 'EX' ? 'exchange' : ev.result === '/' ? 'neutral' : 'win';
      playResultBadge(ev.to, ev.result, tone);
    }
    if (ev.result === 'AE') sfx('combatBackfire');
    else if (ev.result && ev.result !== '/') sfx('combatHit');
  }

  function pingHex(hex) {
    const c = hexCenter(hex);
    if (!c) return;
    spawnFx(
      '<polygon class="fx-ping-ring" points="' + MAP.points(hex, .94) + '"/>'
      + '<circle class="fx-ping-ring" cx="' + c.x + '" cy="' + c.y + '" r="44"/>',
      1250
    );
  }
  function jumpToHex(hex) {
    if (!D.HEXES[hex]) return;
    if (mapView) mapView.focus(hex);
    inspectHex(hex);
    renderBoard(S.state);
    pingHex(hex);
    sfx('click');
  }

  function consumeEvents(events) {
    for (const ev of events) {
      if (ev.type === 'move' || ev.type === 'retreat' || ev.type === 'advance') {
        const path = (ev.path && ev.path.length >= 2) ? ev.path : [ev.from, ev.to];
        animateUnitSlide(ev.unitId, path, ev.side);
        if (ev.side && ev.side !== S.side && ev.to) S.lastEnemyHex = ev.to;
        if (ev.side !== S.side) sfx('place');
      } else if (ev.type === 'capture') {
        playCaptureFx(ev.hex, ev.side, ev.name);
        if (ev.side && ev.side !== S.side) S.lastEnemyHex = ev.hex;
      } else if (ev.type === 'barrage') {
        playBarrageFx(ev);
      } else if (ev.type === 'combat') {
        playCombatFx(ev);
      } else if (ev.type === 'bidReveal') {
        showBidReveal(ev);
      } else if (ev.type === 'turnChange') {
        if (ev.phase === 'over') {
          const w = ev.side === 'gov' ? '政府军胜利' : ev.side === 'reb' ? '反叛军胜利' : '双方平局';
          showTelegraph('终局电报', '政变夜终局 · ' + w);
        } else if (ev.phase === 'bid') {
          showTelegraph('电报 · T' + ev.turn, '第 ' + ev.turn + ' 回合开始 · 双方暗扣资源争夺先手');
        } else if (ev.side) {
          showTelegraph('电报 · T' + ev.turn, sideName(ev.side) + '行动开始 · 激活与推进');
        }
      }
    }
    if (S.state) renderHud(S.state);
  }

  // ================= 3D 投骰 + 迷你 CRT 控制（位于右侧 #rightDock，0 遮挡地图） =================
  const ROLL_KIND_LABEL = {
    combat: '战斗投骰',
    barrage: '金浦野炮',
    gentleman: '君子协定',
    escape: '将领逃脱',
    lujben: '陆本撤离',
  };

  function ensureDice3D() {
    if (S.diceCtrl) return S.diceCtrl;
    const host = $('dice3dHost');
    const trigger = $('btnRollDice');
    if (window.SeoulDice3D && typeof window.SeoulDice3D.mount === 'function' && host) {
      S.diceCtrl = window.SeoulDice3D.mount(host, {
        initialFace: 6,
        interactive: false,
        triggerEl: trigger,
        showChargeBar: true,
        onThrow: info => submitRollFromDice(info),
      });
      return S.diceCtrl;
    }
    if (!S.diceFallbackBound && trigger) {
      S.diceFallbackBound = true;
      trigger.onclick = () => submitRollFromDice({ power: 0.4, source: 'click' });
    }
    return null;
  }

  function clearDiceTimers() {
    clearTimeout(S.dice.hideTimer);
    S.dice.hideTimer = null;
  }

  function resetDiceUI() {
    clearDiceTimers();
    S.dice.rolling = false;
    S.dice.localPendingId = null;
    S.dice.activeResult = null;
    S.dice.lastSummary = null;
    S.dice.landedPendingId = null;
    S.dice.lastCrtKey = '';
    S.dice.inspirePendingId = null;
    S.dice.inspireChecked = false;
    const inspRow = $('diceInspireRow'), chkInsp = $('chkInspire');
    if (inspRow) inspRow.classList.add('hidden');
    if (chkInsp) { chkInsp.checked = false; chkInsp.disabled = false; }
    if (S.diceCtrl) {
      try { S.diceCtrl.setInteractive(false); S.diceCtrl.setIdle(6); } catch (_) { }
    }
    if (window.SeoulDice3D && typeof window.SeoulDice3D.stopMiniCRT === 'function') {
      try { window.SeoulDice3D.stopMiniCRT($('diceCrtHost')); } catch (_) { }
    }
    $('dicePanel').classList.add('hidden');
    syncRightDock(false);
  }

  function submitRollFromDice(info) {
    const p = S.state && S.state.pending && S.state.pending[0];
    if (!p || p.type !== 'roll' || !S.side || p.side !== S.side) return;
    if (S.actionLock || S.dice.rolling) return;
    const d = S.dice;
    const pData = p.data || {};
    const chkInsp = $('chkInspire');
    const wantInspire = chkInsp ? !!chkInsp.checked : !!d.inspireChecked;
    const useInspire = !!(pData.kind === 'combat' && pData.canInspire
      && S.state.options && S.state.options.preCombatInspire
      && S.state.resources && S.state.resources[S.side] >= 1 && wantInspire);
    clearDiceTimers();
    d.rolling = true;
    d.localPendingId = p.id;
    d.rollStartAt = Date.now();
    d.activeResult = null;
    const ctrl = ensureDice3D();
    if (ctrl) {
      ctrl.setInteractive(false);
      ctrl.startThrow({ power: (info && info.power) || 0.45 });
    } else {
      sfx('diceRoll');
    }
    renderDicePanel(S.state);
    send({ type: 'roll', id: p.id, inspire: useInspire }).then(ok => {
      if (!ok) {
        d.rolling = false;
        d.localPendingId = null;
        if (ctrl) { ctrl.setIdle(6); ctrl.setInteractive(false); }
        if (S.state) renderDicePanel(S.state);
      }
    });
  }

  function onNewRollResult(rollObj) {
    const d = S.dice;
    clearDiceTimers();
    d.activeResult = rollObj;
    d.localPendingId = null;
    d.rolling = true;

    const ctrl = ensureDice3D();
    if (S.state) renderDicePanel(S.state, true);

    const finalize = () => {
      if (!S.dice.activeResult || S.dice.activeResult.id !== rollObj.id) return;
      d.rolling = false;
      d.lastSummary = rollObj;
      const nextP = S.state && S.state.pending && S.state.pending[0];
      const hasNextRoll = !!(nextP && nextP.type === 'roll');
      d.landedPendingId = hasNextRoll ? nextP.id : null;
      if (S.state) {
        renderDicePanel(S.state, true);
        renderPending(S.state);
      }
      const stayMs = hasNextRoll ? (REDUCE_MOTION() ? 350 : 950) : 4500;
      d.hideTimer = setTimeout(() => {
        if (S.dice.activeResult && S.dice.activeResult.id === rollObj.id) {
          S.dice.activeResult = null;
          S.dice.landedPendingId = null;
          if (S.state) { renderDicePanel(S.state); renderPending(S.state); }
        }
      }, stayMs);
    };

    if (ctrl) {
      ctrl.setInteractive(false);
      const stateNow = ctrl.getState ? ctrl.getState() : null;
      if (!stateNow || stateNow.state !== 'throwing') ctrl.startThrow({ power: 0.55 });
      const dur = REDUCE_MOTION() ? 120 : 520;
      const landFace = (rollObj.inspired && rollObj.rawV != null) ? rollObj.rawV : (rollObj.rawV != null ? rollObj.rawV : rollObj.v);
      Promise.resolve(ctrl.landOn(landFace, { duration: dur, meta: rollObj })).then(finalize);
    } else {
      sfx('diceLand');
      setTimeout(finalize, REDUCE_MOTION() ? 80 : 380);
    }
  }

  function syncMiniCRT(opts) {
    const host = $('diceCrtHost');
    if (!host) return;
    if (!opts || !opts.col) {
      host.classList.add('hidden');
      if (S.dice.lastCrtKey && window.SeoulDice3D && typeof window.SeoulDice3D.stopMiniCRT === 'function') {
        window.SeoulDice3D.stopMiniCRT(host);
      }
      S.dice.lastCrtKey = '';
      return;
    }
    host.classList.remove('hidden');
    const key = [
      opts.col,
      opts.highlightDie || '',
      opts.rolling ? 1 : 0,
      opts.atk != null ? opts.atk : '',
      opts.def != null ? opts.def : '',
      opts.inspired ? 1 : 0,
      opts.rawDie != null ? opts.rawDie : '',
    ].join('|');
    if (key === S.dice.lastCrtKey) return;
    S.dice.lastCrtKey = key;
    if (window.SeoulDice3D && typeof window.SeoulDice3D.renderMiniCRT === 'function') {
      window.SeoulDice3D.renderMiniCRT(host, opts);
    }
  }

  function rollContextLines(p) {
    const data = (p && p.data) || {};
    const lines = [];
    let oddsText = '';
    if (data.kind === 'combat') {
      if (data.col) oddsText = '攻方 ' + data.atk + ' vs 守方 ' + data.def + ' · 战力比 ' + data.col;
      const atkTxt = Array.isArray(data.atkDetail) ? data.atkDetail.join('，') : '';
      const defTxt = Array.isArray(data.defDetail) ? data.defDetail.join('，') : '';
      if (atkTxt || defTxt) lines.push((atkTxt ? '攻：' + atkTxt : '') + (atkTxt && defTxt ? ' ｜ ' : '') + (defTxt ? '守：' + defTxt : ''));
    } else if (data.kind === 'barrage') {
      oddsText = '炮击表：1–4 无事 · 5 DR · 6 D1';
      if (data.to) lines.push('目标格：' + data.to);
    } else if (data.kind === 'gentleman') {
      if (data.need) oddsText = '判定条件：掷出 ≥' + data.need + ' 按时登场，否则推迟';
      if (data.unitName) lines.push('部队：' + data.unitName + (data.entry ? ' @' + data.entry : ''));
    } else if (data.kind === 'escape') {
      oddsText = '判定条件：掷出 ≤' + (data.need || 4) + ' 逃往 2 格内友军，否则阵亡/被俘';
    } else if (data.kind === 'lujben') {
      oddsText = '判定条件：掷出 ≥' + (data.need || 5) + ' 无事，否则陆军本部优先自动撤往 H3';
    }
    if (data.rule && !oddsText) lines.push(data.rule);
    return { oddsText, detailText: lines.join(' · ') };
  }

  function renderDicePanel(st, scrollDock) {
    const panel = $('dicePanel');
    const d = S.dice;
    const p = st && st.pending && st.pending[0];
    const isRollPending = !!(p && p.type === 'roll');

    if (isRollPending && d.activeResult && !d.rolling && d.landedPendingId !== p.id) {
      clearDiceTimers();
      d.activeResult = null;
      d.landedPendingId = null;
    }

    const showingResult = !!d.activeResult;
    if (!showingResult && !isRollPending) {
      panel.classList.add('hidden');
      syncMiniCRT(null);
      if (S.diceCtrl) S.diceCtrl.setInteractive(false);
      syncRightDock(false);
      return;
    }

    const wasHidden = panel.classList.contains('hidden');
    const ctrl = ensureDice3D();
    panel.classList.remove('hidden');

    const kindEl = $('diceKind'), titleEl = $('diceTitle');
    const btnNext = $('btnDiceNext'), btnClose = $('btnDiceClose');
    const prevEl = $('dicePrevLine'), reasonEl = $('diceReason'), oddsEl = $('diceOdds'), detailEl = $('diceDetail');
    const resRow = $('diceResultRow'), valEl = $('diceValue'), outEl = $('diceOutcome');
    const inspireRow = $('diceInspireRow'), chkInspire = $('chkInspire');
    const actRow = $('diceActionRow'), rollBtn = $('btnRollDice'), tipEl = $('diceTip'), waitEl = $('diceWait');

    if (showingResult) {
      const r = d.activeResult;
      const rollingNow = d.rolling;
      const isInspired = !!r.inspired;
      const rawDie = r.rawV != null ? r.rawV : r.v;
      const sideCls = r.side === 'gov' ? 'gov' : r.side === 'reb' ? 'reb' : '';
      panel.className = 'dice-panel mode-result';
      panel.dataset.mode = rollingNow ? 'rolling' : 'result';
      panel.dataset.rollId = String(r.id != null ? r.id : '');
      panel.dataset.rollValue = rollingNow ? '' : String(r.v);
      panel.dataset.rollRawValue = rollingNow ? '' : String(rawDie);
      panel.dataset.rollInspired = (!rollingNow && isInspired) ? '1' : '';

      kindEl.className = 'dice-kind ' + sideCls;
      kindEl.textContent = ROLL_KIND_LABEL[r.kind] || '投骰结果';
      titleEl.textContent = (r.who || sideName(r.side))
        + (rollingNow ? ' 正在掷骰…'
          : isInspired ? (' 掷出 ' + rawDie + ' 点（激励→' + r.v + '）')
          : (' 掷出 ' + r.v + ' 点'));

      btnNext.classList.toggle('hidden', !(!rollingNow && isRollPending));
      btnClose.classList.remove('hidden');

      prevEl.classList.add('hidden');
      reasonEl.textContent = r.why || '投骰判定';
      oddsEl.classList.add('hidden');
      detailEl.classList.add('hidden');
      d.inspireChecked = false;
      if (inspireRow) inspireRow.classList.add('hidden');
      if (chkInspire) { chkInspire.checked = false; chkInspire.disabled = true; }

      if (rollingNow) {
        resRow.classList.add('hidden');
        actRow.classList.remove('hidden');
        rollBtn.classList.add('hidden');
        tipEl.classList.add('hidden');
        waitEl.classList.remove('hidden');
        waitEl.textContent = '骰子翻滚中…';
      } else {
        resRow.classList.remove('hidden');
        valEl.textContent = String(r.v);
        if (isInspired) {
          const inspireDesc = '原骰 ' + rawDie + ' -1（战前激励）→ ' + r.v;
          outEl.textContent = r.outcome
            ? (/战前激励/.test(r.outcome) ? r.outcome : (inspireDesc + ' · ' + r.outcome))
            : inspireDesc;
        } else {
          outEl.textContent = r.outcome || ('点数 ' + r.v);
        }
        actRow.classList.add('hidden');
      }

      const ctx = r.context || {};
      if (r.kind === 'combat' && ctx.col) {
        syncMiniCRT({
          col: ctx.col,
          highlightDie: rollingNow ? null : r.v,
          rolling: rollingNow,
          atk: ctx.atk,
          def: ctx.def,
          inspired: !rollingNow && isInspired,
          rawDie: (!rollingNow && isInspired) ? rawDie : null,
        });
      } else if (r.kind === 'barrage') {
        syncMiniCRT({ col: 'barrage', highlightDie: rollingNow ? null : r.v, rolling: rollingNow });
      } else {
        syncMiniCRT(null);
      }
      if (ctrl) ctrl.setInteractive(false);
      syncRightDock(wasHidden || !!scrollDock);
      return;
    }

    // 待投骰提示态
    const data = p.data || {};
    const sideCls = p.side === 'gov' ? 'gov' : p.side === 'reb' ? 'reb' : '';
    const isMine = !!(S.side && p.side === S.side);
    const spinning = d.rolling && d.localPendingId === p.id;
    const ctx = rollContextLines(p);

    if (d.inspirePendingId !== p.id) {
      d.inspirePendingId = p.id;
      d.inspireChecked = false;
    }

    panel.className = 'dice-panel mode-prompt';
    panel.dataset.mode = spinning ? 'rolling' : 'prompt';
    panel.dataset.pendingId = String(p.id);
    panel.dataset.rollId = '';
    panel.dataset.rollValue = '';
    panel.dataset.rollRawValue = '';
    panel.dataset.rollInspired = '';

    kindEl.className = 'dice-kind ' + sideCls;
    kindEl.textContent = ROLL_KIND_LABEL[data.kind] || '需要投骰';
    titleEl.textContent = sideName(p.side) + (isMine ? ' 请投掷骰子' : ' 投骰中');

    btnNext.classList.add('hidden');
    btnClose.classList.add('hidden');

    if (d.lastSummary && st.phase === 'action' && combatStageOf(st) === 'resolve') {
      prevEl.classList.remove('hidden');
      const ls = d.lastSummary;
      const lsDie = ls.inspired
        ? ('原骰 ' + (ls.rawV != null ? ls.rawV : ls.v) + ' -1（战前激励）→ ' + ls.v + ' 点')
        : (ls.v + ' 点');
      prevEl.textContent = '上次掷骰：' + lsDie + ' · ' + (ls.outcome || ls.why);
    } else {
      prevEl.classList.add('hidden');
    }

    reasonEl.textContent = p.prompt || data.why || '请投掷骰子';
    oddsEl.classList.toggle('hidden', !ctx.oddsText);
    if (ctx.oddsText) oddsEl.textContent = ctx.oddsText;
    detailEl.classList.toggle('hidden', !ctx.detailText);
    if (ctx.detailText) detailEl.textContent = ctx.detailText;

    const canInspire = !!(isMine && data.kind === 'combat' && data.canInspire
      && st.options && st.options.preCombatInspire
      && st.resources && st.resources[S.side] >= 1);
    if (inspireRow && chkInspire) {
      inspireRow.classList.toggle('hidden', !canInspire);
      inspireRow.classList.toggle('is-disabled', spinning || !canInspire);
      chkInspire.disabled = spinning || !canInspire;
      if (!canInspire) d.inspireChecked = false;
      chkInspire.checked = !!d.inspireChecked;
    }

    resRow.classList.add('hidden');
    actRow.classList.remove('hidden');
    if (isMine) {
      rollBtn.classList.remove('hidden');
      rollBtn.disabled = spinning;
      rollBtn.textContent = spinning ? '掷骰中…' : '投掷骰子';
      tipEl.classList.toggle('hidden', spinning);
      waitEl.classList.add('hidden');
    } else {
      rollBtn.classList.add('hidden');
      tipEl.classList.add('hidden');
      waitEl.classList.remove('hidden');
      waitEl.textContent = '等待 ' + sideName(p.side) + ' 投掷骰子…';
    }

    if (ctrl) {
      const st3d = ctrl.getState ? ctrl.getState() : null;
      if (!spinning && st3d && st3d.state !== 'charging' && st3d.state !== 'idle') ctrl.setIdle(6);
      ctrl.setInteractive(isMine && !spinning);
    }

    if (data.kind === 'combat' && data.col) {
      syncMiniCRT({ col: data.col, highlightDie: null, rolling: spinning, atk: data.atk, def: data.def });
    } else if (data.kind === 'barrage') {
      syncMiniCRT({ col: 'barrage', highlightDie: null, rolling: spinning });
    } else {
      syncMiniCRT(null);
    }
    syncRightDock(wasHidden || !!scrollDock);
  }

  function wireDicePanelControls() {
    $('btnDiceClose').onclick = () => {
      clearDiceTimers();
      S.dice.activeResult = null;
      S.dice.landedPendingId = null;
      sfx('click');
      if (S.state) { renderDicePanel(S.state); renderPending(S.state); }
    };
    $('btnDiceNext').onclick = () => {
      clearDiceTimers();
      S.dice.activeResult = null;
      S.dice.landedPendingId = null;
      sfx('click');
      if (S.state) { renderDicePanel(S.state); renderPending(S.state); }
    };
    const chkInspire = $('chkInspire');
    if (chkInspire) {
      chkInspire.onchange = () => {
        S.dice.inspireChecked = !!chkInspire.checked;
        sfx('click');
      };
    }
  }

  // ================= 自由行动阶段 & 自动合攻辅助 =================
  function isActionPhase(st) { return !!(st && (st.phase === 'action' || st.phase === 'move' || st.phase === 'combat')); }
  function activeDeclaredBattles(st) {
    if (!st || !Array.isArray(st.declaredBattles)) return [];
    return st.declaredBattles.filter(b => b.status !== 'cancelled');
  }
  function pendingDeclaredBattles(st) {
    return activeDeclaredBattles(st).filter(b => b.status === 'pending');
  }
  function combatStageOf(st) {
    if (!st || !isActionPhase(st)) return null;
    return st.combatStage || 'declare';
  }
  function declaredUnitSet(sh) {
    return new Set(sh && typeof sh.declaredUnitIds === 'function' ? sh.declaredUnitIds() : []);
  }
  function unitAttackTargets(sh, u) {
    if (!sh || !u || !u.loc) return [];
    if (typeof sh.canUnitAttackTargets === 'function') return sh.canUnitAttackTargets(u.id);
    if (typeof sh.canUnitAttack === 'function') return EN.neighbors(u.loc).filter(n => sh.canUnitAttack(u, n));
    const info = sh.canAttackFrom(u.loc);
    return info && info.attackers.some(x => x.id === u.id) ? info.targets : [];
  }
  function availableForTarget(sh, to) {
    if (!sh || !to) return [];
    if (typeof sh.availableAttackersFor === 'function') return sh.availableAttackersFor(to);
    return sh.units.filter(u => u.loc && u.side === sh.activeSide && unitAttackTargets(sh, u).indexOf(to) >= 0);
  }
  function canFreelyMoveNow(st) {
    return !!(st && isActionPhase(st) && isMyTurn(st) && !(st.pending && st.pending.length)
      && combatStageOf(st) === 'declare' && S.mode !== 'bombard');
  }
  function canBombardNow(st) {
    if (!st || S.side !== 'gov' || !isActionPhase(st) || !isMyTurn(st)) return false;
    if (st.pending && st.pending.length) return false;
    if (combatStageOf(st) !== 'declare') return false;
    if (st.turn < 3 || st.artilleryUsed || st.actionStarted || st.moveStarted) return false;
    if (pendingDeclaredBattles(st).length > 0) return false;
    return !!st.units.find(u => u.artillery && u.loc && u.side === 'gov');
  }
  function bombardTargetsFor(st, u) {
    if (!u || !u.artillery || !u.loc || !canBombardNow(st)) return [];
    const res = [];
    for (const id in D.HEXES) {
      if (id === 'F1') continue;
      if (EN.hexDistance(u.loc, id) <= u.artillery && unitsAtS(id, 'reb').length) res.push(id);
    }
    return res;
  }
  function previewMergedAttack(sh, st, extraUnitIds, to) {
    const existing = pendingDeclaredBattles(st).find(b => b.to === to);
    const merged = existing ? [...new Set(existing.units.concat(extraUnitIds))] : [...new Set(extraUnitIds)];
    if (typeof sh.previewAttackUnits === 'function') return { preview: sh.previewAttackUnits(merged, to), mergedCount: merged.length, isMerge: !!existing };
    const froms = [...new Set(merged.map(id => { const u = sh.unit(id); return u && u.loc; }).filter(Boolean))];
    return { preview: sh.previewAttack(froms, to), mergedCount: merged.length, isMerge: !!existing };
  }

  function selectActionUnit(st, unitId) {
    const sh = shadow();
    const u = unitId ? unitById(unitId) : null;
    if (!sh || !u || !u.loc || u.side !== S.side) {
      S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = [];
      return false;
    }
    const canMove = canFreelyMoveNow(st) && sh.canMove(u) && !declaredUnitSet(sh).has(u.id);
    const atkTargets = combatStageOf(st) === 'declare' ? unitAttackTargets(sh, u) : [];
    const bombTargets = (combatStageOf(st) === 'declare' && u.artillery) ? bombardTargetsFor(st, u) : [];
    if (!canMove && !atkTargets.length && !bombTargets.length) {
      S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = [];
      return false;
    }
    S.selUnit = u.id;
    S.legal = canMove ? { [u.id]: sh.legalMoves(u.id) } : {};
    S.selAttackTargets = atkTargets;
    S.selBombardTargets = bombTargets;
    return true;
  }

  function sanitizeLocalSelection(st) {
    const sh = shadow();
    if (!sh) return;
    if (st.phase === 'activate' && isMyTurn(st)) {
      for (const id of [...S.activateSel]) {
        const u = st.units.find(x => x.id === id);
        if (!u || !u.loc || u.side !== S.side || u.activated) S.activateSel.delete(id);
      }
    } else {
      S.activateSel.clear();
    }
    const hasPending = !!(st.pending && st.pending.length);
    if (isActionPhase(st) && isMyTurn(st) && !hasPending && combatStageOf(st) === 'declare' && S.selUnit) {
      selectActionUnit(st, S.selUnit);
    } else {
      S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = [];
    }
    if (!isActionPhase(st) || !isMyTurn(st) || hasPending || !canBombardNow(st)) S.mode = null;
  }

  function showLobby(msg) {
    stopPoll();
    resetDiceUI();
    clearFxLayer();
    clearTransientSelections();
    inflightNoDup.clear();
    S.inflightCount = 0;
    S.switchingSide = false;
    S.state = null; S.token = null; S.side = null; S.isSpectator = false; S.conn = false; S.pollV = null;
    S.logCount = 0; S.logHeadSig = ''; S.seenRollId = null; S.seenEventId = null; S.lastEnemyHex = null; S.inspectHex = null;
    S.phaseKey = null; S.lastPendingId = null; S.actionLock = false;
    const ob = $('optBadges'); if (ob) { ob.classList.add('hidden'); ob.innerHTML = ''; }
    const overBox = $('overBox'); if (overBox) { overBox.classList.add('hidden'); delete overBox.dataset.done; overBox.innerHTML = ''; }
    $('log').innerHTML = '';
    $('selectedCoord').textContent = '未选中';
    $('selContent').innerHTML = '<p class="hint sel-empty-hint">点击地图格位查看驻军与地形</p>';
    $('selPanel').classList.add('is-empty');
    document.body.classList.remove('in-room');
    $('lobbyOverlay').classList.remove('hidden');
    $('btnLobby').classList.add('hidden'); $('btnReset').classList.add('hidden');
    $('pendingBox').classList.add('hidden');
    $('mapHud').classList.add('hidden');
    setAuxTab('obj');
    $('phaseBanner').textContent = '展开地图，选择阵营';
    $('lobbyError').textContent = msg || '';
    $('lobbyError').classList.toggle('hidden', !msg);
    updateConn(); renderBoard(null); renderObjectives(null);
    refreshSeats();
    clearInterval(seatTimer);
    seatTimer = setInterval(() => { if (!S.token) refreshSeats(); else clearInterval(seatTimer); }, 3000);
  }

  // ================= 地图战术指挥条 HUD =================
  function renderHud(st) {
    const hud = $('mapHud');
    if (!st) { hud.classList.add('hidden'); return; }
    hud.classList.remove('hidden');

    const chip = $('hudChip'), text = $('hudText'), actions = $('hudActions');
    const my = isMyTurn(st);
    const hasPending = !!(st.pending && st.pending.length);
    const pend = hasPending ? st.pending[0] : null;
    const phaseLabel = { lobby: '准备', bid: '竞价', activate: '激活', reinforce: '增援', action: '行动', over: '终局' }[st.phase] || '行动';

    const chipSide = st.phase === 'over' ? st.winner : (st.activeSide || S.side);
    chip.className = 'hud-chip ' + (chipSide === 'gov' ? 'gov' : chipSide === 'reb' ? 'reb' : 'wait');
    chip.textContent = st.phase === 'lobby'
      ? '大厅 · 准备'
      : st.phase === 'over'
        ? '终局 · ' + (st.winner === 'gov' ? '政府军胜' : st.winner === 'reb' ? '反叛军胜' : '平局')
        : 'T' + st.turn + ' · ' + (st.activeSide ? sideName(st.activeSide) : '双方') + ' · ' + phaseLabel;

    const btns = [];
    const hasCancelableSel = !!(S.selUnit || S.mode === 'bombard' || (st.phase === 'activate' && S.activateSel.size));

    if (st.phase === 'lobby') {
      if (S.isSpectator) {
        text.textContent = '观战模式 · 等待双方指挥官准备开战';
      } else if (st.ready && st.ready[S.side]) {
        text.textContent = '你已准备就绪，等待对方点「准备开战」…';
      } else {
        text.textContent = '双方就绪后进入第 1 回合（反叛军抢占先机）';
        btns.push('<button class="hud-btn primary" data-hud="ready">准备开战</button>');
      }
    } else if (st.phase === 'over') {
      text.textContent = st.endScore != null
        ? '反叛军得分 ' + st.endScore + '（≤11 政府胜 / ≥15 反叛胜）'
        : (S.isSpectator ? '对局已结束，可点顶部「换阵营」返回选座' : '对局已结束，可点顶部「新开一局」再战');
    } else if (pend) {
      if (pend.type === 'roll') {
        text.textContent = pend.side === S.side ? '请在地图右侧投骰区点击「投掷骰子」（支持长按蓄力）' : '等待 ' + sideName(pend.side) + ' 投掷骰子…';
      } else {
        text.textContent = pend.side === S.side ? '请在右侧完成待定决策：' + (PENDING_LABELS[pend.type] || '待定选择') : '等待 ' + sideName(pend.side) + ' 做出选择…';
      }
    } else if (st.phase === 'bid') {
      if (S.isSpectator) {
        text.textContent = '观战中 · 双方正在暗扣资源争先手';
      } else if (st.bids[S.side] != null) {
        text.textContent = '已暗扣 ' + st.bids[S.side] + ' 点资源，等待对方亮牌…';
      } else {
        text.textContent = '暗扣 1–4 点争先手（剩余 ' + st.resources[S.side] + ' 点）';
        for (let n = 1; n <= 4; n++) {
          const dis = n > st.resources[S.side] ? ' disabled' : '';
          btns.push('<button class="hud-btn bid" data-hud="bid" data-n="' + n + '"' + dis + '>' + n + '</button>');
        }
      }
    } else if (st.phase === 'activate' && my) {
      let str = 0;
      S.activateSel.forEach(id => { const u = unitById(id); if (u) str += u.atk; });
      const cost = Math.ceil(str / 5);
      text.textContent = '点击己方棋子激活：已选 ' + S.activateSel.size + ' 单位 · ' + str + ' 战力 · 耗 ' + cost + ' / ' + st.resources[S.side] + ' 点';
      if (S.activateSel.size) btns.push('<button class="hud-btn" data-hud="clearSel">清空</button>');
      btns.push('<button class="hud-btn" data-hud="skipActivate">跳过</button>');
      btns.push('<button class="hud-btn primary" data-hud="confirmActivate"' + (cost > st.resources[S.side] ? ' disabled' : '') + '>确认激活</button>');
    } else if (isActionPhase(st) && my) {
      const stage = combatStageOf(st);
      const pendingList = pendingDeclaredBattles(st);
      const canBombard = canBombardNow(st);
      if (S.mode === 'bombard') {
        text.textContent = '炮击模式：点击 3 格内橙红反叛军格（青瓦台除外），右键退出';
      } else if (stage === 'resolve') {
        text.textContent = '正在按序逐场结算已宣告的进攻…';
      } else if (pendingList.length) {
        text.textContent = '已宣告 ' + pendingList.length + ' 场进攻 · 未参战单位仍可移动或并入合攻，就绪后开始结算';
      } else if (S.selUnit) {
        const hasM = S.legal[S.selUnit] && Object.keys(S.legal[S.selUnit]).length > 0;
        const hasB = S.selBombardTargets.length > 0;
        const hasA = S.selAttackTargets.length > 0;
        if (hasB && hasM) {
          text.textContent = '金浦野炮：点橙红格炮击 / 点蓝格移动 · 右键取消';
        } else if (hasB) {
          text.textContent = '金浦野炮：点橙红格炮击（3格内，青瓦台除外）· 右键取消';
        } else {
          text.textContent = (hasM && hasA)
            ? '点青蓝格移动 · 点红框敌格加入合攻 · 右键取消'
            : hasM ? '点青蓝格移动 · 右键取消' : '点红框敌格加入合攻 · 右键取消';
        }
      } else {
        text.textContent = canBombard
          ? '自由行动：可直接点选金浦野炮炮击，或拖拽/点选已激活单位移动合攻'
          : '自由行动：移动与合攻可自由穿插 · 拖拽或点选己方已激活单位';
      }
      if (hasCancelableSel) btns.push('<button class="hud-btn" data-hud="clearSel">取消选中</button>');
      if (canBombard) btns.push('<button class="hud-btn warn" data-hud="bombard">' + (S.mode === 'bombard' ? '退出炮击' : '金浦野炮') + '</button>');
      if (stage === 'declare' && pendingList.length > 0) {
        btns.push('<button class="hud-btn primary" data-hud="commitAttacks">开始结算进攻（' + pendingList.length + '场）</button>');
      } else if (stage === 'declare') {
        btns.push('<button class="hud-btn primary" data-hud="endAction">结束本回合行动</button>');
      }
    } else {
      text.textContent = S.isSpectator
        ? '观战中 · 当前为 ' + sideName(st.activeSide) + ' ' + phaseLabel + '阶段'
        : '等待对方（' + sideName(st.activeSide) + ' · ' + phaseLabel + '阶段）行动…';
      if (S.lastEnemyHex && D.HEXES[S.lastEnemyHex]) {
        btns.push('<button class="hud-btn" data-hud="jumpEnemy">定位最新动向 ' + esc(S.lastEnemyHex) + '</button>');
      }
    }

    actions.innerHTML = btns.join('');
    actions.querySelectorAll('[data-hud]').forEach(b => {
      b.onclick = () => {
        const act = b.dataset.hud;
        if (act === 'ready') { sfx('click'); send({ type: 'ready' }); }
        else if (act === 'bid') { sfx('click'); send({ type: 'bid', n: Number(b.dataset.n) }); }
        else if (act === 'confirmActivate') { confirmActivateAction(); }
        else if (act === 'skipActivate') { skipActivateAction(); }
        else if (act === 'bombard') { sfx('click'); S.mode = (S.mode === 'bombard' ? null : 'bombard'); S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = []; render(); }
        else if (act === 'commitAttacks') { sfx('click'); S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = []; send({ type: 'commitAttacks' }); }
        else if (act === 'endAction') { sfx('click'); S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = []; S.mode = null; send({ type: 'endAction' }); }
        else if (act === 'clearSel') { cancelSelection(); }
        else if (act === 'jumpEnemy' && S.lastEnemyHex) { jumpToHex(S.lastEnemyHex); }
      };
    });
  }

  function cancelSelection() {
    const had = !!(S.selUnit || S.mode || S.activateSel.size);
    if (!had) return false;
    S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = []; S.mode = null; S.activateSel.clear();
    sfx('cancel');
    if (S.state) { renderBoxes(S.state); renderHud(S.state); renderBoard(S.state); }
    return true;
  }

  function renderOptionBadges(st) {
    const el = $('optBadges');
    if (!el) return;
    const opts = (st && st.options) || {};
    const show = !!(st && st.phase !== 'lobby' && (opts.govLowRes || opts.preCombatInspire));
    el.classList.toggle('hidden', !show);
    if (!show) { el.innerHTML = ''; return; }
    const items = [];
    if (opts.govLowRes) items.push('<span class="opt-badge" data-opt="govLowRes" title="14.1 政府军资源不足（每回合 5 点）">14.1 政资5点</span>');
    if (opts.preCombatInspire) items.push('<span class="opt-badge" data-opt="preCombatInspire" title="14.2 战前激励（有将领参战时攻方投骰前花 1 资源使骰点 -1）">14.2 战前激励</span>');
    el.innerHTML = items.join('');
  }

  // ================= 主渲染 =================
  function render() {
    if (!S.state) return;
    const st = S.state;
    const phaseKey = [st.turn, st.phase, st.activeSide, combatStageOf(st) || '', S.side || 'spec'].join(':');
    if (S.phaseKey !== phaseKey) {
      S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = []; S.activateSel.clear(); S.mode = null;
      S.phaseKey = phaseKey;
    } else {
      sanitizeLocalSelection(st);
    }
    updateConn();
    $('sideChip').textContent = sideName(S.side);
    $('playerNames').textContent = st.players ? ['gov', 'reb'].map(s => st.players[s] ? st.players[s].name + (st.players[s].online ? '·在线' : '·离线') : '空位').join(' / ') : '';
    renderOptionBadges(st);
    $('phaseSteps').querySelectorAll('[data-phase]').forEach(el => {
      const cur = isActionPhase(st) ? 'action' : st.phase;
      el.classList.toggle('current', el.dataset.phase === cur);
    });
    renderObjectives(st);
    $('turnNum').textContent = st.turn;
    $('resGov').textContent = st.resources.gov;
    $('resReb').textContent = st.resources.reb;
    $('phaseBanner').textContent = phaseText(st);
    $('activeName').textContent = st.activeSide ? sideName(st.activeSide) + ' 行动' : (st.phase === 'bid' ? '竞价先手' : st.phase === 'lobby' ? '等待准备' : '—');
    renderTrack(st);
    renderBoxes(st);
    renderHud(st);
    renderDicePanel(st);
    renderPending(st);
    renderBoard(st);
    renderLog(st);
    renderReinf(st);
  }

  function phaseText(st) {
    const who = st.activeSide ? sideName(st.activeSide) : '';
    const p = st.pending && st.pending[0];
    if (p && p.type === 'bindGeneral') return '开局部署 —— 反叛军选择将领绑定';
    switch (st.phase) {
      case 'lobby': return '大厅 —— 等待双方准备';
      case 'bid': return '开始阶段 —— 暗扣资源争先手';
      case 'activate': return who + ' · 激活阶段';
      case 'reinforce': return who + ' · 增援阶段（君子协定）';
      case 'action': {
        const cs = combatStageOf(st);
        const started = !!(st.actionStarted || st.moveStarted);
        const artyHint = (!st.artilleryUsed && !started && st.activeSide === 'gov' && st.turn >= 3) ? '（可炮击）' : '';
        return who + ' · 行动阶段' + (cs === 'resolve' ? ' · 结算进攻' : artyHint);
      }
      case 'over': return '对局结束';
    }
    return '';
  }
  function updateConn() {
    $('connDot').className = 'dot ' + (S.conn ? 'on' : S.token ? 'off' : '');
    $('connectionLabel').textContent = S.conn ? (S.isSpectator ? '观战中' : '已连接') : S.token ? '正在重连' : '地图预览';
  }

  function renderTrack(st) {
    const el = $('turnTrack');
    if (el.childElementCount === 0) {
      for (let i = 1; i <= 6; i++) {
        const c = document.createElement('div');
        c.className = 'cell'; c.textContent = i;
        el.appendChild(c);
      }
    }
    [...el.children].forEach((c, i) => c.className = 'cell' + (st.turn === i + 1 && st.phase !== 'lobby' ? ' cur' : ''));
  }

  function isMyTurn(st) { return !!(S.side && st.activeSide === S.side && st.phase !== 'over'); }

  function renderBoxes(st) {
    const my = isMyTurn(st);
    const hasPending = !!(st.pending && st.pending.length);
    const pendingBind = hasPending && st.pending[0].type === 'bindGeneral';
    $('lobbyBox').classList.toggle('hidden', st.phase !== 'lobby');
    $('bidBox').classList.toggle('hidden', st.phase !== 'bid');
    $('activateBox').classList.toggle('hidden', !(st.phase === 'activate' && my && !pendingBind));
    $('reinforceBox').classList.toggle('hidden', st.phase !== 'reinforce');
    $('actionBox').classList.toggle('hidden', !(isActionPhase(st) && my));
    const waitForSpecOrOther = !['lobby', 'over', 'bid', 'reinforce'].includes(st.phase) && (!my || pendingBind);
    $('waitBox').classList.toggle('hidden', !waitForSpecOrOther);
    if (waitForSpecOrOther) {
      $('waitHint').textContent = pendingBind
        ? (S.side === 'reb' ? '请先在右侧上方完成开局将领绑定（全斗焕、卢泰愚），完成后即可开始激活。' : '等待反叛军完成开局将领绑定…')
        : S.isSpectator
          ? '观战模式：当前为 ' + (st.activeSide ? sideName(st.activeSide) : '双方') + ' 行动，你可以缩放地图与查看战报。'
          : '等待对方行动，你可以查看地图与战报。';
    }

    const chatInput = $('chatInput'), btnChat = $('btnChat');
    chatInput.disabled = S.isSpectator;
    btnChat.disabled = S.isSpectator;
    chatInput.placeholder = S.isSpectator ? '观战模式仅可查看，不能发送消息' : '发送对局消息…';

    if (st.phase === 'lobby') {
      $('lobbySidePick').classList.toggle('hidden', S.isSpectator);
      $('btnReady').classList.toggle('hidden', S.isSpectator);
      $('lobbyHint').textContent = S.isSpectator
        ? '你正在观战。等待双方玩家就绪后自动开局（点击顶部「换阵营」可返回选座）。'
        : '双方就绪后开始对局，第 1 回合反叛军先手，开局前将选择全斗焕与卢泰愚的绑定单位。';
      if (!S.isSpectator) {
        $('btnReady').textContent = (st.ready && st.ready[S.side]) ? '已准备（等待对方）' : '准备开战';
        $('btnReady').disabled = !S.side || !!(st.ready && st.ready[S.side]);
        $('pickGov').disabled = !S.side || !!(st.players && st.players.gov && st.players.gov.online && S.side !== 'gov');
        $('pickReb').disabled = !S.side || !!(st.players && st.players.reb && st.players.reb.online && S.side !== 'reb');
      }
      const opts = st.options || {};
      const chkLow = $('optGovLowRes'), chkInsp = $('optPreCombatInspire'), optBox = $('lobbyOptionsBox');
      const optRo = S.isSpectator || !S.side;
      if (chkLow) { chkLow.checked = !!opts.govLowRes; chkLow.disabled = optRo; }
      if (chkInsp) { chkInsp.checked = !!opts.preCombatInspire; chkInsp.disabled = optRo; }
      if (optBox) optBox.classList.toggle('is-readonly', optRo);
      const other = S.side && st.players && st.players[enemyOf(S.side)];
      const rel = S.net && S.net.relay;
      if (!IS_LOCAL) {
        $('lobbyCode').textContent = '';
      } else if (other && other.online) {
        $('lobbyCode').textContent = '同学已入座：' + other.name + '。';
      } else {
        const parts = [];
        if (myCode()) parts.push('同网络配对码 ' + myCode());
        if (rel && rel.on && rel.code) parts.push('跨网房间码 ' + rel.code);
        $('lobbyCode').textContent = parts.length ? '等同学加入：把 ' + parts.join(' 或 ') + ' 发给他。' : '';
      }
    }

    if (st.phase === 'bid') {
      $('bidBtns').classList.toggle('hidden', S.isSpectator);
      if (S.isSpectator) {
        $('bidStatus').textContent = '观战模式：双方正在暗扣 1–4 点资源争夺本回合先手…';
      } else {
        const mine = st.bids[S.side];
        const other = st.bids[enemyOf(S.side)];
        $('bidStatus').textContent = mine != null
          ? '你已出 ' + mine + ' 点' + (other === 'hidden' || other == null ? '，等待对方揭示…' : '')
          : '选择本轮投入（剩余 ' + st.resources[S.side] + ' 点）';
        document.querySelectorAll('.bid-btns .btn').forEach(b => {
          b.disabled = !S.side || mine != null || Number(b.dataset.n) > st.resources[S.side];
        });
      }
    }

    if (st.phase === 'reinforce') {
      $('reinforceHint').textContent = '增援阶段：正在结算 ' + sideName(st.activeSide) + ' 增援登场（第 1 回合空输旅需掷骰判定「君子协定」）。';
    }

    if (st.phase === 'activate' && my && !pendingBind) {
      let str = 0;
      S.activateSel.forEach(id => { const u = st.units.find(x => x.id === id); if (u) str += u.atk; });
      const cost = Math.ceil(str / 5);
      $('activateInfo').textContent = '已选 ' + S.activateSel.size + ' 个单位，合计 ' + str + ' 战力，花费 ' + cost + ' 点（剩余 ' + st.resources[S.side] + ' 点）';
      $('btnConfirmActivate').disabled = cost > st.resources[S.side] || hasPending;
      $('btnSkipActivate').disabled = hasPending;
    }

    // 自由行动阶段（移动 + 自动合攻 + 炮击）
    if (isActionPhase(st) && my) {
      const stage = combatStageOf(st);
      const declared = activeDeclaredBattles(st);
      const pendingList = pendingDeclaredBattles(st);
      const first = st.firstSide === null;
      const canBombard = canBombardNow(st);

      $('btnBombard').classList.toggle('hidden', !canBombard);
      $('btnBombard').textContent = S.mode === 'bombard' ? '取消炮击模式' : '炮击（金浦野炮）';

      renderDeclaredList(st, declared, stage);

      let extra = '';
      if (first && st.initDiff >= 2) extra += '先手优势：' + (st.initDiff >= 3 ? '无视敌控区＋弱攻视作正常。' : '无视敌控区。');
      if (S.side === 'reb' && st.turn <= 2) extra += '桥梁封锁：本回合仅限' + (st.turn === 1 ? '幸州大桥' : '幸州/第二汉江大桥') + '。';

      if (S.mode === 'bombard') {
        $('actionHint').textContent = '炮击模式：点 3 格内橙红反叛军格（青瓦台除外），右键取消。';
      } else if (stage === 'resolve') {
        $('actionHint').textContent = '正在逐场结算进攻，完成后自动回到自由行动。';
      } else if (pendingList.length) {
        $('actionHint').textContent = '已宣告 ' + pendingList.length + ' 场（同目标自动合攻），未参战单位仍可移动或增兵，就绪后开始结算。';
      } else if (S.selUnit && S.selBombardTargets.length > 0) {
        const hasM = S.legal[S.selUnit] && Object.keys(S.legal[S.selUnit]).length > 0;
        $('actionHint').textContent = hasM
          ? '金浦野炮已选中：点橙红格炮击 / 点蓝格移动（右键取消）。'
          : '金浦野炮已选中：点橙红格炮击（未激活亦可开火，右键取消）。';
      } else {
        $('actionHint').textContent = '自由行动：点/拖棋子到青蓝格移动、红框敌格合攻（每单位各 1 次）。' + (canBombard ? '可直接点击金浦野炮标出射程开火。' : '') + extra;
      }

      $('btnCommitAttacks').classList.toggle('hidden', !(stage === 'declare' && pendingList.length > 0));
      $('btnCommitAttacks').textContent = '开始结算进攻（' + pendingList.length + ' 场）';
      $('btnCommitAttacks').disabled = hasPending;

      $('btnEndAction').classList.toggle('hidden', !(stage === 'declare' && pendingList.length === 0));
      $('btnEndAction').disabled = hasPending;
    }

    if (st.phase === 'over') {
      const ob = $('overBox');
      ob.classList.remove('hidden');
      const sig = String(st.winner || '') + '|' + String(st.endScore) + '|' + String((st.log || []).length) + '|' + (S.isSpectator ? 'spec' : 'play');
      if (ob.dataset.done !== sig) {
        ob.dataset.done = sig;
        const names = { gov: '政府军胜利', reb: '反叛军胜利', draw: '平局' };
        let html = '<p class="win">' + esc(st.winner ? (names[st.winner] || '') : '') + '</p>';
        const resignLog = (st.log || []).slice(-3).find(e => e && e.cls === 'end' && /认输/.test(e.text));
        if (st.endScore != null) {
          html += '<p class="hint">反叛军终局得分：<strong>' + esc(st.endScore) + '</strong>（≤11 政府军胜 / 12-14 平 / ≥15 反叛军胜）</p>';
          html += renderScoreBreakdownHtml(st);
        } else if (resignLog) {
          html += '<p class="hint">' + esc(resignLog.text) + '</p>';
        } else if (st.winner === 'gov') {
          const luAlive = (st.units || []).some(u => u.loc && (u.generals || []).some(g => g.name === '卢载铉'));
          if (luAlive) html += '<p class="hint">第 6 回合结束，卢载铉仍在图上——政府军直接获胜（无需计分）。</p>';
        }
        html += '<p class="hint">' + (S.isSpectator ? '对局已结束，等待双方重新开始或点顶部「换阵营」入座。' : '点击顶部「新开一局」可以再来一局。') + '</p>';
        ob.innerHTML = html;
      }
    } else { $('overBox').classList.add('hidden'); delete $('overBox').dataset.done; }
  }

  function renderScoreBreakdownHtml(st) {
    let bd = null;
    try {
      bd = st.endScoreDetail || (EN.Game.restore(st).rebelScoreBreakdown());
    } catch (_) {
      return '';
    }
    if (!bd) return '';
    const fmt = n => (n > 0 ? '+' + n : String(n));
    const cls = n => (n > 0 ? 'pos' : n < 0 ? 'neg' : 'zero');
    const objList = bd.objectives.items.length
      ? bd.objectives.items.map(x => esc(x.name) + '(' + esc(x.hex) + ') +' + esc(x.vp)).join('、')
      : '无';
    const govUList = bd.govUnits.items.length
      ? bd.govUnits.items.map(x => esc(x.name) + '(' + esc(x.sizeName || D.sizeName(x.size)) + ') +' + esc(x.vp)).join('、')
      : '无';
    const govGList = bd.govGenerals.items.length
      ? bd.govGenerals.items.map(x => esc(x.name) + ' +' + esc(x.vp)).join('、')
      : '无';
    const rebUList = bd.rebUnits.items.length
      ? bd.rebUnits.items.map(x => esc(x.name) + '(' + esc(x.sizeName || D.sizeName(x.size)) + ') ' + esc(x.vp)).join('、')
      : '无';
    const rebGList = bd.rebGenerals.items.length
      ? bd.rebGenerals.items.map(x => esc(x.name) + ' ' + esc(x.vp)).join('、')
      : '无';
    const rows = [
      ['占领目标城市', objList, bd.objectives.sum],
      ['歼灭政府军单位', govUList, bd.govUnits.sum],
      ['歼灭政府军将领', govGList, bd.govGenerals.sum],
      ['反叛军阵亡单位', rebUList, bd.rebUnits.sum],
      ['反叛军阵亡将领', rebGList, bd.rebGenerals.sum],
    ];
    const parts = [bd.objectives.sum, bd.govUnits.sum, bd.govGenerals.sum, bd.rebUnits.sum, bd.rebGenerals.sum]
      .map((n, i) => (i === 0 ? String(n) : (n >= 0 ? '+ ' + n : '- ' + Math.abs(n))));
    return '<div class="score-breakdown" id="scoreBreakdown">'
      + '<div class="sb-head">反叛军得分明细</div>'
      + rows.map(([k, desc, sum]) =>
        '<div class="sb-row"><div class="sb-main"><span class="sb-key">' + esc(k) + '</span><span class="sb-sum ' + cls(sum) + '">' + esc(fmt(sum)) + '</span></div>'
        + '<div class="sb-desc">' + desc + '</div></div>'
      ).join('')
      + '<div class="sb-total"><span>合计：' + esc(parts.join(' ')) + '</span><strong>= ' + esc(bd.total) + ' 分</strong></div>'
      + '</div>';
  }

  function renderDeclaredList(st, declared, stage) {
    const el = $('declaredList');
    if (!declared.length) { el.classList.add('hidden'); el.innerHTML = ''; return; }
    el.classList.remove('hidden');
    const sh = shadow();
    el.innerHTML = declared.map((b, idx) => {
      const uCount = (b.units || []).length;
      const fromText = (b.froms || []).join('+') + ' → ' + b.to;
      const pv = b.preview ? (uCount + '单位 ' + b.preview.atk + ':' + b.preview.def + ' → ' + b.preview.col) : '';
      const cls = b.status === 'active' ? ' is-active' : b.status === 'done' ? ' is-done' : '';
      let right = '';
      if (stage === 'declare' && b.status === 'pending') {
        right = '<button class="declared-cancel" data-cancel-battle="' + esc(b.id) + '">撤销整场</button>';
      } else if (b.status === 'active') {
        right = '<span class="declared-badge active">结算中</span>';
      } else if (b.status === 'done') {
        const dieTxt = b.die ? ('🎲' + (b.inspired && b.rawDie != null ? b.rawDie + '→' + b.die : b.die) + ' ') : '';
        right = '<span class="declared-badge done">' + esc(dieTxt) + esc(b.result || '已完成') + '</span>';
      } else {
        right = '<span class="declared-badge pending">待结算</span>';
      }

      const chips = (b.units || []).map(uid => {
        const u = unitById(uid);
        const name = u ? (u.short || u.name) + '@' + u.loc : uid;
        const rmBtn = (stage === 'declare' && b.status === 'pending')
          ? '<button type="button" class="unit-chip-rm" data-rm-battle="' + esc(b.id) + '" data-rm-unit="' + esc(uid) + '" title="从该场合攻中移出">×</button>'
          : '';
        return '<span class="unit-chip">' + esc(name) + rmBtn + '</span>';
      }).join('');

      let joinAllBtn = '';
      if (stage === 'declare' && b.status === 'pending' && sh) {
        const avail = availableForTarget(sh, b.to);
        if (avail.length > 0) {
          joinAllBtn = '<button type="button" class="declared-join-all" data-join-all="' + esc(b.to) + '">＋拉入全部相邻友军（+' + avail.length + '）</button>';
        }
      }

      return '<div class="declared-item' + cls + '">'
        + '<div class="declared-top"><span class="declared-idx">#' + (idx + 1) + '</span>'
        + '<div class="declared-body"><div class="declared-title">' + esc(fromText) + (pv ? ' · ' + esc(pv) : '') + '</div></div>'
        + right + '</div>'
        + '<div class="declared-chips">' + chips + joinAllBtn + '</div>'
        + '</div>';
    }).join('');

    el.querySelectorAll('[data-cancel-battle]').forEach(btn => {
      btn.onclick = () => { sfx('cancel'); send({ type: 'cancelAttack', id: btn.dataset.cancelBattle }); };
    });
    el.querySelectorAll('[data-rm-unit]').forEach(btn => {
      btn.onclick = () => { sfx('cancel'); send({ type: 'removeAttackUnit', id: btn.dataset.rmBattle, unit: btn.dataset.rmUnit }); };
    });
    el.querySelectorAll('[data-join-all]').forEach(btn => {
      btn.onclick = () => {
        const to = btn.dataset.joinAll;
        const avail = availableForTarget(shadow(), to);
        if (!avail.length) return;
        sfx('place');
        send({ type: 'declareAttack', to: to, units: avail.map(u => u.id) });
      };
    });
  }

  // ================= 矢量地图渲染 & 拖拽交互 =================
  const MAP = SeoulMap;
  const HEX_GEO = { size: 78 };
  const COUNTER_SCALE = 1.72;
  const TERRAIN_NAMES = { plain: '平地', mountain: '山地', river: '河川（水面）', bridge: '桥梁格', obj: '目标城市' };
  function hexCenter(id) { return MAP.cells[id]; }
  function nearestHex(sx, sy) {
    let best = null, bestD = 84;
    for (const id in MAP.cells) {
      const c = MAP.cells[id];
      const d = Math.hypot(sx - c.x, sy - c.y);
      if (d < bestD) { bestD = d; best = id; }
    }
    return best;
  }
  function crossingNote(hex) {
    const river = [], bridges = [];
    for (const n of EN.neighbors(hex)) {
      const l = EN.link(hex, n);
      if (!l) river.push(n);
      else if (l !== EN.OPEN) bridges.push(n + '（' + l.name + '）');
    }
    return (bridges.length ? '经桥通往 ' + bridges.join('、') + '。' : '') + (river.length ? '与 ' + river.join('、') + ' 隔河/水面不通。' : '');
  }
  let boardBuilt = false, mapView = null;

  function buildBoard() {
    const svg = $('board');
    let html = '<g id="layerTerrain" pointer-events="none">' + SeoulMapArt.render() + '</g>';
    html += '<g id="layerCells" clip-path="url(#mapClip)">';
    for (const id in D.HEXES) {
      const { x, y } = hexCenter(id);
      const name = D.HEXES[id].name || TERRAIN_NAMES[D.HEXES[id].t];
      html += '<polygon id="hex-' + id + '" data-hex="' + id + '" class="hexcell" points="' + MAP.points(id) + '"><title>' + id + ' · 规则地形：' + esc(name) + '</title></polygon>';
      html += '<text class="map-coord" x="' + x + '" y="' + (y + 31) + '" text-anchor="middle">' + id + '</text>';
    }
    svg.innerHTML = html + '</g><g id="layerDyn"></g><g id="layerFx" pointer-events="none"></g>';
    $('mapLoading').classList.add('hidden');
    mapView = SeoulMapView.create(svg, $('mapViewport'), MAP, toast);
    wireBoardDragAndContext();
    boardBuilt = true;
  }

  /** 自由行动阶段统一拖拽：拖到青蓝格立即移动，拖到红框敌格立即发起/并入合攻；右键取消选中 */
  function wireBoardDragAndContext() {
    const vp = $('mapViewport');
    let drag = null;

    function clearDragFx() {
      const el = $('fxDrag');
      if (el && el.parentNode) el.parentNode.removeChild(el);
      document.querySelectorAll('#layerDyn .unit-dragging').forEach(n => n.classList.remove('unit-dragging'));
    }

    function renderDragOverlay(sx, sy) {
      const fx = $('layerFx');
      if (!fx || !drag || !S.state) return;
      let g = $('fxDrag');
      if (!g) {
        g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.id = 'fxDrag';
        fx.appendChild(g);
      }
      const u = unitById(drag.unitId);
      if (!u) return;
      let html = '';

      for (const id in drag.legal) {
        const isHover = drag.hoverKind === 'move' && id === drag.hoverHex;
        html += '<polygon class="highlight' + (isHover ? ' highlight-sel' : '') + '" points="' + MAP.points(id, .9) + '"' + (isHover ? '' : ' stroke-dasharray="7 5"') + '/>';
      }
      for (const t of drag.targets) {
        html += '<polygon class="highlight highlight-atk" points="' + MAP.points(t, .9) + '"/>';
      }

      if (drag.hoverKind === 'move' && drag.hoverHex && drag.legal[drag.hoverHex]) {
        const info = drag.legal[drag.hoverHex];
        const pathPts = [u.loc].concat(info.path || [drag.hoverHex]).map(h => hexCenter(h)).filter(Boolean);
        if (pathPts.length >= 2) {
          html += '<polyline class="fx-drag-path" points="' + pathPts.map(p => p.x.toFixed(1) + ',' + p.y.toFixed(1)).join(' ') + '"/>';
        }
        const c = hexCenter(drag.hoverHex);
        const used = u.mov - info.mp;
        const label = '消耗 ' + used + ' MP · 剩 ' + info.mp;
        const pw = label.length * 7.6 + 18;
        html += '<rect x="' + (c.x - pw / 2) + '" y="' + (c.y - 76) + '" width="' + pw + '" height="20" rx="10" fill="#1b2a36" stroke="#76d8f7" stroke-width="1.3"/>'
          + '<text x="' + c.x + '" y="' + (c.y - 62) + '" text-anchor="middle" font-size="11.5" font-weight="700" fill="#d9f5ff">' + esc(label) + '</text>';
      } else if (drag.hoverKind === 'attack' && drag.hoverHex) {
        html += arrowLine(u.loc, drag.hoverHex, 'preview', 'arrPreview');
        const sh = shadow();
        const res = previewMergedAttack(sh, S.state, [u.id], drag.hoverHex);
        const c = hexCenter(drag.hoverHex);
        const prefix = res.isMerge ? ('并入合攻(' + res.mergedCount + '单位) ') : '';
        const label = prefix + res.preview.atk + ':' + res.preview.def + ' → ' + res.preview.col;
        const pw = label.length * 7.6 + 18;
        html += '<rect x="' + (c.x - pw / 2) + '" y="' + (c.y - 76) + '" width="' + pw + '" height="20" rx="10" fill="#1b1a12" stroke="#ffe07d" stroke-width="1.4"/>'
          + '<text x="' + c.x + '" y="' + (c.y - 62) + '" text-anchor="middle" font-size="11.5" font-weight="800" fill="#ffd97a">' + esc(label) + '</text>';
      }

      html += '<g opacity=".82">' + unitCounter(u, sx, sy, 0.92, false, false, null, false, true) + '</g>';
      g.innerHTML = html;
    }

    vp.addEventListener('pointerdown', e => {
      S.suppressClickUntil = 0;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (drag) {
        try { if (vp.hasPointerCapture(drag.pointerId)) vp.releasePointerCapture(drag.pointerId); } catch (_) { }
        clearDragFx(); drag = null; return;
      }
      const unitEl = e.target.closest && e.target.closest('.unit-draggable');
      if (!unitEl || !S.state || !isActionPhase(S.state) || !isMyTurn(S.state) || (S.state.pending && S.state.pending.length)) return;
      if (S.mode === 'bombard' || combatStageOf(S.state) !== 'declare') return;
      const uid = unitEl.dataset.unit;
      const st = S.state, sh = shadow();
      const u = unitById(uid);
      if (!u || !sh) return;
      const declaredIds = declaredUnitSet(sh);
      const legal = (canFreelyMoveNow(st) && !declaredIds.has(u.id) && sh.canMove(u)) ? sh.legalMoves(uid) : {};
      const targets = unitAttackTargets(sh, u);
      if (!Object.keys(legal).length && !targets.length) return;
      drag = { pointerId: e.pointerId, unitId: uid, sx0: e.clientX, sy0: e.clientY, active: false, legal: legal, targets: targets, hoverHex: null, hoverKind: null, el: unitEl };
    });

    vp.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      if (!drag.active) {
        if (Math.hypot(e.clientX - drag.sx0, e.clientY - drag.sy0) < 8) return;
        drag.active = true;
        sfx('pick');
        if (drag.el) drag.el.classList.add('unit-dragging');
        try { vp.setPointerCapture(e.pointerId); } catch (_) { }
      }
      const pt = mapView.clientToSvg(e.clientX, e.clientY);
      const nh = nearestHex(pt.x, pt.y);
      if (nh && drag.targets.indexOf(nh) >= 0) {
        drag.hoverHex = nh; drag.hoverKind = 'attack';
      } else if (nh && drag.legal[nh] !== undefined) {
        drag.hoverHex = nh; drag.hoverKind = 'move';
      } else {
        drag.hoverHex = null; drag.hoverKind = null;
      }
      renderDragOverlay(pt.x, pt.y);
    });

    function endDrag(e) {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const cur = drag;
      drag = null;
      try { if (vp.hasPointerCapture(e.pointerId)) vp.releasePointerCapture(e.pointerId); } catch (_) { }
      clearDragFx();
      if (!cur.active) return;
      S.suppressClickUntil = Date.now() + 260;
      if (e.type === 'pointercancel' || !cur.hoverHex) {
        sfx('cancel');
        return;
      }
      const u = unitById(cur.unitId);
      if (!u) return;
      if (cur.hoverKind === 'move' && cur.legal[cur.hoverHex] !== undefined) {
        S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = [];
        sfx('place');
        send({ type: 'move', unit: cur.unitId, to: cur.hoverHex });
      } else if (cur.hoverKind === 'attack' && cur.targets.indexOf(cur.hoverHex) >= 0) {
        S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = [];
        sfx('place');
        send({ type: 'declareAttack', to: cur.hoverHex, units: [cur.unitId], froms: [u.loc] });
      }
    }

    vp.addEventListener('pointerup', endDrag);
    vp.addEventListener('pointercancel', endDrag);

    vp.addEventListener('contextmenu', e => {
      if (cancelSelection()) {
        e.preventDefault();
        toast('已取消当前选择');
      }
    });
  }

  function renderObjectives(st) {
    $('objectiveList').innerHTML = D.OBJECTIVES.map(id => {
      const side = st && st.occupant[id];
      return '<button class="objective-button" data-objective="' + id + '"><i class="objective-dot ' + (side || '') + '"></i>' + esc(D.HEXES[id].name) + '<span class="objective-code">' + id + '</span></button>';
    }).join('');
    $('objectiveList').querySelectorAll('button').forEach(button => {
      button.onclick = () => jumpToHex(button.dataset.objective);
    });
  }

  function inspectHex(hex) {
    S.inspectHex = hex;
    const h = D.HEXES[hex];
    if (!h) return;
    $('selPanel').classList.remove('is-empty');
    const us = S.state ? unitsAtS(hex) : [];
    $('selectedCoord').textContent = hex;
    let html = '<p class="selection-title">' + esc(h.name || hex + ' 格位') + '</p>';
    html += '<p class="terrain-note">规则地形：' + TERRAIN_NAMES[h.t] + (hex === 'H3' ? '（建在山体上，防御只翻倍一次）' : '') + (h.vp ? ' · ' + h.vp + ' 分目标' : '') + '</p>';
    const cn = crossingNote(hex);
    if (cn) html += '<p class="terrain-note">' + esc(cn) + '</p>';
    if (!us.length) html += '<p class="hint">' + (S.state ? '当前没有驻军。' : '地图预览中，加入对局后显示驻军。') + '</p>';
    const sh = S.state ? shadow() : null;
    const declaredIds = declaredUnitSet(sh);
    const canRebindPhase = !!(S.state && S.side && isMyTurn(S.state)
      && !(S.state.pending && S.state.pending.length)
      && !S.state.battle
      && (S.state.phase === 'activate' || (isActionPhase(S.state) && combatStageOf(S.state) === 'declare')));
    const myUnitsInHex = S.side ? us.filter(u => u.side === S.side) : [];
    const canRebindInHex = canRebindPhase && myUnitsInHex.length >= 2;
    for (const u of us) {
      const sideCls = u.side === 'gov' ? 'gov' : u.side === 'reb' ? 'reb' : '';
      html += '<div class="unit-detail"><span class="unit-token ' + sideCls + '">' + esc(u.size) + '</span><div><strong>' + esc(u.name) + '</strong><p>' + esc(sideName(u.side)) + ' · 战斗力 ' + esc(u.atk) + ' / 移动力 ' + esc(u.mov) + (u.weak ? ' · 弱攻击力' : '') + (u.artillery ? ' · 炮击距离 ' + esc(u.artillery) : '') + '</p>';
      const rebindTargets = (canRebindInHex && u.side === S.side && !declaredIds.has(u.id) && !u.attacked)
        ? myUnitsInHex.filter(x => x.id !== u.id && !declaredIds.has(x.id))
        : [];
      for (const g of u.generals || []) {
        const gText = '将领 ' + esc(g.name) + (g.mod ? ' +' + esc(g.mod) : g.fixed ? '（不可移动）' : '');
        if (rebindTargets.length && !g.fixed) {
          const btnsHtml = rebindTargets.map(rebindTarget => {
            const toLabel = rebindTarget.short || rebindTarget.name;
            return '<button type="button" class="btn rebind-btn" data-rebind-from="' + esc(u.id) + '" data-rebind-to="' + esc(rebindTarget.id) + '" data-rebind-gen="' + esc(g.name) + '">换绑给 ' + esc(toLabel) + '</button>';
          }).join('');
          html += '<div class="general-row"><p class="general-name">' + gText + '</p>' + btnsHtml + '</div>';
        } else {
          html += '<p class="general-name">' + gText + '</p>';
        }
      }
      let statusTxt = '未激活';
      if (S.activateSel.has(u.id)) statusTxt = '已选中，待确认激活';
      else if (declaredIds.has(u.id)) statusTxt = '待结算（已参战）';
      else if (u.activated) {
        if (u.attacked) statusTxt = '本回合已进攻';
        else if (isFixed(u)) statusTxt = '已激活（不可移动，可相邻进攻）';
        else if (u.moved) statusTxt = '已移动（仍可进攻）';
        else if (sh && sh.canMove(u)) statusTxt = '可移可攻';
        else statusTxt = '已激活';
      } else if (u.artillery && S.state && canBombardNow(S.state)) {
        statusTxt = '未激活（当前可点选炮击）';
      }
      html += '<p>' + statusTxt + '</p></div></div>';
    }
    $('selContent').innerHTML = html;
    $('selContent').querySelectorAll('[data-rebind-gen]').forEach(btn => {
      btn.onclick = () => {
        sfx('click');
        send({
          type: 'rebindGeneral',
          fromUnit: btn.dataset.rebindFrom,
          toUnit: btn.dataset.rebindTo,
          general: btn.dataset.rebindGen,
        });
      };
    });
  }

  function natoSymbol(x, y, size, color, sym) {
    const w = size, h = size * 0.52, x0 = x - w / 2, y0 = y - h / 2;
    let g = '<g stroke="' + color + '" stroke-width="1.1" fill="none" pointer-events="none">'
      + '<rect x="' + x0 + '" y="' + y0 + '" width="' + w + '" height="' + h + '"/>';
    const cross = '<line x1="' + x0 + '" y1="' + y0 + '" x2="' + (x0 + w) + '" y2="' + (y0 + h) + '"/><line x1="' + x0 + '" y1="' + (y0 + h) + '" x2="' + (x0 + w) + '" y2="' + y0 + '"/>';
    if (sym === 'hq' || sym === 'mp') g += '<text x="' + x + '" y="' + (y + 3.2) + '" text-anchor="middle" font-size="8" font-weight="700" fill="' + color + '" stroke="none">' + (sym === 'hq' ? 'HQ' : 'MP') + '</text>';
    else if (sym === 'arty') g += '<circle cx="' + x + '" cy="' + y + '" r="1.8" fill="' + color + '"/>';
    else if (sym === 'armor') g += '<rect x="' + (x0 + 3) + '" y="' + (y0 + 2) + '" width="' + (w - 6) + '" height="' + (h - 4) + '" rx="' + ((h - 4) / 2) + '"/>';
    else {
      g += cross;
      if (sym === 'mech') g += '<ellipse cx="' + x + '" cy="' + y + '" rx="' + (w * .32) + '" ry="' + (h * .3) + '"/>';
      if (sym === 'para') g += '<path d="M' + (x - 5) + ' ' + (y0 + h) + 'q2.5 -4 5 0q2.5 -4 5 0"/>';
    }
    return g + '</g>';
  }

  function stackLayout(i, n) {
    if (n <= 1) return { ox: 0, oy: 0, scale: 1 };
    if (n === 2) return i === 0 ? { ox: -31, oy: -8, scale: 0.88 } : { ox: 31, oy: 8, scale: 0.88 };
    if (n === 3) {
      const pos = [[-33, -15], [33, -15], [0, 22]];
      return { ox: pos[i][0], oy: pos[i][1], scale: 0.78 };
    }
    const cols = 2, col = i % cols, row = Math.floor(i / cols);
    return { ox: col === 0 ? -32 : 32, oy: -18 + row * 34, scale: 0.72 };
  }

  function estimateTextUnits(str) {
    let units = 0;
    for (const ch of String(str || '')) units += ch.charCodeAt(0) > 127 ? 1 : 0.62;
    return units;
  }

  function unitCounter(u, cx, cy, layoutScale, stacked, dim, declaredSet, draggable, isGhost, fixedCanAttack) {
    const CW = 37, CH = 40;
    const scale = layoutScale * COUNTER_SCALE;
    const name = u.short || u.name;
    const estUnits = estimateTextUnits(name);
    const nameFont = estUnits >= 4.1 ? 6.9 : (estUnits >= 3.6 ? 7.3 : (estUnits > 3.1 ? 7.8 : 8.2));
    const nameTrack = estUnits >= 3.6 ? '0' : '.3';
    const estWidth = estUnits * nameFont;
    const nameFit = estWidth > 30.5 ? ' textLength="30.5" lengthAdjust="spacingAndGlyphs"' : '';
    const fixed = isFixed(u);
    const isDeclared = !isGhost && declaredSet && declaredSet.has(u.id);
    const selected = !isGhost && (S.activateSel.has(u.id) || S.selUnit === u.id);
    const hasGlow = !isGhost && !!(S.state && S.state.phase !== 'lobby' && S.state.phase !== 'over' && u.activated && !u.attacked && (!fixed || fixedCanAttack));
    const spent = !isGhost && !!(S.state && S.state.phase !== 'lobby' && u.activated && u.attacked);
    const sideCls = u.side === 'gov' ? 'gov' : 'reb';
    let g = isGhost
      ? '<g class="unit-ghost unit-' + sideCls + '" aria-hidden="true" pointer-events="none" transform="translate(' + cx + ',' + cy + ') scale(' + scale + ')">'
      : '<g class="unit-g unit-' + sideCls + (dim ? ' unit-off' : '') + (hasGlow ? ' unit-activated-glow' : '') + (spent ? ' unit-spent' : '') + (selected ? ' unit-selected' : '') + (draggable ? ' unit-draggable' : '') + '" role="button" tabindex="0" aria-label="' + esc(u.name + '，' + u.loc + '，' + sideName(u.side)) + '" aria-pressed="' + selected + '"' + (hasGlow ? ' data-glow="1"' : '') + ' data-unit="' + esc(u.id) + '" transform="translate(' + cx + ',' + cy + ') scale(' + scale + ')">';
    g += '<title>' + esc(u.name + ' · ' + u.loc + ' · 战斗力 ' + u.atk + ' / 移动力 ' + u.mov) + '</title>';
    if (hasGlow) g += '<rect class="unit-glow-ring" x="' + (-CW / 2 - 2.4) + '" y="' + (-CH / 2 - 2.4) + '" width="' + (CW + 4.8) + '" height="' + (CH + 4.8) + '" rx="4.2"/>';
    g += '<rect x="' + (-CW / 2) + '" y="' + (-CH / 2) + '" width="' + CW + '" height="' + CH + '" rx="2" fill="url(#cntGrad' + sideCls + ')" stroke="' + (selected ? '#fff0a8' : isDeclared ? '#f5b84c' : hasGlow ? '#ffd859' : '#1c1a14') + '" stroke-width="' + (selected ? 2.4 : isDeclared ? 2 : hasGlow ? 1.7 : 1.2) + '"/>';
    g += '<rect x="' + (-CW / 2 + 2) + '" y="' + (-CH / 2 + 2) + '" width="' + (CW - 4) + '" height="' + (CH - 4) + '" rx="2" fill="none" stroke="#f1e9d8" stroke-width="0.9" opacity=".75"/>';
    g += '<text class="unit-label" text-anchor="middle" y="' + (-CH / 2 + 10.6) + '" font-size="' + nameFont + '" fill="#f6f0e2" font-weight="600" letter-spacing="' + nameTrack + '"' + nameFit + ' pointer-events="none">' + esc(name) + '</text>';
    g += natoSymbol(0, 0, 20, '#f1e9d8', u.sym);
    g += '<text text-anchor="middle" y="' + (CH / 2 - 4.2) + '" font-size="12.5" font-weight="800" fill="#ffffff" pointer-events="none">'
      + '<tspan text-anchor="end" x="-3">' + esc(u.atk) + '</tspan>'
      + '<tspan text-anchor="middle" x="1.5">-</tspan>'
      + '<tspan text-anchor="start" x="6">' + esc(u.mov) + '</tspan></text>';
    if (u.weak) g += '<rect x="' + (-CW / 2 + 4) + '" y="' + (CH / 2 - 15) + '" width="12" height="13" fill="none" stroke="#ffd97a" stroke-width="1.2" rx="2" pointer-events="none"/>';
    const status = selected ? '选中'
      : isDeclared ? '待战'
      : fixed ? ((S.state && S.state.phase !== 'lobby' && u.activated) ? (u.attacked ? '已攻' : '固·活') : '固定')
      : (S.state && S.state.phase !== 'lobby' && u.activated) ? (u.attacked ? '已攻' : u.moved ? '已动' : '激活') : '';
    if (status) {
      const bg = selected ? '#fff0a8' : isDeclared ? '#fde2a8' : '#f2eee3';
      g += '<rect x="-15" y="20" width="30" height="9" rx="1" fill="' + bg + '"/><text x="0" y="26.8" text-anchor="middle" font-size="6.6" font-weight="700" fill="#273b46" pointer-events="none">' + status + '</text>';
    }
    if (selected) g += '<circle cx="17" cy="-18" r="5" fill="#fff0a8" stroke="#5a4922" stroke-width=".6"/><path d="M14 -18 l2 2 4 -5" fill="none" stroke="#423b26" stroke-width="1.3"/>';
    g += '</g>';
    return g;
  }

  function generalTag(u, cx, cy, layoutScale, stackIdx, stackGenCount) {
    const label = u.generals.map(x => '★' + x.name + (x.mod ? '+' + x.mod : '')).join(' ');
    const pw = Math.max(36, estimateTextUnits(label) * 8.4 + 10), ph = 13.5;
    const shiftX = stackGenCount > 1 ? (stackIdx === 0 ? -10 : 10) : 0;
    const y = stackGenCount > 1
      ? (-20 * layoutScale - ph - (stackIdx === 0 ? 6 : 1))
      : (-20 * layoutScale - ph - 1.5);
    const x = -pw / 2 + shiftX;
    return '<g class="general-tag" transform="translate(' + cx + ',' + cy + ') scale(' + COUNTER_SCALE + ')" pointer-events="none">'
      + '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + pw.toFixed(1) + '" height="' + ph + '" rx="3" fill="#221d10" stroke="#c9a86a" stroke-width="1.1"/>'
      + '<text x="' + (x + pw / 2).toFixed(1) + '" y="' + (y + 10).toFixed(1) + '" text-anchor="middle" font-size="8.2" font-weight="700" fill="#ffd97a">' + esc(label) + '</text>'
      + '</g>';
  }

  function arrowLine(fromHex, toHex, cls, markerId) {
    const a = hexCenter(fromHex), b = hexCenter(toHex);
    if (!a || !b) return '';
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
    const sx = a.x + dx / len * 28, sy = a.y + dy / len * 28;
    const ex = b.x - dx / len * 38, ey = b.y - dy / len * 38;
    return '<line class="attack-arrow ' + cls + '" x1="' + sx.toFixed(1) + '" y1="' + sy.toFixed(1) + '" x2="' + ex.toFixed(1) + '" y2="' + ey.toFixed(1) + '" marker-end="url(#' + markerId + ')"/>';
  }

  function renderBoard(st) {
    if (!boardBuilt) buildBoard();
    const activeUnitId = document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute('data-unit');
    const dyn = document.getElementById('layerDyn');
    const g = HEX_GEO;
    if (!st) {
      dyn.innerHTML = S.inspectHex ? '<polygon class="inspect-highlight" points="' + MAP.points(S.inspectHex, .9) + '"/>' : '';
      if (S.inspectHex) inspectHex(S.inspectHex);
      bindBoardEvents(null);
      return;
    }
    const sh = shadow();
    const declaredSet = declaredUnitSet(sh);
    const my = isMyTurn(st);
    const hasPending = !!(st.pending && st.pending.length);
    const allowFreeMove = canFreelyMoveNow(st);

    let html = '<defs>'
      + '<linearGradient id="cntGradgov" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a05a62"/><stop offset="1" stop-color="#7e3f48"/></linearGradient>'
      + '<linearGradient id="cntGradreb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#58714c"/><stop offset="1" stop-color="#3f5436"/></linearGradient>'
      + '<marker id="arrGold" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,1 L9,5 L0,9 z" fill="#e0a63a"/></marker>'
      + '<marker id="arrPreview" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,1 L9,5 L0,9 z" fill="#ffd86b"/></marker>'
      + '<marker id="arrRed" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto"><path d="M0,1 L9,5 L0,9 z" fill="#cf342e"/></marker>'
      + '<marker id="arrGray" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,1 L9,5 L0,9 z" fill="#6f7c85"/></marker>'
      + '</defs>';

    for (const id in D.HEXES) {
      const h = D.HEXES[id];
      if (h.t === 'obj' && st.occupant[id]) {
        const col = st.occupant[id] === 'gov' ? '#c25b52' : '#7fae6e';
        html += '<polygon points="' + MAP.points(id, .88) + '" fill="none" stroke="' + col + '" stroke-width="2.2" stroke-dasharray="8 4.5" pointer-events="none"/>';
      }
    }

    function hl(id, cls, dash) {
      if (!MAP.cells[id]) return '';
      return '<polygon class="' + cls + '" points="' + MAP.points(id, .9) + '"' + (dash ? ' stroke-dasharray="7 5"' : '') + '/>';
    }
    if (S.inspectHex) html += hl(S.inspectHex, 'inspect-highlight');
    for (const id of S.activateSel) {
      const u = st.units.find(unit => unit.id === id);
      if (u && u.loc) html += hl(u.loc, 'highlight highlight-sel');
    }

    // 自由行动阶段：选中单位同时展示青蓝可达移动格 + 橙红炮击格 + 红色可攻敌格
    if (S.selUnit) {
      const u = st.units.find(x => x.id === S.selUnit);
      if (u && u.loc) html += hl(u.loc, 'highlight highlight-sel');
      if (S.legal[S.selUnit]) {
        for (const id in S.legal[S.selUnit]) html += hl(id, 'highlight', true);
      }
      for (const bHex of S.selBombardTargets) {
        if (MAP.cells[bHex]) html += '<polygon class="highlight highlight-bombard" data-bombard-target="' + bHex + '" points="' + MAP.points(bHex, .9) + '"/>';
      }
      for (const t of S.selAttackTargets) {
        if (S.selBombardTargets.indexOf(t) >= 0) continue;
        html += hl(t, 'highlight highlight-atk');
      }
    }

    const pend = st.pending && st.pending[0];
    if (pend) {
      const pd = pend.data || {};
      if (pend.type === 'bindGeneral' && pd.hex) html += hl(pd.hex, 'highlight highlight-focus', true);
      if (pend.type === 'lujbenDest') {
        html += hl('G5', 'highlight highlight-sel');
        for (const o of pend.options || []) if (D.HEXES[o.v]) html += hl(o.v, 'highlight highlight-pass', true);
      }
      if (pend.type === 'retreat') {
        const ru = pd.unit && st.units.find(x => x.id === pd.unit);
        if (ru && ru.loc) html += hl(ru.loc, 'highlight highlight-sel');
        for (const o of pend.options || []) {
          if (!D.HEXES[o.v]) continue;
          const isPass = /满堆叠|再退/.test(o.label || '');
          const isZoc = /敌控区/.test(o.label || '');
          html += hl(o.v, isZoc ? 'highlight highlight-warn' : isPass ? 'highlight highlight-pass' : 'highlight', true);
        }
      }
      if (pend.type === 'advance' && pd.to) html += hl(pd.to, 'highlight highlight-focus', true);
      if (pend.type === 'trim' && pd.hex) html += hl(pd.hex, 'highlight highlight-warn');
      if (pend.type === 'escape') {
        for (const o of pend.options || []) {
          const eu = st.units.find(x => x.id === o.v);
          if (eu && eu.loc) html += hl(eu.loc, 'highlight highlight-focus', true);
        }
      }
      if (pend.type === 'roll') {
        if (pd.to && D.HEXES[pd.to]) html += hl(pd.to, 'highlight highlight-atk');
        if (Array.isArray(pd.froms)) for (const f of pd.froms) html += hl(f, 'highlight highlight-sel');
        if (pd.from && D.HEXES[pd.from]) {
          html += hl(pd.from, 'highlight highlight-sel');
          if (pd.to && D.HEXES[pd.to]) html += arrowLine(pd.from, pd.to, 'active', 'arrRed');
        }
        if (pd.hex && D.HEXES[pd.hex]) html += hl(pd.hex, 'highlight highlight-focus');
        if (pd.entry && D.HEXES[pd.entry]) html += hl(pd.entry, 'highlight highlight-focus');
      }
    }

    if (S.mode === 'bombard' && S.side === 'gov') {
      const arty = st.units.find(u => u.artillery && u.loc);
      if (arty) {
        html += hl(arty.loc, 'highlight highlight-sel');
        for (const id in D.HEXES) {
          if (id === 'F1') continue;
          if (EN.hexDistance(arty.loc, id) <= arty.artillery && unitsAtS(id, 'reb').length) {
            html += '<polygon class="highlight highlight-bombard" data-bombard-target="' + id + '" points="' + MAP.points(id, .9) + '"/>';
          }
        }
      }
    }

    const byHex = {};
    for (const u of st.units) if (u.loc) (byHex[u.loc] = byHex[u.loc] || []).push(u);
    const tags = [];
    for (const hex in byHex) {
      const us = byHex[hex];
      const { x, y } = hexCenter(hex);
      const genUnits = us.filter(u => u.generals && u.generals.length);
      let genIdx = 0;
      us.forEach((u, i) => {
        const lay = stackLayout(i, us.length);
        const canDirectBomb = !!(u.artillery && bombardTargetsFor(st, u).length > 0);
        const dim = isActionPhase(st) && u.side === st.activeSide && !u.activated && !canDirectBomb;
        const atkTargetsNow = (isActionPhase(st) && combatStageOf(st) === 'declare' && u.side === st.activeSide) ? unitAttackTargets(sh, u) : [];
        const fixedCanAttack = isFixed(u) && atkTargetsNow.length > 0;
        const canDrag = my && !hasPending && isActionPhase(st) && combatStageOf(st) === 'declare' && S.mode !== 'bombard' && u.side === S.side && (
          (allowFreeMove && !declaredSet.has(u.id) && sh.canMove(u)) || atkTargetsNow.length > 0
        );
        html += unitCounter(u, x + lay.ox, y + lay.oy + 7, lay.scale, us.length > 1, dim, declaredSet, canDrag, false, fixedCanAttack);
        if (u.generals && u.generals.length) {
          tags.push({ u: u, x: x + lay.ox, y: y + lay.oy + 7, scale: lay.scale, genIdx: genIdx++, genCount: genUnits.length });
        }
      });
      if (us.length >= 2) {
        html += '<text class="stack-badge" text-anchor="middle" x="' + (x + 58) + '" y="' + (y - 36) + '">×' + us.length + '</text>';
      }
    }

    // 合并后的合攻战术箭头与汇总战力比徽章（例如「4单位 6:2 → 3:1」）
    let overlayBadges = '';
    const declared = activeDeclaredBattles(st);
    const badgeCountByHex = {};
    if (isActionPhase(st) && declared.length) {
      declared.forEach((b, idx) => {
        const cls = b.status === 'active' ? 'active' : b.status === 'done' ? 'done' : 'pending';
        const mk = b.status === 'active' ? 'arrRed' : b.status === 'done' ? 'arrGray' : 'arrGold';
        for (const f of (b.froms || [])) html += arrowLine(f, b.to, cls, mk);
        if (b.status === 'active') html += hl(b.to, 'highlight highlight-atk');
        const c = hexCenter(b.to);
        if (c) {
          const stack = badgeCountByHex[b.to] || 0;
          badgeCountByHex[b.to] = stack + 1;
          const cnt = (b.units || []).length;
          const pvStr = b.preview ? ((cnt > 1 ? cnt + '单位 ' : '') + b.preview.atk + ':' + b.preview.def + ' → ' + b.preview.col) : '进攻';
          const dieLabel = b.die ? ('🎲' + (b.inspired && b.rawDie != null ? b.rawDie + '→' + b.die : b.die) + ' ') : '';
          const label = '#' + (idx + 1) + ' ' + (b.status === 'done' && b.result ? dieLabel + b.result : pvStr);
          const pw = label.length * 7.5 + 18;
          const by = c.y - g.size + 2 - stack * 21;
          const fill = b.status === 'active' ? '#9e2621' : b.status === 'done' ? '#49565e' : '#1b1a12';
          const stroke = b.status === 'active' ? '#ffd5c8' : '#c9a86a';
          overlayBadges += '<g pointer-events="none">'
            + '<rect x="' + (c.x - pw / 2).toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + pw.toFixed(1) + '" height="19" rx="9.5" fill="' + fill + '" stroke="' + stroke + '" stroke-width="1.3"/>'
            + '<text text-anchor="middle" x="' + c.x + '" y="' + (by + 13.5).toFixed(1) + '" font-size="11" font-weight="800" fill="#ffd97a">' + esc(label) + '</text>'
            + '</g>';
        }
      });
    }

    // 选中单位时展示预估进攻/并入合攻的箭头与战力比
    if (S.selUnit && S.selAttackTargets.length) {
      const selU = unitById(S.selUnit);
      if (selU && selU.loc) {
        for (const t of S.selAttackTargets) {
          if (S.selBombardTargets.indexOf(t) >= 0) continue;
          html += arrowLine(selU.loc, t, 'preview', 'arrPreview');
          const res = previewMergedAttack(sh, st, [selU.id], t);
          const c = hexCenter(t);
          const stack = badgeCountByHex[t] || 0;
          const label = (res.isMerge ? '＋并入 ' : '') + res.preview.atk + ':' + res.preview.def + ' → ' + res.preview.col;
          const pw = label.length * 7.4 + 16;
          const by = c.y - g.size + 2 - stack * 21;
          overlayBadges += '<g pointer-events="none">'
            + '<rect x="' + (c.x - pw / 2).toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + pw.toFixed(1) + '" height="19" rx="9.5" fill="#1b1a12" stroke="#ffe07d" stroke-width="1.4"/>'
            + '<text text-anchor="middle" x="' + c.x + '" y="' + (by + 13.5).toFixed(1) + '" font-size="11.5" font-weight="800" fill="#ffd97a">' + esc(label) + '</text>'
            + '</g>';
        }
      }
    }

    for (const t of tags) html += generalTag(t.u, t.x, t.y, t.scale, t.genIdx, t.genCount);
    html += overlayBadges;
    dyn.innerHTML = html;
    if (S.inspectHex) inspectHex(S.inspectHex);
    bindBoardEvents(st);
    if (activeUnitId) {
      const same = findUnitEl(activeUnitId);
      if (same && same.focus) try { same.focus({ preventScroll: true }); } catch (_) { }
    }
  }

  function bindBoardEvents(st) {
    const svg = $('board');
    function choose(hex, unitId) {
      if (Date.now() < S.suppressClickUntil) return;
      inspectHex(hex);
      const handled = st ? onHexClick(hex, st, unitId) : false;
      if (!handled) renderBoard(S.state);
    }
    svg.querySelectorAll('[data-hex]').forEach(el => {
      el.onclick = () => choose(el.dataset.hex);
      el.onmouseenter = () => {
        const hh = $('hoverHex');
        if (hh) hh.textContent = el.dataset.hex + ' · ' + TERRAIN_NAMES[D.HEXES[el.dataset.hex].t];
      };
      el.onmouseleave = () => {
        const hh = $('hoverHex');
        if (hh) hh.textContent = '矢量重绘';
      };
    });
    svg.querySelectorAll('[data-unit]').forEach(el => {
      const act = () => {
        const unit = S.state && S.state.units.find(u => u.id === el.dataset.unit);
        if (unit && unit.loc) choose(unit.loc, unit.id);
      };
      el.onclick = ev => { ev.stopPropagation(); act(); };
      el.onkeydown = ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); act(); } };
    });
  }

  function onHexClick(hex, st, unitId) {
    if (!S.side || st.phase === 'over' || st.phase === 'lobby') return false;
    const pend = st.pending && st.pending[0];
    if (pend) {
      if (pend.side === S.side && (pend.type === 'retreat' || pend.type === 'lujbenDest')) {
        const match = (pend.options || []).find(o => o.v === hex);
        if (match) {
          sfx('place');
          send({ type: 'resolve', id: pend.id, choice: match.v });
          return false;
        }
      }
      return false;
    }
    const my = isMyTurn(st);
    if (st.phase === 'bid' || st.phase === 'reinforce' || !my) return false;

    if (S.mode === 'bombard') {
      const arty = st.units.find(u => u.artillery && u.loc && u.side === 'gov');
      if (arty && hex === arty.loc) {
        cancelSelection();
        return true;
      }
      if (hex === 'F1') { sfx('cancel'); toast('青瓦台格不可炮击', true); return true; }
      const validTargets = arty ? bombardTargetsFor(st, arty) : [];
      if (validTargets.indexOf(hex) < 0) {
        sfx('cancel');
        toast(validTargets.length ? '请点击 3 格内橙红高亮的反叛军格炮击（右键退出）' : '金浦野炮 3 格内暂无可炮击的反叛军（青瓦台除外）', true);
        return true;
      }
      sfx('click');
      send({ type: 'bombard', target: hex });
      S.mode = null;
      S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = [];
      renderBoxes(st);
      renderHud(st);
      renderBoard(st);
      return true;
    }

    if (st.phase === 'activate') {
      const us = unitsAtS(hex, S.side).filter(unit => !unit.activated);
      if (!us.length) {
        if (unitsAtS(hex, S.side).length) toast('该单位已激活');
        return false;
      }
      const u = (unitId && us.find(unit => unit.id === unitId)) || us.find(unit => !S.activateSel.has(unit.id)) || us[0];
      if (S.activateSel.has(u.id)) { S.activateSel.delete(u.id); sfx('cancel'); }
      else { S.activateSel.add(u.id); sfx('pick'); }
      renderBoxes(st);
      renderHud(st);
      renderBoard(st);
      return true;
    }

    // 自由行动阶段（移动 + 自动合攻无缝合一）
    if (isActionPhase(st)) {
      if (combatStageOf(st) !== 'declare') return false;
      const sh = shadow();
      const allowMove = canFreelyMoveNow(st);

      // 1) 若已选中某个己方单位：点橙红炮击格 → 炮击；点红框敌格 → 宣告/自动并入合攻；点青蓝可达格 → 移动
      if (S.selUnit) {
        if (S.selBombardTargets.indexOf(hex) >= 0) {
          sfx('click');
          send({ type: 'bombard', target: hex });
          S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = []; S.mode = null;
          renderBoxes(st); renderHud(st); renderBoard(st);
          return true;
        }
        if (hex === 'F1' && S.selBombardTargets.length > 0 && S.selAttackTargets.indexOf(hex) < 0 && unitsAtS('F1', 'reb').length) {
          sfx('cancel');
          toast('青瓦台格不可炮击', true);
          return true;
        }
        if (S.selAttackTargets.indexOf(hex) >= 0) {
          const su = unitById(S.selUnit);
          if (su && su.loc) {
            sfx('place');
            send({ type: 'declareAttack', to: hex, units: [su.id], froms: [su.loc] });
            S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = [];
            renderBoxes(st); renderHud(st); renderBoard(st);
            return true;
          }
        }
        const legal = S.legal[S.selUnit];
        if (allowMove && legal && legal[hex] !== undefined) {
          sfx('place');
          send({ type: 'move', unit: S.selUnit, to: hex });
          S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = [];
          renderBoxes(st); renderHud(st); renderBoard(st);
          return true;
        }
      }

      // 2) 选择该格内可行动（可移、可攻或可炮击）的己方单位
      const mine = unitsAtS(hex, S.side);
      const declaredIds = declaredUnitSet(sh);
      const actionable = mine.filter(u =>
        (allowMove && !declaredIds.has(u.id) && sh.canMove(u))
        || unitAttackTargets(sh, u).length > 0
        || bombardTargetsFor(st, u).length > 0
      );
      if (!actionable.length) {
        if (mine.length) {
          if (mine.every(u => declaredIds.has(u.id))) toast('该单位已在待结算进攻宣告中，请先移出或结算');
          else if (mine.every(u => u.attacked)) toast('该单位本回合已经进攻过（进攻后不可再移动）');
          else if (mine.every(u => isFixed(u) && u.activated)) toast('卢载铉所在单位不可移动，且相邻无敌军可进攻');
          else if (mine.every(u => isFixed(u) && !u.activated)) toast('卢载铉所在单位本回合未激活（且不可移动）');
          else if (mine.some(u => u.artillery && canBombardNow(st)) && mine.every(u => !u.activated)) toast('金浦野炮 3 格内暂无可炮击的反叛军（青瓦台除外）');
          else if (mine.every(u => u.activated && u.moved)) toast('该单位本回合已移动，且相邻无敌军可进攻');
          else if (mine.every(u => !u.activated)) toast('该单位本回合未激活');
          sfx('cancel');
        }
        S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = [];
        renderBoxes(st); renderHud(st); renderBoard(st);
        return true;
      }

      let pickId = actionable[0].id;
      if (unitId && actionable.some(u => u.id === unitId)) {
        // 再次点击当前已选单位 -> 取消选中
        if (S.selUnit === unitId && actionable.length === 1) {
          cancelSelection();
          return true;
        }
        pickId = unitId;
      } else if (S.selUnit && actionable.length > 1 && actionable.some(u => u.id === S.selUnit)) {
        const idx = actionable.findIndex(u => u.id === S.selUnit);
        pickId = actionable[(idx + 1) % actionable.length].id;
      }
      selectActionUnit(st, pickId);
      sfx('pick');
      renderBoxes(st);
      renderHud(st);
      renderBoard(st);
      return true;
    }
    return false;
  }

  // ---------- 待定决策（位于右侧 #rightDock，0 遮挡地图） ----------
  const PENDING_LABELS = {
    bindGeneral: '开局将领绑定',
    lujbenDest: '陆本撤离选格',
    retreat: '单位撤退',
    retreatFirst: '优先撤退顺序',
    ezocRemove: '敌控区损兵',
    remove: '战斗损失',
    escape: '将领逃脱',
    advance: '战后挺进',
    trim: '堆叠超限',
  };
  function pendingSubHint(p) {
    switch (p.type) {
      case 'bindGeneral': return '反叛军开局可自由将全斗焕、卢泰愚绑定到 F2 的任一单位（可同绑同一单位）。';
      case 'lujbenDest': return 'H3（首警司）不可用，请点击下方按钮或左侧地图高亮格，选择陆军本部直属（尹诚敏）的备选撤离位置。';
      case 'retreat': return '点击按钮或直接点击地图高亮格撤退。蓝框表示穿过已满堆叠友军格并需继续再退 1 格。';
      case 'retreatFirst': return '安全撤退位有限，请先决定哪个单位优先撤入安全格。';
      case 'ezocRemove': return '2 单位堆叠撤入敌方控制区时，由防守方自选移除 1 个单位。';
      case 'advance': return '战后挺进无视敌方控制区，可选择挺进参战单位或留在原格。';
      default: return '';
    }
  }
  function optionButtonClass(p, o) {
    if (o.v === '__no') return 'btn opt-muted';
    if (o.v === '__die' || /敌控区|被歼/.test(o.label || '')) return 'btn opt-danger';
    if (/满堆叠|再退/.test(o.label || '')) return 'btn opt-pass';
    return 'btn';
  }
  function renderPending(st) {
    const box = $('pendingBox');
    const p = st.pending && st.pending[0];
    if (!p || p.type === 'roll') {
      box.classList.add('hidden');
      box.innerHTML = '';
      S.lastPendingId = null;
      syncRightDock(false);
      return;
    }
    const isNew = S.lastPendingId !== p.id;
    S.lastPendingId = p.id;
    box.classList.remove('hidden');
    const badgeCls = p.side === 'gov' ? 'gov' : p.side === 'reb' ? 'reb' : '';
    const badgeTxt = PENDING_LABELS[p.type] || '待定决策';
    const sub = pendingSubHint(p);

    let html = '<div class="pending-head"><div class="pending-title-wrap">'
      + '<span class="pending-badge ' + badgeCls + '">' + esc(badgeTxt) + ' · ' + esc(sideName(p.side)) + '</span>'
      + '<div class="pt">' + esc(p.prompt) + '</div></div></div>';
    if (sub) html += '<div class="pending-sub">' + esc(sub) + '</div>';
    if (p.side !== S.side) {
      html += '<div class="opts hint">等待 ' + esc(sideName(p.side)) + ' 选择…</div>';
      box.innerHTML = html;
    } else {
      html += '<div class="opts">'
        + (p.options || []).map((o, i) => '<button class="' + optionButtonClass(p, o) + '" data-i="' + i + '">' + esc(o.label) + '</button>').join('')
        + '</div>';
      box.innerHTML = html;
      box.querySelectorAll('.opts button').forEach(b => {
        b.onclick = () => { sfx('place'); send({ type: 'resolve', id: p.id, choice: p.options[Number(b.dataset.i)].v }); };
      });
    }
    syncRightDock(isNew);
  }

  // ---------- 战报（始终滚至最新 + 坐标可点击定位 + 防 XSS） ----------
  function renderLog(st) {
    const el = $('log');
    const list = Array.isArray(st.log) ? st.log : [];
    const first = list.length ? list[0] : null;
    const headSig = first ? [first.turn, first.who, first.cls, first.text].join('\x1f') : '';
    if (list.length < S.logCount || (S.logCount > 0 && headSig !== S.logHeadSig)) {
      el.innerHTML = '';
      S.logCount = 0;
      S.logHeadSig = '';
    }
    if (list.length > S.logCount) {
      const frag = [];
      for (let i = S.logCount; i < list.length; i++) {
        const e = list[i];
        const bodyHtml = e.cls === 'chat' ? esc(e.text) : linkifyHexes(esc(e.text));
        frag.push('<p class="' + esc(e.cls || '') + '"><span class="lt">T' + esc(e.turn) + '</span><b>[' + esc(e.who) + ']</b> ' + bodyHtml + '</p>');
      }
      el.insertAdjacentHTML('beforeend', frag.join(''));
      S.logCount = list.length;
      S.logHeadSig = headSig;
      scrollLogToBottom();
    } else if (!list.length) {
      S.logHeadSig = '';
    }
  }

  // ---------- 增援与将领 ----------
  function renderReinf(st) {
    const el = $('reinfList');
    const upcoming = st.units.filter(u => !u.loc && !u.dead && u.arrival !== 'S');
    const gname = g => '★' + esc(g.name) + (g.mod ? '+' + esc(g.mod) : '');
    let html = '';
    if (upcoming.length) {
      html += '<div class="hint" style="margin-bottom:2px">待登场（回合·格）</div>';
      for (const u of upcoming) html += '<div class="' + (u.side === 'gov' ? 'rv' : 'rg') + '">' + esc(u.name) + ' ' + esc(u.atk) + '-' + esc(u.mov) + ' · 第' + esc(u.arrival) + '回合 @' + esc(u.entry) + '</div>';
    }
    html += '<div class="hint" style="margin:6px 0 2px">在图将领</div>';
    for (const side of ['reb', 'gov']) for (const u of st.units.filter(x => x.loc && x.side === side)) {
      for (const g of u.generals || []) html += '<div class="' + (side === 'gov' ? 'rv' : 'rg') + '">' + gname(g) + ' → ' + esc(u.name) + ' @' + esc(u.loc) + '</div>';
    }
    const out = [].concat(st.vp.rebGeneralsKilled.map(n => ['rg', n]), st.vp.govGeneralsKilled.map(n => ['rv', n]));
    if (out.length) {
      html += '<div class="hint" style="margin:6px 0 2px">已出局</div>';
      for (const [cls, n] of out) html += '<div class="' + cls + ' dead">★' + esc(n) + '</div>';
    }
    el.innerHTML = html || '<div class="hint">—</div>';
  }

  // ================= 选阵营 / 初始化 =================
  function confirmActivateAction() {
    const ids = [...S.activateSel];
    sfx('click');
    send({ type: 'activate', units: ids }).then(ok => {
      if (ok) S.activateSel.clear();
      else if (S.state) { renderBoxes(S.state); renderHud(S.state); renderBoard(S.state); }
    });
  }
  function skipActivateAction() {
    sfx('click');
    send({ type: 'activate', units: [] }).then(ok => {
      if (ok) S.activateSel.clear();
    });
  }

  function wireLobby() {
    async function sit(side) {
      const name = $('nameInput').value.trim();
      const error = $('lobbyError');
      error.classList.add('hidden');
      const btns = ['seatGov', 'seatReb', 'seatSpec'].map($);
      btns.forEach(b => b.disabled = true);
      try {
        sfx('click');
        const r = await api('join', { side: side, name: name });
        resetDiceUI();
        clearFxLayer();
        clearTransientSelections();
        inflightNoDup.clear();
        S.inflightCount = 0; S.actionLock = false; S.switchingSide = false;
        S.name = name; S.token = r.token;
        S.side = (r.side === 'gov' || r.side === 'reb') ? r.side : null;
        S.isSpectator = !S.side;
        S.logCount = 0; S.logHeadSig = ''; S.seenRollId = null; S.seenEventId = null; S.lastEnemyHex = null;
        S.phaseKey = null; S.lastPendingId = null;
        const overBox = $('overBox'); if (overBox) { overBox.classList.add('hidden'); delete overBox.dataset.done; }
        $('log').innerHTML = '';
        saveIdentity();
        $('phaseBanner').textContent = '正在连接对局…';
        connect();
      } catch (e) {
        sfx('cancel');
        error.textContent = e.message;
        error.classList.remove('hidden');
        await refreshSeats();
      } finally {
        $('seatSpec').disabled = false;
        applySeatButtons();
      }
    }
    $('seatGov').onclick = () => sit('gov');
    $('seatReb').onclick = () => sit('reb');
    $('seatSpec').onclick = () => sit('spectator');

    function switchLobbySide(targetSide) {
      if (S.switchingSide || !S.token || S.side === targetSide) return;
      S.switchingSide = true;
      sfx('click');
      api('side', { token: S.token, side: targetSide, name: S.name })
        .then(r => {
          if (r && r.token) S.token = r.token;
          S.side = targetSide; S.isSpectator = false;
          clearTransientSelections();
          S.lastEnemyHex = null; S.phaseKey = null;
          saveIdentity();
          connect();
        })
        .catch(e => { sfx('cancel'); toast(e.message, true); })
        .finally(() => { S.switchingSide = false; });
    }
    $('pickGov').onclick = () => switchLobbySide('gov');
    $('pickReb').onclick = () => switchLobbySide('reb');
    $('btnReady').onclick = () => { sfx('click'); send({ type: 'ready' }); };
    const sendLobbyOptions = () => {
      if (S.isSpectator || !S.side || !S.state || S.state.phase !== 'lobby') return;
      sfx('click');
      send({
        type: 'setOptions',
        govLowRes: !!($('optGovLowRes') && $('optGovLowRes').checked),
        preCombatInspire: !!($('optPreCombatInspire') && $('optPreCombatInspire').checked),
      });
    };
    if ($('optGovLowRes')) $('optGovLowRes').onchange = sendLobbyOptions;
    if ($('optPreCombatInspire')) $('optPreCombatInspire').onchange = sendLobbyOptions;
    $('btnLobby').onclick = () => {
      if (S.state && S.side && !['lobby', 'over'].includes(S.state.phase) && !confirm('离开后你的座位会空出来（对局保留），之后可以重新入座接管。确定吗？')) return;
      sfx('click');
      clearIdentity(); showLobby();
    };
    $('btnReset').onclick = () => {
      if (!confirm('确定清空当前对局、重新开始吗？双方都要重新准备。')) return;
      sfx('click');
      api('reset', { token: S.token }).then(() => {
        resetDiceUI();
        clearFxLayer();
        clearTransientSelections();
        inflightNoDup.clear();
        S.logCount = 0; S.logHeadSig = '';
        S.seenRollId = null; S.seenEventId = null;
        S.lastEnemyHex = null; S.phaseKey = null; S.lastPendingId = null;
        $('log').innerHTML = '';
        const overBox = $('overBox');
        if (overBox) { overBox.classList.add('hidden'); delete overBox.dataset.done; overBox.innerHTML = ''; }
        S.pollV = null;
        pollNow();
      }).catch(e => { sfx('cancel'); toast(e.message, true); });
    };
  }

  function wireGameButtons() {
    document.querySelectorAll('.bid-btns .btn').forEach(b => {
      b.onclick = () => { sfx('click'); send({ type: 'bid', n: parseInt(b.dataset.n, 10) }); };
    });
    $('btnConfirmActivate').onclick = confirmActivateAction;
    $('btnSkipActivate').onclick = skipActivateAction;
    $('btnBombard').onclick = () => { sfx('click'); S.mode = (S.mode === 'bombard' ? null : 'bombard'); S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = []; render(); };
    $('btnCommitAttacks').onclick = () => { sfx('click'); S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = []; send({ type: 'commitAttacks' }); };
    $('btnEndAction').onclick = () => { sfx('click'); S.selUnit = null; S.legal = {}; S.selAttackTargets = []; S.selBombardTargets = []; S.mode = null; send({ type: 'endAction' }); };
    $('btnResign').onclick = () => { if (confirm('确定认输吗？')) { sfx('cancel'); send({ type: 'resign' }); } };
    $('btnChat').onclick = () => {
      if (S.isSpectator) return;
      const inp = $('chatInput');
      const t = inp.value.trim();
      if (t) { sfx('click'); send({ type: 'chat', text: t }, { noLock: true }); inp.value = ''; }
    };
    $('chatInput').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) $('btnChat').onclick(); });
    $('log').addEventListener('click', e => {
      const btn = e.target.closest && e.target.closest('[data-jump-hex]');
      if (btn) jumpToHex(btn.dataset.jumpHex);
    });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || e.isComposing) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (cancelSelection()) toast('已取消当前选择');
    });
  }

  function boot() {
    wireAuxTabs();
    wireMute();
    wireDicePanelControls();
    wireLobby();
    wirePair();
    refreshSeats();
    wireGameButtons();
    buildBoard();
    renderBoard(null);
    renderObjectives(null);
    setAuxTab('obj');
    let id = null;
    try { id = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (_) { }
    if (id && id.token) {
      S.name = id.name || '';
      $('nameInput').value = S.name;
      fetch(API_BASE + 'api/ping?token=' + encodeURIComponent(id.token), { cache: 'no-store' })
        .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(d => {
          if (d && d.exists === false) { clearIdentity(); showLobby(); return; }
          if (!d || !d.exists) { showLobby('服务器响应异常，请重试'); return; }
          S.token = id.token;
          S.side = (id.side === 'gov' || id.side === 'reb') ? id.side : null;
          S.isSpectator = !S.side;
          connect();
        })
        .catch(() => showLobby('连不上服务器，请确认服务器已启动'));
    } else {
      showLobby();
    }
  }
  boot();
})();
