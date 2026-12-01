#!/usr/bin/env bash
# Remove the wg-missioncontrol application from a Debian host.
#
# Defaults are intentionally conservative:
#   - the MariaDB database and the wg-web database user are kept
#   - WireGuard interfaces are left running
#   - backups under /var/backups/wg-web are kept
#   - a fresh backup is attempted before removal
#
# Use --purge to also drop the database and service account, --remove-wireguard
# to bring down the application-managed interfaces, and --no-backup to skip the
# pre-removal archive.
set -euo pipefail

APP_ROOT=/opt/wg-web
WEB_ROOT=/var/www/html/wg-web
RUN_DIR=/run/wg-web
BACKUP_DIR=/var/backups/wg-web
BACKUP_LOG=/var/log/wg-web-backup.log
SOCKET=/run/mysqld/mysqld.sock

DRY_RUN=0
ASSUME_YES=0
DO_BACKUP=1
PURGE=0
REMOVE_WIREGUARD=0

usage() {
    cat <<'EOF'
Usage: sudo ./uninstall.sh [options]

Options:
  --dry-run             Show what would be removed; make no changes.
  --yes                 Do not prompt for confirmation.
  --no-backup           Skip the automatic pre-removal backup.
  --purge               Also drop the wg_web database and wg-web system user.
  --remove-wireguard    Bring down interfaces listed in /run/wg-web/*.conf.
  -h, --help            Show this help.

Default removal keeps the database, WireGuard interfaces and backups.
EOF
}

while (( $# > 0 )); do
    case "$1" in
        --dry-run) DRY_RUN=1 ;;
        --yes) ASSUME_YES=1 ;;
        --no-backup) DO_BACKUP=0 ;;
        --purge) PURGE=1 ;;
        --remove-wireguard) REMOVE_WIREGUARD=1 ;;
        -h|--help) usage; exit 0 ;;
        *) echo "ERROR: unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
    shift
done

log() { printf '[wg-web uninstall] %s\n' "$*"; }
warn() { printf '[wg-web uninstall] WARNING: %s\n' "$*" >&2; }

if [[ ${EUID:-$(id -u)} -ne 0 ]]; then
    echo "ERROR: run this script with sudo or as root." >&2
    exit 1
fi

run() {
    if (( DRY_RUN )); then
        printf 'DRY-RUN:'
        printf ' %q' "$@"
        printf '\n'
    else
        "$@"
    fi
}

show_plan() {
    cat <<'EOF'
The following application components will be removed:
  - wg-web-api and wg-web-backup service/timer units
  - /etc/nginx/sites-{available,enabled}/wg-web
  - /etc/sudoers.d/wg-web
  - /opt/wg-web, /var/www/html/wg-web, /run/wg-web
  - /etc/wg-web (TLS domain marker)

Kept by default:
  - MariaDB database wg_web and user wg-web
  - WireGuard interfaces and their runtime configuration
  - /var/backups/wg-web and /var/log/wg-web-backup.log
  - Let's Encrypt certificate

With --purge: also drop wg_web, remove the wg-web system user, and remove
/etc/wg-web. Backups are still kept.
With --remove-wireguard: bring down interfaces found in /run/wg-web/*.conf
before removing the helper.
EOF
}

show_plan

if (( DRY_RUN )); then
    log 'dry run only; no changes will be made'
elif (( ! ASSUME_YES )); then
    if [[ ! -t 0 ]]; then
        echo "ERROR: no terminal for confirmation; re-run with --yes." >&2
        exit 2
    fi
    printf 'Type "remove" to continue: '
    read -r answer
    [[ "$answer" == remove ]] || { echo 'Aborted.'; exit 1; }
fi

if (( DO_BACKUP )) && [[ -x $APP_ROOT/scripts/backup.sh ]] && (( ! DRY_RUN )); then
    log 'creating a pre-removal backup'
    if ! "$APP_ROOT/scripts/backup.sh"; then
        warn 'backup failed; aborting without changes'
        warn 're-run with --no-backup only if you accept data loss'
        exit 1
    fi
elif (( DO_BACKUP )) && (( DRY_RUN )); then
    log "would create a pre-removal backup with $APP_ROOT/scripts/backup.sh"
elif (( DO_BACKUP )); then
    warn 'backup script not found; continuing without a new backup'
fi

if (( REMOVE_WIREGUARD )); then
    if [[ -d $RUN_DIR ]]; then
        for conf in "$RUN_DIR"/*.conf; do
            [[ -e $conf ]] || continue
            iface="$(basename "$conf" .conf)"
            [[ "$iface" =~ ^[A-Za-z0-9_-]{1,15}$ ]] || continue
            log "bringing down WireGuard interface $iface"
            if (( DRY_RUN )); then
                printf 'DRY-RUN: bring down %s via helper or wg-quick\n' "$iface"
            elif [[ -x $APP_ROOT/bin/wg-web-helper ]]; then
                if ! printf 'down\n%s\n' "$iface" | "$APP_ROOT/bin/wg-web-helper"; then
                    warn "could not bring down $iface; continuing"
                fi
            else
                if ! command -v wg-quick >/dev/null 2>&1 \
                   || ! wg-quick down "$conf"; then
                    ip link del "$iface" 2>/dev/null || true
                fi
            fi
        done
    else
        log 'no /run/wg-web directory; nothing to bring down'
    fi
fi

log 'stopping and disabling services'
run systemctl disable --now wg-web-backup.timer 2>/dev/null || true
run systemctl disable --now wg-web-api.service 2>/dev/null || true
run systemctl stop wg-web-backup.service 2>/dev/null || true

log 'removing systemd units'
run rm -f \
    /etc/systemd/system/wg-web-api.service \
    /etc/systemd/system/wg-web-backup.service \
    /etc/systemd/system/wg-web-backup.timer
run systemctl daemon-reload

log 'removing the Nginx site'
run rm -f /etc/nginx/sites-enabled/wg-web /etc/nginx/sites-available/wg-web
if (( ! DRY_RUN )) && command -v nginx >/dev/null 2>&1; then
    # If no sites are enabled after removal and the distro default site is
    # available, re-enable it as a safe fallback.
    if ! ls /etc/nginx/sites-enabled/ >/dev/null 2>&1 && [[ -e /etc/nginx/sites-available/default ]]; then
        ln -sfn /etc/nginx/sites-available/default /etc/nginx/sites-enabled/default
        if nginx -t >/dev/null 2>&1; then
            warn 're-enabled the Debian default Nginx site as a fallback'
        fi
    fi
    if nginx -t >/dev/null 2>&1; then
        systemctl reload nginx 2>/dev/null || true
    else
        warn 'nginx -t failed after removing the site; inspect /etc/nginx'
    fi
fi

log 'removing the sudoers rule'
run rm -f /etc/sudoers.d/wg-web
if (( ! DRY_RUN )) && command -v visudo >/dev/null 2>&1; then
    visudo -c >/dev/null 2>&1 || warn 'visudo check failed'
fi

log 'removing application files'
run rm -rf "$APP_ROOT" "$WEB_ROOT" "$RUN_DIR" /etc/wg-web

if (( PURGE )); then
    log 'dropping the wg_web database and database user'
    if (( DRY_RUN )); then
        printf 'DRY-RUN: DROP DATABASE IF EXISTS wg_web; DROP USER IF EXISTS wg-web@localhost\n'
    elif [[ -S $SOCKET ]]; then
        mysql --protocol=socket --socket="$SOCKET" <<'SQL'
DROP DATABASE IF EXISTS wg_web;
DROP USER IF EXISTS 'wg-web'@'localhost';
SQL
    else
        warn "MariaDB socket not found at $SOCKET; database was not dropped"
    fi

    log 'removing the wg-web system user'
    if id wg-web >/dev/null 2>&1; then
        run userdel wg-web 2>/dev/null || warn 'could not remove wg-web user; it may still own files'
    fi
    if getent group wg-web >/dev/null 2>&1; then
        run groupdel wg-web 2>/dev/null || true
    fi
fi

if (( DRY_RUN )); then
    log 'dry run complete; no changes were made'
    exit 0
fi

log 'removal complete'
log "backups kept in $BACKUP_DIR (if any); log: $BACKUP_LOG"
if (( ! PURGE )); then
    log 'database wg_web and user wg-web were kept; use --purge for a full data removal'
fi
if (( ! REMOVE_WIREGUARD )); then
    log 'WireGuard interfaces were left running; reboot or use --remove-wireguard to stop them'
fi
