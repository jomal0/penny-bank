// Small SVG charts for the reports. No libraries.
(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const node = (tag, attrs, text) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const short = minor => {
    const n = minor / 100, a = Math.abs(n), sign = n < 0 ? '−' : '';
    return sign + (a >= 1e6 ? `${+(a / 1e6).toFixed(1)}m` : a >= 1e3 ? `${+(a / 1e3).toFixed(1)}k` : String(Math.round(a)));
  };
  const W = 320, H = 180, LEFT = 40, RIGHT = 8, TOP = 10, BOTTOM = 22;

  function frame(label, min, max) {
    const svg = node('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': label });
    const y = v => TOP + (H - TOP - BOTTOM) * (max - v) / (max - min || 1);
    for (const v of [...new Set([min, min + (max - min) / 2, max, 0])]) {
      if (v === min + (max - min) / 2 && min < 0) continue;
      svg.append(node('line', { x1: LEFT, x2: W - RIGHT, y1: y(v), y2: y(v), class: 'grid' }),
        node('text', { x: LEFT - 5, y: y(v) + 4, 'text-anchor': 'end' }, short(v)));
    }
    return { svg, y };
  }
  function axis(svg, names, x) {
    const every = Math.ceil(names.length / 6);
    names.forEach((name, i) => { if (i % every === 0) svg.append(node('text', { x: x(i), y: H - 6, 'text-anchor': 'middle' }, name)); });
  }

  // Two bars per period: money in and money spent
  function bars(points, label) {
    const max = Math.max(100, ...points.map(p => Math.max(p.income, p.spent)));
    const { svg, y } = frame(label, 0, max);
    const slot = (W - LEFT - RIGHT) / points.length, width = Math.min(14, slot * 0.38);
    points.forEach((p, i) => {
      const mid = LEFT + slot * (i + 0.5);
      for (const [value, cls, x] of [[p.income, 'in', mid - width], [p.spent, 'out', mid]]) {
        if (value <= 0) continue;
        const rect = node('rect', { x, width: Math.max(1, width - 1), y: y(value), height: Math.max(1, y(0) - y(value)), rx: Math.min(3, width / 3), class: cls });
        rect.append(node('title', {}, `${p.name}: ${cls === 'in' ? 'in' : 'spent'} ${short(value)}`));
        svg.append(rect);
      }
    });
    axis(svg, points.map(p => p.name), i => LEFT + slot * (i + 0.5));
    return svg;
  }

  function line(points, label) {
    const values = points.map(p => p.available);
    const max = Math.max(100, ...values), min = Math.min(0, ...values);
    const { svg, y } = frame(label, min, max);
    const slot = (W - LEFT - RIGHT) / points.length, x = i => LEFT + slot * (i + 0.5);
    svg.append(node('path', { d: values.map((v, i) => `${i ? 'L' : 'M'}${x(i)} ${y(v)}`).join(' '), class: 'now' }));
    values.forEach((v, i) => { if (values.length <= 31 || i === values.length - 1) svg.append(node('circle', { cx: x(i), cy: y(v), r: 3, class: 'now dot' })); });
    axis(svg, points.map(p => p.name), x);
    return svg;
  }

  const COLOURS = ['#138262', '#e0a800', '#c0432f', '#3b7dd8', '#8a5cc2', '#d9731a', '#2a9d9d', '#c2528a', '#8a9691'];
  // parts: [name, value] largest first. centre is the text in the hole.
  function donut(parts, centre, label) {
    const total = parts.reduce((n, p) => n + p[1], 0) || 1;
    const svg = node('svg', { viewBox: '0 0 120 120', class: 'donut', role: 'img', 'aria-label': label });
    const r = 46, length = 2 * Math.PI * r;
    let from = 0;
    parts.forEach(([name, value], i) => {
      const share = value / total * length;
      const arc = node('circle', { cx: 60, cy: 60, r, fill: 'none', stroke: COLOURS[i % COLOURS.length], 'stroke-width': 18,
        'stroke-dasharray': `${share} ${length - share}`, 'stroke-dashoffset': -from, transform: 'rotate(-90 60 60)' });
      arc.append(node('title', {}, `${name}: ${Math.round(value / total * 100)}%`));
      svg.append(arc);
      from += share;
    });
    svg.append(node('text', { x: 60, y: 57, 'text-anchor': 'middle', class: 'total' }, centre), node('text', { x: 60, y: 72, 'text-anchor': 'middle' }, 'spent'));
    return svg;
  }

  window.Charts = { bars, line, donut, short, COLOURS };
})();
