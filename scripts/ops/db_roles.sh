#!/usr/bin/env bash
# Create/update the migrator (DDL) and runtime (DML-only) database roles, idempotently, from the
# secret files migrator_db_password and runtime_db_password. The passwords travel on STDIN to
# psql inside the db container (never in an argument list). deploy.sh runs it before and after
# the migrations. Usage: db_roles.sh
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
load_env

secret() {
  local f="${MASAHA_SECRETS_DIR:?}/$1" v
  [[ -s "$f" ]] || die "missing or empty secret file $1"
  v="$(tr -d '\n' <"$f")" || die "cannot read secret file $1"
  [[ -n "$v" ]] || die "empty secret $1"
  printf '%s' "$v"
}
quote() { printf "'%s'" "${1//\'/\'\'}"; }
SQL="$(dirname "$0")/../../deploy/db/roles.sql"
[[ -f "$SQL" ]] || die "missing deploy/db/roles.sql"

# Read and validate BOTH secrets before anything reaches psql: a failed read must never turn into
# an empty password that would overwrite an existing role's password.
migrator_pw="$(secret migrator_db_password)"
runtime_pw="$(secret runtime_db_password)"
[[ -n "$migrator_pw" && -n "$runtime_pw" ]] || die "role passwords missing"
[[ "$migrator_pw" != "$runtime_pw" ]] || die "migrator and runtime passwords must differ"

# shellcheck disable=SC2016  # $POSTGRES_* expand in the container's shell, from its own env
{
  printf '\\set migrator_pw %s\n' "$(quote "$migrator_pw")"
  printf '\\set runtime_pw %s\n' "$(quote "$runtime_pw")"
  cat "$SQL"
} | dc exec -T db sh -c 'psql -q -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f -' >/dev/null
log "database roles ok"
