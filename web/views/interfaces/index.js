// Interfaces: status cards with up/down, config download, edit, key rotation,
// create, and delete (the first interface is protected).

import { View, defineView } from '../../core/view.js';
import { adminApi, errorMessage, parseFieldErrors } from '../../core/api.js';
import { html, raw } from '../../core/dom.js';
import { downloadText } from '../../core/format.js';
import { notify } from '../../components/toast.js';
import { confirmDialog, openDrawer } from '../../components/drawer.js';
import { inputField, readForm, setBusy, showFieldErrors } from '../../components/form.js';
import { emptyState, skeletonCard } from '../../components/table.js';
import { icons } from '../../components/icons.js';

const EDIT_FIELDS = [
  { label: 'Display name', name: 'display_name' },
  { label: 'Listen port', name: 'listen_port' },
  { label: 'Subnet', name: 'subnet' },
  { label: 'Server address', name: 'server_address' },
  { label: 'Endpoint', name: 'endpoint' },
  { label: 'DNS servers', name: 'dns_servers' },
  { label: 'Allowed IPs (default)', name: 'allowed_ips_default' },
];

const CREATE_FIELDS = [
  { label: 'Name', name: 'name' },
  { label: 'Display name', name: 'display_name' },
  { label: 'Listen port', name: 'listen_port', value: '51821' },
  { label: 'Subnet', name: 'subnet', value: '10.9.0.0/24' },
  { label: 'Server address', name: 'server_address', value: '10.9.0.1/24' },
  { label: 'Endpoint', name: 'endpoint' },
];

class InterfacesView extends View {
  template() {
    return html`
      <div class="view-header">
        <div>
          <h1>Interfaces</h1>
          <div class="view-sub">WireGuard interfaces and their status</div>
        </div>
        <div class="view-actions">
          <button class="btn btn-primary" data-action="create">
            ${raw(icons.plus)} Add interface
          </button>
        </div>
      </div>
      <div class="iface-grid" data-role="list"></div>`;
  }

  bind() {
    this.delegate('click', '[data-action]', (event, button) => {
      if (button.dataset.action === 'create') this.openCreate();
    });
    this.delegate('click', '[data-act]', (event, button) => {
      this.act(button.dataset.act, Number(button.dataset.id));
    });
    this.poll('interfaces', () => this.load(), 15000);
  }

  async load() {
    this.el('[data-role="list"]').replaceChildren(skeletonCard(), skeletonCard());
    try {
      const data = await adminApi.listInterfaces();
      const interfaces = data.interfaces || [];
      // Merge real runtime up/down status per interface so the badge
      // reflects whether the WireGuard interface is actually up, not just
      // whether it is admin-enabled in the DB.
      await Promise.all(interfaces.map(async (iface) => {
        try {
          const st = await adminApi.getInterfaceStatus(iface.id);
          iface.up = !!(st && st.stats && st.stats.up);
        } catch (err) {
          iface.up = iface.enabled; // fall back to admin-enabled state
        }
      }));
      this.render(interfaces);
    } catch (err) {
      this.el('[data-role="list"]').replaceChildren(
        emptyState({ title: 'Could not load interfaces', hint: errorMessage(err), icon: raw(icons.warning) })
      );
    }
  }

  render(interfaces) {
    const target = this.el('[data-role="list"]');
    if (!interfaces.length) {
      target.replaceChildren(emptyState({
        title: 'No interfaces',
        hint: 'Run the setup wizard or add one.',
      }));
      return;
    }
    target.replaceChildren(...interfaces.map((iface) => this.card(iface)));
  }

  card(iface) {
    const up = !!iface.up;
    return html`
      <div class="card iface-card">
        <div class="iface-top">
          <span class="iface-name">${iface.display_name || iface.name}</span>
          <span class="badge ${up ? 'success' : 'danger'}">
            <span class="dot ${up ? 'success' : 'danger'}"></span>${up ? 'up' : 'down'}
          </span>
        </div>
        <div class="card-sub mono">${iface.name} · ${iface.subnet}</div>
        <div class="card-sub">Port ${iface.listen_port}</div>
        <div class="row gap-2 wrap">
          <button class="btn btn-sm" data-act="toggle" data-id="${iface.id}">${up ? 'Down' : 'Up'}</button>
          <button class="btn btn-sm" data-act="config" data-id="${iface.id}">Config</button>
          <button class="btn btn-sm" data-act="edit" data-id="${iface.id}">Edit</button>
          <button class="btn btn-sm" data-act="rotate" data-id="${iface.id}">Rotate keys</button>
          <button class="btn btn-sm btn-danger" data-act="delete" data-id="${iface.id}">Delete</button>
        </div>
      </div>`;
  }

  // ------------------------------------------------------------------ actions

  async act(action, id) {
    try {
      if (action === 'toggle') {
        const data = await adminApi.listInterfaces();
        const iface = (data.interfaces || []).find((item) => item.id === id);
        if (!iface) return;
        if (iface.enabled) await adminApi.downInterface(id);
        else await adminApi.upInterface(id);
        notify.success(`Interface ${iface.enabled ? 'stopped' : 'started'}`);
        this.load();
      } else if (action === 'config') {
        const result = await adminApi.getInterfaceConfig(id);
        downloadText(result.filename || `wg${id}.conf`, result.config || '');
        notify.success('Server config downloaded');
      } else if (action === 'rotate') {
        const ok = await confirmDialog({
          title: 'Rotate keys',
          message: 'Rotate keys for this interface? All peers must update their configuration.',
          confirmLabel: 'Rotate keys',
          danger: true,
        });
        if (!ok) return;
        await adminApi.regenerateInterfaceKeys(id);
        notify.success('Keys rotated');
        this.load();
      } else if (action === 'delete') {
        const ok = await confirmDialog({
          title: 'Delete interface',
          message: 'Delete this interface? Its peers will lose connectivity.',
          confirmLabel: 'Delete interface',
          danger: true,
        });
        if (!ok) return;
        await adminApi.deleteInterface(id);
        notify.success('Interface deleted');
        this.load();
      } else if (action === 'edit') {
        await this.openEdit(id);
      }
    } catch (err) {
      this.showError(errorMessage(err));
    }
  }

  // ------------------------------------------------------------------ drawers

  async openEdit(id) {
    let iface;
    try {
      const data = await adminApi.listInterfaces();
      iface = (data.interfaces || []).find((item) => item.id === id);
    } catch (err) {
      this.showError(errorMessage(err));
      return;
    }
    if (!iface) return;

    const form = document.createElement('form');
    form.id = 'if-form';
    form.append(...EDIT_FIELDS.map((field) =>
      inputField({ ...field, value: iface[field.name] })));

    openDrawer({
      title: 'Edit interface',
      body: form,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="if-save">Save</button>',
      onMount: (drawer, close) => {
        drawer.querySelector('#if-save').addEventListener('click', async (event) => {
          const values = readForm(form);
          if (values.listen_port !== undefined) values.listen_port = Number(values.listen_port);
          setBusy(event.target, true, 'Saving…');
          try {
            await adminApi.updateInterface(id, values);
            close();
            notify.success('Interface updated');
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

  openCreate() {
    const form = document.createElement('form');
    form.id = 'if-new';
    form.append(...CREATE_FIELDS.map((field) => inputField(field)));

    openDrawer({
      title: 'Add interface',
      body: form,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="if-create">Create</button>',
      onMount: (drawer, close) => {
        drawer.querySelector('#if-create').addEventListener('click', async (event) => {
          const values = readForm(form);
          values.listen_port = Number(values.listen_port);
          setBusy(event.target, true, 'Creating…');
          try {
            await adminApi.createInterface(values);
            close();
            notify.success('Interface created');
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
  id: 'interfaces',
  label: 'Interfaces',
  path: '/interfaces',
  nav: 'interfaces',
  roles: ['admin'],
  icon: icons.interfaces,
  View: InterfacesView,
});