import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { createHandlers, MOCK_PARTICIPANT, type HandlerOptions } from "./handlers.js";

/**
 * ARENA-008 through the WIRED mock (createHandlers), not the handlers alone (GPT on #34): the
 * exercise and emergency content follow the mock's own active version, and a referral activated by
 * a submitted attempt stops the exercises while the emergency tools stay available.
 */
const ORIGIN = "http://localhost";
const CSRF = "mock-csrf-token";
const server = setupServer();
const url = (pathname: string) => `${ORIGIN}/api${pathname}`;
const send = async (method: string, pathname: string, body?: unknown) => {
  const response = await fetch(url(pathname), {
    method,
    headers: { "content-type": "application/json", "x-masaha-csrf": CSRF },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return {
    status: response.status,
    body: (await response.json().catch(() => null)) as Record<string, unknown>,
  };
};

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

async function participant(options: HandlerOptions) {
  server.resetHandlers(
    ...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0, participant: true, ...options }),
  );
  expect((await send("POST", "/auth/login", MOCK_PARTICIPANT)).status).toBe(200);
  const current = await send("GET", "/consents/current");
  for (const consent of current.body as unknown as { consentKey: string; textVersion: string }[]) {
    expect((await send("POST", "/consents", { ...consent, accepted: true })).status).toBe(201);
  }
}

describe("wired exercise and emergency mocks", () => {
  it("serve the mock's active version: v0 has no content yet, the published v1 has it", async () => {
    await participant({});
    const legacy = await send("GET", "/exercises");
    expect(legacy.status).toBe(200);
    expect(legacy.body).toMatchObject({ versionId: "assessment-v0", exercises: [] });
    expect((await send("GET", "/emergency/tools")).body).toMatchObject({
      versionId: "assessment-v0",
      tools: [],
    });
    expect((await send("GET", "/participant/preferences")).body).toEqual({
      faith: "islam",
      storedFaithOffered: false,
      faithOptions: [],
    });

    await participant({ contentV1: true });
    const library = await send("GET", "/exercises");
    expect(library.body.versionId).toBe("assessment-v1");
    expect((library.body.exercises as unknown[]).length).toBeGreaterThan(0);
    const tools = await send("GET", "/emergency/tools");
    expect(tools.body.versionId).toBe("assessment-v1");
    expect((tools.body.tools as unknown[]).length).toBeGreaterThan(0);
  });

  it("a referral activated by a submitted attempt stops the exercises; the emergency button stays", async () => {
    await participant({ contentV1: true });
    const audience = await send("GET", "/assessment/audience");
    const started = await send("POST", "/assessment/attempts", {
      assessmentVersionId: audience.body.assessmentVersionId,
      ageBand: "25-34",
      sex: "m",
    });
    expect(started.status).toBe(201);
    const attemptId = started.body.attemptId as string;
    const items = (await send("GET", `/assessment/attempts/${attemptId}/items`)).body.items as {
      itemKey: string;
      kind: string;
      scale?: { min: number; max: number };
      options?: { value: string }[];
    }[];
    const answers = items.map((item) =>
      item.kind === "scale"
        ? { itemKey: item.itemKey, value: Math.min(Math.max(2, item.scale!.min), item.scale!.max) }
        : item.kind === "single"
          ? { itemKey: item.itemKey, value: item.options?.[0]?.value ?? "" }
          : { itemKey: item.itemKey, value: item.itemKey === "multi.sx" ? ["e3"] : [] },
    );
    expect((await send("PUT", `/assessment/attempts/${attemptId}/items`, { answers })).status).toBe(
      200,
    );
    const submitted = await send("POST", `/assessment/attempts/${attemptId}/submit`, {});
    expect(submitted.body.pathwayState).toBe("REFERRAL_ACTIVE");

    const library = await send("GET", "/exercises");
    expect(library.status).toBe(409);
    expect(library.body.code).toBe("PATHWAY_REFERRAL_ACTIVE");
    expect((await send("GET", "/exercises/adherence")).body.code).toBe("PATHWAY_REFERRAL_ACTIVE");
    expect((await send("GET", "/emergency/tools")).status).toBe(200);
  });
});
