#!/usr/bin/env bash
# Isolated test: throwaway PostgreSQL cluster on a unix socket in a temp dir (no TCP, no shared DB).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# shellcheck disable=SC2012
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)}"
T="$(mktemp -d)"; trap '"$PGBIN/pg_ctl" -D "$T/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
RUNAS=(); [[ "$(id -u)" == 0 ]] && { chown -R nobody "$T" 2>/dev/null || true; RUNAS=(runuser -u nobody --); chmod 777 "$T"; }
"${RUNAS[@]}" "$PGBIN/initdb" -D "$T/data" -U masaha_app -A trust >/dev/null
"${RUNAS[@]}" "$PGBIN/pg_ctl" -D "$T/data" -o "-k $T -c listen_addresses=''" -l "$T/pg.log" -w start >/dev/null
export PGHOST="$T" PGUSER=masaha_app MASAHA_PG_MODE=direct POSTGRES_DB=masaha MASAHA_BACKUP_DIR="$T/backups"
createdb masaha
# Every migration this checkout ships is recorded applied (restore refuses older schemas, ARENA-012b).
newest="$(find "$ROOT/apps/api/prisma/migrations" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort | tail -1)"
psql -q -d masaha -c "create table _prisma_migrations(migration_name text, finished_at timestamptz);"
for m in "$ROOT"/apps/api/prisma/migrations/*/; do psql -q -d masaha -c "insert into _prisma_migrations values ('$(basename "$m")', now())"; done
# The encryption state table (0014): restore checks the field key on the stage (no row: not yet encrypted).
psql -q -d masaha -c "create schema identity; create table identity.field_encryption(singleton boolean primary key, key_check text not null, encrypted_at timestamptz not null);"
psql -q -d masaha -c "create table review_comment(id serial primary key, item_key text not null, assessment_version text not null, body text);
insert into review_comment(item_key, assessment_version, body) values ('rule:R05','assessment-v0','test');"
f="$("$ROOT/scripts/ops/backup.sh" test-run)"
[[ -f "$f" && -f "$f.sha256" ]] || { echo "FAIL: backup files missing"; exit 1; }
[[ "$(stat -c %a "$MASAHA_BACKUP_DIR")" == 700 ]] || { echo "FAIL: backup dir perms"; exit 1; }
"$ROOT/scripts/ops/restore.sh" "$f" 2> "$T/restore.log" || { cat "$T/restore.log"; echo "FAIL: restore"; exit 1; }
grep -q "last applied migration: $newest" "$T/restore.log" || { cat "$T/restore.log"; echo "FAIL: migration marker"; exit 1; }
psql -d postgres -tAc "select 1 from pg_database where datname='masaha_restore_check'" | grep -q 1 && { echo "FAIL: scratch db left behind"; exit 1; }
echo corrupt >> "$f"
if "$ROOT/scripts/ops/restore.sh" "$f" 2>/dev/null; then echo "FAIL: corrupted backup accepted"; exit 1; fi
if "$ROOT/scripts/ops/restore.sh" "$f" --into-production 2>/dev/null; then echo "FAIL: prod restore without ack"; exit 1; fi
[[ "$(psql -tAc 'select count(*) from review_comment' -d masaha)" == 1 ]] || { echo "FAIL: prod db changed"; exit 1; }
echo "PASS backup/restore: dump+checksum, scratch restore verified and dropped, corrupted file refused, prod restore gated, prod untouched"
