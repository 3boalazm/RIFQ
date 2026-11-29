#!/usr/bin/env bash
# Smoke-tests `/api/*` forwarding through a **built** web image (review finding 1).
#
# The bug this guards against: the forwarding used to be a `next.config.ts` rewrite, which Next.js
# bakes in when the image is built. Compose only supplies `API_INTERNAL_URL` when the container
# starts, so the image built fine and forwarded nothing. The check therefore builds with the
# variable *unset*, starts the output with it *set*, and requires the API's own answer to come back.
#
# This covers the *runtime handler* on a local build. The same probe through the built image (its
# own CMD, its non-root user, `API_INTERNAL_URL` passed with `docker run`) lives in
# `tests/ops/test_web_image_proxy.sh`, which needs Docker; this one does not, so it runs anywhere.
#
# Usage: scripts/ops/test_web_proxy.sh          (expects `apps/web` to be built already)
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
server="$root/apps/web/.next/standalone/apps/web/server.js"
web_port="${WEB_PORT:-4321}"
api_port="${API_PORT:-4322}"
work=$(mktemp -d)
web_pid=""
api_pid=""
cleanup() {
  # `if` rather than `[ … ] && kill … || true`: the latter is not if-then-else (SC2015).
  if [ -n "$web_pid" ]; then kill "$web_pid" 2>/dev/null || true; fi
  if [ -n "$api_pid" ]; then kill "$api_pid" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

log() { printf 'test_web_proxy: %s\n' "$*" >&2; }

[ -f "$server" ] || {
  log "FAIL: $server is missing — build the web app first (pnpm --filter web build)"
  exit 1
}

# A stand-in for the API: only /api/health/live matters, and the marker proves whose answer it is.
cat > "$work/api.mjs" <<'API'
import { createServer } from "node:http";
createServer((req, res) => {
  if (req.url === "/api/health/live") {
    res.writeHead(200, { "content-type": "application/json", "x-from-api": "yes" });
    res.end(JSON.stringify({ status: "ok", version: "from-real-api" }));
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
}).listen(Number(process.env.PORT), "127.0.0.1");
API

log "starting the stand-in api on :$api_port"
PORT="$api_port" node "$work/api.mjs" &
api_pid=$!

# What the image runs is `node apps/web/server.js` from the standalone root, as uid 10002, with
# `HOSTNAME=0.0.0.0`. The uid cannot be changed here (the sandbox is not root), but the command and
# the environment are reproduced exactly, so a Dockerfile that stops setting HOSTNAME or changes
# CMD is caught by the other script.
log "starting the built web output on :$web_port with API_INTERNAL_URL set at start"
(
  cd "$root"
  API_INTERNAL_URL="http://127.0.0.1:$api_port" HOSTNAME=0.0.0.0 PORT="$web_port" \
    node "$server" >"$work/web.log" 2>&1 &
  echo $! > "$work/web.pid"
)
web_pid=$(cat "$work/web.pid")

for _ in $(seq 1 60); do
  if curl -fsS -m 2 "http://127.0.0.1:$web_port/healthz" >/dev/null 2>&1; then break; fi
  sleep 0.5
done

body=$(curl -fsS -m 5 "http://127.0.0.1:$web_port/api/health/live" || true)
case "$body" in
  *from-real-api*)
    log "PASS: /api/health/live reached the api through the built web output"
    ;;
  *)
    log "FAIL: /api/health/live did not reach the api (got: ${body:-<empty>})"
    sed -n '1,40p' "$work/web.log" >&2 || true
    exit 1
    ;;
esac

# A misconfigured image must say so, not 404. Use a port far from the stand-in api, or the probe
# would reach the api directly and "pass".
web2_port=$((web_port + 10))
log "checking the misconfigured case (API_INTERNAL_URL unset)"
(
  cd "$root"
  HOSTNAME=0.0.0.0 PORT="$web2_port" node "$server" >"$work/web2.log" 2>&1 &
  echo $! > "$work/web2.pid"
)
web2_pid=$(cat "$work/web2.pid")
for _ in $(seq 1 60); do
  if curl -fsS -m 2 "http://127.0.0.1:$web2_port/healthz" >/dev/null 2>&1; then break; fi
  sleep 0.5
done
status=$(curl -s -o "$work/missing.json" -w '%{http_code}' -m 5 \
  "http://127.0.0.1:$web2_port/api/health/live" || true)
kill "$web2_pid" 2>/dev/null || true
if [ "$status" != "503" ]; then
  log "FAIL: expected 503 without API_INTERNAL_URL, got $status"
  exit 1
fi
case "$(cat "$work/missing.json")" in
  *API_INTERNAL_URL*) log "PASS: a missing API_INTERNAL_URL answers 503 problem+json" ;;
  *) log "FAIL: the 503 body does not name the missing setting"; exit 1 ;;
esac
