import { readFileSync } from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { Client } from "pg";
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
  TEST_DATABASE_URL,
} from "./harness";
import { seedVersion, withPayload } from "./seed";
import { contentHash } from "../../src/versions/seed-payload";
import { localDate } from "../../src/tracking/tracking.service";
import { RateLimiter } from "../../src/auth/rate-limit";

/**
 * ARENA-007 — daily tracking, lapses and the dual streak (contract 0.10.0-draft /tracking, D5, D40),
 * against a real PostgreSQL in participants mode. Every response is validated against the frozen
 * contract's schemas.
 */
let app: INestApplication;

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
const ZONE = "Asia/Riyadh";
const V0 = "assessment-v0";
const SECRET_LOOKING = "https-evil.example.com-watch";
const HOUR = 3_600_000;

beforeAll(async () => {
  await resetDatabase();
  app = await bootApp(undefined, { env: { REVIEW_BUILD: "false" } });
}, 60_000);

afterAll(async () => {
  await app?.close();
});

beforeEach(async () => {
  await sql(`DELETE FROM clinical.check_in`);
  await sql(`DELETE FROM clinical.lapse_event`);
  await sql(`DELETE FROM clinical.tracking_settings`);
  await sql(`DELETE FROM identity.audit_log WHERE action = 'tracking.lapse.deleted'`);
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

async function participant(options: { notice?: boolean } = {}): Promise<{ api: Api; accountId: string; subjectId: string }> {
  app.get(RateLimiter).reset();
  const account = await createParticipant();
  const api = await loginParticipant(app, account);
  if (options.notice !== false) await acceptNotice(api);
  return { api, accountId: account.accountId, subjectId: account.subjectId };
}

/** A participant whose tracking started `daysAgo` local days ago in ZONE (set directly: the API fixes startedOn = today). */
async function tracking(daysAgo = 6): Promise<{ api: Api; accountId: string; subjectId: string }> {
  const person = await participant();
  const started = localDate(new Date(Date.now() - daysAgo * 24 * HOUR), ZONE);
  await sql(
    `INSERT INTO clinical.tracking_settings (subject_id, time_zone, started_on, updated_at) VALUES ($1::uuid, $2, $3::date, now())`,
    [person.subjectId, ZONE, started],
  );
  return person;
}

const iso = (ms: number) => new Date(ms).toISOString();
const checkIn = (over: Record<string, unknown> = {}) => ({
  versionId: V0,
  occurredAt: iso(Date.now() - 60_000),
  craving: 4,
  mood: 3,
  triggerKeys: ["stress", "lonely"],
  ...over,
});
const lapse = (over: Record<string, unknown> = {}) => ({
  versionId: V0,
  occurredAt: iso(Date.now() - 60_000),
  durationMinutes: 20,
  channelKey: "tube",
  triggerKey: "stress",
  actionChannelKey: "tube",
  ...over,
});
const count = async (table: string) =>
  Number((await sql(`SELECT count(*)::int AS n FROM clinical.${table}`))[0]?.n);

/** The publish step exactly as LifecycleService.publish does it: exclusive 714004, retire, publish. */
async function publishInto(db: Client, id: string): Promise<void> {
  const payload = withPayload((p) => {
    (p.triggers as { key: string; title: string }[])[0]!.title = "عنوان جديد";
  });
  await db.query(`SELECT pg_advisory_xact_lock(714004)`);
  await db.query(`UPDATE clinical.assessment_version SET status = 'retired', retired_at = now() WHERE status = 'published'`);
  await db.query(
    `INSERT INTO clinical.assessment_version (id, status, content_hash, payload, published_at) VALUES ($1, 'published', $2, $3::jsonb, now())`,
    [id, contentHash(payload), JSON.stringify(payload)],
  );
}

async function waitingOnAdvisoryLock(): Promise<boolean> {
  const rows = await sql(
    `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = 714004 AND NOT granted`,
  );
  return Number(rows[0]?.n) > 0;
}

async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

// ─────────────────────────────────────────────────────────────── gates

const OPERATIONS: [string, (api: Api) => Promise<{ status: number; body: { code?: string }; headers: Record<string, unknown> }>][] = [
  ["getTrackingOptions", (api) => api.get("/api/tracking/options")],
  ["getTrackingSettings", (api) => api.get("/api/tracking/settings")],
  ["putTrackingSettings", (api) => api.put("/api/tracking/settings", { timeZone: ZONE })],
  ["listCheckIns", (api) => api.get("/api/tracking/check-ins?from=2026-01-01&to=2026-01-31")],
  ["recordCheckIn", (api) => api.post("/api/tracking/check-ins", checkIn())],
  ["listLapses", (api) => api.get("/api/tracking/lapses?from=2026-01-01&to=2026-01-31")],
  ["recordLapse", (api) => api.post("/api/tracking/lapses", lapse())],
  ["deleteLapse", (api) => api.del("/api/tracking/lapses/11111111-1111-4111-8111-111111111111")],
  ["getStreakSummary", (api) => api.get("/api/tracking/streak")],
];

describe("gates, in the contract's order, on all nine operations (every response no-store)", () => {
  it.each(OPERATIONS)("%s: 401 without a session", async (_name, call) => {
    const res = await call(client(app));
    expect(res.status).toBe(401);
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it.each(OPERATIONS)("%s: 403 PARTICIPANT_ONLY for a staff account, before the consent check", async (_name, call) => {
    app.get(RateLimiter).reset();
    const account = await createParticipant();
    await grantRole(account.accountId, "reviewer", ["review.comment"]);
    const res = await call(await loginParticipant(app, account));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PARTICIPANT_ONLY");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it.each(OPERATIONS)("%s: 403 EMAIL_VERIFICATION_REQUIRED for a guest, before the consent check", async (_name, call) => {
    app.get(RateLimiter).reset();
    const api = client(app);
    expect((await api.post("/api/auth/participant/guest", {})).status).toBe(201);
    const res = await call(api);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("EMAIL_VERIFICATION_REQUIRED");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it.each(OPERATIONS)("%s: 409 CONSENT_VERSION_STALE without the privacy notice", async (_name, call) => {
    const { api } = await participant({ notice: false });
    const res = await call(api);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("CONSENT_VERSION_STALE");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("403 PERMISSION_DENIED (no-store) for a mutation without the CSRF header", async () => {
    const { api } = await tracking();
    const res = await api.postNoCsrf("/api/tracking/check-ins", checkIn());
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PERMISSION_DENIED");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(await count("check_in")).toBe(0);
  });

  it("403 PARTICIPANT_SURFACE_DISABLED on every operation in a review build", async () => {
    const review = await bootApp(undefined, { env: { REVIEW_BUILD: "true" } });
    try {
      const account = await createParticipant();
      const api = await loginParticipant(review, account);
      for (const [, call] of OPERATIONS) {
        const res = await call(api);
        expect(res.status).toBe(403);
        expect(res.body.code).toBe("PARTICIPANT_SURFACE_DISABLED");
        expect(res.headers["cache-control"]).toBe("no-store");
      }
    } finally {
      await review.close();
      process.env.REVIEW_BUILD = "false";
    }
  });
});

// ─────────────────────────────────────────────────────────────── options and settings

describe("options and settings", () => {
  it("options come verbatim from the published version", async () => {
    const { api } = await participant();
    const res = await api.get("/api/tracking/options");
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    conformsTo("TrackingOptions", res.body);
    const seed = withPayload(() => undefined) as { triggers: { key: string; title: string }[]; channels: { key: string; title: string; counterAction: string }[] };
    expect(res.body.versionId).toBe(V0);
    expect(res.body.triggers).toEqual(seed.triggers.map(({ key, title }) => ({ key, title })));
    expect(res.body.channels).toEqual(seed.channels.map(({ key, title, counterAction }) => ({ key, title, counterAction })));
  });

  it("settings are null before the first put; the zone is set once, startedOn = today there", async () => {
    const { api } = await participant();
    const before = await api.get("/api/tracking/settings");
    expect(before.body).toEqual({ timeZone: null, startedOn: null });
    conformsTo("TrackingSettings", before.body);

    const first = await api.put("/api/tracking/settings", { timeZone: ZONE });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ timeZone: ZONE, startedOn: localDate(new Date(), ZONE) });

    const again = await api.put("/api/tracking/settings", { timeZone: ZONE });
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);

    const other = await api.put("/api/tracking/settings", { timeZone: "Africa/Cairo" });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe("TIME_ZONE_LOCKED");
    conformsTo("TimeZoneLockedProblem", other.body);
    expect((await api.get("/api/tracking/settings")).body).toEqual(first.body);
  });

  it("concurrent first puts with different zones: one wins, the other is TIME_ZONE_LOCKED", async () => {
    const { api } = await participant();
    const [a, b] = await Promise.all([
      api.put("/api/tracking/settings", { timeZone: ZONE }),
      api.put("/api/tracking/settings", { timeZone: "Europe/London" }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await count("tracking_settings")).toBe(1);
  });

  it.each(["Mars/Olympus", "+03:00", "UTC+3", "../etc", ""])("422 TIME_ZONE_INVALID / 400 for %j, nothing stored", async (zone) => {
    const { api } = await participant();
    const res = await api.put("/api/tracking/settings", { timeZone: zone });
    expect([400, 422]).toContain(res.status);
    if (res.status === 422) expect(res.body.code).toBe("TIME_ZONE_INVALID");
    expect(JSON.stringify(res.body)).not.toContain(zone || "\u0000");
    expect(await count("tracking_settings")).toBe(0);
  });

  it("reads before the zone is set answer empty lists and a zero streak; writes are TIME_ZONE_REQUIRED", async () => {
    const { api } = await participant();
    expect((await api.get("/api/tracking/check-ins?from=2026-01-01&to=2026-01-31")).body).toEqual({ checkIns: [] });
    expect((await api.get("/api/tracking/lapses?from=2026-01-01&to=2026-01-31")).body).toEqual({ lapses: [] });
    const streak = await api.get("/api/tracking/streak");
    expect(streak.body).toEqual({ timeZone: null, startedOn: null, today: null, currentStreakDays: 0, longestStreakDays: 0, totalCleanDays: 0 });
    conformsTo("StreakSummary", streak.body);
    for (const res of [await api.post("/api/tracking/check-ins", checkIn()), await api.post("/api/tracking/lapses", lapse())]) {
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("TIME_ZONE_REQUIRED");
      conformsTo("TimeZoneRequiredProblem", res.body);
    }
    expect(await count("check_in")).toBe(0);
    expect(await count("lapse_event")).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────── check-ins

describe("check-ins", () => {
  it("records a check-in and lists it with titles from its own version", async () => {
    const { api } = await tracking();
    const res = await api.post("/api/tracking/check-ins", checkIn());
    expect(res.status).toBe(201);
    expect(res.headers["cache-control"]).toBe("no-store");
    conformsTo("CheckIn", res.body);
    expect(res.body.triggers.map((t: { key: string }) => t.key)).toEqual(["stress", "lonely"]);
    expect(res.body.triggers[0].title).toBe("ضغط العمل أو الدراسة");

    const today = localDate(new Date(), ZONE);
    const list = await api.get(`/api/tracking/check-ins?from=${today}&to=${today}`);
    conformsTo("CheckInList", list.body);
    expect(list.body.checkIns).toEqual([res.body]);
  });

  it("an empty trigger list is allowed", async () => {
    const { api } = await tracking();
    expect((await api.post("/api/tracking/check-ins", checkIn({ triggerKeys: [] }))).status).toBe(201);
  });

  it("422 TRACKING_KEY_INVALID names the fields, never the values, and stores nothing", async () => {
    const { api } = await tracking();
    const res = await api.post("/api/tracking/check-ins", checkIn({ triggerKeys: ["stress", SECRET_LOOKING, "Not A Key"] }));
    expect(res.status).toBe(422);
    conformsTo("TrackingKeyInvalidProblem", res.body);
    expect(res.body.fields).toEqual(["/triggerKeys/1", "/triggerKeys/2"]);
    expect(JSON.stringify(res.body)).not.toContain(SECRET_LOOKING);
    expect(JSON.stringify(res.body)).not.toContain("Not A Key");
    expect(await count("check_in")).toBe(0);
  });

  it.each([
    ["an impossible date", { occurredAt: "2026-02-30T10:00:00Z" }],
    ["no seconds", { occurredAt: "2026-11-27T10:00Z" }],
    ["no offset", { occurredAt: "2026-11-27T10:00:00" }],
    ["hour 24", { occurredAt: "2026-11-27T24:00:00Z" }],
    ["offset out of range", { occurredAt: "2026-11-27T10:00:00+24:00" }],
    ["craving", { craving: 11 }],
    ["mood", { mood: 0 }],
    ["duplicate keys", { triggerKeys: ["stress", "stress"] }],
    ["eight keys", { triggerKeys: ["a", "b", "c", "d", "e", "f", "g", "h"] }],
    ["free text", { note: SECRET_LOOKING }],
  ])("400 for a schema violation (%s), value never echoed, nothing stored", async (_what, over) => {
    const { api } = await tracking();
    const res = await api.post("/api/tracking/check-ins", checkIn(over));
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain(SECRET_LOOKING);
    expect(await count("check_in")).toBe(0);
  });

  it.each([
    ["more than 7 days back", () => iso(Date.now() - 7 * 24 * HOUR - 60_000)],
    ["more than 5 minutes ahead", () => iso(Date.now() + 6 * 60_000)],
    ["before startedOn", () => iso(Date.now() - 6 * 24 * HOUR)],
  ])("422 OCCURRED_AT_OUT_OF_RANGE when %s", async (_what, at) => {
    const { api } = await tracking(2);
    const res = await api.post("/api/tracking/check-ins", checkIn({ occurredAt: at() }));
    expect(res.status).toBe(422);
    conformsTo("OccurredAtOutOfRangeProblem", res.body);
    expect(await count("check_in")).toBe(0);
  });

  it("409 TRACKING_OPTIONS_STALE for a version that is not the published one", async () => {
    const { api } = await tracking();
    const res = await api.post("/api/tracking/check-ins", checkIn({ versionId: "assessment-v-old" }));
    expect(res.status).toBe(409);
    conformsTo("TrackingOptionsStaleProblem", res.body);
    expect(res.body.currentVersionId).toBe(V0);
    expect(await count("check_in")).toBe(0);
  });

  it("422 RANGE_INVALID for a reversed, too long or malformed range", async () => {
    const { api } = await tracking();
    for (const q of ["from=2026-02-01&to=2026-01-01", "from=2026-01-01&to=2026-04-03", "from=2026-02-30&to=2026-03-01", "from=2026-13-01&to=2026-13-02", "from=2026-00-10&to=2026-01-01", "from=x&to=y", ""]) {
      const res = await api.get(`/api/tracking/check-ins?${q}`);
      expect(res.status, q).toBe(422);
      expect(res.body.code).toBe("RANGE_INVALID");
    }
    expect((await api.get("/api/tracking/check-ins?from=2026-01-01&to=2026-04-02")).status).toBe(200);
  });

  it("another participant never sees the caller's records", async () => {
    const owner = await tracking();
    await owner.api.post("/api/tracking/check-ins", checkIn());
    const other = await tracking();
    const today = localDate(new Date(), ZONE);
    expect((await other.api.get(`/api/tracking/check-ins?from=${today}&to=${today}`)).body.checkIns).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────── lapses and the streak

describe("lapses and the dual streak", () => {
  it("records a lapse with the ONE action = the channel's counterAction verbatim, and the streak", async () => {
    const { api } = await tracking(6);
    const res = await api.post("/api/tracking/lapses", lapse({ actionChannelKey: "tube" }));
    expect(res.status).toBe(201);
    conformsTo("LapseRecorded", res.body);
    const seed = withPayload(() => undefined) as { channels: { key: string; title: string; counterAction: string }[] };
    const tube = seed.channels.find((c) => c.key === "tube")!;
    expect(res.body.lapse.action).toEqual({ key: "tube", title: tube.title, counterAction: tube.counterAction });
    expect(Date.parse(res.body.lapse.deletableUntil) - Date.parse(res.body.lapse.recordedAt)).toBe(24 * HOUR);
    expect(res.body.streak.totalCleanDays + 1).toBe(7);
  });

  it("422 names the lapse key fields only", async () => {
    const { api } = await tracking();
    const res = await api.post("/api/tracking/lapses", lapse({ channelKey: SECRET_LOOKING, actionChannelKey: "nope" }));
    expect(res.status).toBe(422);
    conformsTo("TrackingKeyInvalidProblem", res.body);
    expect(res.body.fields).toEqual(["/channelKey", "/actionChannelKey"]);
    expect(JSON.stringify(res.body)).not.toContain(SECRET_LOOKING);
    expect(await count("lapse_event")).toBe(0);
  });

  it("lapses just before and just after local midnight fall on two dates", async () => {
    const { api } = await tracking(6);
    const today = localDate(new Date(), ZONE);
    const midnight = Date.parse(`${today}T00:00:00+03:00`); // Asia/Riyadh has no DST
    await api.post("/api/tracking/lapses", lapse({ occurredAt: iso(midnight - 60_000) }));
    const after = await api.post("/api/tracking/lapses", lapse({ occurredAt: iso(Math.min(midnight + 60_000, Date.now())) }));
    expect(after.status).toBe(201);
    const lapses = (await api.get(`/api/tracking/lapses?from=${localDate(new Date(midnight - HOUR), ZONE)}&to=${today}`)).body.lapses;
    expect(lapses.map((l: { localDate: string }) => l.localDate)).toEqual([today, localDate(new Date(midnight - HOUR), ZONE)]);
    const streak = (await api.get("/api/tracking/streak")).body;
    expect(streak).toMatchObject({ today, currentStreakDays: 0, longestStreakDays: 5, totalCleanDays: 5 });
  });

  it("a lapse on startedOn and none since: current = longest = total = days since", async () => {
    const { api } = await tracking(3);
    const startedOn = localDate(new Date(Date.now() - 3 * 24 * HOUR), ZONE);
    const startMidnight = Date.parse(`${startedOn}T00:00:00+03:00`);
    expect((await api.post("/api/tracking/lapses", lapse({ occurredAt: iso(startMidnight + 60_000) }))).status).toBe(201);
    const streak = (await api.get("/api/tracking/streak")).body;
    conformsTo("StreakSummary", streak);
    expect(streak).toMatchObject({ startedOn, currentStreakDays: 3, longestStreakDays: 3, totalCleanDays: 3 });
  });

  it("23- and 25-hour DST days (Europe/London) count once each", async () => {
    // Writes are limited to the last 7 days, so the history is placed directly; the counters read
    // it exactly as they read API-written rows.
    const person = await participant();
    await sql(
      `INSERT INTO clinical.tracking_settings (subject_id, time_zone, started_on, updated_at) VALUES ($1::uuid, 'Europe/London', '2026-03-28', now())`,
      [person.subjectId],
    );
    // 2026-03-29 has 23 hours there, 2026-10-25 has 25. A lapse at 00:30 local on each.
    const instants = ["2026-03-29T00:30:00Z", "2026-10-24T23:30:00Z"];
    expect(instants.map((t) => localDate(new Date(t), "Europe/London"))).toEqual(["2026-03-29", "2026-10-25"]);
    for (const at of instants) {
      await sql(
        `INSERT INTO clinical.lapse_event (id, subject_id, version_id, occurred_at, local_date, duration_minutes, channel_key, trigger_key, action_channel_key, recorded_at, deletable_until)
         VALUES (gen_random_uuid(), $1::uuid, $2, $3::timestamptz, $4::date, 10, 'tube', 'stress', 'tube', $3::timestamptz, $3::timestamptz + interval '24 hours')`,
        [person.subjectId, V0, at, localDate(new Date(at), "Europe/London")],
      );
    }
    const today = localDate(new Date(), "Europe/London");
    const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;
    const total = days("2026-03-28", today);
    const streak = (await person.api.get("/api/tracking/streak")).body;
    expect(streak).toEqual({
      timeZone: "Europe/London",
      startedOn: "2026-03-28",
      today,
      currentStreakDays: days("2026-10-26", today),
      longestStreakDays: Math.max(1, days("2026-03-30", "2026-10-24"), days("2026-10-26", today)),
      totalCleanDays: total - 2,
    });
    // The two DST days are one row each in the list too.
    const list = (await person.api.get("/api/tracking/lapses?from=2026-03-28&to=2026-03-30")).body.lapses;
    expect(list.map((l: { localDate: string }) => l.localDate)).toEqual(["2026-03-29"]);
  });

  it("delete within 24 h: 200 with the recomputed streak and exactly one audit row (no content)", async () => {
    const { api, accountId } = await tracking(2);
    const recorded = (await api.post("/api/tracking/lapses", lapse())).body;
    expect(recorded.streak.currentStreakDays).toBe(0);
    const res = await api.del(`/api/tracking/lapses/${recorded.lapse.lapseId}`);
    expect(res.status).toBe(200);
    conformsTo("StreakSummary", res.body);
    expect(res.body.currentStreakDays).toBe(3);
    const audit = await sql(`SELECT account_id, target, metadata FROM identity.audit_log WHERE action = 'tracking.lapse.deleted'`);
    expect(audit).toEqual([{ account_id: accountId, target: recorded.lapse.lapseId, metadata: null }]);
  });

  it("409 LAPSE_LOCKED at or after deletableUntil; nothing deleted, no audit row", async () => {
    const { api } = await tracking(2);
    const recorded = (await api.post("/api/tracking/lapses", lapse())).body;
    await sql(`UPDATE clinical.lapse_event SET deletable_until = now() WHERE id = $1::uuid`, [recorded.lapse.lapseId]);
    const res = await api.del(`/api/tracking/lapses/${recorded.lapse.lapseId}`);
    expect(res.status).toBe(409);
    conformsTo("LapseLockedProblem", res.body);
    expect(await count("lapse_event")).toBe(1);
    expect(await sql(`SELECT 1 FROM identity.audit_log WHERE action = 'tracking.lapse.deleted'`)).toEqual([]);
  });

  it("404 for another account's lapse, an unknown id and a malformed id", async () => {
    const owner = await tracking();
    const id = (await owner.api.post("/api/tracking/lapses", lapse())).body.lapse.lapseId;
    const other = await tracking();
    for (const target of [id, "11111111-1111-4111-8111-111111111111", "not-a-uuid"]) {
      expect((await other.api.del(`/api/tracking/lapses/${target}`)).status).toBe(404);
    }
    expect(await count("lapse_event")).toBe(1);
  });

  it("concurrent deletes: one 200, one 404, one audit row", async () => {
    const { api } = await tracking();
    const id = (await api.post("/api/tracking/lapses", lapse())).body.lapse.lapseId;
    const results = await Promise.all([api.del(`/api/tracking/lapses/${id}`), api.del(`/api/tracking/lapses/${id}`)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(await sql(`SELECT 1 FROM identity.audit_log WHERE action = 'tracking.lapse.deleted'`)).toHaveLength(1);
  });
});

// ─────────────────────────────────────────────────────────────── publication lock, both orders

describe("version pinning against a concurrent publish (shared advisory lock 714004)", () => {
  it("LifecycleService.publish holds the same key exclusively", () => {
    const source = readFileSync(path.resolve(__dirname, "../../src/versions/lifecycle.service.ts"), "utf8");
    expect(source).toContain("pg_advisory_xact_lock(714004)");
  });

  it("publish holds the lock while a write waits: the write then sees the new version → 409, nothing stored", async () => {
    const { api } = await tracking();
    const db = new Client({ connectionString: TEST_DATABASE_URL });
    await db.connect();
    try {
      await db.query("BEGIN");
      await publishInto(db, "assessment-v1");
      const write = api.post("/api/tracking/check-ins", checkIn());
      await until(waitingOnAdvisoryLock, "the write to wait on the publish");
      await db.query("COMMIT");
      const res = await write;
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: "TRACKING_OPTIONS_STALE", currentVersionId: "assessment-v1" });
      expect(await count("check_in")).toBe(0);
    } finally {
      await db.end();
    }
  });

  it("a write holds the lock while publish waits: the record keeps its version, still readable after retirement", async () => {
    const { api } = await tracking();
    const blocker = new Client({ connectionString: TEST_DATABASE_URL });
    const publisher = new Client({ connectionString: TEST_DATABASE_URL });
    await blocker.connect();
    await publisher.connect();
    try {
      // Hold the write between its version read and its insert: the insert needs ROW EXCLUSIVE on
      // check_in, which a SHARE table lock blocks.
      await blocker.query("BEGIN; LOCK TABLE clinical.check_in IN SHARE MODE");
      const write = api.post("/api/tracking/check-ins", checkIn());
      await until(async () => {
        const rows = await sql(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'relation' AND relation = 'clinical.check_in'::regclass AND NOT granted`);
        return Number(rows[0]?.n) > 0;
      }, "the write to hold the shared lock and wait on its insert");
      await publisher.query("BEGIN");
      const publish = publishInto(publisher, "assessment-v1");
      await until(waitingOnAdvisoryLock, "the publish to wait on the write");
      await blocker.query("COMMIT");
      const res = await write;
      expect(res.status).toBe(201);
      expect(res.body.versionId).toBe(V0);
      await publish;
      await publisher.query("COMMIT");

      const today = localDate(new Date(), ZONE);
      const list = (await api.get(`/api/tracking/check-ins?from=${today}&to=${today}`)).body.checkIns;
      expect(list[0].versionId).toBe(V0);
      expect(list[0].triggers[0].title).toBe("ضغط العمل أو الدراسة");
      expect((await api.get("/api/tracking/options")).body.triggers[0].title).toBe("عنوان جديد");
    } finally {
      await blocker.end();
      await publisher.end();
    }
  });
});

// ─────────────────────────────────────────────────────────────── no raw value anywhere

describe("malformed JSON never echoes the body", () => {
  it.each([
    ["put", "/api/tracking/settings"],
    ["post", "/api/tracking/check-ins"],
    ["post", "/api/tracking/lapses"],
  ] as const)("%s %s", async (method, url) => {
    const { api } = await tracking();
    for (const raw of [`{"triggerKeys": ["${SECRET_LOOKING}"`, SECRET_LOOKING, `{"note": ${SECRET_LOOKING}}`]) {
    const res = await api.raw(method, url, raw);
    expect(res.status).toBe(400);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(JSON.stringify(res.body)).not.toContain(SECRET_LOOKING);
    expect(JSON.stringify(res.body)).not.toContain("triggerKeys");
    expect(JSON.stringify(res.body)).not.toContain("note");
    }
    expect(await count("check_in")).toBe(0);
    expect(await count("lapse_event")).toBe(0);
    expect(await count("tracking_settings")).toBe(1);
  });
});

describe("no rejected value is stored or audited", () => {
  it("after rejected writes, no table or audit row contains the submitted value", async () => {
    const { api } = await tracking();
    await api.post("/api/tracking/check-ins", checkIn({ triggerKeys: [SECRET_LOOKING] }));
    await api.post("/api/tracking/lapses", lapse({ triggerKey: SECRET_LOOKING }));
    await api.post("/api/tracking/check-ins", checkIn({ craving: SECRET_LOOKING }));
    const dump = await sql(
      `SELECT (SELECT coalesce(json_agg(a), '[]') FROM identity.audit_log a)::text AS audit,
              (SELECT coalesce(json_agg(c), '[]') FROM clinical.check_in c)::text AS checkins,
              (SELECT coalesce(json_agg(l), '[]') FROM clinical.lapse_event l)::text AS lapses`,
    );
    expect(JSON.stringify(dump)).not.toContain(SECRET_LOOKING);
  });
});
