# GPT reviews — #59 (D52 local gate), #60 (security headers), #61 (sessions, audit, threat model)

All by Claude Code. Each merged pinned to the SHA that had the full local run
(`scripts/ci/local-verify.sh`, D52 — no GitHub Actions) and GPT APPROVE together.

## #59 — records #58; D52: no GitHub Actions, the local run is the gate (merged `6d4d34d`, pinned `0f2bbbd`)
- Round 1 `99da757` · CHANGES REQUESTED (2 blockers, 2 major): browser suites could be skipped with
  a passing exit; a failed private-database setup did not stop the run (it could talk to another
  server on the port); the secrets scan could scan an empty range; the report overstated coverage
  (skipped nginx half, Docker items, drift). → browser required (either Playwright's or system
  Chrome), free port + data_directory proof + `tests/ci/test_local_verify_guards.sh`, merge-base and
  non-empty range required, ⚠️ rows for every skipped part, runbook and ARENA-MASTER aligned.
- Round 2 `a8543b3` · CHANGES REQUESTED (2 major): the Docker path dropped coverage and missed a build
  argument; the guard test could test the caller's checkout. → `scripts/ci/docker-checks.sh` (the old
  CI's Docker steps verbatim), the guard test runs the verifier next to itself; setup-only runs labelled.
- Round 3 `37db8f5` · CHANGES REQUESTED: the built-image participant e2e inherited the caller's
  database and Prisma overrides → its own throwaway postgres container, env cleared
  (`tests/ci/test_docker_checks_env.sh`).
- Round 4 `2dc5e9d` · CHANGES REQUESTED: readiness could accept the image's temporary init server →
  wait for "init complete" AND TCP readiness, fail at a deadline.
- Round 5 `9bf9013` · CHANGES REQUESTED: CREATE DATABASE over TCP without the password → PGPASSWORD + `-w`.
- Round 6 `0f2bbbd` · APPROVE.

## #60 — ARENA-012b part 1: security headers (merged `7c56e4b`, pinned `5520891`)
- Round 1 `25e81e7` · CHANGES REQUESTED (2 major, 1 minor): prefetch requests skipped the nonce CSP;
  `/api` answers written by the web proxy (mock 503, missing upstream) had no CSP; the CSP guard
  missed the separate reader context. → middleware on every document request; the proxy sets the
  API's header set on every answer (and a 502 problem for an unreachable upstream); context-level
  guard via the `securitypolicyviolation` event.
- Round 2 `0632435` · CHANGES REQUESTED (1 major, 1 minor): framework-written `/api` errors (405) and a
  malformed `API_INTERNAL_URL` bypassed the headers; the reader assertion came before its last page.
  → static `/api/:path*` header rule (single value, tested), URL check + one try around forwarding.
- Round 3 `5520891` · APPROVE.

## #61 — ARENA-012b part 2: session idle limit, audit coverage, threat model (merged `cdf9ac5`, pinned `a0c9e09`)
- Round 1 `e2c6fdf` · CHANGES REQUESTED (3 major, 1 minor): a delayed renewal could revive an expired
  session or shorten a newer deadline; a 1-minute idle window could not renew; the export's audit
  insert could race a deletion (foreign key); the threat model did not say rendered data stays on
  screen. → renewal on every request, monotonic, decided by the database clock; export audit under
  the account lifecycle lock (deletion wins: 401, no body); open risk 5 rewritten.
- Round 2 `7d835f4` · CHANGES REQUESTED (1 major): a request that only waited for the row lock (holder
  never changed the row) could renew on a check made before the wait. → lock the row first, then
  decide with `clock_timestamp()`; regression holds the lock past the deadline without touching the row.
- Round 3 `a0c9e09` · APPROVE. D53 (30-minute idle, 12-hour absolute) recorded open for the owner.
