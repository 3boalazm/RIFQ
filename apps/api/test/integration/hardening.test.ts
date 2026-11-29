import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  TEST_DATABASE_URL,
  bootApp,
  client,
  createInviteRow,
  resetDatabase,
  sql,
  STRONG_PASSWORD,
} from "./harness";
import { seedVersion } from "./seed";
import { createOwner, OwnerExistsError } from "../../src/cli/owner-create";
import { versionPayload } from "../../src/versions/seed-payload";
import { ReviewService } from "../../src/review/review.service";
import { VersionsService } from "../../src/versions/versions.service";

/**
 * The ARENA-001 review findings, one describe per finding. These are authorization and integrity
 * properties: every one of them is about a path where the service *looked* right and the database
 * or a second read said otherwise.
 */
let app: INestApplication;

const TOKEN = "H".repeat(43);

async function signUp(
  role: "reviewer" | "admin" | "clinical_approver",
  email: string,
  token: string = TOKEN,
) {
  await createInviteRow(role, email, token);
  const api = client(app);
  const accepted = await api.post(`/api/invites/${token}/accept`, {
    name: email,
    email,
    password: STRONG_PASSWORD,
  });
  expect(accepted.status).toBe(201);
  return { api, accountId: accepted.body.accountId as string };
}

async function acceptAllConsents(api: ReturnType<typeof client>) {
  const consents = await api.get("/api/consents/current");
  for (const consent of consents.body) {
    await api.post("/api/consents", {
      consentKey: consent.consentKey,
      textVersion: consent.textVersion,
      accepted: true,
    });
  }
}

beforeAll(async () => {
  await resetDatabase();
  app = await bootApp();
});

beforeEach(async () => {
  await sql(
    `TRUNCATE identity.account, identity.invite, identity.session, identity.audit_log, identity.consent, identity.role_grant CASCADE`,
  );
  await sql(
    `TRUNCATE clinical.assessment_version, clinical.assessment_attempt, clinical.review_comment, clinical.assessment_response, clinical.case_profile, clinical.subject_pathway, clinical.content_approval CASCADE`,
  );
  await seedVersion();
});

afterAll(async () => {
  await app?.close();
});

describe("finding 1: permissions come from the grant rows", () => {
  it("revoking role.grant.clinical blocks clinical invites but keeps invite management", async () => {
    const { api, accountId } = await signUp("admin", "revoke-admin@example.invalid");
    await acceptAllConsents(api);
    // Promotion to owner-grade invites happens by granting the extra permission row.
    await sql(
      `INSERT INTO identity.role_grant (id, account_id, role, permission, granted_at)
       VALUES (gen_random_uuid(), $1::uuid, 'owner', 'role.grant.clinical', now())`,
      [accountId],
    );
    expect((await api.get("/api/admin/me/permissions")).body.permissions).toContain(
      "role.grant.clinical",
    );
    expect(
      (
        await api.post("/api/admin/invites", {
          email: "clinical@example.invalid",
          role: "clinical_approver",
        })
      ).status,
    ).toBe(201);

    // Revoke exactly that row: the permission must disappear even though the `owner` role still
    // has a surviving grant. Re-deriving from ROLE_PERMISSIONS would hand it straight back.
    await sql(
      `UPDATE identity.role_grant SET revoked_at = now()
        WHERE account_id = $1::uuid AND permission = 'role.grant.clinical'`,
      [accountId],
    );
    expect((await api.get("/api/admin/me/permissions")).body.permissions).not.toContain(
      "role.grant.clinical",
    );
    const clinical = await api.post("/api/admin/invites", {
      email: "clinical2@example.invalid",
      role: "clinical_approver",
    });
    expect(clinical.status).toBe(403);
    // …and ordinary invite management still works.
    expect(
      (await api.post("/api/admin/invites", { email: "rev2@example.invalid", role: "reviewer" }))
        .status,
    ).toBe(201);
  });
});

describe("finding 2: exactly one owner, created atomically", () => {
  const prisma = () =>
    new PrismaClient({ adapter: new PrismaPg({ connectionString: TEST_DATABASE_URL }) });

  it("refuses a second owner even with a different email", async () => {
    const db = prisma();
    try {
      const first = await createOwner(db, "owner@example.invalid", STRONG_PASSWORD);
      expect(first.ownerAccountId).toBeTruthy();
      await expect(createOwner(db, "another@example.invalid", STRONG_PASSWORD)).rejects.toBeInstanceOf(
        OwnerExistsError,
      );
      const owners = await sql(`SELECT DISTINCT account_id FROM identity.role_grant WHERE role = 'owner'`);
      expect(owners).toHaveLength(1);
    } finally {
      await db.$disconnect();
    }
  });

  it("lets exactly one of two concurrent bootstraps win", async () => {
    const [a, b] = [prisma(), prisma()];
    try {
      const results = await Promise.allSettled([
        createOwner(a, "race-a@example.invalid", STRONG_PASSWORD),
        createOwner(b, "race-b@example.invalid", STRONG_PASSWORD),
      ]);
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      expect(fulfilled).toHaveLength(1);
      const accounts = await sql(`SELECT count(*)::int AS n FROM identity.account`);
      expect(accounts[0]).toEqual({ n: 1 });
      const events = await sql(`SELECT id FROM identity.audit_log WHERE action = 'owner.created'`);
      expect(events).toHaveLength(1);
    } finally {
      await a.$disconnect();
      await b.$disconnect();
    }
  });

  it("backs the singleton rule with a database constraint", async () => {
    const db = prisma();
    try {
      await createOwner(db, "owner2@example.invalid", STRONG_PASSWORD);
    } finally {
      await db.$disconnect();
    }
    // A second account plus an owner grant, written directly — the CLI is bypassed on purpose.
    const second = await sql(
      `INSERT INTO identity.account (id, email, name, password_hash, subject_id, updated_at, email_verified_at)
       VALUES (gen_random_uuid(), 'intruder@example.invalid', 'x', 'x', gen_random_uuid(), now(), now())
       RETURNING id`,
    );
    await expect(
      sql(
        `INSERT INTO identity.role_grant (id, account_id, role, permission, granted_at)
         VALUES (gen_random_uuid(), $1::uuid, 'owner', 'review.comment', now())`,
        [second[0]?.id],
      ),
    ).rejects.toThrow(/only one owner/i);
  });

  it("refuses a second owner created by UPDATE, not only by INSERT", async () => {
    // Re-review finding 1: an insert-only trigger misses the two transitions that recreate an
    // owner — a revoked grant being reactivated, and a grant being reassigned to the owner role.
    const db = prisma();
    try {
      await createOwner(db, "owner3@example.invalid", STRONG_PASSWORD);
    } finally {
      await db.$disconnect();
    }
    const second = await sql(
      `INSERT INTO identity.account (id, email, name, password_hash, subject_id, updated_at, email_verified_at)
       VALUES (gen_random_uuid(), 'update-intruder@example.invalid', 'x', 'x', gen_random_uuid(), now(), now())
       RETURNING id`,
    );
    const accountId = second[0]?.id;

    // (a) reactivation: an existing revoked owner grant for another account.
    const revoked = await sql(
      `INSERT INTO identity.role_grant (id, account_id, role, permission, granted_at, revoked_at)
       VALUES (gen_random_uuid(), $1::uuid, 'owner', 'review.comment', now(), now())
       RETURNING id`,
      [accountId],
    );
    await expect(
      sql(`UPDATE identity.role_grant SET revoked_at = NULL WHERE id = $1::uuid`, [revoked[0]?.id]),
    ).rejects.toThrow(/only one owner/i);
    expect(
      await sql(
        `SELECT DISTINCT account_id FROM identity.role_grant WHERE role = 'owner' AND revoked_at IS NULL`,
      ),
    ).toHaveLength(1);

    // (b) reassignment: an active reviewer grant promoted to owner.
    const promoted = await sql(
      `INSERT INTO identity.role_grant (id, account_id, role, permission, granted_at)
       VALUES (gen_random_uuid(), $1::uuid, 'reviewer', 'admin.invite.manage', now())
       RETURNING id`,
      [accountId],
    );
    await expect(
      sql(`UPDATE identity.role_grant SET role = 'owner' WHERE id = $1::uuid`, [promoted[0]?.id]),
    ).rejects.toThrow(/only one owner/i);

    // (c) the legitimate transitions still work: revoking an owner grant, and updating an owner
    //     grant that stays an owner grant (the row must not count itself).
    await expect(
      sql(
        `UPDATE identity.role_grant SET revoked_at = now() WHERE role = 'owner' AND revoked_at IS NULL`,
      ),
    ).resolves.toBeDefined();
    await expect(
      sql(`UPDATE identity.role_grant SET permission = permission WHERE role = 'owner'`),
    ).resolves.toBeDefined();
  });

  it("refuses moving an active owner grant to another account (round-3 finding)", async () => {
    // The UPDATE trigger used to return early whenever the row was an active owner grant before and
    // after, keyed on the grant id alone — so changing `account_id` slipped through and left two
    // owner accounts while the original owner kept its other grants.
    const db = prisma();
    let ownerId: string;
    try {
      ownerId = (await createOwner(db, "owner4@example.invalid", STRONG_PASSWORD)).ownerAccountId;
    } finally {
      await db.$disconnect();
    }
    const ownerGrants = await sql(
      `SELECT id FROM identity.role_grant WHERE account_id = $1::uuid AND role = 'owner' AND revoked_at IS NULL`,
      [ownerId],
    );
    expect(ownerGrants.length).toBeGreaterThan(1); // the owner keeps others after one is moved
    const other = await sql(
      `INSERT INTO identity.account (id, email, name, password_hash, subject_id, updated_at, email_verified_at)
       VALUES (gen_random_uuid(), 'reassign-target@example.invalid', 'x', 'x', gen_random_uuid(), now(), now())
       RETURNING id`,
    );
    await expect(
      sql(`UPDATE identity.role_grant SET account_id = $1::uuid WHERE id = $2::uuid`, [
        other[0]?.id,
        ownerGrants[0]?.id,
      ]),
    ).rejects.toThrow(/only one owner/i);
    expect(
      await sql(
        `SELECT DISTINCT account_id FROM identity.role_grant WHERE role = 'owner' AND revoked_at IS NULL`,
      ),
    ).toEqual([{ account_id: ownerId }]);

    // An in-place update of an active owner grant that stays with the same account still works.
    await expect(
      sql(
        `UPDATE identity.role_grant SET permission = permission
          WHERE account_id = $1::uuid AND role = 'owner' AND revoked_at IS NULL`,
        [ownerId],
      ),
    ).resolves.toBeDefined();
  });

  it("leaves no account, grant or event when the bootstrap fails", async () => {
    await sql(`
      CREATE OR REPLACE FUNCTION identity.fail_grant() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'forced failure'; END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER "role_grant_forced_failure" BEFORE INSERT ON identity.role_grant
        FOR EACH ROW EXECUTE FUNCTION identity.fail_grant();
    `);
    const db = prisma();
    try {
      await expect(createOwner(db, "doomed@example.invalid", STRONG_PASSWORD)).rejects.toThrow(
        /forced failure/,
      );
    } finally {
      await db.$disconnect();
      await sql(`
        DROP TRIGGER IF EXISTS "role_grant_forced_failure" ON identity.role_grant;
        DROP FUNCTION IF EXISTS identity.fail_grant();`);
    }
    expect(await sql(`SELECT id FROM identity.account`)).toHaveLength(0);
    expect(await sql(`SELECT id FROM identity.role_grant`)).toHaveLength(0);
    expect(await sql(`SELECT id FROM identity.audit_log`)).toHaveLength(0);
  });
});

describe("finding 3: consent enforcement is version-aware", () => {
  it("blocks a reviewer again when the consent text version changes", async () => {
    const { api } = await signUp("reviewer", "consent-version@example.invalid");
    await acceptAllConsents(api);
    expect((await api.get("/api/review/mock-cases")).status).toBe(200);

    // A consent wording change is a new version: a published payload is immutable (finding 5), so
    // the new `reviewer_terms` text arrives as assessment-v1 with everything else identical.
    const payload = versionPayload() as unknown as {
      consents: { consentKey: string; textVersion: string }[];
    };
    payload.consents = payload.consents.map((consent) =>
      consent.consentKey === "reviewer_terms"
        ? { ...consent, textVersion: "2026-11-20.1" }
        : consent,
    );
    await sql(
      `UPDATE clinical.assessment_version SET status = 'retired', retired_at = now()
        WHERE id = 'assessment-v0'`,
    );
    await sql(
      `INSERT INTO clinical.assessment_version (id, status, content_hash, payload, published_at)
       VALUES ('assessment-v1-consents', 'published', 'c0ffee', $1::jsonb, now())`,
      [JSON.stringify(payload)],
    );

    const blocked = await api.get("/api/review/mock-cases");
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe("CONSENT_VERSION_STALE");
    // `/me` agrees, or the UI would let the reviewer through.
    const me = await api.get("/api/me");
    expect(me.status).toBe(200);
    expect(me.body.pendingConsents).toEqual(["reviewer_terms"]);

    // Accepting the *new* version unlocks it; the old row alone no longer counts.
    const accept = await api.post("/api/consents", {
      consentKey: "reviewer_terms",
      textVersion: "2026-11-20.1",
      accepted: true,
    });
    expect(accept.status).toBe(201);
    expect((await api.get("/api/review/mock-cases")).status).toBe(200);
  });
});

describe("finding 4: CSRF is bound to the session", () => {
  it("rejects a matching cookie and header taken from another session", async () => {
    const first = await signUp("reviewer", "csrf-a@example.invalid", "C".repeat(43));
    await acceptAllConsents(first.api);
    const second = await signUp("reviewer", "csrf-b@example.invalid", "D".repeat(43));

    const sessions = await sql(`SELECT id FROM identity.session WHERE account_id = $1::uuid`, [
      first.accountId,
    ]);
    expect(sessions).toHaveLength(1);
    const stolen = await sql(`SELECT csrf_token FROM identity.session WHERE id = $1::uuid`, [
      sessions[0]?.id,
    ]);

    // The second account's own session cookie (from its agent) plus the first session's token:
    // cookie and header agree, which is all the old check looked at.
    const response = await second.api.postWithCsrf(
      "/api/consents",
      { consentKey: "mock_data_notice", textVersion: "2026-11-19.1", accepted: true },
      String(stolen[0]?.csrf_token),
    );
    expect(response.status).toBe(403);
  });
});

describe("finding 5: a mock attempt pins the version it validated", () => {
  it("refuses an in-place edit of a published payload or hash", async () => {
    await expect(
      sql(`UPDATE clinical.assessment_version SET payload = '{"meta":{"name":"tampered"}}'::jsonb`),
    ).rejects.toThrow(/immutable/i);
    await expect(
      sql(`UPDATE clinical.assessment_version SET content_hash = 'deadbeef'`),
    ).rejects.toThrow(/immutable/i);
    // Retirement is a legitimate transition and must still work.
    await expect(
      sql(`UPDATE clinical.assessment_version SET status = 'retired', retired_at = now()`),
    ).resolves.toBeDefined();
  });

  it("pins the version whose payload validated the case", async () => {
    const { api } = await signUp("reviewer", "pin@example.invalid");
    await acceptAllConsents(api);
    const attempt = await api.post("/api/review/mock-cases/case-0/attempts", {});
    expect(attempt.status).toBe(201);
    const rows = await sql(`SELECT assessment_version_id FROM clinical.assessment_attempt`);
    expect(rows[0]?.assessment_version_id).toBe(attempt.body.assessmentVersionId);
  });

  it("pins the version read at the start, not whatever is active by the time it is written", async () => {
    // The weak version of this test used a single version, so it passed even with two separate
    // reads of the active version (re-review, finding 2). Here a second version is published
    // *between* the reads: `startAttempt` must keep the first, and the attempt and its response
    // must agree on it.
    const { api, accountId } = await signUp("reviewer", "pin-two-reads@example.invalid");
    await acceptAllConsents(api);
    const subjectRows = await sql(`SELECT subject_id FROM identity.account WHERE id = $1::uuid`, [
      accountId,
    ]);
    const subjectId = subjectRows[0]?.subject_id as string;

    const review = app.get(ReviewService);
    const versions = app.get(VersionsService);
    const original = versions.active.bind(versions);
    let reads = 0;
    const spy = vi.spyOn(versions, "active").mockImplementation(async () => {
      reads += 1;
      const ref = await original();
      if (reads === 1) {
        // Publish assessment-v1 right after the first read: the old code would read it for the
        // second call and pin the wrong version.
        await sql(
          `UPDATE clinical.assessment_version SET status = 'retired', retired_at = now() WHERE id = $1`,
          [ref.id],
        );
        await sql(
          `INSERT INTO clinical.assessment_version (id, status, content_hash, payload, published_at)
           VALUES ('assessment-v1-pin', 'published', 'p1n', $1::jsonb, now())`,
          [JSON.stringify(versionPayload())],
        );
      }
      return ref;
    });

    try {
      // The same call the HTTP route makes: one auth context, one attempt.
      // The signed-up reviewer's own context: the audit row has a foreign key to the account.
      const auth = {
        accountId,
        subjectId,
        roles: ["reviewer"],
        permissions: ["review.comment"],
      };
      const attempt = await review.startAttempt(auth as never, "case-0");
      expect(attempt.assessmentVersionId).toBe("assessment-v0");
      const rows = await sql(`SELECT assessment_version_id FROM clinical.assessment_attempt`);
      expect(rows[0]?.assessment_version_id).toBe("assessment-v0");
    } finally {
      spy.mockRestore();
      await sql(`DELETE FROM clinical.assessment_version WHERE id = 'assessment-v1-pin'`);
      await sql(
        `UPDATE clinical.assessment_version SET status = 'published', retired_at = NULL WHERE id = 'assessment-v0'`,
      );
    }
  });
});

describe("database invariants that the service alone cannot hold", () => {
  it("refuses a published version without a publication timestamp", async () => {
    // The service looks up the active version by `status`, the immutability trigger by
    // `published_at`: without this constraint such a row would be served *and* editable.
    await expect(
      sql(
        `INSERT INTO clinical.assessment_version (id, status, content_hash, payload, published_at)
         VALUES ('assessment-v-null-date', 'published', 'x', '{}'::jsonb, NULL)`,
      ),
    ).rejects.toThrow(/assessment_version_published_at_required/);
    await sql(`UPDATE clinical.assessment_version SET status = 'retired', retired_at = now() WHERE status = 'published'`);
    // A draft without a timestamp is fine, and so is publishing it once the time is set.
    await expect(
      sql(
        `INSERT INTO clinical.assessment_version (id, status, content_hash, payload)
         VALUES ('assessment-v-draft', 'draft', 'x', '{}'::jsonb)`,
      ),
    ).resolves.toBeDefined();
    await expect(
      sql(`UPDATE clinical.assessment_version SET status = 'published' WHERE id = 'assessment-v-draft'`),
    ).rejects.toThrow(/assessment_version_published_at_required/);
    await expect(
      sql(
        `UPDATE clinical.assessment_version SET status = 'published', published_at = now()
          WHERE id = 'assessment-v-draft'`,
      ),
    ).resolves.toBeDefined();
    await sql(`DELETE FROM clinical.assessment_version WHERE id = 'assessment-v-draft'`);
  });
});

describe("pathway lock: REFERRAL_ACTIVE is one-way in the database", () => {
  it("refuses to move a subject out of REFERRAL_ACTIVE, and allows staying", async () => {
    // The service already refuses to reopen a referred subject; this is the trigger behind it.
    // It was silently lost while adding the version-immutability trigger, so it is asserted here.
    await sql(
      `INSERT INTO clinical.subject_pathway (subject_id, state, updated_at)
       VALUES (gen_random_uuid(), 'REFERRAL_ACTIVE', now())`,
    );
    await expect(
      sql(`UPDATE clinical.subject_pathway SET state = 'SELF_GUIDED'`),
    ).rejects.toThrow(/cannot leave REFERRAL_ACTIVE/);
    // An update that keeps the state (a later re-activation) is not a pathway exit.
    await expect(
      sql(`UPDATE clinical.subject_pathway SET state = 'REFERRAL_ACTIVE'`),
    ).resolves.toBeDefined();
  });
});
