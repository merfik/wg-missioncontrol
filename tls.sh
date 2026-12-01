#!/usr/bin/env bash
# Add Let's Encrypt TLS to a deployed local-auth wg-missioncontrol stack.
# Safe to rerun. Records the domain so install.sh can reapply TLS after upgrades.
set -euo pipefail

PKG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOMAIN="${1:-}"
EMAIL="${2:-${CERTBOT_EMAIL:-}}"
LIVE=/etc/letsencrypt/live
MARKER=/etc/wg-web/tls-domain

usage() {
    cat <<'EOF'
Usage: sudo ./tls.sh <domain> [email]

  domain   DNS name pointing at this host, e.g. citadel.webhop.me
  email    Optional registration email. CERTBOT_EMAIL may be used instead.

Port 80 must be reachable from the Internet for HTTP-01 validation, and port
443 must be forwarded to this host for users to reach HTTPS.
EOF
}

fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[[ -n "$DOMAIN" ]] || { usage >&2; exit 2; }
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || fail "invalid domain: $DOMAIN"
[[ ${EUID:-$(id -u)} -eq 0 ]] || fail "run with sudo or as root"

log() { printf '[wg-web tls] %s\n' "$*"; }

log "Installing certbot from Debian 13 repositories"
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends certbot

install -d -o root -g root -m 0755 /etc/wg-web
install -d -o root -g root -m 0755 /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/wg-web-nginx <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
nginx -t
systemctl reload nginx
EOF
chown root:root /etc/letsencrypt/renewal-hooks/deploy/wg-web-nginx
chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/wg-web-nginx

# Ensure a plain HTTP site is active for the challenge and nginx -t.
log "Ensuring plain HTTP site is active for validation"
install -o root -g root -m 0644 "$PKG_DIR/nginx/wg-web" /etc/nginx/sites-available/wg-web
rm -f /etc/nginx/sites-enabled/default
ln -sfn /etc/nginx/sites-available/wg-web /etc/nginx/sites-enabled/wg-web
nginx -t
systemctl enable --now nginx
systemctl reload nginx

if [[ ! -f "$LIVE/$DOMAIN/fullchain.pem" ]]; then
    log "Requesting certificate for $DOMAIN"
    args=(certbot certonly --webroot -w /var/www/html/wg-web -d "$DOMAIN"
          --agree-tos --non-interactive --keep-until-expiring
          --deploy-hook 'systemctl reload nginx')
    if [[ -n "$EMAIL" ]]; then
        args+=(--email "$EMAIL")
    else
        args+=(--register-unsafely-without-email)
    fi
    "${args[@]}"
else
    log "Existing certificate found for $DOMAIN"
fi

printf '%s\n' "$DOMAIN" > "$MARKER"
chown root:root "$MARKER"
chmod 0644 "$MARKER"

log "Installing TLS site for $DOMAIN"
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
sed "s/__DOMAIN__/$DOMAIN/g" "$PKG_DIR/nginx/wg-web-tls" > "$tmp"
install -o root -g root -m 0644 "$tmp" /etc/nginx/sites-available/wg-web
rm -f "$tmp"
trap - EXIT

nginx -t
systemctl reload nginx

log "TLS enabled. Confirm external TCP 443 is forwarded to this host."
