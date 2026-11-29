#!/usr/bin/env bash
# Runs apps/web/e2e/participant-api.spec.ts NON-SKIPPED against a real participants stack (GPT review
# of #22, D36): the API in participants mode (REVIEW_BUILD=false) on an empty Postgres with the seed
# version published; the web with NEXT_PUBLIC_API_MODE=api + NEXT_PUBLIC_PARTICIPANT_SURFACE=on (the
# built participants image when WEB_IMAGE is set); and one participant account per Playwright
# project, created the way the API test harness creates it (there is no participant sign-up, by
# design; 006b's guest → register → verify flow creates its own). The API runs with
# MAIL_TRANSPORT=log, so verification codes land in $API_LOG, which the spec reads
# (E2E_PARTICIPANT_API_LOG). Fails if the spec is skipped or did not pass.
#
# Usage: DATABASE_URL=postgresql://…/<empty db> scripts/ops/run_participant_e2e.sh
# Env:   MIGRATE=prisma (default; records the ledger, so the API's /ready is the wait) or psql (applies
#        the migration SQL directly, for sandboxes without Prisma engines; waits on /live instead).
#        PLAYWRIGHT_CONFIG — optional config path relative to apps/web (e.g. one using system Chrome).
#        WEB_IMAGE — the built participants web image (CI: masaha-web-participants:ci) to run the spec
#        against; without it a local build of the same bundle is served (sandboxes without Docker).
# Needs: pnpm install done, Playwright Chromium (or the config's browser), node 22. Writes nothing
# outside the given database and the web app's `.next-participants` build directory.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must point at an empty, throwaway database}"
MIGRATE="${MIGRATE:-prisma}"
API_PORT="${API_PORT:-3301}"
WEB_PORT="${WEB_PORT:-3302}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
API_LOG=/tmp/run_participant_e2e.api.log
log() { printf 'run_participant_e2e: %s\n' "$*" >&2; }
PIDS=()
CONTAINERS=()
cleanup() {
  local p c
  for p in "${PIDS[@]:-}"; do
    if [ -n "$p" ]; then kill "$p" 2>/dev/null || true; fi
  done
  for c in "${CONTAINERS[@]:-}"; do
    if [ -n "$c" ]; then docker rm -f "$c" >/dev/null 2>&1 || true; fi
  done
}
trap cleanup EXIT

# Both ports must be free: a server left over from an earlier run would answer in place of this
# run's stack (another key, another database) and the spec would test the wrong thing.
port_free() { ! (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
for port in "$API_PORT" "$WEB_PORT"; do
  port_free "$port" || { log "FAIL: port $port is already in use (a server from an earlier run?) — refusing to run against it"; exit 1; }
done

cd "$ROOT"
log "building packages and the api"
pnpm --filter @masaha/contracts build >/dev/null
pnpm --filter @masaha/i18n build >/dev/null
pnpm --filter @masaha/ui-tokens build >/dev/null
pnpm --filter @masaha/assessment build >/dev/null
pnpm --filter @masaha/mocks build >/dev/null
pnpm --filter api build >/dev/null

log "migrating ($MIGRATE)"
case "$MIGRATE" in
  prisma) pnpm --filter api exec prisma migrate deploy >/dev/null ;;
  psql)
    PSQL_URL="${DATABASE_URL%%\?*}"
    for m in apps/api/prisma/migrations/*/migration.sql; do
      psql -q -v ON_ERROR_STOP=1 "$PSQL_URL" -f "$m" >/dev/null
    done
    ;;
  *) log "MIGRATE must be prisma or psql"; exit 2 ;;
esac

log "publishing the seed version"
env -u PRISMA_QUERY_ENGINE_LIBRARY -u PRISMA_SCHEMA_ENGINE_BINARY node apps/api/dist/cli/version-seed.js >/dev/null

# A participant, as apps/api/test/integration/harness.ts createParticipant() makes it: one identity
# row with a subject id, an argon hash and a verified email (D37: results need one). A random password per account, never stored anywhere else.
# One account per Playwright project: the spec walks a first-time participant (notice, gate, start),
# so a second project on the same account would start mid-flow.
new_participant() {
  EMAIL="participant-e2e-$(node -e 'process.stdout.write(require("node:crypto").randomUUID())')@example.invalid"
  PASS_VALUE="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(18).toString("base64url"))')"
  local hash
  # Through the environment, not argv: a base64url value can start with "-", which node would read
  # as one of its own options ("node: bad option", exit 9 — seen on PR #30's CI).
  hash="$(cd apps/api && PASS_VALUE="$PASS_VALUE" node -e '
    require("./dist/auth/crypto.js").hashPassword(process.env.PASS_VALUE).then((h) => process.stdout.write(h));
  ')"
  # Identity fields are stored encrypted (ARENA-012b), with the key this run's API uses.
  local enc_email enc_name
  enc_email="$(cd apps/api && FIELD_ENCRYPTION_KEY="$E2E_FIELD_KEY" V="$EMAIL" node -e '
    const { FieldCrypto } = require("./dist/common/field-crypto.js");
    process.stdout.write(new FieldCrypto(process.env.FIELD_ENCRYPTION_KEY).encrypt(process.env.V));
  ')"
  LOOKUP="$(cd apps/api && FIELD_ENCRYPTION_KEY="$E2E_FIELD_KEY" V="$EMAIL" node -e '
    const { FieldCrypto } = require("./dist/common/field-crypto.js");
    process.stdout.write(new FieldCrypto(process.env.FIELD_ENCRYPTION_KEY).emailLookup(process.env.V));
  ')"
  enc_name="$(cd apps/api && FIELD_ENCRYPTION_KEY="$E2E_FIELD_KEY" node -e '
    const { FieldCrypto } = require("./dist/common/field-crypto.js");
    process.stdout.write(new FieldCrypto(process.env.FIELD_ENCRYPTION_KEY).encrypt("participant"));
  ')"
  psql -q -v ON_ERROR_STOP=1 "${DATABASE_URL%%\?*}" -v email="$enc_email" -v lookup="$LOOKUP" \
    -v name="$enc_name" -v hash="$hash" <<'SQL' >/dev/null
INSERT INTO identity.account (id, email, email_lookup, name, password_hash, subject_id, email_verified_at, created_at, updated_at)
VALUES (gen_random_uuid(), :'email', :'lookup', :'name', :'hash', gen_random_uuid(), now(), now(), now());
SQL
}

# This run's field-encryption key (ARENA-012b): the API and the seeded accounts share it.
E2E_FIELD_KEY="$(head -c 32 /dev/urandom | base64 | tr -d '\n')"
log "starting the api in participants mode on :$API_PORT"
# Engine overrides (used by sandboxes to run `prisma generate` offline) apply to the build only.
# `exec env … node`: env replaces the subshell and execs node, so the PID cleanup kills is node's.
(cd apps/api && exec env -u PRISMA_QUERY_ENGINE_LIBRARY -u PRISMA_SCHEMA_ENGINE_BINARY \
  PORT="$API_PORT" REVIEW_BUILD=false NODE_ENV=development APP_VERSION=e2e \
  FIELD_ENCRYPTION_KEY="$E2E_FIELD_KEY" MAIL_TRANSPORT=log EMAIL_CODE_KEY="e2e-only-$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')" \
  node dist/main.js >"$API_LOG" 2>&1) &
PIDS+=($!)
probe="/api/health/ready"
[ "$MIGRATE" = psql ] && probe="/api/health/live" # no ledger without prisma: readiness would say pending
for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$API_PORT$probe" >/dev/null 2>&1; then up=1; break; fi
  sleep 1
done
[ "${up:-}" = 1 ] || { log "FAIL: api never answered $probe"; tail -40 "$API_LOG" >&2; exit 1; }

if [ -n "${WEB_IMAGE:-}" ]; then
  # The BUILT participants image (CI): its own standalone server, entrypoint and user, on the host
  # network so it reaches the API above at 127.0.0.1.
  log "starting the participants web image $WEB_IMAGE on :$WEB_PORT"
  WEB_CONTAINER="run-participant-e2e-$$"
  docker run -d --name "$WEB_CONTAINER" --network host \
    -e PORT="$WEB_PORT" -e HOSTNAME=127.0.0.1 -e API_INTERNAL_URL="http://127.0.0.1:$API_PORT" \
    "$WEB_IMAGE" >/dev/null
  CONTAINERS+=("$WEB_CONTAINER")
else
  # A local build of the same bundle (sandboxes without Docker). `next build` rewrites these two
  # files for a new dist dir; they are saved first and put back byte for byte afterwards, so any
  # edit already in the working tree survives.
  log "building the participants web bundle (api mode, surface on)"
  SAVED="$(mktemp -d)"
  cp apps/web/next-env.d.ts apps/web/tsconfig.json "$SAVED/"
  build_ok=1
  (cd apps/web && NEXT_PUBLIC_API_MODE=api NEXT_PUBLIC_PARTICIPANT_SURFACE=on \
    NEXT_DIST_DIR=.next-participants NODE_ENV=production node node_modules/next/dist/bin/next build >/tmp/run_participant_e2e.build.log 2>&1) \
    || build_ok=0
  cp "$SAVED/next-env.d.ts" "$SAVED/tsconfig.json" apps/web/
  rm -rf "$SAVED"
  [ "$build_ok" = 1 ] || { log "FAIL: web build"; tail -40 /tmp/run_participant_e2e.build.log >&2; exit 1; }
  (cd apps/web && NEXT_PUBLIC_API_MODE=api NEXT_PUBLIC_PARTICIPANT_SURFACE=on NEXT_DIST_DIR=.next-participants \
    NODE_ENV=production API_INTERNAL_URL="http://127.0.0.1:$API_PORT" \
    exec node node_modules/next/dist/bin/next start --port "$WEB_PORT" --hostname 127.0.0.1 >/tmp/run_participant_e2e.web.log 2>&1) &
  PIDS+=($!)
fi
for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$WEB_PORT/healthz" >/dev/null 2>&1; then web=1; break; fi
  sleep 1
done
if [ "${web:-}" != 1 ]; then
  log "FAIL: web never became healthy"
  if [ -n "${WEB_IMAGE:-}" ]; then docker logs "$WEB_CONTAINER" >&2 || true; else tail -40 /tmp/run_participant_e2e.web.log >&2; fi
  exit 1
fi
curl -fsS "http://127.0.0.1:$WEB_PORT/participant" | grep -q 'data-participant-surface="on"' \
  || { log "FAIL: the web bundle is not a participants build"; exit 1; }

config_args=()
[ -n "${PLAYWRIGHT_CONFIG:-}" ] && config_args=(-c "$PLAYWRIGHT_CONFIG")
PROJECTS="$(cd apps/web && npx playwright test participant-api "${config_args[@]}" --list --reporter=json 2>/dev/null \
  | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{const j=JSON.parse(s);process.stdout.write([...new Set(j.config.projects.map((p)=>p.name))].join(" "))})')"
[ -n "$PROJECTS" ] || { log "FAIL: no Playwright projects found"; exit 1; }
: > /tmp/run_participant_e2e.out
status=0
for project in $PROJECTS; do
  new_participant
  log "running participant-api.spec.ts [$project] against http://127.0.0.1:$WEB_PORT as $EMAIL"
  set +e
  (cd apps/web && E2E_BASE_URL="http://127.0.0.1:$WEB_PORT" E2E_PARTICIPANT_EMAIL="$EMAIL" E2E_PARTICIPANT_EMAIL_LOOKUP="$LOOKUP" E2E_PARTICIPANT_API_LOG="$API_LOG" \
    E2E_PARTICIPANT_PASSWORD="$PASS_VALUE" npx playwright test participant-api "${config_args[@]}" \
    --project="$project" --reporter=list) 2>&1 | tee -a /tmp/run_participant_e2e.out
  [ "${PIPESTATUS[0]}" -eq 0 ] || status=1
  set -e
done
[ -z "${WEB_IMAGE:-}" ] && rm -rf apps/web/.next-participants
[ "$status" -eq 0 ] || { log "FAIL: the spec failed"; exit 1; }
if grep -Eq '[0-9]+ skipped' /tmp/run_participant_e2e.out || ! grep -Eq '[1-9][0-9]* passed' /tmp/run_participant_e2e.out; then
  log "FAIL: the spec did not run (skipped or nothing passed)"
  exit 1
fi
log "PASS: participant-api.spec.ts ran non-skipped against the real participants stack"
