-- ARENA-012a: deleteMyAccount (contract 0.15.1-draft, D50/D51). Additive only.
--
-- The password budget of a delete lives with the account and is deleted with it: a fixed
-- 15-minute window from the first wrong password and the count of wrong passwords in it.
ALTER TABLE identity.account
  ADD COLUMN delete_fail_window_start timestamptz NULL,
  ADD COLUMN delete_fail_count        integer     NOT NULL DEFAULT 0 CHECK (delete_fail_count >= 0);

-- The server's CACHE of the off-host deletion ledger. It never decides anything: the
-- authoritative ledger is the owner-provided append-only store outside this server. No email,
-- name or raw id: only SHA-256 of the (random) account and subject ids, chained by hash.
CREATE TABLE identity.deletion_ledger (
  seq          bigint      PRIMARY KEY CHECK (seq >= 1),
  account_hash bytea       NOT NULL CHECK (octet_length(account_hash) = 32),
  subject_hash bytea       NOT NULL CHECK (octet_length(subject_hash) = 32),
  deleted_at   timestamptz NOT NULL,
  prev_hash    bytea       NOT NULL CHECK (octet_length(prev_hash) = 32),
  entry_hash   bytea       NOT NULL CHECK (octet_length(entry_hash) = 32),
  operation_id uuid        NOT NULL,
  CONSTRAINT deletion_ledger_entry_hash_key UNIQUE (entry_hash),
  CONSTRAINT deletion_ledger_operation_id_key UNIQUE (operation_id)
);
