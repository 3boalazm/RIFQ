-- ARENA-008: experimental participant exercise and emergency-use records.
-- Clinical records contain only version keys and numeric/timing data; no free text.
ALTER TABLE identity.account
  ADD COLUMN faith text;

CREATE TABLE clinical.exercise_session (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL,
  version_id text NOT NULL REFERENCES clinical.assessment_version(id),
  exercise_key text NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz NOT NULL,
  local_date date NOT NULL,
  completed_steps integer NOT NULL CHECK (completed_steps BETWEEN 0 AND 50),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ended_at >= started_at)
);
CREATE INDEX exercise_session_subject_local_date_idx
  ON clinical.exercise_session(subject_id, local_date);

CREATE TABLE clinical.emergency_use (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL,
  version_id text NOT NULL REFERENCES clinical.assessment_version(id),
  tool_key text NOT NULL,
  craving_before integer NOT NULL CHECK (craving_before BETWEEN 0 AND 10),
  craving_after integer CHECK (craving_after BETWEEN 0 AND 10),
  started_at timestamptz NOT NULL,
  ended_at timestamptz NOT NULL,
  local_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ended_at >= started_at)
);
CREATE INDEX emergency_use_subject_local_date_idx
  ON clinical.emergency_use(subject_id, local_date);
