#!/usr/bin/env bash
set -euo pipefail

if (( $# < 2 )); then
  echo "Usage: $0 IMAGE TAG [TAG ...]" >&2
  exit 2
fi
image=$1
shift

remove_container() {
  if [[ -s "$cidfile" ]]; then
    docker rm -fv "$(<"$cidfile")" >/dev/null || return 1
    rm "$cidfile"
  fi
}

cleanup() {
  result=$?
  trap '' INT TERM
  remove_container || result=1
  rm -rf "$config"
  if (( result != 0 )); then
    echo "Signed-out image check failed for $ref ($step)" >&2
  fi
  exit "$result"
}

wait_for_health() {
  base="http://$(docker port "$id" 3000/tcp)"
  for ((i=0; i<60; i++)); do
    if curl -fs --max-time 2 "$base/healthz" >/dev/null; then return; fi
    sleep 0.5
  done
  echo "Timed out waiting for /healthz" >&2
  return 1
}

ref=$image:$1
step=setup
config=$(mktemp -d "${TMPDIR:-/tmp}/dkd-image.XXXXXXXX")
cidfile="$config/cid"
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Resolve the active socket before hiding the user's Docker config (e.g. OrbStack).
host=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
unset DOCKER_CONTEXT DOCKER_AUTH_CONFIG
export DOCKER_HOST="$host"
docker_bin=$(command -v docker)
export DOCKER_CONFIG="$config"

for tag in "$@"; do
  ref=$image:$tag
  step=pull
  echo "Pulling $ref signed out"
  # An empty config can still discover a system credential helper on PATH.
  PATH="$config" "$docker_bin" pull "$ref"

  step=start
  name="dkd-check-$(openssl rand -hex 8)"
  export ARTIFACTS_API_KEY
  ARTIFACTS_API_KEY=$(openssl rand -hex 32)
  # Let Docker record the ID before handling an interrupt. The image creates an anonymous /data volume.
  (
    trap '' INT TERM
    docker create --pull=never --name "$name" --cidfile "$cidfile" \
      -p 127.0.0.1::3000 -e ARTIFACTS_API_KEY "$ref" >/dev/null
  )
  id=$(<"$cidfile")
  docker start "$id" >/dev/null
  wait_for_health

  step=publish
  curl -fsS --max-time 15 "$base/api/artifacts" \
    -H "Authorization: Bearer $ARTIFACTS_API_KEY" -H 'Content-Type: application/json' \
    -d '{"type":"html","slug":"image-check","content":"<h1>persisted</h1>","visibility":"public"}' >/dev/null

  step=restart
  docker restart -t 2 "$id" >/dev/null
  wait_for_health
  step=readback
  content=$(curl -fsS --max-time 15 "$base/a/image-check?raw=1")
  [[ "$content" == '<h1>persisted</h1>' ]]

  step=cleanup
  remove_container
  echo "$ref passed /healthz, publish, restart and readback"
done
