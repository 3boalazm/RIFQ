# ARENA-MASTER — full v1 build brief (closed review build first)

Issued: 2026-11-19 by Claude Code (lead) on behalf of the owner, Ahmed Bedeer. Revision 2 — incorporates GPT review of `d6a6a6d` (CHANGES REQUESTED → all blockers addressed in docs/contract v0.2/CI; see §8). Phase 4 (blueprint + architecture) **approved by the owner on 2026-11-19**. This is NOT clinical approval: every clinical item and text stays experimental.
Repo: `github.com/ahmedbdeer/masaha` (private). Builder: Arena, agent mode (D28). Lovable is not used.

Goal of this brief: let you build **as much of v1 as possible** in a sequence of PRs, without waiting on anyone between tickets, while staying inside the rules. Work ticket by ticket in the order below. Open the next ticket's branch as soon as the previous PR is open (stack PRs on each other when needed: `feat/002-…` based on `feat/001-…`), so review never blocks you.

---

## 0. Read first (in this order)

1. `AGENTS.md` — binding rules. A PR that breaks one is rejected.
2. `claude/00-project-status.md`, `docs/decisions/decision-log.md` (D1–D29).
3. `docs/product-blueprint.md`, `docs/data-model.md` (§3 entities, §4 rules, §5 `pathwayState`), `docs/clinical-model.md`.
4. `docs/design/design-guidelines.md` and `docs/design/tokens.json` — the identity to implement (D30).
5. `data/assessment-v0.json` — the experimental seed. `tests/golden/assessment-v0.golden.json` — reference outputs your engine must reproduce exactly.
6. `contracts/openapi/masaha-v0.yaml` — API contract (draft v0.1). `docs/delivery/acceptance/AT-01.md`.
7. `handoff/arena/ARENA-001.md`, `handoff/arena/ARENA-003-web-reviewer-ui.md` — detailed tickets already written.
8. `deploy/compose.yaml`, `docs/operations/release-and-recovery.md` — your Dockerfiles must fit these.
9. Reference only (logic, never design): `artifacts/prototype-v3/index.html` (function `score()` and `RULES`).

## 1. First milestone and definition of success

**Milestone R1 (closed review build):** AT-01 passes end to end on the web: an invited reviewer opens the web, accepts consents, opens a mock case, sees *why* each recommendation fired, and leaves a comment that is stored against the correct item key, the correct pinned assessment version, and the correct attempt.

Then continue to the full v1 feature list (tickets 004–012). The web delivery date does **not** wait for mobile (D22); mobile runs in parallel on the same contract.

## 2. Stack (fixed)

| Area | Choice |
| --- | --- |
| Monorepo | pnpm workspaces + Turborepo, Node 22, TypeScript `strict` everywhere |
| Web | Next.js 15 (App Router), React 19, server components where useful, `next-intl` (ar default, en ready), Tailwind with logical properties, Radix primitives |
| API | NestJS 11, Prisma 6, PostgreSQL 16, multi-schema (`identity`, `clinical`), class-validator / zod at boundaries, RFC 9457 errors |
| Mobile | Expo (React Native) + expo-router, shares `packages/contracts`, `packages/assessment`, `packages/i18n` |
| Shared | `packages/contracts` (types generated from OpenAPI via `openapi-typescript` + a typed fetch client), `packages/assessment` (pure engine, no I/O), `packages/mocks` (MSW handlers + fixtures from demoCases), `packages/ui-tokens` (design tokens), `packages/i18n` (message catalogs) |
| Tests | Vitest (unit), Supertest + real Postgres (API integration), Playwright (web e2e + axe a11y), Jest/RNTL (mobile) |
| Lint | ESLint flat config, Prettier, `tsc --noEmit` per package |

Layout:

```
apps/web  apps/api  apps/mobile
packages/contracts  packages/assessment  packages/mocks  packages/ui-tokens  packages/i18n
contracts/openapi/  data/  tests/golden/  deploy/  scripts/ops/  docs/  handoff/
```

## 3. Working protocol

- Branch `feat/NNN-slug`, PR to `main`, never push to `main`. Conventional commits.
- Every PR (since D52, 2026-11-29: GitHub Actions is not used): Claude Code runs `scripts/ci/local-verify.sh` on the head SHA. It runs the commands below except what this sandbox cannot run, which the report names as ⚠️ unverified: the Docker checks (`scripts/ci/docker-checks.sh`: image builds, full stack and first deploy from the images, participant-surface build checks, review-image e2e, web image security headers, proxy smoke, participant e2e on the built image, migration image, the nginx half of the early-refusal test) and the `prisma migrate diff` drift check; both must pass on a Docker host before any release (`docs/operations/release-and-recovery.md` §1). The commands (from `.github/workflows/ci.yml`, now manual-only — the `app` job turns on when `package.json` exists; keep its commands valid: `pnpm -r lint`, `pnpm -r typecheck`, `pnpm -r test`, `pnpm -r build`, `prisma migrate deploy`, drift check, Spectral lint on `contracts/openapi/*.yaml`).
- PR description: ticket · head SHA · summary · migrations · contract version · test counts · AT items covered · open questions.
- Contract: Claude Code owns `contracts/`. When a ticket needs new endpoints, open `contract/NNN-slug` with only the OpenAPI change first, then build against it on the feature branch. Keep additions backward compatible.
- Schema/migrations: you own `apps/api/prisma/**` from ticket 000 until told otherwise (recorded in `docs/delivery/ownership.md`). One migration per PR, additive-first, named `NNNN_ticket_slug`.
- Merge: Claude Code merges after its full local run and GPT approval on the same SHA (D31, D52). A new substantive commit resets review.
- Stacked PRs are fine: each PR is reviewed on **its own ticket's diff**. After the PR below it merges, bring `main` into the branch (merge, no force-push), retarget the PR to `main`, and Claude Code runs the local verification again on the new head.
- Stop and ask on the PR (do not guess) for: clinical wording, a clinical decision, golden-test disagreement, any rule conflict.

## 4. Tickets in order

### 000 — Monorepo scaffold, tooling, Docker images
- Create the layout above, root scripts (`dev`, `build`, `lint`, `typecheck`, `test`, `e2e`), Turbo pipeline, shared tsconfig/eslint.
- `apps/api/Dockerfile` and `apps/web/Dockerfile`: multi-stage, non-root user, pnpm deploy/prune, `node` available for the Compose healthchecks. API entrypoint reads every `*_FILE` env var into its plain name (e.g. `DATABASE_URL_FILE` → `DATABASE_URL`) before starting; the same image runs the `migrate` service (`npx prisma migrate deploy`).
- **CI in 000 = build, lint, typecheck, unit tests, Docker image builds. No Prisma in 000.** The separate `migrations` CI job (own DB + own shadow DB) switches on automatically when the first `apps/api/prisma/migrations/*/migration.sql` lands in 001. Provide `pnpm --filter api test:integration` from 001 on.
- Health endpoints exactly as in the contract: API `/api/health/live`, `/api/health/ready` (DB + applied migrations match), web `/healthz`; all return `version` from `APP_VERSION`.
- `packages/contracts`: generate types from `contracts/openapi/masaha-v0.yaml`; CI fails if generated output is stale.
- `pnpm dev` works with `deploy/compose.dev.yaml` (Postgres on 127.0.0.1:55432).
- Acceptance: CI `app` job green; `docker build` of both images succeeds in CI; `docker compose -f deploy/compose.yaml config` still passes `tests/ops/test_compose_isolation.py`.

### 001 — Identity, invites, consents, permissions, reviewer comments (server)
Exactly as `handoff/arena/ARENA-001.md` and contract v0.2 (already on `main`). Key points: role-grant matrix (`docs/data-model.md` §7: admin invites reviewer only; owner — created by CLI — is the only one who grants clinical_approver/admin via `role.grant.clinical`); invite bound to the invited email (403 otherwise) and consumed atomically once (410); reviewers read/comment only their own attempts and comments (404 otherwise); invite token stored as hash only; argon2id; HttpOnly session cookie + CSRF; permission guard by permission not role; `AssessmentVersion` seeded from `data/assessment-v0.json` as id `assessment-v0`; `AssessmentAttempt.assessmentVersionId` immutable; comment derives version from attempt and validates `itemKey` exists in that version; `/admin/approvals` returns 403 without `content.approve`. Seed: one admin invite, one reviewer invite (printed to console in dev only), 4 mock cases.

### 002 — Assessment engine + case result + pathway state
`packages/assessment` (pure, deterministic, no I/O), used by API, web (preview) and mobile.
- **Input model:** answers keyed by item. Demo cases in the seed are compressed: `a.<dim>` is the value for every item of that severity dimension (1–7), `b.<domain>` for every item of that impact domain (0–4), `c` for every ICD item (0–2), `m` for every moral item (0–4); `sel` holds single choices, `multi` holds multi-select arrays. Write an `expandDemoCase()` that produces full per-item answers.
- **Aggregation in code** exactly as `engine.aggregation` in the seed describes (sums, `icdN`, `mi`, `esc`, `ladder`, `harm`, `minors`, `harmOther`, `hIdx`, `session`, `top` — ties keep **seed order**).
- **Derivations from data:** evaluate `engine.derivations` in order, then `engine.cases.path` and `engine.cases.stage` (first match wins, so stage 3 is checked before stage 2). These are versioned data with the engine's own variable names (`impTotal`, `icdN`, `mi` — the free-text `thresholds` block is description only, never parsed). Verified: they reproduce the golden values for all 4 cases.
- **Rule evaluation:** evaluate `rules[].logic` strings from the version with a **safe interpreter you write** — never `eval`/`new Function`. Grammar needed by v0: identifiers with member access (`r.by.conflict`, `r.top.k`), number/string/boolean literals, `+` (numeric), `!`, `&&`, `||`, `===`, `!==`, `>=`, `<=`, `>`, `<`, parentheses, and `has(array, "x")`. Reject anything else at version-load time (version publish fails with a clear error).
- **Reason for each recommendation:** for every fired rule return `{condition, logic, inputs}` where `inputs` are the evaluated values of every variable referenced by that rule's logic.
- **Plan assembly** exactly as `planAssembly` in the seed (transcribed from prototype `renderProfile()`): phase 0 only if a phase-0 rule fired; for phase>0 and stage>1 prepend `basePlan[phase]`; for stage 1 phase 1 prepend `stage1Note`; then fired rules of that phase in `rules[]` order. Keep `rawMatchedRules` (everything that fired) separate from the participant `plan`.
- **Boundary tests** besides golden: total 49/50 and 75/76, impTotal 17/18, relapse 12/13, ICD with and without `long`, R08 dimension ties (seed order), R15+R19 together, R02+R15 together (referral must win), R01 implies R03 (ladder 5).
- **Golden tests:** `tests/golden/assessment-v0.golden.json` holds the 4 demo cases with expected derived values and fired rule ids (generated by running the prototype). Your engine must match every field exactly. Expected: case0 stage 2 path dys rules R08,R11,R13,R14,R15,R18 · case1 stage 3 rules R03,R05,R08,R09,R10,R12,R13,R16,R17,R18 · case2 stage 1 path moral rules R06,R11,R14 · case3 stage 2 rules R08,R10,R13,R14,R15,R18,R21. If you believe the prototype is wrong, do not "fix" it — stop and comment.
- **Pathway (subject-level):** `pathway.referralRules` in the version data (`R01, R02, R03, R05`, `provisional: true`). If any fires → `SubjectPathway(subjectId).state = REFERRAL_ACTIVE`. Scope is the **person**, across every attempt and every old or new plan. Write the result, the CaseProfile, the transition and the audit row in **one transaction** with `SELECT … FOR UPDATE` on the SubjectPathway row. One-way; no exit. Allowed operations list is closed (`docs/data-model.md` §5); everything else → 409 `PATHWAY_REFERRAL_ACTIVE`. Participant response in REFERRAL_ACTIVE: `plan: null`, `referral` only, no self-guided recommendations. Reviewer on mock attempts: also `rawMatchedRules`. Tests: new attempt after activation, old plan mutation, concurrent result requests. Case1 must come out `REFERRAL_ACTIVE`.
- API: `GET /api/attempts/{id}/result` per contract. Results are computed with the attempt's pinned version only.
- Tests: golden, interpreter fuzz/negative tests, version pinning when a newer version is published mid-attempt.

### 003 — Web reviewer UI (Arabic, RTL)
Exactly as `handoff/arena/ARENA-003-web-reviewer-ui.md` (8 screens + states). Build against MSW mocks from `packages/mocks` first, switch to the real API with an env flag. Design: implement **`docs/design/design-guidelines.md`** (Quiet Clarity 1.0) with tokens from `docs/design/tokens.json` → `packages/ui-tokens` as CSS variables (light, dark, OLED). No hard-coded colors in components. Fonts Readex Pro + IBM Plex Sans Arabic, **self-hosted** (no Google Fonts/CDN). Do not copy `design/visual-design-system.html` (GPT's earlier draft) — reference only. Neutral page title (no topic words). Persistent banner: «نسخة مراجعة · بيانات افتراضية · محتوى تجريبي غير معتمد». Playwright e2e for AT-01 with screenshots; axe checks on screens 4–6.

**After 003, AT-01 must pass in CI. That is milestone R1.**

### 004 — Admin console: versions, approvals, publish, invites
- One active version per environment; publish switches it atomically; running attempts keep their pinned version. `ContentApproval` is bound to the item's **content hash** — editing an approved item drops its approval.
- Draft a new assessment version by copying the published one; edit items, thresholds, rules, advice texts as data; validation (interpreter parse, referenced variables exist, ids unique); diff view vs previous version.
- `ContentApproval` per item key + version (`content.approve` only). `content.publish` (admin) publishes a version. In the review build (`REVIEW_BUILD=true`) a version may be published with unapproved items, but every unapproved item carries `approvalStatus: experimental` to all clients. With `REVIEW_BUILD=false`, publish is refused if any clinical item lacks approval.
- Reviewer comments dashboard: filter by version / item / reviewer; export CSV.
- Invite management UI (from 001 API).

### 005 — Participant flow: assessment → case profile → recovery plan
- New role `user` exists but is not invitable in the review build; build the flow and exercise it with test accounts in tests only.
- 8-step questionnaire rendered from the version data (sections from the seed), male/female wording support (`text` may be a string or `{m, f}`; pick by `sex`, fall back to string), progress save, validation.
- Under-18 → stop screen. R01/R02 → urgent alert screen, no plan.
- Case profile: 8 axes, stage, symptom ladder, distress source, «لماذا هذه التوصيات» per rule.
- Plan: `basePlan` per stage + matched rules grouped by `planPhases`; `PlanItem` status; `pathwayState` enforced.
- Reassessment creates a new attempt (new pinned version) and a comparison view.

### 006 — Daily tracking, triggers, lapses, dual streak
- Check-in twice daily (craving 0–10, mood, context, time). Triggers from seed `triggers`.
- Lapse: time, duration, channel, trigger, and exactly one chosen environmental action; no blame copy.
- Dual counter (D5): current streak resets on lapse; longest streak and total clean days persist. Compute in the user's time zone; unit tests across DST and midnight boundaries.

### 007 — Exercises library + emergency button
- Exercise content model (steps, line-drawing asset slot, timer), sessions, adherence %. Seed only placeholder exercises clearly marked experimental (no new clinical text — use titles from `docs/clinical-model.md` §6 and empty step slots).
- Emergency: breathing timer, personal reminder (stored on device only — web IndexedDB, mobile secure storage; never sent to the server, ADR-006), faith content per preference (placeholder slots), focus game (working-memory), approach-avoidance exercise shell. `EmergencyUse` logs tool + craving before/after.

### 008 — Library, daily article, pattern insights, notifications
- Article model tagged by language, faith, plan stage, approval status; daily article picker; reading log.
- Insights by simple rules: peak hours, most frequent trigger, pre-risk reminder. Notifications in-app first; push text always neutral (no topic words).

### 009 — Therapist report and sharing
- One-page report (PDF server-side and HTML view): profile summary, scores over time, adherence, triggers, lapses. No content descriptions.
- `ShareGrant`: expiring, revocable link (token hash), scope, audit on every access.

### 010 — Privacy and security hardening
- Field-level encryption (AES-256-GCM) for sensitive clinical columns with key from `FIELD_ENCRYPTION_KEY_FILE`; key-rotation-ready envelope.
- Export my data (JSON) and hard delete by `subjectId` across the clinical schema.
- Stealth mode: neutral app name/icon (mobile), PIN/biometric lock, neutral notification text.
- AuditLog coverage, rate limits, CSP and security headers, session expiry, threat-model checklist in `docs/security/`.

### 011 — Mobile app (parallel track, start right after 002)
Expo app on the same contract: invite accept/login, consents, assessment, result with reasons, check-in, emergency, stealth lock. RTL. No store submission, no push certificates. Jest + RNTL tests; EAS config without secrets.

### 012 — Release hardening
Full-stack smoke with `deploy/compose.yaml` using locally built images and a stand-in proxy on a test network (no host ports except the stand-in bound to 127.0.0.1), AT-01 e2e against containers, a11y pass, i18n completeness check, performance budget for web (LCP < 2.5s on mock data).

## 5. Non-negotiables recap (from AGENTS.md)

No real data · no secrets · no new clinical text or validated scales · identity/clinical split · version pinned at start · separate permissions · referral blocks self-guided server-side · under-18 blocked · no content descriptions or site names stored · «خطة التعافي» wording · no trackers · no server/DNS/deploy.

## 6. Defaults for open questions (use them, note them in the PR)

| Question | Default |
| --- | --- |
| Product name (D1) | none; neutral placeholder title |
| Language (D18) | Arabic only in UI; English catalogs exist but may be partial |
| Login (OQ-1) | email + password; magic link later behind a flag |
| Design identity | `docs/design/design-guidelines.md` + `docs/design/tokens.json` (D30) |
| Clinical wording in rules (R03, R04, R06, R07, R09, R16, R18 say «العلاج») | show the original text to reviewers only, labelled experimental; product chrome says «خطة التعافي» |
| Referral rules | R01, R02, R03, R05 (provisional) |
| Exit from REFERRAL_ACTIVE | none |

## 7. What to report back after each PR

A short comment on the PR: ticket, head SHA, CI link, what's done, what's next, blockers. Keep going to the next ticket unless blocked.

## 8. GPT review of `d6a6a6d` → what changed (revision 2)

| # | Finding | Resolution |
| --- | --- | --- |
| 1 blocker | role-grant limits, invite binding, read scopes | data-model §7, contract v0.2, ARENA-001 4/4-ب, AT-01 negatives |
| 2 blocker | referral scope + transaction + allowed ops + raw vs plan + `referralRules` in data | data-model §5, seed `pathway`, contract `CaseResult` (`plan`, `referral`, `rawMatchedRules`), §002 above |
| 3 blocker | CI ran Prisma in 000; shadow DB = app DB | CI split: `app` (no Prisma) + `migrations` with separate shadow DB |
| 4 major | one active version, approval bound to content hash, review-build exception | data-model §4, §004 above |
| 5 major | «العلاج» in more rules; referral should replace plan | consultant register §1-ب, ARENA-003, design guidelines |
| 6 major | runtime vs migrator DB role; deploy by digest | Compose `migrator_database_url` done; deploy-by-digest is a Claude Code task before 012 |
| 7 minor | stale references; stacked PR flow | ARENA-001/AT-01 fixed; §3 stacked PR rule |
| 8–10 | plan assembly, rule co-firing, text thresholds | seed `engine` + `planAssembly`, boundary tests in §002, consultant register |

GPT's design tokens (Tajawal/Naskh, green) are **not** used: the owner chose original guidelines (D30).
