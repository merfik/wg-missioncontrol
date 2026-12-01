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

- `main.cpp` - startup, signal handling, monitoring loop.
- `core/router.*` - MHD Unix-socket server, routing, middleware, auth/CSRF enforcement.
- `core/context.*` - request/response helpers.
- `core/auth.*` - password hashing, sessions, CSRF.
- `core/db.*` - MariaDB access and prepared statements.
- `core/wg_helper.*` - validated privileged helper bridge.
- `core/qr.*` - QR generation.
- `routes/*.cpp` - self-registering route modules (`REGISTER_ROUTES`).

Add a backend endpoint by creating/adding a route module under `src/routes/`; CMake auto-discovers `src/*.cpp`.

### Frontend (`web/`)

- `index.html`, `login.html` - public/client portal entry points.
- `admin/index.html`, `admin/login.html` - admin entry points.
- `core/` - app boot, API client, router, poller, view loader, login/client controllers.
- `views/<name>/` - feature modules (`index.js`, optional `view.css`).
- `components/` - shared UI components.
- `css/tokens.css`, `css/shell.css` - design tokens and shell styles.
- `manifest.js` - view registry; add/remove/reorder views here.

## Frontend Conventions

- No inline scripts/styles; CSP is `script-src 'self'; style-src 'self'`.
- Use `core/api.js` for API calls; it handles credentials and CSRF.
- Avoid adding build/runtime dependencies. Deployed assets must remain static.
- Keep route/view IDs stable; update manifest and docs when adding views.

## Backend Conventions

- No TCP listeners for API or MariaDB.
- Use prepared statements for SQL.
- Never log passwords, session tokens, CSRF tokens, private keys, or preshared keys.
- Preserve role checks and CSRF behavior.
- Keep privileged operations behind `wg-web-helper`.

## Docs and Release Hygiene

When changing behavior, update relevant docs in `docs/` and the root `README.md`. Keep `VERSION` accurate. If you produce release artifacts, regenerate checksums and avoid including build outputs or secrets.
