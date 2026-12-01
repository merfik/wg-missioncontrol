// Peers: searchable/filterable table, bulk actions, create drawer, import/export.
import { api, errorMessage } from '../../core/api.js';
import { escapeHtml, shortKey, formatBytes, formatHandshake, downloadText } from '../../util.js';
import { buildTable, emptyState } from '../../components/table.js';
import { openDrawer } from '../../components/drawer.js';
import { notify } from '../../components/toast.js';
import { readForm, setBusy, fieldError } from '../../components/form.js';
import { openConfigDrawer } from '../../components/config-drawer.js';
import { mountViewCss } from '../../core/view.js';

let state = { clients: [], interfaces: [], q: '', status: '', iface: '', sort: { key: 'name', dir: 1 } };
let selected = new Set();

let activePoller = null;
let activeCleanups = null;

function trackPoll(intervalMs, fn, key) {
  if (!activePoller || !activeCleanups) return;
  activeCleanups.push(activePoller.subscribe(key, fn, intervalMs));
}

export function render(container, params, path, router) {
  const query = new URLSearchParams((path || '').split('?')[1] || '');
  state.q = query.get('q') || '';
  selected = new Set();

  container.innerHTML =
    '<div class="view-header"><div><h1>Peers</h1><p>Manage VPN peers across interfaces.</p></div>' +
    '<div class="row gap-2">' +
    '<button class="btn" id="peers-import">Import</button>' +
    '<button class="btn" id="peers-export">Export</button>' +
    '<button class="btn btn-primary" id="peers-add">Add peer</button></div></div>' +
    '<div class="toolbar">' +
    '<input class="input search" id="peers-search" placeholder="Search name, key, address…" value="' + escapeHtml(state.q) + '">' +
    '<select class="select filter" id="peers-status"><option value="">All statuses</option><option value="enabled">Enabled</option><option value="disabled">Disabled</option><option value="expiring">Expiring</option></select>' +
    '<select class="select filter" id="peers-iface"><option value="">All interfaces</option></select>' +
    '</div>' +
    '<div class="bulk-bar hidden" id="peers-bulk">' +
    '<span id="peers-count">0 selected</span><span class="flex-1"></span>' +
    '<button class="btn btn-sm" data-bulk="enable">Enable</button>' +
    '<button class="btn btn-sm" data-bulk="disable">Disable</button>' +
    '<button class="btn btn-sm btn-danger" data-bulk="delete">Delete</button></div>' +
    '<div id="peers-table"></div>';

  const tableEl = container.querySelector('#peers-table');
  const ifaceSel = container.querySelector('#peers-iface');

  api.get('/api/interfaces').then((d) => {
    state.interfaces = d.interfaces || [];
    state.interfaces.forEach((i) => {
      const opt = document.createElement('option');
      opt.value = String(i.id);
      opt.textContent = i.display_name || i.name;
      ifaceSel.appendChild(opt);
    });
  }).catch(() => {});

  container.querySelector('#peers-search').addEventListener('input', (e) => {
    state.q = e.target.value;
    renderTable();
  });
  container.querySelector('#peers-status').addEventListener('change', (e) => {
    state.status = e.target.value;
    renderTable();
  });
  ifaceSel.addEventListener('change', (e) => { state.iface = e.target.value; renderTable(); });

  container.querySelector('#peers-add').addEventListener('click', () => openCreate(closeAll));
  container.querySelector('#peers-export').addEventListener('click', exportPeers);
  container.querySelector('#peers-import').addEventListener('click', openImport);

  container.querySelectorAll('[data-bulk]').forEach((btn) => {
    btn.addEventListener('click', () => bulk(btn.getAttribute('data-bulk')));
  });

  function closeAll() { load(); }

  async function load() {
    try {
      const data = await api.get('/api/clients');
      state.clients = data.clients || [];
      renderTable();
    } catch (e) {
      tableEl.innerHTML = '';
      tableEl.appendChild(emptyState({ title: 'Could not load peers', hint: errorMessage(e) }));
    }
  }

  function filtered() {
    const q = state.q.toLowerCase();
    return state.clients.filter((c) => {
      if (state.iface && String(c.interface_id) !== state.iface) return false;
      if (state.status === 'enabled' && !c.enabled) return false;
      if (state.status === 'disabled' && c.enabled) return false;
      if (state.status === 'expiring' && !c.expires_at) return false;
      if (q) {
        const hay = (c.name + ' ' + c.public_key + ' ' + c.address).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => {
      const k = state.sort.key;
      const av = a[k]; const bv = b[k];
      if (av < bv) return -1 * state.sort.dir;
      if (av > bv) return 1 * state.sort.dir;
      return 0;
    });
  }

  function renderTable() {
    const rows = filtered();
    selected = new Set([...selected].filter((id) => rows.some((r) => r.id === id)));
    if (!rows.length) {
      tableEl.innerHTML = '';
      tableEl.appendChild(emptyState({ title: 'No peers', hint: 'Adjust filters or add a peer.' }));
      return;
    }
    const columns = [
      { key: 'sel', label: '', sortable: false, dataLabel: false, render: (r) =>
        '<input class="checkbox" type="checkbox" data-sel="' + r.id + '"' + (selected.has(r.id) ? ' checked' : '') + '>' },
      { key: 'name', label: 'Name', sortable: true, render: (r) =>
        '<a href="' + (router ? router.href('/peers/' + r.id) : '/peers/' + r.id) + '" data-link>' + escapeHtml(r.name) + '</a>' },
      { key: 'address', label: 'Address', sortable: true, className: 'mono', render: (r) => escapeHtml(r.address) },
      { key: 'public_key', label: 'Public key', sortable: false, className: 'mono', render: (r) => escapeHtml(shortKey(r.public_key)) },
      { key: 'interface_name', label: 'Interface', sortable: false, render: (r) => escapeHtml(r.interface_name || '') },
      { key: 'enabled', label: 'Status', sortable: true, render: (r) =>
        '<span class="badge ' + (r.enabled ? 'success' : 'danger') + '"><span class="dot ' + (r.enabled ? 'success' : 'danger') + '"></span>' +
        (r.enabled ? 'enabled' : 'disabled') + '</span>' },
      { key: 'last_handshake', label: 'Handshake', sortable: false, render: (r) => escapeHtml(formatHandshake(r.last_handshake)) },
      { key: 'rx_bytes', label: 'RX', sortable: false, className: 'num', render: (r) => escapeHtml(formatBytes(r.rx_bytes)) },
      { key: 'tx_bytes', label: 'TX', sortable: false, className: 'num', render: (r) => escapeHtml(formatBytes(r.tx_bytes)) },
      { key: 'actions', label: '', sortable: false, dataLabel: false, render: (r) =>
        '<div class="row-actions">' +
        '<button class="btn btn-sm" data-act="config" data-id="' + r.id + '">Config</button>' +
        '<button class="btn btn-sm" data-act="qr" data-id="' + r.id + '">QR</button>' +
        '<button class="btn btn-sm" data-act="toggle" data-id="' + r.id + '" data-en="' + (r.enabled ? '0' : '1') + '">' + (r.enabled ? 'Disable' : 'Enable') + '</button>' +
        '<button class="btn btn-sm btn-danger" data-act="delete" data-id="' + r.id + '">Delete</button>' +
        '</div>' },
    ];
    const table = buildTable({
      columns,
      rows,
      onSort: (key) => {
        if (state.sort.key === key) state.sort.dir *= -1;
        else state.sort = { key, dir: 1 };
        renderTable();
      },
    });
    tableEl.innerHTML = '';
    tableEl.appendChild(table);

    table.querySelectorAll('[data-sel]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const id = Number(cb.getAttribute('data-sel'));
        if (cb.checked) selected.add(id); else selected.delete(id);
        updateBulk();
      });
    });
    table.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-id'));
        const act = btn.getAttribute('data-act');
        if (act === 'config' || act === 'qr') openConfigDrawer(id, act);
        else if (act === 'toggle') toggle(id, btn.getAttribute('data-en') === '1');
        else if (act === 'delete') removeOne(id);
      });
    });
    updateBulk();
  }

  function updateBulk() {
    const bar = container.querySelector('#peers-bulk');
    const count = container.querySelector('#peers-count');
    count.textContent = selected.size + ' selected';
    bar.classList.toggle('hidden', selected.size === 0);
  }

  async function toggle(id, enable) {
    try {
      await api.post('/api/clients/' + id + '/' + (enable ? 'enable' : 'disable'));
      notify.success(enable ? 'Peer enabled' : 'Peer disabled');
      load();
    } catch (e) { notify.error(errorMessage(e)); }
  }

  async function removeOne(id) {
    if (!window.confirm('Delete this peer? This cannot be undone.')) return;
    try {
      await api.del('/api/clients/' + id);
      notify.success('Peer deleted');
      load();
    } catch (e) { notify.error(errorMessage(e)); }
  }

  async function bulk(action) {
    const ids = [...selected];
    if (!ids.length) return;
    if (action === 'delete' && !window.confirm('Delete ' + ids.length + ' peers?')) return;
    try {
      await api.post('/api/clients/bulk-' + action, { ids });
      notify.success(action + ' applied to ' + ids.length + ' peers');
      selected.clear();
      load();
    } catch (e) { notify.error(errorMessage(e)); }
  }

  async function exportPeers() {
    try {
      const data = await api.get('/api/clients/export');
      downloadText('wg-peers-export.json', JSON.stringify(data, null, 2), 'application/json');
      notify.success('Exported ' + (data.peers || []).length + ' peers');
    } catch (e) { notify.error(errorMessage(e)); }
  }

  function openImport() {
    openDrawer({
      title: 'Import peers',
      body:
        '<div class="field"><label for="imp-json">Export JSON (metadata only)</label>' +
        '<textarea class="input" id="imp-json" rows="10" placeholder=\'{ "peers": [ … ] }\'></textarea>' +
        '<span class="hint">Duplicates are skipped. Private and preshared keys are never imported.</span></div>' +
        '<label class="switch"><input type="checkbox" id="imp-dry" data-bool><span class="track"></span><span>Dry run only</span></label>',
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="imp-run">Run import</button>',
      onMount: (drawer, close) => {
        drawer.querySelector('#imp-run').addEventListener('click', async (ev) => {
          let payload;
          try {
            payload = JSON.parse(drawer.querySelector('#imp-json').value);
          } catch (e) { fieldError(drawer.querySelector('.drawer-body'), 'Invalid JSON'); return; }
          payload.dry_run = drawer.querySelector('#imp-dry').checked;
          setBusy(ev.target, true, 'Importing…');
          try {
            const res = await api.post('/api/clients/import', payload);
            close();
            notify.success('Created ' + res.created + ', skipped ' + res.skipped +
              (res.errors.length ? ', ' + res.errors.length + ' errors' : ''));
            load();
          } catch (e) { notify.error(errorMessage(e)); }
          finally { setBusy(ev.target, false); }
        });
      },
    });
  }

  load();
  trackPoll(15000, load, 'peers');
}

function openCreate(done) {
  const ifaceOpts = state.interfaces.map((i) =>
    '<option value="' + i.id + '">' + escapeHtml(i.display_name || i.name) + '</option>').join('');
  openDrawer({
    title: 'Add peer',
    body:
      '<form id="peer-form">' +
      '<div class="field"><label for="p-name">Name</label><input class="input" id="p-name" name="name" required></div>' +
      '<div class="field"><label for="p-iface">Interface</label><select class="select" id="p-iface" name="interface_id">' +
      ifaceOpts + '</select></div>' +
      '<div class="field"><label for="p-mode">Key mode</label><select class="select" id="p-mode" name="mode">' +
      '<option value="generate">Generate keys on server</option><option value="byok">BYOK (device-held key)</option></select></div>' +
      '<div id="p-byok" class="hidden">' +
      '<div class="field"><label for="p-pub">Public key</label><input class="input mono" id="p-pub" name="public_key"></div>' +
      '<div class="field"><label for="p-psk">Preshared key (optional)</label><input class="input mono" id="p-psk" name="preshared_key"></div>' +
      '</div>' +
      '<div class="field"><label for="p-exp">Expires at (optional)</label><input class="input" id="p-exp" name="expires_at" placeholder="YYYY-MM-DD HH:MM:SS"></div>' +
      '<label class="switch"><input type="checkbox" id="p-en" name="enabled" data-bool checked><span class="track"></span><span>Enabled</span></label>' +
      '</form>',
    footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="p-save">Create</button>',
    onMount: (drawer, close) => {
      const modeSel = drawer.querySelector('#p-mode');
      const byok = drawer.querySelector('#p-byok');
      modeSel.addEventListener('change', () => byok.classList.toggle('hidden', modeSel.value !== 'byok'));
      drawer.querySelector('#p-save').addEventListener('click', async (ev) => {
        const form = drawer.querySelector('#peer-form');
        const values = readForm(form);
        values.interface_id = Number(values.interface_id);
        if (values.mode === 'byok') {
          if (!values.public_key) { fieldError(form, 'Public key is required for BYOK'); return; }
        } else {
          delete values.public_key;
          delete values.preshared_key;
        }
        delete values.mode;
        setBusy(ev.target, true, 'Creating…');
        try {
          const res = await api.post('/api/clients', values);
          close();
          notify.success('Peer created');
          if (res.client && res.client.private_key) {
            openConfigDrawer(res.client.id, 'config');
          }
          done();
        } catch (e) { fieldError(form, errorMessage(e)); }
        finally { setBusy(ev.target, false); }
      });
    },
  });
}

export default {
  id: 'peers',
  label: 'Peers',
  path: '/peers',
  title: 'Peers',
  nav: 'peers',
  roles: ['admin'],
  icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2l9 5v10l-9 5-9-5V7z"></path><path d="M12 22V12"></path></svg>',
  css: '/views/peers/view.css',
  routes: [
    { path: '/peers', title: 'Peers', nav: 'peers' },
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
