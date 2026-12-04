/* 首尔之夜 1979 —— 对局引擎（服务器权威，浏览器同码预判）
 * 六角坐标：平顶六角，odd-q 偏移（奇数列 B/D/F/H 下移半格）。
 * 汉江沿格边流过：相邻两格之间的连通性由 link() 统一判定（平地 / 桥 / 河）。
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory(require('./engine-data.js'));
  } else {
    root.SeoulEngine = factory(root.SeoulData);
  }
})(typeof self !== 'undefined' ? self : this, function (D) {
  'use strict';

  const nodeCrypto = (typeof require === 'function' && typeof module !== 'undefined' && module.exports)
    ? require('crypto') : null;

  // ---------- 基础几何 ----------
  function isHex(id) { return typeof id === 'string' && Object.prototype.hasOwnProperty.call(D.HEXES, id); }
  function colOf(id) { return D.COLS.indexOf(id[0]); }
  function rowOf(id) { return parseInt(id.slice(1), 10) - 1; }
  function idOf(c, r) { return D.COLS[c] + (r + 1); }
  function onMap(c, r) { return c >= 0 && c < D.COLS.length && r >= 0 && r < D.ROWS; }
  function neighbors(id) {
    const c = colOf(id), r = rowOf(id), out = [];
    const offs = (c & 1) ? [[-1, 0], [-1, 1], [0, -1], [0, 1], [1, 0], [1, 1]]
                         : [[-1, -1], [-1, 0], [0, -1], [0, 1], [1, -1], [1, 0]];
    for (const [dc, dr] of offs) if (onMap(c + dc, r + dr)) out.push(idOf(c + dc, r + dr));
    return out;
  }
  function cube(id) { const x = colOf(id), z = rowOf(id) - (x - (x & 1)) / 2; return [x, z, -x - z]; }
  function hexDistance(a, b) { // 纯格数距离（炮击、将领逃脱、陆本撤离用，不受河流影响）
    const A = cube(a), B = cube(b);
    return Math.max(Math.abs(A[0] - B[0]), Math.abs(A[1] - B[1]), Math.abs(A[2] - B[2]));
  }
  function sideKey(a, b) { return a < b ? a + '|' + b : b + '|' + a; }

  const OPEN = { id: null, name: '' };
  const RIVER = new Set(D.RIVER_SIDES.map(([a, b]) => sideKey(a, b)));
  const BRIDGE_BY_SIDE = {}, BRIDGE_BY_HEX = {};
  for (const b of D.BRIDGES) {
    if (b.hex) BRIDGE_BY_HEX[b.hex] = b;
    else BRIDGE_BY_SIDE[sideKey(b.a, b.b)] = b;
  }
  /** 相邻两格的连通方式：OPEN 普通相邻；桥对象 经桥连通；null 隔河/水面不通 */
  function link(a, b) {
    if (!isHex(a) || !isHex(b)) return null;
    const ha = D.HEXES[a], hb = D.HEXES[b];
    if (neighbors(a).indexOf(b) < 0) return null;
    if (ha.t === 'river' || hb.t === 'river') return null;
    if (ha.t === 'bridge') return ha.bridges.indexOf(b) >= 0 ? BRIDGE_BY_HEX[a] : null;
    if (hb.t === 'bridge') return hb.bridges.indexOf(a) >= 0 ? BRIDGE_BY_HEX[b] : null;
    const k = sideKey(a, b);
    if (BRIDGE_BY_SIDE[k]) return BRIDGE_BY_SIDE[k];
    if (RIVER.has(k)) return null;
    return OPEN;
  }
  /** 控制区只沿普通相邻延伸，不跨河（有桥也不跨） */
  function zocLinked(a, b) { return link(a, b) === OPEN; }
  function moveCost(hex) { return D.HEXES[hex].t === 'mountain' ? 2 : 1; }
  function stackingMax(hex) { return D.HEXES[hex].t === 'mountain' ? 1 : 2; }
  function sideName(s) { return s === 'gov' ? '政府军' : '反叛军'; }
  function enemyOf(s) { return s === 'gov' ? 'reb' : 'gov'; }

  function d6() {
    if (nodeCrypto && typeof nodeCrypto.randomInt === 'function') return nodeCrypto.randomInt(1, 7);
    return 1 + Math.floor(Math.random() * 6);
  }

  class Game {
    constructor() {
      this.phase = 'lobby';        // lobby|bid|activate|reinforce|action|over
      this.turn = 1;
      this.activeSide = null;      // 当前行动半回合的一方
      this.firstSide = null;       // 本回合先手方打完后才写入；为 null 时行动方即先手
      this.options = { govLowRes: false, preCombatInspire: false }; // 14.0 可选规则
      this.resources = { gov: this.govStartResources(), reb: 6 };
      this.bids = { gov: null, reb: null };
      this.ready = { gov: false, reb: false };
      this.initDiff = 0;
      this.artilleryUsed = false;
      this.actionStarted = false;  // 本行动阶段是否已移动或发起进攻（炮击须在行动阶段开始时）
      this.moveStarted = false;    // 与 actionStarted 同步维护，兼容旧视图读取
      this.xieyi = { gov: false, reb: false }; // 君子协定已掷
      this.lujbenChecked = false;  // 陆本撤离只判定一次
      this.units = D.UNITS.map(u => Object.assign({}, u, {
        loc: (u.arrival === 'S') ? u.entry : null,
        activated: false, attacked: false, moved: false,
        generals: u.general ? [Object.assign({}, u.general)] : [],
      }));
      for (const u of this.units) delete u.general;
      this.occupant = Object.assign({}, D.DEFAULT_OCCUPANT);
      // 初始部署单位所在的目标城市由驻军方占领（例如景福宫 F2 开局由反叛军驻军占领）
      for (const u of this.units) {
        if (u.loc && D.HEXES[u.loc] && D.HEXES[u.loc].t === 'obj') this.occupant[u.loc] = u.side;
      }
      this.pending = [];
      this.decSeq = 1;
      this.battleSeq = 1;
      this.combatStage = 'declare'; // declare|resolve
      this.declaredBattles = [];
      this.reinforceQueue = [];
      this.battle = null;
      this.lastBattle = null;
      this.endActionRequested = false;
      this.endMoveRequested = false;
      this.log = [];
      this.dice = [];
      this.rollSeq = 0;
      this.lastRoll = null;
      this.eventSeq = 0;
      this.recentEvents = [];
      this.vp = { govUnitsKilled: [], rebUnitsKilled: [], govGeneralsKilled: [], rebGeneralsKilled: [] };
      this.winner = null;
      this.endScore = null;
      this.endScoreDetail = null;
      this.say('系统', '房间已创建。双方点「准备」后，第1回合由反叛军先手（抢占先机）。', 'sys');
    }

    /** 从存档恢复；兼容旧存档（单将领字段、缺失新字段等） */
    static restore(raw) {
      const legacy = !raw || !Array.isArray(raw.units) || raw.units.some(u => !Array.isArray(u.generals));
      if (!raw || (legacy && raw.phase === 'lobby')) {
        const g = new Game();
        if (raw && raw.ready) g.ready = Object.assign(g.ready, raw.ready);
        if (raw && raw.options && typeof raw.options === 'object') {
          g.options = {
            govLowRes: !!raw.options.govLowRes,
            preCombatInspire: !!raw.options.preCombatInspire,
          };
          g.resources.gov = g.govStartResources();
        }
        return g;
      }
      const g = Object.create(Game.prototype);
      Object.assign(g, raw);
      for (const u of g.units) {
        if (!Array.isArray(u.generals)) { u.generals = u.general ? [u.general] : []; delete u.general; }
        if (u.moved === undefined) u.moved = false;
        if (u.attacked === undefined) u.attacked = false;
        if (u.activated === undefined) u.activated = false;
      }
      if (!Array.isArray(g.pending)) g.pending = [];
      if (!Array.isArray(g.log)) g.log = [];
      if (!Array.isArray(g.dice)) g.dice = [];
      for (let i = 0; i < g.dice.length; i++) {
        if (g.dice[i] && g.dice[i].id == null) g.dice[i].id = i + 1;
      }
      if (g.rollSeq == null) g.rollSeq = g.dice.length ? (g.dice[g.dice.length - 1].id || g.dice.length) : 0;
      if (g.lastRoll === undefined) g.lastRoll = g.dice.length ? g.dice[g.dice.length - 1] : null;
      if (!Array.isArray(g.recentEvents)) g.recentEvents = [];
      if (g.eventSeq == null) g.eventSeq = g.recentEvents.length ? (g.recentEvents[g.recentEvents.length - 1].id || g.recentEvents.length) : 0;
      if (!g.decSeq) g.decSeq = 1 + g.pending.length + g.log.length;
      if (g.phase === 'move' || g.phase === 'combat') g.phase = 'action';
      if (!Array.isArray(g.declaredBattles)) g.declaredBattles = [];
      if (!g.battleSeq) g.battleSeq = 1 + g.declaredBattles.length;
      if (!g.combatStage || g.combatStage === 'done') {
        if (g.combatStage === 'done') g.declaredBattles = [];
        g.combatStage = (g.phase === 'action' && g.battle && g.battle.kind === 'attack') ? 'resolve' : 'declare';
      }
      if (!Array.isArray(g.reinforceQueue)) g.reinforceQueue = [];
      if (!g.xieyi) g.xieyi = { gov: false, reb: false };
      if (!g.vp) g.vp = { govUnitsKilled: [], rebUnitsKilled: [], govGeneralsKilled: [], rebGeneralsKilled: [] };
      if (g.battle === undefined) g.battle = null;
      if (g.battle && !Array.isArray(g.battle.retreatQueue)) g.battle.retreatQueue = [];
      if (g.battle && g.battle.retreatStep === undefined) g.battle.retreatStep = null;
      if (g.lastBattle === undefined) g.lastBattle = null;
      if (g.actionStarted === undefined) g.actionStarted = !!g.moveStarted;
      if (g.moveStarted === undefined) g.moveStarted = !!g.actionStarted;
      if (g.endMoveRequested === undefined) g.endMoveRequested = false;
      if (g.endActionRequested === undefined) g.endActionRequested = !!g.endMoveRequested;
      if (g.endScoreDetail === undefined) g.endScoreDetail = null;
      const rawOpts = (g.options && typeof g.options === 'object') ? g.options : {};
      g.options = {
        govLowRes: !!rawOpts.govLowRes,
        preCombatInspire: !!rawOpts.preCombatInspire,
      };
      if (!g.resources || typeof g.resources !== 'object') {
        g.resources = { gov: g.govStartResources(), reb: 6 };
      } else if (g.phase === 'lobby') {
        g.resources.gov = g.govStartResources();
      }
      if (g.phase === 'over' && g.endScore != null && !g.endScoreDetail) {
        g.endScoreDetail = g.rebelScoreBreakdown();
      }
      return g;
    }

    govStartResources() {
      return (this.options && this.options.govLowRes) ? 5 : 6;
    }

    startGame() {
      this.resources.gov = this.govStartResources();
      this.say('系统', '双方就绪！1979年12月12日夜，政变爆发。第1回合反叛军自动先手（抢占先机），先为 F2 将领选择绑定单位，激活后将在增援阶段进行君子协定投骰。', 'sys');
      this.startSideTurn('reb');
      this.queueOpeningGeneralBinds();
    }

    /** 开局同格多单位将领自选绑定（全斗焕、卢泰愚在 F2 自选绑定到 r1/r2） */
    queueOpeningGeneralBinds() {
      const specs = D.OPENING_GENERAL_BINDS || [];
      for (const spec of specs) {
        for (const u of this.units) {
          if (u.side === spec.side && u.generals.length) {
            u.generals = u.generals.filter(g => g.name !== spec.general.name);
          }
        }
        const cands = this.unitsAt(spec.hex, spec.side);
        if (cands.length > 1) {
          const hexName = (D.HEXES[spec.hex] && D.HEXES[spec.hex].name) ? ('（' + D.HEXES[spec.hex].name + '）') : '';
          const modText = spec.general.mod ? (' +' + spec.general.mod) : '';
          this.pushPending(spec.side, 'bindGeneral',
            '开局部署：选择将领「' + spec.general.name + modText + '」在 ' + spec.hex + hexName + ' 绑定的单位：',
            cands.map(u => ({ v: u.id, label: u.name + '（' + u.atk + '-' + u.mov + (u.weak ? ' 弱攻' : '') + '）' })),
            { general: Object.assign({}, spec.general), hex: spec.hex });
        } else if (cands.length === 1) {
          cands[0].generals.push(Object.assign({}, spec.general));
        }
      }
    }

    unit(id) { return this.units.find(u => u.id === id); }
    unitsAt(hex, side) { return this.units.filter(u => u.loc === hex && (!side || u.side === side)); }
    say(who, text, cls) { this.log.push({ turn: this.turn, who: who, text: text, cls: cls || '' }); }
    pushEvent(ev) {
      if (!Array.isArray(this.recentEvents)) this.recentEvents = [];
      const item = Object.assign({ id: ++this.eventSeq, turn: this.turn }, ev);
      this.recentEvents.push(item);
      if (this.recentEvents.length > 16) this.recentEvents.splice(0, this.recentEvents.length - 16);
      return item;
    }
    nextDie() {
      if (typeof this._rng === 'function') {
        const v = Number(this._rng());
        if (Number.isInteger(v) && v >= 1 && v <= 6) return v;
      }
      return d6();
    }
    recordRoll(side, who, kind, why, v, outcome, context) {
      const rec = {
        id: ++this.rollSeq,
        turn: this.turn,
        side: side,
        who: who,
        kind: kind,
        why: why,
        v: v,
        outcome: outcome || '',
        context: context || {},
      };
      this.dice.push(rec);
      this.lastRoll = rec;
      return rec;
    }
    unitsOf(side) { return this.units.filter(u => u.side === side && u.loc); }
    generalAlive(name) { return this.units.find(u => u.loc && u.generals.some(g => g.name === name)); }
    hasFixedGeneral(u) { return u.generals.some(g => g.fixed); }

    // ---------- 视图（仅在竞价阶段隐藏对方暗扣；掷骰上下文与结果双方可见） ----------
    view(side) {
      const s = JSON.parse(JSON.stringify(this, (k, v) => (k.startsWith('_') ? undefined : v)));
      if (s.phase === 'bid') {
        for (const p of ['gov', 'reb']) if (p !== side && s.bids[p] != null) s.bids[p] = 'hidden';
      }
      return s;
    }

    // ---------- 先手优势（只属于本回合先手方）与桥梁封锁 ----------
    isFirstMover(side) { return this.activeSide === side && this.firstSide === null; }
    canIgnoreZOC(side) { return this.phase === 'action' && this.initDiff >= 2 && this.isFirstMover(side); }
    weakIgnored(side) { return this.initDiff >= 3 && this.isFirstMover(side); }
    bridgeAllowed(side, l) {
      if (!l) return false;
      if (l === OPEN || side !== 'reb') return true;
      const lim = D.REB_BRIDGE_LIMIT[this.turn];
      return !lim || lim.indexOf(l.id) >= 0;
    }
    /** 移动步进校验：连通、桥梁允许、无敌军、且不可进入/穿过已满堆叠的己方格 */
    canStep(u, from, to) {
      const l = link(from, to);
      return !!l && this.bridgeAllowed(u.side, l)
        && !this.unitsAt(to, enemyOf(u.side)).length
        && this.unitsAt(to, u.side).filter(x => x.id !== u.id).length < stackingMax(to);
    }
    /** 撤退步进校验：允许临时穿过已满堆叠的友方格（由撤退逻辑强制再退 1 格直至符合堆叠上限） */
    canRetreatStep(u, from, to) {
      const l = link(from, to);
      return !!l && this.bridgeAllowed(u.side, l) && !this.unitsAt(to, enemyOf(u.side)).length;
    }

    // ---------- 阶段流转（激活 → 增援 → 行动） ----------
    startSideTurn(side) {
      this.activeSide = side;
      this.phase = 'activate';
      for (const u of this.units) { u.activated = false; u.attacked = false; u.moved = false; }
      this.artilleryUsed = false;
      this.actionStarted = false;
      this.moveStarted = false;
      this.endActionRequested = false;
      this.endMoveRequested = false;
      this.combatStage = 'declare';
      this.declaredBattles = [];
      this.reinforceQueue = [];
      this.battle = null;
      this.pushEvent({ type: 'turnChange', side: side, phase: 'activate' });
    }

    beginReinforce(side) {
      const arrivals = this.units.filter(u => u.side === side && u.loc === null && u.arrival !== 'S' && !u.dead && u.arrival <= this.turn);
      if (!arrivals.length) {
        this.enterActionPhase();
        return;
      }
      this.phase = 'reinforce';
      this.reinforceQueue = arrivals.map(u => u.id);
      this.continueReinforce();
    }

    continueReinforce() {
      if (this.pending.length) return;
      const side = this.activeSide;
      while (this.reinforceQueue.length) {
        const u = this.unit(this.reinforceQueue.shift());
        if (!u || u.loc || u.dead) continue;
        if (this.turn === 1 && u.gentleman && !this.xieyi[side]) { // 君子协定：暂停待玩家投骰
          this.xieyi[side] = true;
          const need = side === 'reb' ? 3 : 5;
          this.pushPending(side, 'roll',
            '君子协定投骰：' + sideName(side) + ' ' + u.name + '（掷出 ≥' + need + ' 正常在 ' + u.entry + ' 登场，否则推迟到第2回合）',
            [{ v: 'roll', label: '投掷骰子' }],
            {
              kind: 'gentleman',
              why: '君子协定（≥' + need + '无事）',
              rule: '掷出 ≥' + need + ' 正常登场，否则推迟至第2回合',
              unitId: u.id,
              unitName: u.name,
              entry: u.entry,
              need: need,
            });
          return;
        }
        this.placeReinforcement(u);
      }
      this.enterActionPhase();
    }

    /** 从满堆叠入口格出发 BFS 查找最近合法连通且未满堆叠的落位格 */
    findReinforceHex(u, entryHex) {
      if (this.unitsAt(entryHex, u.side).length < stackingMax(entryHex)) return entryHex;
      const seen = new Set([entryHex]);
      const q = [entryHex];
      while (q.length) {
        const cur = q.shift();
        for (const n of neighbors(cur)) {
          if (seen.has(n)) continue;
          const l = link(cur, n);
          if (!l || !this.bridgeAllowed(u.side, l)) continue;
          if (this.unitsAt(n, enemyOf(u.side)).length) continue;
          seen.add(n);
          if (this.unitsAt(n, u.side).length < stackingMax(n)) return n;
          q.push(n);
        }
      }
      return null;
    }

    placeReinforcement(u) {
      const hex = u.entry;
      const enemies = this.unitsAt(hex, enemyOf(u.side));
      if (enemies.length) {
        this.killUnitsBatch(enemies, '增援踩点', false);
        this.say('增援', sideName(u.side) + '增援登场格 ' + hex + ' 有敌方单位，全部移除（不计VP）。', 'rule');
      }
      const dest = this.findReinforceHex(u, hex);
      if (!dest) {
        u.arrival = this.turn + 1;
        this.say('增援', sideName(u.side) + ' ' + u.name + ' 登场格 ' + hex + ' 及周边均已满堆叠，推迟至第' + (this.turn + 1) + '回合登场。', 'rule');
        return;
      }
      u.loc = dest;
      u.activated = true;
      this.enterHex(u, dest);
      if (dest !== hex) {
        this.say('增援', sideName(u.side) + ' ' + u.name + ' 原登场格 ' + hex + ' 已满堆叠，自动顺延至相邻未满格 ' + dest + ' 登场（本回合已激活）。', 'move');
      } else {
        this.say('增援', sideName(u.side) + ' ' + u.name + ' 在 ' + dest + ' 登场（本回合已激活）。', 'move');
      }
    }

    enterActionPhase() {
      this.phase = 'action';
      this.combatStage = 'declare';
      this.say('阶段', sideName(this.activeSide) + '进入行动阶段（可自由穿插移动与发起合攻）。', 'sys');
      this.checkLujben();
    }

    finishTurn() { // 一方行动阶段结束
      this.declaredBattles = [];
      this.combatStage = 'declare';
      this.battle = null;
      if (this.firstSide === null) {
        this.firstSide = this.activeSide;
        const other = enemyOf(this.activeSide);
        this.say('阶段', '后手方（' + sideName(other) + '）回合开始。', 'sys');
        this.startSideTurn(other);
      } else {
        if (this.turn >= 6) { this.endGame(); return; }
        this.turn++;
        this.say('阶段', '—— 第 ' + this.turn + ' 回合 ——', 'sys');
        this.beginBid();
      }
    }

    beginBid() {
      this.phase = 'bid';
      this.bids = { gov: null, reb: null };
      this.resources = { gov: this.govStartResources(), reb: 6 };
      this.firstSide = null;
      this.activeSide = null;
      this.initDiff = 0;
      this.pushEvent({ type: 'turnChange', side: null, phase: 'bid' });
    }

    endGame() {
      this.phase = 'over';
      this.activeSide = null;
      if (this.generalAlive('卢载铉')) {
        this.winner = 'gov';
        this.endScore = null;
        this.endScoreDetail = null;
        this.say('终局', '第6回合结束，卢载铉仍在图上——政府军直接获胜！', 'end');
        this.pushEvent({ type: 'turnChange', side: this.winner, phase: 'over' });
        return;
      }
      const bd = this.rebelScoreBreakdown();
      const sc = bd.total;
      this.endScore = sc;
      this.endScoreDetail = bd;
      const fmtSigned = n => (n > 0 ? '+' + n : String(n));
      const detailText = '（占领目标城 ' + fmtSigned(bd.objectives.sum)
        + '，歼灭政府军单位 ' + fmtSigned(bd.govUnits.sum)
        + '，歼灭政府军将领 ' + fmtSigned(bd.govGenerals.sum)
        + '，反叛军阵亡单位 ' + fmtSigned(bd.rebUnits.sum)
        + '，反叛军阵亡将领 ' + fmtSigned(bd.rebGenerals.sum) + '）';
      if (sc >= 15) { this.winner = 'reb'; this.say('终局', '反叛军得分 ' + sc + detailText + ' ≥15，反叛军胜利！', 'end'); }
      else if (sc <= 11) { this.winner = 'gov'; this.say('终局', '反叛军得分 ' + sc + detailText + ' ≤11，政府军胜利！', 'end'); }
      else { this.winner = 'draw'; this.say('终局', '反叛军得分 ' + sc + detailText + '，12~14 平局。', 'end'); }
      this.pushEvent({ type: 'turnChange', side: this.winner, phase: 'over' });
    }

    rebelScoreBreakdown() {
      const objectives = [];
      let objSum = 0;
      for (const hex of D.OBJECTIVES) {
        if (this.occupant[hex] === 'reb') {
          const vp = D.HEXES[hex].vp;
          objectives.push({ hex: hex, name: D.HEXES[hex].name, vp: vp });
          objSum += vp;
        }
      }
      const govUnits = (this.vp.govUnitsKilled || []).map(k => ({
        id: k.id, name: k.name, size: k.size, sizeName: D.sizeName(k.size), vp: D.sizeVP(k.size),
      }));
      const govUnitSum = govUnits.reduce((s, x) => s + x.vp, 0);
      const govGenerals = (this.vp.govGeneralsKilled || []).map(name => ({
        name: name, vp: name === '卢载铉' ? 3 : 2,
      }));
      const govGenSum = govGenerals.reduce((s, x) => s + x.vp, 0);
      const rebUnits = (this.vp.rebUnitsKilled || []).map(k => ({
        id: k.id, name: k.name, size: k.size, sizeName: D.sizeName(k.size), vp: -D.sizeVP(k.size),
      }));
      const rebUnitSum = rebUnits.reduce((s, x) => s + x.vp, 0);
      const rebGenerals = (this.vp.rebGeneralsKilled || []).map(name => ({
        name: name, vp: -2,
      }));
      const rebGenSum = rebGenerals.reduce((s, x) => s + x.vp, 0);
      return {
        total: objSum + govUnitSum + govGenSum + rebUnitSum + rebGenSum,
        objectives: { items: objectives, sum: objSum },
        govUnits: { items: govUnits, sum: govUnitSum },
        govGenerals: { items: govGenerals, sum: govGenSum },
        rebUnits: { items: rebUnits, sum: rebUnitSum },
        rebGenerals: { items: rebGenerals, sum: rebGenSum },
      };
    }

    rebelScore() {
      return this.rebelScoreBreakdown().total;
    }

    // ---------- 单位移除 / 将领 ----------
    killUnit(u, why, counts) {
      if (!u) return;
      this.killUnitsBatch([u], why, counts);
    }

    /** 批量移除单位：先全部离场再触发将领逃脱投骰，防止同格全灭(DE)时已阵亡友军混入逃脱候选 */
    killUnitsBatch(list, why, counts) {
      const removedGenerals = [];
      for (const u of list) {
        if (!u || !u.loc) continue;
        const hex = u.loc;
        u.loc = null;
        u.dead = true;
        if (counts !== false) {
          (u.side === 'gov' ? this.vp.govUnitsKilled : this.vp.rebUnitsKilled).push({ id: u.id, name: u.name, size: u.size });
          this.say('歼灭', (why ? why + '：' : '') + sideName(u.side) + ' ' + u.name + ' 被移除。', 'kill');
        } else {
          this.say('移除', (why ? why + '：' : '') + sideName(u.side) + ' ' + u.name + ' 被移除（不计VP）。', 'kill');
        }
        const gens = u.generals;
        u.generals = [];
        for (const g of gens) removedGenerals.push({ general: g, side: u.side, hex: hex });
      }
      const escapePendings = [];
      for (const item of removedGenerals) {
        const g = item.general;
        if (counts === false) {
          this.say('将领', g.name + ' 随单位一同移除（不计VP）。', 'kill');
          continue;
        }
        if (g.fixed) {
          this.captureFixed(g, item.side);
          continue;
        }
        escapePendings.push(this.makePending(item.side, 'roll',
          '将领逃脱投骰：' + g.name + ' 所在单位被歼（掷出 ≤4 逃往两格内己方单位，>4 被俘/阵亡）',
          [{ v: 'roll', label: '投掷骰子' }],
          {
            kind: 'escape',
            why: g.name + ' 将领逃脱判定（≤4逃脱）',
            rule: '≤4 逃往两格内己方单位，>4 被俘/阵亡',
            general: g,
            hex: item.hex,
            side: item.side,
            need: 4,
          }));
      }
      // 插入待定队列最前，保证当前损失的将领立即处理逃脱
      for (let i = escapePendings.length - 1; i >= 0; i--) this.pending.unshift(escapePendings[i]);
    }

    captureFixed(g, side) {
      (side === 'gov' ? this.vp.govGeneralsKilled : this.vp.rebGeneralsKilled).push(g.name);
      this.say('将领', g.name + ' 不能移动，所在单位被歼或撤退，' + g.name + ' 被俘！', 'kill');
    }
    generalDies(g, side) {
      (side === 'gov' ? this.vp.govGeneralsKilled : this.vp.rebGeneralsKilled).push(g.name);
      this.say('将领', g.name + ' 被俘/阵亡，永久移除！', 'kill');
    }

    /** 同格将领自由换绑（R6 9.8）：激活阶段或行动阶段（战斗结算前），同格未锁定单位之间换绑非固定将领 */
    rebindGeneral(side, fromUnitId, toUnitId, generalName) {
      if (this.phase !== 'activate' && !(this.phase === 'action' && this.combatStage === 'declare')) {
        return '仅可在激活阶段或行动阶段（战斗结算前）更换将领绑定';
      }
      if (side !== this.activeSide) return '不是你的行动回合';
      if (this.pending.length) return '有待定决策未处理，暂不可更换将领绑定';
      if (this.battle) return '战斗结算进行中，暂不可更换将领绑定';
      const from = this.unit(fromUnitId);
      const to = this.unit(toUnitId);
      if (!from || !from.loc || from.side !== side) return '原绑定单位无效';
      if (!to || !to.loc || to.side !== side) return '目标单位无效';
      if (from.id === to.id) return '不能换绑给同一单位';
      if (from.loc !== to.loc) return '只能在同一格内的己方单位之间更换将领绑定';
      if (from.attacked) return from.name + ' 本回合已参战，其将领不可再换绑给其他单位';
      const committed = this.declaredUnitIds();
      if (committed.indexOf(from.id) >= 0 || committed.indexOf(to.id) >= 0) {
        return '已加入待结算进攻宣告的单位不能更换将领绑定';
      }
      if (typeof generalName !== 'string' || !generalName) return '请指定要换绑的将领';
      const idx = from.generals.findIndex(g => g.name === generalName);
      if (idx < 0) return from.name + ' 未绑定将领「' + generalName + '」';
      const g = from.generals[idx];
      if (g.fixed) return g.name + ' 不可移动，不能更换绑定单位';
      from.generals.splice(idx, 1);
      to.generals.push(g);
      this.say('将领', sideName(side) + '在 ' + from.loc + ' 将「' + g.name + '」从 ' + from.name + ' 换绑至 ' + to.name + '。', 'sys');
      if (this.phase === 'action') this.checkLujben();
      return null;
    }

    // ---------- 占领 ----------
    enterHex(u, hex) {
      const h = D.HEXES[hex];
      if (h.t === 'obj' && this.occupant[hex] !== u.side && !this.unitsAt(hex, enemyOf(u.side)).length) {
        const prev = this.occupant[hex] || null;
        this.occupant[hex] = u.side;
        this.say('占领', sideName(u.side) + '占领了' + h.name + '！', 'cap');
        this.pushEvent({ type: 'capture', side: u.side, hex: hex, name: h.name, prev: prev });
      }
    }

    // ---------- 控制区 ----------
    enemyZOC(hex, side) {
      for (const n of neighbors(hex)) {
        if (zocLinked(hex, n) && this.unitsAt(n, enemyOf(side)).length) return true;
      }
      return false;
    }

    // ---------- 移动（行动阶段内可与进攻自由穿插；有待结算宣告时仅锁定已参战单位） ----------
    canMove(u) {
      return !!u && !!u.loc && this.phase === 'action' && this.combatStage === 'declare'
        && this.declaredUnitIds().indexOf(u.id) < 0
        && u.side === this.activeSide && u.activated && !u.moved && !u.attacked && !this.hasFixedGeneral(u);
    }
    /** 可达格：{hex: {mp: 剩余移动力, path: [...途经格]}} */
    legalMoves(unitId) {
      const u = this.unit(unitId);
      if (!this.canMove(u)) return {};
      const ignore = this.canIgnoreZOC(u.side);
      const best = {}; best[u.loc] = { mp: u.mov, path: [] };
      let frontier = [u.loc];
      while (frontier.length) {
        const nxt = [];
        for (const cur of frontier) {
          const node = best[cur];
          if (cur !== u.loc && !ignore && this.enemyZOC(cur, u.side)) continue; // 入敌控区即停
          for (const n of neighbors(cur)) {
            if (!this.canStep(u, cur, n)) continue;
            const mp = node.mp - moveCost(n);
            if (mp < 0) continue;
            if (best[n] && best[n].mp >= mp) continue;
            best[n] = { mp: mp, path: node.path.concat([n]) };
            nxt.push(n);
          }
        }
        frontier = nxt;
      }
      delete best[u.loc];
      return best;
    }

    doMove(unitId, target) {
      const u = this.unit(unitId);
      if (!u || !u.loc) return '单位不存在';
      if (this.phase !== 'action') return '不在行动阶段';
      if (u.side !== this.activeSide) return '不是你的行动回合';
      if (this.combatStage !== 'declare') return '战斗结算进行中，无法移动';
      if (this.declaredUnitIds().indexOf(u.id) >= 0) {
        return '该单位已在待结算进攻宣告中，请先移出或结算';
      }
      if (!u.activated) return '单位未被激活';
      if (u.moved) return '该单位本回合已经移动过';
      if (u.attacked) return '该单位本回合已进攻过，不能再移动';
      if (this.hasFixedGeneral(u)) return '卢载铉所在单位不能移动';
      if (!isHex(target)) return '目标格无效';
      const lm = this.legalMoves(unitId);
      const r = Object.prototype.hasOwnProperty.call(lm, target) ? lm[target] : null;
      if (!r) return '无法到达 ' + target;
      const from = u.loc;
      const fullPath = [from].concat(r.path);
      this.pushEvent({ type: 'move', side: u.side, unitId: u.id, unitName: u.name, from: from, to: target, path: fullPath });
      for (const step of r.path) { u.loc = step; this.enterHex(u, step); } // 经过空置敌方城市也算占领
      u.moved = true;
      this.actionStarted = true;
      this.moveStarted = true;
      const via = r.path.length > 1 ? '（经 ' + r.path.slice(0, -1).join('→') + '）' : '';
      this.say('移动', sideName(u.side) + ' ' + u.name + ' 移动到 ' + target + via + (u.generals.length ? '（' + u.generals.map(g => g.name).join('、') + '）' : '') + '。', 'move');
      const passedNearG5 = u.side === 'reb' && r.path.some(h => hexDistance(h, 'G5') <= 2);
      this.checkLujben(passedNearG5);
      return null;
    }

    endAction() {
      if (this.phase !== 'action') return '不在行动阶段';
      if (this.combatStage !== 'declare' || this.declaredBattles.length > 0) {
        return '还有已宣告但未结算的进攻，请先开始结算或撤销宣告';
      }
      this.endActionRequested = true;
      this.endMoveRequested = true;
      for (const id in D.HEXES) {
        const mine = this.unitsAt(id, this.activeSide);
        const max = stackingMax(id);
        if (mine.length > max) {
          this.pushPending(this.activeSide, 'trim',
            id + ' 格超出堆叠上限（' + mine.length + '/' + max + '），选择移除的单位：',
            mine.map(x => ({ v: x.id, label: x.name })), { hex: id });
        }
      }
      if (!this.pending.length) this.continueEndAction();
      return null;
    }
    continueEndAction() {
      this.endActionRequested = false;
      this.endMoveRequested = false;
      this.say('阶段', sideName(this.activeSide) + '行动阶段结束。', 'sys');
      this.finishTurn();
    }

    /** 剧本「陆本撤离」：反叛军单位出现在陆军本部两格内，且陆本直属与尹诚敏同在 G5 时判定一次 */
    checkLujben(forceNear) {
      if (this.lujbenChecked || this.pending.length) return;
      const lujben = this.unit('g3');
      if (!lujben || lujben.loc !== 'G5' || !lujben.generals.some(g => g.name === '尹诚敏')) return;
      if (!forceNear && !this.unitsOf('reb').some(u => hexDistance(u.loc, 'G5') <= 2)) return;
      this.lujbenChecked = true;
      this.pushPending('gov', 'roll',
        '陆本撤离投骰：反叛军已逼近陆军本部(G5)两格内，政府军投骰判定（≥5 无事发生，<5 优先自动撤往 H3，H3 不可用时自选 G4/H4）',
        [{ v: 'roll', label: '投掷骰子' }],
        {
          kind: 'lujben',
          why: '陆本撤离判定（≥5无事）',
          rule: '≥5 无事发生，<5 优先自动撤往 H3，H3 不可用时从 G4/H4 可用格中自选撤离',
          hex: 'G5',
          unitId: 'g3',
          need: 5,
        });
    }

    // ---------- 战斗（同批同目标格自动合攻；每单位每回合限攻 1 次，同一敌格可被不同未攻单位多次攻打） ----------
    declaredUnitIds() {
      const ids = [];
      for (const b of (this.declaredBattles || [])) {
        if (b.status === 'pending' || b.status === 'active') {
          for (const uid of b.units) ids.push(uid);
        }
      }
      return ids;
    }

    canUnitAttack(u, to) {
      if (this.phase !== 'action' || this.combatStage !== 'declare') return false;
      if (!u || !u.loc || u.side !== this.activeSide || !u.activated || u.attacked) return false;
      if (this.declaredUnitIds().indexOf(u.id) >= 0) return false;
      const foe = enemyOf(u.side);
      if (!this.unitsAt(to, foe).length) return false;
      const l = link(u.loc, to);
      return !!l && this.bridgeAllowed(u.side, l);
    }

    /** 指定己方单位当前可直接宣告/并入进攻的相邻敌格列表 */
    canUnitAttackTargets(unitId) {
      const u = typeof unitId === 'string' ? this.unit(unitId) : unitId;
      if (!u || !u.loc || this.phase !== 'action' || this.combatStage !== 'declare') return [];
      if (u.side !== this.activeSide || !u.activated || u.attacked) return [];
      if (this.declaredUnitIds().indexOf(u.id) >= 0) return [];
      const foe = enemyOf(u.side);
      return neighbors(u.loc).filter(n =>
        this.unitsAt(n, foe).length && this.bridgeAllowed(u.side, link(u.loc, n)));
    }

    /** 目标格四周所有当前可加入合攻的己方未参战单位 */
    availableAttackersFor(to) {
      if (this.phase !== 'action' || this.combatStage !== 'declare') return [];
      if (!isHex(to)) return [];
      const side = this.activeSide, foe = enemyOf(side);
      if (!this.unitsAt(to, foe).length) return [];
      const committed = this.declaredUnitIds();
      const out = [];
      for (const n of neighbors(to)) {
        if (!this.bridgeAllowed(side, link(n, to))) continue;
        for (const u of this.unitsAt(n, side)) {
          if (u.activated && !u.attacked && committed.indexOf(u.id) < 0) out.push(u);
        }
      }
      return out;
    }

    attackersAt(hex) {
      const committed = this.declaredUnitIds();
      return this.unitsAt(hex, this.activeSide).filter(u =>
        u.activated && !u.attacked && committed.indexOf(u.id) < 0);
    }

    canAttackFrom(from) {
      if (this.phase !== 'action' || this.combatStage !== 'declare') return null;
      if (!isHex(from)) return null;
      const attackers = this.attackersAt(from);
      if (!attackers.length) return null;
      const side = this.activeSide, foe = enemyOf(side);
      const targets = neighbors(from).filter(n =>
        this.unitsAt(n, foe).length && this.bridgeAllowed(side, link(from, n)));
      if (!targets.length) return null;
      return { attackers: attackers, targets: targets };
    }

    attackStrength(units, side) {
      let s = 0; const detail = [];
      for (const u of units) {
        const v = u.weak && !this.weakIgnored(side) ? u.atk - 1 : u.atk;
        detail.push(u.name + ' ' + v); s += v;
      }
      for (const u of units) for (const g of u.generals) if (g.mod) { s += g.mod; detail.push(g.name + ' +' + g.mod); }
      return { total: s, detail: detail };
    }

    defenseStrength(hex, side) {
      if (!isHex(hex)) return { total: 0, detail: [] };
      const list = this.unitsAt(hex, side);
      let s = 0; const detail = [];
      for (const u of list) { detail.push(u.name + ' ' + u.def); s += u.def; }
      const t = D.HEXES[hex].t;
      if (t === 'obj' || t === 'mountain') { detail.unshift('地形加倍 +' + s); s *= 2; } // 将领修正不加倍
      for (const u of list) for (const g of u.generals) if (g.mod) { s += g.mod; detail.push(g.name + ' +' + g.mod); }
      return { total: s, detail: detail };
    }

    oddsColumn(atk, def) {
      if (atk <= 0) return '1:2';
      const r = atk / Math.max(def, 1);
      if (r >= 3) return '3:1';
      if (r >= 2) return '2:1';
      if (r >= 1) return '1:1';
      return '1:2';
    }

    /** 预估：按指定单位列表对目标格进攻 */
    previewAttackUnits(unitIds, to) {
      const side = this.activeSide;
      const units = (unitIds || []).map(id => (typeof id === 'string' ? this.unit(id) : id)).filter(Boolean);
      const A = this.attackStrength(units, side), Df = this.defenseStrength(to, enemyOf(side));
      return { atk: A.total, def: Df.total, col: this.oddsColumn(A.total, Df.total), A: A, Df: Df, units: units };
    }

    /** 预估：多个进攻格（取各格当前未参战的可进攻单位）对同一目标 */
    previewAttack(froms, to) {
      const list = [...new Set([].concat(froms || []))];
      const units = [].concat(...list.map(f => this.attackersAt(f)));
      return this.previewAttackUnits(units, to);
    }

    /** 宣告进攻或并入同一目标格的合攻（传 units 指定单位，或传 froms 自动取格内未参战可用单位） */
    declareAttack(act) {
      if (this.phase !== 'action') return '不在行动阶段';
      if (this.combatStage !== 'declare') return '战斗宣告已锁定，无法继续添加进攻';
      const to = act.to;
      if (!isHex(to)) return '目标格无效';
      const side = this.activeSide, foe = enemyOf(side);
      if (!this.unitsAt(to, foe).length) return to + ' 格没有敌方单位';

      const existing = this.declaredBattles.find(b => b.status === 'pending' && b.to === to);
      const otherCommitted = [];
      for (const b of this.declaredBattles) {
        if (b !== existing && (b.status === 'pending' || b.status === 'active')) {
          for (const uid of b.units) otherCommitted.push(uid);
        }
      }
      const sameCommitted = existing ? existing.units : [];
      let picked = [];
      if (Array.isArray(act.units) && act.units.length) {
        const uniqIds = [...new Set(act.units)];
        for (const uid of uniqIds) {
          const u = this.unit(uid);
          if (!u || !u.loc || u.side !== side) return '进攻单位无效：' + uid;
          if (!u.activated) return u.name + ' 未被激活';
          if (u.attacked) return u.name + ' 本回合已经进攻过';
          if (otherCommitted.indexOf(u.id) >= 0) return u.name + ' 已在其他目标格的宣告战斗中参战';
          const l = link(u.loc, to);
          if (!l) return u.name + '（' + u.loc + '）无法攻击 ' + to + '（不相邻或隔河无桥）';
          if (!this.bridgeAllowed(side, l)) return u.name + '（' + u.loc + '）受桥梁封锁限制，不能跨桥进攻 ' + to;
          if (sameCommitted.indexOf(u.id) >= 0) continue; // 已在当前目标格合攻内，忽略重复
          picked.push(u);
        }
      } else {
        const froms = [...new Set([].concat(act.froms || act.from || []))];
        if (!froms.length) return '没有选择进攻格或进攻单位';
        for (const f of froms) {
          const l = link(f, to);
          if (!l) return f + ' 无法攻击 ' + to + '（不相邻或隔河无桥）';
          if (!this.bridgeAllowed(side, l)) return f + ' 受桥梁封锁限制，不能跨桥进攻 ' + to;
          const avail = this.unitsAt(f, side).filter(u =>
            u.activated && !u.attacked && otherCommitted.indexOf(u.id) < 0 && sameCommitted.indexOf(u.id) < 0);
          if (!avail.length) {
            const alreadySame = this.unitsAt(f, side).some(u => sameCommitted.indexOf(u.id) >= 0);
            if (alreadySame) continue;
            return f + ' 没有可宣告的进攻单位';
          }
          for (const u of avail) picked.push(u);
        }
      }
      if (!picked.length) return existing ? ('所选单位已在进攻 ' + to + ' 的合攻中') : '没有有效的进攻单位';

      if (existing) {
        for (const u of picked) existing.units.push(u.id);
        const allUnits = existing.units.map(id => this.unit(id)).filter(Boolean);
        existing.froms = [...new Set(allUnits.map(u => u.loc))];
        const P = this.previewAttackUnits(allUnits, to);
        existing.preview = { atk: P.atk, def: P.def, col: P.col };
        this.say('宣告', sideName(side) + '将 ' + picked.map(u => u.name).join('、') + ' 并入对 ' + to + ' 的合攻：' + allUnits.length + ' 个单位合攻 ' + to + '，攻 ' + P.atk + ' : 防 ' + P.def + ' → ' + P.col + '。', 'sys');
        return null;
      }

      const froms = [...new Set(picked.map(u => u.loc))];
      const P = this.previewAttackUnits(picked, to);
      const plan = {
        id: 'b' + (this.battleSeq++),
        froms: froms,
        units: picked.map(u => u.id),
        to: to,
        status: 'pending',
        preview: { atk: P.atk, def: P.def, col: P.col },
        die: null,
        result: null,
      };
      this.declaredBattles.push(plan);
      this.say('宣告', sideName(side) + '宣告进攻：' + froms.join('+') + '（' + picked.map(u => u.name).join('、') + '）→ ' + to + '（攻 ' + P.atk + ' : 防 ' + P.def + ' → ' + P.col + '）。', 'sys');
      return null;
    }

    /** 从某场待结算合攻中移出单个单位；移空则自动删除该场宣告 */
    removeAttackUnit(battleId, unitId) {
      if (this.phase !== 'action') return '不在行动阶段';
      if (this.combatStage !== 'declare') return '战斗宣告已锁定，无法调整参战单位';
      const idx = this.declaredBattles.findIndex(b => b.id === battleId && b.status === 'pending');
      if (idx < 0) return '找不到该场已宣告战斗';
      const plan = this.declaredBattles[idx];
      const uIdx = plan.units.indexOf(unitId);
      if (uIdx < 0) return '该单位不在本场宣告战斗中';
      plan.units.splice(uIdx, 1);
      const u = this.unit(unitId);
      const uName = u ? u.name : unitId;
      if (!plan.units.length) {
        this.declaredBattles.splice(idx, 1);
        this.say('宣告', sideName(this.activeSide) + '移出 ' + uName + '，对 ' + plan.to + ' 的进攻宣告已撤销。', 'sys');
        return null;
      }
      const allUnits = plan.units.map(id => this.unit(id)).filter(x => x && x.loc);
      if (!allUnits.length) {
        this.declaredBattles.splice(idx, 1);
        this.say('宣告', sideName(this.activeSide) + '移出 ' + uName + '，对 ' + plan.to + ' 的进攻宣告已撤销。', 'sys');
        return null;
      }
      plan.froms = [...new Set(allUnits.map(x => x.loc))];
      const P = this.previewAttackUnits(allUnits, plan.to);
      plan.preview = { atk: P.atk, def: P.def, col: P.col };
      this.say('宣告', sideName(this.activeSide) + '从对 ' + plan.to + ' 的合攻中移出 ' + uName + '，剩余 ' + allUnits.length + ' 个单位（攻 ' + P.atk + ' : 防 ' + P.def + ' → ' + P.col + '）。', 'sys');
      return null;
    }

    cancelAttack(battleId) {
      if (this.phase !== 'action') return '不在行动阶段';
      if (this.combatStage !== 'declare') return '战斗宣告已锁定，无法撤销';
      const idx = this.declaredBattles.findIndex(b => b.id === battleId && b.status === 'pending');
      if (idx < 0) return '找不到该场已宣告战斗';
      const removed = this.declaredBattles.splice(idx, 1)[0];
      this.say('宣告', sideName(this.activeSide) + '撤销了进攻宣告：' + removed.froms.join('+') + ' → ' + removed.to + '。', 'sys');
      return null;
    }

    commitAttacks() {
      if (this.phase !== 'action') return '不在行动阶段';
      if (this.combatStage !== 'declare') return '已进入战斗结算';
      if (!this.declaredBattles.length) return '尚未宣告任何进攻';
      this.actionStarted = true;
      this.moveStarted = true;
      this.combatStage = 'resolve';
      this.say('战斗', sideName(this.activeSide) + '锁定 ' + this.declaredBattles.length + ' 场进攻宣告，开始按序逐场结算。', 'battle');
      this.startNextDeclaredBattle();
      return null;
    }

    startNextDeclaredBattle() {
      if (this.pending.length || this.battle) return;
      const side = this.activeSide, foe = enemyOf(side);
      while (true) {
        const plan = this.declaredBattles.find(b => b.status === 'pending');
        if (!plan) {
          this.declaredBattles = [];
          this.combatStage = 'declare';
          this.say('战斗', '本批进攻结算完毕，可继续移动其他单位、进攻其他目标格或结束行动。', 'sys');
          return;
        }
        const liveAttackers = plan.units.map(id => this.unit(id)).filter(u =>
          u && u.loc && u.side === side && u.activated && !u.attacked && this.bridgeAllowed(side, link(u.loc, plan.to)));
        const defenders = this.unitsAt(plan.to, foe);
        if (!liveAttackers.length || !defenders.length) {
          plan.status = 'cancelled';
          this.say('战斗', '宣告战斗（' + plan.froms.join('+') + ' → ' + plan.to + '）因' + (!defenders.length ? '目标格已无敌方单位' : '无可用进攻单位') + '自动取消。', 'rule');
          continue;
        }
        plan.status = 'active';
        for (const u of liveAttackers) u.attacked = true;
        const liveFroms = [...new Set(liveAttackers.map(u => u.loc))];
        plan.units = liveAttackers.map(u => u.id);
        plan.froms = liveFroms;
        const P = this.previewAttackUnits(liveAttackers, plan.to);
        plan.preview = { atk: P.atk, def: P.def, col: P.col };
        this.battle = {
          id: plan.id,
          kind: 'attack',
          froms: liveFroms,
          to: plan.to,
          foe: foe,
          col: P.col,
          atk: P.atk,
          def: P.def,
          atkDetail: P.A.detail,
          defDetail: P.Df.detail,
          result: null,
          attackers: liveAttackers.map(u => u.id),
          retreatQueue: [],
          retreatStep: null,
          retreatChecked: false,
          ezocPaid: false,
          advanceOffered: false,
        };
        const canInspire = !!(this.options && this.options.preCombatInspire
          && liveAttackers.some(u => u.generals && u.generals.length > 0)
          && (this.resources[side] || 0) >= 1);
        this.pushPending(side, 'roll',
          '战斗投骰：' + liveFroms.join('+') + ' 进攻 ' + plan.to + '（攻 ' + P.atk + ' : 防 ' + P.def + ' → 战力比 ' + P.col + '）',
          [{ v: 'roll', label: '投掷骰子' }],
          {
            kind: 'combat',
            battleId: plan.id,
            why: '进攻 ' + plan.to + '（' + P.atk + ':' + P.def + ' → ' + P.col + '）',
            rule: '战力比 ' + P.col + '（攻 ' + P.atk + ' : 防 ' + P.def + '）',
            froms: liveFroms,
            to: plan.to,
            attackers: liveAttackers.map(u => u.id),
            defenders: defenders.map(u => u.id),
            atk: P.atk,
            def: P.def,
            col: P.col,
            atkDetail: P.A.detail,
            defDetail: P.Df.detail,
            canInspire: canInspire,
          });
        return;
      }
    }

    crtName(r) {
      return { 'AE': 'AE（攻方损1）', '/': '无事发生', 'EX': 'EX（各损1）', 'DR': 'DR（守方撤退）', 'D1': 'D1（守方损1）', 'D1R': 'D1R（守方损1且余部退）', 'DE': 'DE（守方全灭）' }[r];
    }

    applyResult(result) {
      const b = this.battle, side = this.activeSide, foe = b.foe;
      const defenders = this.unitsAt(b.to, foe);
      const opts = list => list.map(u => ({ v: u.id, label: u.name }));
      if (result === 'AE') {
        const att = this.units.filter(u => b.attackers.indexOf(u.id) >= 0 && u.loc);
        if (att.length) this.pushPending(side, 'remove', '进攻被反杀！选择移除的攻方单位：', opts(att), {});
      } else if (result === 'EX') {
        const att = this.units.filter(u => b.attackers.indexOf(u.id) >= 0 && u.loc);
        if (att.length) this.pushPending(side, 'remove', '战果EX：攻方先移除1个单位：', opts(att), { then: 'defRemove' });
      } else if (result === 'DR') {
        b.retreatQueue = defenders.map(u => u.id);
      } else if (result === 'D1') {
        if (defenders.length) this.pushPending(foe, 'remove', '守方损失！选择移除的防守单位：', opts(defenders), {});
      } else if (result === 'D1R') {
        if (defenders.length) this.pushPending(foe, 'remove', '守方损失！选择移除的防守单位（其余撤退1格）：', opts(defenders), { then: 'retreatRest' });
      } else if (result === 'DE') {
        this.killUnitsBatch(defenders, 'DE守方全灭');
      }
      this.continueBattle();
    }

    /** 推进当前战斗：依次处理撤退（含满堆叠穿透与敌控区堆叠选择），全部结算完后询问战后挺进并收尾 */
    continueBattle() {
      const b = this.battle;
      if (!b || this.pending.length) return;

      // 1) 若某单位正处于穿透满堆叠的连续撤退步骤中，优先继续该单位撤退
      if (b.retreatStep) {
        const u = this.unit(b.retreatStep.unit);
        const visited = b.retreatStep.visited || (u && u.loc ? [u.loc] : []);
        if (!u || !u.loc) {
          b.retreatStep = null;
        } else {
          const info = this.retreatStepOptions(u, visited);
          const choices = info.options.map(o => ({
            v: o.hex,
            label: o.hex + (o.passThrough ? '（满堆叠，需继续再退1格）' : '') + (o.zoc && !b.ezocPaid ? '（入敌控区，将被移除）' : ''),
          }));
          if (!choices.length) choices.push({ v: '__die', label: '无路可退，就地被歼灭' });
          this.pushPending(u.side, 'retreat',
            u.name + ' 所在格 ' + u.loc + ' 超出堆叠上限，需继续再撤退 1 格：',
            choices, { unit: u.id, step: visited.length, visited: visited.slice() });
          return;
        }
      }

      // 清理队列中已不存在的单位
      b.retreatQueue = b.retreatQueue.filter(id => { const u = this.unit(id); return u && u.loc; });

      // 2) 2单位堆叠撤退前，核对全堆叠无路可退批量歼灭、规则 7.3（被迫撤入敌控区时由防守方自选移除哪1个）及单安全位优先权
      if (b.retreatQueue.length >= 2 && !b.ezocPaid && !b.retreatChecked) {
        b.retreatChecked = true;
        const u0 = this.unit(b.retreatQueue[0]);
        const info = this.retreatStepOptions(u0, [u0.loc]);
        if (!info.options.length) {
          const trappedIds = b.retreatQueue.slice();
          const units = trappedIds.map(id => this.unit(id)).filter(x => x && x.loc);
          b.retreatQueue = [];
          b.retreatStep = null;
          this.pushPending(u0.side, 'retreat',
            units.map(x => x.name).join('、') + ' 均无路可退，就地被歼灭：',
            [{ v: '__die', label: '无路可退，全堆叠就地被歼灭' }],
            { unit: u0.id, units: trappedIds, step: 1, visited: [u0.loc] });
          return;
        }
        if (info.options.length && info.mustEzoc) {
          const units = b.retreatQueue.map(id => this.unit(id));
          this.pushPending(u0.side, 'ezocRemove',
            '撤退必须进入敌方控制区，该堆叠需移除 1 个单位，请选择移除：',
            units.map(x => ({ v: x.id, label: x.name + (x.generals.length ? '（' + x.generals.map(g => g.name).join('、') + '）' : '') })),
            { hex: u0.loc });
          return;
        }
        if (info.options.length && !info.mustEzoc && this.safeRetreatCapacity(u0) === 1) {
          const units = b.retreatQueue.map(id => this.unit(id));
          this.pushPending(u0.side, 'retreatFirst',
            '仅有 1 个安全撤退位，请选择优先撤往安全格的单位（其余单位可能被迫撤入敌控区）：',
            units.map(x => ({ v: x.id, label: x.name + (x.generals.length ? '（' + x.generals.map(g => g.name).join('、') + '）' : '') })),
            { hex: u0.loc });
          return;
        }
      }

      // 3) 依次为撤退队列中的单位发起撤退选择
      while (b.retreatQueue.length) {
        const u = this.unit(b.retreatQueue.shift());
        if (!u || !u.loc) continue;
        const visited = [u.loc];
        const info = this.retreatStepOptions(u, visited);
        const choices = info.options.map(o => ({
          v: o.hex,
          label: o.hex + (o.passThrough ? '（满堆叠，需继续再退1格）' : '') + (o.zoc && !b.ezocPaid ? '（入敌控区，将被移除）' : ''),
        }));
        if (!choices.length) choices.push({ v: '__die', label: '无路可退，就地被歼灭' });
        b.retreatStep = { unit: u.id, visited: visited };
        this.pushPending(u.side, 'retreat', u.name + ' 需要撤退 1 格，选择撤退格：', choices, { unit: u.id, step: 1, visited: visited.slice() });
        return;
      }

      // 4) 战后挺进（规则 9.7：EX 不可挺进，炮击不可挺进，无视控制区但不可超堆叠）
      if (b.kind === 'attack' && ['DR', 'D1', 'D1R', 'DE'].indexOf(b.result) >= 0 && !b.advanceOffered
          && !this.unitsAt(b.to, b.foe).length) {
        b.advanceOffered = true;
        const cands = this.units.filter(u => b.attackers.indexOf(u.id) >= 0 && u.loc && !this.hasFixedGeneral(u)
          && this.bridgeAllowed(u.side, link(u.loc, b.to)));
        const cap = stackingMax(b.to) - this.unitsAt(b.to, this.activeSide).length;
        if (cands.length && cap > 0) {
          const options = cands.map(u => ({ v: u.id, label: u.name + ' 挺进' }));
          if (cap >= 2) for (let i = 0; i < cands.length; i++) for (let j = i + 1; j < cands.length; j++) {
            options.push({ v: cands[i].id + '+' + cands[j].id, label: cands[i].name + '＋' + cands[j].name + ' 挺进' });
          }
          options.push({ v: '__no', label: '不挺进' });
          this.pushPending(this.activeSide, 'advance', '守方格 ' + b.to + ' 已空，是否执行战后挺进（无视控制区）？', options, { to: b.to });
          return;
        }
      }

      // 5) 当前场次收尾
      if (b.id) {
        const plan = this.declaredBattles.find(p => p.id === b.id);
        if (plan && plan.status === 'active') plan.status = 'done';
      }
      this.battle = null;
      this.checkLujben();
    }

    /** 检查从满堆叠中转格 startHex 出发能否穿透满堆叠抵达一个未满格 */
    canRetreatReachOpen(u, startHex, visited, allowEzoc) {
      const side = u.side;
      const seen = new Set(visited);
      seen.add(startHex);
      const q = [startHex];
      while (q.length) {
        const cur = q.shift();
        for (const n of neighbors(cur)) {
          if (seen.has(n)) continue;
          if (!this.canRetreatStep(u, cur, n)) continue;
          if (!allowEzoc && this.enemyZOC(n, side)) continue;
          seen.add(n);
          const occ = this.unitsAt(n, side).filter(x => x.id !== u.id).length;
          if (occ < stackingMax(n)) return true;
          q.push(n);
        }
      }
      return false;
    }

    /** 计算从当前格出发不进入敌控区时可达的总空余堆叠容量（上限返回 2） */
    safeRetreatCapacity(u) {
      const side = u.side;
      const seen = new Set([u.loc]);
      const q = [u.loc];
      let cap = 0;
      while (q.length) {
        const cur = q.shift();
        for (const n of neighbors(cur)) {
          if (seen.has(n)) continue;
          if (!this.canRetreatStep(u, cur, n)) continue;
          if (this.enemyZOC(n, side)) continue;
          seen.add(n);
          const occ = this.unitsAt(n, side).filter(x => x.id !== u.id).length;
          const free = Math.max(0, stackingMax(n) - occ);
          cap += free;
          if (cap >= 2) return cap;
          if (occ >= stackingMax(n) || free === 1) q.push(n);
        }
      }
      return cap;
    }

    /** 计算单步撤退选项：优先纯非敌控路径（含穿透满堆叠）；若无安全路径才允许撤入敌控区 */
    retreatStepOptions(u, visited) {
      const vis = visited || [u.loc];
      const collect = allowEzoc => {
        const out = [];
        for (const n of neighbors(u.loc)) {
          if (vis.indexOf(n) >= 0) continue;
          if (!this.canRetreatStep(u, u.loc, n)) continue;
          const zoc = this.enemyZOC(n, u.side);
          if (!allowEzoc && zoc) continue;
          const full = this.unitsAt(n, u.side).filter(x => x.id !== u.id).length >= stackingMax(n);
          if (!full) {
            out.push({ hex: n, zoc: zoc, passThrough: false });
          } else if (this.canRetreatReachOpen(u, n, vis.concat([n]), allowEzoc)) {
            out.push({ hex: n, zoc: zoc, passThrough: true });
          }
        }
        return out;
      };
      const safe = collect(false);
      if (safe.length) return { mustEzoc: false, options: safe };
      const ezoc = collect(true);
      if (ezoc.length) return { mustEzoc: true, options: ezoc };
      return { mustEzoc: false, options: [] };
    }

    /** 兼容旧辅助调用 */
    retreatOptions(u) {
      return this.retreatStepOptions(u, [u.loc]).options;
    }

    doRetreat(unitId, hex, data) {
      const b = this.battle;
      if (hex === '__die' && data && Array.isArray(data.units) && data.units.length > 1) {
        if (b) b.retreatStep = null;
        const victims = data.units.map(id => this.unit(id)).filter(x => x && x.loc);
        if (victims.length) this.killUnitsBatch(victims, '无路可退');
        return;
      }
      const u = this.unit(unitId);
      if (!u || !u.loc) { if (b) b.retreatStep = null; return; }
      if (hex === '__die') {
        if (b) b.retreatStep = null;
        this.killUnit(u, '无路可退');
        return;
      }
      const from = u.loc;
      const fixed = u.generals.filter(g => g.fixed);
      if (fixed.length) {
        u.generals = u.generals.filter(g => !g.fixed);
        for (const g of fixed) this.captureFixed(g, u.side);
      }
      u.loc = hex;
      this.pushEvent({ type: 'retreat', side: u.side, unitId: u.id, unitName: u.name, from: from, to: hex });
      if (this.enemyZOC(hex, u.side) && b && !b.ezocPaid) {
        b.ezocPaid = true;
        b.retreatStep = null;
        this.killUnit(u, '撤入敌方控制区');
        return;
      }
      this.enterHex(u, hex);
      if (this.unitsAt(hex, u.side).length > stackingMax(hex)) {
        const prev = (b && b.retreatStep && b.retreatStep.unit === u.id && Array.isArray(b.retreatStep.visited))
          ? b.retreatStep.visited
          : (data && Array.isArray(data.visited) ? data.visited : [from]);
        const nextVis = prev.indexOf(hex) >= 0 ? prev.slice() : prev.concat([hex]);
        if (b) b.retreatStep = { unit: u.id, visited: nextVis };
        this.say('撤退', sideName(u.side) + ' ' + u.name + ' 穿过满堆叠格 ' + hex + '，需继续再退 1 格。', 'move');
        return;
      }
      if (b) b.retreatStep = null;
      this.say('撤退', sideName(u.side) + ' ' + u.name + ' 撤退到 ' + hex + '。', 'move');
    }

    // ---------- 炮击 ----------
    bombard(target) {
      if (this.phase !== 'action' || this.activeSide !== 'gov') return '只有政府军行动阶段可以炮击';
      if (this.turn < 3) return '第3回合起才可炮击';
      if (this.artilleryUsed) return '本回合已炮击';
      if (this.battle) return '当前有未结算的战斗，暂不可炮击';
      if (this.actionStarted || this.moveStarted) return '炮击须在行动阶段开始时、移动或进攻任何单位之前进行';
      if (this.combatStage !== 'declare' || this.declaredBattles.length > 0) return '已有进攻宣告时不能炮击';
      const arty = this.units.find(u => u.side === 'gov' && u.artillery && u.loc);
      if (!arty) return '野炮团不在图上';
      if (!isHex(target)) return '目标格无效';
      if (target === 'F1') return '青瓦台格不可炮击';
      if (hexDistance(arty.loc, target) > arty.artillery) return '超出炮击距离（' + arty.artillery + '格）';
      const defs = this.unitsAt(target, 'reb');
      if (!defs.length) return '目标格没有反叛军单位';
      this.artilleryUsed = true;
      this.battle = {
        kind: 'barrage',
        froms: [arty.loc],
        to: target,
        foe: 'reb',
        result: null,
        attackers: [],
        retreatQueue: [],
        retreatStep: null,
        retreatChecked: false,
        ezocPaid: false,
        advanceOffered: true,
      };
      this.pushPending('gov', 'roll',
        '金浦野炮炮击投骰：炮击 ' + target + '（1~4 无事 / 5 DR / 6 D1）',
        [{ v: 'roll', label: '投掷骰子' }],
        {
          kind: 'barrage',
          why: '金浦野炮炮击 ' + target,
          rule: '炮击表：1~4 无事 / 5 DR / 6 D1',
          from: arty.loc,
          to: target,
          col: 'barrage',
          defenders: defs.map(u => u.id),
        });
      return null;
    }

    // ---------- 待定决策与交互式投骰 ----------
    makePending(side, type, prompt, options, data) {
      return { id: 'd' + (this.decSeq++), side: side, type: type, prompt: prompt, options: options, data: data || {} };
    }
    pushPending(side, type, prompt, options, data) {
      this.pending.push(this.makePending(side, type, prompt, options, data));
    }
    unshiftPending(side, type, prompt, options, data) {
      this.pending.unshift(this.makePending(side, type, prompt, options, data));
    }
    currentPending() { return this.pending.length ? this.pending[0] : null; }

    /** 推进待定决策清空后的后续状态流 */
    continueFlow() {
      if (this.pending.length) return;
      if (this.phase === 'reinforce') {
        this.continueReinforce();
        if (this.pending.length) return;
      }
      if (this.battle) {
        this.continueBattle();
        if (this.pending.length) return;
      }
      if (this.endActionRequested || this.endMoveRequested) {
        this.continueEndAction();
        if (this.pending.length) return;
      }
      if (this.phase === 'action' && this.combatStage === 'resolve' && !this.battle) {
        this.startNextDeclaredBattle();
      }
    }

    /** 执行交互式玩家投骰（点数由服务端引擎安全生成） */
    executeRoll(side, decisionId, opts) {
      const p = this.currentPending();
      if (!p || p.type !== 'roll') return '当前没有待投骰决策';
      if (p.side !== side) return '不是你的投骰环节';
      if (decisionId && p.id !== decisionId) return '投骰决策编号不匹配';
      const d = p.data || {};
      const wantInspire = !!(opts && opts.inspire);
      if (wantInspire && d.kind === 'combat') {
        const bCheck = this.battle;
        const liveAtt = bCheck ? bCheck.attackers.map(id => this.unit(id)).filter(u => u && u.loc) : [];
        if (!(this.options && this.options.preCombatInspire)) return '当前对局未开启「14.2 战前激励」可选规则';
        if (p.side !== this.activeSide) return '只有进攻方可使用战前激励';
        if (!liveAtt.some(u => u.generals && u.generals.length > 0)) return '参战攻方单位没有绑定将领，不能使用战前激励';
        if ((this.resources[p.side] || 0) < 1) return '资源不足，无法使用战前激励';
      }
      this.pending.shift();
      const v = this.nextDie();

      switch (d.kind) {
        case 'gentleman': {
          const u = this.unit(d.unitId);
          const passed = v >= d.need;
          this.recordRoll(p.side, sideName(p.side), 'gentleman', d.why || '君子协定', v,
            passed ? '通过（正常登场）' : '未过（推迟至第' + (this.turn + 1) + '回合）',
            { unitId: d.unitId, unitName: d.unitName, entry: d.entry, need: d.need, passed: passed });
          if (!passed) {
            if (u) u.arrival = this.turn + 1;
            this.say('规则', sideName(p.side) + '掷出 ' + v + '，君子协定未过，' + d.unitName + '推迟到第' + (this.turn + 1) + '回合登场。', 'rule');
          } else {
            this.say('规则', sideName(p.side) + '掷出 ' + v + '，君子协定通过。', 'rule');
            if (u && !u.loc && !u.dead) this.placeReinforcement(u);
          }
          break;
        }
        case 'lujben': {
          const safe = v >= 5;
          const lujben = this.unit('g3');
          const free = h => !this.unitsAt(h, 'reb').length && this.occupant[h] !== 'reb' && this.unitsAt(h, 'gov').length < stackingMax(h);
          const canRetreat = !safe && lujben && lujben.loc === 'G5';
          const autoH3 = canRetreat && free('H3');
          const dests = (canRetreat && !autoH3) ? ['G4', 'H4'].filter(free) : [];
          const outcome = safe
            ? '无事发生'
            : autoH3
              ? '触发撤离（自动撤往 H3 首警司）'
              : (dests.length ? '触发撤离（H3 不可用，请选择 G4/H4）' : '无可用目标格，留在原地');
          this.recordRoll('gov', '政府军', 'lujben', d.why || '陆本撤离判定', v, outcome,
            { hex: 'G5', need: 5, passed: safe, autoDest: autoH3 ? 'H3' : null, dests: autoH3 ? ['H3'] : dests });
          if (safe) {
            this.say('规则', '陆本撤离判定掷出 ' + v + '，无事发生。', 'rule');
          } else if (autoH3) {
            const from = lujben.loc;
            const genNames = lujben.generals.length ? '（' + lujben.generals.map(g => g.name).join('、') + '）' : '';
            lujben.loc = 'H3';
            this.pushEvent({ type: 'retreat', side: lujben.side, unitId: lujben.id, unitName: lujben.name, from: from, to: 'H3' });
            this.enterHex(lujben, 'H3');
            this.say('规则', '陆本撤离！掷出 ' + v + '（<5），陆军本部直属' + genNames + '自动撤往 H3（首警司）。', 'rule');
          } else if (!dests.length) {
            this.say('规则', '陆本撤离判定掷出 ' + v + '，但 H3/G4/H4 均不可用，陆军本部直属留在原地。', 'rule');
          } else {
            this.unshiftPending('gov', 'lujbenDest',
              '陆本撤离！掷出 ' + v + '，H3（首警司）不可用，选择陆军本部直属（尹诚敏）撤往的目标格：',
              dests.map(h => ({ v: h, label: h + '（' + (D.HEXES[h].name || '山地') + '）' })),
              { unitId: 'g3', roll: v });
          }
          break;
        }
        case 'escape': {
          const escaped = v <= 4;
          const cands = escaped ? this.units.filter(x => x.side === d.side && x.loc && !x.dead && hexDistance(x.loc, d.hex) <= 2) : [];
          this.recordRoll(d.side, d.general.name, 'escape', d.why || '将领逃脱判定', v,
            !escaped ? '逃脱失败（阵亡/被俘）' : (cands.length ? '逃脱成功（请选择绑定单位）' : '两格内无己方单位（阵亡/被俘）'),
            { general: d.general.name, hex: d.hex, need: 4, escaped: escaped && cands.length > 0 });
          if (!escaped) {
            this.say('将领', d.general.name + ' 逃脱判定掷出 ' + v + '（>4）。', 'kill');
            this.generalDies(d.general, d.side);
          } else if (!cands.length) {
            this.say('将领', d.general.name + ' 掷出 ' + v + '，但两格内没有己方单位。', 'kill');
            this.generalDies(d.general, d.side);
          } else {
            this.say('将领', d.general.name + ' 逃脱判定掷出 ' + v + '（≤4），逃脱成功！', 'kill');
            this.unshiftPending(d.side, 'escape',
              d.general.name + ' 掷出 ' + v + '，逃脱成功！选择要转移绑定到的己方单位：',
              cands.map(x => ({
                v: x.id,
                label: x.name + ' @' + x.loc + (this.hasFixedGeneral(x) ? '（含不可移动将领）' : ''),
              })),
              { general: d.general, roll: v });
          }
          break;
        }
        case 'barrage': {
          const b = this.battle;
          const result = D.CRT.barrage[v - 1];
          const defs = this.unitsAt(d.to, 'reb');
          this.recordRoll('gov', '政府军', 'barrage', d.why || ('金浦野炮炮击 ' + d.to), v, this.crtName(result),
            { from: d.from, to: d.to, col: 'barrage', result: result });
          this.say('炮击', '金浦野炮炮击 ' + d.to + '，掷出 ' + v + ' → ' + this.crtName(result), 'battle');
          this.lastBattle = { from: d.from || null, froms: d.from ? [d.from] : [], to: d.to, col: '炮击', die: v, result: result };
          this.pushEvent({ type: 'barrage', side: 'gov', from: d.from || null, to: d.to, die: v, result: result });
          if (b) {
            b.result = result;
            if (result === 'DR') b.retreatQueue = defs.map(u => u.id);
            else if (result === 'D1' && defs.length) {
              this.pushPending('reb', 'remove', '炮击命中！选择移除的单位：', defs.map(u => ({ v: u.id, label: u.name })), {});
            }
          }
          break;
        }
        case 'combat': {
          const b = this.battle;
          if (!b) break;
          const inspired = wantInspire;
          const rawV = v;
          const effV = inspired ? Math.max(1, rawV - 1) : rawV;
          if (inspired) this.resources[p.side] -= 1;
          const result = D.CRT[b.col][effV - 1];
          b.result = result;
          const plan = this.declaredBattles.find(x => x.id === b.id);
          if (plan) {
            plan.die = effV;
            plan.result = result;
            if (inspired) {
              plan.rawDie = rawV;
              plan.inspired = true;
            }
          }
          const rollCtx = {
            battleId: b.id, froms: b.froms, to: b.to,
            atk: b.atk, def: b.def, col: b.col, result: result,
          };
          if (inspired) {
            rollCtx.rawDie = rawV;
            rollCtx.effDie = effV;
            rollCtx.inspired = true;
          }
          const rec = this.recordRoll(p.side, sideName(p.side), 'combat', d.why || ('进攻 ' + b.to), effV, this.crtName(result), rollCtx);
          if (inspired) {
            rec.rawV = rawV;
            rec.inspired = true;
          }
          const dieDesc = inspired
            ? ('原骰 ' + rawV + ' -1（战前激励）→ 有效 ' + effV)
            : ('掷出 ' + effV);
          this.say('战斗', b.froms.join('+') + ' 进攻 ' + b.to + '：攻方 ' + b.atk + '（' + b.atkDetail.join(', ') + '） vs 守方 ' + b.def + '（' + b.defDetail.join(', ') + '）＝' + b.col + '，' + dieDesc + ' → ' + this.crtName(result), 'battle');
          const lastB = { id: b.id, from: b.froms[0], froms: b.froms, to: b.to, col: b.col, die: effV, result: result, inspired: inspired };
          if (inspired) lastB.rawDie = rawV;
          this.lastBattle = lastB;
          const ev = { type: 'combat', side: p.side, froms: b.froms.slice(), to: b.to, col: b.col, die: effV, result: result };
          if (inspired) {
            ev.rawDie = rawV;
            ev.inspired = true;
          }
          this.pushEvent(ev);
          this.applyResult(result);
          break;
        }
      }
      this.continueFlow();
      return null;
    }

    resolve(decisionId, choice, opts) {
      const p = this.pending[0];
      if (!p || p.id !== decisionId) return '待定项不存在';
      if (p.type === 'roll') {
        if (choice !== 'roll' && choice !== 'roll_inspire') return '无效选项';
        return this.executeRoll(p.side, decisionId, { inspire: choice === 'roll_inspire' || !!(opts && opts.inspire) });
      }
      if (!p.options.some(o => o.v === choice)) return '无效选项';
      this.pending.shift();
      const d = p.data, b = this.battle;
      switch (p.type) {
        case 'bindGeneral': {
          const t = this.unit(choice);
          if (t && t.loc) {
            t.generals.push(d.general);
            this.say('部署', '开局将领绑定：' + d.general.name + ' 绑定到 ' + t.name + '（' + t.loc + '）。', 'sys');
          }
          break;
        }
        case 'lujbenDest': {
          const lujben = this.unit(d.unitId || 'g3');
          if (lujben && lujben.loc) {
            const from = lujben.loc;
            const genNames = lujben.generals.length ? '（' + lujben.generals.map(g => g.name).join('、') + '）' : '';
            lujben.loc = choice;
            this.pushEvent({ type: 'retreat', side: lujben.side, unitId: lujben.id, unitName: lujben.name, from: from, to: choice });
            this.enterHex(lujben, choice);
            this.say('规则', '陆本撤离！掷出 ' + d.roll + '，陆军本部直属' + genNames + '撤往 ' + choice + '。', 'rule');
          }
          break;
        }
        case 'ezocRemove': {
          const victim = this.unit(choice);
          if (b) {
            b.ezocPaid = true;
            b.retreatQueue = b.retreatQueue.filter(id => id !== choice);
          }
          if (victim && victim.loc) this.killUnit(victim, '撤入敌方控制区');
          break;
        }
        case 'retreatFirst': {
          if (b) {
            b.retreatQueue = [choice].concat(b.retreatQueue.filter(id => id !== choice));
          }
          break;
        }
        case 'remove': {
          this.killUnit(this.unit(choice), '战斗损失');
          if (d.then === 'defRemove' && b) {
            const defs = this.unitsAt(b.to, b.foe);
            if (defs.length) this.pushPending(b.foe, 'remove', '战果EX：守方移除1个单位：', defs.map(x => ({ v: x.id, label: x.name })), {});
          } else if (d.then === 'retreatRest' && b) {
            b.retreatQueue = this.unitsAt(b.to, b.foe).map(x => x.id);
          }
          break;
        }
        case 'retreat': this.doRetreat(d.unit, choice, d); break;
        case 'escape': {
          const t = this.unit(choice);
          if (t && t.loc && !t.dead && t.side === p.side) {
            t.generals.push(d.general);
            const rollTxt = d.roll != null ? '（逃脱判定掷出 ' + d.roll + '）' : '';
            this.say('将领', d.general.name + rollTxt + ' 转移绑定到 ' + t.name + '（' + t.loc + '）。', 'kill');
          } else {
            this.generalDies(d.general, p.side);
          }
          break;
        }
        case 'advance': {
          if (choice !== '__no') {
            for (const id of choice.split('+')) {
              const u = this.unit(id);
              if (!u || !u.loc) continue;
              const from = u.loc;
              u.loc = d.to;
              this.pushEvent({ type: 'advance', side: u.side, unitId: u.id, unitName: u.name, from: from, to: d.to });
              this.enterHex(u, d.to);
              this.say('挺进', sideName(u.side) + ' ' + u.name + ' 挺进 ' + d.to + '。', 'move');
            }
          }
          break;
        }
        case 'trim': {
          this.killUnit(this.unit(choice), '堆叠超限');
          const mine = this.unitsAt(d.hex, p.side);
          if (mine.length > stackingMax(d.hex)) {
            this.pushPending(p.side, 'trim', d.hex + ' 仍超限，继续移除：', mine.map(x => ({ v: x.id, label: x.name })), { hex: d.hex });
          }
          break;
        }
      }
      this.continueFlow();
      return null;
    }

    // ---------- 玩家动作入口 ----------
    action(side, act) {
      act = act || {};
      if (act.type === 'chat') {
        const t = String(act.text || '').slice(0, 120);
        if (t) this.say(sideName(side), t, 'chat');
        return null;
      }
      if (this.phase === 'over') return '对局已结束';
      if (act.type === 'resign') {
        if (side !== 'gov' && side !== 'reb') return '无效阵营';
        if (this.phase === 'lobby') return '对局尚未开始';
        this.pending = []; this.battle = null;
        this.declaredBattles = []; this.reinforceQueue = [];
        this.combatStage = 'declare';
        this.activeSide = null;
        this.endActionRequested = false; this.endMoveRequested = false;
        this.endScore = null; this.endScoreDetail = null;
        this.winner = enemyOf(side);
        this.phase = 'over';
        this.say('终局', sideName(side) + '认输。', 'end');
        this.pushEvent({ type: 'turnChange', side: this.winner, phase: 'over' });
        return null;
      }
      const pend = this.currentPending();
      if (pend) {
        if (act.type === 'roll') return this.executeRoll(side, act.id, { inspire: !!act.inspire });
        if (act.type === 'resolve') {
          if (pend.side !== side) return '不是你的待定决策';
          return this.resolve(act.id, act.choice, { inspire: !!act.inspire });
        }
        return '有待定决策未处理（' + pend.prompt + '）';
      }
      switch (act.type) {
        case 'setOptions': {
          if (this.phase !== 'lobby') return '对局已开始，无法修改可选规则';
          if (!this.options) this.options = { govLowRes: false, preCombatInspire: false };
          const prevReady = !!(this.ready.gov || this.ready.reb);
          if (act.govLowRes !== undefined) this.options.govLowRes = !!act.govLowRes;
          if (act.preCombatInspire !== undefined) this.options.preCombatInspire = !!act.preCombatInspire;
          this.resources.gov = this.govStartResources();
          const enabled = [];
          if (this.options.govLowRes) enabled.push('14.1 政府军资源不足（每回合5点）');
          if (this.options.preCombatInspire) enabled.push('14.2 战前激励');
          let msg = sideName(side) + '设置可选规则：' + (enabled.length ? enabled.join('、') : '均关闭（标准规则）') + '。';
          if (prevReady) {
            this.ready = { gov: false, reb: false };
            msg += '准备状态已重置，请双方重新确认准备。';
          }
          this.say('系统', msg, 'sys');
          return null;
        }
        case 'ready': {
          if (this.phase !== 'lobby') return '对局已开始';
          if (this.ready[side]) return null;
          this.ready[side] = true;
          this.say('系统', sideName(side) + '已准备。', 'sys');
          if (this.ready.gov && this.ready.reb) this.startGame();
          return null;
        }
        case 'bid': {
          if (this.phase !== 'bid') return '不在竞价阶段';
          if (this.bids[side] != null) return '已提交';
          if (typeof act.n === 'boolean' || Array.isArray(act.n) || act.n === null || act.n === '') return '投入点数须为 1~4 的整数';
          const n = Number(act.n);
          if (!Number.isInteger(n) || n < 1 || n > 4) return '投入点数须为 1~4 的整数';
          if (n > this.resources[side]) return '资源不足';
          this.bids[side] = n;
          if (this.bids.gov != null && this.bids.reb != null) {
            const g = this.bids.gov, r = this.bids.reb;
            this.resources.gov -= g; this.resources.reb -= r;
            this.initDiff = Math.abs(g - r);
            const first = g > r ? 'gov' : 'reb';
            this.say('竞价', '政府军暗扣 ' + g + ' 点，反叛军暗扣 ' + r + ' 点。' + (g === r ? '点数相同，反叛军先手。' : sideName(first) + '先手。') + (this.initDiff >= 2 ? '差值≥2，先手方本回合移动无视敌方控制区' + (this.initDiff >= 3 ? '，且弱攻击力视作正常' : '') + '。' : ''), 'sys');
            this.pushEvent({ type: 'bidReveal', gov: g, reb: r, winner: first, diff: this.initDiff });
            this.startSideTurn(first);
          }
          return null;
        }
        case 'activate': {
          if (this.phase !== 'activate') return '不在激活阶段';
          if (side !== this.activeSide) return '不是你的行动回合';
          if (act.units != null && !Array.isArray(act.units)) return '激活单位参数无效';
          const ids = [...new Set(act.units || [])];
          if (!ids.length) {
            this.say('阶段', sideName(side) + '跳过激活。', 'sys');
            this.beginReinforce(side);
            return null;
          }
          let str = 0;
          for (const id of ids) {
            const u = this.unit(id);
            if (!u || u.side !== side || !u.loc) return '单位无效：' + id;
            if (u.activated) return u.name + ' 已处于激活状态';
            str += u.atk; // 激活按印刷战斗力（弱攻击力照常计）
          }
          const cost = Math.ceil(str / 5);
          if (cost > this.resources[side]) return '资源不足：需要 ' + cost + ' 点，剩余 ' + this.resources[side] + ' 点';
          this.resources[side] -= cost;
          for (const id of ids) this.unit(id).activated = true;
          this.say('激活', sideName(side) + '花费 ' + cost + ' 点资源激活 ' + ids.length + ' 个单位（合计' + str + '战力）。', 'sys');
          this.beginReinforce(side);
          return null;
        }
        case 'move': {
          if (side !== this.activeSide) return '不是你的行动回合';
          const target = act.to || (Array.isArray(act.path) && act.path[act.path.length - 1]);
          return this.doMove(act.unit, target);
        }
        case 'endAction': {
          if (side !== this.activeSide) return '不是你的行动回合';
          return this.endAction();
        }
        case 'endMove':
        case 'endCombat': {
          return '移动与战斗已合并为行动阶段，请使用 endAction 结束本回合行动';
        }
        case 'bombard': {
          if (side !== 'gov') return '只有政府军可以炮击';
          return this.bombard(act.target);
        }
        case 'rebindGeneral': {
          return this.rebindGeneral(side, act.fromUnit, act.toUnit, act.general);
        }
        case 'declareAttack': {
          if (side !== this.activeSide) return '不是你的行动回合';
          return this.declareAttack(act);
        }
        case 'removeAttackUnit': {
          if (side !== this.activeSide) return '不是你的行动回合';
          return this.removeAttackUnit(act.id, act.unit);
        }
        case 'cancelAttack': {
          if (side !== this.activeSide) return '不是你的行动回合';
          return this.cancelAttack(act.id);
        }
        case 'commitAttacks': {
          if (side !== this.activeSide) return '不是你的行动回合';
          return this.commitAttacks();
        }
        case 'attack': {
          return '行动阶段请先宣告进攻（declareAttack），再确认开始结算（commitAttacks）';
        }
        case 'roll': {
          return '当前没有待投骰决策';
        }
        case 'resolve': {
          return '没有待定决策';
        }
      }
      return '未知操作';
    }
  }

  return {
    Game: Game, neighbors: neighbors, hexDistance: hexDistance, link: link, zocLinked: zocLinked, OPEN: OPEN,
    moveCost: moveCost, stackingMax: stackingMax,
    colOf: colOf, rowOf: rowOf, idOf: idOf,
  };
});
