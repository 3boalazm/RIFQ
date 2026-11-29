-- ARENA-009: experimental library reading log and persisted daily article pick.
-- Clinical records contain only version keys, dates and timestamps; no free text.

CREATE TABLE clinical.reading_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL,
  version_id text NOT NULL REFERENCES clinical.assessment_version(id),
  article_key text NOT NULL,
  read_at timestamptz NOT NULL,
  local_date date NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT reading_log_subject_article_date_key UNIQUE (subject_id, article_key, local_date)
);
CREATE INDEX reading_log_subject_local_date_idx
  ON clinical.reading_log(subject_id, local_date);

CREATE TABLE clinical.daily_pick (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL,
  local_date date NOT NULL,
  version_id text NOT NULL REFERENCES clinical.assessment_version(id),
  stage integer NOT NULL CHECK (stage BETWEEN 0 AND 3),
  faith text NOT NULL,
  article_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT daily_pick_tuple_key UNIQUE (subject_id, local_date, version_id, stage, faith)
);
