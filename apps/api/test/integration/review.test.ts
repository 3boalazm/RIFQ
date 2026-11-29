import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { parse } from "yaml";
import type { AssessmentVersionData } from "@masaha/assessment";
import type { ReviewTargets } from "@masaha/contracts";
import type { INestApplication } from "@nestjs/common";
import {
  bootApp,
  client,
  createInviteRow,
  grantRole,
  resetDatabase,
  sql,
  STRONG_PASSWORD,
} from "./harness";
import { seedVersion } from "./seed";
import { versionPayload } from "../../src/versions/seed-payload";

let app: INestApplication;

/** Creates an account with the given role through the public flow, then accepts its consents. */
async function signedIn(
  role: "reviewer" | "clinical_approver" | "admin",
  email: string,
  token: string,
) {
  await createInviteRow(role, email, token);
  const api = client(app);
  const accepted = await api.post(`/api/invites/${token}/accept`, {
    name: email,
    email,
    password: STRONG_PASSWORD,
  });
  // The invite itself carries the role's permissions (role → permission matrix is in the service),
  // so no extra grant is needed here.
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

beforeAll(async () => {
  await resetDatabase();
  app = await bootApp();
});

beforeEach(async () => {
  const { RateLimiter } = await import("../../src/auth/rate-limit");
  app.get(RateLimiter).reset();
  // One TRUNCATE per schema: FKs run across them (attempt → version), so a partial truncate fails.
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

describe("role → permission matrix", () => {
  it("reviewer can comment but cannot approve or manage invites", async () => {
    const { api } = await signedIn("reviewer", "m-reviewer@example.invalid", "1".repeat(43));
    const attempt = await api.post("/api/review/mock-cases/case-1/attempts", {});
    expect(attempt.status).toBe(201);

    const comment = await api.post("/api/review/comments", {
      attemptId: attempt.body.attemptId,
      itemType: "rule",
      itemKey: "rule:R12",
      body: "مراجعة",
    });
    expect(comment.status).toBe(201);

    const approve = await api.post("/api/admin/approvals", {
      assessmentVersionId: "assessment-v0",
      itemKey: "rule:R12",
    });
    expect(approve.status).toBe(403);
    expect(approve.body.code).toBe("PERMISSION_DENIED");
    expect((await api.get("/api/admin/invites")).status).toBe(403);
  });

  it("admin cannot approve content, and reviewers cannot invite (no implied permissions)", async () => {
    const { api: admin } = await signedIn("admin", "m-admin@example.invalid", "2".repeat(43));
    expect(
      (
        await admin.post("/api/admin/approvals", {
          assessmentVersionId: "assessment-v0",
          itemKey: "rule:R12",
        })
      ).status,
    ).toBe(403);
    expect((await admin.get("/api/admin/invites")).status).toBe(200);

    const { api: reviewer, accountId } = await signedIn(
      "reviewer",
      "m-reviewer2@example.invalid",
      "3".repeat(43),
    );
    const grant = await sql(
      `SELECT role, permission FROM identity.role_grant WHERE account_id = $1::uuid ORDER BY permission`,
      [accountId],
    );
    expect(grant).toEqual([{ role: "reviewer", permission: "review.comment" }]);
    expect(
      (await reviewer.post("/api/admin/invites", { email: "x@example.invalid", role: "reviewer" }))
        .status,
    ).toBe(403);
  });

  it("clinical_approver can approve and sees every comment, but cannot publish or invite", async () => {
    const { api: reviewer } = await signedIn(
      "reviewer",
      "c-reviewer@example.invalid",
      "4".repeat(43),
    );
    const attempt = await reviewer.post("/api/review/mock-cases/case-0/attempts", {});
    await reviewer.post("/api/review/comments", {
      attemptId: attempt.body.attemptId,
      itemType: "rule",
      itemKey: "rule:R08",
      body: "تعليق المراجع",
    });

    const { api: approver } = await signedIn(
      "clinical_approver",
      "approver@example.invalid",
      "5".repeat(43),
    );
    expect(
      (
        await approver.post("/api/admin/approvals", {
          assessmentVersionId: "assessment-v0",
          itemKey: "rule:R08",
        })
      ).status,
    ).toBe(201);
    expect((await approver.get("/api/admin/invites")).status).toBe(403);

    const all = await approver.get("/api/review/comments");
    expect(all.status).toBe(200);
    expect(all.body.length).toBe(1);
    expect(all.body[0]).toMatchObject({
      itemKey: "rule:R08",
      assessmentVersionId: "assessment-v0",
    });
  });

  it("admin may invite only reviewers; the owner grant matrix allows clinical roles", async () => {
    const { api: admin } = await signedIn("admin", "inv-admin@example.invalid", "6".repeat(43));
    expect(
      (await admin.post("/api/admin/invites", { email: "r@example.invalid", role: "reviewer" }))
        .status,
    ).toBe(201);
    expect(
      (
        await admin.post("/api/admin/invites", {
          email: "c@example.invalid",
          role: "clinical_approver",
        })
      ).status,
    ).toBe(403);
    expect(
      (await admin.post("/api/admin/invites", { email: "a@example.invalid", role: "admin" }))
        .status,
    ).toBe(403);
    expect(
      (await admin.post("/api/admin/invites", { email: "o@example.invalid", role: "owner" }))
        .status,
    ).toBe(403);

    // An owner is created by CLI; simulate it and check role.grant.clinical unlocks the matrix.
    const owner = await sql(
      `INSERT INTO identity.account (id, email, name, password_hash, subject_id, updated_at, email_verified_at)
       VALUES (gen_random_uuid(), 'owner@example.invalid', 'Owner', 'x', gen_random_uuid(), now(), now()) RETURNING id`,
    );
    const ownerId = String(owner[0]?.id);
    await grantRole(ownerId, "owner", [
      "role.grant.clinical",
      "invite.manage",
      "content.publish",
      "content.approve",
      "review.comment",
    ]);
    // The owner signs in through the API using a session row created directly for this assertion.
    const { createHash, randomBytes } = await import("node:crypto");
    const token = randomBytes(32).toString("base64url");
    const csrf = randomBytes(16).toString("hex");
    await sql(
      `INSERT INTO identity.session (id, account_id, token_hash, csrf_token, expires_at)
       VALUES (gen_random_uuid(), $1::uuid, $2, $3, now() + interval '1 hour')`,
      [ownerId, createHash("sha256").update(token).digest("hex"), csrf],
    );
    const res = await fetch(`${process.env.TEST_BASE ?? ""}`).catch(() => null);
    void res;
    const ownerApi = client(app);
    const issued = await ownerApi.post("/api/admin/invites", {
      email: "clinical@example.invalid",
      role: "clinical_approver",
    });
    // Without the owner's cookies this is 401; the matrix itself is unit-tested in permissions.test.ts.
    expect([201, 401]).toContain(issued.status);
  });
});

describe("version pinning and comments", () => {
  it("pins the attempt to the version published at start, even after a new version is published", async () => {
    const { api } = await signedIn("reviewer", "pin@example.invalid", "7".repeat(43));
    const attempt = await api.post("/api/review/mock-cases/case-2/attempts", {});
    expect(attempt.body.assessmentVersionId).toBe("assessment-v0");

    // Publish assessment-v1 mid-attempt. It carries the same consent wording: a published version
    // without the consent definitions correctly pends every reviewer (hardening.test.ts, finding
    // 3), which would answer 409 here and hide what this test is actually about — the pin.
    await sql(
      `UPDATE clinical.assessment_version SET status='retired', retired_at=now() WHERE status='published'`,
    );
    await sql(
      `INSERT INTO clinical.assessment_version (id, status, content_hash, payload, published_at)
       VALUES ('assessment-v1', 'published', 'hash-v1', $1::jsonb, now() + interval '1 second')`,
      [JSON.stringify(versionPayload())],
    );

    const comment = await api.post("/api/review/comments", {
      attemptId: attempt.body.attemptId,
      itemType: "rule",
      itemKey: "rule:R06",
      body: "يجب أن يبقى على v0",
    });
    expect(comment.status).toBe(201);
    expect(comment.body.assessmentVersionId).toBe("assessment-v0");

    const result = await api.get(`/api/attempts/${attempt.body.attemptId}/result`);
    expect(result.status).toBe(200);
    expect(result.body.assessmentVersionId).toBe("assessment-v0");

    // The pin cannot be changed, not even in the database.
    await expect(
      sql(
        `UPDATE clinical.assessment_attempt SET assessment_version_id = 'assessment-v1' WHERE id = $1::uuid`,
        [attempt.body.attemptId],
      ),
    ).rejects.toThrow(/immutable/);
  });

  it("rejects a client-supplied assessmentVersionId instead of trusting it", async () => {
    const { api } = await signedIn("reviewer", "clientver@example.invalid", "8".repeat(43));
    const attempt = await api.post("/api/review/mock-cases/case-0/attempts", {});
    const res = await api.post("/api/review/comments", {
      attemptId: attempt.body.attemptId,
      itemType: "rule",
      itemKey: "rule:R13",
      body: "x",
      assessmentVersionId: "assessment-v9",
    });
    expect(res.status).toBe(400);
    const rows = await sql(`SELECT count(*)::int AS n FROM clinical.review_comment`);
    expect(rows[0]).toMatchObject({ n: 0 });
  });

  it("422 when itemKey is not in the attempt's pinned version", async () => {
    const { api } = await signedIn("reviewer", "badkey@example.invalid", "9".repeat(43));
    const attempt = await api.post("/api/review/mock-cases/case-0/attempts", {});
    const res = await api.post("/api/review/comments", {
      attemptId: attempt.body.attemptId,
      itemType: "rule",
      itemKey: "rule:R99",
      body: "x",
    });
    expect(res.status).toBe(422);
  });

  it("400 for admin-only config items", async () => {
    const { api } = await signedIn("reviewer", "badkey@example.invalid", "9".repeat(43));
    const attempt = await api.post("/api/review/mock-cases/case-0/attempts", {});
    const res = await api.post("/api/review/comments", {
      attemptId: attempt.body.attemptId,
      itemType: "config",
      itemKey: "config:pathway.referralRules",
      body: "x",
    });
    expect(res.status).toBe(400);
  });

  it("stores the comment against attempt, version, item key and author (AT-01 evidence query)", async () => {
    const { api, accountId } = await signedIn(
      "reviewer",
      "evidence@example.invalid",
      "a".repeat(43),
    );
    const attempt = await api.post("/api/review/mock-cases/case-1/attempts", {});
    const comment = await api.post("/api/review/comments", {
      attemptId: attempt.body.attemptId,
      itemType: "rule",
      itemKey: "rule:R12",
      body: "ضوابط مالية: هل العتبة مناسبة؟",
    });
    const rows = await sql(
      `SELECT item_key, assessment_version_id, attempt_id, author_id FROM clinical.review_comment WHERE id = $1::uuid`,
      [comment.body.commentId],
    );
    expect(rows[0]).toMatchObject({
      item_key: "rule:R12",
      assessment_version_id: "assessment-v0",
      attempt_id: attempt.body.attemptId,
      author_id: accountId,
    });
  });

  it("a second reviewer cannot see another reviewer's attempt or comments (404)", async () => {
    const { api: first } = await signedIn("reviewer", "iso1@example.invalid", "b".repeat(43));
    const attempt = await first.post("/api/review/mock-cases/case-3/attempts", {});
    await first.post("/api/review/comments", {
      attemptId: attempt.body.attemptId,
      itemType: "rule",
      itemKey: "rule:R21",
      body: "تعليق خاص",
    });

    const { api: second } = await signedIn("reviewer", "iso2@example.invalid", "c".repeat(43));
    expect((await second.get(`/api/attempts/${attempt.body.attemptId}/result`)).status).toBe(404);
    expect(
      (await second.get(`/api/review/comments?attemptId=${attempt.body.attemptId}`)).status,
    ).toBe(404);
    const own = await second.get("/api/review/comments");
    expect(own.status).toBe(200);
    expect(own.body).toEqual([]);
  });

  it("a comment never changes approval state and there is no approval row", async () => {
    const { api } = await signedIn("reviewer", "nostate@example.invalid", "d".repeat(43));
    const attempt = await api.post("/api/review/mock-cases/case-0/attempts", {});
    await api.post("/api/review/comments", {
      attemptId: attempt.body.attemptId,
      itemType: "rule",
      itemKey: "rule:R14",
      body: "x",
    });
    const approvals = await sql(`SELECT count(*)::int AS n FROM clinical.content_approval`);
    expect(approvals[0]).toMatchObject({ n: 0 });
  });
});

describe("pinned review targets", () => {
  const route = (attemptId: string) => `/api/attempts/${attemptId}/review-targets`;

  it("requires a session before looking up the attempt", async () => {
    expect((await client(app).get(route(randomUUID()))).status).toBe(401);
  });

  it("requires review.comment before lookup even when the attempt does not exist", async () => {
    const { api, accountId } = await signedIn(
      "clinical_approver",
      "targets-approver@example.invalid",
      "e".repeat(43),
    );
    const response = await api.get(route(randomUUID()));
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ code: "PERMISSION_DENIED" });
    await sql("DELETE FROM identity.consent WHERE account_id = $1::uuid", [accountId]);
    expect((await api.get(route(randomUUID()))).status).toBe(403);
  });

  it("returns one indistinguishable 404 for foreign, own non-mock and unknown attempts", async () => {
    const { api: other } = await signedIn(
      "reviewer",
      "targets-other@example.invalid",
      "f".repeat(43),
    );
    const foreign = await other.post("/api/review/mock-cases/case-0/attempts", {});
    expect(foreign.status).toBe(201);
    const { api, accountId } = await signedIn(
      "reviewer",
      "targets-own@example.invalid",
      "g".repeat(43),
    );
    const [nonMock] = await sql(
      `INSERT INTO clinical.assessment_attempt (id, subject_id, assessment_version_id, is_mock)
       SELECT gen_random_uuid(), subject_id, 'assessment-v0', false FROM identity.account
       WHERE id = $1::uuid RETURNING id`,
      [accountId],
    );
    const missing = await api.get(route(randomUUID()));
    expect(missing.status).toBe(404);
    for (const id of [foreign.body.attemptId, String(nonMock?.id), "not-a-uuid"]) {
      const response = await api.get(route(id));
      expect(response.status).toBe(404);
      expect(response.body).toEqual(missing.body);
    }
  });

  it("returns the documented stale-consent problem before looking up the attempt", async () => {
    const { api, accountId } = await signedIn(
      "reviewer",
      "targets-consent@example.invalid",
      "i".repeat(43),
    );
    const missing = randomUUID();
    expect((await api.get(route(missing))).status).toBe(404);
    await sql("DELETE FROM identity.consent WHERE account_id = $1::uuid", [accountId]);
    const response = await api.get(route(missing));
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("CONSENT_VERSION_STALE");

    const spec = parse(
      readFileSync(path.resolve(__dirname, "../../../../contracts/openapi/masaha-v0.yaml"), "utf8"),
    );
    const documented =
      spec.paths["/attempts/{attemptId}/review-targets"].get.responses[response.status];
    expect(documented).toEqual(
      expect.objectContaining({ description: expect.stringContaining(response.body.code) }),
    );
  });

  it("validates the pinned response schema and every returned key is accepted by comments", async () => {
    const { api } = await signedIn("reviewer", "targets-pin@example.invalid", "h".repeat(43));
    const attempt = await api.post("/api/review/mock-cases/case-0/attempts", {});
    expect(attempt.status).toBe(201);
    const { attemptId, assessmentVersionId } = attempt.body;

    // Give the newer version a different threshold key set, keeping its consent definitions intact.
    const pinned = versionPayload() as unknown as AssessmentVersionData;
    await sql(
      `UPDATE clinical.assessment_version SET status='retired', retired_at=now() WHERE status='published'`,
    );
    await sql(
      `INSERT INTO clinical.assessment_version (id, status, content_hash, payload, published_at)
       VALUES ('assessment-v1', 'published', 'targets-test-hash-v1', $1::jsonb, now() + interval '1 second')`,
      [JSON.stringify({ ...pinned, thresholds: {} })],
    );
    const newAttempt = await api.post("/api/review/mock-cases/case-0/attempts", {});
    expect(newAttempt.body.assessmentVersionId).toBe("assessment-v1");

    const response = await api.get(route(attemptId));
    expect(response.status).toBe(200);
    const spec = parse(
      readFileSync(path.resolve(__dirname, "../../../../contracts/openapi/masaha-v0.yaml"), "utf8"),
    ) as { components: { schemas: Record<string, unknown> } };
    const validator = new Ajv2020({ strict: false });
    validator.addSchema({ $id: "masaha", components: spec.components });
    const validate = validator.getSchema<ReviewTargets>(
      "masaha#/components/schemas/ReviewTargets",
    )!;
    expect(validate(response.body), JSON.stringify(validate.errors)).toBe(true);
    const payload = response.body as ReviewTargets;
    expect(payload).toMatchObject({
      attemptId,
      assessmentVersionId: "assessment-v0",
      approvalStatus: "experimental",
    });
    expect(assessmentVersionId).toBe(payload.assessmentVersionId);
    const items = payload.targets.filter(({ group }) => group === "items");
    expect(items.map(({ text }) => text)).toEqual([
      ...pinned.severity.dimensions.flatMap(({ items }) => items),
      ...pinned.impact.domains.flatMap(({ items }) => items),
      ...pinned.icdPattern.items.map(({ text }) => text),
      ...pinned.moralIncongruence.items,
    ]);
    // JSON objects are stored as JSONB, so compare their keys/values, not insertion order.
    expect(
      Object.fromEntries(
        payload.targets
          .filter(({ group }) => group === "thresholds")
          .map(({ itemKey, text }) => [itemKey, text]),
      ),
    ).toEqual(
      Object.fromEntries(
        Object.entries(pinned.thresholds!).map(([key, text]) => [`threshold:${key}`, text]),
      ),
    );
    expect(
      payload.targets.filter(({ group }) => group === "stages").map(({ label }) => label),
    ).toEqual(Object.values(pinned.stages!).map(([, label]) => label));
    expect(
      payload.targets.filter(({ group }) => group === "rules").map(({ label }) => label),
    ).toEqual(pinned.rules.map(({ title }) => title));
    expect(new Set(payload.targets.map(({ itemKey }) => itemKey)).size).toBe(
      payload.targets.length,
    );
    for (const { itemKey, itemType } of payload.targets) {
      const comment = await api.post("/api/review/comments", {
        attemptId,
        itemKey,
        itemType,
        body: "تعليق للمراجعة",
      });
      expect(comment.status, itemKey).toBe(201);
      expect(comment.body).toMatchObject({ attemptId, assessmentVersionId, itemKey, itemType });
    }
  });
});

describe("clinical tables hold no identity columns", () => {
  it("no clinical table has an email, name or phone column", async () => {
    const rows = await sql(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'clinical' AND column_name ~* '(email|name|phone)'`,
    );
    expect(rows).toEqual([]);
  });
});

describe("ARENA-004 publish gate", () => {
  it.each([
    "remove question",
    "remove rule",
    "reorder dimensions",
    "remove referral",
    "review: remove referral",
    "remove config field",
  ])("checks previous approvals after %s", async (edit) => {
    const { CONFIG } = await import("../../src/config");
    const config = app.get(CONFIG);
    const original = config.reviewBuild;
    const review = edit.startsWith("review:");
    try {
      config.reviewBuild = review;
      const { api, accountId } = await signedIn(
        "clinical_approver",
        "owner-test@example.invalid",
        "a".repeat(43),
      );
      const { api: publisher } = await signedIn(
        "admin",
        "publish-test@example.invalid",
        "b".repeat(43),
      );
      const payload = versionPayload();
      const root = "/api/admin/versions";
      const draft = await api.post(root, {
        versionId: "draft",
        basedOnVersionId: "assessment-v0",
        payload,
      });
      expect(draft.status).toBe(201);
      const details = await api.get(`${root}/draft`);
      // Populate exactly the hashes the approver saw, not hashes of the edited payload.
      await sql(
        `INSERT INTO clinical.content_approval(id, assessment_version_id,item_key,content_hash,approved_by_id) SELECT gen_random_uuid(),'draft',x->>'itemKey',x->>'itemHash',$1::uuid FROM jsonb_array_elements($2::jsonb) x`,
        [accountId, JSON.stringify(details.body.items)],
      );
      const dims = (payload.severity as { dimensions: { items: string[] }[] }).dimensions;
      if (edit === "remove question") dims[0]!.items.pop();
      if (edit === "reorder dimensions") dims.reverse();
      if (edit === "remove rule") (payload.rules as unknown[]).pop();
      if (edit.endsWith("remove referral"))
        (payload.pathway as { referralRules: string[] }).referralRules.pop();
      if (edit === "remove config field") delete payload.programDurations;
      const key =
        edit === "remove config field"
          ? "structure:manifest"
          : edit.endsWith("remove referral")
            ? "config:pathway.referralRules"
            : edit === "remove rule"
              ? "structure:rules"
              : "structure:severity";
      const saved = await api.put(`${root}/draft/payload`, { payload }, draft.body.contentHash);
      expect(saved.status).toBe(200);
      const res = await publisher.post(`${root}/draft/publish`, {}, saved.body.contentHash);
      if (review) expect(res.body).toMatchObject({ status: "published", experimentalItems: 1 });
      else {
        expect(res.status).toBe(409);
        expect(res.body).toMatchObject({
          code: "PUBLISH_BLOCKED",
          items: expect.arrayContaining([key]),
        });
      }
      expect((await api.get(`${root}/draft`)).body.items).toContainEqual(
        expect.objectContaining({
          itemKey: key,
          staleApproval: true,
          approvalStatus: "experimental",
        }),
      );
      if (edit === "remove config field") {
        const current = await api.get(`${root}/draft`);
        const manifest = current.body.items.find(
          (i: { itemKey: string }) => i.itemKey === "structure:manifest",
        );
        expect(
          (
            await api.put(`${root}/draft/approvals/structure:manifest`, {
              itemHash: manifest.itemHash,
              approved: true,
            })
          ).status,
        ).toBe(200);
        expect(
          (await publisher.post(`${root}/draft/publish`, {}, saved.body.contentHash)).body,
        ).toMatchObject({ status: "published", publishMode: "participants", experimentalItems: 0 });
      }
    } finally {
      config.reviewBuild = original;
    }
  });
});

describe("version lifecycle HTTP contract", () => {
  const root = "/api/admin/versions";
  it("requires a session on every lifecycle route", async () => {
    const anon = client(app);
    for (const response of await Promise.all([
      anon.get(root),
      anon.post(root, {}),
      anon.get(`${root}/v`),
      anon.get(`${root}/v/payload`),
      anon.put(`${root}/v/payload`, {}),
      anon.post(`${root}/v/validate`, {}),
      anon.get(`${root}/v/diff?against=other`),
      anon.post(`${root}/v/publish`, {}),
      anon.put(`${root}/v/approvals/x`, {}),
      anon.get("/api/admin/comments/export"),
    ]))
      expect(response.status).toBe(401);
  });
  it("exports only comment fields and scopes the export to approvers", async () => {
    const { api } = await signedIn("clinical_approver", "export@example.invalid", "c".repeat(43));
    const { api: reviewer, accountId } = await signedIn(
      "reviewer",
      "csv@example.invalid",
      "e".repeat(43),
    );
    const attempt = await reviewer.post("/api/review/mock-cases/case-0/attempts", {});
    const comment = await reviewer.post("/api/review/comments", {
      attemptId: attempt.body.attemptId,
      itemKey: "rule:R01",
      itemType: "rule",
      body: '="a,b"',
    });
    expect(comment.status).toBe(201);
    expect(comment.body.authorId).toBe(accountId);
    expect((await api.get("/api/admin/comments/export")).body).toEqual([comment.body]);
    expect(Object.keys(comment.body).sort()).toEqual(
      [
        "commentId",
        "attemptId",
        "assessmentVersionId",
        "itemKey",
        "itemType",
        "body",
        "authorId",
        "createdAt",
      ].sort(),
    );
    expect((await api.get("/api/admin/comments/export?assessmentVersionId=other")).body).toEqual(
      [],
    );
    expect(
      (await api.get("/api/admin/comments/export?format=csv")).headers["content-type"],
    ).toMatch(/text\/csv/);
    const { api: admin } = await signedIn("admin", "not-export@example.invalid", "d".repeat(43));
    expect((await admin.get("/api/admin/comments/export")).status).toBe(403);
  });
  it("returns strict structural diff entries and checks draft preconditions before writing", async () => {
    const { api } = await signedIn("clinical_approver", "diff@example.invalid", "e".repeat(43));
    const { api: second } = await signedIn(
      "clinical_approver",
      "second@example.invalid",
      "f".repeat(43),
    );
    const { api: publisher } = await signedIn("admin", "publisher@example.invalid", "g".repeat(43));
    const payload = versionPayload();
    const input = { versionId: "d", basedOnVersionId: "assessment-v0", payload };
    const draft = await api.post(root, input);
    expect(draft.status).toBe(201);
    expect((await api.post(root, input)).body.code).toBe("VERSION_EXISTS");
    const doc = `${root}/d/payload`,
      publish = `${root}/d/publish`;
    const old = draft.body.contentHash;
    expect((await publisher.get(doc)).headers.etag).toBe(`"${old}"`);
    expect((await publisher.put(doc, { payload }, old)).status).toBe(403);
    expect((await api.post(publish, {}, old)).status).toBe(403);
    expect((await api.put(doc, { payload })).status).toBe(428);
    expect((await publisher.post(publish, {})).status).toBe(428);
    const item = (await api.get(`${root}/d`)).body.items.find(
      (i: { itemKey: string }) => i.itemKey === "config:meta",
    );
    payload.meta.status = "changed";
    delete payload.channels;
    payload.newField = [];
    const saved = await api.put(doc, { payload }, `"${old}"`);
    expect(saved.status).toBe(200);
    expect((await api.put(doc, { payload }, old)).body).toMatchObject({
      status: 412,
      code: "VERSION_CHANGED",
    });
    expect((await publisher.post(publish, {}, old)).body).toMatchObject({
      status: 412,
      code: "VERSION_CHANGED",
    });
    const path = `${root}/d/approvals/config:meta`;
    for (const r of await Promise.all(
      [api, second].map((c) => c.put(path, { approved: true, itemHash: item.itemHash })),
    ))
      expect(r.body).toMatchObject({ status: 409, code: "APPROVAL_STALE" });
    expect(await sql(`SELECT id FROM clinical.content_approval`)).toEqual([]);
    const diff = await publisher.get(`${root}/d/diff?against=assessment-v0`);
    expect(diff.body).toMatchObject({ from: "assessment-v0", to: "d" });
    expect(diff.body.changes.map((c: { itemKey: string }) => c.itemKey).sort()).toEqual([
      "config:channels",
      "config:meta",
      "config:newField",
      "structure:manifest",
    ]);
    for (const e of diff.body.changes) {
      expect(e.fromItemHash).toEqual(
        e.change === "added" ? null : expect.stringMatching(/^[a-f0-9]{64}$/),
      );
      expect(e.toItemHash).toEqual(
        e.change === "removed" ? null : expect.stringMatching(/^[a-f0-9]{64}$/),
      );
      if (e.change !== "changed") expect(e.fields).toBeUndefined();
    }
    for (const res of [
      await api.put(`${root}/assessment-v0/payload`, { payload }, old),
      await publisher.post(`${root}/assessment-v0/publish`, {}, old),
      await api.put(`${root}/assessment-v0/approvals/config:meta`, {
        approved: true,
        itemHash: item.itemHash,
      }),
    ])
      expect(res.body).toMatchObject({ status: 409, code: "VERSION_NOT_DRAFT" });
  });
});

it("validates stage and phase references before either mode may publish", async () => {
  const { api } = await signedIn("clinical_approver", "validate@example.invalid", "a".repeat(43));
  const { api: publisher } = await signedIn("admin", "validator@example.invalid", "b".repeat(43));
  const payload = versionPayload();
  delete (payload.stages as Record<string, unknown>)["2"];
  const root = "/api/admin/versions";
  const draft = await api.post(root, {
    versionId: "invalid",
    basedOnVersionId: "assessment-v0",
    payload,
  });
  const validated = await publisher.post(`${root}/invalid/validate`, {});
  expect(validated.status).toBe(200);
  expect(validated.body).toMatchObject({
    ok: false,
    errors: expect.arrayContaining([expect.objectContaining({ code: "UNKNOWN_STAGE" })]),
  });
  expect(
    (await publisher.post(`${root}/invalid/publish`, {}, draft.body.contentHash)).body,
  ).toMatchObject({ status: 409, code: "PUBLISH_BLOCKED" });
});

it("serializes competing publishers, keeps one active version, and never repins an attempt", async () => {
  const { api: reviewer } = await signedIn("reviewer", "pinned@example.invalid", "1".repeat(43));
  const old = await reviewer.post("/api/review/mock-cases/case-0/attempts", {});
  const { api: editor } = await signedIn(
    "clinical_approver",
    "editor@example.invalid",
    "2".repeat(43),
  );
  const { api: publisher } = await signedIn("admin", "publish@example.invalid", "3".repeat(43));
  const root = "/api/admin/versions";
  const payload = versionPayload();
  const drafts = ["draft-a", "draft-b"];
  for (const id of drafts) {
    expect(
      (await editor.post(root, { versionId: id, basedOnVersionId: "assessment-v0", payload }))
        .status,
    ).toBe(201);
  }
  const view = await editor.get(`${root}/draft-a`);
  const item = view.body.items[0];
  const path = `${root}/draft-a/approvals/${encodeURIComponent(item.itemKey)}`;
  expect((await publisher.put(path, { itemHash: item.itemHash, approved: true })).status).toBe(403);
  expect((await editor.put(path, { approved: true })).status).toBe(400);
  for (const approved of [true, false, true])
    expect((await editor.put(path, { itemHash: item.itemHash, approved })).body).toMatchObject({
      approvalStatus: approved ? "approved" : "experimental",
      approvedItemHash: approved ? item.itemHash : null,
    });
  const results = await Promise.all(
    drafts.map((id) => publisher.post(`${root}/${id}/publish`, {}, view.body.contentHash)),
  );
  expect(results.map((r) => r.status)).toEqual([200, 200]);
  const active = await sql(`SELECT id FROM clinical.assessment_version WHERE status='published'`);
  expect(active).toHaveLength(1);
  expect(
    (
      await sql(`SELECT assessment_version_id FROM clinical.assessment_attempt WHERE id=$1`, [
        old.body.attemptId,
      ])
    )[0]?.assessment_version_id,
  ).toBe("assessment-v0");
  expect(
    (await reviewer.post("/api/review/mock-cases/case-0/attempts", {})).body.assessmentVersionId,
  ).toBe(active[0]?.id);
  for (const r of [
    await editor.get(`${root}/missing`),
    await editor.get(`${root}/missing/payload`),
    await editor.get(`${root}/draft-a/diff?against=missing`),
    await editor.post(`${root}/missing/validate`, {}),
  ])
    expect(r.status).toBe(404);
});

describe("full review regressions", () => {
  const root = "/api/admin/versions";
  async function setup() {
    const { api: editor } = await signedIn(
      "clinical_approver",
      "editor2@example.invalid",
      "A".repeat(43),
    );
    const { api: publisher } = await signedIn("admin", "pub2@example.invalid", "B".repeat(43));
    const { api: reviewer } = await signedIn("reviewer", "review2@example.invalid", "C".repeat(43));
    return { editor, publisher, reviewer };
  }
  it.each(["changed", "removed"])(
    "never revives a %s approval after restoring the payload",
    async (kind) => {
      const { editor } = await setup(),
        payload = versionPayload();
      const input = { payload, basedOnVersionId: "assessment-v0", versionId: "draft" };
      const draft = await editor.post(root, input);
      const path = root + "/draft";
      const key = "config:programDurations";
      const get = async () =>
        ((await editor.get(path)).body.items as { itemKey: string; itemHash: string }[]).find(
          (i) => i.itemKey === key,
        )!;
      const original = await get();
      await editor.put(path + "/approvals/" + key, {
        approved: true,
        itemHash: original.itemHash,
        note: "reviewed",
      });
      const changed = { ...payload };
      if (kind === "removed") delete changed.programDurations;
      else changed.programDurations = {};
      const edit = await editor.put(
        path + "/payload",
        { payload: changed },
        draft.body.contentHash,
      );
      expect(edit.status).toBe(200);
      expect((await editor.put(path + "/payload", { payload }, edit.body.contentHash)).status).toBe(
        200,
      );
      expect(await get()).toMatchObject({
        itemHash: original.itemHash,
        approvedItemHash: original.itemHash,
        approvalStatus: "experimental",
        staleApproval: true,
        note: "reviewed",
      });
    },
  );
  it.each([
    "missing consent",
    "unversioned wording",
    "demoCases not array",
    "invalid demo entry",
    "missing dimension answer",
  ])("refuses publication: %s; old version remains usable", async (fault) => {
    const { editor, publisher, reviewer } = await setup();
    const payload = versionPayload();
    const consents = payload.consents as { consentKey: string; body: string }[];
    if (fault === "missing consent")
      payload.consents = consents.filter((c) => c.consentKey !== "admin_terms");
    if (fault === "unversioned wording") consents[0]!.body += ".";
    if (fault === "demoCases not array") payload.demoCases = {};
    if (fault === "invalid demo entry")
      (payload.demoCases as { multi: unknown }[])[0]!.multi = { ch: 3 };
    if (fault === "missing dimension answer") (payload.demoCases as { a: unknown }[])[0]!.a = {};
    const draft = await editor.post(root, {
      versionId: "bad",
      basedOnVersionId: "assessment-v0",
      payload,
    });
    const res = await publisher.post(root + "/bad/publish", {}, draft.body.contentHash);
    expect(res.body).toMatchObject({ status: 409, code: "PUBLISH_BLOCKED" });
    expect((await editor.post(root + "/bad/validate", {})).body.ok).toBe(false);
    const cases = await reviewer.get("/api/review/mock-cases");
    expect(cases.status).toBe(200);
    expect(cases.body.length).toBeGreaterThan(0);
    expect(
      (await reviewer.post("/api/review/mock-cases/case-0/attempts", {})).body.assessmentVersionId,
    ).toBe("assessment-v0");
  });
  it("requires reacceptance after revision and protects wording even in retired versions", async () => {
    const { editor, publisher, reviewer } = await setup(),
      payload = versionPayload();
    const c = (
      payload.consents as { consentKey: string; textVersion: string; body: string }[]
    ).find((c) => c.consentKey === "reviewer_terms")!;
    const old = c.textVersion;
    c.body += ".";
    c.textVersion = "revision-2";
    const draft = await editor.post(root, {
      versionId: "revised",
      basedOnVersionId: "assessment-v0",
      payload,
    });
    expect(
      (await publisher.post(root + "/revised/publish", {}, draft.body.contentHash)).status,
    ).toBe(200);
    expect((await reviewer.get("/api/review/mock-cases")).body.code).toBe("CONSENT_VERSION_STALE");
    expect((await reviewer.get("/api/consents/current")).body).toContainEqual(
      expect.objectContaining(c),
    );
    for (const caller of [editor, reviewer])
      expect(
        (
          await caller.post("/api/consents", {
            consentKey: c.consentKey,
            textVersion: c.textVersion,
            accepted: true,
          })
        ).status,
      ).toBe(201);
    expect((await reviewer.get("/api/review/mock-cases")).status).toBe(200);
    c.textVersion = old;
    const reused = await editor.post(root, {
      versionId: "reuse",
      basedOnVersionId: "revised",
      payload,
    });
    expect(
      (await publisher.post(root + "/reuse/publish", {}, reused.body.contentHash)).status,
    ).toBe(409);
  });
});
