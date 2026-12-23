#!/usr/bin/env bash
# Make the development site's version live: copies exactly the code, admin app and Next.js
# shop server running on development (checked and approved there) to the live site, with a live database backup first
# and live's migrations after. Nothing is taken from this computer. Live's data, settings (.env),
# uploads and shops stay as they are.
#
# Run from the repo root: ./deploy/live/promote.sh        (asks you to type PROMOTE)
# Options: --yes skips the question (the admin app's "Make live" button uses it).
# With KK_PUBLISH_STATUS=<file> it writes its progress there as JSON, like publish.sh.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
STATUS_FILE="${KK_PUBLISH_STATUS:-}"
YES=0
[ "${1:-}" = "--yes" ] && YES=1
COMMIT=""
status() {  # state step error
  [ -n "$STATUS_FILE" ] || return 0
  local done_at=null pc=""
  if [ "$1" = done ]; then done_at="$(date +%s)"; pc="$COMMIT"; fi
  printf '{"state":"%s","step":"%s","error":"%s","commit":"%s","target":"live (%s)","at":%s,"published_commit":"%s","published_at":%s}\n' \
    "$1" "${2:-}" "${3:-}" "$COMMIT" "${LIVE_URL:-}" "$(date +%s)" "$pc" "$done_at" > "$STATUS_FILE.tmp"
  mv "$STATUS_FILE.tmp" "$STATUS_FILE"
}
step() { printf '\n\033[1;35m==> %s\033[0m\n' "$1"; status publishing "$1"; }
fail() { echo "Promote stopped: $1" >&2; status failed "" "$1"; exit 1; }

# shellcheck source=deploy/live/env.sh
. "$ROOT/deploy/live/env.sh" || fail "aws/live.conf is incomplete."
# shellcheck source=deploy/live/store-next.sh
. "$ROOT/deploy/live/store-next.sh"
[ -n "$DEV_DOMAIN" ] || fail "No development site in aws/live.conf (DEV_DOMAIN). Publish goes straight to live."
[ -f "$LIVE_KEY" ] || fail "The server key $LIVE_KEY isn't on this computer."

step "Checking the development site"
remote "echo connected" >/dev/null 2>&1 || fail "Can't sign in to $TARGET over SSH."
remote "curl -fsS -m 5 http://$DEV_API/api/v1/health >/dev/null" \
  || fail "The development site isn't healthy, so there is nothing safe to make live."
COMMIT="$(remote "head -1 ~/$DEV_BACKEND_DIR/.release 2>/dev/null" | tr -d '"\\' | cut -c1-120)"
LIVE_NOW="$(remote "head -1 ~/$LIVE_BACKEND_DIR/.release 2>/dev/null" | tr -d '"\\' | cut -c1-120)"
echo "Development runs: ${COMMIT:-unknown}"
echo "Live runs:        ${LIVE_NOW:-unknown}"
[ -n "$COMMIT" ] || fail "Development has no published version yet. Run ./deploy/live/publish.sh first."
remote "sudo test -f $DEV_NEXT_DIR/server.js" && next_check "$DEV_API" \
  || fail "The development site's Next.js shop server isn't running. Publish again first (nothing was changed on live)."
# Not "already live" while live's Next.js server is missing or down: this run puts it right.
if [ "$COMMIT" = "$LIVE_NOW" ] && next_check "$LIVE_API" 2>/dev/null; then echo "Live already runs this version."; status done "Already live"; exit 0; fi

if [ "$YES" != 1 ]; then
  printf '\nMake this version live on %s? Type PROMOTE to go on: ' "$LIVE_URL"
  read -r answer
  [ "$answer" = PROMOTE ] || { echo "Nothing changed."; status idle; exit 1; }
fi

step "Backing up the live database"
remote "cd ~/$LIVE_BACKEND_DIR && set -a && . ./.env && set +a && mkdir -p ~/kkbss/publish-backups \
  && MYSQL_PWD=\"\$DB_PASSWORD\" mysqldump --single-transaction --no-tablespaces -h \"\${DB_HOST:-127.0.0.1}\" \
     -P \"\${DB_PORT:-3306}\" -u \"\$DB_USER\" \"\$DB_NAME\" | gzip > ~/kkbss/publish-backups/before-promote-\$(date +%Y%m%d-%H%M%S).sql.gz \
  && ls -1t ~/kkbss/publish-backups/*.sql.gz | tail -n +6 | xargs -r rm -f" \
  || fail "Backing up the live database failed (nothing was changed on live)."

step "Copying the API code from development to live"
remote "rsync -a --delete $(printf "%q " "${BACKEND_EXCLUDES[@]}") ~/$DEV_BACKEND_DIR/ ~/$LIVE_BACKEND_DIR/" \
  || fail "Copying the code on the server failed."

step "Updating live packages and database"
remote "cd ~/$LIVE_BACKEND_DIR && export PATH=\$HOME/.local/bin:\$HOME/.cargo/bin:\$PATH \
  && uv sync --no-dev --frozen && uv run python -m app.cli migrate" \
  || fail "Updating packages or the live database failed. A backup from just before is in ~/kkbss/publish-backups."

# As in publish.sh: the rest goes on, and the run ends with the error.
step "Installing the live Next.js shop server"
NEXT_OK=1
{ remote "sudo mkdir -p $LIVE_NEXT_DIR.new && sudo rsync -a --delete $DEV_NEXT_DIR/ $LIVE_NEXT_DIR.new/" \
  && next_install "$LIVE_NEXT_DIR" "$LIVE_NEXT_SERVICE" "$LIVE_NEXT" "$LIVE_API" "$LIVE_BACKEND_DIR"; } || NEXT_OK=0

step "Restarting the live API"
remote "sudo systemctl restart $LIVE_SERVICE" || fail "Restarting $LIVE_SERVICE failed."

step "Copying the admin app from development to live"
remote "sudo rsync -a --delete $DEV_WEB_DIR/ $LIVE_WEB_DIR/" || fail "Copying the admin app failed."

step "Checking the live app"
ok=0
for _ in $(seq 1 30); do
  if remote "curl -fsS -m 5 http://$LIVE_API/api/v1/health >/dev/null"; then ok=1; break; fi
  sleep 2
done
[ "$ok" = 1 ] || fail "The live API didn't come back after the restart. On the server: sudo journalctl -u $LIVE_SERVICE -n 80"
[ "$NEXT_OK" = 1 ] && next_check "$LIVE_API" \
  || fail "Live runs the new version, but its Next.js shop server isn't answering, so Next.js shops show their template. On the server: sudo journalctl -u $LIVE_NEXT_SERVICE -n 80"

echo
echo "Live ($LIVE_URL) now runs: $COMMIT"
status done "Live"
