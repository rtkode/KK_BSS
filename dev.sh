#!/usr/bin/env bash
# One window for local work: refresh the code, then run the API (:8000), the admin app (:5173)
# and the Next.js shop server (:3000) together. Ctrl+C stops all three.
#
#   ./dev.sh            pull the combined branch, update everything, start
#   ./dev.sh --no-pull  start with the code as it is (still updates packages and the database)
#   ./dev.sh --quick    start only: no pull, no installs, no migrations, no Next.js rebuild
#
# While it runs, the super admin's "Update the app" (account menu) asks it to pull and update
# again: it does so here, in this window, then restarts the three servers and the page reloads.
# That button exists only for an API started by this script (DEV_TOOLS_DIR), never on a server.
# With aws/live.conf on this computer there is also "Publish to live": it runs
# deploy/live/publish.sh here, which copies this code to the live server and restarts it there.
# "Run updates" (Settings) runs the server setup scripts listed in setup_script() below.
#
# Settings come from backend/.env (database, APP_SECRET_KEY). The API is told where the Next.js
# shop server is (NEXTJS_STORE_URL, NEXTJS_STORE_SECRET) without anything to set up.
# Anything already listening on 8000, 5173 or 3000 is stopped first.
set -uo pipefail

BRANCH="${KK_BRANCH:-claude/project-thread-3pekhg}"
ROOT="$(cd "$(dirname "$0")" && pwd)"
DEV="$ROOT/.dev"
PULL=1
QUICK=0
for a in "$@"; do
  case "$a" in
    --no-pull) PULL=0 ;;
    --quick) PULL=0; QUICK=1 ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    *) echo "Unknown option: $a (try --help)"; exit 1 ;;
  esac
done

cd "$ROOT"
# A pulled dev.sh only takes effect when this script starts again: "Update the app" restarts
# it (exec) when the pull changed it, so new buttons such as "Publish to live" appear.
SELF_SUM="$(cksum < "$ROOT/dev.sh")"
mkdir -p "$DEV"
rm -f "$DEV/update-request" "$DEV/publish-request" "$DEV/promote-request" "$DEV/setup-request"
LOG="$DEV/update.log"

# "Publish to live" shows only when this computer knows the live server (aws/live.conf).
# publish.json keeps the last publish; a publish cut off by Ctrl+C is shown as stopped.
# With a development site (DEV_DOMAIN in aws/live.conf) publish goes there and promote.json
# adds "Make live" (deploy/live/promote.sh).
has_dev() { grep -q '^ *DEV_DOMAIN=[^ ]' aws/live.conf 2>/dev/null; }
for job in publish promote; do
  if [ -f aws/live.conf ] && { [ "$job" = publish ] || has_dev; }; then
    if [ -f "$DEV/$job.json" ]; then
      grep -q '"state":"publishing"' "$DEV/$job.json" && sed -i.bak 's/"state":"publishing"/"state":"failed"/; s/"error":""/"error":"Stopped before it finished."/' "$DEV/$job.json" \
        && rm -f "$DEV/$job.json.bak"
    else
      echo '{"state":"idle"}' > "$DEV/$job.json"
    fi
  else
    rm -f "$DEV/$job.json"
  fi
done

# "Run updates" in Settings: the server setup scripts, also only with aws/live.conf. The app asks
# by name and only these names run; anything else in the request is refused.
setup_script() {
  case "$1" in
    shop-domains) echo ./deploy/live/shop-domains.sh ;;
    https) echo ./deploy/live/https.sh ;;
    shop-https) echo ./deploy/live/shop-https.sh ;;
    *) return 1 ;;
  esac
}
setup_status() {  # state name
  printf '{"state":"%s","current":"%s","at":%s}\n' "$1" "${2:-}" "$(date +%s)" > "$DEV/setup.json.tmp"
  mv "$DEV/setup.json.tmp" "$DEV/setup.json"
}
run_setup() {  # names, in order; stops at the first that fails
  local name script
  : > "$DEV/setup.log"
  for name in "$@"; do
    if ! script="$(setup_script "$name")"; then
      echo "Not a known setup script; nothing was run for it." | tee -a "$DEV/setup.log"
      setup_status failed; return 1
    fi
    setup_status running "$name"
    printf '\n$ %s\n' "$script" | tee -a "$DEV/setup.log"
    if "$script" < /dev/null 2>&1 | tee -a "$DEV/setup.log"; then
      echo "ok $(date +%s)" > "$DEV/setup-$name.last"
    else
      echo "failed $(date +%s)" > "$DEV/setup-$name.last"
      setup_status failed "$name"; return 1
    fi
  done
  setup_status done
}
if [ -f aws/live.conf ]; then
  if grep -q '"state":"running"' "$DEV/setup.json" 2>/dev/null; then
    echo "Stopped before it finished." >> "$DEV/setup.log"
    cut_off="$(sed -n 's/.*"current":"\([a-z-]*\)".*/\1/p' "$DEV/setup.json")"
    setup_status failed "$cut_off"
    setup_script "$cut_off" >/dev/null && echo "failed $(date +%s)" > "$DEV/setup-$cut_off.last"
  fi
  [ -f "$DEV/setup.json" ] || setup_status idle
else
  rm -f "$DEV/setup.json"
fi

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; echo "==> $*" >> "$LOG"; }

# What the app's update window shows: state idle|updating|restarting|failed, the step, the commit.
status() {
  local commit
  commit="$(git log -1 --format='%h %s' 2>/dev/null | tr -d '"\\' | cut -c1-120)"
  printf '{"state":"%s","step":"%s","error":"%s","commit":"%s","branch":"%s","at":%s}\n' \
    "$1" "${2:-}" "${3:-}" "$commit" "$BRANCH" "$(date +%s)" > "$DEV/status.json.tmp"
  mv "$DEV/status.json.tmp" "$DEV/status.json"
}

# Run a command, its output both here and in the update log.
logged() { "$@" 2>&1 | tee -a "$LOG"; }

# Pull and update everything. $1 = 1 to pull. Returns 1 (status "failed") on the first error.
refresh() {
  : > "$LOG"
  if [ "$1" = 1 ]; then
    step "Pulling $BRANCH"; status updating "Getting the latest code"
    if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
      logged git status --short --untracked-files=no
      echo "Uncommitted changes in tracked files: commit or stash them first." | tee -a "$LOG"
      status failed "" "You have uncommitted changes in the code on this computer, so nothing was pulled."
      return 1
    fi
    { logged git fetch origin "$BRANCH" && logged git checkout -B "$BRANCH" "origin/$BRANCH"; } \
      || { status failed "" "The latest code couldn't be pulled."; return 1; }
    git log --oneline -1 | tee -a "$LOG"
  fi
  step "Backend: packages and database"; status updating "Updating the backend and the database"
  (cd backend && logged uv sync && logged uv run python -m app.cli migrate) \
    || { status failed "" "Updating the backend or the database failed."; return 1; }
  step "Admin app: packages"; status updating "Updating the admin app"
  (cd frontend && logged npm install --no-audit --no-fund) \
    || { status failed "" "Installing the admin app's packages failed."; return 1; }
  step "Next.js shop server: packages and build"; status updating "Building the Next.js shop server"
  (cd storefront-next && logged npm install --no-audit --no-fund && logged npm run build) \
    || { status failed "" "Building the Next.js shop server failed."; return 1; }
  return 0
}

listening() { lsof -ti "tcp:$1" -sTCP:LISTEN 2>/dev/null || true; }

SERVERS=""
kill_tree() {
  local c
  for c in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$c"; done
  kill "$1" 2>/dev/null
}

stop_servers() {
  # The servers this script started (with everything they started), then anything else on
  # the three ports.
  for pid in $SERVERS; do kill_tree "$pid"; done
  SERVERS=""
  for port in 8000 5173 3000; do
    pids="$(listening "$port")"
    if [ -n "$pids" ]; then kill $pids 2>/dev/null; echo "stopped port $port"; fi
  done
  for _ in $(seq 1 20); do
    [ -z "$(listening 8000)$(listening 5173)$(listening 3000)" ] && return 0
    sleep 0.5
  done
}

# Each server's output gets a coloured tag.
run() {
  local tag="$1" colour="$2"; shift 2
  ( "$@" 2>&1 | while IFS= read -r line; do printf '\033[%sm[%s]\033[0m %s\n' "$colour" "$tag" "$line"; done ) &
  SERVERS="$SERVERS $!"
}

start_servers() {
  # The secret the API and the Next.js shop server share: made once for this computer.
  [ -s "$DEV/next-secret" ] || (umask 077; openssl rand -hex 32 > "$DEV/next-secret")
  local secret
  secret="$(cat "$DEV/next-secret")"
  run api 32 bash -c "cd '$ROOT/backend' && DEV_TOOLS_DIR='$DEV' NEXTJS_STORE_URL=http://127.0.0.1:3000 NEXTJS_STORE_SECRET='$secret' exec uv run uvicorn --factory app.main:factory --reload --port 8000"
  run admin 35 bash -c "cd '$ROOT/frontend' && exec npm run dev"
  if [ -d storefront-next/.next/standalone ]; then
    run next 36 bash -c "cd '$ROOT/storefront-next' && KK_API_URL=http://127.0.0.1:8000 NEXTJS_STORE_SECRET='$secret' exec npm start"
  else
    echo "Next.js shop server not built yet: run ./dev.sh without --quick once."
  fi
}

trap 'trap - INT TERM EXIT; echo; echo "Stopping..."; rm -f "$DEV/status.json"; kill 0 2>/dev/null' INT TERM EXIT

if [ "$QUICK" = 0 ]; then
  refresh "$PULL" || { echo "Stopped: see the messages above."; exit 1; }
fi

step "Stopping anything on ports 8000, 5173 and 3000"
stop_servers
step "Starting (Ctrl+C stops everything)"
start_servers
status idle
sleep 6
echo
echo "Admin app:  http://localhost:5173"
echo "API:        http://localhost:8000"

# Wait for "Update the app", "Publish to live" or "Run updates" in the admin app (each leaves a request file).
while true; do
  sleep 2
  # aws/live.conf added or removed while running: show or hide "Publish to live".
  if [ -f aws/live.conf ]; then
    [ -f "$DEV/publish.json" ] || echo '{"state":"idle"}' > "$DEV/publish.json"
    [ -f "$DEV/setup.json" ] || setup_status idle
  else
    rm -f "$DEV/publish.json" "$DEV/setup.json"
  fi
  if has_dev; then
    [ -f "$DEV/promote.json" ] || echo '{"state":"idle"}' > "$DEV/promote.json"
  else
    rm -f "$DEV/promote.json"
  fi
  if [ -f "$DEV/setup-request" ]; then
    # Read as words, never run as text: run_setup only knows the names in setup_script().
    names="$(tr -c 'a-z\n-' '?' < "$DEV/setup-request")"
    first="$(printf '%s\n' "$names" | head -1)"
    setup_script "$first" >/dev/null && setup_status running "$first"
    rm -f "$DEV/setup-request"
    set -f
    # shellcheck disable=SC2086
    run_setup $names || echo "Setup stopped: see the messages above."
    set +f
  fi
  if [ -f "$DEV/promote-request" ]; then
    rm -f "$DEV/promote-request"
    if KK_PUBLISH_STATUS="$DEV/promote.json" ./deploy/live/promote.sh --yes 2>&1 | tee "$DEV/promote.log"; then :; fi
    grep -q '"state":"publishing"' "$DEV/promote.json" 2>/dev/null \
      && sed -i.bak 's/"state":"publishing"/"state":"failed"/' "$DEV/promote.json" && rm -f "$DEV/promote.json.bak"
  fi
  if [ -f "$DEV/publish-request" ]; then
    rm -f "$DEV/publish-request"
    if KK_PUBLISH_STATUS="$DEV/publish.json" ./deploy/live/publish.sh 2>&1 | tee "$DEV/publish.log"; then :; fi
    grep -q '"state":"publishing"' "$DEV/publish.json" 2>/dev/null \
      && sed -i.bak 's/"state":"publishing"/"state":"failed"/' "$DEV/publish.json" && rm -f "$DEV/publish.json.bak"
  fi
  if [ -f "$DEV/update-request" ]; then
    rm -f "$DEV/update-request"
    if refresh 1; then
      step "Restarting the servers"; status restarting "Restarting"
      stop_servers
      if [ "$(cksum < "$ROOT/dev.sh")" != "$SELF_SUM" ]; then
        step "dev.sh changed: starting the new one"
        trap - INT TERM EXIT
        exec "$ROOT/dev.sh" --quick
      fi
      start_servers
      status idle
    else
      echo "Update failed: the servers keep running. See the messages above."
    fi
  fi
done
