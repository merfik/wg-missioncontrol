# Deployment & Operations

## Deployment Topology

- **Nginx**: serves static files from `/var/www/html/wg-web` and proxies `/api/*` to `unix:/run/wg-web/wg-web.sock`.
- **wg-web-api**: C++20 binary at `/opt/wg-web/bin/wg-web-api`, runs as `wg-web:www-data` with no Linux capabilities.
- **MariaDB**: local Unix socket only, `wg-web` DB user uses `unix_socket` plugin.
- **wg-web-helper**: validated helper invoked via sudo for privileged WireGuard operations. It exposes the `sync`, `down`, `stats` and `status` commands.
- **Sessions/MFA**: DB-backed admin and client sessions are stored in MariaDB with separate cookie namespaces (`wg_session_admin`, `wg_session_client`). TOTP secrets live in `admin_credentials` / `client_users`.

See [ARCHITECTURE.md](ARCHITECTURE.md) for diagrams.

## Installed Paths

| Path | Purpose |
|---|---|
| `/opt/wg-web/src` | API source |
| `/opt/wg-web/CMakeLists.txt` | Build definition |
| `/opt/wg-web/build` | CMake build tree |
| `/opt/wg-web/bin/wg-web-api` | API binary |
| `/opt/wg-web/bin/wg-web-helper` | Privileged helper |
| `/opt/wg-web/frontend` | Staged frontend source |
| `/opt/wg-web/schema*.sql` | DB schemas/migrations |
| `/opt/wg-web/scripts` | Operational scripts |
| `/opt/wg-web/docs` | Installed documentation |
| `/var/www/html/wg-web` | Published web root |
| `/run/wg-web/wg-web.sock` | API Unix socket (RuntimeDirectory) |
| `/etc/nginx/sites-available/wg-web` | Nginx site |
| `/etc/systemd/system/wg-web-api.service` | API unit |
| `/etc/systemd/system/wg-web-backup.{service,timer}` | Backup units |
| `/etc/sudoers.d/wg-web` | Helper sudo rule |
| `/var/backups/wg-web` | Backup archives |

## Systemd Services

```bash
sudo systemctl status wg-web-api
sudo systemctl status wg-web-backup.timer
sudo journalctl -u wg-web-api -f
```

The API service uses hardening options: `PrivateTmp`, `ProtectSystem=strict`,
`ProtectHome`, `ReadWritePaths=/run/wg-web`. RuntimeDirectory creates
`/run/wg-web` with mode 0750.

## UI-Only Deploy

Use when changing files under `web/` only:

```bash
# stage source
sudo rsync -a --delete web/ /opt/wg-web/frontend/
sudo /opt/wg-web/scripts/deploy-ui.sh
```

`deploy-ui.sh` backs up the previous web root under `/var/www/html/wg-web-ui-backups/` and keeps the last 5 backups.

## Full Deploy

Use when changing C++ code, CMake, schemas, or service logic:

```bash
sudo /opt/wg-web/scripts/deploy.sh
```

`deploy.sh` builds, installs the binary, restarts `wg-web-api`, reloads Nginx, and smoke-tests `/api/health` over the Unix socket.

## Backups

Automatic: `wg-web-backup.timer` runs daily at 02:15 local time. Manual:

```bash
sudo /opt/wg-web/scripts/backup.sh
```

Backups include:
- MariaDB dump (`mysqldump --single-transaction --routines --triggers`)
- schemas and CMakeLists
- API binary, helper, source, docs
- Nginx site and systemd units
- published web root

Archives are `root:root` mode `0600` and older than 14 days are pruned. The DB
dump contains password hashes, TOTP secrets and live session rows, so archives
must be treated as sensitive material.

## Restore

Dry run first:

```bash
sudo /opt/wg-web/scripts/restore.sh /var/backups/wg-web/wg-web-YYYYMMDD-HHMMSS.tar.gz
```

Apply restore:

```bash
sudo /opt/wg-web/scripts/restore.sh /var/backups/wg-web/wg-web-YYYYMMDD-HHMMSS.tar.gz --apply
```

Restore stops the API, imports DB dump, restores files, reloads systemd/Nginx, restarts API, and checks health.

## TLS / HTTPS

```bash
sudo ./tls.sh vpn.example.com admin@example.com
```

Certificates are managed by certbot. A deploy hook reloads Nginx on renewal. The domain marker at `/etc/wg-web/tls-domain` makes upgrades TLS-aware.

## Uninstall

```bash
sudo ./uninstall.sh --dry-run
sudo ./uninstall.sh --yes
```

Conservative default keeps DB, DB user, backups, logs, and WireGuard interfaces. Use `--purge` for DB/user removal and `--remove-wireguard` to bring down interfaces listed in `/run/wg-web/*.conf`. Use `--no-backup` to skip the automatic pre-removal backup.
