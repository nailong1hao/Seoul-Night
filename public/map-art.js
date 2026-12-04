/* 矢量制图：河道、桥梁、山体全部由规则数据（engine-data.js）生成，
 * 画面与规则地形一一对应；原版照片仅作为判读依据，网页不加载任何地图照片。 */
(function (root) {
  'use strict';
  const M = root.SeoulMap, D = root.SeoulData;
  const f2 = n => Number(n.toFixed(1));
  const pt = p => f2(p[0]) + ',' + f2(p[1]);
  const escXml = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const svg = (tag, attrs, content = '') => '<' + tag + ' ' + Object.entries(attrs).map(([k, v]) => k + '="' + escXml(v) + '"').join(' ') + '>' + content + '</' + tag + '>';
  const path = (d, attrs = {}) => svg('path', { d, ...attrs });
  const text = (x, y, value, attrs = {}) => svg('text', { x: f2(x), y: f2(y), ...attrs }, escXml(value));
  const P = { land: '#e6e4da', water: '#3f6a92', waterLight: '#7aa0bd', bank: '#d9cfa8', forest: '#9ea984', forestEdge: '#717e62', city: '#c9aaa3', building: '#f1e9dc', cityInk: '#6e5354', cityBlue: '#9db6cc', buildingBlue: '#e9f0f5', cityBlueInk: '#52677a' };

  // ---------- 几何工具 ----------
  const key = p => p.map(n => n.toFixed(2)).join(',');
  function hash(x, y) { const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453; return s - Math.floor(s); }
  function sharedEdge(a, b) {
    const vb = new Set(M.vertices(b).map(key));
    return M.vertices(a).filter(p => vb.has(key(p)));
  }
  /** Catmull-Rom 平滑曲线 */
  function smooth(pts, closed) {
    const n = pts.length, get = i => closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))];
    let d = 'M' + pt(pts[0]);
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
      d += 'C' + pt([p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6]) + ' ' + pt([p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]) + ' ' + pt(p2);
    }
    return d + (closed ? 'Z' : '');
  }
  /** 折线细分并按法向做确定性抖动，使河道、山体边缘自然 */
  function wiggle(pts, parts, amp, closed) {
    const out = [], n = pts.length, segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
      for (let k = 0; k < parts; k++) {
        const t = k / parts, x = a[0] + dx * t, y = a[1] + dy * t;
        const o = k === 0 ? 0 : (hash(x, y) - .5) * 2 * amp;
        out.push([x - dy / len * o, y + dx / len * o]);
      }
    }
    if (!closed) out.push(pts[n - 1]);
    return out;
  }
  /** 一组格子的外轮廓（按格边并集） */
  function clusterOutline(ids) {
    const edges = new Map();
    for (const id of ids) {
      const v = M.vertices(id);
      for (let i = 0; i < 6; i++) {
        const a = v[i], b = v[(i + 1) % 6], k = [key(a), key(b)].sort().join('|');
        if (edges.has(k)) edges.delete(k); else edges.set(k, [a, b]);
      }
    }
    const list = [...edges.values()];
    if (!list.length) return [];
    const loop = [list[0][0], list[0][1]];
    list.splice(0, 1);
    while (list.length) {
      const end = key(loop[loop.length - 1]);
      const i = list.findIndex(([a, b]) => key(a) === end || key(b) === end);
      if (i < 0) break;
      const [a, b] = list.splice(i, 1)[0];
      loop.push(key(a) === end ? b : a);
    }
    loop.pop();
    return loop;
  }
  function centroid(pts) { return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length]; }
  function insetToward(pts, c, px, jitter) {
    return pts.map(p => {
      const dx = c[0] - p[0], dy = c[1] - p[1], len = Math.hypot(dx, dy) || 1;
      const k = px + (hash(p[0], p[1]) - .5) * 2 * jitter;
      return [p[0] + dx / len * k, p[1] + dy / len * k];
    });
  }

  // ---------- 山地：按山地格并集生成山体，等高线内缩 ----------
  function mountainGroups() {
    const ids = Object.keys(D.HEXES).filter(id => D.HEXES[id].t === 'mountain');
    ids.push('H3'); // 首警司建在山体上（规则 Q12），画面保留山体，城市叠在上面
    const groups = [], seen = new Set();
    for (const id of ids) {
      if (seen.has(id)) continue;
      const g = [id]; seen.add(id);
      for (let i = 0; i < g.length; i++) for (const n of root.SeoulEngine.neighbors(g[i])) if (ids.indexOf(n) >= 0 && !seen.has(n)) { seen.add(n); g.push(n); }
      groups.push(g);
    }
    return groups;
  }
  function mountain(ids) {
    const outline = clusterOutline(ids), c = centroid(outline);
    const body = insetToward(wiggle(outline, 3, 9, true), c, 10, 7);
    let out = path(smooth(body, true), { fill: P.forest, stroke: P.forestEdge, 'stroke-width': 1.8 });
    for (const s of [.84, .66, .48]) {
      const ring = body.map(p => [c[0] + (p[0] - c[0]) * s, c[1] + (p[1] - c[1]) * s]);
      out += path(smooth(ring, true), { fill: 'none', stroke: P.forestEdge, 'stroke-width': 1.1, opacity: .36 });
    }
    return out;
  }

  // ---------- 汉江：沿规则河边生成 ----------
  function chain(sides) { // 有序河边 -> 顶点序列
    const pts = [];
    for (let i = 0; i < sides.length; i++) {
      const e = sharedEdge(sides[i][0], sides[i][1]);
      if (i === 0) {
        const nx = sides[1] ? new Set(sharedEdge(sides[1][0], sides[1][1]).map(key)) : new Set();
        const first = nx.has(key(e[0])) ? e[1] : e[0];
        pts.push(first, first === e[0] ? e[1] : e[0]);
      } else {
        const last = key(pts[pts.length - 1]);
        pts.push(key(e[0]) === last ? e[1] : e[0]);
      }
    }
    return pts;
  }
  function bridgeShape(mid, angle, length, name, labelOffset) {
    let out = '<g transform="translate(' + pt(mid) + ') rotate(' + f2(angle) + ')">';
    out += svg('rect', { x: f2(-length / 2 - 4), y: -15, width: f2(length + 8), height: 30, rx: 3, fill: P.bank });
    out += svg('rect', { x: f2(-length / 2), y: -10, width: f2(length), height: 20, fill: '#eeead9', stroke: '#5f645a', 'stroke-width': 2 });
    out += path('M' + f2(-length / 2) + ' -5H' + f2(length / 2) + 'M' + f2(-length / 2) + ' 5H' + f2(length / 2), { stroke: '#b0b09d', 'stroke-width': 1 });
    for (let x = -length / 2 + 10; x < length / 2; x += 14) out += path('M' + f2(x) + ' -10V10', { stroke: '#a2a694', 'stroke-width': 1, opacity: .7 });
    out += '</g>';
    if (name) out += text(mid[0] + labelOffset[0], mid[1] + labelOffset[1], name, { class: 'map-bridge-name', 'text-anchor': 'middle' });
    return out;
  }

  function render() {
    let s = '<defs><clipPath id="mapClip">' + path(M.borderPath) + '</clipPath></defs>';
    s += svg('rect', { x: 10, y: 10, width: 1380, height: 1300, rx: 8, fill: '#f0eee4', stroke: '#b0b7ab', 'stroke-width': 1.5 });
    s += text(70, 46, '首尔 · 作战地域', { class: 'map-sheet-title' });
    s += text(1330, 46, '1979 年 12 月 12 日', { class: 'map-sheet-meta', 'text-anchor': 'end' });
    s += '<g clip-path="url(#mapClip)">';
    s += svg('rect', { width: M.width, height: M.height, fill: P.land });

    for (const g of mountainGroups()) s += mountain(g);

    // 河道：西段（图边→A4|A5→A5|B4→B4|B5→C5 水面）与东段（D5 水面→D6|E6→……→I5|I6→图边）
    const west = chain([['A4', 'A5'], ['A5', 'B4'], ['B4', 'B5']]);
    const east = chain([['D6', 'E6'], ['E6', 'E7'], ['E7', 'F6'], ['F6', 'F7'], ['F6', 'G7'], ['G6', 'G7'], ['G6', 'H6'], ['H5', 'H6'], ['H5', 'I6'], ['I5', 'I6']]);
    const c5 = M.cells.C5, d5 = M.cells.D5;
    const westLine = wiggle([[0, west[0][1] - 6]].concat(west, [[c5.x - 20, c5.y + 24]]), 3, 5, false);
    const eastLine = wiggle([[d5.x + 18, d5.y + 30]].concat(east, [[1400, east[east.length - 1][1] - 8]]), 3, 5, false);
    // 水面：C5、D5 两格（略向内收，保持格界可读）
    const lake = clusterOutline(['C5', 'D5']), lc = centroid(lake);
    const lakeBody = insetToward(wiggle(lake, 3, 7, true), lc, 7, 5);
    for (const [w, col] of [[54, P.bank], [40, P.water]]) {
      s += path(smooth(westLine, false), { fill: 'none', stroke: col, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      s += path(smooth(eastLine, false), { fill: 'none', stroke: col, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    }
    s += path(smooth(lakeBody, true), { fill: P.water, stroke: P.bank, 'stroke-width': 8, 'stroke-linejoin': 'round' });
    // 被湖岸描边压住的河口再补一层水色
    s += path(smooth(westLine.slice(-4), false), { fill: 'none', stroke: P.water, 'stroke-width': 40, 'stroke-linecap': 'round' });
    s += path(smooth(eastLine.slice(0, 4), false), { fill: 'none', stroke: P.water, 'stroke-width': 40, 'stroke-linecap': 'round' });
    s += path(smooth(westLine, false), { fill: 'none', stroke: P.waterLight, 'stroke-width': 2, opacity: .55, 'stroke-dasharray': '26 18' });
    s += path(smooth(eastLine, false), { fill: 'none', stroke: P.waterLight, 'stroke-width': 2, opacity: .55, 'stroke-dasharray': '26 18' });
    s += text(d5.x, d5.y - 8, '汉 江', { class: 'map-river-name', 'text-anchor': 'middle', transform: 'rotate(58 ' + f2(d5.x) + ' ' + f2(d5.y - 8) + ')' });
    s += text((M.cells.F7.x + M.cells.G7.x) / 2, M.cells.F7.y - 50, '한강', { fill: '#bad1de', 'font-size': 15, 'letter-spacing': 5, 'text-anchor': 'middle' });

    // 桥梁：跨格边的桥画在两格公共边的中点，方向沿两格中心连线
    const LABEL = { haengju: [-6, -44], hangang2: [0, 54], hangang1: [-58, 40] };
    for (const b of D.BRIDGES) {
      if (b.hex) continue;
      const A = M.cells[b.a], B = M.cells[b.b];
      const mid = [(A.x + B.x) / 2, (A.y + B.y) / 2];
      const ang = Math.atan2(B.y - A.y, B.x - A.x) * 180 / Math.PI;
      s += bridgeShape(mid, ang, 74, b.name.indexOf('无名') === 0 ? '' : b.name, LABEL[b.id] || [0, 0]);
    }
    // 首尔大桥格 C5：桥面从 D4 一侧边中点通到 C6 一侧边中点
    for (const b of D.BRIDGES) {
      if (!b.hex) continue;
      const h = M.cells[b.hex];
      const ea = sharedEdge(b.hex, b.a), eb = sharedEdge(b.hex, b.b);
      const pa = centroid(ea), pb = centroid(eb);
      const mid = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2];
      const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) + 14;
      s += bridgeShape(mid, Math.atan2(pb[1] - pa[1], pb[0] - pa[0]) * 180 / Math.PI, len, '', [0, 0]);
      s += text(h.x - 40, h.y - 62, b.name, { class: 'map-bridge-name', 'text-anchor': 'middle' });
    }

    // 三叉角标只标出格角；完整格线由用户按需打开。
    const junctions = new Set();
    for (const id in M.cells) {
      const verts = M.vertices(id);
      for (let i = 0; i < 6; i++) {
        const p = verts[i], k = key(p);
        if (junctions.has(k)) continue;
        junctions.add(k);
        let d = '';
        for (let j = 0; j < 3; j++) {
          const a = (j * 120 + (i % 2 ? 0 : 60)) * Math.PI / 180;
          d += 'M' + pt(p) + 'l' + f2(Math.cos(a) * 9) + ',' + f2(Math.sin(a) * 9);
        }
        s += path(d, { stroke: '#626e60', 'stroke-width': 1.25, opacity: .5, fill: 'none' });
      }
    }
    D.OBJECTIVES.forEach((id, i) => { s += city(id, D.HEXES[id].name, i + 1); });
    for (const id in M.cells) {
      const c = M.cells[id];
      s += text(c.x, c.y + 61, id, { class: 'map-grid-label', 'text-anchor': 'middle' });
    }
    s += '</g>';
    s += path(M.borderPath, { fill: 'none', stroke: '#6f7c70', 'stroke-width': 2 });
    s += '<g transform="translate(835,91)" fill="none" stroke="#5f7167" stroke-width="1.5"><circle r="19"/><path d="M0 -15L5 7 0 3 -5 7Z" fill="#5f7167"/><path d="M-26 0H-22M22 0H26"/></g>';
    s += text(835, 64, 'N', { fill: '#5f7167', 'font-size': 11, 'text-anchor': 'middle' });
    s += path('M70 1261H1330', { stroke: '#c2c7b9', 'stroke-width': 1 });
    s += svg('rect', { x: 71, y: 1280, width: 13, height: 10, fill: P.forest, stroke: P.forestEdge, 'stroke-width': 1 });
    s += text(93, 1290, '山地', { class: 'map-sheet-meta' });
    s += svg('rect', { x: 174, y: 1280, width: 13, height: 10, fill: P.water });
    s += text(196, 1290, '汉江（沿格边，经桥通过）', { class: 'map-sheet-meta' });
    s += svg('rect', { x: 400, y: 1280, width: 13, height: 10, fill: P.city, stroke: '#897974', 'stroke-width': 1 });
    s += text(422, 1290, '目标城市（政府军）', { class: 'map-sheet-meta' });
    s += svg('rect', { x: 582, y: 1280, width: 13, height: 10, fill: P.cityBlue, stroke: P.cityBlueInk, 'stroke-width': 1 });
    s += text(604, 1290, '蓝城（反叛军默认）', { class: 'map-sheet-meta' });
    s += text(1330, 1290, '依据实体版地图逐格判读 · 矢量重绘', { class: 'map-sheet-meta', 'text-anchor': 'end' });
    return s;
  }

  function city(id, name, seed) {
    const c = M.cells[id];
    const isBlue = D.DEFAULT_OCCUPANT[id] === 'reb';
    const fillBase = isBlue ? P.cityBlue : P.city;
    const bldFill = isBlue ? P.buildingBlue : P.building;
    const bldStroke = isBlue ? P.cityBlueInk : '#897974';
    const ink = isBlue ? P.cityBlueInk : P.cityInk;
    const emblemFill = isBlue ? '#e4edf4' : '#eee7d9';
    let out = '<g class="map-city' + (isBlue ? ' map-city-blue' : '') + '">';
    out += path('M' + (c.x - 62) + ',' + (c.y - 26) + 'Q' + c.x + ',' + (c.y - 63) + ' ' + (c.x + 61) + ',' + (c.y - 28) + 'L' + (c.x + 68) + ',' + (c.y + 22) + 'Q' + c.x + ',' + (c.y + 59) + ' ' + (c.x - 63) + ',' + (c.y + 28) + 'Z', { fill: fillBase, opacity: isBlue ? .48 : .4 });
    for (let row = -3; row <= 3; row++) {
      for (let col = -4; col <= 4; col++) {
        if ((col * col / 19 + row * row / 11) > 1 || (Math.abs(col) < 2 && Math.abs(row) < 2)) continue;
        const n = (col + 6) * 37 + (row + 5) * 19 + seed * 11;
        const x = c.x + col * 14 + (n % 5 - 2), y = c.y + row * 13 + (n % 7 - 3);
        const w = 6 + n % 5, h = 5 + n % 4;
        out += svg('rect', { x: f2(x - w / 2), y: f2(y - h / 2), width: w, height: h, rx: .5, fill: bldFill, stroke: bldStroke, 'stroke-width': 1.1, transform: 'rotate(' + ((n % 7) * 9 - 26) + ' ' + f2(x) + ' ' + f2(y) + ')' });
      }
    }
    out += svg('g', { transform: 'translate(' + c.x + ',' + c.y + ')', stroke: ink, 'stroke-width': 1.5, fill: emblemFill },
      path('M-19 7V-4H19V7ZM-24 -4L0 -15 24 -4ZM-23 10H23M-12 -1V6M-4 -1V6M4 -1V6M12 -1V6'));
    out += text(c.x, c.y - 50, name, { 'text-anchor': 'middle', class: 'map-place-name' });
    return out + '</g>';
  }

  root.SeoulMapArt = { render };
})(window);
