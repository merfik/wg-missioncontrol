// Settings: server defaults, server public key + rotation, client onboarding
// toggle, and admin password change.

import { View, defineView } from '../../core/view.js';
import { adminApi, errorMessage, parseFieldErrors } from '../../core/api.js';
import { html } from '../../core/dom.js';
import { notify } from '../../components/toast.js';
import { confirmDialog, openDrawer } from '../../components/drawer.js';
import { inputField, switchField, readForm, setBusy, showFieldErrors } from '../../components/form.js';
import { emptyState, skeletonCard } from '../../components/table.js';
import { icons } from '../../components/icons.js';

const DEFAULT_FIELDS = [
  { label: 'Interface', name: 'interface' },
  { label: 'Server endpoint', name: 'server_endpoint' },
  { label: 'Client subnet', name: 'client_subnet' },
  { label: 'DNS servers', name: 'dns_servers' },
  { label: 'Allowed IPs (default)', name: 'allowed_ips_default' },
  { label: 'Persistent keepalive', name: 'persistent_keepalive_default' },
  { label: 'Port', name: 'port' },
];

class SettingsView extends View {
  template() {
    return html`
      <div class="view-header">
        <div>
          <h1>Settings</h1>
          <div class="view-sub">Server defaults, keys, and onboarding</div>
        </div>
      </div>
      <div data-role="body"></div>`;
  }

  load() {
    this.el('[data-role="body"]').appendChild(skeletonCard());
    adminApi.settings()
      .then((settings) => this.render(settings))
      .catch((err) => {
        this.el('[data-role="body"]').replaceChildren(
          emptyState({ title: 'Could not load settings', hint: errorMessage(err) })
        );
      });
  }

  render(settings) {
    const registrationEnabled = String(settings.registration_enabled) !== 'false';

    const form = document.createElement('form');
    form.id = 'settings-form';
    form.append(...DEFAULT_FIELDS.map((field) => inputField({ ...field, value: settings[field.name] })));
    const saveButton = document.createElement('button');
    saveButton.className = 'btn btn-primary';
    saveButton.type = 'submit';
    saveButton.id = 'settings-save';
    saveButton.textContent = 'Save defaults';
    form.appendChild(saveButton);

    const onboardingCard = document.createElement('div');
    onboardingCard.className = 'card section';
    onboardingCard.append(this.cardTitle('Client onboarding'));
    const toggle = switchField({
      label: 'Allow public self-registration',
      name: 'registration_enabled',
      checked: registrationEnabled,
      hint: 'When off, only admins can create client accounts.',
    });
    // Query before appending: appending a DocumentFragment moves its children.
    const toggleInput = toggle.querySelector('input');
    onboardingCard.appendChild(toggle);
    toggleInput.addEventListener('change', async (event) => {
      try {
        await adminApi.putSettings({ registration_enabled: event.target.checked });
        notify.success(`Onboarding ${event.target.checked ? 'enabled' : 'disabled'}`);
      } catch (err) {
        event.target.checked = !event.target.checked;
        this.showError(errorMessage(err));
      }
    });

    const keyCard = document.createElement('div');
    keyCard.className = 'card section';
    keyCard.appendChild(this.cardTitle('Server public key'));
    const keyRow = document.createElement('div');
    keyRow.className = 'row gap-3 wrap';
    const keyCode = document.createElement('code');
    keyCode.className = 'mono text-sm';
    keyCode.id = 'server-key';
    keyCode.textContent = settings.server_public_key || '—';
    const rotateButton = document.createElement('button');
    rotateButton.className = 'btn btn-sm';
    rotateButton.id = 'rotate-keys';
    rotateButton.textContent = 'Rotate keys';
    keyRow.append(keyCode, rotateButton);
    keyCard.appendChild(keyRow);
    const rotateHint = document.createElement('p');
    rotateHint.className = 'hint mt-3';
    rotateHint.textContent = 'Rotating keys requires all peers to update their configuration.';
    keyCard.appendChild(rotateHint);

    const passwordCard = document.createElement('div');
    passwordCard.className = 'card section';
    passwordCard.appendChild(this.cardTitle('Admin password'));
    const changePasswordButton = document.createElement('button');
    changePasswordButton.className = 'btn btn-danger';
    changePasswordButton.id = 'change-password';
    changePasswordButton.textContent = 'Change admin password';
    passwordCard.appendChild(changePasswordButton);

    const defaultsCard = document.createElement('div');
    defaultsCard.className = 'card section';
    defaultsCard.appendChild(this.cardTitle('Server defaults'));
    defaultsCard.appendChild(form);

    this.el('[data-role="body"]').replaceChildren(defaultsCard, keyCard, onboardingCard, passwordCard);

    // Server defaults form.
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const values = readForm(form);
      values.persistent_keepalive_default = String(values.persistent_keepalive_default);
      values.port = String(values.port);
      setBusy(saveButton, true, 'Saving…');
      try {
        await adminApi.putSettings(values);
        notify.success('Settings saved');
      } catch (err) {
        showFieldErrors(form, parseFieldErrors(err));
        notify.error(errorMessage(err));
      } finally {
        setBusy(saveButton, false);
      }
    });

    // Key rotation.
    rotateButton.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Regenerate server keys',
        message: 'Regenerate server keys? All peers must update their configuration.',
        confirmLabel: 'Regenerate',
        danger: true,
      });
      if (!ok) return;
      try {
        const result = await adminApi.regenerateKeys();
        keyCode.textContent = result.server_public_key || '—';
        notify.success('Keys regenerated');
      } catch (err) {
        this.showError(errorMessage(err));
      }
    });

    // Admin password.
    changePasswordButton.addEventListener('click', () => this.openChangePassword());
  }

  cardTitle(text) {
    const title = document.createElement('h3');
    title.className = 'section-title';
    title.textContent = text;
    return title;
  }

  openChangePassword() {
    const form = document.createElement('form');
    form.append(
      inputField({ label: 'Current password', name: 'current_password', type: 'password', autocomplete: 'current-password', required: true }),
      inputField({ label: 'New password (min 12)', name: 'new_password', type: 'password', autocomplete: 'new-password', required: true })
    );

    openDrawer({
      title: 'Change admin password',
      body: form,
      footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="cp-save">Update</button>',
      onMount: (drawer, close) => {
        drawer.querySelector('#cp-save').addEventListener('click', async (event) => {
          const values = readForm(form);
          setBusy(event.target, true, 'Updating…');
          try {
            await adminApi.authChangePassword(values.current_password, values.new_password);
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
}

export default defineView({
  id: 'settings',
  label: 'Settings',
  path: '/settings',
  nav: 'settings',
  roles: ['admin'],
  icon: icons.settings,
  View: SettingsView,
});