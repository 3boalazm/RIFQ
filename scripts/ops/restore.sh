#!/usr/bin/env bash
# Restore a masaha backup. A restore NEVER goes straight into the live database, and it always
# passes the RESTORE GATE (contract 0.15.1-draft, D50/D51): the deletion ledger is applied to the
# restored copy, so an account deleted after the backup was taken stays deleted.
#
# Default (safe): restore into a scratch database, run the gate on it (no fence), verify, drop it.
#   restore.sh <file.dump>
# Real restore (only with the owner's explicit approval for this exact action; the API STOPPED):
#   restore.sh <file.dump> --into-production --i-have-owner-approval
#   → restore into an isolated stage database → FENCE the off-host store and apply EVERY ledger
#     entry (apply-deletions --fence) → verify → switch (the live DB is kept as
#     <db>_pre_restore_<UTC time>) → re-apply the database roles → start the API, which
#     reconciles the ledger again before it accepts requests.
# The gate REFUSES (the restore stops, the live DB untouched) when the off-host ledger cannot be
# read, its chain is broken, rows of a listed account remain, or the restored DB records
# deletions while no store is configured. Overriding that needs the owner's recorded decision.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
[[ "$PG_MODE" == "direct" ]] || load_env

usage="usage: restore.sh <file.dump> [--into-production --i-have-owner-approval] [--deletion-never-enabled]"
file="${1:?$usage}"; shift
mode=""; ack=""; attest=false
for arg in "$@"; do
  case "$arg" in
    --into-production) mode="$arg" ;;
    --i-have-owner-approval) ack="$arg" ;;
    # The owner's recorded decision, needed when NO off-host store is configured: nothing on this
    # host can prove that deletion never ran. Recorded in restore-decisions.log.
    --deletion-never-enabled) attest=true ;;
    *) die "$usage" ;;
  esac
done
[[ -f "$file" ]] || die "no such file: $file"
if [[ -f "$file.sha256" ]]; then
  ( cd "$(dirname "$file")" && sha256sum -c "$(basename "$file").sha256" >/dev/null ) || die "checksum mismatch"
  log "checksum ok"
else
  die "missing $file.sha256 — refusing to restore an unverified file"
fi

db="${POSTGRES_DB:?}"
if [[ "$attest" == true && -n "${MASAHA_DELETION_JOURNAL:-}" ]]; then
  die "this deployment is configured for deletion (MASAHA_DELETION_JOURNAL is set): --deletion-never-enabled cannot apply"
fi
production=false
if [[ "$mode" == "--into-production" ]]; then
  [[ "$ack" == "--i-have-owner-approval" ]] || die "production restore needs --i-have-owner-approval"
  production=true
  # Held through the cutover: no deploy or rollback can restart the API in between.
  ops_lock
  if [[ "$PG_MODE" != "direct" ]]; then
    # Fail CLOSED: the API must be confirmed stopped (exited/dead/created) or absent. Running,
    # paused, restarting or removing — or a state that cannot be established — refuses.
    states="$(dc ps --all --format '{{.Service}} {{.State}}')" || die "cannot establish whether the API is running: refusing to restore"
    api_state="$(awk '$1 == "api" { print $2 }' <<<"$states")"
    case "$api_state" in
      ""|exited|dead|created) ;;
      *) die "the API is not stopped (state: $api_state): stop it first (no delete may start or finish during a restore)" ;;
    esac
  fi
  target="${db}_restore_stage"
  log "PRODUCTION restore: staging into $target (the live database is not touched until the gate passes)"
else
  target="${db}_restore_check"
fi
pg_tool dropdb --if-exists "$target"
pg_tool createdb "$target"

# The restored objects belong to the migrator (it runs every later migration), as they did live;
# the runtime keeps DML only (db_roles.sh re-applies its grants after the switch).
owner="${MASAHA_RESTORE_OWNER_ROLE:-masaha_migrator}"
role_args=()
if [[ -n "$(pg_tool psql -d postgres -tAc "select 1 from pg_roles where rolname = '$owner'")" ]]; then
  pg_tool psql -d postgres -q -c "grant create on database \"$target\" to \"$owner\"" >/dev/null
  # public holds _prisma_migrations and is the migrator's, as on the live database (roles.sql).
  pg_tool psql -d "$target" -q -c "alter schema public owner to \"$owner\"" >/dev/null
  role_args=(--role="$owner")
elif [[ "$production" == true ]]; then
  pg_tool dropdb --if-exists "$target"
  die "role $owner does not exist: run db_roles.sh first (restored objects must belong to the migrator)"
else
  log "role $owner absent: scratch check restores without an owner role"
fi
if [[ "$PG_MODE" == "direct" ]]; then
  pg_restore --clean --if-exists --no-owner --no-privileges "${role_args[@]}" -d "$target" "$file"
else
  dc exec -T db pg_restore -U "$POSTGRES_USER" --clean --if-exists --no-owner --no-privileges "${role_args[@]}" -d "$target" < "$file"
fi

tables="$(pg_tool psql -d "$target" -tAc "select count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema')")"
log "restored into $target: $tables tables"
if pg_tool psql -d "$target" -tAc "select to_regclass('public._prisma_migrations') is not null" | grep -q t; then
  last="$(pg_tool psql -d "$target" -tAc "select migration_name from public._prisma_migrations where finished_at is not null order by finished_at desc limit 1")"
  log "last applied migration: ${last:-none}"
fi

# ── the restore gate ────────────────────────────────────────────────────────────────────────────
# Runs one of the API's own CLIs (dist/cli/<name>.js) against the restored copy only.
api_cli() {
  local name="$1" database="$2"; shift 2
  if [[ "$PG_MODE" == "direct" ]]; then
    local root cmd
    root="$(cd "$(dirname "$0")/../.." && pwd)"
    cmd=(node "$root/apps/api/dist/cli/${name}.js")
    # Test hook (an apply-deletions stand-in): a command line, split on spaces.
    # shellcheck disable=SC2206
    [[ "$name" == apply-deletions && -n "${MASAHA_APPLY_DELETIONS:-}" ]] && cmd=(${MASAHA_APPLY_DELETIONS})
    MASAHA_RESTORE_DATABASE_URL="postgresql:///${database}?host=${PGHOST:-/tmp}&user=${PGUSER:-postgres}${PGPORT:+&port=$PGPORT}" \
      "${cmd[@]}" "$@" >&2
  else
    local pw
    pw="$(cat "${MASAHA_SECRETS_DIR:?set in .env}/postgres_password")"
    # The URL travels in the environment (never on a command line); the superuser owns the restored objects.
    MASAHA_RESTORE_DATABASE_URL="postgresql://${POSTGRES_USER}:${pw}@db:5432/${database}" \
      dc run --rm --no-deps -T -e MASAHA_RESTORE_DATABASE_URL api node "dist/cli/${name}.js" "$@" >&2
  fi
}
apply_deletions() { api_cli apply-deletions "$@"; }

# One state probe. It only RETURNS its status: every caller assigns it on its own line and stops
# on failure (`v="$(probe …)" || refuse …`) before interpreting anything, so a failed query is
# never read as "no evidence" (a `die` inside $( ) would only leave the subshell).
# Test-only faults (NODE_ENV=test): MASAHA_RESTORE_FAULT=live-probe breaks the live-ledger probe;
# …,cleanup also makes the stage cleanup fail.
fault_on() { [[ "${NODE_ENV:-}" == test && ",${MASAHA_RESTORE_FAULT:-}," == *",$1,"* ]]; }
probe() {
  local database="$1" query="$2"
  if fault_on live-probe && [[ "$database" == "$db" ]]; then query="select * from no_such_relation_injected"; fi
  pg_tool psql -X -v ON_ERROR_STOP=1 -d "$database" -tAc "$query"
}
# Refuses: tries to drop the stage, and exits whatever the cleanup does (the gate and the cutover
# below are never reached).
refuse() {
  if fault_on cleanup; then log "stage cleanup failed (injected): $target may remain"
  else pg_tool dropdb --if-exists "$target" || log "stage cleanup failed: $target may remain"; fi
  die "$1"
}

# State OUTSIDE the backup: the live database's ledger cache ("absent" when the live DB is gone).
live_exists="$(probe postgres "select count(*) from pg_database where datname = '$db'")" \
  || refuse "cannot establish the database state (postgres): refusing to restore"
if [[ "$live_exists" == 1 ]]; then
  live_has_ledger="$(probe "$db" "select to_regclass('identity.deletion_ledger') is not null")" \
    || refuse "cannot establish the database state ($db): refusing to restore"
  if [[ "$live_has_ledger" == t ]]; then
    live_deletions="$(probe "$db" "select count(*) from identity.deletion_ledger")" \
      || refuse "cannot establish the database state ($db): refusing to restore"
  elif [[ "$live_has_ledger" == f ]]; then
    live_deletions=0 # the live schema predates the ledger (migration 0012): no deletion ever ran
  else
    refuse "cannot establish the live ledger state: refusing to restore"
  fi
elif [[ "$live_exists" == 0 ]]; then
  live_deletions=absent
else
  refuse "cannot establish whether the live database exists: refusing to restore"
fi
[[ "$live_deletions" == absent || "$live_deletions" =~ ^[0-9]+$ ]] || refuse "cannot establish the live ledger state: refusing to restore"

# Schema compatibility (ARENA-012b): the API this host runs expects every migration it ships to be
# applied, and starts with one-time steps that read the newest columns (field encryption). A backup
# taken before one of them cannot be served by this version: refused before the gate and the
# cutover, in check mode too (it cannot be restored here).
stage_applied="$(applied_migrations "$target")" || refuse "cannot read the backup's applied migrations: refusing to restore"
this_version="$(shipped_migrations)" || refuse "cannot list this version's migrations: refusing to restore"
[[ -n "$this_version" ]] || refuse "this version ships no migrations list: refusing to restore"
missing="$(comm -13 <(sort <<<"$stage_applied") <(sort <<<"$this_version") | tr '\n' ' ')"
if [[ -n "${missing// /}" ]]; then
  refuse "the backup's schema is older than this version (not applied in it: ${missing% }) — this version cannot serve it; nothing switched, the live database is untouched"
fi
# …and newer: a migration this version does not know (a later, possibly one-way, schema) cannot be
# served by it either.
unknown="$(comm -23 <(sort <<<"$stage_applied") <(sort <<<"$this_version") | tr '\n' ' ')"
if [[ -n "${unknown// /}" ]]; then
  refuse "the backup's schema is newer than this version (unknown here: ${unknown% }) — restore it with the version it was taken from; nothing switched, the live database is untouched"
fi
# The field key (ARENA-012b): a backup encrypted with another key would leave an API that refuses
# to start. Checked on the stage, before the gate fences the store and before the cutover.
if ! api_cli check-field-key "$target"; then
  refuse "the backup's field encryption key differs from this host's FIELD_ENCRYPTION_KEY — nothing switched, the live database is untouched"
fi

has_identity="$(probe "$target" "select to_regclass('identity.deletion_ledger') is not null")" \
  || refuse "cannot establish the database state ($target): refusing to restore"
if [[ "$has_identity" == "t" ]]; then
  gate_args=(--live-deletions "$live_deletions")
  # The host's journal setting travels explicitly: the one-off container never sees the .env.
  [[ -n "${MASAHA_DELETION_JOURNAL:-}" ]] && gate_args+=(--deletion-configured)
  [[ "$production" == true ]] && gate_args+=(--fence)
  if [[ "$attest" == true ]]; then
    gate_args+=(--owner-attests-deletion-never-enabled)
    decisions="${MASAHA_DECISIONS_LOG:-$APP_DIR/restore-decisions.log}"
    mkdir -p "$(dirname "$decisions")"
    printf '%s restore %s: owner attests deletion was never enabled (--deletion-never-enabled)\n' \
      "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(basename "$file")" >> "$decisions"
    log "recorded the owner's attestation in $decisions"
  fi
  if ! apply_deletions "$target" "${gate_args[@]}"; then
    pg_tool dropdb --if-exists "$target"
    die "restore gate REFUSED: nothing switched, the live database is untouched (the owner's recorded decision is needed to go on)"
  fi
  log "restore gate passed"
elif [[ "$production" == true ]]; then
  pg_tool dropdb --if-exists "$target"
  die "the backup has no deletion ledger table (older than migration 0012): refusing a production restore without the gate"
else
  log "restore gate skipped: the backup predates the deletion ledger (scratch check only)"
fi

if [[ "$production" != true ]]; then
  pg_tool dropdb "$target"
  log "restore check passed; scratch db dropped"
  exit 0
fi

# ── switch ──────────────────────────────────────────────────────────────────────────────────────
kept="${db}_pre_restore_$(date -u +%Y%m%dT%H%M%SZ)"
# Test-only fault hook: fail between the two renames (honoured only with NODE_ENV=test).
fault=""
[[ "${NODE_ENV:-}" == test && "${MASAHA_RESTORE_FAULT:-}" == second-rename ]] && fault="select 1/0;"
pg_tool psql -d postgres -q \
  -c "select pg_terminate_backend(pid) from pg_stat_activity where datname in ('$db', '$target') and pid <> pg_backend_pid()" >/dev/null
if [[ -n "$(pg_tool psql -d postgres -tAc "select 1 from pg_database where datname = '$db'")" ]]; then
  # ONE transaction: both renames happen, or neither (the live name never goes missing).
  cutover="alter database \"$db\" rename to \"$kept\"; $fault alter database \"$target\" rename to \"$db\";"
  switched="the previous live database is kept as $kept"
else
  # The live database is gone (total volume loss): promote the verified stage only.
  cutover="$fault alter database \"$target\" rename to \"$db\";"
  switched="there was no live database to keep"
fi
if ! pg_tool psql -d postgres -v ON_ERROR_STOP=1 -q -1 -c "$cutover" >/dev/null; then
  pg_tool dropdb --if-exists "$target"
  die "cutover failed: nothing switched, the live database (if any) is unchanged"
fi
log "switched: $db is the restored copy; $switched"
if [[ "$PG_MODE" == "direct" ]]; then
  log "start the API now (it reconciles the deletion ledger before accepting requests)"
else
  "$(dirname "$0")/db_roles.sh"
  dc up -d api web
  log "API started; it reconciles the deletion ledger before accepting requests"
fi
