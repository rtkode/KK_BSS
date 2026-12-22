#!/usr/bin/env bash
# Free HTTPS (Let's Encrypt) for partners' shops on their own domains, on the live server.
#
# Installs one command on the server, /usr/local/sbin/kkbss-shop-https, and a systemd timer that
# runs it every 15 minutes, so a shop that connects its domain later gets HTTPS by itself:
#   1. asks the live app for the shops' own domains (python -m app.cli shop-domains);
#   2. for each one whose DNS already points at this server, gets a certificate (certbot, webroot).
#      A domain that fails is left alone for 24 hours, so Let's Encrypt's limits are never reached;
#   3. writes /etc/nginx/conf.d/kkbss-shops.conf: https with the same rules as frontend/nginx.conf,
#      and http -> https. The old file comes back if nginx refuses the new one.
# Renewals are done by the kkbss-certbot timer that https.sh sets up.
#
# Run first, once: ./deploy/live/shop-domains.sh (it opens the address Let's Encrypt checks) and
# ./deploy/live/https.sh (it installs certbot and the renewal timer).
# Settings: aws/live.conf (see deploy/live/env.sh).
# Options: --dry-run prints the nginx rules and the server command, and changes nothing.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# shellcheck source=deploy/live/env.sh
. "$ROOT/deploy/live/env.sh"

# The rules of one shop's https address; the server command fills in __DOMAIN__.
template() {
  cat <<'T'
server {
  listen 80;
  server_name __DOMAIN__;
  server_tokens off;
  location ^~ /.well-known/acme-challenge/ { root /var/www/letsencrypt; }
  location / { return 301 https://$host$request_uri; }
}

server {
  listen 443 ssl;
  http2 on;
  server_name __DOMAIN__;
  ssl_certificate /etc/letsencrypt/live/__DOMAIN__/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/__DOMAIN__/privkey.pem;
  ssl_protocols TLSv1.2 TLSv1.3;
  ssl_session_cache shared:kkbss_ssl:5m;
  ssl_session_tickets off;
T
  admin_block "$LIVE_API" "$LIVE_WEB_DIR" | with_hsts
  printf '}\n\n'
}

command_file() {
  printf '#!/usr/bin/env bash\n# Made by deploy/live/shop-https.sh: certificates and https for shop domains.\n'
  printf 'BACKEND=%q\nAPP_USER=%q\nSERVER_IP=%q\nEMAIL=%q\n' \
    "/home/$LIVE_USER/$LIVE_BACKEND_DIR" "$LIVE_USER" "${STORE_SERVER_IP:-$LIVE_HOST}" "${ACME_EMAIL:-}"
  cat <<'S'
set -euo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
exec 9>/run/kkbss-shop-https.lock
flock -n 9 || exit 0
TEMPLATE=/etc/nginx/kkbss-shop.template
CONF=/etc/nginx/conf.d/kkbss-shops.conf
WEBROOT=/var/www/letsencrypt
WAIT=/var/lib/kkbss-shop-https
mkdir -p "$WEBROOT" "$WAIT"
# If the app can't answer, stop here: the shops that have https keep it.
DOMAINS="$(cd "$BACKEND" && sudo -u "$APP_USER" .venv/bin/python -m app.cli shop-domains)"
NEW="$(mktemp)"
trap 'rm -f "$NEW"' EXIT
echo "# Made by kkbss-shop-https (deploy/live/shop-https.sh). Changes here are overwritten." >"$NEW"
for d in $DOMAINS; do
  # The name goes into commands and nginx's file, so only a plain host name is accepted.
  [[ "$d" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$ ]] || continue
  # Names that already have their own rules (the live and development sites).
  if grep -qsE "server_name[^;]*[[:space:]]$(printf '%s' "$d" | sed 's/\./\\./g')[[:space:];]" \
      /etc/nginx/conf.d/kkbss-domains.conf; then continue; fi
  if [ ! -f "/etc/letsencrypt/live/$d/fullchain.pem" ]; then
    if [ -n "$(find "$WAIT/$d" -mmin -1440 2>/dev/null)" ]; then continue; fi
    ips="$(getent ahostsv4 "$d" | awk '{print $1}' | sort -u || true)"
    [ "$ips" = "$SERVER_IP" ] || { echo "$d: DNS points at '${ips:-nothing}', not here yet"; continue; }
    if [ -n "$EMAIL" ]; then who=(-m "$EMAIL"); else who=(--register-unsafely-without-email); fi
    if certbot certonly --webroot -w "$WEBROOT" --cert-name "$d" -d "$d" "${who[@]}" \
        --agree-tos -n --keep-until-expiring; then
      rm -f "$WAIT/$d"
    else
      touch "$WAIT/$d"
      echo "$d: no certificate, trying again in 24 hours" >&2
      continue
    fi
  fi
  sed "s/__DOMAIN__/$d/g" "$TEMPLATE" >>"$NEW"
  echo "$d: https"
done
if [ -f "$CONF" ] && cmp -s "$NEW" "$CONF"; then exit 0; fi
OLD=""
if [ -f "$CONF" ]; then OLD="$(mktemp)"; cp "$CONF" "$OLD"; fi
install -m 644 "$NEW" "$CONF"
if nginx -t; then
  systemctl reload nginx
else
  if [ -n "$OLD" ]; then cp "$OLD" "$CONF"; else rm -f "$CONF"; fi
  echo "nginx refused the new file; the old one is back." >&2
  exit 1
fi
S
}

if [ "${1:-}" = "--dry-run" ]; then
  template
  echo "# ---- /usr/local/sbin/kkbss-shop-https"
  command_file
  echo "(dry run: nothing changed)"
  exit 0
fi

echo "==> Checking the server is ready"
remote "command -v certbot >/dev/null" || { echo "Run ./deploy/live/https.sh first: it installs certbot." >&2; exit 1; }
remote "sudo grep -rqs 'acme-challenge' /etc/nginx/conf.d/kkbss.conf" \
  || { echo "Run ./deploy/live/shop-domains.sh first: Let's Encrypt can't check shop domains yet." >&2; exit 1; }
remote "cd ~/$LIVE_BACKEND_DIR && .venv/bin/python -m app.cli shop-domains >/dev/null" \
  || { echo "Publish this version to live first (./deploy/live/promote.sh)." >&2; exit 1; }

echo "==> Installing"
template | remote "sudo tee /etc/nginx/kkbss-shop.template >/dev/null"
command_file | remote "sudo tee /usr/local/sbin/kkbss-shop-https >/dev/null && sudo chmod 755 /usr/local/sbin/kkbss-shop-https"
remote "sudo tee /etc/systemd/system/kkbss-shop-https.service >/dev/null <<'U'
[Unit]
Description=HTTPS for shops on their own domains
After=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/kkbss-shop-https
U
sudo tee /etc/systemd/system/kkbss-shop-https.timer >/dev/null <<'U'
[Unit]
Description=HTTPS for shops on their own domains, every 15 minutes
[Timer]
OnBootSec=5min
OnUnitActiveSec=15min
[Install]
WantedBy=timers.target
U
sudo systemctl daemon-reload && sudo systemctl enable --now kkbss-shop-https.timer >/dev/null && echo '    kkbss-shop-https.timer on'"

echo "==> First run"
remote "sudo /usr/local/sbin/kkbss-shop-https"
