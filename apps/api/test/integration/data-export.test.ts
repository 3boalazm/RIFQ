import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { parse } from "yaml";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Logger, type INestApplication } from "@nestjs/common";
import { expandDemoCase, type AssessmentVersionData } from "@masaha/assessment";
import {
  bootApp,
  client,
  createParticipant,
  grantRole,
  loginParticipant,
  resetDatabase,
  sql,
} from "./harness";
import { seedVersion } from "./seed";
import { RateLimiter } from "../../src/auth/rate-limit";
import { versionPayload } from "../../src/versions/seed-payload";
import { EXPORT_LIMIT } from "../../src/privacy/export.service";
import { ResultService } from "../../src/review/result.service";

/**
 * ARENA-012a — exportMyData (contract 0.15.0-draft, privacy block, D50), against a real
 * PostgreSQL in participants mode. The export is validated against the frozen DataExport schema;
 * a second participant with rows in every table proves nothing of theirs leaks in.
 */
let app: INestApplication;
const version = versionPayload() as unknown as AssessmentVersionData;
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
const V0 = "assessment-v0";
const ZONE = "Asia/Riyadh";
const EXPORT = "/api/participant/data-export";

beforeAll(async () => {
  await resetDatabase();
  await seedVersion();
  app = await bootApp(undefined, { env: { REVIEW_BUILD: "false" } });
}, 60_000);

afterAll(async () => {
  await app?.close();
});

beforeEach(() => {
  app.get(RateLimiter).reset();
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

async function participant(notice = true): Promise<Person> {
  app.get(RateLimiter).reset();
  const account = await createParticipant();
  const api = await loginParticipant(app, account);
  if (notice) await acceptNotice(api);
  app.get(RateLimiter).reset();
  return { api, accountId: account.accountId, subjectId: account.subjectId };
}

function batch(caseIndex: number): { itemKey: string; value: unknown }[] {
  const demoCase = version.demoCases?.[caseIndex];
  if (!demoCase) throw new Error(`no demo case ${caseIndex}`);
  const answers = expandDemoCase(version, demoCase);
  const rows: { itemKey: string; value: unknown }[] = [];
  for (const group of ["severity", "impact", "icd", "moral", "multi"] as const) {
    for (const [key, value] of Object.entries(answers[group])) {
      rows.push({ itemKey: `${group}.${key}`, value });
    }
  }
  for (const [key, value] of Object.entries(answers.single)) {
    if (key === "sex" || key === "age") continue;
    rows.push({ itemKey: `single.${key}`, value: key === "ready" ? Number(value) : value });
  }
  return rows;
}

/** A submitted attempt through the real API (golden case `caseIndex`). */
async function submitted(api: Api, caseIndex: number): Promise<string> {
  const audience = await api.get("/api/assessment/audience");
  const sex = version.demoCases?.[caseIndex]?.sel.sex ?? "m";
  const started = await api.post("/api/assessment/attempts", {
    ageBand: "25-34",
    sex,
    assessmentVersionId: audience.body.assessmentVersionId,
  });
  expect(started.status).toBe(201);
  const id = started.body.attemptId as string;
  expect(
    (await api.put(`/api/assessment/attempts/${id}/items`, { answers: batch(caseIndex) })).status,
  ).toBe(200);
  expect((await api.post(`/api/assessment/attempts/${id}/submit`, {})).status).toBe(200);
  return id;
}

type Tag = "a" | "b";
/** Values that differ between the two participants, so a leaked row is caught by value. */
const VALUES = {
  a: {
    craving: 4,
    mood: 3,
    minutes: 20,
    exercise: "urge-surfing",
    tool: "breathing",
    article: "a1",
    kind: "view",
  },
  b: {
    craving: 9,
    mood: 1,
    minutes: 55,
    exercise: "body-scan",
    tool: "cold-water",
    article: "b2",
    kind: "pdf",
  },
} as const;

/** Rows in every exported table for `p` (the attempt is made by the caller), tagged `tag`. */
async function rowsEverywhere(p: Person, tag: Tag = "a"): Promise<void> {
  const s = p.subjectId;
  const v = VALUES[tag];
  await sql(
    `INSERT INTO clinical.tracking_settings (subject_id, time_zone, started_on, updated_at) VALUES ($1::uuid, $2, '2026-11-01', now())`,
    [s, ZONE],
  );
  await sql(
    `INSERT INTO clinical.check_in (id, subject_id, version_id, occurred_at, local_date, craving, mood, trigger_keys)
     VALUES (gen_random_uuid(), $1::uuid, $2, '2026-11-20T10:00:00Z', '2026-11-20', $3, $4, '{stress}')`,
    [s, V0, v.craving, v.mood],
  );
  await sql(
    `INSERT INTO clinical.lapse_event (id, subject_id, version_id, occurred_at, local_date, duration_minutes, channel_key, trigger_key, action_channel_key, recorded_at, deletable_until)
     VALUES (gen_random_uuid(), $1::uuid, $2, '2026-11-21T10:00:00Z', '2026-11-21', $3, 'tube', 'stress', 'tube', now(), now() + interval '1 day')`,
    [s, V0, v.minutes],
  );
  await sql(
    `INSERT INTO clinical.exercise_session (subject_id, version_id, exercise_key, started_at, ended_at, local_date, completed_steps)
     VALUES ($1::uuid, $2, $3, '2026-11-22T10:00:00Z', '2026-11-22T10:05:00Z', '2026-11-22', 3)`,
    [s, V0, v.exercise],
  );
  await sql(
    `INSERT INTO clinical.emergency_use (subject_id, version_id, tool_key, craving_before, craving_after, started_at, ended_at, local_date)
     VALUES ($1::uuid, $2, $3, 8, 4, '2026-11-23T10:00:00Z', '2026-11-23T10:03:00Z', '2026-11-23')`,
    [s, V0, v.tool],
  );
  await sql(
    `INSERT INTO clinical.reading_log (subject_id, version_id, article_key, read_at, local_date)
     VALUES ($1::uuid, $2, $3, '2026-11-24T10:00:00Z', '2026-11-24')`,
    [s, V0, v.article],
  );
  await sql(
    `INSERT INTO clinical.daily_pick (subject_id, local_date, version_id, stage, faith, article_key)
     VALUES ($1::uuid, '2026-11-24', $2, 2, 'islam', $3)`,
    [s, V0, v.article],
  );
  const [grant] = await sql(
    `INSERT INTO clinical.share_grant (id, subject_id, token_hash, expires_at, access_count, last_accessed_at)
     VALUES (gen_random_uuid(), $1::uuid, $2, now() + interval '7 days', 1, now()) RETURNING id`,
    [s, randomBytes(32)],
  );
  await sql(
    `INSERT INTO clinical.share_access (grant_id, kind, outcome) VALUES ($1::uuid, $2, 'served')`,
    [grant?.id, v.kind],
  );
}

const SECRETS =
  /token_?hash|tokenHash|password|passwordHash|csrf|sessionId|ruleIds|rawMatchedRules|matchedRuleIds|subjectId|accountId/;

describe("GET /api/participant/data-export (exportMyData)", () => {
  it("401 without a session, no-store", async () => {
    const res = await client(app).get(EXPORT);
    expect(res.status).toBe(401);
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("403 PARTICIPANT_ONLY for staff", async () => {
    const account = await createParticipant();
    await grantRole(account.accountId, "reviewer", ["review.comment"]);
    app.get(RateLimiter).reset();
    const res = await (await loginParticipant(app, account)).get(EXPORT);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PARTICIPANT_ONLY");
  });

  it("403 EMAIL_VERIFICATION_REQUIRED for a guest", async () => {
    const api = client(app);
    expect((await api.post("/api/auth/participant/guest", {})).status).toBe(201);
    const res = await api.get(EXPORT);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("EMAIL_VERIFICATION_REQUIRED");
  });

  it("is not consent-gated: a participant who never accepted the notice can export", async () => {
    const p = await participant(false);
    const res = await p.api.get(EXPORT);
    expect(res.status).toBe(200);
    conformsTo("DataExport", res.body);
  });

  it("200: the caller's own rows everywhere, conformant, an attachment, no-store, nothing of another participant", async () => {
    const me = await participant();
    const other = await participant();
    const myAttempt = await submitted(me.api, 0);
    const otherAttempt = await submitted(other.api, 0);
    await rowsEverywhere(me);
    await rowsEverywhere(other, "b");
    // A mock attempt is never exported.
    await sql(
      `INSERT INTO clinical.assessment_attempt (id, subject_id, assessment_version_id, is_mock) VALUES (gen_random_uuid(), $1::uuid, $2, true)`,
      [me.subjectId, V0],
    );

    const res = await me.api.get(EXPORT);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["content-disposition"]).toBe('attachment; filename="export.json"');
    conformsTo("DataExport", res.body);
    const body = res.body;

    expect(body.attempts.map((a: { attemptId: string }) => a.attemptId)).toEqual([myAttempt]);
    expect(JSON.stringify(body)).not.toContain(otherAttempt);
    expect(JSON.stringify(body)).not.toContain(other.subjectId);
    expect(JSON.stringify(body)).not.toMatch(SECRETS);
    // Every exported row is the caller's: ids and values match the caller's rows, none of the other's.
    const ids = async (table: string, subjectId: string) =>
      (
        await sql(
          `SELECT id::text AS id FROM clinical.${table} WHERE subject_id = $1::uuid ORDER BY id`,
          [subjectId],
        )
      ).map((r) => r.id as string);
    const TABLES: [string, string][] = [
      ["checkIns", "check_in"],
      ["lapses", "lapse_event"],
      ["exerciseSessions", "exercise_session"],
      ["emergencyUses", "emergency_use"],
      ["articleReads", "reading_log"],
      ["dailyPicks", "daily_pick"],
      ["shares", "share_grant"],
    ];
    const text = JSON.stringify(body);
    for (const [key, table] of TABLES) {
      expect(body[key].map((r: { id: string }) => r.id).sort(), key).toEqual(
        await ids(table, me.subjectId),
      );
      expect(body[key].length, key).toBe(1);
      for (const foreign of await ids(table, other.subjectId))
        expect(text, `${key} ${foreign}`).not.toContain(foreign);
    }
    const a = VALUES.a;
    expect(body.checkIns[0]).toMatchObject({ craving: a.craving, mood: a.mood });
    expect(body.lapses[0].durationMinutes).toBe(a.minutes);
    expect(body.exerciseSessions[0].exerciseKey).toBe(a.exercise);
    expect(body.emergencyUses[0].toolKey).toBe(a.tool);
    expect(body.articleReads[0].articleKey).toBe(a.article);
    expect(body.dailyPicks[0].articleKey).toBe(a.article);
    expect(body.shares[0].opens).toEqual([
      { kind: a.kind, outcome: "served", at: expect.any(String) },
    ]);
    for (const value of Object.values(VALUES.b)) {
      if (typeof value === "string") expect(text, value).not.toContain(`"${value}"`);
    }
    expect(body.trackingSettings).toEqual({ timeZone: ZONE, startedOn: "2026-11-01" });
    expect(body.consents.length).toBeGreaterThan(0);
    expect(body.dailyPicks[0].stage).toBe(2);

    // The result is exactly what getAttemptResult returns.
    const result = await me.api.get(`/api/assessment/attempts/${myAttempt}/result`);
    expect(result.status).toBe(200);
    expect(body.attempts[0].result).toEqual(result.body);
    expect(body.attempts[0].planItems.length).toBeGreaterThan(0);
    expect(body.attempts[0].planItems[0]).not.toHaveProperty("source");
  });

  it("REFERRAL_ACTIVE redacts the whole export: no plan items, no daily-pick stage", async () => {
    const me = await participant();
    const self = await submitted(me.api, 0);
    const referred = await submitted(me.api, 1);
    await rowsEverywhere(me);
    const res = await me.api.get(EXPORT);
    expect(res.status).toBe(200);
    conformsTo("DataExport", res.body);
    expect(res.body.pathway.state).toBe("REFERRAL_ACTIVE");
    const byId = Object.fromEntries(
      res.body.attempts.map((a: { attemptId: string }) => [a.attemptId, a]),
    );
    expect(byId[self].planItems).toEqual([]);
    expect(byId[referred].planItems).toEqual([]);
    expect(res.body.dailyPicks[0].stage).toBeNull();
    // The earlier result follows the live pathway too, exactly like getAttemptResult.
    const earlier = await me.api.get(`/api/assessment/attempts/${self}/result`);
    expect(byId[self].result).toEqual(earlier.body);
  });

  it("an in-progress attempt is exported with its answers, no result", async () => {
    const me = await participant();
    const audience = await me.api.get("/api/assessment/audience");
    const started = await me.api.post("/api/assessment/attempts", {
      ageBand: "25-34",
      sex: "m",
      assessmentVersionId: audience.body.assessmentVersionId,
    });
    const id = started.body.attemptId;
    await me.api.put(`/api/assessment/attempts/${id}/items`, { answers: batch(0).slice(0, 2) });
    const res = await me.api.get(EXPORT);
    expect(res.status).toBe(200);
    conformsTo("DataExport", res.body);
    expect(res.body.attempts[0]).toMatchObject({ attemptId: id, result: null, submittedAt: null });
    expect(res.body.attempts[0].answers).toHaveLength(2);
  });

  it(`429 RATE_LIMITED after ${EXPORT_LIMIT.max} exports an hour, with Retry-After`, async () => {
    const me = await participant();
    for (let i = 0; i < EXPORT_LIMIT.max; i++) expect((await me.api.get(EXPORT)).status).toBe(200);
    const res = await me.api.get(EXPORT);
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("RATE_LIMITED");
    expect(res.headers["content-disposition"]).toBeUndefined();
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("one snapshot: a referral activated mid-export is not seen by it, and is redacted in the next one", async () => {
    const me = await participant();
    const first = await submitted(me.api, 0);
    const before = (await me.api.get(`/api/assessment/attempts/${first}/result`)).body;
    await rowsEverywhere(me);

    // Pause the export inside its transaction, after the snapshot is taken (the account, the
    // pathway and every table have been read by then), at the first result projection.
    const results = app.get(ResultService);
    const real = results.participantResult.bind(results);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let paused: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => (paused = resolve));
    let gated = false;
    const spy = vi.spyOn(results, "participantResult").mockImplementation(async (...args) => {
      if (!gated) {
        gated = true;
        paused();
        await gate;
      }
      return real(...args);
    });
    try {
      const inFlight = me.api.get(EXPORT);
      await reached;
      // Another request commits a referral-firing attempt while the export is paused.
      const referred = await submitted(me.api, 1);
      const [row] = await sql(
        `SELECT state FROM clinical.subject_pathway WHERE subject_id = $1::uuid`,
        [me.subjectId],
      );
      expect(row?.state).toBe("REFERRAL_ACTIVE");
      release();
      const res = await inFlight;
      expect(res.status).toBe(200);
      conformsTo("DataExport", res.body);
      // Consistently pre-referral: pathway, attempts, plan, stage and the projected result.
      expect(res.body.pathway.state).not.toBe("REFERRAL_ACTIVE");
      expect(res.body.attempts.map((x: { attemptId: string }) => x.attemptId)).toEqual([first]);
      expect(res.body.attempts[0].planItems.length).toBeGreaterThan(0);
      expect(res.body.attempts[0].result).toEqual(before);
      expect(res.body.dailyPicks[0].stage).toBe(2);
      expect(JSON.stringify(res.body)).not.toContain(referred);

      spy.mockRestore();
      const next = await me.api.get(EXPORT);
      expect(next.status).toBe(200);
      conformsTo("DataExport", next.body);
      expect(next.body.pathway.state).toBe("REFERRAL_ACTIVE");
      expect(next.body.attempts).toHaveLength(2);
      for (const attempt of next.body.attempts) expect(attempt.planItems).toEqual([]);
      expect(next.body.dailyPicks[0].stage).toBeNull();
      expect(next.body.attempts[0].result).toEqual(
        (await me.api.get(`/api/assessment/attempts/${first}/result`)).body,
      );
    } finally {
      release();
      spy.mockRestore();
    }
  });

  it("logs nothing of the account or the export's content", async () => {
    const me = await participant();
    await submitted(me.api, 0);
    await rowsEverywhere(me);
    const [account] = await sql(`SELECT email FROM identity.account WHERE id = $1::uuid`, [
      me.accountId,
    ]);
    const logged: string[] = [];
    const capture = (...parts: unknown[]) => {
      logged.push(
        parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" "),
      );
    };
    const spies = [
      ...(["log", "error", "warn", "debug", "verbose"] as const).map((level) =>
        vi.spyOn(Logger.prototype, level).mockImplementation(capture as never),
      ),
      ...(["log", "error", "warn", "info", "debug"] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation(capture as never),
      ),
      vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
        capture(String(chunk));
        return true;
      }) as never),
    ];
    let res;
    try {
      res = await me.api.get(EXPORT);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(res.status).toBe(200);
    expect(account?.email).toBeTruthy();
    const all = logged.join("\n");
    expect(all).not.toContain(String(account?.email));
    expect(all).not.toContain(VALUES.a.exercise);
    expect(all).not.toContain(VALUES.a.tool);
    expect(all).not.toContain(res.body.attempts[0].attemptId);
    expect(all).not.toContain("exportedAt");
  });
});
