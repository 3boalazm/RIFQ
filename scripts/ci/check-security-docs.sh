#!/usr/bin/env bash
# ARENA-012b: the security documents exist, keep their sections, and reference only paths that
# exist (a renamed file leaves a stale mitigation otherwise). Run from the repository root.
set -euo pipefail
fail=0
need() { [[ -f "$1" ]] || { echo "FAIL: missing $1"; fail=1; }; }
section() { grep -q "^## $2" "$1" || { echo "FAIL: $1 has no section \"$2\""; fail=1; }; }
need docs/security/threat-model.md
need docs/security/checklist.md
need docs/security/audit-coverage.md
if [[ $fail == 0 ]]; then
  for s in "1. Assets" "2. Actors" "3. Entry points" "4. Threats and mitigations" "5. Open risks"; do
    section docs/security/threat-model.md "$s"
  done
  section docs/security/audit-coverage.md "Deliberately not audited"
  grep -q -- "- \[ \]" docs/security/checklist.md || { echo "FAIL: checklist has no items"; fail=1; }
  # Every repository path quoted in backticks must exist (globs and env names are skipped).
  # shellcheck disable=SC2016 # literal backticks in the pattern
  for doc in docs/security/*.md; do
    while IFS= read -r ref; do
      [[ -e "$ref" ]] || { echo "FAIL: $doc references $ref, which does not exist"; fail=1; }
    done < <(grep -o '`[a-zA-Z0-9_./-]*/[a-zA-Z0-9_./-]*`' "$doc" | tr -d '`' | grep -Ev '^(identity|clinical)\.|\*|^/|^deploy/secrets/' | sort -u)
  done
fi
[[ $fail == 0 ]] && echo "ok: security docs present, sectioned, and every referenced path exists"
exit "$fail"
