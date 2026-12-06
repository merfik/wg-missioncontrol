# Development Guide

## Build

Requirements on Debian 13:

```bash
sudo apt install -y build-essential cmake pkg-config libmicrohttpd-dev libmariadb-dev libsodium-dev libqrencode-dev
```

Build:

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --parallel "$(nproc)"
```

The build uses hardening flags defined in `CMakeLists.txt` and treats format-security issues as errors. Keep builds warning-clean.

## Code Layout

### Backend (`src/`)

- `main.cpp` - startup, signal handling, monitoring loop (expiry, metrics/audit pruning).
- `core/router.*` - MHD Unix-socket server, routing, middleware, role/CSRF enforcement.
- `core/context.*` - request/response helpers.
- `core/auth.*` - Argon2id password hashing, sessions, CSRF, remember-me, TOTP MFA.
- `core/db.*` - MariaDB access and prepared statements.
- `core/wg_helper.*` - validated privileged helper bridge.
- `core/qr.*` - QR generation.
- `routes/*.cpp` - self-registering route modules (`REGISTER_ROUTES`): auth, clients, client_self, config, features, health, live, qr, settings, transfer, users.

Add a backend endpoint by creating/adding a route module under `src/routes/`; CMake auto-discovers `src/*.cpp`.

### Frontend (`web/`)

- `index.html`, `login.html` - public/client portal entry points.
- `admin/index.html`, `admin/login.html` - admin entry points.
- `core/` - shared runtime:
  - `app.js` (admin bootstrap), `portal.js` (client portal), `auth-page.js` (both login pages);
  - `api.js` (role-scoped `adminApi`/`clientApi`, CSRF/419 handling), `router.js`, `poller.js`, `view.js` (view base class);
  - `dom.js` (escaping + `html` templates), `format.js` (formatting helpers), `store.js` (reactive app state), `version.js` (asset version stamp), `theme-init.js`.
  - `client.js`, `login.js`, `admin-login.js` are compatibility entry points that import `portal.js`/`auth-page.js`.
- `components/` - shared UI primitives: `chart.js`, `config-drawer.js`, `drawer.js`, `form.js`, `icons.js`, `table.js`, `toast.js`.
- `views/<name>/index.js` - self-contained feature modules (no per-view CSS).
- `css/tokens.css`, `css/base.css`, `css/components.css`, `css/shell.css` - design tokens, primitives, shared components and shell styles.
- `manifest.js` - view registry; add/remove/reorder views here.

## Frontend Conventions

- No inline scripts/styles; CSP is `script-src 'self'; style-src 'self'`.
- Use `core/api.js` (`adminApi` for the console, `clientApi` for the portal and client auth pages) for API calls; it handles credentials, role-scoped CSRF and 419 retries.
- Use `core/dom.js` `html`/`raw` helpers for rendering; values are escaped by default.
- Views extend the `View` base class and use `this.poll()` / `this.on()` so timers and listeners are cleaned up on unmount.
- Avoid adding build/runtime dependencies. Deployed assets must remain static.
- Keep route/view IDs stable; update `manifest.js` and docs when adding views.
- When bumping the release, keep `VERSION`, `core/version.js` (`ASSET_VERSION`) and the `?v=` query strings in the HTML shells in sync.

## Backend Conventions

- No TCP listeners for API or MariaDB.
- Use prepared statements for SQL.
- Never log passwords, session tokens, CSRF tokens, TOTP secrets, private keys, or preshared keys.
- Preserve role checks and CSRF behavior. Admin and client sessions use separate cookie namespaces.
- Keep privileged operations behind `wg-web-helper`.

## Docs and Release Hygiene

When changing behavior, update relevant docs in `docs/` and the root `README.md`. Keep `VERSION` and the API version strings (`/api/health`, `/api/public-config`, exports) accurate. If you produce release artifacts, regenerate checksums and avoid including build outputs or secrets.
