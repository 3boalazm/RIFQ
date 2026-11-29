import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { parse } from "yaml";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import {
  bootApp,
  client,
  createParticipant,
  grantRole,
  loginParticipant,
  resetDatabase,
  sql,
} from "./harness";
import { publishNewVersion, seedVersion, withPayload } from "./seed";
import { RateLimiter } from "../../src/auth/rate-limit";
import { CLOCK } from "../../src/common/clock";
import { localDate } from "../../src/insights/insight-rules";

/**
 * ARENA-010 — pattern insights and in-app reminders (contract 0.13.0-draft /insights block, D47),
 * against a real PostgreSQL in participants mode. Every response is validated against the frozen
 * contract's schemas, every read is proved to store nothing, and every threshold is checked at and
 * below its limit.
 *
 * The server's clock is a provider (`CLOCK`). The suite pins it so the numbers do not depend on the
 * hour the tests run in, and so the two Europe/London change days can actually be stood on: neither
 * DST day is within the last 28 days of most calendar days.
 */
let app: INestApplication;
let clockMs: number;

const spec = parse(
  readFileSync(path.resolve(__dirname, "../../../../contracts/openapi/masaha-v0.yaml"), "utf8"),
) as { components: { schemas: Record<string, unknown> } };
const ajv = new Ajv2020({ strict: false });
ajv.addSchema({ $id: "masaha", components: spec.components });
function conformsTo(schema: string, body: unknown): void {
  const validate = ajv.compile({ $ref: `masaha#/components/schemas/${schema}` });
  expect(validate(body), `${schema}: ${JSON.stringify(validate.errors)}`).toBe(true);
}

type Api = ReturnType<typeof client>;
type Person = { api: Api; accountId: string; subjectId: string };

const ZONE = "Asia/Riyadh";
const LONDON = "Europe/London";
const V0 = "assessment-v0";
/** 12:00 in Riyadh, 09:00 UTC: a weekday noon in the middle of nothing in particular. */
const NOON_MS = Date.parse("2026-11-28T12:00:00+03:00");

beforeAll(async () => {
  await resetDatabase();
  clockMs = NOON_MS;
  app = await bootApp(undefined, {
    env: { REVIEW_BUILD: "false" },
    overrides: [{ token: CLOCK, value: () => new Date(clockMs) }],
  });
}, 60_000);

afterAll(async () => {
  await app?.close();
});

beforeEach(async () => {
  clockMs = NOON_MS;
  app.get(RateLimiter).reset();
  await sql(`DELETE FROM clinical.check_in`);
  await sql(`DELETE FROM clinical.lapse_event`);
  await sql(`DELETE FROM clinical.tracking_settings`);
  await sql(`DELETE FROM clinical.subject_pathway`);
  await sql(`DELETE FROM identity.audit_log`);
  await sql(`DELETE FROM clinical.assessment_version WHERE id <> $1`, [V0]);
  await seedVersion();
});

async function acceptNotice(api: Api): Promise<void> {
  const current = await api.get("/api/consents/current");
  for (const consent of current.body) {
    const res = await api.post("/api/consents", {
      consentKey: consent.consentKey,
      textVersion: consent.textVersion,
      accepted: true,
    });
    expect(res.status).toBe(201);
  }
}

/** A participant with the notice accepted; `zone` set (with its start date) only when asked. */
async function participant(
  options: { notice?: boolean; zone?: string; startedOn?: string } = {},
): Promise<Person> {
  app.get(RateLimiter).reset();
  const account = await createParticipant();
  const api = await loginParticipant(app, account);
  if (options.notice !== false) await acceptNotice(api);
  if (options.zone) {
    await sql(
      `INSERT INTO clinical.tracking_settings (subject_id, time_zone, started_on, updated_at)
       VALUES ($1::uuid, $2, $3::date, now())`,
      [account.subjectId, options.zone, options.startedOn ?? "2026-11-01"],
    );
  }
  return { api, accountId: account.accountId, subjectId: account.subjectId };
}

/** Tracking started 01 November in `zone` unless told otherwise. */
const tracked = (options: { zone?: string; startedOn?: string } = {}) =>
  participant({
    ...options,
    zone: options.zone ?? ZONE,
    startedOn: options.startedOn ?? "2026-11-01",
  });

/**
 * Fixture inserts name their own ids (never a database default) and date the row exactly as a write
 * would: `local_date` is the event's date in the owner's tracking zone.
 */
async function checkInRow(
  subjectId: string,
  occurredAt: string,
  craving: number,
  triggerKeys: string[] = [],
  options: { zone?: string; versionId?: string } = {},
): Promise<void> {
  const instant = new Date(occurredAt);
  await sql(
    `INSERT INTO clinical.check_in (id, subject_id, version_id, occurred_at, local_date, craving, mood, trigger_keys)
     VALUES ($1::uuid, $2::uuid, $3, $4::timestamptz, $5::date, $6, 3, $7::text[])`,
    [
      randomUUID(),
      subjectId,
      options.versionId ?? V0,
      instant.toISOString(),
      localDate(instant, options.zone ?? ZONE),
      craving,
      triggerKeys,
    ],
  );
}

async function lapseRow(
  subjectId: string,
  occurredAt: string,
  triggerKey = "stress",
  options: { zone?: string; versionId?: string } = {},
): Promise<void> {
  const instant = new Date(occurredAt);
  await sql(
    `INSERT INTO clinical.lapse_event
       (id, subject_id, version_id, occurred_at, local_date, duration_minutes,
        channel_key, trigger_key, action_channel_key, recorded_at, deletable_until)
     VALUES ($1::uuid, $2::uuid, $3, $4::timestamptz, $5::date, 20, 'tube', $6, 'tube', now(), now() + interval '1 day')`,
    [
      randomUUID(),
      subjectId,
      options.versionId ?? V0,
      instant.toISOString(),
      localDate(instant, options.zone ?? ZONE),
      triggerKey,
    ],
  );
}

async function setSettings(
  person: Person,
  settings: { riskReminder: boolean; checkInReminder: boolean },
) {
  const res = await person.api.put("/api/participant/reminder-settings", settings);
  expect(res.status).toBe(200);
  return res;
}

const OPERATIONS: [
  string,
  (
    api: Api,
  ) => Promise<{ status: number; body: { code?: string }; headers: Record<string, unknown> }>,
][] = [
  ["getInsights", (api) => api.get("/api/insights")],
  ["listReminders", (api) => api.get("/api/reminders")],
  ["getReminderSettings", (api) => api.get("/api/participant/reminder-settings")],
  [
    "putReminderSettings",
    (api) =>
      api.put("/api/participant/reminder-settings", { riskReminder: true, checkInReminder: true }),
  ],
];

// ─────────────────────────────────────────────────────────────── gates and codes

describe("gates, in the contract's order, on all four operations (every response no-store)", () => {
  it.each(OPERATIONS)("%s: 401 without a session", async (_name, call) => {
    const res = await call(client(app));
    expect(res.status).toBe(401);
    expect(res.headers["cache-control"]).toBe("no-store");
    conformsTo("Problem", res.body);
  });

  it.each(OPERATIONS)(
    "%s: 403 PARTICIPANT_ONLY for staff, before the consent check",
    async (_name, call) => {
      const account = await createParticipant();
      await grantRole(account.accountId, "reviewer", ["review.comment"]);
      app.get(RateLimiter).reset();
      const res = await call(await loginParticipant(app, account));
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("PARTICIPANT_ONLY");
      expect(res.headers["cache-control"]).toBe("no-store");
    },
  );

  it.each(OPERATIONS)("%s: 403 EMAIL_VERIFICATION_REQUIRED for a guest", async (_name, call) => {
    app.get(RateLimiter).reset();
    const api = client(app);
    expect((await api.post("/api/auth/participant/guest", {})).status).toBe(201);
    await acceptNotice(api);
    const res = await call(api);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("EMAIL_VERIFICATION_REQUIRED");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it.each(OPERATIONS)("%s: 409 CONSENT_VERSION_STALE without the notice", async (_name, call) => {
    const person = await participant({ notice: false, zone: ZONE });
    const res = await call(person.api);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("CONSENT_VERSION_STALE");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("403 PERMISSION_DENIED (no-store) for the PUT without the CSRF header, storing nothing", async () => {
    const person = await tracked();
    const res = await person.api.postNoCsrf("/api/participant/reminder-settings", {
      riskReminder: true,
      checkInReminder: true,
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PERMISSION_DENIED");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect((await person.api.get("/api/participant/reminder-settings")).body).toEqual({
      riskReminder: false,
      checkInReminder: false,
    });
  });

  it("a referral stops the two reads (409 PATHWAY_REFERRAL_ACTIVE) and leaves both settings available", async () => {
    const person = await tracked();
    await sql(
      `INSERT INTO clinical.subject_pathway (subject_id, state, updated_at)
       VALUES ($1::uuid, 'REFERRAL_ACTIVE', now())`,
      [person.subjectId],
    );

    for (const [name, call] of OPERATIONS.slice(0, 2)) {
      const res = await call(person.api);
      expect(res.status, name).toBe(409);
      expect(res.body.code, name).toBe("PATHWAY_REFERRAL_ACTIVE");
      expect(res.headers["cache-control"], name).toBe("no-store");
      conformsTo("Problem", res.body);
    }

    // An account setting stays available during a referral (data-model §5), so both routes answer.
    const read = await person.api.get("/api/participant/reminder-settings");
    expect(read.status).toBe(200);
    conformsTo("ReminderSettings", read.body);
    expect(read.body).toEqual({ riskReminder: false, checkInReminder: false });

    const saved = await setSettings(person, { riskReminder: true, checkInReminder: false });
    conformsTo("ReminderSettings", saved.body);
    expect(saved.body).toEqual({ riskReminder: true, checkInReminder: false });
    // Still a referral: the settings changed, the reads stay closed.
    expect((await person.api.get("/api/insights")).status).toBe(409);
    expect((await person.api.get("/api/reminders")).status).toBe(409);
  });

  it("the settings answer before the tracking zone is set; the reads keep their empty shape", async () => {
    const person = await participant();

    const settings = await person.api.get("/api/participant/reminder-settings");
    expect(settings.status).toBe(200);
    expect(settings.headers["cache-control"]).toBe("no-store");
    conformsTo("ReminderSettings", settings.body);
    expect(settings.body).toEqual({ riskReminder: false, checkInReminder: false });

    const insights = await person.api.get("/api/insights");
    expect(insights.status).toBe(200);
    conformsTo("Insights", insights.body);
    expect(insights.body).toEqual({
      timeZone: null,
      today: null,
      windowDays: 0,
      riskEvents: 0,
      sufficient: false,
      peakHours: [],
      topTrigger: null,
      riskReminder: null,
    });

    const reminders = await person.api.get("/api/reminders");
    expect(reminders.status).toBe(200);
    conformsTo("ReminderList", reminders.body);
    expect(reminders.body).toEqual({ today: null, reminders: [] });

    // Both switches turn on with no zone in sight, and the reads stay empty (D47).
    const saved = await setSettings(person, { riskReminder: true, checkInReminder: true });
    conformsTo("ReminderSettings", saved.body);
    expect(saved.body).toEqual({ riskReminder: true, checkInReminder: true });
    expect((await person.api.get("/api/insights")).body.timeZone).toBeNull();
    expect((await person.api.get("/api/reminders")).body).toEqual({ today: null, reminders: [] });

    // Idempotent: the same body twice is the same row and the same answer.
    const again = await setSettings(person, { riskReminder: true, checkInReminder: true });
    expect(again.body).toEqual({ riskReminder: true, checkInReminder: true });
  });

  it("400 names the field, echoes no value and stores nothing", async () => {
    const person = await tracked();

    const fields = (body: { detail?: string; title?: string }) => String(body.detail ?? "");
    const missing = await person.api.put("/api/participant/reminder-settings", {});
    expect(missing.status).toBe(400);
    conformsTo("Problem", missing.body);
    expect(fields(missing.body)).toContain("/riskReminder");
    expect(fields(missing.body)).toContain("/checkInReminder");

    const wrongType = await person.api.put("/api/participant/reminder-settings", {
      riskReminder: "yes-please",
      checkInReminder: true,
    });
    expect(wrongType.status).toBe(400);
    expect(fields(wrongType.body)).toContain("/riskReminder");
    // A rejected value is never echoed back.
    expect(JSON.stringify(wrongType.body)).not.toContain("yes-please");
    expect(fields(wrongType.body)).not.toContain("/checkInReminder");

    const extra = await person.api.put("/api/participant/reminder-settings", {
      riskReminder: true,
      checkInReminder: true,
      reminderAt: "21:30",
    });
    expect(extra.status).toBe(400);
    // An unknown property NAME is submitted input too: reported as the root pointer, never echoed.
    expect(fields(extra.body)).toBe("invalid: /");
    expect(JSON.stringify(extra.body)).not.toContain("reminderAt");

    expect((await person.api.get("/api/participant/reminder-settings")).body).toEqual({
      riskReminder: false,
      checkInReminder: false,
    });
  });
});

// ─────────────────────────────────────────────────────────────── the numbers

describe("the reads: only the caller's own records, only what counts", () => {
  it("is two events below the limit and three at it, and counts craving 7 but not 6", async () => {
    const person = await tracked();
    await checkInRow(person.subjectId, "2026-11-27T20:10:00+03:00", 6, ["stress"]);
    await lapseRow(person.subjectId, "2026-11-27T20:20:00+03:00");
    await checkInRow(person.subjectId, "2026-11-27T21:10:00+03:00", 7);

    const two = await person.api.get("/api/insights");
    expect(two.status).toBe(200);
    expect(two.headers["cache-control"]).toBe("no-store");
    conformsTo("Insights", two.body);
    expect(two.body).toMatchObject({
      timeZone: ZONE,
      today: "2026-11-28",
      windowDays: 28,
      riskEvents: 2,
      sufficient: false,
      peakHours: [],
      riskReminder: null,
    });

    await checkInRow(person.subjectId, "2026-11-27T21:20:00+03:00", 8);
    const three = await person.api.get("/api/insights");
    conformsTo("Insights", three.body);
    expect(three.body.riskEvents).toBe(3);
    expect(three.body.sufficient).toBe(true);
  });

  it("is sufficient with no peak hour when three events fall in three different hours", async () => {
    const person = await tracked();
    await setSettings(person, { riskReminder: true, checkInReminder: false });
    await checkInRow(person.subjectId, "2026-11-26T18:10:00+03:00", 9);
    await checkInRow(person.subjectId, "2026-11-27T19:10:00+03:00", 9);
    await lapseRow(person.subjectId, "2026-11-27T20:10:00+03:00");

    const res = await person.api.get("/api/insights");
    conformsTo("Insights", res.body);
    expect(res.body).toMatchObject({
      riskEvents: 3,
      sufficient: true,
      peakHours: [],
      // No peak hour means no reminder, even with the setting on.
      riskReminder: null,
    });
    expect((await person.api.get("/api/reminders")).body.reminders).toEqual([]);
  });

  it("orders peak hours by events then by the earlier hour, and keeps three at most", async () => {
    const person = await tracked();
    for (const [hour, minute] of [
      [8, "10"],
      [8, "20"],
      [9, "10"],
      [9, "20"],
      [10, "10"],
      [10, "20"],
      [10, "30"],
      [10, "40"],
      [11, "10"],
      [11, "20"],
    ] as [number, string][]) {
      await checkInRow(
        person.subjectId,
        `2026-11-27T${String(hour).padStart(2, "0")}:${minute}:00+03:00`,
        9,
      );
    }
    const res = await person.api.get("/api/insights");
    conformsTo("Insights", res.body);
    expect(res.body.peakHours).toEqual([
      { hour: 10, events: 4 },
      { hour: 8, events: 2 },
      { hour: 9, events: 2 },
    ]);
    expect(res.body.riskEvents).toBe(10);
  });

  it("does not count a record 5 minutes ahead until its time has come", async () => {
    const person = await tracked();
    await checkInRow(person.subjectId, "2026-11-28T11:00:00+03:00", 9);
    await checkInRow(person.subjectId, "2026-11-28T11:10:00+03:00", 9);
    await checkInRow(person.subjectId, "2026-11-28T12:05:00+03:00", 10);

    const before = await person.api.get("/api/insights");
    expect(before.body.riskEvents).toBe(2);
    expect(before.body.sufficient).toBe(false);

    clockMs = Date.parse("2026-11-28T12:06:00+03:00");
    const after = await person.api.get("/api/insights");
    conformsTo("Insights", after.body);
    expect(after.body.riskEvents).toBe(3);
    expect(after.body.sufficient).toBe(true);
    expect(after.body.peakHours).toEqual([{ hour: 11, events: 2 }]);
  });

  it("ignores records outside the 28-day window and before the tracking start", async () => {
    const person = await tracked({ startedOn: "2026-11-10" });
    await checkInRow(person.subjectId, "2026-11-09T20:00:00+03:00", 9); // before startedOn
    await checkInRow(person.subjectId, "2026-10-31T20:00:00+03:00", 9); // outside 28 days
    await checkInRow(person.subjectId, "2026-11-10T20:00:00+03:00", 9); // first day

    const res = await person.api.get("/api/insights");
    conformsTo("Insights", res.body);
    expect(res.body.windowDays).toBe(19);
    expect(res.body.riskEvents).toBe(1);
  });

  it("counts nothing that belongs to another participant", async () => {
    const mine = await tracked();
    const other = await tracked();
    for (const hour of [18, 19, 20]) {
      await checkInRow(other.subjectId, `2026-11-27T${hour}:10:00+03:00`, 9);
    }
    const res = await mine.api.get("/api/insights");
    conformsTo("Insights", res.body);
    expect(res.body.riskEvents).toBe(0);
    expect(res.body.peakHours).toEqual([]);
    expect(res.body.topTrigger).toBeNull();
  });

  it("stores nothing: the reads leave every row count where it was", async () => {
    const person = await tracked();
    await checkInRow(person.subjectId, "2026-11-27T20:10:00+03:00", 9);
    await lapseRow(person.subjectId, "2026-11-27T20:20:00+03:00");
    const snapshot = async () =>
      (
        await sql(
          `SELECT (SELECT count(*)::int FROM clinical.check_in) AS check_ins,
                  (SELECT count(*)::int FROM clinical.lapse_event) AS lapses,
                  (SELECT count(*)::int FROM clinical.tracking_settings) AS settings,
                  (SELECT count(*)::int FROM identity.audit_log) AS audit`,
        )
      )[0];
    const before = await snapshot();
    for (let i = 0; i < 3; i += 1) {
      await person.api.get("/api/insights");
      await person.api.get("/api/reminders");
      await person.api.get("/api/participant/reminder-settings");
    }
    expect(await snapshot()).toEqual(before);
  });
});

describe("the top trigger: three mentions at least, ties by key, title from a version", () => {
  const threeNaming = async (subjectId: string, key: string, day: string) => {
    for (const minute of ["10", "20", "30"]) {
      await checkInRow(subjectId, `${day}T20:${minute}:00+03:00`, 2, [key]);
    }
  };

  it("is null at two mentions and carries the active version's title at three", async () => {
    const person = await tracked();
    await checkInRow(person.subjectId, "2026-11-27T20:10:00+03:00", 2, ["stress"]);
    await checkInRow(person.subjectId, "2026-11-27T20:20:00+03:00", 2, ["stress"]);

    const two = await person.api.get("/api/insights");
    conformsTo("Insights", two.body);
    expect(two.body.topTrigger).toBeNull();

    await checkInRow(person.subjectId, "2026-11-27T20:30:00+03:00", 2, ["stress"]);
    const three = await person.api.get("/api/insights");
    conformsTo("Insights", three.body);
    expect(three.body.topTrigger).toEqual({
      key: "stress",
      title: "ضغط العمل أو الدراسة",
      mentions: 3,
    });
  });

  it("picks the earlier key on a tie, and counts a lapse's own trigger", async () => {
    const person = await tracked();
    await threeNaming(person.subjectId, "stress", "2026-11-27");
    await threeNaming(person.subjectId, "bored", "2026-11-26");
    await lapseRow(person.subjectId, "2026-11-25T20:00:00+03:00", "habit");

    const res = await person.api.get("/api/insights");
    conformsTo("Insights", res.body);
    expect(res.body.topTrigger).toEqual({
      key: "bored",
      title: "الملل ووقت الفراغ",
      mentions: 3,
    });
  });

  it("takes the title from the newest published version that still names the key", async () => {
    const person = await tracked();
    await threeNaming(person.subjectId, "stress", "2026-11-27");

    // A new version renames the trigger: the ACTIVE version's title wins on the next read.
    await publishNewVersion(
      "assessment-v2-retitled",
      withPayload((payload) => {
        (payload.triggers as { key: string; title: string }[]).find(
          (trigger) => trigger.key === "stress",
        )!.title = "عنوان جديد";
      }),
    );
    const renamed = await person.api.get("/api/insights");
    conformsTo("Insights", renamed.body);
    expect(renamed.body.topTrigger).toEqual({
      key: "stress",
      title: "عنوان جديد",
      mentions: 3,
    });
  });

  it("falls back to the newest record that named a trigger the active version dropped", async () => {
    const person = await tracked();
    await threeNaming(person.subjectId, "stress", "2026-11-27");

    // The active version no longer carries `stress` at all; the records still do (they are keys of
    // the version they were written against, which is immutable).
    await publishNewVersion(
      "assessment-v3-without-stress",
      withPayload((payload) => {
        payload.triggers = (payload.triggers as { key: string; title: string }[]).filter(
          (trigger) => trigger.key !== "stress",
        );
      }),
    );

    const res = await person.api.get("/api/insights");
    conformsTo("Insights", res.body);
    expect(res.body.topTrigger).toEqual({
      key: "stress",
      title: "ضغط العمل أو الدراسة",
      mentions: 3,
    });
  });
});

// ─────────────────────────────────────────────────────────────── reminders due now

describe("reminders due now: wall-clock windows in the tracking zone", () => {
  it("wraps a peak hour 0 across midnight: 23:30 → 01:00", async () => {
    const person = await tracked();
    await setSettings(person, { riskReminder: true, checkInReminder: false });
    await checkInRow(person.subjectId, "2026-11-27T00:10:00+03:00", 9);
    await checkInRow(person.subjectId, "2026-11-27T00:20:00+03:00", 9);
    await checkInRow(person.subjectId, "2026-11-26T09:00:00+03:00", 9);

    clockMs = Date.parse("2026-11-27T23:40:00+03:00");
    const insights = await person.api.get("/api/insights");
    conformsTo("Insights", insights.body);
    expect(insights.body.peakHours).toEqual([{ hour: 0, events: 2 }]);
    expect(insights.body.riskReminder).toBe("23:30");

    const due = await person.api.get("/api/reminders");
    conformsTo("ReminderList", due.body);
    expect(due.body).toEqual({
      today: "2026-11-27",
      reminders: [{ kind: "riskWindow", from: "23:30", until: "01:00" }],
    });

    // 23:00 is before the window; 01:30 is after it.
    clockMs = Date.parse("2026-11-27T23:00:00+03:00");
    expect((await person.api.get("/api/reminders")).body.reminders).toEqual([]);
    clockMs = Date.parse("2026-11-27T01:30:00+03:00");
    expect((await person.api.get("/api/reminders")).body.reminders).toEqual([]);
  });

  it("ends a peak hour 23 window at midnight: 22:30 → 00:00", async () => {
    const person = await tracked();
    await setSettings(person, { riskReminder: true, checkInReminder: false });
    await checkInRow(person.subjectId, "2026-11-27T23:10:00+03:00", 9);
    await checkInRow(person.subjectId, "2026-11-27T23:20:00+03:00", 9);
    // A third risk event at another hour: sufficiency needs riskEvents >= 3.
    await checkInRow(person.subjectId, "2026-11-26T09:00:00+03:00", 9);

    clockMs = Date.parse("2026-11-27T23:50:00+03:00");
    const insights = await person.api.get("/api/insights");
    expect(insights.body.peakHours).toEqual([{ hour: 23, events: 2 }]);
    expect(insights.body.riskReminder).toBe("22:30");
    expect((await person.api.get("/api/reminders")).body.reminders).toEqual([
      { kind: "riskWindow", from: "22:30", until: "00:00" },
    ]);

    clockMs = Date.parse("2026-11-27T22:00:00+03:00");
    expect((await person.api.get("/api/reminders")).body.reminders).toEqual([]);
  });

  it("says nothing while the settings are off, with the same records", async () => {
    const person = await tracked();
    await checkInRow(person.subjectId, "2026-11-27T23:10:00+03:00", 9);
    await checkInRow(person.subjectId, "2026-11-27T23:20:00+03:00", 9);
    // A third risk event at another hour: sufficiency needs riskEvents >= 3.
    await checkInRow(person.subjectId, "2026-11-26T09:00:00+03:00", 9);
    clockMs = Date.parse("2026-11-27T23:50:00+03:00");

    const off = await person.api.get("/api/insights");
    conformsTo("Insights", off.body);
    expect(off.body.peakHours).toEqual([{ hour: 23, events: 2 }]);
    expect(off.body.riskReminder).toBeNull();
    expect((await person.api.get("/api/reminders")).body).toEqual({
      today: "2026-11-27",
      reminders: [],
    });
  });

  it("adds the daily check-in reminder from 18:00 until midnight has no check-in", async () => {
    const person = await tracked();
    await setSettings(person, { riskReminder: false, checkInReminder: true });

    clockMs = Date.parse("2026-11-28T17:59:00+03:00");
    expect((await person.api.get("/api/reminders")).body.reminders).toEqual([]);

    clockMs = Date.parse("2026-11-28T18:00:00+03:00");
    const due = await person.api.get("/api/reminders");
    conformsTo("ReminderList", due.body);
    expect(due.body).toEqual({
      today: "2026-11-28",
      reminders: [{ kind: "checkInDue", from: "18:00", until: "00:00" }],
    });

    // Today's own check-in (recorded earlier, not in the future) ends it.
    await checkInRow(person.subjectId, "2026-11-28T12:00:00+03:00", 4);
    expect((await person.api.get("/api/reminders")).body.reminders).toEqual([]);
  });

  it("does not count a check-in recorded 5 minutes ahead as today's check-in yet", async () => {
    const person = await tracked();
    await setSettings(person, { riskReminder: false, checkInReminder: true });
    clockMs = Date.parse("2026-11-28T20:00:00+03:00");
    await checkInRow(person.subjectId, "2026-11-28T20:05:00+03:00", 4);

    expect((await person.api.get("/api/reminders")).body.reminders).toEqual([
      { kind: "checkInDue", from: "18:00", until: "00:00" },
    ]);
    clockMs = Date.parse("2026-11-28T20:06:00+03:00");
    expect((await person.api.get("/api/reminders")).body.reminders).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────── DST

describe("DST in Europe/London: the wall clock decides on both change days", () => {
  it("spring forward (2026-03-29): the skipped hour has no events, and a window starting there is due from the first existing minute", async () => {
    const person = await tracked({ zone: LONDON, startedOn: "2026-03-01" });
    await setSettings(person, { riskReminder: true, checkInReminder: false });
    // Hour 2 holds two events; the 29th's 02:30 BST is still ahead of the evaluated moment.
    await checkInRow(person.subjectId, "2026-03-27T02:10:00+00:00", 9, [], { zone: LONDON });
    await checkInRow(person.subjectId, "2026-03-27T02:20:00+00:00", 9, [], { zone: LONDON });
    await checkInRow(person.subjectId, "2026-03-26T09:00:00+00:00", 9, [], { zone: LONDON });
    await checkInRow(person.subjectId, "2026-03-29T00:30:00+00:00", 9, [], { zone: LONDON });
    await checkInRow(person.subjectId, "2026-03-29T02:30:00+01:00", 9, [], { zone: LONDON });

    // 00:59 GMT: still the previous wall-clock minute, before the window.
    clockMs = Date.parse("2026-03-29T00:59:00+00:00");
    const before = await person.api.get("/api/reminders");
    conformsTo("ReminderList", before.body);
    expect(before.body).toEqual({ today: "2026-03-29", reminders: [] });

    // 01:00 GMT does not exist on the wall clock: the next minute that does is 02:00 BST, and the
    // reminder (01:30, 30 minutes before the 02:00 peak) is due from there.
    clockMs = Date.parse("2026-03-29T02:05:00+01:00");
    const insights = await person.api.get("/api/insights");
    conformsTo("Insights", insights.body);
    expect(insights.body).toMatchObject({ today: "2026-03-29", riskEvents: 4, sufficient: true });
    expect(insights.body.peakHours).toEqual([{ hour: 2, events: 2 }]);
    expect(insights.body.riskReminder).toBe("01:30");

    const due = await person.api.get("/api/reminders");
    conformsTo("ReminderList", due.body);
    expect(due.body).toEqual({
      today: "2026-03-29",
      reminders: [{ kind: "riskWindow", from: "01:30", until: "03:00" }],
    });
  });

  it("fall back (2026-10-25): both occurrences of the repeated hour are one hour, and the reminder is due in both", async () => {
    const person = await tracked({ zone: LONDON, startedOn: "2026-10-01" });
    await setSettings(person, { riskReminder: true, checkInReminder: false });
    // 01:10 BST (00:10 UTC) and 01:30 GMT (01:30 UTC) are the same wall-clock hour, twice.
    await checkInRow(person.subjectId, "2026-10-25T01:10:00+01:00", 9, [], { zone: LONDON });
    await checkInRow(person.subjectId, "2026-10-25T01:30:00+00:00", 9, [], { zone: LONDON });
    await checkInRow(person.subjectId, "2026-10-23T09:00:00+01:00", 9, [], { zone: LONDON });

    clockMs = Date.parse("2026-10-25T12:00:00+00:00");
    const insights = await person.api.get("/api/insights");
    conformsTo("Insights", insights.body);
    expect(insights.body.riskEvents).toBe(3);
    expect(insights.body.peakHours).toEqual([{ hour: 1, events: 2 }]);
    expect(insights.body.riskReminder).toBe("00:30");

    // A separate pair of hour-1 events on an ordinary day, so the peak stands whichever pass of the
    // repeated hour is being evaluated; the window is the same wall-clock window in both.
    const other = await tracked({ zone: LONDON, startedOn: "2026-10-01" });
    await setSettings(other, { riskReminder: true, checkInReminder: false });
    await checkInRow(other.subjectId, "2026-10-23T01:10:00+01:00", 9, [], { zone: LONDON });
    await checkInRow(other.subjectId, "2026-10-23T01:30:00+01:00", 9, [], { zone: LONDON });
    await checkInRow(other.subjectId, "2026-10-22T09:00:00+01:00", 9, [], { zone: LONDON });

    // First occurrence: 01:10 BST.
    clockMs = Date.parse("2026-10-25T01:10:00+01:00");
    expect((await other.api.get("/api/reminders")).body.reminders).toEqual([
      { kind: "riskWindow", from: "00:30", until: "02:00" },
    ]);
    // Second occurrence: 01:10 GMT.
    clockMs = Date.parse("2026-10-25T01:10:00+00:00");
    expect((await other.api.get("/api/reminders")).body.reminders).toEqual([
      { kind: "riskWindow", from: "00:30", until: "02:00" },
    ]);
    // And the window's exclusive end is 02:00 GMT.
    clockMs = Date.parse("2026-10-25T02:00:00+00:00");
    expect((await other.api.get("/api/reminders")).body.reminders).toEqual([]);
  });
});
