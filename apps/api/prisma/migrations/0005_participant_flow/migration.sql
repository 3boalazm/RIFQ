-- ARENA-005a: participant self-assessment. Additive-first; no data.
--
-- An attempt started on the participant path records the two gate values it was started with, so
-- `{m, f}` wording and the age band survive a reload and a reassessment (the contract carries them
-- over). Both are nullable because reviewer mock attempts never have them; the API requires them
-- for a participant attempt.
ALTER TYPE "clinical"."AttemptStatus" ADD VALUE IF NOT EXISTS 'submitted';

ALTER TABLE "clinical"."assessment_attempt" ADD COLUMN "sex" TEXT;
ALTER TABLE "clinical"."assessment_attempt" ADD COLUMN "age_band" TEXT;

-- A reassessment is a new attempt linked to the one it follows (contract AssessmentAttemptDetail
-- .previousAttemptId). The link is what a comparison view reads; it never changes the older attempt.
ALTER TABLE "clinical"."assessment_attempt"
  ADD COLUMN "previous_attempt_id" UUID REFERENCES "clinical"."assessment_attempt"("id");
CREATE INDEX "assessment_attempt_previous_attempt_id_idx"
  ON "clinical"."assessment_attempt"("previous_attempt_id");

-- Persisted plan items of a submitted attempt (ARENA-005 "PlanItem statuses are persisted").
--
-- The item is identified by its position in the assembled plan — phase, index, source
-- (`basePlan:<phase>` / `rule:<id>` / `stage1Note`) — and NOT by a copy of its text: the wording
-- belongs to the version pinned on the attempt and is read back from there, so a clinical owner
-- re-publishing advice never leaves a second, stale copy of it in the clinical schema.
--
-- `status` is the participant's progress on that item (there is no endpoint that changes it in this
-- ticket; 006+ owns progress). The closed set keeps a typo from becoming a silent new status.
-- No database-side default for `id` or `updated_at`: Prisma's `@default(uuid())` / `@updatedAt`
-- are client-side, and a DB default the datamodel does not declare is reported as drift.
CREATE TABLE "clinical"."plan_item" (
    "id" UUID NOT NULL,
    "attempt_id" UUID NOT NULL,
    "phase" INTEGER NOT NULL,
    "item_index" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "plan_item_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "plan_item_status_check" CHECK ("status" IN ('pending', 'done', 'skipped')),
    CONSTRAINT "plan_item_phase_index_check" CHECK ("phase" >= 0 AND "item_index" >= 0)
);
CREATE UNIQUE INDEX "plan_item_attempt_phase_index_key"
  ON "clinical"."plan_item"("attempt_id", "phase", "item_index");
ALTER TABLE "clinical"."plan_item"
  ADD CONSTRAINT "plan_item_attempt_id_fkey" FOREIGN KEY ("attempt_id")
  REFERENCES "clinical"."assessment_attempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- An attempt that is still in progress has no submission time, and a finished (submitted/completed/
-- abandoned) one does: the result and the reassessment interval both read `completed_at`.
-- Deliberately written with the pre-existing 'in_progress' label only — the enum value added above
-- is not visible to a constraint expression inside the same transaction (PostgreSQL restriction).
ALTER TABLE "clinical"."assessment_attempt"
  ADD CONSTRAINT "assessment_attempt_completed_at_check"
  CHECK (("status" = 'in_progress') = ("completed_at" IS NULL));
