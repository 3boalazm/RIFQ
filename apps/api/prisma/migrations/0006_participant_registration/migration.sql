-- ARENA-006a: participant registration and the email gate (D37). Additive-first.
--
-- 1. identity.account may exist without credentials: a GUEST participant account (D37) is the only
--    account with no email and no password. Accounts created through the invite flow keep their
--    email and password, and are verified from creation — their `email_verified_at` is backfilled
--    with `created_at` below (every existing account is invite-verified). A guest is the only
--    account with `email IS NULL`.
ALTER TABLE "identity"."account" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "identity"."account" ALTER COLUMN "password_hash" DROP NOT NULL;
ALTER TABLE "identity"."account" ADD COLUMN "email_verified_at" TIMESTAMPTZ;
-- Existing accounts are invite-verified (D3/D37): their email counts as verified at creation.
UPDATE "identity"."account" SET "email_verified_at" = "created_at" WHERE "email_verified_at" IS NULL;
-- The three move together: a guest is the only shape in which all three are NULL.
ALTER TABLE "identity"."account"
  ADD CONSTRAINT "account_credentials_presence_check"
  CHECK (("email" IS NULL) = ("password_hash" IS NULL) AND ("password_hash" IS NULL) = ("email_verified_at" IS NULL));

-- 2. A pending registration. One live row per guest (partial unique index); a new issuance
--    (register again, or resend) marks the previous row replaced and never resets wrong_entries,
--    so the per-registration guess budget survives every code replacement. `code_hmac` is NULL on
--    the existing-account notice branch: that mailbox never receives a code, and every code entered
--    counts as a wrong entry exactly as on the code branch.
--    `password_hash` carries the argon hash the guest chose at registration time; verification moves
--    it onto the account in the same transaction. Both branches store the same row shape and are
--    charged the same cost — nothing outside can tell them apart (block rules: no existence signal).
CREATE TABLE "identity"."participant_registration" (
    "id" UUID NOT NULL,
    "guest_account_id" UUID NOT NULL,
    "email_normalized" TEXT NOT NULL,
    "address_hash" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "code_hmac" TEXT,
    "branch" TEXT NOT NULL,
    "wrong_entries" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "issued_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "burned_at" TIMESTAMPTZ,
    "replaced_at" TIMESTAMPTZ,
    "consumed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "participant_registration_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "participant_registration_branch_check" CHECK ("branch" IN ('code', 'notice')),
    CONSTRAINT "participant_registration_wrong_entries_check" CHECK ("wrong_entries" >= 0)
);
CREATE UNIQUE INDEX "participant_registration_live_guest_key"
  ON "identity"."participant_registration" ("guest_account_id")
  WHERE "consumed_at" IS NULL AND "burned_at" IS NULL AND "replaced_at" IS NULL;
CREATE INDEX "participant_registration_guest_idx"
  ON "identity"."participant_registration" ("guest_account_id");
ALTER TABLE "identity"."participant_registration"
  ADD CONSTRAINT "participant_registration_guest_account_fkey" FOREIGN KEY ("guest_account_id")
  REFERENCES "identity"."account" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 3. The issuance / wrong-entry ledger. The rolling 24 h budgets are counted from it: per guest
--    account, and per target address HASH (`address_hash` = HMAC-SHA256 of the normalised address;
--    the address itself is never stored here and never logged). Deliberately no foreign key: the
--    ledger must outlive the account so deleting a guest does not hand them a fresh budget.
CREATE TABLE "identity"."registration_event" (
    "id" UUID NOT NULL,
    "guest_account_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "address_hash" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "registration_event_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "registration_event_kind_check" CHECK ("kind" IN ('issuance', 'wrong_entry')),
    -- An issuance carries the address hash; a wrong entry never does.
    CONSTRAINT "registration_event_address_check"
      CHECK (("kind" = 'issuance') = ("address_hash" IS NOT NULL))
);
CREATE INDEX "registration_event_guest_created_idx"
  ON "identity"."registration_event" ("guest_account_id", "created_at");
-- Full (not partial) so the Prisma schema can declare it and the drift check stays exact; wrong
-- entries carry a NULL address_hash and simply sort together.
CREATE INDEX "registration_event_address_created_idx"
  ON "identity"."registration_event" ("address_hash", "created_at");

-- 4. Per-address-hash lock. There is deliberately no table: the API takes
--    `pg_advisory_xact_lock(hashtextextended(address_hash, 0))` inside the issuance transaction,
--    so concurrent guests serialise on the target address and the cross-guest per-address budget
--    (at most 5 issuances per address per rolling 24 h, across ALL guests) is exact.

-- 4. The guest claim moves attempts from a guest's subject to the participant account's subject.
--    Attempt rows pin their version and their subject by trigger (0001) — that is the design.
--    The claim is the one legitimate move: the function is redefined so a subject change is
--    allowed ONLY when the transaction sets `app.subject_move_to` (set via set_config(..., true),
--    i.e. SET LOCAL) to the exact uuid the attempt is moving into, and only inside that
--    transaction. Every ordinary UPDATE, and any other transaction, is still refused; the version
--    pin is untouched. No clinical table reads identity here: the gate is a value, not a join
--    (data-model §1 — the two schemas never reference each other by anything but subjectId).
CREATE OR REPLACE FUNCTION "clinical"."forbid_attempt_version_change"() RETURNS trigger AS $$
BEGIN
  IF NEW."assessment_version_id" IS DISTINCT FROM OLD."assessment_version_id" THEN
    RAISE EXCEPTION 'assessment_attempt.assessment_version_id is immutable (pinned at start)';
  END IF;
  IF NEW."subject_id" IS DISTINCT FROM OLD."subject_id"
     AND NEW."subject_id"::text IS DISTINCT FROM current_setting('app.subject_move_to', true) THEN
    RAISE EXCEPTION 'assessment_attempt.subject_id is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
