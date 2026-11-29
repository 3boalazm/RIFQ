# GPT review — PR #58: ARENA-012a step 5, privacy page (export + delete) in web and mocks

By Claude Code (D32). Merged `62931fe`, pinned `16b66b3`, after the full local run on that SHA and
GPT APPROVE on the same SHA. First merge without GitHub Actions (D52: the jobs did not start
because the account's payment failed; the owner then stopped using Actions).

## Round 1 — `9de8e08` · CHANGES REQUESTED (3 major, 1 minor)
- Major: the mock privacy handlers read the actor after a delay, so a request from an ended session
  could export or delete after an account switch or a same-account re-login → account and session
  generation bound before the first await, checked after every await before any rate count,
  password attempt or deletion. `privacy-race.test.ts` (switch + re-login × export / delete with
  right and wrong password, and an unchanged-session control); 4 cases fail on the old head.
- Major: a full reload re-seeded the deleted fixture account and its password, and the delete
  dropped the whole persisted participant store → an opaque deletion marker (account ids only) in
  browser storage; only the deleted subject's records leave storage; library reads/picks and
  reminder settings are removed too. Unit test over a storage stub ("reload" = fresh handlers):
  /me 401, old credentials 401, a pre-deletion share 404. Browser e2e: share 200 → 404, the old
  credentials fail after the redirect, Back does not return to the privacy page.
- Major: the export left reminder settings false and article reads, daily picks and shares empty
  → filled from the stores (share opens are not logged one by one in the mock: `opens: []`,
  `accessCount` is real). Test creates each record and checks the values.
- Minor: `location.assign("/login")` → `location.replace("/login")`. The ticket said `/`; in this
  build `/` redirects to the reviewer case list, so the ticket line was amended (e2e with `/`
  landed participants on the staff case list).

## Round 2 — `16b66b3` · APPROVE
Local run on `16b66b3`: all checks ✅ including gitleaks, shellcheck, Spectral, integration 500,
ops (restore gate, db roles, shared early refusal), web e2e, participant e2e against the real API;
⚠️ Docker image jobs and `prisma migrate diff` not runnable here (D52).
