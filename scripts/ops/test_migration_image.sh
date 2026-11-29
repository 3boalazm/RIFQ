#!/usr/bin/env bash
# Release-path migration test (GPT review of PR #2, finding 6 / re-review): run `migrate deploy`
# exactly as deploy/compose.yaml's `migrate` service does — same image, same entrypoint, same command,
# secret delivered as a file under /run/secrets — against a throwaway PostgreSQL on an INTERNAL network
# (no route to any registry), then assert the ledger holds every migration the image ships.
# Usage: scripts/ops/test_migration_image.sh <api-image>
# Exit code: 0 only if the migration command succeeds AND the ledger is complete.
set -euo pipefail
IMAGE="${1:?usage: test_migration_image.sh <api-image>}"
PG_IMAGE="${PG_IMAGE:-postgres:16-alpine}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MIGRATE_CMD=(node node_modules/prisma/build/index.js migrate deploy)
ID="masaha-migtest-$$"
NET="$ID-net"; DB="$ID-db"; SECRETS="$(mktemp -d)"
log() { printf 'test_migration_image: %s\n' "$*" >&2; }
cleanup() { docker rm -f "$DB" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; rm -rf "$SECRETS"; }
trap cleanup EXIT

# 0. The compose command and this script must not drift apart.
compose_cmd=$(python3 -c "
import sys,yaml; c=yaml.safe_load(open(sys.argv[1])); print(' '.join(c['services']['migrate']['command']))" "$ROOT/deploy/compose.yaml")
[[ "$compose_cmd" == "${MIGRATE_CMD[*]}" ]] || { log "FAIL: compose migrate command '$compose_cmd' != '${MIGRATE_CMD[*]}'"; exit 1; }

# 1. Isolated network: --internal has no external route, so nothing can reach npm or any registry.
docker network create --internal "$NET" >/dev/null
docker run -d --name "$DB" --network "$NET" -e POSTGRES_USER=masaha_migrator \
  -e POSTGRES_PASSWORD=ci-only-not-secret -e POSTGRES_DB=masaha "$PG_IMAGE" >/dev/null
for _ in $(seq 1 60); do docker exec "$DB" pg_isready -U masaha_migrator -d masaha >/dev/null 2>&1 && break; sleep 1; done
docker exec "$DB" pg_isready -U masaha_migrator -d masaha >/dev/null || { log "FAIL: database did not start"; exit 1; }

# 2. Secret as a file, mounted where the entrypoint allowlist expects it.
printf 'postgresql://masaha_migrator:ci-only-not-secret@%s:5432/masaha?schema=public' "$DB" > "$SECRETS/database_url"
chmod 0444 "$SECRETS/database_url"

# 3. Run the migration exactly like Compose. Its exit code is the test result.
log "running '${MIGRATE_CMD[*]}' from $IMAGE on an internal network"
set +e
docker run --rm --network "$NET" -e DATABASE_URL_FILE=/run/secrets/database_url \
  -v "$SECRETS/database_url:/run/secrets/database_url:ro" "$IMAGE" "${MIGRATE_CMD[@]}"
rc=$?
set -e
[[ $rc -eq 0 ]] || { log "FAIL: migrate exited $rc"; exit "$rc"; }

# 4. Ledger must contain every migration the image ships, all finished, none rolled back.
shipped=$(docker run --rm --entrypoint sh "$IMAGE" -c 'ls -1 prisma/migrations | grep -v migration_lock.toml | sort')
applied=$(docker exec "$DB" psql -U masaha_migrator -d masaha -tAc \
  "select migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null order by 1")
[[ -n "$shipped" ]] || { log "FAIL: image ships no migrations"; exit 1; }
if [[ "$shipped" != "$applied" ]]; then
  log "FAIL: ledger mismatch"; diff <(echo "$shipped") <(echo "$applied") >&2 || true; exit 1
fi
log "PASS: $(echo "$shipped" | wc -l) migration(s) applied from the image on an isolated network"
