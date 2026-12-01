# Documentation

## Overview

- [../README.md](../README.md) - project overview, quick install, operations summary.
- [INSTALL.md](INSTALL.md) - detailed scripted and manual installation.
- [DEPLOYMENT.md](DEPLOYMENT.md) - deployment layout, upgrades, backup/restore, uninstall.
- [ARCHITECTURE.md](ARCHITECTURE.md) - topology and internal flow diagrams.
- [API.md](API.md) - HTTP API reference.
- [SECURITY.md](SECURITY.md) - security model and hardening checklist.
- [DEVELOPMENT.md](DEVELOPMENT.md) - build, code layout, and contribution notes.

## Default Entry Points

| Path | Purpose |
|---|---|
| `/` | Public/client portal |
| `/login.html` | Client sign-in/registration |
| `/admin/` | Admin console |
| `/admin/login.html` | Admin sign-in |
| `/api/*` | JSON API proxied to Unix socket |

## Runtime Paths

| Path | Purpose |
|---|---|
| `/opt/wg-web` | Application install root |
| `/opt/wg-web/bin/wg-web-api` | API binary |
| `/opt/wg-web/bin/wg-web-helper` | Privileged WireGuard helper |
| `/var/www/html/wg-web` | Published static web root |
| `/run/wg-web/wg-web.sock` | API Unix socket |
| `/run/mysqld/mysqld.sock` | MariaDB Unix socket |
