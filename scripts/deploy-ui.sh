#!/usr/bin/env bash
# Fast UI-only deploy: refresh static frontend files without rebuilding the API.
set -euo pipefail

SRC=/opt/wg-web/frontend
DST=/var/www/html/wg-web
BACKUP_ROOT=/var/www/html/wg-web-ui-backups

log() { printf '[wg-web-ui] %s\n' "$*"; }
fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

if [[ ${EUID:-$(id -u)} -ne 0 ]]; then
    fail "run this script with sudo or as root."
fi

command -v rsync >/dev/null 2>&1 || fail "rsync is required."
[[ -d "$SRC" ]] || fail "missing frontend source: $SRC"

required=(
    index.html login.html manifest.js
    admin/index.html admin/login.html
    core/app.js core/api.js core/poller.js core/router.js
    core/login.js core/admin-login.js core/client.js
    css/tokens.css css/shell.css
)
for rel in "${required[@]}"; do
    [[ -f "$SRC/$rel" ]] || fail "missing required frontend file: $rel"
done

install -d -o wg-web -g www-data -m 0750 "$DST" "$BACKUP_ROOT"

stamp="$(date +%Y%m%d%H%M%S)"
if [[ -d "$DST" ]] && find "$DST" -mindepth 1 -print -quit | grep -q .; then
    cp -a "$DST" "$BACKUP_ROOT/wg-web.$stamp"
    log "previous UI saved to $BACKUP_ROOT/wg-web.$stamp"
fi

rsync -a --delete /opt/wg-web/frontend/ /var/www/html/wg-web/
chown -R wg-web:www-data /var/www/html/wg-web
find /var/www/html/wg-web -type d -exec chmod 0750 {} +
find /var/www/html/wg-web -type f -exec chmod 0640 {} +

# Keep a short rollback window without filling the web root.
find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d -name 'wg-web.*' \
    | sort | head -n -5 | while IFS= read -r old; do
        rm -rf "$old"
    done

log "UI deployed from $SRC to $DST"
log "No API rebuild or service restart performed."
