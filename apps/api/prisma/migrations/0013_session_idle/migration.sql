-- ARENA-012b: an idle limit on top of the absolute one. Additive only.
--
-- idle_expires_at slides forward with use (SessionService.resolve) and never past expires_at;
-- a session is live only while now() < idle_expires_at AND now() < expires_at AND revoked_at IS
-- NULL. Existing sessions get the default idle window from now, capped by their absolute expiry.
ALTER TABLE identity.session
  ADD COLUMN idle_expires_at timestamptz(3) NOT NULL DEFAULT (now() + interval '30 minutes');
-- expires_at is TIMESTAMP(3) holding UTC wall time (every connection is pinned to UTC, #25).
UPDATE identity.session
   SET idle_expires_at = LEAST(expires_at AT TIME ZONE 'UTC', now() + interval '30 minutes');
-- No CHECK against expires_at: liveness requires BOTH deadlines in the future, so an idle deadline
-- past the absolute one can never extend a session; the code caps it anyway (idleDeadline).
