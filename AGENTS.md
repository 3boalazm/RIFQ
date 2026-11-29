# AGENTS.md — rules for every agent working in this repo (Arena, Claude Code, reviewers)

Owner and approver: Ahmed Bedeer. Lead/integrator: Claude Code. Builder: Arena (D28). Independent reviewer: GPT (per PR head SHA).
Full program brief: `handoff/arena/ARENA-MASTER.md`. Project state: `claude/00-project-status.md`. Decisions: `docs/decisions/decision-log.md`.

## Hard rules (a PR that breaks one is rejected)

1. Never push to `main`. One ticket = one branch `feat/NNN-slug` = one PR. Contract changes go in their own PR `contract/NNN-slug` first.
2. No secrets, tokens, IPs, real emails or `.env` files in git. Secrets are read from `*_FILE` paths at runtime.
3. No real user data anywhere (local, CI, review build). Mock cases from `data/assessment-v0.json` only.
4. All clinical content (items, thresholds, rules R01–R21, advice texts, articles, exercises) is EXPERIMENTAL and unapproved. Show it labelled "تجريبي". Do not reword it, do not invent new clinical text, do not add any validated scale (PPCS-18 Arabic, PHQ-9, GAD-7…).
5. Identity data (schema `identity`) and clinical data (schema `clinical`) are separate. No clinical table has email, name or phone. Link only by a random `subjectId`.
6. The assessment version is pinned at attempt start and never changes for that attempt (D25-1). Comments derive the version server-side.
7. Permissions are separate and never implied: `review.comment`, `content.approve`, `content.publish`, `invite.manage` (D25-2).
8. `pathwayState = REFERRAL_ACTIVE` blocks self-guided plan actions server-side with 409 `PATHWAY_REFERRAL_ACTIVE` (D25-3). No exit path until the consultant decides.
9. Under-18 → blocked. Self-harm / illegal content / fear of harming others → urgent alert, no self-guided path.
10. Never store content descriptions, site names or browsing history.
11. UI copy avoids «تشخيص» and «علاج» (say «خطة التعافي»). Arabic RTL first. No third-party analytics/trackers. Design = `docs/design/design-guidelines.md` + `docs/design/tokens.json`; fonts self-hosted.
12. Migrations are additive-first. Only the current owner in `docs/delivery/ownership.md` edits `schema.prisma` / migrations / `contracts/`.
13. No server access, deploy, DNS or proxy changes. That is Claude Code's job, after the owner approves each action.

## Stop and ask (comment on the PR, do not guess) when

- a ticket needs a contract change not yet merged;
- clinical wording or a clinical decision is needed;
- a test in `tests/golden/` disagrees with your engine;
- you would need to break any hard rule above.

## PR description must include

Ticket id · head SHA · what changed · migrations added · contract version used · test results (counts) · acceptance items covered · open questions.
