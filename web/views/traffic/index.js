// Traffic: range charts from /api/metrics plus live per-peer counters.

import { View, defineView } from '../../core/view.js';
import { adminApi, errorMessage } from '../../core/api.js';
import { html, raw } from '../../core/dom.js';
import { formatBytes, formatDateTime, formatHandshake, shortKey, toEpoch } from '../../core/format.js';
import { renderChart, legend } from '../../components/chart.js';
import { emptyState, skeletonCard } from '../../components/table.js';
import { icons } from '../../components/icons.js';

const RX_COLOR = '#22d3ee';
const TX_COLOR = '#34d399';

const RANGES = [
  { key: '1h', hours: 1 },
  { key: '6h', hours: 6 },
  { key: '24h', hours: 24 },
  { key: '7d', hours: 168 },
];

class TrafficView extends View {
  constructor() {
    super();
    this.range = '24h';
  }

  template() {
    return html`
      <div class="view-header">
        <div>
          <h1>Traffic</h1>
          <div class="view-sub">Throughput over time and live per-peer rates</div>
        </div>
        <div class="view-actions">
          <div class="segmented" data-role="ranges" role="tablist" aria-label="Time range">
            ${RANGES.map((range) => html`
              <button role="tab" data-range="${range.key}" class="${range.key === this.range ? 'active' : ''}"
                aria-selected="${range.key === this.range}">${range.key}</button>`)}
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>Traffic over time</h3>
          <div class="legend" data-role="legend"></div>
        </div>
        <div data-role="chart"></div>
      </div>

      <div class="card mt-4">
        <div class="card-header"><h3>Live per-peer</h3></div>
        <div data-role="peers"></div>
      </div>`;
  }

  load() {
    this.el('[data-role="legend"]').appendChild(
      legend([{ label: 'RX', color: RX_COLOR }, { label: 'TX', color: TX_COLOR }])
    );
    this.el('[data-role="chart"]').appendChild(skeletonCard());

    this.delegate('click', '[data-range]', (event, button) => {
      this.range = button.dataset.range;
      this.container.querySelectorAll('[data-range]').forEach((btn) => {
        const selected = btn.dataset.range === this.range;
        btn.classList.toggle('active', selected);
        btn.setAttribute('aria-selected', String(selected));
      });
      this.loadRange();
    });

    this.poll('traffic-live', () => this.loadLive(), 5000);
    this.poll('traffic-range', () => this.loadRange(), 30000);
    this.loadLive();
    this.loadRange();
  }

  async loadLive() {
    try {
      const data = await adminApi.liveTraffic();
      const peers = (data.interfaces || []).flatMap((iface) =>
        (iface.peers || []).map((peer) => ({ ...peer, interface_id: iface.id }))
      );
      const target = this.el('[data-role="peers"]');
      if (!peers.length) {
        target.replaceChildren(emptyState({ title: 'No live peer data yet', icon: raw(icons.empty) }));
        return;
      }
      peers.sort((a, b) => (b.rx_bytes + b.tx_bytes) - (a.rx_bytes + a.tx_bytes));
      target.replaceChildren(...peers.slice(0, 12).map((peer) => html`
        <div class="alert-item info">
          <span class="alert-msg">${peer.name || shortKey(peer.public_key)}</span>
          <span class="faint">${formatBytes(peer.rx_bytes || 0)} RX · ${formatBytes(peer.tx_bytes || 0)} TX</span>
          <span class="alert-time">${formatHandshake(peer.last_handshake)}</span>
        </div>`));
    } catch (err) {
      // Transient; the next tick retries.
    }
  }

  async loadRange() {
    try {
      const hours = RANGES.find((range) => range.key === this.range).hours;
      const data = await adminApi.metrics({ hours });
      const samples = data.metrics || [];
      renderChart(this.el('[data-role="chart"]'), {
        height: 260,
        labels: samples.length ? [formatDateTime(toEpoch(samples[0].ts)), 'now'] : [],
        series: [
          { label: 'RX', color: RX_COLOR, data: samples.map((s) => Number(s.rx_bytes) || 0) },
          { label: 'TX', color: TX_COLOR, data: samples.map((s) => Number(s.tx_bytes) || 0) },
        ],
      });
    } catch (err) {
      this.el('[data-role="chart"]').replaceChildren(
        emptyState({ title: 'Could not load metrics', hint: errorMessage(err) })
      );
    }
  }
}

export default defineView({
  id: 'traffic',
  label: 'Traffic',
  path: '/traffic',
  nav: 'traffic',
  roles: ['admin'],
  icon: icons.traffic,
  View: TrafficView,
});