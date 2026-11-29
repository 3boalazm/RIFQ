#!/usr/bin/env bash
# Full local verification of one commit (owner rule D31). Isolated: throwaway worktree,
# throwaway PostgreSQL 16 on a private socket + 127.0.0.1 port, no network services touched.
# Usage: scripts/ci/local-verify.sh <git-sha> [report.md]
# The merge gate (D31, D52): no GitHub Actions; this run plus GPT "APPROVE at <SHA>" on the same SHA.
# Prints a markdown table; exit code = number of failed checks. A required check that cannot run is
# a failure (❌), never a silent skip; what this sandbox cannot run at all is listed as ⚠️.
# Env (tests only): VERIFY_PG_PORT (else a free port is picked), VERIFY_ONLY_DB_SETUP=1 (stop after
# the database setup: tests/ci/test_local_verify_guards.sh).
set -uo pipefail
SHA="${1:?usage: local-verify.sh <sha> [report.md]}"
REPORT="${2:-/dev/stdout}"
REPO="$(git rev-parse --show-toplevel)"
SHA="$(git -C "$REPO" rev-parse --verify "$SHA^{commit}")" || { echo "unknown commit"; exit 99; }
WT="$(mktemp -d /tmp/verify-XXXX)"
PGDIR="$(mktemp -d /tmp/verifypg-XXXX)"; chmod 777 "$PGDIR"
PGBIN="${PGBIN:-$(find /usr/lib/postgresql -maxdepth 2 -name bin -type d | sort -V | tail -1)}"
free_port() { python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])'; }
PORT="${VERIFY_PG_PORT:-$(free_port)}"; APIPORT="${VERIFY_API_PORT:-$(free_port)}"
RUNAS=(); [[ "$(id -u)" == 0 ]] && RUNAS=(runuser -u nobody --)
export PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING=1 PRISMA_SCHEMA_ENGINE_BINARY=/bin/false PRISMA_QUERY_ENGINE_LIBRARY=/bin/false
fails=0; rows=()
row() { rows+=("| $1 | $2 | $3 |"); if [[ "$2" == "❌" ]]; then fails=$((fails+1)); fi; return 0; }
run() { local name="$1"; shift; local log="$WT.log.${name//[^a-z0-9]/_}"
  if timeout 1500 bash -c "$*" >"$log" 2>&1; then
    row "$name" "✅" "$(grep -hoE '(Tests|Test Files) +[0-9]+ passed( \([0-9]+\))?|[0-9]+ passed \([0-9.]+[a-z]+\)' "$log" | tr '\n' ' ' | sed 's/  */ /g' | cut -c1-160)"
    # A test that passes with part of it skipped must say so in the report, not read as full coverage.
    if grep -q "SKIPPED" "$log"; then row "$name — skipped part" "⚠️" "$(grep -h "SKIPPED" "$log" | head -2 | tr '\n' ' ' | cut -c1-200)"; fi
  else row "$name" "❌" "$(grep -hE 'error|Error|FAIL|ERR_|×' "$log" | grep -v Deprecation | head -3 | tr '\n' ' ' | cut -c1-220)"; fi; }
report() { { [[ -n "${VERIFY_ONLY_DB_SETUP:-}" ]] && printf '%s\n\n' "**SETUP-ONLY RUN (VERIFY_ONLY_DB_SETUP) — a test of this script, not a merge-gate run.**"; echo "| Check | Result | Detail |"; echo "| --- | --- | --- |"; printf '%s\n' "${rows[@]}"; } >"$REPORT"
  [[ "$REPORT" != /dev/stdout ]] && cat "$REPORT"; exit "$fails"; }
# shellcheck disable=SC2329 # invoked by the EXIT trap
cleanup() { pkill -f "node dist/main.js --verify-$APIPORT" 2>/dev/null; "${RUNAS[@]}" "$PGBIN/pg_ctl" -D "$PGDIR/d" -m immediate stop >/dev/null 2>&1; git -C "$REPO" worktree remove --force "$WT" >/dev/null 2>&1; rm -rf "$PGDIR"; }
trap cleanup EXIT
PSQL=(psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$PORT" -U verify)
# Starts THIS run's cluster and proves the server on $PORT is it (its data_directory), so nothing is
# ever sent to another server that happens to hold the port.
pg_up() {
  "${RUNAS[@]}" "$PGBIN/pg_ctl" -D "$PGDIR/d" -o "-p $PORT -k $PGDIR -c listen_addresses=127.0.0.1" -l "$PGDIR/log" -w start >/dev/null 2>&1 || return 1
  [[ "$("${PSQL[@]}" -d postgres -tAc 'show data_directory' 2>/dev/null)" == "$PGDIR/d" ]]
}

git -C "$REPO" worktree add -q --detach "$WT" "$SHA" || { echo "cannot check out $SHA"; exit 99; }
cd "$WT" || exit 99
ONLY_DB="${VERIFY_ONLY_DB_SETUP:-}"

if [[ -z "$ONLY_DB" ]]; then
  # Secrets: every commit this change adds (merge-base with origin/main .. SHA; for a commit already
  # on main, the commit itself) plus the tree. An empty or unknown range is a failure, not a pass.
  GITLEAKS="${GITLEAKS:-$(command -v gitleaks || echo /tmp/gl/gitleaks)}"
  if ! BASE="$(git -C "$REPO" merge-base origin/main "$SHA" 2>/dev/null)" || [[ -z "$BASE" ]]; then
    row "secrets scan (gitleaks)" "❌" "no merge-base with origin/main: fetch origin first"
  else
    if [[ "$BASE" == "$SHA" ]]; then RANGE="$SHA~1..$SHA"; else RANGE="$BASE..$SHA"; fi
    COUNT="$(git rev-list --count "$RANGE" 2>/dev/null || echo 0)"
    if [[ "$COUNT" -lt 1 ]]; then row "secrets scan (gitleaks)" "❌" "empty commit range $RANGE"
    else run "secrets scan (gitleaks: $COUNT commits ${RANGE:0:7}..${SHA:0:7} + tree)" "'$GITLEAKS' git --no-banner --redact --log-opts='$RANGE' . && '$GITLEAKS' dir --no-banner --redact ."; fi
  fi
  [[ -f scripts/ci/check-security-docs.sh ]] && run "security docs (threat model, checklist, audit coverage; referenced paths exist)" "bash scripts/ci/check-security-docs.sh"
  run "shellcheck (ops + ci scripts and tests)" "shellcheck -x scripts/ops/*.sh tests/ops/*.sh scripts/ci/*.sh \$(ls tests/ci/*.sh 2>/dev/null)"
  run "install" "pnpm install --frozen-lockfile"
  if [[ -d apps/api/prisma ]]; then run "prisma generate (engineType=client)" "cd apps/api && npx prisma generate"; fi
  run "contract lint (Spectral)" "pnpm dlx @stoplight/spectral-cli lint contracts/openapi/*.yaml"
  run "lint" "pnpm -r lint"
  run "build" "pnpm -r build"
  # ARENA-MASTER 012: every key the web and mobile code asks for exists in the Arabic catalog.
  [[ -f scripts/ci/check-i18n.mjs ]] && run "i18n completeness (Arabic reference catalog)" "node scripts/ci/check-i18n.mjs"
  run "typecheck" "pnpm -r typecheck"
  run "unit tests" "pnpm -r test"
fi

DB_OK=0
if [[ -d apps/api/prisma/migrations ]]; then
  if "${RUNAS[@]}" "$PGBIN/initdb" -D "$PGDIR/d" -U verify -A trust >/dev/null 2>&1 && pg_up \
     && "${PSQL[@]}" -d postgres -c "create database verify" >/dev/null 2>&1; then
    DB_OK=1; row "database setup (private cluster on 127.0.0.1:$PORT)" "✅" ""
  else
    row "database setup (private cluster on 127.0.0.1:$PORT)" "❌" "initdb/start/create failed or port $PORT is held by another server: nothing was run against it"
  fi
fi
[[ -n "$ONLY_DB" ]] && report

if [[ $DB_OK == 1 ]]; then
  export DATABASE_URL="postgresql://verify@127.0.0.1:$PORT/verify?schema=public"
  notices=""; ok=1
  for m in apps/api/prisma/migrations/*/migration.sql; do
    out=$("${PSQL[@]}" -d verify -f "$m" 2>&1) || ok=0
    notices+=$(grep -iE "truncat|error" <<<"$out")
  done
  if [[ $ok == 1 && -z "$notices" ]]; then row "migrations on empty DB" "✅" "$(find apps/api/prisma/migrations -mindepth 1 -maxdepth 1 -type d | wc -l) applied, no notices"; else row "migrations on empty DB" "❌" "${notices:0:200}"; fi
  run "integration tests (real PG)" "cd apps/api && pnpm test:integration"
  if [[ -f apps/api/dist/main.js ]]; then
    (cd apps/api && APP_VERSION="sha-${SHA:0:7}" PORT=$APIPORT SESSION_SECRET="verify-only-$(head -c 24 /dev/urandom | base64 | tr -d '/+=')" node dist/main.js --verify-"$APIPORT" >"$PGDIR/api.log" 2>&1 &)
    for _ in $(seq 1 30); do curl -s "http://127.0.0.1:$APIPORT/api/health/live" >/dev/null && break; sleep 1; done
    live=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$APIPORT/api/health/live")
    up=$(curl -s -w ' %{http_code}' "http://127.0.0.1:$APIPORT/api/health/ready")
    "${RUNAS[@]}" "$PGBIN/pg_ctl" -D "$PGDIR/d" -m fast stop >/dev/null 2>&1; sleep 2
    down=$(curl -s -m 20 -w ' %{http_code}' "http://127.0.0.1:$APIPORT/api/health/ready")
    if [[ "$live" == 200 ]]; then row "health live" "✅" "200"; else row "health live" "❌" "$live"; fi
    if [[ "$up" == *'"ok"'*' 200' ]]; then row "health ready, DB up" "✅" "$up"; else row "health ready, DB up" "❌" "$up"; fi
    if [[ "$down" == *' 503' ]]; then row "health ready, DB down" "✅" "$down"; else row "health ready, DB down" "❌" "$down"; fi
    pkill -f "node dist/main.js --verify-$APIPORT" 2>/dev/null
  fi
fi
if ls apps/api/*entrypoint*.test.sh >/dev/null 2>&1; then
  cp -r apps/api "$PGDIR/ep" && chmod -R a+rwx "$PGDIR/ep"
  run "entrypoint tests (non-root, clean env)" "${RUNAS[*]} env -i PATH=$PATH sh $PGDIR/ep/$(basename apps/api/*entrypoint*.test.sh)"
fi
run "ops: compose isolation" "python3 -I tests/ops/test_compose_isolation.py"
for t in backup_restore deploy_rollback restore_gate db_roles shared_early_refusal participant_e2e_ports; do
  [[ -f "tests/ops/test_$t.sh" ]] && run "ops: ${t//_/ }" "tests/ops/test_$t.sh"
done
# The guard regression runs the verifier from THIS worktree (the reviewed revision), never the caller's.
[[ -f tests/ci/test_local_verify_guards.sh ]] && run "ci: local-verify guards" "bash tests/ci/test_local_verify_guards.sh '$SHA'"
[[ -f tests/ci/test_web_e2e_isolation.sh ]] && run "ci: web e2e tests its own build" "bash tests/ci/test_web_e2e_isolation.sh"
[[ -f tests/ci/test_check_i18n.sh ]] && run "ci: i18n check fails on missing keys" "bash tests/ci/test_check_i18n.sh"
[[ -f tests/ci/test_check_security_docs.sh ]] && run "ci: security-docs check fails on stale docs" "bash tests/ci/test_check_security_docs.sh"
[[ -f tests/ci/test_docker_checks_env.sh ]] && run "ci: docker-checks uses its own database" "bash tests/ci/test_docker_checks_env.sh"

# Browser suites are required. Playwright's own browser if installed, else the system Chrome through
# a generated config; neither → both suites fail (never a passing exit without them).
PWCONFIG=""
if ls ~/.cache/ms-playwright/chromium* >/dev/null 2>&1; then PWCONFIG="playwright.config.ts"
elif CHROME="$(command -v google-chrome || command -v chromium)"; then
  cat > apps/web/playwright.verify.config.ts <<EOF2
import base from "./playwright.config.ts";
export default { ...base, projects: (base.projects ?? []).map((p) => ({ ...p, use: { ...p.use, launchOptions: { executablePath: "$CHROME", args: ["--no-sandbox"] } } })) };
EOF2
  PWCONFIG="playwright.verify.config.ts"
fi
if [[ -d apps/web/e2e ]]; then
  if [[ -n "$PWCONFIG" ]]; then run "web e2e (Playwright, $PWCONFIG)" "scripts/ci/web-e2e.sh $PWCONFIG"
  else row "web e2e (Playwright)" "❌" "no browser: install Playwright's chromium or Chrome"; fi
fi
# The participant surface against the real API on a fresh database (the old "e2e-participants" job,
# without Docker: built API + web, migrations by psql).
if [[ -f scripts/ops/run_participant_e2e.sh ]]; then
  if [[ -z "$PWCONFIG" ]]; then row "participant e2e against the real API" "❌" "no browser"
  elif [[ $DB_OK != 1 ]] || ! pg_up || ! "${PSQL[@]}" -d postgres -c "create database e2eparticipants" >/dev/null 2>&1; then
    row "participant e2e against the real API" "❌" "fresh database not available on this run's cluster"
  else
    run "participant e2e against the real API (fresh DB)" "DATABASE_URL='postgresql://verify@127.0.0.1:$PORT/e2eparticipants?schema=public' MIGRATE=psql PLAYWRIGHT_CONFIG=$PWCONFIG bash scripts/ops/run_participant_e2e.sh"
  fi
fi

# Not runnable in this sandbox (D52): named, never counted as passed.
if docker info >/dev/null 2>&1; then
  run "Docker checks (scripts/ci/docker-checks.sh: images, full stack, first deploy, surface, review e2e, proxy, participant e2e on the built image, migration image, nginx half)" "env -u DATABASE_URL -u PRISMA_SCHEMA_ENGINE_BINARY -u PRISMA_QUERY_ENGINE_LIBRARY -u PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING bash scripts/ci/docker-checks.sh"
else
  row "Docker checks (scripts/ci/docker-checks.sh)" "⚠️" "not run: no Docker daemon here — image builds, full stack and first deploy from the images, participant-surface build checks, review-image e2e, web image security headers, proxy smoke, participant e2e on the built image, migration image and the nginx half stay unverified until that script passes on a Docker host before release"
fi
row "prisma migrate diff (schema ↔ migrations drift)" "⚠️" "not run: Prisma schema engine download blocked — migrations are applied by psql and exercised by the integration tests, but drift between schema.prisma and the migrations is unverified"
report
