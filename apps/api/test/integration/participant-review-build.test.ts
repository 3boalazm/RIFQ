import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import {
  bootApp,
  client,
  createParticipant,
  grantRole,
  loginParticipant,
  resetDatabase,
  sql,
} from "./harness";
import request from "supertest";
import { seedVersion } from "./seed";
import { RateLimiter } from "../../src/auth/rate-limit";

/**
 * ARENA-005a — the participant surface in the **review build** (`REVIEW_BUILD=true`, the default).
 *
 * The closed review build has reviewers and mock cases, never participants. The contract puts
 * `PARTICIPANT_SURFACE_DISABLED` before every resource read, so a disabled surface cannot answer
 * "does this attempt exist?" either: the check must not depend on the id.
 */
let app: INestApplication;
const ATTEMPT = "11111111-1111-4111-8111-111111111111";

const operations = [
  {
    name: "startSelfAssessment",
    call: (api: ReturnType<typeof client>) =>
      api.post("/api/assessment/attempts", { ageBand: "25-34", sex: "m" }),
  },
  {
    name: "listSelfAssessmentAttempts",
    call: (api: ReturnType<typeof client>) => api.get("/api/assessment/attempts"),
  },
  {
    name: "listAttemptItems",
    call: (api: ReturnType<typeof client>) => api.get(`/api/assessment/attempts/${ATTEMPT}/items`),
  },
  {
    name: "saveAttemptAnswers",
    call: (api: ReturnType<typeof client>) =>
      api.put(`/api/assessment/attempts/${ATTEMPT}/items`, {
        answers: [{ itemKey: "icd.i1", value: 1 }],
      }),
  },
  {
    name: "submitSelfAssessment",
    call: (api: ReturnType<typeof client>) =>
      api.post(`/api/assessment/attempts/${ATTEMPT}/submit`, {}),
  },
  {
    name: "getCurrentSelfAssessmentResult",
    call: (api: ReturnType<typeof client>) => api.get("/api/assessment/result"),
  },
  {
    name: "startReassessment",
    call: (api: ReturnType<typeof client>) => api.post("/api/assessment/reassessments", {}),
  },
  {
    name: "getParticipantAudience",
    call: (api: ReturnType<typeof client>) => api.get("/api/assessment/audience"),
  },
  {
    name: "getSelfAssessmentAttemptResult",
    call: (api: ReturnType<typeof client>) => api.get(`/api/assessment/attempts/${ATTEMPT}/result`),
  },
  // ARENA-010: the insights block is participant surface too, and the build gate comes first.
  {
    name: "getInsights",
    call: (api: ReturnType<typeof client>) => api.get("/api/insights"),
  },
  {
    name: "listReminders",
    call: (api: ReturnType<typeof client>) => api.get("/api/reminders"),
  },
  {
    name: "getReminderSettings",
    call: (api: ReturnType<typeof client>) => api.get("/api/participant/reminder-settings"),
  },
  {
    name: "putReminderSettings",
    call: (api: ReturnType<typeof client>) =>
      api.put("/api/participant/reminder-settings", {
        riskReminder: true,
        checkInReminder: true,
      }),
  },
  // ARENA-011: the therapist report and its shares are participant surface as well.
  {
    name: "getTherapistReport",
    call: (api: ReturnType<typeof client>) => api.get("/api/participant/report"),
  },
  {
    name: "getTherapistReportPdf",
    call: (api: ReturnType<typeof client>) => api.get("/api/participant/report/pdf"),
  },
  {
    name: "listReportShares",
    call: (api: ReturnType<typeof client>) => api.get("/api/participant/report/shares"),
  },
  {
    name: "createReportShare",
    call: (api: ReturnType<typeof client>) =>
      api.post("/api/participant/report/shares", { expiresInDays: 7 }),
  },
  {
    name: "revokeReportShare",
    call: (api: ReturnType<typeof client>) => api.del(`/api/participant/report/shares/${ATTEMPT}`),
  },
  // The privacy block (contract 0.15.0-draft).
  {
    name: "exportMyData",
    call: (api: ReturnType<typeof client>) => api.get("/api/participant/data-export"),
  },
  {
    name: "deleteMyAccount",
    call: (api: ReturnType<typeof client>) =>
      api.post("/api/participant/account/delete", { confirm: true, password: "x" }),
  },
];

beforeAll(async () => {
  await resetDatabase();
  app = await bootApp(undefined, { env: { REVIEW_BUILD: "true" } });
});

beforeEach(async () => {
  app.get(RateLimiter).reset();
  await sql(
    `TRUNCATE identity.account, identity.invite, identity.session, identity.audit_log, identity.consent, identity.role_grant CASCADE`,
  );
  await sql(
    `TRUNCATE clinical.assessment_version, clinical.assessment_attempt, clinical.review_comment,
            clinical.assessment_response, clinical.case_profile, clinical.plan_item,
            clinical.subject_pathway, clinical.content_approval CASCADE`,
  );
  await seedVersion();
});

afterAll(async () => {
  await app?.close();
});

describe("the review build refuses the whole participant surface", () => {
  it("refuses exportMyData with 403 PARTICIPANT_SURFACE_DISABLED, no-store, no attachment", async () => {
    const api = await loginParticipant(app, await createParticipant());
    const res = await api.get("/api/participant/data-export");
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("PARTICIPANT_SURFACE_DISABLED");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["content-disposition"]).toBeUndefined();
  });

  it("answers 401 before the build gate when there is no session", async () => {
    for (const operation of operations) {
      const res = await operation.call(client(app));
      expect(res.status, operation.name).toBe(401);
    }
  });

  it("answers 403 PARTICIPANT_SURFACE_DISABLED on every participant operation", async () => {
    const account = await createParticipant();
    const api = await loginParticipant(app, account);

    for (const operation of operations) {
      const res = await operation.call(api);
      expect(res.status, operation.name).toBe(403);
      expect(res.body, operation.name).toMatchObject({
        type: "about:blank",
        status: 403,
        code: "PARTICIPANT_SURFACE_DISABLED",
      });
    }
  });

  it("refuses the session-less shared reads first, before the body is even parsed", async () => {
    for (const path of ["/api/shared/report", "/api/shared/report/pdf"]) {
      for (const raw of ['{"token": "' + "A".repeat(43) + '"}', '{"token": ']) {
        const res = await request(app.getHttpServer())
          .post(path)
          .set("content-type", "application/json")
          .send(raw);
        expect(res.status, `${path} ${raw}`).toBe(403);
        expect(res.body.code).toBe("PARTICIPANT_SURFACE_DISABLED");
        expect(res.headers["cache-control"]).toBe("no-store");
        expect(res.headers["referrer-policy"]).toBe("no-referrer");
      }
    }
  });

  it("refuses before reading the attempt, so a foreign or unknown id leaks nothing", async () => {
    const account = await createParticipant();
    const api = await loginParticipant(app, account);

    // An attempt that does exist for somebody else, and one that does not exist at all: same answer.
    const foreign = await sql(
      `INSERT INTO clinical.assessment_attempt (id, subject_id, assessment_version_id, is_mock)
       VALUES (gen_random_uuid(), gen_random_uuid(), 'assessment-v0', false) RETURNING id`,
    );
    const existing = foreign[0]?.id as string;
    const onExisting = await api.get(`/api/assessment/attempts/${existing}/items`);
    const onUnknown = await api.get(`/api/assessment/attempts/${ATTEMPT}/items`);
    expect(onExisting.status).toBe(403);
    expect(onExisting.body).toEqual(onUnknown.body);
    expect(onExisting.body.code).toBe("PARTICIPANT_SURFACE_DISABLED");
  });

  it("stores nothing while the surface is disabled", async () => {
    const account = await createParticipant();
    const api = await loginParticipant(app, account);
    const before = await sql(
      `SELECT (SELECT count(*)::int FROM clinical.assessment_attempt) AS attempts,
              (SELECT count(*)::int FROM clinical.assessment_response) AS responses,
              (SELECT count(*)::int FROM clinical.case_profile) AS profiles,
              (SELECT count(*)::int FROM clinical.subject_pathway) AS pathways,
              (SELECT count(*)::int FROM clinical.plan_item) AS plan_items`,
    );

    for (const operation of operations) await operation.call(api);

    expect(
      await sql(
        `SELECT (SELECT count(*)::int FROM clinical.assessment_attempt) AS attempts,
                (SELECT count(*)::int FROM clinical.assessment_response) AS responses,
                (SELECT count(*)::int FROM clinical.case_profile) AS profiles,
                (SELECT count(*)::int FROM clinical.subject_pathway) AS pathways,
                (SELECT count(*)::int FROM clinical.plan_item) AS plan_items`,
      ),
    ).toEqual(before);
  });

  it("refuses a staff account with 403 PARTICIPANT_SURFACE_DISABLED first, before PARTICIPANT_ONLY", async () => {
    // Even a staff account with a fully accepted consent set must get the surface refusal —
    // the surface check precedes the staff-refusal, exactly like the contract orders it.
    const admin = await createParticipant({ email: "admin@example.invalid" });
    await grantRole(admin.accountId, "admin", ["invite.manage"]);
    const api = await loginParticipant(app, admin);
    const current = await api.get("/api/consents/current");
    for (const consent of current.body as { consentKey: string; textVersion: string }[]) {
      await api.post("/api/consents", {
        consentKey: consent.consentKey,
        textVersion: consent.textVersion,
        accepted: true,
      });
    }

    for (const operation of operations) {
      const res = await operation.call(api);
      expect(res.status, operation.name).toBe(403);
      expect(res.body, operation.name).toMatchObject({
        code: "PARTICIPANT_SURFACE_DISABLED",
      });
    }
  });

  it("keeps the `user` role uninvitable, for the owner as well as for an admin", async () => {
    // An owner is CLI-created in production; here the grant rows are what authorize.
    const owner = await createParticipant({ email: "owner@example.invalid" });
    await grantRole(owner.accountId, "owner", [
      "role.grant.clinical",
      "invite.manage",
      "content.publish",
      "content.approve",
      "review.comment",
    ]);
    const ownerApi = await loginParticipant(app, owner);
    const ownerAttempt = await ownerApi.post("/api/admin/invites", {
      email: "user@example.invalid",
      role: "user",
    });
    expect(ownerAttempt.status).toBe(403);
    expect(ownerAttempt.body.code).toBe("PERMISSION_DENIED");
    // The roles the owner may still invite are unchanged.
    expect(
      (
        await ownerApi.post("/api/admin/invites", {
          email: "rev@example.invalid",
          role: "reviewer",
        })
      ).status,
    ).toBe(201);

    const admin = await createParticipant({ email: "admin@example.invalid" });
    await grantRole(admin.accountId, "admin", ["invite.manage", "content.publish"]);
    const adminApi = await loginParticipant(app, admin);
    // An admin owes its own consents before any protected route opens (AT-01 step 2).
    for (const consent of (await adminApi.get("/api/consents/current")).body as {
      consentKey: string;
      textVersion: string;
    }[]) {
      await adminApi.post("/api/consents", {
        consentKey: consent.consentKey,
        textVersion: consent.textVersion,
        accepted: true,
      });
    }
    expect(
      (await adminApi.post("/api/admin/invites", { email: "user2@example.invalid", role: "user" }))
        .status,
    ).toBe(403);
  });
});
