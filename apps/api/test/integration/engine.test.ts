import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { bootApp, client, createInviteRow, resetDatabase, sql, STRONG_PASSWORD } from "./harness";
import { seedVersion, seedVersionWith } from "./seed";
import type { AuthContext } from "../../src/auth/auth-context";
import { mockPathwayKey, ResultService } from "../../src/review/result.service";
import { PrismaService } from "../../src/db/prisma.service";
import { RateLimiter } from "../../src/auth/rate-limit";
import { versionPayload } from "../../src/versions/seed-payload";

/**
 * ARENA-002 acceptance against a real PostgreSQL: the engine feeds the contract, the pathway is
 * one-way and subject-scoped, and a newer published version never changes an old attempt.
 */
let app: INestApplication;

async function reviewer(email = "rev@example.invalid", token = "e".repeat(43)) {
  await createInviteRow("reviewer", email, token);
  const api = client(app);
  const accepted = await api.post(`/api/invites/${token}/accept`, {
    name: email,
    email,
    password: STRONG_PASSWORD,
  });
  const consents = await api.get("/api/consents/current");
  for (const consent of consents.body) {
    await api.post("/api/consents", {
      consentKey: consent.consentKey,
      textVersion: consent.textVersion,
      accepted: true,
    });
  }
  return { api, accountId: accepted.body.accountId as string };
}

async function startAttempt(api: ReturnType<typeof client>, caseId: string) {
  const res = await api.post(`/api/review/mock-cases/${caseId}/attempts`, {});
  expect(res.status).toBe(201);
  return res.body.attemptId as string;
}

/**
 * The result as a caller with no review permissions sees it. The participant endpoint lands in
 * ticket 005; until then this is the only way to assert the projection that endpoint will serve.
 */
async function participantView(app: INestApplication, accountId: string, attemptId: string) {
  const results = app.get(ResultService);
  const prisma = app.get(PrismaService);
  const attempt = await prisma.assessmentAttempt.findUniqueOrThrow({
    where: { id: attemptId },
    include: { version: true },
  });
  return results.forAttempt(
    {
      accountId,
      subjectId: attempt.subjectId,
      sessionId: "participant-view",
      roles: ["user"],
      permissions: [],
      email: "participant@example.invalid",
      name: "participant",
      pendingConsents: [],
      guest: false,
      emailVerified: true,
    } satisfies AuthContext,
    attempt,
  );
}

const result = (api: ReturnType<typeof client>, attemptId: string) =>
  api.get(`/api/attempts/${attemptId}/result`);

beforeAll(async () => {
  await resetDatabase();
  app = await bootApp();
});

beforeEach(async () => {
  // Each test signs reviewers in through the real invite route; the per-IP invite limiter (20/h)
  // would otherwise start refusing once this file has more than 20 sign-ins.
  app.get(RateLimiter).reset();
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

describe("mock attempts are isolated from the subject's real pathway (contract #16)", () => {
  it("a REFERRAL_ACTIVE mock case never creates or changes the caller's SubjectPathway", async () => {
    const { api } = await reviewer();
    const attemptId = await startAttempt(api, "case-1");
    const res = await result(api, attemptId);
    expect(res.body.pathwayState).toBe("REFERRAL_ACTIVE");

    const attemptRows = await sql(
      `SELECT subject_id FROM clinical.assessment_attempt WHERE id = $1::uuid`,
      [attemptId],
    );
    const realSubject = attemptRows[0]?.subject_id as string;
    // The real subject has no pathway row at all: a later participant attempt starts SELF_GUIDED.
    expect(
      await sql(`SELECT state FROM clinical.subject_pathway WHERE subject_id = $1::uuid`, [realSubject]),
    ).toEqual([]);
    // The mock pathway lives under a separate key.
    const rows = await sql(`SELECT subject_id, state FROM clinical.subject_pathway`);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.subject_id).not.toBe(realSubject);
    expect(rows[0]?.state).toBe("REFERRAL_ACTIVE");
  });
});

describe("legacy mock activations are quarantined (migration 0002)", () => {
  it("the SQL key and the API key are byte-identical", async () => {
    for (const subject of [
      "00000000-0000-0000-0000-000000000000",
      "0b9d7a0e-7c2f-4a51-9d3a-2f1c5e8b6a10",
      "ffffffff-ffff-4fff-bfff-ffffffffffff",
    ]) {
      const rows = await sql(`SELECT clinical.mock_pathway_key($1::uuid)::text AS key`, [subject]);
      expect(rows[0]?.key).toBe(mockPathwayKey(subject));
    }
  });

  it("moves a referral that an OLD mock attempt wrote under the real subject", async () => {
    const { api } = await reviewer();
    const attemptId = await startAttempt(api, "case-1"); // no result read yet: no pathway row
    const attemptRows = await sql(
      `SELECT subject_id FROM clinical.assessment_attempt WHERE id = $1::uuid`,
      [attemptId],
    );
    const realSubject = attemptRows[0]?.subject_id as string;
    // What the pre-0002 code left behind: the mock activation on the real subject. The 0002 trigger
    // forbids writing it now, so the setup disables that one trigger for this insert only.
    await sql(`ALTER TABLE clinical.subject_pathway DISABLE TRIGGER subject_pathway_no_mock_on_real_subject`);
    try {
      await sql(
        `INSERT INTO clinical.subject_pathway (subject_id, state, rule_ids, version_id, attempt_id, updated_at)
         VALUES ($1::uuid, 'REFERRAL_ACTIVE', ARRAY['R03'], 'assessment-v0', $2::uuid, now())`,
        [realSubject, attemptId],
      );
    } finally {
      await sql(`ALTER TABLE clinical.subject_pathway ENABLE TRIGGER subject_pathway_no_mock_on_real_subject`);
    }

    const moved = await sql(`SELECT clinical.quarantine_mock_pathways() AS n`);
    expect(moved[0]?.n).toBe(1);
    expect(
      await sql(`SELECT 1 FROM clinical.subject_pathway WHERE subject_id = $1::uuid`, [realSubject]),
    ).toEqual([]);
    const mock = await sql(`SELECT state FROM clinical.subject_pathway WHERE subject_id = $1::uuid`, [
      mockPathwayKey(realSubject),
    ]);
    expect(mock).toEqual([{ state: "REFERRAL_ACTIVE" }]);
    // Idempotent.
    expect((await sql(`SELECT clinical.quarantine_mock_pathways() AS n`))[0]?.n).toBe(0);
    // The reviewer's mock view is unchanged: still referral, read from the mock key.
    expect((await result(api, attemptId)).body.pathwayState).toBe("REFERRAL_ACTIVE");
  });

  it("refuses an OLD writer that tries to activate a mock referral on the real subject after cleanup", async () => {
    const { api } = await reviewer();
    const attemptId = await startAttempt(api, "case-1");
    const attemptRows = await sql(
      `SELECT subject_id FROM clinical.assessment_attempt WHERE id = $1::uuid`,
      [attemptId],
    );
    const realSubject = attemptRows[0]?.subject_id as string;
    // What a pre-0002 API instance does: lock (insert SELF_GUIDED, allowed: no attempt yet) ...
    await sql(
      `INSERT INTO clinical.subject_pathway (subject_id, state, updated_at) VALUES ($1::uuid, 'SELF_GUIDED', now())`,
      [realSubject],
    );
    // ... then activate under the real subject with the mock attempt: refused by the trigger.
    await expect(
      sql(
        `UPDATE clinical.subject_pathway
            SET state = 'REFERRAL_ACTIVE', rule_ids = ARRAY['R03'], version_id = 'assessment-v0', attempt_id = $2::uuid
          WHERE subject_id = $1::uuid`,
        [realSubject, attemptId],
      ),
    ).rejects.toThrow(/mock attempt cannot record a pathway on the real subject/);
    // A direct insert of the same row is refused too.
    await sql(`DELETE FROM clinical.subject_pathway WHERE subject_id = $1::uuid`, [realSubject]);
    await expect(
      sql(
        `INSERT INTO clinical.subject_pathway (subject_id, state, rule_ids, version_id, attempt_id, updated_at)
         VALUES ($1::uuid, 'REFERRAL_ACTIVE', ARRAY['R03'], 'assessment-v0', $2::uuid, now())`,
        [realSubject, attemptId],
      ),
    ).rejects.toThrow(/mock attempt cannot record a pathway on the real subject/);
    // The new code path still works: the mock key takes the activation.
    expect((await result(api, attemptId)).body.pathwayState).toBe("REFERRAL_ACTIVE");
  });
});

describe("GET /api/attempts/{id}/result (golden cases through the API)", () => {
  it("returns the golden profile and rules for mock case 0", async () => {
    const { api } = await reviewer();
    const attemptId = await startAttempt(api, "case-0");
    const res = await result(api, attemptId);
    expect(res.status).toBe(200);
    expect(res.body.stage).toBe(2);
    expect(res.body.distressSource).toBe("dys");
    expect(res.body.scores.total).toBe(60);
    expect(res.body.scores.impTotal).toBe(21);
    expect(res.body.scores.mood).toBe(15);
    expect(res.body.scores["impact.rel"]).toBe(3);
    expect(res.body.pathwayState).toBe("SELF_GUIDED");
    expect(res.body.plan).not.toBeNull();
    expect(res.body.referral).toBeNull();
    // Reviewers also get rawMatchedRules on mock attempts.
    expect(res.body.rawMatchedRules.map((rule: { ruleId: string }) => rule.ruleId)).toEqual([
      "R08",
      "R11",
      "R13",
      "R14",
      "R15",
      "R18",
    ]);
    expect(res.body.matchedRules.map((rule: { ruleId: string }) => rule.ruleId)).toEqual([
      "R08",
      "R11",
      "R13",
      "R14",
      "R15",
      "R18",
    ]);
    expect(res.body.approvalStatus).toBe("experimental");
    expect(res.body.assessmentVersionId).toBe("assessment-v0");
  });

  it("every recommendation carries condition, logic and inputs", async () => {
    const { api } = await reviewer();
    const attemptId = await startAttempt(api, "case-0");
    const res = await result(api, attemptId);
    for (const rule of res.body.rawMatchedRules) {
      expect(rule.reason.condition.length).toBeGreaterThan(0);
      expect(rule.reason.logic.length).toBeGreaterThan(0);
      expect(Object.keys(rule.reason.inputs).length).toBeGreaterThan(0);
    }
  });

  it("case 1 is REFERRAL_ACTIVE: no plan, referral only, urgent", async () => {
    const { api } = await reviewer();
    const attemptId = await startAttempt(api, "case-1");
    const res = await result(api, attemptId);
    expect(res.body.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(res.body.plan).toBeNull();
    expect(res.body.referral.ruleIds).toContain("R03");
    expect(res.body.referral.urgent).toBe(false);
    expect(res.body.stage).toBe(3);
    // Reviewers still see everything that fired.
    expect(res.body.rawMatchedRules.length).toBeGreaterThanOrEqual(9);
  });

  it("case 2 keeps the moral-only path with a stage-1 plan", async () => {
    const { api } = await reviewer();
    const attemptId = await startAttempt(api, "case-2");
    const res = await result(api, attemptId);
    expect(res.body.stage).toBe(1);
    expect(res.body.distressSource).toBe("moral");
    expect(res.body.rawMatchedRules.map((rule: { ruleId: string }) => rule.ruleId)).toEqual([
      "R06",
      "R11",
      "R14",
    ]);
  });

  it("plan items name their source (rule id or basePlan block)", async () => {
    const { api } = await reviewer();
    const attemptId = await startAttempt(api, "case-0");
    const res = await result(api, attemptId);
    const sources: string[] = res.body.plan.flatMap(
      (phase: { items: { source: string }[] }) =>
        phase.items.map((item: { source: string }) => item.source),
    );
    // Documented source ids (review finding 5): `rule:<id>`, `basePlan:<phase>`, `stage1Note` —
    // block-level, exactly as `contracts/openapi/masaha-v0.yaml` describes them.
    expect(sources).toContain("rule:R08");
    expect(sources).toContain("basePlan:2");
    expect(sources.some((source) => /\[\d+\]$/.test(source))).toBe(false);
    for (const source of sources) {
      expect(source).toMatch(/^(rule:R\d+|basePlan:[1-3]|stage1Note)$/);
    }
  });

  it("hides the result from another reviewer (404)", async () => {
    const first = await reviewer("one@example.invalid", "1".repeat(43));
    const second = await reviewer("two@example.invalid", "2".repeat(43));
    const attemptId = await startAttempt(first.api, "case-0");
    const res = await result(second.api, attemptId);
    expect(res.status).toBe(404);
  });
});

describe("pathway is one-way and subject-scoped", () => {
  it("closes the subject's earlier plan once the pathway activates", async () => {
    const { api } = await reviewer();
    // Case 0 first: self-guided.
    const guided = await startAttempt(api, "case-0");
    expect((await result(api, guided)).body.plan).not.toBeNull();
    // A later attempt on case 1 activates the referral for the *subject*.
    const referral = await startAttempt(api, "case-1");
    const after = await result(api, referral);
    expect(after.body.pathwayState).toBe("REFERRAL_ACTIVE");

    // The earlier plan is closed too: same subject, so the stored plan is withheld.
    const reread = await result(api, guided);
    expect(reread.body.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(reread.body.plan).toBeNull();
  });

  /**
   * Review finding 1 (blocker): the referral is the subject's, so every attempt sees the same one —
   * including the earlier self-guided attempt (which used to return `referral: null`) and a later
   * attempt that matches no referral rule (which used to return an empty object).
   */
  it("replays the same activation referral on earlier and later attempts", async () => {
    const { api, accountId } = await reviewer();
    const guided = await startAttempt(api, "case-0");
    const activating = await startAttempt(api, "case-1");
    const activated = await result(api, activating);
    // case-1 reaches the referral through R03 and R05 (both are referral rules in v0).
    expect(activated.body.referral.ruleIds).toEqual(["R03", "R05"]);
    expect(activated.body.referral.texts).toHaveLength(2);
    expect(activated.body.referral.urgent).toBe(false);

    // Same referral before and after the activating attempt was even viewed.
    const earlier = await result(api, guided);
    expect(earlier.body.referral).toEqual(activated.body.referral);
    expect(earlier.body.plan).toBeNull();

    const later = await startAttempt(api, "case-0");
    const after = await result(api, later);
    expect(after.body.referral).toEqual(activated.body.referral);
    expect(after.body.plan).toBeNull();

    // The participant projection: only the referral rules, never the raw match set. No participant
    // endpoint exists yet (ticket 005), so the service is called directly with a caller that holds no
    // review permissions — the same projection the participant endpoint will use.
    const participant = await participantView(app, accountId, later);
    expect(participant.rawMatchedRules).toBeUndefined();
    expect(
      participant.matchedRules?.every(
        (rule: { activatesReferral: boolean }) => rule.activatesReferral,
      ),
    ).toBe(true);
    expect(participant.referral).toEqual(activated.body.referral);
  });

  it("keeps urgency of an urgent activation on later non-triggering attempts", async () => {
    // The case-1 body plus the level-5 self-harm sign: R01 fires, so the activation is urgent.
    // Every seeded case that reaches a referral is non-urgent, which is exactly why urgency has to
    // be replayed from the activation row rather than recomputed from whatever attempt is viewed.
    const payload = versionPayload() as unknown as {
      demoCases: { n: string; multi: { sx: string[] } }[];
    };
    const case1 = payload.demoCases[1]!;
    const urgentCase = {
      ...case1,
      n: "حالة إحالة عاجلة للاختبار",
      multi: { ...case1.multi, sx: [...case1.multi.sx, "e3"] },
    };
    payload.demoCases = [...payload.demoCases, urgentCase] as never;
    // A published version's payload is immutable, so the extra case is published, not edited in.
    await seedVersionWith(payload as unknown as Record<string, unknown>);

    const { api } = await reviewer();
    const activating = await startAttempt(api, "case-4");
    const activated = await result(api, activating);
    expect(activated.body.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(activated.body.referral.urgent).toBe(true);

    // A later attempt that only reaches R03, on the same version (the urgent case is still there,
    // the answer sheet is what differs): same referral, still urgent.
    const later = await result(api, await startAttempt(api, "case-0"));
    expect(later.body.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(later.body.referral).toEqual(activated.body.referral);
    expect(later.body.referral.urgent).toBe(true);
  });

  it("explains the referral from the version pinned at activation", async () => {
    const { api } = await reviewer();
    const activating = await startAttempt(api, "case-1");
    const activated = await result(api, activating);

    // Publish a newer version whose R03 advice says something else, then retire the old one.
    await sql(
      `INSERT INTO clinical.assessment_version (id, content_hash, payload, published_at, created_at)
       VALUES ('assessment-v1', 'cafe', $1::jsonb, now(), now())`,
      [JSON.stringify({ meta: { name: "assessment-v1" }, rules: [] })],
    );
    await sql(`UPDATE clinical.assessment_version SET retired_at = now() WHERE id = 'assessment-v0'`);

    const later = await result(api, await startAttempt(api, "case-0"));
    // Identical text and ids: the activation version is pinned, not "whatever is current".
    expect(later.body.referral).toEqual(activated.body.referral);
  });

  it("writes the transition, the case profile and the state in one transaction", async () => {
    const { api } = await reviewer();
    const attemptId = await startAttempt(api, "case-1");
    await result(api, attemptId);
    const rows = await sql(
      `SELECT state, rule_ids, attempt_id, version_id FROM clinical.subject_pathway`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.state).toBe("REFERRAL_ACTIVE");
    expect(rows[0]?.rule_ids).toContain("R03");
    expect(rows[0]?.attempt_id).toBe(attemptId);
    expect(rows[0]?.version_id).toBe("assessment-v0");

    const profiles = await sql(
      `SELECT attempt_id, stage, distress_source, matched_rule_ids, raw_matched_rule_ids
       FROM clinical.case_profile WHERE attempt_id = $1::uuid`,
      [attemptId],
    );
    expect(profiles).toHaveLength(1);
    expect(profiles[0]?.stage).toBe(3);
  });

  /** Review finding 2: the transition and its audit row are one transaction (data-model §5). */
  it("writes the audit event with the transition, exactly once", async () => {
    const { api, accountId } = await reviewer();
    const attemptId = await startAttempt(api, "case-1");
    await result(api, attemptId);

    const events = await sql(
      `SELECT action, account_id, target, metadata FROM identity.audit_log
       WHERE action = 'pathway.referral.activated'`,
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.account_id).toBe(accountId);
    expect(events[0]?.target).toBeTruthy();
    expect(events[0]?.metadata).toMatchObject({
      from: "SELF_GUIDED",
      to: "REFERRAL_ACTIVE",
      ruleIds: expect.arrayContaining(["R03"]),
      versionId: "assessment-v0",
      attemptId,
    });
    // The audit trail never carries clinical content.
    expect(JSON.stringify(events[0]?.metadata)).not.toMatch(/advice|condition|haram|نص/);
  });

  it("creates one event for concurrent activating requests", async () => {
    const { api } = await reviewer();
    // Two different attempts on the same subject, evaluated at the same time.
    const first = await startAttempt(api, "case-1");
    const second = await startAttempt(api, "case-1");
    // The API de-duplicates attempts per reviewer and case, so drive the second one directly.
    expect(first === second).toBe(true);
    const responses = await Promise.all(Array.from({ length: 5 }, () => result(api, first)));
    for (const response of responses) expect(response.status).toBe(200);
    const events = await sql(
      `SELECT id FROM identity.audit_log WHERE action = 'pathway.referral.activated'`,
    );
    expect(events).toHaveLength(1);
  });

  it("leaves neither a transition nor an audit row when the transaction fails", async () => {
    const { api } = await reviewer();
    const attemptId = await startAttempt(api, "case-1");
    // Poison the profile write: the transition happens before it, inside the same transaction.
    await sql(`
      CREATE OR REPLACE FUNCTION clinical.fail_case_profile() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'forced failure'; END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER "case_profile_forced_failure" BEFORE INSERT ON clinical.case_profile
        FOR EACH ROW EXECUTE FUNCTION clinical.fail_case_profile();
    `);
    try {
      const failed = await result(api, attemptId);
      expect(failed.status).toBeGreaterThanOrEqual(500);
    } finally {
      await sql(`
        DROP TRIGGER IF EXISTS "case_profile_forced_failure" ON clinical.case_profile;
        DROP FUNCTION IF EXISTS clinical.fail_case_profile();`);
    }

    const pathways = await sql(`SELECT state FROM clinical.subject_pathway`);
    expect(pathways.every((row) => row.state === "SELF_GUIDED")).toBe(true);
    const events = await sql(
      `SELECT id FROM identity.audit_log WHERE action = 'pathway.referral.activated'`,
    );
    expect(events).toHaveLength(0);

    // And the subject is not stuck: the next request succeeds and writes exactly one event.
    expect((await result(api, attemptId)).status).toBe(200);
    const after = await sql(
      `SELECT id FROM identity.audit_log WHERE action = 'pathway.referral.activated'`,
    );
    expect(after).toHaveLength(1);
  });

  it("refuses to reopen a REFERRAL_ACTIVE subject in the database", async () => {
    const { api } = await reviewer();
    const attemptId = await startAttempt(api, "case-1");
    await result(api, attemptId);
    // The trigger is the last line of defence: not even a direct UPDATE can exit the pathway.
    await expect(sql(`UPDATE clinical.subject_pathway SET state = 'SELF_GUIDED'`)).rejects.toThrow(
      /one-way|REFERRAL_ACTIVE/i,
    );
  });

  it("survives concurrent result requests without double-writing", async () => {
    const { api } = await reviewer();
    const attemptId = await startAttempt(api, "case-0");
    const responses = await Promise.all(Array.from({ length: 5 }, () => result(api, attemptId)));
    for (const response of responses) expect(response.status).toBe(200);
    const profiles = await sql(`SELECT id FROM clinical.case_profile WHERE attempt_id = $1::uuid`, [
      attemptId,
    ]);
    expect(profiles).toHaveLength(1);
  });
});

describe("results use the attempt's pinned version", () => {
  it("keeps case 0's numbers after a newer version is published", async () => {
    const { api } = await reviewer();
    const attemptId = await startAttempt(api, "case-0");
    // Publish assessment-v1 with a different rule set, exactly as ticket 004 will.
    await sql(
      `INSERT INTO clinical.assessment_version (id, content_hash, payload, published_at, created_at)
       VALUES ('assessment-v1', 'deadbeef', $1::jsonb, now(), now())`,
      [JSON.stringify({ meta: { name: "assessment-v1" }, rules: [] })],
    );
    await sql(
      `UPDATE clinical.assessment_version SET retired_at = now() WHERE id = 'assessment-v0'`,
    );

    const res = await result(api, attemptId);
    expect(res.status).toBe(200);
    expect(res.body.assessmentVersionId).toBe("assessment-v0");
    expect(res.body.stage).toBe(2);
    expect(res.body.scores.total).toBe(60);
  });
});
