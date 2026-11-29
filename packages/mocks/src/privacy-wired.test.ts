import { readFileSync } from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { parse } from "yaml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { createHandlers, MOCK_PARTICIPANT, type HandlerOptions } from "./handlers.js";
import { MOCK_DELETE_BUDGET, MOCK_EXPORT_LIMIT } from "./privacy.js";

/**
 * The privacy mocks (contract 0.15.1-draft, D50/D51) as the browser gets them: the API's gates,
 * codes and shapes; deletion NOT enabled by default (503 DELETION_UNAVAILABLE, no password check).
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

const send = async (method: string, pathname: string, body?: unknown, csrf = true) => {
  const response = await fetch(url(pathname), {
    method,
    headers: { "content-type": "application/json", ...(csrf ? { "x-masaha-csrf": CSRF } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return {
    status: response.status,
    headers: response.headers,
    body: (await response.json().catch(() => null)) as Record<string, unknown>,
  };
};

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

async function participant(options: HandlerOptions = {}, accept = true) {
  server.resetHandlers(
    ...createHandlers({ baseUrl: `${ORIGIN}/api`, latency: 0, participant: true, ...options }),
  );
  expect((await send("POST", "/auth/login", MOCK_PARTICIPANT)).status).toBe(200);
  if (!accept) return;
  const current = await send("GET", "/consents/current");
  for (const consent of current.body as unknown as { consentKey: string; textVersion: string }[]) {
    expect((await send("POST", "/consents", { ...consent, accepted: true })).status).toBe(201);
  }
}

async function submitted(referral: boolean) {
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
        : { itemKey: item.itemKey, value: referral && item.itemKey === "multi.sx" ? ["e3"] : [] },
  );
  expect((await send("PUT", `/assessment/attempts/${attemptId}/items`, { answers })).status).toBe(
    200,
  );
  expect((await send("POST", `/assessment/attempts/${attemptId}/submit`, {})).status).toBe(200);
  return attemptId;
}

describe("exportMyData mock", () => {
  it("is not consent-gated, conformant, an attachment, no-store", async () => {
    await participant({}, false);
    const res = await send("GET", "/participant/data-export");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="export.json"');
    conforms("DataExport", res.body);
  });

  it("exports the caller's attempt with its result, and redacts the plan during a referral", async () => {
    await participant();
    const id = await submitted(false);
    const self = await send("GET", "/participant/data-export");
    conforms("DataExport", self.body);
    const attempt = (self.body.attempts as { attemptId: string; result: unknown }[])[0]!;
    expect(attempt.attemptId).toBe(id);
    expect(attempt.result).toEqual((await send("GET", `/assessment/attempts/${id}/result`)).body);
    await submitted(true);
    const referred = await send("GET", "/participant/data-export");
    conforms("DataExport", referred.body);
    expect((referred.body.pathway as { state: string }).state).toBe("REFERRAL_ACTIVE");
  });

  it(`429 after ${MOCK_EXPORT_LIMIT.max} exports`, async () => {
    await participant();
    for (let i = 0; i < MOCK_EXPORT_LIMIT.max; i++)
      expect((await send("GET", "/participant/data-export")).status).toBe(200);
    const res = await send("GET", "/participant/data-export");
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("RATE_LIMITED");
    expect(res.headers.get("content-disposition")).toBeNull();
  });

  it("403 for a disabled surface", async () => {
    await participant({ surfaceDisabled: true }, false);
    expect((await send("GET", "/participant/data-export")).body.code).toBe(
      "PARTICIPANT_SURFACE_DISABLED",
    );
  });
});

describe("deleteMyAccount mock", () => {
  it("gates: CSRF 403, 400 fields named, then 503 DELETION_UNAVAILABLE by default (no password check)", async () => {
    await participant();
    expect(
      (await send("POST", "/participant/account/delete", { confirm: true, password: "x" }, false))
        .body.code,
    ).toBe("PERMISSION_DENIED");
    const bad = await send("POST", "/participant/account/delete", { confirm: true });
    expect(bad.status).toBe(400);
    expect(String(bad.body.detail)).toContain("/password");
    for (let i = 0; i < MOCK_DELETE_BUDGET.max + 2; i++) {
      const res = await send("POST", "/participant/account/delete", {
        confirm: true,
        password: `wrong-${i}`,
      });
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("DELETION_UNAVAILABLE");
      conforms("DeletionUnavailableProblem", res.body);
    }
    expect((await send("GET", "/me")).status).toBe(200);
  });

  it("enabled (?mock=deletion): wrong → 403, budget → 429, right → 204 and the session ends", async () => {
    await participant({ deletionEnabled: true });
    for (let i = 0; i < MOCK_DELETE_BUDGET.max; i++) {
      const res = await send("POST", "/participant/account/delete", {
        confirm: true,
        password: "nope",
      });
      expect(res.body.code).toBe("PASSWORD_INCORRECT");
    }
    const limited = await send("POST", "/participant/account/delete", {
      confirm: true,
      password: MOCK_PARTICIPANT.password,
    });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);

    await participant({ deletionEnabled: true });
    await submitted(false);
    const res = await fetch(url("/participant/account/delete"), {
      method: "POST",
      headers: { "content-type": "application/json", "x-masaha-csrf": CSRF },
      body: JSON.stringify({ confirm: true, password: MOCK_PARTICIPANT.password }),
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await send("GET", "/me")).status).toBe(401);
    expect((await send("POST", "/auth/login", MOCK_PARTICIPANT)).status).toBe(401);
  });
});

describe("exportMyData mock — every record the participant created", () => {
  it("exports reminder settings, article reads, daily picks and share links with their values", async () => {
    await participant({ contentLibrary: true });
    expect(
      (
        await send("PUT", "/participant/reminder-settings", {
          riskReminder: true,
          checkInReminder: true,
        })
      ).status,
    ).toBe(200);
    expect((await send("PUT", "/tracking/settings", { timeZone: "Asia/Riyadh" })).status).toBe(200);
    const daily = await send("GET", "/library/daily");
    const pick = daily.body as { versionId: string; localDate: string; article: { key: string } };
    const read = await send("POST", "/library/reads", {
      versionId: pick.versionId,
      articleKey: pick.article.key,
      readAt: new Date().toISOString(),
    });
    expect(read.status).toBe(201);
    const share = await send("POST", "/participant/report/shares", { expiresInDays: 7 });
    expect(share.status).toBe(201);

    const res = await send("GET", "/participant/data-export");
    conforms("DataExport", res.body);
    const body = res.body as unknown as {
      account: { riskReminder: boolean; checkInReminder: boolean };
      articleReads: { id: string; articleKey: string; versionId: string }[];
      dailyPicks: { localDate: string; versionId: string; articleKey: string }[];
      shares: { id: string; scope: string; accessCount: number }[];
    };
    expect(body.account).toMatchObject({ riskReminder: true, checkInReminder: true });
    expect(body.articleReads).toEqual([
      expect.objectContaining({
        id: read.body.readId,
        articleKey: pick.article.key,
        versionId: pick.versionId,
      }),
    ]);
    expect(body.dailyPicks).toEqual([
      expect.objectContaining({
        localDate: pick.localDate,
        versionId: pick.versionId,
        articleKey: pick.article.key,
      }),
    ]);
    expect(body.shares).toEqual([
      expect.objectContaining({ id: share.body.shareId, scope: "report", accessCount: 0 }),
    ]);
  });
});

describe("deleteMyAccount mock — the deletion survives a reload", () => {
  it("a reload does not bring the seeded account back; its share link answers 404", async () => {
    const memory = new Map<string, string>();
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, value),
      removeItem: (key: string) => void memory.delete(key),
    };
    (globalThis as { sessionStorage?: unknown }).sessionStorage = storage;
    try {
      await participant({ deletionEnabled: true });
      await submitted(false);
      const share = await send("POST", "/participant/report/shares", { expiresInDays: 7 });
      const token = share.body.token as string;
      expect((await send("POST", "/shared/report", { token })).status).toBe(200);
      expect(
        (
          await send("POST", "/participant/account/delete", {
            confirm: true,
            password: MOCK_PARTICIPANT.password,
          })
        ).status,
      ).toBe(204);
      expect((await send("POST", "/shared/report", { token })).status).toBe(404);
      // Only the deleted subject left storage: the participant key is rewritten, not dropped.
      expect(JSON.stringify([...memory.values()])).not.toContain('mock-participant"');
      expect(memory.get("masaha.mock.deleted")).toBe(JSON.stringify(["mock-participant"]));

      // "Reload": a fresh mock over the same browser storage.
      server.resetHandlers(
        ...createHandlers({
          baseUrl: `${ORIGIN}/api`,
          latency: 0,
          participant: true,
          deletionEnabled: true,
        }),
      );
      expect((await send("GET", "/me")).status).toBe(401);
      expect((await send("POST", "/auth/login", MOCK_PARTICIPANT)).status).toBe(401);
      expect((await send("POST", "/shared/report", { token })).status).toBe(404);
    } finally {
      delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    }
  });
});
