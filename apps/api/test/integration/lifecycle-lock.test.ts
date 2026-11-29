import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import {
  bootApp,
  client,
  createParticipant,
  loginParticipant,
  resetDatabase,
  sql,
  TEST_DATABASE_URL,
} from "./harness";
import { RateLimiter } from "../../src/auth/rate-limit";
import { contentHash, versionPayloadFor } from "../../src/versions/seed-payload";

/**
 * The ACCOUNT LIFECYCLE LOCK (contract 0.15.0-draft, privacy block): every participant write — and
 * every login — locks the account row first, so a deletion (account row FOR UPDATE) and a write
 * never interleave.
 *
 * The deletion itself ships in 012a's next step; here a stand-in deleter does what it will do — lock
 * the account FOR UPDATE, delete the subject's rows and the account, commit — on its own connection.
 * Both race orders are driven deterministically: a waiter is released only once PostgreSQL shows it
 * actually waiting for a lock (pg_locks), never after a sleep.
 */

let app: INestApplication;
type Api = ReturnType<typeof client>;
const VERSION = "assessment-v1-lifecycle";
const ZONE = "Asia/Riyadh";
const PUBLISH_LOCK = 714004;

beforeAll(async () => {
  await resetDatabase();
  // One active version with a real (verbatim, v0) exercise step and the v1 faith option, so
  // exercise sessions and preferences succeed — the races are about locks, not validation.
  const payload = structuredClone(versionPayloadFor("assessment-v1")) as Record<string, unknown>;
  const exercises = payload.exercises as { steps: { text: string | null }[] }[];
  exercises[0]!.steps[0]!.text = "تمرين إعادة التدريب التخيلي مرتين يومياً، من 5 إلى 10 دقائق.";
  await sql(
    `UPDATE clinical.assessment_version SET status = 'retired', retired_at = now() WHERE status = 'published'`,
  );
  await sql(
    `INSERT INTO clinical.assessment_version (id, status, content_hash, payload, published_at) VALUES ($1, 'published', $2, $3::jsonb, now())`,
    [VERSION, contentHash(payload), JSON.stringify(payload)],
  );
  app = await bootApp(undefined, { env: { REVIEW_BUILD: "false" } });
}, 60_000);

afterAll(async () => {
  await app?.close();
});

beforeEach(async () => {
  app.get(RateLimiter).reset();
});

const open: Client[] = [];
async function connect(): Promise<Client> {
  const c = new Client({ connectionString: TEST_DATABASE_URL });
  await c.connect();
  open.push(c);
  return c;
}

// A failed assertion must not leave a lock held (the request and app.close would wait forever).
afterEach(async () => {
  for (const c of open.splice(0)) await c.end().catch(() => undefined);
});

async function acceptNotice(api: Api): Promise<void> {
  const current = await api.get("/api/consents/current");
  for (const consent of current.body as { consentKey: string; textVersion: string }[]) {
    const res = await api.post("/api/consents", {
      consentKey: consent.consentKey,
      textVersion: consent.textVersion,
      accepted: true,
    });
    expect(res.status).toBe(201);
  }
}

async function participant() {
  app.get(RateLimiter).reset();
  const account = await createParticipant();
  const api = await loginParticipant(app, account);
  await acceptNotice(api);
  await sql(
    `INSERT INTO clinical.tracking_settings (subject_id, time_zone, started_on, updated_at) VALUES ($1::uuid, $2, '2026-11-01', now())`,
    [account.subjectId, ZONE],
  );
  await sql(
    `INSERT INTO clinical.subject_pathway (subject_id, state, updated_at) VALUES ($1::uuid, 'SELF_GUIDED', now())`,
    [account.subjectId],
  );
  app.get(RateLimiter).reset();
  return { ...account, api };
}
type Person = Awaited<ReturnType<typeof participant>>;

const checkIn = () => ({
  versionId: VERSION,
  occurredAt: new Date(Date.now() - 60_000).toISOString(),
  craving: 4,
  mood: 3,
  triggerKeys: ["stress"],
});
const session = () => ({
  versionId: VERSION,
  exerciseKey: "exercise.breathing",
  startedAt: new Date(Date.now() - 60_000).toISOString(),
  endedAt: new Date().toISOString(),
  completedSteps: 1,
});

/** The stand-in deleter: BEGIN, lock the account FOR UPDATE (may wait), delete everything. */
async function startDeleter(accountId: string, subjectId: string) {
  const c = await connect();
  const pid = (await c.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`)).rows[0]!.pid;
  await c.query("BEGIN");
  const locked = c
    .query(`SELECT id FROM identity.account WHERE id = $1::uuid FOR UPDATE`, [accountId])
    .then(async () => {
      for (const table of [
        "check_in",
        "exercise_session",
        "share_grant",
        "tracking_settings",
        "subject_pathway",
      ])
        await c.query(`DELETE FROM clinical.${table} WHERE subject_id = $1::uuid`, [subjectId]);
      await c.query(`DELETE FROM identity.account WHERE id = $1::uuid`, [accountId]);
    });
  locked.catch(() => undefined);
  return {
    pid,
    locked,
    commit: async () => {
      await locked;
      await c.query("COMMIT");
    },
  };
}

/** Holds a lock on its own connection until released; `take` runs the locking statement. */
async function hold(take: (c: Client) => Promise<unknown>) {
  const c = await connect();
  await c.query("BEGIN");
  await take(c);
  return async () => {
    await c.query("COMMIT");
  };
}

const waitingNow = async () =>
  Number((await sql(`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`))[0]!.n);

/**
 * Waits until PostgreSQL shows a backend really blocked on a lock: more ungranted lock requests than
 * `baseline`, or (with `pid`) one from that backend. Fails after 10 s.
 */
async function waitForLockWait(options: { pid?: number; baseline?: number }): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    const n = options.pid
      ? Number(
          (
            await sql(`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND pid = $1`, [
              options.pid,
            ])
          )[0]!.n,
        )
      : await waitingNow();
    if (n > (options.pid ? 0 : (options.baseline ?? 0))) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`no backend ${options.pid ?? ""} is waiting for a lock`);
}

const count = async (table: string, subjectId: string) =>
  Number(
    (
      await sql(`SELECT count(*)::int AS n FROM ${table} WHERE subject_id = $1::uuid`, [subjectId])
    )[0]!.n,
  );
const accountExists = async (id: string) =>
  Number(
    (await sql(`SELECT count(*)::int AS n FROM identity.account WHERE id = $1::uuid`, [id]))[0]!.n,
  ) === 1;

/** Delete first: the deleter holds the account; `write` must wait, then answer 401. */
async function deleteFirst(person: Person, write: () => Promise<{ status: number }>) {
  const deleter = await startDeleter(person.accountId, person.subjectId);
  await deleter.locked;
  const before = await waitingNow();
  const pending = write();
  await waitForLockWait({ baseline: before }); // the request is blocked on the account row
  await deleter.commit();
  expect((await pending).status).toBe(401);
}

/** Write first: `block` pauses the write after its account lock; the deleter must queue behind it. */
async function writeFirst(
  person: Person,
  block: (c: Client) => Promise<unknown>,
  write: () => Promise<{ status: number }>,
  expected: number,
) {
  const release = await hold(block);
  const before = await waitingNow();
  const pending = write();
  await waitForLockWait({ baseline: before }); // holds the account FOR SHARE, waits on `block`
  const deleter = await startDeleter(person.accountId, person.subjectId);
  await waitForLockWait({ pid: deleter.pid }); // the delete waits for the in-flight write
  await release();
  expect((await pending).status).toBe(expected);
  await deleter.commit();
}

const publishLock = (c: Client) =>
  c.query(`SELECT pg_advisory_xact_lock($1::bigint)`, [PUBLISH_LOCK]);

describe("the account lifecycle lock", { timeout: 30_000 }, () => {
  it("check-in — delete first: waits, 401, nothing written", async () => {
    const person = await participant();
    await deleteFirst(person, () => person.api.post("/api/tracking/check-ins", checkIn()));
    expect(await count("clinical.check_in", person.subjectId)).toBe(0);
  });

  it("check-in — write first: the delete waits for it, then removes it", async () => {
    const person = await participant();
    await writeFirst(
      person,
      publishLock,
      () => person.api.post("/api/tracking/check-ins", checkIn()),
      201,
    );
    expect(await count("clinical.check_in", person.subjectId)).toBe(0);
  });

  it("exercise session — delete first: waits, 401, nothing written", async () => {
    const person = await participant();
    await deleteFirst(person, () => person.api.post("/api/exercises/sessions", session()));
    expect(await count("clinical.exercise_session", person.subjectId)).toBe(0);
  });

  it("exercise session — write first: the delete waits for it, then removes it", async () => {
    const person = await participant();
    await writeFirst(
      person,
      publishLock,
      () => person.api.post("/api/exercises/sessions", session()),
      201,
    );
    expect(await count("clinical.exercise_session", person.subjectId)).toBe(0);
  });

  it("share create — delete first: waits, 401, no grant", async () => {
    const person = await participant();
    await deleteFirst(person, () =>
      person.api.post("/api/participant/report/shares", { expiresInDays: 7 }),
    );
    expect(await count("clinical.share_grant", person.subjectId)).toBe(0);
  });

  it("share create — write first: the delete waits for it, then removes the grant", async () => {
    const person = await participant();
    await writeFirst(
      person,
      (c) =>
        c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
          `share-grant:${person.subjectId}`,
        ]),
      () => person.api.post("/api/participant/report/shares", { expiresInDays: 7 }),
      201,
    );
    expect(await count("clinical.share_grant", person.subjectId)).toBe(0);
  });

  it("tracking settings — delete first: waits, 401 (never 500), nothing written", async () => {
    const person = await participant();
    await sql(`DELETE FROM clinical.tracking_settings WHERE subject_id = $1::uuid`, [
      person.subjectId,
    ]);
    await deleteFirst(person, () => person.api.put("/api/tracking/settings", { timeZone: ZONE }));
    expect(await count("clinical.tracking_settings", person.subjectId)).toBe(0);
  });

  it("plain login — delete first: waits, 401, no session (no foreign-key 500)", async () => {
    const target = await createParticipant();
    const deleter = await startDeleter(target.accountId, target.subjectId);
    await deleter.locked;
    const before = await waitingNow();
    const login = client(app).post("/api/auth/login", {
      email: target.email,
      password: target.password,
    });
    await waitForLockWait({ baseline: before });
    await deleter.commit();
    expect((await login).status).toBe(401);
    expect(await accountExists(target.accountId)).toBe(false);
  });

  it("login with a guest claim — delete first: waits, 401; the guest keeps its account", async () => {
    const target = await createParticipant();
    const guestApi = client(app);
    const guest = await guestApi.post("/api/auth/participant/guest", {});
    expect(guest.status).toBe(201);
    const guestId = (guest.body as { accountId: string }).accountId;
    const deleter = await startDeleter(target.accountId, target.subjectId);
    await deleter.locked;
    const before = await waitingNow();
    const login = guestApi.post("/api/auth/login", {
      email: target.email,
      password: target.password,
    });
    await waitForLockWait({ baseline: before });
    await deleter.commit();
    expect((await login).status).toBe(401);
    expect(await accountExists(guestId)).toBe(true);
  });

  it("login with a guest claim — claim first: the delete waits; the login succeeds and its session dies with the account", async () => {
    const target = await createParticipant();
    await sql(
      `INSERT INTO clinical.subject_pathway (subject_id, state, updated_at) VALUES ($1::uuid, 'SELF_GUIDED', now())`,
      [target.subjectId],
    );
    const guestApi = client(app);
    const guest = await guestApi.post("/api/auth/participant/guest", {});
    expect(guest.status).toBe(201);
    // The claim locks guest → target (FOR SHARE) → both pathway rows; holding the target's pathway
    // row pauses it after the target lock.
    const release = await hold((c) =>
      c.query(`SELECT 1 FROM clinical.subject_pathway WHERE subject_id = $1::uuid FOR UPDATE`, [
        target.subjectId,
      ]),
    );
    const before = await waitingNow();
    const login = guestApi.post("/api/auth/login", {
      email: target.email,
      password: target.password,
    });
    await waitForLockWait({ baseline: before });
    const deleter = await startDeleter(target.accountId, target.subjectId);
    await waitForLockWait({ pid: deleter.pid }); // the delete waits for the claim
    await release();
    expect((await login).status).toBe(200);
    await deleter.commit();
    expect(await accountExists(target.accountId)).toBe(false);
    expect((await guestApi.get("/api/me")).status).toBe(401); // the new session went with it
  });

  it("concurrent writers of the account row itself all succeed (FOR UPDATE from the start: no deadlock)", async () => {
    const person = await participant();
    const writes = Array.from({ length: 8 }, (_, i) =>
      i % 2 === 0
        ? person.api.put("/api/participant/reminder-settings", {
            riskReminder: i % 4 === 0,
            checkInReminder: true,
          })
        : person.api.put("/api/participant/preferences", { faith: "islam" }),
    );
    expect((await Promise.all(writes)).map((r) => r.status)).toEqual(Array(8).fill(200));
    const row = (
      await sql(`SELECT faith FROM identity.account WHERE id = $1::uuid`, [person.accountId])
    )[0]!;
    expect(row.faith).toBe("islam");
  });
});
