# ARENA-013 — recovery-plan progress (server + web)

Scope: the missing half of ARENA-MASTER §005 ("PlanItem status") on contract **0.16.0-draft**
(`contracts/openapi/masaha-v0.yaml`, block "Recovery-plan progress"; D55 defaults, still open for
the owner). Contract first in its own PR `contract/013-plan-progress`, then the feature on
`feat/013-plan-progress` from `main`. References for gates, no-store, field-only errors, the
subject-pathway lock and tests: #34 (exercises, `recordExerciseSession`) and #22/#26 (participant
screens).

Today the plan exists only as a read-only list inside the result screen. `plan_item` rows are
created at submit with `status = 'pending'` (`ParticipantService.persistPlanItems`) and nothing can
change them. This ticket adds reading the current plan with statuses and setting one item's status.

## Server (apps/api)

- **No migration expected.** `clinical.plan_item` already has `status` (`pending | done | skipped`,
  checked in the migration) and `updated_at`. If you find you need a column, stop and ask: the
  schema owner is in `docs/delivery/ownership.md`.
- `GET /assessment/plan` (`getCurrentPlan`): current plan = the subject's most recently submitted
  attempt (greatest `completedAt`, ties by id). Build phases and items from the attempt's stored
  profile plan + pinned version exactly as the result projection builds `plan` (reuse that code;
  do not re-assemble), join the `plan_item` rows by (phase, itemIndex), add per-phase and overall
  counts. Never return `source` or any rule id. 404 with no submitted attempt.
- `PUT /assessment/attempts/{attemptId}/plan/items/{phase}/{itemIndex}` (`setPlanItemStatus`): body
  `{ status }` only (`additionalProperties: false`). Gate order exactly as the block says. Path
  parameters that are not integers in range → 404, never 400. Same status again → 200 with no
  UPDATE (so `updated_at` does not move). Answer with the whole plan as the GET does.
- **Locking, in this order, in one transaction:** account lifecycle lock (FOR SHARE) → ensure +
  lock `subject_pathway` FOR SHARE (copy the helper `recordExerciseSession` uses) → re-read pathway
  state (REFERRAL_ACTIVE → 409 `PATHWAY_REFERRAL_ACTIVE`, nothing written) → re-read the current
  attempt (different from the path's → 409 `PLAN_NOT_CURRENT`) → lock the plan_item row FOR UPDATE
  → update. Confirm that every submit still takes the pathway row FOR UPDATE
  (`ResultService.computeAndStoreIn` → `pathway.lock`); the race safety depends on it.
- The GET also refuses with 409 `PATHWAY_REFERRAL_ACTIVE` during a referral. Stored statuses stay.
- Not audited: add `plan item status` to "Deliberately not audited" in
  `docs/security/audit-coverage.md` (the row and its `updated_at` are the record). The coverage test
  must stay green.
- The export (`/participant/data-export`) already carries `planItems` with `status`; nothing to
  change there. Deletion already cascades.

## Web (apps/web)

- New screen `/participant/plan` «خطة التعافي»: phases in order, each with its title and a counts
  line (e.g. «٣ من ٨ تمّت»), each item with a three-state control: لم تبدأ / تمّت / أجّلتها
  (pending / done / skipped). Optimistic toggle is fine but the server answer replaces the state.
  On 409 `PLAN_NOT_CURRENT` reload the plan and show a neutral notice that a newer plan exists.
  On 409 `PATHWAY_REFERRAL_ACTIVE` show the existing referral state screen, never the items.
- Persistent «تجريبي» label as on the result screen. Item texts verbatim from the API; the client
  hard-codes no clinical copy. UI chrome strings go in both catalogs (`packages/i18n`, ar + en),
  and `scripts/ci/check-i18n.mjs` must pass. No blame or pressure copy, no percentages or targets.
- Link to the plan from the result screen (under the plan list) and from the participant home.
  The result screen keeps showing the plan read-only, with the reasons.
- Keyboard and screen-reader use: each control is a radio group with the item text as its label;
  axe check on the new screen.
- MSW handlers in `packages/mocks` for both operations (including the two 409s).

## Tests (required)

- Unit: counts, ordering, the join by (phase, itemIndex), no `source` in the output.
- Integration (real Postgres): set → read back; idempotent repeat leaves `updated_at`; undo
  (done → pending); 404 for another subject's attempt, an unknown item, out-of-range path params;
  409 `PLAN_NOT_CURRENT` on the previous attempt after a reassessment submit, with a fresh
  all-pending plan on the new one; 409 `PATHWAY_REFERRAL_ACTIVE` on both operations once referral
  is active, with the stored statuses unchanged; guest → 403 `EMAIL_VERIFICATION_REQUIRED`;
  missing CSRF → 403; stale notice → 409 `CONSENT_VERSION_STALE`; review build → 403
  `PARTICIPANT_SURFACE_DISABLED`; no-store on every response.
- Races (real Postgres, as in #34): a reassessment submit that commits first → 409
  `PLAN_NOT_CURRENT`, nothing written; a referral-activating submit that commits first → 409
  `PATHWAY_REFERRAL_ACTIVE`, nothing written; a submit that starts while the write holds the lock
  waits for it.
- Web e2e (Playwright, real API like `participant-api.spec.ts`): take the assessment, open the
  plan, mark two items, reload, statuses persist; referral case shows no plan.

## Out of scope (open questions, see D55)

- Carrying statuses over to a reassessment plan (default: no).
- Plan progress in the therapist report (default: not in this version).
- Phase gating or "advance to the next phase" (a clinical decision).
- The mobile app (participant features on mobile are a separate track).

## PR description

Ticket id · head SHA · what changed · migrations (expected: none) · contract 0.16.0-draft ·
test counts · acceptance items covered · open questions.
