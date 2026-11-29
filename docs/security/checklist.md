# Security checklist (per PR)

Answer each item on the PR when it applies. `scripts/ci/check-security-docs.sh` checks that this
file, the threat model and the audit-coverage list exist with their sections, and that every path
they reference exists; it does not answer the questions.

- [ ] **Entry points**: a new route, page, CLI or proxy path? Add it to `docs/security/threat-model.md` §3.
- [ ] **Authorization**: every participant query keyed by the caller's subject; foreign ids answer the same 404.
- [ ] **Writes**: every participant write goes through the account lifecycle lock (`apps/api/src/common/guest-lock.ts`).
- [ ] **Sessions**: any new session check uses `sessionIsLive` (`apps/api/src/auth/session-liveness.ts`).
- [ ] **CSRF**: state-changing routes require the session-bound CSRF header.
- [ ] **Input**: closed schemas, 400 names fields never values, no free text unless the contract says so.
- [ ] **Headers/CSP**: no inline script or style attribute; no new external origin (`connect-src 'self'`).
- [ ] **Logs**: no password, email, token, export body or clinical content in a log line (test it).
- [ ] **Audit**: a new staff or privacy action has an `AuditAction` and a row in `docs/security/audit-coverage.md`; no content in it.
- [ ] **Secrets**: configuration through `*_FILE` secrets or env, example values only, nothing in git.
- [ ] **Data lifecycle**: a new table with `subject_id`/`account_id` is covered by delete, export and the guest purge.
- [ ] **Migrations**: additive first; roles unchanged (migrator owns, runtime has DML only).
- [ ] **Threat model**: a new asset, actor or open risk is recorded in `docs/security/threat-model.md`.
