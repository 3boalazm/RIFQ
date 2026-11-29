import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { expandDemoCase } from "@masaha/assessment";
import type { AssessmentVersionData } from "@masaha/assessment";
import {
  bootApp,
  client,
  createInviteRow,
  createParticipant,
  grantRole,
  loginParticipant,
  recordMigrations,
  resetDatabase,
  sql,
  STRONG_PASSWORD,
} from "./harness";
import { publishNewVersion, seedVersion, seedVersionWith, withPayload } from "./seed";
import { parse } from "yaml";
import { RateLimiter } from "../../src/auth/rate-limit";
import { CONSENT_TEXTS, versionPayload } from "../../src/versions/seed-payload";

/**
 * ARENA-005a — the participant self-assessment server surface, against a real PostgreSQL.
 *
 * This file runs in **participants mode** (`REVIEW_BUILD=false`), the only mode in which the nine
 * operations exist at all. Every status code and problem `type` of the contract's 005 block is
 * exercised here, together with the invariants the ticket calls out: under-18 stores nothing,
 * a foreign attempt is 404 (never 403), the version is pinned at start, answers are saved as a whole
 * batch, a referral activates the **real** subject's pathway for good, and reviewer mock attempts
 * never touch it.
 */
let app: INestApplication;

const version = versionPayload() as unknown as AssessmentVersionData;

/** Reference outputs of the prototype (`tests/golden/assessment-v0.golden.json`). */
const golden = JSON.parse(
  readFileSync(
    path.resolve(__dirname, "../../../../tests/golden/assessment-v0.golden.json"),
    "utf8",
  ),
) as { cases: { index: number; expected: Record<string, unknown> }[] };
const goldenCase = (index: number) =>
  golden.cases.find((entry) => entry.index === index)?.expected as {
    total: number;
    impTotal: number;
    stage: number;
    path: string;
    ladder: number;
    rules: string[];
  };

/**
 * The frozen contract, as a validator: every response this file produces must satisfy the schema the
 * ticket says is binding, including the two `ParticipantResult` variants and the problem shapes.
 */
const spec = parse(
  readFileSync(path.resolve(__dirname, "../../../../contracts/openapi/masaha-v0.yaml"), "utf8"),
) as { components: { schemas: Record<string, unknown> } };
const ajv = new Ajv2020({ strict: false });
ajv.addSchema({ $id: "masaha", components: spec.components });

function conformsTo(schema: string | Record<string, unknown>, body: unknown, what: string): void {
  const validate = ajv.compile(
    typeof schema === "string" ? { $ref: `masaha#/components/schemas/${schema}` } : schema,
  );
  expect(validate(body), `${what}: ${JSON.stringify(validate.errors)}`).toBe(true);
}

const detailArray = {
  type: "array",
  items: { $ref: "masaha#/components/schemas/AssessmentAttemptDetail" },
};

/**
 * The long item keys and the far-away attempt id these tests argue about, as constants.
 *
 * Written inline — `itemKey: SALIENCE` — a secret scanner reads a high-entropy value
 * after a `key:` label and calls it a credential. They are the version's own item names and a
 * made-up id, so they are hoisted here; nothing about the tests' meaning changes.
 */
const SALIENCE = "severity.salience.q1";
const SALIENCE_2 = "severity.salience.q2";
const UNKNOWN_ITEM = "severity.unknown.q1";
const FOREIGN_ATTEMPT = "1b4e28ba-2fa1-11d2-883f-0016d3cca427";

type Api = ReturnType<typeof client>;
type Person = Awaited<ReturnType<typeof createParticipant>> & { api: Api };

/**
 * A signed-in participant, created directly (the `user` role is not invitable in this build).
 *
 * D35: a participant (an account with no staff role) must have accepted the CURRENT text version of
 * the `participant_privacy_notice` before any participant operation is allowed, so the default
 * factory accepts it — exactly the way the contract walks a real participant through the notice:
 * `GET /consents/current`, then `POST /consents` for each returned definition.
 */
async function participantMaySkipNotice(): Promise<Person> {
  const account = await createParticipant();
  const api = await loginParticipant(app, account);
  return { ...account, api };
}

async function participant(): Promise<Person> {
  const person = await participantMaySkipNotice();
  await acceptNotice(person.api);
  return person;
}

/** Accepts the current privacy notice through the real consent endpoints (the 005a consent flow). */
async function acceptNotice(api: Api): Promise<void> {
  const current = await api.get("/api/consents/current");
  expect(current.status).toBe(200);
  for (const consent of current.body) {
    const res = await api.post("/api/consents", {
      consentKey: consent.consentKey,
      textVersion: consent.textVersion,
      accepted: true,
    });
    expect(res.status).toBe(201);
  }
}

/**
 * Starts an attempt the way the web does (contract 0.8.0-draft, D36): the gate is read from
 * getParticipantAudience and its `assessmentVersionId` goes back with the start. A body that already
 * names a version (or a caller the gates refuse, who cannot read the audience) is sent as given.
 */
const start = async (api: Api, body: unknown = { ageBand: "25-34", sex: "m" }) => {
  let payload = body;
  if (payload && typeof payload === "object" && !("assessmentVersionId" in payload)) {
    const audience = await api.get("/api/assessment/audience");
    if (audience.status === 200) {
      payload = { ...(payload as object), assessmentVersionId: audience.body.assessmentVersionId };
    }
  }
  return api.post("/api/assessment/attempts", payload);
};

const itemsOf = (api: Api, attemptId: string) =>
  api.get(`/api/assessment/attempts/${attemptId}/items`);

const save = (api: Api, attemptId: string, answers: unknown) =>
  api.put(`/api/assessment/attempts/${attemptId}/items`, { answers });

const submit = (api: Api, attemptId: string) =>
  api.post(`/api/assessment/attempts/${attemptId}/submit`, {});

/**
 * The demo case as a save batch, keyed exactly as the item list is.
 *
 * `single.sex` and `single.age` are not items: the gate collected them at start (the attempt's `sex`
 * is injected into the evaluation, the age band is recorded on the attempt). Everything else the
 * demo case answers is an item, `multi.tod` included since D33 declared its codes.
 */
function batch(caseIndex: number): { itemKey: string; value: unknown }[] {
  const demoCase = version.demoCases?.[caseIndex];
  if (!demoCase) throw new Error(`no demo case ${caseIndex}`);
  const answers = expandDemoCase(version, demoCase);
  const rows: { itemKey: string; value: unknown }[] = [];
  for (const [key, value] of Object.entries(answers.severity))
    rows.push({ itemKey: `severity.${key}`, value });
  for (const [key, value] of Object.entries(answers.impact))
    rows.push({ itemKey: `impact.${key}`, value });
  for (const [key, value] of Object.entries(answers.icd))
    rows.push({ itemKey: `icd.${key}`, value });
  for (const [key, value] of Object.entries(answers.moral))
    rows.push({ itemKey: `moral.${key}`, value });
  for (const [key, value] of Object.entries(answers.single)) {
    if (key === "sex" || key === "age") continue;
    // `ready` is served as a scale now; a scale item takes a number, so the case's numeric code
    // is sent as one — exactly what the client would send from the item list.
    if (key === "ready") {
      rows.push({ itemKey: `single.${key}`, value: Number(value) });
      continue;
    }
    rows.push({ itemKey: `single.${key}`, value });
  }
  for (const [key, value] of Object.entries(answers.multi)) {
    rows.push({ itemKey: `multi.${key}`, value });
  }
  return rows;
}

/** Starts an attempt for one demo case and answers it completely (sex from the case). */
async function answeredAttempt(api: Api, caseIndex: number): Promise<string> {
  const sex = version.demoCases?.[caseIndex]?.sel.sex ?? "m";
  const started = await start(api, { ageBand: "25-34", sex });
  expect(started.status).toBe(201);
  const attemptId = started.body.attemptId as string;
  const saved = await save(api, attemptId, batch(caseIndex));
  expect(saved.status).toBe(200);
  return attemptId;
}

const count = async (table: string): Promise<number> => {
  const rows = await sql(`SELECT count(*)::int AS n FROM ${table}`);
  return rows[0]?.n as number;
};

const clinicalRows = async () => ({
  attempts: await count("clinical.assessment_attempt"),
  responses: await count("clinical.assessment_response"),
  profiles: await count("clinical.case_profile"),
  planItems: await count("clinical.plan_item"),
  pathways: await count("clinical.subject_pathway"),
  audits: await count("identity.audit_log"),
});

beforeAll(async () => {
  await resetDatabase();
  // Participants mode: the surface exists and `user` accounts are exercised (ARENA-005a).
  app = await bootApp(undefined, { env: { REVIEW_BUILD: "false" } });
});

beforeEach(async () => {
  app.get(RateLimiter).reset();
  await sql(
    `TRUNCATE identity.account, identity.invite, identity.session, identity.audit_log, identity.consent, identity.role_grant CASCADE`,
  );
  await sql(
    `TRUNCATE clinical.assessment_version, clinical.assessment_attempt, clinical.review_comment,
            clinical.assessment_response, clinical.case_profile, clinical.plan_item,
            clinical.subject_pathway, clinical.content_approval CASCADE`,
  );
  await seedVersion();
});

afterAll(async () => {
  await app?.close();
});

describe("POST /api/assessment/attempts (startSelfAssessment)", () => {
  it("401 without a session, and nothing is created", async () => {
    const res = await client(app).post("/api/assessment/attempts", {
      ageBand: "25-34",
      sex: "m",
    });
    expect(res.status).toBe(401);
    expect(await count("clinical.assessment_attempt")).toBe(0);
  });

  it("201 pins the version published now and records the gate values", async () => {
    const person = await participant();
    const res = await start(person.api, { ageBand: "18-24", sex: "f" });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      assessmentVersionId: "assessment-v0",
      status: "in_progress",
      submittedAt: null,
      previousAttemptId: null,
      answeredItems: 0,
      isMock: false,
    });
    expect(res.body.attemptId).toMatch(/^[\da-f-]{36}$/);
    expect(res.body.totalItems).toBeGreaterThan(50);

    const rows = await sql(
      `SELECT subject_id, assessment_version_id, sex, age_band, status, is_mock
         FROM clinical.assessment_attempt WHERE id = $1::uuid`,
      [res.body.attemptId],
    );
    expect(rows[0]).toMatchObject({
      subject_id: person.subjectId,
      assessment_version_id: "assessment-v0",
      sex: "f",
      age_band: "18-24",
      status: "in_progress",
      is_mock: false,
    });
  });

  it("403 UNDER_18 and stores nothing at all — no attempt, answer, profile, pathway or audit row", async () => {
    const person = await participant();
    const before = await clinicalRows();

    const res = await start(person.api, { ageBand: "under-18", sex: "m" });

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ type: "about:blank", status: 403, code: "UNDER_18" });
    expect(await clinicalRows()).toEqual(before);
  });

  it("checks under-18 before the ageBand/sex validation (the block wins over the 422)", async () => {
    const person = await participant();
    const res = await start(person.api, { ageBand: "under-18", sex: "not-a-sex" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("UNDER_18");
  });

  it("422 for an ageBand the pinned version does not offer, and nothing is stored", async () => {
    const person = await participant();
    const before = await clinicalRows();
    const res = await start(person.api, { ageBand: "12-17", sex: "m" });
    expect(res.status).toBe(422);
    expect(res.body.status).toBe(422);
    expect(await clinicalRows()).toEqual(before);
  });

  it("422 for a sex the pinned version does not offer, and nothing is stored", async () => {
    const person = await participant();
    const before = await clinicalRows();
    const res = await start(person.api, { ageBand: "25-34", sex: "x" });
    expect(res.status).toBe(422);
    expect(await clinicalRows()).toEqual(before);
  });

  it("422 when a gate value is missing", async () => {
    const person = await participant();
    expect((await start(person.api, { sex: "m" })).status).toBe(422);
    expect((await start(person.api, { ageBand: "25-34" })).status).toBe(422);
    expect(await count("clinical.assessment_attempt")).toBe(0);
  });

  it("pins the version at start: publishing later never changes the attempt", async () => {
    const person = await participant();
    const started = await start(person.api, { ageBand: "25-34", sex: "m" });
    const attemptId = started.body.attemptId as string;
    const before = await itemsOf(person.api, attemptId);

    const changed = withPayload((payload) => {
      const severity = payload.severity as { dimensions: { items: string[] }[] };
      severity.dimensions[0]!.items = ["نص بديل للاختبار"];
    });
    await publishNewVersion("assessment-v1-test", changed);

    const after = await itemsOf(person.api, attemptId);
    expect(after.body.assessmentVersionId).toBe("assessment-v0");
    expect(after.body.items).toEqual(before.body.items);
    expect(after.body.items).toContainEqual(
      expect.objectContaining({
        itemKey: SALIENCE,
        text: version.severity.dimensions[0]?.items[0],
      }),
    );

    // …and the answers saved on it are validated against the pinned version too.
    const saved = await save(person.api, attemptId, [{ itemKey: "single.spend", value: "free" }]);
    expect(saved.status).toBe(200);
  });
});

describe("GET /api/assessment/attempts (listSelfAssessmentAttempts)", () => {
  it("401 without a session", async () => {
    expect((await client(app).get("/api/assessment/attempts")).status).toBe(401);
  });

  it("returns only the caller's own participant attempts, most recent first", async () => {
    const mine = await participant();
    const other = await participant();
    const first = await start(mine.api, { ageBand: "25-34", sex: "m" });
    const second = await start(mine.api, { ageBand: "25-34", sex: "m" });
    await start(other.api, { ageBand: "25-34", sex: "m" });

    const res = await mine.api.get("/api/assessment/attempts");
    expect(res.status).toBe(200);
    expect(res.body.map((entry: { attemptId: string }) => entry.attemptId)).toEqual([
      second.body.attemptId,
      first.body.attemptId,
    ]);
    expect(res.body.every((entry: { isMock: boolean }) => entry.isMock === false)).toBe(true);
  });

  it("reports the progress of each attempt", async () => {
    const person = await participant();
    const started = await start(person.api, { ageBand: "25-34", sex: "m" });
    const attemptId = started.body.attemptId as string;
    await save(person.api, attemptId, [{ itemKey: SALIENCE, value: 4 }]);

    const res = await person.api.get("/api/assessment/attempts");
    expect(res.body[0]).toMatchObject({
      attemptId,
      answeredItems: 1,
      totalItems: started.body.totalItems,
      status: "in_progress",
    });
  });
});

describe("GET /api/assessment/attempts/{id}/items (listAttemptItems)", () => {
  it("401 without a session", async () => {
    const res = await client(app).get(
      "/api/assessment/attempts/00000000-0000-0000-0000-000000000000/items",
    );
    expect(res.status).toBe(401);
  });

  it("200 serves the pinned version's items in order, with the answers so far", async () => {
    const person = await participant();
    const started = await start(person.api, { ageBand: "25-34", sex: "m" });
    const attemptId = started.body.attemptId as string;
    await save(person.api, attemptId, [{ itemKey: "icd.i2", value: 2 }]);

    const res = await itemsOf(person.api, attemptId);
    expect(res.status).toBe(200);
    expect(res.body.attemptId).toBe(attemptId);
    expect(res.body.assessmentVersionId).toBe("assessment-v0");
    expect(res.body.answers).toEqual([{ itemKey: "icd.i2", value: 2 }]);

    const items = res.body.items as {
      itemKey: string;
      itemType: string;
      section: string;
      kind: string;
      text: string;
      required: boolean;
      scale?: { min: number; max: number };
      options?: { value: string; label: string }[];
    }[];
    expect(items[0]).toMatchObject({
      itemType: "item",
      section: "severity",
      kind: "scale",
      required: true,
      scale: { min: 1, max: 7 },
      text: version.severity.dimensions[0]?.items[0],
    });
    // Scale items carry `scale` and never `options`; choice items the other way round.
    for (const item of items) {
      if (item.kind === "scale") {
        expect(item.options).toBeUndefined();
        expect(item.scale).toBeDefined();
      } else {
        expect(item.scale).toBeUndefined();
        expect(item.options?.length).toBeGreaterThan(0);
      }
    }
    expect(items.map((item) => item.itemKey)).toContain("icd.i2");
    expect(items.map((item) => item.itemKey)).toContain("multi.ch");
    expect(res.body.missingItemKeys).toContain(SALIENCE);
    expect(res.body.missingItemKeys).not.toContain("multi.ch");
  });

  it("resolves {m, f} wording on the server, by the attempt's sex", async () => {
    // The seeded wording is a plain string, so a version that declares a variant is published here.
    const variant = withPayload((payload) => {
      const severity = payload.severity as {
        dimensions: { items: (string | { m: string; f: string })[] }[];
      };
      severity.dimensions[0]!.items[0] = { m: "صيغة المذكر", f: "صيغة المؤنث" };
    });
    await publishNewVersion("assessment-v1-wording", variant);

    const male = await participant();
    const female = await participant();
    const maleAttempt = await start(male.api, { ageBand: "25-34", sex: "m" });
    const femaleAttempt = await start(female.api, { ageBand: "25-34", sex: "f" });

    const maleItems = await itemsOf(male.api, maleAttempt.body.attemptId);
    const femaleItems = await itemsOf(female.api, femaleAttempt.body.attemptId);
    const textOf = (res: { body: { items: { itemKey: string; text: string }[] } }) =>
      res.body.items.find((item) => item.itemKey === SALIENCE)?.text;

    expect(textOf(maleItems)).toBe("صيغة المذكر");
    expect(textOf(femaleItems)).toBe("صيغة المؤنث");
    // The client always receives a string, never the variant object.
    expect(typeof textOf(femaleItems)).toBe("string");
  });

  it("404 for another subject's attempt — never 403, and no existence leak", async () => {
    const owner = await participant();
    const stranger = await participant();
    const started = await start(owner.api, { ageBand: "25-34", sex: "m" });
    const attemptId = started.body.attemptId as string;

    const res = await itemsOf(stranger.api, attemptId);
    expect(res.status).toBe(404);
    expect(res.body.status).toBe(404);
    expect(res.body.code).toBeUndefined();

    // An unknown id answers exactly the same way as a known one that is not the caller's.
    const unknown = await itemsOf(stranger.api, "11111111-1111-4111-8111-111111111111");
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual(res.body);
  });

  it("404 for a malformed id", async () => {
    // Contract 0.7.0-draft: participation 404s only for a participant. A staff account is refused
    // with PARTICIPANT_ONLY before any lookup, so a reviewer can never get a 404 here.
    const person = await participant();
    expect((await itemsOf(person.api, "not-a-uuid")).status).toBe(404);
  });
});

describe("PUT /api/assessment/attempts/{id}/items (saveAttemptAnswers)", () => {
  it("401 without a session", async () => {
    const res = await client(app).put(
      "/api/assessment/attempts/00000000-0000-0000-0000-000000000000/items",
      { answers: [] },
    );
    expect(res.status).toBe(401);
  });

  it("saves a partial batch, is repeatable, and updates a value given twice", async () => {
    const person = await participant();
    const attemptId = (await start(person.api, { ageBand: "25-34", sex: "m" })).body.attemptId;

    expect(
      (
        await save(person.api, attemptId, [
          { itemKey: SALIENCE, value: 3 },
          { itemKey: "multi.ch", value: ["tube", "social"] },
        ])
      ).status,
    ).toBe(200);
    expect((await save(person.api, attemptId, [{ itemKey: SALIENCE, value: 6 }])).status).toBe(200);

    const res = await itemsOf(person.api, attemptId);
    expect(res.body.answers).toEqual(
      expect.arrayContaining([
        { itemKey: SALIENCE, value: 6 },
        { itemKey: "multi.ch", value: ["tube", "social"] },
      ]),
    );
    expect(await count("clinical.assessment_response")).toBe(2);
  });

  it("404 for another subject's attempt and nothing is written", async () => {
    const owner = await participant();
    const stranger = await participant();
    const attemptId = (await start(owner.api, { ageBand: "25-34", sex: "m" })).body.attemptId;

    const res = await save(stranger.api, attemptId, [{ itemKey: "icd.i2", value: 1 }]);
    expect(res.status).toBe(404);
    expect(await count("clinical.assessment_response")).toBe(0);
  });

  it("422 ANSWER_REJECTED refuses the whole batch and names every rejected key", async () => {
    const person = await participant();
    const attemptId = (await start(person.api, { ageBand: "25-34", sex: "m" })).body.attemptId;

    const res = await save(person.api, attemptId, [
      { itemKey: SALIENCE, value: 4 },
      { itemKey: "single.mar", value: "not-a-code" },
      { itemKey: SALIENCE_2, value: 9 },
      { itemKey: "multi.ch", value: ["tube", "tube"] },
      { itemKey: UNKNOWN_ITEM, value: 1 },
      { itemKey: "multi.tod", value: ["night", "nope"] },
    ]);

    expect(res.status).toBe(422);
    expect(res.body).toEqual({
      type: "about:blank",
      title: "answers rejected",
      status: 422,
      code: "ANSWER_REJECTED",
      detail: "The batch was refused as a whole; no answer was saved.",
      items: ["single.mar", SALIENCE_2, "multi.ch", UNKNOWN_ITEM, "multi.tod"],
    });
    // Nothing from the same batch was saved, including the one valid answer it carried.
    expect(await count("clinical.assessment_response")).toBe(0);
  });

  it("validates each answer against its kind (scale range, single code, multi set)", async () => {
    const person = await participant();
    const attemptId = (await start(person.api, { ageBand: "25-34", sex: "m" })).body.attemptId;

    for (const value of [0, 8, 2.5, "4", null, [4]]) {
      const res = await save(person.api, attemptId, [{ itemKey: SALIENCE, value }]);
      expect(res.status).toBe(422);
      expect(res.body.items).toEqual([SALIENCE]);
    }
    for (const value of ["nope", 3, null, ["sub"]]) {
      const res = await save(person.api, attemptId, [{ itemKey: "single.spend", value }]);
      expect(res.status).toBe(422);
    }
    for (const value of ["tube", ["nope"], ["tube", "tube"], null]) {
      const res = await save(person.api, attemptId, [{ itemKey: "multi.ch", value }]);
      expect(res.status).toBe(422);
    }
    expect(await count("clinical.assessment_response")).toBe(0);
  });

  it("names an entry that carries no itemKey by its position", async () => {
    const person = await participant();
    const attemptId = (await start(person.api, { ageBand: "25-34", sex: "m" })).body.attemptId;

    const res = await save(person.api, attemptId, [{ itemKey: "icd.i1", value: 1 }, { value: 2 }]);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe("ANSWER_REJECTED");
    expect(res.body.items).toEqual(["answers[1]"]);
    expect(await count("clinical.assessment_response")).toBe(0);
  });

  it("400 when `answers` is not a list at all (a malformed request, not a rejected batch)", async () => {
    const person = await participant();
    const attemptId = (await start(person.api, { ageBand: "25-34", sex: "m" })).body.attemptId;

    const res = await person.api.put(`/api/assessment/attempts/${attemptId}/items`, {
      answers: "icd.i1=1",
    });
    expect(res.status).toBe(400);
    expect(res.body.status).toBe(400);
    expect(await count("clinical.assessment_response")).toBe(0);
  });

  it("409 ATTEMPT_SUBMITTED once the attempt is submitted, and the items stay readable", async () => {
    const person = await participant();
    const attemptId = await answeredAttempt(person.api, 0);
    expect((await submit(person.api, attemptId)).status).toBe(200);

    const res = await save(person.api, attemptId, [{ itemKey: "icd.i2", value: 1 }]);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ status: 409, code: "ATTEMPT_SUBMITTED" });

    // Reading the answered questionnaire after submit is allowed (the contract sets no 409 here).
    const items = await itemsOf(person.api, attemptId);
    expect(items.status).toBe(200);
    expect(items.body.answers.length).toBe(batch(0).length);
    expect(items.body.missingItemKeys).toEqual([]);
  });

  it("409 ATTEMPT_CLOSED for an attempt that was closed without being submitted", async () => {
    const person = await participant();
    const attemptId = (await start(person.api, { ageBand: "25-34", sex: "m" })).body.attemptId;
    await sql(
      `UPDATE clinical.assessment_attempt SET status = 'abandoned', completed_at = now() WHERE id = $1::uuid`,
      [attemptId],
    );

    for (const res of [
      await save(person.api, attemptId, [{ itemKey: "icd.i1", value: 1 }]),
      await submit(person.api, attemptId),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("ATTEMPT_CLOSED");
      // The contract names the closed case explicitly: the problem carries the code that pins it.
      conformsTo("AttemptClosedProblem", res.body, "closed attempt 409");
    }
  });
});

describe("POST /api/assessment/attempts/{id}/submit (submitSelfAssessment)", () => {
  it("401 without a session", async () => {
    const res = await client(app).post(
      "/api/assessment/attempts/00000000-0000-0000-0000-000000000000/submit",
      {},
    );
    expect(res.status).toBe(401);
  });

  it("409 ATTEMPT_INCOMPLETE names the required items still unanswered, and stores no profile", async () => {
    const person = await participant();
    const attemptId = (await start(person.api, { ageBand: "25-34", sex: "m" })).body.attemptId;
    await save(person.api, attemptId, [{ itemKey: SALIENCE, value: 4 }]);

    const res = await submit(person.api, attemptId);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("ATTEMPT_INCOMPLETE");
    expect(res.body.items[0]).toBe(SALIENCE_2);
    expect(res.body.items).not.toContain(SALIENCE);
    // Optional multi-selects are never listed: leave them empty and the attempt is still complete.
    expect(res.body.items).not.toContain("multi.ch");
    expect(await count("clinical.case_profile")).toBe(0);
    expect(await count("clinical.subject_pathway")).toBe(0);
  });

  it("200 reproduces golden case 0 exactly, participant-shaped (no rawMatchedRules)", async () => {
    const person = await participant();
    const attemptId = await answeredAttempt(person.api, 0);

    const res = await submit(person.api, attemptId);
    expect(res.status).toBe(200);

    const expected = goldenCase(0);
    const profile = await sql(
      `SELECT stage, ladder, distress_source, scores, raw_matched_rule_ids
         FROM clinical.case_profile WHERE attempt_id = $1::uuid`,
      [attemptId],
    );

    expect(res.body).toMatchObject({
      attemptId,
      assessmentVersionId: "assessment-v0",
      pathwayState: "SELF_GUIDED",
      referral: null,
      approvalStatus: "experimental",
      stage: 2,
      ladder: 2,
      distressSource: "dys",
    });
    expect(res.body.rawMatchedRules).toBeUndefined();
    expect(Object.keys(res.body).sort()).toEqual(
      [
        "approvalStatus",
        "assessmentVersionId",
        "attemptId",
        "distressSource",
        "labels",
        "ladder",
        "matchedRules",
        "pathwayState",
        "plan",
        "referral",
        "scores",
        "stage",
      ].sort(),
    );

    // Labels (contract 0.8.0-draft) are verbatim from the pinned version, never the client's copy.
    const seed = JSON.parse(
      readFileSync(path.resolve(__dirname, "../../../../data/assessment-v0.json"), "utf8"),
    ) as {
      stages: Record<string, string[]>;
      distressSource: Record<string, string>;
      severity: { dimensions: { key: string; title: string }[] };
      impact: { domains: { key: string; title: string }[] };
    };
    expect(res.body.labels.stage).toBe(seed.stages["2"]?.[1]);
    expect(res.body.labels.distressSource).toBe(seed.distressSource.dys);
    for (const dimension of seed.severity.dimensions) {
      expect(res.body.labels.scores[dimension.key]).toBe(dimension.title);
    }
    for (const domain of seed.impact.domains) {
      expect(res.body.labels.scores[`impact.${domain.key}`]).toBe(domain.title);
    }
    expect(res.body.labels.scores.total).toBeUndefined();

    // Scores and fired rules agree with the reference outputs of the prototype.
    expect(res.body.scores.total).toBe(expected.total);
    expect(res.body.scores.impTotal).toBe(expected.impTotal);
    expect(res.body.matchedRules.map((rule: { ruleId: string }) => rule.ruleId)).toEqual(
      expected.rules,
    );
    expect(profile[0]).toMatchObject({
      stage: expected.stage,
      ladder: expected.ladder,
      distress_source: expected.path,
      raw_matched_rule_ids: expected.rules,
    });

    // The plan is the assembled one: basePlan for the stage plus the fired rules' phases.
    const sources = (res.body.plan as { items: { source: string }[] }[]).flatMap((phase) =>
      phase.items.map((item) => item.source),
    );
    expect(sources).toContain("basePlan:2");
    expect(sources).toContain("rule:R08");

    // Plan items are persisted, with a status, without copying clinical wording into clinical rows.
    const planItems = await sql(
      `SELECT phase, item_index, source, status FROM clinical.plan_item WHERE attempt_id = $1::uuid ORDER BY phase, item_index`,
      [attemptId],
    );
    expect(planItems.length).toBe(sources.length);
    expect(new Set(planItems.map((row) => row.status))).toEqual(new Set(["pending"]));
    expect(planItems.map((row) => row.source)).toEqual(sources);
  });

  it("200 for golden case 1 is REFERRAL_ACTIVE: referral only, plan null, no profile fields", async () => {
    const person = await participant();
    const attemptId = await answeredAttempt(person.api, 1);

    const res = await submit(person.api, attemptId);
    expect(res.status).toBe(200);
    expect(res.body.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(res.body.plan).toBeNull();
    expect(res.body.referral.ruleIds.sort()).toEqual(["R03", "R05"]);
    // Urgency is read from the pinned version's `pathway.urgentRules` (R01, R02), not from "a
    // referral happened": R03/R05 refer without an urgent alert.
    expect(res.body.referral.urgent).toBe(false);
    // The referral variant carries no profile fields at all (additionalProperties: false).
    expect(res.body.stage).toBeUndefined();
    expect(res.body.scores).toBeUndefined();
    expect(res.body.ladder).toBeUndefined();
    expect(res.body.distressSource).toBeUndefined();
    expect(res.body.rawMatchedRules).toBeUndefined();
    // Only the referral rules are shown; the self-guided recommendations are not sent.
    expect(res.body.matchedRules.map((rule: { ruleId: string }) => rule.ruleId).sort()).toEqual([
      "R03",
      "R05",
    ]);
  });

  it("200 for golden cases 2 and 3, unchanged", async () => {
    const person = await participant();
    const case2 = await answeredAttempt(person.api, 2);
    const result2 = await submit(person.api, case2);
    expect(result2.body).toMatchObject({
      stage: 1,
      distressSource: "moral",
      pathwayState: "SELF_GUIDED",
    });
    expect(result2.body.scores.total).toBe(30);
    expect(result2.body.matchedRules.map((rule: { ruleId: string }) => rule.ruleId)).toEqual([
      "R06",
      "R11",
      "R14",
    ]);

    const case3 = await answeredAttempt(person.api, 3);
    const result3 = await submit(person.api, case3);
    expect(result3.body).toMatchObject({
      stage: 2,
      distressSource: "dys",
      pathwayState: "SELF_GUIDED",
    });
    expect(result3.body.scores.total).toBe(66);
    // The unchanged golden set: R13 fires on `tod: ["night"]` (declared by D33), and R21 is the sex
    // rule, reading the gate value recorded at start.
    expect(result3.body.matchedRules.map((rule: { ruleId: string }) => rule.ruleId)).toEqual(
      goldenCase(3).rules,
    );
    expect(goldenCase(3).rules).toContain("R13");
  });

  it("200 marks the referral urgent only when R01/R02 fired", async () => {
    const person = await participant();
    const started = await start(person.api, { ageBand: "25-34", sex: "m" });
    const attemptId = started.body.attemptId as string;
    // The same profile as case 0, with the illegal-content category ticked: R02 must fire and the
    // alert must be urgent (AGENTS §9 — no self-guided path for this).
    const rows = batch(0).map((row) =>
      row.itemKey === "multi.cat" ? { itemKey: row.itemKey, value: ["main", "minors"] } : row,
    );
    expect((await save(person.api, attemptId, rows)).status).toBe(200);

    const res = await submit(person.api, attemptId);
    expect(res.status).toBe(200);
    expect(res.body.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(res.body.plan).toBeNull();
    expect(res.body.referral.urgent).toBe(true);
    expect(res.body.referral.ruleIds).toContain("R02");
    expect(res.body.referral.texts.length).toBe(res.body.referral.ruleIds.length);
  });

  it("404 for another subject's attempt", async () => {
    const owner = await participant();
    const stranger = await participant();
    const attemptId = await answeredAttempt(owner.api, 0);
    expect((await submit(stranger.api, attemptId)).status).toBe(404);
    expect(await count("clinical.case_profile")).toBe(0);
  });

  it("is idempotent: a repeat submit stores nothing new and never re-evaluates", async () => {
    const person = await participant();
    const attemptId = await answeredAttempt(person.api, 0);
    const first = await submit(person.api, attemptId);
    const auditsAfterFirst = await count("identity.audit_log");

    // A newer version is published between the two submits: the stored profile must not move.
    const changed = withPayload((payload) => {
      const thresholds = payload.thresholds as Record<string, string>;
      thresholds.stage2 = "total>=10";
    });
    await publishNewVersion("assessment-v1-test", changed);

    const planItemsAfterFirst = await count("clinical.plan_item");
    const second = await submit(person.api, attemptId);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(await count("clinical.case_profile")).toBe(1);
    expect(await count("clinical.plan_item")).toBe(planItemsAfterFirst);
    expect(await count("identity.audit_log")).toBe(auditsAfterFirst);
    expect(
      (
        await sql(`SELECT status FROM clinical.assessment_attempt WHERE id = $1::uuid`, [attemptId])
      )[0]?.status,
    ).toBe("submitted");
  });

  it("serialises concurrent submits: one evaluation, one stored profile, one audit event", async () => {
    const person = await participant();
    const attemptId = await answeredAttempt(person.api, 1);

    const [first, second] = await Promise.all([
      submit(person.api, attemptId),
      submit(person.api, attemptId),
    ]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.body).toEqual(first.body);
    expect(await count("clinical.case_profile")).toBe(1);
    expect(
      (
        await sql(
          `SELECT count(*)::int AS n FROM identity.audit_log WHERE action = 'attempt.submitted'`,
        )
      )[0]?.n,
    ).toBe(1);
    expect(
      (
        await sql(
          `SELECT count(*)::int AS n FROM clinical.subject_pathway WHERE state = 'REFERRAL_ACTIVE'`,
        )
      )[0]?.n,
    ).toBe(1);
  });

  it("rebuilds the response from the LIVE pathway, so an earlier plan never comes back", async () => {
    const person = await participant();
    const selfGuided = await answeredAttempt(person.api, 0);
    const first = await submit(person.api, selfGuided);
    expect(first.body.pathwayState).toBe("SELF_GUIDED");
    expect(first.body.plan.length).toBeGreaterThan(0);

    // A second attempt activates the referral for the subject.
    const referred = await answeredAttempt(person.api, 1);
    await submit(person.api, referred);

    // Re-submitting the earlier attempt is not a replay: it now reports the referral, plan null.
    const replay = await submit(person.api, selfGuided);
    expect(replay.status).toBe(200);
    expect(replay.body.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(replay.body.plan).toBeNull();
    expect(replay.body.referral.ruleIds.sort()).toEqual(["R03", "R05"]);
    expect(replay.body.attemptId).toBe(selfGuided);
    // …and nothing new was stored for it: one profile per submitted attempt, still two in total.
    expect(await count("clinical.case_profile")).toBe(2);
    expect(
      (
        await sql(
          `SELECT count(*)::int AS n FROM clinical.case_profile WHERE attempt_id = $1::uuid`,
          [selfGuided],
        )
      )[0]?.n,
    ).toBe(1);
  });
});

describe("GET /api/assessment/result (getCurrentSelfAssessmentResult)", () => {
  it("401 without a session", async () => {
    expect((await client(app).get("/api/assessment/result")).status).toBe(401);
  });

  it("404 when the caller has never submitted an attempt", async () => {
    const person = await participant();
    expect((await person.api.get("/api/assessment/result")).status).toBe(404);
    await start(person.api, { ageBand: "25-34", sex: "m" });
    expect((await person.api.get("/api/assessment/result")).status).toBe(404);
  });

  it("200 returns the latest submitted attempt, participant-shaped", async () => {
    const person = await participant();
    await submit(person.api, await answeredAttempt(person.api, 0));
    const latest = await answeredAttempt(person.api, 2);
    const submitted = await submit(person.api, latest);

    const res = await person.api.get("/api/assessment/result");
    expect(res.status).toBe(200);
    expect(res.body).toEqual(submitted.body);
    expect(res.body.rawMatchedRules).toBeUndefined();
    expect(res.body.attemptId).toBe(latest);
  });
});

/** Contract 0.8.0-draft (D36): the gate the participant sees, verbatim from the active version. */
describe("GET /api/assessment/audience (getParticipantAudience)", () => {
  it("401 without a session", async () => {
    expect((await client(app).get("/api/assessment/audience")).status).toBe(401);
  });

  it("200 serves the active version's gate wording verbatim, uncached, writing nothing", async () => {
    const person = await participant();
    const before = await clinicalRows();
    const res = await person.api.get("/api/assessment/audience");
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    conformsTo("ParticipantAudience", res.body, "audience 200");

    const audience = (
      version as unknown as {
        audience: {
          ageQuestion: string;
          sexQuestion: string;
          ageBands: string[];
          sex: string[];
          ageBandLabels: Record<string, string>;
          sexLabels: Record<string, string>;
          under18Label: string;
        };
      }
    ).audience;
    expect(res.body).toEqual({
      assessmentVersionId: "assessment-v0",
      ageQuestion: audience.ageQuestion,
      sexQuestion: audience.sexQuestion,
      ageBands: audience.ageBands.map((value) => ({
        value,
        label: audience.ageBandLabels[value],
      })),
      sex: audience.sex.map((value) => ({ value, label: audience.sexLabels[value] })),
      under18: { value: "under-18", label: audience.under18Label },
    });
    expect(await clinicalRows()).toEqual(before);
  });

  it("every adult choice it offers is accepted by start, exactly as offered", async () => {
    const person = await participant();
    const audience = (await person.api.get("/api/assessment/audience")).body as {
      assessmentVersionId: string;
      ageBands: { value: string }[];
      sex: { value: string }[];
    };
    for (const band of audience.ageBands) {
      for (const sex of audience.sex) {
        const res = await person.api.post("/api/assessment/attempts", {
          assessmentVersionId: audience.assessmentVersionId,
          ageBand: band.value,
          sex: sex.value,
        });
        expect(res.status, `${band.value}/${sex.value}`).toBe(201);
      }
    }
  });

  it("names the version a start would pin now, after a publish", async () => {
    const person = await participant();
    await publishNewVersion(
      "assessment-v1-gate",
      withPayload(() => undefined),
    );
    const res = await person.api.get("/api/assessment/audience");
    expect(res.status).toBe(200);
    expect(res.body.assessmentVersionId).toBe("assessment-v1-gate");
  });
});

/** D36: a start is bound to the audience the participant saw; a stale one writes nothing. */
describe("startSelfAssessment is bound to the audience version (D36)", () => {
  it("422 when assessmentVersionId is missing or blank, writing nothing", async () => {
    const person = await participant();
    const before = await clinicalRows();
    for (const body of [
      { ageBand: "25-34", sex: "m", assessmentVersionId: "" },
      { ageBand: "25-34", sex: "m", assessmentVersionId: "   " },
    ]) {
      const res = await person.api.post("/api/assessment/attempts", body);
      expect(res.status).toBe(422);
    }
    // The helper adds the version only when the key is absent; send the bare body directly.
    const bare = await person.api.post("/api/assessment/attempts", { ageBand: "25-34", sex: "m" });
    expect(bare.status).toBe(422);
    expect(await clinicalRows()).toEqual(before);
  });

  it("409 AUDIENCE_STALE when a version was published after the gate, writing nothing", async () => {
    const person = await participant();
    const seen = await person.api.get("/api/assessment/audience");
    await publishNewVersion(
      "assessment-v1-gate",
      withPayload(() => undefined),
    );
    const before = await clinicalRows();

    const res = await person.api.post("/api/assessment/attempts", {
      assessmentVersionId: seen.body.assessmentVersionId,
      ageBand: "25-34",
      sex: "m",
    });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ status: 409, code: "AUDIENCE_STALE" });
    conformsTo("AudienceStaleProblem", res.body, "start 409 stale");
    expect(await clinicalRows()).toEqual(before);

    // Loading the gate again and confirming starts on the new version.
    const again = await start(person.api);
    expect(again.status).toBe(201);
    expect(again.body.assessmentVersionId).toBe("assessment-v1-gate");
  });

  it("UNDER_18 is still refused first, whatever version is sent", async () => {
    const person = await participant();
    const before = await clinicalRows();
    const res = await person.api.post("/api/assessment/attempts", {
      assessmentVersionId: "no-such-version",
      ageBand: "under-18",
      sex: "m",
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("UNDER_18");
    expect(await clinicalRows()).toEqual(before);
  });
});

/** Contract 0.8.0-draft: one of the caller's own submitted attempts, for server-side comparison. */
describe("GET /api/assessment/attempts/{id}/result (getSelfAssessmentAttemptResult)", () => {
  const resultOf = (api: Api, attemptId: string) =>
    api.get(`/api/assessment/attempts/${attemptId}/result`);

  it("401 without a session", async () => {
    expect((await resultOf(client(app), FOREIGN_ATTEMPT)).status).toBe(401);
  });

  it("404 for an unknown id, a malformed id and another participant's attempt alike", async () => {
    const owner = await participant();
    const theirs = await answeredAttempt(owner.api, 0);
    await submit(owner.api, theirs);
    const person = await participant();
    for (const id of [FOREIGN_ATTEMPT, "not-a-uuid", theirs]) {
      const res = await resultOf(person.api, id);
      expect(res.status, id).toBe(404);
    }
  });

  it("409 ATTEMPT_NOT_SUBMITTED for the caller's own attempt in progress", async () => {
    const person = await participant();
    const attemptId = await answeredAttempt(person.api, 0);
    const res = await resultOf(person.api, attemptId);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ status: 409, code: "ATTEMPT_NOT_SUBMITTED" });
    conformsTo("AttemptNotSubmittedProblem", res.body, "attempt result 409");
  });

  it("200 serves an earlier attempt as submitted, with labels, after a later one", async () => {
    const person = await participant();
    const first = await answeredAttempt(person.api, 0);
    const firstSubmitted = await submit(person.api, first);
    await submit(person.api, await answeredAttempt(person.api, 2));

    const res = await resultOf(person.api, first);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    conformsTo("ParticipantResult", res.body, "attempt result 200");
    expect(res.body.attemptId).toBe(first);
    expect(res.body.rawMatchedRules).toBeUndefined();
    // Same pathway as the current result: the LIVE state discriminates, not the state at submit.
    const current = await person.api.get("/api/assessment/result");
    expect(res.body.pathwayState).toBe(current.body.pathwayState);
    if (res.body.pathwayState === "SELF_GUIDED") {
      expect(res.body).toEqual(firstSubmitted.body);
      expect(res.body.labels.stage).toBeTruthy();
    }
  });

  it("follows the live pathway: an earlier self-guided result is withheld once referral is active", async () => {
    const person = await participant();
    const selfGuided = await answeredAttempt(person.api, 0);
    await submit(person.api, selfGuided);
    const referred = await answeredAttempt(person.api, 1);
    const referral = await submit(person.api, referred);
    expect(referral.body.pathwayState).toBe("REFERRAL_ACTIVE");

    const res = await resultOf(person.api, selfGuided);
    expect(res.status).toBe(200);
    expect(res.body.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(res.body.stage).toBeUndefined();
    expect(res.body.labels).toBeUndefined();
  });
});

/** D36: no participant success response may be stored by a browser or a shared cache. */
describe("every participant success response is Cache-Control: no-store (D36)", () => {
  it("sets no-store on all nine operations", async () => {
    const person = await participant();
    const seen: Record<string, string | undefined> = {};
    const record = (name: string, res: { status: number; headers: Record<string, unknown> }) => {
      const value = res.headers["cache-control"];
      expect(res.status, name).toBeLessThan(300);
      seen[name] = typeof value === "string" ? value : undefined;
    };

    record("getParticipantAudience", await person.api.get("/api/assessment/audience"));
    const started = await start(person.api, { ageBand: "25-34", sex: "m" });
    record("startSelfAssessment", started);
    const attemptId = started.body.attemptId as string;
    record("listSelfAssessmentAttempts", await person.api.get("/api/assessment/attempts"));
    record("listAttemptItems", await itemsOf(person.api, attemptId));
    record("saveAttemptAnswers", await save(person.api, attemptId, batch(0)));
    record("submitSelfAssessment", await submit(person.api, attemptId));
    record("getCurrentSelfAssessmentResult", await person.api.get("/api/assessment/result"));
    record(
      "getSelfAssessmentAttemptResult",
      await person.api.get(`/api/assessment/attempts/${attemptId}/result`),
    );
    record("startReassessment", await person.api.post("/api/assessment/reassessments", {}));

    expect(Object.keys(seen)).toHaveLength(9);
    for (const [name, value] of Object.entries(seen)) expect(value, name).toBe("no-store");
  });
});

/**
 * D36 upgrade check: publication validates only new versions, so an already-published legacy
 * (pre-questions) version is caught by participants-mode readiness instead. deploy.sh waits on
 * readiness, so the audience-driven flow is never enabled on it; publishing a compatible version
 * makes the same build ready, and attempts started earlier keep the version they pinned.
 */
describe("participants-mode readiness and the upgrade from an active legacy version (D36)", () => {
  const MIGRATIONS = readdirSync(path.join(__dirname, "..", "..", "prisma", "migrations"), {
    withFileTypes: true,
  })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const legacySeed = JSON.parse(
    readFileSync(
      path.resolve(__dirname, "../../../../tests/fixtures/assessment-v0-pre-questions.json"),
      "utf8",
    ),
  ) as Record<string, unknown>;

  beforeEach(async () => {
    await recordMigrations(MIGRATIONS);
  });

  it("is ready with a compatible active version", async () => {
    const res = await client(app).get("/api/health/ready");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "ok", migrations: "match", assessment: "compatible" });
    conformsTo("Health", res.body, "ready 200");
  });

  it("is 503 missing when no version is published", async () => {
    await sql(`TRUNCATE clinical.assessment_version CASCADE`);
    const res = await client(app).get("/api/health/ready");
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: "not_ready", assessment: "missing" });
  });

  it("is 503 incompatible on a legacy active version, then ready after a compatible publish, pins kept", async () => {
    await seedVersionWith({
      ...structuredClone(legacySeed),
      consents: structuredClone([...CONSENT_TEXTS]),
    });
    const ready = await client(app).get("/api/health/ready");
    expect(ready.status).toBe(503);
    expect(ready.body).toMatchObject({ status: "not_ready", assessment: "incompatible" });
    conformsTo("Health", ready.body, "ready 503");

    // An attempt that already pinned the legacy version (started before the upgrade).
    const person = await participant();
    const pinned = await person.api.post("/api/assessment/attempts", {
      assessmentVersionId: "assessment-v0",
      ageBand: "25-34",
      sex: "m",
    });
    expect(pinned.status).toBe(201);
    const before = await itemsOf(person.api, pinned.body.attemptId as string);

    await publishNewVersion("assessment-v1-upgrade", versionPayload() as Record<string, unknown>);
    const after = await client(app).get("/api/health/ready");
    expect(after.status).toBe(200);
    expect(after.body).toMatchObject({ status: "ok", assessment: "compatible" });

    // The flow now runs end to end on the new version…
    const audience = await person.api.get("/api/assessment/audience");
    expect(audience.status).toBe(200);
    expect(audience.body.assessmentVersionId).toBe("assessment-v1-upgrade");
    const fresh = await start(person.api);
    expect(fresh.status).toBe(201);
    expect(fresh.body.assessmentVersionId).toBe("assessment-v1-upgrade");

    // …and the earlier attempt keeps its legacy pin, unchanged.
    const kept = await itemsOf(person.api, pinned.body.attemptId as string);
    expect(kept.status).toBe(200);
    expect(kept.body.assessmentVersionId).toBe("assessment-v0");
    expect(kept.body.items).toEqual(before.body.items);
  });
});

describe("POST /api/assessment/reassessments (startReassessment)", () => {
  it("401 without a session", async () => {
    expect((await client(app).post("/api/assessment/reassessments", {})).status).toBe(401);
  });

  it("404 when there is no previous submitted attempt", async () => {
    const person = await participant();
    expect((await person.api.post("/api/assessment/reassessments", {})).status).toBe(404);
    await start(person.api, { ageBand: "25-34", sex: "m" });
    expect((await person.api.post("/api/assessment/reassessments", {})).status).toBe(404);
  });

  it("201 pins the version published now and links the previous attempt, carrying the gate over", async () => {
    const person = await participant();
    const previous = await answeredAttempt(person.api, 0);
    await submit(person.api, previous);

    const changed = withPayload((payload) => {
      (payload.meta as Record<string, unknown>).name = "assessment-v1-test";
    });
    await publishNewVersion("assessment-v1-test", changed);

    const res = await person.api.post("/api/assessment/reassessments", {});
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      assessmentVersionId: "assessment-v1-test",
      previousAttemptId: previous,
      status: "in_progress",
      isMock: false,
    });

    const rows = await sql(
      `SELECT sex, age_band FROM clinical.assessment_attempt WHERE id = $1::uuid`,
      [res.body.attemptId],
    );
    expect(rows[0]).toEqual({ sex: "m", age_band: "25-34" });
    // The older attempt keeps its own pin and its stored result.
    const older = await sql(
      `SELECT assessment_version_id, status FROM clinical.assessment_attempt WHERE id = $1::uuid`,
      [previous],
    );
    expect(older[0]).toEqual({ assessment_version_id: "assessment-v0", status: "submitted" });
  });

  it("201 is allowed while REFERRAL_ACTIVE, and its own result stays a referral", async () => {
    const person = await participant();
    await submit(person.api, await answeredAttempt(person.api, 1));

    const res = await person.api.post("/api/assessment/reassessments", {});
    expect(res.status).toBe(201);
    await save(person.api, res.body.attemptId, batch(2));
    const result = await submit(person.api, res.body.attemptId);
    expect(result.status).toBe(200);
    expect(result.body.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(result.body.plan).toBeNull();
  });

  it("409 REASSESSMENT_TOO_EARLY while a version's interval has not passed", async () => {
    const person = await participant();
    const previous = await answeredAttempt(person.api, 0);
    await submit(person.api, previous);

    const withInterval = withPayload((payload) => {
      payload.reassessmentMinDays = 30;
    });
    await publishNewVersion("assessment-v1-interval", withInterval);

    const tooEarly = await person.api.post("/api/assessment/reassessments", {});
    expect(tooEarly.status).toBe(409);
    expect(tooEarly.body.code).toBe("REASSESSMENT_TOO_EARLY");

    // Move the submission back beyond the interval: the same call is accepted.
    await sql(
      `UPDATE clinical.assessment_attempt SET completed_at = now() - interval '40 days' WHERE id = $1::uuid`,
      [previous],
    );
    expect((await person.api.post("/api/assessment/reassessments", {})).status).toBe(201);
  });
});

describe("referral activation on the real subject pathway (data-model §5)", () => {
  it("activates SubjectPathway at the subject, never under the mock key, and never exits", async () => {
    const person = await participant();
    const attemptId = await answeredAttempt(person.api, 1);
    await submit(person.api, attemptId);

    const rows = await sql(
      `SELECT subject_id, state, rule_ids, version_id, attempt_id FROM clinical.subject_pathway`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      subject_id: person.subjectId,
      state: "REFERRAL_ACTIVE",
      version_id: "assessment-v0",
      attempt_id: attemptId,
    });
    expect((rows[0]?.rule_ids as string[]).sort()).toEqual(["R03", "R05"]);

    // One-way: a later attempt of the same subject stays referred and gets no plan.
    const later = await answeredAttempt(person.api, 0);
    const laterResult = await submit(person.api, later);
    expect(laterResult.body.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(laterResult.body.plan).toBeNull();

    // The database refuses an exit even to a direct writer.
    await expect(
      sql(`UPDATE clinical.subject_pathway SET state = 'SELF_GUIDED' WHERE subject_id = $1::uuid`, [
        person.subjectId,
      ]),
    ).rejects.toThrow(/cannot leave REFERRAL_ACTIVE/);
  });

  it("keeps a reviewer's mock referral away from the participant's real pathway (#16)", async () => {
    await createInviteRow("reviewer", "rev2@example.invalid", "f".repeat(43));
    const reviewer = client(app);
    await reviewer.post(`/api/invites/${"f".repeat(43)}/accept`, {
      name: "rev",
      email: "rev2@example.invalid",
      password: STRONG_PASSWORD,
    });
    for (const consent of (await reviewer.get("/api/consents/current")).body as {
      consentKey: string;
      textVersion: string;
    }[]) {
      await reviewer.post("/api/consents", {
        consentKey: consent.consentKey,
        textVersion: consent.textVersion,
        accepted: true,
      });
    }
    const mock = await reviewer.post("/api/review/mock-cases/case-1/attempts", {});
    expect(mock.status).toBe(201);
    expect(
      (await reviewer.get(`/api/attempts/${mock.body.attemptId}/result`)).body.pathwayState,
    ).toBe("REFERRAL_ACTIVE");

    // A participant attempt on the same server is unaffected: it starts SELF_GUIDED.
    const person = await participant();
    const attemptId = await answeredAttempt(person.api, 0);
    const result = await submit(person.api, attemptId);
    expect(result.body.pathwayState).toBe("SELF_GUIDED");

    const pathway = await sql(
      `SELECT subject_id, state, attempt_id FROM clinical.subject_pathway WHERE subject_id = $1::uuid`,
      [person.subjectId],
    );
    expect(pathway[0]?.state).toBe("SELF_GUIDED");
    expect(pathway[0]?.attempt_id).toBeNull();
  });
});

describe("every participant response conforms to the frozen contract", () => {
  it("validates each body against the schema of the 005 block", async () => {
    const person = await participant();

    const started = await start(person.api, { ageBand: "25-34", sex: "m" });
    expect(started.status).toBe(201);
    conformsTo("AssessmentAttemptDetail", started.body, "start 201");
    const attemptId = started.body.attemptId as string;

    const list = await person.api.get("/api/assessment/attempts");
    expect(list.status).toBe(200);
    conformsTo(detailArray, list.body, "list 200");

    const items = await itemsOf(person.api, attemptId);
    expect(items.status).toBe(200);
    conformsTo("AttemptItems", items.body, "items 200");

    const saved = await save(person.api, attemptId, batch(0));
    expect(saved.status).toBe(200);
    conformsTo("AttemptItems", saved.body, "save 200");

    const rejected = await save(person.api, attemptId, [{ itemKey: "icd.i1", value: 99 }]);
    expect(rejected.status).toBe(422);
    conformsTo("AnswerRejectedProblem", rejected.body, "save 422");

    // A second, unfinished attempt: the incomplete submission is the other problem with `items`.
    const unfinished = (await start(person.api)).body.attemptId as string;
    await save(person.api, unfinished, [{ itemKey: "icd.i1", value: 1 }]);
    const incomplete = await submit(person.api, unfinished);
    expect(incomplete.status).toBe(409);
    conformsTo("AttemptIncompleteProblem", incomplete.body, "submit 409");

    const submitted = await submit(person.api, attemptId);
    expect(submitted.status).toBe(200);
    conformsTo("ParticipantResult", submitted.body, "submit 200");
    conformsTo(
      "ParticipantResult",
      (await person.api.get("/api/assessment/result")).body,
      "result 200",
    );
    conformsTo(
      "AssessmentAttemptDetail",
      (await person.api.post("/api/assessment/reassessments", {})).body,
      "reassess 201",
    );

    // Both variants of the discriminated union are exercised: 0 is self-guided, 1 refers.
    const referredPerson = await participant();
    const referred = await submit(referredPerson.api, await answeredAttempt(referredPerson.api, 1));
    expect(referred.status).toBe(200);
    expect(referred.body.pathwayState).toBe("REFERRAL_ACTIVE");
    conformsTo("ParticipantResult", referred.body, "submit 200, referral-active");

    // Problems: 404 for a foreign attempt, and the 422 of a malformed answers field.
    const foreign = await itemsOf(person.api, FOREIGN_ATTEMPT);
    expect(foreign.status).toBe(404);
    conformsTo("Problem", foreign.body, "items 404");
  });
});

/**
 * The legacy review result read (`GET /api/attempts/{attemptId}/result`) must not evaluate a real
 * attempt (review finding). Lazy evaluation there persisted a profile from whatever answers were
 * saved at the time and — worse — activated a one-way referral before the participant submitted.
 */
describe("the legacy result read never evaluates a real attempt", () => {
  const legacy = (api: Api, attemptId: string) => api.get(`/api/attempts/${attemptId}/result`);

  it("404 for an in-progress attempt, writing no profile, plan or pathway state", async () => {
    const person = await participant();
    const attemptId = await answeredAttempt(person.api, 0); // every required item answered

    const res = await legacy(person.api, attemptId);
    expect(res.status).toBe(404);
    expect(res.body.title).toBe("not found: result");
    expect(await count("clinical.case_profile")).toBe(0);
    expect(await count("clinical.plan_item")).toBe(0);
    expect(await count("clinical.subject_pathway")).toBe(0);
    // Apart from the sign-in, the only audit event is the attempt start: no evaluation, no
    // pathway activation.
    expect(
      await sql(
        `SELECT action FROM identity.audit_log WHERE action <> 'auth.login' ORDER BY created_at`,
      ),
    ).toEqual([{ action: "attempt.started" }]);
  });

  it("submit evaluates the answers as they are at submit time, not as they were at a read", async () => {
    const person = await participant();
    const attemptId = await answeredAttempt(person.api, 0);
    expect((await legacy(person.api, attemptId)).status).toBe(404);

    // After the read, tick the illegal-content category: R02 fires, the referral becomes urgent.
    const rows = batch(0).map((row) =>
      row.itemKey === "multi.cat" ? { itemKey: row.itemKey, value: ["main", "minors"] } : row,
    );
    expect((await save(person.api, attemptId, rows)).status).toBe(200);

    const submitted = await submit(person.api, attemptId);
    expect(submitted.status).toBe(200);
    expect(submitted.body.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(submitted.body.referral.ruleIds).toContain("R02");
    expect(submitted.body.referral.urgent).toBe(true);
    const profile = await sql(
      `SELECT raw_matched_rule_ids FROM clinical.case_profile WHERE attempt_id = $1::uuid`,
      [attemptId],
    );
    expect(profile[0]?.raw_matched_rule_ids).toContain("R02");
  });

  it("200 once the attempt is submitted, reading the stored profile", async () => {
    const person = await participant();
    const attemptId = await answeredAttempt(person.api, 0);
    await submit(person.api, attemptId);

    const res = await legacy(person.api, attemptId);
    expect(res.status).toBe(200);
    expect(res.body.stage).toBe(2);
    // A participant is not a reviewer: the legacy shape still hides the raw rules.
    expect(res.body.rawMatchedRules).toBeUndefined();
    expect(await count("clinical.case_profile")).toBe(1);
  });
});

/**
 * D34 — every item the v0 questionnaire serves is non-empty, and the sample stems served by the
 * API are byte-for-byte the reference prototype's own wording (the file the seed was copied from).
 * Both tests read their truth from `artifacts/prototype-v3/index.html`, never from a literal in
 * this file, so a drift between the prototype and the seed fails loudly instead of being pinned shut.
 */
describe("the served questionnaire carries no empty text or label (D34)", () => {
  /** The reference prototype — the source every D34 stem came from. */
  const PROTOTYPE = path.resolve(__dirname, "../../../../artifacts/prototype-v3/index.html");
  const prototype = readFileSync(PROTOTYPE, "utf8");

  /** The legend (stem) the prototype writes for one question, extracted from the source. */
  function prototypeStem(name: string): string {
    for (const fn of ["choice", "likert"] as const) {
      const match = new RegExp(`${fn}\\("${name}",\\s*"([^"]+)"`).exec(prototype);
      if (match) return match[1]!;
    }
    throw new Error(`prototype has no legend for ${name}`);
  }

  /**
   * The label of one option in the prototype, for questions whose options are an inline literal
   * array: mar, pk, longest, dur, att, goal, sup, tod. `undefined` when the question renders its
   * options from a prototype variable (SPEND, HRS, FREQ, YN) — those are pinned separately.
   */
  function prototypeOptionLabel(name: string, key: string): string | undefined {
    const line = prototype.split("\n").find((l) => l.includes(`choice("${name}"`));
    if (!line) return undefined;
    return new RegExp(`\\["${key}",\\s*"([^"]+)"\\]`).exec(line)?.[1];
  }

  /** A prototype `var NAME=[["key","label"],...];` — binge/tabs/edge use FREQ, the escalations use YN. */
  function prototypeVarPairs(name: string): Map<string, string> {
    const block = new RegExp(`var ${name}=[[]([\\s\\S]*?)\\];`).exec(prototype)?.[1];
    if (!block) throw new Error(`prototype has no ${name}`);
    const pairs = new Map<string, string>();
    for (const match of block.matchAll(/\["([^"]+)",\s*"([^"]+)"\]/g)) {
      pairs.set(match[1]!, match[2]!);
    }
    return pairs;
  }

  it("every served item is non-empty and every served option carries a label — through the API", async () => {
    const person = await participant();
    const attempt = await start(person.api, { ageBand: "25-34", sex: "m" });
    expect(attempt.status).toBe(201);

    const res = await itemsOf(person.api, attempt.body.attemptId as string);
    expect(res.status).toBe(200);
    const items = res.body.items as {
      itemKey: string;
      kind: string;
      text: string;
      scale?: { min: number; max: number; minLabel?: string; maxLabel?: string };
      options?: { value: string; label: string }[];
    }[];
    expect(items.length).toBeGreaterThan(40);

    const emptyText: string[] = [];
    const emptyLabel: string[] = [];
    const unlabelledScale: string[] = [];
    for (const item of items) {
      if (!item.text.trim()) emptyText.push(item.itemKey);
      if (
        item.kind === "scale" &&
        (!item.scale || !Number.isFinite(item.scale.min) || !Number.isFinite(item.scale.max))
      ) {
        unlabelledScale.push(item.itemKey);
      }
      for (const option of item.options ?? []) {
        if (!option.label.trim()) emptyLabel.push(`${item.itemKey}.${option.value}`);
      }
    }
    expect(emptyText, "item text must never be empty").toEqual([]);
    expect(emptyLabel, "option labels must never be empty").toEqual([]);
    expect(unlabelledScale, "scale items must carry min and max").toEqual([]);

    // The D34 prose anchors are also shipped verbatim on the two scale families that carry them.
    const severity = items.find((item) => item.itemKey === SALIENCE);
    expect(severity?.scale).toMatchObject({ minLabel: "لم يحدث أبداً", maxLabel: "يحدث دائماً" });
    const icd = items.find((item) => item.itemKey === "icd.i2");
    expect(icd?.scale).toMatchObject({ minLabel: "لا", maxLabel: "نعم، بوضوح" });
  });

  it("pins the prototype stems of a sample of questions byte-for-byte", async () => {
    const person = await participant();
    const attempt = await start(person.api, { ageBand: "25-34", sex: "m" });
    const res = await itemsOf(person.api, attempt.body.attemptId as string);
    const items = res.body.items as {
      itemKey: string;
      kind: string;
      text: string;
      options?: { value: string; label: string }[];
    }[];
    const byKey = new Map(items.map((item) => [item.itemKey, item]));

    // One representative stem per choice question, compared to the source file itself.
    const stems: { key: string; itemKey: string }[] = [
      { key: "mar", itemKey: "single.mar" },
      { key: "pk", itemKey: "single.pk" },
      { key: "spend", itemKey: "single.spend" },
      { key: "longest", itemKey: "single.longest" },
      { key: "binge", itemKey: "single.binge" },
      { key: "tabs", itemKey: "single.tabs" },
      { key: "edge", itemKey: "single.edge" },
      { key: "dur", itemKey: "single.dur" },
      { key: "hrs", itemKey: "single.hrs" },
      { key: "att", itemKey: "single.att" },
      { key: "ready", itemKey: "single.ready" },
      { key: "sup", itemKey: "single.sup" },
      { key: "goal", itemKey: "single.goal" },
      { key: "ch", itemKey: "multi.ch" },
      { key: "cat", itemKey: "multi.cat" },
      { key: "sx", itemKey: "multi.sx" },
      { key: "trg", itemKey: "multi.trg" },
      { key: "flag", itemKey: "multi.flag" },
      { key: "esc0", itemKey: "single.esc0" },
      { key: "esc1", itemKey: "single.esc1" },
      { key: "esc2", itemKey: "single.esc2" },
      { key: "tod", itemKey: "multi.tod" },
    ];
    for (const { key, itemKey } of stems) {
      const item = byKey.get(itemKey);
      expect(item, `served ${itemKey}`).toBeDefined();
      expect(item?.text, `stem of ${itemKey}`).toBe(prototypeStem(key));
    }

    // The gate questions are not items, but their wording lives in the audience block of the same
    // prototype lines (192-193) — pin the gate stems and the under-18 label from the source.
    const audience = version.audience;
    expect(audience?.sexQuestion).toBe(prototypeStem("sex"));
    expect(audience?.ageQuestion).toBe(prototypeStem("age"));
    expect(audience?.under18Label).toBe(prototypeOptionLabel("age", "u18"));
    expect(audience?.sexLabels?.m).toBe(prototypeOptionLabel("sex", "m"));
    expect(audience?.sexLabels?.f).toBe(prototypeOptionLabel("sex", "f"));
    expect(audience?.ageBandLabels?.["18-24"]).toBe(prototypeOptionLabel("age", "a1"));
    expect(audience?.ageBandLabels?.["25-34"]).toBe(prototypeOptionLabel("age", "a2"));
    expect(audience?.ageBandLabels?.["35-44"]).toBe(prototypeOptionLabel("age", "a3"));
    expect(audience?.ageBandLabels?.["45-59"]).toBe(prototypeOptionLabel("age", "a4"));
    expect(audience?.ageBandLabels?.["60+"]).toBe(prototypeOptionLabel("age", "a5"));
  });

  it("pins the prototype option labels of the literal-array questions byte-for-byte", async () => {
    const person = await participant();
    const attempt = await start(person.api, { ageBand: "25-34", sex: "m" });
    const res = await itemsOf(person.api, attempt.body.attemptId as string);
    const items = res.body.items as {
      itemKey: string;
      text: string;
      kind?: string;
      scale?: { min: number; max: number };
      options?: { value: string; label: string }[];
    }[];
    const byKey = new Map(items.map((item) => [item.itemKey, item]));

    const pin = (itemKey: string, name: string, keys: string[]) => {
      const item = byKey.get(itemKey);
      expect(item, itemKey).toBeDefined();
      for (const key of keys) {
        const expected = prototypeOptionLabel(name, key);
        expect(expected, `prototype has no option "${key}" for ${name}`).toBeDefined();
        const option = item?.options?.find((o) => o.value === key);
        expect(option?.label, `${itemKey} option ${key}`).toBe(expected);
      }
    };

    pin("single.mar", "mar", ["single", "engaged", "married", "divorced"]);
    pin("single.pk", "pk", ["na", "no", "yes"]);
    pin("single.longest", "longest", ["l0", "l1", "l2", "l3"]);
    pin("single.dur", "dur", ["none", "lt6", "6to24", "gt24"]);
    pin("single.att", "att", ["a0", "a1", "a2"]);
    pin("single.goal", "goal", ["abs", "red", "unsure"]);
    pin("single.sup", "sup", ["s0", "s1", "s2"]);
    pin("multi.tod", "tod", ["am", "work", "eve", "night"]);

    // FREQ (binge/tabs/edge) and YN (esc0/1/2) ship from prototype `var`s — pin them the same way.
    const freQ = prototypeVarPairs("FREQ");
    for (const [key, label] of freQ) {
      for (const itemKey of ["single.binge", "single.tabs", "single.edge"]) {
        const item = byKey.get(itemKey);
        expect(item?.options?.find((o) => o.value === key)?.label, `${itemKey} ${key}`).toBe(label);
      }
    }
    const yn = prototypeVarPairs("YN");
    for (const [key, label] of yn) {
      for (const itemKey of ["single.esc0", "single.esc1", "single.esc2"]) {
        const item = byKey.get(itemKey);
        expect(item?.options?.find((o) => o.value === key)?.label, `${itemKey} ${key}`).toBe(label);
      }
    }

    // The prototype renders `ready` as a 1..5 likert — served as a scale item now, not as
    // tick labels on a choice item — pinned here so the version cannot drift from the source.
    const ready = byKey.get("single.ready");
    expect(ready?.kind).toBe("scale");
    expect(ready?.scale).toMatchObject({ min: 1, max: 5 });
    expect(ready?.text).toBe(prototypeStem("ready"));
  });
});

/**
 * D35 — the participant privacy notice. A participant (an account with no staff role) must accept the
 * CURRENT text version of the `participant_privacy_notice` before any participant operation is
 * allowed, after 401 and the surface check and PARTICIPANT_ONLY, and before reading any attempt,
 * validating the body or writing anything. A staff account is refused with PARTICIPANT_ONLY instead.
 */
describe("the participant privacy notice (D35)", () => {
  const operationsFor = (id: string) => [
    {
      name: "startSelfAssessment",
      call: (api: Api) => api.post("/api/assessment/attempts", { ageBand: "25-34", sex: "m" }),
    },
    {
      name: "listSelfAssessmentAttempts",
      call: (api: Api) => api.get("/api/assessment/attempts"),
    },
    {
      name: "listAttemptItems",
      call: (api: Api) => api.get(`/api/assessment/attempts/${id}/items`),
    },
    {
      name: "saveAttemptAnswers",
      call: (api: Api) =>
        api.put(`/api/assessment/attempts/${id}/items`, {
          answers: [{ itemKey: "icd.i1", value: 1 }],
        }),
    },
    {
      name: "submitSelfAssessment",
      call: (api: Api) => api.post(`/api/assessment/attempts/${id}/submit`, {}),
    },
    {
      name: "getCurrentSelfAssessmentResult",
      call: (api: Api) => api.get("/api/assessment/result"),
    },
    {
      name: "startReassessment",
      call: (api: Api) => api.post("/api/assessment/reassessments", {}),
    },
    {
      name: "getParticipantAudience",
      call: (api: Api) => api.get("/api/assessment/audience"),
    },
    {
      name: "getSelfAssessmentAttemptResult",
      call: (api: Api) => api.get(`/api/assessment/attempts/${id}/result`),
    },
  ];
  const operations = operationsFor(FOREIGN_ATTEMPT);

  it("answers 409 CONSENT_VERSION_STALE on all nine operations before acceptance, writing nothing", async () => {
    const person = await participantMaySkipNotice();

    for (const operation of operations) {
      const res = await operation.call(person.api);
      expect(res.status, operation.name).toBe(409);
      expect(res.body, operation.name).toMatchObject({
        type: "about:blank",
        status: 409,
        code: "CONSENT_VERSION_STALE",
      });
      conformsTo("ConsentRequiredProblem", res.body, `${operation.name} 409`);
    }

    // Nothing is written or read: the consent challenge comes first, and no attempt exists.
    expect(await count("clinical.assessment_attempt")).toBe(0);
    expect(await count("clinical.assessment_response")).toBe(0);
    expect(await count("clinical.case_profile")).toBe(0);
    expect(await count("clinical.plan_item")).toBe(0);
    expect(await count("clinical.subject_pathway")).toBe(0);
    expect(await sql(`SELECT action FROM identity.audit_log WHERE action <> 'auth.login'`)).toEqual(
      [],
    );
  });

  it("names the notice in Me.pendingConsents until it is accepted", async () => {
    const person = await participantMaySkipNotice();

    const before = await person.api.get("/api/me");
    expect(before.body.pendingConsents).toEqual(["participant_privacy_notice"]);

    await acceptNotice(person.api);
    const after = await person.api.get("/api/me");
    expect(after.body.pendingConsents).toEqual([]);
  });

  it("serves the notice from GET /consents/current to the participant, and 201 on accept", async () => {
    const person = await participantMaySkipNotice();

    const current = await person.api.get("/api/consents/current");
    expect(current.status).toBe(200);
    expect(current.body.map((c: { consentKey: string }) => c.consentKey)).toEqual([
      "participant_privacy_notice",
    ]);
    expect(current.body).toMatchObject([
      expect.objectContaining({
        consentKey: "participant_privacy_notice",
        textVersion: "2026-11-28.1",
        required: true,
        body: expect.stringContaining("قبل أن تبدأ"),
      }),
    ]);
  });

  it("re-opens the gate when the notice's text version changes", async () => {
    const person = await participant();
    const before = await start(person.api);
    expect(before.status).toBe(201);
    const pinned = before.body.assessmentVersionId as string;
    expect(pinned).toBeTruthy();

    const changed = withPayload((payload) => {
      (payload.consents as Record<string, unknown>[]) = (
        payload.consents as Record<string, unknown>[]
      ).map((consent) =>
        consent.consentKey === "participant_privacy_notice"
          ? { ...consent, textVersion: "2026-11-28.2" }
          : consent,
      );
    });
    await publishNewVersion("assessment-v1-consents", changed);

    // The acceptance the participant made was for the old wording only: the gate reopens.
    const res = await start(person.api);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("CONSENT_VERSION_STALE");

    // The participant sees the new version and accepts it: the flow works again.
    const current = await person.api.get("/api/consents/current");
    expect(current.body[0].textVersion).toBe("2026-11-28.2");
    await acceptNotice(person.api);
    // The attempt started before the publish keeps the version it was pinned to (D25); only new
    // attempts run on the new one.
    const pinnedRows = (await sql(
      `SELECT assessment_version_id AS version FROM clinical.assessment_attempt WHERE id = $1::uuid`,
      [before.body.attemptId],
    )) as { version: string }[];
    expect(pinnedRows[0]?.version).toBe(pinned);
    expect((await start(person.api)).status).toBe(201);
  });

  it("409s a stale textVersion on POST /consents", async () => {
    const person = await participantMaySkipNotice();

    const stale = await person.api.post("/api/consents", {
      consentKey: "participant_privacy_notice",
      textVersion: "2026-01-01.1",
      accepted: true,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("CONSENT_VERSION_STALE");
    expect(await sql(`SELECT count(*)::int AS n FROM identity.consent`)).toEqual([{ n: 0 }]);
  });

  it("refuses a staff account with 403 PARTICIPANT_ONLY on every operation, before the consent check", async () => {
    // A staff account — reviewer, clinical_approver, admin or owner — is not a participant. The
    // contract puts PARTICIPANT_ONLY BEFORE any lookup, so a staff account never gets a 404,
    // regardless of what id it holds: an unknown id, a real attempt owned by somebody else, or a
    // malformed one all get the same refusal.
    const roles = ["reviewer", "clinical_approver", "admin", "owner"] as const;

    // A real, existing attempt owned by somebody else, plus an unknown id and a malformed one.
    const foreign = await participant();
    const foreignStarted = await start(foreign.api);
    expect(foreignStarted.status).toBe(201);
    const idVariants = [FOREIGN_ATTEMPT, foreignStarted.body.attemptId as string, "not-a-uuid"];

    for (const role of roles) {
      const account = await createParticipant({ email: `${role}@example.invalid` });
      await grantRole(account.accountId, role, ["review.comment"]);
      const api = await loginParticipant(app, account);

      // A fully-consented account still gets PARTICIPANT_ONLY, not a consent challenge or a 404.
      const consents = await api.get("/api/consents/current");
      for (const consent of consents.body as { consentKey: string; textVersion: string }[]) {
        await api.post("/api/consents", {
          consentKey: consent.consentKey,
          textVersion: consent.textVersion,
          accepted: true,
        });
      }
      for (const id of idVariants) {
        for (const operation of operationsFor(id)) {
          const res = await operation.call(api);
          expect(res.status, `${role}: ${operation.name} (${id})`).toBe(403);
          expect(res.body, `${role}: ${operation.name} (${id})`).toMatchObject({
            code: "PARTICIPANT_ONLY",
          });
          conformsTo("Problem", res.body, `${role}: ${operation.name} 403 (${id})`);
        }
      }

      // A pending account is refused with PARTICIPANT_ONLY, not a consent challenge. The pending
      // owner cannot be created at all — identity.role_grant allows only one owner account — so
      // the pending check runs for every non-owner role; the owner's refusal is asserted above.
      if (role !== "owner") {
        const pending = await createParticipant({ email: `pending-${role}@example.invalid` });
        await grantRole(pending.accountId, role, ["review.comment"]);
        const pendingApi = await loginParticipant(app, pending);
        const startRes = await start(pendingApi);
        expect(startRes.status, role).toBe(403);
        expect(startRes.body.code, role).toBe("PARTICIPANT_ONLY");
      }
    }
  });

  it("re-opens the gate when the notice is withdrawn, and accepts it back through the real flow", async () => {
    const person = await participant();
    expect((await start(person.api)).status).toBe(201);

    // Withdraw the acceptance: the gate reopens.
    await person.api.post("/api/consents", {
      consentKey: "participant_privacy_notice",
      textVersion: "2026-11-28.1",
      accepted: false,
    });
    expect((await start(person.api)).status).toBe(409);

    await acceptNotice(person.api);
    expect((await start(person.api)).status).toBe(201);
  });
});

/**
 * A published version must be able to produce the participant questionnaire (review finding): the
 * previous code published happily, then failed at `start` after the attempt and its audit row were
 * written, leaving a participant with an attempt nothing could render.
 */
describe("a version the questionnaire cannot be built from is refused", () => {
  /** A staff account allowed to draft, validate and publish. */
  async function publisher(): Promise<Api> {
    const account = await createParticipant({
      email: `publisher-${Math.random()}@example.invalid`,
    });
    await grantRole(account.accountId, "clinical_approver", ["content.approve"]);
    await grantRole(account.accountId, "admin", ["content.publish", "invite.manage"]);
    const api = await loginParticipant(app, account);
    for (const consent of (await api.get("/api/consents/current")).body as {
      consentKey: string;
      textVersion: string;
    }[]) {
      await api.post("/api/consents", {
        consentKey: consent.consentKey,
        textVersion: consent.textVersion,
        accepted: true,
      });
    }
    return api;
  }

  const draftWith = async (api: Api, versionId: string, payload: Record<string, unknown>) => {
    const created = await api.post("/api/admin/versions", {
      versionId,
      basedOnVersionId: "assessment-v0",
      payload,
    });
    expect([200, 201]).toContain(created.status);
    return created;
  };

  /**
   * Every scale shape the builder refuses, not just a missing `scale`: an empty object passed
   * publication before and produced an item without the contract-required `min`/`max`.
   */
  const badScales: { name: string; scale?: Record<string, unknown>; message: string }[] = [
    { name: "no scale", message: "has no scale" },
    { name: "empty scale", scale: {}, message: "needs an integer scale min and max" },
    { name: "inverted scale", scale: { min: 5, max: 2 }, message: "above max" },
    { name: "fractional scale", scale: { min: 0, max: 2.5 }, message: "needs an integer scale" },
  ];

  it("rejects every incomplete scale declaration at validate and at publish", async () => {
    const api = await publisher();

    for (const [index, bad] of badScales.entries()) {
      const payload = withPayload((p) => {
        p.questionnaire = {
          items: [
            {
              itemKey: SALIENCE,
              section: "severity",
              kind: "scale",
              text: "نص تجريبي",
              ...(bad.scale ? { scale: bad.scale } : {}),
            },
          ],
        };
      });
      // Short local names: `draftWith(api, "<long-id>")` reads like a credential to a secret scanner.
      const id = `v-bad-${index}`;
      const draft = await draftWith(api, id, payload);

      const validated = await api.post(`/api/admin/versions/${id}/validate`, {});
      expect(validated.status).toBe(200);
      expect(validated.body.ok, bad.name).toBe(false);
      expect(
        (validated.body.errors as { code: string; message: string }[]).some(
          (e) => e.code === "INVALID_QUESTIONNAIRE" && e.message.includes(bad.message),
        ),
        `${bad.name}: ${JSON.stringify(validated.body.errors)}`,
      ).toBe(true);

      const published = await api.post(
        `/api/admin/versions/${id}/publish`,
        {},
        draft.body.contentHash as string,
      );
      expect(published.status, bad.name).toBe(409);
      expect(published.body.code).toBe("PUBLISH_BLOCKED");
      expect(published.body.detail).toContain(bad.message);
    }

    // The previously published version is still the active one, and the surface still works.
    expect(
      await sql(`SELECT id FROM clinical.assessment_version WHERE status = 'published'`),
    ).toEqual([{ id: "assessment-v0" }]);
    const person = await participant();
    expect((await start(person.api)).status).toBe(201);
  });

  it("start writes nothing when a published version cannot be built", async () => {
    // Publication refuses this payload, so the only way it can be active is a direct write: exactly
    // the state the ticket forbids, used here to prove the surface leaves no half-written attempt.
    await publishNewVersion(
      "assessment-v-unbuildable",
      withPayload((p) => {
        delete (p.severity as { scale?: string }).scale;
      }),
    );

    const person = await participant();
    const res = await start(person.api);
    expect(res.status).toBe(500);
    expect(res.body.detail).toContain("cannot read the scale bounds");
    expect(await count("clinical.assessment_attempt")).toBe(0);
    expect(await count("clinical.assessment_response")).toBe(0);
    expect(await sql(`SELECT action FROM identity.audit_log WHERE action <> 'auth.login'`)).toEqual(
      [],
    );
  });

  it("a reassessment writes nothing when the version published now cannot be built", async () => {
    // A submitted attempt on the good version is what a reassessment needs.
    const person = await participant();
    expect((await submit(person.api, await answeredAttempt(person.api, 0))).status).toBe(200);
    const attempts = await count("clinical.assessment_attempt");
    const audits = await count("identity.audit_log");

    // Then an unbuildable version becomes the active one (publication refuses it; a direct write is
    // the only way in, which is exactly the state the surface must survive).
    await publishNewVersion(
      "assessment-v-unbuildable",
      withPayload((p) => {
        delete (p.severity as { scale?: string }).scale;
      }),
    );

    const res = await person.api.post("/api/assessment/reassessments", {});
    expect(res.status).toBe(500);
    expect(res.body.detail).toContain("cannot read the scale bounds");
    // No new attempt, no new audit row: the failure happened before either write.
    expect(await count("clinical.assessment_attempt")).toBe(attempts);
    expect(await count("identity.audit_log")).toBe(audits);
    expect(
      await sql(
        `SELECT count(*)::int AS n FROM clinical.assessment_attempt WHERE previous_attempt_id IS NOT NULL`,
      ),
    ).toEqual([{ n: 0 }]);
  });
});

/**
 * Upgrade regression (GPT review): an attempt pinned to a payload written before the questions
 * block existed must serve and score `ready` exactly as main did — a `single` choice carrying the
 * main code space (not a `scale`), scored from a stored string answer.
 */
describe("an attempt pinned to a pre-questions payload (legacy seed)", () => {
  const legacySeed = JSON.parse(
    readFileSync(
      path.resolve(__dirname, "../../../../tests/fixtures/assessment-v0-pre-questions.json"),
      "utf8",
    ),
  ) as AssessmentVersionData;

  it("serves ready as main did and scores it identically", async () => {
    // Pin the attempt to the legacy payload (main's data/assessment-v0.json at 74c1008).
    await seedVersionWith({
      ...structuredClone(legacySeed),
      consents: structuredClone([...CONSENT_TEXTS]),
    } as unknown as Record<string, unknown>);

    const person = await participant();
    const started = await start(person.api, {
      // The legacy payload has no gate labels, so its audience cannot be served (publication now
      // refuses such a version and participants-mode readiness reports it incompatible, D36); the
      // start names the version id it pins directly.
      assessmentVersionId: "assessment-v0",
      ageBand: "25-34",
      sex: "m",
    });
    expect(started.status).toBe(201);
    const attemptId = started.body.attemptId as string;

    // Save every answer the served item list carries — `ready` stays a string, as the legacy
    // shape stored it, exactly like a client that first flowed against main.
    const mainAnswers = expandDemoCase(legacySeed, legacySeed.demoCases?.[0] as never);
    const itemsResponse = await itemsOf(person.api, attemptId);
    expect(itemsResponse.status).toBe(200);
    const served = itemsResponse.body.items as {
      itemKey: string;
      kind: string;
      options?: { value: string; label: string }[];
    }[];
    const rows: { itemKey: string; value: unknown }[] = [];
    for (const item of served) {
      const [section, ...rest] = item.itemKey.split(".");
      const key = rest.join(".");
      if (section === "severity")
        rows.push({ itemKey: item.itemKey, value: mainAnswers.severity[key] });
      else if (section === "impact")
        rows.push({ itemKey: item.itemKey, value: mainAnswers.impact[key] });
      else if (section === "icd") rows.push({ itemKey: item.itemKey, value: mainAnswers.icd[key] });
      else if (section === "moral")
        rows.push({ itemKey: item.itemKey, value: mainAnswers.moral[key] });
      else if (section === "single" && typeof mainAnswers.single[key] === "string")
        rows.push({ itemKey: item.itemKey, value: mainAnswers.single[key] });
      else if (section === "multi" && Array.isArray(mainAnswers.multi[key]))
        rows.push({ itemKey: item.itemKey, value: mainAnswers.multi[key] });
    }
    expect(rows.find((row) => row.itemKey === "single.ready")).toEqual({
      itemKey: "single.ready",
      value: "4",
    });

    const saved = await save(person.api, attemptId, rows);
    expect(saved.status).toBe(200);

    // Resume: ready is still served as a single choice with the main code space.
    const resumed = await itemsOf(person.api, attemptId);
    const readyItem = (
      resumed.body.items as {
        itemKey: string;
        kind: string;
        options?: { value: string; label: string }[];
      }[]
    ).find((item) => item.itemKey === "single.ready");
    expect(readyItem, "ready item is served").toBeDefined();
    expect(readyItem?.kind).toBe("single");
    expect(readyItem?.options?.map((option) => option.value)).toEqual(["1", "2", "3", "4", "5"]);

    // Submit: the result equals what main produced for the same answers (golden case 0).
    const res = await submit(person.api, attemptId);
    expect(res.status).toBe(200);
    const expected = goldenCase(0);
    expect(res.body.pathwayState).toBe("SELF_GUIDED");
    expect(res.body.scores.total).toBe(expected.total);
    expect(res.body.stage).toBe(expected.stage);
    expect(res.body.ladder).toBe(expected.ladder);
    expect(res.body.distressSource).toBe(expected.path);
    expect(res.body.matchedRules.map((rule: { ruleId: string }) => rule.ruleId)).toEqual(
      expected.rules,
    );

    // The pinned version really is the legacy one: no questions block is in its payload.
    const pinned = await sql(
      `SELECT payload FROM clinical.assessment_version WHERE id = 'assessment-v0'`,
    );
    const payload = pinned[0]?.payload as AssessmentVersionData;
    expect(payload.questions).toBeUndefined();
  });

  it("keeps esc0..esc2 on resume and fires R05 from the stored escalation answers, as main did", async () => {
    // Review of PR #21 @ ed59754: on the legacy payload the escalation items vanished on resume and
    // their saved answers were dropped, so R05 (a referral rule in this payload) could not fire.
    await seedVersionWith({
      ...structuredClone(legacySeed),
      consents: structuredClone([...CONSENT_TEXTS]),
    } as unknown as Record<string, unknown>);

    const person = await participant();
    const started = await start(person.api, {
      // The legacy payload has no gate labels, so its audience cannot be served (publication now
      // refuses such a version and participants-mode readiness reports it incompatible, D36); the
      // start names the version id it pins directly.
      assessmentVersionId: "assessment-v0",
      ageBand: "25-34",
      sex: "m",
    });
    expect(started.status).toBe(201);
    const attemptId = started.body.attemptId as string;

    // Golden case 0 with escalation answers summing to 4 (esc >= 4 → R05), as stored strings.
    const answers = expandDemoCase(legacySeed, legacySeed.demoCases?.[0] as never);
    answers.single.esc0 = "2";
    answers.single.esc1 = "2";
    answers.single.esc2 = "0";

    const served = (await itemsOf(person.api, attemptId)).body.items as { itemKey: string }[];
    const keys = served.map((item) => item.itemKey);
    expect(keys).toEqual(expect.arrayContaining(["single.esc0", "single.esc1", "single.esc2"]));

    const buckets = answers as unknown as Record<string, Record<string, unknown>>;
    const rows = served
      .map((item) => {
        const [section, ...rest] = item.itemKey.split(".");
        return { itemKey: item.itemKey, value: buckets[section ?? ""]?.[rest.join(".")] };
      })
      .filter((row) => row.value !== undefined);
    expect((await save(person.api, attemptId, rows)).status).toBe(200);

    // Resume: the three escalation items are still served, with their stored answers intact.
    const resumed = (await itemsOf(person.api, attemptId)).body.items as { itemKey: string }[];
    expect(resumed.map((item) => item.itemKey)).toEqual(keys);

    // Submit: R05 fires and, being a referral rule of this payload, activates the referral.
    const res = await submit(person.api, attemptId);
    expect(res.status).toBe(200);
    expect(res.body.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(res.body.plan).toBeNull();
    expect(res.body.matchedRules.map((rule: { ruleId: string }) => rule.ruleId)).toContain("R05");
    expect(res.body.referral.ruleIds).toContain("R05");
  });
});
