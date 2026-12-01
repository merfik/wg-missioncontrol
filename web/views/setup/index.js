// Setup: admin-only first-run wizard (endpoint → interface → first peer → summary).
import { api, errorMessage } from '../../core/api.js';
import { escapeHtml } from '../../util.js';
import { notify } from '../../components/toast.js';
import { readForm, setBusy, fieldError } from '../../components/form.js';
import { mountViewCss } from '../../core/view.js';

let activePoller = null;
let activeCleanups = null;

function trackPoll(intervalMs, fn, key) {
  if (!activePoller || !activeCleanups) return;
  activeCleanups.push(activePoller.subscribe(key, fn, intervalMs));
}

export function render(container, params, path, router) {
  let step = 0;
  const steps = ['Endpoint', 'Interface', 'First peer', 'Summary'];
  let ifaceId = 0;

  container.innerHTML =
    '<div class="view-header"><div><h1>Setup</h1><p>Configure the basics. You can skip this and finish later.</p></div>' +
    '<button class="btn btn-sm" id="su-skip">Skip</button></div>' +
    '<div class="setup-steps" id="su-steps"></div><div id="su-body"></div>';

  const stepsEl = container.querySelector('#su-steps');
  const bodyEl = container.querySelector('#su-body');

  async function markSetupCompleteAndNavigate() {
    try {
      await api.setSetupComplete(true);
    } catch (e) {
      console.warn('Failed to mark setup complete:', e);
    }
    if (router) router.navigate('/overview');
    else window.location.assign('/admin/overview');
  }

  container.querySelector('#su-skip').addEventListener('click', markSetupCompleteAndNavigate);

  function renderSteps() {
    stepsEl.innerHTML = '';
    steps.forEach((label, i) => {
      const div = document.createElement('div');
      div.className = 'setup-step' + (i === step ? ' active' : (i < step ? ' done' : ''));
      div.textContent = (i + 1) + '. ' + label;
      stepsEl.appendChild(div);
    });
  }

  async function loadInterfaces() {
    const data = await api.get('/api/interfaces');
    const ifaces = data.interfaces || [];
    if (ifaces.length) { ifaceId = ifaces[0].id; return ifaces; }
    return [];
  }

  function renderStep() {
    renderSteps();
    if (step === 0) stepEndpoint();
    else if (step === 1) stepInterface();
    else if (step === 2) stepPeer();
    else stepSummary();
  }

  function stepEndpoint() {
    bodyEl.innerHTML =
      '<div class="card"><div class="card-header"><h3>Endpoint &amp; DNS</h3></div>' +
      '<form id="su-f0">' +
      fld('Server endpoint', 'server_endpoint', 'vpn.example.com:51820') +
      fld('DNS servers', 'dns_servers', '1.1.1.1,8.8.8.8') +
      '</form>' +
      '<div class="row gap-2 mt-4"><button class="btn" id="su-next0">Skip</button>' +
      '<button class="btn btn-primary" id="su-save0">Save &amp; continue</button></div></div>';
    bodyEl.querySelector('#su-next0').addEventListener('click', () => { step += 1; renderStep(); });
    bodyEl.querySelector('#su-save0').addEventListener('click', async (ev) => {
      setBusy(ev.target, true);
      try {
        await api.put('/api/settings', readForm(bodyEl.querySelector('#su-f0')));
        step += 1; renderStep();
      } catch (e) { notify.error(errorMessage(e)); }
      finally { setBusy(ev.target, false); }
    });
  }

  async function stepInterface() {
    const ifaces = await loadInterfaces();
    if (ifaces.length) {
      bodyEl.innerHTML = '<div class="card"><div class="card-header"><h3>Interface</h3></div>' +
        '<p class="muted">Using existing interface <strong>' + escapeHtml(ifaces[0].display_name || ifaces[0].name) + '</strong>.</p>' +
        '<div class="row gap-2 mt-4"><button class="btn btn-primary" id="su-next1">Continue</button></div></div>';
      bodyEl.querySelector('#su-next1').addEventListener('click', () => { step += 1; renderStep(); });
      return;
    }
    bodyEl.innerHTML =
      '<div class="card"><div class="card-header"><h3>Create interface</h3></div>' +
      '<form id="su-f1">' +
      fld('Name', 'name', 'wg0') + fld('Display name', 'display_name', 'Primary VPN') +
      fld('Listen port', 'listen_port', '51820') + fld('Subnet', 'subnet', '10.8.0.0/24') +
      fld('Server address', 'server_address', '10.8.0.1/24') + fld('Endpoint', 'endpoint', '') +
      '</form>' +
      '<div class="row gap-2 mt-4"><button class="btn" id="su-next1">Skip</button>' +
      '<button class="btn btn-primary" id="su-save1">Create &amp; continue</button></div></div>';
    bodyEl.querySelector('#su-next1').addEventListener('click', () => { step += 1; renderStep(); });
    bodyEl.querySelector('#su-save1').addEventListener('click', async (ev) => {
      const form = bodyEl.querySelector('#su-f1');
      const values = readForm(form);
      values.listen_port = Number(values.listen_port);
      setBusy(ev.target, true);
      try {
        const res = await api.post('/api/interfaces', values);
        ifaceId = res.interface.id;
        step += 1; renderStep();
      } catch (e) { fieldError(form, errorMessage(e)); }
      finally { setBusy(ev.target, false); }
    });
  }

  function stepPeer() {
    bodyEl.innerHTML =
      '<div class="card"><div class="card-header"><h3>First peer</h3></div>' +
      '<form id="su-f2">' +
      fld('Name', 'name', 'first-device') +
      '<div class="field"><label for="su-pub">Public key (BYOK)</label>' +
      '<input class="input mono" id="su-pub" name="public_key"><span class="hint">Generate a key pair on the device and paste the public key.</span></div>' +
      '</form>' +
      '<div class="row gap-2 mt-4"><button class="btn" id="su-next2">Skip</button>' +
      '<button class="btn btn-primary" id="su-save2">Create &amp; finish</button></div></div>';
    bodyEl.querySelector('#su-next2').addEventListener('click', () => { step += 1; renderStep(); });
    bodyEl.querySelector('#su-save2').addEventListener('click', async (ev) => {
      const form = bodyEl.querySelector('#su-f2');
      const values = readForm(form);
      if (!values.public_key) { fieldError(form, 'Public key is required'); return; }
      values.interface_id = ifaceId || 1;
      setBusy(ev.target, true);
      try {
        await api.post('/api/clients', values);
        step += 1; renderStep();
      } catch (e) { fieldError(form, errorMessage(e)); }
      finally { setBusy(ev.target, false); }
    });
  }

  function stepSummary() {
    bodyEl.innerHTML =
      '<div class="card"><div class="card-header"><h3>Ready</h3></div>' +
      '<p class="muted">Setup is complete. Open the overview to see your network.</p>' +
      '<div class="row gap-2 mt-4"><button class="btn btn-primary" id="su-done">Go to overview</button></div></div>';
    bodyEl.querySelector('#su-done').addEventListener('click', markSetupCompleteAndNavigate);
  }

  renderStep();
}

function fld(label, name, value) {
  return '<div class="field"><label for="su-' + name + '">' + escapeHtml(label) + '</label>' +
    '<input class="input" id="su-' + name + '" name="' + name + '" value="' + escapeHtml(value) + '"></div>';
}

export default {
  id: 'setup',
  label: 'Setup wizard',
  path: '/setup',
  title: 'Setup',
  nav: 'setup',
  roles: ['admin'],
  footer: true,
  icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v4"></path><path d="M12 18v4"></path><path d="M4.93 4.93l2.83 2.83"></path><path d="M16.24 16.24l2.83 2.83"></path><path d="M2 12h4"></path><path d="M18 12h4"></path></svg>',
  css: '/views/setup/view.css',
  routes: [
    { path: '/setup', title: 'Setup', nav: 'setup' },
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
