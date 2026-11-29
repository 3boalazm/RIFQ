-- ARENA-007: daily tracking, lapses and the dual streak (D5). Additive-first.
--
-- 1. Tracking settings per subject. Set-once time zone (IANA), and the local date tracking started
--    in that zone. The zone never changes: a different zone after the first set is 409
--    TIME_ZONE_LOCKED (the contract). One row per subject (data-model §3: clinical, keyed by
--    subjectId, no identity columns).
CREATE TABLE "clinical"."tracking_settings" (
    "subject_id" UUID NOT NULL,
    "time_zone" TEXT NOT NULL,
    "started_on" DATE NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "tracking_settings_pkey" PRIMARY KEY ("subject_id")
);

-- 2. Check-in: craving 0–10, mood 1–5, trigger keys (stored as a text array of version keys).
--    No free-text column: triggers are keys from the version's list, resolved to titles on read.
--    `version_id` records which published version the check-in was validated against (immutable
--    once written; titles are resolved from that version forever, even after it is retired).
--    `local_date` is the YYYY-MM-DD in the subject's tracking zone at `occurred_at`; stored so
--    reads do not have to recompute it, but it is derived deterministically from the zone and
--    the UTC instant, so no record can move after the zone is set.
CREATE TABLE "clinical"."check_in" (
    "id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "version_id" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ NOT NULL,
    "local_date" DATE NOT NULL,
    "craving" INTEGER NOT NULL,
    "mood" INTEGER NOT NULL,
    "trigger_keys" TEXT[] NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "check_in_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "check_in_craving_check" CHECK ("craving" >= 0 AND "craving" <= 10),
    CONSTRAINT "check_in_mood_check" CHECK ("mood" >= 1 AND "mood" <= 5),
    CONSTRAINT "check_in_trigger_keys_length_check" CHECK (cardinality("trigger_keys") <= 7)
);
CREATE INDEX "check_in_subject_local_date_idx"
    ON "clinical"."check_in" ("subject_id", "local_date");

-- 3. Lapse event: one environmental change (the ONE action = the channel's counterAction, verbatim
--    from the version). `action_channel_key` names the channel whose counterAction is the chosen
--    action. Same no-free-text rule: channel, trigger and action are all keys. `deletable_until`
--    is computed at insert as `recorded_at + 24 hours` and stored so deletes do not need to know
--    the server's current clock to decide whether the window is open.
CREATE TABLE "clinical"."lapse_event" (
    "id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "version_id" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ NOT NULL,
    "local_date" DATE NOT NULL,
    "duration_minutes" INTEGER NOT NULL,
    "channel_key" TEXT NOT NULL,
    "trigger_key" TEXT NOT NULL,
    "action_channel_key" TEXT NOT NULL,
    "recorded_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "deletable_until" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "lapse_event_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lapse_event_duration_check" CHECK ("duration_minutes" >= 1 AND "duration_minutes" <= 1440)
);
CREATE INDEX "lapse_event_subject_local_date_idx"
    ON "clinical"."lapse_event" ("subject_id", "local_date");
