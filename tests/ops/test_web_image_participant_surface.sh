#!/usr/bin/env bash
# The participant surface is decided at BUILD time and verified on the BUILT image (GPT review of #22,
# D36). Every participant route reports, server-rendered on <html>, the flag value the bundle was
# compiled with (`data-participant-surface`, from the same constant the screens and the mock read):
# `off` by default and always in a review/mock build, `on` only in a participants build. The page
# body itself is client-rendered behind the session check, so the attribute is what the HTML proves.
#
# Usage: tests/ops/test_web_image_participant_surface.sh <web-image> <off|on>
# Needs Docker. The container runs with --network none: the pages are prerendered, so nothing here
# can depend on an API answering.
set -euo pipefail

IMAGE="${1:?usage: test_web_image_participant_surface.sh <web-image> <off|on>}"
EXPECT="${2:?usage: test_web_image_participant_surface.sh <web-image> <off|on>}"
case "$EXPECT" in off|on) ;; *) echo "expected state must be off or on" >&2; exit 2 ;; esac
NAME="masaha-websurface-$$"
log() { printf 'test_web_image_participant_surface: %s\n' "$*" >&2; }
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT

docker run -d --name "$NAME" --network none "$IMAGE" >/dev/null
for _ in $(seq 1 60); do
  if docker exec "$NAME" node -e '
    fetch("http://127.0.0.1:3000/healthz").then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1));
  ' >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[ "${ready:-}" = 1 ] || { log "FAIL: $IMAGE never became healthy"; docker logs "$NAME" >&2 || true; exit 1; }

fail=0
for route in /participant /participant/result /participant/compare; do
  html=$(docker exec "$NAME" node -e '
    fetch("http://127.0.0.1:3000" + process.argv[1]).then(async (r) => {
      process.stdout.write(String(r.status) + "\n" + (await r.text()));
    }).catch((e) => { process.stdout.write("ERR " + e.message); });
  ' "$route")
  got=$(printf '%s' "$html" | grep -o 'data-participant-surface="[a-z]*"' | head -1 | cut -d'"' -f2)
  if [ "$got" = "$EXPECT" ]; then
    log "PASS: $route is '$got' in $IMAGE"
  else
    log "FAIL: $route is '$got' in $IMAGE, expected '$EXPECT' ($(printf '%s' "$html" | head -c 120))"
    fail=1
  fi
done
exit "$fail"
