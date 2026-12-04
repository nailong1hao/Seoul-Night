/* API 集成回归测试：模拟两名玩家 + 观战者完整打完 6 回合
 * 覆盖：入座/在线锁定/大厅换边/观战权限/state vv 缓存/14.0可选规则(14.1+14.2)同步与重置准备/
 *       开局将领自选绑定/同格将领自由换绑(含宣告锁定校验)/
 *       激活→增援顺序与君子协定交互投骰/自由行动阶段(action)穿插移动与战斗/
 *       4单位分次宣告自动合并为1场合攻(6:2→3:1)/removeAttackUnit移出单单位/战前激励投骰(-1下限1)/
 *       同单位每回合限攻1次且战后不可移动/同目标格未战单位可续攻/
 *       陆本撤离交互投骰(H3可用直接自动撤往H3)/竞价校验与暗扣隐藏/金浦野炮投骰炮击/endAction与6回合终局
 *
 * 用法: node api-test.js [端口] [主机] [路径前缀]
 *   直连:   node api-test.js 7788
 *   经中转: node api-test.js 17788 your-relay.example.com x/123456   （先启动 server.js 与 relay.js）
 * 注意：前缀不要以 / 开头（git-bash 会把 /x/... 当 POSIX 路径改写成 X:/...），脚本内部会补斜杠。
 */
'use strict';
const http = require('http');

const PORT = parseInt(process.argv[2], 10) || 7788;
const HOST = process.argv[3] || '127.0.0.1';
const PREFIX = process.argv[4] ? '/' + process.argv[4].replace(/^\/+/, '') : '';
let fails = 0;
function ok(cond, msg) {
  if (cond) console.log('  PASS ' + msg);
  else { fails++; console.log('  FAIL ' + msg); }
}

function requestRaw(method, apiPath, rawBody, headers) {
  return new Promise((resolve, reject) => {
    const h = Object.assign({}, headers || {});
    if (rawBody != null && h['Content-Length'] === undefined) h['Content-Length'] = Buffer.byteLength(rawBody);
    const req = http.request({ host: HOST, port: PORT, path: PREFIX + apiPath, method: method, headers: h }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        try { parsed = JSON.parse(text); } catch (_) { }
        resolve({ code: res.statusCode, body: parsed, text: text, headers: res.headers });
      });
    });
    req.setTimeout(20000, () => req.destroy(new Error('请求超时: ' + method + ' ' + apiPath)));
    req.on('error', reject);
    if (rawBody != null) req.end(rawBody);
    else req.end();
  });
}

function post(op, body) {
  const data = Buffer.from(JSON.stringify(body || {}), 'utf8');
  return requestRaw('POST', '/api/' + op, data, { 'Content-Type': 'application/json' });
}

function getStateRaw(token, v) {
  const q = '/api/state?token=' + encodeURIComponent(token) + (v ? '&v=' + encodeURIComponent(v) : '');
  return requestRaw('GET', q);
}

async function getState(room, token) {
  const r = await getStateRaw(token);
  if (r.code !== 200 || !r.body || !r.body.exists) throw new Error('身份无效或获取状态失败');
  return r.body.state;
}

async function act(side, token, action) {
  const r = await post('action', { room: ROOM, token: token, action: action });
  if (r.code !== 200) throw new Error(side + ' ' + action.type + ' -> ' + ((r.body && r.body.error) || r.code));
  return r;
}

let ROOM = null, tokR = null, tokG = null, tokS = null;
let lastObservedRollId = 0;
let lujbenRollSeen = false;
let lujbenDestSeen = false;

async function resolvePendings(token, label, opts) {
  opts = opts || {};
  for (let i = 0; i < 40; i++) {
    const st = await getState(ROOM, token);
    const p = st.pending && st.pending[0];
    if (!p) return st;
    const tk = p.side === 'gov' ? tokG : tokR;
    if (p.type === 'roll') {
      const kind = p.data && p.data.kind;
      if (kind === 'lujben') lujbenRollSeen = true;
      const beforeSeq = st.rollSeq || 0;
      const wantInspire = !!(opts.inspireOnce && !opts._inspiredDone && kind === 'combat' && p.data && p.data.canInspire);
      if (wantInspire) opts._inspiredDone = true;
      await act(p.side, tk, wantInspire ? { type: 'roll', id: p.id, inspire: true } : { type: 'roll', id: p.id });
      const after = await getState(ROOM, token);
      if (after.lastRoll && after.lastRoll.id > lastObservedRollId) lastObservedRollId = after.lastRoll.id;
      if ((after.rollSeq || 0) <= beforeSeq) throw new Error('roll 后 rollSeq 未递增');
      if (wantInspire && opts.onInspiredRoll) opts.onInspiredRoll(after);
    } else if (p.type === 'lujbenDest') {
      lujbenDestSeen = true;
      // 优先选择非第一个格（若有多格可选）以验证玩家自选目标格
      const pick = p.options.length > 1 ? p.options[p.options.length - 1].v : p.options[0].v;
      await act(p.side, tk, { type: 'resolve', id: p.id, choice: pick });
      if (opts.onLujbenDest) opts.onLujbenDest(pick, p.options.map(o => o.v));
    } else {
      const pick = opts.choose ? opts.choose(p) : p.options[0].v;
      await act(p.side, tk, { type: 'resolve', id: p.id, choice: pick });
    }
  }
  throw new Error('待定决策循环超限（' + label + '）');
}

async function minimalHalfTurn(token, label, inActionPhase) {
  await resolvePendings(token, label);
  let st = await getState(ROOM, token);
  if (st.phase === 'over' || st.phase === 'bid') return;
  if (st.phase === 'activate') {
    await act(label, token, { type: 'activate', units: [] });
    st = await resolvePendings(token, label); // 增援阶段君子协定投骰等
  }
  if (st.phase === 'action') {
    if (inActionPhase) await inActionPhase();
    await resolvePendings(token, label);
    st = await getState(ROOM, token);
    if (st.phase === 'action') {
      await act(label, token, { type: 'endAction' });
      await resolvePendings(token, label); // 堆叠超限修剪等
    }
  }
}

(async () => {
  console.log('== 1. 选阵营入座、换边与接口边界 ==');
  // 前面的浏览器测试刚关页面时座位仍算在线（12 秒心跳窗口），等它们离线再入座
  async function joinWhenFree(side, name) {
    for (let i = 0; i < 25; i++) {
      const r = await post('join', { side: side, name: name });
      if (r.code !== 400) return r;
      await new Promise(res => setTimeout(res, 1000));
    }
    return post('join', { side: side, name: name });
  }
  const badJson = await requestRaw('POST', '/api/join', Buffer.from('{bad-json'), { 'Content-Type': 'application/json' });
  ok(badJson.code === 400, '非法 JSON 请求返回 400');

  const c = await joinWhenFree('reb', '测试-反叛军');
  ok(c.code === 200 && c.body.side === 'reb', '反叛军入座');
  ROOM = c.body.room;
  tokR = c.body.token;
  const dup = await post('join', { side: 'reb', name: '抢座' });
  ok(dup.code === 400, '在线座位不能被抢');

  const rs0 = await post('reset', { token: tokR });
  ok(rs0.code === 200, '新开一局（清掉之前的残局）');

  // 若政府军当前无人在线，顺便验证大厅换边（reb -> gov -> reb）与在线状态同步迁移
  const preStatus = (await requestRaw('GET', '/api/status')).body;
  if (!preStatus.players.gov || !preStatus.players.gov.online) {
    const sw1 = await post('side', { token: tokR, side: 'gov' });
    const sw2 = await post('side', { token: tokR, side: 'reb' });
    ok(sw1.code === 200 && sw1.body.side === 'gov' && sw2.code === 200 && sw2.body.side === 'reb', '大厅换边（reb↔gov）正常');
  }

  const j = await joinWhenFree('gov', '测试-政府军');
  ok(j.code === 200 && j.body.side === 'gov', '政府军入座');
  tokG = j.body.token;
  const swBusy = await post('side', { token: tokR, side: 'gov' });
  ok(swBusy.code === 400, '对方在线时大厅换边被拒绝');

  const s = await post('join', { side: 'spectator' });
  ok(s.code === 200 && s.body.side === 'spectator', '观战入座');
  tokS = s.body.token;
  const sr = await post('reset', { token: tokS });
  ok(sr.code === 403, '观战者不能重开对局');
  const sa = await post('action', { token: tokS, action: { type: 'ready' } });
  ok(sa.code === 403, '观战者不能执行对局动作');
  const badAct = await post('action', { token: tokR, action: null });
  ok(badAct.code === 400, '非法 action 参数返回 400');

  const statusRes = await requestRaw('GET', '/api/status');
  const status = statusRes.body;
  ok(statusRes.code === 200 && status.phase === 'lobby' && status.players.reb.name === '测试-反叛军' && Array.isArray(status.addresses), '座位状态接口返回双方与内网地址');

  // 验证 state 轮询 vv 缓存命中
  const rawS1 = await getStateRaw(tokR);
  const rawS2 = await getStateRaw(tokR, rawS1.body.version);
  ok(rawS1.code === 200 && rawS2.body && rawS2.body.unchanged === true, 'state 轮询版本未变时返回 unchanged');

  console.log('== 2. 大厅 14.0 可选规则、准备与开局将领自选绑定 + 同格自由换绑 ==');
  const specOpt = await post('action', { token: tokS, action: { type: 'setOptions', govLowRes: true } });
  ok(specOpt.code === 403, '观战者不能修改大厅可选规则');
  await act('reb', tokR, { type: 'ready' });
  await act('gov', tokG, { type: 'setOptions', govLowRes: true, preCombatInspire: true });
  let stOpt = await getState(ROOM, tokR);
  ok(stOpt.options && stOpt.options.govLowRes === true && stOpt.options.preCombatInspire === true && stOpt.resources.gov === 5,
    '大厅开启 14.1+14.2 同步生效，政府军资源立即变为 5');
  ok(stOpt.ready && stOpt.ready.reb === false && stOpt.ready.gov === false, '变更可选规则自动重置双方准备状态');

  await act('reb', tokR, { type: 'ready' });
  await act('gov', tokG, { type: 'ready' });
  let st = await getState(ROOM, tokR);
  ok(st.phase === 'activate' && st.activeSide === 'reb' && st.turn === 1, '第1回合反叛军先手（抢占先机）');
  ok(st.resources.gov === 5 && st.resources.reb === 6, '14.1 生效：第1回合政府军 5 点资源、反叛军 6 点资源');
  const lateOpt = await post('action', { room: ROOM, token: tokG, action: { type: 'setOptions', govLowRes: false } });
  ok(lateOpt.code === 400, '开局后禁止修改可选规则');
  ok(st.occupant && st.occupant.F2 === 'reb', '景福宫 F2 开局由反叛军占领');
  ok(st.pending && st.pending.length === 2 && st.pending[0].type === 'bindGeneral', '开局触发反叛军 F2 将领绑定决策（2项）');
  const skipBind = await post('action', { room: ROOM, token: tokR, action: { type: 'activate', units: [] } });
  ok(skipBind.code === 400, '完成开局将领绑定前不可跳过进入激活');
  // 全斗焕绑 r2、卢泰愚绑 r1（验证自选绑定真实生效）
  await act('reb', tokR, { type: 'resolve', id: st.pending[0].id, choice: 'r2' });
  st = await getState(ROOM, tokR);
  ok(st.pending && st.pending[0] && st.pending[0].type === 'bindGeneral', '第2位将领（卢泰愚）等待绑定');
  await act('reb', tokR, { type: 'resolve', id: st.pending[0].id, choice: 'r1' });
  st = await getState(ROOM, tokR);
  ok(st.units.find(u => u.id === 'r2').generals.some(g => g.name === '全斗焕')
    && st.units.find(u => u.id === 'r1').generals.some(g => g.name === '卢泰愚'), '开局将领自选绑定生效（全斗焕→r2，卢泰愚→r1）');
  // 验证 activate 阶段同格将领自由换绑（全斗焕 r2 -> r1 -> r2）
  await act('reb', tokR, { type: 'rebindGeneral', fromUnit: 'r2', toUnit: 'r1', general: '全斗焕' });
  st = await getState(ROOM, tokR);
  ok(st.units.find(u => u.id === 'r1').generals.length === 2 && st.units.find(u => u.id === 'r2').generals.length === 0,
    'activate 阶段同格将领换绑生效（全斗焕 r2→r1）');
  await act('reb', tokR, { type: 'rebindGeneral', fromUnit: 'r1', toUnit: 'r2', general: '全斗焕' });
  st = await getState(ROOM, tokR);
  ok(st.units.find(u => u.id === 'r2').generals.some(g => g.name === '全斗焕')
    && st.units.find(u => u.id === 'r1').generals.some(g => g.name === '卢泰愚'), '同格将领换回生效（全斗焕 r1→r2）');
  ok(!st.units.find(u => u.id === 'r4').loc && !st.units.find(u => u.id === 'r5').loc, '激活前第1回合增援尚未登场（激活→增援顺序）');

  console.log('== 3. 第1回合：激活→增援（君子协定交互投骰）→进入自由行动阶段(action) ==');
  // 激活 r1(1)+r2(2)+r3(2)+r11(2)=7 战力，花2点资源剩4点
  await act('reb', tokR, { type: 'activate', units: ['r1', 'r2', 'r3', 'r11'] });
  st = await getState(ROOM, tokR);
  ok(st.resources.reb === 4, '激活 1+2+2+2=7 战力花2点，剩4点');
  ok(st.phase === 'reinforce' && st.pending[0] && st.pending[0].type === 'roll' && st.pending[0].data.kind === 'gentleman', '激活后进入增援阶段并暂停等待君子协定投骰');
  const stGovRoll = await getState(ROOM, tokG);
  const stSpecRoll = await getState(ROOM, tokS);
  ok(stGovRoll.pending[0] && stGovRoll.pending[0].type === 'roll' && stSpecRoll.pending[0] && stSpecRoll.pending[0].type === 'roll', '待投骰上下文对对手和观战者同步可见');
  const wrongRoll = await post('action', { room: ROOM, token: tokG, action: { type: 'roll' } });
  ok(wrongRoll.code === 400, '非投骰方不能代投');
  await act('reb', tokR, { type: 'roll', id: st.pending[0].id });
  st = await getState(ROOM, tokR);
  ok(st.lastRoll && st.lastRoll.id === 1 && st.lastRoll.kind === 'gentleman' && st.lastRoll.v >= 1 && st.lastRoll.v <= 6, '交互投骰返回合法点数: ' + (st.lastRoll && st.lastRoll.v));
  const specAfterRoll = await getState(ROOM, tokS);
  ok(specAfterRoll.lastRoll && specAfterRoll.lastRoll.id === st.lastRoll.id && specAfterRoll.lastRoll.v === st.lastRoll.v, '观战者同步收到同一 lastRoll');
  ok(st.phase === 'action' && st.combatStage === 'declare' && st.units.find(u => u.id === 'r4').loc === 'A1' && st.units.find(u => u.id === 'r4').activated === true, '增援完成后直接进入自由行动阶段(action)且新登场单位默认激活');
  lastObservedRollId = st.lastRoll.id;

  console.log('== 4. 第1回合 action 阶段：满堆叠禁入 → 4单位自动合攻 → 待结算期间未参战单位移动并并入合攻 → 结算 → 战后穿插 → endAction ==');
  // 4.1 移动不可落脚已满堆叠格：G2 已有 r3+r11（平地满堆叠 2/2），F2 的 r1 不可移入 G2
  const moveIntoFull = await post('action', { room: ROOM, token: tokR, action: { type: 'move', unit: 'r1', to: 'G2' } });
  ok(moveIntoFull.code === 400, '移动不可落脚已满堆叠格（G2 已 2/2）');

  // 4.2 旧 attack 动作仍禁止
  const oldAtk = await post('action', { room: ROOM, token: tokR, action: { type: 'attack', froms: ['F2'], to: 'F1' } });
  ok(oldAtk.code === 400, '旧 attack 动作已禁止绕过宣告');

  // 4.3 先验证单场 declareAttack + cancelAttack 撤销，再分 4 次向同一目标格 F1 宣告 4 个单位自动合并为 1 场合攻 (6:2 -> 3:1)
  await act('reb', tokR, { type: 'declareAttack', units: ['r1'], to: 'F1' });
  st = await getState(ROOM, tokR);
  await act('reb', tokR, { type: 'cancelAttack', id: st.declaredBattles[0].id });
  st = await getState(ROOM, tokR);
  ok(st.declaredBattles.length === 0, 'cancelAttack 撤销进攻宣告成功');

  await act('reb', tokR, { type: 'declareAttack', units: ['r1'], to: 'F1' });
  const dupSame = await post('action', { room: ROOM, token: tokR, action: { type: 'declareAttack', units: ['r1'], to: 'F1' } });
  ok(dupSame.code === 400, '已在合攻中的单位不可重复添加');
  await act('reb', tokR, { type: 'declareAttack', units: ['r2'], to: 'F1' });
  await act('reb', tokR, { type: 'declareAttack', units: ['r3'], to: 'F1' });
  await act('reb', tokR, { type: 'declareAttack', units: ['r11'], to: 'F1' });
  st = await getState(ROOM, tokR);
  const b0 = st.declaredBattles && st.declaredBattles[0];
  ok(st.declaredBattles && st.declaredBattles.length === 1 && b0.units.length === 4, '4 个单位分 4 次宣告对 F1 自动合并为 1 场合攻');
  ok(b0.froms.indexOf('F2') >= 0 && b0.froms.indexOf('G2') >= 0 && b0.preview.atk === 6 && b0.preview.def === 2 && b0.preview.col === '3:1',
    '4 单位合攻战力比实时汇总准确（攻 ' + b0.preview.atk + ' : 防 ' + b0.preview.def + ' → ' + b0.preview.col + '）');

  // 4.4 有待结算宣告时：已参战单位禁止移动且禁止换绑将领，未参战的已激活单位可自由移动；且仍禁止 endAction
  const moveCommitted = await post('action', { room: ROOM, token: tokR, action: { type: 'move', unit: 'r3', to: 'G3' } });
  ok(moveCommitted.code === 400, '已加入待结算进攻宣告的单位（r3）禁止移动');
  const rebindCommitted = await post('action', { room: ROOM, token: tokR, action: { type: 'rebindGeneral', fromUnit: 'r2', toUnit: 'r1', general: '全斗焕' } });
  ok(rebindCommitted.code === 400, '已加入待结算进攻宣告的单位（r2/r1）禁止换绑将领');
  await act('reb', tokR, { type: 'move', unit: 'r4', to: 'A2' });
  st = await getState(ROOM, tokR);
  ok(st.units.find(u => u.id === 'r4').loc === 'A2' && st.declaredBattles.length === 1, '有待结算宣告期间，未参战单位 r4 仍可自由移动至 A2');
  const earlyEnd = await post('action', { room: ROOM, token: tokR, action: { type: 'endAction' } });
  ok(earlyEnd.code === 400, '有待结算进攻宣告时禁止 endAction');

  // 4.5 removeAttackUnit 移出 r11 与 r3，并验证移出后的未参战单位 r11 在待结算期间移至 G1(山地) 后可直接并入对 F1 的同一合攻！
  await act('reb', tokR, { type: 'removeAttackUnit', id: b0.id, unit: 'r11' });
  st = await getState(ROOM, tokR);
  ok(st.declaredBattles[0].units.length === 3 && st.declaredBattles[0].preview.atk === 5 && st.declaredBattles[0].preview.col === '2:1',
    'removeAttackUnit 移出 r11 后剩余 3 单位并重算战力比（5:2 → 2:1）');
  await act('reb', tokR, { type: 'removeAttackUnit', id: b0.id, unit: 'r3' });
  st = await getState(ROOM, tokR);
  ok(st.declaredBattles[0].units.length === 2 && st.declaredBattles[0].froms.length === 1 && st.declaredBattles[0].froms[0] === 'F2' && st.declaredBattles[0].preview.atk === 4,
    'removeAttackUnit 移出 r3 后自动收缩 froms 为 F2 并重算（4:2 → 2:1）');

  await act('reb', tokR, { type: 'move', unit: 'r11', to: 'G1' });
  await act('reb', tokR, { type: 'declareAttack', units: ['r11'], to: 'F1' });
  st = await getState(ROOM, tokR);
  const bMerged = st.declaredBattles[0];
  ok(st.declaredBattles.length === 1 && bMerged.units.length === 3 && bMerged.froms.indexOf('G1') >= 0 && bMerged.froms.indexOf('F2') >= 0 && bMerged.preview.atk === 5,
    '待结算期间未参战单位 r11 移至 G1 后直接并入对 F1 的同一场合攻（3 单位 5:2 → 2:1）');
  // 再移出 r11 留作后续第二波续攻验证（仅让 r1+r2 执行第一波）
  await act('reb', tokR, { type: 'removeAttackUnit', id: bMerged.id, unit: 'r11' });

  // 4.6 锁定并结算第一波进攻（r1+r2 -> F1），验证 14.2 战前激励投骰与结算完无缝回到自由 action 阶段
  const rollBeforeCombat = st.rollSeq || 0;
  const resBeforeInspire = st.resources.reb;
  await act('reb', tokR, { type: 'commitAttacks' });
  st = await getState(ROOM, tokR);
  ok(st.combatStage === 'resolve' && st.pending[0] && st.pending[0].type === 'roll' && st.pending[0].data.kind === 'combat', '锁定宣告后进入投骰结算');
  ok(st.pending[0].data.canInspire === true, '14.2 战前激励：含将领合攻且有资源时 canInspire=true');
  let inspiredSnapshot = null;
  st = await resolvePendings(tokR, 'reb-combat-wave1', {
    inspireOnce: true,
    onInspiredRoll: after => { inspiredSnapshot = after; },
  });
  ok(inspiredSnapshot && inspiredSnapshot.lastRoll && inspiredSnapshot.lastRoll.inspired === true
    && inspiredSnapshot.lastRoll.rawV >= 1 && inspiredSnapshot.lastRoll.rawV <= 6
    && inspiredSnapshot.lastRoll.v === Math.max(1, inspiredSnapshot.lastRoll.rawV - 1),
    '14.2 战前激励投骰生效（原骰 ' + (inspiredSnapshot && inspiredSnapshot.lastRoll.rawV) + ' → 有效 ' + (inspiredSnapshot && inspiredSnapshot.lastRoll.v) + '）');
  ok(inspiredSnapshot && inspiredSnapshot.resources.reb === resBeforeInspire - 1, '14.2 战前激励准确扣除 1 点资源');
  ok(st.phase === 'action' && st.combatStage === 'declare' && st.declaredBattles.length === 0, '战斗结算完毕自动回到自由 action 阶段（declare）');
  ok((st.rollSeq || 0) > rollBeforeCombat, '战斗交互投骰推进 rollSeq（' + rollBeforeCombat + ' -> ' + st.rollSeq + '）');

  // 4.7 验证已战斗单位（r1/r2）不可再移动且不可再进攻；若 F1 仍有守军，未战单位 r11 可再次攻打 F1！
  const liveAttacker = [st.units.find(u => u.id === 'r1'), st.units.find(u => u.id === 'r2')].find(u => u && u.loc);
  if (liveAttacker) {
    const moveAttacked = await post('action', { room: ROOM, token: tokR, action: { type: 'move', unit: liveAttacker.id, to: 'E2' } });
    ok(moveAttacked.code === 400, '已进攻过的单位（' + liveAttacker.id + '）本回合不可再移动');
  }
  const g10StillAtF1 = st.units.some(u => u.id === 'g10' && u.loc === 'F1');
  if (g10StillAtF1) {
    if (liveAttacker && liveAttacker.loc === 'F2') {
      const reAttackSameUnit = await post('action', { room: ROOM, token: tokR, action: { type: 'declareAttack', units: [liveAttacker.id], to: 'F1' } });
      ok(reAttackSameUnit.code === 400, '同一单位（' + liveAttacker.id + '）本回合只能战斗 1 次');
    }
    // 未战斗过的 r11 再次攻打同一目标格 F1（规则 9.1：一格可多次攻打）
    await act('reb', tokR, { type: 'declareAttack', units: ['r11'], to: 'F1' });
    await act('reb', tokR, { type: 'commitAttacks' });
    st = await resolvePendings(tokR, 'reb-combat-wave2');
    ok(st.phase === 'action' && st.combatStage === 'declare', '同一目标格 F1 可由未战单位 r11 发起第二波攻打并结算');
  } else {
    console.log('  INFO 第一波已清空 F1，继续执行战后自由穿插移动验证');
  }

  // 4.8 战斗后自由穿插继续移动未动单位 r3 (G2 -> G3)，同时触发陆本撤离投骰（H3 可用时自动撤往 H3，不弹 lujbenDest）！
  await act('reb', tokR, { type: 'move', unit: 'r3', to: 'G3' });
  st = await resolvePendings(tokR, 'reb-move-after-combat');
  ok(st.units.find(u => u.id === 'r3').loc === 'G3' && st.phase === 'action', '战斗结算后自由穿插移动 r3 至 G3 成功');
  ok(lujbenRollSeen && st.lujbenChecked === true, '移动至 G3 触发陆本撤离交互投骰');
  ok(!lujbenDestSeen, 'H3 可用时陆本撤离不弹出 lujbenDest 选格弹窗');
  const g3AfterLj = st.units.find(u => u.id === 'g3');
  const ljRoll = (st.dice || []).slice().reverse().find(x => x.kind === 'lujben');
  if (ljRoll && ljRoll.v < 5) {
    ok(g3AfterLj && g3AfterLj.loc === 'H3', '陆本撤离掷出 ' + ljRoll.v + '（<5），直接自动撤往 H3 首警司');
  } else {
    ok(g3AfterLj && g3AfterLj.loc === 'G5', '陆本撤离掷出 ' + (ljRoll ? ljRoll.v : '?') + '（≥5），陆军本部留在 G5');
  }

  // 4.9 旧 endMove / endCombat 拒绝，调用 endAction 结束行动
  const oldEndMove = await post('action', { room: ROOM, token: tokR, action: { type: 'endMove' } });
  const oldEndCombat = await post('action', { room: ROOM, token: tokR, action: { type: 'endCombat' } });
  ok(oldEndMove.code === 400 && oldEndCombat.code === 400, '旧 endMove/endCombat 已拒绝，统一使用 endAction');
  ok(st.log.some(l => l.who === '战斗' && /进攻/.test(l.text)), '战报包含战斗记录');
  await act('reb', tokR, { type: 'endAction' });
  await resolvePendings(tokR, 'reb-end-action');

  console.log('== 5. 第1回合：政府军（含君子协定投骰与 endAction） ==');
  st = await getState(ROOM, tokG);
  ok(st.activeSide === 'gov' && st.phase === 'activate', '轮到政府军激活');
  await minimalHalfTurn(tokG, 'gov');
  st = await getState(ROOM, tokG);
  ok(st.turn === 2 && st.phase === 'bid', '进入第2回合竞价阶段');
  ok(st.resources.gov === 5 && st.resources.reb === 6, '14.1 持续生效：第2回合政府军 5 点资源、反叛军 6 点资源');

  console.log('== 6. 第2回合：竞价校验与暗扣视图隐藏 ==');
  const badBid = await post('action', { room: ROOM, token: tokR, action: { type: 'bid', n: 1.5 } });
  ok(badBid.code === 400, '竞价拒绝小数 1.5');
  await act('reb', tokR, { type: 'bid', n: 2 });
  const govBidView = await getState(ROOM, tokG);
  const specBidView = await getState(ROOM, tokS);
  ok(govBidView.bids.reb === 'hidden' && specBidView.bids.reb === 'hidden', '暗扣竞价对对手和观战者隐藏');
  await act('gov', tokG, { type: 'bid', n: 1 });
  st = await getState(ROOM, tokR);
  ok(st.phase === 'activate' && st.turn === 2, '竞价后开始行动');
  await minimalHalfTurn(st.activeSide === 'reb' ? tokR : tokG, st.activeSide);
  let st2 = await getState(ROOM, tokG);
  if (st2.phase !== 'bid' && st2.phase !== 'over') {
    const t2 = st2.activeSide === 'gov' ? tokG : tokR;
    await minimalHalfTurn(t2, st2.activeSide);
  }
  st2 = await getState(ROOM, tokG);
  ok(st2.turn === 3, '进入第3回合');

  console.log('== 7. 第3~6回合：走完流程（含金浦野炮交互投骰） ==');
  for (let t = 3; t <= 6; t++) {
    for (let half = 0; half < 2; half++) {
      const sCur = await getState(ROOM, tokG);
      if (sCur.phase === 'over') break;
      if (sCur.phase === 'bid') {
        await act('reb', tokR, { type: 'bid', n: 1 });
        await act('gov', tokG, { type: 'bid', n: 1 });
      }
      const s2 = await getState(ROOM, tokR);
      if (s2.phase === 'over') break;
      const tk = s2.activeSide === 'reb' ? tokR : tokG;
      const lb = s2.activeSide === 'reb' ? 'reb' : 'gov';
      await minimalHalfTurn(tk, lb, async () => {
        if (lb === 'gov' && s2.turn >= 3) {
          const cur = await getState(ROOM, tokG);
          const arty = cur.units.find(u => u.artillery && u.loc);
          if (arty) {
            const target = Object.keys(require('./public/engine-data.js').HEXES).find(h => h !== 'F1'
              && require('./public/engine.js').hexDistance(arty.loc, h) <= arty.artillery
              && cur.units.some(u => u.loc === h && u.side === 'reb'));
            if (target) {
              try {
                await act('gov', tokG, { type: 'bombard', target: target });
                await resolvePendings(tokG, 'gov-bombard');
                console.log('  炮击 ' + target + '（交互投骰）完成');
              } catch (e) {
                console.log('  (炮击跳过: ' + e.message + ')');
              }
            }
          }
        }
      });
    }
  }
  const fin = await getState(ROOM, tokG);
  ok(fin.phase === 'over', '对局结束');
  ok(fin.rollSeq >= 3, '全程累计交互投骰次数正常: rollSeq=' + fin.rollSeq);
  console.log('  终局: winner=' + fin.winner + ' score=' + fin.endScore);
  ok(fin.winner === 'gov' || fin.winner === 'reb' || fin.winner === 'draw', '胜负已判定');

  console.log('== 8. 服务端路由、编码、请求体上限与静态安全头边界 ==');
  const unknownOp = await requestRaw('GET', '/api/no_such_op');
  ok(unknownOp.code === 404, '未知 /api/* 接口返回 404（非 403）');
  const wrongGet = await requestRaw('GET', '/api/join');
  ok(wrongGet.code === 405 && /POST/.test(String(wrongGet.headers.allow || '')), 'GET /api/join 返回 405 与 Allow 头');
  const wrongPost = await requestRaw('POST', '/api/status', Buffer.from('{}'), { 'Content-Type': 'application/json' });
  ok(wrongPost.code === 405 && /GET/.test(String(wrongPost.headers.allow || '')), 'POST /api/status 返回 405 与 Allow 头');
  const headStatus = await requestRaw('HEAD', '/api/status');
  ok(headStatus.code === 200 && headStatus.text === '', 'HEAD /api/status 返回 200 且空体');
  const badUtf8 = await requestRaw('POST', '/api/join', Buffer.from([0xff, 0xfe, 0xfd]), { 'Content-Type': 'application/json' });
  ok(badUtf8.code === 400, '畸形 UTF-8 请求体返回 400');
  const bigBody = Buffer.alloc(70000, 'a');
  try {
    const tooLarge = await requestRaw('POST', '/api/join', bigBody, { 'Content-Type': 'application/json' });
    ok(tooLarge.code === 413, '超大请求体（>64KB）返回 413');
  } catch (e) {
    // 服务端主动关闭大连接时客户端可能触发 ECONNRESET，但理想应先收到 413
    ok(false, '超大请求体触发连接异常: ' + e.message);
  }
  const trav1 = await requestRaw('GET', '/..%2fserver.js');
  ok(trav1.code >= 400 && trav1.code < 500, '路径穿越 /..%2fserver.js 被拦截（HTTP ' + trav1.code + '）');
  const trav2 = await requestRaw('GET', '/%5cserver.js');
  ok(trav2.code >= 400 && trav2.code < 500, '反斜杠路径 /%5cserver.js 被拦截（HTTP ' + trav2.code + '）');
  const idxRes = await requestRaw('GET', '/index.html');
  ok(idxRes.code === 200 && (!PREFIX ? idxRes.headers['x-content-type-options'] === 'nosniff' : true), '静态页面正常返回并携带 X-Content-Type-Options: nosniff');

  console.log(fails ? ('有 ' + fails + ' 项失败') : '全部通过');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('测试异常: ' + e.message); process.exit(2); });
