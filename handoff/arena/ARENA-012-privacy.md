# ARENA-012 — privacy and security hardening (server + web)

Scope: ARENA-MASTER §010 on contract **0.15.0-draft** (`contracts/openapi/masaha-v0.yaml`, the
`/participant/data-export` and `/participant/account/delete` block; D50 defaults, open for the
owner). Not to be confused with ARENA-MASTER §012 (release hardening): ticket numbers run on their
own. Two PRs from `main`: **012a** export and delete (server, mocks, web), then **012b** the
hardening items below. #28, #43 and #47 are the references for gates, no-store, field-only
errors, the subject lock and tests.

## 012a — export my data, delete my account

### Server (apps/api)
- **Account lifecycle lock first, for every write** (the contract block's rule, whole API): one
  helper (extend `GuestLockService.run`) that locks the caller's `identity.account` row (FOR SHARE
  for a registered account, FOR UPDATE for a guest, for delete and for every transaction that
  updates the account row itself — preferences, reminder settings, verification), re-checks under it that the
  account exists and the session is live, and only then hands over the transaction. Move EVERY
  participant write onto it — attempts, answers, submit, consents, registration and verification,
  the login claim (guest FOR UPDATE, then target FOR SHARE), tracking settings, check-ins, lapses
  and lapse delete, exercise sessions, emergency uses, preferences, reminder settings, article
  reads and daily picks, share create and revoke, the guest purge — keeping the order account row →
  publication lock → subject/grant advisory locks → rows. Tests for BOTH race orders: delete vs
  check-in, delete vs exercise session, delete vs share create, delete vs the login claim (the
  write that loses finds 401 / a failed login and writes nothing; the one that wins is deleted),
  and concurrent preference and reminder-setting writes of one account (no deadlock).
- `exportMyData` (GET): gates 401 → 403 PARTICIPANT_SURFACE_DISABLED / PARTICIPANT_ONLY /
  EMAIL_VERIFICATION_REQUIRED → 429 (10 per account per hour, Retry-After). No consent, referral or
  zone check. ONE read-only REPEATABLE READ transaction; the field inventory and exclusions exactly
  as the block lists them (closed `Export*` record schemas), with the referral redaction across the
  whole export (during REFERRAL_ACTIVE: no plan items, daily-pick stage null; plan-item source
  never); submitted attempts carry the result
  built by the `getAttemptResult` code from the same transaction client (the live pathway rule).
  `Content-Disposition: attachment; filename="export.json"`, no-store.
- `deleteMyAccount` (POST `{ confirm: true, password? }`): 401 → 403 CSRF / surface /
  participant-only → 400 (`password` required for a registered account, absent for a guest) →
  lifecycle lock FOR UPDATE → 429 → 403 PASSWORD_INCORRECT. Password budget INSIDE the lock: a
  per-account counter (window start + count, deleted with the account), fixed 15-minute window
  from the first wrong password, 5 wrong → 429 without verifying; a wrong password is counted and
  COMMITTED although the answer is 403 (no rollback of the count). Then delete every clinical row
  of the subject, the account's sessions, consents, pending registrations and the account row
  (registration EVENTS stay until their 48-hour purge: address budgets survive a guest's
  delete-and-recreate — test it); one `account.deleted` audit row with no id, email or address. 204, cookies
  cleared.
- **Deletion ledger — authoritative off-host — and the restore gate (deletion stays disabled until
  both ship AND the owner has provided the off-host store):** entry = seq, sha256(accountId),
  sha256(subjectId), deletedAt, sha256(previous entry). A small adapter for an append-only store
  outside the server with a conditional append (accepted only when the expected previous seq and
  hash match its last entry); its location and credentials come from the owner at deploy time —
  nothing in git. Under the account lock, take the global ledger advisory lock, write a random
  operation ID to the local operation journal (`MASAHA_DELETION_JOURNAL`, a file on the data
  volume, fsynced, outside the database transaction so a rollback or restart never erases it),
  make the conditional append with it and the writer's epoch (issued by the store at start; the
  store accepts appends only from its current epoch). The store's durable append is the
  point of no return; the store resolves an ID to committed or rejected definitively (resolving an
  uncommitted ID rejects it forever). Committed → delete, insert the cache row into
  `identity.deletion_ledger` (additive migration), commit. Definitely rejected → nothing deleted,
  503. Ambiguous (no answer) → reconciling until the ID is resolved. Any
  failure after the acknowledgement: process-wide "reconciling" (every non-health request 503,
  `/health/ready` 503) until every off-host entry whose account exists is applied; the same before
  `listen` at every start (not ready while the store cannot be read). Fault hooks (env, tests only):
  the store commits and the answer is dropped, the store rejects and the answer is dropped, a
  failure before the database commit — each leaves the account and its share links inaccessible
  (503) until ready, then deleted exactly when the store committed. `scripts/ops/restore.sh`
  runs with the API stopped: isolated restore, FENCE the store (advance its epoch: no append of the
  stopped writer can commit afterwards, even one in transit), have the store resolve every
  uncommitted operation,
  read and chain-check the whole off-host ledger,
  `node dist/cli/apply-deletions.js` for every entry, verify zero rows for every listed account and
  subject, switch, start the API (which reconciles again). Refuse (owner's recorded decision) when
  the store cannot be read or its chain is broken. Tests with a local fake store: concurrent
  deletes of different accounts → distinct gapless seqs and a stale expected seq refused; each
  injected failure → not ready, then deleted, also across a restart; whole data-volume loss +
  pre-deletion backup → still deleted; a delayed append of the stopped writer with its journal lost,
  arriving after the fence → rejected; store unreadable → restore refused, API not ready.
- Password, email and the export body are never logged. A test reads every log line written during
  an export and a delete and finds none of them.
- Tests on a real database: every gate and order; the export against representative stored rows in
  EVERY table (exact key set per record, the exclusions absent, nothing of a second participant
  with rows everywhere); the referral rule in exported results; one snapshot (a check-in committed
  while the export runs is either fully in or fully out); delete leaves zero rows (query the
  catalog for every table with a `subject_id` / `account_id` column so a table added later fails
  the test until it is covered); guest delete; concurrent wrong passwords → at most 5
  verifications (count argon2 calls); a share link 404 after delete.

### Mocks and web
- MSW handlers for both operations on the same rules (session-bound like #43/#47).
- `/participant/privacy` (reachable with pending consents and during a referral, like
  `/participant/shares`): "download my data" (a file download, nothing kept in the browser) and
  "delete my account" with a two-step confirmation, the password field for registered accounts,
  the wording that it is immediate and permanent, and logout + a full-load redirect to `/login`
  on 204 that replaces the privacy page in the history (amended on #58: this build's `/` is the
  reviewer case list, not a participant page). Arabic copy
  in i18n, Latin digits, both themes, 360 px, axe clean. Link from the account menu and the consent
  page.
- e2e (mocks) and the real-API harness (`participant-api.spec.ts`): export downloads a JSON that
  parses and has the expected keys; delete with a wrong password shows the error and keeps the
  account; delete with the right one logs out, the old session gets 401, and a share link made
  before shows the unavailable state.

## 012b — hardening
- Field-level encryption (AES-256-GCM, key from `FIELD_ENCRYPTION_KEY_FILE`, versioned envelope
  `v1:<iv>:<ciphertext>:<tag>` so a key rotation can re-encrypt) for the account email and any
  stored free-text column; a keyed lookup hash for the email so login still finds the account.
  Additive migration with a backfill and a test that no plaintext remains.
- Security headers on the API and web: CSP (no inline script except the Next.js nonce path,
  `frame-ancestors 'none'`, `connect-src 'self'`), HSTS left to the proxy, `Permissions-Policy`,
  `Cross-Origin-Opener-Policy`. A test per header on the built web image.
- Session expiry review (idle and absolute limits), audit-log coverage list (who did what, never
  clinical content), and `docs/security/threat-model.md` (assets, actors, entry points,
  mitigations, open risks) plus a checklist that CI checks for presence.
- Stealth mode (neutral app name/icon, PIN/biometric lock, neutral notification text) stays on the
  mobile track (ARENA-MASTER §011); the web has no notifications in this version (D47).
