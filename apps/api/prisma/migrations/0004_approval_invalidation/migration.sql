-- Preserve the evidence of what was reviewed, independently of whether it still authorizes publish.
ALTER TABLE clinical.content_approval ADD COLUMN invalidated_at TIMESTAMP(3);
