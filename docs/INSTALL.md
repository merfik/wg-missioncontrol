# Installation Guide

This guide covers installing wg-missioncontrol on Debian 13 (`trixie`). It supports fresh install and idempotent upgrades.

## 1. System Requirements

- Debian GNU/Linux 13 (trixie), systemd.
- sudo/root access.
- Network access to official Debian repositories.
- Ports: 80/tcp for HTTP (and ACME challenge if using TLS), 443/tcp for HTTPS optional, 51820/udp or your chosen WireGuard port.

The installer targets a host where Nginx and MariaDB may already be installed; it will install missing packages. It also requires root (or sudo) and refuses to run on other Debian releases.

## 2. Security/Design Constraints

- The C++ API listens only on `/run/wg-web/wg-web.sock`.
- MariaDB is configured socket-only (`skip-networking`) and accessed via `/run/mysqld/mysqld.sock`.
- The API runs as unprivileged user `wg-web` with no Linux capabilities.
- WireGuard data-plane changes are performed only by `/opt/wg-web/bin/wg-web-helper` through `/etc/sudoers.d/wg-web`.
- No npm/node build artifacts are deployed.

## 3. Scripted Install

```bash
git clone <your-repo-url> wg-missioncontrol
cd wg-missioncontrol
sudo ./install.sh
```

### Installer behavior

`install.sh` is idempotent. It:

- installs apt dependencies;
- creates/updates `wg-web` system user and directories;
- installs source to `/opt/wg-web/src` and `CMakeLists.txt` to `/opt/wg-web/CMakeLists.txt`;
- installs frontend to `/opt/wg-web/frontend` and publishes it to `/var/www/html/wg-web`;
- installs helper, scripts, docs, systemd units, Nginx site, sudoers rule;
- installs MariaDB socket-only config and applies all schemas (`schema.sql`, `schema_auth.sql`, `schema_features.sql`, `schema_ui.sql`);
- builds `wg-web-api`;
- sets admin password only when missing, unless `--set-password` is specified;
- enables and restarts services;
- waits for API health check.

Optional TOTP MFA can be enabled after login for the admin account and for
individual client accounts. Client self-registration can be disabled in Settings.

### Password handling

On a fresh DB, installer prompts for the initial admin password. Existing admin hash is preserved by default.

```bash
sudo ./install.sh --set-password
WG_ADMIN_PASSWORD='STRONG_PASSWORD' sudo ./install.sh --set-password
```

`WG_ADMIN_PASSWORD` is convenient for automation but can be visible to local process listings while the command runs; prefer interactive prompt on shared hosts.

## 4. Manual Install

### 4.1 Install packages

```bash
sudo apt update
sudo apt install -y --no-install-recommends \
  nginx mariadb-server build-essential cmake pkg-config \
  libmicrohttpd-dev libmariadb-dev libsodium-dev libqrencode-dev \
  wireguard-tools iproute2 sudo curl ca-certificates rsync
```

### 4.2 Service user and directories

```bash
sudo getent group www-data >/dev/null || sudo groupadd www-data
sudo id wg-web >/dev/null 2>&1 || sudo useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin wg-web
sudo install -d -o wg-web -g wg-web -m 0755 /opt/wg-web /opt/wg-web/bin /opt/wg-web/build
sudo install -d -o root -g root -m 0755 /opt/wg-web/docs /opt/wg-web/scripts /opt/wg-web/systemd
sudo install -d -o wg-web -g www-data -m 0750 /opt/wg-web/frontend /var/www/html/wg-web
```

### 4.3 Install application files

From the repository root:

```bash
sudo install -o wg-web -g wg-web -m 0640 CMakeLists.txt /opt/wg-web/CMakeLists.txt
sudo cp -a src/. /opt/wg-web/src/
sudo chown -R wg-web:wg-web /opt/wg-web/src
sudo find /opt/wg-web/src -type d -exec chmod 0750 {} +
sudo find /opt/wg-web/src -type f -exec chmod 0640 {} +

for f in schema.sql schema_auth.sql schema_features.sql schema_ui.sql; do
  sudo install -o root -g root -m 0644 "$f" "/opt/wg-web/$f"
done

sudo cp -a web/. /opt/wg-web/frontend/
sudo chown -R wg-web:www-data /opt/wg-web/frontend
sudo find /opt/wg-web/frontend -type d -exec chmod 0750 {} +
sudo find /opt/wg-web/frontend -type f -exec chmod 0640 {} +
sudo rsync -a --delete /opt/wg-web/frontend/ /var/www/html/wg-web/
sudo chown -R wg-web:www-data /var/www/html/wg-web

sudo install -o root -g root -m 0750 helper/wg-web-helper /opt/wg-web/bin/wg-web-helper
sudo install -o root -g root -m 0750 scripts/*.sh /opt/wg-web/scripts/
sudo install -o root -g root -m 0644 docs/*.md /opt/wg-web/docs/
sudo install -o root -g root -m 0644 systemd/wg-web-api.service systemd/wg-web-backup.service systemd/wg-web-backup.timer /etc/systemd/system/
sudo install -o root -g root -m 0644 nginx/wg-web /etc/nginx/sites-available/wg-web
sudo rm -f /etc/nginx/sites-enabled/default
sudo ln -sfn /etc/nginx/sites-available/wg-web /etc/nginx/sites-enabled/wg-web
sudo install -o root -g root -m 0440 sudoers/wg-web /etc/sudoers.d/wg-web
sudo visudo -cf /etc/sudoers.d/wg-web
```

### 4.4 Configure MariaDB (socket-only)

```bash
sudo install -o root -g root -m 0644 mariadb/99-wg-web-socket-only.cnf /etc/mysql/mariadb.conf.d/99-wg-web-socket-only.cnf
sudo systemctl enable --now mariadb
sudo systemctl restart mariadb

sudo mysql --protocol=socket --socket=/run/mysqld/mysqld.sock < /opt/wg-web/schema.sql
sudo mysql --protocol=socket --socket=/run/mysqld/mysqld.sock <<'SQL'
CREATE USER IF NOT EXISTS 'wg-web'@'localhost' IDENTIFIED VIA unix_socket;
GRANT ALL PRIVILEGES ON `wg_web`.* TO 'wg-web'@'localhost';
FLUSH PRIVILEGES;
SQL

sudo -u wg-web mysql --protocol=socket --socket=/run/mysqld/mysqld.sock wg_web < /opt/wg-web/schema_auth.sql
sudo -u wg-web mysql --protocol=socket --socket=/run/mysqld/mysqld.sock wg_web < /opt/wg-web/schema_features.sql
sudo -u wg-web mysql --protocol=socket --socket=/run/mysqld/mysqld.sock wg_web < /opt/wg-web/schema_ui.sql
```

Confirm MariaDB has no TCP listener:

```bash
sudo ss -ltnp | grep ':3306' || echo 'MariaDB has no TCP listener'
```

### 4.5 Build API

```bash
sudo cmake -S /opt/wg-web -B /opt/wg-web/build -DCMAKE_BUILD_TYPE=Release
sudo cmake --build /opt/wg-web/build --parallel "$(nproc)"
sudo install -o wg-web -g wg-web -m 0750 /opt/wg-web/build/wg-web-api /opt/wg-web/bin/wg-web-api
```

### 4.6 Set initial admin password

```bash
sudo -u wg-web /opt/wg-web/bin/wg-web-api --set-admin-password 'STRONG_PASSWORD'
```

### 4.7 Start services

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now nginx wg-web-api wg-web-backup.timer
sudo nginx -t && sudo systemctl reload nginx
```

### 4.8 Verify

```bash
sudo ./verify.sh
curl --unix-socket /run/wg-web/wg-web.sock http://localhost/api/health
```

## 5. HTTPS with Let's Encrypt

Prerequisites: DNS A/AAAA record points to host; ports 80 and 443 reachable.

```bash
sudo ./tls.sh vpn.example.com admin@example.com
```

The script stores the domain in `/etc/wg-web/tls-domain`. `install.sh` detects this marker and reapplies the TLS Nginx template during upgrades.

## 6. Upgrades

```bash
sudo /opt/wg-web/scripts/backup.sh
cd /path/to/wg-missioncontrol
git pull
sudo ./install.sh
sudo ./verify.sh
```

`install.sh` reapplies schemas idempotently, rebuilds the API and preserves the
admin password, client accounts and MFA enrollment. Use `--set-password` to
rotate the admin password during an upgrade.

## 7. Troubleshooting

| Symptom | Check |
|---|---|
| 502 from Nginx | `systemctl status wg-web-api`; socket `/run/wg-web/wg-web.sock` ownership/mode; `journalctl -u wg-web-api -n 100` |
| API won't start | build/install binary permissions, schema applied, MariaDB socket present |
| 401 on admin pages | login at `/admin/login.html`; check the role cookie (`wg_session_admin`); CSRF token meta present |
| 419 on writes | missing/invalid `X-CSRF-Token`; refresh session |
| MFA code rejected | check the client/server clock; codes are TOTP with a short tolerance window |
| Client registration disabled | enable "Allow public self-registration" in Settings, or create accounts under Access |
| DB connection errors | `systemctl status mariadb`; `/run/mysqld/mysqld.sock`; `unix_socket` user |
| WireGuard changes fail | sudoers rule, helper executable, `journalctl -u wg-web-api` |
| TLS reverted after install | ensure `/etc/wg-web/tls-domain` exists and cert files present; rerun `tls.sh` |
