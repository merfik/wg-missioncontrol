// API client: same-origin fetch with CSRF, 419 retry, and auth-expiry handling.
// Two role-scoped instances exist because each role owns its own session and
// CSRF cookies: `adminApi` (wg_session_admin/wg_csrf_admin) for the console and
// `clientApi` (wg_session_client/wg_csrf_client) for the portal and auth pages.

const API_BASE = ''; // paths already include the /api prefix

export class ApiClient {
  constructor({ role = 'admin', onUnauthorized } = {}) {
    this.role = role; // 'admin' | 'client'
    this.onUnauthorized = onUnauthorized || (() => {});
    this._retrying = false;
  }

  _cookieName(suffix) {
    return `wg_${suffix}_${this.role}`;
  }

  _csrfToken() {
    const meta = document.querySelector('meta[name="csrf-token"]');
    const fromMeta = meta ? meta.getAttribute('content') : '';
    return fromMeta || this._getCookie(this._cookieName('csrf'));
  }

  _getCookie(name) {
    const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return match ? decodeURIComponent(match[1]) : '';
  }

  setCsrfToken(token) {
    const meta = document.querySelector('meta[name="csrf-token"]');
    if (meta && token) meta.setAttribute('content', token);
  }

  async _request(method, path, body) {
    const url = path.startsWith('http') ? path : API_BASE + path;
    const options = { method, headers: {}, credentials: 'same-origin' };

    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }

    const csrf = this._csrfToken();
    if (method !== 'GET' && method !== 'HEAD' && csrf) {
      options.headers['X-CSRF-Token'] = csrf;
    }

    let response;
    try {
      response = await fetch(url, options);
    } catch (err) {
      throw { status: 0, error: 'Network error', message: err.message };
    }

    // CSRF mismatch (419): refresh the token from the cookie and retry once.
    if (response.status === 419 && !this._retrying) {
      this._retrying = true;
      try {
        const cookie = this._getCookie(this._cookieName('csrf'));
        if (cookie) this.setCsrfToken(cookie);
        const retryCsrf = this._csrfToken();
        if (retryCsrf) options.headers['X-CSRF-Token'] = retryCsrf;
        response = await fetch(url, options);
      } finally {
        this._retrying = false;
      }
    }

    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (err) {
        data = { raw: text };
      }
    }

    if (response.status === 401) {
      this.onUnauthorized();
      throw { status: 401, error: (data && data.error) || 'Authentication required', data };
    }

    if (!response.ok) {
      throw {
        status: response.status,
        error: (data && data.error) || `Request failed (${response.status})`,
        data,
      };
    }

    return data;
  }

  // ------------------------------------------------------------------ verbs

  get(path) { return this._request('GET', path); }
  post(path, body) { return this._request('POST', path, body === undefined ? {} : body); }
  put(path, body) { return this._request('PUT', path, body === undefined ? {} : body); }
  del(path) { return this._request('DELETE', path); }

  // -------------------------------------------------------------- health/meta

  health() { return this.get('/api/health'); }
  publicConfig() { return this.get('/api/public-config'); }

  // ----------------------------------------------------------------- settings

  settings() { return this.get('/api/settings'); }
  putSettings(body) { return this.put('/api/settings', body); }
  regenerateKeys() { return this.post('/api/settings/regenerate-keys'); }
  setupComplete() { return this.get('/api/settings/setup-complete'); }
  setSetupComplete(complete) { return this.post('/api/settings/setup-complete', { complete }); }

  // -------------------------------------------------------------- admin auth

  authLogin(password, remember = false) {
    return this.post('/api/auth/login', { password, remember });
  }
  authLogout() { return this.post('/api/auth/logout'); }
  authMe() { return this.get('/api/auth/me'); }
  authChangePassword(current, next) {
    return this.post('/api/auth/change-password', { current_password: current, new_password: next });
  }
  authMfaStatus() { return this.get('/api/auth/mfa/status'); }
  authMfaEnroll(password) { return this.post('/api/auth/mfa/enroll', { password }); }
  authMfaVerify(token) { return this.post('/api/auth/mfa/verify', { token }); }
  authMfaDisable(password) { return this.post('/api/auth/mfa/disable', { password }); }
  authMfaConfirm(mfaToken, code, remember = false) {
    return this.post('/api/auth/mfa/confirm', { mfa_token: mfaToken, code, remember });
  }

  // ------------------------------------------------------------- client auth

  clientLogin(username, password, remember = false) {
    return this.post('/api/client-auth/login', { username, password, remember });
  }
  clientLogout() { return this.post('/api/client-auth/logout'); }
  clientMe() { return this.get('/api/client-auth/me'); }
  clientRegister(username, password, password2, displayName) {
    return this.post('/api/client-auth/register', {
      username,
      password,
      password2,
      display_name: displayName,
    });
  }
  clientChangePassword(current, next) {
    return this.post('/api/client-auth/change-password', { current_password: current, new_password: next });
  }
  clientMfaStatus() { return this.get('/api/client-auth/mfa/status'); }
  clientMfaEnroll(password) { return this.post('/api/client-auth/mfa/enroll', { password }); }
  clientMfaVerify(token) { return this.post('/api/client-auth/mfa/verify', { token }); }
  clientMfaDisable(password) { return this.post('/api/client-auth/mfa/disable', { password }); }
  clientMfaConfirm(mfaToken, code, remember = false) {
    return this.post('/api/client-auth/mfa/confirm', { mfa_token: mfaToken, code, remember });
  }

  // ------------------------------------------------------------------- peers

  listClients({ enabledOnly = false, limit = 100, offset = 0 } = {}) {
    const qs = new URLSearchParams();
    if (enabledOnly) qs.set('enabled_only', '1');
    qs.set('limit', limit);
    qs.set('offset', offset);
    return this.get('/api/clients?' + qs.toString());
  }
  getClient(id) { return this.get('/api/clients/' + id); }
  createClient(body) { return this.post('/api/clients', body); }
  updateClient(id, body) { return this.put('/api/clients/' + id, body); }
  deleteClient(id) { return this.del('/api/clients/' + id); }
  enableClient(id) { return this.post('/api/clients/' + id + '/enable'); }
  disableClient(id) { return this.post('/api/clients/' + id + '/disable'); }
  extendClient(id, { clearAuto = false } = {}) {
    return this.post('/api/clients/' + id + '/extend', { clear_auto: clearAuto });
  }
  bulkEnable(ids) { return this.post('/api/clients/bulk-enable', { ids }); }
  bulkDisable(ids) { return this.post('/api/clients/bulk-disable', { ids }); }
  bulkDelete(ids) { return this.post('/api/clients/bulk-delete', { ids }); }
  getClientConfig(id) { return this.get('/api/clients/' + id + '/config'); }
  getClientTemplate(id) { return this.get('/api/clients/' + id + '/template'); }
  exportClients() { return this.get('/api/clients/export'); }
  importClients(body) { return this.post('/api/clients/import', body); }

  // -------------------------------------------------------------- interfaces

  listInterfaces() { return this.get('/api/interfaces'); }
  getInterface(id) { return this.get('/api/interfaces/' + id); }
  createInterface(body) { return this.post('/api/interfaces', body); }
  updateInterface(id, body) { return this.put('/api/interfaces/' + id, body); }
  deleteInterface(id) { return this.del('/api/interfaces/' + id); }
  regenerateInterfaceKeys(id) { return this.post('/api/interfaces/' + id + '/regenerate-keys'); }
  upInterface(id) { return this.post('/api/interfaces/' + id + '/up'); }
  downInterface(id) { return this.post('/api/interfaces/' + id + '/down'); }
  getInterfaceConfig(id) { return this.get('/api/interfaces/' + id + '/config'); }
  getInterfaceStatus(id) { return this.get('/api/interfaces/' + id + '/status'); }

  // -------------------------------------------------------- metrics and alerts

  liveTraffic() { return this.get('/api/traffic/live'); }
  metrics({ interfaceId, clientId, hours = 24 } = {}) {
    const qs = new URLSearchParams();
    if (interfaceId) qs.set('interface_id', interfaceId);
    if (clientId) qs.set('client_id', clientId);
    qs.set('range', hours + 'h');
    return this.get('/api/metrics?' + qs.toString());
  }
  listAlerts({ unacknowledged = false } = {}) {
    const qs = new URLSearchParams();
    if (unacknowledged) qs.set('unacknowledged', 'true');
    return this.get('/api/alerts?' + qs.toString());
  }
  ackAlert(id) { return this.post('/api/alerts/' + id + '/ack'); }
  ackAllAlerts() { return this.post('/api/alerts/ack-all'); }
  overview() { return this.get('/api/overview'); }
  audit(limit = 100) { return this.get('/api/audit?limit=' + limit); }

  // -------------------------------------------------------- client accounts

  listUsers() { return this.get('/api/users'); }
  getUser(id) { return this.get('/api/users/' + id); }
  createUser(body) { return this.post('/api/users', body); }
  updateUser(id, body) { return this.put('/api/users/' + id, body); }
  deleteUser(id) { return this.del('/api/users/' + id); }
  resetUserPassword(id, password) { return this.post('/api/users/' + id + '/reset-password', { password }); }
  unlockUser(id) { return this.post('/api/users/' + id + '/unlock'); }
  revokeUserSessions(id) { return this.post('/api/users/' + id + '/revoke-sessions'); }

  // ------------------------------------------------- client self-service peers

  listMyClients() { return this.get('/api/client/clients'); }
  getMyClient(id) { return this.get('/api/client/clients/' + id); }
  createMyClient(body) { return this.post('/api/client/clients', body); }
  getMyClientConfig(id) { return this.get('/api/client/clients/' + id + '/config'); }
  getMyClientTemplate(id) { return this.get('/api/client/clients/' + id + '/template'); }
}

// Admin console client (also used by the admin auth page).
export const adminApi = new ApiClient({ role: 'admin' });
// Client portal client (also used by the client auth page).
export const clientApi = new ApiClient({ role: 'client' });

export function errorMessage(err) {
  if (!err) return 'Unknown error';
  if (typeof err === 'string') return err;
  return err.error || err.message || 'Unknown error';
}

/**
 * Extracts field-specific errors from an API error.
 * Returns { field: message, ... } or { __form__: message }.
 */
export function parseFieldErrors(err) {
  if (!err) return { __form__: 'Unknown error' };
  const data = err.data || err;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const keys = Object.keys(data);
    if (keys.length > 0 && keys.every((key) => typeof data[key] === 'string')) {
      return data;
    }
  }
  if (err.error && typeof err.error === 'object') return err.error;
  return { __form__: err.error || err.message || 'Unknown error' };
}

/** Installs the handler fired on any 401 from either client. */
export function setUnauthorizedHandler(fn) {
  adminApi.onUnauthorized = fn;
  clientApi.onUnauthorized = fn;
}