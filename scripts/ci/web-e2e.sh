#!/usr/bin/env bash
# The local gate's web e2e (D52): the mock suite against THIS revision's own build, always.
# Playwright's own webServer is not used here: it reads readiness from a fixed URL, so a server of
# another run that becomes healthy on that port (even while this run is still building) would be
# tested instead. This script instead:
#  1. picks a private free port and a run id;
#  2. starts this revision's build-and-serve (apps/web/scripts/e2e-server.mjs) on that port with
#     APP_VERSION=<run id>, which /healthz reports;
#  3. waits until /healthz on that port answers with THIS run id — any other answer (another
#     server on the port) or the server exiting (port taken, build failed) fails the run;
#  4. runs Playwright with E2E_BASE_URL pointing at that server (an inherited URL is replaced) and
#     E2E_LOCAL_BUILD=1 (the build is on disk for server-only checks), then stops the server.
# Usage (from anywhere): scripts/ci/web-e2e.sh <playwright-config> [playwright args…]
# Test hooks: WEB_E2E_PORT (fixed port), WEB_E2E_SERVER (server command), WEB_E2E_TIMEOUT (s).
set -euo pipefail
config="${1:?usage: web-e2e.sh <playwright-config> [args]}"; shift
cd "$(dirname "$0")/../../apps/web"
log() { printf 'web-e2e: %s\n' "$*" >&2; }

port="${WEB_E2E_PORT:-$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close();});')}"
run_id="e2e-run-$$-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
server_log="$(mktemp)"
# shellcheck disable=SC2206  # a command line (test hook)
server=(${WEB_E2E_SERVER:-node scripts/e2e-server.mjs})
env -u E2E_BASE_URL E2E_PORT="$port" APP_VERSION="$run_id" "${server[@]}" > "$server_log" 2>&1 &
pid=$!
stop() { kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; rm -f "$server_log"; }
trap stop EXIT

deadline=$((SECONDS + ${WEB_E2E_TIMEOUT:-600}))
log "building and serving this revision on 127.0.0.1:$port (run $run_id)"
while :; do
  if ! kill -0 "$pid" 2>/dev/null; then
    tail -30 "$server_log" >&2
    log "FAIL: the server exited before it was ready (port $port taken, or the build failed)"
    exit 1
  fi
  body="$(curl -fsS --max-time 2 "http://127.0.0.1:$port/healthz" 2>/dev/null || true)"
  if [[ -n "$body" ]]; then
    version="$(node -e 'try{console.log(JSON.parse(process.argv[1]).version??"")}catch{console.log("")}' "$body")"
    if [[ "$version" == "$run_id" ]]; then break; fi
    log "FAIL: port $port is answered by another server (version '${version:-?}'), not this run's build"
    exit 1
  fi
  (( SECONDS < deadline )) || { tail -30 "$server_log" >&2; log "FAIL: not ready in time"; exit 1; }
  sleep 1
done
log "ready: this run's server answers on :$port"
E2E_BASE_URL="http://127.0.0.1:$port" E2E_LOCAL_BUILD=1 npx playwright test -c "$config" "$@"
