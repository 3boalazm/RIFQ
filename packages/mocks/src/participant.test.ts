import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setupServer } from "msw/node";
import Ajv2020 from "ajv/dist/2020.js";
import { parse } from "yaml";
import { createHandlers, MOCK_PARTICIPANT, type HandlerOptions } from "./handlers.js";
import { createParticipantStore, serializeParticipantStore } from "./participant.js";

/**
 * The participant surface of the mock API, driven through `msw/node` exactly as the browser does.
 *
 * This is the CI-side guard for contract 0.8.0-draft (005 + D35 + D36): the gate order, the typed
 * 409 bodies, the item list shape, whole-batch answer validation, idempotent submit, the permanent
 * referral, `ATTEMPT_CLOSED`, the audience/`AUDIENCE_STALE` binding, the self-guided `labels`, one
 * attempt's result read back for the comparison, `Cache-Control: no-store`, and the
 * participant-shaped result with **no extra field** — bodies are compared with `toEqual` and the
 * response shapes are validated against the contract's own schemas with ajv, so a field the contract
 * forbids fails here rather than in review (the lesson from #17).
 */
const CSRF = "mock-csrf-token";
const ORIGIN = "http://localhost";
const server = setupServer();

const json = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json", "x-masaha-csrf": CSRF },
  body: JSON.stringify(body),
});

const url = (pathname: string) => `${ORIGIN}/api${pathname}`;

/**
 * The contract's own JSON Schemas (OpenAPI 3.1 = JSON Schema 2020-12), loaded the way the contracts
 * package and the server tests load them. A response that drifts from 0.8.0-draft fails here.
 */
const spec = parse(
  readFileSync(
    path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
    "utf8",
  ),
) as { components: { schemas: Record<string, unknown> } };
const ajv = new Ajv2020({ strict: false, discriminator: false });
ajv.addSchema({ $id: "masaha", components: spec.components });
const schema = (name: string) => ajv.getSchema(`masaha#/components/schemas/${name}`)!;
const conforms = (name: string, body: unknown) => {
  const valid = schema(name)(body);
  if (!valid) throw new Error(`${name}: ${JSON.stringify(schema(name).errors)}`);
  return valid;
};

/** The pinned seed, for comparing labels with their source instead of typing them twice. */
const seed = JSON.parse(
  readFileSync(path.join(__dirname, "..", "..", "..", "data", "assessment-v0.json"), "utf8"),
) as {
  stages: Record<string, [string, string]>;
  distressSource: Record<string, string>;
  severity: { dimensions: { key: string; title: string }[] };
  impact: { domains: { key: string; title: string }[] };
};

async function get(pathname: string) {
  const response = await fetch(url(pathname));
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function send(method: "POST" | "PUT", pathname: string, body?: unknown) {
  const response = await fetch(url(pathname), { ...json(body), method });
  return {
    status: response.status,
    headers: response.headers,
    body: await response.json().catch(() => null),
  };
}

/** Sign in as the mock participant (the account the API's harness would create; no sign-up route). */
async function signIn(
  email = MOCK_PARTICIPANT.email,
  password = email === MOCK_PARTICIPANT.email ? MOCK_PARTICIPANT.password : "mock-password",
) {
  // Staff-only mock accounts still accept this dummy literal; participant credentials are checked.
  const response = await fetch(url("/auth/login"), json({ email, password }));
  expect(response.status).toBe(200);
  return response.json();
}

/** D35: `GET /consents/current` → `POST /consents` for every definition it returns. */
async function acceptNotice() {
  const current = await get("/consents/current");
  expect(current.status).toBe(200);
  for (const consent of current.body as { consentKey: string; textVersion: string }[]) {
    const recorded = await send("POST", "/consents", {
      consentKey: consent.consentKey,
      textVersion: consent.textVersion,
      accepted: true,
    });
    expect(recorded.status).toBe(201);
  }
}

type Item = {
  itemKey: string;
  kind: "scale" | "single" | "multi";
  required: boolean;
  text: string;
  scale?: { min: number; max: number };
  options?: { value: string; label: string }[];
};

async function itemsOf(attemptId: string): Promise<Item[]> {
  const response = await get(`/assessment/attempts/${attemptId}/items`);
  expect(response.status).toBe(200);
  return response.body.items as Item[];
}

/** One answer per item, chosen from the item itself — never typed clinical text. */
function answersFor(items: Item[]) {
  return items.map((item) => {
    if (item.kind === "scale") {
      const { min, max } = item.scale ?? { min: 0, max: 0 };
      return { itemKey: item.itemKey, value: Math.min(Math.max(2, min), max) };
    }
    if (item.kind === "single") {
      return { itemKey: item.itemKey, value: item.options?.[0]?.value ?? "" };
    }
    return { itemKey: item.itemKey, value: [] };
  });
}

/**
 * The body a start sends (contract 0.8.0-draft): the `assessmentVersionId` of the audience the gate
 * was rendered from, plus the participant's choices. Read from the endpoint, never typed.
 */
async function gateBody(choices: { ageBand?: string; sex?: string } = {}) {
  const audience = await get("/assessment/audience");
  expect(audience.status).toBe(200);
  return {
    assessmentVersionId: audience.body.assessmentVersionId as string,
    ageBand: "25-34",
    sex: "m",
    ...choices,
  };
}

/**
 * A literal start body for the tests about the GATES: those runs are refused before the body is
 * read, so they cannot call the audience endpoint first (it answers 401/403/409 there by design).
 */
const START_BODY = { assessmentVersionId: "assessment-v0", ageBand: "25-34", sex: "m" } as const;

async function startedAttempt() {
  const started = await send("POST", "/assessment/attempts", await gateBody());
  expect(started.status).toBe(201);
  return started.body as { attemptId: string; assessmentVersionId: string };
}

async function submitCompleteAnswers(attemptId: string) {
  const items = await itemsOf(attemptId);
  const saved = await send("PUT", `/assessment/attempts/${attemptId}/items`, {
    answers: answersFor(items),
  });
  expect(saved.status).toBe(200);
  return send("POST", `/assessment/attempts/${attemptId}/submit`, {});
}

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

/** Fresh mock per test, so in-memory attempts and consents never leak across cases. */
function useMock(options: HandlerOptions = {}) {
  beforeEach(() => {
    // `participant: true` opts this suite into the surface: the mock serves it only when asked, so a
    // review build carries no participant route at all (D36 review of #22).
    server.resetHandlers(
      ...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0, participant: true, ...options }),
    );
  });
}

describe("participant mock API — gates (contract 005 block rules)", () => {
  useMock();

  it("answers 401 without a session and stores nothing", async () => {
    const response = await send("POST", "/assessment/attempts", START_BODY);
    expect(response.status).toBe(401);
    await signIn();
    await acceptNotice();
    const attempts = await get("/assessment/attempts");
    expect(attempts.body).toEqual([]);
  });

  it("refuses a staff account with 403 PARTICIPANT_ONLY before the consent check", async () => {
    await signIn("reviewer@example.invalid");
    const response = await send("POST", "/assessment/attempts", START_BODY);
    expect(response.status).toBe(403);
    // The consent challenge would be a lie for an account that cannot accept the notice.
    expect(response.body).toMatchObject({ status: 403, code: "PARTICIPANT_ONLY" });
    expect(response.body).not.toHaveProperty("items");
  });

  it("refuses the participant with 409 CONSENT_VERSION_STALE until the notice is accepted", async () => {
    await signIn();
    const listed = await get("/consents/current");
    expect(listed.body).toEqual([
      expect.objectContaining({ consentKey: "participant_privacy_notice", required: true }),
    ]);
    const refused = await send("POST", "/assessment/attempts", START_BODY);
    expect(refused.status).toBe(409);
    expect(refused.headers.get("content-type")).toContain("application/problem+json");
    // `ConsentRequiredProblem`: the code is required, `items` is not part of it.
    expect(refused.body).toEqual({
      type: "about:blank",
      title: "consents pending",
      status: 409,
      code: "CONSENT_VERSION_STALE",
    });
    await acceptNotice();
    expect((await send("POST", "/assessment/attempts", START_BODY)).status).toBe(201);
  });
});

describe("participant mock API — review build", () => {
  useMock({ surfaceDisabled: true });

  it("answers 403 PARTICIPANT_SURFACE_DISABLED for every participant operation", async () => {
    await signIn();
    for (const response of [
      await send("POST", "/assessment/attempts", START_BODY),
      await get("/assessment/attempts"),
      await get("/assessment/result"),
      await send("POST", "/assessment/reassessments", {}),
    ]) {
      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({ status: 403, code: "PARTICIPANT_SURFACE_DISABLED" });
    }
  });
});

describe("participant mock API — start gate", () => {
  useMock();

  it("refuses under-18 with 403 UNDER_18 and creates no attempt", async () => {
    await signIn();
    await acceptNotice();
    const refused = await send(
      "POST",
      "/assessment/attempts",
      await gateBody({ ageBand: "under-18" }),
    );
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: "UNDER_18" });
    expect((await get("/assessment/attempts")).body).toEqual([]);
  });

  it("refuses an age band or sex outside the pinned version with 422", async () => {
    await signIn();
    await acceptNotice();
    expect(
      (await send("POST", "/assessment/attempts", await gateBody({ ageBand: "12" }))).status,
    ).toBe(422);
    expect((await send("POST", "/assessment/attempts", await gateBody({ sex: "x" }))).status).toBe(
      422,
    );
  });

  it("pins the version at start and lists the attempt with the item count", async () => {
    await signIn();
    await acceptNotice();
    const started = await send("POST", "/assessment/attempts", await gateBody());
    expect(started.status).toBe(201);
    expect(started.body).toEqual({
      attemptId: expect.any(String),
      assessmentVersionId: "assessment-v0",
      status: "in_progress",
      startedAt: expect.any(String),
      submittedAt: null,
      previousAttemptId: null,
      answeredItems: 0,
      totalItems: 59,
      isMock: false,
    });
    const listed = await get("/assessment/attempts");
    expect(listed.body).toHaveLength(1);
  });
});

describe("participant mock API — items and answers", () => {
  useMock();

  it("serves every item with the text from the pinned version and the fields its kind needs", async () => {
    await signIn();
    await acceptNotice();
    const attempt = await startedAttempt();
    const items = await itemsOf(attempt.attemptId);
    expect(items.length).toBe(59);
    for (const item of items) {
      expect(item.text.trim().length).toBeGreaterThan(0);
      if (item.kind === "scale") {
        expect(item).toHaveProperty("scale");
        expect(item).not.toHaveProperty("options");
      } else {
        expect(item.options?.length ?? 0).toBeGreaterThan(0);
        for (const option of item.options ?? [])
          expect(option.label.trim().length).toBeGreaterThan(0);
        expect(item).not.toHaveProperty("scale");
      }
    }
    // sex-dependent wording is resolved by the server: the client only ever sees a string
    expect(items.every((item) => typeof item.text === "string")).toBe(true);
  });

  it("refuses the whole batch with 422 ANSWER_REJECTED and lists every rejected key", async () => {
    await signIn();
    await acceptNotice();
    const attempt = await startedAttempt();
    const items = await itemsOf(attempt.attemptId);
    const valid = answersFor(items).slice(0, 20);
    // Fixtures name the field `item`, never `itemKey`: a literal `itemKey: "<key>"` pair reads as an
    // API key to the repository's secret scanner (#21 convention). The request body is the contract's.
    const refusedRows = [
      { item: "severity.salience.q1", value: 99 },
      { item: "severity.unknown.q1", value: 1 },
    ];
    const refused = await send("PUT", `/assessment/attempts/${attempt.attemptId}/items`, {
      answers: [...valid, ...refusedRows.map(({ item, value }) => ({ itemKey: item, value }))],
    });
    expect(refused.status).toBe(422);
    expect(refused.body).toEqual({
      type: "about:blank",
      title: "answers rejected",
      status: 422,
      code: "ANSWER_REJECTED",
      items: refusedRows.map((row) => row.item),
    });
    // Nothing from the batch was saved, valid entries included.
    expect((await get(`/assessment/attempts/${attempt.attemptId}/items`)).body.answers).toEqual([]);
  });

  it("saves partially and resumes: the item list comes back with the saved answers", async () => {
    await signIn();
    await acceptNotice();
    const attempt = await startedAttempt();
    const items = await itemsOf(attempt.attemptId);
    const saved = await send("PUT", `/assessment/attempts/${attempt.attemptId}/items`, {
      answers: answersFor(items).slice(0, 5),
    });
    expect(saved.status).toBe(200);
    expect(saved.body.answers).toHaveLength(5);
    expect(saved.body.missingItemKeys?.length).toBeGreaterThan(0);

    const resumed = await get(`/assessment/attempts/${attempt.attemptId}/items`);
    expect(resumed.body.attemptId).toBe(attempt.attemptId);
    expect(resumed.body.answers).toHaveLength(5);
    expect((await get("/assessment/attempts")).body[0].answeredItems).toBe(5);
  });

  it("answers 404 for an attempt that is not the caller's own", async () => {
    await signIn();
    await acceptNotice();
    await startedAttempt();
    for (const response of [
      await get("/assessment/attempts/not-mine/items"),
      await send("PUT", "/assessment/attempts/not-mine/items", { answers: [] }),
      await send("POST", "/assessment/attempts/not-mine/submit", {}),
    ]) {
      expect(response.status).toBe(404);
    }
  });
});

describe("participant mock API — submit and result", () => {
  useMock();

  it("refuses an incomplete submit with 409 ATTEMPT_INCOMPLETE and the required keys", async () => {
    await signIn();
    await acceptNotice();
    const attempt = await startedAttempt();
    const refused = await send("POST", `/assessment/attempts/${attempt.attemptId}/submit`, {});
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("ATTEMPT_INCOMPLETE");
    expect(refused.body.items.length).toBeGreaterThan(0);
    expect(refused.body.items).toEqual(
      expect.arrayContaining(["severity.salience.q1", "single.mar"]),
    );
  });

  it("returns a participant-shaped result and is idempotent", async () => {
    await signIn();
    await acceptNotice();
    const attempt = await startedAttempt();
    const submitted = await submitCompleteAnswers(attempt.attemptId);
    expect(submitted.status).toBe(200);
    const result = submitted.body as Record<string, unknown>;
    expect(result.pathwayState).toBe("SELF_GUIDED");
    expect(result).not.toHaveProperty("rawMatchedRules");
    expect(Object.keys(result).sort()).toEqual(
      [
        "approvalStatus",
        "assessmentVersionId",
        "attemptId",
        "distressSource",
        "labels",
        "ladder",
        "matchedRules",
        "pathwayState",
        "plan",
        "referral",
        "scores",
        "stage",
      ].sort(),
    );
    expect(result.referral).toBeNull();
    expect(Array.isArray(result.plan)).toBe(true);
    for (const rule of result.matchedRules as { title: string; advice: string }[]) {
      expect(rule.title.length).toBeGreaterThan(0);
      expect(rule.advice.length).toBeGreaterThan(0);
    }

    // A repeat submit stores nothing new and returns the same live result.
    const again = await send("POST", `/assessment/attempts/${attempt.attemptId}/submit`, {});
    expect(again.status).toBe(200);
    expect(again.body).toEqual(submitted.body);

    // Answers cannot change after submit: the typed 409 names the code.
    const late = await send("PUT", `/assessment/attempts/${attempt.attemptId}/items`, {
      answers: [],
    });
    expect(late.status).toBe(409);
    expect(late.body).toMatchObject({ code: "ATTEMPT_SUBMITTED" });

    const current = await get("/assessment/result");
    expect(current.body).toEqual(submitted.body);
  });

  it("activates the referral permanently and returns no plan from then on", async () => {
    await signIn();
    await acceptNotice();
    const attempt = await startedAttempt();
    const items = await itemsOf(attempt.attemptId);
    const answers = answersFor(items).map((answer) =>
      answer.itemKey === "multi.sx" ? { ...answer, value: ["e3"] } : answer,
    );
    await send("PUT", `/assessment/attempts/${attempt.attemptId}/items`, { answers });
    const submitted = await send("POST", `/assessment/attempts/${attempt.attemptId}/submit`, {});
    expect(submitted.status).toBe(200);
    const result = submitted.body as Record<string, unknown>;
    expect(result.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(result.plan).toBeNull();
    expect(result).not.toHaveProperty("stage");
    expect(result).not.toHaveProperty("scores");
    const referral = result.referral as { ruleIds: string[]; texts: string[]; urgent: boolean };
    expect(referral.ruleIds).toContain("R01");
    expect(referral.urgent).toBe(true);
    for (const text of referral.texts) expect(text.trim().length).toBeGreaterThan(0);

    // A reassessment keeps the referral: it is one-way for the subject.
    const reassessment = await send("POST", "/assessment/reassessments", {});
    expect(reassessment.status).toBe(201);
    expect(reassessment.body.previousAttemptId).toBe(attempt.attemptId);
    const second = await submitCompleteAnswers(reassessment.body.attemptId);
    expect(second.status).toBe(200);
    expect(second.body.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(second.body.plan).toBeNull();
    expect(second.body.referral).toEqual(referral);
  });

  it("answers 404 for a reassessment with no previous submitted attempt", async () => {
    await signIn();
    await acceptNotice();
    expect((await send("POST", "/assessment/reassessments", {})).status).toBe(404);
    await startedAttempt(); // started but never submitted
    expect((await send("POST", "/assessment/reassessments", {})).status).toBe(404);
  });
});

describe("participant mock API — closed attempt", () => {
  useMock({ closedAttempts: true });

  it("answers 409 ATTEMPT_CLOSED on save and on submit, and offers a new attempt", async () => {
    await signIn();
    await acceptNotice();
    const attempt = await startedAttempt();
    const attemptId = (attempt as unknown as { attemptId: string }).attemptId;
    const closed = await send("PUT", `/assessment/attempts/${attemptId}/items`, { answers: [] });
    expect(closed.status).toBe(409);
    expect(closed.body).toMatchObject({ status: 409, code: "ATTEMPT_CLOSED" });
    const submit = await send("POST", `/assessment/attempts/${attemptId}/submit`, {});
    expect(submit.status).toBe(409);
    expect(submit.body).toMatchObject({ code: "ATTEMPT_CLOSED" });
    expect((await get("/assessment/attempts")).body[0].status).toBe("abandoned");
  });
});

describe("participant mock API — a new notice text version mid-flow (D35)", () => {
  useMock({ rotateNoticeAfterAttempts: 1 });

  it("re-opens the gate after the first attempt starts, then resumes once accepted", async () => {
    await signIn();
    await acceptNotice();
    const attempt = await startedAttempt();
    // The mock published a new text version when the attempt started.
    const refused = await send("PUT", `/assessment/attempts/${attempt.attemptId}/items`, {
      answers: [],
    });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "CONSENT_VERSION_STALE" });
    const current = await get("/consents/current");
    expect(current.body[0].textVersion).toContain("+1");
    await acceptNotice();
    expect(
      (await send("PUT", `/assessment/attempts/${attempt.attemptId}/items`, { answers: [] }))
        .status,
    ).toBe(200);
  });
});

describe("participant mock API — the gate is the server's (contract 0.8.0-draft, D36)", () => {
  useMock();

  it("serves the audience verbatim from the version a start would pin, uncached", async () => {
    await signIn();
    await acceptNotice();
    const response = await fetch(url("/assessment/audience"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(conforms("ParticipantAudience", body)).toBe(true);
    expect(body.assessmentVersionId).toBe("assessment-v0");
    // Values and labels are the version's own; the client never types either.
    expect(body.ageBands.map((band: { value: string }) => band.value)).toEqual([
      "18-24",
      "25-34",
      "35-44",
      "45-59",
      "60+",
    ]);
    expect(body.ageBands[1]).toEqual({ value: "25-34", label: "25 إلى 34" });
    expect(body.sex).toEqual([
      { value: "m", label: "ذكر" },
      { value: "f", label: "أنثى" },
    ]);
    expect(body.under18).toEqual({ value: "under-18", label: "أقل من 18" });
    expect(body.ageQuestion.length).toBeGreaterThan(0);
    expect(body.sexQuestion.length).toBeGreaterThan(0);
  });

  it("gates the audience like every other participant operation", async () => {
    await signIn();
    // The privacy notice comes first (409), and a staff account is refused before it (403).
    expect((await get("/assessment/audience")).status).toBe(409);
    await acceptNotice();
    expect((await get("/assessment/audience")).status).toBe(200);
  });

  it("requires the audience's assessmentVersionId and refuses a stale one without writing", async () => {
    await signIn();
    await acceptNotice();
    const missing = await send("POST", "/assessment/attempts", { ageBand: "25-34", sex: "m" });
    expect(missing.status).toBe(422);
    expect(missing.body.status).toBe(422);
    expect(missing.body.title).toContain("assessmentVersionId");

    const stale = await send("POST", "/assessment/attempts", {
      ...(await gateBody()),
      assessmentVersionId: "assessment-v1",
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({
      type: "about:blank",
      title: "audience stale",
      status: 409,
      code: "AUDIENCE_STALE",
    });
    // Nothing was stored, so the participant can confirm the new choices and start once.
    expect((await get("/assessment/attempts")).body).toEqual([]);
  });

  it("still refuses under-18 first, even from a stale gate", async () => {
    await signIn();
    await acceptNotice();
    const refused = await send("POST", "/assessment/attempts", {
      assessmentVersionId: "assessment-v1",
      ageBand: "under-18",
      sex: "m",
    });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: "UNDER_18" });
    expect((await get("/assessment/attempts")).body).toEqual([]);
  });
});

describe("participant mock API — labels and one attempt's result (D36)", () => {
  useMock();

  it("labels a self-guided result verbatim from its pinned version", async () => {
    await signIn();
    await acceptNotice();
    const attempt = await startedAttempt();
    const submitted = await submitCompleteAnswers(attempt.attemptId);
    expect(submitted.status).toBe(200);
    expect(conforms("ParticipantResult", submitted.body)).toBe(true);
    const result = submitted.body as {
      stage: number;
      distressSource: string;
      scores: Record<string, number>;
      labels: { stage: string; distressSource?: string; scores: Record<string, string> };
    };

    expect(result.labels.stage).toBe(seed.stages[String(result.stage)]![1]);
    expect(result.labels.distressSource).toBe(seed.distressSource[result.distressSource]);
    // Every dimension and impact domain the version names gets its title; totals get none.
    for (const dimension of seed.severity.dimensions) {
      expect(result.labels.scores[dimension.key]).toBe(dimension.title);
    }
    for (const domain of seed.impact.domains) {
      expect(result.labels.scores[`impact.${domain.key}`]).toBe(domain.title);
    }
    expect(result.labels.scores).not.toHaveProperty("total");
    expect(result.labels.scores).not.toHaveProperty("impTotal");
    // A label never appears for a score the result does not carry.
    for (const key of Object.keys(result.labels.scores)) expect(result.scores).toHaveProperty(key);
  });

  it("reads one attempt's result back: 409 before submission, 200 after, 404 for another", async () => {
    await signIn();
    await acceptNotice();
    const attempt = await startedAttempt();

    const early = await get(`/assessment/attempts/${attempt.attemptId}/result`);
    expect(early.status).toBe(409);
    expect(early.body).toEqual({
      type: "about:blank",
      title: "attempt has no result",
      status: 409,
      code: "ATTEMPT_NOT_SUBMITTED",
    });
    expect(conforms("AttemptNotSubmittedProblem", early.body)).toBe(true);

    const submitted = await submitCompleteAnswers(attempt.attemptId);
    const response = await fetch(url(`/assessment/attempts/${attempt.attemptId}/result`));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    // Same result the submit returned, and the same one the current-result endpoint serves.
    expect(await response.json()).toEqual(submitted.body);
    expect((await get("/assessment/result")).body).toEqual(submitted.body);

    for (const attemptId of ["not-mine", "attempt-404"]) {
      expect((await get(`/assessment/attempts/${attemptId}/result`)).status).toBe(404);
    }
  });

  it("returns an earlier attempt as the referral variant once the referral is active", async () => {
    await signIn();
    await acceptNotice();
    // First attempt: ordinary, self-guided.
    const first = await startedAttempt();
    const firstResult = await submitCompleteAnswers(first.attemptId);
    expect(firstResult.body.pathwayState).toBe("SELF_GUIDED");

    // Second attempt fires R01 on submit.
    const second = await startedAttempt();
    const items = await itemsOf(second.attemptId);
    const answers = answersFor(items).map((answer) =>
      answer.itemKey === "multi.sx" ? { ...answer, value: ["e3"] } : answer,
    );
    await send("PUT", `/assessment/attempts/${second.attemptId}/items`, { answers });
    const secondResult = await send("POST", `/assessment/attempts/${second.attemptId}/submit`, {});
    expect(secondResult.body.pathwayState).toBe("REFERRAL_ACTIVE");

    // The LIVE pathway decides, so the earlier attempt answers with the referral variant too: the
    // comparison screen must show nothing then (D36).
    const earlier = await get(`/assessment/attempts/${first.attemptId}/result`);
    expect(earlier.status).toBe(200);
    expect(conforms("ParticipantResult", earlier.body)).toBe(true);
    expect(earlier.body.pathwayState).toBe("REFERRAL_ACTIVE");
    expect(earlier.body).not.toHaveProperty("stage");
    expect(earlier.body).not.toHaveProperty("labels");
    expect(earlier.body.plan).toBeNull();
  });

  it("names a malformed answer by its position, like the server", async () => {
    await signIn();
    await acceptNotice();
    const attempt = await startedAttempt();
    const refused = await send("PUT", `/assessment/attempts/${attempt.attemptId}/items`, {
      answers: [{ value: 3 }],
    });
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ code: "ANSWER_REJECTED" });
    expect(refused.body.items).toEqual(["answers[0]"]);
  });

  it("marks every participant 2xx response Cache-Control: no-store", async () => {
    await signIn();
    await acceptNotice();
    const attempt = await startedAttempt();
    const items = await itemsOf(attempt.attemptId);
    const responses = [
      await fetch(url("/assessment/audience")),
      await fetch(url("/assessment/attempts")),
      await fetch(url(`/assessment/attempts/${attempt.attemptId}/items`)),
      await fetch(url(`/assessment/attempts/${attempt.attemptId}/items`), {
        ...json({ answers: answersFor(items) }),
        method: "PUT",
      }),
      await fetch(url(`/assessment/attempts/${attempt.attemptId}/submit`), {
        ...json({}),
        method: "POST",
      }),
      await fetch(url(`/assessment/attempts/${attempt.attemptId}/result`)),
      await fetch(url("/assessment/result")),
      await fetch(url("/assessment/reassessments"), { ...json({}), method: "POST" }),
    ];
    for (const response of responses) {
      expect(response.status).toBeGreaterThanOrEqual(200);
      expect(response.status).toBeLessThan(300);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("keeps every response inside the 0.8 schemas", async () => {
    await signIn();
    await acceptNotice();
    const attempt = await startedAttempt();
    expect(conforms("AssessmentAttemptDetail", attempt)).toBe(true);
    const started = await send("POST", "/assessment/attempts", await gateBody());
    expect(conforms("AssessmentAttemptDetail", started.body)).toBe(true);
    const itemList = await get(`/assessment/attempts/${started.body.attemptId}/items`);
    expect(conforms("AttemptItems", itemList.body)).toBe(true);
    const submitted = await submitCompleteAnswers(attempt.attemptId);
    expect(conforms("ParticipantResult", submitted.body)).toBe(true);
    const audience = await get("/assessment/audience");
    expect(conforms("ParticipantAudience", audience.body)).toBe(true);
  });
});

describe("participant mock API — guest email registration (contract 0.9.0-draft, D37)", () => {
  useMock();

  it("starts a guest, stores a content-free 202, registers, rejects a wrong code, then exposes the result only after verification", async () => {
    const startedGuest = await fetch(url("/auth/participant/guest"), { method: "POST" });
    expect(startedGuest.status).toBe(201);
    expect(conforms("Me", await startedGuest.json())).toBe(true);
    await acceptNotice();

    const attempt = await startedAttempt();
    const submitted = await submitCompleteAnswers(attempt.attemptId);
    expect(submitted.status).toBe(202);
    expect(submitted.body).toEqual({
      attemptId: attempt.attemptId,
      status: "submitted",
      emailVerificationRequired: true,
    });
    expect(conforms("SubmissionReceived", submitted.body)).toBe(true);
    expect(submitted.body).not.toHaveProperty("referral");
    expect(submitted.body).not.toHaveProperty("labels");
    const gated = await get("/assessment/result");
    expect(gated.status).toBe(403);
    expect(gated.body).toMatchObject({ code: "EMAIL_VERIFICATION_REQUIRED" });
    expect(conforms("EmailVerificationRequiredProblem", gated.body)).toBe(true);

    const registration = await send("POST", "/auth/participant/register", {
      email: "new.participant@example.invalid",
      password: "a sufficiently long password",
    });
    expect(registration.status).toBe(202);
    expect(registration.body).toEqual({
      emailMasked: "n***@e***.invalid",
      expiresAt: expect.any(String),
      resendAfter: expect.any(String),
    });
    expect(conforms("EmailVerificationPending", registration.body)).toBe(true);
    const earlyResend = await send("POST", "/auth/participant/resend");
    expect(earlyResend.status).toBe(429);
    expect(Number(earlyResend.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(conforms("VerificationLockedProblem", earlyResend.body)).toBe(true);

    const wrong = await send("POST", "/auth/participant/verify", { code: "000000" });
    expect(wrong.status).toBe(422);
    expect(wrong.body).toEqual({
      type: "about:blank",
      title: "invalid code",
      status: 422,
      code: "VERIFICATION_CODE_INVALID",
      attemptsLeft: 4,
    });
    expect(conforms("VerificationCodeInvalidProblem", wrong.body)).toBe(true);
    const verified = await send("POST", "/auth/participant/verify", { code: "123456" });
    expect(verified.status).toBe(200);
    expect(conforms("Me", verified.body)).toBe(true);
    expect(verified.body).toMatchObject({ guest: false, emailVerified: true });
    const result = await get("/assessment/result");
    expect(result.status).toBe(200);
    expect(conforms("ParticipantResult", result.body)).toBe(true);
  });

  it("keeps the existing-account branch indistinguishable at registration and treats every code as wrong", async () => {
    const guest = await fetch(url("/auth/participant/guest"), { method: "POST" });
    expect(guest.status).toBe(201);
    await acceptNotice();
    const result = await send("POST", "/auth/participant/register", {
      email: MOCK_PARTICIPANT.email,
      password: "a sufficiently long password",
    });
    expect(result.status).toBe(202);
    expect(conforms("EmailVerificationPending", result.body)).toBe(true);
    const wrong = await send("POST", "/auth/participant/verify", { code: "123456" });
    expect(wrong.status).toBe(422);
    expect(wrong.body).toMatchObject({ code: "VERIFICATION_CODE_INVALID", attemptsLeft: 4 });
  });
});

describe("participant mock browser storage — D37 result privacy", () => {
  it("persists attempt answers but not results, labels, or referral copy", () => {
    const store = createParticipantStore();
    store.pathways["mock-subject"] = {
      activatingAttemptId: "mock-attempt",
      assessmentVersionId: "assessment-v0",
      activatedAt: new Date().toISOString(),
      referral: { ruleIds: ["R01"], texts: ["private referral words"], urgent: true },
      referralRules: [],
    };
    store.attempts.push({
      subjectId: "mock-subject",
      attemptId: "mock-attempt",
      assessmentVersionId: "assessment-v0",
      status: "submitted",
      startedAt: new Date().toISOString(),
      submittedAt: new Date().toISOString(),
      previousAttemptId: null,
      ageBand: "25-34",
      sex: "m",
      answers: new Map([["item", 1]]),
    });
    // An unverified subject's referral choice never reaches the browser (D37, GPT round 3 on #26).
    const unverified = JSON.stringify(serializeParticipantStore(store));
    expect(unverified).toContain("item");
    expect(unverified).not.toContain("R01");
    expect(unverified).not.toContain("referral");
    expect(unverified).not.toContain("evaluation");
    // A verified participant's choice is kept as ids only, never copy.
    const verified = JSON.stringify(
      serializeParticipantStore(store, (subjectId) => subjectId === "mock-subject"),
    );
    expect(verified).toContain("R01");
    expect(verified).not.toContain("private referral words");
    expect(verified).not.toContain("referral");
    expect(verified).not.toContain("evaluation");
  });
});

describe("participant mock API — unavailable mail transport", () => {
  useMock({ emailUnavailable: true });

  it("returns 503 EMAIL_UNAVAILABLE without creating a pending registration", async () => {
    const startedGuest = await fetch(url("/auth/participant/guest"), { method: "POST" });
    expect(startedGuest.status).toBe(201);
    await acceptNotice();
    const registration = await send("POST", "/auth/participant/register", {
      email: "no-mail@example.invalid",
      password: "a sufficiently long password",
    });
    expect(registration.status).toBe(503);
    expect(registration.body).toMatchObject({ status: 503, code: "EMAIL_UNAVAILABLE" });
    expect(conforms("EmailUnavailableProblem", registration.body)).toBe(true);
    const verify = await send("POST", "/auth/participant/verify", { code: "123456" });
    expect(verify.status).toBe(404);
    expect(verify.body).toMatchObject({ code: "NO_PENDING_REGISTRATION" });
  });
});

describe("participant mock API — absent unless the build asks for it", () => {
  it("registers no participant route by default", () => {
    // `info.header` is "METHOD url"; the path is what matters here.
    const paths = createHandlers({ baseUrl: `${ORIGIN}/api` }).map(
      (handler) => handler.info.header,
    );
    expect(paths.filter((path) => path.includes("/assessment"))).toEqual([]);
  });

  it("registers the whole surface when the build asks for it", () => {
    const paths = createHandlers({ baseUrl: `${ORIGIN}/api`, participant: true }).map(
      (handler) => handler.info.header,
    );
    for (const path of [
      `${ORIGIN}/api/assessment/audience`,
      `${ORIGIN}/api/assessment/attempts`,
      `${ORIGIN}/api/assessment/attempts/:attemptId/items`,
      `${ORIGIN}/api/assessment/attempts/:attemptId/submit`,
      `${ORIGIN}/api/assessment/attempts/:attemptId/result`,
      `${ORIGIN}/api/assessment/result`,
      `${ORIGIN}/api/assessment/reassessments`,
    ]) {
      expect(paths.some((header) => header.endsWith(` ${path}`))).toBe(true);
    }
  });
});

describe("participant mock API — recovery-plan progress (contract 0.16.0-draft, ARENA-013)", () => {
  useMock();

  type Plan = {
    attemptId: string;
    phases: {
      phase: number;
      items: {
        phase: number;
        itemIndex: number;
        text: string;
        status: string;
        updatedAt: string;
      }[];
      progress: { total: number; done: number; skipped: number; pending: number };
    }[];
    progress: { total: number; done: number; skipped: number; pending: number };
  };
  const itemPath = (attemptId: string, phase: number | string, itemIndex: number | string) =>
    `/assessment/attempts/${attemptId}/plan/items/${phase}/${itemIndex}`;

  async function selfGuided() {
    await signIn();
    await acceptNotice();
    const attempt = await startedAttempt();
    const submitted = await submitCompleteAnswers(attempt.attemptId);
    expect(submitted.body.pathwayState).toBe("SELF_GUIDED");
    return {
      attempt,
      result: submitted.body as { plan: { phase: number; items: { text: string }[] }[] },
    };
  }

  it("reads the current plan in the result's own order and wording, all pending, uncached", async () => {
    const { attempt, result } = await selfGuided();
    const response = await fetch(url("/assessment/plan"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const plan = (await response.json()) as Plan;
    expect(conforms("ParticipantPlan", plan)).toBe(true);
    expect(plan.attemptId).toBe(attempt.attemptId);
    expect(plan.phases.map((phase) => phase.items.map((item) => item.text))).toEqual(
      result.plan.map((phase) => phase.items.map((item) => item.text)),
    );
    // Never the item `source`: it can name a rule.
    expect(JSON.stringify(plan)).not.toContain("source");
    const total = plan.phases.reduce((sum, phase) => sum + phase.items.length, 0);
    expect(total).toBeGreaterThan(0);
    expect(plan.progress).toEqual({ total, done: 0, skipped: 0, pending: total });
  });

  it("sets one item, answers with the whole plan, is idempotent, and can be undone", async () => {
    const { attempt } = await selfGuided();
    const before = (await get("/assessment/plan")).body as Plan;
    const item = before.phases.find((phase) => phase.items.length > 0)!.items[0]!;

    const done = await send("PUT", itemPath(attempt.attemptId, item.phase, item.itemIndex), {
      status: "done",
    });
    expect(done.status).toBe(200);
    expect(done.headers.get("cache-control")).toBe("no-store");
    expect(conforms("ParticipantPlan", done.body)).toBe(true);
    const after = done.body as Plan;
    expect(after.progress.done).toBe(1);
    expect(after.progress.pending).toBe(before.progress.total - 1);
    const saved = after.phases
      .find((phase) => phase.phase === item.phase)!
      .items.find((candidate) => candidate.itemIndex === item.itemIndex)!;
    expect(saved.status).toBe("done");

    // The same status again writes nothing: `updatedAt` does not move.
    const again = await send("PUT", itemPath(attempt.attemptId, item.phase, item.itemIndex), {
      status: "done",
    });
    expect(again.status).toBe(200);
    expect(again.body).toEqual(done.body);

    const skipped = await send("PUT", itemPath(attempt.attemptId, item.phase, item.itemIndex), {
      status: "skipped",
    });
    expect((skipped.body as Plan).progress).toMatchObject({ done: 0, skipped: 1 });
    const undone = await send("PUT", itemPath(attempt.attemptId, item.phase, item.itemIndex), {
      status: "pending",
    });
    expect((undone.body as Plan).progress).toEqual(before.progress);
    expect((await get("/assessment/plan")).body).toEqual(undone.body);
  });

  it("refuses a bad body with 400 naming the field, and unknown items or attempts with 404", async () => {
    const { attempt } = await selfGuided();
    for (const body of [{}, { status: "started" }, { status: "done", note: "x" }]) {
      const refused = await send("PUT", itemPath(attempt.attemptId, 0, 0), body);
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).not.toContain("started");
    }
    for (const [phase, index] of [
      [9, 0],
      [0, 99],
      ["x", 0],
      [0, "1.5"],
      [0, "-1"],
    ] as const) {
      expect(
        (await send("PUT", itemPath(attempt.attemptId, phase, index), { status: "done" })).status,
      ).toBe(404);
    }
    expect(
      (await send("PUT", itemPath("participant-attempt-999", 0, 0), { status: "done" })).status,
    ).toBe(404);
    // Nothing above wrote anything.
    expect(((await get("/assessment/plan")).body as Plan).progress.done).toBe(0);
  });

  it("answers 404 with no submitted attempt and gates like the rest of the block", async () => {
    expect((await get("/assessment/plan")).status).toBe(401);
    await signIn();
    expect((await get("/assessment/plan")).body).toMatchObject({ code: "CONSENT_VERSION_STALE" });
    await acceptNotice();
    expect((await get("/assessment/plan")).status).toBe(404);
  });

  it("serves no plan during a referral: 409 PATHWAY_REFERRAL_ACTIVE on the read and the write", async () => {
    await signIn();
    await acceptNotice();
    const attempt = await startedAttempt();
    const items = await itemsOf(attempt.attemptId);
    const answers = answersFor(items).map((answer) =>
      answer.itemKey === "multi.sx" ? { ...answer, value: ["e3"] } : answer,
    );
    await send("PUT", `/assessment/attempts/${attempt.attemptId}/items`, { answers });
    const submitted = await send("POST", `/assessment/attempts/${attempt.attemptId}/submit`, {});
    expect(submitted.body.pathwayState).toBe("REFERRAL_ACTIVE");

    const read = await get("/assessment/plan");
    expect(read.status).toBe(409);
    expect(read.body).toMatchObject({ code: "PATHWAY_REFERRAL_ACTIVE" });
    const write = await send("PUT", itemPath(attempt.attemptId, 0, 0), { status: "done" });
    expect(write.status).toBe(409);
    expect(write.body).toMatchObject({ code: "PATHWAY_REFERRAL_ACTIVE" });
  });

  it("makes the earlier plan read-only after a reassessment submit: 409 PLAN_NOT_CURRENT", async () => {
    const { attempt } = await selfGuided();
    const first = (await get("/assessment/plan")).body as Plan;
    const item = first.phases.find((phase) => phase.items.length > 0)!.items[0]!;
    await send("PUT", itemPath(attempt.attemptId, item.phase, item.itemIndex), { status: "done" });

    // An in-progress reassessment does not change the current plan; its submit does.
    const reassessment = await send("POST", "/assessment/reassessments", {});
    expect(reassessment.status).toBe(201);
    expect(((await get("/assessment/plan")).body as Plan).attemptId).toBe(attempt.attemptId);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await submitCompleteAnswers(reassessment.body.attemptId)).status).toBe(200);

    const current = (await get("/assessment/plan")).body as Plan;
    expect(current.attemptId).toBe(reassessment.body.attemptId);
    // No status carries over (D55-3): the new plan starts all pending.
    expect(current.progress.done).toBe(0);
    const stale = await send("PUT", itemPath(attempt.attemptId, item.phase, item.itemIndex), {
      status: "skipped",
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: "PLAN_NOT_CURRENT" });
  });
});
