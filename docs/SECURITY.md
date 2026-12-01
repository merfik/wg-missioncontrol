# Security Model

## Trust Boundaries

1. **Browser ↔ Nginx**: only Nginx listens on TCP 80/443. It serves static files and proxies `/api/*`.
2. **Nginx ↔ API**: Unix socket `/run/wg-web/wg-web.sock`, `0660 wg-web:www-data`.
3. **API ↔ MariaDB**: Unix socket `/run/mysqld/mysqld.sock`, `unix_socket` auth, no DB password on disk.
4. **API ↔ Privileged helper**: unprivileged API calls `sudo -n /opt/wg-web/bin/wg-web-helper ...`; sudoers allows only that exact binary.

## Authentication & Sessions

- Admin and client users authenticate with local passwords.
- Passwords are hashed with Argon2id (libsodium).
- Successful login creates a DB-backed session and sets cookies:
  - `wg_session`: HttpOnly, session identifier.
  - `wg_csrf`: readable by frontend for CSRF header.
- State-changing API requests require `X-CSRF-Token`; mismatches return `419`.
- Unauthenticated API requests return `401` JSON; admin/client role mismatches return `403`.

## Process Hardening

`systemd/wg-web-api.service` runs as `wg-web:www-data` with:

- `RuntimeDirectory=wg-web`, mode `0750`
- `PrivateTmp=yes`
- `ProtectSystem=strict`
- `ProtectHome=yes`
- `ReadWritePaths=/run/wg-web`
- no Linux capabilities expected by `verify.sh`

## Database Hardening

`mariadb/99-wg-web-socket-only.cnf` enables `skip-networking`. The `wg-web` DB user is created with `IDENTIFIED VIA unix_socket` and granted privileges only on `wg_web.*`.

## Web Security Headers

Nginx sets CSP, `X-Content-Type-Options`, `X-Frame-Options`, and `Referrer-Policy`. HTML is served with revalidation; JS/CSS are revalidated to avoid stale module graphs. No CDN/runtime compiler dependencies are used.

## Secrets Policy

The repository/bundle must not contain:

- MariaDB dumps or live DB credentials;
- WireGuard private keys or live client configs;
- admin/client passwords, session tokens, CSRF tokens;
- TLS private keys.

`.gitignore` excludes common local secret/key patterns; verify before publishing.

## Operational Checks

Run after install/upgrade:

```bash
sudo ./verify.sh
sudo ss -ltnp | grep -E ':3306|:8080' || true
sudo ss -xlpn | grep wg-web
```

Review logs:

```bash
sudo journalctl -u wg-web-api -n 200 --no-pager
sudo tail -n 100 /var/log/nginx/error.log
```
