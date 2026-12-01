# ARENA-015 — remove a check-in recorded by mistake (server)

Scope: a basic tracking feature the first slices left out. A lapse recorded by mistake can be
removed for 24 hours (`deleteLapse`); a wrong check-in cannot be removed at all, and it then
skews the insights and the therapist report. Contract **0.18.0-draft**, operation `deleteCheckIn`
and the optional `CheckIn.deletableUntil`; defaults **D63** (owner, 2026-12-01). The web history
and the mocks already use it (#13); this ticket is the server half.

## Server (apps/api)

- `DELETE /tracking/check-ins/{checkInId}` (`deleteCheckIn`): the `deleteLapse` rules, unchanged.
  Allowed while the server clock is strictly before the record's creation time + 24 h; at or after
  it, 409 `CHECK_IN_LOCKED`. One transaction: lock the row FOR UPDATE, check ownership (another
  account's check-in or an unknown id is 404, never 403), check the cutoff, hard delete, one audit
  entry (actor, check-in id, time; no content). 204 with no body: a check-in never moves the
  streak. Reuse the lapse code path; do not write a second one.
- `CheckIn.deletableUntil` (= creation time + 24 h) on every CheckIn the API returns: the record
  answer of `recordCheckIn` and every item of `listCheckIns`. It is optional in the contract only
  so a server before 0.18 still conforms; this server sends it always.
- Expected: no migration if `tracking.check_in` already stores a creation time; if it does not,
  stop and ask the schema owner (`docs/delivery/ownership.md`) — the cutoff must be server time,
  never `occurredAt`.
- No edit operation (D63): a wrong check-in is removed and entered again.
- Audit coverage: add `check-in deleted` next to `lapse deleted` in `docs/security/audit-coverage.md`.

## Tests (required)

- Integration (real Postgres): delete within 24 h → 204 and the check-in is gone from
  `listCheckIns`, the insights and the report; at 24 h → 409 `CHECK_IN_LOCKED` and nothing
  deleted; a backdated check-in (occurredAt 6 days ago, recorded now) is deletable for 24 h;
  another account's id and an unknown id → 404; guest → 403 `EMAIL_VERIFICATION_REQUIRED`;
  missing CSRF → 403; stale notice → 409 `CONSENT_VERSION_STALE`; `deletableUntil` on the record
  answer and the list; no-store on every answer; exactly one audit row per delete.
- Race: two concurrent deletes of the same check-in → one 204, one 404, one audit row.
- Web e2e against the real API: record a check-in, remove it from the history, it is gone.

## Out of scope

- Editing a check-in in place.
- A longer window, or removal by an administrator.
