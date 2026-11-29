# ARENA-006: Participant registration and the email gate (D37)

Issued 2026-11-23 by Claude Code (lead). Builder: Arena (agent mode). Base: `main` at or after `9a158df`.

This is engineering work only, not clinical approval: every clinical item stays `experimental`.

## Source of truth (read before coding)

1. `AGENTS.md` and `docs/decisions/decision-log.md`: D35, D36, D37. D37 is the owner's decision, and it covers referral texts too:
   - a participant answers as a guest;
   - nothing of the result is shown until the participant has registered an email + password **and** verified the email with a code.
2. `contracts/openapi/masaha-v0.yaml` **0.9.0-draft**. Read these parts:
   - the "Participant registration (D37)" block rules above `/auth/participant/guest`;
   - `startGuestSession`, `registerParticipant`, `verifyParticipantEmail` and `resendParticipantCode`;
   - the `login` summary (guest claim);
   - the 005 block rule "Results need a verified email";
   - submit `200`/`202`, the `EmailGated`, `RegistrationForbidden` and `VerificationLocked` responses, and `Me.guest`/`Me.emailVerified`.

   The contract is frozen for this ticket. If you believe it is wrong, stop and say so in the PR; do not edit `contracts/` (lead-owned).
3. `handoff/reviews/gpt-2026-11-23-pr24-contract-09.md` explains why each rule exists. Read it before you simplify anything.
4. Reuse what is already on main; do not duplicate it:
   - the session service: cookie, CSRF bound to the session row, rotation;
   - the auth middleware (login and `/api/auth/participant` are already consent-exempt);
   - the password policy and argon hashing from invite acceptance;
   - the rate limiter, the participant service and the `ProblemError` helpers;
   - the pathway model (data-model §5).

## Two stacked PRs

### 006a — server (branch from main)

**Migration, additive-first** (the `database-change` rules):
- `identity.account`: `email` and `password_hash` become nullable. Add `email_verified_at timestamptz` and backfill it with `created_at` for every existing account (they are invite-verified). A guest is the only account with `email IS NULL`. Add a CHECK: `email IS NULL` ⇔ `password_hash IS NULL` ⇔ `email_verified_at IS NULL`.
- A pending-registration table:
  - columns: guest account, normalised email, code HMAC (nullable for the existing-account branch), `branch` (`code`/`notice`), `expires_at`, `wrong_entries`, `burned_at`, `consumed_at`, `issued_at`;
  - at most one live row per guest.
- An issuance ledger, enough to count per guest account and per address hash over a rolling 24 h.
- A per-address-hash lock: a row per address hash taken `FOR UPDATE`, or `pg_advisory_xact_lock` on the hash.
- No destructive change, and no data rewrite beyond the backfill.

**Operations.** Implement exactly the check orders in the contract:
- `startGuestSession`: idempotent with an existing session.
- `registerParticipant`: 202 for every well-formed address. An existing account's address gets the notice branch, the same pending record and the same cost.
- `verifyParticipantEmail`: in one transaction:
  - set `email`, `password_hash` and `email_verified_at`;
  - revoke the other sessions;
  - rotate this session.
- `resendParticipantCode`.

**Codes:**
- `crypto.randomInt` for 6 digits.
- HMAC-SHA256 under `EMAIL_CODE_KEY`, compared with `timingSafeEqual`.
- 15-minute expiry and a 60-second cooldown.

**Budgets.** Exactly as in the block rules: per pending registration, per guest, and per address across all guests. They are atomic and survive code replacement. The 5th wrong entry answers 429 and burns the code.

**`EMAIL_CODE_KEY`.** Read it like the other secrets (`EMAIL_CODE_KEY_FILE` → `EMAIL_CODE_KEY`, `apps/api/src/config.ts`):
- production without it refuses to start;
- development gets a fixed dev-only fallback, labelled like `DEV_SESSION_SECRET`;
- do not edit `deploy/`: the lead adds the compose secret and the example file.

**Mail transport.** Add an interface with two implementations:
- a `log` transport, allowed only when `NODE_ENV !== "production"`, which writes the code to the API log (for local runs and e2e);
- a `none` transport, which makes register and resend answer 503 `EMAIL_UNAVAILABLE` and store nothing.

Production with no transport configured is `none`. There is no real provider in this ticket: choosing and configuring one waits for the owner's approval (D37).

**Email gate in the 005 block:**
- `submitSelfAssessment` evaluates and stores exactly as today. It then answers 200 (live result) only if the caller is verified at call time, and 202 `SubmissionReceived` otherwise, for first and repeat submits.
- Both result reads answer 403 `EMAIL_VERIFICATION_REQUIRED` for an unverified caller, after the consent check and before reading any attempt.

**Guest claim at login.** Follow the order in the login summary:
1. The CSRF check happens first (the middleware already does it). Then credentials; a 401 changes nothing.
2. The claim runs only for a guest cookie with participant credentials. In one transaction, it moves:
   - the attempts, whether in progress or submitted;
   - the stored results;
   - the pathway transitions.
3. Which activation survives: the urgent one, otherwise the earlier one. The pathway never goes back to SELF_GUIDED.
4. Revoke the guest's sessions and delete the guest account.
5. A staff target claims nothing and leaves the guest untouched.

**Serialization.** Every mutating guest request takes the guest-account lock first, then re-checks that the session is valid and re-reads the subject and attempts. The list:
- start, save, submit and reassess;
- `recordConsent`;
- register, verify and resend.

The claim locks the guest account, then the pathway rows in subject-id order.

**`Me`.** Return real `guest`/`emailVerified` values, and remove the hard-coded `false`/`true` in `auth.service.ts`.

**Review build.** Every `/auth/participant/*` operation answers 403 `PARTICIPANT_SURFACE_DISABLED` before reading or writing anything.

**Tests.** Integration tests on real Postgres. Each one must fail without the code it covers.

Registration and verification:
- every check order;
- no email-existence signal: the same status, body shape, budget consumption and 429 behaviour for a new address and an existing one;
- every budget, including two guests racing on one address;
- code expiry, burn, resend invalidation and session rotation.

The email gate:
- 202 for a guest (with an urgent referral stored), then 200 after verification;
- 403 on both reads.

The claim:
- with and without CSRF;
- a wrong password;
- a staff target;
- both referral cases;
- a concurrent guest save during a claim.

Also cover:
- the review build;
- `EMAIL_UNAVAILABLE` with the `none` transport;
- that no code or address appears in the logs when `NODE_ENV=production`.

### 006b — web and mocks (stacked on 006a)

**Flow.** Notice (D35) → gate → questionnaire as a guest. Create the guest session silently when a participant route is opened with no session (`startGuestSession`).

**After submit (202):** the register screen (email + password) → the code screen. Show only:
- the masked address;
- the resend countdown from `resendAfter`;
- `attemptsLeft`;
- locked and expired states.

After verification, show the result (the existing result screen).

**Login.** "Already have an account? Sign in" uses the existing login. Login with the guest cookie claims the attempt, so send the CSRF header as every mutating request already does.

**Gated states.** On a 403 `EMAIL_VERIFICATION_REQUIRED`, any result or compare route sends the participant to the register screen.

**Copy.** Never show the code or the full email outside the input itself, and store neither in browser storage. New copy goes in `packages/i18n`: short, non-clinical, and listed in the PR. Say nothing about why the email is needed beyond what the owner approved («سجّل إيميلك لعرض النتيجة»). Propose any other wording in the PR, and the lead takes it to the owner.

**MSW parity for 0.9.** All four new operations, the submit 202, the gated reads, the claim on login, and `Me.guest`/`emailVerified`. Validate the responses against the 0.9 schema with ajv. The participant handlers stay behind the build flag.

**e2e:**
- the mock flow end to end (guest → submit → register → code → result);
- a dark-mode axe check on the register and code screens.

The real-API run is `scripts/ops/run_participant_e2e.sh`. Extend `e2e/participant-api.spec.ts` to register and verify, reading the code from the API log (log transport). The lead wires that into CI.

## Do not

- Edit `contracts/`, `deploy/`, `scripts/ops/`, `.github/workflows/`, `tests/golden/` or `data/`.
- Use real data or secrets, or force-push.
- Add any participant route to the review build.

Your sandbox has no Postgres. Say plainly what you could not run; the lead runs D31 on your head SHA.

## Report

For each PR, report:
- the ticket and the head SHA;
- what is done, what is next, and any blockers;
- the new i18n strings, for 006b.

## Addendum (2026-11-23, owner decision D38): SMTP transport

Mail goes through SMTP on the Code & Canvas domain. In 006a, add an `smtp` transport alongside `log` and `none`.

Configuration:
- non-secret settings come from config: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `MAIL_FROM`;
- the password is a secret file: `SMTP_PASSWORD_FILE` → `SMTP_PASSWORD`, read like the other secrets.

Transport selection is `MAIL_TRANSPORT=smtp|log|none`:
- `log` is refused in production;
- production with `smtp` but an incomplete SMTP config refuses to start;
- production without `MAIL_TRANSPORT` is `none` (503 `EMAIL_UNAVAILABLE`, nothing stored).

Use a maintained library (nodemailer) with TLS, and keep send failures out of the response timing: answer 202 after enqueueing or after a bounded send, consistently for both registration branches. Test the transport against a local test SMTP server in integration (no real server, no real credentials). The lead adds the compose secret and the example files; the real values and the DNS records (SPF/DKIM/DMARC) wait for the owner's approval.

## Addendum (2026-11-24, owner decision D39)

- Sender (`MAIL_FROM` example): `support@codeandcanvas.net`. Public host: `masaha.codeandcanvas.net`. Examples only, never real credentials.
- Unregistered guest attempts (answers, profile, guest account) are deleted 30 days after the guest session started: a scheduled server job, idempotent, with an integration test that ages rows and checks nothing registered is touched.
- The privacy notice text gains the approved registration line (D39) under a new `textVersion`; the data/deletion contact in the notice is `admin@codeandcanvas.net`.
