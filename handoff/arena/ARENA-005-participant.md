# ARENA-005 — Participant flow (assessment → case profile → recovery plan)

Issued 2026-11-21 by Claude Code (lead). Builder: Arena (agent mode). Base: `main` at or after `01a7711`.
This is engineering work only. It is not clinical approval: every clinical item stays `experimental`.

## Source of truth (read before coding)
1. `AGENTS.md`, `handoff/arena/ARENA-MASTER.md` §4 «005», §5 and §6.
2. `contracts/openapi/masaha-v0.yaml` (0.6.0-draft at issue; 0.7.0-draft adds the participant privacy notice gate, D35), participant section. The operations are:
   - `startSelfAssessment`
   - `listSelfAssessmentAttempts`
   - `listAttemptItems`
   - `saveAttemptAnswers`
   - `submitSelfAssessment`
   - `getCurrentSelfAssessmentResult`
   - `startReassessment`

   The contract is frozen for this ticket. If you believe it is wrong, stop and say so in the PR; do not edit `contracts/` (lead-owned).
3. `docs/data-model.md` §3–§5 (`pathwayState`, `SubjectPathway`), `data/assessment-v0.json`, `tests/golden/assessment-v0.golden.json`.
4. Already on main and to be reused, not duplicated:
   - the engine in `packages/assessment`;
   - mock-pathway isolation (`mockPathwayKey`, migration 0002 trigger);
   - consent policy;
   - version publication (004);
   - review targets.

## Split into two stacked PRs

### 005a — server (branch from main)
- Implement the seven operations exactly as the contract specifies. This includes status codes, problem `type`s and response `oneOf` shapes (`ParticipantResult` on live `pathwayState`, with no `rawMatchedRules`; `AttemptItem` = `ScaleItem` | `ChoiceItem`; `AttemptIncompleteProblem`/`AnswerRejectedProblem` with required `items`).
- Check order on start:
  1. 401;
  2. `PARTICIPANT_SURFACE_DISABLED` in the review build;
  3. `UNDER_18`, with **nothing stored** (assert zero rows in the identity and clinical tables touched);
  4. the `ageBand` and `sex` validation (422).
- Pin the current published version at start. Later publishing never changes an existing attempt (test it).
- Resolve `{m, f}` wording on the server by `sex`. The client always receives a string.
- Save answers as a whole batch. Any invalid key or value rejects the batch, and `items` lists every rejected key.
- 409 `ATTEMPT_SUBMITTED` after submit.
- Return 404 for any attempt that isn't the caller's own (never 403, never existence leaks).
- On submit, R01/R02 (and the other referral rules per the version) set the **real** subject's `SubjectPathway` to `REFERRAL_ACTIVE`. The result then has `plan: null` plus a referral. There is no exit from `REFERRAL_ACTIVE`.
- Participant attempts use the real pathway key, never the mock key. Mock attempts must still never touch it (#16 regression stays green).
- Plan = `basePlan` for the stage + matched rules grouped by `planPhases`. `PlanItem` statuses are persisted. `pathwayState` is enforced server-side.
- Reassessment creates a new attempt pinned to the then-current version. 404 if there is no previous submitted attempt. Respect `reassessmentMinDays` if the contract states it.
- The `user` role exists but is **not invitable** in the review build. Tests create participant accounts directly through the test harness only.
- Tests (Supertest + real Postgres, existing harness):
  - every status code and problem type above;
  - the golden cases reproduce `tests/golden/assessment-v0.golden.json` exactly through the API;
  - under-18 stores nothing;
  - cross-subject 404;
  - pin isolation;
  - referral activation and its permanence;
  - batch rejection;
  - the review-build block.

### 005b — web (stacked on 005a)
- Arabic RTL, using the existing shell, tokens and i18n. No new clinical text: every visible clinical string comes from the version data, labelled experimental.
- Screens:
  - age and sex gate (under-18 → stop screen with no data sent beyond the gate call);
  - 8-step questionnaire from the version sections, with progress save and resume, and per-item validation from `AnswerRejectedProblem`;
  - urgent alert screen for referral (no plan);
  - case profile (8 axes, stage, symptom ladder, distress source, «لماذا هذه التوصيات» per rule);
  - «خطة التعافي» grouped by `planPhases`, with item status;
  - reassessment and a comparison view of the two attempts.
- MSW handlers must match the API shapes exactly (see the lesson from #17: no field the API forces may be passed through from fixtures).
- Playwright + axe e2e:
  - a full happy path;
  - under-18 stop;
  - referral → no plan;
  - resume after reload;
  - reassessment comparison;
  - 1280px and 360px.
- The participant surface stays unreachable in the review build (`NEXT_PUBLIC_API_MODE` / server mode). Add a test.

## Non-negotiables
- No real data, no secrets, no new clinical wording or scales.
- Keep the identity/clinical split. Store no content descriptions or site names.
- No trackers.
- No server, DNS or deploy actions.
- Merge commits only, and never force-push to shared branches.

## Done means
CI green on the head SHA. Then the lead runs the full local D31 check and GPT returns "APPROVE at <SHA>". Report on each PR: ticket, head SHA, what's done, what's next, blockers.

## 005b addendum (2026-11-22, after D34, D35 and contract 0.7.0-draft)
Base: `main` after ARENA-005a2 merges. These points add to the 005b section above; where they conflict, they win.

1. **Privacy notice first (D35).** A participant with `participant_privacy_notice` in `Me.pendingConsents` sees the notice before anything else. Reuse the existing `/consents` screen and its version-aware accept flow; do not build a second consent UI. The title and body come from `GET /consents/current` verbatim. Any participant operation that returns 409 `CONSENT_VERSION_STALE` sends the user back to that screen and then resumes where they were.
2. **Staff accounts.** 403 `PARTICIPANT_ONLY` shows a plain "not available for this account" state. Staff navigation must not link to participant screens.
3. **Closed attempts.** 409 `ATTEMPT_CLOSED` on save or submit shows a state that offers to start a new attempt. 409 `ATTEMPT_SUBMITTED` goes to the result.
4. **Wording.** Every question stem and option label is rendered from `listAttemptItems`. After 005a2 these are never empty; if one is, show an error state rather than a blank control. Referral guidance, rule titles and advice, stage names and distress sources come from the result and the pinned version, with the "experimental" label visible.
5. **UI copy** (buttons, navigation, progress, generic errors, the under-18 stop screen, the staff-account state) goes in `packages/i18n` (`ar` and `en`). It must be short and non-clinical, and it must not diagnose, promise outcomes or describe content. The under-18 screen states only that the tool is for adults (AGENTS §7) and stores nothing. Every new string is listed in the PR for review.
6. **No participant sign-up exists.** `user` is not invitable and there is no registration route; that is a later ticket. Build and test against MSW, with handlers matching contract 0.7.0-draft exactly (including the oneOf 409 bodies with their codes), and against the API e2e path using a participant account created by the test harness. Do not add a registration screen or route.
7. **Review build.** The participant screens are unreachable when `NEXT_PUBLIC_API_MODE=mock` (the review image) and when the server answers `PARTICIPANT_SURFACE_DISABLED`. Test both.
8. **E2E additions:**
   - notice → accept → start;
   - a new notice text version re-prompts mid-flow and resumes;
   - a staff account gets the participant-only state;
   - `ATTEMPT_CLOSED` handling;
   - axe clean at 1280px and 360px, in light and dark.
