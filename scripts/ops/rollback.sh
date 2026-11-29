#!/usr/bin/env bash
# Roll the app back to the previous recorded version (or a given one). DB is NOT touched:
# migrations are additive-first, so version N-1 must run on schema N — EXCEPT across a one-way
# migration (scripts/ops/one-way-migrations), which this script refuses. A DB restore is a separate,
# owner-approved action (restore.sh --into-production) and is the last resort.
# Usage: rollback.sh [version] [public_base_url]
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
load_env
ops_lock
target="${1:-$(previous_version)}"; url="${2:-}"
[[ -n "$target" && "$target" != "none" ]] || die "no previous version recorded"
cur="$(current_version)"
log "rollback ${cur:-?} -> $target (app only)"
set_version_in_env "$target"
load_env
dc pull api web || { set_version_in_env "$cur"; die "pull failed; env restored"; }
# An app-only rollback must not cross a one-way migration (scripts/ops/one-way-migrations): the
# older API cannot work with data the newer one has transformed. Fail CLOSED when either side
# cannot be read.
if ! why="$(one_way_guard)"; then
  set_version_in_env "$cur"
  die "rollback to $target refused: $why— env restored. Deploy a fixed forward version, or restore a backup (owner-approved, restore.sh)."
fi
dc up -d --remove-orphans api web
"$(dirname "$0")/health.sh" 180 "$url"
printf '%s %s %s rollback\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$target" "${cur:-none}" >> "$RELEASES_LOG"
log "rollback ok: $target"
