// Overview: totals, live throughput, interface health, alerts, expiring peers,
// and the most recent audit entries.

import { View, defineView } from '../../core/view.js';
import { adminApi, errorMessage } from '../../core/api.js';
import { html, raw } from '../../core/dom.js';
import { formatBytes, formatNumber, formatRelative } from '../../core/format.js';
import { notify } from '../../components/toast.js';
import { confirmDialog } from '../../components/drawer.js';
import { renderChart, legend } from '../../components/chart.js';
import { emptyState, skeletonCard } from '../../components/table.js';
import { icons } from '../../components/icons.js';

const RX_COLOR = '#22d3ee';
const TX_COLOR = '#34d399';
const LIVE_INTERVAL = 5000;

class OverviewView extends View {
  template() {
    return html`
      <div class="view-header">
        <div>
          <h1>Overview</h1>
          <div class="view-sub">Network status at a glance</div>
        </div>
        <div class="view-actions">
          <button class="btn btn-sm" data-action="refresh">Refresh</button>
        </div>
      </div>

      <div class="grid grid-4" data-role="stats"></div>

      <div class="grid grid-2 mt-4">
        <div class="card">
          <div class="card-header">
            <h3>Live throughput</h3>
            <div class="legend" data-role="legend"></div>
          </div>
          <div data-role="chart"></div>
        </div>
        <div class="card">
          <div class="card-header"><h3>Interface health</h3></div>
          <div data-role="interfaces" class="iface-grid"></div>
        </div>
      </div>

      <div class="grid grid-2 mt-4">
        <div class="card">
          <div class="card-header">
            <h3>Alerts</h3>
            <button class="btn btn-sm" data-action="ack-all">Ack all</button>
          </div>
          <div data-role="alerts"></div>
        </div>
        <div class="card">
          <div class="card-header"><h3>Expiring peers</h3></div>
          <div data-role="expiring"></div>
        </div>
      </div>

      <div class="card mt-4">
        <div class="card-header">
          <h3>Recent activity</h3>
          <a class="btn btn-sm" href="${this.href('/activity')}" data-link>View all</a>
        </div>
        <div data-role="audit"></div>
      </div>`;
  }

  load() {
    this.el('[data-role="legend"]').appendChild(
      legend([{ label: 'RX', color: RX_COLOR }, { label: 'TX', color: TX_COLOR }])
    );
    this.el('[data-role="stats"]').append(skeletonCard(), skeletonCard(), skeletonCard(), skeletonCard());

    this.delegate('click', '[data-action]', (event, button) => {
      const action = button.dataset.action;
      if (action === 'refresh') this.loadAll();
      if (action === 'ack-all') this.ackAll();
    });
    this.delegate('click', '[data-ack]', (event, button) => this.ack(button.dataset.ack));
    this.delegate('click', '[data-extend]', (event, button) => this.clearExpiry(button.dataset.extend));

    this.poll('overview', () => this.loadOverview(), 15000);
    this.poll('overview-traffic', () => this.loadLive(), LIVE_INTERVAL);
    this.poll('overview-audit', () => this.loadAudit(), 30000);
    this.loadAll();
  }

  loadAll() {
    this.loadOverview();
    this.loadLive();
    this.loadAudit();
  }

  // ------------------------------------------------------------------ loaders

  async loadOverview() {
    try {
      const data = await adminApi.overview();
      const overview = data.overview || {};
      const totals = overview.totals || {};
      this.renderStats(totals, overview.interfaces || []);
      this.renderInterfaces(overview.interfaces || []);
      this.renderAlerts((overview.alerts || []).filter((alert) => !alert.acknowledged));
      this.renderExpiring(overview.expiring || []);
    } catch (err) {
      this.showError(errorMessage(err));
    }
  }

  async loadLive() {
    try {
      const data = await adminApi.liveTraffic();
      const now = Number(data.generated_at) || Math.floor(Date.now() / 1000);
      let rx = 0;
      let tx = 0;
      (data.interfaces || []).forEach((iface) => {
        rx += Number(iface.rx_bytes) || 0;
        tx += Number(iface.tx_bytes) || 0;
      });

      if (!this._samples) this._samples = [];
      if (this._prev && now > this._prev.ts) {
        const dt = now - this._prev.ts;
        this._samples.push({ rx: Math.max(0, (rx - this._prev.rx) / dt), tx: Math.max(0, (tx - this._prev.tx) / dt) });
        if (this._samples.length > 40) this._samples.shift();
      }
      this._prev = { rx, tx, ts: now };

      renderChart(this.el('[data-role="chart"]'), {
        height: 220,
        labels: [this._samples.length ? formatRelative(now - (this._samples.length - 1) * 5) : '', 'now'],
        series: [
          { label: 'RX', color: RX_COLOR, data: this._samples.map((s) => s.rx) },
          { label: 'TX', color: TX_COLOR, data: this._samples.map((s) => s.tx) },
        ],
        emptyHint: 'Collecting samples… live rates appear after a few seconds.',
      });
    } catch (err) {
      // Live counters are transient; silence and retry on the next tick.
    }
  }

  async loadAudit() {
    try {
      const data = await adminApi.audit(6);
      const entries = data.entries || [];
      const target = this.el('[data-role="audit"]');
      if (!entries.length) {
        target.replaceChildren(emptyState({ title: 'No recorded activity yet', icon: raw(icons.empty) }));
        return;
      }
      target.replaceChildren(...entries.map((entry) => html`
        <div class="alert-item info">
          <span class="badge">${entry.action}</span>
          <span class="alert-msg">${entry.actor_label || entry.actor_type}${entry.target ? html` → ${entry.target}` : ''}</span>
          <span class="alert-time">${formatRelative(entry.ts)}</span>
        </div>`));
    } catch (err) {
      this.el('[data-role="audit"]').replaceChildren(emptyState({ title: 'Could not load activity', hint: errorMessage(err) }));
    }
  }

  // ----------------------------------------------------------------- renderers

  renderStats(totals, interfaces) {
    const openAlerts = (totals.alerts || []).filter((alert) => !alert.acknowledged).length;
    this.el('[data-role="stats"]').replaceChildren(
      this.statCard('Peers', formatNumber(totals.peers), 'accent', `${formatNumber(totals.enabled)} enabled`),
      this.statCard('Interfaces', formatNumber(interfaces.length), '', ''),
      this.statCard('Expiring soon', formatNumber(totals.expiring_soon), totals.expiring_soon > 0 ? 'warning' : '', 'within 7 days'),
      this.statCard('Open alerts', formatNumber(openAlerts), openAlerts > 0 ? 'danger' : 'success', openAlerts ? 'needs attention' : 'all clear')
    );
  }

  renderInterfaces(interfaces) {
    const target = this.el('[data-role="interfaces"]');
    if (!interfaces.length) {
      target.replaceChildren(emptyState({ title: 'No interfaces', hint: 'Add one in Interfaces' }));
      return;
    }
    target.replaceChildren(...interfaces.map((iface) => {
      const status = iface.status || {};
      const up = !!status.up;
      return html`
        <div class="card iface-card">
          <div class="iface-top">
            <span class="iface-name">${iface.display_name || iface.name}</span>
            <span class="badge ${up ? 'success' : 'danger'}"><span class="dot ${up ? 'success' : 'danger'}"></span>${up ? 'up' : 'down'}</span>
          </div>
          <div class="iface-metrics">
            ${this.metric('Peers', formatNumber(status.peers))}
            ${this.metric('RX', formatBytes(status.rx_bytes))}
            ${this.metric('TX', formatBytes(status.tx_bytes))}
          </div>
          <div class="card-sub mono">${iface.subnet || ''}</div>
        </div>`;
    }));
  }

  renderAlerts(alerts) {
    const target = this.el('[data-role="alerts"]');
    if (!alerts.length) {
      target.replaceChildren(html`<div class="muted">No open alerts.</div>`);
      return;
    }
    target.replaceChildren(...alerts.slice(0, 8).map((alert) => html`
      <div class="alert-item ${alert.severity === 'critical' ? 'critical' : ''}">
        <span class="alert-msg">${alert.message}</span>
        <span class="alert-time">${formatRelative(alert.ts)}</span>
        <button class="btn btn-sm" data-ack="${alert.id}">Ack</button>
      </div>`));
  }

  renderExpiring(expiring) {
    const target = this.el('[data-role="expiring"]');
    if (!expiring.length) {
      target.replaceChildren(html`<div class="muted">No peers expiring soon.</div>`);
      return;
    }
    target.replaceChildren(...expiring.map((peer) => html`
      <div class="expiring-item">
        <span class="exp-name">${peer.name}</span>
        <span class="badge warning">${peer.expires_at || ''}</span>
        <button class="btn btn-sm" data-extend="${peer.id}">Extend</button>
      </div>`));
  }

  // ------------------------------------------------------------------ actions

  async ack(id) {
    try {
      await adminApi.ackAlert(id);
      this.loadOverview();
    } catch (err) {
      this.showError(errorMessage(err));
    }
  }

  async ackAll() {
    try {
      await adminApi.ackAllAlerts();
      notify.success('All alerts acknowledged');
      this.loadOverview();
    } catch (err) {
      this.showError(errorMessage(err));
    }
  }

  async clearExpiry(id) {
    const ok = await confirmDialog({
      title: 'Clear expiry',
      message: 'Remove the expiry date from this peer so it stays enabled?',
      confirmLabel: 'Clear expiry',
    });
    if (!ok) return;
    try {
      await adminApi.updateClient(id, { expires_at: '' });
      notify.success('Expiry cleared');
      this.loadOverview();
    } catch (err) {
      this.showError(errorMessage(err));
    }
  }

  // ------------------------------------------------------------------ helpers

  statCard(label, value, colorClass, sub) {
    return html`
      <div class="card stat">
        <span class="stat-label">${label}</span>
        <span class="stat-value ${colorClass}">${value}</span>
        ${sub ? html`<span class="stat-delta">${sub}</span>` : ''}
      </div>`;
  }

  metric(key, value) {
    return html`<div class="m"><span class="k">${key}</span><span class="v">${value}</span></div>`;
  }
}

export default defineView({
  id: 'overview',
  label: 'Overview',
  path: '/overview',
  nav: 'overview',
  roles: ['admin'],
  icon: icons.overview,
  routes: [
    { path: '/', title: 'Overview', nav: 'overview' },
    { path: '/overview', title: 'Overview', nav: 'overview' },
  ],
  View: OverviewView,
});