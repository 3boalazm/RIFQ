#!/usr/bin/env bash
# Regression for scripts/ci/local-verify.sh (GPT on #59): when its PostgreSQL port is already held by
# another server, the run must fail its database setup and send nothing to that server; on a free
# port the setup passes. Uses VERIFY_ONLY_DB_SETUP=1, so only the database setup runs.
# Usage: tests/ci/test_local_verify_guards.sh [sha]
# The verifier under test is the one next to this file (same checkout/worktree), so a run pinned to a
# SHA tests that SHA's script, whatever the caller's checkout holds.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
SHA="${1:-$(git -C "$REPO" rev-parse HEAD)}"
SCRIPT="$REPO/scripts/ci/local-verify.sh"
tmp="$(mktemp -d)"; trap 'kill "${holder:-0}" 2>/dev/null || true; rm -rf "$tmp"' EXIT
fail() { echo "FAIL: $*"; exit 1; }

# A stand-in "other server" on a port: records every connection it receives.
port="$(python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
python3 -I -c '
import socket, sys
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", int(sys.argv[1]))); s.listen(8)
open(sys.argv[2], "w").close()
while True:
    c, _ = s.accept(); open(sys.argv[2], "a").write("x\n"); c.close()
' "$port" "$tmp/hits" &
holder=$!
for _ in $(seq 1 50); do [[ -f "$tmp/hits" ]] && break; sleep 0.1; done

set +e
(cd "$REPO" && VERIFY_PG_PORT="$port" VERIFY_ONLY_DB_SETUP=1 bash "$SCRIPT" "$SHA" "$tmp/held.md") >/dev/null 2>&1
held=$?
set -e
[[ $held -ne 0 ]] || fail "a held port did not fail the run"
grep -q "SETUP-ONLY RUN" "$tmp/held.md" || fail "setup-only output not labelled"
grep -q "database setup .* | ❌ |" "$tmp/held.md" || fail "no ❌ database-setup row: $(cat "$tmp/held.md")"
[[ ! -s "$tmp/hits" ]] || fail "the run sent $(wc -l <"$tmp/hits") connection(s) to the other server"
echo "ok: a held port fails the setup and receives nothing"

set +e
(cd "$REPO" && VERIFY_ONLY_DB_SETUP=1 bash "$SCRIPT" "$SHA" "$tmp/free.md") >/dev/null 2>&1
free=$?
set -e
[[ $free -eq 0 ]] || fail "a free port did not pass: $(cat "$tmp/free.md")"
grep -q "database setup .* | ✅ |" "$tmp/free.md" || fail "no ✅ database-setup row"
echo "ok: a free port passes the setup"
