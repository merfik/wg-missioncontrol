// Shared view helpers: versioned view CSS and manifest route generation.

export const ASSET_VERSION = '1.2.0-20261201c';

export function versioned(href) {
  const separator = href.includes('?') ? '&' : '?';
  return href + separator + 'v=' + ASSET_VERSION;
}

// Called by view.mount(); the returned function is called by view.unmount().
export function mountViewCss(href) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = versioned(href);
  link.dataset.viewStyle = 'true';
  document.head.appendChild(link);
  return () => link.remove();
}

// A view may declare aliases/extra paths via `routes`; otherwise its `path` is used.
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
