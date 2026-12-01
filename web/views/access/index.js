// Access: client account management.
import { api, errorMessage } from '../../core/api.js';
import { escapeHtml, formatRelative } from '../../util.js';
import { buildTable, emptyState } from '../../components/table.js';
import { openDrawer } from '../../components/drawer.js';
import { notify } from '../../components/toast.js';
import { readForm, setBusy, fieldError } from '../../components/form.js';
import { mountViewCss } from '../../core/view.js';

let activePoller = null;
let activeCleanups = null;

function trackPoll(intervalMs, fn, key) {
  if (!activePoller || !activeCleanups) return;
  activeCleanups.push(activePoller.subscribe(key, fn, intervalMs));
}

export function render(container) {
  container.innerHTML =
    '<div class="view-header"><div><h1>Access</h1><p>Client accounts that can own peers.</p></div>' +
    '<button class="btn btn-primary" id="ac-add">Add account</button></div>' +
    '<div id="ac-list"></div>';

  const list = container.querySelector('#ac-list');

  async function load() {
    try {
      const data = await api.get('/api/users');
      const users = data.users || [];
      if (!users.length) { list.innerHTML = ''; list.appendChild(emptyState({ title: 'No client accounts', hint: 'Create one to get started.' })); return; }
      const columns = [
        { key: 'username', label: 'Username', render: (r) => '<span class="mono">' + escapeHtml(r.username) + '</span>' },
        { key: 'display_name', label: 'Display name', render: (r) => escapeHtml(r.display_name || '—') },
        { key: 'peer_count', label: 'Peers', className: 'num', render: (r) => escapeHtml(String(r.peer_count)) },
        { key: 'status', label: 'Status', render: (r) =>
          '<span class="badge ' + (r.enabled ? 'success' : 'danger') + '"><span class="dot ' + (r.enabled ? 'success' : 'danger') + '"></span>' +
          (r.enabled ? (r.locked ? 'locked' : 'active') : 'disabled') + '</span>' },
        { key: 'last_login_at', label: 'Last login', render: (r) => escapeHtml(r.last_login_at ? formatRelative(Math.floor(new Date(r.last_login_at.replace(' ', 'T')).getTime() / 1000)) : 'never') },
        { key: 'actions', label: '', dataLabel: false, render: (r) =>
          '<div class="row-actions">' +
          '<button class="btn btn-sm" data-act="reset" data-id="' + r.id + '">Reset</button>' +
          (r.locked ? '<button class="btn btn-sm" data-act="unlock" data-id="' + r.id + '">Unlock</button>' : '') +
          '<button class="btn btn-sm" data-act="toggle" data-id="' + r.id + '" data-en="' + (r.enabled ? '0' : '1') + '">' + (r.enabled ? 'Disable' : 'Enable') + '</button>' +
          '<button class="btn btn-sm" data-act="revoke" data-id="' + r.id + '">Revoke</button>' +
          '<button class="btn btn-sm btn-danger" data-act="delete" data-id="' + r.id + '">Delete</button>' +
          '</div>' },
      ];
      list.innerHTML = '';
      list.appendChild(buildTable({ columns, rows: users }));
      list.querySelectorAll('[data-act]').forEach((btn) => {
        btn.addEventListener('click', () => act(btn.getAttribute('data-act'), Number(btn.getAttribute('data-id')), btn.getAttribute('data-en')));
      });
    } catch (e) { list.innerHTML = ''; list.appendChild(emptyState({ title: 'Could not load accounts', hint: errorMessage(e) })); }
  }

  async function act(action, id, en) {
    try {
      if (action === 'reset') return openReset(id);
      if (action === 'unlock') { await api.post('/api/users/' + id + '/unlock'); notify.success('Unlocked'); }
      else if (action === 'revoke') { await api.post('/api/users/' + id + '/revoke-sessions'); notify.success('Sessions revoked'); }
      else if (action === 'toggle') { await api.put('/api/users/' + id, { enabled: en === '1' }); notify.success(en === '1' ? 'Enabled' : 'Disabled'); }
      else if (action === 'delete') {
        if (!window.confirm('Delete this account?')) return;
        await api.del('/api/users/' + id); notify.success('Account deleted');
      }
      load();
    } catch (e) { notify.error(errorMessage(e)); }
  }

  function openReset(id) {
    openDrawer({
      title: 'Reset password',
      body: '<form id="ac-reset"><div class="field"><label for="ac-np">New password (min 12)</label>' +
        '<input class="input" id="ac-np" name="password" type="password" required></div>' +
        '<p class="hint">All active sessions for this account will be revoked.</p></form>',
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="ac-reset-save">Reset</button>',
      onMount: (drawer, close) => {
        drawer.querySelector('#ac-reset-save').addEventListener('click', async (ev) => {
          const form = drawer.querySelector('#ac-reset');
          setBusy(ev.target, true);
          try { await api.post('/api/users/' + id + '/reset-password', readForm(form)); close(); notify.success('Password reset'); load(); }
          catch (e) { fieldError(form, errorMessage(e)); }
          finally { setBusy(ev.target, false); }
        });
      },
    });
  }

  container.querySelector('#ac-add').addEventListener('click', () => {
    openDrawer({
      title: 'Add account',
      body: '<form id="ac-form">' +
        '<div class="field"><label for="ac-u">Username</label><input class="input" id="ac-u" name="username" required></div>' +
        '<div class="field"><label for="ac-d">Display name</label><input class="input" id="ac-d" name="display_name"></div>' +
        '<div class="field"><label for="ac-p">Password (min 12)</label><input class="input" id="ac-p" name="password" type="password" required></div>' +
        '</form>',
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="ac-save">Create</button>',
      onMount: (drawer, close) => {
        drawer.querySelector('#ac-save').addEventListener('click', async (ev) => {
          const form = drawer.querySelector('#ac-form');
          setBusy(ev.target, true, 'Creating…');
          try { await api.post('/api/users', readForm(form)); close(); notify.success('Account created'); load(); }
          catch (e) { fieldError(form, errorMessage(e)); }
          finally { setBusy(ev.target, false); }
        });
      },
    });
  });

  load();
  trackPoll(30000, load, 'access');
}

export default {
  id: 'access',
  label: 'Access',
  path: '/access',
  title: 'Access',
  nav: 'access',
  roles: ['admin'],
  icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path></svg>',
  css: '/views/access/view.css',
  routes: [
    { path: '/access', title: 'Access', nav: 'access' },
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
