#!/usr/bin/env bash
# Put the public telko.lab website (website/) on its own domain, on the live server, with HTTPS.
# The app, its database and the partners' shops are not touched.
#
#   ./deploy/live/website.sh example.com    first time; the name is remembered in aws/live.conf
#   ./deploy/live/website.sh                later, to put a new version online
#
# Before the first run, at the company where the domain was bought, two DNS records:
#   A  @    -> LIVE_HOST          A  www  -> LIVE_HOST
# Wants https.sh to have run once (certbot and its renewal timer).
#
# On the server: service kkbss-website (127.0.0.1:3100, throwaway user), code in /opt/kkbss/website,
# enquiries in /var/lib/kkbss-website, settings in /etc/kkbss-website.env, nginx file kkbss-website.conf.
# Optional in aws/live.conf (in single quotes): SITE_SMTP_URL (sends enquiries by mail),
# SITE_MAIL_FROM, SITE_ENQUIRY_TO, SITE_GOOGLE_CODE, SITE_BING_CODE.
# Option: --dry-run prints the nginx file and changes nothing.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# shellcheck source=deploy/live/env.sh
. "$ROOT/deploy/live/env.sh"
DRY=0; NAME=""
for a in "$@"; do case "$a" in --dry-run) DRY=1 ;; *) NAME="$a" ;; esac; done
NAME="$(printf '%s' "${NAME:-${SITE_DOMAIN:-}}" | tr '[:upper:]' '[:lower:]' | sed -E 's#^https?://##; s#/.*$##; s#^www\.##')"
[[ "$NAME" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$ ]] \
  || { echo "Say which domain: ./deploy/live/website.sh example.com" >&2; exit 1; }
for used in "$LIVE_DOMAIN" "$DEV_DOMAIN"; do
  [ "$NAME" != "$used" ] || { echo "$NAME is the app's own address. The website needs another one." >&2; exit 1; }
done
SVC=kkbss-website DIR=/opt/kkbss/website PORT=3100
WEBROOT=/var/www/letsencrypt BUILD="$ROOT/.dev/website-build"

conf() {  # http|https "www or nothing" [cert-pending: www has no certificate yet]
  local names="$NAME${2:+ $2}"
  echo "# Made by deploy/live/website.sh: the public website."
  printf 'server {\n  listen 80;\n  server_name %s;\n  server_tokens off;\n' "$names"
  printf '  location ^~ /.well-known/acme-challenge/ { root %s; }\n' "$WEBROOT"
  if [ "$1" = http ]; then printf '  location / { return 503; }\n}\n'; return 0; fi
  printf '  location / { return 301 https://%s$request_uri; }\n}\n' "$NAME"
  local tls="  listen 443 ssl;
  http2 on;
  ssl_certificate /etc/letsencrypt/live/$NAME/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/$NAME/privkey.pem;
  ssl_protocols TLSv1.2 TLSv1.3;
  ssl_session_cache shared:kkbss_ssl:5m;
  ssl_session_tickets off;
  server_tokens off;"
  # One address only, so search engines count every link for the same site.
  [ -z "${2:-}" ] || [ -n "${3:-}" ] || printf 'server {\n%s\n  server_name %s;\n  return 301 https://%s$request_uri;\n}\n' "$tls" "$2" "$NAME"
  printf 'server {\n%s\n  server_name %s;\n  client_max_body_size 64k;\n' "$tls" "$NAME"
  cat <<T
  gzip on;
  gzip_proxied any;
  gzip_types text/css application/javascript application/json image/svg+xml text/plain application/xml;
  proxy_http_version 1.1;
  proxy_set_header Host \$host;
  proxy_set_header X-Real-IP \$remote_addr;
  proxy_set_header X-Forwarded-Host \$host;
  proxy_set_header X-Forwarded-Proto https;
  add_header Strict-Transport-Security "max-age=31536000" always;
  location / { proxy_pass http://127.0.0.1:$PORT; }
  # /media is a page (media houses), /media/... are files. Without these two lines nginx sends /media to /media/
  # and the website sends it back, for ever.
  location = /media { proxy_pass http://127.0.0.1:$PORT; }
  location = /media/ { proxy_pass http://127.0.0.1:$PORT/media; }
  location /media/ {
    proxy_pass http://127.0.0.1:$PORT;
    proxy_hide_header Cache-Control;
    add_header Cache-Control "public, max-age=86400";
    add_header Strict-Transport-Security "max-age=31536000" always;
  }
}
T
}

install_conf() {
  conf "$@" | remote "sudo mkdir -p $WEBROOT; F=/etc/nginx/conf.d/kkbss-website.conf; O=\$(mktemp); \
    if [ -f \$F ]; then sudo cp \$F \$O; else rm -f \$O; fi; sudo tee \$F >/dev/null; \
    if sudo nginx -t; then sudo systemctl reload nginx; sleep 2; sudo rm -f \$O; echo '    nginx reloaded'; \
    else if [ -f \$O ]; then sudo cp \$O \$F; else sudo rm -f \$F; fi; echo 'nginx refused the new file; the old one is back.' >&2; exit 1; fi"
}

if [ "$DRY" = 1 ]; then conf https "www.$NAME"; echo "(dry run: nothing changed)"; exit 0; fi

echo "==> Checking the server"
remote "command -v certbot >/dev/null && systemctl is-enabled -q kkbss-certbot.timer" \
  || { echo "The server has no certificate renewal yet, or doesn't answer. Run ./deploy/live/https.sh first." >&2; exit 1; }

echo "==> Checking the domain points at $LIVE_HOST"
points() { remote "getent ahostsv4 $1 | awk '{print \$1}' | sort -u | tr '\n' ' '" | sed 's/ *$//' || true; }
ip="$(points "$NAME")"
[ "$ip" = "$LIVE_HOST" ] || { echo "$NAME points at '${ip:-nothing}', not only at $LIVE_HOST. Set the DNS A record for @ and remove other A records for @, wait a little, and run this again. Nothing was changed." >&2; exit 1; }
WWW="www.$NAME"
ip="$(points "$WWW")"
[ "$ip" = "$LIVE_HOST" ] || { echo "    $WWW points at '${ip:-nothing}', so it is left out for now. Run this again once it points here."; WWW=""; }
echo "    $NAME ${WWW:+and $WWW }-> $LIVE_HOST"

echo "==> Building the website for https://$NAME"
mkdir -p "$BUILD"
rsync -a --delete --exclude node_modules/ --exclude .next/ --exclude out/ --exclude data/ --exclude '.env*' --exclude .DS_Store \
  "$ROOT/website/" "$BUILD/"
(cd "$BUILD" && export NEXT_TELEMETRY_DISABLED=1 SITE_URL="https://$NAME" \
    GOOGLE_SITE_VERIFICATION="${SITE_GOOGLE_CODE:-}" BING_SITE_VERIFICATION="${SITE_BING_CODE:-}" && unset PREVIEW \
  && rm -rf .next && npm ci --no-audit --no-fund >/dev/null && npm run build >/dev/null \
  && cp -r .next/static .next/standalone/.next/static && cp -r public .next/standalone/public)
[ -f "$BUILD/.next/standalone/server.js" ] || { echo "The build has no server.js. Nothing was changed." >&2; exit 1; }

echo "==> Copying it to the server"
remote "sudo mkdir -p $DIR.new"
rsync -rlptz --delete --exclude .DS_Store --rsync-path="sudo rsync" -e "$RSYNC_SSH" "$BUILD/.next/standalone/" "$TARGET:$DIR.new/"

echo "==> Starting it"
{
  printf 'DIR=%q SVC=%q PORT=%q API=%q SMTP=%q FROM=%q TO=%q\n' "$DIR" "$SVC" "$PORT" "$LIVE_URL" "${SITE_SMTP_URL:-}" "${SITE_MAIL_FROM:-}" "${SITE_ENQUIRY_TO:-}"
  cat <<'REMOTE'
set -euo pipefail
NODE=""
for n in /usr/bin/node-24 /usr/bin/node-22 /usr/bin/node /usr/local/bin/node; do
  if [ -x "$n" ] && "$n" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>20||(a===20&&b>=9)?0:1)'; then NODE="$n"; break; fi
done
if [ -z "$NODE" ]; then
  echo "    installing Node.js 22"; sudo dnf install -y nodejs22 >/dev/null
  for n in /usr/bin/node-22 /usr/bin/node; do if [ -x "$n" ]; then NODE="$n"; break; fi; done
fi
[ -n "$NODE" ] || { echo "Node.js 22 couldn't be installed." >&2; exit 1; }
if ! sudo systemctl is-active -q "$SVC" && [ -n "$(sudo ss -ltnH "sport = :$PORT")" ]; then
  echo "Port $PORT is already used by another program on the server." >&2; exit 1
fi

# Settings only root can read. The password for /desk is made once; mail settings stay unless new ones are given.
ENVF="/etc/$SVC.env"
keep() { sudo grep -E "^$1=" "$ENVF" 2>/dev/null | head -1 || true; }
line() { local v="${2//\\/\\\\}"; printf '%s="%s"\n' "$1" "${v//\"/\\\"}"; }
DESK="$(keep DESK_PASSWORD)"; [ -n "$DESK" ] || DESK="$(line DESK_PASSWORD "$(openssl rand -hex 12)")"
umask 077; T="$(mktemp)"
{ echo "$DESK"
  if [ -n "$SMTP" ]; then line SMTP_URL "$SMTP"; else keep SMTP_URL; fi
  if [ -n "$FROM" ]; then line MAIL_FROM "$FROM"; else keep MAIL_FROM; fi
  if [ -n "$TO" ]; then line ENQUIRY_TO "$TO"; else keep ENQUIRY_TO; fi; } >"$T"
sudo install -m 600 -o root -g root "$T" "$ENVF"; rm -f "$T"

sudo tee "/etc/systemd/system/$SVC.service" >/dev/null <<UNIT
[Unit]
Description=telko.lab public website
After=network.target

[Service]
DynamicUser=true
StateDirectory=$SVC
StateDirectoryMode=0700
WorkingDirectory=$DIR
Environment=NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=127.0.0.1 PORT=$PORT
Environment=API_URL=$API
Environment=DATA_DIR=/var/lib/$SVC NODE_OPTIONS=--max-old-space-size=256
EnvironmentFile=$ENVF
ExecStart=$NODE server.js
Restart=always
RestartSec=2
SuccessExitStatus=143
MemoryMax=512M
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
CapabilityBoundingSet=

[Install]
WantedBy=multi-user.target
UNIT

sudo chown -R root:root "$DIR.new"; sudo chmod -R a+rX,go-w "$DIR.new"
sudo rm -rf "$DIR.old"
if [ -d "$DIR" ]; then sudo mv "$DIR" "$DIR.old"; fi
sudo mv "$DIR.new" "$DIR"
sudo systemctl daemon-reload
sudo systemctl enable "$SVC" >/dev/null 2>&1
sudo systemctl restart "$SVC"
up() { for _ in $(seq 1 30); do curl -fsS -m 3 -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null && return 0; sleep 1; done; return 1; }
if ! up; then
  sudo journalctl -u "$SVC" -n 30 --no-pager >&2 || true
  if [ -d "$DIR.old" ]; then sudo rm -rf "$DIR"; sudo mv "$DIR.old" "$DIR"; sudo systemctl restart "$SVC"; echo "The new version didn't start; the one before is back." >&2; fi
  exit 1
fi
sudo rm -rf "$DIR.old"
echo "    $SVC runs"
REMOTE
} | remote "bash -s"

if ! remote "sudo test -f /etc/letsencrypt/live/$NAME/fullchain.pem"; then
  echo "==> nginx: $NAME on http, for the certificate check"
  install_conf http "$WWW"
elif [ -n "$WWW" ] && ! remote "sudo openssl x509 -in /etc/letsencrypt/live/$NAME/fullchain.pem -noout -checkhost $WWW | grep -q 'does match'"; then
  echo "==> nginx: $WWW on http, for the certificate check"
  install_conf https "$WWW" cert-pending
fi
echo "==> Certificate"
WHO="--register-unsafely-without-email"; [ -z "${ACME_EMAIL:-}" ] || WHO="-m $ACME_EMAIL"
remote "sudo certbot certonly --webroot -w $WEBROOT --cert-name $NAME -d $NAME ${WWW:+-d $WWW }$WHO --agree-tos -n --keep-until-expiring --expand"
echo "==> nginx: https://$NAME"
install_conf https "$WWW"

# Remember the name for the next run, and keep the /desk password beside the other secrets on this computer.
if [ "${SITE_DOMAIN:-}" != "$NAME" ]; then
  { grep -v '^SITE_DOMAIN=' "$CONF" || true; printf 'SITE_DOMAIN=%s\n' "$NAME"; } >"$CONF.new"
  chmod 600 "$CONF.new"; mv "$CONF.new" "$CONF"
fi
SECRET="$(dirname "$CONF")/website-desk.txt"
(umask 077; { echo "https://$NAME/desk"; echo "user: desk"; remote "sudo sed -n 's/^DESK_PASSWORD=\"\(.*\)\"/password: \1/p' /etc/$SVC.env"; } >"$SECRET")

echo "==> Checking https://$NAME"
remote "curl -fsS -m 15 -o /dev/null https://$NAME/ && curl -fsS -m 15 https://$NAME/robots.txt | grep -q 'sitemap.xml'" \
  || { echo "It runs on the server, but https://$NAME doesn't answer as expected. Check that the security group allows port 443." >&2; exit 1; }
echo
echo "The website is online: https://$NAME"
echo "Enquiries: https://$NAME/desk (user and password are in $SECRET)"
[ -n "${SITE_SMTP_URL:-}" ] || remote "sudo grep -q '^SMTP_URL=' /etc/$SVC.env" \
  || echo "No mail account is set, so enquiries are saved but not mailed. Add SITE_SMTP_URL='smtps://...' to aws/live.conf and run this again."
