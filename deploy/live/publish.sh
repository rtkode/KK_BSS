#!/usr/bin/env bash
# Publish this computer's code: the admin app, the API, its database changes (migrations) and the
# Next.js shop server (installed on the first publish, see store-next.sh).
# With a development site in aws/live.conf (DEV_DOMAIN) it goes to development only; check it
# there, then ./deploy/live/promote.sh copies exactly that to live. Without one it goes to live.
# Each site's data, settings (.env), uploads and shops stay as they are. Run it here
# (./deploy/live/publish.sh) or press "Publish" in the admin app while ./dev.sh runs.
#
# Settings: aws/live.conf (never committed), described in deploy/live/env.sh.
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
  local TARGET="${TARGET_LABEL:-$TARGET}"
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
# shellcheck source=deploy/live/env.sh
. "$ROOT/deploy/live/env.sh" || fail "aws/live.conf is incomplete."
# shellcheck source=deploy/live/store-next.sh
. "$ROOT/deploy/live/store-next.sh"
[ -f "$LIVE_KEY" ] || fail "The server key $LIVE_KEY isn't on this computer."

# With a development site (DEV_DOMAIN in aws/live.conf) every publish goes there first; live
# changes only through promote.sh, which copies exactly what was checked on development.
if [ -n "$DEV_DOMAIN" ]; then
  SITE=development; B_DIR="$DEV_BACKEND_DIR"; W_DIR="$DEV_WEB_DIR"; SVC="$DEV_SERVICE"; API="$DEV_API"; URL="$DEV_URL"
  BACKUPS="kkbss-dev/publish-backups"
  N_DIR="$DEV_NEXT_DIR"; N_SVC="$DEV_NEXT_SERVICE"; N_ADDR="$DEV_NEXT"
else
  SITE=live; B_DIR="$LIVE_BACKEND_DIR"; W_DIR="$LIVE_WEB_DIR"; SVC="$LIVE_SERVICE"; API="$LIVE_API"; URL="$LIVE_URL"
  BACKUPS="kkbss/publish-backups"
  N_DIR="$LIVE_NEXT_DIR"; N_SVC="$LIVE_NEXT_SERVICE"; N_ADDR="$LIVE_NEXT"
fi
TARGET_LABEL="$SITE ($URL)"

step "Checking the server ($TARGET, $SITE site)"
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
remote "test -f ~/$B_DIR/.env" \
  || fail "Signed in to $LIVE_HOST, but the server has no ~/$B_DIR/.env (the $SITE app folder; for development run deploy/live/setup-dev.sh once)."

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "Note: this computer has uncommitted changes; they are published too."
fi
echo "Publishing to the $SITE site: $COMMIT"


if [ "$DRY" = 1 ]; then
  step "Dry run: backend files that would change"
  rsync -azn --delete -i "${BACKEND_EXCLUDES[@]}" -e "$RSYNC_SSH" backend/ "$TARGET:$B_DIR/" | head -50
  echo "(dry run: nothing changed)"; status idle; exit 0
fi

step "Building the admin app"
(cd frontend && npm install --no-audit --no-fund >/dev/null && npm run build) \
  || fail "Building the admin app failed (nothing was changed on the server)."
[ -f frontend/dist/index.html ] || fail "The admin app build has no index.html."

step "Building the Next.js shop server"
next_build || fail "Building the Next.js shop server failed (nothing was changed on the server)."

step "Backing up the $SITE database"
remote "cd ~/$B_DIR && set -a && . ./.env && set +a && mkdir -p ~/$BACKUPS \
  && MYSQL_PWD=\"\$DB_PASSWORD\" mysqldump --single-transaction --no-tablespaces -h \"\${DB_HOST:-127.0.0.1}\" \
     -P \"\${DB_PORT:-3306}\" -u \"\$DB_USER\" \"\$DB_NAME\" | gzip > ~/$BACKUPS/before-\$(date +%Y%m%d-%H%M%S).sql.gz \
  && ls -1t ~/$BACKUPS/*.sql.gz | tail -n +6 | xargs -r rm -f" \
  || fail "Backing up the $SITE database failed (nothing was changed on the server)."

step "Copying the API code"
rsync -az --delete "${BACKEND_EXCLUDES[@]}" -e "$RSYNC_SSH" backend/ "$TARGET:$B_DIR/" \
  || fail "Copying the API code failed."

step "Updating packages and the database"
remote "cd ~/$B_DIR && export PATH=\$HOME/.local/bin:\$HOME/.cargo/bin:\$PATH \
  && uv sync --no-dev --frozen && uv run python -m app.cli migrate" \
  || fail "Updating packages or the database on the server failed. A backup from just before is in ~/$BACKUPS."

# A problem here doesn't stop the publish half-way: Next.js shops show their template meanwhile,
# and the publish ends with the error.
step "Installing the Next.js shop server"
NEXT_OK=1
{ next_upload "$N_DIR" && next_install "$N_DIR" "$N_SVC" "$N_ADDR" "$API" "$B_DIR"; } || NEXT_OK=0

step "Restarting the API"
remote "sudo systemctl restart $SVC" || fail "Restarting $SVC failed."

step "Copying the admin app"
rsync -az --delete --exclude .DS_Store --rsync-path="sudo rsync" -e "$RSYNC_SSH" frontend/dist/ "$TARGET:$W_DIR/" \
  || fail "Copying the admin app failed."

step "Checking the $SITE app"
ok=0
for _ in $(seq 1 30); do
  if remote "curl -fsS -m 5 http://$API/api/v1/health >/dev/null"; then ok=1; break; fi
  sleep 2
done
[ "$ok" = 1 ] || fail "The API didn't come back after the restart. On the server: sudo journalctl -u $SVC -n 80"

echo
# Which code this site runs, for promote.sh and the admin app's publish window.
printf '%s\n%s\n' "$COMMIT" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" | remote "cat > ~/$B_DIR/.release" || true

[ "$NEXT_OK" = 1 ] && next_check "$API" \
  || fail "The app was published to the $SITE site, but its Next.js shop server isn't answering, so Next.js shops show their template. On the server: sudo journalctl -u $N_SVC -n 80"

echo
echo "Published $COMMIT to the $SITE site: $URL"
[ "$SITE" = development ] && echo "Check it there, then make it live with: ./deploy/live/promote.sh"
status done "Published to $SITE"
