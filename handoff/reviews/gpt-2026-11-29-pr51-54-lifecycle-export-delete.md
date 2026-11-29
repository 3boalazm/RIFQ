# GPT reviews — PRs #51–#54: lifecycle lock, exportMyData, contract 0.15.1-draft, deleteMyAccount

All four by Claude Code (D32), ARENA-012a. D50/D51 open with the owner. Each merged pinned to
the SHA that had CI 8/8, D31 16/16 and GPT APPROVE together.

## #51 — account lifecycle lock (merged `5cd7805`, pinned `b79dc4b`)
Every participant write moved onto `GuestLockService.run` (account row first, session re-check,
one lock order). 11 race tests.
- Round 1 `2f02f73` · CHANGES REQUESTED: the login's session creation and its `auth.login` audit
  write ran after the locked claim → both moved into the same locked transaction; tracking
  settings were read back outside the insert's transaction → read back inside it.
- Round 2 `b79dc4b` · APPROVE.

## #52 — exportMyData (merged `712cd14`, pinned `8089f5b`)
- Round 1 `e8c5764` · CHANGES REQUESTED (3 major): the snapshot test only grepped the source →
  a real PostgreSQL test pausing the export inside its transaction while a referral commits
  (mutation: projection off the tx fails it); isolation proved by counts only → ids and distinct
  values in every table; review-build and log tests missing → added. That surfaced a bug: the
  attachment header was sent on 403/429 → set only on success. Also a CI typecheck fix.
- Round 2 `8089f5b` · APPROVE.

## #53 — contract 0.15.1-draft, D51 (merged `a4b9fab`, pinned `6f737ab`)
- Round 1 `2f8c8fc` · CHANGES REQUESTED (1 blocker, 1 major): "nothing deleted" also promised
  for SERVICE_NOT_READY → per-variant wording (pending outcome); the readiness 503 declared on
  delete only → `ServiceNotReady`/`SharedServiceNotReady` on every non-health operation.
- Round 2 `e5c98dc` · CHANGES REQUESTED (1 major): the registration 503s lacked no-store → added,
  tested on every non-health 503.
- Round 3 `6f737ab` · APPROVE.

## #54 — deleteMyAccount, ledger, readiness gate (merged `3d84008`, pinned `c67d0e7`)
- Round 1 `8e507d9` · CHANGES REQUESTED (1 blocker, 3 major): a delete queued behind an
  ambiguous one could append → under the ledger lock wait for earlier operations to report and
  re-check readiness, mark not-ready before the lock is released, no pass reopens over a newer
  failure; journal creation not durable / done() failures → 500 → directory fsync, 503 +
  reconcile; recovered deletions had no audit row → recorded in the recovery transaction; store
  outage before the append → 503 DELETION_UNAVAILABLE.
- Round 2 `06d6d67` · CHANGES REQUESTED (1 major, 1 minor): a failed directory sync was not
  retried and short writes were ignored → full writes, directory synced until it succeeds; the
  queued test slept → waits on pg_locks.
- Round 3 `57e2dd4` · CHANGES REQUESTED (1 major): a torn tail could hide the next id → cut back to
  the last newline before appending.
- Round 4 `c67d0e7` · APPROVE.

Deletion stays disabled in every build until BOTH the restore gate (`scripts/ops/restore.sh`, ARENA-012a step 4) ships AND the owner has provided the off-host ledger store.

## #56 — the restore gate (merged `15b3f5f`, pinned `f114c17`)
- Round 1 `83064a9` · CHANGES REQUESTED (2 blockers, 3 major): an empty cache in the backup was
  taken as proof that deletion never ran; the CLI could fall back to the live database; the
  API-stop check failed open; a failed second rename could lose the live name; restored objects
  were not the migrator's. → live-state evidence, an explicit `_restore_(stage|check)` target,
  the maintenance lock shared with deploy/rollback, one-transaction cutover, `pg_restore --role`.
- Round 2 `49f407a` · CHANGES REQUESTED (1 blocker, 2 major): empty caches still prove nothing
  (an off-host commit can precede the local cache row) → without a store, the owner's recorded
  `--deletion-never-enabled` is required, and any evidence still refuses; paused/restarting API
  states; total loss → promote the stage alone.
- Round 3 `a62db33` · CHANGES REQUESTED (1 blocker, 1 major): a failed probe read as "no
  evidence"; the journal setting did not reach the compose gate → checked probes, explicit
  `--deletion-configured`.
- Round 4 `28c7b7f` · CHANGES REQUESTED (1 blocker): the probe's `die` ran inside `$( )` →
  standalone assignments, refusal exits whatever the cleanup does.
- Round 5 `f114c17` · APPROVE.

The restore gate has shipped. Deletion stays disabled in every build until the owner provides
the off-host ledger store (the owner asked to be reminded close to opening).
