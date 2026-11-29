# Threat model (ARENA-012b)

Status: draft written by Claude Code on 2026-11-29 from the code at the time. It records what is
built and what is still open; it is not a certification and not the owner's sign-off. Every
mitigation names the file or test that implements it; `scripts/ci/check-security-docs.sh` (run by
`scripts/ci/local-verify.sh`) fails when a section is missing or a referenced path no longer exists.

## 1. Assets

| Asset | Where | Why it matters |
| --- | --- | --- |
| Assessment answers, results, case profiles | `clinical.assessment_attempt`, `clinical.case_profile` | Reveal a sensitive behaviour and its severity |
| Daily tracking, lapses, exercise and emergency use, reading log | `clinical.*` | A behavioural diary |
| Identity: email, name, password hash | `identity.account` | Links the clinical data to a person (kept in a separate schema, D25) |
| Sessions and CSRF tokens | `identity.session` (token stored as SHA-256) | Account takeover |
| Therapist-report share tokens | `clinical.share_grant` (hash only, D48) | Anyone holding a live token reads the report |
| Deletion ledger and journal | off-host store (owner-provided), `identity.deletion_ledger`, `MASAHA_DELETION_JOURNAL` | Proof that a deleted account never comes back after a restore (D50) |
| Secrets | `deploy/secrets/*` files (not in git), `SESSION_SECRET`, `EMAIL_CODE_KEY`, SMTP password | Forge sessions or codes, send mail as the platform |
| Clinical content and rules | `clinical.assessment_version` | Integrity of what participants are told; experimental until the consultant approves |

## 2. Actors

- **Participant** (guest or registered, D37) — trusted for their own data only.
- **Reviewer / admin / clinical approver / owner** — staff roles by invite; reviewers see mock cases
  only, never participant data (review build, D22/D36).
- **Therapist holding a share link** — no account; sees one participant's report until expiry or
  revocation (D48).
- **Anonymous internet attacker** — the public subdomain behind NPM.
- **Someone with the participant's device** — shoulder-surfing, a shared browser, a lost phone.
- **A co-tenant or operator on the shared server** (D21) — another app on the same host; a person
  with shell access.
- **A compromised dependency or build step** — npm packages, base images.

## 3. Entry points

| Entry point | Code |
| --- | --- |
| Web pages and the same-origin `/api` proxy | `apps/web/src/middleware.ts`, `apps/web/src/lib/api-proxy.ts` |
| API routes under `/api` | `apps/api/src/main.ts` |
| Shared-report reads (no session, token in the body) | `apps/api/src/report/shared-report.ts` |
| Email-code registration and verification | `apps/api/src/registration/registration.service.ts` |
| Admin version publishing and approvals | `apps/api/src/admin/versions.controller.ts` |
| CLIs on the server (owner bootstrap, guest purge, restore) | `apps/api/src/cli/`, `scripts/ops/restore.sh` |
| The mobile app (same API contract) | `apps/mobile/` |

## 4. Threats and mitigations

| Threat | Mitigation | Evidence |
| --- | --- | --- |
| Session theft or fixation | HttpOnly, SameSite=Lax, Secure cookies; token stored hashed; rotation on privilege change; **idle limit 30 min (`SESSION_IDLE_MINUTES`) and absolute limit 12 h (`SESSION_TTL_HOURS`)**: each request renews the idle deadline in one statement that checks liveness by the database clock after any lock wait (monotonic, capped at the absolute expiry), and the same rule applies at every re-check under the account lock | `apps/api/src/auth/session.service.ts`, `apps/api/src/auth/session-liveness.ts`, `apps/api/test/integration/session-idle.test.ts` |
| Cross-site request forgery | Double-submit CSRF token bound to the session on every state-changing route | `apps/api/src/auth/auth.middleware.ts` |
| Password guessing | argon2id; login, registration, guest and delete budgets (delete: 5 wrong in 15 min, counted under the account lock) | `apps/api/src/auth/crypto.ts`, `apps/api/src/privacy/deletion.service.ts` |
| Script injection (XSS) | React escaping; per-request nonce CSP with `strict-dynamic`, no `unsafe-inline`/`unsafe-eval` in production, `style-src-attr 'none'`; the whole e2e suite fails on any CSP violation | `apps/web/src/lib/security-headers.ts`, `apps/web/e2e/fixtures.ts`, `apps/web/e2e/security-headers.spec.ts` |
| Clickjacking, embedding, cross-origin leaks | `frame-ancestors 'none'`, `X-Frame-Options: DENY`, COOP/CORP `same-origin`, `Referrer-Policy: no-referrer` on web and API (and on every `/api` answer the proxy writes) | `apps/api/src/common/security-headers.ts`, `apps/api/test/integration/security-headers.test.ts`, `tests/ops/test_web_image_headers.sh` |
| Reading another participant's data (IDOR) | Every participant query is keyed by the caller's subject; share ids and attempt ids answer one 404 for foreign rows | `apps/api/test/integration/participant.test.ts`, `apps/api/test/integration/report.test.ts` |
| Share-token leakage | Token shown once, stored as a hash, sent in the body (never the URL path or query), stripped from the address bar, never logged; one uniform 404; per-grant and per-address limits | `apps/api/src/report/shared-report.ts`, `deploy/npm/masaha-shared-report.conf` |
| Late writes resurrecting deleted data | Account lifecycle lock on every participant write | `apps/api/src/common/guest-lock.ts`, `apps/api/test/integration/lifecycle-lock.test.ts` |
| A restore bringing a deleted account back | Off-host ledger, journal, reconciler, readiness gate, restore gate | `apps/api/src/privacy/restore-gate.ts`, `scripts/ops/restore.sh`, `tests/ops/test_restore_gate.sh` |
| Database exposure on the shared server | Own Compose project; database on an internal network with no egress and no published port; separate migrator and runtime roles | `deploy/compose.yaml`, `tests/ops/test_compose_isolation.py`, `tests/ops/test_db_roles.sh` |
| Secrets in the repository | Secret files outside git, example configs without values, gitleaks on every PR's commits and tree | `deploy/env.example`, `scripts/ci/local-verify.sh` |
| Identity data in a dump or backup | Email, name, phone, invited email, pending-registration email, review-comment text and approval notes stored as AES-256-GCM envelopes (`v1:<iv>:<ct>:<tag>`); exact email lookup by a keyed hash; existing rows are encrypted once before the API listens (state row + key check); every writer (API start, owner bootstrap) establishes the state first; rollback across 0014 and restoring an older/newer-schema backup or one made with another key are refused | `apps/api/src/common/field-crypto.ts`, `apps/api/src/common/field-backfill.ts`, `apps/api/test/integration/field-encryption.test.ts`, `tests/ops/test_deploy_rollback.sh`, `tests/ops/test_restore_gate.sh` |
| Sensitive data in logs | Passwords, emails, export bodies and share tokens are never logged (tested) | `apps/api/test/integration/data-export.test.ts`, `apps/api/test/integration/account-delete.test.ts` |
| Repudiation of staff and privacy actions | Audit log of who did what to which id, never content | `docs/security/audit-coverage.md`, `apps/api/test/integration/audit-coverage.test.ts` |
| Content tampering | Versions immutable once published; seed versions immutable (D45); approvals bound to a content hash | `apps/api/src/versions/lifecycle.service.ts` |
| Minors and acute risk | Under-18 gate stores nothing; self-harm answers stop the self-guided path (clinical review pending, D20/D37) | `apps/api/test/integration/participant.test.ts` |

## 5. Open risks (not mitigated yet)

1. **The field key is a single point of failure**: lose `FIELD_ENCRYPTION_KEY` and every stored
   email, name and phone is unreadable (logins by email stop working); leak it together with a dump
   and they are readable. It is kept as a secret file outside git and must be backed up separately
   from the database backups (`docs/operations/release-and-recovery.md` §6). The encryption state
   row holds a key check, so a wrong key is refused at start-up instead of double-encrypting.
   Structured clinical data is not field-encrypted: it carries no identity (random `subject_id`,
   D25) and is protected by access control and the host's disk/backup encryption; the free-text
   review comments and approval notes are field-encrypted.
2. **Account deletion is disabled** in every build until the owner provides the off-host ledger store
   (D50/D51).
3. **Docker-built images are unverified here** (D52): image builds, the first deploy from them, the
   web-image header test and the nginx half of the early-refusal test must pass on a Docker host
   before any release (`docs/operations/release-and-recovery.md` §1). Schema↔migration drift
   (`prisma migrate diff`) is unverified for the same reason.
4. **Shared server**: a root-level compromise of the host defeats every in-app control; the
   isolation baseline (D21) is checked only when the owner approves a server check.
5. **Device access**: the idle limit only refuses the NEXT request — whatever is already rendered
   in an open tab (a result, the report, the tracking list) stays on screen after the session has
   ended, until the tab is closed or navigates. Someone with the unlocked device sees it. The
   stealth/PIN lock is on the mobile track only (ARENA-MASTER §011); the web has no screen lock.
6. **Email**: codes go through SMTP on the Code & Canvas domain; SPF/DKIM/DMARC are server steps
   awaiting the owner (D38/D39).
7. **No WAF or bot management** in front of NPM beyond the in-app rate limits.
8. **Dependency supply chain**: lockfile pinned and installed frozen; no automated advisory scan in the
   local gate yet.
9. **Clinical safety** items (crisis routing, referral texts) await the consultant (D20, D37 note).

## 6. Review

Re-read this file whenever an entry point, an asset or a trust boundary changes; the checklist
(`docs/security/checklist.md`) lists the per-PR questions.
