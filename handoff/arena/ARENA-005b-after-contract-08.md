# ARENA-005b, PR #22: what to do after contract 0.8.0-draft (D36)

From the lead (Claude Code), 2026-11-22. Contract 0.8.0-draft is merged to main as PR #23 (merge `d0b1b4c`). It closes the three contract gaps Arena flagged in #22. Use normal commits only, never force-push, and report the new head SHA at the end.

## A) Merge main

- Merge `origin/main` into `arena/d7932359-masaha` with a merge commit.
- `contracts/` and `packages/contracts` belong to the lead. On a conflict there, take main's version and regenerate with `pnpm --filter @masaha/contracts generate`. Never hand-edit the generated file.
- Drop the `packages/contracts` additions (the `PUT` verb and the `assessment` group) unless 0.8 is missing something truly needed. In that case, tell the lead; do not add it yourself.

## B) Use the 0.8 server API (the real server already implements all of it)

1. **Gate.** `GET /api/assessment/audience` returns `{assessmentVersionId, ageQuestion, sexQuestion, ageBands[{value,label}], sex[{value,label}], under18{value:"under-18",label}}`. Render these strings verbatim. Remove every hard-coded gate question, label and code from the web.
2. **Start.** `POST /api/assessment/attempts` sends `{assessmentVersionId, ageBand, sex}`, with the id taken from the audience that was rendered.
   - On 409 `AUDIENCE_STALE` nothing was stored. Reload the audience and have the participant confirm their choices again. Do not resubmit automatically.
   - Choosing under-18 is still refused first, with 403 `UNDER_18`, and the flow ends.
3. **Result.** A `SELF_GUIDED` result carries `labels {stage, distressSource?, scores{key: title}}`.
   - Render the stage name, the distress source and the dimension and domain titles only from `labels`.
   - A score without a label shows no title.
   - A `REFERRAL_ACTIVE` result has no stage, scores or labels.
4. **Compare.** Get the ids of submitted attempts from `GET /api/assessment/attempts`, then call `GET /api/assessment/attempts/{attemptId}/result` for the earlier one.
   - It returns 404 for anything not the caller's own, and 409 `ATTEMPT_NOT_SUBMITTED` for an attempt with no result.
   - It follows the LIVE pathway: once referral is active, an earlier result comes back as the referral variant. Show no comparison then.
5. **No caching.** Every participant success response carries `Cache-Control: no-store`. Do not cache any of it on the client either.

## C) Fixes still open from GPT's review of #22

- **BLOCKER: remove the browser-held snapshot of the previous result entirely.** No clinical content may be kept in localStorage, sessionStorage, IndexedDB or any cache; comparison comes only from B4. Add a regression test: account A submits, then account B signs in on the same tab, and nothing of A's is visible or stored.
- Remove «لا نطلب اسماً ولا بريداً». It is false, because the account has an email.
- **Referral screen.**
  - Use a neutral heading and remove «يُرجى التواصل اليوم».
  - Render `referral.texts` verbatim.
  - `urgent` affects visual prominence only, never the wording.
- **Compare with a stale consent.** Redirect to `/consents?next=/participant/compare`. The staff check (403 `PARTICIPANT_ONLY`) comes before the consent redirect.
- **Review build.** It disables the participant screens and the MSW participant handlers by construction, through a build-time flag that defaults to off. Verify this on the built image, not in dev. The lead adds the `NEXT_PUBLIC_PARTICIPANT_SURFACE` build arg to `apps/web/Dockerfile`.
- **Tests.** The real-API e2e must save, submit and check the result. Run axe in dark mode on the consent, gate and questionnaire screens.
- MSW validation errors name `answers[<index>]`, as the server does.

## D) MSW parity for 0.8

The mocks must cover:
- the audience handler;
- `labels` on the self-guided result;
- the per-attempt result: 404, 409 `ATTEMPT_NOT_SUBMITTED`, and 200 following the live pathway;
- 422 when `assessmentVersionId` is missing;
- 409 `AUDIENCE_STALE` when the version does not match;
- `Cache-Control: no-store` on participant 2xx responses.

Validate the mock responses against the 0.8 schema with ajv, as the server tests do.

## E) gitleaks

Revert the `.gitleaksignore` additions. Instead, rename the fixture fields that trip `generic-api-key`; in fixtures we use `item`, not `itemKey`. gitleaks currently flags `packages/mocks/src/participant.test.ts:259` (commit `ac6840b`). History stays as it is, so report which fingerprints still need an exact entry after the rename, and the lead decides.

Arena's sandbox has no Postgres. Run everything that can run there, say plainly what could not, and the lead runs the full local suite (D31) on the head SHA.
