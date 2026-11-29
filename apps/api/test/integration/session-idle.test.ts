import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { Client } from "pg";
import {
  bootApp,
  createParticipant,
  loginParticipant,
  resetDatabase,
  sql,
  TEST_DATABASE_URL,
} from "./harness";
import { GuestLockService } from "../../src/common/guest-lock";
import { ProblemError } from "../../src/common/problem";
import { CONFIG, type AppConfig } from "../../src/config";

/**
 * ARENA-012b: a session ends after SESSION_IDLE_MINUTES without use, and at its absolute expiry
 * whatever the use. The idle deadline slides with use and never passes the absolute one; the
 * re-check under the account lock applies the same rule as the session resolution.
 */
let app: INestApplication;
let idleMinutes: number;
/**
 * A moment relative to now, as a Date. expires_at is TIMESTAMP(3) holding UTC wall time (#25), so
 * it is written as ($n::timestamptz AT TIME ZONE 'UTC'); idle_expires_at is timestamptz.
 */
const at = (ms: number) => new Date(Date.now() + ms);

beforeAll(async () => {
  await resetDatabase();
  app = await bootApp();
  idleMinutes = app.get<AppConfig>(CONFIG).sessionIdleMinutes;
});
afterAll(async () => {
  await app?.close();
});

let accountId: string;
let api: Awaited<ReturnType<typeof loginParticipant>>;
beforeEach(async () => {
  const p = await createParticipant();
  accountId = p.accountId;
  api = await loginParticipant(app, p);
});

type Row = { id: string; expires_at: Date; idle_expires_at: Date; created_at: Date };
const sessionRow = async () =>
  (
    (await sql(
      `SELECT id, expires_at AT TIME ZONE 'UTC' AS expires_at, idle_expires_at, created_at
         FROM identity.session
        WHERE account_id = $1::uuid AND revoked_at IS NULL`,
      [accountId],
    )) as Row[]
  )[0]!;

describe("session idle and absolute limits", () => {
  it("the default idle window is 30 minutes and a new session starts with it", async () => {
    expect(idleMinutes).toBe(30);
    const before = Date.now();
    const row = await sessionRow();
    const window = row.idle_expires_at.getTime() - before;
    expect(window).toBeGreaterThan((idleMinutes - 1) * 60_000);
    expect(window).toBeLessThanOrEqual(idleMinutes * 60_000 + 5_000);
    expect(row.idle_expires_at.getTime()).toBeLessThanOrEqual(row.expires_at.getTime());
  });

  it("an idle session answers 401, even with the absolute expiry hours away", async () => {
    expect((await api.get("/api/me")).status).toBe(200);
    await sql(`UPDATE identity.session SET idle_expires_at = $2 WHERE account_id = $1::uuid`, [
      accountId,
      at(-1_000),
    ]);
    expect((await api.get("/api/me")).status).toBe(401);
    // ...and stays ended: the 401 did not revive it.
    expect((await sessionRow()).idle_expires_at.getTime()).toBeLessThan(Date.now());
  });

  it("use slides the idle deadline forward", async () => {
    await sql(`UPDATE identity.session SET idle_expires_at = $2 WHERE account_id = $1::uuid`, [
      accountId,
      at(120_000),
    ]);
    expect((await api.get("/api/me")).status).toBe(200);
    const after = (await sessionRow()).idle_expires_at.getTime();
    expect(after).toBeGreaterThan(Date.now() + (idleMinutes - 1) * 60_000);
  });

  it("renewal is monotonic: an older or slower request never shortens a later deadline", async () => {
    const later = at(3 * 3_600_000);
    await sql(`UPDATE identity.session SET idle_expires_at = $2 WHERE account_id = $1::uuid`, [
      accountId,
      later,
    ]);
    expect((await api.get("/api/me")).status).toBe(200);
    expect((await sessionRow()).idle_expires_at.getTime()).toBe(later.getTime());
  });

  it("a request that waits on the session row past the idle deadline renews nothing and is refused", async () => {
    const row = await sessionRow();
    const holder = new Client({ connectionString: TEST_DATABASE_URL });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM identity.session WHERE id = $1::uuid FOR UPDATE", [row.id]);
      const pending = api.get("/api/me");
      // Wait until the request is blocked on that row lock (its renewal UPDATE).
      for (let i = 0; i < 100; i += 1) {
        const waiting = await holder.query(
          `SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%identity.session%' AND pid <> pg_backend_pid()`,
        );
        if (waiting.rowCount) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      // Meanwhile the deadline passes (set in the past), then the lock is released.
      await holder.query("UPDATE identity.session SET idle_expires_at = $2 WHERE id = $1::uuid", [
        row.id,
        at(-1_000),
      ]);
      await holder.query("COMMIT");
      expect((await pending).status).toBe(401);
      expect((await sessionRow()).idle_expires_at.getTime()).toBeLessThan(Date.now());
    } finally {
      await holder.end();
    }
  });

  it("a request that only WAITS for the row lock past the deadline (row unchanged) is refused too", async () => {
    const row = await sessionRow();
    const deadline = at(1_500);
    await sql(`UPDATE identity.session SET idle_expires_at = $2 WHERE id = $1::uuid`, [
      row.id,
      deadline,
    ]);
    const holder = new Client({ connectionString: TEST_DATABASE_URL });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM identity.session WHERE id = $1::uuid FOR UPDATE", [row.id]);
      const pending = api.get("/api/me");
      for (let i = 0; i < 100; i += 1) {
        const waiting = await holder.query(
          `SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%identity.session%' AND pid <> pg_backend_pid()`,
        );
        if (waiting.rowCount) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      // The deadline passes while the request waits; the holder releases WITHOUT changing the row.
      await new Promise((r) => setTimeout(r, Math.max(0, deadline.getTime() - Date.now()) + 1_000));
      await holder.query("COMMIT");
      expect((await pending).status).toBe(401);
      expect((await sessionRow()).idle_expires_at.getTime()).toBe(deadline.getTime());
    } finally {
      await holder.end();
    }
  });

  it("use never extends past the absolute expiry; at the absolute expiry the session ends", async () => {
    await sql(
      `UPDATE identity.session SET expires_at = ($2::timestamptz AT TIME ZONE 'UTC'), idle_expires_at = $3 WHERE account_id = $1::uuid`,
      [accountId, at(5 * 60_000), at(60_000)],
    );
    expect((await api.get("/api/me")).status).toBe(200);
    const row = await sessionRow();
    expect(row.idle_expires_at.getTime()).toBe(row.expires_at.getTime());
    await sql(
      `UPDATE identity.session SET expires_at = ($2::timestamptz AT TIME ZONE 'UTC'), idle_expires_at = $3 WHERE account_id = $1::uuid`,
      [accountId, at(-1_000), at(10 * 60_000)],
    );
    expect((await api.get("/api/me")).status).toBe(401);
  });

  it("a write that resolved while live but reaches the account lock after the idle deadline is refused", async () => {
    const row = await sessionRow();
    await sql(`UPDATE identity.session SET idle_expires_at = $2 WHERE id = $1::uuid`, [
      row.id,
      at(-1_000),
    ]);
    const lock = app.get(GuestLockService);
    let wrote = false;
    await expect(
      lock.run(
        {
          accountId,
          subjectId: "00000000-0000-0000-0000-000000000000",
          sessionId: row.id,
          roles: ["user"],
          permissions: [],
          email: "x@example.invalid",
          name: "x",
          pendingConsents: [],
          guest: false,
          emailVerified: true,
        },
        async () => {
          wrote = true;
        },
      ),
    ).rejects.toBeInstanceOf(ProblemError);
    expect(wrote).toBe(false);
  });
});

describe("the smallest idle window (1 minute) still renews with use", () => {
  let small: INestApplication;
  beforeAll(async () => {
    small = await bootApp(undefined, { env: { SESSION_IDLE_MINUTES: "1" } });
  });
  afterAll(async () => {
    await small?.close();
  });

  it("each request moves the deadline a minute ahead, so continuous use keeps the session", async () => {
    const p = await createParticipant();
    const smallApi = await loginParticipant(small, p);
    for (let i = 0; i < 3; i += 1) {
      // Five seconds before the deadline, one request renews it to a minute from now.
      await sql(`UPDATE identity.session SET idle_expires_at = $2 WHERE account_id = $1::uuid`, [
        p.accountId,
        at(5_000),
      ]);
      expect((await smallApi.get("/api/me")).status).toBe(200);
      const row = (await sql(
        `SELECT idle_expires_at FROM identity.session WHERE account_id = $1::uuid AND revoked_at IS NULL`,
        [p.accountId],
      )) as { idle_expires_at: Date }[];
      expect(row[0]!.idle_expires_at.getTime()).toBeGreaterThan(Date.now() + 50_000);
    }
  });
});
