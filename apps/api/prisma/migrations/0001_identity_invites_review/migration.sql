-- ARENA-001: identity + clinical schemas, invites, sessions, consents, role grants,
-- assessment version/attempt/comment. Additive-first; no data.
-- Identity tables carry email/name/phone; clinical tables must never do (AGENTS §5).

CREATE SCHEMA IF NOT EXISTS "identity";
CREATE SCHEMA IF NOT EXISTS "clinical";

-- CreateEnum
CREATE TYPE "identity"."Role" AS ENUM ('owner', 'admin', 'clinical_approver', 'reviewer', 'user');
CREATE TYPE "identity"."InviteStatus" AS ENUM ('pending', 'accepted', 'revoked');
CREATE TYPE "clinical"."VersionStatus" AS ENUM ('draft', 'published', 'retired');
CREATE TYPE "clinical"."AttemptStatus" AS ENUM ('in_progress', 'completed', 'abandoned');
CREATE TYPE "clinical"."PathwayState" AS ENUM ('SELF_GUIDED', 'REFERRAL_ACTIVE');

-- identity.account
CREATE TABLE "identity"."account" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "password_hash" TEXT NOT NULL,
    "subject_id" UUID NOT NULL,
    "disabled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "account_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "account_email_key" ON "identity"."account"("email");
CREATE UNIQUE INDEX "account_subject_id_key" ON "identity"."account"("subject_id");

-- identity.role_grant
CREATE TABLE "identity"."role_grant" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "role" "identity"."Role" NOT NULL,
    "permission" TEXT NOT NULL,
    "granted_by_id" UUID,
    "granted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),
    CONSTRAINT "role_grant_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "role_grant_account_id_role_permission_key" ON "identity"."role_grant"("account_id", "role", "permission");
CREATE INDEX "role_grant_account_id_idx" ON "identity"."role_grant"("account_id");

-- identity.invite (token hash only)
CREATE TABLE "identity"."invite" (
    "id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "invited_email" TEXT NOT NULL,
    "role" "identity"."Role" NOT NULL,
    "status" "identity"."InviteStatus" NOT NULL DEFAULT 'pending',
    "issued_by_id" UUID,
    "used_at" TIMESTAMP(3),
    "used_by_account_id" UUID,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "invite_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "invite_token_hash_key" ON "identity"."invite"("token_hash");
CREATE INDEX "invite_invited_email_idx" ON "identity"."invite"("invited_email");

-- identity.session
CREATE TABLE "identity"."session" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "csrf_token" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    CONSTRAINT "session_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "session_token_hash_key" ON "identity"."session"("token_hash");
CREATE INDEX "session_account_id_idx" ON "identity"."session"("account_id");

-- identity.consent
CREATE TABLE "identity"."consent" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "consent_key" TEXT NOT NULL,
    "text_version" TEXT NOT NULL,
    "accepted" BOOLEAN NOT NULL,
    "accepted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "consent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "consent_account_id_consent_key_text_version_key" ON "identity"."consent"("account_id", "consent_key", "text_version");

-- identity.audit_log
CREATE TABLE "identity"."audit_log" (
    "id" UUID NOT NULL,
    "account_id" UUID,
    "action" TEXT NOT NULL,
    "target" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "audit_log_action_created_at_idx" ON "identity"."audit_log"("action", "created_at");

-- clinical.assessment_version
CREATE TABLE "clinical"."assessment_version" (
    "id" TEXT NOT NULL,
    "status" "clinical"."VersionStatus" NOT NULL DEFAULT 'draft',
    "content_hash" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "published_at" TIMESTAMP(3),
    "retired_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "assessment_version_pkey" PRIMARY KEY ("id"),
    -- A published row must carry its publication time (re-review, finding 2). The service selects
    -- the active version by `status = 'published'` while the immutability trigger keys on
    -- `published_at`, so a published row with a null timestamp would be served *and* editable.
    CONSTRAINT "assessment_version_published_at_required"
      CHECK ("status" <> 'published' OR "published_at" IS NOT NULL)
);

-- clinical.content_approval (bound to the item's content hash)
CREATE TABLE "clinical"."content_approval" (
    "id" UUID NOT NULL,
    "assessment_version_id" TEXT NOT NULL,
    "item_key" TEXT NOT NULL,
    "content_hash" TEXT NOT NULL,
    "approved_by_id" UUID NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "content_approval_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "content_approval_version_item_hash_key" ON "clinical"."content_approval"("assessment_version_id", "item_key", "content_hash");

-- clinical.subject_pathway (subject-level referral lock; SELECT ... FOR UPDATE target)
CREATE TABLE "clinical"."subject_pathway" (
    "subject_id" UUID NOT NULL,
    "state" "clinical"."PathwayState" NOT NULL DEFAULT 'SELF_GUIDED',
    "rule_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "version_id" TEXT,
    "attempt_id" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "subject_pathway_pkey" PRIMARY KEY ("subject_id")
);

-- clinical.assessment_attempt (assessmentVersionId pinned at start, immutable)
CREATE TABLE "clinical"."assessment_attempt" (
    "id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "assessment_version_id" TEXT NOT NULL,
    "status" "clinical"."AttemptStatus" NOT NULL DEFAULT 'in_progress',
    "is_mock" BOOLEAN NOT NULL DEFAULT false,
    "mock_case_id" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    CONSTRAINT "assessment_attempt_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "assessment_attempt_subject_id_idx" ON "clinical"."assessment_attempt"("subject_id");

-- clinical.assessment_response
CREATE TABLE "clinical"."assessment_response" (
    "id" UUID NOT NULL,
    "attempt_id" UUID NOT NULL,
    "item_key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "assessment_response_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "assessment_response_attempt_id_item_key_key" ON "clinical"."assessment_response"("attempt_id", "item_key");

-- clinical.case_profile
CREATE TABLE "clinical"."case_profile" (
    "id" UUID NOT NULL,
    "attempt_id" UUID NOT NULL,
    "assessment_version_id" TEXT NOT NULL,
    "stage" INTEGER NOT NULL,
    "scores" JSONB NOT NULL,
    "ladder" INTEGER NOT NULL,
    "distress_source" TEXT NOT NULL,
    "matched_rule_ids" TEXT[],
    "raw_matched_rule_ids" TEXT[],
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "case_profile_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "case_profile_attempt_id_key" ON "clinical"."case_profile"("attempt_id");

-- clinical.review_comment (assessmentVersionId derived server-side from the attempt)
CREATE TABLE "clinical"."review_comment" (
    "id" UUID NOT NULL,
    "attempt_id" UUID NOT NULL,
    "assessment_version_id" TEXT NOT NULL,
    "item_type" TEXT NOT NULL,
    "item_key" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "author_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "review_comment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "review_comment_attempt_id_idx" ON "clinical"."review_comment"("attempt_id");
CREATE INDEX "review_comment_author_id_idx" ON "clinical"."review_comment"("author_id");

-- Foreign keys (additive-first: all added after table creation)
ALTER TABLE "identity"."role_grant" ADD CONSTRAINT "role_grant_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "identity"."account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "identity"."session" ADD CONSTRAINT "session_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "identity"."account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "identity"."consent" ADD CONSTRAINT "consent_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "identity"."account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "identity"."audit_log" ADD CONSTRAINT "audit_log_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "identity"."account"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "clinical"."content_approval" ADD CONSTRAINT "content_approval_assessment_version_id_fkey" FOREIGN KEY ("assessment_version_id") REFERENCES "clinical"."assessment_version"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "clinical"."assessment_attempt" ADD CONSTRAINT "assessment_attempt_assessment_version_id_fkey" FOREIGN KEY ("assessment_version_id") REFERENCES "clinical"."assessment_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "clinical"."assessment_response" ADD CONSTRAINT "assessment_response_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "clinical"."assessment_attempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "clinical"."case_profile" ADD CONSTRAINT "case_profile_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "clinical"."assessment_attempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "clinical"."review_comment" ADD CONSTRAINT "review_comment_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "clinical"."assessment_attempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "clinical"."review_comment" ADD CONSTRAINT "review_comment_assessment_version_id_fkey" FOREIGN KEY ("assessment_version_id") REFERENCES "clinical"."assessment_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Attempt version pinning is enforced in the database, not only in the service (D25-1).
CREATE OR REPLACE FUNCTION "clinical"."forbid_attempt_version_change"() RETURNS trigger AS $$
BEGIN
  IF NEW."assessment_version_id" IS DISTINCT FROM OLD."assessment_version_id" THEN
    RAISE EXCEPTION 'assessment_attempt.assessment_version_id is immutable (pinned at start)';
  END IF;
  IF NEW."subject_id" IS DISTINCT FROM OLD."subject_id" THEN
    RAISE EXCEPTION 'assessment_attempt.subject_id is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "assessment_attempt_pin_version" BEFORE UPDATE ON "clinical"."assessment_attempt"
  FOR EACH ROW EXECUTE FUNCTION "clinical"."forbid_attempt_version_change"();

-- The pathway transition is one-way: REFERRAL_ACTIVE never returns to SELF_GUIDED (data-model §5).
-- Service code refuses first; this is the last line of defence, so not even a direct UPDATE — or a
-- future code path that forgets the check — can reopen a referred subject.
CREATE OR REPLACE FUNCTION "clinical"."forbid_pathway_exit"() RETURNS trigger AS $$
BEGIN
  IF OLD."state" = 'REFERRAL_ACTIVE' AND NEW."state" <> 'REFERRAL_ACTIVE' THEN
    RAISE EXCEPTION 'subject_pathway cannot leave REFERRAL_ACTIVE';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "subject_pathway_one_way" BEFORE UPDATE ON "clinical"."subject_pathway"
  FOR EACH ROW EXECUTE FUNCTION "clinical"."forbid_pathway_exit"();

-- A published payload is immutable (data-model §4, review finding 5). The attempt trigger protects
-- the pinned version *id*; without this one, an in-place edit of `payload` or `content_hash` would
-- silently change what every pinned attempt means, and invalidate the approvals bound to it.
-- Retirement is an allowed transition (status -> retired, `retired_at`), content is not.
CREATE OR REPLACE FUNCTION "clinical"."forbid_published_version_edit"() RETURNS trigger AS $$
BEGIN
  IF OLD."published_at" IS NOT NULL
     AND (NEW."payload" IS DISTINCT FROM OLD."payload"
          OR NEW."content_hash" IS DISTINCT FROM OLD."content_hash"
          OR NEW."published_at" IS DISTINCT FROM OLD."published_at") THEN
    RAISE EXCEPTION 'a published assessment_version is immutable; publish a new version id';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "assessment_version_published_immutable" BEFORE UPDATE ON "clinical"."assessment_version"
  FOR EACH ROW EXECUTE FUNCTION "clinical"."forbid_published_version_edit"();

-- Exactly one owner account can exist (data-model §7, review finding 2).
--
-- An owner holds one grant row per permission, so "one owner" is a property of the *set* of rows,
-- not of a row: a partial unique index over a constant key would reject the owner's own second
-- permission row. The constraint is therefore an assertion trigger, fired after each insert, that
-- refuses to leave the database with two distinct non-revoked owner accounts. `AFTER INSERT`
-- because a row cannot see itself from a BEFORE trigger.
--
-- The advisory lock is what makes it hold under concurrency: without it both transactions count the
-- owners from their own snapshot, neither sees the other's uncommitted row, and two bootstraps both
-- commit (write skew). Taking the lock first serialises owner inserts, so the loser's count sees the
-- winner's committed row. The lock is transaction-scoped and only taken for owner rows.
--
-- UPDATE runs the same assertion (re-review, finding 1): an insert-only trigger misses a grant row
-- being *reactivated* (`revoked_at` back to NULL) or *reassigned* (`role` changed to `owner`), both
-- of which can leave two active owner accounts without a single insert, and so can moving an active
-- owner grant to another account. Every UPDATE whose result is an active owner grant is therefore
-- checked with the same count.
CREATE OR REPLACE FUNCTION "identity"."forbid_second_owner"() RETURNS trigger AS $$
DECLARE
  owners integer;
BEGIN
  IF NEW."role" <> 'owner' OR NEW."revoked_at" IS NOT NULL THEN
    RETURN NULL;
  END IF;
  -- No early return for UPDATE (round-3 finding): any update that leaves an active owner grant is
  -- asserted, including one that moves the grant to another `account_id`. The count is of DISTINCT
  -- accounts, so a row that stays with the same owner counts that owner once and passes; it does
  -- not need to be excluded.
  -- Serialise competing owner inserts for the rest of this transaction.
  PERFORM pg_advisory_xact_lock(hashtext('identity.role_grant.single_owner'));
  SELECT count(DISTINCT "account_id") INTO owners
    FROM "identity"."role_grant"
   WHERE "role" = 'owner' AND "revoked_at" IS NULL;
  IF owners > 1 THEN
    RAISE EXCEPTION 'only one owner account may exist (role_grant would make it %)', owners
      USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "role_grant_single_owner" AFTER INSERT ON "identity"."role_grant"
  FOR EACH ROW EXECUTE FUNCTION "identity"."forbid_second_owner"();
-- Same assertion for the transitions that can *create* a second owner: reactivation and reassignment.
CREATE TRIGGER "role_grant_single_owner_update" AFTER UPDATE ON "identity"."role_grant"
  FOR EACH ROW EXECUTE FUNCTION "identity"."forbid_second_owner"();
