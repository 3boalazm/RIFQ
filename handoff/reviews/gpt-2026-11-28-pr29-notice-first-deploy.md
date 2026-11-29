# GPT review — PR #29 privacy notice 2026-11-28.1 and first-deploy readiness (D39/D41)

Lead PR (Claude Code). Six rounds.

## Round 1 — CHANGES REQUESTED
- deploy.sh never ran the version seed, so a first deploy had no published assessment-v0 with
  the new notice. → deploy.sh runs `node dist/cli/version-seed.js` (api image) after migrate and
  stops, with .env restored, if the seed fails or refuses; consent-text change path documented
  (seed before the first deploy; admin draft → new textVersion → publish after).
- Participant-launch gate added to release-and-recovery (purge schedule, mail relay, consultant).

## Round 2 — `cd2761b` · CHANGES REQUESTED (2 major)
- The pre-deploy backup exec'd into the db container before PostgreSQL was started, so a first
  deploy failed. → `docker compose up -d --wait db` right after the pull, before the backup.
- The purge gate required an audit row, which a successful zero-deletion run does not write. →
  a completed scheduled run printing the `guest purge (cutoff …)` line counts with zero
  deletions; the audit row is required only when rows were deleted; the lock-skip line does not
  count.

## Round 3 — `6b4f1f3` · CHANGES REQUESTED (1 major)
First deploy had no database role provisioning: the bootstrap superuser was the only role.
→ deploy/db/roles.sql + scripts/ops/db_roles.sh (migrator DDL, runtime DML only), run before and
after migrate.

## Round 4 — `f8816b6` · CHANGES REQUESTED (1 blocker, 1 major)
- Blocker: documented 0600 deploy-owned secrets are unreadable by the UID 10001 containers.
- Major: db_roles.sh could mask a failed secret read and send an empty password.
→ layout deploy:10001, dir 0750, files 0440; both passwords read and validated before psql;
tests/ops/test_db_roles.sh in CI.

## Round 5 — `88f4a62` · CHANGES REQUESTED (1 major)
README still opened with 0700/0600 (two procedures); prove the path through the real Compose
services and their secrets: declarations.
→ one procedure everywhere; tests/ops/test_compose_first_deploy.sh (CI app job) runs the real
deploy.sh through deploy/compose.yaml with that layout: first into an empty database (assessment-v0
inserted, API ready as masaha_runtime), then a second deploy of the same version against that same
database (roles rotated idempotently, seed unchanged).

## Round 6 — `03ac102` · **APPROVE**
CI 8/8 and D31 16/16 on `03ac102` → merged `4cfb1ff`.
