#!/usr/bin/env bash
# End-to-end proxy check against the **built image**, not the local standalone output (review
# finding 1, round 2).
#
# The bug this guards: forwarding used to be a `next.config.ts` rewrite, which Next.js bakes in at
# build time, so an image built without `API_INTERNAL_URL` forwarded nothing and Compose only
# supplies it when the container starts. `scripts/ops/test_web_proxy.sh` covers the runtime handler
# with the local build; this covers the same `/api/health/live` probe through the image's own
# `ENTRYPOINT`/`CMD`, its non-root user and its `HOSTNAME=0.0.0.0`, with `API_INTERNAL_URL` passed
# with `docker run` — i.e. at container start, as Compose does.
#
# Usage: tests/ops/test_web_image_proxy.sh <web-image>
# Needs Docker; `scripts/ops/test_web_proxy.sh` is the no-Docker counterpart.
set -euo pipefail

IMAGE="${1:?usage: test_web_image_proxy.sh <web-image>}"
API_IMAGE="${API_IMAGE:-}" # optional: a real api image instead of the stand-in server
ID="masaha-webproxy-$$"
NET="$ID-net"
WEB="$ID-web"
WEB2="$ID-web2"
API="$ID-api"
log() { printf 'test_web_image_proxy: %s\n' "$*" >&2; }
cleanup() {
  docker rm -f "$WEB" >/dev/null 2>&1 || true
  docker rm -f "$WEB2" >/dev/null 2>&1 || true
  docker rm -f "$API" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# An isolated network: the web container can reach the api container and nothing else, so a passing
# probe cannot be a request that escaped to the host or the internet.
docker network create --internal "$NET" >/dev/null

# --- stand-in api: only /api/health/live answers, and it says whose answer it is ------------------
cat > /dev/null <<'NOTE'
The stand-in runs from the api image's own Node, so the network path is real; no extra image, no
registry access (the network is --internal).
NOTE
if [ -z "$API_IMAGE" ]; then
  log "FAIL: API_IMAGE is required (the web container needs a node runtime on the internal network)"
  exit 1
fi
STANDIN='import{createServer}from"node:http";createServer((q,s)=>{if(q.url==="/api/health/live"){s.writeHead(200,{"content-type":"application/json","x-from-api":"yes"});s.end(JSON.stringify({status:"ok",version:"from-real-api"}));return}s.writeHead(404,{"content-type":"application/json"});s.end("{}")}).listen(3001,"0.0.0.0");'
docker run -d --name "$API" --network "$NET" --entrypoint node "$API_IMAGE" -e "$STANDIN" >/dev/null
api_ip=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$NET\").IPAddress}}" "$API")
[ -n "$api_ip" ] || { log "FAIL: the stand-in api has no address on $NET"; exit 1; }

wait_for() { # wait_for <container> — up to 60s for the app to answer its healthcheck endpoint
  for _ in $(seq 1 60); do
    if docker exec "$1" node -e '
      fetch("http://127.0.0.1:3000/healthz").then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1));
    ' >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

# --- case 1: API_INTERNAL_URL at container start, image built without it -------------------------
log "starting the web image with API_INTERNAL_URL set at container start"
docker run -d --name "$WEB" --network "$NET" \
  -e API_INTERNAL_URL="http://$api_ip:3001" "$IMAGE" >/dev/null
if ! wait_for "$WEB"; then
  log "FAIL: the web container never became healthy"
  docker logs "$WEB" >&2 || true
  exit 1
fi

status=$(docker exec "$WEB" node -e '
  fetch("http://127.0.0.1:3000/api/health/live").then(async (r) => {
    process.stdout.write(String(r.status) + " " + (await r.text()) + " " + (r.headers.get("x-from-api") ?? ""));
  }).catch((e) => { process.stdout.write("ERR " + e.message); });
')
case "$status" in
  200*from-real-api*yes)
    log "PASS: /api/health/live reached the api through the built image"
    ;;
  *)
    log "FAIL: /api/health/live did not reach the api (got: $status)"
    docker logs "$WEB" >&2 || true
    exit 1
    ;;
esac

# The container must run as the image's non-root user, or the probe proves less than it claims.
user=$(docker inspect -f '{{.Config.User}}' "$WEB")
case "$user" in
  10002*|masaha*) log "PASS: the web process runs as $user" ;;
  *) log "FAIL: unexpected runtime user '$user'"; exit 1 ;;
esac

# --- case 2: no API_INTERNAL_URL — must say so, not 404 ------------------------------------------
log "checking the misconfigured case (API_INTERNAL_URL unset)"
docker run -d --name "$WEB2" --network "$NET" "$IMAGE" >/dev/null
if ! wait_for "$WEB2"; then
  log "FAIL: the web container never became healthy without API_INTERNAL_URL"
  docker logs "$WEB2" >&2 || true
  exit 1
fi
missing=$(docker exec "$WEB2" node -e '
  fetch("http://127.0.0.1:3000/api/health/live").then(async (r) => {
    process.stdout.write(String(r.status) + " " + (await r.text()));
  }).catch((e) => { process.stdout.write("ERR " + e.message); });
')
case "$missing" in
  503*API_INTERNAL_URL*) log "PASS: a missing API_INTERNAL_URL answers 503 problem+json" ;;
  *) log "FAIL: expected 503 naming API_INTERNAL_URL (got: $missing)"; exit 1 ;;
esac

log "PASS: built-image proxy forwarding verified both ways"
