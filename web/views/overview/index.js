// Overview: totals, live throughput, interface health, alerts, expiring peers,
// recent audit.
import { api, errorMessage } from '../../core/api.js';
import { escapeHtml, formatBytes, formatRate, formatNumber, formatHandshake, formatRelative } from '../../util.js';
import { renderChart, legend } from '../../components/chart.js';
import { emptyState } from '../../components/table.js';
import { notify } from '../../components/toast.js';
import { mountViewCss } from '../../core/view.js';

const RX_COLOR = '#22d3ee';
const TX_COLOR = '#34d399';

let activePoller = null;
let activeCleanups = null;

function trackPoll(intervalMs, fn, key) {
  if (!activePoller || !activeCleanups) return;
  activeCleanups.push(activePoller.subscribe(key, fn, intervalMs));
}

export function render(container, params, path, router) {
  container.innerHTML =
    '<div class="view-header"><div><h1>Overview</h1><p>Network status at a glance</p></div>' +
    '<button class="btn btn-sm" id="ov-refresh">Refresh</button></div>' +
    '<div id="ov-stats" class="grid grid-4 overview-stats"></div>' +
    '<div class="grid grid-2">' +
    '  <div class="card chart-card"><div class="card-header"><h3>Live throughput</h3>' +
    '    <div class="legend" id="ov-legend"></div></div>' +
    '    <div id="ov-chart"></div></div>' +
    '  <div class="card"><div class="card-header"><h3>Interface health</h3></div>' +
    '    <div id="ov-ifaces" class="iface-grid"></div></div>' +
    '</div>' +
    '<div class="grid grid-2 mt-4">' +
    '  <div class="card"><div class="card-header"><h3>Alerts</h3>' +
    '    <button class="btn btn-sm" id="ov-ackall">Ack all</button></div>' +
    '    <div id="ov-alerts"></div></div>' +
    '  <div class="card"><div class="card-header"><h3>Expiring peers</h3></div>' +
    '    <div id="ov-expiring"></div></div>' +
    '</div>' +
    '<div class="card mt-4"><div class="card-header"><h3>Recent activity</h3>' +
    '  <a href="' + (router ? router.href('/activity') : '/activity') + '" data-link class="btn btn-sm">View all</a></div>' +
    '  <div id="ov-audit"></div></div>';

  const statsEl = container.querySelector('#ov-stats');
  const ifacesEl = container.querySelector('#ov-ifaces');
  const alertsEl = container.querySelector('#ov-alerts');
  const expiringEl = container.querySelector('#ov-expiring');
  const auditEl = container.querySelector('#ov-audit');
  const chartEl = container.querySelector('#ov-chart');
  container.querySelector('#ov-legend').appendChild(
    legend([{ label: 'RX', color: RX_COLOR }, { label: 'TX', color: TX_COLOR }])
  );

  const samples = [];
  let prev = null;

  function skeleton(el, h = '80px') {
    el.innerHTML = '<div class="skeleton card"></div>';
  }
  skeleton(statsEl);
  skeleton(ifacesEl);

  async function loadOverview() {
    try {
      const data = await api.get('/api/overview');
      const o = data.overview || {};
      const totals = o.totals || {};
      statsEl.innerHTML = '';
      statsEl.appendChild(statCard('Peers', formatNumber(totals.peers), 'accent', formatNumber(totals.enabled) + ' enabled'));
      statsEl.appendChild(statCard('Interfaces', formatNumber((o.interfaces || []).length), '', ''));
      statsEl.appendChild(statCard('Expiring soon', formatNumber(totals.expiring_soon), (totals.expiring_soon > 0 ? 'warning' : ''), 'within 7 days'));
      const unack = (o.alerts || []).filter((a) => !a.acknowledged).length;
      statsEl.appendChild(statCard('Open alerts', formatNumber(unack), (unack > 0 ? 'danger' : 'success'), unack ? 'needs attention' : 'all clear'));

      renderInterfaces(o.interfaces || []);
      renderAlerts((o.alerts || []).filter((a) => !a.acknowledged));
      renderExpiring(o.expiring || []);
    } catch (e) {
      notify.error(errorMessage(e));
    }
  }

  async function loadTraffic() {
    try {
      const data = await api.get('/api/traffic/live');
      const now = Number(data.generated_at) || Math.floor(Date.now() / 1000);
      let rx = 0;
      let tx = 0;
      (data.interfaces || []).forEach((i) => { rx += Number(i.rx_bytes) || 0; tx += Number(i.tx_bytes) || 0; });
      if (prev && now > prev.ts) {
        const dt = now - prev.ts;
        samples.push({ rx: (rx - prev.rx) / dt, tx: (tx - prev.tx) / dt });
        if (samples.length > 40) samples.shift();
      }
      prev = { rx, tx, ts: now };
      const labels = samples.map((_, i) => formatRelative(now - (samples.length - 1 - i) * 5));
      renderChart(chartEl, {
        height: 220,
        labels: [labels[0] || 'now', labels[labels.length - 1] || 'now'],
        series: [
          { label: 'RX', color: RX_COLOR, data: samples.map((s) => Math.max(0, s.rx)) },
          { label: 'TX', color: TX_COLOR, data: samples.map((s) => Math.max(0, s.tx)) },
        ],
      });
      if (!samples.length) {
        chartEl.innerHTML = '<div class="empty"><div class="empty-title">Collecting samples…</div>' +
          '<div class="muted">Live rates appear after a few seconds</div></div>';
      }
    } catch (e) {
      /* transient */
    }
  }

  async function loadAudit() {
    try {
      const data = await api.get('/api/audit?limit=6');
      const entries = data.entries || [];
      if (!entries.length) {
        auditEl.innerHTML = '<div class="muted">No recorded activity yet.</div>';
        return;
      }
      auditEl.innerHTML = '';
      const wrap = document.createElement('div');
      wrap.className = 'alert-list';
      entries.forEach((e) => {
        const row = document.createElement('div');
        row.className = 'alert-item info';
        row.innerHTML =
          '<span class="badge">' + escapeHtml(e.action) + '</span>' +
          '<span class="alert-msg">' + escapeHtml(e.actor_label || e.actor_type) +
          (e.target ? ' → ' + escapeHtml(e.target) : '') + '</span>' +
          '<span class="alert-time">' + escapeHtml(formatRelative(e.ts)) + '</span>';
        wrap.appendChild(row);
      });
      auditEl.appendChild(wrap);
    } catch (e) {
      /* ignore */
    }
  }

  function renderInterfaces(ifaces) {
    ifacesEl.innerHTML = '';
    if (!ifaces.length) {
      ifacesEl.appendChild(emptyState({ title: 'No interfaces', hint: 'Add one in Interfaces' }));
      return;
    }
    ifaces.forEach((i) => {
      const s = i.status || {};
      const up = !!s.up;
      const card = document.createElement('div');
      card.className = 'card iface-card';
      card.innerHTML =
        '<div class="iface-top"><span class="iface-name">' + escapeHtml(i.display_name || i.name) + '</span>' +
        '<span class="badge ' + (up ? 'success' : 'danger') + '"><span class="dot ' + (up ? 'success' : 'danger') + '"></span>' +
        (up ? 'up' : 'down') + '</span></div>' +
        '<div class="iface-metrics">' +
        metric('Peers', formatNumber(s.peers)) +
        metric('RX', formatBytes(s.rx_bytes)) +
        metric('TX', formatBytes(s.tx_bytes)) +
        '</div>' +
        '<div class="card-sub mono">' + escapeHtml(i.subnet || '') + '</div>';
      ifacesEl.appendChild(card);
    });
  }

  function renderAlerts(alerts) {
    alertsEl.innerHTML = '';
    if (!alerts.length) {
      alertsEl.innerHTML = '<div class="muted">No open alerts.</div>';
      return;
    }
    const list = document.createElement('div');
    list.className = 'alert-list';
    alerts.slice(0, 8).forEach((a) => {
      const row = document.createElement('div');
      row.className = 'alert-item ' + (a.severity || 'warning');
      row.innerHTML =
        '<span class="alert-msg">' + escapeHtml(a.message) + '</span>' +
        '<span class="alert-time">' + escapeHtml(formatRelative(a.ts)) + '</span>' +
        '<button class="btn btn-sm" data-ack="' + a.id + '">Ack</button>';
      list.appendChild(row);
    });
    alertsEl.appendChild(list);
    list.querySelectorAll('[data-ack]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api.post('/api/alerts/' + btn.getAttribute('data-ack') + '/ack');
          loadOverview();
        } catch (e) {
          notify.error(errorMessage(e));
        }
      });
    });
  }

  function renderExpiring(expiring) {
    expiringEl.innerHTML = '';
    if (!expiring.length) {
      expiringEl.innerHTML = '<div class="muted">No peers expiring soon.</div>';
      return;
    }
    const list = document.createElement('div');
    list.className = 'expiring-list';
    expiring.forEach((p) => {
      const row = document.createElement('div');
      row.className = 'expiring-item';
      row.innerHTML =
        '<span class="exp-name">' + escapeHtml(p.name) + '</span>' +
        '<span class="badge warning">' + escapeHtml(p.expires_at || '') + '</span>' +
        '<button class="btn btn-sm" data-extend="' + p.id + '">Extend</button>';
      list.appendChild(row);
    });
    expiringEl.appendChild(list);
    list.querySelectorAll('[data-extend]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api.put('/api/clients/' + btn.getAttribute('data-extend'), { expires_at: '' });
          notify.success('Expiry cleared');
          loadOverview();
        } catch (e) {
          notify.error(errorMessage(e));
        }
      });
    });
  }

  container.querySelector('#ov-refresh').addEventListener('click', () => {
    loadOverview();
    loadTraffic();
    loadAudit();
  });
  container.querySelector('#ov-ackall').addEventListener('click', async () => {
    try {
      await api.post('/api/alerts/ack-all');
      notify.success('All alerts acknowledged');
      loadOverview();
    } catch (e) {
      notify.error(errorMessage(e));
    }
  });

  loadOverview();
  loadAudit();
  trackPoll(15000, loadOverview, 'overview');
  trackPoll(30000, loadAudit, 'overview-audit');
  trackPoll(5000, loadTraffic, 'overview-traffic');
}

function statCard(label, value, cls, sub) {
  const div = document.createElement('div');
  div.className = 'card stat';
  div.innerHTML =
    '<span class="stat-label">' + escapeHtml(label) + '</span>' +
    '<span class="stat-value ' + (cls || '') + '">' + escapeHtml(value) + '</span>' +
    (sub ? '<span class="stat-delta">' + escapeHtml(sub) + '</span>' : '');
  return div;
}

function metric(k, v) {
  return '<div class="m"><span class="k">' + escapeHtml(k) + '</span><span class="v">' + escapeHtml(v) + '</span></div>';
}

export default {
  id: 'overview',
  label: 'Overview',
  path: '/overview',
  title: 'Overview',
  nav: 'overview',
  roles: ['admin'],
  icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"></rect><path d="M3 9h18"></path><path d="M9 21V9"></path></svg>',
  css: '/views/overview/view.css',
  routes: [
    { path: '/', title: 'Overview', nav: 'overview' },
    { path: '/overview', title: 'Overview', nav: 'overview' },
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
