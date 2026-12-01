// Admin console bootstrap: shell wiring, auth guard, manifest-driven nav and
// view lifecycle.

import { api, setUnauthorizedHandler, errorMessage } from './api.js';
import { poller } from './poller.js';
import { Router } from './router.js';
import { NAV_VIEWS, FOOTER_VIEWS, ROUTES } from '../manifest.js';
import { escapeHtml } from '../util.js';
import { notify } from '../components/toast.js';
import { openDrawer } from '../components/drawer.js';
import { readForm, setBusy, fieldError } from '../components/form.js';
import * as chart from '../components/chart.js';
import * as table from '../components/table.js';
import * as drawer from '../components/drawer.js';
import * as form from '../components/form.js';
import * as toast from '../components/toast.js';

const viewEl = document.getElementById('view');
const titleEl = document.getElementById('page-title');
const mainNavEl = document.getElementById('sidebar-nav');
const footerNavEl = document.getElementById('sidebar-footer-nav');

const components = { chart, table, drawer, form, toast };
const router = new Router(ROUTES, { base: '/admin' });
let currentView = null;
let authed = false;
let setupCompleteChecked = false;
let authInfo = null;

setUnauthorizedHandler(() => {
  window.location.assign('/admin/login.html');
});

// ----------------------------------------------------------------- navigation
function navLink(view) {
  const link = document.createElement('a');
  link.href = router.href(view.path);
  link.className = 'nav-item';
  link.dataset.link = '';
  link.dataset.nav = view.nav;
  link.innerHTML = (view.icon || '') + '<span>' + escapeHtml(view.label) + '</span>';
  return link;
}

mainNavEl.replaceChildren(...NAV_VIEWS.map(navLink));
footerNavEl.replaceChildren(...FOOTER_VIEWS.map(navLink));

// ----------------------------------------------------------------- theme
document.getElementById('theme-toggle').addEventListener('click', () => {
  const root = document.documentElement;
  const next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  root.setAttribute('data-theme', next);
  try { localStorage.setItem('wg-theme', next); } catch (e) {}
});

// ------------------------------------------------------------- mobile nav
const sidebar = document.getElementById('sidebar');
const scrim = document.getElementById('scrim');
const menuBtn = document.getElementById('menu-btn');
function closeSidebar() { sidebar.classList.remove('open'); scrim.classList.remove('open'); }
menuBtn.addEventListener('click', () => {
  sidebar.classList.add('open');
  scrim.classList.add('open');
});
scrim.addEventListener('click', closeSidebar);

// ----------------------------------------------------------- account menu
const accountBtn = document.getElementById('account-btn');
const accountMenu = document.getElementById('account-menu');
accountBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  accountMenu.classList.toggle('open');
});
document.addEventListener('click', () => accountMenu.classList.remove('open'));

document.getElementById('menu-logout').addEventListener('click', async () => {
  try { await api.post('/api/auth/logout'); } catch (e) {}
  window.location.assign('/admin/login.html');
});

document.getElementById('menu-client-portal').addEventListener('click', () => {
  window.location.assign('/');
});

document.getElementById('menu-change-password').addEventListener('click', () => {
  openDrawer({
    title: 'Change password',
    body:
      '<form id="cp-form">' +
      '<div class="field"><label for="cp-current">Current password</label>' +
      '<input class="input" id="cp-current" name="current_password" type="password" autocomplete="current-password"></div>' +
      '<div class="field"><label for="cp-new">New password (min 12)</label>' +
      '<input class="input" id="cp-new" name="new_password" type="password" autocomplete="new-password"></div>' +
      '</form>',
    footer: '<button class="btn" data-close>Cancel</button><button class="btn btn-primary" id="cp-save">Update</button>',
    onMount: (drawerEl, close) => {
      drawerEl.querySelector('#cp-save').addEventListener('click', async (ev) => {
        const changeForm = drawerEl.querySelector('#cp-form');
        const values = readForm(changeForm);
        setBusy(ev.target, true);
        try {
          await api.post('/api/auth/change-password', values);
          close();
          notify.success('Password updated');
        } catch (err) {
          fieldError(changeForm, errorMessage(err));
        } finally {
          setBusy(ev.target, false);
        }
      });
    },
  });
});

// ----------------------------------------------------------- global search
const search = document.getElementById('global-search');
search.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && search.value.trim()) {
    router.navigate('/peers?q=' + encodeURIComponent(search.value.trim()));
    search.value = '';
  }
});

// --------------------------------------------------------------------- auth
function userRoles() {
  if (!authInfo) return null;
  if (Array.isArray(authInfo.roles)) return authInfo.roles;
  if (authInfo.role) return [authInfo.role];
  if (authInfo.is_admin) return ['admin'];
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
  if (setupCompleteChecked) return true;
  setupCompleteChecked = true;
  try {
    const res = await api.getSetupComplete();
    if (!res.complete && path.split('?')[0] !== '/setup') {
      router.navigate('/setup', { replace: true });
      return false;
    }
  } catch (e) {
    console.warn('Setup complete check failed:', e);
  }
  return true;
}

router.guard = async (path) => {
  if (!authed) {
    try {
      authInfo = await api.get('/api/auth/me');
      authed = true;
    } catch (e) {
      window.location.assign('/admin/login.html');
      return false;
    }
  }
  return checkSetup(path);
};

// ---------------------------------------------------------- view lifecycle
function renderForbidden() {
  viewEl.innerHTML =
    '<div class="empty"><div class="empty-title">Access denied</div>' +
    '<div class="muted">Your account does not have permission to view this page.</div></div>';
}

router.onNavigate = (route, params, path) => {
  if (currentView && typeof currentView.unmount === 'function') currentView.unmount();
  currentView = null;
  poller.clear();

  titleEl.textContent = route.title || 'wg-missioncontrol';
  document.querySelectorAll('.nav-item').forEach((item) => {
    item.classList.toggle('active', item.getAttribute('data-nav') === route.nav);
  });
  closeSidebar();

  if (!roleAllowed(route)) {
    renderForbidden();
    return;
  }

  const view = route.view;
  currentView = view;
  view.mount(viewEl, {
    api,
    poller,
    router,
    params,
    path,
    notify,
    openDrawer,
    components,
  });
};

window.addEventListener('beforeunload', () => {
  if (currentView && typeof currentView.unmount === 'function') currentView.unmount();
});

// ------------------------------------------------------------ version label
api.get('/api/public-config').then((cfg) => {
  const label = document.getElementById('version-label');
  if (label && cfg.version) label.textContent = 'v' + cfg.version;
}).catch(() => {});

router.start();
