import { createHash } from "node:crypto";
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
import { RateLimiter } from "../../src/auth/rate-limit";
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

const PUBLISH_LOCK = 714004;

type TestArticle = {
  key: string;
  title: string;
  language: string;
  stage: number | null;
  faith: string | null;
  readingMinutes: number;
  paragraphs: (string | null)[];
};

const FIXTURE_ARTICLES: TestArticle[] = [
  {
    key: "art-gen-2m",
    title: "مقال تجريبي ١",
    language: "ar",
    stage: null,
    faith: null,
    readingMinutes: 2,
    paragraphs: ["نص تجريبي للاختبار", null],
  },
  {
    key: "art-gen-3m",
    title: "مقال تجريبي ٢",
    language: "ar",
    stage: null,
    faith: null,
    readingMinutes: 3,
    paragraphs: ["نص تجريبي للاختبار"],
  },
  {
    key: "art-stage2-2m",
    title: "مقال تجريبي ٣",
    language: "ar",
    stage: 2,
    faith: null,
    readingMinutes: 2,
    paragraphs: ["نص تجريبي للاختبار"],
  },
  {
    key: "art-faith-alt",
    title: "مقال تجريبي ٤",
    language: "ar",
    stage: null,
    faith: "general",
    readingMinutes: 2,
    paragraphs: ["نص تجريبي للاختبار"],
  },
  {
    key: "art-long-8m",
    title: "مقال تجريبي ٥",
    language: "ar",
    stage: null,
    faith: null,
    readingMinutes: 8,
    paragraphs: ["نص تجريبي للاختبار"],
  },
  {
    key: "art-empty",
    title: "مقال تجريبي ٦",
    language: "ar",
    stage: null,
    faith: null,
    readingMinutes: 2,
    paragraphs: [null],
  },
  {
    key: "art-en-hidden",
    title: "Test article EN",
    language: "en",
    stage: null,
    faith: null,
    readingMinutes: 2,
    paragraphs: ["Test paragraph"],
  },
];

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
  app.get(RateLimiter).reset();
  const api = await loginParticipant(app, person);
  await acceptNotice(api);
  if (withZone)
    await sql(
      `INSERT INTO clinical.tracking_settings (subject_id, time_zone, started_on, updated_at) VALUES ($1::uuid, 'Asia/Riyadh', current_date - 30, now())`,
      [person.subjectId],
    );
  return { ...person, api };
}

async function publishFixtureVersion(
  versionId: string,
  articles: TestArticle[],
  faithOptions = [
    { key: "islam", title: "خيار تجريبي ١" },
    { key: "general", title: "خيار تجريبي ٢" },
  ],
) {
  const base = versionPayloadFor("assessment-v1") as Record<string, unknown>;
  const emergency = {
    ...(base.emergency as Record<string, unknown>),
    faithOptions,
  };
  const payload = { ...base, emergency, articles };
  const hash = contentHash(payload);
  await sql(
    `UPDATE clinical.assessment_version SET status = 'retired', retired_at = now() WHERE status = 'published'`,
  );
  await sql(
    `INSERT INTO clinical.assessment_version (id, status, content_hash, payload, published_at) VALUES ($1, 'published', $2, $3::jsonb, now()) ON CONFLICT (id) DO UPDATE SET status = 'published', content_hash = $2, payload = $3::jsonb, published_at = now(), retired_at = null`,
    [versionId, hash, JSON.stringify(payload)],
  );
  return versionId;
}

async function setSubmittedStage(subjectId: string, versionId: string, stage: number) {
  const rows = await sql(
    `INSERT INTO clinical.assessment_attempt (id, subject_id, assessment_version_id, status, is_mock, started_at, completed_at) VALUES (gen_random_uuid(), $1::uuid, $2, 'submitted', false, now() - interval '1 hour', now()) RETURNING id`,
    [subjectId, versionId],
  );
  const attemptId = rows[0]!.id as string;
  await sql(
    `INSERT INTO clinical.case_profile (id, attempt_id, assessment_version_id, stage, scores, ladder, distress_source, matched_rule_ids, raw_matched_rule_ids, payload) VALUES (gen_random_uuid(), $1::uuid, $2, $3, '{}'::jsonb, 1, 'none', '{}'::text[], '{}'::text[], '{}'::jsonb)`,
    [attemptId, versionId, stage],
  );
}

/** Poll until a predicate on the database holds — never a fixed sleep (GPT on #39). */
async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}
/** A backend waits on a row lock of clinical.subject_pathway (the in-transaction referral re-check). */
const waitingOnPathwayRow = async () =>
  Number(
    (
      await sql(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE '%subject_pathway%FOR SHARE%'`,
      )
    )[0]?.n,
  ) > 0;
/** A backend waits on the publication advisory lock 714004. */
const waitingOnPublicationLock = async () =>
  Number(
    (
      await sql(
        `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = ${PUBLISH_LOCK} AND NOT granted`,
      )
    )[0]?.n,
  ) > 0;
/** The daily pick the contract's rule yields for a pool (sorted by key). */
function expectedPick(subjectId: string, localDate: string, pool: string[]): string {
  const sorted = [...pool].sort();
  const digest = createHash("sha256").update(`${subjectId}:${localDate}`).digest("hex");
  return sorted[Number(BigInt(`0x${digest}`) % BigInt(sorted.length))]!;
}
const riyadhToday = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

const countFor = async (table: "reading_log" | "daily_pick", subjectId: string) =>
  Number(
    (
      await sql(`SELECT count(*)::int AS n FROM clinical.${table} WHERE subject_id = $1::uuid`, [
        subjectId,
      ])
    )[0]?.n,
  );

describe("ARENA-009 library and daily article API, contract 0.12.0-draft", () => {
  it("overlapping gates: a guest or staff account that still owes the notice gets the 403 first", async () => {
    const routes: [string, string, unknown?][] = [
      ["GET", "/api/library"],
      ["GET", "/api/library/daily"],
      ["GET", "/api/library/articles/art-gen-2m"],
      ["GET", "/api/library/reads?from=2026-11-01&to=2026-11-28"],
      ["POST", "/api/library/reads", {}],
    ];
    const call = (
      api: ReturnType<typeof client>,
      [method, route, body]: [string, string, unknown?],
    ) => (method === "GET" ? api.get(route) : api.post(route, body));
    app.get(RateLimiter).reset();
    const guest = client(app);
    expect((await guest.post("/api/auth/participant/guest", {})).status).toBe(201); // notice NOT accepted
    for (const route of routes) {
      const res = await call(guest, route);
      expect(res.status, route[1]).toBe(403);
      expect(res.body.code, route[1]).toBe("EMAIL_VERIFICATION_REQUIRED");
      expect(res.headers["cache-control"]).toBe("no-store");
    }
    const staff = await createParticipant();
    await sql(
      `INSERT INTO identity.role_grant (id, account_id, role, permission) VALUES (gen_random_uuid(), $1::uuid, 'reviewer', 'review.comment')`,
      [staff.accountId],
    );
    app.get(RateLimiter).reset();
    const staffApi = await loginParticipant(app, staff); // reviewer consents pending
    for (const route of routes) {
      const res = await call(staffApi, route);
      expect(res.status, route[1]).toBe(403);
      expect(res.body.code, route[1]).toBe("PARTICIPANT_ONLY");
    }
  });

  it("returns an empty library on immutable v1", async () => {
    const p = await participant();
    const lib = await p.api.get("/api/library");
    expect(lib.status).toBe(200);
    expect(lib.headers["cache-control"]).toBe("no-store");
    conforms("Library", lib.body);
    expect(lib.body.versionId).toBe("assessment-v1");
    expect(lib.body.articles).toEqual([]);
    expect(lib.body.stage).toBeNull();

    const daily = await p.api.get("/api/library/daily");
    expect(daily.status).toBe(200);
    conforms("DailyArticle", daily.body);
    expect(daily.body.article).toBeNull();
  });

  it("enforces gates (401, guest 403, stale consent 409, referral 409) on all five operations", async () => {
    await publishFixtureVersion("assessment-v2-lib-gates", FIXTURE_ARTICLES);
    const ops = [
      ["GET", "/api/library"],
      ["GET", "/api/library/daily"],
      ["GET", "/api/library/articles/art-gen-2m"],
      ["GET", "/api/library/reads?from=2026-11-01&to=2026-11-28"],
      [
        "POST",
        "/api/library/reads",
        {
          versionId: "assessment-v2-lib-gates",
          articleKey: "art-gen-2m",
          readAt: new Date().toISOString(),
        },
      ],
    ] as const;

    const anon = client(app);
    for (const [m, url, body] of ops) {
      const r = m === "GET" ? await anon.get(url) : await anon.post(url, body);
      expect(r.status).toBe(401);
      expect(r.headers["cache-control"]).toBe("no-store");
      conforms("Problem", r.body);
    }

    const guest = client(app);
    expect((await guest.post("/api/auth/participant/guest", {})).status).toBe(201);
    await acceptNotice(guest);
    for (const [m, url, body] of ops) {
      const r = m === "GET" ? await guest.get(url) : await guest.post(url, body);
      expect(r.status).toBe(403);
      expect(r.body.code).toBe("EMAIL_VERIFICATION_REQUIRED");
      expect(r.headers["cache-control"]).toBe("no-store");
    }

    const noConsent = await createParticipant();
    app.get(RateLimiter).reset();
    const noConsentApi = await loginParticipant(app, noConsent);
    for (const [m, url, body] of ops) {
      const r = m === "GET" ? await noConsentApi.get(url) : await noConsentApi.post(url, body);
      expect(r.status).toBe(409);
      expect(r.body.code).toBe("CONSENT_VERSION_STALE");
    }

    const referred = await participant();
    await sql(
      `INSERT INTO clinical.subject_pathway (subject_id, state, updated_at) VALUES ($1::uuid, 'REFERRAL_ACTIVE', now()) ON CONFLICT (subject_id) DO UPDATE SET state = 'REFERRAL_ACTIVE'`,
      [referred.subjectId],
    );
    for (const [m, url, body] of ops) {
      const r = m === "GET" ? await referred.api.get(url) : await referred.api.post(url, body);
      expect(r.status).toBe(409);
      expect(r.body.code).toBe("PATHWAY_REFERRAL_ACTIVE");
    }
  });

  it("filters by language, effective faith (including fallback), availability, and stage", async () => {
    const v = await publishFixtureVersion("assessment-v2-lib-vis", FIXTURE_ARTICLES);
    const p = await participant();

    // Default effective faith = "islam": art-faith-alt (faith="general") and art-en-hidden (language="en") are hidden
    const lib1 = await p.api.get("/api/library");
    expect(lib1.status).toBe(200);
    conforms("Library", lib1.body);
    const keys1 = (lib1.body.articles as { key: string; available: boolean }[]).map((a) => a.key);
    expect(keys1).toEqual([
      "art-gen-2m",
      "art-gen-3m",
      "art-stage2-2m",
      "art-long-8m",
      "art-empty",
    ]);
    expect(lib1.body.articles.find((a: { key: string }) => a.key === "art-empty").available).toBe(
      false,
    );

    // Unavailable or invisible or unknown article → 404 without code
    for (const key of ["art-empty", "art-faith-alt", "art-en-hidden", "does-not-exist"]) {
      const r = await p.api.get(`/api/library/articles/${key}`);
      expect(r.status).toBe(404);
      expect(r.body.code).toBeUndefined();
      conforms("Problem", r.body);
    }

    // Switch faith to "general" → art-faith-alt becomes visible & openable
    expect((await p.api.put("/api/participant/preferences", { faith: "general" })).status).toBe(
      200,
    );
    const art = await p.api.get("/api/library/articles/art-faith-alt");
    expect(art.status).toBe(200);
    conforms("Article", art.body);
    expect(art.body.paragraphs).toEqual(["نص تجريبي للاختبار"]);

    // Publish version where "general" is no longer offered → fallback to "islam"
    await publishFixtureVersion("assessment-v2-lib-fallback", FIXTURE_ARTICLES, [
      { key: "islam", title: "خيار تجريبي ١" },
    ]);
    const hiddenAgain = await p.api.get("/api/library/articles/art-faith-alt");
    expect(hiddenAgain.status).toBe(404);

    // Stage filter: caller with stage 2 sees stage=2 in library response
    await setSubmittedStage(p.subjectId, v, 2);
    const libStage = await p.api.get("/api/library");
    expect(libStage.body.stage).toBe(2);
  });

  it("keeps daily pick stable across calls, after reading today (including backdated readAt), after a late-committing read, and under concurrent first fetches", async () => {
    const v = await publishFixtureVersion("assessment-v2-lib-daily", FIXTURE_ARTICLES);

    // Before tracking zone is set → localDate and article are null
    const noZone = await participant(false);
    const d0 = await noZone.api.get("/api/library/daily");
    expect(d0.status).toBe(200);
    conforms("DailyArticle", d0.body);
    expect(d0.body).toEqual({ versionId: v, localDate: null, article: null });

    // Concurrent first fetches WITHOUT a stage → one stored pick
    const pNoStage = await participant();
    const [c1, c2] = await Promise.all([
      pNoStage.api.get("/api/library/daily"),
      pNoStage.api.get("/api/library/daily"),
    ]);
    expect(c1.status).toBe(200);
    expect(c2.status).toBe(200);
    conforms("DailyArticle", c1.body);
    expect(c1.body.article.key).toBe(c2.body.article.key);
    expect(["art-gen-2m", "art-gen-3m"]).toContain(c1.body.article.key);
    expect(await countFor("daily_pick", pNoStage.subjectId)).toBe(1);

    // Concurrent first fetches WITH a stage → one stored pick
    const pWithStage = await participant();
    await setSubmittedStage(pWithStage.subjectId, v, 2);
    const [s1, s2] = await Promise.all([
      pWithStage.api.get("/api/library/daily"),
      pWithStage.api.get("/api/library/daily"),
    ]);
    expect(s1.status).toBe(200);
    expect(s2.status).toBe(200);
    expect(s1.body.article.key).toBe(s2.body.article.key);
    expect(await countFor("daily_pick", pWithStage.subjectId)).toBe(1);

    // Opening and reading today keeps the same daily pick (even with yesterday's readAt)
    const pickedKey = pNoStage.subjectId ? c1.body.article.key : "";
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    const rToday = await pNoStage.api.post("/api/library/reads", {
      versionId: v,
      articleKey: pickedKey,
      readAt: new Date().toISOString(),
    });
    expect(rToday.status).toBe(201);
    conforms("ArticleRead", rToday.body);
    const rBackdated = await pNoStage.api.post("/api/library/reads", {
      versionId: v,
      articleKey: pickedKey,
      readAt: yesterday,
    });
    expect(rBackdated.status).toBe(201);
    const afterRead = await pNoStage.api.get("/api/library/daily");
    expect(afterRead.body.article.key).toBe(pickedKey);

    // Late-committing read of the VERY article the first fetch picks: held open across that fetch,
    // committed, then fetched again. Recomputing would now exclude it (read on an earlier day) and
    // pick the other one, so only the persisted pick keeps it.
    const pLate = await participant();
    const pool = ["art-gen-2m", "art-gen-3m"]; // visible, available, 2–3 minutes, no stage
    const target = expectedPick(pLate.subjectId, riyadhToday(), pool);
    const conn = new Client({ connectionString: TEST_DATABASE_URL });
    await conn.connect();
    try {
      await conn.query("BEGIN");
      await conn.query(
        `INSERT INTO clinical.reading_log (subject_id, version_id, article_key, read_at, local_date, recorded_at) VALUES ($1::uuid, $2, $3, now() - interval '2 days', current_date - 2, now() - interval '2 days')`,
        [pLate.subjectId, v, target],
      );
      const first = await pLate.api.get("/api/library/daily");
      expect(first.status).toBe(200);
      expect(first.body.article.key).toBe(target);
      await conn.query("COMMIT");
      const second = await pLate.api.get("/api/library/daily");
      expect(second.status).toBe(200);
      expect(second.body.article.key).toBe(target);
      // Control: without the stored pick the same state picks the OTHER article.
      await sql(`DELETE FROM clinical.daily_pick WHERE subject_id = $1::uuid`, [pLate.subjectId]);
      const recomputed = await pLate.api.get("/api/library/daily");
      expect(recomputed.body.article.key).not.toBe(target);
    } finally {
      await conn.end();
    }

    // Prefer articles not read on earlier days (recorded_at before today's local midnight)
    const pPrev = await participant();
    await sql(
      `INSERT INTO clinical.reading_log (subject_id, version_id, article_key, read_at, local_date, recorded_at) VALUES ($1::uuid, $2, 'art-gen-2m', now() - interval '2 days', current_date - 2, now() - interval '2 days')`,
      [pPrev.subjectId, v],
    );
    const dailyPrev = await pPrev.api.get("/api/library/daily");
    expect(dailyPrev.status).toBe(200);
    expect(dailyPrev.body.article.key).toBe("art-gen-3m");
  });

  it("handles referral race on daily pick insert and on read write (409, no row stored)", async () => {
    const v = await publishFixtureVersion("assessment-v2-lib-race", FIXTURE_ARTICLES);

    // Referral race on daily pick
    const p1 = await participant();
    await sql(
      `INSERT INTO clinical.subject_pathway (subject_id, state, updated_at) VALUES ($1::uuid, 'SELF_GUIDED', now())`,
      [p1.subjectId],
    );
    const c1 = new Client({ connectionString: TEST_DATABASE_URL });
    await c1.connect();
    try {
      await c1.query("BEGIN");
      await c1.query(
        `SELECT * FROM clinical.subject_pathway WHERE subject_id = $1::uuid FOR UPDATE`,
        [p1.subjectId],
      );
      const pending = p1.api.get("/api/library/daily");
      await until(waitingOnPathwayRow, "the daily pick to wait on the subject_pathway row");
      await c1.query(
        `UPDATE clinical.subject_pathway SET state = 'REFERRAL_ACTIVE' WHERE subject_id = $1::uuid`,
        [p1.subjectId],
      );
      await c1.query("COMMIT");
      const res = await pending;
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("PATHWAY_REFERRAL_ACTIVE");
      expect(await countFor("daily_pick", p1.subjectId)).toBe(0);
    } finally {
      await c1.end();
    }

    // Referral race on read write
    const p2 = await participant();
    await sql(
      `INSERT INTO clinical.subject_pathway (subject_id, state, updated_at) VALUES ($1::uuid, 'SELF_GUIDED', now())`,
      [p2.subjectId],
    );
    const c2 = new Client({ connectionString: TEST_DATABASE_URL });
    await c2.connect();
    try {
      await c2.query("BEGIN");
      await c2.query(
        `SELECT * FROM clinical.subject_pathway WHERE subject_id = $1::uuid FOR UPDATE`,
        [p2.subjectId],
      );
      const pending = p2.api.post("/api/library/reads", {
        versionId: v,
        articleKey: "art-gen-2m",
        readAt: new Date().toISOString(),
      });
      await until(waitingOnPathwayRow, "the read write to wait on the subject_pathway row");
      await c2.query(
        `UPDATE clinical.subject_pathway SET state = 'REFERRAL_ACTIVE' WHERE subject_id = $1::uuid`,
        [p2.subjectId],
      );
      await c2.query("COMMIT");
      const res = await pending;
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("PATHWAY_REFERRAL_ACTIVE");
      expect(await countFor("reading_log", p2.subjectId)).toBe(0);
    } finally {
      await c2.end();
    }
  });

  it("enforces 400 -> 409 CONTENT_VERSION_STALE -> 422 CONTENT_KEY_INVALID, same-day repeat (200) across publication and concurrency, and publication-lock order", async () => {
    const vA = await publishFixtureVersion("assessment-v2-lib-a", FIXTURE_ARTICLES);
    const p = await participant();

    // 400 schema failure
    const bad = await p.api.post("/api/library/reads", {
      versionId: "",
      articleKey: "Bad!",
      readAt: "nope",
    });
    expect(bad.status).toBe(400);

    // 409 CONTENT_VERSION_STALE
    const stale = await p.api.post("/api/library/reads", {
      versionId: "assessment-v1",
      articleKey: "art-gen-2m",
      readAt: new Date().toISOString(),
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("CONTENT_VERSION_STALE");
    expect(stale.body.currentVersionId).toBe(vA);

    // 422 CONTENT_KEY_INVALID on unavailable article
    const unavail = await p.api.post("/api/library/reads", {
      versionId: vA,
      articleKey: "art-empty",
      readAt: new Date().toISOString(),
    });
    expect(unavail.status).toBe(422);
    expect(unavail.body.code).toBe("CONTENT_KEY_INVALID");

    // Concurrent same-day submissions → one 201, one 200, one row
    const nowIso = new Date().toISOString();
    const [r1, r2] = await Promise.all([
      p.api.post("/api/library/reads", { versionId: vA, articleKey: "art-gen-2m", readAt: nowIso }),
      p.api.post("/api/library/reads", { versionId: vA, articleKey: "art-gen-2m", readAt: nowIso }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 201]);
    expect(r1.body.readId).toBe(r2.body.readId);
    expect(await countFor("reading_log", p.subjectId)).toBe(1);

    // Same-day repeat across a publication that keeps the key → 200 with original versionId & title
    const vBArticles = FIXTURE_ARTICLES.map((a) =>
      a.key === "art-gen-2m" ? { ...a, title: "عنوان جديد بعد النشر" } : a,
    );
    const vB = await publishFixtureVersion("assessment-v2-lib-b", vBArticles);
    const repeat = await p.api.post("/api/library/reads", {
      versionId: vB,
      articleKey: "art-gen-2m",
      readAt: new Date().toISOString(),
    });
    expect(repeat.status).toBe(200);
    expect(repeat.body.versionId).toBe(vA);
    expect(repeat.body.article.title).toBe("مقال تجريبي ١");
    expect(await countFor("reading_log", p.subjectId)).toBe(1);

    // Publication-lock order: hold exclusive lock 714004, publish vC, release → write against vB sees 409 CONTENT_VERSION_STALE
    const lockConn = new Client({ connectionString: TEST_DATABASE_URL });
    await lockConn.connect();
    try {
      await lockConn.query("BEGIN");
      await lockConn.query(`SELECT pg_advisory_xact_lock($1::bigint)`, [PUBLISH_LOCK]);
      const pendingWrite = p.api.post("/api/library/reads", {
        versionId: vB,
        articleKey: "art-gen-3m",
        readAt: new Date().toISOString(),
      });
      await until(waitingOnPublicationLock, "the read write to wait on the publication");
      const base = versionPayloadFor("assessment-v1") as Record<string, unknown>;
      const payloadC = { ...base, articles: vBArticles };
      await lockConn.query(
        `UPDATE clinical.assessment_version SET status = 'retired', retired_at = now() WHERE status = 'published'`,
      );
      await lockConn.query(
        `INSERT INTO clinical.assessment_version (id, status, content_hash, payload, published_at) VALUES ('assessment-v2-lib-c', 'published', $1, $2::jsonb, now())`,
        [contentHash(payloadC), JSON.stringify(payloadC)],
      );
      await lockConn.query("COMMIT");
      const res = await pendingWrite;
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("CONTENT_VERSION_STALE");
      expect(res.body.currentVersionId).toBe("assessment-v2-lib-c");
    } finally {
      await lockConn.end();
    }
  });

  it("a read write holds the shared lock while a publication waits: the read keeps its version", async () => {
    const vW = await publishFixtureVersion("assessment-v2-lib-w", FIXTURE_ARTICLES);
    const p = await participant();
    const blocker = new Client({ connectionString: TEST_DATABASE_URL });
    const publisher = new Client({ connectionString: TEST_DATABASE_URL });
    await blocker.connect();
    await publisher.connect();
    try {
      // Hold the write between its version read (under the shared lock) and its insert: the insert
      // needs ROW EXCLUSIVE on reading_log, which a SHARE table lock blocks.
      await blocker.query("BEGIN; LOCK TABLE clinical.reading_log IN SHARE MODE");
      const write = p.api.post("/api/library/reads", {
        versionId: vW,
        articleKey: "art-gen-2m",
        readAt: new Date().toISOString(),
      });
      await until(async () => {
        const rows = await sql(
          `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'relation' AND relation = 'clinical.reading_log'::regclass AND NOT granted`,
        );
        return Number(rows[0]?.n) > 0;
      }, "the write to hold the shared lock and wait on its insert");
      await publisher.query("BEGIN");
      const base = versionPayloadFor("assessment-v1") as Record<string, unknown>;
      const renamed = FIXTURE_ARTICLES.map((a) =>
        a.key === "art-gen-2m" ? { ...a, title: "عنوان بعد النشر" } : a,
      );
      const payloadX = { ...base, articles: renamed };
      const publish = (async () => {
        await publisher.query(`SELECT pg_advisory_xact_lock($1::bigint)`, [PUBLISH_LOCK]);
        await publisher.query(
          `UPDATE clinical.assessment_version SET status = 'retired', retired_at = now() WHERE status = 'published'`,
        );
        await publisher.query(
          `INSERT INTO clinical.assessment_version (id, status, content_hash, payload, published_at) VALUES ('assessment-v2-lib-x', 'published', $1, $2::jsonb, now())`,
          [contentHash(payloadX), JSON.stringify(payloadX)],
        );
      })();
      await until(waitingOnPublicationLock, "the publication to wait on the write");
      await blocker.query("COMMIT");
      const res = await write;
      expect(res.status).toBe(201);
      conforms("ArticleRead", res.body);
      expect(res.body.versionId).toBe(vW);
      await publish;
      await publisher.query("COMMIT");
      const today = riyadhToday();
      const list = await p.api.get(`/api/library/reads?from=${today}&to=${today}`);
      expect(list.body.reads[0]).toMatchObject({
        versionId: vW,
        article: { key: "art-gen-2m", title: "مقال تجريبي ١" },
      });
    } finally {
      await blocker.end();
      await publisher.end();
    }
  });
});
