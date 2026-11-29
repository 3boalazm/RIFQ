ALTER TABLE clinical.assessment_version ADD COLUMN based_on_version_id TEXT REFERENCES clinical.assessment_version(id);
CREATE UNIQUE INDEX assessment_version_one_active ON clinical.assessment_version(status) WHERE status = 'published';
