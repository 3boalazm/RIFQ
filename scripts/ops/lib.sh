#!/usr/bin/env bash
# Shared helpers for masaha ops scripts. Sourced, not executed.
set -euo pipefail

APP_DIR="${MASAHA_APP_DIR:-/opt/codeandcanvas/apps/masaha}"
ENV_FILE="${MASAHA_ENV_FILE:-$APP_DIR/.env}"
COMPOSE_FILE="${MASAHA_COMPOSE_FILE:-$APP_DIR/compose.yaml}"
RELEASES_LOG="${MASAHA_RELEASES_LOG:-$APP_DIR/releases.log}"
# PG mode: "compose" (default, via docker compose exec on the db service)
#          "direct"  (local isolated test: uses PGHOST/PGPORT/PGUSER from env)
PG_MODE="${MASAHA_PG_MODE:-compose}"

# One maintenance lock for deploy, rollback and a production restore: none of them may overlap
# (a deploy must not restart the API while a restore is between its gate and its cutover).
OPS_LOCK="${MASAHA_OPS_LOCK:-$APP_DIR/.ops.lock}"

log() { printf '%s [masaha-ops] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

load_env() {
  [[ -f "$ENV_FILE" ]] || die "env file not found: $ENV_FILE"
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
}

dc() { docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"; }

# Run a postgres client tool against the project DB.
pg_tool() {
  local tool="$1"; shift
  if [[ "$PG_MODE" == "direct" ]]; then
    "$tool" "$@"
  else
    dc exec -T db "$tool" -U "$POSTGRES_USER" "$@"
  fi
}

current_version() {
  [[ -f "$RELEASES_LOG" ]] || { echo ""; return; }
  tail -n 1 "$RELEASES_LOG" | awk '{print $2}'
}

previous_version() {
  [[ -f "$RELEASES_LOG" ]] || { echo ""; return; }
  tail -n 2 "$RELEASES_LOG" | head -n 1 | awk '{print $2}'
}

set_version_in_env() {
  local v="$1"
  [[ "$v" =~ ^(sha-[0-9a-f]{7,40}|v[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.]+)?)$ ]] || die "invalid version tag: $v"
  local tmp; tmp="$(mktemp)"
  if grep -q '^MASAHA_VERSION=' "$ENV_FILE"; then
    sed "s/^MASAHA_VERSION=.*/MASAHA_VERSION=$v/" "$ENV_FILE" > "$tmp"
  else
    cat "$ENV_FILE" > "$tmp"; echo "MASAHA_VERSION=$v" >> "$tmp"
  fi
  cat "$tmp" > "$ENV_FILE"; rm -f "$tmp"
}

# Takes the maintenance lock for the rest of this process (fd 9), or dies when another ops action
# holds it. Child processes inherit it.
ops_lock() {
  mkdir -p "$(dirname "$OPS_LOCK")"
  exec 9>>"$OPS_LOCK"
  flock -n 9 || die "another ops action (deploy, rollback or restore) holds the maintenance lock: $OPS_LOCK"
}

# ── schema compatibility (ARENA-012b) ────────────────────────────────────────────────────────────
# The migrations a database has applied (finished), one per line; fails when they cannot be read.
applied_migrations() {
  local database="${1:-$POSTGRES_DB}"
  pg_tool psql -X -v ON_ERROR_STOP=1 -d "$database" -tAc \
    "select migration_name from public._prisma_migrations where finished_at is not null order by 1"
}
# The migrations the CURRENTLY PINNED api image ships (or, in direct mode, this checkout).
shipped_migrations() {
  if [[ "$PG_MODE" == "direct" ]]; then
    find "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/apps/api/prisma/migrations" \
      -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort
  else
    dc run --rm --no-deps -T --entrypoint ls api prisma/migrations | grep -v '\.toml$' | sort
  fi
}
# Whether the database has a migrations table at all (a fresh install has none): t / f.
has_migrations_table() {
  pg_tool psql -X -v ON_ERROR_STOP=1 -d "${1:-$POSTGRES_DB}" -tAc \
    "select to_regclass('public._prisma_migrations') is not null"
}
# Prints the one-way migrations the database has applied that the target does not ship. FAILS
# (non-zero, nothing printed) when the manifest (scripts/ops/one-way-migrations, or
# MASAHA_ONE_WAY_MIGRATIONS) cannot be read or lists nothing: a missing list must never read as
# "no one-way migrations".
one_way_crossings() {
  local applied="$1" shipped="$2" list m entries=0 out=""
  list="${MASAHA_ONE_WAY_MIGRATIONS:-$(dirname "${BASH_SOURCE[0]}")/one-way-migrations}"
  [[ -f "$list" && -r "$list" ]] || return 1
  while IFS= read -r m || [[ -n "$m" ]]; do
    m="${m%%#*}"; m="${m//[[:space:]]/}"
    [[ -z "$m" ]] && continue
    entries=$((entries + 1))
    if grep -qx "$m" <<<"$applied" && ! grep -qx "$m" <<<"$shipped"; then out+="$m"$'\n'; fi
  done < "$list" || return 1
  (( entries > 0 )) || return 1
  printf '%s' "$out"
}

# The guard shared by deploy.sh and rollback.sh: can the CURRENTLY PINNED image run on this
# database? Refuses (prints why, returns 1) when the database has applied a one-way migration the
# image does not ship (scripts/ops/one-way-migrations) — the older API cannot read what the newer
# one transformed. Fails CLOSED when either side cannot be read. A fresh database passes.
one_way_guard() {
  local exists applied shipped crossed
  exists="$(has_migrations_table)" || { echo "cannot read the database's migration state"; return 1; }
  [[ "$exists" == f ]] && return 0
  applied="$(applied_migrations)" || { echo "cannot read the applied migrations"; return 1; }
  shipped="$(shipped_migrations)" || { echo "cannot list the target's migrations"; return 1; }
  [[ -n "$shipped" ]] || { echo "the target ships no migrations list"; return 1; }
  crossed="$(one_way_crossings "$applied" "$shipped")" \
    || { echo "cannot read the one-way migrations list"; return 1; }
  if [[ -n "$crossed" ]]; then
    echo "it would cross one-way migration(s): $(tr '\n' ' ' <<<"$crossed")"
    return 1
  fi
}
