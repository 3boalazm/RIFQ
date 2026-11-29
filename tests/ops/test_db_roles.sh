#!/usr/bin/env bash
# Isolated test of scripts/ops/db_roles.sh with a fake `docker` (no daemon, no database): both
# passwords are read and validated BEFORE any SQL reaches psql, and they travel on stdin only.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/app" "$T/secrets"
cat > "$T/bin/docker" <<'SH'
#!/usr/bin/env bash
echo "docker $*" >> "$FAKE_LOG"
cat > "$FAKE_STDIN"
exit 0
SH
chmod +x "$T/bin/docker"
export PATH="$T/bin:$PATH" FAKE_LOG="$T/docker.log" FAKE_STDIN="$T/stdin.sql"
export MASAHA_APP_DIR="$T/app" MASAHA_COMPOSE_FILE="$ROOT/deploy/compose.yaml"
sed -e "s#^MASAHA_SECRETS_DIR=.*#MASAHA_SECRETS_DIR=$T/secrets#" "$ROOT/deploy/env.example" > "$T/app/.env"
ok(){ echo "  ok: $*"; }; fail(){ echo "FAIL: $*"; exit 1; }
reset(){ : > "$FAKE_LOG"; rm -f "$FAKE_STDIN"; }

printf 'mig-secret' > "$T/secrets/migrator_db_password"
printf "run'secret" > "$T/secrets/runtime_db_password"
reset; "$ROOT/scripts/ops/db_roles.sh" 2>/dev/null || fail "happy path"
grep -q "mig-secret\|run'secret" "$FAKE_LOG" && fail "a password reached the command line"
grep -q "^\\\\set migrator_pw 'mig-secret'$" "$FAKE_STDIN" || fail "migrator password not set on stdin"
grep -q "^\\\\set runtime_pw 'run''secret'$" "$FAKE_STDIN" || fail "runtime password not quoted on stdin"
ok "passwords on stdin only, quoted"

for missing in migrator_db_password runtime_db_password; do
  mv "$T/secrets/$missing" "$T/$missing.bak"
  reset
  if "$ROOT/scripts/ops/db_roles.sh" 2>/dev/null; then fail "ran without $missing"; fi
  [[ -s "$FAKE_LOG" ]] && fail "docker was called without $missing"
  mv "$T/$missing.bak" "$T/secrets/$missing"
done
ok "a missing password file stops before any SQL is sent"

cp "$T/secrets/runtime_db_password" "$T/keep"; : > "$T/secrets/runtime_db_password"
reset; if "$ROOT/scripts/ops/db_roles.sh" 2>/dev/null; then fail "ran with an empty password"; fi
[[ -s "$FAKE_LOG" ]] && fail "docker was called with an empty password"
cp "$T/keep" "$T/secrets/runtime_db_password"; ok "an empty password file stops before any SQL is sent"

printf 'same' > "$T/secrets/migrator_db_password"; printf 'same' > "$T/secrets/runtime_db_password"
reset; if "$ROOT/scripts/ops/db_roles.sh" 2>/dev/null; then fail "ran with identical passwords"; fi
[[ -s "$FAKE_LOG" ]] && fail "docker was called with identical passwords"; ok "identical passwords refused"
echo "PASS db_roles"
