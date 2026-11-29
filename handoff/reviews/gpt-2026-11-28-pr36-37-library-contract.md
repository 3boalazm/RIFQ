# GPT review — PR #36 (lapse-form race) and PR #37 contract 0.12.0-draft: the library and the daily article (D46)

## PR #36 — `59d2cfb` · APPROVE (1 round)
The TrackingForms flake seen on #34 and #35 was a real race: the lapse form's reconciliation
effect cleared a newer channel/trigger choice using keys from its stale closure. Fixed with
functional updates against the current options. Merged as `2973c77` (CI 8/8, D31 16/16).

## PR #37 — contract 0.12.0-draft (Claude Code, contract owner). Five rounds.
Merged as `0fe14b5` pinned to `993a5fb` (CI 8/8, D31 16/16, GPT APPROVE on the same SHA).

### Round 1 — `afb45f5` · CHANGES REQUESTED (4 major, 1 minor)
- The required 422 failed its own schema. → `/articleKey` added to CONTENT_KEY_INVALID fields.
- Read dedup differed between contract and ticket. → identified by (subject, article KEY, local
  date), not version; concurrent submissions give one row.
- Opening the daily article could replace it the same day. → today's reads do not change the pool.
- Language tag missing; daily length too broad. → `language` (ar in v1, D18); daily pick only from
  2–3-minute articles (blueprint).
- Schemas accepted an unavailable daily pick and an all-empty article. → `available: true` and
  2–3 minutes required for a non-null pick; at least one non-blank paragraph; test-only usable article.

### Round 2 — `0cbf95d` · CHANGES REQUESTED (1 major, 1 minor)
- A backdated read could move today's pick. → eligibility by server-recorded `recordedAt`.
- `localDate: null` with an article was accepted. → coupled with if/then.

### Round 3 — `5b726e8` · CHANGES REQUESTED (1 major)
- A write held across midnight or a late commit could still change the pick. → the day's first
  pick is persisted (`DailyPick`) per (subject, date, version, stage, faith).

### Round 4 — `850b7e2` · CHANGES REQUESTED (2 major)
- Nullable stage defeated the unique key. → stage stored as 0 when none; all key columns non-null.
- The pick insert lacked referral protection. → it (and returning a stored pick) re-checks the
  pathway under the subject_pathway row lock; a referral that wins → 409, no pick stored.

### Round 5 — `993a5fb` · APPROVE
