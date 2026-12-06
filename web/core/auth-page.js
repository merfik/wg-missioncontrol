// Shared auth page controller for both login pages.
//
// The page announces its mode via <body data-auth="admin|client">:
//   admin  — password step, then a 6-digit MFA step when the account has it on.
//   client — tabbed sign-in / registration (tab hidden when registration is
//            disabled), plus the same MFA step.
// Both modes share error rendering, busy states, remember-me, and the version
// label, so the two pages stay pixel-identical from one implementation.

import { adminApi, clientApi, parseFieldErrors } from './api.js';
import { readForm, setBusy } from '../components/form.js';

const mode = document.body.dataset.auth || 'client';
const api = mode === 'admin' ? adminApi : clientApi;
const redirectTarget = mode === 'admin' ? '/admin/' : '/';

const VERSION_EL = document.getElementById('login-version');
const PASSWORD_FORM = document.getElementById(mode === 'admin' ? 'admin-form' : 'signin-form');
const MFA_FORM = document.getElementById('mfa-form');
const CODE_INPUTS = [...document.querySelectorAll('.code-input')];

let mfaToken = '';
let rememberMe = false;

// --------------------------------------------------------------- public config

if (mode === 'client') {
  clientApi.publicConfig().then((config) => {
    if (config.version && VERSION_EL) VERSION_EL.textContent = 'v' + config.version;
    if (config.registration_enabled === false) {
      document.querySelectorAll('[data-tab="register"]').forEach((tab) => {
        tab.classList.add('hidden');
        tab.style.display = 'none';
      });
    }
  }).catch(() => {});
} else {
  adminApi.publicConfig().then((config) => {
    if (config.version && VERSION_EL) VERSION_EL.textContent = 'v' + config.version;
  }).catch(() => {});
}

// ------------------------------------------------------------------- helpers

function showError(formId, field, message) {
  const form = document.getElementById(formId);
  if (!form) return;
  const fieldWrap = field ? form.querySelector(`[name="${field}"]`)?.closest('.field') : null;
  const target = fieldWrap || form;
  const box = document.createElement('div');
  box.className = 'form-error';
  box.textContent = message;
  target.appendChild(box);
  if (fieldWrap) {
    const input = fieldWrap.querySelector('input, select, textarea');
    if (input) input.classList.add('error');
  }
}

function clearErrors(formId) {
  const form = document.getElementById(formId);
  if (!form) return;
  form.querySelectorAll('.form-error').forEach((box) => box.remove());
  form.querySelectorAll('.error').forEach((input) => input.classList.remove('error'));
}

function applyErrors(formId, fields) {
  const entries = Object.entries(fields || {});
  if (!entries.length) return;
  for (const [field, message] of entries) {
    showError(formId, field === '__form__' ? '' : field, message);
  }
}

function showStep(step) {
  // Auth pages use either "panel-*" ids (client sign-in/register) or data-step
  // forms (admin password / MFA). Keep both conventions working.
  document.querySelectorAll('.auth-panel, .mfa-step').forEach((panel) => panel.classList.remove('active'));
  const panel = document.getElementById(`panel-${step}`);
  if (panel) {
    panel.classList.add('active');
    return;
  }
  const target = document.querySelector(`[data-step="${step}"]`);
  if (target) target.classList.add('active');
}

function mfaCode() {
  return CODE_INPUTS.map((input) => input.value).join('');
}

function clearMfaCode(focus = true) {
  CODE_INPUTS.forEach((input) => { input.value = ''; });
  if (focus && CODE_INPUTS[0]) CODE_INPUTS[0].focus();
}

async function confirmMfa() {
  const code = mfaCode();
  if (code.length !== 6) {
    showError('mfa-form', '', 'Please enter all 6 digits.');
    return;
  }
  setBusy(document.getElementById('mfa-submit'), true, 'Verifying…');
  try {
    await api.authMfaConfirm(mfaToken, code, rememberMe);
    window.location.assign(redirectTarget);
  } catch (err) {
    clearErrors('mfa-form');
    applyErrors('mfa-form', parseFieldErrors(err));
    clearMfaCode();
  } finally {
    setBusy(document.getElementById('mfa-submit'), false);
  }
}

// ------------------------------------------------------------- MFA code inputs

CODE_INPUTS.forEach((input, index) => {
  input.addEventListener('input', () => {
    input.value = input.value.replace(/\D/g, '');
    if (input.value && index < CODE_INPUTS.length - 1) CODE_INPUTS[index + 1].focus();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Backspace' && !input.value && index > 0) CODE_INPUTS[index - 1].focus();
  });
  input.addEventListener('paste', (event) => {
    const digits = (event.clipboardData || window.clipboardData).getData('text').replace(/\D/g, '');
    if (digits.length !== CODE_INPUTS.length) return;
    event.preventDefault();
    CODE_INPUTS.forEach((box, i) => { box.value = digits[i]; });
    CODE_INPUTS[CODE_INPUTS.length - 1].focus();
  });
});

// ------------------------------------------------------------------- admin flow

if (PASSWORD_FORM) {
  PASSWORD_FORM.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearErrors(PASSWORD_FORM.id);
    const values = readForm(PASSWORD_FORM);
    rememberMe = !!values.remember;
    setBusy(document.getElementById(mode === 'admin' ? 'admin-submit' : 'si-submit'), true, 'Signing in…');
    try {
      const result = await api.authLogin(values.password, rememberMe);
      if (result.csrf_token) api.setCsrfToken(result.csrf_token);
      if (result.mfa_required && result.mfa_token) {
        mfaToken = result.mfa_token;
        showStep('mfa');
        clearMfaCode();
      } else {
        window.location.assign(redirectTarget);
      }
    } catch (err) {
      applyErrors(PASSWORD_FORM.id, parseFieldErrors(err));
    } finally {
      setBusy(document.getElementById(mode === 'admin' ? 'admin-submit' : 'si-submit'), false);
    }
  });
}

// ------------------------------------------------------------------ client flow

const SIGNIN_FORM = document.getElementById('signin-form');
if (SIGNIN_FORM && mode === 'client') {
  SIGNIN_FORM.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearErrors('signin-form');
    const values = readForm(SIGNIN_FORM);
    rememberMe = !!values.remember;
    setBusy(document.getElementById('si-submit'), true, 'Signing in…');
    try {
      const result = await clientApi.clientLogin(values.username, values.password, rememberMe);
      if (result.csrf_token) clientApi.setCsrfToken(result.csrf_token);
      if (result.mfa_required && result.mfa_token) {
        mfaToken = result.mfa_token;
        showStep('mfa');
        clearMfaCode();
      } else {
        window.location.assign(redirectTarget);
      }
    } catch (err) {
      applyErrors('signin-form', parseFieldErrors(err));
    } finally {
      setBusy(document.getElementById('si-submit'), false);
    }
  });
}

const REGISTER_FORM = document.getElementById('register-form');
if (REGISTER_FORM && mode === 'client') {
  REGISTER_FORM.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearErrors('register-form');
    const values = readForm(REGISTER_FORM);

    const passwordIssues = [];
    if (String(values.password || '').length < 8) passwordIssues.push('at least 8 characters');
    if (!/[a-z]/.test(values.password || '')) passwordIssues.push('one lowercase letter');
    if (!/[A-Z]/.test(values.password || '')) passwordIssues.push('one uppercase letter');
    if (!/\d/.test(values.password || '')) passwordIssues.push('one number');
    if (passwordIssues.length) {
      showError('register-form', 'password', 'Password must include ' + passwordIssues.join(', ') + '.');
      return;
    }
    if (values.password !== values.password2) {
      showError('register-form', 'password2', 'Passwords do not match.');
      return;
    }

    setBusy(document.getElementById('rg-submit'), true, 'Creating account…');
    try {
      await clientApi.clientRegister(values.username, values.password, values.password2, values.display_name || '');
      // Auto-login so the new account lands on the portal immediately.
      const session = await clientApi.clientLogin(values.username, values.password, false);
      if (session.csrf_token) clientApi.setCsrfToken(session.csrf_token);
      if (session.mfa_required && session.mfa_token) {
        mfaToken = session.mfa_token;
        rememberMe = false;
        showStep('mfa');
        clearMfaCode();
        return;
      }
      window.location.assign(redirectTarget);
    } catch (err) {
      applyErrors('register-form', parseFieldErrors(err));
    } finally {
      setBusy(document.getElementById('rg-submit'), false);
    }
  });
}

// ------------------------------------------------------------------- tab wiring

document.querySelectorAll('[data-tab]').forEach((tab) => {
  tab.addEventListener('click', (event) => {
    event.preventDefault();
    const key = tab.dataset.tab;
    document.querySelectorAll('[data-tab]').forEach((item) => {
      const on = item.dataset.tab === key;
      item.classList.toggle('active', on);
      item.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    showStep(key);
    const panel = document.getElementById(`panel-${key}`) || document.querySelector(`[data-step="${key}"]`);
    const form = panel && panel.querySelector('form');
    if (form) clearErrors(form.id);
  });
});

// ------------------------------------------------------------------ MFA wiring

if (MFA_FORM) {
  MFA_FORM.addEventListener('submit', (event) => {
    event.preventDefault();
    confirmMfa();
  });
}

const backButton = document.getElementById('mfa-back');
if (backButton) {
  backButton.addEventListener('click', () => {
    mfaToken = '';
    clearMfaCode(false);
    // Admin uses data-step="password"; client uses panel-signin.
    showStep(mode === 'admin' ? 'password' : 'signin');
    const firstField = PASSWORD_FORM && PASSWORD_FORM.querySelector('input');
    if (firstField) firstField.focus();
  });
}

const recoveryButton = document.getElementById('mfa-recovery');
if (recoveryButton) {
  recoveryButton.addEventListener('click', async (event) => {
    event.preventDefault();
    const code = window.prompt('Enter your recovery code:');
    if (!code) return;
    setBusy(recoveryButton, true, 'Verifying…');
    try {
      await api.authMfaConfirm(mfaToken, code, rememberMe);
      window.location.assign(redirectTarget);
    } catch (err) {
      clearErrors('mfa-form');
      const fields = parseFieldErrors(err);
      applyErrors('mfa-form', fields);
    } finally {
      setBusy(recoveryButton, false);
    }
  });
}