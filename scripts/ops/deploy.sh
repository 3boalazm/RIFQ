#!/usr/bin/env bash
# Deploy an immutable, CI-built version. Runs ON the server, only after explicit owner approval for this deploy.
# Order: verify tag -> pull -> db up (healthy) -> roles -> backup -> migrate (additive-first) -> roles -> version seed -> up -> health -> record release.
# Usage: deploy.sh <version> [public_base_url]
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
load_env
ops_lock
v="${1:?usage: deploy.sh <version> [public_base_url]}"; url="${2:-}"
prev="$(current_version)"
log "deploy $v (previous: ${prev:-none})"

set_version_in_env "$v"
load_env
dc pull api web migrate || { set_version_in_env "${prev:-$v}"; die "pull failed; env restored"; }
# The backup execs into the db container, so it must be running and healthy first. On the very
# first deploy this starts PostgreSQL on its empty volume (the backup is then an empty dump).
dc up -d --wait --wait-timeout 180 db || { set_version_in_env "${prev:-$v}"; die "database did not become healthy; env restored"; }
# Deploying an OLDER image is a rollback too (ARENA-012b): refused before anything else touches
# the database or the app when it would cross a one-way migration (scripts/ops/one-way-migrations).
if ! why="$(one_way_guard)"; then
  set_version_in_env "${prev:-$v}"
  die "deploy of $v refused: $why— env restored, app untouched. Deploy a version that ships them."
fi
# Migrator (DDL) and runtime (DML-only) roles, idempotent; again after migrate for new objects.
"$(dirname "$0")/db_roles.sh" || { set_version_in_env "${prev:-$v}"; die "database roles failed; env restored"; }
"$(dirname "$0")/backup.sh" "pre-$v" >/dev/null
dc --profile migrate run --rm migrate || { set_version_in_env "${prev:-$v}"; die "migration failed; app not restarted, env restored. See runbook: migrations"; }
"$(dirname "$0")/db_roles.sh" || { set_version_in_env "${prev:-$v}"; die "database roles failed after migrate; app not restarted, env restored"; }
# Publish assessment-v0 from the image's seed on a fresh database; a no-op when the same content
# is already published, and a refusal (deploy stops, app not restarted) when the published v0
# differs — a published version is immutable; change it through the admin lifecycle instead.
dc run --rm --no-deps -T api node dist/cli/version-seed.js || { set_version_in_env "${prev:-$v}"; die "version seed failed or refused; app not restarted, env restored. See runbook: consent texts"; }
dc up -d --remove-orphans db api web
if ! "$(dirname "$0")/health.sh" 180 "$url"; then
  log "health failed after deploy — run scripts/ops/rollback.sh (needs owner go-ahead)"
  exit 2
fi
printf '%s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$v" "${prev:-none}" >> "$RELEASES_LOG"
log "deploy ok: $v"
