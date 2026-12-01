// Peer detail: config/template/server-config tabs, QR, metrics, expiry, owner.
import { api, errorMessage } from '../../core/api.js';
import { escapeHtml, shortKey, formatBytes, formatHandshake, formatDateTime, copyText, downloadText } from '../../util.js';
import { notify } from '../../components/toast.js';
import { renderChart, legend } from '../../components/chart.js';
import { mountViewCss } from '../../core/view.js';

let activePoller = null;
let activeCleanups = null;

function trackPoll(intervalMs, fn, key) {
  if (!activePoller || !activeCleanups) return;
  activeCleanups.push(activePoller.subscribe(key, fn, intervalMs));
}

export function render(container, params, path, router) {
  const id = Number(params.id);
  container.innerHTML = '<div class="muted">Loading…</div>';

  api.get('/api/clients/' + id).then((c) => {
    renderDetail(container, c, router);
    loadMetrics(container, id);
    trackPoll(15000, () => loadMetrics(container, id), 'peer-metrics-' + id);
  }).catch((e) => {
    container.innerHTML = '';
    const div = document.createElement('div');
    div.className = 'empty';
    div.innerHTML = '<div class="empty-title">Peer not found</div><div class="muted">' + escapeHtml(errorMessage(e)) + '</div>';
    container.appendChild(div);
  });
}

function renderDetail(container, c, router) {
  container.innerHTML =
    '<div class="view-header"><div class="row gap-2">' +
    '<a href="' + (router ? router.href('/peers') : '/peers') + '" data-link class="btn btn-sm">← Peers</a><h1>' + escapeHtml(c.name) + '</h1></div>' +
    '<div class="row gap-2">' +
    '<button class="btn btn-sm" id="pd-config">Config</button>' +
    '<button class="btn btn-sm" id="pd-template">Template</button>' +
    '<button class="btn btn-sm" id="pd-qr">QR</button>' +
    '<button class="btn btn-sm" id="pd-toggle">' + (c.enabled ? 'Disable' : 'Enable') + '</button></div></div>' +
    '<div class="detail-grid">' +
    '  <div>' +
    '    <div class="card"><div class="card-header"><h3>Details</h3></div>' +
    '      <dl class="kv">' +
    kv('Address', c.address) + kv('Public key', c.public_key) +
    kv('Interface', c.interface_name || ('#' + c.interface_id)) +
    kv('DNS', c.dns) + kv('Allowed IPs', c.allowed_ips) + kv('Endpoint', c.endpoint) +
    kv('Keepalive', c.persistent_keepalive) +
    kv('Expires', c.expires_at || 'never') +
    kv('Owner', c.user_id ? ('client #' + c.user_id) : 'admin') +
    kv('Created', c.created_at) +
    '</dl></div>' +
    '    <div class="card mt-4"><div class="card-header"><h3>Traffic (last 24h)</h3>' +
    '      <div class="legend" id="pd-legend"></div></div><div id="pd-chart"></div></div>' +
    '  </div>' +
    '  <div class="card"><div class="card-header"><h3>Live</h3></div>' +
    '    <dl class="kv">' +
    kv('Handshake', formatHandshake(c.last_handshake)) +
    kv('RX', formatBytes(c.rx_bytes)) + kv('TX', formatBytes(c.tx_bytes)) +
    '</dl>' +
    '<div class="qr-box mt-4" id="pd-qrbox"><img alt="QR" src="/api/clients/' + c.id + '/qr?v=' + Date.now() + '"></div>' +
    '</div>' +
    '</div>';

  container.querySelector('#pd-config').addEventListener('click', () => openConfig(c.id, 'config'));
  container.querySelector('#pd-template').addEventListener('click', () => openConfig(c.id, 'template'));
  container.querySelector('#pd-qr').addEventListener('click', () => openConfig(c.id, 'qr'));
  container.querySelector('#pd-toggle').addEventListener('click', async () => {
    try {
      await api.post('/api/clients/' + c.id + '/' + (c.enabled ? 'disable' : 'enable'));
      notify.success(c.enabled ? 'Peer disabled' : 'Peer enabled');
      render(container, { id: c.id }, '', router);
    } catch (e) { notify.error(errorMessage(e)); }
  });
}

async function loadMetrics(container, id) {
  const chart = container.querySelector('#pd-chart');
  if (!chart) return;
  try {
    const data = await api.get('/api/metrics?range=24h&client_id=' + id);
    const metrics = (data.metrics || []).slice().reverse();
    const rx = metrics.map((m) => Number(m.rx_bytes) || 0);
    const tx = metrics.map((m) => Number(m.tx_bytes) || 0);
    const labels = metrics.map((m) => formatDateTime(m.ts));
    renderChart(chart, {
      labels: [labels[0] || '', labels[labels.length - 1] || ''],
      series: [
        { label: 'RX', color: '#22d3ee', data: rx },
        { label: 'TX', color: '#34d399', data: tx },
      ],
    });
    const legendEl = container.querySelector('#pd-legend');
    if (legendEl && !legendEl.childElementCount) {
      legendEl.appendChild(legend([
        { label: 'RX', color: '#22d3ee' },
        { label: 'TX', color: '#34d399' },
      ]));
    }
  } catch (e) { /* ignore */ }
}

function kv(k, v) {
  return '<dt>' + escapeHtml(k) + '</dt><dd>' + escapeHtml(v || '—') + '</dd>';
}

function openConfig(id, kind) {
  import('../../components/config-drawer.js').then((m) => m.openConfigDrawer(id, kind));
}

export default {
  id: 'peer-detail',
  label: 'Peer detail',
  path: '/peers/:id',
  title: 'Peer detail',
  nav: false,
  roles: ['admin'],
  icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2l9 5v10l-9 5-9-5V7z"></path><path d="M12 22V12"></path></svg>',
  css: '/views/peer-detail/view.css',
  routes: [
    { path: '/peers/:id', title: 'Peer detail', nav: 'peers' },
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
