#!/usr/bin/env bash
# Build and (re)start the platform on the server. Safe to run again for every update:
# it pulls the branch, rebuilds and restarts; database migrations run when the API starts.
set -euo pipefail
cd "$(dirname "$0")/../.."
git pull --ff-only
docker compose -f deploy/aws/docker-compose.aws.yml --env-file .env up -d --build
docker image prune -f >/dev/null
echo "Waiting for the API..."
for _ in $(seq 1 60); do
  if docker compose -f deploy/aws/docker-compose.aws.yml --env-file .env exec -T web \
      wget -qO- http://api:8000/api/v1/health >/dev/null 2>&1; then
    echo "Up."; exit 0
  fi
  sleep 5
done
echo "The API did not answer in 5 minutes. Logs:"
docker compose -f deploy/aws/docker-compose.aws.yml --env-file .env logs --tail 80 api
exit 1
