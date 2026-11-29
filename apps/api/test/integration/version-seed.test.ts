import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  bootApp,
  client,
  createParticipant,
  loginParticipant,
  recordMigrations,
  resetDatabase,
  sql,
  TEST_DATABASE_URL,
} from "./harness";
import { SeedConflictError, seedVersionList } from "../../src/cli/version-seed";
import { LifecycleService } from "../../src/versions/lifecycle.service";
import { RateLimiter } from "../../src/auth/rate-limit";
import { contentHash, versionPayloadFor } from "../../src/versions/seed-payload";

let prisma: PrismaClient;
let app: Awaited<ReturnType<typeof bootApp>>; // participants mode
let reviewApp: Awaited<ReturnType<typeof bootApp>>; // review mode
const migrationNames = readdirSync(path.resolve(__dirname, "../../prisma/migrations"), {
  withFileTypes: true,
})
  .filter((x) => x.isDirectory())
  .map((x) => x.name)
  .sort();
const v0Hash = contentHash(versionPayloadFor("assessment-v0"));
const v1Hash = contentHash(versionPayloadFor("assessment-v1"));
const originalSeed = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../../../data/assessment-v0.json"), "utf8"),
) as { triggers: { key: string; title: string }[] };

beforeAll(async () => {
  await resetDatabase();
  await recordMigrations(migrationNames);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: TEST_DATABASE_URL }) });
  reviewApp = await bootApp(undefined, { env: { REVIEW_BUILD: "true" } });
  app = await bootApp(undefined, { env: { REVIEW_BUILD: "false" } });
}, 60_000);
beforeEach(async () => {
  await sql(
    `DELETE FROM clinical.check_in; DELETE FROM clinical.tracking_settings; DELETE FROM clinical.subject_pathway; TRUNCATE clinical.assessment_version CASCADE`,
  );
  await recordMigrations(migrationNames);
});
afterAll(async () => {
  await app?.close();
  await reviewApp?.close();
  await prisma?.$disconnect();
});

/** Readiness through HTTP on the API configured for the mode under test. */
async function ready(mode: "review" | "participants" = "participants") {
  const response = await client(mode === "review" ? reviewApp : app).get("/api/health/ready");
  expect(response.status, JSON.stringify(response.body)).toBe(200);
}

/** The world before 0.11: v0 published exactly as the old seed wrote it, with real records on it. */
async function preUpgradeWorld(): Promise<{ api: ReturnType<typeof client>; subjectId: string }> {
  await sql(
    `INSERT INTO clinical.assessment_version (id,status,content_hash,payload,published_at) VALUES ('assessment-v0','published',$1,$2::jsonb,now())`,
    [v0Hash, JSON.stringify(versionPayloadFor("assessment-v0"))],
  );
  app.get(RateLimiter).reset();
  const person = await createParticipant();
  const api = await loginParticipant(app, person);
  for (const consent of (await api.get("/api/consents/current")).body as { consentKey: string; textVersion: string }[]) {
    expect((await api.post("/api/consents", { ...consent, accepted: true })).status).toBe(201);
  }
  expect((await api.put("/api/tracking/settings", { timeZone: "Asia/Riyadh" })).status).toBe(200);
  const checkIn = await api.post("/api/tracking/check-ins", {
    versionId: "assessment-v0",
    occurredAt: new Date(Date.now() - 60_000).toISOString(),
    craving: 3,
    mood: 3,
    triggerKeys: [originalSeed.triggers[0]!.key],
  });
  expect(checkIn.status).toBe(201);
  await sql(
    `INSERT INTO clinical.assessment_attempt (id, subject_id, assessment_version_id) VALUES (gen_random_uuid(), $1::uuid, 'assessment-v0')`,
    [person.subjectId],
  );
  return { api, subjectId: person.subjectId };
}

/** Historical records read through HTTP with the titles of their own version (participants API). */
async function historyReadsV0(api: ReturnType<typeof client>) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh" }).format(new Date());
  const list = await api.get(`/api/tracking/check-ins?from=${today}&to=${today}`);
  expect(list.status).toBe(200);
  expect(list.body.checkIns.map((c: { versionId: string }) => c.versionId)).toEqual(["assessment-v0"]);
  expect(list.body.checkIns[0].triggers[0].title).toBe(originalSeed.triggers[0]!.title);
}

/** A legacy active version (no emergency content): the preference routes behave as the contract says. */
async function legacyPreferences(api: ReturnType<typeof client>) {
  const get = await api.get("/api/participant/preferences");
  expect(get.status).toBe(200);
  expect(get.body).toEqual({ faith: "islam", storedFaithOffered: false, faithOptions: [] });
  expect((await api.put("/api/participant/preferences", { faith: "islam" })).status).toBe(422);
  const library = await api.get("/api/exercises");
  expect(library.status).toBe(200);
  expect(library.body.exercises).toEqual([]);
}

async function insertAdminVersion() {
  const payload = versionPayloadFor("assessment-v0");
  await sql(
    `INSERT INTO clinical.assessment_version (id,status,content_hash,payload,published_at) VALUES ('admin-before-0.11','published',$1,$2::jsonb,now())`,
    [v0Hash, JSON.stringify(payload)],
  );
}

describe("version seed upgrades under both modes (v0 immutable, assessment-v1 successor)", () => {
  it("review: v0 with attempts and tracking stays pinned; v1 promotes, titles resolve through v0, rerun is a no-op", async () => {
    expect(await seedVersionList(prisma, false)).toBe("inserted");
    const subject = "11111111-1111-4111-8111-111111111111";
    await sql(
      `INSERT INTO clinical.assessment_attempt (id, subject_id, assessment_version_id) VALUES (gen_random_uuid(), $1::uuid, 'assessment-v0')`,
      [subject],
    );
    await sql(
      `INSERT INTO clinical.check_in (id, subject_id, version_id, occurred_at, local_date, craving, mood, trigger_keys) VALUES (gen_random_uuid(), $1::uuid,'assessment-v0',now(),current_date,4,3,ARRAY['stress'])`,
      [subject],
    );
    expect(await seedVersionList(prisma, true)).toBe("inserted");
    await ready("review");
    expect(
      await sql(`SELECT id,status,content_hash FROM clinical.assessment_version ORDER BY id`),
    ).toEqual([
      { id: "assessment-v0", status: "retired", content_hash: v0Hash },
      { id: "assessment-v1", status: "published", content_hash: v1Hash },
    ]);
    expect(await sql(`SELECT assessment_version_id FROM clinical.assessment_attempt`)).toEqual([
      { assessment_version_id: "assessment-v0" },
    ]);
    expect(
      await sql(
        `SELECT c.version_id, v.payload #>> '{triggers,0,title}' AS title FROM clinical.check_in c JOIN clinical.assessment_version v ON v.id=c.version_id`,
      ),
    ).toEqual([{ version_id: "assessment-v0", title: originalSeed.triggers[0]!.title }]);
    expect(await seedVersionList(prisma, true)).toBe("unchanged");
  });

  it("participants: v0 with records is retained, v1 stays a draft, history and legacy preferences over HTTP, rerun is a no-op", async () => {
    const { api } = await preUpgradeWorld();
    expect(await seedVersionList(prisma, false)).toBe("inserted");
    await ready("participants");
    expect(
      await sql(`SELECT id,status,content_hash FROM clinical.assessment_version ORDER BY id`),
    ).toEqual([
      { id: "assessment-v0", status: "published", content_hash: v0Hash },
      { id: "assessment-v1", status: "draft", content_hash: v1Hash },
    ]);
    await historyReadsV0(api);
    await legacyPreferences(api);
    expect(await seedVersionList(prisma, false)).toBe("unchanged");
  });

  it("review: v0 with records → v1 published; the participants API still reads the history with v0 titles", async () => {
    const { api } = await preUpgradeWorld();
    expect(await seedVersionList(prisma, true)).toBe("inserted");
    await ready("review");
    await ready("participants");
    await historyReadsV0(api);
    const tools = await api.get("/api/emergency/tools");
    expect(tools.body.versionId).toBe("assessment-v1");
    expect(tools.body.tools.length).toBeGreaterThan(0);
    expect(await seedVersionList(prisma, true)).toBe("unchanged");
  });

  it("history keeps its own version's titles when the active version renames the same trigger", async () => {
    const { api } = await preUpgradeWorld();
    expect(await seedVersionList(prisma, true)).toBe("inserted"); // v1 published, v0 retired
    // An admin successor that keeps the trigger KEY but gives it a deliberately different title.
    const lifecycle = reviewApp.get(LifecycleService);
    const renamed = structuredClone(versionPayloadFor("assessment-v1")) as unknown as { triggers: { key: string; title: string }[] };
    const key = originalSeed.triggers[0]!.key;
    const trigger = renamed.triggers.find((t) => t.key === key)!;
    trigger.title = "عنوان محفّز مختلف للاختبار";
    expect(trigger.title).not.toBe(originalSeed.triggers[0]!.title);
    await lifecycle.create("assessment-v2-renamed", "assessment-v1", renamed as never);
    const created = (await sql(`SELECT content_hash FROM clinical.assessment_version WHERE id='assessment-v2-renamed'`))[0] as { content_hash: string };
    await lifecycle.publish("assessment-v2-renamed", `"${created.content_hash}"`);
    await ready("participants");

    // The v0 check-in still resolves its trigger title through v0, not through the active version.
    await historyReadsV0(api);
    // And a record made on the active version shows the new title: the two really differ.
    const fresh = await api.post("/api/tracking/check-ins", {
      versionId: "assessment-v2-renamed",
      occurredAt: new Date(Date.now() - 30_000).toISOString(),
      craving: 2,
      mood: 4,
      triggerKeys: [key],
    });
    expect(fresh.status, JSON.stringify(fresh.body)).toBe(201);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh" }).format(new Date());
    const list = await api.get(`/api/tracking/check-ins?from=${today}&to=${today}`);
    const byVersion = Object.fromEntries(
      list.body.checkIns.map((c: { versionId: string; triggers: { title: string }[] }) => [c.versionId, c.triggers[0]!.title]),
    );
    expect(byVersion).toEqual({
      "assessment-v0": originalSeed.triggers[0]!.title,
      "assessment-v2-renamed": "عنوان محفّز مختلف للاختبار",
    });
  });

  it("review: never replaces an admin-published non-seed version", async () => {
    await insertAdminVersion();
    expect(await seedVersionList(prisma, true)).toBe("inserted");
    await ready("review");
    expect(
      (await sql(`SELECT id,status FROM clinical.assessment_version WHERE status='published'`))[0],
    ).toEqual({ id: "admin-before-0.11", status: "published" });
    expect(
      (await sql(`SELECT status FROM clinical.assessment_version WHERE id='assessment-v1'`))[0],
    ).toEqual({ status: "draft" });
    expect(await seedVersionList(prisma, true)).toBe("unchanged");
  });

  it("participants: seeds stay drafts behind an admin-published version; legacy preferences over HTTP", async () => {
    await insertAdminVersion();
    await seedVersionList(prisma, false);
    await ready("participants");
    app.get(RateLimiter).reset();
    const person = await createParticipant();
    const api = await loginParticipant(app, person);
    for (const consent of (await api.get("/api/consents/current")).body as { consentKey: string; textVersion: string }[]) {
      expect((await api.post("/api/consents", { ...consent, accepted: true })).status).toBe(201);
    }
    await legacyPreferences(api);
    expect(
      (await sql(`SELECT id,status FROM clinical.assessment_version WHERE status='published'`))[0],
    ).toEqual({ id: "admin-before-0.11", status: "published" });
    expect(
      await sql(
        `SELECT id,status FROM clinical.assessment_version WHERE id IN ('assessment-v0','assessment-v1') ORDER BY id`,
      ),
    ).toEqual([
      { id: "assessment-v0", status: "draft" },
      { id: "assessment-v1", status: "draft" },
    ]);
    expect(await seedVersionList(prisma, false)).toBe("unchanged");
  });

  it("review: on an empty database publishes v1 after inserting ordered seeds", async () => {
    expect(await seedVersionList(prisma, true)).toBe("inserted");
    await ready("review");
    expect(
      await sql(`SELECT id,status,content_hash FROM clinical.assessment_version ORDER BY id`),
    ).toEqual([
      { id: "assessment-v0", status: "retired", content_hash: v0Hash },
      { id: "assessment-v1", status: "published", content_hash: v1Hash },
    ]);
    expect(await seedVersionList(prisma, true)).toBe("unchanged");
  });

  it("participants: on an empty database publishes v0 and inserts v1 as draft", async () => {
    expect(await seedVersionList(prisma, false)).toBe("inserted");
    await ready("participants");
    expect(
      await sql(`SELECT id,status,content_hash FROM clinical.assessment_version ORDER BY id`),
    ).toEqual([
      { id: "assessment-v0", status: "published", content_hash: v0Hash },
      { id: "assessment-v1", status: "draft", content_hash: v1Hash },
    ]);
    expect(await seedVersionList(prisma, false)).toBe("unchanged");
  });

  it("a seed id cannot be edited even as a draft; a successor draft can, and the next seed run still succeeds", async () => {
    expect(await seedVersionList(prisma, false)).toBe("inserted"); // v1 is a draft here
    const lifecycle = reviewApp.get(LifecycleService);
    const v1 = versionPayloadFor("assessment-v1") as Record<string, unknown>;
    await expect(lifecycle.replace("assessment-v1", v1 as never, `"${v1Hash}"`)).rejects.toMatchObject({
      problem: { status: 409, code: "SEED_VERSION_IMMUTABLE" },
    });
    expect((await sql(`SELECT content_hash FROM clinical.assessment_version WHERE id='assessment-v1'`))[0]).toEqual({ content_hash: v1Hash });
    // The way to change it: a successor draft based on v1, edited and published.
    await lifecycle.create("assessment-v1-edit", "assessment-v1", v1 as never);
    const edited = structuredClone(v1) as { meta: Record<string, unknown> };
    edited.meta = { ...edited.meta, name: "edited successor" };
    const created = (await sql(`SELECT content_hash FROM clinical.assessment_version WHERE id='assessment-v1-edit'`))[0] as { content_hash: string };
    await lifecycle.replace("assessment-v1-edit", edited as never, `"${created.content_hash}"`);
    const saved = (await sql(`SELECT content_hash FROM clinical.assessment_version WHERE id='assessment-v1-edit'`))[0] as { content_hash: string };
    await lifecycle.publish("assessment-v1-edit", `"${saved.content_hash}"`);
    expect(await seedVersionList(prisma, false)).toBe("unchanged");
    expect(await seedVersionList(prisma, true)).toBe("unchanged"); // an admin version is never replaced
    expect((await sql(`SELECT id FROM clinical.assessment_version WHERE status='published'`))[0]).toEqual({ id: "assessment-v1-edit" });
  });

  it("refuses to overwrite either seed id when its hash differs", async () => {
    await sql(
      `INSERT INTO clinical.assessment_version (id,status,content_hash,payload,published_at) VALUES ('assessment-v1','draft','wrong-hash','{}'::jsonb,NULL)`,
    );
    await expect(seedVersionList(prisma, true)).rejects.toBeInstanceOf(SeedConflictError);
    expect(
      (
        await sql(`SELECT content_hash FROM clinical.assessment_version WHERE id='assessment-v1'`)
      )[0],
    ).toEqual({ content_hash: "wrong-hash" });
  });
});
