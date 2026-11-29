# ARENA-011 — therapist report and sharing (server + web)

Scope: ARENA-MASTER §009 on contract **0.14.0-draft** (`contracts/openapi/masaha-v0.yaml`, the
`/participant/report*` and `/shared/report*` block; D48 defaults, open for the owner). Branch from
`main`, draft PR to `main`. #28 (tracking), #34 (exercises) and #43 (insights) are the references
for gates, local time in the tracking zone, no-store, field-only errors and tests.

## Server (apps/api)
- `getTherapistReport` computed on read from the caller's own submitted attempts, check-ins,
  lapses and exercise sessions, exactly as the block says: profile from the latest submitted
  attempt (stage and stageLabel verbatim from its pinned version; both null while the pathway is
  REFERRAL_ACTIVE, and so is every history entry's), dimensions from the latest attempt's version,
  scoreHistory oldest first (the latest 12, each with its OWN pinned version's stageLabel and a
  label for every score key), tracking and
  adherence over the last 28 local days with occurredAt ≤ now (means to one decimal, null with no
  check-ins), top triggers (≤ 3, ties by key; titles by the /insights title rule). Reuse the
  existing tracking, exercise and insights rules instead of re-deriving them.
- `getTherapistReportPdf`: A4 rendered in-process (no external service, no network, no fonts or
  images fetched at render time; embed an Arabic-capable font from the repo), RTL. Page 1 starts
  with the profile and the 28-day summary; history may continue on further pages with page numbers;
  nothing cut or shrunk below body size. `Content-Disposition: attachment; filename="report.pdf"`,
  no-store.
- Share grants: new clinical table `share_grant` (id uuid, subject_id, scope 'report', token_hash
  bytea unique, created_at, expires_at, revoked_at null, access_count, last_accessed_at) and an
  audit table for shared reads (grant id, at, kind view|pdf, outcome served|expired|revoked|limited) —
  no IP, user agent or token. Token: 32 random bytes from a CSPRNG, base64url (43 chars), only
  SHA-256 stored, returned once in the 201. Max 5 active per subject (409 SHARE_LIMIT_REACHED,
  checked under a per-subject lock so two concurrent creates cannot make a 6th). Revoke is
  immediate and idempotent; another subject's or unknown id → 404.
- Shared reads: POST with `{ token }`, no session; ignore cookies and CSRF headers entirely.
  The surface and address-limit checks run BEFORE the body is parsed on both shared routes (the
  global JSON parser in `main.ts` must not answer first). Raw-body tests: malformed JSON → 403 in
  the review build, 429 past the address limit, otherwise a generic 400 with no-store and
  no-referrer and no parser message. Order: 403 PARTICIPANT_SURFACE_DISABLED → 429 RATE_LIMITED for the client address (30 per 10
  minutes, Retry-After) → 400 schema → hash lookup and usability: 404 SHARE_NOT_AVAILABLE for
  unknown, expired, revoked or deleted-account alike → 429 RATE_LIMITED for the grant (200 per
  day) ONLY for a usable grant. Audit row for every lookup that resolves to a grant (served,
  expired, revoked, limited); none for unknown tokens. Served reads increment access_count and set
  last_accessed_at in the same transaction as the audit row; a read racing a revoke either serves
  before it or 404s after it (lock the grant row). `Referrer-Policy: no-referrer` on every
  shared-read response and on the 201 of createReportShare.
- The token never appears in any log, trace or error report: request logging records no body for
  `/participant/report/shares` (POST) and `/shared/report*`; add a test that a shared read and a
  create leave no token in the captured log output.
- Gates: report, PDF and create: 401 → 403 surface / PARTICIPANT_ONLY / EMAIL_VERIFICATION → 409
  CONSENT_VERSION_STALE; list and revoke: the same WITHOUT the consent check (a live link can
  always be seen and revoked); no referral check anywhere (allowed during a referral). CSRF on POST and
  DELETE. Add the routes to the auth middleware `openPaths` where their own 403s must come first,
  with an overlapping-gates test. `/shared/report*` must bypass the session middleware.
- Tests on real Postgres: every gate and code; REFERRAL_ACTIVE (all allowed; stages null);
  list and revoke after a privacy-notice change (200); report before the zone and before any
  attempt; 13 attempts → 12 oldest-first; labels from each pinned version incl. a renamed key; another subject's rows never counted; token shown once and only its hash in the
  table; 6th active grant refused, also when two creates race; revoke idempotent; expiry exactly
  at expires_at (expired at that instant); uniform 404s for every unavailable case also with that
  grant's quota exhausted; the address limit; audit row per resolved read,
  none for unknown tokens; a session cookie of another account on a shared read changes nothing;
  ajv validation of every JSON response; the PDF starts with `%PDF-`; with twelve entries and long
  Arabic labels it paginates instead of cutting.

## Web (apps/web) + mocks (packages/mocks)
- A report page for the participant (the same report as HTML, a PDF download, a share section:
  choose 1/7/14/30 days with 7 preselected and the notice that anyone with the link sees the report
  as it is when they open it, including later updates, until it expires or is revoked; create →
  show the link ONCE with a copy button,
  list of grants with expiry, access count, last access and a revoke button with confirmation).
- A share-management view (`/participant/shares`: the list and revoke) that the participant gate
  does NOT redirect to `/consents` while consents are pending, linked from the consent page.
  Playwright: change the notice, revoke an existing link without accepting it, then the shared
  link answers the not-available state.
- A public shared page `/shared` that reads the token from `location.hash`, removes the fragment
  at once with `history.replaceState`, keeps the token in memory only, POSTs it, shows the
  report and a PDF button, and shows one neutral "this link is not available" state for 404. The
  document is served with the HTTP header `Referrer-Policy: no-referrer` (plus the meta tag), keeps nothing in storage, and never
  shows the token.
- All copy neutral, without topic words; Arabic in i18n marked draft; RTL; axe clean light/dark
  at 1280 and 360. MSW handlers with the same rules (memory only, token hash in memory); wired
  tests; Playwright e2e on mocks: create a link, open it in a new context, revoke, see the
  not-available state.

Do not edit `contracts/`, `deploy/`, `scripts/ops/`, `.github/workflows/`. Push normal commits to
the PR branch; report head SHA, what changed and what could not run (no Postgres or browser in
the sandbox) — do not claim tests passed that did not run.
