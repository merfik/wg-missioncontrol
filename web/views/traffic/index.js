// Traffic: range charts from /api/metrics + per-peer live rates.
import { api, errorMessage } from '../../core/api.js';
import { escapeHtml, formatBytes, formatRate, formatDateTime, shortKey } from '../../util.js';
import { renderChart, legend } from '../../components/chart.js';
import { buildTable } from '../../components/table.js';
import { mountViewCss } from '../../core/view.js';

const RANGES = [
  { key: '1h', hours: 1 },
  { key: '6h', hours: 6 },
  { key: '24h', hours: 24 },
  { key: '7d', hours: 168 },
];

let activePoller = null;
let activeCleanups = null;

function trackPoll(intervalMs, fn, key) {
  if (!activePoller || !activeCleanups) return;
  activeCleanups.push(activePoller.subscribe(key, fn, intervalMs));
}

export function render(container) {
  let range = '24h';
  let iface = '';
  let prev = null;

  container.innerHTML =
    '<div class="view-header"><div><h1>Traffic</h1><p>Throughput over time and live per-peer rates.</p></div></div>' +
    '<div class="range-bar" id="tr-ranges"></div>' +
    '<div class="toolbar"><select class="select filter" id="tr-iface"><option value="">All interfaces</option></select>' +
    '<div class="chart-summary" id="tr-summary"></div></div>' +
    '<div class="card chart-card"><div class="card-header"><h3>Throughput</h3><div class="legend" id="tr-legend"></div></div>' +
    '<div id="tr-chart"></div></div>' +
    '<div class="card"><div class="card-header"><h3>Live per-peer rates</h3></div><div id="tr-peers"></div></div>';

  const rangesEl = container.querySelector('#tr-ranges');
  const ifaceSel = container.querySelector('#tr-iface');
  const chartEl = container.querySelector('#tr-chart');
  const peersEl = container.querySelector('#tr-peers');
  const summaryEl = container.querySelector('#tr-summary');
  container.querySelector('#tr-legend').appendChild(
    legend([{ label: 'RX', color: '#22d3ee' }, { label: 'TX', color: '#34d399' }])
  );

  RANGES.forEach((r) => {
    const b = document.createElement('button');
    b.className = 'range-btn' + (r.key === range ? ' active' : '');
    b.textContent = r.key;
    b.addEventListener('click', () => {
      range = r.key;
      rangesEl.querySelectorAll('.range-btn').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      loadChart();
    });
    rangesEl.appendChild(b);
  });

  api.get('/api/interfaces').then((d) => {
    (d.interfaces || []).forEach((i) => {
      const opt = document.createElement('option');
      opt.value = String(i.id);
      opt.textContent = i.display_name || i.name;
      ifaceSel.appendChild(opt);
    });
  }).catch(() => {});

  ifaceSel.addEventListener('change', (e) => { iface = e.target.value; prev = null; loadChart(); });

  async function loadChart() {
    const hours = (RANGES.find((r) => r.key === range) || RANGES[2]).hours;
    let path = '/api/metrics?range=' + hours;
    if (iface) path += '&interface_id=' + iface;
    try {
      const data = await api.get(path);
      const metrics = (data.metrics || []).slice().reverse();
      const rx = metrics.map((m) => Number(m.rx_bytes) || 0);
      const tx = metrics.map((m) => Number(m.tx_bytes) || 0);
      const labels = metrics.map((m) => formatDateTime(m.ts));
      renderChart(chartEl, {
        labels: [labels[0] || '', labels[labels.length - 1] || ''],
        series: [
          { label: 'RX', color: '#22d3ee', data: rx },
          { label: 'TX', color: '#34d399', data: tx },
        ],
      });
      const totalRx = rx.reduce((a, b) => a + b, 0);
      const totalTx = tx.reduce((a, b) => a + b, 0);
      summaryEl.innerHTML = '<span>RX ' + escapeHtml(formatBytes(totalRx)) + '</span>' +
        '<span>TX ' + escapeHtml(formatBytes(totalTx)) + '</span>';
    } catch (e) {
      summaryEl.textContent = errorMessage(e);
    }
  }

  async function loadLive() {
    try {
      const data = await api.get('/api/traffic/live');
      const now = Number(data.generated_at) || Math.floor(Date.now() / 1000);
      const rows = (data.peers || []).map((p) => {
        let rate = 0;
        if (prev) {
          const key = p.public_key;
          const old = prev.map[key];
          if (old && now > old.ts) rate = ((p.rx_bytes + p.tx_bytes) - (old.rx + old.tx)) / (now - old.ts);
        }
        return { ...p, rate: Math.max(0, rate) };
      });
      prev = { ts: now, map: Object.fromEntries((data.peers || []).map((p) => [p.public_key, { rx: p.rx_bytes, tx: p.tx_bytes, ts: now }])) };

      const columns = [
        { key: 'name', label: 'Peer', render: (r) => escapeHtml(r.name || shortKey(r.public_key)) },
        { key: 'public_key', label: 'Public key', className: 'mono', render: (r) => escapeHtml(shortKey(r.public_key)) },
        { key: 'rx_bytes', label: 'RX', className: 'num', render: (r) => escapeHtml(formatBytes(r.rx_bytes)) },
        { key: 'tx_bytes', label: 'TX', className: 'num', render: (r) => escapeHtml(formatBytes(r.tx_bytes)) },
        { key: 'rate', label: 'Rate', className: 'num', render: (r) => escapeHtml(formatRate(r.rate)) },
      ];
      peersEl.innerHTML = '';
      if (!rows.length) {
        peersEl.innerHTML = '<div class="muted">No live peers.</div>';
        return;
      }
      peersEl.appendChild(buildTable({ columns, rows }));
    } catch (e) { /* transient */ }
  }

  loadChart();
  loadLive();
  trackPoll(30000, loadChart, 'traffic-chart');
  trackPoll(5000, loadLive, 'traffic-live');
}

export default {
  id: 'traffic',
  label: 'Traffic',
  path: '/traffic',
  title: 'Traffic',
  nav: 'traffic',
  roles: ['admin'],
  icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 17 9 11 13 15 21 7"></polyline><polyline points="15 7 21 7 21 13"></polyline></svg>',
  css: '/views/traffic/view.css',
  routes: [
    { path: '/traffic', title: 'Traffic', nav: 'traffic' },
  ],

  mount(container, ctx) {
    activePoller = ctx.poller;
    activeCleanups = [];
    this._cleanups = activeCleanups;
    this._styleCleanup = mountViewCss(this.css);
    render(container, ctx.params, ctx.path, ctx.router);
  },

  unmount() {
    (this._cleanups || []).forEach((unsubscribe) => unsubscribe());
    this._cleanups = [];
    activeCleanups = null;
    if (this._styleCleanup) this._styleCleanup();
    this._styleCleanup = null;
  },
};
