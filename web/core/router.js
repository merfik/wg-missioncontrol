// Client-side History-API router with pattern matching, params, and an async
// guard. Mounted under an optional base path (e.g. '/admin'): internal route
// patterns stay absolute ('/peers') and the router adds/strips the base.

export class Router {
  constructor(routes, { base = '' } = {}) {
    this.routes = routes;
    this.base = normalizeBase(base);
    this.current = null;
    this.onNavigate = null;
    this.guard = null;
    this._onClick = (event) => this._handleClick(event);
    this._onPopstate = () => this._handle();
    this.started = false;
  }

  /** Browser path -> internal path: '/admin/peers/5' -> '/peers/5'. */
  strip(path) {
    if (!this.base) return path || '/';
    if (path === this.base) return '/';
    if (path.startsWith(this.base + '/')) return path.slice(this.base.length);
    return path || '/';
  }

  /** Internal path -> browser URL: '/peers/5' -> '/admin/peers/5'. */
  href(path) {
    if (!path || !path.startsWith('/')) return path;
    if (!this.base) return path;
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
    if (found) return found;
    const fallback = this.routes.find((route) => route.fallback);
    return { route: fallback || null, params: {} };
  }

  start() {
    if (this.started) return;
    this.started = true;
    document.addEventListener('click', this._onClick);
    window.addEventListener('popstate', this._onPopstate);
    this._handle();
  }

  stop() {
    if (!this.started) return;
    this.started = false;
    document.removeEventListener('click', this._onClick);
    window.removeEventListener('popstate', this._onPopstate);
  }

  /** Intercepts left-clicks on internal a[data-link] elements. */
  _handleClick(event) {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    const link = event.target.closest('a[data-link]');
    if (!link) return;

    const href = link.getAttribute('href');
    if (!href || href.startsWith('#')) return;
    if (link.hasAttribute('download') || link.getAttribute('target') === '_blank') return;

    try {
      const url = new URL(href, window.location.origin);
      if (url.origin !== window.location.origin) return;
      event.preventDefault();
      this.navigate(this.strip(url.pathname) + url.search);
    } catch (err) {
      // Malformed URL; let the browser handle it.
    }
  }

  async _handle() {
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
    this._handle();
  }
}

function normalizeBase(base) {
  if (!base || base === '/') return '';
  return '/' + base.replace(/^\/+|\/+$/g, '');
}

function matchPattern(pattern, path) {
  const patternSegments = pattern.split('/').filter(Boolean);
  const pathSegments = path.split('/').filter(Boolean);
  if (patternSegments.length !== pathSegments.length) return null;

  const params = {};
  for (let i = 0; i < patternSegments.length; i += 1) {
    const expected = patternSegments[i];
    const actual = pathSegments[i];
    if (expected.startsWith(':')) {
      if (!actual) return null;
      params[expected.slice(1)] = decodeURIComponent(actual);
    } else if (expected !== actual) {
      return null;
    }
  }
  return params;
}