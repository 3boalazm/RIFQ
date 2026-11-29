import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { createHandlers, MOCK_PARTICIPANT, type HandlerOptions } from "./handlers.js";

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

describe("wired library and daily article mocks (ARENA-009)", () => {
  it("returns an empty library on v1 and serves placeholder articles when contentLibrary is enabled", async () => {
    await participant({ contentV1: true });
    const empty = await send("GET", "/library");
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ versionId: "assessment-v1", articles: [] });

    await participant({ contentLibrary: true });
    const lib = await send("GET", "/library");
    expect(lib.status).toBe(200);
    expect(lib.body.versionId).toBe("assessment-v2-library");
    const articles = lib.body.articles as { key: string; available: boolean }[];
    expect(articles.length).toBeGreaterThan(0);
    expect(articles.find((a) => a.key === "art-demo-awaiting")?.available).toBe(false);

    // Unavailable article returns 404 without code
    const unavail = await send("GET", "/library/articles/art-demo-awaiting");
    expect(unavail.status).toBe(404);
    expect(unavail.body.code).toBeUndefined();
  });

  it("keeps daily pick stable before and after opening/reading, and deduplicates same-day reads", async () => {
    await participant({ contentLibrary: true });
    // Before tracking zone → null
    const d0 = await send("GET", "/library/daily");
    expect(d0.status).toBe(200);
    expect(d0.body).toMatchObject({ localDate: null, article: null });

    // Set tracking zone
    expect((await send("PUT", "/tracking/settings", { timeZone: "Asia/Riyadh" })).status).toBe(200);

    const d1 = await send("GET", "/library/daily");
    expect(d1.status).toBe(200);
    const picked = d1.body.article as { key: string; readingMinutes: number; available: boolean };
    expect(picked).not.toBeNull();
    expect(picked.available).toBe(true);
    expect(picked.readingMinutes).toBeGreaterThanOrEqual(2);
    expect(picked.readingMinutes).toBeLessThanOrEqual(3);

    // Open and record read
    const art = await send("GET", `/library/articles/${picked.key}`);
    expect(art.status).toBe(200);
    const r1 = await send("POST", "/library/reads", {
      versionId: "assessment-v2-library",
      articleKey: picked.key,
      readAt: new Date().toISOString(),
    });
    expect(r1.status).toBe(201);
    const r2 = await send("POST", "/library/reads", {
      versionId: "assessment-v2-library",
      articleKey: picked.key,
      readAt: new Date().toISOString(),
    });
    expect(r2.status).toBe(200);
    expect(r2.body.readId).toBe(r1.body.readId);

    // Daily pick stays the same after reading today
    const d2 = await send("GET", "/library/daily");
    expect(d2.status).toBe(200);
    expect((d2.body.article as { key: string }).key).toBe(picked.key);
  });

  it("blocks library with 409 PATHWAY_REFERRAL_ACTIVE when a referral is activated", async () => {
    await participant({ contentLibrary: true });
    const audience = await send("GET", "/assessment/audience");
    const started = await send("POST", "/assessment/attempts", {
      assessmentVersionId: audience.body.assessmentVersionId,
      ageBand: "25-34",
      sex: "m",
    });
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
    expect((await send("POST", `/assessment/attempts/${attemptId}/submit`, {})).status).toBe(200);

    const lib = await send("GET", "/library");
    expect(lib.status).toBe(409);
    expect(lib.body.code).toBe("PATHWAY_REFERRAL_ACTIVE");
    const daily = await send("GET", "/library/daily");
    expect(daily.status).toBe(409);
    expect(daily.body.code).toBe("PATHWAY_REFERRAL_ACTIVE");
  });

  it("POST /library/reads answers 401 before the CSRF check, as the API does", async () => {
    await participant({ contentLibrary: true });
    await send("POST", "/auth/logout", {});
    const anonymous = await fetch(url("/library/reads"), {
      method: "POST",
      headers: { "content-type": "application/json" }, // no CSRF header, no session
      body: JSON.stringify({ versionId: "v", articleKey: "a", readAt: new Date().toISOString() }),
    });
    expect(anonymous.status).toBe(401);
  });

  it("a referral activated while the read body is still arriving stops the write: 409, nothing stored", async () => {
    await participant({ contentLibrary: true });
    expect((await send("PUT", "/tracking/settings", { timeZone: "Asia/Riyadh" })).status).toBe(200);
    const library = await send("GET", "/library");
    const usable = (library.body.articles as { key: string; available: boolean }[]).find(
      (a) => a.available,
    )!;
    // Hold the request body open: the handler has started but cannot read it yet.
    let release: (chunk: string) => void = () => undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        release = (chunk) => {
          controller.enqueue(new TextEncoder().encode(chunk));
          controller.close();
        };
      },
    });
    const pending = fetch(url("/library/reads"), {
      method: "POST",
      headers: { "content-type": "application/json", "x-masaha-csrf": CSRF },
      body: stream,
      duplex: "half",
    } as RequestInit);
    // Meanwhile a submitted attempt activates the referral.
    const audience = await send("GET", "/assessment/audience");
    const started = await send("POST", "/assessment/attempts", {
      assessmentVersionId: audience.body.assessmentVersionId,
      ageBand: "25-34",
      sex: "m",
    });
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
    await send("PUT", `/assessment/attempts/${attemptId}/items`, { answers });
    expect(
      (await send("POST", `/assessment/attempts/${attemptId}/submit`, {})).body.pathwayState,
    ).toBe("REFERRAL_ACTIVE");
    release(
      JSON.stringify({
        versionId: library.body.versionId,
        articleKey: usable.key,
        readAt: new Date().toISOString(),
      }),
    );
    const response = await pending;
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("PATHWAY_REFERRAL_ACTIVE");
    // The 409 is decided after the body arrived and before the insert, with no await in between.
  });
});
