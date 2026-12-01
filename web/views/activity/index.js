// Activity: Alerts and Audit tabs with filters and pagination.
import { api, errorMessage } from '../../core/api.js';
import { escapeHtml, formatRelative, formatDateTime } from '../../util.js';
import { buildTable, emptyState } from '../../components/table.js';
import { notify } from '../../components/toast.js';
import { mountViewCss } from '../../core/view.js';

let activePoller = null;
let activeCleanups = null;

function trackPoll(intervalMs, fn, key) {
  if (!activePoller || !activeCleanups) return;
  activeCleanups.push(activePoller.subscribe(key, fn, intervalMs));
}

export function render(container) {
  let tab = 'alerts';
  let auditState = { limit: 50, offset: 0, action: '', actor_type: '' };

  container.innerHTML =
    '<div class="view-header"><div><h1>Activity</h1><p>Alerts and the audit trail.</p></div></div>' +
    '<div class="tabs" role="tablist">' +
    '<button class="tab active" data-tab="alerts">Alerts</button>' +
    '<button class="tab" data-tab="audit">Audit log</button></div>' +
    '<div id="act-body"></div>';

  const body = container.querySelector('#act-body');
  const tabs = container.querySelectorAll('.tab');
  tabs.forEach((t) => t.addEventListener('click', () => {
    tabs.forEach((x) => x.classList.remove('active'));
    t.classList.add('active');
    tab = t.getAttribute('data-tab');
    renderTab();
  }));

  function renderTab() {
    if (tab === 'alerts') renderAlerts();
    else renderAudit();
  }

  function renderAlerts() {
    body.innerHTML =
      '<div class="toolbar"><span class="flex-1"></span>' +
      '<button class="btn btn-sm" id="al-ackall">Ack all</button></div><div id="al-list"></div>';
    const list = body.querySelector('#al-list');
    body.querySelector('#al-ackall').addEventListener('click', async () => {
      try { await api.post('/api/alerts/ack-all'); notify.success('All acknowledged'); loadAlerts(); }
      catch (e) { notify.error(errorMessage(e)); }
    });
    loadAlerts();
  }

  async function loadAlerts() {
    const list = body.querySelector('#al-list');
    if (!list) return;
    try {
      const data = await api.get('/api/alerts');
      const alerts = data.alerts || [];
      if (!alerts.length) { list.innerHTML = '<div class="muted">No alerts.</div>'; return; }
      const wrap = document.createElement('div');
      wrap.className = 'alert-list';
      alerts.forEach((a) => {
        const row = document.createElement('div');
        row.className = 'alert-item ' + (a.severity || 'warning');
        row.innerHTML =
          '<span class="badge ' + (a.severity || 'warning') + '">' + escapeHtml(a.kind) + '</span>' +
          '<span class="alert-msg">' + escapeHtml(a.message) + '</span>' +
          '<span class="alert-time">' + escapeHtml(formatRelative(a.ts)) + '</span>' +
          (a.acknowledged ? '<span class="badge">ack</span>' :
            '<button class="btn btn-sm" data-ack="' + a.id + '">Ack</button>');
        wrap.appendChild(row);
      });
      list.innerHTML = '';
      list.appendChild(wrap);
      list.querySelectorAll('[data-ack]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try { await api.post('/api/alerts/' + btn.getAttribute('data-ack') + '/ack'); loadAlerts(); }
          catch (e) { notify.error(errorMessage(e)); }
        });
      });
    } catch (e) { list.innerHTML = ''; list.appendChild(emptyState({ title: 'Could not load alerts', hint: errorMessage(e) })); }
  }

  function renderAudit() {
    body.innerHTML =
      '<div class="activity-filters">' +
      '<select class="select filter" id="au-actor"><option value="">All actors</option><option value="admin">admin</option><option value="client">client</option><option value="system">system</option></select>' +
      '<input class="input filter" id="au-action" placeholder="Action contains…">' +
      '</div><div id="au-list"></div><div class="pager" id="au-pager"></div>';
    const actorSel = body.querySelector('#au-actor');
    const actionInp = body.querySelector('#au-action');
    actorSel.value = auditState.actor_type;
    actionInp.value = auditState.action;
    actorSel.addEventListener('change', () => { auditState.actor_type = actorSel.value; auditState.offset = 0; loadAudit(); });
    actionInp.addEventListener('input', () => { auditState.action = actionInp.value; auditState.offset = 0; loadAudit(); });
    loadAudit();
  }

  async function loadAudit() {
    const list = body.querySelector('#au-list');
    if (!list) return;
    let path = '/api/audit?limit=' + auditState.limit + '&offset=' + auditState.offset;
    if (auditState.action) path += '&action=' + encodeURIComponent(auditState.action);
    if (auditState.actor_type) path += '&actor_type=' + auditState.actor_type;
    try {
      const data = await api.get(path);
      const entries = data.entries || [];
      if (!entries.length && auditState.offset === 0) { list.innerHTML = '<div class="muted">No audit entries.</div>'; }
      else {
        const columns = [
          { key: 'ts', label: 'Time', render: (r) => escapeHtml(formatDateTime(r.ts)) },
          { key: 'actor', label: 'Actor', render: (r) => escapeHtml(r.actor_label || r.actor_type) },
          { key: 'action', label: 'Action', className: 'mono', render: (r) => escapeHtml(r.action) },
          { key: 'target', label: 'Target', className: 'mono', render: (r) => escapeHtml(r.target || '—') },
          { key: 'status', label: 'Status', className: 'num', render: (r) => escapeHtml(String(r.status)) },
          { key: 'remote_addr', label: 'IP', className: 'mono', render: (r) => escapeHtml(r.remote_addr || '—') },
          { key: 'details', label: 'Details', render: (r) => escapeHtml(r.details || '') },
        ];
        list.innerHTML = '';
        list.appendChild(buildTable({ columns, rows: entries }));
      }
      const pager = body.querySelector('#au-pager');
      pager.innerHTML = '';
      const prev = document.createElement('button');
      prev.className = 'btn btn-sm'; prev.textContent = 'Prev'; prev.disabled = auditState.offset === 0;
      prev.addEventListener('click', () => { auditState.offset = Math.max(0, auditState.offset - auditState.limit); loadAudit(); });
      const next = document.createElement('button');
      next.className = 'btn btn-sm'; next.textContent = 'Next'; next.disabled = entries.length < auditState.limit;
      next.addEventListener('click', () => { auditState.offset += auditState.limit; loadAudit(); });
      pager.appendChild(prev); pager.appendChild(next);
    } catch (e) { list.innerHTML = ''; list.appendChild(emptyState({ title: 'Could not load audit', hint: errorMessage(e) })); }
  }

  renderTab();
  trackPoll(30000, renderTab, 'activity');
}

export default {
  id: 'activity',
  label: 'Activity',
  path: '/activity',
  title: 'Activity',
  nav: 'activity',
  roles: ['admin'],
  icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12h4l3 8 4-16 3 8h4"></path></svg>',
  css: '/views/activity/view.css',
  routes: [
    { path: '/activity', title: 'Activity', nav: 'activity' },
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
