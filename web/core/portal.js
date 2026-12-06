// Client portal bootstrap: session guard, own-device grid, BYOK device
// registration, config/template/QR drawers, password change, theme.

import { clientApi, errorMessage, parseFieldErrors, setUnauthorizedHandler } from './api.js';
import { poller } from './poller.js';
import { store } from './store.js';
import { html, raw } from './dom.js';
import { formatBytes, formatHandshake } from './format.js';
import { notify } from '../components/toast.js';
import { openDrawer, closeDrawer } from '../components/drawer.js';
import { inputField, readForm, setBusy, showFieldErrors } from '../components/form.js';
import { openConfigDrawer } from '../components/config-drawer.js';
import { emptyState, skeletonCard } from '../components/table.js';
import { icons } from '../components/icons.js';

const view = document.getElementById('view');

setUnauthorizedHandler(() => {
  window.location.assign('/login.html');
});

// --------------------------------------------------------------------- theme

document.getElementById('theme-toggle').addEventListener('click', () => {
  const root = document.documentElement;
  const next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  root.setAttribute('data-theme', next);
  try { localStorage.setItem('wg-theme', next); } catch (err) {}
});

// --------------------------------------------------------------- account menu

const accountBtn = document.getElementById('account-btn');
const accountMenu = document.getElementById('account-menu');

accountBtn.addEventListener('click', (event) => {
  event.stopPropagation();
  const open = accountMenu.classList.toggle('open');
  accountBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
});
document.addEventListener('click', () => {
  accountMenu.classList.remove('open');
  accountBtn.setAttribute('aria-expanded', 'false');
});

document.getElementById('menu-change-password').addEventListener('click', () => {
  openChangePassword();
});

document.getElementById('menu-logout').addEventListener('click', async () => {
  try { await clientApi.clientLogout(); } catch (err) {}
  closeDrawer();
  window.location.assign('/login.html');
});

// ------------------------------------------------------------------- shell

function renderShell(username) {
  view.replaceChildren(...html`
    <div class="view-header">
      <div>
        <h1 id="portal-greeting">${username} · devices</h1>
        <div class="view-sub">Register and manage your own WireGuard devices.</div>
      </div>
      <div class="view-actions">
        <button class="btn btn-primary" data-action="add-device">
          ${raw(icons.plus)} Add device
        </button>
      </div>
    </div>
    <div data-role="devices"></div>`.childNodes);

  view.querySelector('[data-action="add-device"]').addEventListener('click', openAddDevice);
  return view.querySelector('[data-role="devices"]');
}

function showAdminSessionNotice() {
  view.replaceChildren(...html`
    <div class="empty">
      <div class="empty-title">Signed in as administrator</div>
      <div class="muted">
        This browser has an admin session. Open the
        <a href="/admin/">admin console</a> to manage peers and settings, or
        <a href="/login.html">sign in as a client</a>.
      </div>
    </div>`.childNodes);
}

// ------------------------------------------------------------------ devices

let devicesEl = null;

async function loadDevices() {
  if (!devicesEl) return;
  try {
    const data = await clientApi.listMyClients();
    renderDevices(data.clients || []);
  } catch (err) {
    devicesEl.replaceChildren(emptyState({
      title: 'Could not load devices',
      hint: errorMessage(err),
      icon: raw(icons.warning),
    }));
  }
}

function renderDevices(clients) {
  if (!devicesEl) return;
  if (!clients.length) {
    devicesEl.replaceChildren(emptyState({
      title: 'No devices yet',
      hint: 'Add a device to generate its configuration.',
    }));
    return;
  }
  devicesEl.replaceChildren(...clients.map((client) => html`
    <div class="card iface-card">
      <div class="iface-top">
        <span class="iface-name">${client.name}</span>
        <span class="badge ${client.enabled ? 'success' : 'danger'}">
          <span class="dot ${client.enabled ? 'success' : 'danger'}"></span>${client.enabled ? 'active' : 'disabled'}
        </span>
      </div>
      <div class="card-sub mono">${client.address}</div>
      <div class="iface-metrics">
        ${deviceMetric('Handshake', formatHandshake(client.last_handshake))}
        ${deviceMetric('RX', formatBytes(client.rx_bytes))}
        ${deviceMetric('TX', formatBytes(client.tx_bytes))}
      </div>
      <div class="row gap-2 wrap">
        <button class="btn btn-sm" data-open="config" data-id="${client.id}">Config</button>
        <button class="btn btn-sm" data-open="template" data-id="${client.id}">Template</button>
        <button class="btn btn-sm" data-open="qr" data-id="${client.id}">QR</button>
      </div>
    </div>`));

  devicesEl.querySelectorAll('[data-open]').forEach((button) => {
    button.addEventListener('click', () => {
      openConfigDrawer(Number(button.dataset.id), button.dataset.open, 'client');
    });
  });
}

function deviceMetric(key, value) {
  return html`<div class="m"><span class="k">${key}</span><span class="v">${value}</span></div>`;
}

// -------------------------------------------------------------- add a device

function openAddDevice() {
  const form = document.createElement('form');
  form.append(
    inputField({ label: 'Device name', name: 'name', required: true, autocomplete: 'off' }),
    inputField({
      label: 'Public key',
      name: 'public_key',
      mono: true,
      required: true,
      hint: 'Generate a key pair on your device and paste the 44-character public key.',
    }),
    inputField({ label: 'Preshared key (optional)', name: 'preshared_key', mono: true })
  );

  openDrawer({
    title: 'Add device',
    body: form,
    footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="dev-save">Register</button>',
    onMount: (drawer, close) => {
      drawer.querySelector('#dev-save').addEventListener('click', async (event) => {
        const values = readForm(form);
        setBusy(event.target, true, 'Registering…');
        try {
          await clientApi.createMyClient(values);
          close();
          notify.success('Device registered');
          loadDevices();
        } catch (err) {
          showFieldErrors(form, parseFieldErrors(err));
        } finally {
          setBusy(event.target, false);
        }
      });
    },
  });
}

// ------------------------------------------------------------ change password

function openChangePassword() {
  const form = document.createElement('form');
  form.append(
    inputField({ label: 'Current password', name: 'current_password', type: 'password', autocomplete: 'current-password', required: true }),
    inputField({ label: 'New password (min 12)', name: 'new_password', type: 'password', autocomplete: 'new-password', required: true })
  );

  openDrawer({
    title: 'Change password',
    body: form,
    footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="cp-save">Update</button>',
    onMount: (drawer, close) => {
      drawer.querySelector('#cp-save').addEventListener('click', async (event) => {
        const values = readForm(form);
        setBusy(event.target, true, 'Updating…');
        try {
          await clientApi.clientChangePassword(values.current_password, values.new_password);
          close();
          notify.success('Password updated');
        } catch (err) {
          showFieldErrors(form, parseFieldErrors(err));
        } finally {
          setBusy(event.target, false);
        }
      });
    },
  });
}

// ---------------------------------------------------------------------- boot

(async () => {
  let session = null;
  try {
    session = await clientApi.clientMe();
  } catch (err) {
    // 401 already redirected via setUnauthorizedHandler; a 403 means this
    // browser holds an admin session instead of a client session.
    if (err && err.status === 403) showAdminSessionNotice();
    return;
  }
  store.set('session', session);

  devicesEl = renderShell(session.username || 'client');
  devicesEl.appendChild(skeletonCard());
  loadDevices();
  poller.subscribe('client-devices', loadDevices, 15000);
})();