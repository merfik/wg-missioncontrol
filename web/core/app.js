// Admin console bootstrap: theme, auth guard, sidebar navigation, account
// menu, view lifecycle. The router (core/router.js) drives everything after
// the guard confirms an admin session.

import { adminApi, parseFieldErrors, setUnauthorizedHandler } from './api.js';
import { poller } from './poller.js';
import { store } from './store.js';
import { Router } from './router.js';
import { NAV_VIEWS, FOOTER_VIEWS, ROUTES } from '../manifest.js';
import { html, raw } from './dom.js';
import { notify } from '../components/toast.js';
import { openDrawer, closeDrawer } from '../components/drawer.js';
import { inputField, readForm, setBusy, showFieldErrors } from '../components/form.js';

const viewEl = document.getElementById('view');
const titleEl = document.getElementById('page-title');
const mainNavEl = document.getElementById('sidebar-nav');
const footerNavEl = document.getElementById('sidebar-footer-nav');
const sidebarEl = document.getElementById('sidebar');
const scrimEl = document.getElementById('scrim');
const menuBtnEl = document.getElementById('menu-btn');
const searchEl = document.getElementById('global-search');
const versionEl = document.getElementById('version-label');

const router = new Router(ROUTES, { base: '/admin' });
let authed = false;
let currentView = null;

setUnauthorizedHandler(() => {
  window.location.assign('/admin/login.html');
});

// --------------------------------------------------------------------- theme

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  try { localStorage.setItem('wg-theme', theme); } catch (err) {}
}

document.getElementById('theme-toggle').addEventListener('click', () => {
  const current = document.documentElement.getAttribute('data-theme') || 'dark';
  applyTheme(current === 'light' ? 'dark' : 'light');
});

// ---------------------------------------------------------------- navigation

function navLink(view) {
  return html`
    <a class="nav-item" href="${router.href(view.path)}" data-link data-nav="${view.nav}">
      ${raw(view.icon || '')}<span>${view.label}</span>
    </a>`;
}

mainNavEl.replaceChildren(...NAV_VIEWS.map(navLink));
footerNavEl.replaceChildren(...FOOTER_VIEWS.map(navLink));

function closeSidebar() {
  sidebarEl.classList.remove('open');
  scrimEl.classList.remove('open');
  if (menuBtnEl) menuBtnEl.setAttribute('aria-expanded', 'false');
}

menuBtnEl.addEventListener('click', () => {
  sidebarEl.classList.add('open');
  scrimEl.classList.add('open');
  menuBtnEl.setAttribute('aria-expanded', 'true');
});
scrimEl.addEventListener('click', () => { closeSidebar(); menuBtnEl.setAttribute('aria-expanded', 'false'); });

// --------------------------------------------------------------- account menu

const accountBtnEl = document.getElementById('account-btn');
const accountMenuEl = document.getElementById('account-menu');

accountBtnEl.addEventListener('click', (event) => {
  event.stopPropagation();
  const open = accountMenuEl.classList.toggle('open');
  accountBtnEl.setAttribute('aria-expanded', open ? 'true' : 'false');
});
document.addEventListener('click', () => {
  accountMenuEl.classList.remove('open');
  accountBtnEl.setAttribute('aria-expanded', 'false');
});

document.getElementById('menu-change-password').addEventListener('click', () => {
  openChangePassword();
});

document.getElementById('menu-client-portal').addEventListener('click', () => {
  window.location.assign('/');
});

document.getElementById('menu-logout').addEventListener('click', async () => {
  try { await adminApi.authLogout(); } catch (err) {}
  closeDrawer();
  window.location.assign('/admin/login.html');
});

// ------------------------------------------------------------- global search

searchEl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && searchEl.value.trim()) {
    router.navigate('/peers?q=' + encodeURIComponent(searchEl.value.trim()));
    searchEl.value = '';
  }
});

// ---------------------------------------------------------------------- auth

function userRoles() {
  const session = store.get('session');
  if (!session) return null;
  if (Array.isArray(session.roles)) return session.roles;
  if (session.role) return [session.role];
  if (session.is_admin) return ['admin'];
  return null;
}

function roleAllowed(route) {
  const required = route.roles || [];
  if (!required.length) return true;
  const actual = userRoles();
  if (!actual) return true;
  return required.some((role) => actual.includes(role));
}

async function checkSetup(path) {
  try {
    const result = await adminApi.setupComplete();
    if (!result.complete && path.split('?')[0] !== '/setup') {
      router.navigate('/setup', { replace: true });
      return false;
    }
  } catch (err) {
    console.warn('Setup complete check failed:', err);
  }
  return true;
}

router.guard = async (path) => {
  if (!authed) {
    try {
      store.set('session', await adminApi.authMe());
      authed = true;
    } catch (err) {
      window.location.assign('/admin/login.html');
      return false;
    }
  }
  return checkSetup(path);
};

// ------------------------------------------------------------ view lifecycle

function renderForbidden() {
  viewEl.replaceChildren(...html`
    <div class="empty-state">
      <div class="empty-title">Access denied</div>
      <div class="empty-sub">Your account does not have permission to view this page.</div>
    </div>`.childNodes);
}

router.onNavigate = (route, params, path) => {
  if (currentView && typeof currentView.unmount === 'function') currentView.unmount();
  currentView = null;
  poller.clear();
  closeDrawer();

  titleEl.textContent = route.title || 'wg-missioncontrol';

  document.querySelectorAll('.nav-item').forEach((item) => {
    item.classList.toggle('active', item.getAttribute('data-nav') === route.nav);
  });
  closeSidebar();

  if (!roleAllowed(route)) {
    renderForbidden();
    return;
  }

  currentView = route.view.mount(viewEl, {
    api: adminApi,
    poller,
    store,
    router,
    params,
    path,
    notify,
    openDrawer,
    closeDrawer,
  });
};

window.addEventListener('beforeunload', () => {
  if (currentView && typeof currentView.unmount === 'function') currentView.unmount();
});

// ------------------------------------------------------------ version label

adminApi.publicConfig().then((config) => {
  store.set('config', config);
  if (versionEl && config.version) versionEl.textContent = 'v' + config.version;
}).catch(() => {});

// ----------------------------------------------------------- change password

function openChangePassword() {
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

// ---------------------------------------------------------------------- boot

router.start();
// TEMP smoke-test hook (removed after verification).
window.__drawerTest = openDrawer;
window.__notifyTest = notify;
