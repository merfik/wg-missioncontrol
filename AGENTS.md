# Agent Instructions

Self-hosted WireGuard management panel for Debian 13. A hardened C++20 API
serves a static HTML/CSS/JavaScript UI over a Unix domain socket; Nginx is the
only network-facing web component, and MariaDB is accessed over its local Unix
socket.

## Project Overview

- **Two entry points, one backend**: public client portal at `/` and `/login.html`, admin console at `/admin/` and `/admin/login.html`.
- **Local authentication**: admin password login, client self-registration/login, optional TOTP MFA, DB-backed role-scoped sessions, CSRF protection.
- **WireGuard management**: multiple interfaces, per-interface pools/keys/defaults, peer CRUD, BYOK, expiry/auto-expiry, route/DNS overrides, config/QR download.
- **Security-first**: API and MariaDB have no TCP listeners; API runs without Linux capabilities; privileged WireGuard operations go through a validated root helper with a tightly scoped sudoers rule.
- **No runtime frontend build**: deployed web assets are plain static files.

## Repository Layout

```
.
├── CMakeLists.txt
├── install.sh / uninstall.sh / tls.sh / verify.sh
├── schema*.sql
├── src/                                    # C++20 API (core + routes)
├── web/                                    # Static frontend (shells, core, components, views)
├── nginx/                                  # HTTP and TLS site templates
├── systemd/ / mariadb/ / helper/ / sudoers/
├── scripts/ (deploy, deploy-ui, backup, restore)
└── docs/                                   # Detailed documentation
```

## Build

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --parallel "$(nproc)"
```

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for package requirements and full instructions.

## Frontend Conventions (`web/`)

- No inline scripts/styles; CSP is `script-src 'self'; style-src 'self'`.
- Use `core/api.js` (`adminApi` / `clientApi`) for API calls; handles credentials, role-scoped CSRF, 419 retries.
- Use `core/dom.js` `html`/`raw` helpers; values are escaped by default.
- Views extend `View` base class; use `this.poll()` / `this.on()` for cleanup.
- No build/runtime dependencies; assets remain static.
- Register new views in `web/manifest.js`.

## Backend Conventions (`src/`)

- No TCP listeners for API or MariaDB.
- Prepared statements for all SQL.
- Never log passwords, session tokens, CSRF tokens, TOTP secrets, private keys, or preshared keys.
- Preserve role checks and CSRF behavior; admin and client sessions use separate cookie namespaces.
- Privileged operations go through `wg-web-helper`.
- Add endpoints by creating a route module under `src/routes/` (self-registers via `REGISTER_ROUTES`).

## Documentation

- [docs/INSTALL.md](docs/INSTALL.md) - detailed install/manual setup/TLS/upgrade.
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) - deployment layout, services, backups, restore, uninstall.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) - topology, module graph, request/auth flows.
- [docs/API.md](docs/API.md) - HTTP API reference.
- [docs/SECURITY.md](docs/SECURITY.md) - security controls and operational hardening.
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) - local build, code layout, contribution workflow.

When changing behavior, update relevant docs in `docs/` and the root `README.md`. Keep `VERSION` and API version strings accurate.