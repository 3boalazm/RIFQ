# GPT review — #63 ARENA-012b part 3: field encryption at rest

By Claude Code. Merged `5a8a0cb`, pinned to `dcab314` — the SHA that had both the full local run
(`scripts/ci/local-verify.sh`, exit 0, D52) and GPT "APPROVE at dcab314…".

## What shipped
- AES-256-GCM field envelopes (`v1:<iv>:<ct>:<tag>`, `apps/api/src/common/field-crypto.ts`) for
  account email/name/phone, invited email, pending-registration email, review-comment text and
  approval notes; exact email lookup by an HMAC keyed hash (HKDF from the same key).
- Migration `0014_field_encryption` (additive; old indexes kept for the deploy window) and an
  explicit state table `identity.field_encryption` with an encrypted key check. The one-time
  encryption runs before the API listens (advisory lock, one transaction); a different key is
  refused at start. `0014` is one-way (`scripts/ops/one-way-migrations`).
- Ops: deploy and rollback share a fail-closed guard against crossing a one-way migration;
  restore refuses older/newer-schema backups and backups made with another key (checked on the
  isolated stage, before the fence and the cutover); owner bootstrap establishes the state first.
- The participant e2e runner refuses taken ports and stops its own servers (a stale stack from an
  earlier run had answered in place of the run's own).

## Rounds
- Round 1 `5e9a6e8` · CHANGES REQUESTED (2 blockers, 2 major): 0014 broke deploy/rollback
  compatibility; an older backup could be promoted and the API fail; envelope shape used as proof
  of encryption; staff free text in clear. → old indexes kept, rollback guard, explicit state +
  key check, comments/notes encrypted.
- Round 2 `c686d97` · CHANGES REQUESTED (2 blockers, 1 major): owner created before the first
  start would be encrypted twice; restore allowed newer schemas and another key; Prisma schema did
  not declare what 0014 keeps/adds. → owner-create sets the state first, restore schema + key
  checks (`dist/cli/check-field-key.js`), schema aligned.
- Round 3 `f73ccb5` · CHANGES REQUESTED: `deploy.sh <old tag>` bypassed the rollback guard; the
  restore fixture was data the API could not serve. → shared `one_way_guard`, encrypted fixture.
- Round 4 `573a477` · CHANGES REQUESTED: guard failed open on a missing manifest; restore test
  stopped short of sign-in. → fail closed on missing/empty list; the built API starts on the
  restored db and the survivor signs in over HTTP.
- Round 5 `247ff86` · APPROVE. The local run then failed the real-API notice test (it deleted by
  plain email) → `eb26a6d` (lookup) · APPROVE.
- The next local run failed on a stale API/web from the earlier run → `70d54e2` (port refusal,
  exec'd servers) · CHANGES REQUESTED (`env … exec` cannot start; grep-based test) → `21b1f92`
  (`exec env … node`, PID test with a stand-in node) · APPROVE.
- Axe `document-title` on the guest gate after client navigation (chromium only) → `dcab314`
  (wait for a non-empty title before axe) · local run exit 0 · APPROVE.

## Open after merge
- Two release checks stay outstanding (not runnable here; D52), both required on a Docker host on
  the same commit before any release — `docs/operations/release-and-recovery.md` §1 "قبل أي إصدار":
  1. `scripts/ci/docker-checks.sh` (image builds, full stack from the images, image e2e, nginx half);
  2. Prisma drift, separately: `prisma migrate diff --from-migrations prisma/migrations
     --to-schema-datamodel prisma/schema.prisma --shadow-database-url … --exit-code` against its own
     shadow database. A manual comparison of the 0014 objects against `schema.prisma` is in the PR
     thread; it does not replace that run.
- The field key must be backed up separately from database backups (runbook §6); key rotation is
  not built (a `v2` envelope + recomputed lookups, needs a PR and the owner's approval).
