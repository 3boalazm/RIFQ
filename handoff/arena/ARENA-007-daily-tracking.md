# ARENA-007 — daily tracking, lapses and the dual streak (server + web)

Scope: ARENA-MASTER §006 on contract **0.10.0-draft** (`contracts/openapi/masaha-v0.yaml`, the
`/tracking` block, merged in PR #27; D40). Branch from `main`, draft PR to `main`.

## Server (apps/api)
- Prisma models + one additive migration: tracking settings per account (timeZone, startedOn),
  `CheckIn`, `LapseEvent` (clinical schema, keyed by subjectId; no free text columns), audit on
  lapse delete. Keys stored with the record's `versionId`.
- The nine operations exactly as the contract: gates (EmailGated / TrackingWriteForbidden 403,
  consent 409), `no-store` on every response including middleware errors, set-once time zone
  (`TIME_ZONE_LOCKED`), the shared publication advisory lock for writes
  (`pg_advisory_xact_lock_shared(714004)` then a separate active-version read, held to insert),
  rejected keys reported by JSON-pointer field only (never the value, in errors, logs or audit),
  `deleteLapse` atomic with one audit entry, counters computed on read.
- Publication rule: extend the participant-serving check (publish + readiness) for triggers and
  channels (non-empty, unique `TrackingKey` keys, non-blank title/counterAction).
- Tests on real Postgres: every operation's gates and codes; streak across midnight, a 23 h and a
  25 h DST day (Europe/London), lapse on startedOn and today; both lock orders against publish;
  concurrent deletes → one success, one 404, one audit row; no raw rejected value anywhere.

## Web (apps/web) + mocks (packages/mocks)
- Screens for a verified participant: check-in (craving 0–10, mood 1–5 with no clinical labels,
  trigger chips from the options), lapse (time, duration, channel, trigger, the ONE action =
  the channel's counterAction shown verbatim; no blame copy), streak summary (current, longest,
  total clean days), recent history with delete within 24 h. First use asks for the time zone
  (default the browser's) and explains it cannot change later.
- MSW handlers matching the contract shapes and codes; no free text, no tracking data in browser
  storage beyond what the session needs.
- Arabic copy in the i18n package marked draft; RTL; axe clean; Playwright e2e on mocks.

Do not edit `contracts/`, `deploy/`, `scripts/ops/`, `.github/workflows/`. Push normal commits;
report head SHA, what changed, what could not run, blockers.
