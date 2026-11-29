# ARENA-008 — exercise library and the emergency button (server + web)

Scope: ARENA-MASTER §007 on contract **0.11.0-draft** (`contracts/openapi/masaha-v0.yaml`, the
`/exercises`, `/emergency` and `/participant/preferences` block; D44 defaults). Branch from
`main`, draft PR to `main`. The /tracking implementation (#28) is the reference for gates,
no-store, strict formats, field-only errors, the shared publication lock and the tests.

## Server (apps/api)
- **v0 is immutable.** Do not edit `data/assessment-v0.json`. Add a successor seed
  `assessment-v1` = v0's payload unchanged plus `exercises` and `emergency` exactly as the block's
  "Version data" comment (e.g. `data/assessment-v1.additions.json` merged onto v0 at build time,
  so v0's bytes and hash never change). Titles verbatim from `docs/clinical-model.md` §6, every
  step `text: null` (so every exercise is `available: false` until the consultant writes steps),
  `breathing: null`, `faithOptions` = islam alone unless an existing title for another option
  exists. No new clinical sentence anywhere. Experimental.
- Version seed (`apps/api/src/cli/version-seed.ts`, `VersionsService.seed`): the ordered list of
  seed versions exactly as the contract's "Upgrades" rule — insert missing ids, keep existing
  hashes (refuse on mismatch); REVIEW mode publishes the newest seed id over an older seed id (one
  transaction, exclusive lock 714004), never over an admin non-seed id; PARTICIPANTS mode inserts
  the new seed id as a DRAFT for the existing approval/publication flow. Content presence is not
  a readiness condition: a version without the lists serves empty ones. **Upgrade tests**, both
  modes: v0 published with attempts and tracking records; an admin-published non-seed version
  from before 0.11; an empty database — readiness 200 throughout, hashes unchanged, old records
  with their own titles, v1 published only in review mode (cases 1 and 3), a draft otherwise, a
  second run a no-op.
- Publication rule in `participantServingIssues` (publish + readiness), applied only when the
  lists are present, as the block states;
  messages by list position, never the key.
- Prisma + one additive migration (clinical schema, keyed by subjectId, no free-text column):
  `ExerciseSession` (versionId, exerciseKey, startedAt, endedAt, localDate, completedSteps),
  `EmergencyUse` (versionId, toolKey, cravingBefore, cravingAfter nullable, startedAt, endedAt,
  localDate), participant `faith` preference (identity-side preference row or column; not
  clinical content). Local dates from the account's tracking time zone (#28's settings).
- The nine operations exactly as the contract: gates per group (exercises like /tracking plus
  409 PATHWAY_REFERRAL_ACTIVE, with the final pathway check under the subject_pathway row lock
  FOR SHARE inside the write transaction; preferences are an account setting: verified, allowed
  during referral, no zone, PUT validated against the active version under the shared publication
  lock (400 for a schema failure first, then 422 for a key the active version does not offer),
  stored key kept with a fallback to islam when no longer offered; on a legacy version with no
  emergency content GET answers islam / storedFaithOffered false / faithOptions [] and every
  schema-valid PUT is 422; emergency tools readable by a guest
  who accepted the notice; logging needs a verified email; emergency allowed during referral),
  CSRF, no-store everywhere, 400 for schema failures / 422 CONTENT_KEY_INVALID (fields) only for
  schema-valid values the active version rejects / 409
  CONTENT_VERSION_STALE (currentVersionId) / TIME_ZONE_REQUIRED, the shared advisory lock
  714004 then the active-version read for writes, titles resolved from each record's own version,
  adherence computed on read.
- Tests on real Postgres: every operation's gates and codes (incl. guest and referral cases),
  window and strict formats, completedSteps above the step count, an unavailable (placeholder)
  exercise refused, faith variant selection and the fallback when a version drops the stored
  option, adherence across midnight in the tracking zone, both publication-lock orders, the
  referral race (activation commits first → 409 PATHWAY_REFERRAL_ACTIVE, no session row), no
  value echoed or stored.

## Web (apps/web) + mocks (packages/mocks)
- Exercise library and a session player (steps; empty slots shown as "awaiting review"; timer
  when set), adherence counts. Emergency button reachable from every participant screen: tool
  list; breathing timer only when `breathing` is set; personal reminder stored on the device
  only (IndexedDB; never sent, never in a request, cleared on sign-out); faith content per
  preference with a preference switch; focus game and approach–avoidance shells; craving before
  (required) and after (optional) logged for a verified participant, offered to a guest as
  "register to keep a record" without storing anything.
- MSW handlers with the same codes and shapes; memory only, nothing in browser storage except
  the device-only reminder.
- Arabic copy in i18n marked draft; RTL; axe clean light/dark at 1280 and 360; Playwright e2e on
  mocks.

Do not edit `contracts/`, `deploy/`, `scripts/ops/`, `.github/workflows/`. Push normal commits to
the PR branch (not a sandbox branch); report head SHA, what changed, what could not run.
