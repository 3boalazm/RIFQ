-- Mock attempts must never touch a subject's real pathway (contract #16, data-model §5).
--
-- Up to this migration, mock (review-build) attempts locked and activated SubjectPathway under the
-- reviewer's own subject_id. From now on the API keys mock pathways by clinical.mock_pathway_key().
-- Rows written by the old code are moved under that key here, so a later real attempt by the same
-- subject never inherits a referral that a mock case triggered.
--
-- The key must be byte-identical to mockPathwayKey() in apps/api/src/review/result.service.ts
-- (an integration test compares them): the first 16 bytes of
-- sha256('masaha-mock-pathway:' || subject_id), formatted as a UUID with version 8 and the RFC 9562
-- variant bits.

CREATE OR REPLACE FUNCTION "clinical"."mock_pathway_key"(subject uuid) RETURNS uuid
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT (
    substr(h, 1, 12) || '8' || substr(h, 14, 3)
    || substr('89ab', (('x' || substr(h, 17, 1))::bit(4)::int & 3) + 1, 1)
    || substr(h, 18, 15)
  )::uuid
  FROM (
    SELECT encode(substring(sha256(convert_to('masaha-mock-pathway:' || subject::text, 'UTF8')) FROM 1 FOR 16), 'hex') AS h
  ) AS digest
$$;

-- Moves every pathway row that a MOCK attempt activated from the real subject to its mock key.
-- If a mock-key row already exists (the new code ran too), the legacy row under the real subject is
-- simply removed: it was mock-derived and the mock key already holds the reviewer's mock state.
-- Idempotent, and returns how many legacy rows it resolved. A real subject never had a legitimate
-- mock activation, so nothing real is lost.
CREATE OR REPLACE FUNCTION "clinical"."quarantine_mock_pathways"() RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  removed integer;
  moved integer;
BEGIN
  DELETE FROM "clinical"."subject_pathway" sp
   USING "clinical"."assessment_attempt" a
   WHERE a."id" = sp."attempt_id"
     AND a."is_mock"
     AND a."subject_id" = sp."subject_id"
     AND EXISTS (
       SELECT 1 FROM "clinical"."subject_pathway" m
        WHERE m."subject_id" = "clinical"."mock_pathway_key"(sp."subject_id")
     );
  GET DIAGNOSTICS removed = ROW_COUNT;

  UPDATE "clinical"."subject_pathway" sp
     SET "subject_id" = "clinical"."mock_pathway_key"(sp."subject_id")
    FROM "clinical"."assessment_attempt" a
   WHERE a."id" = sp."attempt_id"
     AND a."is_mock"
     AND a."subject_id" = sp."subject_id";
  GET DIAGNOSTICS moved = ROW_COUNT;

  RETURN removed + moved;
END;
$$;

-- The invariant is enforced at the write boundary, not only by the new API code: during a rolling
-- deploy (or after a rollback) an OLD API instance may still try to activate a mock referral under
-- the real subject. This trigger refuses that write, so the old writer's transaction fails instead
-- of leaving a referral a later real attempt would inherit. A mock attempt may only ever record a
-- pathway under its mock key.
CREATE OR REPLACE FUNCTION "clinical"."forbid_mock_activation_on_real_subject"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."attempt_id" IS NOT NULL AND EXISTS (
    SELECT 1 FROM "clinical"."assessment_attempt" a
     WHERE a."id" = NEW."attempt_id" AND a."is_mock" AND a."subject_id" = NEW."subject_id"
  ) THEN
    RAISE EXCEPTION 'a mock attempt cannot record a pathway on the real subject (use clinical.mock_pathway_key)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "subject_pathway_no_mock_on_real_subject"
  BEFORE INSERT OR UPDATE ON "clinical"."subject_pathway"
  FOR EACH ROW EXECUTE FUNCTION "clinical"."forbid_mock_activation_on_real_subject"();

-- Then resolve what the old code already wrote (the UPDATE moves rows to the mock key, which the
-- trigger allows).
SELECT "clinical"."quarantine_mock_pathways"();
