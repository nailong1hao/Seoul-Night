/* 引擎规则回归（不需要启动服务器）：node engine-test.js */
'use strict';
const D = require('./public/engine-data.js');
const E = require('./public/engine.js');

let fails = 0;
function ok(cond, msg) {
  if (cond) console.log('  PASS ' + msg);
  else { fails++; console.log('  FAIL ' + msg); }
}
function fresh() {
  const g = new E.Game();
  g.phase = 'action'; g.turn = 3; g.activeSide = 'reb'; g.firstSide = null;
  return g;
}
function place(g, id, hex, extra) {
  const u = g.unit(id);
  u.loc = hex; u.dead = false; u.activated = true; u.moved = false; u.attacked = false;
  Object.assign(u, extra || {});
  return u;
}
function clear(g) { for (const u of g.units) { u.loc = null; u.dead = false; } }
function setRng(g, seq) {
  const arr = seq.slice();
  g._rng = () => (arr.length ? arr.shift() : 1);
}

console.log('== 1. 地图：河边与桥 ==');
const L = E.link;
ok(L('A4', 'A5') && L('A4', 'A5').id === 'haengju', 'A4–A5 经幸州大桥连通');
ok(L('B4', 'B5') && L('B4', 'B5').id === 'hangang2', 'B4–B5 经第二汉江大桥连通');
ok(L('D6', 'E6') && L('D6', 'E6').id === 'hangang1', 'D6–E6 经第一汉江大桥连通');
ok(L('C5', 'D4') && L('C5', 'C6') && L('C5', 'D4').id === 'seoul', 'C5 首尔大桥格通 D4、C6');
ok(!L('C5', 'B4') && !L('C5', 'C4') && !L('C5', 'B5') && !L('C5', 'D5'), 'C5 与其它相邻格不通（规则 8.1 注）');
ok(E.neighbors('D5').every(n => !L('D5', n)), 'D5 水面不可进入');
ok(!L('A5', 'B4') && !L('E6', 'E7') && !L('F6', 'F7') && !L('I5', 'I6'), '河边不可通过');
ok(L('A4', 'B4') === E.OPEN && L('F5', 'F6') === E.OPEN && L('E6', 'F6') === E.OPEN, '同岸相邻格正常连通');
const seen = new Set(['A1']), q = ['A1'];
while (q.length) { const h = q.shift(); for (const n of E.neighbors(h)) if (!seen.has(n) && L(h, n) === E.OPEN) { seen.add(n); q.push(n); } }
const NORTH = 'A1 A2 A3 A4 B1 B2 B3 B4 C1 C2 C3 C4 D1 D2 D3 D4 E1 E2 E3 E4 E5 E6 F1 F2 F3 F4 F5 F6 G1 G2 G3 G4 G5 G6 H1 H2 H3 H4 H5 I1 I2 I3 I4 I5'.split(' ');
ok(seen.size === NORTH.length && NORTH.every(h => seen.has(h)), '不过桥时北岸恰为 ' + NORTH.length + ' 格（含国防部 F6）');
ok(['C1', 'C2', 'D1', 'G1', 'G4', 'H4', 'D7', 'E7'].every(h => D.HEXES[h].t === 'mountain'), '山地 8 格与原图一致');
ok(D.OBJECTIVES.length === 6 && D.OBJECTIVES.reduce((s, h) => s + D.HEXES[h].vp, 0) === 13, '目标城市 6 处、总分 13');
ok(E.hexDistance('C4', 'C7') === 3 && E.hexDistance('C4', 'E2') === 3, 'Q&A 6：野炮在 C4 可打到 C7、E2（距离 3）');

console.log('== 2. 开局部署、景福宫占领与开局将领自选绑定 ==');
const g0 = new E.Game();
const onMap = g0.units.filter(u => u.loc);
ok(onMap.every(u => ['river', 'bridge'].indexOf(D.HEXES[u.loc].t) < 0), '开局单位都在陆地格');
const byHex = {}; for (const u of onMap) byHex[u.loc] = (byHex[u.loc] || 0) + 1;
ok(Object.keys(byHex).every(h => byHex[h] <= E.stackingMax(h)), '开局不超堆叠');
ok(g0.units.filter(u => u.side === 'gov').length === 9 && g0.units.filter(u => u.side === 'reb').length === 10, '政府军 9 / 反叛军 10 个单位');
ok(g0.unit('r1').loc === 'F2' && g0.unit('r1').generals[0].name === '全斗焕', '大厅预览中全斗焕在 F2');
ok(g0.unit('g10').loc === 'F1', '总理公馆直属开局在 F1');
ok(D.DEFAULT_OCCUPANT.F2 === 'reb' && D.OBJECTIVES.filter(h => h !== 'F2').every(h => D.DEFAULT_OCCUPANT[h] === 'gov'), 'DEFAULT_OCCUPANT 显式标明 F2 景福宫为蓝城(reb)，其余 5 城为红城(gov)');
ok(g0.occupant.F2 === 'reb' && g0.occupant.F1 === 'gov' && g0.occupant.H3 === 'gov', '景福宫 F2 开局由反叛军占领，其余为政府军');

ok(g0.action('reb', { type: 'ready' }) === null && g0.action('gov', { type: 'ready' }) === null, '双方准备开战');
ok(g0.phase === 'activate' && g0.activeSide === 'reb' && g0.turn === 1, '开局第1回合反叛军先手');
ok(g0.pending.length === 2 && g0.pending[0].type === 'bindGeneral' && g0.pending[0].side === 'reb', '开局触发反叛军 F2 将领绑定决策（2项）');
ok(g0.action('reb', { type: 'activate', units: [] }) !== null, '将领绑定完成前不可跳过进入激活');
ok(g0.action('gov', { type: 'resolve', id: g0.pending[0].id, choice: 'r2' }) !== null, '政府军不可代反叛军绑定将领');
ok(g0.action('reb', { type: 'resolve', id: g0.pending[0].id, choice: 'r2' }) === null, '反叛军将全斗焕绑到首警司第30警备团(r2)');
ok(g0.action('reb', { type: 'resolve', id: g0.pending[0].id, choice: 'r2' }) === null, '反叛军将卢泰愚也绑到首警司第30警备团(r2)');
ok(g0.unit('r1').generals.length === 0 && g0.unit('r2').generals.length === 2, 'r2 同时持有全斗焕与卢泰愚，r1 无将领');

console.log('== 3. 激活 → 增援 → 行动阶段顺序与君子协定交互投骰 ==');
ok(!g0.unit('r4').loc && !g0.unit('r5').loc, '激活阶段前第1回合增援(r4/r5)尚未登场');
setRng(g0, [2]); // 君子协定掷出 2 < 3，第1空输延迟至第2回合
ok(g0.action('reb', { type: 'activate', units: ['r2'] }) === null, '反叛军激活 r2');
ok(g0.phase === 'reinforce' && g0.pending[0] && g0.pending[0].type === 'roll' && g0.pending[0].data.kind === 'gentleman', '激活后进入增援阶段，暂停等待反叛军投君子协定骰');
ok(g0.action('gov', { type: 'roll' }) !== null, '非投骰方不能代投');
ok(g0.view('gov').pending[0].type === 'roll' && g0.view(null).pending[0].data.kind === 'gentleman', '掷骰上下文双方与观战者可见');
ok(g0.action('reb', { type: 'roll' }) === null, '反叛军执行君子协定投骰');
ok(g0.lastRoll && g0.lastRoll.id === 1 && g0.lastRoll.v === 2 && g0.lastRoll.kind === 'gentleman', 'lastRoll 记录唯一递增 id 与点数 2');
ok(g0.unit('r5').loc === null && g0.unit('r5').arrival === 2, '掷出 2 未过君子协定，第1空输推迟到第2回合');
ok(g0.unit('r4').loc === 'A1' && g0.unit('r4').activated === true, '第1军团第9师团在 A1 登场且默认已激活');
ok(g0.phase === 'action', '增援完成后自动进入自由行动阶段(action)');

// 君子协定通过的情况
const g0b = new E.Game();
g0b.action('reb', { type: 'ready' }); g0b.action('gov', { type: 'ready' });
g0b.action('reb', { type: 'resolve', id: g0b.pending[0].id, choice: 'r1' });
g0b.action('reb', { type: 'resolve', id: g0b.pending[0].id, choice: 'r2' });
setRng(g0b, [3]);
g0b.action('reb', { type: 'activate', units: [] });
g0b.action('reb', { type: 'roll' });
ok(g0b.unit('r5').loc === 'A7' && g0b.unit('r5').activated === true && g0b.phase === 'action', '掷出 3 通过君子协定，第1空输在 A7 登场并默认激活，进入 action 阶段');

// 增援踩点移除敌军（含固定将领）不计VP一致性
const gStomp = fresh(); clear(gStomp);
gStomp.phase = 'activate'; gStomp.turn = 2; gStomp.activeSide = 'gov';
place(gStomp, 'r1', 'I1');
gStomp.unit('r1').generals = [{ name: '全斗焕', mod: 2 }];
place(gStomp, 'r2', 'I1'); gStomp.unit('r2').generals = [{ name: '测试固定', mod: 0, fixed: true }];
gStomp.action('gov', { type: 'activate', units: [] });
ok(gStomp.unit('g6').loc === 'I1' && gStomp.unit('g6').activated === true && gStomp.phase === 'action', '第2回合政府军增援 g6 在 I1 登场并进入行动阶段');
ok(!gStomp.unit('r1').loc && !gStomp.unit('r2').loc, '增援登场格敌方单位全部移除');
ok(gStomp.vp.rebUnitsKilled.length === 0 && gStomp.vp.rebGeneralsKilled.length === 0 && gStomp.pending.length === 0, '增援踩点移除敌方单位与将领均不计VP且不触发逃脱');

console.log('== 4. 竞价严格校验与暗扣视图隐藏 ==');
const gBid = new E.Game();
gBid.beginBid();
ok(gBid.action('reb', { type: 'bid', n: 1.5 }) !== null, '竞价拒绝小数 1.5');
ok(gBid.action('reb', { type: 'bid', n: 'abc' }) !== null, '竞价拒绝非数字');
ok(gBid.action('reb', { type: 'bid', n: 0 }) !== null && gBid.action('reb', { type: 'bid', n: 5 }) !== null, '竞价拒绝越界值');
gBid.resources.reb = 2;
ok(gBid.action('reb', { type: 'bid', n: 3 }) !== null, '竞价校验不超过剩余资源');
gBid.resources.reb = 6;
ok(gBid.action('reb', { type: 'bid', n: 3 }) === null, '反叛军合法暗扣 3');
ok(gBid.view('reb').bids.reb === 3 && gBid.view('gov').bids.reb === 'hidden' && gBid.view(null).bids.reb === 'hidden', '竞价阶段对对方和观战者隐藏暗扣点数');
ok(gBid.action('gov', { type: 'bid', n: 1 }) === null, '政府军合法暗扣 1，竞价揭示');
ok(gBid.activeSide === 'reb' && gBid.initDiff === 2 && gBid.resources.reb === 3 && gBid.resources.gov === 5, '差值 2、资源正确扣除、反叛军先手');

console.log('== 5. 移动、控制区与桥梁封锁（含进攻封锁） ==');
let g = fresh(); clear(g);
place(g, 'r5', 'A5'); g.turn = 1;
ok(!!g.legalMoves('r5').A4, '第1回合反叛军可经幸州大桥 A5→A4');
place(g, 'r5', 'B5');
ok(g.legalMoves('r5').B4.path.join() === 'A5,A4,B4', '第1回合反叛军不能走第二汉江大桥，只能绕幸州大桥');
g.turn = 2; ok(g.legalMoves('r5').B4.path.join() === 'B4', '第2回合可直接走第二汉江大桥');
place(g, 'r5', 'C6');
ok(!g.legalMoves('r5').C5, '第2回合反叛军不能上首尔大桥');
g.turn = 3; ok(!!g.legalMoves('r5').C5 && !!g.legalMoves('r5').D4, '第3回合起桥梁不限');
g.activeSide = 'gov'; g.turn = 1; place(g, 'g7', 'C6');
ok(!!g.legalMoves('g7').D4, '政府军不受桥梁封锁');

g = fresh(); clear(g); g.turn = 1; g.activeSide = 'reb';
place(g, 'r5', 'B5'); place(g, 'g7', 'B4');
ok(!g.canAttackFrom('B5'), '第1回合反叛军不能跨封锁的第二汉江大桥(B5→B4)进攻');
ok(g.action('reb', { type: 'declareAttack', froms: ['B5'], to: 'B4' }) !== null, 'declareAttack 拦截跨封锁桥进攻');
g.turn = 2;
ok(!!g.canAttackFrom('B5') && g.canAttackFrom('B5').targets.indexOf('B4') >= 0, '第2回合第二汉江大桥解封后可从 B5 进攻 B4');

g = fresh(); clear(g);
place(g, 'r4', 'B2');
ok(g.legalMoves('r4').C2 && g.legalMoves('r4').C2.mp === 1, '进入山地消耗 2MP');
ok(g.doMove('r4', 'B3') === null && g.doMove('r4', 'B4') !== null, '同一单位一个行动阶段只能移动一次');
g = fresh(); clear(g);
place(g, 'r4', 'D6'); place(g, 'g4', 'F6');
const lm = g.legalMoves('r4');
ok(lm.E6 && !lm.F5, '敌控区内停止（E6 入 F6 控制区）');
place(g, 'r4', 'E7');
ok(!g.enemyZOC('E7', 'reb'), '控制区不跨河：E7 不在 F6 的控制区');
g.activeSide = 'gov';
ok(!g.canMove(g.unit('g4')), '卢载铉所在单位不能移动');

console.log('== 6. 先手优势只属于先手方 ==');
g = fresh(); g.initDiff = 3; g.activeSide = 'reb'; g.firstSide = null;
ok(g.canIgnoreZOC('reb') && g.weakIgnored('reb'), '先手方享受优势');
g.firstSide = 'gov';
ok(!g.canIgnoreZOC('reb') && !g.weakIgnored('reb'), '后手方不享受优势');

console.log('== 7. 自由行动阶段穿插移动与战斗 + 4单位自动合攻 + 同格多轮攻打 ==');
// 7a. 4 单位分 4 次 declareAttack 指向 F1，自动合并为 1 场合攻（6:2 → 3:1）+ removeAttackUnit
g = fresh(); clear(g); g.turn = 1; g.activeSide = 'reb';
place(g, 'r1', 'F2'); g.unit('r1').generals = [{ name: '全斗焕', mod: 2 }]; // (1-1)+2 = 2
place(g, 'r2', 'F2'); g.unit('r2').generals = [{ name: '卢泰愚', mod: 1 }]; // (2-1)+1 = 2
place(g, 'r3', 'G2'); g.unit('r3').generals = []; // 2-1 = 1
place(g, 'r11', 'G2'); g.unit('r11').generals = []; // 2-1 = 1
place(g, 'g10', 'F1'); // 1*2 = 2
ok(g.availableAttackersFor('F1').length === 4, 'availableAttackersFor(F1) 返回全部 4 个相邻可攻单位');
ok(g.canUnitAttackTargets('r1').join() === 'F1', 'canUnitAttackTargets(r1) 返回 F1');
ok(g.action('reb', { type: 'declareAttack', units: ['r1'], to: 'F1' }) === null, '第1次宣告 r1 攻 F1');
ok(g.action('reb', { type: 'declareAttack', units: ['r2'], to: 'F1' }) === null, '第2次宣告 r2 并入攻 F1');
ok(g.action('reb', { type: 'declareAttack', units: ['r3'], to: 'F1' }) === null, '第3次宣告 r3 并入攻 F1');
ok(g.action('reb', { type: 'declareAttack', units: ['r11'], to: 'F1' }) === null, '第4次宣告 r11 并入攻 F1');
ok(g.declaredBattles.length === 1, '4 次宣告指向同一目标 F1 自动合并为 1 场合攻');
const planF1 = g.declaredBattles[0];
ok(planF1.units.length === 4 && planF1.froms.length === 2 && planF1.preview.atk === 6 && planF1.preview.def === 2 && planF1.preview.col === '3:1',
  '合攻汇总准确：4单位 6:2 → 3:1');
ok(g.action('reb', { type: 'declareAttack', units: ['r1'], to: 'F1' }) !== null, '重复添加已在合攻内的单位给出明确提示');
// 有待结算宣告时：已参战单位不可移动，但未参战单位仍可自由移动；且有待结算宣告时不可直接结束行动
place(g, 'r4', 'A1');
const errMoveCommitted = g.action('reb', { type: 'move', unit: 'r1', to: 'E2' });
ok(errMoveCommitted && /待结算进攻宣告/.test(errMoveCommitted), '已加入待结算宣告的单位(r1)不可移动并给出清晰提示');
ok(!g.canMove(g.unit('r1')) && g.canMove(g.unit('r4')), 'canMove 仅锁定已参战单位，不封锁未参战单位');
ok(g.action('reb', { type: 'move', unit: 'r4', to: 'A2' }) === null && g.unit('r4').loc === 'A2', '有待结算宣告时未参战单位 r4 仍可自由移动');
ok(g.action('reb', { type: 'endAction' }) !== null, '有待结算宣告时不可直接结束行动');
ok(g.action('reb', { type: 'endMove' }) !== null && g.action('reb', { type: 'endCombat' }) !== null, '旧 endMove/endCombat 返回清晰迁移报错');

// 复现典型协同场景：先宣告 #1 攻 F2，未参战的山地单位(C2)自由移动到 E2 后立即并入 #1 合攻
const gJoin = fresh(); clear(gJoin); gJoin.turn = 3; gJoin.activeSide = 'reb';
place(gJoin, 'r1', 'F1'); gJoin.unit('r1').generals = [];
place(gJoin, 'r8', 'C2'); // 山地上的未参战单位（3MP：D2(1)+E2(1)=2MP 可直达 E2）
place(gJoin, 'g10', 'F2');
ok(gJoin.action('reb', { type: 'declareAttack', units: ['r1'], to: 'F2' }) === null && gJoin.declaredBattles.length === 1, '先宣告 r1 攻 F2');
ok(gJoin.canMove(gJoin.unit('r8')) && !!gJoin.legalMoves('r8').E2, '有待结算宣告时，C2 未参战单位 r8 可达 E2');
ok(gJoin.action('reb', { type: 'move', unit: 'r8', to: 'E2' }) === null && gJoin.unit('r8').loc === 'E2', '未参战单位 r8 自由移动到 E2');
ok(gJoin.action('reb', { type: 'declareAttack', units: ['r8'], to: 'F2' }) === null && gJoin.declaredBattles.length === 1 && gJoin.declaredBattles[0].units.length === 2, 'r8 移至 E2 后立即并入 #1 对 F2 的合攻');

// removeAttackUnit 踢出单个单位并重算战力比
ok(g.action('reb', { type: 'removeAttackUnit', id: planF1.id, unit: 'r11' }) === null, 'removeAttackUnit 从合攻中移出 r11');
ok(g.declaredBattles[0].units.length === 3 && g.declaredBattles[0].preview.atk === 5 && g.declaredBattles[0].preview.col === '2:1', '移出后实时重算：3单位 5:2 → 2:1');
// 再把 r11 加回去又回到 4 单位 3:1
ok(g.action('reb', { type: 'declareAttack', units: ['r11'], to: 'F1' }) === null && g.declaredBattles[0].units.length === 4 && g.declaredBattles[0].preview.col === '3:1', '重新加回 r11 再次合并为 4 单位 3:1');
// 踢光全部单位自动删除宣告
const gRm = fresh(); clear(gRm);
place(gRm, 'r4', 'E1'); place(gRm, 'g10', 'F1');
gRm.action('reb', { type: 'declareAttack', units: ['r4'], to: 'F1' });
ok(gRm.action('reb', { type: 'removeAttackUnit', id: gRm.declaredBattles[0].id, unit: 'r4' }) === null && gRm.declaredBattles.length === 0, 'removeAttackUnit 移空后自动删除该场宣告');

// 7b. 自由穿插：先移 A → 进攻打通缺口 → 结算后自动留回 action → 再移未动过的 B 穿过缺口 → 再进攻另一目标（且已进攻单位不可再移）
g = fresh(); clear(g); g.turn = 3; g.activeSide = 'reb';
place(g, 'r4', 'D1'); // A 单位，移动到 E1 进攻 F1
place(g, 'r8', 'E2'); // B 单位，等 F1 打空后移动穿过 F1 去 G1 进攻 H1
place(g, 'g10', 'F1'); // 第1目标
place(g, 'g11', 'H1'); // 第2目标
ok(g.action('reb', { type: 'move', unit: 'r4', to: 'E1' }) === null, '步骤1：先移动 A(r4) 到 E1');
ok(g.action('reb', { type: 'declareAttack', units: ['r4'], to: 'F1' }) === null, '步骤2：A 移动后宣告进攻 F1');
setRng(g, [1]); // 5:2 -> 2:1, die 1 -> D1R (g10 被移除，F1 变空)
ok(g.action('reb', { type: 'commitAttacks' }) === null && g.action('reb', { type: 'roll' }) === null, '步骤3：锁定并投骰结算第1场');
g.action('gov', { type: 'resolve', id: g.pending[0].id, choice: 'g10' }); // 移除 g10
g.action('reb', { type: 'resolve', id: g.pending[0].id, choice: '__no' }); // 不挺进
ok(g.phase === 'action' && g.combatStage === 'declare' && g.declaredBattles.length === 0, '第1场结算完自动留在 action 阶段且 combatStage 切回 declare');
ok(!g.canMove(g.unit('r4')) && g.action('reb', { type: 'move', unit: 'r4', to: 'F1' }) !== null, '已进攻单位 r4 不可再移动');
// B(r8) 原本在 E2，移动穿过刚打空的 F1 到 G1（消耗 F1(1)+G1(2)=3MP）
ok(g.action('reb', { type: 'move', unit: 'r8', to: 'G1' }) === null && g.unit('r8').loc === 'G1' && g.occupant.F1 === 'reb', '步骤4：未动过的 B(r8) 穿过刚打空的 F1 抵达 G1 并顺路占领 F1');
ok(g.action('reb', { type: 'declareAttack', units: ['r8'], to: 'H1' }) === null, '步骤5：B 在同一行动阶段继续对新目标 H1 发起进攻');
setRng(g, [1]); // 5:1 -> 3:1, die 1 -> DE
g.action('reb', { type: 'commitAttacks' }); g.action('reb', { type: 'roll' });
g.action('reb', { type: 'resolve', id: g.pending[0].id, choice: 'r8' }); // r8 挺进 H1
ok(g.unit('r8').loc === 'H1' && g.phase === 'action', '步骤6：第2波进攻完成并挺进 H1，仍可继续行动或结束');
ok(g.action('reb', { type: 'endAction' }) === null && g.activeSide === 'gov', '步骤7：endAction 结束行动并轮转政府军');

// 7c. #37 规则验证：每单位每回合限攻 1 次，但同一目标格可被不同批次未进攻单位再次攻打！
g = fresh(); clear(g); g.turn = 3; g.activeSide = 'reb';
place(g, 'r4', 'E1'); // 第1波攻 F1
place(g, 'r8', 'F2'); // 第2波攻 F1（尚未攻打）
place(g, 'r9', 'G3'); // 未在 F1 敌控内，可移动贴近至 G2 攻 F1
place(g, 'g6', 'F1'); // 5防×2=10防（扛住第1波）
g.action('reb', { type: 'declareAttack', units: ['r4'], to: 'F1' });
setRng(g, [3]); // 5:10 -> 1:2, die 3 -> '/' 无事发生
g.action('reb', { type: 'commitAttacks' });
g.action('reb', { type: 'roll' });
ok(g.unit('r4').attacked === true && g.unit('g6').loc === 'F1', '第1波 r4 攻 F1 无果，g6 仍在 F1');
ok(g.action('reb', { type: 'declareAttack', units: ['r4'], to: 'F1' }) !== null, '已战斗过的 r4 本回合不可再次进攻');
ok(g.action('reb', { type: 'move', unit: 'r9', to: 'G2' }) === null, '未动过的 r9 移动贴近 F1');
ok(g.action('reb', { type: 'declareAttack', units: ['r8', 'r9'], to: 'F1' }) === null && g.declaredBattles.length === 1, '未战斗过的 r8+r9 可再次合攻同一目标格 F1！');
setRng(g, [1]); // (5+3):10 -> 1:2, die 1 -> DR
g.action('reb', { type: 'commitAttacks' });
g.action('reb', { type: 'roll' });
ok(g.pending[0] && g.pending[0].type === 'retreat', '对同一目标格 F1 的第2波合攻正常结算并打退 g6');

// 7d. 堆叠超限在 endAction 时检查 trim，且跨河攻击禁止、地形加倍核对
g = fresh(); clear(g);
place(g, 'r4', 'E7'); place(g, 'g4', 'F6');
ok(!g.canAttackFrom('E7'), '隔河无桥不能进攻');
place(g, 'r4', 'E6'); place(g, 'r7', 'F5');
const pv = g.previewAttack(['E6', 'F5'], 'F6');
ok(pv.atk === 8 && pv.def === 2 && pv.col === '3:1', '多格合攻：5+3 对 国防部 1×2 = 8:2 → 3:1');
g = fresh(); clear(g);
place(g, 'r1', 'F2'); place(g, 'r2', 'F2'); place(g, 'r3', 'F2'); // F2 超堆叠(3/2)
ok(g.action('reb', { type: 'endAction' }) === null && g.pending[0] && g.pending[0].type === 'trim', 'endAction 检查全图堆叠超限并触发 trim');
g.action('reb', { type: 'resolve', id: g.pending[0].id, choice: 'r3' });
ok(g.activeSide === 'gov' && g.phase === 'activate', '修剪堆叠完成后自动结束行动轮转下一方');

g = fresh(); clear(g);
place(g, 'g1', 'H3'); place(g, 'g3', 'H3');
g.unit('g1').generals = [{ name: '张泰玩', mod: 2 }, { name: '尹诚敏', mod: 1 }]; g.unit('g3').generals = [];
const dv = g.defenseStrength('H3', 'gov');
ok(dv.total === 1 * 2 + 1 * 2 + 3, 'H3 守方：(1+1)×2＋张泰玩2＋尹诚敏1＝7（将领不加倍，山城不叠加）');

console.log('== 8. 撤退规则：过河限制、卢载铉被俘、穿透满堆叠、堆叠撤入敌控区 ==');
g = fresh(); clear(g);
place(g, 'r4', 'E5'); place(g, 'g4', 'F6');
g.unit('g4').generals = [{ name: '卢载铉', mod: 0, fixed: true }];
g.battle = { kind: 'attack', froms: ['E5'], to: 'F6', foe: 'gov', result: 'DR', attackers: ['r4'], retreatQueue: ['g4'], retreatStep: null, retreatChecked: false, ezocPaid: false, advanceOffered: false };
g.continueBattle();
let rp = g.currentPending();
ok(rp && rp.type === 'retreat' && rp.options.length === 1 && rp.options[0].v === 'G6', '撤退不能过河且有安全格 G6 时避开敌控格 F5/E6');
const cap0 = g.vp.govGeneralsKilled.length;
g.resolve(rp.id, 'G6');
ok(g.vp.govGeneralsKilled.indexOf('卢载铉') >= 0 && g.vp.govGeneralsKilled.length === cap0 + 1 && g.unit('g4').loc === 'G6', 'Q11：卢载铉所部撤退，卢载铉被俘且单位撤至 G6');

g = fresh(); clear(g);
place(g, 'r4', 'B1');
place(g, 'g10', 'A2');
place(g, 'g1', 'A3'); place(g, 'g3', 'A3');
g.battle = { kind: 'attack', froms: ['B1'], to: 'A2', foe: 'gov', result: 'DR', attackers: ['r4'], retreatQueue: ['g10'], retreatStep: null, retreatChecked: false, ezocPaid: false, advanceOffered: true };
g.continueBattle();
rp = g.currentPending();
ok(rp && rp.type === 'retreat' && rp.options.some(o => o.v === 'A3' && /满堆叠/.test(o.label)), '撤退允许进入满堆叠友方格 A3 并提示需继续再退1格');
ok(g.action('gov', { type: 'resolve', id: rp.id, choice: 'A3' }) === null, '第1步撤入满堆叠格 A3');
rp = g.currentPending();
ok(rp && rp.type === 'retreat' && rp.options.some(o => o.v === 'A4') && !rp.options.some(o => o.v === 'A2'), '第2步从 A3 继续撤退（可去 A4，不可退回 A2）');
ok(g.action('gov', { type: 'resolve', id: rp.id, choice: 'A4' }) === null, '第2步撤至 A4 完成撤退');
ok(g.unit('g10').loc === 'A4' && g.unitsAt('A3', 'gov').length === 2 && !g.pending.length, '穿透满堆叠撤退最终落位 A4 且 A3 堆叠正常');

g = fresh(); clear(g);
place(g, 'r4', 'B1');
place(g, 'r8', 'B4');
place(g, 'g1', 'A2'); g.unit('g1').generals = [];
place(g, 'g6', 'A2'); g.unit('g6').generals = [];
place(g, 'g10', 'A3');
g.battle = { kind: 'attack', froms: ['B1'], to: 'A2', foe: 'gov', result: 'DR', attackers: ['r4'], retreatQueue: ['g1', 'g6'], retreatStep: null, retreatChecked: false, ezocPaid: false, advanceOffered: true };
g.continueBattle();
rp = g.currentPending();
ok(rp && rp.type === 'retreatFirst' && rp.side === 'gov' && rp.options.length === 2, '仅有1个安全撤退位时先由防守方自选优先撤往安全格的单位');
ok(g.action('gov', { type: 'resolve', id: rp.id, choice: 'g6' }) === null, '防守方选择优先保全强单位 g6');
rp = g.currentPending();
ok(rp && rp.type === 'retreat' && rp.data.unit === 'g6' && rp.options[0].v === 'A3', 'g6 先撤入安全格 A3');
g.action('gov', { type: 'resolve', id: rp.id, choice: 'A3' });
rp = g.currentPending();
ok(rp && rp.type === 'retreat' && rp.data.unit === 'g1', '随后 g1 无安全格，被迫撤入敌控区');
g.action('gov', { type: 'resolve', id: rp.id, choice: 'A1' });
ok(g.unit('g6').loc === 'A3' && !g.unit('g1').loc, 'g6 成功保住并落在 A3，g1 因撤入敌控区被移除');

g = fresh(); clear(g);
place(g, 'r4', 'B2');
place(g, 'g1', 'A1'); g.unit('g1').generals = [];
place(g, 'g6', 'A1'); g.unit('g6').generals = [];
g.battle = { kind: 'attack', froms: ['B2'], to: 'A1', foe: 'gov', result: 'DR', attackers: ['r4'], retreatQueue: ['g6', 'g1'], retreatStep: null, retreatChecked: false, ezocPaid: false, advanceOffered: true };
g.continueBattle();
rp = g.currentPending();
ok(rp && rp.type === 'ezocRemove' && rp.side === 'gov' && rp.options.length === 2, '规则7.3：2单位堆叠被迫撤入敌控区时由防守方自选移除哪个');
ok(g.action('gov', { type: 'resolve', id: rp.id, choice: 'g1' }) === null, '防守方选择牺牲弱单位 g1、保留强单位 g6');
rp = g.currentPending();
ok(rp && rp.type === 'retreat' && rp.data.unit === 'g6', '剩余单位 g6 继续选择撤退格');
ok(g.action('gov', { type: 'resolve', id: rp.id, choice: 'A2' }) === null, 'g6 撤入敌控格 A2 且不再被移除');
ok(!g.unit('g1').loc && g.unit('g6').loc === 'A2', '最终 g1 被移除、g6 成功存活在 A2');

console.log('== 9. 将领逃脱交互投骰与 DE 同格全灭幽灵候选修复 ==');
g = fresh(); clear(g);
place(g, 'r1', 'F2'); g.unit('r1').generals = [{ name: '全斗焕', mod: 2 }];
place(g, 'r2', 'F2'); g.unit('r2').generals = [{ name: '卢泰愚', mod: 1 }];
place(g, 'r3', 'E2'); g.unit('r3').generals = [];
setRng(g, [3, 4]);
g.killUnitsBatch([g.unit('r1'), g.unit('r2')], 'DE守方全灭');
ok(g.pending.length === 2 && g.pending[0].type === 'roll' && g.pending[0].data.kind === 'escape', 'DE全灭后依次生成将领逃脱投骰');
g.action('reb', { type: 'roll' });
ok(g.pending[0].type === 'escape' && g.pending[0].options.length === 1 && g.pending[0].options[0].v === 'r3', '全斗焕逃脱候选仅含存活单位 r3，不含同格已阵亡的 r2');
g.action('reb', { type: 'resolve', id: g.pending[0].id, choice: 'r3' });
g.action('reb', { type: 'roll' });
ok(g.pending[0].type === 'escape' && g.pending[0].options.length === 1 && g.pending[0].options[0].v === 'r3', '卢泰愚逃脱候选同样仅含 r3');
g.action('reb', { type: 'resolve', id: g.pending[0].id, choice: 'r3' });
ok(g.unit('r3').generals.length === 2, '两位逃脱将领可同时绑定到同一友军单位 r3');

console.log('== 10. 金浦野炮交互投骰炮击（行动阶段开始时，不阻后续移动与进攻） ==');
g = fresh(); clear(g); g.turn = 3; g.activeSide = 'gov';
place(g, 'g9', 'D1', { activated: false });
place(g, 'g6', 'E2', { activated: true });
place(g, 'r1', 'F1'); place(g, 'r2', 'F2');
ok(g.action('gov', { type: 'bombard', target: 'F1' }) !== null, '青瓦台 F1 不可炮击');
setRng(g, [6]); // D1
ok(g.action('gov', { type: 'bombard', target: 'F2' }) === null, '未激活野炮合法发起炮击 F2');
ok(g.pending[0] && g.pending[0].type === 'roll' && g.pending[0].data.kind === 'barrage', '炮击暂停等待政府军投骰');
ok(g.action('gov', { type: 'roll' }) === null, '政府军炮击掷出 6 → D1');
ok(g.pending[0] && g.pending[0].type === 'remove' && g.pending[0].side === 'reb', '炮击 D1 要求反叛军移除 1 单位');
g.action('reb', { type: 'resolve', id: g.pending[0].id, choice: 'r2' });
ok(!g.unit('r2').loc && g.phase === 'action' && !g.actionStarted && !g.moveStarted, '炮击后仍处于 action 阶段且 actionStarted/moveStarted 仍为 false');
// 若已移动过或已进攻过，则不可再炮击
const gArt2 = fresh(); clear(gArt2); gArt2.turn = 3; gArt2.activeSide = 'gov';
place(gArt2, 'g9', 'D1'); place(gArt2, 'g6', 'E2'); place(gArt2, 'r2', 'F2');
gArt2.action('gov', { type: 'move', unit: 'g6', to: 'E3' });
ok(gArt2.action('gov', { type: 'bombard', target: 'F2' }) !== null, '已移动单位后不可再炮击');

console.log('== 11. 陆本撤离交互投骰：H3 可用直接自动撤往 H3，仅 H3 不可用时才自选 G4/H4 ==');
g = fresh(); clear(g); g.turn = 2; g.activeSide = 'reb';
place(g, 'g3', 'G5'); g.unit('g3').generals = [{ name: '尹诚敏', mod: 1 }];
place(g, 'g1', 'H3');
place(g, 'r3', 'G2');
setRng(g, [3]);
ok(g.action('reb', { type: 'move', unit: 'r3', to: 'G3' }) === null, '反叛军移动到 G3（距 G5 两格内）');
ok(g.pending[0] && g.pending[0].type === 'roll' && g.pending[0].side === 'gov' && g.pending[0].data.kind === 'lujben', '立即触发政府军陆本撤离投骰');
ok(g.action('gov', { type: 'roll' }) === null, '政府军掷出 3（<5）触发撤离');
ok(g.pending.length === 0, 'H3 可用时不再弹出 lujbenDest 选格弹窗');
ok(g.unit('g3').loc === 'H3' && g.lujbenChecked === true && g.phase === 'action', '陆军本部直属直接自动撤往 H3（首警司）且只判定一次');
ok(g.lastRoll && g.lastRoll.context && g.lastRoll.context.autoDest === 'H3' && /H3/.test(g.lastRoll.outcome), 'lastRoll 记录自动撤往 H3 标注');
ok(g.recentEvents.some(e => e.type === 'retreat' && e.unitId === 'g3' && e.from === 'G5' && e.to === 'H3'), '自动撤离同步写入 retreat(G5→H3) 事件');

// H3 不可用（满堆叠 2/2）时，弹出 G4/H4 供政府军自选
const gLjFull = fresh(); clear(gLjFull); gLjFull.turn = 2; gLjFull.activeSide = 'reb';
place(gLjFull, 'g3', 'G5'); gLjFull.unit('g3').generals = [{ name: '尹诚敏', mod: 1 }];
place(gLjFull, 'g1', 'H3'); place(gLjFull, 'g10', 'H3'); // H3 满堆叠 2/2
place(gLjFull, 'r3', 'G2');
setRng(gLjFull, [4]);
gLjFull.action('reb', { type: 'move', unit: 'r3', to: 'G3' });
gLjFull.action('gov', { type: 'roll' });
ok(gLjFull.pending[0] && gLjFull.pending[0].type === 'lujbenDest' && gLjFull.pending[0].side === 'gov', 'H3 满堆叠不可用时弹出 lujbenDest');
const destOpts = gLjFull.pending[0].options.map(o => o.v);
ok(destOpts.indexOf('H3') < 0 && destOpts.indexOf('G4') >= 0 && destOpts.indexOf('H4') >= 0 && destOpts.length === 2, 'H3 不可用时仅列出备选 G4/H4：' + destOpts.join(','));
ok(gLjFull.action('gov', { type: 'resolve', id: gLjFull.pending[0].id, choice: 'G4' }) === null && gLjFull.unit('g3').loc === 'G4', '政府军可从 G4/H4 中自选撤往 G4');

const gLj2 = fresh(); clear(gLj2); gLj2.turn = 2; gLj2.activeSide = 'reb';
place(gLj2, 'g3', 'G5'); gLj2.unit('g3').generals = [{ name: '尹诚敏', mod: 1 }];
gLj2.occupant.H3 = 'reb';
place(gLj2, 'g6', 'G4');
place(gLj2, 'r3', 'G2');
setRng(gLj2, [2]);
gLj2.action('reb', { type: 'move', unit: 'r3', to: 'G3' });
gLj2.action('gov', { type: 'roll' });
ok(gLj2.pending[0] && gLj2.pending[0].type === 'lujbenDest' && gLj2.pending[0].options.length === 1 && gLj2.pending[0].options[0].v === 'H4', 'H3 被叛军占领且 G4 满堆叠时，仅余 H4 可选');

// H3/G4/H4 全不可用时留在原地不弹窗
const gLjNone = fresh(); clear(gLjNone); gLjNone.turn = 2; gLjNone.activeSide = 'reb';
place(gLjNone, 'g3', 'G5'); gLjNone.unit('g3').generals = [{ name: '尹诚敏', mod: 1 }];
gLjNone.occupant.H3 = 'reb';
place(gLjNone, 'g6', 'G4'); place(gLjNone, 'g8', 'H4');
place(gLjNone, 'r3', 'G2');
setRng(gLjNone, [1]);
gLjNone.action('reb', { type: 'move', unit: 'r3', to: 'G3' });
gLjNone.action('gov', { type: 'roll' });
ok(gLjNone.pending.length === 0 && gLjNone.unit('g3').loc === 'G5', 'H3/G4/H4 均不可用时留在原地 G5 且不弹窗');

console.log('== 12. 旧存档 restore 兼容（含 move/combat → action 迁移） ==');
const old = JSON.parse(JSON.stringify(fresh()));
old.phase = 'combat';
old.combatStage = 'done';
for (const x of old.units) { x.general = x.generals[0] || null; delete x.generals; }
delete old.rollSeq; delete old.lastRoll; delete old.declaredBattles; delete old.reinforceQueue; delete old.battleSeq;
delete old.eventSeq; delete old.recentEvents; delete old.actionStarted; delete old.endActionRequested; delete old.options;
old.dice = [{ turn: 1, who: '反叛军', why: '旧骰', v: 4 }];
const rg = E.Game.restore(old);
ok(rg.phase === 'action' && rg.combatStage === 'declare', '旧存档 phase=combat / combatStage=done 自动迁移到 action / declare');
ok(rg.units.every(x => Array.isArray(x.generals)) && rg.unit('g1').generals[0].name === '张泰玩', '旧存档单将领字段可迁移');
ok(rg.rollSeq === 1 && rg.lastRoll && rg.lastRoll.id === 1 && rg.lastRoll.v === 4, '旧存档 dice/rollSeq/lastRoll 自动补全');
ok(rg.eventSeq === 0 && Array.isArray(rg.recentEvents) && rg.recentEvents.length === 0, '旧存档缺失 eventSeq/recentEvents 自动补 0 与空数组');
ok(rg.options && rg.options.govLowRes === false && rg.options.preCombatInspire === false, '旧存档缺失 options 自动补齐双 false');
const oldMove = JSON.parse(JSON.stringify(fresh())); oldMove.phase = 'move'; oldMove.moveStarted = true; delete oldMove.actionStarted;
const rgMove = E.Game.restore(oldMove);
ok(rgMove.phase === 'action' && rgMove.actionStarted === true, '旧存档 phase=move 自动迁移到 action 且同步 actionStarted');

console.log('== 13. 完整 6 回合对局流程回归 ==');
const full = new E.Game();
full.action('reb', { type: 'ready' });
full.action('gov', { type: 'ready' });
function drain(game) {
  let guard = 0;
  while (game.pending.length && guard++ < 40) {
    const p = game.pending[0];
    const err = p.type === 'roll'
      ? game.action(p.side, { type: 'roll', id: p.id })
      : game.action(p.side, { type: 'resolve', id: p.id, choice: p.options[0].v });
    if (err) throw new Error('drain failed: ' + err);
  }
  if (guard >= 40) throw new Error('drain loop overflow');
}
drain(full);
let guard = 0;
while (full.phase !== 'over' && guard++ < 100) {
  drain(full);
  if (full.phase === 'bid') {
    full.action('reb', { type: 'bid', n: 2 });
    full.action('gov', { type: 'bid', n: 1 });
  } else if (full.phase === 'activate') {
    full.action(full.activeSide, { type: 'activate', units: [] });
  } else if (full.phase === 'action') {
    full.action(full.activeSide, { type: 'endAction' });
  }
}
ok(full.phase === 'over' && full.turn === 6 && full.winner === 'gov', '完整 6 回合流程无卡死并正常判定胜负（卢载铉存活→政府军胜）');

console.log('== 14. 结构化近期事件流（recentEvents / eventSeq） ==');
const gev = fresh(); clear(gev); gev.turn = 1; gev.activeSide = 'reb';
place(gev, 'r5', 'B5');
ok(gev.action('reb', { type: 'move', unit: 'r5', to: 'B4' }) === null, '多格绕桥移动成功');
const mvEv = gev.recentEvents.find(e => e.type === 'move');
ok(mvEv && mvEv.id === 1 && mvEv.from === 'B5' && mvEv.to === 'B4' && mvEv.path.join('>') === 'B5>A5>A4>B4', 'move 事件包含完整路径数组 path: ' + (mvEv ? mvEv.path.join('>') : ''));

place(gev, 'r4', 'E2');
ok(gev.action('reb', { type: 'move', unit: 'r4', to: 'F1' }) === null, '移动占领青瓦台 F1');
const evTail = gev.recentEvents.slice(-2);
ok(evTail[0].type === 'move' && evTail[1].type === 'capture' && evTail[1].hex === 'F1' && evTail[1].name === '青瓦台' && evTail[1].prev === 'gov' && evTail[1].side === 'reb', 'capture 事件紧随 move 并记录 hex/name/prev/side');

const gbe = new E.Game();
gbe.turn = 2; gbe.beginBid();
const tcBid = gbe.recentEvents[gbe.recentEvents.length - 1];
ok(tcBid && tcBid.type === 'turnChange' && tcBid.phase === 'bid' && tcBid.side === null, '进入竞价生成 turnChange(bid)');
gbe.action('reb', { type: 'bid', n: 4 });
ok(!gbe.recentEvents.some(e => e.type === 'bidReveal') && gbe.view('gov').bids.reb === 'hidden' && gbe.view(null).bids.reb === 'hidden', '单方提交暗扣时不产生 bidReveal 且 view 不泄露');
gbe.action('gov', { type: 'bid', n: 1 });
const brEv = gbe.recentEvents.find(e => e.type === 'bidReveal');
const tcAct = gbe.recentEvents[gbe.recentEvents.length - 1];
ok(brEv && brEv.gov === 1 && brEv.reb === 4 && brEv.winner === 'reb' && brEv.diff === 3, '双方揭晓后生成 bidReveal 事件');
ok(tcAct && tcAct.type === 'turnChange' && tcAct.phase === 'activate' && tcAct.side === 'reb', '竞价揭晓后生成先手方 turnChange(activate)');

const gcb = fresh(); clear(gcb);
place(gcb, 'r4', 'E1'); place(gcb, 'g10', 'F1');
gcb.action('reb', { type: 'declareAttack', units: ['r4'], to: 'F1' });
setRng(gcb, [3]); // 2:1, die 3 -> DR
gcb.action('reb', { type: 'commitAttacks' });
gcb.action('reb', { type: 'roll' });
const cbEv = gcb.recentEvents.find(e => e.type === 'combat');
ok(cbEv && cbEv.side === 'reb' && cbEv.froms.join() === 'E1' && cbEv.to === 'F1' && cbEv.col === '2:1' && cbEv.die === 3 && cbEv.result === 'DR', 'combat 事件记录完整战况');
const rChoice = gcb.pending[0].options[0].v;
gcb.action('gov', { type: 'resolve', id: gcb.pending[0].id, choice: rChoice });
const rtEv = gcb.recentEvents.find(e => e.type === 'retreat');
ok(rtEv && rtEv.unitId === 'g10' && rtEv.from === 'F1' && rtEv.to === rChoice, 'retreat 事件记录撤退起止格');
gcb.action('reb', { type: 'resolve', id: gcb.pending[0].id, choice: 'r4' });
const advEv = gcb.recentEvents.find(e => e.type === 'advance');
const capEv = gcb.recentEvents.find(e => e.type === 'capture' && e.hex === 'F1');
ok(advEv && advEv.unitId === 'r4' && advEv.from === 'E1' && advEv.to === 'F1' && capEv && capEv.id > advEv.id, 'advance 与后续 capture 事件顺序正确');

const gbr = fresh(); clear(gbr); gbr.turn = 3; gbr.activeSide = 'gov';
place(gbr, 'g9', 'D1'); place(gbr, 'r1', 'F2');
setRng(gbr, [5]);
gbr.action('gov', { type: 'bombard', target: 'F2' });
gbr.action('gov', { type: 'roll' });
const bgEv = gbr.recentEvents.find(e => e.type === 'barrage');
ok(bgEv && bgEv.side === 'gov' && bgEv.from === 'D1' && bgEv.to === 'F2' && bgEv.die === 5 && bgEv.result === 'DR', 'barrage 事件记录炮击起止格与战果');

const gcap = fresh();
for (let i = 0; i < 25; i++) gcap.pushEvent({ type: 'turnChange', side: 'reb', phase: 'activate' });
ok(gcap.eventSeq === 25 && gcap.recentEvents.length === 16 && gcap.recentEvents[0].id === 10 && gcap.recentEvents[15].id === 25, 'recentEvents 最多保留最近 16 条且 eventSeq 持续递增');
const rawEv = JSON.parse(JSON.stringify(gcap));
delete rawEv.eventSeq;
const rEv = E.Game.restore(rawEv);
ok(rEv.eventSeq === 25 && rEv.recentEvents.length === 16, 'restore 从已有 recentEvents 正确推断 eventSeq');

console.log('== 15. 彻底杜绝堆叠超限（移动禁入/禁穿满格 + 增援格满自动顺延） ==');
// 15a. 移动不可落脚也不可穿过满堆叠格（山地 1/1、平地 2/2）
const gStk = fresh(); clear(gStk); gStk.turn = 1; gStk.activeSide = 'reb';
place(gStk, 'r4', 'B2'); // 3MP
place(gStk, 'r1', 'C2'); // 山地已有 1 个己方单位（满堆叠 1/1）
place(gStk, 'r2', 'B3'); place(gStk, 'r3', 'B3'); // 平地已有 2 个己方单位（满堆叠 2/2）
const lmStk = gStk.legalMoves('r4');
ok(!lmStk.C2 && !lmStk.B3, '移动不可落脚已满堆叠山地 C2(1/1) 或满堆叠平地 B3(2/2)');
ok(gStk.action('reb', { type: 'move', unit: 'r4', to: 'C2' }) !== null && gStk.action('reb', { type: 'move', unit: 'r4', to: 'B3' }) !== null, 'doMove 拒绝进入满堆叠格');

// 不可穿过满堆叠格（幸州大桥 A5 已满 2/2 时，第1回合 B5 无法经 A5 过桥去 A4！）
const gPass = fresh(); clear(gPass); gPass.turn = 1; gPass.activeSide = 'reb';
place(gPass, 'r5', 'B5');
place(gPass, 'r1', 'A5'); place(gPass, 'r2', 'A5'); // A5 满堆叠 2/2
ok(!gPass.legalMoves('r5').A5 && !gPass.legalMoves('r5').A4, '移动不可穿过满堆叠格 A5 绕行至 A4');

// 15b. 增援入口格满自动顺延至最近相邻未满格（第3回合 r8、r10 同在 A1 登场，而 A1 已有 r4）
const gReinf = fresh(); clear(gReinf); gReinf.phase = 'activate'; gReinf.turn = 3; gReinf.activeSide = 'reb';
place(gReinf, 'r4', 'A1'); // A1 已有 1 个己方单位
// 第1/2回合增援先标为已阵亡避免干扰，仅测第3回合 r8、r10 同时登场 A1
for (const id of ['r5', 'r7', 'r9']) gReinf.unit(id).dead = true;
gReinf.action('reb', { type: 'activate', units: [] });
const r8Loc = gReinf.unit('r8').loc, r10Loc = gReinf.unit('r10').loc;
ok(r8Loc === 'A1' && gReinf.unitsAt('A1', 'reb').length === 2, '第1个增援 r8 正常落位 A1（满 2/2）');
ok(r10Loc && r10Loc !== 'A1' && E.neighbors('A1').indexOf(r10Loc) >= 0 && gReinf.unit('r10').activated === true,
  '第2个增援 r10 因 A1 已满自动顺延至相邻未满格 ' + r10Loc + ' 且默认激活');
const allUnderMax = Object.keys(D.HEXES).every(h => gReinf.unitsAt(h, 'reb').length <= E.stackingMax(h));
ok(allUnderMax, '增援顺延后全图无任何格超出堆叠上限');

console.log('== 16. g4（卢载铉）相邻主动进攻放开、禁移禁挺进、反杀照常俘虏 ==');
const gLzh = fresh(); clear(gLzh); gLzh.turn = 3; gLzh.activeSide = 'gov'; gLzh.initDiff = 3; gLzh.firstSide = null;
place(gLzh, 'g4', 'F6'); gLzh.unit('g4').generals = [{ name: '卢载铉', mod: 0, fixed: true }];
place(gLzh, 'g6', 'F6'); // 与 g4 同格合攻
place(gLzh, 'r1', 'F5'); gLzh.unit('r1').generals = []; // 1 防平地
ok(!gLzh.canMove(gLzh.unit('g4')) && gLzh.action('gov', { type: 'move', unit: 'g4', to: 'G6' }) !== null, 'g4（含卢载铉）仍严格禁止移动');
ok(gLzh.canUnitAttack(gLzh.unit('g4'), 'F5') && gLzh.canUnitAttackTargets('g4').indexOf('F5') >= 0, 'g4 激活后可对相邻敌格 F5 主动进攻');
ok(gLzh.availableAttackersFor('F5').some(u => u.id === 'g4'), 'availableAttackersFor(F5) 包含 g4');
ok(gLzh.action('gov', { type: 'declareAttack', units: ['g4', 'g6'], to: 'F5' }) === null, 'g4 可参与宣告合攻 F5');
// 先手差≥3 忽略弱攻：g4(1)+g6(5)=6 vs r1(1) -> 3:1，掷 1 -> DE
setRng(gLzh, [1]);
ok(gLzh.action('gov', { type: 'commitAttacks' }) === null && gLzh.action('gov', { type: 'roll' }) === null, 'g4+g6 合攻 F5 结算 DE');
ok(gLzh.pending[0] && gLzh.pending[0].type === 'advance' && gLzh.pending[0].options.every(o => o.v.indexOf('g4') < 0), '战后挺进候选严格排除含卢载铉的 g4，仅允许 g6 挺进');
gLzh.action('gov', { type: 'resolve', id: gLzh.pending[0].id, choice: '__no' });

// g4 单独进攻被反杀（AE）→ 卢载铉被俘
const gLzhAE = fresh(); clear(gLzhAE); gLzhAE.turn = 3; gLzhAE.activeSide = 'gov';
place(gLzhAE, 'g4', 'F6'); gLzhAE.unit('g4').generals = [{ name: '卢载铉', mod: 0, fixed: true }];
place(gLzhAE, 'r4', 'F5'); // 5 防平地，g4 弱攻 0:5 -> 1:2，掷 4 -> AE
ok(gLzhAE.action('gov', { type: 'declareAttack', units: ['g4'], to: 'F5' }) === null, 'g4 单独宣告进攻 F5');
setRng(gLzhAE, [4]);
gLzhAE.action('gov', { type: 'commitAttacks' });
gLzhAE.action('gov', { type: 'roll' });
ok(gLzhAE.pending[0] && gLzhAE.pending[0].type === 'remove' && gLzhAE.pending[0].side === 'gov', 'g4 进攻遭遇 AE，需移除攻方单位');
gLzhAE.action('gov', { type: 'resolve', id: gLzhAE.pending[0].id, choice: 'g4' });
ok(!gLzhAE.unit('g4').loc && gLzhAE.vp.govGeneralsKilled.indexOf('卢载铉') >= 0, 'g4 主动进攻被反杀移除时，卢载铉照常被俘');

console.log('== 17. 同格将领自由换绑（R6 9.8）与逃脱绑定 g4 换出 ==');
const gRb = fresh(); clear(gRb); gRb.phase = 'activate'; gRb.activeSide = 'reb';
place(gRb, 'r1', 'F2'); gRb.unit('r1').generals = [{ name: '全斗焕', mod: 2 }];
place(gRb, 'r2', 'F2'); gRb.unit('r2').generals = [{ name: '卢泰愚', mod: 1 }];
place(gRb, 'r3', 'G2'); gRb.unit('r3').generals = [];
ok(gRb.action('reb', { type: 'rebindGeneral', fromUnit: 'r1', toUnit: 'r2', general: '全斗焕' }) === null, 'activate 阶段同格换绑全斗焕（r1→r2）成功');
ok(gRb.unit('r1').generals.length === 0 && gRb.unit('r2').generals.length === 2, 'r2 同时持有全斗焕与卢泰愚');
ok(gRb.action('reb', { type: 'rebindGeneral', fromUnit: 'r2', toUnit: 'r3', general: '全斗焕' }) !== null, '不同格禁止换绑将领');
ok(gRb.action('gov', { type: 'rebindGeneral', fromUnit: 'r2', toUnit: 'r1', general: '全斗焕' }) !== null, '非己方回合禁止换绑将领');
// action 阶段：加入待结算宣告后锁定禁止换绑，移出后恢复允许
gRb.phase = 'action'; gRb.combatStage = 'declare';
place(gRb, 'g10', 'F1');
ok(gRb.action('reb', { type: 'declareAttack', units: ['r2'], to: 'F1' }) === null, 'r2 加入对 F1 的待结算进攻宣告');
ok(gRb.action('reb', { type: 'rebindGeneral', fromUnit: 'r2', toUnit: 'r1', general: '全斗焕' }) !== null, '已加入待结算进攻宣告的单位禁止作为 fromUnit 换绑');
ok(gRb.action('reb', { type: 'removeAttackUnit', id: gRb.declaredBattles[0].id, unit: 'r2' }) === null, '将 r2 移出待结算宣告');
ok(gRb.action('reb', { type: 'rebindGeneral', fromUnit: 'r2', toUnit: 'r1', general: '全斗焕' }) === null && gRb.unit('r1').generals.length === 1, '移出宣告后 action(declare) 阶段可自由换绑');

// 逃脱将领绑定到含卢载铉的 g4：选项有提示、禁止换绑卢载铉、允许换出逃脱将领
const gEscG4 = fresh(); clear(gEscG4); gEscG4.activeSide = 'gov';
place(gEscG4, 'g1', 'E6'); gEscG4.unit('g1').generals = [{ name: '张泰玩', mod: 2 }];
place(gEscG4, 'g4', 'F6'); gEscG4.unit('g4').generals = [{ name: '卢载铉', mod: 0, fixed: true }];
place(gEscG4, 'g6', 'F6'); gEscG4.unit('g6').generals = [];
setRng(gEscG4, [3]); // ≤4 逃脱成功
gEscG4.killUnit(gEscG4.unit('g1'), '测试逃脱');
gEscG4.action('gov', { type: 'roll' });
const escOptG4 = gEscG4.pending[0].options.find(o => o.v === 'g4');
ok(escOptG4 && /含不可移动将领/.test(escOptG4.label), '将领逃脱候选中对含卢载铉的 g4 明确提示（含不可移动将领）');
gEscG4.action('gov', { type: 'resolve', id: gEscG4.pending[0].id, choice: 'g4' });
ok(gEscG4.unit('g4').generals.some(x => x.name === '张泰玩'), '张泰玩逃脱并临时绑定至 g4');
ok(gEscG4.action('gov', { type: 'rebindGeneral', fromUnit: 'g4', toUnit: 'g6', general: '卢载铉' }) !== null, '禁止换绑不可移动将领卢载铉');
ok(gEscG4.action('gov', { type: 'rebindGeneral', fromUnit: 'g4', toUnit: 'g6', general: '张泰玩' }) === null, '可将逃脱绑定到 g4 的张泰玩自由换出给同格友军 g6');
ok(gEscG4.unit('g6').generals.some(x => x.name === '张泰玩') && gEscG4.unit('g4').generals.length === 1 && gEscG4.unit('g4').generals[0].name === '卢载铉', '换出后 g6 持有张泰玩、卢载铉仍绑定在 g4');

console.log('== 18. 14.0 可选规则：14.1 政府军资源不足 & 14.2 战前激励 ==');
const gOpt = new E.Game();
ok(gOpt.options.govLowRes === false && gOpt.options.preCombatInspire === false && gOpt.resources.gov === 6, '默认关闭 14.0 可选规则，政府军初始 6 点资源');
gOpt.action('reb', { type: 'ready' });
ok(gOpt.ready.reb === true, '反叛军先准备');
ok(gOpt.action('gov', { type: 'setOptions', govLowRes: true, preCombatInspire: true }) === null, '大厅开启 14.1 + 14.2 可选规则');
ok(gOpt.options.govLowRes === true && gOpt.options.preCombatInspire === true && gOpt.resources.gov === 5, '开启 14.1 后政府军资源实时同步为 5 点');
ok(gOpt.ready.reb === false && gOpt.ready.gov === false, '变更可选规则自动重置双方准备状态');
gOpt.action('reb', { type: 'ready' });
gOpt.action('gov', { type: 'ready' });
ok(gOpt.resources.gov === 5 && gOpt.resources.reb === 6, '14.1 生效：第 1 回合开局政府军 5 点、反叛军 6 点');
ok(gOpt.action('gov', { type: 'setOptions', govLowRes: false }) !== null, '开局后禁止再修改可选规则');
gOpt.beginBid();
ok(gOpt.resources.gov === 5 && gOpt.resources.reb === 6, '14.1 生效：第 2 回合起 beginBid 政府军每回合仍为 5 点、反叛军 6 点');

// 14.2 战前激励：原骰 5 -1 → 有效 4（2:1 列：原骰 5 是 EX，有效 4 是 DR！）
const gInsp = fresh(); clear(gInsp); gInsp.turn = 3; gInsp.activeSide = 'reb';
gInsp.options = { govLowRes: false, preCombatInspire: true };
gInsp.resources.reb = 2;
place(gInsp, 'r4', 'E1'); gInsp.unit('r4').generals = [{ name: '全斗焕', mod: 2 }]; // 5+2=7
place(gInsp, 'g10', 'F1'); // 1*2=2 -> 7:2 = 3:1; 改为 2:1 更易区隔：放 g6? 5*2=10太大；放 g7(3*2=6) -> 7:6=1:1；放 g10(2)+g11(2)=4 -> 7:4=1:1；放 r4(5)+卢泰愚(1)=6 vs g10(1*2)+g1(1*2)? 无，F1 放 g10(1*2=2)，攻方 r7(3)+卢泰愚(1)=4 -> 4:2 = 2:1!
clear(gInsp);
place(gInsp, 'r7', 'E1'); gInsp.unit('r7').generals = [{ name: '卢泰愚', mod: 1 }]; // 3+1=4
place(gInsp, 'g10', 'F1'); // 1*2=2 => 4:2 = 2:1
gInsp.action('reb', { type: 'declareAttack', units: ['r7'], to: 'F1' });
gInsp.action('reb', { type: 'commitAttacks' });
ok(gInsp.pending[0] && gInsp.pending[0].type === 'roll' && gInsp.pending[0].data.canInspire === true, '14.2 开启且攻方有将领、资源≥1 时 canInspire=true');
setRng(gInsp, [5]); // 2:1 列：原骰 5=EX，激励-1 有效 4=DR！
ok(gInsp.action('reb', { type: 'roll', id: gInsp.pending[0].id, inspire: true }) === null, '启用战前激励投骰成功');
ok(gInsp.resources.reb === 1, '战前激励扣除 1 点资源（2→1）');
ok(gInsp.lastRoll && gInsp.lastRoll.rawV === 5 && gInsp.lastRoll.v === 4 && gInsp.lastRoll.inspired === true, 'lastRoll 正确记录 rawV=5, v=4, inspired=true');
ok(gInsp.lastBattle && gInsp.lastBattle.die === 4 && gInsp.lastBattle.rawDie === 5 && gInsp.lastBattle.result === 'DR' && gInsp.lastBattle.inspired === true, '2:1 原骰 5 经激励 -1 按有效 4 查表得 DR（非 EX）');
const inspEv = gInsp.recentEvents.find(e => e.type === 'combat');
ok(inspEv && inspEv.rawDie === 5 && inspEv.die === 4 && inspEv.inspired === true && inspEv.result === 'DR', 'combat 事件同步记录 rawDie/die/inspired');
ok(gInsp.log.some(l => /原骰 5 -1（战前激励）→ 有效 4/.test(l.text)), '战报日志清晰记录「原骰 5 -1（战前激励）→ 有效 4」');

// 14.2 骰出 1 时下限为 1，并验证 resolve choice='roll_inspire'
const gFloor = fresh(); clear(gFloor); gFloor.turn = 3; gFloor.activeSide = 'reb';
gFloor.options = { govLowRes: false, preCombatInspire: true };
gFloor.resources.reb = 1;
place(gFloor, 'r4', 'E1'); gFloor.unit('r4').generals = [{ name: '全斗焕', mod: 2 }]; // 7 vs 2 -> 3:1
place(gFloor, 'g10', 'F1');
gFloor.action('reb', { type: 'declareAttack', units: ['r4'], to: 'F1' });
gFloor.action('reb', { type: 'commitAttacks' });
setRng(gFloor, [1]);
ok(gFloor.action('reb', { type: 'resolve', id: gFloor.pending[0].id, choice: 'roll_inspire' }) === null, 'resolve choice=roll_inspire 兼容生效');
ok(gFloor.resources.reb === 0 && gFloor.lastRoll.rawV === 1 && gFloor.lastRoll.v === 1 && gFloor.lastBattle.result === 'DE', '原骰 1 经激励后下限仍为 1（不越界），按 1 查 3:1 表得 DE');

// 14.2 边界拦截：无将领 / 资源 0 / 开关关闭
const gNoInsp = fresh(); clear(gNoInsp); gNoInsp.turn = 3; gNoInsp.activeSide = 'reb';
gNoInsp.options = { govLowRes: false, preCombatInspire: true };
gNoInsp.resources.reb = 3;
place(gNoInsp, 'r4', 'E1'); gNoInsp.unit('r4').generals = [];
place(gNoInsp, 'g10', 'F1');
gNoInsp.action('reb', { type: 'declareAttack', units: ['r4'], to: 'F1' });
gNoInsp.action('reb', { type: 'commitAttacks' });
ok(gNoInsp.pending[0].data.canInspire === false, '攻方无将领时 canInspire=false');
ok(gNoInsp.action('reb', { type: 'roll', id: gNoInsp.pending[0].id, inspire: true }) !== null && gNoInsp.resources.reb === 3 && gNoInsp.pending.length === 1, '无将领强行传 inspire=true 被拒绝且不扣资源');

const gNoRes = fresh(); clear(gNoRes); gNoRes.turn = 3; gNoRes.activeSide = 'reb';
gNoRes.options = { govLowRes: false, preCombatInspire: true };
gNoRes.resources.reb = 0;
place(gNoRes, 'r4', 'E1'); gNoRes.unit('r4').generals = [{ name: '全斗焕', mod: 2 }];
place(gNoRes, 'g10', 'F1');
gNoRes.action('reb', { type: 'declareAttack', units: ['r4'], to: 'F1' });
gNoRes.action('reb', { type: 'commitAttacks' });
ok(gNoRes.pending[0].data.canInspire === false && gNoRes.action('reb', { type: 'roll', id: gNoRes.pending[0].id, inspire: true }) !== null, '资源为 0 时 canInspire=false 且强行激励被拒');

console.log('19. 将领逃脱判定战报日志与终局反叛军得分明细');
const gEscLog = fresh(); clear(gEscLog);
place(gEscLog, 'g3', 'G5'); gEscLog.unit('g3').generals = [{ name: '尹诚敏', mod: 1 }];
place(gEscLog, 'g6', 'H5');
setRng(gEscLog, [3]);
gEscLog.killUnit(gEscLog.unit('g3'), '战斗损失');
ok(gEscLog.pending[0] && gEscLog.pending[0].type === 'roll' && gEscLog.pending[0].data.kind === 'escape', '尹诚敏所在单位被歼生成逃脱投骰待定项');
gEscLog.action('gov', { type: 'roll', id: gEscLog.pending[0].id });
ok(gEscLog.log.some(l => /尹诚敏 逃脱判定掷出 3（≤4），逃脱成功/.test(l.text)), '逃脱成功时战报清晰记录掷骰点数与≤4判定');
ok(gEscLog.pending[0] && gEscLog.pending[0].type === 'escape', '逃脱成功后进入目标单位选择');
gEscLog.action('gov', { type: 'resolve', id: gEscLog.pending[0].id, choice: 'g6' });
ok(gEscLog.log.some(l => /尹诚敏（逃脱判定掷出 3） 转移绑定到/.test(l.text)), '转移绑定战报亦注明逃脱掷骰点数');

const gScore = fresh(); clear(gScore);
gScore.occupant = { F1: 'reb', F2: 'reb', H3: 'gov', G5: 'reb', F6: 'gov', I6: 'gov' }; // 3+2+2 = +7
gScore.vp = {
  govUnitsKilled: [{ id: 'g6', name: '第6军团第26师团', size: 'XX' }, { id: 'g3', name: '陆军本部直属', size: 'I' }], // +2+1 = +3
  govGeneralsKilled: ['卢载铉', '张泰玩'], // +3+2 = +5
  rebUnitsKilled: [{ id: 'r11', name: '首警司宪兵团', size: 'III' }], // -1
  rebGeneralsKilled: ['卢泰愚'], // -2
};
gScore.endGame();
ok(gScore.endScore === 12 && gScore.winner === 'draw', '终局按分项计算 7+3+5-1-2=12 判平局');
ok(gScore.endScoreDetail && gScore.endScoreDetail.objectives.sum === 7 && gScore.endScoreDetail.govUnits.sum === 3
  && gScore.endScoreDetail.govGenerals.sum === 5 && gScore.endScoreDetail.rebUnits.sum === -1
  && gScore.endScoreDetail.rebGenerals.sum === -2 && gScore.endScoreDetail.total === 12,
  'endScoreDetail 精确记录 5 大分项与总分');
ok(gScore.log.some(l => /占领目标城 \+7，歼灭政府军单位 \+3，歼灭政府军将领 \+5，反叛军阵亡单位 -1，反叛军阵亡将领 -2/.test(l.text)),
  '终局战报完整写明得分算式');

console.log('== 20. 全量代码巡检修复点回归 ==');
// 20a. 2单位全堆叠无路可退：合并批量歼灭，避免第1个单位将领逃脱绑到同格必死的第2个单位
const gTrap = fresh(); clear(gTrap); gTrap.turn = 3; gTrap.activeSide = 'reb';
place(gTrap, 'r4', 'B1'); place(gTrap, 'r8', 'B2'); place(gTrap, 'r7', 'A2');
place(gTrap, 'g1', 'A1'); gTrap.unit('g1').generals = [{ name: '张泰玩', mod: 2 }];
place(gTrap, 'g3', 'A1'); gTrap.unit('g3').generals = [{ name: '尹诚敏', mod: 1 }];
place(gTrap, 'g6', 'A3'); gTrap.unit('g6').generals = []; // 距 A1 为 2 格的唯一存活友军
gTrap.battle = { kind: 'attack', froms: ['B1'], to: 'A1', foe: 'gov', result: 'DR', attackers: ['r4'], retreatQueue: ['g1', 'g3'], retreatStep: null, retreatChecked: false, ezocPaid: false, advanceOffered: true };
gTrap.continueBattle();
const trapPend = gTrap.currentPending();
ok(trapPend && trapPend.type === 'retreat' && trapPend.options.length === 1 && trapPend.options[0].v === '__die'
  && Array.isArray(trapPend.data.units) && trapPend.data.units.length === 2,
  '2单位全堆叠无路可退合并为单次全堆叠 __die 确认');
setRng(gTrap, [3, 4]);
gTrap.action('gov', { type: 'resolve', id: trapPend.id, choice: '__die' });
ok(!gTrap.unit('g1').loc && !gTrap.unit('g3').loc, '全堆叠无路可退后两单位同时离场');
ok(gTrap.pending[0] && gTrap.pending[0].type === 'roll' && gTrap.pending[0].data.kind === 'escape', '随后按序生成将领逃脱投骰');
gTrap.action('gov', { type: 'roll' });
ok(gTrap.pending[0] && gTrap.pending[0].type === 'escape'
  && gTrap.pending[0].options.every(o => o.v !== 'g1' && o.v !== 'g3')
  && gTrap.pending[0].options.some(o => o.v === 'g6'),
  '张泰玩逃脱候选严格排除同格已死的 g3，仅含存活友军 g6');
gTrap.action('gov', { type: 'resolve', id: gTrap.pending[0].id, choice: 'g6' });
gTrap.action('gov', { type: 'roll' });
gTrap.action('gov', { type: 'resolve', id: gTrap.pending[0].id, choice: 'g6' });
ok(gTrap.unit('g6').generals.length === 2, '全堆叠阵亡两位将领均正常逃脱至 g6');

// 20b. 穿透满堆叠撤退在 retreatStep 缺失时回退 data.visited / [from] 防回跳循环
const gVis = fresh(); clear(gVis); gVis.turn = 3; gVis.activeSide = 'reb';
place(gVis, 'r4', 'B1');
place(gVis, 'g10', 'A2');
place(gVis, 'g1', 'A3'); place(gVis, 'g3', 'A3');
gVis.battle = { kind: 'attack', froms: ['B1'], to: 'A2', foe: 'gov', result: 'DR', attackers: ['r4'], retreatQueue: ['g10'], retreatStep: null, retreatChecked: false, ezocPaid: false, advanceOffered: true };
gVis.continueBattle();
const visP1 = gVis.currentPending();
gVis.battle.retreatStep = null; // 模拟旧存档缺失 retreatStep
gVis.doRetreat('g10', 'A3', { unit: 'g10' });
ok(gVis.battle.retreatStep && gVis.battle.retreatStep.visited.includes('A2') && gVis.battle.retreatStep.visited.includes('A3'),
  'doRetreat 穿透满堆叠在 retreatStep 缺失时自动保留出发格 A2 与当前格 A3，杜绝回跳');

// 20c. rebindGeneral 拦截已参战单位换出（允许换入）& battle 锁 & action 阶段换回触发陆本撤离
const gRb2 = fresh(); clear(gRb2); gRb2.turn = 3; gRb2.activeSide = 'gov';
place(gRb2, 'g1', 'H3', { attacked: true }); gRb2.unit('g1').generals = [{ name: '张泰玩', mod: 2 }];
place(gRb2, 'g6', 'H3', { attacked: false }); gRb2.unit('g6').generals = [{ name: '尹诚敏', mod: 1 }];
ok(gRb2.action('gov', { type: 'rebindGeneral', fromUnit: 'g1', toUnit: 'g6', general: '张泰玩' }) !== null,
  '已参战单位 g1 禁止换出将领（防止同回合重复提供修正）');
ok(gRb2.action('gov', { type: 'rebindGeneral', fromUnit: 'g6', toUnit: 'g1', general: '尹诚敏' }) === null,
  '未参战单位 g6 允许将将领换入同格已参战单位 g1');
gRb2.battle = { kind: 'attack', froms: ['H3'], to: 'H2', foe: 'reb' };
ok(gRb2.action('gov', { type: 'rebindGeneral', fromUnit: 'g1', toUnit: 'g6', general: '张泰玩' }) !== null,
  'battle 进行中禁止换绑将领');

const gRbLj = fresh(); clear(gRbLj); gRbLj.turn = 2; gRbLj.activeSide = 'gov';
place(gRbLj, 'g3', 'G5'); gRbLj.unit('g3').generals = [];
place(gRbLj, 'g6', 'G5'); gRbLj.unit('g6').generals = [{ name: '尹诚敏', mod: 1 }];
place(gRbLj, 'r3', 'G3'); // 已在 G5 两格内
ok(gRbLj.action('gov', { type: 'rebindGeneral', fromUnit: 'g6', toUnit: 'g3', general: '尹诚敏' }) === null,
  'action 阶段将尹诚敏换回 G5 的 g3');
ok(gRbLj.pending[0] && gRbLj.pending[0].type === 'roll' && gRbLj.pending[0].data.kind === 'lujben',
  '尹诚敏换回 G5 的 g3 且叛军已在两格内时立即触发陆本撤离');

// 20d. 陆本撤离：途经 G5 两格内格触发 + g3 多将领随行撤离日志
const gLjPass = fresh(); clear(gLjPass); gLjPass.turn = 2; gLjPass.activeSide = 'reb';
place(gLjPass, 'g3', 'G5'); gLjPass.unit('g3').generals = [{ name: '尹诚敏', mod: 1 }, { name: '张泰玩', mod: 2 }];
place(gLjPass, 'r4', 'E3'); // dist(E3, G5)=3
place(gLjPass, 'r1', 'D3'); place(gLjPass, 'r2', 'D3'); // D3 满堆叠迫使 E3->D4 必经平地 E4(dist=2)
ok(gLjPass.action('reb', { type: 'move', unit: 'r4', to: 'D4' }) === null && gLjPass.unit('r4').loc === 'D4',
  'r4 从 E3(距3) 经平地 E4(距2) 移至 D4(距3)');
ok(gLjPass.pending[0] && gLjPass.pending[0].type === 'roll' && gLjPass.pending[0].data.kind === 'lujben',
  '反叛军移动途经 G5 两格内格(E4)时即刻触发陆本撤离');
setRng(gLjPass, [2]);
gLjPass.action('gov', { type: 'roll' });
ok(gLjPass.unit('g3').loc === 'H3' && gLjPass.unit('g3').generals.length === 2,
  '陆本自动撤往 H3 且所绑两位将领一并撤离');
ok(gLjPass.log.some(l => /陆军本部直属（尹诚敏、张泰玩）自动撤往 H3/.test(l.text)),
  '陆本撤离战报动态列出 g3 携带的全部将领');

// 20e. 原型链键名防崩溃、bid 非法类型拒绝、ready 幂等、resign 清理、旧终局存档自动补 endScoreDetail、多场连战战前激励重算
const gSec = fresh(); clear(gSec); gSec.turn = 3; gSec.activeSide = 'gov';
place(gSec, 'g9', 'D1'); place(gSec, 'g6', 'E2');
ok(E.link('toString', 'A1') === null && E.link('A1', 'constructor') === null, 'link 对原型属性名安全返回 null');
ok(gSec.action('gov', { type: 'move', unit: 'g6', to: 'toString' }) !== null, 'move 拒绝原型属性名目标不崩溃');
ok(gSec.action('gov', { type: 'bombard', target: 'constructor' }) !== null, 'bombard 拒绝原型属性名目标不崩溃');
ok(gSec.action('gov', { type: 'declareAttack', units: ['g6'], to: '__proto__' }) !== null, 'declareAttack 拒绝原型属性名目标不崩溃');

const gBid2 = new E.Game(); gBid2.beginBid();
ok(gBid2.action('reb', { type: 'bid', n: true }) !== null
  && gBid2.action('reb', { type: 'bid', n: false }) !== null
  && gBid2.action('reb', { type: 'bid', n: [2] }) !== null
  && gBid2.action('reb', { type: 'bid', n: null }) !== null
  && gBid2.action('reb', { type: 'bid', n: '' }) !== null,
  'bid 严格拒绝 boolean / Array / null / 空串');

const gRdy = new E.Game();
const logBeforeRdy = gRdy.log.length;
gRdy.action('reb', { type: 'ready' });
const logAfterOne = gRdy.log.length;
gRdy.action('reb', { type: 'ready' });
ok(logAfterOne === logBeforeRdy + 1 && gRdy.log.length === logAfterOne, 'ready 幂等不重复刷日志');

const gRes = fresh(); gRes.endScore = 10; gRes.endScoreDetail = { total: 10 };
ok(gRes.action('reb', { type: 'resign' }) === null && gRes.phase === 'over' && gRes.winner === 'gov'
  && gRes.activeSide === null && gRes.endScore === null && gRes.endScoreDetail === null,
  'resign 清空 activeSide / endScore / endScoreDetail 并正常判胜');

const oldOver = JSON.parse(JSON.stringify(gScore));
delete oldOver.endScoreDetail;
const restoredOver = E.Game.restore(oldOver);
ok(restoredOver.endScoreDetail && restoredOver.endScoreDetail.total === 12,
  '旧终局存档缺少 endScoreDetail 时 restore 自动重算补齐');

// 多场连战：第一场用战前激励耗尽最后 1 点资源，第二场 canInspire 应自动重算为 false；非 combat 传 inspire:true 不扣资源
const gTwo = fresh(); clear(gTwo); gTwo.turn = 3; gTwo.activeSide = 'reb';
gTwo.options = { govLowRes: false, preCombatInspire: true };
gTwo.resources.reb = 1;
place(gTwo, 'r4', 'E1'); gTwo.unit('r4').generals = [{ name: '全斗焕', mod: 2 }];
place(gTwo, 'r8', 'F3'); gTwo.unit('r8').generals = [{ name: '卢泰愚', mod: 1 }];
place(gTwo, 'g10', 'F1'); place(gTwo, 'g11', 'G3');
gTwo.action('reb', { type: 'declareAttack', units: ['r4'], to: 'F1' });
gTwo.action('reb', { type: 'declareAttack', units: ['r8'], to: 'G3' });
gTwo.action('reb', { type: 'commitAttacks' });
ok(gTwo.pending[0].data.canInspire === true, '多场连战第1场资源为1时 canInspire=true');
setRng(gTwo, [3]); // 7:2 -> 3:1, 激励后 2 -> D1R
gTwo.action('reb', { type: 'roll', id: gTwo.pending[0].id, inspire: true });
// 结算第1场移除/挺进
while (gTwo.pending.length && gTwo.pending[0].type !== 'roll') {
  const p = gTwo.pending[0];
  gTwo.action(p.side, { type: 'resolve', id: p.id, choice: p.options[0].v });
}
ok(gTwo.resources.reb === 0 && gTwo.pending[0] && gTwo.pending[0].type === 'roll' && gTwo.pending[0].data.canInspire === false,
  '第1场战前激励耗尽资源后，第2场 canInspire 自动重算为 false');

console.log(fails ? ('有 ' + fails + ' 项失败') : '全部通过');
process.exit(fails ? 1 : 0);
