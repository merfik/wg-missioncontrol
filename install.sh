#!/usr/bin/env bash
# Install/refresh the local-auth wg-missioncontrol stack on Debian 13.
# No live secrets are read from or written to the package directory.
set -euo pipefail

PKG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOCKET=/run/mysqld/mysqld.sock
SET_PASSWORD=0

usage() {
    cat <<'EOF'
Usage: sudo ./install.sh [--set-password]

  --set-password   Force rotation of the admin password even if one is already
                   stored. Without it, an existing admin hash is preserved.

Environment:
  WG_ADMIN_PASSWORD  Non-interactive admin password for first install or
                     --set-password. Prefer the interactive prompt.
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --set-password) SET_PASSWORD=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *) echo "ERROR: unknown argument: $1" >&2; usage >&2; exit 2 ;;
    esac
done

if [[ ${EUID:-$(id -u)} -ne 0 ]]; then
    echo "ERROR: run this installer with sudo or as root." >&2
    exit 1
fi

if [[ ! -r /etc/os-release ]] || ! grep -Eq 'VERSION_CODENAME=trixie|VERSION_ID="?13"?' /etc/os-release; then
    echo "ERROR: this bundle targets Debian 13 (trixie)." >&2
    exit 1
fi

log() { printf '[wg-web] %s\n' "$*"; }
fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

log "Installing Debian packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends \
    nginx mariadb-server build-essential cmake pkg-config \
    libmicrohttpd-dev libmariadb-dev libsodium-dev libqrencode-dev \
    wireguard-tools iproute2 sudo curl ca-certificates rsync

log "Creating service account and directories"
getent group www-data >/dev/null || groupadd www-data
if ! id wg-web >/dev/null 2>&1; then
    useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin wg-web
fi
install -d -o wg-web -g wg-web -m 0755 /opt/wg-web /opt/wg-web/bin /opt/wg-web/build
install -d -o root   -g root   -m 0755 /opt/wg-web/docs /opt/wg-web/scripts /opt/wg-web/systemd
install -d -o wg-web -g www-data -m 0750 /opt/wg-web/frontend /var/www/html/wg-web

log "Installing backend source and schemas"
install -o wg-web -g wg-web -m 0640 "$PKG_DIR/CMakeLists.txt" /opt/wg-web/CMakeLists.txt
cp -a "$PKG_DIR/src/." /opt/wg-web/src/
chown -R wg-web:wg-web /opt/wg-web/src
find /opt/wg-web/src -type d -exec chmod 0750 {} +
find /opt/wg-web/src -type f -exec chmod 0640 {} +
install -o wg-web -g wg-web -m 0640 "$PKG_DIR/schema.sql" /opt/wg-web/schema.sql
install -o root   -g root   -m 0644 "$PKG_DIR/schema_auth.sql" /opt/wg-web/schema_auth.sql
install -o root   -g root   -m 0644 "$PKG_DIR/schema_features.sql" /opt/wg-web/schema_features.sql
install -o root   -g root   -m 0644 "$PKG_DIR/schema_ui.sql" /opt/wg-web/schema_ui.sql

log "Installing frontend source and published UI"
cp -a "$PKG_DIR/web/." /opt/wg-web/frontend/
chown -R wg-web:www-data /opt/wg-web/frontend
find /opt/wg-web/frontend -type d -exec chmod 0750 {} +
find /opt/wg-web/frontend -type f -exec chmod 0640 {} +
rsync -a --delete /opt/wg-web/frontend/ /var/www/html/wg-web/
chown -R wg-web:www-data /var/www/html/wg-web
find /var/www/html/wg-web -type d -exec chmod 0750 {} +
find /var/www/html/wg-web -type f -exec chmod 0640 {} +

log "Installing helper, scripts, docs and service files"
install -o root -g root -m 0750 "$PKG_DIR/helper/wg-web-helper" /opt/wg-web/bin/wg-web-helper
install -o root -g root -m 0750 \
    "$PKG_DIR/scripts/deploy.sh" \
    "$PKG_DIR/scripts/deploy-ui.sh" \
    "$PKG_DIR/scripts/backup.sh" \
    "$PKG_DIR/scripts/restore.sh" \
    /opt/wg-web/scripts/
install -d -o root -g root -m 0755 /opt/wg-web/docs
cp -a "$PKG_DIR/docs/." /opt/wg-web/docs/
chown -R root:root /opt/wg-web/docs
find /opt/wg-web/docs -type d -exec chmod 0755 {} +
find /opt/wg-web/docs -type f -exec chmod 0644 {} +
install -o root -g root -m 0644 \
    "$PKG_DIR/systemd/wg-web-api.service" \
    "$PKG_DIR/systemd/wg-web-backup.service" \
    "$PKG_DIR/systemd/wg-web-backup.timer" \
    /etc/systemd/system/
install -o root -g root -m 0644 "$PKG_DIR/nginx/wg-web" /etc/nginx/sites-available/wg-web

# Reapply TLS if tls.sh previously recorded a domain and its certificate exists.
# install.sh must not silently undo a working Let's Encrypt configuration.
if [[ -s /etc/wg-web/tls-domain ]]; then
    tls_domain="$(tr -d '\r\n' < /etc/wg-web/tls-domain)"
    if [[ "$tls_domain" =~ ^[A-Za-z0-9.-]+$ ]] \
       && [[ -f "/etc/letsencrypt/live/$tls_domain/fullchain.pem" ]]; then
        tls_tmp="$(mktemp)"
        sed "s/__DOMAIN__/$tls_domain/g" "$PKG_DIR/nginx/wg-web-tls" > "$tls_tmp"
        install -o root -g root -m 0644 "$tls_tmp" /etc/nginx/sites-available/wg-web
        rm -f "$tls_tmp"
        log "Reapplied TLS site for $tls_domain"
    else
        log "TLS marker found but certificate missing/invalid; leaving plain HTTP site"
    fi
fi

# The Debian default site would otherwise win on port 80 and serve /404s.
rm -f /etc/nginx/sites-enabled/default
ln -sfn /etc/nginx/sites-available/wg-web /etc/nginx/sites-enabled/wg-web

install -o root -g root -m 0440 "$PKG_DIR/sudoers/wg-web" /etc/sudoers.d/wg-web
visudo -cf /etc/sudoers.d/wg-web >/dev/null

log "Initializing MariaDB over its Unix socket only"
install -o root -g root -m 0644 \
    "$PKG_DIR/mariadb/99-wg-web-socket-only.cnf" \
    /etc/mysql/mariadb.conf.d/99-wg-web-socket-only.cnf
systemctl enable --now mariadb
systemctl restart mariadb
mysql --protocol=socket --socket="$SOCKET" < /opt/wg-web/schema.sql
mysql --protocol=socket --socket="$SOCKET" <<'SQL'
CREATE USER IF NOT EXISTS 'wg-web'@'localhost' IDENTIFIED VIA unix_socket;
GRANT ALL PRIVILEGES ON `wg_web`.* TO 'wg-web'@'localhost';
FLUSH PRIVILEGES;
SQL
runuser -u wg-web -- mysql --protocol=socket --socket="$SOCKET" wg_web \
    < /opt/wg-web/schema_auth.sql
# Idempotent migration: interfaces, expiry, metrics and alerts.
runuser -u wg-web -- mysql --protocol=socket --socket="$SOCKET" wg_web \
    < /opt/wg-web/schema_features.sql
# Idempotent migration: client-account management and audit log.
runuser -u wg-web -- mysql --protocol=socket --socket="$SOCKET" wg_web \
    < /opt/wg-web/schema_ui.sql

# Check for existing WireGuard interface and prompt to keep/remove.
configured_iface="$(runuser -u wg-web -- mysql --protocol=socket --socket="$SOCKET" \
    -N -B wg_web -e 'SELECT value FROM settings WHERE `key`="interface"' 2>/dev/null || echo "wg0")"
configured_iface="${configured_iface%%$'\r'}"
configured_iface="${configured_iface%%$'\n'}"
if [[ -z "$configured_iface" ]]; then
    configured_iface="wg0"
fi

if ip link show "$configured_iface" >/dev/null 2>&1; then
    log "Existing WireGuard interface '$configured_iface' detected."
    if [[ -t 0 ]]; then
        read -rp "Keep existing interface '$configured_iface'? [y/N] " reply
        reply="${reply:-N}"
        if [[ "${reply,,}" != "y" ]]; then
            log "Removing interface '$configured_iface'..."
            if [[ -f "/run/wg-web/${configured_iface}.conf" ]]; then
                runuser -u wg-web -- /opt/wg-web/bin/wg-web-helper down "$configured_iface" || true
            else
                ip link del "$configured_iface" 2>/dev/null || true
            fi
        else
            log "Keeping existing interface '$configured_iface'."
        fi
    else
        log "Non-interactive mode; keeping existing interface '$configured_iface'."
    fi
fi

if ss -ltn 2>/dev/null | grep -Eq ':3306|:8080'; then
    fail "MariaDB/API appears to have a TCP listener; aborting."
fi

log "Building C++20 API"
cmake -S /opt/wg-web -B /opt/wg-web/build -DCMAKE_BUILD_TYPE=Release >/dev/null
cmake --build /opt/wg-web/build --parallel "$(nproc)"
install -o wg-web -g wg-web -m 0750 \
    /opt/wg-web/build/wg-web-api /opt/wg-web/bin/wg-web-api

admin_hash="$(runuser -u wg-web -- mysql --protocol=socket --socket="$SOCKET" \
    -N -B wg_web -e 'SELECT password_hash FROM admin_credentials WHERE id=1' 2>/dev/null || true)"

set_admin_password() {
    local pass confirm
    if [[ -n ${WG_ADMIN_PASSWORD:-} ]]; then
        pass=$WG_ADMIN_PASSWORD
    else
        [[ -t 0 ]] || fail "no admin password provided and stdin is not a TTY; set WG_ADMIN_PASSWORD"
        read -rsp "Admin password: " pass; echo
        read -rsp "Confirm password: " confirm; echo
        [[ "$pass" == "$confirm" ]] || fail "passwords do not match"
    fi
    [[ -n "$pass" ]] || fail "admin password must not be empty"
    runuser -u wg-web -- /opt/wg-web/bin/wg-web-api --set-admin-password "$pass"
    unset pass confirm
}

if [[ $SET_PASSWORD -eq 1 || -z "$admin_hash" ]]; then
    log "Setting admin password"
    set_admin_password
else
    log "Existing admin credential found; leaving it unchanged (use --set-password to rotate)"
fi
unset admin_hash

log "Starting services"
systemctl daemon-reload
systemctl enable --now nginx
systemctl enable --now wg-web-api wg-web-backup.timer
systemctl restart wg-web-api
nginx -t
systemctl reload nginx

log "Waiting for API health"
healthy=0
for _ in 1 2 3 4 5 6 7 8 9 10; do
    if runuser -u www-data -- curl --fail --silent \
        --unix-socket /run/wg-web/wg-web.sock \
        http://localhost/api/health >/dev/null; then
        healthy=1
        break
    fi
    sleep 1
done
[[ $healthy -eq 1 ]] || fail "API health check failed; inspect journalctl -u wg-web-api"

log "Install complete. Run: sudo ./verify.sh"
