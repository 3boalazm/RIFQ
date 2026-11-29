#!/usr/bin/env bash
# First deploy through the REAL path: scripts/ops/deploy.sh driving deploy/compose.yaml, its
# `secrets:` declarations and its services (db, migrate, api, web), on an empty data directory,
# with the secrets laid out exactly as SERVER-002 C1 prescribes (directory deploy:10001 0750,
# files deploy:10001 0440). GPT review of PR #29, round 5: "run migrate, seed, and API readiness on
# an empty volume through the actual Compose services and their secrets: declarations".
#
# The CI-built images are pushed to a throwaway registry on 127.0.0.1 so deploy.sh's own `pull`
# runs unchanged. All values are throwaway CI values. A second deploy of the same version must be
# a no-op (roles rotate idempotently, the version seed reports unchanged).
#
# Usage: tests/ops/test_compose_first_deploy.sh <api-image> <web-image (API mode)>
set -euo pipefail

API_IMAGE="${1:?usage: test_compose_first_deploy.sh <api-image> <web-image>}"
WEB_IMAGE="${2:?usage: test_compose_first_deploy.sh <api-image> <web-image>}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ID="masaha-firstdeploy-$$"
REG="$ID-registry"
REG_PORT="${REG_PORT:-5055}"
EDGE="$ID-edge"
VERSION="sha-$(printf '%07x' $$)"
WORK="$(mktemp -d)"
APP="$WORK/app"; DATA="$WORK/data"; BACKUPS="$WORK/backups"; SECRETS="$APP/secrets"
mkdir -p "$APP" "$DATA" "$BACKUPS" "$SECRETS"
log() { printf 'test_compose_first_deploy: %s\n' "$*" >&2; }

export MASAHA_APP_DIR="$APP" MASAHA_COMPOSE_FILE="$ROOT/deploy/compose.yaml"
dc() { docker compose --env-file "$APP/.env" -f "$MASAHA_COMPOSE_FILE" "$@"; }

cleanup() {
  local rc=$?
  if [[ $rc -ne 0 ]]; then
    log "--- compose ps ---"; dc ps -a >&2 || true
    for s in db api web; do log "--- $s logs ---"; dc logs --no-color --tail 40 "$s" >&2 || true; done
  fi
  dc --profile migrate down -v --remove-orphans >/dev/null 2>&1 || true
  docker rm -f "$REG" >/dev/null 2>&1 || true
  docker network rm "$EDGE" >/dev/null 2>&1 || true
  sudo -n rm -rf "$WORK" || true
  exit $rc
}
trap cleanup EXIT

# Throwaway registry, loopback only.
docker run -d --name "$REG" -p "127.0.0.1:$REG_PORT:5000" registry:2 >/dev/null
for _ in $(seq 1 30); do curl -fsS "http://127.0.0.1:$REG_PORT/v2/" >/dev/null 2>&1 && break; sleep 1; done
REGISTRY="127.0.0.1:$REG_PORT/masaha"
docker tag "$API_IMAGE" "$REGISTRY/masaha-api:$VERSION"
docker tag "$WEB_IMAGE" "$REGISTRY/masaha-web:$VERSION"
docker push -q "$REGISTRY/masaha-api:$VERSION" >/dev/null
docker push -q "$REGISTRY/masaha-web:$VERSION" >/dev/null
docker rmi "$REGISTRY/masaha-api:$VERSION" "$REGISTRY/masaha-web:$VERSION" >/dev/null  # deploy.sh must pull them

docker network create "$EDGE" >/dev/null   # on the server: the NPM edge network (owner step)

# .env exactly as deploy/env.example, with throwaway paths.
sed -e "s#^MASAHA_REGISTRY=.*#MASAHA_REGISTRY=$REGISTRY#" \
    -e "s#^MASAHA_DATA_DIR=.*#MASAHA_DATA_DIR=$DATA#" \
    -e "s#^MASAHA_BACKUP_DIR=.*#MASAHA_BACKUP_DIR=$BACKUPS#" \
    -e "s#^MASAHA_SECRETS_DIR=.*#MASAHA_SECRETS_DIR=$SECRETS#" \
    -e "s#^MASAHA_EDGE_NETWORK=.*#MASAHA_EDGE_NETWORK=$EDGE#" \
    -e "s#^PUBLIC_BASE_URL=.*#PUBLIC_BASE_URL=https://masaha.test#" \
    "$ROOT/deploy/env.example" >"$APP/.env"
chmod 600 "$APP/.env"
POSTGRES_DB="$(sed -n 's/^POSTGRES_DB=//p' "$APP/.env")"
POSTGRES_USER="$(sed -n 's/^POSTGRES_USER=//p' "$APP/.env")"

# Secrets: the files deploy/secrets.example/README.md lists, generated the way it says.
rnd() { head -c "$1" /dev/urandom | base64 | tr -d '\n/+='; }
MIG_PW="$(rnd 24)"; RUN_PW="$(rnd 24)"
printf '%s' "$(rnd 36)" >"$SECRETS/postgres_password"
printf '%s' "$MIG_PW" >"$SECRETS/migrator_db_password"
printf '%s' "$RUN_PW" >"$SECRETS/runtime_db_password"
printf 'postgresql://masaha_migrator:%s@db:5432/%s?schema=public' "$MIG_PW" "$POSTGRES_DB" >"$SECRETS/migrator_database_url"
printf 'postgresql://masaha_runtime:%s@db:5432/%s?schema=public' "$RUN_PW" "$POSTGRES_DB" >"$SECRETS/database_url"
printf '%s' "$(rnd 48)" >"$SECRETS/session_secret"
head -c 32 /dev/urandom | base64 | tr -d '\n' >"$SECRETS/field_encryption_key"
head -c 32 /dev/urandom | base64 | tr -d '\n' >"$SECRETS/email_code_key"
# The single setup procedure from the README / SERVER-002 C1 (the runner user stands in for deploy).
sudo -n chown -R "$(id -u)":10001 "$SECRETS"
chmod 0750 "$SECRETS"
chmod 0440 "$SECRETS"/*

log "first deploy of $VERSION on an empty data directory"
"$ROOT/scripts/ops/deploy.sh" "$VERSION"

# The API reads its secrets through the Compose declarations, with the host modes.
mode="$(dc exec -T api stat -c '%a %u:%g' /run/secrets/database_url)"
[[ "$mode" == "440 $(id -u):10001" ]] || { log "FAIL: /run/secrets/database_url is '$mode'"; exit 1; }
dc exec -T api sh -c '! cat /run/secrets/postgres_password 2>/dev/null' >/dev/null \
  || { log "FAIL: api can read postgres_password (not declared for it)"; exit 1; }

ready="$(dc exec -T api node -e "fetch('http://127.0.0.1:3001/api/health/ready').then(r=>r.text()).then(t=>console.log(t))")"
if ! grep -q '"status":"ok"' <<<"$ready" || ! grep -q '"migrations":"match"' <<<"$ready"; then
  log "FAIL: readiness: $ready"; exit 1
fi
grep -q "\"version\":\"$VERSION\"" <<<"$ready" || { log "FAIL: version: $ready"; exit 1; }

psql_admin() { dc exec -T db psql -qtAX -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"; }
# The API connects as the DML-only runtime role and nothing else.
users="$(psql_admin "select string_agg(distinct usename, ',') from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and usename is not null")"
[[ "$users" == "masaha_runtime" ]] || { log "FAIL: connected roles: '$users'"; exit 1; }
[[ "$(psql_admin "select rolsuper::text || rolcreatedb::text || rolcreaterole::text from pg_roles where rolname = 'masaha_runtime'")" == "falsefalsefalse" ]] \
  || { log "FAIL: runtime role has elevated attributes"; exit 1; }
[[ "$(psql_admin "select has_database_privilege('masaha_runtime', current_database(), 'CREATE')::text")" == "false" ]] \
  || { log "FAIL: runtime can CREATE in the database"; exit 1; }
# Migrations ran as the migrator (owner of the migrated tables).
owner="$(psql_admin "select tableowner from pg_tables where tablename = '_prisma_migrations'")"
[[ "$owner" == "masaha_migrator" ]] || { log "FAIL: _prisma_migrations owned by '$owner'"; exit 1; }
# The pre-deploy backup was taken and the release recorded.
ls "$BACKUPS"/masaha-*-pre-"$VERSION".dump >/dev/null || { log "FAIL: no pre-deploy backup"; exit 1; }
grep -q " $VERSION none$" "$APP/releases.log" || { log "FAIL: release not recorded"; exit 1; }

log "second deploy of the same version (idempotent roles, unchanged seed)"
"$ROOT/scripts/ops/deploy.sh" "$VERSION"
[[ "$(grep -c " $VERSION " "$APP/releases.log")" == 2 ]] || { log "FAIL: second deploy not recorded"; exit 1; }

log "PASS first deploy through compose (migrate, seed, api readiness as masaha_runtime, secrets 0440 :10001)"
