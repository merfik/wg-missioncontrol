# Documentation

## Overview

- [../README.md](../README.md) - project overview, quick install, operations summary.
- [INSTALL.md](INSTALL.md) - detailed scripted and manual installation.
- [DEPLOYMENT.md](DEPLOYMENT.md) - deployment layout, upgrades, backup/restore, uninstall.
- [ARCHITECTURE.md](ARCHITECTURE.md) - topology, module graph, request/auth flows.
- [API.md](API.md) - HTTP API reference.
- [SECURITY.md](SECURITY.md) - security model and hardening checklist.
- [DEVELOPMENT.md](DEVELOPMENT.md) - build, code layout, and contribution notes.

Current release: `VERSION` reports UI/bundle `1.2.0` and API `1.1.0`.

## Default Entry Points

| Path | Purpose |
|---|---|
| `/` | Public/client portal |
| `/login.html` | Client sign-in/registration (including MFA step) |
| `/admin/` | Admin console |
| `/admin/login.html` | Admin sign-in (including MFA step) |
| `/api/*` | JSON API proxied to Unix socket |

`/client.html` and `/admin` redirect to `/` and `/admin/` respectively.

## Authentication Surface

| Role | Session cookie | CSRF cookie | Login guard |
|---|---|---|---|
| Admin | `wg_session_admin` (HttpOnly) | `wg_csrf_admin` | `/api/auth/me` |
| Client | `wg_session_client` (HttpOnly) | `wg_csrf_client` | `/api/client-auth/me` |

Admin and client sessions use separate cookie names, so one browser can hold
both at once. "Remember me" adds a readable `wg_remember` token that extends the
session to 30 days; otherwise sessions expire after 8 hours.

Optional TOTP MFA is supported for both roles. A login with MFA enabled returns
`{"mfa_required":true,"mfa_token":"..."}`; the client then posts the six-digit
code to the matching `/api/*/mfa/confirm` endpoint to establish the session.

## Runtime Paths

| Path | Purpose |
|---|---|
| `/opt/wg-web` | Application install root |
| `/opt/wg-web/bin/wg-web-api` | API binary |
| `/opt/wg-web/bin/wg-web-helper` | Privileged WireGuard helper |
| `/var/www/html/wg-web` | Published static web root |
| `/run/wg-web/wg-web.sock` | API Unix socket |
| `/run/mysqld/mysqld.sock` | MariaDB Unix socket |

## License

AGPLv3; see [../LICENSE](../LICENSE).
