# GPT reviews: PR #24, contract 0.9.0-draft (participant registration and the email gate, D37)

Reviewer: GPT. Author: Claude Code (contract owner). The only server change in this PR: `Me.guest = false` and `Me.emailVerified = true`, plus the consent-gate exemption for login and `/auth/participant/*` in the middleware.

| Round | SHA | Verdict | Findings |
|---|---|---|---|
| 1 | `0267baf` | CHANGES REQUESTED (5 major) | (1) The submit answer for a repeat call was ambiguous (200 or 202). (2) The guest claim at login had no security boundary: CSRF, what happens on failure, and consent. (3) Which referral survives a claim was undefined, and the transfer was not serialized. (4) 409 EMAIL_TAKEN on register revealed that an email exists. (5) The guess budget across resends was undefined, and the code was protected by a plain hash. |
| 2 | `2bf25b9` | CHANGES REQUESTED (3 major) | Closed: the submit rule, the claim boundary, and the referral selection. New: (1) the registration 403 schema did not include CSRF PERMISSION_DENIED; (2) the serialization did not cover every guest write; (3) the existing-account branch had a different budget from the code branch, which could reveal it, and the per-address limit was not atomic across guests. |
| 3 | `7c220288c903a9e5e2036ef69ffd4b23e8e01f1e` | **APPROVE** | — |

Final shape:
- The participant answers as a guest, an account with no email or password.
- Submit returns 202 `SubmissionReceived` with no clinical content until the email is verified, and the result reads return 403 `EMAIL_VERIFICATION_REQUIRED`.
- Registration with email and password returns 202 for any address. An existing account gets a notice rather than a code.
- The code is 6 digits from a CSPRNG, stored as HMAC-SHA256 under `EMAIL_CODE_KEY`. Budgets: per code 4×422 then 429; per guest 5 issuances and 10 wrong entries; per address 5 issuances across all guests.
- Verification turns the guest into the account.
- Login with a guest session claims its attempts. It requires that session's CSRF header; the referral rule is "urgent, otherwise the earliest"; every guest write takes the guest-account lock.

D31 16/16 at every round (integration 178/178), CI 8/8. Merged → `838353d`.

Lessons:
- Any response that differs by whether an email exists (a status code, a limit, a timing) is an enumeration signal. The two paths must look identical from outside.
- A `security: []` operation that moves data based on an existing cookie needs the CSRF boundary written into the contract itself.
- A shared `oneOf` must include every code the operation's own description mentions.
