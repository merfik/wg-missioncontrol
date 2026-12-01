// Settings: server defaults, keys, client-onboarding toggle, admin password.
import { api, errorMessage } from '../../core/api.js';
import { escapeHtml } from '../../util.js';
import { notify } from '../../components/toast.js';
import { readForm, setBusy, fieldError } from '../../components/form.js';
import { openDrawer } from '../../components/drawer.js';
import { mountViewCss } from '../../core/view.js';

let activePoller = null;
let activeCleanups = null;

function trackPoll(intervalMs, fn, key) {
  if (!activePoller || !activeCleanups) return;
  activeCleanups.push(activePoller.subscribe(key, fn, intervalMs));
}

export function render(container) {
  container.innerHTML =
    '<div class="view-header"><div><h1>Settings</h1><p>Server defaults, keys, and onboarding.</p></div></div>' +
    '<div id="set-body"><div class="skeleton card"></div></div>';

  const body = container.querySelector('#set-body');

  api.get('/api/settings').then((s) => {
    const regEnabled = String(s.registration_enabled) !== 'false';
    body.innerHTML =
      '<div class="card settings-section"><div class="card-header"><h3>Server defaults</h3></div>' +
      '<form id="set-form">' +
      fld('Interface', 'interface', s.interface) +
      fld('Server endpoint', 'server_endpoint', s.server_endpoint) +
      fld('Client subnet', 'client_subnet', s.client_subnet) +
      fld('DNS servers', 'dns_servers', s.dns_servers) +
      fld('Allowed IPs (default)', 'allowed_ips_default', s.allowed_ips_default) +
      fld('Persistent keepalive', 'persistent_keepalive_default', s.persistent_keepalive_default) +
      fld('Port', 'port', s.port) +
      '<button class="btn btn-primary" type="submit" id="set-save">Save defaults</button>' +
      '</form></div>' +

      '<div class="card settings-section"><div class="card-header"><h3>Server public key</h3></div>' +
      '<div class="row gap-3 wrap"><code class="mono">' + escapeHtml(s.server_public_key || '—') + '</code>' +
      '<button class="btn btn-sm" id="set-rotate">Rotate keys</button></div>' +
      '<p class="hint">Rotating keys requires all peers to update their configuration.</p></div>' +

      '<div class="card settings-section"><div class="card-header"><h3>Client onboarding</h3></div>' +
      '<label class="switch"><input type="checkbox" id="set-reg" data-bool' + (regEnabled ? ' checked' : '') + '>' +
      '<span class="track"></span><span>Allow public self-registration</span></label>' +
      '<p class="hint">When off, only admins can create client accounts.</p></div>' +

      '<div class="card settings-section danger-zone"><div class="card-header"><h3>Admin password</h3></div>' +
      '<button class="btn btn-danger" id="set-changepw">Change admin password</button></div>';

    body.querySelector('#set-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const values = readForm(e.target);
      values.persistent_keepalive_default = String(values.persistent_keepalive_default);
      values.port = String(values.port);
      setBusy(body.querySelector('#set-save'), true, 'Saving…');
      try { await api.put('/api/settings', values); notify.success('Settings saved'); }
      catch (err) { notify.error(errorMessage(err)); }
      finally { setBusy(body.querySelector('#set-save'), false); }
    });

    body.querySelector('#set-rotate').addEventListener('click', async () => {
      if (!window.confirm('Regenerate server keys? All peers must update their config.')) return;
      try {
        const res = await api.post('/api/settings/regenerate-keys');
        notify.success('Keys regenerated');
        body.querySelector('.settings-section:nth-of-type(2) code').textContent = res.server_public_key;
      } catch (e) { notify.error(errorMessage(e)); }
    });

    body.querySelector('#set-reg').addEventListener('change', async (e) => {
      try {
        await api.put('/api/settings', { registration_enabled: e.target.checked });
        notify.success('Onboarding ' + (e.target.checked ? 'enabled' : 'disabled'));
      } catch (err) { notify.error(errorMessage(err)); }
    });

    body.querySelector('#set-changepw').addEventListener('click', () => openChangePw());
  }).catch((e) => {
    body.innerHTML = '';
    const div = document.createElement('div');
    div.className = 'empty';
    div.innerHTML = '<div class="empty-title">Could not load settings</div><div class="muted">' + escapeHtml(errorMessage(e)) + '</div>';
    body.appendChild(div);
  });
}

function openChangePw() {
  openDrawer({
    title: 'Change admin password',
    body: '<form id="set-cp">' +
      '<div class="field"><label for="set-cp-cur">Current password</label><input class="input" id="set-cp-cur" name="current_password" type="password"></div>' +
      '<div class="field"><label for="set-cp-new">New password (min 12)</label><input class="input" id="set-cp-new" name="new_password" type="password"></div>' +
      '</form>',
    footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="set-cp-save">Update</button>',
    onMount: (drawer, close) => {
      drawer.querySelector('#set-cp-save').addEventListener('click', async (ev) => {
        const form = drawer.querySelector('#set-cp');
        setBusy(ev.target, true);
        try { await api.post('/api/auth/change-password', readForm(form)); close(); notify.success('Password updated'); }
        catch (e) { fieldError(form, errorMessage(e)); }
        finally { setBusy(ev.target, false); }
      });
    },
  });
}

function fld(label, name, value) {
  return '<div class="field"><label for="s-' + name + '">' + escapeHtml(label) + '</label>' +
    '<input class="input" id="s-' + name + '" name="' + name + '" value="' + escapeHtml(value) + '"></div>';
}

export default {
  id: 'settings',
  label: 'Settings',
  path: '/settings',
  title: 'Settings',
  nav: 'settings',
  roles: ['admin'],
  icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>',
  css: '/views/settings/view.css',
  routes: [
    { path: '/settings', title: 'Settings', nav: 'settings' },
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
