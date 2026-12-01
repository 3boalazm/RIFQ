import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { parse } from "yaml";

/**
 * Validates real payloads against the contract's JSON Schemas (OpenAPI 3.1 = JSON Schema 2020-12),
 * so shape rules are enforced by the schema itself, not only described in prose.
 */
const spec = parse(
  readFileSync(
    path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
    "utf8",
  ),
) as { components: { schemas: Record<string, unknown> } };

const ajv = new Ajv2020({ strict: false, discriminator: false });
ajv.addSchema({ $id: "masaha", components: spec.components });
const validator = (name: string) => ajv.getSchema(`masaha#/components/schemas/${name}`)!;

const base = { itemKey: "k", itemType: "item", section: "single", text: "سؤال", required: true };

describe("AttemptItem requires what each kind needs", () => {
  const valid = validator("AttemptItem");
  it.each([
    ["scale with scale", { ...base, kind: "scale", scale: { min: 1, max: 7 } }, true],
    [
      "single with options",
      { ...base, kind: "single", options: [{ value: "a", label: "أ" }] },
      true,
    ],
    ["multi with options", { ...base, kind: "multi", options: [{ value: "a", label: "أ" }] }, true],
    ["single without options", { ...base, kind: "single" }, false],
    ["single with an empty options list", { ...base, kind: "single", options: [] }, false],
    [
      "single with a scale",
      { ...base, kind: "single", scale: { min: 1, max: 7 }, options: [{ value: "a", label: "أ" }] },
      false,
    ],
    ["scale without scale metadata", { ...base, kind: "scale" }, false],
    [
      "scale with options",
      { ...base, kind: "scale", scale: { min: 1, max: 7 }, options: [{ value: "a", label: "أ" }] },
      false,
    ],
    ["unknown kind", { ...base, kind: "free-text" }, false],
  ])("%s", (_label, item, ok) => {
    expect(valid(item)).toBe(ok);
  });
});

describe("item-list problems must name the items", () => {
  const problem = { type: "about:blank", title: "t", status: 409 };
  it("ATTEMPT_INCOMPLETE requires a non-empty items list and its own code", () => {
    const valid = validator("AttemptIncompleteProblem");
    expect(valid({ ...problem, code: "ATTEMPT_INCOMPLETE", items: ["icd.i2"] })).toBe(true);
    expect(valid({ ...problem, code: "ATTEMPT_INCOMPLETE" })).toBe(false);
    expect(valid({ ...problem, code: "ATTEMPT_INCOMPLETE", items: [] })).toBe(false);
    expect(valid({ ...problem, code: "ANSWER_REJECTED", items: ["icd.i2"] })).toBe(false);
  });
  it("ANSWER_REJECTED (422) requires the rejected keys", () => {
    const valid = validator("AnswerRejectedProblem");
    expect(valid({ ...problem, status: 422, code: "ANSWER_REJECTED", items: ["x"] })).toBe(true);
    expect(valid({ ...problem, status: 422, code: "ANSWER_REJECTED" })).toBe(false);
  });
});

describe("ParticipantResult in referral", () => {
  const valid = validator("ParticipantResult");
  const referred = {
    attemptId: "a",
    assessmentVersionId: "assessment-v0",
    pathwayState: "REFERRAL_ACTIVE",
    plan: null,
    referral: { ruleIds: ["R03"], texts: ["…"], urgent: false },
    approvalStatus: "experimental",
  };
  it("accepts plan null with the referral", () => expect(valid(referred)).toBe(true));
  it("rejects a plan", () => expect(valid({ ...referred, plan: [] })).toBe(false));
  it("rejects rawMatchedRules", () =>
    expect(valid({ ...referred, rawMatchedRules: [] })).toBe(false));
});

describe("ReviewTargets ties key, type and group together (PR #13)", () => {
  const target = validator("ReviewTarget");
  const targets = validator("ReviewTargets");
  it.each([
    [
      "item with verbatim text",
      {
        itemKey: "item:severity.loc.q1",
        itemType: "item",
        group: "items",
        section: "severity.loc",
        label: "loc",
        text: "نص",
      },
      true,
    ],
    [
      "threshold",
      {
        itemKey: "threshold:redScore",
        itemType: "threshold",
        group: "thresholds",
        label: "redScore",
        text: "4",
      },
      true,
    ],
    ["stage", { itemKey: "stage:2", itemType: "stage", group: "stages", label: "المرحلة 2" }, true],
    ["rule", { itemKey: "rule:R12", itemType: "rule", group: "rules", label: "R12" }, true],
    [
      "rule id with three digits (membership is the server's check)",
      { itemKey: "rule:R100", itemType: "rule", group: "rules", label: "R100" },
      true,
    ],
    [
      "rule id with a dot (any non-empty suffix; membership is the server's check)",
      { itemKey: "rule:R.12", itemType: "rule", group: "rules", label: "R.12" },
      true,
    ],
    [
      "empty rule suffix",
      { itemKey: "rule:", itemType: "rule", group: "rules", label: "x" },
      false,
    ],
    ["missing itemKey", { itemType: "stage", group: "stages", label: "x" }, false],
    [
      "rule key typed as threshold",
      { itemKey: "rule:R12", itemType: "threshold", group: "items", label: "R12" },
      false,
    ],
    [
      "rule key in the items group",
      { itemKey: "rule:R12", itemType: "rule", group: "items", label: "R12" },
      false,
    ],
    [
      "item without its text",
      {
        itemKey: "item:severity.loc.q1",
        itemType: "item",
        group: "items",
        section: "severity.loc",
        label: "loc",
      },
      false,
    ],
    [
      "threshold key on a stage",
      { itemKey: "threshold:redScore", itemType: "stage", group: "stages", label: "x" },
      false,
    ],
    [
      "extra field",
      { itemKey: "stage:2", itemType: "stage", group: "stages", label: "x", approved: true },
      false,
    ],
  ])("%s", (_label, value, ok) => {
    expect(target(value)).toBe(ok);
  });
  it("never discloses approval state: approvalStatus is fixed to experimental", () => {
    const body = { attemptId: "a", assessmentVersionId: "assessment-v0", targets: [] };
    expect(targets({ ...body, approvalStatus: "experimental" })).toBe(true);
    expect(targets({ ...body, approvalStatus: "approved" })).toBe(false);
  });
});

describe("VersionDiff entries carry both sides' hashes (ARENA-004 question)", () => {
  const diff = validator("VersionDiff");
  const base = { from: "assessment-v0", to: "assessment-v1" };
  const entry = (e: Record<string, unknown>) => ({ ...base, changes: [e] });
  it.each([
    [
      "changed",
      {
        itemKey: "rule:R12",
        itemType: "rule",
        change: "changed",
        fromItemHash: "a",
        toItemHash: "b",
        fields: ["logic"],
      },
      true,
    ],
    [
      "added: from is null",
      {
        itemKey: "rule:R22",
        itemType: "rule",
        change: "added",
        fromItemHash: null,
        toItemHash: "b",
      },
      true,
    ],
    [
      "removed: to is null",
      {
        itemKey: "rule:R21",
        itemType: "rule",
        change: "removed",
        fromItemHash: "a",
        toItemHash: null,
      },
      true,
    ],
    [
      "structure change",
      {
        itemKey: "structure:rules",
        itemType: "structure",
        change: "changed",
        fromItemHash: "a",
        toItemHash: "b",
      },
      true,
    ],
    [
      "added with a from hash",
      {
        itemKey: "rule:R22",
        itemType: "rule",
        change: "added",
        fromItemHash: "a",
        toItemHash: "b",
      },
      false,
    ],
    [
      "removed with a to hash",
      {
        itemKey: "rule:R21",
        itemType: "rule",
        change: "removed",
        fromItemHash: "a",
        toItemHash: "b",
      },
      false,
    ],
    [
      "changed with a null side",
      {
        itemKey: "rule:R12",
        itemType: "rule",
        change: "changed",
        fromItemHash: null,
        toItemHash: "b",
      },
      false,
    ],
    [
      "added with fields",
      {
        itemKey: "rule:R22",
        itemType: "rule",
        change: "added",
        fromItemHash: null,
        toItemHash: "b",
        fields: ["logic"],
      },
      false,
    ],
    [
      "removed with fields",
      {
        itemKey: "rule:R21",
        itemType: "rule",
        change: "removed",
        fromItemHash: "a",
        toItemHash: null,
        fields: ["logic"],
      },
      false,
    ],
    [
      "hash omitted",
      { itemKey: "rule:R12", itemType: "rule", change: "changed", toItemHash: "b" },
      false,
    ],
    [
      "extra field",
      {
        itemKey: "rule:R12",
        itemType: "rule",
        change: "changed",
        fromItemHash: "a",
        toItemHash: "b",
        approved: true,
      },
      false,
    ],
  ])("%s", (_l, e, ok) => {
    expect(diff(entry(e as Record<string, unknown>))).toBe(ok);
  });
});

describe("participant privacy notice gate (D35)", () => {
  const problem = { type: "about:blank", title: "t", status: 409 };
  const consent = { ...problem, code: "CONSENT_VERSION_STALE" };
  const closed = { ...problem, code: "ATTEMPT_CLOSED" };
  const anyOf = (...names: string[]) =>
    ajv.compile({ oneOf: names.map((name) => ({ $ref: `masaha#/components/schemas/${name}` })) });

  it("ConsentRequiredProblem requires its own code", () => {
    const valid = validator("ConsentRequiredProblem");
    expect(valid(consent)).toBe(true);
    expect(valid(problem)).toBe(false);
    expect(valid({ ...problem, code: "ATTEMPT_SUBMITTED" })).toBe(false);
  });

  it.each([
    [
      "save",
      ["AttemptSubmittedProblem", "AttemptClosedProblem", "ConsentRequiredProblem"],
      [{ ...problem, code: "ATTEMPT_SUBMITTED" }, closed, consent],
    ],
    [
      "submit",
      ["AttemptIncompleteProblem", "AttemptClosedProblem", "ConsentRequiredProblem"],
      [{ ...problem, code: "ATTEMPT_INCOMPLETE", items: ["icd.i2"] }, closed, consent],
    ],
    [
      "reassessment",
      ["ReassessmentTooEarlyProblem", "ConsentRequiredProblem"],
      [{ ...problem, code: "REASSESSMENT_TOO_EARLY" }, consent],
    ],
  ])("%s 409: every live body matches exactly one branch, others none", (_op, names, bodies) => {
    const valid = anyOf(...(names as string[]));
    for (const body of bodies as object[]) expect(valid(body)).toBe(true);
    expect(valid(problem)).toBe(false);
    expect(valid({ ...problem, code: "PERMISSION_DENIED" })).toBe(false);
  });

  it("ATTEMPT_INCOMPLETE still needs its items inside the union", () => {
    const valid = anyOf(
      "AttemptIncompleteProblem",
      "AttemptClosedProblem",
      "ConsentRequiredProblem",
    );
    expect(valid({ ...problem, code: "ATTEMPT_INCOMPLETE" })).toBe(false);
  });

  const spec2 = parse(
    readFileSync(
      path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
      "utf8",
    ),
  ) as {
    paths: Record<
      string,
      Record<string, { operationId?: string; responses?: Record<string, unknown> }>
    >;
    components?: { responses?: Record<string, unknown> };
  };
  const participantOps = [
    "startSelfAssessment",
    "listSelfAssessmentAttempts",
    "listAttemptItems",
    "saveAttemptAnswers",
    "submitSelfAssessment",
    "getCurrentSelfAssessmentResult",
    "startReassessment",
    "getParticipantAudience",
    "getSelfAssessmentAttemptResult",
  ];
  const opById = (operationId: string) =>
    Object.values(spec2.paths)
      .flatMap((item) => Object.values(item))
      .find((candidate) => candidate.operationId === operationId);
  it.each(participantOps)("%s declares the consent 409 and the staff 403", (operationId) => {
    const op = opById(operationId);
    expect(op).toBeDefined();
    expect(JSON.stringify(op!.responses?.["409"])).toContain("ConsentRequired");
    // A $ref to a shared response (EmailGated, D37) is followed: the staff 403 must be in it.
    const forbidden = JSON.stringify(op!.responses?.["403"]);
    const shared = /#\/components\/responses\/(EmailGated)/.exec(forbidden)?.[1];
    const resolved = shared ? JSON.stringify(spec2.components?.responses?.[shared]) : forbidden;
    expect(resolved).toMatch(/PARTICIPANT_ONLY|ParticipantOnlyProblem/);
  });
});

describe("contract 0.8.0-draft: audience, result labels, per-attempt result", () => {
  const problem = { type: "about:blank", title: "t", status: 409 };
  const choice = (value: string, label: string) => ({ value, label });
  const audience = {
    assessmentVersionId: "assessment-v0",
    ageQuestion: "الفئة العمرية",
    sexQuestion: "الجنس",
    ageBands: [choice("25-34", "25 إلى 34")],
    sex: [choice("m", "ذكر"), choice("f", "أنثى")],
    under18: choice("under-18", "أقل من 18"),
  };

  it("ParticipantAudience requires labelled, non-empty gate choices and the under-18 choice", () => {
    const valid = validator("ParticipantAudience");
    expect(valid(audience)).toBe(true);
    expect(valid({ ...audience, ageBands: [] })).toBe(false);
    expect(valid({ ...audience, sex: [{ value: "m", label: "" }] })).toBe(false);
    expect(valid({ ...audience, sex: [{ value: "m" }] })).toBe(false);
    expect(valid({ ...audience, under18: choice("u18", "أقل من 18") })).toBe(false);
    expect(valid({ ...audience, extra: 1 })).toBe(false);
  });

  const selfGuided = {
    attemptId: "a",
    assessmentVersionId: "assessment-v0",
    stage: 2,
    scores: { mood: 18, total: 60 },
    labels: {
      stage: "استخدام خطِر",
      distressSource: "ضعف تنظيم الانفعال والسيطرة",
      scores: { mood: "تعديل المزاج والهروب" },
    },
    ladder: 2,
    distressSource: "dys",
    pathwayState: "SELF_GUIDED",
    matchedRules: [],
    plan: [],
    referral: null,
    approvalStatus: "experimental",
  };

  it("a self-guided result must carry version labels; the referral variant must not", () => {
    const valid = validator("ParticipantResult");
    expect(valid(selfGuided)).toBe(true);
    const { labels: _omit, ...noLabels } = selfGuided;
    expect(valid(noLabels)).toBe(false);
    expect(valid({ ...selfGuided, labels: { scores: {} } })).toBe(false);
    expect(valid({ ...selfGuided, labels: { ...selfGuided.labels, scores: { mood: "" } } })).toBe(
      false,
    );
    const referred = {
      attemptId: "a",
      assessmentVersionId: "assessment-v0",
      pathwayState: "REFERRAL_ACTIVE",
      plan: null,
      referral: { ruleIds: ["R03"], texts: ["…"], urgent: false },
      approvalStatus: "experimental",
    };
    expect(valid(referred)).toBe(true);
    expect(valid({ ...referred, labels: selfGuided.labels })).toBe(false);
  });

  it("per-attempt result 409: ATTEMPT_NOT_SUBMITTED vs consent, exactly one branch", () => {
    const valid = ajv.compile({
      oneOf: [
        { $ref: "masaha#/components/schemas/AttemptNotSubmittedProblem" },
        { $ref: "masaha#/components/schemas/ConsentRequiredProblem" },
      ],
    });
    expect(valid({ ...problem, code: "ATTEMPT_NOT_SUBMITTED" })).toBe(true);
    expect(valid({ ...problem, code: "CONSENT_VERSION_STALE" })).toBe(true);
    expect(valid(problem)).toBe(false);
    expect(valid({ ...problem, code: "ATTEMPT_CLOSED" })).toBe(false);
  });
});

describe("contract 0.8.0-draft: start bound to the audience, no-store (D36 review)", () => {
  const raw = parse(
    readFileSync(
      path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
      "utf8",
    ),
  ) as {
    paths: Record<
      string,
      Record<
        string,
        {
          operationId?: string;
          requestBody?: unknown;
          responses?: Record<string, { headers?: Record<string, unknown> }>;
        }
      >
    >;
    components: { headers: Record<string, { schema: unknown }> };
  };
  const ops = Object.values(raw.paths).flatMap((item) => Object.values(item));
  const op = (id: string) => ops.find((candidate) => candidate.operationId === id)!;
  const problem = { type: "about:blank", title: "t", status: 409 };

  it("start requires the audience's assessmentVersionId", () => {
    expect(JSON.stringify(op("startSelfAssessment").requestBody)).toContain(
      '"required":["assessmentVersionId","ageBand","sex"]',
    );
  });

  it("start 409 is exactly one of consent or AUDIENCE_STALE", () => {
    const valid = ajv.compile({
      oneOf: [
        { $ref: "masaha#/components/schemas/ConsentRequiredProblem" },
        { $ref: "masaha#/components/schemas/AudienceStaleProblem" },
      ],
    });
    expect(valid({ ...problem, code: "AUDIENCE_STALE" })).toBe(true);
    expect(valid({ ...problem, code: "CONSENT_VERSION_STALE" })).toBe(true);
    expect(valid(problem)).toBe(false);
    expect(JSON.stringify(op("startSelfAssessment").responses?.["409"])).toContain(
      "AudienceStaleProblem",
    );
  });

  it.each([
    "startSelfAssessment",
    "listSelfAssessmentAttempts",
    "listAttemptItems",
    "saveAttemptAnswers",
    "submitSelfAssessment",
    "getCurrentSelfAssessmentResult",
    "startReassessment",
    "getParticipantAudience",
    "getSelfAssessmentAttemptResult",
  ])("%s declares Cache-Control: no-store on its success response", (operationId) => {
    const responses = op(operationId).responses ?? {};
    const success = responses["200"] ?? responses["201"];
    expect(JSON.stringify(success?.headers)).toContain("#/components/headers/NoStore");
  });

  it("the NoStore header is the literal no-store", () => {
    expect(raw.components.headers.NoStore?.schema).toEqual({ type: "string", const: "no-store" });
  });
});

describe("contract 0.9.0-draft: participant registration and the email gate (D37)", () => {
  const raw = parse(
    readFileSync(
      path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
      "utf8",
    ),
  ) as {
    paths: Record<
      string,
      Record<
        string,
        {
          operationId?: string;
          security?: unknown;
          requestBody?: unknown;
          responses?: Record<string, unknown>;
        }
      >
    >;
    components: { responses: Record<string, unknown> };
  };
  const ops = Object.values(raw.paths).flatMap((item) => Object.values(item));
  const op = (id: string) => ops.find((candidate) => candidate.operationId === id)!;
  const problem = { type: "about:blank", title: "t", status: 403 };
  const me = { accountId: "a", name: "n", roles: [], permissions: [], pendingConsents: [] };

  it("Me says whether the account is a guest and whether its email is verified", () => {
    const valid = validator("Me");
    expect(valid({ ...me, guest: true, emailVerified: false })).toBe(true);
    expect(valid({ ...me, guest: false, emailVerified: true })).toBe(true);
    expect(valid(me)).toBe(false);
    expect(valid({ ...me, guest: false })).toBe(false);
  });

  it("SubmissionReceived carries no clinical content", () => {
    const valid = validator("SubmissionReceived");
    const ok = { attemptId: "x", status: "submitted", emailVerificationRequired: true };
    expect(valid(ok)).toBe(true);
    expect(valid({ ...ok, stage: 2 })).toBe(false);
    expect(valid({ ...ok, referral: { texts: ["t"] } })).toBe(false);
    expect(valid({ ...ok, plan: null })).toBe(false);
    expect(valid({ ...ok, emailVerificationRequired: false })).toBe(false);
  });

  it("the result 403 is exactly one coded branch: surface, staff or email gate", () => {
    const content = (
      raw.components.responses.EmailGated as {
        content: { "application/problem+json": { schema: unknown } };
      }
    ).content["application/problem+json"].schema as { oneOf: { $ref: string }[] };
    const valid = ajv.compile({
      oneOf: content.oneOf.map((branch) => ({ $ref: `masaha${branch.$ref}` })),
    });
    for (const code of [
      "PARTICIPANT_SURFACE_DISABLED",
      "PARTICIPANT_ONLY",
      "EMAIL_VERIFICATION_REQUIRED",
    ]) {
      expect(valid({ ...problem, code }), code).toBe(true);
    }
    expect(valid(problem)).toBe(false);
    expect(valid({ ...problem, code: "NOT_GUEST" })).toBe(false);
    for (const id of ["getCurrentSelfAssessmentResult", "getSelfAssessmentAttemptResult"]) {
      expect(JSON.stringify(op(id).responses?.["403"]), id).toContain(
        "#/components/responses/EmailGated",
      );
    }
  });

  it("submit answers 202 SubmissionReceived, uncached, for a caller without a verified email", () => {
    const accepted = JSON.stringify(op("submitSelfAssessment").responses?.["202"]);
    expect(accepted).toContain("#/components/schemas/SubmissionReceived");
    expect(accepted).toContain("#/components/headers/NoStore");
  });

  it("a guest session needs no prior session; the other registration operations do", () => {
    expect(op("startGuestSession").security).toEqual([]);
    for (const id of ["registerParticipant", "verifyParticipantEmail", "resendParticipantCode"]) {
      expect(op(id).security, id).toBeUndefined();
    }
  });

  it("registration accepts exactly an email and a password; the pending answer never echoes the email", () => {
    const body = validator("ParticipantRegistration");
    expect(body({ email: "a@example.com", password: "x".repeat(12) })).toBe(true);
    expect(body({ email: "a@example.com", password: "short" })).toBe(false);
    expect(body({ email: "a@example.com", password: "x".repeat(12), name: "n" })).toBe(false);
    const pending = validator("EmailVerificationPending");
    const ok = {
      emailMasked: "a***@e***.com",
      expiresAt: "2026-11-23T10:00:00Z",
      resendAfter: "2026-11-23T09:46:00Z",
    };
    expect(pending(ok)).toBe(true);
    expect(pending({ ...ok, email: "a@example.com" })).toBe(false);
    expect(pending({ ...ok, code: "123456" })).toBe(false);
  });

  it("the verification code is six digits; a wrong code says how many entries are left", () => {
    expect(JSON.stringify(op("verifyParticipantEmail").requestBody)).toContain(
      '"pattern":"^[0-9]{6}$"',
    );
    const invalid = validator("VerificationCodeInvalidProblem");
    const p = { type: "about:blank", title: "t", status: 422, code: "VERIFICATION_CODE_INVALID" };
    expect(invalid({ ...p, attemptsLeft: 3 })).toBe(true);
    expect(invalid(p)).toBe(false);
    expect(invalid({ ...p, attemptsLeft: 0 })).toBe(false);
  });

  it.each(["registerParticipant", "verifyParticipantEmail", "resendParticipantCode"])(
    "%s 403 is exactly one coded branch: CSRF, surface or not-a-guest",
    (operationId) => {
      const forbidden = op(operationId).responses?.["403"] as { $ref?: string };
      expect(forbidden.$ref).toBe("#/components/responses/RegistrationForbidden");
      const shared = raw.components.responses.RegistrationForbidden as {
        content: { "application/problem+json": { schema: { oneOf: { $ref: string }[] } } };
      };
      const valid = ajv.compile({
        oneOf: shared.content["application/problem+json"].schema.oneOf.map((branch) => ({
          $ref: `masaha${branch.$ref}`,
        })),
      });
      for (const code of ["PERMISSION_DENIED", "PARTICIPANT_SURFACE_DISABLED", "NOT_GUEST"]) {
        expect(valid({ ...problem, code }), code).toBe(true);
      }
      expect(valid(problem)).toBe(false);
      expect(valid({ ...problem, code: "EMAIL_VERIFICATION_REQUIRED" })).toBe(false);
    },
  );

  it("registration never signals that an email exists: no 409 on register; locks are coded", () => {
    expect(op("registerParticipant").responses?.["409"]).toBeUndefined();
    for (const id of ["registerParticipant", "verifyParticipantEmail", "resendParticipantCode"]) {
      expect(JSON.stringify(op(id).responses?.["429"]), id).toContain(
        "#/components/responses/VerificationLocked",
      );
    }
    const locked = validator("VerificationLockedProblem");
    expect(locked({ ...problem, status: 429, code: "VERIFICATION_LOCKED" })).toBe(true);
    expect(locked({ ...problem, status: 429 })).toBe(false);
  });

  it("login declares the CSRF refusal that protects a guest claim", () => {
    expect(JSON.stringify(op("login").responses?.["403"])).toContain("PERMISSION_DENIED");
  });
});

describe("contract 0.10.0-draft: daily tracking (ARENA-MASTER §006, D5)", () => {
  const raw = parse(
    readFileSync(
      path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
      "utf8",
    ),
  ) as {
    paths: Record<
      string,
      Record<string, { operationId?: string; responses?: Record<string, { $ref?: string }> }>
    >;
  };
  const trackingOps = Object.entries(raw.paths)
    .filter(([route]) => route.startsWith("/tracking/"))
    .flatMap(([, item]) => Object.values(item).filter((value) => value?.operationId));
  const problem = { type: "about:blank", title: "t", status: 409 };

  it("0.10.1-draft: every tracking operation with a body declares the 400 for schema violations", () => {
    const withBody = trackingOps.filter((op) =>
      ["putTrackingSettings", "recordCheckIn", "recordLapse"].includes(op.operationId as string),
    );
    expect(withBody).toHaveLength(3);
    for (const op of withBody) expect(op.responses?.["400"], op.operationId).toBeDefined();
  });

  it("every tracking response, success or error, is never cached; mutations admit the CSRF 403", () => {
    const components = (
      raw as unknown as {
        components: { responses: Record<string, { headers?: Record<string, { $ref?: string }> }> };
      }
    ).components.responses;
    const headersOf = (response: { $ref?: string; headers?: Record<string, { $ref?: string }> }) =>
      response.$ref
        ? components[response.$ref.split("/").pop() as string]?.headers
        : response.headers;
    const mutations = new Set([
      "putTrackingSettings",
      "recordCheckIn",
      "recordLapse",
      "deleteLapse",
      "deleteCheckIn",
    ]);
    expect(trackingOps.length).toBe(10);
    for (const op of trackingOps) {
      for (const [status, response] of Object.entries(op.responses ?? {})) {
        expect(
          headersOf(response as never)?.["Cache-Control"]?.$ref,
          `${op.operationId} ${status}`,
        ).toBe("#/components/headers/NoStore");
      }
      expect(op.responses?.["403"]?.$ref, op.operationId).toBe(
        mutations.has(op.operationId as string)
          ? "#/components/responses/TrackingWriteForbidden"
          : "#/components/responses/TrackingGated",
      );
      expect(op.responses?.["409"], op.operationId).toBeDefined();
    }
  });

  it("a rejected key is reported by field, never by value", () => {
    const invalid = validator("TrackingKeyInvalidProblem");
    const base = { ...problem, status: 422, code: "TRACKING_KEY_INVALID" };
    expect(invalid({ ...base, fields: ["/triggerKeys/2", "/channelKey"] })).toBe(true);
    expect(invalid({ ...base, fields: ["https://example.com"] })).toBe(false);
    expect(invalid({ ...base, fields: [] })).toBe(false);
    const key = validator("TrackingKey");
    expect(key("tube")).toBe(true);
    expect(key("https://example.com/x")).toBe(false);
    expect(key("a sentence with spaces")).toBe(false);
  });

  it("the time zone is set once: a different zone is a coded 409", () => {
    expect(validator("TimeZoneLockedProblem")({ ...problem, code: "TIME_ZONE_LOCKED" })).toBe(true);
    expect(validator("TimeZoneLockedProblem")(problem)).toBe(false);
  });

  it("check-ins and lapses take keys only — no free text can be stored", () => {
    const checkIn = validator("CheckInInput");
    const okCheckIn = {
      versionId: "assessment-v0",
      occurredAt: "2026-11-26T20:00:00Z",
      craving: 4,
      mood: 3,
      triggerKeys: ["stress"],
    };
    expect(checkIn(okCheckIn)).toBe(true);
    expect(checkIn({ ...okCheckIn, note: "free text" })).toBe(false);
    expect(checkIn({ ...okCheckIn, craving: 11 })).toBe(false);
    expect(checkIn({ ...okCheckIn, mood: 0 })).toBe(false);
    expect(checkIn({ ...okCheckIn, triggerKeys: ["stress", "stress"] })).toBe(false);

    const lapse = validator("LapseInput");
    const okLapse = {
      versionId: "assessment-v0",
      occurredAt: "2026-11-26T20:00:00Z",
      durationMinutes: 30,
      channelKey: "tube",
      triggerKey: "bored",
      actionChannelKey: "tube",
    };
    expect(lapse(okLapse)).toBe(true);
    expect(lapse({ ...okLapse, site: "example.com" })).toBe(false);
    expect(lapse({ ...okLapse, durationMinutes: 0 })).toBe(false);
    const { actionChannelKey: _omitted, ...noAction } = okLapse;
    expect(lapse(noAction)).toBe(false);
  });

  it("the streak summary carries only the three D5 counters and their basis", () => {
    const streak = validator("StreakSummary");
    const ok = {
      timeZone: "Africa/Cairo",
      startedOn: "2026-11-20",
      today: "2026-11-26",
      currentStreakDays: 3,
      longestStreakDays: 5,
      totalCleanDays: 6,
    };
    expect(streak(ok)).toBe(true);
    expect(
      streak({
        timeZone: null,
        startedOn: null,
        today: null,
        currentStreakDays: 0,
        longestStreakDays: 0,
        totalCleanDays: 0,
      }),
    ).toBe(true);
    expect(streak({ ...ok, currentStreakDays: -1 })).toBe(false);
    expect(streak({ ...ok, lapses: [] })).toBe(false);
  });

  it("the tracking 409s are coded", () => {
    expect(validator("TimeZoneRequiredProblem")({ ...problem, code: "TIME_ZONE_REQUIRED" })).toBe(
      true,
    );
    expect(validator("TimeZoneRequiredProblem")(problem)).toBe(false);
    const stale = validator("TrackingOptionsStaleProblem");
    expect(
      stale({ ...problem, code: "TRACKING_OPTIONS_STALE", currentVersionId: "assessment-v1" }),
    ).toBe(true);
    expect(stale({ ...problem, code: "TRACKING_OPTIONS_STALE" })).toBe(false);
    expect(validator("LapseLockedProblem")({ ...problem, code: "LAPSE_LOCKED" })).toBe(true);
  });
});

describe("contract 0.11.0-draft: exercises and the emergency button (ARENA-MASTER §007, D44)", () => {
  const raw = parse(
    readFileSync(
      path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
      "utf8",
    ),
  ) as {
    paths: Record<
      string,
      Record<
        string,
        {
          operationId?: string;
          responses?: Record<string, { $ref?: string; content?: unknown; headers?: unknown }>;
        }
      >
    >;
    components: {
      responses: Record<string, { headers?: Record<string, unknown>; content?: unknown }>;
      schemas: Record<string, unknown>;
    };
  };
  const ops = Object.entries(raw.paths)
    .filter(([route]) => /^\/(exercises|emergency|participant\/preferences)/.test(route))
    .flatMap(([route, item]) =>
      Object.entries(item).map(([method, op]) => ({ route, method, op })),
    );
  const text = (value: unknown) => JSON.stringify(value);
  const resolve = (r: {
    $ref?: string;
    headers?: unknown;
    content?: unknown;
  }): { headers?: unknown; content?: unknown } | undefined =>
    r.$ref ? raw.components.responses[r.$ref.split("/").pop() as string] : r;

  it("has the nine operations, every response no-store", () => {
    expect(ops.map((o) => o.op.operationId).sort()).toEqual([
      "getEmergencyTools",
      "getExerciseAdherence",
      "getExerciseLibrary",
      "getParticipantPreferences",
      "listEmergencyUses",
      "listExerciseSessions",
      "putParticipantPreferences",
      "recordEmergencyUse",
      "recordExerciseSession",
    ]);
    for (const { op } of ops)
      for (const [status, response] of Object.entries(op.responses ?? {}))
        expect(text(resolve(response)?.headers), `${op.operationId} ${status}`).toContain(
          "NoStore",
        );
  });

  it("exercises stop during a referral; the emergency button does not", () => {
    for (const { route, op } of ops) {
      const conflicts = text(resolve(op.responses?.["409"] ?? {}));
      if (route.startsWith("/exercises"))
        expect(conflicts, op.operationId).toContain("PathwayReferralActiveProblem");
      else expect(conflicts, op.operationId).not.toContain("PathwayReferralActiveProblem");
    }
  });

  it("preferences are an account setting: no referral, zone or version conflicts", () => {
    for (const method of ["get", "put"]) {
      const responses = raw.paths["/participant/preferences"]![method]!.responses!;
      const all = text(Object.values(responses).map(resolve));
      expect(all, method).not.toContain("PathwayReferralActiveProblem");
      expect(all, method).not.toContain("TimeZoneRequiredProblem");
      expect(all, method).not.toContain("ContentVersionStaleProblem");
    }
  });

  it("the exercise write re-checks the pathway under the subject lock, and v0 stays immutable", () => {
    const yaml = readFileSync(
      path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
      "utf8",
    );
    expect(yaml).toMatch(/locks it FOR SHARE, re-reads the state, and only then inserts/);
    expect(yaml).toMatch(/SUCCESSOR version, `assessment-v1`/);
    expect(yaml).toMatch(/PARTICIPANTS mode: nothing is promoted automatically/);
    expect(yaml).toMatch(/Content presence is not a readiness condition/);
    expect(yaml).toMatch(
      /422 CONTENT_KEY_INVALID \(fields only\) is reserved for SCHEMA-VALID values/,
    );
  });

  it("a guest may read the emergency tools but not log a use", () => {
    const tools = raw.paths["/emergency/tools"]!.get!.responses!["403"]!;
    expect(text(resolve(tools))).not.toContain("EmailVerificationRequiredProblem");
    const log = raw.paths["/emergency/uses"]!.post!.responses!["403"]!;
    expect(text(resolve(log))).toContain("EmailVerificationRequiredProblem");
  });

  it("no request body can carry free text, and the reminder has no text anywhere", () => {
    for (const name of [
      "ExerciseSessionInput",
      "EmergencyUseInput",
      "ParticipantPreferencesUpdate",
    ]) {
      const schema = raw.components.schemas[name] as {
        additionalProperties: boolean;
        properties: Record<string, { type?: string; $ref?: string; format?: string }>;
      };
      expect(schema.additionalProperties, name).toBe(false);
      for (const [field, def] of Object.entries(schema.properties)) {
        const free = def.type === "string" && !def.format && field !== "versionId";
        expect(free, `${name}.${field}`).toBe(false);
      }
    }
  });

  it("validates the shapes", () => {
    const ajv = new Ajv2020({ strict: false });
    ajv.addSchema({ $id: "m", components: raw.components });
    const ok = (name: string, value: unknown) =>
      ajv.validate({ $ref: `m#/components/schemas/${name}` }, value);
    const tool = (value: Record<string, unknown>) => ok("EmergencyTool", value);
    expect(
      tool({ key: "breath", kind: "breathing", title: "تنفس", steps: [], breathing: null }),
    ).toBe(true);
    expect(
      tool({
        key: "breath",
        kind: "breathing",
        title: "تنفس",
        steps: [],
        breathing: { phases: [{ key: "in", title: "شهيق", seconds: 4 }], cycles: 3 },
      }),
    ).toBe(true);
    expect(
      tool({
        key: "breath",
        kind: "breathing",
        title: "تنفس",
        steps: [],
        breathing: { phases: [], cycles: 3 },
      }),
    ).toBe(false);
    expect(tool({ key: "breath", kind: "breathing", title: "تنفس", steps: [] })).toBe(false); // breathing required
    expect(tool({ key: "note", kind: "reminder", title: "تذكير", steps: [] })).toBe(true);
    expect(
      tool({ key: "note", kind: "reminder", title: "تذكير", steps: [{ index: 0, text: "x" }] }),
    ).toBe(false); // device-only
    expect(
      tool({ key: "note", kind: "reminder", title: "تذكير", steps: [], breathing: null }),
    ).toBe(false);
    expect(tool({ key: "dua", kind: "faith", title: "ذكر", steps: [], faith: "islam" })).toBe(true);
    expect(tool({ key: "dua", kind: "faith", title: "ذكر", steps: [] })).toBe(false); // variant key required
    expect(tool({ key: "game", kind: "focusGame", title: "لعبة", steps: [] })).toBe(true);
    expect(tool({ key: "game", kind: "focusGame", title: "لعبة", steps: [], faith: "islam" })).toBe(
      false,
    );
    const exercise = (steps: unknown[]) =>
      ok("Exercise", { key: "a", title: "t", steps, timerSeconds: null, available: false });
    expect(exercise([{ index: 0, text: null }])).toBe(true);
    expect(exercise([])).toBe(false); // at least one step
    expect(exercise(Array.from({ length: 51 }, (_, index) => ({ index, text: null })))).toBe(false);
    expect(
      ok("ExerciseSessionInput", {
        versionId: "v",
        exerciseKey: "a",
        startedAt: "2026-11-28T10:00:00Z",
        endedAt: "2026-11-28T10:05:00Z",
        completedSteps: 2,
        note: "x",
      }),
    ).toBe(false);
    expect(
      ok("ExerciseSessionInput", {
        versionId: "v",
        exerciseKey: "a",
        startedAt: "2026-11-28T10:00:00Z",
        endedAt: "2026-11-28T10:05:00Z",
        completedSteps: 51,
      }),
    ).toBe(false);
    expect(
      ok("ContentKeyInvalidProblem", {
        type: "about:blank",
        title: "t",
        status: 422,
        code: "CONTENT_KEY_INVALID",
        fields: ["/exerciseKey"],
      }),
    ).toBe(true);
    expect(
      ok("EmergencyTools", {
        versionId: "assessment-v0",
        approvalStatus: "experimental",
        faith: "islam",
        tools: [],
      }),
    ).toBe(true);
    expect(
      ok("ParticipantPreferences", { faith: "islam", storedFaithOffered: false, faithOptions: [] }),
    ).toBe(true);
    expect(
      ok("ContentKeyInvalidProblem", {
        type: "about:blank",
        title: "t",
        status: 422,
        code: "CONTENT_KEY_INVALID",
        fields: ["https://x"],
      }),
    ).toBe(false);
  });
});

describe("contract 0.12.0-draft: the library and the daily article (ARENA-MASTER §008, D46)", () => {
  const yaml = readFileSync(
    path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
    "utf8",
  );
  const raw = parse(yaml) as {
    paths: Record<
      string,
      Record<
        string,
        {
          operationId?: string;
          responses?: Record<string, { $ref?: string; content?: unknown; headers?: unknown }>;
        }
      >
    >;
    components: {
      responses: Record<string, { headers?: Record<string, unknown>; content?: unknown }>;
      schemas: Record<string, unknown>;
    };
  };
  const ops = Object.entries(raw.paths)
    .filter(([route]) => route.startsWith("/library"))
    .flatMap(([route, item]) =>
      Object.entries(item).map(([method, op]) => ({ route, method, op })),
    );
  const text = (value: unknown) => JSON.stringify(value);
  const resolve = (r: {
    $ref?: string;
    headers?: unknown;
    content?: unknown;
  }): { headers?: unknown; content?: unknown } | undefined =>
    r.$ref ? raw.components.responses[r.$ref.split("/").pop() as string] : r;

  it("has the five operations, every response no-store", () => {
    expect(ops.map((o) => o.op.operationId).sort()).toEqual([
      "getArticle",
      "getDailyArticle",
      "getLibrary",
      "listArticleReads",
      "recordArticleRead",
    ]);
    for (const { op } of ops)
      for (const [status, response] of Object.entries(op.responses ?? {}))
        expect(text(resolve(response)?.headers), `${op.operationId} ${status}`).toContain(
          "NoStore",
        );
  });

  it("is plan content: stops during a referral and needs a verified email", () => {
    for (const { op } of ops) {
      expect(text(resolve(op.responses?.["409"] ?? {})), op.operationId).toContain(
        "PathwayReferralActiveProblem",
      );
      expect(text(resolve(op.responses?.["403"] ?? {})), op.operationId).toContain(
        "EmailVerificationRequiredProblem",
      );
    }
  });

  it("seeds no article text, keeps v0/v1 as they are, and pins the daily pick and the once-a-day read", () => {
    expect(yaml).toMatch(
      /No article text is seeded: assessment-v0 and assessment-v1 stay as they are \(D45\)/,
    );
    expect(yaml).toMatch(/SHA-256\(subjectId ":" localDate\)/);
    expect(yaml).toMatch(/identified by \(subject, article KEY, local date\) — NOT by version/);
    expect(yaml).toMatch(/SERVER-RECORDED creation time \(`recordedAt`/);
    expect(yaml).toMatch(
      /The pick is PERSISTED: the first pick computed for \(subject, local date, active version,/,
    );
    expect(yaml).toMatch(/the stage is stored as 0 when the caller has none/);
    expect(yaml).toMatch(
      /a referral that\s+#\s+committed first makes the GET 409 PATHWAY_REFERRAL_ACTIVE with no pick stored/,
    );
    expect(yaml).toMatch(
      /including one backdated with an earlier readAt — does not change the pool/,
    );
    expect(yaml).toMatch(/2–3 reading\s+#\s+minutes/);
    expect(yaml).toMatch(/recordArticleRead re-checks the pathway inside its write transaction/);
  });

  it("the read body carries keys and times only", () => {
    const schema = raw.components.schemas.ArticleReadInput as {
      additionalProperties: boolean;
      properties: Record<string, { type?: string; format?: string }>;
    };
    expect(schema.additionalProperties).toBe(false);
    for (const [field, def] of Object.entries(schema.properties))
      expect(def.type === "string" && !def.format && field !== "versionId", field).toBe(false);
  });

  it("validates the shapes", () => {
    const ajv = new Ajv2020({ strict: false });
    ajv.addSchema({ $id: "m12", components: raw.components });
    const ok = (name: string, value: unknown) =>
      ajv.validate({ $ref: `m12#/components/schemas/${name}` }, value);
    const summary = {
      key: "a",
      title: "t",
      language: "ar",
      stage: null,
      faith: null,
      readingMinutes: 3,
      available: false,
      lastReadOn: null,
    };
    // A test-only usable article (never seeded): neutral placeholder text, so the reader and the
    // read log can be exercised without production content.
    const usable = { ...summary, key: "test-usable", available: true, readingMinutes: 2 };
    expect(
      ok("Library", {
        versionId: "assessment-v1",
        approvalStatus: "experimental",
        stage: null,
        articles: [],
      }),
    ).toBe(true);
    expect(
      ok("Library", { versionId: "v", approvalStatus: "experimental", stage: 4, articles: [] }),
    ).toBe(false);
    expect(ok("ArticleSummary", summary)).toBe(true);
    expect(ok("ArticleSummary", { ...summary, readingMinutes: 11 })).toBe(false);
    expect(ok("ArticleSummary", { ...summary, body: "x" })).toBe(false); // no text in the list
    expect(ok("ArticleSummary", { ...summary, language: "AR" })).toBe(false);
    const { language: _language, ...untagged } = summary;
    expect(ok("ArticleSummary", untagged)).toBe(false); // the language tag is required
    expect(ok("DailyArticle", { versionId: "v", localDate: null, article: null })).toBe(true);
    expect(ok("DailyArticle", { versionId: "v", localDate: "2026-11-28", article: usable })).toBe(
      true,
    );
    expect(ok("DailyArticle", { versionId: "v", localDate: null, article: usable })).toBe(false); // no zone → no article
    expect(ok("DailyArticle", { versionId: "v", localDate: "2026-11-28", article: null })).toBe(
      true,
    );
    expect(ok("DailyArticle", { versionId: "v", localDate: "2026-11-28", article: summary })).toBe(
      false,
    ); // unavailable
    expect(
      ok("DailyArticle", {
        versionId: "v",
        localDate: "2026-11-28",
        article: { ...usable, readingMinutes: 5 },
      }),
    ).toBe(false); // not 2–3 minutes
    const article = {
      versionId: "v",
      approvalStatus: "experimental",
      key: "test-usable",
      title: "t",
      language: "ar",
      stage: 2,
      faith: "islam",
      readingMinutes: 2,
    };
    expect(ok("Article", { ...article, paragraphs: [null, "نص تجريبي للاختبار"] })).toBe(true);
    expect(ok("Article", { ...article, paragraphs: [null, null] })).toBe(false); // all empty → 404, never served
    expect(ok("Article", { ...article, paragraphs: ["  "] })).toBe(false);
    expect(ok("Article", { ...article, paragraphs: [] })).toBe(false);
    expect(ok("Article", { ...article, paragraphs: ["x".repeat(2001)] })).toBe(false);
    expect(
      ok("ArticleReadInput", { versionId: "v", articleKey: "a", readAt: "2026-11-28T10:00:00Z" }),
    ).toBe(true);
    expect(
      ok("ArticleReadInput", {
        versionId: "v",
        articleKey: "a",
        readAt: "2026-11-28T10:00:00Z",
        seconds: 90,
      }),
    ).toBe(false);
    expect(
      ok("ContentKeyInvalidProblem", {
        type: "about:blank",
        title: "t",
        status: 422,
        code: "CONTENT_KEY_INVALID",
        fields: ["/articleKey"],
      }),
    ).toBe(true);
    expect(
      ok("ArticleRead", {
        readId: "r",
        versionId: "v",
        article: { key: "a", title: "t" },
        readAt: "2026-11-28T10:00:00Z",
        localDate: "2026-11-28",
      }),
    ).toBe(true);
  });
});

describe("contract 0.13.0-draft: pattern insights and in-app reminders (ARENA-MASTER §008, D47)", () => {
  const yaml = readFileSync(
    path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
    "utf8",
  );
  const raw = parse(yaml) as {
    paths: Record<
      string,
      Record<
        string,
        {
          operationId?: string;
          responses?: Record<string, { $ref?: string; headers?: unknown; content?: unknown }>;
        }
      >
    >;
    components: {
      responses: Record<string, { headers?: unknown; content?: unknown }>;
      schemas: Record<string, unknown>;
    };
  };
  const ops = Object.entries(raw.paths)
    .filter(([route]) => /^\/(insights|reminders|participant\/reminder-settings)/.test(route))
    .flatMap(([route, item]) =>
      Object.entries(item).map(([method, op]) => ({ route, method, op })),
    );
  const text = (value: unknown) => JSON.stringify(value);
  const resolve = (r: { $ref?: string; headers?: unknown; content?: unknown }) =>
    r.$ref ? raw.components.responses[r.$ref.split("/").pop() as string] : r;

  it("has the four operations, every response no-store; the reads stop during a referral, the settings do not", () => {
    expect(ops.map((o) => o.op.operationId).sort()).toEqual([
      "getInsights",
      "getReminderSettings",
      "listReminders",
      "putReminderSettings",
    ]);
    for (const { op } of ops) {
      for (const [status, response] of Object.entries(op.responses ?? {}))
        expect(text(resolve(response)?.headers), `${op.operationId} ${status}`).toContain(
          "NoStore",
        );
      const all = text(Object.values(op.responses ?? {}).map(resolve));
      if (op.operationId === "getInsights" || op.operationId === "listReminders")
        expect(all, op.operationId).toContain("PathwayReferralActiveProblem");
      else expect(all, op.operationId).not.toContain("PathwayReferralActiveProblem");
      expect(all, op.operationId).not.toContain("TimeZoneRequiredProblem");
      expect(all, op.operationId).not.toContain("ContentVersionStaleProblem");
    }
  });

  it("pins the computed-on-read rules, the thresholds and neutral push", () => {
    expect(yaml).toMatch(/COMPUTED ON READ from the caller's own check-ins and lapses/);
    expect(yaml).toMatch(/check-in with craving ≥ 7/);
    expect(yaml).toMatch(/sufficient = riskEvents ≥ 3/);
    expect(yaml).toMatch(/`checkInDue`: \[18:00, 00:00\)/);
    expect(yaml).toMatch(/Only records whose occurredAt is at or before NOW count/);
    expect(yaml).toMatch(/in a repeated hour it is due during both occurrences/);
    expect(yaml).toMatch(/Push: NOT delivered in this version/);
    expect(yaml).toMatch(/fixed\s+#\s+neutral title key `reminder.generic`/);
    expect(yaml).toMatch(/both reminders OFF until the participant turns them on/);
  });

  it("validates the shapes", () => {
    const ajv = new Ajv2020({ strict: false });
    ajv.addSchema({ $id: "m13", components: raw.components });
    const ok = (name: string, value: unknown) =>
      ajv.validate({ $ref: `m13#/components/schemas/${name}` }, value);
    const empty = {
      timeZone: null,
      today: null,
      windowDays: 0,
      riskEvents: 0,
      sufficient: false,
      peakHours: [],
      topTrigger: null,
      riskReminder: null,
    };
    expect(ok("Insights", empty)).toBe(true);
    const full = {
      timeZone: "Asia/Riyadh",
      today: "2026-11-28",
      windowDays: 28,
      riskEvents: 7,
      sufficient: true,
      peakHours: [
        { hour: 22, events: 4 },
        { hour: 0, events: 2 },
      ],
      topTrigger: { key: "stress", title: "ضغط", mentions: 5 },
      riskReminder: "21:30",
    };
    expect(ok("Insights", full)).toBe(true);
    // Sufficient data, no hour with 2 events: a valid "no peak yet" answer.
    expect(ok("Insights", { ...full, riskEvents: 3, peakHours: [], riskReminder: null })).toBe(
      true,
    );
    expect(ok("Insights", { ...full, peakHours: [{ hour: 24, events: 2 }] })).toBe(false);
    expect(ok("Insights", { ...full, peakHours: [{ hour: 1, events: 1 }] })).toBe(false); // below 2 events
    expect(ok("Insights", { ...full, riskReminder: "24:00" })).toBe(false);
    expect(
      ok("Insights", { ...full, topTrigger: { key: "stress", title: "ضغط", mentions: 2 } }),
    ).toBe(false);
    expect(
      ok("ReminderList", {
        today: "2026-11-28",
        reminders: [{ kind: "riskWindow", from: "21:30", until: "23:00" }],
      }),
    ).toBe(true);
    expect(
      ok("ReminderList", {
        today: "2026-11-28",
        reminders: [{ kind: "riskWindow", from: "21:30", until: "23:00", text: "x" }],
      }),
    ).toBe(false);
    expect(ok("ReminderSettings", { riskReminder: true, checkInReminder: false })).toBe(true);
    expect(ok("ReminderSettings", { riskReminder: true })).toBe(false);
    expect(ok("ReminderSettings", { riskReminder: "yes", checkInReminder: false })).toBe(false);
  });
});

describe("contract 0.14.0-draft: therapist report and sharing (ARENA-MASTER §009, D48)", () => {
  const yaml = readFileSync(
    path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
    "utf8",
  );
  const raw = parse(yaml) as {
    paths: Record<
      string,
      Record<
        string,
        {
          operationId?: string;
          security?: unknown[];
          responses?: Record<string, { $ref?: string; headers?: unknown; content?: unknown }>;
        }
      >
    >;
    components: {
      responses: Record<string, { headers?: unknown; content?: unknown }>;
      schemas: Record<string, unknown>;
    };
  };
  const ops = Object.entries(raw.paths)
    .filter(([route]) => /^\/(participant\/report|shared\/report)/.test(route))
    .flatMap(([route, item]) =>
      Object.entries(item).map(([method, op]) => ({ route, method, op })),
    );
  const text = (value: unknown) => JSON.stringify(value);
  const resolve = (r: { $ref?: string; headers?: unknown; content?: unknown }) =>
    r.$ref ? raw.components.responses[r.$ref.split("/").pop() as string] : r;
  const shared = new Set(["readSharedReport", "readSharedReportPdf"]);

  it("has the seven operations, every response no-store, none stopped by a referral", () => {
    expect(ops.map((o) => o.op.operationId).sort()).toEqual([
      "createReportShare",
      "getTherapistReport",
      "getTherapistReportPdf",
      "listReportShares",
      "readSharedReport",
      "readSharedReportPdf",
      "revokeReportShare",
    ]);
    for (const { op } of ops) {
      for (const [status, response] of Object.entries(op.responses ?? {}))
        expect(text(resolve(response)?.headers), `${op.operationId} ${status}`).toContain(
          "NoStore",
        );
      const all = text(Object.values(op.responses ?? {}).map(resolve));
      expect(all, op.operationId).not.toContain("PathwayReferralActiveProblem");
      expect(all, op.operationId).not.toContain("TimeZoneRequiredProblem");
    }
  });

  it("shared reads need no session, take the token in a POST body and answer one uniform 404", () => {
    for (const { route, method, op } of ops.filter((o) => shared.has(o.op.operationId ?? ""))) {
      expect(method, route).toBe("post");
      expect(op.security, route).toEqual([]);
      expect(route).not.toMatch(/\{/); // no token in the path
      const responses = op.responses ?? {};
      expect(Object.keys(responses).sort()).toEqual(["200", "400", "403", "404", "429", "503"]);
      expect(text(resolve(responses["404"]!))).toContain("ShareNotAvailableProblem");
      expect(text(resolve(responses["429"]!))).toContain("Retry-After");
      expect(Object.keys(responses)).not.toContain("401");
      for (const [status, response] of Object.entries(responses))
        expect(text(resolve(response)?.headers), `${route} ${status}`).toContain("NoReferrer");
    }
    const create = ops.find((o) => o.op.operationId === "createReportShare")!;
    expect(text(create.op.responses?.["201"]?.headers)).toContain("NoReferrer");
    expect(yaml).toMatch(
      /the SAME answer for an unknown, expired or revoked\s+#\s+token and for a deleted account/,
    );
    expect(yaml).toMatch(/URL\s+(#\s+)?FRAGMENT/);
    expect(yaml).toMatch(/stores ONLY its SHA-256 hash/);
    expect(yaml).toMatch(/No IP address, user agent or token\s+#\s+is stored/);
    // Grant-specific throttling only after the grant is found usable; the address limit first.
    expect(yaml).toMatch(
      /429 RATE_LIMITED for the\s+#\s+CLIENT ADDRESS[\s\S]*404 SHARE_NOT_AVAILABLE[\s\S]*429 RATE_LIMITED for the GRANT, only for a\s+#\s+usable grant/,
    );
    expect(yaml).toMatch(/is NEVER logged, traced, put in an error report/);
    expect(yaml).toMatch(/removes the fragment from the address bar at once/);
    expect(yaml).toMatch(/address-limit checks run BEFORE the body is parsed/);
    expect(yaml).toMatch(/must not redirect it to the consent page/);
  });

  it("lets the owner list and revoke without the consent gate; creating still needs it", () => {
    const byId = (id: string) => ops.find((o) => o.op.operationId === id)!.op;
    for (const id of ["listReportShares", "revokeReportShare"])
      expect(text(Object.values(byId(id).responses ?? {}).map(resolve)), id).not.toContain(
        "ConsentRequiredProblem",
      );
    for (const id of ["getTherapistReport", "getTherapistReportPdf", "createReportShare"])
      expect(text(Object.values(byId(id).responses ?? {}).map(resolve)), id).toContain(
        "ConsentRequiredProblem",
      );
    expect(yaml).toMatch(/including later updates, until it\s+#\s+expires or is revoked/);
  });

  it("pins the PDF's neutral file name and the computed-on-read rule", () => {
    expect(yaml).toMatch(/filename="report\.pdf"/);
    expect(yaml).toMatch(/COMPUTED ON READ from the caller's OWN records only/);
    expect(yaml).toMatch(/No copy of the report is stored/);
    expect(yaml).toMatch(
      /every `stage` and `stageLabel` in\s+#\s+the report \(profile and history\) is null/,
    );
    expect(yaml).toMatch(/MAY run to further pages/);
  });

  it("validates the shapes", () => {
    const ajv = new Ajv2020({ strict: false });
    ajv.addSchema({ $id: "m14", components: raw.components });
    const ok = (name: string, value: unknown) =>
      ajv.validate({ $ref: `m14#/components/schemas/${name}` }, value);
    const empty = {
      generatedAt: "2026-11-28T12:00:00Z",
      timeZone: null,
      today: null,
      windowDays: 0,
      experimental: true,
      profile: null,
      dimensions: [],
      scoreHistory: [],
      tracking: {
        checkIns: 0,
        meanCraving: null,
        meanMood: null,
        lapses: 0,
        lapseDays: 0,
        currentStreakDays: 0,
        longestStreakDays: 0,
        totalCleanDays: 0,
      },
      adherence: { completedSessions: 0, activeDays: 0 },
      topTriggers: [],
    };
    expect(ok("TherapistReport", empty)).toBe(true);
    const full = {
      ...empty,
      timeZone: "Asia/Riyadh",
      today: "2026-11-28",
      windowDays: 28,
      profile: {
        submittedOn: "2026-11-20",
        assessmentVersionId: "assessment-v1",
        pathwayState: "SELF_GUIDED",
        stage: 2,
        stageLabel: "المرحلة",
      },
      dimensions: [{ key: "salience", label: "البروز" }],
      scoreHistory: [
        {
          submittedOn: "2026-11-20",
          assessmentVersionId: "assessment-v1",
          stage: 2,
          stageLabel: "المرحلة",
          scores: { salience: 3.5 },
          labels: { salience: "البروز" },
        },
      ],
      tracking: {
        checkIns: 12,
        meanCraving: 4.2,
        meanMood: 3.1,
        lapses: 2,
        lapseDays: 2,
        currentStreakDays: 5,
        longestStreakDays: 9,
        totalCleanDays: 20,
      },
      adherence: { completedSessions: 6, activeDays: 4 },
      topTriggers: [{ key: "stress", title: "ضغط", mentions: 4 }],
    };
    expect(ok("TherapistReport", full)).toBe(true);
    const referral = {
      ...full,
      profile: { ...full.profile, pathwayState: "REFERRAL_ACTIVE", stage: null, stageLabel: null },
      scoreHistory: [{ ...full.scoreHistory[0], stage: null, stageLabel: null }],
    };
    expect(ok("TherapistReport", referral)).toBe(true);
    // A referral-active report never carries a stage, in the profile or in any history entry.
    expect(
      ok("TherapistReport", {
        ...referral,
        profile: { ...referral.profile, stage: 2, stageLabel: "المرحلة" },
      }),
    ).toBe(false);
    expect(ok("TherapistReport", { ...referral, scoreHistory: [full.scoreHistory[0]] })).toBe(
      false,
    );
    expect(
      ok("TherapistReport", {
        ...referral,
        scoreHistory: [{ ...full.scoreHistory[0], stage: null }],
      }),
    ).toBe(false);
    // And a self-guided one always does.
    expect(
      ok("TherapistReport", {
        ...full,
        profile: { ...full.profile, stage: null, stageLabel: null },
      }),
    ).toBe(false);
    expect(
      ok("TherapistReport", {
        ...full,
        scoreHistory: [{ ...full.scoreHistory[0], stageLabel: null }],
      }),
    ).toBe(false);
    // No submitted attempt → no dimensions and no history; with one, history is not empty.
    expect(ok("TherapistReport", { ...empty, scoreHistory: full.scoreHistory })).toBe(false);
    expect(ok("TherapistReport", { ...empty, dimensions: full.dimensions })).toBe(false);
    expect(ok("TherapistReport", { ...full, scoreHistory: [] })).toBe(false);
    expect(ok("TherapistReport", { ...full, experimental: false })).toBe(false);
    expect(ok("TherapistReport", { ...full, note: "free text" })).toBe(false);
    expect(ok("TherapistReport", { ...full, profile: { ...full.profile, email: "a@b.c" } })).toBe(
      false,
    );
    expect(
      ok("TherapistReport", { ...full, scoreHistory: Array(13).fill(full.scoreHistory[0]) }),
    ).toBe(false);
    expect(
      ok("TherapistReport", { ...full, topTriggers: Array(4).fill(full.topTriggers[0]) }),
    ).toBe(false);

    const token = "A".repeat(43);
    const grant = {
      shareId: "6f1c0e8a-3c55-4e1b-9d1f-2f6f3c7a9b10",
      scope: "report",
      createdAt: "2026-11-28T12:00:00Z",
      expiresAt: "2026-12-05T12:00:00Z",
      revokedAt: null,
      accessCount: 0,
      lastAccessedAt: null,
    };
    expect(ok("ReportShareCreated", { ...grant, token })).toBe(true);
    expect(ok("ReportShareCreated", grant)).toBe(false);
    expect(ok("ReportShare", { ...grant, token })).toBe(false); // the list never carries a token
    expect(ok("ReportShareList", { shares: [grant] })).toBe(true);
    expect(ok("ReportShareInput", { expiresInDays: 7 })).toBe(true);
    expect(ok("ReportShareInput", { expiresInDays: 90 })).toBe(false);
    expect(ok("ReportShareInput", { expiresInDays: 7, scope: "all" })).toBe(false);
    expect(ok("SharedReportRequest", { token })).toBe(true);
    expect(ok("SharedReportRequest", { token: "short" })).toBe(false);
    expect(ok("SharedReport", { expiresAt: "2026-12-05T12:00:00Z", report: full })).toBe(true);
  });
});

describe("contract 0.15.x-draft: export my data and delete my account (ARENA-MASTER §010, D50)", () => {
  const yaml = readFileSync(path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"), "utf8");
  const raw = parse(yaml) as {
    paths: Record<string, Record<string, { operationId?: string; security?: unknown[]; requestBody?: unknown; responses?: Record<string, { $ref?: string; headers?: unknown; content?: unknown }> }>>;
    components: { responses: Record<string, { headers?: unknown; content?: unknown }>; schemas: Record<string, unknown> };
  };
  const ops = Object.entries(raw.paths)
    .filter(([route]) => /^\/participant\/(data-export|account\/delete)$/.test(route))
    .flatMap(([route, item]) => Object.entries(item).map(([method, op]) => ({ route, method, op })));
  const text = (value: unknown) => JSON.stringify(value);
  const resolve = (r: { $ref?: string; headers?: unknown; content?: unknown }) =>
    r.$ref ? raw.components.responses[r.$ref.split("/").pop() as string] : r;
  const byId = (id: string) => ops.find((o) => o.op.operationId === id)!;
  const block = yaml.slice(yaml.indexOf("# ── Privacy: export my data"), yaml.indexOf("  /participant/data-export:"));

  it("has the two operations, every response no-store; no consent, referral or zone gate", () => {
    expect(ops.map((o) => `${o.method} ${o.op.operationId}`).sort()).toEqual(["get exportMyData", "post deleteMyAccount"]);
    for (const { op } of ops) {
      for (const [status, response] of Object.entries(op.responses ?? {}))
        expect(text(resolve(response)?.headers), `${op.operationId} ${status}`).toContain("NoStore");
      const all = text(Object.values(op.responses ?? {}).map(resolve));
      for (const gate of ["ConsentRequiredProblem", "PathwayReferralActiveProblem", "TimeZoneRequiredProblem"])
        expect(all, `${op.operationId} ${gate}`).not.toContain(gate);
      expect(Object.keys(op.responses ?? {}), op.operationId).toContain("429");
    }
  });

  it("export needs a verified email (D37) and is a neutral attachment; delete does not need one", () => {
    const exp = byId("exportMyData").op;
    expect(text(resolve(exp.responses!["403"]!))).toContain("EmailVerificationRequiredProblem");
    expect(text(exp.responses!["200"]!.headers)).toContain("ExportAttachment");
    expect(yaml).toMatch(/filename="export\.json"/);
    const del = byId("deleteMyAccount").op;
    expect(text(resolve(del.responses!["403"]!))).not.toContain("EmailVerificationRequiredProblem");
    expect(text(resolve(del.responses!["403"]!))).toContain("PasswordIncorrectProblem");
    expect(text(resolve(del.responses!["403"]!))).toContain("PermissionDeniedProblem"); // CSRF
    expect(Object.keys(del.responses ?? {}).sort()).toEqual(["204", "400", "401", "403", "429", "503"]);
  });

  it("pins one account lifecycle lock and its order for every write, the claim and the purge", () => {
    expect(block).toMatch(/ACCOUNT LIFECYCLE LOCK \(applies to the WHOLE API/);
    for (const write of ["attempt start", "consent acceptance", "the guest claim at login", "check-ins", "lapses and their", "share create and revoke", "the guest purge", "article reads", "daily picks"])
      expect(block, write).toContain(write);
    expect(block).toMatch(/account row → publication lock → subject\/grant advisory locks → other rows/);
    expect(block).toMatch(/re-checks under the lock that the account still exists\s+#\s+and the session is neither revoked nor expired/);
    expect(block).toMatch(/guest row FOR UPDATE, then the target account row FOR SHARE/);
    expect(block).toMatch(/deleteMyAccount locks the account row FOR UPDATE first/);
  });

  it("pins an explicit export inventory, one snapshot, and the exclusions with reasons", () => {
    expect(block).toMatch(/ONE read-only\s+#\s+REPEATABLE READ transaction/);
    expect(block).toMatch(/EXCLUDED, with the reason/);
    const flat = block.replace(/\s+#\s+/g, " ");
    for (const field of ["rawMatchedRuleIds", "password hash", "share token hashes", "the audit log", "mock attempts"])
      expect(flat, field).toContain(field);
    expect(block).toMatch(/Every record object is\s+#\s+closed/);
  });

  it("pins delete, the exact password budget and the restore gate", () => {
    expect(block).toMatch(/Immediate and permanent \(D50: no grace period\)/);
    expect(block).toMatch(/so every share link answers the same 404 as an unknown token/);
    expect(block).toMatch(/ONE `account\.deleted` row with NO account id, email, subject id or\s+#\s+address/);
    expect(block).toMatch(/at most 5 password\s+#\s+verifications per account per window, whatever the concurrency/);
    expect(block).toMatch(/WITHOUT verifying the password/);
    // the ledger: authoritative off-host, conditional append, one writer, recovery
    expect(block).toMatch(/Deletion ledger: AUTHORITATIVE OFF-HOST/);
    expect(block).toMatch(/accepts an append only when the caller's expected previous seq and hash equal its\s+#\s+current last entry/);
    expect(block).toMatch(/is a cache and never decides\s+#\s+anything/);
    expect(block).toMatch(/ONE serialized writer/);
    expect(block).toMatch(/lock order: account row → ledger lock/);
    expect(block).toMatch(/stable OPERATION ID/);
    expect(block).toMatch(/DURABLE append is the POINT OF NO RETURN, whether or not its answer arrives/);
    expect(block).toMatch(/resolving\s+#\s+an ID it has not committed rejects it forever/);
    expect(block).toMatch(/a lookup that merely finds no entry is never taken as an answer/);
    expect(block).toMatch(/AMBIGUOUS outcome[\s\S]*not ready until the store has resolved that operation ID/);
    expect(block).toMatch(/the store commits and the answer is dropped/);
    expect(block).toMatch(/inaccessible \(503\) until\s+#\s+readiness returns/);
    expect(block).toMatch(/has the store resolve every operation it has not committed/);
    expect(block).toMatch(/local operation journal — a file on the data volume, fsynced before sending, NOT part of\s+#\s+the database transaction/);
    expect(block).toMatch(/accepts an append only from its\s+#\s+CURRENT epoch/);
    expect(block).toMatch(/FENCES the store \(advances its epoch/);
    expect(block).toMatch(/a delayed append of the stopped writer, with its\s+#\s+local journal lost, arriving after the fence → rejected/);
    expect(block).toMatch(/reports not\s+#\s+ready \(\/health\/ready 503\)/);
    expect(block).toMatch(/The same reconciliation runs at every start BEFORE any request is accepted/);
    // the restore gate: API stopped, the whole off-host ledger applied, else refused
    expect(block).toMatch(/A restore NEVER goes straight into the live database, and runs with the API\s+#\s+STOPPED/);
    expect(block).toMatch(/reads the WHOLE\s+#\s+off-host ledger and checks its chain/);
    expect(block).toMatch(/It REFUSES/);
    expect(block).toMatch(/loss of the whole data volume, then restore of a backup\s+#\s+taken before the deletion → still deleted/);
    expect(block).toMatch(/deletion is not enabled in any build until it\s+#\s+exists/);
    // registration events survive (address budgets), account-row writers lock FOR UPDATE
    expect(block).toMatch(/Registration\s+#\s+EVENTS are NOT deleted/);
    expect(block).toMatch(/FOR UPDATE from the start for every transaction that will\s+#\s+UPDATE the account row itself/);
  });

  it("applies the referral redaction across the whole export", () => {
    expect(block).toMatch(/REFERRAL REDACTION across the WHOLE export \(D50\)/);
    expect(block).toMatch(/A\s+#\s+plan item's `source` \(it can name a rule\) is never exported/);
  });

  it("validates the shapes", () => {
    const ajv = new Ajv2020({ strict: false });
    ajv.addSchema({ $id: "m15", components: raw.components });
    const ok = (name: string, value: unknown) => ajv.validate({ $ref: `m15#/components/schemas/${name}` }, value);
    expect(ok("AccountDeleteInput", { confirm: true, password: "x" })).toBe(true);
    expect(ok("AccountDeleteInput", { confirm: true })).toBe(true); // a guest
    expect(ok("AccountDeleteInput", { confirm: false, password: "x" })).toBe(false);
    expect(ok("AccountDeleteInput", { password: "x" })).toBe(false);
    expect(ok("AccountDeleteInput", { confirm: true, password: "" })).toBe(false);
    expect(ok("AccountDeleteInput", { confirm: true, reason: "x" })).toBe(false); // no free text
    const open = { attemptId: "a1", assessmentVersionId: "assessment-v1", status: "in_progress", sex: "m", ageBand: "25_34", previousAttemptId: null, startedAt: "2026-11-20T10:00:00Z", submittedAt: null, answers: [{ itemKey: "q1", value: 3, answeredAt: "2026-11-20T10:01:00Z" }], planItems: [], result: null };
    const empty = {
      exportedAt: "2026-11-29T12:00:00Z",
      account: { name: "participant", email: "p@example.invalid", phone: null, createdAt: "2026-11-20T10:00:00Z", emailVerifiedAt: "2026-11-20T10:05:00Z", faith: null, riskReminder: false, checkInReminder: false },
      consents: [{ consentKey: "participant_privacy_notice", textVersion: "2026-11-28.1", accepted: true, acceptedAt: "2026-11-20T10:00:00Z" }],
      pathway: null,
      trackingSettings: null,
      attempts: [open],
      checkIns: [],
      lapses: [],
      exerciseSessions: [],
      emergencyUses: [],
      articleReads: [],
      dailyPicks: [],
      shares: [],
    };
    expect(ok("DataExport", empty), text(ajv.errors)).toBe(true);
    // closed at every level
    expect(ok("DataExport", { ...empty, passwordHash: "x" })).toBe(false);
    expect(ok("DataExport", { ...empty, account: { ...empty.account, passwordHash: "x" } })).toBe(false);
    expect(ok("DataExport", { ...empty, account: { ...empty.account, subjectId: "x" } })).toBe(false);
    expect(ok("DataExport", { ...empty, attempts: [{ ...open, answers: [{ ...open.answers[0], note: "x" }] }] })).toBe(false);
    expect(ok("DataExport", { ...empty, attempts: [{ ...open, rawMatchedRuleIds: [] }] })).toBe(false);
    // status, submittedAt and result move together
    expect(ok("ExportAttempt", { ...open, status: "submitted" })).toBe(false); // no result, no submittedAt
    expect(ok("ExportAttempt", { ...open, status: "submitted", submittedAt: "2026-11-20T10:30:00Z" })).toBe(false); // result null
    expect(ok("ExportAttempt", { ...open, submittedAt: "2026-11-20T10:30:00Z" })).toBe(false); // unfinished with a time
    expect(ok("ExportAttempt", { ...open, status: "abandoned" })).toBe(true);
    const referred = { attemptId: "a1", assessmentVersionId: "assessment-v1", pathwayState: "REFERRAL_ACTIVE", plan: null, referral: { ruleIds: ["R03"], texts: ["…"], urgent: false }, approvalStatus: "experimental" };
    const submitted = { ...open, status: "submitted", submittedAt: "2026-11-20T10:30:00Z", result: referred };
    expect(ok("ExportAttempt", submitted), text(ajv.errors)).toBe(true);
    expect(ok("ExportAttempt", { ...submitted, submittedAt: null })).toBe(false);
    expect(ok("ExportAttempt", { ...submitted, status: "in_progress" })).toBe(false); // unfinished with a result
    expect(ok("ExportAttempt", { ...submitted, result: { ...referred, rawMatchedRules: [] } })).toBe(false);
    const share = { id: "6f1c0e8a-3c55-4e1b-9d1f-2f6f3c7a9b10", scope: "report", createdAt: "2026-11-28T12:00:00Z", expiresAt: "2026-12-05T12:00:00Z", revokedAt: null, accessCount: 1, lastAccessedAt: "2026-11-28T13:00:00Z", opens: [{ kind: "view", outcome: "served", at: "2026-11-28T13:00:00Z" }] };
    expect(ok("DataExport", { ...empty, shares: [share] }), text(ajv.errors)).toBe(true);
    expect(ok("DataExport", { ...empty, shares: [{ ...share, tokenHash: "x" }] })).toBe(false);
    expect(ok("DataExport", { ...empty, shares: [{ ...share, opens: [{ ...share.opens[0], ip: "x" }] }] })).toBe(false);
    // referral redaction, enforced by the schema across the export
    const referralPath = { state: "REFERRAL_ACTIVE", updatedAt: "2026-11-21T10:00:00Z" };
    const pick = { id: "p1", localDate: "2026-11-22", versionId: "assessment-v1", stage: 2, faith: "islam", articleKey: "a1", createdAt: "2026-11-22T06:00:00Z" };
    const planned = { ...open, planItems: [{ phase: 1, itemIndex: 0, status: "pending" }] };
    expect(ok("DataExport", { ...empty, dailyPicks: [pick], attempts: [planned] }), text(ajv.errors)).toBe(true);
    expect(ok("DataExport", { ...empty, pathway: referralPath, dailyPicks: [pick] })).toBe(false);
    expect(ok("DataExport", { ...empty, pathway: referralPath, dailyPicks: [{ ...pick, stage: null }] }), text(ajv.errors)).toBe(true);
    expect(ok("DataExport", { ...empty, pathway: referralPath, attempts: [planned] })).toBe(false);
    expect(ok("ExportPlanItem", { phase: 1, itemIndex: 0, status: "pending", source: "rule:R03" })).toBe(false);
    // every result agrees with the export's pathway state
    const referredAttempt = { ...open, status: "submitted", submittedAt: "2026-11-20T10:30:00Z", result: { attemptId: "a1", assessmentVersionId: "assessment-v1", pathwayState: "REFERRAL_ACTIVE", plan: null, referral: { ruleIds: ["R03"], texts: ["…"], urgent: false }, approvalStatus: "experimental" } };
    expect(ok("DataExport", { ...empty, pathway: referralPath, attempts: [referredAttempt] }), text(ajv.errors)).toBe(true);
    expect(ok("DataExport", { ...empty, pathway: null, attempts: [referredAttempt] })).toBe(false);
    expect(ok("DataExport", { ...empty, pathway: { state: "SELF_GUIDED", updatedAt: "2026-11-21T10:00:00Z" }, attempts: [referredAttempt] })).toBe(false);
    expect(ok("PasswordIncorrectProblem", { type: "about:blank", title: "t", status: 403, code: "PASSWORD_INCORRECT" })).toBe(true);
  });

  it("0.15.1-draft: delete answers 503 DELETION_UNAVAILABLE before the lock while deletion is not enabled, and SERVICE_NOT_READY while reconciling", () => {
    const ajv = new Ajv2020({ strict: false });
    ajv.addSchema({ $id: "m151", components: raw.components });
    const ok = (name: string, value: unknown) => ajv.validate({ $ref: `m151#/components/schemas/${name}` }, value);
    expect(ok("DeletionUnavailableProblem", { type: "about:blank", title: "t", status: 503, code: "DELETION_UNAVAILABLE" })).toBe(true);
    expect(ok("DeletionUnavailableProblem", { type: "about:blank", title: "t", status: 503, code: "SERVICE_NOT_READY" })).toBe(false);
    expect(ok("ServiceNotReadyProblem", { type: "about:blank", title: "t", status: 503, code: "SERVICE_NOT_READY" })).toBe(true);
    const unavailable = resolve(byId("deleteMyAccount").op.responses!["503"]!);
    expect(text(unavailable)).toContain("DeletionUnavailableProblem");
    expect(text(unavailable)).toContain("ServiceNotReadyProblem");
    expect(text(unavailable)).toContain("NoStore");
    // The gate order: 400 → 503 DELETION_UNAVAILABLE → (lock) → 429 → 403 PASSWORD_INCORRECT.
    const order = block.replace(/\s*#\s*/g, " ");
    const at = (needle: string) => order.indexOf(needle);
    expect(at("→ 400 → 503 DELETION_UNAVAILABLE")).toBeGreaterThan(-1);
    expect(at("503 DELETION_UNAVAILABLE")).toBeLessThan(at("→ 429 → 403 PASSWORD_INCORRECT"));
    expect(order).toContain("no password is verified or counted");
  });

  it("0.15.1-draft: the readiness gate — every operation except health lists SERVICE_NOT_READY, before every other gate", () => {
    const all = Object.entries(raw.paths).flatMap(([route, item]) =>
      Object.entries(item)
        .filter(([method]) => ["get", "post", "put", "delete", "patch"].includes(method))
        .map(([method, op]) => ({ route, method, op })),
    );
    expect(all.length).toBeGreaterThan(70);
    for (const { route, method, op } of all) {
      const r503 = op.responses?.["503"];
      if (route.startsWith("/health/")) {
        expect(text(r503 ?? null), `${method} ${route}`).not.toContain("ServiceNotReady");
        continue;
      }
      expect(r503, `${method} ${route}`).toBeDefined();
      const resolved = resolve(r503!);
      expect(text(resolved), `${method} ${route}`).toContain("ServiceNotReadyProblem");
      expect(text((resolved as { headers?: unknown }).headers ?? null), `${method} ${route}: no-store`).toContain("NoStore");
      if (route.startsWith("/shared/")) expect(text(resolved), route).toContain("NoReferrer");
    }
    const ready = raw.components.responses.ServiceNotReady!;
    expect(text(ready)).toContain("NoStore");
    expect(text(ready)).toMatch(/BEFORE every route-specific gate/);
    // On delete, SERVICE_NOT_READY means the outcome is pending — never "nothing deleted".
    const del = text(raw.components.responses.DeletionUnavailable);
    expect(del).toMatch(/SERVICE_NOT_READY[^"]*PENDING/);
    expect(del).not.toMatch(/SERVICE_NOT_READY[^.]*nothing was deleted/);
    expect(block.replace(/\s*#\s*/g, " ")).toContain("the outcome is PENDING, not that nothing was deleted");
  });
});

describe("0.16.0-draft: recovery-plan progress (D55)", () => {
  type Op = { operationId: string; responses: Record<string, unknown> };
  const full = parse(
    readFileSync(path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"), "utf8"),
  ) as {
    paths: Record<string, Record<string, Op>>;
    components: { schemas: Record<string, unknown>; responses: Record<string, unknown> };
  };
  const source = readFileSync(
    path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
    "utf8",
  );
  const json = (value: unknown) => JSON.stringify(value);
  const read = full.paths["/assessment/plan"]!.get!;
  const write = full.paths["/assessment/attempts/{attemptId}/plan/items/{phase}/{itemIndex}"]!.put!;
  const problem = { type: "about:blank", title: "t", status: 409 };
  const item = { phase: 1, itemIndex: 0, text: "بند", status: "pending", updatedAt: "2026-11-29T10:00:00Z" };
  const counts = { total: 1, done: 0, skipped: 0, pending: 1 };
  const plan = {
    attemptId: "a1",
    assessmentVersionId: "assessment-v0",
    submittedAt: "2026-11-29T10:00:00Z",
    approvalStatus: "experimental",
    phases: [{ phase: 1, title: "المرحلة", items: [item], progress: counts }],
    progress: counts,
  };

  it("names both operations and lists every gate's response", () => {
    expect(read.operationId).toBe("getCurrentPlan");
    expect(write.operationId).toBe("setPlanItemStatus");
    expect(Object.keys(read.responses).sort()).toEqual(["200", "401", "403", "404", "409", "503"]);
    expect(Object.keys(write.responses).sort()).toEqual(["200", "400", "401", "403", "404", "409", "503"]);
    expect(json(write.responses["403"])).toContain("TrackingWriteForbidden");
  });

  it("refuses both during a referral and the write on a plan that is not current", () => {
    expect(json(read.responses["409"])).toContain("PlanReadConflict");
    expect(json(write.responses["409"])).toContain("PlanWriteConflict");
    const readConflict = json(full.components.responses.PlanReadConflict);
    const writeConflict = json(full.components.responses.PlanWriteConflict);
    expect(readConflict).toContain("PathwayReferralActiveProblem");
    expect(writeConflict).toContain("PathwayReferralActiveProblem");
    expect(writeConflict).toContain("PlanNotCurrentProblem");
    for (const conflict of [readConflict, writeConflict]) expect(conflict).toContain("NoStore");
    expect(validator("PlanNotCurrentProblem")({ ...problem, code: "PLAN_NOT_CURRENT" })).toBe(true);
    expect(validator("PlanNotCurrentProblem")({ ...problem, code: "PATHWAY_REFERRAL_ACTIVE" })).toBe(false);
  });

  it("accepts only the three statuses and nothing else in the body", () => {
    const input = validator("PlanItemStatusInput");
    for (const status of ["pending", "done", "skipped"]) expect(input({ status })).toBe(true);
    expect(input({ status: "failed" })).toBe(false);
    expect(input({ status: "done", note: "x" })).toBe(false);
    expect(input({})).toBe(false);
  });

  it("returns statuses and counts, never an item source or a rule id", () => {
    const valid = validator("ParticipantPlan");
    expect(valid(plan)).toBe(true);
    expect(valid({ ...plan, phases: [{ ...plan.phases[0], items: [{ ...item, source: "rule:R08" }] }] })).toBe(false);
    expect(valid({ ...plan, matchedRules: [] })).toBe(false);
    expect(valid({ ...plan, progress: { ...counts, percent: 100 } })).toBe(false);
  });

  it("states the current-plan, no-carry-over, idempotency and lock rules in the block", () => {
    const start = source.indexOf("# ── Recovery-plan progress");
    const block = source.slice(start, source.indexOf("/assessment/plan:", start)).replace(/\s*#\s*/g, " ");
    expect(block).toContain("CURRENT PLAN = the plan of the subject's most recently submitted attempt");
    expect(block).toContain("no status carries over from the earlier plan");
    expect(block).toContain("Setting the status an item already has is a successful no-op");
    expect(block).toContain("locks it FOR SHARE exactly as recordExerciseSession does");
    expect(block).toContain("No free text, note, reason or time is accepted or stored");
  });
});

describe("0.17.0-draft: password reset and change (D61, ARENA-014)", () => {
  type Op = { operationId: string; security?: unknown[]; responses: Record<string, unknown> };
  const source = readFileSync(
    path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
    "utf8",
  );
  const full = parse(source) as { paths: Record<string, Record<string, Op>> };
  const json = (value: unknown) => JSON.stringify(value);
  const forgot = full.paths["/auth/password/forgot"]!.post!;
  const reset = full.paths["/auth/password/reset"]!.post!;
  const change = full.paths["/auth/password"]!.put!;
  const problem = { type: "about:blank", title: "t", status: 422 };
  const password = "a sufficiently long password";

  it("names the three operations; the two for a locked-out person need no session", () => {
    expect(forgot.operationId).toBe("requestPasswordReset");
    expect(reset.operationId).toBe("resetPassword");
    expect(change.operationId).toBe("changePassword");
    expect(forgot.security).toEqual([]);
    expect(reset.security).toEqual([]);
    expect(change.security).toBeUndefined();
    expect(Object.keys(forgot.responses).sort()).toEqual(["202", "422", "429", "503"]);
    expect(Object.keys(reset.responses).sort()).toEqual(["204", "410", "422", "429", "503"]);
    expect(Object.keys(change.responses).sort()).toEqual([
      "200",
      "401",
      "403",
      "422",
      "429",
      "503",
    ]);
  });

  it("answers the request the same way for every address and never returns the address", () => {
    const pending = { expiresAt: "2026-12-01T10:15:00Z", resendAfter: "2026-12-01T10:01:00Z" };
    expect(validator("PasswordResetPending")(pending)).toBe(true);
    // No masked address, no "exists" flag: anything beyond the two times is refused.
    expect(validator("PasswordResetPending")({ ...pending, emailMasked: "a***@e***.com" })).toBe(
      false,
    );
    expect(validator("PasswordResetPending")({ ...pending, exists: true })).toBe(false);
    expect(validator("PasswordResetRequest")({ email: "a@example.invalid" })).toBe(true);
    expect(validator("PasswordResetRequest")({ email: "a@example.invalid", name: "x" })).toBe(
      false,
    );
    expect(json(forgot.responses["429"])).toContain("VerificationLocked");
  });

  it("takes a six-digit code and a policy-length password, and nothing else", () => {
    const input = { email: "a@example.invalid", code: "123456", newPassword: password };
    expect(validator("PasswordResetInput")(input)).toBe(true);
    expect(validator("PasswordResetInput")({ ...input, code: "12345" })).toBe(false);
    expect(validator("PasswordResetInput")({ ...input, code: "12345a" })).toBe(false);
    expect(validator("PasswordResetInput")({ ...input, newPassword: "short" })).toBe(false);
    expect(validator("PasswordResetInput")({ ...input, signIn: true })).toBe(false);
    expect(validator("PasswordChangeInput")({ currentPassword: "x", newPassword: password })).toBe(
      true,
    );
    expect(validator("PasswordChangeInput")({ newPassword: password })).toBe(false);
  });

  it("types the wrong-code, expired and guest refusals", () => {
    const invalid = { ...problem, code: "PASSWORD_RESET_CODE_INVALID", attemptsLeft: 4 };
    expect(validator("PasswordResetCodeInvalidProblem")(invalid)).toBe(true);
    expect(validator("PasswordResetCodeInvalidProblem")({ ...invalid, attemptsLeft: 0 })).toBe(
      false,
    );
    expect(
      validator("PasswordResetCodeInvalidProblem")({
        ...problem,
        code: "PASSWORD_RESET_CODE_INVALID",
      }),
    ).toBe(false);
    expect(
      validator("PasswordResetCodeExpiredProblem")({
        ...problem,
        code: "PASSWORD_RESET_CODE_EXPIRED",
      }),
    ).toBe(true);
    expect(validator("NotRegisteredProblem")({ ...problem, code: "NOT_REGISTERED" })).toBe(true);
    expect(json(change.responses["403"])).toContain("PasswordIncorrectProblem");
    expect(json(reset.responses["422"])).toContain("PasswordResetCodeInvalidProblem");
  });

  it("states the block rules the implementation depends on", () => {
    const block = source.slice(
      source.indexOf("Password reset and change (ARENA-014"),
      source.indexOf("  /auth/password/forgot:"),
    );
    expect(block).toContain("No email-existence signal");
    expect(block).toContain("neither is ever accepted for the other");
    expect(block).toContain("revokes every session of the account");
    expect(block).toContain("resetPassword does not sign in");
    expect(block).toContain("Never\n  #   the code, the address in clear, or either password");
    expect(block).toContain("`Cache-Control: no-store`");
  });
});

describe("0.18.0-draft: check-in removal and push reminders (D63, D64)", () => {
  type Op = { operationId: string; responses: Record<string, unknown> };
  const source = readFileSync(
    path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
    "utf8",
  );
  const full = parse(source) as { paths: Record<string, Record<string, Op>> };
  const json = (value: unknown) => JSON.stringify(value);
  const problem = { type: "about:blank", title: "t", status: 409 };
  const key = "B" + "A".repeat(86);
  const checkIn = {
    checkInId: "c1",
    versionId: "assessment-v1",
    occurredAt: "2026-12-01T09:00:00Z",
    localDate: "2026-12-01",
    craving: 3,
    mood: 4,
    triggers: [],
  };

  it("removes a check-in like a lapse, within 24 hours, with nothing to return", () => {
    const remove = full.paths["/tracking/check-ins/{checkInId}"]!.delete!;
    expect(remove.operationId).toBe("deleteCheckIn");
    expect(Object.keys(remove.responses).sort()).toEqual(["204", "401", "403", "404", "409", "503"]);
    expect(json(remove.responses["409"])).toContain("CheckInLockedProblem");
    expect(validator("CheckInLockedProblem")({ ...problem, code: "CHECK_IN_LOCKED" })).toBe(true);
    expect(validator("CheckInLockedProblem")({ ...problem, code: "LAPSE_LOCKED" })).toBe(false);
  });

  it("keeps a check-in without deletableUntil valid, so a server before 0.18 still conforms", () => {
    expect(validator("CheckIn")(checkIn)).toBe(true);
    expect(validator("CheckIn")({ ...checkIn, deletableUntil: "2026-12-02T09:00:00Z" })).toBe(true);
    expect(validator("CheckIn")({ ...checkIn, deletableUntil: 86_400 })).toBe(false);
  });

  it("names the three push operations and their responses", () => {
    const getKey = full.paths["/participant/push/key"]!.get!;
    const subscribe = full.paths["/participant/push/subscription"]!.put!;
    const unsubscribe = full.paths["/participant/push/subscription"]!.delete!;
    expect(getKey.operationId).toBe("getPushKey");
    expect(subscribe.operationId).toBe("putPushSubscription");
    expect(unsubscribe.operationId).toBe("deletePushSubscription");
    expect(Object.keys(subscribe.responses).sort()).toEqual(["204", "400", "401", "403", "409", "503"]);
    // A device can always be removed: no consent gate on unsubscribe.
    expect(Object.keys(unsubscribe.responses)).not.toContain("409");
    expect(json(getKey.responses["503"])).toContain("PushUnavailableProblem");
  });

  it("accepts only an https endpoint and base64url keys, and nothing else", () => {
    const subscription = {
      endpoint: "https://push.example.invalid/abc",
      keys: { p256dh: key, auth: "A".repeat(22) },
    };
    expect(validator("PushSubscriptionInput")(subscription)).toBe(true);
    expect(validator("PushSubscriptionInput")({ ...subscription, endpoint: "http://push.example.invalid/abc" })).toBe(false);
    expect(validator("PushSubscriptionInput")({ ...subscription, expirationTime: null })).toBe(false);
    expect(validator("PushSubscriptionInput")({ ...subscription, keys: { p256dh: key } })).toBe(false);
    expect(validator("PushSubscriptionRemoval")({ endpoint: subscription.endpoint })).toBe(true);
    expect(validator("PushKey")({ publicKey: key })).toBe(true);
    expect(validator("PushKey")({ publicKey: "short" })).toBe(false);
    expect(validator("PushUnavailableProblem")({ ...problem, status: 503, code: "PUSH_UNAVAILABLE" })).toBe(true);
  });

  it("states that a push carries no content and that there are no email reminders", () => {
    const block = source.slice(
      source.indexOf("Push reminders (ARENA-016"),
      source.indexOf("  /participant/push/key:"),
    );
    expect(block).toContain("WITH NO PAYLOAD");
    expect(block).toContain("no topic word, no\n  #   reminder kind, no time, no count");
    expect(block).toContain("nothing is sent while the subscribed account's pathway is REFERRAL_ACTIVE");
    expect(block).toContain("No email reminders and no SMS (D64)");
    expect(block).toContain("never logged, never returned by any operation, deleted with the\n  #   account");
  });
});
