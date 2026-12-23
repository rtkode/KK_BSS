#!/usr/bin/env bash
# One time: make the development site on the live server, next to live, as a copy of live.
#   - its own code folder (~/kkbss-dev/backend), API service (kkbss-dev-api on DEV_API) and
#     admin app folder (DEV_WEB_DIR), copied from live;
#   - its own databases kkbss_dev + kkbss_dev_sandbox, filled with a copy of live's data, and its
#     own MySQL user that can't touch live's databases;
#   - background jobs that reach the outside world (campaign emails, automation emails, supplier
#     usage-file imports, support inbox) are OFF on development, so testing never emails real
#     customers or imports supplier files twice. Switch any back on in its .env if needed.
#   - nginx: DEV_DOMAIN goes to the development site (http; https.sh adds the certificate).
#   - the first publish adds development's own Next.js shop server (store-next.sh).
# Live is only read (a dump of its database and a copy of its folders).
#
# Needs in aws/live.conf: DEV_DOMAIN (and the LIVE_* settings). The MySQL root password is asked
# for (or set DB_ROOT_PASSWORD). Run from the repo root: ./deploy/live/setup-dev.sh
# Running it again refuses if the development site already exists.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# shellcheck source=deploy/live/env.sh
. "$ROOT/deploy/live/env.sh"
[ -n "$DEV_DOMAIN" ] || { echo "Set DEV_DOMAIN in aws/live.conf first." >&2; exit 1; }
if [ -z "${DB_ROOT_PASSWORD:-}" ]; then
  read -rsp "MySQL root password on the server: " DB_ROOT_PASSWORD; echo
fi
DEV_PORT="${DEV_API##*:}"

echo "==> Setting up development ($DEV_DOMAIN) on $TARGET"
# Values travel on stdin, never on a command line.
{
  printf 'ROOTPW=%q\n' "$DB_ROOT_PASSWORD"
  printf 'LIVE_DIR=%q DEV_DIR=%q LIVE_WEB=%q DEV_WEB=%q LIVE_SVC=%q DEV_SVC=%q DEV_PORT=%q DEV_DOMAIN=%q\n' \
    "$LIVE_BACKEND_DIR" "$DEV_BACKEND_DIR" "$LIVE_WEB_DIR" "$DEV_WEB_DIR" "$LIVE_SERVICE" "$DEV_SERVICE" "$DEV_PORT" "$DEV_DOMAIN"
  printf 'LIVE_API_PORT=%q\n' "${LIVE_API##*:}"
  cat <<'REMOTE'
set -euo pipefail
cd ~
[ -e "$HOME/$DEV_DIR/.env" ] && { echo "Development already exists in ~/$DEV_DIR. Nothing changed." >&2; exit 1; }
free_mb=$(df -Pm ~ | awk 'NR==2{print $4}')
[ "$free_mb" -gt 1500 ] || { echo "Only ${free_mb} MB disk free; development needs about 1.5 GB. Nothing changed." >&2; exit 1; }

set -a; . "$HOME/$LIVE_DIR/.env"; set +a
LIVE_DB="$DB_NAME"; LIVE_USER_DB="$DB_USER"; LIVE_PW="$DB_PASSWORD"
DEV_PW="$(head -c 32 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 28)-Kq7_"  # MySQL's password policy wants a symbol
my() { MYSQL_PWD="$ROOTPW" mysql -uroot -h127.0.0.1 "$@"; }

echo "--> Databases kkbss_dev and kkbss_dev_sandbox, user kkbss_dev"
my -e "CREATE DATABASE kkbss_dev CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
       CREATE DATABASE kkbss_dev_sandbox CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
       CREATE USER 'kkbss_dev'@'localhost' IDENTIFIED BY '$DEV_PW';
       GRANT ALL ON kkbss_dev.* TO 'kkbss_dev'@'localhost';
       GRANT ALL ON kkbss_dev_sandbox.* TO 'kkbss_dev'@'localhost';"

echo "--> Copying live's data into kkbss_dev"
MYSQL_PWD="$LIVE_PW" mysqldump --single-transaction --no-tablespaces --routines --triggers \
  -h127.0.0.1 -u"$LIVE_USER_DB" "$LIVE_DB" | MYSQL_PWD="$DEV_PW" mysql -h127.0.0.1 -ukkbss_dev kkbss_dev
echo "    tables: $(MYSQL_PWD="$DEV_PW" mysql -N -h127.0.0.1 -ukkbss_dev -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='kkbss_dev'")"

echo "--> Code, uploads and shops"
mkdir -p "$HOME/$DEV_DIR"
rsync -a --exclude .venv --exclude __pycache__ --exclude /backups/ --exclude /publish-backups/ \
  "$HOME/$LIVE_DIR/" "$HOME/$DEV_DIR/"
# Paths and database in development's own .env.
sed -i -e "s#$HOME/$LIVE_DIR#$HOME/$DEV_DIR#g" \
  -e '/^DB_USER=/d;/^DB_PASSWORD=/d;/^DB_NAME=/d;/^SANDBOX_DB_NAME=/d;/^PUBLIC_BASE_URL=/d' \
  -e '/^CAMPAIGN_WORKER=/d;/^AUTOMATION_WORKER=/d;/^CDR_WORKER=/d;/^SERVICE_WORKER=/d' \
  -e '/^NEXTJS_STORE_URL=/d;/^NEXTJS_STORE_SECRET=/d' \
  "$HOME/$DEV_DIR/.env"
cat >> "$HOME/$DEV_DIR/.env" <<ENV
# Development site (made by deploy/live/setup-dev.sh)
DB_USER=kkbss_dev
DB_PASSWORD=$DEV_PW
DB_NAME=kkbss_dev
SANDBOX_DB_NAME=kkbss_dev_sandbox
PUBLIC_BASE_URL=http://$DEV_DOMAIN
CAMPAIGN_WORKER=false
AUTOMATION_WORKER=false
CDR_WORKER=false
SERVICE_WORKER=false
ENV
chmod 600 "$HOME/$DEV_DIR/.env"
cp "$HOME/$LIVE_DIR/.release" "$HOME/$DEV_DIR/.release" 2>/dev/null || true
(cd "$HOME/$DEV_DIR" && export PATH=$HOME/.local/bin:$HOME/.cargo/bin:$PATH && uv sync --no-dev --frozen >/dev/null)

echo "--> Service $DEV_SVC on 127.0.0.1:$DEV_PORT"
sudo sed -e "s#$HOME/$LIVE_DIR#$HOME/$DEV_DIR#g" -e "s#--port $LIVE_API_PORT#--port $DEV_PORT#" \
  -e "s#Description=.*#Description=KK BSS development API#" \
  "/etc/systemd/system/$LIVE_SVC.service" | sudo tee "/etc/systemd/system/$DEV_SVC.service" >/dev/null
grep -q -- "--port $DEV_PORT" "/etc/systemd/system/$DEV_SVC.service" \
  || { echo "Couldn't set the port in the $DEV_SVC unit; check /etc/systemd/system/$DEV_SVC.service" >&2; exit 1; }
sudo systemctl daemon-reload && sudo systemctl enable --now "$DEV_SVC"

echo "--> Admin app folder $DEV_WEB"
sudo mkdir -p "$DEV_WEB" && sudo rsync -a --delete "$LIVE_WEB/" "$DEV_WEB/"

for _ in $(seq 1 40); do curl -fsS -m 5 "http://127.0.0.1:$DEV_PORT/api/v1/health" >/dev/null 2>&1 && break; sleep 3; done
curl -fsS -m 5 "http://127.0.0.1:$DEV_PORT/api/v1/health" && echo
echo "--> Memory now:"; free -m | head -2
REMOTE
} | remote "bash -s"

echo "==> nginx: $DEV_DOMAIN -> development (http)"
"$ROOT/deploy/live/https.sh" --http-only
echo
echo "Development site ready: http://$DEV_DOMAIN (https after ./deploy/live/https.sh)"
