#!/usr/bin/env bash
# Regression for scripts/ci/docker-checks.sh (GPT on #59): the built-image participant e2e runs on
# the script's own throwaway PostgreSQL, passed explicitly; the caller's DATABASE_URL and the
# sandbox's Prisma engine overrides never reach it. Docker is a stub here (no daemon needed).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
fail() { echo "FAIL: $*"; exit 1; }
mkdir -p "$tmp/bin" "$tmp/w/scripts/ci" "$tmp/w/scripts/ops"
cp "$ROOT/scripts/ci/docker-checks.sh" "$tmp/w/scripts/ci/"
# The stub answers like the postgres image: "init complete" in the logs, and pg_isready over TCP only
# when STUB_TCP_READY=1 (the temporary init server answers on the socket alone).
cat > "$tmp/bin/docker" <<'STUB'
#!/usr/bin/env bash
echo "$*" >>"$STUB_LOG"
case "$1" in
  logs) echo "PostgreSQL init process complete; ready for start up." ;;
  exec) if [[ "$*" == *pg_isready* ]]; then [[ "$*" == *"-h 127.0.0.1"* && "${STUB_TCP_READY:-1}" == 1 ]] || exit 2; fi
        # TCP is password-authenticated in the image: psql without the password (or able to prompt) fails.
        if [[ "$*" == *psql* ]]; then [[ "$*" == *"-e PGPASSWORD=ci-only-not-secret"* && "$*" == *" -w "* ]] || exit 2; fi ;;
esac
exit 0
STUB
cat > "$tmp/w/scripts/ops/run_participant_e2e.sh" <<'STUB'
#!/usr/bin/env bash
{ echo "DATABASE_URL=${DATABASE_URL:-}"; echo "ENGINE=${PRISMA_SCHEMA_ENGINE_BINARY:-unset}"; echo "MIGRATE=${MIGRATE:-}"; } >"$E2E_LOG"
STUB
chmod +x "$tmp/bin/docker" "$tmp/w/scripts/ops/run_participant_e2e.sh"
(cd "$tmp/w" && PATH="$tmp/bin:$PATH" STUB_LOG="$tmp/docker.log" E2E_LOG="$tmp/e2e.log" \
  DATABASE_URL="postgresql://caller@127.0.0.1:5432/callers_db" PRISMA_SCHEMA_ENGINE_BINARY=/bin/false \
  bash scripts/ci/docker-checks.sh >"$tmp/out.log" 2>&1) || true
[[ -f "$tmp/e2e.log" ]] || fail "the participant e2e did not run: $(tail -5 "$tmp/out.log")"
grep -q "^DATABASE_URL=postgresql://masaha_ci:ci-only-not-secret@127.0.0.1:[0-9]*/e2e_built" "$tmp/e2e.log" \
  || fail "not the script's own database: $(cat "$tmp/e2e.log")"
! grep -q callers_db "$tmp/e2e.log" || fail "the caller's DATABASE_URL leaked"
grep -q "^ENGINE=unset$" "$tmp/e2e.log" || fail "the Prisma engine override leaked"
grep -q "^run -d --name masaha-docker-checks-pg-" "$tmp/docker.log" || fail "no throwaway PostgreSQL container"
grep -q "^rm -f masaha-docker-checks-pg-" "$tmp/docker.log" || fail "the container was not removed"
echo "ok: the built-image e2e uses its own database and a clean Prisma environment"

# Only the socket answers (the temporary init server): no database is created, the check fails.
rm -f "$tmp/e2e.log" "$tmp/docker.log"
sed -i 's/seq 1 90/seq 1 2/' "$tmp/w/scripts/ci/docker-checks.sh"
(cd "$tmp/w" && PATH="$tmp/bin:$PATH" STUB_LOG="$tmp/docker.log" E2E_LOG="$tmp/e2e.log" STUB_TCP_READY=0 \
  bash scripts/ci/docker-checks.sh >"$tmp/out2.log" 2>&1) && fail "a never-ready database passed"
[[ ! -f "$tmp/e2e.log" ]] || fail "the e2e ran without a ready database"
! grep -q "create database" "$tmp/docker.log" || fail "a database was created before TCP readiness"
grep -q "not ready on TCP" "$tmp/out2.log" || fail "no explicit readiness failure"
echo "ok: a database that only answers on the socket is never used"
