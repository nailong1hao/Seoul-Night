/* 首尔之夜 1979 —— 规则与剧本数据
 * 地图依据实体版地图照片（图片/a563b670181f9b06d6c3ef488004b784.jpg）逐格判读，
 * 规则依据规则书 R1–R8 照片。可在浏览器与 Node 中共用。
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.SeoulData = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---- 地图：9 列(A-I) × 7 行(1-7)，平顶六角，奇数列（B/D/F/H）下移半格 ----
  const COLS = 'ABCDEFGHI';
  const ROWS = 7;

  // terrain: plain 平地 / mountain 山地 / obj 目标城市 / river 河川（整格水面）/ bridge 桥梁格
  const HEXES = {};
  for (let c = 0; c < COLS.length; c++) for (let r = 1; r <= ROWS; r++) HEXES[COLS[c] + r] = { id: COLS[c] + r, t: 'plain' };
  function H(id, t, extra) { HEXES[id] = Object.assign({ id: id, t: t }, extra || {}); }

  // 山地：北部 C1/C2/D1 山体、G1 小山、首警司南侧 G4/H4 山体、南部 D7/E7 山体
  for (const id of ['C1', 'C2', 'D1', 'G1', 'G4', 'H4', 'D7', 'E7']) H(id, 'mountain');
  // 目标城市（F2 景福宫为蓝色目标城市，默认反叛军占领；其余 5 座为红色目标城市，默认政府军占领）。H3 首警司建在山体上，防御仍只翻倍一次（Q12）。
  H('F1', 'obj', { name: '青瓦台', vp: 3 });
  H('F2', 'obj', { name: '景福宫', vp: 2 });
  H('H3', 'obj', { name: '首警司', vp: 2 });
  H('G5', 'obj', { name: '陆军本部', vp: 2 });
  H('F6', 'obj', { name: '国防部', vp: 2 });
  H('I6', 'obj', { name: '特战司', vp: 2 });
  // 整格水面：C5 为首尔大桥桥梁格（规则 8.1 注：只能与 D4、C6 往来），D5 为汉江水面
  H('C5', 'bridge', { name: '首尔大桥', bridges: ['D4', 'C6'] });
  H('D5', 'river', { name: '汉江' });

  // 汉江沿格边流过：这些相邻格之间隔着河，不能移动、攻击、撤退，控制区也不能越过
  const RIVER_SIDES = [
    ['A4', 'A5'], ['A5', 'B4'], ['B4', 'B5'],             // 西段，C5/D5 为整格水面
    ['D6', 'E6'], ['E6', 'E7'], ['E7', 'F6'], ['F6', 'F7'], // 国防部南侧河湾
    ['F6', 'G7'], ['G6', 'G7'], ['G6', 'H6'], ['H5', 'H6'], // 东段
    ['H5', 'I6'], ['I5', 'I6'],                             // 特战司北侧，出东图边
  ];
  // 桥梁：跨格边的桥用 a/b 两端表示；C5 是桥梁格
  const BRIDGES = [
    { id: 'haengju', name: '幸州大桥', a: 'A4', b: 'A5' },
    { id: 'hangang2', name: '第二汉江大桥', a: 'B4', b: 'B5' },
    { id: 'seoul', name: '首尔大桥', a: 'D4', b: 'C6', hex: 'C5' },
    { id: 'hangang1', name: '第一汉江大桥', a: 'D6', b: 'E6' },
    { id: 'east-g6', name: '无名桥（G6–G7）', a: 'G6', b: 'G7' },
    { id: 'east-h5', name: '无名桥（H5–I6）', a: 'H5', b: 'I6' },
  ];
  // 剧本 12.1.3 桥梁封锁：反叛军第 1、2 回合只能通过的桥；第 2 回合结束后不限
  const REB_BRIDGE_LIMIT = { 1: ['haengju'], 2: ['haengju', 'hangang2'] };

  // 目标城市默认占领方（F2 景福宫为蓝色目标城市默认反叛军占领，其余 5 座红色目标城市默认政府军占领）
  const OBJECTIVES = Object.keys(HEXES).filter(function (id) { return HEXES[id].t === 'obj'; });
  const DEFAULT_OCCUPANT = {};
  for (const id of OBJECTIVES) DEFAULT_OCCUPANT[id] = 'gov';
  DEFAULT_OCCUPANT['F2'] = 'reb';

  // ---- 战斗结果表（与地图板印刷一致）----
  // 列：1:2, 1:1, 2:1, 3:1, barrage 炮击；行：骰点 1-6
  const CRT = {
    '1:2': ['DR', 'EX', '/', 'AE', 'AE', 'AE'],
    '1:1': ['D1', 'DR', 'EX', '/', '/', 'AE'],
    '2:1': ['D1R', 'D1', 'DR', 'DR', 'EX', '/'],
    '3:1': ['DE', 'D1R', 'D1', 'DR', 'DR', 'EX'],
    'barrage': ['/', '/', '/', '/', 'DR', 'D1'],
  };

  // ---- 单位（按实体棋子正反面照片逐枚核对：图片/微信图片_20261116115254~57）----
  // 棋子只印一个战斗力（攻防相同）和移动力；atk/def 分开存放只是为了计算方便。
  // size: XX师 X旅 III团 I连；weak: 战斗力带外框＝弱攻击力（进攻时-1，防御不变）
  // arrival: 'S' 开局在图上；1/2/3 对应回合增援阶段登场；entry 背面印的格子编号
  // sym: 兵种符号（仅美术）inf 步兵 / mech 机械化步兵 / armor 坦克 / para 伞兵空输 / arty 炮兵 / mp 宪兵 / hq 指挥部
  // gentleman: 剧本「君子协定」第1回合需掷骰的空输部队
  const UNITS = [
    // 政府军（暗红）：9 个单位
    { id: 'g1', side: 'gov', name: '首警司直属', short: '首警司', size: 'I', sym: 'hq', atk: 1, def: 1, mov: 2, weak: true, general: { name: '张泰玩', mod: 2 }, arrival: 'S', entry: 'H3' },
    { id: 'g3', side: 'gov', name: '陆军本部直属', short: '陆军本部', size: 'I', sym: 'hq', atk: 1, def: 1, mov: 2, weak: true, general: { name: '尹诚敏', mod: 1 }, arrival: 'S', entry: 'G5' },
    { id: 'g4', side: 'gov', name: '国防部直属', short: '国防部', size: 'I', sym: 'hq', atk: 1, def: 1, mov: 2, weak: true, general: { name: '卢载铉', mod: 0, fixed: true }, arrival: 'S', entry: 'F6' },
    { id: 'g10', side: 'gov', name: '总理公馆直属', short: '总理公馆', size: 'I', sym: 'hq', atk: 1, def: 1, mov: 2, weak: true, arrival: 'S', entry: 'F1' },
    { id: 'g11', side: 'gov', name: '特战司直属', short: '特战司', size: 'I', sym: 'hq', atk: 1, def: 1, mov: 2, weak: true, arrival: 'S', entry: 'I6' },
    { id: 'g7', side: 'gov', name: '特战司第9空输旅', short: '特战司9', size: 'X', sym: 'para', atk: 3, def: 3, mov: 3, arrival: 1, entry: 'C7', gentleman: true },
    { id: 'g6', side: 'gov', name: '第6军团第26师团', short: '6军团26', size: 'XX', sym: 'inf', atk: 5, def: 5, mov: 3, arrival: 2, entry: 'I1' },
    { id: 'g8', side: 'gov', name: '第5军团机动师团', short: '5军团CM', size: 'XX', sym: 'mech', atk: 5, def: 5, mov: 3, arrival: 3, entry: 'I1' },
    { id: 'g9', side: 'gov', name: '首警司野炮团（金浦野炮）', short: '首警司炮', size: 'III', sym: 'arty', atk: 1, def: 1, mov: 2, weak: true, artillery: 3, arrival: 3, entry: 'D1' },
    // 反叛军（墨绿）：10 个单位
    { id: 'r1', side: 'reb', name: '保安司直属', short: '保安司', size: 'I', sym: 'hq', atk: 1, def: 1, mov: 2, weak: true, general: { name: '全斗焕', mod: 2 }, arrival: 'S', entry: 'F2' },
    { id: 'r2', side: 'reb', name: '首警司第30警备团', short: '首警司30', size: 'III', sym: 'inf', atk: 2, def: 2, mov: 2, weak: true, general: { name: '卢泰愚', mod: 1 }, arrival: 'S', entry: 'F2' },
    { id: 'r3', side: 'reb', name: '首警司第33警备团', short: '首警司33', size: 'III', sym: 'inf', atk: 2, def: 2, mov: 2, weak: true, arrival: 'S', entry: 'G2' },
    { id: 'r11', side: 'reb', name: '首警司宪兵团', short: '首警司MP', size: 'III', sym: 'mp', atk: 2, def: 2, mov: 2, weak: true, arrival: 'S', entry: 'G2' },
    { id: 'r5', side: 'reb', name: '特战司第1空输旅', short: '特战司1', size: 'X', sym: 'para', atk: 3, def: 3, mov: 3, arrival: 1, entry: 'A7', gentleman: true },
    { id: 'r4', side: 'reb', name: '第1军团第9师团', short: '1军团9', size: 'XX', sym: 'inf', atk: 5, def: 5, mov: 3, arrival: 1, entry: 'A1' },
    { id: 'r9', side: 'reb', name: '特战司第5空输旅', short: '特战司5', size: 'X', sym: 'para', atk: 3, def: 3, mov: 3, arrival: 2, entry: 'A7' },
    { id: 'r7', side: 'reb', name: '特战司第3空输旅', short: '特战司3', size: 'X', sym: 'para', atk: 3, def: 3, mov: 3, arrival: 2, entry: 'I7' },
    { id: 'r8', side: 'reb', name: '第1军团第30师团', short: '1军团30', size: 'XX', sym: 'inf', atk: 5, def: 5, mov: 3, arrival: 3, entry: 'A1' },
    { id: 'r10', side: 'reb', name: '第1军团第2装甲旅', short: '1军团2', size: 'X', sym: 'armor', atk: 3, def: 3, mov: 3, arrival: 3, entry: 'A1' },
  ];

  // 开局同格多单位需玩家自选绑定的将领（反叛军全斗焕、卢泰愚同在 F2）
  const OPENING_GENERAL_BINDS = [
    { side: 'reb', hex: 'F2', general: { name: '全斗焕', mod: 2 } },
    { side: 'reb', hex: 'F2', general: { name: '卢泰愚', mod: 1 } },
  ];

  const SIZE_NAME = { XX: '师', X: '旅', III: '团', I: '连' };
  function sizeVP(size) { return (size === 'XX' || size === 'X') ? 2 : 1; }
  function sizeName(size) { return SIZE_NAME[size]; }

  const RULE_TEXT = {
    crt: '行动阶段可自由穿插移动与进攻（每单位每回合最多移动1次、进攻1次，已进攻单位不可再移动；同一敌方格可被不同未进攻单位多次攻打）。同批向同一目标格宣告的多单位进攻自动合并为同一场合攻。战力比＝总攻击力÷总防御力，向防守有利方向取整，最大3:1、最小1:2（攻0也按1:2）。AE攻方损1；EX双方各损1（攻方先移除，不可挺进）；DR守方全退1格；D1守方损1；D1R守方损1且余部退；DE守方全灭。可选规则14.2开启时，有将领参战的攻方投骰前可花1点资源使骰点-1（最低为1）。',
    terrain: '平地/目标城市进入1MP，山地2MP。F2 景福宫为蓝色目标城市（默认反叛军占领），其余5座红色目标城市默认政府军占领。汉江沿格边流过，只能经桥梁跨越：幸州大桥A4–A5、第二汉江大桥B4–B5、第一汉江大桥D6–E6、无名桥G6–G7与H5–I6；C5首尔大桥格只能与D4、C6往来，D5为水面不可进入。守方在目标城市或山地防御力加倍（将领修正不加倍，不叠加）。',
    zoc: '所有单位对相邻6格形成控制区，控制区不跨越河川（有桥也不跨）。进入敌方控制区必须停止；从控制区内出发可以离开，或直接进入另一个敌控格（仅1格）。撤退避开敌控区，被迫撤入敌控区时该堆叠移除1个单位（2单位堆叠由防守方自选移除）；撤退进入满堆叠友方格须继续再退1格直至符合堆叠上限。',
    stack: '山地每格1个单位，其它地形最多2个；双方单位不能同格。移动不可进入或穿过已满堆叠的己方格；增援登场格若已满则自动顺延至最近相邻未满格。将领与标记不计入堆叠。',
    activate: '回合顺序为竞价→激活→增援→行动（移动与战斗合并自由穿插）。1点资源激活5点战斗力（弱攻击力按印刷值计）；可选规则14.1开启时政府军每回合仅5点资源。未激活单位不能移动/攻击，可以防御。本回合新登场增援默认已激活。反叛军逼近陆军本部(G5)两格内触发陆本撤离（<5优先自动撤往H3，H3不可用时自选G4/H4）。',
    general: '开局反叛军可自选全斗焕、卢泰愚绑定到 F2 的单位。激活或行动阶段（战斗结算前），同格己方未锁定单位之间可自由更换非固定将领绑定。将领与己方单位绑定同移同战，修正值不加倍，一个单位可同时绑多名将领；所绑单位被歼时掷骰≤4逃往两格内己方单位，>4阵亡/被俘。卢载铉不提供修正、不可移动与战后挺进（激活后可对相邻敌军主动进攻），所在单位撤退或被歼即被俘。',
  };

  return {
    COLS: COLS, ROWS: ROWS, HEXES: HEXES, OBJECTIVES: OBJECTIVES,
    RIVER_SIDES: RIVER_SIDES, BRIDGES: BRIDGES, REB_BRIDGE_LIMIT: REB_BRIDGE_LIMIT,
    DEFAULT_OCCUPANT: DEFAULT_OCCUPANT, CRT: CRT, UNITS: UNITS,
    OPENING_GENERAL_BINDS: OPENING_GENERAL_BINDS,
    sizeVP: sizeVP, sizeName: sizeName, RULE_TEXT: RULE_TEXT,
  };
});
