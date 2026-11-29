-- ARENA-010: the two in-app reminder settings (contract 0.13.0-draft /participant/reminder-settings, D47).
-- Account settings on the identity side, like the faith preference: no clinical table is added, both
-- default to false, and existing rows take the default so the migration is additive only.
ALTER TABLE identity.account
  ADD COLUMN reminder_risk boolean NOT NULL DEFAULT false,
  ADD COLUMN reminder_check_in boolean NOT NULL DEFAULT false;
