#!/usr/bin/env bash
# Runs a throwaway copy of the server with sample files. `demo.sh down` removes it again.
set -euo pipefail
# Docker would read the lines pasted after this command.
exec </dev/null

root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
project=dropkiln-demo
volume=${project}_artifacts-data
export DEMO_PORT=${DEMO_PORT:-3210}

# --env-file keeps the .env of a real install in this folder out of the demo.
compose() {
  docker compose --project-directory "$root" --env-file /dev/null -p "$project" \
    -f "$root/examples/local-demo/compose.yml" "$@"
}

fail() {
  echo "$1" >&2
  exit 1
}

# Containers and volumes in the demo's Compose project. Extra arguments narrow the search.
existing() {
  docker ps -aq --filter "label=com.docker.compose.project=$project" "$@"
  docker volume ls -q --filter "label=com.docker.compose.project=$project" "$@"
}

action=${1:-up}
if [[ $# -gt 1 || ( "$action" != up && "$action" != down ) ]]; then
  fail "Usage: bash examples/local-demo/demo.sh [down]"
fi
if ! [[ "$DEMO_PORT" =~ ^[1-9][0-9]{0,4}$ ]] || (( DEMO_PORT > 65535 )); then
  fail "DEMO_PORT must be a number from 1 to 65535."
fi
command -v docker >/dev/null || fail "Docker is not installed. The demo needs Docker with Compose."
docker compose version >/dev/null 2>&1 || fail "This Docker has no Compose plugin. The demo needs it."
docker info >/dev/null 2>&1 || fail "Docker is not running. Start it, then run this again."

# An install cloned into a folder named dropkiln-demo has the same project name.
if [[ "$(existing)" != "$(existing --filter label=dropkiln.demo)" ]]; then
  fail "Something else uses the Compose project name $project. Nothing was changed."
fi
# A volume that Compose did not make has no project label, but Compose would still use it.
if [[ -n "$(docker volume ls -q --filter "name=^$volume\$")" && -z "$(docker volume ls -q --filter "name=^$volume\$" --filter label=dropkiln.demo)" ]]; then
  fail "The Docker volume $volume exists and is not from this demo. Nothing was changed."
fi

if [[ "$action" == down ]]; then
  ARTIFACTS_API_KEY=unused compose down --volumes --rmi local
  # Every update of the app left the image before it.
  for image in $(docker image ls -q --filter label=dropkiln.demo | sort -u); do
    docker image rm "$image" >/dev/null
  done
  echo "The demo is gone: container, network, files and image."
  exit 0
fi

command -v openssl >/dev/null || fail "OpenSSL is not installed. The demo uses it to make a key."
if [[ "$(ARTIFACTS_API_KEY=unused compose port artifacts 3000 2>/dev/null)" != "127.0.0.1:$DEMO_PORT" ]] &&
  (exec 3<>"/dev/tcp/127.0.0.1/$DEMO_PORT") 2>/dev/null; then
  fail "Port $DEMO_PORT is in use. Pick another one: DEMO_PORT=$((DEMO_PORT + 1)) bash examples/local-demo/demo.sh"
fi

# A new key on every start also gives a new container, so the files below land in an empty folder.
ARTIFACTS_API_KEY=$(openssl rand -hex 32)
export ARTIFACTS_API_KEY
compose up -d --build
compose exec -T artifacts mkdir demo
for source in examples/local-demo/. examples/private-handoff/print-queue.html examples/playwright-report/shop; do
  compose --progress quiet cp "$root/$source" artifacts:/app/demo/
done
compose exec -T artifacts node demo/seed.mjs
