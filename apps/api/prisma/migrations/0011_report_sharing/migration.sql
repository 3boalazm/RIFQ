-- ARENA-011: share grants for the therapist report and the audit of shared reads
-- (contract 0.14.0-draft, D48). Clinical side: linked only by subject_id, no identity column.
-- Only the SHA-256 of a share token is stored; the token itself never reaches the database.
CREATE TABLE clinical.share_grant (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id       uuid        NOT NULL,
  scope            text        NOT NULL DEFAULT 'report' CHECK (scope = 'report'),
  token_hash       bytea       NOT NULL CHECK (octet_length(token_hash) = 32),
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at       timestamptz NOT NULL,
  revoked_at       timestamptz NULL,
  access_count     integer     NOT NULL DEFAULT 0 CHECK (access_count >= 0),
  last_accessed_at timestamptz NULL,
  CONSTRAINT share_grant_token_hash_key UNIQUE (token_hash),
  CONSTRAINT share_grant_expiry_after_creation CHECK (expires_at > created_at)
);
CREATE INDEX share_grant_subject_created_idx ON clinical.share_grant (subject_id, created_at DESC);

-- One row per shared read that resolved to a grant. No IP address, user agent or token.
CREATE TABLE clinical.share_access (
  id       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  grant_id uuid        NOT NULL CONSTRAINT share_access_grant_id_fkey REFERENCES clinical.share_grant (id) ON DELETE CASCADE,
  at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  kind     text        NOT NULL CHECK (kind IN ('view', 'pdf')),
  outcome  text        NOT NULL CHECK (outcome IN ('served', 'expired', 'revoked', 'limited'))
);
CREATE INDEX share_access_grant_at_idx ON clinical.share_access (grant_id, at);
