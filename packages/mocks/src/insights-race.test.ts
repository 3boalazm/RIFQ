import { afterAll, beforeAll, expect, it } from "vitest";
import { setupServer } from "msw/node";
import type { AssessmentVersionData } from "@masaha/assessment";
import { assessmentV1Data } from "./fixtures.js";
import {
  createInsightStore,
  createInsightsHandlers,
  type InsightsMockContext,
} from "./insights.js";

/**
 * GPT on #43: a reminder-settings PUT whose body is still arriving while the session switches
 * accounts must change neither account. The mock reads the body before its gates and writes
 * synchronously after them, so the held request is judged by the session at write time.
 */
const ORIGIN = "http://localhost";
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

type Actor = ReturnType<InsightsMockContext["actor"]>;
const as = (accountId: string): Actor => ({
  accountId,
  roles: ["user"],
  pendingConsents: [],
  guest: false,
  emailVerified: true,
});

it("a held PUT that outlives its session changes neither account's settings", async () => {
  const store = createInsightStore();
  // The session's CSRF token travels with it: the old token is not valid for the new session.
  let session = { actor: as("p1") as Actor, csrf: "token-p1" };
  server.resetHandlers(
    ...createInsightsHandlers(store, {
      baseUrl: `${ORIGIN}/api`,
      latency: 0,
      actor: () => session.actor,
      csrfValid: (request) => request.headers.get("x-masaha-csrf") === session.csrf,
      tracking: () => null,
      document: () => assessmentV1Data as unknown as AssessmentVersionData,
      activeVersionId: () => "assessment-v1",
      pathwayReferralActive: () => false,
    }),
  );

  let push: (chunk: Uint8Array) => void = () => undefined;
  let end: () => void = () => undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      push = (chunk) => controller.enqueue(chunk);
      end = () => controller.close();
    },
  });
  const held = fetch(`${ORIGIN}/api/participant/reminder-settings`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-masaha-csrf": "token-p1" },
    body,
    duplex: "half",
  } as RequestInit & { duplex: "half" });

  const encoder = new TextEncoder();
  push(encoder.encode('{"riskReminder":true,'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  // p1 signs out and p2 signs in while the body is still open.
  session = { actor: as("p2"), csrf: "token-p2" };
  push(encoder.encode('"checkInReminder":true}'));
  end();

  const res = await held;
  expect(res.status).toBe(403);
  expect(store.settings.p1).toBeUndefined();
  expect(store.settings.p2).toBeUndefined();

  // Signed out entirely: 401 and still nothing written.
  session = { actor: as("p1"), csrf: "token-p1" };
  let release: () => void = () => undefined;
  const late = new ReadableStream<Uint8Array>({
    start(controller) {
      release = () => {
        controller.enqueue(encoder.encode('{"riskReminder":true,"checkInReminder":false}'));
        controller.close();
      };
    },
  });
  const second = fetch(`${ORIGIN}/api/participant/reminder-settings`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-masaha-csrf": "token-p1" },
    body: late,
    duplex: "half",
  } as RequestInit & { duplex: "half" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  session = { actor: null, csrf: "" };
  release();
  expect((await second).status).toBe(401);
  expect(store.settings).toEqual({});
});
