#!/usr/bin/env bash
# One window for local work: refresh the code, then run the API (:8000), the admin app (:5173)
# and the Next.js shop server (:3000) together. Ctrl+C stops all three.
#
#   ./dev.sh            pull the combined branch, update everything, start
#   ./dev.sh --no-pull  start with the code as it is (still updates packages and the database)
#   ./dev.sh --quick    start only: no pull, no installs, no migrations, no Next.js rebuild
#
# Settings come from backend/.env (database, APP_SECRET_KEY, NEXTJS_STORE_URL and
# NEXTJS_STORE_SECRET). Anything already listening on 8000, 5173 or 3000 is stopped first.
set -euo pipefail

BRANCH=claude/project-thread-3pekhg
ROOT="$(cd "$(dirname "$0")" && pwd)"
PULL=1
QUICK=0
for a in "$@"; do
  case "$a" in
    --no-pull) PULL=0 ;;
    --quick) PULL=0; QUICK=1 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "Unknown option: $a (try --help)"; exit 1 ;;
  esac
done

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
cd "$ROOT"

if [ "$PULL" = 1 ]; then
  step "Pulling $BRANCH"
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "You have uncommitted changes in tracked files, so nothing was pulled:"
    git status --short --untracked-files=no
    echo "Commit or stash them, or run ./dev.sh --no-pull."
    exit 1
  fi
  git fetch origin "$BRANCH"
  git checkout -q -B "$BRANCH" "origin/$BRANCH"
  git log --oneline -1
fi

if [ "$QUICK" = 0 ]; then
  step "Backend: packages and database"
  (cd backend && uv sync && uv run python -m app.cli migrate)
  step "Admin app: packages"
  (cd frontend && npm install --no-audit --no-fund)
  step "Next.js shop server: packages and build"
  (cd storefront-next && npm install --no-audit --no-fund && npm run build)
fi

SECRET="$(grep -E '^NEXTJS_STORE_SECRET=' backend/.env 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '"' || true)"

step "Stopping anything on ports 8000, 5173 and 3000"
for port in 8000 5173 3000; do
  pids="$(lsof -ti "tcp:$port" -sTCP:LISTEN 2>/dev/null || true)"
  [ -n "$pids" ] && kill $pids 2>/dev/null && echo "stopped port $port"
done
sleep 1

# Each server's output gets a coloured tag; Ctrl+C (or one of them stopping) stops them all.
run() {
  local tag="$1" colour="$2"; shift 2
  ( "$@" 2>&1 | while IFS= read -r line; do printf '\033[%sm[%s]\033[0m %s\n' "$colour" "$tag" "$line"; done ) &
}
trap 'trap - INT TERM EXIT; echo; echo "Stopping..."; kill 0 2>/dev/null' INT TERM EXIT

step "Starting (Ctrl+C stops everything)"
run api 32 bash -c "cd '$ROOT/backend' && exec uv run uvicorn --factory app.main:factory --reload --port 8000"
run admin 35 bash -c "cd '$ROOT/frontend' && exec npm run dev"
if [ -d storefront-next/.next/standalone ]; then
  run next 36 bash -c "cd '$ROOT/storefront-next' && KK_API_URL=http://127.0.0.1:8000 NEXTJS_STORE_SECRET='$SECRET' exec npm start"
else
  echo "Next.js shop server not built yet: run ./dev.sh without --quick once."
fi

sleep 8
echo
echo "Admin app:  http://localhost:5173"
echo "API:        http://localhost:8000"
[ -n "$SECRET" ] || echo "Note: NEXTJS_STORE_SECRET isn't in backend/.env, so Next.js shops show their template."
wait
