# GPT review — PR #34 ARENA-008: exercise library and the emergency button

Arena wrote the first commit (`1b3458e`, incomplete); Claude Code finished it on the PR branch
under D32. Contract 0.11.0-draft (D44 assumptions still open with the owner). Three rounds.
Merged as `908f40a` pinned to `5c28d6b` (CI 8/8, D31 16/16, GPT APPROVE on the same SHA).

## Round 1 — `e78fc56` · CHANGES REQUESTED (1 blocker, several major)
- Blocker: a seed id could be edited through the admin API. → seed payloads are never editable:
  after the usual draft and If-Match checks, a seed draft answers 409 `SEED_VERSION_IMMUTABLE`
  (contract + ProblemCode, D45); changes go through a successor version.
- Middleware answered before the service gates. → `/api/exercises`, `/api/emergency`,
  `/api/participant/preferences` reach the service gates (surface → staff → verified → consent);
  overlapping-gates test.
- Reminder visible across accounts on one browser. → device record `{owner, text}`; any other
  owner or unbound record is deleted on read.
- Exercise progress could be sent under a newer version. → session bound to its version;
  `CONTENT_VERSION_STALE` drops progress and reloads.
- The reminder card could not log a use. → "use" button logs tool key, craving and times only.
- Browser mocks bypassed publication and referral state. → content follows the mock lifecycle's
  active version (`?mock=content-v1` publishes v1), referral reads the mock pathway; wired tests.
- Upgrade matrix over HTTP in both modes. → `version-seed.test` rebuilt.

## Round 2 — `8115246` · CHANGES REQUESTED (2 major, 1 minor)
- Reminder races: a late read could apply after an account change, and check/delete were two
  transactions. → one readwrite transaction; screen keyed by account and late reads discarded;
  both races tested (and shown to fail on the old code).
- An emergency use could be logged against a newer version. → the use keeps its starting
  version; a version change or `CONTENT_VERSION_STALE` drops it.
- Pinned titles not distinguishable from active ones. → successor renames a trigger; the v0
  check-in keeps v0's title over HTTP.

## Round 3 — `5c28d6b` · APPROVE

## Follow-up
- `TrackingForms.test` "lapse: a vanished channel and trigger are cleared" failed in CI on
  `5c28d6b` (first attempt of `app`; passed on rerun and in 6 local repeats) and again on the
  records PR #35. Cause found afterwards: the lapse form's reconciliation effect read the old
  channel/trigger keys from its closure, so when React flushed it after a new choice it cleared
  that choice (a real race a fast user could hit too, in code from #28). Fix in PR #36 (functional
  updates against the current options).
