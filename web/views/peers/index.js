// Peers: searchable/filterable table, bulk actions, create drawer, import/export.

import { View, defineView } from '../../core/view.js';
import { adminApi, errorMessage, parseFieldErrors } from '../../core/api.js';
import { html, debounce, escapeHtml, raw } from '../../core/dom.js';
import { formatBytes, formatHandshake, shortKey, downloadText, queryParam } from '../../core/format.js';
import { buildTable, emptyState, skeletonCard } from '../../components/table.js';
import { openDrawer, confirmDialog } from '../../components/drawer.js';
import { notify } from '../../components/toast.js';
import { openConfigDrawer } from '../../components/config-drawer.js';
import { inputField, selectField, switchField, readForm, setBusy, showFieldErrors, textareaField, checkboxField } from '../../components/form.js';
import { icons } from '../../components/icons.js';

const STATUS_FILTERS = [
  { value: '', label: 'All statuses' },
  { value: 'enabled', label: 'Enabled' },
  { value: 'disabled', label: 'Disabled' },
  { value: 'expiring', label: 'Expiring' },
];

class PeersView extends View {
  constructor() {
    super();
    this.clients = [];
    this.interfaces = [];
    this.query = queryParam('q') || '';
    this.status = '';
    this.interfaceId = '';
    this.sort = { key: 'name', dir: 1 };
    this.selected = new Set();
  }

  template() {
    return html`
      <div class="view-header">
        <div>
          <h1>Peers</h1>
          <div class="view-sub">Manage VPN peers across interfaces</div>
        </div>
        <div class="view-actions">
          <button class="btn" data-action="import">Import</button>
          <button class="btn" data-action="export">Export</button>
          <button class="btn btn-primary" data-action="create">
            ${raw(icons.plus)} Add peer
          </button>
        </div>
      </div>

      <div class="toolbar">
        <input class="input search" data-role="search" type="search" placeholder="Search name, key, address…"
          value="${this.query}" aria-label="Search peers">
        <select class="select filter" data-role="status" aria-label="Filter by status">
          ${STATUS_FILTERS.map((filter) => html`
            <option value="${filter.value}" ${filter.value === this.status ? 'selected' : ''}>${filter.label}</option>`)}
        </select>
        <select class="select filter" data-role="interface" aria-label="Filter by interface">
          <option value="">All interfaces</option>
        </select>
      </div>

      <div class="bulk-bar hidden" data-role="bulk">
        <span data-role="count">0 selected</span>
        <span class="flex-1"></span>
        <button class="btn btn-sm" data-bulk="enable">Enable</button>
        <button class="btn btn-sm" data-bulk="disable">Disable</button>
        <button class="btn btn-sm btn-danger" data-bulk="delete">Delete</button>
      </div>

      <div data-role="table"></div>`;
  }

  bind() {
    this.delegate('click', '[data-action]', (event, button) => {
      const action = button.dataset.action;
      if (action === 'create') this.openCreate();
      if (action === 'export') this.exportPeers();
      if (action === 'import') this.openImport();
    });
    this.delegate('click', '[data-bulk]', (event, button) => this.bulk(button.dataset.bulk));
    this.delegate('change', '[data-sel]', (event, checkbox) => {
      const id = Number(checkbox.dataset.sel);
      if (checkbox.checked) this.selected.add(id);
      else this.selected.delete(id);
      this.updateBulkBar();
    });
    this.delegate('click', '[data-act]', (event, button) => {
      const id = Number(button.dataset.id);
      const act = button.dataset.act;
      if (act === 'config' || act === 'qr') openConfigDrawer(id, act);
      else if (act === 'toggle') this.togglePeer(id);
      else if (act === 'delete') this.removePeer(id);
    });
    this.delegate('click', 'th[data-sort]', (event, th) => this.sortBy(th.dataset.sort));

    this.on(this.el('[data-role="search"]'), 'input', debounce((event) => {
      this.query = event.target.value.trim();
      this.renderTable();
    }, 200));
    this.on(this.el('[data-role="status"]'), 'change', (event) => {
      this.status = event.target.value;
      this.renderTable();
    });
    this.on(this.el('[data-role="interface"]'), 'change', (event) => {
      this.interfaceId = event.target.value;
      this.renderTable();
    });

    this.poll('peers', () => this.load(), 15000);
  }

  // ------------------------------------------------------------------ loaders

  async load() {
    this.el('[data-role="table"]').appendChild(skeletonCard());
    await this.loadInterfaces();
    try {
      const data = await adminApi.listClients();
      this.clients = data.clients || [];
      this.renderTable();
    } catch (err) {
      this.el('[data-role="table"]').replaceChildren(
        emptyState({ title: 'Could not load peers', hint: errorMessage(err), icon: raw(icons.warning) })
      );
    }
  }

  async loadInterfaces() {
    try {
      const data = await adminApi.listInterfaces();
      this.interfaces = data.interfaces || [];
      this.el('[data-role="interface"]').replaceChildren(
        html`<option value="">All interfaces</option>`,
        ...this.interfaces.map((iface) => html`
          <option value="${iface.id}" ${String(iface.id) === this.interfaceId ? 'selected' : ''}>
            ${iface.display_name || iface.name}
          </option>`)
      );
    } catch (err) {
      // Filter simply stays empty; the table still works.
    }
  }

  // ------------------------------------------------------------ filter / sort

  filtered() {
    const needle = this.query.toLowerCase();
    return this.clients
      .filter((client) => {
        if (this.interfaceId && String(client.interface_id) !== String(this.interfaceId)) return false;
        if (this.status === 'enabled' && !client.enabled) return false;
        if (this.status === 'disabled' && client.enabled) return false;
        if (this.status === 'expiring' && !client.expires_at) return false;
        if (needle) {
          const haystack = `${client.name} ${client.public_key} ${client.address}`.toLowerCase();
          if (!haystack.includes(needle)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const key = this.sort.key;
        const av = a[key];
        const bv = b[key];
        if (av === bv) return 0;
        if (av === undefined || av === null) return 1;
        if (bv === undefined || bv === null) return -1;
        return (av < bv ? -1 : 1) * this.sort.dir;
      });
  }

  sortBy(key) {
    if (this.sort.key === key) this.sort.dir *= -1;
    else this.sort = { key, dir: 1 };
    this.renderTable();
  }

  // ------------------------------------------------------------------ table

  columns() {
    return [
      {
        key: 'select', label: '', dataLabel: false, sortable: false,
        render: (row) => `<input class="checkbox" type="checkbox" data-sel="${row.id}" ${this.selected.has(row.id) ? 'checked' : ''} aria-label="Select ${escapeHtml(row.name)}">`,
      },
      {
        key: 'name', label: 'Name', sortable: true,
        render: (row) => `<a href="${this.href('/peers/' + row.id)}" data-link>${escapeHtml(row.name)}</a>`,
      },
      { key: 'address', label: 'Address', sortable: true, className: 'mono', render: (row) => escapeHtml(row.address) },
      { key: 'public_key', label: 'Public key', sortable: false, className: 'mono', render: (row) => escapeHtml(shortKey(row.public_key)) },
      { key: 'interface_name', label: 'Interface', sortable: false, render: (row) => escapeHtml(row.interface_name || '') },
      {
        key: 'enabled', label: 'Status', sortable: true,
        render: (row) => `<span class="badge ${row.enabled ? 'success' : 'danger'}"><span class="dot ${row.enabled ? 'success' : 'danger'}"></span>${row.enabled ? 'enabled' : 'disabled'}</span>`,
      },
      { key: 'last_handshake', label: 'Handshake', sortable: false, render: (row) => escapeHtml(formatHandshake(row.last_handshake)) },
      { key: 'rx_bytes', label: 'RX', sortable: false, className: 'num', render: (row) => escapeHtml(formatBytes(row.rx_bytes)) },
      { key: 'tx_bytes', label: 'TX', sortable: false, className: 'num', render: (row) => escapeHtml(formatBytes(row.tx_bytes)) },
      {
        key: 'actions', label: '', dataLabel: false, sortable: false,
        render: (row) => `<div class="row-actions">
          <button class="btn btn-sm" data-act="config" data-id="${row.id}">Config</button>
          <button class="btn btn-sm" data-act="qr" data-id="${row.id}">QR</button>
          <button class="btn btn-sm" data-act="toggle" data-id="${row.id}">${row.enabled ? 'Disable' : 'Enable'}</button>
          <button class="btn btn-sm btn-danger" data-act="delete" data-id="${row.id}">Delete</button>
        </div>`,
      },
    ];
  }

  renderTable() {
    const rows = this.filtered();
    this.selected = new Set([...this.selected].filter((id) => rows.some((row) => row.id === id)));

    const target = this.el('[data-role="table"]');
    if (!rows.length) {
      target.replaceChildren(emptyState({
        title: this.clients.length ? 'No matching peers' : 'No peers',
        hint: this.clients.length ? 'Adjust filters or add a peer.' : 'Add a peer to get started.',
      }));
      this.updateBulkBar();
      return;
    }

    const table = buildTable({
      columns: this.columns(),
      rows,
      sortKey: this.sort.key,
      sortDir: this.sort.dir,
      onSort: (key) => this.sortBy(key),
    });
    target.replaceChildren(table);
    this.updateBulkBar();
  }

  updateBulkBar() {
    const bar = this.el('[data-role="bulk"]');
    const count = this.el('[data-role="count"]');
    if (!bar || !count) return;
    count.textContent = `${this.selected.size} selected`;
    bar.classList.toggle('hidden', this.selected.size === 0);
  }

  // ------------------------------------------------------------------ actions

  async togglePeer(id) {
    const peer = this.clients.find((client) => client.id === id);
    const enable = peer ? !peer.enabled : false;
    try {
      if (enable) await adminApi.enableClient(id);
      else await adminApi.disableClient(id);
      notify.success(enable ? 'Peer enabled' : 'Peer disabled');
      this.load();
    } catch (err) {
      this.showError(errorMessage(err));
    }
  }

  async removePeer(id) {
    const ok = await confirmDialog({
      title: 'Delete peer',
      message: 'Delete this peer? This cannot be undone.',
      confirmLabel: 'Delete peer',
      danger: true,
    });
    if (!ok) return;
    try {
      await adminApi.deleteClient(id);
      notify.success('Peer deleted');
      this.load();
    } catch (err) {
      this.showError(errorMessage(err));
    }
  }

  async bulk(action) {
    const ids = [...this.selected];
    if (!ids.length) return;
    if (action === 'delete') {
      const ok = await confirmDialog({
        title: 'Delete peers',
        message: `Delete ${ids.length} peers? This cannot be undone.`,
        confirmLabel: 'Delete peers',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      if (action === 'enable') await adminApi.bulkEnable(ids);
      if (action === 'disable') await adminApi.bulkDisable(ids);
      if (action === 'delete') await adminApi.bulkDelete(ids);
      notify.success(`${action} applied to ${ids.length} peers`);
      this.selected.clear();
      this.load();
    } catch (err) {
      this.showError(errorMessage(err));
    }
  }

  async exportPeers() {
    try {
      const data = await adminApi.exportClients();
      downloadText('wg-peers-export.json', JSON.stringify(data, null, 2), 'application/json');
      notify.success(`Exported ${(data.peers || []).length} peers`);
    } catch (err) {
      this.showError(errorMessage(err));
    }
  }

  // ----------------------------------------------------------- create drawer

  openCreate() {
    const form = document.createElement('form');
    form.id = 'peer-form';
    form.append(
      inputField({ label: 'Name', name: 'name', required: true, autocomplete: 'off' }),
      selectField({
        label: 'Interface',
        name: 'interface_id',
        value: this.interfaces[0] ? String(this.interfaces[0].id) : '',
        options: this.interfaces.map((iface) => ({ value: iface.id, label: iface.display_name || iface.name })),
      }),
      selectField({
        label: 'Key mode',
        name: 'mode',
        value: 'generate',
        options: [
          { value: 'generate', label: 'Generate keys on server' },
          { value: 'byok', label: 'BYOK (device-held key)' },
        ],
      })
    );

    const byokBlock = document.createElement('div');
    byokBlock.id = 'p-byok';
    byokBlock.className = 'hidden';
    byokBlock.append(
      inputField({ label: 'Public key', name: 'public_key', mono: true, hint: '44-character key from your device' }),
      inputField({ label: 'Preshared key (optional)', name: 'preshared_key', mono: true })
    );
    form.append(byokBlock);
    form.append(
      inputField({ label: 'Expires at (optional)', name: 'expires_at', placeholder: 'YYYY-MM-DD HH:MM:SS' }),
      switchField({ label: 'Enabled', name: 'enabled', checked: true })
    );

    openDrawer({
      title: 'Add peer',
      body: form,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="p-save">Create</button>',
      onMount: (drawer, close) => {
        const modeSelect = form.querySelector('[name="mode"]');
        modeSelect.addEventListener('change', () => {
          byokBlock.classList.toggle('hidden', modeSelect.value !== 'byok');
        });

        drawer.querySelector('#p-save').addEventListener('click', async (event) => {
          const values = readForm(form);
          values.interface_id = Number(values.interface_id) || 1;
          const byok = values.mode === 'byok';
          if (byok && !values.public_key) {
            showFieldErrors(form, { public_key: 'Public key is required for BYOK' });
            return;
          }
          delete values.mode;
          if (!byok) {
            delete values.public_key;
            delete values.preshared_key;
          }
          if (!values.expires_at) delete values.expires_at;

          setBusy(event.target, true, 'Creating…');
          try {
            const result = await adminApi.createClient(values);
            close();
            notify.success('Peer created');
            if (result.client && result.client.private_key) {
              openConfigDrawer(result.client.id, 'config');
            }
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

  // ----------------------------------------------------------- import drawer

  openImport() {
    const form = document.createElement('form');
    form.id = 'import-form';
    form.append(
      textareaField({
        label: 'Export JSON (metadata only)',
        name: 'payload',
        rows: 10,
        placeholder: '{ "peers": [ … ] }',
      }),
      checkboxField({ label: 'Dry run only', name: 'dry_run' })
    );

    openDrawer({
      title: 'Import peers',
      body: form,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="imp-run">Run import</button>',
      onMount: (drawer, close) => {
        drawer.querySelector('#imp-run').addEventListener('click', async (event) => {
          let payload;
          try {
            payload = JSON.parse(form.querySelector('[name="payload"]').value);
            if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('not an object');
          } catch (err) {
            showFieldErrors(form, { __form__: 'Invalid JSON: expected an object with a "peers" array' });
            return;
          }
          payload.dry_run = form.querySelector('[name="dry_run"]').checked;

          setBusy(event.target, true, 'Importing…');
          try {
            const result = await adminApi.importClients(payload);
            close();
            const errors = result.errors || [];
            notify.success(`Created ${result.created || 0}, skipped ${result.skipped || 0}` +
              (errors.length ? `, ${errors.length} errors` : ''));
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
  id: 'peers',
  label: 'Peers',
  path: '/peers',
  nav: 'peers',
  roles: ['admin'],
  icon: icons.peers,
  View: PeersView,
});