// Activity: alerts and audit trail with tabs, acknowledgement, and filtering.

import { View, defineView } from '../../core/view.js';
import { adminApi, errorMessage } from '../../core/api.js';
import { html } from '../../core/dom.js';
import { formatRelative } from '../../core/format.js';
import { notify } from '../../components/toast.js';
import { emptyState, skeletonCard } from '../../components/table.js';
import { icons } from '../../components/icons.js';

const TABS = [
  { key: 'alerts', label: 'Alerts' },
  { key: 'audit', label: 'Audit log' },
];

class ActivityView extends View {
  constructor() {
    super();
    this.tab = 'alerts';
  }

  template() {
    return html`
      <div class="view-header">
        <div>
          <h1>Activity</h1>
          <div class="view-sub">Alerts and the audit trail</div>
        </div>
      </div>

      <div class="tabs" role="tablist">
        ${TABS.map((tab) => html`
          <button class="tab ${tab.key === this.tab ? 'active' : ''}" role="tab"
            data-tab="${tab.key}" aria-selected="${tab.key === this.tab}">${tab.label}</button>`)}
      </div>

      <div data-role="body"></div>`;
  }

  load() {
    this.el('[data-role="body"]').appendChild(skeletonCard());
    this.delegate('click', '[data-tab]', (event, button) => {
      this.tab = button.dataset.tab;
      this.container.querySelectorAll('[data-tab]').forEach((tab) => {
        const selected = tab.dataset.tab === this.tab;
        tab.classList.toggle('active', selected);
        tab.setAttribute('aria-selected', String(selected));
      });
      this.render();
    });
    this.delegate('click', '[data-ack]', (event, button) => this.ack(button.dataset.ack));

    this.poll('activity', () => this.render(), 30000);
    this.render();
  }

  async render() {
    if (this.tab === 'alerts') this.renderAlerts();
    else this.renderAudit();
  }

  async renderAlerts() {
    const target = this.el('[data-role="body"]');
    try {
      const data = await adminApi.listAlerts();
      const alerts = data.alerts || [];
      if (!alerts.length) {
        target.replaceChildren(emptyState({ title: 'No alerts', hint: 'Nothing has triggered a warning.' }));
        return;
      }
      target.replaceChildren(html`
        <div class="list">
          ${alerts.map((alert) => html`
            <div class="alert-item ${alert.severity === 'critical' ? 'critical' : ''}">
              <span class="badge ${alert.severity || 'warning'}">${alert.kind || 'alert'}</span>
              <span class="alert-msg">${alert.message}</span>
              <span class="alert-time">${formatRelative(alert.ts)}</span>
              ${alert.acknowledged
                ? html`<span class="badge success">acked</span>`
                : html`<button class="btn btn-sm" data-ack="${alert.id}">Ack</button>`}
            </div>`)}
        </div>`);
    } catch (err) {
      target.replaceChildren(emptyState({ title: 'Could not load alerts', hint: errorMessage(err) }));
    }
  }

  async renderAudit() {
    const target = this.el('[data-role="body"]');
    try {
      const data = await adminApi.audit(100);
      const entries = data.entries || [];
      if (!entries.length) {
        target.replaceChildren(emptyState({ title: 'No audit entries', hint: 'Recorded actions will appear here.' }));
        return;
      }
      target.replaceChildren(html`
        <div class="list">
          ${entries.map((entry) => html`
            <div class="alert-item info">
              <span class="badge">${entry.action}</span>
              <span class="alert-msg">${entry.actor_label || entry.actor_type}${entry.target ? html` → ${entry.target}` : ''}</span>
              <span class="alert-time">${formatRelative(entry.ts)}</span>
            </div>`)}
        </div>`);
    } catch (err) {
      target.replaceChildren(emptyState({ title: 'Could not load audit log', hint: errorMessage(err) }));
    }
  }

  async ack(id) {
    try {
      await adminApi.ackAlert(id);
      notify.success('Alert acknowledged');
      this.renderAlerts();
    } catch (err) {
      this.showError(errorMessage(err));
    }
  }
}

export default defineView({
  id: 'activity',
  label: 'Activity',
  path: '/activity',
  nav: 'activity',
  roles: ['admin'],
  icon: icons.activity,
  View: ActivityView,
});