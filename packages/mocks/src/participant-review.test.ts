import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setupServer } from "msw/node";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  buildQuestionnaire,
  evaluate,
  toAssessmentAnswers,
  type AssessmentVersionData,
} from "@masaha/assessment";
import { createHandlers, MOCK_PARTICIPANT } from "./handlers.js";
import {
  claimGuestParticipantData,
  createParticipantStore,
  hydrateParticipantStore,
  serializeParticipantStore,
} from "./participant.js";

const ORIGIN = "http://localhost";
const CSRF = "mock-csrf-token";
const assessmentRoot = path.resolve(__dirname, "../../..");
const assessment = JSON.parse(
  readFileSync(path.join(assessmentRoot, "data/assessment-v0.json"), "utf8"),
) as AssessmentVersionData;
const server = setupServer();
const url = (path: string) => `${ORIGIN}/api${path}`;
const post = (path: string, body: unknown = {}) =>
  fetch(url(path), {
    method: "POST",
    headers: { "content-type": "application/json", "x-masaha-csrf": CSRF },
    body: JSON.stringify(body),
  });
const get = (path: string) => fetch(url(path));

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());
beforeEach(() => {
  server.resetHandlers(
    ...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0, participant: true }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function startGuest() {
  const response = await fetch(url("/auth/participant/guest"), { method: "POST" });
  expect(response.status).toBe(201);
  return response.json();
}

async function acceptCurrentConsents() {
  const response = await get("/consents/current");
  expect(response.status).toBe(200);
  for (const consent of (await response.json()) as { consentKey: string; textVersion: string }[]) {
    const accepted = await post("/consents", {
      consentKey: consent.consentKey,
      textVersion: consent.textVersion,
      accepted: true,
    });
    expect(accepted.status).toBe(201);
  }
}

async function login(email: string, password: string) {
  return post("/auth/login", { email, password });
}

async function startAttempt() {
  const audienceResponse = await get("/assessment/audience");
  expect(audienceResponse.status).toBe(200);
  const audience = await audienceResponse.json();
  const response = await post("/assessment/attempts", {
    assessmentVersionId: audience.assessmentVersionId,
    ageBand: "25-34",
    sex: "m",
  });
  expect(response.status).toBe(201);
  return response.json() as Promise<{ attemptId: string }>;
}

async function makeReferral(attemptId: string, sign: string = "e3") {
  const itemsResponse = await get(`/assessment/attempts/${attemptId}/items`);
  expect(itemsResponse.status).toBe(200);
  const { items } = (await itemsResponse.json()) as {
    items: {
      itemKey: string;
      kind: "scale" | "single" | "multi";
      scale?: { min: number; max: number };
      options?: { value: string }[];
    }[];
  };
  const answers = items.map((item) => {
    if (item.kind === "scale") {
      const { min = 0, max = 0 } = item.scale ?? {};
      return { itemKey: item.itemKey, value: Math.min(Math.max(2, min), max) };
    }
    if (item.kind === "single")
      return { itemKey: item.itemKey, value: item.options?.[0]?.value ?? "" };
    return { itemKey: item.itemKey, value: item.itemKey === "multi.sx" ? [sign] : [] };
  });
  const saved = await fetch(url(`/assessment/attempts/${attemptId}/items`), {
    method: "PUT",
    headers: { "content-type": "application/json", "x-masaha-csrf": CSRF },
    body: JSON.stringify({ answers }),
  });
  expect(saved.status).toBe(200);
  const submitted = await post(`/assessment/attempts/${attemptId}/submit`);
  expect(submitted.status).toBe(202);
  expect(await submitted.json()).not.toHaveProperty("referral");
}

async function register(email: string) {
  return post("/auth/participant/register", {
    email,
    password: "a sufficiently long password",
  });
}

async function verify(code: string) {
  return post("/auth/participant/verify", { code });
}

async function resend() {
  return post("/auth/participant/resend");
}

describe("participant mock review fixes", () => {
  const memoryStorage = () => {
    const entries = new Map<string, string>();
    const storage = {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
      clear: () => entries.clear(),
      key: (index: number) => [...entries.keys()][index] ?? null,
      get length() {
        return entries.size;
      },
    };
    return { entries, storage };
  };

  it("restores a verified participant from an explicit session record after reload", async () => {
    const { entries, storage } = memoryStorage();
    vi.stubGlobal("sessionStorage", storage);
    server.resetHandlers(
      ...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0, participant: true }),
    );
    await startGuest();
    await acceptCurrentConsents();
    expect((await register("verified.reload@example.invalid")).status).toBe(202);
    const verified = await verify("123456");
    expect(verified.status).toBe(200);
    const identity = (await verified.json()) as {
      accountId: string;
      guest: boolean;
      emailVerified: boolean;
    };
    expect(identity).toMatchObject({ guest: false, emailVerified: true });
    expect(identity.accountId).not.toMatch(/^mock-guest-/);
    expect(JSON.parse(entries.get("masaha.mock.session") ?? "null")).toEqual({
      accountId: identity.accountId,
      kind: "participant",
      emailVerified: true,
    });

    server.resetHandlers(
      ...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0, participant: true }),
    );
    const restored = await get("/me");
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({
      accountId: identity.accountId,
      guest: false,
      emailVerified: true,
    });
  });

  it("does not carry a pending registration from a logged-out guest into a new guest", async () => {
    await startGuest();
    await acceptCurrentConsents();
    expect((await register("old.guest@example.invalid")).status).toBe(202);
    expect((await post("/auth/logout")).status).toBe(204);
    await startGuest();
    await acceptCurrentConsents();
    const staleCode = await verify("123456");
    expect(staleCode.status).toBe(404);
    expect(await staleCode.json()).toMatchObject({ code: "NO_PENDING_REGISTRATION" });
  });

  it("keeps the urgent activation selected after reload", async () => {
    vi.stubGlobal("sessionStorage", memoryStorage().storage);
    server.resetHandlers(
      ...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0, participant: true }),
    );
    await startGuest();
    await acceptCurrentConsents();
    const urgentAttempt = await startAttempt();
    await makeReferral(urgentAttempt.attemptId);

    expect((await login(MOCK_PARTICIPANT.email, MOCK_PARTICIPANT.password)).status).toBe(200);
    await acceptCurrentConsents();
    server.resetHandlers(
      ...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0, participant: true }),
    );
    const resultResponse = await get(`/assessment/attempts/${urgentAttempt.attemptId}/result`);
    expect(resultResponse.status).toBe(200);
    const result = await resultResponse.json();
    expect(result).toMatchObject({
      pathwayState: "REFERRAL_ACTIVE",
      referral: { urgent: true },
    });
    expect(result.matchedRules.map((rule: { ruleId: string }) => rule.ruleId)).toContain("R01");
  });

  it("keeps guest attempts private after wrong credentials, staff login, and unrelated participant login", async () => {
    await startGuest();
    await acceptCurrentConsents();
    const attempt = await startAttempt();

    const wrongPassword = await login(MOCK_PARTICIPANT.email, "not-the-mock-password");
    expect(wrongPassword.status).toBe(401);
    expect((await get(`/assessment/attempts/${attempt.attemptId}/items`)).status).toBe(200);

    expect((await login("reviewer@example.invalid", "mock-password")).status).toBe(200);
    expect((await get(`/assessment/attempts/${attempt.attemptId}/items`)).status).toBe(403);

    expect((await login(MOCK_PARTICIPANT.email, MOCK_PARTICIPANT.password)).status).toBe(200);
    await acceptCurrentConsents();
    expect((await get(`/assessment/attempts/${attempt.attemptId}/items`)).status).toBe(404);
  });

  it("claims guest attempts and their pathway only on successful participant login", async () => {
    expect((await login(MOCK_PARTICIPANT.email, MOCK_PARTICIPANT.password)).status).toBe(200);
    await acceptCurrentConsents();
    expect((await post("/auth/logout")).status).toBe(204);

    await startGuest();
    await acceptCurrentConsents();
    const attempt = await startAttempt();
    await makeReferral(attempt.attemptId);

    expect((await login(MOCK_PARTICIPANT.email, MOCK_PARTICIPANT.password)).status).toBe(200);
    await acceptCurrentConsents();
    const claimed = await get(`/assessment/attempts/${attempt.attemptId}/result`);
    expect(claimed.status).toBe(200);
    expect(await claimed.json()).toMatchObject({
      attemptId: attempt.attemptId,
      pathwayState: "REFERRAL_ACTIVE",
      plan: null,
      referral: { urgent: true },
    });
  });

  it("retains a newer urgent claim over an older non-urgent activation through reload", () => {
    const makeAttempt = (
      attemptId: string,
      subjectId: string,
      sign: string,
      submittedAt: string,
    ) => {
      const items = buildQuestionnaire(assessment, "m");
      const answers = new Map<string, number | string | string[]>();
      for (const item of items) {
        if (item.kind === "scale") {
          const { min = 0, max = 0 } = item.scale ?? {};
          answers.set(item.itemKey, Math.min(Math.max(2, min), max));
        } else if (item.kind === "single") {
          answers.set(item.itemKey, item.options?.[0]?.value ?? "");
        } else {
          answers.set(item.itemKey, item.itemKey === "multi.sx" ? [sign] : []);
        }
      }
      const evaluation = evaluate(assessment, toAssessmentAnswers(items, answers, "m"));
      expect(evaluation.referralActivated).toBe(true);
      return {
        subjectId,
        attemptId,
        assessmentVersionId: "assessment-v0",
        status: "submitted" as const,
        startedAt: submittedAt,
        submittedAt,
        previousAttemptId: null,
        ageBand: "25-34",
        sex: "m",
        answers,
        evaluation,
      };
    };
    const older = makeAttempt("participant-nonurgent", "participant", "d1", "2026-11-24T10:00:00Z");
    const newer = makeAttempt("guest-urgent", "guest", "e3", "2026-11-24T12:00:00Z");
    expect(older.evaluation.referral?.urgent).toBe(false);
    expect(newer.evaluation.referral?.urgent).toBe(true);
    const store = createParticipantStore();
    store.attempts.push(older, newer);
    store.pathways.participant = {
      activatingAttemptId: older.attemptId,
      assessmentVersionId: older.assessmentVersionId,
      activatedAt: older.submittedAt!,
      referral: older.evaluation.referral!,
      referralRules: [],
    };
    store.pathways.guest = {
      activatingAttemptId: newer.attemptId,
      assessmentVersionId: newer.assessmentVersionId,
      activatedAt: newer.submittedAt!,
      referral: newer.evaluation.referral!,
      referralRules: [],
    };
    claimGuestParticipantData(store, "guest", "participant", () => assessment);
    expect(store.pathways.participant?.activatingAttemptId).toBe("guest-urgent");

    const persisted = serializeParticipantStore(store, (subjectId) => subjectId === "participant");
    expect(
      (persisted as { pathways: Record<string, { attemptId: string; ruleIds: string[] }> }).pathways
        .participant,
    ).toEqual({ attemptId: "guest-urgent", ruleIds: newer.evaluation.referral?.ruleIds });
    const serializedText = JSON.stringify(persisted);
    expect(serializedText).not.toContain("texts");
    expect(serializedText).not.toContain("labels");
    const restored = hydrateParticipantStore(persisted, () => assessment);
    expect(restored?.pathways.participant).toMatchObject({
      activatingAttemptId: "guest-urgent",
      referral: { urgent: true },
    });

    // GPT round 4: a guest's choice is not persisted (D37), so a reload replays its attempts. It
    // must replay in SUBMISSION order: A is created first but submitted after B, and the live
    // pathway is B's activation.
    const attemptA = {
      ...makeAttempt("guest-a", "guest-2", "d1", "2026-11-24T13:30:00Z"),
      startedAt: "2026-11-24T13:00:00Z",
    };
    const attemptB = {
      ...makeAttempt("guest-b", "guest-2", "e3", "2026-11-24T13:20:00Z"),
      startedAt: "2026-11-24T13:10:00Z",
    };
    const guestStore = createParticipantStore();
    guestStore.attempts.push(attemptA, attemptB); // creation order
    const guestRestored = hydrateParticipantStore(
      serializeParticipantStore(guestStore),
      () => assessment,
    );
    expect(guestRestored?.pathways["guest-2"]?.activatingAttemptId).toBe("guest-b");
  });

  it("merges claim pathways by urgent-rule priority, then by earliest activation", () => {
    const makePathway = (
      activatingAttemptId: string,
      assessmentVersionId: string,
      activatedAt: string,
      ruleId: string,
    ) => ({
      activatingAttemptId,
      assessmentVersionId,
      activatedAt,
      referral: { ruleIds: [ruleId], texts: [], urgent: false },
      referralRules: [],
    });
    const version = (urgentRules: string[]) => ({ pathway: { urgentRules } }) as never;

    const urgencyWins = createParticipantStore();
    urgencyWins.pathways.guest = makePathway(
      "guest-urgent",
      "guest-v",
      "2026-11-24T12:00:00Z",
      "URG",
    );
    urgencyWins.pathways.participant = makePathway(
      "participant-earlier",
      "participant-v",
      "2026-11-24T11:00:00Z",
      "SAFE",
    );
    claimGuestParticipantData(urgencyWins, "guest", "participant", (id) =>
      id === "guest-v" ? version(["URG"]) : version([]),
    );
    expect(urgencyWins.pathways.participant?.activatingAttemptId).toBe("guest-urgent");
    expect(urgencyWins.pathways).not.toHaveProperty("guest");

    const earliestWins = createParticipantStore();
    earliestWins.pathways.guest = makePathway(
      "guest-later",
      "guest-v",
      "2026-11-24T12:00:00Z",
      "SAFE",
    );
    earliestWins.pathways.participant = makePathway(
      "participant-earlier",
      "participant-v",
      "2026-11-24T11:00:00Z",
      "SAFE",
    );
    claimGuestParticipantData(earliestWins, "guest", "participant", () => version([]));
    expect(earliestWins.pathways.participant?.activatingAttemptId).toBe("participant-earlier");
  });

  it("persists only an opaque account id after verification, never the submitted email or code", async () => {
    const entries = new Map<string, string>();
    const storage = {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
      clear: () => entries.clear(),
      key: (index: number) => [...entries.keys()][index] ?? null,
      get length() {
        return entries.size;
      },
    };
    vi.stubGlobal("sessionStorage", storage);
    server.resetHandlers(
      ...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0, participant: true }),
    );

    await startGuest();
    await acceptCurrentConsents();
    expect((await register("private.address@example.invalid")).status).toBe(202);
    expect((await verify("123456")).status).toBe(200);

    const values = [...entries.values()];
    expect(values.length).toBeGreaterThan(0);
    expect(values.join("\n")).not.toContain("private.address@example.invalid");
    expect(values.join("\n")).not.toContain("123456");
    const savedSession = JSON.parse(entries.get("masaha.mock.session") ?? "null") as {
      accountId?: string;
      kind?: string;
      emailVerified?: boolean;
      email?: string;
    };
    expect(savedSession.accountId).not.toMatch(/^mock-guest-/);
    expect(savedSession).toMatchObject({ kind: "participant", emailVerified: true });
    expect(savedSession).not.toHaveProperty("email");
    const savedConsents = JSON.parse(entries.get("masaha.mock.consents") ?? "null") as Record<
      string,
      unknown
    >;
    expect(savedConsents).toHaveProperty(savedSession.accountId as string);
  });

  it("replaces issued codes, carries the guess count across resend, and applies register cooldown", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await startGuest();
    await acceptCurrentConsents();
    expect((await register("first.address@example.invalid")).status).toBe(202);

    const cooldown = await register("replacement.address@example.invalid");
    expect(cooldown.status).toBe(429);
    expect(Number(cooldown.headers.get("retry-after"))).toBeGreaterThan(0);

    const firstWrong = await verify("000000");
    expect(firstWrong.status).toBe(422);
    expect((await firstWrong.json()).attemptsLeft).toBe(4);

    vi.setSystemTime(Date.now() + 61_000);
    expect((await resend()).status).toBe(202);
    const oldCode = await verify("123456");
    expect(oldCode.status).toBe(422);
    expect((await oldCode.json()).attemptsLeft).toBe(3);
    expect((await verify("123457")).status).toBe(200);
  });

  it("replaces a pending registration only after cooldown and invalidates its previous code", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await startGuest();
    await acceptCurrentConsents();
    expect((await register("first.pending@example.invalid")).status).toBe(202);
    expect((await register("replacement.pending@example.invalid")).status).toBe(429);

    vi.setSystemTime(Date.now() + 61_000);
    expect((await register("replacement.pending@example.invalid")).status).toBe(202);
    const replacedCode = await verify("123456");
    expect(replacedCode.status).toBe(422);
    expect((await replacedCode.json()).attemptsLeft).toBe(4);
    expect((await verify("123457")).status).toBe(200);
  });

  it("refuses resend after the code burns and allows a new registration only after cooldown", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await startGuest();
    await acceptCurrentConsents();
    expect((await register("burned.code@example.invalid")).status).toBe(202);
    for (let index = 0; index < 5; index += 1) {
      const wrong = await verify("000000");
      expect(wrong.status).toBe(index === 4 ? 429 : 422);
      if (index === 4) expect(Number(wrong.headers.get("retry-after"))).toBe(900);
    }

    vi.setSystemTime(Date.now() + 61_000);
    const burnedResend = await resend();
    expect(burnedResend.status).toBe(429);
    expect(burnedResend.headers.get("retry-after")).toBeTruthy();

    // Server parity (GPT round 3): the burn blocks verify and resend, not a fresh registration once
    // the 60 s cooldown has passed (budgets permitting); the burned code stays dead.
    expect((await register("another.address@example.invalid")).status).toBe(202);
    expect((await verify("123456")).status).toBe(422);
  });

  it("writes no referral choice to the browser before verification (D37)", async () => {
    const { entries, storage } = memoryStorage();
    vi.stubGlobal("sessionStorage", storage);
    server.resetHandlers(
      ...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0, participant: true }),
    );
    await startGuest();
    await acceptCurrentConsents();
    const urgent = await startAttempt();
    await makeReferral(urgent.attemptId);

    const stored = [...entries.values()].join("\n");
    expect(stored).not.toMatch(/"pathways":\{"/);
    expect(stored).not.toContain("R01");
    expect(stored).not.toContain("referral");

    // A reload still rebuilds the guest's own (gated) pathway from its answers.
    server.resetHandlers(
      ...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0, participant: true }),
    );
    const gated = await get(`/assessment/attempts/${urgent.attemptId}/result`);
    expect(gated.status).toBe(403);
  });

  it("never hands a restored participant id to a different person after a reload", async () => {
    const { storage } = memoryStorage();
    vi.stubGlobal("sessionStorage", storage);
    server.resetHandlers(
      ...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0, participant: true }),
    );
    await startGuest();
    await acceptCurrentConsents();
    const first = await startAttempt();
    expect((await register("first.person@example.invalid")).status).toBe(202);
    expect((await verify("123456")).status).toBe(200);
    const firstId = ((await (await get("/me")).json()) as { accountId: string }).accountId;

    // Reload, sign out, and a second person registers in the same tab.
    server.resetHandlers(
      ...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0, participant: true }),
    );
    expect((await post("/auth/logout")).status).toBe(204);
    await startGuest();
    await acceptCurrentConsents();
    expect((await register("second.person@example.invalid")).status).toBe(202);
    expect((await verify("123456")).status).toBe(200);
    const secondId = ((await (await get("/me")).json()) as { accountId: string }).accountId;

    expect(secondId).not.toBe(firstId);
    expect((await get(`/assessment/attempts/${first.attemptId}/items`)).status).not.toBe(200);
  });
});
