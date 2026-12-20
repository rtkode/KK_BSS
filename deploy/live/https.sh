#!/usr/bin/env bash
# Serve the live and development sites on their domains, with free HTTPS from Let's Encrypt.
#   1. nginx file /etc/nginx/conf.d/kkbss-domains.conf: LIVE_DOMAIN -> live, DEV_DOMAIN ->
#      development, both with the same rules as the admin site in frontend/nginx.conf. Any other
#      address (the IP, partners' shop domains) keeps going to the live site's catch-all as before.
#   2. A certificate for both names (certbot, webroot), renewed by a systemd timer twice a day.
#   3. http -> https for both names; each site's .env gets PUBLIC_BASE_URL=https://<domain> and
#      COOKIE_SECURE=true, then both APIs restart.
# The DNS A records of both names must already point at the server (LIVE_HOST).
#
# Settings: aws/live.conf (LIVE_DOMAIN, DEV_DOMAIN, ACME_EMAIL; see deploy/live/env.sh).
# Options: --http-only writes the nginx file without certificates (used by setup-dev.sh).
#          --dry-run prints the nginx file and changes nothing.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# shellcheck source=deploy/live/env.sh
. "$ROOT/deploy/live/env.sh"
MODE=https
case "${1:-}" in --http-only) MODE=http ;; --dry-run) MODE=dry ;; esac
[ -n "$LIVE_DOMAIN" ] || { echo "Set LIVE_DOMAIN in aws/live.conf first." >&2; exit 1; }
NAMES=("$LIVE_DOMAIN"); [ -n "$DEV_DOMAIN" ] && NAMES+=("$DEV_DOMAIN")
WEBROOT=/var/www/letsencrypt
CERT=/etc/letsencrypt/live/kkbss

site() {  # domain api web_dir tls(0/1)
  local listen="listen 80;"
  [ "$4" = 1 ] && listen="listen 443 ssl;
  http2 on;
  ssl_certificate $CERT/fullchain.pem;
  ssl_certificate_key $CERT/privkey.pem;
  ssl_protocols TLSv1.2 TLSv1.3;
  ssl_session_cache shared:kkbss_ssl:5m;
  add_header Strict-Transport-Security \"max-age=31536000\" always;"
  printf 'server {\n  %s\n  server_name %s;\n' "$listen" "$1"
  [ "$4" = 0 ] && printf '  location /.well-known/acme-challenge/ { root %s; }\n' "$WEBROOT"
  admin_block "$2" "$3"
  printf '}\n\n'
}

conf() {  # tls(0/1)
  echo "# Made by deploy/live/https.sh: live and development sites on their domains."
  if [ "$1" = 1 ]; then
    printf 'server {\n  listen 80;\n  server_name %s;\n' "${NAMES[*]}"
    printf '  location /.well-known/acme-challenge/ { root %s; }\n' "$WEBROOT"
    printf '  location / { return 301 https://$host$request_uri; }\n}\n\n'
  fi
  site "$LIVE_DOMAIN" "$LIVE_API" "$LIVE_WEB_DIR" "$1"
  [ -n "$DEV_DOMAIN" ] && site "$DEV_DOMAIN" "$DEV_API" "$DEV_WEB_DIR" "$1"
  return 0
}

install_conf() {  # tls(0/1)
  conf "$1" | remote "sudo mkdir -p $WEBROOT ~/kkbss/nginx-backups; F=/etc/nginx/conf.d/kkbss-domains.conf; \
    B=\$HOME/kkbss/nginx-backups/kkbss-domains.conf.\$(date +%Y%m%d-%H%M%S); \
    [ -f \$F ] && sudo cp \$F \$B; sudo tee \$F >/dev/null; \
    if sudo nginx -t 2>&1 | tail -2; sudo nginx -t >/dev/null 2>&1; then sudo systemctl reload nginx; echo '    nginx reloaded'; \
    else if [ -f \$B ]; then sudo cp \$B \$F; else sudo rm -f \$F; fi; echo 'nginx refused the new file; the old one is back.' >&2; exit 1; fi"
}

if [ "$MODE" = dry ]; then conf 1; echo "(dry run: nothing changed)"; exit 0; fi

echo "==> nginx: ${NAMES[*]} on http"
install_conf 0
[ "$MODE" = http ] && exit 0

echo "==> Checking DNS points at $LIVE_HOST"
for n in "${NAMES[@]}"; do
  ip="$(remote "getent ahostsv4 $n | awk 'NR==1{print \$1}'" || true)"
  [ "$ip" = "$LIVE_HOST" ] || { echo "$n points at '${ip:-nothing}', not $LIVE_HOST. Fix its DNS A record and run this again." >&2; exit 1; }
  echo "    $n -> $ip"
done

echo "==> certbot"
remote "command -v certbot >/dev/null || sudo dnf install -y certbot >/dev/null 2>&1 \
  || { sudo python3 -m venv /opt/certbot && sudo /opt/certbot/bin/pip install -q certbot && sudo ln -sf /opt/certbot/bin/certbot /usr/local/bin/certbot; }; certbot --version"
DOMS=""; for n in "${NAMES[@]}"; do DOMS="$DOMS -d $n"; done
EMAIL_OPT="--register-unsafely-without-email"; [ -n "${ACME_EMAIL:-}" ] && EMAIL_OPT="-m $ACME_EMAIL"
remote "sudo certbot certonly --webroot -w $WEBROOT --cert-name kkbss $DOMS $EMAIL_OPT \
  --agree-tos -n --keep-until-expiring --expand"

echo "==> Renewal timer"
remote "sudo tee /etc/systemd/system/kkbss-certbot.service >/dev/null <<'U'
[Unit]
Description=Renew KK BSS certificates
[Service]
Type=oneshot
ExecStart=/bin/sh -c 'PATH=/usr/local/bin:/usr/bin:/bin certbot renew -q --deploy-hook \"systemctl reload nginx\"'
U
sudo tee /etc/systemd/system/kkbss-certbot.timer >/dev/null <<'U'
[Unit]
Description=Renew KK BSS certificates twice a day
[Timer]
OnCalendar=*-*-* 03,15:17:00
RandomizedDelaySec=1h
Persistent=true
[Install]
WantedBy=timers.target
U
sudo systemctl daemon-reload && sudo systemctl enable --now kkbss-certbot.timer >/dev/null && echo '    kkbss-certbot.timer on'"

echo "==> nginx: https for ${NAMES[*]}, http -> https"
install_conf 1

set_env() {  # backend_dir domain service
  remote "cd ~/$1 && cp .env .env.bak-https && sed -i '/^PUBLIC_BASE_URL=/d;/^COOKIE_SECURE=/d' .env \
    && printf 'PUBLIC_BASE_URL=https://%s\nCOOKIE_SECURE=true\n' '$2' >> .env && sudo systemctl restart $3"
  echo "    $2: .env updated, $3 restarted"
}
echo "==> Site settings"
set_env "$LIVE_BACKEND_DIR" "$LIVE_DOMAIN" "$LIVE_SERVICE"
[ -n "$DEV_DOMAIN" ] && set_env "$DEV_BACKEND_DIR" "$DEV_DOMAIN" "$DEV_SERVICE"

echo "==> Checking"
sleep 8
for n in "${NAMES[@]}"; do
  printf '    https://%s/ -> %s, /api/v1/health -> %s\n' "$n" \
    "$(curl -s -o /dev/null -w '%{http_code}' -m 15 "https://$n/" || true)" \
    "$(curl -s -o /dev/null -w '%{http_code}' -m 15 "https://$n/api/v1/health" || true)"
done
