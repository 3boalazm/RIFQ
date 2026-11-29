#!/usr/bin/env bash
# The restore gate end to end (contract 0.15.1-draft, D50/D51): scripts/ops/restore.sh with the
# API's own apply-deletions CLI against a throwaway PostgreSQL cluster (unix socket, temp dir) and
# the on-host FileLedgerStore (NODE_ENV=test only — no deletion ledger in any deployment).
# Needs the built API: pnpm --filter api build (apps/api/dist).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DIST="$ROOT/apps/api/dist"
[[ -f "$DIST/cli/apply-deletions.js" ]] || { echo "FAIL: build the API first (pnpm --filter api build)"; exit 1; }
# shellcheck disable=SC2012
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)}"
T="$(mktemp -d)"; trap '"$PGBIN/pg_ctl" -D "$T/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
RUNAS=(); [[ "$(id -u)" == 0 ]] && { chown -R nobody "$T" 2>/dev/null || true; RUNAS=(runuser -u nobody --); chmod 777 "$T"; }
"${RUNAS[@]}" "$PGBIN/initdb" -D "$T/data" -U masaha_app -A trust >/dev/null
"${RUNAS[@]}" "$PGBIN/pg_ctl" -D "$T/data" -o "-k $T -c listen_addresses=''" -l "$T/pg.log" -w start >/dev/null
export PGHOST="$T" PGUSER=masaha_app MASAHA_PG_MODE=direct POSTGRES_DB=masaha MASAHA_BACKUP_DIR="$T/backups"
export NODE_ENV=test MASAHA_TEST_LEDGER_FILE="$T/ledger.json" PGOPTIONS="-c client_min_messages=warning" MASAHA_OPS_LOCK="$T/ops.lock"
fail() { echo "FAIL: $*"; exit 1; }
q() { psql -X -q -tA -d "${2:-masaha}" -c "$1"; }

createdb masaha
# The deployment's roles (deploy/db/roles.sql creates them on the server): restored objects must
# belong to the migrator, and the runtime keeps DML only.
psql -X -q -d postgres -c "create role masaha_migrator login; create role masaha_runtime login;" >/dev/null
psql -X -q -d masaha -c "create schema if not exists identity; create schema if not exists clinical; create extension if not exists pgcrypto;" >/dev/null
for m in "$ROOT"/apps/api/prisma/migrations/*/migration.sql; do psql -X -q -v ON_ERROR_STOP=1 -d masaha -f "$m" >/dev/null; done
psql -X -q -d masaha -c "create table if not exists public._prisma_migrations(migration_name text, finished_at timestamptz);"
# Every migration this checkout ships is recorded applied (as prisma migrate deploy does).
for m in "$ROOT"/apps/api/prisma/migrations/*/; do
  psql -X -q -d masaha -c "insert into public._prisma_migrations values ('$(basename "$m")', now())"
done

# The encryption state as the API leaves it, made with this host's key (NODE_ENV=test: the dev key).
dev_check="$(node -e '
const { FieldCrypto } = require(process.argv[1] + "/common/field-crypto.js");
const { KEY_CHECK_TEXT } = require(process.argv[1] + "/common/field-backfill.js");
const { DEV_FIELD_ENCRYPTION_KEY } = require(process.argv[1] + "/config.js");
console.log(new FieldCrypto(DEV_FIELD_ENCRYPTION_KEY).encrypt(KEY_CHECK_TEXT));' "$DIST")"
psql -X -q -d masaha -c "insert into identity.field_encryption (singleton, key_check, encrypted_at) values (true, '$dev_check', now())"

# Accounts as the API writes them once the state exists: envelopes and keyed lookups, this key.
enc() { node -e 'const { FieldCrypto } = require(process.argv[1] + "/common/field-crypto.js"); const { DEV_FIELD_ENCRYPTION_KEY } = require(process.argv[1] + "/config.js"); console.log(new FieldCrypto(DEV_FIELD_ENCRYPTION_KEY).encrypt(process.argv[2]));' "$DIST" "$1"; }
lookup() { node -e 'const { FieldCrypto } = require(process.argv[1] + "/common/field-crypto.js"); const { DEV_FIELD_ENCRYPTION_KEY } = require(process.argv[1] + "/config.js"); console.log(new FieldCrypto(DEV_FIELD_ENCRYPTION_KEY).emailLookup(process.argv[2]));' "$DIST" "$1"; }
B_PASSWORD="restore-test-only passphrase $$"
B_HASH="$(node -e 'require(process.argv[1] + "/auth/crypto.js").hashPassword(process.argv[2]).then((h) => console.log(h));' "$DIST" "$B_PASSWORD")"
A_ID=11111111-1111-4111-8111-111111111111; A_SUB=22222222-2222-4222-8222-222222222222
B_ID=33333333-3333-4333-8333-333333333333; B_SUB=44444444-4444-4444-8444-444444444444
psql -X -q -v ON_ERROR_STOP=1 -d masaha >/dev/null <<SQL
insert into identity.account (id, email, email_lookup, name, password_hash, subject_id, created_at, updated_at, email_verified_at) values
  ('$A_ID', '$(enc a@example.invalid)', '$(lookup a@example.invalid)', '$(enc a)', 'x', '$A_SUB', now(), now(), now()),
  ('$B_ID', '$(enc b@example.invalid)', '$(lookup b@example.invalid)', '$(enc b)', '$B_HASH', '$B_SUB', now(), now(), now());
insert into clinical.tracking_settings (subject_id, time_zone, started_on, updated_at) values
  ('$A_SUB', 'Asia/Riyadh', '2026-11-01', now()), ('$B_SUB', 'Asia/Riyadh', '2026-11-01', now());
SQL

# A backup taken BEFORE the deletion of A.
f="$("$ROOT/scripts/ops/backup.sh" pre-deletion)"

# A is deleted: one committed entry in the off-host ledger (here the test file store) and gone live.
node -e '
const { FileLedgerStore } = require(process.argv[1] + "/privacy/file-ledger-store.js");
const { GENESIS, sha256Hex } = require(process.argv[1] + "/privacy/ledger.js");
(async () => {
  const s = FileLedgerStore.init(process.argv[2]);
  const epoch = await s.open();
  const r = await s.append({ seq: 1, accountHash: sha256Hex(process.argv[3]), subjectHash: sha256Hex(process.argv[4]), deletedAt: new Date().toISOString(), prevHash: GENESIS },
    { operationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", epoch, expectedSeq: 0, expectedHash: GENESIS });
  if (r !== "committed") process.exit(1);
})();' "$DIST" "$MASAHA_TEST_LEDGER_FILE" "$A_ID" "$A_SUB"
q "delete from clinical.tracking_settings where subject_id = '$A_SUB'; delete from identity.account where id = '$A_ID'" >/dev/null
# …and the live database caches the entry, as the API does when it deletes.
# shellcheck disable=SC2016  # JavaScript template literals, not shell expansions
node -e '
const { FileLedgerStore } = require(process.argv[1] + "/privacy/file-ledger-store.js");
(async () => { const e = (await new FileLedgerStore(process.argv[2]).readAll())[0];
  console.log(`insert into identity.deletion_ledger values (${e.seq}, decode(\x27${e.accountHash}\x27,\x27hex\x27), decode(\x27${e.subjectHash}\x27,\x27hex\x27), \x27${e.deletedAt}\x27, decode(\x27${e.prevHash}\x27,\x27hex\x27), decode(\x27${e.entryHash}\x27,\x27hex\x27), \x27${e.operationId}\x27)`); })();' "$DIST" "$MASAHA_TEST_LEDGER_FILE" | psql -X -q -v ON_ERROR_STOP=1 -d masaha >/dev/null
epoch_before="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).epoch)' "$MASAHA_TEST_LEDGER_FILE")"

# 1. Check mode: the gate runs on the scratch copy without fencing; the live DB is untouched.
"$ROOT/scripts/ops/restore.sh" "$f" 2> "$T/check.log" || { cat "$T/check.log"; fail "check-mode restore"; }
grep -q "apply-deletions: ok entries=1 applied=1" "$T/check.log" || { cat "$T/check.log"; fail "gate did not apply the entry in check mode"; }
[[ "$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).epoch)' "$MASAHA_TEST_LEDGER_FILE")" == "$epoch_before" ]] || fail "check mode fenced the store"
[[ -z "$(q "select 1 from pg_database where datname='masaha_restore_check'" postgres)" ]] || fail "scratch db left behind"

# 2. The store unreadable → the production restore is REFUSED, the live DB untouched, no stage left.
mv "$MASAHA_TEST_LEDGER_FILE" "$T/ledger.away"
if "$ROOT/scripts/ops/restore.sh" "$f" --into-production --i-have-owner-approval 2> "$T/unreadable.log"; then fail "restore with an unreadable store passed"; fi
grep -q "REFUSED (the off-host deletion ledger cannot be read)" "$T/unreadable.log" || { cat "$T/unreadable.log"; fail "no refusal reason"; }
[[ "$(q "select count(*) from identity.account")" == 1 ]] || fail "live db changed by a refused restore"
[[ -z "$(q "select 1 from pg_database where datname='masaha_restore_stage'" postgres)" ]] || fail "stage db left behind"
mv "$T/ledger.away" "$MASAHA_TEST_LEDGER_FILE"

# 3. A broken chain → REFUSED.
cp "$MASAHA_TEST_LEDGER_FILE" "$T/ledger.good"
node -e 'const fs=require("fs");const p=process.argv[1];const s=JSON.parse(fs.readFileSync(p));s.entries[0].deletedAt="2020-01-01T00:00:00.000Z";fs.writeFileSync(p,JSON.stringify(s))' "$MASAHA_TEST_LEDGER_FILE"
if "$ROOT/scripts/ops/restore.sh" "$f" --into-production --i-have-owner-approval 2> "$T/chain.log"; then fail "restore with a broken chain passed"; fi
grep -q "chain is broken at seq 1" "$T/chain.log" || { cat "$T/chain.log"; fail "no chain refusal"; }
cp "$T/ledger.good" "$MASAHA_TEST_LEDGER_FILE"

# 3b. The store configuration removed: the backup's own cache is empty (it predates the deletion),
#     the live database records one → REFUSED, even with the owner's attestation.
if env -u MASAHA_TEST_LEDGER_FILE "$ROOT/scripts/ops/restore.sh" "$f" --into-production --i-have-owner-approval --deletion-never-enabled 2> "$T/nostore.log"; then cat "$T/nostore.log"; fail "pre-deletion backup restored without the store"; fi
grep -q "the live database records deletions but no off-host ledger store is configured" "$T/nostore.log" || { cat "$T/nostore.log"; fail "no no-store refusal"; }
[[ -z "$(q "select 1 from identity.account where id = '$A_ID'")" ]] || fail "A revived by a refused restore"
# …and with the local cache row lost too (the off-host commit preceded it, the API stopped before
# writing it): both caches empty → still REFUSED without the owner's recorded attestation.
cache_row="$(pg_dump -a -t identity.deletion_ledger --inserts masaha | grep "^INSERT")"
q "delete from identity.deletion_ledger" >/dev/null
if env -u MASAHA_TEST_LEDGER_FILE "$ROOT/scripts/ops/restore.sh" "$f" --into-production --i-have-owner-approval 2> "$T/nostore2.log"; then fail "empty caches taken as proof that deletion never ran"; fi
grep -q "nothing here proves deletion never ran" "$T/nostore2.log" || { cat "$T/nostore2.log"; fail "no attestation refusal"; }
[[ -z "$(q "select 1 from identity.account where id = '$A_ID'")" ]] || fail "A revived by a refused restore"
psql -X -q -v ON_ERROR_STOP=1 -d masaha -c "$cache_row" >/dev/null

# 3c. The maintenance lock held (a deploy or rollback in progress) → REFUSED before anything.
flock "$MASAHA_OPS_LOCK" sleep 3 & holder=$!
sleep 0.5
if "$ROOT/scripts/ops/restore.sh" "$f" --into-production --i-have-owner-approval 2> "$T/lock.log"; then fail "restore ran while the maintenance lock was held"; fi
grep -q "holds the maintenance lock" "$T/lock.log" || { cat "$T/lock.log"; fail "no lock refusal"; }
wait "$holder" # the holder releases the lock when its sleep ends

# 3d. Compose mode: the container state cannot be established (docker fails), or the API is
#     running, paused or restarting → REFUSED before anything (the store is not fenced).
mkdir -p "$T/app" "$T/fakebin"
printf 'POSTGRES_DB=masaha\nPOSTGRES_USER=masaha_app\n' > "$T/app/.env"
epoch_pre="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).epoch)' "$MASAHA_TEST_LEDGER_FILE")"
for state in fail running paused restarting; do
  if [[ "$state" == fail ]]; then printf '#!/bin/sh\nexit 1\n' > "$T/fakebin/docker"
  else printf '#!/bin/sh\necho "db running"\necho "api %s"\n' "$state" > "$T/fakebin/docker"; fi
  chmod +x "$T/fakebin/docker"
  if PATH="$T/fakebin:$PATH" MASAHA_PG_MODE=compose MASAHA_APP_DIR="$T/app" "$ROOT/scripts/ops/restore.sh" "$f" --into-production --i-have-owner-approval 2> "$T/compose.log"; then fail "restore went on with the API $state"; fi
  if [[ "$state" == fail ]]; then grep -q "cannot establish whether the API is running" "$T/compose.log" || { cat "$T/compose.log"; fail "no fail-closed refusal"; }
  else grep -q "the API is not stopped (state: $state)" "$T/compose.log" || { cat "$T/compose.log"; fail "no refusal for a $state API"; }; fi
done
[[ "$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).epoch)' "$MASAHA_TEST_LEDGER_FILE")" == "$epoch_pre" ]] || fail "the store was fenced before the API-stop check"

# 3d2. Compose mode, the host configured for deletion (MASAHA_DELETION_JOURNAL in .env), an
#      attested no-store restore → REFUSED (the setting is not lost on the way to the gate).
printf '#!/bin/sh\necho "api exited"\n' > "$T/fakebin/docker"; chmod +x "$T/fakebin/docker"
printf 'POSTGRES_DB=masaha\nPOSTGRES_USER=masaha_app\nMASAHA_DELETION_JOURNAL=/data/deletion.journal\n' > "$T/app/.env"
if PATH="$T/fakebin:$PATH" MASAHA_PG_MODE=compose MASAHA_APP_DIR="$T/app" env -u MASAHA_TEST_LEDGER_FILE "$ROOT/scripts/ops/restore.sh" "$f" --into-production --i-have-owner-approval --deletion-never-enabled 2> "$T/journal.log"; then fail "attested restore passed with a deletion journal configured"; fi
grep -q "configured for deletion (MASAHA_DELETION_JOURNAL is set)" "$T/journal.log" || { cat "$T/journal.log"; fail "no journal refusal"; }
# …and in direct mode the gate itself gets the signal.
if MASAHA_DELETION_JOURNAL=/data/deletion.journal env -u MASAHA_TEST_LEDGER_FILE "$ROOT/scripts/ops/restore.sh" "$f" 2> "$T/journal2.log"; then fail "no-store check passed with a journal configured"; fi
grep -q "configured for deletion but no off-host ledger store" "$T/journal2.log" || { cat "$T/journal2.log"; fail "gate did not see the journal signal"; }

# 3d3. The live-ledger probe fails → REFUSED, even with the attestation (never read as "no evidence").
if NODE_ENV=test MASAHA_RESTORE_FAULT=live-probe env -u MASAHA_TEST_LEDGER_FILE "$ROOT/scripts/ops/restore.sh" "$f" --into-production --i-have-owner-approval --deletion-never-enabled 2> "$T/probe.log"; then fail "a failed live probe was taken as no evidence"; fi
grep -q "cannot establish the database state (masaha)" "$T/probe.log" || { cat "$T/probe.log"; fail "no probe refusal"; }
[[ -z "$(q "select 1 from pg_database where datname = 'masaha_restore_stage'" postgres)" ]] || fail "stage left after a failed probe"
[[ -z "$(q "select 1 from identity.account where id = '$A_ID'")" ]] || fail "A revived after a failed probe"
# …and with the stage cleanup failing too: the gate and the cutover are still never reached.
if NODE_ENV=test MASAHA_RESTORE_FAULT=live-probe,cleanup env -u MASAHA_TEST_LEDGER_FILE "$ROOT/scripts/ops/restore.sh" "$f" --into-production --i-have-owner-approval --deletion-never-enabled 2> "$T/probe2.log"; then fail "a failed probe with a failed cleanup went on"; fi
grep -q "cannot establish the database state (masaha)" "$T/probe2.log" || { cat "$T/probe2.log"; fail "no probe refusal (cleanup failing)"; }
if grep -q "apply-deletions\|switched" "$T/probe2.log"; then cat "$T/probe2.log"; fail "the gate or the cutover ran after a failed probe"; fi
[[ -z "$(q "select 1 from identity.account where id = '$A_ID'")" ]] || fail "A revived after a failed probe and cleanup"
dropdb --if-exists masaha_restore_stage

# 3e. The cutover fails between the two renames → nothing switched, the live name still works.
if MASAHA_RESTORE_FAULT=second-rename "$ROOT/scripts/ops/restore.sh" "$f" --into-production --i-have-owner-approval 2> "$T/rename.log"; then fail "a failed cutover reported success"; fi
grep -q "cutover failed: nothing switched" "$T/rename.log" || { cat "$T/rename.log"; fail "no cutover refusal"; }
[[ "$(q "select count(*) from identity.account")" == 1 ]] || fail "live database not reachable under its name after a failed cutover"
[[ -z "$(q "select 1 from pg_database where datname like 'masaha_pre_restore_%' or datname = 'masaha_restore_stage'" postgres)" ]] || fail "a failed cutover left databases behind"

# 3f. A backup whose schema is OLDER than this version (its newest migration not applied) is
#     refused before the gate and the cutover (ARENA-012b): this version cannot serve it.
newest="$(find "$ROOT/apps/api/prisma/migrations" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort | tail -1)"
q "delete from public._prisma_migrations where migration_name = '$newest'" >/dev/null
older="$("$ROOT/scripts/ops/backup.sh" older-schema)"
q "insert into public._prisma_migrations values ('$newest', now())" >/dev/null
epoch_mid="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).epoch)' "$MASAHA_TEST_LEDGER_FILE")"
if "$ROOT/scripts/ops/restore.sh" "$older" --into-production --i-have-owner-approval 2> "$T/older.log"; then fail "an older-schema backup was restored"; fi
grep -q "schema is older than this version (not applied in it: $newest)" "$T/older.log" || { cat "$T/older.log"; fail "no older-schema refusal"; }
[[ "$(q "select count(*) from identity.account")" == 1 ]] || fail "live db changed by a refused older-schema restore"
[[ -z "$(q "select 1 from pg_database where datname like 'masaha_pre_restore_%' or datname = 'masaha_restore_stage'" postgres)" ]] || fail "a refused older-schema restore left databases behind"
[[ "$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).epoch)' "$MASAHA_TEST_LEDGER_FILE")" == "$epoch_mid" ]] || fail "a refused older-schema restore fenced the store"

# 3g. A backup whose schema is NEWER than this version (a migration it does not ship) → refused.
q "insert into public._prisma_migrations values ('9999_from_a_later_version', now())" >/dev/null
newer="$("$ROOT/scripts/ops/backup.sh" newer-schema)"
q "delete from public._prisma_migrations where migration_name = '9999_from_a_later_version'" >/dev/null
if "$ROOT/scripts/ops/restore.sh" "$newer" --into-production --i-have-owner-approval 2> "$T/newer.log"; then fail "a newer-schema backup was restored"; fi
grep -q "schema is newer than this version (unknown here: 9999_from_a_later_version)" "$T/newer.log" || { cat "$T/newer.log"; fail "no newer-schema refusal"; }
[[ "$(q "select count(*) from identity.account")" == 1 ]] || fail "live db changed by a refused newer-schema restore"
[[ -z "$(q "select 1 from pg_database where datname like 'masaha_pre_restore_%' or datname = 'masaha_restore_stage'" postgres)" ]] || fail "a refused newer-schema restore left databases behind"

# 3h. A backup encrypted with ANOTHER field key → refused on the stage, before the fence and the
#     cutover (the API would refuse to start on it). The live database is untouched.
other_check="$(node -e '
const { FieldCrypto } = require(process.argv[1] + "/common/field-crypto.js");
const { KEY_CHECK_TEXT } = require(process.argv[1] + "/common/field-backfill.js");
console.log(new FieldCrypto(Buffer.alloc(32, 7).toString("base64")).encrypt(KEY_CHECK_TEXT));' "$DIST")"
q "update identity.field_encryption set key_check = '$other_check'" >/dev/null
otherkey="$("$ROOT/scripts/ops/backup.sh" other-key)"
q "update identity.field_encryption set key_check = '$dev_check'" >/dev/null
if "$ROOT/scripts/ops/restore.sh" "$otherkey" --into-production --i-have-owner-approval 2> "$T/otherkey.log"; then fail "a backup with another field key was restored"; fi
grep -q "field encryption key differs" "$T/otherkey.log" || { cat "$T/otherkey.log"; fail "no key refusal"; }
[[ "$(q "select count(*) from identity.account")" == 1 ]] || fail "live db changed by a refused other-key restore"
[[ -z "$(q "select 1 from pg_database where datname like 'masaha_pre_restore_%' or datname = 'masaha_restore_stage'" postgres)" ]] || fail "a refused other-key restore left databases behind"
[[ "$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).epoch)' "$MASAHA_TEST_LEDGER_FILE")" == "$epoch_mid" ]] || fail "a refused other-key restore fenced the store"
# (A backup whose state row was made with this host's key passes: every restore below.)

# 4. The real restore: stage → fence → apply → verify → switch. A stays deleted, B is back intact.
"$ROOT/scripts/ops/restore.sh" "$f" --into-production --i-have-owner-approval 2> "$T/prod.log" || { cat "$T/prod.log"; fail "production restore"; }
grep -q "apply-deletions: ok entries=1 applied=1 fenced" "$T/prod.log" || { cat "$T/prod.log"; fail "gate did not fence and apply"; }
[[ -z "$(q "select 1 from identity.account where id = '$A_ID'")" ]] || fail "deleted account came back with the backup"
[[ -z "$(q "select 1 from clinical.tracking_settings where subject_id = '$A_SUB'")" ]] || fail "deleted subject's rows came back"
[[ "$(q "select count(*) from clinical.tracking_settings where subject_id = '$B_SUB'")" == 1 ]] || fail "the other account lost data"
[[ "$(q "select count(*) from identity.deletion_ledger")" == 1 ]] || fail "ledger cache not restored"
[[ -n "$(q "select 1 from pg_database where datname like 'masaha_pre_restore_%'" postgres)" ]] || fail "previous live db not kept"
# The restored objects belong to the migrator; with the roles re-applied (db_roles.sh on the
# server) the migrator can still alter them and the runtime has DML but no DDL.
[[ "$(q "select tableowner from pg_tables where schemaname = 'identity' and tablename = 'account'")" == masaha_migrator ]] || fail "restored objects not owned by the migrator"
psql -X -q -v ON_ERROR_STOP=1 -v migrator_pw=test-only -v runtime_pw=test-only-2 -d masaha -f "$ROOT/deploy/db/roles.sql" >/dev/null
psql -X -q -v ON_ERROR_STOP=1 -d masaha -c "set role masaha_migrator; alter table clinical.tracking_settings add column zz_probe int; alter table clinical.tracking_settings drop column zz_probe;" >/dev/null || fail "the migrator cannot alter a restored table"
psql -X -q -v ON_ERROR_STOP=1 -d masaha -c "set role masaha_runtime; select count(*) from identity.account;" >/dev/null || fail "the runtime cannot read"
if psql -X -q -v ON_ERROR_STOP=1 -d masaha -c "set role masaha_runtime; alter table clinical.tracking_settings add column zz_probe int;" >/dev/null 2>&1; then fail "the runtime can run DDL"; fi
# The restored database is one the API can start on and serve: the built API starts on it (its
# start step checks the key, finds nothing to encrypt, reconciles the ledger) and the surviving
# account signs in through POST /api/auth/login with its email (any letter case) and password.
API_PORT="$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close();});')"
(cd "$ROOT/apps/api" && PORT="$API_PORT" APP_VERSION=restore-test MAIL_TRANSPORT=none \
  DATABASE_URL="postgresql://$PGUSER@localhost/masaha?host=$PGHOST" exec node dist/main.js > "$T/api.log" 2>&1) &
API_PID=$!
for _ in $(seq 1 60); do curl -fsS "http://127.0.0.1:$API_PORT/api/health/live" >/dev/null 2>&1 && break; sleep 0.5; done
login="$(curl -sS -o "$T/login.json" -w '%{http_code}' -H 'content-type: application/json' \
  -d "{\"email\":\"B@Example.invalid\",\"password\":\"$B_PASSWORD\"}" "http://127.0.0.1:$API_PORT/api/auth/login" || true)"
kill "$API_PID" 2>/dev/null || true; wait "$API_PID" 2>/dev/null || true
[[ "$login" == 200 ]] || { cat "$T/api.log" "$T/login.json"; fail "the surviving account cannot sign in on the restored database (HTTP $login)"; }

epoch_after="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).epoch)' "$MASAHA_TEST_LEDGER_FILE")"
[[ "$epoch_after" -gt "$epoch_before" ]] || fail "the store was not fenced"

# 5. The stopped writer's delayed append (its journal lost), arriving after the fence → rejected.
late="$(node -e '
const { FileLedgerStore } = require(process.argv[1] + "/privacy/file-ledger-store.js");
const { sha256Hex } = require(process.argv[1] + "/privacy/ledger.js");
(async () => {
  const s = new FileLedgerStore(process.argv[2]);
  const last = await s.last();
  console.log(await s.append({ seq: 2, accountHash: sha256Hex(process.argv[3]), subjectHash: sha256Hex(process.argv[4]), deletedAt: new Date().toISOString(), prevHash: last.entryHash },
    { operationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", epoch: Number(process.argv[5]), expectedSeq: 1, expectedHash: last.entryHash }));
})();' "$DIST" "$MASAHA_TEST_LEDGER_FILE" "$B_ID" "$B_SUB" "$epoch_before")"
[[ "$late" == rejected ]] || fail "a delayed append of the stopped writer was accepted after the fence"
[[ "$(q "select count(*) from identity.account where id = '$B_ID'")" == 1 ]] || fail "B lost its account"

# 6. Total loss: no live database at all. The verified stage is promoted; A stays deleted.
dropdb masaha
"$ROOT/scripts/ops/restore.sh" "$f" --into-production --i-have-owner-approval 2> "$T/total.log" || { cat "$T/total.log"; fail "restore after total loss"; }
grep -q "there was no live database to keep" "$T/total.log" || { cat "$T/total.log"; fail "stage not promoted"; }
[[ -z "$(q "select 1 from identity.account where id = '$A_ID'")" ]] || fail "deleted account came back after total loss"
[[ "$(q "select count(*) from identity.account where id = '$B_ID'")" == 1 ]] || fail "B missing after total loss"

# 7. No store: a check restore without the owner's attestation is refused; with it, it passes
#    and the decision is recorded (here on a database with no recorded deletion).
q "delete from identity.deletion_ledger" >/dev/null
f2="$("$ROOT/scripts/ops/backup.sh" no-deletions)"
if MASAHA_DECISIONS_LOG="$T/decisions.log" env -u MASAHA_TEST_LEDGER_FILE "$ROOT/scripts/ops/restore.sh" "$f2" 2> "$T/attest0.log"; then fail "no-store restore passed without the attestation"; fi
MASAHA_DECISIONS_LOG="$T/decisions.log" env -u MASAHA_TEST_LEDGER_FILE "$ROOT/scripts/ops/restore.sh" "$f2" --deletion-never-enabled 2> "$T/attest.log" || { cat "$T/attest.log"; fail "attested check restore"; }
grep -q "owner attests deletion was never enabled" "$T/decisions.log" || fail "attestation not recorded"

echo "PASS restore gate: check mode applies without fencing; unreadable store, broken chain, missing store with live deletions, held maintenance lock, unknown container state and a failed cutover, an older or newer schema and another field key all refused with the live db untouched; production restore fences, re-deletes, switches atomically, keeps the old db, migrator owns the objects (runtime DML only); late append rejected; the API starts on the restored db and the survivor signs in; total loss promotes the stage; no-store restores need the recorded attestation"
