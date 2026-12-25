#!/usr/bin/env bash
# Runs a throwaway copy of the server with sample files. `demo.sh down` removes it again.
set -euo pipefail
# Docker would read the lines pasted after this command.
exec </dev/null

root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
project=dropkiln-demo
# compose.yml puts this label on everything it makes.
mine=label=dropkiln.demo=$project
# The older builder ignores Dockerfile.dockerignore, and this Compose switch changes the names.
export DOCKER_BUILDKIT=1
unset COMPOSE_COMPATIBILITY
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

# Everything with the demo's names or Compose project. A filter as argument narrows it. Fails when
# Docker cannot answer, because an empty answer would read as "nothing of anybody else's".
existing() {
  local label=label=com.docker.compose.project=$project
  docker ps -aq --filter "$label" "$@" &&
    docker ps -aq --filter "name=^/?$project-artifacts-1\$" "$@" &&
    docker volume ls -q --filter "$label" "$@" &&
    docker volume ls -q --filter "name=^${project}_artifacts-data\$" "$@" &&
    docker network ls -q --filter "$label" "$@" &&
    docker network ls -q --filter "name=^${project}_default\$" "$@" &&
    docker image ls -q "$@" "$project-artifacts"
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

# Compose would use and remove whatever has these names, whoever made it.
all=$(existing) || fail "Docker did not answer. Nothing was changed."
ours=$(existing --filter "$mine") || fail "Docker did not answer. Nothing was changed."
if [[ "$all" != "$ours" ]]; then
  fail "Docker has something named $project that is not from this demo. Nothing was changed."
fi

if [[ "$action" == down ]]; then
  ARTIFACTS_API_KEY=unused compose down --volumes
  # Not --rmi, which also removes an image that somebody built from this one.
  if [[ -n "$(docker image ls -q "$project-artifacts")" ]]; then
    docker image rm "$project-artifacts" >/dev/null
  fi
  # Every update of the app left the image before it, without a name.
  images=$(docker image ls -q --filter dangling=true --filter "$mine")
  for image in $images; do
    docker image rm "$image" >/dev/null || echo "Image $image stays, because another image uses it."
  done
  left=$(existing) || fail "Docker did not answer. Run this again to see if anything is left."
  [[ -z "$left" ]] || fail "Part of the demo is still there. Something may be using it. Run this again."
  echo "The demo is gone: container, network, files and images."
  exit 0
fi

command -v openssl >/dev/null || fail "OpenSSL is not installed. The demo uses it to make a key."
if [[ "$(ARTIFACTS_API_KEY=unused compose port artifacts 3000 2>/dev/null)" != "127.0.0.1:$DEMO_PORT" ]] &&
  (exec 3<>"/dev/tcp/127.0.0.1/$DEMO_PORT") 2>/dev/null; then
  fail "Port $DEMO_PORT is in use. Pick another one: DEMO_PORT=$((DEMO_PORT + 1)) bash examples/local-demo/demo.sh"
fi

ARTIFACTS_API_KEY=$(openssl rand -hex 32)
export ARTIFACTS_API_KEY
compose up -d --build
compose exec -T artifacts node examples/local-demo/seed.mjs
