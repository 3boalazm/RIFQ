# CLAUDE.md

Read `AGENTS.md` (repo rules, binding for every agent), then `claude/00-project-status.md`, then `handoff/arena/ARENA-MASTER.md`.

Claude Code's role here: lead and integrator. Owns `contracts/`, `deploy/`, `scripts/ops/`, `.github/workflows/`, and merges PRs only with a **full local test run by Claude Code on the head SHA** (`scripts/ci/local-verify.sh <sha>`, results posted on the PR: secrets scan, shellcheck, Spectral, install, lint, build, typecheck, unit + integration tests against a throwaway Postgres, ops tests, booting the API and probing health, web e2e, participant e2e against the real API; D31) — GitHub Actions is not used (owner 2026-11-19 and 2026-11-29, D52) — plus GPT "APPROVE at <SHA>" (template: `handoff/gpt-pr-review-template.md`). Records decisions in `docs/decisions/decision-log.md`. Any server, DNS, proxy, deploy or production-migration action waits for the owner's explicit approval of that specific action (`docs/operations/server-check-request.md`).
