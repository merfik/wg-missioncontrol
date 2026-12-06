// Access: client account management (create, enable/disable, reset password,
// unlock, delete, detail).

import { View, defineView } from '../../core/view.js';
import { adminApi, errorMessage, parseFieldErrors } from '../../core/api.js';
import { html, raw, escapeHtml } from '../../core/dom.js';
import { formatRelative, toEpoch } from '../../core/format.js';
import { notify } from '../../components/toast.js';
import { buildTable, emptyState, skeletonCard } from '../../components/table.js';
import { openDrawer, confirmDialog } from '../../components/drawer.js';
import { inputField, readForm, setBusy, showFieldErrors } from '../../components/form.js';
import { icons } from '../../components/icons.js';

class AccessView extends View {
  template() {
    return html`
      <div class="view-header">
        <div>
          <h1>Access</h1>
          <div class="view-sub">Client accounts that can own peers</div>
        </div>
        <div class="view-actions">
          <button class="btn btn-primary" data-action="create">
            ${raw(icons.plus)} Add account
          </button>
        </div>
      </div>
      <div data-role="list"></div>`;
  }

  bind() {
    this.delegate('click', '[data-action]', (event, button) => {
      if (button.dataset.action === 'create') this.openCreate();
    });
    this.delegate('click', '[data-act]', (event, button) => {
      this.act(button.dataset.act, Number(button.dataset.id));
    });
    this.poll('access', () => this.load(), 30000);
  }

  async load() {
    this.el('[data-role="list"]').appendChild(skeletonCard());
    try {
      const data = await adminApi.listUsers();
      this.render(data.users || []);
    } catch (err) {
      this.el('[data-role="list"]').replaceChildren(
        emptyState({ title: 'Could not load accounts', hint: errorMessage(err), icon: raw(icons.warning) })
      );
    }
  }

  render(users) {
    const target = this.el('[data-role="list"]');
    if (!users.length) {
      target.replaceChildren(emptyState({ title: 'No client accounts', hint: 'Create one to get started.' }));
      return;
    }

    const columns = [
      { key: 'username', label: 'Username', sortable: true, render: (row) => escapeHtml(row.username) },
      { key: 'display_name', label: 'Display name', sortable: false, render: (row) => escapeHtml(row.display_name || '—') },
      {
        key: 'enabled', label: 'Status', sortable: true,
        render: (row) => `<span class="badge ${row.enabled ? 'success' : 'danger'}"><span class="dot ${row.enabled ? 'success' : 'danger'}"></span>${row.enabled ? 'enabled' : 'disabled'}</span>`,
      },
      { key: 'peer_count', label: 'Peers', sortable: true, className: 'num', render: (row) => String(row.peer_count || 0) },
      {
        key: 'last_login', label: 'Last login', sortable: false,
        render: (row) => escapeHtml(row.last_login_at ? formatRelative(toEpoch(row.last_login_at)) : 'never'),
      },
      {
        key: 'actions', label: '', dataLabel: false, sortable: false,
        render: (row) => `<div class="row-actions">
          <button class="btn btn-sm" data-act="detail" data-id="${row.id}">Detail</button>
          <button class="btn btn-sm" data-act="${row.enabled ? 'disable' : 'enable'}" data-id="${row.id}">${row.enabled ? 'Disable' : 'Enable'}</button>
          <button class="btn btn-sm" data-act="reset" data-id="${row.id}">Reset password</button>
          <button class="btn btn-sm" data-act="unlock" data-id="${row.id}">Unlock</button>
          <button class="btn btn-sm btn-danger" data-act="delete" data-id="${row.id}">Delete</button>
        </div>`,
      },
    ];

    const table = buildTable({
      columns,
      rows: users,
      sortKey: 'username',
      sortDir: 1,
      onSort: () => {}, // Sorting stays server-driven if added later.
    });
    target.replaceChildren(table);
  }

  async act(action, id) {
    try {
      if (action === 'detail') {
        this.openDetail(id);
      } else if (action === 'enable') {
        await adminApi.updateUser(id, { enabled: true });
        notify.success('Account enabled');
        this.load();
      } else if (action === 'disable') {
        await adminApi.updateUser(id, { enabled: false });
        notify.success('Account disabled');
        this.load();
      } else if (action === 'reset') {
        this.openResetPassword(id);
      } else if (action === 'unlock') {
        await adminApi.unlockUser(id);
        notify.success('Account unlocked');
        this.load();
      } else if (action === 'delete') {
        const ok = await confirmDialog({
          title: 'Delete account',
          message: 'Delete this account? Its peers remain but lose their owner.',
          confirmLabel: 'Delete account',
          danger: true,
        });
        if (!ok) return;
        await adminApi.deleteUser(id);
        notify.success('Account deleted');
        this.load();
      }
    } catch (err) {
      this.showError(errorMessage(err));
    }
  }

  // ------------------------------------------------------------------ drawers

  async openDetail(id) {
    try {
      const data = await adminApi.getUser(id);
      const user = data.user || data;
      const body = document.createElement('dl');
      body.className = 'kv';
      const rows = [
        ['Username', user.username || '—'],
        ['Display name', user.display_name || '—'],
        ['Peers', String(user.peer_count || 0)],
        ['Status', user.enabled ? 'Enabled' : 'Disabled'],
        ['Last login', user.last_login_at ? formatRelative(toEpoch(user.last_login_at)) : 'never'],
        ['Created', user.created_at || '—'],
      ];
      rows.forEach(([label, value]) => {
        const dt = document.createElement('dt');
        dt.textContent = label;
        const dd = document.createElement('dd');
        dd.textContent = value;
        body.append(dt, dd);
      });
      openDrawer({
        title: `Account: ${user.username || ''}`,
        body,
        footer: '<button class="btn" data-close>Close</button>',
      });
    } catch (err) {
      this.showError(errorMessage(err));
    }
  }

  openResetPassword(id) {
    const form = document.createElement('form');
    form.append(inputField({
      label: 'New password (min 12)',
      name: 'password',
      type: 'password',
      autocomplete: 'new-password',
      required: true,
    }));

    openDrawer({
      title: 'Reset password',
      body: form,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="ac-rp-save">Set</button>',
      onMount: (drawer, close) => {
        drawer.querySelector('#ac-rp-save').addEventListener('click', async (event) => {
          const values = readForm(form);
          setBusy(event.target, true, 'Setting…');
          try {
            await adminApi.resetUserPassword(id, values.password);
            close();
            notify.success('Password reset');
          } catch (err) {
            showFieldErrors(form, parseFieldErrors(err));
          } finally {
            setBusy(event.target, false);
          }
        });
      },
    });
  }

  openCreate() {
    const form = document.createElement('form');
    form.append(
      inputField({ label: 'Username', name: 'username', type: 'text', required: true, autocomplete: 'off' }),
      inputField({ label: 'Password (min 12)', name: 'password', type: 'password', autocomplete: 'new-password', required: true }),
      inputField({ label: 'Display name', name: 'display_name', autocomplete: 'off' })
    );

    openDrawer({
      title: 'Add client account',
      body: form,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="ac-create">Create</button>',
      onMount: (drawer, close) => {
        drawer.querySelector('#ac-create').addEventListener('click', async (event) => {
          const values = readForm(form);
          setBusy(event.target, true, 'Creating…');
          try {
            await adminApi.createUser(values);
            close();
            notify.success('Account created');
            this.load();
          } catch (err) {
            showFieldErrors(form, parseFieldErrors(err));
          } finally {
            setBusy(event.target, false);
          }
        });
      },
    });
  }
}

export default defineView({
  id: 'access',
  label: 'Access',
  path: '/access',
  nav: 'access',
  roles: ['admin'],
  icon: icons.access,
  View: AccessView,
});