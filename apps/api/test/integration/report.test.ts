import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { parse } from "yaml";
import { Client } from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
import { publishNewVersion, seedVersion, withPayload } from "./seed";
import { RateLimiter } from "../../src/auth/rate-limit";
import { CLOCK } from "../../src/common/clock";
import { localDate } from "../../src/insights/insight-rules";
import { ADDRESS_LIMIT, GRANT_LIMIT, ReportService } from "../../src/report/report.service";

/**
 * ARENA-011 — the therapist report and its sharing (contract 0.14.0-draft, D48), against a real
 * PostgreSQL in participants mode. Every JSON response is validated against the frozen contract.
 * The server clock is pinned (`CLOCK`) so windows, expiry boundaries and limits are exact.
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
const V0 = "assessment-v0";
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
  await sql(`DELETE FROM clinical.share_access`);
  await sql(`DELETE FROM clinical.share_grant`);
  await sql(`DELETE FROM clinical.check_in`);
  await sql(`DELETE FROM clinical.lapse_event`);
  await sql(`DELETE FROM clinical.exercise_session`);
  await sql(`DELETE FROM clinical.tracking_settings`);
  await sql(`DELETE FROM clinical.subject_pathway`);
  await sql(`DELETE FROM clinical.case_profile`);
  await sql(`DELETE FROM clinical.assessment_attempt`);
  await sql(`DELETE FROM clinical.assessment_version WHERE id <> $1`, [V0]);
  await seedVersion();
});

// ──────────────────────────────────────────── fixtures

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

async function participant(options: { notice?: boolean; zone?: boolean } = {}): Promise<Person> {
  app.get(RateLimiter).reset();
  const account = await createParticipant();
  const api = await loginParticipant(app, account);
  if (options.notice !== false) await acceptNotice(api);
  if (options.zone) {
    await sql(
      `INSERT INTO clinical.tracking_settings (subject_id, time_zone, started_on, updated_at) VALUES ($1::uuid, $2, '2026-11-01', now())`,
      [account.subjectId, ZONE],
    );
  }
  app.get(RateLimiter).reset();
  return { api, accountId: account.accountId, subjectId: account.subjectId };
}

/** A submitted attempt with its stored profile (scores by key), pinned to `versionId`. */
async function attemptRow(
  subjectId: string,
  completedAt: string,
  stage: number,
  scores: Record<string, number>,
  versionId = V0,
): Promise<string> {
  const id = randomUUID();
  await sql(
    `INSERT INTO clinical.assessment_attempt (id, subject_id, assessment_version_id, status, is_mock, started_at, completed_at, sex)
     VALUES ($1::uuid, $2::uuid, $3, 'submitted', false, $4::timestamptz - interval '1 hour', $4::timestamptz, 'm')`,
    [id, subjectId, versionId, completedAt],
  );
  await sql(
    `INSERT INTO clinical.case_profile (id, attempt_id, assessment_version_id, stage, scores, ladder, distress_source, matched_rule_ids, raw_matched_rule_ids, payload)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5::jsonb, 1, 'none', '{}'::text[], '{}'::text[], $6::jsonb)`,
    [
      randomUUID(),
      id,
      versionId,
      stage,
      JSON.stringify(scores),
      JSON.stringify({ scores: { ...scores, total: 99 } }),
    ],
  );
  return id;
}

async function checkInRow(
  subjectId: string,
  occurredAt: string,
  craving: number,
  mood: number,
  triggerKeys: string[] = [],
) {
  const instant = new Date(occurredAt);
  await sql(
    `INSERT INTO clinical.check_in (id, subject_id, version_id, occurred_at, local_date, craving, mood, trigger_keys)
     VALUES ($1::uuid, $2::uuid, $3, $4::timestamptz, $5::date, $6, $7, $8::text[])`,
    [
      randomUUID(),
      subjectId,
      V0,
      instant.toISOString(),
      localDate(instant, ZONE),
      craving,
      mood,
      triggerKeys,
    ],
  );
}

async function lapseRow(subjectId: string, occurredAt: string, triggerKey = "stress") {
  const instant = new Date(occurredAt);
  await sql(
    `INSERT INTO clinical.lapse_event (id, subject_id, version_id, occurred_at, local_date, duration_minutes, channel_key, trigger_key, action_channel_key, recorded_at, deletable_until)
     VALUES ($1::uuid, $2::uuid, $3, $4::timestamptz, $5::date, 20, 'tube', $6, 'tube', now(), now() + interval '1 day')`,
    [randomUUID(), subjectId, V0, instant.toISOString(), localDate(instant, ZONE), triggerKey],
  );
}

const shared = (body: unknown, kind: "" | "/pdf" = "") =>
  request(app.getHttpServer())
    .post(`/api/shared/report${kind}`)
    .send(body as object);
const sharedRaw = (raw: string) =>
  request(app.getHttpServer())
    .post("/api/shared/report")
    .set("content-type", "application/json")
    .send(raw);

async function createShare(person: Person, days = 7) {
  const res = await person.api.post("/api/participant/report/shares", { expiresInDays: days });
  expect(res.status).toBe(201);
  return res.body as { shareId: string; token: string; expiresAt: string };
}

const OPERATIONS: [
  string,
  (
    api: Api,
  ) => Promise<{ status: number; body: { code?: string }; headers: Record<string, unknown> }>,
  boolean,
][] = [
  ["getTherapistReport", (api) => api.get("/api/participant/report"), true],
  ["getTherapistReportPdf", (api) => api.get("/api/participant/report/pdf"), true],
  ["listReportShares", (api) => api.get("/api/participant/report/shares"), false],
  [
    "createReportShare",
    (api) => api.post("/api/participant/report/shares", { expiresInDays: 7 }),
    true,
  ],
  ["revokeReportShare", (api) => api.del(`/api/participant/report/shares/${randomUUID()}`), false],
];

// ──────────────────────────────────────────── gates

describe("gates on the five session operations (every response no-store)", () => {
  it.each(OPERATIONS)("%s: 401 without a session", async (_name, call) => {
    const res = await call(client(app));
    expect(res.status).toBe(401);
    expect(res.headers["cache-control"]).toBe("no-store");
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
    const api = client(app);
    expect((await api.post("/api/auth/participant/guest", {})).status).toBe(201);
    await acceptNotice(api);
    const res = await call(api);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("EMAIL_VERIFICATION_REQUIRED");
  });

  it.each(OPERATIONS)(
    "%s: pending notice → 409 on report, pdf and create; list and revoke pass",
    async (_name, call, consentGated) => {
      const person = await participant({ notice: false });
      const res = await call(person.api);
      if (consentGated) {
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("CONSENT_VERSION_STALE");
      } else expect([200, 404]).toContain(res.status); // revoke of an unknown id is 404, never 409
      expect(res.headers["cache-control"]).toBe("no-store");
    },
  );

  it("the owner lists and revokes a live link after a notice change, and the link stops serving", async () => {
    const person = await participant();
    const share = await createShare(person);
    // A new notice text version: the participant owes the notice again.
    await sql(`DELETE FROM identity.consent WHERE account_id = $1::uuid`, [person.accountId]);
    expect((await person.api.get("/api/participant/report")).status).toBe(409);
    const list = await person.api.get("/api/participant/report/shares");
    expect(list.status).toBe(200);
    expect(list.body.shares).toHaveLength(1);
    const revoked = await person.api.del(`/api/participant/report/shares/${share.shareId}`);
    expect(revoked.status).toBe(200);
    conformsTo("ReportShare", revoked.body);
    expect((await shared({ token: share.token })).status).toBe(404);
  });

  it("is allowed during a referral, with every stage hidden and the scores kept", async () => {
    const person = await participant({ zone: true });
    await attemptRow(person.subjectId, "2026-11-10T10:00:00Z", 2, { salience: 3, mood: 2 });
    await attemptRow(person.subjectId, "2026-11-20T10:00:00Z", 3, { salience: 4, mood: 1 });
    await sql(
      `INSERT INTO clinical.subject_pathway (subject_id, state, updated_at) VALUES ($1::uuid, 'REFERRAL_ACTIVE', now())`,
      [person.subjectId],
    );
    const res = await person.api.get("/api/participant/report");
    expect(res.status).toBe(200);
    conformsTo("TherapistReport", res.body);
    expect(res.body.profile).toMatchObject({
      pathwayState: "REFERRAL_ACTIVE",
      stage: null,
      stageLabel: null,
    });
    for (const entry of res.body.scoreHistory)
      expect([entry.stage, entry.stageLabel]).toEqual([null, null]);
    expect(res.body.scoreHistory[1].scores).toEqual({ salience: 4, mood: 1 });
    const create = await person.api.post("/api/participant/report/shares", { expiresInDays: 1 });
    expect(create.status).toBe(201);
  });
});

// ──────────────────────────────────────────── the report

describe("the report, computed on read from the caller's own rows", () => {
  it("answers the empty shape before the zone and before any attempt", async () => {
    const person = await participant();
    const res = await person.api.get("/api/participant/report");
    expect(res.status).toBe(200);
    conformsTo("TherapistReport", res.body);
    expect(res.body).toMatchObject({
      timeZone: null,
      today: null,
      windowDays: 0,
      experimental: true,
      profile: null,
      dimensions: [],
      scoreHistory: [],
      topTriggers: [],
    });
    expect(res.body.tracking.meanCraving).toBeNull();
  });

  it("keeps the latest 12 submitted attempts, oldest first, with labels for every score only", async () => {
    const person = await participant({ zone: true });
    for (let day = 1; day <= 13; day += 1) {
      await attemptRow(
        person.subjectId,
        `2026-11-${String(day).padStart(2, "0")}T10:00:00Z`,
        1 + (day % 3),
        { salience: day, mood: 1 },
      );
    }
    const res = await person.api.get("/api/participant/report");
    conformsTo("TherapistReport", res.body);
    expect(res.body.scoreHistory).toHaveLength(12);
    expect(res.body.scoreHistory[0].submittedOn).toBe("2026-11-02");
    expect(res.body.scoreHistory[11].submittedOn).toBe("2026-11-13");
    // `total` is stored but has no label in the version: it never reaches the report.
    expect(Object.keys(res.body.scoreHistory[11].scores).sort()).toEqual(["mood", "salience"]);
    expect(res.body.scoreHistory[11].labels).toEqual({
      salience: "الانشغال الذهني",
      mood: "تعديل المزاج والهروب",
    });
    expect(res.body.profile).toMatchObject({
      submittedOn: "2026-11-13",
      pathwayState: "SELF_GUIDED",
      stage: 2,
      stageLabel: "استخدام خطِر",
    });
    expect(res.body.dimensions).toEqual([
      { key: "salience", label: "الانشغال الذهني" },
      { key: "mood", label: "تعديل المزاج والهروب" },
    ]);
  });

  it("labels each entry from its own pinned version, also when a later version renames a key", async () => {
    const person = await participant({ zone: true });
    await attemptRow(person.subjectId, "2026-11-10T10:00:00Z", 1, { salience: 2 });
    await publishNewVersion(
      "assessment-v2-renamed",
      withPayload((payload) => {
        (payload.severity as { dimensions: { key: string; title: string }[] }).dimensions.find(
          (d) => d.key === "salience",
        )!.title = "عنوان جديد";
      }),
    );
    await attemptRow(
      person.subjectId,
      "2026-11-20T10:00:00Z",
      1,
      { salience: 3 },
      "assessment-v2-renamed",
    );
    const res = await person.api.get("/api/participant/report");
    conformsTo("TherapistReport", res.body);
    expect(res.body.scoreHistory[0].labels.salience).toBe("الانشغال الذهني");
    expect(res.body.scoreHistory[1].labels.salience).toBe("عنوان جديد");
    expect(res.body.dimensions).toEqual([{ key: "salience", label: "عنوان جديد" }]);
  });

  it("summarises the last 28 local days, only rows already past, never another subject's", async () => {
    const person = await participant({ zone: true });
    const other = await participant({ zone: true });
    await checkInRow(person.subjectId, "2026-11-27T20:00:00+03:00", 8, 2, ["stress", "bored"]);
    await checkInRow(person.subjectId, "2026-11-26T20:00:00+03:00", 3, 4, ["stress"]);
    await checkInRow(person.subjectId, "2026-11-28T12:04:00+03:00", 10, 1, ["urge"]); // 4 minutes ahead
    await checkInRow(person.subjectId, "2026-10-20T20:00:00+03:00", 9, 1, ["urge"]); // before the window
    await lapseRow(person.subjectId, "2026-11-27T21:00:00+03:00", "bored");
    await lapseRow(other.subjectId, "2026-11-27T21:00:00+03:00", "lonely");
    const res = await person.api.get("/api/participant/report");
    conformsTo("TherapistReport", res.body);
    expect(res.body.windowDays).toBe(28);
    expect(res.body.tracking).toMatchObject({
      checkIns: 2,
      meanCraving: 5.5,
      meanMood: 3,
      lapses: 1,
      lapseDays: 1,
      currentStreakDays: 1,
    });
    expect(
      res.body.topTriggers.map((t: { key: string; mentions: number }) => [t.key, t.mentions]),
    ).toEqual([
      ["bored", 2],
      ["stress", 2],
    ]);
    expect(res.body.topTriggers[0].title).toBeTruthy();
  });

  it("serves the same report as a PDF with the neutral file name; twelve entries paginate", async () => {
    const person = await participant({ zone: true });
    for (let day = 1; day <= 12; day += 1) {
      await attemptRow(person.subjectId, `2026-11-${String(day).padStart(2, "0")}T10:00:00Z`, 2, {
        salience: day,
        mood: 1,
        conflict: 2,
        tolerance: 1,
        relapse: 3,
        withdrawal: 2,
      });
    }
    const res = await person.api.get("/api/participant/report/pdf");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toBe('attachment; filename="report.pdf"');
    expect(res.headers["cache-control"]).toBe("no-store");
    // The bytes, through a share link of the same report (a plain request can read them raw).
    const share = await createShare(person);
    const raw = await request(app.getHttpServer())
      .post("/api/shared/report/pdf")
      .send({ token: share.token })
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on("data", (c: Buffer) => chunks.push(c));
        r.on("end", () => done(null, Buffer.concat(chunks)));
      });
    expect(raw.status).toBe(200);
    const pdf = raw.body as Buffer;
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    const pages = pdf.toString("latin1").match(/\/Type \/Page /g) ?? [];
    expect(pages.length).toBeGreaterThanOrEqual(2);
  });
});

// ──────────────────────────────────────────── share grants

describe("share grants: token once, hash only, at most 5 active, revoke idempotent", () => {
  it("returns the token once and stores only its SHA-256; the list never carries it", async () => {
    const person = await participant();
    const share = await createShare(person, 14);
    conformsTo("ReportShareCreated", share);
    expect(share.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Date.parse(share.expiresAt) - NOON_MS).toBe(14 * 86_400_000);
    const [row] = await sql(
      `SELECT encode(token_hash, 'hex') AS hash FROM clinical.share_grant WHERE id = $1::uuid`,
      [share.shareId],
    );
    expect(row!.hash).toBe(createHash("sha256").update(share.token).digest("hex"));
    const dump = JSON.stringify(await sql(`SELECT * FROM clinical.share_grant`));
    expect(dump).not.toContain(share.token);
    const list = await person.api.get("/api/participant/report/shares");
    conformsTo("ReportShareList", list.body);
    expect(JSON.stringify(list.body)).not.toContain(share.token);
  });

  it("refuses a lifetime outside 1/7/14/30 and unknown fields with 400, naming fields only", async () => {
    const person = await participant();
    const bad = await person.api.post("/api/participant/report/shares", { expiresInDays: 90 });
    expect(bad.status).toBe(400);
    expect(bad.body.detail).toBe("invalid: /expiresInDays");
    const extra = await person.api.post("/api/participant/report/shares", {
      expiresInDays: 7,
      scope: "x",
    });
    expect(extra.status).toBe(400);
    expect(JSON.stringify(extra.body)).not.toContain("scope");
    expect((await sql(`SELECT count(*)::int AS n FROM clinical.share_grant`))[0]!.n).toBe(0);
  });

  it("refuses a sixth active grant (also when creates race) and counts expired or revoked ones out", async () => {
    const person = await participant();
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        person.api.post("/api/participant/report/shares", { expiresInDays: 1 }),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(5);
    const refused = results.filter((r) => r.status === 409);
    expect(refused).toHaveLength(3);
    for (const r of refused) expect(r.body.code).toBe("SHARE_LIMIT_REACHED");
    const first = results.find((r) => r.status === 201)!.body;
    await person.api.del(`/api/participant/report/shares/${first.shareId}`);
    expect(
      (await person.api.post("/api/participant/report/shares", { expiresInDays: 1 })).status,
    ).toBe(201);
    clockMs = NOON_MS + 86_400_000; // the one-day grants have all expired
    expect(
      (await person.api.post("/api/participant/report/shares", { expiresInDays: 1 })).status,
    ).toBe(201);
  });

  it("revokes idempotently and answers 404 for another account's or a malformed id", async () => {
    const person = await participant();
    const other = await participant();
    const share = await createShare(person);
    const once = await person.api.del(`/api/participant/report/shares/${share.shareId}`);
    expect(once.status).toBe(200);
    clockMs += 60_000;
    const twice = await person.api.del(`/api/participant/report/shares/${share.shareId}`);
    expect(twice.status).toBe(200);
    expect(twice.body.revokedAt).toBe(once.body.revokedAt);
    expect((await other.api.del(`/api/participant/report/shares/${share.shareId}`)).status).toBe(
      404,
    );
    expect((await person.api.del(`/api/participant/report/shares/not-a-uuid`)).status).toBe(404);
  });
});

// ──────────────────────────────────────────── shared reads

describe("shared reads: no session, uniform 404, limits in order, audited without IP or token", () => {
  it("serves the report and the PDF, counts the reads and audits each one", async () => {
    const person = await participant({ zone: true });
    await attemptRow(person.subjectId, "2026-11-20T10:00:00Z", 2, { salience: 3 });
    const share = await createShare(person);
    const res = await shared({ token: share.token });
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    conformsTo("SharedReport", res.body);
    expect(res.body.expiresAt).toBe(share.expiresAt);
    expect(res.body.report).toEqual((await person.api.get("/api/participant/report")).body);
    const pdf = await shared({ token: share.token }, "/pdf");
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-disposition"]).toBe('attachment; filename="report.pdf"');
    const list = await person.api.get("/api/participant/report/shares");
    expect(list.body.shares[0]).toMatchObject({
      accessCount: 2,
      lastAccessedAt: new Date(NOON_MS).toISOString(),
    });
    // The pinned clock gives both rows the same instant: compare them as a set.
    const audit = await sql(`SELECT kind, outcome FROM clinical.share_access ORDER BY kind`);
    expect(audit).toEqual([
      { kind: "pdf", outcome: "served" },
      { kind: "view", outcome: "served" },
    ]);
    const columns = await sql(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'clinical' AND table_name = 'share_access'`,
    );
    expect(columns.map((c) => c.column_name).sort()).toEqual([
      "at",
      "grant_id",
      "id",
      "kind",
      "outcome",
    ]);
  });

  it("answers the same 404 for unknown, revoked and expired tokens; only resolved ones are audited", async () => {
    const person = await participant();
    const revoked = await createShare(person);
    await person.api.del(`/api/participant/report/shares/${revoked.shareId}`);
    const expired = await createShare(person, 1);
    const unknown = { token: "A".repeat(43) };
    const answers = [];
    clockMs = NOON_MS + 86_400_000; // exactly at expires_at: expired at that instant
    for (const body of [unknown, { token: revoked.token }, { token: expired.token }]) {
      const res = await shared(body);
      expect(res.status).toBe(404);
      expect(res.headers["referrer-policy"]).toBe("no-referrer");
      answers.push(res.body);
    }
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    expect(answers[0].code).toBe("SHARE_NOT_AVAILABLE");
    const audit = await sql(`SELECT outcome FROM clinical.share_access ORDER BY outcome`);
    expect(audit.map((r) => r.outcome)).toEqual(["expired", "revoked"]);
  });

  it("never answers a grant-specific 429 for an unusable grant, even with its quota exhausted", async () => {
    const person = await participant();
    const live = await createShare(person);
    const revoked = await createShare(person);
    await person.api.del(`/api/participant/report/shares/${revoked.shareId}`);
    const limiter = app.get(RateLimiter);
    for (const id of [live.shareId, revoked.shareId]) {
      for (let i = 0; i < GRANT_LIMIT.max; i += 1)
        limiter.take(`share-grant:${id}`, GRANT_LIMIT.windowMs, GRANT_LIMIT.max, NOON_MS);
    }
    expect((await shared({ token: revoked.token })).status).toBe(404);
    const limited = await shared({ token: live.token });
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe("RATE_LIMITED");
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    const audit = await sql(`SELECT outcome FROM clinical.share_access ORDER BY outcome`);
    expect(audit.map((r) => r.outcome)).toEqual(["limited", "revoked"]);
  });

  it("limits the client address before the body is parsed; malformed JSON is a generic 400", async () => {
    const malformed = await sharedRaw('{"token": "abc');
    expect(malformed.status).toBe(400);
    expect(malformed.headers["cache-control"]).toBe("no-store");
    expect(malformed.headers["referrer-policy"]).toBe("no-referrer");
    expect(JSON.stringify(malformed.body)).not.toContain("abc");
    const wrong = await shared({ token: "short" });
    expect(wrong.status).toBe(400);
    expect(wrong.body.detail).toBe("invalid: /token");
    expect(JSON.stringify(wrong.body)).not.toContain("short");
    for (let i = 2; i < ADDRESS_LIMIT.max; i += 1) await shared({ token: "A".repeat(43) });
    const limited = await sharedRaw('{"token": ');
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe("RATE_LIMITED");
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    expect((await sql(`SELECT count(*)::int AS n FROM clinical.share_access`))[0]!.n).toBe(0);
  });

  it("ignores a session cookie and its CSRF state on a shared read (another account's session changes nothing)", async () => {
    const owner = await participant();
    const visitor = await participant();
    const share = await createShare(owner);
    const viaSession = await visitor.api.postNoCsrf("/api/shared/report", { token: share.token });
    expect(viaSession.status).toBe(200);
    expect(viaSession.body.report).toEqual((await owner.api.get("/api/participant/report")).body);
  });

  it("a read racing a revoke either serves before it or answers 404 after it", async () => {
    const person = await participant();
    const share = await createShare(person);
    const db = new Client({ connectionString: TEST_DATABASE_URL });
    await db.connect();
    try {
      await db.query("BEGIN");
      await db.query(`SELECT id FROM clinical.share_grant WHERE id = $1::uuid FOR UPDATE`, [
        share.shareId,
      ]);
      const pending = shared({ token: share.token }).then((r) => r);
      // Wait until the read is blocked on the grant's row lock, then revoke and commit.
      for (let i = 0; i < 100; i += 1) {
        const waiting = await db.query(
          `SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE NOT l.granted AND a.query ILIKE '%share_grant%FOR UPDATE%' AND a.pid <> pg_backend_pid()`,
        );
        if (waiting.rows[0].n > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await db.query(`UPDATE clinical.share_grant SET revoked_at = now() WHERE id = $1::uuid`, [
        share.shareId,
      ]);
      await db.query("COMMIT");
      const res = await pending;
      expect(res.status).toBe(404);
    } finally {
      await db.end();
    }
    expect((await sql(`SELECT outcome FROM clinical.share_access`)).map((r) => r.outcome)).toEqual([
      "revoked",
    ]);
  });

  it("judges a read that queued on the grant's lock by the time it gets the lock (expiry)", async () => {
    const person = await participant();
    const share = await createShare(person, 1);
    const expiry = Date.parse(share.expiresAt);
    clockMs = expiry - 1_000; // the read arrives one second before the link expires
    const db = new Client({ connectionString: TEST_DATABASE_URL });
    await db.connect();
    try {
      await db.query("BEGIN");
      await db.query(`SELECT id FROM clinical.share_grant WHERE id = $1::uuid FOR UPDATE`, [
        share.shareId,
      ]);
      const pending = shared({ token: share.token }).then((r) => r);
      for (let i = 0; i < 100; i += 1) {
        const waiting = await db.query(
          `SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE NOT l.granted AND a.query ILIKE '%share_grant%FOR UPDATE%' AND a.pid <> pg_backend_pid()`,
        );
        if (waiting.rows[0].n > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      clockMs = expiry; // …and gets the lock exactly at the expiry instant
      await db.query("COMMIT");
      const res = await pending;
      expect(res.status).toBe(404);
    } finally {
      await db.end();
    }
    expect((await sql(`SELECT outcome FROM clinical.share_access`)).map((r) => r.outcome)).toEqual([
      "expired",
    ]);
    expect((await sql(`SELECT access_count FROM clinical.share_grant`))[0]!.access_count).toBe(0);
  });

  it("counts a read as served only when its payload was produced (a failed build counts nothing)", async () => {
    const person = await participant();
    const share = await createShare(person);
    const service = app.get(ReportService);
    const spy = vi.spyOn(service, "buildReport").mockRejectedValueOnce(new Error("forced failure"));
    try {
      const failed = await shared({ token: share.token });
      expect(failed.status).toBe(500);
      expect(failed.headers["cache-control"]).toBe("no-store");
    } finally {
      spy.mockRestore();
    }
    expect(
      (await sql(`SELECT access_count, last_accessed_at FROM clinical.share_grant`))[0],
    ).toEqual({ access_count: 0, last_accessed_at: null });
    expect(await sql(`SELECT outcome FROM clinical.share_access`)).toEqual([]);
    expect((await shared({ token: share.token })).status).toBe(200);
    expect((await sql(`SELECT access_count FROM clinical.share_grant`))[0]!.access_count).toBe(1);
  });

  it("serves concurrent shared reads on a ONE-connection pool (the build reads through the grant's transaction)", async () => {
    // A second app whose Prisma pool has a single connection. Before the fix the report was built
    // through the root client while the grant transaction held that connection: every read waited
    // for a connection that only its own transaction could free, until the transaction timed out.
    const { PrismaClient } = await import("@prisma/client");
    const { PrismaPg } = await import("@prisma/adapter-pg");
    const { PrismaService } = await import("../../src/db/prisma.service");
    const onePool = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: TEST_DATABASE_URL,
        max: 1,
        options: "-c TimeZone=UTC",
      }),
    });
    const narrow = await bootApp(undefined, {
      env: { REVIEW_BUILD: "false" },
      overrides: [
        { token: CLOCK, value: () => new Date(clockMs) },
        { token: PrismaService, value: onePool },
      ],
    });
    try {
      const person = await participant();
      await attemptRow(person.subjectId, "2026-11-20T10:00:00Z", 2, { salience: 3, mood: 2 });
      const share = await createShare(person);
      const started = Date.now();
      const reads = await Promise.all(
        ["", "/pdf", "", "/pdf"].map((kind) =>
          request(narrow.getHttpServer())
            .post(`/api/shared/report${kind}`)
            .set("Content-Type", "application/json")
            .send({ token: share.token }),
        ),
      );
      expect(reads.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      expect(Date.now() - started).toBeLessThan(10_000); // far below the 20 s transaction timeout
      expect((await sql(`SELECT access_count FROM clinical.share_grant`))[0]!.access_count).toBe(4);
    } finally {
      await narrow.close();
      await onePool.$disconnect();
    }
  }, 60_000);

  it("never writes the token to any log, on create or on a shared read", async () => {
    const person = await participant();
    const writes: string[] = [];
    const spies = [
      vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
        writes.push(String(chunk));
        return true;
      }),
      vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
        writes.push(String(chunk));
        return true;
      }),
      vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
        writes.push(args.map(String).join(" "));
      }),
      vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
        writes.push(args.map(String).join(" "));
      }),
      vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
        writes.push(args.map(String).join(" "));
      }),
    ];
    try {
      const share = await createShare(person);
      await shared({ token: share.token });
      await shared({ token: share.token }, "/pdf");
      await person.api.del(`/api/participant/report/shares/${share.shareId}`);
      await shared({ token: share.token });
      expect(writes.join("\n")).not.toContain(share.token);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
