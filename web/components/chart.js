// Minimal SVG area/line chart. No external dependencies.
import { escapeHtml } from '../util.js';

const NS = 'http://www.w3.org/2000/svg';

function el(name, attrs) {
  const node = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, v);
  return node;
}

export function renderChart(container, { series, labels = [], height = 220 }) {
  container.innerHTML = '';
  const width = 800;
  const padL = 56;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const allValues = series.flatMap((s) => s.data).filter((v) => Number.isFinite(v));
  const max = allValues.length ? Math.max(...allValues) : 0;
  const top = max > 0 ? max : 1;

  const svg = el('svg', {
    class: 'chart',
    viewBox: `0 0 ${width} ${height}`,
    preserveAspectRatio: 'none',
    role: 'img',
  });

  const grid = el('g', { class: 'chart-grid' });
  for (let i = 0; i <= 4; i += 1) {
    const y = padT + (innerH / 4) * i;
    grid.appendChild(el('line', { x1: padL, y1: y, x2: width - padR, y2: y }));
  }
  svg.appendChild(grid);

  const n = Math.max(...series.map((s) => s.data.length), 1);
  const xFor = (i) => padL + (n <= 1 ? innerW / 2 : (innerW / (n - 1)) * i);
  const yFor = (v) => padT + innerH - (v / top) * innerH;

  series.forEach((s) => {
    if (!s.data.length) return;
    const linePts = s.data.map((v, i) => `${xFor(i).toFixed(1)},${yFor(v).toFixed(1)}`);
    const areaPts = [`${xFor(0).toFixed(1)},${(padT + innerH).toFixed(1)}`]
      .concat(linePts)
      .concat([`${xFor(s.data.length - 1).toFixed(1)},${(padT + innerH).toFixed(1)}`]);

    svg.appendChild(el('polygon', {
      class: 'chart-area',
      points: areaPts.join(' '),
      fill: s.color,
    }));
    svg.appendChild(el('polyline', {
      class: 'chart-line',
      points: linePts.join(' '),
      stroke: s.color,
    }));
  });

  const axis = el('g', { class: 'chart-axis' });
  axis.appendChild(el('text', { x: 4, y: padT + 4 })).textContent = formatCompact(top);
  axis.appendChild(el('text', { x: 4, y: padT + innerH })).textContent = '0';
  if (labels.length) {
    const first = el('text', { x: padL, y: height - 6 });
    first.textContent = escapeHtml(labels[0]);
    axis.appendChild(first);
    const last = el('text', { x: width - padR, y: height - 6, 'text-anchor': 'end' });
    last.textContent = escapeHtml(labels[labels.length - 1]);
    axis.appendChild(last);
  }
  svg.appendChild(axis);
  container.appendChild(svg);
}

function formatCompact(v) {
  if (v >= 1e9) return (v / 1e9).toFixed(1) + 'G';
  if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + 'k';
  return String(Math.round(v));
}

export function legend(items) {
  const frag = document.createDocumentFragment();
  items.forEach((i) => {
    const key = document.createElement('span');
    key.className = 'key';
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.background = i.color;
    key.appendChild(swatch);
    key.appendChild(document.createTextNode(i.label));
    frag.appendChild(key);
  });
  return frag;
}