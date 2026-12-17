#!/usr/bin/env bash
# Publish this computer's code to the live server: the admin app, the API and its database
# changes (migrations). The live server's data, settings (.env), uploads and shops stay as
# they are. Run it here (./deploy/live/publish.sh) or press "Publish to live" in the admin
# app while ./dev.sh runs.
#
# Settings: aws/live.conf (never committed), for example
#   LIVE_HOST=3.25.118.87
#   LIVE_USER=ec2-user
#   LIVE_KEY=aws/kk_saas_new.pem           # path from the repo root, or absolute
#   LIVE_BACKEND_DIR=kkbss/backend          # under the server user's home
#   LIVE_WEB_DIR=/usr/share/nginx/kkbss     # where nginx serves the admin app from
#   LIVE_SERVICE=kkbss-api                  # systemd service of the API
#   LIVE_URL=http://3.25.118.87             # checked after the restart
#
# Options: --dry-run shows what would be copied and changes nothing on the server.
# With KK_PUBLISH_STATUS=<file> it writes its progress there as JSON (dev.sh does that).
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CONF="${KK_LIVE_CONF:-$ROOT/aws/live.conf}"
STATUS_FILE="${KK_PUBLISH_STATUS:-}"
DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

cd "$ROOT"
COMMIT="$(git log -1 --format='%h %s' 2>/dev/null | tr -d '"\\' | cut -c1-120)"
PREV_COMMIT=""
PREV_AT=""
if [ -n "$STATUS_FILE" ] && [ -f "$STATUS_FILE" ]; then
  PREV_COMMIT="$(sed -n 's/.*"published_commit":"\([^"]*\)".*/\1/p' "$STATUS_FILE")"
  PREV_AT="$(sed -n 's/.*"published_at":\([0-9]*\).*/\1/p' "$STATUS_FILE")"
fi

TARGET=""
status() {  # state step error
  [ -n "$STATUS_FILE" ] || return 0
  local pc="$PREV_COMMIT" pa="${PREV_AT:-null}"
  if [ "$1" = done ]; then pc="$COMMIT"; pa="$(date +%s)"; fi
  printf '{"state":"%s","step":"%s","error":"%s","commit":"%s","target":"%s","at":%s,"published_commit":"%s","published_at":%s}\n' \
    "$1" "${2:-}" "${3:-}" "$COMMIT" "$TARGET" "$(date +%s)" "$pc" "$pa" > "$STATUS_FILE.tmp"
  mv "$STATUS_FILE.tmp" "$STATUS_FILE"
}
step() { printf '\n\033[1;35m==> %s\033[0m\n' "$1"; status publishing "$1"; }
fail() { echo "Publish stopped: $1" >&2; status failed "" "$1"; exit 1; }

[ -f "$CONF" ] || fail "No settings file aws/live.conf on this computer."
# shellcheck disable=SC1090
. "$CONF"
: "${LIVE_HOST:?}" "${LIVE_USER:=ec2-user}" "${LIVE_KEY:?}"
: "${LIVE_BACKEND_DIR:=kkbss/backend}" "${LIVE_WEB_DIR:=/usr/share/nginx/kkbss}"
: "${LIVE_SERVICE:=kkbss-api}" "${LIVE_URL:=http://$LIVE_HOST}"
case "$LIVE_KEY" in /*) ;; *) LIVE_KEY="$ROOT/$LIVE_KEY" ;; esac
[ -f "$LIVE_KEY" ] || fail "The server key $LIVE_KEY isn't on this computer."
chmod 600 "$LIVE_KEY" 2>/dev/null || true
TARGET="$LIVE_USER@$LIVE_HOST"

SSH_OPTS=(-i "$LIVE_KEY" -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=accept-new)
remote() { ssh "${SSH_OPTS[@]}" "$TARGET" "$@"; }
RSYNC_SSH="ssh ${SSH_OPTS[*]}"

step "Checking the live server ($TARGET)"
echo "Key: $LIVE_KEY"
out="$(remote "echo connected" 2>&1)"
if [ "$out" != connected ]; then
  echo "$out"
  case "$out" in
    *"timed out"*|*"Connection refused"*|*"No route"*|*"Could not resolve"*)
      fail "The live server $LIVE_HOST doesn't answer on SSH (port 22). Check in AWS that the instance is running, that its public IP is still $LIVE_HOST, and that its security group allows SSH from this network." ;;
    *"Permission denied"*)
      fail "The live server refused the key $LIVE_KEY for $LIVE_USER." ;;
    *) fail "Couldn't sign in to $TARGET: $(echo "$out" | tail -1 | tr -d '\"')" ;;
  esac
fi
remote "test -f ~/$LIVE_BACKEND_DIR/.env" \
  || fail "Signed in to $LIVE_HOST, but the server has no ~/$LIVE_BACKEND_DIR/.env (the app folder on the server)."

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "Note: this computer has uncommitted changes; they are published too."
fi
echo "Publishing: $COMMIT"

# Only code: the server's .env, its Python packages, data folders and logs stay as they are.
BACKEND_EXCLUDES=(--exclude .env --exclude '.env.*' --exclude .venv --exclude /instance/
  --exclude /media/ --exclude /storefronts/ --exclude /backups/ --exclude __pycache__/
  --exclude .pytest_cache/ --exclude .mypy_cache/ --exclude .ruff_cache/ --exclude node_modules/
  --exclude '*.log' --exclude package-lock.json --exclude tests/ --exclude .DS_Store)

if [ "$DRY" = 1 ]; then
  step "Dry run: backend files that would change"
  rsync -azn --delete -i "${BACKEND_EXCLUDES[@]}" -e "$RSYNC_SSH" backend/ "$TARGET:$LIVE_BACKEND_DIR/" | head -50
  echo "(dry run: nothing changed)"; status idle; exit 0
fi

step "Building the admin app"
(cd frontend && npm install --no-audit --no-fund >/dev/null && npm run build) \
  || fail "Building the admin app failed (nothing was changed on the server)."
[ -f frontend/dist/index.html ] || fail "The admin app build has no index.html."

step "Backing up the live database"
remote "cd ~/$LIVE_BACKEND_DIR && set -a && . ./.env && set +a && mkdir -p ~/kkbss/publish-backups \
  && MYSQL_PWD=\"\$DB_PASSWORD\" mysqldump --single-transaction --no-tablespaces -h \"\${DB_HOST:-127.0.0.1}\" \
     -P \"\${DB_PORT:-3306}\" -u \"\$DB_USER\" \"\$DB_NAME\" | gzip > ~/kkbss/publish-backups/before-\$(date +%Y%m%d-%H%M%S).sql.gz \
  && ls -1t ~/kkbss/publish-backups/*.sql.gz | tail -n +6 | xargs -r rm -f" \
  || fail "Backing up the live database failed (nothing was changed on the server)."

step "Copying the API code"
rsync -az --delete "${BACKEND_EXCLUDES[@]}" -e "$RSYNC_SSH" backend/ "$TARGET:$LIVE_BACKEND_DIR/" \
  || fail "Copying the API code failed."

step "Updating packages and the database"
remote "cd ~/$LIVE_BACKEND_DIR && export PATH=\$HOME/.local/bin:\$HOME/.cargo/bin:\$PATH \
  && uv sync --no-dev --frozen && uv run python -m app.cli migrate" \
  || fail "Updating packages or the database on the server failed. A backup from just before is in ~/kkbss/publish-backups."

step "Restarting the API"
remote "sudo systemctl restart $LIVE_SERVICE" || fail "Restarting $LIVE_SERVICE failed."

step "Copying the admin app"
rsync -az --delete --exclude .DS_Store --rsync-path="sudo rsync" -e "$RSYNC_SSH" frontend/dist/ "$TARGET:$LIVE_WEB_DIR/" \
  || fail "Copying the admin app failed."

step "Checking the live app"
ok=0
for _ in $(seq 1 30); do
  if remote "curl -fsS -m 5 http://127.0.0.1:8000/api/v1/health >/dev/null"; then ok=1; break; fi
  sleep 2
done
[ "$ok" = 1 ] || fail "The API didn't come back after the restart. On the server: sudo journalctl -u $LIVE_SERVICE -n 80"

echo
echo "Published $COMMIT to $LIVE_URL"
status done "Published"
