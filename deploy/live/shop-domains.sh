#!/usr/bin/env bash
# Let the live server open partners' shops on their own domains (bought elsewhere and pointed at
# the server with the records the Storefront "Connect your own domain" window lists).
#
# What it changes on the live server:
#   1. nginx: port 80 sends every address that isn't the admin site's to the shops (the same
#      rules as frontend/nginx.conf: the API answers 421 for a non-shop address, which then gets
#      the admin app). The old nginx file is kept in ~/kkbss/nginx-backups and put back if the
#      new one fails nginx's own test.
#   2. Optional, from aws/live.conf: STORE_SERVER_IP (the fixed address partners' root domains
#      point at; use an Elastic IP, a changing address breaks every shop domain) and
#      STORE_DNS_TARGET (a host name sub-domains CNAME to) are written to the server's .env and
#      the API restarted.
#
# Settings: aws/live.conf (see publish.sh). Run from the repo root: ./deploy/live/shop-domains.sh
# Options: --dry-run prints the nginx file it would install and changes nothing.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CONF="${KK_LIVE_CONF:-$ROOT/aws/live.conf}"
DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

[ -f "$CONF" ] || { echo "No settings file aws/live.conf on this computer." >&2; exit 1; }
# shellcheck disable=SC1090
. "$CONF"
: "${LIVE_HOST:?}" "${LIVE_USER:=ec2-user}" "${LIVE_KEY:?}"
: "${LIVE_BACKEND_DIR:=kkbss/backend}" "${LIVE_WEB_DIR:=/usr/share/nginx/kkbss}"
: "${LIVE_SERVICE:=kkbss-api}" "${LIVE_API:=127.0.0.1:8000}"
case "$LIVE_KEY" in /*) ;; *) LIVE_KEY="$ROOT/$LIVE_KEY" ;; esac
TARGET="$LIVE_USER@$LIVE_HOST"
SSH_OPTS=(-i "$LIVE_KEY" -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=accept-new)
remote() { ssh "${SSH_OPTS[@]}" "$TARGET" "$@"; }

# The live file: frontend/nginx.conf with the server's API address and admin app folder.
NEW="$(sed -e "s#server api:8000;#server $LIVE_API;#" \
           -e "s#/usr/share/nginx/html#$LIVE_WEB_DIR#g" "$ROOT/frontend/nginx.conf")"

echo "==> Checking the live API already knows shop domains (published code with migration 0085)"
api_code="$(remote "curl -s -o /dev/null -w '%{http_code}' -m 10 -H 'Host: $LIVE_HOST' http://$LIVE_API/_storefront/" || true)"
if [ "$api_code" != 421 ]; then
  echo "The live API answered $api_code, not 421: publish the app to live first (Publish to live," >&2
  echo "or ./deploy/live/publish.sh), else the admin app would stop opening. Nothing changed." >&2
  exit 1
fi

echo "==> Finding the live nginx file for the admin app ($LIVE_WEB_DIR)"
# Not the files https.sh and shop-https.sh make: they serve the same folder on named domains.
OLD="$(remote "sudo grep -l '$LIVE_WEB_DIR' /etc/nginx/conf.d/*.conf 2>/dev/null \
  | grep -vE '/kkbss-(domains|shops)\.conf\$' | head -1" || true)"
[ -n "$OLD" ] || { echo "No file in /etc/nginx/conf.d serves $LIVE_WEB_DIR; nothing changed." >&2; exit 1; }
echo "    $OLD"
# Keep the server's own upload size limit.
SIZE="$(remote "sudo sed -n 's/^ *client_max_body_size *\([^;]*\);.*/\1/p' '$OLD' | head -1" || true)"
[ -n "$SIZE" ] && NEW="$(printf '%s\n' "$NEW" | awk -v s="$SIZE" 'BEGIN{d=0} /client_max_body_size/ && !d {sub(/client_max_body_size [^;]*;/, "client_max_body_size " s ";"); d=1} {print}')"

if [ "$DRY" = 1 ]; then
  printf '%s\n' "$NEW"
  echo "(dry run: nothing changed)"
  exit 0
fi

echo "==> Installing it (old copy kept in ~/kkbss/nginx-backups)"
printf '%s\n' "$NEW" | remote "mkdir -p ~/kkbss/nginx-backups \
  && B=~/kkbss/nginx-backups/\$(basename '$OLD').\$(date +%Y%m%d-%H%M%S) \
  && sudo cp '$OLD' \"\$B\" && sudo tee '$OLD' >/dev/null \
  && if sudo nginx -t; then sudo systemctl reload nginx; echo '    nginx reloaded'; \
     else sudo cp \"\$B\" '$OLD'; echo 'nginx refused the new file; the old one is back.' >&2; exit 1; fi"

if [ -n "${STORE_SERVER_IP:-}${STORE_DNS_TARGET:-}" ]; then
  echo "==> Writing STORE_SERVER_IP / STORE_DNS_TARGET to the server's .env"
  remote "cd ~/$LIVE_BACKEND_DIR && cp .env .env.bak-shop-domains \
    && sed -i '/^STORE_SERVER_IP=/d;/^STORE_DNS_TARGET=/d' .env \
    && { [ -z '${STORE_SERVER_IP:-}' ] || echo 'STORE_SERVER_IP=${STORE_SERVER_IP:-}'; \
         [ -z '${STORE_DNS_TARGET:-}' ] || echo 'STORE_DNS_TARGET=${STORE_DNS_TARGET:-}'; } >> .env \
    && sudo systemctl restart $LIVE_SERVICE"
fi

echo "==> Checking: the admin app still opens on http://$LIVE_HOST"
code="$(curl -s -o /dev/null -w '%{http_code}' -m 10 "http://$LIVE_HOST/" || true)"
echo "    http://$LIVE_HOST/ answered $code"
[ "$code" = 200 ] || echo "Check the admin app now; the old nginx file is in ~/kkbss/nginx-backups." >&2
