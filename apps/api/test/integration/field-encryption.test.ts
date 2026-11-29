import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  bootApp,
  client,
  createInviteRow,
  createParticipant,
  loginParticipant,
  resetDatabase,
  sql,
  STRONG_PASSWORD,
  TEST_DATABASE_URL,
  testCrypto,
} from "./harness";
import { ENVELOPE } from "../../src/common/field-crypto";
import { encryptLegacyFields, FieldKeyMismatchError } from "../../src/common/field-backfill";
import { FieldCrypto } from "../../src/common/field-crypto";
import { seedVersion } from "./seed";
import { randomBytes } from "node:crypto";
import { hashPassword } from "../../src/auth/crypto";
import { createOwner } from "../../src/cli/owner-create";

/**
 * ARENA-012b — identity fields at rest: every stored email, name, phone, invited email and pending
 * registration email is a v1 envelope; nothing searchable in clear anywhere in the identity schema;
 * login finds the account through the keyed lookup; rows written before the encryption (or restored
 * from an older backup) are encrypted by the backfill, idempotently.
 */
let app: INestApplication;
const db = () =>
  new PrismaClient({
    adapter: new PrismaPg({ connectionString: TEST_DATABASE_URL, options: "-c TimeZone=UTC" }),
  });

beforeAll(async () => {
  await resetDatabase();
  app = await bootApp();
});
afterAll(async () => {
  await app?.close();
});

/** Every identity value that must be encrypted, from every row. */
async function storedIdentityValues(): Promise<string[]> {
  const rows = (await sql(`
    SELECT email AS v FROM identity.account WHERE email IS NOT NULL
    UNION ALL SELECT name FROM identity.account
    UNION ALL SELECT phone FROM identity.account WHERE phone IS NOT NULL
    UNION ALL SELECT invited_email FROM identity.invite
    UNION ALL SELECT email_normalized FROM identity.participant_registration`)) as { v: string }[];
  return rows.map((r) => r.v);
}

/** The whole identity schema as text: a plaintext address must not appear anywhere in it. */
async function identityDump(): Promise<string> {
  const tables = (await sql(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'identity'`,
  )) as { table_name: string }[];
  let dump = "";
  for (const { table_name } of tables) {
    dump += JSON.stringify(await sql(`SELECT * FROM identity."${table_name}"`));
  }
  return dump;
}

describe("identity fields and staff free text are encrypted at rest", () => {
  it("staff invite → accept, participant login: only envelopes stored, the address nowhere in clear", async () => {
    const STAFF = "Reviewer.Person@Example.invalid";
    const TOKEN = "E".repeat(43);
    await createInviteRow("reviewer", STAFF, TOKEN);
    const api = client(app);
    const accepted = await api.post(`/api/invites/${TOKEN}/accept`, {
      name: "مراجع تجريبي",
      email: STAFF,
      password: STRONG_PASSWORD,
      phone: "+201000000000",
    });
    expect(accepted.status).toBe(201);
    // Login by a differently-cased address finds the account through the keyed lookup.
    const login = await client(app).post("/api/auth/login", {
      email: "REVIEWER.person@example.INVALID",
      password: STRONG_PASSWORD,
    });
    expect(login.status).toBe(200);
    expect(login.body).toMatchObject({ name: "مراجع تجريبي" });

    const participant = await createParticipant({ email: "clear-check@example.invalid" });
    const papi = await loginParticipant(app, participant);
    expect((await papi.get("/api/me")).status).toBe(200);

    const values = await storedIdentityValues();
    expect(values.length).toBeGreaterThanOrEqual(5);
    for (const v of values) expect(v).toMatch(ENVELOPE);
    const dump = (await identityDump()).toLowerCase();
    for (const plain of [
      "reviewer.person@example.invalid",
      "clear-check@example.invalid",
      "مراجع تجريبي",
      "+201000000000",
    ]) {
      expect(dump).not.toContain(plain.toLowerCase());
    }
  });

  it("the one-time encryption encrypts EVERY stored value (whatever its shape), records its state, and is not repeated", async () => {
    // A database as the previous API left it: plain values, no state row, no lookups.
    await resetDatabase();
    await seedVersion();
    await sql(`DELETE FROM identity.field_encryption`);
    const envelopeShaped = "v1:AAAAAAAAAAAAAAAA:abc:AAAAAAAAAAAAAAAAAAAAAA"; // a NAME, not an envelope
    const accountId = (
      (await sql(
        `INSERT INTO identity.account (id, email, name, phone, password_hash, subject_id, updated_at, email_verified_at)
         VALUES (gen_random_uuid(), 'Legacy@Example.invalid', $2, '+20111', $1, gen_random_uuid(), now(), now())
         RETURNING id::text AS id`,
        [await hashPassword(STRONG_PASSWORD), envelopeShaped],
      )) as { id: string }[]
    )[0]!.id;
    const guestId = (
      (await sql(
        `INSERT INTO identity.account (id, email, name, password_hash, subject_id, updated_at)
         VALUES (gen_random_uuid(), NULL, 'guest', NULL, gen_random_uuid(), now()) RETURNING id::text AS id`,
      )) as { id: string }[]
    )[0]!.id;
    await sql(
      `INSERT INTO identity.invite (id, token_hash, invited_email, role, status, expires_at)
       VALUES (gen_random_uuid(), 'legacy-token-hash', 'legacy-invite@example.invalid', 'reviewer', 'pending', now() + interval '1 day')`,
    );
    await sql(
      `INSERT INTO identity.participant_registration (id, guest_account_id, email_normalized, address_hash, password_hash, branch, expires_at)
       VALUES (gen_random_uuid(), $1::uuid, 'legacy-pending@example.invalid', 'h', 'x', 'code', now() + interval '10 minutes')`,
      [guestId],
    );
    const attemptId = (
      (await sql(
        `INSERT INTO clinical.assessment_attempt (id, subject_id, assessment_version_id, status, is_mock, started_at)
         VALUES (gen_random_uuid(), gen_random_uuid(), 'assessment-v0', 'in_progress', true, now()) RETURNING id::text AS id`,
      )) as { id: string }[]
    )[0]!.id;
    await sql(
      `INSERT INTO clinical.review_comment (id, attempt_id, assessment_version_id, item_type, item_key, body, author_id)
       VALUES (gen_random_uuid(), $1::uuid, 'assessment-v0', 'rule', 'rule:R01', 'a reviewer note in clear', $2::uuid)`,
      [attemptId, accountId],
    );
    await sql(
      `INSERT INTO clinical.content_approval (id, assessment_version_id, item_key, content_hash, approved_by_id, note)
       VALUES (gen_random_uuid(), 'assessment-v0', 'rule:R01', 'h', $1::uuid, 'an approval note in clear')`,
      [accountId],
    );

    const prisma = db();
    try {
      // A different key cannot run it after the first run (checked below); the first run:
      const first = await encryptLegacyFields(prisma, testCrypto);
      expect(first).toEqual({
        accounts: 2,
        invites: 1,
        pendingRegistrations: 1,
        comments: 1,
        approvals: 1,
      });
      const values = [
        ...(await storedIdentityValues()),
        ...(
          (await sql(
            `SELECT body AS v FROM clinical.review_comment UNION ALL SELECT note FROM clinical.content_approval`,
          )) as {
            v: string;
          }[]
        ).map((r) => r.v),
      ];
      for (const v of values) expect(v).toMatch(ENVELOPE);
      expect(await sql(`SELECT 1 FROM identity.field_encryption`)).toHaveLength(1);

      // Not repeated: zero counts, nothing changed.
      const before = await storedIdentityValues();
      expect(await encryptLegacyFields(prisma, testCrypto)).toEqual({
        accounts: 0,
        invites: 0,
        pendingRegistrations: 0,
        comments: 0,
        approvals: 0,
      });
      expect(await storedIdentityValues()).toEqual(before);

      // A different key is refused, before anything is read or written.
      await expect(
        encryptLegacyFields(prisma, new FieldCrypto(randomBytes(32).toString("base64"))),
      ).rejects.toBeInstanceOf(FieldKeyMismatchError);
      expect(await storedIdentityValues()).toEqual(before);
    } finally {
      await prisma.$disconnect();
    }

    const row = (await sql(
      `SELECT email, email_lookup, name, phone FROM identity.account WHERE id = $1::uuid`,
      [accountId],
    )) as { email: string; email_lookup: string; name: string; phone: string }[];
    expect(testCrypto.decrypt(row[0]!.email)).toBe("legacy@example.invalid");
    expect(row[0]!.email_lookup).toBe(testCrypto.emailLookup("legacy@example.invalid"));
    // The envelope-shaped NAME was encrypted like any other value, and reads back unchanged.
    expect(testCrypto.decrypt(row[0]!.name)).toBe(envelopeShaped);
    expect(testCrypto.decrypt(row[0]!.phone)).toBe("+20111");
    const invite = (await sql(
      `SELECT invited_email, invited_email_lookup FROM identity.invite WHERE token_hash = 'legacy-token-hash'`,
    )) as { invited_email: string; invited_email_lookup: string }[];
    expect(testCrypto.decrypt(invite[0]!.invited_email)).toBe("legacy-invite@example.invalid");
    expect(invite[0]!.invited_email_lookup).toBe(
      testCrypto.emailLookup("legacy-invite@example.invalid"),
    );
    // The migrated account signs in by its address.
    const login = await client(app).post("/api/auth/login", {
      email: "legacy@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(login.status).toBe(200);
    expect(login.body.name).toBe(envelopeShaped);
  });

  it("owner bootstrap BEFORE the API's first start: not encrypted twice, the owner signs in", async () => {
    // A fresh install: migrations applied, no state row, the owner created before the API starts.
    await resetDatabase();
    await seedVersion();
    await sql(`DELETE FROM identity.role_grant WHERE role = 'owner'`);
    await sql(`DELETE FROM identity.field_encryption`);
    const prisma = db();
    try {
      await createOwner(prisma, "Owner@Example.invalid", STRONG_PASSWORD, testCrypto);
      expect((await sql(`SELECT 1 FROM identity.field_encryption`)).length).toBe(1);
      // The API's first start: the state exists, so nothing is encrypted again.
      expect(await encryptLegacyFields(prisma, testCrypto)).toEqual({
        accounts: 0,
        invites: 0,
        pendingRegistrations: 0,
        comments: 0,
        approvals: 0,
      });
      // A bootstrap with another key is refused before anything is written.
      const other = new FieldCrypto(randomBytes(32).toString("base64"));
      await expect(
        createOwner(prisma, "second@example.invalid", STRONG_PASSWORD, other),
      ).rejects.toBeInstanceOf(FieldKeyMismatchError);
    } finally {
      await prisma.$disconnect();
    }
    const row = (await sql(
      `SELECT email, email_lookup FROM identity.account WHERE email_lookup = $1`,
      [testCrypto.emailLookup("owner@example.invalid")],
    )) as { email: string; email_lookup: string }[];
    expect(row).toHaveLength(1);
    expect(testCrypto.decrypt(row[0]!.email)).toBe("owner@example.invalid");
    const login = await client(app).post("/api/auth/login", {
      email: "owner@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(login.status).toBe(200);
  });

  it("the API encrypts before it listens (main.ts runs the backfill ahead of app.listen)", () => {
    const main = readFileSync(path.join(__dirname, "..", "..", "src", "main.ts"), "utf8");
    const backfill = main.indexOf("await encryptLegacyFields(");
    expect(backfill).toBeGreaterThan(0);
    expect(backfill).toBeLessThan(main.indexOf("await app.listen("));
  });
});
