# Audit-log coverage (ARENA-012b)

Table `identity.audit_log`: `action`, `account_id` (the actor, when there is one; set to NULL when
that account is deleted), `target` (an id), `metadata` (counters and enum values only),
`created_at`. **Never** clinical content, answers, results, report text, email addresses, passwords,
tokens or token hashes. The list below is the code's list: `apps/api/test/integration/audit-coverage.test.ts`
fails when an action is added to `AuditAction` without a row here, or a row here has no action.

| Action | When | Actor (`account_id`) | `target` | `metadata` |
| --- | --- | --- | --- | --- |
| `invite.issued` | an admin issues a staff invite | the admin | invite id | role |
| `invite.accepted` | an invite is accepted | the new account | invite id | role |
| `invite.revoked` | an admin revokes an invite | the admin | invite id | — |
| `auth.login` | a successful sign-in (same transaction as the session) | the account | — | — |
| `auth.login_failed` | a wrong password for an existing account | — | the account id | — |
| `auth.logout` | sign-out | the account | — | — |
| `account.deleted` | a participant deletes their account (also when replayed by reconciliation or a restore) | — (no id at all, D50) | — | — |
| `review.comment.created` | a reviewer comments (on a mock case) | the reviewer | comment id | attempt id, item key, version id (never the comment text) |
| `attempt.started` | an assessment attempt starts (participant or reviewer mock case) | the account | attempt id | version id, participant/mock flag |
| `attempt.submitted` | a participant submits an attempt | the account | attempt id | version id |
| `pathway.referral.activated` | the referral pathway activates (same transaction as the transition, data-model §5) | the account, when there is one | subject id | from/to state, rule ids, version id, attempt id (never answer values) |
| `owner.created` | the one-time owner bootstrap (CLI) | the owner | the owner's account id | — |
| `participant.guest.started` | a guest session starts | the guest account | — | — |
| `participant.register.requested` | registration requested (an email code is sent) | the guest account | — | — |
| `participant.resend.requested` | a code resend | the guest account | — | — |
| `participant.email.verified` | the email code is verified | the account | — | — |
| `participant.claim` | a guest's attempts move to an existing account at sign-in | the target account | — | count of moved attempts |
| `participant.guest.purged` | the 30-day guest purge (CLI) | — | — | counts of deleted accounts, attempts, pathways; retention days |
| `tracking.lapse.deleted` | a lapse deleted within its 24-hour window | the account | lapse id | — |
| `version.published` | an assessment version is published (same transaction as the publication) | the publisher | version id | — |
| `report.share.created` | a therapist-report share link is created | the participant | share id | lifetime in days |
| `report.share.revoked` | a live share link is revoked (a repeated revoke records nothing) | the participant | share id | — |
| `privacy.export` | a successful data export (a refused one records nothing) | the participant | — | — |

## Deliberately not audited

- **Reads** of a participant's own data (results, report, tracking, library): the participant is the
  only reader; an audit row per read would itself be a behavioural log of a sensitive activity.
- **Shared-report opens**: recorded in `clinical.share_access` (kind, outcome, time — no IP, no
  device, D48), visible to the participant and included in their export.
- **Consent acceptance and check-ins/lapses/exercise use**: the rows themselves are the record
  (with their timestamps), and they are deleted with the account.
- **Content approvals**: `clinical.content_approval` carries `approved_by_id` and the hash
  approved, so the row is the record. (An unused `content.approval.rejected` action was removed
  from the code: there is no reject flow.)
