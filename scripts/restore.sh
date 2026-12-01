#!/usr/bin/env bash
# Restore a wg-web backup. Requires --apply to make any changes.
set -euo pipefail

usage() {
    echo "Usage: $0 <archive.tar.gz> [--apply]" >&2
    echo "  Without --apply the archive is only validated (dry run)." >&2
}

ARCHIVE="${1:-}"
MODE="${2:-}"

if [[ -z "$ARCHIVE" ]]; then
    usage
    exit 2
fi
if [[ ! -f "$ARCHIVE" ]]; then
    echo "ERROR: archive not found: $ARCHIVE" >&2
    exit 2
fi
if [[ -n "$MODE" && "$MODE" != "--apply" ]]; then
    usage
    exit 2
fi

tmp_dir="$(mktemp -d /tmp/wg-web-restore.XXXXXX)"
trap 'rm -rf "$tmp_dir"' EXIT

echo "Validating archive: $ARCHIVE"
tar -tzf "$ARCHIVE" > "$tmp_dir/contents.txt"
tar -xzf "$ARCHIVE" -C "$tmp_dir"

if [[ ! -s "$tmp_dir/dump.sql" ]]; then
    echo "ERROR: archive has no database dump (dump.sql)" >&2
    exit 2
fi

echo "Archive contents:"
cat "$tmp_dir/contents.txt"

if [[ "$MODE" != "--apply" ]]; then
    echo
    echo "Dry run only. No changes were made."
    echo "Re-run with --apply to restore the database, configuration and frontend."
    exit 0
fi

echo "Restoring database and files (API will be stopped)..."
systemctl stop wg-web-api

runuser -u wg-web -- mysql \
    --protocol=socket --socket=/run/mysqld/mysqld.sock \
    wg_web < "$tmp_dir/dump.sql"

# Schemas (legacy layout at root or new layout under opt/wg-web)
for f in schema.sql schema_auth.sql schema_features.sql schema_ui.sql; do
    if [[ -f "$tmp_dir/opt/wg-web/$f" ]]; then
        install -o wg-web -g wg-web -m 0640 "$tmp_dir/opt/wg-web/$f" "/opt/wg-web/$f"
    elif [[ -f "$tmp_dir/$f" ]]; then
        install -o wg-web -g wg-web -m 0640 "$tmp_dir/$f" "/opt/wg-web/$f"
    fi
done
[[ -f "$tmp_dir/opt/wg-web/CMakeLists.txt" ]] && install -o wg-web -g wg-web -m 0640 "$tmp_dir/opt/wg-web/CMakeLists.txt" /opt/wg-web/CMakeLists.txt
if [[ -d "$tmp_dir/opt/wg-web/src" ]]; then
    cp -a "$tmp_dir/opt/wg-web/src/." /opt/wg-web/src/
    chown -R wg-web:wg-web /opt/wg-web/src
    find /opt/wg-web/src -type d -exec chmod 0750 {} +
    find /opt/wg-web/src -type f -exec chmod 0640 {} +
fi
if [[ -d "$tmp_dir/opt/wg-web/docs" ]]; then
    cp -a "$tmp_dir/opt/wg-web/docs/." /opt/wg-web/docs/
    chown -R root:root /opt/wg-web/docs
fi
if [[ -f "$tmp_dir/opt/wg-web/bin/wg-web-api" ]]; then
    install -o wg-web -g wg-web -m 0750 "$tmp_dir/opt/wg-web/bin/wg-web-api" /opt/wg-web/bin/wg-web-api
fi
if [[ -f "$tmp_dir/etc/nginx/sites-available/wg-web" ]]; then
    install -o root -g root -m 0644 \
        "$tmp_dir/etc/nginx/sites-available/wg-web" \
        /etc/nginx/sites-available/wg-web
fi
for unit in wg-web-api.service wg-web-backup.service wg-web-backup.timer; do
    if [[ -f "$tmp_dir/etc/systemd/system/$unit" ]]; then
        install -o root -g root -m 0644 "$tmp_dir/etc/systemd/system/$unit" "/etc/systemd/system/$unit"
    fi
done
# helper may be at legacy root or new path
if [[ -f "$tmp_dir/opt/wg-web/bin/wg-web-helper" ]]; then
    install -o root -g wg-web -m 0750 "$tmp_dir/opt/wg-web/bin/wg-web-helper" /opt/wg-web/bin/wg-web-helper
elif [[ -f "$tmp_dir/wg-web-helper" ]]; then
    install -o root -g wg-web -m 0750 "$tmp_dir/wg-web-helper" /opt/wg-web/bin/wg-web-helper
fi
if [[ -d "$tmp_dir/var/www/html/wg-web" ]]; then
    cp -a "$tmp_dir/var/www/html/wg-web/." /var/www/html/wg-web/
    chown -R wg-web:www-data /var/www/html/wg-web
    find /var/www/html/wg-web -type d -exec chmod 0750 {} +
    find /var/www/html/wg-web -type f -exec chmod 0640 {} +
fi

systemctl daemon-reload
systemctl restart wg-web-api
nginx -t
systemctl reload nginx

# Verify the API through the Unix socket before declaring success.
healthy=0
for _ in 1 2 3 4 5 6 7 8 9 10; do
    if curl --fail --silent --unix-socket /run/wg-web/wg-web.sock \
        http://localhost/api/health > /dev/null; then
        healthy=1
        break
    fi
    sleep 1
done
if [[ "$healthy" -ne 1 ]]; then
    echo "WARNING: API health check failed after restore; inspect journalctl -u wg-web-api" >&2
fi

echo "Restore complete from: $ARCHIVE"
echo "Database, schemas, source, binary, docs, nginx site, systemd units and frontend were restored."
