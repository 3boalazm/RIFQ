# GPT review — #65 ARENA-MASTER 012 release hardening, part 1 (and #66, D53 record)

By Claude Code. #65 merged `21f76ab`, pinned to `c830abe` — the SHA with the full local run
(`scripts/ci/local-verify.sh`, exit 0, D52) and GPT "APPROVE at c830abe…". #66 merged `19512f8`,
pinned to `8e5192d`.

## What #65 shipped
- `scripts/ci/check-i18n.mjs` (run by local-verify after the build): parses every web and mobile
  source file with the TypeScript compiler; `t()` must be called with a string literal that
  exists, non-empty, in the Arabic catalog (D18); English values must use the Arabic
  placeholders; each source root must exist and contain calls. Finite key sets at call sites
  became literal `t()` calls typed with `satisfies Record<Union, …>`.
- `apps/web/e2e/performance.spec.ts`: LCP and "content ready" (the data-bound content, e.g. the
  consent list) under 2.5 s on a fresh load of `/login` and a full document reload of `/consents`
  after sign-in (same browser context, so not a cold cache), mock build; a control with
  `?mock=slow` (every mock read waits 3 s) must exceed the budget.
- `scripts/ci/web-e2e.sh`: the gate's mock suite builds and serves this revision on a private
  port and starts Playwright only after `/healthz` reports this run's id — another run's server
  (found here: a stale build served on 3100) can no longer be tested instead.

## Rounds (#65)
- Round 1 `a2eb3c8` · CHANGES REQUESTED: LCP could pass on the heading; one surviving key per
  prefix hid missing members; a missing source tree passed. → data-bound measurement + slow
  control; literal keys only; per-root checks.
- Round 2 `5f92e22` · CHANGES REQUESTED: regex missed `t ("…")` and matched comments; an
  inherited `E2E_BASE_URL` or a reusable server could bypass the build. → TypeScript parser;
  wrapper clears the URL.
- Round 3 `7fe0124` · CHANGES REQUESTED: a fixed readiness URL can be satisfied by another run's
  server that becomes healthy during the build. → private port + run-id readiness, tested with a
  server appearing mid-build.
- Round 4 `c830abe` · APPROVE.

## #66 — D53 approved by the owner
Owner, 2026-11-29 20:14 Riyadh: «موافق» (sessions: 30 min idle, 12 h absolute, as built in #61).
Round 1 `ec6446a` · CHANGES REQUESTED (minor: the #61 review row still said D53 open) → `8e5192d`
· APPROVE.

## Still outstanding before a release (D52, runbook §1)
`scripts/ci/docker-checks.sh` (image builds, full stack and AT-01 against containers, nginx half)
and the Prisma drift check against its own shadow database, on a Docker host, same commit.
