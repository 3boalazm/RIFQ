#!/usr/bin/env bash
# Wait until all masaha services report healthy, then probe the public routes through the proxy if a URL is given.
# Usage: health.sh [timeout_seconds] [public_base_url]
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
load_env
timeout="${1:-180}"; url="${2:-}"
deadline=$(( $(date +%s) + timeout ))
for svc in db api web; do
  while :; do
    cid="$(dc ps -q "$svc")"
    state="$( [[ -n "$cid" ]] && docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" || echo missing)"
    [[ "$state" == "healthy" ]] && { log "$svc healthy"; break; }
    (( $(date +%s) > deadline )) && die "$svc not healthy (state=$state)"
    sleep 3
  done
done
# Isolation assertions: no host ports published by this project.
if dc ps --format '{{.Publishers}}' | grep -q 'PublishedPort:[1-9]'; then
  die "a masaha service publishes a host port — not allowed"
fi
if [[ -n "$url" ]]; then
  curl -fsS "$url/api/health/ready" >/dev/null || die "public api health failed"
  curl -fsS "$url/healthz" >/dev/null || die "public web health failed"
  log "public health ok via proxy"
fi
