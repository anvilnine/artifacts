#!/usr/bin/env bash
set -euo pipefail

if (( $# < 2 )); then
  echo "Usage: $0 IMAGE TAG [TAG ...]" >&2
  exit 2
fi
image=$1
shift

remove_container() {
  local created
  created=$(docker ps -aq --filter "label=dropkiln-check=$run") || return 1
  if [[ -n "$created" ]]; then docker rm -fv "$created" >/dev/null || return 1; fi
  run=
}

cleanup() {
  result=$?
  trap '' INT TERM
  if [[ -n "$run" ]] && ! remove_container; then result=1; fi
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
run=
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
  # The label marks what this run created, so cleanup never touches anything else.
  run=$(openssl rand -hex 16)
  export ARTIFACTS_API_KEY
  ARTIFACTS_API_KEY=$(openssl rand -hex 32)
  # Finish creating before handling an interrupt. The image creates an anonymous /data volume.
  id=$(
    trap '' INT TERM
    docker create --pull=never --label "dropkiln-check=$run" \
      -p 127.0.0.1::3000 -e ARTIFACTS_API_KEY "$ref"
  )
  docker start "$id" >/dev/null
  wait_for_health

  step=publish
  curl -fsS --max-time 15 "$base/api/artifacts" \
    -H "Authorization: Bearer $ARTIFACTS_API_KEY" -H 'Content-Type: application/json' \
    -d '{"type":"html","slug":"image-check","content":"<h1>persisted</h1>","visibility":"public"}' >/dev/null

  # The registry sends people here for MCP, so the image has to answer it, not only REST.
  step=mcp
  mcp() {
    curl -fsS --max-time 15 "$base/mcp" -H "Authorization: Bearer $ARTIFACTS_API_KEY" \
      -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
      -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"
  }
  [[ "$(mcp tools/list '{}')" == *'"publish_artifact"'* ]]
  mcp tools/call '{"name":"publish_artifact","arguments":{"type":"md","slug":"image-check-mcp","content":"# hi","project":"Image check"}}' | grep -q '/a/image-check-mcp'
  mcp tools/call '{"name":"list_artifacts","arguments":{"project":"Image check"}}' | grep -q 'image-check-mcp'

  step=restart
  docker restart -t 2 "$id" >/dev/null
  wait_for_health
  step=readback
  content=$(curl -fsS --max-time 15 "$base/a/image-check?raw=1")
  [[ "$content" == '<h1>persisted</h1>' ]]

  step=cleanup
  remove_container
  echo "$ref passed /healthz, publish, MCP, restart and readback"
done
