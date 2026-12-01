// Client portal: own devices, BYOK registration, config/template/QR drawers.
import { api, setUnauthorizedHandler, errorMessage } from './api.js';
import { poller } from './poller.js';
import { escapeHtml, formatBytes, formatHandshake, shortKey, copyText, downloadText } from '../util.js';
import { notify } from '../components/toast.js';
import { openDrawer } from '../components/drawer.js';
import { readForm, setBusy, fieldError } from '../components/form.js';
import { emptyState } from '../components/table.js';

const view = document.getElementById('view');

setUnauthorizedHandler(() => {
  window.location.assign('/login.html');
});

// Theme toggle.
document.getElementById('theme-toggle').addEventListener('click', () => {
  const root = document.documentElement;
  const next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  root.setAttribute('data-theme', next);
  try { localStorage.setItem('wg-theme', next); } catch (e) {}
});

// Account menu.
const accountBtn = document.getElementById('account-btn');
const accountMenu = document.getElementById('account-menu');
accountBtn.addEventListener('click', (e) => { e.stopPropagation(); accountMenu.classList.toggle('open'); });
document.addEventListener('click', () => accountMenu.classList.remove('open'));

document.getElementById('menu-logout').addEventListener('click', async () => {
  try { await api.post('/api/client-auth/logout'); } catch (e) {}
  window.location.assign('/login.html');
});

document.getElementById('menu-change-password').addEventListener('click', () => {
  openDrawer({
    title: 'Change password',
    body:
      '<form id="cp-form">' +
      '<div class="field"><label for="cp-current">Current password</label>' +
      '<input class="input" id="cp-current" name="current_password" type="password" autocomplete="current-password"></div>' +
      '<div class="field"><label for="cp-new">New password (min 12)</label>' +
      '<input class="input" id="cp-new" name="new_password" type="password" autocomplete="new-password"></div>' +
      '</form>',
    footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="cp-save">Update</button>',
    onMount: (drawer, close) => {
      drawer.querySelector('#cp-save').addEventListener('click', async (ev) => {
        const form = drawer.querySelector('#cp-form');
        setBusy(ev.target, true);
        try {
          await api.post('/api/client-auth/change-password', readForm(form));
          close();
          notify.success('Password updated');
        } catch (err) {
          fieldError(form, errorMessage(err));
        } finally {
          setBusy(ev.target, false);
        }
      });
    },
  });
});

// Page shell.
view.innerHTML =
  '<div class="view-header"><div><h1 id="cp-greeting">My devices</h1>' +
  '<p>Register and manage your own WireGuard devices.</p></div>' +
  '<button class="btn btn-primary" id="add-device">Add device</button></div>' +
  '<div id="devices"></div>';

const devicesEl = document.getElementById('devices');

function showAdminSessionNotice() {
  view.innerHTML =
    '<div class="empty"><div class="empty-title">Signed in as administrator</div>' +
    '<div class="muted">This browser has an admin session. Open the ' +
    '<a href="/admin/">admin console</a> to manage peers and settings, or ' +
    '<a href="/login.html">sign in as a client</a>.</div></div>';
}

async function loadMe() {
  try {
    const me = await api.get('/api/client-auth/me');
    const name = me.username || 'client';
    document.getElementById('cp-greeting').textContent = name + ' · devices';
    return true;
  } catch (e) {
    if (e && e.status === 403) {
      showAdminSessionNotice();
      return false;
    }
    return false;
  }
}

async function loadDevices() {
  try {
    const data = await api.get('/api/client/clients');
    renderDevices(data.clients || []);
  } catch (e) {
    devicesEl.innerHTML = '';
    devicesEl.appendChild(emptyState({ title: 'Could not load devices', hint: errorMessage(e) }));
  }
}

function renderDevices(clients) {
  devicesEl.innerHTML = '';
  if (!clients.length) {
    devicesEl.appendChild(emptyState({
      title: 'No devices yet',
      hint: 'Add a device to generate its configuration.',
    }));
    return;
  }
  const grid = document.createElement('div');
  grid.className = 'device-grid';
  clients.forEach((c) => {
    const card = document.createElement('div');
    card.className = 'card device-card';
    card.innerHTML =
      '<div class="dev-top"><span class="iface-name">' + escapeHtml(c.name) + '</span>' +
      '<span class="badge ' + (c.enabled ? 'success' : 'danger') + '"><span class="dot ' +
      (c.enabled ? 'success' : 'danger') + '"></span>' + (c.enabled ? 'active' : 'disabled') + '</span></div>' +
      '<div class="card-sub mono">' + escapeHtml(c.address) + '</div>' +
      '<div class="iface-metrics">' +
      devMetric('Handshake', formatHandshake(c.last_handshake)) +
      devMetric('RX', formatBytes(c.rx_bytes)) +
      devMetric('TX', formatBytes(c.tx_bytes)) +
      '</div>' +
      '<div class="row gap-2 wrap">' +
      '<button class="btn btn-sm" data-act="config" data-id="' + c.id + '">Config</button>' +
      '<button class="btn btn-sm" data-act="template" data-id="' + c.id + '">Template</button>' +
      '<button class="btn btn-sm" data-act="qr" data-id="' + c.id + '">QR</button>' +
      '</div>';
    grid.appendChild(card);
  });
  devicesEl.appendChild(grid);

  grid.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', () => openDevice(btn.getAttribute('data-act'), Number(btn.getAttribute('data-id'))));
  });
}

function openDevice(action, id) {
  if (action === 'config' || action === 'template') {
    openDrawer({
      title: action === 'config' ? 'Configuration' : 'Template',
      body: '<div class="muted">Loading…</div>',
      footer: '<button class="btn" data-close>Close</button>' +
        '<button class="btn" id="dev-copy">Copy</button>' +
        '<button class="btn btn-primary" id="dev-download">Download</button>',
      onMount: async (drawer, close) => {
        let text = '';
        let filename = 'wg.conf';
        try {
          const res = await api.get('/api/client/clients/' + id + '/' + action);
          text = res.config || '';
          filename = res.filename || filename;
          drawer.querySelector('.drawer-body').innerHTML = '<pre class="code"></pre>';
          drawer.querySelector('.drawer-body .code').textContent = text;
        } catch (e) {
          drawer.querySelector('.drawer-body').innerHTML =
            '<div class="login-error show">' + escapeHtml(errorMessage(e)) + '</div>';
        }
        drawer.querySelector('#dev-copy').addEventListener('click', async () => {
          notify[await copyText(text) ? 'success' : 'error']('Copied');
        });
        drawer.querySelector('#dev-download').addEventListener('click', () => downloadText(filename, text));
      },
    });
  } else if (action === 'qr') {
    openDrawer({
      title: 'QR code',
      body: '<div class="muted">Loading…</div>',
      footer: '<button class="btn" data-close>Close</button>',
      onMount: (drawer) => {
        const img = document.createElement('img');
        img.alt = 'QR code';
        img.className = 'qr-box';
        img.src = '/api/client/clients/' + id + '/qr?v=' + Date.now();
        img.addEventListener('error', () => {
          drawer.querySelector('.drawer-body').innerHTML =
            '<div class="login-error show">QR unavailable for device-held keys.</div>';
        });
        drawer.querySelector('.drawer-body').innerHTML = '';
        drawer.querySelector('.drawer-body').appendChild(img);
      },
    });
  }
}

function devMetric(k, v) {
  return '<div class="m"><span class="k">' + escapeHtml(k) + '</span><span class="v">' + escapeHtml(v) + '</span></div>';
}

// Add device (BYOK).
document.getElementById('add-device').addEventListener('click', () => {
  openDrawer({
    title: 'Add device',
    body:
      '<form id="dev-form">' +
      '<div class="field"><label for="dev-name">Device name</label>' +
      '<input class="input" id="dev-name" name="name" type="text" required></div>' +
      '<div class="field"><label for="dev-pub">Public key</label>' +
      '<input class="input mono" id="dev-pub" name="public_key" type="text" required>' +
      '<span class="hint">Generate a key pair on your device and paste the 44-character public key.</span></div>' +
      '<div class="field"><label for="dev-psk">Preshared key (optional)</label>' +
      '<input class="input mono" id="dev-psk" name="preshared_key" type="text"></div>' +
      '</form>',
    footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="dev-save">Register</button>',
    onMount: (drawer, close) => {
      drawer.querySelector('#dev-save').addEventListener('click', async (ev) => {
        const form = drawer.querySelector('#dev-form');
        const values = readForm(form);
        setBusy(ev.target, true, 'Registering…');
        try {
          await api.post('/api/client/clients', values);
          close();
          notify.success('Device registered');
          loadDevices();
        } catch (err) {
          fieldError(form, errorMessage(err));
        } finally {
          setBusy(ev.target, false);
        }
      });
    },
  });
});

(async () => {
  const clientSession = await loadMe();
  if (!clientSession) return;
  loadDevices();
  poller.subscribe('client-devices', loadDevices, 15000);
})();