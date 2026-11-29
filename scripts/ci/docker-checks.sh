#!/usr/bin/env bash
# The Docker half of the old GitHub Actions CI (D52), for a host with a Docker daemon. Run from the
# repository root of the commit under test. Same commands as .github/workflows/ci.yml (app,
# e2e-participants, migration-image jobs). scripts/ci/local-verify.sh runs it when Docker is there;
# otherwise every item below stays unverified and must run on a Docker host before any release
# (docs/operations/release-and-recovery.md §1). Needs `pnpm install` done. Exit code = failed checks.
set -uo pipefail
fails=0
# Nothing from the caller's environment chooses a database or a Prisma engine here: the steps that
# need PostgreSQL get this script's own throwaway container, passed explicitly.
unset DATABASE_URL SHADOW_DATABASE_URL PRISMA_SCHEMA_ENGINE_BINARY PRISMA_QUERY_ENGINE_LIBRARY PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING
PG_NAME="masaha-docker-checks-pg-$$"
# shellcheck disable=SC2329 # invoked by the EXIT trap
cleanup() { docker rm -f "$PG_NAME" >/dev/null 2>&1; }
trap cleanup EXIT
pg_port="$(python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
PG_URL=""
if docker run -d --name "$PG_NAME" -e POSTGRES_USER=masaha_ci -e POSTGRES_PASSWORD=ci-only-not-secret \
     -e POSTGRES_DB=masaha_ci -p "127.0.0.1:$pg_port:5432" postgres:16 >/dev/null; then
  # The image first runs a temporary initdb server on its Unix socket only (pg_isready already
  # answers there) and then restarts. Ready = the init finished AND the final server answers on TCP;
  # the temporary one never listens on TCP. Past the deadline nothing is created.
  pg_ready=0
  for _ in $(seq 1 90); do
    if docker logs "$PG_NAME" 2>&1 | grep -q "PostgreSQL init process complete" &&
       docker exec "$PG_NAME" pg_isready -h 127.0.0.1 -p 5432 -U masaha_ci -d masaha_ci >/dev/null 2>&1; then
      pg_ready=1; break
    fi
    sleep 1
  done
  if [[ $pg_ready == 1 ]]; then
    # TCP uses password auth in the image: the throwaway password is passed, and -w never prompts.
    docker exec -e PGPASSWORD=ci-only-not-secret "$PG_NAME" psql -w -h 127.0.0.1 -p 5432 -U masaha_ci -d masaha_ci -v ON_ERROR_STOP=1 -c "create database e2e_built" >/dev/null 2>&1 \
      && PG_URL="postgresql://masaha_ci:ci-only-not-secret@127.0.0.1:$pg_port/e2e_built?schema=public"
  else
    echo "throwaway PostgreSQL not ready on TCP within 90 s"
  fi
fi
step() { local name="$1"; shift; echo "== $name"
  if bash -c "$*"; then echo "PASS: $name"; else echo "FAIL: $name"; fails=$((fails+1)); fi; }

step "images: api, web (api), web review (mock), web participants (api + surface on)" '
  docker build -f apps/api/Dockerfile -t masaha-api:ci . &&
  docker build -f apps/web/Dockerfile --build-arg NEXT_PUBLIC_API_MODE=api -t masaha-web:ci . &&
  docker build -f apps/web/Dockerfile --build-arg NEXT_PUBLIC_API_MODE=mock -t masaha-web-review:ci . &&
  docker build -f apps/web/Dockerfile --build-arg NEXT_PUBLIC_API_MODE=api --build-arg NEXT_PUBLIC_PARTICIPANT_SURFACE=on -t masaha-web-participants:ci .'
[[ -f tests/ops/test_fullstack_images.sh ]] && step "full stack through the built images" \
  "bash tests/ops/test_fullstack_images.sh masaha-api:ci masaha-web:ci"
[[ -f tests/ops/test_compose_first_deploy.sh ]] && step "first deploy through deploy.sh + compose.yaml" \
  "bash tests/ops/test_compose_first_deploy.sh masaha-api:ci masaha-web:ci"
[[ -f tests/ops/test_web_image_participant_surface.sh ]] && step "participant surface is a build-time decision (D36)" '
  bash tests/ops/test_web_image_participant_surface.sh masaha-web-review:ci off &&
  bash tests/ops/test_web_image_participant_surface.sh masaha-web:ci off &&
  bash tests/ops/test_web_image_participant_surface.sh masaha-web-participants:ci on &&
  if docker build -f apps/web/Dockerfile --build-arg NEXT_PUBLIC_API_MODE=mock \
       --build-arg NEXT_PUBLIC_PARTICIPANT_SURFACE=on -t masaha-web-bad:ci . >/tmp/bad.log 2>&1; then
    echo "a mock build accepted NEXT_PUBLIC_PARTICIPANT_SURFACE=on" >&2; exit 1
  fi && grep -q "never carries the participant surface" /tmp/bad.log'
# shellcheck disable=SC2016 # expanded by the inner bash
[[ -f scripts/ops/run_review_surface_e2e.sh ]] && step "review image in a browser has no participant surface (D36)" '
  docker rm -f review-surface >/dev/null 2>&1
  docker run -d --name review-surface -p 127.0.0.1:3400:3000 masaha-web-review:ci >/dev/null &&
  for _ in $(seq 1 60); do curl -fsS http://127.0.0.1:3400/healthz >/dev/null 2>&1 && break; sleep 1; done &&
  bash scripts/ops/run_review_surface_e2e.sh http://127.0.0.1:3400; rc=$?; docker rm -f review-surface >/dev/null; exit $rc'
[[ -f tests/ops/test_web_image_headers.sh ]] && step "web image security headers (each header, fresh CSP nonce)" \
  "bash tests/ops/test_web_image_headers.sh masaha-web:ci && bash tests/ops/test_web_image_headers.sh masaha-web-participants:ci"
[[ -f tests/ops/test_web_image_proxy.sh ]] && step "web image proxy smoke (runtime API_INTERNAL_URL, 503 when unset)" \
  "API_IMAGE=masaha-api:ci bash tests/ops/test_web_image_proxy.sh masaha-web:ci"
if [[ -n "$PG_URL" ]]; then
  step "participant e2e against the real API and the BUILT participants image (own fresh DB)" \
    "DATABASE_URL='$PG_URL' MIGRATE=prisma WEB_IMAGE=masaha-web-participants:ci bash scripts/ops/run_participant_e2e.sh"
else
  echo "FAIL: no throwaway PostgreSQL container for the built-image participant e2e"; fails=$((fails+1))
fi
[[ -f scripts/ops/test_migration_image.sh ]] && step "migration from the api image (internal network, ledger check)" \
  "scripts/ops/test_migration_image.sh masaha-api:ci"
step "early refusal incl. the nginx half (real nginx)" "CI=1 bash tests/ops/test_shared_early_refusal.sh"
echo "docker checks: $fails failed"
exit "$fails"
