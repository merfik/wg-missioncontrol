// Minimal dependency-free SVG line/area chart. Series are drawn as stacked-
// free overlapping areas with lines; the y-axis uses "nice" rounded steps.

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(name, attrs = {}) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

function niceMax(value) {
  if (value <= 0) return 1;
  const exponent = Math.floor(Math.log10(value));
  const magnitude = Math.pow(10, exponent);
  const normalized = value / magnitude;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return step * magnitude;
}

function compact(value) {
  if (value >= 1e9) return (value / 1e9).toFixed(1) + 'G';
  if (value >= 1e6) return (value / 1e6).toFixed(1) + 'M';
  if (value >= 1e3) return (value / 1e3).toFixed(1) + 'k';
  return String(Math.round(value));
}

/**
 * @param {HTMLElement} container
 * @param {{series: Array<{label: string, color: string, data: number[]}>,
 *          labels?: string[], height?: number, emptyHint?: string}} options
 */
export function renderChart(container, { series = [], labels = [], height = 220, emptyHint = '' }) {
  container.replaceChildren();
  const hasData = series.some((s) => s.data.length > 0);

  if (!hasData) {
    const empty = document.createElement('div');
    empty.className = 'chart-empty';
    empty.textContent = emptyHint || 'No data for this range yet.';
    container.appendChild(empty);
    return;
  }

  const width = 800;
  const padL = 52;
  const padR = 12;
  const padT = 14;
  const padB = 24;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const allValues = series.flatMap((s) => s.data).filter((v) => Number.isFinite(v));
  const top = niceMax(Math.max(0, ...allValues));
  const pointCount = Math.max(...series.map((s) => s.data.length), 1);

  const xFor = (index) => padL + (pointCount <= 1 ? innerW / 2 : (innerW / (pointCount - 1)) * index);
  const yFor = (value) => padT + innerH - (value / top) * innerH;

  const svg = svgEl('svg', {
    class: 'chart',
    viewBox: `0 0 ${width} ${height}`,
    preserveAspectRatio: 'none',
    role: 'img',
    'aria-label': 'time series chart',
  });
  svg.style.height = height + 'px';

  const grid = svgEl('g', { class: 'chart-grid' });
  const axis = svgEl('g', { class: 'chart-axis' });
  for (let i = 0; i <= 4; i += 1) {
    const y = padT + (innerH / 4) * i;
    grid.appendChild(svgEl('line', { x1: padL, y1: y, x2: width - padR, y2: y }));
    const tick = svgEl('text', { x: 4, y: y + 3 });
    tick.textContent = compact(top * (1 - i / 4));
    axis.appendChild(tick);
  }
  svg.appendChild(grid);

  series.forEach((s) => {
    if (!s.data.length) return;
    const values = s.data.map((v) => Math.max(0, Number(v) || 0));
    const linePoints = values.map((v, i) => `${xFor(i).toFixed(1)},${yFor(v).toFixed(1)}`).join(' ');
    const areaPoints = [
      `${xFor(0).toFixed(1)},${padT + innerH}`,
      ...values.map((v, i) => `${xFor(i).toFixed(1)},${yFor(v).toFixed(1)}`),
      `${xFor(s.data.length - 1).toFixed(1)},${padT + innerH}`,
    ].join(' ');

    svg.appendChild(svgEl('polygon', { class: 'chart-area', points: areaPoints, fill: s.color }));
    svg.appendChild(svgEl('polyline', { class: 'chart-line', points: linePoints, stroke: s.color }));
  });

  if (labels.length) {
    const first = svgEl('text', { x: padL, y: height - 6 });
    first.textContent = labels[0];
    axis.appendChild(first);
    const last = svgEl('text', { x: width - padR, y: height - 6, 'text-anchor': 'end' });
    last.textContent = labels[labels.length - 1];
    axis.appendChild(last);
  }

  svg.appendChild(axis);
  container.appendChild(svg);
}

export function legend(items) {
  const frag = document.createDocumentFragment();
  items.forEach((item) => {
    const key = document.createElement('span');
    key.className = 'key';
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.background = item.color;
    key.append(swatch, document.createTextNode(item.label));
    frag.appendChild(key);
  });
  return frag;
}