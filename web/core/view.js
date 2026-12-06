// View contract shared by every admin view.
//
// A view module default-exports a descriptor built with `defineView`:
//   { id, label, path, routes?, roles?, nav?, footer?, icon?, title?, View }
// where View is a class extending View. The shell instantiates one View per
// navigation and calls mount()/unmount(); the base class handles template
// rendering, listener cleanup, and poller subscriptions so no view has to
// track its own disposal list.

import { poller } from './poller.js';
import { render, html } from './dom.js';
import { versioned } from './version.js';

export class View {
  constructor() {
    this.container = null;
    this.ctx = null;
    this._disposers = [];
    this._elements = new Map();
  }

  /** Full lifecycle entry point (called by the shell). */
  mount(container, ctx) {
    this.container = container;
    this.ctx = ctx || {};
    render(container, this.template());
    this.bind();
    this.load();
  }

  /** Full lifecycle teardown (called by the shell). */
  unmount() {
    for (const dispose of this._disposers) dispose();
    this._disposers = [];
    this._elements.clear();
    this.container = null;
  }

  /** Override: return an html`` template (or DOM node) for the view body. */
  template() {
    return html`<div class="empty"><div class="empty-title">Not implemented</div></div>`;
  }

  /** Override: attach event listeners (use this.on for auto-cleanup). */
  bind() {}

  /** Override: start initial data loading / polling subscriptions. */
  load() {}

  // ------------------------------------------------------------- view helpers

  /** Cached querySelector against the view container. */
  el(selector) {
    if (!this._elements.has(selector)) {
      this._elements.set(selector, this.container.querySelector(selector));
    }
    return this._elements.get(selector);
  }

  /** Listener registration that is removed automatically on unmount. */
  on(target, type, handler, options) {
    target.addEventListener(type, handler, options);
    this._disposers.push(() => target.removeEventListener(type, handler, options));
  }

  /** Delegated listener: fires when `selector` inside the container matches. */
  delegate(type, selector, handler) {
    this.on(this.container, type, (event) => {
      const match = event.target.closest(selector);
      if (match && this.container.contains(match)) handler(event, match);
    });
  }

  /** Poller subscription scoped to this view's lifetime. */
  poll(key, callback, intervalMs = 15000) {
    this._disposers.push(poller.subscribe(key, callback, intervalMs));
  }

  /** Replace a region inside the view (keeps listeners alive). */
  setBody(selector, content) {
    const target = typeof selector === 'string' ? this.el(selector) : selector;
    render(target, content);
    this._elements.clear();
    return target;
  }

  /** Replace the whole view body and drop cached element lookups. */
  setShell(content) {
    render(this.container, content);
    this._elements.clear();
    return this.container;
  }

  /** Router navigation helper that tolerates a missing router in ctx. */
  navigate(path, options) {
    if (this.ctx.router) this.ctx.router.navigate(path, options);
    else window.location.assign(path);
  }

  /** href() helper for links rendered inside templates. */
  href(path) {
    return this.ctx.router ? this.ctx.router.href(path) : path;
  }

  showError(message) {
    if (this.ctx.notify) this.ctx.notify.error(message);
    else console.error(message);
  }

  showSuccess(message) {
    if (this.ctx.notify) this.ctx.notify.success(message);
  }
}

/** Wraps a View class into the module descriptor the shell consumes. */
export function defineView({
  id,
  label,
  path,
  title,
  routes,
  roles,
  nav,
  footer,
  icon,
  View: ViewClass,
}) {
  return {
    id,
    label,
    title: title || label,
    path,
    routes,
    roles,
    nav,
    footer,
    icon,
    mount(container, ctx) {
      const instance = new ViewClass();
      instance.mount(container, ctx);
      return instance;
    },
  };
}

/** Expands view descriptors (which may declare extra paths) into routes. */
export function buildRoutes(views) {
  const routes = [];
  for (const view of views) {
    const declarations = view.routes || [{ path: view.path, title: view.title, nav: view.nav }];
    for (const declaration of declarations) {
      routes.push({
        pattern: declaration.path,
        title: declaration.title || view.title || view.label,
        nav: declaration.nav === undefined ? view.nav : declaration.nav,
        roles: declaration.roles || view.roles || [],
        view,
      });
    }
  }
  return routes;
}

/** Re-export so views can version asset URLs without importing two modules. */
export { versioned };