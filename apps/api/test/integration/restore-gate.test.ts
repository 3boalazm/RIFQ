import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import {
  bootApp,
  createParticipant,
  loginParticipant,
  resetDatabase,
  sql,
  STRONG_PASSWORD,
  TEST_DATABASE_URL,
} from "./harness";
import { seedVersion } from "./seed";
import { RateLimiter } from "../../src/auth/rate-limit";
import { DELETION_LEDGER_STORE, GENESIS, sha256Hex } from "../../src/privacy/ledger";
import { runRestoreGate } from "../../src/privacy/restore-gate";
import { FakeLedgerStore } from "./fake-ledger-store";

/**
 * ARENA-012a step 4 — the restore gate (contract 0.15.1-draft, D50/D51) on a real PostgreSQL:
 * a restore of a backup taken before a deletion still ends deleted; the stopped writer's late
 * append is rejected after the fence; an unreadable store or a broken chain refuses the restore.
 */
const DELETE = "/api/participant/account/delete";
const V0 = "assessment-v0";
let app: INestApplication;
let store: FakeLedgerStore;
let dir: string;
let db: PrismaClient;

beforeAll(async () => {
  await resetDatabase();
  await seedVersion();
  db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: TEST_DATABASE_URL, options: "-c TimeZone=UTC" }),
  });
});

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "masaha-restore-"));
  store = new FakeLedgerStore();
  await sql(`DELETE FROM identity.deletion_ledger`);
  app = await bootApp(undefined, {
    env: {
      REVIEW_BUILD: "false",
      MASAHA_DELETION_JOURNAL: path.join(dir, "journal"),
      DELETION_RECONCILE_RETRY_MS: "600000",
    },
    overrides: [{ token: DELETION_LEDGER_STORE, value: store }],
  });
}, 60_000);

afterEach(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

afterAll(async () => {
  delete process.env.MASAHA_DELETION_JOURNAL;
  await db.$disconnect();
});

async function person() {
  app.get(RateLimiter).reset();
  const account = await createParticipant();
  const api = await loginParticipant(app, account);
  app.get(RateLimiter).reset();
  return { api, ...account };
}

/** A participant's account and rows as a backup taken before the deletion would hold them. */
async function snapshot(p: { accountId: string; subjectId: string }) {
  return {
    account: (await sql(`SELECT * FROM identity.account WHERE id = $1::uuid`, [p.accountId]))[0]!,
    checkIns: await sql(`SELECT * FROM clinical.check_in WHERE subject_id = $1::uuid`, [
      p.subjectId,
    ]),
  };
}

async function restoreFrom(shot: Awaited<ReturnType<typeof snapshot>>) {
  const a = shot.account;
  await sql(
    `INSERT INTO identity.account (id, email, email_lookup, name, password_hash, subject_id, created_at, updated_at, email_verified_at) VALUES ($1::uuid, $2, $6, $3, $4, $5::uuid, now(), now(), now())`,
    [a.id, a.email, a.name, a.password_hash, a.subject_id, a.email_lookup],
  );
  for (const c of shot.checkIns) {
    await sql(
      `INSERT INTO clinical.check_in (id, subject_id, version_id, occurred_at, local_date, craving, mood, trigger_keys) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8)`,
      [
        c.id,
        c.subject_id,
        c.version_id,
        c.occurred_at,
        c.local_date,
        c.craving,
        c.mood,
        c.trigger_keys,
      ],
    );
  }
}

async function checkIn(subjectId: string) {
  await sql(
    `INSERT INTO clinical.check_in (id, subject_id, version_id, occurred_at, local_date, craving, mood, trigger_keys) VALUES (gen_random_uuid(), $1::uuid, $2, now(), '2026-11-20', 4, 3, '{}')`,
    [subjectId, V0],
  );
}

const count = async (q: string, params: unknown[]) => Number((await sql(q, params))[0]?.n);

describe("the restore gate", () => {
  it("whole data-volume loss + a backup from before the deletion → still deleted (with its audit row)", async () => {
    const p = await person();
    await checkIn(p.subjectId);
    const shot = await snapshot(p);
    expect((await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD })).status).toBe(
      204,
    );
    // The volume is lost: the journal and the database cache go; the backup comes back.
    rmSync(dir, { recursive: true, force: true });
    await sql(`DELETE FROM identity.deletion_ledger`);
    await restoreFrom(shot);
    const events = await count(
      `SELECT count(*)::int AS n FROM identity.audit_log WHERE action = 'account.deleted'`,
      [],
    );

    const result = await runRestoreGate(db, store, {
      fence: true,
      liveDeletions: 0,
      deletionConfigured: false,
      ownerAttestsNeverEnabled: false,
    });
    expect(result).toMatchObject({ ok: true, entries: 1, applied: 1 });
    expect(
      await count(`SELECT count(*)::int AS n FROM identity.account WHERE id = $1::uuid`, [
        p.accountId,
      ]),
    ).toBe(0);
    expect(
      await count(`SELECT count(*)::int AS n FROM clinical.check_in WHERE subject_id = $1::uuid`, [
        p.subjectId,
      ]),
    ).toBe(0);
    expect(
      await count(
        `SELECT count(*)::int AS n FROM identity.audit_log WHERE action = 'account.deleted'`,
        [],
      ),
    ).toBe(events + 1);
    expect(await count(`SELECT count(*)::int AS n FROM identity.deletion_ledger`, [])).toBe(1);
  });

  it("a delayed append of the stopped writer, its journal lost, arriving after the fence → rejected", async () => {
    const p = await person();
    await checkIn(p.subjectId);
    const writerEpoch = store.currentEpoch; // the running API's epoch
    const result = await runRestoreGate(db, store, {
      fence: true,
      liveDeletions: 0,
      deletionConfigured: false,
      ownerAttestsNeverEnabled: false,
    });
    expect(result.ok).toBe(true);
    expect(store.currentEpoch).toBe(writerEpoch + 1);
    // The append was in transit when the API stopped; nothing on this host recorded it.
    const late = await store.append(
      {
        seq: 1,
        accountHash: sha256Hex(p.accountId),
        subjectHash: sha256Hex(p.subjectId),
        deletedAt: new Date().toISOString(),
        prevHash: GENESIS,
      },
      { operationId: randomUUID(), epoch: writerEpoch, expectedSeq: 0, expectedHash: GENESIS },
    );
    expect(late).toBe("rejected");
    expect(store.entries).toHaveLength(0);
    expect(
      await count(`SELECT count(*)::int AS n FROM identity.account WHERE id = $1::uuid`, [
        p.accountId,
      ]),
    ).toBe(1);
    expect(
      await count(`SELECT count(*)::int AS n FROM clinical.check_in WHERE subject_id = $1::uuid`, [
        p.subjectId,
      ]),
    ).toBe(1);
  });

  it("the store unreadable → the restore is refused and nothing changes", async () => {
    const p = await person();
    expect((await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD })).status).toBe(
      204,
    );
    const shot = {
      account: {
        id: p.accountId,
        email: p.email,
        name: "participant",
        password_hash: "x",
        subject_id: p.subjectId,
      },
      checkIns: [],
    };
    await restoreFrom(shot as never);
    store.faults.unreadable = true;
    const result = await runRestoreGate(db, store, {
      fence: true,
      liveDeletions: 0,
      deletionConfigured: false,
      ownerAttestsNeverEnabled: false,
    });
    expect(result).toMatchObject({
      ok: false,
      reason: "the off-host deletion ledger cannot be read",
    });
    expect(
      await count(`SELECT count(*)::int AS n FROM identity.account WHERE id = $1::uuid`, [
        p.accountId,
      ]),
    ).toBe(1);
  });

  it("a broken chain → refused", async () => {
    const p = await person();
    expect((await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD })).status).toBe(
      204,
    );
    store.entries[0] = { ...store.entries[0]!, deletedAt: "2020-01-01T00:00:00.000Z" };
    const result = await runRestoreGate(db, store, {
      fence: true,
      liveDeletions: 0,
      deletionConfigured: false,
      ownerAttestsNeverEnabled: false,
    });
    expect(result).toMatchObject({ ok: false, reason: "the ledger chain is broken at seq 1" });
  });

  it("rows of a listed subject without its account row are removed too, and verified", async () => {
    const p = await person();
    await checkIn(p.subjectId);
    expect((await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD })).status).toBe(
      204,
    );
    await checkIn(p.subjectId); // a partial restore brought back clinical rows only
    const result = await runRestoreGate(db, store, {
      fence: false,
      liveDeletions: 0,
      deletionConfigured: false,
      ownerAttestsNeverEnabled: false,
    });
    expect(result).toMatchObject({ ok: true, applied: 0 });
    expect(
      await count(`SELECT count(*)::int AS n FROM clinical.check_in WHERE subject_id = $1::uuid`, [
        p.subjectId,
      ]),
    ).toBe(0);
  });

  it("without a store, empty caches prove nothing: refused unless the owner attests deletion never ran", async () => {
    const base = {
      fence: true,
      liveDeletions: 0,
      deletionConfigured: false,
      ownerAttestsNeverEnabled: false,
    } as const;
    expect(await runRestoreGate(db, null, base)).toMatchObject({ ok: false });
    expect(
      await runRestoreGate(db, null, { ...base, ownerAttestsNeverEnabled: true }),
    ).toMatchObject({ ok: true });
    // Evidence of a deletion refuses even with the attestation.
    for (const evidence of [{ liveDeletions: 1 }, { deletionConfigured: true }]) {
      expect(
        await runRestoreGate(db, null, { ...base, ownerAttestsNeverEnabled: true, ...evidence }),
      ).toMatchObject({ ok: false });
    }
  });

  it("an off-host commit, a local rollback, then the configuration lost: an old backup is refused", async () => {
    const p = await person();
    await checkIn(p.subjectId);
    process.env.MASAHA_DELETION_FAULT = "before-db-commit";
    try {
      expect((await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD })).status).toBe(
        503,
      );
    } finally {
      delete process.env.MASAHA_DELETION_FAULT;
    }
    expect(store.entries).toHaveLength(1); // committed off-host…
    expect(await count(`SELECT count(*)::int AS n FROM identity.deletion_ledger`, [])).toBe(0); // …never cached
    // The store and journal configuration are lost: both caches are empty.
    const result = await runRestoreGate(db, null, {
      fence: true,
      liveDeletions: 0,
      deletionConfigured: false,
      ownerAttestsNeverEnabled: false,
    });
    expect(result.ok).toBe(false);
    expect(
      await count(`SELECT count(*)::int AS n FROM identity.account WHERE id = $1::uuid`, [
        p.accountId,
      ]),
    ).toBe(1);
  });

  it("without a store, recorded deletions refuse", async () => {
    const p = await person();
    expect((await p.api.post(DELETE, { confirm: true, password: STRONG_PASSWORD })).status).toBe(
      204,
    );
    expect(
      await runRestoreGate(db, null, {
        fence: true,
        liveDeletions: 0,
        deletionConfigured: false,
        ownerAttestsNeverEnabled: true,
      }),
    ).toMatchObject({ ok: false, entries: 1 });
  });

  it("a check-mode run (no fence) leaves the store's epoch alone", async () => {
    const before = store.currentEpoch;
    expect(
      (
        await runRestoreGate(db, store, {
          fence: false,
          liveDeletions: 0,
          deletionConfigured: false,
          ownerAttestsNeverEnabled: false,
        })
      ).ok,
    ).toBe(true);
    expect(store.currentEpoch).toBe(before);
  });
});
