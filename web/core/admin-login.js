// Admin login page: local admin password sign-in.
import { api, setUnauthorizedHandler, errorMessage } from './api.js';
import { setBusy } from '../components/form.js';

setUnauthorizedHandler(() => {});

function showError(message) {
  const el = document.getElementById('admin-error');
  if (!message) { el.classList.remove('show'); el.textContent = ''; return; }
  el.textContent = message;
  el.classList.add('show');
}

api.get('/api/public-config').then((cfg) => {
  if (cfg.version) document.getElementById('login-version').textContent = 'v' + cfg.version;
}).catch(() => {});

document.getElementById('admin-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  showError('');
  const values = Object.fromEntries(new FormData(e.target).entries());
  setBusy(document.getElementById('admin-submit'), true, 'Signing in…');
  try {
    const res = await api.post('/api/auth/login', values);
    if (res.csrf_token) {
      document.querySelector('meta[name="csrf-token"]').setAttribute('content', res.csrf_token);
    }
    window.location.assign('/admin/');
  } catch (err) {
    showError(errorMessage(err));
  } finally {
    setBusy(document.getElementById('admin-submit'), false);
  }
});
