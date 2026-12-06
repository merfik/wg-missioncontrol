# wg-missioncontrol

Self-hosted WireGuard management panel for Debian 13. A hardened C++20 API serves a static HTML/CSS/JavaScript UI over a Unix domain socket. Nginx is the only network-facing web component; MariaDB is accessed over its local Unix socket.

Current release: bundle/UI `1.2.0`, API `1.1.0`.

## Features

- **Two entry points, one backend** — public client portal at `/` and `/login.html`; admin console at `/admin/` and `/admin/login.html`.
- **Local authentication** — admin password login, client self-registration/login, optional TOTP MFA for both roles, optional remember-me sessions, DB-backed role-scoped sessions (`wg_session_admin`/`wg_csrf_admin` and `wg_session_client`/`wg_csrf_client`), CSRF protection on state-changing requests.
- **WireGuard management** — multiple interfaces, per-interface pools/keys/defaults, peer create/enable/disable/delete/extend, BYOK (device-generated public key) peers, expiry plus auto-expiry, route/DNS overrides, server `wgX.conf` and per-peer config/QR download.
- **Client self-service** — registered clients see only their own devices, register BYOK devices, and download configs/QR codes; self-registration auto-provisions a 48-hour peer that an admin can extend.
- **Operations visibility** — overview, live traffic, metrics, alerts, audit log, client-account management, import/export of peer metadata.
- **Security-first deployment** — API and MariaDB have no TCP listeners; API runs without Linux capabilities; WireGuard changes go through a validated root helper with a tightly scoped sudoers rule.
- **No runtime frontend build** — deployed web assets are plain static files (`text/html`, `text/css`, `application/javascript`, SVG).

## Repository Layout

```
.
├── CMakeLists.txt              # C++20 build (hardening flags, route auto-discovery)
├── install.sh                  # Idempotent install/upgrade
├── uninstall.sh                # Conservative removal / optional purge
├── tls.sh                      # Optional Let's Encrypt HTTPS
├── verify.sh                   # Post-install checks
├── LICENSE                     # AGPLv3
├── schema*.sql                 # Core/auth/features/UI schemas
├── src/                        # API source (core + self-registering routes)
├── web/                        # Static frontend (shells, core modules, components, views)
├── nginx/                      # HTTP and TLS site templates
├── systemd/                    # API and backup units
├── mariadb/                    # Socket-only MariaDB config
├── helper/wg-web-helper        # Validated privileged WireGuard helper
├── sudoers/wg-web              # Exact helper sudo rule
├── scripts/                    # deploy, deploy-ui, backup, restore
└── docs/                       # Detailed documentation
```

## Requirements

- Debian GNU/Linux 13 (`trixie`) with `systemd`.
- Root/sudo access.
- Official Debian packages only (installed by `install.sh`): Nginx, MariaDB, build tools, libmicrohttpd, libmariadb, libsodium, libqrencode, WireGuard tools.
- For HTTPS: public DNS pointing at the host, TCP 80 reachable for ACME HTTP-01, TCP 443 forwarded to the host.

## Quick Install

```bash
git clone <your-repo-url> wg-missioncontrol
cd wg-missioncontrol
sudo ./install.sh
sudo ./verify.sh
```

What `install.sh` does:

1. Installs required Debian packages.
2. Creates the `wg-web` service user and deployment directories.
3. Installs source, frontend, helper, scripts, systemd units, Nginx site, and MariaDB socket-only config.
4. Initializes/applies schemas idempotently.
5. Builds the C++20 API with hardening flags.
6. Prompts for the initial admin password only when no admin hash exists; preserves existing admin credentials unless `--set-password` is used.
7. Starts/enables services and waits for `/api/health`.

Useful installer options:

```bash
sudo ./install.sh --set-password              # rotate/create admin password
WG_ADMIN_PASSWORD='...' sudo ./install.sh --set-password
```

After install, open:

| URL | Purpose |
|-----|---------|
| `http://<host>/` | Client portal |
| `http://<host>/login.html` | Client sign-in/registration |
| `http://<host>/admin/` | Admin console |
| `http://<host>/admin/login.html` | Admin sign-in |

## Manual Installation

The full manual procedure is in [docs/INSTALL.md](docs/INSTALL.md). Summary:

1. **Install packages** with `apt` from official trixie repos.
2. **Create service account/directories**: `wg-web` user; `/opt/wg-web`, `/var/www/html/wg-web`, runtime dir managed by systemd.
3. **Install files**: source to `/opt/wg-web/src`, CMakeLists to `/opt/wg-web/CMakeLists.txt`, frontend to `/opt/wg-web/frontend` and `/var/www/html/wg-web`, helper/scripts/docs/systemd/nginx/sudoers to their system locations.
4. **Configure MariaDB socket-only**: install `mariadb/99-wg-web-socket-only.cnf`, restart MariaDB, create DB/user with `unix_socket` auth, apply schemas in order: `schema.sql`, `schema_auth.sql`, `schema_features.sql`, `schema_ui.sql`.
5. **Build API**:
   ```bash
   cmake -S /opt/wg-web -B /opt/wg-web/build -DCMAKE_BUILD_TYPE=Release
   cmake --build /opt/wg-web/build --parallel "$(nproc)"
   sudo install -o wg-web -g wg-web -m 0750 /opt/wg-web/build/wg-web-api /opt/wg-web/bin/wg-web-api
   ```
6. **Set admin password**:
   ```bash
   sudo -u wg-web /opt/wg-web/bin/wg-web-api --set-admin-password 'STRONG_PASSWORD'
   ```
7. **Enable services**: `wg-web-api`, `nginx`, `wg-web-backup.timer`.
8. **Verify** with `sudo ./verify.sh`.

## HTTPS (Optional)

```bash
sudo ./tls.sh your.domain.example admin@example.com
```

`tls.sh` obtains/renews a Let's Encrypt certificate, installs the TLS Nginx template, and writes `/etc/wg-web/tls-domain` so future `install.sh` runs reapply TLS instead of reverting to plain HTTP.

## Operations

### Update / Upgrade

```bash
sudo /opt/wg-web/scripts/backup.sh   # recommended before upgrade
git pull                              # or extract new release bundle
sudo ./install.sh
sudo ./verify.sh
```

`install.sh` preserves existing admin credentials unless `--set-password` is passed. It reapplies schemas idempotently and rebuilds the API.

### UI-only Deploy

For static frontend changes already staged in `/opt/wg-web/frontend`:

```bash
sudo /opt/wg-web/scripts/deploy-ui.sh
```

### Full Deploy

For backend/source changes installed under `/opt/wg-web`:

```bash
sudo /opt/wg-web/scripts/deploy.sh
```

### Backup / Restore

```bash
sudo /opt/wg-web/scripts/backup.sh
sudo /opt/wg-web/scripts/restore.sh /var/backups/wg-web/wg-web-YYYYMMDD-HHMMSS.tar.gz   # dry run
sudo /opt/wg-web/scripts/restore.sh /var/backups/wg-web/wg-web-YYYYMMDD-HHMMSS.tar.gz --apply   # restore
```

Backups are stored as mode `0600` archives in `/var/backups/wg-web` and pruned after 14 days by default. They include DB dump, schemas, source, CMake file, API binary/helper, docs, Nginx site, systemd units, and web root.

### Uninstall

```bash
sudo ./uninstall.sh --dry-run
sudo ./uninstall.sh --yes                  # conservative removal
sudo ./uninstall.sh --yes --purge --remove-wireguard
```

Default uninstall keeps the MariaDB database, DB user, backups, and WireGuard interfaces. `--purge` removes DB/user; `--remove-wireguard` brings down app-managed interfaces; `--no-backup` skips the automatic pre-removal backup.

## Verification

```bash
sudo ./verify.sh
```

Checks include service state, Nginx config, socket permissions, no MariaDB/API TCP listeners, TLS marker/cert when present, schema presence, helper commands, UI entry points, CSP/static headers expectations, backend modular router markers, zero API capabilities, API auth/CSRF behavior, and absence of npm/OAuth artifacts in active deployment paths.

## Security Model

| Control | Implementation |
|---------|----------------|
| No TCP API/DB listeners | API listens on `/run/wg-web/wg-web.sock`; MariaDB uses `/run/mysqld/mysqld.sock` with `skip-networking`. |
| No DB password on disk | MariaDB `wg-web` user authenticates via `unix_socket`. |
| Least privilege | API runs as `wg-web`, no Linux capabilities. Privileged WireGuard operations performed only by `/opt/wg-web/bin/wg-web-helper` through an exact sudoers rule. |
| Auth/CSRF | Argon2id password hashes, role-scoped DB-backed sessions (8 hours, or 30 days with remember-me), HttpOnly session cookies, optional TOTP MFA, CSRF tokens required for state-changing requests. |
| No secrets in repo | No DB dumps, private keys, passwords, MFA secrets, or session tokens. |

See [docs/SECURITY.md](docs/SECURITY.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Documentation

| Document | Contents |
|----------|----------|
| [docs/README.md](docs/README.md) | Documentation index, entry points, authentication surface, runtime paths |
| [docs/INSTALL.md](docs/INSTALL.md) | Detailed install/manual setup/TLS/upgrade |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Deployment layout, services, backups, restore, uninstall |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Topology, module graph, request/auth flows |
| [docs/API.md](docs/API.md) | HTTP API reference |
| [docs/SECURITY.md](docs/SECURITY.md) | Security controls and operational hardening |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Local build, code layout, contribution workflow |

## License

This project is licensed under the GNU Affero General Public License v3.0 — see [LICENSE](LICENSE).
