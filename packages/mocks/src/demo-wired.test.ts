import { readFileSync } from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { parse } from "yaml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { createHandlers, MOCK_PARTICIPANT, type HandlerOptions } from "./handlers.js";
import { DEMO_PLACEHOLDER, DEMO_VERSION_ID } from "./demo.js";

/**
 * The populated demo (`demo: true`): every surface starts with linked records, every answer still
 * conforms to the contract, and nothing changes when the demo is off.
 */
const ORIGIN = "http://localhost";
const CSRF = "mock-csrf-token";
const server = setupServer();
const url = (pathname: string) => `${ORIGIN}/api${pathname}`;
const spec = parse(
  readFileSync(
    path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
    "utf8",
  ),
) as { components: { schemas: Record<string, unknown> } };
const ajv = new Ajv2020({ strict: false });
ajv.addSchema({ $id: "masaha", components: spec.components });
const conforms = (name: string, body: unknown) => {
  const validate = ajv.compile({ $ref: `masaha#/components/schemas/${name}` });
  expect(validate(body), `${name}: ${JSON.stringify(validate.errors)}`).toBe(true);
};
const send = async (method: string, pathname: string, body?: unknown) => {
  const response = await fetch(url(pathname), {
    method,
    headers: { "content-type": "application/json", "x-masaha-csrf": CSRF },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return {
    status: response.status,
    body: (await response.json().catch(() => null)) as Record<string, unknown> & unknown[],
  };
};
const start = (options: HandlerOptions) =>
  server.resetHandlers(...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0, ...options }));

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

describe("the populated demo — participant", () => {
  it("opens on two linked attempts with no consent left to accept", async () => {
    start({ demo: true, participant: true });
    expect((await send("POST", "/auth/login", MOCK_PARTICIPANT)).status).toBe(200);
    const me = await send("GET", "/me");
    expect(me.body.pendingConsents).toEqual([]);

    const attempts = await send("GET", "/assessment/attempts");
    expect(attempts.status).toBe(200);
    const list = (attempts.body as unknown as { attempts?: unknown[] }).attempts ?? attempts.body;
    const rows = list as { attemptId: string; status: string; previousAttemptId: string | null }[];
    expect(rows.map((row) => row.status)).toEqual(["submitted", "submitted"]);
    expect(rows.find((row) => row.attemptId === "demo-attempt-2")?.previousAttemptId).toBe(
      "demo-attempt-1",
    );

    const result = await send("GET", "/assessment/result");
    expect(result.status).toBe(200);
    conforms("ParticipantResult", result.body);
    expect(result.body.assessmentVersionId).toBe(DEMO_VERSION_ID);
    expect(result.body.pathwayState).toBe("SELF_GUIDED");
  });

  it("feeds tracking, insights, exercises, library, report, shares and export from one history", async () => {
    start({ demo: true, participant: true });
    await send("POST", "/auth/login", MOCK_PARTICIPANT);

    const streak = await send("GET", "/tracking/streak");
    conforms("StreakSummary", streak.body);
    expect(streak.body.currentStreakDays as number).toBeGreaterThan(0);
    expect(streak.body.longestStreakDays as number).toBeGreaterThanOrEqual(
      streak.body.currentStreakDays as number,
    );

    const insights = await send("GET", "/insights");
    conforms("Insights", insights.body);
    expect(insights.body.sufficient).toBe(true);

    const exercises = await send("GET", "/exercises");
    conforms("ExerciseLibrary", exercises.body);
    expect(JSON.stringify(exercises.body)).toContain(DEMO_PLACEHOLDER);

    const library = await send("GET", "/library");
    conforms("Library", library.body);
    expect(JSON.stringify(library.body)).toContain("مقال للعرض");

    const report = await send("GET", "/participant/report");
    expect(report.status).toBe(200);
    conforms("TherapistReport", report.body);

    const shares = await send("GET", "/participant/report/shares");
    conforms("ReportShareList", shares.body);
    expect(JSON.stringify(shares.body)).toContain("demo-share-live");

    const exported = await send("GET", "/participant/data-export");
    expect(exported.status).toBe(200);
    conforms("DataExport", exported.body);
    expect((exported.body.checkIns as unknown[]).length).toBeGreaterThan(30);
    expect((exported.body.lapses as unknown[]).length).toBe(3);
  });

  it("still records a new check-in on top of the history", async () => {
    start({ demo: true, participant: true });
    await send("POST", "/auth/login", MOCK_PARTICIPANT);
    const options = await send("GET", "/tracking/options");
    const versionId = options.body.versionId as string;
    const created = await send("POST", "/tracking/check-ins", {
      versionId,
      occurredAt: new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
      craving: 2,
      mood: 4,
      triggerKeys: [],
    });
    expect(created.status).toBe(201);
  });
});

describe("the populated demo — a new account of your own", () => {
  it("registers, reads the code from the demo route, verifies, signs out and back in", async () => {
    start({ demo: true, participant: true });
    expect((await send("POST", "/auth/participant/guest")).status).toBe(201);
    const email = "new.person@example.invalid";
    const password = "a demo password only";
    expect((await send("POST", "/auth/participant/register", { email, password })).status).toBe(
      202,
    );
    const demoCode = await send("GET", "/mock/demo-code");
    expect(demoCode.status).toBe(200);
    expect(demoCode.body.existing).toBe(false);
    expect(demoCode.body.code).toMatch(/^\d{6}$/);
    const verified = await send("POST", "/auth/participant/verify", { code: demoCode.body.code });
    expect(verified.status).toBe(200);
    expect(verified.body.emailVerified).toBe(true);
    // A new user accepts the privacy notice like anyone else, then starts empty.
    expect((await send("GET", "/tracking/streak")).status).toBe(409);
    const current = await send("GET", "/consents/current");
    for (const consent of current.body as { consentKey: string; textVersion: string }[]) {
      expect((await send("POST", "/consents", { ...consent, accepted: true })).status).toBe(201);
    }
    const streak = await send("GET", "/tracking/streak");
    expect(streak.body.timeZone).toBeNull();

    expect((await send("POST", "/auth/logout")).status).toBe(204);
    expect((await send("POST", "/auth/login", { email, password: "wrong one" })).status).toBe(401);
    const again = await send("POST", "/auth/login", { email, password });
    expect(again.status).toBe(200);
    expect(again.body.accountId).toBe(verified.body.accountId);
  });

  it("serves no code route outside the demo", async () => {
    start({ participant: true });
    await send("POST", "/auth/participant/guest");
    await expect(send("GET", "/mock/demo-code")).rejects.toThrow();
  });
});

describe("the populated demo — staff", () => {
  it("gives the reviewer an attempt per case and comments on real targets", async () => {
    start({ demo: true });
    expect(
      (await send("POST", "/auth/login", { email: "reviewer@example.invalid", password: "x" }))
        .status,
    ).toBe(200);
    const cases = await send("GET", "/review/mock-cases");
    expect((cases.body as unknown[]).length).toBe(4);
    const comments = await send("GET", "/review/comments");
    expect(comments.status).toBe(200);
    expect((comments.body as unknown[]).length).toBe(4);
    for (const comment of comments.body as { assessmentVersionId: string }[]) {
      expect(comment.assessmentVersionId).toBe(DEMO_VERSION_ID);
    }
  });

  it("gives the admin invites in every status", async () => {
    start({ demo: true });
    await send("POST", "/auth/login", { email: "admin@example.invalid", password: "x" });
    const invites = await send("GET", "/admin/invites");
    expect(invites.status).toBe(200);
    const statuses = new Set((invites.body as { status: string }[]).map((i) => i.status));
    expect([...statuses].sort()).toEqual(["accepted", "expired", "pending", "revoked"]);
  });

  it("registers no participant route when the surface is off", async () => {
    start({ demo: true });
    await send("POST", "/auth/login", MOCK_PARTICIPANT);
    await expect(send("GET", "/tracking/streak")).rejects.toThrow();
  });
});

describe("with the demo off", () => {
  it("starts empty exactly as before", async () => {
    start({});
    await send("POST", "/auth/login", { email: "reviewer@example.invalid", password: "x" });
    const current = await send("GET", "/consents/current");
    for (const consent of current.body as { consentKey: string; textVersion: string }[]) {
      await send("POST", "/consents", { ...consent, accepted: true });
    }
    const comments = await send("GET", "/review/comments");
    expect(comments.body).toEqual([]);
  });
});
