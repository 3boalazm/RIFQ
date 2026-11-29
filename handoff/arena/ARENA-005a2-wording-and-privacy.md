# ARENA-005a2: participant question wording (D34) and privacy notice (D35)

Issued 2026-11-22 by Claude Code (lead). Builder: Arena. Base: `main` **after** contract PR #20 (0.7.0-draft) merges.
This is engineering work only, not clinical approval. Every text stays `experimental`.

## Read first
- `docs/decisions/decision-log.md` D34 and D35.
- `contracts/openapi/masaha-v0.yaml` 0.7.0-draft. The 005 block rules include the privacy-notice gate, and the 409 schemas are now discriminated `oneOf`. The contract is frozen for this ticket.
- `handoff/arena/ARENA-005-participant.md` (005a, already merged as #18).

## Part 1: question wording (D34)
Every participant item and option must carry real text. Today the builder emits `text: ""` / `label: ""` wherever the version data has no wording.

**Source:** `artifacts/prototype-v3/index.html`, copied **character for character**. Do not rephrase, shorten, fix punctuation or add anything.

| key(s) | prototype line | stem and options |
|---|---|---|
| `sex` | 192 | stem «الجنس»; m «ذكر», f «أنثى» |
| `age` → audience.ageBands | 193 | stem «الفئة العمرية». Label each `audience.ageBands` value with the prototype label of the same range: 18-24 «18 إلى 24», 25-34 «25 إلى 34», 35-44 «35 إلى 44», 45-59 «45 إلى 59», 60+ «60 فأكثر»; under-18 «أقل من 18». The prototype codes `u18`/`a1..a5` are NOT introduced; the band values stay as they are |
| `mar`, `pk` | 194, 195 | as written |
| `c_*` (ICD pattern) | 204 | options «لا» / «أحياناً» / «نعم، بوضوح». The stems already exist in `icdPattern.items[].text` |
| `ch`, `cat`, `trg`, `flag`, `sx` | 209, 218, 228, 235, 225 | stems as written. Options come from the existing data lists (`channels`, `contentCategories`, `triggers`, `flags`, `symptomLadder.signs`) |
| `spend`, `hrs` | 210, 230 | stems as written. Options from the existing `spending` / `weeklyHours` labels |
| `longest` | 211 | stem and the four labels (l0..l3) as written |
| `binge`, `tabs`, `edge` | 212–214 | stems as written; options = `FREQ` (line 187) |
| `esc0..esc2` | 220–222 | stems as written (identical to `escalation.items`); options = `YN` (line 219) |
| `dur`, `att`, `sup`, `goal` | 229, 231, 233, 234 | as written |
| `ready` | 232 | stem as written; scale 1–5 |
| severity scale | 197 | the scale anchors «لم يحدث أبداً» (1) / «يحدث دائماً» (7) as written on that line, if the contract's scale shape carries anchors; otherwise leave them out and say so in the PR |

Where to put the wording: in `data/assessment-v0.json`, in one consistent shape, following the `timeOfDay` precedent (`question` + `options[{key,title}]`). Reuse an existing list wherever the data already has its labels; never duplicate them. Wire the wording through the questionnaire builder so `listAttemptItems` returns non-empty `text` and `label` for **every** item and option of the v0 version.

Validation:
- add `{m, f}` variants only where the prototype has the «X / Y» form. For example «أعزب / عزباء» stays a single label exactly as written; do not split it into variants;
- validate/publish must reject a version where any participant item or option resolves to empty text, with a regression.

Tests:
- a test that walks every item of the v0 questionnaire through the API and asserts no empty `text` or `label`;
- a test that pins a sample of stems byte-for-byte to the prototype source.

The approval-coverage and version-seed tests must stay green; state the new seed hash in the PR.

## Part 2: privacy notice (D35)
- Add the consent `participant_privacy_notice` to the consent texts in the version payload (`consent-seed.ts`), with `textVersion: "2026-11-22.1"` and `required: true`, and the exact text below.
- A participant is an account with no staff role. Its required consents = `["participant_privacy_notice"]`. Today the `user` role entry lists `mock_data_notice`. Participants hold no role row, so make the policy explicit: no staff role ⇒ the participant set. Keep staff roles unchanged.
- **Staff accounts** (any staff role) get 403 `PARTICIPANT_ONLY` on every participant operation. The check comes after 401 and `PARTICIPANT_SURFACE_DISABLED` and before the consent check, so a caller never receives a consent challenge it cannot satisfy. Test it for reviewer, clinical_approver, admin and owner.
- **Closed, non-submitted attempts** (status `abandoned`): save and submit answer 409 `ATTEMPT_CLOSED` (`AttemptClosedProblem`). This replaces today's code-less 409 in `assertOpen`. Add `ProblemError.attemptClosed()` and test both operations.
- Enforce per contract 0.7.0-draft: every participant operation answers 409 CONSENT_VERSION_STALE (`ConsentRequiredProblem`) when the current text version is not accepted. The check comes after 401 and `PARTICIPANT_SURFACE_DISABLED`, before reading any attempt, validating the body or writing anything.
  - `GET /consents/current` returns the notice for a participant.
  - `POST /consents` records it.
  - `Me.pendingConsents` names it.
- Tests (real Postgres):
  - every one of the 7 operations returns 409 before acceptance, and nothing is written;
  - after acceptance, the flow works as in 005a;
  - a new text version re-opens the gate;
  - a stale `textVersion` on `POST /consents` gets 409;
  - the review build still returns 403 `PARTICIPANT_SURFACE_DISABLED` first;
  - every 409 and 403 body the participant tests produce is validated against the contract with Ajv, as 005a already does;
  - staff consent behaviour is unchanged.
- Update the existing 005a participant tests to accept the notice in their setup. Don't weaken any assertion.

Notice text, **verbatim**. It is a draft by the lead that states only what is implemented today, and the owner will review it:

- title: `إشعار الخصوصية`
- body:
```
قبل أن تبدأ:
- هذه أداة تقييم ذاتي تجريبية للبالغين، ونتيجتها ليست تشخيصاً طبياً. البنود والنصوص ما زالت قيد مراجعة مختصين.
- نحفظ إجاباتك ونتيجتك مرتبطة بمعرّف عشوائي، ومفصولة عن بيانات حسابك (الاسم والبريد).
- لا نسألك عن أسماء مواقع ولا عن وصف للمحتوى، ولا نستخدم إعلانات أو أدوات تتبع لأطراف أخرى.
- لا تظهر إجاباتك لأي مستخدم آخر داخل الأداة.
- إذا أشار التقييم إلى الحاجة لدعم مختص، تتضمن النتيجة توجيهاً للتواصل مع مختص ولا تتضمن خطة ذاتية.
```

## Non-negotiables
- No new wording beyond the sources above.
- Do not edit `contracts/`, `deploy/`, `scripts/ops/`, `.github/workflows/` or `tests/golden/`.
- No real data, no secrets.
- No force-push. Use one draft PR to main.

## Done means
- CI green on the head.
- Lint, typecheck, unit and integration tests run by you; report them on the PR with ticket, head SHA, done, next and blockers.
- Then the lead's full local D31 run, then GPT "APPROVE at <SHA>".
- 005b (web) starts only after this merges.
