/* 原版布局的规整矢量格网。平顶六角，奇数列下移半格；无照片坐标与图片依赖。 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.SeoulMap = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const radius = 90, rowHeight = Math.sqrt(3) * radius;
  const cells = {};
  for (let col = 0; col < 9; col++) {
    for (let row = 0; row < 7; row++) {
      cells['ABCDEFGHI'[col] + (row + 1)] = {
        x: 160 + col * radius * 1.5,
        y: 145 + row * rowHeight + (col % 2) * rowHeight / 2,
        rx: radius, ry: rowHeight / 2,
      };
    }
  }
  function vertices(id, inset) {
    const c = cells[id];
    if (!c) return [];
    const f = inset == null ? 1 : inset;
    return [[-1, 0], [-0.5, -1], [0.5, -1], [1, 0], [0.5, 1], [-0.5, 1]]
      .map(([dx, dy]) => [c.x + dx * c.rx * f, c.y + dy * c.ry * f]);
  }
  function points(id, inset) {
    return vertices(id, inset).map(([x, y]) => x.toFixed(3) + ',' + y.toFixed(3)).join(' ');
  }
  const edges = new Map();
  for (const id in cells) {
    const v = vertices(id);
    for (let i = 0; i < 6; i++) {
      const a = v[i], b = v[(i + 1) % 6];
      const key = [a, b].map(p => p.map(n => n.toFixed(3)).join(',')).sort().join('|');
      if (edges.has(key)) edges.delete(key); else edges.set(key, [a, b]);
    }
  }
  const boundary = [...edges.values()];
  const keyOf = p => p.map(n => n.toFixed(3)).join(',');
  const outline = [boundary[0][0], boundary[0][1]];
  boundary.splice(0, 1);
  while (boundary.length) {
    const end = keyOf(outline[outline.length - 1]);
    const index = boundary.findIndex(([a, b]) => keyOf(a) === end || keyOf(b) === end);
    if (index < 0) throw new Error('Map boundary is not continuous');
    const [a, b] = boundary.splice(index, 1)[0];
    outline.push(keyOf(a) === end ? b : a);
  }
  const borderPath = 'M' + outline.map(p => p.map(n => n.toFixed(3)).join(',')).join('L') + 'Z';
  return { width: 1400, height: 1320, viewBox: { x: 0, y: 0, width: 1400, height: 1320 }, cells, vertices, points, borderPath };
});
