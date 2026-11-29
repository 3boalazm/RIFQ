-- ARENA-012b: identity data and staff free text encrypted at rest (AES-256-GCM,
-- apps/api/src/common/field-crypto.ts). The columns keep their names and, once the API has run its
-- one-time encryption, hold `v1:<iv>:<ciphertext>:<tag>` envelopes; an exact email lookup moves to
-- a keyed hash. The key never reaches the database, so the encryption itself is done by the API
-- before it listens (common/field-backfill.ts), recorded in identity.field_encryption.
--
-- Additive and safe while the previous API still runs (deploy.sh migrates before it restarts the
-- app): no existing column, index or constraint is removed here — the previous API keeps working
-- on plain values until the new one replaces it. This migration is ONE-WAY for the app: once the
-- new API has encrypted, an older API cannot read the data, so scripts/ops/rollback.sh refuses an
-- app-only rollback across it (scripts/ops/one-way-migrations).
ALTER TABLE identity.account ADD COLUMN email_lookup text NULL;
CREATE UNIQUE INDEX account_email_lookup_key ON identity.account (email_lookup);

ALTER TABLE identity.invite ADD COLUMN invited_email_lookup text NULL;
CREATE INDEX invite_invited_email_lookup_idx ON identity.invite (invited_email_lookup);

-- Explicit migration state (not the shape of a value): a single row, written in the same
-- transaction as the one-time encryption. `key_check` is an envelope of a fixed text made with the
-- key in use: every start decrypts it, so a different key is refused before anything is read,
-- written or reported ready.
CREATE TABLE identity.field_encryption (
  singleton     boolean     PRIMARY KEY DEFAULT true CHECK (singleton),
  key_check     text        NOT NULL,
  encrypted_at  timestamptz NOT NULL
);
