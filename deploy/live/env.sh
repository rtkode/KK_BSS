# Shared by the deploy/live scripts: reads aws/live.conf and picks the environment to work on.
#
# aws/live.conf (never committed) holds the live server and, once set up, the development site
# that every publish goes to first:
#   LIVE_HOST=32.236.117.243        LIVE_USER=ec2-user        LIVE_KEY=aws/kk_saas_new.pem
#   LIVE_BACKEND_DIR=kkbss/backend  LIVE_WEB_DIR=/usr/share/nginx/kkbss
#   LIVE_SERVICE=kkbss-api          LIVE_API=127.0.0.1:8000
#   LIVE_DOMAIN=app.telkolab.com
#   LIVE_OLD_DOMAINS="telkolab.orexplay.com"   addresses live had before; they send people on (https.sh)
#   DEV_DOMAIN=dev.telkolab.com
#   DEV_OLD_DOMAINS="dev.telkolab.orexplay.com"   the same for development
#   DEV_BACKEND_DIR=kkbss-dev/backend  DEV_WEB_DIR=/usr/share/nginx/kkbss-dev
#   DEV_SERVICE=kkbss-dev-api       DEV_API=127.0.0.1:8001
#   LIVE_NEXT_DIR, LIVE_NEXT_SERVICE, LIVE_NEXT and DEV_NEXT_...: the Next.js shop server of each
#                                   site (store-next.sh); the defaults below fit
#   ACME_EMAIL=you@example.com      (Let's Encrypt expiry warnings)
# With DEV_DOMAIN set, publish.sh goes to development and promote.sh moves it to live.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONF="${KK_LIVE_CONF:-$ROOT/aws/live.conf}"
[ -f "$CONF" ] || { echo "No settings file aws/live.conf on this computer." >&2; return 1 2>/dev/null || exit 1; }
# shellcheck disable=SC1090
. "$CONF"
: "${LIVE_HOST:?}" "${LIVE_USER:=ec2-user}" "${LIVE_KEY:?}"
: "${LIVE_BACKEND_DIR:=kkbss/backend}" "${LIVE_WEB_DIR:=/usr/share/nginx/kkbss}"
: "${LIVE_SERVICE:=kkbss-api}" "${LIVE_API:=127.0.0.1:8000}"
: "${DEV_DOMAIN:=}" "${LIVE_DOMAIN:=}"
: "${DEV_BACKEND_DIR:=kkbss-dev/backend}" "${DEV_WEB_DIR:=/usr/share/nginx/kkbss-dev}"
: "${DEV_SERVICE:=kkbss-dev-api}" "${DEV_API:=127.0.0.1:8001}"
: "${LIVE_NEXT_DIR:=/opt/kkbss/store-next}" "${LIVE_NEXT_SERVICE:=kkbss-store-next}" "${LIVE_NEXT:=127.0.0.1:3000}"
: "${DEV_NEXT_DIR:=/opt/kkbss-dev/store-next}" "${DEV_NEXT_SERVICE:=kkbss-dev-store-next}" "${DEV_NEXT:=127.0.0.1:3001}"
if [ -z "${LIVE_URL:-}" ]; then
  if [ -n "$LIVE_DOMAIN" ]; then LIVE_URL="https://$LIVE_DOMAIN"; else LIVE_URL="http://$LIVE_HOST"; fi
fi
if [ -n "$DEV_DOMAIN" ] && [ -z "${DEV_URL:-}" ]; then DEV_URL="https://$DEV_DOMAIN"; fi
case "$LIVE_KEY" in /*) ;; *) LIVE_KEY="$ROOT/$LIVE_KEY" ;; esac
chmod 600 "$LIVE_KEY" 2>/dev/null || true
TARGET="$LIVE_USER@$LIVE_HOST"
SSH_OPTS=(-i "$LIVE_KEY" -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=accept-new)
remote() { ssh "${SSH_OPTS[@]}" "$TARGET" "$@"; }
RSYNC_SSH="ssh ${SSH_OPTS[*]}"

# Only code moves on publish/promote: each site's .env, Python packages, data folders and logs stay.
BACKEND_EXCLUDES=(--exclude .env --exclude '.env.*' --exclude .venv --exclude /instance/
  --exclude /media/ --exclude /storefronts/ --exclude /backups/ --exclude /publish-backups/
  --exclude __pycache__/ --exclude .pytest_cache/ --exclude .mypy_cache/ --exclude .ruff_cache/
  --exclude node_modules/ --exclude '*.log' --exclude package-lock.json --exclude tests/
  --exclude .DS_Store)

# The admin server block of frontend/nginx.conf for one site: its API port and admin app folder.
# Args: api (host:port) web_dir. Prints the lines inside "server { ... }" minus "listen".
admin_block() {
  awk 'BEGIN{d=0;n=0} /^server *\{/{n++; if(n==1){d=1; next}} d==1{ if($0 ~ /^\}/){exit} print }' \
    "$ROOT/frontend/nginx.conf" | grep -v '^ *listen ' \
    | sed -e "s#proxy_pass http://kk_api#proxy_pass http://$1#g" -e "s#/usr/share/nginx/html#$2#g"
}

# On https, the admin app's own files say "always come back over https" too (the API says it for
# everything it answers). Each location has its own headers, so the line goes into each of them.
with_hsts() {
  sed -E 's#^( *)add_header X-Content-Type-Options nosniff always;#\1add_header Strict-Transport-Security "max-age=31536000" always;\n&#'
}
