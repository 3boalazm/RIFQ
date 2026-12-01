# ARENA-014 — password reset and change (server + web + mobile)

Scope: a basic account feature the first slices left out. Today an account that forgets its password
is locked out for good, and nobody can change a password. Contract **0.17.0-draft**
(`contracts/openapi/masaha-v0.yaml`, block "Password reset and change"); the defaults are **D61, open
for the owner** — do not start the server work before D61 is approved. Contract first (this PR),
then the feature on `feat/014-password-reset` from `main`. References for the code, budgets, mail
transport and no-enumeration rules: the D37 registration block and its implementation (#26), and the
password check of account deletion (#58, `PASSWORD_INCORRECT`, the wrong-password budget).

## Server (apps/api)

- `POST /auth/password/forgot` (`requestPasswordReset`), public: the same 202 `PasswordResetPending`
  for every well-formed address. With an account that has a password: issue a reset code (D37 code
  rules: 6 digits, 15 minutes, single use, HMAC under `EMAIL_CODE_KEY`, 60-second reissue cooldown)
  and mail it. Without one: send nothing, but create the same pending record shape so every later
  code answers like a wrong one on the same budgets. Abuse limits before any lookup.
- `POST /auth/password/reset` (`resetPassword`), public: `{ email, code, newPassword }`. Check order
  exactly as the operation states. Success, in one transaction under the account lifecycle lock:
  new hash, code burned, **every** session of the account revoked. No session is opened.
- `PUT /auth/password` (`changePassword`), signed in + CSRF: `{ currentPassword, newPassword }`.
  Wrong current password → 403 `PASSWORD_INCORRECT`, counted on the same budget as account deletion
  (→ 429 `RATE_LIMITED`). Success: new hash, every other session revoked, this one rotated.
- A reset code is a different purpose from a registration code: store the purpose with the code and
  never accept one for the other. Expected: one migration (a `password_reset` table shaped like the
  pending registration, keyed by the address hash). Ask the schema owner first
  (`docs/delivery/ownership.md`).
- Audit: `password.reset.requested` (address hash only, account or not), `password.reset.completed`,
  `password.changed`; update `docs/security/audit-coverage.md` and the threat model
  (`docs/security/`). Never the code, the address in clear, or a password — in the audit, the logs
  or a trace.
- Mail template: neutral subject and body (no topic words, design-guidelines §11), Arabic first.

## Web (apps/web)

- `/login`: a «نسيت كلمة المرور؟» link to a new `/password/reset` screen in the same `AuthFrame`:
  step 1 email → step 2 code + new password (the registration screen's two-step pattern, countdowns
  from `resendAfter` and `Retry-After`, `attemptsLeft` shown, the code field accepts Arabic digits).
  After success: back to `/login` with a neutral confirmation. Identical wording whether or not the
  address exists.
- `/participant/privacy` (and a staff equivalent): «تغيير كلمة المرور» card — current, new, save.
  A guest does not see it.
- Copy in the Arabic catalog (literal `t("…")` keys); `scripts/ci/check-i18n.mjs` must pass.
- MSW handlers in `packages/mocks` for the three operations, the budgets included.

## Mobile (apps/mobile)

- The same two screens with the shared kit, after the participant flow lands.

## Tests (required)

- Integration (real Postgres): unknown address → 202 and no mail; known address → one mail;
  wrong code 1–4 → 422 with `attemptsLeft`, 5th → 429 and the code is burned; expired → 410; reset
  revokes every session (an old cookie answers 401); a registration code is refused as a reset code
  and the reverse; per-address issuance budget across clients; change: wrong current password is
  counted and locks, success rotates this session and revokes the others; new = current → 422;
  guest → 403 `NOT_REGISTERED`; no-store on every answer; nothing sensitive in the audit rows.
- Race: two resets with the same valid code — exactly one succeeds.
- Web e2e (mocks, then the real API): forget → code → new password → sign in with it; the old
  password no longer signs in; identical screens for a known and an unknown address.

## Out of scope (open questions, see D61)

- Changing the account's email address.
- Forcing a password change (expiry, breach lists).
- Staff reset by an administrator instead of by email.
- Sign-in without a password (magic link, passkeys).

## PR description

Ticket id · head SHA · what changed · migrations · contract 0.17.0-draft · test counts · acceptance
items covered · open questions.
