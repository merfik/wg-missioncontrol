// Setup: admin-only first-run wizard (endpoint and DNS, interface, first peer,
// summary). Skippable at any step.

import { View, defineView } from '../../core/view.js';
import { adminApi, errorMessage, parseFieldErrors } from '../../core/api.js';
import { html } from '../../core/dom.js';
import { notify } from '../../components/toast.js';
import { inputField, readForm, setBusy, showFieldErrors } from '../../components/form.js';
import { icons } from '../../components/icons.js';

const STEPS = ['Endpoint and DNS', 'Interface', 'First peer', 'Summary'];

class SetupView extends View {
  constructor() {
    super();
    this.step = 0;
    this.interfaceId = 0;
  }

  template() {
    return html`
      <div class="view-header">
        <div>
          <h1>Setup</h1>
          <div class="view-sub">Configure the basics. You can skip this and finish later.</div>
        </div>
        <div class="view-actions">
          <button class="btn btn-sm" data-action="skip">Skip</button>
        </div>
      </div>
      <div class="steps" data-role="steps"></div>
      <div data-role="body"></div>`;
  }

  load() {
    this.delegate('click', '[data-action="skip"]', () => this.finish());
    this.renderStep();
  }

  // ------------------------------------------------------------------- steps

  finish() {
    adminApi.setSetupComplete(true).catch((err) => console.warn('Failed to mark setup complete:', err));
    this.navigate('/overview');
  }

  renderSteps() {
    this.el('[data-role="steps"]').replaceChildren(...STEPS.map((label, index) => html`
      <div class="step ${index === this.step ? 'active' : ''} ${index < this.step ? 'done' : ''}">
        <span class="step-index">${index + 1}</span>
        <span>${label}</span>
      </div>`));
  }

  renderStep() {
    this.renderSteps();
    const body = this.el('[data-role="body"]');
    body.replaceChildren();
    if (this.step === 0) this.stepEndpoint(body);
    else if (this.step === 1) this.stepInterface(body);
    else if (this.step === 2) this.stepPeer(body);
    else this.stepSummary(body);
  }

  next() {
    this.step += 1;
    this.renderStep();
  }

  async stepEndpoint(body) {
    const form = document.createElement('form');
    form.append(
      inputField({ label: 'Server endpoint', name: 'server_endpoint', value: 'vpn.example.com:51820' }),
      inputField({ label: 'DNS servers', name: 'dns_servers', value: '1.1.1.1,8.8.8.8' })
    );
    body.appendChild(this.wrapCard('Endpoint and DNS', form, [
      { label: 'Skip', action: 'skip' },
      { label: 'Save and continue', action: 'save', primary: true },
    ]));

    body.querySelector('[data-step-action="save"]').addEventListener('click', async (event) => {
      setBusy(event.target, true, 'Saving…');
      try {
        await adminApi.putSettings(readForm(form));
        this.next();
      } catch (err) {
        notify.error(errorMessage(err));
      } finally {
        setBusy(event.target, false);
      }
    });
    body.querySelector('[data-step-action="skip"]').addEventListener('click', () => this.next());
  }

  async stepInterface(body) {
    let interfaces = [];
    try {
      const data = await adminApi.listInterfaces();
      interfaces = data.interfaces || [];
    } catch (err) {
      interfaces = [];
    }

    if (interfaces.length) {
      this.interfaceId = interfaces[0].id;
      const note = document.createElement('p');
      note.className = 'muted';
      note.textContent = `Using existing interface ${interfaces[0].display_name || interfaces[0].name}.`;
      body.appendChild(this.wrapCard('Interface', note, [
        { label: 'Continue', action: 'skip', primary: true },
      ]));
      body.querySelector('[data-step-action="skip"]').addEventListener('click', () => this.next());
      return;
    }

    const form = document.createElement('form');
    form.append(
      inputField({ label: 'Name', name: 'name', value: 'wg0' }),
      inputField({ label: 'Display name', name: 'display_name', value: 'Primary VPN' }),
      inputField({ label: 'Listen port', name: 'listen_port', value: '51820' }),
      inputField({ label: 'Subnet', name: 'subnet', value: '10.8.0.0/24' }),
      inputField({ label: 'Server address', name: 'server_address', value: '10.8.0.1/24' }),
      inputField({ label: 'Endpoint', name: 'endpoint' })
    );
    body.appendChild(this.wrapCard('Create interface', form, [
      { label: 'Skip', action: 'skip' },
      { label: 'Create and continue', action: 'save', primary: true },
    ]));

    body.querySelector('[data-step-action="skip"]').addEventListener('click', () => this.next());
    body.querySelector('[data-step-action="save"]').addEventListener('click', async (event) => {
      const values = readForm(form);
      values.listen_port = Number(values.listen_port);
      setBusy(event.target, true, 'Creating…');
      try {
        const result = await adminApi.createInterface(values);
        this.interfaceId = (result.interface && result.interface.id) || 1;
        this.next();
      } catch (err) {
        showFieldErrors(form, parseFieldErrors(err));
      } finally {
        setBusy(event.target, false);
      }
    });
  }

  stepPeer(body) {
    const form = document.createElement('form');
    form.append(
      inputField({ label: 'Name', name: 'name', value: 'first-device' }),
      inputField({
        label: 'Public key (BYOK)',
        name: 'public_key',
        mono: true,
        hint: 'Generate a key pair on the device and paste the public key.',
      })
    );
    body.appendChild(this.wrapCard('First peer', form, [
      { label: 'Skip', action: 'skip' },
      { label: 'Create and finish', action: 'save', primary: true },
    ]));

    body.querySelector('[data-step-action="skip"]').addEventListener('click', () => this.next());
    body.querySelector('[data-step-action="save"]').addEventListener('click', async (event) => {
      const values = readForm(form);
      if (!values.public_key) {
        showFieldErrors(form, { public_key: 'Public key is required' });
        return;
      }
      values.interface_id = this.interfaceId || 1;
      setBusy(event.target, true, 'Creating…');
      try {
        await adminApi.createClient(values);
        this.next();
      } catch (err) {
        showFieldErrors(form, parseFieldErrors(err));
      } finally {
        setBusy(event.target, false);
      }
    });
  }

  stepSummary(body) {
    const message = document.createElement('p');
    message.className = 'muted';
    message.textContent = 'Setup is complete. Open the overview to see your network.';
    body.appendChild(this.wrapCard('Ready', message, [
      { label: 'Go to overview', action: 'finish', primary: true },
    ]));
    body.querySelector('[data-step-action="finish"]').addEventListener('click', () => this.finish());
  }

  // ------------------------------------------------------------------ helpers

  wrapCard(title, contentNode, actions = []) {
    const card = document.createElement('div');
    card.className = 'card';
    const header = document.createElement('div');
    header.className = 'card-header';
    const h3 = document.createElement('h3');
    h3.textContent = title;
    header.appendChild(h3);
    card.appendChild(header);
    card.appendChild(contentNode);

    if (actions.length) {
      const row = document.createElement('div');
      row.className = 'row gap-2 mt-4';
      actions.forEach((action) => {
        const button = document.createElement('button');
        button.className = 'btn' + (action.primary ? ' btn-primary' : '');
        button.setAttribute('data-step-action', action.action);
        button.textContent = action.label;
        row.appendChild(button);
      });
      card.appendChild(row);
    }
    return card;
  }
}

export default defineView({
  id: 'setup',
  label: 'Setup wizard',
  path: '/setup',
  nav: 'setup',
  footer: true,
  roles: ['admin'],
  icon: icons.setup,
  View: SetupView,
});