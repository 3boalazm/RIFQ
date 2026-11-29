#!/usr/bin/env bash
# Isolated test of deploy/rollback sequencing with a fake `docker` (no daemon, no server, no network).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/app" "$T/backups"
cat > "$T/bin/docker" <<'SH'
#!/usr/bin/env bash
echo "docker $*" >> "$FAKE_LOG"
case "$*" in
  inspect*) echo healthy; exit 0;;
  *" exec -T db psql "*"to_regclass('public._prisma_migrations')"*) [[ "${FAKE_FRESH:-0}" == 1 ]] && { echo f; exit 0; }; echo t; exit 0;;
  *" exec -T db psql "*"_prisma_migrations"*) [[ "${FAKE_APPLIED_FAIL:-0}" == 1 ]] && exit 1; printf "%b" "${FAKE_APPLIED:-0001_init\\n}"; exit 0;;
  *"--entrypoint ls api prisma/migrations"*) printf "%b" "${FAKE_SHIPPED:-0001_init\\nmigration_lock.toml\\n}"; exit 0;;
  *" exec -T db sh -c psql"*) cat >/dev/null; exit 0;;
  *"up -d --wait --wait-timeout 180 db"*) [[ "${FAKE_DB_FAIL:-0}" == 1 ]] && exit 1; exit 0;;
  *"--profile migrate run --rm migrate"*) [[ "${FAKE_MIGRATE_FAIL:-0}" == 1 ]] && exit 1; exit 0;;
  *"run --rm --no-deps -T api node dist/cli/version-seed.js"*) [[ "${FAKE_SEED_FAIL:-0}" == 1 ]] && exit 1; exit 0;;
  *" exec -T db pg_dump"*) echo "FAKE-DUMP"; exit 0;;
  *" ps -q "*) echo "cid-${*##* }";;
  *" ps --format"*) echo "";;
esac
exit 0
SH
chmod +x "$T/bin/docker"
export PATH="$T/bin:$PATH" FAKE_LOG="$T/docker.log"
export MASAHA_APP_DIR="$T/app" MASAHA_COMPOSE_FILE="$ROOT/deploy/compose.yaml"
mkdir -p "$T/secrets" && printf 'mig-secret' > "$T/secrets/migrator_db_password" && printf 'run-secret' > "$T/secrets/runtime_db_password"
sed -e "s#^MASAHA_BACKUP_DIR=.*#MASAHA_BACKUP_DIR=$T/backups#" -e "s#^MASAHA_SECRETS_DIR=.*#MASAHA_SECRETS_DIR=$T/secrets#" "$ROOT/deploy/env.example" > "$T/app/.env"
ok(){ echo "  ok: $*"; }; fail(){ echo "FAIL: $*"; cat "$FAKE_LOG"; exit 1; }

"$ROOT/scripts/ops/deploy.sh" sha-aaaaaaa 2>/dev/null
"$ROOT/scripts/ops/deploy.sh" sha-bbbbbbb 2>/dev/null
grep -q '^MASAHA_VERSION=sha-bbbbbbb$' "$T/app/.env" || fail "version not pinned"; ok "version pinned in .env"
[[ "$(wc -l < "$T/app/releases.log")" == 2 ]] || fail "releases log"; ok "releases recorded"
order="$(grep -nE 'pull|up -d --wait|exec -T db sh|pg_dump|migrate|version-seed|up -d --remove' "$FAKE_LOG" | tail -8 | sed -E 's/.*(pull|up -d --wait|exec -T db sh|pg_dump|run --rm migrate|version-seed|up -d --remove).*/\1/' | tr '\n' ' ')"
[[ "$order" == "pull up -d --wait exec -T db sh pg_dump run --rm migrate exec -T db sh version-seed up -d --remove " ]] || fail "order: $order"; ok "order pull -> db healthy -> roles -> backup -> migrate -> roles -> version seed -> up"
grep -q 'mig-secret\|run-secret' "$FAKE_LOG" && fail "a role password reached a command line"; ok "role passwords never on a command line"
# First deploy (no release yet): the very first commands bring the database up before any exec.
first="$(head -n 20 "$FAKE_LOG" | grep -nE 'up -d --wait .*db|exec -T db' | head -1)"
[[ "$first" == *"up -d --wait"* ]] || fail "first deploy: db not started before the backup exec ($first)"; ok "first deploy starts the database before the backup"
ls "$T/backups"/masaha-*-pre-sha-bbbbbbb.dump >/dev/null || fail "pre-deploy backup"; ok "pre-deploy backup taken"

: > "$FAKE_LOG"
if FAKE_MIGRATE_FAIL=1 "$ROOT/scripts/ops/deploy.sh" sha-ccccccc 2>/dev/null; then fail "migration failure not reported"; fi
grep -q 'up -d --remove-orphans' "$FAKE_LOG" && fail "app restarted after failed migration"
grep -q '^MASAHA_VERSION=sha-bbbbbbb$' "$T/app/.env" || fail "env not restored after failed migration"
ok "failed migration: app not restarted, env restored"

: > "$FAKE_LOG"
if FAKE_SEED_FAIL=1 "$ROOT/scripts/ops/deploy.sh" sha-ddddddd 2>/dev/null; then fail "seed refusal not reported"; fi
grep -q 'up -d --remove-orphans' "$FAKE_LOG" && fail "app restarted after a refused seed"
grep -q '^MASAHA_VERSION=sha-bbbbbbb$' "$T/app/.env" || fail "env not restored after a refused seed"
ok "refused version seed: app not restarted, env restored"

"$ROOT/scripts/ops/rollback.sh" 2>/dev/null
grep -q '^MASAHA_VERSION=sha-aaaaaaa$' "$T/app/.env" || fail "rollback version"
tail -1 "$T/app/releases.log" | grep -q 'sha-aaaaaaa sha-bbbbbbb rollback' || fail "rollback not recorded"
ok "rollback to previous version (app only)"

# One-way migrations (ARENA-012b): an app-only rollback that would cross one is refused.
"$ROOT/scripts/ops/deploy.sh" sha-eeeeeee 2>/dev/null
: > "$FAKE_LOG"
if FAKE_APPLIED='0001_init\n0014_field_encryption\n' FAKE_SHIPPED='0001_init\n' \
   "$ROOT/scripts/ops/rollback.sh" 2> "$T/oneway.log"; then fail "rollback across a one-way migration passed"; fi
grep -q "rollback to sha-aaaaaaa refused: it would cross one-way migration(s): 0014_field_encryption" "$T/oneway.log" || { cat "$T/oneway.log"; fail "no one-way refusal message"; }
grep -q '^MASAHA_VERSION=sha-eeeeeee$' "$T/app/.env" || fail "env not restored after a refused rollback"
grep -q 'up -d --remove-orphans api web' "$FAKE_LOG" && fail "app restarted by a refused rollback"
ok "rollback across a one-way migration refused, env restored, app untouched"
: > "$FAKE_LOG"
if FAKE_APPLIED_FAIL=1 "$ROOT/scripts/ops/rollback.sh" 2>/dev/null; then fail "rollback with unreadable migrations passed"; fi
grep -q '^MASAHA_VERSION=sha-eeeeeee$' "$T/app/.env" || fail "env not restored (unreadable migrations)"
ok "rollback refused when the applied migrations cannot be read (fail closed)"
# Both sides ship the one-way migration: allowed.
FAKE_APPLIED='0001_init\n0014_field_encryption\n' FAKE_SHIPPED='0001_init\n0014_field_encryption\n' \
  "$ROOT/scripts/ops/rollback.sh" 2>/dev/null || fail "rollback within the same side of 0014 refused"
ok "rollback that does not cross a one-way migration still works"

# …and through deploy.sh with an older tag: refused before backup/migrate/restart, pin restored.
pin="$(grep '^MASAHA_VERSION=' "$T/app/.env")"
: > "$FAKE_LOG"
if FAKE_APPLIED='0001_init\n0014_field_encryption\n' FAKE_SHIPPED='0001_init\n' \
   "$ROOT/scripts/ops/deploy.sh" sha-0000000 2> "$T/oneway-deploy.log"; then fail "deploy of an older image across a one-way migration passed"; fi
grep -q "deploy of sha-0000000 refused: it would cross one-way migration(s): 0014_field_encryption" "$T/oneway-deploy.log" || { cat "$T/oneway-deploy.log"; fail "no one-way refusal on deploy"; }
grep -qx "$pin" "$T/app/.env" || fail "version pin not restored after a refused deploy"
grep -qE 'pg_dump|run --rm migrate|version-seed|up -d --remove-orphans' "$FAKE_LOG" && fail "a refused deploy touched the database or the app"
ok "deploy of an older image across a one-way migration refused, pin restored, nothing run"
: > "$FAKE_LOG"
if FAKE_APPLIED_FAIL=1 "$ROOT/scripts/ops/deploy.sh" sha-1111111 2>/dev/null; then fail "deploy with unreadable migrations passed"; fi
grep -qx "$pin" "$T/app/.env" || fail "pin not restored (deploy, unreadable migrations)"
ok "deploy refused when the applied migrations cannot be read (fail closed)"
# The one-way list itself unreadable or empty → refused (never read as "nothing is one-way").
for bad in "$T/no-such-list" "$T/empty-list"; do
  printf '# comments only\n\n' > "$T/empty-list"
  : > "$FAKE_LOG"
  if MASAHA_ONE_WAY_MIGRATIONS="$bad" FAKE_APPLIED='0001_init\n0014_field_encryption\n' FAKE_SHIPPED='0001_init\n' \
     "$ROOT/scripts/ops/deploy.sh" sha-3333333 2> "$T/nolist.log"; then fail "deploy passed with the one-way list $(basename "$bad")"; fi
  grep -q "cannot read the one-way migrations list" "$T/nolist.log" || { cat "$T/nolist.log"; fail "no list refusal"; }
  grep -qx "$pin" "$T/app/.env" || fail "pin not restored (one-way list $(basename "$bad"))"
  grep -qE 'pg_dump|run --rm migrate|version-seed|up -d --remove-orphans| stop | down' "$FAKE_LOG" && fail "a refused deploy touched the database or the running app"
  : > "$FAKE_LOG"
  if MASAHA_ONE_WAY_MIGRATIONS="$bad" FAKE_APPLIED='0001_init\n0014_field_encryption\n' FAKE_SHIPPED='0001_init\n' \
     "$ROOT/scripts/ops/rollback.sh" 2>/dev/null; then fail "rollback passed with the one-way list $(basename "$bad")"; fi
  grep -qx "$pin" "$T/app/.env" || fail "pin not restored (rollback, one-way list $(basename "$bad"))"
  grep -qE 'up -d --remove-orphans| stop | down' "$FAKE_LOG" && fail "a refused rollback touched the running app"
done
ok "a missing or empty one-way list refuses deploy and rollback (fail closed), pin restored, app left running"
# A fresh database (no migrations table yet) is not a downgrade: the first deploy goes on.
FAKE_FRESH=1 FAKE_APPLIED_FAIL=1 "$ROOT/scripts/ops/deploy.sh" sha-2222222 2>/dev/null || fail "first deploy on a fresh database refused"
ok "a fresh database passes the one-way guard"

if "$ROOT/scripts/ops/deploy.sh" 'latest' 2>/dev/null; then fail "mutable tag accepted"; fi; ok "mutable tag 'latest' refused"
echo "PASS deploy/rollback"
