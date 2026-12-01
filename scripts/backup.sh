#!/usr/bin/env bash
# Create a timestamped backup of the wg-web database, schemas, configs and UI.
set -euo pipefail

BACKUP_DIR=/var/backups/wg-web
LOG_FILE=/var/log/wg-web-backup.log
SOCKET=/run/mysqld/mysqld.sock

install -d -m 0700 "$BACKUP_DIR"

work_dir="$(mktemp -d /var/backups/wg-web/.backup.XXXXXX)"
trap 'rm -rf "$work_dir"' EXIT
stage="$work_dir/stage"
install -d -m 0700 "$stage/etc/nginx/sites-available" \
                   "$stage/etc/systemd/system" \
                   "$stage/opt/wg-web/bin" \
                   "$stage/opt/wg-web/src" \
                   "$stage/opt/wg-web/docs" \
                   "$stage/var/www/html/wg-web"

# wg-web authenticates to MariaDB with the unix_socket plugin, so dump as that user.
runuser -u wg-web -- mysqldump \
    --protocol=socket --socket="$SOCKET" \
    --single-transaction --routines --triggers \
    wg_web > "$stage/dump.sql"

cp /opt/wg-web/schema.sql "$stage/opt/wg-web/schema.sql"
cp /opt/wg-web/schema_auth.sql "$stage/opt/wg-web/schema_auth.sql"
cp /opt/wg-web/schema_features.sql "$stage/opt/wg-web/schema_features.sql"
cp /opt/wg-web/schema_ui.sql "$stage/opt/wg-web/schema_ui.sql"
cp /opt/wg-web/CMakeLists.txt "$stage/opt/wg-web/CMakeLists.txt"
cp /opt/wg-web/bin/wg-web-api "$stage/opt/wg-web/bin/wg-web-api"
cp /opt/wg-web/bin/wg-web-helper "$stage/opt/wg-web/bin/wg-web-helper"
cp -a /opt/wg-web/src/. "$stage/opt/wg-web/src/"
cp -a /opt/wg-web/docs/. "$stage/opt/wg-web/docs/"
cp /etc/nginx/sites-available/wg-web "$stage/etc/nginx/sites-available/wg-web"
cp /etc/systemd/system/wg-web-api.service "$stage/etc/systemd/system/wg-web-api.service"
cp /etc/systemd/system/wg-web-backup.service "$stage/etc/systemd/system/wg-web-backup.service"
cp /etc/systemd/system/wg-web-backup.timer "$stage/etc/systemd/system/wg-web-backup.timer"
cp -a /var/www/html/wg-web/. "$stage/var/www/html/wg-web/"

archive="$BACKUP_DIR/wg-web-$(date +%Y%m%d-%H%M%S).tar.gz"
tar -czf "$archive" -C "$stage" .
chmod 0600 "$archive"

find "$BACKUP_DIR" -maxdepth 1 -type f -name 'wg-web-*.tar.gz' -mtime +14 -delete

printf '%s backup created: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$archive" >> "$LOG_FILE"
echo "Backup created: $archive"
