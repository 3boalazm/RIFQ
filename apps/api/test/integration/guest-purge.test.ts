import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  TEST_DATABASE_URL,
  bootApp,
  client,
  createParticipant,
  resetDatabase,
  sql,
  STRONG_PASSWORD,
} from "./harness";
import { demoBatch, seedVersion } from "./seed";
import {
  purgeStaleGuests,
  GUEST_RETENTION_DAYS,
  LEDGER_KEEP_HOURS,
} from "../../src/cli/guest-purge";

/**
 * ARENA-006a · D39 — the 30-day purge of unregistered guests. Against a real PostgreSQL; the job
 * is the exported `purgeStaleGuests` the CLI (`pnpm --filter api guest:purge`) runs, so what is
 * tested here is what runs on the server.
 *
 * Never touched: registered accounts (email set), their subjects and attempts — including attempts
 * that started as a guest before the claim; guests with a live session; the issuance ledger.
 */

let app: INestApplication;
let prisma: PrismaClient;

beforeAll(async () => {
  await resetDatabase();
  app = await bootApp(undefined, { env: { REVIEW_BUILD: "false" } });
  prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: TEST_DATABASE_URL, options: "-c TimeZone=UTC" }),
  });
});

beforeEach(async () => {
  await sql(
    `TRUNCATE identity.account, identity.invite, identity.session, identity.audit_log, identity.consent, identity.role_grant CASCADE`,
  );
  await sql(`TRUNCATE identity.participant_registration, identity.registration_event CASCADE`);
  await sql(
    `TRUNCATE clinical.assessment_version, clinical.assessment_attempt, clinical.review_comment,
            clinical.assessment_response, clinical.case_profile, clinical.plan_item,
            clinical.subject_pathway, clinical.content_approval CASCADE`,
  );
  await seedVersion();
});

afterAll(async () => {
  await app?.close();
  await prisma.$disconnect();
});

/** Accepts every current consent definition (the participant privacy notice, D35). */
async function acceptNotice(api: ReturnType<typeof client>): Promise<void> {
  const current = await api.get("/api/consents/current");
  expect(current.status).toBe(200);
  for (const consent of current.body as { consentKey: string; textVersion: string }[]) {
    const res = await api.post("/api/consents", {
      consentKey: consent.consentKey,
      textVersion: consent.textVersion,
      accepted: true,
    });
    expect(res.status).toBe(201);
  }
}

/**
 * Creates a guest through the real route and answers a full demo case as that guest. With
 * `days > 0` the account and its session are backdated — the session's expiry moves with its
 * creation, exactly as it would on a real timeline — unless `liveSession` is set.
 */
async function agedGuest(
  days: number,
  opts: { liveSession?: boolean } = {},
): Promise<{ accountId: string; subjectId: string; attemptId: string }> {
  const api = client(app);
  const guest = await api.post("/api/auth/participant/guest", {});
  expect(guest.status).toBe(201);
  const accountId = guest.body.accountId as string;
  await acceptNotice(api);
  const subjectRow = await sql(`SELECT subject_id FROM identity.account WHERE id = $1::uuid`, [
    accountId,
  ]);
  const subjectId = String(subjectRow[0]?.subject_id);

  const audience = await api.get("/api/assessment/audience");
  const versionId = audience.body?.assessmentVersionId as string;
  const started = await api.post("/api/assessment/attempts", {
    ageBand: "25-34",
    sex: "m",
    assessmentVersionId: versionId,
  });
  expect(started.status).toBe(201);
  const attemptId = started.body.attemptId as string;

  // Answer the whole case so the purge has real responses to delete.
  const saved = await api.put(`/api/assessment/attempts/${attemptId}/items`, {
    answers: demoBatch(2),
  });
  expect(saved.status).toBe(200);

  if (days > 0) {
    if (opts.liveSession) {
      // Only the clocks move; the session stays live (unexpired) — an active guest.
      await sql(
        `UPDATE identity.session SET created_at = now() - ($2::text || ' days')::interval WHERE account_id = $1::uuid`,
        [accountId, String(days)],
      );
    } else {
      // Real timeline: the session was created N days ago and expired 12h later.
      await sql(
        `UPDATE identity.session
            SET created_at = now() - ($2::text || ' days')::interval,
                expires_at = now() - ($2::text || ' days')::interval + interval '12 hours'
          WHERE account_id = $1::uuid`,
        [accountId, String(days)],
      );
    }
    await sql(
      `UPDATE identity.account SET created_at = now() - ($2::text || ' days')::interval WHERE id = $1::uuid`,
      [accountId, String(days)],
    );
  }
  return { accountId, subjectId, attemptId };
}

describe("the D39 guest purge", () => {
  it(`deletes an aged guest's attempt, profile, pathway, sessions and account after ${GUEST_RETENTION_DAYS} days`, async () => {
    const { accountId, subjectId, attemptId } = await agedGuest(GUEST_RETENTION_DAYS + 10);

    // Clinical residue a submitted-then-never-verified guest can hold: a profile and a pathway row.
    await sql(
      `INSERT INTO clinical.case_profile
         (id, attempt_id, assessment_version_id, stage, scores, ladder, distress_source,
          matched_rule_ids, raw_matched_rule_ids, payload, created_at)
       VALUES (gen_random_uuid(), $1::uuid, 'assessment-v0', 2, '{}'::jsonb, 1, 'main',
               '{}', '{}', '{}'::jsonb, now())`,
      [attemptId],
    );
    await sql(
      `INSERT INTO clinical.subject_pathway (subject_id, state, rule_ids, version_id, attempt_id, updated_at)
       VALUES ($1::uuid, 'SELF_GUIDED', '{}', 'assessment-v0', $2::uuid, now())`,
      [subjectId, attemptId],
    );

    const result = await purgeStaleGuests(prisma);
    expect(result.ran).toBe(true);
    expect(result.deletedAccounts).toBe(1);
    expect(result.deletedAttempts).toBe(1);
    expect(result.deletedPathways).toBe(1);

    expect(
      await sql(`SELECT id FROM identity.account WHERE id = $1::uuid`, [accountId]),
    ).toHaveLength(0);
    expect(
      await sql(`SELECT id FROM identity.session WHERE account_id = $1::uuid`, [accountId]),
    ).toHaveLength(0);
    expect(
      await sql(`SELECT id FROM clinical.assessment_attempt WHERE id = $1::uuid`, [attemptId]),
    ).toHaveLength(0);
    expect(
      await sql(`SELECT id FROM clinical.assessment_response WHERE attempt_id = $1::uuid`, [
        attemptId,
      ]),
    ).toHaveLength(0);
    expect(
      await sql(`SELECT id FROM clinical.case_profile WHERE attempt_id = $1::uuid`, [attemptId]),
    ).toHaveLength(0);
    expect(
      await sql(`SELECT subject_id FROM clinical.subject_pathway WHERE subject_id = $1::uuid`, [
        subjectId,
      ]),
    ).toHaveLength(0);

    // One pseudonymous audit row, no clinical content.
    const audit = await sql(
      `SELECT metadata FROM identity.audit_log WHERE action = 'participant.guest.purged'`,
    );
    expect(audit).toHaveLength(1);
    expect(String(JSON.stringify(audit[0]?.metadata))).not.toMatch(/advice|condition|attemptId/i);
  });

  it("never touches a registered account or its attempts — even attempts that started as a guest", async () => {
    // A participant who registered at some point: account carries an email, whatever its age.
    const participant = await createParticipant({ email: "keeper@example.invalid" });
    await sql(
      `UPDATE identity.account SET created_at = now() - interval '400 days' WHERE id = $1::uuid`,
      [participant.accountId],
    );
    await sql(
      `INSERT INTO clinical.assessment_attempt
         (id, subject_id, assessment_version_id, status, is_mock, sex, age_band, started_at, completed_at)
       VALUES (gen_random_uuid(), $1::uuid, 'assessment-v0', 'completed', false, 'f', '25-34',
               now() - interval '400 days', now() - interval '399 days')`,
      [participant.subjectId],
    );

    // An aged guest alongside them — only the guest may go.
    await agedGuest(GUEST_RETENTION_DAYS + 5);

    const result = await purgeStaleGuests(prisma);
    expect(result.deletedAccounts).toBe(1);

    expect(
      await sql(`SELECT id FROM identity.account WHERE id = $1::uuid`, [participant.accountId]),
    ).toHaveLength(1);
    expect(
      await sql(`SELECT id FROM clinical.assessment_attempt WHERE subject_id = $1::uuid`, [
        participant.subjectId,
      ]),
    ).toHaveLength(1);
  });

  it("skips guests whose session is still live, however old the account is", async () => {
    // Aged, but the session is unexpired and unrevoked: hands off an active user.
    const { accountId } = await agedGuest(GUEST_RETENTION_DAYS + 30, { liveSession: true });
    const result = await purgeStaleGuests(prisma);
    expect(result.deletedAccounts).toBe(0);
    expect(
      await sql(`SELECT id FROM identity.account WHERE id = $1::uuid`, [accountId]),
    ).toHaveLength(1);

    // Once the session is revoked, the account is fair game.
    await sql(`UPDATE identity.session SET revoked_at = now() WHERE account_id = $1::uuid`, [
      accountId,
    ]);
    const second = await purgeStaleGuests(prisma);
    expect(second.deletedAccounts).toBe(1);
  });

  it("deletes expired sessions too — sessions past expires_at are not 'live'", async () => {
    const { accountId } = await agedGuest(GUEST_RETENTION_DAYS + 10);
    await sql(
      `UPDATE identity.session SET expires_at = now() - interval '1 day' WHERE account_id = $1::uuid`,
      [accountId],
    );
    const result = await purgeStaleGuests(prisma);
    expect(result.deletedAccounts).toBe(1);
  });

  it("purges an aged guest with an unverified pending registration — and the ledger stays", async () => {
    const api = client(app);
    const guest = await api.post("/api/auth/participant/guest", {});
    const accountId = guest.body.accountId as string;
    // No MAIL capture needed: the log transport is the default outside production.
    const registered = await api.post("/api/auth/participant/register", {
      email: "unverified@example.invalid",
      password: STRONG_PASSWORD,
    });
    expect(registered.status).toBe(202);

    const issued = await sql(
      `SELECT count(*)::int AS n FROM identity.registration_event WHERE kind = 'issuance'`,
    );
    expect(Number(issued[0]?.n)).toBe(1);
    await sql(
      `UPDATE identity.session
          SET created_at = now() - interval '40 days',
              expires_at = now() - interval '28 days'
        WHERE account_id = $1::uuid`,
      [accountId],
    );
    await sql(
      `UPDATE identity.account SET created_at = now() - interval '40 days' WHERE id = $1::uuid`,
      [accountId],
    );

    const result = await purgeStaleGuests(prisma);
    expect(result.deletedAccounts).toBe(1);
    // The unverified password hash and the pending code are gone (D39 is a privacy purge).
    expect(
      await sql(
        `SELECT id FROM identity.participant_registration WHERE guest_account_id = $1::uuid`,
        [accountId],
      ),
    ).toHaveLength(0);
    // …but the ledger row outlives the account on purpose (it carries no address, only its hash).
    const ledger = await sql(
      `SELECT count(*)::int AS n FROM identity.registration_event WHERE kind = 'issuance'`,
    );
    expect(Number(ledger[0]?.n)).toBe(1);
  });

  it(`deletes ledger rows older than ${LEDGER_KEEP_HOURS} h and keeps the ones inside the windows`, async () => {
    const api = client(app);
    await api.post("/api/auth/participant/guest", {});
    expect(
      (
        await api.post("/api/auth/participant/register", {
          email: "ledger@example.invalid",
          password: STRONG_PASSWORD,
        })
      ).status,
    ).toBe(202);
    const rows = await sql(`SELECT id FROM identity.registration_event ORDER BY created_at`);
    expect(rows.length).toBeGreaterThanOrEqual(1);
    // Age one row past the keep window; the rest stay recent.
    await sql(
      `UPDATE identity.registration_event SET created_at = now() - interval '${LEDGER_KEEP_HOURS + 1} hours'
        WHERE id = $1::uuid`,
      [rows[0]?.id],
    );
    const result = await purgeStaleGuests(prisma);
    expect(result.deletedLedgerRows).toBe(1);
    expect(await sql(`SELECT id FROM identity.registration_event`)).toHaveLength(rows.length - 1);
    // The guest is fresh, so nothing else goes.
    expect(result.deletedAccounts).toBe(0);
  });

  it("is idempotent: a second run deletes nothing and writes no audit row", async () => {
    await agedGuest(GUEST_RETENTION_DAYS + 1);
    const first = await purgeStaleGuests(prisma);
    expect(first.deletedAccounts).toBe(1);
    const second = await purgeStaleGuests(prisma);
    expect(second).toMatchObject({
      ran: true,
      deletedAccounts: 0,
      deletedAttempts: 0,
      deletedPathways: 0,
    });

    const audit = await sql(
      `SELECT count(*)::int AS n FROM identity.audit_log WHERE action = 'participant.guest.purged'`,
    );
    expect(Number(audit[0]?.n)).toBe(1);
  });

  it("a fresh guest (session today) is never touched", async () => {
    const { accountId } = await agedGuest(0);
    const result = await purgeStaleGuests(prisma);
    expect(result.deletedAccounts).toBe(0);
    expect(
      await sql(`SELECT id FROM identity.account WHERE id = $1::uuid`, [accountId]),
    ).toHaveLength(1);
  });

  it("a verification in flight wins the account: the purge waits, re-checks and keeps everything", async () => {
    // The blocker scenario: a verification started while the session was still valid. It holds the
    // account row (the guest lock) and is about to commit when the purge runs. The purge must not
    // delete the attempt (or the account) around it.
    const { accountId, subjectId, attemptId } = await agedGuest(GUEST_RETENTION_DAYS + 10);
    await sql(
      `INSERT INTO clinical.subject_pathway (subject_id, state, rule_ids, version_id, attempt_id, updated_at)
       VALUES ($1::uuid, 'SELF_GUIDED', '{}', 'assessment-v0', $2::uuid, now())`,
      [subjectId, attemptId],
    );

    let locked!: () => void;
    let release!: () => void;
    const acquired = new Promise<void>((resolve) => (locked = resolve));
    const barrier = new Promise<void>((resolve) => (release = resolve));
    // Simulates the verification (GuestLockService takes the same row lock, then its body runs):
    // lock the account, set the email as a committed verify would, but hold the transaction open.
    const inFlight = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM identity.account WHERE id = ${accountId}::uuid FOR UPDATE`;
        await tx.$executeRaw`
          UPDATE identity.account
             SET email = 'race@example.invalid', email_verified_at = now(),
                 password_hash = 'race-only-not-a-real-hash'
           WHERE id = ${accountId}::uuid`;
        locked(); // the row is ours; the purge's own lock attempt must now wait
        await barrier; // …until the verification commits
      },
      { timeout: 15_000, maxWait: 5_000 },
    );
    await acquired;

    // The purge runs while the verification is uncommitted. It must block on the account lock,
    // and once it proceeds, re-check and find the email set — deleting nothing.
    const purge = purgeStaleGuests(prisma);
    await new Promise((resolve) => setTimeout(resolve, 750));
    release();
    const [, result] = await Promise.all([inFlight, purge]);

    expect(result.ran).toBe(true);
    expect(result.deletedAccounts).toBe(0);
    expect(result.deletedAttempts).toBe(0);
    expect(result.deletedPathways).toBe(0);

    expect(
      await sql(`SELECT id FROM identity.account WHERE id = $1::uuid`, [accountId]),
    ).toHaveLength(1);
    expect(
      await sql(`SELECT id FROM clinical.assessment_attempt WHERE id = $1::uuid`, [attemptId]),
    ).toHaveLength(1);
    expect(
      await sql(`SELECT subject_id FROM clinical.subject_pathway WHERE subject_id = $1::uuid`, [
        subjectId,
      ]),
    ).toHaveLength(1);
  });
});
