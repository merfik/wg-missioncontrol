// Minimal History-API router with pattern matching and an async guard.
// Routes are supplied by manifest.js through core/view.js.
//
// The router can be mounted under a base path (for example '/admin'). Route
// declarations stay absolute and internal ('/peers'); the router adds the base
// when writing to the History API and strips it when matching.

export class Router {
  constructor(routes, { base = '' } = {}) {
    this.routes = routes;
    this.base = normalizeBase(base);
    this.current = null;
    this.onNavigate = null;
    this.guard = null;
    this.boundClick = (event) => this.handleClick(event);
    this.boundPopstate = () => this.handle();
    this.started = false;
  }

  // Browser path -> internal path. '/admin/peers/5' -> '/peers/5'.
  strip(path) {
    if (!this.base) return path || '/';
    if (path === this.base) return '/';
    if (path.startsWith(this.base + '/')) return path.slice(this.base.length);
    return path || '/';
  }

  // Internal path -> browser URL. '/peers/5' -> '/admin/peers/5'.
  href(path) {
    if (!path || !path.startsWith('/')) return path;
    if (!this.base) return path;
    if (path === this.base || path.startsWith(this.base + '/')) return path;
    return this.base + path;
  }

  match(path) {
    const clean = path.split('?')[0].replace(/\/+$/, '') || '/';
    for (const route of this.routes) {
      const params = matchPattern(route.pattern, clean);
      if (params) return { route, params };
    }
    return null;
  }

  async resolve(path) {
    const found = this.match(path);
    if (!found) return { route: this.routes.find((r) => r.fallback) || null, params: {} };
    return found;
  }

  start() {
    if (this.started) return;
    this.started = true;
    document.addEventListener('click', this.boundClick);
    window.addEventListener('popstate', this.boundPopstate);
    this.handle();
  }

  stop() {
    if (!this.started) return;
    this.started = false;
    document.removeEventListener('click', this.boundClick);
    window.removeEventListener('popstate', this.boundPopstate);
  }

  handleClick(event) {
    const link = event.target.closest('a[data-link]');
    if (!link) return;
    const href = link.getAttribute('href');
    if (!href || href.startsWith('#')) return;
    const url = new URL(href, window.location.origin);
    if (url.origin !== window.location.origin) return;
    const internal = this.strip(url.pathname);
    if (this.base && internal === url.pathname && url.pathname !== this.base) return;
    event.preventDefault();
    this.navigate(internal + url.search);
  }

  async handle() {
    const internal = this.strip(window.location.pathname) + window.location.search;
    if (this.guard) {
      const allowed = await this.guard(internal);
      if (!allowed) return;
    }
    const { route, params } = await this.resolve(internal);
    if (!route) {
      this.navigate('/', { replace: true });
      return;
    }
    this.current = route;
    if (this.onNavigate) this.onNavigate(route, params, internal);
  }

  navigate(path, { replace = false } = {}) {
    const url = this.href(path);
    if (replace) window.history.replaceState({}, '', url);
    else window.history.pushState({}, '', url);
    this.handle();
  }
}

function normalizeBase(base) {
  if (!base || base === '/') return '';
  return ('/' + base.replace(/^\/+|\/+$/g, ''));
}

function matchPattern(pattern, path) {
  const p = pattern.split('/').filter(Boolean);
  const s = path.split('/').filter(Boolean);
  if (p.length !== s.length) return null;
  const params = {};
  for (let i = 0; i < p.length; i += 1) {
    if (p[i].startsWith(':')) params[p[i].slice(1)] = decodeURIComponent(s[i]);
    else if (p[i] !== s[i]) return null;
  }
  return params;
}
