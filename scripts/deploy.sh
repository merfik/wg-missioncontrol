#!/usr/bin/env bash
# Build, install and restart the wg-web API, then verify it through Nginx's socket.
set -euo pipefail

cmake -S /opt/wg-web -B /opt/wg-web/build -DCMAKE_BUILD_TYPE=Release
cmake --build /opt/wg-web/build -j"$(nproc)"

install -o wg-web -g wg-web -m 0750 \
    /opt/wg-web/build/wg-web-api /opt/wg-web/bin/wg-web-api
install -d -o wg-web -g www-data -m 0750 /run/wg-web

systemctl daemon-reload
systemctl restart wg-web-api

nginx -t
systemctl reload nginx

# Smoke test: must succeed before the deploy is considered complete.
# The API initializes the database and crypto on startup, so allow a short grace period.
healthy=0
for _ in 1 2 3 4 5 6 7 8 9 10; do
    if runuser -u www-data -- curl --fail --silent \
        --unix-socket /run/wg-web/wg-web.sock \
        http://localhost/api/health > /dev/null; then
        healthy=1
        break
    fi
    sleep 1
done
if [[ "$healthy" -ne 1 ]]; then
    echo "ERROR: API health check failed after deploy; inspect journalctl -u wg-web-api" >&2
    exit 1
fi

echo "wg-web deployed successfully"
