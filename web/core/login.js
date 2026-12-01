// Client login page: sign-in and conditional self-registration.
import { api, setUnauthorizedHandler, errorMessage } from './api.js';
import { setBusy } from '../components/form.js';

setUnauthorizedHandler(() => {});

const registerSection = document.getElementById('register-section');

function showError(id, message) {
  const el = document.getElementById(id);
  if (!message) { el.classList.remove('show'); el.textContent = ''; return; }
  el.textContent = message;
  el.classList.add('show');
}

// Public config: registration toggle + version label.
api.get('/api/public-config').then((cfg) => {
  if (cfg.version) document.getElementById('login-version').textContent = 'v' + cfg.version;
  if (cfg.registration_enabled) registerSection.classList.remove('hidden');
}).catch(() => {});

// Client login.
document.getElementById('client-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  showError('client-error', '');
  const values = Object.fromEntries(new FormData(e.target).entries());
  setBusy(document.getElementById('client-submit'), true, 'Signing in…');
  try {
    const res = await api.post('/api/client-auth/login', values);
    if (res.csrf_token) {
      document.querySelector('meta[name="csrf-token"]').setAttribute('content', res.csrf_token);
    }
    window.location.assign('/');
  } catch (err) {
    showError('client-error', errorMessage(err));
  } finally {
    setBusy(document.getElementById('client-submit'), false);
  }
});

// Self-registration.
document.getElementById('register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  showError('register-error', '');
  const values = Object.fromEntries(new FormData(e.target).entries());
  setBusy(document.getElementById('register-submit'), true, 'Creating…');
  try {
    const res = await api.post('/api/client-auth/register', values);
    if (res.csrf_token) {
      document.querySelector('meta[name="csrf-token"]').setAttribute('content', res.csrf_token);
    }
    window.location.assign('/');
  } catch (err) {
    showError('register-error', errorMessage(err));
  } finally {
    setBusy(document.getElementById('register-submit'), false);
  }
});
