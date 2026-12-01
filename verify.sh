#!/usr/bin/env bash
# Read-only verification for a deployed local-auth wg-missioncontrol stack.
set -uo pipefail

if [[ ${EUID:-$(id -u)} -ne 0 ]]; then
    echo "ERROR: run this verifier with sudo or as root." >&2
    exit 1
fi

failures=0
pass() { printf 'PASS: %s\n' "$1"; }
bad()  { printf 'FAIL: %s\n' "$1" >&2; failures=$((failures + 1)); }

expect_active() {
    local unit=$1
    if [[ "$(systemctl is-active "$unit" 2>/dev/null)" == active ]]; then
        pass "$unit active"
    else
        bad "$unit is not active"
    fi
}

expect_code() {
    local label=$1 expected=$2 actual=$3
    if [[ "$actual" == "$expected" ]]; then
        pass "$label -> $actual"
    else
        bad "$label -> $actual (expected $expected)"
    fi
}

expect_active wg-web-api
expect_active mariadb
expect_active nginx
expect_active wg-web-backup.timer

if [[ "$(systemctl is-active oauth2-proxy 2>/dev/null)" == active ]]; then
    bad 'oauth2-proxy is active'
else
    pass 'oauth2-proxy inactive/absent'
fi

if nginx -t >/dev/null 2>&1; then
    pass 'nginx -t'
else
    bad 'nginx -t'
fi
if [[ -e /etc/nginx/sites-enabled/default ]]; then
    bad 'Debian default Nginx site is still enabled'
else
    pass 'Debian default Nginx site disabled'
fi
if [[ -L /etc/nginx/sites-enabled/wg-web ]] \
   && grep -Fq 'root /var/www/html/wg-web;' /etc/nginx/sites-available/wg-web \
   && grep -Fq 'proxy_pass http://unix:/run/wg-web/wg-web.sock:' /etc/nginx/sites-available/wg-web; then
    pass 'wg-web site enabled with correct root and API proxy'
else
    bad 'wg-web site is not enabled with the expected root/proxy'
fi

# Sockets and runtime directory.
if [[ "$(stat -c '%a %U:%G' /run/wg-web 2>/dev/null)" == '750 wg-web:www-data' ]]; then
    pass '/run/wg-web is 0750 wg-web:www-data'
else
    bad '/run/wg-web permissions/ownership'
fi
if [[ "$(stat -c '%a %U:%G' /run/wg-web/wg-web.sock 2>/dev/null)" == '660 wg-web:www-data' ]]; then
    pass 'API socket is 0660 wg-web:www-data'
else
    bad 'API socket permissions/ownership'
fi
if [[ -e /run/oauth2-proxy ]]; then
    bad '/run/oauth2-proxy still exists'
else
    pass 'no /run/oauth2-proxy'
fi

if ss -xlpn 2>/dev/null | grep -q 'oauth2-proxy'; then
    bad 'oauth2-proxy Unix listener present'
else
    pass 'no OAuth Unix listener'
fi
if ss -ltn 2>/dev/null | grep -Eq ':3306|:8080'; then
    bad 'MariaDB/API TCP listener present'
else
    pass 'no MariaDB/API TCP listener'
fi
if grep -Rqs '^skip-networking' /etc/mysql/mariadb.conf.d/99-wg-web-socket-only.cnf 2>/dev/null; then
    pass 'MariaDB socket-only config installed'
else
    bad 'MariaDB socket-only config missing'
fi

if [[ -s /etc/wg-web/tls-domain ]]; then
    tls_domain="$(tr -d '\r\n' < /etc/wg-web/tls-domain 2>/dev/null)"
    pass "TLS domain marker: $tls_domain"
    if [[ -f "/etc/letsencrypt/live/$tls_domain/fullchain.pem" ]]; then
        pass "TLS certificate present for $tls_domain"
    else
        bad "TLS certificate missing for $tls_domain"
    fi
    if ss -ltn 2>/dev/null | grep -Eq ':443'; then
        pass 'TLS listener present on port 443'
    else
        bad 'no listener on port 443 despite TLS marker'
    fi
else
    pass 'plain HTTP mode (no TLS marker)'
fi

# Feature tables, helper commands and UI panels.
if [[ -f /opt/wg-web/schema_features.sql ]] \
   && mysql --protocol=socket --socket=/run/mysqld/mysqld.sock -N wg_web \
        -e 'SELECT 1 FROM interfaces LIMIT 1; SELECT 1 FROM metrics LIMIT 1; SELECT 1 FROM alerts LIMIT 1;' \
        >/dev/null 2>&1; then
    pass 'feature schema tables present'
else
    bad 'feature schema tables missing'
fi
if [[ -f /opt/wg-web/schema_ui.sql ]] \
   && mysql --protocol=socket --socket=/run/mysqld/mysqld.sock -N wg_web \
        -e 'SELECT 1 FROM audit_log LIMIT 1;' \
        >/dev/null 2>&1; then
    pass 'UI schema (audit_log) present'
else
    bad 'UI schema (audit_log) missing'
fi
if grep -Fq 'stats)' /opt/wg-web/bin/wg-web-helper \
   && grep -Fq 'status)' /opt/wg-web/bin/wg-web-helper; then
    pass 'helper exposes validated stats/status commands'
else
    bad 'helper is missing stats/status commands'
fi
if [[ -f /var/www/html/wg-web/core/theme-init.js ]] \
   && [[ -f /var/www/html/wg-web/css/tokens.css ]] \
   && [[ -f /var/www/html/wg-web/css/shell.css ]] \
   && [[ -f /var/www/html/wg-web/manifest.js ]] \
   && [[ -f /var/www/html/wg-web/core/app.js ]] \
   && [[ -f /var/www/html/wg-web/core/api.js ]] \
   && [[ -f /var/www/html/wg-web/core/poller.js ]] \
   && [[ -f /var/www/html/wg-web/core/router.js ]] \
   && [[ -f /var/www/html/wg-web/core/admin-login.js ]] \
   && [[ -f /var/www/html/wg-web/views/overview/index.js ]] \
   && [[ -f /var/www/html/wg-web/index.html ]] \
   && [[ -f /var/www/html/wg-web/login.html ]] \
   && [[ -f /var/www/html/wg-web/admin/index.html ]] \
   && [[ -f /var/www/html/wg-web/admin/login.html ]] \
   && grep -Fq '/core/client.js' /var/www/html/wg-web/index.html \
   && grep -Fq 'id="sidebar-nav"' /var/www/html/wg-web/admin/index.html \
   && grep -Fq 'id="theme-toggle"' /var/www/html/wg-web/admin/index.html \
   && grep -Fq '/core/app.js' /var/www/html/wg-web/admin/index.html; then
    pass 'public and admin entry points installed'
else
    bad 'public or admin entry point missing'
fi
if find -H /var/www/html/wg-web -maxdepth 2 -type f -name '*.html' \
      -exec grep -Hn 'style="' {} + 2>/dev/null | grep -q .; then
    bad 'inline style attributes found in served HTML'
else
    pass 'no inline style attributes in served HTML (CSP)'
fi
if [[ -x /opt/wg-web/scripts/deploy-ui.sh ]] \
   && grep -Fq 'application/javascript js;' /etc/nginx/sites-available/wg-web; then
    pass 'UI-only deploy script and ES module MIME type installed'
else
    bad 'UI-only deploy script or ES module MIME type missing'
fi

# Backend plugin architecture.
if [[ -f /opt/wg-web/src/core/router.hpp ]] \
   && [[ -f /opt/wg-web/src/core/router.cpp ]] \
   && [[ -f /opt/wg-web/src/core/context.hpp ]] \
   && [[ -f /opt/wg-web/src/core/auth.hpp ]] \
   && [[ -f /opt/wg-web/src/core/db.hpp ]] \
   && [[ -f /opt/wg-web/src/core/wg_helper.hpp ]] \
   && grep -Fq 'enum class AuthRole' /opt/wg-web/src/core/context.hpp \
   && grep -Fq 'REGISTER_ROUTES' /opt/wg-web/src/core/router.hpp \
   && grep -Fq 'MHD_OPTION_SOCK_ADDR' /opt/wg-web/src/core/router.cpp \
   && grep -Rqs 'REGISTER_ROUTES(' /opt/wg-web/src/routes --include='*.cpp'; then
    pass 'modular core router and self-registering route modules installed'
else
    bad 'modular backend router or route modules missing'
fi
if grep -RqsE 'AuthLevel::|http_server\.hpp|register_all_routes' /opt/wg-web/src \
      --include='*.cpp' --include='*.hpp'; then
    bad 'legacy backend routing references remain'
else
    pass 'no legacy backend routing references'
fi
if grep -Fq 'file(GLOB_RECURSE APP_SOURCES CONFIGURE_DEPENDS' /opt/wg-web/CMakeLists.txt; then
    pass 'CMake auto-discovers route modules'
else
    bad 'CMake route auto-discovery missing'
fi

# API process must hold no Linux capabilities.
pid="$(systemctl show -p MainPID --value wg-web-api)"
if [[ "$pid" =~ ^[0-9]+$ ]] && [[ "$pid" -gt 0 ]]; then
    cap_eff="$(awk '/^CapEff:/{print $2}' "/proc/$pid/status" 2>/dev/null)"
    cap_amb="$(awk '/^CapAmb:/{print $2}' "/proc/$pid/status" 2>/dev/null)"
    if [[ "$cap_eff" == '0000000000000000' && "$cap_amb" == '0000000000000000' ]]; then
        pass 'API CapEff and CapAmb are zero'
    else
        bad "API capabilities: CapEff=$cap_eff CapAmb=$cap_amb"
    fi
else
    bad 'could not determine API main PID'
fi
if command -v getcap >/dev/null 2>&1 && getcap /opt/wg-web/bin/wg-web-api 2>/dev/null | grep -q .; then
    bad 'API binary has file capabilities'
else
    pass 'no API file capabilities'
fi

# API contract checks use the Unix socket so they behave identically on plain
# HTTP and TLS deployments (where Nginx intentionally redirects port 80).
api_curl() { curl -sS --unix-socket /run/wg-web/wg-web.sock "$@"; }

# Edge behavior through real Nginx.
expect_code 'GET /' 200 "$(curl -LksS -o /dev/null -w '%{http_code}' http://localhost/)"
expect_code 'GET /login.html' 200 "$(curl -LksS -o /dev/null -w '%{http_code}' http://localhost/login.html)"
expect_code 'GET /admin' 301 "$(curl -ksS -o /dev/null -w '%{http_code}' http://localhost/admin)"
expect_code 'GET /admin/' 200 "$(curl -LksS -o /dev/null -w '%{http_code}' http://localhost/admin/)"
expect_code 'GET /admin/login.html' 200 "$(curl -LksS -o /dev/null -w '%{http_code}' http://localhost/admin/login.html)"
expect_code 'GET /admin/peers' 200 "$(curl -LksS -o /dev/null -w '%{http_code}' http://localhost/admin/peers)"
expect_code 'GET /client.html' 301 "$(curl -ksS -o /dev/null -w '%{http_code}' http://localhost/client.html)"
if curl -LksS http://localhost/ | grep -Fq '/core/client.js'; then
    pass 'public root serves the client shell'
else
    bad 'public root does not serve the client shell'
fi
if curl -LksS http://localhost/admin/ | grep -Fq '/core/app.js'; then
    pass '/admin/ serves the admin shell'
else
    bad '/admin/ does not serve the admin shell'
fi
expect_code 'API socket /api/health' 200 "$(api_curl -o /dev/null -w '%{http_code}' http://localhost/api/health)"
expect_code 'API socket /api/settings unauthenticated' 401 "$(api_curl -o /dev/null -w '%{http_code}' http://localhost/api/settings)"
expect_code 'API socket /api/overview unauthenticated' 401 "$(api_curl -o /dev/null -w '%{http_code}' http://localhost/api/overview)"
expect_code 'API socket invalid Bearer' 401 "$(api_curl -o /dev/null -w '%{http_code}' -H 'Authorization: Bearer invalid' http://localhost/api/settings)"
expect_code 'API socket forged identity headers' 401 "$(api_curl -o /dev/null -w '%{http_code}' -H 'X-Auth-Request-Email: admin@example.invalid' -H 'X-Auth-Request-User: admin@example.invalid' http://localhost/api/settings)"

headers="$(api_curl -D - -o /tmp/wg-web-verify-body http://localhost/api/settings)"
body="$(cat /tmp/wg-web-verify-body 2>/dev/null)"
rm -f /tmp/wg-web-verify-body
if grep -qi '^location:' <<<"$headers"; then
    bad 'unauthenticated API response redirected'
else
    pass 'no redirect on unauthenticated API'
fi
if [[ "$body" == '{"error":"Authentication required"}' ]]; then
    pass 'unauthenticated API body is expected JSON'
else
    bad "unexpected unauthenticated API body: $body"
fi

# No npm artifacts and no OAuth directives in active files.
if find -H /opt/wg-web /var/www/html/wg-web \
     \( -name node_modules -o -name package.json -o -name package-lock.json \) \
     -print 2>/dev/null | grep -q .; then
    bad 'npm artifacts found in deployed paths'
else
    pass 'no npm artifacts in deployed paths'
fi
if grep -RniE 'oauth2-proxy|auth_request|/oauth2/|X-Auth-Request|oauth2_admin_identities' \
     /etc/nginx/sites-available/wg-web \
     /etc/systemd/system/wg-web-api.service \
     /opt/wg-web/src /opt/wg-web/scripts \
     /opt/wg-web/docs/README.md \
     /var/www/html/wg-web 2>/dev/null | grep -q .; then
    bad 'OAuth references found in active files'
else
    pass 'no OAuth references in active files'
fi

printf '\n'
if [[ $failures -eq 0 ]]; then
    printf 'ALL CHECKS PASSED\n'
    exit 0
fi
printf '%d CHECK(S) FAILED\n' "$failures"
exit 1
