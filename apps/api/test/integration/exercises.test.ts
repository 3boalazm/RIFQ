import { readFileSync } from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { Client } from "pg";
import { parse } from "yaml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  bootApp,
  client,
  createParticipant,
  loginParticipant,
  resetDatabase,
  sql,
  TEST_DATABASE_URL,
} from "./harness";
import { seedVersionList } from "../../src/cli/version-seed";
import { contentHash, versionPayloadFor } from "../../src/versions/seed-payload";

let app: INestApplication;
let prisma: PrismaClient;
const ROOT = path.resolve(__dirname, "../../../..");
const spec = parse(readFileSync(path.join(ROOT, "contracts/openapi/masaha-v0.yaml"), "utf8")) as {
  components: { schemas: Record<string, unknown> };
};
const ajv = new Ajv2020({ strict: false });
ajv.addSchema({ $id: "masaha", components: spec.components });
const conforms = (name: string, body: unknown) =>
  expect(
    ajv.validate({ $ref: `masaha#/components/schemas/${name}` }, body),
    `${name}: ${JSON.stringify(ajv.errors)}`,
  ).toBe(true);

beforeAll(async () => {
  await resetDatabase();
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: TEST_DATABASE_URL }) });
  await seedVersionList(prisma, true);
  app = await bootApp(undefined, { env: { REVIEW_BUILD: "false" } });
}, 60_000);
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

async function acceptNotice(api: ReturnType<typeof client>) {
  const current = await api.get("/api/consents/current");
  for (const consent of current.body as { consentKey: string; textVersion: string }[]) {
    const response = await api.post("/api/consents", { ...consent, accepted: true });
    expect(response.status).toBe(201);
  }
}
async function participant(withZone = true) {
  const person = await createParticipant();
  const api = await loginParticipant(app, person);
  await acceptNotice(api);
  if (withZone)
    await sql(
      `INSERT INTO clinical.tracking_settings (subject_id, time_zone, started_on, updated_at) VALUES ($1::uuid, 'Asia/Riyadh', current_date - 30, now())`,
      [person.subjectId],
    );
  return { ...person, api };
}
const countFor = async (table: "exercise_session" | "emergency_use", subjectId: string) =>
  Number(
    (
      await sql(`SELECT count(*)::int AS n FROM clinical.${table} WHERE subject_id = $1::uuid`, [
        subjectId,
      ])
    )[0]?.n,
  );
const times = () => ({
  startedAt: new Date(Date.now() - 60_000).toISOString(),
  endedAt: new Date().toISOString(),
});

describe("ARENA-008 exercises and emergency API, contract 0.11.0-draft", () => {
  it("applies ordered gates to every operation; guests can read only the emergency tool list", async () => {
    const operations = [
      ["GET", "/api/exercises"],
      ["GET", "/api/exercises/sessions?from=2026-11-01&to=2026-11-28"],
      ["POST", "/api/exercises/sessions", {}],
      ["GET", "/api/exercises/adherence"],
      ["GET", "/api/emergency/tools"],
      ["GET", "/api/emergency/uses?from=2026-11-01&to=2026-11-28"],
      ["POST", "/api/emergency/uses", {}],
      ["GET", "/api/participant/preferences"],
      ["PUT", "/api/participant/preferences", {}],
    ] as const;
    const anonymous = client(app);
    for (const [method, route, body] of operations) {
      const response = method === "GET" ? await anonymous.get(route) : method === "POST" ? await anonymous.post(route, body) : await anonymous.put(route, body);
      expect(response.status).toBe(401);
      expect(response.headers["cache-control"]).toBe("no-store");
      conforms("Problem", response.body);
    }
    const guest = client(app);
    expect((await guest.post("/api/auth/participant/guest", {})).status).toBe(201);
    await acceptNotice(guest);
    for (const [method, route, body] of operations) {
      const response = method === "GET" ? await guest.get(route) : method === "POST" ? await guest.post(route, body) : await guest.put(route, body);
      if (route === "/api/emergency/tools") {
        expect(response.status).toBe(200); conforms("EmergencyTools", response.body);
      } else {
        expect(response.status).toBe(403);
        expect(response.body.code).toBe("EMAIL_VERIFICATION_REQUIRED");
        expect(response.headers["cache-control"]).toBe("no-store");
      }
    }
  });

  it("overlapping gates: a guest or staff account that still owes the notice gets the 403 first", async () => {
    const routes: [string, string, unknown?][] = [
      ["GET", "/api/exercises"],
      ["GET", "/api/exercises/sessions?from=2026-11-01&to=2026-11-28"],
      ["POST", "/api/exercises/sessions", {}],
      ["GET", "/api/exercises/adherence"],
      ["GET", "/api/emergency/tools"],
      ["GET", "/api/emergency/uses?from=2026-11-01&to=2026-11-28"],
      ["POST", "/api/emergency/uses", {}],
      ["GET", "/api/participant/preferences"],
      ["PUT", "/api/participant/preferences", { faith: "islam" }],
    ];
    const call = (api: ReturnType<typeof client>, [method, route, body]: [string, string, unknown?]) =>
      method === "GET" ? api.get(route) : method === "POST" ? api.post(route, body) : api.put(route, body);
    const guest = client(app);
    expect((await guest.post("/api/auth/participant/guest", {})).status).toBe(201); // notice NOT accepted
    for (const route of routes) {
      const res = await call(guest, route);
      if (route[1] === "/api/emergency/tools") {
        // A guest is served here, so the next gate is the notice.
        expect(res.status, route[1]).toBe(409);
        expect(res.body.code).toBe("CONSENT_VERSION_STALE");
      } else {
        expect(res.status, route[1]).toBe(403);
        expect(res.body.code).toBe("EMAIL_VERIFICATION_REQUIRED");
      }
      expect(res.headers["cache-control"]).toBe("no-store");
    }
    const staff = await createParticipant();
    await sql(`INSERT INTO identity.role_grant (id, account_id, role, permission) VALUES (gen_random_uuid(), $1::uuid, 'reviewer', 'review.comment')`, [staff.accountId]);
    const staffApi = await loginParticipant(app, staff); // reviewer consents pending
    for (const route of routes) {
      const res = await call(staffApi, route);
      expect(res.status, route[1]).toBe(403);
      expect(res.body.code).toBe("PARTICIPANT_ONLY");
    }
  });

  it("validates reads/writes, referral gates, guest emergency access, and a referral-wins session race", async () => {
    const person = await participant();
    const library = await person.api.get("/api/exercises");
    expect(library.status).toBe(200);
    expect(library.headers["cache-control"]).toBe("no-store");
    conforms("ExerciseLibrary", library.body);
    expect(library.body.exercises.length).toBeGreaterThan(0);
    expect(
      library.body.exercises.every((exercise: { available: boolean }) => !exercise.available),
    ).toBe(true);

    const badSchema = await person.api.post("/api/exercises/sessions", {
      versionId: "assessment-v1",
      exerciseKey: "exercise.breathing",
      ...times(),
      completedSteps: 51,
    });
    expect(badSchema.status).toBe(400);
    expect(JSON.stringify(badSchema.body)).not.toContain("51");
    const unavailable = await person.api.post("/api/exercises/sessions", {
      versionId: "assessment-v1",
      exerciseKey: "exercise.breathing",
      ...times(),
      completedSteps: 0,
    });
    expect(unavailable.status).toBe(422);
    conforms("ContentKeyInvalidProblem", unavailable.body);
    expect(unavailable.body.fields).toEqual(["/exerciseKey"]);
    expect(await countFor("exercise_session", person.subjectId)).toBe(0);

    const tools = await person.api.get("/api/emergency/tools");
    expect(tools.status).toBe(200);
    conforms("EmergencyTools", tools.body);
    expect(
      tools.body.tools.find((tool: { kind: string }) => tool.kind === "breathing").breathing,
    ).toBeNull();
    const preferences = await person.api.get("/api/participant/preferences");
    expect(preferences.status).toBe(200);
    conforms("ParticipantPreferences", preferences.body);
    expect(preferences.body).toMatchObject({ faith: "islam", storedFaithOffered: false });
    const badFaith = await person.api.put("/api/participant/preferences", { faith: "not-offered" });
    expect(badFaith.status).toBe(422);
    conforms("ContentKeyInvalidProblem", badFaith.body);
    const setFaith = await person.api.put("/api/participant/preferences", { faith: "islam" });
    expect(setFaith.status).toBe(200);
    conforms("ParticipantPreferences", setFaith.body);

    const use = await person.api.post("/api/emergency/uses", {
      versionId: "assessment-v1",
      toolKey: "emergency.reminder",
      cravingBefore: 5,
      cravingAfter: null,
      ...times(),
    });
    expect(use.status).toBe(201);
    conforms("EmergencyUse", use.body);
    expect(JSON.stringify(use.body)).not.toContain("reminder text");
    expect(await countFor("emergency_use", person.subjectId)).toBe(1);

    const guest = client(app);
    expect((await guest.post("/api/auth/participant/guest", {})).status).toBe(201);
    await acceptNotice(guest);
    const guestTools = await guest.get("/api/emergency/tools");
    expect(guestTools.status).toBe(200);
    conforms("EmergencyTools", guestTools.body);
    const guestWrite = await guest.post("/api/emergency/uses", {});
    expect(guestWrite.status).toBe(403);
    expect(guestWrite.body.code).toBe("EMAIL_VERIFICATION_REQUIRED");
    expect(guestWrite.headers["cache-control"]).toBe("no-store");

    // Build a one-step race fixture using an existing sentence verbatim from the immutable v0 seed;
    // the production v1 remains all placeholders. The exercise key and logged row still contain no text.
    const race = structuredClone(versionPayloadFor("assessment-v1"));
    const exercises = race.exercises as {
      steps: { text: string | null; illustration: boolean }[];
    }[];
    exercises[0]!.steps[0]!.text = "تمرين إعادة التدريب التخيلي مرتين يومياً، من 5 إلى 10 دقائق.";
    const raceHash = contentHash(race);
    await sql(
      `UPDATE clinical.assessment_version SET status = 'retired', retired_at = now() WHERE id = 'assessment-v1'`,
    );
    await sql(
      `INSERT INTO clinical.assessment_version (id, status, content_hash, payload, published_at) VALUES ('assessment-v1-race', 'published', $1, $2::jsonb, now())`,
      [raceHash, JSON.stringify(race)],
    );
    await sql(
      `INSERT INTO clinical.subject_pathway (subject_id, state, updated_at) VALUES ($1::uuid, 'SELF_GUIDED', now()) ON CONFLICT (subject_id) DO NOTHING`,
      [person.subjectId],
    );
    const blocker = new Client({ connectionString: TEST_DATABASE_URL });
    await blocker.connect();
    await blocker.query("BEGIN");
    await blocker.query(
      `UPDATE clinical.subject_pathway SET state = 'REFERRAL_ACTIVE' WHERE subject_id = $1::uuid`,
      [person.subjectId],
    );
    const pendingWrite = person.api.post("/api/exercises/sessions", {
      versionId: "assessment-v1-race",
      exerciseKey: "exercise.breathing",
      ...times(),
      completedSteps: 1,
    });
    for (let i = 0; i < 100; i += 1) {
      const waits = await sql(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE '%subject_pathway%'`,
      );
      if (Number(waits[0]?.n) > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await blocker.query("COMMIT");
    await blocker.end();
    const raced = await pendingWrite;
    expect(raced.status).toBe(409);
    expect(raced.body.code).toBe("PATHWAY_REFERRAL_ACTIVE");
    expect(raced.headers["cache-control"]).toBe("no-store");
    expect(await countFor("exercise_session", person.subjectId)).toBe(0);

    const emergencyDuringReferral = await person.api.post("/api/emergency/uses", {
      versionId: "assessment-v1-race",
      toolKey: "emergency.reminder",
      cravingBefore: 2,
      cravingAfter: null,
      ...times(),
    });
    expect(emergencyDuringReferral.status).toBe(201);
    conforms("EmergencyUse", emergencyDuringReferral.body);
  }, 60_000);

  // Last on purpose: it retires assessment-v1, and a published version can never be re-published.
  it("serves legacy versions without new lists and rejects every schema-valid faith preference", async () => {
    const person = await participant(false);
    const legacyPayload = versionPayloadFor("assessment-v0");
    await sql(`UPDATE clinical.assessment_version SET status='retired', retired_at=now() WHERE status='published'`);
    await sql(`INSERT INTO clinical.assessment_version (id,status,content_hash,payload,published_at) VALUES ('legacy-before-0.11','published',$1,$2::jsonb,now())`, [contentHash(legacyPayload), JSON.stringify(legacyPayload)]);
    {
      const ready = await person.api.get("/api/health/ready");
      expect(ready.status).toBe(200);
      const preference = await person.api.get("/api/participant/preferences");
      expect(preference.status).toBe(200); conforms("ParticipantPreferences", preference.body);
      expect(preference.body).toEqual({ faith: "islam", storedFaithOffered: false, faithOptions: [] });
      const tools = await person.api.get("/api/emergency/tools");
      expect(tools.status).toBe(200); conforms("EmergencyTools", tools.body);
      expect(tools.body.tools).toEqual([]);
      const schemaValid = await person.api.put("/api/participant/preferences", { faith: "islam" });
      expect(schemaValid.status).toBe(422); conforms("ContentKeyInvalidProblem", schemaValid.body);
      expect(schemaValid.body.fields).toEqual(["/faith"]);
      const malformed = await person.api.put("/api/participant/preferences", { faith: 4 });
      expect(malformed.status).toBe(400);
    }
  });

});
