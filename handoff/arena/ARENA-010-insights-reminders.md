# ARENA-010 — pattern insights and in-app reminders (server + web)

Scope: the second half of ARENA-MASTER §008 on contract **0.13.0-draft**
(`contracts/openapi/masaha-v0.yaml`, the `/insights`, `/reminders` and
`/participant/reminder-settings` block; D47 defaults, open for the owner). No push notifications
in this ticket. Branch from `main`, draft PR to `main`. #28 (tracking) and #39 (library) are the
references for gates, local time in the tracking zone, no-store, field-only errors and tests.

## Server (apps/api)
- No new clinical table. One additive migration for the two reminder settings on the account
  (identity side, both `false` by default, like the `faith` preference).
- `getInsights` and `listReminders` computed on read from the caller's own `check_in` and
  `lapse` rows exactly as the block's rules say: 28 local days ending today (fewer after a late
  startedOn), risk event = lapse or check-in craving ≥ 7, peak hours (≥ 2 events, ≤ 3 hours, ties
  by the earlier hour, empty below 3 risk events), top trigger (lapse triggerKey + check-in
  triggerKeys, ties by key, ≥ 3 mentions, title from the active version else the newest record
  naming it), riskReminder 30 minutes before the first peak hour only when the setting is on,
  reminders for NOW (riskWindow wrapping midnight; checkInDue from 18:00 when the setting is on
  and today has no check-in). Hours and dates in the tracking zone.
- Gates: the two reads as /tracking PLUS 409 PATHWAY_REFERRAL_ACTIVE (self-guided plan support);
  settings GET/PUT are an account setting available during a referral, need no tracking zone,
  400 for a schema failure (fields named), CSRF on PUT, idempotent. Only records with occurredAt
  ≤ now count. Times are wall-clock in the tracking zone; reminder intervals [from, until) wrap
  past midnight; checkInDue is [18:00, 00:00); sufficient = riskEvents ≥ 3 and peakHours may still
  be empty.
- Tests on real Postgres: every operation's gates and codes (REFERRAL_ACTIVE: 409 on the two
  reads, 200 on both settings routes; settings before the zone is set); ajv validation of every response;
  the thresholds at and below each limit; ties; peak hours 0 and 23 across midnight
  (riskReminder 23:30 / 22:30, window until 01:00 / 00:00); Europe/London on both DST change days
  (events in the repeated hour fall in one hour; a reminder window starting in the skipped hour is
  due from the first existing minute; due in both occurrences of a repeated hour); 3 events in 3
  different hours (sufficient, no peak, riskReminder null); a check-in 5 minutes ahead not counted
  yet; records just outside the 28-day window and before startedOn; a trigger the
  active version no longer has (title from the newest record); settings off → no riskReminder and
  no reminders; nothing stored by the reads.

## Web (apps/web) + mocks (packages/mocks)
- An insights card in daily tracking (peak hours as local times, the top trigger's title, and two
  distinct empty states: "not enough data yet" and "no peak hour yet"; a referral state), reminder settings (two switches, both off by default), and the
  due reminders as a small banner on the participant home BELOW the main card (no layout shift).
  All copy neutral, without topic words; Arabic in i18n marked draft; RTL; axe clean light/dark
  at 1280 and 360.
- MSW handlers computing the same rules from the mock tracking store (memory only); wired tests.
- Playwright e2e on mocks: settings off → no reminder; on with enough records → insights shown.

Do not edit `contracts/`, `deploy/`, `scripts/ops/`, `.github/workflows/`. Push normal commits to
the PR branch; report head SHA, what changed and what could not run (no Postgres or browser in
the sandbox) — do not claim tests passed that did not run.
