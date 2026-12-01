// Interfaces: status cards/table, up/down, edit, server config, key rotation.
import { api, errorMessage } from '../../core/api.js';
import { escapeHtml, formatBytes, downloadText } from '../../util.js';
import { notify } from '../../components/toast.js';
import { openDrawer } from '../../components/drawer.js';
import { readForm, setBusy, fieldError } from '../../components/form.js';
import { emptyState } from '../../components/table.js';
import { mountViewCss } from '../../core/view.js';

let activePoller = null;
let activeCleanups = null;

function trackPoll(intervalMs, fn, key) {
  if (!activePoller || !activeCleanups) return;
  activeCleanups.push(activePoller.subscribe(key, fn, intervalMs));
}

export function render(container) {
  container.innerHTML =
    '<div class="view-header"><div><h1>Interfaces</h1><p>WireGuard interfaces and their status.</p></div>' +
    '<button class="btn btn-primary" id="if-add">Add interface</button></div>' +
    '<div id="if-list" class="iface-grid"></div>';

  const list = container.querySelector('#if-list');

  async function load() {
    try {
      const data = await api.get('/api/interfaces');
      const ifaces = data.interfaces || [];
      if (!ifaces.length) {
        list.innerHTML = '';
        list.appendChild(emptyState({ title: 'No interfaces', hint: 'Run the setup wizard or add one.' }));
        return;
      }
      list.innerHTML = '';
      ifaces.forEach((i) => list.appendChild(card(i)));
      list.querySelectorAll('[data-act]').forEach((btn) => {
        btn.addEventListener('click', () => act(btn.getAttribute('data-act'), Number(btn.getAttribute('data-id'))));
      });
    } catch (e) {
      list.innerHTML = '';
      list.appendChild(emptyState({ title: 'Could not load interfaces', hint: errorMessage(e) }));
    }
  }

  function card(i) {
    const el = document.createElement('div');
    el.className = 'card iface-card';
    el.innerHTML =
      '<div class="iface-top"><span class="iface-name">' + escapeHtml(i.display_name || i.name) + '</span>' +
      '<span class="badge ' + (i.enabled ? 'success' : 'danger') + '" id="if-status-' + i.id + '">' +
      (i.enabled ? 'enabled' : 'disabled') + '</span></div>' +
      '<div class="card-sub mono">' + escapeHtml(i.name) + ' · ' + escapeHtml(i.subnet) + '</div>' +
      '<div class="card-sub">Port ' + escapeHtml(String(i.listen_port)) + '</div>' +
      '<div class="row gap-2 wrap">' +
      '<button class="btn btn-sm" data-act="toggle" data-id="' + i.id + '">' + (i.enabled ? 'Down' : 'Up') + '</button>' +
      '<button class="btn btn-sm" data-act="config" data-id="' + i.id + '">Config</button>' +
      '<button class="btn btn-sm" data-act="edit" data-id="' + i.id + '">Edit</button>' +
      '<button class="btn btn-sm" data-act="rotate" data-id="' + i.id + '">Rotate keys</button>' +
      (i.id === 1 ? '' : '<button class="btn btn-sm btn-danger" data-act="delete" data-id="' + i.id + '">Delete</button>') +
      '</div>';
    return el;
  }

  async function act(action, id) {
    try {
      if (action === 'toggle') {
        const iface = (await api.get('/api/interfaces')).interfaces.find((x) => x.id === id);
        await api.post('/api/interfaces/' + id + '/' + (iface.enabled ? 'down' : 'up'));
        notify.success('Interface toggled');
      } else if (action === 'config') {
        const res = await api.get('/api/interfaces/' + id + '/config');
        downloadText(res.filename, res.config);
        notify.success('Server config downloaded');
      } else if (action === 'rotate') {
        if (!window.confirm('Rotate keys for this interface? All peers must update their config.')) return;
        await api.post('/api/interfaces/' + id + '/regenerate-keys');
        notify.success('Keys rotated');
      } else if (action === 'delete') {
        if (!window.confirm('Delete this interface?')) return;
        await api.del('/api/interfaces/' + id);
        notify.success('Interface deleted');
      } else if (action === 'edit') {
        openEdit(id);
        return;
      }
      load();
    } catch (e) { notify.error(errorMessage(e)); }
  }

  function openEdit(id) {
    api.get('/api/interfaces').then((d) => {
      const i = (d.interfaces || []).find((x) => x.id === id);
      if (!i) return;
      openDrawer({
        title: 'Edit interface',
        body:
          '<form id="if-form">' +
          fld('Display name', 'display_name', i.display_name) +
          fld('Listen port', 'listen_port', i.listen_port) +
          fld('Subnet', 'subnet', i.subnet) +
          fld('Server address', 'server_address', i.server_address) +
          fld('Endpoint', 'endpoint', i.endpoint) +
          fld('DNS servers', 'dns_servers', i.dns_servers) +
          fld('Allowed IPs (default)', 'allowed_ips_default', i.allowed_ips_default) +
          '</form>',
        footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="if-save">Save</button>',
        onMount: (drawer, close) => {
          drawer.querySelector('#if-save').addEventListener('click', async (ev) => {
            const form = drawer.querySelector('#if-form');
            const values = readForm(form);
            values.listen_port = Number(values.listen_port);
            setBusy(ev.target, true, 'Saving…');
            try {
              await api.put('/api/interfaces/' + id, values);
              close();
              notify.success('Interface updated');
              load();
            } catch (e) { fieldError(form, errorMessage(e)); }
            finally { setBusy(ev.target, false); }
          });
        },
      });
    });
  }

  container.querySelector('#if-add').addEventListener('click', () => {
    openDrawer({
      title: 'Add interface',
      body:
        '<form id="if-new">' +
        fld('Name', 'name', '') + fld('Display name', 'display_name', '') +
        fld('Listen port', 'listen_port', '51821') + fld('Subnet', 'subnet', '10.9.0.0/24') +
        fld('Server address', 'server_address', '10.9.0.1/24') + fld('Endpoint', 'endpoint', '') +
        '</form>',
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="if-create">Create</button>',
      onMount: (drawer, close) => {
        drawer.querySelector('#if-create').addEventListener('click', async (ev) => {
          const form = drawer.querySelector('#if-new');
          const values = readForm(form);
          values.listen_port = Number(values.listen_port);
          setBusy(ev.target, true, 'Creating…');
          try {
            await api.post('/api/interfaces', values);
            close();
            notify.success('Interface created');
            load();
          } catch (e) { fieldError(form, errorMessage(e)); }
          finally { setBusy(ev.target, false); }
        });
      },
    });
  });

  load();
  trackPoll(15000, load, 'interfaces');
}

function fld(label, name, value) {
  return '<div class="field"><label for="f-' + name + '">' + escapeHtml(label) + '</label>' +
    '<input class="input" id="f-' + name + '" name="' + name + '" value="' + escapeHtml(value) + '"></div>';
}

export default {
  id: 'interfaces',
  label: 'Interfaces',
  path: '/interfaces',
  title: 'Interfaces',
  nav: 'interfaces',
  roles: ['admin'],
  icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="12" rx="2"></rect><path d="M8 20h8"></path><path d="M12 16v4"></path></svg>',
  css: '/views/interfaces/view.css',
  routes: [
    { path: '/interfaces', title: 'Interfaces', nav: 'interfaces' },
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
