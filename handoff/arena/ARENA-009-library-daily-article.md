# ARENA-009 — the library and the daily article (server + web)

Scope: the first half of ARENA-MASTER §008 on contract **0.12.0-draft**
(`contracts/openapi/masaha-v0.yaml`, the `/library` block; D46 defaults, open for the owner).
Pattern insights and notifications are a later ticket. Branch from `main`, draft PR to `main`.
#34 (exercises) is the reference for gates, the referral re-check, no-store, strict formats,
field-only errors, the shared publication lock and the tests.

## Server (apps/api)
- **No new seed and no article text.** v0 and v1 are immutable (D45) and carry no `articles`.
  Tests and mocks build their own experimental fixtures with neutral placeholder titles
  ("مقال تجريبي ١"), `language: "ar"`, mostly null paragraphs, and at least one test-only USABLE
  article (2–3 minutes, a neutral paragraph "نص تجريبي للاختبار") so the reader and the read log
  can be exercised; nothing of that reaches `data/`.
- Publication rule in `participantServingIssues` (publish + readiness), applied only when
  `articles` is present, exactly as the block's "Version data" comment; messages by list
  position, never key or text. Content presence is not a readiness condition.
- Prisma + one additive migration (clinical schema, keyed by subjectId, no free-text column):
  `ReadingLog` (versionId, articleKey, readAt, localDate, recordedAt — server `clock_timestamp()` on insert,
  never from the request) with a unique (subjectId, articleKey,
  localDate) — NOT including versionId: a repeat that day answers 200 with the existing row, also
  after a publication that keeps the key; insert-or-return-existing so concurrent submissions
  give exactly one row and one 201. `DailyPick` (subjectId, localDate, versionId, stage NOT NULL — 0 when the caller has no
  stage, faith, articleKey) unique on (subjectId, localDate, versionId, stage, faith), all
  non-null so the constraint holds: the first pick is stored (insert-or-return-existing) and
  returned for the rest of that tuple's day. The insert (and the return of a stored pick)
  re-checks the pathway under the subject_pathway row lock FOR SHARE, as the read-log write.
- The five operations exactly as the contract: gates as /exercises (verified, consent, then 409
  PATHWAY_REFERRAL_ACTIVE; the write re-checks the pathway under the subject_pathway row lock FOR
  SHARE inside its transaction), visibility by the caller's EFFECTIVE faith (reuse the
  preferences service), stage from the caller's most recent submitted attempt, the daily pick
  rule verbatim (2–3-minute available candidates, pool = no reading record whose server
  `recordedAt` is before today's local midnight, so a read recorded today — backdated or not —
  keeps today's pick, SHA-256 of `subjectId:localDate`, sorted by key), the
  content-language filter (`ar`), 404 without a
  code for an unknown / unavailable / invisible article, 400 → 409 CONTENT_VERSION_STALE → 422
  CONTENT_KEY_INVALID ordering on the write, TIME_ZONE_REQUIRED, titles from each record's own
  version, CSRF, no-store everywhere.
- Tests on real Postgres: every operation's gates and codes (guest, staff, referral, stale
  consent), faith visibility and the fallback when the stored faith is no longer offered, the
  stage filter (no attempt → stage-null only), the daily pick stable across calls in a day,
  and unchanged after the article is opened and read that day and after a read of it recorded
  today with yesterday's readAt, after a read row that commits only after the day's first fetch
  (two connections: hold a read write open across the fetch, commit, fetch again — same pick),
  concurrent first fetches (one stored pick) both WITH a stage and for a caller with no
  submitted attempt, a referral that commits before the first fetch's insert (409, no pick row), a new pick after a publication or a faith change, preferring articles not read on
  earlier days, excluding articles outside 2–3 minutes, a repeat read the same day (200, one
  row) including across a publication that keeps the key and two concurrent submissions,
  the referral race on the write, both publication-lock orders, an empty library on v1.

## Web (apps/web) + mocks (packages/mocks)
- Library screen (list with stage and minutes, "awaiting review" for unavailable articles), the
  daily article card on the participant home (e2e: the card shows the same article before and
  after opening it), an article reader (paragraphs; empty slots shown
  as awaiting review) that records the read once when opened. Empty state when the version has
  no articles.
- MSW handlers driven by the mock lifecycle's active version (like #34: a `?mock=content-…`
  scenario publishes a fixture version with placeholder articles) and the real mock pathway
  (referral → 409). Memory only.
- Arabic copy in i18n marked draft; RTL; axe clean light/dark at 1280 and 360; Playwright e2e on
  mocks.

Do not edit `contracts/`, `deploy/`, `scripts/ops/`, `.github/workflows/`. Push normal commits to
the PR branch (not a sandbox branch); report head SHA, what changed, what could not run.
