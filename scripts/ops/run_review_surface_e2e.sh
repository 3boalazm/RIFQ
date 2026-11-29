#!/usr/bin/env bash
# Runs apps/web/e2e/review-surface.spec.ts NON-SKIPPED against a running review build (mock mode,
# participant surface off) — in CI, the built review image (GPT review of #22, D36). Fails if the
# spec was skipped, did not pass, or the target is not a review build with the surface off.
#
# Usage: scripts/ops/run_review_surface_e2e.sh <base-url>
# Env:   PLAYWRIGHT_CONFIG — optional config path relative to apps/web (its webServer is not used).
set -euo pipefail

BASE="${1:?usage: run_review_surface_e2e.sh <base-url>}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
log() { printf 'run_review_surface_e2e: %s\n' "$*" >&2; }

html="$(curl -fsS "$BASE/participant")"
printf '%s' "$html" | grep -q 'data-api-mode="mock"' || { log "FAIL: $BASE is not a mock (review) build"; exit 1; }
printf '%s' "$html" | grep -q 'data-participant-surface="off"' || { log "FAIL: $BASE has the participant surface compiled in"; exit 1; }

config_args=()
[ -n "${PLAYWRIGHT_CONFIG:-}" ] && config_args=(-c "$PLAYWRIGHT_CONFIG")
set +e
(cd "$ROOT/apps/web" && E2E_REVIEW_SURFACE=1 E2E_BASE_URL="$BASE" \
  npx playwright test review-surface "${config_args[@]}" --reporter=list) 2>&1 | tee /tmp/run_review_surface_e2e.out
status=${PIPESTATUS[0]}
set -e
[ "$status" -eq 0 ] || { log "FAIL: the spec failed"; exit 1; }
if grep -Eq '[0-9]+ skipped' /tmp/run_review_surface_e2e.out || ! grep -Eq '[1-9][0-9]* passed' /tmp/run_review_surface_e2e.out; then
  log "FAIL: the spec did not run (skipped or nothing passed)"; exit 1
fi
log "PASS: review-surface.spec.ts ran non-skipped against $BASE"
