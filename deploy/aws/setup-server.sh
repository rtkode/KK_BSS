#!/usr/bin/env bash
# Run once on a fresh Ubuntu 24.04 EC2 server, as the ubuntu user:
#   curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/<branch>/deploy/aws/setup-server.sh | bash -s -- <git-url> <branch>
# or copy it over and run:  bash setup-server.sh <git-url> <branch>
# Installs Docker, a 2 GB swap file and the MySQL client, then checks out the code in ~/kkbss.
set -euo pipefail
REPO="${1:?git URL of the repository}"
BRANCH="${2:-main}"

sudo apt-get update -y
sudo apt-get install -y ca-certificates curl git mysql-client-core-8.0 unattended-upgrades
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER"
fi
if [ ! -f /swapfile ]; then
  sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
  sudo mkswap /swapfile && sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
fi

if [ ! -d ~/kkbss ]; then
  git clone --branch "$BRANCH" "$REPO" ~/kkbss
fi
cd ~/kkbss
[ -f .env ] || cp deploy/aws/env.aws.example .env
chmod 600 .env
echo
echo "Done. Next: edit ~/kkbss/.env, then log out and back in and run:"
echo "  cd ~/kkbss && deploy/aws/deploy.sh"
