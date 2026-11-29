#!/usr/bin/env bash
# Regression for scripts/ci/check-security-docs.sh: passes on the repository, fails on a missing
# section, a stale path reference, and a missing document — in a scratch copy, never in place.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
fail() { echo "FAIL: $*"; exit 1; }
# A scratch tree: every top-level entry of the repository linked in, docs/ rebuilt with its own
# copy of docs/security so the edits below never touch the real files.
copy() {
  rm -rf "$tmp/w"; mkdir -p "$tmp/w/docs"
  for entry in "$ROOT"/* "$ROOT"/.[!.]*; do
    name="$(basename "$entry")"
    [[ "$name" == docs ]] || ln -s "$entry" "$tmp/w/$name"
  done
  for entry in "$ROOT"/docs/*; do
    [[ "$(basename "$entry")" == security ]] || ln -s "$entry" "$tmp/w/docs/"
  done
  cp -r "$ROOT/docs/security" "$tmp/w/docs/security"
}
check() { (cd "$tmp/w" && bash "$ROOT/scripts/ci/check-security-docs.sh") >"$tmp/out" 2>&1; }

copy; check || fail "the repository's documents did not pass: $(cat "$tmp/out")"
copy; sed -i 's/^## 5. Open risks.*/## Open things/' "$tmp/w/docs/security/threat-model.md"
check && fail "a missing section passed"; grep -q 'no section "5. Open risks"' "$tmp/out" || fail "wrong message"
copy
# shellcheck disable=SC2016 # literal backticks
echo '| x | y | `apps/api/src/does-not-exist.ts` |' >>"$tmp/w/docs/security/threat-model.md"
check && fail "a stale reference passed"; grep -q "does-not-exist.ts" "$tmp/out" || fail "wrong message"
copy; rm "$tmp/w/docs/security/checklist.md"
check && fail "a missing checklist passed"
echo "ok: check-security-docs fails on a missing section, a stale path and a missing document"
