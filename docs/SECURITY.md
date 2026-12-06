# Security Model

## Trust Boundaries

1. **Browser ↔ Nginx**: only Nginx listens on TCP 80/443. It serves static files and proxies `/api/*`.
2. **Nginx ↔ API**: Unix socket `/run/wg-web/wg-web.sock`, `0660 wg-web:www-data`.
3. **API ↔ MariaDB**: Unix socket `/run/mysqld/mysqld.sock`, `unix_socket` auth, no DB password on disk.
4. **API ↔ Privileged helper**: unprivileged API calls `sudo -n /opt/wg-web/bin/wg-web-helper ...`; sudoers allows only that exact binary.

## Authentication & Sessions

- Admin and client users authenticate with local passwords.
- Passwords are hashed with Argon2id (libsodium). New passwords must include at least 8 characters with lower, upper and digit characters.
- Successful login creates a DB-backed session and sets role-scoped cookies:
  - `wg_session_admin` / `wg_session_client`: HttpOnly, `SameSite=Strict`, 8-hour default lifetime.
  - `wg_csrf_admin` / `wg_csrf_client`: readable by the frontend for the CSRF header.
  - `wg_remember`: readable remember-me token; when present the session lasts 30 days.
- The separate namespaces mean an admin session and a client session can coexist in one browser.
- State-changing API requests require `X-CSRF-Token`; mismatches return `419`.
- Unauthenticated API requests return `401` JSON; admin/client role mismatches return `403`; ownership violations return `404` for client self-service.
- Login is rate-limited per client address (15-minute window) and client accounts lock after repeated failed attempts; admins can unlock or revoke sessions.
- Optional TOTP MFA is available for both roles. Enrollment stores a pending secret, then verifies a six-digit code before enabling. MFA logins use a single-use, 5-minute pending token before the session is issued.
- Self-registration can be disabled via settings. When enabled, registration creates an account plus a server-keyed, 48-hour auto-expiring peer; admins can extend or clear the auto-expiry.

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

The database stores password hashes, TOTP secrets, session/remember tokens
(hashed) and audit records. Database dumps and backups are sensitive; backup
archives are mode `0600` and should be protected accordingly.

## Web Security Headers

Nginx sets a self-only CSP (`default-src 'self'; img-src 'self' data:;
script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none';
base-uri 'self'`), `X-Content-Type-Options`, `X-Frame-Options` and
`Referrer-Policy`. HTML is served with revalidation; JS/CSS are revalidated to
avoid stale module graphs. No CDN/runtime compiler dependencies are used.

## Secrets Policy

The repository/bundle must not contain:

- MariaDB dumps or live DB credentials;
- WireGuard private keys or live client configs;
- admin/client passwords, MFA secrets, session tokens, CSRF tokens;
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
