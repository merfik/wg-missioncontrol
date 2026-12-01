// Same-origin API client with CSRF handling and session-expiry recovery.
import { getCookie, setMetaCsrf } from '../util.js';

let onUnauthorized = () => { window.location.assign('/login.html'); };

export function setUnauthorizedHandler(fn) {
  onUnauthorized = fn;
}

function csrfToken() {
  const meta = document.querySelector('meta[name="csrf-token"]');
  const fromMeta = meta ? meta.getAttribute('content') : '';
  return fromMeta || getCookie('wg_csrf');
}

function refreshCsrf() {
  const cookie = getCookie('wg_csrf');
  if (cookie) setMetaCsrf(cookie);
  return cookie;
}

async function request(method, path, body) {
  const options = {
    method,
    headers: {},
    credentials: 'same-origin',
  };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const csrf = csrfToken();
  if (method !== 'GET' && method !== 'HEAD' && csrf) {
    options.headers['X-CSRF-Token'] = csrf;
  }

  let response = await fetch(path, options);

  if (response.status === 419) {
    refreshCsrf();
    const retryCsrf = csrfToken();
    if (retryCsrf) options.headers['X-CSRF-Token'] = retryCsrf;
    response = await fetch(path, options);
  }

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (e) {
      data = { raw: text };
    }
  }

  if (response.status === 401) {
    if (onUnauthorized) onUnauthorized();
    const message = data && data.error ? data.error : 'Authentication required';
    throw { status: 401, error: message, data };
  }

  if (!response.ok) {
    const message = data && data.error ? data.error : 'Request failed (' + response.status + ')';
    throw { status: response.status, error: message, data };
  }
  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body === undefined ? {} : body),
  put: (path, body) => request('PUT', path, body === undefined ? {} : body),
  del: (path) => request('DELETE', path),
  raw: request,
  getSetupComplete: () => request('GET', '/api/settings/setup-complete'),
  setSetupComplete: (complete) => request('POST', '/api/settings/setup-complete', { complete }),
};

export function errorMessage(err) {
  if (!err) return 'Unknown error';
  if (typeof err === 'string') return err;
  return err.error || err.message || 'Unknown error';
}