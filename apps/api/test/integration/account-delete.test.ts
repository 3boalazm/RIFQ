import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";
import { parse } from "yaml";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Logger, type INestApplication } from "@nestjs/common";
import {
  bootApp,
  client,
  createParticipant,
  grantRole,
  loginParticipant,
  recordMigrations,
  resetDatabase,
  sql,
  STRONG_PASSWORD,
} from "./harness";
import { seedVersion } from "./seed";
import { RateLimiter } from "../../src/auth/rate-limit";
import {
  DeletionService,
  DELETE_PASSWORD_BUDGET,
  LEDGER_LOCK_KEY,
} from "../../src/privacy/deletion.service";
import { checkChain, DELETION_LEDGER_STORE, GENESIS, sha256Hex } from "../../src/privacy/ledger";
import { DeletionReconciler } from "../../src/privacy/reconciler";
import { FakeLedgerStore } from "./fake-ledger-store";
import { OperationJournal } from "../../src/privacy/journal";

/**
 * ARENA-012a — deleteMyAccount (contract 0.15.1-draft, privacy block, D50/D51) on a real
 * PostgreSQL, against a local fake of the owner's off-host ledger store. Without a store the
 * operation answers 503 DELETION_UNAVAILABLE before the lock (no password verified or counted).
 */
const spec = parse(
  readFileSync(path.resolve(__dirname, "../../../../contracts/openapi/masaha-v0.yaml"), "utf8"),
) as { components: { schemas: Record<string, unknown> } };
const ajv = new Ajv2020({ strict: false });
ajv.addSchema({ $id: "masaha", components: spec.components });
function conformsTo(schema: string, body: unknown): void {
  const validate = ajv.compile({ $ref: `masaha#/components/schemas/${schema}` });
  expect(validate(body), `${schema}: ${JSON.stringify(validate.errors)}`).toBe(true);
}

const DELETE = "/api/participant/account/delete";
const V0 = "assessment-v0";
type Api = ReturnType<typeof client>;
type Person = { api: Api; accountId: string; subjectId: string; email: string };

let dir: string;
let journalPath: string;
let store: FakeLedgerStore;
let app: INestApplication;

async function boot(withStore = true): Promise<INestApplication> {
  return bootApp(undefined, {
    env: {
      REVIEW_BUILD: "false",
      MASAHA_DELETION_JOURNAL: withStore ? journalPath : undefined,
      DELETION_RECONCILE_RETRY_MS: "600000",
    },
    overrides: withStore ? [{ token: DELETION_LEDGER_STORE, value: store }] : [],
  });
}

beforeAll(async () => {
  await resetDatabase();
  await seedVersion();
  // Readiness compares against the applied migrations (the harness applies SQL directly).
  await recordMigrations(
    readdirSync(path.join(__dirname, "..", "..", "prisma", "migrations"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name),
  );
});

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "masaha-journal-"));
  journalPath = path.join(dir, "deletion.journal");
  store = new FakeLedgerStore();
  // A fresh off-host store per test, so the cache of the previous one goes too.
  await sql(`DELETE FROM identity.deletion_ledger`);
  delete process.env.MASAHA_DELETION_FAULT;
  app = await boot();
  app.get(RateLimiter).reset();
}, 60_000);

afterEach(async () => {
  delete process.env.MASAHA_DELETION_FAULT;
  vi.restoreAllMocks();
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

afterAll(() => {
  delete process.env.MASAHA_DELETION_JOURNAL;
});

async function acceptNotice(api: Api): Promise<void> {
  const current = await api.get("/api/consents/current");
  for (const consent of current.body) {
    await api.post("/api/consents", {
      consentKey: consent.consentKey,
      textVersion: consent.textVersion,
      accepted: true,
    });
  }
}

async function participant(on = app): Promise<Person> {
  on.get(RateLimiter).reset();
  const account = await createParticipant();
  const api = await loginParticipant(on, account);
  await acceptNotice(api);
  on.get(RateLimiter).reset();
  return { api, ...account };
}

/** Rows in every subject/account table, plus a live share grant (token returned). */
async function rowsEverywhere(p: Person): Promise<string> {
  const s = p.subjectId;
  await sql(
    `INSERT INTO clinical.assessment_attempt (id, subject_id, assessment_version_id, status, is_mock, started_at, completed_at, sex)
     VALUES (gen_random_uuid(), $1::uuid, $2, 'in_progress', false, now(), null, 'm')`,
    [s, V0],
  );
  await sql(
    `INSERT INTO clinical.tracking_settings (subject_id, time_zone, started_on, updated_at) VALUES ($1::uuid, 'Asia/Riyadh', '2026-11-01', now())`,
    [s],
  );
  await sql(
    `INSERT INTO clinical.check_in (id, subject_id, version_id, occurred_at, local_date, craving, mood, trigger_keys) VALUES (gen_random_uuid(), $1::uuid, $2, now(), '2026-11-20', 4, 3, '{}')`,
    [s, V0],
  );
  await sql(
    `INSERT INTO clinical.lapse_event (id, subject_id, version_id, occurred_at, local_date, duration_minutes, channel_key, trigger_key, action_channel_key, recorded_at, deletable_until)
     VALUES (gen_random_uuid(), $1::uuid, $2, now(), '2026-11-21', 20, 'tube', 'stress', 'tube', now(), now() + interval '1 day')`,
    [s, V0],
  );
  await sql(
    `INSERT INTO clinical.exercise_session (subject_id, version_id, exercise_key, started_at, ended_at, local_date, completed_steps) VALUES ($1::uuid, $2, 'x', now(), now(), '2026-11-22', 1)`,
    [s, V0],
  );
  await sql(
    `INSERT INTO clinical.emergency_use (subject_id, version_id, tool_key, craving_before, started_at, ended_at, local_date) VALUES ($1::uuid, $2, 't', 5, now(), now(), '2026-11-23')`,
    [s, V0],
  );
  await sql(
    `INSERT INTO clinical.reading_log (subject_id, version_id, article_key, read_at, local_date) VALUES ($1::uuid, $2, 'a', now(), '2026-11-24')`,
    [s, V0],
  );
  await sql(
    `INSERT INTO clinical.daily_pick (subject_id, local_date, version_id, stage, faith, article_key) VALUES ($1::uuid, '2026-11-24', $2, 2, 'islam', 'a')`,
    [s, V0],
  );
  await sql(
    `INSERT INTO clinical.subject_pathway (subject_id, state, updated_at) VALUES ($1::uuid, 'SELF_GUIDED', now())`,
    [s],
  );
  const token = randomBytes(32).toString("base64url");
  const { createHash } = await import("node:crypto");
  const [grant] = await sql(
    `INSERT INTO clinical.share_grant (id, subject_id, token_hash, expires_at) VALUES (gen_random_uuid(), $1::uuid, $2, now() + interval '7 days') RETURNING id`,
    [s, createHash("sha256").update(token).digest()],
  );
  await sql(
    `INSERT INTO clinical.share_access (grant_id, kind, outcome) VALUES ($1::uuid, 'view', 'served')`,
    [grant?.id],
  );
  return token;
}

/** Every identity/clinical table with a subject or account column (so a table added later is covered). */
async function residue(p: {
  accountId: string;
  subjectId: string;
}): Promise<Record<string, number>> {
  const columns = await sql(
    `SELECT table_schema, table_name, column_name FROM information_schema.columns
     WHERE table_schema IN ('identity', 'clinical') AND (column_name = 'subject_id' OR column_name LIKE '%account_id')
     ORDER BY 1, 2, 3`,
  );
  const out: Record<string, number> = {};
  for (const c of columns) {
    const table = `${c.table_schema}.${c.table_name}`;
    // Registration EVENTS stay until their 48-hour purge (contract): checked separately.
    if (table === "identity.registration_event") continue;
    const value = c.column_name === "subject_id" ? p.subjectId : p.accountId;
    const [row] = await sql(
      `SELECT count(*)::int AS n FROM ${table} WHERE ${c.column_name} = $1::uuid`,
      [value],
    );
    out[`${table}.${c.column_name}`] = row?.n as number;
  }
  const [attempts] = await sql(
    `SELECT count(*)::int AS n FROM clinical.assessment_response r JOIN clinical.assessment_attempt a ON a.id = r.attempt_id WHERE a.subject_id = $1::uuid`,
    [p.subjectId],
  );
  out["clinical.assessment_response(via attempt)"] = attempts?.n as number;
  const [account] = await sql(
    `SELECT count(*)::int AS n FROM identity.account WHERE id = $1::uuid`,
    [p.accountId],
  );
  out["identity.account.id"] = account?.n as number;
  return out;
}

const zero = (counts: Record<string, number>) =>
  Object.fromEntries(Object.keys(counts).map((key) => [key, 0]));

// ──────────────────────────────────────────── gates

describe("gates (every response no-store)", () => {
  it("401 without a session", async () => {
    const res = await client(app).post(DELETE, { confirm: true });
    expect(res.status).toBe(401);
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("403 PERMISSION_DENIED without the CSRF header, before anything else", async () => {
    const p = await participant();
    const res = await p.api.postNoCsrf(DELETE, { confirm: true, password: STRONG_PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PERMISSION_DENIED");
    expect((await residue(p))["identity.account.id"]).toBe(1);
  });

  it("403 PARTICIPANT_ONLY for staff", async () => {
    const account = await createParticipant();
    await grantRole(account.accountId, "reviewer", ["review.comment"]);
    app.get(RateLimiter).reset();
    const api = await loginParticipant(app, account);
    const res = await api.post(DELETE, { confirm: true, password: STRONG_PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PARTICIPANT_ONLY");
  });

  it.each([
    ["no body fields", {}, "/confirm"],
    ["confirm false", { confirm: false, password: STRONG_PASSWORD }, "/confirm"],
    ["registered without a password", { confirm: true }, "/password"],
    ["an empty password", { confirm: true, password: "" }, "/password"],
    ["an unknown field", { confirm: true, password: STRONG_PASSWORD, extra: 1 }, "/"],
  ])("400 for %s, fields named, the value never echoed", async (_name, body, field) => {
    const p = await participant();
    const res = await p.api.post(DELETE, body);
    expect(res.status).toBe(400);
    expect(res.body.detail).toContain(field);
    expect(JSON.stringify(res.body)).not.toContain(STRONG_PASSWORD);
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("400 for a guest that sends a password", async () => {
    const api = client(app);
    expect((await api.post("/api/auth/participant/guest", {})).status).toBe(201);
    const res = await api.post(DELETE, { confirm: true, password: "x" });
    expect(res.status).toBe(400);
    expect(res.body.detail).toContain("/password");
  });

  it("is not consent-gated: a participant who never accepted the notice reaches the delete", async () => {
    app.get(RateLimiter).reset();
    const account = await createParticipant();
    const api = await loginParticipant(app, account);
    const res = await api.post(DELETE, { confirm: true, password: STRONG_PASSWORD });
    expect(res.status).toBe(204);
  });
});

describe("deletion not enabled (no off-host store): 503 DELETION_UNAVAILABLE before the lock", () => {
  it("verifies and counts no password, changes nothing, and the API stays ready", async () => {
    await app.close();
    app = await boot(false);
    const p = await participant();
    const verify = vi.spyOn(app.get(DeletionService), "verify");
    for (const password of [
      STRONG_PASSWORD,
      "wrong-1",
      "wrong-2",
      "wrong-3",
      "wrong-4",
      "wrong-5",
      "wrong-6",
    ]) {
      const res = await p.api.post(DELETE, { confirm: true, password });
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("DELETION_UNAVAILABLE");
      expect(res.headers["cache-control"]).toBe("no-store");
      conformsTo("DeletionUnavailableProblem", res.body);
    }
    expect(verify).not.toHaveBeenCalled();
    const [row] = await sql(`SELECT delete_fail_count FROM identity.account WHERE id = $1::uuid`, [
      p.accountId,
    ]);
    expect(row?.delete_fail_count).toBe(0);
    expect((await p.api.get("/api/me")).status).toBe(200);
    expect((await client(app).get("/api/health/ready")).status).toBe(200);
  });
});

// ──────────────────────────────────────────── the password budget

describe("the password budget (inside the lock)", () => {
  it("a wrong password is 403 PASSWORD_INCORRECT, counted and committed, nothing deleted", async () => {
    const p = await participant();
    const res = await p.api.post(DELETE, { confirm: true, password: "not-the-password" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PASSWORD_INCORRECT");
    conformsTo("PasswordIncorrectProblem", res.body);
    const [row] = await sql(
      `SELECT delete_fail_count, delete_fail_window_start FROM identity.account WHERE id = $1::uuid`,
      [p.accountId],
    );
    expect(row?.delete_fail_count).toBe(1);
    expect(row?.delete_fail_window_start).not.toBeNull();
    expect(store.entries).toHaveLength(0);
    expect((await p.api.get("/api/me")).status).toBe(200);
  });

  it("after 5 wrong passwords the next request is 429 with Retry-After, WITHOUT verifying (even the right one)", async () => {
    const p = await participant();
    const verify = vi.spyOn(app.get(DeletionService), "verify");
    for (let i = 0; i < DELETE_PASSWORD_BUDGET.max; i++) {
      expect((await p.api.post(DELETE, { confirm: true, password: `wrong-${i}` })).status).toBe(
        403,
      );
    }
    const res = await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("RATE_LIMITED");
    const retry = Number(res.headers["retry-after"]);
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(15 * 60);
    expect(verify).toHaveBeenCalledTimes(DELETE_PASSWORD_BUDGET.max);
    expect((await p.api.get("/api/me")).status).toBe(200);
  });

  it("concurrent wrong passwords: at most 5 verifications per window (argon2 calls counted)", async () => {
    const p = await participant();
    const verify = vi.spyOn(app.get(DeletionService), "verify");
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        p.api.post(DELETE, { confirm: true, password: `wrong-${i}` }),
      ),
    );
    expect(verify.mock.calls.length).toBeLessThanOrEqual(DELETE_PASSWORD_BUDGET.max);
    expect(results.filter((r) => r.status === 403)).toHaveLength(DELETE_PASSWORD_BUDGET.max);
    expect(results.filter((r) => r.status === 429)).toHaveLength(12 - DELETE_PASSWORD_BUDGET.max);
  });

  it("the window is fixed from the first wrong password: after it, the budget starts again", async () => {
    const p = await participant();
    for (let i = 0; i < DELETE_PASSWORD_BUDGET.max; i++)
      await p.api.post(DELETE, { confirm: true, password: "nope" });
    expect((await p.api.post(DELETE, { confirm: true, password: "nope" })).status).toBe(429);
    await sql(
      `UPDATE identity.account SET delete_fail_window_start = now() - interval '16 minutes' WHERE id = $1::uuid`,
      [p.accountId],
    );
    expect((await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD })).status).toBe(
      204,
    );
  });
});

// ──────────────────────────────────────────── the deletion

describe("204: everything of the account and its subject is gone", () => {
  it("leaves zero rows in every subject/account table, clears cookies, ends the session, 404s the share link", async () => {
    const me = await participant();
    const other = await participant();
    const token = await rowsEverywhere(me);
    await rowsEverywhere(other);
    await sql(
      `INSERT INTO identity.registration_event (id, guest_account_id, kind, address_hash) VALUES (gen_random_uuid(), $1::uuid, 'issuance', 'h')`,
      [me.accountId],
    );
    const otherBefore = await residue(other);

    const res = await me.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD });
    expect(res.status).toBe(204);
    expect(res.headers["cache-control"]).toBe("no-store");
    const cookies = (res.headers["set-cookie"] ?? []) as unknown as string[];
    expect(cookies.some((c) => c.startsWith("masaha_session=;"))).toBe(true);
    expect(cookies.some((c) => c.startsWith("masaha_csrf=;"))).toBe(true);

    const after = await residue(me);
    expect(after).toEqual(zero(after));
    expect(await residue(other)).toEqual(otherBefore);
    // Registration events stay (address budgets survive a delete-and-recreate).
    const [events] = await sql(
      `SELECT count(*)::int AS n FROM identity.registration_event WHERE guest_account_id = $1::uuid`,
      [me.accountId],
    );
    expect(events?.n).toBe(1);
    // One audit row with no id, email or address.
    const audit = await sql(
      `SELECT account_id, target, metadata FROM identity.audit_log WHERE action = 'account.deleted'`,
    );
    expect(audit.length).toBeGreaterThanOrEqual(1);
    const last = audit.at(-1)!;
    expect(last.account_id).toBeNull();
    expect(JSON.stringify(last)).not.toContain(me.accountId);
    expect(JSON.stringify(last)).not.toContain(me.subjectId);
    expect(JSON.stringify(last)).not.toContain(me.email);

    expect((await me.api.get("/api/me")).status).toBe(401);
    const shared = await request(app.getHttpServer()).post("/api/shared/report").send({ token });
    expect(shared.status).toBe(404);
    expect(shared.body.code).toBe("SHARE_NOT_AVAILABLE");

    // The ledger: one committed off-host entry with hashes only; the cache row mirrors it.
    expect(store.entries).toHaveLength(1);
    expect(store.entries[0]).toMatchObject({
      seq: 1,
      accountHash: sha256Hex(me.accountId),
      subjectHash: sha256Hex(me.subjectId),
      prevHash: GENESIS,
    });
    const [cache] = await sql(
      `SELECT seq::int AS seq, encode(entry_hash, 'hex') AS h FROM identity.deletion_ledger`,
    );
    expect(cache).toEqual({ seq: 1, h: store.entries[0]!.entryHash });
    expect(JSON.stringify(store.entries)).not.toContain(me.email);
  });

  it("a guest deletes without a password", async () => {
    const api = client(app);
    const guest = await api.post("/api/auth/participant/guest", {});
    expect(guest.status).toBe(201);
    const me = await api.get("/api/me");
    const [row] = await sql(
      `SELECT id::text AS id, subject_id::text AS subject_id FROM identity.account WHERE email IS NULL ORDER BY created_at DESC LIMIT 1`,
    );
    const res = await api.post(DELETE, { confirm: true });
    expect(res.status).toBe(204);
    expect(me.status).toBe(200);
    const after = await residue({ accountId: String(row!.id), subjectId: String(row!.subject_id) });
    expect(after).toEqual(zero(after));
  });

  it("a write that arrives while the delete holds the account lock waits, then finds the account gone (401, nothing written)", async () => {
    const me = await participant();
    await sql(
      `INSERT INTO clinical.tracking_settings (subject_id, time_zone, started_on, updated_at) VALUES ($1::uuid, 'Asia/Riyadh', '2026-11-01', now())`,
      [me.subjectId],
    );
    const hold = store.holdNextAppend();
    const deleting = me.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD });
    await hold.reached; // the delete holds the account row FOR UPDATE and the ledger lock now
    const options = await me.api.get("/api/tracking/options");
    const checkIn = me.api.post("/api/tracking/check-ins", {
      versionId: options.body.versionId,
      occurredAt: new Date().toISOString(),
      craving: 3,
      mood: 3,
      triggerKeys: [],
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    hold.release();
    expect((await deleting).status).toBe(204);
    expect((await checkIn).status).toBe(401);
    const [rows] = await sql(
      `SELECT count(*)::int AS n FROM clinical.check_in WHERE subject_id = $1::uuid`,
      [me.subjectId],
    );
    expect(rows?.n).toBe(0);
  });

  it("concurrent deletes of different accounts get distinct, gapless seqs and a valid chain", async () => {
    const people = await Promise.all(Array.from({ length: 4 }, () => participant()));
    const results = await Promise.all(
      people.map((p) => p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD })),
    );
    expect(results.map((r) => r.status)).toEqual([204, 204, 204, 204]);
    expect(store.entries.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(checkChain(store.entries)).toEqual({ ok: true });
    expect(new Set(store.entries.map((e) => e.accountHash))).toEqual(
      new Set(people.map((p) => sha256Hex(p.accountId))),
    );
  });

  it("the store refuses a stale expected seq (the conditional append)", async () => {
    const a = await participant();
    expect((await a.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD })).status).toBe(
      204,
    );
    const stale = await store.append(
      {
        seq: 1,
        accountHash: sha256Hex(randomUUID()),
        subjectHash: sha256Hex(randomUUID()),
        deletedAt: new Date().toISOString(),
        prevHash: GENESIS,
      },
      {
        operationId: randomUUID(),
        epoch: store.currentEpoch,
        expectedSeq: 0,
        expectedHash: GENESIS,
      },
    );
    expect(stale).toBe("rejected");
    expect(store.entries).toHaveLength(1);
  });

  it("a definite rejection by the store: 503 DELETION_UNAVAILABLE, nothing deleted, still ready", async () => {
    const p = await participant();
    store.faults.rejectNext = true;
    const res = await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("DELETION_UNAVAILABLE");
    expect((await residue(p))["identity.account.id"]).toBe(1);
    expect(app.get(DeletionReconciler).ready).toBe(true);
    expect((await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD })).status).toBe(
      204,
    );
  });
});

// ──────────────────────────────────────────── faults and reconciliation

describe("faults: not ready (503 everywhere but health), then deleted exactly when the store committed", () => {
  async function expectNotReady(p: Person, token: string) {
    const me = await p.api.get("/api/me");
    expect(me.status).toBe(503);
    expect(me.body.code).toBe("SERVICE_NOT_READY");
    conformsTo("ServiceNotReadyProblem", me.body);
    expect(me.headers["cache-control"]).toBe("no-store");
    const shared = await request(app.getHttpServer()).post("/api/shared/report").send({ token });
    expect(shared.status).toBe(503);
    expect(shared.headers["referrer-policy"]).toBe("no-referrer");
    expect((await client(app).get("/api/health/ready")).status).toBe(503);
    expect((await client(app).get("/api/health/live")).status).toBe(200);
  }

  it("the store commits and the answer is dropped → SERVICE_NOT_READY, then deleted", async () => {
    const p = await participant();
    const token = await rowsEverywhere(p);
    store.faults.dropCommitAnswer = true;
    const res = await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("SERVICE_NOT_READY");
    await expectNotReady(p, token);
    store.faults.dropCommitAnswer = false;
    expect(await app.get(DeletionReconciler).reconcile()).toBe(true);
    const after = await residue(p);
    expect(after).toEqual(zero(after));
    expect((await client(app).get("/api/health/ready")).status).toBe(200);
  });

  it("the store rejects and the answer is dropped → SERVICE_NOT_READY, then nothing deleted", async () => {
    const p = await participant();
    const token = await rowsEverywhere(p);
    store.faults.rejectNext = true;
    store.faults.dropRejectAnswer = true;
    expect((await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD })).status).toBe(
      503,
    );
    await expectNotReady(p, token);
    store.faults.dropRejectAnswer = false;
    expect(await app.get(DeletionReconciler).reconcile()).toBe(true);
    expect((await residue(p))["identity.account.id"]).toBe(1);
    expect(store.entries).toHaveLength(0);
    expect((await p.api.get("/api/me")).status).toBe(200);
  });

  it("a failure after the commit answer and before the database commit → not ready, then deleted — also across a restart", async () => {
    const p = await participant();
    const token = await rowsEverywhere(p);
    process.env.MASAHA_DELETION_FAULT = "before-db-commit";
    expect((await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD })).status).toBe(
      503,
    );
    delete process.env.MASAHA_DELETION_FAULT;
    await expectNotReady(p, token);
    expect((await residue(p))["identity.account.id"]).toBe(1); // rolled back locally…
    // …the process dies before reconciling; a new one on the same volume and store reconciles at start.
    await app.close();
    app = await boot();
    expect(app.get(DeletionReconciler).ready).toBe(true);
    const after = await residue(p);
    expect(after).toEqual(zero(after));
  });

  it("an ambiguous append survives a restart in the journal and is resolved at start", async () => {
    const p = await participant();
    store.faults.rejectNext = true;
    store.faults.dropRejectAnswer = true;
    expect((await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD })).status).toBe(
      503,
    );
    store.faults.dropRejectAnswer = false;
    await app.close();
    app = await boot();
    expect(app.get(DeletionReconciler).ready).toBe(true);
    expect((await residue(p))["identity.account.id"]).toBe(1);
  });

  it("the store unreadable at start → not ready (every request 503) until it can be read", async () => {
    const p = await participant();
    await app.close();
    store.faults.unreadable = true;
    app = await boot();
    expect(app.get(DeletionReconciler).ready).toBe(false);
    // The gate runs before the session: a fresh client of the new process sees it too.
    const fresh = client(app);
    expect((await fresh.get("/api/me")).status).toBe(503);
    expect(
      (await fresh.post("/api/auth/login", { email: p.email, password: STRONG_PASSWORD })).status,
    ).toBe(503);
    expect((await client(app).get("/api/health/ready")).status).toBe(503);
    store.faults.unreadable = false;
    expect(await app.get(DeletionReconciler).reconcile()).toBe(true);
    app.get(RateLimiter).reset();
    expect(
      (await fresh.post("/api/auth/login", { email: p.email, password: STRONG_PASSWORD })).status,
    ).toBe(200);
    expect((await fresh.get("/api/me")).status).toBe(200);
  });

  it("an off-host entry whose account exists (e.g. a restored backup) is applied at start", async () => {
    const p = await participant();
    await rowsEverywhere(p);
    // Delete through the API, then put the account back as a pre-deletion backup would.
    const snapshot = await sql(`SELECT * FROM identity.account WHERE id = $1::uuid`, [p.accountId]);
    expect((await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD })).status).toBe(
      204,
    );
    const row = snapshot[0]!;
    await sql(
      `INSERT INTO identity.account (id, email, email_lookup, name, password_hash, subject_id, created_at, updated_at, email_verified_at) VALUES ($1::uuid, $2, $6, $3, $4, $5::uuid, now(), now(), now())`,
      [row.id, row.email, row.name, row.password_hash, row.subject_id, row.email_lookup],
    );
    await rowsEverywhere(p);
    await sql(`DELETE FROM identity.deletion_ledger`);
    await app.close();
    app = await boot();
    const after = await residue(p);
    expect(after).toEqual(zero(after));
    const [cache] = await sql(`SELECT count(*)::int AS n FROM identity.deletion_ledger`);
    expect(cache?.n).toBe(1);
  });
});

/** Polls pg_locks until a backend waits (not granted) on the global ledger advisory lock. */
async function waitForLedgerLockWaiter(): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const [row] = await sql(
      `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND classid = 0 AND objid = $1`,
      [LEDGER_LOCK_KEY],
    );
    if (Number(row?.n) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("the second delete never waited on the ledger lock");
}

describe("review findings: the ledger lock, outages, the journal and the recovery audit row", () => {
  const deletedEvents = async () =>
    Number(
      (
        await sql(
          `SELECT count(*)::int AS n FROM identity.audit_log WHERE action = 'account.deleted'`,
        )
      )[0]?.n,
    );

  it("a delete queued behind an ambiguous one never appends; reconciliation resolves the first only", async () => {
    const first = await participant();
    const second = await participant();
    const hold = store.holdNextAppend();
    store.faults.dropCommitAnswer = true;
    const a = first.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD });
    await hold.reached; // first holds its account lock and the ledger lock, its append in flight
    const b = second.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD }); // passed the ready check, queues on the ledger lock
    await waitForLedgerLockWaiter(); // PostgreSQL shows the second delete waiting on the ledger lock
    hold.release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.status).toBe(503);
    expect(ra.body.code).toBe("SERVICE_NOT_READY");
    expect(rb.status).toBe(503);
    expect(rb.body.code).toBe("SERVICE_NOT_READY");
    expect(store.appendCalls).toBe(1); // the queued delete sent nothing
    store.faults.dropCommitAnswer = false;
    expect(await app.get(DeletionReconciler).reconcile()).toBe(true);
    expect((await residue(first))["identity.account.id"]).toBe(0);
    expect((await residue(second))["identity.account.id"]).toBe(1);
    expect(store.entries).toHaveLength(1);
  });

  it("a reconciliation pass does not reopen traffic over a newer failure", async () => {
    const reconciler = app.get(DeletionReconciler);
    reconciler.markReconciling();
    // A newer failure lands while the pass is reading the ledger.
    const readAll = store.readAll.bind(store);
    vi.spyOn(store, "readAll").mockImplementationOnce(async () => {
      reconciler.markReconciling();
      return readAll();
    });
    expect(await reconciler.reconcile()).toBe(false);
    expect(reconciler.ready).toBe(false);
    expect(await reconciler.reconcile()).toBe(true);
  });

  it("a pass that resolves an in-flight id rejects it forever: the late append is refused, nothing deleted", async () => {
    const reconciler = app.get(DeletionReconciler);
    const p = await participant();
    const hold = store.holdNextAppend();
    const pending = p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD });
    await hold.reached; // journalled and in flight
    reconciler.markReconciling();
    await reconciler.reconcile(); // resolves the journalled id: not committed → REJECTED forever
    hold.release();
    const res = await pending;
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("DELETION_UNAVAILABLE");
    expect(store.entries).toHaveLength(0);
    expect((await residue(p))["identity.account.id"]).toBe(1);
    expect(await reconciler.reconcile()).toBe(true);
  });

  it("the store unreadable after readiness: 503 DELETION_UNAVAILABLE, no append, nothing deleted, still ready", async () => {
    const p = await participant();
    store.faults.unreadable = true;
    const res = await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD });
    store.faults.unreadable = false;
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("DELETION_UNAVAILABLE");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(store.appendCalls).toBe(0);
    expect((await residue(p))["identity.account.id"]).toBe(1);
    expect(app.get(DeletionReconciler).ready).toBe(true);
  });

  it("the journal cannot be written before the append: 503 DELETION_UNAVAILABLE, nothing sent", async () => {
    const p = await participant();
    vi.spyOn(OperationJournal.prototype, "start").mockImplementationOnce(() => {
      throw new Error("EIO");
    });
    const res = await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("DELETION_UNAVAILABLE");
    expect(store.appendCalls).toBe(0);
    expect((await residue(p))["identity.account.id"]).toBe(1);
  });

  it("the journal cannot record the final outcome: 503 SERVICE_NOT_READY (not a 500), then reconciled", async () => {
    const p = await participant();
    vi.spyOn(OperationJournal.prototype, "done").mockImplementationOnce(() => {
      throw new Error("EIO");
    });
    const res = await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("SERVICE_NOT_READY");
    expect(app.get(DeletionReconciler).ready).toBe(false);
    expect((await residue(p))["identity.account.id"]).toBe(0); // the delete itself committed
    expect(await app.get(DeletionReconciler).reconcile()).toBe(true);
    expect(new OperationJournal(journalPath).pending()).toEqual([]);
  });

  it("a recovered deletion records exactly one account.deleted row, also after a second pass", async () => {
    const p = await participant();
    const before = await deletedEvents();
    process.env.MASAHA_DELETION_FAULT = "before-db-commit";
    expect((await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD })).status).toBe(
      503,
    );
    delete process.env.MASAHA_DELETION_FAULT;
    expect(await deletedEvents()).toBe(before); // rolled back with the local transaction
    expect(await app.get(DeletionReconciler).reconcile()).toBe(true);
    expect(await deletedEvents()).toBe(before + 1);
    expect(await app.get(DeletionReconciler).reconcile()).toBe(true);
    expect(await deletedEvents()).toBe(before + 1);
    const [last] = await sql(
      `SELECT account_id FROM identity.audit_log WHERE action = 'account.deleted' ORDER BY created_at DESC LIMIT 1`,
    );
    expect(last?.account_id).toBeNull();
  });
});

describe("logs", () => {
  it("never carry the password or the email during a delete", async () => {
    const p = await participant();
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
    try {
      await p.api.post(DELETE, { confirm: true, password: "wrong-password-value" });
      await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    const all = logged.join("\n");
    expect(all).not.toContain("wrong-password-value");
    expect(all).not.toContain(STRONG_PASSWORD);
    expect(all).not.toContain(p.email);
    expect(all).not.toContain(p.accountId);
  });
});
