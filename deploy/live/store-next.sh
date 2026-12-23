# shellcheck shell=bash
# The Next.js shop server (storefront-next/), installed and updated by publish.sh and promote.sh,
# which source this file after env.sh. Each site has its own: folder, service, port and secret.
#
# On the server it is a systemd service with a throwaway user: it can't write files, read home
# folders (keys, the API's .env) or reach anything but this machine. It listens on 127.0.0.1 only.
# Visitors never talk to it: the API sends it the pages of shops whose front end is Next.js
# (backend/app/services/storefront_next.py), so nginx needs no change. If it is down, those shops
# show their template.

NEXT_BUILD="$ROOT/.dev/next-build"

# Build on this computer, in a copy, so a shop server running here (./dev.sh) isn't disturbed and
# local files (.env.local) never reach the server.
next_build() {
  mkdir -p "$NEXT_BUILD/storefront-templates" "$NEXT_BUILD/backend/app/storefront_builtin" \
    && rsync -a --delete --exclude node_modules/ --exclude .next/ --exclude '.env*' --exclude .DS_Store \
         storefront-next/ "$NEXT_BUILD/storefront-next/" \
    && rsync -a --delete storefront-templates/_kit/ "$NEXT_BUILD/storefront-templates/_kit/" \
    && cp backend/app/storefront_builtin/emosim.zip "$NEXT_BUILD/backend/app/storefront_builtin/" \
    && (cd "$NEXT_BUILD/storefront-next" && export NEXT_TELEMETRY_DISABLED=1 && rm -rf .next \
        && npm ci --no-audit --no-fund >/dev/null && npm run build \
        && cp -r .next/static .next/standalone/.next/static && cp -r public .next/standalone/public) \
    && [ -f "$NEXT_BUILD/storefront-next/.next/standalone/server.js" ]
}

# Copy the build next to the running one; next_install swaps them. Args: folder on the server.
next_upload() {
  remote "sudo mkdir -p $1.new" \
    && rsync -rlptz --delete --exclude .DS_Store --rsync-path="sudo rsync" -e "$RSYNC_SSH" \
         "$NEXT_BUILD/storefront-next/.next/standalone/" "$TARGET:$1.new/"
}

# Swap in <folder>.new, (re)write the service, give the API its address and secret, start it.
# The API reads its .env only at start: restart it after this.
# Args: folder service host:port api_host:port backend_dir
next_install() {
  {
    printf 'DIR=%q SVC=%q ADDR=%q API=%q B_DIR=%q\n' "$1" "$2" "$3" "$4" "$5"
    cat <<'REMOTE'
set -euo pipefail
PORT="${ADDR##*:}"
[ -f "$DIR.new/server.js" ] || { echo "The new Next.js build isn't on the server." >&2; exit 1; }

find_node() {  # Next.js 16 needs Node.js 20.9 or newer; from system folders only
  local n
  for n in /usr/bin/node-24 /usr/bin/node-22 /usr/bin/node /usr/local/bin/node; do
    if [ -x "$n" ] && "$n" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>20||(a===20&&b>=9)?0:1)'; then
      echo "$n"; return 0
    fi
  done
  return 1
}
if ! NODE="$(find_node)"; then
  echo "--> Installing Node.js 22"
  sudo dnf install -y nodejs22 >/dev/null
  NODE="$(find_node)" || { echo "Node.js 22 couldn't be installed." >&2; exit 1; }
fi
echo "    Node.js $("$NODE" -v) ($NODE)"

if ! sudo systemctl is-active -q "$SVC" && [ -n "$(sudo ss -ltnH "sport = :$PORT")" ]; then
  echo "Port $PORT is already used by another program on the server." >&2; exit 1
fi

# The secret shared with this site's API: made once, in a file only root can read.
SECRETS="/etc/$SVC.env"
if ! sudo grep -qE '^NEXTJS_STORE_SECRET=[0-9a-f]{64}$' "$SECRETS" 2>/dev/null; then
  sudo install -m 600 -o root -g root /dev/null "$SECRETS"
  printf 'NEXTJS_STORE_SECRET=%s\n' "$(openssl rand -hex 32)" | sudo tee "$SECRETS" >/dev/null
fi

sudo tee "/etc/systemd/system/$SVC.service" >/dev/null <<UNIT
[Unit]
Description=KK BSS Next.js shop server ($SVC)
After=network.target

[Service]
DynamicUser=true
WorkingDirectory=$DIR
Environment=NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=${ADDR%:*} PORT=$PORT
Environment=KK_API_URL=http://$API NODE_OPTIONS=--max-old-space-size=256
EnvironmentFile=$SECRETS
ExecStart=$NODE server.js
Restart=always
RestartSec=2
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
IPAddressDeny=any
IPAddressAllow=localhost

[Install]
WantedBy=multi-user.target
UNIT

sudo chown -R root:root "$DIR.new" && sudo chmod -R a+rX,go-w "$DIR.new"
sudo rm -rf "$DIR.old"
if [ -d "$DIR" ]; then sudo mv "$DIR" "$DIR.old"; fi
sudo mv "$DIR.new" "$DIR"
sudo systemctl daemon-reload
sudo systemctl enable "$SVC" >/dev/null 2>&1
sudo systemctl restart "$SVC"

up() {
  for _ in $(seq 1 30); do
    curl -fsS -m 3 "http://$ADDR/api/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}
if ! up; then
  sudo journalctl -u "$SVC" -n 30 --no-pager >&2 || true
  if [ -d "$DIR.old" ]; then
    sudo rm -rf "$DIR"; sudo mv "$DIR.old" "$DIR"; sudo systemctl restart "$SVC"
    echo "The new Next.js build didn't start; the one before is back." >&2
  fi
  exit 1
fi
sudo rm -rf "$DIR.old"

# Written beside the old settings, then swapped in whole; the mode (600) stays.
cd ~/"$B_DIR"
umask 077
{ grep -vE '^(NEXTJS_STORE_URL|NEXTJS_STORE_SECRET)=' .env || true
  printf 'NEXTJS_STORE_URL=http://%s\n' "$ADDR"
  sudo cat "$SECRETS"; } > .env.next-new
if cmp -s .env .env.next-new; then rm -f .env.next-new; else
  chmod --reference=.env .env.next-new; mv .env.next-new .env
fi
echo "    $SVC runs on $ADDR"
REMOTE
  } | remote "bash -s"
}

# The site's API reaches its Next.js server: a file only that server has comes back through it.
next_check() {  # api_host:port
  remote "curl -fsS -m 10 -o /dev/null http://$1/store-api/v1/next/theme/emosim/build/emosim.css"
}
