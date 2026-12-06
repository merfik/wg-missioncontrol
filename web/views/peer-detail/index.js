// Peer detail: configuration, template, QR code, metrics, and details.

import { View, defineView } from '../../core/view.js';
import { adminApi, errorMessage } from '../../core/api.js';
import { html, render } from '../../core/dom.js';
import { copyText, downloadText, formatBytes, formatHandshake, formatRelative, shortKey, toEpoch } from '../../core/format.js';
import { notify } from '../../components/toast.js';
import { confirmDialog } from '../../components/drawer.js';
import { renderChart, legend } from '../../components/chart.js';
import { emptyState, skeletonCard } from '../../components/table.js';

const RX_COLOR = '#22d3ee';
const TX_COLOR = '#34d399';

const TABS = [
  { key: 'config', label: 'Configuration' },
  { key: 'template', label: 'Template' },
  { key: 'qr', label: 'QR code' },
  { key: 'metrics', label: 'Metrics' },
];

class PeerDetailView extends View {
  constructor() {
    super();
    this.id = 0;
    this.peer = null;
    this.tab = 'config';
  }

  template() {
    return html`<div class="muted">Loading…</div>`;
  }

  load() {
    this.id = Number(this.ctx.params.id);
    adminApi.getClient(this.id)
      .then((peer) => {
        this.peer = peer;
        this.renderShell();
        this.renderTab();
      })
      .catch((err) => {
        this.container.replaceChildren(emptyState({
          title: 'Peer not found',
          hint: errorMessage(err),
        }));
      });
  }

  // ------------------------------------------------------------------- shell

  renderShell() {
    const peer = this.peer;
    this.setShell(html`
      <div class="view-header">
        <div>
          <h1>${peer.name}</h1>
          <div class="view-sub mono">${peer.address || '—'}</div>
        </div>
        <div class="view-actions">
          <span class="badge ${peer.enabled ? 'success' : 'danger'}">
            <span class="dot ${peer.enabled ? 'success' : 'danger'}"></span>${peer.enabled ? 'enabled' : 'disabled'}
          </span>
          <button class="btn btn-sm" data-action="toggle">${peer.enabled ? 'Disable' : 'Enable'}</button>
          <button class="btn btn-sm btn-danger" data-action="delete">Delete</button>
        </div>
      </div>

      <div class="tabs" role="tablist">
        ${TABS.map((tab) => html`
          <button class="tab ${tab.key === this.tab ? 'active' : ''}" role="tab"
            data-tab="${tab.key}" aria-selected="${tab.key === this.tab}">${tab.label}</button>`)}
      </div>

      <div data-role="tab-body"></div>
      <div class="card mt-4" data-role="details"></div>`);

    this.delegate('click', '[data-tab]', (event, button) => {
      this.tab = button.dataset.tab;
      this.container.querySelectorAll('[data-tab]').forEach((tab) => {
        const selected = tab.dataset.tab === this.tab;
        tab.classList.toggle('active', selected);
        tab.setAttribute('aria-selected', String(selected));
      });
      this.renderTab();
    });
    this.delegate('click', '[data-action]', (event, button) => {
      if (button.dataset.action === 'toggle') this.toggle();
      if (button.dataset.action === 'delete') this.remove();
    });
    this.renderDetails();
  }

  renderDetails() {
    const peer = this.peer;
    this.el('[data-role="details"]').innerHTML = '';
    const card = this.el('[data-role="details"]');
    const title = document.createElement('h3');
    title.className = 'section-title';
    title.textContent = 'Details';
    card.appendChild(title);

    const kv = document.createElement('dl');
    kv.className = 'kv';
    const rows = [
      ['Public key', shortKey(peer.public_key)],
      ['Interface', peer.interface_name || '—'],
      ['DNS', peer.dns || '—'],
      ['Allowed IPs', peer.allowed_ips || '—'],
      ['Persistent keepalive', String(peer.persistent_keepalive || 25)],
      ['Enabled', peer.enabled ? 'Yes' : 'No'],
      ['Expires at', peer.expires_at || 'never'],
      ['Last handshake', formatHandshake(peer.last_handshake)],
      ['RX', formatBytes(peer.rx_bytes || 0)],
      ['TX', formatBytes(peer.tx_bytes || 0)],
      ['Created', peer.created_at || '—'],
    ];
    rows.forEach(([label, value]) => {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = value;
      kv.append(dt, dd);
    });
    card.appendChild(kv);
  }

  // --------------------------------------------------------------------- tabs

  renderTab() {
    if (this.tab === 'config') this.renderConfigTab();
    else if (this.tab === 'template') this.renderConfigTab('template');
    else if (this.tab === 'qr') this.renderQrTab();
    else this.renderMetricsTab();
  }

  renderConfigTab(kind = 'config') {
    const body = this.el('[data-role="tab-body"]');
    body.replaceChildren(skeletonCard());

    const title = kind === 'config' ? 'Client configuration' : 'Client template';
    const request = kind === 'config'
      ? adminApi.getClientConfig(this.id)
      : adminApi.getClientTemplate(this.id);

    request
      .then((data) => {
        const text = (data && data.config) || '';
        const filename = (data && data.filename) || 'wg.conf';
        render(body, html`
          <div class="card">
            <div class="card-header"><h3>${title}</h3></div>
            <div class="row gap-2 wrap">
              <button class="btn btn-sm" data-action="download">Download</button>
              <button class="btn btn-sm" data-action="copy">Copy</button>
            </div>
            <pre class="code mt-4">${text}</pre>
          </div>`);
        this.delegate('click', '[data-action]', (event, button) => {
          if (button.dataset.action === 'download') downloadText(filename, text);
          if (button.dataset.action === 'copy') {
            copyText(text).then((ok) => notify[ok ? 'success' : 'error'](ok ? 'Copied to clipboard' : 'Copy failed'));
          }
        });
      })
      .catch((err) => {
        body.replaceChildren(emptyState({ title: 'Could not load configuration', hint: errorMessage(err) }));
      });
  }

  renderQrTab() {
    const body = this.el('[data-role="tab-body"]');
    render(body, html`
      <div class="card">
        <div class="card-header"><h3>QR code</h3></div>
        <div class="qr-box" data-role="qr"></div>
        <div class="hint mt-4">Scan with the WireGuard app to import this peer.</div>
        <div class="mt-4"><button class="btn btn-sm" data-action="download">Download SVG</button></div>
      </div>`);

    const target = this.el('[data-role="qr"]');
    const img = document.createElement('img');
    img.alt = 'QR code';
    img.src = `/api/clients/${this.id}/qr?v=${Date.now()}`;
    img.addEventListener('error', () => {
      target.replaceChildren(html`<div class="muted">QR unavailable for device-held keys.</div>`);
    });
    target.appendChild(img);

    this.delegate('click', '[data-action]', () => {
      fetch(`/api/clients/${this.id}/qr`, { credentials: 'same-origin' })
        .then((response) => response.blob())
        .then((blob) => {
          const link = document.createElement('a');
          link.href = URL.createObjectURL(blob);
          link.download = `peer-${this.id}.svg`;
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        })
        .catch(() => this.showError('Could not download QR code'));
    });
  }

  renderMetricsTab() {
    const body = this.el('[data-role="tab-body"]');
    render(body, html`
      <div class="card">
        <div class="card-header">
          <h3>Metrics</h3>
          <div class="legend" data-role="legend"></div>
        </div>
        <div data-role="chart"></div>
      </div>`);
    this.el('[data-role="legend"]').appendChild(
      legend([{ label: 'RX', color: RX_COLOR }, { label: 'TX', color: TX_COLOR }])
    );
    this.el('[data-role="chart"]').appendChild(skeletonCard());
    this.loadMetrics();
    this.poll(`peer-metrics-${this.id}`, () => this.loadMetrics(), 15000);
  }

  async loadMetrics() {
    try {
      const data = await adminApi.metrics({ clientId: this.id, hours: 24 });
      const samples = data.metrics || [];
      renderChart(this.el('[data-role="chart"]'), {
        height: 220,
        labels: samples.map((sample) => formatRelative(toEpoch(sample.ts))),
        series: [
          { label: 'RX', color: RX_COLOR, data: samples.map((s) => Number(s.rx_bytes) || 0) },
          { label: 'TX', color: TX_COLOR, data: samples.map((s) => Number(s.tx_bytes) || 0) },
        ],
        emptyHint: 'No metrics recorded for this peer yet.',
      });
    } catch (err) {
      // Silent: retried on the next poll tick.
    }
  }

  // ------------------------------------------------------------------ actions

  async toggle() {
    try {
      if (this.peer.enabled) await adminApi.disableClient(this.id);
      else await adminApi.enableClient(this.id);
      this.peer.enabled = !this.peer.enabled;
      notify.success(this.peer.enabled ? 'Peer enabled' : 'Peer disabled');
      this.renderShell();
    } catch (err) {
      this.showError(errorMessage(err));
    }
  }

  async remove() {
    const ok = await confirmDialog({
      title: 'Delete peer',
      message: 'Delete this peer? This cannot be undone.',
      confirmLabel: 'Delete peer',
      danger: true,
    });
    if (!ok) return;
    try {
      await adminApi.deleteClient(this.id);
      notify.success('Peer deleted');
      this.navigate('/peers');
    } catch (err) {
      this.showError(errorMessage(err));
    }
  }
}

export default defineView({
  id: 'peer-detail',
  label: 'Peer detail',
  path: '/peers/:id',
  title: 'Peer detail',
  nav: false,
  roles: ['admin'],
  routes: [{ path: '/peers/:id', title: 'Peer detail', nav: false }],
  View: PeerDetailView,
});