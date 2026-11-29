#!/usr/bin/env bash
# The shared report reads must be refused BY THE API while their body is still open (GPT review of
# #47, rounds 3–4). Proves:
#   1. scripts/ops/check_shared_early_refusal.mjs passes only on the API's own early refusal with
#      the expected status and problem code: an early stub passes; a buffering stub, the wrong
#      build's status, and an edge-generated 403 page all fail (local stubs; node only).
#   2. deploy/npm/masaha-shared-report.conf, pasted at server level into an NPM-shaped proxy host
#      (SERVER-002 C5), streams both shared routes through NPM's own `/api` location; with an
#      Access List deny in that location the request stops at the edge (the check fails and the
#      API never sees it); and the same server without the file is caught buffering.
#      Needs Docker; under CI a missing Docker daemon is a failure, elsewhere it is reported.
# Usage: tests/ops/test_shared_early_refusal.sh
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
check="$root/scripts/ops/check_shared_early_refusal.mjs"
stub="$root/tests/ops/stub_shared_api.mjs"
conf="$root/deploy/npm/masaha-shared-report.conf"
work=$(mktemp -d)
pids=()
containers=()
network=""
cleanup() {
  local p c
  for p in "${pids[@]:-}"; do
    if [ -n "$p" ]; then kill "$p" 2>/dev/null || true; fi
  done
  for c in "${containers[@]:-}"; do
    if [ -n "$c" ]; then docker rm -f "$c" >/dev/null 2>&1 || true; fi
  done
  if [ -n "$network" ]; then docker network rm "$network" >/dev/null 2>&1 || true; fi
  rm -rf "$work"
}
trap cleanup EXIT
log() { printf 'test_shared_early_refusal: %s\n' "$*" >&2; }

wait_port() {
  for _ in $(seq 1 50); do
    if node -e "require('node:net').connect($1,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))"; then return 0; fi
    sleep 0.2
  done
  return 1
}

expect_check() { # <expected exit> <url> <expected status> <label>
  local status=0
  node "$check" "$2" --expect "$3" 2>"$work/out" || status=$?
  sed 's/^/    /' "$work/out" >&2
  if [ "$status" -ne "$1" ]; then
    log "FAIL: $4 — check exited $status, expected $1"
    exit 1
  fi
  log "ok: $4"
}

# 1. The check itself, against local stubs.
port=4390
for mode in early buffered surface-off edge-403; do
  port=$((port + 1))
  node "$stub" "$port" "$mode" >/dev/null &
  pids+=($!)
  wait_port "$port"
done
expect_check 0 http://127.0.0.1:4391 429 "the API's early 429 passes on both routes"
expect_check 1 http://127.0.0.1:4392 429 "a buffered body is caught"
expect_check 0 http://127.0.0.1:4393 403 "the review build's early 403 PARTICIPANT_SURFACE_DISABLED passes"
expect_check 1 http://127.0.0.1:4393 429 "the wrong build's status fails"
expect_check 1 http://127.0.0.1:4394 403 "an edge-generated 403 page fails (not the API's answer)"

# 2. The NPM snippet in a real nginx.
if ! docker info >/dev/null 2>&1; then
  if [ -n "${CI:-}" ]; then
    log "FAIL: Docker is required under CI for the nginx half"
    exit 1
  fi
  log "SKIPPED the nginx half: no Docker daemon here (it runs in CI)"
  exit 0
fi
network="shared-early-$$"
docker network create "$network" >/dev/null
api="shared-early-api-$$"

fresh_api() { # a new stub, so its first reads are 404s again and its log holds only this phase
  docker rm -f "$api" >/dev/null 2>&1 || true
  docker run -d --name "$api" --network "$network" --network-alias api \
    -v "$stub:/stub.mjs:ro" node:22-alpine node /stub.mjs 3001 early >/dev/null
  containers+=("$api")
}

# The shape NPM generates for a proxy host with a custom `/api` location: the Advanced text at
# server level, NPM's access rules and proxy settings inside its own locations.
run_nginx() { # <name> <port> <advanced file or /dev/null> <access rules for /api>
  {
    echo "server {"
    echo "  listen 8080;"
    cat "$3"
    echo "  location /api {"
    echo "    $4"
    echo "    resolver 127.0.0.11 valid=30s ipv6=off;"
    echo "    set \$server \"api\";"
    echo "    set \$port 3001;"
    echo "    proxy_set_header Host \$host;"
    echo "    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;"
    echo "    proxy_set_header X-Forwarded-Proto \$scheme;"
    echo "    proxy_pass http://\$server:\$port\$request_uri;"
    echo "  }"
    echo "  location / { return 404; }"
    echo "}"
  } >"$work/$1.conf"
  docker run -d --name "$1" --network "$network" -p "127.0.0.1:$2:8080" \
    -v "$work/$1.conf:/etc/nginx/conf.d/default.conf:ro" nginx:1.27-alpine >/dev/null
  containers+=("$1")
  wait_port "$2" || { docker logs "$1" >&2; log "FAIL: nginx $1 did not start"; exit 1; }
}
hits() { docker logs "$api" 2>/dev/null | grep -c '^hit ' || true; }

fresh_api
run_nginx "shared-early-nginx-$$" 4395 "$conf" "allow all;"
expect_check 0 http://127.0.0.1:4395 429 "NPM-shaped host + the snippet streams both routes"

fresh_api
run_nginx "shared-early-nginx-acl-$$" 4396 "$conf" "deny all;"
expect_check 1 http://127.0.0.1:4396 429 "with an Access List deny, the edge 403 does not pass"
if [ "$(hits)" -ne 0 ]; then
  log "FAIL: the API saw $(hits) request(s) through a denying Access List"
  exit 1
fi
log "ok: the Access List still applies to the shared routes (the API saw nothing)"

fresh_api
run_nginx "shared-early-nginx-buffered-$$" 4397 /dev/null "allow all;"
expect_check 1 http://127.0.0.1:4397 429 "the same host without the snippet (nginx default buffering) is caught"
log "PASS"
